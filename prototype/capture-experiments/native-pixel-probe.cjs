'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { nativeProbeExitCode } = require('./native-probe-verdict.cjs');

const reportFile = path.resolve('.cache', 'verification', 'native-pixel-probe.json');
const helperFile = path.join(__dirname, 'native-pixel-probe.ps1');
const nativeBuildFile = path.join(__dirname, 'build-native.ps1');
const reportUnavailableFile = path.resolve('.cache', 'verification', 'native-pixel-probe-unavailable.json');

if (process.versions.electron) {
  console.error('native-pixel-probe must run under Node, not Electron');
  process.exitCode = 1;
} else if (process.argv.includes('--self-check')) {
  try {
    const result = selfCheck();
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === 'ok' ? 0 : 1;
  } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
} else if (process.argv.includes('--capability') || process.argv.includes('--capture') || process.argv.includes('--list-outputs') || process.argv.includes('--window-geometry')) {
  runNativeProbe(process.argv.slice(2)).catch(error => {
    const report = unavailableReport(error);
    report.route = 'native DXGI Desktop Duplication helper';
    writeReport(report);
    console.error(JSON.stringify(report, null, 2));
    process.exitCode = 1;
  });
} else {
  runCapabilityProbe().catch(error => {
    const report = unavailableReport(error);
    writeReport(report);
    console.error(JSON.stringify(report, null, 2));
    process.exitCode = 1;
  });
}

function writeReport(report) {
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
}

function unavailableReport(error) {
  return {
    status: 'unavailable',
    timestamp: new Date().toISOString(),
    error: error?.message || String(error),
    capabilityOnly: true,
    nativeReadbackAttempted: false,
    pixelsPersisted: false,
    acceptancePassed: false,
    cursorExclusionStatus: 'inconclusive',
    cleanup: { helperProcessWaited: false, temporaryBuildStatus: 'unverified', temporaryBuildRemoved: false },
  };
}

function compareRgba(left, right) {
  if (!left || !right || left.length !== right.length || left.length % 4 !== 0) throw new Error('RGBA buffers have incompatible sizes');
  let mismatchPixels = 0;
  let maxChannelDiff = 0;
  let sumAbsDiff = 0;
  const channelMismatches = { R: 0, G: 0, B: 0, A: 0 };
  const names = ['R', 'G', 'B', 'A'];
  for (let i = 0; i < left.length; i += 4) {
    let different = false;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(left[i + channel] - right[i + channel]);
      if (delta) { channelMismatches[names[channel]] += 1; different = true; }
      maxChannelDiff = Math.max(maxChannelDiff, delta);
      sumAbsDiff += delta;
    }
    if (different) mismatchPixels += 1;
  }
  return {
    comparedPixels: left.length / 4,
    mismatchPixels,
    channelMismatches,
    maxChannelDiff,
    meanAbsDiff: left.length ? sumAbsDiff / left.length : 0,
  };
}

function readBgraRegion(bytes, sourceWidth, sourceHeight, rowPitch, region) {
  if (!(bytes instanceof Uint8Array) && !Buffer.isBuffer(bytes)) throw new Error('BGRA source is not byte data');
  if (!Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) || sourceWidth < 1 || sourceHeight < 1) throw new Error('invalid source dimensions');
  if (!Number.isSafeInteger(rowPitch) || rowPitch < sourceWidth * 4 || bytes.length < rowPitch * sourceHeight) throw new Error('invalid or truncated row pitch');
  if (!region || !Number.isSafeInteger(region.x) || !Number.isSafeInteger(region.y) || !Number.isSafeInteger(region.width) || !Number.isSafeInteger(region.height)
    || region.x < 0 || region.y < 0 || region.width < 1 || region.height < 1
    || region.x + region.width > sourceWidth || region.y + region.height > sourceHeight) throw new Error('BGRA crop is out of bounds');
  const rgba = new Uint8Array(region.width * region.height * 4);
  for (let y = 0; y < region.height; y += 1) {
    for (let x = 0; x < region.width; x += 1) {
      const source = (region.y + y) * rowPitch + (region.x + x) * 4;
      const target = (y * region.width + x) * 4;
      rgba[target] = bytes[source + 2];
      rgba[target + 1] = bytes[source + 1];
      rgba[target + 2] = bytes[source];
      rgba[target + 3] = bytes[source + 3];
    }
  }
  return rgba;
}

