import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function load(file, mocks = {}, globals = {}) {
  const exports = {};
  const output = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(output, {
    exports, AbortController, setTimeout, clearTimeout, Uint8Array, Blob, fetch, console, __DEV__: false,
    require: name => {
      if (name in mocks) return mocks[name];
      if (name === './exportTask') return load('src/lib/exportTask.ts');
      if (name === './reportProducts') return load('src/lib/reportProducts.ts');
      if (name === './reportPhotos') return { MAX_REPORT_PHOTOS: 20 };
      return require(name);
    }, ...globals,
  });
  return exports;
}
const flush = () => new Promise(setImmediate);
function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}
const payload = {
  store_site: 'Synthetic', store_number: '0012', store_chain: 'Chain', brand: 'Lone Oak Coffee',
  date: '2026-12-20', photo_urls: [],
  products: [{ product: 'Coffee', quantity: 0, expiry_date: '2027-01-31', sort_order: 0 }],
};
function android(overrides = {}) {
  const RealExcel = require('exceljs');
  const calls = { downloads: 0, images: 0, writes: 0, deletes: [], progress: [], bytes: null, workbooks: 0 };
  let workbook;
  class Workbook extends RealExcel.Workbook { constructor() { super(); workbook = this; calls.workbooks++; } }
  const mod = load('src/lib/exportSpreadsheet.native.ts', {
    exceljs: { default: { Workbook } }, './shareFile.native': {},
    'expo-file-system/legacy': {
      cacheDirectory: 'file:///app-cache/', documentDirectory: 'file:///documents/', EncodingType: { Base64: 'base64' },
      makeDirectoryAsync: async () => {},
      deleteAsync: async uri => { calls.deletes.push(uri); },
      downloadAsync: (_url, uri) => { calls.downloads++; return overrides.download ?? Promise.resolve({ uri, status: 200 }); },
      writeAsStringAsync: async (_uri, bytes) => { calls.writes++; calls.bytes = Buffer.from(bytes, 'base64'); },
      getInfoAsync: async () => ({ exists: true, isDirectory: false, size: calls.bytes?.length || 0 }),
    },
    'expo-image-manipulator': {
      SaveFormat: { JPEG: 'jpeg' },
      manipulateAsync: async () => { calls.images++; return { base64: 'YQ==', width: 100, height: 100 }; },
    },
  });
  return { ...mod, calls, workbook: () => workbook };
}
for (const count of [0, 2, 20]) {
  test(`Android: ${count}-photo XLSX contains all fields/images and reports progress`, async () => {
    const mod = android();
    await mod.buildSubmissionSpreadsheetFileWithRetries({ ...payload, photo_urls: Array(count).fill('https://example.invalid/photo.jpg') }, {
      onProgress: message => mod.calls.progress.push(message),
    });
    assert.equal(mod.calls.writes, 1);
    assert.equal(mod.calls.downloads, count);
    assert.equal(mod.calls.images, count);
    assert.equal(mod.workbook().worksheets[0].getImages().length, count);
    assert.ok(mod.calls.bytes.length > 0);
    const Workbook = require('exceljs').Workbook;
    const roundtrip = new Workbook();
    await roundtrip.xlsx.load(mod.calls.bytes);
    const values = {};
    roundtrip.worksheets[0].eachRow(row => { values[row.getCell(1).value] = row.getCell(2).value; });
    assert.equal(values['STORE NUMBER'], '0012');
    assert.equal(values.BRAND, 'Lone Oak Coffee');
    assert.equal(values['PRODUCT 1'], 'Coffee | Quantity: 0 | Expiry: 2027-01-31');
    assert.ok(mod.calls.progress.includes('Writing spreadsheet…'));
    if (count) assert.ok(mod.calls.progress.includes(`Preparing photo ${count}/${count}…`));
  });
}
for (const scenario of ['cancel', 'timeout']) {
  test(`Android ${scenario} during download stops retries and late generation`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = deferred();
    const mod = android({ download: pending.promise });
    const controller = new AbortController();
    const failure = assert.rejects(mod.buildSubmissionSpreadsheetFileWithRetries({ ...payload, photo_urls: ['https://example.invalid/photo.jpg'] }, {
      signal: controller.signal,
    }), { name: scenario === 'cancel' ? 'AbortError' : 'TimeoutError' });
    // Native builder yields before download; drain those two scheduled frames.
    for (let i = 0; i < 3; i++) { t.mock.timers.tick(0); await flush(); }
    assert.equal(mod.calls.downloads, 1);
    if (scenario === 'cancel') controller.abort();
    else t.mock.timers.tick(30_000);
    await failure;
    assert.equal(mod.calls.workbooks, 1, 'must not restart a cancelled/timed-out job');
    assert.equal(mod.calls.writes + mod.calls.images, 0);
    pending.resolve({ uri: 'file:///app-cache/late.jpg', status: 200 });
    await flush();
    assert.ok(mod.calls.deletes.length > 0);
    assert.equal(mod.calls.writes + mod.calls.images, 0);
  });
}

