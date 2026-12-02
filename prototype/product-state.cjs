'use strict';

// Product state contract. This module deliberately contains no Electron or
// pixel data so the main process, renderer and offline regressions can share
// the same lifecycle rules.

const LIFECYCLES = Object.freeze({
  STARTING: 'starting',
  READY: 'ready',
  RUNNING: 'running',
  PAUSED: 'paused',
  RECOVERY_REQUIRED: 'recovery-required',
  ERROR: 'error',
  STOPPING: 'stopping',
  STOPPED: 'stopped',
});

const CAPTURE_SOURCES = Object.freeze({ BARS: 'bars', SCREEN: 'screen', REFERENCE: 'image' });
const COMPARISON_MODES = Object.freeze({ A: 'A', B: 'B' });

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function sameRect(a, b) {
  return Boolean(a && b)
    && ['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(a[key]) && a[key] === b[key]);
}

function validRect(rect) {
  return rect == null || (
    Number.isSafeInteger(rect.x) && Number.isSafeInteger(rect.y)
    && Number.isSafeInteger(rect.width) && rect.width > 0
    && Number.isSafeInteger(rect.height) && rect.height > 0
  );
}

function createProductState(options = {}) {
  const rate = Number.isFinite(options.rate) ? Math.max(1, Math.min(5, Math.round(options.rate))) : 2;
  const state = {
    schemaVersion: 1,
    lifecycle: options.lifecycle || LIFECYCLES.STARTING,
    source: options.source || CAPTURE_SOURCES.BARS,
    comparisonMode: options.comparisonMode || COMPARISON_MODES.A,
    referenceId: options.referenceId || null,
    captureIntent: options.captureIntent || 'paused',
    rect: options.rect ? { ...options.rect } : null,
    monitors: Array.isArray(options.monitors) ? clone(options.monitors) : [],
    rate,
    sampleWidth: 320,
    border: options.border !== false,
    alwaysOnTop: options.alwaysOnTop !== false,
    generation: Number.isSafeInteger(options.generation) && options.generation >= 0 ? options.generation : 0,
    recoveryReason: options.recoveryReason || null,
    error: options.error || null,
  };
  assertProductState(state);
  return state;
}

function assertProductState(state) {
  if (!state || state.schemaVersion !== 1) throw new Error('产品状态 schema 无效');
  if (!Object.values(LIFECYCLES).includes(state.lifecycle)) throw new Error(`未知产品生命周期: ${state.lifecycle}`);
  if (!Object.values(CAPTURE_SOURCES).includes(state.source)) throw new Error(`未知捕获来源: ${state.source}`);
  if (!Object.values(COMPARISON_MODES).includes(state.comparisonMode)) throw new Error(`未知比较模式: ${state.comparisonMode}`);
  if (state.comparisonMode === COMPARISON_MODES.B && !state.referenceId) throw new Error('B 模式必须有参考图');
  if (state.source === CAPTURE_SOURCES.SCREEN && !validRect(state.rect)) throw new Error('屏幕选区无效');
  if (!['running', 'paused'].includes(state.captureIntent)) throw new Error('捕获意图无效');
  if (!Number.isInteger(state.rate) || state.rate < 1 || state.rate > 5) throw new Error('刷新率超出 1～5 范围');
  if (state.sampleWidth !== 320) throw new Error('正式产品固定 320 采样宽度');
  if (!Number.isSafeInteger(state.generation) || state.generation < 0) throw new Error('generation 无效');
  if (state.lifecycle === LIFECYCLES.RECOVERY_REQUIRED && !state.recoveryReason) throw new Error('恢复状态缺少原因');
  if (state.lifecycle === LIFECYCLES.ERROR && !state.error) throw new Error('错误状态缺少错误信息');
  return state;
}

function transition(previous, event) {
  assertProductState(previous);
  if (!event || typeof event.type !== 'string') throw new Error('状态事件无效');
  const next = { ...clone(previous), monitors: clone(previous.monitors) };
  const bump = () => { next.generation += 1; };
  switch (event.type) {
    case 'BOOT_READY':
      next.lifecycle = next.captureIntent === 'running' && ((next.source === CAPTURE_SOURCES.SCREEN && next.rect) || next.source === CAPTURE_SOURCES.REFERENCE)
        ? LIFECYCLES.RUNNING : LIFECYCLES.READY;
      next.error = null;
      break;
    case 'SELECT_RECT':
      if (!validRect(event.rect) || !event.rect) throw new Error('选区事件无效');
      next.source = CAPTURE_SOURCES.SCREEN;
      next.rect = { ...event.rect };
      next.captureIntent = event.running === false ? 'paused' : 'running';
      next.lifecycle = next.captureIntent === 'running' ? LIFECYCLES.RUNNING : LIFECYCLES.PAUSED;
      next.recoveryReason = null;
      next.error = null;
      bump();
      break;
    case 'PAUSE':
      next.captureIntent = 'paused';
      if (next.lifecycle === LIFECYCLES.RUNNING || next.lifecycle === LIFECYCLES.READY) next.lifecycle = LIFECYCLES.PAUSED;
      bump();
      break;
    case 'RESUME':
      if (next.lifecycle === LIFECYCLES.RECOVERY_REQUIRED) throw new Error('恢复前不能继续捕获');
      next.captureIntent = 'running';
      next.lifecycle = (next.source === CAPTURE_SOURCES.SCREEN && next.rect) || next.source === CAPTURE_SOURCES.REFERENCE ? LIFECYCLES.RUNNING : LIFECYCLES.READY;
      next.error = null;
      bump();
      break;
    case 'SET_COMPARISON':
      if (!Object.values(COMPARISON_MODES).includes(event.mode)) throw new Error('比较模式无效');
      if (event.mode === COMPARISON_MODES.B && !event.referenceId && !next.referenceId) throw new Error('B 模式必须有参考图');
      next.comparisonMode = event.mode;
      if (event.referenceId) next.referenceId = event.referenceId;
      if (event.mode === COMPARISON_MODES.B) next.lifecycle = LIFECYCLES.PAUSED;
      else if (next.captureIntent === 'running' && next.source === CAPTURE_SOURCES.SCREEN && next.rect) next.lifecycle = LIFECYCLES.RUNNING;
      bump();
      break;
    case 'SET_REFERENCE':
      if (typeof event.referenceId !== 'string' || !event.referenceId) throw new Error('参考图 ID 无效');
      next.referenceId = event.referenceId;
      break;
    case 'CLEAR_REFERENCE':
      if (next.comparisonMode === COMPARISON_MODES.B) next.comparisonMode = COMPARISON_MODES.A;
      next.referenceId = null;
      break;
    case 'TOPOLOGY_CHANGED':
    case 'CAPTURE_RECOVERY_REQUIRED':
      next.lifecycle = LIFECYCLES.RECOVERY_REQUIRED;
      next.captureIntent = 'paused';
      next.recoveryReason = String(event.reason || '需要重新框选');
      bump();
      break;
    case 'FAIL':
      next.lifecycle = LIFECYCLES.ERROR;
      next.captureIntent = 'paused';
      next.error = String(event.error || '未知错误');
      bump();
      break;
    case 'STOP':
      next.lifecycle = LIFECYCLES.STOPPED;
      next.captureIntent = 'paused';
      bump();
      break;
    case 'SET_RATE':
      if (!Number.isFinite(Number(event.rate))) throw new Error('刷新率无效');
      next.rate = Math.max(1, Math.min(5, Math.round(Number(event.rate))));
      bump();
      break;
    case 'SET_MONITORS':
      next.monitors = clone(Array.isArray(event.monitors) ? event.monitors : []);
      break;
    case 'SET_UI':
      if (event.border !== undefined) next.border = Boolean(event.border);
      if (event.alwaysOnTop !== undefined) next.alwaysOnTop = Boolean(event.alwaysOnTop);
      break;
    default:
      throw new Error(`未知产品状态事件: ${event.type}`);
  }
  assertProductState(next);
  return next;
}

function canApplyFrame(state, frame) {
  assertProductState(state);
  return Boolean(frame)
    && Number.isSafeInteger(frame.generation)
    && frame.generation === state.generation
    && state.lifecycle === LIFECYCLES.RUNNING;
}

module.exports = {
  CAPTURE_SOURCES,
  COMPARISON_MODES,
  LIFECYCLES,
  assertProductState,
  canApplyFrame,
  createProductState,
  sameRect,
  transition,
};
