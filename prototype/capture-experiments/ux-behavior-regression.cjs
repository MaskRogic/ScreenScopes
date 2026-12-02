'use strict';

// Synthetic renderer integration: hidden windows, real preload/worker/DOM,
// deterministic image fixtures, no desktop capture or native interaction.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..', '..');
if (!process.versions.electron) {
  const env = { ...process.env, electron_config_cache: path.join(root, '.cache', 'electron') };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const locale of ['zh-CN', 'en-US']) {
    const child = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', __filename, locale], { cwd: root, env, stdio: 'inherit', windowsHide: true });
    if (child.error) throw child.error;
    if (child.status !== 0) process.exit(child.status ?? 1);
  }
  process.exit(0);
}
const { app, BrowserWindow, ipcMain } = require('electron');
const { analyze } = require('../analyze.js');
require('../reference-comparison.js');
const { createStore } = require('../reference-session.js');
const locale = process.argv.find(arg => ['zh-CN','en-US'].includes(arg)) || 'zh-CN';
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('lang', locale);
app.setPath('userData', path.join(root, '.cache', 'ux-behavior', String(process.pid)));
app.on('window-all-closed', () => {});
const timeout = setTimeout(() => { console.error('UX behavior regression timed out'); app.exit(1); }, 45000);
const windows = [], commands = [], failures = [];
let failAction = null, cancelAction = null, recoveryMode='restore';
const tick = win => win.webContents.executeJavaScript('new Promise(resolve => setTimeout(() => resolve(true), 40))');
const js = (win, code) => win.webContents.executeJavaScript(code);
function check(name, actual, expected) {
  try { assert.deepEqual(actual, expected); } catch (error) { failures.push({ name, actual, expected }); }
}
function fixture(r, g, b) {
  const width = 64, height = 36, bytes = new Uint8Array(width * height * 4);
  for (let i = 0; i < bytes.length; i += 4) bytes.set([b, g, r, 255], i);
  return analyze({ width, height, bytes, segments: [{ x: 0, y: 0, width, height }], sampleWidth: 320 });
}
function group(analysis) {
  const store = createStore();
  store.add({ id: 'blue', name: 'blue.png', width: 64, height: 36, importedAt: '2026-01-01T00:00:00.000Z', analysisCount: 1, analysis });
  return store.exportGroup();
}
const base = { source: 'screen', running: true, rate: 2, sampleWidth: 320, rect: { x: 0, y: 0, width: 64, height: 36 }, generation: 1, comparisonMode: 'A', productLifecycle: 'running', dock: { order: ['histogram', 'vectorscope', 'waveform'] }, detachedScopes: [], version: 'test' };
async function open(view = 'combined', width = 640, height = 500) {
  const win = new BrowserWindow({ width, height, useContentSize: true, frame: false, show: false, webPreferences: { preload: path.join(root, 'prototype', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: `ux-${process.pid}` } });
  windows.push(win);
  await win.loadFile(path.join(root, 'prototype', 'index.html'), { query: { view } });
  win.webContents.send('state', base);
  await tick(win);
  return win;
}
async function openReference(width = 360, height = 500) {
  const win = new BrowserWindow({ width, height, useContentSize:true, frame:false, show:false, webPreferences:{preload:path.join(root,'prototype','preload.cjs'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:`ux-${process.pid}`} });
  windows.push(win);
  await win.loadFile(path.join(root,'prototype','index.html'),{query:{utility:'reference'}});
  win.webContents.send('state',{...base,referencePanelOpen:true});
  await tick(win);
  return win;
}
async function waitFor(win, expression) {
  for (let i = 0; i < 100; i++) {
    if (await js(win, expression)) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${expression}`);
}
async function drop(win, selector, names) {
  const files = names.map(name => ({ name, bytes: Array.from(fs.readFileSync(path.join(root, 'Assets', 'ReferenceFixtures', name))) }));
  await js(win, `(() => { const dt = new DataTransfer(); for (const f of ${JSON.stringify(files)}) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, {type:'image/png'})); document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:dt })); })()`);
  await waitFor(win, 'pendingReferences.size===0');
}
async function main() {
  await app.whenReady();
  ipcMain.on('frame-done', () => {});
  ipcMain.handle('command', (_event, action, value) => {
    commands.push({ action, value });
    if (action === failAction) throw new Error('Synthetic failure detail');
    if (action === cancelAction) return { canceled: true };
    if (action === 'get-shortcuts') return { schemaVersion: 1, bindings: {} };
    if (action === 'reference-recovery-status') return {mode:recoveryMode};
    if (action === 'defer-reference-recovery') recoveryMode='deferred';
    if (action === 'reference-recovery-restored') recoveryMode='restore';
    if (action === 'sync-reference-group') for(const win of windows)win.webContents.send('reference-group',value);
    if (action === 'sync-reference-selection') for(const win of windows)win.webContents.send('reference-selection',{selectedId:value});
    return { canceled: false, filePath: 'test-result.json' };
  });
  const red = fixture(255, 0, 0), blue = fixture(0, 0, 255), refs = group(blue);
  for (const [view, width, height, canvasId] of [['histogram',560,360,'hist'],['vectorscope',390,470,'vector'],['waveform',560,360,'wave']]) {
    const win = await open(view, width, height);
    const shell = await js(win, `(() => { const side=document.getElementById('sidebar'), c=document.getElementById('${canvasId}'), r=c.getBoundingClientRect(); return {sidebarHidden:getComputedStyle(side).display==='none', noOverflow:document.documentElement.scrollHeight<=innerHeight+1, canvasVisible:r.top>=0&&r.bottom<=innerHeight+1, statusVisible:Boolean(document.getElementById('scope-status')?.getBoundingClientRect().height), cards:document.querySelectorAll('.reference-card').length}; })()`);
    check(`${view}: shell`, shell, { sidebarHidden:true, noOverflow:true, canvasVisible:true, statusVisible:true, cards:0 });
    win.webContents.send('frame', { ...red, frameId:1, generation:1, actualRate:2 }); await tick(win);
    const a = await js(win, `document.getElementById('${canvasId}').toDataURL()`);
    win.webContents.send('reference-group', refs); await tick(win);
    win.webContents.send('state', { ...base, running:false, comparisonMode:'B', generation:2, productLifecycle:'paused' }); await tick(win);
    if (view === 'histogram') {
      const layout = await js(win, `(() => {
        const canvas=document.getElementById('hist'),cr=canvas.getBoundingClientRect(),tile=canvas.closest('.scope-tile'),tr=tile.getBoundingClientRect(),head=tile.querySelector('.section-head').getBoundingClientRect(),statistics=document.getElementById('statistics').getBoundingClientRect(),status=document.getElementById('scope-status-bar').getBoundingClientRect();
        return {canvasBelowTitle:cr.top>=head.bottom-1,canvasBeforeStatistics:cr.bottom<=statistics.top+1,statisticsInsideTile:statistics.bottom<=tr.bottom+1,statusInsideViewport:status.top>=-1&&status.bottom<=innerHeight+1};
      })()`);
      check(`${view}: B layout reserves space for status, title, and statistics`, layout, {canvasBelowTitle:true,canvasBeforeStatistics:true,statisticsInsideTile:true,statusInsideViewport:true});
    }
    const b = await js(win, `document.getElementById('${canvasId}').toDataURL()`);
    check(`${view}: no-frame A to B repaint`, b !== a, true);
    check(`${view}: reference status`, await js(win, `document.getElementById('scope-status')?.textContent.includes('blue.png')||false`), true);
    check(`${view}: no reference cards after sync`, await js(win, `document.querySelectorAll('.reference-card').length`), 0);
    win.webContents.send('state', { ...base, running:false, generation:3, productLifecycle:'paused' }); await tick(win);
    check(`${view}: cached B to A repaint`, await js(win, `document.getElementById('${canvasId}').toDataURL()===${JSON.stringify(a)}`), true);
    win.webContents.send('state', { ...base, running:false, comparisonMode:'B', generation:4, productLifecycle:'paused' }); await tick(win);
    win.webContents.send('state', { ...base, source:'bars', rect:null, comparisonMode:'B', running:false, generation:5 }); await tick(win);
    check(`${view}: B survives A source invalidation`, await js(win, `document.getElementById('${canvasId}').toDataURL()===${JSON.stringify(b)}`), true);
    win.webContents.send('reference-group', { schemaVersion:1, references:[], selectedId:null, originalPixelsPersisted:false }); await tick(win);
    check(`${view}: missing B clears old data`, await js(win, `document.getElementById('${canvasId}').toDataURL()!==${JSON.stringify(b)}`), true);
    check(`${view}: missing B clears the entire backing canvas`, await js(win, `(() => {const c=document.getElementById('${canvasId}');return c.getContext('2d').getImageData(0,0,c.width,c.height).data.every(value=>value===0);})()`), true);
    win.webContents.send('reference-group', refs); await tick(win);
    check(`${view}: late B repaints`, await js(win, `document.getElementById('${canvasId}').toDataURL()===${JSON.stringify(b)}`), true);
    if(view==='vectorscope'){
      const sizes=[];
      for(let i=0;i<12;i++){
        const mode=i%2?'A':'B';
        win.webContents.send('state',{...base,running:false,comparisonMode:mode,generation:6+i,productLifecycle:'paused'});
        await tick(win);
        sizes.push(await js(win, `(() => {const c=document.getElementById('vector'),h=c.closest('.scope-tile').querySelector('.section-head');return [c.getBoundingClientRect().width,c.getBoundingClientRect().height,h.getBoundingClientRect().height];})()`));
      }
      check(`${view}: repeated A/B redraw layout remains stable`,sizes.every(size=>size.every((value,index)=>Math.abs(value-sizes[0][index])<0.1)),true);
    }
    await js(win, `document.getElementById('scope-open-panel')?.click()`); await tick(win);
  }
  check('each scope can open main panel', commands.filter(c => c.action === 'show-panel').length, 3);
  const panel = await open();
  await js(panel, `window.drawnText=[];const original=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(text,x,y,...rest){const r=this.canvas.getBoundingClientRect(),transform=this.getTransform();if(['hist','vector','wave'].includes(this.canvas.id))window.drawnText.push({id:this.canvas.id,font:parseFloat(this.font),cssY:parseFloat(this.font)*transform.d*r.height/this.canvas.height});return original.call(this,text,x,y,...rest);};true;`);
  panel.webContents.send('frame', { ...red, frameId:1, generation:1 }); await tick(panel);
  const layoutCheck=`(() => {const inBounds=n=>{const r=n.getBoundingClientRect(),p=n.closest('.scope-tile').getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=p.left-1&&r.right<=p.right+1&&r.top>=p.top-1&&r.bottom<=p.bottom+1;};const vector=document.getElementById('vector').getBoundingClientRect(),wave=document.getElementById('wave').getBoundingClientRect();return {chartsFit:[...document.querySelectorAll('.scope-tile canvas')].every(inBounds),vectorBody:vector.width>=120&&vector.height>=120,waveBody:wave.width>=120&&wave.height>=60,minLabel:window.drawnText.length>0&&window.drawnText.every(label=>label.cssY>=10.9),sidebarHidden:document.getElementById('sidebar').hidden,workspaceFullWidth:document.getElementById('workspace').getBoundingClientRect().width>=innerWidth-2};})()`;
  check('640 main layout readable with hidden internal sidebar',await js(panel,layoutCheck),{chartsFit:true,vectorBody:true,waveBody:true,minLabel:true,sidebarHidden:true,workspaceFullWidth:true});
  panel.setContentSize(912,847);await new Promise(resolve=>setTimeout(resolve,120));
  check('912 main layout readable with hidden internal sidebar',await js(panel,layoutCheck),{chartsFit:true,vectorBody:true,waveBody:true,minLabel:true,sidebarHidden:true,workspaceFullWidth:true});
  panel.setContentSize(640,500);await tick(panel);
  check('measurement uses real sample size', await js(panel, `document.getElementById('metrics').textContent.includes('320 × 180')`), true);
  commands.length=0;
  await js(panel,`document.getElementById('source-screen').click()`);await tick(panel);
  check('main source selector dispatches source command',commands.some(command=>command.action==='source'),true);
  check('main scope chart remains available',await js(panel,`Boolean(document.querySelector('.scope-tile[data-scope="histogram"]')&&document.querySelector('.scope-tile[data-scope="vectorscope"]')&&document.querySelector('.scope-tile[data-scope="waveform"]'))`),true);
  const referencePanel=await openReference();
  await js(referencePanel, `document.getElementById('save-layout').click()`);
  await tick(referencePanel);
  check('reference utility save feedback visible', await js(referencePanel, `(() => {const n=document.getElementById('notification');return Boolean(n&&!n.hidden&&n.getBoundingClientRect().height&&n.textContent.includes('test-result.json'));})()`), true);
  cancelAction='load-layout';
  await js(referencePanel, `document.getElementById('notification-close')?.click();document.getElementById('load-layout').click()`);await tick(referencePanel);
  check('reference utility cancellation has no success feedback', await js(referencePanel, `document.getElementById('notification')?.hidden??false`), true);
  failAction='save-layout';
  await js(referencePanel, `document.getElementById('save-layout').click()`);await tick(referencePanel);
  check('reference utility error keeps useful detail in either locale', await js(referencePanel, `(() => {const n=document.getElementById('notification');return Boolean(n&&!n.hidden&&n.textContent.includes('Synthetic failure detail'));})()`), true);
  failAction=null;
  const files = ['01-flat-red.png','02-flat-blue.png'];
  await drop(referencePanel, '#reference-board', files);
  check('initial import count', await js(referencePanel, 'referenceStore.size'), 2);
  await drop(referencePanel, '.reference-card', files);
  check('batch drop adds without replacement', await js(referencePanel, 'referenceStore.size'), 4);
  check('original red survives batch drop', await js(referencePanel, `referenceStore.list()[0].name`), files[0]);
  const previous = await js(referencePanel, 'JSON.stringify(referenceStore.exportGroup())');
  await drop(referencePanel, '.reference-card', [files[1]]);
  check('single-file replacement keeps count', await js(referencePanel, 'referenceStore.size'), 4);
  check('replacement offers undo', await js(referencePanel, `Boolean(document.getElementById('notification-undo')&&!document.getElementById('notification-undo').hidden)`), true);
  await js(referencePanel, `document.getElementById('notification-undo')?.click()`);await tick(referencePanel);
  check('undo restores replaced record', await js(referencePanel, `JSON.stringify(referenceStore.exportGroup())===${JSON.stringify(previous)}`), true);
  check('reference source and scope commands remain available in main',await js(panel,`Boolean(document.getElementById('source-screen')&&document.querySelector('.scope-tile[data-scope="histogram"]'))`),true);
  await waitFor(panel,'referenceStore.size===4');
  panel.webContents.reload();await new Promise(resolve=>panel.webContents.once('did-finish-load',resolve));await tick(panel);
  check('main recovery cache restores references imported in utility panel',await js(panel,`referenceStore.size`),4);
  panel.webContents.reload();await new Promise(resolve=>panel.webContents.once('did-finish-load',resolve));await tick(panel);
  check('normal restart restores without modal', await js(panel, `({count:referenceStore.size,modal:document.getElementById('recovery-dialog').open})`), {count:4,modal:false});
  recoveryMode='recover';panel.webContents.reload();await new Promise(resolve=>panel.webContents.once('did-finish-load',resolve));await tick(panel);
  check('unclean session offers recovery', await js(panel, `document.getElementById('recovery-dialog').open`), true);
  await js(panel, `document.querySelector('#recovery-dialog button[value="cancel"]').click()`);await waitFor(panel,`!document.getElementById('recovery-dialog').open`);
  check('cancel defers recovery without deleting data', await js(panel, `({modal:document.getElementById('recovery-dialog').open,saved:!!localStorage.getItem(referenceRecoveryKey)})`), {modal:false,saved:true});
  panel.webContents.reload();await new Promise(resolve=>panel.webContents.once('did-finish-load',resolve));await tick(panel);
  check('deferred recovery does not repeat modal', await js(panel, `document.getElementById('recovery-dialog').open`), false);
  await js(panel, `document.getElementById('restore-reference-session')?.click()`);await tick(panel);
  check('deferred references remain explicitly recoverable', await js(panel, `referenceStore.size`), 4);
  recoveryMode='recover';panel.webContents.reload();await new Promise(resolve=>panel.webContents.once('did-finish-load',resolve));await tick(panel);
  await js(panel, `document.querySelector('#recovery-dialog button[value="cancel"]').click()`);await waitFor(panel,`!document.getElementById('recovery-dialog').open`);
  panel.webContents.send('reference-group',refs);await tick(panel);
  check('sync echo does not invalidate deferred recovery',await js(panel,`document.getElementById('restore-reference-session').hidden`),false);
  panel.webContents.send('reference-group',{schemaVersion:1,references:[],selectedId:null,originalPixelsPersisted:false});
  panel.webContents.send('reference-group-replaced');await tick(panel);
  check('authoritative empty group supersedes deferred recovery',await js(panel,`({count:referenceStore.size,recoveryHidden:document.getElementById('restore-reference-session').hidden,saved:!!localStorage.getItem(referenceRecoveryKey)})`),{count:0,recoveryHidden:true,saved:false});
  await js(panel,`document.getElementById('restore-reference-session').click()`);await tick(panel);
  check('stale deferred callback cannot resurrect old group',await js(panel,`referenceStore.size`),0);
  console.log(JSON.stringify({ status:failures.length?'failed':'ok', locale, syntheticOnly:true, desktopCaptured:false, failures }, null, 2));
  clearTimeout(timeout);for(const win of windows)win.destroy();app.exit(failures.length?1:0);
}
main().catch(error=>{console.error(error);app.exit(1);});
