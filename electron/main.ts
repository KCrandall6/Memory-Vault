// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./storage-root.d.ts" />
// electron/main.ts - cleaned version
import { app, BrowserWindow, ipcMain, dialog, shell, type IpcMainInvokeEvent } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { sameDocument, isTrustedSender, isInside, validId, safePayload } from './renderer-security.cjs';
import path from 'path';
import fs from 'fs/promises';
// @ts-expect-error - CommonJS helper declaration is not resolved by bundler mode
import storageRoot from './storage-root.cjs';


// Import database operations - keep this as CommonJS import
// @ts-expect-error - CommonJS database module has no TypeScript declarations
import dbOperations from './database.cjs';


// Import file handler as ES module
import { saveMedia, listMediaImports, discardImport } from './media-import.cjs';
import { createVaultCopy, restoreBackup, type VaultTransferProgress } from './vault-copy.cjs';
import { runTransfer, runMutation } from './library-operations.cjs';
import { setupUpdater, scheduleAutomaticUpdateCheck } from './updater.js';

const {
  ARCHIVE_FOLDER_NAME,
  DATABASE_FILENAME,
  SETTINGS_FILENAME,
  getSettingsPath,
  createLibrary,
  openLibrary,
  openRestoredLibrary,
  assertOutsideLibrary,
  readSettings,
  writeSettings,
  resumeLibrary,
  assertActiveLibrary,
  closeLibrary,
  getLibraryStatus: getStorageStatus,
  isSameOrInside,
  normalizeWindowsPath,
  resolveArchiveFilePath,
  resolveStorageRoot
} = storageRoot;

// ES module compatible dirname
const currentFilePath = import.meta.url;
const currentDir = path.dirname(fileURLToPath(currentFilePath));

// Set up app paths
process.env.APP_ROOT = path.join(currentDir, '..');
export const VITE_DEV_SERVER_URL = app.isPackaged ? undefined : process.env['VITE_DEV_SERVER_URL'];
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron');
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');
process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? path.join(process.env.APP_ROOT, 'public') : RENDERER_DIST;
const APP_ICON_PATH = path.join(process.env.VITE_PUBLIC, 'memory-vault-logo.png');
const DEBUG_MEMORY_VAULT = process.env.MEMORY_VAULT_DEBUG === '1';
const OPEN_DEVTOOLS = process.env.MEMORY_VAULT_OPEN_DEVTOOLS === '1';
function debugLog(...args: unknown[]) {
  if (DEBUG_MEMORY_VAULT) console.log(...args);
}


const rendererUrl = VITE_DEV_SERVER_URL ?? pathToFileURL(path.join(RENDERER_DIST, 'index.html')).href;
const selectedMedia = new Set<string>();

function requireTrustedRenderer(event: IpcMainInvokeEvent) {
  if (!isTrustedSender(event, win?.webContents, rendererUrl)) {
    throw new Error('This request came from an unrecognized window.');
  }
}

function authorizedMediaPath(request: string, allowSelection = false): string | null {
  const session = assertActiveLibrary();
  const input = request.startsWith('file:') ? fileURLToPath(request) : request;
  if (allowSelection && path.isAbsolute(input)) {
    const selected = normalizeWindowsPath(realpathSync.native(input));
    if (selectedMedia.has(selected) && statSync(selected).isFile()) return selected;
  }
  const candidate = resolveArchiveFilePath(input);
  if (!candidate) return null;
  const actual = normalizeWindowsPath(realpathSync.native(candidate));
  return isInside(session.archivePath, actual) && statSync(actual).isFile() ? actual : null;
}

function configureRenderer(window: BrowserWindow) {
  const contents = window.webContents;
  const browserSession = contents.session;
  browserSession.setPermissionRequestHandler((_contents, permission, answer) => {
    debugLog('Denied renderer permission:', permission);
    answer(false);
  });
  browserSession.setPermissionCheckHandler(() => false);
  contents.on('will-navigate', (event, target) => {
    if (!sameDocument(target, rendererUrl)) event.preventDefault();
  });
  contents.on('will-redirect', (event, target) => {
    if (!sameDocument(target, rendererUrl)) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', event => event.preventDefault());
  browserSession.webRequest.onBeforeRequest({ urls: ['file:///*'] }, (request, response) => {
    try {
      const mediaPath = fileURLToPath(request.url);
      if (isInside(RENDERER_DIST, mediaPath)) return response({ cancel: false });
      response({ cancel: !authorizedMediaPath(mediaPath) });
    } catch {
      response({ cancel: true });
    }
  });
}

function getMimeType(filePath: string) {
  const ext = path.extname(filePath).toLowerCase().substring(1);

  if (['jpg', 'jpeg'].includes(ext)) return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'mp4') return 'video/mp4';
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'wav') return 'audio/wav';

  return 'application/octet-stream';
}


