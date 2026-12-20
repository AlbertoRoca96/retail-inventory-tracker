// iOS-only: keep workbook/ZIP generation in the native worker, not Hermes.
import { productExportRows } from './reportProducts';
import { MAX_REPORT_PHOTOS } from './reportPhotos';
import type { SubmissionSpreadsheet } from './exportSpreadsheet.native';
import { throwIfExportCancelled, waitForExport, type ExportOptions } from './exportTask';
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { shareFileNative } from './shareFile.native';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLSX_UTI = 'org.openxmlformats.spreadsheetml.sheet';
export type SubmissionSpreadsheetPayload = SubmissionSpreadsheet;
const removeTemp = (uri: string) => FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});

function cacheDirectory(): string {
  // Legacy FileSystem has cacheDirectory/documentDirectory, NOT temporaryDirectory.
  // /tmp is outside the app sandbox; never substitute a hard-coded absolute path.
  const directory = FileSystem.cacheDirectory || FileSystem.documentDirectory;
  if (!directory) throw new Error('Device export storage is unavailable. Restart RWS or use Save PDF.');
  return directory.endsWith('/') ? directory : `${directory}/`;
}

async function downloadPhoto(url: string, options: ExportOptions): Promise<string> {
  throwIfExportCancelled(options.signal);
  const dest = `${cacheDirectory()}xlsx-img-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`;
  const request = FileSystem.createDownloadResumable(url, dest);
  const download = request.downloadAsync();
  try {
    const result = await waitForExport(download, { ...options, timeoutMs: 30_000, stage: 'Photo download' });
    if (!result?.uri || result.status < 200 || result.status >= 300) throw new Error('Photo download failed. Reload the report and retry.');
    return result.uri;
  } catch (error) {
    // Stop a stalled transfer. Delete only once its writer has stopped/settled.
    void request.pauseAsync().then(() => removeTemp(dest)).catch(() => {});
    void download.then(() => removeTemp(dest), () => removeTemp(dest));
    throw error;
  }
}

async function preparePhoto(url: string, options: ExportOptions): Promise<string> {
  const remote = /^https?:/i.test(url);
  const input = remote ? await downloadPhoto(url, options) : url;
  if (options.signal?.aborted) {
    if (remote) await removeTemp(input);
    throwIfExportCancelled(options.signal);
  }
  const resizing = Promise.resolve().then(() => ImageManipulator.manipulateAsync(
    input, [{ resize: { width: 260 } }],
    { compress: 0.55, format: ImageManipulator.SaveFormat.JPEG }
  ));
  try {
    const image = await waitForExport(resizing, { ...options, timeoutMs: 30_000, stage: 'Photo preparation' });
    if (!image?.uri) throw new Error('Unable to prepare every spreadsheet photo. Try again or use Save PDF.');
    return image.uri;
  } catch (error) {
    void resizing.then(image => image?.uri ? removeTemp(image.uri) : undefined).catch(() => {});
    throw error;
  } finally {
    if (remote) void resizing.then(() => removeTemp(input), () => removeTemp(input));
  }
}

