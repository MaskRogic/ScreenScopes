'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const mainPath = path.resolve(__dirname, '..', 'main.cjs');
const mainSource = fs.readFileSync(mainPath, 'utf8');
const rendererSource = fs.readFileSync(path.resolve(__dirname, '..', 'renderer.js'), 'utf8');
assert.match(mainSource, /const token=generation,epoch=captureEpoch,started=performance\.now\(\)/);
assert.match(mainSource, /if\(token!==generation\|\|epoch!==captureEpoch\|\|!canRender\(\)\)/);
assert.match(mainSource, /function cancelActiveFrame\(\)\{\s*captureEpoch\+=1;/);

// Run the actual main-process code in a VM with simulated Electron, worker I/O,
// and timers. These tests verify control flow, not live desktop capture.
function loadMain(backendArgs = ['--backend=dxgi']) {
  const eventHandlers = new Map();
  const commandHandlers = new Map();
  const timers = new Map();
  let quitCalls = 0;
  let nextTimer = 1;
  let cursor = { x: 4, y: 4 };
  let dipScale = 1;
  const electron = {
    app: {
      commandLine: { appendSwitch() {} },
      disableHardwareAcceleration() {},
      setPath() {},
      requestSingleInstanceLock: () => false,
    getAppMetrics() { return []; },
      quit() { quitCalls += 1; },
      on() {},
    },
    BrowserWindow: class {},
    ipcMain: {
      on(name, handler) { eventHandlers.set(name, handler); },
      handle(name, handler) { commandHandlers.set(name, handler); },
    },
    screen: {
      dipToScreenPoint(point) { return { x: point.x * dipScale, y: point.y * dipScale }; },
      dipToScreenRect(_window, bounds) { return { ...bounds }; },
      getCursorScreenPoint() { return { ...cursor }; },
      getAllDisplays() { return []; },
    },
    desktopCapturer: {},
    dialog: {},
  };
  const moduleObject = { exports: {} };
  const localRequire = id => {
    if (id === 'electron') return electron;
    if (id === 'node:fs') return {
      ...fs,
      existsSync(file) { return path.basename(String(file)) === 'layout.json' ? false : fs.existsSync(file); },
      writeFileSync(file, ...args) { if (path.basename(String(file)) !== 'layout.json') fs.writeFileSync(file, ...args); },
    };
    if (id.startsWith('.')) return require(path.resolve(path.dirname(mainPath), id));
    return require(id);
  };
  const source = `${fs.readFileSync(mainPath, 'utf8')}
module.exports.__residentLifecycleTest = {
  capture,
  enforceWindowDisplayAffinity,
  protectAndShowWindow,
  getCaptureProtection: () => captureProtection,
  getBackend: () => captureBackend,
  consumeNative,
  consumeDxgi,
  endSelection,
  frameDone: __eventHandlers.get('frame-done'),
  getActiveFrame: () => activeFrame,
  getDxgiInitializedRect: () => dxgiInitializedRect,
  getDxgiInitPending: () => dxgiInitPending,
  getGeneration: () => generation,
  getInFlight: () => inFlight,
  getState: () => state,
  getReferenceGroup: () => referenceGroupState,
  minimizePanel: () => panel.emit('minimize'),
  restorePanel: () => panel.emit('restore'),
  relocatePanel: relocatePanelOutsideSelection,
  scheduleCapture: schedule,
  setScopeWindow: (id, value) => {
    viewWindows[id] = value;
    layoutState.windows[id] = { ...(layoutState.windows[id] || {}), bounds: value.getBounds?.() || { x: 0, y: 0, width: 560, height: 360 }, miniBounds: null, visible: value.isVisible?.() ?? true, alwaysOnTop: true, detached: true, minimized: false };
  },
  setRect: value => { state.rect = value; },
  invokeCommand: (action, value, sender = panel.webContents) => __commandHandlers.get('command')({ sender }, action, value),
  quitCalls: __getQuitCalls,
  setActiveFrame: value => { activeFrame = value; inFlight = Boolean(value); },
  setMonitors: value => { monitors = value; state.monitors = value; },
  setDxgi: value => { dxgiNative = value; },
  setNative: value => { native = value; },
  getPhysicalCursor: physicalCursor,
  setCursor: value => { __setCursor(value); },
  setDxgiInitializedRect: value => { dxgiInitializedRect = value; },
  setPanel: value => { panel = value; viewWindows.panel = value; },
  setSelection: (anchorValue, cursorValue) => { selecting = true; anchor = { ...anchorValue }; __setCursor(cursorValue); },
  runNextTimer: () => {
    const next = __timers.entries().next();
    if (next.done) return null;
    const [id, timer] = next.value;
    __timers.delete(id);
    return timer.callback();
  },
  timerCount: () => __timers.size,
  requests: () => dxgiNative.stdin.writes.map(line => JSON.parse(line)),
};`;
  const context = {
    Buffer,
    console,
    clearInterval,
    clearTimeout(id) { timers.delete(id); },
    performance,
    process: { ...process, argv: ['node', mainPath, ...backendArgs] },
    require: localRequire,
    setInterval,
    setTimeout(callback, delay) {
      const id = nextTimer++;
      timers.set(id, { callback, delay });
      return id;
    },
    __dirname: path.dirname(mainPath),
    __filename: mainPath,
    __eventHandlers: eventHandlers,
    __commandHandlers: commandHandlers,
    __setCursor: value => { cursor = { ...value }; },
    __getQuitCalls: () => quitCalls,
    __timers: timers,
    module: moduleObject,
    exports: moduleObject.exports,
  };
  vm.runInNewContext(source, context, { filename: mainPath });

  const messages = [];
  const panel = {
    webContents: { send(channel, payload) { messages.push({ channel, payload }); } },
    getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
    setBounds() {},
    setMinimumSize() {},
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    setAlwaysOnTop() {},
  };
  const dxgi = {
    stdin: {
      writable: true,
      writes: [],
      write(value, callback) { this.writes.push(value); callback?.(); return true; },
    },
    kill() {},
  };
  const api = moduleObject.exports.__residentLifecycleTest;
  api.setPanel(panel);
  api.setDxgi(dxgi);
  api.setDipScale = value => { dipScale = value; };
  return { api, panel, messages, electron };
}

function createEmitter() {
  const listeners = new Map();
  return {
    on(name, handler) {
      const entries = listeners.get(name) || [];
      entries.push(handler);
      listeners.set(name, entries);
      return this;
    },
    once(name, handler) {
      const wrapper = (...args) => {
        this.removeListener(name, wrapper);
        handler(...args);
      };
      return this.on(name, wrapper);
    },
    removeListener(name, handler) {
      const entries = listeners.get(name) || [];
      listeners.set(name, entries.filter(entry => entry !== handler));
      return this;
    },
    emit(name, ...args) {
      for (const handler of [...(listeners.get(name) || [])]) handler(...args);
      return true;
    },
  };
}

async function loadBootstrappedMain() {
  const eventHandlers = new Map();
  const commandHandlers = new Map();
  const appHandlers = new Map();
  const timers = new Map();
  let nextTimer = 1;
  let cursor = { x: 4, y: 4 };
  const messages = [];
  const browserWindows = [];
  let quitCalls = 0;

  const native = createEmitter();
  native.stdout = createEmitter();
  native.stderr = createEmitter();
  native.killed = false;
  native.stdin = createEmitter();
  native.stdin.writable = true;
  native.stdin.writes = [];
  native.stdin.write = (value, callback) => {
    native.stdin.writes.push(value);
    const request = JSON.parse(String(value).trim());
    if (request.op === 'monitors') {
      queueMicrotask(() => native.stdout.emit('data', Buffer.from(`${JSON.stringify({
        id: request.id,
        monitors: [{ x: 0, y: 0, width: 100, height: 100, device: 'display-1' }],
      })}\n`)));
    }
    callback?.();
    return true;
  };
  native.kill = () => { native.killed = true; };

  class FakeBrowserWindow {
    constructor() {
      this.minimized = false;
      this.destroyed = false;
      this.visible = true;
      this.handlers = new Map();
      const webContents = createEmitter();
      webContents.send = (channel, payload) => messages.push({ channel, payload });
      webContents.setWindowOpenHandler = () => ({ action: 'deny' });
      this.webContents = webContents;
      browserWindows.push(this);
    }

    on(name, handler) {
      const entries = this.handlers.get(name) || [];
      entries.push(handler);
      this.handlers.set(name, entries);
      return this;
    }

    emit(name, ...args) {
      for (const handler of [...(this.handlers.get(name) || [])]) handler(...args);
    }

    minimize() {
      this.minimized = true;
      this.emit('minimize');
    }

    restore() {
      this.minimized = false;
      this.emit('restore');
    }

    isMinimized() { return this.minimized; }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    getBounds() { return { x: 0, y: 0, width: 100, height: 100 }; }
    setBounds() {}
    setMinimumSize() {}
    show() { this.visible = true; }
    focus() {}
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    setAlwaysOnTop() {}
    setMenuBarVisibility() {}
    loadFile() {}
  }

  const electron = {
    app: {
      commandLine: { appendSwitch() {} },
      disableHardwareAcceleration() {},
      setPath() {},
      requestSingleInstanceLock: () => true,
      getAppMetrics() { return []; },
      quit() { quitCalls += 1; },
      exit() {},
      whenReady() { return Promise.resolve(); },
      on(name, handler) { appHandlers.set(name, handler); },
    },
    BrowserWindow: FakeBrowserWindow,
    ipcMain: {
      on(name, handler) { eventHandlers.set(name, handler); },
      handle(name, handler) { commandHandlers.set(name, handler); },
    },
    screen: {
      dipToScreenPoint(point) { return { ...point }; },
      dipToScreenRect(_window, bounds) { return { ...bounds }; },
      getCursorScreenPoint() { return { ...cursor }; },
      getAllDisplays() { return [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }]; },
      getPrimaryDisplay() { return { id: 1 }; },
      on() {},
    },
    desktopCapturer: {},
  };
  const moduleObject = { exports: {} };
  const localRequire = id => {
    if (id === 'electron') return electron;
    if (id === 'node:child_process') return { spawn: () => native, execFileSync() {} };
    if (id === 'node:fs') return {
      ...fs,
      existsSync(file) { return path.basename(String(file)) === 'layout.json' ? false : fs.existsSync(file); },
      writeFileSync(file, ...args) { if (path.basename(String(file)) !== 'layout.json') fs.writeFileSync(file, ...args); },
    };
    if (id.startsWith('.')) return require(path.resolve(path.dirname(mainPath), id));
    return require(id);
  };
  const source = `${fs.readFileSync(mainPath, 'utf8')}
module.exports.__residentLifecycleTest = {
  capture,
  consumeNative,
  endSelection,
  frameDone: __eventHandlers.get('frame-done'),
  getActiveFrame: () => activeFrame,
  getDxgiInitializedRect: () => dxgiInitializedRect,
  getDxgiInitPending: () => dxgiInitPending,
  getGeneration: () => generation,
  getInFlight: () => inFlight,
  getPanel: () => panel,
  getState: () => state,
  relocatePanel: relocatePanelOutsideSelection,
  scheduleCapture: schedule,
  setScopeWindow: (id, value) => {
    viewWindows[id] = value;
    layoutState.windows[id] = { ...(layoutState.windows[id] || {}), bounds: value.getBounds?.() || { x: 0, y: 0, width: 560, height: 360 }, miniBounds: null, visible: value.isVisible?.() ?? true, alwaysOnTop: true, detached: true, minimized: false };
  },
  setRect: value => { state.rect = value; },
  invokeCommand: (action, value, sender = panel.webContents) => __commandHandlers.get('command')({ sender }, action, value),
  quitCalls: __getQuitCalls,
  runNextTimer: () => {
    const next = __timers.entries().next();
    if (next.done) return null;
    const [id, timer] = next.value;
    __timers.delete(id);
    return timer.callback();
  },
  timerCount: () => __timers.size,
  requests: () => native.stdin.writes.map(line => JSON.parse(line)),
};`;
  const context = {
    Buffer,
    console,
    clearInterval,
    clearTimeout(id) { timers.delete(id); },
    performance,
    process: { ...process, argv: ['node', mainPath, '--backend=electron'] },
    require: localRequire,
    setInterval,
    setTimeout(callback, delay) {
      const id = nextTimer++;
      timers.set(id, { callback, delay });
      return id;
    },
    __dirname: path.dirname(mainPath),
    __filename: mainPath,
    __eventHandlers: eventHandlers,
    __commandHandlers: commandHandlers,
    __setCursor: value => { cursor = { ...value }; },
    __getQuitCalls: () => quitCalls,
    __timers: timers,
    module: moduleObject,
    exports: moduleObject.exports,
  };
  vm.runInNewContext(source, context, { filename: mainPath });
  for (let i = 0; i < 24; i++) await Promise.resolve();
  const api = moduleObject.exports.__residentLifecycleTest;
  const panel = browserWindows[0] || api.getPanel();
  assert.ok(panel, 'bootstrap must create a panel before lifecycle assertions');
  return { api, panel, messages, native, appHandlers };
}

