// Live capture and frame scheduling state is in memory. Window layout,
// shortcuts, and the reference recovery marker are persisted separately.
const { app, BrowserWindow, ipcMain, screen, desktopCapturer, powerMonitor, nativeImage, dialog, globalShortcut, Menu } = require('electron');
const { spawn, execFileSync } = require('node:child_process');
const { Worker: NodeWorker } = require('node:worker_threads');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const fs = require('node:fs');
const path = require('node:path');
const { analyze } = require('./analyze.js');
const { toTransferableBytes } = require('./analysis-transfer.cjs');
const { copyNativeImageCrop } = require('./electron-capture.cjs');
const {
  MAX_CAPTURE_BYTES,
  abortTransport,
  canCommitDxgiInit,
  consumeTransport,
  createTransport,
  isDxgiRecoveryError,
  isCurrentFrame,
  sameRect,
  shouldApplyCaptureFailure,
} = require('./capture-experiments/resident-worker-contract.cjs');
const { intersectSegments } = require('./capture-experiments/capture-geometry.cjs');
const { choosePanelBounds } = require('./capture-experiments/panel-placement.cjs');
const { chooseReferencePanelBounds } = require('./capture-experiments/reference-panel-placement.cjs');
const { SHORTCUT_ACTIONS, createShortcutConfig, validateShortcutConfig } = require('./shortcut-config.cjs');
const { createLayout, recoverWindowBounds, applyLayoutMode, applyLayoutAction, deserializeLayout, serializeLayout, normalizeStartupWindowSizes, DEFAULT_WINDOW_SIZES, LAYOUT_MODES, WINDOW_IDS } = require('./layout-state.cjs');
const { createWindowMoveGate } = require('./window-interaction.cjs');
const { createWindowStateTrace } = require('./window-state-trace.cjs');
const { physicalAnchor, residualForAnchor } = require('./scope-mini-geometry.cjs');
const { resolveAppVersion } = require('./version-source.cjs');
const { createReferenceRecoverySession } = require('./reference-recovery.cjs');
const { createI18n } = require('./i18n.js');
const referenceComparison = require('./reference-comparison.js');
const { presentOverlay } = require('./selection-overlay-state.cjs');
const { adjustSelectionRect, sameRect: sameSelectionRect } = require('./selection-adjustment.cjs');
const { CAPTURE_SOURCES, COMPARISON_MODES, LIFECYCLES, canApplyFrame, createProductState, transition } = require('./product-state.cjs');
const { createDiagnosticSnapshot, createWorkerLifecycle, transitionWorker } = require('./worker-lifecycle.cjs');
if(process.argv.includes('--no-sandbox'))app.commandLine.appendSwitch('no-sandbox');
if(process.argv.includes('--disable-gpu'))app.disableHardwareAcceleration();
const benchmarking=process.argv.includes('--benchmark');
const diagnosticRun=process.argv.includes('--verify')||process.argv.includes('--check')||benchmarking;
const scopeCaptureExclusionEnabled=process.argv.includes('--scope-capture-exclusion');
const userDataArg=process.argv.find(arg=>arg.startsWith('--user-data-dir='));
const userDataRoot=userDataArg?path.resolve(userDataArg.slice('--user-data-dir='.length)):path.resolve('.cache',diagnosticRun?'verify-user-data-'+process.pid:'prototype-user-data');
app.setPath('userData',userDataRoot);
app.setPath('sessionData',userDataArg?path.join(userDataRoot,'session'):path.resolve('.cache','prototype-session-'+process.pid));
const primaryInstance=diagnosticRun||app.requestSingleInstanceLock();
if(!primaryInstance)app.quit();
function visibleViewWindows(){return Object.values(viewWindows).filter(window=>window&&!window.isDestroyed()&&window.isVisible()&&!window.isMinimized());}
function frameTargetSnapshot(){
  const visible=visibleViewWindows();
  const targets=visible.length?visible:Object.values(viewWindows).filter(window=>window&&!window.isDestroyed());
  return{renderTargetCount:targets.length,visibleViewCount:visible.length,detachedScopeCount:Object.values(layoutState?.windows||{}).filter(window=>window?.detached===true).length};
}
function sendToViewWindows(channel,payload){for(const window of Object.values(viewWindows)){if(window&&!window.isDestroyed())window.webContents.send(channel,payload);}if(referencePanelWindow&&!referencePanelWindow.isDestroyed())referencePanelWindow.webContents.send(channel,payload);}
function sendFrameToViewWindows(payload){
  const targets=visibleViewWindows();
  if(referencePanelWindow&&!referencePanelWindow.isDestroyed()&&referencePanelWindow.isVisible()&&!referencePanelWindow.isMinimized())lastReferencePanelFrame=payload;
  if(targets.length){for(const window of targets)window.webContents.send('frame',payload);if(referencePanelWindow&&!referencePanelWindow.isDestroyed()&&referencePanelWindow.isVisible()&&!referencePanelWindow.isMinimized())referencePanelWindow.webContents.send('frame',payload);return;}
  // Verification and benchmark windows may intentionally stay hidden. Keep
  // their ACK path alive without making hidden product windows consume frames.
  if(diagnosticRun)sendToViewWindows('frame',payload);
}
function sendReferenceGroup(window){
  if(window&&!window.isDestroyed())window.webContents.send('reference-group',referenceGroupState);
}
function sendReferenceSelection(){sendToViewWindows('reference-selection',{selectedId:referenceGroupState.selectedId});}
function rejectAnalysisPending(error){
  for(const entry of analysisPending.values()){
    clearTimeout(entry.timeout);
    entry.reject(error);
  }
  analysisPending.clear();
}
function restartAnalysisWorker(error){
  const worker=analysisWorker;
  analysisWorker=null;
  if(worker)worker.terminate();
  rejectAnalysisPending(error);
}
function ensureAnalysisWorker(){
  if(!process.versions.electron)return null;
  if(analysisWorker)return analysisWorker;
  const worker=new NodeWorker(path.join(__dirname,'analysis-node-worker.cjs'));
  analysisWorker=worker;
  worker.on('message',result=>{
    const entry=analysisPending.get(result.id);if(!entry)return;
    clearTimeout(entry.timeout);analysisPending.delete(result.id);
    if(result.error){entry.reject(new Error(result.error));return;}
    const {id:_id,...analysis}=result;entry.resolve(analysis);
  });
  worker.on('error',error=>{if(analysisWorker===worker)analysisWorker=null;rejectAnalysisPending(error);});
  worker.on('exit',code=>{if(code!==0){const error=new Error(`分析 worker 已退出: ${code}`);if(analysisWorker===worker)analysisWorker=null;rejectAnalysisPending(error);}});
  return analysisWorker;
}
const analysisTimeoutMs=10000;
function analyzeFrame(frame){
  const worker=ensureAnalysisWorker();
  if(!worker)return analyze({...frame,includeRgba:false});
  return new Promise((resolve,reject)=>{
    const id=++analysisRequestId;
    const timeout=setTimeout(()=>{
      if(!analysisPending.has(id))return;
      analysisPending.delete(id);
      const error=new Error(`分析 worker 响应超时（${analysisTimeoutMs}ms）`);
      restartAnalysisWorker(error);
      reject(error);
    },analysisTimeoutMs);
    analysisPending.set(id,{resolve,reject,timeout});
    try{
      const bytes=toTransferableBytes(frame.bytes);
      worker.postMessage({id,frame:{...frame,bytes:bytes.buffer}},[bytes.buffer]);
    }catch(error){clearTimeout(timeout);analysisPending.delete(id);reject(error);}
  });
}
function showPanel(){
  if(!panel||panel.isDestroyed())return;
  if(panel.isMinimized())panel.restore();
  const bounds=panel.getBounds();
  if(!screen.getAllDisplays().some(d=>bounds.x<d.workArea.x+d.workArea.width&&bounds.x+bounds.width>d.workArea.x&&bounds.y<d.workArea.y+d.workArea.height&&bounds.y+bounds.height>d.workArea.y))panel.center();
  panel.show();panel.focus();void enforceWindowZOrder('panel',panel,state.alwaysOnTop);
}
app.on('second-instance',showPanel);
app.on('activate',showPanel);
app.commandLine.appendSwitch('force-color-profile', 'srgb');
let panel, referencePanelWindow=null, referencePanelOpen=false, lastReferencePanelFrame=null, lastReferencePanelFrameKey=null, native, timer, selecting=false, anchor, pointerPhysical=null, selectionTimer, generation=0, inFlight=false, cadenceDeadline=0, appQuitting=false;
let panelCompactControls=false,panelExpandedBounds=null;
let panelDragPredicting=false,panelDragAnchor=null;
const viewWindows={panel:null,histogram:null,vectorscope:null,waveform:null};
const scopeMinis={histogram:null,vectorscope:null,waveform:null};
const scopeMiniAnchors={histogram:null,vectorscope:null,waveform:null};
const SCOPE_MINI_WINDOW_SIZE=30;
const scopeShowRevisions={histogram:0,vectorscope:0,waveform:0};
let overlays=[], monitors=[], pending=new Map(), requestId=0, previousFrame=0, verificationStarted=false, verificationFrames=[];
let imageFrame=null, analysisWorker=null, analysisRequestId=0;
const analysisPending=new Map();
const eventLoopMonitor=monitorEventLoopDelay({resolution:10});
let eventLoopMonitorEnabled=false;
function summarizeLatency(values){
  const finite=values.filter(value=>Number.isFinite(value)).sort((a,b)=>a-b);
  if(!finite.length)return{count:0,mean:null,p50:null,p95:null,max:null};
  const percentile=ratio=>finite[Math.min(finite.length-1,Math.max(0,Math.ceil(finite.length*ratio)-1))];
  return{count:finite.length,mean:finite.reduce((sum,value)=>sum+value,0)/finite.length,p50:percentile(.5),p95:percentile(.95),max:finite.at(-1)};
}
function eventLoopDelayReport(){
  if(!eventLoopMonitorEnabled)return null;
  return{min:Number(eventLoopMonitor.min)/1e6,mean:Number(eventLoopMonitor.mean)/1e6,p50:Number(eventLoopMonitor.percentile(50))/1e6,p95:Number(eventLoopMonitor.percentile(95))/1e6,p99:Number(eventLoopMonitor.percentile(99))/1e6,max:Number(eventLoopMonitor.max)/1e6};
}
let shortcutConfig=createShortcutConfig();
const registeredShortcuts=new Map();
const layoutPath=path.join(userDataRoot,'layout.json');
function loadSavedLayout(){
  try{
    if(fs.existsSync(layoutPath))return normalizeStartupWindowSizes(deserializeLayout(fs.readFileSync(layoutPath,'utf8')));
  }catch(error){console.warn(`布局恢复已忽略: ${error.message}`);}
  return createLayout();
}
let layoutState=loadSavedLayout();
let referenceGroupState={schemaVersion:1,references:[],selectedId:null,originalPixelsPersisted:false};
let referenceRecoverySession=null;
function validateReferenceGroup(group){
  if(!group||group.schemaVersion!==1||group.originalPixelsPersisted!==false||!Array.isArray(group.references))throw new Error('参考组数据无效');
  const ids=new Set();
  for(const reference of group.references){
    if(!reference||typeof reference.id!=='string'||!reference.id||ids.has(reference.id)||typeof reference.name!=='string'||!reference.name||!referenceComparison.isAnalysisValid(reference.analysis)||['bytes','pixels','originalPixels','rgba','bgra'].some(key=>Object.hasOwn(reference,key)))throw new Error('参考组包含无效分析记录');
    ids.add(reference.id);
  }
  return group;
}
let benchmarkFrames=[];
let comparisonMode='A', screenRunningIntent=true;
let frameId=0, activeFrame=null, frameAckTimer=null, dxgiNative=null, dxgiWorkerPath=null, dxgiInitializedRect=null, dxgiInitPending=null, captureSequence=0, captureEpoch=0;
const frameAckTimeoutMs=5000;
const windowMoveGate=createWindowMoveGate();
windowMoveGate.setOnIdle(()=>{
  if(state.running&&!selecting&&!inFlight)schedule(0);
});
const transports={native:createTransport('native'),dxgi:createTransport('dxgi')};
const workerStates={native:createWorkerLifecycle('native'),dxgi:createWorkerLifecycle('dxgi')};
const captureProtection={};
// Electron desktopCapturer remains an explicit diagnostic backend. Product
// launchers and the in-process default use the native DXGI path.
const backendArgs=process.argv.filter(arg=>arg.startsWith('--backend='));
const backendArg=(backendArgs.at(-1)||'--backend=dxgi').slice('--backend='.length);
if(!['electron','gdi','dxgi'].includes(backendArg)) throw new Error(`未知捕获后端: ${backendArg}`);
const captureBackend=backendArg;
const benchmarkAcceptance=process.argv.includes('--acceptance')||process.argv.includes('--full');
const benchmarkDurationSec=Math.max(1,Number((process.argv.find(arg=>arg.startsWith('--duration='))||'--duration=60').slice('--duration='.length))||60);
const benchmarkRequestedRate=Math.max(1,Math.min(5,Number((process.argv.find(arg=>arg.startsWith('--rate='))||'--rate=5').slice('--rate='.length))||5));
const benchmarkComparison=process.argv.includes('--ab');
const diagnosticIdArg=(process.argv.find(arg=>arg.startsWith('--diagnostic-id='))||'').slice('--diagnostic-id='.length);
const diagnosticId=/^[a-zA-Z0-9_-]{1,80}$/.test(diagnosticIdArg)?diagnosticIdArg:null;
const benchmarkReferenceFileArg=(process.argv.find(arg=>arg.startsWith('--reference-file='))||'').slice('--reference-file='.length);
const visibleInteractionDeclared=process.argv.includes('--show');
const ueWorkloadDeclared=process.argv.some(arg=>arg.startsWith('--ue-pid=') && Number(arg.slice('--ue-pid='.length))>0);
// Stage 3 keeps 5 Hz as the nominal target while allowing a small scheduler
// tolerance on the single-source acceptance path.
const singleSourceMinimumRate=4.9;
let benchmarkWarmupRemaining=2,benchmarkStartedAt=0;
let benchmarkReferenceAnalysis=null,benchmarkReferenceMeta=null;
const state={source:'bars',running:true,rate:2,sampleWidth:320,border:true,alwaysOnTop:layoutState.windows.panel?.alwaysOnTop!==false,rect:null,monitors:[],message:'测试彩条 · 选择屏幕区域后开始实际捕获',generation:0,comparisonMode:'A',benchmarkComparison,benchmarkReferenceFile:benchmarkReferenceFileArg||null,captureBackend,scopeCaptureExclusionEnabled,version:resolveAppVersion({app,mainDir:__dirname,cwd:process.cwd()})};
const windowStateTrace=process.argv.includes('--window-state-trace')?createWindowStateTrace({
  filePath:path.join(userDataRoot,`window-state-${Date.now()}-${process.pid}.jsonl`),
  queryNative:handle=>callNative('window-state',{handle}).then(result=>result.windowState),
}):null;
let productState=createProductState({lifecycle:LIFECYCLES.RUNNING,source:CAPTURE_SOURCES.BARS,captureIntent:'running'});
const checkOnly=process.argv.includes('--check');
const verifying=process.argv.includes('--verify')||checkOnly;
const shortcutConfigPath=path.resolve('.cache','prototype-user-data','shortcuts.json');
function loadShortcutConfig(){
  try{
    if(!fs.existsSync(shortcutConfigPath))return;
    const saved=JSON.parse(fs.readFileSync(shortcutConfigPath,'utf8'));
    validateShortcutConfig(saved);shortcutConfig=createShortcutConfig(saved);
  }catch(error){console.warn(`快捷键配置已忽略: ${error.message}`);shortcutConfig=createShortcutConfig();}
}
function unregisterShortcuts(){
  for(const accelerator of registeredShortcuts.keys())globalShortcut.unregister(accelerator);
  registeredShortcuts.clear();
}
function registerShortcuts(config=shortcutConfig){
  const previous=[...registeredShortcuts.entries()];
  unregisterShortcuts();
  const next=[];
  try{
    for(const action of SHORTCUT_ACTIONS){
      const accelerator=config.bindings[action];if(!accelerator)continue;
      const registered=globalShortcut.register(accelerator,()=>{if(panel&&!panel.isDestroyed())panel.webContents.send('shortcut',action);});
      if(!registered)throw new Error(`快捷键注册失败: ${accelerator}`);
      next.push([accelerator,action]);
    }
    for(const [accelerator,action] of next)registeredShortcuts.set(accelerator,action);
    return true;
  }catch(error){
    for(const [accelerator] of next)globalShortcut.unregister(accelerator);
    for(const [accelerator,action] of previous){
      if(globalShortcut.register(accelerator,()=>{if(panel&&!panel.isDestroyed())panel.webContents.send('shortcut',action);}))registeredShortcuts.set(accelerator,action);
    }
    throw error;
  }
}
function setShortcutConfig(value){
  validateShortcutConfig(value);
  const nextConfig=createShortcutConfig(value),previousConfig=shortcutConfig;
  if(app.isReady())registerShortcuts(nextConfig);
  try{
    fs.mkdirSync(path.dirname(shortcutConfigPath),{recursive:true});
    fs.writeFileSync(shortcutConfigPath,JSON.stringify(nextConfig,null,2),'utf8');
  }catch(error){
    if(app.isReady())try{registerShortcuts(previousConfig);}catch(rollbackError){console.warn(`快捷键恢复失败: ${rollbackError.message}`);}
    throw error;
  }
  shortcutConfig=nextConfig;
  return shortcutConfig;
}
function rejectPending(error,owner=null){
  for(const [id,entry] of pending){
    if(owner&&entry.owner!==owner)continue;
    clearTimeout(entry.timeout);pending.delete(id);entry.reject(error);
  }
}
function deliverNative(result,owner){
  const entry=pending.get(result.id);if(!entry)return;
  if(entry.owner!==owner)return;
  updateNativeMetrics(result.helper);
  pending.delete(result.id);clearTimeout(entry.timeout);
  if(result.error){
    const error=new Error(result.error);
    if(typeof result.code==='string')error.code=result.code;
    if(result.recoverable===true)error.recoverable=true;
    if(typeof result.action==='string')error.action=result.action;
    entry.reject(error);
  }else { updateWorkerState(owner,{type:'response'}); entry.resolve(result); }
}
function protocolFailure(owner,message){
  const transport=transports[owner];if(!transport)return;
  updateWorkerState(owner,{type:'protocol-error',error:message});
  const proc=owner==='dxgi'?dxgiNative:native;
  abortTransport(transport,`捕获协议错误(${owner}): ${message}`,{
    rejectPending:(error,transportOwner)=>rejectPending(new Error(error),transportOwner),
    kill:()=>proc?.kill(),
  });
}
function consumeNative(chunk){
  consumeTransport(transports.native,chunk,{pending,deliver:deliverNative,onProtocolFailure:message=>protocolFailure('native',message)});
}
function consumeDxgi(chunk){
  consumeTransport(transports.dxgi,chunk,{pending,deliver:deliverNative,onProtocolFailure:message=>protocolFailure('dxgi',message)});
}
function updateWorkerState(owner,event){
  workerStates[owner]=transitionWorker(workerStates[owner],event);
}
function exportDiagnostics(){
  const report=createDiagnosticSnapshot(workerStates,{backend:captureBackend,generation,source:state.source});
  report.scopeCaptureExclusion={enabled:scopeCaptureExclusionEnabled,requested:Object.values(captureProtection).some(item=>item?.requested===true)};
  report.captureProtection=JSON.parse(JSON.stringify(captureProtection));
  const output=userDataArg?path.join(userDataRoot,'verification','diagnostics.json'):path.resolve('.cache','verification','diagnostics.json');
  fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.writeFileSync(output,JSON.stringify(report,null,2),'utf8');
  return report;
}
function callNative(op, value={}) {
  return new Promise((resolve,reject)=>{
    const proc=(captureBackend==='dxgi'&&(op==='init'||op==='capture'))?dxgiNative:native;
    const owner=proc===dxgiNative?'dxgi':'native',transport=transports[owner];
    if(transport.closed||!proc?.stdin?.writable){reject(new Error('捕获进程不可用'));return;}
    const id=++requestId;
    const timeout=setTimeout(()=>{
      // Window shell requests must not restart capture on timeout.
      if(op==='window-state'||op==='window-geometry'||op==='window-move'){pending.delete(id);reject(new Error('窗口状态查询超时'));return;}
      protocolFailure(owner,`请求超时 op=${op} id=${id}`);
    },30000);
    const expectedBytes=op==='capture'?Number(value.width??state.rect?.width)*Number(value.height??state.rect?.height)*4:null;
    if(op==='capture'&&(!Number.isSafeInteger(expectedBytes)||expectedBytes<=0||expectedBytes>MAX_CAPTURE_BYTES)){clearTimeout(timeout);reject(new Error('非法捕获尺寸'));return;}
    pending.set(id,{resolve,reject,timeout,expectedBytes,owner,op,request:{...value}});
    updateWorkerState(owner,{type:'request'});
    try{proc.stdin.write(JSON.stringify({id,op,...value})+'\n',error=>{if(error)protocolFailure(owner,`捕获进程输入失败: ${error.message}`);});}
    catch(error){protocolFailure(owner,`捕获进程输入失败: ${error.message}`);}
  });
}
function productBase(){
  const source=state.source===CAPTURE_SOURCES.SCREEN&&state.rect
    ? CAPTURE_SOURCES.SCREEN
    : state.source==='image' ? CAPTURE_SOURCES.REFERENCE : CAPTURE_SOURCES.BARS;
  const comparisonMode=state.comparisonMode===COMPARISON_MODES.B?'B':'A';
  const lifecycle=state.running?LIFECYCLES.RUNNING:LIFECYCLES.PAUSED;
  return createProductState({
    lifecycle,source,comparisonMode,referenceId:comparisonMode==='B'?'active-reference':null,
    captureIntent:state.running?'running':'paused',rect:source===CAPTURE_SOURCES.SCREEN?state.rect:null,
    monitors:state.monitors,rate:state.rate,border:state.border,alwaysOnTop:state.alwaysOnTop!==false,generation,
  });
}
function syncProductState(event){
  try{
    const base=productBase();
    productState=transition(base,event);
    generation=productState.generation;
  }catch(error){
    // Keep legacy diagnostics usable while still exposing a validated contract.
    const base=productBase();
    productState=createProductState({...base,lifecycle:LIFECYCLES.ERROR,error:error.message,captureIntent:'paused'});
  }
}
function synchronizeSamplingVisibility(){
  const visible=hasVisibleChartConsumer()||diagnosticRun;
  if(lastSamplingConsumerVisible===visible)return;
  lastSamplingConsumerVisible=visible;
  if(visible)schedule(0);
  else{clearTimeout(timer);cadenceDeadline=0;cancelActiveFrame();}
}
function notify(){
  synchronizeSamplingVisibility();
  const detachedScopes=['histogram','vectorscope','waveform'].filter(id=>layoutState.windows[id]?.detached===true);
  syncPanelCompactControls(detachedScopes.length===3);
  state.captureProtectionWarning=Object.values(captureProtection).some(item=>item?.requested&&(!item.applied||!item.affinityVerified))?'Scope 捕获排除能力未验证；窗口内容仍可能进入采样':null;
  const autoPausedReason=!diagnosticRun&&state.running&&!hasVisibleChartConsumer()?'no-visible-chart-consumers':null;
  const scopeWindows=Object.fromEntries(['histogram','vectorscope','waveform'].map(id=>{const entry=layoutState.windows[id]||{};return[id,{detached:entry.detached===true,minimized:entry.minimized===true,visible:entry.visible===true,alwaysOnTop:entry.alwaysOnTop!==false}]}));
  const base={...state,captureProtection,captureProtectionWarning:state.captureProtectionWarning,autoPausedReason,generation,layoutMode:layoutState.mode,dock:layoutState.dock,detachedScopes,scopeWindows,referencePanelOpen,productLifecycle:productState.lifecycle,recoveryReason:productState.recoveryReason,productError:productState.error};
  sendToViewWindows('state',base);
  for(const id of ['histogram','vectorscope','waveform']){
    const window=viewWindows[id];
    if(window&&!window.isDestroyed())window.webContents.send('state',{...base,scopeWindow:{id,detached:layoutState.windows[id]?.detached===true,alwaysOnTop:layoutState.windows[id]?.alwaysOnTop!==false,minimized:layoutState.windows[id]?.minimized===true,mini:scopeMinis[id]&&!scopeMinis[id].isDestroyed()}});
    const mini=scopeMinis[id];
    if(mini&&!mini.isDestroyed())mini.webContents.send('state',{...base,scopeWindow:{id,detached:true,minimized:true,mini:true}});
  }
}
function change(){
  syncProductState({type:state.running?'RESUME':'PAUSE'});
  const currentFrameKey=JSON.stringify([state.source,state.rect,state.sampleWidth]);
  if(lastReferencePanelFrame&&lastReferencePanelFrameKey===currentFrameKey)lastReferencePanelFrame={...lastReferencePanelFrame,generation};
  else {lastReferencePanelFrame=null;lastReferencePanelFrameKey=null;}
  // Rate, border, and pause changes must not restart an identical init. Move its
  // commit token forward while the selected screen rectangle remains unchanged.
  if(dxgiInitPending&&state.source==='screen'&&sameRect(state.rect,dxgiInitPending.rect))dxgiInitPending.token=generation;
  clearTimeout(timer);cadenceDeadline=0;notify();if(!inFlight)schedule(0);
}
function beginDxgiInit(rect,token=generation){
  const initRect={...rect},existing=dxgiInitPending;
  if(existing&&existing.source==='screen'&&sameRect(existing.rect,initRect)){
    existing.token=token;
    return existing.promise;
  }
  if(!existing&&sameRect(dxgiInitializedRect,initRect))return Promise.resolve();
  const previous=existing?.promise;
  const context={token,source:'screen',rect:initRect,promise:null,succeeded:false};
  const run=async()=>{
    if(previous){try{await previous;}catch{}}
    try{
      const result=await callNative('init',initRect);
      context.succeeded=true;
      if(dxgiInitPending===context&&canCommitDxgiInit({token:context.token,generation,source:state.source,rect:state.rect,initRect:context.rect}))dxgiInitializedRect={...context.rect};
      return result;
    }catch(error){
      if(isDxgiRecoveryError(error))dxgiInitializedRect=null;
      throw error;
    }
  };
  context.promise=run().finally(()=>{
    const current=canCommitDxgiInit({token:context.token,generation,source:state.source,rect:state.rect,initRect:context.rect});
    const released=dxgiInitPending===context;
    if(released)dxgiInitPending=null;
    if(released&&state.running&&!inFlight&&(context.succeeded||!current))schedule(0);
  });
  dxgiInitPending=context;
  return context.promise;
}
let dxgiRecoveryRequired=false,screenRecoveryRequired=false,systemSuspended=false;
function invalidateDxgiInitialization(){
  dxgiInitializedRect=null;
  if(dxgiInitPending)dxgiInitPending=null;
}
function enterScreenRecovery(message){
  if(state.source!=='screen')return false;
  screenRecoveryRequired=true;
  if(captureBackend==='dxgi'){
    invalidateDxgiInitialization();
    dxgiRecoveryRequired=true;
  }
  state.running=false;
  state.message=message;
  clearTimeout(timer);
  clearOverlays();
  syncProductState({type:'CAPTURE_RECOVERY_REQUIRED',reason:message});
  notify();
  return true;
}
function handleDxgiRecovery(error,token){
  if(captureBackend!=='dxgi'||token!==generation||!isDxgiRecoveryError(error))return false;
  return enterScreenRecovery('DXGI 捕获设备状态已失效，请重新框选');
}
function relocateUnreachableWindows(){
  const displays=screen.getAllDisplays().map(display=>({
    id:String(display.id),
    primary:display.id===screen.getPrimaryDisplay().id,
    workArea:display.workArea,
    bounds:display.bounds,
  }));
  if(!displays.length)return false;
  let moved=false;
  const relocate=(id,window,minimumVisible=48)=>{
    if(!window||window.isDestroyed())return;
    const bounds=window.getBounds();
    const recoveryBounds=id.endsWith('-mini')?{...bounds,width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE}:bounds;
    let recovered;
    try{recovered=recoverWindowBounds(recoveryBounds,displays,recoveryBounds,minimumVisible);}catch{return;}
    if(bounds.x===recovered.x&&bounds.y===recovered.y&&bounds.width===recovered.width&&bounds.height===recovered.height)return;
    window.setBounds(recovered);
    if(id.endsWith('-mini')){
      const scopeId=id.slice(0,-5),entry=layoutState.windows[scopeId];
      if(entry)entry.miniBounds={...recovered,width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE};
    }else{
      const entry=layoutState.windows[id]||(layoutState.windows[id]={bounds:null,visible:false,alwaysOnTop:true,minimized:false,detached:false});
      entry.bounds={...recovered};
    }
    moved=true;
  };
  relocate('panel',panel);
  for(const id of ['histogram','vectorscope','waveform']){
    relocate(id,viewWindows[id]);
    relocate(`${id}-mini`,scopeMinis[id],16);
  }
  if(moved)persistLayoutState();
  return moved;
}
function handleDisplayTopologyChange(){
  relocateUnreachableWindows();
  repositionReferencePanel();
  return enterScreenRecovery('显示器配置发生变化，请重新框选');
}
function handlePowerSuspend(){
  systemSuspended=true;
  enterScreenRecovery('系统挂起，恢复后请重新框选');
}
function handlePowerResume(){
  if(!systemSuspended)return;
  systemSuspended=false;
  enterScreenRecovery('系统已恢复，请重新框选');
}
let nativeMetrics={cpu:0,memoryMB:0,lastCpuMs:0,lastAt:0}, metricsCache=[], metricsAt=0;
function updateNativeMetrics(helper){
  if(!helper)return;
  const now=performance.now(),cpuMs=Number(helper.helperCpuMs),memoryMB=Number(helper.helperWorkingSetMB);
  if(Number.isFinite(cpuMs)&&Number.isFinite(memoryMB)){
    const elapsed=now-nativeMetrics.lastAt;
    nativeMetrics.cpu=nativeMetrics.lastAt&&elapsed>0?Math.max(0,(cpuMs-nativeMetrics.lastCpuMs)/(elapsed*require('node:os').cpus().length)*100):0;
    nativeMetrics.memoryMB=memoryMB;nativeMetrics.lastCpuMs=cpuMs;nativeMetrics.lastAt=now;
  }
}
function metrics(){
  const now=performance.now();
  if(now-metricsAt>=1000||!metricsCache.length){
    metricsCache=app.getAppMetrics().map(p=>({type:p.type,cpu:p.cpu.percentCPUUsage,memoryMB:p.memory.workingSetSize/1024}));
    if(nativeMetrics.memoryMB)metricsCache.push({type:'native-helper',cpu:nativeMetrics.cpu,memoryMB:nativeMetrics.memoryMB});
    metricsAt=now;
  }
  return metricsCache;
}
function loadBenchmarkReference(){
  if(!benchmarkReferenceFileArg)return;
  const filePath=path.resolve(benchmarkReferenceFileArg);
  const image=nativeImage.createFromPath(filePath);
  if(image.isEmpty())throw new Error(`参考图无法解码: ${filePath}`);
  const size=image.getSize(),bytes=image.toBitmap();
  if(!size.width||!size.height||bytes.length!==size.width*size.height*4)throw new Error(`参考图尺寸或像素数据无效: ${filePath}`);
  benchmarkReferenceAnalysis=analyze({width:size.width,height:size.height,segments:[{x:0,y:0,width:size.width,height:size.height}],bytes,sampleWidth:320,includeRgba:false});
  benchmarkReferenceMeta={name:path.basename(filePath),path:filePath,width:size.width,height:size.height};
}
async function captureScreen(rect){
  const started=performance.now();
  if(screenRecoveryRequired){
    const error=new Error('屏幕捕获状态已失效，请重新框选');
    error.code='SCREEN_RESELECTION_REQUIRED';
    throw error;
  }
  if(captureBackend==='dxgi'){
    if(dxgiRecoveryRequired){
      const error=new Error('DXGI 捕获设备状态已失效，请重新框选');
      error.code='DXGI_RESELECTION_REQUIRED';
      throw error;
    }
    if(!sameRect(dxgiInitializedRect,rect))await beginDxgiInit(rect,generation);
    const result=await callNative('capture',{width:rect.width,height:rect.height});
    if(result.bytes.length!==rect.width*rect.height*4)throw new Error(`DXGI 捕获字节数 ${result.bytes.length} 与选区尺寸不一致`);
    const segments=intersectSegments(rect,monitors);
    if(!segments.length)throw new Error('选区没有有效屏幕像素');
    return{width:rect.width,height:rect.height,bytes:result.bytes,segments,monitors,captureMs:performance.now()-started,encodeMs:0,fresh:result.fresh!==false};
  }
  if(captureBackend==='gdi'){
    const includeMonitors=verifying||(!benchmarking&&captureSequence++%10===0);
    const result=await callNative('capture',{...rect,includeMonitors});
    const current=result.monitors?.length?result.monitors:monitors;
    if(JSON.stringify(current)!==JSON.stringify(monitors))throw new Error('显示器配置发生变化，请重新框选');
    const segments=intersectSegments(rect,current);
    if(!segments.length)throw new Error('选区没有有效屏幕像素');
    const finished=performance.now();
    if(result.bytes.length!==rect.width*rect.height*4)throw new Error(`捕获字节数 ${result.bytes.length} 与选区尺寸不一致`);
    return{width:rect.width,height:rect.height,bytes:result.bytes,segments,monitors,current,captureMs:finished-started,encodeMs:0,captureProfile:benchmarking?{monitorQueryMs:finished-started-(result.captureMs||0),sourcesMs:result.captureMs||0,bitmapAndCropMs:0}:undefined};
  }
  if(captureBackend!=='electron')throw new Error(`捕获后端未实现: ${captureBackend}`);
  const current=(await callNative('monitors')).monitors;
  const monitorsDone=performance.now();
  if(JSON.stringify(current)!==JSON.stringify(monitors))throw new Error('显示器配置发生变化，请重新框选');
  const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:Math.max(...monitors.map(m=>m.width)),height:Math.max(...monitors.map(m=>m.height))},fetchWindowIcons:false});
  const sourcesDone=performance.now();
  const bytes=Buffer.alloc(rect.width*rect.height*4),segments=[];
  for(const display of screen.getAllDisplays()){
    const center=screen.dipToScreenPoint({x:Math.round(display.bounds.x+display.bounds.width/2),y:Math.round(display.bounds.y+display.bounds.height/2)});
    const monitor=monitors.find(m=>center.x>=m.x&&center.x<m.x+m.width&&center.y>=m.y&&center.y<m.y+m.height);
    if(!monitor)throw new Error('显示器坐标映射失败');
    const [segment]=intersectSegments(rect,[monitor]);
    if(!segment)continue;
    const x=segment.x+rect.x,y=segment.y+rect.y,right=x+segment.width,bottom=y+segment.height;
    const source=sources.find(s=>s.display_id===String(display.id));
    if(!source)throw new Error('当前进程未取得可用屏幕图像。请在交互桌面启动原型后重试；原型不会用空图代替采样。');
    const size=source.thumbnail.getSize();
    if(size.width!==monitor.width||size.height!==monitor.height)throw new Error(`捕获分辨率 ${size.width}×${size.height} 与物理屏幕 ${monitor.width}×${monitor.height} 不一致`);
    const w=right-x,h=bottom-y;
    copyNativeImageCrop({thumbnail:source.thumbnail,sourceX:x-monitor.x,sourceY:y-monitor.y,width:w,height:h,target:bytes,targetX:x-rect.x,targetY:y-rect.y,targetWidth:rect.width});
    segments.push({...segment,width:w,height:h});
  }
  if(!segments.length)throw new Error('选区没有有效屏幕像素');
  const finished=performance.now();
  return{width:rect.width,height:rect.height,bytes,segments,monitors,captureMs:finished-started,encodeMs:0,captureProfile:{monitorQueryMs:monitorsDone-started,sourcesMs:sourcesDone-monitorsDone,bitmapAndCropMs:finished-sourcesDone}};
}
function hasVisibleChartConsumer(){
  const docked=['histogram','vectorscope','waveform'].some(id=>layoutState.windows[id]?.detached!==true);
  if(docked&&panel&&!panel.isDestroyed()&&panel.isVisible()&&!panel.isMinimized())return true;
  return ['histogram','vectorscope','waveform'].some(id=>{
    const window=viewWindows[id];
    return layoutState.windows[id]?.detached===true&&window&&!window.isDestroyed()&&window.isVisible()&&!window.isMinimized();
  });
}
let lastSamplingConsumerVisible=null;
function refreshSamplingVisibility(){notify();}
function canRender(){return hasVisibleChartConsumer()||diagnosticRun;}
function windowOverlapsRect(window,rect){
  if(!window||window.isDestroyed()||!window.isVisible()||!rect)return false;
  const bounds=screen.dipToScreenRect(window,window.getBounds());
  return bounds.x<rect.x+rect.width&&bounds.x+bounds.width>rect.x&&bounds.y<rect.y+rect.height&&bounds.y+bounds.height>rect.y;
}
function clearFrameAckTimer(){if(frameAckTimer!==null){clearTimeout(frameAckTimer);frameAckTimer=null;}}
function handleFrameAckTimeout(id){
  if(!activeFrame||activeFrame.id!==id)return;
  const staleGeneration=activeFrame.generation!==generation;
  clearFrameAckTimer();activeFrame=null;inFlight=false;
  if(staleGeneration){if(state.running&&!selecting)schedule(0);return;}
  state.message='图表渲染确认超时，采样已暂停';state.running=false;
  syncProductState({type:'FAIL',error:state.message});notify();
  if(benchmarking){console.error('Benchmark frame ACK timed out');app.exit(1);}
}
// Invalidate pending capture/analysis even if the product generation has not changed.
function cancelActiveFrame(){
  captureEpoch+=1;
  clearFrameAckTimer();
  activeFrame=null;
  inFlight=false;
}
function schedule(delay=1000/state.rate){
  clearTimeout(timer);
  if(dxgiInitPending||windowMoveGate.isBusy()||!state.running||selecting||!panel||panel.isDestroyed()||!canRender())return;
  cadenceDeadline=performance.now()+Math.max(0,delay);
  timer=setTimeout(capture,Math.max(0,cadenceDeadline-performance.now()));
}
function scheduleAt(deadline){
  clearTimeout(timer);
  if(dxgiInitPending||windowMoveGate.isBusy()||!state.running||selecting||!panel||panel.isDestroyed()||!canRender())return;
  cadenceDeadline=deadline;
  timer=setTimeout(capture,Math.max(0,cadenceDeadline-performance.now()));
}
// generation tracks capture-relevant state revisions; captureEpoch tracks cancellation.
// Check both after async work. frameId is assigned on delivery and matches the ACK.
async function capture(){
  if(inFlight)return;inFlight=true;
  const token=generation,epoch=captureEpoch,started=performance.now();
  try{
    let frame;
    if(state.source==='screen'){
      if(!state.rect)throw new Error('请先选择区域');
      frame=await captureScreen(state.rect);
      if(JSON.stringify(frame.monitors)!==JSON.stringify(monitors)){
        inFlight=false;
        handleDisplayTopologyChange();
        return;
      }
      if(frame.fresh===false){
        inFlight=false;
        const interval=1000/state.rate,base=cadenceDeadline||started;
        scheduleAt(base+interval);
        return;
      }
    }else if(state.source==='image'){
      if(!imageFrame)throw new Error('请先加载对照图');
      frame={...imageFrame,bytes:Buffer.from(imageFrame.bytes),captureMs:0,encodeMs:0};
    }else{
      const width=960,height=320,colors=[[255,255,255],[255,255,0],[0,255,255],[0,255,0],[255,0,255],[255,0,0],[0,0,255],[0,0,0]];
      const bytes=Buffer.alloc(width*height*4);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const [r,g,b]=colors[Math.floor(x/120)],i=(y*width+x)*4;
        bytes[i]=b;bytes[i+1]=g;bytes[i+2]=r;bytes[i+3]=255;
      }
      frame={width,height,bytes,segments:[{x:0,y:0,width,height}],captureMs:0,encodeMs:0};
    }
    if(token!==generation||epoch!==captureEpoch){inFlight=false;schedule(0);return;}
    const elapsed=performance.now()-started;
    const r=state.rect;
    const overlap=state.source==='screen'&&r&&visibleViewWindows().some(window=>windowOverlapsRect(window,r));
    const interval=previousFrame?started-previousFrame:0;previousFrame=started;
    const analysis=await analyzeFrame({...frame,sampleWidth:state.sampleWidth});
    if(token!==generation||epoch!==captureEpoch||!canRender()){inFlight=false;schedule(0);return;}
    const {bytes:_bytes,...frameMeta}=frame;
    const sentAt=performance.now(),id=++frameId;activeFrame={id,started,sentAt,generation:token};
    clearFrameAckTimer();frameAckTimer=setTimeout(()=>handleFrameAckTimeout(id),frameAckTimeoutMs);
    const payload={...frameMeta,...analysis,frameId:id,generation:token,sampleWidth:state.sampleWidth,roundTripMs:elapsed,actualRate:interval?1000/interval:0,overlap,metrics:metrics(),captureBackend,latencyTargets:frameTargetSnapshot()};
    if(state.source==='bars'||state.source==='image'||state.source==='screen'){
      lastReferencePanelFrame=payload;
      lastReferencePanelFrameKey=JSON.stringify([state.source,state.rect,state.sampleWidth]);
    }
    sendFrameToViewWindows(payload);
    // Wait for analysis/render acknowledgement. There is at most one frame in flight.
  }catch(error){
    inFlight=false;activeFrame=null;
    if(handleDxgiRecovery(error,token))return;
    if(!shouldApplyCaptureFailure(token,generation)){if(state.running)schedule(0);return;}
    state.message=error.message;state.running=false;syncProductState({type:'FAIL',error:error.message});notify();if(benchmarking){console.error('Benchmark capture failed:',error.message);app.exit(1);}
  }
}
// Electron reports getCursorScreenPoint() in DIP coordinates on Windows.
// Convert once at the boundary so selection state and monitor geometry stay in
// the physical desktop-pixel coordinate space used by native capture.
function physicalCursor(){return screen.dipToScreenPoint(screen.getCursorScreenPoint());}
function selectionPoint(point){
  if(point&&Number.isFinite(point.x)&&Number.isFinite(point.y))return screen.dipToScreenPoint({x:point.x,y:point.y});
  return physicalCursor();
}
function dragRect(){const p=pointerPhysical||physicalCursor();return{x:Math.min(anchor.x,p.x),y:Math.min(anchor.y,p.y),width:Math.abs(anchor.x-p.x),height:Math.abs(anchor.y-p.y)};}
function monitorAtPhysicalPoint(point){return monitors.find(m=>point.x>=m.x&&point.x<m.x+m.width&&point.y>=m.y&&point.y<m.y+m.height)||null;}
function selectionRect(){
  if(!anchor)return null;
  const rect=dragRect();
  if(rect.width===0&&rect.height===0){
    const monitor=monitorAtPhysicalPoint(anchor);
    return monitor?{x:monitor.x,y:monitor.y,width:monitor.width,height:monitor.height}:null;
  }
  return rect.width>0&&rect.height>0?rect:null;
}
function sendOverlay(rect){
  const activeMonitor=monitorAtPhysicalPoint(pointerPhysical||physicalCursor());
  for(const item of overlays)if(!item.window.isDestroyed())item.window.webContents.send('overlay',{
    monitor:item.monitor,rect,selecting,activeMonitor,overlayPresentation:presentOverlay({monitor:item.monitor,activeMonitor,rect,selecting}),
  });
}
function clearOverlays(){for(const item of overlays)item.window.destroy();overlays=[];}
function restorePanelFocus(){
  if(!panel||panel.isDestroyed())return;
  panel.setFocusable?.(true);
  panel.show?.();
  panel.focus?.();
}
function windowHandle(window){
  if(!window||window.isDestroyed())return null;
  try{return window.getNativeWindowHandle().readBigUInt64LE().toString();}catch{return null;}
}
function enforceWindowZOrder(id,window,topmost){
  if(!window||window.isDestroyed())return Promise.resolve(null);
  const desired=Boolean(topmost);
  // On Windows, Electron reorders floating-level windows behind the taskbar on activation.
  window.setAlwaysOnTop(desired,process.platform==='win32'?'pop-up-menu':'floating');
  const handle=windowHandle(window);
  if(!handle||!native?.stdin?.writable)return Promise.resolve({topmost:desired,noActivate:false});
  return callNative('zorder',{handle,topmost:desired}).then(result=>{
    if(result?.zorder?.topmost!==desired)throw new Error(`窗口置顶状态校验失败: ${id}`);
    return result;
  });
}
function enforceWindowDisplayAffinity(id,window,exclude=true){
  if(!window||window.isDestroyed())return Promise.resolve(null);
  const desired=Boolean(exclude),handle=windowHandle(window),entry={requested:desired,applied:false,affinityVerified:false,verifiedBehindContent:false,error:null};
  try{
    if(typeof window.setContentProtection!=='function')throw new Error('Electron setContentProtection is unavailable');
    window.setContentProtection(desired);entry.applied=true;
  }catch(error){entry.error=`setContentProtection: ${error.message}`;}
  if(!handle||!native?.stdin?.writable){entry.error=entry.error||'GetWindowDisplayAffinity query unavailable';captureProtection[id]=entry;notify();return Promise.resolve(entry);}
  return callNative('display-affinity',{handle,excludeFromCapture:desired}).then(result=>{
    entry.affinity=result?.displayAffinity?.affinity??null;
    entry.affinityVerified=result?.displayAffinity?.verified===true;
    if(!entry.affinityVerified&&!entry.error)entry.error='GetWindowDisplayAffinity did not confirm the requested value';
    captureProtection[id]=entry;notify();return entry;
  },error=>{entry.error=entry.error||`GetWindowDisplayAffinity: ${error.message}`;captureProtection[id]=entry;notify();return entry;});
}
function protectAndShowWindow(id,window){
  const revision=++scopeShowRevisions[id];
  const protection=scopeCaptureExclusionEnabled?enforceWindowDisplayAffinity(id,window,true):Promise.resolve(null);
  return protection.then(()=>{
    const entry=layoutState.windows[id];
    if(revision===scopeShowRevisions[id]&&entry?.detached===true&&entry.minimized!==true&&viewWindows[id]===window&&!window.isDestroyed()&&!diagnosticRun)window.showInactive();
    return window;
  });
}
function focusScopeWindow(window){
  if(!window||window.isDestroyed())return;
  window.focus();
  if(window.webContents.isLoadingMainFrame?.()===true){window.focusOnReady=true;return;}
  window.webContents.focus();
}
async function presentScopeMini(id,window,mini,revision){
  const valid=()=>scopeTransitionCurrent(id,revision,true,window,mini);
  if(!valid())return false;
  mini.handoffReady=false;
  const anchor=scopeMiniAnchors[id];
  if(anchor&&!await alignWindowElement(mini,'#mini-bar',anchor,valid)){
    if(valid())throw new Error('Scope 图标定位失败');
    return false;
  }
  if(!valid())return false;
  mini.anchorReady=true;rememberScopeMini(id,mini);persistLayoutState();
  if(diagnosticRun)return true;
  mini.showInactive();
  // A visible native window can precede its first compositor frame. Keep the
  // expanded Scope visible until the aligned mini has produced a painted frame.
  let frame;
  try{frame=await mini.webContents.capturePage();}
  catch(error){if(valid())throw error;return false;}
  if(!valid())return false;
  if(frame.isEmpty())throw new Error('Scope 图标绘制帧为空');
  window.hide();
  mini.handoffReady=true;
  if(mini.focusOnShow){mini.focus();mini.webContents.focus();mini.focusOnShow=false;}
  return true;
}
function failScopeMiniPresentation(id,window,mini,revision,error){
  if(scopeTransitionCurrent(id,revision,true,window,mini)){
    ++scopeShowRevisions[id];
    const entry=layoutState.windows[id];entry.minimized=false;entry.visible=window.isVisible();
    if(scopeMinis[id]===mini)scopeMinis[id]=null;
    mini.intentionalClose=true;mini.close();
    persistLayoutState();notify();
  }
  console.warn(`Scope 图标定位失败(${id}): ${error.message}`);
}
function createScopeMini(id,window){
  const entry=layoutState.windows[id];
  if(!entry||entry.detached!==true)return null;
  if(scopeMinis[id]&&!scopeMinis[id].isDestroyed())return scopeMinis[id];
  const miniBounds=recoverScopeMiniBounds(id,window);
  const mini=new BrowserWindow({...miniBounds,width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE,frame:false,transparent:true,resizable:false,movable:false,show:false,focusable:true,skipTaskbar:true,alwaysOnTop:true,backgroundColor:'#00000000',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  scopeMinis[id]=mini;
  mini.setMenuBarVisibility(false);
  if(scopeCaptureExclusionEnabled)void enforceWindowDisplayAffinity(`${id}-mini`,mini,true).catch(error=>console.warn(`Scope 浮动按钮捕获排除校验失败(${id}): ${error.message}`));
  void enforceWindowZOrder(`${id}-mini`,mini,true).catch(error=>console.warn(`Scope 浮动按钮置顶校验失败(${id}): ${error.message}`));
  mini.loadFile(path.join(__dirname,'scope-mini.html'),{query:{id}});
  mini.on('close',event=>{if(appQuitting||mini.intentionalClose||layoutState.windows[id]?.minimized!==true)return;dockScopeWindow(id,mini);});
  mini.webContents.once('did-finish-load',()=>{
    if(scopeCaptureExclusionEnabled)void enforceWindowDisplayAffinity(`${id}-mini`,mini,true).catch(error=>console.warn(`Scope 浮动按钮捕获排除校验失败(${id}): ${error.message}`));
    void enforceWindowZOrder(`${id}-mini`,mini,true).catch(error=>console.warn(`Scope 浮动按钮置顶校验失败(${id}): ${error.message}`));
    const revision=scopeShowRevisions[id];
    mini.loaded=true;
    mini.alignmentReady=presentScopeMini(id,window,mini,revision).catch(error=>failScopeMiniPresentation(id,window,mini,revision,error));
    if(!mini.isDestroyed())notify();
  });
  mini.on('closed',()=>{
    const wasCurrent=scopeMinis[id]===mini;
    if(wasCurrent)scopeMinis[id]=null;
    const current=layoutState.windows[id];
    if(!appQuitting&&wasCurrent&&!mini.intentionalClose&&current?.detached===true&&current.minimized===true){current.detached=false;current.visible=false;current.minimized=false;persistLayoutState();}
    notify();
  });
  return mini;
}
function recoverScopeMiniBounds(id,window){
  const entry=layoutState.windows[id];
  const bounds=window&&!window.isDestroyed()?window.getBounds():entry?.bounds;
  const fallback={x:Math.round(bounds?.x??120),y:Math.round(bounds?.y??120),width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE};
  const saved=entry?.miniBounds?{...entry.miniBounds,width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE}:null;
  return recoverWindowBounds(saved,screen.getAllDisplays().map(display=>({workArea:display.workArea,bounds:display.bounds})),fallback,16);
}
function scopeTransitionCurrent(id,revision,minimized,window,mini=null){
  const entry=layoutState.windows[id];
  return scopeShowRevisions[id]===revision&&entry?.detached===true&&entry.minimized===minimized&&viewWindows[id]===window&&window&&!window.isDestroyed()&&(!mini||(scopeMinis[id]===mini&&!mini.isDestroyed()));
}
async function scopeClientOrigin(window){
  const handle=windowHandle(window);
  if(handle&&native?.stdin?.writable){
    const result=await callNative('window-geometry',{handle});
    return result.windowGeometry.clientOrigin;
  }
  const content=window.getContentBounds?.()||window.getBounds();
  return screen.dipToScreenPoint?screen.dipToScreenPoint({x:content.x,y:content.y}):{x:content.x,y:content.y};
}
async function measureScopeElement(window,selector,reset=false){
  if(!window||window.isDestroyed())return null;
  const local=await window.webContents.executeJavaScript(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;${reset?"el.style.transform='';":''}const r=el.getBoundingClientRect();return{x:r.left,y:r.top,scale:devicePixelRatio};})()`);
  if(window.isDestroyed()||!local)return null;
  const origin=await scopeClientOrigin(window);
  return {local,origin,scale:local.scale,anchor:physicalAnchor(origin,local,local.scale)};
}
async function moveScopeClient(window,origin,valid){
  if(!valid()||window.isDestroyed())return false;
  const target={x:Math.round(origin.x),y:Math.round(origin.y)},handle=windowHandle(window);
  if(handle&&native?.stdin?.writable)await callNative('window-move',{handle,...target});
  else {
    const point=screen.screenToDipPoint?screen.screenToDipPoint(target):target;
    const bounds=window.getBounds(),content=window.getContentBounds?.()||bounds;
    window.setPosition(Math.round(point.x+bounds.x-content.x),Math.round(point.y+bounds.y-content.y));
  }
  return valid()&&!window.isDestroyed();
}
async function alignWindowElement(window,selector,anchor,valid){
  if(!anchor||!valid())return false;
  let measured=await measureScopeElement(window,selector,true);
  if(!valid()||!measured?.anchor)return false;
  // A move to another display can change DPR. Measure again after layout and
  // repeat once using the new scale before applying the fractional residual.
  for(let attempt=0;attempt<2;attempt++){
    const target={x:anchor.x-measured.local.x*measured.scale,y:anchor.y-measured.local.y*measured.scale};
    if(!await moveScopeClient(window,target,valid))return false;
    if(!valid())return false;
    await new Promise(resolve=>setTimeout(resolve,32));
    if(!valid())return false;
    const next=await measureScopeElement(window,selector);
    if(!valid()||!next?.anchor)return false;
    const changed=next.scale!==measured.scale;measured=next;
    if(!changed)break;
  }
  const residual=residualForAnchor(anchor,measured.anchor,measured.scale);
  if(!residual||!valid())return false;
  await window.webContents.executeJavaScript(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(el)el.style.transform='translate(${residual.x}px,${residual.y}px)';})()`);
  return valid();
}
function rememberScopeMini(id,mini){
  const entry=layoutState.windows[id];if(!entry||mini.isDestroyed())return;
  const bounds=mini.getBounds();entry.miniBounds={x:Math.round(bounds.x),y:Math.round(bounds.y),width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE};
}
function dockScopeWindow(id,closingMini=null){
  ++scopeShowRevisions[id];
  const entry=layoutState.windows[id];if(entry){entry.detached=false;entry.visible=false;entry.minimized=false;}
  const chart=viewWindows[id];if(chart&&!chart.isDestroyed())chart.hide();
  const mini=scopeMinis[id];if(mini&&mini!==closingMini&&!mini.isDestroyed())mini.close();
  normalizeLayoutMode();
  persistLayoutState();notify();
}
function normalizeLayoutMode(){
  if(layoutState.mode===LAYOUT_MODES.SPLIT&&!['histogram','vectorscope','waveform'].some(id=>layoutState.windows[id]?.detached===true))layoutState.mode=LAYOUT_MODES.COMBINED;
}
function showScopeMiniMenu(id,mini,locale){const i18n=createI18n(locale);Menu.buildFromTemplate([{label:i18n.t('action.restoreScope'),click:()=>restoreScopeWindow(id)},{label:i18n.t('action.attachScope'),click:()=>dockScopeWindow(id)}]).popup({window:mini});}
async function alignScopeWindowToMini(id,window,revision){
  const mini=scopeMinis[id];
  const valid=()=>scopeTransitionCurrent(id,revision,false,window,mini);
  if(!valid())return false;
  if(!mini)return true;
  let anchor=scopeMiniAnchors[id];
  if(mini?.loaded&&mini.anchorReady){
    const measured=await measureScopeElement(mini,'#mini-bar');
    if(!valid())return false;
    if(measured?.anchor)anchor=measured.anchor;
  }
  if(anchor&&!await alignWindowElement(window,`[data-scope-icon="${id}"]`,anchor,valid))return false;
  return valid();
}
function restoreScopeWindow(id,focus=false){
  const entry=layoutState.windows[id];
  if(!entry||entry.detached!==true)return false;
  ++scopeShowRevisions[id];
  const scopeWindow=viewWindows[id];
  entry.minimized=false;entry.visible=true;
  const creating=!scopeWindow||scopeWindow.isDestroyed();
  const restored=creating?createChartWindow(id,primaryDisplayInfo()):scopeWindow;
  if(creating)restored.scopeNeedsFirstShow=true;
  const mini=scopeMinis[id];
  const revision=scopeShowRevisions[id];
  const valid=()=>scopeTransitionCurrent(id,revision,false,restored);
  restored.scopeRestoreReady=(async()=>{
    if(scopeCaptureExclusionEnabled)await enforceWindowDisplayAffinity(id,restored,true);
    if(!valid())return;
    if(restored.webContents.isLoadingMainFrame?.())await new Promise(resolve=>restored.webContents.once('did-finish-load',resolve));
    if(!valid())return;
    if(restored.scopeNeedsFirstShow){
      restored.setOpacity?.(0);restored.showInactive();
      await restored.webContents.executeJavaScript('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))');
      if(!valid())return;
    }
    if(!valid()||!await alignScopeWindowToMini(id,restored,revision)||!valid())return;
    if(mini&&!mini.isDestroyed()){
      mini.intentionalClose=true;
      if(scopeMinis[id]===mini)scopeMinis[id]=null;
      mini.close();
    }
    entry.bounds=restored.getBounds();
    if(!diagnosticRun)restored.showInactive();
    if(restored.scopeNeedsFirstShow){restored.setOpacity?.(1);restored.scopeNeedsFirstShow=false;}
    if(focus)focusScopeWindow(restored);
    await enforceWindowZOrder(id,restored,entry.alwaysOnTop!==false);
    if(valid())persistLayoutState();
  })().catch(error=>{
    if(restored.scopeNeedsFirstShow&&!restored.isDestroyed())restored.setOpacity?.(1);
    console.warn(`Scope 恢复失败(${id}): ${error.message}`);
  });
  persistLayoutState();notify();return true;
}
function primaryDisplayInfo(){
  const displays=screen.getAllDisplays().map(display=>({id:String(display.id),primary:display.id===screen.getPrimaryDisplay().id,workArea:display.workArea,bounds:display.bounds}));
  const primary=displays.find(display=>display.primary)||displays[0];
  return {...primary,all:displays};
}
function restoreDetachedScopes(){
  const detachedIds=['histogram','vectorscope','waveform'].filter(id=>layoutState.windows[id]?.detached===true);
  if(!detachedIds.length)return;
  const primary=primaryDisplayInfo();
  for(const id of detachedIds){
    const existing=viewWindows[id]&&!viewWindows[id].isDestroyed()?viewWindows[id]:null;
    const window=existing||createChartWindow(id,primary);
    const entry=layoutState.windows[id];
    if(existing&&entry.bounds){
      const current=window.getBounds(),recovered=recoverWindowBounds(entry.bounds,primary.all,current);
      if(['x','y','width','height'].some(key=>recovered[key]!==current[key]))window.setBounds(recovered);
    }
    void enforceWindowZOrder(id,window,layoutState.windows[id]?.alwaysOnTop!==false).catch(error=>console.warn(`Scope 置顶校验失败(${id}): ${error.message}`));
    if(entry.minimized===true){
      let mini=scopeMinis[id];
      if(!mini||mini.isDestroyed())mini=createScopeMini(id,window);
      else {void enforceWindowZOrder(`${id}-mini`,mini,true).catch(error=>console.warn(`Scope 浮动按钮置顶校验失败(${id}): ${error.message}`));if(mini.anchorReady&&!mini.isVisible()&&!diagnosticRun)mini.showInactive();}
      window.hide();
    }
        else void protectAndShowWindow(id,window).catch(error=>console.warn(`Scope 捕获排除校验失败(${id}): ${error.message}`));
  }
}
function makeOverlays(){
  clearOverlays();
  for(const display of screen.getAllDisplays()){
    const center=screen.dipToScreenPoint({x:Math.round(display.bounds.x+display.bounds.width/2),y:Math.round(display.bounds.y+display.bounds.height/2)});
    const monitor=monitors.find(m=>center.x>=m.x&&center.x<m.x+m.width&&center.y>=m.y&&center.y<m.y+m.height);
    if(!monitor)continue;
    const window=new BrowserWindow({...display.bounds,frame:false,transparent:true,hasShadow:false,resizable:false,movable:false,skipTaskbar:true,alwaysOnTop:true,focusable:selecting,show:false,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false}});
    window.setAlwaysOnTop(true,'screen-saver');window.setIgnoreMouseEvents(!selecting,{forward:true});
    overlays.push({window,monitor});
    window.loadFile(path.join(__dirname,'overlay.html'));
    window.webContents.once('did-finish-load',async()=>{
      try{
        await callNative('position',{...monitor,handle:window.getNativeWindowHandle().readBigUInt64LE().toString()});
        if(window.isDestroyed())return;
        if(selecting){window.setFocusable?.(true);window.show();}
        else {window.setFocusable?.(false);window.showInactive();}
        sendOverlay(selecting&&anchor?selectionRect():state.rect);if(selecting)window.focus();
      }catch(error){state.running=false;state.message=error.message;syncProductState({type:'FAIL',error:error.message});notify();}
    });
  }
}
async function select(){
  selecting=true;anchor=null;pointerPhysical=physicalCursor();syncProductState({type:'PAUSE'});clearTimeout(timer);notify();
  const result=await callNative('monitors');monitors=result.monitors;state.monitors=monitors;
  makeOverlays();
}
function endSelection(cancel){
  const rect=!cancel?selectionRect():null;
  selecting=false;anchor=null;pointerPhysical=null;clearInterval(selectionTimer);clearOverlays();
  if(!cancel&&rect&&rect.width>0&&rect.height>0){
    screenRecoveryRequired=false;
    state.rect={...rect};state.source='screen';state.running=screenRunningIntent;comparisonMode='A';state.comparisonMode='A';state.message=`SDR · ${captureBackend==='dxgi'?'DXGI 实验后端':captureBackend==='gdi'?'GDI 候选':'Electron'} · 原始物理分辨率`;
    if(captureBackend==='dxgi'){
      dxgiRecoveryRequired=false;
      const initToken=generation+1,initPromise=beginDxgiInit(state.rect,initToken),initContext=dxgiInitPending;
      initPromise.catch(error=>{
        if(!initContext||initContext.token!==generation||state.source!==initContext.source||!sameRect(state.rect,initContext.rect))return;
        if(isDxgiRecoveryError(error))dxgiRecoveryRequired=true;
        state.message=`DXGI 初始化失败: ${error.message}`;state.running=false;syncProductState({type:'FAIL',error:error.message});notify();
      });
    }
  }
  if(state.source==='screen'&&state.border)makeOverlays();
  change();
  restorePanelFocus();
}
function adjustScreenSelection(requested){
  if(state.source!=='screen'||!state.rect)throw new Error('当前没有屏幕选区');
  const rect=adjustSelectionRect(state.rect,requested,state.monitors);
  if(sameSelectionRect(rect,state.rect))return {changed:false,rect:{...state.rect},generation,source:state.source,running:state.running};
  state.rect={...rect};
  cancelActiveFrame();
  screenRecoveryRequired=false;
  dxgiRecoveryRequired=false;
  invalidateDxgiInitialization();
  let initPromise=null,initContext=null;
  if(captureBackend==='dxgi'){
    const initToken=generation+1;
    initPromise=beginDxgiInit(state.rect,initToken);
    initContext=dxgiInitPending;
  }
  change();
  if(initPromise){
    initPromise.catch(error=>{
      if(!initContext||initContext.token!==generation||state.source!==initContext.source||!sameRect(state.rect,initContext.rect))return;
      if(isDxgiRecoveryError(error))dxgiRecoveryRequired=true;
      state.message=`DXGI 初始化失败: ${error.message}`;state.running=false;syncProductState({type:'FAIL',error:error.message});notify();
    });
  }
  if(state.source==='screen'&&state.border)makeOverlays();
  return {changed:true,rect:{...state.rect},generation,source:state.source,running:state.running};
}
async function retryCapture(){
  if(state.source!=='screen'||!state.rect)throw new Error('当前没有屏幕选区');
  clearTimeout(timer);cancelActiveFrame();screenRecoveryRequired=false;dxgiRecoveryRequired=false;invalidateDxgiInitialization();
  state.running=true;screenRunningIntent=true;state.message=`SDR · ${captureBackend==='dxgi'?'DXGI 实验后端':captureBackend==='gdi'?'GDI 候选':'Electron'} · 原始物理分辨率`;
  syncProductState({type:'RESUME'});notify();
  if(captureBackend==='dxgi')await beginDxgiInit(state.rect,generation);
  schedule(0);
  return {retried:true,rect:{...state.rect},generation};
}
ipcMain.on('selection',(event,action,point)=>{
  if(!selecting||!overlays.some(x=>x.window.webContents===event.sender))return;
  if(action==='down'){pointerPhysical=selectionPoint(point);anchor={...pointerPhysical};sendOverlay(selectionRect());selectionTimer=setInterval(()=>sendOverlay(selectionRect()),16);}
  if(action==='move'){pointerPhysical=selectionPoint(point);sendOverlay(anchor?selectionRect():null);}
  if(action==='hover'){pointerPhysical=selectionPoint(point);sendOverlay(anchor?selectionRect():null);}
  if(action==='up'){pointerPhysical=selectionPoint(point);endSelection(false);}
  if(action==='cancel')endSelection(true);
});

