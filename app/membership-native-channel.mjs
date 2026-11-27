/** Private launch-pipe transport. Possessing a stream does not authenticate a Host. */
import { TextDecoder } from 'node:util';
import { credentialRequestFields } from './credential-os-store.mjs';
import { publishPlanRequestFields } from './publish-plan-os-store.mjs';

const MAX_FRAME = 196608;
const DEADLINE_MS = 60000;
const unavailable = () => new Error('MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE');
const fields = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const identifier = value => Number.isSafeInteger(value) && value > 0;
const base64Field = value => typeof value === 'string' && value.length <= 43692;
// Legacy membership frames omit origin; OS-store frames carry the selected origin.
// The signed helper authorizes that origin and binds it to the Keychain record.
const requestFields = value => credentialRequestFields(value) || publishPlanRequestFields(value)
  || ((fields(value, ['op']) || (fields(value, ['op', 'origin']) && typeof value.origin === 'string')) && value.op === 'read')
  || ((fields(value, ['op', 'expectedBase64', 'nextBase64'])
      || (fields(value, ['op', 'origin', 'expectedBase64', 'nextBase64']) && typeof value.origin === 'string'))
    && value.op === 'cas' && (value.expectedBase64 === null || base64Field(value.expectedBase64)) && base64Field(value.nextBase64));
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
    if (pending) { pending.reject(unavailable()); pending = undefined; }
    channel.destroy();
  };
  const settle = () => {
    if (closed || !pending?.written || pending.reply === undefined) return;
    const current = pending; pending = undefined;
    if (current.reply === null) current.reject(unavailable());
    else current.resolve(current.reply);
  };
  detach = receiveFrames(channel, frame => {
    const unavailableReply = fields(frame, ['id', 'error']) && frame.error === 'MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE';
    if ((!replyFrame(frame) && !unavailableReply) || !pending || frame.id !== pending.id || pending.reply !== undefined) { close(); return; }
    pending.reply = unavailableReply ? null : frame.reply; settle();
  }, close);
  if (closed) detach();
  return Object.freeze({
    exchange(request) {
      if (closed || pending || !requestFields(request)) return Promise.reject(unavailable());
      if (sequence === Number.MAX_SAFE_INTEGER) { close(); return Promise.reject(unavailable()); }
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        // The relay owns the exchange deadline, including the helper's write acknowledgement.
        pending = { id, resolve, reject, written: false, reply: undefined };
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
 * @param {(details: string) => void} streams.onUnavailable Report terminal loss of the Host channel. `details` names only
 *   the loss reason, the unfinished stage, the operation class and monotonic timings; never frame content.
 * @param {() => Promise<{nativeInput: import('node:stream').Readable, nativeOutput: import('node:stream').Writable}>} [streams.reopen] Reopen the same signed helper for the next request.
 * @param {() => number} [streams.now] Monotonic clock in milliseconds (tests only).
 * @returns {{close: () => void}} Explicit close revokes without reporting a new failure.
 */
export function relayNativeMembershipChannel({ host, nativeInput, nativeOutput, reopen, onUnavailable, now = () => performance.now() }) {
  let closed = false, pending, lastId = 0, timer, completed = 0, lastSettledAt;
  let detachHost = () => {}, detachNative = () => {};
  function releaseNative() {
    if (!nativeOutput) return;
    detachNative();
    nativeOutput.off('finish', lostOutput); nativeOutput.off('close', lostOutput);
    const out = nativeOutput;
    out.off('error', lostOutput);
    if (!out.closed) out.on('error', () => {});
    nativeOutput = undefined; nativeInput = undefined;
  }
  const close = () => {
    if (closed) return;
    closed = true; pending = undefined; clearTimeout(timer);
    detachHost(); releaseNative(); host.destroy();
  };
  // Which of the four relay stages was unfinished. A 60 s deadline covers all of them.
  const stage = current => !current ? 'idle' : !current.requestWritten ? 'request-write'
    : current.replyAt === undefined ? 'native-reply' : !current.replyWritten ? 'host-write' : 'settle';
  const ms = value => value === undefined ? '-' : String(Math.max(0, Math.round(value)));
  function details(reason) {
    const at = now(), current = pending;
    const parts = [`reason=${reason}`, `stage=${stage(current)}`, `completed=${completed}`,
      `sinceLastMs=${ms(lastSettledAt === undefined ? undefined : at - lastSettledAt)}`];
    if (current) parts.push(`op=${current.op}`, `id=${current.id}`, `elapsedMs=${ms(at - current.startedAt)}`,
      `requestWrittenMs=${ms(current.requestWrittenAt === undefined ? undefined : current.requestWrittenAt - current.startedAt)}`,
      `nativeReplyMs=${ms(current.replyAt === undefined ? undefined : current.replyAt - current.startedAt)}`,
      `queued=${current.next ? 1 : 0}`);
    // Observed callback delay does not distinguish event-loop delay, sleep or exchange latency.
    if (reason === 'deadline' && current) parts.push(`timerLagMs=${ms(at - current.startedAt - DEADLINE_MS)}`);
    return parts.join(' ');
  }
  function lost(reason = 'protocol') {
    if (closed) return;
    const report = details(reason);
    if (reopen && !['host', 'protocol-host'].includes(reason) && !(reason === 'deadline' && pending?.writing)) {
      console.warn('desktop membership: secure storage helper disconnected', report);
      releaseNative();
      if (pending && !pending.writing) {
        pending.requestWritten = true;
        reply({ id: pending.id, error: 'MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE' });
      }
      return;
    }
    close();
    try { onUnavailable(report); } catch { /* The instance is already revoked; never expose callback details. */ }
  }
  const lostHost = () => lost('host'), lostNative = () => lost('native-input'), lostOutput = () => lost('native-output');
  // Only the fixed operation class leaves this module. Never owners, keys, intent IDs or replies.
  const opClass = request => request?.op === 'read' || request?.op === 'cas' || request?.op === 'publish-plan' ? request.op : 'credential';
  async function forward(frame) {
    pending = { id: frame.id, op: opClass(frame.request), startedAt: now(), requestWrittenAt: undefined, replyAt: undefined,
      writing: false, requestWritten: false, replyWritten: false, next: undefined };
    timer = setTimeout(() => lost('deadline'), DEADLINE_MS); timer.unref();
    if (!nativeOutput) {
      const replacement = await reopen().catch(() => undefined);
      if (closed || pending?.id !== frame.id || pending.writing) return;
      if (!replacement) { lost('native-input'); return; }
      ({ nativeInput, nativeOutput } = replacement);
      bindNative();
      if (!nativeOutput) return;
    }
    const out = nativeOutput;
    writeFrame(out, { event: 'membership-store', ...frame }, () => { if (nativeOutput === out) lostOutput(); }, () => {
      if (!closed && nativeOutput === out && pending?.id === frame.id) { pending.requestWritten = true; pending.requestWrittenAt = now(); settleRelay(); }
    });
  }
  function settleRelay() {
    if (closed || !pending?.requestWritten || !pending.replyWritten) return;
    const next = pending.next; pending = undefined; clearTimeout(timer);
    completed++; lastSettledAt = now();
    if (next) forward(next);
  }
  detachHost = receiveFrames(host, frame => {
    if (!requestFrame(frame) || frame.id <= lastId || (pending && (!pending.writing || pending.next))) { lost('protocol-host'); return; }
    lastId = frame.id;
    // A received reply can wake the Host before this process receives its write callback.
    // Hold at most that one successor; do not forward or grow a Writable queue yet.
    if (pending) pending.next = frame;
    else forward(frame);
  }, lostHost);
  function reply(frame) {
    pending.writing = true; pending.replyAt = now();
    writeFrame(host, frame, lostHost, () => {
      if (closed || pending?.id !== frame.id) return;
      pending.replyWritten = true; settleRelay();
    });
  }
  function bindNative() {
    nativeOutput.on('error', lostOutput); nativeOutput.on('finish', lostOutput); nativeOutput.on('close', lostOutput);
    const input = nativeInput;
    detachNative = receiveFrames(input, frame => {
      if (!replyFrame(frame) || !pending || pending.writing || frame.id !== pending.id) { lost('protocol-native'); return; }
      reply(frame);
    }, () => { if (input === nativeInput) lostNative(); });
    if (input !== nativeInput) detachNative();
    else if (nativeOutput.destroyed || nativeOutput.writableEnded) lostOutput();
  }
  if (!closed) bindNative();
  if (closed) { detachHost(); detachNative(); }
  return Object.freeze({ close });
}