type VaultFileDetail = {
  id?: number;
  title?: string | null;
  fileName: string;
  filePath: string;
  mediaType?: string | null;
};

type VaultMediaRecord = {
  id: number;
  title?: string | null;
  file_name?: string | null;
  file_path?: string | null;
  media_type?: string | null;
};

const createdVaultOutputFolders = new Set<string>();

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function getFileSize(targetPath: string): Promise<number> {
  try {
    const stats = await fs.stat(targetPath);
    return stats.isFile() ? stats.size : 0;
  } catch {
    return 0;
  }
}

async function getDirectorySize(targetPath: string): Promise<number> {
  let total = 0;

  async function walk(directory: string) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    await Promise.all(entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
      } else if (entry.isFile()) {
        total += await getFileSize(entryPath);
      }
    }));
  }

  await walk(targetPath);
  return total;
}

async function listArchiveFiles(archivePath: string, vaultRoot: string): Promise<Array<{ absolutePath: string; relativePath: string; size: number }>> {
  const files: Array<{ absolutePath: string; relativePath: string; size: number }> = [];

  async function walk(directory: string) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
      } else if (entry.isFile()) {
        const relativePath = path.relative(vaultRoot, entryPath).replace(/\\/g, '/');
        files.push({
          absolutePath: entryPath,
          relativePath,
          size: await getFileSize(entryPath)
        });
      }
    }
  }

  await walk(archivePath);
  return files;
}

async function getDiskStats(targetPath: string) {
  try {
    const stats = await fs.statfs(targetPath);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const usedBytes = Math.max(totalBytes - freeBytes, 0);
    const usedPercent = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : null;
    return { freeBytes, totalBytes, usedBytes, usedPercent };
  } catch (error) {
    console.warn('Disk statistics unavailable:', error);
    return { freeBytes: null, totalBytes: null, usedBytes: null, usedPercent: null };
  }
}

function getVaultPaths(vaultRoot = resolveStorageRoot()) {
  const archivePath = path.join(vaultRoot, ARCHIVE_FOLDER_NAME);
  const databasePath = path.join(vaultRoot, DATABASE_FILENAME);

  return {
    vaultRoot,
    libraryPath: vaultRoot,
    settingsPath: getSettingsPath(),
    settingsFileName: SETTINGS_FILENAME,
    databasePath,
    databaseFileName: DATABASE_FILENAME,
    archivePath,
    archiveFolderName: ARCHIVE_FOLDER_NAME
  };
}

async function chooseCreateNewLibrary() {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Choose where to keep your memories',
    properties: ['openDirectory', 'createDirectory']
  });
  if (canceled || filePaths.length === 0) return { success: false, canceled: true };
  createLibrary(filePaths[0], dbOperations.prepareDatabase);
  return { success: true, paths: getVaultPaths() };
}

async function chooseOpenExistingLibrary() {
  const status = getStorageStatus();
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: status.reconnectRequired ? 'Reconnect existing library' : 'Open an Existing Memory Vault Library',
    defaultPath: status.libraryPath ?? undefined,
    properties: ['openDirectory']
  });
  if (canceled || filePaths.length === 0) return { success: false, canceled: true };
  openLibrary(filePaths[0], dbOperations.prepareDatabase);
  return { success: true, paths: getVaultPaths() };
}

function getLibraryStatus() {
  const status = getStorageStatus();
  return {
    configured: status.configured,
    activeLibraryPath: status.libraryPath,
    reconnectRequired: status.reconnectRequired,
    onboardingCompleted: readSettings().onboardingCompleted === true,
    paths: status.configured ? getVaultPaths(status.libraryPath) : null
  };
}

function transferProgress(event: IpcMainInvokeEvent) {
  return (progress: VaultTransferProgress) => {
    if (!event.sender.isDestroyed()) event.sender.send('vault-transfer-progress', progress);
  };
}

