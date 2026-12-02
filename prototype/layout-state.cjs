'use strict';

const WINDOW_IDS = Object.freeze(['panel', 'histogram', 'vectorscope', 'waveform']);
const CHART_WINDOW_IDS = Object.freeze(['histogram', 'vectorscope', 'waveform']);
const LAYOUT_MODES = Object.freeze({ COMBINED: 'combined', SPLIT: 'split' });
const LAYOUT_SCHEMA_VERSION = 1;
const DEFAULT_DOCK_ORDER = Object.freeze([...CHART_WINDOW_IDS]);
const DEFAULT_WINDOW_SIZES = Object.freeze({
  panel: Object.freeze({ width: 640, height: 500 }),
  histogram: Object.freeze({ width: 560, height: 360 }),
  vectorscope: Object.freeze({ width: 390, height: 470 }),
  waveform: Object.freeze({ width: 560, height: 360 }),
  compactPanel: Object.freeze({ width: 640, height: 184 }),
});

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function validBounds(bounds) {
  return Boolean(bounds)
    && Number.isSafeInteger(bounds.x) && Number.isSafeInteger(bounds.y)
    && Number.isSafeInteger(bounds.width) && bounds.width > 0
    && Number.isSafeInteger(bounds.height) && bounds.height > 0;
}

function intersectsWorkArea(bounds, workArea, minimumVisible = 48) {
  if (!validBounds(bounds) || !workArea) return false;
  const left = Math.max(bounds.x, workArea.x);
  const top = Math.max(bounds.y, workArea.y);
  const right = Math.min(bounds.x + bounds.width, workArea.x + workArea.width);
  const bottom = Math.min(bounds.y + bounds.height, workArea.y + workArea.height);
  return right - left >= minimumVisible && bottom - top >= minimumVisible;
}

function isOnScreen(bounds, displays, minimumVisible = 48) {
  return Array.isArray(displays) && displays.some(display => intersectsWorkArea(bounds, display.workArea || display.bounds, minimumVisible));
}

