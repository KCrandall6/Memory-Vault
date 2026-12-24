interface MediaImportRequest {
  operationId: string;
  filePath?: string;
  metadata?: Record<string, unknown>;
}

interface MediaImportStatus {
  operationId: string;
  fileName: string;
  saved: boolean;
}

export function saveMedia(input: MediaImportRequest): Promise<{ success: true; mediaId: number }>;
export function discardImport(operationId: string): Promise<{ success: true }>;
export function listMediaImports(): MediaImportStatus[];
