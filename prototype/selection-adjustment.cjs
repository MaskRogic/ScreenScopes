'use strict';

// Selection edits stay in physical desktop coordinates. This module is kept
// pixel-free so command validation and boundary behavior can be regression
// tested without starting Electron.
const FIELDS = Object.freeze(['x', 'y', 'width', 'height']);

function isSafeInteger(value) {
  return Number.isSafeInteger(value);
}

function validRect(rect) {
  return Boolean(rect)
    && FIELDS.every(field => isSafeInteger(rect[field]))
    && rect.width > 0
    && rect.height > 0;
}

function virtualBounds(monitors) {
  const valid = Array.isArray(monitors)
    ? monitors.filter(monitor => monitor && isSafeInteger(monitor.x) && isSafeInteger(monitor.y)
      && isSafeInteger(monitor.width) && monitor.width > 0
      && isSafeInteger(monitor.height) && monitor.height > 0)
    : [];
  if (!valid.length) return null;
  const left = Math.min(...valid.map(monitor => monitor.x));
  const top = Math.min(...valid.map(monitor => monitor.y));
  const right = Math.max(...valid.map(monitor => monitor.x + monitor.width));
  const bottom = Math.max(...valid.map(monitor => monitor.y + monitor.height));
  return { left, top, right, bottom };
}

function clamp(value, lower, upper) {
  return Math.max(lower, Math.min(upper, value));
}

function normalizeSelectionRect(rect, monitors = []) {
  if (!validRect(rect)) throw new Error('选区必须是正整数尺寸');
  const bounds = virtualBounds(monitors);
  if (!bounds) return { ...rect };
  const maxWidth = bounds.right - bounds.left;
  const maxHeight = bounds.bottom - bounds.top;
  const width = Math.min(rect.width, maxWidth);
  const height = Math.min(rect.height, maxHeight);
  const x = clamp(rect.x, bounds.left, bounds.right - width);
  const y = clamp(rect.y, bounds.top, bounds.bottom - height);
  return { x, y, width, height };
}

function adjustSelectionRect(current, requested, monitors = []) {
  if (!validRect(current)) throw new Error('当前选区无效');
  if (!requested || typeof requested !== 'object' || Array.isArray(requested)) throw new Error('选区调整参数无效');
  const next = { ...current };
  for (const field of FIELDS) {
    if (requested[field] === undefined) continue;
    if (!isSafeInteger(requested[field])) throw new Error(`选区 ${field} 必须是整数`);
    next[field] = requested[field];
  }
  return normalizeSelectionRect(next, monitors);
}

function sameRect(left, right) {
  return validRect(left) && validRect(right) && FIELDS.every(field => left[field] === right[field]);
}

module.exports = { FIELDS, adjustSelectionRect, normalizeSelectionRect, sameRect, validRect, virtualBounds };
