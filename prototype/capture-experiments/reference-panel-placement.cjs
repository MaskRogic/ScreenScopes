'use strict';

function intersectionArea(a, b) {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
}

function isCoveredByWorkAreas(rect, workAreas) {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const relevant = workAreas.filter(area => area
    && area.x < right && area.x + area.width > rect.x
    && area.y < bottom && area.y + area.height > rect.y);
  const yEdges = new Set([rect.y, bottom]);
  for (const area of relevant) {
    yEdges.add(Math.max(rect.y, area.y));
    yEdges.add(Math.min(bottom, area.y + area.height));
  }
  const edges = [...yEdges].sort((a, b) => a - b);
  for (let index = 0; index < edges.length - 1; index += 1) {
    const top = edges[index];
    const end = edges[index + 1];
    if (end <= top) continue;
    const middle = (top + end) / 2;
    const intervals = relevant
      .filter(area => area.y <= middle && area.y + area.height >= middle)
      .map(area => [Math.max(rect.x, area.x), Math.min(right, area.x + area.width)])
      .sort((a, b) => a[0] - b[0]);
    let coveredTo = rect.x;
    for (const [start, finish] of intervals) {
      if (start > coveredTo) break;
      coveredTo = Math.max(coveredTo, finish);
      if (coveredTo >= right) break;
    }
    if (coveredTo < right) return false;
  }
  return true;
}

function chooseReferencePanelBounds(mainBounds, displays, options = {}) {
  const width = options.width || 360;
  const minWidth = options.minWidth || 280;
  const minHeight = options.minHeight || 220;
  const gap = options.gap ?? 8;
  if (!mainBounds || !Array.isArray(displays) || displays.length === 0) return { ok: false, reason: 'no-display' };

  const mainDisplayIndex = displays
    .map((item, index) => ({ index, area: intersectionArea(mainBounds, item.workArea || item.bounds) }))
    .sort((a, b) => b.area - a.area || a.index - b.index)[0].index;
  const anchorDisplay = displays[mainDisplayIndex];
  const workAreas = displays.map(item => item.workArea || item.bounds).filter(Boolean);
  if (options.mode === 'floating') {
    const item = displays[mainDisplayIndex];
    const area = item.workArea || item.bounds;
    const topInset = options.topInset ?? 80;
    const bottomInset = options.bottomInset ?? 8;
    const panelWidth = Math.min(width, area.width - gap * 2);
    const y = Math.max(area.y, mainBounds.y + topInset);
    const availableHeight = Math.min(mainBounds.y + mainBounds.height - y - bottomInset, area.y + area.height - y - bottomInset);
    const panelHeight = Math.min(availableHeight, options.height || availableHeight);
    if (panelWidth < minWidth || panelHeight < minHeight) return { ok: false, reason: 'panel-too-small' };
    const x = Math.min(mainBounds.x + mainBounds.width - gap - panelWidth, area.x + area.width - gap - panelWidth);
    const rect = { x, y, width: panelWidth, height: panelHeight };
    if (x < area.x + gap || !isCoveredByWorkAreas(rect, [area])) return { ok: false, reason: 'no-adjacent-space' };
    return { ok: true, displayId: item.id, bounds: { x: Math.round(x), y: Math.round(y), width: panelWidth, height: panelHeight } };
  }
  let dimensionsFailed = false;
  const candidates = (side, item) => {
    const workArea = item.workArea || item.bounds;
    if (!workArea || width < minWidth || workArea.height < minHeight) { dimensionsFailed = true; return []; }
    const panelWidth = width;
    const panelHeight = Math.min(Math.max(minHeight, mainBounds.height), workArea.height);
    if (panelWidth < minWidth || panelHeight < minHeight) { dimensionsFailed = true; return []; }
    const desiredX = side === 'right' ? mainBounds.x + mainBounds.width + gap : mainBounds.x - gap - panelWidth;
    const x = desiredX;
    const y = Math.max(workArea.y, Math.min(mainBounds.y, workArea.y + workArea.height - panelHeight));
    const bounds = { x, y, width: panelWidth, height: panelHeight };
    if (!isCoveredByWorkAreas(bounds, workAreas)) return [];
    const displayId = displays
      .map((display, index) => ({ display, index, area: intersectionArea(bounds, display.workArea || display.bounds) }))
      .sort((a, b) => b.area - a.area || a.index - b.index)[0].display.id;
    return [{ ok: true, displayId, bounds: { x: Math.round(x), y: Math.round(y), width: panelWidth, height: panelHeight }, distance: Math.abs(x - desiredX) }];
  };
  for (const side of ['right', 'left']) {
    const options = candidates(side, anchorDisplay);
    if (options.length) {
      options.sort((a, b) => a.distance - b.distance);
      const { distance: _distance, ...result } = options[0];
      return result;
    }
  }
  if (dimensionsFailed) return { ok: false, reason: 'panel-too-small' };
  return { ok: false, reason: 'no-adjacent-space' };
}

module.exports = { chooseReferencePanelBounds };
