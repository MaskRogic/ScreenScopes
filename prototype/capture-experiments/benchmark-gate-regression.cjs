'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'main.cjs'), 'utf8');
assert.match(source, /const aBComparisonMinimumRate=benchmarkRequestedRate;/);
assert.match(source, /const aBComparisonPassed=aBComparisonScope&&actualRate>=aBComparisonMinimumRate;/);
assert.match(source, /const throughputPassed=singleSourceThroughputPassed&&\(!benchmarkComparison\|\|aBComparisonPassed\);/);
assert.match(source, /aBComparisonMinimumRate,aBComparisonPassed,throughputPassed/);
assert.match(source, /const acceptancePassed=false;/);
assert.match(source, /visibleInteractionTested:false,ueWorkloadDeclared,ueWorkloadTested:false/);
assert.match(source, /passed:throughputPassed/);
assert.doesNotMatch(source, /passed:singleSourceThroughputPassed/);

console.log(JSON.stringify({ status: 'ok', aBUsesRequestedRate: true, passedIncludesAB: true }));