function initResponse(request, error = null) {
  if (error) return { id: request.id, error };
  return {
    id: request.id,
    status: 'ready',
    backend: 'dxgi',
    dpiAwareness: 'per-monitor-v2',
    dpiScope: 'thread',
    physicalSizeVerified: true,
    physicalOutputs: [{ stagingWidth: request.width, stagingHeight: request.height }],
    requestedRegion: {
      left: request.x,
      top: request.y,
      right: request.x + request.width,
      bottom: request.y + request.height,
      width: request.width,
      height: request.height,
    },
  };
}

function sendResponse(api, response, payload = Buffer.alloc(0)) {
  const header = Buffer.from(`${JSON.stringify(response)}\n`);
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  api.consumeDxgi(Buffer.concat([header, body]));
}

function sendBinary(api, request, bytes, fresh = true) {
  sendResponse(api, { id: request.id, kind: 'binary', byteLength: bytes.length, fresh }, bytes);
}

async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

async function selectRegion(api, x = 0, width = 4, height = 4) {
  api.setSelection({ x, y: 0 }, { x: x + width, y: height });
  api.endSelection(false);
  await settle();
  return api.requests().at(-1);
}

async function testRapidRegionSwitch() {
  const { api, panel, messages } = loadMain();
  api.setMonitors([{ x: 0, y: 0, width: 100, height: 100, device: 'display-1' }]);

  api.setSelection({ x: 0, y: 0 }, { x: 4, y: 4 });
  api.endSelection(false);
  await settle();
  api.setSelection({ x: 10, y: 0 }, { x: 15, y: 6 });
  api.endSelection(false);
  await settle();
  api.setSelection({ x: 20, y: 0 }, { x: 26, y: 8 });
  api.endSelection(false);
  await settle();

  let requests = api.requests();
  assert.deepEqual(
    requests.filter(request => request.op === 'init').map(({ x, y, width, height }) => ({ x, y, width, height })),
    [{ x: 0, y: 0, width: 4, height: 4 }],
    'rapid region switches must leave only the first init in flight',
  );
  assert.equal(requests.filter(request => request.op === 'capture').length, 0);

  sendResponse(api, initResponse(requests.find(request => request.op === 'init')));
  await settle();
  requests = api.requests();
  const middleInit = requests.find(request => request.op === 'init' && request.x === 10);
  assert.deepEqual(
    { x: middleInit.x, y: middleInit.y, width: middleInit.width, height: middleInit.height },
    { x: 10, y: 0, width: 5, height: 6 },
  );
  sendResponse(api, initResponse(middleInit, 'middle init failed'));
  await settle();
  requests = api.requests();
  const finalInit = requests.find(request => request.op === 'init' && request.x === 20);
  assert.deepEqual(
    { x: finalInit.x, y: finalInit.y, width: finalInit.width, height: finalInit.height },
    { x: 20, y: 0, width: 6, height: 8 },
  );
  assert.equal(api.getState().running, true, 'obsolete middle init failure must not pause the final selection');
  assert.doesNotMatch(api.getState().message, /middle init failed/);

  sendResponse(api, initResponse(finalInit));
  await settle();
  assert.deepEqual(
    { ...api.getDxgiInitializedRect() },
    { x: 20, y: 0, width: 6, height: 8 },
  );
  assert.equal(api.getState().rect.x, 20);
  assert.equal(api.getState().rect.width, 6);
  assert.equal(api.getState().rect.height, 8);
  assert.ok(api.timerCount() > 0, 'final init completion must schedule the current region');

  const scheduledCapture = api.runNextTimer();
  await settle();
  requests = api.requests();
  const captureRequest = requests.at(-1);
  assert.equal(captureRequest.op, 'capture');
  assert.deepEqual({ width: captureRequest.width, height: captureRequest.height }, { width: 6, height: 8 });
  sendBinary(api, captureRequest, Buffer.alloc(6 * 8 * 4));
  await scheduledCapture;
  await settle();
  const frames = messages.filter(message => message.channel === 'frame');
  assert.equal(frames.length, 1, 'only the final region may deliver a frame');
  assert.equal(frames[0].payload.count, 48);
  api.frameDone({ sender: panel.webContents }, {
    frameId: frames[0].payload.frameId,
    generation: api.getGeneration(),
    count: 48,
    invalid: 0,
  });
}