function maskStats(width, height, segments) {
  const mask = new Uint8Array(width * height);
  for (const segment of segments) {
    if (segment.x < 0 || segment.y < 0 || segment.x + segment.width > width || segment.y + segment.height > height) throw new Error('mask segment out of bounds');
    for (let y = segment.y; y < segment.y + segment.height; y += 1) for (let x = segment.x; x < segment.x + segment.width; x += 1) mask[y * width + x] = 1;
  }
  let validPixels = 0;
  for (const value of mask) validPixels += value;
  return { width, height, validPixels, invalidPixels: width * height - validPixels };
}

function selfCheck() {
  const width = 4;
  const height = 3;
  const rowPitch = 24;
  const bgra = Buffer.alloc(rowPitch * height, 0);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const i = y * rowPitch + x * 4;
    bgra[i] = 10 + x;
    bgra[i + 1] = 20 + y;
    bgra[i + 2] = 30 + x + y;
    bgra[i + 3] = 255;
  }
  const crop = readBgraRegion(bgra, width, height, rowPitch, { x: 1, y: 1, width: 2, height: 2 });
  const same = compareRgba(crop, crop);
  const altered = Uint8Array.from(crop);
  altered[0] += 1;
  const negative = compareRgba(crop, altered);
  const mask = maskStats(13, 32, [{ x: 0, y: 0, width: 5, height: 32 }, { x: 8, y: 0, width: 5, height: 32 }]);
  if (same.mismatchPixels !== 0 || negative.mismatchPixels !== 1 || negative.channelMismatches.R !== 1 || negative.channelMismatches.G !== 0 || negative.channelMismatches.B !== 0 || negative.channelMismatches.A !== 0) throw new Error('native pixel diff self-check failed');
  if (mask.validPixels !== 320 || mask.invalidPixels !== 96) throw new Error('native gap mask self-check failed');
  return {
    status: 'ok',
    selfCheck: true,
    tests: { bgraToRgba: true, rowPitch: rowPitch, crop: true, alpha: true, gapMask: mask, negativeControl: negative },
    pixelsPersisted: false,
  };
}

async function runCapabilityProbe() {
  const self = selfCheck();
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperFile,
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, 20000);
  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  clearTimeout(timer);
  let helper;
  try { helper = JSON.parse(stdout.trim()); } catch (error) {
    throw new Error(`native capability helper returned invalid JSON (exit=${exitCode}, timeout=${timedOut}, stderr=${stderr.trim()}, stdout=${stdout.trim()}, parse=${error.message})`);
  }
  const report = {
    ...helper,
    status: helper.status || 'inconclusive',
    timestamp: new Date().toISOString(),
    route: 'native WGC/DXGI capability probe; no frame acquisition',
    selfCheck: self,
    fixture: {
      name: 'complex-sdr-gradient-dark-fine-lines-rgb-patches',
      generatedInMemoryOnly: true,
      plannedLocalRegion: { width: 320, height: 224 },
      plannedFeatures: ['dark interior', 'gradient interior', 'fine lines', 'green patch', 'known-blue patch'],
      captureComparisonPerformed: false,
    },
    nativeReadbackAttempted: false,
    rawFormatVerified: helper.rawFormatVerified === true,
    rowPitchVerified: helper.rowPitchVerified === true,
    alphaVerified: helper.alphaVerified === true,
    physicalSizeVerified: helper.physicalSizeVerified === true,
    cursorExcluded: false,
    cursorExclusionStatus: 'inconclusive',
    pixelsPersisted: false,
    acceptancePassed: false,
    cleanup: { helperProcessWaited: true, temporaryBuildStatus: 'not-created', temporaryBuildRemoved: true },
    helperStderr: stderr.trim() || null,
  };
  writeReport(report);
  fs.mkdirSync(path.dirname(reportUnavailableFile), { recursive: true });
  fs.writeFileSync(reportUnavailableFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.nativeReadbackAttempted && report.acceptancePassed ? 0 : 1;
}

