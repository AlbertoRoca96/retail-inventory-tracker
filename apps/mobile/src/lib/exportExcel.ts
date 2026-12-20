import ExcelJS from 'exceljs';
import { MAX_REPORT_PHOTOS } from './reportPhotos';
import { productExportRows, type ReportProduct } from './reportProducts';
import { throwIfExportCancelled, waitForExport, type ExportOptions } from './exportTask';
import { downloadBrowserDocument } from './browserDocuments';

export type SubmissionExcel = {
  store_site: string;
  store_number?: string | null;
  store_chain?: string | null;
  products?: ReportProduct[];
  date: string;
  brand: string;
  store_location: string;
  location: string;
  conditions: string;
  price_per_unit: string;
  shelf_space: string;
  on_shelf: string;
  tags: string;
  notes: string;
  priority_level?: string;
  photo_urls: string[];
};

async function toCanvasBase64(url: string, options: ExportOptions): Promise<string> {
  throwIfExportCancelled(options.signal);
  let src = url;
  const controller = new AbortController();
  try {
    if (/^https?:\/\//i.test(url)) {
      const blob = await waitForExport((async () => {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`Image fetch failed (${response.status})`);
        return response.blob();
      })(), { ...options, timeoutMs: 30_000, stage: 'Photo download' });
      src = URL.createObjectURL(blob);
    }
    const image = new Image();
    try {
      await waitForExport(new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('Unable to load a report photo. Reload and retry.'));
        image.src = src;
      }), { ...options, timeoutMs: 30_000, stage: 'Photo preparation' });
      throwIfExportCancelled(options.signal);
      const width = image.naturalWidth || image.width;
      const height = image.naturalHeight || image.height;
      if (!width || !height) throw new Error('A report photo has invalid dimensions.');
      const scale = Math.min(1, 1024 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('This browser cannot prepare spreadsheet photos.');
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.8);
    } finally {
      image.onload = null;
      image.onerror = null;
    }
  } finally {
    controller.abort();
    if (src !== url && src.startsWith('blob:')) URL.revokeObjectURL(src);
  }
}

