const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

let workspace;
const root = path.join(__dirname, '..');
const load = Module._load;
Module._load = function (request, ...args) {
  if (request === 'electron') return { app: { getPath: () => path.join(workspace, 'settings'), getAppPath: () => root, isPackaged: false } };
  return load.call(this, request, ...args);
};
const storage = require('../electron/storage-root.cjs');
const db = require('../electron/database.cjs');
const imports = require('../electron/media-import.cjs');
const operations = require('../electron/library-operations.cjs');
const { createVaultCopy } = require('../electron/vault-copy.cjs');
Module._load = load;

if (process.argv[2] === 'crash-worker') {
  workspace = process.argv[3];
  const input = JSON.parse(process.argv[4]);
  storage.resumeLibrary(db.prepareDatabase);
  const archive = storage.assertActiveLibrary().archivePath;
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (path.dirname(to) === archive) process.exit(73);
  };
  imports.saveMedia(input).then(() => process.exit(2), error => { console.error(error); process.exit(3); });
} else {
  function fixture(name, testCase) {
    test(name, async () => {
      workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mv-import-test-')));
      try {
        const parent = fs.mkdirSync(path.join(workspace, 'destination'), { recursive: true });
        storage.createLibrary(parent, db.prepareDatabase);
        const source = path.join(workspace, 'sample.png');
        fs.writeFileSync(source, 'disposable test media');
        const input = { operationId: randomUUID(), filePath: source, metadata: {
          mediaTypeId: 1, title: 'Family gathering', description: 'Sample description', captureDate: '2025-01-01',
          location: 'Sample park', collection: { id: -1, name: 'Gatherings', description: 'Sample collection' },
          tags: [{ id: -1, name: 'picnic' }], people: [{ id: -1, name: 'Test Person' }],
        }};
        await testCase(input, storage.assertActiveLibrary());
      } finally {
        storage.closeLibrary();
        fs.rmSync(workspace, { recursive: true, force: true });
      }
    });
  }

  const archives = session => fs.readdirSync(session.archivePath);
  const staging = session => path.join(session.root, '.memory-vault-imports');
  const pendingId = input => ({ operationId: input.operationId });
  const resume = () => storage.resumeLibrary(db.prepareDatabase);
  function replaceCopy(replacement) {
    const original = fsp.copyFile;
    fsp.copyFile = (from, to, flags) => replacement(original, from, to, flags);
    return () => { fsp.copyFile = original; };
  }

  fixture('commits a verified single file, metadata and all associations together', async (input, session) => {
    const result = await imports.saveMedia(input);
    assert.equal(result.success, true);
    assert.equal(archives(session).length, 1);
    assert.deepEqual(fs.readFileSync(path.join(session.archivePath, archives(session)[0])), fs.readFileSync(input.filePath));
    assert.deepEqual(fs.readdirSync(staging(session)), []);
    assert.deepEqual(session.connection.prepare('SELECT title, description, capture_date, location FROM Media').get(), {
      title: 'Family gathering', description: 'Sample description', capture_date: '2025-01-01', location: 'Sample park',
    });
    assert.equal(session.connection.prepare('SELECT name FROM Collections').pluck().get(), 'Gatherings');
    assert.equal(session.connection.prepare('SELECT name FROM Tags JOIN MediaTags ON Tags.id = tag_id').pluck().get(), 'picnic');
    assert.equal(session.connection.prepare('SELECT name FROM People JOIN MediaPeople ON People.id = person_id').pluck().get(), 'Test Person');
    assert.deepEqual(session.connection.pragma('foreign_key_check'), []);
    assert.equal(imports.listMediaImports()[0].saved, true);
  });

  fixture('batch files and intentional repeated sources use independent IDs and carry metadata', async (input, session) => {
    const first = await imports.saveMedia(input);
    const nextSource = path.join(workspace, 'next.pdf');
    fs.writeFileSync(nextSource, 'disposable PDF');
    const second = await imports.saveMedia({ ...input, operationId: randomUUID(), filePath: nextSource });
    const repeated = await imports.saveMedia({ ...input, operationId: randomUUID() });
    assert.equal(new Set([first.mediaId, second.mediaId, repeated.mediaId]).size, 3);
    assert.equal(archives(session).length, 3);
    assert.equal(session.connection.prepare('SELECT COUNT(DISTINCT collection_id) FROM Media').pluck().get(), 1);
    assert.equal(session.connection.prepare('SELECT COUNT(*) FROM MediaPeople').pluck().get(), 3);
    assert.equal(session.connection.prepare('SELECT COUNT(*) FROM MediaTags').pluck().get(), 3);
    assert.equal((await imports.saveMedia(pendingId(input))).mediaId, first.mediaId);
    assert.equal(archives(session).length, 3);
  });

  fixture('an incomplete copy is detected, removed and safely retried', async (input, session) => {
    const restore = replaceCopy(async (_, from, to) => fsp.writeFile(to, 'short'));
    try { await assert.rejects(imports.saveMedia(input), /does not match/); } finally { restore(); }
    assert.deepEqual(archives(session), []);
    assert.deepEqual(fs.readdirSync(staging(session)), []);
    assert.equal(imports.listMediaImports()[0].saved, false);
    assert.equal((await imports.saveMedia(pendingId(input))).success, true);
  });

  fixture('a failure after staging preserves verified bytes for a retry without the original', async (input, session) => {
    const rename = fs.renameSync;
    fs.renameSync = () => { throw Object.assign(new Error('Simulated permission error'), { code: 'EACCES' }); };
    try { await assert.rejects(imports.saveMedia(input), { code: 'EACCES' }); } finally { fs.renameSync = rename; }
    assert.deepEqual(archives(session), []);
    assert.equal(fs.readdirSync(staging(session)).length, 1);
    fs.unlinkSync(input.filePath);
    assert.equal((await imports.saveMedia(pendingId(input))).success, true);
    assert.equal(archives(session).length, 1);
  });

  fixture('database failure rolls back the media and its associations and blocks publication in backups', async (input, session) => {
    session.connection.exec("CREATE TRIGGER fail_import BEFORE INSERT ON MediaPeople BEGIN SELECT RAISE(ABORT, 'Injected failure'); END");
    await assert.rejects(imports.saveMedia(input), /Injected failure/);
    for (const table of ['Media','Collections','Tags','People','MediaTags','MediaPeople']) {
      assert.equal(session.connection.prepare('SELECT COUNT(*) FROM ' + table).pluck().get(), 0);
    }
    assert.equal(archives(session).length, 1);
    assert.equal(imports.listMediaImports()[0].saved, false);
    const destination = fs.mkdirSync(path.join(workspace, 'backups'), { recursive: true });
    await assert.rejects(createVaultCopy(session, destination, 'backup', () => {}), /interrupted import/);
    session.connection.exec('DROP TRIGGER fail_import');
    const recovered = await imports.saveMedia(pendingId(input));
    assert.equal((await imports.saveMedia(pendingId(input))).mediaId, recovered.mediaId);
    assert.equal(archives(session).length, 1);
  });

  fixture('process termination just after publication leaves a retryable intent, with no duplicate', async (input, session) => {
    storage.closeLibrary();
    const child = spawnSync(process.execPath, [__filename, 'crash-worker', workspace, JSON.stringify(input)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(child.status, 73, child.stderr);
    resume();
    assert.equal(archives(session).length, 1);
    assert.equal(db.searchMedia({}).length, 0);
    assert.equal(imports.listMediaImports()[0].operationId, input.operationId);
    fs.unlinkSync(input.filePath);
    const a = await imports.saveMedia(pendingId(input));
    storage.closeLibrary();
    resume();
    const b = await imports.saveMedia(pendingId(input));
    assert.equal(a.mediaId, b.mediaId);
    assert.equal(archives(session).length, 1);
  });

  fixture('interrupted partial staging is replaced and a changed source is never accepted as the original', async (input, session) => {
    const restore = replaceCopy(async (_, from, to) => {
      await fsp.writeFile(to, 'partial');
      storage.closeLibrary();
    });
    try { await assert.rejects(imports.saveMedia(input), /unavailable/); } finally { restore(); }
    resume();
    assert.equal(archives(session).length, 0);
    assert.equal(fs.readdirSync(staging(session)).length, 1);
    fs.writeFileSync(input.filePath, 'replacement with a different size');
    await assert.rejects(imports.saveMedia(pendingId(input)), /source file has changed/);
    await imports.discardImport(input.operationId);
    assert.equal(imports.listMediaImports().length, 0);
    assert.deepEqual(fs.readdirSync(staging(session)), []);
  });

  fixture('disk-full and access-denied copying never publish a memory', async (input, session) => {
    for (const code of ['ENOSPC','EACCES']) {
      const restore = replaceCopy(async () => { throw Object.assign(new Error(code), { code }); });
      try { await assert.rejects(imports.saveMedia(input), { code }); } finally { restore(); }
      assert.equal(db.searchMedia({}).length, 0);
      assert.deepEqual(archives(session), []);
    }
    assert.equal((await imports.saveMedia(pendingId(input))).success, true);
  });

  fixture('a disappearing drive is not recreated, and reconnecting allows retry', async (input, session) => {
    const offline = path.join(workspace, 'offline archive');
    const restore = replaceCopy(async (copy, from, to, flags) => {
      fs.renameSync(session.archivePath, offline);
      return copy(from, to, flags);
    });
    try { await assert.rejects(imports.saveMedia(input), /unavailable/); } finally { restore(); }
    assert.equal(fs.existsSync(session.archivePath), false);
    fs.renameSync(offline, session.archivePath);
    resume();
    assert.equal((await imports.saveMedia(pendingId(input))).success, true);
    assert.equal(archives(session).length, 1);
  });

  fixture('backup and import share the same gate, including an in-flight media copy', async (input) => {
    let finish;
    const transfer = operations.runTransfer(() => new Promise(resolve => { finish = resolve; }));
    assert.equal((await operations.runMutation(() => imports.saveMedia(input))).success, false);
    finish();
    await transfer;
    let releaseCopy;
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const original = replaceCopy(async (copy, from, to, flags) => {
      await new Promise(resolve => { releaseCopy = resolve; started(); });
      return copy(from, to, flags);
    });
    try {
      const job = operations.runMutation(() => imports.saveMedia(input));
      await ready;
      assert.equal((await operations.runTransfer(() => assert.fail('The import must block backups'))).success, false);
      releaseCopy();
      assert.equal((await job).success, true);
    } finally { original(); }
  });

  fixture('discard removes a verified uncommitted file without touching a saved import', async (input, session) => {
    await imports.saveMedia(input);
    const saved = archives(session)[0];
    session.connection.exec("CREATE TRIGGER fail_pending BEFORE INSERT ON Media BEGIN SELECT RAISE(ABORT, 'Injected failure'); END");
    const interrupted = { ...input, operationId: randomUUID() };
    await assert.rejects(imports.saveMedia(interrupted), /Injected failure/);
    assert.equal(archives(session).length, 2);
    await imports.discardImport(interrupted.operationId);
    assert.deepEqual(archives(session), [saved]);
    await assert.rejects(imports.discardImport(input.operationId), /already saved/);
  });

  fixture('a verified backup excludes unpublished media and the private import journal', async (input, session) => {
    const rename = fs.renameSync;
    fs.renameSync = () => { throw Object.assign(new Error('Simulated permission error'), { code: 'EACCES' }); };
    try { await assert.rejects(imports.saveMedia(input), { code: 'EACCES' }); } finally { fs.renameSync = rename; }
    const destination = fs.mkdirSync(path.join(workspace, 'backups'), { recursive: true });
    const result = await createVaultCopy(session, destination, 'backup', () => {});
    assert.equal(result.success, true);
    assert.equal(fs.readFileSync(path.join(result.destinationPath, storage.DATABASE_FILENAME)).includes(Buffer.from('sample.png')), false);
    assert.deepEqual(fs.readdirSync(path.join(result.destinationPath, storage.ARCHIVE_FOLDER_NAME)), []);
    assert.equal(imports.listMediaImports().length, 1);
  });
}
