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
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

async function main() {
  app.disableHardwareAcceleration();
  app.on('window-all-closed', () => {});
  await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { nodeIntegration: false, contextIsolation: true } });
  try {
    await win.loadURL(`file://${path.join(__dirname, '..', 'index.html').replaceAll('\\', '/')}`);
    const result = await win.webContents.executeJavaScript(`(() => {
      try {
      window.__probeErrors=[];window.addEventListener('error',event=>window.__probeErrors.push(String(event.error?.stack||event.message)));
      const canvas = document.createElement('canvas');
      canvas.style.width = '640px'; canvas.style.height = '320px';
      document.body.append(canvas);
      const surface = DisplaySurfaces.create(canvas, 320, 160);
      const first = { width: surface.width, height: surface.height, dpr: surface.dpr };
      const layer = surface.clearLayer('signal');
      const point = surface.toDevice(100.25, 40.5), size = surface.toDeviceSize(1, 1.5);
      const x0 = Math.floor(point.x), y0 = Math.floor(point.y);
      for (let y = y0; y < y0 + Math.ceil(size.height); y++) for (let x = x0; x < x0 + Math.ceil(size.width); x++) {
        const index = (y * surface.width + x) * 4;
        layer.image.data.set([255, 32, 16, 255], index);
      }
      surface.commit('signal');
      const image = surface.target.getImageData(0, 0, canvas.width, canvas.height).data;
      const row = Math.floor(point.y), colored = [];
      for (let x = 0; x < canvas.width; x++) if (image[(row * canvas.width + x) * 4] > 200) colored.push(x);
      const previousLayer = layer;
      surface.resize();
      const reused = surface.ensureLayer('signal') === previousLayer;
      const beforeDpr = surface.dpr;
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: beforeDpr + .25 });
      const dprChanged = surface.resize();
      const afterDpr = { width: surface.width, height: surface.height, dpr: surface.dpr };
      let backgroundGeometry;
      surface.drawBackground('geometry-test', (_ctx, geometry) => { backgroundGeometry = geometry; });
      const memoryBeforeDispose = surface.diagnostics();
      const labelCanvas = document.createElement('canvas'); labelCanvas.width = 800; labelCanvas.height = 300;
      const labelContext = labelCanvas.getContext('2d'); labelContext.setTransform(2.5, 0, 0, 1.875, 0, 0);
      const waveGeometry = { logicalWidth: 320, logicalHeight: 160, cssWidth: 640, cssHeight: 240, scaleX: 2, scaleY: 1.5 };
      window.ScopeRenderDiagnostics.drawLabel(labelContext, '255', 30, 20, 'left', '#ffffff', waveGeometry);
      const backgroundLabel = { font: labelContext.font, userWidth: labelContext.measureText('255').width, fontMetricsHeight: labelContext.measureText('255').actualBoundingBoxAscent + labelContext.measureText('255').actualBoundingBoxDescent };
      surface.retainLayers([]);
      const released = surface.diagnostics().layers === 0;
      surface.dispose();
      const disposedSurfaceCount = DisplaySurfaces.diagnostics().length;
      const fixedFootprints = [];
      for (const dpr of [1, 1.25, 2]) for (const cssWidth of [320, 640]) {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
        const target = document.createElement('canvas'); target.style.width = cssWidth + 'px'; target.style.height = cssWidth + 'px'; document.body.append(target);
        const testSurface = DisplaySurfaces.create(target, 320, 320), footprint = testSurface.cssPointSize(1).width;
        const layer = testSurface.clearLayer('signal'), x = Math.floor(testSurface.width / 2), y = Math.floor(testSurface.height / 2);
        for (let py = y; py < y + Math.ceil(footprint); py++) for (let px = x; px < x + Math.ceil(footprint); px++) layer.image.data.set([240, 20, 10, 255], (py * testSurface.width + px) * 4);
        testSurface.commit('signal');
        const pixels = testSurface.target.getImageData(0, 0, target.width, target.height).data;
        let rowWidth = 0; for (let px = 0; px < target.width; px++) if (pixels[(y * target.width + px) * 4] > 200) rowWidth++;
        fixedFootprints.push({ dpr, cssWidth, rowWidth, expectedPhysicalWidth: Math.ceil(dpr) });
        testSurface.dispose(); target.remove();
      }
      const histCanvas = document.getElementById('hist'), histMode = document.getElementById('hist-mode'); histMode.value = 'LUMA';
      const bins = Array(256).fill(0); bins[255] = 10;
      const histogram = { count: 10, hist: { LUMA: bins, R: bins, G: bins, B: bins, RGB: bins } }, histogramPixels = [];
      for (const dpr of [1, 1.25, 2]) for (const cssWidth of [320, 640]) {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
        histCanvas.style.width = cssWidth + 'px'; histCanvas.style.height = '150px';
        ScopeRenderDiagnostics.drawHistogram(histogram);
        const rect = histCanvas.getBoundingClientRect(), pixels = histCanvas.getContext('2d').getImageData(0, 0, histCanvas.width, histCanvas.height).data;
        const scaleX = histCanvas.width / rect.width, scaleY = histCanvas.height / rect.height, lastX = Math.round((rect.width - 8) * scaleX), peakY = Math.round((19 + (rect.height - 37) / 1.1) * scaleY);
        let colored = 0; for (let y = Math.max(0, peakY - 2); y < Math.min(histCanvas.height, peakY + 3); y++) for (let x = Math.max(0, lastX - 2); x < Math.min(histCanvas.width, lastX + 3); x++) { const i=(y*histCanvas.width+x)*4;if(pixels[i+1]>80&&pixels[i]>20)colored++; }
        histogramPixels.push({ dpr, cssWidth, backingWidth: histCanvas.width, backingHeight: histCanvas.height, colored });
      }
      const vectorCanvas=document.getElementById('vector'), vectorHost=document.createElement('div');vectorHost.style.cssText='position:fixed;left:0;top:0;width:320px;height:320px;';document.body.append(vectorHost);vectorHost.append(vectorCanvas);vectorCanvas.style.width='100%';vectorCanvas.style.height='100%';
      const vectorPixels=[];
      for(const dpr of [1,1.25,2])for(const cssWidth of [320,640,960,1280]){
        Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:dpr});vectorHost.style.width=cssWidth+'px';vectorHost.style.height=cssWidth+'px';
        ScopeRenderDiagnostics.drawVector(null);
        const rect=vectorCanvas.getBoundingClientRect(),w=vectorCanvas.width,h=vectorCanvas.height,context=vectorCanvas.getContext('2d'),background=context.getImageData(0,0,w,h).data,point=ReferenceCharts.rgbToScopePoint(192,128,64),cx=Math.round(point.x*w/320),cy=Math.round(point.y*h/320);
        ScopeRenderDiagnostics.drawVector({sample:new Uint8ClampedArray([192,128,64,255]),sw:1,sh:1});
        const pixels=context.getImageData(0,0,w,h).data,points=[];
        for(let y=cy-12;y<=cy+12;y++)for(let x=cx-12;x<=cx+12;x++){const i=(y*w+x)*4;if(pixels[i]!==background[i]||pixels[i+1]!==background[i+1]||pixels[i+2]!==background[i+2])points.push([x,y]);}
        const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);vectorPixels.push({dpr,cssWidth:rect.width,backingWidth:w,pointWidth:Math.max(...xs)-Math.min(...xs)+1,pointHeight:Math.max(...ys)-Math.min(...ys)+1});
      }
      vectorHost.style.width='320px';vectorHost.style.height='320px';Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:1});
      ScopeRenderDiagnostics.drawVector({sample:new Uint8ClampedArray([255,0,0,255]),sw:1,sh:1},'A');
      const aPixels=vectorCanvas.getContext('2d').getImageData(0,0,vectorCanvas.width,vectorCanvas.height).data;
      ScopeRenderDiagnostics.drawVector({sample:new Uint8ClampedArray([0,0,255,255]),sw:1,sh:1},'B');
      const bPixels=vectorCanvas.getContext('2d').getImageData(0,0,vectorCanvas.width,vectorCanvas.height).data;
      const regionCount=(pixels,cx,cy,predicate)=>{let count=0;for(let y=cy-4;y<=cy+4;y++)for(let x=cx-4;x<=cx+4;x++){const i=(y*vectorCanvas.width+x)*4;if(predicate(pixels[i],pixels[i+1],pixels[i+2],pixels[i+3]))count++;}return count;};
      const transition={aRed:regionCount(aPixels,160,10,(r,g,b,a)=>r>45&&g<40&&b<45&&a>0),bBlue:regionCount(bPixels,30,235,(r,g,b,a)=>b>45&&r<45&&g<45&&a>0),staleARed:regionCount(bPixels,160,10,(r,g,b,a)=>r>45&&g<40&&b<45&&a>0)};
      return { first, afterDpr, dprChanged, reused, released, colored, pixelCount: image.length / 4, backgroundGeometry, backgroundLabel, memoryBeforeDispose, disposedSurfaceCount, fixedFootprints, histogramPixels, vectorPixels, transition };
      } catch (error) { return { error: String(error && (error.stack || error)), probeErrors: window.__probeErrors }; }
    })()`);
    if (result.error) throw new Error(result.error);
    assert.ok(result.first.width >= 640 && result.first.height >= 320, 'signal surface uses CSS size times device pixel ratio');
    assert.ok(result.colored.length >= 3 && result.colored.length <= 8, 'one CSS-pixel point is rasterized across physical pixels, not stretched from a fixed 320px layer');
    assert.equal(result.reused, true, 'stable dimensions reuse the signal layer');
    assert.equal(result.dprChanged, true, 'DPR-only changes invalidate the surface');
    assert.ok(result.afterDpr.width > result.first.width, 'DPR changes allocate the matching physical width');
    assert.equal(result.released, true, 'unused signal layers release their backing buffers');
    const physicalBytes=result.afterDpr.width*result.afterDpr.height*4;
    assert.equal(result.memoryBeforeDispose.foregroundBytes, physicalBytes, 'foreground canvas bytes are counted');
    assert.equal(result.memoryBeforeDispose.layerCanvasBytes, physicalBytes, 'offscreen layer canvas bytes are counted');
    assert.equal(result.memoryBeforeDispose.imageDataBytes, physicalBytes, 'ImageData bytes are counted separately');
    assert.equal(result.memoryBeforeDispose.backgroundBytes, physicalBytes, 'cached background bytes are counted');
    assert.equal(result.memoryBeforeDispose.bytes, 4*physicalBytes, 'simultaneously live chart buffers are all included');
    assert.equal(result.disposedSurfaceCount, 0, 'dispose unregisters the surface and releases its buffers');
    assert.equal(result.backgroundGeometry.cssWidth, 640, 'offscreen background reports the target CSS width');
    assert.equal(result.backgroundGeometry.cssHeight, 320, 'offscreen background reports the target CSS height');
    assert.equal(result.backgroundLabel.font, '7.33333px "Segoe UI"', 'waveform background labels use 11 CSS-pixel text under anisotropic scaling');
    assert.ok(result.backgroundLabel.userWidth * 2 < 40, 'waveform background label width remains bounded in CSS pixels');
    assert.ok(result.backgroundLabel.fontMetricsHeight * 1.5 < 15, 'waveform background label font height remains 11 CSS pixels');
    for (const item of result.fixedFootprints) assert.equal(item.rowWidth, item.expectedPhysicalWidth, `CSS signal footprint stays 1px at CSS ${item.cssWidth}, DPR ${item.dpr}`);
    for (const item of result.histogramPixels) {
      assert.equal(item.backingWidth, Math.round(item.cssWidth * item.dpr), 'histogram retains CSS-sized geometry with DPR backing pixels');
      assert.equal(item.backingHeight, Math.round(150 * item.dpr), 'histogram vertical axis is not double-scaled');
      assert.ok(item.colored > 0, `last histogram bin remains visible at CSS ${item.cssWidth}px / DPR ${item.dpr}`);
    }
    for (const item of result.vectorPixels) {
      assert.equal(item.backingWidth, Math.round(item.cssWidth*item.dpr), 'vectorscope target uses CSS geometry and DPR');
      const baseline=result.vectorPixels.find(base=>base.cssWidth===320&&base.dpr===item.dpr);
      const capped=result.vectorPixels.find(max=>max.cssWidth===960&&max.dpr===item.dpr);
      if(item.cssWidth===320){
        assert.ok(item.pointWidth>0&&item.pointHeight>0, `baseline vectorscope point remains visible at CSS ${item.cssWidth}px / DPR ${item.dpr}`);
      }
      if(item.cssWidth===640){
        assert.ok(item.pointWidth>baseline.pointWidth, `vectorscope point width grows at CSS ${item.cssWidth}px / DPR ${item.dpr}`);
        assert.ok(item.pointHeight>baseline.pointHeight, `vectorscope point height grows at CSS ${item.cssWidth}px / DPR ${item.dpr}`);
      }
      if(item.cssWidth===1280){
        assert.ok(Math.abs(item.pointWidth-capped.pointWidth)<=1, `vectorscope point width is capped beyond 3x density at DPR ${item.dpr}`);
        assert.ok(Math.abs(item.pointHeight-capped.pointHeight)<=1, `vectorscope point height is capped beyond 3x density at DPR ${item.dpr}`);
        assert.ok(item.pointWidth<=Math.ceil(4.5*item.dpr)+1, `vectorscope point width remains within the 4.5 CSS-pixel cap at DPR ${item.dpr}`);
        assert.ok(item.pointHeight<=Math.ceil(4.5*item.dpr)+1, `vectorscope point height remains within the 4.5 CSS-pixel cap at DPR ${item.dpr}`);
      }
    }
    assert.ok(result.transition.aRed>0,'real A draw shows its red reference point');
    assert.ok(result.transition.bBlue>0,'real B draw shows its blue point');
    assert.equal(result.transition.staleARed,0,'A-to-B transition clears all A-only red pixels');
    console.log(JSON.stringify({ status: 'ok', ...result }));
  } finally {
    win.destroy();
  }
  app.exit(0);
}

main().catch(error => { console.error(error.stack || error); app.exit(1); });
