'use strict';

const assert = require('node:assert/strict');
const {
  LAYOUT_MODES,
  DEFAULT_WINDOW_SIZES,
  applyLayoutAction,
  applyLayoutMode,
  createLayout,
  deserializeLayout,
  isOnScreen,
  normalizeStartupWindowSizes,
  recoverLayout,
  recoverWindowBounds,
  serializeLayout,
} = require('../layout-state.cjs');

const displays = [
  { id: 'DISPLAY2', primary: true, workArea: { x: 0, y: 0, width: 2560, height: 1400 } },
  { id: 'DISPLAY1', primary: false, workArea: { x: -1280, y: 0, width: 1280, height: 720 } },
];
const saved = createLayout({ mode: LAYOUT_MODES.SPLIT, windows: { panel: { bounds: { x: -1200, y: 30, width: 640, height: 500 }, visible: true, alwaysOnTop: true } } });
assert.equal(saved.selectionIndependent, true);
assert.equal(isOnScreen(saved.windows.panel.bounds, displays), true);
assert.deepEqual(recoverWindowBounds(saved.windows.panel.bounds, displays), saved.windows.panel.bounds);
const lost = recoverWindowBounds({ x: 9000, y: 9000, width: 640, height: 500 }, displays);
assert.equal(isOnScreen(lost, displays), true);
assert.equal(lost.width, 640);
assert.throws(() => createLayout({ mode: 'invalid' }), /schema/);

const serialized = serializeLayout(saved);
assert.match(serialized, /"schemaVersion":1/);
const loaded = deserializeLayout(serialized);
assert.deepEqual(loaded, saved);
assert.deepEqual(deserializeLayout(Buffer.from(serialized)), saved);
assert.throws(() => deserializeLayout('{bad json'), /JSON/);
assert.throws(() => deserializeLayout(JSON.stringify({ ...saved, schemaVersion: 2 })), /schema/);
assert.throws(() => deserializeLayout(JSON.stringify({ ...saved, selectionIndependent: false })), /独立/);

const split = createLayout({
  mode: LAYOUT_MODES.SPLIT,
  windows: {
    panel: { bounds: { x: 9000, y: 9000, width: 640, height: 500 }, visible: true, alwaysOnTop: true },
    histogram: { bounds: { x: -1200, y: 30, width: 640, height: 500 }, visible: true, alwaysOnTop: false },
    vectorscope: { bounds: null, visible: false, alwaysOnTop: true },
  },
});
const recovered = recoverLayout(split, displays, {
  panel: { x: 100, y: 100, width: 640, height: 500 },
  vectorscope: { x: 200, y: 200, width: 640, height: 500 },
});
assert.equal(recovered.mode, LAYOUT_MODES.SPLIT);
assert.equal(isOnScreen(recovered.windows.panel.bounds, displays), true);
assert.deepEqual(recovered.windows.histogram.bounds, split.windows.histogram.bounds);
assert.equal(recovered.windows.vectorscope.visible, false);
assert.equal(isOnScreen(recovered.windows.vectorscope.bounds, displays), true);
assert.equal(recovered.windows.waveform, undefined);
assert.equal(recovered.selectionIndependent, true);

