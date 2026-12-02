'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const prototypeRoot = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(prototypeRoot, 'main.cjs'), 'utf8');
const desktop = fs.readFileSync(path.join(prototypeRoot, 'Desktop.cs'), 'utf8');
const worker = fs.readFileSync(path.join(prototypeRoot, 'capture-worker.ps1'), 'utf8');
const defaultLauncher = fs.readFileSync(path.join(projectRoot, 'Start-ScreenScopes.cmd'), 'utf8');
const prototypeLauncher = fs.readFileSync(path.join(prototypeRoot, 'Start-ScreenScopes.cmd'), 'utf8');

assert.match(main, /\|\|'--backend=dxgi'/, 'DXGI must be the in-process default');
assert.match(main, /backendArgs\.at\(-1\)\|\|'--backend=dxgi'/,
  'an explicit backend appended to the default launcher must override DXGI');
assert.match(main, /if\(!\['electron','gdi','dxgi'\]\.includes\(backendArg\)\)/);
assert.match(main, /if\(captureBackend!=='electron'\)throw new Error\(`捕获后端未实现/,
  'the Electron capture branch must be explicit, with no silent fallback');
assert.match(defaultLauncher, /portable-launch\.ps1" --backend=dxgi %\*/);
assert.match(prototypeLauncher, /portable-launch\.ps1" --backend=dxgi %\*/);
assert.equal(fs.existsSync(path.join(projectRoot, 'Start-ScreenScopes-GDI.cmd')), false,
  'the removed root GDI launcher must remain absent');
assert.equal(fs.existsSync(path.join(projectRoot, 'Start-ScreenScopes-DXGI.cmd')), false,
  'the removed root DXGI launcher must remain absent');

assert.match(desktop, /WDA_EXCLUDEFROMCAPTURE=0x00000011/);
assert.match(desktop, /GetWindowDisplayAffinity\(IntPtr window,out uint affinity\)/);
assert.doesNotMatch(desktop, /SetWindowDisplayAffinity\(/, 'the helper process must not set another process window affinity');
assert.match(desktop, /public static object VerifyDisplayAffinity\(long handle,bool excludeFromCapture\)/);
assert.match(main, /window\.setContentProtection\(desired\)/, 'Electron main process must set content protection on its HWND');
assert.match(main, /requested:desired,applied:false,affinityVerified:false,verifiedBehindContent:false/);
assert.match(main, /report\.captureProtection=JSON\.parse\(JSON\.stringify\(captureProtection\)\)/);
assert.match(main, /const scopeCaptureExclusionEnabled=process\.argv\.includes\('--scope-capture-exclusion'\)/,
  'capture exclusion must remain off unless the experiment flag is passed');
assert.match(main, /report\.scopeCaptureExclusion=\{enabled:scopeCaptureExclusionEnabled,requested:/,
  'diagnostics must report enabled and requested separately');
assert.match(main, /Scope 捕获排除能力未验证/);
assert.match(main, /Scope 捕获排除能力未验证[\s\S]*窗口内容仍可能进入采样/);
assert.match(desktop, /verified=excluded==excludeFromCapture/);
assert.match(worker, /request\.op -eq 'display-affinity'/);
assert.match(worker, /excludeFromCapture -isnot \[bool\]/);
assert.match(worker, /VerifyDisplayAffinity\(\[long\]\$request\.handle/);
assert.match(worker, /displayAffinity=\$displayAffinity/);

for (const functionName of ['createScopeMini', 'restoreScopeWindow', 'restoreDetachedScopes']) {
  const start = main.indexOf(`function ${functionName}(`);
  assert.ok(start >= 0, `${functionName} must remain a named lifecycle helper`);
  const end = main.indexOf('\nfunction ', start + 10);
  const body = main.slice(start, end < 0 ? undefined : end);
  assert.match(body, /enforceWindowDisplayAffinity|protectAndShowWindow/, `${functionName} must apply WDA`);
}
const miniStart = main.indexOf('function createScopeMini(');
const miniEnd = main.indexOf('\nfunction ', miniStart + 10);
const miniBody = main.slice(miniStart, miniEnd);
assert.match(miniBody, /if\(scopeCaptureExclusionEnabled\)void enforceWindowDisplayAffinity\(`\$\{id\}-mini`/,
  'the Scope mini itself applies capture protection only with the explicit experiment flag');
assert.doesNotMatch(miniBody, /id==='panel'|enforceWindowDisplayAffinity\('panel'/,
  'the Scope lifecycle change must not expand protection onto the main panel');
const detachStart = main.indexOf("if(action==='detach-scope')");
const detachEnd = main.indexOf("if(action==='attach-scope')", detachStart);
assert.ok(detachStart >= 0 && detachEnd > detachStart);
assert.match(main.slice(detachStart, detachEnd), /protectAndShowWindow|enforceWindowDisplayAffinity/);

const captureStart = main.indexOf('async function captureScreen(');
const captureEnd = main.indexOf('\nfunction ', captureStart + 10);
const captureBody = main.slice(captureStart, captureEnd < 0 ? undefined : captureEnd);
assert.doesNotMatch(captureBody, /\.hide\(|\.show(?:Inactive)?\(/, 'capture frames must not hide/show product windows');

console.log(JSON.stringify({
  status: 'ok',
  test: 'capture-backend-affinity-regression',
  defaultBackend: 'dxgi',
  gdiFallbackLauncher: false,
  electronDiagnosticOnly: true,
  displayAffinityCommand: true,
  lifecycleCoverage: ['scope', 'mini', 'restore', 'rebuild'],
  realDesktopWdaVerified: false,
  unverified: ['SetWindowDisplayAffinity behavior on this Windows desktop', 'DXGI/GDI pixel exclusion after WDA'],
}));
