'use strict';

const assert = require('node:assert/strict');
const { rgbToScopePoint, waveformPoint, histogramPeak } = require('../chart-projection.cjs');

const red = rgbToScopePoint(255, 0, 0);
const blue = rgbToScopePoint(0, 0, 255);
const gray = rgbToScopePoint(128, 128, 128);
assert.ok(Math.abs(red.x - 160) < 1 && red.y < 20, 'red must stay on the red axis');
assert.ok(blue.x < 40 && blue.y > 230, 'blue must stay on the blue axis');
assert.equal(gray.saturation, 0);
assert.equal(gray.x, 160);
assert.equal(gray.y, 160);
assert.deepEqual(waveformPoint(0, 320, 0), { x: 0, y: 160 });
assert.deepEqual(waveformPoint(319, 320, 255), { x: 319, y: 0 });
assert.equal(histogramPeak([{ R: [0, 3], G: [0, 5] }, { R: [0, 7], G: [0, 2] }], ['R', 'G']), 7);
console.log(JSON.stringify({ status: 'ok', red, blue, gray, horizontalMapping: true, proportionalHistogram: true, pixelsPersisted: false }));
