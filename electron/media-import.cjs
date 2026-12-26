const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const storage = require('./storage-root.cjs');
const database = require('./database.cjs');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const STAGING_DIRECTORY = '.memory-vault-imports';
const running = new Set();

function operationId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('This import is missing its retry ID. Select the file again.');
  return value.toLowerCase();
}

function hasJournal(connection) {
  return Boolean(connection.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'MediaImportOperations'").get());
}

function rowFor(connection, id) {
  return connection.prepare('SELECT * FROM MediaImportOperations WHERE operation_id = ?').get(id);
}

function fileNameFor(filePath, id) {
  const safe = name => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
  const extension = safe(path.extname(filePath)).slice(0, 20);
  const base = safe(path.basename(filePath, path.extname(filePath))).slice(0, 90);
  return base + '_' + id + extension;
}

function ensureJournal(connection) {
  connection.exec('CREATE TABLE IF NOT EXISTS MediaImportOperations (' +
    'operation_id TEXT PRIMARY KEY, file_name TEXT NOT NULL, request_json TEXT, ' +
    'source_stamp TEXT, verified_sha TEXT, verified_size INTEGER, media_id INTEGER)');
}

function requestFor(input) {
  if (typeof input?.filePath !== 'string' || !path.isAbsolute(input.filePath)) throw new Error('Select the original media file again.');
  if (!input.metadata || !Number.isSafeInteger(Number(input.metadata.mediaTypeId)) || Number(input.metadata.mediaTypeId) < 1) {
    throw new Error('Choose a media type before saving.');
  }
  return JSON.stringify({ filePath: input.filePath, metadata: input.metadata });
}

function stamp(location) {
  const info = fs.lstatSync(location, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('The import needs a regular file.');
  return { signature: [info.dev, info.ino, info.size, info.mtimeNs].join(':'), size: Number(info.size), links: info.nlink };
}

function pathsFor(session, row, create = false) {
  const id = operationId(row.operation_id);
  if (row.file_name !== fileNameFor(JSON.parse(row.request_json).filePath, id)) {
    throw new Error('The stored import filename is invalid.');
  }
  const directory = path.join(session.root, STAGING_DIRECTORY);
  if (create && !storage.existsEntry(directory)) fs.mkdirSync(directory);
  if (storage.existsEntry(directory) &&
      (!fs.lstatSync(directory).isDirectory() || path.relative(directory, storage.normalizeWindowsPath(fs.realpathSync.native(directory))) !== '')) {
    throw new Error('The import staging folder must be a regular folder without links or junctions.');
  }
  return {
    staged: path.join(directory, id + '.part'),
    published: path.join(session.archivePath, row.file_name),
    relative: path.join(storage.ARCHIVE_FOLDER_NAME, row.file_name),
  };
}

function removeStaging(location) {
  if (!storage.existsEntry(location)) return;
  if (stamp(location).links > 1n) throw new Error('The staged import file has an unexpected link.');
  fs.unlinkSync(location);
}

async function digest(file, check) {
  check();
  const before = stamp(file);
  const hash = createHash('sha256');
  let bytes = 0;
  let checkedBytes = 0;
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk);
    bytes += chunk.length;
    if (bytes - checkedBytes >= 8 * 1024 * 1024) {
      check();
      checkedBytes = bytes;
    }
  }
  check();
  if (stamp(file).signature !== before.signature || bytes !== before.size) throw new Error('An import file changed while it was being read. Try again.');
  return { sha: hash.digest('hex'), size: bytes, signature: before.signature };
}

function existingResult(connection, row) {
  if (!connection.prepare('SELECT 1 FROM Media WHERE id = ?').get(row.media_id)) {
    throw new Error('This import was already completed and the memory was later deleted. Select the file again to import a new copy.');
  }
  return { success: true, mediaId: row.media_id };
}

async function copyAndVerify(connection, row, source, staged, check) {
  check();
  removeStaging(staged);
  const current = stamp(source);
  if (row.source_stamp && row.source_stamp !== current.signature) {
    throw new Error('The source file has changed. Discard this pending import and select the file again.');
  }
  connection.prepare('UPDATE MediaImportOperations SET source_stamp = ?, verified_sha = NULL, verified_size = NULL WHERE operation_id = ?')
    .run(current.signature, row.operation_id);
  try {
    await fsp.copyFile(source, staged, fs.constants.COPYFILE_EXCL);
    check();
    const original = await digest(source, check);
    const copy = await digest(staged, check);
    if (original.signature !== current.signature || original.size !== copy.size || original.sha !== copy.sha) {
      throw new Error('The copied media does not match the original. Retry the import.');
    }
    if (!(fs.statSync(staged).mode & 0o200)) fs.chmodSync(staged, 0o600);
    const descriptor = fs.openSync(staged, 'r+');
    try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
    check();
    connection.prepare('UPDATE MediaImportOperations SET verified_sha = ?, verified_size = ? WHERE operation_id = ?')
      .run(copy.sha, copy.size, row.operation_id);
    return copy;
  } catch (error) {
    check();
    removeStaging(staged);
    throw error;
  }
}

