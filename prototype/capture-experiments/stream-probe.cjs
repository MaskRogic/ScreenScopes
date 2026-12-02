'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');

const reportFile = path.resolve('.cache', 'verification', 'stream-probe.json');
const unavailableFile = path.resolve('.cache', 'verification', 'stream-probe-unavailable.json');
const pageFile = path.join(__dirname, 'stream-probe.html');

if (!process.versions.electron) {
  const child = spawn(require('electron'), [__filename, ...process.argv.slice(2)], {
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE')),
    stdio: 'inherit',
    windowsHide: true,
  });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} else {
  probe().catch(error => finishUnavailable(error));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function args() {
  const duration = Number((process.argv.find(value => value.startsWith('--duration=')) || '--duration=10').slice(11));
  const rate = Number((process.argv.find(value => value.startsWith('--rate=')) || '--rate=1').slice(7));
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : 10,
    rate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    show: process.argv.includes('--show'),
  };
}

function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function finishUnavailable(error, details = {}) {
  const report = {
    status: 'unavailable',
    timestamp: new Date().toISOString(),
    electron: process.versions.electron || 'node',
    error: error?.message || String(error),
    pixelsPersisted: false,
    defaultBackendChanged: false,
    dxgiAttempted: false,
    deliveryOnly: true,
    rawFormatVerified: false,
    desktopNewFramesVerified: false,
    cursorExcluded: false,
    acceptancePassed: false,
    windowVisible: false,
    ...details,
  };
  writeJson(reportFile, report);
  writeJson(unavailableFile, report);
  console.error(JSON.stringify(report, null, 2));
  process.exitCode = 1;
}

