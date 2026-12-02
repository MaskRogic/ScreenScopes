'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { adjustSelectionRect, normalizeSelectionRect, sameRect, virtualBounds } = require('../selection-adjustment.cjs');
const { CAPTURE_SOURCES, LIFECYCLES, createProductState, transition } = require('../product-state.cjs');

const indexSource = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const rendererSource = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
for (const field of ['x', 'y', 'width', 'height']) assert.match(indexSource, new RegExp(`id="selection-${field}"`));
assert.match(rendererSource, /command\('adjust-selection',rect\)/, 'selection UI must call the main adjustment command');

const monitors = [
  { x: -1920, y: 0, width: 1920, height: 1080 },
  { x: 0, y: -120, width: 2560, height: 1440 },
];
const initial = { x: 100, y: 200, width: 640, height: 480 };
const commandPayload = { x: 104, y: 196, width: 640, height: 480 };
const adjusted = adjustSelectionRect(initial, commandPayload, monitors);
assert.deepEqual(adjusted, commandPayload, 'adjust-selection command payload must update physical rect');
assert.equal(sameRect(adjusted, initial), false);

let state = createProductState({
  lifecycle: LIFECYCLES.RUNNING,
  source: CAPTURE_SOURCES.SCREEN,
  rect: initial,
  captureIntent: 'running',
});
const beforeGeneration = state.generation;
state = transition(state, { type: 'SELECT_RECT', rect: adjusted });
assert.equal(state.source, CAPTURE_SOURCES.SCREEN, 'rect adjustment must keep screen source');
assert.equal(state.generation, beforeGeneration + 1, 'rect adjustment must invalidate the old generation');
assert.equal(state.captureIntent, 'running', 'rect adjustment must keep running intent');

const bounds = virtualBounds(monitors);
assert.deepEqual(bounds, { left: -1920, top: -120, right: 2560, bottom: 1320 });
assert.deepEqual(
  normalizeSelectionRect({ x: 10000, y: -10000, width: 99999, height: 99999 }, monitors),
  { x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top },
  'numeric edits must clamp to the virtual desktop boundary',
);
assert.throws(() => adjustSelectionRect(initial, { width: 0 }, monitors), /正整数/);
assert.throws(() => adjustSelectionRect(initial, { x: 1.5 }, monitors), /必须是整数/);
assert.throws(() => adjustSelectionRect(initial, { width: Number.MAX_SAFE_INTEGER + 1 }, monitors), /必须是整数/);

console.log(JSON.stringify({
  status: 'ok',
  command: 'adjust-selection',
  generationInvalidated: true,
  sourcePreserved: state.source,
  boundary: bounds,
  pixelsPersisted: false,
}));
