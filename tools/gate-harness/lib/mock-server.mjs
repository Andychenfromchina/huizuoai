// One local HTTP server that stands in for every external service the Host reaches.
// The Host's preload (preload/guard.mjs) sends `https://<host>/<path>` here as
// `http://127.0.0.1:<port>/__mock/<host>/<path>`. Contracts follow build 79's own clients:
//   membership/billing  core/packages/harness-membership/dist/index.js (strict response checks)
//   DeepSeek            core/packages/llm/llm-deepseek (Anthropic Messages SSE, usage evidence)
//   Ark                 app/input/packages/dsh-ark-generation/lib/executor.js, download-media.js
// Every request is recorded (method, host, path, status, time) for the gate report.
import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

export const MEMBER = Object.freeze({ id: 'harness-member-0001', phone: '13800000000', accessToken: 'harness-access-token-0001' });
const MONEY = Object.freeze({ availableCny: '100', reservedCny: '0' });
const ARK_MEDIA_HOST = 'ark-acg-cn-beijing.tos-cn-beijing.volces.com';
/** Every authorization gets its own key: `harness-key-<authorizationId>`. Test helper: */
export const issuedKeyFor = (authorizationId) => `harness-key-${authorizationId}`;
export const ARK_KEY = 'harness-ark-key-not-real';

function account(state) {
  return {
    ...MONEY, status: 'active', frozen: false, rechargeRequired: false, freezeKind: null, effectiveStatus: 'active',
    state: 'available', canLogin: true, canTopup: false, reason: '', stateLabel: '', nextAction: '', supportReferenceNo: null,
    freezeReason: null, frozenCny: '0', ...(state ?? {}),
  };
}
const ACCESS = Object.freeze({ code: 'ACTIVE', canAuthorize: true, officialKeyStatus: 'active', rechargeRequired: false, nextAction: 'none', topupReason: null });
const WALLET = () => ({ ...MONEY, status: 'active', frozen: false, rechargeRequired: false });

/**
 * @param {object} options
 * @param {(request: {body: object, index: number}) => {blocks: object[], stopReason?: string}} options.model
 *        scripted model: returns the assistant blocks for this Messages request
 * @param {string|Record<string,string>} options.fixtureVideo the mp4 the Ark mock delivers, or one per ratio ('9:16', '16:9', …)
 */
