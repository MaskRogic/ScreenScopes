'use strict';

const assert = require('node:assert/strict');
const { analyze } = require('../analyze.js');
const { cloneAnalysis, comparisonData, mergeHistogram, isAnalysisValid, referenceSummary } = require('../reference-comparison.cjs');

const bytes = new Uint8Array([
  0, 0, 255, 255, 0, 255, 0, 255,
  255, 0, 0, 255, 255, 255, 255, 255,
]);
const a = analyze({ width: 4, height: 1, sampleWidth: 4, segments: [{ x: 0, y: 0, width: 4, height: 1 }], bytes });
const b = cloneAnalysis(a);
assert.notEqual(a, b);
assert.equal(isAnalysisValid(a), true);
assert.equal(isAnalysisValid({ ...a, sample: new Uint8ClampedArray(0) }), false);
assert.throws(() => cloneAnalysis({ ...a, hist: { R: [] } }), /格式无效/);
assert.deepEqual(Array.from(a.sample), Array.from(b.sample));
assert.deepEqual(Array.from(a.hist.R), b.hist.R);
const merged = mergeHistogram(a, b);
assert.equal(merged.R.reduce((sum, value) => sum + value, 0), a.count * 2);
const ab = comparisonData(a, b, 'AB');
assert.equal(ab.count, a.count * 2);
assert.equal(ab.comparison.a, a);
assert.equal(comparisonData(null, b, 'A'), null);
assert.equal(comparisonData(a, b, 'B'), b);
const summary = referenceSummary({ id: 'r1', name: 'fixture.png', width: 4, height: 1, analysis: a, importedAt: 'now', analysisCount: 1 });
assert.deepEqual(summary, { id: 'r1', name: 'fixture.png', width: 4, height: 1, count: 4, importedAt: 'now', analysisCount: 1 });
console.log(JSON.stringify({ status: 'ok', tests: ['clone', 'merge', 'mode-selection', 'summary'], pixelsPersisted: false }));
