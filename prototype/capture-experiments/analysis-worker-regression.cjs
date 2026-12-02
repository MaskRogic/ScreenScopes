'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.cjs'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'renderer.js'), 'utf8');
assert.match(main, /new NodeWorker\(path\.join\(__dirname,'analysis-node-worker\.cjs'\)\)/);
assert.match(main, /const analysis=await analyzeFrame\(/);
assert.doesNotMatch(main, /const analysis=analyze\(\{\.\.\.frame/);
assert.match(main, /toTransferableBytes\(frame\.bytes\)/, 'analysis requests must normalize pooled buffers before transfer');
assert.match(main, /const analysisTimeoutMs=10000/);
assert.match(main, /restartAnalysisWorker\(error\)/);
assert.doesNotMatch(renderer, /new Worker\(['"]analysis-worker\.js['"]\)/, 'renderer must not start the unused frame analysis worker');
assert.doesNotMatch(renderer, /worker\.postMessage\(frame/, 'renderer must receive pre-analyzed frames directly');

async function mainCheck(){
const worker = new Worker(path.join(root, 'analysis-node-worker.cjs'));
const result = await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('analysis worker timed out')), 3000);
  worker.once('error', error => { clearTimeout(timeout); reject(error); });
  worker.once('message', message => { clearTimeout(timeout); resolve(message); });
  const bytes = new Uint8Array([
    0, 0, 255, 255, 0, 255, 0, 255,
    255, 0, 0, 255, 0, 0, 0, 255,
  ]);
  worker.postMessage({ id: 1, frame: { width: 2, height: 2, sampleWidth: 2, segments: [{ x: 0, y: 0, width: 2, height: 2 }], bytes: bytes.buffer } }, [bytes.buffer]);
});
await worker.terminate();
assert.equal(result.id, 1);
assert.equal(result.count, 4);
assert.equal(result.invalid, 0);
assert.equal(result.sample.length, 16);
assert.equal(result.rgba, undefined);

const pooledWorker = new Worker(path.join(root, 'analysis-node-worker.cjs'));
const pooled = Buffer.concat([Buffer.from([0, 0, 255, 255]), Buffer.from([0, 255, 0, 255])]);
const { toTransferableBytes } = require('../analysis-transfer.cjs');
const transferable = toTransferableBytes(pooled);
assert.notEqual(transferable.buffer, pooled.buffer, 'pooled Buffer must not be transferred directly');
const pooledResult = await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('pooled-buffer analysis worker timed out')), 3000);
  pooledWorker.once('error', error => { clearTimeout(timeout); reject(error); });
  pooledWorker.once('message', message => { clearTimeout(timeout); resolve(message); });
  pooledWorker.postMessage({ id: 2, frame: { width: 2, height: 1, sampleWidth: 2, segments: [{ x: 0, y: 0, width: 2, height: 1 }], bytes: transferable.buffer } }, [transferable.buffer]);
});
await pooledWorker.terminate();
assert.equal(pooledResult.id, 2);
assert.equal(pooledResult.count, 2);
assert.equal(pooledResult.invalid, 0);
console.log(JSON.stringify({ status: 'ok', workerAnalysis: true, mainThreadAnalyzeRemoved: true, rawPixelsPersisted: false }));
}
mainCheck().catch(error => { console.error(error); process.exitCode = 1; });
