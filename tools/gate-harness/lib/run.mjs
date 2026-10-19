// One isolated run: fresh root, mock server, login fixture, the candidate's Host, seeding helpers.
// Every gate opens its own run(s) so each starts from a fresh profile and fresh sessions.
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runPaths, prepareProfile } from './profile.mjs';
import { startMockServer, MEMBER } from './mock-server.mjs';
import { createOsStore } from './os-store.mjs';
import { startHost } from './host.mjs';
import { scriptRouter } from './agent-script.mjs';
import { seedArkProvider, seedRoles, placeMaterials, defaultRoles } from './seed.mjs';
import { readTaskRecord } from './evidence.mjs';

/**
 * Open chats the way the chat window does: in the default Workspace (workspace/initializeDefault,
 * then session/create {workspaceId}); the profile sets it to the App's workspace folder. A chat created
 * without one runs in the Host's own folder, where the media pipeline refuses to write.
 * The Workspace is looked up lazily, at the first chat: initializeDefault needs a signed-in member, so
 * it cannot be called at boot (an App started while the billing server is down must still boot).
 */
export function withDefaultWorkspace(client, onResolved = () => {}) {
  const call = client.call;
  let workspaceId = null;
  async function resolve() {
    if (workspaceId) return workspaceId;
    let last = null;
    for (let i = 0; i < 10 && !workspaceId; i++) {
      const ws = await call('workspace/initializeDefault', undefined, { noArgs: true }).catch((error) => ({ error }));
      if (ws?.workspace?.workspaceId) { workspaceId = ws.workspace.workspaceId; onResolved({ workspaceId, path: ws.workspace.path ?? null }); break; }
      last = ws; await new Promise((r) => setTimeout(r, 1000));
    }
    if (!workspaceId) throw Object.assign(new Error(`HARNESS_NO_DEFAULT_WORKSPACE ${last?.error?.code ?? ''} ${last?.error?.message ?? JSON.stringify(last).slice(0, 200)}`), { code: 'HARNESS_NO_DEFAULT_WORKSPACE' });
    return workspaceId;
  }
  client.call = async (endpoint, request, options) => {
    const req = request ?? {};
    if (endpoint === 'session/create' && req.workspaceId === undefined && req.cwd === undefined) return call(endpoint, { ...req, workspaceId: await resolve() }, options);
    return call(endpoint, request, options);
  };
  return client;
}

/** Every run opened since the last reset. The runner reads each run's egress log after the gate (and its closes). */
export const openedRuns = [];
export function egressOf(dirs) {
  return dirs.flatMap((dir) => { const f = join(dir, 'egress.ndjson'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; });
}

export async function openRun(dir, { tree, linuxDev = false, media = null, arkClip = null, provider = true, roles = defaultRoles(), loggedIn = true }) {
  mkdirSync(dir, { recursive: true });
  openedRuns.push(dir);
  const paths = runPaths(join(dir, 'root'), tree);
  await prepareProfile(paths);
  const router = scriptRouter();
  const mock = await startMockServer({ model: router.model, fixtureVideo: arkClip });
  const store = createOsStore(join(paths.root, 'os-store.json'), { accessToken: loggedIn ? MEMBER.accessToken : null });
  const egressLog = join(dir, 'egress.ndjson');
  const faultDir = join(dir, 'faults');
  mkdirSync(faultDir, { recursive: true });
  const placed = media ? placeMaterials(paths.workspaceRoot, '20260808', media.files) : [];
  const stages = [];
  const stage = async (name, fn) => {
    const t = Date.now();
    try { return await fn(); } finally { stages.push({ name, ms: Date.now() - t }); }
  };
  let host = null, seeded = null, boots = 0;
  const run = {
    dir, paths, mock, store, router, stages, stage, placed, egressLog, faultDir,
    get host() { return host; },
    get seeded() { return seeded; },
    async boot() {
      boots++;
      host = await stage(boots === 1 ? 'boot' : `boot-${boots}`, () => startHost({ paths, mock, store, logDir: join(dir, 'logs'), egressLog, faultDir, linuxDev }));
      withDefaultWorkspace(host.client, (w) => { run.workspace = w; });
      return host;
    },
    async seed() {
      seeded = await stage('seed', async () => {
        const p = provider ? await seedArkProvider(host.client, store) : null;
        const r = roles.length ? await seedRoles(host.client, { provider: p, roles }) : {};
        return { provider: p, roles: r };
      });
      return seeded;
    },
    fault(name, value) { writeFileSync(join(faultDir, name), String(value)); },
    /** Billing server down for `ms`: 'refuse' = connection refused (server down, nothing sent);
     * 'drop' = the request arrives, then the connection closes with no answer. */
    billingOutage(ms, { mode = 'refuse' } = {}) {
      const until = Date.now() + ms;
      if (mode === 'refuse') writeFileSync(join(faultDir, 'billing-down-until'), String(until));
      else run.mock.faults.billingDownUntil = until;
      run.billingDownUntil = until;
      return until;
    },
    endBillingOutage() { writeFileSync(join(faultDir, 'billing-down-until'), '0'); run.mock.faults.billingDownUntil = 0; run.billingDownUntil = Date.now(); },
    faultLog() { const f = join(faultDir, 'fault-log.ndjson'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; },
    egress() { return existsSync(egressLog) ? readFileSync(egressLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; },
    taskRecord(sessionId) { return readTaskRecord(paths, sessionId); },
    async restart({ kill = true } = {}) { await host?.stop({ kill }); return run.boot(); },
    async close({ keepRoot = true } = {}) {
      await host?.stop().catch(() => {});
      writeFileSync(join(dir, 'mock-calls.json'), JSON.stringify(mock.calls, null, 1));
      writeFileSync(join(dir, 'os-store-ops.json'), JSON.stringify(store.log, null, 1));
      await mock.close();
      // The placed media are copies of the fixtures (clones on APFS); they are not evidence.
      for (const file of placed) rmSync(file, { force: true });
      if (!keepRoot) rmSync(paths.root, { recursive: true, force: true });
    },
  };
  return run;
}

/** Wait for a predicate (polling), returning its last value; null on timeout. */
export async function waitFor(predicate, { timeoutMs, everyMs = 1000 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return null;
}
