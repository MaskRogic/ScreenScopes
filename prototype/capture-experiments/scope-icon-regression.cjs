'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const root = path.resolve(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const main = read('prototype/main.cjs');
const renderer = read('prototype/renderer.js');
const mini = read('prototype/scope-mini.js');
const miniHtml = read('prototype/scope-mini.html');
const miniCss = read('prototype/scope-mini.css');
const layout = require('../layout-state.cjs');

function loadMainVm(osLocale = 'en-US') {
  const handlers = new Map(), timers = new Map(), menus = [];
  let dialogLayout = null, savedLayout = null;
  let deferNextWindowLoad = false;
  let timerId = 0;
  class FakeWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options;
      this.bounds = { x: options.x || 0, y: options.y || 0, width: options.width || 400, height: options.height || 300 };
      this.visible = options.show !== false;
      this.destroyed = false;
      this.closeCalls = 0;
      this.alwaysOnTop = options.alwaysOnTop !== false;
      this.zOrderHistory = [];
      this.minimized = false;
      this.webContents = new EventEmitter();
      this.webContents.focus = () => { this.webContents.focused = true; };
      this.webContents.isLoadingMainFrame = () => this.loading === true;
      this.webContents.send = () => {};
      this.webContents.executeJavaScript = async script => script.includes('getBoundingClientRect') ? { x: 7, y: 9, scale: 1 } : true;
      this.webContents.capturePage = async () => ({ isEmpty: () => false });
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.loadURL = () => {};
    }
    setMenuBarVisibility() {}
    setMinimumSize() {}
    loadFile() { if (deferNextWindowLoad) { deferNextWindowLoad = false; this.loading = true; return; } queueMicrotask(() => { this.loading = false; this.webContents.emit('did-finish-load'); }); }
    setAlwaysOnTop(value) { this.alwaysOnTop = value; this.zOrderHistory.push(value); }
    setContentProtection() {}
    setBounds(bounds) { if (!this.minimized) { this.bounds = { ...bounds }; this.emit('move'); } }
    getBounds() { return { ...this.bounds }; }
    getContentBounds() { return { ...this.bounds }; }
    setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; this.emit('move'); }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    isMinimized() { return this.minimized; }
    minimize() { this.minimized = true; this.emit('minimize'); }
    restore() { this.minimized = false; this.emit('restore'); }
    hide() { this.visible = false; }
    showInactive() { this.visible = true; }
    show() { this.visible = true; }
    focus() { this.focused = true; }
    close() { this.closeCalls += 1; let prevented = false; const event = { preventDefault() { prevented = true; } }; this.emit('close', event); if (prevented) return; this.destroyed = true; this.emit('closed'); }
  }
  const electron = {
    app: { commandLine: { appendSwitch() {} }, disableHardwareAcceleration() {}, setPath() {}, getPath: () => root, getLocale: () => osLocale, getAppMetrics: () => [], requestSingleInstanceLock: () => false, quit() {}, exit() {}, on() {} },
    BrowserWindow: FakeWindow, ipcMain: { on() {}, handle(name, handler) { handlers.set(name, handler); } },
    Menu: { buildFromTemplate(template) { const menu = { template, popup() { menus.push(template); } }; return menu; } },
    screen: { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, workArea: { x: 0, y: 0, width: 1000, height: 760 } }], getPrimaryDisplay: () => ({ id: 1 }), dipToScreenPoint: point => point, dipToScreenRect: (_window, bounds) => bounds, getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    desktopCapturer: {}, powerMonitor: new EventEmitter(), nativeImage: {}, dialog: { async showOpenDialog() { return { canceled: false, filePaths: ['test-layout.json'] }; }, async showSaveDialog() { return { canceled: false, filePath: 'test-layout.json' }; } }, globalShortcut: { register() {}, unregister() {} },
  };
  const moduleObject = { exports: {} };
  const localRequire = id => {
    if (id === 'electron') return electron;
    if (id === 'node:fs') return { ...fs, existsSync: () => false, readFileSync(file, ...args) { if (dialogLayout) return JSON.stringify(dialogLayout); if (savedLayout) return savedLayout; return fs.readFileSync(file, ...args); }, mkdirSync() {}, writeFileSync(file, data) { if(path.basename(String(file))==='test-layout.json')savedLayout=String(data); } };
    if (id.startsWith('.')) return require(path.resolve(path.dirname(path.join(root, 'prototype', 'main.cjs')), id));
    return require(id);
  };
  const mainPath = path.join(root, 'prototype', 'main.cjs');
  const source = `${read('prototype/main.cjs')}
module.exports.__scopeIconTest = {
  dispatch: (sender, action, value) => __commandHandlers.get('command')({ sender }, action, value),
  setWindow: (id, window, minimized = false, miniBounds = null) => { viewWindows[id] = window; layoutState.windows[id] = { bounds: window.getBounds(), miniBounds, visible: window.isVisible(), alwaysOnTop: true, minimized, detached: true }; },
  setDetached: (id, detached) => { layoutState.windows[id].detached = detached; },
  setDetachedCount: count => ['histogram', 'vectorscope', 'waveform'].forEach((id, index) => { layoutState.windows[id].detached = index < count; }),
  setPanel: window => { panel = window; viewWindows.panel = window; layoutState.windows.panel = { bounds: window.getBounds(), expandedBounds: window.getBounds(), visible: true, alwaysOnTop: true, minimized: false, detached: false }; window.on('restore', handlePanelRestore); },
  setPanelExpandedBounds: bounds => { layoutState.windows.panel.expandedBounds = bounds; panelExpandedBounds = null; },
  setDialogLayout: value => __setDialogLayout(value),
  getSavedLayout: () => __getSavedLayout(),
  deferNextWindowLoad: () => { __deferNextWindowLoad(); },
  finishWindowLoad: id => { const window = viewWindows[id]; if(window){window.loading=false;window.webContents.emit('did-finish-load');} return window; },
  clearWindow: id => { viewWindows[id] = null; },
  getWindow: id => viewWindows[id],
  syncPanelCompactControls, change,
  getMini: id => scopeMinis[id], getLayout: () => layoutState, setLayout: value => { layoutState = value; },
  hasConsumer: hasVisibleChartConsumer, getState: () => state, notify,
  getMenus: () => __menus,
  flushAlignment: () => __flushAlignment(),
};`;
  const context = {
    Buffer, console, clearInterval, clearTimeout: id => timers.delete(id), performance,
    process: { ...process, argv: ['node', mainPath, '--backend=electron'] }, require: localRequire,
    setInterval: callback => { const id = ++timerId; timers.set(id, { callback, interval: true }); return id; },
    setTimeout: (callback, delay = 0) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    __dirname: path.dirname(mainPath), __filename: mainPath, __commandHandlers: handlers, __menus: menus, __setDialogLayout: value => { dialogLayout = value; }, __getSavedLayout: () => savedLayout, __deferNextWindowLoad: () => { deferNextWindowLoad = true; }, __flushAlignment: async () => { for (let pass = 0; pass < 8; pass += 1) { await new Promise(resolve => setImmediate(resolve)); const ready = [...timers].filter(([, timer]) => !timer.interval && timer.delay === 32); if (!ready.length) break; for (const [id, timer] of ready) { timers.delete(id); timer.callback(); } } }, module: moduleObject,
  };
  vm.runInNewContext(source, context, { filename: mainPath });
  return { api: moduleObject.exports.__scopeIconTest, FakeWindow };
}

