'use strict';

const assert = require('node:assert/strict');
const { createWindowStateTrace } = require('../window-state-trace.cjs');

function createFakeFs() {
  const files = new Map();
  return {
    files,
    mkdirSync() {},
    statSync(filePath) {
      if (!files.has(filePath)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return { size: Buffer.byteLength(files.get(filePath), 'utf8') };
    },
    appendFileSync(filePath, value) { files.set(filePath, (files.get(filePath) || '') + value); },
  };
}

function createFakeWindow(handle = 0x1234n) {
  const listeners = new Map();
  const calls = { show: 0, focus: 0, setAlwaysOnTop: 0, hookWindowMessage: 0 };
  const window = {
    enabled: true, visible: true, focused: false, minimized: false, alwaysOnTop: true, focusable: true,
    destroyed: false, calls, listeners,
    on(event, handler) {
      const handlers = listeners.get(event) || new Set();
      handlers.add(handler);
      listeners.set(event, handlers);
    },
    removeListener(event, handler) { listeners.get(event)?.delete(handler); },
    emit(event) { for (const handler of [...(listeners.get(event) || [])]) handler(); },
    listenerCount() { return [...listeners.values()].reduce((sum, handlers) => sum + handlers.size, 0); },
    isDestroyed() { return this.destroyed; },
    isEnabled() { return this.enabled; },
    isVisible() { return this.visible; },
    isFocused() { return this.focused; },
    isMinimized() { return this.minimized; },
    isAlwaysOnTop() { return this.alwaysOnTop; },
    isFocusable() { return this.focusable; },
    getNativeWindowHandle() { const buffer = Buffer.alloc(8); buffer.writeBigUInt64LE(handle); return buffer; },
    show() { calls.show++; },
    focus() { calls.focus++; },
    setAlwaysOnTop() { calls.setAlwaysOnTop++; },
    hookWindowMessage() { calls.hookWindowMessage++; },
  };
  return window;
}

function createTimerHarness() {
  const timers = [];
  return {
    timers,
    setInterval(callback, delay) { const timer = { callback, delay, cleared: false }; timers.push(timer); return timer; },
    clearInterval(timer) { timer.cleared = true; },
    tick() { for (const timer of timers) if (!timer.cleared) timer.callback(); },
  };
}

async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

function lines(fs, filePath) {
  return (fs.files.get(filePath) || '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function testNativeHandleAndReadOnlyEvents() {
  const fakeFs = createFakeFs();
  const timers = createTimerHarness();
  const window = createFakeWindow(0x1234n);
  const handles = [];
  const filePath = 'trace.jsonl';
  const trace = createWindowStateTrace({
    filePath, fs: fakeFs, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    queryNative: async handle => { handles.push(handle); return { status: 'ok', enabled: true, topmost: true, noActivate: false }; },
  });
  trace.attach('panel', window, () => true);
  await flush();
  assert.deepEqual(handles, ['4660'], 'query must receive Electron getNativeWindowHandle(), not an external window id');
  assert.deepEqual(window.calls, { show: 0, focus: 0, setAlwaysOnTop: 0, hookWindowMessage: 0 });
  const initial = lines(fakeFs, filePath)[0];
  assert.equal(initial.electron.handle, '4660');
  assert.equal(initial.native.topmost, true);
  assert.ok(initial.electronSampledAt);
  assert.ok(initial.nativeRequestedAt);
  assert.ok(initial.nativeCompletedAt);
  window.emit('focus');
  await flush();
  const focusEvent = lines(fakeFs, filePath).find(line => line.type === 'event' && line.event === 'focus');
  assert.ok(focusEvent);
  assert.equal(focusEvent.previousNative.topmost, true);
  assert.ok(focusEvent.previousNativeSampledAt);
  assert.equal(Object.hasOwn(focusEvent, 'native'), false, 'event snapshots must label cached native state as previous');
  trace.dispose();
}

async function testNativeFailureStaysUnknown() {
  const fakeFs = createFakeFs();
  const timers = createTimerHarness();
  const trace = createWindowStateTrace({
    filePath: 'failed.jsonl', fs: fakeFs, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    queryNative: async () => { throw new Error('native query denied'); },
  });
  trace.attach('scope', createFakeWindow(), () => true);
  await flush();
  const snapshot = lines(fakeFs, 'failed.jsonl').find(line => line.type === 'state');
  assert.deepEqual(snapshot.native, { status: 'error', error: 'native query denied' });
  assert.equal(Object.hasOwn(snapshot.native, 'topmost'), false, 'query failure must not be logged as topmost false');
  trace.dispose();
}

async function testSamplingHeartbeatAndSingleFlight() {
  const fakeFs = createFakeFs();
  const timers = createTimerHarness();
  const window = createFakeWindow();
  const replies = [];
  let queryCount = 0;
  let now = 100000;
  const trace = createWindowStateTrace({
    filePath: 'samples.jsonl', fs: fakeFs, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    now: () => now,
    queryNative: () => { queryCount++; return new Promise(resolve => replies.push(resolve)); },
  });
  trace.attach('panel', window, () => window.alwaysOnTop);
  assert.equal(queryCount, 0, 'native query begins in a microtask');
  await flush();
  assert.equal(queryCount, 1);
  timers.tick();
  timers.tick();
  await flush();
  assert.equal(queryCount, 1, 'periodic ticks must coalesce while a native query is in flight');
  replies.shift()({ status: 'ok', enabled: true, topmost: true, noActivate: false });
  await flush();
  assert.equal(queryCount, 2, 'one coalesced sample follows completion');
  replies.shift()({ status: 'ok', enabled: true, topmost: true, noActivate: false });
  await flush();
  window.visible = false;
  timers.tick();
  await flush();
  assert.equal(queryCount, 3);
  replies.shift()({ status: 'ok', enabled: true, topmost: true, noActivate: false });
  await flush();
  assert.ok(lines(fakeFs, 'samples.jsonl').some(line => line.type === 'state' && line.electron.visible === false));
  now += 30000;
  timers.tick();
  await flush();
  replies.shift()({ status: 'ok', enabled: true, topmost: true, noActivate: false });
  await flush();
  assert.ok(lines(fakeFs, 'samples.jsonl').length >= 3, 'unchanged state gets a 30-second heartbeat');
  trace.dispose();
}

async function testByteBudgetAndCleanup() {
  const fakeFs = createFakeFs();
  const timers = createTimerHarness();
  const window = createFakeWindow();
  const trace = createWindowStateTrace({
    filePath: 'bounded.jsonl', fs: fakeFs, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    maxBytes: 220, queryNative: async () => ({ status: 'ok', enabled: true, topmost: true }),
  });
  trace.attach('panel', window, () => true);
  await flush();
  for (let i = 0; i < 10; i++) window.emit('focus');
  await flush();
  assert.ok(Buffer.byteLength(fakeFs.files.get('bounded.jsonl') || '', 'utf8') <= 220);
  assert.equal(window.listenerCount(), 8, 'event handlers remain attached before disposal');
  trace.dispose();
  assert.equal(timers.timers[0].cleared, true);
  assert.equal(window.listenerCount(), 0);
  const countAfterDispose = lines(fakeFs, 'bounded.jsonl').length;
  window.emit('focus');
  timers.tick();
  await flush();
  assert.equal(lines(fakeFs, 'bounded.jsonl').length, countAfterDispose);
}

async function testClosedWindowCleansListeners() {
  const fakeFs = createFakeFs();
  const timers = createTimerHarness();
  const window = createFakeWindow();
  const trace = createWindowStateTrace({
    filePath: 'closed.jsonl', fs: fakeFs, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    queryNative: async () => ({ status: 'ok', topmost: true }),
  });
  trace.attach('scope', window, () => true);
  await flush();
  window.destroyed = true;
  window.emit('closed');
  assert.equal(window.listenerCount(), 0);
  trace.dispose();
  assert.equal(timers.timers[0].cleared, true);
}

async function main() {
  await testNativeHandleAndReadOnlyEvents();
  await testNativeFailureStaysUnknown();
  await testSamplingHeartbeatAndSingleFlight();
  await testByteBudgetAndCleanup();
  await testClosedWindowCleansListeners();
  console.log(JSON.stringify({ status: 'ok', test: 'window-state-trace', scenarios: 5 }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
