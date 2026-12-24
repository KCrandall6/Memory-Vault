import storageRoot from './storage-root.cjs';
import Database from 'better-sqlite3';

// Diagnostic for an already selected library. It never initializes storage.
export function testDatabase() {
  const { databasePath } = storageRoot.assertActiveLibrary();
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    return database.pragma('quick_check', { simple: true }) === 'ok';
  } finally {
    database.close();
  }
}
