'use strict';

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', __filename], { cwd: path.resolve(__dirname, '..', '..'), env, stdio: 'inherit', windowsHide: true, timeout: 60000 });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const prototypeDir = path.resolve(__dirname, '..');
const order = ['histogram', 'vectorscope', 'waveform'];
const sets = [[], ['histogram'], ['vectorscope'], ['waveform'], ['histogram','vectorscope'], ['histogram','waveform'], ['vectorscope','waveform'], order];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function open(width, height, utility = false) {
  const win = new BrowserWindow({ width, height, useContentSize: true, frame: false, show: false,
    webPreferences: { preload: path.join(prototypeDir, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: `dock-layout-${process.pid}-${width}-${utility}` } });
  win.setContentSize(width, height);
  await win.loadFile(path.join(prototypeDir, 'index.html'), utility ? { query: { utility: 'reference' } } : undefined);
  await sleep(160);
  return win;
}

function state(detachedScopes = [], referencePanelOpen = false) {
  return { source: 'bars', running: true, rate: 2, sampleWidth: 320, border: true, alwaysOnTop: true, rect: null, monitors: [], generation: 1,
    comparisonMode: 'A', layoutMode: 'combined', detachedScopes, dock: { order }, referencePanelOpen,
    productLifecycle: 'running', message: '', captureBackend: 'dxgi' };
}

async function geometry(win, referencePanelOpen = false, detachedScopes = []) {
  win.webContents.send('state', state(detachedScopes, referencePanelOpen));
  await sleep(80);
  return win.webContents.executeJavaScript(`(() => {
    const rect=n=>{const r=n.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
    const dock=document.getElementById('scope-dock'), sidebar=document.getElementById('sidebar'), restore=document.getElementById('sidebar-restore');
    const tiles=[...dock.querySelectorAll('.scope-tile')].map(tile=>({id:tile.dataset.scope,hidden:tile.hidden||getComputedStyle(tile).display==='none',tile:rect(tile),canvas:rect(tile.querySelector('canvas'))}));
    const controls=[...dock.querySelectorAll('.scope-tile:not([hidden]) .section-head select,.scope-tile:not([hidden]) .section-head button')].map(n=>{const r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return hit===n||n.contains(hit);});
    return {tiles,controls,sidebar:rect(sidebar),sidebarHidden:sidebar.hidden||getComputedStyle(sidebar).display==='none',restoreVisible:!restore.hidden,restoreExpanded:restore.getAttribute('aria-expanded'),workspace:rect(document.getElementById('workspace'))};
  })()`);
}

async function main() {
  app.disableHardwareAcceleration(); app.commandLine.appendSwitch('lang', process.env.UX_LOCALE || 'zh-CN'); app.on('window-all-closed', () => {});
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-dock-layout-'));
  app.setPath('userData', path.join(profile, 'user-data')); app.setPath('sessionData', path.join(profile, 'session-data'));
  await app.whenReady();
  const commands=[];let frameAcks=0;
  ipcMain.handle('command', (_event, action) => { commands.push(action); return action === 'get-shortcuts' ? { schemaVersion: 1, bindings: {} } : { ok: true }; });
  ipcMain.on('frame-done', () => { frameAcks++; });
  const failures=[];const check=(name,condition,detail)=>{console.log(`${condition?'PASS':'FAIL'} ${name}: ${JSON.stringify(detail)}`);if(!condition)failures.push(name);};
  for(const size of [[640,500],[960,720]]){
    const win=await open(...size);
    try{
      for(const detached of sets){
        const initial=await geometry(win,false,detached);
        const openState=await geometry(win,true,detached);
        const active=initial.tiles.filter(tile=>!tile.hidden),fits=active.every(({tile,canvas})=>canvas.width>0&&canvas.height>0&&canvas.left>=tile.left-1&&canvas.right<=tile.right+1&&canvas.top>=tile.top-1&&canvas.bottom<=tile.bottom+1);
        check(`${size.join('x')} ${detached.join('+')||'all'} scope canvases fit`,fits&&initial.controls.every(Boolean),{active,controls:initial.controls});
        const before=new Map(initial.tiles.map(tile=>[tile.id,tile])),same=openState.tiles.every(b=>{const a=before.get(b.id);return a&&a.hidden===b.hidden&&['left','top','right','bottom','width','height'].every(k=>Math.abs(a.tile[k]-b.tile[k])<=1&&Math.abs(a.canvas[k]-b.canvas[k])<=1);});
        check(`${size.join('x')} ${detached.join('+')||'all'} external reference state leaves Scope/canvas geometry unchanged`,same&&openState.controls.every(Boolean),{initial:initial.tiles,open:openState.tiles});
      }
      const openState=await geometry(win,true),closed=await geometry(win,false);
      check(`${size.join('x')} main sidebar stays hidden and restore aria-expanded follows state`,openState.sidebarHidden&&openState.restoreVisible&&openState.restoreExpanded==='true'&&closed.restoreExpanded==='false',openState);
    }finally{win.destroy();}
  }
  const utility=await open(320,500,true);
  try{
    const dom=await utility.webContents.executeJavaScript(`(()=>{const hit=n=>{const r=n.getBoundingClientRect(),p=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return p===n||n.contains(p);};const s=document.getElementById('sidebar'),i=document.getElementById('image-button-reference'),c=document.getElementById('sidebar-collapse'),r=s.getBoundingClientRect();return{lang:document.documentElement.lang,panel:document.body.dataset.referencePanel,sidebar:{left:r.left,top:r.top,width:r.width,height:r.height},importHit:hit(i),closeHit:hit(c),mainHidden:getComputedStyle(document.getElementById('main-toolbar')).display==='none',actions:getComputedStyle(document.querySelector('.reference-actions')).display!=='none'};})()`);
    check('320x500 utility exposes full reference sidebar controls',dom.panel==='true'&&dom.lang===(process.env.UX_LOCALE||'zh-CN')&&dom.sidebar.left===0&&dom.sidebar.top===0&&dom.sidebar.width===320&&dom.sidebar.height===500&&dom.importHit&&dom.closeHit&&dom.mainHidden&&dom.actions,dom);
    utility.webContents.send('state',state());
    const bins=Array.from({length:256},()=>0);bins[0]=1;
    utility.webContents.send('frame',{generation:1,frameId:1,width:16,height:16,sw:1,sh:1,sample:new Uint8ClampedArray([0,0,0,255]),count:1,invalid:0,analysisMs:0,hist:{LUMA:bins,R:bins,G:bins,B:bins},vector:[]});
    await sleep(60);
    check('utility reference frame does not send chart ACK',frameAcks===0,frameAcks);
    await utility.webContents.executeJavaScript(`document.getElementById('sidebar-collapse').click()`);await sleep(20);
    check('utility close button sends close-reference-panel',commands.at(-1)==='close-reference-panel',commands.slice(-3));
  }finally{utility.destroy();}
  app.exit(failures.length?1:0);
}
main().catch(error=>{console.error(error.stack||error);app.exit(1);});
