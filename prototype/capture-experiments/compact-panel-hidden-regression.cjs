'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..', '..');
const layoutState = require('../layout-state.cjs');
const mainSource = fs.readFileSync(path.join(root, 'prototype', 'main.cjs'), 'utf8');
function functionSource(name, nextName) {
  const start = mainSource.indexOf(`function ${name}(`), end = mainSource.indexOf(`function ${nextName}(`, start);
  assert.ok(start >= 0 && end > start, `main function ${name} exists`);
  return mainSource.slice(start, end);
}
function verifyPanelBoundsTracking() {
  const boundsSource = `${functionSource('trackWindowLayout', 'syncPanelCompactControls')}${functionSource('syncPanelCompactControls', 'captureLayoutState')}`;
  let bounds = { x: 90, y: 70, width: 640, height: 500 };
  const panel = { isDestroyed: () => false, isMinimized: () => false, getBounds: () => ({ ...bounds }), isVisible: () => true, setMinimumSize() {}, setBounds(value) { bounds = { ...value }; } };
  const state = { windows: { panel: { bounds: { ...bounds }, expandedBounds: { ...bounds }, visible: true, alwaysOnTop: true, minimized: false, detached: false } } };
  const context = { panel, layoutState: state, panelCompactControls: false, panelExpandedBounds: null,
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    recoverWindowBounds: layoutState.recoverWindowBounds, DEFAULT_WINDOW_SIZES: layoutState.DEFAULT_WINDOW_SIZES, persistLayoutState() {} };
  vm.runInNewContext(`${boundsSource};globalThis.api={trackWindowLayout,syncPanelCompactControls}`, context);
  context.api.syncPanelCompactControls(true);
  bounds.x = 230; bounds.y = 150; context.api.trackWindowLayout('panel', panel);
  context.api.syncPanelCompactControls(false);
  assert.deepEqual({ ...bounds }, { x: 230, y: 150, width: 640, height: 500 }, 'dragging compact panel preserves position and expanded size');
  const emptyContext = { ...context, layoutState: { windows: {} }, panelExpandedBounds: null, panelCompactControls: false };
  vm.runInNewContext(`${boundsSource};syncPanelCompactControls(true)`, emptyContext);
  assert.ok(emptyContext.layoutState.windows.panel, 'compact sync initializes missing panel layout state');
  const restarted = layoutState.deserializeLayout(JSON.stringify({ ...layoutState.createLayout(), windows: { panel: { ...state.windows.panel, bounds: { x: 230, y: 150, width: 640, height: 184 }, expandedBounds: { x: 230, y: 150, width: 640, height: 500 } } } }));
  assert.deepEqual(restarted.windows.panel.expandedBounds, { x: 230, y: 150, width: 640, height: 500 }, 'restart reads persisted expanded bounds');
  assert.match(mainSource, /layoutState\.windows\.panel\?\.expandedBounds\|\|layoutState\.windows\.panel\?\.bounds/);
}
function verifyMinimizedCompactRestoreLifecycle() {
  const lifecycleSource = `${functionSource('trackWindowLayout', 'syncPanelCompactControls')}${functionSource('syncPanelCompactControls', 'captureLayoutState')}`;
  let bounds = { x: 90, y: 70, width: 640, height: 500 };
  const listeners = new Map();
  const panel = {
    minimized: false,
    isDestroyed: () => false,
    isMinimized() { return this.minimized; },
    isVisible: () => true,
    getBounds: () => ({ ...bounds }),
    setMinimumSize() {},
    setBounds(value) { if (!this.minimized) bounds = { ...value }; },
    on(name, callback) { listeners.set(name, callback); },
    restore() { this.minimized = false; listeners.get('restore')?.(); },
  };
  const state = { windows: {
    panel: { bounds: { ...bounds }, expandedBounds: { ...bounds }, visible: true, alwaysOnTop: true, minimized: false, detached: false },
    histogram: { bounds: null, visible: true, alwaysOnTop: true, minimized: false, detached: true },
    vectorscope: { bounds: null, visible: true, alwaysOnTop: true, minimized: false, detached: true },
    waveform: { bounds: null, visible: true, alwaysOnTop: true, minimized: false, detached: true },
  } };
  const context = {
    panel, layoutState: state, DEFAULT_WINDOW_SIZES: layoutState.DEFAULT_WINDOW_SIZES, panelCompactControls: false, panelExpandedBounds: null,
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    recoverWindowBounds: layoutState.recoverWindowBounds,
    persistLayoutState() { context.api?.trackWindowLayout('panel', panel); },
    change() { context.api.syncPanelCompactControls(Object.values(state.windows).filter(item => item.detached === true).length === 3); },
  };
  vm.runInNewContext(`${lifecycleSource};globalThis.api={trackWindowLayout,syncPanelCompactControls,handlePanelRestore}`, context);
  context.api.handlePanelRestore && panel.on('restore', context.api.handlePanelRestore);
  context.api.syncPanelCompactControls(true);
  assert.equal(bounds.height, 184, 'the panel enters compact height before minimizing');
  panel.minimized = true;
  state.windows.histogram.detached = false;
  context.api.syncPanelCompactControls(false);
  panel.restore();
  assert.equal(bounds.height, 500, 'the production restore handler applies the latest expanded target');
  assert.equal(state.windows.panel.expandedBounds.height, 500, 'restore persistence keeps expanded bounds instead of the stale compact bounds');

  state.windows.histogram.detached = true;
  context.api.syncPanelCompactControls(true);
  panel.minimized = true;
  state.windows.waveform.detached = false;
  context.api.syncPanelCompactControls(false);
  panel.restore();
  assert.equal(bounds.height, 500, 'the production restore handler remains stable in the reverse transition');
}
verifyPanelBoundsTracking();
verifyMinimizedCompactRestoreLifecycle();
if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.electron_config_cache = path.join(root, '.cache', 'electron');
  for (const locale of ['zh-CN', 'en-US']) {
    const result = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', `--lang=${locale}`, __filename, `--locale=${locale}`], { cwd: root, env, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
  }
  process.exit(0);
}

