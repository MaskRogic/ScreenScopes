'use strict';

const assert = require('node:assert/strict');
const { histogramStats } = require('../chart-statistics.cjs');

const gray = new Uint32Array(256);
for (const value of [0, 32, 64, 96, 128, 159, 223, 254]) gray[value] = 73728;
const ramp = new Uint32Array(256);
ramp[127] = 2; ramp[128] = 2;
assert.equal(histogramStats(gray).mean, 119.5);
assert.equal(histogramStats(gray).median, 96);
assert.equal(Number(histogramStats(gray).sd.toFixed(2)), 83.67);
assert.equal(histogramStats(ramp).median, 127);
console.log(JSON.stringify({ status: 'ok', referenceMedianRule: 'lower-middle-for-even-counts', grayMedian: histogramStats(gray).median, pixelsPersisted: false }));
