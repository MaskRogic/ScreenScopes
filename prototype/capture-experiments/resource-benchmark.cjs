'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const nodePath = process.execPath;
const electron = require('electron');
delete process.env.ELECTRON_RUN_AS_NODE;
const duration = Math.max(1, Number((process.argv.find(arg => arg.startsWith('--duration=')) || '--duration=60').slice(11)) || 60);
const interval = Math.max(1, Math.min(60, Number((process.argv.find(arg => arg.startsWith('--interval=')) || '--interval=1').slice(11)) || 1));
const backend = (process.argv.find(arg => arg.startsWith('--backend=')) || '--backend=dxgi').slice(10);
const rates = process.argv.filter(arg => arg.startsWith('--rate=')).map(arg => Number(arg.slice(7))).filter(Number.isFinite);
const selectedRates = rates.length ? rates : [2, 1];
const unrealPid = Math.max(0, Number((process.argv.find(arg => arg.startsWith('--unreal-pid=')) || '--unreal-pid=0').slice(13)) || 0);
const outputDir = path.resolve(root, '.cache', 'verification');
const powershell = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';

function waitForExit(child) {
  return new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
}
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}
async function runRate(rate) {
  const stamp = `resource-r${rate}`;
  const resourcePath = path.join(outputDir, `${stamp}.json`);
  const performancePath = path.join(outputDir, `${stamp}-performance.json`);
  fs.mkdirSync(outputDir, { recursive: true });
  try { fs.unlinkSync(resourcePath); } catch { }
  try { fs.unlinkSync(performancePath); } catch { }
  try { fs.unlinkSync(path.join(outputDir, 'performance.json')); } catch { }
  const args = [path.join(root, 'prototype', 'main.cjs'), '--backend=' + backend, '--benchmark', '--acceptance', '--duration=' + duration, '--rate=' + rate, '--show'];
  if (unrealPid > 0) args.push('--ue-pid=' + unrealPid);
  const child = spawn(electron, args, { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  child.stdout.on('data', () => {});
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  const samplerArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'prototype', 'capture-experiments', 'resource-sample.ps1'), '-TargetPid', String(child.pid), '-DurationSec', String(duration), '-IntervalSec', String(interval), '-IncludeDescendants'];
  if (unrealPid > 0) samplerArgs.push('-UnrealPid', String(unrealPid));
  samplerArgs.push('-OutputPath', resourcePath);
  const sampler = spawn(powershell, samplerArgs, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let samplerStderr = '';
  sampler.stderr.on('data', chunk => { samplerStderr += String(chunk); });
  const [electronExit, samplerExit] = await Promise.all([waitForExit(child), waitForExit(sampler)]);
  const genericPerformance = path.join(outputDir, 'performance.json');
  let performance = readJson(genericPerformance);
  if (performance) fs.writeFileSync(performancePath, JSON.stringify(performance, null, 2));
  const resources = readJson(resourcePath);
  const report = {
    status: resources && performance ? 'ok' : 'incomplete',
    timestamp: new Date().toISOString(),
    backend, rate, durationSec: duration, intervalSec: interval, unrealPid,
    performancePath: performance ? path.relative(root, performancePath) : null,
    resourcePath: resources ? path.relative(root, resourcePath) : null,
    performance,
    resources,
    electronExit, samplerExit,
    stderr: stderr.trim() || null,
    samplerStderr: samplerStderr.trim() || null,
    pixelsPersisted: false,
  };
  fs.writeFileSync(path.join(outputDir, `${stamp}-combined.json`), JSON.stringify(report, null, 2));
  console.log(`RESOURCE_BENCHMARK ${JSON.stringify({ rate, status: report.status, performancePath: report.performancePath, resourcePath: report.resourcePath, electronExit, samplerExit })}`);
  if (report.status !== 'ok') throw new Error(`资源测量 ${rate} Hz 未生成完整报告`);
  return report;
}

(async () => {
  const reports = [];
  for (const rate of selectedRates) reports.push(await runRate(rate));
  console.log(JSON.stringify({ status: 'ok', rates: reports.map(report => report.rate), reports: reports.map(report => ({ rate: report.rate, combined: `.cache/verification/resource-r${report.rate}-combined.json` })), pixelsPersisted: false }, null, 2));
})().catch(error => { console.error(`RESOURCE_BENCHMARK_ERROR ${error.message}`); process.exitCode = 1; });
