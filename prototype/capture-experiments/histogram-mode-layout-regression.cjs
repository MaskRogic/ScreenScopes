'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const root = path.resolve(arg('root') || path.join(__dirname, '..', '..'));

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ScreenScopes-Histogram-Layout-'));
  try {
    const locales = arg('locale') ? [arg('locale')] : ['zh-CN', 'en-US'];
    for (const locale of locales) {
      const result = spawnSync(arg('electron') || require('electron'), [__filename, ...process.argv.slice(2), `--locale=${locale}`, `--temp=${temporary}`, `--lang=${locale}`], { cwd: temporary, env, encoding: 'utf8', windowsHide: true, timeout: 45000 });
      process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
      if (result.error) throw result.error;
      if (result.status !== 0) process.exitCode = result.status || 1;
    }
  } finally {
    if (!path.resolve(temporary).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(temporary).startsWith('ScreenScopes-Histogram-Layout-')) throw new Error('Unsafe temporary path');
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
} else {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const { analyze } = require(path.join(root, 'prototype', 'analyze.js'));
  const locale = arg('locale');
  app.commandLine.appendSwitch('lang', locale);
  app.setPath('userData', path.join(arg('temp'), locale));
  app.on('window-all-closed', () => {});
  ipcMain.handle('command', (_event, action) => action === 'get-shortcuts' ? { schemaVersion: 1, bindings: {} } : { ok: true });
  const modes = ['LUMA', 'Colors', 'RGB', 'R', 'G', 'B', 'RGB', 'Colors', 'LUMA'];
  const pixels = new Uint8Array(64 * 32 * 4);
  for (let index = 0; index < pixels.length; index += 4) pixels.set([index % 256, index * 3 % 256, 255 - index % 256, 255], index);
  const raw = analyze({ width: 64, height: 32, bytes: pixels, segments: [{ x: 0, y: 0, width: 64, height: 32 }], sampleWidth: 64 });
  const fixture = JSON.parse(JSON.stringify(raw, (_key, value) => ArrayBuffer.isView(value) ? Array.from(value) : value));
  const failures = [], cases = [];
  const settle = window => window.webContents.executeJavaScript('new Promise(resolve=>{let frames=0;function next(){if(++frames===12)resolve();else requestAnimationFrame(next);}requestAnimationFrame(next);})');
  const measure = window => window.webContents.executeJavaScript(`(()=>{const canvas=document.getElementById('hist'),footer=document.getElementById('statistics'),tile=canvas.closest('.scope-tile');const rect=node=>{const r=node.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};return{locale:document.documentElement.lang,canvas:rect(canvas),footer:rect(footer),text:footer.textContent,footerClientHeight:footer.clientHeight,footerScrollHeight:footer.scrollHeight,footerOverflow:getComputedStyle(footer).overflowY,footerTabIndex:footer.tabIndex,footerTitle:footer.title,footerAriaLabel:footer.getAttribute('aria-label'),tile:rect(tile),documentWidth:document.documentElement.scrollWidth,viewportWidth:innerWidth};})()`);

  app.whenReady().then(async () => {
    for (const [view, width, height, focus = false] of [['combined', 640, 500], ['combined', 1000, 720], ['combined', 640, 500, true], ['combined', 1000, 720, true], ['histogram', 320, 260], ['histogram', 560, 360]]) {
      const window = new BrowserWindow({ width, height, useContentSize: true, frame: false, show: false, webPreferences: { preload: path.join(root, 'prototype', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: `hist-mode-${process.pid}-${view}-${width}` } });
      window.setContentSize(width, height);
      await window.loadFile(path.join(root, 'prototype', 'index.html'), view === 'combined' ? {} : { query: { view } });
      window.showInactive();
      await window.webContents.executeJavaScript(`latest=${JSON.stringify(fixture)};latest.sample=new Uint8ClampedArray(latest.sample);latest.rgba=new Uint8ClampedArray(latest.rgba);histogram(latest);fitChartCanvases();`);
      if (view === 'combined') await window.webContents.executeJavaScript(`applyDockOrder(['histogram','vectorscope','waveform'],[]);${focus?"document.querySelector('[data-scope-focus=histogram]').click();":''}`);
      await settle(window);
      const measurements = [];
      for (const mode of modes) {
        await window.webContents.executeJavaScript(`document.getElementById('hist-mode').value=${JSON.stringify(mode)};document.getElementById('hist-mode').dispatchEvent(new Event('change',{bubbles:true}));`);
        await settle(window);
        measurements.push({ mode, ...await measure(window) });
      }
      const first = measurements[0];
      for (const row of measurements) {
        if (row.locale !== locale) failures.push(`${view} ${width}: expected ${locale}, got ${row.locale}`);
        if (['x', 'y', 'width', 'height'].some(axis => Math.abs(row.canvas[axis] - first.canvas[axis]) > 0.1)) failures.push(`${view} ${width} ${row.mode}: canvas changed from ${first.canvas.width}x${first.canvas.height} to ${row.canvas.width}x${row.canvas.height}`);
        if (row.documentWidth > row.viewportWidth + 1) failures.push(`${view} ${width}: viewport horizontal overflow`);
        if (row.footer.y < row.canvas.y + row.canvas.height - 1 || row.footer.y + row.footer.height > row.tile.y + row.tile.height + 1) failures.push(`${view} ${width} ${row.mode}: statistics overlap chart or extend outside tile`);
        if (row.footerTabIndex !== 0) failures.push(`${view} ${width}: statistics are not keyboard focusable`);
        if (!row.text.includes('2,048') || row.mode === 'RGB' && !row.text.includes('6,144')) failures.push(`${view} ${width} ${row.mode}: lost exact pixel/channel sample statistics`);
      }
      await window.webContents.executeJavaScript("document.getElementById('hist-mode').value='RGB';document.getElementById('hist-mode').dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('statistics').focus();document.getElementById('statistics').scrollTop=0;");
      await settle(window); window.focus(); window.webContents.focus();
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'End' });
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'End' });
      await settle(window);
      const keyboard = await window.webContents.executeJavaScript(`(()=>{const footer=document.getElementById('statistics'),text=footer.firstChild,range=document.createRange();range.setStart(text,Math.max(0,text.length-1));range.setEnd(text,text.length);const end=range.getBoundingClientRect(),r=footer.getBoundingClientRect();return{focused:document.activeElement===footer,scrollTop:footer.scrollTop,maximum:footer.scrollHeight-footer.clientHeight,endVisible:end.top>=r.top-1&&end.bottom<=r.bottom+1,describedBy:document.getElementById('hist').getAttribute('aria-describedby'),text:footer.textContent};})()`);
      if (!keyboard.focused || keyboard.maximum > 0 && (keyboard.scrollTop < keyboard.maximum - 1 || !keyboard.endVisible)) failures.push(`${view} ${width}: End key cannot reveal the final RGB statistic`);
      if (keyboard.describedBy !== 'statistics') failures.push(`${view} ${width}: chart does not expose its full statistics description`);
      cases.push({ view, width, height, focus, measurements, keyboard }); window.destroy();
    }
    const report = { status: failures.length ? 'failed' : 'ok', locale, modes, realRenderer: true, cases, failures };
    const reportDirectory = path.resolve(arg('report-dir') || path.join(root, '.cache', 'histogram-mode-layout')); fs.mkdirSync(reportDirectory, { recursive: true });
    const reportFile = path.join(reportDirectory, `${arg('label') || 'current'}-${locale}.json`); fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ status: report.status, locale, report: reportFile, failures, cases: cases.map(item => ({ view: item.view, width: item.width, sizes: item.measurements.map(row => ({ mode: row.mode, canvasHeight: row.canvas.height, footerHeight: row.footer.height })) })) }));
    app.exit(failures.length ? 1 : 0);
  }).catch(error => { console.error(error.stack || error); app.exit(1); });
}
