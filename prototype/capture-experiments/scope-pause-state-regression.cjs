'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..', '..');
  const env = { ...process.env, electron_config_cache: path.join(root, '.cache', 'scope-pause-state') };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', __filename], { cwd: root, env, stdio: 'inherit', windowsHide: true });
  process.exit(result.status ?? 1);
}

const { app, BrowserWindow, ipcMain } = require('electron');
const root = path.resolve(__dirname, '..');
app.disableHardwareAcceleration();
app.setPath('userData', path.join(root, '..', '.cache', 'scope-pause-state', String(process.pid)));
app.on('window-all-closed', () => {});

async function main() {
  await app.whenReady();
  const commands=[];
  ipcMain.handle('command', (_event, action, value) => {commands.push({action,value});return { action, value, ok: true };});
  const results = [];
  for (const view of ['histogram', 'vectorscope', 'waveform']) {
    const window = new BrowserWindow({ show: false, frame: false, webPreferences: { preload: path.join(root, 'preload.cjs'), contextIsolation: true, nodeIntegration: false } });
    await window.loadFile(path.join(root, 'index.html'), { search: `?view=${view}` });
    const inputsSurviveI18n = await window.webContents.executeJavaScript(`(() => { const width=document.getElementById('selection-width'), height=document.getElementById('selection-height'); return { present:Boolean(width&&height), widthLabel:width?.parentElement?.textContent.trim(), heightLabel:height?.parentElement?.textContent.trim() }; })()`);
    assert.equal(inputsSurviveI18n.present, true, 'i18n must preserve selection adjustment inputs');
    assert.match(inputsSurviveI18n.widthLabel, /Width|宽/);
    assert.match(inputsSurviveI18n.heightLabel, /Height|高/);
    const send = state => window.webContents.send('state', { source: 'screen', rect: { x: 0, y: 0, width: 64, height: 36 }, rate: 2, sampleWidth: 320, generation: 1, layoutMode: 'split', detachedScopes: [view], scopeWindows: { [view]: { detached: true, minimized: false, alwaysOnTop: true } }, ...state });
    send({ running: true, comparisonMode: 'A', autoPausedReason: null });
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    const running = await window.webContents.executeJavaScript(`(() => { const button=document.querySelector('[data-scope-control-action="pause"]'); return { text: button?.textContent, disabled: Boolean(button?.disabled), top: Boolean(document.querySelector('[data-scope-top="${view}"]')) }; })()`);
    send({ running: true, comparisonMode: 'A', autoPausedReason: 'no-visible-chart-consumers' });
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    const standby = await window.webContents.executeJavaScript(`(() => { const button=document.querySelector('[data-scope-control-action="pause"]'); return { text: button?.textContent, disabled: Boolean(button?.disabled), title: button?.title }; })()`);
    send({ running: true, comparisonMode: 'A', autoPausedReason: null });
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    const restored = await window.webContents.executeJavaScript(`document.querySelector('[data-scope-control-action="pause"]')?.textContent`);
    await window.webContents.executeJavaScript(`document.querySelector('[data-scope-control-action="pause"]').click()`);
    await window.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 30))');
    assert.equal(commands.at(-1)?.action, 'pause', `${view} explicit pause submits manual pause intent`);
    send({ running: false, comparisonMode: 'A', autoPausedReason: null });
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    const manuallyPaused = await window.webContents.executeJavaScript(`document.querySelector('[data-scope-control-action="pause"]')?.textContent`);
    send({ running: false, comparisonMode: 'B', autoPausedReason: null });
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    const reference = await window.webContents.executeJavaScript(`(() => { const button=document.querySelector('[data-scope-control-action="pause"]'); return { text: button?.textContent, disabled: Boolean(button?.disabled), title: button?.title }; })()`);
    results.push({ view, running, standby, restored, manuallyPaused, reference, inputsSurviveI18n });
    window.destroy();
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  for (const result of results) {
    assert.equal(result.running.disabled, false, `${result.view} running pause enabled`);
    assert.match(result.running.text, /Pause|暂停/);
    assert.equal(result.running.top, true);
    assert.equal(result.standby.disabled, false, `${result.view} standby resume enabled`);
    assert.match(result.standby.text, /Pause|暂停/);
    assert.equal(result.reference.disabled, true, `${result.view} B pause disabled`);
    assert.match(result.reference.title, /static|静态/);
    assert.match(result.reference.text, /sampling paused|采样已暂停/i);
    assert.match(result.restored, /Pause|暂停/, `${result.view} consumer restoration resumes the intended sampling state`);
    assert.match(result.manuallyPaused, /Resume|继续/, `${result.view} manual pause is distinct from automatic standby`);
  }
  console.log(JSON.stringify({ status: 'ok', views: results.map(result => result.view), runningPause: true, standbyResume: true, referencePauseDisabled: true }));
  app.quit();
}

main().catch(error => { console.error(error); app.exit(1); });
