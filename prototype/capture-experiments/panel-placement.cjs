'use strict';

function containsPoint(rect, point) {
  return Boolean(rect && point)
    && point.x >= rect.x && point.x < rect.x + rect.width
    && point.y >= rect.y && point.y < rect.y + rect.height;
}

function choosePanelBounds(displays, captureRect, size = { width: 1070, height: 860 }) {
  if (!Array.isArray(displays) || displays.length === 0) throw new Error('没有可用显示器用于放置原型面板');
  const primary = displays.find(display => display.primary) || displays[0];
  const target = captureRect
    ? (displays.find(display => !containsPoint(captureRect, display.physicalCenter)) || primary)
    : primary;
  const workArea = target.workArea || target.bounds;
  if (!workArea || !Number.isFinite(workArea.x) || !Number.isFinite(workArea.y)) throw new Error('显示器工作区无效');
  const width = Math.max(1, Math.min(size.width, workArea.width));
  const height = Math.max(1, Math.min(size.height, workArea.height));
  return {
    displayId: target.id,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

module.exports = { choosePanelBounds, containsPoint };