export async function buildSubmissionExcelBlob(row: SubmissionExcel, opts: ExportOptions & { fileNamePrefix?: string } = {}) {
  if (typeof document === 'undefined') throw new Error('Excel export is only available on the web app.');
  throwIfExportCancelled(opts.signal);
  const urls = (row.photo_urls || []).filter(Boolean);
  if (urls.length > MAX_REPORT_PHOTOS) throw new Error(`A report supports at most ${MAX_REPORT_PHOTOS} photos.`);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('submission', {
    properties: { defaultRowHeight: 18 },
    pageSetup: {
      fitToPage: true, fitToWidth: 1, orientation: 'portrait',
      margins: { left: 0.25, right: 0.25, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 },
    },
  });
  ws.columns = [
    { key: 'label', width: 44 }, { key: 'value', width: 44 },
    { key: 'gap', width: 2 }, { key: 'gap2', width: 2 },
  ];
  const border = {
    top: { style: 'thin' as const }, bottom: { style: 'thin' as const },
    left: { style: 'thin' as const }, right: { style: 'thin' as const },
  };
  const labelStyle = { font: { bold: true }, alignment: { vertical: 'middle' as const }, border };
  const valueStyle = { alignment: { vertical: 'middle' as const }, border };
  let r = 1;
  ws.mergeCells(`A${r}:B${r}`);
  const siteCell = ws.getCell(`A${r}`);
  siteCell.value = (row.store_site || '').toUpperCase();
  siteCell.font = { bold: true };
  siteCell.alignment = { vertical: 'middle', horizontal: 'left' };
  siteCell.border = border;
  ws.getCell(`C${r}`).border = border;
  ws.getCell(`D${r}`).border = border;
  r++;
  const addRow = (label: string, value: string) => {
    ws.getCell(`A${r}`).value = label.toUpperCase();
    Object.assign(ws.getCell(`A${r}`), labelStyle);
    ws.getCell(`B${r}`).value = value || '';
    Object.assign(ws.getCell(`B${r}`), valueStyle);
    ws.getCell(`C${r}`).border = border;
    ws.getCell(`D${r}`).border = border;
    r++;
  };
  addRow('STORE NUMBER', row.store_number || '');
  addRow('STORE CHAIN', row.store_chain || '');
  addRow('DATE', row.date);
  addRow('BRAND', row.brand);
  addRow('STORE LOCATION', row.store_location);
  addRow('LOCATIONS', row.location);
  addRow('CONDITIONS', row.conditions);
  addRow('PRICE PER UNIT', row.price_per_unit);
  addRow('SHELF SPACE', row.shelf_space);
  addRow('FACES ON SHELF', row.on_shelf);
  addRow('TAGS', row.tags);
  addRow('NOTES', row.notes);
  const priorityRow = r;
  addRow('PRIORITY LEVEL', row.priority_level ?? '');
  const p = Number(row.priority_level ?? '0');
  const color = p === 1 ? 'FFEF4444' : p === 2 ? 'FFF59E0B' : p === 3 ? 'FF22C55E' : undefined;
  if (color) ws.getCell(`B${priorityRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
  for (const [label, value] of productExportRows(row.products)) {
    addRow(label, value);
    ws.getCell(`B${r - 1}`).alignment = { wrapText: true, vertical: 'middle' };
    ws.getRow(r - 1).height = Math.max(36, Math.ceil(value.length / 40) * 18);
  }
  ws.mergeCells(`A${r}:B${r}`);
  const header = ws.getCell(`A${r}`);
  header.value = 'PHOTOS';
  header.font = { bold: true };
  header.alignment = { vertical: 'middle', horizontal: 'left' };
  header.border = border;
  ws.getCell(`C${r}`).border = border;
  ws.getCell(`D${r}`).border = border;
  r++;
  const imageTopRow = r;
  for (let rr = imageTopRow; rr < imageTopRow + Math.ceil(MAX_REPORT_PHOTOS / 2) * 12; rr++) {
    for (const column of ['A', 'B', 'C', 'D']) ws.getCell(`${column}${rr}`).border = border;
    ws.getRow(rr).height = 18;
  }
  // Sequential and bounded: never decode twenty full-resolution originals at once.
  for (let index = 0; index < urls.length; index++) {
    throwIfExportCancelled(opts.signal);
    opts.onProgress?.(`Preparing photo ${index + 1}/${urls.length}…`);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    const base64 = await toCanvasBase64(urls[index], opts);
    const id = wb.addImage({ base64, extension: 'jpeg' });
    const column = index % 2 === 0 ? 'A' : 'B';
    const top = imageTopRow + Math.floor(index / 2) * 12;
    ws.addImage(id, `${column}${top}:${column}${top + 11}`);
  }
  throwIfExportCancelled(opts.signal);
  opts.onProgress?.('Writing spreadsheet…');
  const buffer = await waitForExport(wb.xlsx.writeBuffer(), { ...opts, timeoutMs: 30_000, stage: 'Spreadsheet packaging' });
  throwIfExportCancelled(opts.signal);
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const iso = new Date().toISOString().replace(/[:.]/g, '-');
  const prefix = (opts.fileNamePrefix || 'submission').replace(/[^a-z0-9_.-]+/gi, '-').slice(0, 100);
  return { blob, fileName: `${prefix}-${iso}.xlsx` };
}

export async function downloadSubmissionExcel(row: SubmissionExcel, opts: ExportOptions & { fileNamePrefix?: string } = {}) {
  const file = await buildSubmissionExcelBlob(row, opts);
  throwIfExportCancelled(opts.signal);
  downloadBrowserDocument(file.blob, file.fileName);
}
