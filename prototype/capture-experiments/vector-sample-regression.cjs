'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rendererSource = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
const legacyWaveformFootprint = process.env.SPARSE_TEST_LEGACY_WAVEFORM === '1';
const renderer = legacyWaveformFootprint
  ? rendererSource.replace('footprintWidth=Math.max(surface.cssPointSize(1).width,sampleIntervalCss*surface.width/320)', 'footprintWidth=surface.cssPointSize(1).width')
  : rendererSource;
if (legacyWaveformFootprint) assert.notEqual(renderer, rendererSource, 'legacy waveform mode substitutes the pre-fix fixed point footprint');
const surfaceModule = fs.readFileSync(path.join(__dirname, '..', 'chart-surface.js'), 'utf8');
const stampStart = renderer.indexOf('function blendPixel(');
const initializerStart = renderer.indexOf('const chartSurfaces=new Map();');
const stampEnd = renderer.indexOf('function blank(', stampStart);
assert.ok(stampStart >= 0 && stampEnd > stampStart, 'renderer pixel stamp helpers must remain available at the diagnostic seam');
const stampHelpers = renderer.slice(stampStart, stampEnd).replace('function stamp(buffer,width,height,x,y,w,h,r,g,b,alpha,screen=false){', 'function stamp(buffer,width,height,x,y,w,h,r,g,b,alpha,screen=false){recordStamp(x,y,w,h,r,g,b,alpha,screen);');
const initializerEnd = renderer.indexOf('function getChartSurface(', initializerStart);
const chartStart = renderer.indexOf('function chartSummary(', initializerEnd);
const waveformStart = renderer.indexOf('\nfunction waveform(data){', chartStart);
assert.ok(initializerStart >= 0 && initializerEnd > initializerStart, 'renderer cache and surface initializers must remain together');
assert.ok(chartStart > initializerEnd && waveformStart > chartStart, 'renderer chart functions must remain available at the diagnostic seam');
const rendererInitializers = (renderer.slice(initializerStart, initializerEnd) + renderer.slice(initializerEnd, chartStart)).replace('function stamp(buffer,width,height,x,y,w,h,r,g,b,alpha,screen=false){', 'function stamp(buffer,width,height,x,y,w,h,r,g,b,alpha,screen=false){recordStamp(x,y,w,h,r,g,b,alpha,screen);');
const chartFunctions = renderer.slice(chartStart, waveformStart);
const waveformEnd = renderer.indexOf('\nfunction scopeTileVisible(', waveformStart);
assert.ok(waveformEnd > waveformStart, 'renderer waveform function must remain available at the diagnostic seam');
const waveformFunction = renderer.slice(waveformStart, waveformEnd);

const outlineCalls = [];
const layerImages = [];
const stampCalls = [];
let layerCommits = 0;
const canvases = [];
const makeContext = canvas => ({
  canvas, globalAlpha: 1, globalCompositeOperation: 'source-over', strokeStyle: '',
  fillRect() {}, beginPath() {}, arc() {}, stroke() {}, strokeRect(...args) { outlineCalls.push({ alpha: this.globalAlpha, color: this.strokeStyle, args }); },
  moveTo() {}, lineTo() {}, save() {}, restore() {}, translate() {}, scale() {},
  measureText() { return { width: 8 }; }, fillText() {}, setTransform() {}, clearRect() {},
  drawImage() {},
  putImageData(image) { if (canvas !== vectorCanvas) { layerCommits++; layerImages.push(new Uint8ClampedArray(image.data)); } },
});
const makeCanvas = (id = '') => {
  const canvas = { id, width: 320, height: 320, cssWidth: 320, cssHeight: 320, title: '', setAttribute() {}, getBoundingClientRect() { return { width: this.cssWidth, height: this.cssHeight }; }, getContext() { return this.context || (this.context = makeContext(this)); } };
  canvases.push(canvas);
  return canvas;
};
const vectorCanvas = makeCanvas('vector');
const summaryNode = { textContent: '' };
const waveCanvas = makeCanvas('wave');
const waveSummaryNode = { textContent: '' };
const waveMode = { value: 'LUMA' };
const sandbox = {
  document: { documentElement: { lang: 'en' }, getElementById(id) { return id === 'vector' ? vectorCanvas : id === 'vector-summary' ? summaryNode : id === 'wave' ? waveCanvas : id === 'wave-summary' ? waveSummaryNode : id === 'wave-mode' ? waveMode : null; }, createElement: () => makeCanvas() },
  window: { devicePixelRatio: 1, ReferenceCharts: { rgbToScopePoint(r, g, b) { return { x: r ? 160 : 10, y: 100, saturation: 1, hue: r ? 0 : 240 }; }, waveformPoint(x, sampleWidth, value, width, height) { return { x: x / sampleWidth * width, y: height - value / 255 * height }; } } },
  ImageData: class ImageData { constructor(width, height) { this.data = new Uint8ClampedArray(width * height * 4); } },
  Math, Uint8ClampedArray,
  $: id => id === 'vector' ? vectorCanvas : id === 'vector-summary' ? summaryNode : id === 'wave' ? waveCanvas : id === 'wave-summary' ? waveSummaryNode : id === 'wave-mode' ? waveMode : null,
  t: key => ({ 'chart.vectorSummary': 'count={count}', 'chart.vectorSummaryCompare': 'A {a} B {b}', 'chart.waveSummary': '{sw}x{sh} count={count} min={min} max={max} mean={mean}', 'chart.waveSummaryChannel': '{channel} {sw}x{sh} count={count} min={min} max={max} mean={mean}', 'chart.noValidPixels': 'no valid pixels', 'chart.waveform': 'waveform' }[key] || key),
  comparisonMode: 'A',
  recordStamp(x, y, width, height, r, g, b, alpha, screen) { stampCalls.push({ x, y, width, height, r, g, b, alpha, screen }); },
};
const vmContext = vm.createContext(sandbox);
vm.runInContext(surfaceModule, vmContext);
vm.runInContext(stampHelpers, vmContext);
vm.runInContext(rendererInitializers, vmContext);
vm.runInContext(chartFunctions, vmContext);
vm.runInContext(waveformFunction, vmContext);
const diagnostics = vmContext.window.ScopeRenderDiagnostics;
assert.ok(diagnostics && typeof diagnostics.drawVector === 'function', 'renderer diagnostics expose vector drawing');

