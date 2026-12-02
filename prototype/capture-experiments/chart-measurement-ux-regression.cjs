'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { analyze } = require('../analyze.js');
const projection = require('../chart-projection.js');
const statistics = require('../chart-statistics.js');

const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
const labels = [];
const elements = {};
let activePath = [];
const filledPaths = [];
const canvas = (id, width, height) => {
  const ctx = {
    canvas: null, globalAlpha: 1, globalCompositeOperation: 'source-over',
    fillRect() {}, beginPath() { activePath = []; }, moveTo(x, y) { activePath.push([x, y]); }, lineTo(x, y) { activePath.push([x, y]); }, closePath() {}, stroke() {}, fill() { filledPaths.push({ id, points: activePath.slice() }); },
    arc() {}, strokeRect() {}, putImageData() {}, drawImage() {},
    textAlign: 'left', font: '11px Segoe UI',
    fillText(text, x, y) { labels.push({ id, text: String(text), x, y, align: this.textAlign, font: this.font, width: this.measureText(text).width }); },
    measureText(text) { return { width: String(text).length * Number.parseFloat(this.font) * .55 }; },
    setTransform() {},
  };
  const node = { id, width, height, style: {}, title: '', setAttribute(name, value) { this[name] = value; }, getContext: () => ctx,
    getBoundingClientRect: () => ({ width, height }) };
  ctx.canvas = node;
  return node;
};
elements.hist = canvas('hist', 500, 140);
elements.vector = canvas('vector', 220, 220);
elements.wave = canvas('wave', 500, 150);
elements['hist-mode'] = { value: 'LUMA' };
elements['wave-mode'] = { value: 'LUMA' };
elements.statistics = { textContent: '' };
elements['vector-summary'] = { textContent: '' };
elements['wave-summary'] = { textContent: '' };
elements['metrics-performance'] = { replaceChildren(...children) { this.children = children; } };

const bins = Object.fromEntries(['R', 'G', 'B', 'LUMA', 'RGB'].map(key => [key, new Uint32Array(256)]));
for (let n = 0; n < 100000; n++) {
  const value = n % 256;
  bins.R[value]++; bins.G[(value + 32) % 256]++; bins.B[(value + 64) % 256]++;
  bins.LUMA[value]++; bins.RGB[value] += 3;
}
const rgba = new Uint8Array(4 * 3 * 4);
for (let i = 0; i < rgba.length; i += 4) rgba.set([i * 4 % 256, i * 8 % 256, i * 12 % 256, 255], i);
const data = analyze({ width: 4, height: 3, bytes: rgba, segments: [{ x: 0, y: 0, width: 4, height: 3 }], sampleWidth: 320 });
data.width = 3840; data.height = 2160; data.count = 8294400; data.invalid = 0; data.hist = bins;

