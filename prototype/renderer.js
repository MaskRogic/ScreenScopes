const $=id=>document.getElementById(id),all=selector=>Array.from(document.querySelectorAll(selector)),referenceWorker=new Worker('reference-worker.js');
const query=new URLSearchParams(location.search),viewMode=query.get('view')||'combined',referencePanel=query.get('utility')==='reference';document.body.dataset.view=viewMode;document.body.dataset.referencePanel=String(referencePanel);
const i18n=window.ScopesI18n;i18n.apply(document);const t=key=>i18n.t(key);
const chartLabelKeys={histogram:'chart.histogram',vectorscope:'chart.vector',waveform:'chart.waveform'};
document.querySelector('.source-switch')?.setAttribute('aria-label',t('label.source'));
document.querySelector('.sidebar-footer')?.remove();
const tabLabels=[['tab-reference','sidebar.reference','reference'],['tab-measure','sidebar.measure','measure']];
for(const [id,key,pane] of tabLabels){const button=$(id);if(!button)continue;button.setAttribute('role','tab');button.setAttribute('aria-controls',`${pane}-pane`);button.tabIndex=button.getAttribute('aria-selected')==='true'?0:-1;const textNode=button.firstChild;if(textNode?.nodeType===Node.TEXT_NODE)textNode.nodeValue=`${t(key)} `;}
const comparisonSource=$('comparison-mode');if(comparisonSource)comparisonSource.setAttribute('aria-label',t('label.comparisonSource'));
const selectionGroupTitle=document.querySelector('.menu-group[aria-labelledby="selection-adjustment-title"]');if(selectionGroupTitle){const heading=selectionGroupTitle.querySelector('h3');if(heading){heading.id='selection-menu-title';selectionGroupTitle.setAttribute('aria-labelledby',heading.id);}}
const messageNode=$('message');if(messageNode){messageNode.setAttribute('role','status');messageNode.setAttribute('aria-live','polite');}
for(const [id,key] of [['border','label.border'],['top','label.top']]){const input=$(id);const label=input?.closest('label');if(label){label.title=t(key);label.setAttribute('aria-label',t(key));}}
const localizedText=[['#rate + small','label.perSecond'],['.menu-row:has(#sample) > span:first-child','label.sample'],['#selection-adjustment-title','label.selectionAdjustment'],['#selection-adjustment small','message.selectionFine'],['#apply-selection-adjustment','action.applySelection'],['#reset-selection-adjustment','action.reset'],['#layout-split-all','action.splitAll'],['#layout-attach-all','action.attachAll'],['#layout-tile','action.tile'],['#more-menu > summary','action.more'],['#window-minimize','action.minimizeWindow'],['#window-close','action.closeWindow'],['#sidebar-collapse','action.collapseSidebar'],['#sidebar-restore','action.restoreSidebar']];
const iconOnlySelectors=new Set(['#more-menu > summary','#window-minimize','#window-close','#sidebar-collapse','#sidebar-restore']);
for(const [selector,key] of localizedText){const node=document.querySelector(selector);if(!node)continue;if(iconOnlySelectors.has(selector)){node.title=t(key);node.setAttribute('aria-label',t(key));}else node.textContent=t(key);}
for(const [id,key] of [['selection-width','label.width'],['selection-height','label.height']]){const input=$(id);const label=input?.closest('label');if(label&&label.firstChild?.nodeType===Node.TEXT_NODE)label.firstChild.nodeValue=`${t(key)}`;}
let state={},latest=null,metadata=null,frameStarted=0,lastFrameAt=0,lastDimensions=null,sidebarPage='reference',focusMode=false,minimizedScope=false;
const referenceStore=window.ReferenceSession.createStore();
let comparisonMode='A',referenceRequestId=0;
const pendingReferences=new Map();
let notificationTimer=null,notificationUndo=null;
function dismissNotification(){clearTimeout(notificationTimer);notificationTimer=null;notificationUndo=null;$('notification').hidden=true;}
function showNotification(message,{error=false,undo=null}={}){
  clearTimeout(notificationTimer);notificationUndo=undo;
  const node=$('notification');node.hidden=false;node.dataset.error=String(error);setText('notification-text',message);$('notification-undo').hidden=!undo;
  if(!error)notificationTimer=setTimeout(dismissNotification,undo?10000:5000);
}
$('notification-close').addEventListener('click',dismissNotification);
$('notification-undo').addEventListener('click',()=>{const undo=notificationUndo;dismissNotification();if(undo)undo();});
let benchmarkReference=null,benchmarkReferenceReady=false;
const channelColors={R:'#ff5050',G:'#50ef70',B:'#508aff',LUMA:'#9ce1c4',RGB:'#bac7ce'};
const chartSurfaces=new Map();
let vectorReferenceRasterizations=0;
let waveformReferenceEntry=null,waveformReferenceRasterizations=0;
function releaseRasterEntry(entry){for(const canvas of entry?.canvases||[entry?.canvas])if(canvas){canvas.width=1;canvas.height=1;}}
function clearVectorReferenceCache(){releaseRasterEntry(vector.referenceEntry);vector.referenceEntry=null;}
function clearWaveformReferenceCache(){releaseRasterEntry(waveformReferenceEntry);waveformReferenceEntry=null;}
function clearReferenceRasterCaches(){clearVectorReferenceCache();clearWaveformReferenceCache();}
function getChartSurface(canvas,logicalWidth,logicalHeight){
  let surface=chartSurfaces.get(canvas);
  if(!surface){surface=window.DisplaySurfaces.create(canvas,logicalWidth,logicalHeight);chartSurfaces.set(canvas,surface);}
  if(surface.resize(logicalWidth,logicalHeight)){if(canvas.id==='vector')clearVectorReferenceCache();if(canvas.id==='wave')clearWaveformReferenceCache();}return surface;
}
let metricsAt=-Infinity;
const lifecycleText={starting:'status.ready',ready:'status.ready',running:'status.running',paused:'status.paused',stopped:'status.paused',stopping:'status.paused','recovery-required':'status.recovery',error:'status.error',demo:'status.demo',static:'status.static'};
function setText(target,value){const node=typeof target==='string'?$(target):target;if(node)node.textContent=value;return node;}
function sourceKey(source=state.source){if(source==='reference')return 'reference';if(source==='image')return 'reference';return source||'bars';}
function currentSource(next=state){return comparisonMode==='B'?'reference':sourceKey(next.source);}
function sourceText(source=currentSource()){if(source==='bars')return t('source.bars');if(source==='reference')return t('source.reference');return t('source.screen');}
function lifecycleTextValue(next=state,source=currentSource(next)){
  if(next.productError||next.productLifecycle==='error')return t('status.error');
  if(next.productLifecycle==='recovery-required')return t('status.recovery');
  if(source==='reference')return t('status.static');
  if(next.autoPausedReason==='no-visible-chart-consumers')return t('status.autoStandby');
  if(next.running===false)return t('status.paused');
  if(source==='bars')return t('status.demo');
  const key=next.productLifecycle|| (next.running?'running':'paused');
  return t(lifecycleText[key]||'status.paused');
}
function formatRate(rate){return Number.isFinite(Number(rate))&&Number(rate)>0?`${Number(rate).toFixed(2)} Hz`:'—';}
function formatTime(timestamp){if(!timestamp)return '—';const date=new Date(timestamp);return Number.isNaN(date.getTime())?'—':date.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});}
function backendText(value=state.captureBackend||metadata?.captureBackend){return value==='dxgi'?'DXGI':value==='gdi'?'GDI':value==='electron'?'Electron':value||'—';}
function warningText(next=state,frame=metadata){if(next.productError||next.productLifecycle==='error')return localizeRuntimeMessage(next.productError||t('status.error'));if(next.productLifecycle==='recovery-required')return localizeRuntimeMessage(next.recoveryReason||t('message.topology'));const warnings=[];if(next.autoPausedReason==='no-visible-chart-consumers')warnings.push(t('status.autoPausedNoViews'));if(currentSource(next)==='screen'&&frame?.overlap)warnings.push(t('warning.overlap'));if(next.captureProtectionWarning)warnings.push(t('warning.captureExclusionUnavailable'));return warnings.join(' ');}
function projectStatus(next=state,frame=metadata){
  const source=currentSource(next),label=sourceText(source),life=lifecycleTextValue(next,source),sampling=source==='screen'&&next.running&&!next.autoPausedReason,rate=sampling?formatRate(frame?.actualRate):'—',updated=source==='reference'?t('status.static'):lastFrameAt?formatTime(lastFrameAt):'—',backend=backendText(frame?.captureBackend||next.captureBackend),reference=source==='reference'?activeB():null,dimensions=reference?`${reference.width} × ${reference.height}`:source==='screen'&&next.rect?`${next.rect.width} × ${next.rect.height}`:lastDimensions?`${lastDimensions.width} × ${lastDimensions.height}`:'—';
  for(const [id,value] of [['status-source',label],['status-lifecycle',life],['status-rate',rate],['status-updated',updated],['status-backend',backend],['dimensions',dimensions],['footer-source',label],['footer-backend',backend],['footer-version',next.version||t('app.version')],['source-reference-count',String(referenceStore.size)]])setText(id,value);
  const statusSource=$('status-source'),statusBackend=$('status-backend');if(statusSource)statusSource.hidden=true;if(statusBackend)statusBackend.hidden=true;
  const warning=warningText(next,frame);for(const node of [$('warning'),$('status-warning'),...all('[data-status-warning]')].filter(Boolean)){node.hidden=!warning;setText(node,warning);}
  const recovery=next.productLifecycle==='recovery-required',error=Boolean(next.productError||next.productLifecycle==='error'),overlap=source==='screen'&&Boolean(frame?.overlap);
  const reselect=$('status-reselect');if(reselect)reselect.hidden=!recovery;
  const retry=$('status-retry');if(retry)retry.hidden=!error;
  const move=$('move-out');if(move)move.hidden=!overlap;
  const diagnostic=$('status-diagnostic');if(diagnostic)diagnostic.hidden=!(recovery||error);
  for(const button of [$('source-screen'),$('source-reference'),$('source-bars'),$('bars')].filter(Boolean)){const buttonSource=button.dataset.source||button.id.replace(/^source-/,'');const active=source===buttonSource;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));}
  const referenceButton=$('source-reference');if(referenceButton)referenceButton.disabled=!activeB();
  if(referenceButton)referenceButton.title=`${t('action.viewReference')} · ${t('reference.b')}`;
  for(const count of all('[data-reference-count]'))count.textContent=String(referenceStore.size);
  const status=$('run-status');if(status){status.textContent=life;status.dataset.lifecycle=next.productLifecycle||life;status.dataset.source=source;}
  const pause=$('pause');if(pause){pause.disabled=comparisonMode==='B';if(comparisonMode==='B')pause.textContent=t('action.samplingUnavailable');pause.title=comparisonMode==='B'?t('message.referenceStatic'):next.autoPausedReason?`${t('status.standbyRestoreHint')} · ${t('status.autoPausedNoViews')}`:'';}
  const referenceRecord=source==='reference'?currentReference():null;
  setText('region',reference?`${label} · ${referenceRecord?.name||''} · ${reference.width} × ${reference.height}`:source==='reference'?t('reference.noImage'):source==='bars'?t('region.bars'):next.rect?`(${next.rect.x}, ${next.rect.y}) · ${next.rect.width} × ${next.rect.height}`:'—');
  if(viewMode!=='combined'){
    document.title=`${t(chartLabelKeys[viewMode])} · ${label}`;
    const freshness=source==='reference'?referenceRecord?.name||t('reference.noImage'):lastFrameAt?t('status.lastFrame').replace('{age}',String(Math.max(0,Math.floor((Date.now()-lastFrameAt)/1000)))):t('status.noFrame');
    const text=[label,life,sampling?rate:'',freshness,warning].filter(Boolean).join(' · ');
    setText('scope-status',text);$('scope-status').title=text;
    const announcement=[label,life,warning].filter(Boolean).join(' · ');
    const announcer=$('scope-status-announcer');if(announcer&&announcer.textContent!==announcement)announcer.textContent=announcement;
    const pauseButton=document.querySelector('[data-scope-control-action="pause"]');if(pauseButton){const referenceOnly=comparisonMode==='B';pauseButton.textContent=t(referenceOnly?'action.samplingUnavailable':state.running?'action.pause':'action.resume');pauseButton.disabled=referenceOnly;pauseButton.title=referenceOnly?t('message.referenceStatic'):state.autoPausedReason?`${t('status.standbyRestoreHint')} · ${t('status.autoPausedNoViews')}`:t('action.pause');pauseButton.setAttribute('aria-label',`${pauseButton.textContent} · ${t('label.globalScopeActions')}`);}
  }
  updateScopeManagement(next);
  const footer=$('state-detail');if(footer){const summary=`${label} · ${backend}`;if($('footer-source')||$('footer-backend')||$('footer-version')){const version=$('footer-version');if(version)version.textContent=next.version||t('app.version');}else footer.textContent=summary;}
}
function updateScopeManagement(next=state){
  const scopes=next.scopeWindows||{};
  for(const row of all('[data-scope-management]')){
    const id=row.dataset.scopeManagement,detached=next.detachedScopes?.includes(id)===true,scope=scopes[id]||{},mini=scope.minimized===true;
    let status=row.querySelector('[data-scope-state]');if(!status){status=document.createElement('span');status.dataset.scopeState='';row.append(status);}
    if(status){const key=detached?(mini?'scope.state.icon':'scope.state.independent'):'scope.state.docked';status.textContent=t(key);}
    let actions=row.querySelector(':scope > .scope-management-actions');
    if(!actions){actions=document.createElement('div');actions.className='scope-management-actions';for(const button of [...row.querySelectorAll(':scope > button')])actions.append(button);row.append(actions);}
    if(!row.dataset.controlsInstalled){
      const chartLabel=row.querySelector('[data-i18n]')?.textContent||id;
      for(const [command,key] of [['focus','action.focusScope'],['restore','action.restoreScope'],['detach','action.detachScope'],['minimize','action.minimizeScope'],['attach','action.attachScope'],['top','action.top']]){
        let button=actions.querySelector(`[data-scope-command="${command}"]`);
        if(!button){button=document.createElement('button');button.type='button';button.dataset.scopeAction=id;button.dataset.scopeCommand=command;actions.append(button);}
        button.textContent=t(key);button.title=`${t(key)} · ${chartLabel}`;button.setAttribute('aria-label',`${t(key)} · ${chartLabel}`);
        if(button.dataset.bound==='true')continue;
        button.dataset.bound='true';button.addEventListener('click',()=>{
          const current=state.scopeWindows?.[id]||{},action=button.dataset.scopeCommand;
          if(action==='focus'&&!current.detached){const tile=document.querySelector(`.scope-tile[data-scope="${id}"]`);tile?.scrollIntoView({block:'nearest'});tile?.setAttribute('tabindex','-1');tile?.focus();return;}
          const commandName=action==='detach'?'detach-scope':action==='attach'?'attach-scope':action==='top'?'scope-top':action==='minimize'?'scope-minimize':'scope-restore';
          const command=action==='focus'&&current.detached&&!current.minimized?'scope-focus':commandName;
          const value=action==='top'?{id,topmost:current.alwaysOnTop===false}:action==='attach'?id:{id,focus:true};
          window.scopes.command(command,value).catch(error=>comparisonError('scope.commandFailed',error));
        });
      }
    }
    const focus=row.querySelector('[data-scope-command="focus"]');if(focus){focus.textContent=t('action.focusScope');focus.hidden=mini;}
    const restore=row.querySelector('[data-scope-command="restore"]');if(restore)restore.hidden=!mini;
    const detach=row.querySelector('[data-scope-command="detach"]');if(detach)detach.hidden=detached;
    const minimize=row.querySelector('[data-scope-command="minimize"]');if(minimize)minimize.hidden=!detached||mini;
    const attach=row.querySelector('[data-scope-command="attach"]');if(attach)attach.hidden=!detached;
    const top=row.querySelector('[data-scope-command="top"]');if(top){top.hidden=!detached;top.setAttribute('aria-pressed',String(scope.alwaysOnTop!==false));top.title=t('action.toggleTop');}
  }
}
function clearRenderedData(){latest=null;clearReferenceRasterCaches();metricsAt=-Infinity;lastFrameAt=0;lastDimensions=null;if(!minimizedScope)for(const id of ['hist','vector','wave','preview'])if($(id))blank(id);setText('statistics',t('message.noPixels'));if($('metrics'))$('metrics').replaceChildren();setText('dimensions','—');projectStatus(state,null);}
function blendPixel(buffer,index,r,g,b,alpha,screen=false){
  if(screen){
    buffer[index]=255-(255-buffer[index])*(1-alpha*r/255);
    buffer[index+1]=255-(255-buffer[index+1])*(1-alpha*g/255);
    buffer[index+2]=255-(255-buffer[index+2])*(1-alpha*b/255);buffer[index+3]=255;return;
  }
  const dstA=buffer[index+3]/255,srcA=alpha,outA=srcA+dstA*(1-srcA);if(outA<=0)return;
  buffer[index]=(r*srcA+buffer[index]*dstA*(1-srcA))/outA;
  buffer[index+1]=(g*srcA+buffer[index+1]*dstA*(1-srcA))/outA;
  buffer[index+2]=(b*srcA+buffer[index+2]*dstA*(1-srcA))/outA;buffer[index+3]=outA*255;
}
function stamp(buffer,width,height,x,y,w,h,r,g,b,alpha,screen=false){
  const xEnd=x+w,yEnd=y+h,left=Math.floor(x),top=Math.floor(y),right=Math.ceil(xEnd),bottom=Math.ceil(yEnd),startX=Math.max(0,left),endX=Math.min(width,right),startY=Math.max(0,top),endY=Math.min(height,bottom);
  for(let py=startY;py<endY;py++){
    const cy=Math.max(0,Math.min(yEnd,py+1)-Math.max(y,py));
    for(let px=startX;px<endX;px++){
    const cx=Math.max(0,Math.min(xEnd,px+1)-Math.max(x,px)),cover=cx*cy;
    if(cover)blendPixel(buffer,(py*width+px)*4,r,g,b,alpha*cover,screen);
    }
  }
}
function blank(id){const c=$(id),ctx=c.getContext('2d');ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,c.width,c.height);ctx.restore();}
function currentReference(){return referenceStore.selected();}
function activeB(){return currentReference()?.analysis||benchmarkReference||null;}
function selectedData(){return window.ReferenceComparison.comparisonData(latest,activeB(),comparisonMode);}
function renderSelectedData(){const data=selectedData();draw(data);metricsAt=-Infinity;if(viewMode==='combined'&&data)measurement(data,0);else if(!data)$('metrics')?.replaceChildren();projectStatus(state,metadata);return data;}
function referenceStatus(key,detail='',options={}){const message=t(key),text=detail?`${message} · ${detail}`:message;$('comparison-status').textContent=text;showNotification(text,options);}
function comparisonError(key,error){
  const detail=String(error?.message||error||'');
  const text=detail?`${t(key)}：${detail}`:t(key);$('comparison-status').textContent=text;showNotification(text,{error:true});
}
let scopeTransitionTimer=null;
function animateScopeRefresh(){
  if(minimizedScope)return;
  if(scopeTransitionTimer)clearTimeout(scopeTransitionTimer);
  const tiles=Array.from(document.querySelectorAll('.scope-tile'));
  for(const tile of tiles){tile.classList.remove('scope-refreshing');void tile.offsetWidth;tile.classList.add('scope-refreshing');}
  scopeTransitionTimer=setTimeout(()=>{for(const tile of tiles)tile.classList.remove('scope-refreshing');scopeTransitionTimer=null;},180);
}
const referenceRecoveryKey='screen-scopes.reference-recovery.v1';
let deferredReferenceGroup=null,recoveryDialog=null;
function discardDeferredRecovery(){
  deferredReferenceGroup=null;
  restoreReferenceSession.hidden=true;
  restoreReferenceSession.onclick=null;
  if(recoveryDialog?.open)recoveryDialog.close();
}
function persistReferenceRecovery(){try{const group=referenceStore.exportGroup();if(group.references.length)localStorage.setItem(referenceRecoveryKey,JSON.stringify(group));else localStorage.removeItem(referenceRecoveryKey);}catch(error){comparisonError('reference.error.persist',error);}}
function syncReferenceGroup(){
  if(viewMode!=='combined')return;
  window.scopes.command('sync-reference-group',referenceStore.exportGroup()).catch(error=>comparisonError('reference.error.group',error));
}
function syncReferenceSelection(){
  if(viewMode!=='combined')return;
  const selectedId=referenceStore.selected()?.id||null;
  window.scopes.command('sync-reference-selection',selectedId).catch(error=>comparisonError('reference.error.group',error));
}
function drawReferenceThumbnail(canvas,analysis){
  canvas.width=analysis.sw;canvas.height=analysis.sh;canvas.getContext('2d').putImageData(new ImageData(analysis.sample,analysis.sw,analysis.sh),0,0);
}
function renderReferenceList(){
  if(viewMode!=='combined'){projectStatus(state,metadata);return;}
  const list=$('reference-list');list.replaceChildren();
  const summaries=referenceStore.list();
  const compactSelect=$('compact-reference-select');
  if(compactSelect){
    compactSelect.replaceChildren();
    const empty=document.createElement('option');empty.value='';empty.textContent=summaries.length?t('reference.none'):t('reference.noImage');compactSelect.append(empty);
    for(const summary of summaries){const option=document.createElement('option');option.value=summary.id;option.textContent=`${summary.name} · ${summary.width}×${summary.height}`;compactSelect.append(option);}
    compactSelect.value=currentReference()?.id||'';compactSelect.disabled=!summaries.length;
    $('compact-reference-remove').disabled=!currentReference();
  }
  $('replace-reference').disabled=!currentReference();
  projectStatus(state,metadata);
  const hint=$('reference-drop-hint');if(hint)hint.hidden=Boolean(summaries.length||pendingReferences.size);
  if(!summaries.length&&!pendingReferences.size){return;}
  for(const pending of pendingReferences.values()){
    const card=document.createElement('article');card.className='reference-card is-processing';
    const preview=document.createElement('div');preview.className='reference-card-preview pending-preview';preview.textContent='…';
    const meta=document.createElement('div');meta.className='reference-card-meta';
    const name=document.createElement('strong');name.textContent=pending.file.name;
    const status=document.createElement('span');status.textContent=t('reference.status.processing');
    meta.append(name,status);card.append(preview,meta);list.append(card);
  }
  for(const summary of summaries){
    const reference=referenceStore.get(summary.id);
    const row=document.createElement('article');row.className='reference-card'+(reference.id===currentReference()?.id?' active':'');row.dataset.referenceId=reference.id;
    const thumb=document.createElement('canvas');thumb.className='reference-thumb';drawReferenceThumbnail(thumb,reference.analysis);
    const select=document.createElement('button');select.className='reference-card-select';select.setAttribute('aria-label',`${t('reference.status.selected')} ${summary.name}`);
    const preview=document.createElement('span');preview.className='reference-card-preview';preview.append(thumb);
    const meta=document.createElement('span');meta.className='reference-card-meta';
    const name=document.createElement('strong');name.textContent=summary.name;
    const dimensions=document.createElement('span');dimensions.textContent=`${summary.width}×${summary.height}`;
    meta.append(name,dimensions);select.append(preview,meta);
    select.onclick=()=>selectReference(summary.id);
    const remove=document.createElement('button');remove.className='reference-card-remove';remove.textContent='×';remove.setAttribute('aria-label',`${t('action.remove')} ${summary.name}`);remove.onclick=()=>removeReference(summary.id);
    row.append(select,remove);list.append(row);
  }
}
function selectReference(id){
  const reference=referenceStore.get(id);if(!reference)return;
  clearReferenceRasterCaches();referenceStore.select(id);persistReferenceRecovery();syncReferenceSelection();renderReferenceList();renderSelectedData();animateScopeRefresh();referenceStatus('reference.status.selected',reference.name);
}
function removeReference(id){
      const reference=referenceStore.get(id);if(!reference)return;
      clearReferenceRasterCaches();
      const removed=referenceStore.remove(id);
    if(removed)discardDeferredRecovery();
      if(removed&&comparisonMode==='B'&&!activeB()){comparisonMode='A';$('comparison-mode').value='A';notifyComparisonMode();}
      persistReferenceRecovery();syncReferenceGroup();renderReferenceList();renderSelectedData();if(removed)referenceStatus('reference.status.removed',reference.name,{undo:()=>{
        if(referenceStore.get(reference.id)){comparisonError('reference.undoUnavailable');return;}
        referenceStore.add(reference);persistReferenceRecovery();syncReferenceGroup();renderReferenceList();renderSelectedData();referenceStatus('reference.status.undone');
      }});
}
function notifyComparisonMode(){clearReferenceRasterCaches();window.scopes.command('comparison-mode',comparisonMode).catch(error=>comparisonError('reference.error.mode',error));}
function clearCharts(){clearReferenceRasterCaches();for(const id of ['hist','vector','wave','preview'])blank(id);for(const [id,key] of [['vector-summary','chart.vectorSummaryEmpty'],['wave-summary','chart.waveSummaryEmpty']])if($(id))$(id).textContent=t(key);}
function chartSummary(key,values){const summary=t(key);return Object.entries(values).reduce((text,[name,value])=>text.replaceAll(`{${name}}`,String(value)),summary);}
function validPixelCount(item){let count=0;for(let i=3;i<item.sample.length;i+=4)if(item.sample[i]>=20)count++;return count;}
function vectorSummaryStats(){return{count:0,saturation:0,hueWeight:0,hueX:0,hueY:0};}
function addVectorSummary(stats,point,alpha){if(alpha<20)return;stats.count++;stats.saturation+=point.saturation;if(point.saturation>0.0001){const weight=point.saturation,angle=point.hue*Math.PI/180;stats.hueWeight+=weight;stats.hueX+=Math.cos(angle)*weight;stats.hueY+=Math.sin(angle)*weight;}}
function vectorSummaryText(stats){if(!stats.count)return t('chart.noValidPixels');const avgSaturation=Math.round(stats.saturation/stats.count*100),resultant=Math.hypot(stats.hueX,stats.hueY);const hue=stats.hueWeight===0?t('chart.noHue'):resultant<stats.hueWeight*.1?t('chart.mixedHue'):`${Math.round((Math.atan2(stats.hueY,stats.hueX)*180/Math.PI+360)%360)}°`;return chartSummary('chart.vectorSummary',{count:stats.count,hue,saturation:avgSaturation});}
function waveformSummaryStats(){return{count:0,min:Infinity,max:-Infinity,total:0};}
function addWaveformSummary(stats,r,g,b,alpha,channel='LUMA'){if(alpha<20)return;const value=channel==='R'?r:channel==='G'?g:channel==='B'?b:.2126*r+.7152*g+.0722*b;stats.count++;stats.min=Math.min(stats.min,value);stats.max=Math.max(stats.max,value);stats.total+=value;}
function waveformSummaryText(stats,sw,sh,channel='LUMA'){if(!stats.count)return t('chart.noValidPixels');const values={sw,sh,count:stats.count,min:stats.min.toFixed(1),max:stats.max.toFixed(1),mean:(stats.total/stats.count).toFixed(1)};if(channel==='LUMA')return chartSummary('chart.waveSummary',values);return chartSummary('chart.waveSummaryChannel',{...values,channel});}
function grid(ctx,width,height){
  ctx.fillStyle='#0e1518';ctx.fillRect(0,0,width,height);ctx.strokeStyle='#29383f';ctx.lineWidth=.5;
  for(let i=0;i<=4;i++){ctx.beginPath();ctx.moveTo(0,i*height/4);ctx.lineTo(width,i*height/4);ctx.stroke();}
}
function chartSurface(canvas,logicalWidth,logicalHeight){
  if(window.DisplaySurfaces&&logicalWidth&&logicalHeight)return getChartSurface(canvas,logicalWidth,logicalHeight);
  const ctx=canvas.getContext('2d');
  if(!canvas.getBoundingClientRect)return {ctx,width:canvas.width,height:canvas.height};
  const rect=canvas.getBoundingClientRect(),ratio=window.devicePixelRatio||1;
  const width=Math.max(1,rect.width),height=Math.max(1,rect.height);
  const backingWidth=Math.max(1,Math.round(rect.width*ratio)),backingHeight=Math.max(1,Math.round(rect.height*ratio));
  if(canvas.width!==backingWidth)canvas.width=backingWidth;if(canvas.height!==backingHeight)canvas.height=backingHeight;
  canvas.scopeLogicalWidth=width;canvas.scopeLogicalHeight=height;
  ctx.setTransform(backingWidth/width,0,0,backingHeight/height,0,0);
  return {ctx,width,height};
}
function chartLabel(ctx,text,x,y,align='left',color='#a1b5be',geometry=null){
  const canvas=ctx.canvas,measuredRect=canvas?.getBoundingClientRect?.(),rect=geometry?{width:geometry.cssWidth,height:geometry.cssHeight}:measuredRect?.width&&measuredRect?.height?measuredRect:null,logicalWidth=geometry?.logicalWidth||canvas?.scopeLogicalWidth||canvas?.width||Infinity,logicalHeight=geometry?.logicalHeight||canvas?.scopeLogicalHeight||canvas?.height||Infinity,scaleX=geometry?.scaleX||(rect?rect.width/logicalWidth:(canvas?.width||logicalWidth)/logicalWidth),scaleY=geometry?.scaleY||(rect?rect.height/logicalHeight:(canvas?.height||logicalHeight)/logicalHeight),cssFont=11,font=cssFont/Math.max(.01,scaleY);
  ctx.globalAlpha=1;ctx.fillStyle=color;ctx.font=`${font}px Segoe UI`;
  const measuredWidth=ctx.measureText?.(String(text)).width||0,labelWidth=measuredWidth*scaleY/Math.max(.01,scaleX);
  if(align==='center'&&x-labelWidth/2<2)align='left';else if(align==='center'&&x+labelWidth/2>logicalWidth-2)align='right';
  if(align==='left')x=Math.max(2,Math.min(x,logicalWidth-labelWidth-2));else if(align==='right')x=Math.max(labelWidth+2,Math.min(x,logicalWidth-2));
  y=Math.max(font,Math.min(logicalHeight-font*.25,y));ctx.textAlign=align;
  if(ctx.save&&ctx.translate&&ctx.scale&&ctx.restore){ctx.save();ctx.translate(x,y);ctx.scale(scaleY/Math.max(.01,scaleX),1);ctx.fillText(text,0,0);ctx.restore();}
  else ctx.fillText(text,x,y);
}
function compactCount(value){return new Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:1}).format(value);}
function setChartAxisDescription(canvas,label,exactTicks){
  if(!canvas)return;
  const detail=exactTicks.join(', '),description=`${label}. ${detail}`;
  canvas.setAttribute?.('aria-label',description);canvas.title=description;
}
function stats(bins){return window.ReferenceChartStatistics.histogramStats(bins);}
function histogramRange(bins){let min=-1,max=-1;for(let value=0;value<256;value++)if((bins?.[value]||0)>0){if(min<0)min=value;max=value;}return{min:min<0?0:min,max:max<0?0:max};}
function histogram(data){
  const canvas=$('hist'),surface=chartSurface(canvas),ctx=surface.ctx,mode=$('hist-mode').value;
  const width=surface.width,height=surface.height,left=40,right=8,top=19,bottom=18,plotWidth=Math.max(1,width-left-right),plotHeight=Math.max(1,height-top-bottom),plotBottom=top+plotHeight;
  ctx.fillStyle='#0e1518';ctx.fillRect(0,0,width,height);ctx.strokeStyle='#29383f';ctx.lineWidth=.5;
  for(let i=0;i<=4;i++){const y=top+i*plotHeight/4;ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(width-right,y);ctx.stroke();}
  const datasets=data?.comparison?[[data.comparison.a,'A',.9],[data.comparison.b,'B',.6]]:[[data,'A',.9]];
  const modes=mode==='Colors'?['R','G','B']:[mode];
  const scale=window.ReferenceCharts.histogramScale(data,mode);
  for(const [item,label,alpha] of datasets){
    for(const key of modes){ctx.fillStyle=channelColors[key];ctx.globalAlpha=mode==='Colors'?alpha*.65:alpha;ctx.beginPath();ctx.moveTo(left,plotBottom);
      for(let i=0;i<256;i++)ctx.lineTo(left+i*plotWidth/255,plotBottom-item.hist[key][i]/scale*plotHeight);
      ctx.lineTo(width-right,plotBottom);ctx.closePath();ctx.fill();
      if(label==='B'){ctx.globalAlpha=.9;ctx.strokeStyle=channelColors[key];ctx.lineWidth=1;ctx.stroke();}
    }
  }
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
  const statData=data?.comparison?.a||data;
  const s=stats(statData.hist[mode==='Colors'?'LUMA':mode]);
  const channelStats=mode==='Colors'?['R','G','B'].map(channel=>({channel,...stats(statData.hist[channel])})):[];
  const peakStats=mode==='Colors'?channelStats.reduce((best,current)=>current.peak>best.peak?current:best,channelStats[0]):{channel:mode,...s};
  const scaleTicks=[0,.25,.5,.75,1].map(factor=>Math.round(scale*factor));
  const tickIndexes=plotHeight<72?[0,2,4]:[0,1,2,3,4];
  for(const index of tickIndexes)chartLabel(ctx,compactCount(scaleTicks[index]),left-5,top+(4-index)*plotHeight/4+4,'right');
  for(const [bin,label] of [[0,'0'],[128,'128'],[255,'255']])chartLabel(ctx,label,left+bin/255*plotWidth,height-4,'center');
  const countTicks=scaleTicks.map(value=>value.toLocaleString());
  const peakSource=data?.comparison?'A ':'';
  const peakLabel=mode==='Colors'?`${peakSource}${peakStats.channel} ${peakStats.mode} · ${peakStats.peak.toLocaleString()}`:`${s.mode} · ${s.peak.toLocaleString()}`;
  if(plotHeight>=56)chartLabel(ctx,`${t('chart.histogramPeak')} ${peakLabel}`,left,13);
  const sourceLabel=comparisonMode==='B'?'B':sourceText();
  const pixelCount=Number(statData.count)||0,exactB=Number(data?.comparison?.b?.count)||0;
  const channelSamples=mode==='RGB'?s.count:0;
  const valueAxis=mode==='LUMA'?t('chart.luma'):mode==='RGB'?t('chart.rgbValues'):t('chart.channelValues');
  const pixelSummary=data?.comparison?`A ${pixelCount.toLocaleString()} ${t('chart.pixels')} · B ${exactB.toLocaleString()} ${t('chart.pixels')}`:`${sourceLabel} ${pixelCount.toLocaleString()} ${t('chart.pixels')}`;
  const summary=mode==='RGB'?`${pixelSummary} · ${channelSamples.toLocaleString()} ${t('chart.channelSamples')} · ${valueAxis} · ${t('chart.mergedChannels')} ${t('chart.mean')} ${s.mean.toFixed(2)} · ${t('chart.median')} ${s.median} · ${t('chart.stddev')} ${s.sd.toFixed(2)}`:mode==='Colors'?`${pixelSummary} · ${valueAxis} · ${t('chart.histogramPeak')} ${peakSource}${peakStats.channel} ${peakStats.mode} · ${peakStats.peak.toLocaleString()}`:`${pixelSummary} · ${valueAxis} · ${t('chart.mean')} ${s.mean.toFixed(2)} · ${t('chart.median')} ${s.median} · ${t('chart.stddev')} ${s.sd.toFixed(2)}`;
  $('statistics').textContent=summary+(data?.comparison?` · ${t('chart.compareOriginal')}`:'');
  $('statistics').textContent+=` · ${t('chart.histogramAutoScale')}`;
  const countAxis=mode==='RGB'?t('chart.channelSamples'):t('chart.pixels');
  const formatChannelStats=(label,item)=>`${label} ${item.channel}: ${t('chart.histogramPeak')} ${item.mode} · ${item.peak.toLocaleString()}, ${t('chart.mean')} ${item.mean.toFixed(2)}, ${t('chart.median')} ${item.median}, ${t('chart.stddev')} ${item.sd.toFixed(2)}`;
  const details=mode==='Colors'?channelStats.map(item=>formatChannelStats(data?.comparison?'A':'',item)): [`${t('chart.mean')} ${s.mean.toFixed(2)}`,`${t('chart.median')} ${s.median}`,`${t('chart.stddev')} ${s.sd.toFixed(2)}`];
  if(mode==='Colors'&&data?.comparison)for(const channel of ['R','G','B'])details.push(formatChannelStats('B',{channel,...stats(data.comparison.b.hist[channel])}));
  if(mode==='RGB')details.unshift(`${t('chart.mergedChannels')}: ${pixelCount.toLocaleString()} ${t('chart.pixels')} · ${channelSamples.toLocaleString()} ${t('chart.channelSamples')}`);
  setChartAxisDescription(canvas,`${t('chart.histogram')} ${countAxis}`, [`${valueAxis}: 0, 128, 255`,`${countAxis}: ${scaleTicks.map(value=>value.toLocaleString()).join(', ')}`,`${t('chart.histogramPeak')}: ${peakLabel}`,...details]);
}

