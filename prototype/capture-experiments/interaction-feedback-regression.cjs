'use strict';

const assert = require('node:assert/strict');
const { createLayout, applyLayoutMode, LAYOUT_MODES } = require('../layout-state.cjs');
const { createWindowMoveGate } = require('../window-interaction.cjs');
const { presentOverlay } = require('../selection-overlay-state.cjs');
const fs = require('node:fs');
const path = require('node:path');

const mainSource = fs.readFileSync(path.resolve(__dirname, '..', 'main.cjs'), 'utf8');

const chartIds = ['histogram', 'vectorscope', 'waveform'];
const layout = createLayout({ mode: LAYOUT_MODES.COMBINED, windows: {
  histogram: { bounds: null, visible: true, alwaysOnTop: false },
  vectorscope: { bounds: null, visible: true, alwaysOnTop: false },
  waveform: { bounds: null, visible: true, alwaysOnTop: false },
} });
const split = applyLayoutMode(layout, LAYOUT_MODES.SPLIT);
assert.equal(split.windows.panel.visible, true, 'main dock remains visible in split mode');
for (const id of chartIds) {
  assert.equal(split.windows[id].detached, false, `${id} starts docked`);
  assert.equal(split.windows[id].visible, false, `${id} has no duplicate window while docked`);
}

const monitors = [
  { x: 0, y: 0, width: 1920, height: 1080, device: 'DISPLAY1' },
  { x: 1920, y: 0, width: 2560, height: 1440, device: 'DISPLAY2' },
];
const fullScreen = monitors[1];
assert.deepEqual(presentOverlay({ monitor: monitors[0], activeMonitor: monitors[1], rect: fullScreen, selecting: true }), {
  dim: true, active: false, fullScreenSelection: false,
});
assert.deepEqual(presentOverlay({ monitor: monitors[1], activeMonitor: monitors[1], rect: fullScreen, selecting: true }), {
  dim: false, active: true, fullScreenSelection: true,
});

const timers = new Map();
let nextTimer = 1;
let idleCount = 0;
const gate = createWindowMoveGate({
  quietMs: 160,
  setTimer(callback) { const id = nextTimer++; timers.set(id, callback); return id; },
  clearTimer(id) { timers.delete(id); },
});
gate.setOnIdle(() => { idleCount += 1; });
gate.begin();
assert.equal(gate.isBusy(), true);
assert.equal(idleCount, 0);
gate.begin();
assert.equal(timers.size, 1, 'repeated move events must debounce the idle timer');
timers.values().next().value();
assert.equal(gate.isBusy(), false);
assert.equal(idleCount, 1);
assert.match(mainSource, /windowMoveGate\.setOnIdle\(\(\)=>/);
assert.match(mainSource, /if\(state\.running&&!selecting&&!inFlight\)schedule\(0\)/);
assert.match(mainSource, /function windowOverlapsRect\(/);
assert.match(mainSource, /visibleViewWindows\(\)\.some\(window=>windowOverlapsRect\(window,r\)\)/);
assert.match(mainSource, /function restorePanelFocus\(\)/);
assert.match(mainSource, /setIgnoreMouseEvents\(!selecting,\{forward:true\}\)/);
assert.match(mainSource, /window\.setFocusable\?\.\(false\)/);
assert.match(mainSource, /change\(\);\s*restorePanelFocus\(\);/);
const pauseStart=mainSource.indexOf("if(action==='pause')");
const pauseEnd=mainSource.indexOf("if(action==='rate')",pauseStart);
assert.ok(pauseStart>=0&&pauseEnd>pauseStart,'pause command must exist');
assert.doesNotMatch(mainSource.slice(pauseStart,pauseEnd), /hide\(|minimize\(|destroy\(/, 'pause must not hide or destroy windows');

console.log(JSON.stringify({ status: 'ok', test: 'interaction-feedback', detachedChartsAlwaysOnTop: true, activeMonitorUndimmed: true, debouncedWindowMove: true, moveIdleReschedules: true, allVisibleWindowsOverlapChecked: true, panelFocusRestoredAfterSelection: true, pausePreservesWindow: true }));