function fitBounds(bounds, workArea, minimumVisible = 48) {
  const width = Math.max(1, Math.min(bounds.width, workArea.width));
  const height = Math.max(1, Math.min(bounds.height, workArea.height));
  const x = Math.max(workArea.x - width + minimumVisible, Math.min(bounds.x, workArea.x + workArea.width - minimumVisible));
  const y = Math.max(workArea.y - height + minimumVisible, Math.min(bounds.y, workArea.y + workArea.height - minimumVisible));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function fallbackBounds(displays, fallback = { width: 640, height: 500 }) {
  const display = displays?.find(item => item.primary) || displays?.[0];
  const workArea = display?.workArea || display?.bounds;
  if (!workArea) throw new Error('没有可用显示器工作区');
  const width = Math.min(fallback.width, workArea.width);
  const height = Math.min(fallback.height, workArea.height);
  return { x: Math.round(workArea.x + (workArea.width - width) / 2), y: Math.round(workArea.y + (workArea.height - height) / 2), width, height };
}

function recoverWindowBounds(saved, displays, fallback, minimumVisible = 48) {
  if (!Array.isArray(displays) || displays.length === 0) throw new Error('没有可用显示器');
  if (validBounds(saved) && isOnScreen(saved, displays, minimumVisible)) return clone(saved);
  if (validBounds(fallback) && isOnScreen(fallback, displays, minimumVisible)) return clone(fallback);
  return fallbackBounds(displays, fallback);
}

function createLayout(input = {}) {
  const windows = {};
  for (const id of WINDOW_IDS) {
    const value = input.windows?.[id];
    if (value) {
      const chartInSplit = input.mode === LAYOUT_MODES.SPLIT && CHART_WINDOW_IDS.includes(id);
      const detached = value.detached === true || (chartInSplit && value.detached !== false && value.visible === true);
      windows[id] = {
        bounds: value.bounds ? { ...value.bounds } : null,
        miniBounds: value.miniBounds ? { ...value.miniBounds } : null,
        ...(id === 'panel' && (value.expandedBounds || value.bounds) ? { expandedBounds: { ...(value.expandedBounds || value.bounds) } } : {}),
        visible: chartInSplit ? detached : value.visible !== false,
        alwaysOnTop: value.alwaysOnTop !== false,
        minimized: value.minimized === true,
        detached,
      };
    }
  }
  const layout = {
    schemaVersion: LAYOUT_SCHEMA_VERSION,
    mode: input.mode || LAYOUT_MODES.COMBINED,
    windows,
    dock: { bounds: input.dock?.bounds ? { ...input.dock.bounds } : null, order: Array.isArray(input.dock?.order) ? [...input.dock.order] : [...DEFAULT_DOCK_ORDER] },
    selectionIndependent: true,
  };
  assertLayout(layout);
  return layout;
}

function applyLayoutMode(layout, mode) {
  if (!Object.values(LAYOUT_MODES).includes(mode)) throw new Error('布局模式无效');
  const next = deserializeLayout(layout);
  next.mode = mode;
  for (const id of WINDOW_IDS) {
    if (!next.windows[id]) next.windows[id] = { bounds: null, visible: false, alwaysOnTop: true, minimized: false, detached: false };
    if (mode === LAYOUT_MODES.COMBINED && CHART_WINDOW_IDS.includes(id)) {
      next.windows[id].detached = false;
      next.windows[id].minimized = false;
    }
    next.windows[id].visible = mode === LAYOUT_MODES.COMBINED
      ? id === 'panel'
      : id === 'panel' || (CHART_WINDOW_IDS.includes(id) && next.windows[id].detached === true);
  }
  return assertLayout(next);
}

function tileDetachedScopes(layout, workArea) {
  const next = deserializeLayout(layout);
  if (!workArea || !Number.isFinite(workArea.width) || !Number.isFinite(workArea.height)) return next;
  const ids = next.dock.order.filter(id => next.windows[id]?.detached === true);
  if (!ids.length) return next;
  const gap = 12;
  const columns = ids.length <= 1 ? 1 : workArea.width >= 3 * 320 + 2 * gap ? 3 : workArea.width >= 2 * 320 + gap ? 2 : 1;
  const rows = Math.ceil(ids.length / columns);
  const width = Math.max(120, Math.floor((workArea.width - gap * (columns - 1)) / columns));
  const height = Math.max(120, Math.floor((workArea.height - gap * (rows - 1)) / rows));
  ids.forEach((id, index) => {
    const column = index % columns, row = Math.floor(index / columns);
    next.windows[id].bounds = { x: Math.round(workArea.x + column * (width + gap)), y: Math.round(workArea.y + row * (height + gap)), width, height };
  });
  return assertLayout(next);
}

function applyLayoutAction(layout, action, workArea) {
  if (!['split-all', 'attach-all', 'tile'].includes(action)) throw new Error('布局动作无效');
  let next = deserializeLayout(layout);
  if (action === 'split-all') {
    next.mode = LAYOUT_MODES.SPLIT;
    for (const id of CHART_WINDOW_IDS) {
      const existing = next.windows[id] || { bounds: null, visible: false, alwaysOnTop: true, minimized: false, detached: false };
      next.windows[id] = { ...existing, detached: true, visible: true, minimized: false };
    }
    next.windows.panel = { ...(next.windows.panel || { bounds: null, visible: true, alwaysOnTop: true, minimized: false, detached: false }), visible: true };
  } else if (action === 'attach-all') {
    next.mode = LAYOUT_MODES.COMBINED;
    for (const id of CHART_WINDOW_IDS) if (next.windows[id]) next.windows[id] = { ...next.windows[id], detached: false, visible: false, minimized: false };
    next.windows.panel = { ...(next.windows.panel || { bounds: null, visible: true, alwaysOnTop: true, minimized: false, detached: false }), visible: true };
  } else next = tileDetachedScopes(next, workArea);
  return assertLayout(next);
}

function assertLayout(layout) {
  if (!layout || layout.schemaVersion !== LAYOUT_SCHEMA_VERSION || !Object.values(LAYOUT_MODES).includes(layout.mode)) throw new Error('布局 schema 无效');
  if (layout.selectionIndependent !== true) throw new Error('布局必须与选区独立保存');
  if (!layout.windows || typeof layout.windows !== 'object') throw new Error('布局窗口字段无效');
  for (const id of Object.keys(layout.windows)) {
    if (!WINDOW_IDS.includes(id)) throw new Error(`未知布局窗口: ${id}`);
    const window = layout.windows[id];
    if (window.bounds !== null && !validBounds(window.bounds)) throw new Error(`窗口边界无效: ${id}`);
    if (window.miniBounds !== null && window.miniBounds !== undefined && !validBounds(window.miniBounds)) throw new Error(`Scope 图标边界无效: ${id}`);
    if (id === 'panel' && window.expandedBounds !== undefined && !validBounds(window.expandedBounds)) throw new Error('主面板展开边界无效');
    if (typeof window.visible !== 'boolean' || typeof window.alwaysOnTop !== 'boolean') throw new Error(`窗口偏好无效: ${id}`);
    if (window.minimized !== undefined && typeof window.minimized !== 'boolean') throw new Error(`窗口最小化状态无效: ${id}`);
    if (window.detached !== undefined && typeof window.detached !== 'boolean') throw new Error(`窗口拆分状态无效: ${id}`);
  }
  if (!layout.dock || !Array.isArray(layout.dock.order) || layout.dock.order.length !== CHART_WINDOW_IDS.length
    || new Set(layout.dock.order).size !== CHART_WINDOW_IDS.length || layout.dock.order.some(id => !CHART_WINDOW_IDS.includes(id))) throw new Error('Scope 视口布局无效');
  if (layout.dock.bounds !== null && !validBounds(layout.dock.bounds)) throw new Error('Scope 容器边界无效');
  return layout;
}

function serializeLayout(layout) {
  assertLayout(layout);
  return `${JSON.stringify(clone(layout))}\n`;
}

function deserializeLayout(serialized) {
  let value = serialized;
  if (Buffer.isBuffer(value)) value = value.toString('utf8');
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new Error('布局 JSON 无效');
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('布局 JSON 无效');
  const result = clone(value);
  const hasDockState = Boolean(result.dock);
  result.dock = result.dock || { bounds: null, order: [...DEFAULT_DOCK_ORDER] };
  for (const id of WINDOW_IDS) {
    if (result.windows?.[id] && result.windows[id].detached === undefined) {
      result.windows[id].detached = hasDockState && result.mode === LAYOUT_MODES.SPLIT && CHART_WINDOW_IDS.includes(id) && result.windows[id].visible === true;
    }
    if (result.windows?.[id] && result.windows[id].minimized === undefined) result.windows[id].minimized = false;
    if (id === 'panel' && result.windows?.[id] && result.windows[id].expandedBounds === undefined && result.windows[id].bounds) {
      result.windows[id].expandedBounds = { ...result.windows[id].bounds };
    }
  }
  return assertLayout(result);
}

// Startup policy is deliberately separate from deserialization: importing a
// user's layout and resizing during a session retain their chosen dimensions.
function normalizeStartupWindowSizes(layout) {
  const result = deserializeLayout(layout);
  for (const id of WINDOW_IDS) {
    const window = result.windows[id];
    if (!window) continue;
    if (window.bounds) window.bounds = { ...window.bounds, ...DEFAULT_WINDOW_SIZES[id] };
    if (id === 'panel' && window.expandedBounds) window.expandedBounds = { ...window.expandedBounds, ...DEFAULT_WINDOW_SIZES.panel };
  }
  return result;
}

function recoverLayout(layout, displays, fallbackByWindow = {}) {
  const source = deserializeLayout(layout);
  const windows = {};
  for (const id of WINDOW_IDS) {
    const saved = source.windows[id];
    if (!saved) continue;
    const fallback = fallbackByWindow[id];
    windows[id] = {
      ...saved,
      bounds: saved.bounds === null
        ? (validBounds(fallback) ? recoverWindowBounds(fallback, displays) : null)
        : recoverWindowBounds(saved.bounds, displays, fallback),
      ...(id === 'panel' && saved.expandedBounds ? { expandedBounds: recoverWindowBounds(saved.expandedBounds, displays, fallback) } : {}),
    };
  }
  return { ...source, windows };
}

module.exports = {
  LAYOUT_SCHEMA_VERSION,
  WINDOW_IDS,
  CHART_WINDOW_IDS,
  DEFAULT_DOCK_ORDER,
  DEFAULT_WINDOW_SIZES,
  LAYOUT_MODES,
  applyLayoutMode,
  applyLayoutAction,
  assertLayout,
  createLayout,
  deserializeLayout,
  normalizeStartupWindowSizes,
  fallbackBounds,
  intersectsWorkArea,
  isOnScreen,
  recoverLayout,
  recoverWindowBounds,
  serializeLayout,
  tileDetachedScopes,
};
