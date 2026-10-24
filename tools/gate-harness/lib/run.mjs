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

// The CLI's supplied runtime is only a reference. The listening PID and process
// start are read independently from this machine on every admission boundary.
async function observePlannerHost(client,runtime) {
  const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
  const command=promisify(execFile),url=new URL(client.origin);
  if(!['127.0.0.1','[::1]'].includes(url.hostname)||!url.port||url.protocol!=='http:'
    ||runtime?.kind!=='desktop/host-runtime'||!Number.isSafeInteger(runtime.pid))
    throw Error('PLANNER_HOST_INSTANCE_UNAVAILABLE');
  const options={encoding:'utf8',timeout:5000,maxBuffer:65536,env:{...process.env,LC_ALL:'C',TZ:'UTC'}};
  const {stdout}=await command(process.platform==='darwin'?'/usr/sbin/lsof':'/usr/bin/lsof',
    ['-nP','-a','-iTCP:'+url.port,'-sTCP:LISTEN','-Fp'],options);
  const pids=[...new Set(stdout.split('\n').filter(x=>/^p[1-9][0-9]*$/.test(x)).map(x=>Number(x.slice(1))))];
  if(pids.length!==1||pids[0]!==runtime.pid)throw Error('PLANNER_HOST_INSTANCE_CHANGED');
  const processStartedAt=(await command('/bin/ps',['-p',String(pids[0]),'-o','lstart='],options)).stdout.trim();
  const start=Date.parse(processStartedAt+' UTC'),nativeStart=Date.parse(runtime.startedAt);
  if(!Number.isFinite(start)||!Number.isFinite(nativeStart)||nativeStart<start||nativeStart>Date.now())
    throw Error('PLANNER_HOST_INSTANCE_CHANGED');
  return {pid:pids[0],processStartedAt,startedAt:start,origin:client.origin};
}

function readPlannerReceipts(path) {
  try {
    const bytes=readFileSync(path),rows=bytes.toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    return {bytes,rows};
  } catch {throw Error('PLANNER_GUARD_NOT_ARMED');}
}

/** Evidence validation only; the live caller always supplies OS-observed identity. */
export function plannerGuardReceipt(rows,{probeId,ownerKey,guardSha256,sessionId,instance,phase,createdAt,armed}) {
  // No old armed/settled/blocked record can admit the same configured session
  // again, including receipts left by another process or another probe.
  const sessionRows=rows.filter(r=>r.schema==='huizuo-planner-guard.v1'&&r.sessionId===sessionId);
  if(phase==='before-create'&&sessionRows.length)throw Error('PLANNER_SESSION_ALREADY_USED');
  const now=Date.now(),valid=r=>r.schema==='huizuo-planner-guard.v1'&&r.probeId===probeId&&r.ownerKey===ownerKey
    &&r.guardSha256===guardSha256&&r.pid===instance.pid&&r.processStartedAt===instance.processStartedAt
    &&typeof r.instanceId==='string'&&r.instanceId.length>0&&Number.isFinite(Date.parse(r.at))
    &&Date.parse(r.at)>=instance.startedAt&&Date.parse(r.at)<=now;
  const installations=rows.filter(r=>valid(r)&&r.phase==='installed'&&Array.isArray(r.sessionIds)&&r.sessionIds.includes(sessionId));
  if(!installations.length)throw Error('PLANNER_GUARD_NOT_ARMED');
  if(phase==='before-create')return installations.at(-1);
  if(!sessionRows.length||sessionRows.some(r=>!valid(r)||Date.parse(r.at)<createdAt))
    throw Error('PLANNER_GUARD_NOT_ARMED');
  const armedIndex=sessionRows.findIndex(r=>r.phase==='armed'),first=sessionRows[armedIndex];
  const installation=installations.findLast(r=>r.instanceId===first?.instanceId);
  // The new native hook writes one awaited inventory receipt immediately before arming.
  // Keep it in the full evidence chain; no other pre-arm activity or reuse is permitted.
  const inventoryPrefix=armedIndex===1&&sessionRows[0].phase==='publisher-inventory';
  if(!first||!installation||Date.parse(installation.at)>Date.parse(first.at)
    ||!(armedIndex===0||inventoryPrefix)
    ||installation.inventoryPhase==='AWAITING_REGISTERED_NATIVE_SESSION'&&!inventoryPrefix
    ||sessionRows.some(r=>r.instanceId!==first.instanceId)||sessionRows.filter(r=>r.phase==='armed').length!==1)
    throw Error('PLANNER_GUARD_INSTANCE_CHANGED');
  if(phase==='armed'){
    if(sessionRows.length!==armedIndex+1||['admittedSteps','attemptedTools','dispatched','questions'].some(k=>first[k]!==0))
      throw Error('PLANNER_SESSION_ALREADY_USED');
    return first;
  }
  const last=sessionRows.at(-1);
  if(!armed||armed.instanceId!==first.instanceId||armed.at!==first.at||last.phase!=='settled')
    throw Error('PLANNER_GUARD_NOT_SETTLED');
  return last;
}

