import WebSocket from 'ws';

// Only a private CDP transport. No discovery, headers, Cookie API or arbitrary evaluation.
const METHODS = new Set(['Target.getTargetInfo', 'Target.attachToTarget', 'Target.detachFromTarget',
  'SystemInfo.getProcessInfo', 'Page.enable', 'Page.getFrameTree', 'Page.navigate']);
const coded = code => Object.assign(new Error(code), { authCdpCode: code });

export async function openAuthCdp(endpoint, { Socket = WebSocket, timeoutMs = 10000 } = {}) {
  const socket = new Socket(endpoint, { followRedirects: false, maxPayload: 1048576,
    handshakeTimeout: timeoutMs, perMessageDeflate: false });
  let sequence = 0, closed = false, settleClose;
  const pending = new Map(), listeners = new Set();
  const closePromise = new Promise(resolve => { settleClose = resolve; });
  function rejectPending(code) {
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(coded(code)); }
    pending.clear();
  }
  socket.on('error', () => { rejectPending('AUTH_CDP_TRANSPORT_FAILED'); socket.terminate(); });
  socket.on('close', () => { closed = true; rejectPending('AUTH_CDP_CLOSED'); settleClose(true); });
  socket.on('message', (bytes, binary) => {
    let value;
    try {
      if (binary || bytes.length > 1048576) throw Error();
      value = JSON.parse(bytes.toString('utf8'));
    } catch { rejectPending('AUTH_CDP_PACKET_INVALID'); socket.terminate(); return; }
    if (Number.isSafeInteger(value?.id)) {
      const item = pending.get(value.id); if (!item) return;
      pending.delete(value.id); clearTimeout(item.timer);
      if (value.error || value.sessionId !== item.sessionId) item.reject(coded('AUTH_CDP_COMMAND_FAILED'));
      else item.resolve(value.result);
    } else if (typeof value?.method === 'string') {
      for (const listener of listeners) listener(value);
    }
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.terminate(); reject(coded('AUTH_CDP_OPEN_TIMEOUT')); }, timeoutMs);
      socket.once('open', () => { clearTimeout(timer); resolve(); });
      socket.once('error', () => { clearTimeout(timer); reject(coded('AUTH_CDP_OPEN_FAILED')); });
      socket.once('close', () => { clearTimeout(timer); reject(coded('AUTH_CDP_OPEN_FAILED')); });
    });
  } catch (error) { socket.terminate(); await closePromise; throw error; }
  return {
    send(method, params = {}, sessionId) {
      if (!METHODS.has(method) || closed || socket.readyState !== WebSocket.OPEN)
        return Promise.reject(coded('AUTH_CDP_COMMAND_NOT_AVAILABLE'));
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(coded('AUTH_CDP_COMMAND_TIMEOUT')); socket.terminate(); }, timeoutMs);
        pending.set(id, { resolve, reject, timer, sessionId });
        try { socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }
        catch { pending.delete(id); clearTimeout(timer); reject(coded('AUTH_CDP_SEND_FAILED')); socket.terminate(); }
      });
    },
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async close() {
      listeners.clear(); if (!closed) socket.terminate();
      await closePromise; return { transportClosed: true, pendingCommands: pending.size };
    },
  };
}
