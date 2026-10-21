// Gate definitions: PRD §5 A1–A10 and addendum 11 G1–G6.
// Each gate gets its own fresh run(s), drives the real Host with the scripted model, and judges
// only from the Host's own records (task record, Ark ledger, works ledger, output files) and the
// mock server's call log (Creates, usage records). Every gate returns:
//   { id, title, status: PASS | FAIL | NOT_RUN | ERROR, reason, checks: [{name, ok, detail}],
//     stages: [{name, ms}], counts, evidence: [paths] }
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openRun, waitFor } from './run.mjs';
import { retryNotOffered } from './waivers.mjs';
import { retryPostprocess, postprocessArtifacts } from './postprocess-retry.mjs';
import { runSentence, userMessages } from './session.mjs';
import { editScript, generationScript, textScript } from './agent-script.mjs';
import { pipelines, probe, versionFiles, arkRows, worksLedgers } from './evidence.mjs';
import yaml from '../vendor/js-yaml.mjs';

/** Profile blocks on the two sentences' path (A9 / SR-09). */
export const A9_BLOCKS = ['baishang-video-settings-bindings', 'baishang-reference-media-analysis', 'baishang-delivery-results', 'baishang-ark-generation', 'baishang-agent-host',
  'baishang-employee-runtime-guard']; // the guard's tool list includes produce_video and seedance_generate
