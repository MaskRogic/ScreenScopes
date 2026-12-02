'use strict';

// Small Node Buffers can be slices of an internal pool. A pooled backing
// ArrayBuffer cannot be transferred to a worker, while an owning view can be
// moved without copying the full capture on every frame.
function toTransferableBytes(value) {
  const view = value instanceof Uint8Array ? value : new Uint8Array(value);
  if (view.buffer instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) return view;
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy;
}

module.exports = { toTransferableBytes };
