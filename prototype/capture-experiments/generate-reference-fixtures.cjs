'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const width = 1024;
const height = 576;
const output = path.resolve(__dirname, '..', '..', 'Assets', 'ReferenceFixtures');

function chunk(type, data) {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([name, data])) >>> 0);
  return Buffer.concat([size, name, data, crc]);
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function png(pixels) {
  const rows = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    rows[y * (1 + width * 4)] = 0;
    Buffer.from(pixels.subarray(y * width * 4, (y + 1) * width * 4)).copy(rows, y * (1 + width * 4) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function image(fill) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 4;
    const [r, g, b] = fill(x, y);
    pixels[offset] = r; pixels[offset + 1] = g; pixels[offset + 2] = b; pixels[offset + 3] = 255;
  }
  return png(pixels);
}
function clamp(value) { return Math.max(0, Math.min(255, Math.round(value))); }
function hsv(h, s, v) {
  const c = v * s, h6 = ((h % 360) + 360) % 360 / 60, x = c * (1 - Math.abs(h6 % 2 - 1)), m = v - c;
  const rgb = h6 < 1 ? [c, x, 0] : h6 < 2 ? [x, c, 0] : h6 < 3 ? [0, c, x] : h6 < 4 ? [0, x, c] : h6 < 5 ? [x, 0, c] : [c, 0, x];
  return rgb.map(value => clamp((value + m) * 255));
}
function drawRect(fill, x0, y0, x1, y1, color) {
  for (let y = Math.max(0, y0); y < Math.min(height, y1); y += 1) for (let x = Math.max(0, x0); x < Math.min(width, x1); x += 1) fill[x + ',' + y] = color;
}
function rasterMap(map, fallback = [0, 0, 0]) { return (x, y) => map[x + ',' + y] || fallback; }

const fixtures = [
  { file: '01-flat-red.png', purpose: '纯红：直方图单桶、vectorscope 红轴', fill: () => [255, 0, 0] },
  { file: '02-flat-blue.png', purpose: '纯蓝：直方图单桶、vectorscope 蓝轴', fill: () => [0, 0, 255] },
  { file: '03-neutral-gray.png', purpose: '中性灰阶：亮度桶和 vectorscope 中心', fill: (x) => { const band = Math.floor(x / (width / 8)); const value = [0, 32, 64, 96, 128, 160, 224, 255][band]; return [value, value, value]; } },
  { file: '04-luma-ramp.png', purpose: '水平亮度渐变：波形高度与亮度定义', fill: (x) => { const value = clamp(x / (width - 1) * 255); return [value, value, value]; } },
  { file: '05-rgb-bars.png', purpose: '八色垂直色条：RGB 直方图和色相轴', fill: (x) => [[255,255,255], [255,255,0], [0,255,255], [0,255,0], [255,0,255], [255,0,0], [0,0,255], [0,0,0]][Math.min(7, Math.floor(x / (width / 8)))] },
  { file: '06-hue-saturation.png', purpose: '色相/饱和度网格：vectorscope 角度和半径', fill: (x, y) => { const hue = x / width * 360; const saturation = 0.1 + (y / (height - 1)) * 0.9; return hsv(hue, saturation, 1); } },
  { file: '07-waveform-position.png', purpose: '横向位置：左中右亮度条和细线位置', fill: (x, y) => { const section = Math.floor(x / (width / 4)); const value = [32, 96, 160, 224][section]; const fine = ((x % 64) < 2 || (y % 48) < 2) ? 255 : value; return [fine, fine, fine]; } },
  { file: '08-complex-fixture.png', purpose: '综合：渐变、RGB 色块、灰阶、细线和高饱和色', fill: (x, y) => {
    if (y < 180) return [clamp(x / width * 255), clamp(y / 180 * 255), clamp((1 - x / width) * 255)];
    if (y < 360) { const block = Math.floor(x / (width / 8)); return [[255,0,0],[0,255,0],[0,0,255],[255,255,0],[0,255,255],[255,0,255],[128,128,128],[255,255,255]][block]; }
    const value = clamp((x + y - 360) / (width + height - 360) * 255); const line = (x % 32 < 2 || y % 32 < 2) ? 255 : value; return [line, clamp(value * 0.8), clamp(255 - value * 0.6)];
  } },
];

fs.mkdirSync(output, { recursive: true });
for (const fixture of fixtures) fs.writeFileSync(path.join(output, fixture.file), image(fixture.fill));
const manifest = { schemaVersion: 1, width, height, alpha: 'opaque', generatedAt: new Date().toISOString(), fixtures };
fs.writeFileSync(path.join(output, 'README.json'), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ status: 'ok', output, width, height, count: fixtures.length, manifest: path.join(output, 'README.json'), pixelsPersisted: false }, null, 2));