/** Coverage and observed accuracy are separate; unobserved cases are not wrong plans. */
export function plannerCaseSummary(cases) {
  const summarize=rows=>{
    const observed=rows.filter(r=>r.status==='OBSERVED'&&typeof r.ok==='boolean'),passed=observed.filter(r=>r.ok);
    return {total:rows.length,observed:observed.length,passed:passed.length,
      failedCases:rows.filter(r=>r.status==='FAILED').length,notRun:rows.filter(r=>r.status==='NOT_RUN').length,
      coverageRate:rows.length?observed.length/rows.length:null,
      observedAccuracy:observed.length?passed.length/observed.length:null,
      fullSetAccuracy:rows.length&&observed.length===rows.length?passed.length/rows.length:null};
  };
  return {...summarize(cases),critical:summarize(cases.filter(r=>r.critical))};
}

/** Read producer evidence from the same current native guard receipt chain. */
export function plannerEffectsReceipt(rows,guard,{sourceBinding,after=null,notBefore=null}={}) {
  const chain=rows.filter(r=>r.schema==='huizuo-planner-guard.v1'&&r.instanceId===guard.instanceId);
  if(!chain.length||chain.some((r,i)=>r.receiptSequence!==i+1||r.pid!==guard.pid
    ||r.processStartedAt!==guard.processStartedAt||r.guardSha256!==guard.guardSha256
    ||r.probeId!==guard.probeId||r.ownerKey!==guard.ownerKey)
    ||!chain.includes(guard))throw Error('PLANNER_EFFECT_SEQUENCE_GAP');
  if(chain.some(r=>r.phase==='observer-closed'))throw Error('PLANNER_EFFECT_COUNTERS_UNAVAILABLE');
  const row=guard.effects,keys=['executedActions','providerSubmissions','uploads','posts','charges'];
  if(row?.schema!=='huizuo-planner-effects.v1'||row.source!=='native-planner-effects'
    ||!Number.isSafeInteger(row.sequence)||row.sequence<1||!Number.isFinite(Date.parse(row.capturedAt))
    ||!Number.isFinite(Date.parse(row.observedSince))
    ||Date.parse(row.capturedAt)>Date.now()||Date.parse(row.capturedAt)<Date.parse(row.observedSince)
    ||notBefore!==null&&Date.parse(row.capturedAt)<notBefore
    ||keys.some(k=>!Number.isSafeInteger(row[k])||row[k]<0||row.coverage?.[k]?.status!=='KNOWN'
      ||!row.coverage[k].source||!/^[a-f0-9]{64}$/.test(row.coverage[k].moduleSha256??'')
      ||sourceBinding?.effectSources?.[k]!==row.coverage[k].moduleSha256)
    ||after&&(row.sequence<=after.sequence||row.observedSince!==after.observedSince
      ||keys.some(k=>row[k]<after[k]||row.coverage[k].source!==after.coverage[k].source
        ||row.coverage[k].moduleSha256!==after.coverage[k].moduleSha256)))
    throw Error('PLANNER_EFFECT_COUNTERS_UNAVAILABLE');
  return row;
}