const chartWindowTitles={histogram:'屏幕示波器 · 直方图',vectorscope:'屏幕示波器 · 矢量示波器',waveform:'屏幕示波器 · 波形图'};
const localizedChartWindowTitles=String(app.getLocale?.()||'').toLowerCase().startsWith('zh')?chartWindowTitles:{histogram:'Screen Scopes · Histogram',vectorscope:'Screen Scopes · Vectorscope',waveform:'Screen Scopes · Waveform'};
function trackWindowLayout(id,window){
  if(!window||window.isDestroyed())return;
  const entry=layoutState.windows[id]||(layoutState.windows[id]={bounds:null,visible:true,alwaysOnTop:true,minimized:false});
  // Observed OS state can change transiently; only explicit commands change pin intent.
  if(id==='panel'&&window.isMinimized()){entry.visible=window.isVisible();return;}
  const bounds=window.getBounds();
  if(id==='panel'&&panelCompactControls){
    panelExpandedBounds={...(panelExpandedBounds||entry.expandedBounds||bounds),x:bounds.x,y:bounds.y};
    entry.expandedBounds={...panelExpandedBounds};
    entry.bounds={...entry.expandedBounds};
  }else{
    entry.bounds=bounds;
    if(id==='panel')entry.expandedBounds={...bounds};
  }
  entry.visible=window.isVisible();
}
function chooseCurrentReferencePanelBounds(mainBounds){
  const displays=screen.getAllDisplays().map(display=>({id:String(display.id),workArea:display.workArea,bounds:display.bounds}));
  return chooseReferencePanelBounds(mainBounds,displays,{width:360,minWidth:280,minHeight:220,gap:8,mode:panel?.isMaximized()? 'floating':undefined});
}
function clearPanelDragPrediction(){panelDragPredicting=false;panelDragAnchor=null;}
function followReferencePanelToMain(mainBounds){
  if(!panelDragAnchor||!referencePanelWindow||referencePanelWindow.isDestroyed())return;
  const reference=panelDragAnchor.reference;
  referencePanelWindow.setBounds({...reference,x:Math.round(reference.x+mainBounds.x-panelDragAnchor.main.x),y:Math.round(reference.y+mainBounds.y-panelDragAnchor.main.y)});
}
function repositionReferencePanel(){
  if(!panel||panel.isDestroyed()||!referencePanelWindow||referencePanelWindow.isDestroyed())return {ok:false,reason:'window-unavailable'};
  const placement=chooseCurrentReferencePanelBounds(panel.getBounds());
  if(!placement.ok){referencePanelWindow.hide();return placement;}
  const current=referencePanelWindow.getBounds(),next=placement.bounds;
  if(current.x!==next.x||current.y!==next.y||current.width!==next.width||current.height!==next.height)referencePanelWindow.setBounds(next);
  if(referencePanelOpen&&panel.isVisible()&&!panel.isMinimized()){
    if(!referencePanelWindow.isVisible())referencePanelWindow.showInactive();
  }
  return placement;
}
function enforceReferencePanelZOrder(window=referencePanelWindow){
  void enforceWindowZOrder('reference',window,state.alwaysOnTop).catch(error=>{if(!appQuitting)console.warn(`参考面板置顶校验失败: ${error.message}`);});
}
function hideReferencePanel({preserveIntent=false}={}){
  if(!preserveIntent)referencePanelOpen=false;
  if(referencePanelWindow&&!referencePanelWindow.isDestroyed())referencePanelWindow.hide();
  notify();
}
function createReferencePanelWindow(){
  if(referencePanelWindow&&!referencePanelWindow.isDestroyed())return referencePanelWindow;
  const mainBounds=panel.getBounds();
  const placement=chooseCurrentReferencePanelBounds(mainBounds);
  if(!placement.ok)return placement;
  const window=new BrowserWindow({...placement.bounds,minWidth:280,minHeight:220,frame:false,show:false,alwaysOnTop:state.alwaysOnTop,backgroundColor:'#101519',title:'参考面板',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false}});
  referencePanelWindow=window;
  enforceReferencePanelZOrder(window);
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.on('close',event=>{if(appQuitting)return;event.preventDefault();hideReferencePanel();});
  window.on('closed',()=>{if(referencePanelWindow===window)referencePanelWindow=null;});
  window.on('show',()=>enforceReferencePanelZOrder(window));
  window.on('restore',()=>enforceReferencePanelZOrder(window));
  window.loadFile(path.join(__dirname,'index.html'),{query:{utility:'reference'}});
  window.webContents.once('did-finish-load',()=>{
    if(window.isDestroyed())return;
    notify();sendReferenceGroup(window);
    if(lastReferencePanelFrame?.generation===generation)window.webContents.send('frame',lastReferencePanelFrame);
    if(referencePanelOpen&&panel.isVisible()&&!panel.isMinimized()){const placement=repositionReferencePanel();if(placement.ok)window.showInactive();}
  });
  return {ok:true,loading:true};
}
function openReferencePanel(){
  referencePanelOpen=true;
  const created=createReferencePanelWindow();
  if(created?.ok===false){referencePanelOpen=false;notify();return created;}
  const placement=repositionReferencePanel();
  if(!placement.ok){referencePanelOpen=false;notify();return placement;}
  if(referencePanelWindow.webContents.isLoading())notify();
  else {sendReferenceGroup(referencePanelWindow);if(lastReferencePanelFrame?.generation===generation)referencePanelWindow.webContents.send('frame',lastReferencePanelFrame);referencePanelWindow.showInactive();notify();}
  return {ok:true,open:true,bounds:placement.bounds};
}
function syncPanelCompactControls(compact,force=false){
  if(!panel||panel.isDestroyed())return;
  if(compact===panelCompactControls&&!force)return;
  const applyExpandedBounds=()=>{
    const expanded=panelExpandedBounds||layoutState.windows.panel?.expandedBounds;
    if(!expanded)return;
    const displays=screen.getAllDisplays().map(display=>({workArea:display.workArea,bounds:display.bounds}));
    const recovered=recoverWindowBounds({...expanded,width:Math.max(640,expanded.width),height:Math.max(500,expanded.height)},displays,panel.getBounds());
    panel.setBounds(recovered);layoutState.windows.panel.bounds={...recovered};layoutState.windows.panel.expandedBounds={...recovered};
  };
  if(compact!==panelCompactControls){
  if(compact){
    panelExpandedBounds={...(layoutState.windows.panel?.expandedBounds||panel.getBounds())};
    const entry=layoutState.windows.panel||(layoutState.windows.panel={bounds:{...panelExpandedBounds},visible:true,alwaysOnTop:true,minimized:false,detached:false});
    entry.expandedBounds={...panelExpandedBounds};entry.bounds={...panelExpandedBounds};
    panelCompactControls=true;panel.setMinimumSize(640,160);
    if(!panel.isMinimized())panel.setBounds({...panelExpandedBounds,...DEFAULT_WINDOW_SIZES.compactPanel});
  }else{
    panelCompactControls=false;panel.setMinimumSize(640,500);
    const expanded=panelExpandedBounds||layoutState.windows.panel?.expandedBounds;
    if(expanded){
      if(!panel.isMinimized())applyExpandedBounds();
    }
    panelExpandedBounds=null;
  }
  }
  if(compact===panelCompactControls&&panel.isMinimized())return;
  if(force&&compact){panel.setMinimumSize(640,160);panel.setBounds({...(panelExpandedBounds||layoutState.windows.panel?.expandedBounds||panel.getBounds()),...DEFAULT_WINDOW_SIZES.compactPanel});}
  else if(force&&!compact){panel.setMinimumSize(640,500);applyExpandedBounds();}
  persistLayoutState();
}
function handlePanelRestore(){syncPanelCompactControls(panelCompactControls,true);change();}
function captureLayoutState(){
  for(const id of WINDOW_IDS)if(viewWindows[id]&&!viewWindows[id].isDestroyed())trackWindowLayout(id,viewWindows[id]);
  return layoutState;
}
function persistLayoutState(){
  try{
    fs.mkdirSync(path.dirname(layoutPath),{recursive:true});
    fs.writeFileSync(layoutPath,serializeLayout(captureLayoutState()),'utf8');
  }catch(error){console.warn(`布局保存失败: ${error.message}`);}
}
function bindViewWindowEvents(id,window){
  windowStateTrace?.attach(id,window,()=>id==='panel'?state.alwaysOnTop:layoutState.windows[id]?.alwaysOnTop!==false);
  if(id==='panel')window.on('will-move',(_event,newBounds)=>{
    if(!referencePanelOpen||window.isMaximized()||!referencePanelWindow||referencePanelWindow.isDestroyed())return;
    if(!panelDragAnchor)panelDragAnchor={main:window.getBounds(),reference:referencePanelWindow.getBounds()};
    panelDragPredicting=true;
    referencePanelWindow.setBounds({...panelDragAnchor.reference,x:Math.round(newBounds.x+panelDragAnchor.reference.x-panelDragAnchor.main.x),y:Math.round(newBounds.y+panelDragAnchor.reference.y-panelDragAnchor.main.y)});
  });
  window.on('move',()=>{
    trackWindowLayout(id,window);windowMoveGate.begin();
    if(id==='panel'){
      if(panelDragPredicting)followReferencePanelToMain(window.getBounds());
      else if(!window.isMaximized())repositionReferencePanel();
    }
  });
  if(id==='panel')window.on('moved',()=>{
    const wasDragging=panelDragPredicting;
    clearPanelDragPrediction();
    if(referencePanelOpen&&!window.isMaximized())repositionReferencePanel();
    else if(wasDragging&&referencePanelOpen)repositionReferencePanel();
  });
  for(const event of ['resize','hide','always-on-top-changed'])window.on(event,()=>{
    trackWindowLayout(id,window);
    if(id==='panel'&&event==='resize'){
      if(panelDragPredicting)followReferencePanelToMain(window.getBounds());
      else if(!window.isMaximized())repositionReferencePanel();
    }
    if(id==='panel'&&event==='hide')clearPanelDragPrediction();
  });
  for(const event of ['show','hide','minimize','restore'])window.on(event,()=>refreshSamplingVisibility());
  window.on('show',()=>{trackWindowLayout(id,window);if(id==='panel'&&referencePanelOpen)repositionReferencePanel();void enforceWindowZOrder(id,window,id==='panel'?state.alwaysOnTop:layoutState.windows[id]?.alwaysOnTop!==false).catch(error=>console.warn(`窗口置顶校验失败(${id}): ${error.message}`));});
  if(id==='panel'){
    window.on('hide',()=>hideReferencePanel({preserveIntent:true}));
    for(const event of ['maximize','unmaximize'])window.on(event,()=>{
      clearPanelDragPrediction();
      if(referencePanelOpen){repositionReferencePanel();enforceReferencePanelZOrder(referencePanelWindow);}
    });
  }
  window.on('restore',()=>{if(id!=='panel')trackWindowLayout(id,window);if(id==='panel'&&referencePanelOpen)repositionReferencePanel();if(id!=='panel'&&scopeCaptureExclusionEnabled)void enforceWindowDisplayAffinity(id,window,true);void enforceWindowZOrder(id,window,id==='panel'?state.alwaysOnTop:layoutState.windows[id]?.alwaysOnTop!==false).catch(error=>console.warn(`窗口置顶校验失败(${id}): ${error.message}`));});
  if(id!=='panel')window.on('close',event=>{
    const entry=layoutState.windows[id];
    if(appQuitting||entry?.detached!==true)return;
    event.preventDefault();
    dockScopeWindow(id);
  });
  window.on('closed',()=>{
    if(viewWindows[id]===window)viewWindows[id]=null;
    const entry=layoutState.windows[id];if(entry){entry.visible=false;if(id!=='panel'&&!appQuitting){entry.detached=false;++scopeShowRevisions[id];}}
    if(layoutState.mode===LAYOUT_MODES.SPLIT&&id!=='panel')persistLayoutState();
  });
}
function createChartWindow(id,displayInfo){
  const fallback={x:displayInfo.workArea.x+80+(id==='histogram'?0:id==='vectorscope'?40:80),y:displayInfo.workArea.y+80+(id==='histogram'?0:id==='vectorscope'?40:80),...DEFAULT_WINDOW_SIZES[id]};
  const bounds=recoverWindowBounds(layoutState.windows[id]?.bounds,displayInfo.all,fallback);
  const window=new BrowserWindow({
    ...bounds,minWidth:320,minHeight:240,show:false,frame:false,resizable:true,alwaysOnTop:layoutState.windows[id]?.alwaysOnTop!==false,
    backgroundColor:'#101519',title:chartWindowTitles[id],webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false}
  });
  window.setTitle?.(localizedChartWindowTitles[id]);
  window.setMenuBarVisibility(false);void enforceWindowZOrder(id,window,layoutState.windows[id]?.alwaysOnTop!==false).catch(error=>console.warn(`Scope 置顶校验失败(${id}): ${error.message}`));window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  viewWindows[id]=window;bindViewWindowEvents(id,window);
  window.loadFile(path.join(__dirname,'index.html'),{query:{view:id}});
  window.webContents.once('did-finish-load',()=>{notify();sendReferenceGroup(window);if(benchmarkReferenceAnalysis)window.webContents.send('reference-seed',{...benchmarkReferenceMeta,analysis:benchmarkReferenceAnalysis});if(window.focusOnReady){window.focusOnReady=false;const current=layoutState.windows[id];if(!diagnosticRun&&current?.detached===true&&current.minimized!==true&&viewWindows[id]===window&&!window.isDestroyed()&&window.isVisible())focusScopeWindow(window);}schedule(0);});
  return window;
}
function setLayoutMode(mode,{preserveDetached=false}={}){
  if(!Object.values(LAYOUT_MODES).includes(mode))throw new Error('布局模式无效');
  if(preserveDetached){
    if(mode!==layoutState.mode)throw new Error('保留布局状态时模式必须与载入布局一致');
    // Keep the loaded per-Scope detached/minimized state without recomputing visibility.
    layoutState=deserializeLayout(layoutState);
  }else layoutState=applyLayoutMode(layoutState,mode);
  for(const id of ['histogram','vectorscope','waveform'])if(!(layoutState.windows[id]?.detached===true&&layoutState.windows[id]?.minimized===true)&&scopeMinis[id]&&!scopeMinis[id].isDestroyed())scopeMinis[id].close();
  normalizeLayoutMode();
  if(mode===LAYOUT_MODES.COMBINED){
    for(const id of ['histogram','vectorscope','waveform'])if(layoutState.windows[id]?.detached!==true){const window=viewWindows[id];if(window&&!window.isDestroyed())window.hide();}
    restoreDetachedScopes();
    if(panel&&!panel.isDestroyed()){panel.show?.();panel.focus?.();}
  }else{
    if(panel&&!panel.isDestroyed())panel.show?.();
    for(const id of ['histogram','vectorscope','waveform'])if(layoutState.windows[id]?.detached!==true){const window=viewWindows[id];if(window&&!window.isDestroyed())window.hide();}
    restoreDetachedScopes();
  }
  persistLayoutState();notify();schedule(0);
}
function relocatePanelOutsideSelection(){
  if(!panel||panel.isDestroyed()||!state.rect)return {moved:false,reason:'no-selection'};
  const current=panel.getBounds(), candidates=[];
  for(const display of screen.getAllDisplays()){
    const area=display.workArea||display.bounds;if(!area)continue;
    if(current.width>area.width||current.height>area.height)continue;
    const margin=16;
    for(const [x,y] of [[area.x+margin,area.y+margin],[area.x+area.width-current.width-margin,area.y+margin],[area.x+margin,area.y+area.height-current.height-margin],[area.x+area.width-current.width-margin,area.y+area.height-current.height-margin]]) candidates.push({x:Math.round(x),y:Math.round(y),width:current.width,height:current.height});
  }
  const clear=candidates.find(candidate=>{
    const physical=screen.dipToScreenRect(panel,candidate);
    return !(physical.x<state.rect.x+state.rect.width&&physical.x+physical.width>state.rect.x&&physical.y<state.rect.y+state.rect.height&&physical.y+physical.height>state.rect.y);
  });
  if(!clear)return {moved:false,reason:'no-clear-work-area'};
  panel.setBounds(clear);trackWindowLayout('panel',panel);persistLayoutState();return {moved:true,bounds:clear};
}
ipcMain.handle('command',async(event,action,value)=>{
  const senderIsView=Object.values(viewWindows).some(window=>window&&!window.isDestroyed()&&window.webContents===event.sender);
  const senderIsReference=referencePanelWindow&&!referencePanelWindow.isDestroyed()&&referencePanelWindow.webContents===event.sender;
  const senderMiniId=Object.entries(scopeMinis).find(([,window])=>window&&!window.isDestroyed()&&window.webContents===event.sender)?.[0]||null;
  if(!senderIsView&&!senderIsReference&&!senderMiniId)return;
  const senderWindow=BrowserWindow.fromWebContents
    ? BrowserWindow.fromWebContents(event.sender)
    : Object.values(viewWindows).find(window=>window&&!window.isDestroyed()&&window.webContents===event.sender);
  if(action==='scope-restore'){
    const id=String(value?.id||senderMiniId||'');
    if(!['histogram','vectorscope','waveform'].includes(id))throw new Error('Scope 无效');
    restoreScopeWindow(id,value?.focus===true);return {id,minimized:false};
  }
  if(action==='scope-focus'){
    const id=String(value?.id||'');
    if(!['histogram','vectorscope','waveform'].includes(id))throw new Error('Scope 无效');
    const entry=layoutState.windows[id],scopeWindow=viewWindows[id];
    if(!entry||entry.detached!==true)throw new Error('Scope 尚未弹出');
    if(entry.minimized===true){restoreScopeWindow(id,true);return {id,restored:true};}
    if(scopeWindow&&!scopeWindow.isDestroyed())focusScopeWindow(scopeWindow);
    return {id,focused:Boolean(scopeWindow&&!scopeWindow.isDestroyed())};
  }
  if(action==='scope-minimize'){
    const id=String(value?.id||'');
    if(!['histogram','vectorscope','waveform'].includes(id))throw new Error('Scope 无效');
    const entry=layoutState.windows[id];const scopeWindow=viewWindows[id];
    if(!entry||entry.detached!==true||!scopeWindow||scopeWindow.isDestroyed())throw new Error('Scope 尚未弹出');
    const focus=value?.focus===true;
    const revision=++scopeShowRevisions[id];
    entry.bounds=scopeWindow.getBounds();entry.visible=false;entry.minimized=true;
    const valid=()=>scopeTransitionCurrent(id,revision,true,scopeWindow);
    let measured;
    try{
      measured=await measureScopeElement(scopeWindow,`[data-scope-icon="${id}"]`);
      if(valid()&&!measured?.anchor)throw new Error('Scope 图标位置不可用');
    }catch(error){
      if(valid()){entry.visible=scopeWindow.isVisible();entry.minimized=false;persistLayoutState();notify();}
      throw error;
    }
    if(!valid())return {id,minimized:entry.minimized};
    scopeMiniAnchors[id]=measured.anchor;
    const mini=createScopeMini(id,scopeWindow);
    if(focus&&mini)mini.focusOnShow=true;
    if(mini?.loaded)mini.alignmentReady=presentScopeMini(id,scopeWindow,mini,revision).catch(error=>failScopeMiniPresentation(id,scopeWindow,mini,revision,error));
    persistLayoutState();notify();return {id,minimized:true};
  }
  if(action==='scope-mini-move'){
    if(!senderMiniId)throw new Error('Scope 图标窗口无效');
    const mini=scopeMinis[senderMiniId],x=Number(value?.x),y=Number(value?.y);
    if(!mini||mini.isDestroyed()||!Number.isSafeInteger(x)||!Number.isSafeInteger(y))throw new Error('Scope 图标位置无效');
    if(!mini.handoffReady)await mini.alignmentReady;
    if(!mini.handoffReady||mini.isDestroyed()||scopeMinis[senderMiniId]!==mini||layoutState.windows[senderMiniId]?.minimized!==true)return {id:senderMiniId,moved:false};
    const id=senderMiniId,window=viewWindows[id],revision=++scopeShowRevisions[id],valid=()=>scopeTransitionCurrent(id,revision,true,window,mini);
    if(!valid())return {id,moved:false};
    const current=mini.getBounds(),displays=screen.getAllDisplays().map(display=>({workArea:display.workArea,bounds:display.bounds}));
    const bounds=recoverWindowBounds({x,y,width:SCOPE_MINI_WINDOW_SIZE,height:SCOPE_MINI_WINDOW_SIZE},displays,current,16);
    const origin=screen.dipToScreenPoint?screen.dipToScreenPoint({x:bounds.x,y:bounds.y}):bounds;
    if(!await moveScopeClient(mini,origin,valid))return {id,moved:false};
    const measured=await measureScopeElement(mini,'#mini-bar');
    if(!valid())return {id,moved:false};
    if(measured?.anchor)scopeMiniAnchors[id]=measured.anchor;
    mini.anchorReady=true;rememberScopeMini(id,mini);persistLayoutState();return {id,x:bounds.x,y:bounds.y};
  }
  if(action==='scope-mini-menu'){
    if(!senderMiniId)throw new Error('Scope 图标窗口无效');
    showScopeMiniMenu(senderMiniId,scopeMinis[senderMiniId],value?.locale);return {id:senderMiniId,menu:true};
  }
  if(action==='window-minimize'){senderWindow?.minimize();return {ok:true};}
  if(action==='toggle-reference-panel')return referencePanelOpen? (hideReferencePanel(),{ok:true,open:false}) : openReferencePanel();
  if(action==='close-reference-panel'){hideReferencePanel();return {ok:true,open:false};}
  if(action==='get-reference-panel-state')return {open:referencePanelOpen,visible:Boolean(referencePanelWindow&&!referencePanelWindow.isDestroyed()&&referencePanelWindow.isVisible()),available:Boolean(referencePanelWindow&&!referencePanelWindow.isDestroyed())};
  if(action==='show-panel'){
    if(!panel||panel.isDestroyed())return {ok:false};
    if(panel.isMinimized())panel.restore();
    restorePanelFocus();return {ok:true};
  }
  if(action==='window-close'){
    if(senderWindow===panel){app.quit();return {ok:true};}
    return {ok:false};
  }
  if(action==='get-shortcuts')return shortcutConfig;
  if(action==='reference-recovery-status')return referenceRecoverySession?.status()||{mode:'restore'};
  if(action==='defer-reference-recovery'){referenceRecoverySession?.defer();return {ok:true};}
  if(action==='reference-recovery-restored'){referenceRecoverySession?.restored();return {ok:true};}
  if(action==='set-shortcuts')return setShortcutConfig(value);
  if(action==='export-diagnostics'){
    const report=exportDiagnostics();
    const result=await dialog.showSaveDialog(panel,{title:'导出诊断',defaultPath:'screen-scopes-diagnostics.json',filters:[{name:'Screen Scopes diagnostics',extensions:['json']}]});
    if(!result.canceled&&result.filePath)fs.writeFileSync(result.filePath,JSON.stringify(report,null,2),'utf8');
    return {canceled:result.canceled===true,filePath:result.filePath||null,report};
  }
  if(action==='save-layout'){
    captureLayoutState();
    const result=await dialog.showSaveDialog(panel,{title:'保存布局',defaultPath:'screen-scopes-layout.json',filters:[{name:'Screen Scopes layout',extensions:['json']}]});
    if(!result.canceled&&result.filePath)fs.writeFileSync(result.filePath,serializeLayout(layoutState),'utf8');
    persistLayoutState();
    return {canceled:result.canceled===true,filePath:result.filePath||null};
  }
  if(action==='load-layout'){
    const result=await dialog.showOpenDialog(panel,{title:'载入布局',properties:['openFile'],filters:[{name:'Screen Scopes layout',extensions:['json']}]});
    if(!result.canceled&&result.filePaths[0]){
      layoutState=deserializeLayout(fs.readFileSync(result.filePaths[0],'utf8'));
      const displays=screen.getAllDisplays().map(display=>({workArea:display.workArea,bounds:display.bounds}));
      // Restore existing chart geometry before show/compact events can capture live bounds.
      for(const id of ['histogram','vectorscope','waveform']){
        const window=viewWindows[id],bounds=layoutState.windows[id]?.bounds;
        if(bounds&&window&&!window.isDestroyed()){
          const current=window.getBounds(),recovered=recoverWindowBounds(bounds,displays,current);
          if(['x','y','width','height'].some(key=>recovered[key]!==current[key]))window.setBounds(recovered);
        }
      }
      const savedPanel=layoutState.windows.panel;
      state.alwaysOnTop=savedPanel?.alwaysOnTop!==false;
      const savedExpanded=savedPanel?.expandedBounds||savedPanel?.bounds;
      if(panel&&!panel.isDestroyed()&&savedExpanded){
        const recovered=recoverWindowBounds({...savedExpanded,width:Math.max(640,savedExpanded.width),height:Math.max(500,savedExpanded.height)},displays,panel.getBounds());
        panelExpandedBounds=null;panelCompactControls=false;layoutState.windows.panel.bounds={...recovered};layoutState.windows.panel.expandedBounds={...recovered};panel.setMinimumSize(640,500);panel.setBounds(recovered);
      }
      if(panel&&!panel.isDestroyed())await enforceWindowZOrder('panel',panel,state.alwaysOnTop);
      setLayoutMode(layoutState.mode,{preserveDetached:true});
      persistLayoutState();
    }
    return {canceled:result.canceled===true,filePath:result.filePaths?.[0]||null};
  }
  if(action==='layout-mode'){
    setLayoutMode(value===LAYOUT_MODES.SPLIT?LAYOUT_MODES.SPLIT:LAYOUT_MODES.COMBINED);
    return {mode:layoutState.mode};
  }
  if(action==='layout-action'){
    const operation=String(value?.action||value||'');
    layoutState=applyLayoutAction(layoutState,operation,screen.getPrimaryDisplay().workArea);
    if(operation==='split-all')setLayoutMode(LAYOUT_MODES.SPLIT);
    else if(operation==='attach-all'){
      setLayoutMode(LAYOUT_MODES.COMBINED);
    }
    else if(operation==='tile'){
      for(const id of ['histogram','vectorscope','waveform']){const entry=layoutState.windows[id],window=viewWindows[id];if(entry?.detached===true&&entry.bounds&&window&&!window.isDestroyed())window.setBounds(entry.bounds);}
      persistLayoutState();notify();schedule(0);
    }
    return {action:operation,mode:layoutState.mode,detachedScopes:['histogram','vectorscope','waveform'].filter(id=>layoutState.windows[id]?.detached===true)};
  }
  if(action==='relocate-panel'){
    const result=relocatePanelOutsideSelection();
    if(result.moved){state.message='主面板已移到选区外';change();}else if(result.reason==='no-clear-work-area'){state.message='没有找到不与选区重叠的可用位置';notify();}
    return result;
  }
  if(action==='dock-order'){
    const order=Array.isArray(value)?value.filter(id=>['histogram','vectorscope','waveform'].includes(id)):[];
    if(order.length===3&&new Set(order).size===3)layoutState.dock.order=order;
    persistLayoutState();notify();return {order:layoutState.dock.order};
  }
  if(action==='detach-scope'){
    const id=String(value?.id||value);
    if(!['histogram','vectorscope','waveform'].includes(id))throw new Error('Scope 无效');
    const entry=layoutState.windows[id]||(layoutState.windows[id]={bounds:null,visible:false,alwaysOnTop:true,detached:false});
    entry.detached=true;entry.minimized=false;entry.visible=true;
    const mini=scopeMinis[id];if(mini&&!mini.isDestroyed())mini.close();
    const displays=screen.getAllDisplays().map(display=>({id:String(display.id),primary:display.id===screen.getPrimaryDisplay().id,workArea:display.workArea,bounds:display.bounds}));
    const primary=displays.find(display=>display.primary)||displays[0];
    const window=viewWindows[id]&&!viewWindows[id].isDestroyed()?viewWindows[id]:createChartWindow(id,{...primary,all:displays});
    const point=value?.point;if(point&&Number.isFinite(point.x)&&Number.isFinite(point.y))window.setPosition(Math.round(point.x),Math.round(point.y));
    void protectAndShowWindow(id,window).then(()=>enforceWindowZOrder(id,window,entry.alwaysOnTop!==false));persistLayoutState();notify();return {id,detached:true};
  }
  if(action==='attach-scope'){
    const id=String(value);if(!['histogram','vectorscope','waveform'].includes(id))throw new Error('Scope 无效');
    dockScopeWindow(id);return {id,detached:false};
  }
  if(action==='scope-top' || action==='scope-topmost'){
    const id=String(value?.id||value);
    if(!['histogram','vectorscope','waveform'].includes(id))throw new Error('Scope 无效');
    const entry=layoutState.windows[id];
    const next=Boolean(value&&typeof value==='object'?(value.topmost??value.value):value);
    if(!entry||entry.detached!==true)throw new Error('Scope 尚未弹出');
    entry.alwaysOnTop=next;
    const scopeWindow=viewWindows[id];
    if(scopeWindow&&!scopeWindow.isDestroyed())await enforceWindowZOrder(id,scopeWindow,next);
    const mini=scopeMinis[id];
    if(mini&&!mini.isDestroyed())await enforceWindowZOrder(`${id}-mini`,mini,true);
    persistLayoutState();notify();return {id,topmost:next};
  }
  if(action==='sync-reference-group'){
    validateReferenceGroup(value);
    referenceRecoverySession?.restored();
    referenceGroupState=JSON.parse(JSON.stringify(value));sendToViewWindows('reference-group',referenceGroupState);return {references:referenceGroupState.references.length,selectedId:referenceGroupState.selectedId};
  }
  if(action==='sync-reference-selection'){
    const selectedId=value===null||value===undefined?null:String(value);
    if(selectedId!==null&&!referenceGroupState.references.some(reference=>reference.id===selectedId))throw new Error('参考图不存在');
    referenceGroupState.selectedId=selectedId;sendReferenceSelection();return {selectedId};
  }
  if(action==='source'){
    const requested=String(value?.source||value||'');
    if(requested==='screen'){
      if(!state.rect){state.source='screen';state.message='请先框选屏幕区域';notify();try{await select();}catch(error){selecting=false;state.message=error.message;notify();}return {source:'screen',selecting:true};}
      const intent=screenRunningIntent;
      state.source='screen';comparisonMode='A';state.comparisonMode='A';state.running=intent;state.message=`SDR · ${captureBackend==='dxgi'?'DXGI 实验后端':captureBackend==='gdi'?'GDI 候选':'Electron'} · 原始物理分辨率`;
      if(state.border)makeOverlays();
    }else if(requested==='reference'){
      if(state.source==='screen'&&comparisonMode!=='B')screenRunningIntent=state.running;
      comparisonMode='B';state.comparisonMode='B';state.running=false;clearTimeout(timer);clearOverlays();state.message=referenceGroupState.references.length?'仅查看参考图 · 屏幕采样已暂停':'暂无参考图';
    }else if(requested==='bars'){
      state.source='bars';comparisonMode='A';state.comparisonMode='A';state.running=true;clearOverlays();state.message='测试彩条 · 屏幕捕获暂停';
    }else throw new Error('来源无效');
    change();return {source:requested,rect:state.rect,running:state.running};
  }
  if(action==='adjust-selection')return adjustScreenSelection(value?.rect||value);
  if(action==='save-reference-group'){
    validateReferenceGroup(value);
    const result=await dialog.showSaveDialog(panel,{title:'保存参考组',defaultPath:'screen-scopes-reference-group.json',filters:[{name:'Screen Scopes reference group',extensions:['json']}]});
    if(!result.canceled&&result.filePath){fs.writeFileSync(result.filePath,JSON.stringify(value,null,2),'utf8');state.message=`参考组已保存：${path.basename(result.filePath)}`;notify();}
    return {canceled:result.canceled===true,filePath:result.filePath||null};
  }
  if(action==='load-reference-group'){
    const result=await dialog.showOpenDialog(panel,{title:'载入参考组',properties:['openFile'],filters:[{name:'Screen Scopes reference group',extensions:['json']}]});
    if(!result.canceled&&result.filePaths[0]){
      const group=validateReferenceGroup(JSON.parse(fs.readFileSync(result.filePaths[0],'utf8')));
      if(referenceGroupState.references.length){
        const english=!String(app.getLocale?.()||'').toLowerCase().startsWith('zh');
        const answer=await dialog.showMessageBox(panel,{type:'question',title:english?'Replace reference group?':'替换当前参考组？',message:english?'Loading this group replaces the current references. Unsaved records will be lost.':'载入将替换当前参考组，未保存的记录会丢失。',buttons:english?['Cancel','Replace']:['取消','替换'],defaultId:0,cancelId:0,noLink:true});
        if(answer.response!==1)return {canceled:true,filePath:null};
      }
      referenceRecoverySession?.restored();
      referenceGroupState=group;sendToViewWindows('reference-group',referenceGroupState);sendToViewWindows('reference-group-replaced');state.message=`参考组已载入：${path.basename(result.filePaths[0])}`;
      if(!group.references.length&&comparisonMode==='B'){
        comparisonMode='A';state.comparisonMode='A';if(state.source==='screen')state.running=screenRunningIntent;
        change();
      }else notify();
    }
    return {canceled:result.canceled===true,filePath:result.filePaths?.[0]||null};
  }
  if(action==='select'){try{await select();}catch(error){selecting=false;state.running=false;state.message=error.message;syncProductState({type:'FAIL',error:error.message});notify();}return;}
  if(action==='retry'){try{await retryCapture();}catch(error){state.running=false;state.message=error.message;syncProductState({type:'FAIL',error:error.message});notify();}return;}
  if(action==='pause'){
    if(comparisonMode==='B'&&state.source==='screen'){screenRunningIntent=!screenRunningIntent;state.running=false;}
    else {state.running=!state.running;screenRunningIntent=state.running;}
  }
  if(action==='rate')state.rate=Math.max(1,Math.min(5,Number(value)||2));
  if(action==='sample'&&Number(value)===320)state.sampleWidth=320;
  if(action==='border'){state.border=Boolean(value);if(state.source==='screen'&&state.border)makeOverlays();else clearOverlays();}
  if(action==='bars'){state.source='bars';state.running=true;comparisonMode='A';state.comparisonMode='A';clearOverlays();state.message='测试彩条 · 屏幕捕获暂停';}
  if(action==='comparison-mode'){
    const next=['A','B','AB'].includes(String(value))?String(value):'A';
    if(state.source==='screen'){
      if(next==='B'&&comparisonMode!=='B'){screenRunningIntent=state.running;state.running=false;clearTimeout(timer);}
      if(next!=='B'&&comparisonMode==='B'){state.running=screenRunningIntent;if(state.running)schedule(0);}
    }
    comparisonMode=next;state.comparisonMode=next;state.message=next==='B'?'仅查看参考图 · 屏幕采样已暂停':next==='AB'?'A+B 实时比较 · B 使用静态缓存':state.source==='screen'?`SDR · ${captureBackend==='dxgi'?'DXGI 实验后端':captureBackend==='gdi'?'GDI 候选':'Electron'} · 原始物理分辨率`:state.message;
  }
  if(action==='image'){
    if(!Number.isSafeInteger(value.width)||!Number.isSafeInteger(value.height)||value.width<1||value.height<1||value.bytes.length!==value.width*value.height*4)throw new Error('图像数据尺寸错误');
    imageFrame={width:value.width,height:value.height,bytes:Buffer.from(value.bytes),segments:[{x:0,y:0,width:value.width,height:value.height}]};
    state.source='image';state.running=true;screenRunningIntent=true;comparisonMode='B';state.comparisonMode='B';clearOverlays();state.message='静态对照图 · 浏览器解码像素 · 请用相同图像进行对照';
  }
  if(action==='top'){
    const next=Boolean(value);state.alwaysOnTop=next;
    layoutState.windows.panel={...layoutState.windows.panel,alwaysOnTop:next};
    if(panel&&!panel.isDestroyed())await enforceWindowZOrder('panel',panel,next);
    if(referencePanelWindow&&!referencePanelWindow.isDestroyed())await enforceWindowZOrder('reference',referencePanelWindow,next);
    trackWindowLayout('panel',panel);notify();
  }
  change();
});
function finishBenchmark(ackAt){
  state.running=false;clearTimeout(timer);
  const measured=benchmarkFrames.slice();
  const firstAck=measured[0]?.mainAckAt||benchmarkStartedAt,lastAck=measured.at(-1)?.mainAckAt||ackAt;
  const ackWindowMs=Math.max(0,lastAck-firstAck),durationMs=Math.max(1,ackAt-benchmarkStartedAt);
  const sorted=measured.map(f=>f.ackElapsedMs).sort((a,b)=>a-b);
  const p95=sorted.length?sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*.95)-1)]:null;
  const actualRate=measured.length/(durationMs/1000);
  const interAckRate=measured.length>1?(measured.length-1)/(ackWindowMs/1000):0;
  const acceptanceRateFloor=benchmarkComparison?benchmarkRequestedRate:(benchmarkAcceptance&&benchmarkRequestedRate===5?singleSourceMinimumRate:benchmarkRequestedRate);
  const diagnosticPassed=actualRate>=acceptanceRateFloor;
  const singleSourceThroughputScope=benchmarkDurationSec>=60&&benchmarkRequestedRate===5&&state.rect?.width===2560&&state.rect?.height===1440&&state.sampleWidth===320;
  const singleSourceThroughputPassed=singleSourceThroughputScope&&actualRate>=singleSourceMinimumRate;
  const aBComparisonScope=benchmarkComparison&&benchmarkDurationSec>=60&&benchmarkRequestedRate===5&&state.rect?.width===2560&&state.rect?.height===1440&&state.sampleWidth===320;
  const aBComparisonMinimumRate=benchmarkRequestedRate;
  const aBComparisonPassed=aBComparisonScope&&actualRate>=aBComparisonMinimumRate;
  const throughputPassed=singleSourceThroughputPassed&&(!benchmarkComparison||aBComparisonPassed);
  const acceptancePassed=false;
  const rendererMs=measured.map(frame=>Number(frame.rendererElapsedMs));
  const mainAndIpcMs=measured.map((frame,index)=>Math.max(0,frame.ackElapsedMs-rendererMs[index]));
  const captureProfiles=measured.map(frame=>frame.captureProfile).filter(Boolean);
  const captureProfileSummary=Object.fromEntries(['monitorQueryMs','sourcesMs','bitmapAndCropMs'].map(key=>[key,summarizeLatency(captureProfiles.map(profile=>Number(profile[key])))]));
  const renderTargets=measured.map(frame=>frame.latencyTargets).filter(Boolean);
  const scopeSummary={renderTargetCount:summarizeLatency(renderTargets.map(target=>target.renderTargetCount)),visibleViewCount:summarizeLatency(renderTargets.map(target=>target.visibleViewCount)),detachedScopeCount:summarizeLatency(renderTargets.map(target=>target.detachedScopeCount))};
  const report={timestamp:new Date().toISOString(),electron:process.versions.electron,captureBackend,rect:state.rect,sampleWidth:state.sampleWidth,requestedRate:state.rate,targetRate:benchmarkRequestedRate,acceptanceRateFloor,benchmarkDurationSec,measuredDurationSec:durationMs/1000,warmupFrames:2,measuredFrames:measured.length,completedFrames:measured.length,actualRate,interAckRate,ackWindowMs,meanAckMs:sorted.length?sorted.reduce((sum,v)=>sum+v,0)/sorted.length:null,p50AckMs:sorted.length?sorted[Math.floor(sorted.length/2)]:null,p95AckMs:p95,latency:{captureMs:summarizeLatency(measured.map(frame=>Number(frame.captureMs))),electronCaptureProfile:captureProfileSummary,analysisMs:summarizeLatency(measured.map(frame=>Number(frame.analysisMs))),rendererReceiveToAckMs:summarizeLatency(rendererMs),mainAndIpcRemainderMs:summarizeLatency(mainAndIpcMs),eventLoopDelayMs:eventLoopDelayReport()},scopeLoad:scopeSummary,diagnosticPassed,singleSourceThroughputScope,singleSourceThroughputPassed,aBComparisonTested:benchmarkComparison,aBComparisonScope,aBComparisonMinimumRate,aBComparisonPassed,throughputPassed,aBReferenceSource:benchmarkReferenceMeta?'file':benchmarkComparison?'first-frame-cache':null,aBReferenceName:benchmarkReferenceMeta?.name||null,acceptancePassed,passed:throughputPassed,visibleInteractionDeclared,visibleInteractionTested:false,ueWorkloadDeclared,ueWorkloadTested:false,pendingAcceptance:['visible interactive desktop capture','Unreal real workload',...(benchmarkComparison?[]:['A+B reference comparison'])],limits:[...(ueWorkloadDeclared?['UE PID supplied but workload was not independently verified']:[]),...(visibleInteractionDeclared?['visible window requested but interaction was not independently verified']:[]),...(benchmarkComparison?[]:['A+B reference comparison not requested']),'OS cursor/input latency is not directly measured by process timing'],frames:measured};
  const reportDirectory=diagnosticId?path.resolve('.cache','verification','mouse-latency',diagnosticId):path.resolve('.cache','verification');
  fs.mkdirSync(reportDirectory,{recursive:true});
  fs.writeFileSync(path.join(reportDirectory,'performance.json'),JSON.stringify(report,null,2));
  const benchmarkVariant=benchmarkComparison?'ab':'single';
  const reportName=diagnosticId?`performance-${captureBackend}.json`:`performance-${benchmarkVariant}-${state.rect.width}x${state.rect.height}-s${state.sampleWidth}-r${state.rate}-${captureBackend}.json`;
  fs.writeFileSync(path.join(reportDirectory,reportName),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));app.exit(report.passed?0:1);
}
// Only the matching frameId can release the in-flight slot. The generation then
// decides whether the result or error still belongs to current product state.
ipcMain.on('frame-done',async(event,result)=>{
  if(!Object.values(viewWindows).some(window=>window&&!window.isDestroyed()&&window.webContents===event.sender))return;
  const ackAt=performance.now(),sent=activeFrame;
  if(!sent||result.frameId!==sent.id)return;
  clearFrameAckTimer();activeFrame=null;inFlight=false;
  if(result.error){
    if(result.generation!==generation){schedule(0);return;}
    state.message=result.error;state.running=false;syncProductState({type:'FAIL',error:result.error});notify();if(benchmarking){console.error('Benchmark analysis failed:',result.error);app.exit(1);}return;
  }
  if(!canApplyFrame(productState,{generation:result.generation})){schedule(0);return;}
  if(benchmarking&&result.generation===generation){
    const measuredResult={...result,ackElapsedMs:ackAt-sent.started,mainAckAt:ackAt};
    if(benchmarkWarmupRemaining>0){benchmarkWarmupRemaining--;if(benchmarkWarmupRemaining===0){benchmarkStartedAt=ackAt;benchmarkFrames=[];if(eventLoopMonitorEnabled)eventLoopMonitor.reset();}}
    else {benchmarkFrames.push(measuredResult);if(ackAt-benchmarkStartedAt>=benchmarkDurationSec*1000){finishBenchmark(ackAt);return;}}
  }
  if(verifying&&result.generation===generation)verificationFrames.push(result);
  if(verifying&&!verificationStarted&&result.generation===generation&&verificationFrames.length>=3){
    verificationStarted=true;state.running=false;
    try{
      if(result.count!==960*320)throw new Error('Synthetic pixel count mismatch');
      const probe=require('./analyze.js').analyze({width:3,height:1,sampleWidth:3,segments:[{x:0,y:0,width:1,height:1},{x:2,y:0,width:1,height:1}],bytes:new Uint8Array([0,0,255,255,0,0,0,255,255,0,0,255])});
      if(probe.count!==2||probe.invalid!==1||probe.hist.LUMA[54]!==1||probe.hist.LUMA[18]!==1||probe.hist.LUMA[0]!==0||probe.sample[7]!==0||probe.hist.RGB.reduce((a,b)=>a+b,0)!==6)throw new Error('Masked pixel histogram verification failed');
      if(checkOnly){
        fs.mkdirSync(path.resolve('.cache/verification'),{recursive:true});
        const png=await panel.webContents.capturePage();fs.writeFileSync(path.resolve('.cache/verification/prototype.png'),png.toPNG());
        const report={timestamp:new Date().toISOString(),electron:process.versions.electron,monitors,synthetic:result,renderedFrames:verificationFrames.length,maskedHistogramVerified:true,screenCaptureTested:false};
        fs.writeFileSync(path.resolve('.cache/verification/offline-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));app.quit();return;
      }
      const m=monitors[0];const nativeFrame=await captureScreen({x:m.x,y:m.y,width:32,height:32});
      if(nativeFrame.bytes.length!==32*32*4)throw new Error('Screen capture byte count mismatch');
      let gap=null;
      for(const a of monitors)for(const b of monitors){
        const width=b.x-(a.x+a.width),top=Math.max(a.y,b.y);
        if(width>0&&width<100&&Math.min(a.y+a.height,b.y+b.height)-top>=32){
          const rect={x:a.x+a.width-5,y:top,width:width+10,height:32};
          const f=await captureScreen(rect);
          const output=require('./analyze.js').analyze({...f,sampleWidth:320});
          if(output.count!==320||output.invalid!==width*32)throw new Error('Real monitor gap mask mismatch');
          gap={rect,effectivePixels:output.count,invalidPixels:output.invalid,captureMs:f.captureMs};break;
        }
      }
      const mappings=screen.getAllDisplays().map(d=>({dipBounds:d.bounds,scaleFactor:d.scaleFactor,physicalCenter:screen.dipToScreenPoint({x:Math.round(d.bounds.x+d.bounds.width/2),y:Math.round(d.bounds.y+d.bounds.height/2)})}));
      const colorProbes=[];
      for(const monitor of monitors){
        const point=screen.screenToDipPoint({x:monitor.x+100,y:monitor.y+100});
        const target=new BrowserWindow({x:point.x,y:point.y,width:80,height:80,frame:false,show:false,alwaysOnTop:true,focusable:false,skipTaskbar:true,backgroundColor:'#115bcb',webPreferences:{sandbox:true}});
        target.setAlwaysOnTop(true,'screen-saver');
        try{
          await target.loadURL('data:text/html,<html><body style="margin:0;background:rgb(17,91,203);height:100vh"></body></html>');
          await callNative('position',{handle:target.getNativeWindowHandle().readBigUInt64LE().toString(),x:monitor.x+100,y:monitor.y+100,width:80,height:80});
          target.showInactive();await new Promise(resolve=>setTimeout(resolve,180));
          const rect={x:monitor.x+140,y:monitor.y+140,width:4,height:4};
          const shot=await captureScreen(rect),bytes=shot.bytes;
          if(bytes[0]!==203||bytes[1]!==91||bytes[2]!==17||bytes[3]!==255)throw new Error('Monitor pixel location/color/alpha mismatch on '+monitor.device+' got '+Array.from(bytes.subarray(0,4)));
          const sampled=require('./analyze.js').analyze({...shot,sampleWidth:4,includeRgba:false});
          if(sampled.sample[3]!==255)throw new Error('Monitor sample alpha mismatch on '+monitor.device+' got '+sampled.sample[3]);
          colorProbes.push({device:monitor.device,rect,rgb:[bytes[2],bytes[1],bytes[0]],passed:true});
        }finally{target.destroy();}
      }
      const png=await panel.webContents.capturePage();
      fs.mkdirSync(path.resolve('.cache/verification'),{recursive:true});
      fs.writeFileSync(path.resolve('.cache/verification/prototype.png'),png.toPNG());
      const report={timestamp:new Date().toISOString(),screenCaptureVerified:true,electron:process.versions.electron,monitors,displayMappings:mappings,synthetic:result,renderedFrames:verificationFrames.length,native:{width:32,height:32,segments:nativeFrame.segments,captureMs:nativeFrame.captureMs,encodeMs:nativeFrame.encodeMs},realMonitorGap:gap,monitorColorProbes:colorProbes,captureBackend:captureBackend==='dxgi'?'DXGI Desktop Duplication':captureBackend==='gdi'?'GDI BitBlt candidate via native helper':'Electron desktopCapturer on demand, physical-size thumbnails; native monitor enumeration',limits:['Reference visual/statistic comparison pending','Interactive dragging, border and cursor exclusion pending','GPU utilization and workload performance pending']};
      fs.writeFileSync(path.resolve('.cache/verification/report.json'),JSON.stringify(report,null,2));
      console.log(JSON.stringify(report,null,2));app.quit();
    }catch(error){
      fs.mkdirSync(path.resolve('.cache/verification'),{recursive:true});
      fs.writeFileSync(path.resolve('.cache/verification/report.json'),JSON.stringify({timestamp:new Date().toISOString(),electron:process.versions.electron,monitors,synthetic:result,renderedFrames:verificationFrames.length,screenCaptureVerified:false,error:error.message},null,2));
      const png=await panel.webContents.capturePage();fs.writeFileSync(path.resolve('.cache/verification/prototype.png'),png.toPNG());
      console.error(error);app.exit(1);
    }
    return;
  }
  if(result.generation!==generation){cadenceDeadline=0;schedule(0);}
  else {
    const interval=1000/state.rate;
    const base=cadenceDeadline||sent?.started||ackAt;
    scheduleAt(base+interval);
  }
});
if(primaryInstance)app.whenReady().then(async()=>{
  if(!diagnosticRun)referenceRecoverySession=createReferenceRecoverySession({fs,filePath:path.join(userDataRoot,'reference-session-status.json')});
  if(diagnosticRun){eventLoopMonitor.enable();eventLoopMonitorEnabled=true;}
  loadShortcutConfig();
  if(benchmarkReferenceFileArg)loadBenchmarkReference();
  if(captureBackend==='dxgi'){
    const cachedWorkerPath=path.resolve(__dirname,'..','.cache','dxgi-worker','native-dxgi-worker.exe');
    const bundledWorkerPath=path.resolve(__dirname,'..','runtime','native-dxgi-worker.exe');
    dxgiWorkerPath=fs.existsSync(bundledWorkerPath)?bundledWorkerPath:cachedWorkerPath;
    const workerSource=path.resolve(__dirname,'capture-experiments','native-dxgi-worker.cpp');
    const workerBuild=path.resolve(__dirname,'capture-experiments','build-resident-worker.ps1');
    const bundledWorker=dxgiWorkerPath===bundledWorkerPath;
    const workerMtime=fs.existsSync(dxgiWorkerPath)?fs.statSync(dxgiWorkerPath).mtimeMs:0;
    const needsBuild=!bundledWorker&&(!workerMtime||fs.statSync(workerSource).mtimeMs>workerMtime||fs.statSync(workerBuild).mtimeMs>workerMtime);
    if(needsBuild)try{execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',workerBuild],{stdio:'pipe',windowsHide:true});}catch(error){throw new Error(`DXGI worker 构建失败: ${error.stderr?.toString()||error.message}`);}
    if(!fs.existsSync(dxgiWorkerPath))throw new Error(`DXGI worker 构建后仍不存在: ${dxgiWorkerPath}`);
  }
  native=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'capture-worker.ps1')],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  updateWorkerState('native',{type:'start'});
  native.stdout.on('data',consumeNative);
  native.stderr.on('data',data=>console.error(String(data)));
  native.stdin.on('error',error=>protocolFailure('native',`捕获进程输入失败: ${error.message}`));
  native.on('error',error=>{protocolFailure('native',error.message);state.message=error.message;state.running=false;syncProductState({type:'FAIL',error:error.message});notify();});
  native.on('exit',code=>{updateWorkerState('native',{type:'exit',code});protocolFailure('native','捕获进程已退出');});
  monitors=(await callNative('monitors')).monitors;state.monitors=monitors;
  updateWorkerState('native',{type:'ready'});
  if(captureBackend==='dxgi'){
    dxgiNative=spawn(dxgiWorkerPath,[],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    updateWorkerState('dxgi',{type:'start'});
    dxgiNative.stdout.on('data',consumeDxgi);dxgiNative.stderr.on('data',data=>console.error(String(data)));dxgiNative.stdin.on('error',error=>protocolFailure('dxgi',`DXGI 捕获进程输入失败: ${error.message}`));dxgiNative.on('error',error=>{protocolFailure('dxgi',error.message);state.message=error.message;state.running=false;syncProductState({type:'FAIL',error:error.message});notify();});dxgiNative.on('exit',code=>{updateWorkerState('dxgi',{type:'exit',code});protocolFailure('dxgi','DXGI 捕获进程已退出');});
  }
  if(benchmarking){
    const m=monitors[0],size=process.argv.includes('--tiny')?{width:32,height:32}:benchmarkAcceptance?{width:m.width,height:m.height}:{width:960,height:540};
    state.source='screen';state.rect={x:m.x+(benchmarkAcceptance||process.argv.includes('--tiny')?0:100),y:m.y+(benchmarkAcceptance||process.argv.includes('--tiny')?0:100),...size};state.rate=benchmarkAcceptance?benchmarkRequestedRate:2;state.border=false;
    comparisonMode=benchmarkComparison?'AB':'A';state.comparisonMode=comparisonMode;
    state.sampleWidth=320;
  }
  if(captureBackend==='dxgi'&&state.rect){await callNative('init',state.rect);dxgiInitializedRect={...state.rect};}
  const panelDisplays=screen.getAllDisplays().map(display=>({
    id:String(display.id),
    primary:display.id===screen.getPrimaryDisplay().id,
    physicalCenter:screen.dipToScreenPoint({x:Math.round(display.bounds.x+display.bounds.width/2),y:Math.round(display.bounds.y+display.bounds.height/2)}),
    workArea:display.workArea,
  }));
  const {displayId:_panelDisplayId,...defaultPanelBounds}=choosePanelBounds(panelDisplays,benchmarking?state.rect:null,DEFAULT_WINDOW_SIZES.panel);
  const panelBounds=recoverWindowBounds(layoutState.windows.panel?.expandedBounds||layoutState.windows.panel?.bounds, panelDisplays, defaultPanelBounds);
  const initialPanelCompact=['histogram','vectorscope','waveform'].every(id=>layoutState.windows[id]?.detached===true);
  if(initialPanelCompact){
    panelCompactControls=true;panelExpandedBounds={...panelBounds};
    const entry=layoutState.windows.panel||(layoutState.windows.panel={visible:true,alwaysOnTop:true,minimized:false,detached:false});
    entry.bounds={...panelBounds};entry.expandedBounds={...panelBounds};
  }
  panel=new BrowserWindow({...panelBounds,...(initialPanelCompact?DEFAULT_WINDOW_SIZES.compactPanel:{}),minWidth:640,minHeight:initialPanelCompact?160:500,frame:false,show:false,alwaysOnTop:layoutState.windows.panel?.alwaysOnTop!==false,backgroundColor:'#101519',title:'屏幕示波器 · 技术原型',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false}});
  panel.setTitle?.(String(app.getLocale?.()||'').toLowerCase().startsWith('zh')?'屏幕示波器 · 技术原型':'Screen Scopes · Prototype');
  viewWindows.panel=panel;
  bindViewWindowEvents('panel',panel);
  await enforceWindowZOrder('panel',panel,state.alwaysOnTop);
  if(!diagnosticRun||process.argv.includes('--show'))panel.show();
  panel.setMenuBarVisibility(false);
  panel.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  panel.loadFile(path.join(__dirname,'index.html'));
  panel.webContents.once('did-finish-load',()=>{try{registerShortcuts();}catch(error){console.warn(`快捷键恢复未注册: ${error.message}`);}notify();if(benchmarkReferenceAnalysis)panel.webContents.send('reference-seed',{...benchmarkReferenceMeta,analysis:benchmarkReferenceAnalysis});if(!diagnosticRun)showPanel();if(layoutState.mode===LAYOUT_MODES.SPLIT)setLayoutMode(LAYOUT_MODES.SPLIT);else {restoreDetachedScopes();schedule(0);}if(!diagnosticRun)console.log('Prototype ready · '+captureBackend+' · Electron '+process.versions.electron+' · test bars · PID '+process.pid);});
  panel.on('minimize',()=>{hideReferencePanel({preserveIntent:true});syncProductState({type:state.running?'RESUME':'PAUSE'});clearTimeout(timer);cancelActiveFrame();notify();schedule(0);});panel.on('restore',()=>{if(referencePanelOpen)repositionReferencePanel();handlePanelRestore();});
  panel.on('closed',()=>app.quit());
  for(const event of ['display-added','display-removed','display-metrics-changed'])screen.on(event,handleDisplayTopologyChange);
  if(powerMonitor?.on){powerMonitor.on('suspend',handlePowerSuspend);powerMonitor.on('resume',handlePowerResume);}
  if(diagnosticRun)setTimeout(()=>{console.error('Verification timed out');app.exit(1);},benchmarking?(benchmarkDurationSec+30)*1000:30000).unref();
}).catch(error=>{
  console.error(error);
  if(!diagnosticRun){
    const report={timestamp:new Date().toISOString(),backend:captureBackend,error:error.message,pixelsPersisted:false,originalReferencePixelsPersisted:false};
    const reportPath=path.resolve('.cache','verification','startup-failure.json');
    try{fs.mkdirSync(path.dirname(reportPath),{recursive:true});fs.writeFileSync(reportPath,JSON.stringify(report,null,2),'utf8');}catch(writeError){console.error(`启动诊断写入失败: ${writeError.message}`);}
    if(typeof dialog.showErrorBox==='function'){
      const english=String(app.getLocale?.()||'').toLowerCase().startsWith('en');
      const errorText=String(error.message||'').replace(/[\u3400-\u9fff]/g,english?'native initialization error':'');
      const title=english?'Screen Scopes startup failed':'Screen Scopes 启动失败';
      const details=english?`${captureBackend.toUpperCase()} initialization failed: ${errorText}\nCapture backend will not fall back automatically. Use the default Start-ScreenScopes.cmd entry or provide the log to the maintainer.\nStartup diagnostics: ${reportPath}`:`${captureBackend.toUpperCase()} 初始化失败：${error.message}\n不会自动回退捕获后端。请使用根目录默认入口 Start-ScreenScopes.cmd，或将日志提供给维护者。\n启动诊断：${reportPath}`;
      dialog.showErrorBox(title,details);
    }
  }
  app.exit(1);
});
app.on('before-quit',()=>{
  appQuitting=true;
  try{referenceRecoverySession?.close();}catch(error){console.error(`参考会话状态保存失败: ${error.message}`);}
  windowStateTrace?.dispose();
  try{
    updateWorkerState('native',{type:'stop'});updateWorkerState('dxgi',{type:'stop'});
    exportDiagnostics();persistLayoutState();
  }catch(error){console.error(`退出诊断写入失败: ${error.message}`);}
  finally{
    clearTimeout(timer);clearInterval(selectionTimer);clearOverlays();unregisterShortcuts();
    native?.kill();dxgiNative?.kill();analysisWorker?.terminate();
    rejectAnalysisPending(new Error('应用正在退出'));
  }
});
app.on('window-all-closed',()=>app.quit());
