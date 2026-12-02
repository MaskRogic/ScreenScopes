'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { analyze } = require('../analyze.js');
const projection = require('../chart-projection.js');
const statistics = require('../chart-statistics.js');

// Execute the shipped renderer function and record the Canvas path it draws.
// Checking statistics alone cannot catch a flattened histogram.
function renderHistogram(data, mode = 'LUMA', { width = 512, height = 150, source = 'A', rendererSource, chartProjection = projection } = {}) {
  const renderer = rendererSource || fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
  const start = renderer.indexOf('function grid(');
  const histogramStart = renderer.indexOf('function histogram(', start);
  const end = renderer.indexOf('\nfunction ', histogramStart + 1);
  assert.ok(start >= 0 && end > start, 'real histogram renderer must be exercised');
  const fills = [], labels = [];
  let points = [];
  const ctx = {
    fillRect() {}, beginPath() { points = []; }, moveTo(x, y) { points.push([x, y]); },
    lineTo(x, y) { points.push([x, y]); }, closePath() {}, stroke() {},
    fill() { fills.push(points.slice()); }, fillText(text) { labels.push(String(text)); }, measureText(text) { return { width: String(text).length * 6 }; }, setTransform() {},
  };
  const canvas = { width, height, style: {}, title: '', setAttribute(name, value) { this[name] = value; }, getContext: () => ctx };
  ctx.canvas = canvas;
  const elements = {
    hist: canvas,
    'hist-mode': { value: mode }, statistics: {},
  };
  const sandbox = {
    $: id => elements[id], data, comparisonMode: source, t: key => ({ 'chart.pixels': 'pixels', 'chart.channelSamples': 'channel samples', 'chart.mergedChannels': 'merged channel statistics', 'chart.channelValues': 'channel values', 'chart.rgbValues': 'RGB channel values', 'chart.luma': 'luma', 'chart.histogramPeak': 'Peak bucket', 'chart.histogramAutoScale': 'Auto height', 'chart.mean': 'mean', 'chart.median': 'median', 'chart.stddev': 'standard deviation', 'chart.compareOriginal': 'original counts retained' }[key] || key),
    sourceText: () => 'Screen A',
    channelColors: { R: 'red', G: 'green', B: 'blue', LUMA: 'gray', RGB: 'gray' },
    window: { ReferenceCharts: chartProjection, ReferenceChartStatistics: statistics },
  };
  vm.runInNewContext(renderer.slice(start, end) + '\nhistogram(data);', sandbox);
  return { fills, labels, statistics: elements.statistics.textContent, canvas };
}

function fixture() {
  const width = 256, height = 40, bytes = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 4;
    bytes.set([x, x, x, 255], offset);
  }
  return analyze({ width, height, bytes, segments: [{ x: 0, y: 0, width, height }], sampleWidth: 320, includeRgba: false });
}

function verifyHistogram(data, mode = 'LUMA', options) {
  const rendered = renderHistogram(data, mode, options);
  const channels = mode === 'Colors' ? ['R', 'G', 'B'] : [mode];
  // Keep the acceptance geometry aligned with renderer.js histogram():
  // the plot uses a 19px top inset and an 18px bottom inset for axis labels.
  const canvasHeight = options?.height || 150, plotTop = 19, plotBottomInset = 18;
  const plotHeight = canvasHeight - plotTop - plotBottomInset;
  const peak = Math.max(...channels.flatMap(channel => Array.from(data.hist[channel])));
  const minY = Math.min(...rendered.fills.flatMap(points => points.slice(1, 257).map(point => point[1])));
  const peakFraction = (canvasHeight - plotBottomInset - minY) / plotHeight;
  const expectedPeakFraction = peak > 0 ? 1 / 1.1 : 0;
  console.log(JSON.stringify({ mode, pixels: data.count, peak, peakFraction, expectedPeakFraction }));
  assert.ok(Math.abs(peakFraction - expectedPeakFraction) < 1e-9, 'nonempty histogram peak must occupy 90.9% of plot height');
  for (let c = 0; c < channels.length; c++) for (let bin = 0; bin < 256; bin++) {
    const y = rendered.fills[c][bin + 1][1];
    const expected = canvasHeight - plotBottomInset - data.hist[channels[c]][bin] / (Math.max(1, peak) * 1.1) * plotHeight;
    assert.ok(Number.isFinite(y) && Math.abs(y - expected) < 1e-9, `wrong displayed height at ${channels[c]} bin ${bin}`);
  }
  return rendered;
}