const context = {
  $: id => elements[id], all: () => [], elements,
  t: key => ({
    'chart.histogramPeak': 'Peak', 'chart.histogramAutoScale': 'Auto scale', 'chart.pixels': 'pixels',
    'chart.mean': 'mean', 'chart.median': 'median', 'chart.stddev': 'standard deviation',
    'chart.waveSummary': 'Luma waveform ({sw}x{sh}): {count} valid pixels; min {min}, max {max}, mean {mean}.',
    'chart.waveSummaryChannel': '{channel} waveform ({sw}x{sh}): {count} valid samples; min {min}, max {max}, mean {mean}.',
    'measure.validPixels': 'Valid pixels', 'measure.invalidPixels': 'Invalid pixels',
    'measure.capture': 'Capture', 'measure.transport': 'Transport', 'measure.analysisDraw': 'Analysis / draw',
    'measure.cpu': 'CPU', 'measure.memory': 'Memory', 'measure.sample': 'Scope sample',
    'measure.originalSize': 'Original image', 'measure.sampleSize': 'Statistics sample',
    'measure.signalLuma': 'Luma', 'measure.signalColor': 'RGB',
    'chart.waveSummaryEmpty': 'Waiting', 'chart.vectorSummaryEmpty': 'Waiting',
  }[key] || key),
  chartSummary: (key, values) => `${key} ${Object.values(values).join(' ')}`,
  sourceText: () => 'Screen', currentSource: () => 'screen', comparisonMode: 'A', state: { source: 'screen', running: true },
  metadata: { actualRate: 2, metrics: [{ cpu: 7, memoryMB: 80 }], captureMs: 3, encodeMs: 4, roundTripMs: 9 },
  latest: data, lastFrameAt: Date.now(), metricsAt: -Infinity, performance: { now: () => 1000 },
  formatRate: () => '2.00 Hz', formatTime: () => '12:00:00', projectStatus() {},
  setText() {}, stats: statistics.histogramStats,
  window: { ReferenceCharts: projection, ReferenceChartStatistics: statistics, DisplaySurfaces: { create(canvas, logicalWidth, logicalHeight) {
    const ctx = canvas.getContext(); const layers = new Map();
    canvas.scopeLogicalWidth = logicalWidth; canvas.scopeLogicalHeight = logicalHeight;
    return { ctx, width: canvas.width, height: canvas.height, logicalWidth, logicalHeight, dpr: 1,
      cssPointSize(width, height = width) { return { width, height }; },
      cssLineWidth(width) { return width; },
      toDevice(x, y) { return { x: x * canvas.width / logicalWidth, y: y * canvas.height / logicalHeight }; },
      drawBackground(_key, draw) { draw(ctx); },
      clearLayer(name) { const layer = { image: { data: new Uint8ClampedArray(canvas.width * canvas.height * 4) } }; layers.set(name, layer); return layer; },
      commit() {}, retainLayers(names) { for (const name of layers.keys()) if (!names.includes(name)) layers.delete(name); } };
  } } },
  channelColors: { R: 'red', G: 'green', B: 'blue', LUMA: 'gray', RGB: 'gray' },
  vectorLayer: elements.vector, vectorLayerCtx: elements.vector.getContext(),
  vectorImage: { data: new Uint8ClampedArray(320 * 320 * 4) },
  waveLayers: Array.from({ length: 3 }, () => ({ canvas: elements.wave, ctx: elements.wave.getContext(), image: { data: new Uint8ClampedArray(320 * 160 * 4) } })),
  stamp() {}, commitLayer() {},
  document: { documentElement: { lang: 'en' }, createElement: () => ({ textContent: '', replaceChildren() {}, append() {} }) },
};
vm.createContext(context);
context.getChartSurface = (canvas, logicalWidth, logicalHeight) => context.window.DisplaySurfaces.create(canvas, logicalWidth, logicalHeight);
for (const name of ['grid', 'chartSurface', 'chartLabel', 'compactCount', 'setChartAxisDescription', 'stats', 'histogramRange', 'chartSummary', 'validPixelCount', 'histogram', 'vectorSummaryStats', 'addVectorSummary', 'vectorSummaryText', 'waveformSummaryStats', 'addWaveformSummary', 'waveformSummaryText', 'vector', 'waveform', 'measurement']) {
  const start = renderer.indexOf(`function ${name}(`);
  const end = renderer.indexOf('\nfunction ', start + 1);
  assert.ok(start >= 0 && end > start, `${name} must remain a renderer function`);
  vm.runInContext(renderer.slice(start, end), context);
}
context.histogram(data);
const histLabels = labels.filter(label => label.id === 'hist');
assert.ok(histLabels.some(label => label.text === '0'), 'histogram must retain zero baseline label');
assert.ok(histLabels.some(label => label.text === '128'), 'histogram must label luma midpoint');
assert.ok(histLabels.some(label => label.text === '255'), 'histogram must label luma maximum');
assert.ok(histLabels.every(label => label.y >= 10 && label.y <= 136), 'histogram labels must be inset from canvas edges');
const histogramPath = filledPaths.find(path => path.id === 'hist' && path.points.length > 200);
assert.ok(histogramPath && Math.min(...histogramPath.points.map(point => point[0])) >= 40, 'histogram bars must leave room for the y-axis');
assert.ok(/8,294,400/.test(elements.statistics.textContent), 'exact pixel count must remain available alongside compact chart labels');

context.vector(data);
const vectorLabels = labels.filter(label => label.id === 'vector');
assert.ok(vectorLabels.every(label => label.x * 220 / (elements.vector.scopeLogicalWidth || 320) >= 0 && label.x * 220 / (elements.vector.scopeLogicalWidth || 320) <= 220), 'vectorscope labels must remain inside a narrow canvas');
const vectorRects = vectorLabels.map(label => {
  const scale = 220 / (elements.vector.scopeLogicalWidth || 320), width = label.width;
  const x = label.x * scale, y = label.y * scale;
  const fontCss = Number.parseFloat(label.font) * scale;
  return { label: label.text, left: label.align === 'right' ? x - width * scale : label.align === 'center' ? x - width * scale / 2 : x, right: label.align === 'right' ? x : label.align === 'center' ? x + width * scale / 2 : x + width * scale, top: y - fontCss, bottom: y + fontCss * .2 };
});
for (let i = 0; i < vectorRects.length; i++) for (let j = i + 1; j < vectorRects.length; j++) {
  const a = vectorRects[i], b = vectorRects[j];
  assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `vectorscope labels must not collide: ${a.label}/${b.label}`);
}
assert.ok(vectorRects.every(rect => rect.left >= 0 && rect.right <= 220 && rect.top >= 0 && rect.bottom <= 220), 'vectorscope text bounds must remain within the actual CSS canvas rectangle');

