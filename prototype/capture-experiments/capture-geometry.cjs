'use strict';

// Physical desktop rectangles are half-open: left/top inclusive, right/bottom exclusive.
// Keep this calculation shared by the capture paths and their offline boundary regression.
function intersectSegments(rect, monitors) {
  assertRect(rect, 'capture rectangle');
  if (!Array.isArray(monitors)) throw new TypeError('monitors must be an array');
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  if (!Number.isSafeInteger(right) || !Number.isSafeInteger(bottom)) throw new RangeError('capture rectangle exceeds safe integer range');
  return monitors.map((monitor, index) => {
    assertRect(monitor, `monitor ${index}`);
    const left = Math.max(rect.x, monitor.x);
    const top = Math.max(rect.y, monitor.y);
    const intersectionRight = Math.min(right, monitor.x + monitor.width);
    const intersectionBottom = Math.min(bottom, monitor.y + monitor.height);
    if (intersectionRight <= left || intersectionBottom <= top) return null;
    return {
      x: left - rect.x,
      y: top - rect.y,
      width: intersectionRight - left,
      height: intersectionBottom - top,
      device: monitor.device,
    };
  }).filter(Boolean);
}

function assertRect(rect, label) {
  if (!rect || !Number.isSafeInteger(rect.x) || !Number.isSafeInteger(rect.y)
    || !Number.isSafeInteger(rect.width) || rect.width < 1
    || !Number.isSafeInteger(rect.height) || rect.height < 1) {
    throw new RangeError(`${label} must have safe integer x/y and positive width/height`);
  }
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  if (!Number.isSafeInteger(right) || !Number.isSafeInteger(bottom)) throw new RangeError(`${label} exceeds safe integer range`);
}

module.exports = { assertRect, intersectSegments };
