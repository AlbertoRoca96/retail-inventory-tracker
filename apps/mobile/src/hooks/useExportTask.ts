import { useCallback, useEffect, useRef, useState } from 'react';
import { waitForExport, type ExportOptions } from '../lib/exportTask';

export function useExportTask(onError: (error: unknown) => void) {
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const [progress, setProgress] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
      active.current = null;
    };
  }, []);

  const cancel = useCallback(() => { active.current?.abort(); }, []);
  const run = useCallback(async (operation: (options: ExportOptions) => Promise<void>) => {
    if (active.current) return; // Ref locks immediately, before React renders.
    const controller = new AbortController();
    active.current = controller;
    setProgress('Preparing spreadsheet…');
    const options: ExportOptions = {
      signal: controller.signal,
      onProgress: (message) => {
        if (mounted.current && active.current === controller && !controller.signal.aborted) setProgress(message);
      },
    };
    try {
      // Yield a frame before importing native code so progress/cancel can render.
      await waitForExport(new Promise<void>(resolve => setTimeout(resolve, 0)), options);
      await waitForExport(operation(options), options);
    } catch (error) {
      if (mounted.current && !controller.signal.aborted) onError(error);
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (mounted.current) setProgress(null);
      }
    }
  }, [onError]);

  return { progress, busy: progress !== null, run, cancel };
}
