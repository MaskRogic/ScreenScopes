'use strict';

// UI-only acceptance: synthetic pixels, real Electron CSS, no desktop capture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { resolveAppVersion } = require('../version-source.cjs');
if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..', '..');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.electron_config_cache = path.resolve(root, '.cache', 'electron');
  let status=0;
  for(const locale of ['zh-CN','en-US']){
    const child=spawnSync(require('electron'),['--no-sandbox','--disable-gpu',`--lang=${locale}`,__filename,`--locale=${locale}`,...process.argv.slice(2)],{cwd:root,env,stdio:'inherit',windowsHide:true});
    if(child.error)throw child.error;
    if(child.status!==0){status=child.status??1;break;}
  }
  process.exit(status);
}
const { app, BrowserWindow, ipcMain } = require('electron');
const root = path.resolve(__dirname, '..', '..');
const expectedVersion = resolveAppVersion({ mainDir: path.resolve(__dirname, '..'), cwd: root });
const baseline = process.argv.find(arg => arg.startsWith('--baseline='))?.slice(11);
const locale=process.argv.find(arg=>arg.startsWith('--locale='))?.slice(9)||'zh-CN';
const evidence = path.join(root, '.cache', 'verification', 'ux');
const prefix = `compact-acceptance-${baseline || 'current'}-${locale}`;
app.disableHardwareAcceleration();
app.setPath('userData', path.join(root, '.cache', 'compact-ui-qa', String(process.pid)));
app.commandLine.appendSwitch('lang', locale);
// Both viewports scroll every menu control before testing all standalone views.
// Allow the complete accessibility pass to finish on a busy desktop host.
const timeout = setTimeout(() => { console.error('Compact UI acceptance timed out'); app.exit(1); }, 90000);
const commands = [], errors = [], failures = [];
function check(condition,scope,details){if(!condition)failures.push({scope,details:typeof details==='string'?details:JSON.stringify(details)});}
const snapshot = { source: 'bars', running: true, rate: 2, sampleWidth: 320, border: true, alwaysOnTop: true, rect: null, monitors: [], generation: 1, comparisonMode: 'A', layoutMode: 'combined', detachedScopes: [], dock: { order: ['histogram', 'vectorscope', 'waveform'] }, productLifecycle: 'running', message: '测试彩条 · 选择屏幕区域后开始实际捕获', captureBackend: 'dxgi', version: expectedVersion };
function fixture() {
  const width = 320, height = 180, bytes = new Uint8Array(width * height * 4);
  const colors = [[235,235,235],[235,235,16],[16,235,235],[16,235,16],[235,16,235],[235,16,16],[16,16,235],[16,16,16]];
  for (let y=0; y<height; y++) for(let x=0; x<width; x++) {
    const [r,g,b] = colors[Math.floor(x/40)], i=(y*width+x)*4;
    bytes[i]=b;bytes[i+1]=g;bytes[i+2]=r;bytes[i+3]=255;
  }
  return { ...require('../analyze.js').analyze({width,height,bytes,segments:[{x:0,y:0,width,height}],sampleWidth:320,includeRgba:false}), frameId:1,generation:1,actualRate:2,captureMs:0,encodeMs:0,roundTripMs:0,metrics:[],captureBackend:'dxgi',overlap:false };
}
function baselineRoot() {
  if (!baseline) return path.join(root,'prototype');
  assert.match(baseline,/^[a-f0-9]{7,40}$/);
  const target=path.join(root,'.cache','compact-ui-baseline',baseline,'prototype');
  fs.mkdirSync(target,{recursive:true});
  const gitArgs=['-c',`safe.directory=${root}`];
  const files=execFileSync('git',[...gitArgs,'ls-tree','-r','--name-only',baseline+':prototype'],{cwd:root,encoding:'utf8'}).trim().split(/\r?\n/).filter(file=>/\.(html|css|js|cjs)$/.test(file));
  for(const file of files){
    const destination=path.join(target,file);
    fs.mkdirSync(path.dirname(destination),{recursive:true});
    fs.writeFileSync(destination,execFileSync('git',[...gitArgs,'show',`${baseline}:prototype/${file}`],{cwd:root,maxBuffer:8*1024*1024}));
  }
  return target;
}
async function main() {
  await app.whenReady();fs.mkdirSync(evidence,{recursive:true});
  ipcMain.handle('command',(_event,action,value)=>{
    commands.push({action,value});
    if(action==='get-shortcuts')return{schemaVersion:1,bindings:{}};
    return {ok:true,canceled:true};
  });
  const uiRoot=baselineRoot(), results=[],scopeViews=[];
  for(const [width,height] of [[912,847],[640,500]]){
    const win=new BrowserWindow({width,height,useContentSize:true,frame:false,show:false,webPreferences:{preload:path.join(uiRoot,'preload.cjs'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:`compact-${process.pid}-${width}`}});
    win.setContentSize(width,height);
    win.webContents.on('console-message',(_event,level,message)=>{if(level===3)errors.push(message);});
    await win.loadFile(path.join(uiRoot,'index.html'));
    win.webContents.send('state',snapshot);win.webContents.send('frame',fixture());
    await win.webContents.executeJavaScript('new Promise(resolve=>setTimeout(resolve,100))');
    if(baseline){
      const observed=await win.webContents.executeJavaScript(`(()=>{const rect=n=>{if(!n)return null;const r=n.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};return{locale:ScopesI18n.locale,width:innerWidth,height:innerHeight,header:rect(document.querySelector('header')),main:rect(document.querySelector('main')),histogram:rect(document.getElementById('hist')),histogramTile:rect(document.querySelector('[data-scope="histogram"]')),vectorscope:rect(document.getElementById('vector')),waveform:rect(document.getElementById('wave'))};})()`);
      results.push({requestedWidth:width,requestedHeight:height,...observed});
      fs.writeFileSync(path.join(evidence,`${prefix}-${width}x${height}.png`),(await win.webContents.capturePage()).toPNG());
      await new Promise(resolve=>{win.once('closed',resolve);win.close();});
      continue;
    }
    const measured=await win.webContents.executeJavaScript(`(()=>{
      const rect=node=>{if(!node)return null;const r=node.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
      const visible=node=>{const s=getComputedStyle(node),r=node.getBoundingClientRect();let ancestor=node.parentElement;while(ancestor){if(ancestor.tagName==='DETAILS'&&!ancestor.open&&!(ancestor===node.parentElement&&node.tagName==='SUMMARY'))return false;ancestor=ancestor.parentElement;}return !node.hidden&&s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
      const footer=document.querySelector('footer.state-footer'),workspace=document.querySelector('main.workspace'),sidebar=document.getElementById('sidebar'),reference=document.getElementById('reference-pane');
      const controls=[...document.querySelectorAll('#main-toolbar button,#main-toolbar summary,#main-toolbar select,#main-toolbar label.icon-toggle')].filter(visible).map(node=>{const r=node.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return{id:node.id||node.getAttribute('aria-label')||node.textContent.trim(),...rect(node),hittable:hit===node||node.contains(hit)};});
      const intersects=(a,b)=>a.x<b.right&&a.right>b.x&&a.y<b.bottom&&a.bottom>b.y;
      const overlapped=[];for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++)if(intersects(controls[i],controls[j]))overlapped.push([controls[i].id,controls[j].id]);
      const pane=document.querySelector('#sidebar .side-pane:not([hidden])');
      const histCanvas=document.getElementById('hist'),stats=document.getElementById('statistics'),histTile=histCanvas.closest('.scope-tile'),vector=document.getElementById('vector'),wave=document.getElementById('wave');
      const canvasShape=node=>{const r=node.getBoundingClientRect(),s=getComputedStyle(node),ratio=node.width/node.height,renderedRatio=r.width/r.height;return{rect:rect(node),intrinsicRatio:ratio,renderedRatio,objectFit:s.objectFit,ratioPreserved:Math.abs(renderedRatio-ratio)<=Math.max(.04,ratio*.04)||s.objectFit==='contain'};};
      return {locale:ScopesI18n.locale,htmlLocale:document.documentElement.lang,width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,main:rect(workspace),toolbar:rect(document.getElementById('main-toolbar')),statusbar:rect(document.getElementById('status-bar')),footer:rect(footer),sidebar:rect(sidebar),sidebarScrollWidth:sidebar.scrollWidth,sidebarClientWidth:sidebar.clientWidth,referenceScrollWidth:reference.scrollWidth,referenceClientWidth:reference.clientWidth,sidePaneScrollWidth:pane?.scrollWidth??0,sidePaneClientWidth:pane?.clientWidth??0,hist:rect(histCanvas),histogramTile:rect(histTile),histogramStatistics:{...rect(stats),visible:visible(stats)},vector:canvasShape(vector),wave:canvasShape(wave),sourceB:rect(document.getElementById('source-reference')),footerText:footer?.textContent||'',footerVersion:document.getElementById('footer-version')?.textContent||'',topbarControls:controls,topbarOverlaps:overlapped};
    })()`);
    results.push(measured);
    measured.requestedWidth=width;measured.requestedHeight=height;
    fs.writeFileSync(path.join(evidence,`${prefix}-${width}x${height}.png`),(await win.webContents.capturePage()).toPNG());
    const scope=`${locale}/${width}x${height}`;
    check(measured.width===width&&Math.abs(measured.height-height)<=1,`${scope}:content-size`,measured);
    check(measured.locale===locale&&measured.htmlLocale===locale,`${scope}:locale`,measured);
    check(measured.main.y<=110,`${scope}:main-start-position`,measured.main);
    check(Math.abs(measured.footer.bottom-measured.height)<=2,`${scope}:footer-bottom`,measured.footer);
    check(measured.main.y>=0&&measured.main.bottom<=measured.height+1,`${scope}:workspace-bounds`,measured.main);
    check(measured.toolbar.height===44&&measured.statusbar.height===28&&measured.footer.height===23,`${scope}:shell-heights`,measured);
    check(measured.documentWidth<=width,`${scope}:document-horizontal-overflow`,measured.documentWidth);
    check(measured.topbarControls.length>0,`${scope}:topbar-controls-present`,measured.topbarControls);
    check(measured.topbarControls.every(control=>control.x>=0&&control.y>=0&&control.right<=width+1&&control.bottom<=measured.height+1),`${scope}:topbar-control-bounds`,measured.topbarControls);
    check(measured.topbarControls.every(control=>control.hittable),`${scope}:topbar-hit-test`,measured.topbarControls);
    const selectionLabel=await win.webContents.executeJavaScript(`(()=>{const button=document.getElementById('select');return{text:button.textContent.trim(),fullyVisible:button.scrollWidth<=button.clientWidth};})()`);
    check(selectionLabel.text===(locale==='en-US'?'Select region':'框选')&&selectionLabel.fullyVisible,`${scope}:selection-button-label`,selectionLabel);
    check(measured.topbarOverlaps.length===0,`${scope}:topbar-overlap`,measured.topbarOverlaps);
    check(measured.sidebarScrollWidth<=measured.sidebarClientWidth+1,`${scope}:sidebar-horizontal-overflow`,measured);
    check(measured.referenceScrollWidth<=measured.referenceClientWidth+1,`${scope}:reference-horizontal-overflow`,measured);
    check(measured.sidePaneScrollWidth<=measured.sidePaneClientWidth+1,`${scope}:active-pane-horizontal-overflow`,measured);
    check(measured.hist.y+20<height&&measured.hist.height>40,`${scope}:histogram-visible`,measured.hist);
    check([measured.vector,measured.wave].some(scope=>scope?.rect&&scope.rect.y<height-23&&scope.rect.height>40),`${scope}:lower-scope-visible`,{vector:measured.vector,wave:measured.wave});
    check(measured.histogramStatistics.visible&&measured.histogramStatistics.height>0&&measured.histogramStatistics.y>=measured.histogramTile.y&&measured.histogramStatistics.bottom<=measured.histogramTile.bottom+1,`${scope}:histogram-statistics-visible-in-tile`,{stats:measured.histogramStatistics,tile:measured.histogramTile});
    check(measured.vector.ratioPreserved,`${scope}:vectorscope-aspect-ratio`,measured.vector);
    check(measured.wave.ratioPreserved,`${scope}:waveform-aspect-ratio`,measured.wave);
    check(measured.sourceB.width>0,`${scope}:reference-source-visible`,measured.sourceB);
    check(!measured.footerText.includes('generation'),`${scope}:no-debug-footer`,measured.footerText);
    check(measured.footerVersion===expectedVersion,`${scope}:footer-version`,{expectedVersion,actual:measured.footerVersion});
    const mainSidebar=await win.webContents.executeJavaScript(`({hidden:document.getElementById('sidebar').hidden,workspace:document.querySelector('main.workspace').getBoundingClientRect().width})`);
    check(mainSidebar.hidden&&mainSidebar.workspace>=width-2,`${scope}:main-sidebar-hidden-full-width`,mainSidebar);
    fs.writeFileSync(path.join(evidence,`${prefix}-${width}x${height}-focus.png`),(await win.webContents.capturePage()).toPNG());
    let behaviorResult;
    try{behaviorResult=await win.webContents.executeJavaScript(`(async()=>{
      const visible=node=>{const s=getComputedStyle(node),r=node.getBoundingClientRect();return !node.hidden&&s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
      const insideViewport=r=>r.left>=0&&r.top>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;
      const click=node=>{if(!node)throw Error('missing interactive control');const r=node.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);if(hit!==node&&!node.contains(hit))throw Error('control is obscured: '+(node.id||node.textContent));node.click();};
      const more=document.getElementById('more-menu');click(more.querySelector('summary'));await new Promise(requestAnimationFrame);const menu=document.querySelector('#more-menu .menu-panel'),menuRect=menu.getBoundingClientRect();
      const menuControls=[...menu.querySelectorAll('button,summary,select,input')].filter(visible).map(node=>{const r=node.getBoundingClientRect(),inside=insideViewport(r),clipped=r.top<menuRect.top||r.bottom>menuRect.bottom||r.left<menuRect.left||r.right>menuRect.right,hit=inside&&!clipped&&(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===node||node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)));return{id:node.id||node.textContent.trim(),inside,clipped,hit};});
      const reachable=[];
      for(const node of [...menu.querySelectorAll('button,summary,select,input')].filter(visible)){
        node.scrollIntoView({block:'nearest'});await new Promise(requestAnimationFrame);
        const r=node.getBoundingClientRect(),bounds=menu.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        reachable.push({id:node.id||node.textContent.trim(),inside:insideViewport(r)&&r.top>=bounds.top&&r.bottom<=bounds.bottom,hit:hit===node||node.contains(hit),hitTarget:hit?.id||hit?.className||hit?.tagName||null});
      }
      menu.scrollTop=0;
      const menuState={open:more.open,visible:visible(menu),insideViewport:insideViewport(menuRect),scrollable:menu.scrollHeight>menu.clientHeight+1,controls:menuControls,reachable};
      click(more.querySelector('summary'));
      return{menu:menuState};
    })()`);}catch(error){behaviorResult={error:error.message,menu:{controls:[]}};}
    check(behaviorResult.menu.open&&behaviorResult.menu.visible&&behaviorResult.menu.insideViewport,`${scope}:more-menu-open`,behaviorResult.menu);
    check(behaviorResult.menu.controls.length>0&&behaviorResult.menu.controls.some(control=>control.inside&&control.hit),`${scope}:more-menu-hit-test`,behaviorResult.menu);
    check(behaviorResult.menu.reachable?.length>0&&behaviorResult.menu.reachable.every(control=>control.inside&&control.hit),`${scope}:more-menu-scroll-reachability`,behaviorResult.menu.reachable);
    await win.webContents.executeJavaScript(`(()=>{const menu=document.getElementById('more-menu');if(menu?.open)menu.open=false;document.body.focus();return{menuOpen:Boolean(menu?.open),activeId:document.activeElement?.id||null};})()`);
    const warningText='Synthetic warning fixture: capture is paused because the display configuration changed; select the region again to continue sampling.';
    const warningState={...snapshot,productLifecycle:'error',productError:warningText};
    win.webContents.send('state',warningState);
    const warning=await win.webContents.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>{const node=document.getElementById('status-warning'),r=node.getBoundingClientRect(),s=getComputedStyle(node),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);resolve({x:r.x,y:r.y,width:r.width,height:r.height,visible:!node.hidden&&s.display!=='none'&&r.width>0&&r.height>0,text:node.textContent,inside:r.left>=0&&r.top>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1,hit:hit===node||node.contains(hit),unclipped:node.scrollWidth<=node.clientWidth+1});}))`);
    check(warning.visible&&warning.inside&&warning.hit&&warning.text===warningText,`${scope}:warning-visible`,warning);
    win.show();win.focus();win.webContents.focus();
    win.webContents.sendInputEvent({type:'mouseMove',x:Math.round(warning.x+warning.width/2),y:Math.round(warning.y+warning.height/2)});
    await new Promise(resolve=>setTimeout(resolve,120));
    const expandedWarning=await win.webContents.executeJavaScript(`(async()=>{const node=document.getElementById('status-warning');let hovered=false;for(let i=0;i<5&&!hovered;i++){await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));hovered=node.matches(':hover');}const r=node.getBoundingClientRect(),s=getComputedStyle(node),hit=document.elementFromPoint(Math.min(innerWidth-1,Math.max(0,r.x+r.width/2)),Math.min(innerHeight-1,Math.max(0,r.y+r.height/2)));return{hovered,position:s.position,whiteSpace:s.whiteSpace,width:r.width,height:r.height,right:r.right,bottom:r.bottom,inside:r.left>=0&&r.top>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1,unclipped:node.scrollWidth<=node.clientWidth+1,activeId:document.activeElement?.id||null,elementFromPoint:hit?.id||hit?.className||hit?.tagName||null,moreMenuOpen:Boolean(document.getElementById('more-menu')?.open)};})()`);
    check(expandedWarning.hovered&&expandedWarning.position==='absolute'&&expandedWarning.whiteSpace==='normal'&&expandedWarning.width>warning.width&&expandedWarning.inside&&expandedWarning.unclipped,`${scope}:warning-hover-expansion`,{warning,expandedWarning});
    measured.behavior={mainSidebar,menu:behaviorResult.menu,warning,expandedWarning};
    await new Promise(resolve=>{win.once('closed',resolve);win.close();});
  }
  const reference=new BrowserWindow({width:360,height:500,useContentSize:true,frame:false,show:false,webPreferences:{preload:path.join(uiRoot,'preload.cjs'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:`compact-${process.pid}-reference`}});
  await reference.loadFile(path.join(uiRoot,'index.html'),{query:{utility:'reference'}});
  reference.webContents.send('state',{...snapshot,referencePanelOpen:true});
  await reference.webContents.executeJavaScript('new Promise(resolve=>setTimeout(resolve,100))');
  const referenceTabs=await reference.webContents.executeJavaScript(`(async()=>{const visible=node=>{const s=getComputedStyle(node),r=node.getBoundingClientRect();return !node.hidden&&s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};const click=node=>{if(!node)throw Error('missing reference control');const r=node.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);if(hit!==node&&!node.contains(hit))throw Error('reference control obscured');node.click();};click(document.getElementById('tab-measure'));await new Promise(requestAnimationFrame);const measure=document.getElementById('measure-pane'),reference=document.getElementById('reference-pane'),result={measureSelected:document.getElementById('tab-measure').getAttribute('aria-selected')==='true',measureVisible:visible(measure),referenceHidden:!visible(reference)};click(document.getElementById('tab-reference'));await new Promise(requestAnimationFrame);result.referenceSelected=document.getElementById('tab-reference').getAttribute('aria-selected')==='true';result.referenceVisible=visible(reference);result.measureHidden=!visible(measure);return result;})()`);
  check(referenceTabs.measureSelected&&referenceTabs.measureVisible&&referenceTabs.referenceHidden&&referenceTabs.referenceSelected&&referenceTabs.referenceVisible&&referenceTabs.measureHidden,'reference-utility-sidebar-tab-clicks',referenceTabs);
  await new Promise(resolve=>{reference.once('closed',resolve);reference.close();});
  if(!baseline)check(errors.length===0,'renderer-console-errors',errors);
  for(const view of baseline?[]:['histogram','vectorscope','waveform']){
    const win=new BrowserWindow({width:640,height:500,useContentSize:true,frame:false,show:false,webPreferences:{preload:path.join(uiRoot,'preload.cjs'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:`compact-${process.pid}-${locale}-${view}`}});
    win.setContentSize(640,500);await win.loadFile(path.join(uiRoot,'index.html'),{search:`?view=${view}`});win.webContents.send('state',snapshot);win.webContents.send('frame',fixture());
    await win.webContents.executeJavaScript('new Promise(resolve=>setTimeout(resolve,60))');
    const viewResult=await win.webContents.executeJavaScript(`(()=>{const visible=n=>{const s=getComputedStyle(n),r=n.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};const ids={histogram:'hist',vectorscope:'vector',waveform:'wave'},own=document.getElementById(ids[${JSON.stringify(view)}]);return{locale:ScopesI18n.locale,view:document.body.dataset.view,headerHidden:!visible(document.querySelector('header')),statusbarHidden:!visible(document.getElementById('status-bar')),footerHidden:!visible(document.querySelector('footer.state-footer')),ownVisible:visible(own),ownRect:(()=>{const r=own.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};})(),otherScopesHidden:[...document.querySelectorAll('.scope-tile canvas')].filter(n=>n!==own).every(n=>!visible(n)),withinViewport:own.getBoundingClientRect().left>=0&&own.getBoundingClientRect().top>=0&&own.getBoundingClientRect().right<=innerWidth+1&&own.getBoundingClientRect().bottom<=innerHeight+1};})()`);
    check(viewResult.locale===locale&&viewResult.view===view&&viewResult.headerHidden&&viewResult.statusbarHidden&&viewResult.footerHidden&&viewResult.ownVisible&&viewResult.otherScopesHidden&&viewResult.withinViewport,`${locale}/scope-${view}:independent-view`,viewResult);
    scopeViews.push(viewResult);await new Promise(resolve=>{win.once('closed',resolve);win.close();});
  }
  const report={status:baseline?'observed':failures.length?'failed':'ok',baseline:baseline||null,locale,syntheticOnly:true,desktopCaptured:false,originalReferencePixelsPersisted:false,results,scopeViews,commands,failures};
  fs.writeFileSync(path.join(evidence,`${prefix}-layout.json`),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({status:report.status,baseline:report.baseline,locale,dimensions:results.map(result=>`${result.width}x${result.requestedHeight}`),failureCount:failures.length,failures:failures.map(({scope,details})=>({scope,details:details.slice(0,240)}))}));clearTimeout(timeout);app.exit(baseline?0:failures.length?1:0);
}
main().catch(error=>{console.error(error.stack);clearTimeout(timeout);app.exit(1);});
