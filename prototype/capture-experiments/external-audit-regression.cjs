'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inspectPortableLayout } = require('../portable-check.cjs');

const root = path.resolve(__dirname, '..', '..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');
const packageJson = JSON.parse(read('package.json'));
const renderer = read('prototype/renderer.js');
const index = read('prototype/index.html');
const overlay = read('prototype/overlay.html');
const style = read('prototype/style.css');
const main = read('prototype/main.cjs');
const launcher = read('Start-ScreenScopes.cmd');

assert.match(packageJson.version, /^\d+\.\d+\.\d+-experimental\.\d{8}$/, 'experimental builds need a traceable version');
assert.match(launcher, /if\s+"%~1"==""[\s\S]*-WindowStyle\s+Hidden/i, 'double-click launch must hide the console');
assert.match(renderer, /tabLabels=\[\['tab-reference','sidebar\.reference','reference'\],\['tab-measure','sidebar\.measure','measure'\]\]/);
assert.match(renderer, /query\.get\('utility'\)==='reference'/, 'reference panel must use the combined renderer as a utility window');
assert.match(renderer, /sidebar-restore[^\n]*toggle-reference-panel|\$\('sidebar-restore'\)[^\n]*toggle-reference-panel/, 'main entry must toggle the external reference panel');
assert.match(renderer, /close-reference-panel/, 'reference utility close control must close the external panel');
assert.match(main, /loadFile\(path\.join\(__dirname,'index\.html'\),\{query:\{utility:'reference'\}\}\)/, 'main process must create the reference utility window');
assert.match(main, /referencePanelOpen/, 'panel open state must be included in renderer state');
assert.match(overlay, /id="hint"[^>]*data-i18n="overlay\.hint"/);
const histogramStart = renderer.indexOf('function histogram(data){');
const nextFunction = renderer.indexOf('\nfunction ', histogramStart + 1);
assert.ok(histogramStart >= 0 && nextFunction > histogramStart, 'histogram renderer scope must be present');
const histogram = renderer.slice(histogramStart, nextFunction);
const directPixelLabel = /statistics[^\n]*t\('chart\.pixels'\)/.test(histogram);
const localizedPixelSummary = /const\s+pixelSummary\s*=.*?t\('chart\.pixels'\)/s.test(histogram)
  && /const\s+summary\s*=.*\bpixelSummary\b/s.test(histogram)
  && /\$\('statistics'\)\.textContent\s*=\s*summary/.test(histogram);
assert.ok(directPixelLabel || localizedPixelSummary, 'histogram statistics must use a localized pixel label');
assert.match(renderer, /message\.dxgiInitFailed/);
assert.match(renderer, /retry:'retry'/, 'Retry must issue a retry command');
assert.match(main, /if\(action==='retry'\)/, 'main process must implement retry');
assert.match(style, /body\[data-focus="true"\] \.workspace\s*\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
const required = require('../portable-check.cjs').REQUIRED_APP_FILES;
for (const relativePath of [
  'prototype/overlay.html', 'prototype/overlay.js', 'prototype/i18n.js',
  'prototype/chart-projection.js', 'prototype/chart-statistics.js',
  'prototype/reference-comparison.js', 'prototype/reference-session.js',
  'prototype/reference-recovery.cjs',
  'prototype/selection-overlay-state.cjs', 'prototype/window-interaction.cjs',
  'prototype/shortcut-config.cjs', 'prototype/layout-state.cjs', 'prototype/product-state.cjs',
  'prototype/worker-lifecycle.cjs', 'prototype/capture-experiments/resident-worker-contract.cjs',
  'prototype/capture-experiments/capture-geometry.cjs', 'prototype/capture-experiments/panel-placement.cjs',
  'prototype/capture-experiments/reference-panel-placement.cjs',
]) assert.ok(required.includes(relativePath), `portable manifest must include ${relativePath}`);

const manifestPath = path.join(root, '.cache', 'portable', 'PORTABLE-MANIFEST.json');
if (fs.existsSync(manifestPath)) {
  const report = inspectPortableLayout(path.dirname(manifestPath));
  assert.equal(report.portableReady, true, report.diagnostics.join('; '));
}

console.log(JSON.stringify({ status: 'ok', test: 'external-audit-regression' }));
