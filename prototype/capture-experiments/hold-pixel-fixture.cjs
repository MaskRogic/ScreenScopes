'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');

const pageFile = path.join(__dirname, 'hold-pixel-fixture.html');
const DEFAULT_FIXTURE = { width: 512, height: 320 };
// Keep the compared pixels away from the native window/compositor boundary.
// Four DIP is at least five physical pixels on the supported fractional-DPI displays.
const FIXTURE_INSET_DIP = 4;
const FULL_DISPLAY_CANVAS_INSET_DIP = 8;
// A borderless Electron window whose DIP bounds exactly equal the monitor can
// acquire a one-pixel physical client surplus after Windows DPI rounding.
// Keep the validation window just inside the monitor, then compare the largest
// physical canvas that fits inside its measured client area.
const FULL_DISPLAY_WINDOW_INSET_DIP = 2;

if (!process.versions.electron) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE'));
  const child = spawn(require('electron'), [__filename, ...process.argv.slice(2)], {
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  child.on('error', error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} else {
  const { app } = require('electron');
  if (process.argv.includes('--no-sandbox')) app.commandLine.appendSwitch('no-sandbox');
  run().catch(error => {
    console.error(JSON.stringify({ status: 'unavailable', error: error.message || String(error), pixelsPersisted: false }));
    try { require('electron').app.exit(1); } catch { process.exitCode = 1; }
  });
}

function numericOption(name, fallback) {
  const inline = process.argv.find(item => item.startsWith(`--${name}=`));
  const separateIndex = process.argv.indexOf(`--${name}`);
  const raw = inline ? inline.slice(name.length + 3) : separateIndex >= 0 ? process.argv[separateIndex + 1] : null;
  if (raw === null || raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`invalid --${name} value`);
  return value;
}

function options() {
  const noSandbox = process.argv.includes('--no-sandbox');
  const fullDisplay = process.argv.includes('--full-display');
  const fixturePatternArg = process.argv.find(item => item.startsWith('--fixture-pattern='));
  const fixturePattern = fixturePatternArg ? fixturePatternArg.slice('--fixture-pattern='.length) : 'complex';
  if (!['complex', 'gradient', 'flat-gray', 'flat-red', 'flat-green', 'flat-blue'].includes(fixturePattern)) throw new Error('--fixture-pattern must be a supported diagnostic pattern');
  const duration = numericOption('duration', 60);
  const displayIndex = numericOption('display-index', 1);
  const displayIndexSpecified = process.argv.some(item => item === '--display-index' || item.startsWith('--display-index='));
  const fixtureWidth = numericOption('fixture-width', fullDisplay ? 0 : DEFAULT_FIXTURE.width);
  const fixtureHeight = numericOption('fixture-height', fullDisplay ? 0 : DEFAULT_FIXTURE.height);
  if (!Number.isInteger(duration) || duration < 1 || duration > 600) throw new Error('--duration must be an integer from 1 to 600');
  if (!Number.isInteger(displayIndex) || displayIndex < 0) throw new Error('--display-index must be a non-negative integer');
  if (!fullDisplay && (!Number.isInteger(fixtureWidth) || fixtureWidth < 1 || fixtureWidth > 4096)) throw new Error('--fixture-width must be an integer from 1 to 4096');
  if (!fullDisplay && (!Number.isInteger(fixtureHeight) || fixtureHeight < 1 || fixtureHeight > 4096)) throw new Error('--fixture-height must be an integer from 1 to 4096');
  return { duration, displayIndex, displayIndexSpecified, noSandbox, fullDisplay, fixturePattern, sandboxMode: noSandbox ? 'no-sandbox' : 'sandbox', fixture: { width: fixtureWidth, height: fixtureHeight } };
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function cssAlignedPhysicalSize(available, scaleFactor) {
  const maximum = Math.max(1, Math.floor(available));
  for (let candidate = maximum; candidate >= Math.max(1, maximum - 64); candidate -= 1) {
    const cssSize = candidate / scaleFactor;
    if (Math.abs(cssSize - Math.round(cssSize)) < 0.01) return candidate;
  }
  return maximum;
}

async function measureWindowGeometry(window) {
  const handle = window.getNativeWindowHandle();
  if (handle.length !== 8 && handle.length !== 4) throw new Error('unsupported native window handle size');
  const handleDecimal = handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'build-native.ps1'), '-Mode', 'window-geometry',
    '-WindowHandle', handleDecimal, '-WindowProcessId', String(process.pid)],
  { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, 60000);
  let code;
  try {
    code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  } finally { clearTimeout(timer); }
  const report = JSON.parse(stdout.trim());
  if (timedOut || code !== 0 || report.status !== 'ok' || report.geometryVerified !== true
    || report.buildCleanup?.status !== 'verified' || report.buildCleanup?.removed !== true) {
    throw new Error(`window geometry unverified: ${JSON.stringify({ code, timedOut, status: report.status, reason: report.reason, error: report.error, buildCleanup: report.buildCleanup })}`);
  }
  return report;
}

async function run() {
  const { app, BrowserWindow, screen } = require('electron');
  const runOptions = options();
  const FIXTURE = runOptions.fixture;
  // The fixture is a validation harness. Keep its window alive even when the
  // Electron GPU subprocess is unavailable; DXGI readback remains native.
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('force-color-profile', 'srgb');
  app.setPath('userData', path.resolve('.cache', `hold-pixel-fixture-user-data-${process.pid}`));
  app.setPath('sessionData', path.resolve('.cache', `hold-pixel-fixture-session-${process.pid}`));
  await app.whenReady();

  let window = null;
  let pulseTimer = null;
  let exitCode = 1;
  try {
    const displays = screen.getAllDisplays();
    if (!displays.length) throw new Error('Electron returned no displays');
    const display = displays[runOptions.displayIndex]
      || (!runOptions.displayIndexSpecified && displays.length === 1 ? displays[0] : null);
    if (!display) throw new Error(`display index ${runOptions.displayIndex} is unavailable`);

    // Round up so fractional-DPI client areas cannot clip the final physical row/column.
    // Leave an opaque client-area buffer around the canvas to avoid sampling the
    // native window edge while still comparing every fixture pixel.
    let fullDisplayWindowInsetDip = 0;
    if (runOptions.fullDisplay) {
      fullDisplayWindowInsetDip = FULL_DISPLAY_WINDOW_INSET_DIP;
      const fullDisplayWindowWidth = Math.max(1, display.bounds.width - fullDisplayWindowInsetDip * 2);
      const fullDisplayWindowHeight = Math.max(1, display.bounds.height - fullDisplayWindowInsetDip * 2);
      const insetPhysical = Math.max(1, Math.ceil(FULL_DISPLAY_CANVAS_INSET_DIP * display.scaleFactor));
      FIXTURE.width = cssAlignedPhysicalSize(Math.round(fullDisplayWindowWidth * display.scaleFactor) - insetPhysical * 2, display.scaleFactor);
      FIXTURE.height = cssAlignedPhysicalSize(Math.round(fullDisplayWindowHeight * display.scaleFactor) - insetPhysical * 2, display.scaleFactor);
    }
    const fixtureDipWidth = runOptions.fullDisplay ? Math.max(1, display.bounds.width - fullDisplayWindowInsetDip * 2)
      : Math.max(1, Math.ceil(FIXTURE.width / display.scaleFactor) + FIXTURE_INSET_DIP * 2);
    const fixtureDipHeight = runOptions.fullDisplay ? Math.max(1, display.bounds.height - fullDisplayWindowInsetDip * 2)
      : Math.max(1, Math.ceil(FIXTURE.height / display.scaleFactor) + FIXTURE_INSET_DIP * 2);
    const bounds = runOptions.fullDisplay ? {
      x: display.bounds.x + fullDisplayWindowInsetDip,
      y: display.bounds.y + fullDisplayWindowInsetDip,
      width: fixtureDipWidth,
      height: fixtureDipHeight,
    } : {
      x: display.bounds.x + Math.min(20, Math.max(0, display.bounds.width - fixtureDipWidth)),
      y: display.bounds.y + Math.min(20, Math.max(0, display.bounds.height - fixtureDipHeight)),
      width: fixtureDipWidth,
      height: fixtureDipHeight,
    };
    const estimatedPhysicalOffset = {
      x: Math.round((bounds.x - display.bounds.x) * display.scaleFactor),
      y: Math.round((bounds.y - display.bounds.y) * display.scaleFactor),
    };

    window = new BrowserWindow({
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      transparent: false,
      backgroundColor: '#05070a',
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    window.setIgnoreMouseEvents(true);
    window.setAlwaysOnTop(true, 'screen-saver');
    window.setBounds(bounds);
    // setBounds may retain a fractional-DPI compositor strip; constrain the
    // content area explicitly so the measured canvas origin is authoritative.
    const clientPaddingDip = runOptions.fullDisplay ? 0 : 8;
    window.setContentSize(fixtureDipWidth + clientPaddingDip, fixtureDipHeight + clientPaddingDip);
    const fixtureUrl = pathToFileURL(pageFile);
    fixtureUrl.searchParams.set('width', String(FIXTURE.width));
    fixtureUrl.searchParams.set('height', String(FIXTURE.height));
    fixtureUrl.searchParams.set('inset', String(runOptions.fullDisplay ? FULL_DISPLAY_CANVAS_INSET_DIP : FIXTURE_INSET_DIP));
    fixtureUrl.searchParams.set('pattern', runOptions.fixturePattern);
    await window.loadURL(fixtureUrl.href);
    const ready = await window.webContents.executeJavaScript('document.body.dataset.ready === "true"');
    if (!ready) throw new Error('fixture page did not become ready');
    window.showInactive();
    let pulse = 0;
    pulseTimer = setInterval(() => {
      pulse = pulse ? 0 : 1;
      window.webContents.executeJavaScript(`document.body.style.backgroundColor = ${JSON.stringify(pulse ? '#05070a' : '#05070b')}`).catch(() => {});
    }, 500);
    // Wait for two compositor frames after the first visible paint. A DOM-ready
    // promise alone can resolve before the frame reaches the desktop surface.
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await wait(100);
    const renderedSize = await window.webContents.executeJavaScript('(() => { const canvas = document.getElementById("fixture"); const rect = canvas.getBoundingClientRect(); return { width: canvas.width, height: canvas.height, devicePixelRatio: window.devicePixelRatio, innerWidth: window.innerWidth, innerHeight: window.innerHeight, canvasCssX: rect.x, canvasCssY: rect.y, canvasCssWidth: rect.width, canvasCssHeight: rect.height }; })()');
    const fixtureSizeVerified = renderedSize.width === FIXTURE.width && renderedSize.height === FIXTURE.height;
    const physicalCssWidth = renderedSize.canvasCssWidth * renderedSize.devicePixelRatio;
    const physicalCssHeight = renderedSize.canvasCssHeight * renderedSize.devicePixelRatio;
    const cssPhysicalSizeVerified = Math.abs(physicalCssWidth - FIXTURE.width) < 0.01
      && Math.abs(physicalCssHeight - FIXTURE.height) < 0.01;
    if (!fixtureSizeVerified || !cssPhysicalSizeVerified) {
      throw new Error(`fixture rendered at ${renderedSize.width}x${renderedSize.height}, expected ${FIXTURE.width}x${FIXTURE.height}`);
    }
    const geometry = await measureWindowGeometry(window);
    const canvasInset = {
      x: Math.round(renderedSize.canvasCssX * renderedSize.devicePixelRatio),
      y: Math.round(renderedSize.canvasCssY * renderedSize.devicePixelRatio),
    };
    const canvasOriginVerified = canvasInset.x >= 1 && canvasInset.y >= 1;
    const canvasFitsClient = geometry.clientPhysicalBounds.width >= canvasInset.x + FIXTURE.width
      && geometry.clientPhysicalBounds.height >= canvasInset.y + FIXTURE.height;
    const clientPhysicalSizeVerified = canvasOriginVerified && canvasFitsClient;
    if (!clientPhysicalSizeVerified) {
      throw new Error(`fixture canvas does not fit opaque client area: ${JSON.stringify({ canvasInset, clientPhysicalBounds: geometry.clientPhysicalBounds })}`);
    }
    const physicalOffset = {
      x: geometry.displayLocalOffset.x + canvasInset.x,
      y: geometry.displayLocalOffset.y + canvasInset.y,
    };
    const report = {
      status: 'fixture-visible',
      sandboxMode: runOptions.sandboxMode,
      electron: process.versions.electron,
      pid: process.pid,
      display: { id: String(display.id), bounds: display.bounds, dipBounds: display.bounds, scaleFactor: display.scaleFactor },
      fixture: { width: FIXTURE.width, height: FIXTURE.height, colorSpace: 'sRGB SDR', alpha: 255, pattern: runOptions.fixturePattern, fullDisplay: runOptions.fullDisplay, insetDip: runOptions.fullDisplay ? FULL_DISPLAY_CANVAS_INSET_DIP : FIXTURE_INSET_DIP, windowInsetDip: fullDisplayWindowInsetDip },
      fixtureWindow: { dipBounds: window.getBounds(), requestedDipBounds: bounds, estimatedPhysicalOffset,
        physicalOffset, physicalOffsetVerified: true, outputDeviceName: geometry.output.deviceName,
        geometry, clientPhysicalBounds: geometry.clientPhysicalBounds, clientPhysicalSizeVerified,
        canvasInset, physicalSize: { width: renderedSize.width, height: renderedSize.height }, renderedSize },
      fixtureSizeVerified,
      clientPhysicalSizeVerified,
      cssPhysicalSizeVerified,
      durationSec: runOptions.duration,
      captureStarted: false,
      markerIntervalMs: 500,
      cursorExclusionStatus: 'inconclusive; runner does not move or hide the cursor',
      pixelsPersisted: false,
    };
    const reportPath = path.resolve('.cache', 'verification', `fixture-geometry-display-${runOptions.displayIndex}.json`);
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));

    await wait(runOptions.duration * 1000);
    clearInterval(pulseTimer);
    exitCode = 0;
  } finally {
    if (pulseTimer) clearInterval(pulseTimer);
    try { if (window && !window.isDestroyed()) window.destroy(); } catch { /* best effort */ }
    app.exit(exitCode);
  }
}
