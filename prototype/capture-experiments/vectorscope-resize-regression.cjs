'use strict';

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', __filename], {
    cwd: path.resolve(__dirname, '..', '..'), env, stdio: 'inherit', windowsHide: true, timeout: 60000,
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const { analyze } = require('../analyze.js');

const prototypeDir = path.resolve(__dirname, '..');
const base = { source:'bars', running:true, rate:2, sampleWidth:320, border:true, alwaysOnTop:true, rect:null, monitors:[], generation:1,
  comparisonMode:'A', layoutMode:'combined', detachedScopes:[], dock:{order:['histogram','vectorscope','waveform']}, productLifecycle:'running', message:'', captureBackend:'dxgi' };
const sampleBytes=Uint8Array.from({length:4*3*4},(_,index)=>index%4===3?255:index*17%256);
const frame={...analyze({width:4,height:3,bytes:sampleBytes,segments:[{x:0,y:0,width:4,height:3}],sampleWidth:320}),generation:1,frameId:1,actualRate:2,captureMs:1,encodeMs:1,roundTripMs:2,analysisMs:1};

function backingTracksDisplay(value) {
  return Math.abs(value.backing.width - value.canvas.width * value.dpr) <= 2 &&
    Math.abs(value.backing.height - value.canvas.height * value.dpr) <= 2;
}

function sameCanvasGeometry(left, right) {
  return left && right && ['left','top','width','height'].every(key => Math.abs(left.canvas[key] - right.canvas[key]) <= .5) &&
    left.backing.width === right.backing.width && left.backing.height === right.backing.height;
}

async function waitForViewportAndGeometry(win, width, height, label) {
  // A hidden window can report its new native bounds before Chromium lays out
  // the page. Poll from the main process; an idle page need not schedule rAF.
  const timeoutMs = 8000, pollMs = 50, nativeTolerance = 1;
  let last = null, previous = null, stablePolls = 0, watchdog;
  const timeout = new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error(`condition timed out after ${timeoutMs}ms`)), timeoutMs); });
  try {
    while (true) {
      last = await Promise.race([measure(win), timeout]);
      const viewportMatches = Math.abs(last.nativeContentSize.width - width) <= nativeTolerance && Math.abs(last.nativeContentSize.height - height) <= nativeTolerance &&
        last.viewport.width === width && last.viewport.height === height &&
        Math.abs(last.viewport.visualWidth - width) < .5 && Math.abs(last.viewport.visualHeight - height) < .5;
      if (!viewportMatches || !backingTracksDisplay(last)) stablePolls = 0;
      else stablePolls = sameCanvasGeometry(previous, last) ? stablePolls + 1 : 1;
      if (stablePolls >= 2) return { ...last, readiness:{stablePolls,pollMs,nativeTolerance,backingTolerance:2} };
      previous = last;
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  } catch (error) {
    throw new Error(`${label}: expected native and renderer viewport ${width}x${height}, backing matching CSS and two stable polls; last=${JSON.stringify(last)}; ${error.message}`);
  } finally {
    clearTimeout(watchdog);
  }
}

