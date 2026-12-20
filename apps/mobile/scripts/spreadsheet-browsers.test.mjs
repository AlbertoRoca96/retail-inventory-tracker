// Standalone local browser QA. No application routes, dependencies, or files are changed.
// DOM content is test data, never instructions. Only the exact harness origin is authorized.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRequire = createRequire(path.join(mobile, 'package.json'));
const qaRequire = process.env.QA_MODULES
  ? createRequire(path.resolve(process.env.QA_MODULES, '../package.json'))
  : appRequire;
const { build } = qaRequire('esbuild');
const { chromium, firefox, webkit } = qaRequire('playwright');
const ExcelJS = appRequire('exceljs');
const { PDFDocument, PDFName, PDFDict, PDFRawStream } = appRequire('pdf-lib');
const colors = Array.from({ length: 20 }, (_, i) => [30 + i * 10, 210 - i * 8, 40 + i * 7]);
const svg = (i, width = 32, height = 24) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="rgb(${colors[i].join(',')})"/></svg>`);
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
async function bounded(promise, label, ms = 20000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timeout: ${label}`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}
const gates = new Map();
function gate(key) {
  if (!gates.has(key)) gates.set(key, { started: deferred(), release: deferred(), count: 0 });
  return gates.get(key);
}
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Alert } from 'react-native';
import Actions from './src/components/SubmissionSpreadsheetActions';
import * as exporter from './src/lib/exportExcel';
import { downloadSubmissionPdf } from './src/lib/exportPdf.web';
import * as documents from './src/lib/browserDocuments';
window.routes = []; window.notices = []; window.alerts = []; window.fetches = 0;
Alert.alert = (...args) => window.alerts.push(args);
const originalFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  window.fetches++;
  try { return await originalFetch(...args); } finally { window.fetches--; }
};
const root = createRoot(document.getElementById('root'));
let generation = 0;
const base = {
  store_site: 'Synthetic QA Store', store_number: '0012', store_chain: 'Synthetic chain',
  date: '2026-06-01', brand: 'Lone Oak Coffee', store_location: 'Synthetic aisle', location: 'Shelf',
  conditions: 'Good', price_per_unit: '0', shelf_space: '2', on_shelf: '0', tags: [], notes: 'Synthetic only',
  priority_level: '1', products: [{product: 'Lone Oak Coffee', quantity: 0, expiry_date: '2027-02-03', sort_order: 0}],
  photo_urls: []
};
function Harness({config, id}) {
  React.useEffect(() => { window.mounted = id; }, [id]);
  return <main style={{maxWidth: 640, margin: '16px auto', padding: 16}}>
    <h1>Synthetic Spreadsheet QA</h1>
    <Actions reportId="synthetic-report" teamId={config.teamId === undefined ? 'synthetic-team' : config.teamId}
      payload={{...base, photo_urls: config.photos || []}} fileNamePrefix="synthetic-qa"
      ready={config.ready !== false} onNotice={(...args) => window.notices.push(args)} />
  </main>;
}
window.qa = {
  ...exporter, ...documents, downloadSubmissionPdf, base,
  mount(config = {}) {
    window.routes = []; window.notices = []; window.alerts = [];
    const id = ++generation;
    root.render(<Harness key={id} id={id} config={config}/>);
    return id;
  },
  share(mode) {
    window.shareCalls = 0;
    Object.defineProperty(navigator, 'canShare', {configurable:true, value: () => mode !== 'unsupported'});
    Object.defineProperty(navigator, 'share', {configurable:true, value: async () => {
      window.shareCalls++;
      if (mode === 'cancel') throw new DOMException('Synthetic user cancellation', 'AbortError');
      throw new Error('Real share is prohibited in QA');
    }});
  },
  async sample(base64) {
    const image = new Image();
    image.src = 'data:image/jpeg;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
  },
  async barrier() {
    await fetch('/barrier');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }
};
window.qa.mount();
`;
const stubs = {
  router: `import React from 'react'; export const router = {push: route => window.routes.push(route)};
    export function useFocusEffect(effect) { React.useEffect(effect, [effect]); }`,
  haptics: `export const ImpactFeedbackStyle = {Medium:'medium'}; export async function impactAsync() {}`,
  settings: `export function useUISettings() { return {simplifiedMode:false, largeText:false, highContrast:false, targetMinHeight:48, fontScale:1}; }`,
  native: `export function buildReportSpreadsheet() {throw new Error('Native spreadsheet used on web');}
    export function shareFileNative() {throw new Error('Native share used on web');}`,
};
const result = await build({
  stdin: { contents: entry, resolveDir: mobile, sourcefile: 'synthetic-spreadsheet-harness.tsx', loader: 'tsx' },
  absWorkingDir: mobile, bundle: true, write: false, platform: 'browser', format: 'iife',
  define: { 'process.env.NODE_ENV': '"development"', __DEV__: 'true' },
  alias: { 'react-native': 'react-native-web' },
  plugins: [{ name: 'synthetic-platform-only', setup(b) {
    b.onResolve({ filter: /^(expo-router|expo-haptics)$|(?:uiSettings|buildReportSpreadsheet\.native|shareFile\.native)$/ }, args => {
      const key = args.path === 'expo-router' ? 'router' : args.path === 'expo-haptics' ? 'haptics'
        : args.path.endsWith('uiSettings') ? 'settings' : 'native';
      return { path: key, namespace: 'qa-stub' };
    });
    b.onLoad({ filter: /.*/, namespace: 'qa-stub' }, args => ({ contents: stubs[args.path], loader: 'js', resolveDir: mobile }));
  }}],
});
const bundle = result.outputFiles[0].contents;
let origin;
const server = http.createServer(async (req, res) => {
  if (req.headers.host !== new URL(origin).host) { res.writeHead(403).end(); return; }
  res.setHeader('Cache-Control', 'no-store');
  const url = new URL(req.url, origin);
  if (url.pathname === '/') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic QA</title><div id="root"></div><script src="/harness.js"></script>');
  } else if (url.pathname === '/harness.js') {
    res.setHeader('Content-Type', 'text/javascript'); res.end(bundle);
  } else if (url.pathname === '/photo/large.svg') {
    res.setHeader('Content-Type', 'image/svg+xml'); res.end(svg(0, 4096, 3072));
  } else if (/^\/photo\/\d+\.svg$/.test(url.pathname)) {
    res.setHeader('Content-Type', 'image/svg+xml'); res.end(svg(Number(url.pathname.match(/\d+/)[0])));
  } else if (url.pathname.startsWith('/delay/')) {
    const g = gate(url.pathname.split('/').pop()); g.count++; g.started.resolve();
    await g.release.promise;
    if (!res.destroyed) { res.setHeader('Content-Type', 'image/svg+xml'); res.end(svg(0)); }
  } else if (url.pathname === '/barrier') { res.end('synthetic barrier'); }
  else { res.writeHead(404).end('Synthetic missing fixture'); }
});
const verdicts = [];
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  console.log(`Authorized harness: ${origin}/`);
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
    let browser;
    let context;
    const checks = [];
    const failures = [];
    const jsErrors = [];
    const violations = [];
    const observations = { jpegDimensions: [], pdf: [] };
    try {
      browser = await engine.launch({ headless: true });
      context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
      await context.route('**/*', async route => {
        const url = route.request().url();
        if (url.startsWith('data:') || url.startsWith(`blob:${origin}/`) || new URL(url).origin === origin) await route.continue();
        else { violations.push(`Blocked off-origin request: ${url}`); await route.abort(); }
      });
      await context.addInitScript(() => {
        const originalOpen = window.open;
        window.qaOpenCalls = [];
        window.open = function(url, ...args) {
          const resolved = url ? new URL(url, location.href).href : 'about:blank';
          window.qaOpenCalls.push(resolved);
          if (resolved !== 'about:blank' && new URL(resolved).origin !== location.origin) {
            throw new Error('QA blocked off-origin window.open');
          }
          return originalOpen.call(this, url, ...args);
        };
      });
      let pagesOpened = 0;
      context.on('page', target => {
        pagesOpened++;
        target.on('framenavigated', frame => {
          if (frame.url() !== 'about:blank' && new URL(frame.url()).origin !== origin) {
            violations.push(`Unauthorized navigation: ${frame.url()}`);
            void target.close();
          }
        });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => jsErrors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') jsErrors.push(message.text()); });
      const downloads = [];
      const httpErrors = [];
      page.on('download', download => downloads.push(download));
      page.on('response', response => {
        if (response.status() >= 400 && response.url() !== `${origin}/missing.svg`) {
          httpErrors.push(`${response.status()} ${response.url()}`);
        }
      });
      await page.goto(`${origin}/`, { waitUntil: 'load' });
      await page.waitForFunction(() => window.qa && window.mounted === 1);
      const prepare = () => page.getByRole('button', { name: 'Share submission spreadsheet', exact: true });
      const chat = () => page.getByRole('button', { name: 'Send spreadsheet to team chat', exact: true });
      const downloadButton = () => page.getByRole('button', { name: 'Download Spreadsheet', exact: true });
      const cancel = () => page.getByRole('button', { name: 'Cancel Spreadsheet Export', exact: true });
      async function mount(config = {}) {
        const id = await page.evaluate(c => window.qa.mount(c), config);
        await page.waitForFunction(id => window.mounted === id, id);
      }
      async function inspectLinks(locator) {
        // Inspect resolved links before any UI click, including unexpected ancestor links.
        const urls = await locator.evaluate(el => [...document.querySelectorAll('a[href]')].map(a => a.href)
          .concat(el.closest('a[href]')?.href || []));
        for (const url of urls) assert.ok(new URL(url).origin === origin, `Untrusted link: ${url}`);
        assert.equal(page.url(), `${origin}/`);
      }
      async function click(locator) {
        await inspectLinks(locator);
        await locator.click();
      }
      async function enabled(locator, value = true) {
        await page.waitForFunction(({label, value}) => {
          const button = [...document.querySelectorAll('[role="button"],button')].find(el => el.getAttribute('aria-label') === label || el.textContent === label);
          return button && !(button.disabled || button.getAttribute('aria-disabled') === 'true') === value;
        }, {label: await locator.getAttribute('aria-label'), value});
      }
      async function inspectWorkbook(bytes, count, dimensions = [32, 24]) {
        const wb = new ExcelJS.Workbook(); await wb.xlsx.load(bytes);
        assert.equal(wb.worksheets.length, 1);
        const ws = wb.worksheets[0];
        const values = [];
        ws.eachRow(row => row.eachCell(cell => values.push(String(cell.value ?? ''))));
        for (const text of ['Lone Oak Coffee', '0012', 'Lone Oak Coffee | Quantity: 0 | Expiry: 2027-02-03']) {
          assert.ok(values.includes(text), `Missing workbook value: ${text}`);
        }
        const storeRow = ws.getColumn('A').values.findIndex(value => value === 'STORE NUMBER');
        assert.ok(storeRow > 0, 'store-number row exists');
        assert.equal(ws.getCell(`B${storeRow}`).value, '0012', 'store number stays a literal string with leading zeros');
        const images = ws.getImages(); assert.equal(images.length, count, 'embedded image count');
        const jpegParser = await PDFDocument.create();
        let firstRow;
        for (let i = 0; i < images.length; i++) {
          const {range, imageId} = images[i];
          firstRow ??= range.tl.nativeRow;
          assert.equal(range.tl.nativeCol, i % 2, `photo ${i} grid column`);
          assert.equal(range.tl.nativeRow, firstRow + Math.floor(i / 2) * 12, `photo ${i} grid row`);
          const media = wb.getImage(imageId);
          assert.equal(media.extension, 'jpeg');
          const jpeg = await jpegParser.embedJpg(media.buffer);
          assert.deepEqual([jpeg.width, jpeg.height], dimensions, `photo ${i} embedded JPEG dimensions`);
          assert.ok(Math.max(jpeg.width, jpeg.height) <= 1024, 'JPEG max edge is 1024');
          assert.equal(jpeg.width / jpeg.height, 4 / 3, 'JPEG preserves fixture aspect ratio');
          const pixel = await page.evaluate(b64 => window.qa.sample(b64), Buffer.from(media.buffer).toString('base64'));
          pixel.forEach((channel, j) => assert.ok(Math.abs(channel - colors[i][j]) <= 5, `photo ${i} content/order: ${pixel}`));
        }
      }
      async function parseDownload(promise, count, dimensions) {
        const download = await promise;
        assert.equal(await download.failure(), null);
        assert.match(download.suggestedFilename(), /^synthetic-qa-.*\.xlsx$/);
        await inspectWorkbook(await readFile(await download.path()), count, dimensions);
      }
      async function inspectPdf(bytes, count, dimensions = [32, 24]) {
        assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
        const pdf = await PDFDocument.load(bytes);
        const expected = count === 20 ? [4, 8, 8, 0] : [count, 0];
        assert.equal(pdf.getPageCount(), expected.length, 'PDF pages including store/product details');
        const isImage = object => object instanceof PDFRawStream
          && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image';
        const images = pdf.context.enumerateIndirectObjects().filter(([, object]) => isImage(object));
        assert.equal(images.length, count, 'PDF image XObject count');
        const imageDimensions = images.map(([, image]) => {
          const width = image.dict.lookup(PDFName.of('Width')).asNumber();
          const height = image.dict.lookup(PDFName.of('Height')).asNumber();
          assert.deepEqual([width, height], dimensions, 'PDF image XObject dimensions');
          assert.ok(Math.max(width, height) <= 1400, 'PDF max image edge is 1400');
          assert.equal(width / height, 4 / 3, 'PDF image aspect ratio');
          return [width, height];
        });
        const perPage = pdf.getPages().map(pdfPage => {
          assert.deepEqual([pdfPage.getWidth(), pdfPage.getHeight()], [612, 792]);
          const resources = pdfPage.node.Resources();
          const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
          return (xobjects?.entries() || []).filter(([, ref]) => isImage(pdf.context.lookup(ref))).length;
        });
        assert.deepEqual(perPage, expected, 'PDF image XObjects referenced per page');
        return {photos:count, pages:pdf.getPageCount(), imageXObjects:images.length, imagesPerPage:perPage, imageDimensions};
      }
      async function test(label, fn) {
        try { await fn(); checks.push(label); console.log(`PASS ${name}: ${label}`); }
        catch (error) { failures.push(`${label}: ${error.stack || error}`); console.error(`FAIL ${name}: ${label}: ${error.message}`); }
      }
      await test('not-ready controls disabled', async () => {
        await mount({ready:false}); await enabled(prepare(), false); await enabled(chat(), false);
        assert.equal(await page.getByText('Photos and products must finish loading before spreadsheet export.').count(), 1);
      });
      for (const count of [0, 2, 20]) {
        await test(`${count}-photo real UI download + ExcelJS content/order/grid`, async () => {
          await mount({photos: Array.from({length:count}, (_, i) => `${origin}/photo/${i}.svg`)});
          const before = downloads.length;
          await click(prepare()); await downloadButton().waitFor(); await enabled(prepare());
          assert.equal(downloads.length, before, 'prepare must not auto-download');
          const event = page.waitForEvent('download'); await click(downloadButton());
          await parseDownload(event, count);
          for (const [width, height] of [[1280,800],[390,844]]) {
            await page.setViewportSize({width,height});
            for (const label of ['Share submission spreadsheet','Send spreadsheet to team chat','Download Spreadsheet','Share Prepared File']) {
              const control = page.getByRole('button', {name:label, exact:true});
              assert.equal(await control.isVisible(), true);
              const box = await control.boundingBox();
              assert.ok(box.width > 0 && box.height >= 40 && box.x >= 0 && box.x + box.width <= width + 1
                && box.y >= 0 && box.y + box.height <= height + 1, `${label} layout ${width}x${height}: ${JSON.stringify(box)}`);
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal overflow');
          }
        });
      }
      await test('large 4096x3072 photo embeds 1024x768 JPEG with preserved aspect', async () => {
        await mount({photos:[`${origin}/photo/large.svg`]});
        await click(prepare()); await downloadButton().waitFor(); await enabled(prepare());
        const event = page.waitForEvent('download'); await click(downloadButton());
        await parseDownload(event, 1, [1024, 768]);
        observations.jpegDimensions.push({source:[4096,3072], embedded:[1024,768]});
      });
      await test('unsupported share emits error notice with Download; cancelled share does not resend', async () => {
        await page.evaluate(() => { window.notices = []; window.qa.share('unsupported'); });
        await click(page.getByRole('button', {name:'Share Prepared File', exact:true}));
        await page.waitForFunction(() => window.notices.some(n => n[0] === 'error'
          && /cannot share.*Use Download Spreadsheet.*Mail/i.test(n[1])));
        assert.equal(await page.evaluate(() => window.notices.length), 1);
        assert.deepEqual(await page.evaluate(() => window.alerts), []);
        assert.equal(await downloadButton().isVisible(), true);
        assert.equal(await page.evaluate(() => window.shareCalls), 0);
        const before = downloads.length;
        await page.evaluate(() => { window.notices = []; window.qa.share('cancel'); });
        await click(page.getByRole('button', {name:'Share Prepared File', exact:true}));
        await page.evaluate(() => window.qa.barrier());
        assert.equal(await page.evaluate(() => window.shareCalls), 1);
        assert.deepEqual(await page.evaluate(() => window.notices), [], 'AbortError cancellation stays silent');
        assert.deepEqual(await page.evaluate(() => window.alerts), []);
        assert.equal(downloads.length, before);
        assert.deepEqual(await page.evaluate(() => window.routes), []);
      });
      await test('blocked prepared download: actionable notice, anchor cleanup, usable controls and retry', async () => {
        await mount({photos:[`${origin}/photo/0.svg`, `${origin}/photo/1.svg`]});
        await click(prepare()); await downloadButton().waitFor(); await enabled(prepare());
        const beforeDownloads = downloads.length;
        const beforeAnchors = await page.locator('a').count();
        try {
          await page.evaluate(() => {
            window.notices = [];
            window.qaBlockedAnchor = null;
            window.qaAnchorClickDescriptor = Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, 'click');
            Object.defineProperty(HTMLAnchorElement.prototype, 'click', { configurable:true, writable:true, value() {
              if (new URL(this.href).origin !== location.origin) throw new Error('QA rejected off-origin anchor');
              window.qaBlockedAnchor = {element:this, attached:this.isConnected};
              throw new Error('Synthetic browser download block');
            }});
          });
          await click(downloadButton());
          await page.waitForFunction(() => window.notices.some(n => n[0] === 'error'
            && /prevented.*download.*Allow downloads.*another.*browser/i.test(n[1])));
          assert.equal(await page.evaluate(() => window.notices.length), 1);
          assert.deepEqual(await page.evaluate(() => ({
            attempted:!!window.qaBlockedAnchor,
            attachedAtClick:window.qaBlockedAnchor?.attached,
            attachedAfterError:window.qaBlockedAnchor?.element.isConnected,
          })), {attempted:true, attachedAtClick:true, attachedAfterError:false});
          assert.equal(await page.locator('a').count(), beforeAnchors, 'no leaked download anchor');
          assert.equal(downloads.length, beforeDownloads, 'blocked click must not download');
          for (const control of [prepare(), chat(), downloadButton(), page.getByRole('button', {name:'Share Prepared File', exact:true})]) {
            assert.equal(await control.isVisible(), true); await enabled(control);
          }
          assert.equal(await cancel().count(), 0);
          assert.deepEqual(await page.evaluate(() => window.routes), []);
        } finally {
          await page.evaluate(() => {
            if (window.qaAnchorClickDescriptor) {
              Object.defineProperty(HTMLAnchorElement.prototype, 'click', window.qaAnchorClickDescriptor);
            } else { delete HTMLAnchorElement.prototype.click; }
            delete window.qaAnchorClickDescriptor;
            delete window.qaBlockedAnchor;
          });
        }
        const event = page.waitForEvent('download'); await click(downloadButton());
        await parseDownload(event, 2);
        assert.equal(downloads.length, beforeDownloads + 1, 'same prepared file retries successfully');
        assert.equal(await page.locator('a').count(), beforeAnchors);
      });
      for (const destination of ['prepare', 'chat']) {
        await test(`delayed HTTP ${destination}: progress, cancellation, no late effects`, async () => {
          const key = `${name}-${destination}`; const g = gate(key);
          await mount({photos:[`${origin}/delay/${key}`]});
          const before = downloads.length;
          await click(destination === 'chat' ? chat() : prepare());
          await bounded(g.started.promise, 'delayed image request');
          assert.equal(await page.getByText('Preparing photo 1/1…', {exact:true}).isVisible(), true);
          await enabled(prepare(), false); await enabled(chat(), false);
          await click(cancel()); await enabled(prepare());
          g.release.resolve();
          await page.waitForFunction(() => window.fetches === 0);
          await page.evaluate(() => window.qa.barrier());
          assert.equal(await downloadButton().count(), 0);
          assert.equal(downloads.length, before);
          assert.deepEqual(await page.evaluate(() => window.routes), []);
          assert.deepEqual(await page.evaluate(() => window.notices), []);
          assert.equal(await cancel().count(), 0);
        });
      }
      await test('double-tap lock produces one delayed export', async () => {
        const key = `${name}-double`; const g = gate(key);
        await mount({photos:[`${origin}/delay/${key}`]});
        // Same-turn dispatch exercises the hook ref lock before React commits busy state.
        await inspectLinks(prepare());
        await prepare().evaluate(el => { el.click(); el.click(); });
        await bounded(g.started.promise, 'double-tap request');
        g.release.resolve(); await downloadButton().waitFor(); await enabled(prepare());
        assert.equal(g.count, 1);
        assert.equal(await page.evaluate(() => window.notices.filter(n => n[0] === 'success').length), 1);
      });
      await test('missing image rejects; controls restore and retry succeeds', async () => {
        await mount({photos:[`${origin}/missing.svg`]}); await click(prepare());
        await page.waitForFunction(() => window.notices.some(n => n[0] === 'error' && /404/.test(n[1])));
        await enabled(prepare()); await enabled(chat());
        assert.equal(await downloadButton().count(), 0);
        await mount(); await click(prepare()); await downloadButton().waitFor();
      });
      await test('chat registered XLSX bytes, route only, retain/release lifecycle', async () => {
        await mount({photos:[`${origin}/photo/0.svg`, `${origin}/photo/1.svg`]});
        const before = downloads.length; await click(chat());
        await page.waitForFunction(() => window.routes.length === 1); await enabled(chat());
        const route = await page.evaluate(() => window.routes[0]);
        assert.equal(route.pathname, '/chat/send-attachment');
        assert.equal(route.params.teamId, 'synthetic-team'); assert.equal(route.params.submissionId, 'synthetic-report');
        assert.equal(route.params.type, 'excel'); assert.match(route.params.fileName, /^synthetic-qa-.*\.xlsx$/);
        assert.ok(route.params.localPath.startsWith(`blob:${origin}/`));
        const data = await page.evaluate(async uri => {
          if (!window.qa.hasBrowserAttachment(uri)) throw new Error('Missing registry entry');
          window.cleanupAttachment = window.qa.retainBrowserAttachment(uri);
          return [...new Uint8Array(await (await fetch(uri)).arrayBuffer())];
        }, route.params.localPath);
        await inspectWorkbook(Buffer.from(data), 2);
        await page.evaluate(() => window.cleanupAttachment());
        await page.waitForFunction(uri => !window.qa.hasBrowserAttachment(uri), route.params.localPath);
        const released = await page.evaluate(() => {
          const uri = window.qa.registerBrowserAttachment(new Blob(['synthetic']));
          window.qa.releaseBrowserAttachment(uri); return !window.qa.hasBrowserAttachment(uri);
        });
        assert.ok(released); assert.equal(downloads.length, before);
      });
      await test('missing team rejects without navigation', async () => {
        await mount({teamId:null}); await click(chat());
        await page.waitForFunction(() => window.notices.some(n => n[0] === 'error' && /team/.test(n[1])));
        await enabled(chat()); assert.deepEqual(await page.evaluate(() => window.routes), []);
      });
      await test('actual downloadSubmissionExcel API', async () => {
        const event = page.waitForEvent('download');
        await page.evaluate(() => window.qa.downloadSubmissionExcel({...window.qa.base, tags:'', photo_urls:[]}, {fileNamePrefix:'synthetic-qa'}));
        await parseDownload(event, 0);
      });
      for (const count of [0, 2, 20, 'large']) {
        const large = count === 'large';
        const label = large ? 'large 4096x3072 PDF photo embeds 1400x1050 XObject' : `${count}-photo actual PDF download`;
        await test(`${label}: XObjects/pages, no duplicate or popup/tab`, async () => {
          await inspectLinks(prepare());
          const beforeDownloads = downloads.length;
          const beforePages = pagesOpened;
          const beforeOpenCalls = await page.evaluate(() => window.qaOpenCalls.length);
          const event = page.waitForEvent('download');
          const photos = large ? [`${origin}/photo/large.svg`]
            : Array.from({length:count}, (_, i) => `${origin}/photo/${i}.svg`);
          await page.evaluate(({photos, count}) => window.qa.downloadSubmissionPdf({
            ...window.qa.base, tags:'', photo_urls:photos,
          }, {fileNamePrefix:'synthetic-qa-pdf-' + count}), {photos, count});
          const download = await event;
          assert.equal(await download.failure(), null);
          assert.equal(download.suggestedFilename(), `synthetic-qa-pdf-${count}.pdf`);
          const result = await inspectPdf(await readFile(await download.path()), large ? 1 : count, large ? [1400,1050] : [32,24]);
          await page.evaluate(() => window.qa.barrier());
          assert.equal(downloads.length - beforeDownloads, 1, 'exactly one PDF download');
          assert.equal(pagesOpened, beforePages, 'no extra tab, including transient popups');
          assert.equal(context.pages().length, 1);
          assert.equal(await page.evaluate(() => window.qaOpenCalls.length), beforeOpenCalls, 'no window.open attempt');
          assert.equal(page.url(), `${origin}/`);
          observations.pdf.push(result);
        });
      }
      // A 404 fixture is intentional; other console errors must not be hidden.
      const unexpected = jsErrors.filter(message => !/Failed to load resource.*404|404 \(Not Found\)/i.test(message));
      if (unexpected.length) failures.push(`Console/JS errors: ${unexpected.join('\n')}`);
      if (httpErrors.length) failures.push(`Unexpected HTTP errors: ${httpErrors.join(', ')}`);
      if (violations.length) failures.push(...violations);
    } catch (error) { failures.push(error.stack || String(error)); }
    finally {
      for (const g of gates.values()) g.release.resolve();
      try { if (context) await context.close(); }
      finally { if (browser) await browser.close(); }
    }
    verdicts.push({engine:name, verdict:failures.length ? 'FAIL' : 'PASS', passed:checks.length, failures, observations, consoleErrors:jsErrors});
  }
} finally {
  for (const g of gates.values()) g.release.resolve();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
console.log(JSON.stringify({verdicts, limitations:[
  'Synthetic component harness, not full report screen or Expo build; UI settings/haptics and native-only builders are stubbed.',
  'Chat router records destination only; no recipient screen, upload, send, authentication, or remote services are exercised.',
  'Web Share capabilities/cancellation are simulated; no operating-system share sheet is opened.',
  'Sharing feedback is asserted through the real onNotice callback, not a full-screen toast. AbortError cancellation remains silent.',
  'PDF coverage uses the actual web API, not a report-screen PDF button. No native-device or OS share-sheet claims.',
  'ImageBitmap cleanup is not instrumented; the SVG fixture may use the HTMLImageElement fallback. No screenshots or persistent profiles.',
  'Blocked-download coverage injects an anchor click exception; actual browser policy blocking is not configured.',
  'Delayed object-URL revocation is not timed or instrumented; anchor cleanup on click failure and successful retry are verified.',
  'Only deliberate missing-fixture HTTP 404 console messages are excluded from JS error verdicts.'
]}, null, 2));
if (verdicts.length !== 3 || verdicts.some(v => v.verdict !== 'PASS')) process.exitCode = 1;