async function testCancelledSelectionKeepsPausedIntent() {
  const { api } = loadMain();
  api.setMonitors([{ x: 0, y: 0, width: 100, height: 100, device: 'display-1' }]);
  const initial = await selectRegion(api, 5, 7, 9);
  sendResponse(api, initResponse(initial));
  await settle();
  const before = { ...api.getState().rect };
  const message = api.getState().message;
  await api.invokeCommand('pause');
  assert.equal(api.getState().running, false);
  const requestCount = api.requests().length;
  const generation = api.getGeneration();

  api.setSelection({ x: 30, y: 10 }, { x: 50, y: 40 });
  api.endSelection(true);
  await settle();

  assert.deepEqual({ ...api.getState().rect }, before, 'cancel must retain the previous physical selection');
  assert.equal(api.getState().source, 'screen');
  assert.equal(api.getState().running, false, 'cancel must retain the paused intent');
  assert.equal(api.getState().message, message);
  assert.equal(api.requests().length, requestCount, 'cancel must not initialize the discarded selection');
  assert.ok(api.getGeneration() > generation, 'cancel must invalidate the in-progress selection generation');
  assert.equal(api.timerCount(), 0, 'paused cancel must not schedule a capture');
}

async function testSingleClickSelectsContainingMonitor() {
  const { api } = loadMain();
  api.setMonitors([
    { x: -2560, y: 0, width: 2560, height: 1440, device: 'display-left' },
    { x: 0, y: 0, width: 2560, height: 1440, device: 'display-main' },
  ]);
  api.setSelection({ x: -100, y: 200 }, { x: -100, y: 200 });
  api.endSelection(false);
  await settle();
  const request = api.requests().at(-1);
  assert.equal(request.op, 'init');
  assert.deepEqual(
    { x: request.x, y: request.y, width: request.width, height: request.height },
    { x: -2560, y: 0, width: 2560, height: 1440 },
    'a click on a negative-coordinate display must select its full physical monitor',
  );
}

async function testSingleClickUsesPhysicalPointer() {
  const { api } = loadMain();
  api.setDipScale(1.25);
  api.setCursor({ x: 100, y: 100 });
  assert.deepEqual(api.getPhysicalCursor(), { x: 125, y: 125 }, 'cursor DIP must be converted to physical pixels once');
  api.setMonitors([{ x: 0, y: 0, width: 2560, height: 1440, device: 'display-scaled' }]);
  api.setSelection({ x: 125, y: 125 }, { x: 100, y: 100 });
  api.endSelection(false);
  await settle();
  const request = api.requests().at(-1);
  assert.deepEqual(
    { x: request.x, y: request.y, width: request.width, height: request.height },
    { x: 0, y: 0, width: 2560, height: 1440 },
    'single click must compare pointer positions in physical pixels after DPI mapping',
  );
}

async function testDragKeepsCustomCrossScreenRectangle() {
  const { api } = loadMain();
  api.setMonitors([
    { x: -2560, y: 0, width: 2560, height: 1440, device: 'display-left' },
    { x: 0, y: 0, width: 2560, height: 1440, device: 'display-main' },
  ]);
  api.setSelection({ x: -100, y: 200 }, { x: 100, y: 500 });
  api.endSelection(false);
  await settle();
  const request = api.requests().at(-1);
  assert.deepEqual(
    { x: request.x, y: request.y, width: request.width, height: request.height },
    { x: -100, y: 200, width: 200, height: 300 },
    'a non-zero drag must preserve the custom cross-screen physical rectangle',
  );
}

async function testInvalidClickCancelsWithoutSelection() {
  const { api } = loadMain();
  api.setMonitors([{ x: 0, y: 0, width: 100, height: 100, device: 'display-main' }]);
  api.setSelection({ x: 500, y: 500 }, { x: 500, y: 500 });
  api.endSelection(false);
  await settle();
  assert.equal(api.requests().length, 0, 'a click outside all displays must not initialize capture');
  assert.equal(api.getState().source, 'bars');
  assert.equal(api.getState().rect, null);
}