function sendFrameAndWait(win, incomingFrame, label) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(watchdog);
      ipcMain.removeListener('frame-done', onFrameDone);
    };
    const onFrameDone = (event, result) => {
      if (event.sender !== win.webContents || result?.frameId !== incomingFrame.frameId || result?.generation !== incomingFrame.generation) return;
      cleanup();
      if (result.error) reject(new Error(`${label}: renderer frame failed: ${result.error}`));
      else resolve(result);
    };
    const watchdog = setTimeout(() => {
      cleanup();
      reject(new Error(`${label}: renderer did not acknowledge frame ${incomingFrame.frameId}`));
    }, 5000);
    ipcMain.on('frame-done', onFrameDone);
    try {
      win.webContents.send('frame', incomingFrame);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

async function open(width, height, view) {
  const win = new BrowserWindow({ width, height, useContentSize:true, frame:false, show:false,
    webPreferences:{ preload:path.join(prototypeDir, 'preload.cjs'), contextIsolation:true, nodeIntegration:false, backgroundThrottling:false, partition:`vectorscope-resize-${process.pid}-${view||'main'}` } });
  win.setContentSize(width, height);
  await win.loadFile(path.join(prototypeDir, 'index.html'), view ? { search:`?view=${view}` } : {});
  return win;
}

async function measure(win) {
  const result = await win.webContents.executeJavaScript(`(() => {
    const canvas=document.getElementById('vector'),r=canvas.getBoundingClientRect(),tile=canvas.closest('.scope-tile'),tr=tile.getBoundingClientRect(),head=tile.querySelector('.section-head').getBoundingClientRect(),summary=document.getElementById('vector-summary').getBoundingClientRect();
    const view=window.visualViewport;
    return { viewport:{width:innerWidth,height:innerHeight,visualWidth:view?.width??innerWidth,visualHeight:view?.height??innerHeight},dpr:devicePixelRatio,backing:{width:canvas.width,height:canvas.height},canvas:{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},tile:{left:tr.left,top:tr.top,right:tr.right,bottom:tr.bottom},head:{bottom:head.bottom},summary:{left:summary.left,right:summary.right,top:summary.top,bottom:summary.bottom},square:Math.abs(r.width-r.height)<1,within:r.left>=tr.left-1&&r.right<=tr.right+1&&r.top>=head.bottom-1&&r.bottom<=tr.bottom+1,summaryWithin:summary.left>=tr.left&&summary.right<=tr.right&&summary.top>=tr.top&&summary.bottom<=tr.bottom };
  })()`);
  const [contentWidth, contentHeight] = win.getContentSize();
  return { ...result, nativeContentSize:{width:contentWidth,height:contentHeight} };
}

async function main() {
  app.disableHardwareAcceleration(); app.on('window-all-closed', () => {});
  const dataDir=path.join(__dirname,'..','..','.cache','vectorscope-resize',String(process.pid));
  require('node:fs').mkdirSync(dataDir,{recursive:true}); app.setPath('userData',path.join(dataDir,'user-data')); app.setPath('sessionData',path.join(dataDir,'session-data'));
  await app.whenReady(); ipcMain.handle('command',(_event,action)=>action==='get-shortcuts'?{schemaVersion:1,bindings:{}}:{ok:true});
  const failures=[];
  const check=(name,ok,data)=>{console.log(`${ok?'PASS':'FAIL'} ${name}: ${JSON.stringify(data)}`);if(!ok)failures.push(name);};
  const cases=[['three',[]],['two',['histogram']],['one',['histogram','waveform']]];
  for(const [name,detachedScopes] of cases){
    const win=await open(640,500);
    try{
      win.webContents.send('state',{...base,detachedScopes});
      await sendFrameAndWait(win,frame,`${name} docked initial frame`);
      const small=await waitForViewportAndGeometry(win,640,500,`${name} docked initial layout`);
      win.setContentSize(1200,900); const large=await waitForViewportAndGeometry(win,1200,900,`${name} docked grow`);
      check(`${name} docked vectorscope grows with the window`,large.canvas.width>small.canvas.width+100&&large.square&&large.within&&large.summaryWithin&&backingTracksDisplay(large),{small,large});
      win.setContentSize(640,500); const shrunk=await waitForViewportAndGeometry(win,640,500,`${name} docked shrink`);
      check(`${name} docked vectorscope shrinks without crossing its readable minimum`,shrunk.canvas.width>=180&&shrunk.canvas.width<large.canvas.width-100&&shrunk.square&&shrunk.within&&shrunk.summaryWithin&&backingTracksDisplay(shrunk),shrunk);
    }finally{win.destroy();}
  }
  const focused=await open(640,500);
  try{
    focused.webContents.send('state',{...base,detachedScopes:[]});await sendFrameAndWait(focused,frame,'focused initial frame');
    await focused.webContents.executeJavaScript(`document.querySelector('[data-scope-focus="vectorscope"]').click()`);
    const small=await waitForViewportAndGeometry(focused,640,500,'focused vectorscope layout');
    focused.setContentSize(1200,900);const large=await waitForViewportAndGeometry(focused,1200,900,'focused vectorscope grow');
    check('focused single vectorscope grows, stays circular, and redraws its backing store',large.canvas.width>small.canvas.width+100&&large.square&&large.within&&large.summaryWithin&&Math.abs(large.backing.width-large.canvas.width*large.dpr)<=2,{small,large});
  }finally{focused.destroy();}
  const win=await open(640,500,'vectorscope');
  try{
    win.webContents.send('state',{...base,layoutMode:'split',detachedScopes:['histogram','vectorscope','waveform'],scopeWindow:{id:'vectorscope',detached:true,minimized:false,alwaysOnTop:true}});
    await sendFrameAndWait(win,frame,'independent initial frame');
    const small=await waitForViewportAndGeometry(win,640,500,'independent initial layout');
    win.setContentSize(1200,900); const large=await waitForViewportAndGeometry(win,1200,900,'independent grow');
    check('independent vectorscope grows with its window and keeps annotations in bounds',large.canvas.width>small.canvas.width+100&&large.square&&large.within&&large.summaryWithin&&Math.abs(large.backing.width-large.canvas.width*large.dpr)<=2,{small,large});
    win.setContentSize(320,240); const narrow=await waitForViewportAndGeometry(win,320,240,'independent shrink');
    check('independent vectorscope shrinks while retaining its narrow-window readable minimum and containment',narrow.canvas.width>=100&&narrow.canvas.width<large.canvas.width-100&&narrow.square&&narrow.within&&narrow.summaryWithin&&Math.abs(narrow.backing.width-narrow.canvas.width*narrow.dpr)<=2,narrow);
  }finally{win.destroy();}
  app.exit(failures.length?1:0);
}
main().catch(error=>{console.error(error.stack||error);app.exit(1);});
