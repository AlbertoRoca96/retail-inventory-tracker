import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
function load(file, mocks = {}) {
  const exports = {};
  const output = ts.transpileModule(source(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(output, {
    exports, AbortController, setTimeout, clearTimeout, console,
    require: name => {
      if (name in mocks) return mocks[name];
      if (name === './exportTask' || name === '../lib/exportTask') return load('src/lib/exportTask.ts');
      if (name === '../lib/browserDocuments') return load('src/lib/browserDocuments.ts');
      if (name === './reportPhotos') return { MAX_REPORT_PHOTOS: 20 };
      if (name === './reportProducts') return load('src/lib/reportProducts.ts');
      return require(name);
    },
  });
  return exports;
}
const flush = () => new Promise(setImmediate);
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const payload = {
  store_site: 'Test store', store_number: '0012', store_chain: 'Chain', brand: 'Lone Oak Coffee',
  date: '2026-12-20', photo_urls: ['https://example.com/authorized-photo.jpg'],
  products: [{ product: 'Coffee', quantity: 0, expiry_date: '2027-01-31', sort_order: 0 }],
};

function stream(overrides = {}) {
  const calls = { downloads: [], deleted: [], writes: [], progress: [], pauses: 0 };
  const mod = load('src/lib/submissionSpreadsheet.streaming.native.ts', {
    'react-native': { Platform: { OS: 'ios' } }, './shareFile.native': {},
    'expo-file-system/legacy': {
      cacheDirectory: overrides.cache === undefined ? 'file:///app-cache/' : overrides.cache,
      documentDirectory: null,
      deleteAsync: async uri => { calls.deleted.push(uri); },
      getInfoAsync: () => overrides.verify ?? Promise.resolve(overrides.info ?? ({ exists: true, isDirectory: false, size: 1024 })),
      createDownloadResumable: (url, dest) => {
        calls.downloads.push({ url, dest });
        return {
          downloadAsync: () => overrides.download ?? Promise.resolve({ uri: dest, status: overrides.status ?? 200 }),
          pauseAsync: async () => { calls.pauses++; },
        };
      },
    },
    'expo-image-manipulator': {
      SaveFormat: { JPEG: 'jpeg' },
      manipulateAsync: input => overrides.resize ?? Promise.resolve({ uri: `${input}.resized.jpg` }),
    },
    'rws-xlsx-writer': { default: {
      isAvailable: () => overrides.check ?? Promise.resolve(true),
      writeSubmissionXlsx: args => {
        calls.writes.push(args);
        return overrides.write ?? Promise.resolve('/native/report.xlsx');
      },
    } },
  });
  return { ...mod, calls, options: { onProgress: message => calls.progress.push(message) } };
}

test('remote photos download inside app cache, all 20 slots and product fields reach the native writer', async () => {
  const mod = stream();
  const data = { ...payload, photo_urls: Array.from({ length: 20 }, (_, index) => `https://example.com/photo${index + 1}.jpg`) };
  assert.equal(await mod.buildStreamingSubmissionSpreadsheetToPath(data, 'report', mod.options), 'file:///native/report.xlsx');
  assert.equal(mod.calls.downloads.length, 20);
  for (const download of mod.calls.downloads) assert.match(download.dest, /^file:\/\/\/app-cache\//);
  const args = mod.calls.writes[0];
  assert.equal(args.imagePaths.length, 20);
  args.imagePaths.forEach((path, index) => assert.equal(path, `${mod.calls.downloads[index].dest}.resized.jpg`.replace('file://', '')));
  assert.ok(args.rows.some(row => row.label === 'STORE NUMBER' && row.value === '0012'));
  assert.ok(args.rows.some(row => row.label === 'PRODUCT 1' && row.value.includes('Quantity: 0') && row.value.includes('2027-01-31')));
  assert.ok(mod.calls.progress.includes('Preparing photo 20/20…'));
  assert.ok(mod.calls.progress.includes('Writing spreadsheet…'));
});

for (const count of [0, 2]) {
  test(`${count}-photo iPhone reports finish native generation without a JS fallback`, async () => {
    const mod = stream();
    await mod.buildStreamingSubmissionSpreadsheetToPath({ ...payload, photo_urls: Array(count).fill(payload.photo_urls[0]) });
    assert.equal(mod.calls.writes.length, 1);
    assert.equal(mod.calls.writes[0].imagePaths.length, count);
    assert.equal(mod.calls.downloads.length, count);
  });
}

test('missing sandbox storage fails promptly without starting the workbook', async () => {
  const mod = stream({ cache: null });
  await assert.rejects(mod.buildStreamingSubmissionSpreadsheetToPath(payload), /storage is unavailable/);
  assert.equal(mod.calls.writes.length, 0);
});

test('HTTP photo failure cannot create a workbook with missing photos', async () => {
  const mod = stream({ status: 403 });
  await assert.rejects(mod.buildStreamingSubmissionSpreadsheetToPath(payload), /Photo download failed/);
  assert.equal(mod.calls.writes.length, 0);
});

for (const stage of ['check', 'download', 'resize', 'write', 'verify']) {
  test(`hung ${stage} has a bounded wait and reports its stage`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = deferred();
    const mod = stream({ [stage]: pending.promise });
    const expected = {
      check: /iOS writer check timed out/, download: /Photo download timed out/,
      resize: /Photo preparation timed out/, write: /Spreadsheet writer timed out/,
      verify: /Spreadsheet verification timed out/,
    };
    const failure = assert.rejects(mod.buildStreamingSubmissionSpreadsheetToPath(payload), expected[stage]);
    await flush();
    t.mock.timers.tick(stage === 'check' || stage === 'verify' ? 5_000 : 30_000);
    await failure;
    if (stage === 'download') assert.equal(mod.calls.pauses, 1);
    const late = {
      check: true, write: '/native/late.xlsx', download: { uri: 'file:///late.jpg', status: 200 },
      resize: { uri: 'file:///late-resized.jpg' }, verify: { exists: true, isDirectory: false, size: 1024 },
    };
    pending.resolve(late[stage]);
    await flush();
  });
}

test('unavailable native writer produces an actionable error before processing photos', async () => {
  const mod = stream({ check: Promise.resolve(false) });
  await assert.rejects(mod.buildStreamingSubmissionSpreadsheetToPath(payload), /writer is unavailable/);
  assert.equal(mod.calls.downloads.length + mod.calls.writes.length, 0);
});

test('cancelling a download pauses it and never starts a workbook', async () => {
  const pending = deferred();
  const mod = stream({ download: pending.promise });
  const controller = new AbortController();
  const failure = assert.rejects(mod.buildStreamingSubmissionSpreadsheetToPath(payload, 'report', { signal: controller.signal }), { name: 'AbortError' });
  await flush();
  controller.abort();
  await failure;
  await flush();
  assert.equal(mod.calls.pauses, 1);
  assert.equal(mod.calls.writes.length, 0);
  pending.resolve({ uri: mod.calls.downloads[0].dest, status: 200 });
  await flush();
});

test('cancelled native work retains input images until the writer stops, then discards late output', async () => {
  const pending = deferred();
  const mod = stream({ write: pending.promise });
  const controller = new AbortController();
  const failure = assert.rejects(mod.buildStreamingSubmissionSpreadsheetToPath(payload, 'report', { signal: controller.signal }), { name: 'AbortError' });
  await flush();
  assert.equal(mod.calls.writes.length, 1);
  controller.abort();
  await failure;
  assert.ok(!mod.calls.deleted.some(uri => uri.endsWith('.resized.jpg')));
  pending.resolve('/native/late.xlsx');
  await flush();
  assert.ok(mod.calls.deleted.some(uri => uri.endsWith('.resized.jpg')));
  assert.ok(mod.calls.deleted.includes('file:///native/late.xlsx'));
});

test('missing or empty native output cannot navigate or share as a completed file', async () => {
  const mod = stream({ info: { exists: true, isDirectory: false, size: 0 } });
  await assert.rejects(mod.buildStreamingSubmissionSpreadsheetToPath(payload), /missing or empty/);
});

// Lightweight hook lifecycle harness: verifies orchestration, not native rendering.
function hookHarness() {
  const refs = [];
  let refIndex = 0, state = null, initialized = false, cleanup;
  const react = {
    useRef: initial => { const index = refIndex++; return refs[index] ?? (refs[index] = { current: initial }); },
    useState: () => [state, value => { state = value; }],
    useCallback: callback => callback,
    useEffect: callback => { if (!initialized) cleanup = callback(); },
  };
  const mod = load('src/hooks/useExportTask.ts', { react });
  return {
    render: onError => { refIndex = 0; const result = mod.useExportTask(onError); initialized = true; return result; },
    dispose: () => cleanup(),
  };
}

test('rapid double taps start only one job; cancellation restores actions even if native work never resolves', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const harness = hookHarness();
  const errors = [];
  const onError = error => errors.push(error);
  let started = 0;
  const operation = async () => { started++; await new Promise(() => {}); };
  const first = harness.render(onError);
  const running = first.run(operation);
  await first.run(operation);
  assert.equal(harness.render(onError).busy, true);
  t.mock.timers.tick(0);
  await flush();
  assert.equal(started, 1);
  first.cancel();
  await running;
  assert.equal(harness.render(onError).busy, false);
  assert.equal(errors.length, 0);
  harness.dispose();
});

test('generation failure releases the job lock and a subsequent export can succeed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const harness = hookHarness();
  const errors = [];
  const onError = error => errors.push(error);
  let task = harness.render(onError);
  const failed = task.run(async () => { throw new Error('Writer failed'); });
  t.mock.timers.tick(0);
  await failed;
  assert.equal(errors.length, 1);
  task = harness.render(onError);
  assert.equal(task.busy, false);
  let completed = false;
  const retry = task.run(async () => { completed = true; });
  t.mock.timers.tick(0);
  await retry;
  assert.equal(completed, true);
  harness.dispose();
});