async function testMinimizeRestoreUsesRegisteredHandlers() {
  const { api, panel, messages } = await loadBootstrappedMain();
  await api.invokeCommand('rate', 5);
  assert.equal(api.timerCount(), 1, 'running panel must have a scheduled capture');
  const generationBeforeMinimize = api.getGeneration();

  panel.minimize();
  assert.equal(api.getState().running, true, 'minimize must preserve running intent');
  assert.equal(api.getGeneration(), generationBeforeMinimize + 1, 'registered minimize handler must invalidate generation');
  assert.equal(api.timerCount(), 0, 'registered minimize handler must clear the pending timer');

  panel.restore();
  assert.equal(api.getState().running, true, 'restore must preserve running intent');
  assert.equal(api.timerCount(), 1, 'registered restore handler must schedule capture');
  const firstCapture = api.runNextTimer();
  await settle();
  const firstFrame = messages.filter(message => message.channel === 'frame').at(-1).payload;
  assert.ok(firstFrame, 'restore must lead to a capture frame');
  const frameCountBeforeMinimize = messages.filter(message => message.channel === 'frame').length;
  const staleGeneration = firstFrame.generation;

  panel.minimize();
  assert.equal(api.timerCount(), 0);
  assert.equal(api.getState().running, true);
  api.frameDone({ sender: panel.webContents }, {
    frameId: firstFrame.frameId,
    generation: staleGeneration,
    count: firstFrame.count,
    invalid: firstFrame.invalid,
  });
  await firstCapture;
  await settle();
  assert.equal(api.getInFlight(), false, 'late ACK must release the old frame');
  assert.equal(api.timerCount(), 0, 'late ACK while minimized must not restart capture');
  assert.equal(messages.filter(message => message.channel === 'frame').length, frameCountBeforeMinimize);

  panel.restore();
  assert.equal(api.getState().running, true);
  assert.equal(api.timerCount(), 1, 'restore after late ACK must restart the running intent');
  const secondCapture = api.runNextTimer();
  await settle();
  const secondFrame = messages.filter(message => message.channel === 'frame').at(-1).payload;
  assert.ok(secondFrame.generation > staleGeneration, 'restored capture must use a new generation');
  api.frameDone({ sender: panel.webContents }, {
    frameId: secondFrame.frameId,
    generation: secondFrame.generation,
    count: secondFrame.count,
    invalid: secondFrame.invalid,
  });
  await secondCapture;
  await settle();

  await api.invokeCommand('pause');
  assert.equal(api.getState().running, false);
  panel.minimize();
  panel.restore();
  assert.equal(api.getState().running, false, 'minimize/restore must preserve paused intent');
  assert.equal(api.timerCount(), 0, 'paused restore must not schedule capture');
}

async function testMinimizedPanelKeepsSamplingForVisibleScope() {
  const { api, panel } = await loadBootstrappedMain();
  const scope = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 560, height: 360 }),
    setBounds() {},
    isVisible: () => true,
    isMinimized: () => false,
    webContents: { send() {} },
  };
  api.setScopeWindow('histogram', scope);
  panel.minimize();
  assert.equal(api.getState().running, true, 'minimizing the panel must preserve user run intent');
  assert.equal(api.timerCount(), 1, 'minimize event must schedule capture for a visible detached Scope');
  panel.restore();

  const noScope = await loadBootstrappedMain();
  noScope.panel.minimize();
  assert.equal(noScope.api.timerCount(), 0, 'minimize event must stop scheduling when no Scope is visible');

  const paused = await loadBootstrappedMain();
  paused.api.setScopeWindow('histogram', scope);
  await paused.api.invokeCommand('pause');
  paused.panel.minimize();
  assert.equal(paused.api.getState().running, false, 'minimize must preserve a paused user intent');
  assert.equal(paused.api.timerCount(), 0, 'a visible Scope must not resume a manually paused capture');
}

function testPrimaryControlsDispatchOneCommandPerClick() {
  const controls = ['select', 'pause', 'bars'].map(action => ({
    dataset: { action }, listeners: [],
    addEventListener(type, listener) { if (type === 'click') this.listeners.push(listener); },
  }));
  const commands = [];
  const context = {
    all(selector) {
      assert.equal(selector, '[data-action="select"], [data-action="pause"], [data-action="bars"]');
      return controls;
    },
    window: { scopes: { command: (...args) => commands.push(args) } },
  };
  const start = rendererSource.indexOf('function bindPrimaryCommands(){');
  const end = rendererSource.indexOf('\nbindPrimaryCommands();', start);
  assert.ok(start >= 0 && end > start, 'renderer must define and invoke the primary action binder');
  vm.runInNewContext(`${rendererSource.slice(start, end)}\nbindPrimaryCommands();`, context, { filename: 'renderer-primary-actions.js' });
  for (const control of controls) {
    assert.equal(control.listeners.length, 1, `${control.dataset.action} must have one listener`);
    control.listeners[0]();
  }
  assert.equal(commands.length, 3, 'one click per primary control must dispatch exactly one command');
  assert.deepEqual(commands.map(command => command[0]), ['select', 'pause', 'source']);
  assert.equal(commands[2][1]?.source, 'bars');
}

function testStatusRecoveryActionsDispatchExistingCommands() {
  const controls = ['reselect', 'retry', 'move-out'].map(statusAction => ({
    dataset: { statusAction }, listeners: [],
    addEventListener(type, listener) { if (type === 'click') this.listeners.push(listener); },
  }));
  const commands = [];
  const context = {
    all(selector) {
      assert.equal(selector, '[data-status-action]');
      return controls;
    },
    window: { scopes: { command: action => { commands.push(action); return Promise.resolve(); } } },
  };
  const start = rendererSource.indexOf('function bindStatusActions(){');
  const end = rendererSource.indexOf('\nbindStatusActions();', start);
  assert.ok(start >= 0 && end > start, 'renderer must define and invoke the status action binder');
  vm.runInNewContext(`${rendererSource.slice(start, end)}\nbindStatusActions();`, context, { filename: 'renderer-status-actions.js' });
  for (const control of controls) {
    assert.equal(control.listeners.length, 1, `${control.dataset.statusAction} must have one listener`);
    control.listeners[0]();
  }
  assert.deepEqual(commands, ['select', 'retry', 'relocate-panel']);
}

