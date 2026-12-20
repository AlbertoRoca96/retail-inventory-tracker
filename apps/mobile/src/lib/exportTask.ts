export type ExportOptions = {
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
};

export function throwIfExportCancelled(signal?: AbortSignal) {
  if (signal?.aborted) {
    const error = new Error('Export cancelled.');
    error.name = 'AbortError';
    throw error;
  }
}

/** Bounds an async wait, not synchronous CPU work. Native work may finish later;
 * its owner must defer temporary-file cleanup until that work actually settles. */
export function waitForExport<T>(
  operation: Promise<T>,
  options: { signal?: AbortSignal; timeoutMs?: number; stage?: string } = {}
): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancelled);
    };
    const cancelled = () => {
      cleanup();
      const error = new Error('Export cancelled.');
      error.name = 'AbortError';
      reject(error);
    };
    // Always handle the underlying promise, including late rejection after abort.
    operation.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
    if (options.signal?.aborted) { cancelled(); return; }
    options.signal?.addEventListener('abort', cancelled, { once: true });
    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        cleanup();
        const error = new Error(`${options.stage || 'Spreadsheet export'} timed out. Try again or use Save PDF.`);
        error.name = 'TimeoutError';
        reject(error);
      }, options.timeoutMs);
    }
  });
}
