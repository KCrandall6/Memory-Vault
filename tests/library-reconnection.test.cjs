const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { randomUUID } = require('node:crypto');

let temporaryRoot;
const projectRoot = path.join(__dirname, '..');
const originalLoad = Module._load;
Module._load = function (request, ...args) {
  if (request === 'electron') {
    return { app: { getPath: () => path.join(temporaryRoot, 'settings'), getAppPath: () => projectRoot, isPackaged: false } };
  }
  return originalLoad.call(this, request, ...args);
};
const storage = require('../electron/storage-root.cjs');
const operations = require('../electron/database.cjs');
Module._load = originalLoad;

function fixture(name, run) {
  test(name, async () => {
    temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-vault-library-test-'));
    try {
      await run();
    } finally {
      storage.closeLibrary();
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }
  });
}

function directory(name) {
  const root = path.join(temporaryRoot, name);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function archive(root) {
  return path.join(root, storage.ARCHIVE_FOLDER_NAME);
}

function database(root) {
  return path.join(root, storage.DATABASE_FILENAME);
}

function create(parent) {
  return storage.createLibrary(parent, operations.prepareDatabase);
}

function open(root) {
  return storage.openLibrary(root, operations.prepareDatabase);
}

function legacy(name) {
  const root = directory(name);
  fs.mkdirSync(archive(root));
  fs.writeFileSync(path.join(archive(root), 'family.jpg'), 'original media');
  const db = new Database(database(root));
  try {
    db.exec(fs.readFileSync(path.join(projectRoot, 'resources/create-database.sql'), 'utf8'));
    db.exec("INSERT INTO MediaTypes (name) VALUES ('Image')");
    db.exec("INSERT INTO Collections (name, description) VALUES ('General', 'Keep this collection')");
    db.prepare('INSERT INTO Media (file_name, file_path, title, media_type_id, collection_id) VALUES (?, ?, ?, 1, 1)')
      .run('family.jpg', path.join(storage.ARCHIVE_FOLDER_NAME, 'family.jpg'), 'Family photo');
  } finally {
    db.close();
  }
  return root;
}

function selectUnrelated(root) {
  // Simulate a second computer with independent application settings.
  storage.closeLibrary();
  fs.renameSync(storage.getSettingsPath(), path.join(temporaryRoot, 'first-selection.json'));
  const unrelated = create(root);
  const unrelatedId = storage.readSettings().activeLibraryId;
  storage.closeLibrary();
  fs.renameSync(path.join(temporaryRoot, 'first-selection.json'), storage.getSettingsPath());
  return { unrelated, unrelatedId };
}

fixture('creates and persists a brand-new library', () => {
  const parent = directory('intended destination');
  const root = create(parent);
  const { activeLibraryId } = storage.readSettings();
  assert.equal(root, path.join(fs.realpathSync.native(parent), storage.LIBRARY_FOLDER_NAME));
  assert.match(activeLibraryId, /^[a-f0-9-]{36}$/);
  assert.equal(storage.assertActiveLibrary().id, activeLibraryId);
  assert.equal(operations.getMediaTypes().length, 4);
  assert.deepEqual(fs.readdirSync(archive(root)), []);
});

fixture('opens an identified existing library without restamping it', () => {
  const parent = directory('drive');
  const root = create(parent);
  const expectedId = storage.assertActiveLibrary().id;
  storage.closeLibrary();
  fs.unlinkSync(storage.getSettingsPath());
  assert.equal(open(parent), root);
  assert.equal(storage.readSettings().activeLibraryId, expectedId);
});

fixture('legacy selection needs confirmation and migration retains its media and collection', () => {
  const root = legacy('legacy');
  storage.writeSettings({ activeLibraryPath: root });
  storage.resumeLibrary(() => assert.fail('must not migrate a path-only selection at startup'));
  assert.equal(storage.getLibraryStatus().reconnectRequired, true);
  assert.equal(storage.readSettings().activeLibraryId, undefined);

  open(root);
  const connection = storage.assertActiveLibrary().connection;
  const record = connection.prepare('SELECT title, collection_id FROM Media').get();
  assert.deepEqual(record, { title: 'Family photo', collection_id: 1 });
  assert.equal(operations.searchMedia({}).length, 1);
  assert.equal(fs.readFileSync(path.join(archive(root), 'family.jpg'), 'utf8'), 'original media');
  assert.equal(connection.prepare('SELECT library_id FROM MemoryVaultIdentity').get().library_id,
    storage.readSettings().activeLibraryId);
});

fixture('rejects invalid, incomplete and foreign SQLite libraries without writing', () => {
  const incomplete = directory('incomplete');
  fs.mkdirSync(archive(incomplete));
  assert.throws(() => open(incomplete));
  assert.equal(fs.existsSync(database(incomplete)), false);

  const corrupt = directory('corrupt');
  fs.mkdirSync(archive(corrupt));
  fs.writeFileSync(database(corrupt), 'This file is not a database');
  assert.throws(() => open(corrupt));
  assert.equal(fs.readFileSync(database(corrupt), 'utf8'), 'This file is not a database');

  const unrelated = directory('unrelated');
  fs.mkdirSync(archive(unrelated));
  const db = new Database(database(unrelated));
  db.exec('CREATE TABLE unrelated (name TEXT)');
  db.close();
  const before = fs.readFileSync(database(unrelated));
  assert.throws(() => open(unrelated), /recognized Memory Vault schema/);
  assert.deepEqual(fs.readFileSync(database(unrelated)), before);
  assert.equal(fs.existsSync(storage.getSettingsPath()), false);
});

fixture('reopens a previously selected library and preserves other settings', () => {
  storage.writeSettings({ lastUpdateCheckAt: '2020-01-01T00:00:00Z' });
  const root = create(directory('same drive'));
  const before = fs.readFileSync(storage.getSettingsPath());
  const id = storage.assertActiveLibrary().id;
  storage.closeLibrary();
  storage.resumeLibrary(() => assert.fail('identified libraries need no initialization'));
  assert.equal(storage.assertActiveLibrary().root, root);
  assert.equal(storage.assertActiveLibrary().id, id);
  assert.deepEqual(fs.readFileSync(storage.getSettingsPath()), before);
});

fixture('missing selected drive does not recreate anything', () => {
  const parent = directory('original drive');
  const root = create(parent);
  storage.closeLibrary();
  fs.renameSync(parent, path.join(temporaryRoot, 'disconnected drive'));

  assert.throws(() => storage.resumeLibrary(operations.prepareDatabase));
  assert.throws(() => operations.addCollection('Blocked'), /unavailable/);
  assert.throws(() => create(directory('replacement destination')), /Reconnect/);
  assert.equal(storage.getLibraryStatus().reconnectRequired, true);
  assert.equal(fs.existsSync(root), false);
  assert.equal(fs.existsSync(parent), false);
});

fixture('reconnects the same library after a drive-root change', () => {
  const originalDrive = directory('original drive letter');
  const root = create(originalDrive);
  const id = storage.assertActiveLibrary().id;
  storage.closeLibrary();
  const newDrive = path.join(temporaryRoot, 'new drive letter');
  fs.renameSync(originalDrive, newDrive);

  assert.throws(() => storage.resumeLibrary(operations.prepareDatabase));
  const movedRoot = path.join(fs.realpathSync.native(newDrive), path.basename(root));
  assert.equal(open(newDrive), movedRoot);
  assert.equal(storage.readSettings().activeLibraryId, id);
  assert.equal(storage.readSettings().activeLibraryPath, movedRoot);
  assert.equal(fs.existsSync(originalDrive), false);
});

fixture('rejects a different library at the exact saved path and keeps settings', () => {
  const drive = directory('reused drive');
  const expected = create(drive);
  const id = storage.assertActiveLibrary().id;
  const { unrelated, unrelatedId } = selectUnrelated(directory('other drive'));
  assert.notEqual(unrelatedId, id);
  fs.renameSync(expected, path.join(temporaryRoot, 'original library'));
  fs.renameSync(unrelated, expected);
  const before = fs.readFileSync(database(expected));

  assert.throws(() => storage.resumeLibrary(operations.prepareDatabase), /expected Memory Vault Library/);
  assert.throws(() => open(expected), /expected Memory Vault Library/);
  assert.throws(() => operations.addTag('Blocked'), /unavailable/);
  assert.deepEqual(fs.readFileSync(database(expected)), before);
  assert.equal(storage.readSettings().activeLibraryId, id);
});

fixture('blocks database and import mutations after archive loss during a session', async () => {
  const root = create(directory('active drive'));
  const session = storage.assertActiveLibrary();
  const offlineArchive = path.join(temporaryRoot, 'removed archive');
  const before = fs.readFileSync(database(root));
  fs.renameSync(archive(root), offlineArchive);
  const { saveMedia } = require('../electron/media-import.cjs');

  assert.throws(() => operations.addCollection('Blocked'), /unavailable/);
  await assert.rejects(saveMedia({ operationId: randomUUID(), filePath: __filename, metadata: { mediaTypeId: 1 } }), /unavailable/);
  assert.equal(fs.existsSync(archive(root)), false);
  assert.deepEqual(fs.readFileSync(database(root)), before);
  assert.equal(storage.getLibraryStatus().reconnectRequired, true);
  fs.renameSync(offlineArchive, archive(root));
  open(root);
  assert.throws(() => storage.assertActiveLibrary(session), /unavailable/);
  assert.ok(operations.addCollection('Allowed after reconnect'));
  const processed = await saveMedia({ operationId: randomUUID(), filePath: __filename, metadata: { mediaTypeId: 1 } });
  assert.equal(processed.success, true);
  assert.equal(fs.readdirSync(archive(root)).length, 1);
});

fixture('interrupting an import prevents its continuation after reconnection', async () => {
  const root = create(directory('active drive'));
  const { saveMedia } = require('../electron/media-import.cjs');
  const originalCopyFile = fsp.copyFile;
  fsp.copyFile = async () => {
    storage.closeLibrary();
    open(root);
  };
  try {
    await assert.rejects(saveMedia({ operationId: randomUUID(), filePath: __filename, metadata: { mediaTypeId: 1 } }), /unavailable/);
    assert.deepEqual(fs.readdirSync(archive(root)), []);
  } finally {
    fsp.copyFile = originalCopyFile;
  }
});

fixture('failed database initialization rolls back migration and preserves settings and media', () => {
  const root = legacy('legacy');
  storage.writeSettings({ activeLibraryPath: root, lastUpdateCheckAt: '2020-01-01T00:00:00Z' });
  const fail = (db) => {
    db.exec('CREATE TABLE failed_migration (value INTEGER)');
    throw new Error('Injected initialization failure');
  };
  assert.throws(() => storage.openLibrary(root, fail), /Injected initialization failure/);
  assert.deepEqual(storage.readSettings(), { activeLibraryPath: root, lastUpdateCheckAt: '2020-01-01T00:00:00Z' });
  assert.throws(() => storage.assertActiveLibrary(), /unavailable/);
  const db = new Database(database(root), { readonly: true, fileMustExist: true });
  try {
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('failed_migration','MemoryVaultIdentity')").all().length, 0);
    assert.equal(db.prepare('SELECT title FROM Media').get().title, 'Family photo');
  } finally {
    db.close();
  }
});

fixture('a failed new-library initialization leaves no selected or openable library', () => {
  const parent = directory('new destination');
  assert.throws(() => storage.createLibrary(parent, () => { throw new Error('Schema unavailable'); }), /Schema unavailable/);
  assert.equal(fs.existsSync(storage.getSettingsPath()), false);
  assert.throws(() => open(parent));
  assert.throws(() => create(parent), /already exists/);
});

fixture('creation rejects existing folders, library descendants and Windows junction aliases', () => {
  const root = legacy(path.join('parent', storage.LIBRARY_FOLDER_NAME));
  assert.throws(() => create(path.dirname(root)), /already exists/);
  assert.throws(() => create(root), /outside any existing/);
  const nested = path.join(archive(root), 'nested');
  fs.mkdirSync(nested);
  assert.throws(() => create(nested), /outside any existing/);
  assert.equal(fs.existsSync(path.join(nested, storage.LIBRARY_FOLDER_NAME)), false);
  if (process.platform === 'win32') {
    const alias = path.join(temporaryRoot, 'junction');
    fs.symlinkSync(nested, alias, 'junction');
    assert.throws(() => create(alias), /outside any existing/);
    assert.throws(() => open('C:relative'), /full path/);
    assert.throws(() => open('\\root-relative'), /full path/);
  }
});