function testReferenceStatusUsesStaticReferenceProjection() {
  const node = () => {
    let textContent='';
    return { get textContent(){return textContent;}, set textContent(value){this.textMutations=(this.textMutations||0)+1;textContent=value;}, hidden:false, disabled:false, dataset:{}, attributes:{}, classList:{toggle(){}}, setAttribute(key,value){this.attributes[key]=value;} };
  };
  const nodes = new Map(['status-source','status-lifecycle','status-rate','status-updated','status-backend','dimensions','footer-source','footer-backend','footer-version','source-screen','source-reference','bars','run-status','state-detail','status-reselect','status-retry','move-out','status-diagnostic','warning','status-warning','scope-status','scope-status-announcer'].map(id => { const item=node();item.id=id;return [id,item]; }));
  const referenceCounts = [node()];
  const context = {
    $: id => nodes.get(id) || null,
    all: selector => selector === '[data-reference-count]' ? referenceCounts : [],
    setText(target, value) { const targetNode = typeof target === 'string' ? nodes.get(target) : target; if (targetNode) targetNode.textContent = value; },
    t: key => ({'chart.vector':'矢量示波器','status.static':'静态参考','status.demo':'演示数据','status.running':'运行中','status.paused':'已暂停','status.autoPaused':'已暂停（无可见图表）','status.autoStandby':'采样待机（图表已收起）','status.autoPausedNoViews':'所有图表均已隐藏或最小化，采样已暂停','status.standbyRestoreHint':'恢复任一图表将自动继续采样','status.lastFrame':'最后帧 {age} 秒前','status.noFrame':'等待数据','app.version':'测试版本','warning.overlap':'重叠'}[key] || key),
    currentSource: next => next.comparisonMode==='B'?'reference':next.source, sourceText: () => '参考 B', lifecycleText:{running:'status.running',paused:'status.paused'},
    formatRate: rate => `${Number(rate).toFixed(2)} Hz`, formatTime: () => '旧屏幕时间', backendText: value => value,
    activeB: () => ({width:800,height:600}), referenceStore: {size:2}, lastFrameAt: Date.now(), lastDimensions: {width:320,height:240},
    currentReference: () => ({name:'reference.png'}), comparisonMode:'B', viewMode:'vectorscope',
    state: {}, metadata: null, chartLabelKeys:{vectorscope:'chart.vector'}, referencePanel:false,
    document:{title:'',querySelector(){return null;}},
    warningText(next, frame) { if (next.productError || next.productLifecycle === 'error') return next.productError || '捕获错误'; if (next.productLifecycle === 'recovery-required') return next.recoveryReason || '需重新框选'; if (frame?.overlap && context.currentSource(next) === 'screen') return '重叠'; return ''; },
  };
  const start = rendererSource.indexOf('function projectStatus(');
  const end = rendererSource.indexOf('\nfunction clearRenderedData', start);
  assert.ok(start >= 0 && end > start, 'renderer must expose its status projection function');
  const runtime=vm.createContext({
    ...context,
    next: {source:'screen',comparisonMode:'B',rect:{x:0,y:0,width:2560,height:1440},running:false,captureBackend:'gdi',version:'test',productLifecycle:'paused'},
    frame: {overlap:true,actualRate:5,captureBackend:'gdi'},
  });
  const lifecycleStart=rendererSource.indexOf('function lifecycleTextValue('),lifecycleEnd=rendererSource.indexOf('\nfunction formatRate',lifecycleStart);
  vm.runInContext(`${rendererSource.slice(lifecycleStart,lifecycleEnd)}\n${rendererSource.slice(start, end)}\nprojectStatus(next, frame);`,runtime,{filename:'renderer-status-projection.js'});
  assert.equal(nodes.get('dimensions').textContent, '800 × 600', 'B dimensions must update the real dimensions element from selected reference analysis');
  assert.equal(context.document.title, '矢量示波器 · 参考 B', 'detached Scope title must include its chart and projected source');
  assert.equal(nodes.get('status-rate').textContent, '—', 'static B must not inherit the previous A refresh rate');
  assert.equal(nodes.get('status-updated').textContent, '静态参考', 'B must identify static freshness instead of old A time');
  assert.equal(referenceCounts[0].textContent, '2', 'the real data-reference-count hook must be updated');
  assert.equal(nodes.get('status-warning').hidden, true, 'stale A overlap must not warn while viewing B');
  assert.equal(nodes.get('status-reselect').hidden, true, 'static B must not expose reselection');
  assert.equal(nodes.get('status-retry').hidden, true, 'static B must not expose retry');
  assert.equal(nodes.get('move-out').hidden, true, 'stale A overlap must not expose relocate while viewing B');
  assert.equal(nodes.get('status-diagnostic').hidden, true, 'static B must not expose diagnostics');
  runtime.autoPaused = {...runtime.next,comparisonMode:'A',source:'screen',running:true,autoPausedReason:'no-visible-chart-consumers'};
  runtime.comparisonMode = 'A';
  context.comparisonMode = 'A';
  vm.runInContext('projectStatus(autoPaused,null);',runtime);
  assert.equal(nodes.get('run-status').textContent, '采样待机（图表已收起）', 'auto-pause must replace the conflicting running lifecycle label');
  const announcementAfterAutoPause = nodes.get('scope-status-announcer').textContent;
  const announcementMutations = nodes.get('scope-status-announcer').textMutations;
  runtime.lastFrameAt = Date.now() - 1000;
  vm.runInContext('projectStatus(autoPaused,null);',runtime);
  assert.equal(nodes.get('scope-status-announcer').textContent, announcementAfterAutoPause, 'per-second freshness updates must not change the live announcement');
  assert.equal(nodes.get('scope-status-announcer').textMutations, announcementMutations, 'per-second freshness updates must not mutate the live announcement node');
  assert.match(nodes.get('scope-status').textContent, /最后帧/, 'visual Scope status must retain freshness information');
  vm.runInContext("projectStatus({...autoPaused,autoPausedReason:null},null);",runtime);
  assert.notEqual(nodes.get('scope-status-announcer').textContent, announcementAfterAutoPause, 'important lifecycle changes must update the live announcement');
  runtime.autoPausedB={...runtime.autoPaused,comparisonMode:'B'};
  context.comparisonMode='B';
  vm.runInContext('projectStatus(autoPausedB,null);',runtime);
  assert.equal(nodes.get('run-status').textContent,'静态参考','static reference B must take precedence over stale screen auto-pause metadata');
  context.comparisonMode='A';
  vm.runInContext("projectStatus({...next,productLifecycle:'recovery-required',recoveryReason:'显示器配置发生变化'},null);",runtime);
  assert.equal(nodes.get('status-warning').hidden, false, 'recovery must expose a warning');
  assert.equal(nodes.get('status-reselect').hidden, false, 'recovery must expose reselection');
  assert.equal(nodes.get('status-retry').hidden, true, 'recovery must not expose retry');
  assert.equal(nodes.get('status-diagnostic').hidden, false, 'recovery must expose diagnostics');
  vm.runInContext("projectStatus({...next,productLifecycle:'error',productError:'捕获失败'},null);",runtime);
  assert.equal(nodes.get('status-reselect').hidden, true, 'error must not expose reselection');
  assert.equal(nodes.get('status-retry').hidden, false, 'error must expose retry');
  assert.equal(nodes.get('status-diagnostic').hidden, false, 'error must expose diagnostics');
  vm.runInContext("projectStatus({...next,comparisonMode:'A',productLifecycle:'paused',productError:null}, {overlap:true});",runtime);
  assert.equal(nodes.get('status-warning').hidden, false, 'overlap must expose a warning');
  assert.equal(nodes.get('move-out').hidden, false, 'overlap must expose relocate');
  assert.equal(nodes.get('status-reselect').hidden, true, 'overlap must not expose reselection');
  assert.equal(nodes.get('status-retry').hidden, true, 'overlap must not expose retry');
  assert.equal(nodes.get('status-diagnostic').hidden, true, 'overlap must not expose diagnostics');
  vm.runInContext("projectStatus({...next,source:'bars',comparisonMode:'A'},null);",runtime);
  assert.equal(nodes.get('bars').attributes['aria-pressed'], 'true', 'bars source button must become active when bars is selected');
  assert.equal(nodes.get('dimensions').textContent, '320 × 240', 'bars must not reuse the stale screen rectangle');
  assert.equal((rendererSource.match(/localStorage\.getItem\('screen-scopes\.sidebar-focus\.v1'\)/g)||[]).length, 1, 'focus preference must be read once during initialization');
  assert.match(rendererSource, /let savedFocusMode=false;try\{savedFocusMode=localStorage\.getItem\('screen-scopes\.sidebar-focus\.v1'\)==='true';\}catch\{\}setFocusMode\(savedFocusMode,\{initialize:true\}\);/);
  assert.doesNotMatch(rendererSource.slice(0, rendererSource.indexOf("let savedFocusMode=false;")), /setFocusMode\(false(?:,\{initialize:true\})?\);/, 'initialization must not overwrite saved focus state before reading it');
}

