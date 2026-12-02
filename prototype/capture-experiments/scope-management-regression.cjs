'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('prototype/index.html');
const renderer = read('prototype/renderer.js');
const i18n = read('prototype/i18n.js');
const mini = read('prototype/scope-mini.js');
const css = read('prototype/style.css');

assert.equal((html.match(/id="footer-source"/g) || []).length, 1, 'combined status has one source footer');
assert.equal((html.match(/id="footer-backend"/g) || []).length, 1, 'combined status has one backend footer');
assert.doesNotMatch(html, /class="sidebar-footer"/, 'sidebar does not repeat footer status');
assert.match(css, /\.menu-panel[^}]*min-width:\s*(?:min\([^}]*360px|360px)/, 'management menu keeps a usable desktop width');
assert.match(css, /\.menu-panel[^}]*max-height:[^}]*overflow:\s*auto/, 'management menu scrolls in compact windows');
assert.match(css, /\.scope-management-row[^}]*white-space:\s*nowrap/, 'management actions do not wrap into unreadable labels');
assert.match(renderer, /setAttribute\('aria-label',`\$\{t\('action\.minimizeScope'\)\} · \$\{t\(chartLabelKeys\[id\]\)\}`\)/,
  'the minimize-as-icon control names the chart it affects');
assert.match(renderer, /minimizeButton\.title=`\$\{t\('action\.minimizeScope'\)\} · \$\{t\(chartLabelKeys\[id\]\)\}`/,
  'the visible minimize-as-icon control has an explicit action title');
assert.match(renderer, /next\.autoPausedReason\?`\$\{t\('status\.standbyRestoreHint'\)\}/,
  'automatic standby remains visibly distinct from manual pause');
assert.match(renderer, /next\.autoPausedReason==='no-visible-chart-consumers'\)return t\('status\.autoStandby'\)/,
  'automatic standby has its own lifecycle label');
assert.match(renderer, /function warningText\(next=state,frame=metadata\)\{if\(next\.productError\|\|next\.productLifecycle==='error'\)/,
  'error status is evaluated before automatic standby warnings');
assert.match(html, /id="scope-management"[\s\S]*?data-scope-management="histogram"[\s\S]*?data-scope-management="vectorscope"[\s\S]*?data-scope-management="waveform"/,
  'chart management lists all three scopes in one place');
assert.match(renderer, /referenceButton\.title=`\$\{t\('action\.viewReference'\)\} · \$\{t\('reference\.b'\)\}`/,
  'the single top-level B entry names the post-import viewing action');
assert.match(renderer, /dataset\.scopeControlAction='select'[\s\S]*?dataset\.scopeControlAction='pause'/,
  'detached scopes expose global pause and selection actions');
assert.match(mini, /const isError = Boolean\(next\.productError \|\| next\.productLifecycle === 'error'\);[\s\S]*?const isStandby = !isError/,
  'mini status distinguishes standby from an error indicator');
assert.match(mini, /isManualPause = !isError && !isStandby[\s\S]*?status\.manualPausedMini/,
  'mini status exposes a readable manual-pause state');
assert.match(mini, /restore\.setAttribute\('aria-label', accessibleName\)/,
  'mini restore action names the current status reason');

console.log(JSON.stringify({ status: 'ok', chartManagement: true, sourceActions: true, statusIntent: true, footer: true }));