const { app, BrowserWindow, ipcMain } = require('electron');
const locale = process.argv.find(arg => arg.startsWith('--locale='))?.slice(9) || 'zh-CN';
app.disableHardwareAcceleration();
app.setPath('userData', path.join(root, '.cache', 'compact-panel-hidden', `${locale}-${process.pid}`));
const timeout = setTimeout(() => { console.error('Hidden compact panel regression timed out'); app.exit(1); }, 30000);
const commands = [];
function analysis() {
  const hist = Object.fromEntries(['R', 'G', 'B', 'LUMA', 'RGB'].map(key => [key, new Array(256).fill(0)]));
  hist.R[30] = hist.G[60] = hist.B[90] = hist.LUMA[54] = 1; hist.RGB[30] = hist.RGB[60] = hist.RGB[90] = 1;
  return { width: 1, height: 1, sw: 1, sh: 1, count: 1, invalid: 0, hist, sample: [30, 60, 90, 255] };
}
function group() {
  return { schemaVersion: 1, references: ['alpha', 'beta'].map((id, index) => ({ id, name: id, width: 1, height: 1, importedAt: new Date(index).toISOString(), analysisCount: 1, analysis: analysis() })), selectedId: 'alpha', originalPixelsPersisted: false };
}
function check(condition, message, details) { assert.ok(condition, `${message}: ${JSON.stringify(details)}`); }

