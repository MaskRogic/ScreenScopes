'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { analyze } = require('../analyze.js');
const projection = require('../chart-projection.js');
const statistics = require('../chart-statistics.js');

const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
function fixture() {
  const bytes = new Uint8Array(8 * 4 * 4);
  for (let i = 0; i < bytes.length; i += 4) bytes.set([i % 256, (i * 3) % 256, (255 - i) & 255, 255], i);
  return analyze({ width: 8, height: 4, bytes, segments: [{ x: 0, y: 0, width: 8, height: 4 }], sampleWidth: 320 });
}

function runFunction(name, elements, extra = {}) {
  const start = renderer.indexOf(`function ${name}(`);
  const next = renderer.indexOf('\nfunction ', start + 1);
  assert.ok(start >= 0 && next > start, `${name} renderer must be present`);
  const labels = [];
  const arcs = [];
  const ctx = {
    fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {},
    arc(...args) { arcs.push(args[2]); }, strokeRect() {}, putImageData() {}, drawImage() {},
    fillText(text) { labels.push(String(text)); }, measureText(text) { return { width: String(text).length * 6 }; }, setTransform() {},
  };
  const canvas = { width: name === 'vector' ? 320 : name === 'waveform' ? 320 : 512, height: name === 'vector' ? 320 : name === 'waveform' ? 160 : 150, style: {}, title: '', setAttribute(key, value) { this[key] = value; }, getContext: () => ctx };
  ctx.canvas = canvas;
  const sandbox = {
    document: { documentElement: { lang: 'en' } },
    $: id => elements[id] || (id === 'vector' ? canvas : id === 'wave' ? canvas : id === 'hist' ? canvas : undefined),
    t: key => ({ 'chart.histogramPeak': '最高桶', 'chart.histogramAutoScale': '自动缩放' }[key] || key),
    comparisonMode: 'A',
    sourceText: () => 'Screen A',
    channelColors: { R: 'red', G: 'green', B: 'blue', LUMA: 'gray', RGB: 'gray' },
    window: { ReferenceCharts: projection, ReferenceChartStatistics: statistics, DisplaySurfaces: { create: () => surface } },
    vectorLayer: canvas, vectorLayerCtx: ctx, vectorImage: { data: new Uint8ClampedArray(320 * 320 * 4) },
    waveLayers: Array.from({ length: 3 }, () => ({ canvas, ctx, image: { data: new Uint8ClampedArray(320 * 160 * 4) } })),
    stamp() {}, commitLayer() {}, stats: statistics.histogramStats, data: fixture(),
  };
  const layers = new Map();
  const surface = {
    ctx, width: canvas.width, height: canvas.height,
    dpr: 1, cssPointSize(width, height = width) { return { width, height }; }, cssLineWidth(width) { return width; },
    drawBackground(_key, draw) { draw(ctx); },
    clearLayer(name) { const image = { data: new Uint8ClampedArray(this.width * this.height * 4) }; const layer = { image }; layers.set(name, layer); return layer; },
    commit(name) { const layer = layers.get(name); if (layer) this.lastPixels = layer.image.data; },
    retainLayers(names) { for (const name of layers.keys()) if (!names.includes(name)) layers.delete(name); },
  };
  sandbox.chartSurface = () => surface;
  sandbox.surface = surface;
  sandbox.getChartSurface = () => surface;
  vm.runInNewContext(renderer.slice(renderer.indexOf('function chartSummary('), next) + `\n${name}(data);`, sandbox);
  return { labels, arcs, canvas, statistics: elements.statistics?.textContent || '' };
}

const data = fixture();
const histogram = runFunction('histogram', { 'hist-mode': { value: 'LUMA' }, statistics: {} });
assert.ok(histogram.labels.some(label => label.includes('最高桶')), 'histogram must identify the highest bucket');
assert.ok(histogram.statistics.includes('自动缩放'), 'histogram must expose auto-scale status');
assert.ok(histogram.labels.includes('0') && histogram.labels.includes('128') && histogram.labels.includes('255'), 'histogram must include brightness axis ticks');
assert.ok(histogram.canvas['aria-label'].includes('chart.pixels:'), 'exact histogram count tick values must remain accessible');

const vector = runFunction('vector', {});
assert.deepEqual(vector.arcs, [37.5, 75, 112.5, 150], 'vectorscope ring geometry must remain unchanged');
assert.deepEqual(vector.labels.filter(label => label.endsWith('%')), ['25%', '50%', '75%', '100%']);

const waveform = runFunction('waveform', { 'wave-mode': { value: 'LUMA' } });
assert.deepEqual(waveform.labels.slice(0, 5), ['255', '192', '128', '64', '0']);
assert.deepEqual([waveform.canvas.width, waveform.canvas.height], [320, 160], 'waveform logical canvas size must remain fixed');
for (const [mode, label] of [['LUMA', 'chart.waveLuma'], ['R', 'chart.waveChannelValues'], ['G', 'chart.waveChannelValues'], ['B', 'chart.waveChannelValues'], ['RGB', 'chart.waveRgbValues']]) {
  const selected = runFunction('waveform', { 'wave-mode': { value: mode } });
  assert.ok(selected.canvas['aria-label'].includes(`128 ${label}`), `${mode} waveform axis and accessible description must name its signal`);
  if (mode === 'R' || mode === 'G' || mode === 'B') assert.ok(selected.canvas['aria-label'].includes(`(${mode})`), `${mode} waveform description names the selected channel`);
}

assert.deepEqual([data.sw, data.sh], [320, 160], 'fixture sampling dimensions must remain unchanged');
console.log(JSON.stringify({ status: 'ok', charts: ['histogram', 'vectorscope', 'waveform'], logicalCanvasSizesPreserved: true, pixelsPersisted: false }));
