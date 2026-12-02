'use strict';

const assert = require('node:assert/strict');
const { analyze } = require('../analyze.js');
const { intersectSegments } = require('./capture-geometry.cjs');

if (process.versions.electron) throw new Error('resident-accuracy-boundary-regression must run under Node');

const monitors = [
  { x: -1920, y: 100, width: 1600, height: 900, device: 'DISPLAY1', scaleFactor: 1.25 },
  { x: 0, y: 0, width: 1600, height: 1200, device: 'DISPLAY2', scaleFactor: 1.5 },
  { x: 1720, y: 200, width: 1920, height: 1080, device: 'DISPLAY3', scaleFactor: 1 },
];
const rect = { x: -400, y: 50, width: 2200, height: 1000 };
const segments = intersectSegments(rect, monitors);
const expectedSegments = [
  { x: 0, y: 50, width: 80, height: 900, device: 'DISPLAY1' },
  { x: 400, y: 0, width: 1600, height: 1000, device: 'DISPLAY2' },
  { x: 2120, y: 150, width: 80, height: 850, device: 'DISPLAY3' },
];
assert.deepEqual(segments, expectedSegments, 'physical monitor intersections must preserve negative coordinates and gaps');
assert.equal(new Set(monitors.map(monitor => monitor.scaleFactor)).size, 3, 'fixture must include mixed DPI metadata');
assert.ok(rect.x < 0, 'fixture must include a negative desktop coordinate');

function mod256(value) {
  return ((value % 256) + 256) % 256;
}

function pixelAt(x, y) {
  return {
    r: mod256(x * 17 + y * 3 + 11),
    g: mod256(x * 5 + y * 29 + 37),
    b: mod256(x * 31 + y * 7 + 73),
  };
}

function makeFrame(invalidByte) {
  const bytes = Buffer.alloc(rect.width * rect.height * 4, invalidByte);
  for (const segment of segments) {
    for (let y = segment.y; y < segment.y + segment.height; y += 1) {
      for (let x = segment.x; x < segment.x + segment.width; x += 1) {
        const color = pixelAt(rect.x + x, rect.y + y);
        const index = (y * rect.width + x) * 4;
        bytes[index] = color.b;
        bytes[index + 1] = color.g;
        bytes[index + 2] = color.r;
        bytes[index + 3] = 255;
      }
    }
  }
  return bytes;
}

function expectedAnalysis() {
  const hist = {
    R: new Uint32Array(256),
    G: new Uint32Array(256),
    B: new Uint32Array(256),
    LUMA: new Uint32Array(256),
    RGB: new Uint32Array(256),
  };
  let count = 0;
  for (const segment of segments) {
    for (let y = segment.y; y < segment.y + segment.height; y += 1) {
      for (let x = segment.x; x < segment.x + segment.width; x += 1) {
        const { r, g, b } = pixelAt(rect.x + x, rect.y + y);
        hist.R[r] += 1;
        hist.G[g] += 1;
        hist.B[b] += 1;
        hist.LUMA[Math.floor(0.2126 * r + 0.7152 * g + 0.0722 * b)] += 1;
        count += 1;
      }
    }
  }
  for (let index = 0; index < 256; index += 1) hist.RGB[index] = hist.R[index] + hist.G[index] + hist.B[index];
  return { count, hist };
}

function analyzeFrame(bytes) {
  return analyze({
    width: rect.width,
    height: rect.height,
    bytes,
    segments,
    sampleWidth: 320,
  });
}

function sampleNearest(sw, sh, sx, sy) {
  const px = (sx + 0.5) * rect.width / sw - 0.5;
  const py = (sy + 0.5) * rect.height / sh - 0.5;
  return {
    x: Math.max(0, Math.min(rect.width - 1, Math.round(px))),
    y: Math.max(0, Math.min(rect.height - 1, Math.round(py))),
  };
}

function isValidPixel(x, y) {
  return segments.some(segment => x >= segment.x && x < segment.x + segment.width
    && y >= segment.y && y < segment.y + segment.height);
}

function isBetweenFirstTwoOutputs(x, y) {
  const first = segments[0];
  const second = segments[1];
  return x >= first.x + first.width && x < second.x
    && y >= Math.max(first.y, second.y)
    && y < Math.min(first.y + first.height, second.y + second.height);
}