async function chooseCopyDestination(event: IpcMainInvokeEvent, kind: 'backup' | 'shareable-copy') {
  const session = assertActiveLibrary();
  const selection = await dialog.showOpenDialog({
    title: kind === 'backup' ? 'Choose backup destination' : 'Choose shareable copy destination',
    properties: ['openDirectory', 'createDirectory']
  });
  if (selection.canceled || !selection.filePaths.length) return { success: false, canceled: true };
  const result = await createVaultCopy(session, selection.filePaths[0], kind, transferProgress(event));
  createdVaultOutputFolders.add(path.normalize(result.destinationPath));
  return result;
}

async function chooseBackupToRestore(event: IpcMainInvokeEvent) {
  const source = await dialog.showOpenDialog({ title: 'Choose a verified backup folder', properties: ['openDirectory'] });
  if (source.canceled || !source.filePaths.length) return { success: false, canceled: true };
  const destination = await dialog.showOpenDialog({
    title: 'Choose where to create the restored library',
    properties: ['openDirectory', 'createDirectory']
  });
  if (destination.canceled || !destination.filePaths.length) return { success: false, canceled: true };
  const result = await restoreBackup(source.filePaths[0], destination.filePaths[0],
    [readSettings().activeLibraryPath], transferProgress(event));
  createdVaultOutputFolders.add(path.normalize(result.destinationPath));
  try {
    openRestoredLibrary(result.destinationPath, result.libraryId, dbOperations.prepareDatabase);
  } catch (error) {
    console.error('Unable to activate verified restored library:', error);
    throw new Error('The restored copy was verified but could not be opened. It is at ' + result.destinationPath);
  }
  return result;
}

async function buildVaultHealth() {
  const paths = getVaultPaths();
  const [vaultRootExists, databaseExists, archiveExists] = await Promise.all([
    pathExists(paths.vaultRoot),
    pathExists(paths.databasePath),
    pathExists(paths.archivePath)
  ]);

  const warnings: string[] = [];
  if (!vaultRootExists) warnings.push('Vault folder is missing or cannot be accessed.');
  if (!databaseExists) warnings.push('Database file is missing.');
  if (!archiveExists) warnings.push('Media archive folder is missing.');

  const statistics = await dbOperations.getVaultStatistics();
  if (!statistics.databaseConnected) {
    warnings.push('Database connection is unavailable.');
  }

  const archiveFiles = archiveExists ? await listArchiveFiles(paths.archivePath, paths.vaultRoot) : [];
  const referencedRelativePaths = new Set<string>();
  const missingFiles: VaultFileDetail[] = [];

  await Promise.all(((statistics.mediaFiles || []) as VaultMediaRecord[]).map(async (media) => {
    const rawPath = String(media.file_path || '');
    if (!rawPath) return;

    const absolutePath = resolveArchiveFilePath(rawPath);
    const relativePath = path.isAbsolute(rawPath)
      ? path.relative(paths.vaultRoot, rawPath).replace(/\\/g, '/')
      : rawPath.replace(/\\/g, '/');

    referencedRelativePaths.add(relativePath);
    if (!absolutePath || !(await pathExists(absolutePath))) {
      missingFiles.push({
        id: media.id,
        title: media.title,
        fileName: media.file_name || path.basename(rawPath),
        filePath: rawPath,
        mediaType: media.media_type
      });
    }
  }));

  const orphanFiles = archiveFiles
    .filter((file) => !referencedRelativePaths.has(file.relativePath))
    .map((file) => ({
      fileName: path.basename(file.absolutePath),
      filePath: file.relativePath,
      size: file.size
    }));

  const [databaseSizeBytes, archiveSizeBytes, disk] = await Promise.all([
    getFileSize(paths.databasePath),
    archiveExists ? getDirectorySize(paths.archivePath) : Promise.resolve(0),
    getDiskStats(paths.vaultRoot)
  ]);

  const status = warnings.length === 0 && missingFiles.length === 0 ? 'healthy' : 'needs_attention';

  return {
    paths,
    health: {
      status,
      vaultRoot: vaultRootExists ? 'healthy' : 'missing',
      databaseFile: databaseExists ? 'healthy' : 'missing',
      archiveFolder: archiveExists ? 'healthy' : 'missing',
      databaseConnection: statistics.databaseConnected ? 'healthy' : 'unknown',
      warnings
    },
    storage: {
      archiveSizeBytes,
      databaseSizeBytes,
      diskFreeBytes: disk.freeBytes,
      diskTotalBytes: disk.totalBytes,
      diskUsedBytes: disk.usedBytes,
      diskUsedPercent: disk.usedPercent
    },
    totals: statistics.totals,
    integrity: {
      missingFilesCount: missingFiles.length,
      orphanFilesCount: orphanFiles.length,
      missingFiles: missingFiles.slice(0, 20),
      orphanFiles: orphanFiles.slice(0, 20)
    }
  };
}

