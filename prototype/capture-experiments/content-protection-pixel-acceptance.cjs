/*
 * WARNING: Default (no flag) opens synthetic fixture/overlay windows on the
 * live desktop and reads real pixels with DXGI and GDI in memory; it may cover
 * content, but sends no OS input and emits only a summary (no raw frames).
 * `--self-check` is offline: synthetic in-memory data only, with no Electron
 * window, desktop capture, helper process or file output.
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const fixtureWidth = 320;
const fixtureHeight = 240;
const overlayWidth = 160;
const overlayHeight = 120;
const timeoutMs = 5000;
const fixtureUserDataPrefix = 'screen-scopes-content-protection-';
const palette = {
  A: [[220, 30, 35], [20, 190, 60], [30, 70, 220], [235, 205, 25]],
  B: [[25, 185, 205], [210, 35, 175], [235, 115, 20], [100, 215, 45]],
};

function isIsolatedFixtureUserDataPath(userData) {
  if (!userData) return false;
  const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(userData));
  return relative.startsWith(fixtureUserDataPrefix) && !relative.includes(path.sep);
}

if (process.argv.includes('--self-check')) runSelfCheck();
else if (process.versions.electron) runElectronFixture();
else launchElectronFixture();

function launchElectronFixture() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), fixtureUserDataPrefix));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    env: { ...env, SCREENSCOPES_FIXTURE_USERDATA: userData },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; process.stdout.write(chunk); });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill(), 30000);
  child.on('error', error => { clearTimeout(timer); console.error(error); process.exitCode = 1; });
  child.on('close', code => {
    clearTimeout(timer);
    const safeToCleanup = isIsolatedFixtureUserDataPath(userData);
    if (safeToCleanup) {
      try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* isolated userData cleanup is best effort */ }
    } else {
      console.error('Refusing to remove userData outside the isolated fixture temp directory');
    }
    const report = [...stdout.matchAll(/CONTENT_PROTECTION_PIXEL_ACCEPTANCE (\{.*\})/g)].at(-1)?.[1];
    let result = null;
    try { result = JSON.parse(report); } catch { /* child output is diagnostic only */ }
    process.exitCode = safeToCleanup && code === 0 && result?.status === 'passed' ? 0 : 1;
    if (!result && stderr) process.stderr.write(stderr);
  });
}

