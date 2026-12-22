export function processMediaFile(
  filePath: string,
  fileName: string
): Promise<{
  filePath: string;
  fileName: string;
  relativePath: string;
  thumbnail: null;
}>;