const aPixels = new Uint8ClampedArray(320 * 4);
for (let x = 0; x < 320; x++) aPixels.set(x % 2 ? [0, 0, 255, 255] : [255, 0, 0, 255], x * 4);
const a = { sample: aPixels, sw: 320, sh: 1 };
diagnostics.drawVector(a);
assert.equal(summaryNode.textContent, 'count=320', 'A summary counts all 320 valid samples');
assert.equal(aPixels.filter((_, index) => index % 4 === 0 && aPixels[index] === 255).length, 160, 'A fixture contains exactly 160 red samples');
assert.equal(aPixels.filter((_, index) => index % 4 === 2 && aPixels[index] === 255).length, 160, 'A fixture contains exactly 160 blue samples');
assert.equal(aPixels.filter((_, index) => index % 4 === 3 && aPixels[index] >= 20).length, 320, 'A fixture contains 320 samples above the alpha threshold');
assert.equal(aPixels.length / 4, 320, 'measurement sample count follows the complete valid A input');
assert.ok(layerImages[0].some((value, index) => index % 4 === 0 && value === 255), 'A layer renders red samples');
assert.ok(layerImages[0].some((value, index) => index % 4 === 2 && value === 255), 'A layer renders blue samples');
const vectorFootprint = () => [...new Set(stampCalls.map(call => call.width))];
assert.deepEqual(vectorFootprint(), [1.5], '320px CSS vectorscope keeps the original 1.5px point footprint');

vectorCanvas.cssWidth = 640;
vectorCanvas.cssHeight = 640;
stampCalls.length = 0;
diagnostics.drawVector(a);
assert.equal(summaryNode.textContent, 'count=320', '640px CSS vectorscope preserves the valid sample count');
const expandedFootprint = vectorFootprint();
assert.deepEqual(expandedFootprint, [3], '640px CSS vectorscope increases the point footprint with the surface');

vectorCanvas.cssWidth = 960;
vectorCanvas.cssHeight = 960;
stampCalls.length = 0;
diagnostics.drawVector(a);
assert.equal(summaryNode.textContent, 'count=320', 'larger CSS vectorscope preserves the valid sample count');
const cappedFootprint = vectorFootprint();
assert.deepEqual(cappedFootprint, [4.5], 'vectorscope density reaches the intended three-times cap');

vectorCanvas.cssWidth = 1280;
vectorCanvas.cssHeight = 1280;
stampCalls.length = 0;
diagnostics.drawVector(a);
assert.deepEqual(vectorFootprint(), cappedFootprint, 'vectorscope point footprint stays capped beyond three-times density');
assert.equal(summaryNode.textContent, 'count=320', 'vectorscope cap does not change the sample summary');

vectorCanvas.cssWidth = 320;
vectorCanvas.cssHeight = 320;

