const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');
const Database = require('better-sqlite3');

let workspace;
const load = Module._load;
Module._load = function (request, ...args) {
  if (request === 'electron') return { app: { getPath: () => path.join(workspace, 'settings'), getAppPath: () => path.join(__dirname, '..'), isPackaged: false } };
  return load.call(this, request, ...args);
};
const storage = require('../electron/storage-root.cjs');
const operations = require('../electron/database.cjs');
const { createVaultCopy, restoreBackup } = require('../electron/vault-copy.cjs');
const { runMutation, runTransfer } = require('../electron/library-operations.cjs');
Module._load = load;

const quiet = () => {};
const databasePath = root => path.join(root, storage.DATABASE_FILENAME);
const manifestPath = root => path.join(root, storage.BACKUP_MANIFEST);
const makeDirectory = name => {
  const folder = path.join(workspace, name);
  fs.mkdirSync(folder, { recursive: true });
  return folder;
};
function fixture(name, fn) {
  test(name, async () => {
    workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mv-verified-copy-')));
    try {
      await fn();
    } finally {
      storage.closeLibrary();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
}
function readDatabase(root, fn) {
  const db = new Database(databasePath(root), { fileMustExist: true, readonly: true });
  try { return fn(db); } finally { db.close(); }
}
function setup() {
  storage.createLibrary(makeDirectory('source'), operations.prepareDatabase);
  const session = storage.assertActiveLibrary();
  const media = path.join(session.archivePath, 'Family image.jpg');
  fs.writeFileSync(media, 'disposable family image');
  fs.writeFileSync(path.join(session.archivePath, 'orphan.txt'), 'keep this too');
  fs.mkdirSync(path.join(session.archivePath, 'empty'));
  const collection = operations.addCollection('Family weekend', 'Named collection');
  const id = operations.addMedia({
    file_name: 'Family image.jpg', file_path: media, title: 'Family weekend',
    media_type_id: 1, collection_id: collection,
  });
  operations.linkTagToMedia(id, operations.addTag('Vacation'));
  operations.linkPersonToMedia(id, operations.addPerson('Test person'));
  operations.addMemoryNote(id, { authorName: 'Tester', content: 'Keep this note' });
  return { session, media, id, output: makeDirectory('backups'), recovery: makeDirectory('recovery') };
}
const backup = (session, output, report = quiet) => createVaultCopy(session, output, 'backup', report);

fixture('backup snapshots SQLite and preserves archive, people, tags, notes and collections', async () => {
  const { session, media, output } = setup();
  const original = fs.readFileSync(session.databasePath);
  const progress = [];
  const result = await backup(session, output, item => progress.push(item.phase));
  const destination = result.destinationPath;
  assert.equal(result.copiedFileCount, 3);
  assert.equal(fs.existsSync(path.join(destination, storage.INCOMPLETE_MARKER)), false);
  assert.ok(fs.existsSync(path.join(destination, storage.ARCHIVE_FOLDER_NAME, 'empty')));
  assert.equal(fs.readFileSync(path.join(destination, storage.ARCHIVE_FOLDER_NAME, 'orphan.txt'), 'utf8'), 'keep this too');
  assert.deepEqual(fs.readFileSync(path.join(destination, storage.ARCHIVE_FOLDER_NAME, path.basename(media))), fs.readFileSync(media));
  assert.deepEqual(progress, ['Snapshotting database…', 'Copying archive…', 'Verifying database and media…']);
  readDatabase(destination, db => {
    assert.equal(storage.databaseId(db), session.id);
    assert.equal(db.prepare('SELECT file_path FROM Media').pluck().get(), 'Memory Vault Archive/Family image.jpg');
    assert.equal(db.prepare('SELECT name FROM People').pluck().get(), 'Test person');
    assert.equal(db.prepare('SELECT name FROM Tags').pluck().get(), 'Vacation');
    assert.equal(db.prepare('SELECT name FROM Collections').pluck().get(), 'Family weekend');
    assert.equal(db.prepare('SELECT content FROM Comments').pluck().get(), 'Keep this note');
  });
  assert.equal(JSON.parse(fs.readFileSync(manifestPath(destination), 'utf8')).libraryId, session.id);
  assert.deepEqual(fs.readFileSync(session.databasePath), original);
  assert.throws(() => storage.openLibrary(destination, operations.prepareDatabase), /Restore from Backup/);
  const second = await backup(session, output);
  assert.notEqual(second.destinationPath, destination);
  assert.ok(fs.existsSync(manifestPath(destination)));
});

fixture('restore verifies, copies, assigns a fresh identity and safely switches selection', async () => {
  const { session, output, recovery } = setup();
  const source = await backup(session, output);
  const before = fs.readFileSync(databasePath(source.destinationPath));
  const restored = await restoreBackup(source.destinationPath, recovery, [session.root], quiet);
  assert.notEqual(restored.libraryId, session.id);
  assert.equal(storage.readSettings().activeLibraryId, session.id);
  assert.deepEqual(fs.readFileSync(databasePath(source.destinationPath)), before);
  assert.throws(() => storage.openLibrary(restored.destinationPath, operations.prepareDatabase), /expected Memory Vault Library/);
  storage.openRestoredLibrary(restored.destinationPath, restored.libraryId, operations.prepareDatabase);
  assert.equal(storage.readSettings().activeLibraryId, restored.libraryId);
  assert.equal(operations.searchMedia({ text: 'Family weekend' }).length, 1);
  operations.addTag('Restored only');
  readDatabase(session.root, db => assert.equal(db.prepare("SELECT COUNT(*) FROM Tags WHERE name = 'Restored only'").pluck().get(), 0));
});

fixture('restore can open a new library after the original drive disappears', async () => {
  const { session, output, recovery } = setup();
  const source = await backup(session, output);
  storage.closeLibrary();
  fs.renameSync(path.dirname(session.root), path.join(workspace, 'offline source'));
  assert.equal(storage.getLibraryStatus().reconnectRequired, true);
  const restored = await restoreBackup(source.destinationPath, recovery, [session.root], quiet);
  storage.openRestoredLibrary(restored.destinationPath, restored.libraryId, operations.prepareDatabase);
  assert.equal(operations.searchMedia({ text: 'Family weekend' }).length, 1);
  assert.equal(fs.existsSync(session.root), false);
});

fixture('interrupted restore keeps the selected library and verified backup intact', async () => {
  const { session, output, recovery } = setup();
  const source = await backup(session, output);
  const before = fs.readFileSync(databasePath(source.destinationPath));
  await assert.rejects(restoreBackup(source.destinationPath, recovery, [session.root], ({ phase }) => {
    if (phase === 'Restoring archive…') throw new Error('Simulated restore interruption');
  }), /Simulated restore interruption/);
  const names = fs.readdirSync(recovery);
  assert.equal(names.length, 1);
  assert.ok(names[0].startsWith(storage.INCOMPLETE_PREFIX));
  assert.equal(storage.assertActiveLibrary().id, session.id);
  assert.deepEqual(fs.readFileSync(databasePath(source.destinationPath)), before);
});

fixture('shareable copy is an independent library with portable references', async () => {
  const { session, output } = setup();
  const copied = await createVaultCopy(session, output, 'shareable-copy', quiet);
  readDatabase(copied.destinationPath, db => {
    assert.notEqual(storage.databaseId(db), session.id);
    assert.equal(db.prepare('SELECT file_path FROM Media').pluck().get(), 'Memory Vault Archive/Family image.jpg');
  });
  assert.equal(fs.existsSync(manifestPath(copied.destinationPath)), false);
  const info = fs.readFileSync(path.join(copied.destinationPath, 'copy-info.json'), 'utf8');
  assert.equal(info.includes(session.root), false);
});

fixture('restore rejects a corrupted backup database and publishes nothing', async () => {
  const { session, output, recovery } = setup();
  const source = await backup(session, output);
  fs.writeFileSync(databasePath(source.destinationPath), 'not a database');
  await assert.rejects(restoreBackup(source.destinationPath, recovery, [], quiet), /checksums/);
  assert.deepEqual(fs.readdirSync(recovery), []);
  assert.equal(storage.assertActiveLibrary().id, session.id);
});

fixture('restore explains a missing or malformed backup inventory', async () => {
  const { session, output, recovery } = setup();
  const saved = await backup(session, output);
  const manifest = manifestPath(saved.destinationPath);
  fs.writeFileSync(manifest, '{broken');
  await assert.rejects(restoreBackup(saved.destinationPath, recovery, [], quiet), /inventory is unreadable/);
  fs.unlinkSync(manifest);
  await assert.rejects(restoreBackup(saved.destinationPath, recovery, [], quiet), /folder containing backup-info/);
  assert.deepEqual(fs.readdirSync(recovery), []);
});

fixture('restore rejects altered media and missing archive content', async () => {
  const { session, output, recovery } = setup();
  const source = await backup(session, output);
  const file = path.join(source.destinationPath, storage.ARCHIVE_FOLDER_NAME, 'Family image.jpg');
  fs.writeFileSync(file, 'altered');
  await assert.rejects(restoreBackup(source.destinationPath, recovery, [], quiet), /checksums/);
  fs.unlinkSync(file);
  await assert.rejects(restoreBackup(source.destinationPath, recovery, [], quiet), /checksums/);
  assert.deepEqual(fs.readdirSync(recovery), []);
});

fixture('backup with a missing referenced file cannot be opened or restored', async () => {
  const { session, media, output, recovery } = setup();
  fs.unlinkSync(media);
  await assert.rejects(backup(session, output), /referenced media file or thumbnail is missing: Family image\.jpg/i);
  const names = fs.readdirSync(output);
  assert.equal(names.length, 1);
  const incomplete = path.join(output, names[0]);
  assert.ok(fs.existsSync(path.join(incomplete, storage.INCOMPLETE_MARKER)));
  assert.throws(() => storage.openLibrary(incomplete, operations.prepareDatabase), /incomplete/);
  await assert.rejects(restoreBackup(incomplete, recovery, [], quiet), /incomplete/);
});

fixture('backup rejects an inconsistent source database', async () => {
  const { session, output } = setup();
  session.connection.pragma('foreign_keys = OFF');
  session.connection.exec('INSERT INTO MediaTags (media_id, tag_id) VALUES (999, 999)');
  session.connection.pragma('foreign_keys = ON');
  await assert.rejects(backup(session, output), /invalid references/);
  assert.ok(fs.readdirSync(output).every(name => name.startsWith(storage.INCOMPLETE_PREFIX)));
});

fixture('backup and restore reject nested destinations and Windows junction aliases', async () => {
  const { session, output, recovery } = setup();
  await assert.rejects(backup(session, session.root), /outside/);
  await assert.rejects(backup(session, session.archivePath), /outside/);
  const source = await backup(session, output);
  await assert.rejects(backup(session, source.destinationPath), /destination outside.*backup/);
  await assert.rejects(restoreBackup(source.destinationPath, source.destinationPath, [], quiet), /outside/);
  await assert.rejects(restoreBackup(source.destinationPath, session.root, [session.root], quiet), /outside/);
  if (process.platform === 'win32') {
    const alias = path.join(workspace, 'archive-junction');
    fs.symlinkSync(session.archivePath, alias, 'junction');
    await assert.rejects(backup(session, alias), /links or junctions/);
    const other = path.join(session.archivePath, 'link');
    fs.symlinkSync(recovery, other, 'junction');
    await assert.rejects(backup(session, output), /link or unsupported/);
  }
});

fixture('archive references outside the library are rejected before publication', async () => {
  const { session, output, recovery, id } = setup();
  const external = path.join(recovery, 'external.jpg');
  fs.writeFileSync(external, 'outside');
  session.connection.prepare('UPDATE Media SET file_path = ? WHERE id = ?').run(external, id);
  await assert.rejects(backup(session, output), /outside the archive/);
  assert.ok(fs.readdirSync(output).every(name => name.startsWith(storage.INCOMPLETE_PREFIX)));
});

fixture('backup interruption leaves a marked, unpublished folder', async () => {
  const { session, output } = setup();
  await assert.rejects(backup(session, output, ({ phase }) => {
    if (phase === 'Copying archive…') throw new Error('Simulated interruption');
  }), /Simulated interruption/);
  const names = fs.readdirSync(output);
  assert.equal(names.length, 1);
  assert.ok(names[0].startsWith(storage.INCOMPLETE_PREFIX));
  assert.equal(fs.existsSync(manifestPath(path.join(output, names[0]))), false);
});

fixture('disconnecting the library during the copy never publishes a backup', async () => {
  const { session, output } = setup();
  await assert.rejects(backup(session, output, ({ phase }) => {
    if (phase === 'Copying archive…') fs.renameSync(session.archivePath, path.join(workspace, 'offline archive'));
  }), /unavailable|ENOENT/i);
  assert.equal(storage.getLibraryStatus().reconnectRequired, true);
  assert.ok(fs.readdirSync(output).every(name => name.startsWith(storage.INCOMPLETE_PREFIX)));
});

test('copy gate protects both directions and frees the lock on failure', async () => {
  let finishWrite;
  const write = runMutation(() => new Promise(resolve => { finishWrite = resolve; }));
  assert.equal((await runTransfer(() => assert.fail('write still running'))).success, false);
  finishWrite();
  await write;
  let finishTransfer;
  const transfer = runTransfer(() => new Promise((resolve, reject) => { finishTransfer = reject; }));
  assert.equal((await runMutation(() => assert.fail('transfer still running'))).success, false);
  finishTransfer(new Error('transfer failed'));
  await assert.rejects(transfer, /transfer failed/);
  assert.equal(await runMutation(() => 'writes enabled'), 'writes enabled');
});