// Set up IPC handlers
function setupIpcHandlers() {
  const handle = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => {
    ipcMain.handle(channel, (event, ...args) => {
      requireTrustedRenderer(event);
      if (!safePayload(args)) throw new Error("Invalid Memory Vault request.");
      return handler(event, ...args);
    });
  };
  const handleMutation = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => {
    handle(channel, (event, ...args) => runMutation(() => handler(event, ...args)));
  };

  handle('get-library-status', async () => getLibraryStatus());
  handle('complete-onboarding', () => {
    assertActiveLibrary();
    writeSettings({ ...readSettings(), onboardingCompleted: true });
  });

  handleMutation('choose-create-new-library', async () => {
    try {
      return await chooseCreateNewLibrary();
    } catch (error) {
      console.error('Error creating Memory Vault Library:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unable to create Memory Vault Library.' };
    }
  });

  handleMutation('choose-open-existing-library', async () => {
    try {
      return await chooseOpenExistingLibrary();
    } catch (error) {
      console.error('Error opening Memory Vault Library:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unable to open Memory Vault Library.' };
    }
  });

  handle('get-library-paths', async () => getVaultPaths());

  handle('get-vault-settings', async () => {
    try {
      return getVaultPaths();
    } catch (error) {
      console.error('Error getting vault settings:', error);
      return { error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  handle('open-vault-folder', async () => {
    try {
      const result = await shell.openPath(getVaultPaths().vaultRoot);
      return { success: result.length === 0, error: result || undefined };
    } catch (error) {
      console.error('Error opening vault folder:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  handle('open-archive-folder', async () => {
    try {
      const result = await shell.openPath(getVaultPaths().archivePath);
      return { success: result.length === 0, error: result || undefined };
    } catch (error) {
      console.error('Error opening archive folder:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  handle('get-vault-health', async () => {
    try {
      return await buildVaultHealth();
    } catch (error) {
      console.error('Error getting vault health:', error);
      return { error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  const handleTransfer = (channel: string, handler: (event: IpcMainInvokeEvent) => Promise<unknown>) => {
    handle(channel, (event) => runTransfer(async () => {
      try {
        return await handler(event);
      } catch (error) {
        console.error('Vault transfer failed:', error);
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (code === 'ENOSPC') {
          return { success: false, error: 'The destination drive ran out of space. Free space or choose another drive, then try again.' };
        }
        if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
          return { success: false, error: 'Memory Vault could not access a file or folder. Check permissions and write protection, then try again.' };
        }
        return { success: false, error: error instanceof Error ? error.message : 'Unable to complete the library copy.' };
      }
    }));
  };
  handleTransfer('create-vault-backup', event => chooseCopyDestination(event, 'backup'));
  handleTransfer('create-vault-shareable-copy', event => chooseCopyDestination(event, 'shareable-copy'));
  handleTransfer('restore-vault-backup', chooseBackupToRestore);

  handle('open-vault-output-folder', async (_event, folderPath: string) => {
    try {
      const normalizedFolderPath = path.normalize(folderPath || '');
      if (!createdVaultOutputFolders.has(normalizedFolderPath)) {
        return { success: false, error: 'This folder was not created during the current Memory Vault session.' };
      }

      const result = await shell.openPath(normalizedFolderPath);
      return { success: result.length === 0, error: result || undefined };
    } catch (error) {
      console.error('Error opening vault output folder:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  // File selection handler
  handle('select-files', async () => {
    debugLog('Showing file dialog...');
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Media Files', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'mp3', 'wav', 'pdf', 'doc', 'docx'] }
      ]
    });
    
    if (canceled) {
      return [];
    }
    
    // Return basic file info
    return Promise.all(filePaths.map(async (filePath) => {
      const actual = await fs.realpath(filePath);
      const stats = await fs.stat(actual);
      if (!stats.isFile()) throw new Error("Select a regular media file.");
      selectedMedia.add(normalizeWindowsPath(realpathSync.native(actual)));
      return {
        path: filePath,
        name: path.basename(filePath),
        size: stats.size,
        type: path.extname(filePath).toLowerCase(),
        lastModified: stats.mtime.getTime()
      };
    }));
  });
  
  // File preview handler
  handle('get-file-preview', async (_, filePathOrUrl: string) => {
    try {
      assertActiveLibrary();
      if (typeof filePathOrUrl !== 'string') return null;
      const previewPath = authorizedMediaPath(filePathOrUrl, true);
      if (!previewPath) {
        return null;
      }

      debugLog('Generating preview for:', previewPath);

      const data = await fs.readFile(previewPath);
      const base64 = data.toString('base64');
      const mimeType = getMimeType(previewPath);

      debugLog('Preview generated with mime type:', mimeType);
      return {
        dataUrl: `data:${mimeType};base64,${base64}`,
        mimeType
      };
    } catch (error) {
      console.error('Error reading file:', error);
      return null;
    }
  });
  
  // Database query handlers
  handle('get-media-types', async () => {
    try {
      const types = await dbOperations.getMediaTypes();
      debugLog('Media types from database:', types);
      return types.length > 0 ? types : [
        { id: 1, name: 'Image' },
        { id: 2, name: 'Video' },
        { id: 3, name: 'Document' },
        { id: 4, name: 'Audio' }
      ];
    } catch (error) {
      console.error('Error getting media types:', error);
      return [
        { id: 1, name: 'Image' },
        { id: 2, name: 'Video' },
        { id: 3, name: 'Document' },
        { id: 4, name: 'Audio' }
      ];
    }
  });
  
  handle('get-collections', async () => {
    try {
      return await dbOperations.getCollections();
    } catch (error) {
      console.error('Error getting collections:', error);
      return [
        { id: 1, name: 'Family Vacation 2023' },
        { id: 2, name: 'Wedding Anniversary' },
        { id: 3, name: 'Birthday Party' }
      ];
    }
  });
  
  handle('get-tags', async () => {
    try {
      return await dbOperations.getTags();
    } catch (error) {
      console.error('Error getting tags:', error);
      return [
        { id: 1, name: 'family' },
        { id: 2, name: 'vacation' },
        { id: 3, name: 'birthday' }
      ];
    }
  });
  
  handle('get-people', async () => {
    try {
      return await dbOperations.getPeople();
    } catch (error) {
      console.error('Error getting people:', error);
      return [
        { id: 1, name: 'John Smith' },
        { id: 2, name: 'Jane Smith' },
        { id: 3, name: 'Alex Johnson' }
      ];
    }
  });
  
    handle('search-media', async (_event, criteria) => {
    try {
      return await dbOperations.searchMedia(criteria);
    } catch (error) {
      console.error('Error searching media:', error);
      return [];
    }
  });

  handle('get-media-details', async (_event, id: number) => {
    try {
      if (!validId(id)) throw new Error('Invalid memory ID.');
      return await dbOperations.getMediaDetails(id);
    } catch (error) {
      console.error('Error fetching media details:', error);
      return null;
    }
  });

  handle('get-dashboard-summary', async () => {
    try {
      return await dbOperations.getDashboardSummary();
    } catch (error) {
      console.error('Error getting dashboard summary:', error);
      return {
        totalMedia: 0,
        collectionsCount: 0,
        peopleCount: 0,
        tagsCount: 0,
        mediaTypeCounts: {}
      };
    }
  });


  handle('get-collection-summaries', async () => {
    try {
      return await dbOperations.getCollectionSummaries();
    } catch (error) {
      console.error('Error getting collection summaries:', error);
      return [];
    }
  });

  handle('get-collection-media', async (_event, collectionId: number | string) => {
    try {
      if (collectionId !== 'ungrouped' && !validId(collectionId)) throw new Error('Invalid collection ID.');
      return await dbOperations.getCollectionMedia(collectionId);
    } catch (error) {
      console.error('Error getting collection media:', error);
      return [];
    }
  });

  handle('get-people-summaries', async () => {
    try {
      return await dbOperations.getPeopleSummaries();
    } catch (error) {
      console.error('Error getting people summaries:', error);
      return [];
    }
  });

  handle('get-person-media', async (_event, personId: number) => {
    try {
      if (!validId(personId)) throw new Error('Invalid person ID.');
      return await dbOperations.getPersonMedia(personId);
    } catch (error) {
      console.error('Error getting person media:', error);
      return [];
    }
  });

  handle('get-tag-summaries', async () => {
    try {
      return await dbOperations.getTagSummaries();
    } catch (error) {
      console.error('Error getting tag summaries:', error);
      return [];
    }
  });

  handle('get-tag-media', async (_event, tagId: number) => {
    try {
      if (!validId(tagId)) throw new Error('Invalid tag ID.');
      return await dbOperations.getTagMedia(tagId);
    } catch (error) {
      console.error('Error getting tag media:', error);
      return [];
    }
  });

  handle('get-date-summaries', async () => {
    try {
      return await dbOperations.getDateSummaries();
    } catch (error) {
      console.error('Error getting date summaries:', error);
      return [];
    }
  });

  handle('get-date-media', async (_event, year: string) => {
    try {
      return await dbOperations.getDateMedia(year);
    } catch (error) {
      console.error('Error getting date media:', error);
      return [];
    }
  });


  handleMutation('update-collection-details', async (_event, payload: { id: number; name: string; description?: string }) => {
    try {
      if (!validId(payload?.id) || typeof payload?.name !== 'string') throw new Error('Invalid collection details.');
      const collection = await dbOperations.updateCollectionDetails(payload.id, {
        name: payload.name,
        description: payload.description || ''
      });
      return { success: true, collection };
    } catch (error) {
      console.error('Error updating collection details:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  handleMutation('delete-collection', async (_event, id: number) => {
    try {
      if (!validId(id)) throw new Error('Invalid collection ID.');
      return await dbOperations.deleteCollectionIfEmpty(id);
    } catch (error) {
      console.error('Error deleting collection:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  handleMutation('delete-media', async (_event, id: number) => {
    try {
      if (!validId(id)) throw new Error('Invalid memory ID.');
      const deleted = await dbOperations.deleteMedia(id);
      return { success: deleted };
    } catch (error) {
      console.error('Error deleting media:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });


  handle('get-memory-notes', async (_event, mediaId: number) => {
    try {
      if (!validId(mediaId)) throw new Error('Invalid memory ID.');
      return await dbOperations.getMemoryNotes(mediaId);
    } catch (error) {
      console.error('Error getting memory notes:', error);
      return [];
    }
  });

  handleMutation('add-memory-note', async (_event, mediaId: number, payload: { authorName?: string; content: string }) => {
    try {
      if (!validId(mediaId) || typeof payload?.content !== 'string') throw new Error('Invalid memory note.');
      const note = await dbOperations.addMemoryNote(mediaId, payload);
      return { success: true, note };
    } catch (error) {
      console.error('Error adding memory note:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  handleMutation('update-media-details', async (_event, payload) => {
    try {
      if (!validId(payload?.id)) throw new Error('Invalid memory ID.');
      const updated = await dbOperations.updateMediaWithRelations(payload.id, {
        title: payload.title,
        description: payload.description,
        capture_date: payload.captureDate || null,
        location: payload.location || null,
        collection: payload.collection || null,
        tags: payload.tags || [],
        people: payload.people || [],
        media_type_id: payload.mediaTypeId ? Number(payload.mediaTypeId) : null
      });
      return { success: true, media: updated };
    } catch (error) {
      console.error('Error updating media details:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

    handleMutation('download-media-file', async (_event, payload: { filePath: string; defaultFileName?: string }) => {
    try {
      const session = assertActiveLibrary();
      if (typeof payload?.filePath !== 'string') throw new Error('Choose a library file to export.');
      const absolutePath = authorizedMediaPath(payload.filePath);
      if (!absolutePath) {
        throw new Error('File path was not provided.');
      }

      const defaultFileName = payload.defaultFileName || path.basename(absolutePath);
      const { canceled, filePath } = await dialog.showSaveDialog({
        defaultPath: defaultFileName,
        title: 'Save media as'
      });

      if (canceled || !filePath) {
        return { success: false, canceled: true };
      }

      const destinationParent = await fs.realpath(path.dirname(filePath));
      const destination = path.join(destinationParent, path.basename(filePath));
      const existingDestination = await fs.lstat(destination).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      assertActiveLibrary(session);
      if (isSameOrInside(session.root, destination) || existingDestination?.isSymbolicLink() || (existingDestination?.nlink ?? 0) > 1) {
        return { success: false, error: 'Save exported files outside your library to a regular file.' };
      }
      assertOutsideLibrary(destinationParent);
      if (authorizedMediaPath(payload.filePath) !== absolutePath) throw new Error('The archive file changed before export.');
      await fs.copyFile(absolutePath, destination);
      return { success: true };
    } catch (error) {
      console.error('Error downloading media file:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  const importResult = async (operation: () => Promise<unknown>) => {
    try {
      return await operation();
    } catch (error) {
      console.error('Media import failed:', error);
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code === 'ENOSPC' || code === 'SQLITE_FULL') {
        return { success: false, error: 'The library drive ran out of space. Free up space, then retry this file.' };
      }
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'SQLITE_READONLY') {
        return { success: false, error: 'Memory Vault could not access the file or library. Check permissions and write protection, then retry.' };
      }
      if (code === 'ENOENT') {
        return { success: false, error: 'An import file or folder is missing. Reconnect the drive or restore the source file before retrying.' };
      }
      if (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')) {
        return { success: false, error: 'The memory details could not be saved. Discard this pending import and enter the details again.' };
      }
      return { success: false, error: error instanceof Error ? error.message : 'Unable to complete this import.' };
    }
  };
  handleMutation('save-media', (_, data) => importResult(async () => {
    if (typeof data?.filePath !== 'string' || !path.isAbsolute(data.filePath) ||
        !selectedMedia.has(normalizeWindowsPath(realpathSync.native(data.filePath)))) {
      throw new Error('Select the original media file using the file picker.');
    }
    return saveMedia(data);
  }));
  handleMutation('retry-media-import', (_, operationId: string) => importResult(() => saveMedia({ operationId })));
  handleMutation('discard-media-import', (_, operationId: string) => importResult(() => discardImport(operationId)));
  handle('list-media-imports', () => listMediaImports());
}

// Window management
let win: BrowserWindow | null;

function createWindow() {
  win = new BrowserWindow({
    icon: APP_ICON_PATH,
    webPreferences: {
      preload: path.join(currentDir, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    },
    width: 1200,
    height: 800,
  });

  configureRenderer(win);
  win.on("closed", () => selectedMedia.clear());

  if (VITE_DEV_SERVER_URL && OPEN_DEVTOOLS) {
    win.webContents.openDevTools({ mode: 'detach' });
  }

  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', (new Date).toLocaleString());
    scheduleAutomaticUpdateCheck();
  });

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'));
  }
}

const isPrivateBeta = app.isPackaged && app.getVersion().includes('-beta.');
if (isPrivateBeta && !app.commandLine.hasSwitch('user-data-dir')) {
  const betaProfile = path.join(app.getPath('appData'), 'Memory Vault Private Beta');
  mkdirSync(betaProfile, { recursive: true });
  app.setPath('userData', betaProfile);
  app.setPath('sessionData', betaProfile);
}

const ownsProfile = app.requestSingleInstanceLock();
if (!ownsProfile) app.quit();
app.on('second-instance', () => {
  if (win?.isMinimized()) win.restore();
  win?.focus();
});

app.on('will-quit', closeLibrary);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
    win = null;
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// App initialization
if (ownsProfile) void app.whenReady().then(async () => {
  try {
    app.setName('Memory Vault');
    app.setAppUserModelId(isPrivateBeta ? 'com.kcrandall.memoryvault.privatebeta' : 'com.memoryvault.app');

    if (process.platform === 'darwin' && app.dock) {
      app.dock.setIcon(APP_ICON_PATH);
    }

    // Database and archive directories are initialized after a Memory Vault Library is selected.
    try {
      resumeLibrary(dbOperations.prepareDatabase);
    } catch (error) {
      console.warn('Unable to reconnect to the saved Memory Vault Library:', error);
    }

    setupIpcHandlers();
    setupUpdater({ getMainWindow: () => win, requireTrustedRenderer });
    createWindow();
    
    debugLog('App initialized successfully');
  } catch (error) {
    console.error('Error during app initialization:', error);
  }
});