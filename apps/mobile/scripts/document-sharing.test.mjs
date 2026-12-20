import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
function load(file, mocks) {
  const output = ts.transpileModule(source(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(output, {
    exports, require: (name) => {
      if (name in mocks) return mocks[name];
      if (name === './exportTask') return load('src/lib/exportTask.ts', {});
      return require(name);
    },
    console, setTimeout, clearTimeout, Uint8Array, __DEV__: false,
  }, { filename: file });
  return exports;
}

function sharing({ platform = 'ios', size = 2.5 * 1024 * 1024, choice = 'Choose app', available = true, error = false, fileInfo } = {}) {
  const calls = { shares: [], alerts: [], copies: [], directories: [], fallback: 0, deleted: 0 };
  const mod = load('src/lib/shareFile.native.ts', {
    'react-native': {
      Platform: { OS: platform },
      Share: { share: () => { calls.fallback++; throw new Error('Must not use text/local URL fallback'); } },
      Alert: { alert: (title, message, buttons, options) => {
        calls.alerts.push({ title, message });
        if (choice === 'dismiss') options.onDismiss();
        else buttons.find((button) => button.text === choice).onPress();
      } },
    },
    'expo-file-system/legacy': {
      cacheDirectory: 'file:///cache/',
      getInfoAsync: async () => fileInfo ?? ({ exists: true, isDirectory: false, size }),
      makeDirectoryAsync: async (...args) => calls.directories.push(args),
      copyAsync: async (args) => calls.copies.push(args),
      deleteAsync: async () => { calls.deleted++; },
    },
    'expo-sharing': {
      isAvailableAsync: async () => available,
      shareAsync: async (...args) => { calls.shares.push(args); if (error) throw new Error('Native error'); },
    },
  });
  return { ...mod, calls };
}

for (const platform of ['ios', 'android']) {
  test(`${platform}: share a 2.5MB PDF attachment once, with PDF metadata and SMS guidance`, async () => {
    const { shareFileNative, calls } = sharing({ platform });
    await shareFileNative('file:///documents/kroger-report.pdf', { mimeType: 'text/plain', uti: 'public.text' });
    assert.equal(calls.shares.length, 1);
    const [uri, options] = calls.shares[0];
    assert.match(uri, /^file:\/\/\/cache\/shares\/[^/]+\/kroger-report\.pdf$/);
    assert.equal(options.mimeType, 'application/pdf');
    assert.equal(options.UTI, 'com.adobe.pdf');
    assert.equal(calls.copies[0].from, 'file:///documents/kroger-report.pdf');
    assert.equal(calls.copies[0].to, uri);
    assert.match(calls.alerts[0].title, /PDF \(2.50 MB\)/);
    assert.match(calls.alerts[0].message, /SMS\/MMS.*iPhone\/Android/);
    assert.match(calls.alerts[0].message, /Mail/);
    assert.match(calls.alerts[0].message, /does not confirm delivery/);
    assert.equal(calls.fallback, 0);
    assert.equal(calls.deleted, 0, 'receiving app may still need to read the file');
  });

  test(`${platform}: XLSX is an actual spreadsheet attachment, not a file URL sent as text`, async () => {
    const { shareFileNative, calls } = sharing({ platform, size: 500 });
    await shareFileNative('file:///documents/report.xlsx');
    assert.equal(calls.shares[0][1].mimeType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.equal(calls.shares[0][1].UTI, 'org.openxmlformats.spreadsheetml.sheet');
    assert.match(calls.alerts[0].title, /XLSX \(1 KB\)/);
    assert.equal(calls.fallback, 0);
  });

  test(`${platform}: native sharing failure does not silently retry another transport`, async () => {
    const { shareFileNative, calls } = sharing({ platform, error: true });
    await assert.rejects(shareFileNative('file:///documents/report.pdf'), /Unable to open file sharing/);
    assert.equal(calls.shares.length, 1);
    assert.equal(calls.fallback, 0);
  });
}

for (const choice of ['Cancel', 'dismiss']) {
  test(`${choice} exits without staging, sharing or reporting a delivery failure`, async () => {
    const { shareFileNative, calls } = sharing({ choice });
    await shareFileNative('file:///documents/report.pdf');
    assert.equal(calls.shares.length, 0);
    assert.equal(calls.copies.length, 0);
  });
}

for (const fileInfo of [
  { exists: false }, { exists: true, isDirectory: true, size: 100 },
  { exists: true, isDirectory: false, size: 0 },
  { exists: true, isDirectory: false, size: NaN },
]) {
  test(`invalid attachment ${JSON.stringify(fileInfo)} fails before presenting share UI`, async () => {
    const { shareFileNative, calls } = sharing({ fileInfo });
    await assert.rejects(shareFileNative('file:///documents/report.pdf'), /missing or empty/);
    assert.equal(calls.shares.length, 0);
    assert.equal(calls.alerts.length, 0);
  });
}

test('remote URLs and unavailable sharing never fall back to leaking private file locations', async () => {
  const { shareFileNative, calls } = sharing({ available: false });
  await assert.rejects(shareFileNative('https://example.com/report.pdf'), /Download the attachment/);
  await assert.rejects(shareFileNative('file:///documents/report.pdf'), /sharing is unavailable/);
  assert.equal(calls.fallback, 0);
  assert.equal(calls.shares.length, 0);
});

test('staging preserves filename extension, shortens long names, and never overwrites a previous attachment', async () => {
  const { shareFileNative, calls } = sharing();
  const file = `file:///documents/${'long-store-name-'.repeat(20)}.PDF`;
  await shareFileNative(file);
  await shareFileNative(file);
  const names = calls.shares.map(([uri]) => uri.split('/').at(-1));
  assert.equal(names[0].length, 84);
  assert.match(names[0], /\.pdf$/);
  assert.notEqual(calls.shares[0][0], calls.shares[1][0]);
});

test('an incomplete staged attachment never reaches the native share provider', async () => {
  let reads = 0;
  const mod = load('src/lib/shareFile.native.ts', {
    'react-native': { Alert: { alert: (_title, _message, buttons) => buttons[1].onPress() } },
    'expo-file-system/legacy': {
      cacheDirectory: 'file:///cache/',
      getInfoAsync: async () => ({ exists: true, isDirectory: false, size: ++reads === 1 ? 100 : 10 }),
      makeDirectoryAsync: async () => {}, copyAsync: async () => {},
    },
    'expo-sharing': { isAvailableAsync: async () => true, shareAsync: () => assert.fail('Partial file shared') },
  });
  await assert.rejects(mod.shareFileNative('file:///report.pdf'), /complete attachment/);
});

test('PDF sharing failure never opens an unrelated print dialog', async () => {
  let prints = 0;
  const mod = load('src/lib/exportPdf.native.ts', {
    './reportProducts': { productExportRows: () => [] }, './reportPhotos': { MAX_REPORT_PHOTOS: 20 },
    'expo-file-system/legacy': {
      deleteAsync: async () => {}, copyAsync: async () => {}, getInfoAsync: async () => ({ exists: true }),
    },
    'expo-print': {
      printToFileAsync: async () => ({ uri: 'file:///temp.pdf' }), printAsync: () => { prints++; },
    },
    'expo-image-manipulator': {},
    './storageAccess': { ensureExportDirectory: async () => 'file:///exports/' },
    './shareFile.native': { shareFileNative: async () => { throw new Error('sharing failed'); } },
  });
  await assert.rejects(mod.downloadSubmissionPdf({ photo_urls: [] }), /sharing failed/);
  assert.equal(prints, 0);
});

for (const platform of ['ios', 'android']) {
  for (const streamingWorks of [true, false]) {
    test(`${platform}: full spreadsheet build preserves products and all photos (streaming=${streamingWorks})`, async () => {
      const payload = { store_number: '0012', store_chain: 'Test', products: [{ product: 'Coffee', quantity: 0 }], photo_urls: Array(20).fill('photo') };
      let nativeCalls = 0;
      let jsCalls = 0;
      const mod = load('src/lib/buildReportSpreadsheet.native.ts', {
        'react-native': { Platform: { OS: platform } },
        './submissionSpreadsheet.streaming.native': {
          buildStreamingSubmissionSpreadsheetToPath: async (actual, name) => {
            nativeCalls++; assert.equal(actual, payload); assert.equal(name, 'report');
            if (!streamingWorks) throw new Error('Missing native module');
            return 'file:///native.xlsx';
          },
        },
        './exportSpreadsheet.native': {
          buildSubmissionSpreadsheetFileWithRetries: async (actual, options) => {
            jsCalls++; assert.equal(actual, payload); assert.equal(options.fileNamePrefix, 'report');
            return 'file:///local.xlsx';
          },
        },
      });
      if (platform === 'ios' && !streamingWorks) {
        await assert.rejects(mod.buildReportSpreadsheet(payload, 'report'), /Missing native module/);
      } else {
        const result = await mod.buildReportSpreadsheet(payload, 'report');
        assert.equal(result, platform === 'ios' ? 'file:///native.xlsx' : 'file:///local.xlsx');
      }
      assert.equal(nativeCalls, platform === 'ios' ? 1 : 0);
      assert.equal(jsCalls, platform === 'ios' ? 0 : 1, 'iPhone failures must never load ExcelJS');
    });
  }
}

test('native fallback workbook contains every store/product detail, including zero and expiry', async () => {
  const ExcelJS = require('exceljs');
  let workbook;
  class Workbook extends ExcelJS.Workbook { constructor() { super(); workbook = this; } }
  const mod = load('src/lib/exportSpreadsheet.native.ts', {
    exceljs: { default: { Workbook } },
    './reportPhotos': { MAX_REPORT_PHOTOS: 20 },
    './reportProducts': load('src/lib/reportProducts.ts', {}),
    './shareFile.native': {},
    'expo-image-manipulator': {},
    'expo-file-system/legacy': {
      documentDirectory: 'file:///docs/', EncodingType: { Base64: 'base64' },
      makeDirectoryAsync: async () => {}, writeAsStringAsync: async () => {},
      getInfoAsync: async () => ({ exists: true, isDirectory: false, size: 1024 }),
    },
  });
  await mod.buildSubmissionSpreadsheetFile({
    store_site: 'Store', brand: 'Lone Oak Coffee', store_number: '0012', store_chain: 'Chain',
    date: '2026-12-01', photo_urls: [],
    products: [
      { product: 'Coffee', quantity: 0, expiry_date: '2027-01-31', sort_order: 0 },
      { product: 'Decaf', quantity: 2.5, expiry_date: null, sort_order: 1 },
    ],
  });
  const values = {};
  workbook.worksheets[0].eachRow((row) => { values[row.getCell(1).value] = row.getCell(2).value; });
  assert.equal(values.BRAND, 'Lone Oak Coffee');
  assert.equal(values['STORE NUMBER'], '0012');
  assert.equal(values['STORE CHAIN'], 'Chain');
  assert.equal(values['PRODUCT 1'], 'Coffee | Quantity: 0 | Expiry: 2027-01-31');
  assert.equal(values['PRODUCT 2'], 'Decaf | Quantity: 2.5 | Expiry: —');
});

test('brand catalogue waits for authentication and reloads when the account becomes available', async () => {
  const file = source('app/form/new.tsx');
  const ast = ts.createSourceFile('new.tsx', file, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect'
      && node.getText(ast).includes('const loadBrands =')) effect = node;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(effect, 'form must load the active catalogue');
  const script = ts.transpileModule(effect.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let requests = 0;
  let brands;
  let dependencies;
  const context = {
    uid: null,
    useEffect: (callback, deps) => { dependencies = deps; callback(); },
    setBrandOptions: (value) => { brands = value; },
    supabase: { from: (table) => {
      requests++; assert.equal(table, 'report_brands');
      return { select: () => ({ eq: (column, value) => {
        assert.equal(column, 'is_active'); assert.equal(value, true);
        return { order: async () => ({ data: [{ name: 'Lone Oak Coffee' }], error: null }) };
      } }) };
    } },
  };
  vm.runInNewContext(script, context);
  assert.equal(requests, 0, 'anonymous RLS results must not replace active brands');
  context.uid = 'signed-in-account';
  vm.runInNewContext(script, context);
  await new Promise(setImmediate);
  assert.equal(requests, 1);
  assert.equal(dependencies[0], context.uid, 'auth changes must rerun the catalogue effect');
  assert.deepEqual(Array.from(brands), ['Lone Oak Coffee']);
});

test('Lone Oak Coffee is selectable alongside the existing three brands', () => {
  const changes = [];
  const mod = load('src/components/BrandPicker.tsx', {
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View', StyleSheet: { create: (styles) => styles } },
  });
  assert.deepEqual(Array.from(mod.FALLBACK_REPORT_BRANDS), ['Richlands', 'Billy Pie', 'Ninja Kombucha', 'Lone Oak Coffee']);
  const tree = mod.default({ options: mod.FALLBACK_REPORT_BRANDS, value: 'Lone Oak Coffee', onChange: (value) => changes.push(value) });
  const options = tree.props.children[1].props.children;
  assert.equal(options.length, 4);
  assert.equal(options[3].props.accessibilityRole, 'radio');
  assert.equal(options[3].props.accessibilityState.selected, true);
  options[3].props.onPress();
  assert.deepEqual(changes, ['Lone Oak Coffee']);
});
