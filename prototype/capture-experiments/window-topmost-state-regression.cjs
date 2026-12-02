'use strict';

// Exercise the real main-process event and command handlers without opening windows.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createLayout, serializeLayout } = require('../layout-state.cjs');

const mainPath = path.resolve(__dirname, '..', 'main.cjs');

function loadMain(savedTopmost = true, traceEnabled = false) {
  const commands = new Map();
  const timers = new Map();
  const writes = [];
  const traceLines = [];
  let tracesCreated = 0;
  let nextTimer = 0;
  let selectedLayout;
  const fixturePath = path.join(__dirname, 'selected-layout.fixture.json');
  const fakeFs = {
    ...fs,
    existsSync: () => false,
    readFileSync(file, ...args) {
      return file === fixturePath ? selectedLayout : fs.readFileSync(file, ...args);
    },
    mkdirSync() {},
    writeFileSync(file, value) { writes.push({ file, value }); },
    appendFileSync(_file, value) { traceLines.push(JSON.parse(value)); },
  };
  const electron = {
    app: {
      commandLine: { appendSwitch() {} }, disableHardwareAcceleration() {}, setPath() {},
      requestSingleInstanceLock: () => false, quit() {}, on() {},
    },
    BrowserWindow: class {},
    ipcMain: { on() {}, handle(name, callback) { commands.set(name, callback); } },
    screen: { getAllDisplays: () => [] },
    desktopCapturer: {},
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [fixturePath] }) },
  };
  const moduleObject = { exports: {} };
  const localRequire = id => {
    if (id === 'electron') return electron;
    if (id === 'node:fs') return fakeFs;
    if (id === './window-state-trace.cjs') return {
      createWindowStateTrace(options) {
        tracesCreated += 1;
        return require('../window-state-trace.cjs').createWindowStateTrace({
          ...options, fs: fakeFs,
          setInterval(callback) { const timer = ++nextTimer; timers.set(timer, callback); return timer; },
          clearInterval(timer) { timers.delete(timer); },
        });
      },
    };
    return require(id.startsWith('.') ? path.resolve(path.dirname(mainPath), id) : id);
  };
  vm.runInNewContext(`${fs.readFileSync(mainPath, 'utf8')}
module.exports = {
  bindViewWindowEvents, trackWindowLayout, persistLayoutState,
  consumeNative, callNative, setNative(value) { native = value; },
  enforceWindowZOrder,
  disposeTrace() { windowStateTrace?.dispose(); },
  get layout() { return layoutState; }, get state() { return state; },
  register(id, window) { viewWindows[id] = window; if (id === 'panel') panel = window; },
  setLayout(value) { layoutState = value; state.alwaysOnTop = value.windows.panel.alwaysOnTop; },
};`, {
    Buffer, console, performance, require: localRequire,
    process: { ...process, argv: ['node', mainPath, ...(traceEnabled ? ['--window-state-trace'] : [])] },
    __dirname: path.dirname(mainPath), __filename: mainPath,
    module: moduleObject, exports: moduleObject.exports,
    setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); }, setInterval() {}, clearInterval() {},
  }, { filename: mainPath });
  const api = moduleObject.exports;
  api.setLayout(createLayout({ windows: {
    panel: { alwaysOnTop: savedTopmost },
    histogram: { alwaysOnTop: savedTopmost, detached: true },
  } }));
  const makeWindow = id => {
    const window = Object.assign(new EventEmitter(), {
      topmost: savedTopmost, requested: [], levels: [], visible: true,
      webContents: { send() {} },
      destroyed: false, minimized: false, maximized: false,
      isDestroyed() { return this.destroyed; }, isMinimized() { return this.minimized; },
      isMaximized() { return this.maximized; },
      isVisible() { return this.visible; },
      isAlwaysOnTop() { return this.topmost; },
      getNativeWindowHandle() { const handle = Buffer.alloc(8); handle.writeBigUInt64LE(42n); return handle; },
      getBounds: () => ({ x: 0, y: 0, width: 300, height: 200 }),
      setAlwaysOnTop(value, level) { this.requested.push(value); this.levels.push(value ? level : 'normal'); this.topmost = value; this.emit('always-on-top-changed'); },
      show() { this.visible = true; this.emit('show'); },
      hide() { this.visible = false; this.emit('hide'); },
      focus() {},
    });
    api.register(id, window);
    api.bindViewWindowEvents(id, window);
    return window;
  };
  return {
    api, writes, makeWindow, timers, traceLines, get tracesCreated() { return tracesCreated; },
    command: (action, value, panel) => commands.get('command')({ sender: panel.webContents }, action, value),
    selectLayout(topmost) {
      selectedLayout = serializeLayout(createLayout({ windows: { panel: { alwaysOnTop: topmost } } }));
    },
  };
}

