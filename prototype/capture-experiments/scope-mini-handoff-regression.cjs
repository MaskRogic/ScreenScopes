'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const root = path.resolve(arg('root') || path.join(__dirname, '..', '..'));

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ScreenScopes-Mini-Handoff-'));
  try {
    const result = spawnSync(arg('electron') || require('electron'), [__filename, ...process.argv.slice(2), `--temp=${temporary}`], { cwd: temporary, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    if (!path.resolve(temporary).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(temporary).startsWith('ScreenScopes-Mini-Handoff-')) throw new Error('Unsafe temporary path');
    fs.rmSync(temporary, { recursive: true, force: true });
  }
} else {
  const electron = require('electron');
  const { app, BrowserWindow } = electron;
  const vm = require('node:vm');
  const { createRequire } = require('node:module');
  const temporary = arg('temp');
  const loadDelay = Number(arg('load-delay') || 200);
  const paintDelay = Number(arg('paint-delay') || 100);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const checks = [], failures = [], sessions = new Map();
  let api;
  app.setPath('userData', path.join(temporary, 'userdata'));
  app.setPath('sessionData', path.join(temporary, 'session'));
  app.on('window-all-closed', () => {});

  function record(id, event, mini = null) {
    const session = sessions.get(id);
    if (!session?.active) return;
    const current = api.getMini(id);
    const chartVisible = !session.chart.isDestroyed() && session.chart.isVisible();
    const miniVisible = current && !current.isDestroyed() && current.isVisible();
    session.events.push({ event, at: performance.now() - session.start, chartVisible, miniVisible: Boolean(miniVisible) });
    if (!chartVisible && !miniVisible) session.blankEvents.push(event);
    if (event === 'chart-hide' && !session.paintCompleted) session.hiddenBeforePaint = true;
    if (event === 'mini-show' && mini !== current) session.orphanShown = true;
  }

  const ObservedWindow = new Proxy(BrowserWindow, {
    construct(Target, args) {
      const window = Reflect.construct(Target, args);
      const loadFile = window.loadFile.bind(window);
      window.loadFile = async (file, options) => {
        if (path.basename(file) === 'scope-mini.html') {
          const id = options.query.id;
          window.on('show', () => record(id, 'mini-show', window));
          window.on('hide', () => record(id, 'mini-hide', window));
          const executeJavaScript = window.webContents.executeJavaScript.bind(window.webContents);
          window.webContents.executeJavaScript = (source, ...executeArgs) => sessions.get(id)?.missingMiniAnchor && source.includes('scale:devicePixelRatio') ? Promise.resolve(null) : executeJavaScript(source, ...executeArgs);
          const capturePage = window.webContents.capturePage.bind(window.webContents);
          window.webContents.capturePage = async (...captureArgs) => {
            record(id, 'paint-request', window);
            await wait(paintDelay);
            const requested = sessions.get(id);
            if (requested?.failPaint) throw new Error('Injected mini paint failure');
            if (requested?.emptyPaint) return electron.nativeImage.createEmpty();
            const image = await capturePage(...captureArgs);
            const session = sessions.get(id);
            if (session?.active) {
              const bitmap = image.toBitmap(); let glyphPixels = 0;
              for (let index = 0; index < bitmap.length; index += 4) if (bitmap[index + 3] > 128 && bitmap[index] > 150 && bitmap[index + 1] > 150 && bitmap[index + 2] > 150) glyphPixels++;
              session.glyphPixels = glyphPixels;
              session.paintCompleted = !image.isEmpty() && glyphPixels > 0;
            }
            record(id, 'paint-complete', window);
            return image;
          };
          await wait(loadDelay);
          if (window.isDestroyed()) return;
        }
        return loadFile(file, options);
      };
      return window;
    },
  });

  function loadProductionMain() {
    const main = path.join(root, 'prototype', 'main.cjs'), local = createRequire(main);
    const fakeApp = new Proxy(app, { get(target, key) { if (key === 'requestSingleInstanceLock') return () => false; if (key === 'quit' || key === 'exit' || key === 'on') return () => {}; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
    const wrappedElectron = { ...electron, app: fakeApp, BrowserWindow: ObservedWindow };
    const context = { require: id => id === 'electron' ? wrappedElectron : local(id), __dirname: path.dirname(main), __filename: main, module: { exports: {} }, exports: {}, Buffer, console, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate, queueMicrotask, performance, process: new Proxy(process, { get(target, key) { if (key === 'argv') return [process.execPath, main, '--backend=electron', `--user-data-dir=${path.join(temporary, 'production-userdata')}`]; return Reflect.get(target, key); } }) };
    vm.runInNewContext(fs.readFileSync(main, 'utf8') + `\nmodule.exports.__handoffTest={setWindow:(id,window)=>{state.running=false;viewWindows[id]=window;layoutState.windows[id]={bounds:window.getBounds(),miniBounds:null,visible:true,alwaysOnTop:true,minimized:false,detached:true};},getMini:id=>scopeMinis[id],getLayout:()=>layoutState,startNative:async()=>{native=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'capture-worker.ps1')],{stdio:['pipe','pipe','pipe'],windowsHide:true});native.stdout.on('data',consumeNative);native.stderr.on('data',data=>console.error(String(data)));await callNative('monitors');},stopNative:()=>native?.kill()};`, context, { filename: main });
    return context.module.exports.__handoffTest;
  }

  async function until(predicate, description) {
    for (let attempt = 0; attempt < 400; attempt++) { if (predicate()) return; await wait(5); }
    throw new Error(`Timed out: ${description}`);
  }
  function start(id, chart, step) {
    const session = { active: true, chart, step, start: performance.now(), failureStart: failures.length, events: [], blankEvents: [], paintCompleted: false, hiddenBeforePaint: false, orphanShown: false };
    sessions.set(id, session); record(id, 'start'); return session;
  }
  function finish(id, session, cancelled = false) {
    record(id, 'finish'); session.active = false;
    const passed = failures.length === session.failureStart && session.blankEvents.length === 0 && !session.hiddenBeforePaint && !session.orphanShown && (cancelled || session.paintCompleted);
    checks.push({ id, step: session.step, passed, blankEvents: session.blankEvents, hiddenBeforePaint: session.hiddenBeforePaint, paintCompleted: session.paintCompleted, glyphPixels: session.glyphPixels || 0, orphanShown: session.orphanShown, events: session.events });
    if (!passed) failures.push(`${id} ${session.step}: ${session.blankEvents.length} blank events; hiddenBeforePaint=${session.hiddenBeforePaint}; paintCompleted=${session.paintCompleted}; orphanShown=${session.orphanShown}`);
  }

  app.whenReady().then(async () => {
    api = loadProductionMain(); await api.startNative();
    for (const id of ['histogram', 'vectorscope', 'waveform']) {
      const chart = new BrowserWindow({ x: 200, y: 200, width: 560, height: 360, frame: false, show: false, webPreferences: { preload: path.join(root, 'prototype', 'preload.cjs'), contextIsolation: true, nodeIntegration: false } });
      api.setWindow(id, chart);
      chart.on('hide', () => record(id, 'chart-hide'));
      chart.on('show', () => record(id, 'chart-show'));
      await chart.loadFile(path.join(root, 'prototype', 'index.html'), { query: { view: id } }); chart.showInactive();
      await chart.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      for (const step of ['first-fold', 'repeat-fold', 'move-during-paint']) {
        const session = start(id, chart, step);
        await chart.webContents.executeJavaScript(`window.scopes.command('scope-minimize',{id:${JSON.stringify(id)}})`);
        if (step === 'move-during-paint') {
          await until(() => session.events.some(event => event.event === 'paint-request'), `${id} mini paint pending`);
          const pending = api.getMini(id);
          const result = await pending.webContents.executeJavaScript("window.scopes.command('scope-mini-move',{x:420,y:300})");
          const after = pending.getBounds();
          if (result.moved === false || chart.isVisible() || after.x !== 420 || after.y !== 300) failures.push(`${id} lost a drag requested during first-frame handoff`);
        }
        await until(() => { const mini = api.getMini(id); return mini && !mini.isDestroyed() && mini.isVisible() && !chart.isVisible(); }, `${id} ${step}`);
        finish(id, session);
        const mini = api.getMini(id);
        await mini.webContents.executeJavaScript(`window.scopes.command('scope-restore',{id:${JSON.stringify(id)}})`);
        await until(() => chart.isVisible() && api.getMini(id) !== mini, `${id} restore`); await chart.scopeRestoreReady;
      }
      for (const step of ['cancel-during-load', 'cancel-during-paint']) {
        const cancelled = start(id, chart, step);
        await chart.webContents.executeJavaScript(`window.scopes.command('scope-minimize',{id:${JSON.stringify(id)}})`);
        await until(() => Boolean(api.getMini(id)), `${id} pending mini`);
        const pendingMini = api.getMini(id);
        if (step === 'cancel-during-paint') await until(() => cancelled.events.some(event => event.event === 'paint-request'), `${id} painting mini`);
        await chart.webContents.executeJavaScript(`window.scopes.command('scope-restore',{id:${JSON.stringify(id)}})`);
        await chart.scopeRestoreReady;
        await wait(loadDelay + paintDelay + 50);
        if (!chart.isVisible() || (api.getMini(id) && !api.getMini(id).isDestroyed())) failures.push(`${id} cancellation left an orphan mini or hidden chart`);
        if (!pendingMini.isDestroyed() && pendingMini.isVisible()) cancelled.orphanShown = true;
        finish(id, cancelled, true);
      }
      for (const step of ['paint-failure', 'empty-paint', 'missing-mini-anchor']) {
        const failed = start(id, chart, step); failed.failPaint = step === 'paint-failure'; failed.emptyPaint = step === 'empty-paint'; failed.missingMiniAnchor = step === 'missing-mini-anchor';
        await chart.webContents.executeJavaScript(`window.scopes.command('scope-minimize',{id:${JSON.stringify(id)}})`);
        await until(() => !api.getMini(id) && api.getLayout().windows[id].minimized === false, `${id} paint failure rollback`);
        if (!chart.isVisible()) failures.push(`${id} paint failure hid expanded Scope`);
        finish(id, failed, true);
      }
      const failedMeasure = start(id, chart, 'title-measurement-failure');
      const execute = chart.webContents.executeJavaScript.bind(chart.webContents);
      chart.webContents.executeJavaScript = (source, ...args) => source.includes('scale:devicePixelRatio') ? Promise.reject(new Error('Injected title measurement failure')) : execute(source, ...args);
      await chart.webContents.executeJavaScript(`window.scopes.command('scope-minimize',{id:${JSON.stringify(id)}}).then(()=>{},()=>{});`);
      chart.webContents.executeJavaScript = execute;
      if (!chart.isVisible() || api.getMini(id) || api.getLayout().windows[id].minimized) failures.push(`${id} title measurement failure changed visible Scope`);
      finish(id, failedMeasure, true);
      const invalidAnchor = start(id, chart, 'missing-title-anchor');
      await chart.webContents.executeJavaScript(`document.querySelector('[data-scope-icon="${id}"]').remove();window.scopes.command('scope-minimize',{id:${JSON.stringify(id)}}).then(()=>{},()=>{});`);
      await wait(80);
      if (!chart.isVisible() || api.getMini(id)) failures.push(`${id} missing title anchor hid chart or showed mini`);
      finish(id, invalidAnchor, true); chart.destroy();
    }
    const report = { status: failures.length ? 'failed' : 'ok', loadDelay, paintDelay, productionMainIpc: true, realElectronWindows: true, productionNativeWorker: true, checks, failures };
    const reportDirectory = path.resolve(arg('report-dir') || path.join(root, '.cache', 'scope-mini-handoff')); fs.mkdirSync(reportDirectory, { recursive: true });
    const reportFile = path.join(reportDirectory, `handoff-${arg('label') || 'current'}-${electron.screen.getPrimaryDisplay().scaleFactor}.json`); fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ status: report.status, report: reportFile, checks: checks.map(({ id, step, passed, blankEvents, paintCompleted }) => ({ id, step, passed, blankEvents, paintCompleted })), failures }));
    api.stopNative(); app.exit(failures.length ? 1 : 0);
  }).catch(error => { console.error(error.stack || error); api?.stopNative(); app.exit(1); });
}
