export interface VaultTransferProgress {
  phase: string;
  filesCopied?: number;
}
interface LibrarySession {
  root: string;
  archivePath: string;
  databasePath: string;
  id: string;
}
interface CopyResult {
  success: true;
  destinationPath: string;
  copiedFileCount: number;
}
export function createVaultCopy(
  session: LibrarySession, parent: string, kind: 'backup' | 'shareable-copy',
  report: (progress: VaultTransferProgress) => void,
): Promise<CopyResult & { totalBytesCopied: number }>;
export function restoreBackup(
  selection: string, destination: string, protectedPaths: Array<string | undefined>,
  report: (progress: VaultTransferProgress) => void,
): Promise<CopyResult & { libraryId: string }>;
