'use strict';

function physicalAnchor(clientOrigin, local, scale) {
  const values = [clientOrigin?.x, clientOrigin?.y, local?.x, local?.y, scale].map(Number);
  if (!values.every(Number.isFinite) || values[4] <= 0) return null;
  return { x: values[0] + values[2] * values[4], y: values[1] + values[3] * values[4] };
}

function residualForAnchor(anchor, actualAnchor, scale = 1) {
  const x = (Number(anchor?.x) - Number(actualAnchor?.x)) / scale;
  const y = (Number(anchor?.y) - Number(actualAnchor?.y)) / scale;
  return Number.isFinite(x) && Number.isFinite(y) && scale > 0 ? { x, y } : null;
}

module.exports = { physicalAnchor, residualForAnchor };
