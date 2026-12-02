'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');

const main = fs.readFileSync(require('node:path').resolve(__dirname, '..', 'main.cjs'), 'utf8');
const renderer = fs.readFileSync(require('node:path').resolve(__dirname, '..', 'renderer.js'), 'utf8');
const style = fs.readFileSync(require('node:path').resolve(__dirname, '..', 'style.css'), 'utf8');

assert.match(main, /frame:false,show:/, 'main window must be frameless');
assert.doesNotMatch(main, /window\.on\('blur'.*showInactive/, 'scope blur must not change visibility');
assert.match(main, /window-minimize/);
assert.match(main, /window-close/);
assert.doesNotMatch(renderer, /setPointerCapture/);
assert.doesNotMatch(renderer, /dockDragOffset/);
assert.match(style, /header \{[^}]*-webkit-app-region: drag/);
assert.match(style, /header button, header select, header input, header \.status \{[^}]*-webkit-app-region: no-drag/);
assert.match(style, /\.window-actions button \{[^}]*box-sizing: border-box/);
assert.match(style, /body\[data-view="histogram"\] \.scope-tile \.section-head,[^}]*-webkit-app-region: drag/);
assert.match(style, /body\[data-view="histogram"\] \.scope-tile \.section-head select,[^}]*-webkit-app-region: no-drag/);
assert.match(style, /scope-tile::before[^}]*pointer-events: none/);
assert.match(style, /scope-tile::after[^}]*border-right:[^}]*border-bottom:[^}]*pointer-events: none/);

console.log(JSON.stringify({ status: 'ok', framelessMain: true, blurVisibilityMutation: false, scopeDraggingRemoved: true }));
