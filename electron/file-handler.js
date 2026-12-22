import path from 'node:path';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import storageRoot from './storage-root.cjs';

const { assertActiveLibrary, ARCHIVE_FOLDER_NAME } = storageRoot;

function generateUniqueFilename(originalFilename) {
  const timestamp = Date.now();
  const randomString = Math.random().toString(36).substring(2, 8);
  const ext = path.extname(originalFilename);
  const name = path.basename(originalFilename, ext);
  return `${name}_${timestamp}_${randomString}${ext}`;
}

export async function processMediaFile(sourcePath, filename) {
  const session = assertActiveLibrary();
  const fileName = generateUniqueFilename(filename);
  const filePath = path.join(session.archivePath, fileName);
  await fs.copyFile(sourcePath, filePath, constants.COPYFILE_EXCL);
  assertActiveLibrary(session);
  return { filePath, fileName, relativePath: path.join(ARCHIVE_FOLDER_NAME, fileName), thumbnail: null };
}
