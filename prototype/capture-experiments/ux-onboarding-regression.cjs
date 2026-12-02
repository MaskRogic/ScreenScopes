'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { init } = require('../onboarding.js');

const html = fs.readFileSync(path.resolve(__dirname, '..', 'index.html'), 'utf8');
assert.match(html, /<script src="onboarding\.js"><\/script>/, 'the onboarding behavior is loaded by the main page');
assert.match(html, /id="source-reference" class="source-button" type="button" disabled/, 'B starts disabled before reference data exists');

class Node {
  constructor(tag, id = '') {
    this.tagName = tag;
    this.id = id;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.parentElement = null;
  }
  set className(value) { this._className = value; }
  get className() { return this._className || ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  appendChild(node) { this.append(node); return node; }
  insertBefore(node, before) { node.parentElement = this; this.children.splice(this.children.indexOf(before), 0, node); }
  click() { this.clicks = (this.clicks || 0) + 1; this.listeners.click?.(); }
  querySelector(selector) { return this.children.find(node => node.className === selector.slice(1)) || null; }
}

function fixture(view = 'combined', locale = 'en-US', dismissed = false) {
  const parent = new Node('main');
  const workspace = new Node('main', 'workspace');
  parent.append(workspace);
  const sourceReference = new Node('button', 'source-reference');
  sourceReference.disabled = true;
  const comparisonStatus = new Node('p', 'comparison-status');
  const select = new Node('button', 'select');
  const vector = new Node('canvas', 'vector');
  const vectorParent = new Node('section');
  vectorParent.append(vector);
  const sampleRow = new Node('div');
  sampleRow.querySelector = selector => selector === '.fixed-sample-note' ? sampleRow.children.find(node => node.className === 'fixed-sample-note') || null : null;
  const bodyChildren = [];
  const document = {
    body: { dataset: { view }, appendChild: node => bodyChildren.push(node) },
    createElement: tag => new Node(tag),
    getElementById: id => ({ 'workspace': workspace, 'source-reference': sourceReference, 'comparison-status': comparisonStatus, 'select': select }[id] || null),
    querySelector: selector => ({ '#vector': vector, '.menu-row:has(#sample)': sampleRow, '.vector-legend': vectorParent.children.find(node => node.className === 'vector-legend') || null }[selector] || null)
  };
  const values = new Map(dismissed ? [['screen-scopes.onboarding-dismissed.v1', '1']] : []);
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
  const observers = [];
  const stateListeners = [];
  class Observer { constructor(callback) { this.callback = callback; observers.push(this); } observe() {} }
  const scopes = { onState: callback => stateListeners.push(callback) };
  init(document, storage, locale, Observer, scopes);
  return { document, parent, workspace, sourceReference, comparisonStatus, select, vectorParent, sampleRow, values, observers, bodyChildren, stateListeners };
}

const first = fixture();
const welcome = first.parent.children.find(node => node.id === 'ux-onboarding');
const bDescription = first.bodyChildren.find(node => node.id === 'ux-reference-guidance-text');
assert.ok(welcome && !welcome.hidden, 'first launch shows the dismissible onboarding prompt');
assert.match(welcome.children[0].textContent, /not screen capture/);
assert.doesNotMatch(welcome.children[0].textContent, /current preview/i, 'the intro remains true after switching away from bars');
assert.match(first.comparisonStatus.textContent, /unavailable until you import/, "B's disabled reason is visible in the existing reference status area");
const welcomeCopy = welcome.children[0].textContent;
first.stateListeners[0]({ source: 'screen', rect: null });
assert.equal(welcome.hidden, false, 'canceling selection with no rectangle keeps the prompt visible');
welcome.children[1].click();
assert.equal(first.select.clicks, 1, 'next step opens area selection');
assert.equal(welcome.children[0].textContent, welcomeCopy, 'the persistent explanation does not depend on the active source');
first.stateListeners[0]({ source: 'screen', rect: { x: 0, y: 0, width: 100, height: 80 } });
assert.equal(welcome.hidden, true, 'a successful selection hides the onboarding prompt');
first.stateListeners[0]({ source: 'screen', rect: null });
assert.equal(welcome.hidden, true, 'canceling a later re-selection does not restore a completed prompt');
welcome.children[2].click();
assert.equal(welcome.hidden, true);
assert.equal(first.values.get('screen-scopes.onboarding-dismissed.v1'), '1');
assert.match(bDescription.textContent, /unavailable until you import/);
assert.equal(first.sourceReference.attributes['aria-describedby'], 'ux-reference-guidance-text');
assert.equal(first.sourceReference.title.includes('unavailable until you import'), true, 'disabled B explains why it is unavailable');
first.sourceReference.disabled = false;
first.observers[0].callback();
assert.match(first.comparisonStatus.textContent, /A reference is imported/, 'the visible B explanation updates after import');
assert.equal(first.sourceReference.textContent, 'View B', 'successful import makes the existing B action explicit');
assert.equal(first.sourceReference.clicks, undefined, 'import does not switch the active source');
assert.doesNotMatch(bDescription.textContent, /current source/i, 'the B guidance does not describe a transient source state');
first.sourceReference.click();
assert.equal(first.sourceReference.clicks, 1, 'B changes only after the user chooses View B');

const nextLaunch = fixture('combined', 'en-US', true);
assert.equal(nextLaunch.parent.children.find(node => node.id === 'ux-onboarding').hidden, true, 'dismissal persists across launches');
const zh = fixture('combined', 'zh-CN');
assert.match(zh.parent.children.find(node => node.id === 'ux-onboarding').children[0].textContent, /非屏幕采集/);
assert.match(zh.bodyChildren.find(node => node.id === 'ux-reference-guidance-text').textContent, /尚不可用/);
assert.match(zh.vectorParent.children.find(node => node.className === 'vector-legend').textContent, /肤色参考线/);
assert.match(zh.sampleRow.children.find(node => node.className === 'fixed-sample-note').textContent, /固定/);

const scope = fixture('vectorscope', 'en-US');
assert.equal(scope.bodyChildren.some(node => node.id === 'ux-reference-guidance-text'), false, 'standalone scopes do not render reference management guidance');
assert.ok(scope.vectorParent.children.some(node => node.className === 'vector-legend'));
assert.ok(scope.sampleRow.children.some(node => node.className === 'fixed-sample-note'));
const dismissedBeforeSelection = fixture('combined', 'en-US');
const dismissedPrompt = dismissedBeforeSelection.parent.children.find(node => node.id === 'ux-onboarding');
dismissedPrompt.children[2].click();
dismissedBeforeSelection.stateListeners[0]({ source: 'bars', rect: null });
assert.equal(dismissedPrompt.hidden, true, 'an explicit dismissal stays hidden across later state updates');
const css = fs.readFileSync(path.resolve(__dirname, '..', 'style.css'), 'utf8');
assert.match(css, /\.ux-onboarding\[hidden\]/, 'dismissal hides the onboarding row without changing the workspace layout');
console.log(JSON.stringify({ status: 'ok', assertions: 30, locales: ['zh-CN', 'en-US'] }));
