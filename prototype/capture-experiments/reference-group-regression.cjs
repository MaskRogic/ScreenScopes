'use strict';

const assert = require('node:assert/strict');
const { analyze } = require('../analyze.js');
const { createStore } = require('../reference-session.cjs');

const bytes = new Uint8Array([0, 0, 255, 255, 255, 0, 0, 255]);
const analysis = analyze({ width: 2, height: 1, sampleWidth: 2, segments: [{ x: 0, y: 0, width: 2, height: 1 }], bytes });
const store = createStore();
store.add({ id: 'r1', name: 'fixture.png', analysis, analysisCount: 1 });
const saved = store.exportGroup();
assert.equal(saved.schemaVersion, 1);
assert.equal(saved.originalPixelsPersisted, false);
assert.equal(Object.prototype.hasOwnProperty.call(saved.references[0], 'bytes'), false);
assert.ok(Array.isArray(saved.references[0].analysis.sample));
const loaded = createStore();
loaded.importGroup(JSON.parse(JSON.stringify(saved)));
assert.deepEqual(loaded.list(), store.list());
assert.deepEqual(Array.from(loaded.selected().analysis.sample), Array.from(store.selected().analysis.sample));
assert.throws(() => loaded.importGroup({ schemaVersion: 99, references: [] }), /版本无效/);
console.log(JSON.stringify({ status: 'ok', schemaVersion: saved.schemaVersion, references: loaded.list(), originalPixelsPersisted: saved.originalPixelsPersisted }));
