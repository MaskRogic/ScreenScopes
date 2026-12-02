'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const renderer = read('prototype/renderer.js');
const main = read('prototype/main.cjs');
const mini = read('prototype/scope-mini.js');
const html = read('prototype/index.html');
const css = read('prototype/style.css');
const miniHtml = read('prototype/scope-mini.html');
const i18n = read('prototype/i18n.js');

const predicateSource = renderer.match(/function isCompactControlsState\(detachedScopes\)\{[^}]+\}/)?.[0];
assert.ok(predicateSource, 'renderer must expose a pure compact-state predicate');
const isCompactControlsState = vm.runInNewContext(`${predicateSource}; isCompactControlsState`, { viewMode: 'combined' });
const scopeIds = ['histogram', 'vectorscope', 'waveform'];
for (let mask = 0; mask < 1 << scopeIds.length; mask++) {
  const detached = scopeIds.filter((_id, index) => mask & (1 << index));
  assert.equal(isCompactControlsState(detached), detached.length === 3, `compact state for ${detached.join(',') || 'none'}`);
}
assert.equal(isCompactControlsState(['histogram', 'vectorscope', 'waveform', 'unknown']), true);
const combinedPredicate = vm.runInNewContext(`${predicateSource}; isCompactControlsState`, { viewMode: 'combined' });
const detachedPredicate = vm.runInNewContext(`${predicateSource}; isCompactControlsState`, { viewMode: 'histogram' });
assert.equal(combinedPredicate(scopeIds), true);
assert.equal(detachedPredicate(scopeIds), false, 'detached scope windows must never enter panel compact mode');

assert.match(renderer, /viewMode==='combined'&&Array\.isArray\(detachedScopes\)/);
assert.match(renderer, /window\.scopes\.command\(detached\?'attach-scope':'detach-scope'/);
assert.doesNotMatch(renderer, /data-scope-close|scope-close|action\.closeScope/);
assert.doesNotMatch(mini, /scope-close/);
assert.match(mini, /command\('scope-mini-menu',\s*\{ id, locale: i18n\.locale \}\)/);
assert.match(miniHtml, /id="restore"/);
assert.doesNotMatch(main, /action==='scope-close'/);
const notifySource = main.slice(main.indexOf('function notify(){'), main.indexOf('function change(){'));
for (const mode of ['combined', 'split']) {
  for (const count of [2, 3]) {
    for (const referencePanelOpen of [false, true]) {
      let compact;
      const broadcasts=[];
      const context = {
        synchronizeSamplingVisibility() {}, syncPanelCompactControls(value) { compact = value; },
        layoutState: { mode, windows: Object.fromEntries(scopeIds.slice(0, count).map(id => [id, { detached: true }])) },
        state: {}, captureProtection: {}, diagnosticRun: false, hasVisibleChartConsumer: () => true,
        generation: 0, productState: {}, referencePanelOpen,
        sendToViewWindows(channel,payload) { broadcasts.push({channel,payload}); }, viewWindows: {}, scopeMinis: {},
      };
      vm.runInNewContext(`${notifySource};notify()`, context);
      assert.equal(compact, count === 3, `${mode}: main compact state depends on detached scopes, not reference panel visibility`);
      assert.equal(broadcasts[0]?.channel,'state');
      assert.equal(broadcasts[0]?.payload.referencePanelOpen,referencePanelOpen,`${mode}/${count}: reference panel intent is broadcast`);
    }
  }
}
assert.match(main, /panel\.setMinimumSize\(640,160\)/);
assert.match(main, /panel\.setBounds\(\{\.\.\.panelExpandedBounds,\.\.\.DEFAULT_WINDOW_SIZES\.compactPanel\}\)/);
assert.match(main, /expandedBounds\|\|layoutState\.windows\.panel\?\.bounds/);
assert.match(main, /if\(id!==\'panel\'\)window\.on\(\'close\',event=>\{[\s\S]+?event\.preventDefault\(\);[\s\S]+?entry\.detached=false/);
assert.match(main, /if\(action==='show-panel'\)\{[\s\S]{0,140}restorePanelFocus\(\)/);
assert.match(main, /if\(senderWindow===panel\)\{app\.quit\(\)/);
assert.match(main, /if\(preserveDetached\)\{\s*if\(mode!==layoutState\.mode\)throw new Error\([^;]+\);[\s\S]{0,130}layoutState=deserializeLayout\(layoutState\)/, 'preserving detached state requires the caller to pass the saved mode');
const attachAllStart = main.indexOf("else if(operation==='attach-all'){");
const attachAllSource = main.slice(attachAllStart, main.indexOf("else if(operation==='tile')", attachAllStart));
assert.ok(attachAllSource.includes('setLayoutMode(LAYOUT_MODES.COMBINED)'), 'attach-all delegates mini cleanup to the shared layout transition');
assert.doesNotMatch(attachAllSource, /scopeMinis\[[^\]]+\]\.close\(\)/, 'attach-all has no second mini-close pass');

assert.equal((html.match(/id="reference-pane"/g) || []).length, 1);
assert.equal((html.match(/class="reference-actions"/g) || []).length, 1);
for (const id of ['source-screen', 'source-reference', 'pause', 'image-button', 'save-reference-group', 'load-reference-group', 'comparison-mode', 'layout-attach-all']) {
  assert.match(html, new RegExp(`id="${id}"`), `compact panel retains ${id}`);
}
assert.match(css, /body\[data-compact-controls="true"\] #scope-dock[^}]*display:none/);
assert.match(css, /body\[data-compact-controls="true"\] #reference-board[^}]*display:none/);
assert.match(css, /body\[data-compact-controls="true"\] \.reference-actions\{[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
assert.match(renderer, /function selectReference\(id\)/);
assert.match(renderer, /function removeReference\(id\)/);
assert.doesNotMatch(i18n, /action\.closeScope/);

console.log(JSON.stringify({ status: 'ok', detachedCombinations: 8, compactThreshold: 3, attachAvailable: true, closeCommandRemoved: true, referenceSurfaceCount: 1, showPanelPathPreserved: true }));