vmContext.comparisonMode = 'A';
stampCalls.length = 0;
const aLayerStart = layerImages.length;
diagnostics.drawVector(a);
const singleSourceAStamps = JSON.stringify(stampCalls);
const singleSourceAPixels = layerImages[aLayerStart];
vmContext.comparisonMode = 'B';
stampCalls.length = 0;
const bLayerStart = layerImages.length;
const rasterizationsBeforeSingleB = diagnostics.vectorReferenceRasterizations();
diagnostics.drawVector(a);
assert.equal(JSON.stringify(stampCalls), singleSourceAStamps, 'the same sample has identical point positions, colors, opacity, and footprint in standalone A and B');
assert.deepEqual(layerImages[bLayerStart], singleSourceAPixels, 'the same sample produces byte-identical standalone A and B raster pixels');
assert.equal(diagnostics.vectorReferenceRasterizations(), rasterizationsBeforeSingleB + 1, 'standalone B rasterizes its filled layer once');
const cachedFilledB = canvases.at(-1);
assert.equal(cachedFilledB.width, 320, 'the standalone B filled raster stays allocated while cached');
stampCalls.length = 0;
const layerCommitsBeforeWarmB = layerCommits;
diagnostics.drawVector(a);
assert.equal(stampCalls.length, 0, 'a warm standalone B draw reuses its raster without stamping samples again');
assert.equal(layerCommits, layerCommitsBeforeWarmB, 'a warm standalone B draw does not rerasterize');
assert.equal(diagnostics.vectorReferenceRasterizations(), rasterizationsBeforeSingleB + 1, 'a warm standalone B draw keeps one filled cache entry');

const replacementAPixels = new Uint8ClampedArray(aPixels);
replacementAPixels[0] = 10;
const replacementA = { sample: replacementAPixels, sw: 320, sh: 1 };
diagnostics.drawVector(replacementA);
assert.equal(diagnostics.vectorReferenceRasterizations(), rasterizationsBeforeSingleB + 2, 'a changed standalone B sample replaces its filled raster');
assert.deepEqual([cachedFilledB.width, cachedFilledB.height], [1, 1], 'replacement releases the superseded filled raster');
assert.equal(canvases.at(-1).width, 320, 'replacement leaves one current filled raster allocated');

const bPixels = new Uint8ClampedArray(320 * 4);
for (let x = 0; x < 320; x++) bPixels.set([0, 0, 255, x < 160 ? 20 : 19], x * 4);
const b = { sample: bPixels, sw: 320, sh: 1 };
const commitsBeforeB = layerCommits;
vmContext.comparisonMode = 'B';
stampCalls.length = 0;
const rasterizationsBeforeStandaloneBlueB = diagnostics.vectorReferenceRasterizations();
diagnostics.drawVector(b);
assert.equal(summaryNode.textContent, 'count=160', 'B includes alpha 20 and excludes alpha 19');
assert.equal(bPixels.filter((_, index) => index % 4 === 3 && bPixels[index] >= 20).length, 160, 'B fixture has exactly 160 samples at or above the alpha threshold');
assert.equal(stampCalls.length, 160, 'single-source B cold render uses the filled original-color point kernel');
assert.equal(layerCommits, commitsBeforeB + 1, 'single-source B cold render commits a filled original-color raster');
assert.equal(diagnostics.vectorReferenceRasterizations(), rasterizationsBeforeStandaloneBlueB + 1, 'single-source B creates a filled cache entry');
const cachedBlueB = canvases.at(-1);

stampCalls.length = 0;
diagnostics.drawVector(b);
assert.equal(stampCalls.length, 0, 'repeated single-source B reuses its filled raster');
assert.equal(diagnostics.vectorReferenceRasterizations(), rasterizationsBeforeStandaloneBlueB + 1, 'repeated single-source B does not rerasterize');