context.waveform(data);
const waveLabels = labels.filter(label => label.id === 'wave');
assert.ok(['0%', '50%', '100%'].every(tick => waveLabels.some(label => label.text === tick)), 'waveform must expose normalized horizontal position ticks');
assert.ok(waveLabels.filter(label => ['0%', '50%', '100%'].includes(label.text)).every(label => label.x >= 0 && label.x <= 320), 'waveform position labels must fit the canvas');
const waveRects = waveLabels.map(label => {
  const scale = 500 / (elements.wave.scopeLogicalWidth || 320), fontCss = Number.parseFloat(label.font) * 150 / 160, width = label.width * scale;
  const x = label.x * scale;
  return { left: label.align === 'right' ? x - width : label.align === 'center' ? x - width / 2 : x, right: label.align === 'right' ? x : label.align === 'center' ? x + width / 2 : x + width, top: label.y * 150 / 160 - fontCss, bottom: label.y * 150 / 160 + fontCss * .2 };
});
assert.ok(waveRects.every(rect => rect.left >= 0 && rect.right <= 500 && rect.top >= 0 && rect.bottom <= 150), `waveform text bounds must fit the actual CSS canvas rectangle: ${JSON.stringify(waveRects)}`);

const channelResults = {};
for (const channel of ['LUMA', 'R', 'G', 'B']) {
  const summary = context.waveformSummaryStats();
  context.addWaveformSummary(summary, 10, 100, 240, 255, channel);
  context.addWaveformSummary(summary, 110, 200, 40, 255, channel);
  channelResults[channel] = { min: summary.min, max: summary.max, mean: summary.total / summary.count, text: context.waveformSummaryText(summary, 2, 1, channel) };
}
assert.deepEqual([channelResults.R.min, channelResults.R.max, channelResults.R.mean], [10, 110, 60], 'R summary must use red sample values');
assert.deepEqual([channelResults.G.min, channelResults.G.max, channelResults.G.mean], [100, 200, 150], 'G summary must use green sample values');
assert.deepEqual([channelResults.B.min, channelResults.B.max, channelResults.B.mean], [40, 240, 140], 'B summary must use blue sample values');
const expectedLuma = [[10, 100, 240], [110, 200, 40]].map(([r, g, b]) => .2126 * r + .7152 * g + .0722 * b);
assert.ok(Math.abs(channelResults.LUMA.min - Math.min(...expectedLuma)) < 1e-9 && Math.abs(channelResults.LUMA.max - Math.max(...expectedLuma)) < 1e-9, 'Luma summary must use luma values');
assert.ok(channelResults.R.text.startsWith('R waveform') && channelResults.G.text.startsWith('G waveform') && channelResults.B.text.startsWith('B waveform') && channelResults.LUMA.text.startsWith('Luma waveform'), 'summary text must name the signal represented by its values');
assert.ok(channelResults.LUMA.text.startsWith('Luma waveform'), 'RGB composite mode must label its luma summary accurately');
const sampleData = { sw: 2, sh: 1, sample: new Uint8ClampedArray([10, 100, 240, 255, 110, 200, 40, 255]) };
for (const [mode, expected] of [['R', 'R waveform (2x1): 2 valid samples; min 10.0, max 110.0, mean 60.0.'], ['G', 'G waveform (2x1): 2 valid samples; min 100.0, max 200.0, mean 150.0.'], ['B', 'B waveform (2x1): 2 valid samples; min 40.0, max 240.0, mean 140.0.'], ['LUMA', 'Luma waveform (2x1): 2 valid pixels; min 91.0, max 169.3, mean 130.1.'], ['RGB', 'Luma waveform (2x1): 2 valid pixels; min 91.0, max 169.3, mean 130.1.']]) {
  elements['wave-mode'].value = mode;
  context.waveform(sampleData);
  assert.equal(elements['wave-summary'].textContent, expected, `${mode} waveform summary must report the signal actually displayed`);
}

elements.metrics = { replaceChildren(...children) { this.children = children; } };
context.$ = id => elements[id];
context.measurement(data, 5);
const renderedRows = (elements.metrics.children || []).map(node => node.textContent).join(' ');
assert.match(renderedRows, /Luma|RGB|Original image|Statistics sample/, 'measurements must include signal statistics and size semantics');
assert.ok((elements['metrics-performance'].children || []).some(node => node.textContent === 'CPU'), 'performance details must render into the dedicated expandable diagnostics list');
console.log(JSON.stringify({ status: 'ok', chartAxes: true, accessibleCounts: true, measurementSignal: true, performanceDetails: true, waveformChannelStatistics: true }));
