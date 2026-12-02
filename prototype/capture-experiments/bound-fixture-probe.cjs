'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

async function run() {
  const args = process.argv.slice(2);
  const noSandbox = args.includes('--no-sandbox');
  const fullDisplay = args.includes('--full-display');
  const fixturePatternArg = args.find(arg => arg.startsWith('--fixture-pattern='));
  const fixturePattern = fixturePatternArg ? fixturePatternArg.slice('--fixture-pattern='.length) : 'complex';
  if (!['complex', 'gradient', 'flat-gray', 'flat-red', 'flat-green', 'flat-blue'].includes(fixturePattern)) throw new Error('invalid --fixture-pattern');
  const positionalArgs = args.filter(arg => arg !== '--no-sandbox' && arg !== '--full-display' && !arg.startsWith('--fixture-pattern='));
  const displayIndex = positionalArgs[0];
  if (!/^\d+$/.test(displayIndex || '')) throw new Error('provide explicit Electron display index');
  const fixtureWidth = Number(positionalArgs[1] || (fullDisplay ? 0 : 512));
  const fixtureHeight = Number(positionalArgs[2] || (fullDisplay ? 0 : 320));
  if (!fullDisplay && (!Number.isInteger(fixtureWidth) || !Number.isInteger(fixtureHeight) || fixtureWidth < 1 || fixtureHeight < 1)) throw new Error('invalid fixture dimensions');
  const fixtureArgs = [path.join(__dirname, 'hold-pixel-fixture.cjs'),
    `--display-index=${displayIndex}`, '--duration=15'];
  if (fullDisplay) fixtureArgs.push('--full-display');
  else fixtureArgs.push(`--fixture-width=${fixtureWidth}`, `--fixture-height=${fixtureHeight}`);
  if (fixturePattern !== 'complex') fixtureArgs.push(`--fixture-pattern=${fixturePattern}`);
  if (noSandbox) fixtureArgs.push('--no-sandbox');
  const fixture = spawn(process.execPath, fixtureArgs, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', stderr = '', closed = false;
  fixture.stdout.setEncoding('utf8'); fixture.stderr.setEncoding('utf8');
  fixture.stderr.on('data', chunk => { stderr += chunk; });
  const fixtureDone = new Promise(resolve => fixture.on('close', (code, signal) => { closed = true; resolve({ code, signal }); }));
  try {
  const geometry = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(childOutputError('fixture readiness timed out', { code: null, signal: 'timeout' }, output, stderr)), 60000);
    fixture.on('error', error => {
      clearTimeout(timer);
      reject(childOutputError(`fixture spawn failed: ${error.message}`, { code: null, signal: null }, output, stderr));
    });
    fixture.on('close', (code, signal) => {
      clearTimeout(timer);
      reject(childOutputError('fixture closed before readiness', { code, signal }, output, stderr));
    });
    fixture.stdout.on('data', chunk => {
      output += chunk;
      try { const report = parseJsonDocument(output); clearTimeout(timer); resolve(report); } catch { /* wait for complete JSON */ }
    });
  });
  if (closed || !geometry.fixtureWindow.physicalOffsetVerified || geometry.clientPhysicalSizeVerified !== true) {
    throw new Error(`fixture not live and physically bounded: ${JSON.stringify({
      closed,
      physicalOffsetVerified: geometry.fixtureWindow?.physicalOffsetVerified,
      clientPhysicalSizeVerified: geometry.clientPhysicalSizeVerified,
      clientPhysicalSurplus: geometry.fixtureWindow?.clientPhysicalSurplus,
    })}`);
  }
  const offset = geometry.fixtureWindow.physicalOffset;
  const actualFixtureWidth = geometry.fixture.width;
  const actualFixtureHeight = geometry.fixture.height;
  const probe = spawn(process.execPath, [path.join(__dirname, 'native-pixel-probe.cjs'), '--capture', '--readback-meta',
    '--output-device-name', geometry.fixtureWindow.outputDeviceName, '--timeout-ms', '3000',
    '--region', String(offset.x), String(offset.y), String(actualFixtureWidth), String(actualFixtureHeight),
    '--fixture-offset', String(offset.x), String(offset.y), '--fixture-size', String(actualFixtureWidth), String(actualFixtureHeight), '--compare-fixture', '--diagnose-fixture-offsets', ...(fixturePattern !== 'complex' ? ['--fixture-pattern', fixturePattern] : [])],
  { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let probeOutput = '', probeStderr = '', probeTimedOut = false;
  const probeTimer = setTimeout(() => { probeTimedOut = true; probe.kill(); }, 65000);
  probe.stdout.setEncoding('utf8'); probe.stdout.on('data', chunk => { probeOutput += chunk; });
  probe.stderr.setEncoding('utf8'); probe.stderr.on('data', chunk => { probeStderr += chunk; });
  let probeExit;
  try {
    probeExit = await new Promise((resolve, reject) => {
      probe.on('error', error => reject(childOutputError(`native-pixel-probe spawn failed: ${error.message}`, { code: null, signal: null }, probeOutput, probeStderr)));
      probe.on('close', (code, signal) => resolve({ code, signal }));
    });
  } finally { clearTimeout(probeTimer); }
  const destination = path.resolve('.cache', 'verification', `bound-fixture-display-${displayIndex}.json`);
  let probeReport;
  try {
    probeReport = parseChildJson('native-pixel-probe', probeOutput, probeStderr, {
      ...probeExit,
      timedOut: probeTimedOut,
    });
  } catch (error) {
    writeJsonArtifact(`${destination}.failure.json`, {
      status: 'unavailable',
      error: error.message,
      probeExitCode: probeExit.code,
      probeSignal: probeExit.signal,
      probeTimedOut,
      probeStdout: probeOutput,
      probeStderr,
      pixelsPersisted: false,
      sandboxMode: noSandbox ? 'no-sandbox' : 'sandbox',
    });
    throw error;
  }
  const report = probeReport.value;
  const fixtureAliveAfterReadback = !closed;
  const aggregate = {
    fixtureGeometry: geometry,
    fixtureAliveAfterReadback,
    probeExitCode: probeExit.code,
    probeSignal: probeExit.signal,
    probeTimedOut,
    probeOutputSource: probeReport.source,
    probeStdout: probeOutput,
    probeStderr,
    probe: report,
    pixelsPersisted: false,
    sandboxMode: noSandbox ? 'no-sandbox' : 'sandbox',
    fullDisplay,
  };
  writeJsonArtifact(destination, aggregate);
  console.log(JSON.stringify({ status: report.status, deviceName: report.output?.deviceName,
    fixtureAliveAfterReadback, fixturePassed: report.fixturePassed, comparison: report.fixtureComparison, reportFile: destination }, null, 2));
  const fixtureExit = await fixtureDone;
  process.exitCode = fixtureExit.code === 0 && fixtureAliveAfterReadback && report.fixturePassed
    && report.cleanup?.temporaryBuildRemoved === true ? 0 : 1;
  } finally {
    // Await the runner's own bounded shutdown so the Electron child is not orphaned.
    if (!closed) await fixtureDone;
  }
}

