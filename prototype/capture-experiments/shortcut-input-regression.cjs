'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..', '..');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.electron_config_cache = path.join(root, '.cache', 'electron');
  const locales = ['zh-CN', 'en-US'];
  for (const locale of locales) {
    const child = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', `--lang=${locale}`, __filename, `--locale=${locale}`], {
      cwd: root,
      env,
      stdio: 'inherit',
      windowsHide: true,
    });
    if (child.error) throw child.error;
    if (child.status !== 0) process.exit(child.status ?? 1);
  }
  process.exit(0);
}

const { app, BrowserWindow, ipcMain } = require('electron');
const root = path.resolve(__dirname, '..', '..');
const locale = process.argv.find(arg => arg.startsWith('--locale='))?.slice('--locale='.length) || 'zh-CN';
const commands = [];

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('lang', locale);
app.setPath('userData', path.join(root, '.cache', 'shortcut-input-regression', locale));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  await app.whenReady();
  ipcMain.handle('command', (_event, action, value) => {
    commands.push({ action, value });
    if (action === 'get-shortcuts') return { schemaVersion: 1, bindings: { pause: null, select: null, bars: null, 'toggle-top': null } };
    if (action === 'set-shortcuts') return value;
    return { ok: true };
  });
  const window = new BrowserWindow({
    width: 900,
    height: 700,
    show: false,
    webPreferences: {
      preload: path.join(root, 'prototype', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      partition: `shortcut-input-${process.pid}-${locale}`,
    },
  });
  await window.loadFile(path.join(root, 'prototype', 'index.html'));
  const result = await window.webContents.executeJavaScript(`(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
    const input = document.querySelector('[data-shortcut-action="pause"]');
    const save = document.getElementById('save-shortcuts');
    const send = (key, modifiers = {}) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
      const dispatched = input.dispatchEvent(event);
      return { dispatched, defaultPrevented: event.defaultPrevented, value: input.value };
    };
    input.focus();
    const tab = send('Tab');
    const enter = send('Enter');
    const escape = send('Escape');
    const plain = send('x');
    const modified = send('p', { ctrlKey: true, shiftKey: true });
    const cleared = send('Backspace');
    const meta = send('p', { metaKey: true });
    save.click();
    await new Promise(resolve => setTimeout(resolve, 20));
    return {
      locale: ScopesI18n.locale,
      htmlLocale: document.documentElement.lang,
      placeholder: input.placeholder,
      tab,
      enter,
      escape,
      plain,
      modified,
      cleared,
      meta,
      status: document.getElementById('comparison-status').textContent,
    };
  })()`);
  assert.equal(result.locale, locale);
  assert.equal(result.htmlLocale, locale);
  assert.equal(result.placeholder, locale === 'zh-CN' ? '未设置' : 'Not set');
  for (const key of ['tab', 'enter', 'escape']) {
    check(result[key].dispatched && !result[key].defaultPrevented, `${locale}: ${key} was swallowed`);
  }
  check(!result.plain.defaultPrevented && result.plain.value === '', `${locale}: unmodified key was recorded or swallowed`);
  check(result.modified.defaultPrevented && result.modified.value === 'Ctrl+Shift+P', `${locale}: modified shortcut was not recorded`);
  check(result.cleared.defaultPrevented && result.cleared.value === '', `${locale}: Backspace did not clear shortcut`);
  check(result.meta.defaultPrevented && result.meta.value === 'Meta+P', `${locale}: Meta shortcut was not recorded`);
  check(result.status === (locale === 'zh-CN' ? '快捷键已保存；未设置的动作不占用系统快捷键' : 'Shortcuts saved; unset actions do not claim system shortcuts'), `${locale}: save status was not localized`);
  const saveCommand = commands.find(command => command.action === 'set-shortcuts');
  assert.equal(saveCommand?.value.bindings.pause, 'Meta+P');
  console.log(JSON.stringify({ status: 'ok', locale, placeholder: result.placeholder, recorded: saveCommand.value.bindings.pause }));
  window.destroy();
  app.quit();
}

main().catch(error => { console.error(error.stack); app.exit(1); });
