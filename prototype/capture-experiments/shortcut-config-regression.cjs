'use strict';

const assert = require('node:assert/strict');
const { createShortcutConfig, validateShortcutConfig } = require('../shortcut-config.cjs');

const defaults = createShortcutConfig();
assert.deepEqual(defaults, { schemaVersion: 1, bindings: { pause: null, select: null, bars: null, 'toggle-top': null } });
const configured = createShortcutConfig({ bindings: { pause: 'Ctrl+Alt+P', select: 'Ctrl+Alt+S' } });
assert.equal(configured.bindings.pause, 'Ctrl+Alt+P');
assert.equal(configured.bindings.bars, null);
assert.equal(validateShortcutConfig(configured), true);
assert.equal(createShortcutConfig({ bindings: { pause: 'Meta+Shift+P' } }).bindings.pause, 'Meta+Shift+P');
assert.throws(() => validateShortcutConfig({ schemaVersion: 1, bindings: { pause: 'bad key' } }), /快捷键格式无效/);
assert.throws(() => validateShortcutConfig({ schemaVersion: 1, bindings: { pause: 'P', select: null, bars: null, 'toggle-top': null } }), /Ctrl\/Alt\/Shift\/Meta/);
assert.throws(() => validateShortcutConfig({ schemaVersion: 1, bindings: { pause: 'Command+P', select: null, bars: null, 'toggle-top': null } }), /Ctrl\/Alt\/Shift\/Meta/);
assert.throws(() => validateShortcutConfig({ schemaVersion: 1, bindings: { pause: 'Ctrl+Ctrl+P', select: null, bars: null, 'toggle-top': null } }), /Ctrl\/Alt\/Shift\/Meta/);
assert.throws(() => validateShortcutConfig({ schemaVersion: 1, bindings: { pause: 'Ctrl+P', select: 'Ctrl+P', bars: null, 'toggle-top': null } }), /快捷键重复/);
console.log(JSON.stringify({ status: 'ok', schemaVersion: configured.schemaVersion, configured: configured.bindings }));