function childOutputError(label, exit, stdout, stderr) {
  const error = new Error(`${label} (exit=${exit.code}, signal=${exit.signal || 'none'})\nstdout:\n${stdout || '<empty>'}\nstderr:\n${stderr || '<empty>'}`);
  error.child = { ...exit, stdout, stderr };
  return error;
}

function writeJsonArtifact(destination, value) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, JSON.stringify(value, null, 2));
}

function parseChildJson(label, stdout, stderr, exit) {
  const candidates = [['stdout', stdout], ['stderr', stderr]];
  const parseErrors = [];
  for (const [source, text] of candidates) {
    if (!text || !text.trim()) continue;
    try {
      return { value: parseJsonDocument(text), source };
    } catch (error) {
      parseErrors.push(`${source}: ${error.message}`);
    }
  }
  const error = childOutputError(`${label} returned no valid JSON (${parseErrors.join('; ') || 'both streams empty'}, timedOut=${exit.timedOut})`, exit, stdout, stderr);
  error.parseErrors = parseErrors;
  throw error;
}

function parseJsonDocument(text) {
  const trimmed = text.trim();
  try { return JSON.parse(trimmed); } catch (firstError) {
    // Child wrappers occasionally prefix diagnostics. Find a complete JSON value
    // without discarding the original stream, which remains in the aggregate.
    for (let start = 0; start < trimmed.length; start += 1) {
      if (trimmed[start] !== '{' && trimmed[start] !== '[') continue;
      const end = findJsonEnd(trimmed, start);
      if (end < 0) continue;
      try { return JSON.parse(trimmed.slice(start, end)); } catch { /* try the next candidate */ }
    }
    throw firstError;
  }
}

function findJsonEnd(text, start) {
  const stack = [];
  let quoted = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') { quoted = true; continue; }
    if (character === '{' || character === '[') stack.push(character);
    else if (character === '}' || character === ']') {
      const opening = stack.pop();
      if ((character === '}' && opening !== '{') || (character === ']' && opening !== '[')) return -1;
      if (!stack.length) return index + 1;
    }
  }
  return -1;
}

if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { childOutputError, findJsonEnd, parseChildJson, parseJsonDocument };