function applyDockOrder(order,detachedScopes=[]){
  const dock=$('scope-dock');if(!dock||!Array.isArray(order))return;
  const byId=new Map(Array.from(dock.querySelectorAll('[data-scope]')).map(node=>[node.dataset.scope,node]));
  for(const [id,node] of byId)node.hidden=viewMode==='combined'&&detachedScopes.includes(id);
  for(const id of order)if(byId.has(id)&&!byId.get(id).hidden)dock.append(byId.get(id));
  const visible=order.filter(id=>byId.has(id)&&!byId.get(id).hidden);
  const focused=document.body.dataset.scopeFocus;
  if(focused&&!visible.includes(focused)){
    document.body.dataset.scopeFocus='';
    for(const button of all('[data-scope-focus]')){button.setAttribute('aria-pressed','false');button.title=t('action.focusScope');button.setAttribute('aria-label',button.title);}
  }
  dock.dataset.scopeCount=String(visible.length);
  dock.dataset.scopeLayout=visible.length===3?'three':visible.length===2?'two':visible.length===1?'one':'empty';
  dock.setAttribute('aria-busy','false');
}
function installDockInteractions(){
  const dock=$('scope-dock');if(!dock)return;
  const chartLabelKeys={histogram:'chart.histogram',vectorscope:'chart.vector',waveform:'chart.waveform'};
  for(const tile of dock.querySelectorAll('.scope-tile')){
    const id=tile.dataset.scope,head=tile.querySelector('.section-head');
    if(!head||head.querySelector('[data-scope-popout]'))continue;
    const detached=viewMode!=='combined';
    if(detached){
      const titleIcon=document.createElement('button');titleIcon.className=`scope-title-icon scope-title-icon-${id}`;titleIcon.type='button';titleIcon.dataset.scopeIcon=id;titleIcon.setAttribute('aria-label',`${t('action.minimizeScope')} · ${t(chartLabelKeys[id])}`);titleIcon.title=t('scope.iconDoubleClick');titleIcon.innerHTML=id==='histogram'?'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 17h16M4 15V9h3v6m2 0V4h3v11m2 0v-4h3v4"/></svg>':id==='vectorscope'?'<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M10 3v14M3 10h14M5 15 15 5"/><circle cx="14" cy="6" r="1.5"/></svg>':'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10h3l2-6 3 12 3-9 2 6h3"/></svg>';
      const minimizeScope=(extra={})=>{window.scopes.command('scope-minimize',{id,...extra}).catch(error=>comparisonError('reference.error.mode',error));};
      const chartSurface=tile.querySelector('canvas');
      chartSurface?.addEventListener('dblclick',event=>{event.preventDefault();minimizeScope();});
      titleIcon.addEventListener('dblclick',event=>{event.preventDefault();event.stopPropagation();minimizeScope();});
      titleIcon.addEventListener('keydown',event=>{if(event.key!=='Enter'&&event.key!==' ')return;event.preventDefault();event.stopPropagation();minimizeScope({focus:true});});
      titleIcon.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();});
      head.prepend(titleIcon);
      const windowControls=document.createElement('span');windowControls.className='scope-window-controls';windowControls.dataset.scopeWindowControls=id;
      const topButton=document.createElement('button');topButton.className='scope-window-top';topButton.dataset.scopeTop=id;topButton.type='button';topButton.setAttribute('aria-pressed','true');topButton.title=`${t('action.toggleTop')} · ${t(chartLabelKeys[id])}`;topButton.setAttribute('aria-label',topButton.title);topButton.textContent=t('action.top');
      topButton.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();const next=topButton.getAttribute('aria-pressed')!=='true';window.scopes.command('scope-top',{id,topmost:next}).catch(error=>comparisonError('reference.error.mode',error));});
      const minimizeButton=document.createElement('button');minimizeButton.className='scope-window-minimize';minimizeButton.dataset.scopeMinimize=id;minimizeButton.type='button';minimizeButton.title=`${t('action.minimizeScope')} · ${t(chartLabelKeys[id])}`;minimizeButton.setAttribute('aria-label',minimizeButton.title);minimizeButton.textContent='▣';
      minimizeButton.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();minimizeScope();});
      const selectButton=document.createElement('button');selectButton.type='button';selectButton.className='scope-window-select';selectButton.dataset.scopeControlAction='select';selectButton.textContent=t('action.scopeSelect');selectButton.title=`${t('action.scopeSelect')} · ${t('label.globalScopeActions')}`;selectButton.setAttribute('aria-label',selectButton.title);selectButton.addEventListener('click',()=>window.scopes.command('select').catch(error=>comparisonError('scope.commandFailed',error)));
      const pauseButton=document.createElement('button');pauseButton.type='button';pauseButton.className='scope-window-pause';pauseButton.dataset.scopeControlAction='pause';pauseButton.textContent=t(typeof state!=='undefined'&&state.running?'action.pause':'action.resume');pauseButton.title=`${t('action.pause')} · ${t('label.globalScopeActions')}`;pauseButton.setAttribute('aria-label',pauseButton.title);pauseButton.addEventListener('click',()=>window.scopes.command('pause').catch(error=>comparisonError('scope.commandFailed',error)));
      const menu=document.createElement('details');menu.className='scope-window-menu';const summary=document.createElement('summary');summary.textContent='⋯';summary.title=t('action.scopeManagement');summary.setAttribute('aria-label',t('action.scopeManagement'));const menuPanel=document.createElement('div');menuPanel.className='scope-window-menu-panel';
      for(const [action,key] of [['scope-minimize','action.minimizeScope'],['attach-scope','action.attachScope']]){const item=document.createElement('button');item.type='button';item.textContent=t(key);item.addEventListener('click',()=>{menu.open=false;if(action==='scope-minimize')minimizeScope();else window.scopes.command(action,id).catch(error=>comparisonError('scope.commandFailed',error));});menuPanel.append(item);}
      windowControls.append(topButton,minimizeButton);menu.append(summary,menuPanel);head.append(windowControls,selectButton,pauseButton,menu);
      const openMenu=event=>{if(event.type==='keydown'&&!(event.shiftKey&&event.key==='F10'))return;event.preventDefault();menu.open=true;summary.focus();};head.addEventListener('contextmenu',openMenu);head.addEventListener('keydown',openMenu);
    }
    const button=document.createElement('button');button.className='scope-popout';button.dataset.scopePopout=id;button.type='button';button.title=detached?t('action.attachScope'):t('action.detachScope');button.textContent=detached?'↙':'↗';
    button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();window.scopes.command(detached?'attach-scope':'detach-scope',detached?id:{id}).catch(error=>comparisonError('reference.error.mode',error));});
    head.append(button);
    if(!detached){
      const focusButton=document.createElement('button');focusButton.className='scope-focus';focusButton.dataset.scopeFocus=id;focusButton.type='button';focusButton.textContent='□';
      const updateFocusButton=(button,active)=>{const key=active?'action.exitFocus':'action.focusScope';button.setAttribute('aria-pressed',String(active));button.title=t(key);button.setAttribute('aria-label',t(key));};
      updateFocusButton(focusButton,false);
      focusButton.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();const active=document.body.dataset.scopeFocus===id;document.body.dataset.scopeFocus=active?'':id;for(const other of all('[data-scope-focus]'))updateFocusButton(other,!active&&other===focusButton);if(!active&&$('scope-dock'))$('scope-dock').scrollTop=0;fitChartCanvases();});
      head.append(focusButton);
    }
  }
}
function updateScopeWindowControls(scopeWindow){
  if(viewMode==='combined')return;
  const alwaysOnTop=scopeWindow?.alwaysOnTop!==false;
  const button=document.querySelector(`[data-scope-top="${viewMode}"]`);if(button){button.setAttribute('aria-pressed',String(alwaysOnTop));button.classList.toggle('is-active',alwaysOnTop);}
  const pauseButton=document.querySelector('[data-scope-control-action="pause"]');if(pauseButton){const referenceOnly=comparisonMode==='B';pauseButton.textContent=t(referenceOnly?'action.samplingUnavailable':state.running?'action.pause':'action.resume');pauseButton.disabled=referenceOnly;pauseButton.title=referenceOnly?t('message.referenceStatic'):state.autoPausedReason?t('status.autoPausedNoViews'):'';pauseButton.setAttribute('aria-label',`${pauseButton.textContent} · ${t('label.samplingIntent')}`);}
  const selectButton=document.querySelector('[data-scope-control-action="select"]');if(selectButton){selectButton.title=`${t('action.scopeSelect')} · ${t('label.globalScopeActions')}`;selectButton.setAttribute('aria-label',selectButton.title);}
}
function vector(data){
  const canvas=$('vector'),surface=chartSurface(canvas,320,320),ctx=surface.ctx;
  const densityScale=Math.min(3,Math.max(1,Math.sqrt((surface.cssWidth*surface.cssHeight)/(320*320))));
  surface.clearTarget?.();
  surface.drawBackground(`vector|${canvas.getBoundingClientRect?.().width}|${canvas.getBoundingClientRect?.().height}|${surface.dpr}|${document.documentElement.lang}`,(background,geometry)=>{
  background.fillStyle='#0e1518';background.fillRect(0,0,320,320);background.strokeStyle='#2c3c44';background.lineWidth=surface.cssLineWidth?.(.7,'x')??.7;
  for(const r of [37.5,75,112.5,150]){background.beginPath();background.arc(160,160,r,0,2*Math.PI);background.stroke();}
  // Keep saturation labels on the left margin so they cannot collide with hue markers.
  for(const [r,label] of [[37.5,'25%'],[75,'50%'],[112.5,'75%'],[150,'100%']])chartLabel(background,label,8,160-r+4,'left','#a1b5be',geometry);
  for(const [h,label,color] of [[0,'R','#fa7777'],[60,'Y','#e9d374'],[120,'G','#72d791'],[180,'C','#75d9df'],[240,'B','#729aff'],[300,'M','#d58dd9']]){
    const a=(h-90)*Math.PI/180,x=160+112.5*Math.cos(a),y=160+112.5*Math.sin(a);
    background.strokeStyle=color;background.lineWidth=surface.cssLineWidth?.(1,'x')??1;background.strokeRect(x-5,y-5,10,10);chartLabel(background,label,160+136*Math.cos(a)-4,164+136*Math.sin(a),'left',color,geometry);
  }
  background.strokeStyle='#9d9273';background.lineWidth=surface.cssLineWidth?.(1,'x')??1;background.beginPath();background.moveTo(160,160);background.lineTo(160+150*Math.cos(-70*Math.PI/180),160+150*Math.sin(-70*Math.PI/180));background.stroke();
  });
  const drawPoints=(item,outline,cache=false)=>{
    if(outline||cache){
      const pixels=item.sample,style=outline?'outline':'fill',cacheKey=`${surface.width}x${surface.height}|${surface.dpr}|${canvas.getBoundingClientRect?.().width}x${canvas.getBoundingClientRect?.().height}|${comparisonMode}|vector|${style}|${outline?'.9:1.6':'.15:1.5'}|${densityScale}`;
      let entry=vector.referenceEntry;
      if(entry&&(entry.key!==cacheKey||entry.item!==item||entry.sample!==pixels)){if(entry.canvas){entry.canvas.width=1;entry.canvas.height=1;}vector.referenceEntry=null;entry=null;}
      if(entry){ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.drawImage(entry.canvas,0,0);ctx.restore();ctx.setTransform(surface.width/320,0,0,surface.height/320,0,0);return entry.summary;}
      const summary=vectorSummaryStats(),layerCanvas=document.createElement('canvas');layerCanvas.width=surface.width;layerCanvas.height=surface.height;
      if(outline){
        const layerContext=layerCanvas.getContext('2d'),outlineSize=surface.cssPointSize(1.6*densityScale).width,lineWidth=surface.cssPointSize(.7*densityScale).width,deviceScaleX=surface.width/surface.logicalWidth,deviceScaleY=surface.height/surface.logicalHeight;
        for(let i=0;i<pixels.length;i+=4){
          if(pixels[i+3]<20)continue;
          const r=pixels[i],g=pixels[i+1],b=pixels[i+2],point=window.ReferenceCharts.rgbToScopePoint(r,g,b);addVectorSummary(summary,point,pixels[i+3]);
          const deviceX=point.x*deviceScaleX,deviceY=point.y*deviceScaleY;layerContext.strokeStyle=`rgb(${r},${g},${b})`;layerContext.globalAlpha=.9;layerContext.lineWidth=lineWidth;layerContext.strokeRect(deviceX-outlineSize/2,deviceY-outlineSize/2,outlineSize,outlineSize);
        }
        layerContext.globalAlpha=1;
      }else{
        const image=new ImageData(surface.width,surface.height),pointSize=surface.cssPointSize(1.5*densityScale).width;
        for(let i=0;i<pixels.length;i+=4){
          if(pixels[i+3]<20)continue;
          const r=pixels[i],g=pixels[i+1],b=pixels[i+2],point=window.ReferenceCharts.rgbToScopePoint(r,g,b);addVectorSummary(summary,point,pixels[i+3]);
          stamp(image.data,surface.width,surface.height,point.x*surface.width/surface.logicalWidth,point.y*surface.height/surface.logicalHeight,pointSize,pointSize,r,g,b,.15,false);
        }
        layerCanvas.getContext('2d').putImageData(image,0,0);
      }
      entry={key:cacheKey,item,sample:pixels,canvas:layerCanvas,summary};vector.referenceEntry=entry;vectorReferenceRasterizations++;
      ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.drawImage(layerCanvas,0,0);ctx.restore();ctx.setTransform(surface.width/320,0,0,surface.height/320,0,0);
      return summary;
    }
    const summary=vectorSummaryStats();
    const pixels=item.sample;
    const pointCssSize=1.5*densityScale,pointSize=surface.cssPointSize(pointCssSize).width;
    const layer=surface.clearLayer('vector');
    for(let i=0;i<pixels.length;i+=4){
      if(pixels[i+3]<20)continue;
      const r=pixels[i],g=pixels[i+1],b=pixels[i+2],point=window.ReferenceCharts.rgbToScopePoint(r,g,b);
      addVectorSummary(summary,point,pixels[i+3]);
      stamp(layer.image.data,surface.width,surface.height,point.x*surface.width/surface.logicalWidth,point.y*surface.height/surface.logicalHeight,pointSize,pointSize,r,g,b,.15,false);
    }
    return summary;
  };
  let summaryText=t('chart.vectorSummaryEmpty');
  if(data?.comparison){const a=drawPoints(data.comparison.a,false);surface.commit('vector');const b=drawPoints(data.comparison.b,true);summaryText=chartSummary('chart.vectorSummaryCompare',{a:vectorSummaryText(a),b:vectorSummaryText(b)});}
  else if(data){const cached=comparisonMode==='B',summary=drawPoints(data,false,cached);if(!cached)surface.commit('vector');summaryText=vectorSummaryText(summary);}
  const summary=$('vector-summary');if(summary)summary.textContent=summaryText;
  setChartAxisDescription(canvas,t('chart.vector'),['0% saturation','25% saturation','50% saturation','75% saturation','100% saturation','R Y G C B M hue markers']);
  ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;
}
window.ScopeRenderDiagnostics={vectorReferenceRasterizations:()=>vectorReferenceRasterizations,vectorReferenceCacheBytes:()=>{const canvas=vector.referenceEntry?.canvas;return canvas?canvas.width*canvas.height*4:0;},waveformReferenceRasterizations:()=>waveformReferenceRasterizations,waveformReferenceCacheBytes:()=>waveformReferenceEntry?.canvases.reduce((bytes,canvas)=>bytes+canvas.width*canvas.height*4,0)||0,histogramForegroundBytes:()=>{const canvas=$('hist');return canvas?canvas.width*canvas.height*4:0;},drawHistogram:data=>histogram(data),drawLabel:(...args)=>chartLabel(...args),drawVector:data=>vector(data),drawWaveform:data=>waveform(data),surfaces:()=>window.DisplaySurfaces?.diagnostics?.()||[]};
function waveform(data){
  const canvas=$('wave'),surface=chartSurface(canvas,320,160),ctx=surface.ctx,mode=$('wave-mode').value;
  surface.clearTarget?.();
  const left=32,right=6,top=6,bottom=20,plotWidth=320-left-right,plotHeight=160-top-bottom,plotBottom=top+plotHeight;
  surface.drawBackground(`waveform|${mode}|${canvas.getBoundingClientRect?.().width}|${canvas.getBoundingClientRect?.().height}|${surface.dpr}|${document.documentElement.lang}`,(background,geometry)=>{
  background.fillStyle='#0e1518';background.fillRect(0,0,320,160);background.strokeStyle='#29383f';background.lineWidth=surface.cssLineWidth?.(.5,'x')??.5;
  for(let i=0;i<=4;i++){const y=top+i*plotHeight/4;background.beginPath();background.moveTo(left,y);background.lineTo(320-right,y);background.stroke();}
  for(const [value,y] of [[255,top],[192,top+plotHeight/4],[128,top+plotHeight/2],[64,top+plotHeight*3/4],[0,plotBottom]])chartLabel(background,String(value),left-5,y+4,'right','#a1b5be',geometry);
  for(const [fraction,label] of [[0,'0%'],[.5,'50%'],[1,'100%']])chartLabel(background,label,left+plotWidth*fraction,159,'center','#a1b5be',geometry);
  });
  const channels=mode==='RGB'?['R','G','B']:[mode],colors={LUMA:[100,255,100],R:[255,50,50],G:[50,255,50],B:[50,100,255]};
  surface.retainLayers(channels.map((_,index)=>`wave-${index}`));
  const datasets=data?.comparison?[[data.comparison.a,.16,false],[data.comparison.b,.9,true]]:data?[[data,.12,comparisonMode==='B']]:[];
  const summaries=[];
  for(const [item,alpha,outline] of datasets){
    let referenceEntry=null;
    if(outline){
      const key=`${mode}|${comparisonMode}|${item.sw}x${item.sh}|${surface.width}x${surface.height}|${surface.dpr}|${canvas.getBoundingClientRect?.().width}x${canvas.getBoundingClientRect?.().height}|${alpha}`;
      referenceEntry=waveformReferenceEntry;
      if(referenceEntry&&(referenceEntry.key!==key||referenceEntry.item!==item||referenceEntry.sample!==item.sample)){releaseRasterEntry(referenceEntry);waveformReferenceEntry=null;referenceEntry=null;}
      if(!referenceEntry){referenceEntry={key,item,sample:item.sample,canvases:[],summary:null};waveformReferenceEntry=referenceEntry;}
    }
    for(let channelIndex=0;channelIndex<channels.length;channelIndex++){
      const channel=channels[channelIndex];
      if(outline&&referenceEntry.canvases[channelIndex]){
        if(channelIndex===0)summaries.push(referenceEntry.summary);
        ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.globalCompositeOperation=mode==='RGB'?'screen':'source-over';ctx.drawImage(referenceEntry.canvases[channelIndex],0,0);ctx.restore();ctx.setTransform(surface.width/320,0,0,surface.height/160,0,0);
        continue;
      }
      const layer=outline?null:surface.clearLayer(`wave-${channelIndex}`),pixels=outline?new Uint8ClampedArray(surface.width*surface.height*4):layer.image.data;
      const summary=channelIndex===0?waveformSummaryStats():null,summaryChannel=mode==='RGB'?'LUMA':channel,component=channel==='R'?0:channel==='G'?1:2,color=colors[channel],sampleIntervalCss=plotWidth/Math.max(1,item.sw),footprintWidth=Math.max(surface.cssPointSize(1).width,sampleIntervalCss*surface.width/320),footprintHeight=surface.cssPointSize(1.5).height,screen=mode==='RGB',sample=item.sample;
      for(let y=0;y<item.sh;y++)for(let x=0;x<item.sw;x++){
        const i=(y*item.sw+x)*4,p=sample;if(p[i+3]<20)continue;
        if(summary)addWaveformSummary(summary,p[i],p[i+1],p[i+2],p[i+3],summaryChannel);
        const value=channel==='LUMA'?.2126*p[i]+.7152*p[i+1]+.0722*p[i+2]:p[i+component];
        const point=window.ReferenceCharts.waveformPoint(x,item.sw,value,plotWidth,plotHeight),pointX=(left+point.x)*surface.width/320,pointY=(top+point.y)*surface.height/160;stamp(pixels,surface.width,surface.height,pointX,pointY,footprintWidth,footprintHeight,color[0],color[1],color[2],alpha,screen);
      }
      if(summary){const text=waveformSummaryText(summary,item.sw,item.sh,mode==='RGB'?'LUMA':channels[0]);summaries.push(text);if(outline)referenceEntry.summary=text;}
      if(outline){const cachedCanvas=document.createElement('canvas');cachedCanvas.width=surface.width;cachedCanvas.height=surface.height;cachedCanvas.getContext('2d').putImageData(new ImageData(pixels,surface.width,surface.height),0,0);referenceEntry.canvases[channelIndex]=cachedCanvas;waveformReferenceRasterizations++;ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.globalCompositeOperation=mode==='RGB'?'screen':'source-over';ctx.drawImage(cachedCanvas,0,0);ctx.restore();ctx.setTransform(surface.width/320,0,0,surface.height/160,0,0);}
      else surface.commit(`wave-${channelIndex}`,mode==='RGB'?'screen':'source-over');
    }
  }
  const summary=$('wave-summary');if(summary)summary.textContent=data?.comparison?chartSummary('chart.waveSummaryCompare',{a:summaries[0],b:summaries[1]}):data?summaries[0]:t('chart.waveSummaryEmpty');
  const signalLabel=mode==='LUMA'?t('chart.waveLuma'):mode==='RGB'?t('chart.waveRgbValues'):`${t('chart.waveChannelValues')} (${mode})`;
  setChartAxisDescription(canvas,t('chart.waveform'),['0% position','50% position','100% position',`0 ${signalLabel}`,`128 ${signalLabel}`,`255 ${signalLabel}`]);
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
}
function scopeTileVisible(id){
  if(viewMode!=='combined')return true;
  const tile=document.querySelector(`.scope-tile[data-scope="${id}"]`);
  return !tile||(!tile.hidden&&getComputedStyle(tile).display!=='none');
}
function draw(data){
  if(minimizedScope)return;
  if(!data){clearCharts();$('statistics').textContent=t('message.waiting');$('dimensions').textContent='—';return;}
  if(referencePanel){drawPreview(data);return;}
  if(viewMode==='histogram'){histogram(data);return;}
  if(viewMode==='vectorscope'){vector(data);return;}
  if(viewMode==='waveform'){waveform(data);return;}
  if(scopeTileVisible('histogram'))histogram(data);
  if(scopeTileVisible('vectorscope'))vector(data);
  if(scopeTileVisible('waveform'))waveform(data);
  drawPreview(data);
}
function drawPreview(data){
  if(!data)return;
  const c=$('preview');c.width=data.sw;c.height=data.sh;const pctx=c.getContext('2d');pctx.clearRect(0,0,c.width,c.height);
  if(data.comparison)pctx.putImageData(new ImageData(data.comparison.a.sample,data.comparison.a.sw,data.comparison.a.sh),0,0);
  else pctx.putImageData(new ImageData(data.sample,data.sw,data.sh),0,0);
}
function fitChartCanvases(){
  if(referencePanel)return;
  for(const tile of all('.scope-tile')){
    const canvas=tile.querySelector('canvas');if(!canvas||!tile.getBoundingClientRect().height)continue;
    const css=getComputedStyle(tile),gap=node=>{const s=getComputedStyle(node),marginTop=parseFloat(s.marginTop)||0,marginBottom=parseFloat(s.marginBottom)||0;return node.getBoundingClientRect().height+marginTop+marginBottom;};
    const availableWidth=Math.max(1,tile.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight));
    const others=Array.from(tile.children).filter(node=>{if(node===canvas||node.hidden)return false;const style=getComputedStyle(node);return style.display!=='none'&&style.position!=='absolute'&&style.position!=='fixed';});
    const availableHeight=Math.max(1,tile.clientHeight-parseFloat(css.paddingTop)-parseFloat(css.paddingBottom)-others.reduce((height,node)=>height+gap(node),0));
    const ratio=canvas.id==='vector'?1:null;
    let width=ratio?Math.min(availableWidth,availableHeight*ratio):availableWidth,height=ratio?width/ratio:availableHeight;
    if(canvas.id==='vector')height=width;
    if(viewMode==='combined'&&canvas.id==='vector'&&tile.clientHeight>=280)width=Math.max(width,Math.min(180,availableWidth));
    if(viewMode==='combined'&&canvas.id==='hist'&&tile.clientHeight>=150)height=Math.max(height,Math.min(96,availableHeight));
    if(ratio)height=width/ratio;
    const cssWidth=canvas.id==='hist'?Math.max(1,Math.round(width)):width,cssHeight=canvas.id==='hist'?Math.max(1,Math.round(height)):height;
    canvas.style.width=`${cssWidth}px`;canvas.style.height=`${cssHeight}px`;canvas.style.marginTop='0';canvas.style.marginBottom='0';
  }
  const data=selectedData();if(data&&!minimizedScope)draw(data);
}
let chartLayoutFrame=0;
function scheduleChartLayout(){if(chartLayoutFrame)return;chartLayoutFrame=requestAnimationFrame(()=>{chartLayoutFrame=0;fitChartCanvases();});}
const chartResizeObserver=new ResizeObserver(scheduleChartLayout);
for(const tile of all('.scope-tile'))chartResizeObserver.observe(tile);
for(const label of all('.scope-tile .statistics,.scope-tile .section-head,.scope-tile .caption'))chartResizeObserver.observe(label);
window.addEventListener('resize',scheduleChartLayout,{passive:true});
let dprQuery=null;
function watchDevicePixelRatio(){
  if(dprQuery)dprQuery.removeEventListener?.('change',handleDevicePixelRatioChange);
  dprQuery=window.matchMedia?.(`(resolution: ${window.devicePixelRatio||1}dppx)`)||null;
  dprQuery?.addEventListener?.('change',handleDevicePixelRatioChange,{once:true});
}
function handleDevicePixelRatioChange(){for(const surface of chartSurfaces.values())surface.invalidate();watchDevicePixelRatio();scheduleChartLayout();}
watchDevicePixelRatio();
window.addEventListener('pagehide',()=>{chartResizeObserver.disconnect();window.removeEventListener('resize',scheduleChartLayout);dprQuery?.removeEventListener?.('change',handleDevicePixelRatioChange);if(chartLayoutFrame)cancelAnimationFrame(chartLayoutFrame);for(const surface of chartSurfaces.values())surface.dispose();chartSurfaces.clear();clearReferenceRasterCaches();},{once:true});
function measurement(data,drawMs){
  const now=performance.now();
  const live=currentSource(state)==='screen';
  if(live&&now-metricsAt<1000&&latest){return;}
  metricsAt=now;
  const m=metadata||{},ps=m.metrics??[],cpu=ps.reduce((sum,p)=>sum+(Number(p.cpu)||0),0),memory=ps.reduce((sum,p)=>sum+(Number(p.memoryMB)||0),0);
  const lumaBins=(data.hist||{}).LUMA||[],gray=stats(lumaBins),range=histogramRange(lumaBins),channelStats=['R','G','B'].map(channel=>stats((data.hist||{})[channel]||[]));
  const rgbMean=channelStats.map(item=>item.mean.toFixed(1)).join(' / '),originalSize=`${data.width} × ${data.height}`;
  const vectorPoints=validPixelCount(data);
  const rows=[[t('measure.validPixels'),(Number(data.count)||0).toLocaleString()],[t('measure.invalidPixels'),(Number(data.invalid)||0).toLocaleString()],[t('measure.originalSize'),originalSize],[t('measure.sampleSize'),`${data.sw} × ${data.sh}`],[t('measure.histogramPixels'),gray.count.toLocaleString()],[t('measure.signalLuma'),`${gray.mean.toFixed(1)} / ${range.min}–${range.max}`],[t('measure.signalColor'),rgbMean],[t('measure.vectorPoints'),vectorPoints.toLocaleString()],[t('status.rate'),live?formatRate(m.actualRate):'—'],[t('status.updated'),live?formatTime(lastFrameAt):t('status.static')]];
  const diagnosticRows=[];
  if(live)diagnosticRows.push([t('measure.capture'),`${(Number(m.captureMs)||0).toFixed(1)} ms`],[t('measure.transport'),`${(Number(m.encodeMs)||0).toFixed(1)} / ${(Number(m.roundTripMs)||0).toFixed(1)} ms`]);
  diagnosticRows.push([t('measure.analysisDraw'),`${(Number(data.analysisMs)||0).toFixed(1)} / ${drawMs.toFixed(1)} ms`],[t('measure.cpu'),`${cpu.toFixed(1)} %`],[t('measure.memory'),`${memory.toFixed(0)} MB`]);
  const renderRows=items=>items.flatMap(([label,value])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;return[dt,dd];});
  const metrics=$('metrics'),performanceDetails=$('metrics-performance'),performanceMetrics=performanceDetails?.querySelector?.('dl')||performanceDetails;
  if(metrics)metrics.replaceChildren(...renderRows(rows));
  if(performanceMetrics)performanceMetrics.replaceChildren(...renderRows(diagnosticRows));
  else if(metrics)metrics.append(...renderRows(diagnosticRows));
  setText('dimensions',`${data.width} × ${data.height}`);projectStatus(state,m);
}
function isCompactControlsState(detachedScopes){
  return viewMode==='combined'&&Array.isArray(detachedScopes)&&['histogram','vectorscope','waveform'].every(id=>detachedScopes.includes(id));
}
function syncCompactReferenceControls(compact){
  if(referencePanel)return;
  const workspace=$('workspace'),actions=document.querySelector('.reference-actions');if(!workspace||!actions)return;
  let controls=$('compact-reference-controls');
  if(!controls){
    controls=document.createElement('section');controls.id='compact-reference-controls';controls.setAttribute('role','group');controls.setAttribute('aria-label',t('reference.title'));controls.hidden=true;
    const row=document.createElement('div');row.className='compact-reference-row';
    const select=document.createElement('select');select.id='compact-reference-select';select.setAttribute('aria-label',t('reference.choose'));select.addEventListener('change',event=>{if(event.target.value)selectReference(event.target.value);});
    const remove=document.createElement('button');remove.id='compact-reference-remove';remove.type='button';remove.className='button compact';remove.textContent=t('action.remove');remove.addEventListener('click',()=>{const selected=currentReference();if(selected)removeReference(selected.id);});
    const savedContents=document.createElement('span');savedContents.id='compact-reference-saved-contents';savedContents.className='ui-state';savedContents.textContent=t('reference.savedContents');
    select.setAttribute('aria-describedby','compact-reference-saved-contents');
    const choice=document.createElement('label');choice.className='compact-reference-choice';choice.htmlFor=select.id;
    const label=document.createElement('span');label.textContent=t('reference.title');choice.append(label,select);
    row.append(choice,remove);const host=document.createElement('div');host.id='compact-reference-actions';controls.append(row,host,savedContents);workspace.prepend(controls);
  }
  const host=$('compact-reference-actions');
  controls.hidden=!compact;
  if(compact){if(actions.parentElement!==host)host.append(actions);renderReferenceList();}
  else {
    const pane=$('reference-pane'),welcome=$('ux-onboarding');
    const anchor=welcome?.parentElement===pane?welcome:$('reference-board');
    if(pane&&(actions.parentElement!==pane||actions.nextElementSibling!==anchor))pane.insertBefore(actions,anchor);
  }
}
function renderFrame(data){
  // The reference panel previews frames but does not own capture acknowledgements.
  if(referencePanel){
    if(data.error){projectStatus(state,metadata);return;}
    if(data.generation!==state.generation)return;
    latest=data;lastFrameAt=Date.now();lastDimensions={width:data.width,height:data.height};
    if(state.benchmarkComparison&&!benchmarkReferenceReady){benchmarkReference=window.ReferenceComparison.cloneAnalysis(data);benchmarkReferenceReady=true;}
    const drawData=selectedData();if(drawData)drawPreview(drawData);measurement(drawData||data,0);projectStatus(state,metadata);return;
  }
  if(data.error){window.scopes.done({frameId:data.frameId,generation:data.generation,error:data.error});return;}
  // Skip stale pixels, but ACK the delivered frame so the main process can release it.
  if(data.generation!==state.generation){window.scopes.done({frameId:data.frameId,generation:data.generation,elapsed:performance.now()-frameStarted});return;}
  if(minimizedScope){latest=data;lastFrameAt=Date.now();lastDimensions={width:data.width,height:data.height};window.scopes.done({frameId:data.frameId,generation:data.generation,elapsed:performance.now()-frameStarted});return;}
  const started=performance.now();latest=data;lastFrameAt=Date.now();lastDimensions={width:data.width,height:data.height};
  if(state.benchmarkComparison&&!benchmarkReferenceReady){benchmarkReference=window.ReferenceComparison.cloneAnalysis(data);benchmarkReferenceReady=true;}
  const drawData=selectedData();draw(drawData);const drawMs=performance.now()-started;if(viewMode==='combined')measurement(drawData||data,drawMs);projectStatus(state,metadata);
  window.scopes.done({frameId:data.frameId,generation:data.generation,count:data.count,invalid:data.invalid,actualRate:metadata.actualRate,captureMs:metadata.captureMs,captureProfile:metadata.captureProfile,latencyTargets:metadata.latencyTargets,roundTripMs:metadata.roundTripMs,analysisMs:data.analysisMs,drawMs,rendererElapsedMs:performance.now()-frameStarted,comparisonDrawMs:comparisonMode==='AB'?drawMs:0,elapsed:metadata.roundTripMs+performance.now()-frameStarted});
}
window.scopes.onState(next=>{
  const wasMinimized=minimizedScope;if(next.scopeWindow)minimizedScope=viewMode!=='combined'&&next.scopeWindow.minimized===true;
  const sourceChanged=state.source!==next.source||JSON.stringify(state.rect)!==JSON.stringify(next.rect)||state.sampleWidth!==next.sampleWidth;
  const modeChanged=comparisonMode!==(next.comparisonMode||comparisonMode);
  if(sourceChanged)clearRenderedData();
  state=next;comparisonMode=next.comparisonMode||comparisonMode;if(next.benchmarkComparison&&!benchmarkReferenceReady)comparisonMode='AB';const comparisonSelect=$('comparison-mode');if(comparisonSelect)comparisonSelect.value=comparisonMode==='AB'?'A':comparisonMode;$('run-status').textContent=next.running?t('status.running'):t('status.paused');$('pause').textContent=comparisonMode==='B'?t('action.samplingUnavailable'):next.running?t('action.pause'):t('action.resume');$('message').textContent=localizeRuntimeMessage(next.message);
  const compact=!referencePanel&&isCompactControlsState(next.detachedScopes);
  document.body.dataset.compactControls=compact?'true':'false';syncCompactReferenceControls(compact);
  const layoutMode=$('layout-mode');if(layoutMode)layoutMode.value=next.layoutMode||'combined';
  applyDockOrder(next.dock?.order,next.detachedScopes);
  updateScopeWindowControls(next.scopeWindow);
  syncSidebarBreakpoint({open:next.referencePanelOpen===true});
  if(wasMinimized&&!minimizedScope)renderSelectedData();
  const rate=$('rate');if(rate)rate.value=String(next.rate);const sample=$('sample');if(sample){sample.value=String(next.sampleWidth);sample.hidden=true;if(sample.parentElement)sample.parentElement.hidden=true;}const border=$('border');if(border)border.checked=next.border;const top=$('top');if(top)top.checked=next.alwaysOnTop!==false;
  $('region').textContent=next.source==='bars'?t('region.bars'):next.source==='image'?t('message.image'):next.rect?`(${next.rect.x}, ${next.rect.y}) · ${next.rect.width} × ${next.rect.height}`:'—';
  syncSelectionAdjustment(next);
  all('[data-sample-width]').forEach(node=>setText(node,'320'));projectStatus(next,metadata);
  if(sourceChanged||modeChanged)renderSelectedData();
  // A/B changes can wrap the localized chart controls. Size the plot after
  // their text and the statistics footer reflect this state, not the last one.
  if(Array.isArray(next.dock?.order))fitChartCanvases();
});
function localizeRuntimeMessage(message){
  if(message==='测试彩条 · 选择屏幕区域后开始实际捕获')return t('message.barsStart');
  if(message==='请先选择区域')return t('message.selectFirst');
  if(message==='图表渲染确认超时，采样已暂停')return t('message.renderTimeout');
  if(message==='主面板已移到选区外')return t('message.panelMoved');
  if(message==='没有找到不与选区重叠的可用位置')return t('message.noClearWorkArea');
  if(String(message).startsWith('DXGI 初始化失败: '))return i18n.locale==='en-US'?t('message.dxgiInitFailed'):`${t('message.dxgiInitFailed')}: ${String(message).slice('DXGI 初始化失败: '.length)}`;
  if(String(message).startsWith('静态对照图'))return t('message.image');
  if(String(message).startsWith('仅查看参考图'))return t('message.referenceOnly');
  if(String(message).includes('显示器配置发生变化'))return t('message.topology');
  const text=String(message);
  const selectionField=text.match(/^选区\s*(\w+)\s*必须是整数$/);if(selectionField)return t('message.selectionFieldInteger').replace('{field}',selectionField[1]);
  if(text.startsWith('选区精调失败'))return t('message.selectionAdjustFailed');
  if(text.startsWith('布局保存失败'))return t('message.layoutSaveFailed');
  if(text.startsWith('布局载入失败'))return t('message.layoutLoadFailed');
  if(text.startsWith('参考组已保存'))return t('message.referenceSaved');
  if(text.startsWith('参考组已载入'))return t('message.referenceLoaded');
  if(text==='暂无参考图')return t('message.noReference');
  if(text==='测试彩条 · 屏幕捕获暂停')return t('message.barsPaused');
  if(text==='A+B 实时比较 · B 使用静态缓存')return t('message.comparisonLive');
  if(i18n.locale==='en-US'&&/[\u3400-\u9fff]/.test(text))return t('message.runtimeError');
  return message;
}
const selectionAdjustmentFields=['x','y','width','height'];
const selectionAdjustmentInputs=Object.fromEntries(selectionAdjustmentFields.map(field=>[field,$(`selection-${field}`)]));
let selectionAdjustmentQueue=Promise.resolve();
function selectionAdjustmentRect(){
  const rect={};
  for(const field of selectionAdjustmentFields){const value=Number(selectionAdjustmentInputs[field]?.value);if(!Number.isSafeInteger(value))throw new Error(`选区 ${field} 必须是整数`);rect[field]=value;}
  return rect;
}
function syncSelectionAdjustment(next=state){
  const rect=next.source==='screen'&&next.rect?next.rect:null,section=$('selection-adjustment');
  if(section)section.hidden=!rect;
  if(!rect)return;
  for(const field of selectionAdjustmentFields)if(selectionAdjustmentInputs[field])selectionAdjustmentInputs[field].value=String(rect[field]);
}
function queueSelectionAdjustment(rect){
  selectionAdjustmentQueue=selectionAdjustmentQueue.then(()=>window.scopes.command('adjust-selection',rect)).catch(error=>comparisonError('message.selectionAdjustFailed',error));
  return selectionAdjustmentQueue;
}
function applySelectionAdjustment(){try{queueSelectionAdjustment(selectionAdjustmentRect());}catch(error){comparisonError('message.selectionAdjustFailed',error);}}
for(const field of selectionAdjustmentFields){const input=selectionAdjustmentInputs[field];if(!input)continue;input.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();const current=Number(input.value),step=event.shiftKey?10:1;if(!Number.isSafeInteger(current))return;const direction=event.key==='ArrowUp'||event.key==='ArrowRight'?1:-1;input.value=String(current+direction*step);applySelectionAdjustment();});}
for(const input of Object.values(selectionAdjustmentInputs).filter(Boolean))input.addEventListener('change',()=>{if(document.activeElement!==input)applySelectionAdjustment();});
$('apply-selection-adjustment')?.addEventListener('click',applySelectionAdjustment);
$('reset-selection-adjustment')?.addEventListener('click',()=>syncSelectionAdjustment(state));
window.scopes.onFrame(frame=>{metadata=frame;frameStarted=performance.now();renderFrame(frame);});
window.scopes.onReferenceSeed(reference=>{
  try{benchmarkReference=window.ReferenceComparison.cloneAnalysis(reference.analysis);}catch(error){comparisonError('reference.error.cache',error);return;}
  benchmarkReference.referenceId='benchmark-file';
  benchmarkReferenceReady=true;
  comparisonMode='AB';
  $('comparison-mode').value='A';
  referenceStatus('reference.status.cached',`${reference.name} · ${reference.width}×${reference.height}`);
});
for(const [id,action] of [['rate','rate'],['sample','sample']]){const node=$(id);if(node)node.onchange=event=>window.scopes.command(action,event.target.value);}
for(const id of ['border','top']){const node=$(id);if(node)node.onchange=event=>window.scopes.command(id,event.target.checked);}
const histMode=$('hist-mode');if(histMode)histMode.onchange=()=>{if(selectedData())histogram(selectedData());};const waveMode=$('wave-mode');if(waveMode)waveMode.onchange=()=>{if(selectedData())waveform(selectedData());};
$('image-button')?.addEventListener('click',()=>$('image-file')?.click());
$('view-reference')?.addEventListener('click',()=>{if(!activeB())return;comparisonMode='B';notifyComparisonMode();renderSelectedData();});
for(const button of [$('source-screen'),$('source-reference'),$('source-bars')].filter(Boolean))button.addEventListener('click',()=>{
  if(button.disabled)return;
  const source=button.dataset.source||button.id.replace(/^source-/,'');
  const previousMode=comparisonMode;
  if(source==='reference'){if(!activeB()){referenceStatus('reference.noImage');return;}comparisonMode='B';notifyComparisonMode();renderSelectedData();return;}
  comparisonMode='A';if(previousMode!=='A')notifyComparisonMode();
  renderSelectedData();
  window.scopes.command('source',{source}).then(()=>projectStatus(state,metadata)).catch(error=>{comparisonMode=previousMode;comparisonError('reference.error.mode',error);});
});
function bindPrimaryCommands(){
  for(const button of all('[data-action="select"], [data-action="pause"], [data-action="bars"]')){
    const action=button.dataset.action;
    button.addEventListener('click',()=>window.scopes.command(action==='bars'?'source':action,action==='bars'?{source:'bars'}:undefined));
  }
}
bindPrimaryCommands();
for(const button of all('[data-action="import-reference"], [data-action="import"]'))button.addEventListener('click',()=>$('image-file')?.click());
function bindStatusActions(){
  const commands={reselect:'select',retry:'retry','move-out':'relocate-panel'};
  for(const button of all('[data-status-action]')){
    const command=commands[button.dataset.statusAction];
    if(command)button.addEventListener('click',()=>window.scopes.command(command));
  }
}
bindStatusActions();
const tabReference=$('tab-reference')||$('sidebar-tab-reference'),tabMeasure=$('tab-measure')||$('sidebar-tab-measure');
const sidebarTabs=[tabReference,tabMeasure].filter(Boolean);
function activateSidebarTab(button,{focus=false,persist=true}={}){
  sidebarPage=button.dataset.tabName||button.id.replace(/^(?:sidebar-)?tab-/,'');
  if(persist)try{localStorage.setItem('screen-scopes.sidebar-page.v1',sidebarPage);}catch{}
  for(const tab of sidebarTabs){const active=tab===button;tab.classList.toggle('active',active);tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;}
  const panes=[...all('[data-pane]'),$('reference-pane'),$('measure-pane')].filter(Boolean);panes.forEach(pane=>{const key=pane.dataset.pane||pane.id.replace(/-pane$/,'');pane.hidden=key!==sidebarPage;});
  if(focus)button.focus();
}
for(const button of sidebarTabs){
  button.addEventListener('click',()=>activateSidebarTab(button));
  button.addEventListener('keydown',event=>{
    const index=sidebarTabs.indexOf(button),last=sidebarTabs.length-1;
    let next=index;
    if(event.key==='ArrowRight'||event.key==='ArrowDown')next=index===last?0:index+1;
    else if(event.key==='ArrowLeft'||event.key==='ArrowUp')next=index===0?last:index-1;
    else if(event.key==='Home')next=0;
    else if(event.key==='End')next=last;
    else return;
    event.preventDefault();activateSidebarTab(sidebarTabs[next],{focus:true});
  });
}
const initiallySelectedTab=sidebarTabs.find(tab=>tab.getAttribute('aria-selected')==='true')||sidebarTabs[0];
if(initiallySelectedTab)activateSidebarTab(initiallySelectedTab,{persist:false});
function syncSidebarBreakpoint({open=state.referencePanelOpen===true}={}){const sidebar=$('sidebar'),restore=$('sidebar-restore');if(sidebar)sidebar.hidden=!referencePanel;if(restore)restore.hidden=viewMode!=='combined'||referencePanel;if(restore){restore.setAttribute('aria-haspopup','dialog');restore.setAttribute('aria-expanded',String(Boolean(open)));restore.setAttribute('aria-label',t(open?'action.closeSidebar':'action.openSidebar'));restore.title=restore.getAttribute('aria-label');restore.textContent=open?'‹':'›';}const collapse=$('sidebar-collapse');if(collapse){if(referencePanel)collapse.removeAttribute('aria-expanded');else collapse.setAttribute('aria-expanded','false');collapse.setAttribute('aria-label',t(referencePanel?'action.closeSidebar':'action.collapseSidebar'));collapse.title=collapse.getAttribute('aria-label');}}
function setFocusMode(enabled,{initialize=false}={}){focusMode=enabled;if(viewMode==='combined')try{localStorage.setItem('screen-scopes.sidebar-focus.v1',String(enabled));}catch{}document.body.dataset.focus=String(enabled);syncSidebarBreakpoint({initialize});}
if(referencePanel){document.title=t('sidebar.reference');const title=document.querySelector('.preview-panel .section-head h2');if(title)title.textContent=t('sidebar.reference');const dragHeader=document.querySelector('.preview-panel .section-head');if(dragHeader)dragHeader.style.webkitAppRegion='drag';}
$('sidebar-collapse')?.addEventListener('click',()=>{if(referencePanel)window.scopes.command('close-reference-panel').catch(error=>comparisonError('scope.commandFailed',error));});$('sidebar-restore')?.addEventListener('click',()=>window.scopes.command('toggle-reference-panel').then(result=>{if(result?.ok===false)referenceStatus(result.reason==='no-adjacent-space'?'message.referencePanelNoSpace':'scope.commandFailed');}).catch(error=>comparisonError('scope.commandFailed',error)));
const focusToggle=$('sidebar-collapse');if(focusToggle)focusToggle.setAttribute('aria-controls','sidebar');
for(const button of all('[data-layout-action], [data-action="split-all"], [data-action="attach-all"], [data-action="tile"]'))button.addEventListener('click',()=>window.scopes.command('layout-action',{action:button.dataset.layoutAction||button.dataset.action}));
const moreMenu=$('more-menu');if(moreMenu&&moreMenu.tagName!=='DETAILS')moreMenu.hidden=true;
const restoreReferenceSession=document.createElement('button');restoreReferenceSession.id='restore-reference-session';restoreReferenceSession.type='button';restoreReferenceSession.className='menu-item';restoreReferenceSession.textContent=t('action.restoreReferenceSession');restoreReferenceSession.hidden=true;moreMenu?.querySelector('.menu-panel')?.append(restoreReferenceSession);
const savedContents=document.createElement('p');savedContents.className='caption';savedContents.textContent=t('reference.savedContents');$('reference-pane')?.insertBefore(savedContents,$('reference-pane').querySelector('.reference-actions'));
const referenceActions=document.querySelector('.reference-actions');if(referenceActions)$('reference-pane').insertBefore(referenceActions,$('reference-board'));
for(const id of ['save-reference-group','load-reference-group']){const button=$(id);if(button)button.title=t('reference.savedContents');}
document.addEventListener('pointerdown',event=>{if(moreMenu?.open&&!moreMenu.contains(event.target))moreMenu.open=false;});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&moreMenu?.open){moreMenu.open=false;moreMenu.querySelector('summary')?.focus();}});
async function queueReferenceFile(file,replaceId=null){
  const requestId=++referenceRequestId;
  pendingReferences.set(requestId,{file,replaceId});
  renderReferenceList();
  try{
    const bitmap=await createImageBitmap(file),canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);bitmap.close();
    const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data,bgra=new Uint8Array(rgba.length);
    for(let i=3;i<rgba.length;i+=4)if(rgba[i]!==255)throw new Error(t('reference.error.opaqueOnly'));
    for(let i=0;i<rgba.length;i+=4){bgra[i]=rgba[i+2];bgra[i+1]=rgba[i+1];bgra[i+2]=rgba[i];bgra[i+3]=rgba[i+3];}
    referenceWorker.postMessage({id:requestId,name:file.name,replaceId,width:canvas.width,height:canvas.height,bytes:bgra.buffer},[bgra.buffer]);
  }catch(error){pendingReferences.delete(requestId);renderReferenceList();comparisonError('reference.error.import',error);}
}
$('image-file').onchange=async event=>{for(const file of Array.from(event.target.files||[]))await queueReferenceFile(file);event.target.value='';};
const referenceBoard=$('reference-board');
if(referenceBoard&&viewMode==='combined'){
  const board=referenceBoard;
  board.dataset.dropAction=t('reference.dropAction');
  board.addEventListener('dragover',event=>{event.preventDefault();$('reference-board').classList.add('drop-target');});
  board.addEventListener('dragleave',event=>{if(!event.relatedTarget||!$('reference-board').contains(event.relatedTarget))$('reference-board').classList.remove('drop-target');});
  board.addEventListener('drop',async event=>{event.preventDefault();event.stopPropagation();board.classList.remove('drop-target');const files=Array.from(event.dataTransfer?.files||[]),images=files.filter(file=>file.type.startsWith('image/')),replaceId=files.length===1?event.target.closest?.('[data-reference-id]')?.dataset.referenceId||null:null;if(images.length!==files.length||!images.length)comparisonError('reference.imagesOnly');for(const file of images)await queueReferenceFile(file,replaceId);});
}
window.addEventListener('dragover',event=>event.preventDefault());
window.addEventListener('drop',event=>event.preventDefault());
window.addEventListener('paste',async event=>{if(viewMode!=='combined')return;const file=Array.from(event.clipboardData?.items||[]).find(item=>item.type.startsWith('image/'))?.getAsFile();if(file){event.preventDefault();await queueReferenceFile(file);}});
$('replace-reference').onclick=()=>{if(currentReference())$('reference-replace-file').click();};
$('reference-replace-file').onchange=async event=>{const file=event.target.files?.[0],selected=currentReference();if(file&&selected)await queueReferenceFile(file,selected.id);event.target.value='';};
$('comparison-mode').onchange=event=>{
  const next=event.target.value;
  if(next==='B'&&!activeB()){referenceStatus('reference.noImage');event.target.value=comparisonMode;return;}
  comparisonMode=next;notifyComparisonMode();renderSelectedData();animateScopeRefresh();
};
const layoutMode=$('layout-mode');if(layoutMode)layoutMode.onchange=event=>window.scopes.command('layout-action',{action:event.target.value==='split'?'split-all':'attach-all'}).catch(error=>comparisonError('layout.error',error));
function fileCommand(action,successKey,errorKey,value){return window.scopes.command(action,value).then(result=>{if(result?.canceled)return;referenceStatus(successKey,result?.filePath||'');}).catch(error=>comparisonError(errorKey,error));}
$('save-layout')?.addEventListener('click',()=>fileCommand('save-layout','message.layoutSaved','message.layoutSaveFailed'));
$('load-layout')?.addEventListener('click',()=>fileCommand('load-layout','message.layoutLoaded','message.layoutLoadFailed'));
function requestDiagnostics(){return window.scopes.command('export-diagnostics').then(result=>{
  if(result?.canceled)return;
  referenceStatus('action.exportDiagnostics',result?.filePath||'.cache/verification/diagnostics.json');
}).catch(error=>comparisonError('action.exportDiagnostics',error));}
$('export-diagnostics')?.addEventListener('click',requestDiagnostics);
$('status-diagnostic')?.addEventListener('click',requestDiagnostics);
$('save-reference-group').onclick=()=>fileCommand('save-reference-group','message.referenceSaved','reference.error.save',referenceStore.exportGroup());
$('load-reference-group').onclick=()=>fileCommand('load-reference-group','message.referenceLoaded','reference.error.group');
window.scopes.onReferenceGroup(group=>{
  try{
    clearReferenceRasterCaches();referenceStore.importGroup(group);if(viewMode==='combined')persistReferenceRecovery();renderReferenceList();
    if(viewMode==='combined')setText('comparison-status',`${t('reference.status.loaded')} · ${referenceStore.size} · ${t('reference.noPixelsSaved')}`);
    if((comparisonMode==='B'||comparisonMode==='AB')&&!minimizedScope){renderSelectedData();animateScopeRefresh();}
  }catch(error){comparisonError('reference.error.group',error);}
});
window.scopes.onReferenceGroupReplaced(()=>{if(viewMode==='combined')discardDeferredRecovery();});
window.scopes.onReferenceSelection(selection=>{
  try{
    clearReferenceRasterCaches();
    if(selection?.selectedId&&referenceStore.get(selection.selectedId))referenceStore.select(selection.selectedId);
    renderReferenceList();
    if((comparisonMode==='B'||comparisonMode==='AB')&&!minimizedScope){renderSelectedData();animateScopeRefresh();}
  }catch(error){comparisonError('reference.error.group',error);}
});
referenceWorker.onmessage=event=>{
  const result=event.data;
  pendingReferences.delete(result.id);renderReferenceList();
  if(result.error){comparisonError('reference.error.analysis',{message:result.error});return;}
  let analysis;
  try{analysis=window.ReferenceComparison.cloneAnalysis(result.analysis);}catch(error){comparisonError('reference.error.cache',error);return;}
  const id=result.replaceId||`ref-${Date.now()}-${result.id}`;
  const replaced=result.replaceId?referenceStore.get(result.replaceId):null,previousSelection=referenceStore.selected()?.id;
  try{
    const record={id,name:result.name,width:result.width,height:result.height,analysis,analysisCount:1,importedAt:new Date().toISOString()};
    if(result.replaceId)referenceStore.replace(result.replaceId,record);else referenceStore.add(record);
  }catch(error){comparisonError('reference.error.state',error);return;}
  const replacement=referenceStore.get(id);
  discardDeferredRecovery();
  clearReferenceRasterCaches();persistReferenceRecovery();syncReferenceGroup();renderReferenceList();referenceStatus(result.replaceId?'reference.status.replaced':'reference.status.cached',`${result.name} · ${referenceStore.size}`,{undo:replaced?()=>{
    const current=referenceStore.get(id);
    if(!current||current.name!==replacement.name||current.importedAt!==replacement.importedAt||!window.ReferenceComparison.compareAnalyses(current.analysis,replacement.analysis).passed){comparisonError('reference.undoUnavailable');return;}
    clearReferenceRasterCaches();referenceStore.replace(id,replaced);if(previousSelection&&referenceStore.get(previousSelection))referenceStore.select(previousSelection);
    persistReferenceRecovery();syncReferenceGroup();renderReferenceList();renderSelectedData();referenceStatus('reference.status.undone');
  }:null});
  if(comparisonMode==='B'||comparisonMode==='AB'){renderSelectedData();animateScopeRefresh();}
};
async function checkReferenceRecovery(){
  if(viewMode!=='combined'||referencePanel)return;
  let group=null;
  try{const raw=localStorage.getItem(referenceRecoveryKey);if(raw)group=JSON.parse(raw);}catch(error){localStorage.removeItem(referenceRecoveryKey);}
  if(!group?.references?.length)return;
  const dialog=recoveryDialog=$('recovery-dialog');
  const restore=async()=>{
    try{
      if(deferredReferenceGroup!==group)return;
      // A deferred group must not silently replace references imported since startup.
      if(referenceStore.size){showNotification(t('reference.undoUnavailable'),{error:true});return;}
      referenceStore.importGroup(group);deferredReferenceGroup=null;restoreReferenceSession.hidden=true;
      persistReferenceRecovery();syncReferenceGroup();renderReferenceList();renderSelectedData();referenceStatus('reference.status.recovered',`${referenceStore.size}`);dialog.close();
      await window.scopes.command('reference-recovery-restored');
    }catch(error){comparisonError('reference.error.recovery',error);}
  };
  restoreReferenceSession.onclick=restore;
  $('recover-reference').onclick=event=>{event.preventDefault();restore();};
  $('discard-reference').onclick=async event=>{event.preventDefault();localStorage.removeItem(referenceRecoveryKey);deferredReferenceGroup=null;restoreReferenceSession.hidden=true;referenceStatus('reference.tempDeleted');dialog.close();try{await window.scopes.command('reference-recovery-restored');}catch(error){comparisonError('reference.error.recovery',error);}};
  const defer=async event=>{
    event.preventDefault();if(!deferredReferenceGroup)return;
    try{await window.scopes.command('defer-reference-recovery');restoreReferenceSession.hidden=false;dialog.close();}
    catch(error){comparisonError('reference.error.recovery',error);}
  };
  dialog.querySelector('button[value="cancel"]').onclick=defer;
  dialog.addEventListener('cancel',defer);
  deferredReferenceGroup=group;
  try{
    const status=await window.scopes.command('reference-recovery-status');
    if(referenceStore.size)return;
    if(status?.mode==='restore'){await restore();return;}
    if(status?.mode==='deferred'){restoreReferenceSession.hidden=false;return;}
    dialog.showModal();
  }catch(error){restoreReferenceSession.hidden=false;comparisonError('reference.error.recovery',error);}
}
checkReferenceRecovery();
const shortcutInputs=Array.from(document.querySelectorAll('[data-shortcut-action]'));
shortcutInputs.forEach(input=>{input.placeholder=t('shortcut.unset');});
function acceleratorFromKey(event){
  if(['Control','Alt','Shift','Meta'].includes(event.key))return null;
  const parts=[];if(event.ctrlKey)parts.push('Ctrl');if(event.altKey)parts.push('Alt');if(event.shiftKey)parts.push('Shift');if(event.metaKey)parts.push('Meta');
  let key=event.key;
  if(key===' ')key='Space';else if(key.length===1)key=key.toUpperCase();
  if(key.startsWith('Arrow'))key=key.slice(5);
  return parts.length?`${parts.join('+')}+${key}`:null;
}
function loadShortcutSettings(){
  window.scopes.command('get-shortcuts').then(config=>{for(const input of shortcutInputs)input.value=config.bindings[input.dataset.shortcutAction]||'';}).catch(error=>comparisonError('message.shortcutLoadFailed',error));
}
shortcutInputs.forEach(input=>input.addEventListener('keydown',event=>{
  if(event.key==='Backspace'||event.key==='Delete'){event.preventDefault();input.value='';return;}
  if(['Tab','Enter','Escape'].includes(event.key))return;
  const accelerator=acceleratorFromKey(event);if(!accelerator)return;
  event.preventDefault();input.value=accelerator;
}));
$('save-shortcuts').onclick=()=>{
  const bindings=Object.fromEntries(shortcutInputs.map(input=>[input.dataset.shortcutAction,input.value||null]));
  window.scopes.command('set-shortcuts',{schemaVersion:1,bindings}).then(()=>referenceStatus('message.shortcutSaved')).catch(error=>comparisonError('message.shortcutSaveFailed',error));
};
window.scopes.onShortcut(action=>{
  if(action==='pause')$('pause').click();
  else if(action==='select')$('select').click();
  else if(action==='bars')$('bars').click();
  else if(action==='toggle-top'){const next=!$('top').checked;$('top').checked=next;window.scopes.command('top',next);}
});
loadShortcutSettings();
installDockInteractions();
if(viewMode!=='combined'){$('scope-status-bar').hidden=false;setInterval(()=>projectStatus(state,metadata),1000);}
$('scope-open-panel').addEventListener('click',()=>window.scopes.command('show-panel').catch(error=>comparisonError('scope.commandFailed',error)));
try{const storedPage=localStorage.getItem('screen-scopes.sidebar-page.v1');if(storedPage&&['reference','measure'].includes(storedPage)){const tab=$(`tab-${storedPage}`)||$(`sidebar-tab-${storedPage}`);if(tab)tab.click();}}catch{}
let savedFocusMode=false;try{savedFocusMode=localStorage.getItem('screen-scopes.sidebar-focus.v1')==='true';}catch{}setFocusMode(savedFocusMode,{initialize:true});
$('window-minimize')?.addEventListener('click',()=>window.scopes.command('window-minimize'));
$('window-close')?.addEventListener('click',()=>window.scopes.command('window-close'));
