'use strict';

const assert = require('node:assert/strict');
const { analyze } = require('../analyze.js');
const { compareAnalyses } = require('../reference-comparison.cjs');

function analysis(redOffset = 0) {
  const rgba = [
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255,
  ];
  rgba[0] = Math.max(0, Math.min(255, rgba[0] + redOffset));
  const bgra = new Uint8Array(rgba.length);
  for (let index = 0; index < rgba.length; index += 4) {
    bgra[index] = rgba[index + 2];
    bgra[index + 1] = rgba[index + 1];
    bgra[index + 2] = rgba[index];
    bgra[index + 3] = rgba[index + 3];
  }
  return analyze({ width: 2, height: 2, sampleWidth: 2, segments: [{ x: 0, y: 0, width: 2, height: 2 }], bytes: bgra });
}

const baseline = analysis();
const same = compareAnalyses(baseline, analysis());
assert.equal(same.passed, true);
assert.equal(same.histogramDifferentBins, 0);
assert.equal(same.sampleMismatchBytes, 0);
const negative = compareAnalyses(baseline, analysis(-1));
assert.equal(negative.passed, false);
assert.ok(negative.histogramDifferentBins > 0);
assert.ok(negative.sampleMismatchBytes > 0);
console.log(JSON.stringify({ status: 'ok', same, negative, pixelsPersisted: false }));
