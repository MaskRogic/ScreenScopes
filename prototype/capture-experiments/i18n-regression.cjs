'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createI18n, resolveLocale } = require('../i18n.js');
const mini = fs.readFileSync(path.resolve(__dirname, '..', 'scope-mini.js'), 'utf8');
assert.equal(resolveLocale('zh-CN'), 'zh-CN');
assert.equal(resolveLocale('en-US'), 'en-US');
assert.equal(resolveLocale('ja-JP'), 'en-US');
assert.equal(createI18n('en-US').t('action.select'), 'Select screen area');
assert.equal(createI18n('zh-CN').t('action.select'), '框选屏幕区域');
assert.equal(createI18n('en-US').t('action.selectShort'), 'Select region');
assert.equal(createI18n('zh-CN').t('action.selectShort'), '框选');
assert.equal(createI18n('en-US').t('chart.histogramPeak'), 'Peak bucket');
assert.equal(createI18n('zh-CN').t('chart.histogramPeak'), '最高桶');
assert.equal(createI18n('en-US').t('chart.channelSamples'), 'channel samples');
assert.equal(createI18n('zh-CN').t('chart.channelSamples'), '通道样本');
assert.equal(createI18n('en-US').t('chart.mergedChannels'), 'Merged channel statistics');
assert.equal(createI18n('zh-CN').t('chart.mergedChannels'), '合并通道统计');
assert.equal(createI18n('en-US').t('chart.channelValues'), 'channel values');
assert.equal(createI18n('zh-CN').t('chart.channelValues'), '通道值');
assert.equal(createI18n('en-US').t('chart.rgbValues'), 'RGB channel values');
assert.equal(createI18n('zh-CN').t('chart.rgbValues'), 'RGB 通道值');
assert.equal(createI18n('en-US').t('chart.waveLuma'), 'luma');
assert.equal(createI18n('zh-CN').t('chart.waveLuma'), '亮度');
assert.equal(createI18n('en-US').t('chart.waveChannelValues'), 'channel values');
assert.equal(createI18n('zh-CN').t('chart.waveChannelValues'), '通道值');
assert.equal(createI18n('en-US').t('chart.waveRgbValues'), 'RGB channel values');
assert.equal(createI18n('zh-CN').t('chart.waveRgbValues'), 'RGB 通道值');
assert.equal(createI18n('en-US').t('warning.captureExclusionUnavailable'), 'Scope capture exclusion is unverified; window content may still enter the sample.');
assert.equal(createI18n('zh-CN').t('warning.captureExclusionUnavailable'), 'Scope 捕获排除能力未验证；窗口内容仍可能进入采样。');
assert.equal(createI18n('en-US').t('chart.histogram'), 'Histogram');
assert.equal(createI18n('zh-CN').t('chart.histogram'), '直方图');
assert.equal(createI18n('en-US').t('action.restoreScope'), 'Restore Scope');
assert.equal(createI18n('zh-CN').t('action.restoreScope'), '恢复 Scope');
assert.equal(createI18n('en-US').t('action.attachScope'), 'Dock Scope');
assert.equal(createI18n('zh-CN').t('action.attachScope'), '收回 Scope');
assert.equal(createI18n('en-US').t('reference.choose'), 'Choose reference image');
assert.equal(createI18n('zh-CN').t('reference.choose'), '选择参考图');
assert.equal(createI18n('en-US').t('status.autoPaused'), 'Paused (no visible charts)');
assert.equal(createI18n('zh-CN').t('status.autoPaused'), '已暂停（无可见图表）');
for (const locale of ['en-US', 'zh-CN']) {
  const commands = [];
  const elements = new Map();
  let stateListener = null;
  const makeElement = () => ({
    dataset: {}, hidden: false, title: '', textContent: '', innerHTML: '',
    listeners: new Map(),
    addEventListener(type, listener) { this.listeners.set(type, listener); },
    setAttribute(name, value) { this[name] = value; },
    getAttribute(name) { return this[name] ?? null; },
    setPointerCapture() {}, focus() {},
  });
  for (const id of ['mini-bar', 'restore', 'scope-icon', 'mini-status']) elements.set(id, makeElement());
  const context = {
    URLSearchParams,
    location: { search: '?id=histogram' },
    document: {
      title: '', documentElement: { lang: 'zh-CN' },
      getElementById(id) { return elements.get(id); },
    },
    window: {
      ScopesI18n: createI18n(locale),
      scopes: {
        command(action, value) { commands.push({ action, value }); return Promise.resolve(); },
        onState(listener) { stateListener = listener; },
      },
      addEventListener() {}, screenX: 0, screenY: 0,
    },
    Date, Math, setTimeout, clearTimeout,
  };
  vm.runInNewContext(mini, context, { filename: 'scope-mini.js' });
  const expectedLabel = locale === 'en-US' ? 'Histogram' : '直方图';
  assert.equal(context.document.documentElement.lang, locale, `${locale} mini page language`);
  assert.equal(elements.get('mini-bar').getAttribute('aria-label'), expectedLabel, `${locale} localized landmark name`);
  elements.get('restore').listeners.get('contextmenu')({ preventDefault() {} });
  elements.get('restore').listeners.get('keydown')({ shiftKey: true, key: 'F10', preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(commands.map(command => command.value))), [{ id: 'histogram', locale }, { id: 'histogram', locale }], `${locale} menu payloads`);
  stateListener({ source: 'screen', running: false, productLifecycle: 'paused' });
  assert.equal(elements.get('mini-status').dataset.state, 'paused', `${locale} manual pause state`);
  assert.equal(elements.get('mini-status').hidden, false, `${locale} manual pause badge visible`);
  const pausedHint = locale === 'en-US' ? /manually paused/ : /手动暂停/;
  assert.match(elements.get('restore').getAttribute('aria-label'), pausedHint);
  assert.match(elements.get('restore').title, pausedHint);
  stateListener({ source: 'screen', running: true, productLifecycle: 'running', autoPausedReason: 'no-visible-chart-consumers' });
  const badge = elements.get('mini-status');
  assert.equal(badge.dataset.state, 'ready', `${locale} automatic pause uses the unbadged icon`);
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, '', `${locale} no stale pause symbol`);
  const t = key => context.window.ScopesI18n.t(key);
  const restoreOnly = [t('action.restoreScope'), expectedLabel, t('scope.miniGesture')].join(' · ');
  assert.equal(elements.get('restore').getAttribute('aria-label'), restoreOnly, `${locale} restore gesture without a sampling-status announcement`);
  assert.equal(elements.get('restore').title, restoreOnly);
  stateListener({ source: 'screen', running: false, productLifecycle: 'error', productError: 'Synthetic failure' });
  assert.equal(elements.get('mini-status').dataset.state, 'error', `${locale} error state`);
  assert.equal(badge.hidden, false, `${locale} error badge visible after automatic pause`);
  assert.match(elements.get('mini-status').getAttribute('aria-label'), /Synthetic failure/);
  stateListener({ source: 'screen', running: true, productLifecycle: 'running' });
  assert.equal(elements.get('mini-status').dataset.state, 'ready', `${locale} ready state`);
}
const renderer = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '..', 'renderer.js'), 'utf8');
const html = fs.readFileSync(path.resolve(__dirname, '..', 'index.html'), 'utf8');
const main = fs.readFileSync(path.resolve(__dirname, '..', 'main.cjs'), 'utf8');
assert.match(main, /Screen Scopes startup failed/);
assert.match(main, /errorText=String\(error\.message\|\|''\)\.replace/, 'main startup errors must select a locale-safe error text');
assert.match(renderer, /next\.captureProtectionWarning\)warnings\.push\(t\('warning\.captureExclusionUnavailable'\)\)/,
  'runtime diagnostics must choose localized warning text instead of rendering the source string');