const comparisonA = { sample: aPixels, sw: 320, sh: 1 };
const comparisonB = { sample: bPixels, sw: 320, sh: 1 };
vmContext.comparisonMode = 'AB';
diagnostics.drawVector({ comparison: { a: comparisonA, b: comparisonB } });
assert.equal(summaryNode.textContent, 'A count=320 B count=160', 'AB preserves the full A count and applies the shared threshold to B');
assert.equal(layerCommits, commitsBeforeB + 2, 'AB commits its fresh A layer once and overlays B without a stale second commit');
assert.equal(diagnostics.vectorReferenceRasterizations(), rasterizationsBeforeStandaloneBlueB + 2, 'A+B still rasterizes B as a cached outline');
const cachedB = canvases.at(-1);
assert.equal(cachedB.width, 320, 'the A+B B-outline raster remains allocated while cached');
assert.deepEqual([cachedBlueB.width, cachedBlueB.height], [1, 1], 'switching from standalone B releases its filled-style cache');
const pointOutlines = outlineCalls.filter(call => call.color.startsWith('rgb('));
assert.ok(pointOutlines.length >= 160 && pointOutlines.every(call => call.alpha === .9), 'A+B B outlines retain their established 0.9 opacity');
diagnostics.drawVector({ comparison: { a: comparisonA, b: comparisonB } });
assert.equal(diagnostics.vectorReferenceRasterizations(), rasterizationsBeforeStandaloneBlueB + 2, 'a repeated A+B draw reuses its B outline raster');
assert.equal(canvases.at(-1), cachedB, 'an A+B cache hit does not allocate another raster canvas');

const replacementPixels = new Uint8ClampedArray(bPixels);
replacementPixels[0] = 10;
const replacement = { sample: replacementPixels, sw: 320, sh: 1 };
diagnostics.drawVector({ comparison: { a: comparisonA, b: replacement } });
assert.equal(diagnostics.vectorReferenceRasterizations(), rasterizationsBeforeStandaloneBlueB + 3, 'a changed A+B B sample replaces the outline raster');
assert.deepEqual([cachedB.width, cachedB.height], [1, 1], 'replacement releases the superseded A+B raster canvas');
assert.equal(canvases.at(-1).width, 320, 'replacement leaves one current A+B vector raster allocated');

const waveformPixels = new Uint8ClampedArray(320 * 4);
for (let x = 0; x < 320; x++) waveformPixels.set([128, 128, 128, 255], x * 4);
const waveformInput = { sample: waveformPixels, sw: 320, sh: 1 };
const waveformCoverage = cssWidth => {
  waveCanvas.cssWidth = cssWidth;
  waveCanvas.cssHeight = 160;
  stampCalls.length = 0;
  const imageStart = layerImages.length;
  diagnostics.drawWaveform(waveformInput);
  const image = layerImages[imageStart], backingWidth = waveCanvas.width;
  const coveredX = new Set();
  for (let y = 0; y < image.length / (backingWidth * 4); y++) {
    for (let x = 0; x < backingWidth; x++) if (image[(y * backingWidth + x) * 4 + 3] > 0) coveredX.add(x);
  }
  const minX = Math.min(...coveredX), maxX = Math.max(...coveredX);
  return {
    count: stampCalls.length,
    stampWidth: stampCalls[0]?.width,
    stampHeight: stampCalls[0]?.height,
    sampleSpacing: (282 / 320) * backingWidth / 320,
    coverage: coveredX.size / (maxX - minX + 1),
    coveredWidth: coveredX.size,
    summary: waveSummaryNode.textContent,
  };
};
const narrowWave = waveformCoverage(320);
const wideWave = waveformCoverage(640);
const extraWideWave = waveformCoverage(1400);
assert.equal(narrowWave.count, 320, '320px waveform plots all valid samples');
assert.equal(wideWave.count, narrowWave.count, '640px waveform preserves sample count');
assert.ok(wideWave.stampWidth >= wideWave.sampleSpacing, '640px waveform footprint meets adjacent sample spacing');
assert.ok(extraWideWave.stampWidth >= extraWideWave.sampleSpacing, '1400px waveform footprint meets adjacent sample spacing');
assert.ok(wideWave.coverage >= .99 && extraWideWave.coverage >= .99, 'wide flat waveform fills at least 99% of the horizontal sample span');
assert.ok(wideWave.coveredWidth > narrowWave.coveredWidth && extraWideWave.coveredWidth > wideWave.coveredWidth, 'wider waveforms cover more horizontal pixels');
assert.ok([narrowWave, wideWave, extraWideWave].every(item => item.stampHeight === 1.5), 'waveform vertical footprint remains unchanged');
assert.equal(extraWideWave.count, narrowWave.count, '1400px waveform preserves sample count');
assert.equal(wideWave.summary, narrowWave.summary, 'waveform resizing preserves sample summary statistics');
assert.equal(extraWideWave.summary, narrowWave.summary, '1400px waveform preserves sample summary statistics');
console.log(JSON.stringify({ status: 'ok', legacyWaveformFootprint, validSamples: 320, red: true, blue: true, vectorCssPointSizes: [1.5, 3, 4.5], waveform: [narrowWave, wideWave, extraWideWave], bOutlineRasterizations: diagnostics.vectorReferenceRasterizations(), bOpacity: .9, comparisonCounts: [320, 160] }));
