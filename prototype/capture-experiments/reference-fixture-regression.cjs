'use strict';

// Verifies the generated 08 fixture against stable reference statistics.
// The PNG decoder deliberately converts RGBA file bytes to the analyzer's BGRA contract.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { analyze } = require('../analyze.js');
const { histogramStats } = require('../chart-statistics.cjs');

function decodeGeneratedPng(file) {
  const bytes = fs.readFileSync(file);
  assert.deepEqual(Array.from(bytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  let offset = 8; let width; let height; const idat = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset); const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length); offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      assert.equal(data[8], 8); assert.equal(data[9], 6);
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  const scanlineWidth = width * 4; const raw = zlib.inflateSync(Buffer.concat(idat));
  const bgra = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const source = y * (scanlineWidth + 1); assert.equal(raw[source], 0, 'fixture rows must use filter 0');
    for (let x = 0; x < width; x += 1) {
      const rgba = source + 1 + x * 4; const target = (y * width + x) * 4;
      bgra[target] = raw[rgba + 2]; bgra[target + 1] = raw[rgba + 1];
      bgra[target + 2] = raw[rgba]; bgra[target + 3] = raw[rgba + 3];
    }
  }
  return { width, height, bgra };
}

const root = path.resolve(__dirname, '..', '..');
const fixture = decodeGeneratedPng(path.join(root, 'Assets', 'ReferenceFixtures', '08-complex-fixture.png'));
const analysis = analyze({
  width: fixture.width,
  height: fixture.height,
  sampleWidth: 320,
  segments: [{ x: 0, y: 0, width: fixture.width, height: fixture.height }],
  bytes: fixture.bgra,
  includeRgba: false,
});
const color = histogramStats(analysis.hist.RGB);
const luma = histogramStats(analysis.hist.LUMA);
assert.equal(analysis.count, 589824);
assert.equal(color.count, 1769472);
assert.equal(luma.count, 589824);
for (const [actual, expected] of [[color.mean, 137.443488], [color.median, 139], [color.sd, 87.132138], [luma.mean, 127.512672], [luma.median, 128], [luma.sd, 62.748478]]) {
  assert.ok(Math.abs(actual - expected) < 1e-5, `unexpected statistic ${actual} != ${expected}`);
}
console.log(JSON.stringify({
  status: 'ok', fixture: '08-complex-fixture.png', dimensions: `${fixture.width}x${fixture.height}`,
  color: { mean: color.mean, median: color.median, standardDeviation: color.sd, count: color.count },
  luma: { mean: luma.mean, median: luma.median, standardDeviation: luma.sd, count: luma.count },
  byteOrder: 'RGBA PNG decoded to analyzer BGRA', pixelsPersisted: false,
}));
