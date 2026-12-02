'use strict';

// Isolated differential probe. It never writes captured pixels; only aggregate
// geometry, histogram, sample, and channel-difference metadata is persisted.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { analyze } = require('../analyze.js');
const { intersectSegments } = require('./capture-geometry.cjs');

if (!process.versions.electron) {
  const electron = require('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [__filename, ...process.argv.slice(2)], {
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  child.on('error', error => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on('exit', code => {
    process.exitCode = code ?? 1;
  });
} else {
  runElectron().catch(error => {
    console.error(`[fixture-diff] ${error.stack || error.message}`);
    try { require('electron').app.exit(1); } catch { process.exitCode = 1; }
  });
}

const FIXTURE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body,canvas { margin: 0; width: 100%; height: 100%; overflow: hidden; }
body { background: #05070a; }
canvas { display: block; image-rendering: pixelated; }
</style></head><body><canvas id="fixture"></canvas><script>
(() => {
  const canvas = document.getElementById('fixture');
  const context = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' });
  function draw() {
    const scale = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(window.innerWidth * scale));
    const height = Math.max(1, Math.round(window.innerHeight * scale));
    canvas.width = width;
    canvas.height = height;
    const image = context.createImageData(width, height);
    const data = image.data;
    const half = Math.max(1, Math.floor(width / 2));
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        let r = (x * 251 + y * 17 + 23) % 256;
        let g = (x * 13 + y * 241 + 47) % 256;
        let b = (x * 67 + y * 29 + 71) % 256;
        if (x < half && y < Math.floor(height * 0.42)) {
          const shade = (x * 3 + y * 5) % 34;
          r = shade; g = (shade + 3) % 37; b = (shade + 7) % 41;
        }
        if (x % 17 === 0 || y % 19 === 0) {
          r = 239; g = 243; b = 247;
        }
        const patchW = Math.max(8, Math.floor(width * 0.08));
        const patchH = Math.max(8, Math.floor(height * 0.11));
        const patchY = Math.floor(height * 0.68);
        if (y >= patchY && y < patchY + patchH) {
          if (x >= Math.floor(width * 0.06) && x < Math.floor(width * 0.06) + patchW) { r = 255; g = 0; b = 0; }
          if (x >= Math.floor(width * 0.18) && x < Math.floor(width * 0.18) + patchW) { r = 0; g = 255; b = 0; }
          if (x >= Math.floor(width * 0.30) && x < Math.floor(width * 0.30) + patchW) { r = 0; g = 0; b = 255; }
          if (x >= Math.floor(width * 0.42) && x < Math.floor(width * 0.42) + patchW) { r = 17; g = 91; b = 203; }
        }
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    document.body.dataset.ready = 'true';
  }
  window.addEventListener('resize', draw, { passive: true });
  draw();
})();
</script></body></html>`;

class NativeHelper {
  constructor() {
    this.child = null;
    this.buffer = Buffer.alloc(0);
    this.binary = null;
    this.nextId = 0;
    this.pending = new Map();
  }

  start() {
    this.child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(__dirname, '..', 'capture-worker.ps1'),
    ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child.stdout.on('data', chunk => this.consume(chunk));
    this.child.stderr.on('data', chunk => process.stderr.write(`[fixture-helper] ${chunk}`));
    this.child.on('error', error => this.failAll(error));
    this.child.on('exit', () => this.failAll(new Error('capture helper exited')));
  }

  failAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timeout);
      entry.reject(error);
    }
    this.pending.clear();
  }

  consume(chunk) {
    this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk)]);
    while (true) {
      if (this.binary) {
        if (!this.buffer.length) return;
        const amount = Math.min(this.binary.remaining, this.buffer.length);
        this.binary.chunks.push(this.buffer.subarray(0, amount));
        this.buffer = this.buffer.subarray(amount);
        this.binary.remaining -= amount;
        if (this.binary.remaining) return;
        const result = {
          ...this.binary.header,
          width: this.binary.width,
          height: this.binary.height,
          bytes: Buffer.concat(this.binary.chunks),
        };
        this.binary = null;
        this.resolve(result);
        continue;
      }
      const newline = this.buffer.indexOf(10);
      if (newline < 0) return;
      const line = this.buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '');
      this.buffer = this.buffer.subarray(newline + 1);
      if (!line) continue;
      let result;
      try { result = JSON.parse(line); } catch (error) { this.failAll(error); return; }
      if (result.kind === 'binary') {
        const entry = this.pending.get(result.id);
        if (!entry || result.byteLength !== entry.expectedBytes) {
          this.failAll(new Error('binary capture length mismatch'));
          return;
        }
        this.binary = {
          header: result,
          width: entry.width,
          height: entry.height,
          remaining: result.byteLength,
          chunks: [],
        };
        if (!result.byteLength) {
          const header = this.binary.header;
          const width = this.binary.width;
          const height = this.binary.height;
          this.binary = null;
          this.resolve({ ...header, width, height, bytes: Buffer.alloc(0) });
        }
      } else {
        this.resolve(result);
      }
    }
  }

  resolve(result) {
    const entry = this.pending.get(result.id);
    if (!entry) return;
    this.pending.delete(result.id);
    clearTimeout(entry.timeout);
    if (result.error) entry.reject(new Error(result.error));
    else entry.resolve(result);
  }

  request(op, value = {}) {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin?.writable) { reject(new Error('capture helper unavailable')); return; }
      const id = ++this.nextId;
      const expectedBytes = op === 'capture' ? Number(value.width) * Number(value.height) * 4 : null;
      if (op === 'capture' && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0)) {
        reject(new Error('invalid capture dimensions'));
        return;
      }
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`capture helper timeout for ${op}`));
      }, 30000);
      this.pending.set(id, {
        resolve,
        reject,
        timeout,
        expectedBytes,
        width: op === 'capture' ? Number(value.width) : null,
        height: op === 'capture' ? Number(value.height) : null,
      });
      this.child.stdin.write(JSON.stringify({ id, op, ...value }) + '\n', error => {
        if (!error) return;
        this.pending.delete(id);
        clearTimeout(timeout);
        reject(error);
      });
    });
  }

  stop() {
    this.failAll(new Error('capture helper stopped'));
    try { this.child?.kill(); } catch { /* best effort */ }
  }
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function contains(monitor, x, y) {
  return x >= monitor.x && x < monitor.x + monitor.width && y >= monitor.y && y < monitor.y + monitor.height;
}

function monitorForPhysicalPoint(monitors, x, y) {
  return monitors.find(monitor => contains(monitor, x, y)) || null;
}

function displayMappings(displays, monitors, electronScreen) {
  return displays.map(display => {
    const center = electronScreen.dipToScreenPoint({
      x: Math.round(display.bounds.x + display.bounds.width / 2),
      y: Math.round(display.bounds.y + display.bounds.height / 2),
    });
    const monitor = monitorForPhysicalPoint(monitors, center.x, center.y);
    if (!monitor) throw new Error(`no physical monitor for Electron display ${display.id}`);
    return {
      id: String(display.id),
      dipBounds: display.bounds,
      scaleFactor: display.scaleFactor,
      physicalCenter: center,
      monitor,
    };
  });
}

async function captureElectronRegion(desktopCapturer, displays, mappings, rect, maxWidth, maxHeight) {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: maxWidth, height: maxHeight },
    fetchWindowIcons: false,
  });
  const sourceById = new Map(sources.map(source => [String(source.display_id), source]));
  const bytes = Buffer.alloc(rect.width * rect.height * 4);
  const segments = [];
  for (const display of displays) {
    const mapping = mappings.find(item => item.id === String(display.id));
    if (!mapping) throw new Error(`missing display mapping for ${display.id}`);
    const monitor = mapping.monitor;
    const [segment] = intersectSegments(rect, [monitor]);
    if (!segment) continue;
    const left = segment.x + rect.x;
    const top = segment.y + rect.y;
    const right = left + segment.width;
    const bottom = top + segment.height;
    const source = sourceById.get(String(display.id));
    if (!source) throw new Error(`Electron source missing for display ${display.id}`);
    const size = source.thumbnail.getSize();
    if (size.width !== monitor.width || size.height !== monitor.height) {
      throw new Error(`Electron source ${display.id} is ${size.width}x${size.height}, expected ${monitor.width}x${monitor.height}`);
    }
    const tile = source.thumbnail.toBitmap();
    const width = right - left;
    const height = bottom - top;
    for (let row = 0; row < height; row += 1) {
      const sourceStart = ((top - monitor.y + row) * monitor.width + left - monitor.x) * 4;
      const destinationStart = ((top - rect.y + row) * rect.width + left - rect.x) * 4;
      tile.copy(bytes, destinationStart, sourceStart, sourceStart + width * 4);
    }
    segments.push({ ...segment, width, height });
  }
  if (!segments.length) throw new Error('Electron region has no valid monitor pixels');
  return { width: rect.width, height: rect.height, bytes, segments };
}

function fullMonitorSegments(rect, monitors) {
  return intersectSegments(rect, monitors);
}

function findGap(monitors) {
  for (const a of monitors) {
    for (const b of monitors) {
      const width = b.x - (a.x + a.width);
      const top = Math.max(a.y, b.y);
      const bottom = Math.min(a.y + a.height, b.y + b.height);
      if (width > 0 && width < 100 && bottom - top >= 32) {
        return {
          rect: { x: a.x + a.width - 5, y: top, width: width + 10, height: 32 },
          gapWidth: width,
          between: [a.device, b.device],
        };
      }
    }
  }
  return null;
}

function rowsForSegments(width, height, segments) {
  const rows = Array.from({ length: height }, () => []);
  for (const segment of segments) {
    for (let y = segment.y; y < segment.y + segment.height; y += 1) {
      rows[y].push([segment.x, segment.x + segment.width]);
    }
  }
  return rows;
}

function analyzedCapture(capture, segments) {
  const result = analyze({
    width: capture.width,
    height: capture.height,
    bytes: capture.bytes,
    segments,
    sampleWidth: 320,
    includeRgba: false,
  });
  const alpha = Array(256).fill(0);
  const rows = rowsForSegments(capture.width, capture.height, segments);
  for (let y = 0; y < capture.height; y += 1) {
    for (const [start, end] of rows[y]) {
      for (let x = start; x < end; x += 1) alpha[capture.bytes[(y * capture.width + x) * 4 + 3]] += 1;
    }
  }
  return {
    pixels: result.count,
    channels: {
      R: Array.from(result.hist.R),
      G: Array.from(result.hist.G),
      B: Array.from(result.hist.B),
      LUMA: Array.from(result.hist.LUMA),
      RGB: Array.from(result.hist.RGB),
      A: alpha,
    },
    sample: result.sample,
    sampleWidth: result.sw,
    sampleHeight: result.sh,
  };
}

function compareHistograms(left, right) {
  const result = {};
  let differentBins = 0;
  let maxBinDelta = 0;
  let sumAbsDelta = 0;
  for (const channel of ['R', 'G', 'B', 'LUMA', 'RGB', 'A']) {
    let channelDifferent = 0;
    for (let i = 0; i < 256; i += 1) {
      const delta = Math.abs(left.channels[channel][i] - right.channels[channel][i]);
      if (delta) channelDifferent += 1;
      differentBins += delta ? 1 : 0;
      maxBinDelta = Math.max(maxBinDelta, delta);
      sumAbsDelta += delta;
    }
    result[channel] = { differentBins: channelDifferent };
  }
  return { differentBins, maxBinDelta, sumAbsDelta, channels: result };
}

function compareSamples(left, right) {
  let mismatchPixels = 0;
  let channelMismatches = 0;
  let maxAbs = 0;
  let sumAbs = 0;
  for (let i = 0; i < left.values.length; i += 4) {
    let pixelDifferent = false;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(left.values[i + channel] - right.values[i + channel]);
      if (delta) { channelMismatches += 1; pixelDifferent = true; }
      maxAbs = Math.max(maxAbs, delta);
      sumAbs += delta;
    }
    if (pixelDifferent) mismatchPixels += 1;
  }
  return { width: left.width, height: left.height, samplePixels: left.values.length / 4, mismatchPixels, channelMismatches, maxAbs, sumAbs };
}

function compareRegion(left, right, segments) {
  if (left.width !== right.width || left.height !== right.height) throw new Error('capture dimensions differ');
  const width = left.width;
  const height = left.height;
  const rows = rowsForSegments(width, height, segments);
  const channels = { R: 0, G: 0, B: 0, A: 0 };
  let comparedPixels = 0;
  let mismatchPixels = 0;
  let maxAbs = 0;
  let sumAbs = 0;
  for (let y = 0; y < height; y += 1) {
    for (const [start, end] of rows[y]) {
      for (let x = start; x < end; x += 1) {
        const i = (y * width + x) * 4;
        let pixelDifferent = false;
        const names = ['B', 'G', 'R', 'A'];
        for (let channel = 0; channel < 4; channel += 1) {
          const delta = Math.abs(left.bytes[i + channel] - right.bytes[i + channel]);
          if (delta) { channels[names[channel]] += 1; pixelDifferent = true; }
          maxAbs = Math.max(maxAbs, delta);
          sumAbs += delta;
        }
        if (pixelDifferent) mismatchPixels += 1;
        comparedPixels += 1;
      }
    }
  }
  const leftAnalysis = analyzedCapture(left, segments);
  const rightAnalysis = analyzedCapture(right, segments);
  return {
    width,
    height,
    comparedPixels,
    invalidPixels: width * height - comparedPixels,
    mismatchPixels,
    channelMismatches: channels,
    maxAbs,
    meanAbs: comparedPixels ? sumAbs / (comparedPixels * 4) : 0,
    histogram: compareHistograms(leftAnalysis, rightAnalysis),
    sample320: compareSamples(
      { width: leftAnalysis.sampleWidth, height: leftAnalysis.sampleHeight, values: leftAnalysis.sample },
      { width: rightAnalysis.sampleWidth, height: rightAnalysis.sampleHeight, values: rightAnalysis.sample },
    ),
  };
}

function fixtureCaptureAssertions(capture, segments) {
  const rows = rowsForSegments(capture.width, capture.height, segments);
  let nonBlackPixels = 0;
  let opaquePixels = 0;
  let knownBluePixels = 0;
  for (let y = 0; y < capture.height; y += 1) {
    for (const [start, end] of rows[y]) {
      for (let x = start; x < end; x += 1) {
        const i = (y * capture.width + x) * 4;
        if (capture.bytes[i] || capture.bytes[i + 1] || capture.bytes[i + 2]) nonBlackPixels += 1;
        if (capture.bytes[i + 3] === 255) opaquePixels += 1;
        if (capture.bytes[i] === 203 && capture.bytes[i + 1] === 91 && capture.bytes[i + 2] === 17 && capture.bytes[i + 3] === 255) knownBluePixels += 1;
      }
    }
  }
  return { nonBlackPixels, opaquePixels, knownBluePixels, passed: nonBlackPixels > 0 && knownBluePixels > 0 };
}

async function createFixtureWindows(BrowserWindow, electronScreen, helper, displays, mappings, windows) {
  for (const mapping of mappings) {
    const display = displays.find(item => String(item.id) === mapping.id);
    const window = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: Math.max(1, display.bounds.width),
      height: Math.max(1, display.bounds.height),
      frame: false,
      show: false,
      focusable: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      hasShadow: false,
      backgroundColor: '#05070a',
      webPreferences: { sandbox: true },
    });
    windows.push(window);
    window.setAlwaysOnTop(true, 'screen-saver');
    window.setIgnoreMouseEvents(true);
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(FIXTURE_HTML)}`);
    const ready = await window.webContents.executeJavaScript('document.body.dataset.ready');
    if (ready !== 'true') throw new Error(`fixture did not become ready on ${mapping.monitor.device}`);
    const monitor = mapping.monitor;
    await helper.request('position', {
      handle: window.getNativeWindowHandle().readBigUInt64LE().toString(),
      x: monitor.x,
      y: monitor.y,
      width: monitor.width,
      height: monitor.height,
    });
    window.showInactive();
    windows.push(window);
  }
  await wait(700);
  return windows;
}

