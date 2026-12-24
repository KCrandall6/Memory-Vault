interface BusyResult {
  success: false;
  error: string;
}
export function runMutation<T>(operation: () => T | Promise<T>): Promise<T | BusyResult>;
export function runTransfer<T>(operation: () => T | Promise<T>): Promise<T | BusyResult>;