async function runElectronFixture() {
  const { app, BrowserWindow } = require('electron');
  const userData = process.env.SCREENSCOPES_FIXTURE_USERDATA;
  if (userData) app.setPath('userData', userData);
  await app.whenReady();
  const children = [];
  const started = Date.now();
  const report = {
    status: 'blocked',
    test: 'content-protection-pixel-acceptance',
    timestamp: new Date().toISOString(),
    route: { dxgi: 'native resident desktop duplication worker', gdi: 'project capture-worker.ps1 BitBlt helper' },
    fixture: { width: fixtureWidth, height: fixtureHeight, overlayWidth, overlayHeight, syntheticOnly: true },
    setter: { api: 'BrowserWindow.setContentProtection', owner: 'Electron main process', calls: [] },
    backends: {},
    pixelsPersisted: false,
    comparisonScope: 'only synthetic fixture window pixels are compared; the native capture APIs acquire desktop pixels in memory before this region is consumed',
    acceptancePassed: false,
  };
  let base = null;
  let overlay = null;
  let clients = [];
  let finished = false;

  const finish = async (status, error = null) => {
    if (finished) return;
    finished = true;
    report.status = status;
    report.acceptancePassed = status === 'passed';
    report.elapsedMs = Date.now() - started;
    report.error = error ? String(error.message || error) : null;
    for (const client of clients) await client.close().catch(() => {});
    for (const child of children) if (child.exitCode == null) child.kill();
    if (overlay && !overlay.isDestroyed()) overlay.destroy();
    if (base && !base.isDestroyed()) base.destroy();
    process.stdout.write(`CONTENT_PROTECTION_PIXEL_ACCEPTANCE ${JSON.stringify(report)}\n`);
    app.exit(report.acceptancePassed ? 0 : 1);
  };

  try {
    if (!isIsolatedFixtureUserDataPath(userData)) throw new Error('isolated temp userData path missing');
    const screen = require('electron').screen;
    const display = screen.getPrimaryDisplay();
    const work = display.workArea;
    const x = Math.round(work.x + (work.width - fixtureWidth) / 2);
    const y = Math.round(work.y + (work.height - fixtureHeight) / 2);
    const fixtureHtml = (phase) => `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden}body{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr}i{display:block}</style><i style="background:rgb(${palette[phase][0].join(',')})"></i><i style="background:rgb(${palette[phase][1].join(',')})"></i><i style="background:rgb(${palette[phase][2].join(',')})"></i><i style="background:rgb(${palette[phase][3].join(',')})"></i>`;
    const fixtureUrl = phase => `data:text/html;charset=utf-8,${encodeURIComponent(fixtureHtml(phase))}`;
    const pattern = '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;background:#f000c8}</style>';

    base = new BrowserWindow({ x, y, width: fixtureWidth, height: fixtureHeight, frame: false, resizable: false, show: false, alwaysOnTop: true, backgroundColor: '#000000', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    overlay = new BrowserWindow({ x: x + fixtureWidth + 20, y, width: overlayWidth, height: overlayHeight, frame: false, resizable: false, show: false, alwaysOnTop: true, backgroundColor: '#f000c8', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await Promise.all([base.loadURL(fixtureUrl('A')), overlay.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(pattern)}`)]);
    base.showInactive();
    overlay.showInactive();
    await settle();
    const dipBounds = base.getBounds();
    const physical = screen.dipToScreenRect(base, dipBounds);
    const region = { x: physical.x, y: physical.y, width: physical.width, height: physical.height };
    const expectedBytes = expectedCaptureBytes(region);
    report.fixture.dipBounds = dipBounds;
    report.fixture.region = region;
    report.fixture.expectedBytes = expectedBytes;
    report.fixture.coordinateSpace = 'physical-desktop-pixels';
    const overlayHandle = overlay.getNativeWindowHandle().readBigUInt64LE().toString();
    const byBackend = Object.fromEntries(['dxgi', 'gdi'].map(backend => [backend, { status: 'blocked', cases: [], diagnostics: null }]));
    for (const backend of ['dxgi', 'gdi']) {
      try {
        const client = await startCaptureClient(backend, children, region);
        clients.push(client);
        byBackend[backend].diagnostics = client.diagnostics;
      } catch (error) {
        if (error.captureClient) {
          clients.push(error.captureClient);
          byBackend[backend].diagnostics = error.captureClient.diagnostics;
        }
        byBackend[backend].error = error.message;
      }
    }

    const setProtection = async enabled => {
      if (typeof overlay.setContentProtection !== 'function') throw new Error('BrowserWindow.setContentProtection unavailable');
      overlay.setContentProtection(enabled);
      report.setter.calls.push({ enabled, calledBy: 'Electron main process', atMs: Date.now() - started });
      await settle();
    };
    const moveOverlay = async inside => {
      overlay.setPosition(inside ? x : x + fixtureWidth + 20, y);
      await settle();
    };
    const capture = async (client, label) => {
      const before = Date.now();
      let frame = await client.capture();
      let staleRetries = 0;
      while (client.backend === 'dxgi' && frame.fresh !== true && staleRetries < 8) {
        staleRetries += 1;
        await new Promise(resolve => setTimeout(resolve, 35));
        frame = await client.capture();
      }
      const elapsedMs = Date.now() - before;
      const result = byBackend[client.backend];
      if (client.backend === 'dxgi' && frame.fresh !== true) throw new Error(`DXGI ${label}: fresh=false after ${staleRetries} bounded retries`);
      if (frame.bytes.length !== expectedBytes) throw new Error(`${client.backend} ${label}: unexpected byte length=${frame.bytes.length}; expected=${expectedBytes}`);
      const black = blackPixelCount(frame.bytes);
      if (black === frame.bytes.length / 4) throw new Error(`${client.backend} ${label}: all-black capture is not accepted`);
      result.cases.push({ label, comparedPixels: region.width * region.height, allBlackPixels: black, elapsedMs, fresh: frame.fresh ?? null, staleRetries });
      return frame;
    };

    for (const client of clients) {
      const result = byBackend[client.backend];
      try {
        await base.loadURL(fixtureUrl('A'));
        await settle();
        await setProtection(false);
        await moveOverlay(false);
        const baselineA = await capture(client, 'background-A-overlay-out');
        result.cases.at(-1).syntheticSignal = assertPaletteFrame(client.backend, 'background-A', baselineA.bytes, palette.A, region.width, region.height);
        await setProtection(true);
        await moveOverlay(true);
        const protectedA = await capture(client, 'protected-overlay-in-A');
        result.cases.at(-1).referenceDiff = assertSameFrame(client.backend, 'protected-overlay-in-A', protectedA.bytes, baselineA.bytes);

        // Change only the synthetic base while the protected Scope-style window remains above it.
        await base.loadURL(fixtureUrl('B'));
        await settle();
        const protectedB = await capture(client, 'protected-overlay-in-B-dynamic');
        if (client.backend === 'gdi') {
          try { report.setter.affinityReadback = await client.queryAffinity(overlayHandle, true); }
          catch (error) { report.setter.affinityReadback = { status: 'unavailable', error: error.message }; }
        }
        await moveOverlay(false);
        const baselineB = await capture(client, 'background-B-overlay-out');
        result.cases.at(-1).syntheticSignal = assertPaletteFrame(client.backend, 'background-B', baselineB.bytes, palette.B, region.width, region.height);
        result.cases.find(item => item.label === 'protected-overlay-in-B-dynamic').referenceDiff = assertSameFrame(client.backend, 'protected-overlay-in-B-dynamic', protectedB.bytes, baselineB.bytes);

        await moveOverlay(true);
        await setProtection(false);
        const unprotected = await capture(client, 'unprotected-overlay-visible');
        const difference = compareFrames(unprotected.bytes, baselineB.bytes);
        const scaleX = region.width / fixtureWidth;
        const scaleY = region.height / fixtureHeight;
        const centerRgb = pixelRgb(unprotected.bytes, region.width, Math.floor(overlayWidth * scaleX / 2), Math.floor(overlayHeight * scaleY / 2));
        if (difference.mismatchPixels === 0) throw new Error(`${client.backend}: unprotected overlay negative control did not affect capture`);
        if (!(centerRgb[0] > 200 && centerRgb[1] < 20 && centerRgb[2] > 180)) throw new Error(`${client.backend}: synthetic magenta overlay pixel missing at center (${centerRgb})`);
        result.cases.at(-1).negativeControlDifference = difference;
        result.cases.at(-1).overlayCenterRgb = centerRgb;

        await moveOverlay(false);
        const movedOut = await capture(client, 'overlay-moved-out');
        result.cases.at(-1).referenceDiff = assertSameFrame(client.backend, 'overlay-moved-out', movedOut.bytes, baselineB.bytes);
        result.status = 'passed';
      } catch (error) {
        result.status = 'failed';
        result.error = error.message;
      }
    }

    report.backends = byBackend;
    report.captureTimingSamples = Object.fromEntries(Object.entries(byBackend).map(([name, value]) => [name, value.cases.map(({ label, elapsedMs }) => ({ state: label, elapsedMs }))]));
    report.performanceInterpretation = 'single capture timing per observed state; not a paired cost comparison and does not establish zero overhead';
    report.syntheticPixelPalette = palette;
    report.fixture.scaleFactor = display.scaleFactor;
    const statuses = Object.values(byBackend).map(value => value.status);
    const allPassed = statuses.length === 2 && statuses.every(status => status === 'passed');
    const anyFailed = statuses.includes('failed');
    await finish(allPassed ? 'passed' : anyFailed ? 'failed' : 'blocked', allPassed ? null : new Error('one or more capture backends did not pass real pixel acceptance'));
  } catch (error) {
    report.backends = report.backends || {};
    await finish('blocked', error);
  }
}

function settle() { return new Promise(resolve => setTimeout(resolve, 180)); }
function compareFrames(left, right) {
  if (left.length !== right.length || left.length % 4 !== 0) throw new Error('frame dimensions do not match');
  let mismatchPixels = 0;
  let maxChannelDiff = 0;
  let sumAbsDiff = 0;
  for (let offset = 0; offset < left.length; offset += 4) {
    let pixelMismatch = false;
    for (let c = 0; c < 4; c += 1) {
      const delta = Math.abs(left[offset + c] - right[offset + c]);
      if (delta !== 0) pixelMismatch = true;
      maxChannelDiff = Math.max(maxChannelDiff, delta);
      sumAbsDiff += delta;
    }
    if (pixelMismatch) mismatchPixels++;
  }
  return { comparedPixels: left.length / 4, mismatchPixels, maxChannelDiff, meanAbsDiff: sumAbsDiff / left.length };
}

function assertSameFrame(backend, label, actual, expected) {
  const stats = compareFrames(actual, expected);
  if (stats.mismatchPixels !== 0) throw new Error(`${backend} ${label}: captured pixels differ from the unobstructed synthetic reference (${stats.mismatchPixels})`);
  return stats;
}

function assertPaletteFrame(backend, label, bytes, colors, width, height) {
  const points = [
    [Math.floor(width / 4), Math.floor(height / 4)],
    [Math.floor(width * 3 / 4), Math.floor(height / 4)],
    [Math.floor(width / 4), Math.floor(height * 3 / 4)],
    [Math.floor(width * 3 / 4), Math.floor(height * 3 / 4)],
  ];
  const actual = points.map(([x, y]) => pixelRgb(bytes, width, x, y));
  for (let i = 0; i < points.length; i += 1) {
    if (actual[i].some((channel, index) => channel !== colors[i][index])) {
      throw new Error(`${backend} ${label}: synthetic color probe ${i} mismatch; expected ${colors[i]}, got ${actual[i]}`);
    }
  }
  return { sampleCount: actual.length, exactRgbSamples: actual };
}

function pixelRgb(bytes, width, x, y) {
  const offset = (y * width + x) * 4;
  return [bytes[offset + 2], bytes[offset + 1], bytes[offset]];
}

function blackPixelCount(bytes) {
  let count = 0;
  for (let i = 0; i < bytes.length; i += 4) if (bytes[i] < 3 && bytes[i + 1] < 3 && bytes[i + 2] < 3) count++;
  return count;
}

function expectedCaptureBytes(region) {
  if (!region || !Number.isSafeInteger(region.width) || region.width < 1
    || !Number.isSafeInteger(region.height) || region.height < 1) {
    throw new Error('capture region must have positive safe integer dimensions');
  }
  const expected = region.width * region.height * 4;
  if (!Number.isSafeInteger(expected)) throw new Error('capture region byte count exceeds safe integer range');
  return expected;
}

function validateBinaryHeader(backend, header, expectedBytes) {
  if (!header || header.kind !== 'binary') throw new Error(`${backend} response is not a binary header`);
  if (!Number.isSafeInteger(header.byteLength) || header.byteLength < 0) {
    throw new Error(`${backend} binary header has invalid byteLength=${header.byteLength}`);
  }
  if (header.byteLength !== expectedBytes) {
    throw new Error(`${backend} binary header byteLength=${header.byteLength}; expected=${expectedBytes}`);
  }
}

function resolveDxgiWorker() {
  const bundled = path.resolve(root, 'runtime', 'native-dxgi-worker.exe');
  const cached = path.resolve(root, '.cache', 'dxgi-worker', 'native-dxgi-worker.exe');
  const selected = fs.existsSync(bundled) ? bundled : cached;
  const source = path.resolve(root, 'prototype', 'capture-experiments', 'native-dxgi-worker.cpp');
  const build = path.resolve(root, 'prototype', 'capture-experiments', 'build-resident-worker.ps1');
  if (!fs.existsSync(selected)) throw new Error(`DXGI worker not found: ${selected}`);
  const workerMtime = fs.statSync(selected).mtimeMs;
  const stale = selected !== bundled && [source, build].some(file => fs.existsSync(file) && fs.statSync(file).mtimeMs > workerMtime);
  return {
    path: selected,
    source,
    build,
    bundled: selected === bundled,
    stale,
    workerMtime,
    sourceMtime: fs.existsSync(source) ? fs.statSync(source).mtimeMs : null,
    buildMtime: fs.existsSync(build) ? fs.statSync(build).mtimeMs : null,
  };
}

async function startCaptureClient(backend, children, region) {
  const expectedBytes = expectedCaptureBytes(region);
  const worker = backend === 'dxgi' ? resolveDxgiWorker() : null;
  const script = path.join(root, 'prototype', 'capture-worker.ps1');
  const diagnostics = {
    backend,
    requestedRegion: { ...region },
    expectedBytes,
    command: backend === 'dxgi' ? worker.path : 'powershell.exe',
    script: backend === 'gdi' ? script : null,
    worker: worker ? { ...worker } : null,
    requests: [],
    stderr: '',
    exit: null,
    spawnError: null,
  };
  const args = backend === 'dxgi'
    ? [worker.path]
    : ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script].join('\0')];
  const child = backend === 'dxgi'
    ? spawn(args[0], [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    : spawn(args[0], args[1].split('\0'), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  children.push(child);
  child.stderr.setEncoding('utf8');
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; diagnostics.stderr = stderr; });
  child.on('error', error => { diagnostics.spawnError = error.message; });
  child.on('close', (code, signal) => { diagnostics.exit = { code, signal }; diagnostics.stderr = stderr; });
  const reader = new ByteReader(child.stdout);
  let id = 0;
  const request = async payload => {
    const requestId = ++id;
    const requestRecord = { id: requestId, payload: { ...payload }, rawHeader: null, header: null, receivedBytes: null };
    diagnostics.requests.push(requestRecord);
    try {
      child.stdin.write(`${JSON.stringify({ id: requestId, ...payload })}\n`);
      const rawHeader = (await reader.untilNewline(timeoutMs)).toString('utf8');
      requestRecord.rawHeader = rawHeader;
      const header = JSON.parse(rawHeader);
      requestRecord.header = header;
      if (header.id !== requestId) throw new Error(`${backend} unexpected response id`);
      if (header.error) throw new Error(`${backend} helper error: ${header.error}; stderr=${stderr.slice(-400)}`);
      if (header.kind === 'binary') {
        validateBinaryHeader(backend, header, expectedBytes);
        const bytes = await reader.exact(header.byteLength, timeoutMs);
        requestRecord.receivedBytes = bytes.length;
        return { ...header, bytes };
      }
      return header;
    } catch (error) {
      requestRecord.error = error.message;
      error.captureClient = client;
      throw error;
    }
  };
  const client = {
    backend,
    diagnostics,
    capture: async () => {
      const frame = await request(backend === 'dxgi' ? { op: 'capture' } : { op: 'capture', ...region });
      if (frame.kind !== 'binary') throw new Error(`${backend} did not return pixels`);
      if (backend === 'dxgi' && typeof frame.fresh !== 'boolean') throw new Error('DXGI capture omitted fresh flag');
      return frame;
    },
    queryAffinity: (handle, excludeFromCapture) => request({ op: 'display-affinity', handle, excludeFromCapture }),
    close: async () => {
      if (child.exitCode != null) return;
      child.stdin.end();
      await Promise.race([
        new Promise(resolve => child.once('close', resolve)),
        new Promise(resolve => setTimeout(() => { child.kill(); resolve(); }, 1500)),
      ]);
      diagnostics.stderr = stderr;
    },
  };
  if (backend === 'dxgi') {
    const init = await request({ op: 'init', ...region });
    if (init.status !== 'ready' || init.backend !== 'dxgi') throw new Error(`DXGI worker did not initialize: ${JSON.stringify(init)}`);
  }
  return client;
}

function runSelfCheck() {
  const dpiRegion = { x: -320, y: 48, width: 408, height: 305 };
  const dpiExpectedBytes = expectedCaptureBytes(dpiRegion);
  if (dpiExpectedBytes !== 408 * 305 * 4) throw new Error('physical 125% region byte count self-check failed');
  assert.throws(() => validateBinaryHeader('dxgi', { kind: 'binary', byteLength: 65478 }, dpiExpectedBytes), /expected=497760/);
  assert.throws(() => validateBinaryHeader('gdi', { kind: 'binary', byteLength: 0 }, dpiExpectedBytes), /expected=497760/);
  const baseline = Buffer.alloc(4 * 2 * 2, 40);
  const same = Buffer.from(baseline);
  const overlay = Buffer.from(baseline);
  overlay[0] = 200;
  const equalDiff = compareFrames(baseline, same);
  const negativeDiff = compareFrames(baseline, overlay);
  const paletteCheck = assertPaletteFrame('self-check', 'palette', Buffer.from([35, 30, 220, 255, 60, 190, 20, 255, 220, 70, 30, 255, 25, 205, 235, 255]), [[220, 30, 35], [20, 190, 60], [30, 70, 220], [235, 205, 25]], 2, 2);
  if (equalDiff.mismatchPixels !== 0 || negativeDiff.mismatchPixels !== 1 || blackPixelCount(Buffer.alloc(16)) !== 4 || paletteCheck.sampleCount !== 4) throw new Error('pixel comparison self-check failed');
  console.log(JSON.stringify({ status: 'ok', selfCheck: true, exactReferenceCompare: true, mismatchPixelCount: negativeDiff.mismatchPixels, pixelsPersisted: false }));
}

class ByteReader {
  constructor(stream) { this.stream = stream; this.buffer = Buffer.alloc(0); this.waiters = []; this.ended = false; stream.on('data', chunk => { this.buffer = Buffer.concat([this.buffer, chunk]); this.flush(); }); stream.on('end', () => { this.ended = true; this.flush(); }); }
  flush() { for (const waiter of this.waiters.splice(0)) waiter(); }
  async take(length, delimiter, timeoutMs) {
    if (!delimiter && length === 0) return Buffer.alloc(0);
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const delimiterIndex = delimiter ? this.buffer.indexOf(delimiter) : -1;
      const size = delimiter ? delimiterIndex + 1 : this.buffer.length >= length ? length : 0;
      if (size > 0) { const out = this.buffer.subarray(0, size); this.buffer = this.buffer.subarray(size); return out; }
      if (this.ended) throw new Error('capture helper stdout ended before the expected response');
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('capture helper response timed out');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('capture helper response timed out')), remaining);
        this.waiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
  }
  untilNewline(timeoutMs) { return this.take(0, 10, timeoutMs); }
  exact(length, timeoutMs) { return this.take(length, 0, timeoutMs); }
}
