declare module './storage-root.cjs' {
  interface LibrarySession {
    root: string;
    archivePath: string;
    databasePath: string;
    id: string;
  }

  type LibraryStatus =
    | { configured: true; libraryPath: string; reconnectRequired: false }
    | { configured: false; libraryPath: string | null; reconnectRequired: boolean };

  type Settings = { activeLibraryPath?: string; activeLibraryId?: string; [key: string]: unknown };
  type PrepareDatabase = (connection: import('better-sqlite3').Database) => void;

  const storageRoot: {
    LIBRARY_FOLDER_NAME: string;
    ARCHIVE_FOLDER_NAME: string;
    DATABASE_FILENAME: string;
    SETTINGS_FILENAME: string;
    getSettingsPath: () => string;
    readSettings: () => Settings;
    writeSettings: (settings: Settings) => void;
    createLibrary: (parent: string, prepare: PrepareDatabase) => string;
    openLibrary: (folder: string, prepare: PrepareDatabase) => string;
    openRestoredLibrary: (folder: string, id: string, prepare: PrepareDatabase) => string;
    assertOutsideLibrary: (folder: string) => void;
    resumeLibrary: (prepare: PrepareDatabase) => void;
    getLibraryStatus: () => LibraryStatus;
    assertActiveLibrary: (expected?: LibrarySession) => LibrarySession;
    closeLibrary: () => void;
    normalizeWindowsPath: (location: string) => string;
    isSameOrInside: (parent: string, candidate: string) => boolean;
    resolveStorageRoot: () => string;
    resolveArchiveFilePath: (relativePath?: string | null) => string | null;
  };

  export default storageRoot;
}
