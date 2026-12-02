'use strict';

const assert = require('node:assert/strict');
const { applyLayoutMode, createLayout, LAYOUT_MODES } = require('../layout-state.cjs');
const { histogramScale, normalizedHistogramHeight } = require('../chart-projection.js');

const split = applyLayoutMode(createLayout(), LAYOUT_MODES.SPLIT);
assert.deepEqual(split.dock.order, ['histogram', 'vectorscope', 'waveform']);
assert.equal(split.windows.panel.visible, true, 'main control window remains available in split mode');
for (const id of split.dock.order) assert.equal(split.windows[id].visible, false, `${id} starts docked`);

const screen = { count: 1000, hist: { LUMA: Array(256).fill(0) } };
const reference = { count: 2000, hist: { LUMA: Array(256).fill(0) } };
screen.hist.LUMA[64] = 500;
reference.hist.LUMA[64] = 1000;
assert.equal(histogramScale(screen, 'LUMA'), 500 * 1.1);
assert.equal(histogramScale(reference, 'LUMA'), 1000 * 1.1);
assert.equal(normalizedHistogramHeight(screen, 'LUMA', 64), normalizedHistogramHeight(reference, 'LUMA', 64), 'same distribution at different resolutions has the same automatic height');

console.log(JSON.stringify({ status: 'ok', dock: true, referenceAutoHistogramAxis: true }));