function buttons(node) {
  if (!node) return [];
  if (Array.isArray(node)) return node.flatMap(buttons);
  return [...(node.type === 'Button' ? [node.props] : []), ...buttons(node.props?.children)];
}
function actionsHarness(pending) {
  const hook = hookHarness();
  const calls = { builds: 0, shares: [], routes: [], alerts: [], notices: [] };
  let blur;
  const mod = load('src/components/SubmissionSpreadsheetActions.tsx', {
    react: { useCallback: callback => callback, useState: () => [null, () => {}] },
    'react-native': {
      Platform: { OS: 'ios' }, View: 'View', Text: 'Text', ActivityIndicator: 'ActivityIndicator',
      Alert: { alert: (...args) => calls.alerts.push(args) },
    },
    'expo-router': { router: { push: route => calls.routes.push(route) }, useFocusEffect: callback => { blur = callback(); } },
    './Button': { default: 'Button' },
    '../hooks/useExportTask': { useExportTask: onError => hook.render(onError) },
    '../lib/buildReportSpreadsheet.native': { buildReportSpreadsheet: async () => { calls.builds++; return pending.promise; } },
    '../lib/shareFile.native': { shareFileNative: async (...args) => calls.shares.push(args) },
  });
  const props = { reportId: 'report-id', teamId: 'team-id', payload, fileNamePrefix: 'report', ready: true, onNotice: (...args) => calls.notices.push(args) };
  return { calls, render: () => buttons(mod.default(props)), blur: () => blur(), dispose: hook.dispose };
}

