'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.cjs'), 'utf8');
const desktop = fs.readFileSync(path.join(root, 'Desktop.cs'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'capture-worker.ps1'), 'utf8');

assert.match(desktop, /SetWindowPos\(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags\)/);
assert.doesNotMatch(desktop, /SWP_SHOWWINDOW/, 'z-order changes must not show hidden or minimized windows');
assert.match(desktop, /GetWindowLongPtr/);
assert.match(desktop, /WS_EX_TOPMOST/);
assert.match(desktop, /SetWindowZOrder|SetTopmost/);
assert.match(worker, /request\.op -eq 'zorder'/);
assert.match(main, /callNative\('zorder'/);
assert.match(main, /setAlwaysOnTop\(desired/);
assert.match(main, /showInactive\(\)/);

const detachedRestoreStart = main.indexOf('function restoreDetachedScopes(');
assert.ok(detachedRestoreStart >= 0, 'detached scope restore helper must exist');
const detachedRestoreEnd = main.indexOf("if(action==='sync-reference-group')", detachedRestoreStart);
assert.ok(detachedRestoreEnd > detachedRestoreStart, 'restore helper must be in main window lifecycle');
assert.match(main.slice(detachedRestoreStart, detachedRestoreEnd), /detached===true/);
assert.match(main.slice(detachedRestoreStart, detachedRestoreEnd), /createChartWindow/);
assert.match(main.slice(detachedRestoreStart, detachedRestoreEnd), /showInactive/);
assert.match(main, /restoreDetachedScopes\(\)/);
assert.match(main, /action==='scope-minimize'/);
assert.match(main, /action==='scope-restore'/);
assert.match(main, /scopeWindow:/);
assert.match(main, /value\.topmost\?\?value\.value/);
assert.match(main, /focusable:false,skipTaskbar:true/);
assert.match(main, /showInactive\(\)/);

console.log(JSON.stringify({
  status: 'ok',
  nativeZOrderFeedback: true,
  noActivate: /SWP_NOACTIVATE/.test(desktop),
  detachedScopeRestore: true,
}));
