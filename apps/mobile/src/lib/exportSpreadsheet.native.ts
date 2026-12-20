// apps/mobile/src/lib/exportSpreadsheet.native.ts
//
// Native: Build a real XLSX spreadsheet with embedded images using ExcelJS,
// preserving the two-column photo grid through 20 slots.
// This runs on-device so we avoid Supabase Edge CPU limits.
import { MAX_REPORT_PHOTOS } from './reportPhotos';
import { throwIfExportCancelled, waitForExport, type ExportOptions } from './exportTask';
import { productExportRows, type ReportProduct } from './reportProducts';
//
// Performance notes:
// - Resize/compress images using expo-image-manipulator (native) to avoid huge
//   JS-side base64 conversions and memory spikes.
// - Encode the final ArrayBuffer with base64-arraybuffer (faster than Buffer).
// - Disable styles/sharedStrings for ExcelJS to reduce work.

import ExcelJS from 'exceljs';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { encode as base64ArraybufferEncode } from 'base64-arraybuffer';

import { shareFileNative } from './shareFile.native';

const DEBUG_XLSX = __DEV__;

function debugLog(...args: any[]) {
  if (!DEBUG_XLSX) return;
  // eslint-disable-next-line no-console
  console.log('[xlsx.native]', ...args);
}