// ROOT only: existing Host, original native model, no Host/profile creation.
export async function runPlannerCases(run,{dataset,caseBindings,probeId,ownerKey,guardSha256,receiptPath,outDir,sourceBinding}) {
  if(run.nativePlanner!==true||run.router||!run.host?.client)
    throw Error('PLANNER_NATIVE_RUN_REQUIRED');
  if(!dataset?.fixtures||!Array.isArray(dataset.cases)||!Array.isArray(caseBindings)
    ||caseBindings.length!==dataset.cases.length||new Set(caseBindings.map(x=>x.sessionId)).size!==caseBindings.length
    ||!sourceBinding?.sourceSha256||!sourceBinding.buildId)throw Error('PLANNER_INPUT_BINDING_REQUIRED');
  const {createHash}=await import('node:crypto');
  const {runSentence,plannerPrompt,nativePlannerOutput,comparePlannerFacts,nativePlannerInference}=await import('./session.mjs');
  const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
  const countKeys=['executedActions','providerSubmissions','uploads','posts','charges'];
  mkdirSync(outDir,{recursive:true});
  const report={schema:'huizuo-native-planner-evaluation.v1',probeId,sourceBinding,guardSha256,
    datasetValueSha256:digest(dataset),proposedBar:{label:'Proposed bar',critical:1,overall:0.9,newHardGate:false},
    cases:dataset.cases.map(c=>({id:c.id,critical:c.critical===true,status:'NOT_RUN'}))};
  const save=()=>{
    report.summary=plannerCaseSummary(report.cases);
    writeFileSync(join(outDir,'planner-report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  };
  save();
  for(const [i,testcase] of dataset.cases.entries()) {
    const row=report.cases[i],binding=caseBindings.find(b=>b.caseId===testcase.id);
    try {
      if(!binding?.sessionId)throw Error('PLANNER_CASE_BINDING_MISSING');
      const prior=readPlannerReceipts(receiptPath);
      // Refuse used sessions before any API request, even when current Host
      // identity is unavailable. Keep all old bytes as failure evidence.
      if(prior.rows.some(r=>r.schema==='huizuo-planner-guard.v1'&&r.sessionId===binding.sessionId))
        throw Error('PLANNER_SESSION_ALREADY_USED');
      const instance=await observePlannerHost(run.host.client,run.host.runtime);
      const guardOptions={probeId,ownerKey,guardSha256,sessionId:binding.sessionId,instance};
      const installed=plannerGuardReceipt(prior.rows,{...guardOptions,phase:'before-create'});
      row.effects={installation:installed.effects??null};
      // Historical publisher inventory requires the actual registered Agent created below.
      // Five-counter admission still runs on its awaited armed snapshot before any prompt.
      const assertInstance=async()=>{
        const current=await observePlannerHost(run.host.client,run.host.runtime);
        if(current.pid!==instance.pid||current.processStartedAt!==instance.processStartedAt||current.origin!==instance.origin)
          throw Error('PLANNER_HOST_INSTANCE_CHANGED');
      };
      const currentReceipts=()=>{
        const value=readPlannerReceipts(receiptPath);
        if(!value.bytes.subarray(0,prior.bytes.length).equals(prior.bytes))throw Error('PLANNER_GUARD_RECEIPT_REPLACED');
        return value.rows;
      };
      await assertInstance();
      // Re-read immediately before create: another runner may have used this
      // session while the external observer or process check was pending.
      const preCreate=currentReceipts();
      plannerGuardReceipt(preCreate,{...guardOptions,phase:'before-create'});
      const createdAt=Date.now();
      const created=await run.host.client.call('session/create',{sessionId:binding.sessionId,cwd:run.paths.workspaceRoot});
      if(created.sessionId!==binding.sessionId)throw Error('PLANNER_SESSION_CHANGED');
      await assertInstance();
      const fresh=currentReceipts();
      if(fresh.length<=prior.rows.length)throw Error('PLANNER_GUARD_NOT_ARMED');
      const armed=plannerGuardReceipt(fresh,{...guardOptions,phase:'armed',createdAt});
      row.effects.armed=armed.effects??null;
      const before=plannerEffectsReceipt(fresh,armed,{sourceBinding,notBefore:createdAt});
      if(countKeys.some(k=>before[k]!==0))throw Error('PLANNER_ZERO_EXECUTION_VIOLATION');
      const prompt=plannerPrompt(dataset.fixtures,testcase);
      Object.assign(row,{sessionId:binding.sessionId,hostInstance:instance,armed,
        inputSha256:digest({sentence:testcase.sentence,context:testcase.context,fixtures:dataset.fixtures}),
        promptSha256:digest(prompt),sentenceSha256:digest(testcase.sentence),status:'RUNNING'});
      save();
      const captured=await runSentence({client:run.host.client,text:prompt,sessionId:binding.sessionId,
        beforePrompt:async()=>{
          await assertInstance();
          const ready=currentReceipts();
          plannerEffectsReceipt(ready,plannerGuardReceipt(ready,{...guardOptions,phase:'armed',createdAt}),{sourceBinding,notBefore:createdAt});
        },
        eventsFile:join(outDir,testcase.id+'-events.ndjson'),timeoutMs:120000});
      row.inference=nativePlannerInference(captured.events);
      await assertInstance();
      const finalRows=currentReceipts();
      const settled=plannerGuardReceipt(finalRows,{...guardOptions,phase:'settled',createdAt,armed});
      row.effects.settled=settled.effects??null;
      const after=plannerEffectsReceipt(finalRows,settled,{sourceBinding,after:before,notBefore:captured.promptedAt});
      const delta=Object.fromEntries(countKeys.map(k=>[k,after[k]-before[k]]));
      row.effects={before,after,delta};row.guard=settled;
      if(Object.values(delta).some(v=>v!==0)||settled.dispatched!==0||settled.questions!==0||settled.admittedSteps!==1)
        throw Error('PLANNER_ZERO_EXECUTION_VIOLATION');
      if(captured.timedOut)throw Error('PLANNER_NATIVE_TIMEOUT');
      const output=nativePlannerOutput(captured.events),result=comparePlannerFacts(output.plan,testcase.expected);
      Object.assign(row,{status:'OBSERVED',ok:result.ok,native:output,assertions:result.assertions,requestId:captured.requestId});
    } catch(error) {
      Object.assign(row,{status:'FAILED',ok:false,error:String(error?.code??error?.message??error)});
      save();throw error;
    }
    save();
  }
  return report;
}
