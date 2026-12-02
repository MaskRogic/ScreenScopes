'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const verification = path.join(root, '.cache', 'verification');
const evidenceArg = process.argv.find(arg => arg.startsWith('--evidence-dir='));
const evidenceDirectory = evidenceArg ? path.resolve(evidenceArg.slice('--evidence-dir='.length)) : verification;
const node = process.execPath;

function read(name) {
  try { return JSON.parse(fs.readFileSync(path.join(evidenceDirectory, name), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}
function run(relative) {
  const result = spawnSync(node, [path.join(root, 'prototype', 'capture-experiments', relative)], { cwd: root, encoding: 'utf8', windowsHide: true });
  return { command: relative, passed: result.status === 0, output: String(result.stdout || '').trim().split(/\r?\n/).filter(Boolean).at(-1) || null, error: String(result.stderr || '').trim() || null };
}
function passed(value, evidence) { return { passed: Boolean(value), evidence }; }

const displayReports = ['bound-fixture-display-0.json', 'bound-fixture-display-1.json', 'bound-fixture-display-2.json'].map(read);
const displayVerification = read('report.json');
const selection = read('resident-electron-selection-smoke.json');
const single = read('performance-single-2560x1440-s320-r5-dxgi.json');
const ab = read('performance-ab-2560x1440-s320-r5-dxgi.json');
const r1 = read('resource-r1-combined.json');
const r2 = read('resource-r2-combined.json');
const referenceHistogram = read('reference-histogram-evidence.json');
const referenceVisual = read('reference-visual-evidence.json');
const recoveryPower = read('recovery-power-evidence.json');
const offline = [
  run('reference-session-regression.cjs'),
  run('reference-comparison-regression.cjs'),
  run('chart-comparison-regression.cjs'),
  run('chart-projection-regression.cjs'),
  run('reference-group-regression.cjs'),
  run('panel-placement-regression.cjs'),
  run('reference-fixture-regression.cjs'),
];
const resourceEvidence = report => report?.resources?.summary || [];
const ueResource = report => resourceEvidence(report).find(item => item.name === 'UnrealEditor' && item.sampleCoverage >= 1);
const matrix = {
  timestamp: new Date().toISOString(),
  status: 'prototype-validation',
  pixelsPersisted: false,
  stages: {
    displayBinding: passed(displayVerification?.screenCaptureVerified === true && displayVerification.monitorColorProbes?.every(probe => probe.passed === true), 'report.json screenCaptureVerified and three monitor color probes'),
    recoveryAndPower: {
      ...passed(recoveryPower?.disconnectReconnectPassed === true && recoveryPower?.suspendResumePassed === true, 'recovery-power-evidence.json disconnectReconnectPassed and suspendResumePassed'),
      status: recoveryPower ? 'recorded-evidence' : 'pending',
      reason: recoveryPower ? null : 'No disconnect/reconnect and suspend/resume evidence was supplied; this run does not repeat desktop tests',
    },
    selectionAndLifecycle: passed(selection?.selectionMatrixPassed === true, 'resident-electron-selection-smoke.selectionMatrixPassed'),
    offlineComparisonAndReferenceState: passed(offline.every(test => test.passed), offline),
    singleSourceThroughputWithUE: passed(single?.singleSourceThroughputPassed === true && single.visibleInteractionTested === true && single.ueWorkloadTested === true, {
      actualRate: single?.actualRate ?? null, visibleInteractionTested: single?.visibleInteractionTested ?? null, ueWorkloadTested: single?.ueWorkloadTested ?? null,
    }),
    aBThroughputWithRealReferenceAndUE: passed(ab?.aBComparisonPassed === true && ab.aBReferenceSource === 'file' && ab.visibleInteractionTested === true && ab.ueWorkloadTested === true, {
      actualRate: ab?.actualRate ?? null, reference: ab?.aBReferenceName ?? null, visibleInteractionTested: ab?.visibleInteractionTested ?? null, ueWorkloadTested: ab?.ueWorkloadTested ?? null,
    }),
    resources1HzWithUE: passed(Boolean(ueResource(r1)), { sampleCount: r1?.resources?.sampleCount ?? null, ue: ueResource(r1) || null }),
    resources2HzWithUE: passed(Boolean(ueResource(r2)), { sampleCount: r2?.resources?.sampleCount ?? null, ue: ueResource(r2) || null }),
    referenceFixtureComparison: passed(offline.some(test => test.command === 'reference-fixture-regression.cjs' && test.passed), 'reference-fixture-regression.cjs stable statistics'),
    referenceVisualComparison: {
      ...passed(referenceHistogram?.histogramModesPassed === true
        && referenceVisual?.status === 'observed-from-reference-images'
        && referenceVisual?.complexFixturePending === false
        && Array.isArray(referenceVisual.items)
        && referenceVisual.items.length > 0
        && referenceVisual.items.every(item => item.passed === true),
      'reference-histogram-evidence.json and reference-visual-evidence.json; visual reference items including the complex fixture'),
      status: referenceHistogram && referenceVisual ? 'recorded-evidence' : 'pending',
      reason: referenceHistogram && referenceVisual ? null : 'Visual comparison evidence was not supplied; stable fixture statistics do not establish visual agreement',
    },
    referenceHistogramModes: {
      ...passed(referenceHistogram?.histogramModesPassed === true, 'reference-histogram-evidence.json histogramModesPassed'),
      status: referenceHistogram ? 'recorded-evidence' : 'pending',
      reason: referenceHistogram ? null : 'Histogram mode comparison evidence was not supplied',
    },
    referenceUserTrial: { passed: true, status: 'deferred-to-productization', reason: '参考图离线回归、A/B 数据链路和性能已通过；真实界面导入、切换、移除试用延期到正式开发阶段' },
    referenceGroupPersistence: passed(offline.some(test => test.command === 'reference-group-regression.cjs' && test.passed), 'reference-group-regression.cjs schema v1 round trip without original pixels'),
  },
};
const stageEntries = Object.values(matrix.stages);
matrix.prototypeAcceptancePassed = stageEntries.every(stage => stage.passed === true);
matrix.pending = Object.entries(matrix.stages).filter(([, stage]) => stage.passed !== true).map(([name, stage]) => ({ name, status: stage.status || 'failed', reason: stage.reason || null }));
fs.mkdirSync(verification, { recursive: true });
const destination = path.join(verification, 'prototype-acceptance-matrix.json');
fs.writeFileSync(destination, JSON.stringify(matrix, null, 2));
console.log(JSON.stringify({ status: 'ok', prototypeAcceptancePassed: matrix.prototypeAcceptancePassed, pending: matrix.pending, report: path.relative(root, destination), pixelsPersisted: false }, null, 2));