async function yieldToUI(ms = 0) {
  // Let RN breathe between heavy steps so we don't look frozen or watchdog-crash.
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export type SubmissionSpreadsheet = {
  store_site: string;
  store_number?: string | null;
  store_chain?: string | null;
  products?: ReportProduct[];
  date: string;
  brand: string;
  store_location: string;
  location: string;
  conditions: string;
  price_per_unit: number | string;
  shelf_space: string;
  on_shelf: number | string;
  tags: unknown;
  notes: string;
  priority_level: number | string;
  submitted_by?: string;
  photo_urls: string[]; // up to MAX_REPORT_PHOTOS absolute URLs
};

type ExportOpts = ExportOptions & {
  fileNamePrefix?: string;
  /** Internal tweak: allows retry wrapper to adjust image size/quality. */
  imagePreset?: ImagePreset;
};

const MIME_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const IOS_UTI_XLSX = 'org.openxmlformats.spreadsheetml.sheet';

function sanitizeFileBase(input: string): string {
  const base = (input || '').trim() || 'submission';
  return base
    .replace(/[\\/?%*:|"<>]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 80);
}

function normalizeText(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function normalizeTags(tags: unknown): string {
  if (Array.isArray(tags)) return tags.map(normalizeText).filter(Boolean).join(', ');
  if (typeof tags === 'string') {
    const t = tags.trim();
    try {
      const parsed = JSON.parse(t);
      if (Array.isArray(parsed)) return parsed.map(normalizeText).filter(Boolean).join(', ');
    } catch {
      // ignore
    }
    return t;
  }
  return normalizeText(tags);
}

async function ensureDir(path: string) {
  try {
    await FileSystem.makeDirectoryAsync(path, { intermediates: true });
  } catch {
    // ignore if it already exists
  }
}

async function shareXlsx(fileUri: string) {
  debugLog('shareXlsx ->', fileUri);
  await shareFileNative(fileUri, {
    mimeType: MIME_XLSX,
    dialogTitle: 'Share spreadsheet',
    uti: IOS_UTI_XLSX,
    message: 'Submission spreadsheet attached.',
  });
}

function supabaseThumb(url: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return trimmed;

  // Only touch HTTP(S)
  if (!/^https?:\/\//i.test(trimmed)) return trimmed;

  // Only touch supabase-like URLs (safe heuristic)
  if (!/supabase\./i.test(trimmed) && !/storage\.googleapis\.com\//i.test(trimmed)) {
    return trimmed;
  }

  const hasQuery = trimmed.includes('?');
  const sep = hasQuery ? '&' : '?';
  // Even if ignored, it's harmless. If supported, it reduces bytes massively.
  const params = 'width=400&quality=60&resize=contain&format=origin';
  return `${trimmed}${sep}${params}`;
}

type ImagePreset = { width: number; quality: number };

function randomId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function downloadToTempFile(url: string, options: ExportOptions): Promise<string> {
  const baseDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
  if (!baseDir) throw new Error('No writable directory available for image downloads.');
  const dest = `${baseDir}xlsx-img-${randomId()}.jpg`;
  throwIfExportCancelled(options.signal);
  const download = FileSystem.downloadAsync(url, dest);
  try {
    const out = await waitForExport(download, { ...options, timeoutMs: 30_000, stage: 'Photo download' });
    if (out.status !== undefined && (out.status < 200 || out.status >= 300)) throw new Error('Photo download failed.');
    return out.uri;
  } catch (error) {
    void download.then(() => safeDelete(dest), () => safeDelete(dest));
    throw error;
  }
}

async function safeDelete(uri: string) {
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // ignore
  }
}

/**
 * Resize + compress via expo-image-manipulator and return a JPEG data URI.
 * IMPORTANT: download remote URLs to a local temp file first to reduce
 * iOS memory spikes / crashes.
 */
async function fetchImageAsDataUriResized(
  url: string,
  preset: ImagePreset,
  options: ExportOptions
): Promise<string | null> {
  let tmp: string | undefined;
  let processing: ReturnType<typeof ImageManipulator.manipulateAsync> | undefined;
  try {
    const started = Date.now();
    debugLog('fetch/resize image', url);

    await yieldToUI(0);

    // Download to local file first.
    throwIfExportCancelled(options.signal);
    tmp = await downloadToTempFile(url, options);

    const run = async (w: number, q: number) => {
      throwIfExportCancelled(options.signal);
      processing = ImageManipulator.manipulateAsync(tmp!, [{ resize: { width: w } }], {
        compress: q, format: ImageManipulator.SaveFormat.JPEG, base64: true,
      });
      return waitForExport(processing, { ...options, timeoutMs: 30_000, stage: 'Photo preparation' });
    };

    // First attempt
    let result = await run(preset.width, preset.quality);

    // If the base64 is still massive, retry smaller. This prevents
    // `writeBuffer()` from ballooning memory and killing the process.
    const len = result?.base64?.length ?? 0;
    if (len > 900_000) {
      debugLog('image too large, retry smaller', { url, len, preset });
      await yieldToUI(0);
      if (result.uri) await safeDelete(result.uri);
      result = await run(Math.min(220, preset.width), Math.min(0.45, preset.quality));
    }

    throwIfExportCancelled(options.signal);

    if (!result?.base64) {
      debugLog('manipulateAsync returned no base64', url);
      return null;
    }

    debugLog('image resized', {
      url,
      outWidth: result.width,
      outHeight: result.height,
      base64Len: result.base64.length,
      ms: Date.now() - started,
    });

    return `data:image/jpeg;base64,${result.base64}`;
  } catch (e) {
    throwIfExportCancelled(options.signal);
    if ((e as Error)?.name === 'TimeoutError') throw e;
    debugLog('fetch/resize error', e);
    return null;
  } finally {
    const cleanup = async (image?: ImageManipulator.ImageResult) => {
      if (image?.uri) await safeDelete(image.uri);
      if (tmp) await safeDelete(tmp);
    };
    if (processing) void processing.then(cleanup, () => cleanup()).catch(() => {});
    else await cleanup();
  }
}

export async function buildSubmissionSpreadsheetFile(
  row: SubmissionSpreadsheet,
  opts: ExportOpts = {}
): Promise<string> {
  throwIfExportCancelled(opts.signal);
  const started = Date.now();
  debugLog('buildSubmissionSpreadsheetFile start', {
    store_site: row.store_site,
    date: row.date,
    brand: row.brand,
    photoCount: row.photo_urls?.length ?? 0,
  });

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('submission', {
    properties: { defaultRowHeight: 18 },
  });

  ws.columns = [
    { key: 'label', width: 44 },
    { key: 'value', width: 44 },
  ];

  const border = {
    top: { style: 'thin' as const },
    bottom: { style: 'thin' as const },
    left: { style: 'thin' as const },
    right: { style: 'thin' as const },
  };
  const labelStyle = { font: { bold: true }, alignment: { vertical: 'middle' as const }, border };
  const valueStyle = { alignment: { vertical: 'middle' as const }, border };

  let r = 1;

  // Header row: store site / location
  ws.mergeCells(`A${r}:B${r}`);
  const siteCell = ws.getCell(`A${r}`);
  siteCell.value = (row.store_site || row.store_location || 'Submission').toUpperCase();
  siteCell.font = { bold: true };
  siteCell.alignment = { vertical: 'middle', horizontal: 'left' };
  siteCell.border = border;
  r++;

  const addRow = (label: string, value: unknown) => {
    ws.getCell(`A${r}`).value = label.toUpperCase();
    Object.assign(ws.getCell(`A${r}`), labelStyle);
    ws.getCell(`B${r}`).value = normalizeText(value);
    Object.assign(ws.getCell(`B${r}`), valueStyle);
    r++;
  };

  addRow('DATE', row.date);
  addRow('BRAND', row.brand);
  addRow('STORE NUMBER', row.store_number || '');
  addRow('STORE CHAIN', row.store_chain || '');
  for (const [label, value] of productExportRows(row.products)) addRow(label, value);
  addRow('STORE LOCATION', row.store_location);
  addRow('LOCATIONS', row.location);
  addRow('CONDITIONS', row.conditions);
  addRow('PRICE PER UNIT', row.price_per_unit);
  addRow('SHELF SPACE', row.shelf_space);
  addRow('FACES ON SHELF', row.on_shelf);
  addRow('TAGS', normalizeTags(row.tags));
  addRow('NOTES', row.notes);

  const priRow = r;
  addRow('PRIORITY LEVEL', row.priority_level);
  const p = Number(row.priority_level ?? '0');
  const priColor =
    p === 1
      ? 'FFEF4444' // red
      : p === 2
        ? 'FFF59E0B' // amber
        : p === 3
          ? 'FF22C55E' // green
          : undefined;
  if (priColor) {
    ws.getCell(`B${priRow}`).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: priColor },
    };
  }

  if (row.submitted_by) {
    addRow('SUBMITTED BY', row.submitted_by);
  }

  ws.addRow(['', '']);
  r++;

  // PHOTOS header
  ws.mergeCells(`A${r}:B${r}`);
  const hdr = ws.getCell(`A${r}`);
  hdr.value = 'PHOTOS';
  hdr.font = { bold: true };
  hdr.alignment = { vertical: 'middle', horizontal: 'left' };
  hdr.border = border;
  r++;

  // Reserve ten two-column photo blocks, preserving the existing image scale.
  const imageTopRow = r;
  const rowsForImages = Math.ceil(MAX_REPORT_PHOTOS / 2) * 12;
  const imageBottomRow = imageTopRow + rowsForImages - 1;
  for (let rr = imageTopRow; rr <= imageBottomRow; rr++) {
    ws.getCell(`A${rr}`).border = border;
    ws.getCell(`B${rr}`).border = border;
    ws.getRow(rr).height = 18;
  }

  const urls = (row.photo_urls || [])
    .filter((u) => typeof u === 'string' && u.trim())
    .map((u) => supabaseThumb(u as string));
  if (urls.length > MAX_REPORT_PHOTOS) throw new Error(`A report supports at most ${MAX_REPORT_PHOTOS} photos.`);

  debugLog('photos to embed', urls.length, urls);

  const preset: ImagePreset = opts.imagePreset ?? { width: 260, quality: 0.5 };

  // Fetch + resize sequentially (keeps memory down)
  const dataUris: (string | null)[] = [];
  for (const url of urls) {
    throwIfExportCancelled(opts.signal);
    opts.onProgress?.(`Preparing photo ${dataUris.length + 1}/${urls.length}…`);
    await yieldToUI(0);
    const dataUri = await fetchImageAsDataUriResized(url, preset, opts);
    if (!dataUri) throw new Error(`Unable to prepare photo ${dataUris.length + 1}/${urls.length}.`);
    dataUris.push(dataUri);
  }

  debugLog('photos fetched/dataUri', dataUris.map((b, idx) => ({ idx, ok: !!b })));

  for (let i = 0; i < dataUris.length; i++) {
    const dataUri = dataUris[i];
    if (!dataUri) continue;

    await yieldToUI(0);

    const imageId = wb.addImage({ base64: dataUri, extension: 'jpeg' });
    const colIndex = i % 2; // 0 or 1
    const rowBlock = Math.floor(i / 2); // 0 through 9
    const tlRow = imageTopRow + rowBlock * 12;
    const brRow = tlRow + 11;
    const colLetter = colIndex === 0 ? 'A' : 'B';

    ws.addImage(imageId, `${colLetter}${tlRow}:${colLetter}${brRow}`);
  }

  // Yield so React Native has a chance to render UI updates (spinner) before heavy work.
  await yieldToUI(80);

  debugLog('writing workbook buffer...');
  const tWriteStart = Date.now();

  // Extra yield: the writeBuffer step is the heaviest.
  await yieldToUI(0);

  throwIfExportCancelled(opts.signal);
  opts.onProgress?.('Writing spreadsheet…');
  const buffer = (await waitForExport(wb.xlsx.writeBuffer({
    useStyles: false,
    useSharedStrings: false,
  } as any), { ...opts, timeoutMs: 30_000, stage: 'Spreadsheet packaging' })) as ArrayBuffer;
  throwIfExportCancelled(opts.signal);

  debugLog('workbook buffer ms', Date.now() - tWriteStart);

  const baseDir = FileSystem.documentDirectory || FileSystem.cacheDirectory;
  if (!baseDir) throw new Error('No writable directory available for export.');

  const exportDir = baseDir + 'exports/';
  await ensureDir(exportDir);

  const iso = new Date().toISOString().replace(/[:.]/g, '-');
  const prefix = sanitizeFileBase(opts.fileNamePrefix || 'submission');
  const fileName = `${prefix}-${iso}.xlsx`;
  const dest = exportDir + fileName;

  debugLog('writing file to', dest);
  const tFsStart = Date.now();

  throwIfExportCancelled(opts.signal);
  const b64 = base64ArraybufferEncode(buffer);
  const writing = FileSystem.writeAsStringAsync(dest, b64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  try {
    await waitForExport(writing, { ...opts, timeoutMs: 5_000, stage: 'Spreadsheet save' });
    throwIfExportCancelled(opts.signal);
    const info = await waitForExport(FileSystem.getInfoAsync(dest), { ...opts, timeoutMs: 5_000, stage: 'Spreadsheet verification' });
    if (!info.exists || info.isDirectory || !Number.isFinite(info.size) || info.size <= 0) {
      throw new Error('The spreadsheet file is missing or empty. Try again or use Save PDF.');
    }
  } catch (error) {
    void writing.then(() => safeDelete(dest), () => safeDelete(dest));
    throw error;
  }

  debugLog('file written', dest, 'ms', Date.now() - tFsStart, 'totalMs', Date.now() - started);
  return dest;
}

const RETRY_PRESETS: ImagePreset[] = [
  { width: 260, quality: 0.5 },
  { width: 220, quality: 0.45 },
  { width: 200, quality: 0.42 },
  { width: 180, quality: 0.4 },
];

export async function buildSubmissionSpreadsheetFileWithRetries(
  row: SubmissionSpreadsheet,
  opts: Omit<ExportOpts, 'imagePreset'> = {}
): Promise<string> {
  let lastErr: unknown = null;

  for (const preset of RETRY_PRESETS) {
    try {
      debugLog('XLSX build attempt', preset);
      const dest = await buildSubmissionSpreadsheetFile(row, { ...(opts as any), imagePreset: preset });
      return dest;
    } catch (e) {
      throwIfExportCancelled(opts.signal);
      if ((e as Error)?.name === 'TimeoutError') throw e;
      lastErr = e;
      debugLog('XLSX build attempt failed', preset, e);
      await yieldToUI(50);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Unable to generate spreadsheet.');
}

export async function downloadSubmissionSpreadsheetWithRetries(
  row: SubmissionSpreadsheet,
  opts: Omit<ExportOpts, 'imagePreset'> = {}
): Promise<void> {
  const dest = await buildSubmissionSpreadsheetFileWithRetries(row, opts);
  await shareXlsx(dest);
}

// Backward-compatible exports
export async function downloadSubmissionSpreadsheet(
  row: SubmissionSpreadsheet,
  opts: ExportOpts = {}
): Promise<void> {
  // Prefer retry path even if callers still use the old function.
  await downloadSubmissionSpreadsheetWithRetries(row, opts);
}

export default {
  downloadSubmissionSpreadsheet,
  downloadSubmissionSpreadsheetWithRetries,
  buildSubmissionSpreadsheetFile,
  buildSubmissionSpreadsheetFileWithRetries,
};
