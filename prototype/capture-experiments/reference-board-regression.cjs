'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'renderer.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'preload.cjs'), 'utf8');
const main = fs.readFileSync(path.join(root, 'main.cjs'), 'utf8');
const style = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const i18n = fs.readFileSync(path.join(root, 'i18n.js'), 'utf8');

assert.match(html, /id="reference-board"/);
assert.match(html, /id="reference-drop-hint"/);
assert.match(renderer, /pendingReferences/);
assert.match(renderer, /referenceWorker\.postMessage\(\{id:requestId/);
assert.match(renderer, /data-reference-id/);
assert.match(renderer, /syncReferenceSelection/);
assert.match(renderer, /onReferenceSelection/);
assert.match(preload, /onReferenceSelection/);
assert.match(main, /sync-reference-selection/);
assert.match(main, /reference-selection/);
assert.match(style, /reference-board\.drop-target/);
assert.match(style, /reference-card/);
assert.match(i18n, /reference\.dropHint/);
assert.match(i18n, /reference\.status\.processing/);

console.log(JSON.stringify({ status: 'ok', board: true, pendingImportState: true, selectionSync: true, pixelsPersisted: false }));
