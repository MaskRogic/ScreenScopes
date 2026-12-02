'use strict';

const assert = require('node:assert/strict');
const { choosePanelBounds } = require('./panel-placement.cjs');

const displays = [
  { id: 'DISPLAY2', primary: true, physicalCenter: { x: 1280, y: 720 }, workArea: { x: 0, y: 0, width: 2560, height: 1400 } },
  { id: 'DISPLAY1', primary: false, physicalCenter: { x: -1280, y: 720 }, workArea: { x: -1280, y: 0, width: 1280, height: 720 } },
];
const captureRect = { x: 0, y: 0, width: 2560, height: 1440 };
const bounds = choosePanelBounds(displays, captureRect, { width: 1070, height: 860 });
assert.equal(bounds.displayId, 'DISPLAY1');
assert.equal(bounds.x, -1175);
assert.ok(bounds.width <= 1070);
assert.ok(bounds.height <= 860);
const primaryBounds = choosePanelBounds(displays, null, { width: 1070, height: 860 });
assert.equal(primaryBounds.displayId, 'DISPLAY2');
console.log(JSON.stringify({ status: 'ok', selectedForCapture: bounds.displayId, selectedWithoutCapture: primaryBounds.displayId }));
