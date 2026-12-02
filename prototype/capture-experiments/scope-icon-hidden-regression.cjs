'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createI18n } = require('../i18n.js');

const root = path.resolve(__dirname, '..', '..');

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const child = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', __filename], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
    stdio: 'inherit',
    timeout: 90000,
    windowsHide: true,
  });
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}

const { app, BrowserWindow, ipcMain } = require('electron');
const sourceMain = fs.readFileSync(path.join(root, 'prototype', 'main.cjs'), 'utf8');
const commands = [];
const acknowledgements = [];
const windows = new Set();
let watchdog = null;

function createHiddenWindow(options) {
  const window = new BrowserWindow({ show: false, ...options });
  windows.add(window);
  return window;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function main() {
  app.commandLine.appendSwitch('lang', 'en-US');
  app.setPath('userData', path.join(root, '.cache', 'scope-icon-hidden-test', String(process.pid)));
  await app.whenReady();
  ipcMain.handle('command', (_event, action, value) => {
    commands.push({ action, value });
    if (action === 'get-shortcuts') return { schemaVersion: 1, bindings: {} };
    return { ok: true };
  });
  ipcMain.on('frame-done', (_event, frame) => acknowledgements.push(frame));
  watchdog = setTimeout(() => {
    console.error('scope-icon-hidden-regression timed out');
    app.exit(1);
  }, 60000);
  watchdog.unref();

  const chart = createHiddenWindow({
    frame: false,
    webPreferences: { preload: path.join(root, 'prototype', 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
  });
  await chart.loadFile(path.join(root, 'prototype', 'index.html'), { search: '?view=histogram' });
  await chart.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 80))');
  const liveRegionProbe=await chart.webContents.executeJavaScript(`(() => {
    lastFrameAt=Date.now()-2500;
    projectStatus({...state,source:'screen',running:true,productLifecycle:'running',autoPausedReason:null},metadata);
    const live=document.getElementById('scope-status-announcer'),visual=document.getElementById('scope-status');
    let mutations=0;const observer=new MutationObserver(records=>mutations+=records.length);
    observer.observe(live,{childList:true,characterData:true,subtree:true});
    const before=visual.textContent;lastFrameAt-=1000;
    projectStatus({...state,source:'screen',running:true,productLifecycle:'running',autoPausedReason:null},metadata);
    const after=visual.textContent;observer.disconnect();
    projectStatus({...state,source:'screen',running:true,productLifecycle:'running',autoPausedReason:'no-visible-chart-consumers'},metadata);
    return {before,after,ageVisible:before!==after,ageAnnouncementMutations:mutations,autoPaused:document.getElementById('run-status').textContent};
  })()`);
  assert.equal(liveRegionProbe.ageVisible,true,'visual freshness age continues to update');
  assert.equal(liveRegionProbe.ageAnnouncementMutations,0,'age-only refresh does not mutate the polite live region');
    assert.match(liveRegionProbe.autoPaused,/standby|no visible charts|hidden or minimized/i,'automatic pause is shown as standby, not running');
  const chartUi = await chart.webContents.executeJavaScript(`(() => {
    const icon = document.querySelector('[data-scope-icon="histogram"]');
    window.__drawCalls = 0;
    for (const name of ['fillRect', 'putImageData', 'drawImage']) {
      const original = CanvasRenderingContext2D.prototype[name];
      CanvasRenderingContext2D.prototype[name] = function(...args) { window.__drawCalls += 1; return original.apply(this, args); };
    }
    return {
      icon: Boolean(icon && icon.querySelector('svg')),
      iconRegion: getComputedStyle(icon).webkitAppRegion,
      minimizeControl: Boolean(document.querySelector('[data-scope-minimize="histogram"]')),
      topControl: Boolean(document.querySelector('[data-scope-top="histogram"]')),
    };
  })()`);
  assert.deepEqual(chartUi, { icon: true, iconRegion: 'no-drag', minimizeControl: true, topControl: true });
  chart.setBounds({ x: 240, y: 180, width: 560, height: 360 });
  const titleAnchor = await chart.webContents.executeJavaScript(`(() => {
    const button = document.querySelector('[data-scope-icon="histogram"]'), rect = button.getBoundingClientRect();
    return { localX: rect.left, localY: rect.top, width: rect.width, height: rect.height, screenX: window.screenX, screenY: window.screenY, dpr: devicePixelRatio };
  })()`);
  assert.ok(Number.isFinite(titleAnchor.localX) && Number.isFinite(titleAnchor.localY), 'detached title button exposes a finite local anchor');

  const emitIconKey = async key => chart.webContents.executeJavaScript(`document.querySelector('[data-scope-icon="histogram"]').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`);
  await chart.webContents.executeJavaScript(`document.querySelector('[data-scope-icon="histogram"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}))`);
  await emitIconKey('Enter');
  await emitIconKey(' ');
  await delay(40);
  assert.deepEqual(commands.filter(item => item.action === 'scope-minimize').length, 3, 'title icon double-click, Enter and Space minimize this Scope');
  const minimizeCommands=commands.filter(item=>item.action==='scope-minimize');
  assert.equal(minimizeCommands[0].value.point, undefined, 'main measures the title control directly instead of trusting renderer coordinates');
  assert.equal(minimizeCommands[0].value.focus,undefined,'mouse double-click must preserve inactive-window behavior');
  assert.equal(minimizeCommands[1].value.focus,true,'Enter minimization must request focus handoff');
  assert.equal(minimizeCommands[2].value.focus,true,'Space minimization must request focus handoff');

  const baseState = {
    source: 'bars', running: true, rate: 2, sampleWidth: 320, border: true, alwaysOnTop: true,
    generation: 2, comparisonMode: 'B', layoutMode: 'split', detachedScopes: ['histogram'],
    dock: { order: ['histogram', 'vectorscope', 'waveform'] }, message: 'ready',
  };
  chart.webContents.send('state', baseState);
  chart.webContents.send('state', { ...baseState, scopeWindow: { id: 'histogram', detached: true, minimized: true, alwaysOnTop: true } });
  await chart.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 50))');
  await chart.webContents.executeJavaScript('window.__drawCalls = 0');
  chart.webContents.send('state', baseState);
  const hist = Object.fromEntries(['R', 'G', 'B', 'LUMA', 'RGB'].map(key => [key, Array(256).fill(0)]));
  chart.webContents.send('reference-group', {
    schemaVersion: 1, originalPixelsPersisted: false, selectedId: 'cached-b',
    references: [{ id: 'cached-b', name: 'Cached B', width: 2, height: 2, analysisCount: 1,
      analysis: { width: 2, height: 2, sw: 1, sh: 1, count: 1, invalid: 0, hist, sample: [64, 128, 192, 255] } }],
  });
  chart.webContents.send('frame', { frameId: 991, generation: 2, width: 2, height: 2 });
  await delay(50);
  assert.equal(await chart.webContents.executeJavaScript('window.__drawCalls'), 0, 'generic state, minimized state, B cache and a late frame do not draw');
  assert.ok(acknowledgements.some(frame => frame.frameId === 991), 'late frame receives an ACK while minimized');
  chart.webContents.send('state', { ...baseState, scopeWindow: { id: 'histogram', detached: true, minimized: false, alwaysOnTop: true } });
  await delay(50);
  assert.ok(await chart.webContents.executeJavaScript('window.__drawCalls') > 0, 'restore redraws the cached B reference');

  const mini = createHiddenWindow({
    x: 120, y: 140, width: 30, height: 30, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(root, 'prototype', 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
  });
  mini.setBounds({ x: 120, y: 140, width: 30, height: 30 });
  await mini.loadFile(path.join(root, 'prototype', 'scope-mini.html'), { search: '?id=histogram' });
  const miniAnchor = await mini.webContents.executeJavaScript(`(() => {
    const r = document.getElementById('restore').getBoundingClientRect(), icon = document.getElementById('scope-icon').getBoundingClientRect();
    return { x: Math.round(window.screenX + r.left), y: Math.round(window.screenY + r.top), iconX: Math.round(window.screenX + icon.left), iconY: Math.round(window.screenY + icon.top), screenX: window.screenX, screenY: window.screenY, left: r.left, top: r.top, dpr: devicePixelRatio };
  })()`);
  assert.ok(Number.isFinite(miniAnchor.left) && Number.isFinite(miniAnchor.top), 'mini restore control exposes a measurable local anchor');
  const miniUi = await mini.webContents.executeJavaScript(`(() => {
    const button = document.getElementById('restore');
    button.setPointerCapture = () => {};
    return {
      width: document.documentElement.getBoundingClientRect().width,
      height: document.documentElement.getBoundingClientRect().height,
      buttonWidth: button.getBoundingClientRect().width,
      buttonHeight: button.getBoundingClientRect().height,
      iconWidth: document.getElementById('scope-icon').getBoundingClientRect().width,
      iconHeight: document.getElementById('scope-icon').getBoundingClientRect().height,
      nativeDragRegion: getComputedStyle(button).webkitAppRegion,
      typeIcon: Boolean(document.getElementById('scope-icon').innerHTML),
      accessibleName: button.getAttribute('aria-label'),
      lang: document.documentElement.lang,
      landmarkName: document.getElementById('mini-bar').getAttribute('aria-label'),
    };
  })()`);
  assert.equal(miniUi.width, 30);
  assert.equal(miniUi.height, 30);
  assert.equal(miniUi.buttonWidth, 28);
  assert.equal(miniUi.buttonHeight, 28);
  assert.equal(miniUi.iconWidth, 16);
  assert.equal(miniUi.iconHeight, 16);
  assert.notEqual(miniUi.nativeDragRegion, 'drag', 'mini movement is DOM/IPC driven, not native drag');
  assert.ok(miniUi.typeIcon);
  assert.match(miniUi.accessibleName, /Double-click to restore/);
  assert.equal(miniUi.lang, 'en-US', 'mini page declares the visible English language');
  assert.equal(miniUi.landmarkName, 'Histogram', 'mini landmark uses the localized Scope type label');

  const miniSource = fs.readFileSync(path.join(root, 'prototype', 'scope-mini.js'), 'utf8');
  const localeKeys = ['chart.histogram', 'chart.vector', 'chart.waveform', 'action.restoreScope', 'scope.miniGesture', 'status.autoPausedNoViews', 'scope.commandFailed'];
  for (const locale of ['en-US', 'zh-CN']) {
    const translations = createI18n(locale);
    const messages = Object.fromEntries(localeKeys.map(key => [key, translations.t(key)]));
    for (const [id, labelKey] of Object.entries({ histogram: 'chart.histogram', vectorscope: 'chart.vector', waveform: 'chart.waveform' })) {
      const probeWindow = createHiddenWindow({
        width: 30, height: 30, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true, backgroundColor: '#00000000',
        webPreferences: { preload: path.join(root, 'prototype', 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
      });
      await probeWindow.loadFile(path.join(root, 'prototype', 'scope-mini.html'), { search: `?id=${id}` });
      const probe = await probeWindow.webContents.executeJavaScript(`(() => {
        window.ScopesI18n = { locale: ${JSON.stringify(locale)}, t: key => (${JSON.stringify(messages)})[key] || key };
        ${miniSource}
        const result = { lang: document.documentElement.lang, landmark: document.getElementById('mini-bar').getAttribute('aria-label') };
        document.getElementById('restore').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        return result;
      })()`);
      await delay(20);
      assert.equal(probe.lang, locale, `${locale} ${id} mini page language`);
      assert.equal(probe.landmark, translations.t(labelKey), `${locale} ${id} localized landmark name`);
      assert.equal(commands.at(-1).action, 'scope-mini-menu', `${locale} ${id} context menu command`);
      assert.deepEqual(commands.at(-1).value, { id, locale }, `${locale} ${id} menu locale payload`);
    }
  }

  const commandCount = () => commands.length;
  await mini.webContents.executeJavaScript(`document.getElementById('restore').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}))`);
  await delay(20);
  assert.equal(commands.at(-1).action, 'scope-restore', 'mini double-click restores');
  const beforeDragDblClick = commandCount();
  await mini.webContents.executeJavaScript(`(() => {
    const button = document.getElementById('restore');
    const event = (type, init) => button.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:7,button:0,...init}));
    event('pointerdown',{screenX:10,screenY:10});
    event('pointermove',{screenX:30,screenY:25});
    event('pointerup',{screenX:30,screenY:25});
    button.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
    button.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
  })()`);
  await delay(40);
  assert.ok(commands.slice(beforeDragDblClick).some(item => item.action === 'scope-mini-move'), 'mini drag sends a position command');
  assert.equal(commands.slice(beforeDragDblClick).filter(item => item.action === 'scope-restore').length, 0, 'drag-generated click/double-click does not restore');
  await mini.webContents.executeJavaScript(`document.getElementById('restore').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`);
  await delay(20);
  assert.equal(commands.at(-1).action, 'scope-mini-menu', 'mini right-click opens the native menu via IPC');
  assert.equal(commands.at(-1).value.locale, 'en-US', 'right-click menu receives the visible mini locale');
  const rightClickMenuPayload = commands.at(-1).value;
  await mini.webContents.executeJavaScript(`document.getElementById('restore').dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}))`);
  await delay(20);
  assert.equal(commands.at(-1).action, 'scope-mini-menu', 'Shift+F10 opens the native menu');
  assert.deepEqual(commands.at(-1).value, rightClickMenuPayload, 'right-click and Shift+F10 use identical menu locale payloads');
  await mini.webContents.executeJavaScript(`document.getElementById('restore').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));document.getElementById('restore').click()`);
  await delay(20);
  assert.equal(commands.at(-1).action, 'scope-restore', 'keyboard activation restores the mini Scope');
  assert.equal(commands.at(-1).value.focus,true,'keyboard restoration must request focus handoff');

  assert.match(sourceMain, /movable:false,show:false,focusable:true,skipTaskbar:true/);
  assert.match(sourceMain, /const SCOPE_MINI_WINDOW_SIZE=30/);
  assert.match(sourceMain, /await moveScopeClient\(mini,origin,valid\)/, 'production mini moves preserve the native window size');
  for (const window of windows) if (!window.isDestroyed()) window.destroy();
  clearTimeout(watchdog);
  app.quit();
  console.log(JSON.stringify({ status: 'ok', titleAnchor, miniAnchor, showFalseOnly: true, titleDblClickAndKeyboard: true, hiddenScopeZeroDraw: true, lateFrameAck: true, restoreCachedB: true, miniDomGestures: true, mini28pxNoNativeDrag: true, fixedNativeSize: 'covered by lifecycle harness', menuViaIpc: true, screenshots: false, desktopInput: false }));
}

main().catch(error => {
  console.error(error);
  for (const window of windows) if (!window.isDestroyed()) window.destroy();
  clearTimeout(watchdog);
  app.exit(1);
});