export async function buildStreamingSubmissionSpreadsheetToPath(
  payload: SubmissionSpreadsheetPayload,
  fileNamePrefix = 'submission',
  options: ExportOptions = {}
): Promise<string> {
  if (Platform.OS !== 'ios') throw new Error('Streaming XLSX writer is only available on iOS.');
  throwIfExportCancelled(options.signal);
  const urls = (payload.photo_urls || []).filter(Boolean);
  if (urls.length > MAX_REPORT_PHOTOS) throw new Error(`A report supports at most ${MAX_REPORT_PHOTOS} photos.`);
  options.onProgress?.('Checking iOS spreadsheet writer…');
  let native: typeof import('rws-xlsx-writer').default;
  try {
    const mod = await import('rws-xlsx-writer');
    native = mod.default;
    if (!native?.isAvailable) throw new Error('Missing writer');
  } catch {
    throw new Error('The iOS spreadsheet writer is unavailable in this build. Install the updated RWS build or use Save PDF.');
  }
  throwIfExportCancelled(options.signal);
  const available = await waitForExport(native.isAvailable(), { ...options, timeoutMs: 5_000, stage: 'iOS writer check' });
  if (!available) throw new Error('The iOS spreadsheet writer is unavailable. Use Save PDF and update RWS.');
  throwIfExportCancelled(options.signal);

  const text = (value: unknown) => value == null ? '' : Array.isArray(value) ? value.join(', ') : String(value);
  const rows = [
    { label: 'STORE NUMBER', value: payload.store_number || '' },
    { label: 'STORE CHAIN', value: payload.store_chain || '' },
    ...productExportRows(payload.products).map(([label, value]) => ({ label, value })),
    ...[
      ['DATE', payload.date], ['BRAND', payload.brand], ['STORE LOCATION', payload.store_location],
      ['LOCATIONS', payload.location], ['CONDITIONS', payload.conditions], ['PRICE PER UNIT', payload.price_per_unit],
      ['SHELF SPACE', payload.shelf_space], ['FACES ON SHELF', payload.on_shelf], ['TAGS', payload.tags],
      ['NOTES', payload.notes], ['PRIORITY LEVEL', payload.priority_level],
    ].map(([label, value]) => ({ label: String(label), value: text(value) })),
    ...(payload.submitted_by ? [{ label: 'SUBMITTED BY', value: payload.submitted_by }] : []),
  ];
  const prepared: string[] = [];
  let writing: Promise<string> | undefined;
  let completed = false;
  try {
    for (let index = 0; index < urls.length; index++) {
      throwIfExportCancelled(options.signal);
      options.onProgress?.(`Preparing photo ${index + 1}/${urls.length}…`);
      prepared.push(await preparePhoto(urls[index], options));
    }
    throwIfExportCancelled(options.signal);
    options.onProgress?.('Writing spreadsheet…');
    // Native chooses its own sandboxed temp directory; preserve the public API.
    void fileNamePrefix;
    writing = native.writeSubmissionXlsx({
      destPath: '', title: (payload.store_site || payload.store_location || 'SUBMISSION').toUpperCase(),
      rows, imagePaths: prepared.map(uri => decodeURIComponent(uri.replace(/^file:\/\//, ''))),
    });
    const path = await waitForExport(writing, { ...options, timeoutMs: 30_000, stage: 'Spreadsheet writer' });
    throwIfExportCancelled(options.signal);
    if (!path) throw new Error('The spreadsheet writer returned no file. Use Save PDF and retry.');
    const uri = path.startsWith('file://') ? path : `file://${path}`;
    const info = await waitForExport(FileSystem.getInfoAsync(uri), { ...options, timeoutMs: 5_000, stage: 'Spreadsheet verification' });
    if (!info.exists || info.isDirectory || !Number.isFinite(info.size) || info.size <= 0) throw new Error('The spreadsheet file is missing or empty. Try again or use Save PDF.');
    completed = true;
    return uri;
  } finally {
    const cleanup = () => Promise.all(prepared.map(removeTemp));
    if (writing) {
      // A timed-out native writer may still be reading images. Never remove them
      // until it settles, and discard any output of cancelled/failed work.
      void writing.then(async path => {
        await cleanup();
        if (!completed && path) await removeTemp(path.startsWith('file://') ? path : `file://${path}`);
      }, cleanup).catch(() => {});
    } else {
      await cleanup();
    }
  }
}

export async function shareStreamingSubmissionSpreadsheet(
  payload: SubmissionSpreadsheetPayload,
  fileNamePrefix = 'submission'
) {
  const dest = await buildStreamingSubmissionSpreadsheetToPath(payload, fileNamePrefix);
  await shareFileNative(dest, { mimeType: XLSX_MIME, dialogTitle: 'Share spreadsheet', uti: XLSX_UTI });
}

export default { buildStreamingSubmissionSpreadsheetToPath, shareStreamingSubmissionSpreadsheet };
