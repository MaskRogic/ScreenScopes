'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createI18n } = require('../i18n.js');

const root = path.resolve(__dirname, '..');
const renderer = fs.readFileSync(path.join(root, 'renderer.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');

class Element {
  constructor(id, attributes = {}) {
    this.id = id;
    this.attributes = new Map(Object.entries(attributes));
    this.dataset = {};
    this.hidden = false;
    this.tabIndex = 0;
    this.listeners = new Map();
    this.classList = { toggle() {} };
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  focus() { document.activeElement = this; }
  click() { this.dispatch('click'); }
  dispatch(type, event = {}) { this.listeners.get(type)?.({ target: this, ...event }); }
}

const tabs = [new Element('tab-reference', { 'aria-selected': 'true' }), new Element('tab-measure', { 'aria-selected': 'false' })];
tabs[0].dataset.tabName = 'reference';
tabs[1].dataset.tabName = 'measure';
const panes = [new Element('reference-pane', { role: 'tabpanel', 'aria-labelledby': 'tab-reference' }), new Element('measure-pane', { role: 'tabpanel', 'aria-labelledby': 'tab-measure' })];
panes.forEach(pane => { pane.dataset.pane = pane.id.replace(/-pane$/, ''); });
const elements = new Map([...tabs, ...panes].map(element => [element.id, element]));
const document = {
  activeElement: null,
  getElementById: id => elements.get(id) || null,
  querySelectorAll: selector => selector === '[data-pane]' ? [] : [],
};
const localStorage = {
  values: new Map([['screen-scopes.sidebar-page.v1', 'measure']]),
  getItem(key) { return this.values.get(key) ?? null; },
  setItem(key, value) { this.values.set(key, value); },
};
const context = vm.createContext({
  $, all, document, localStorage, t: key => key,
  Node: { TEXT_NODE: 3 },
});
function $(id) { return document.getElementById(id); }
function all(selector) { return selector === '[data-pane]' ? [] : []; }

const initStart = renderer.indexOf('const tabLabels=');
const initEnd = renderer.indexOf('const comparisonSource=', initStart);
const handlersStart = renderer.indexOf('const tabReference=', initEnd);
const handlersEnd = renderer.indexOf('function setFocusMode', handlersStart);
assert.ok(initStart >= 0 && initEnd > initStart && handlersStart > initEnd && handlersEnd > handlersStart);
vm.runInContext(renderer.slice(initStart, initEnd) + renderer.slice(handlersStart, handlersEnd), context);
assert.equal(localStorage.getItem('screen-scopes.sidebar-page.v1'), 'measure',
  'initial tab setup must not overwrite a saved tab');
const restoreStart = renderer.indexOf("try{const storedPage=localStorage.getItem('screen-scopes.sidebar-page.v1');");
const restoreEnd = renderer.indexOf('let savedFocusMode=', restoreStart);
assert.ok(restoreStart >= 0 && restoreEnd > restoreStart);
vm.runInContext(renderer.slice(restoreStart, restoreEnd), context);
assert.equal(tabs[1].getAttribute('aria-selected'), 'true', 'saved Measure page should be restored');
assert.equal(panes[0].hidden, true);
assert.equal(panes[1].hidden, false);
tabs[0].click();

const tablist = html.match(/<div class="sidebar-tabs"[^>]*>/)?.[0] || '';
assert.match(tablist, /role="tablist"/, 'sidebar tabs need tablist semantics');
assert.match(tablist, /aria-label=/, 'tablist needs an accessible name');
assert.match(html, /id="reference-pane"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-reference"/);
assert.match(html, /id="measure-pane"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-measure"/);
assert.equal(tabs[0].getAttribute('role'), 'tab');
assert.equal(tabs[0].getAttribute('aria-controls'), 'reference-pane');
assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
assert.equal(tabs[0].tabIndex, 0);
assert.equal(tabs[1].tabIndex, -1);
assert.equal(panes[0].getAttribute('role'), 'tabpanel');
assert.equal(panes[0].getAttribute('aria-labelledby'), 'tab-reference');
assert.equal(panes[1].hidden, true);

tabs[0].dispatch('keydown', { key: 'ArrowRight', preventDefault() { this.prevented = true; } });
assert.equal(document.activeElement, tabs[1]);
assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
assert.equal(tabs[1].tabIndex, 0);
assert.equal(tabs[0].tabIndex, -1);
assert.equal(panes[0].hidden, true);
assert.equal(panes[1].hidden, false);
tabs[1].dispatch('keydown', { key: 'ArrowDown', preventDefault() {} });
assert.equal(document.activeElement, tabs[0]);
tabs[0].dispatch('keydown', { key: 'ArrowLeft', preventDefault() {} });
assert.equal(document.activeElement, tabs[1]);

tabs[1].dispatch('keydown', { key: 'Home', preventDefault() {} });
assert.equal(document.activeElement, tabs[0]);
tabs[0].dispatch('keydown', { key: 'End', preventDefault() {} });
assert.equal(document.activeElement, tabs[1]);
tabs[1].dispatch('keydown', { key: 'ArrowRight', preventDefault() {} });
assert.equal(document.activeElement, tabs[0], 'arrow navigation should wrap');

assert.match(css, /\.sidebar-tabs button:focus-visible[^\{]*\{/,
  'keyboard focus needs a visible indicator');
assert.match(html, /id="vector"[^>]*aria-describedby="vector-summary"/);
assert.match(html, /id="wave"[^>]*aria-describedby="wave-summary"/);
const summaryStart = renderer.indexOf('function chartSummary(');
const summaryEnd = renderer.indexOf('function grid(', summaryStart);
assert.ok(summaryStart >= 0 && summaryEnd > summaryStart);
context.t = createI18n('en-US').t;
vm.runInContext(renderer.slice(summaryStart, summaryEnd), context);
const vectorStats = context.vectorSummaryStats();
context.addVectorSummary(vectorStats, { hue: 0, saturation: 1 }, 255);
context.addVectorSummary(vectorStats, { hue: 0, saturation: 0 }, 255);
context.addVectorSummary(vectorStats, { hue: 240, saturation: 1 }, 19);
assert.equal(context.vectorSummaryText(vectorStats), '2 valid plotted sample points; circular mean hue 0°, mean saturation 50%.');
const grayStats = context.vectorSummaryStats();
context.addVectorSummary(grayStats, { hue: 0, saturation: 0 }, 255);
assert.equal(context.vectorSummaryText(grayStats), '1 valid plotted sample points; circular mean hue no hue (grayscale), mean saturation 0%.');
const wrapStats = context.vectorSummaryStats();
context.addVectorSummary(wrapStats, { hue: 350, saturation: 1 }, 255);
context.addVectorSummary(wrapStats, { hue: 10, saturation: 1 }, 255);
assert.equal(context.vectorSummaryText(wrapStats), '2 valid plotted sample points; circular mean hue 0°, mean saturation 100%.');
const mixedStats = context.vectorSummaryStats();
context.addVectorSummary(mixedStats, { hue: 0, saturation: 1 }, 255);
context.addVectorSummary(mixedStats, { hue: 180, saturation: 1 }, 255);
assert.match(context.vectorSummaryText(mixedStats), /mixed hues/);
const waveStats = context.waveformSummaryStats();
context.addWaveformSummary(waveStats, 0, 0, 0, 255);
context.addWaveformSummary(waveStats, 255, 255, 255, 255);
context.addWaveformSummary(waveStats, 0, 0, 255, 19);
assert.equal(context.waveformSummaryText(waveStats, 2, 2),
  'Luma waveform (2×2): 2 valid pixels; minimum 0.0, maximum 255.0, mean 127.5.');
const chinese = createI18n('zh-CN').t;
context.t = chinese;
assert.equal(context.vectorSummaryText(grayStats), '1 个有效绘制样点；色相环形均值 无色相（灰色），平均饱和度 0%。');
assert.match(chinese('chart.waveSummary').replace('{sw}', '2').replace('{sh}', '2').replace('{count}', '2').replace('{min}', '0.0').replace('{max}', '255.0').replace('{mean}', '127.5'), /亮度最小 0\.0、最大 255\.0、均值 127\.5/);
context.t = createI18n('en-US').t;
assert.equal(context.chartSummary('chart.vectorSummaryCompare', { a: context.vectorSummaryText(vectorStats), b: context.vectorSummaryText(grayStats) }),
  'A: 2 valid plotted sample points; circular mean hue 0°, mean saturation 50%. B: 1 valid plotted sample points; circular mean hue no hue (grayscale), mean saturation 0%.');
assert.equal(context.chartSummary('chart.waveSummaryCompare', { a: context.waveformSummaryText(waveStats, 2, 2), b: context.waveformSummaryText(context.waveformSummaryStats(), 3, 1) }),
  'A: Luma waveform (2×2): 2 valid pixels; minimum 0.0, maximum 255.0, mean 127.5. B: No valid pixels.');
assert.match(renderer, /addVectorSummary\(summary,point,pixels\[i\+3\]\)/);
assert.match(renderer, /if\(summary\)addWaveformSummary\(summary,p\[i\],p\[i\+1\],p\[i\+2\],p\[i\+3\],summaryChannel\)/);
console.log('keyboard accessibility regression passed');
