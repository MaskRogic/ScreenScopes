'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
if (!process.versions.electron) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-reference-window-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), ['--no-sandbox', '--disable-gpu', `--user-data-dir=${userData}`, __filename], { cwd: root, env, encoding: 'utf8', timeout: 90000, windowsHide: true });
  try {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
    if (!result.stdout.includes('"status":"ok","independentWindow":true') || result.stdout.includes('AssertionError')) {
      throw new Error(`Electron child did not emit an unambiguous success marker (exit=${result.status}):\n${result.stdout}\n${result.stderr}`);
    }
  } finally { fs.rmSync(userData, { recursive: true, force: true }); }
  process.exit(0);
}

const { app, BrowserWindow, ipcMain, screen } = require('electron');
const ackSenders = [];
const ackResults = [];
const placementChecks = [];
const originalOn = ipcMain.on.bind(ipcMain);
ipcMain.on = (name, listener) => originalOn(name, (...args) => {
  if (name === 'frame-done') { ackSenders.push(BrowserWindow.fromWebContents(args[0].sender)); ackResults.push(args[1]); }
  return listener(...args);
});

require('../main.cjs');
const timeout = setTimeout(() => { console.error('reference-panel-window-regression timed out'); process.exitCode=1;app.quit(); }, 70000);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, label, limit = 12000) {
  const end = Date.now() + limit;
  while (Date.now() < end) { const value = await predicate(); if (value) return value; await delay(100); }
  throw new Error(`Timed out waiting for ${label}`);
}
const mainWindow = () => BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && win.webContents.getURL().includes('index.html') && !win.webContents.getURL().includes('utility=reference'));
const referenceWindow = () => BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && win.webContents.getURL().includes('utility=reference'));
const command = (win, action, value) => win.webContents.executeJavaScript(`window.scopes.command(${JSON.stringify(action)},${JSON.stringify(value)})`);
const analysis = () => {
  const hist = Object.fromEntries(['R', 'G', 'B', 'LUMA', 'RGB'].map(key => [key, new Array(256).fill(0)]));
  hist.R[30] = hist.G[60] = hist.B[90] = hist.LUMA[54] = 1; hist.RGB[30] = hist.RGB[60] = hist.RGB[90] = 1;
  return { width: 1, height: 1, sw: 1, sh: 1, count: 1, invalid: 0, hist, sample: [30, 60, 90, 255] };
};
const group = () => ({ schemaVersion: 1, references: ['ref-a', 'ref-b'].map((id, index) => ({ id, name: `Reference ${index ? 'B' : 'A'}`, width: 1, height: 1, importedAt: new Date(index).toISOString(), analysisCount: 1, analysis: analysis() })), selectedId: 'ref-a', originalPixelsPersisted: false });
function assertAdjacent(main, reference, mode) {
  const displays = screen.getAllDisplays().map(display => ({ id: String(display.id), workArea: display.workArea, bounds: display.bounds }));
  const expected = require('./reference-panel-placement.cjs').chooseReferencePanelBounds(main, displays, { width: 360, minWidth: 280, minHeight: 220, gap: 8, mode });
  assert.equal(expected.ok, true, `test screen has a valid reference placement: ${JSON.stringify(expected)}`);
  const deviation = {};
  for (const key of ['x', 'y', 'width', 'height']) {
    deviation[key] = reference[key] - expected.bounds[key];
    assert.ok(Math.abs(deviation[key]) <= 2, `reference ${key} tracks computed placement within 2 DIP: ${JSON.stringify({ main, reference, expected: expected.bounds, deviation })}`);
  }
  placementChecks.push({ actual: reference, expected: expected.bounds, deviation });
}