const compactPersisted = createLayout({ windows: { panel: {
  bounds: { x: 140, y: 110, width: 640, height: 184 },
  expandedBounds: { x: 140, y: 110, width: 720, height: 560 },
  visible: true,
  alwaysOnTop: true,
} } });
assert.deepEqual(compactPersisted.windows.panel.expandedBounds, { x: 140, y: 110, width: 720, height: 560 });
const legacyPanel = deserializeLayout(JSON.stringify({
  schemaVersion: 1, mode: 'combined', selectionIndependent: true,
  windows: { panel: { bounds: { x: 30, y: 40, width: 640, height: 500 }, visible: true, alwaysOnTop: true } },
}));
assert.deepEqual(legacyPanel.windows.panel.expandedBounds, legacyPanel.windows.panel.bounds, 'legacy layouts derive expanded panel bounds');
const compactRecovered = recoverLayout(compactPersisted, displays);
assert.deepEqual(compactRecovered.windows.panel.expandedBounds, compactPersisted.windows.panel.expandedBounds, 'restart recovery preserves expanded dimensions');
assert.deepEqual(deserializeLayout(serializeLayout(compactPersisted)), compactPersisted, 'expanded bounds round-trip in layout schema v1');
const custom = createLayout({ windows: {
  panel: { bounds: { x: 40, y: 50, width: 940, height: 720 }, expandedBounds: { x: 40, y: 50, width: 1100, height: 850 }, alwaysOnTop: false },
  histogram: { bounds: { x: -600, y: 120, width: 180, height: 100 }, miniBounds: { x: 20, y: 30, width: 36, height: 36 }, detached: true, minimized: true, visible: false, alwaysOnTop: false },
  vectorscope: { bounds: { x: 240, y: 80, width: 900, height: 850 } },
  waveform: { bounds: null },
} });
const normalized = normalizeStartupWindowSizes(custom);
for (const id of ['panel', 'histogram', 'vectorscope']) {
  assert.deepEqual(normalized.windows[id].bounds, { ...custom.windows[id].bounds, ...DEFAULT_WINDOW_SIZES[id] });
  for (const key of ['visible', 'detached', 'minimized', 'alwaysOnTop', 'miniBounds']) assert.deepEqual(normalized.windows[id][key], custom.windows[id][key], `startup retains ${id} ${key}`);
}
assert.deepEqual(normalized.windows.panel.expandedBounds, { ...custom.windows.panel.expandedBounds, ...DEFAULT_WINDOW_SIZES.panel });
assert.equal(normalized.windows.waveform.bounds, null, 'missing bounds retain fallback semantics');
assert.deepEqual(deserializeLayout(serializeLayout(custom)), custom, 'explicit deserialization does not normalize imported dimensions');
assert.equal(custom.windows.histogram.bounds.width, 180, 'startup normalization does not mutate its input');

const combined = applyLayoutMode(loaded, LAYOUT_MODES.COMBINED);
assert.equal(combined.windows.panel.visible, true);
assert.equal(combined.windows.histogram.visible, false);
assert.deepEqual(['histogram', 'vectorscope', 'waveform'].map(id => combined.windows[id].detached), [false, false, false]);
assert.deepEqual(['histogram', 'vectorscope', 'waveform'].map(id => combined.windows[id].minimized), [false, false, false]);
const splitMode = applyLayoutMode(combined, LAYOUT_MODES.SPLIT);
assert.equal(splitMode.windows.panel.visible, true);
assert.deepEqual(['histogram', 'vectorscope', 'waveform'].map(id => splitMode.windows[id].visible), [false, false, false]);
assert.deepEqual(['histogram', 'vectorscope', 'waveform'].map(id => splitMode.windows[id].detached), [false, false, false]);
assert.equal(splitMode.selectionIndependent, true);

const splitAll = applyLayoutAction(createLayout({ windows: {
  histogram: { visible: false, alwaysOnTop: false },
  vectorscope: { visible: false, alwaysOnTop: true },
  waveform: { visible: false, alwaysOnTop: false },
} }), 'split-all', displays[0].workArea);
assert.equal(splitAll.schemaVersion, 1, 'split-all must retain layout schema v1');
assert.deepEqual(splitAll.dock.order.map(id => splitAll.windows[id].detached), [true, true, true]);
assert.deepEqual(splitAll.dock.order.map(id => splitAll.windows[id].visible), [true, true, true]);
assert.deepEqual(splitAll.dock.order.map(id => splitAll.windows[id].alwaysOnTop), [false, true, false], 'split-all must preserve topmost preferences');
assert.ok(splitAll.dock.order.every(id => splitAll.windows[id].bounds === null), 'split-all leaves missing bounds for default window creation');
const splitExisting = applyLayoutAction(custom, 'split-all', displays[0].workArea);
for (const id of ['histogram', 'vectorscope', 'waveform']) assert.deepEqual(splitExisting.windows[id].bounds, custom.windows[id].bounds, 'split-all preserves current session dimensions');
const tiled = applyLayoutAction(splitAll, 'tile', displays[0].workArea);
assert.ok(tiled.dock.order.every(id => isOnScreen(tiled.windows[id].bounds, displays)), 'explicit tile creates on-screen bounds');
assert.notEqual(tiled.windows.histogram.bounds.width, DEFAULT_WINDOW_SIZES.histogram.width, 'explicit tile uses available work area');
const attached = applyLayoutAction(splitAll, 'attach-all', displays[0].workArea);
assert.equal(attached.mode, LAYOUT_MODES.COMBINED);
assert.deepEqual(attached.dock.order.map(id => attached.windows[id].detached), [false, false, false]);

console.log(JSON.stringify({ status: 'ok', mode: loaded.mode, recovered: lost, serializedBytes: Buffer.byteLength(serialized) }));
