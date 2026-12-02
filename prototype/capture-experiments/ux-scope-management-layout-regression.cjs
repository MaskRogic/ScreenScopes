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
const fs = require('node:fs');
const prototypeDir = path.resolve(__dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function open(width, height, view) {
  const win = new BrowserWindow({ width, height, useContentSize: true, frame: false, show: false,
    webPreferences: { preload: path.join(prototypeDir, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: `scope-manage-layout-${process.pid}-${view}-${width}` } });
  win.setContentSize(width, height);
  await win.loadFile(path.join(prototypeDir, 'index.html'), view ? { search: `?view=${view}` } : {});
  await sleep(180);
  return win;
}

const base = { source:'bars', running:true, rate:2, sampleWidth:320, border:true, alwaysOnTop:true, rect:null, monitors:[], generation:1,
  comparisonMode:'A', layoutMode:'combined', detachedScopes:[], dock:{order:['histogram','vectorscope','waveform']}, productLifecycle:'running', message:'', captureBackend:'dxgi' };

async function main() {
  app.disableHardwareAcceleration(); app.commandLine.appendSwitch('lang', 'zh-CN'); app.on('window-all-closed', () => {});
  const dataDir = path.join(__dirname, '..', '..', '.cache', 'scope-management-layout', String(process.pid));
  fs.mkdirSync(dataDir, { recursive:true }); app.setPath('userData', path.join(dataDir, 'user-data')); app.setPath('sessionData', path.join(dataDir, 'session-data'));
  await app.whenReady(); ipcMain.handle('command', (_event, action) => action === 'get-shortcuts' ? {schemaVersion:1,bindings:{}} : {ok:true}); ipcMain.on('frame-done', () => {});
  const failures=[];
  const check=(name,ok,data)=>{console.log(`${ok?'PASS':'FAIL'} ${name}: ${JSON.stringify(data)}`);if(!ok)failures.push(name);};
  for(const [size,english] of [[[640,500],false],[[960,720],true]]){
  const panel=await open(...size);
  try {
    for(const [label,extra] of [
      ['docked',{detachedScopes:[],scopeWindows:{}}],
      ['independent',{detachedScopes:['histogram'],scopeWindows:{histogram:{detached:true,minimized:false,alwaysOnTop:true}}}],
      ['icon',{detachedScopes:['histogram'],scopeWindows:{histogram:{detached:true,minimized:true,alwaysOnTop:true}}}],
    ]){
      await panel.webContents.executeJavaScript(`document.getElementById('more-menu').open=true;document.querySelector('#more-menu .menu-panel').scrollTop=0`);
      panel.webContents.send('state',{...base,...extra}); await sleep(100);
      if(english)await panel.webContents.executeJavaScript(`(()=>{const names=['Histogram','Vectorscope','Waveform'];document.querySelectorAll('[data-scope-management] > span:first-child').forEach((n,i)=>n.textContent=names[i]);document.querySelectorAll('[data-scope-state]').forEach(n=>n.textContent=n.textContent==='主面板'?'Docked':n.textContent==='独立'?'Independent':'Icon');for(const [id,text] of [['focus','Focus'],['detach','Detach'],['minimize','Minimize as icon'],['attach','Dock in main panel'],['top','Always on top'],['restore','Restore']])document.querySelectorAll('[data-scope-command="'+id+'"]').forEach(n=>n.textContent=text);})()`);
      const state=await panel.webContents.executeJavaScript(`(() => {
        const root=document.getElementById('scope-management'),menu=document.querySelector('#more-menu .menu-panel');
        const rows=[...root.querySelectorAll('.scope-management-row')].map(row=>{const r=row.getBoundingClientRect(),name=row.querySelector(':scope > span:first-child'),status=row.querySelector('[data-scope-state]'),actions=row.querySelector('.scope-management-actions'),a=actions.getBoundingClientRect(),buttons=[...actions.querySelectorAll('button')].filter(button=>!button.hidden),rects=buttons.map(button=>{const x=button.getBoundingClientRect(),hit=document.elementFromPoint(x.left+x.width/2,x.top+x.height/2);return {id:button.dataset.scopeCommand,left:x.left,right:x.right,top:x.top,bottom:x.bottom,width:x.width,height:x.height,hit:hit===button||button.contains(hit)};});return {id:row.dataset.scopeManagement,rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height},name:name?.textContent,status:status?.textContent,actions:{left:a.left,right:a.right,top:a.top,bottom:a.bottom},buttons:rects,overlap:rects.some((x,i)=>rects.slice(i+1).some(y=>x.left<y.right&&x.right>y.left&&x.top<y.bottom&&x.bottom>y.top)),within:rects.every(x=>x.left>=a.left-1&&x.right<=a.right+1&&x.top>=a.top-1&&x.bottom<=a.bottom+1),viewport:rects.every(x=>x.left>=0&&x.right<=innerWidth&&x.top>=0&&x.bottom<=innerHeight&&x.hit)};});
        return {viewport:{width:innerWidth,height:innerHeight},menu:{scrollHeight:menu.scrollHeight,clientHeight:menu.clientHeight,scrollTop:menu.scrollTop},rows};
      })()`);
      const safe=state.rows.every(row=>row.name&&row.status&&row.actions.top>=row.rect.top&&row.actions.bottom<=row.rect.bottom+1&&!row.overlap&&row.within&&row.viewport);
      check(`${label}: action rows fit and do not overlap`,safe,state);
      const expected=label==='docked'?['focus','detach']:label==='independent'?['focus','minimize','attach','top']:['restore','attach','top'];
      const actual=state.rows.find(row=>row.id==='histogram').buttons.map(button=>button.id);
      check(`${label}: expected actions remain reachable`,JSON.stringify(actual)===JSON.stringify(expected),actual);
      await panel.webContents.executeJavaScript(`document.getElementById('more-menu').open=true`);
      const menu=await panel.webContents.executeJavaScript(`(()=>{const m=document.querySelector('#more-menu .menu-panel'),r=m.getBoundingClientRect();m.scrollTop=m.scrollHeight;return {scrollHeight:m.scrollHeight,clientHeight:m.clientHeight,scrollTop:m.scrollTop,bottom:r.bottom,viewport:innerHeight}})()`);
      check(`${label}: menu content remains scroll-reachable`,menu.scrollHeight>=menu.clientHeight&&menu.scrollTop>0&&menu.bottom<=menu.viewport+1,menu);
      await panel.webContents.executeJavaScript(`document.getElementById('more-menu').open=false`);
    }
  } finally { panel.destroy(); }
  }
  for(const [size,minimum] of [[[320,240],100],[[960,720],260]]){
    const view=await open(...size,'vectorscope');
    try{
      view.webContents.send('state',{...base,layoutMode:'split',detachedScopes:['histogram','vectorscope','waveform'],scopeWindow:{id:'vectorscope',detached:true,minimized:false,alwaysOnTop:true}});await sleep(120);
      const result=await view.webContents.executeJavaScript(`(()=>{const c=document.getElementById('vector'),r=c.getBoundingClientRect(),t=document.querySelector('[data-scope="vectorscope"]'),tr=t.getBoundingClientRect(),head=t.querySelector('.section-head').getBoundingClientRect();return {viewport:{width:innerWidth,height:innerHeight},canvas:{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},tile:{left:tr.left,top:tr.top,right:tr.right,bottom:tr.bottom},head:{bottom:head.bottom},square:Math.abs(r.width-r.height)<1,within:r.left>=tr.left-1&&r.right<=tr.right+1&&r.top>=head.bottom-1&&r.bottom<=tr.bottom+1};})()`);
      check(`${size.join('x')} vectorscope scales into available space`,result.canvas.width>=minimum&&result.square&&result.within,result);
    }finally{view.destroy();}
  }
  app.exit(failures.length?1:0);
}
main().catch(error=>{console.error(error.stack||error);app.exit(1);});
