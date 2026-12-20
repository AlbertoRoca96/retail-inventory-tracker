import { Platform } from 'react-native';
import type { SubmissionSpreadsheet } from './exportSpreadsheet.native';
import { throwIfExportCancelled, type ExportOptions } from './exportTask';

/** Never load the JS workbook/ZIP builder on an iPhone after native failure.
 * A timeout cannot interrupt synchronous JS work or restore blocked touches. */
export async function buildReportSpreadsheet(
  payload: SubmissionSpreadsheet,
  fileNamePrefix: string,
  options: ExportOptions = {}
): Promise<string> {
  throwIfExportCancelled(options.signal);
  if (Platform.OS === 'ios') {
    const streaming = await import('./submissionSpreadsheet.streaming.native');
    return streaming.buildStreamingSubmissionSpreadsheetToPath(payload, fileNamePrefix, options);
  }
  options.onProgress?.('Building spreadsheet…');
  const local = await import('./exportSpreadsheet.native');
  throwIfExportCancelled(options.signal);
  const path = await local.buildSubmissionSpreadsheetFileWithRetries(payload, { ...options, fileNamePrefix });
  throwIfExportCancelled(options.signal);
  return path;
}
