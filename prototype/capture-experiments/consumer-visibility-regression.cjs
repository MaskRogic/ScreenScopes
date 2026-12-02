'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const mainPath = path.resolve(__dirname, '..', 'main.cjs');
const mainSource = fs.readFileSync(mainPath, 'utf8');

function harness({ diagnostic = false } = {}) {
  const timers = new Map();
  const cleared = [];
  let nextTimer = 1;
  const electron = {
    app: {
      commandLine: { appendSwitch() {} }, disableHardwareAcceleration() {}, setPath() {},
      requestSingleInstanceLock: () => false, quit() {}, on() {}, getLocale: () => 'zh-CN', whenReady: () => new Promise(() => {}),
    },
    BrowserWindow: class {}, ipcMain: { on() {}, handle() {} },
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => null }, desktopCapturer: {}, powerMonitor: {},
  };
  const moduleObject = { exports: {} };
  const localRequire = id => {
    if (id === 'electron') return electron;
    if (id.startsWith('.')) return require(path.resolve(path.dirname(mainPath), id));
    return require(id);
  };
  const source = `${mainSource}
module.exports.__test = {
  canRender,
  hasVisibleChartConsumer,
  notify,
  bindViewWindowEvents,
  state,
  layoutState,
  setWindows(panelWindow, scopes, minis) {
    panel = panelWindow;
    viewWindows.panel = panelWindow;
    for (const id of ['histogram', 'vectorscope', 'waveform']) {
      viewWindows[id] = scopes[id] || null;
      scopeMinis[id] = minis[id] || null;
    }
  },
  setLayout(mode, detached) {
    layoutState.mode = mode;
    for (const id of ['histogram', 'vectorscope', 'waveform']) {
      layoutState.windows[id] = { bounds:null, visible:false, alwaysOnTop:true, minimized:false, detached:detached.includes(id) };
    }
  },
  setInFlight() { activeFrame={id:3,generation};frameAckTimer=setTimeout(()=>{},5000);inFlight=true;timer=setTimeout(()=>{},1000); },
  get activeFrame() { return activeFrame; },
  get frameAckTimer() { return frameAckTimer; },
  get inFlight() { return inFlight; },
  get timer() { return timer; },
  get screenRunningIntent() { return screenRunningIntent; },
  set screenRunningIntent(value) { screenRunningIntent=value; },
  get diagnosticRun() { return diagnosticRun; },
  timers:timerState,
  cleared:clearLog,
};`;
  const context = {
    Buffer, console, clearInterval,
    clearTimeout(id) { cleared.push(id); timers.delete(id); },
    performance, process: { ...process, argv: ['node', mainPath, ...(diagnostic ? ['--verify'] : [])] },
    require: localRequire,
    setInterval,
    setTimeout(callback, delay) { const id=nextTimer++;timers.set(id,{callback,delay});return id; },
    timerState:timers, clearLog:cleared,
    __dirname: path.dirname(mainPath), __filename: mainPath, module: moduleObject, exports: moduleObject.exports,
  };
  vm.runInNewContext(source, context, { filename: mainPath });
  return moduleObject.exports.__test;
}

function fakeWindow({ visible = false, minimized = false } = {}) {
  const handlers = new Map();
  return {
    visible, minimized, destroyed:false, handlers, sent:[],
    webContents: { send(channel, value) { this.owner.sent.push({channel,value}); }, owner:null },
    isDestroyed() { return this.destroyed; }, isVisible() { return this.visible; }, isMinimized() { return this.minimized; },
    getBounds() { return { x:0, y:0, width:400, height:300 }; },
    setMinimumSize() {}, setBounds() {},
    setAlwaysOnTop() {},
    on(event, callback) { const callbacks=handlers.get(event)||[];callbacks.push(callback);handlers.set(event,callbacks); },
    emit(event) { for(const callback of handlers.get(event)||[])callback(); },
  };
}

function makeWindows() {
  const panel=fakeWindow({visible:true}),scopes={histogram:fakeWindow(),vectorscope:fakeWindow(),waveform:fakeWindow()},minis={histogram:fakeWindow({visible:true})};
  for(const win of [panel,...Object.values(scopes),...Object.values(minis)])win.webContents.owner=win;
  return {panel,scopes,minis};
}

const api=harness();
const windows=makeWindows();
api.setWindows(windows.panel,windows.scopes,windows.minis);
api.setLayout('split',['histogram','vectorscope','waveform']);
api.state.running=true;
api.screenRunningIntent=true;
api.bindViewWindowEvents('panel',windows.panel);
for(const [id,win] of Object.entries(windows.scopes))api.bindViewWindowEvents(id,win);
assert.equal(api.hasVisibleChartConsumer(),false,'visible panel with empty dock and a visible mini is not a chart consumer');
assert.equal(api.canRender(),false);
api.setInFlight();
api.notify();
assert.equal(api.state.running,true,'automatic visibility pause must preserve the run intent');
assert.equal(api.activeFrame,null,'last consumer loss cancels the active frame');
assert.equal(api.timers.has(api.frameAckTimer),false,'last consumer loss clears the pending ACK timer');
assert.equal(api.inFlight,false,'last consumer loss releases the in-flight guard');
assert.equal(api.timers.has(api.timer),false,'last consumer loss clears the sampling timer');
assert.equal(windows.minis.histogram.sent.at(-1).value.autoPausedReason,'no-visible-chart-consumers');

windows.scopes.histogram.visible=true;
windows.scopes.histogram.emit('show');
assert.equal(api.hasVisibleChartConsumer(),true,'one visible detached Scope is sufficient');
assert.notEqual(api.timer,null,'showing the first consumer restarts scheduled capture');
assert.equal(windows.minis.histogram.sent.at(-1).value.autoPausedReason,null);

windows.scopes.histogram.visible=false;
windows.scopes.histogram.minimized=true;
windows.scopes.histogram.emit('hide');
assert.equal(api.hasVisibleChartConsumer(),false,'a minimized detached Scope is not a consumer');
assert.equal(api.state.running,true);

api.state.running=false;
api.screenRunningIntent=false;
windows.scopes.histogram.visible=true;
windows.scopes.histogram.minimized=false;
windows.scopes.histogram.emit('restore');
assert.equal(api.timers.has(api.timer),false,'showing a consumer must not resume a manually paused session');
assert.equal(api.state.running,false);
assert.equal(api.screenRunningIntent,false);

const diagnostic=harness({diagnostic:true});
const diagnosticWindows=makeWindows();
diagnostic.setWindows(diagnosticWindows.panel,diagnosticWindows.scopes,diagnosticWindows.minis);
diagnostic.setLayout('split',['histogram','vectorscope','waveform']);
diagnostic.state.running=true;
diagnostic.notify();
assert.equal(diagnostic.diagnosticRun,true);
assert.equal(diagnostic.canRender(),true,'verification keeps its existing hidden-window exception');
assert.equal(diagnosticWindows.panel.sent.at(-1).value.autoPausedReason,null);

console.log('consumer-visibility-regression: passed');
