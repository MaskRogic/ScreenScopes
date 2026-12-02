'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { copyNativeImageCrop } = require('../electron-capture.cjs');

const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.cjs'), 'utf8');
assert.match(main, /copyNativeImageCrop\(/);
assert.doesNotMatch(main, /thumbnail\.toBitmap\(\)/, 'Electron capture must crop before readback');

const crops = [];
const thumbnail = {
  crop(rect) {
    crops.push(rect);
    return { toBitmap: () => Buffer.from([10, 20, 30, 40, 50, 60, 70, 80]) };
  },
};
const target = new Uint8Array(4 * 3 * 4);
copyNativeImageCrop({ thumbnail, sourceX: 12, sourceY: 7, width: 2, height: 1, target, targetX: 1, targetY: 1, targetWidth: 4 });
assert.deepEqual(crops, [{ x: 12, y: 7, width: 2, height: 1 }]);
assert.deepEqual(Array.from(target.slice((1 * 4 + 1) * 4, (1 * 4 + 3) * 4)), [10, 20, 30, 40, 50, 60, 70, 80]);
assert.equal(target.slice(0, (1 * 4 + 1) * 4).every(value => value === 0), true, 'crop must preserve gap padding');

const fullWidthTarget = new Uint8Array(2 * 3 * 4);
copyNativeImageCrop({ thumbnail, sourceX: 0, sourceY: 2, width: 2, height: 1, target: fullWidthTarget, targetX: 0, targetY: 2, targetWidth: 2 });
assert.deepEqual(Array.from(fullWidthTarget.slice(2 * 2 * 4)), [10, 20, 30, 40, 50, 60, 70, 80]);
console.log(JSON.stringify({ status: 'ok', cropPath: true, preservesBgra: true, preservesGaps: true }));