export async function startMockServer({ model, fixtureVideo, clock = Date.now, strictKeys = true } = {}) {
  const calls = [];
  const faults = {
    billingDownUntil: 0,          // A6 "empty reply": every bot8 request is read, held, then its socket closed with no answer, until this time
    billingDropHoldMs: 0,         //   ... held this long first (chat A GATE-A6: 5 s, as on 12 Oct)
    billingSlowNextMs: 0,         // A6 "slow": the next bot8 request(s) on a turn's billing path are answered after this delay
    billingSlowNextCount: 1,      // how many requests get the delay (a turn starts its main-step and title verifies together)
    // The turn's own billing calls. Not account-state: chat A's health check reads it with its own 3 s
    // bound and is meant to give up; slowing it would not slow the turn.
    billingSlowPaths: /^\/v1\/(me|harness\/key|billing\/authorizations)$/,
    providerTransportFailures: 0, // G3: the next N agent-step DeepSeek requests fail at the socket
    providerTransportDelayMs: 15_000, // ... after this hold (live: ~15 s at provider_fetch)
    arkCreate429: 0,              // A7: the next N Ark Create requests answer 429
    arkProviderFailure: false,    // the provider reports `failed`
    arkSucceedAfterMs: 2000,      // time from Create to `succeeded` (slow provider: raise it)
    modelDelayMs: 0,
  };
  const ark = new Map();          // task id -> { createdAt, status, body }
  const billing = new Map();      // authorization id -> billing request record
  let modelIndex = 0;
  const keys = new Map(); // issued key -> { authorizationId, answered }
  // A provider request must carry the key issued by /v1/harness/key (x-api-key or Bearer), after an authorization.
  const presented = (req) => req.headers['x-api-key'] ?? (/^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1]) ?? null;

  const server = http.createServer(async (req, res) => {
    const started = clock();
    const match = /^\/__mock\/([^/]+)(\/.*)?$/.exec(req.url ?? '');
    const host = match?.[1] ?? '';
    const path = match?.[2] ?? '/';
    const entry = { at: new Date(started).toISOString(), method: req.method, host, path: path.split('?')[0], status: null, ms: null };
    calls.push(entry);
    const body = await readBody(req);
    const send = (status, value, headers = {}) => {
      entry.status = status; entry.ms = clock() - started;
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(typeof value === 'string' ? value : JSON.stringify(value));
    };
    const drop = (why) => { entry.status = 'DROPPED'; entry.note = why; entry.ms = clock() - started; req.socket.destroy(); };
    try {
      if (!match) return send(404, { error: 'NOT_A_MOCK_ROUTE' });
      if (host === 'bot8.ssslemon.com') {
        if (clock() < faults.billingDownUntil) {
          if (faults.billingDropHoldMs) await new Promise((r) => setTimeout(r, faults.billingDropHoldMs));
          return drop('billing empty reply');
        }
        if (faults.billingSlowNextMs && faults.billingSlowPaths.test(path.split('?')[0])) {
          const ms = faults.billingSlowNextMs; entry.slowMs = ms;
          if (--faults.billingSlowNextCount <= 0) { faults.billingSlowNextMs = 0; faults.billingSlowNextCount = 1; }
          // A client that gives up (abort, then perhaps a re-send) closes this socket before the answer.
          res.on('close', () => { if (!res.writableEnded) entry.clientAborted = true; });
          await new Promise((r) => setTimeout(r, ms));
          if (entry.clientAborted) { entry.status = 'CLIENT_ABORTED'; return; }
        }
        if (req.method === 'HEAD') {
          // Chat A's unauthenticated billing reachability check (HEAD /): any HTTP answer means up. A probe, not a business call.
          entry.status = 404; entry.ms = clock() - started; entry.probe = true;
          res.writeHead(404); return res.end();
        }
        return membership(path, req.method, body, send);
      }
      if (host === 'api.deepseek.com' && req.method !== 'POST') {
        // Chat A's reachability probe (HEAD, no key, no body): any HTTP answer means reachable. Not a model call.
        entry.status = 404; entry.ms = clock() - started; entry.probe = true;
        res.writeHead(404); return res.end();
      }
      if (host === 'api.deepseek.com') {
        const request = JSON.parse(body.toString('utf8') || '{}');
        const key = keys.get(presented(req));
        if (key) entry.authorizationId = key.authorizationId;
        if (strictKeys && (!key || key.answered)) {
          // A key works for its own authorization's request once; a request the provider never
          // answered (dropped) may be re-sent with the same key.
          entry.violation = keys.size === 0 ? 'MODEL_CALL_WITHOUT_AUTHORIZATION' : !key ? 'MODEL_CALL_WITH_WRONG_KEY' : 'MODEL_KEY_REUSED';
          return send(401, { type: 'error', error: { type: 'authentication_error', message: entry.violation } });
        }
        // Faults hit agent steps (requests that carry tools), not the session-title request.
        const agentStep = Array.isArray(request.tools) && request.tools.length > 0;
        if (agentStep && faults.providerTransportFailures > 0) {
          faults.providerTransportFailures--;
          // Live 78/79: the connection failed after ~15 s (provider_fetch). Hold, then reset.
          if (faults.providerTransportDelayMs) await new Promise((r) => setTimeout(r, faults.providerTransportDelayMs));
          return drop('provider transport');
        }
        if (faults.modelDelayMs) await new Promise((r) => setTimeout(r, faults.modelDelayMs));
        if (key) key.answered = true;
        return deepseek(request, res, entry, started);
      }
      if (host === 'ark.cn-beijing.volces.com') {
        if (strictKeys && presented(req) !== ARK_KEY) { entry.violation = 'ARK_CALL_WITH_WRONG_KEY'; return send(401, { error: { code: 'AuthenticationError', message: 'harness: wrong Ark key' } }); }
        return arkApi(path, req.method, body, send);
      }
      if (host.endsWith('.tos-cn-beijing.volces.com')) return arkMedia(path, req, res, entry, started);
      return send(404, { error: 'UNKNOWN_HOST' });
    } catch (error) {
      return send(500, { error: 'MOCK_INTERNAL', message: String(error?.message ?? error) });
    }
  });

  // ---- membership + billing (bot8)
  function membership(path, method, raw, send) {
    const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
    const p = path.split('?')[0];
    if (p === '/v1/me' && method === 'GET') {
      const acc = account();
      return send(200, { user: { id: MEMBER.id, phone: MEMBER.phone, role: 'member', status: 'active' },
        session: { mode: 'member', credential: 'bearer', expiresAt: new Date(clock() + 30 * 86400_000).toISOString() },
        wallet: WALLET(), account: acc, access: { ...ACCESS } });
    }
    if (p === '/v1/harness/account-state' && method === 'GET') {
      return send(200, { contractVersion: '1.0', account: account(), access: { ...ACCESS }, key: { status: 'active', origin: 'managed' } });
    }
    if (p === '/v1/wallet' && method === 'GET') return send(200, WALLET());
    if (p === '/v1/member/auth/password-login' && method === 'POST') {
      return send(200, { accessToken: MEMBER.accessToken, tokenType: 'Bearer', expiresAt: new Date(clock() + 30 * 86400_000).toISOString(),
        user: { id: MEMBER.id, phone: MEMBER.phone, role: 'member', status: 'active' } });
    }
    if (p === '/v1/billing/authorizations' && method === 'POST') {
      // Idempotent like the real server: the same authorizationIdempotencyKey answers the same authorization.
      const same = body.authorizationIdempotencyKey ? [...billing.values()].find((r) => r.authorizationIdempotencyKey === body.authorizationIdempotencyKey) : null;
      if (same) { same.replays = (same.replays ?? 0) + 1; return send(200, same.response); }
      const echo = ['requestId', 'requestDigest', 'authorizationIdempotencyKey', 'usageIdempotencyKey', 'provider', 'endpoint',
        'clientContractVersion', 'attemptId', 'billingPolicyVersion', 'model', 'idempotencyKey', 'inputKind'];
      const authorization = { ...Object.fromEntries(echo.filter((k) => body[k] !== undefined).map((k) => [k, body[k]])),
        status: 'authorized', contractVersion: '1.0', authorizationId: randomUUID(), pricingVersion: 'harness-pricing-v1',
        expiresAt: new Date(clock() + 600_000).toISOString(), reservedCny: '0', billingMode: 'actual_charge' };
      // The billing server keeps every request, so a failed turn can be recovered (GET /v1/billing/requests/:id).
      billing.set(authorization.authorizationId, { ...authorization, response: authorization, createdAt: clock(), inputTokensEstimate: body.inputTokensEstimate ?? null,
        maxOutputTokens: body.maxOutputTokens ?? null, finalRequestDigest: null, usage: null });
      return send(200, authorization);
    }
    if (p === '/v1/harness/key' && method === 'POST') {
      const finalRequestDigest = createHash('sha256').update(String(body.authorizationId)).digest('hex');
      const record = billing.get(body.authorizationId); if (record) record.finalRequestDigest = finalRequestDigest;
      const apiKey = issuedKeyFor(body.authorizationId);
      if (!keys.has(apiKey)) keys.set(apiKey, { authorizationId: body.authorizationId, answered: false });
      return send(200, { apiKey, userId: `member_${MEMBER.id}`.replace(/[^A-Za-z0-9_-]/g, '_'), memberId: MEMBER.id,
        keyFingerprint: 'harness-fingerprint', finalRequestDigest });
    }
    let m = /^\/v1\/billing\/authorizations\/([^/]+)\/(sending|unknown|usage-received|cancel)$/.exec(p);
    if (m && method === 'POST') {
      const record = billing.get(m[1]);
      const next = { sending: 'sending', unknown: 'unknown', 'usage-received': 'usage_received', cancel: 'cancelled' }[m[2]];
      if (record && !(record.status === 'settled')) record.status = next;
      if (m[2] === 'sending') return send(200, { status: 'sending', billingPolicyVersion: body.billingPolicyVersion ?? 'actual-charge-no-hold-v1' });
      return send(200, { status: next });
    }
    if (p === '/v1/billing/usage-events' && method === 'POST') {
      const eventId = randomUUID();
      const record = billing.get(body.authorizationId);
      if (record) { record.usageCount = (record.usageCount ?? 0) + 1; record.status = 'settled'; record.usage = { eventId, chargedCny: '0.01', idempotencyKey: body.idempotencyKey ?? null, payloadDigest: createHash('sha256').update(JSON.stringify(body)).digest('hex') }; }
      return send(200, { settlementStatus: 'finalized', eventId, chargedCny: '0.01', rechargeRequired: false, wallet: null,
        userId: body.memberId ?? MEMBER.id, requestId: body.requestId, authorizationId: body.authorizationId,
        idempotencyKey: body.idempotencyKey, pricingVersion: body.pricingVersion, billingPolicyVersion: body.billingPolicyVersion,
        contractVersion: '1.0' });
    }
    m = /^\/v1\/billing\/requests\/([^/]+)$/.exec(p);
    if (m && method === 'GET') {
      const record = [...billing.values()].find((r) => r.requestId === decodeURIComponent(m[1]));
      if (!record) return send(404, { error: 'REQUEST_NOT_FOUND' });
      return send(200, { requestId: record.requestId, authorizationId: record.authorizationId, provider: record.provider, endpoint: record.endpoint,
        model: record.model, pricingVersion: record.pricingVersion, authorizationIdempotencyKey: record.authorizationIdempotencyKey ?? null,
        usageIdempotencyKey: record.usageIdempotencyKey ?? null, requestDigest: record.requestDigest ?? null, finalRequestDigest: record.finalRequestDigest,
        inputTokensEstimate: record.inputTokensEstimate, maxOutputTokens: record.maxOutputTokens, contractVersion: '1.0',
        clientContractVersion: record.clientContractVersion ?? null, attemptId: record.attemptId ?? null, billingMode: record.billingMode,
        billingPolicyVersion: record.billingPolicyVersion ?? null,
        authorization: { status: record.status, reservedCny: '0', expiresAt: record.expiresAt },
        usage: record.usage === null ? null : { ...record.usage, idempotencyKey: record.usageIdempotencyKey ?? null } });
    }
    if (p === '/v1/harness/notifications' && method === 'GET') return send(200, { items: [] });
    if (p.startsWith('/v1/ledger') && method === 'GET') return send(200, { items: [], nextCursor: null });
    return send(404, { error: 'MEMBERSHIP_ROUTE_NOT_MOCKED' });
  }

  // ---- DeepSeek (Anthropic Messages, streamed)
  function deepseek(request, res, entry, started) {
    const index = ++modelIndex;
    const answer = model ? model({ body: request, index }) : { blocks: [{ type: 'text', text: '好的。' }] };
    const blocks = answer.blocks?.length ? answer.blocks : [{ type: 'text', text: '好的。' }];
    const stopReason = answer.stopReason ?? (blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
    entry.status = 200; entry.model = { index, tools: blocks.filter((b) => b.type === 'tool_use').map((b) => b.name) };
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('message_start', { message: { id: `msg_harness_${index}`, type: 'message', role: 'assistant', model: request.model ?? 'deepseek-flash',
      content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
    blocks.forEach((block, i) => {
      if (block.type === 'tool_use') {
        event('content_block_start', { index: i, content_block: { type: 'tool_use', id: block.id ?? `toolu_harness_${index}_${i}`, name: block.name, input: {} } });
        event('content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input ?? {}) } });
      } else {
        event('content_block_start', { index: i, content_block: { type: 'text', text: '' } });
        event('content_block_delta', { index: i, delta: { type: 'text_delta', text: block.text } });
      }
      event('content_block_stop', { index: i });
    });
    event('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 20 } });
    event('message_stop', {});
    res.end();
    entry.ms = clock() - started;
  }

  // ---- Ark API
  function arkApi(path, method, raw, send) {
    const p = path.split('?')[0];
    if (p === '/api/v3/contents/generations/tasks' && method === 'POST') {
      if (faults.arkCreate429 > 0) { faults.arkCreate429--; return send(429, { error: { code: 'ServerOverloaded', message: 'harness 429' } }, { 'retry-after': '1' }); }
      const id = `cgt-harness-${String(ark.size + 1).padStart(4, '0')}`;
      ark.set(id, { createdAt: clock(), body: JSON.parse(raw.toString('utf8') || '{}') });
      return send(200, { id }, { 'x-request-id': `harness-req-${id}` });
    }
    const m = /^\/api\/v3\/contents\/generations\/tasks\/([^/]+)$/.exec(p);
    if (m && method === 'GET') {
      const task = ark.get(m[1]);
      if (!task) return send(404, { error: { code: 'ResourceNotFound', message: 'no such task' } });
      const age = clock() - task.createdAt;
      const status = faults.arkProviderFailure ? 'failed' : age >= faults.arkSucceedAfterMs ? 'succeeded' : age >= 500 ? 'running' : 'queued';
      return send(200, { id: m[1], model: task.body.model, status,
        ...(status === 'succeeded' ? { content: { video_url: `https://${ARK_MEDIA_HOST}/harness/${m[1]}.mp4` }, usage: { completion_tokens: 100000, total_tokens: 100000 },
          // The provider echoes the spec it produced (the Host compares it with the job).
          ...Object.fromEntries(['ratio', 'resolution', 'duration'].filter((k) => task.body?.[k] !== undefined).map((k) => [k, task.body[k]])) } : {}),
        ...(status === 'failed' ? { error: { code: 'InternalServiceError', message: 'harness provider failure' } } : {}) });
    }
    return send(404, { error: { code: 'NotFound', message: 'route not mocked' } });
  }

  function arkMedia(path, req, res, entry, started) {
    // The clip in the ratio the job asked for (its Create body), as the provider would produce.
    const taskId = /\/harness\/([^/]+)\.mp4$/.exec(path.split('?')[0])?.[1];
    const ratio = (taskId && ark.get(taskId)?.body?.ratio) || '9:16';
    // 'adaptive' (the Host's default ratio, no aspect check) or a ratio without its own clip gets the 9:16 one.
    const file = typeof fixtureVideo === 'string' ? fixtureVideo : fixtureVideo?.[ratio] ?? fixtureVideo?.['9:16'];
    entry.ratio = ratio;
    if (!file) { entry.status = 404; res.writeHead(404); return res.end(); }
    const size = statSync(file).size;
    entry.status = 200;
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(size) });
    res.end(readFileSync(file));
    entry.ms = clock() - started;
  }

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port, calls, faults, arkTasks: ark,
    /** Billing as the server saw it: one row per authorization, with its final status and usage count. */
    billingRecords: () => [...billing.values()].map((r) => ({ authorizationId: r.authorizationId, requestId: r.requestId, status: r.status, usageCount: r.usageCount ?? 0, replays: r.replays ?? 0, createdAt: r.createdAt })),
    /** Authorizations whose model request the mock dropped (fault), in order. */
    droppedAuthorizations: () => calls.filter((c) => c.host === 'api.deepseek.com' && c.status === 'DROPPED' && c.authorizationId).map((c) => c.authorizationId),
    /** Ark task ids the mock accepted (one per accepted Create). */
    acceptedTaskIds: () => [...ark.keys()],
    counts() {
      const c = (pred) => calls.filter(pred).length;
      return {
        model_requests: c((x) => x.host === 'api.deepseek.com' && x.method === 'POST'),
        model_probes: c((x) => x.host === 'api.deepseek.com' && x.method !== 'POST'),
        billing_probes: c((x) => x.host === 'bot8.ssslemon.com' && x.probe === true),
        billing_authorizations: c((x) => x.path === '/v1/billing/authorizations' && x.status === 200),
        usage_records: c((x) => x.path === '/v1/billing/usage-events' && x.status === 200),
        ark_create_requests: c((x) => x.host === 'ark.cn-beijing.volces.com' && x.method === 'POST'),
        ark_creates_accepted: c((x) => x.host === 'ark.cn-beijing.volces.com' && x.method === 'POST' && x.status === 200),
        ark_status_reads: c((x) => x.host === 'ark.cn-beijing.volces.com' && x.method === 'GET'),
        ark_media_downloads: c((x) => x.host.endsWith('.tos-cn-beijing.volces.com')),
        dropped: c((x) => x.status === 'DROPPED'),
        key_violations: c((x) => !!x.violation),
      };
    },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(Buffer.concat(chunks)));
  });
}