const expected = expectedAnalysis();
const baselineBytes = makeFrame(0);
const contaminatedBytes = makeFrame(255);
const baseline = analyzeFrame(baselineBytes);
const contaminated = analyzeFrame(contaminatedBytes);
assert.equal(baseline.count, expected.count, 'analysis count must equal the union of physical output segments');
assert.equal(baseline.invalid, rect.width * rect.height - expected.count, 'gap and off-monitor pixels must remain invalid');
assert.equal(baseline.sw, 320, 'sample width must remain fixed at 320');
assert.equal(baseline.sh, Math.floor(rect.height * 320 / rect.width), 'sample height must preserve region aspect ratio');
for (const channel of ['R', 'G', 'B', 'LUMA', 'RGB']) {
  assert.deepEqual(Array.from(baseline.hist[channel]), Array.from(expected.hist[channel]), `${channel} histogram must use only valid pixels`);
  assert.deepEqual(Array.from(contaminated.hist[channel]), Array.from(baseline.hist[channel]), `${channel} histogram must ignore gap bytes`);
}
assert.deepEqual(Array.from(contaminated.rgba), Array.from(baseline.rgba), 'invalid pixel bytes must not enter the RGBA analysis buffer');
assert.deepEqual(Array.from(contaminated.sample), Array.from(baseline.sample), 'invalid pixel bytes must not affect 320-wide sampling');

let gapSample = null;
let validSample = null;
for (let sy = 0; sy < baseline.sh && (!gapSample || !validSample); sy += 1) {
  for (let sx = 0; sx < baseline.sw && (!gapSample || !validSample); sx += 1) {
    const nearest = sampleNearest(baseline.sw, baseline.sh, sx, sy);
    const sampleIndex = (sy * baseline.sw + sx) * 4;
    if (!gapSample && isBetweenFirstTwoOutputs(nearest.x, nearest.y)) gapSample = { sx, sy, sampleIndex, nearest };
    if (!validSample && isValidPixel(nearest.x, nearest.y) && baseline.sample[sampleIndex + 3] === 255) {
      validSample = { sx, sy, sampleIndex, nearest };
    }
  }
}
assert.ok(gapSample, 'the mixed monitor fixture must expose a sample column in a physical gap');
assert.equal(baseline.sample[gapSample.sampleIndex + 3], 0, 'gap sample must remain transparent/empty at its horizontal position');
assert.ok(validSample, 'the mixed monitor fixture must expose a valid sample column');

const alteredBytes = Buffer.from(baselineBytes);
const alteredIndex = (segments[0].y * rect.width + segments[0].x) * 4;
const originalRed = alteredBytes[alteredIndex + 2];
alteredBytes[alteredIndex + 2] = (originalRed + 1) & 255;
const altered = analyzeFrame(alteredBytes);
assert.equal(altered.count, baseline.count, 'a valid pixel change must not alter the mask count');
assert.deepEqual(Array.from(altered.hist.G), Array.from(baseline.hist.G), 'negative control must change only red data');
assert.deepEqual(Array.from(altered.hist.B), Array.from(baseline.hist.B), 'negative control must change only red data');
assert.equal(Array.from(altered.hist.R).filter((value, index) => value !== baseline.hist.R[index]).length, 2, 'one red pixel change must move two red histogram bins');

assert.deepEqual(intersectSegments({ x: -320, y: 100, width: 1, height: 1 }, monitors), [], 'a rectangle starting at a monitor right edge must not include that monitor');
assert.deepEqual(intersectSegments({ x: 0, y: 0, width: 1, height: 1 }, monitors), [{ x: 0, y: 0, width: 1, height: 1, device: 'DISPLAY2' }], 'a rectangle at the next monitor left edge must include that monitor');
assert.deepEqual(intersectSegments({ x: 1600, y: 200, width: 120, height: 1 }, monitors), [], 'a rectangle entirely in a display gap must have no valid segment');
assert.throws(() => intersectSegments({ x: 0, y: 0, width: 0, height: 1 }, monitors), /positive width/);

console.log(JSON.stringify({
  status: 'ok',
  test: 'resident-accuracy-boundary',
  geometry: {
    region: rect,
    monitors,
    segments,
    validPixels: baseline.count,
    invalidPixels: baseline.invalid,
    mixedDpi: true,
    negativeCoordinates: true,
    gapSample,
    validSample,
  },
  accuracy: {
    histogram256: true,
    invalidBytesMasked: true,
    sampleWidth: baseline.sw,
    sampleHeight: baseline.sh,
    negativeControl: { changedRedBins: 2, passed: true },
  },
  windowsCreated: false,
  osInputUsed: false,
  pixelsPersisted: false,
}));
