'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const layout = require('../layout-state.cjs');
const mainPath = path.resolve(__dirname, '..', 'main.cjs');
const clone = value => JSON.parse(JSON.stringify(value));
const display = { id: 1, primary: true, bounds: { x: 0, y: 0, width: 2560, height: 1440 }, workArea: { x: 0, y: 0, width: 2560, height: 1400 } };

async function launch(saved) {
  let startup, persisted = saved ? layout.serializeLayout(saved) : null, imported = null;
  const commands = new Map(), windows = [], timers = new Map(), appEvents = new EventEmitter(); let timerId = 0;
  class Window extends EventEmitter {
    constructor(options = {}) {
      super(); this.options = options; this.bounds = { x: options.x || 0, y: options.y || 0, width: options.width || 400, height: options.height || 300 }; this.visible = options.show !== false; this.destroyed = false; this.shownBounds = []; this.setBoundsCalls = []; this.minimized = false;
      this.webContents = new EventEmitter(); this.webContents.send = () => {}; this.webContents.focus = () => {}; this.webContents.setWindowOpenHandler = () => {}; this.webContents.isLoadingMainFrame = () => this.loading;
      this.webContents.executeJavaScript = async code => code.includes('getBoundingClientRect') ? { x: 7, y: 9, scale: 1 } : true;
      this.webContents.capturePage = async () => ({ isEmpty: () => false }); windows.push(this);
    }
    loadFile() { this.loading = true; queueMicrotask(() => { this.loading = false; this.webContents.emit('did-finish-load'); }); }
    getBounds() { return { ...this.bounds }; }
    getContentBounds() { return this.getBounds(); }
    setBounds(value) { this.setBoundsCalls.push({ ...value }); this.bounds = { ...this.bounds, ...value }; this.emit('resize'); this.emit('move'); }
    setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; this.emit('move'); }
    setMinimumSize() {} setMenuBarVisibility() {} setAlwaysOnTop() {} setTitle() {} setOpacity() {} setContentProtection() {} center() {} focus() {}
    isDestroyed() { return this.destroyed; } isVisible() { return this.visible; } isMinimized() { return this.minimized; } isMaximized() { return false; }
    minimize() { this.minimized = true; this.emit('minimize'); } restore() { this.minimized = false; this.emit('restore'); }
    hide() { this.visible = false; this.emit('hide'); } show() { this.visible = true; this.shownBounds.push(this.getBounds()); this.emit('show'); } showInactive() { this.show(); }
    close() { this.destroyed = true; this.visible = false; this.emit('closed'); }
  }
  const electron = {
    app: { commandLine: { appendSwitch() {} }, setPath() {}, getLocale: () => 'en-US', getAppMetrics: () => [], requestSingleInstanceLock: () => true, whenReady: () => ({ then(callback) { startup = callback; return { catch() {} }; } }), on(name, callback) { appEvents.on(name, callback); }, quit() {}, exit(code) { throw new Error(`Unexpected exit ${code}`); } },
    BrowserWindow: Window, ipcMain: { on() {}, handle(name, callback) { commands.set(name, callback); } },
    screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display, dipToScreenPoint: point => point, screenToDipPoint: point => point, on() {} },
    globalShortcut: { register: () => true, unregister() {} }, powerMonitor: { on() {} }, Menu: { buildFromTemplate: () => ({ popup() {} }) },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['import-layout.json'] }) },
  };
  const fakeFs = { ...fs, existsSync(file) { return path.basename(String(file)) === 'layout.json' && persisted !== null; }, readFileSync(file, ...args) { if (path.basename(String(file)) === 'layout.json') return persisted; if (path.basename(String(file)) === 'import-layout.json') return layout.serializeLayout(imported); return fs.readFileSync(file, ...args); }, writeFileSync(file, value) { if (path.basename(String(file)) === 'layout.json') persisted = String(value); }, mkdirSync() {} };
  const moduleObject = { exports: {} };
  const source = fs.readFileSync(mainPath, 'utf8') + `\nmodule.exports.__test={windows:()=>viewWindows,layout:()=>layoutState,syncPanelCompactControls,showPanel,restoreDetachedScopes,persist:persistLayoutState,dispatch:(sender,action,value)=>__commands.get('command')({sender},action,value)};`;
  const context = {
    Buffer, console, performance, queueMicrotask, setImmediate, clearImmediate,
    process: { ...process, argv: ['node', mainPath, '--backend=electron'] },
    require(id) {
      if (id === 'electron') return electron;
      if (id === 'node:fs') return fakeFs;
      if (id === './reference-recovery.cjs') return { createReferenceRecoverySession: () => ({ close() {} }) };
      if (id === 'node:child_process') return { spawn() { const worker = new EventEmitter(); worker.stdin = new EventEmitter(); worker.stdin.writable = true; worker.stdin.write = line => { const request = JSON.parse(line); queueMicrotask(() => worker.stdout.emit('data', Buffer.from(JSON.stringify({ id: request.id, monitors: [{ x: 0, y: 0, width: 2560, height: 1440 }], success: true }) + '\n'))); }; worker.stdout = new EventEmitter(); worker.stderr = new EventEmitter(); worker.kill = () => {}; return worker; } };
      return id.startsWith('.') ? require(path.resolve(path.dirname(mainPath), id)) : require(id);
    },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return { id, unref() {} }; }, clearTimeout(value) { timers.delete(value?.id); }, setInterval() {}, clearInterval() {},
    __commands: commands, __dirname: path.dirname(mainPath), __filename: mainPath, module: moduleObject, exports: moduleObject.exports,
  };
  vm.runInNewContext(source, context, { filename: mainPath });
  await startup();
  for (let pass = 0; pass < 16; pass++) await new Promise(resolve => setImmediate(resolve));
  const api = moduleObject.exports.__test;
  return { api, emitApp: event => appEvents.emit(event), persisted: () => layout.deserializeLayout(persisted), import: value => { imported = value; }, async flush() { for (let pass = 0; pass < 12; pass++) { for (const [id, timer] of timers) if (timer.delay === 32) { timers.delete(id); timer.callback(); } await new Promise(resolve => setImmediate(resolve)); } } };
}

