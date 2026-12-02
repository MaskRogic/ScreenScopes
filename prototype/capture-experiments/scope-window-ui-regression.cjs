'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..', '..');
  const result = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', __filename], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, electron_config_cache: path.join(root, '.cache', 'electron') },
    stdio: 'inherit',
    windowsHide: true,
  });
  process.exit(result.status ?? 1);
}

const { app, BrowserWindow, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
const projectRoot = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(projectRoot, '.cache', 'scope-window-ui', String(process.pid)));
const commands = [];

async function main() {
  await app.whenReady();
  ipcMain.handle('command', (_event, action, value) => {
    commands.push({ action, value });
    if (action === 'get-shortcuts') return { schemaVersion: 1, bindings: {} };
    return { ok: true };
  });
  const window = new BrowserWindow({
    show: false,
    frame: false,
    resizable: true,
    webPreferences: { preload: path.join(root, 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
  });
  await window.loadFile(path.join(root, 'index.html'), { search: '?view=histogram' });
  const initial = await window.webContents.executeJavaScript(`(() => {
    const head = document.querySelector('.scope-tile[data-scope="histogram"] .section-head');
    const icon = head.querySelector('[data-scope-icon="histogram"]');
    const select = head.querySelector('select');
    const popout = head.querySelector('[data-scope-popout]');
    const top = head.querySelector('[data-scope-top]');
    const minimize = head.querySelector('[data-scope-minimize]');
    const close = head.querySelector('[data-scope-close], .scope-window-close');
    const tile = document.querySelector('.scope-tile[data-scope="histogram"]');
    const before = getComputedStyle(tile, '::before');
    const after = getComputedStyle(tile, '::after');
    return {
      headRegion: getComputedStyle(head).webkitAppRegion,
      titleIconRegion: getComputedStyle(icon).webkitAppRegion,
      titleIconPresent: Boolean(icon && icon.querySelector('svg')),
      selectRegion: getComputedStyle(select).webkitAppRegion,
      popoutRegion: getComputedStyle(popout).webkitAppRegion,
      topRegion: getComputedStyle(top).webkitAppRegion,
      minimizeRegion: getComputedStyle(minimize).webkitAppRegion,
      controls: Boolean(top && minimize),
      closeControlAbsent: close === null,
      resizeBorder: before.borderTopWidth !== '0px' && after.borderRightWidth !== '0px',
    };
  })()`);
  assert.equal(initial.headRegion, 'drag');
  assert.equal(initial.titleIconRegion, 'no-drag');
  assert.equal(initial.titleIconPresent, true);
  assert.equal(initial.selectRegion, 'no-drag');
  assert.equal(initial.popoutRegion, 'no-drag');
  assert.equal(initial.topRegion, 'no-drag');
  assert.equal(initial.minimizeRegion, 'no-drag');
  assert.equal(initial.controls, true);
  assert.equal(initial.closeControlAbsent, true);
  assert.equal(initial.resizeBorder, true);

  window.webContents.send('state', {
    source: 'bars', running: true, rect: null, sampleWidth: 320, rate: 2, border: true,
    alwaysOnTop: true, generation: 0, comparisonMode: 'A', layoutMode: 'split',
    dock: { order: ['histogram', 'vectorscope', 'waveform'] }, detachedScopes: ['histogram'],
    scopeWindow: { id: 'histogram', alwaysOnTop: false }, message: 'ready',
  });
  await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
  const stateTop = await window.webContents.executeJavaScript('document.querySelector("[data-scope-top]").getAttribute("aria-pressed")');
  assert.equal(stateTop, 'false');
  const titleAnchor = await window.webContents.executeJavaScript(`(() => {
    const rect = document.querySelector('[data-scope-icon="histogram"]').getBoundingClientRect();
    return { x: rect.left, y: rect.top };
  })()`);
  await window.webContents.executeJavaScript('document.querySelector("[data-scope-top]").click(); document.querySelector("[data-scope-minimize]").click();');
  assert.deepEqual(commands.filter(command => command.action.startsWith('scope-')), [
    { action: 'scope-top', value: { id: 'histogram', topmost: true } },
    { action: 'scope-minimize', value: { id: 'histogram' } },
  ]);
  await window.webContents.executeJavaScript('document.querySelector("[data-scope-popout]").click()');
  assert.deepEqual(commands.at(-1), { action: 'attach-scope', value: 'histogram' });
  window.destroy();
  app.quit();
  console.log(JSON.stringify({ status: 'ok', runtimeDom: true, titlebarDrag: true, controlsNoDrag: true, resizeHint: true, commands: commands.filter(command => command.action.startsWith('scope-')) }));
}

main().catch(error => {
  console.error(error);
  app.exit(1);
});
