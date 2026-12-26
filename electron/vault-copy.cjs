const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const Database = require('better-sqlite3');
const storage = require('./storage-root.cjs');
const { assertNoUncommittedArchiveFiles } = require('./media-import.cjs');

const { ARCHIVE_FOLDER_NAME, DATABASE_FILENAME, BACKUP_MANIFEST, INCOMPLETE_PREFIX, INCOMPLETE_MARKER } = storage;
const FORMAT = 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function directoryStamp(location) {
  const stat = fs.lstatSync(location, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Choose a regular folder without links or junctions.');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function fileStamp(location) {
  const stat = fs.lstatSync(location, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Expected a regular library file: ' + path.basename(location));
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function directDirectory(location) {
  const selected = path.resolve(storage.normalizeWindowsPath(location));
  // Inspect the selected path before resolving it so a junction cannot hide
  // its type. Realpath may also expand ordinary Windows 8.3 names.
  for (let folder = selected; ; folder = path.dirname(folder)) {
    directoryStamp(folder);
    if (folder === path.dirname(folder)) break;
  }
  return storage.normalizeWindowsPath(fs.realpathSync.native(selected));
}

function checkedDirectory(location, check) {
  const initial = directoryStamp(location);
  return () => {
    check();
    if (directoryStamp(location) !== initial) throw new Error('A source or destination folder changed during the copy.');
  };
}

async function digest(location, check) {
  check();
  const before = fileStamp(location);
  const hash = createHash('sha256');
  let bytes = 0;
  let nextCheck = 8 * 1024 * 1024;
  for await (const chunk of fs.createReadStream(location)) {
    if (bytes >= nextCheck) {
      check();
      nextCheck = bytes + 8 * 1024 * 1024;
    }
    hash.update(chunk);
    bytes += chunk.length;
  }
  check();
  if (fileStamp(location) !== before) throw new Error('A file changed during verification: ' + path.basename(location));
  return { bytes, sha256: hash.digest('hex') };
}

async function copyFile(source, target, check) {
  check();
  const before = fileStamp(source);
  try {
    await fsp.copyFile(source, target, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    // Prefer the source or destination session error if a drive disappeared mid-copy.
    check();
    throw error;
  }
  check();
  if (fileStamp(source) !== before) throw new Error('A file changed during the copy: ' + path.basename(source));
}

async function copyArchive(from, to, check, onFile) {
  const checkFolder = checkedDirectory(from, check);
  checkFolder();
  await fsp.mkdir(to);
  const checkPaths = checkedDirectory(to, checkFolder);
  const entries = await fsp.readdir(from, { withFileTypes: true });
  for (const entry of entries) {
    checkPaths();
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await copyArchive(source, target, checkPaths, onFile);
    else if (entry.isFile()) {
      await copyFile(source, target, checkPaths);
      onFile();
    } else throw new Error('The archive contains a link or unsupported entry: ' + entry.name);
  }
  checkPaths();
}

async function inventory(root, check) {
  const files = [];
  const directories = [];
  const add = async (relative) => {
    files.push({ path: relative, ...await digest(path.join(root, relative), check) });
  };
  async function walk(relative) {
    check();
    const folder = path.join(root, relative);
    const checkFolder = checkedDirectory(folder, check);
    directories.push(relative);
    for (const entry of await fsp.readdir(folder, { withFileTypes: true })) {
      checkFolder();
      const item = relative + '/' + entry.name;
      if (entry.isDirectory()) await walk(item);
      else if (entry.isFile()) await add(item);
      else throw new Error('The archive contains a link or unsupported entry: ' + entry.name);
    }
    checkFolder();
  }
  await add(DATABASE_FILENAME);
  await walk(ARCHIVE_FOLDER_NAME);
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  directories.sort();
  return { files, directories };
}

function inspectDatabase(location, expectedId) {
  storage.probeDatabase({ databasePath: location }, true);
  const db = new Database(location, { readonly: true, fileMustExist: true });
  try {
    if (storage.databaseId(db) !== expectedId || !UUID.test(expectedId)) {
      throw new Error('The copied database does not have the expected library identity.');
    }
    if (db.pragma('integrity_check').some(row => Object.values(row)[0] !== 'ok')) {
      throw new Error('The copied database failed its SQLite integrity check.');
    }
    if (db.pragma('foreign_key_check').length) throw new Error('The copied database contains invalid references.');
    return db.prepare('SELECT id, file_path, thumbnail_path FROM Media').all();
  } finally {
    db.close();
  }
}

function archiveReference(value, root) {
  if (typeof value !== 'string' || !value.length) throw new Error('A memory is missing its archived file path.');
  const parsed = value.startsWith('file://') ? fileURLToPath(value) : value;
  const archive = path.join(root, ARCHIVE_FOLDER_NAME);
  const candidate = path.resolve(root, parsed);
  if (candidate === archive || !storage.isSameOrInside(archive, candidate)) {
    throw new Error('A memory references a file outside the archive. Move it into the library before making a verified copy.');
  }
  let canonical;
  try {
    canonical = storage.normalizeWindowsPath(fs.realpathSync.native(candidate));
    fileStamp(canonical);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    throw new Error('A referenced media file or thumbnail is missing: ' + path.basename(candidate) + '. Reconnect the drive or recover the file before trying again.');
  }
  if (path.relative(candidate, canonical) !== '') throw new Error('An archived file is reached through a link or junction.');
  return path.relative(root, canonical).split(path.sep).join('/');
}

function portableReferences(snapshot, sourceRoot, expectedId, newId = expectedId) {
  const records = inspectDatabase(snapshot, expectedId);
  const changes = records.map(record => ({
    id: record.id,
    file: archiveReference(record.file_path, sourceRoot),
    thumbnail: record.thumbnail_path == null ? null : archiveReference(record.thumbnail_path, sourceRoot),
  }));
  const db = new Database(snapshot, { fileMustExist: true });
  try {
    const hadImportJournal = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'MediaImportOperations'").get();
    db.transaction(() => {
      const update = db.prepare('UPDATE Media SET file_path = ?, thumbnail_path = ? WHERE id = ?');
      for (const change of changes) update.run(change.file, change.thumbnail, change.id);
      if (newId !== expectedId) db.prepare('UPDATE MemoryVaultIdentity SET library_id = ?').run(newId);
      // Pending imports contain local source paths and are outside the verified archive snapshot.
      db.exec('DROP TABLE IF EXISTS MediaImportOperations');
    })();
    if (hadImportJournal) db.exec('VACUUM');
  } finally {
    db.close();
  }
}

function validateReferences(root, id, items) {
  const available = new Set(items.map(item => item.path));
  for (const record of inspectDatabase(path.join(root, DATABASE_FILENAME), id)) {
    if (!available.has(record.file_path) || !record.file_path.startsWith(ARCHIVE_FOLDER_NAME + '/') ||
        (record.thumbnail_path !== null && (!available.has(record.thumbnail_path) ||
          !record.thumbnail_path.startsWith(ARCHIVE_FOLDER_NAME + '/')))) {
      throw new Error('A referenced media file or thumbnail is missing from the copy.');
    }
  }
}

function assertInventory(actual, expected) {
  if (!Array.isArray(expected.files) || !Array.isArray(expected.directories) ||
      actual.files.length !== expected.files.length ||
      actual.directories.length !== expected.directories.length ||
      actual.directories.some((name, i) => name !== expected.directories[i]) ||
      actual.files.some((item, i) => {
        const entry = expected.files[i];
        return !entry || entry.path !== item.path || entry.bytes !== item.bytes || entry.sha256 !== item.sha256;
      })) {
    throw new Error('Backup contents no longer match the recorded file inventory and checksums.');
  }
}

async function stageTransfer(parentChoice, prefix, protectedPaths, verifySource, operation) {
  const parent = directDirectory(parentChoice);
  if (protectedPaths.some(root => root && storage.isSameOrInside(root, parent))) {
    throw new Error('Choose a destination outside the source library or backup.');
  }
  storage.assertOutsideLibrary(parent);
  const checkParent = checkedDirectory(parent, () => {});
  checkParent();
  const stage = await fsp.mkdtemp(path.join(parent, INCOMPLETE_PREFIX));
  const checkStage = checkedDirectory(stage, checkParent);
  await fsp.writeFile(path.join(stage, INCOMPLETE_MARKER), 'This copy is incomplete.\n', { flag: 'wx' });
  const result = await operation(stage, checkStage);
  verifySource();
  checkStage();
  const date = new Date().toISOString().slice(0, 10);
  const destinationPath = path.join(parent, prefix + '-' + date + '-' + randomUUID());
  if (storage.existsEntry(destinationPath)) throw new Error('The output folder already exists. Choose another destination.');
  // The staging name also prevents opening an interrupted copy between these two operations.
  fs.unlinkSync(path.join(stage, INCOMPLETE_MARKER));
  fs.renameSync(stage, destinationPath);
  return { success: true, destinationPath, ...result };
}

async function createVaultCopy(session, parent, kind, report) {
  const checkSource = () => { storage.assertActiveLibrary(session); };
  checkSource();
  assertNoUncommittedArchiveFiles(session);
  const id = kind === 'backup' ? session.id : randomUUID();
  const prefix = kind === 'backup' ? 'MemoryVault-Backup' : 'MemoryVault-Shareable-Copy';
  return stageTransfer(parent, prefix, [session.root], checkSource, async (stage, checkStage) => {
    const check = () => { checkSource(); checkStage(); };
    check();
    const source = new Database(session.databasePath, { readonly: true, fileMustExist: true });
    try {
      if (storage.databaseId(source) !== session.id) throw new Error('The source library changed.');
      const dataVersion = source.pragma('data_version', { simple: true });
      report({ phase: 'Snapshotting database…' });
      const snapshot = path.join(stage, DATABASE_FILENAME);
      await source.backup(snapshot, { progress: () => { check(); return 128; } });
      check();
      portableReferences(snapshot, session.root, session.id, id);
      let copied = 0;
      report({ phase: 'Copying archive…', filesCopied: copied });
      await copyArchive(session.archivePath, path.join(stage, ARCHIVE_FOLDER_NAME), check, () => {
        copied += 1;
        if (copied % 10 === 0) report({ phase: 'Copying archive…', filesCopied: copied });
      });
      report({ phase: 'Verifying database and media…', filesCopied: copied });
      const content = await inventory(stage, check);
      validateReferences(stage, id, content.files);
      check();
      if (source.pragma('data_version', { simple: true }) !== dataVersion) {
        throw new Error('Another process changed the source database during backup. Close it and retry.');
      }
      const manifest = { formatVersion: FORMAT, kind, libraryId: id, createdAt: new Date().toISOString(), ...content };
      const marker = kind === 'backup' ? BACKUP_MANIFEST : 'copy-info.json';
      fs.writeFileSync(path.join(stage, marker), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
      if (kind !== 'backup') {
        fs.writeFileSync(path.join(stage, 'README-Start-Here.txt'),
          'Open this folder using Open an Existing Library in Memory Vault. This independent copy includes metadata and notes.\n',
          { flag: 'wx' });
      }
      return { copiedFileCount: content.files.length, totalBytesCopied: content.files.reduce((sum, item) => sum + item.bytes, 0) };
    } finally {
      source.close();
    }
  });
}

async function restoreBackup(selection, destination, protectedPaths, report) {
  const backup = directDirectory(selection);
  if (path.basename(backup).toLowerCase().startsWith(INCOMPLETE_PREFIX) ||
      storage.existsEntry(path.join(backup, INCOMPLETE_MARKER))) throw new Error('That backup is incomplete.');
  const checkBackup = checkedDirectory(backup, () => {});
  const manifestPath = path.join(backup, BACKUP_MANIFEST);
  if (!storage.existsEntry(manifestPath)) {
    throw new Error('Choose a verified Memory Vault backup folder containing backup-info.json.');
  }
  const manifestStamp = fileStamp(manifestPath);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error('The backup inventory is unreadable. Choose another verified backup.');
  }
  if (manifest?.formatVersion !== FORMAT || manifest.kind !== 'backup' || !UUID.test(manifest.libraryId)) {
    throw new Error('Choose a Memory Vault backup in the supported verified format.');
  }
  const checkSource = () => {
    checkBackup();
    if (fileStamp(manifestPath) !== manifestStamp || storage.existsEntry(path.join(backup, INCOMPLETE_MARKER))) {
      throw new Error('The backup changed during restore.');
    }
  };
  report({ phase: 'Checking backup contents…' });
  const sourceInventory = await inventory(backup, checkSource);
  assertInventory(sourceInventory, manifest);
  validateReferences(backup, manifest.libraryId, sourceInventory.files);
  checkSource();
  const id = randomUUID();
  return stageTransfer(destination, 'MemoryVault-Restored', [backup, ...protectedPaths], checkSource, async (stage, checkStage) => {
    const check = () => { checkSource(); checkStage(); };
    await copyFile(path.join(backup, DATABASE_FILENAME), path.join(stage, DATABASE_FILENAME), check);
    let copied = 0;
    report({ phase: 'Restoring archive…', filesCopied: copied });
    await copyArchive(path.join(backup, ARCHIVE_FOLDER_NAME), path.join(stage, ARCHIVE_FOLDER_NAME), check, () => {
      copied += 1;
      if (copied % 10 === 0) report({ phase: 'Restoring archive…', filesCopied: copied });
    });
    report({ phase: 'Verifying restored library…', filesCopied: copied });
    const copiedInventory = await inventory(stage, check);
    assertInventory(copiedInventory, manifest);
    check();
    portableReferences(path.join(stage, DATABASE_FILENAME), stage, manifest.libraryId, id);
    validateReferences(stage, id, copiedInventory.files);
    check();
    return { libraryId: id, copiedFileCount: copiedInventory.files.length };
  });
}

module.exports = { createVaultCopy, restoreBackup };