if (require.main === module) {
  const data = fixture();
  for (const source of ['A', 'B']) for (const mode of ['LUMA', 'R', 'G', 'B', 'RGB', 'Colors']) verifyHistogram(data, mode, { source });
  verifyHistogram(data, 'LUMA', { width: 640, height: 240 });
  assert.match(renderHistogram(data, 'LUMA').statistics, /10,240/, 'single-channel mode must retain its exact pixel count');
  assert.match(renderHistogram(data, 'RGB').statistics, /10,240 pixels · 30,720 channel samples/, 'RGB mode must distinguish pixels from merged channel samples');
  assert.match(renderHistogram(data, 'R').statistics, /10,240 pixels/, 'single-channel mode must report pixels, not histogram-derived units');
  const enlarged = { ...data, count: data.count * 4, hist: Object.fromEntries(Object.entries(data.hist).map(([key, bins]) => [key, Array.from(bins, value => value * 4)])) };
  assert.deepEqual(renderHistogram(data).fills, renderHistogram(enlarged).fills, 'resolution alone must not change displayed height');
  const unequal = { count: 80, hist: Object.fromEntries(['R', 'G', 'B', 'LUMA', 'RGB'].map(key => [key, Array(256).fill(0)])) };
  unequal.hist.R[0] = 80;
  unequal.hist.G[0] = 40;unequal.hist.G[1] = 40;
  for (let bin = 0; bin < 4; bin++) unequal.hist.B[bin] = 20;
  verifyHistogram(unequal, 'Colors');
  const redBytes = new Uint8Array(64 * 4);
  for (let i = 0; i < 64; i++) redBytes.set([0, 0, 255, 255], i * 4);
  const pureRed = analyze({ width: 64, height: 1, bytes: redBytes, segments: [{ x: 0, y: 0, width: 64, height: 1 }], sampleWidth: 32, includeRgba: false });
  const colors = renderHistogram(pureRed, 'Colors');
  assert.ok(colors.labels.includes('Peak bucket R 255 · 64'), 'Colors peak label must identify plotted channel, bucket and count');
  assert.doesNotMatch(colors.labels.find(label => label.startsWith('Peak bucket')) || '', /54/, 'Colors must not label the invisible luma peak');
  assert.match(colors.statistics, /64 pixels · channel values · Peak bucket R 255 · 64/);
  assert.match(colors.canvas.title, /R: Peak bucket 255 · 64/);
  assert.match(colors.canvas.title, /G: Peak bucket 0 · 64/);
  assert.match(colors.canvas.title, /B: Peak bucket 0 · 64/);
  assert.match(renderHistogram(pureRed, 'RGB').canvas.title, /channel samples/);
  assert.match(renderHistogram(pureRed, 'LUMA').canvas.title, /luma: 0, 128, 255/);
  assert.match(renderHistogram(pureRed, 'R').canvas.title, /channel values: 0, 128, 255/);
  assert.match(renderHistogram(pureRed, 'RGB').statistics, /RGB channel values/);
  const tied = { count: 4, hist: Object.fromEntries(['R', 'G', 'B', 'LUMA', 'RGB'].map(key => [key, Array(256).fill(0)])) };
  tied.hist.R[17] = 4; tied.hist.G[9] = 4; tied.hist.B[3] = 4;
  assert.match(renderHistogram(tied, 'Colors').statistics, /Peak bucket R 17 · 4/, 'equal channel peaks must use stable R/G/B precedence');
  const comparison = { ...pureRed, comparison: { a: pureRed, b: { ...pureRed, count: 11 } } };
  assert.match(renderHistogram(comparison, 'RGB').statistics, /A 64 pixels · B 11 pixels · 192 channel samples · RGB channel values/);
  verifyHistogram({ count: 0, hist: { LUMA: Array(256).fill(0) } });
  console.log(JSON.stringify({ status: 'ok', histogramPathsVerified: true, rawPixelsPersisted: false }));
}

module.exports = { renderHistogram, verifyHistogram };