async function run() {
  await app.whenReady();
  const main = await until(() => mainWindow(), 'main BrowserWindow');
  await until(async () => (await main.webContents.executeJavaScript('document.readyState')) === 'complete', 'main renderer ready');
  const startBounds = main.getBounds();
  const tileBefore = await main.webContents.executeJavaScript(`(()=>{const r=document.querySelector('.scope-tile')?.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null})()`);
  await command(main, 'sync-reference-group', group());
  const opened = await command(main, 'toggle-reference-panel');
  assert.equal(opened.ok, true, `reference panel opens: ${JSON.stringify(opened)}`);
  const ref = await until(() => referenceWindow()?.webContents.isLoading() === false ? referenceWindow() : null, 'utility BrowserWindow');
  await until(() => ref.webContents.isLoading() === false, 'reference renderer load');
  await until(() => ref.isVisible(), 'reference panel shown');
  assert.equal(BrowserWindow.getAllWindows().filter(win => !win.isDestroyed()).length, 2, 'reference is an independent BrowserWindow');
  assert.equal(new URL(ref.webContents.getURL()).searchParams.get('utility'), 'reference');
  assert.deepEqual(main.getBounds(), startBounds, 'opening did not change main bounds');
  assert.deepEqual(await main.webContents.executeJavaScript(`(()=>{const r=document.querySelector('.scope-tile')?.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null})()`), tileBefore, 'scope canvas/tile layout remains unchanged');
  assert.equal(await ref.webContents.executeJavaScript(`document.querySelectorAll('[data-reference-id]').length`), 2, 'preloaded nonempty reference group is not cleared during utility initialization');
  assertAdjacent(startBounds, ref.getBounds());

  let mainBeforePrediction = main.getBounds();
  let referenceBeforePrediction = ref.getBounds();
  let predictedBounds = { ...mainBeforePrediction, x: mainBeforePrediction.x + 20, y: mainBeforePrediction.y + 10 };
  main.emit('will-move', { preventDefault() {} }, predictedBounds);
  assert.deepEqual(main.getBounds(), mainBeforePrediction, 'will-move arrives before main getBounds changes');
  const firstPrediction = ref.getBounds();
  main.emit('will-move', { preventDefault() {} }, predictedBounds);
  assert.deepEqual(ref.getBounds(), firstPrediction, 'same-position prediction does not accumulate offset');
  main.setBounds(predictedBounds); main.emit('move');
  await delay(250);

  mainBeforePrediction = main.getBounds();
  referenceBeforePrediction = ref.getBounds();
  const displays = screen.getAllDisplays();
  const currentDisplay = screen.getDisplayMatching(mainBeforePrediction);
  const nextDisplay = displays.find(display => display.id !== currentDisplay.id
    && display.bounds.y < mainBeforePrediction.y + mainBeforePrediction.height
    && display.bounds.y + display.bounds.height > mainBeforePrediction.y
    && Math.abs(display.bounds.x - currentDisplay.bounds.x) >= 100);
  let crossedDisplay = false;
  if (nextDisplay) {
    const targetX = nextDisplay.bounds.x > currentDisplay.bounds.x
      ? nextDisplay.bounds.x + 20
      : nextDisplay.bounds.x + nextDisplay.bounds.width - mainBeforePrediction.width - 20;
    predictedBounds = { ...mainBeforePrediction, x: targetX };
    const horizontalDelta = predictedBounds.x - mainBeforePrediction.x;
    main.emit('will-move', { preventDefault() {} }, predictedBounds);
    assert.ok(Math.abs(ref.getBounds().x - referenceBeforePrediction.x - horizontalDelta) <= 2, 'reference follows cross-display proposed delta without clamping');
    main.setBounds(predictedBounds); main.emit('move'); main.emit('moved');
    await delay(100);
    assert.notEqual(screen.getDisplayMatching(main.getBounds()).id, currentDisplay.id, 'main setBounds path crossed to a different display');
    crossedDisplay = true;
    assertAdjacent(main.getBounds(), ref.getBounds());
  } else {
    predictedBounds = { ...mainBeforePrediction, x: mainBeforePrediction.x + 240, y: mainBeforePrediction.y + 20 };
    main.emit('will-move', { preventDefault() {} }, predictedBounds);
    assert.equal(ref.getBounds().x, referenceBeforePrediction.x + 240, 'reference follows a large predicted delta without clamping');
    main.setBounds(predictedBounds); main.emit('move'); main.emit('moved');
    await delay(100);
    assertAdjacent(main.getBounds(), ref.getBounds());
  }

  const programmaticMove = { ...main.getBounds(), x: main.getBounds().x + 40, y: main.getBounds().y + 30 };
  main.setBounds(programmaticMove); await delay(250);
  assertAdjacent(main.getBounds(), ref.getBounds());

  const selection = await ref.webContents.executeJavaScript(`(()=>document.querySelector('.reference-card.active')?.dataset.referenceId||null)()`);
  assert.equal(selection, 'ref-a');
  await command(main, 'sync-reference-selection', 'ref-a');
  assert.equal(await ref.webContents.executeJavaScript(`document.querySelector('.reference-card.active')?.dataset.referenceId||null`), 'ref-a', 'selection state reaches the reference renderer');

  const moved = { ...startBounds, x: startBounds.x + 40, y: startBounds.y + 30 };
  main.setBounds(moved); await delay(350);
  assertAdjacent(main.getBounds(), ref.getBounds());
  const resized = { ...main.getBounds(), width: Math.max(640, startBounds.width - 20), height: Math.max(500, startBounds.height - 20) };
  main.setBounds(resized); await delay(350);
  assertAdjacent(main.getBounds(), ref.getBounds());
  assert.equal(ref.getBounds().height, Math.max(220, Math.min(main.getBounds().height, ref.getBounds().height)), 'reference height follows main within its minimum');

  ref.close();
  await delay(100);
  assert.equal(ref.isDestroyed(), false, 'close command must only hide, not destroy or quit');
  assert.equal(ref.isVisible(), false);
  const updated = group(); updated.references[0].name = 'Reference A updated'; updated.selectedId = 'ref-b';
  await command(main, 'sync-reference-group', updated);
  await command(main, 'toggle-reference-panel'); await until(() => ref.isVisible(), 'reference shown again');
  assert.equal(await ref.webContents.executeJavaScript(`document.querySelector('[data-reference-id="ref-a"]')?.textContent.includes('Reference A updated')`), true, 'hidden reference window receives updated group before reopening');
  assert.equal(await ref.webContents.executeJavaScript(`document.querySelector('.reference-card.active')?.dataset.referenceId||null`), 'ref-b', 'hidden reference window receives newest selection before reopening');

  main.minimize(); await delay(200);
  assert.equal(ref.isVisible(), false, 'minimizing main hides utility window');
  main.restore(); await delay(500);
  assert.equal(ref.isVisible(), true, 'restoring main restores reference-open intent');
  main.hide(); await delay(200);
  assert.equal(ref.isVisible(), false, 'hiding main hides utility window');
  main.show(); await delay(500);
  assert.equal(ref.isVisible(), true, 'showing main restores reference-open intent');

  await command(main, 'pause');
  await until(() => ackSenders.length >= 2, 'main frame acknowledgements');
  await delay(800);
  assert.ok(ackSenders.every(sender => sender === main), 'reference panel never participates in frame-done ACK');
  assert.ok(ackResults.every(result => result.latencyTargets?.renderTargetCount === 1 && result.latencyTargets?.visibleViewCount === 1), `reference panel is excluded from frame target accounting: ${JSON.stringify(ackResults.at(-1)?.latencyTargets)}`);
  await command(main, 'toggle-reference-panel'); await delay(150);
  assert.equal(ref.isVisible(), false);
  await command(main, 'toggle-reference-panel'); await until(() => ref.isVisible(), 'paused reference preview restored');
  const preview = await ref.webContents.executeJavaScript(`(()=>{const c=document.getElementById('preview');const p=c.getContext('2d')?.getImageData(0,0,Math.min(1,c.width),Math.min(1,c.height)).data||[];return{width:c.width,height:c.height,painted:Array.from(p).some(value=>value!==0)}})()`);
  assert.ok(preview.width > 0 && preview.height > 0 && preview.painted, 'opening while paused immediately displays latest preview frame');

  const tileBeforeMaximize = await main.webContents.executeJavaScript(`(()=>{const r=document.querySelector('.scope-tile')?.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null})()`);
  main.maximize(); await until(() => main.isMaximized(), 'main maximize'); await delay(300);
  assertAdjacent(main.getBounds(), ref.getBounds(), 'floating');
  const floatingBounds = ref.getBounds();
  ref.setPosition(floatingBounds.x + 36, floatingBounds.y + 24);
  const manuallyMovedReference = ref.getBounds();
  main.emit('move');
  assert.deepEqual(ref.getBounds(), manuallyMovedReference, 'main move while maximized does not reset manually positioned reference');
  await command(main, 'toggle-reference-panel'); await delay(100);
  assert.equal(ref.isVisible(), false, 'reference toggle closes while main is maximized');
  await command(main, 'toggle-reference-panel'); await until(() => ref.isVisible(), 'reference toggle reopens while main is maximized');
  assertAdjacent(main.getBounds(), ref.getBounds(), 'floating');
  main.unmaximize(); await until(() => !main.isMaximized(), 'main unmaximize'); await delay(300);
  assertAdjacent(main.getBounds(), ref.getBounds());
  assert.deepEqual(await main.webContents.executeJavaScript(`(()=>{const r=document.querySelector('.scope-tile')?.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null})()`), tileBeforeMaximize, 'maximize, restore, and reference toggle do not alter scope layout');
  assert.equal(main.isDestroyed(), false);
  console.log(JSON.stringify({ status: 'ok', independentWindow: true, mainBoundsUnchanged: true, scopeLayoutUnchanged: true, closeHides: true, followsMoveResize: true, willMoveEventSequence: true, movedSettlementAndProgrammaticMove: true, crossDisplayEventSimulation: crossedDisplay ? 'passed' : 'skipped-no-horizontal-display-path', maximizedFloatingReference: true, mainVisibilityLinked: true, groupAndSelectionPersist: true, excludedFromAckTargets: true, displayCount: screen.getAllDisplays().length, previewWhenPaused: preview, placementChecks, ackCount: ackSenders.length }));
  clearTimeout(timeout); app.quit();
}
run().catch(error => { console.error(error.stack); clearTimeout(timeout); app.quit(); setTimeout(() => process.exit(1), 300); });