assert.match(main, /const SCOPE_MINI_WINDOW_SIZE=30/);
assert.match(main, /transparent:true[^}]*backgroundColor:'#00000000'/, 'native extra client pixels stay transparent around the 28px glyph box');
assert.match(main, /id\.endsWith\('-mini'\)\?\{\.\.\.bounds,width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE\}/, 'display recovery normalizes saved mini dimensions');
assert.match(main, /skipTaskbar:true/);
assert.match(main, /alwaysOnTop:true/);
assert.match(main, /scope-mini-move/);
assert.match(main, /entry\.miniBounds=\{\.\.\.recovered,width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE\}/);
assert.match(main, /await moveScopeClient\(mini,origin,valid\)/, 'mini moves use the shared physical client-origin mover');
assert.match(main, /scope-mini-menu/);
assert.match(main, /mini\.on\('close',event=>\{/);
assert.match(renderer, /if\(minimizedScope\)return/);
assert.match(renderer, /if\(next\.scopeWindow\)minimizedScope=/);
assert.match(renderer, /if\(minimizedScope\)\{latest=data;[\s\S]{0,180}window\.scopes\.done/);
assert.match(renderer, /if\(wasMinimized&&!minimizedScope\)renderSelectedData\(\)/);
assert.match(renderer, /scope-title-icon/);
assert.match(miniHtml, /width/);
assert.match(miniCss, /width: 28px; height: 28px/);
assert.match(miniCss, /button[^}]*width: 28px; height: 28px/);
assert.match(miniCss, /#scope-icon[^}]*width: 16px; height: 16px/);
assert.match(miniCss, /#mini-status[^}]*right: 1px; top: 1px/, 'the mini status indicator stays inside the clipped 28px body');
assert.match(mini, /addEventListener\('dblclick'/);
assert.match(mini, /scope-mini-move/);
assert.match(mini, /event\.shiftKey && event\.key === 'F10'/);

const saved = layout.createLayout({ mode: 'split', windows: {
  histogram: {
    bounds: { x: 100, y: 120, width: 560, height: 360 },
    miniBounds: { x: -80, y: 220, width: 28, height: 28 },
    visible: true, detached: true, minimized: true, alwaysOnTop: false,
  },
} });
assert.deepEqual(layout.deserializeLayout(layout.serializeLayout(saved)).windows.histogram.miniBounds, { x: -80, y: 220, width: 28, height: 28 });
assert.deepEqual(saved.windows.histogram.bounds, { x: 100, y: 120, width: 560, height: 360 }, 'expanded bounds remain independent of mini position');
assert.equal(saved.windows.histogram.alwaysOnTop, false, 'a stored always-on-top opt-out is retained');
assert.equal(layout.createLayout({ mode: 'split', windows: { histogram: { detached: true, visible: true } } }).windows.histogram.alwaysOnTop, true, 'detached Scope defaults to the foreground');
assert.deepEqual(layout.recoverWindowBounds(saved.windows.histogram.miniBounds, [{ workArea: { x: 0, y: 0, width: 800, height: 600 } }], { x: 0, y: 0, width: 28, height: 28 }, 16), { x: 0, y: 0, width: 28, height: 28 }, 'unreachable mini bounds recover to a visible icon position');

class Element {
  constructor(id) { this.id = id; this.handlers = new Map(); this.dataset = {}; this.attributes = {}; this.style = {}; this.hidden = false; }
  addEventListener(type, handler) { this.handlers.set(type, handler); }
  setAttribute(name, value) { this.attributes[name] = value; }
  setPointerCapture() {}
  focus(options) { this.focused = true; this.focusOptions = options; }
  append(...nodes) { this.children = [...(this.children || []), ...nodes]; }
  prepend(...nodes) { this.children = [...nodes, ...(this.children || [])]; }
  querySelector() { return null; }
  getBoundingClientRect() { return { left: 7, top: 9, width: 28, height: 28 }; }
  querySelector(selector) { return selector === 'svg' ? { getBoundingClientRect: () => ({ left: 13, top: 15, width: 16, height: 16 }) } : null; }
  fire(type, values = {}) { this.handlers.get(type)?.({ preventDefault() {}, stopPropagation() {}, pointerId: 1, button: 0, screenX: 10, screenY: 20, detail: 1, ...values }); }
}

const elements = new Map(['mini-bar', 'restore', 'scope-icon', 'mini-status'].map(id => [id, new Element(id)]));
const commands = [];
const pendingTimers = new Map();
const miniWindowHandlers = new Map();
let miniStateHandler = null;
let nextTimer = 1;
const context = {
  URLSearchParams,
  location: { search: '?id=histogram' },
  document: { title: '', documentElement: { lang: 'zh-CN' }, getElementById: id => elements.get(id) },
  window: { screenX: 50, screenY: 60, addEventListener: (type, handler) => miniWindowHandlers.set(type, handler), ScopesI18n: { locale: 'zh-CN', t: key => key }, scopes: { command: (...args) => { commands.push(args); return Promise.resolve(); }, onState(handler) { miniStateHandler = handler; } } },
  setTimeout: callback => { const id = nextTimer++; pendingTimers.set(id, callback); return id; },
  clearTimeout: id => pendingTimers.delete(id),
  Date: { now: () => 1000 },
};
vm.runInNewContext(mini, context);
assert.equal(context.document.documentElement.lang, 'zh-CN', 'mini declares the active UI language');
assert.equal(elements.get('mini-bar').attributes['aria-label'], 'chart.histogram', 'mini landmark uses the localized Scope name');
const miniStatus = elements.get('mini-status'), miniRestore = elements.get('restore');
miniStateHandler({ running: true, source: 'screen', autoPausedReason: 'no-visible-chart-consumers' });
assert.equal(miniStatus.hidden, true, 'automatic standby has no mini indicator');
assert.doesNotMatch(miniRestore.attributes['aria-label'], /standby|auto.?pause|hidden|no visible chart/i, 'automatic standby is omitted from the restore control accessible name');
assert.doesNotMatch(miniStatus.title, /standby|auto.?pause|hidden|no visible chart/i, 'automatic standby is omitted from status tooltip text');
miniStateHandler({ running: false, source: 'screen', autoPausedReason: null });
assert.equal(miniStatus.dataset.state, 'paused', 'manual pause remains indicated');
assert.equal(miniStatus.textContent, 'Ⅱ', 'manual pause retains its status glyph');
miniStateHandler({ running: true, source: 'screen', comparisonMode: 'B' });
assert.equal(miniStatus.dataset.state, 'static', 'static reference mode remains indicated');
assert.equal(miniStatus.textContent, 'B', 'static reference retains its status glyph');
miniStateHandler({ productError: 'capture failed', productLifecycle: 'error' });
assert.equal(miniStatus.dataset.state, 'error', 'errors remain indicated');
assert.equal(miniStatus.textContent, '!', 'errors retain their status glyph');
const restore = elements.get('restore');
miniWindowHandlers.get('focus')();
assert.equal(restore.focused, true, 'keyboard handoff focuses the mini restore control');
restore.fire('pointerdown', { screenX: 10, screenY: 20 });
restore.fire('pointermove', { screenX: 30, screenY: 35 });
restore.fire('pointerup', { screenX: 30, screenY: 35 });
restore.fire('click', { detail: 1 });
restore.fire('dblclick');
assert.equal(JSON.stringify(commands), JSON.stringify([['scope-mini-move', { x: 70, y: 75 }]]), 'drag end sends one position and suppresses its synthetic double-click');
restore.fire('keydown', { key: 'F10', shiftKey: true });
assert.equal(JSON.stringify(commands.at(-1)), JSON.stringify(['scope-mini-menu', { id: 'histogram', locale: 'zh-CN' }]));
restore.fire('keydown', { key: 'Enter' });
restore.fire('click', { detail: 0 });
assert.equal(JSON.stringify(commands.at(-1)), JSON.stringify(['scope-restore', { id: 'histogram', focus: true }]), 'keyboard activation requests focus handoff to the restored Scope');
restore.fire('contextmenu');
assert.equal(JSON.stringify(commands.at(-1)), JSON.stringify(['scope-mini-menu', { id: 'histogram', locale: 'zh-CN' }]), 'right-click opens the native mini menu with the UI locale');
restore.fire('pointerdown');
restore.fire('pointermove', { screenX: 30, screenY: 35 });
assert.ok(pendingTimers.size > 0, 'drag movement schedules a throttled position update');
restore.fire('pointercancel');
assert.equal(pendingTimers.size, 0, 'pointer cancellation clears a pending mini move timer');
assert.equal(commands.at(-1)[0], 'scope-mini-menu', 'pointer cancellation does not send a late position update');

const titleCommands = [];
const start = renderer.indexOf('function installDockInteractions(){');
const end = renderer.indexOf('\nfunction updateScopeWindowControls', start);
assert.ok(start >= 0 && end > start, 'renderer installDockInteractions is extractable for synthetic DOM regression');
const installInteractions = mode => {
  const head = new Element('head');
  const tiles = ['histogram', 'vectorscope', 'waveform'].map(id => {
    const tile = new Element(id), canvas = new Element(`${id}-canvas`);
    tile.dataset.scope = id;
    tile.querySelector = selector => selector === '.section-head' ? head : selector === 'canvas' ? canvas : null;
    return { tile, canvas };
  });
  const dock = { querySelectorAll: () => tiles.map(item => item.tile) };
  vm.runInNewContext(`${renderer.slice(start, end)}; installDockInteractions();`, {
    document: { getElementById: id => id === 'scope-dock' ? dock : null, createElement: tag => new Element(tag) },
    window: { screenX: 100, screenY: 200, scopes: { command: (...args) => { titleCommands.push(args); return Promise.resolve(); } } },
    viewMode: mode, $: id => id === 'scope-dock' ? dock : null,
    t: key => key, comparisonError() {},
  });
  return { head, tiles };
};
let { head, tiles } = installInteractions('waveform');
for (const { tile, canvas } of tiles) {
  canvas.fire('dblclick');
  assert.equal(JSON.stringify(titleCommands.at(-1)), JSON.stringify(['scope-minimize', { id: tile.dataset.scope }]));
}
const titleIcon = head.children.find(node => node.dataset.scopeIcon === 'histogram');
assert.ok(titleIcon, 'detached title receives its type icon');
titleIcon.fire('dblclick');
assert.equal(JSON.stringify(titleCommands.at(-1)), JSON.stringify(['scope-minimize', { id: 'histogram' }]));
titleIcon.fire('keydown', { key: ' ' });
assert.equal(JSON.stringify(titleCommands.at(-1)), JSON.stringify(['scope-minimize', { id: 'histogram', focus: true }]), 'Space folds the Scope by keyboard and requests focus handoff');
const commandCountBeforeCombined = titleCommands.length;
({ head, tiles } = installInteractions('combined'));
for (const { canvas } of tiles) canvas.fire('dblclick');
assert.equal(titleCommands.length, commandCountBeforeCombined, 'combined view chart double-click remains a normal chart interaction');
async function testMainLifecycle() {
  const { api, FakeWindow } = loadMainVm();
  const chart = new FakeWindow({ x: 120, y: 140, width: 560, height: 360, show: true });
  api.setWindow('histogram', chart, false, { x: 10, y: 20, width: 28, height: 28 });
  await api.dispatch(chart.webContents, 'scope-top', { id: 'histogram', topmost: false });
  await api.dispatch(chart.webContents, 'scope-minimize', { id: 'histogram' });
  const mini = api.getMini('histogram');
  assert.ok(mini, 'scope-minimize creates the registered mini window');
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  await api.flushAlignment();
  assert.deepEqual({ x: mini.getBounds().x, y: mini.getBounds().y }, { x: 120, y: 140 }, 'main aligns the mini from its measured title-element anchor');
  assert.deepEqual(mini.options && { width: mini.options.width, height: mini.options.height, skipTaskbar: mini.options.skipTaskbar, alwaysOnTop: mini.options.alwaysOnTop }, { width: 30, height: 30, skipTaskbar: true, alwaysOnTop: true });
  assert.equal(mini.alwaysOnTop, true, 'the newly-created mini is enforced topmost even when its Scope is not');
  assert.equal(chart.isVisible(), false, 'collapsed Scope stays hidden');
  assert.equal(api.getLayout().windows.histogram.bounds.width, 560, 'collapse keeps the expanded window bounds');
  assert.equal(api.hasConsumer(), false, 'a minimized Scope is not a sampling consumer');
  await api.dispatch(mini.webContents, 'scope-mini-move', { x: 220, y: 180 });
  assert.ok(mini.getBounds().width >= 28 && mini.getBounds().height >= 28, 'drag keeps a valid native mini window');
  assert.equal(JSON.stringify(api.getLayout().windows.histogram.miniBounds), JSON.stringify({ x: 220, y: 180, width: 30, height: 30 }), 'move persists the requested mini position with the fixed native size');
  assert.ok(api.getLayout().windows.histogram.miniBounds, 'moving the icon records its visible screen anchor');
  await api.dispatch(mini.webContents, 'scope-mini-menu', { id: 'histogram', locale: 'zh-CN' });
  assert.equal(JSON.stringify(api.getMenus()[0].map(item => item.label)), JSON.stringify(['恢复 Scope', '收回 Scope']), 'native menu follows the mini UI locale instead of the OS app locale');
  await api.dispatch(mini.webContents, 'scope-mini-menu', { id: 'histogram', locale: 'en-US' });
  assert.equal(JSON.stringify(api.getMenus()[1].map(item => item.label)), JSON.stringify(['Restore Scope', 'Dock Scope']), 'the same menu follows an English UI on the next request');
  const { api: chineseOsApi, FakeWindow: ChineseOsWindow } = loadMainVm('zh-CN');
  const chineseOsChart = new ChineseOsWindow({ show: true });
  chineseOsApi.setWindow('histogram', chineseOsChart);
  await chineseOsApi.dispatch(chineseOsChart.webContents, 'scope-minimize', { id: 'histogram' });
  await chineseOsApi.dispatch(chineseOsApi.getMini('histogram').webContents, 'scope-mini-menu', { id: 'histogram', locale: 'en-US' });
  assert.equal(JSON.stringify(chineseOsApi.getMenus()[0].map(item => item.label)), JSON.stringify(['Restore Scope', 'Dock Scope']), 'English UI labels override a Chinese OS locale');
  await api.dispatch(mini.webContents, 'scope-restore', { id: 'histogram' });
  assert.equal(api.getLayout().windows.histogram.minimized, false);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  await api.flushAlignment();
  await chart.scopeRestoreReady;
  assert.equal(chart.isVisible(), true, 'restore shows the same detached Scope window');
  assert.ok(api.getLayout().windows.histogram.miniBounds, 'mini anchor remains available after restore');
  chart.setBounds({ x: 500, y: 510, width: 560, height: 360 });
  await api.dispatch(chart.webContents, 'scope-minimize', { id: 'histogram' });
  await api.flushAlignment();
  await api.getMini('histogram').alignmentReady;
  assert.deepEqual({ x: api.getLayout().windows.histogram.miniBounds.x, y: api.getLayout().windows.histogram.miniBounds.y }, { x: 500, y: 510 }, 're-collapse follows the expanded Scope position instead of stale mini coordinates');

  const visiblePeer = new FakeWindow({ show: true });
  api.setWindow('vectorscope', visiblePeer);
  assert.equal(api.hasConsumer(), true, 'another visible chart keeps sampling enabled');
  const userPauseSender = visiblePeer.webContents;
  await api.dispatch(userPauseSender, 'pause');
  assert.equal(api.getState().running, false, 'user pause intent is retained');
  await api.dispatch(chart.webContents, 'scope-minimize', { id: 'histogram' });
  const preferenceMini = api.getMini('histogram');
  await api.dispatch(preferenceMini.webContents, 'scope-top', { id: 'histogram', topmost: true });
  assert.equal(chart.alwaysOnTop, true, 'changing the expanded Scope preference while collapsed updates the hidden chart window');
  assert.equal(preferenceMini.alwaysOnTop, true, 'the mini remains topmost when the Scope preference is enabled');
  await api.dispatch(preferenceMini.webContents, 'scope-top', { id: 'histogram', topmost: false });
  assert.equal(api.getLayout().windows.histogram.alwaysOnTop, false, 'changing Scope pin preference while collapsed updates its expanded-window preference');
  assert.equal(chart.alwaysOnTop, false, 'the expanded Scope remains unpinned while collapsed');
  assert.equal(preferenceMini.alwaysOnTop, true, 'changing Scope pin preference does not unpin the mini');
  assert.equal(preferenceMini.zOrderHistory.at(-1), true, 'every pin change re-enforces the mini above other windows');
  await api.dispatch(preferenceMini.webContents, 'scope-restore', { id: 'histogram' });
  await Promise.resolve();
  assert.equal(chart.alwaysOnTop, false, 'restoring the Scope honors its separate unpinned preference');
  await api.dispatch(chart.webContents, 'scope-minimize', { id: 'histogram' });
  const closingMini = api.getMini('histogram');
  closingMini.close();
  assert.equal(closingMini.isDestroyed(), true, 'native close must not leave an orphan icon window');
  assert.equal(api.getMini('histogram'), null, 'the closed mini is no longer registered');
  assert.equal(api.getLayout().windows.histogram.detached, false, 'native close of the mini docks the Scope without destroying its expanded state');
  assert.equal(api.getState().running, false, 'restoring a Scope does not override manual pause');

  const oddBoundsChart = new FakeWindow({ show: true });
  api.setWindow('histogram', oddBoundsChart, false, { x: -200, y: 140, width: 236, height: 28 });
  await api.dispatch(oddBoundsChart.webContents, 'scope-minimize', { id: 'histogram' });
  assert.deepEqual({ width: api.getMini('histogram').options.width, height: api.getMini('histogram').options.height }, { width: 30, height: 30 }, 'stored mini dimensions never change the 30px native window size');
  assert.ok(api.getMini('histogram').getBounds().x + 30 >= 16, 'screen recovery validates the normalized 30px native footprint');

  const focusChart = new FakeWindow({ show: true });
  api.setWindow('vectorscope', focusChart);
  await api.dispatch(focusChart.webContents, 'scope-minimize', { id: 'vectorscope', focus: true });
  const focusMini = api.getMini('vectorscope');
  await api.flushAlignment();
  await focusMini.alignmentReady;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(focusMini.focused, true, 'keyboard collapse gives native focus to the mini window');
  assert.equal(focusMini.webContents.focused, true, 'keyboard collapse transfers renderer focus to the mini');

  const restoreChart = new FakeWindow({ show: true });
  api.setWindow('waveform', restoreChart, true);
  await api.dispatch(restoreChart.webContents, 'scope-restore', { id: 'waveform', focus: true });
  await Promise.resolve();
  assert.equal(restoreChart.focused, true, 'keyboard restore focuses the chart window');
  assert.equal(restoreChart.webContents.focused, true, 'keyboard restore focuses the chart renderer');
  api.clearWindow('waveform');
  api.setLayout({ ...api.getLayout(), windows: { ...api.getLayout().windows, waveform: { ...api.getLayout().windows.waveform, detached: true, minimized: true, visible: false } } });
  api.deferNextWindowLoad();
  await api.dispatch(focusChart.webContents, 'scope-restore', { id: 'waveform', focus: true });
  await Promise.resolve();
  const restoredLoadingChart = api.getLayout().windows.waveform;
  assert.equal(restoredLoadingChart.detached, true, 'new-chart focus restore retains detached state while its renderer loads');
  const newChartWindow = api.getWindow('waveform');
  assert.equal(newChartWindow.webContents.focused, undefined, 'renderer focus waits until the new chart has finished loading');
  api.finishWindowLoad('waveform');
  await api.flushAlignment();
  await newChartWindow.scopeRestoreReady;
  assert.equal(newChartWindow.webContents.focused, true, 'new chart receives deferred renderer focus after load');

  api.setLayout({ ...api.getLayout(), windows: { ...api.getLayout().windows, waveform: { ...api.getLayout().windows.waveform, detached: true, minimized: true, visible: false } } });
  api.clearWindow('waveform');
  api.deferNextWindowLoad();
  await api.dispatch(focusChart.webContents, 'scope-restore', { id: 'waveform', focus: true });
  await Promise.resolve();
  const dockedLoadingChart = api.getWindow('waveform');
  await api.dispatch(focusChart.webContents, 'attach-scope', 'waveform');
  api.finishWindowLoad('waveform');
  assert.equal(dockedLoadingChart.webContents.focused, undefined, 'a late load cannot focus a Scope docked while restore was pending');

  api.setLayout({ ...api.getLayout(), windows: { ...api.getLayout().windows, waveform: { ...api.getLayout().windows.waveform, detached: true, minimized: true, visible: false } } });
  api.clearWindow('waveform');
  api.deferNextWindowLoad();
  await api.dispatch(focusChart.webContents, 'scope-restore', { id: 'waveform', focus: true });
  await Promise.resolve();
  const collapsedLoadingChart = api.getWindow('waveform');
  await api.dispatch(focusChart.webContents, 'scope-minimize', { id: 'waveform' });
  api.finishWindowLoad('waveform');
  assert.equal(collapsedLoadingChart.webContents.focused, undefined, 'a late load cannot focus a Scope minimized while restore was pending');

  api.setWindow('histogram', new FakeWindow({ show: true }));
  api.setWindow('vectorscope', new FakeWindow({ show: true }));
  api.setWindow('waveform', new FakeWindow({ show: true }));
  api.setDialogLayout(null);
  const workflowSender = api.getWindow('histogram').webContents;
  for (const id of ['histogram', 'vectorscope', 'waveform']) await api.dispatch(workflowSender, 'attach-scope', id);
  for (const id of ['histogram', 'vectorscope', 'waveform']) await api.dispatch(workflowSender, 'detach-scope', { id });
  await api.dispatch(workflowSender, 'scope-minimize', { id: 'waveform' });
  const savedMini = api.getMini('waveform');
  await api.flushAlignment();
  await api.dispatch(savedMini.webContents, 'scope-mini-move', { x: 180, y: 190 });
  await api.dispatch(workflowSender, 'save-layout');
  assert.ok(api.getSavedLayout(), 'save-layout records detached and minimized Scope state');
  const expandedChart = api.getWindow('histogram');
  const savedExpandedBounds = api.getLayout().windows.histogram.bounds;
  expandedChart.setBounds({ x: 350, y: 340, width: 400, height: 300 });
  for (const id of ['histogram', 'vectorscope']) await api.dispatch(workflowSender, 'attach-scope', id);
  await api.dispatch(savedMini.webContents, 'scope-mini-move', { x: 320, y: 330 });
  assert.deepEqual(savedMini.getBounds(), { x: 320, y: 330, width: 30, height: 30 }, 'mini can move after the layout snapshot is saved');
  await api.dispatch(workflowSender, 'load-layout');
  assert.equal(api.getLayout().mode, 'combined', 'loading retains the saved combined panel mode');
  assert.deepEqual(['histogram', 'vectorscope', 'waveform'].map(id => api.getLayout().windows[id].detached), [true, true, true], 'loading a combined layout restores its per-Scope detached state');
  assert.equal(api.getLayout().windows.waveform.minimized, true, 'loading preserves the saved minimized Scope state');
  assert.deepEqual(expandedChart.getBounds(), savedExpandedBounds, 'loading a Combined layout restores saved bounds for an already-open expanded Scope');
  assert.ok(api.getMini('waveform'), 'loading recreates the saved mini window');
  assert.equal(api.getMini('waveform'), savedMini, 'loading reuses the already-open mini');
  assert.equal(savedMini.zOrderHistory.at(-1), true, 'loading re-enforces the mini as topmost');
  assert.deepEqual(savedMini.getBounds(), { x: 320, y: 330, width: 30, height: 30 }, 'loading a Combined layout preserves the current native mini position');
  await api.dispatch(workflowSender, 'layout-mode', 'combined');
  assert.deepEqual(['histogram', 'vectorscope', 'waveform'].map(id => api.getLayout().windows[id].detached), [false, false, false], 'an explicit Combined mode command still docks every Scope');

  const minimizedPanel = new FakeWindow({ x: 100, y: 100, width: 640, height: 500, show: true });
  api.setPanel(minimizedPanel);
  api.setWindow('histogram', new FakeWindow({ show: true }));
  api.setWindow('vectorscope', new FakeWindow({ show: true }));
  api.setWindow('waveform', new FakeWindow({ show: true }));
  api.syncPanelCompactControls(true);
  assert.equal(minimizedPanel.getBounds().height, 184);
  minimizedPanel.minimize();
  api.setDetached('histogram', false);
  api.syncPanelCompactControls(false);
  minimizedPanel.restore();
  api.change();
  assert.equal(minimizedPanel.getBounds().height, 500, 'restoring after compact state changed while minimized applies the pending expanded bounds');
  api.setDetached('histogram', true);
  api.syncPanelCompactControls(true);
  minimizedPanel.minimize();
  api.setDetached('histogram', false);
  api.syncPanelCompactControls(false);
  minimizedPanel.restore();
  api.change();
  assert.equal(minimizedPanel.getBounds().height, 500, 'restoring after expanded-to-compact change applies the expanded bounds');
  for (let index = 0; index < 3; index += 1) {
    const targetCompact = index % 2 === 0;
    api.setDetachedCount(targetCompact ? 2 : 3);
    api.syncPanelCompactControls(!targetCompact);
    minimizedPanel.minimize();
    api.setDetachedCount(targetCompact ? 3 : 2);
    api.syncPanelCompactControls(targetCompact);
    minimizedPanel.restore();
    api.change();
    assert.equal(minimizedPanel.getBounds().height, targetCompact ? 184 : 500, 'repeated minimized transitions retain the latest panel target');
  }
  api.setPanelExpandedBounds({ x: 100, y: 100, width: 640, height: 184 });
  api.syncPanelCompactControls(false, true);
  assert.equal(minimizedPanel.getBounds().height, 500, 'legacy compact bounds are clamped to the expanded panel minimum');

  const splitPanel = new FakeWindow({ show: true });
  api.setPanel(splitPanel);
  const splitChart = new FakeWindow({ show: true });
  api.setWindow('waveform', splitChart);
  await api.dispatch(splitChart.webContents, 'scope-minimize', { id: 'waveform' });
  assert.ok(api.getMini('waveform'));
  await api.dispatch(splitChart.webContents, 'layout-action', { action: 'split-all' });
  assert.equal(api.getMini('waveform'), null, 'split-all closes a mini for a Scope that is no longer minimized');
  await api.dispatch(splitChart.webContents, 'layout-mode', 'combined');
  assert.equal(api.getMini('waveform'), null, 'combined mode cannot leave a stale mini window');
  await api.dispatch(splitChart.webContents, 'layout-action', { action: 'split-all' });
  await api.dispatch(splitChart.webContents, 'scope-minimize', { id: 'waveform' });
  api.setDialogLayout(layout.createLayout({ mode: 'split', windows: {
    panel: { bounds: { x: 100, y: 100, width: 640, height: 500 } },
    waveform: { bounds: { x: 100, y: 100, width: 560, height: 360 }, detached: false, minimized: true, visible: false },
  } }));
  await api.dispatch(splitChart.webContents, 'load-layout');
  assert.equal(api.getMini('waveform'), null, 'loading a split layout with detached=false/minimized=true closes an orphan mini');
  assert.equal(api.getLayout().windows.waveform.detached, false, 'loaded split layout preserves its explicit docked state');
  await api.dispatch(splitChart.webContents, 'detach-scope', { id: 'waveform' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(api.getLayout().windows.waveform.detached, true, 'a docked minimized Scope can be explicitly detached after loading');
  assert.equal(api.getLayout().windows.waveform.minimized, false, 'detaching clears the stale minimized state');
  assert.equal(api.getWindow('waveform').isVisible(), true, 'the detached expanded Scope window is shown');
  assert.equal(api.getMini('waveform'), null, 'detaching leaves no stale mini');

  const freshLoadApi = loadMainVm().api;
  const freshLoadChart = new FakeWindow({ show: false });
  freshLoadApi.setWindow('waveform', freshLoadChart);
  freshLoadApi.setDialogLayout(layout.createLayout({ mode: 'split', windows: {
    panel: { bounds: { x: 100, y: 100, width: 640, height: 500 } },
    waveform: { bounds: { x: 100, y: 100, width: 560, height: 360 }, detached: false, minimized: true, visible: false },
  } }));
  await freshLoadApi.dispatch(freshLoadChart.webContents, 'load-layout');
  assert.equal(freshLoadApi.getMini('waveform'), null, 'fresh load starts without a mini for a docked Scope');
  await freshLoadApi.dispatch(freshLoadChart.webContents, 'detach-scope', { id: 'waveform' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(freshLoadApi.getLayout().windows.waveform.detached, true, 'fresh loaded docked Scope can be detached');
  assert.equal(freshLoadApi.getLayout().windows.waveform.minimized, false, 'fresh detach clears loaded minimized state');
  assert.equal(freshLoadChart.isVisible(), true, 'fresh detach shows the expanded Scope window');
  assert.equal(freshLoadApi.getMini('waveform'), null, 'fresh detach leaves no mini');

  const staleMiniApi = loadMainVm().api;
  const staleMiniChart = new FakeWindow({ show: true });
  staleMiniApi.setWindow('waveform', staleMiniChart);
  await staleMiniApi.dispatch(staleMiniChart.webContents, 'scope-minimize', { id: 'waveform' });
  const staleMini = staleMiniApi.getMini('waveform');
  staleMiniApi.setLayout({ ...staleMiniApi.getLayout(), windows: { ...staleMiniApi.getLayout().windows, waveform: { ...staleMiniApi.getLayout().windows.waveform, detached: false, minimized: true, visible: false } } });
  await staleMiniApi.dispatch(staleMiniChart.webContents, 'detach-scope', { id: 'waveform' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(staleMiniApi.getLayout().windows.waveform.detached, true, 'detaching with an orphan mini leaves the Scope detached');
  assert.equal(staleMiniApi.getLayout().windows.waveform.minimized, false, 'detaching with an orphan mini clears minimized state');
  assert.equal(staleMiniChart.isVisible(), true, 'detaching with an orphan mini shows the expanded Scope');
  assert.equal(staleMini.isDestroyed(), true, 'detaching closes the orphan mini');
  assert.equal(staleMiniApi.getMini('waveform'), null, 'detaching clears the orphan mini reference');

  const attachAllApi = loadMainVm().api;
  const attachAllChart = new FakeWindow({ show: true });
  for (const id of ['histogram', 'vectorscope', 'waveform']) {
    const chart = id === 'waveform' ? attachAllChart : new FakeWindow({ show: true });
    attachAllApi.setWindow(id, chart);
    await attachAllApi.dispatch(chart.webContents, 'detach-scope', { id });
    await attachAllApi.dispatch(chart.webContents, 'scope-minimize', { id });
  }
  const attachAllMinis = ['histogram', 'vectorscope', 'waveform'].map(id => attachAllApi.getMini(id));
  await attachAllApi.dispatch(attachAllChart.webContents, 'layout-action', { action: 'attach-all' });
  assert.deepEqual(['histogram', 'vectorscope', 'waveform'].map(id => attachAllApi.getLayout().windows[id].detached), [false, false, false], 'attach-all docks every Scope');
  assert.deepEqual(['histogram', 'vectorscope', 'waveform'].map(id => attachAllApi.getLayout().windows[id].minimized), [false, false, false], 'attach-all clears minimized state for every Scope');
  assert.deepEqual(attachAllMinis.map(mini => mini.isDestroyed()), [true, true, true], 'attach-all closes every mini');
  assert.deepEqual(attachAllMinis.map(mini => mini.closeCalls), [1, 1, 1], 'attach-all closes each mini exactly once');

  await api.dispatch(splitChart.webContents, 'layout-action', { action: 'split-all' });
  await api.dispatch(splitChart.webContents, 'layout-mode', 'split');
  await api.dispatch(splitChart.webContents, 'attach-scope', 'histogram');
  await api.dispatch(splitChart.webContents, 'attach-scope', 'vectorscope');
  await api.dispatch(splitChart.webContents, 'attach-scope', 'waveform');
  assert.equal(api.getLayout().mode, 'combined', 'docking the last detached Scope normalizes the layout mode');

  const closeApi = loadMainVm().api;
  const commandChart = new FakeWindow({ show: true });
  closeApi.setWindow('waveform', commandChart);
  closeApi.clearWindow('histogram');
  await closeApi.dispatch(commandChart.webContents, 'detach-scope', { id: 'histogram' });
  const closeChart = closeApi.getWindow('histogram');
  await closeApi.dispatch(closeChart.webContents, 'detach-scope', { id: 'vectorscope' });
  const peerChart = closeApi.getWindow('vectorscope');
  closeApi.getLayout().windows.waveform.detached = false;
  closeApi.getLayout().mode = 'split';
  await closeApi.dispatch(closeChart.webContents, 'scope-minimize', { id: 'histogram' });
  const chartMini = closeApi.getMini('histogram');
  let closePrevented = false;
  closeChart.emit('close', { preventDefault() { closePrevented = true; } });
  assert.equal(closePrevented, true, 'native chart close is intercepted while the Scope is detached');
  assert.equal(closeChart.isDestroyed(), false, 'native chart close preserves its expanded window');
  assert.equal(closeChart.isVisible(), false, 'native chart close hides the expanded window');
  assert.equal(closeApi.getMini('histogram'), null, 'native chart close closes its mini icon');
  assert.equal(chartMini.isDestroyed(), true, 'native chart close destroys the mini rather than orphaning it');
  assert.equal(closeApi.getLayout().windows.histogram.detached, false, 'native chart close docks that Scope');
  assert.equal(closeApi.getLayout().windows.vectorscope.detached, true, 'docking one Scope leaves its peer detached');
  assert.equal(peerChart.isVisible(), true, 'docking one Scope leaves its peer visible');
  peerChart.emit('close', { preventDefault() {} });
  assert.equal(closeApi.getLayout().mode, 'combined', 'docking the last detached Scope normalizes the layout');
}

testMainLifecycle().then(() => {
  console.log(JSON.stringify({ status: 'ok', mainVm: true, miniHandlerDrag: true, expandedBoundsPreserved: true, miniNativeSize: '30x30', visibleGlyph: '28x28', keyboardRestore: true, dockingMenu: true, samplingConsumerBehavior: true }));
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