async function runNativeProbe(args) {
  const mode = args.includes('--window-geometry') ? 'window-geometry' : (args.includes('--list-outputs') ? 'list-outputs' : (args.includes('--capture') ? 'capture' : 'capability'));
  const windowHandle = readStringArg(args, '--window-handle', null);
  const windowProcessId = readIntegerArg(args, '--window-process-id', 0);
  if (mode === 'window-geometry' && (!windowHandle || !/^[0-9]+$/.test(windowHandle) || !windowProcessId)) {
    throw new Error('window geometry requires a decimal --window-handle and positive --window-process-id');
  }
  const adapterIndex = readIntegerArg(args, '--adapter-index', 0);
  const outputIndex = readIntegerArg(args, '--output-index', 0);
  const adapterVendorId = readIntegerArg(args, '--adapter-vendor-id', 0);
  const adapterDeviceId = readIntegerArg(args, '--adapter-device-id', 0);
  if ((adapterVendorId === 0) !== (adapterDeviceId === 0)) throw new Error('--adapter-vendor-id and --adapter-device-id must be supplied together');
  const outputDeviceName = readStringArg(args, '--output-device-name', null);
  const allowIndexFallback = args.includes('--allow-index-fallback');
  if (allowIndexFallback && (!args.includes('--adapter-index') || !args.includes('--output-index'))) {
    throw new Error('--allow-index-fallback requires explicit --adapter-index and --output-index');
  }
  const timeoutMs = readIntegerArg(args, '--timeout-ms', 3000);
  if (timeoutMs > 30000) throw new Error('--timeout-ms must not exceed 30000');
  const helperProcessTimeoutMs = 60000;
  const readbackMeta = args.includes('--readback-meta');
  const regionValues = readIntegerTuple(args, '--region', 4);
  const fixtureOffsetValues = readIntegerTuple(args, '--fixture-offset', 2);
  const fixtureSizeValues = readIntegerTuple(args, '--fixture-size', 2);
  const compareFixture = args.includes('--compare-fixture');
  const fixturePattern = readStringArg(args, '--fixture-pattern', 'complex');
  if (!['complex', 'gradient', 'flat-gray', 'flat-red', 'flat-green', 'flat-blue'].includes(fixturePattern)) throw new Error('invalid --fixture-pattern');
  const diagnoseFixtureOffsets = args.includes('--diagnose-fixture-offsets');
  const region = regionValues ? {
    x: regionValues[0], y: regionValues[1], width: regionValues[2], height: regionValues[3],
  } : null;
  const fixtureOffset = fixtureOffsetValues ? {
    x: fixtureOffsetValues[0], y: fixtureOffsetValues[1],
  } : { x: 0, y: 0 };
  const fixtureSize = fixtureSizeValues ? {
    width: fixtureSizeValues[0], height: fixtureSizeValues[1],
  } : { width: 512, height: 320 };
  if (fixtureSize.width < 1 || fixtureSize.height < 1) throw new Error('invalid --fixture-size dimensions');
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', nativeBuildFile,
    '-Mode', mode,
    '-TimeoutMs', String(timeoutMs),
    ...(mode === 'window-geometry' ? ['-WindowHandle', windowHandle, '-WindowProcessId', String(windowProcessId)] : []),
    ...(args.includes('--adapter-index') ? ['-AdapterIndex', String(adapterIndex)] : []),
    ...(args.includes('--output-index') ? ['-OutputIndex', String(outputIndex)] : []),
    ...(outputDeviceName !== null ? ['-OutputDeviceName', outputDeviceName] : []),
    ...(adapterVendorId ? ['-AdapterVendorId', String(adapterVendorId), '-AdapterDeviceId', String(adapterDeviceId)] : []),
    ...(allowIndexFallback ? ['-AllowIndexFallback'] : []),
    ...(mode === 'list-outputs' ? ['-ListOutputs'] : []),
    ...(region ? ['-RegionX', String(region.x), '-RegionY', String(region.y), '-RegionWidth', String(region.width), '-RegionHeight', String(region.height)] : []),
    ...(fixtureOffsetValues ? ['-FixtureOffsetX', String(fixtureOffset.x), '-FixtureOffsetY', String(fixtureOffset.y)] : []),
    ...(fixtureSizeValues ? ['-FixtureWidth', String(fixtureSize.width), '-FixtureHeight', String(fixtureSize.height)] : []),
    ...(compareFixture ? ['-CompareFixture'] : []),
    ...(fixturePattern !== 'complex' ? ['-FixturePattern', fixturePattern] : []),
     ...(diagnoseFixtureOffsets ? ['-DiagnoseFixtureOffsets'] : []),
    ...(mode === 'capture' ? ['-CaptureFrame'] : []),
    ...(readbackMeta ? ['-ReadbackMeta'] : []),
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, helperProcessTimeoutMs);
  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  clearTimeout(timer);
  let helper;
  try { helper = JSON.parse(stdout.trim()); } catch (error) {
    throw new Error(`native DXGI helper returned invalid JSON (exit=${exitCode}, timeout=${timedOut}, stderr=${stderr.trim()}, stdout=${stdout.trim()}, parse=${error.message})`);
  }
  const rawFormatVerified = helper.rawFormatVerified === true;
  const rowPitchVerified = helper.rowPitchVerified === true;
  const alphaVerified = helper.alphaVerified === true;
  const physicalSizeVerified = helper.physicalSizeVerified === true;
  const comparison = helper.fixtureComparison;
  const comparisonRegion = helper.region || region;
  const expectedPixels = comparisonRegion && Number.isSafeInteger(comparisonRegion.width) && Number.isSafeInteger(comparisonRegion.height)
    ? comparisonRegion.width * comparisonRegion.height : 0;
  const skippedPixels = Number.isSafeInteger(comparison?.skippedPixels) ? comparison.skippedPixels : 0;
  const expectedComparedPixels = expectedPixels - skippedPixels;
  const fixturePassed = compareFixture
    && rawFormatVerified
    && rowPitchVerified
    && physicalSizeVerified
    && comparison
    && skippedPixels >= 0
    && expectedComparedPixels > 0
    && comparison.comparedPixels > 0
    && comparison.comparedPixels === expectedComparedPixels
    && comparison.expectedOutOfBoundsPixels === 0
    && comparison.pointerInsideRegion !== true
    && comparison.mismatchPixels === 0;
  const cursorExclusionStatus = helper.cursorExclusionStatus || 'not-composited-by-helper; pixel exclusion unverified';
  const buildCleanup = helper.buildCleanup;
  const temporaryBuildStatus = buildCleanup?.status || 'unverified';
  const report = {
    ...helper,
    timestamp: new Date().toISOString(),
    route: 'native DXGI Desktop Duplication helper',
    nativeProbeArgs: {
      mode,
      windowProcessId: mode === 'window-geometry' ? windowProcessId : null,
      adapterIndex: args.includes('--adapter-index') ? adapterIndex : null,
      outputIndex: args.includes('--output-index') ? outputIndex : null,
      adapterVendorId: adapterVendorId || null,
      adapterDeviceId: adapterDeviceId || null,
      outputDeviceName,
      allowIndexFallback,
      timeoutMs,
      helperProcessTimeoutMs,
      readbackMeta,
      region,
      fixtureOffset,
      fixtureSize,
      compareFixture,
       diagnoseFixtureOffsets,
      reportFile,
    },
    selectionBasis: helper.selectionBasis || 'none',
    selectionRequest: helper.selectionRequest || {
      outputDeviceName, adapterVendorId, adapterDeviceId, adapterIndex, outputIndex, allowIndexFallback,
    },
    selectedOutput: helper.output ? {
      adapterIndex: helper.adapterIndex ?? null,
      outputIndex: helper.outputIndex ?? null,
      adapter: helper.adapter || null,
      output: helper.output,
    } : null,
    selfCheck: selfCheck(),
    rawFormatVerified,
    rowPitchVerified,
    alphaVerified,
    physicalSizeVerified,
    fixturePassed: Boolean(fixturePassed),
    pointerCompositedByHelper: helper.pointerCompositedByHelper === true,
    cursorExcluded: false,
    cursorExclusionStatus,
    pixelsPersisted: false,
    acceptancePassed: false,
    cleanup: {
      helperProcessWaited: true,
      temporaryBuildStatus,
      temporaryBuildRemoved: temporaryBuildStatus === 'verified' && buildCleanup?.removed === true,
      temporaryBuildError: buildCleanup?.error || null,
    },
    helperStderr: stderr.trim() || null,
  };
  writeReport(report);
  fs.mkdirSync(path.dirname(reportUnavailableFile), { recursive: true });
  fs.writeFileSync(reportUnavailableFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = nativeProbeExitCode(mode, report, exitCode, timedOut);
}

function readIntegerArg(args, name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(args[index + 1]);
  if (!Number.isInteger(value) || value < 0) throw new Error(`invalid ${name} value`);
  return value;
}

function readStringArg(args, name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) throw new Error(`invalid ${name} value`);
  return value;
}

function readIntegerTuple(args, name, count) {
  const index = args.indexOf(name);
  if (index < 0) return null;
  if (index + count >= args.length) throw new Error(`invalid ${name} value count`);
  const values = [];
  for (let offset = 1; offset <= count; offset += 1) {
    const value = Number(args[index + offset]);
    if (!Number.isInteger(value) || value < 0) throw new Error(`invalid ${name} value`);
    values.push(value);
  }
  if (name === '--region' && (values[2] < 1 || values[3] < 1)) throw new Error('invalid --region dimensions');
  return values;
}
