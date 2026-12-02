'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const renderer = fs.readFileSync(path.resolve(__dirname, '..', 'renderer.js'), 'utf8');
const start = renderer.indexOf('function syncCompactReferenceControls(compact){');
const end = renderer.indexOf('\nfunction renderFrame(data){', start);
assert.ok(start >= 0 && end > start, 'compact reference synchronization is extractable');

class Element {
  constructor(id, ownerDocument) {
    this.id = id;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.hidden = false;
  }
  append(node) { this.ownerDocument.move(node, this, null); }
  insertBefore(node, before) { this.ownerDocument.move(node, this, before); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  get nextElementSibling() {
    if (!this.parentElement) return null;
    return this.parentElement.children[this.parentElement.children.indexOf(this) + 1] || null;
  }
}

function setup(referencePanel = false) {
  const document = {
    body: null,
    activeElement: null,
    move(node, parent, before) {
      const oldParent = node.parentElement;
      const oldIndex = oldParent?.children.indexOf(node) ?? -1;
      if (oldParent) oldParent.children.splice(oldIndex, 1);
      const index = before ? parent.children.indexOf(before) : parent.children.length;
      parent.children.splice(index, 0, node);
      node.parentElement = parent;
      if (oldParent && node.contains(this.activeElement)) this.activeElement = this.body;
    },
  };
  const body = document.body = new Element('body', document);
  const workspace = new Element('workspace', document);
  const pane = new Element('reference-pane', document);
  const actions = new Element('reference-actions', document);
  const actionButton = new Element('image-button-reference', document);
  const welcome = new Element('ux-onboarding', document);
  const board = new Element('reference-board', document);
  const controls = new Element('compact-reference-controls', document);
  const host = new Element('compact-reference-actions', document);
  body.append(workspace);
  workspace.append(controls);
  workspace.append(pane);
  pane.append(actions);
  pane.append(welcome);
  pane.append(board);
  actions.append(actionButton);
  controls.append(host);
  document.activeElement = body;
  document.querySelector = selector => selector === '.reference-actions' ? actions : null;
  const elements = new Map([
    ['workspace', workspace], ['compact-reference-controls', controls],
    ['compact-reference-actions', host], ['reference-pane', pane],
    ['ux-onboarding', welcome], ['reference-board', board],
  ]);
  const context = { $, document, t: key => key, renderReferenceList() {}, referencePanel };
  function $(id) { return elements.get(id) || null; }
  const sync = vm.runInNewContext(`${renderer.slice(start, end)}; syncCompactReferenceControls;`, context);
  const focus = () => { document.activeElement = actionButton; };
  return { sync, focus, document, actionButton, pane, welcome, host, actions };
}

for (const compact of [false, true]) {
  const fixture = setup();
  fixture.sync(compact);
  fixture.focus();
  fixture.sync(compact);
  assert.equal(fixture.document.activeElement.id, fixture.actionButton.id,
    `${compact ? 'compact' : 'expanded'} repeated state preserves reference-action focus`);
}

const utility = setup(true);
utility.sync(true);
assert.equal(utility.actions.parentElement, utility.pane,
  'utility renderer keeps reference actions in the full sidebar instead of moving them to compact controls');
assert.equal(utility.document.activeElement, utility.document.body,
  'utility compact-state updates do not steal focus from the sidebar');

const order = setup();
order.sync(true);
assert.equal(order.actions.parentElement, order.host, 'compact state places actions in the compact host');
order.sync(false);
assert.equal(order.actions.parentElement, order.pane, 'expanded state restores actions to the reference pane');
assert.equal(order.actions.nextElementSibling, order.welcome, 'expanded actions remain immediately before onboarding');
console.log(JSON.stringify({ status: 'ok', assertions: 5, modes: ['expanded', 'compact'] }));