for (const platform of ['ios', 'android', 'web']) {
  for (const target of ['team', 'submission', 'direct']) {
    test(`${platform}: ${target} chat carries actual bytes, spreadsheet MIME and durable storage reference`, async () => {
      const bytes = Uint8Array.from([80, 75, 3, 4, 10, 20, 30]);
      const calls = { upload: [], inserts: [], reads: 0, copies: 0 };
      const supabase = {
        auth: { getUser: async () => ({ data: { user: { id: 'synthetic-user' } } }) },
        storage: { from: bucket => ({
          upload: async (path, value, options) => { calls.upload.push({ bucket, path, value, options }); return { data: { path } }; },
          createSignedUrl: async () => ({ data: { signedUrl: 'https://example.invalid/temporary' } }),
        }) },
        from: table => ({ insert: row => {
          calls.inserts.push({ table, row });
          return { error: null, select: () => ({ single: async () => ({ data: row }) }) };
        } }),
      };
      const uri = platform === 'web' ? URL.createObjectURL(new Blob([bytes])) : platform === 'android' ? 'content://synthetic/report.xlsx' : 'file:///synthetic/report.xlsx';
      try {
        const helpers = load('src/lib/supabaseHelpers.ts', {
          'react-native': { Platform: { OS: platform } }, './supabase': { supabase },
          'expo-file-system/legacy': {
            cacheDirectory: 'file:///app-cache/', EncodingType: { Base64: 'base64' },
            copyAsync: async () => { calls.copies++; },
            readAsStringAsync: async () => { calls.reads++; return Buffer.from(bytes).toString('base64'); },
          },
        });
        const mocks = { './supabase': { supabase }, './supabaseHelpers': helpers, './uuid': { generateUuid: () => 'synthetic-id' } };
        let result;
        if (target === 'direct') {
          const direct = load('src/lib/directMessages.ts', mocks);
          result = await direct.sendDirectFileAttachmentFromPath({ teamId: 'team', recipientId: 'recipient', localPath: uri, fileName: 'report.xlsx', attachmentType: 'excel' });
        } else {
          const chat = load('src/lib/chat.ts', mocks);
          result = await chat.sendExcelFileAttachmentMessageFromPath('team', target === 'submission' ? 'report-id' : null, uri, 'report.xlsx', '', { is_internal: target === 'team' });
        }
        assert.equal(result.success, true);
        assert.equal(calls.upload.length, 1);
        assert.equal(calls.upload[0].bucket, 'chat');
        assert.deepEqual(new Uint8Array(calls.upload[0].value), bytes);
        assert.equal(calls.upload[0].options.contentType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        assert.equal(calls.inserts.length, 1);
        assert.equal(calls.inserts[0].row.attachment_type, 'excel');
        const reference = target === 'direct' ? calls.inserts[0].row.attachment_url : calls.inserts[0].row.attachment_path;
        assert.equal(reference, calls.upload[0].path);
        assert.ok(!reference.startsWith('blob:') && !reference.startsWith('file:'));
        assert.equal(calls.reads, platform === 'web' ? 0 : 1);
        assert.equal(calls.copies, platform === 'android' ? 1 : 0);
      } finally { if (platform === 'web') URL.revokeObjectURL(uri); }
    });
  }
}

test('browser attachment lifetime tolerates Strict Mode cleanup/remount, then revokes on real release', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const revoked = [];
  const documents = load('src/lib/browserDocuments.ts', {}, {
    URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: uri => revoked.push(uri) },
  });
  const uri = documents.registerBrowserAttachment(new Blob(['synthetic']));
  const firstCleanup = documents.retainBrowserAttachment(uri);
  firstCleanup();
  const lastCleanup = documents.retainBrowserAttachment(uri);
  t.mock.timers.tick(0);
  assert.equal(documents.hasBrowserAttachment(uri), true);
  assert.equal(revoked.length, 0);
  lastCleanup();
  t.mock.timers.tick(0);
  assert.equal(documents.hasBrowserAttachment(uri), false);
  assert.deepEqual(revoked, [uri]);
});

for (const kind of ['team_chat', 'member']) {
  test(`${kind} recipient: double taps send once, failure is exposed inline and retry works`, async () => {
    const text = readFileSync(new URL('../app/chat/send-attachment.tsx', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('picker.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let handler;
    function visit(node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'doSend') handler = node.initializer.getText(ast);
      ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.ok(handler);
    assert.match(text, /sendError \? <Text accessibilityRole="alert"/);
    const pending = deferred();
    let requests = 0;
    const errors = [], routes = [];
    const context = {
      exports: {}, sendingLock: { current: false }, teamId: 'team', attachmentAvailable: true,
      submissionId: 'report', localPath: 'blob:synthetic', fileName: 'report.xlsx', type: 'excel',
      setSending() {}, setSendError: error => errors.push(error), Alert: { alert() {} },
      router: { replace: route => routes.push(route) },
      sendExcelFileAttachmentMessageFromPath: () => { requests++; return pending.promise; },
      sendDirectFileAttachmentFromPath: () => { requests++; return pending.promise; },
    };
    vm.runInNewContext(ts.transpileModule(`exports.send = ${handler};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
    const target = { kind, userId: 'recipient' };
    const first = context.exports.send(target);
    await context.exports.send(target);
    assert.equal(requests, 1);
    pending.resolve({ success: false, error: 'Synthetic upload denied' });
    await first;
    assert.equal(errors.at(-1), 'Synthetic upload denied');
    assert.equal(context.sendingLock.current, false);
    assert.equal(routes.length, 0);
    context.sendExcelFileAttachmentMessageFromPath = context.sendDirectFileAttachmentFromPath = async () => ({ success: true });
    await context.exports.send(target);
    assert.equal(routes.length, 1);
    assert.equal(context.sendingLock.current, false);
  });
}

test('iOS native writer no longer silently drops rows after row60', () => {
  const native = readFileSync(new URL('../modules/rws-xlsx-writer/ios/RwsXlsxWriterModule.m', import.meta.url), 'utf8');
  assert.doesNotMatch(native, /if\s*\(r\s*>\s*60\)\s*break/);
});