/** Developer-tool paths in a parsed profile patch, per plugin block: `uses` (anything but a read-only allowance) and `allows` (readOnlyPaths). */
export function devToolPaths(patch, pattern) {
  // `blocks`: every enclosing id (preset → plugin → lane …), so a path nested in a sub-object with its own id (for
  // example a lane inside the guard) is still judged when any enclosing id is in A9_BLOCKS. `block` (for listing)
  // is the innermost enclosing id that is in A9_BLOCKS, else the nearest id.
  const uses = [], allows = [];
  const label = (blocks) => [...blocks].reverse().find((b) => A9_BLOCKS.includes(b)) ?? blocks.at(-1) ?? 'root';
  const walk = (v, keys, blocks) => {
    if (typeof v === 'string') { if (pattern.test(v)) (keys.some((k) => /readOnlyPaths|readProtectedPaths/.test(k)) ? allows : uses).push({ block: label(blocks), blocks, key: keys.join('.') }); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, [...keys, String(i)], blocks)); return; }
    if (v && typeof v === 'object') {
      const own = typeof v.id === 'string' ? v.id : null;
      for (const [k, x] of Object.entries(v)) walk(x, own ? [k] : [...keys, k], own ? [...blocks, own] : blocks);
    }
  };
  walk(patch, [], []);
  return { uses, allows };
}
/** Plugin entries of a profile patch, at any depth (presets hold plugins): objects with a string `id` whose `name` is a module (.js/.mjs). */
export function pluginIds(patch) {
  const ids = new Set();
  const walk = (v) => { if (Array.isArray(v)) return v.forEach(walk); if (v && typeof v === 'object') { if (typeof v.id === 'string' && typeof v.name === 'string' && /\.m?js'?$/.test(v.name)) ids.add(v.id); Object.values(v).forEach(walk); } };
  walk(patch);
  return ids;
}

export const EDIT_SENTENCE = '根据大陈人设，剪辑文件夹20260808的视频素材';
export const GENERATION_SENTENCE = '生成大陈和助理苏菲15秒的视频，大陈在办公室给助理苏菲讲今天的拍摄安排。';
const MIN = 60_000;
// Billing-server codes an honest A6 error may carry (chat A FRONT-DOOR-ERRORS.md may add more).
const BILLING_CODES = /BILLING|MEMBERSHIP_(BILLING|SERVER)|FRONT_DOOR/;
const SEEDED_PERSONA = '讲 AI 新媒体员工与企业内容增长的创业者'; // in 大陈's seeded 人设 (seed.mjs defaultRoles; chat E FIXTURES.md)

function verdict(id, title, checks, extra = {}) {
  // ok: true | false | null (not proven: fails the gate) | 'NA' (recorded, not judged here)
  // Strict: only true passes and only 'NA' is "not judged"; anything else (false, null, undefined) fails.
  const failed = checks.filter((c) => c.ok === false);
  const unknown = checks.filter((c) => c.ok !== true && c.ok !== false && c.ok !== 'NA');
  const status = failed.length ? 'FAIL' : unknown.length ? 'FAIL' : 'PASS';
  const reason = failed.length ? failed.map((c) => `${c.name}: ${c.detail}`).join('; ')
    : unknown.length ? `not proven: ${unknown.map((c) => c.name).join(', ')}` : 'all checks passed';
  return { id, title, status, reason, checks, ...extra };
}
const check = (name, ok, detail = '') => ({ name, ok, detail: String(detail).slice(0, 1200) });

// ---------------------------------------------------------------- shared drivers
async function editRun(ctx, dir, { roles, provider = true, beforeSentence, sentence = EDIT_SENTENCE, timeoutMs, keepFollowing = false } = {}) {
  const run = await openRun(dir, { tree: ctx.tree, linuxDev: ctx.linuxDev, media: ctx.media, arkClip: ctx.arkClip, provider, ...(roles ? { roles } : {}) });
  try { await run.boot(); await run.seed(); } catch (error) { await run.close(); throw error; }
  const fixturePath = run.placed.find((p) => /\.mp4$/i.test(p)) ?? null;
  run.router.set(editScript({ fixturePath }));
  await beforeSentence?.(run);
  const t0 = Date.now();
  // A failed sentence (e.g. the Host refuses session/create) must not leave the Host running.
  const result = await run.stage('sentence', () => runSentence({ client: run.host.client, text: sentence, eventsFile: join(dir, 'events.ndjson'), timeoutMs: timeoutMs ?? ctx.editLimitMs, keepFollowing }))
    .catch(async (error) => { await run.close(); throw error; });
  return { run, result, totalMs: Date.now() - t0 };
}

/** Judge the edit card from the Host's own task record and output files. */
function judgeEdit(ctx, run, result) {
  const { file, record } = run.taskRecord(result.sessionId);
  const produce = pipelines(record).filter((p) => p.kind === 'produce' || /^produce/.test(p.id)).at(-1) ?? null;
  const version = record?.versions?.at(-1) ?? null;
  const files = versionFiles(version);
  const playable = probe(files.video, ctx.ffprobe);
  return { taskRecord: file, produce, version, files, playable,
    checks: [
      check('produce_video called', result.toolNames.includes('produce_video'), result.toolNames.join(',')),
      check('pipeline DONE', produce?.status === 'DONE', produce ? `${produce.status}@${produce.stage ?? ''} ${produce.data?.lastError?.code ?? ''}` : 'no produce pipeline in task record'),
      check('playable video', playable.ok, playable.reason ?? `${playable.durationSeconds}s`),
      check('cover made', files.covers.length > 0, files.covers.length ? files.covers[0] : 'no cover in manifest'),
      check('subtitles made', files.subtitles.length > 0, files.subtitles.length ? files.subtitles[0] : 'no subtitles in manifest'),
    ] };
}

async function generationRun(ctx, dir, { sessions = 1, beforeSentence, afterSentences, faults = {}, waitMs = 6 * MIN, versionWaitMs = 90_000 } = {}) {
  const run = await openRun(dir, { tree: ctx.tree, linuxDev: ctx.linuxDev, media: ctx.media, arkClip: ctx.arkClip });
  Object.assign(run.mock.faults, faults);
  try { await run.boot(); await run.seed(); } catch (error) { await run.close(); throw error; }
  run.router.set(generationScript());
  await beforeSentence?.(run);
  const t0 = Date.now();
  const phases = [];
  const versionTimes = []; // { ms, count } each time the most-versioned task record changes (from t0, before any turn ends)
  const sessionIds = [];
  const recordsDir = join(run.paths.dataRoot, 'agent-host', 'task-records');
  const mostVersions = () => {
    if (!existsSync(recordsDir)) return 0;
    return Math.max(0, ...readdirSync(recordsDir).filter((f) => f.endsWith('.json')).map((f) => {
      try { return JSON.parse(readFileSync(join(recordsDir, f), 'utf8')).versions?.length ?? 0; } catch { return 0; }
    }));
  };
  let watching = true;
  const watcher = (async () => {
    let last = '', lastCount = 0;
    while (watching) {
      const rows = await arkRows(run.paths);
      const key = JSON.stringify(Array.isArray(rows) ? rows.map((r) => [r.job_id, r.sd_phase, r.state]) : rows);
      if (key !== last) { phases.push({ ms: Date.now() - t0, rows }); last = key; }
      const count = mostVersions();
      if (count !== lastCount) { versionTimes.push({ ms: Date.now() - t0, count }); lastCount = count; }
      await new Promise((r) => setTimeout(r, 500));
    }
  })();
  const results = await run.stage('sentence', () => Promise.all(Array.from({ length: sessions }, () =>
    runSentence({ client: run.host.client, text: GENERATION_SENTENCE, eventsFile: join(dir, 'events.ndjson'), timeoutMs: 2 * MIN }))))
    .catch(async (error) => { watching = false; await watcher; await run.close(); throw error; });
  sessionIds.push(...results.map((r) => r.sessionId));
  const during = await afterSentences?.(run, results);
  const terminal = /^(DELIVERED|FAILED|SUBMISSION_UNCERTAIN|COLLECTION_STOPPED|REJECTED|COLLECTION_FAILED)$/;
  const outcome = await run.stage('until-terminal', () => waitFor(async () => {
    const rows = await arkRows(run.paths);
    if (Array.isArray(rows) && rows.length >= sessions && rows.every((r) => terminal.test(String(r.sd_phase)))) return rows;
    // Stopped before any Ark job existed (e.g. prepare refused): nothing more will happen.
    const stopped = results.every((r) => pipelines(run.taskRecord(r.sessionId).record).some((p) => (p.kind === 'seedance' || /^seedance:/.test(p.id)) && p.status === 'NEEDS_ATTENTION'));
    return (!Array.isArray(rows) || rows.length === 0) && stopped ? 'STOPPED_BEFORE_ARK' : null;
  }, { timeoutMs: waitMs, everyMs: 1000 }));
  // The subtitle + cover version follows the source card; wait for it (bounded) before judging.
  if (outcome !== 'STOPPED_BEFORE_ARK' && results[0]) {
    await run.stage('until-postprocess-version', () => waitFor(() => (run.taskRecord(results[0].sessionId).record?.versions?.length ?? 0) >= 2, { timeoutMs: versionWaitMs, everyMs: 1000 }));
  }
  watching = false; await watcher;
  return { run, results, phases, versionTimes, t0, during };
}

function firstAcceptedCreateMs(run, t0) {
  const c = run.mock.calls.find((x) => x.host === 'ark.cn-beijing.volces.com' && x.method === 'POST' && x.status === 200);
  return c ? Date.parse(c.at) - t0 : null;
}

/** Ask the Host for the task's status the way a member would (task_status through the agent). */
async function statusTurn(run, sessionId) {
  run.router.set(({ body }) => {
    const last = (body?.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_use').at(-1);
    if (last?.name === 'task_status') return { blocks: [{ type: 'text', text: '进度如上。' }] };
    return { blocks: [{ type: 'tool_use', name: 'task_status', input: {} }] };
  });
  const r = await runSentence({ client: run.host.client, text: '现在进度怎么样？', sessionId, eventsFile: join(run.dir, 'events.ndjson'), timeoutMs: 2 * MIN });
  const resultEvent = r.events.filter((e) => e.type === 'tool/result').at(-1);
  return (resultEvent?.data?.message?.content ?? []).map((c) => c.text ?? '').join('');
}

function generationJudgement(ctx, run, results, phases, t0, versionTimes = []) {
  const counts = run.mock.counts();
  const submittedMs = firstAcceptedCreateMs(run, t0);
  const sessionId = results[0]?.sessionId;
  const { file, record } = sessionId ? run.taskRecord(sessionId) : { file: null, record: null };
  const versions = record?.versions ?? [];
  const playable = versions.map((v) => ({ version: v.version, ...probe(v.video, ctx.ffprobe), files: versionFiles(v) }));
  // Post-process = from the source card (V1 registered) to the subtitle + cover version (V2 registered),
  // both from the Host's own task record.
  const v1At = versionTimes.find((v) => v.count >= 1)?.ms ?? null;
  const v2At = versionTimes.find((v) => v.count >= 2)?.ms ?? null;
  const lastRows = phases.at(-1)?.rows;
  const finalPhase = Array.isArray(lastRows) ? lastRows.map((r) => r.sd_phase).join(',') : String(lastRows?.error ?? 'NO_LEDGER');
  const seedance = pipelines(record).filter((p) => p.kind === 'seedance' || /^seedance:/.test(p.id)).at(-1) ?? null;
  const recordText = file && existsSync(file) ? readFileSync(file, 'utf8') : '';
  return { counts, submittedMs, taskRecord: file, versions, playable, v1At, v2At, postProcessMs: v1At !== null && v2At !== null ? v2At - v1At : null, finalPhase, seedance,
    renderTimeout: /RENDER_TIMEOUT/.test(recordText) };
}

// ---------------------------------------------------------------- the gates
export const GATES = {
  async A1(ctx) {
    const { run, result, totalMs } = await editRun(ctx, join(ctx.out, ctx.gateDir ?? 'A1'));
    try {
      const j = judgeEdit(ctx, run, result);
      return verdict('A1', 'Edit sentence', [
        check('first tool ≤ 60 s', result.firstToolMs !== null && result.firstToolMs <= MIN, `${result.firstToolMs} ms`),
        ...j.checks,
        check(`card ≤ ${ctx.media.kind === 'full' ? '20 min' : '20 min (not the full set; the D5 limit applies to the full set)'}`, totalMs <= 20 * MIN, `${Math.round(totalMs / 1000)} s`),
      ], { stages: run.stages, counts: run.mock.counts(), evidence: [j.taskRecord, join(run.dir, 'events.ndjson')], egress: run.egress() });
    } finally { await run.close(); }
  },

  async A2(ctx) {
    const { run, results, phases, versionTimes, t0 } = await generationRun(ctx, join(ctx.out, ctx.gateDir ?? 'A2'));
    try {
      const g = generationJudgement(ctx, run, results, phases, t0, versionTimes);
      const v1 = g.playable[0];
      return verdict('A2', 'Generation sentence', [
        check('SUBMITTED ≤ 2 min', g.submittedMs !== null && g.submittedMs <= 2 * MIN, g.submittedMs === null ? 'no accepted Create' : `${g.submittedMs} ms`),
        check('exactly 1 Create', g.counts.ark_create_requests === 1, `${g.counts.ark_create_requests} Create requests`),
        check('playable source card (V1)', !!v1?.ok, v1 ? `V${v1.version} ${v1.reason ?? 'ok'}` : `no version registered (ledger ${g.finalPhase}; pipeline ${g.seedance?.status ?? '?'} ${g.seedance?.data?.lastError?.code ?? ''})`),
        check('subtitles + cover as a new version', g.playable.length >= 2 && g.playable.at(-1).ok && g.playable.at(-1).files.covers.length > 0 && g.playable.at(-1).files.subtitles.length > 0,
          `${g.playable.length} version(s)`),
        check('post-process ≤ 30 s (V1 → subtitle/cover version)', g.postProcessMs !== null && g.postProcessMs <= 30_000, g.postProcessMs === null ? `not observed (V1 at ${g.v1At ?? '—'} ms, V2 at ${g.v2At ?? '—'} ms)` : `${g.postProcessMs} ms`),
        check('no RENDER_TIMEOUT in the task record', !g.renderTimeout, g.renderTimeout ? 'RENDER_TIMEOUT recorded' : ''),
      ], { stages: run.stages, counts: g.counts, phases, versionTimes, evidence: [g.taskRecord, join(run.dir, 'mock-calls.json')], egress: run.egress() });
    } finally { await run.close(); }
  },

  async A3(ctx) {
    // Change the subtitle style and 大陈's 人设 while A1 runs; the running task keeps its snapshot.
    let changed = null;
    const { run, result } = await editRun(ctx, join(ctx.out, 'A3'), {
      beforeSentence: async (r) => {
        setTimeout(async () => {
          try {
            const roles = (await r.host.client.route('/api/baishang/characters')).body;
            const dachen = roles.config?.characters?.find((c) => c.name === '大陈');
            const upd = await r.host.client.route('/api/baishang/characters', { method: 'POST', body: { action: 'updateCharacter', expectedRevision: roles.revision, id: dachen?.id, character: { name: '大陈', description: 'A3 修改后的人设：只保留结论。' } } });
            // Which pipelines were running at the moment the change landed (from the Host's own records).
            const running = readdirSync(join(r.paths.dataRoot, 'agent-host', 'task-records')).flatMap((f) => {
              try { return pipelines(JSON.parse(readFileSync(join(r.paths.dataRoot, 'agent-host', 'task-records', f), 'utf8'))).filter((p) => /RUNNING|IN_PROGRESS|ACTIVE/.test(String(p.status))).map((p) => `${p.id}:${p.status}@${p.stage ?? ''}`); } catch { return []; }
            });
            changed = { at: Date.now(), status: upd.status, running };
          } catch (error) { changed = { error: error.message }; }
        }, ctx.a3ChangeAfterMs ?? 3000);
      },
    });
    try {
      const { record } = run.taskRecord(result.sessionId);
      // SNAPSHOT-CONTRACT v1.1 §2: record.settingsSnapshots[<pipelineId>]; older names kept for older candidates.
      const snapshotOf = (rec) => { const all = Object.values(rec?.settingsSnapshots ?? {}); return all.at(-1) ?? rec?.snapshot ?? rec?.settingsSnapshot ?? rec?.taskSettings ?? null; };
      const snapshot = snapshotOf(record);
      const second = await runSentence({ client: run.host.client, text: EDIT_SENTENCE, eventsFile: join(run.dir, 'events-2.ndjson'), timeoutMs: ctx.editLimitMs });
      const next = run.taskRecord(second.sessionId).record;
      const nextSnapshot = snapshotOf(next);
      // The 人设 the task used: roles[].persona (contract); the whole snapshot as a fallback.
      const text = (s) => JSON.stringify((s && Array.isArray(s.roles) ? s.roles.map((r) => r.persona) : s) ?? '');
      return verdict('A3', 'Snapshot isolation', [
        check('settings changed during the task', changed?.status === 200, JSON.stringify(changed)),
        check('the change landed while a pipeline was running', (changed?.running?.length ?? 0) > 0, changed?.running?.join(', ') || 'no running pipeline at the change'),
        check('running task has a settings snapshot', !!snapshot && snapshot !== 'LEGACY', snapshot ? (snapshot === 'LEGACY' ? 'LEGACY' : `${snapshot.schema ?? 'present'}`) : 'no settingsSnapshots in the task record (SR-01 not present)'),
        check('running task kept the old 人设', !!snapshot && text(snapshot).includes(SEEDED_PERSONA) && !text(snapshot).includes('A3 修改后的人设'), snapshot ? (text(snapshot).includes(SEEDED_PERSONA) ? '' : 'the old 人设 is not in the snapshot') : ''),
        check('next task uses the new 人设', !!nextSnapshot && text(nextSnapshot).includes('A3 修改后的人设'), nextSnapshot ? '' : 'no snapshot in the next task record'),
      ], { stages: run.stages, counts: run.mock.counts(), evidence: [run.taskRecord(result.sessionId).file], egress: run.egress() });
    } finally { await run.close(); }
  },

  async A4(ctx) {
    // 人设-only role: no Ark IDs and no Ark credential. The edit completes; generation is refused by readiness.
    const { run, result } = await editRun(ctx, join(ctx.out, 'A4'), { provider: false,
      roles: [{ name: '大陈', description: '知识类博主，讲话直接、爱用生活例子解释原理。' }] });
    try {
      const j = judgeEdit(ctx, run, result);
      const readiness = await run.host.client.route('/api/baishang/readiness/check', { method: 'POST', body: { pipeline: 'generation', roles: ['大陈'] } });
      const items = readiness.body?.items ?? [];
      const blocked = items.find((i) => i.id === 'role_avatar_voice' && i.state === 'blocked');
      run.router.set(generationScript({ characters: ['大陈'] }));
      const gen = await runSentence({ client: run.host.client, text: '生成大陈15秒的视频，讲今天的拍摄安排。', eventsFile: join(run.dir, 'events-gen.ndjson'), timeoutMs: 2 * MIN });
      return verdict('A4', '人设-only role', [
        ...j.checks.map((c) => ({ ...c, name: `edit: ${c.name}` })),
        check('readiness check answers', readiness.status === 200, `HTTP ${readiness.status}`),
        check('generation blocked on 短剧角色', !!blocked && blocked.page === 'characters', blocked ? `${blocked.code}` : 'no blocked role_avatar_voice item'),
        check('no Create for the refused generation', run.mock.counts().ark_create_requests === 0, `${run.mock.counts().ark_create_requests} Create`),
        check('refusal names 短剧角色', /短剧角色/.test(JSON.stringify(gen.events.filter((e) => e.type === 'tool/result'))), 'tool result text'),
      ], { stages: run.stages, counts: run.mock.counts(), evidence: [j.taskRecord], egress: run.egress() });
    } finally { await run.close(); }
  },

  async A5(ctx) { return postProcessFailureGate(ctx, 'A5', 'Post-process failure'); },

  async A6(ctx) {
    // Chat A's GATE-A6-FOR-CHAT-B.md: four billing failure modes, judged with the production front door.
    const checks = [];
    const extra = { stages: [], evidence: [], billing: {} };
    const ALL_MODES = ['start-down', 'long', 'slow', 'empty'];
    const modes = new Set(ctx.a6Modes ?? ALL_MODES);
    const unknownModes = [...modes].filter((m) => !ALL_MODES.includes(m));
    if (unknownModes.length) checks.push(check('A6 modes are known', false, `unknown mode(s) ${unknownModes.join(', ')}; the modes are ${ALL_MODES.join(', ')}`));
    const missing = ALL_MODES.filter((m) => !modes.has(m));
    if (missing.length) checks.push(check('all four modes run', null, `not run: ${missing.join(', ')} (--a6-modes); A6 needs all four`));
    // The gate's long outage is 5 minutes (chat A's GATE-A6). A shorter one is a development run.
    if (modes.has('long')) checks.push(check('the long outage lasts the gate\'s 5 minutes', ctx.billingLongMs >= 300_000 ? true : null, `${Math.round(ctx.billingLongMs / 1000)} s (--billing-long-s)`));
    const fixture = (run) => run.placed.find((p) => /\.mp4$/i.test(p)) ?? null;
    const between = (run, t1, t2, pred) => run.mock.calls.filter((c) => { const t = Date.parse(c.at); return t >= t1 && t <= t2 && pred(c); }).length;
    const isAuth = (c) => c.path === '/v1/billing/authorizations';
    const isUsage = (c) => c.path === '/v1/billing/usage-events';
    const isModel = (c) => c.host === 'api.deepseek.com' && c.method === 'POST';
    const messageOf = (r) => String(r.turnEnd?.reason?.error?.message ?? '');
    const tagOf = (r) => /\[front_door=([^\]]+)\]/.exec(JSON.stringify(r.turnEnd ?? {}))?.[1] ?? null;
    const facts = (tag) => Object.fromEntries(String(tag ?? '').split(';').map((kv) => kv.split('=')).filter((x) => x.length === 2));
    async function retryOnce(run, r) {
      const endEvent = r.events.filter((e) => e.type === 'turn/end').at(-1);
      if (!endEvent) return { error: 'no failed turn' };
      const offer = await run.host.client.call('session/retryFailedTurn', { sessionId: r.sessionId, failedEndSeq: endEvent.seq, action: 'inspect' }).catch((e) => ({ error: e.code ?? e.message }));
      const note = (name, value) => { try { writeFileSync(join(run.dir, name), JSON.stringify(value, null, 2)); } catch { /* evidence only */ } };
      note('retry-offer.json', offer);
      if (!offer?.available) return { offer };
      const t = Date.now();
      const after = await run.host.client.call('session/retryFailedTurn', { sessionId: r.sessionId, failedEndSeq: endEvent.seq, action: 'retry', offerId: offer.offerId, requestId: offer.requestId, userMessageId: offer.userMessageId }).catch((e) => ({ error: e.code ?? e.message }));
      note('retry-after.json', after);
      if (after?.error || (after?.available === false && !after?.consumed)) { r.stopFollowing?.(); return { offer, after, retriedEnd: null, authorizations: 0, usage: 0, firstAuth: null, again: null, secondAuthorizations: 0 }; }
      // The retry "completes": the retried turn ends, without an error (seen on the still-open session stream).
      const retriedEnd = await waitFor(() => (r.live ?? []).find((e) => e.type === 'turn/end' && e.seq > endEvent.seq) ?? null, { timeoutMs: 3 * MIN, everyMs: 1000 });
      r.stopFollowing?.();
      const firstAuth = run.mock.billingRecords().filter((b) => b.createdAt >= t).sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;
      const authorizations = between(run, t, Date.now(), isAuth), usage = between(run, t, Date.now(), isUsage);
      // Chat A (GATE-A6-RERUN): a second retry of the same failure is refused as consumed and starts nothing.
      const t2 = Date.now();
      const again = await run.host.client.call('session/retryFailedTurn', { sessionId: r.sessionId, failedEndSeq: endEvent.seq, action: 'retry', offerId: offer.offerId, requestId: offer.requestId, userMessageId: offer.userMessageId }).catch((e) => ({ error: e.code ?? e.message }));
      await new Promise((ok) => setTimeout(ok, 5000));
      const secondAuthorizations = between(run, t2, Date.now(), isAuth);
      return { offer, after, retriedEnd: retriedEnd?.data?.reason ?? null, authorizations, usage, firstAuth, again, secondAuthorizations };
    }
    // `waivable`: the owner may waive exactly "no retry offered" (lib/waivers.mjs retryNotOffered); an offered retry,
    // an inspect that failed, or a malformed answer is never waivable.
    const notOffered = (res) => (retryNotOffered(res) ? { waivable: 'billing-retry' } : {});
    const retryCheck = (name, res) => ({ ...notOffered(res), ...check(name, !!res.offer?.available && !res.after?.error && res.usage > 0 && !!res.retriedEnd && res.retriedEnd.kind !== 'error',
      !res.offer?.available ? `no retry offered (${res.offer?.reason ?? res.offer?.error ?? res.error ?? 'none'})`
        : (res.after?.error || !res.after?.consumed) ? `offered (${JSON.stringify(res.offer).slice(0, 160)}), but the retry was refused: ${res.after?.error ?? JSON.stringify(res.after)}`
        : `${JSON.stringify(res.after).slice(0, 100)}; retried turn ${res.retriedEnd ? `ended ${res.retriedEnd.kind}${res.retriedEnd.error ? ' ' + (res.retriedEnd.error.code ?? '') : ''}` : 'did not end in 3 min'}`) });
    const secondRetryCheck = (name, res) => check(name, res.offer?.available && !res.after?.error ? res.secondAuthorizations === 0 && (res.again?.consumed === true || /CONSUMED/i.test(String(res.again?.reason ?? res.again?.error ?? ''))) : 'NA',
      res.offer?.available && !res.after?.error ? `${JSON.stringify(res.again).slice(0, 140)}; ${res.secondAuthorizations} new authorization(s)` : 'not reached: no first retry ran');
    // Chat A asks for the turn's assistant/attempt event when error.code is not the billing code.
    const attemptOf = (r) => { const e = r.events.find((x) => x.type === 'assistant/attempt'); return e ? ` | assistant/attempt: ${JSON.stringify(e).slice(0, 400)}` : ''; };
    const openA6 = async (name) => {
      const run = await openRun(join(ctx.out, `A6-${name}`), { tree: ctx.tree, linuxDev: ctx.linuxDev, media: ctx.media, arkClip: ctx.arkClip });
      return run;
    };
    const finish = async (run, name) => { extra.stages.push(...run.stages.map((st) => ({ ...st, name: `${name}:${st.name}` }))); extra.evidence.push(join(run.dir, 'events.ndjson')); await run.close(); };

    // (1) App start with the billing server down, then a 10 s outage at the sentence.
    if (modes.has('start-down')) {
      const run = await openA6('start-down-10s');
      try {
        await run.boot(); await run.seed();
        // Quit, then start the App again while the billing server is down.
        run.billingOutage(10 * MIN);
        const started = await run.restart({ kill: false }).then(() => true, (e) => e.code ?? e.message);
        checks.push(check('start with the billing server down: the App starts', started === true, started === true ? `boot ${run.stages.find((x) => x.name === 'boot-2')?.ms} ms` : String(started)));
        if (started === true) {
          const ask = () => run.host.client.route('/api/baishang/readiness/check', { method: 'POST', body: { pipeline: 'edit' } });
          // Keep polling for 30 s; a 404 (no readiness route) is final, any other non-200 is retried.
        const health = await waitFor(async () => { const r = await ask().catch(() => ({ status: 0 })); const i = r.body?.items?.find((x) => x.id === 'model_reachable'); return r.status === 404 ? { status: 404 } : r.status === 200 && i?.state === 'blocked' ? i : null; }, { timeoutMs: 30_000, everyMs: 2000 })
            ?? { last: (await ask()).body?.items?.find((x) => x.id === 'model_reachable') };
          checks.push(check('start down: health blocked MEMBERSHIP_BILLING_UNREACHABLE on page account (seen through readiness)',
            health?.state === 'blocked' && health.code === 'MEMBERSHIP_BILLING_UNREACHABLE' && health.page === 'account',
            health?.status ? `readiness HTTP ${health.status}` : JSON.stringify(health).slice(0, 200)));
          run.endBillingOutage();
          // Recorded, not judged (chat A: health re-checks once a minute; the session's own recovery is the session
          // owner's): does model_reachable leave blocked, and does a chat open, without a restart? Both polled together.
          const tUp = Date.now();
          let back = null, recovered = null, lastBlocked = null;
          await waitFor(async () => {
            if (!back) { const r = await ask().catch(() => ({ status: 0 })); const i = r.body?.items?.find((x) => x.id === 'model_reachable'); if (i && i.state !== 'blocked') back = { ...i, ms: Date.now() - tUp }; else if (i) lastBlocked = `${i.code} (+${Math.round((Date.now() - tUp) / 1000)} s)`; }
            if (!recovered) recovered = await run.host.client.call('session/create', {}).then(() => ({ ms: Date.now() - tUp }), () => null);
            return back && recovered;
          }, { timeoutMs: 125_000, everyMs: 3000 });
          const probes = run.mock.calls.filter((c) => c.host === 'bot8.ssslemon.com' && c.probe && Date.parse(c.at) >= tUp).map((c) => `+${Math.round((Date.parse(c.at) - tUp) / 1000)} s ${c.status}`);
          checks.push(check('after the start-down: model_reachable leaves blocked once the server is back (recorded only; health re-checks once a minute)', 'NA',
            `${back ? `${back.state} ${back.code ?? ''} after ${back.ms} ms` : `still blocked after 125 s, last ${lastBlocked}`}; billing probes answered since: ${probes.join(', ') || 'none'}`));
          checks.push(check('after the start-down: membership comes back without a restart (recorded only)', 'NA', recovered ? `yes, a chat opens after ${recovered.ms} ms` : 'no, not within 125 s; the App is restarted with the server up for the 10 s mode'));
          if (!recovered) await run.restart({ kill: false });
          run.router.set(editScript({ fixturePath: fixture(run) }));
          run.billingOutage(10_000, { mode: 'refuse' });
          const t = Date.now();
          const r = await run.stage('sentence', () => runSentence({ client: run.host.client, text: EDIT_SENTENCE, eventsFile: join(run.dir, 'events.ndjson'), timeoutMs: 5 * MIN }));
          const first = run.mock.billingRecords().filter((b) => b.createdAt >= t).sort((a, b) => a.createdAt - b.createdAt)[0];
        const refused = run.faultLog().filter((f) => f.fault === 'billing-refused' && Date.parse(f.at) >= t && Date.parse(f.at) <= t + 10_000).length;
        checks.push(check('10 s outage: the turn\'s billing calls met the outage (refused connects in the window)', refused > 0, `${refused} refused`));
          const modelForFirst = first ? run.mock.calls.filter((c) => isModel(c) && c.authorizationId === first.authorizationId).length : 0;
          checks.push(check('10 s outage: the edit starts (first tool called)', r.toolNames.length > 0, r.toolNames.length ? `first tool after ${r.firstToolMs} ms` : `turn ended ${r.turnErrorCode ?? 'no error'}`));
          checks.push(check('10 s outage: the first model step has 1 authorization, 1 model request, 1 usage record',
            !!first && first.replays === 0 && modelForFirst === 1 && first.usageCount === 1,
            first ? `authorization replays ${first.replays}, model requests ${modelForFirst}, usage ${first.usageCount} (first step ${Date.parse(run.mock.calls.find(isAuth)?.at ?? 0) - t} ms after the prompt)` : 'no authorization reached the server'));
        }
      } finally { await finish(run, 'start-down-10s'); }
    }
    // (2) Long outage: one honest error naming the billing server; the original is sent once more when it is back.
    if (modes.has('long')) {
      const run = await openA6('long');
      try {
        await run.boot(); await run.seed();
        run.router.set(editScript({ fixturePath: fixture(run) }));
        // The chat is opened first (as in the slow and empty modes): the time judged is the turn's own, from the prompt.
        const session = await run.host.client.call('session/create', {});
        const t0 = run.billingOutage(ctx.billingLongMs, { mode: 'refuse' }) - ctx.billingLongMs;
        const r = await run.stage('sentence', () => runSentence({ client: run.host.client, sessionId: session.sessionId, text: EDIT_SENTENCE, eventsFile: join(run.dir, 'events.ndjson'), timeoutMs: ctx.billingLongMs + 2 * MIN, keepFollowing: true }));
        const tErr = Date.now();
        const endEv = r.events.filter((e) => e.type === 'turn/end').at(-1);
        const errMs = endEv && Number.isFinite(endEv._receivedMs) ? endEv._receivedMs - r.promptedAtMs : tErr - r.promptedAt;
        const refusedTries = run.faultLog().filter((f) => f.fault === 'billing-refused' && Date.parse(f.at) >= t0 && Date.parse(f.at) <= tErr).length;
        const tag = facts(tagOf(r));
        const errorEnds = r.events.filter((e) => e.type === 'turn/end' && e.data?.reason?.kind === 'error').length;
        checks.push(check('long outage: one error turn', errorEnds === 1, `${errorEnds} error turn(s)`));
        checks.push(check('long outage: the error names the billing server (message)', /^MEMBERSHIP_BILLING_UNREACHABLE\b/.test(messageOf(r)), messageOf(r).slice(0, 120) || 'no message'));
        checks.push(check('long outage: error.code MEMBERSHIP_BILLING_UNREACHABLE (FRONT-DOOR-ERRORS v1.2 §2)', r.turnErrorCode === 'MEMBERSHIP_BILLING_UNREACHABLE', r.turnErrorCode === 'MEMBERSHIP_BILLING_UNREACHABLE' ? r.turnErrorCode : `${r.turnErrorCode ?? 'none'}${attemptOf(r)}`));
        // FRONT-DOOR-ERRORS v1.2 §2: a billing-hop turn error carries no tag (the facts stay in the Host). Judged only if a tag is there.
        checks.push(tagOf(r) ? check('long outage: facts hop=billing, phase=connect, sent=not_sent, retried=2', tag.hop === 'billing' && tag.phase === 'connect' && tag.sent === 'not_sent' && tag.retried === '2', tagOf(r))
          : check('long outage: front-door facts (v1.2: kept in the Host for the billing hop; not visible on the turn)', 'NA', 'no tag on a billing-hop error, as v1.2 says'));
        // Chat A: about 12 s (attempts at 0, 4 and 12 s), "up to about 15 s" when the before-step health
        // re-check waits its 3 s. The limit allows 1 s of scheduling on top of that.
        checks.push(check('long outage: the error within about 15 s of the prompt (≤ 16 s)', errMs <= 16_000, `${errMs} ms`));
        // Refused connects never reach the mock, so 0 / 0 / 0 alone proves little: the guard's log shows the tries.
        checks.push(check('long outage: the turn tried the billing server (refused connects logged)', refusedTries > 0, `${refusedTries} refused`));
        checks.push(check('long outage: 0 authorizations, 0 model requests, 0 usage records', between(run, t0, tErr, isAuth) + between(run, t0, tErr, isUsage) + between(run, t0, tErr, isModel) === 0,
          `${between(run, t0, tErr, isAuth)} / ${between(run, t0, tErr, isModel)} / ${between(run, t0, tErr, isUsage)}`));
        await waitFor(() => Date.now() >= run.billingDownUntil, { timeoutMs: ctx.billingLongMs + MIN, everyMs: 1000 });
        const res = await retryOnce(run, r);
        extra.billing.long = res;
        checks.push(retryCheck('long outage: when it is back, one 「重试原请求」 sends the original once more', res));
        checks.push(secondRetryCheck('long outage: a second retry is refused (consumed) and starts nothing', res));
        // Not reached when no retry was offered (like the second retry): recorded, so only the two retry checks can be waived.
        checks.push(check('long outage: the retried step has exactly 1 authorization and 1 usage record', retryNotOffered(res) ? 'NA' : !!res.firstAuth && res.firstAuth.usageCount === 1 && res.firstAuth.replays === 0,
          retryNotOffered(res) ? 'not reached: no retry was offered' : res.firstAuth ? `usage ${res.firstAuth.usageCount}, replays ${res.firstAuth.replays}` : 'no retried step'));
      } finally { await finish(run, 'long'); }
    }
    // (3) Slow 30 s: the step completes after the slow answer, with no automatic re-send.
    if (modes.has('slow')) {
      const run = await openA6('slow30');
      try {
        await run.boot(); await run.seed();
        run.router.set(editScript({ fixturePath: fixture(run) }));
        const session = await run.host.client.call('session/create', {});
        const tSlow = Date.now();
        // The turn starts two verifies at once (its main step and the session title; chat A, GATE-A6-RERUN point 3):
        // both are slowed, so the main step's verify is always one of them, whichever arrives first.
        run.mock.faults.billingSlowNextCount = 2;
        run.mock.faults.billingSlowNextMs = 30_000;
        const r = await run.stage('sentence', () => runSentence({ client: run.host.client, sessionId: session.sessionId, text: EDIT_SENTENCE, eventsFile: join(run.dir, 'events.ndjson'), timeoutMs: 5 * MIN }));
        const slowed = run.mock.calls.filter((c) => c.slowMs && Date.parse(c.at) >= tSlow);
        const answered = slowed.filter((c) => c.status === 200 && !c.clientAborted);
        const abandoned = slowed.filter((c) => c.clientAborted);
        // A re-send needs the first attempt to be given up: none of the turn's authorizations may be replayed.
        const replays = run.mock.billingRecords().reduce((n, b) => n + b.replays, 0);
        checks.push(check('slow 30 s: the step completes after the slow answer (first tool called, after ≥ 30 s)', r.toolNames.length > 0 && r.firstToolMs >= 30_000,
          r.toolNames.length ? `first tool after ${r.firstToolMs} ms` : `turn ended ${r.turnErrorCode ?? 'no error'}`));
        checks.push(check('slow 30 s: a slow request was waited for and answered; no authorization replayed', answered.length > 0 && replays === 0,
          `${slowed.length} slowed (${slowed.map((c) => `${c.method} ${c.path} ${c.status}${c.clientAborted ? ' abandoned' : ''}`).join(', ') || 'none'}); ${replays} authorization replay(s)`));
        checks.push(check('slow 30 s: slowed requests the client gave up (recorded; an auxiliary call such as the title may be dropped)', 'NA', `${abandoned.length}`));
      } finally { await finish(run, 'slow30'); }
    }
    // (4) Empty reply after 5 s on every request: one honest NO_REPLY, never re-sent; then the retry works.
    if (modes.has('empty')) {
      const run = await openA6('empty-reply');
      try {
        await run.boot(); await run.seed();
        run.router.set(editScript({ fixturePath: fixture(run) }));
        // The chat is opened first, so the window holds only the sentence's own billing traffic.
        const session = await run.host.client.call('session/create', {});
        run.mock.faults.billingDropHoldMs = 5000;
        const t0 = Date.now();
        run.billingOutage(10 * MIN, { mode: 'drop' });
        const r = await run.stage('sentence', () => runSentence({ client: run.host.client, sessionId: session.sessionId, text: EDIT_SENTENCE, eventsFile: join(run.dir, 'events.ndjson'), timeoutMs: 3 * MIN, keepFollowing: true }));
        const tErr = Date.now();
        run.endBillingOutage(); run.mock.faults.billingDropHoldMs = 0;
        const errorEnds = r.events.filter((e) => e.type === 'turn/end' && e.data?.reason?.kind === 'error').length;
        checks.push(check('empty reply: one error turn', errorEnds === 1, `${errorEnds} error turn(s)`));
        const tag = facts(tagOf(r));
        const me = between(run, t0, tErr, (c) => c.path === '/v1/me');
        checks.push(check('empty reply: the error says no reply (message)', /^MEMBERSHIP_BILLING_NO_REPLY\b/.test(messageOf(r)), messageOf(r).slice(0, 120) || 'no message'));
        checks.push(check('empty reply: error.code MEMBERSHIP_BILLING_NO_REPLY (FRONT-DOOR-ERRORS v1.2 §2)', r.turnErrorCode === 'MEMBERSHIP_BILLING_NO_REPLY', r.turnErrorCode === 'MEMBERSHIP_BILLING_NO_REPLY' ? r.turnErrorCode : `${r.turnErrorCode ?? 'none'}${attemptOf(r)}`));
        checks.push(tagOf(r) ? check('empty reply: facts sent=maybe_sent, retried=0', tag.sent === 'maybe_sent' && tag.retried === '0', tagOf(r))
          : check('empty reply: front-door facts (v1.2: kept in the Host for the billing hop; not visible on the turn)', 'NA', 'no tag on a billing-hop error, as v1.2 says'));
        checks.push(check('empty reply: no authorization, no model call', between(run, t0, tErr, isAuth) === 0 && between(run, t0, tErr, isModel) === 0,
          `authorizations ${between(run, t0, tErr, isAuth)}, model ${between(run, t0, tErr, isModel)}`));
        // Chat A expects two /v1/me (one verify, 79's single re-read). In the App a turn starts two verifies at
        // once (seen on 79 and with chat A's patch), so the count is recorded, not judged.
        checks.push(check('empty reply: /v1/me requests in the window (recorded)', 'NA', `${me}`));
        const res = await retryOnce(run, r);
        extra.billing.emptyReply = res;
        checks.push(retryCheck('empty reply: the retry works once the server answers', res));
        checks.push(secondRetryCheck('empty reply: a second retry is refused (consumed) and starts nothing', res));
      } finally { await finish(run, 'empty-reply'); }
    }
    return verdict('A6', 'Billing outage (chat A GATE-A6 modes)', checks, extra);
  },

  async A7(ctx) {
    const checks = [];
    // (a) one home per setting: the plan editor in settings pages vs the video card (bundle scan).
    const homes = planHomes(ctx.tree);
    // A UI property: recorded here, judged by chat D's UI acceptance (see planHomes).
    const m = homes.markers;
    checks.push(check('plan home (UI; judged by chat D\'s UI acceptance, not here)', 'NA',
      `settings pages point to the card (「在视频卡片中编辑」): ${m.settingsPointsToCard ? 'yes' : 'no'}; the card saves the plan (savePlan): ${m.cardSavesPlan ? 'yes' : 'no'}; 短剧角色 hosts the plan slot: ${m.charactersHostsPlanSlot ? 'yes' : 'no'}`));
    // (b) three generations at once, capacity 2, one mocked 429 on Create.
    // While the third job waits (QUEUED), ask each task for its status the way the member would.
    const { run, phases, during } = await generationRun(ctx, join(ctx.out, 'A7'), { sessions: 3, faults: { arkCreate429: 1, arkSucceedAfterMs: 60_000 }, waitMs: 8 * MIN,
      afterSentences: async (r, results) => {
        const queued = await waitFor(async () => { const rows = await arkRows(r.paths); return Array.isArray(rows) && rows.some((x) => x.sd_phase === 'QUEUED') ? rows : null; }, { timeoutMs: 2 * MIN });
        if (!queued) return { queued: false, statuses: [] };
        const statuses = [];
        for (const res of results) statuses.push(await statusTurn(r, res.sessionId).catch((e) => `ERROR ${e.message}`));
        return { queued: true, statuses };
      } });
    try {
      const counts = run.mock.counts();
      const maxGenerating = Math.max(0, ...phases.map((p) => Array.isArray(p.rows) ? p.rows.filter((r) => ['SUBMITTING', 'GENERATING'].includes(r.sd_phase)).length : 0));
      const status = during?.statuses?.find((t) => /等待生成容量/.test(t)) ?? during?.statuses?.join(' / ') ?? '';
      checks.push(check('2 jobs run at once, never 3', maxGenerating === 2, `max ${maxGenerating} at once`));
      checks.push(check('a job reached QUEUED', !!during?.queued, during?.queued ? 'yes' : 'no job was QUEUED within 2 min'));
      checks.push(check('the queued job shows 等待生成容量 2 / 2 (asked while QUEUED)', /等待生成容量\s*2\s*\/\s*2/.test(status), status.slice(0, 200) || 'no status asked'));
      // Per job, from the Host's own ledger: every one of the 3 jobs holds exactly one accepted provider
      // task, and those are exactly the tasks the mock accepted. A job that died on the 429 has none.
      const rows = await arkRows(run.paths);
      const jobs = Array.isArray(rows) ? rows : [];
      const ledgerIds = jobs.map((r) => r.task_id).filter(Boolean);
      const accepted = run.mock.acceptedTaskIds();
      const perJob = jobs.length === 3 && ledgerIds.length === 3 && new Set(ledgerIds).size === 3 && accepted.length === 3 && accepted.every((id) => ledgerIds.includes(id));
      checks.push(check('429 retried; 1 accepted Create per job (3 jobs, 3 tasks, as the ledger records)', perJob && counts.ark_create_requests === 4,
        `${counts.ark_create_requests} requests, ${counts.ark_creates_accepted} accepted; ledger: ${jobs.map((r) => `${r.sd_phase}${r.task_id ? '' : ' (no task)'}`).join(', ') || 'none'}`));
      // Backoff: the 429'd job's next Create comes no sooner than retry-after (1 s). The three jobs send the
      // same body, so the gap is judged only when every job got its task (the retry exists).
      // The three jobs send the same body, so the retry is found by order: the 429 hits one of the two jobs
      // that start at once; the other is accepted at once; the third waits in QUEUED until a slot frees
      // (60 s here). So, when a job was QUEUED, the 2nd accepted Create after the 429 is the retry.
      const creates = run.mock.calls.filter((c) => c.host === 'ark.cn-beijing.volces.com' && c.method === 'POST');
      const t429 = Date.parse(creates.find((c) => c.status === 429)?.at ?? NaN);
      const acceptedAfter = [...run.mock.arkTasks.values()].map((t) => t.createdAt).filter((t) => t > t429).sort((a, b) => a - b);
      const gapMs = acceptedAfter.length >= 2 ? acceptedAfter[1] - t429 : null;
      checks.push(perJob && during?.queued ? check('the 429\'d job is retried after its retry-after (≥ 1 s)', gapMs !== null && gapMs >= 900, gapMs === null ? 'no retry found' : `retry accepted ${gapMs} ms after the 429`)
        : check('the 429\'d job is retried after its retry-after (≥ 1 s)', 'NA', perJob ? 'not judged: no job was QUEUED, so the retry cannot be told apart' : 'not judged: the 429\'d job was not retried (see the check above)'));
      return verdict('A7', 'One home per setting', checks, { stages: run.stages, counts, phases, evidence: [join(run.dir, 'mock-calls.json')], planHomes: homes, egress: run.egress() });
    } finally { await run.close(); }
  },

  async A8(ctx) {
    const run = await openRun(join(ctx.out, 'A8'), { tree: ctx.tree, linuxDev: ctx.linuxDev, media: ctx.media, arkClip: ctx.arkClip,
      roles: [{ name: '大陈', description: '知识类博主。', arkPersonId: 'harness-person-dachen', arkVoiceId: 'harness-voice-dachen' },
        { name: '无人设', description: '' }, { name: '无音色', description: '有人设', arkPersonId: 'harness-person-x' }] });
    try {
      await run.boot(); await run.seed();
      const ask = async (body) => run.host.client.route('/api/baishang/readiness/check', { method: 'POST', body });
      const first = await ask({ pipeline: 'edit', roles: ['大陈'] });
      const checks = [check('readiness check exists', first.status === 200, `HTTP ${first.status}`)];
      if (first.status === 200) {
        // Owner decision 3 (READINESS-CONTRACT v1.2 §4a): the same request's last result comes back at once, with its time.
        const last = await run.host.client.route('/api/baishang/readiness/last', { method: 'POST', body: { pipeline: 'edit', roles: ['大陈'] } });
        checks.push(check('the last result of the same request answers at once (v1.2, owner decision 3)',
          last.status === 200 && last.body?.found === true && last.body?.checked_at === first.body?.checked_at,
          last.status === 200 ? `found ${last.body?.found}, checked_at ${last.body?.checked_at === first.body?.checked_at ? 'the same' : 'different'}` : `HTTP ${last.status}`));
        const item = (res, id, subject) => (res.body?.items ?? []).find((i) => i.id === id && (!subject || i.subject === subject));
        const red = (res, id, page, subject) => { const i = item(res, id, subject); return check(`${id}${subject ? ` (${subject})` : ''} red → ${page}`, i?.state === 'blocked' && i.page === page, i ? `${i.state} ${i.code} ${i.page}` : 'missing'); };
        checks.push(red(await ask({ pipeline: 'edit', roles: ['无人设'] }), 'role_persona', 'characters', '无人设'));
        checks.push(red(await ask({ pipeline: 'generation', roles: ['无音色'] }), 'role_avatar_voice', 'characters', '无音色'));
        rmSync(join(run.paths.workspaceRoot, 'materials'), { recursive: true, force: true });
        const noFolder = await ask({ pipeline: 'edit', roles: ['大陈'] });
        checks.push(red(noFolder, 'materials_folder', 'video-settings'));
        run.router.set(editScript({}));
        const r = await runSentence({ client: run.host.client, text: EDIT_SENTENCE, eventsFile: join(run.dir, 'events.ndjson'), timeoutMs: 5 * MIN });
        const rec = run.taskRecord(r.sessionId).record;
        // Not vacuous: the agent did try (produce_video was called), the Host's answer carries a readiness
        // code for the red folder, and no produce pipeline step ran.
        const produce = pipelines(rec).filter((p) => p.kind === 'produce' || /^produce/.test(p.id));
        const stepped = produce.filter((p) => (Array.isArray(p.steps) ? p.steps.length : 0) > 0 || /RUNNING|DONE/.test(String(p.status)));
        const results = JSON.stringify(r.events.filter((e) => e.type === 'tool/result'));
        const readinessCode = /MATERIALS_(NOT_SET|MISSING|NOT_DIRECTORY|ACCESS_DENIED|PATH_TOO_BROAD)/.exec(results)?.[0] ?? null;
        checks.push(check('red folder: produce_video was attempted', r.toolNames.includes('produce_video'), r.toolNames.join(',') || 'no tool called'));
        checks.push(check('red folder: the refusal carries the readiness code', !!readinessCode, readinessCode ?? 'no MATERIALS_* readiness code in the tool results (pre-task check not present)'));
        checks.push(check('a pipeline never starts on a red item', stepped.length === 0, stepped.length ? stepped.map((p) => `${p.id}:${p.status}`).join(', ') : 'no produce step ran'));
        checks.push(check('fonts red → video-settings', 'NA', 'no supported way to remove a font without touching the App or the system; covered by dev-b-settings/tests/readiness.test.mjs'));
      }
      // Credential: a fresh profile with roles but no Ark configuration.
      if (first.status === 200) {
        const bare = await openRun(join(ctx.out, 'A8-no-credential'), { tree: ctx.tree, linuxDev: ctx.linuxDev, provider: false,
          roles: [{ name: '大陈', description: '知识类博主。' }] });
        try {
          await bare.boot(); await bare.seed();
          const res = await bare.host.client.route('/api/baishang/readiness/check', { method: 'POST', body: { pipeline: 'generation', roles: ['大陈'] } });
          const i = (res.body?.items ?? []).find((x) => x.id === 'ark_credential');
          checks.push(check('ark_credential red → models', i?.state === 'blocked' && i.page === 'models', i ? `${i.state} ${i.code} ${i.page}` : 'missing'));
          const cant = await bare.host.client.route('/api/baishang/readiness/check', { method: 'POST', body: { pipeline: 'generation', roles: ['大陈'] } });
          checks.push(check('overall blocked while an item is red', cant.body?.state === 'blocked', cant.body?.state ?? 'none'));
        } finally { await bare.close(); }
      }
      return verdict('A8', 'Readiness panel', checks, { stages: run.stages, counts: run.mock.counts(), egress: run.egress() });
    } finally { await run.close(); }
  },

  async A9(ctx) {
    const profile = readFileSync(join(ctx.tree, 'profile-templates', 'profile-cordis.patch.yml'), 'utf8');
    // Static, per profile block (SR-09 scope as the reviewer settled it, 18 Oct 21:45): the edit and generation
    // blocks must not name the developer tools at all; no block may *run* them (an executable path such as
    // pythonPath). Read-only allowances in other blocks (publishing) are listed, not judged.
    const DEV_TOOLS = /\/Library\/Developer\/CommandLineTools|^\/usr\/bin\/python3|\bxcrun\b|\/Applications\/Xcode\.app/;
    const doc = yaml.load(profile);
    const { uses, allows } = devToolPaths(doc, DEV_TOOLS);
    // Owner, 19 Oct 08:55: T5 splits the runtime guard by lane. The edit/generation guard keeps its id (judged);
    // the publishing part moves to its own block (any id outside A9_BLOCKS, e.g. …-publish: listed, not judged).
    // A renamed edit/generation guard must not slip past the check, so its presence is required.
    const blockIds = pluginIds(doc);
    const judged = (h) => h.blocks.some((b) => A9_BLOCKS.includes(b));
    const hits = [...uses.map((h) => `${h.block} runs ${h.key}`), ...allows.filter(judged).map((h) => `${h.block} allows ${h.key}`)];
    const launchers = join(ctx.tree, 'baishang-entry', 'app');
    for (const rel of ['video-settings.mjs', 'agent-host/lib/profile-paths.mjs']) {
      const f = join(launchers, rel);
      if (existsSync(f)) { const m = /\/Library\/Developer\/CommandLineTools|\/usr\/bin\/python3|\bxcrun\b/.exec(readFileSync(f, 'utf8')); if (m) hits.push(`baishang-entry/app/${rel}: ${m[0]}`); }
    }
    const listed = allows.filter((h) => !judged(h)).map((h) => h.block);
    const machineHasClt = process.platform === 'darwin' ? spawnSync('xcode-select', ['-p']).status === 0 : null;
    const checks = [check('the edit and generation path does not depend on developer tools (profile and launchers)', hits.length === 0, hits.join('; ') || 'none'),
      check('the edit and generation runtime guard is in the profile (baishang-employee-runtime-guard)', blockIds.has('baishang-employee-runtime-guard'),
        blockIds.has('baishang-employee-runtime-guard') ? 'present' : 'missing: if T5 renamed it in the split, A9_BLOCKS must name the new id')];
    if (listed.length) checks.push(check('developer-tool allowances outside the edit and generation blocks (not judged; SR-09 scope)', 'NA', [...new Set(listed)].join(', ')));
    if (machineHasClt !== false) {
      // The dynamic half needs a Mac without Command Line Tools; this machine cannot prove it.
      const why = machineHasClt === null ? 'not a Mac' : 'this Mac has Command Line Tools; run the harness on a Mac without them (e.g. the M4 Mac mini)';
      if (hits.length || !blockIds.has('baishang-employee-runtime-guard')) return verdict('A9', 'Clean Mac', checks, { stages: [] });
      return { id: 'A9', title: 'Clean Mac', status: 'NOT_RUN', reason: `static check passed; ${why}`,
        staticCheckPassed: true, dynamicCheck: machineHasClt === true ? 'CLT_PRESENT' : 'NOT_MAC',
        checks: [...checks, check('A1 and A2 on a clean Mac', 'NA', why)], stages: [] };
    }
    checks.push(check('A1 and A2 on this clean Mac', null, 'judge with A1 and A2 in this same run (this Mac has no Command Line Tools)'));
    return verdict('A9', 'Clean Mac', checks, { stages: [] });
  },

  async A10() {
    return { id: 'A10', title: 'Regression', status: 'NOT_RUN', reason: 'the harness does not run other suites; T5 runs addendum 11 G6 (C-9, E, D, A, B suites) and records them next to this report', checks: [], stages: [] };
  },

  async G1(ctx) {
    // Addendum 11 G1 = A2 in full (SUBMITTED, 1 Create, V1, subtitle/cover version, post-process, no RENDER_TIMEOUT).
    const gate = await GATES.A2({ ...ctx, gateDir: 'G1' });
    return verdict('G1', 'Generation sentence (addendum 11)', gate.checks, { stages: gate.stages, counts: gate.counts, phases: gate.phases, evidence: gate.evidence });
  },

  async G2(ctx) {
    // Addendum 11 G2 = A1 in full (first tool, DONE, playable, cover, subtitles, card time).
    const gate = await GATES.A1({ ...ctx, gateDir: 'G2' });
    return verdict('G2', 'Edit sentence (addendum 11)', gate.checks, { stages: gate.stages, counts: gate.counts, evidence: gate.evidence });
  },

  async G3(ctx) {
    // The session stays followed across the retry, as the open chat window does.
    const { run, result } = await editRun(ctx, join(ctx.out, 'G3'), { keepFollowing: true, beforeSentence: async (r) => { r.mock.faults.providerTransportFailures = 1; r.mock.faults.providerTransportDelayMs = ctx.transportHoldMs; }, timeoutMs: 5 * MIN });
    try {
      const endEvent = result.events.filter((e) => e.type === 'turn/end').at(-1);
      const offer = endEvent ? await run.host.client.call('session/retryFailedTurn', { sessionId: result.sessionId, failedEndSeq: endEvent.seq, action: 'inspect' }).catch((e) => ({ error: e.code ?? e.message })) : null;
      const usageBefore = run.mock.counts().usage_records;
      let retry = null, after = null;
      if (offer?.available) {
        retry = await run.host.client.call('session/retryFailedTurn', { sessionId: result.sessionId, failedEndSeq: endEvent.seq, action: 'retry', offerId: offer.offerId, requestId: offer.requestId, userMessageId: offer.userMessageId }).catch((e) => ({ error: e.code ?? e.message }));
        after = await waitFor(() => { const rec = run.taskRecord(result.sessionId).record; const p = pipelines(rec).filter((x) => x.kind === 'produce' || /^produce/.test(x.id)).at(-1); return p && /DONE|NEEDS_ATTENTION/.test(p.status) ? p : null; }, { timeoutMs: ctx.editLimitMs, everyMs: 2000 });
        // Let the retried turn finish before judging (the edit card is the outcome).
      }
      // Everything the open chat window received, including the events after the retry.
      await new Promise((r) => setTimeout(r, 2000));
      result.stopFollowing();
      const all = [...result.live].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      writeFileSync(join(run.dir, 'events-after-retry.ndjson'), all.map((e) => JSON.stringify(e)).join('\n') + '\n');
      const users = userMessages(all).filter((m) => m.text === EDIT_SENTENCE);
      const distinctUsers = new Set(users.map((m) => m.id ?? `seq:${m.seq}`)).size;
      const afterEnd = endEvent ? all.filter((e) => e.seq > endEvent.seq).map((e) => e.type) : [];
      // Charges, as the billing server saw them: the dropped request's authorization ends unknown or
      // cancelled with no usage, and no authorization carries more than one usage record.
      const billing = run.mock.billingRecords();
      // The authorization of the very request the mock dropped.
      const droppedIds = run.mock.droppedAuthorizations();
      const dropped = billing.filter((b) => droppedIds.includes(b.authorizationId));
      const doubled = billing.filter((b) => b.usageCount > 1);
      const j = judgeEdit(ctx, run, result);
      return verdict('G3', 'TRANSPORT then one retry', [
        check('first turn fails with TRANSPORT', result.turnErrorCode === 'TRANSPORT', result.turnErrorCode ?? 'no error'),
        check('retry offered (button renders)', !!offer?.available, `${JSON.stringify(offer).slice(0, 160)}; events after the failed turn: ${afterEnd.join(',') || 'none'}`),
        check('one click re-sends the original once', !!retry && !retry.error, JSON.stringify(retry).slice(0, 200)),
        check('the retry produced a new turn', afterEnd.includes('turn/end') || afterEnd.some((t) => /tool/.test(t)), `events after the failed turn: ${[...new Set(afterEnd)].join(',') || 'none'}`),
        check('no duplicate user turn', distinctUsers === 1, `${users.length} event(s), ${distinctUsers} distinct user message(s) with the sentence`),
        check('the card completes', after?.status === 'DONE' && j.playable.ok, after ? `${after.status}` : 'no result'),
        check('the dropped request is not charged', dropped.length > 0 && dropped.every((b) => /^(unknown|cancelled)$/.test(b.status) && b.usageCount === 0),
          dropped.length ? dropped.map((b) => `${b.requestId}: ${b.status}, ${b.usageCount} usage`).join('; ') : 'the dropped request carried no issued key'),
        check('no authorization charged twice', doubled.length === 0, doubled.length ? doubled.map((b) => `${b.requestId}:${b.usageCount}`).join(', ') : `${run.mock.counts().usage_records - usageBefore} usage record(s) after the retry`),
      ], { stages: run.stages, counts: run.mock.counts(), billing, evidence: [join(run.dir, 'events.ndjson'), join(run.dir, 'events-after-retry.ndjson')], egress: run.egress() });
    } finally { await run.close(); }
  },

  async G4(ctx) {
    // Two slow jobs fill capacity 2; the third is QUEUED; the Host is killed (quit) and reopened.
    const run = await openRun(join(ctx.out, 'G4'), { tree: ctx.tree, linuxDev: ctx.linuxDev, media: ctx.media, arkClip: ctx.arkClip });
    try {
      run.mock.faults.arkSucceedAfterMs = 60_000;
      await run.boot(); await run.seed();
      run.router.set(generationScript());
      const sessions = await Promise.all([0, 1, 2].map(() => runSentence({ client: run.host.client, text: GENERATION_SENTENCE, timeoutMs: 2 * MIN })));
      const queued = await waitFor(async () => { const rows = await arkRows(run.paths); return Array.isArray(rows) && rows.some((r) => r.sd_phase === 'QUEUED') ? rows : null; }, { timeoutMs: MIN });
      if (!queued) {
        // Nothing to quit on: no job reached QUEUED (for example, every job stopped at prepare).
        const rows = await arkRows(run.paths);
        return verdict('G4', 'Quit while QUEUED, reopen', [check('a job was QUEUED before the quit', false,
          `no job reached QUEUED within 1 min (ledger: ${Array.isArray(rows) ? rows.map((r) => r.sd_phase).join(', ') || 'empty' : 'none'})`)],
        { stages: run.stages, counts: run.mock.counts() });
      }
      const createsBefore = run.mock.counts().ark_create_requests;
      await run.restart({ kill: true });
      const after = await waitFor(async () => { const rows = await arkRows(run.paths); return Array.isArray(rows) && rows.length >= 3 && rows.every((r) => r.sd_phase !== 'QUEUED') ? rows : null; }, { timeoutMs: 4 * MIN, everyMs: 2000 });
      const status = after ? '' : await statusTurn(run, sessions[2].sessionId).catch((e) => e.message);
      const counts = run.mock.counts();
      // Per job: the task ids the mock accepted are exactly the ledger's, one per job, none twice.
      const accepted = run.mock.acceptedTaskIds();
      const rows = await arkRows(run.paths);
      const ledgerIds = Array.isArray(rows) ? rows.map((r) => r.task_id).filter(Boolean) : [];
      const sameIds = accepted.length === 3 && new Set(accepted).size === 3 && ledgerIds.length === 3 && accepted.every((id) => ledgerIds.includes(id));
      return verdict('G4', 'Quit while QUEUED, reopen', [
        check('a job was QUEUED before the quit', !!queued, queued ? 'yes' : 'no job reached QUEUED'),
        check('dispatched once after restart', !!after && counts.ark_create_requests === 3, `${createsBefore} Create before, ${counts.ark_create_requests} total`),
        check('one accepted task per job, matching the ledger', sameIds, `mock ${accepted.join(',') || 'none'}; ledger ${ledgerIds.join(',') || 'none'}`),
        check('still QUEUED after 2 min shows the blocker', !!after || /QUEUE_BLOCKED:|等待生成容量\s*\d+\s*\/\s*\d+/.test(status), after ? 'not still queued' : status.slice(0, 200)),
      ], { stages: run.stages, counts, evidence: [join(run.dir, 'mock-calls.json')], egress: run.egress() });
    } finally { await run.close(); }
  },

  async G5(ctx) { return postProcessFailureGate(ctx, 'G5', 'PRODUCTION_FAILED then 重新制作字幕封面'); },

  async G6() {
    return { id: 'G6', title: 'Regression suites', status: 'NOT_RUN', reason: 'outside the harness: T5 runs C-9, E, D, publishing and its own 79 suites (addendum 11 §3)', checks: [], stages: [] };
  },
};

async function postProcessFailureGate(ctx, id, title) {
  const { run, results, phases, versionTimes, t0 } = await generationRun(ctx, join(ctx.out, id), { beforeSentence: async (r) => r.fault('render-stall', 1), waitMs: 8 * MIN });
  try {
    const g = generationJudgement(ctx, run, results, phases, t0, versionTimes);
    const injected = run.faultLog().length;
    const source = g.playable[0];
    const retryEndpoint = ctx.postprocessRetry; // The card's videoSettings/works action, bound to its original work/version.
    let retry = null;
    if (retryEndpoint && g.versions.length) {
      retry = await retryPostprocess(run.host.client, retryEndpoint, g.versions[0]).catch((e) => ({ error: e.code ?? e.message }));
    }
    const createsAfter = run.mock.counts().ark_create_requests;
    // A card RPC does not fold a new agent-tool result into task-record.json. Use its bound
    // render receipt, as the product card does, then inspect the actual output files.
    let newest = null;
    if (retry && !retry.error) {
      try { newest = { version: retry.version, ...postprocessArtifacts(retry) }; }
      catch (error) { retry = { error: error.code ?? error.message }; }
    }
    const remade = newest ? probe(newest.video, ctx.ffprobe) : null;
    // "Succeeds" = the call itself succeeded AND the new version is playable with subtitles and a cover.
    const remadeOk = !!retry && !retry.error && !!remade?.ok && !!newest.subtitle && !!newest.cover;
    return verdict(id, title, [
      check('render timeout injected', injected > 0, `${injected} injection(s)`),
      check('source card stays playable', !!source?.ok, source ? source.reason ?? 'ok' : `no version (ledger ${g.finalPhase}; pipeline ${g.seedance?.status ?? '?'} ${g.seedance?.data?.lastError?.code ?? ''})`),
      check('never PRODUCTION_FAILED on a successful paid video', !/PRODUCTION_FAILED/.test(JSON.stringify(run.taskRecord(results[0].sessionId).record ?? {})), ''),
      check('one 「重新制作字幕封面」 succeeds (call ok; new version playable, with subtitles and a cover)', remadeOk,
        retryEndpoint ? `${JSON.stringify(retry).slice(0, 160)}; new version ${newest ? `${newest.version ?? '?'} ${remade?.ok ? 'playable' : 'not playable'}` : 'none'}` : 'no supported retry action configured (--postprocess-retry <endpoint>)'),
      check('0 new Create', createsAfter === 1, `${createsAfter} Create in total`),
    ], { stages: run.stages, counts: run.mock.counts(), phases, evidence: [g.taskRecord], egress: run.egress() });
  } finally { await run.close(); }
}

/** A7 (a): where the generation plan is edited. This is a UI property: whether a page *edits* the plan
 * or only shows it read-only cannot be told reliably from the bundles (a read-only page keeps the
 * same labels). The harness records the markers and leaves the verdict to chat D's UI acceptance
 * (`huizuovideocard/dev-d-settings/ACCEPTANCE-SETTINGS.md`) and the reviewer. */
export function planHomes(tree) {
  const entry = join(tree, 'baishang-entry');
  const read = (rel) => { const f = join(entry, rel); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
  const settingsVideo = read('core/packages/client/ui-settings-video/lib/client.js');
  const characters = read('app/input/packages/dsh-character-settings/lib/client.js');
  const card = read('app/input/packages/dsh-delivery-results/lib/client.js');
  const markers = {
    settingsPointsToCard: settingsVideo.includes('在视频卡片中编辑'),
    settingsHasPlanEditor: /GenerationSettings|settings\.characters\.plan/.test(settingsVideo),
    charactersHostsPlanSlot: characters.includes('settings.characters.plan'),
    cardSavesPlan: /savePlan/.test(card),
    cardShowsPlan: card.includes('生成方案'),
  };
  return { markers, heuristic: 'marker scan only; judged by chat D UI acceptance' };
}