function reportPath() {
  return path.resolve('.cache', 'verification', 'fixture-diff.json');
}

async function runElectron() {
  const { app, BrowserWindow, desktopCapturer, screen } = require('electron');
  app.commandLine.appendSwitch('force-color-profile', 'srgb');
  app.setPath('userData', path.resolve('.cache', `fixture-diff-user-data-${process.pid}`));
  app.setPath('sessionData', path.resolve('.cache', `fixture-diff-session-${process.pid}`));
  await app.whenReady();
  const helper = new NativeHelper();
  const windows = [];
  const watchdog = setTimeout(() => {
    console.error('[fixture-diff] watchdog timeout; closing test windows');
    for (const window of windows) {
      try { if (!window.isDestroyed()) window.destroy(); } catch { /* best effort */ }
    }
    helper.stop();
    app.exit(2);
  }, 45000);
  watchdog.unref();
  let exitCode = 1;
  try {
    helper.start();
    const monitorResult = await helper.request('monitors');
    const monitors = monitorResult.monitors.map(monitor => ({
      x: Number(monitor.x), y: Number(monitor.y), width: Number(monitor.width), height: Number(monitor.height), device: monitor.device,
    }));
    const displays = screen.getAllDisplays();
    const mappings = displayMappings(displays, monitors, screen);
    const maxWidth = Math.max(...monitors.map(monitor => monitor.width));
    const maxHeight = Math.max(...monitors.map(monitor => monitor.height));
    await createFixtureWindows(BrowserWindow, screen, helper, displays, mappings, windows);
    const regions = [];
    let fixtureAssertions = null;
    let negativeControl = null;
    for (const monitor of monitors) {
      const rect = { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height };
      const segments = [{ x: 0, y: 0, width: rect.width, height: rect.height }];
      const crossBackend = [];
      const gdiStability = [];
      const electronStability = [];
      let previousGdi = null;
      let previousElectron = null;
      for (let round = 0; round < 3; round += 1) {
        const gdi = await helper.request('capture', rect);
        const electron = await captureElectronRegion(desktopCapturer, displays, mappings, rect, maxWidth, maxHeight);
        const assertions = fixtureCaptureAssertions(gdi, segments);
        if (!fixtureAssertions) fixtureAssertions = assertions;
        if (!assertions.passed) throw new Error(`fixture assertion failed on ${monitor.device}`);
        crossBackend.push(compareRegion(gdi, electron, segments));
        if (previousGdi) gdiStability.push(compareRegion(previousGdi, gdi, segments));
        if (previousElectron) electronStability.push(compareRegion(previousElectron, electron, segments));
        if (!negativeControl) {
          const altered = Buffer.from(gdi.bytes);
          altered[2] = altered[2] === 255 ? 254 : altered[2] + 1;
          const negative = compareRegion(gdi, { ...gdi, bytes: altered }, segments);
          negativeControl = {
            mismatchPixels: negative.mismatchPixels,
            channelMismatches: negative.channelMismatches,
            histogramDifferentBins: negative.histogram.differentBins,
            passed: negative.mismatchPixels === 1
              && negative.channelMismatches.R === 1
              && negative.channelMismatches.G === 0
              && negative.channelMismatches.B === 0
              && negative.channelMismatches.A === 0
              && negative.histogram.differentBins > 0,
          };
          if (!negativeControl.passed) throw new Error('negative RGB diff control did not go red');
        }
        previousGdi = gdi;
        previousElectron = electron;
      }
      const firstDiff = crossBackend[0];
      const regionExact = crossBackend.every(diff => diff.mismatchPixels === 0 && diff.histogram.differentBins === 0 && diff.sample320.mismatchPixels === 0)
        && gdiStability.every(diff => diff.mismatchPixels === 0 && diff.histogram.differentBins === 0 && diff.sample320.mismatchPixels === 0)
        && electronStability.every(diff => diff.mismatchPixels === 0 && diff.histogram.differentBins === 0 && diff.sample320.mismatchPixels === 0);
      regions.push({
        device: monitor.device,
        rect,
        fixtureAssertions: fixtureCaptureAssertions(previousGdi, segments),
        diff: firstDiff,
        repeated: { crossBackend, gdiStability, electronStability, exact: regionExact },
      });
    }
    const gap = findGap(monitors);
    let gapResult = null;
    if (gap) {
      const gdi = await helper.request('capture', gap.rect);
      const electron = await captureElectronRegion(desktopCapturer, displays, mappings, gap.rect, maxWidth, maxHeight);
      const segments = fullMonitorSegments(gap.rect, monitors);
      gapResult = { ...gap, diff: compareRegion(gdi, electron, segments) };
    }
    const exact = regions.every(region => region.repeated.exact)
      && (!gapResult || (gapResult.diff.mismatchPixels === 0 && gapResult.diff.histogram.differentBins === 0 && gapResult.diff.sample320.mismatchPixels === 0));
    const geometry = {
      monitorCount: monitors.length,
      hasNegativeCoordinate: monitors.some(monitor => monitor.x < 0 || monitor.y < 0),
      scaleFactors: mappings.map(mapping => mapping.scaleFactor),
      hasMixedDpi: new Set(mappings.map(mapping => String(mapping.scaleFactor))).size > 1,
      gap,
    };
    const report = {
      timestamp: new Date().toISOString(),
      electron: process.versions.electron,
      backendPair: ['gdi', 'electron-desktopCapturer'],
      fixture: {
        name: 'complex-sdr-gradient-dark-fine-lines-rgb-patches',
        colorSpace: 'sRGB SDR',
        alpha: 255,
        features: ['deterministic multi-axis gradient', 'dark low-level block', '1-pixel periodic fine lines', 'red/green/blue and known-blue patches'],
      },
      geometry,
      monitors,
      displayMappings: mappings,
      regions,
      gap: gapResult,
      fixtureAssertions,
      negativeControl,
      exact,
      persistedPixels: false,
      reportContains: ['dimensions', 'effective/invalid pixel counts', 'RGB/alpha mismatch counts', 'histogram difference summary', '320-sample difference summary'],
    };
    fs.mkdirSync(path.dirname(reportPath()), { recursive: true });
    fs.writeFileSync(reportPath(), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    exitCode = exact && geometry.monitorCount >= 3 && geometry.hasNegativeCoordinate && geometry.hasMixedDpi && Boolean(gapResult) ? 0 : 1;
  } catch (error) {
    console.error(`[fixture-diff] ${error.stack || error.message}`);
  } finally {
    clearTimeout(watchdog);
    for (const window of windows) {
      try { if (!window.isDestroyed()) window.destroy(); } catch { /* best effort */ }
    }
    helper.stop();
    app.exit(exitCode);
  }
}