async function testSourceReferenceKeepsScreenIntent() {
  const { api } = await loadBootstrappedMain();
  await api.invokeCommand('pause');
  assert.equal(api.getState().running, false);
  await api.invokeCommand('bars');
  await api.invokeCommand('source', { source: 'reference' });
  assert.equal(api.getState().comparisonMode, 'B');
  assert.equal(api.getState().source, 'bars', 'B must not replace the active capture source');
  assert.equal(api.getState().running, false, 'reference B must stop capture scheduling');
  api.setRect({ x: 0, y: 0, width: 4, height: 4 });
  await api.invokeCommand('source', { source: 'screen' });
  assert.equal(api.getState().source, 'screen');
  assert.equal(api.getState().running, false, 'returning to A must honor the prior paused screen intent');
}

async function testLayoutActionsUseMainWorkflow() {
  const { api } = await loadBootstrappedMain();
  const split = await api.invokeCommand('layout-action', { action: 'split-all' });
  assert.equal(Array.from(split.detachedScopes).join(','), 'histogram,vectorscope,waveform');
  const attached = await api.invokeCommand('layout-action', { action: 'attach-all' });
  assert.equal(attached.mode, 'combined');
  assert.equal(Array.from(attached.detachedScopes).length, 0);
}

async function testRelocatePanelUsesClearWorkArea() {
  const { api } = await loadBootstrappedMain();
  api.setRect({ x: 0, y: 0, width: 100, height: 100 });
  const result = api.relocatePanel();
  assert.equal(result.moved, true);
  assert.ok(result.bounds.x >= 0 && result.bounds.y >= 0, 'relocated panel must remain in a display work area');
}

async function testPauseDuringInit() {
  const { api, panel } = loadMain();
  const request = await selectRegion(api);
  await api.invokeCommand('pause');
  assert.equal(api.getState().running, false, 'pause must remain paused while init is pending');
  sendResponse(api, initResponse(request));
  await settle();
  assert.equal(api.getState().running, false, 'init completion must not resume a paused selection');
  assert.equal(api.getDxgiInitializedRect().x, 0);
  assert.ok(panel);
}

async function testDxgiRetryAfterInitFailure() {
  const { api, panel, messages } = loadMain();
  api.setMonitors([{ x: 0, y: 0, width: 100, height: 100, device: 'display-1' }]);
  const firstInit = await selectRegion(api, 8);
  const generation = api.getGeneration();
  sendResponse(api, initResponse(firstInit, 'DXGI_DEVICE_REMOVED'));
  await settle();
  assert.equal(api.getState().running, false, 'DXGI init failure must pause sampling');
  assert.match(api.getState().message, /DXGI 初始化失败/);
  assert.equal(api.getDxgiInitializedRect(), null);

  const retry = api.invokeCommand('retry');
  await settle();
  const retryInit = api.requests().at(-1);
  assert.equal(retryInit.op, 'init', 'retry must issue a fresh DXGI init');
  assert.deepEqual({ x: retryInit.x, y: retryInit.y, width: retryInit.width, height: retryInit.height }, { x: 8, y: 0, width: 4, height: 4 });
  sendResponse(api, initResponse(retryInit));
  await retry;
  await settle();
  const retryGeneration = api.getGeneration();
  assert.ok(retryGeneration > generation, 'retry must advance the lifecycle generation after a failed init');
  assert.equal(api.getState().running, true, 'successful retry must resume sampling');
  assert.deepEqual(
    { x: api.getDxgiInitializedRect().x, y: api.getDxgiInitializedRect().y, width: api.getDxgiInitializedRect().width, height: api.getDxgiInitializedRect().height },
    { x: 8, y: 0, width: 4, height: 4 },
  );

  const capture = api.runNextTimer();
  await settle();
  const captureRequest = api.requests().at(-1);
  assert.equal(captureRequest.op, 'capture', 'retry must schedule a capture after init');
  sendBinary(api, captureRequest, Buffer.alloc(4 * 4 * 4));
  await capture;
  await settle();
  const frame = messages.filter(message => message.channel === 'frame').at(-1);
  assert.ok(frame, 'retry must deliver a new frame');
  assert.equal(frame.payload.generation, retryGeneration);
  api.frameDone({ sender: panel.webContents }, { frameId: frame.payload.frameId, generation: retryGeneration, count: 16, invalid: 0 });
  assert.equal(api.getInFlight(), false, 'frame ACK must release retry capture');
}

async function testSourceSwitch(source, fail) {
  const { api } = loadMain();
  const request = await selectRegion(api);
  if (source === 'bars') await api.invokeCommand('bars');
  else await api.invokeCommand('image', { width: 1, height: 1, bytes: Buffer.alloc(4) });
  const state = api.getState();
  assert.equal(state.source, source);
  const expectedMessage = state.message;
  sendResponse(api, initResponse(request, fail ? 'init failed' : null));
  await settle();
  assert.equal(api.getState().source, source);
  assert.equal(api.getState().running, true, `${source} switch must remain runnable`);
  assert.equal(api.getState().message, expectedMessage, 'obsolete init failure must not clobber the new source');
  assert.equal(api.getDxgiInitPending(), null);
  assert.ok(api.timerCount() > 0, `${source} must be scheduled after obsolete init release`);
}

async function testSerializedInitAndCache() {
  const { api } = loadMain();
  const first = await selectRegion(api, 0);
  const secondPromise = selectRegion(api, 10);
  await settle();
  assert.equal(api.requests().filter(request => request.op === 'init').length, 1, 'new region must wait for the old init');
  sendResponse(api, initResponse(first));
  await settle();
  const requests = api.requests().filter(request => request.op === 'init');
  assert.equal(requests.length, 2, 'new region init must be serialized after old completion');
  assert.equal(api.getDxgiInitializedRect(), null, 'obsolete init must not populate the new cache');
  sendResponse(api, initResponse(requests[1]));
  await secondPromise;
  await settle();
  assert.equal(api.getDxgiInitializedRect().x, 10);
}