async function run() {
  await app.whenReady();
  ipcMain.handle('command', (_event, action, value) => { commands.push({ action, value }); return action === 'get-shortcuts' ? { schemaVersion: 1, bindings: {} } : { ok: true, canceled: true }; });
  const win = new BrowserWindow({ width: 640, height: 184, useContentSize: true, frame: false, show: false, webPreferences: { preload: path.join(root, 'prototype', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, partition: `compact-panel-${locale}-${process.pid}` } });
  win.setContentSize(640, 184);
  await win.loadFile(path.join(root, 'prototype', 'index.html'));
  const state = detachedScopes => ({ source: 'bars', running: true, rate: 2, sampleWidth: 320, border: true, alwaysOnTop: true, rect: null, monitors: [], generation: 1, comparisonMode: 'A', layoutMode: 'combined', detachedScopes, dock: { order: ['histogram', 'vectorscope', 'waveform'] }, productLifecycle: 'running', message: '', captureBackend: 'dxgi' });
  win.webContents.send('state', state([]));
  win.webContents.send('reference-group', group());
  await win.webContents.executeJavaScript(`(()=>{document.getElementById('tab-measure').click();document.getElementById('sidebar-collapse').click();return{page:localStorage.getItem('screen-scopes.sidebar-page.v1'),focus:localStorage.getItem('screen-scopes.sidebar-focus.v1')};})()`);
  win.webContents.send('state', state(['histogram', 'vectorscope', 'waveform']));
  const result = await win.webContents.executeJavaScript(`(async()=>{
    const visible=n=>{if(!n||n.hidden)return false;const s=getComputedStyle(n),r=n.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
    const hit=n=>{const r=n.getBoundingClientRect(),p=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return p===n||n.contains(p);};
    const click=n=>{if(!visible(n)||!hit(n)){const r=n.getBoundingClientRect(),s=getComputedStyle(n),target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);throw Error('not visible/hittable: '+(n.id||n.textContent)+' display='+s.display+' rect='+JSON.stringify({x:r.x,y:r.y,width:r.width,height:r.height})+' parent='+n.parentElement?.id+' hidden='+n.hidden+' target='+(target?.id||target?.className||target?.tagName));}n.click();};
    await new Promise(requestAnimationFrame);
    const ids=['compact-reference-select','compact-reference-remove','image-button-reference','replace-reference','save-reference-group','load-reference-group'];
    const controls=ids.map(id=>{const n=document.getElementById(id);return{id,visible:visible(n),hit:visible(n)&&hit(n),rect:n?(()=>{const r=n.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};})():null};});
    const labels=[...document.querySelectorAll('#compact-reference-select option')].map(o=>o.value);
    const actions=document.querySelector('.reference-actions');
    const referenceGroup=document.getElementById('compact-reference-controls'),referenceSelect=document.getElementById('compact-reference-select'),referenceLabel=referenceSelect.closest('label'),savedDescription=document.getElementById(referenceSelect.getAttribute('aria-describedby'));
    const semantics={role:referenceGroup.getAttribute('role'),groupName:referenceGroup.getAttribute('aria-label'),chooseName:referenceSelect.getAttribute('aria-label'),visibleLabel:referenceLabel?.querySelector('span')?.textContent,labelVisible:visible(referenceLabel?.querySelector('span')),description:savedDescription?.textContent,saveHint:document.getElementById('save-reference-group').title,loadHint:document.getElementById('load-reference-group').title};
    const stablePrefBefore={page:localStorage.getItem('screen-scopes.sidebar-page.v1'),focus:localStorage.getItem('screen-scopes.sidebar-focus.v1')};
    if(visible(document.getElementById('notification')))click(document.getElementById('notification-close'));
    const measureSelected=document.getElementById('tab-measure').getAttribute('aria-selected')==='true';
    const controlsDuringMeasure=visible(document.getElementById('compact-reference-controls'))&&visible(document.getElementById('compact-reference-select'));
    const focus=document.getElementById('sidebar').hidden;
    const controlsDuringFocus=visible(document.getElementById('compact-reference-controls'))&&visible(document.getElementById('compact-reference-select'));
    document.getElementById('compact-reference-select').value='beta';
    document.getElementById('compact-reference-select').dispatchEvent(new Event('change',{bubbles:true}));
    const selectedAfterChange=document.getElementById('compact-reference-select').value;
    if(visible(document.getElementById('notification')))click(document.getElementById('notification-close'));
    let importClicks=0,replaceClicks=0;
    document.getElementById('image-file').addEventListener('click',()=>importClicks++,{once:true});
    click(document.getElementById('image-button-reference'));
    document.getElementById('reference-replace-file').addEventListener('click',()=>replaceClicks++,{once:true});
    click(document.getElementById('replace-reference'));
    click(document.getElementById('save-reference-group'));
    click(document.getElementById('load-reference-group'));
    click(document.getElementById('compact-reference-remove'));
    const remaining=[...document.querySelectorAll('#compact-reference-select option')].map(o=>o.value);
    const onboarding=document.getElementById('ux-onboarding'),onboardingRect=onboarding?.getBoundingClientRect();
    const state={width:innerWidth,height:innerHeight,htmlLocale:document.documentElement.lang,compact:document.body.dataset.compactControls,sidebarPage:localStorage.getItem('screen-scopes.sidebar-page.v1'),stablePrefBefore,controls,actionsParent:actions.parentElement.id,measureSelected,controlsDuringMeasure,focus,controlsDuringFocus,selectedAfterChange,importClicks,replaceClicks,remaining,onboarding:{exists:Boolean(onboarding),display:onboarding?getComputedStyle(onboarding).display:null,overlapsControls:Boolean(onboardingRect&&onboardingRect.height>0&&controls.some(control=>control.rect&&onboardingRect.bottom>control.rect.y&&onboardingRect.top<control.rect.bottom))}};
    const prefsAfterActions={page:localStorage.getItem('screen-scopes.sidebar-page.v1'),focus:localStorage.getItem('screen-scopes.sidebar-focus.v1')};
    state.prefsAfterActions=prefsAfterActions;
    state.semantics=semantics;
    return state;
  })()`);
  check(result.width === 640 && Math.abs(result.height - 184) <= 2 && result.htmlLocale === locale, 'viewport and locale', result);
  check(result.compact === 'true', 'combined all-detached compact state', result);
  const expectedSemantics=locale==='zh-CN'?{group:'参考',choose:'选择参考图',description:'组文件只含缩略图与分析记录，不含原图。'}:{group:'Reference',choose:'Choose reference image',description:'Group files contain thumbnails and analysis records, not original images.'};
  check(result.semantics.role==='group'&&result.semantics.groupName===expectedSemantics.group&&result.semantics.visibleLabel===expectedSemantics.group&&result.semantics.labelVisible&&result.semantics.chooseName===expectedSemantics.choose,'reference group has a visible localized label and choice name',result.semantics);
  check(result.semantics.description===expectedSemantics.description&&result.semantics.saveHint===expectedSemantics.description&&result.semantics.loadHint===expectedSemantics.description,'saved reference contents are described before group operations',result.semantics);
  check(result.controls.every(item => item.visible && item.hit && item.rect.x >= 0 && item.rect.right <= 640 && item.rect.y >= 0 && item.rect.bottom <= 184), 'real controls visible and hittable', result.controls);
  check(result.onboarding.exists && result.onboarding.display === 'none' && !result.onboarding.overlapsControls, 'first-run onboarding does not consume compact height or cover controls', result.onboarding);
  check(result.actionsParent === 'compact-reference-actions', 'original reference actions moved into compact bar', result.actionsParent);
  check(result.measureSelected && result.controlsDuringMeasure && result.controlsDuringFocus && result.focus, 'saved measure and focus preferences do not remove controls', result);
  check(JSON.stringify(result.stablePrefBefore) === JSON.stringify(result.prefsAfterActions), 'compact reference operations preserve saved measure and focus preferences', result);
  check(result.selectedAfterChange === 'beta' && result.remaining.length === 2 && result.remaining.includes('alpha') && !result.remaining.includes('beta'), 'reference selection and removal update store-backed UI', result);
  check(result.importClicks === 1 && result.replaceClicks === 1, 'import and replace reach original file-input handlers', result);
  check(commands.some(item => item.action === 'sync-reference-selection' && item.value === 'beta'), 'selection sync command uses existing handler', commands);
  check(commands.some(item => item.action === 'sync-reference-group'), 'removal syncs the existing reference group command', commands);
  check(commands.some(item => item.action === 'save-reference-group') && commands.some(item => item.action === 'load-reference-group'), 'save/load use existing commands', commands);
  win.webContents.send('state', state([]));
  const expandedState = await win.webContents.executeJavaScript(`(()=>({compact:document.body.dataset.compactControls,controlsHidden:document.getElementById('compact-reference-controls').hidden,actionsParent:document.querySelector('.reference-actions').parentElement.id,prefs:{page:localStorage.getItem('screen-scopes.sidebar-page.v1'),focus:localStorage.getItem('screen-scopes.sidebar-focus.v1')}}))()`);
  check(expandedState.compact === 'false' && expandedState.controlsHidden && expandedState.actionsParent === 'reference-pane', 'leaving compact restores the normal reference surface', expandedState);
  check(JSON.stringify(expandedState.prefs) === JSON.stringify(result.stablePrefBefore), 'leaving compact preserves saved measure and focus preferences', expandedState);
  await new Promise(resolve => { win.once('closed', resolve); win.close(); });

  const scopeResults = [];
  for (const view of ['histogram', 'vectorscope', 'waveform']) {
    const scope = new BrowserWindow({ width: 640, height: 500, show: false, webPreferences: { preload: path.join(root, 'prototype', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, partition: `compact-scope-${locale}-${view}-${process.pid}` } });
    await scope.loadFile(path.join(root, 'prototype', 'index.html'), { query: { view } });
    scope.webContents.send('state', { source: 'bars', running: true, rate: 2, sampleWidth: 320, border: true, alwaysOnTop: true, rect: null, monitors: [], generation: 1, comparisonMode: 'A', layoutMode: 'split', detachedScopes: ['histogram', 'vectorscope', 'waveform'], dock: { order: ['histogram', 'vectorscope', 'waveform'] }, productLifecycle: 'running', message: '', captureBackend: 'dxgi', scopeWindow: { id: view, detached: true } });
    scopeResults.push(await scope.webContents.executeJavaScript(`(()=>{const own=document.getElementById(${JSON.stringify({histogram:'hist',vectorscope:'vector',waveform:'wave'}[view])});const r=own.getBoundingClientRect(),s=getComputedStyle(own);return{view:document.body.dataset.view,compact:document.body.dataset.compactControls,sidebar:getComputedStyle(document.getElementById('sidebar')).display,ownVisible:s.display!=='none'&&r.width>0&&r.height>0};})()`));
    check(scopeResults.at(-1).compact === 'false' && scopeResults.at(-1).sidebar === 'none' && scopeResults.at(-1).ownVisible, `${view} remains an independent visible scope`, scopeResults.at(-1));
    await new Promise(resolve => { scope.once('closed', resolve); scope.close(); });
  }
  console.log(JSON.stringify({ status: 'ok', locale, windowShown: false, viewport: `${result.width}x${result.height}`, actionableReferenceControls: result.controls.length, storeSelectionRemoval: true, originalFileAndGroupHandlers: true, independentScopes: scopeResults }));
  clearTimeout(timeout); app.exit(0);
}
run().catch(error => { console.error(error.stack); clearTimeout(timeout); app.exit(1); });
