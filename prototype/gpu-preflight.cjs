'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const electronPackage = path.dirname(require.resolve('electron'));
const dist = path.join(electronPackage, 'dist');
const reportPath = path.join(root, '.cache', 'verification', 'gpu-preflight.json');
const windowsRoot = [process.env.SystemRoot, process.env.WINDIR].find(dir => dir && path.isAbsolute(dir));
if (!windowsRoot) throw new Error('GPU preflight requires an absolute Windows system directory in SystemRoot or WINDIR.');
const system32 = path.join(windowsRoot, 'System32');

function sectionOffset(rva, sections) {
  const section = sections.find(item => rva >= item.virtualAddress && rva < item.virtualAddress + Math.max(item.virtualSize, item.rawSize));
  return section ? section.rawOffset + rva - section.virtualAddress : 0;
}

function peImports(file) {
  const bytes = fs.readFileSync(file);
  const pe = bytes.readUInt32LE(0x3c);
  if (bytes.toString('ascii', pe, pe + 4) !== 'PE\0\0') return [];
  const sectionCount = bytes.readUInt16LE(pe + 6);
  const optional = pe + 24;
  const magic = bytes.readUInt16LE(optional);
  const directory = optional + (magic === 0x20b ? 112 : 96);
  const importRva = bytes.readUInt32LE(directory + 8);
  const sectionTable = optional + bytes.readUInt16LE(pe + 20);
  const sections = [];
  for (let index = 0; index < sectionCount; index += 1) {
    const offset = sectionTable + index * 40;
    sections.push({
      virtualAddress: bytes.readUInt32LE(offset + 12),
      virtualSize: bytes.readUInt32LE(offset + 8),
      rawOffset: bytes.readUInt32LE(offset + 20),
      rawSize: bytes.readUInt32LE(offset + 16),
    });
  }
  const importOffset = sectionOffset(importRva, sections);
  const imports = [];
  for (let offset = importOffset; offset && offset + 20 <= bytes.length; offset += 20) {
    const nameRva = bytes.readUInt32LE(offset + 12);
    const lookupRva = bytes.readUInt32LE(offset);
    if (!nameRva && !lookupRva) break;
    const nameOffset = sectionOffset(nameRva, sections);
    let name = '';
    for (let cursor = nameOffset; bytes[cursor]; cursor += 1) name += String.fromCharCode(bytes[cursor]);
    if (name) imports.push(name);
  }
  return imports;
}

function fileState(file) {
  try {
    const stat = fs.statSync(file);
    return { path: file, exists: true, size: stat.size };
  } catch {
    return { path: file, exists: false };
  }
}

function findNvidiaPackages() {
  const store = path.join(system32, 'DriverStore', 'FileRepository');
  let names = [];
  try {
    names = fs.readdirSync(store).filter(name => {
      if (!name.startsWith('nv_dispi.inf_amd64_')) return false;
      try { return fs.statSync(path.join(store, name)).isDirectory(); } catch { return false; }
    });
  } catch { return []; }
  return names.map(name => {
    const directory = path.join(store, name);
    const inf = path.join(directory, 'nv_dispi.inf');
    let driverVersion = null;
    try {
      const match = fs.readFileSync(inf, 'utf8').match(/^DriverVer\s*=\s*(.+)$/mi);
      driverVersion = match?.[1]?.trim() || null;
    } catch { /* package may be incomplete */ }
    return { name, driverVersion, nvldumdx: fileState(path.join(directory, 'nvldumdx.dll')) };
  });
}

const runtimeNames = ['electron.exe', 'dxil.dll', 'dxcompiler.dll', 'd3dcompiler_47.dll', 'ffmpeg.dll', 'vk_swiftshader.dll', 'vulkan-1.dll'];
const runtime = runtimeNames.map(name => {
  const file = path.join(dist, name);
  let imports = [];
  try { imports = peImports(file); } catch { /* fileState records the missing runtime */ }
  return { name, ...fileState(file), imports };
});
const apiSetImports = [...new Set(runtime.flatMap(item => item.imports).filter(name => name.toLowerCase().startsWith('api-ms-win-')))].sort();
const apiSetFiles = apiSetImports.map(name => ({ name, dist: fileState(path.join(dist, name)), system32: fileState(path.join(system32, name)) }));
const report = {
  timestamp: new Date().toISOString(),
  electron: process.versions.electron || null,
  node: process.versions.node,
  dist,
  sandboxRequired: true,
  runtime,
  apiSetFiles,
  coreRuntime: ['ucrtbase.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'].map(name => fileState(path.join(system32, name))),
  nvidiaPackages: findNvidiaPackages(),
  relevantEnvironment: Object.fromEntries(['ELECTRON_RUN_AS_NODE', 'ELECTRON_ENABLE_LOGGING', 'ELECTRON_LOG_FILE', 'NODE_OPTIONS', 'CHROME_HEADLESS', 'ANGLE_DEFAULT_PLATFORM', 'LIBGL_ALWAYS_SOFTWARE'].map(name => [name, Boolean(process.env[name])])),
  interpretation: 'This is a dependency and driver-path preflight. It does not disable or bypass the Electron GPU sandbox and cannot claim sandbox success.',
};
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