async function testNoDuplicateForRateAndBorder() {
  const { api } = loadMain();
  const request = await selectRegion(api);
  await api.invokeCommand('rate', 5);
  await api.invokeCommand('border', false);
  assert.equal(api.requests().filter(item => item.op === 'init').length, 1);
  sendResponse(api, initResponse(request));
  await settle();
  assert.equal(api.getDxgiInitializedRect().x, 0);
}

async function testOldCaptureRejection() {
  const { api } = loadMain();
  const init = await selectRegion(api);
  sendResponse(api, initResponse(init));
  await settle();
  const capture = api.capture();
  await settle();
  const request = api.requests().at(-1);
  assert.equal(request.op, 'capture');
  await api.invokeCommand('bars');
  sendResponse(api, { id: request.id, error: 'old capture failed' });
  await capture;
  assert.equal(api.getState().source, 'bars');
  assert.equal(api.getState().running, true, 'old capture failure must not pause the new source');
  assert.equal(api.getState().message, '测试彩条 · 屏幕捕获暂停');
}

async function testStaleCaptureDoesNotDeliverAfterRegionSwitch() {
  const { api, panel, messages } = loadMain();
  api.setMonitors([{ x: 0, y: 0, width: 100, height: 100, device: 'display-1' }]);

  const firstInit = await selectRegion(api, 0);
  sendResponse(api, initResponse(firstInit));
  await settle();
  const firstGeneration = api.getGeneration();
  const oldCapture = api.capture();
  await settle();
  const oldCaptureRequest = api.requests().at(-1);
  assert.equal(oldCaptureRequest.op, 'capture');
  const frameCountBeforeOldResponse = messages.filter(message => message.channel === 'frame').length;
  assert.equal(frameCountBeforeOldResponse, 0, 'no frame should precede the first capture response');

  const secondInit = await selectRegion(api, 10);
  await settle();
  const secondGeneration = api.getGeneration();
  assert.equal(secondGeneration, firstGeneration + 1, 'region switch must advance generation');
  assert.equal(secondInit.op, 'init');
  assert.deepEqual(
    { x: secondInit.x, y: secondInit.y, width: secondInit.width, height: secondInit.height },
    { x: 10, y: 0, width: 4, height: 4 },
  );

  sendBinary(api, oldCaptureRequest, Buffer.alloc(4 * 4 * 4));
  await oldCapture;
  assert.equal(
    messages.filter(message => message.channel === 'frame').length,
    frameCountBeforeOldResponse,
    'stale successful capture must not send a frame after region switch',
  );

  sendResponse(api, initResponse(secondInit));
  await settle();
  const scheduledCapture = api.runNextTimer();
  assert.ok(scheduledCapture, 'new init completion must schedule a capture');
  await settle();
  const newCaptureRequest = api.requests().at(-1);
  assert.equal(newCaptureRequest.op, 'capture');
  assert.equal(newCaptureRequest.width, 4);
  assert.equal(newCaptureRequest.height, 4);
  sendBinary(api, newCaptureRequest, Buffer.alloc(4 * 4 * 4));
  await scheduledCapture;
  await settle();

  const frames = messages.filter(message => message.channel === 'frame');
  assert.equal(frames.length, frameCountBeforeOldResponse + 1, 'only the current capture may deliver a frame');
  assert.equal(frames.at(-1).payload.generation, secondGeneration);
  assert.equal(frames.at(-1).payload.count, 16);
  assert.equal(frames.at(-1).payload.invalid, 0);
  api.frameDone(
    { sender: panel.webContents },
    { frameId: frames.at(-1).payload.frameId, generation: secondGeneration, count: 16, invalid: 0 },
  );
}

async function testStaleDxgiFrameIsNotCountedAsNew() {
  const { api, panel, messages } = loadMain();
  api.setMonitors([{ x: 0, y: 0, width: 100, height: 100, device: 'display-1' }]);
  const init = await selectRegion(api);
  sendResponse(api, initResponse(init));
  await settle();
  const capture = api.runNextTimer();
  await settle();
  const request = api.requests().at(-1);
  assert.equal(request.op, 'capture');
  sendBinary(api, request, Buffer.alloc(4 * 4 * 4), false);
  await capture;
  await settle();
  assert.equal(messages.filter(message => message.channel === 'frame').length, 0, 'DXGI fresh=false must not reach analysis/render');
  assert.equal(api.getInFlight(), false);
  assert.ok(api.timerCount() > 0, 'stale frame must schedule the next cadence without counting an ACK');
  assert.equal(api.getActiveFrame(), null);
  assert.ok(panel);
}

async function testFrameAckWatchdogReleasesCapture() {
  const { api, panel, messages } = loadMain();
  api.setMonitors([{ x: 0, y: 0, width: 100, height: 100, device: 'display-1' }]);
  const init = await selectRegion(api);
  sendResponse(api, initResponse(init));
  await settle();
  const capture = api.runNextTimer();
  await settle();
  const request = api.requests().at(-1);
  sendBinary(api, request, Buffer.alloc(4 * 4 * 4), true);
  await capture;
  await settle();
  assert.equal(messages.filter(message => message.channel === 'frame').length, 1);
  assert.equal(api.getInFlight(), true);
  api.runNextTimer();
  assert.equal(api.getInFlight(), false, 'missing ACK must release the in-flight frame');
  assert.equal(api.getState().running, false, 'missing ACK must pause sampling with an error');
  assert.match(api.getState().message, /确认超时/);
  assert.ok(panel);
}

async function testStaleFrameAck() {
  const { api, panel } = loadMain();
  api.setActiveFrame({ id: 10, started: 1, sentAt: 1, generation: 0 });
  const before = api.getInFlight();
  assert.equal(before, true);
  api.frameDone({ sender: panel.webContents }, { frameId: 9 });
  assert.equal(api.getInFlight(), before);
  assert.equal(api.getActiveFrame().id, 10);
  assert.equal(api.getState().source, 'bars');
}