for (const cancel of ['cancel', 'blur', 'unmount']) {
  test(`${cancel}: pending chat generation never navigates or shares after leaving/cancelling`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = deferred();
    const harness = actionsHarness(pending);
    harness.render()[1].onPress();
    t.mock.timers.tick(0);
    await flush();
    assert.equal(harness.calls.builds, 1);
    assert.ok(harness.render().slice(0, 2).every(button => button.disabled));
    if (cancel === 'cancel') harness.render().find(button => button.title === 'Cancel Spreadsheet Export').onPress();
    else if (cancel === 'blur') harness.blur();
    else harness.dispose();
    await flush();
    if (cancel !== 'unmount') assert.ok(harness.render().slice(0, 2).every(button => !button.disabled));
    pending.resolve('file:///late.xlsx');
    await flush();
    assert.equal(harness.calls.routes.length, 0);
    assert.equal(harness.calls.shares.length, 0);
    assert.equal(harness.calls.alerts.length, 0);
    harness.dispose();
  });
}

test('spreadsheet action failure shows one error and restores both buttons without navigating', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = deferred();
  const harness = actionsHarness(pending);
  harness.render()[0].onPress();
  t.mock.timers.tick(0);
  await flush();
  pending.reject(new Error('Writer failed'));
  await flush();
  assert.equal(harness.calls.alerts.length, 1);
  assert.equal(harness.calls.alerts[0][0], 'Spreadsheet export failed');
  assert.ok(harness.render().slice(0, 2).every(button => !button.disabled));
  assert.equal(harness.calls.routes.length + harness.calls.shares.length, 0);
  harness.dispose();
});

for (const destination of ['share', 'chat']) {
  test(`${destination}: the requested action runs only once after successful workbook generation`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = deferred();
    const harness = actionsHarness(pending);
    const controls = harness.render();
    controls[destination === 'share' ? 0 : 1].onPress();
    controls[destination === 'share' ? 1 : 0].onPress();
    t.mock.timers.tick(0);
    await flush();
    assert.equal(harness.calls.builds, 1);
    assert.equal(harness.calls.routes.length + harness.calls.shares.length, 0);
    pending.resolve('file:///report.xlsx');
    await flush();
    assert.equal(harness.calls.routes.length, destination === 'chat' ? 1 : 0);
    assert.equal(harness.calls.shares.length, destination === 'share' ? 1 : 0);
    if (destination === 'chat') {
      assert.equal(harness.calls.routes[0].pathname, '/chat/send-attachment');
      assert.equal(harness.calls.routes[0].params.localPath, 'file:///report.xlsx');
      assert.equal(harness.calls.routes[0].params.submissionId, 'report-id');
    }
    assert.ok(harness.render().slice(0, 2).every(button => !button.disabled));
    harness.dispose();
  });
}
