'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
const blendStart = source.indexOf('function blendPixel(');
const stampEnd = source.indexOf('\nfunction blank(', blendStart);
assert.ok(blendStart >= 0 && stampEnd > blendStart, 'renderer stamp functions remain available');
const context = vm.createContext({ Math, Uint8ClampedArray, performance });
vm.runInContext(source.slice(blendStart, stampEnd), context);

// This is the pre-optimization pixel math, retained independently as the oracle.
function referenceBlend(buffer, index, r, g, b, alpha, screen = false) {
  if (screen) {
    buffer[index] = 255 - (255 - buffer[index]) * (1 - alpha * r / 255);
    buffer[index + 1] = 255 - (255 - buffer[index + 1]) * (1 - alpha * g / 255);
    buffer[index + 2] = 255 - (255 - buffer[index + 2]) * (1 - alpha * b / 255);
    buffer[index + 3] = 255;
    return;
  }
  const dstA = buffer[index + 3] / 255, srcA = alpha, outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buffer[index] = (r * srcA + buffer[index] * dstA * (1 - srcA)) / outA;
  buffer[index + 1] = (g * srcA + buffer[index + 1] * dstA * (1 - srcA)) / outA;
  buffer[index + 2] = (b * srcA + buffer[index + 2] * dstA * (1 - srcA)) / outA;
  buffer[index + 3] = outA * 255;
}

function referenceStamp(buffer, width, height, x, y, w, h, r, g, b, alpha, screen = false) {
  const left = Math.floor(x), top = Math.floor(y), right = Math.ceil(x + w), bottom = Math.ceil(y + h);
  for (let py = Math.max(0, top); py < Math.min(height, bottom); py++) {
    for (let px = Math.max(0, left); px < Math.min(width, right); px++) {
      const cover = Math.max(0, Math.min(x + w, px + 1) - Math.max(x, px)) * Math.max(0, Math.min(y + h, py + 1) - Math.max(y, py));
      if (cover) referenceBlend(buffer, (py * width + px) * 4, r, g, b, alpha * cover, screen);
    }
  }
}

let randomState = 0x6d2b79f5;
function random() {
  randomState = (Math.imul(randomState ^ (randomState >>> 15), randomState | 1) + 0x6d2b79f5) | 0;
  randomState ^= randomState + Math.imul(randomState ^ (randomState >>> 7), randomState | 61);
  return ((randomState ^ (randomState >>> 14)) >>> 0) / 4294967296;
}

let cases = 0;
for (const dpr of [1, 1.25, 2]) {
  const width = Math.round(37 * dpr), height = Math.round(29 * dpr);
  for (const screen of [false, true]) {
    for (let trial = 0; trial < 80; trial++) {
      const baseline = new Uint8ClampedArray(width * height * 4), optimized = new Uint8ClampedArray(baseline.length);
      for (let i = 0; i < baseline.length; i++) baseline[i] = optimized[i] = Math.floor(random() * 256);
      for (let stamp = 0; stamp < 45; stamp++) {
        const x = (random() * 45 - 5) * dpr, y = (random() * 37 - 4) * dpr;
        const w = (.05 + random() * 4) * dpr, h = (.05 + random() * 4) * dpr;
        const r = Math.floor(random() * 256), g = Math.floor(random() * 256), b = Math.floor(random() * 256), alpha = random();
        referenceStamp(baseline, width, height, x, y, w, h, r, g, b, alpha, screen);
        context.stamp(optimized, width, height, x, y, w, h, r, g, b, alpha, screen);
      }
      assert.deepEqual(optimized, baseline, `byte equality at DPR ${dpr}, screen=${screen}, trial=${trial}`);
      cases++;
    }
  }
}

vm.runInContext(`${referenceBlend.toString()}\n${referenceStamp.toString().replace('function referenceStamp', 'function referenceStamp')}`, context);
const timing = vm.runInContext(`(() => {
  const width = 640, height = 500, iterations = 8000;
  const workload = Array.from({ length: iterations }, (_, i) => [
    (i * 37 % 660) - 10 + .375, (i * 53 % 520) - 10 + .625,
    .75 + (i % 4) * .25, .75 + (i % 3) * .375,
    i & 255, i * 7 & 255, i * 13 & 255, .12 + (i % 7) * .1, Boolean(i & 1),
  ]);
  function measure(draw) {
    const buffer = new Uint8ClampedArray(width * height * 4), times = [];
    for (let round = 0; round < 4; round++) {
      buffer.fill(0);
      const started = performance.now();
      for (const [x, y, w, h, r, g, b, alpha, screen] of workload) draw(buffer, width, height, x, y, w, h, r, g, b, alpha, screen);
      times.push(performance.now() - started);
    }
    return times.sort((a, b) => a - b)[1];
  }
  measure(stamp);
  return { referenceMs: measure(referenceStamp), optimizedMs: measure(stamp), iterations };
})()`, context);
console.log(JSON.stringify({ status: 'ok', cases, stamps: cases * 45, dpr: [1, 1.25, 2], compositing: ['source-over', 'screen'], kernel: { iterations: timing.iterations, referenceMedianMs: +timing.referenceMs.toFixed(2), optimizedMedianMs: +timing.optimizedMs.toFixed(2), improvementPercent: +((timing.referenceMs - timing.optimizedMs) / timing.referenceMs * 100).toFixed(1) } }));
