'use strict';

const MAX_JSON_HEADER_BYTES = 1024 * 1024;
const MAX_CAPTURE_BYTES = 512 * 1024 * 1024;
const DXGI_RECOVERY_CODES = new Set([
  'DXGI_ACCESS_LOST',
  'DXGI_DEVICE_REMOVED',
  'DXGI_DEVICE_RESET',
  'DXGI_DEVICE_HUNG',
]);

function createTransport(owner) {
  return { owner, closed: false, buffer: Buffer.alloc(0), binary: null };
}

function sameRect(left, right) {
  return Boolean(left && right)
    && left.x === right.x
    && left.y === right.y
    && left.width === right.width
    && left.height === right.height;
}

function canCommitDxgiInit({ token, generation, source, rect, initRect }) {
  return token === generation && source === 'screen' && sameRect(rect, initRect);
}

function isCurrentFrame(activeFrame, result) {
  return Boolean(activeFrame && result && result.frameId === activeFrame.id);
}

function shouldApplyCaptureFailure(token, generation) {
  return token === generation;
}

function isDxgiRecoveryError(error) {
  return Boolean(error && DXGI_RECOVERY_CODES.has(error.code));
}

function closeTransport(transport) {
  if (transport.closed) return false;
  transport.closed = true;
  transport.buffer = Buffer.alloc(0);
  transport.binary = null;
  return true;
}

function abortTransport(transport, message, { rejectPending, kill }) {
  if (!closeTransport(transport)) return false;
  rejectPending(message, transport.owner);
  try { kill(); } catch { /* process may already have exited */ }
  return true;
}

function validDxgiInit(result, entry) {
  const region = result.requestedRegion;
  const request = entry.request;
  const requestRight = request && request.x + request.width;
  const requestBottom = request && request.y + request.height;
  return result.status === 'ready'
    && result.backend === 'dxgi'
    && result.dpiAwareness === 'per-monitor-v2'
    && ['process', 'thread', 'already-effective'].includes(result.dpiScope)
    && result.physicalSizeVerified === true
    && Array.isArray(result.physicalOutputs)
    && result.physicalOutputs.length > 0
    && request && Number.isSafeInteger(request.x) && Number.isSafeInteger(request.y)
    && Number.isSafeInteger(request.width) && request.width > 0
    && Number.isSafeInteger(request.height) && request.height > 0
    && region && region.left === request.x && region.top === request.y
    && region.right === requestRight && region.bottom === requestBottom
    && region.width === request.width && region.height === request.height;
}

function validNativeResponse(entry, result) {
  if (Object.prototype.hasOwnProperty.call(result, 'error')) {
    return typeof result.error === 'string' && result.error.length > 0;
  }
  if (entry.op === 'capture') return false;
  if (entry.owner === 'dxgi' && entry.op === 'init') return validDxgiInit(result, entry);
  if (entry.owner === 'native' && entry.op === 'monitors') return Array.isArray(result.monitors);
  if (entry.owner === 'native' && entry.op === 'position') return result.success === true;
  return true;
}

function failTransport(transport, onProtocolFailure, message) {
  if (transport.closed) return false;
  onProtocolFailure(message);
  closeTransport(transport);
  return false;
}

// Stdout carries newline-delimited JSON headers. A validated binary header is
// followed by exactly byteLength raw bytes before the next header. Stream chunks
// can split either part or contain several parts, so keep parse state across reads.
function consumeTransport(transport, chunk, { pending, deliver, onProtocolFailure }) {
  if (transport.closed) return false;
  const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  if (bytes.length) transport.buffer = Buffer.concat([transport.buffer, bytes]);
  while (true) {
    if (transport.binary) {
      if (!transport.buffer.length) return true;
      const take = Math.min(transport.binary.remaining, transport.buffer.length);
      transport.binary.chunks.push(transport.buffer.subarray(0, take));
      transport.buffer = transport.buffer.subarray(take);
      transport.binary.remaining -= take;
      if (transport.binary.remaining > 0) return true;
      const result = { ...transport.binary.header, bytes: Buffer.concat(transport.binary.chunks) };
      transport.binary = null;
      deliver(result, transport.owner);
      continue;
    }

    const newline = transport.buffer.indexOf(10);
    if (newline < 0) {
      if (transport.buffer.length > MAX_JSON_HEADER_BYTES) return failTransport(transport, onProtocolFailure, 'JSON header exceeds size limit');
      return true;
    }
    if (newline > MAX_JSON_HEADER_BYTES) return failTransport(transport, onProtocolFailure, 'JSON header exceeds size limit');
    const line = transport.buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '');
    transport.buffer = transport.buffer.subarray(newline + 1);
    if (!line) continue;

    let result;
    try { result = JSON.parse(line); } catch (error) {
      return failTransport(transport, onProtocolFailure, `JSON parse failed: ${error.message}`);
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      return failTransport(transport, onProtocolFailure, 'response must be a JSON object');
    }
    const entry = pending.get(result.id);
    if (!entry || entry.owner !== transport.owner) {
      return failTransport(transport, onProtocolFailure, 'unknown request id or transport owner');
    }
    if (result.kind === 'binary') {
      if (entry.op !== 'capture'
        || !Number.isSafeInteger(result.byteLength)
        || result.byteLength < 0
        || result.byteLength > MAX_CAPTURE_BYTES
        || result.byteLength !== entry.expectedBytes
        || (entry.owner === 'dxgi' && typeof result.fresh !== 'boolean')) {
        return failTransport(transport, onProtocolFailure, 'binary response does not match capture request');
      }
      transport.binary = { header: result, remaining: result.byteLength, chunks: [] };
      if (result.byteLength === 0) {
        const header = transport.binary.header;
        transport.binary = null;
        deliver({ ...header, bytes: Buffer.alloc(0) }, transport.owner);
      }
    } else {
      if (!validNativeResponse(entry, result)) {
        return failTransport(transport, onProtocolFailure, 'response does not match requested operation');
      }
      deliver(result, transport.owner);
    }
  }
}

module.exports = {
  MAX_CAPTURE_BYTES,
  MAX_JSON_HEADER_BYTES,
  DXGI_RECOVERY_CODES,
  abortTransport,
  canCommitDxgiInit,
  closeTransport,
  consumeTransport,
  createTransport,
  isCurrentFrame,
  isDxgiRecoveryError,
  sameRect,
  shouldApplyCaptureFailure,
  validNativeResponse,
};