async function testCaptureBackendAndAffinityFallback() {
  assert.equal(loadMain([]).api.getBackend(), 'dxgi', 'no backend argument must select DXGI');
  assert.equal(loadMain(['--backend=electron']).api.getBackend(), 'electron', 'Electron remains explicit');
  assert.equal(loadMain(['--backend=dxgi', '--backend=gdi']).api.getBackend(), 'gdi', 'the last explicit backend wins');

  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-affinity-'));
  const { createLayout, serializeLayout, LAYOUT_MODES } = require('../layout-state.cjs');
  fs.writeFileSync(path.join(fixtureRoot, 'layout.json'), serializeLayout(createLayout({
    mode: LAYOUT_MODES.SPLIT,
    windows: { histogram: { bounds: null, visible: true, alwaysOnTop: true, minimized: false, detached: true } },
  })), 'utf8');
  const fixtureArgs = [`--user-data-dir=${fixtureRoot}`];
  const disabled = loadMain([...fixtureArgs]);
  let disabledProtectionCalls = 0;
  const disabledWindow = {
    isDestroyed() { return false; },
    getNativeWindowHandle() { return Buffer.alloc(8); },
    setContentProtection() { disabledProtectionCalls += 1; },
    showInactive() {},
    webContents: { send() {} },
  };
  disabled.api.setScopeWindow('histogram', disabledWindow);
  await disabled.api.protectAndShowWindow('histogram', disabledWindow);
  assert.equal(disabledProtectionCalls, 0, 'capture exclusion is opt-in and must stay off by default');

  const { api } = loadMain([...fixtureArgs, '--backend=dxgi', '--scope-capture-exclusion']);
  const writes = [];
  const native = { stdin: { writable: true, write(value) { writes.push(JSON.parse(value)); } }, kill() {} };
  api.setNative(native);
  let visible = false;
  const order = [];
  const window = {
    destroyed: false,
    isDestroyed() { return this.destroyed; },
    getNativeWindowHandle() { const handle = Buffer.alloc(8); handle.writeBigUInt64LE(42n); return handle; },
    setContentProtection(value) { order.push(`applied:${value}`); },
    showInactive() { visible = true; order.push('show'); },
    webContents: { send() {} },
  };
  api.setScopeWindow('histogram', window);
  const pending = api.protectAndShowWindow('histogram', window);
  assert.deepEqual(order, ['applied:true'], 'Electron must apply protection before query and show');
  assert.equal(writes[0].op, 'display-affinity');
  api.consumeNative(Buffer.from(`${JSON.stringify({ id: writes[0].id, displayAffinity: { requested: true, verified: false, affinity: 0 } })}\n`));
  await pending;
  assert.equal(visible, true, 'failed affinity verification must not hide the Scope');
  assert.equal(api.getCaptureProtection().histogram.applied, true);
  assert.equal(api.getCaptureProtection().histogram.affinityVerified, false);
  assert.match(api.getState().captureProtectionWarning, /仍可能进入采样/);
  assert.deepEqual(order, ['applied:true', 'show']);
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

async function main() {
  await testReferenceGroupReplacementGuard();
  await testRapidRegionSwitch();
  await testCancelledSelectionKeepsPausedIntent();
  await testSingleClickSelectsContainingMonitor();
  await testSingleClickUsesPhysicalPointer();
  await testDragKeepsCustomCrossScreenRectangle();
  await testInvalidClickCancelsWithoutSelection();
  await testMinimizeRestoreUsesRegisteredHandlers();
  await testMinimizedPanelKeepsSamplingForVisibleScope();
  testPrimaryControlsDispatchOneCommandPerClick();
  testStatusRecoveryActionsDispatchExistingCommands();
  testReferenceStatusUsesStaticReferenceProjection();
  await testSourceReferenceKeepsScreenIntent();
  await testLayoutActionsUseMainWorkflow();
  await testRelocatePanelUsesClearWorkArea();
  await testPauseDuringInit();
  await testDxgiRetryAfterInitFailure();
  await testSourceSwitch('bars', false);
  await testSourceSwitch('bars', true);
  await testSourceSwitch('image', false);
  await testSourceSwitch('image', true);
  await testSerializedInitAndCache();
  await testNoDuplicateForRateAndBorder();
  await testOldCaptureRejection();
  await testStaleCaptureDoesNotDeliverAfterRegionSwitch();
  await testStaleDxgiFrameIsNotCountedAsNew();
  await testFrameAckWatchdogReleasesCapture();
  await testStaleFrameAck();
  await testCaptureBackendAndAffinityFallback();
  console.log(JSON.stringify({ status: 'ok', test: 'resident-main-lifecycle', pixelsPersisted: false }));
}

async function testReferenceGroupReplacementGuard() {
  const {api,panel,messages,electron}=loadMain();
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'scopes-reference-group-'));
  const filePath=path.join(temporary,'group.json');
  const bytes=new Uint8Array(16);for(let i=0;i<16;i+=4)bytes.set([0,0,255,255],i);
  const analysis=require('../analyze.js').analyze({width:2,height:2,bytes,segments:[{x:0,y:0,width:2,height:2}],sampleWidth:320});
  const cloned=require('../reference-comparison.js').cloneAnalysis(analysis);
  const reference={id:'red',name:'red.png',analysis:{...cloned,sample:Array.from(cloned.sample)}};
  const group={schemaVersion:1,references:[reference],selectedId:'red',originalPixelsPersisted:false};
  let response=0,prompts=0;
  electron.dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filePath]});
  electron.dialog.showMessageBox=async()=>{prompts++;return {response};};
  try{
    await api.invokeCommand('sync-reference-group',group);
    const before=JSON.stringify(api.getReferenceGroup());messages.length=0;
    fs.writeFileSync(filePath,JSON.stringify({...group,selectedId:'new',references:[{...reference,id:'new'}]}));
    assert.equal((await api.invokeCommand('load-reference-group')).canceled,true);
    assert.equal(JSON.stringify(api.getReferenceGroup()),before,'cancel must preserve the entire current group');
    assert.equal(messages.filter(item=>item.channel==='reference-group').length,0,'cancel must not broadcast replacement');
    response=1;await api.invokeCommand('load-reference-group');
    assert.equal(api.getReferenceGroup().selectedId,'new');
    const accepted=JSON.stringify(api.getReferenceGroup());
    fs.writeFileSync(filePath,JSON.stringify({...group,references:[{...reference,analysis:{}}]}));
    await assert.rejects(api.invokeCommand('load-reference-group'),/无效分析记录/);
    assert.equal(prompts,2,'invalid groups must be rejected before prompting');
    assert.equal(JSON.stringify(api.getReferenceGroup()),accepted,'invalid file must leave current group intact');
    let restored=false,shown=false,focused=false;
    panel.isMinimized=()=>true;panel.restore=()=>{restored=true;};panel.show=()=>{shown=true;};panel.focus=()=>{focused=true;};
    await api.invokeCommand('show-panel');assert.ok(restored&&shown&&focused,'show-panel restores, shows and focuses the controller');
    const scopeSender={};api.setScopeWindow('histogram',{webContents:scopeSender,isDestroyed:()=>false,isVisible:()=>true,getBounds:()=>({x:0,y:0,width:560,height:360})});
    const quitCallsBefore=api.quitCalls();
    assert.equal((await api.invokeCommand('window-close',undefined,scopeSender)).ok,false,'closing an independent Scope must not quit the application');
    assert.equal(api.quitCalls(),quitCallsBefore,'independent Scope close must not call app.quit');
    assert.equal((await api.invokeCommand('window-close')).ok,true,'closing the main panel requests application exit');
    assert.equal(api.quitCalls(),quitCallsBefore+1,'main panel close must call app.quit');
  }finally{fs.rmSync(temporary,{recursive:true,force:true});}
}

const watchdog = setTimeout(() => {
  console.error(new Error('resident-main-lifecycle watchdog timed out'));
  process.exit(1);
}, 5000);
main().then(
  () => clearTimeout(watchdog),
  error => { clearTimeout(watchdog); console.error(error); process.exitCode = 1; },
);
