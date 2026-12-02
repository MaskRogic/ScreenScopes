'use strict';

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', __filename], {
    cwd: path.resolve(__dirname, '..', '..'), env, stdio: 'inherit', windowsHide: true, timeout: 45000,
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const prototypeDir = path.resolve(__dirname, '..');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('lang', 'zh-CN');
app.on('window-all-closed', () => {});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function open(width, height, view = null) {
  const win = new BrowserWindow({
    width, height, useContentSize: true, frame: false, show: false,
    webPreferences: {
      preload: path.join(prototypeDir, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      partition: `chart-layout-${process.pid}-${view || 'combined'}-${width}`,
    },
  });
  win.setContentSize(width, height);
  await win.loadFile(path.join(prototypeDir, 'index.html'), view ? { search: `?view=${view}` } : {});
  await sleep(240);
  return win;
}

async function openReference(width, height) {
  const win = new BrowserWindow({ width, height, useContentSize:true, frame:false, show:false, webPreferences:{ preload:path.join(prototypeDir,'preload.cjs'), contextIsolation:true, nodeIntegration:false, backgroundThrottling:false, partition:`chart-layout-${process.pid}-reference-${width}` } });
  win.setContentSize(width,height);
  await win.loadFile(path.join(prototypeDir,'index.html'),{query:{utility:'reference'}});
  await sleep(240);
  return win;
}

async function measure(win) {
  return win.webContents.executeJavaScript(`(() => {
    const rect = node => { const r = node.getBoundingClientRect(); return { x:+r.x.toFixed(1), y:+r.y.toFixed(1), width:+r.width.toFixed(1), height:+r.height.toFixed(1), right:+r.right.toFixed(1), bottom:+r.bottom.toFixed(1) }; };
    const pane = document.getElementById('reference-pane');
    const actions = document.querySelector('.reference-actions');
    const vector = document.getElementById('vector');
    const wave = document.getElementById('wave');
    const controlGroups = [...document.querySelectorAll('.scope-window-controls')].map(group => {
      const r = group.getBoundingClientRect(), p = group.parentElement.getBoundingClientRect();
      return { width:+r.width.toFixed(1), left:+r.left.toFixed(1), right:+r.right.toFixed(1), parentLeft:+p.left.toFixed(1), parentRight:+p.right.toFixed(1), overflow:r.left<p.left-1||r.right>p.right+1 };
    });
    const titleRows = [...document.querySelectorAll('.scope-tile .section-head')].map(row => { const r=row.getBoundingClientRect(),tile=row.closest('.scope-tile').getBoundingClientRect();return {left:+r.left.toFixed(1),right:+r.right.toFixed(1),tileLeft:+tile.left.toFixed(1),tileRight:+tile.right.toFixed(1),overflow:r.left<tile.left-1||r.right>tile.right+1}; });
    const hitCenter = node => { const r=node.getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); };
    const onboarding = document.getElementById('ux-onboarding');
    const chartNodes = [...document.querySelectorAll('#hist,#vector,#wave,.scope-tile .section-head')];
    const onboardingRect = onboarding?.getBoundingClientRect();
    const onboardingOverlapsCharts = Boolean(onboardingRect && !onboarding.hidden && chartNodes.some(node => {const r=node.getBoundingClientRect();return r.width>0&&r.height>0&&r.left<onboardingRect.right&&r.right>onboardingRect.left&&r.top<onboardingRect.bottom&&r.bottom>onboardingRect.top;}));
    const actionsHitTest = [...actions.querySelectorAll('button')].map(button => ({id:button.id,hit:hitCenter(button)===button,visible:button.getBoundingClientRect().width>0&&button.getBoundingClientRect().height>0}));
    const titleIcons = [...document.querySelectorAll('.scope-title-icon')].map(node => { const r=node.getBoundingClientRect(),p=node.parentElement.getBoundingClientRect();return {x:+r.x.toFixed(1),y:+r.y.toFixed(1),width:+r.width.toFixed(1),height:+r.height.toFixed(1),right:+r.right.toFixed(1),parentRight:+p.right.toFixed(1),visible:r.width>0&&r.height>0,overflow:r.width>0&&r.height>0&&r.right>p.right+1}; }).filter(icon=>icon.visible);
    const utilityControls = [...document.querySelectorAll('.scope-title-icon,.scope-window-controls button,.scope-tile .section-head select,.scope-tile .section-head .scope-popout')].filter(node => { const r=node.getBoundingClientRect(),s=getComputedStyle(node);return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0; }).map(node => { const r=node.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {id:node.id||node.className,hit:hit===node||node.contains(hit),left:+r.left.toFixed(1),top:+r.top.toFixed(1),right:+r.right.toFixed(1),bottom:+r.bottom.toFixed(1)}; });
    const hist = document.getElementById('hist');
    const dock = document.querySelector('.scope-dock');
    const head = document.querySelector('.scope-tile[data-scope="'+viewMode+'"] .section-head') || document.querySelector('.scope-tile .section-head');
      const waveTile = wave.closest('.scope-tile');
      const waveContext = wave.getContext('2d');
      const waveTransform = waveContext.getTransform();
    return {
      viewport:{width:innerWidth,height:innerHeight},
      documentScrollWidth:document.documentElement.scrollWidth,
      onboardingHidden:document.getElementById('ux-onboarding')?.hidden,
    onboardingInReferencePane:Boolean(onboarding?.closest('#reference-pane')),
      actionsBeforeWelcome:Boolean(onboarding&&actions.compareDocumentPosition(onboarding)&Node.DOCUMENT_POSITION_FOLLOWING),
      onboardingOverlapsCharts,
      chartHeaderHitTest:[...document.querySelectorAll('.scope-tile .section-head h2')].length===3&&[...document.querySelectorAll('.scope-tile .section-head h2')].every(heading=>hitCenter(heading)===heading),
      chartBodyHitTest:[vector,wave,document.getElementById('hist')].every(canvas=>hitCenter(canvas)===canvas),
      sidebarHidden:document.getElementById('sidebar').hidden || getComputedStyle(document.getElementById('sidebar')).display==='none',
      workspace:rect(document.getElementById('workspace')),
      vector:rect(vector), wave:rect(wave),
      waveTile:rect(waveTile), waveBacking:{width:wave.width,height:wave.height,scaleX:waveTransform.a,scaleY:waveTransform.d},
      actions:rect(actions), actionsInPane:actions.getBoundingClientRect().top>=pane.getBoundingClientRect().top && actions.getBoundingClientRect().bottom<=pane.getBoundingClientRect().bottom+1,
      actionsAtInitialScroll: pane.scrollTop===0 && actions.getBoundingClientRect().bottom<=pane.getBoundingClientRect().bottom+1,
      actionsHitTest,
      scopeTitleControls:controlGroups, scopeTitleIcons:titleIcons, scopeTitleRows:titleRows,
      utilityControls,
      histCanvas:rect(hist), dock:rect(dock), firstScopeHead:rect(head),
      scopeControlOverflow:[...controlGroups,...titleIcons,...titleRows].some(item=>item.overflow),
    };
  })()`);
}

function initialState(detachedScopes = [], scopeWindow) {
  return { source:'bars', running:true, rate:2, sampleWidth:320, border:true, alwaysOnTop:true, rect:null, monitors:[], generation:1, comparisonMode:'A', layoutMode:detachedScopes.length?'split':'combined', detachedScopes, dock:{order:['histogram','vectorscope','waveform']}, productLifecycle:'running', message:'', captureBackend:'dxgi', ...(scopeWindow?{scopeWindow}:{}) };
}

async function sendState(win, detachedScopes = [], scopeWindow) {
  win.webContents.send('state', initialState(detachedScopes, scopeWindow));
  await sleep(100);
}

async function main() {
  const dataDir = path.join(__dirname, '..', '..', '.cache', 'chart-layout-measure', String(process.pid));
  fs.mkdirSync(dataDir, { recursive: true });
  app.setPath('userData', path.join(dataDir, 'user-data'));
  app.setPath('sessionData', path.join(dataDir, 'session-data'));
  await app.whenReady();
  const commands=[];
  ipcMain.handle('command', (_event, action) => { commands.push(action); return action === 'get-shortcuts' ? { schemaVersion: 1, bindings: {} } : { ok: true }; });
  ipcMain.on('frame-done', () => {});
  const failures = [];
  const check = (name, pass, detail) => {
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(detail)}`);
    if (!pass) failures.push(name);
  };
  const wideShortWaveform = async (win, label) => {
    const result = await win.webContents.executeJavaScript(`(() => {
      const dock=document.querySelector('.scope-dock'),tile=document.querySelector('.scope-tile[data-scope="waveform"]'),wave=document.getElementById('wave');
      const width=tile.clientWidth-parseFloat(getComputedStyle(tile).paddingLeft)-parseFloat(getComputedStyle(tile).paddingRight);
      waveform({sw:1,sh:1,sample:new Uint8ClampedArray([120,120,120,255])});
      const backingWidth=Math.max(1,Math.round(wave.getBoundingClientRect().width*devicePixelRatio)),backingHeight=Math.max(1,Math.round(wave.getBoundingClientRect().height*devicePixelRatio));
      const probeWidth=backingWidth,probeHeight=backingHeight;
      const measureLabel=(text,x,align)=>{const probe=document.createElement('canvas');probe.width=probeWidth;probe.height=probeHeight;probe.getBoundingClientRect=()=>({width:wave.getBoundingClientRect().width,height:wave.getBoundingClientRect().height});probe.scopeLogicalWidth=320;probe.scopeLogicalHeight=160;const pctx=probe.getContext('2d');pctx.setTransform(probeWidth/320,0,0,probeHeight/160,0,0);chartLabel(pctx,text,x,159,align,'#ffffff');const pixels=pctx.getImageData(0,0,probeWidth,probeHeight).data;let minX=probeWidth,minY=probeHeight,maxX=-1,maxY=-1;for(let y=0;y<probeHeight;y++)for(let px=0;px<probeWidth;px++)if(pixels[(y*probeWidth+px)*4+3]){minX=Math.min(minX,px);minY=Math.min(minY,y);maxX=Math.max(maxX,px);maxY=Math.max(maxY,y);}return {width:maxX-minX+1,height:maxY-minY+1,left:minX,right:maxX,top:minY,bottom:maxY,inside:minX>=0&&minY>=0&&maxX<probeWidth&&maxY<probeHeight};};
      const centerLabel=measureLabel('50%',160,'center'),edgeLabels=[measureLabel('0%',8,'center'),measureLabel('100%',312,'center')];
      const tileRect=tile.getBoundingClientRect(),waveRect=wave.getBoundingClientRect(),paddingLeft=parseFloat(getComputedStyle(tile).paddingLeft),paddingRight=parseFloat(getComputedStyle(tile).paddingRight);
      return {layout:dock.dataset.scopeLayout,viewport:{width:innerWidth,height:innerHeight},devicePixelRatio,tile:{left:tileRect.left,right:tileRect.right,width:tile.clientWidth,height:tile.clientHeight,contentLeft:tileRect.left+paddingLeft},wave:{left:waveRect.left,right:waveRect.right,width:waveRect.width,height:waveRect.height,backingWidth:wave.width,backingHeight:wave.height},centerLabel,edgeLabels,availableWidth:width,backingWidth:probeWidth};
    })()`);
    const available = result.availableWidth;
    check(`${label} waveform fills tile width`, result.wave.width >= available - 3 && Math.abs(result.wave.left - result.tile.contentLeft) <= 2, result);
    check(`${label} waveform backing store matches CSS bounds`, Math.abs(result.wave.backingWidth-result.wave.width*result.devicePixelRatio)<3 && Math.abs(result.wave.backingHeight-result.wave.height*result.devicePixelRatio)<3, result.wave);
    check(`${label} waveform axis labels remain readable and inside canvas`, result.centerLabel.inside && result.centerLabel.width >= 7 && result.centerLabel.width <= 32 && result.centerLabel.height >= 6 && result.centerLabel.height <= 16 && result.edgeLabels.every((item,index)=>item.inside&&item.left>0&&item.right<result.backingWidth-1&&item.width>=(index?24:14)&&item.width<=(index?40:25)&&item.height>=6&&item.height<=16&&(index?item.right>result.backingWidth*.9:item.left<result.backingWidth*.1)), {center:result.centerLabel,edges:result.edgeLabels});
  };
  const panel = await open(640, 500);
  try {
    await sendState(panel);
    const firstUse = await measure(panel);
    check('first-use vector body >= 180px', firstUse.vector.width >= 180 && firstUse.vector.height >= 180, firstUse.vector);
    check('first-use waveform body >= 240x120px', firstUse.wave.width >= 240 && firstUse.wave.height >= 120, firstUse.wave);
    check('combined main keeps internal sidebar hidden and workspace wide', firstUse.sidebarHidden && firstUse.workspace.width >= 620, { sidebarHidden:firstUse.sidebarHidden,workspace:firstUse.workspace });
    const before = await measure(panel);
    await panel.webContents.executeJavaScript(`document.getElementById('sidebar-restore').click()`);
    await sleep(80);
    check('main reference entry issues external-panel toggle command',commands.includes('toggle-reference-panel'),commands);
    panel.webContents.send('state',{...initialState(),referencePanelOpen:true});
    await sleep(80);
    const after = await measure(panel);
    check('referencePanelOpen does not change main geometry', after.workspace.width===before.workspace.width&&after.vector.width===before.vector.width&&after.wave.width===before.wave.width, { before:{workspace:before.workspace,vector:before.vector,wave:before.wave},after:{workspace:after.workspace,vector:after.vector,wave:after.wave} });
    const entry = await panel.webContents.executeJavaScript(`({exists:!!document.getElementById('sidebar-restore'),expanded:document.getElementById('sidebar-restore')?.getAttribute('aria-expanded')})`);
    check('reference panel entry mirrors open state',entry,{exists:true,expanded:'true'});
  } finally { panel.destroy(); }

  const reference = await openReference(360,500);
  try {
    await sendState(reference);
    const firstUse=await measure(reference);
    const utilityShell=await reference.webContents.executeJavaScript(`(() => {const side=document.getElementById('sidebar'),pane=document.getElementById('reference-pane'),head=document.querySelector('.preview-panel .section-head'),r=head.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {sidebarVisible:!side.hidden&&getComputedStyle(side).display!=='none',paneVisible:!pane.hidden&&getComputedStyle(pane).display!=='none',headerHit:hit===head||head.contains(hit)};})()`);
    check('reference utility exposes its sidebar pane and header',utilityShell,{sidebarVisible:true,paneVisible:true,headerHit:true});
    check('reference utility onboarding stays outside main chart targets',firstUse.onboardingHidden===false&&firstUse.onboardingInReferencePane&&!firstUse.onboardingOverlapsCharts,{hidden:firstUse.onboardingHidden,inPane:firstUse.onboardingInReferencePane,overlaps:firstUse.onboardingOverlapsCharts});
    check('reference utility actions precede onboarding and remain visible and hit-testable',firstUse.actionsBeforeWelcome&&firstUse.actionsInPane&&firstUse.actionsAtInitialScroll&&firstUse.actionsHitTest.filter(item=>item.visible).length>=4&&firstUse.actionsHitTest.filter(item=>item.visible).every(item=>item.hit),{beforeWelcome:firstUse.actionsBeforeWelcome,inPane:firstUse.actionsInPane,initialScroll:firstUse.actionsAtInitialScroll,actions:firstUse.actionsHitTest});
    await reference.webContents.executeJavaScript(`document.querySelector('#ux-onboarding button:last-child')?.click()`);
    await sleep(120);
    const dismissed=await measure(reference);
    check('dismissed reference utility retains hit-testable actions',dismissed.actionsHitTest.filter(item=>item.visible).length>=4&&dismissed.actionsHitTest.filter(item=>item.visible).every(item=>item.hit),dismissed.actionsHitTest);
  } finally { reference.destroy(); }

  for (const view of ['histogram','vectorscope','waveform']) {
    const scope = await open(320, 240, view);
    try {
      await sendState(scope, ['histogram','vectorscope','waveform'], { id:view, detached:true, alwaysOnTop:true, minimized:false });
      const result = await measure(scope);
      const canvas = view==='histogram'?result.histCanvas:view==='vectorscope'?result.vector:result.wave;
      const headingFits=result.firstScopeHead.x>=-1&&result.firstScopeHead.y>=-1&&result.firstScopeHead.right<=result.viewport.width+1&&result.firstScopeHead.bottom<=result.viewport.height+1;
      const requiredControls=['scope-title-icon-'+view,'scope-window-top','scope-window-minimize','scope-popout',...(view==='histogram'?['hist-mode']:view==='waveform'?['wave-mode']:[])];
      const presentControls=new Set(result.utilityControls.flatMap(item=>item.id.split(/\s+/)));
      const controlsFit=requiredControls.every(id=>presentControls.has(id))&&result.utilityControls.every(item=>item.hit&&item.left>=-1&&item.top>=-1&&item.right<=result.viewport.width+1&&item.bottom<=result.viewport.height+1);
      const canvasFits=canvas.x>=-1&&canvas.y>=-1&&canvas.right<=result.viewport.width+1&&canvas.bottom<=result.viewport.height+1&&canvas.width>0&&canvas.height>0;
      const iconSize=result.scopeTitleIcons.length===1&&result.scopeTitleIcons[0].width===28&&result.scopeTitleIcons[0].height===28;
      check(`320px detached ${view} has no viewport overflow`, result.documentScrollWidth<=result.viewport.width+1, { viewport:result.viewport, scrollWidth:result.documentScrollWidth });
      check(`320px detached ${view} heading, required utilities and canvas fit and hit`, headingFits&&controlsFit&&canvasFits&&iconSize, { headingFits, controlsFit, requiredControls, presentControls:[...presentControls], canvasFits, iconSize, head:result.firstScopeHead, controls:result.utilityControls, canvas, titleIcons:result.scopeTitleIcons });
    } finally { scope.destroy(); }
  }

  for (const [width, height, view] of [[390, 280, 'waveform']]) {
    const scope = await open(width, height, view);
    try {
      const result = await measure(scope);
      check(`${width}px detached ${view} title controls fit`, !result.scopeControlOverflow && result.scopeTitleIcons.length===1 && result.scopeTitleIcons[0].width===28 && result.scopeTitleIcons[0].height===28, { rows:result.scopeTitleRows, controls:result.scopeTitleControls, icons:result.scopeTitleIcons });
    } finally { scope.destroy(); }
  }
  const large = await open(912, 847);
  try {
    await sendState(large);
    const result=await measure(large);
    const active=[result.histCanvas,result.vector,result.wave];
    check('912x847 initial-state combined layout retains established chart geometry', result.dock.height>700 && result.histCanvas.height>=80 && result.firstScopeHead.width>300 && result.vector.width>=290 && result.wave.width>=290 && active.every(canvas=>canvas.x>=8&&canvas.right<=result.dock.right+1), { viewport:result.viewport, dock:result.dock, histogram:result.histCanvas, head:result.firstScopeHead, vector:result.vector, wave:result.wave });
  } finally { large.destroy(); }

  const responsive = await open(1600, 360);
  try {
    await sendState(responsive);
    for (const layout of ['one','two','three']) {
      await sendState(responsive,layout==='one'?['histogram','vectorscope']:layout==='two'?['vectorscope']:[]);
      for (const [width,height] of [[1600,360],[1180,340],[1600,360]]) {
        responsive.setContentSize(width,height);
        await sleep(80);
        await wideShortWaveform(responsive,`combined ${layout} ${width}x${height}`);
      }
    }
    await responsive.webContents.executeJavaScript(`document.querySelector('.scope-focus[data-scope-focus="waveform"]').click()`);
    await sleep(80);
    await wideShortWaveform(responsive,'waveform focus');
  } finally { responsive.destroy(); }

  const detachedWide = await open(1400, 320, 'waveform');
  try {
    await sendState(detachedWide, ['histogram','vectorscope','waveform'], { id:'waveform', detached:true, alwaysOnTop:true, minimized:false });
    await sleep(80);
    await wideShortWaveform(detachedWide,'detached waveform');
  } finally { detachedWide.destroy(); }
  app.exit(failures.length ? 1 : 0);
}

main().catch(error => { console.error(error.stack || error); app.exit(1); });
