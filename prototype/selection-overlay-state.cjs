'use strict';

function monitorKey(monitor) {
  if (!monitor) return null;
  return monitor.device || `${monitor.x},${monitor.y},${monitor.width},${monitor.height}`;
}

function sameRect(left, right) {
  return Boolean(left && right)
    && left.x === right.x && left.y === right.y
    && left.width === right.width && left.height === right.height;
}

function presentOverlay({ monitor, activeMonitor, rect, selecting }) {
  const active = Boolean(selecting && monitorKey(monitor) && monitorKey(monitor) === monitorKey(activeMonitor));
  const fullScreenSelection = Boolean(active && sameRect(rect, monitor));
  return {
    dim: Boolean(selecting && !active),
    active,
    fullScreenSelection,
  };
}

module.exports = { monitorKey, presentOverlay, sameRect };