function fixture(detachedCount, small = false) {
  const ids = ['histogram', 'vectorscope', 'waveform'];
  return layout.createLayout({ windows: {
    panel: { bounds: { x: 130, y: 110, width: small ? 400 : 1100, height: small ? 184 : 850 }, expandedBounds: { x: 130, y: 110, width: small ? 400 : 1100, height: small ? 250 : 850 }, alwaysOnTop: false },
    ...Object.fromEntries(ids.map((id, index) => [id, { bounds: { x: 240 + index * 70, y: 180 + index * 60, width: small ? 150 : 900, height: small ? 120 : 800 }, detached: index < detachedCount, visible: index < detachedCount, minimized: index === 1, alwaysOnTop: index !== 0 }])),
  } });
}
const size = window => { const { width, height } = window.getBounds(); return { width, height }; };

(async () => {
  for (const count of [0, 1, 3]) for (const small of [false, true]) {
    const saved = fixture(count, small), first = await launch(saved), windows = first.api.windows();
    assert.deepEqual(size(windows.panel), count === 3 ? { width: 640, height: 184 } : { width: 640, height: 500 }, `startup panel size count=${count} small=${small}`);
    assert.ok(windows.panel.shownBounds.length > 0);
    for (const shown of windows.panel.shownBounds) assert.deepEqual({ width: shown.width, height: shown.height }, count === 3 ? { width: 640, height: 184 } : { width: 640, height: 500 }, 'every startup show uses the final size');
    assert.equal(first.api.layout().windows.panel.expandedBounds.height, 500, 'startup retains normalized expanded height');
    for (let repeat = 0; repeat < 5; repeat++) { first.api.showPanel(); first.emitApp('second-instance'); first.emitApp('activate'); first.api.restoreDetachedScopes(); }
    for (const id of ['panel', 'histogram', 'vectorscope', 'waveform']) if (windows[id]) assert.equal(windows[id].setBoundsCalls.length, 0, `${id}: startup and repeated show never reapply constructor geometry`);
    assert.equal(windows.panel.getBounds().x, 130); assert.equal(windows.panel.getBounds().y, 110);
    for (const id of ['histogram', 'vectorscope', 'waveform']) {
      const entry = first.api.layout().windows[id]; assert.equal(entry.detached, saved.windows[id].detached); assert.equal(entry.minimized, saved.windows[id].minimized); assert.equal(entry.alwaysOnTop, saved.windows[id].alwaysOnTop);
      assert.deepEqual({ width: entry.bounds.width, height: entry.bounds.height }, layout.DEFAULT_WINDOW_SIZES[id]);
      if (windows[id]) assert.deepEqual(size(windows[id]), layout.DEFAULT_WINDOW_SIZES[id]);
    }
    windows.panel.setBounds({ ...windows.panel.getBounds(), width: 920, height: count === 3 ? 184 : 710 });
    assert.equal(windows.panel.getBounds().width, 920, 'session resize remains possible');
    first.api.persist(); const second = await launch(first.persisted());
    assert.deepEqual(size(second.api.windows().panel), count === 3 ? { width: 640, height: 184 } : { width: 640, height: 500 }, 'next launch restores default size');
  }
  const session = await launch(fixture(1)), chart = session.api.windows().histogram;
  chart.setBounds({ ...chart.getBounds(), width: 730, height: 540 });
  await session.api.dispatch(chart.webContents, 'scope-minimize', { id: 'histogram' }); await session.flush();
  await session.api.dispatch(chart.webContents, 'scope-restore', { id: 'histogram' }); await session.flush();
  assert.deepEqual(size(chart), { width: 730, height: 540 }, 'mini restore retains current session size');
  const panel = session.api.windows().panel; panel.setBounds({ ...panel.getBounds(), width: 880, height: 650 });
  const afterSessionResize = panel.setBoundsCalls.length; session.api.showPanel(); session.api.showPanel();
  assert.equal(panel.setBoundsCalls.length, afterSessionResize, 'show preserves the current session size without resetting bounds');
  session.api.syncPanelCompactControls(true); assert.deepEqual(size(panel), { width: 640, height: 184 }, 'compact width does not inherit expanded width');
  session.api.syncPanelCompactControls(false); assert.deepEqual(size(panel), { width: 880, height: 650 }, 'expanded size restored within session');
  const imported = fixture(1); imported.windows.panel.bounds.width = 1000; imported.windows.panel.expandedBounds.width = 1000; imported.windows.histogram.bounds.width = 810;
  session.import(imported); await session.api.dispatch(chart.webContents, 'load-layout'); await session.flush();
  assert.equal(panel.getBounds().width, 1000, 'explicit layout import retains user dimensions'); assert.equal(chart.getBounds().width, 810, 'hide events cannot overwrite imported detached dimensions');
  for (const mode of ['combined', 'split']) {
    const importedAll = fixture(3); importedAll.mode = mode;
    for (const id of ['histogram', 'vectorscope', 'waveform']) importedAll.windows[id].bounds.width = 810;
    session.import(importedAll); await session.api.dispatch(panel.webContents, 'load-layout'); await session.flush();
    for (const id of ['histogram', 'vectorscope', 'waveform']) assert.equal(session.api.windows()[id].getBounds().width, 810, `explicit ${mode} import restores ${id}`);
    assert.equal(session.api.windows().vectorscope.isVisible(), false, 'loaded minimized detached Scope stays hidden');
  }
  await session.api.dispatch(panel.webContents, 'layout-action', { action: 'attach-all' }); await session.flush();
  for (const id of ['histogram', 'vectorscope', 'waveform']) {
    assert.equal(session.api.layout().windows[id].detached, false, 'attach-all clears detached state');
    assert.equal(session.api.windows()[id].isVisible(), false, 'attach-all hides each chart');
  }
  const reimported = fixture(3);
  for (const id of ['histogram', 'vectorscope', 'waveform']) reimported.windows[id].bounds.width = 820;
  session.import(reimported); await session.api.dispatch(panel.webContents, 'load-layout'); await session.flush();
  for (const id of ['histogram', 'vectorscope', 'waveform']) assert.equal(session.api.windows()[id].getBounds().width, 820, `full-to-compact import restores existing ${id}`);
  const missing = layout.createLayout({ windows: { panel: { bounds: null }, histogram: { bounds: null, detached: true, visible: true } } });
  const empty = await launch(missing); assert.deepEqual(size(empty.api.windows().histogram), { width: 560, height: 360 }, 'missing bounds use chart default fallback');
  assert.equal(layout.normalizeStartupWindowSizes(missing).windows.histogram.bounds, null, 'normalization retains null bounds');
  const splitFirst = await launch();
  await splitFirst.api.dispatch(splitFirst.api.windows().panel.webContents, 'layout-action', { action: 'split-all' }); await splitFirst.flush();
  for (const id of ['histogram', 'vectorscope', 'waveform']) assert.deepEqual(size(splitFirst.api.windows()[id]), layout.DEFAULT_WINDOW_SIZES[id], `first split-all uses ${id} defaults`);
  assert.deepEqual(size(splitFirst.api.windows().panel), { width: 640, height: 184 }, 'first split-all uses fixed compact panel size');
  splitFirst.api.windows().histogram.setBounds({ x: 200, y: 160, width: 750, height: 520 });
  await splitFirst.api.dispatch(splitFirst.api.windows().panel.webContents, 'layout-action', { action: 'attach-all' });
  await splitFirst.api.dispatch(splitFirst.api.windows().panel.webContents, 'layout-action', { action: 'split-all' }); await splitFirst.flush();
  assert.deepEqual(size(splitFirst.api.windows().histogram), { width: 750, height: 520 }, 'subsequent split-all preserves session size');
  await splitFirst.api.dispatch(splitFirst.api.windows().panel.webContents, 'layout-action', { action: 'tile' }); await splitFirst.flush();
  assert.notEqual(splitFirst.api.windows().histogram.getBounds().width, 750, 'explicit tile changes the session size');
  await splitFirst.api.dispatch(splitFirst.api.windows().panel.webContents, 'layout-mode', 'combined'); await splitFirst.flush();
  for (const id of ['histogram', 'vectorscope', 'waveform']) assert.equal(splitFirst.api.windows()[id].isVisible(), false, 'combined mode hides attached chart windows');
  const minimizedPanel = splitFirst.api.windows().panel;
  minimizedPanel.minimize();
  await splitFirst.api.dispatch(minimizedPanel.webContents, 'layout-action', { action: 'split-all' }); await splitFirst.flush();
  splitFirst.api.showPanel(); await splitFirst.flush();
  assert.deepEqual(size(minimizedPanel), { width: 640, height: 184 }, 'restore applies the latest compact target requested while minimized');
  minimizedPanel.minimize();
  await splitFirst.api.dispatch(minimizedPanel.webContents, 'layout-action', { action: 'attach-all' }); await splitFirst.flush();
  splitFirst.api.showPanel(); await splitFirst.flush();
  assert.deepEqual(size(minimizedPanel), { width: 640, height: 500 }, 'restore applies the latest expanded target requested while minimized');
  console.log(JSON.stringify({ status: 'ok', realStartupCallback: true, savedSmallAndOversized: true, nextLaunch: true, sessionResize: true, miniRestore: true, explicitImport: true, compactFixed: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
