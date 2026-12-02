'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = path.join(__dirname, 'prototype-acceptance-matrix.cjs');
const source = fs.readFileSync(process.argv[2] || script, 'utf8');
const upstream = {
  'report.json': { screenCaptureVerified: true, monitorColorProbes: [{ passed: true }] },
  'resident-electron-selection-smoke.json': { selectionMatrixPassed: true },
  'performance-single-2560x1440-s320-r5-dxgi.json': { singleSourceThroughputPassed: true, visibleInteractionTested: true, ueWorkloadTested: true },
  'performance-ab-2560x1440-s320-r5-dxgi.json': { aBComparisonPassed: true, aBReferenceSource: 'file', visibleInteractionTested: true, ueWorkloadTested: true },
  'resource-r1-combined.json': { resources: { summary: [{ name: 'UnrealEditor', sampleCoverage: 1 }] } },
  'resource-r2-combined.json': { resources: { summary: [{ name: 'UnrealEditor', sampleCoverage: 1 }] } },
};
const comparison = {
  'reference-histogram-evidence.json': { histogramModesPassed: true },
  'reference-visual-evidence.json': { status: 'observed-from-reference-images', complexFixturePending: false, items: [{ passed: true }] },
};
const recovery = { 'recovery-power-evidence.json': { disconnectReconnectPassed: true, suspendResumePassed: true } };
function run(evidence, customDirectory = false) {
  let report;
  const evidenceDirectory = customDirectory ? path.join(__dirname, 'external-evidence') : path.resolve(__dirname, '..', '..', '.cache', 'verification');
  const files = { ...upstream, ...evidence };
  vm.runInNewContext(source, {
    __dirname,
    process: { argv: customDirectory ? ['node', script, `--evidence-dir=${evidenceDirectory}`] : ['node', script], execPath: process.execPath },
    console: { log() {} },
    require(name) {
      if (name === 'node:path') return path;
      if (name === 'node:child_process') return { spawnSync: () => ({ status: 0, stdout: '{"status":"ok"}\n' }) };
      if (name === 'node:fs') return {
        readFileSync(file) {
          assert.equal(path.dirname(file), evidenceDirectory, 'all evidence reads must use the selected directory');
          const value = files[path.basename(file)];
          if (!value) throw new Error('No evidence');
          return JSON.stringify(value);
        },
        mkdirSync() {},
        writeFileSync(_file, contents) { report = JSON.parse(contents); },
      };
      throw new Error(`Unexpected require: ${name}`);
    },
  }, { filename: script });
  return report;
}

const missing = run({});
assert.equal(missing.stages.referenceFixtureComparison.passed, true, 'offline statistics fixture is green in this scenario');
assert.equal(missing.prototypeAcceptancePassed, false, 'missing visual/recovery evidence must block acceptance despite green offline statistics');
for (const name of ['referenceVisualComparison', 'referenceHistogramModes', 'recoveryAndPower']) {
  assert.equal(missing.stages[name].passed, false);
  assert.equal(missing.stages[name].status, 'pending');
}
assert.equal(run(comparison).prototypeAcceptancePassed, false, 'visual comparison cannot replace recovery evidence');
assert.equal(run(recovery).prototypeAcceptancePassed, false, 'recovery cannot replace visual evidence');
assert.equal(run({ ...comparison, ...recovery }).prototypeAcceptancePassed, true);
assert.equal(run({ ...comparison, ...recovery }, true).prototypeAcceptancePassed, true, 'external evidence directory is supported');
assert.equal(run({ ...comparison, ...recovery, 'reference-visual-evidence.json': { ...comparison['reference-visual-evidence.json'], items: [] } }).prototypeAcceptancePassed, false);
assert.equal(run({ ...comparison, ...recovery, 'reference-visual-evidence.json': { ...comparison['reference-visual-evidence.json'], complexFixturePending: true } }).prototypeAcceptancePassed, false);
assert.equal(run({ ...comparison, ...recovery, 'reference-histogram-evidence.json': { histogramModesPassed: false } }).prototypeAcceptancePassed, false);
console.log(JSON.stringify({ status: 'ok', test: 'prototype-acceptance-matrix', missingEvidenceBlocksAcceptance: true, externalEvidenceDirectory: true, gui: false }));
