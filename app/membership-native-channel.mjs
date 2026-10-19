/** Private launch-pipe transport. Possessing a stream does not authenticate a Host. */
import { TextDecoder } from 'node:util';
import { credentialRequestFields } from './credential-os-store.mjs';

const MAX_FRAME = 196608;
const DEADLINE_MS = 60000;
const unavailable = () => new Error('MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE');
const fields = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const identifier = value => Number.isSafeInteger(value) && value > 0;
const base64Field = value => typeof value === 'string' && value.length <= 43692;
const requestFields = value => credentialRequestFields(value) || (fields(value, ['op']) && value.op === 'read')
  || (fields(value, ['op', 'expectedBase64', 'nextBase64']) && value.op === 'cas'
    && (value.expectedBase64 === null || base64Field(value.expectedBase64)) && base64Field(value.nextBase64));
const requestFrame = value => fields(value, ['id', 'request']) && identifier(value.id) && requestFields(value.request);
const replyFrame = value => fields(value, ['id', 'reply']) && identifier(value.id)
  && fields(value.reply, ['exitCode', 'stdout']) && [0, 1].includes(value.reply.exitCode)
  && typeof value.reply.stdout === 'string' && Buffer.byteLength(value.reply.stdout) <= 131072;

// Bound each frame before joining bytes; a chunk may contain several complete frames.
function receiveFrames(input, accept, lost) {
  let pending = Buffer.alloc(0), active = true;
  const stop = () => {
    active = false;
    pending.fill(0); pending = Buffer.alloc(0);
    input.off('data', data); input.off('end', lost); input.off('close', lost);
    input.pause();
    // Retain the sanitized error listener until close: destroy/write errors can be queued.
    if (input.closed) input.off('error', lost);
    else input.once('close', () => input.off('error', lost));
  };
  function data(chunk) {
    if (!active) return;
    if (!Buffer.isBuffer(chunk)) { lost(); return; }
    let start = 0;
    while (active && start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      if (pending.length + end - start > MAX_FRAME) { lost(); return; }
      const bytes = Buffer.concat([pending, chunk.subarray(start, end)]);
      pending.fill(0); pending = bytes;
      if (newline === -1) return;
      let frame;
      try { frame = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pending)); }
      catch { lost(); return; }
      pending.fill(0); pending = Buffer.alloc(0);
      try { accept(frame); } catch { lost(); return; }
      start = newline + 1;
    }
  }
  input.on('error', lost); input.on('end', lost); input.on('close', lost); input.on('data', data);
  if (input.destroyed || input.readableEnded) lost();
  return stop;
}

function writeFrame(output, frame, lost, written = () => {}) {
  try {
    const line = JSON.stringify(frame);
    if (Buffer.byteLength(line) > MAX_FRAME) { lost(); return; }
    output.write(line + '\n', error => { if (error) lost(); else written(); });
  } catch { lost(); }
}

/**
 * Bind one already-owned Host duplex endpoint to the OS-store exchange signature.
 * @param {import('node:stream').Duplex} channel Endpoint supplied by the trusted launch caller.
 * @returns {{exchange: (request: object) => Promise<object>, close: () => void}} No reconnect or retry.
 */
export function createNativeMembershipExchange(channel) {
  let closed = false, sequence = 0, pending, detach = () => {};
  const close = () => {
    if (closed) return;
    closed = true; detach();
    if (pending) { clearTimeout(pending.timer); pending.reject(unavailable()); pending = undefined; }
    channel.destroy();
  };
  const settle = () => {
    if (closed || !pending?.written || pending.reply === undefined) return;
    const current = pending; pending = undefined; clearTimeout(current.timer);
    current.resolve(current.reply);
  };
  detach = receiveFrames(channel, frame => {
    if (!replyFrame(frame) || !pending || frame.id !== pending.id || pending.reply !== undefined) { close(); return; }
    pending.reply = frame.reply; settle();
  }, close);
  if (closed) detach();
  return Object.freeze({
    exchange(request) {
      if (closed || pending || !requestFields(request)) return Promise.reject(unavailable());
      if (sequence === Number.MAX_SAFE_INTEGER) { close(); return Promise.reject(unavailable()); }
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(close, DEADLINE_MS); timer.unref();
        pending = { id, resolve, reject, timer, written: false, reply: undefined };
        writeFrame(channel, { id, request }, close, () => {
          if (!closed && pending?.id === id) { pending.written = true; settle(); }
        });
      });
    },
    close,
  });
}

/**
 * Relay only the selected child's extra pipe, never its log stdout or an environment-selected FD.
 * @param {object} streams One bootstrap instance's native stdin/stdout and actual child.stdio[3].
 * @param {import('node:stream').Duplex} streams.host Child-owned duplex pipe.
 * @param {import('node:stream').Readable} streams.nativeInput Native parent's reply pipe.
 * @param {import('node:stream').Writable} streams.nativeOutput Existing native control-event pipe.
 * @param {() => void} streams.onUnavailable Stop this actual Host on channel loss.
 * @returns {{close: () => void}} Explicit close revokes without reporting a new failure.
 */
export function relayNativeMembershipChannel({ host, nativeInput, nativeOutput, onUnavailable }) {
  let closed = false, pending, lastId = 0, timer;
  let detachHost = () => {}, detachNative = () => {};
  const close = () => {
    if (closed) return;
    closed = true; pending = undefined; clearTimeout(timer);
    detachHost(); detachNative(); host.destroy();
    nativeOutput.off('finish', lost); nativeOutput.off('close', lost);
    if (nativeOutput.closed) nativeOutput.off('error', lost);
    else nativeOutput.once('close', () => nativeOutput.off('error', lost));
  };
  function lost() {
    if (closed) return;
    close();
    try { onUnavailable(); } catch { /* The instance is already revoked; never expose callback details. */ }
  }
  function forward(frame) {
    pending = { id: frame.id, writing: false, requestWritten: false, replyWritten: false, next: undefined };
    timer = setTimeout(lost, DEADLINE_MS); timer.unref();
    writeFrame(nativeOutput, { event: 'membership-store', ...frame }, lost, () => {
      if (!closed) { pending.requestWritten = true; settleRelay(); }
    });
  }
  function settleRelay() {
    if (closed || !pending?.requestWritten || !pending.replyWritten) return;
    const next = pending.next; pending = undefined; clearTimeout(timer);
    if (next) forward(next);
  }
  nativeOutput.on('error', lost); nativeOutput.on('finish', lost); nativeOutput.on('close', lost);
  detachHost = receiveFrames(host, frame => {
    if (!requestFrame(frame) || frame.id <= lastId || (pending && (!pending.writing || pending.next))) { lost(); return; }
    lastId = frame.id;
    // A received reply can wake the Host before this process receives its write callback.
    // Hold at most that one successor; do not forward or grow a Writable queue yet.
    if (pending) pending.next = frame;
    else forward(frame);
  }, lost);
  if (!closed) {
    detachNative = receiveFrames(nativeInput, frame => {
      if (!replyFrame(frame) || !pending || pending.writing || frame.id !== pending.id) { lost(); return; }
      pending.writing = true;
      writeFrame(host, frame, lost, () => {
        if (closed) return;
        pending.replyWritten = true; settleRelay();
      });
    }, lost);
  }
  if (nativeOutput.destroyed || nativeOutput.writableEnded) lost();
  if (closed) { detachHost(); detachNative(); }
  return Object.freeze({ close });
}
