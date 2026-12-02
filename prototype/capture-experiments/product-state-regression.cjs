'use strict';

const assert = require('node:assert/strict');
const {
  CAPTURE_SOURCES,
  COMPARISON_MODES,
  LIFECYCLES,
  canApplyFrame,
  createProductState,
  transition,
} = require('../product-state.cjs');

const rect = { x: -1280, y: 0, width: 2560, height: 1440 };
let state = createProductState({ lifecycle: LIFECYCLES.READY });
state = transition(state, { type: 'SELECT_RECT', rect });
assert.equal(state.source, CAPTURE_SOURCES.SCREEN);
assert.equal(state.lifecycle, LIFECYCLES.RUNNING);
assert.equal(canApplyFrame(state, { generation: state.generation }), true);
assert.equal(canApplyFrame(state, { generation: state.generation - 1 }), false);

state = transition(state, { type: 'SET_REFERENCE', referenceId: 'ref-1' });
state = transition(state, { type: 'SET_COMPARISON', mode: COMPARISON_MODES.B });
assert.equal(state.lifecycle, LIFECYCLES.PAUSED);
assert.equal(state.captureIntent, 'running');
assert.equal(canApplyFrame(state, { generation: state.generation }), false);

state = transition(state, { type: 'SET_COMPARISON', mode: COMPARISON_MODES.A });
assert.equal(state.lifecycle, LIFECYCLES.RUNNING);
state = transition(state, { type: 'CAPTURE_RECOVERY_REQUIRED', reason: '显示器配置发生变化' });
assert.equal(state.lifecycle, LIFECYCLES.RECOVERY_REQUIRED);
assert.equal(state.captureIntent, 'paused');
assert.throws(() => transition(state, { type: 'RESUME' }), /恢复前不能继续捕获/);
state = transition(state, { type: 'SELECT_RECT', rect, running: false });
assert.equal(state.lifecycle, LIFECYCLES.PAUSED);
assert.equal(state.sampleWidth, 320);
state = transition(state, { type: 'CLEAR_REFERENCE' });
assert.throws(() => transition(state, { type: 'SET_COMPARISON', mode: COMPARISON_MODES.B }), /参考图/);

let reference = createProductState({ source: CAPTURE_SOURCES.REFERENCE, lifecycle: LIFECYCLES.RUNNING, comparisonMode: COMPARISON_MODES.B, referenceId: 'ref-1', captureIntent: 'running' });
reference = transition(reference, { type: 'RESUME' });
assert.equal(reference.lifecycle, LIFECYCLES.RUNNING);
assert.equal(canApplyFrame(reference, { generation: reference.generation }), true);

console.log(JSON.stringify({ status: 'ok', generation: state.generation, lifecycle: state.lifecycle, source: state.source }));
