'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');

const reportFile = path.resolve('.cache', 'verification', 'stream-pixel-probe.json');
const unavailableFile = path.resolve('.cache', 'verification', 'stream-pixel-probe-unavailable.json');
const pageFile = path.join(__dirname, 'stream-pixel-probe.html');
const FIXTURE = { width: 512, height: 320 };
const MARKER = { x: 8, y: 8, width: 64, height: 16, cell: 8 };
const SAMPLE_REGION = { x: 96, y: 48, width: 320, height: 224 };
const FEATURE_REGIONS = [
  { name: 'dark-interior', x: 112, y: 72, width: 64, height: 48 },
  { name: 'gradient-interior', x: 280, y: 72, width: 96, height: 64 },
  { name: 'fine-lines', x: 272, y: 152, width: 128, height: 48 },
  { name: 'green-patch-interior', x: 96, y: 224, width: 32, height: 32 },
  { name: 'known-blue-patch-interior', x: 216, y: 224, width: 32, height: 32 },
];

if (!process.versions.electron) {
  if (process.argv.includes('--self-check')) {
    try {
      const result = selfCheck();
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.status === 'ok' ? 0 : 1;
    } catch (error) {
      console.error(error.stack || error.message);
      process.exitCode = 1;
    }
  } else {
    const child = spawn(require('electron'), [__filename, ...process.argv.slice(2)], {
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE')),
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('error', error => { console.error(error.message); process.exitCode = 1; });
    child.on('exit', code => { process.exitCode = code ?? 1; });
  }
} else {
  probe().catch(error => {
    finishUnavailable(error);
    try { require('electron').app.exit(1); } catch { process.exitCode = 1; }
  });
}

function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function options() {
  const value = name => process.argv.find(item => item.startsWith(`--${name}=`));
  const duration = Number((value('duration') || '--duration=8').slice(11));
  const rate = Number((value('rate') || '--rate=2').slice(7));
  return {
    duration: Number.isFinite(duration) && duration > 0 ? Math.min(duration, 60) : 8,
    rate: Number.isFinite(rate) && rate > 0 ? Math.min(rate, 5) : 2,
    show: process.argv.includes('--show'),
  };
}

function fixturePixel(x, y) {
  let r = (x * 251 + y * 17 + 23) % 256;
  let g = (x * 13 + y * 241 + 47) % 256;
  let b = (x * 67 + y * 29 + 71) % 256;
  if (x < Math.floor(FIXTURE.width / 2) && y < Math.floor(FIXTURE.height * 0.42)) {
    const shade = (x * 3 + y * 5) % 34;
    r = shade; g = (shade + 3) % 37; b = (shade + 7) % 41;
  }
  if (x % 17 === 0 || y % 19 === 0) { r = 239; g = 243; b = 247; }
  const patchW = 40;
  const patchH = 56;
  const patchY = 218;
  if (y >= patchY && y < patchY + patchH) {
    if (x >= 32 && x < 32 + patchW) { r = 255; g = 0; b = 0; }
    if (x >= 92 && x < 92 + patchW) { r = 0; g = 255; b = 0; }
    if (x >= 152 && x < 152 + patchW) { r = 0; g = 0; b = 255; }
    if (x >= 212 && x < 212 + patchW) { r = 17; g = 91; b = 203; }
  }
  return [r, g, b, 255];
}

function expectedFixture(region) {
  const values = new Uint8Array(region.width * region.height * 4);
  for (let y = 0; y < region.height; y += 1) {
    for (let x = 0; x < region.width; x += 1) {
      const pixel = fixturePixel(region.x + x, region.y + y);
      const offset = (y * region.width + x) * 4;
      values.set(pixel, offset);
    }
  }
  return values;
}

function expectedMarker(marker) {
  const values = new Uint8Array(MARKER.width * MARKER.height * 4);
  for (let y = 0; y < MARKER.height; y += 1) {
    for (let x = 0; x < MARKER.width; x += 1) {
      const bit = Math.floor(x / MARKER.cell);
      const value = marker & (1 << bit) ? 255 : 0;
      const offset = (y * MARKER.width + x) * 4;
      values[offset] = value;
      values[offset + 1] = value;
      values[offset + 2] = value;
      values[offset + 3] = 255;
    }
  }
  return values;
}

function offsetRegion(region, offset) {
  return { x: offset.x + region.x, y: offset.y + region.y, width: region.width, height: region.height };
}

function featureDiffs(samples, expectedByName) {
  const result = {};
  for (const feature of samples || []) {
    const values = feature.sample?.values || feature.values;
    const expected = expectedByName[feature.name];
    if (!values || !expected) continue;
    result[feature.name] = comparePixels(Uint8Array.from(values), expected);
  }
  return result;
}

function decodeMarker(values, width, height) {
  if (!values || width < MARKER.width || height < MARKER.height) return null;
  let marker = 0;
  const y = Math.floor(MARKER.height / 2);
  for (let bit = 0; bit < 8; bit += 1) {
    const x = bit * MARKER.cell + Math.floor(MARKER.cell / 2);
    const offset = (y * width + x) * 4;
    const luminance = values[offset] * 0.2126 + values[offset + 1] * 0.7152 + values[offset + 2] * 0.0722;
    if (luminance >= 128) marker |= 1 << bit;
  }
  return marker;
}

function histogram(values) {
  const channels = [Array(256).fill(0), Array(256).fill(0), Array(256).fill(0), Array(256).fill(0)];
  for (let i = 0; i < values.length; i += 4) {
    channels[0][values[i]] += 1;
    channels[1][values[i + 1]] += 1;
    channels[2][values[i + 2]] += 1;
    channels[3][values[i + 3]] += 1;
  }
  return channels;
}

function histogramDiff(left, right) {
  const a = histogram(left);
  const b = histogram(right);
  const names = ['R', 'G', 'B', 'A'];
  const channels = {};
  let differentBins = 0;
  let maxBinDelta = 0;
  let sumAbsDelta = 0;
  for (let channel = 0; channel < 4; channel += 1) {
    let channelBins = 0;
    for (let i = 0; i < 256; i += 1) {
      const delta = Math.abs(a[channel][i] - b[channel][i]);
      if (delta) { channelBins += 1; differentBins += 1; }
      maxBinDelta = Math.max(maxBinDelta, delta);
      sumAbsDelta += delta;
    }
    channels[names[channel]] = { differentBins: channelBins };
  }
  return { differentBins, maxBinDelta, sumAbsDelta, channels };
}

function comparePixels(left, right) {
  if (!left || !right || left.length !== right.length || left.length % 4 !== 0) throw new Error('pixel buffers have incompatible sizes');
  let mismatchPixels = 0;
  const channelMismatches = { R: 0, G: 0, B: 0, A: 0 };
  let maxChannelDiff = 0;
  let sumAbsDiff = 0;
  for (let i = 0; i < left.length; i += 4) {
    let pixelMismatch = false;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(left[i + channel] - right[i + channel]);
      if (delta) {
        channelMismatches[['R', 'G', 'B', 'A'][channel]] += 1;
        pixelMismatch = true;
      }
      maxChannelDiff = Math.max(maxChannelDiff, delta);
      sumAbsDiff += delta;
    }
    if (pixelMismatch) mismatchPixels += 1;
  }
  return {
    comparedPixels: left.length / 4,
    mismatchPixels,
    channelMismatches,
    maxChannelDiff,
    meanAbsDiff: left.length ? sumAbsDiff / left.length : 0,
    histogram: histogramDiff(left, right),
  };
}

function emptyAggregate() {
  return { observations: 0, mismatchPixels: 0, maxChannelDiff: 0, sumAbsDiff: 0, maxMismatchPixels: 0, last: null };
}

function addAggregate(aggregate, diff) {
  aggregate.observations += 1;
  aggregate.mismatchPixels += diff.mismatchPixels;
  aggregate.maxMismatchPixels = Math.max(aggregate.maxMismatchPixels, diff.mismatchPixels);
  aggregate.maxChannelDiff = Math.max(aggregate.maxChannelDiff, diff.maxChannelDiff);
  aggregate.sumAbsDiff += diff.meanAbsDiff * diff.comparedPixels * 4;
  aggregate.last = diff;
}

function readNativeRegion(bitmap, width, height, region) {
  if (!Buffer.isBuffer(bitmap) && !(bitmap instanceof Uint8Array)) throw new Error('native bitmap is not byte data');
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw new Error('native bitmap dimensions are invalid');
  if (!region || !Number.isSafeInteger(region.x) || !Number.isSafeInteger(region.y) || !Number.isSafeInteger(region.width) || !Number.isSafeInteger(region.height)
    || region.x < 0 || region.y < 0 || region.width < 1 || region.height < 1
    || region.x + region.width > width || region.y + region.height > height
    || bitmap.length < width * height * 4) throw new Error('native bitmap region is out of bounds');
  const values = new Uint8Array(region.width * region.height * 4);
  for (let y = 0; y < region.height; y += 1) {
    for (let x = 0; x < region.width; x += 1) {
      const source = ((region.y + y) * width + region.x + x) * 4;
      const target = (y * region.width + x) * 4;
      values[target] = bitmap[source + 2];
      values[target + 1] = bitmap[source + 1];
      values[target + 2] = bitmap[source];
      values[target + 3] = bitmap[source + 3];
    }
  }
  return values;
}

function selfCheck() {
  const expected = expectedFixture(SAMPLE_REGION);
  const same = comparePixels(expected, expected);
  if (same.mismatchPixels !== 0 || same.histogram.differentBins !== 0) throw new Error('identical pixel comparison failed');
  const altered = Uint8Array.from(expected);
  altered[0] = altered[0] === 255 ? 254 : altered[0] + 1;
  const negative = comparePixels(expected, altered);
  if (negative.mismatchPixels !== 1 || negative.channelMismatches.R !== 1 || negative.channelMismatches.G !== 0 || negative.channelMismatches.B !== 0 || negative.channelMismatches.A !== 0) throw new Error('single-pixel negative control failed');
  for (const marker of [0, 1, 37, 128, 255]) {
    const decoded = decodeMarker(expectedMarker(marker), MARKER.width, MARKER.height);
    if (decoded !== marker) throw new Error(`marker ${marker} did not round-trip`);
  }
  const bgra = Buffer.from([
    10, 20, 30, 40, 50, 60, 70, 80,
    90, 100, 110, 120, 130, 140, 150, 160,
    170, 180, 190, 200, 210, 220, 230, 240,
  ]);
  const cropped = readNativeRegion(bgra, 2, 3, { x: 1, y: 1, width: 1, height: 2 });
  if (Buffer.from(cropped).toString('hex') !== '968c82a0e6dcd2f0') throw new Error('BGRA row/crop layout failed');
  return {
    status: 'ok',
    selfCheck: true,
    tests: { fixtureDeterminism: true, rgbaComparison: true, histogram: true, markerRoundTrip: true, bgraRowLayout: true, negativeControl: negative },
    pixelsPersisted: false,
  };
}

function finishUnavailable(error, details = {}) {
  const report = {
    status: details.status || 'unavailable',
    timestamp: new Date().toISOString(),
    electron: process.versions.electron || 'node',
    error: error?.message || String(error),
    pixelsPersisted: false,
    sourceEnumerationCount: details.sourceEnumerationCount || 0,
    sessionSourceEnumerationCount: details.sessionSourceEnumerationCount || 0,
    handlerCalls: details.handlerCalls || 0,
    deliveryOnly: false,
    rawFormatVerified: false,
    desktopNewFramesVerified: false,
    cursorExcluded: false,
    cursorExclusionStatus: 'inconclusive',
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
  const runOptions = options();
  app.commandLine.appendSwitch('force-color-profile', 'srgb');
  app.setPath('userData', path.resolve('.cache', `stream-pixel-probe-user-data-${process.pid}`));
  app.setPath('sessionData', path.resolve('.cache', `stream-pixel-probe-session-${process.pid}`));
  await app.whenReady();

  let window = null;
  let handlerCalls = 0;
  let sourceEnumerationCount = 0;
  let windowDestroyed = false;
  let exitCode = 1;
  let watchdogTimedOut = false;
  const watchdog = setTimeout(() => {
    watchdogTimedOut = true;
    if (window && !window.isDestroyed()) window.destroy();
    writeJson(reportFile, {
      status: 'unavailable',
      timestamp: new Date().toISOString(),
      electron: process.versions.electron,
      error: 'stream pixel probe watchdog timeout',
      sourceEnumerationCount,
      sessionSourceEnumerationCount: sourceEnumerationCount,
      handlerCalls,
      pixelsPersisted: false,
      acceptancePassed: false,
    });
    try { app.exit(1); } catch { /* best effort */ }
  }, Math.max(25000, runOptions.duration * 1000 + 15000));
  watchdog.unref();
  try {
    const handlerSupported = typeof session.defaultSession.setDisplayMediaRequestHandler === 'function';
    window = new BrowserWindow({
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      backgroundColor: '#05070a',
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    window.on('closed', () => { windowDestroyed = true; });
    let didFailLoad = null;
    window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      didFailLoad = { errorCode, errorDescription, validatedURL };
    });
    try {
      await window.loadURL(pathToFileURL(pageFile).href);
    } catch (error) {
      throw new Error(`${error.message}${didFailLoad ? ` (${JSON.stringify(didFailLoad)})` : ''}`);
    }
    const rendererCapability = await window.webContents.executeJavaScript('({secure:Boolean(window.isSecureContext),media:Boolean(navigator.mediaDevices&&navigator.mediaDevices.getDisplayMedia),frameCallback:Boolean(HTMLVideoElement.prototype.requestVideoFrameCallback),ready:document.body.dataset.ready === "true"})');
    if (!handlerSupported || !rendererCapability.media || !rendererCapability.secure || !rendererCapability.frameCallback || !rendererCapability.ready) {
      finishUnavailable(new Error('Electron pixel-stream capability is unavailable or inconclusive'), { status: 'inconclusive', capabilities: { handlerSupported, rendererCapability } });
      return;
    }

    const displays = screen.getAllDisplays();
    if (!displays.length) throw new Error('Electron returned no displays');
    const display = displays.length > 1 ? displays[1] : displays[0];
    const requestedPhysical = {
      width: Math.max(1, Math.round(display.bounds.width * display.scaleFactor)),
      height: Math.max(1, Math.round(display.bounds.height * display.scaleFactor)),
    };
    const fixtureDipWidth = Math.max(1, Math.round(FIXTURE.width / display.scaleFactor));
    const fixtureDipHeight = Math.max(1, Math.round(FIXTURE.height / display.scaleFactor));
    const fixtureBounds = {
      x: display.bounds.x + Math.min(20, Math.max(0, display.bounds.width - fixtureDipWidth)),
      y: display.bounds.y + Math.min(20, Math.max(0, display.bounds.height - fixtureDipHeight)),
      width: fixtureDipWidth,
      height: fixtureDipHeight,
    };
    const fixtureOffset = {
      x: Math.max(0, Math.round((fixtureBounds.x - display.bounds.x) * display.scaleFactor)),
      y: Math.max(0, Math.round((fixtureBounds.y - display.bounds.y) * display.scaleFactor)),
    };
    const captureRegion = {
      x: fixtureOffset.x + SAMPLE_REGION.x,
      y: fixtureOffset.y + SAMPLE_REGION.y,
      width: SAMPLE_REGION.width,
      height: SAMPLE_REGION.height,
    };
    const captureMarkerRegion = {
      x: fixtureOffset.x + MARKER.x,
      y: fixtureOffset.y + MARKER.y,
      width: MARKER.width,
      height: MARKER.height,
    };
    await window.webContents.executeJavaScript(`document.body.dataset.displayId=${JSON.stringify(String(display.id))}`);
    window.setBounds(fixtureBounds);
    if (runOptions.show) {
      window.showInactive();
      await wait(700);
    }

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: requestedPhysical.width, height: requestedPhysical.height },
      fetchWindowIcons: false,
    });
    sourceEnumerationCount += 1;
    const source = sources.find(item => String(item.display_id) === String(display.id)) || sources.find(item => item.display_id) || sources[0];
    if (!source) throw new Error('desktopCapturer returned no screen source');
    const sourceSize = source.thumbnail.getSize();
    const sourceBitmap = source.thumbnail.toBitmap();
    const expected = expectedFixture(SAMPLE_REGION);
    const screenshotRegion = sourceSize.width >= captureRegion.x + captureRegion.width && sourceSize.height >= captureRegion.y + captureRegion.height
      ? readNativeRegion(sourceBitmap, sourceSize.width, sourceSize.height, captureRegion)
      : null;
    const screenshotFixtureDiff = screenshotRegion ? comparePixels(screenshotRegion, expected) : { error: 'source thumbnail is smaller than physical fixture comparison region' };
    const expectedFeatures = Object.fromEntries(FEATURE_REGIONS.map(feature => [feature.name, expectedFixture(feature)]));
    const screenshotFeatureDiff = {};
    const screenshotFeaturePixels = {};
    for (const feature of FEATURE_REGIONS) {
      const region = offsetRegion(feature, fixtureOffset);
      if (sourceSize.width < region.x + region.width || sourceSize.height < region.y + region.height) {
        screenshotFeatureDiff[feature.name] = { error: 'source thumbnail is smaller than feature region' };
        continue;
      }
      const pixels = readNativeRegion(sourceBitmap, sourceSize.width, sourceSize.height, region);
      screenshotFeaturePixels[feature.name] = pixels;
      screenshotFeatureDiff[feature.name] = comparePixels(pixels, expectedFeatures[feature.name]);
    }

    session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
      handlerCalls += 1;
      callback({ video: source });
    });
    const streamConfig = {
      region: captureRegion,
      markerRegion: captureMarkerRegion,
      features: FEATURE_REGIONS.map(feature => ({ ...feature, region: offsetRegion(feature, fixtureOffset) })),
    };
    const start = await window.webContents.executeJavaScript(`window.__pixelProbe.start(${JSON.stringify(streamConfig)})`);
    const startedAt = performance.now();
    const interval = 1000 / runOptions.rate;
    let nextSampleAt = performance.now();
    let lastCallbackCount = 0;
    let lastSample = null;
    const streamFixture = emptyAggregate();
    const streamMarker = emptyAggregate();
    const streamVsScreenshot = emptyAggregate();
    const streamFeature = Object.fromEntries(FEATURE_REGIONS.map(feature => [feature.name, emptyAggregate()]));
    const streamVsScreenshotFeature = Object.fromEntries(FEATURE_REGIONS.map(feature => [feature.name, emptyAggregate()]));
    const markerValues = new Set();
    let markerObserved = 0;
    let markerHistoryMatches = 0;
    let markerChanges = 0;
    let previousDecodedMarker = null;
    let markerMismatch = 0;
    let pollCount = 0;
    while (performance.now() - startedAt < runOptions.duration * 1000) {
      if (windowDestroyed) throw new Error('probe window was destroyed during stream');
      const latest = await window.webContents.executeJavaScript('window.__pixelProbe.latest()');
      pollCount += 1;
      if (latest?.error) throw new Error(`renderer readback failed: ${latest.error}`);
      if (latest && latest.callbackCount > lastCallbackCount) {
        lastCallbackCount = latest.callbackCount;
        lastSample = latest;
        const fixtureDiff = comparePixels(Uint8Array.from(latest.sample.values), expected);
        addAggregate(streamFixture, fixtureDiff);
        const decoded = decodeMarker(latest.markerSample.values, latest.markerSample.width, latest.markerSample.height);
        if (decoded !== null) {
          markerObserved += 1;
          markerValues.add(decoded);
          if (previousDecodedMarker !== null && decoded !== previousDecodedMarker) markerChanges += 1;
          previousDecodedMarker = decoded;
          const generatedMarkers = Array.isArray(latest.generatedMarkers) ? latest.generatedMarkers : [];
          if (generatedMarkers.some(item => item && item.marker === decoded)) markerHistoryMatches += 1;
          addAggregate(streamMarker, comparePixels(Uint8Array.from(latest.markerSample.values), expectedMarker(decoded)));
        } else {
          markerMismatch += 1;
        }
        if (screenshotRegion && screenshotRegion.length === latest.sample.values.length) {
          addAggregate(streamVsScreenshot, comparePixels(Uint8Array.from(latest.sample.values), screenshotRegion));
        }
        for (const feature of latest.features || []) {
          const expectedFeature = expectedFeatures[feature.name];
          if (!expectedFeature || !feature.sample) continue;
          const values = Uint8Array.from(feature.sample.values);
          const diff = comparePixels(values, expectedFeature);
          if (streamFeature[feature.name]) addAggregate(streamFeature[feature.name], diff);
          const screenshotPixels = screenshotFeaturePixels[feature.name];
          if (screenshotPixels && screenshotPixels.length === values.length && streamVsScreenshotFeature[feature.name]) {
            addAggregate(streamVsScreenshotFeature[feature.name], comparePixels(values, screenshotPixels));
          }
        }
        if (latest.readyState !== 'live') throw new Error(`video track stopped during probe (${latest.readyState})`);
      }
      nextSampleAt += interval;
      const delay = nextSampleAt - performance.now();
      if (delay > 0) await wait(delay);
      else nextSampleAt = performance.now();
    }
    const finalStatus = await window.webContents.executeJavaScript('window.__pixelProbe.status()');
    if (finalStatus.stopped || finalStatus.readyState !== 'live') throw new Error(`video track stopped before probe completed (${finalStatus.readyState})`);
    const reportedSizeAgreement = sourceSize.width > 0 && sourceSize.height > 0
      && start.video.width === sourceSize.width && start.video.height === sourceSize.height
      && start.canvas.width === sourceSize.width && start.canvas.height === sourceSize.height;
    const markerExact = markerObserved > 0 && markerHistoryMatches === markerObserved && markerMismatch === 0
      && streamMarker.maxMismatchPixels === 0 && markerChanges > 0 && markerValues.size > 1;
    const markerBoundToMetadata = markerExact && lastSample?.metadata?.presentedFrames !== null;
    const screenshotExact = screenshotFixtureDiff && !screenshotFixtureDiff.error && screenshotFixtureDiff.mismatchPixels === 0;
    const streamExact = streamFixture.observations > 0 && streamFixture.maxMismatchPixels === 0;
    const streamScreenshotExact = streamVsScreenshot.observations > 0 && streamVsScreenshot.maxMismatchPixels === 0;
    const featureExact = Object.values(streamFeature).every(item => item.observations > 0 && item.maxMismatchPixels === 0);
    const featureScreenshotExact = Object.values(streamVsScreenshotFeature).every(item => item.observations > 0 && item.maxMismatchPixels === 0);
    const pixelVerificationPassed = reportedSizeAgreement && screenshotExact && streamExact && streamScreenshotExact && featureExact && featureScreenshotExact && markerBoundToMetadata;
    const cursorPoint = screen.getCursorScreenPoint();
    const readbackFormat = lastSample?.sample ? {
      pixelFormat: lastSample.sample.pixelFormat,
      colorSpace: lastSample.sample.colorSpace,
      alphaMode: lastSample.sample.alphaMode,
      rowStride: lastSample.sample.rowStride,
      rowLayout: lastSample.sample.rowLayout,
    } : null;
    const report = {
      status: pixelVerificationPassed ? 'ok' : (streamFixture.observations > 0 ? 'failed' : 'inconclusive'),
      timestamp: new Date().toISOString(),
      electron: process.versions.electron,
      requestedDurationSec: runOptions.duration,
      requestedRate: runOptions.rate,
      measuredDurationSec: (performance.now() - startedAt) / 1000,
      measuredPolls: pollCount,
      streamCallbacks: finalStatus.callbackCount,
      callbackSamplesObserved: streamFixture.observations,
      uniqueCallbackMarkers: markerValues.size,
      sourceEnumerationCount,
      sessionSourceEnumerationCount: sourceEnumerationCount,
      handlerCalls,
      sourceDisplayId: source.display_id,
      display: { id: String(display.id), dipBounds: display.bounds, scaleFactor: display.scaleFactor, requestedPhysical, sourceReportedPhysical: sourceSize },
      fixtureWindow: { dipBounds: fixtureBounds, physicalOffset: fixtureOffset, physicalSize: start.fixture ? { width: start.fixture.width, height: start.fixture.height } : null },
      sourceThumbnail: {
        width: sourceSize.width,
        height: sourceSize.height,
        format: 'BGRA8 nativeImage.toBitmap on Windows',
        alpha: 'nativeImage bitmap alpha byte preserved',
        rowStride: sourceSize.width * 4,
        rowLayout: 'top-to-bottom tightly packed rows',
        screenshotMethod: 'sole desktopCapturer source thumbnail, acquired after fixture page was loaded',
      },
      streamStart: start,
      reportedSizeAgreement,
      canvasResized: false,
      nativePixelSizeVerified: false,
      fixture: {
        name: 'complex-sdr-gradient-dark-fine-lines-rgb-patches',
        colorSpace: 'sRGB SDR',
        alpha: 255,
        physicalRegion: SAMPLE_REGION,
        markerRegion: MARKER,
        features: ['multi-axis gradient', 'dark low-level block', '1-pixel periodic fine lines', 'RGB and known-blue patches', '8-bit callback-bound marker'],
      },
      screenshotFixtureDiff,
      screenshotFeatureDiff,
      streamFixtureDiff: streamFixture,
      streamFeatureDiff: streamFeature,
      streamMarkerDiff: streamMarker,
      streamVsScreenshotDiff: streamVsScreenshot,
      streamVsScreenshotFeatureDiff: streamVsScreenshotFeature,
      videoFrameEvidence: lastSample?.videoFrame || null,
      markerEvidence: {
        status: markerExact ? 'verified' : 'inconclusive',
        observedFrames: markerObserved,
        historyMatches: markerHistoryMatches,
        decodedChanges: markerChanges,
        mismatchedFrames: markerMismatch,
        uniqueMarkers: markerValues.size,
        binding: 'marker value and marker pixel readback captured inside the same requestVideoFrameCallback callback; presentedFrames is metadata only',
      },
      supportedConstraints: start.supportedConstraints,
      capabilities: start.capabilities,
      settingsBeforeApply: start.beforeSettings,
      applyConstraints: start.applyConstraints,
      settingsAfterApply: start.afterSettings,
      mouseEvidence: {
        status: 'inconclusive',
        cursorPointObserved: cursorPoint,
        movedByProbe: false,
        reason: 'The probe does not move the user cursor and aggregate pixels cannot prove cursor exclusion.',
      },
      cursorExcluded: false,
      cursorExclusionStatus: 'inconclusive',
      pixelsPersisted: false,
      rawFormatVerified: false,
      readbackFormatVerified: Boolean(readbackFormat && readbackFormat.pixelFormat === 'RGBA8' && readbackFormat.rowStride === captureRegion.width * 4),
      readbackFormat,
      readbackFormatNote: 'Canvas ImageData format is verified for this readback path; it is not proof of the underlying decoded frame buffer format.',
      colorConversionEvidence: 'On this machine VideoFrame reports NV12 with 4:2:0-style format metadata, smpte170m primaries/transfer/matrix and fullRange=false; Canvas readback is downstream RGBA8/sRGB. This does not generalize to every Electron capture path.',
      desktopNewFramesVerified: markerExact,
      pixelVerificationPassed,
      acceptancePassed: false,
      windowVisible: runOptions.show,
      deliveryOnly: false,
      note: 'This is an isolated pixel/readback probe, not the application throughput acceptance test. The source thumbnail is retained only in memory and no pixel arrays are written to disk.',
    };
    writeJson(reportFile, report);
    console.log(JSON.stringify(report, null, 2));
    exitCode = pixelVerificationPassed ? 0 : 1;
  } catch (error) {
    if (!watchdogTimedOut) finishUnavailable(error, { sourceEnumerationCount, sessionSourceEnumerationCount: sourceEnumerationCount, handlerCalls, windowVisible: runOptions.show });
  } finally {
    clearTimeout(watchdog);
    try {
      if (window && !window.isDestroyed()) await window.webContents.executeJavaScript('window.__pixelProbe && window.__pixelProbe.stop()');
    } catch { /* best effort */ }
    try { if (window && !window.isDestroyed()) window.destroy(); } catch { /* best effort */ }
    app.exit(exitCode);
  }
}
