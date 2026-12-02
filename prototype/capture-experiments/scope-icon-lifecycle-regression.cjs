'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const arg=n=>process.argv.find(v=>v.startsWith('--'+n+'='))?.slice(n.length+3);
const root=path.resolve(arg('root')||path.join(__dirname,'..','..'));
if(!process.versions.electron){
 const {spawnSync}=require('node:child_process');
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ScreenScopes-Icon-Lifecycle-'));
 try{const result=spawnSync((arg('electron')||require('electron')),[__filename,...process.argv.slice(2),'--temp='+temp],{cwd:temp,env,encoding:'utf8',windowsHide:true,timeout:90000+Math.max(0,Number(arg('roundtrips')||20))*8000});process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');if(result.error)throw result.error;process.exitCode=result.status??1;}
 finally{if(!path.resolve(temp).startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(temp).startsWith('ScreenScopes-Icon-Lifecycle-'))throw new Error('Unsafe temp');fs.rmSync(temp,{recursive:true,force:true});}
}else{
 const electron=require('electron'),{app,BrowserWindow}=electron;
 const vm=require('node:vm'),{createRequire}=require('node:module');
 const temp=arg('temp'),main=path.join(root,'prototype/main.cjs'),local=createRequire(main);
 app.setPath('userData',path.join(temp,'userdata'));app.setPath('sessionData',path.join(temp,'session'));app.on('window-all-closed',()=>{});
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const nativeProcess=require('node:child_process').spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'scope-icon-native-probe.ps1'),'-Persistent'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 const pendingNative=new Map();let nativeSequence=0,nativeOutput='';
 nativeProcess.stdout.on('data',data=>{nativeOutput+=data.toString();let end;while((end=nativeOutput.indexOf('\n'))>=0){const line=nativeOutput.slice(0,end).trim();nativeOutput=nativeOutput.slice(end+1);if(!line)continue;try{const value=JSON.parse(line),pending=pendingNative.get(value.id);if(pending){pendingNative.delete(value.id);value.error?pending.reject(new Error(value.error)):pending.resolve(value.result);}}catch(error){console.error('Native helper parse error',error,line);}}});
 nativeProcess.stderr.on('data',data=>console.error(data.toString()));
 nativeProcess.on('exit',code=>{for(const pending of pendingNative.values())pending.reject(new Error('Native helper exited '+code));pendingNative.clear();});
 const nativeRequest=(win,command='query',point={})=>new Promise((resolve,reject)=>{const id=++nativeSequence;pendingNative.set(id,{resolve,reject});nativeProcess.stdin.write(JSON.stringify({id,command,handle:win.getNativeWindowHandle().readBigUInt64LE().toString(),...point})+'\n');});
 function loadProductionMain(){
  const fakeApp=new Proxy(app,{get(target,key){if(key==='requestSingleInstanceLock')return()=>false;if(key==='quit'||key==='exit'||key==='on')return()=>{};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
  const wrappedElectron={...electron,app:fakeApp};
  const exports={};
  const context={require:id=>id==='electron'?wrappedElectron:local(id),__dirname:path.dirname(main),__filename:main,module:{exports},exports,Buffer,console,setTimeout,clearTimeout,setInterval,clearInterval,setImmediate,clearImmediate,queueMicrotask,performance,process:new Proxy(process,{get(target,key){if(key==='argv')return[process.execPath,main,'--backend=electron','--user-data-dir='+path.join(temp,'production-userdata')];return Reflect.get(target,key);}})};
  vm.runInNewContext(fs.readFileSync(main,'utf8')+`\nmodule.exports.__audit={setWindow:(id,window)=>{state.running=false;viewWindows[id]=window;layoutState.windows[id]={bounds:window.getBounds(),miniBounds:null,visible:true,alwaysOnTop:true,minimized:false,detached:true};},getMini:id=>scopeMinis[id],getWindow:id=>viewWindows[id],getLayout:()=>layoutState,startNative:async()=>{native=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'capture-worker.ps1')],{stdio:['pipe','pipe','pipe'],windowsHide:true});native.stdout.on('data',consumeNative);native.stderr.on('data',data=>console.error(String(data)));await callNative('monitors');},stopNative:()=>native?.kill()};`,context,{filename:main});
  return context.module.exports.__audit;
 }
 async function geometry(win,mini,id){
  const content=win.getContentBounds(),bounds=win.getBounds();
  const dom=await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector(${JSON.stringify(mini?'#scope-icon':'.scope-title-icon-'+id+' svg')}),r=el.getBoundingClientRect(),head=${mini?'null':"document.querySelector('.scope-tile .section-head')"};return {x:r.left,y:r.top,width:r.width,height:r.height,dpr:devicePixelRatio,screenX,screenY,header:head?{height:head.getBoundingClientRect().height,flexShrink:getComputedStyle(head).flexShrink}:null};})()`);
  const native=await nativeRequest(win),physicalOrigin=native.clientOrigin;
  return{content,bounds,dom,native,physical:{x:physicalOrigin.x+dom.x*dom.dpr,y:physicalOrigin.y+dom.y*dom.dpr,width:dom.width*dom.dpr,height:dom.height*dom.dpr}};
 }
 app.whenReady().then(async()=>{
  const api=loadProductionMain(),rows=[],failures=[],raceChecks=[],coldRestoreChecks=[],roundtrips=Math.max(0,Number(arg('roundtrips')||20));
  await api.startNative();
  const waitMini=async id=>{for(let i=0;i<200;i++){const mini=api.getMini(id);if(mini&&!mini.isDestroyed()&&mini.anchorReady&&!mini.webContents.isLoadingMainFrame()&&!api.getWindow(id).isVisible())return mini;await wait(10);}throw new Error('Production did not align mini '+id);};
  const waitRestored=async(id,oldMini)=>{for(let i=0;i<200;i++){const chart=api.getWindow(id);if(chart?.isVisible()&&api.getMini(id)!==oldMini){await chart.scopeRestoreReady;return;}await wait(10);}throw new Error('Production did not restore '+id);};
  const originalExpandedSizes=new Map();
  // Simulate native dragging with SWP_NOSIZE: Electron 44's setPosition/setBounds themselves grow frameless windows at 125% DPI.
  const moveExpanded=async(window,x,y)=>nativeRequest(window,'moveClient',electron.screen.dipToScreenPoint({x,y}));
  const compare=(id,step,before,after)=>{const delta={x:after.physical.x-before.physical.x,y:after.physical.y-before.physical.y,width:after.physical.width-before.physical.width,height:after.physical.height-before.physical.height},passed=Object.values(delta).every(v=>Math.abs(v)<.51);if(!passed)failures.push(id+' '+step+' SVG position differs');const originalSize=originalExpandedSizes.get(id);for(const g of [before,after]){const actual={width:g.native.client.right,height:g.native.client.bottom};if(g.bounds.width>100&&(actual.width!==originalSize.width||actual.height!==originalSize.height))failures.push(id+' '+step+' expanded native client size changed: '+JSON.stringify({originalSize,actual}));}return{step,before,after,physicalDelta:delta,passed};};
  for(const id of ['histogram','vectorscope','waveform']){
   const chart=new BrowserWindow({x:200,y:200,width:560,height:360,frame:false,resizable:true,show:false,webPreferences:{preload:path.join(root,'prototype/preload.cjs'),contextIsolation:true,nodeIntegration:false}});
   api.setWindow(id,chart);
   await chart.loadFile(path.join(root,'prototype/index.html'),{query:{view:id}});chart.showInactive();await wait(160);
   const before=await geometry(chart,false,id);
   if(before.dom.header?.flexShrink!=='0')failures.push(id+' detached header can shrink and move its icon');
   originalExpandedSizes.set(id,{width:before.native.client.right,height:before.native.client.bottom});
   // The actual renderer command invokes the production main IPC handler. No test setBounds for mini.
   await chart.webContents.executeJavaScript(`document.querySelector('.scope-title-icon-${id}').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));`);
   let mini=await waitMini(id);
   const after=await geometry(mini,true,id);
   const row={id,...compare(id,'first-fold',before,after),roundtrips:[]};rows.push(row);
   await mini.webContents.executeJavaScript(`document.querySelector('#restore').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));`);await waitRestored(id,mini);
   row.roundtrips.push(compare(id,'first-restore',after,await geometry(chart,false,id)));
   for(let cycle=0;cycle<roundtrips;cycle++){
    // Move the expanded native window to simulate title dragging; folding itself still goes through its shipped renderer.
    await moveExpanded(chart,220+(cycle%5)*19,190+(cycle%7)*13);await wait(70);
    const expandedMoved=await geometry(chart,false,id);
    await chart.webContents.executeJavaScript(`document.querySelector('.scope-title-icon-${id}').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));`);
    mini=await waitMini(id);
    const miniBeforeDrag=await geometry(mini,true,id);
    row.roundtrips.push(compare(id,`cycle-${cycle+1}-fold-after-expanded-drag`,expandedMoved,miniBeforeDrag));
    // Mini movement is the actual page IPC used by its pointer dragging, not a test-side native setBounds.
    const target={x:360+(cycle%6)*17,y:260+(cycle%5)*11};
    await mini.webContents.executeJavaScript(`window.scopes.command('scope-mini-move',${JSON.stringify(target)})`);await wait(100);
    const draggedMini=await geometry(mini,true,id);
    if(draggedMini.native.client.right!==miniBeforeDrag.native.client.right||draggedMini.native.client.bottom!==miniBeforeDrag.native.client.bottom)failures.push(id+' cycle-'+(cycle+1)+' mini drag resized native client');
    await mini.webContents.executeJavaScript(`document.querySelector('#restore').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));`);await waitRestored(id,mini);
    const restored=await geometry(chart,false,id);
    row.roundtrips.push(compare(id,`cycle-${cycle+1}-restore-after-mini-drag`,draggedMini,restored));
    // Re-collapse immediately without moving either representation to catch cumulative residuals.
    await chart.webContents.executeJavaScript(`document.querySelector('.scope-title-icon-${id}').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));`);
    mini=await waitMini(id);
    const foldedAgain=await geometry(mini,true,id);
    row.roundtrips.push(compare(id,`cycle-${cycle+1}-immediate-recollapse`,restored,foldedAgain));
    await mini.webContents.executeJavaScript(`document.querySelector('#restore').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));`);await waitRestored(id,mini);
    row.roundtrips.push(compare(id,`cycle-${cycle+1}-second-restore`,foldedAgain,await geometry(chart,false,id)));
   }
   // Restore/refold commands race without a user-delay. Cancellation must keep
   // the Scope detached and leave one live mini, regardless of which await wins.
   await chart.webContents.executeJavaScript(`document.querySelector('.scope-title-icon-${id}').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));`);
   mini=await waitMini(id);
   await mini.webContents.executeJavaScript(`window.scopes.command('scope-restore',{id:${JSON.stringify(id)}})`);
   await chart.webContents.executeJavaScript(`window.scopes.command('scope-minimize',{id:${JSON.stringify(id)}})`);
   const raceMini=await waitMini(id),raceEntry=api.getLayout().windows[id];
   const immediateRacePassed=raceEntry.detached===true&&raceEntry.minimized===true&&!raceMini.isDestroyed();
   raceChecks.push({id,step:'immediate-restore-refold',passed:immediateRacePassed});
   if(!immediateRacePassed)failures.push(id+' immediate restore-refold detached the Scope');
   await raceMini.webContents.executeJavaScript(`window.scopes.command('scope-restore',{id:${JSON.stringify(id)}})`);await waitRestored(id,raceMini);
   // Force a queued closed notification from an old instance after its
   // replacement exists, so ownership checks are deterministic under test.
   await chart.webContents.executeJavaScript(`window.scopes.command('scope-minimize',{id:${JSON.stringify(id)}})`);
   mini=await waitMini(id);raceMini.emit('closed');
   const lateClosePassed=api.getMini(id)===mini&&!mini.isDestroyed()&&api.getLayout().windows[id].detached===true;
   raceChecks.push({id,step:'stale-mini-closed',passed:lateClosePassed});
   if(!lateClosePassed)failures.push(id+' stale mini closed changed the active Scope');
   const coldBefore=await geometry(mini,true,id);
   chart.destroy();
   // Keep the mini and persisted layout but remove its expanded BrowserWindow,
   // matching restoration when the expanded view must be created and loaded.
   await mini.webContents.executeJavaScript(`window.scopes.command('scope-restore',{id:${JSON.stringify(id)},focus:true})`);await waitRestored(id,mini);
   const coldChart=api.getWindow(id),coldAfter=await geometry(coldChart,false,id),coldDelta={x:coldAfter.physical.x-coldBefore.physical.x,y:coldAfter.physical.y-coldBefore.physical.y};
   const coldPassed=Object.values(coldDelta).every(v=>Math.abs(v)<.51)&&coldChart.isVisible();
   coldRestoreChecks.push({id,passed:coldPassed,physicalDelta:coldDelta,before:coldBefore,after:coldAfter});
   if(!coldPassed)failures.push(id+' newly created expanded Scope did not restore at mini anchor');
   coldChart.destroy();
  }
  const allChecks=rows.flatMap(r=>[r,...r.roundtrips]);const maxPhysicalDelta=Object.fromEntries(['x','y','width','height'].map(axis=>[axis,Math.max(...allChecks.map(r=>Math.abs(r.physicalDelta[axis])))]));
  const report={status:failures.length?'failed':'ok',root,dpr:rows[0]?.before.dom.dpr,roundtrips,productionMainIpc:true,productionRenderer:true,productionNativeWorker:true,testSetMiniBounds:false,expandedMoveUsesWin32NoSize:true,physicalOriginUsesWin32ClientToScreen:true,visibleMiniSize:28,nativeMiniPadding:1,originalExpandedPhysicalClientSizes:Object.fromEntries(originalExpandedSizes),maxPhysicalDelta,raceChecks,coldRestoreChecks,failures,rows};
  const reportDir=path.resolve(arg('report-dir')||path.join(root,'.cache','scope-icon-lifecycle'));fs.mkdirSync(reportDir,{recursive:true});
  const file=path.join(reportDir,'lifecycle-'+(arg('label')||'current')+'-'+report.dpr+'.json');fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({status:report.status,report:file,failures,maxPhysicalDelta,rows:rows.map(r=>({id:r.id,physicalDelta:r.physicalDelta}))}));api.stopNative();nativeProcess.kill();app.exit(failures.length?1:0);
 }).catch(error=>{console.error(error.stack||error);nativeProcess.kill();app.exit(1);});
}