assert.match(renderer, /setAttribute\('aria-label',t\('reference\.choose'\)\)/, 'compact reference selection must have an action-oriented accessible name');
assert.match(renderer, /setAttribute\('role','group'\);controls\.setAttribute\('aria-label',t\('reference\.title'\)\)/, 'compact reference controls must expose a localized group name');
assert.match(renderer, /setAttribute\('aria-describedby','compact-reference-saved-contents'\)/, 'reference selection must expose the saved-content limitation');
assert.match(html, /id="scope-status" aria-live="off"/, 'frequently refreshed visual freshness must not be a live region');
assert.match(html, /id="scope-status-announcer" class="ui-state" role="status" aria-live="polite"/, 'stable Scope status announcements must use a separate live region');
assert.match(html, /id="scope-status-bar" data-i18n-aria-label="label\.scopeStatus"/, 'Scope status region name must be localized');
assert.match(renderer, /function comparisonError\(key,error\)/, 'comparison errors must use the localized error helper');
assert.match(renderer, /i18n\.locale==='en-US'\?t\('message\.dxgiInitFailed'\)/, 'English DXGI errors must not append raw backend text');
assert.match(renderer, /next\.productError\|\|next\.productLifecycle==='error'\)return localizeRuntimeMessage\(next\.productError/, 'product errors must pass through the runtime localizer');
const localizeStart = renderer.indexOf('function localizeRuntimeMessage(');
const localizeEnd = renderer.indexOf('\nconst selectionAdjustmentFields', localizeStart);
assert.ok(localizeStart >= 0 && localizeEnd > localizeStart);
function localize(locale, message) {
  const i18n = createI18n(locale);
  const context = { i18n, t: key => i18n.t(key), input: message };
  return vm.runInNewContext(`${renderer.slice(localizeStart, localizeEnd)};localizeRuntimeMessage(input);`, context, { filename: 'renderer-i18n-regression.js' });
}
const injectedErrors = ['DXGI 初始化失败: DXGI_DEVICE_REMOVED', '选区 x 必须是整数', '选区精调失败：无效矩形', '布局保存失败：权限不足', '布局载入失败：文件损坏', '捕获后端完全未知错误'];
for (const error of injectedErrors) assert.doesNotMatch(localize('en-US', error), /[\u3400-\u9fff]/, `English error leaked CJK: ${error}`);
assert.match(localize('zh-CN', injectedErrors[1]), /选区/);
console.log(JSON.stringify({ status: 'ok', locales: ['zh-CN', 'en-US'] }));