async function probe() {
  const { app, BrowserWindow, desktopCapturer, screen, session } = require('electron');
  const options = args();
  app.commandLine.appendSwitch('force-color-profile', 'srgb');
  app.setPath('userData', path.resolve('.cache', `stream-probe-user-data-${process.pid}`));
  app.setPath('sessionData', path.resolve('.cache', `stream-probe-session-${process.pid}`));
  await app.whenReady();

  const handlerSupported = typeof session.defaultSession.setDisplayMediaRequestHandler === 'function';
  const window = new BrowserWindow({ show: false, width: 640, height: 480, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const pageUrl = pathToFileURL(pageFile).href;
  let didFailLoad = null;
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    didFailLoad = { errorCode, errorDescription, validatedURL };
  });
  const rendererDisplayMedia = await (async () => {
    try {
      await window.loadURL(pageUrl);
      return await window.webContents.executeJavaScript('({secure:Boolean(window.isSecureContext),media:Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia),frameCallback:Boolean(HTMLVideoElement.prototype.requestVideoFrameCallback)})');
    } catch (error) {
      throw new Error(`${error.message}${didFailLoad ? ` (${JSON.stringify(didFailLoad)})` : ''}`);
    }
  })();
  const capabilities = { handlerSupported, rendererDisplayMedia };
  if (!handlerSupported || !rendererDisplayMedia.media || !rendererDisplayMedia.secure || !rendererDisplayMedia.frameCallback) {
    finishUnavailable(new Error('Electron display-media capability is unavailable or inconclusive'), { capabilities, status: rendererDisplayMedia.frameCallback ? 'unavailable' : 'inconclusive' });
    window.destroy();
    return;
  }

  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
  const source = sources.find(item => item.display_id) || sources[0];
  if (!source) throw new Error('desktopCapturer returned no screen source');
  const display = screen.getAllDisplays().find(item => String(item.id) === String(source.display_id)) || screen.getPrimaryDisplay();
  let handlerCalls = 0;
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    handlerCalls += 1;
    callback({ video: source });
  });

  let exitCode = 1;
  const watchdog = setTimeout(() => finishUnavailable(new Error('stream probe watchdog timeout'), { capabilities, sourceEnumerationCount: 1 }), 25000);
  watchdog.unref();
  try {
    if (options.show) {
      const secondary = screen.getAllDisplays().find(item => String(item.id) !== String(display.id));
      const bounds = secondary?.bounds || { x: 20, y: 20 };
      window.setPosition(bounds.x + 20, bounds.y + 20);
      window.showInactive();
    }
    const start = await window.webContents.executeJavaScript(`(async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('renderer getDisplayMedia unavailable');
      const stream = await navigator.mediaDevices.getDisplayMedia({ audio: false, video: { cursor: 'never' } });
      const track = stream.getVideoTracks()[0];
      const video = document.createElement('video');
      video.muted = true; video.playsInline = true; video.srcObject = stream;
      document.body.appendChild(video);
      await video.play();
      if (typeof video.requestVideoFrameCallback !== 'function') throw new Error('requestVideoFrameCallback unavailable');
      window.__streamProbe = { stream, video, track, lastSampleFrame: null, latest: null, callbackCount: 0 };
      const schedule = () => video.requestVideoFrameCallback((now, metadata) => {
        window.__streamProbe.callbackCount += 1;
        window.__streamProbe.latest = { frameId: metadata.presentedFrames, mediaTime: metadata.mediaTime, callbackTime: now };
        schedule();
      });
      schedule();
      return {
        settings: track.getSettings ? track.getSettings() : {},
        readyState: video.readyState,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        hasVideoFrameCallback: true,
        secureContext: window.isSecureContext,
      };
    })()`);
    const started = performance.now();
    const interval = 1000 / options.rate;
    let deadline = performance.now();
    const samples = [];
    while (performance.now() - started < options.duration * 1000) {
      const sample = await window.webContents.executeJavaScript(`(() => {
        const probe = window.__streamProbe;
        const latest = probe.latest;
        const frameId = latest ? latest.frameId : null;
        const mediaTime = latest ? latest.mediaTime : null;
        const fresh = latest !== null && frameId !== probe.lastSampleFrame;
        const result = { frameId, mediaTime, fresh, callbackCount: probe.callbackCount, timestamp: performance.now() };
        if (fresh) probe.lastSampleFrame = frameId;
        return result;
      })()`);
      samples.push(sample);
      deadline += interval;
      const delay = deadline - performance.now();
      if (delay > 0) await wait(delay);
    }
    const finalDelivery = await window.webContents.executeJavaScript('window.__streamProbe ? {callbackCount:window.__streamProbe.callbackCount,latest:window.__streamProbe.latest} : {callbackCount:0,latest:null}');
    const frameIds = samples.filter(sample => sample.fresh).map(sample => sample.frameId);
    const mediaTimes = samples.filter(sample => sample.fresh).map(sample => sample.mediaTime);
    const report = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      electron: process.versions.electron,
      measuredDurationSec: (performance.now() - started) / 1000,
      requestedDurationSec: options.duration,
      requestedRate: options.rate,
      measuredRequests: samples.length,
      freshFrames: frameIds.length,
      staleSamples: samples.length - frameIds.length,
      uniqueFrameIds: new Set(frameIds).size,
      frameIds,
      frameIdsMonotonic: frameIds.every((value, index) => index === 0 || value > frameIds[index - 1]),
      mediaTimesMonotonic: mediaTimes.every((value, index) => index === 0 || value >= mediaTimes[index - 1]),
      streamStart: start,
      sourceEnumerationCount: 1,
      handlerCalls,
      sourceDisplayId: source.display_id,
      display: { id: String(display.id), bounds: display.bounds, scaleFactor: display.scaleFactor },
      mainPid: process.pid,
      rendererPid: window.webContents.getOSProcessId(),
      pixelsPersisted: false,
      format: 'MediaStreamTrack/video metadata only; no pixel readback',
      callbackCount: finalDelivery.callbackCount,
      finalDelivery,
      cursorConstraintRequested: 'never',
      note: 'Counts video presentation callbacks with changing presentedFrames/mediaTime; this proves delivery/session reuse, not that desktop pixels changed.',
      deliveryOnly: true,
      rawFormatVerified: false,
      desktopNewFramesVerified: false,
      cursorExcluded: false,
      acceptancePassed: false,
      windowVisible: options.show,
    };
    clearTimeout(watchdog);
    report.status = report.callbackCount > 0 && report.freshFrames > 0 && report.frameIdsMonotonic && report.mediaTimesMonotonic ? 'ok' : 'inconclusive';
    exitCode = report.status === 'ok' ? 0 : 1;
    writeJson(reportFile, report);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    clearTimeout(watchdog);
    finishUnavailable(error, { capabilities, sourceEnumerationCount: 1, handlerCalls, sourceDisplayId: source.display_id, status: /requestVideoFrameCallback/.test(error.message) ? 'inconclusive' : 'unavailable' });
  } finally {
    try { await window.webContents.executeJavaScript('window.__streamProbe && window.__streamProbe.stream.getTracks().forEach(track => track.stop())'); } catch { /* best effort */ }
    if (!window.isDestroyed()) window.destroy();
    app.exit(exitCode);
  }
}
