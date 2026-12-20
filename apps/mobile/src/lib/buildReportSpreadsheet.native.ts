import { Platform } from 'react-native';
import type { SubmissionSpreadsheet } from './exportSpreadsheet.native';

/** Generation fallback only. A cancelled/failed share must never rebuild or resend. */
export async function buildReportSpreadsheet(
  payload: SubmissionSpreadsheet,
  fileNamePrefix: string
): Promise<string> {
  if (Platform.OS === 'ios') {
    try {
      const streaming = await import('./submissionSpreadsheet.streaming.native');
      return await streaming.buildStreamingSubmissionSpreadsheetToPath(payload, fileNamePrefix);
    } catch {
      // The JS builder includes the same store/product fields and all 20 photos.
      // Never fall back to the older Edge exporter that omits extended fields.
    }
  }
  const local = await import('./exportSpreadsheet.native');
  return local.buildSubmissionSpreadsheetFileWithRetries(payload, { fileNamePrefix });
}