async function saveMedia(input) {
  const id = operationId(input?.operationId);
  const session = storage.assertActiveLibrary();
  const check = () => storage.assertActiveLibrary(session);
  const { connection } = session;
  const runningKey = session.id + ':' + id;
  if (running.has(runningKey)) throw new Error('This file is already being imported.');
  running.add(runningKey);
  try {
    ensureJournal(connection);
    let row = rowFor(connection, id);
    if (row && row.media_id !== null) return existingResult(connection, row);
    if (!row) {
      const request = requestFor(input);
      connection.prepare('INSERT INTO MediaImportOperations (operation_id, file_name, request_json) VALUES (?, ?, ?)')
        .run(id, fileNameFor(input.filePath, id), request);
      row = rowFor(connection, id);
    } else if (input.filePath !== undefined && requestFor(input) !== row.request_json) {
      throw new Error('This retry belongs to the original file and details. Discard the pending import to start a new one.');
    }

    const request = JSON.parse(row.request_json);
    check();
    const files = pathsFor(session, row, true);
    const isPublished = storage.existsEntry(files.published);
    const hasVerifiedStage = row.verified_sha && storage.existsEntry(files.staged);
    if (isPublished && (!row.verified_sha || hasVerifiedStage)) {
      throw new Error('An unexpected file already occupies this import location. It was left untouched.');
    }
    let verified;
    if (isPublished || hasVerifiedStage) {
      verified = await digest(isPublished ? files.published : files.staged, check);
      if (verified.sha !== row.verified_sha || verified.size !== row.verified_size) {
        throw new Error('The recovered file no longer matches the verified import. It was left untouched.');
      }
    } else {
      verified = await copyAndVerify(connection, row, fs.realpathSync.native(request.filePath), files.staged, check);
    }

    check();
    // The verified intent is already durable. Publish before opening the media transaction.
    {
      if (stamp(isPublished ? files.published : files.staged).signature !== verified.signature) {
        throw new Error('The verified file changed before the import could finish.');
      }
      if (!isPublished) {
        if (storage.existsEntry(files.published)) throw new Error('The archive already has a file at the import location.');
        fs.renameSync(files.staged, files.published);
      }
    }
    check();
    const mediaId = database.commitMediaImport(id, request.metadata, row.file_name, files.relative);
    return { success: true, mediaId };
  } finally {
    running.delete(runningKey);
  }
}

function listMediaImports() {
  const { connection } = storage.assertActiveLibrary();
  if (!hasJournal(connection)) return [];
  const pending = connection.prepare('SELECT operation_id, request_json FROM MediaImportOperations WHERE media_id IS NULL ORDER BY rowid').all()
    .map(row => {
      const request = JSON.parse(row.request_json);
      return { operationId: row.operation_id, fileName: path.basename(request.filePath), saved: false };
    });
  const recent = connection.prepare(
    'SELECT operation_id, Media.file_name FROM MediaImportOperations JOIN Media ON Media.id = media_id ORDER BY Media.id DESC LIMIT 30'
  ).all().map(row => ({
    operationId: row.operation_id,
    fileName: row.file_name.replace('_' + row.operation_id, ''),
    saved: true,
  }));
  return [...pending, ...recent];
}

async function discardImport(value) {
  const id = operationId(value);
  const session = storage.assertActiveLibrary();
  const check = () => storage.assertActiveLibrary(session);
  const key = session.id + ':' + id;
  if (running.has(key)) throw new Error('Wait for this file to finish importing.');
  running.add(key);
  try {
    const { connection } = session;
    if (!hasJournal(connection)) return { success: true };
    const row = rowFor(connection, id);
    if (!row) return { success: true };
    if (row.media_id !== null) throw new Error('This memory is already saved. Use the library to manage it.');
    const files = pathsFor(session, row);
    if (storage.existsEntry(files.published)) {
      const actual = await digest(files.published, check);
      if (!row.verified_sha || actual.sha !== row.verified_sha || actual.size !== row.verified_size ||
          connection.prepare('SELECT 1 FROM Media WHERE file_path IN (?, ?) OR thumbnail_path IN (?, ?)').get(files.relative, files.published, files.relative, files.published)) {
        throw new Error('The archived file could not be confirmed as part of this pending import. It was left untouched.');
      }
      check();
      fs.unlinkSync(files.published);
    }
    check();
    removeStaging(files.staged);
    connection.prepare('DELETE FROM MediaImportOperations WHERE operation_id = ? AND media_id IS NULL').run(id);
    return { success: true };
  } finally {
    running.delete(key);
  }
}

function assertNoUncommittedArchiveFiles(session) {
  if (!hasJournal(session.connection)) return;
  const pending = session.connection.prepare('SELECT * FROM MediaImportOperations WHERE media_id IS NULL').all();
  if (pending.some(row => storage.existsEntry(pathsFor(session, row).published))) {
    throw new Error('An interrupted import has a file in the archive. Retry or discard it on Upload Memories before making a copy.');
  }
}

module.exports = { saveMedia, listMediaImports, discardImport, assertNoUncommittedArchiveFiles };
