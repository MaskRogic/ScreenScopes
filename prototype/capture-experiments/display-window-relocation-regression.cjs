'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const mainPath = path.resolve(__dirname, '..', 'main.cjs');
const mainSource = fs.readFileSync(mainPath, 'utf8');

function createHarness(displays) {
  const writes = [];
  const screen = {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays.find(display => display.primary) || displays[0],
  };
  const electron = {
    app: {
      commandLine: { appendSwitch() {} }, disableHardwareAcceleration() {}, setPath() {},
      requestSingleInstanceLock: () => false, quit() {}, on() {}, getLocale: () => 'zh-CN',
    },
    BrowserWindow: class {},
    ipcMain: { on() {}, handle() {} }, screen, desktopCapturer: {}, powerMonitor: {},
  };
  const fakeFs = {
    existsSync: () => false,
    mkdirSync() {},
    readFileSync() { throw new Error('unexpected read'); },
    writeFileSync(_file, contents) { writes.push(String(contents)); },
    writes,
  };
  const moduleObject = { exports: {} };
  const localRequire = id => {
    if (id === 'electron') return electron;
    if (id === 'node:fs') return fakeFs;
    if (id.startsWith('.')) return require(path.resolve(path.dirname(mainPath), id));
    return require(id);
  };
  const source = `${mainSource}
module.exports.__test = {
  relocateUnreachableWindows,
  handleDisplayTopologyChange,
  layoutState,
  setWindows(panelWindow, scopeWindows, miniWindows) {
    panel = panelWindow;
    viewWindows.panel = panelWindow;
    for (const id of ['histogram', 'vectorscope', 'waveform']) {
      viewWindows[id] = scopeWindows[id] || null;
      scopeMinis[id] = miniWindows[id] || null;
    }
  },
  setScreenState(running, userIntent) {
    state.source = 'screen';
    state.running = running;
    state.rect = { x: 0, y: 0, width: 10, height: 10 };
    screenRunningIntent = userIntent;
  },
  get state() { return state; },
  get screenRunningIntent() { return screenRunningIntent; },
  writes: require('node:fs').writes,
};`;
  const context = {
    Buffer, console, clearInterval, clearTimeout, performance,
    process: { ...process, argv: ['node', mainPath] },
    require: localRequire, setInterval, setTimeout, __dirname: path.dirname(mainPath),
    __filename: mainPath, module: moduleObject, exports: moduleObject.exports,
  };
  vm.runInNewContext(source, context, { filename: mainPath });
  return moduleObject.exports.__test;
}

function fakeWindow(bounds, { visible = true, minimized = false } = {}) {
  return {
    bounds: { ...bounds }, visible, minimized, destroyed: false, setBoundsCalls: 0,
    isDestroyed() { return this.destroyed; },
    isVisible() { return this.visible; },
    isMinimized() { return this.minimized; },
    getBounds() { return { ...this.bounds }; },
    setBounds(next) { this.bounds = { ...next }; this.setBoundsCalls += 1; },
    webContents: { send() {} },
  };
}

const display = {
  id: 1, primary: true,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
};
const api = createHarness([display]);
const panel = fakeWindow({ x: 8000, y: 8000, width: 640, height: 500 }, { visible: false, minimized: true });
const scopes = {
  histogram: fakeWindow({ x: 9000, y: 9000, width: 560, height: 360 }, { visible: false }),
  vectorscope: fakeWindow({ x: 100, y: 100, width: 390, height: 470 }),
  waveform: fakeWindow({ x: -9000, y: 0, width: 560, height: 360 }),
};
const minis = {
  // Recovering from legacy bar bounds must restore today's compact icon size.
  histogram: fakeWindow({ x: 7000, y: 7000, width: 236, height: 44 }, { visible: true }),
  vectorscope: fakeWindow({ x: 20, y: 20, width: 30, height: 30 }, { visible: false }),
};
api.setWindows(panel, scopes, minis);
api.layoutState.windows = {
  panel: { bounds: { ...panel.bounds }, visible: false, alwaysOnTop: true, minimized: true, detached: false },
  histogram: { bounds: { ...scopes.histogram.bounds }, visible: false, alwaysOnTop: true, minimized: true, detached: true },
  vectorscope: { bounds: { ...scopes.vectorscope.bounds }, visible: true, alwaysOnTop: false, minimized: false, detached: true },
  waveform: { bounds: { ...scopes.waveform.bounds }, visible: true, alwaysOnTop: true, minimized: false, detached: true },
};
api.layoutState.windows.vectorscope.alwaysOnTop = false;

assert.equal(api.handleDisplayTopologyChange(), false, 'static source must not enter screen recovery');
assert.deepEqual(panel.bounds, { x: 640, y: 270, width: 640, height: 500 });
assert.equal(panel.visible, false, 'hidden panel must stay hidden');
assert.equal(panel.minimized, true, 'minimized panel must stay minimized');
assert.deepEqual(scopes.histogram.bounds, { x: 680, y: 340, width: 560, height: 360 });
assert.equal(scopes.histogram.visible, false, 'hidden Scope must stay hidden');
assert.deepEqual(scopes.vectorscope.bounds, { x: 100, y: 100, width: 390, height: 470 });
assert.equal(scopes.vectorscope.setBoundsCalls, 0, 'reachable position and size must be preserved');
assert.deepEqual(scopes.waveform.bounds, { x: 680, y: 340, width: 560, height: 360 });
assert.deepEqual(minis.histogram.bounds, { x: 945, y: 505, width: 30, height: 30 }, 'center the compact icon in the work area');
assert.deepEqual({ ...api.layoutState.windows.histogram.miniBounds }, minis.histogram.bounds, 'persist the recovered icon bounds, not the legacy bar');
assert.equal(minis.histogram.visible, true, 'visible mini must remain visible');
assert.equal(minis.vectorscope.setBoundsCalls, 0, 'hidden but reachable mini must keep its position');
assert.equal(api.layoutState.windows.histogram.bounds.x, scopes.histogram.bounds.x);
assert.equal(api.layoutState.windows.vectorscope.alwaysOnTop, false, 'pin intent must be preserved');
assert.equal(api.writes.length, 1, 'relocated bounds must be persisted once');
assert.equal(api.relocateUnreachableWindows(), false, 'repeating recovery on the same display must not move any window');
assert.equal(api.writes.length, 1, 'unchanged layout must not be saved a second time');

const emptyApi = createHarness([]);
const stranded = fakeWindow({ x: 5000, y: 5000, width: 400, height: 300 });
emptyApi.setWindows(stranded, {}, {});
assert.equal(emptyApi.handleDisplayTopologyChange(), false, 'missing displays and static source must be ignored');
assert.deepEqual(stranded.bounds, { x: 5000, y: 5000, width: 400, height: 300 });
assert.equal(emptyApi.writes.length, 0);

const screenApi = createHarness([display]);
const screenPanel = fakeWindow({ x: 8000, y: 8000, width: 640, height: 500 });
screenApi.setWindows(screenPanel, {}, {});
screenApi.setScreenState(true, false);
assert.equal(screenApi.handleDisplayTopologyChange(), true);
assert.equal(screenApi.state.running, false, 'topology recovery must not auto-resume sampling');
assert.equal(screenApi.screenRunningIntent, false, 'user pause intent must be preserved');
assert.notDeepEqual(screenPanel.bounds, { x: 8000, y: 8000, width: 640, height: 500 });

console.log('display-window-relocation-regression: passed');
