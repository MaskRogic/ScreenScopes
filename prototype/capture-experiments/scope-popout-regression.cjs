'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const renderer = fs.readFileSync(path.resolve(__dirname, '..', 'renderer.js'), 'utf8');
const mini = fs.readFileSync(path.resolve(__dirname, '..', 'scope-mini.js'), 'utf8');
const main = fs.readFileSync(path.resolve(__dirname, '..', 'main.cjs'), 'utf8');
const css = fs.readFileSync(path.resolve(__dirname, '..', 'style.css'), 'utf8');

assert.match(renderer, /data-scope-popout/);
assert.match(renderer, /head\.append\(button\)/);
assert.match(renderer, /scope-window-controls/);
assert.match(renderer, /scope-top/);
assert.match(renderer, /scope-minimize/);
assert.match(renderer, /scopeWindow/);
assert.match(mini, /command\('scope-restore', \{ id, focus: true \}\)/);
assert.match(mini, /command\('scope-restore', \{ id \}\)/);
assert.doesNotMatch(renderer, /insertBefore\(button/);
assert.match(renderer, /syncReferenceGroup/);
assert.match(renderer, /viewMode==='histogram'\)\{histogram\(data\);return;\}/);
assert.match(renderer, /viewMode==='vectorscope'\)\{vector\(data\);return;\}/);
assert.match(renderer, /viewMode==='waveform'\)\{waveform\(data\);return;\}/);
assert.match(renderer, /function scopeTileVisible\(id\)/);
assert.match(renderer, /if\(scopeTileVisible\('histogram'\)\)histogram\(data\);/);
assert.match(renderer, /if\(scopeTileVisible\('vectorscope'\)\)vector\(data\);/);
assert.match(renderer, /if\(scopeTileVisible\('waveform'\)\)waveform\(data\);/);
assert.match(renderer, /viewMode!=='combined'\)return/);
assert.doesNotMatch(renderer, /dockDrag|setPointerCapture|releasePointerCapture/);
assert.doesNotMatch(renderer, /scope-dock.{0,160}pointer(?:down|move|up)|pointer(?:down|move|up).{0,160}scope-dock/s);
assert.match(main, /sync-reference-group/);
assert.match(main, /sendFrameToViewWindows\(/);
assert.match(main, /function sendFrameToViewWindows/);
assert.match(main, /sendReferenceGroup\(window\)/);
assert.match(css, /scope-popout/);
assert.match(css, /-webkit-app-region:\s*drag/);
assert.match(css, /-webkit-app-region:\s*no-drag/);

console.log(JSON.stringify({ status: 'ok', popoutButton: true, dragRemoved: true, referenceBroadcast: true, detachedRecoveryPrompt: false }));
