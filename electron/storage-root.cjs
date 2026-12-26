const { app } = require('electron');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { fileURLToPath } = require('node:url');
const Database = require('better-sqlite3');

const LIBRARY_FOLDER_NAME = 'Memory Vault Library';
const ARCHIVE_FOLDER_NAME = 'Memory Vault Archive';
const DATABASE_FILENAME = 'memoryvault.db';
const SETTINGS_FILENAME = 'memory-vault-settings.json';
const BACKUP_MANIFEST = 'backup-info.json';
const INCOMPLETE_PREFIX = '.memory-vault-incomplete-';
const INCOMPLETE_MARKER = '.memory-vault-incomplete';
const UNAVAILABLE = 'Your expected Memory Vault Library is unavailable or has changed. Reconnect it before continuing.';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
let active = null;

function getSettingsPath() {
  return path.join(app.getPath('userData'), SETTINGS_FILENAME);
}

function readSettings({ strict = false } = {}) {
  try {
    const settings = JSON.parse(fs.readFileSync(getSettingsPath(), 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('Invalid Memory Vault settings.');
    }
    return settings;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    if (strict) throw error;
    console.warn('Unable to read Memory Vault settings:', error);
    return {};
  }
}

function writeSettings(settings) {
  readSettings({ strict: true });
  const settingsPath = getSettingsPath();
  const temporaryPath = settingsPath + '.' + randomUUID() + '.tmp';
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(temporaryPath, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx' });
  try {
    fs.renameSync(temporaryPath, settingsPath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

function readSelection() {
  const { activeLibraryPath, activeLibraryId } = readSettings({ strict: true });
  if ((activeLibraryPath !== undefined && typeof activeLibraryPath !== 'string') ||
      (activeLibraryId !== undefined && (!activeLibraryPath || typeof activeLibraryId !== 'string' || !UUID.test(activeLibraryId)))) {
    throw new Error('The saved Memory Vault library selection is invalid.');
  }
  return { libraryPath: activeLibraryPath || null, id: activeLibraryId || null };
}

function libraryPaths(root) {
  return {
    root,
    archivePath: path.join(root, ARCHIVE_FOLDER_NAME),
    databasePath: path.join(root, DATABASE_FILENAME),
  };
}

function fileIdentity(filePath, isDirectory) {
  const stat = fs.lstatSync(filePath, { bigint: true });
  if (isDirectory ? !stat.isDirectory() : !stat.isFile()) {
    throw new Error('The library must contain a regular database file and archive directory.');
  }
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function fingerprint(paths) {
  return [
    fileIdentity(paths.root, true),
    fileIdentity(paths.archivePath, true),
    fileIdentity(paths.databasePath, false),
  ].join('/');
}

function databaseId(connection) {
  const table = connection.prepare("SELECT type FROM sqlite_master WHERE name = 'MemoryVaultIdentity' COLLATE NOCASE").get();
  if (!table) return null;
  if (table.type !== 'table') throw new Error('Invalid Memory Vault library identity.');
  const rows = connection.prepare('SELECT library_id FROM MemoryVaultIdentity LIMIT 2').all();
  if (rows.length !== 1 || !UUID.test(rows[0].library_id)) {
    throw new Error('Invalid Memory Vault library identity.');
  }
  return rows[0].library_id;
}

function assertLibrarySchema(connection) {
  // Recognize legacy libraries before any CREATE or ALTER statements.
  const required = {
    Media: ['id', 'file_name', 'file_path', 'thumbnail_path', 'title', 'description', 'media_type_id', 'source_type_id', 'capture_date', 'location', 'collection_id', 'created_at'],
    MediaTypes: ['id', 'name'],
    SourceTypes: ['id', 'name'],
    Collections: ['id', 'name', 'description'],
    People: ['id', 'name'],
    Tags: ['id', 'name'],
    MediaPeople: ['media_id', 'person_id'],
    MediaTags: ['media_id', 'tag_id'],
    Comments: ['id', 'media_id', 'content', 'created_at'],
  };
  const tables = new Set(connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all());
  for (const [table, columns] of Object.entries(required)) {
    const actual = new Set(connection.pragma('table_info(' + table + ')').map((column) => column.name));
    if (!tables.has(table) || !columns.every((name) => actual.has(name))) {
      throw new Error('The database does not have a recognized Memory Vault schema.');
    }
  }
}

function probeDatabase(paths, validate) {
  // A WAL reader can create sidecars. Memory Vault uses rollback journaling.
  const header = Buffer.alloc(20);
  const descriptor = fs.openSync(paths.databasePath, 'r');
  try {
    if (fs.readSync(descriptor, header, 0, header.length, 0) !== header.length) {
      throw new Error('The library database is incomplete.');
    }
  } finally {
    fs.closeSync(descriptor);
  }
  if (header[18] === 2 || header[19] === 2) {
    throw new Error('This library uses SQLite WAL journaling. Open a clean rollback-journal copy.');
  }
  const connection = new Database(paths.databasePath, { readonly: true, fileMustExist: true, timeout: 250 });
  try {
    if (validate) {
      if (connection.pragma('quick_check', { simple: true }) !== 'ok') {
        throw new Error('The library database did not pass SQLite validation.');
      }
      assertLibrarySchema(connection);
    }
    return databaseId(connection);
  } finally {
    connection.close();
  }
}

function normalizeWindowsPath(location) {
  if (process.platform !== 'win32') return location;
  if (/^\\\\\?\\UNC\\/i.test(location)) return '\\\\' + location.slice(8);
  if (/^\\\\\?\\[a-z]:[\\/]/i.test(location)) return location.slice(4);
  return location;
}

function nativeRoot(selectedPath) {
  if (!path.isAbsolute(selectedPath) || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|\\\\)/i.test(selectedPath))) {
    throw new Error('Select a library folder using its full path.');
  }
  return normalizeWindowsPath(fs.realpathSync.native(selectedPath));
}

function isSameOrInside(parent, candidate) {
  const relative = path.relative(normalizeWindowsPath(parent), normalizeWindowsPath(candidate));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function existsEntry(location) {
  try {
    fs.lstatSync(location);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function existingLibraryRoot(selectedPath) {
  const root = nativeRoot(selectedPath);
  const paths = libraryPaths(root);
  if (existsEntry(paths.databasePath) || existsEntry(paths.archivePath)) return root;
  const child = path.join(root, LIBRARY_FOLDER_NAME);
  fileIdentity(child, true);
  return child;
}

function isIncompleteFolder(root) {
  return path.basename(root).toLowerCase().startsWith(INCOMPLETE_PREFIX) || existsEntry(path.join(root, INCOMPLETE_MARKER));
}

function assertOpenableFolder(root) {
  if (isIncompleteFolder(root)) {
    throw new Error('This copy is incomplete. Choose a completed library or backup.');
  }
  if (existsEntry(path.join(root, BACKUP_MANIFEST))) {
    throw new Error('Use Restore from Backup to create a separate working library.');
  }
}

function assertOutsideLibrary(parent) {
  for (let current = parent; ; current = path.dirname(current)) {
    const { archivePath, databasePath } = libraryPaths(current);
    if (existsEntry(archivePath) || existsEntry(databasePath) ||
        existsEntry(path.join(current, BACKUP_MANIFEST)) || isIncompleteFolder(current)) {
      throw new Error('Choose a destination outside any existing Memory Vault Library, backup, or incomplete copy.');
    }
    if (current === path.dirname(current)) return;
  }
}

function closeLibrary() {
  const previous = active;
  active = null;
  if (previous) {
    try {
      previous.connection.close();
    } catch (error) {
      console.warn('Unable to close the previous Memory Vault connection:', error);
    }
  }
}

function assertActiveLibrary(expectedSession = active) {
  if (!active || active !== expectedSession) throw new Error(UNAVAILABLE);
  try {
    if (fingerprint(active) !== active.fingerprint || probeDatabase(active, false) !== active.id ||
        fingerprint(active) !== active.fingerprint) {
      throw new Error('The library identity or filesystem objects changed.');
    }
  } catch {
    closeLibrary();
    throw new Error(UNAVAILABLE);
  }
  return active;
}

function activateLibrary(root, prepareDatabase, { create = false, expectedId = null, save = true } = {}) {
  assertOpenableFolder(root);
  const paths = libraryPaths(root);
  const initialFingerprint = fingerprint(paths);
  const originalId = create ? null : probeDatabase(paths, true);
  if (expectedId && originalId !== expectedId) {
    throw new Error('This folder does not contain your expected Memory Vault Library.');
  }
  if (fingerprint(paths) !== initialFingerprint) throw new Error(UNAVAILABLE);

  const connection = new Database(paths.databasePath, { fileMustExist: true, timeout: 1000 });
  const id = originalId || randomUUID();
  try {
    connection.pragma('foreign_keys = ON');
    if (fingerprint(paths) !== initialFingerprint || databaseId(connection) !== originalId) throw new Error(UNAVAILABLE);
    connection.transaction(() => {
      if (fingerprint(paths) !== initialFingerprint || databaseId(connection) !== originalId) throw new Error(UNAVAILABLE);
      if (create || !originalId) {
        prepareDatabase(connection);
        assertLibrarySchema(connection);
        connection.exec('CREATE TABLE MemoryVaultIdentity (library_id TEXT NOT NULL PRIMARY KEY)');
        connection.prepare('INSERT INTO MemoryVaultIdentity (library_id) VALUES (?)').run(id);
      }
      if (fingerprint(paths) !== initialFingerprint) throw new Error(UNAVAILABLE);
    }).immediate();
    if (fingerprint(paths) !== initialFingerprint || probeDatabase(paths, false) !== id) throw new Error(UNAVAILABLE);
    if (save) writeSettings({ ...readSettings({ strict: true }), activeLibraryPath: root, activeLibraryId: id });
    closeLibrary();
    active = { ...paths, fingerprint: initialFingerprint, id, connection };
    return root;
  } catch (error) {
    connection.close();
    throw error;
  }
}

function createLibrary(selectedParent, prepareDatabase) {
  if (readSelection().libraryPath) throw new Error('Reconnect your existing library before creating a new one.');
  const parent = nativeRoot(selectedParent);
  assertOutsideLibrary(parent);
  const root = path.join(parent, LIBRARY_FOLDER_NAME);
  try {
    // Exclusive creation prevents reusing an existing or partially created library.
    fs.mkdirSync(root);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('A Memory Vault Library folder already exists here. Open it or choose another location.');
    }
    throw error;
  }
  const paths = libraryPaths(root);
  fs.mkdirSync(paths.archivePath);
  fs.closeSync(fs.openSync(paths.databasePath, 'wx'));
  return activateLibrary(root, prepareDatabase, { create: true });
}

function openLibrary(selectedPath, prepareDatabase) {
  const { id } = readSelection();
  return activateLibrary(existingLibraryRoot(selectedPath), prepareDatabase, { expectedId: id });
}

function openRestoredLibrary(folder, id, prepareDatabase) {
  if (!UUID.test(id)) throw new Error('The restored library identity is missing.');
  return activateLibrary(nativeRoot(folder), prepareDatabase, { expectedId: id });
}

function resumeLibrary(prepareDatabase) {
  const { id, libraryPath } = readSelection();
  // A path-only legacy setting cannot tell us which drive is present.
  if (id) activateLibrary(nativeRoot(libraryPath), prepareDatabase, { expectedId: id, save: false });
}

function getLibraryStatus() {
  let libraryPath = null;
  try {
    ({ libraryPath } = readSelection());
    if (active) {
      const session = assertActiveLibrary();
      return { configured: true, libraryPath: session.root, reconnectRequired: false };
    }
    if (!libraryPath) {
      const candidates = [path.join(app.getPath('userData'), 'MemoryVault')];
      if (app.isPackaged) candidates.push(path.dirname(process.execPath));
      libraryPath = candidates.find((candidate) => {
        const { databasePath, archivePath } = libraryPaths(candidate);
        return fs.existsSync(databasePath) && fs.existsSync(archivePath);
      }) || null;
    }
    return { configured: false, libraryPath, reconnectRequired: Boolean(libraryPath) };
  } catch {
    closeLibrary();
    return { configured: false, libraryPath, reconnectRequired: true };
  }
}

function resolveStorageRoot() {
  return assertActiveLibrary().root;
}

function resolveArchiveFilePath(relativePath) {
  if (!relativePath) return null;
  if (!active) throw new Error(UNAVAILABLE);
  const { root, archivePath } = active;
  const cleaned = relativePath.startsWith('file://') ? fileURLToPath(relativePath) : relativePath;
  const normalized = cleaned.replace(/\\/g, '/');
  const candidate = path.resolve(root, normalized);
  return candidate !== archivePath && isSameOrInside(archivePath, candidate) ? candidate : null;
}

module.exports = {
  LIBRARY_FOLDER_NAME,
  ARCHIVE_FOLDER_NAME,
  DATABASE_FILENAME,
  SETTINGS_FILENAME,
  BACKUP_MANIFEST,
  INCOMPLETE_PREFIX,
  INCOMPLETE_MARKER,
  assertOutsideLibrary,
  existsEntry,
  databaseId,
  probeDatabase,
  getSettingsPath,
  readSettings,
  writeSettings,
  createLibrary,
  openLibrary,
  openRestoredLibrary,
  resumeLibrary,
  getLibraryStatus,
  assertActiveLibrary,
  closeLibrary,
  isSameOrInside,
  normalizeWindowsPath,
  resolveStorageRoot,
  resolveArchiveFilePath,
};