async function run() {
  assert.equal(loadMain().tracesCreated, 0, 'tracing must stay disabled by default');
  // Source model, not a real desktop test. Electron v44.7.0 documents that
  // floating through status are below the Windows taskbar and pop-up-menu is above it:
  // https://github.com/electron/electron/blob/v44.7.0/docs/api/base-window.md#winsetalwaysontopflag-level-relativelevel
  // Activation reapplies that placement in NativeWindowViews::OnWidgetActivationChanged:
  // https://github.com/electron/electron/blob/v44.7.0/shell/browser/native_window_views.cc
  const taskbarBehindLevels = new Set(['floating', 'torn-off-menu', 'modal-panel', 'main-menu', 'status']);
  const activateLikeElectron44 = window => {
    if (taskbarBehindLevels.has(window.level)) window.topmost = false;
  };
  const floatingControl = { level: 'floating', topmost: true };
  activateLikeElectron44(floatingControl);
  assert.equal(floatingControl.topmost, false, 'source model reproduces the floating-level activation demotion');

  for (const id of ['panel', 'histogram']) {
    for (const event of ['move', 'resize', 'hide', 'always-on-top-changed', 'show', 'restore']) {
      const runtime = loadMain();
      const window = runtime.makeWindow(id);
      window.topmost = false;
      window.emit(event);
      assert.equal(runtime.api.layout.windows[id].alwaysOnTop, true, `${id}/${event}: observed state must not overwrite intent`);
      runtime.api.persistLayoutState();
      assert.equal(JSON.parse(runtime.writes.at(-1).value).windows[id].alwaysOnTop, true, `${id}/${event}: persist desired state`);
      if (event === 'show' || event === 'restore') assert.equal(window.requested.at(-1), true, `${id}/${event}: reapply intent`);
    }
  }

  for (const id of ['panel', 'histogram']) {
    const runtime = loadMain();
    const window = runtime.makeWindow(id);
    const nativeRequests = [];
    runtime.api.setNative({ stdin: { writable: true, write(line) {
      const request = JSON.parse(line);
      nativeRequests.push(request);
      runtime.api.consumeNative(Buffer.from(`${JSON.stringify({ id: request.id, zorder: { topmost: request.topmost } })}\n`));
    } } });
    await runtime.api.enforceWindowZOrder(id, window, true);
    assert.deepEqual(nativeRequests.map(request => request.op), ['zorder']);
    window.topmost = true;
    window.level = window.levels.at(-1);
    activateLikeElectron44(window);
    assert.equal(window.topmost, true, `${id}: modeled activation does not demote desired topmost`);
    assert.equal(window.level, 'pop-up-menu', `${id}: Windows uses Electron's documented above-taskbar level`);
    window.emit('focus');
    window.emit('always-on-top-changed');
    assert.equal(nativeRequests.length, 1, `${id}: focus and z-order events do not trigger compensation retries`);
    assert.equal(runtime.timers.size, 0, `${id}: no delayed z-order timer is scheduled`);
    await runtime.api.enforceWindowZOrder(id, window, false);
    assert.equal(window.levels.at(-1), 'normal');
    assert.equal(window.topmost, false, `${id}: explicit off remains non-topmost`);
    assert.equal(nativeRequests.at(-1).topmost, false);
    assert.equal(runtime.timers.size, 0);
  }

  for (const id of ['panel', 'histogram']) {
    const runtime = loadMain();
    const panel = runtime.makeWindow('panel');
    const window = id === 'panel' ? panel : runtime.makeWindow(id);
    await runtime.command(id === 'panel' ? 'top' : 'scope-top', id === 'panel' ? false : { id, topmost: false }, panel);
    assert.equal(runtime.api.layout.windows[id].alwaysOnTop, false, `${id}: explicit off updates intent`);
    window.topmost = true;
    window.emit('always-on-top-changed');
    window.emit('restore');
    assert.equal(window.requested.at(-1), false, `${id}: restore honors explicit off`);
    runtime.api.persistLayoutState();
    assert.equal(JSON.parse(runtime.writes.at(-1).value).windows[id].alwaysOnTop, false, `${id}: explicit off is saved`);
  }

  for (const topmost of [false, true]) {
    const runtime = loadMain(!topmost);
    const panel = runtime.makeWindow('panel');
    runtime.selectLayout(topmost);
    await runtime.command('load-layout', undefined, panel);
    assert.equal(runtime.api.state.alwaysOnTop, topmost, 'loaded intent must update the pin state');
    assert.equal(runtime.api.layout.windows.panel.alwaysOnTop, topmost, 'loaded intent must survive show/persist');
    assert.equal(panel.requested.at(-1), topmost, 'loaded intent must reach the window');
    assert.equal(JSON.parse(runtime.writes.at(-1).value).windows.panel.alwaysOnTop, topmost);
  }

  const failed = loadMain(false);
  const panel = failed.makeWindow('panel');
  failed.api.setNative({ stdin: { writable: true, write(line) {
    const request = JSON.parse(line);
    failed.api.consumeNative(Buffer.from(`${JSON.stringify({ id: request.id, error: 'injected z-order failure' })}\n`));
  } } });
  await assert.rejects(failed.command('top', true, panel), /injected z-order failure/);
  panel.topmost = false;
  panel.emit('always-on-top-changed');
  failed.api.persistLayoutState();
  assert.equal(failed.api.state.alwaysOnTop, true, 'failed native operation must preserve explicit intent');
  assert.equal(JSON.parse(failed.writes.at(-1).value).windows.panel.alwaysOnTop, true);

  const timedOut = loadMain();
  const livePanel = timedOut.makeWindow('panel');
  let kills = 0;
  timedOut.api.setNative({ kill() { kills += 1; }, stdin: { writable: true, write(line) {
    const request = JSON.parse(line);
    if (request.op === 'zorder') timedOut.api.consumeNative(Buffer.from(`${JSON.stringify({ id: request.id, zorder: { topmost: request.topmost } })}\n`));
  } } });
  const query = timedOut.api.callNative('window-state', { handle: '42' });
  const rejectedQuery = assert.rejects(query, /窗口状态查询超时/);
  for (const callback of [...timedOut.timers.values()]) callback();
  await rejectedQuery;
  assert.equal(kills, 0, 'optional query timeout must not kill the capture helper');
  assert.equal(timedOut.api.state.running, true, 'optional query timeout must not pause capture');
  await timedOut.command('top', false, livePanel);
  assert.equal(livePanel.topmost, false, 'native protocol must still accept commands after query timeout');

  const traced = loadMain(true, true);
  const requests = [];
  traced.api.setNative({ stdin: { writable: true, write(line) {
    const request = JSON.parse(line);
    requests.push(request);
    traced.api.consumeNative(Buffer.from(`${JSON.stringify({ id: request.id, windowState: { topmost: false, enabled: true, noActivate: false } })}\n`));
  } } });
  const tracedPanel = traced.makeWindow('panel');
  for (let i = 0; i < 16; i++) await Promise.resolve();
  tracedPanel.emit('focus');
  for (let i = 0; i < 16; i++) await Promise.resolve();
  assert.equal(traced.tracesCreated, 1);
  assert.ok(requests.length >= 1);
  assert.ok(requests.every(request => request.op === 'window-state' && request.handle === '42'), 'tracing may only query this window handle');
  assert.equal(tracedPanel.requested.length, 0, 'tracing focus events must not alter topmost');
  assert.ok(traced.traceLines.some(line => line.type === 'state' && line.desiredTopmost === true && line.native.topmost === false));
  traced.api.disposeTrace();
  assert.equal(traced.timers.size, 0, 'trace shutdown must remove timers and completed request timeouts');
  console.log(JSON.stringify({ status: 'ok', test: 'window-topmost-state', gui: false }));
}

run().catch(error => { console.error(error); process.exitCode = 1; });
