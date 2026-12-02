'use strict';

// Real Electron renderer -> File -> reference worker -> B -> Canvas check.
// The input stays at the caller's path; neither source pixels nor screenshots are written.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  process.env.electron_config_cache = path.resolve('.cache/electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', __filename, ...process.argv.slice(2)], { env, stdio: 'inherit', windowsHide: true });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} else {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const { verifyHistogram, renderHistogram } = require('./histogram-render-regression.cjs');
  const { histogramStats } = require('../chart-statistics.js');
  app.disableHardwareAcceleration();
  app.setPath('userData', path.resolve('.cache', `histogram-import-check-${process.pid}`));
  const timeout = setTimeout(() => { console.error('Reference import check timed out'); app.exit(1); }, 30000);
  ipcMain.handle('command', (_event, action) => action === 'get-shortcuts' ? { bindings: {} } : null);
  app.whenReady().then(async () => {
    const requestedInput = process.argv.find(arg => arg.startsWith('--image-file='))?.slice('--image-file='.length);
    const input = requestedInput || path.resolve(__dirname, '..', '..', 'Assets', 'ReferenceFixtures', '06-hue-saturation.png');
    assert.ok(fs.existsSync(input), `reference image was not found: ${input}`);
    const bytes = fs.readFileSync(input);
    const window = new BrowserWindow({ show: false, width: 800, height: 700, webPreferences: {
      preload: path.resolve(__dirname, '..', 'preload.cjs'), contextIsolation: true, nodeIntegration: false,
      partition: `histogram-check-${process.pid}`,
    } });
    await window.loadFile(path.resolve(__dirname, '..', 'index.html'));
    const result = await window.webContents.executeJavaScript(`(async () => {
      const bytes=Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}),c=>c.charCodeAt(0));
      await queueReferenceFile(new File([bytes], 'verification.jpg', { type:'image/jpeg' }));
      await new Promise((resolve,reject)=>{
        const started=performance.now();const interval=setInterval(()=>{
          if(referenceStore.size){clearInterval(interval);resolve();}
          else if(performance.now()-started>10000){clearInterval(interval);reject(new Error('Import failed: '+$('message').textContent+' / '+$('comparison-status').textContent));}
        },20);
      });
      $('comparison-mode').value='B';$('comparison-mode').dispatchEvent(new Event('change'));
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const canvas=$('hist'),rect=canvas.getBoundingClientRect(),pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      const geometry={canvasWidth:canvas.width,canvasHeight:canvas.height,rectWidth:rect.width,rectHeight:rect.height,
        physicalXScale:canvas.width/rect.width,physicalYScale:canvas.height/rect.height,plotLeft:40,plotRight:8,plotTop:19,plotBottom:18};
      const plotLeft=Math.ceil(geometry.plotLeft*geometry.physicalXScale),plotRight=Math.floor(canvas.width-geometry.plotRight*geometry.physicalXScale);
      const plotTop=Math.ceil(geometry.plotTop*geometry.physicalYScale),plotBottom=Math.floor(canvas.height-geometry.plotBottom*geometry.physicalYScale);
      let top=canvas.height;
      for(let y=plotTop;y<plotBottom;y++)for(let x=plotLeft;x<plotRight;x++){
        const i=(y*canvas.width+x)*4;
        if(pixels[i+1]>100 && pixels[i+1]-pixels[i]>25 && pixels[i+2]-pixels[i]>10)top=Math.min(top,y);
      }
      const a=currentReference().analysis;
      return {width:a.width,height:a.height,count:a.count,hist:a.hist,geometry,paintedTop:top,source:comparisonMode,label:$('statistics').textContent};
    })()`);
    assert.equal(result.source, 'B');
    assert.ok(result.label.startsWith('B '), 'reference must be labeled B');
    const geometry=result.geometry, peak=Math.max(...result.hist.LUMA);
    const expectedTop=(geometry.plotTop+(geometry.rectHeight-geometry.plotTop-geometry.plotBottom)*(1-peak/(peak*1.1)))*geometry.physicalYScale;
    const peakCheck={expectedTop,actualTop:result.paintedTop,tolerancePhysicalPixels:2,geometry,peak};
    assert.ok(Math.abs(result.paintedTop-expectedTop)<=2,`actual painted peak must match independently calculated plot scaling: ${JSON.stringify(peakCheck)}`);
    verifyHistogram(result, 'LUMA', { source: 'B' });
    const baseline = process.argv.find(arg => arg.startsWith('--baseline-revision='))?.slice('--baseline-revision='.length);
    if (baseline) {
      const { execFileSync } = require('node:child_process');
      const vm = require('node:vm');
      const rendererSource = execFileSync('git', ['show', `${baseline}:prototype/renderer.js`], { encoding: 'utf8', windowsHide: true });
      const chartSource = execFileSync('git', ['show', `${baseline}:prototype/chart-projection.js`], { encoding: 'utf8', windowsHide: true });
      const sandbox = { module: { exports: {} } };
      vm.runInNewContext(chartSource, sandbox);
      const old = renderHistogram(result, 'LUMA', { source: 'B', rendererSource, chartProjection: sandbox.module.exports });
      const top = Math.min(...old.fills[0].slice(1, 257).map(point => point[1]));
      console.log(JSON.stringify({ baselineRevision: baseline, baselinePeakFraction: (150 - top) / 150, baselinePeakTop: top, baselineEvaluatedInMemory: true }));
    }
    console.log(JSON.stringify({ status: 'ok', inputDimensions: [result.width, result.height], pixels: result.count,
      luma: histogramStats(result.hist.LUMA), geometry: result.geometry, paintedTop: result.paintedTop,
      expectedTop, source: result.source, realReferenceWorker: true, actualCanvasPixelsChecked: true, originalPixelsPersisted: false }));
    clearTimeout(timeout);window.destroy();app.quit();
  }).catch(error => { console.error(error);clearTimeout(timeout);app.exit(1); });
}
