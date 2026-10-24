import { validateArtifactPublication } from './artifact-publication.js';
import { validateWorkPlanRecordShape } from './work-plan.js';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { recordPerformance } from './performance.js';

export class VideoWorksError extends Error {
  constructor(code, status = 409) { super(code); this.name = 'VideoWorksError'; this.code = code; this.status = status; this.retryable = false; }
}
export const fail = (code, status) => { throw new VideoWorksError(code, status); };
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
export function canonical(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value) && Object.keys(value).length === value.length) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(key => {
    if (['__proto__', 'constructor', 'prototype'].includes(key) || !('value' in Object.getOwnPropertyDescriptor(value, key))) fail('INVALID_DATA', 400);
    return JSON.stringify(key) + ':' + canonical(value[key]);
  }).join(',') + '}';
  fail('INVALID_DATA', 400);
}
export const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
export const HASH = /^[a-f0-9]{64}$/;
// The binding is private authority attached to one original generation version.
export function validatePreparationBinding(binding, work, version, code = 'PREPARATION_BINDING_INVALID') {
  const require = condition => { if (!condition) fail(code); };
  const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const text = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(value);
  const durable = Object.hasOwn(binding ?? {}, 'durableJobId') || Object.hasOwn(binding ?? {}, 'durableRevision');
  require(exact(binding, ['schemaVersion','task','cwd','workId','version','operationId','reservationId','requestDigest',
    'preparationPath','preparationSha256','generationDigest','providerBinding','roleBindings',...(durable?['durableJobId','durableRevision']:[])]));
  require(binding.schemaVersion === 1 && version.kind === 'generate' && binding.workId === work.workId && binding.version === version.version &&
    binding.operationId === version.operationId && binding.reservationId === version.reservationId && text(binding.reservationId) &&
    binding.requestDigest === version.requestDigest && HASH.test(binding.requestDigest) && binding.cwd === work.cwd &&
    isAbsolute(binding.cwd) && resolve(binding.cwd) === binding.cwd);
  require(exact(binding.task, ['sessionId','taskId']) && text(binding.task.sessionId) && text(binding.task.taskId) &&
    digest(binding.task) === digest(work.task) && object(version.snapshot) && digest(version.snapshot) === version.requestDigest &&
    digest(version.snapshot.task ?? null) === digest(work.task));
  const receipt = version.preparation;
  require(durable === Boolean(receipt && (Object.hasOwn(receipt,'durable_job_id') || Object.hasOwn(receipt,'durable_revision'))));
  if(durable)require(typeof binding.durableJobId==='string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(binding.durableJobId) &&
    Number.isSafeInteger(binding.durableRevision) && binding.durableRevision>0 &&
    binding.durableJobId===receipt.durable_job_id && binding.durableRevision===receipt.durable_revision);
  require(object(receipt) && receipt.work_id === work.workId && receipt.display_id === work.displayId && receipt.operation_id === version.operationId &&
    receipt.reservation_id === version.reservationId && receipt.task_id === work.task.taskId && receipt.version === 'V' + version.version &&
    text(binding.preparationPath) && binding.preparationPath === receipt.preparation_path &&
    HASH.test(binding.preparationSha256) && binding.preparationSha256 === receipt.preparation_sha256 &&
    HASH.test(binding.generationDigest) && binding.generationDigest === receipt.generation_digest);
  const provider = binding.providerBinding, plan = version.snapshot.draft?.plan;
  require(exact(provider, ['schemaVersion','configId','revision','kind','baseUrl','model','endpointId','credentialRef']) &&
    provider.schemaVersion === 1 && provider.kind === 'volcengine-ark' &&
    ['configId','revision','baseUrl','model','credentialRef'].every(key => text(provider[key])) &&
    (provider.endpointId === null || text(provider.endpointId)) && object(plan?.provider) &&
    ['configId','model'].every(key => provider[key] === plan.provider[key]));
  require(Array.isArray(binding.roleBindings) &&
    Array.isArray(plan.roles) && plan.roles.length === binding.roleBindings.length);
  const roleIds = new Set();
  for (const [index, role] of binding.roleBindings.entries()) {
    require(exact(role, ['roleId','roleRevision','characterName','catalogRevision','personAssetId','voiceAssetId','selectedRoleFingerprint']) &&
      ['roleId','characterName','personAssetId'].every(key => text(role[key])) &&
      (text(role.voiceAssetId) || durable && role.voiceAssetId === null) &&
      ['roleRevision','catalogRevision','selectedRoleFingerprint'].every(key => HASH.test(role[key])) &&
      role.roleRevision === role.catalogRevision && role.roleId === plan.roles[index]?.roleId &&
      !roleIds.has(role.roleId));
    roleIds.add(role.roleId);
  }
}
export function validateSelectionPlan(record,plan) {
  const attempt=record.attempts.at(-1);let end=0;
  if(!object(plan)||Object.keys(plan).sort().join(',')!==(plan.dialogue===undefined?'attemptId,ranges,reason,transcriptSha256':'attemptId,dialogue,ranges,reason,transcriptSha256')||
    plan.attemptId!==record.currentAttemptId||!HASH.test(plan.transcriptSha256??'')||
    typeof plan.reason!=='string'||!plan.reason.trim()||plan.reason.length>4096||/[\u0000-\u001f\u007f]/u.test(plan.reason)||
    typeof record.selection.request.selectionGoal!=='string'||!record.selection.request.selectionGoal.trim()||
    attempt?.result?.status!=='TRANSCRIBED_NOT_QC'||attempt.result.processSettled!==true||attempt.result.emptyResult!==false||
    digest(attempt.result.content)!==plan.transcriptSha256||!Array.isArray(plan.ranges)||!plan.ranges.length||plan.ranges.length>1000)fail('SELECTION_PLAN_INVALID');
  if(record.selection.request.dialogueReview===true&&plan.dialogue===undefined)fail('DIALOGUE_REVIEW_REQUIRED');
  if(plan.dialogue!==undefined){
    const d=plan.dialogue,exact=(v,keys)=>object(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
    const text=(v,max)=>typeof v==='string'&&v.trim()&&v.length<=max&&!/[\u0000-\u001f\u007f]/u.test(v);
    const coverage=d.coverage===undefined?'all-words':d.coverage;
    if(!exact(d,['task','operationId','sourceSha256','wavSha256','coordinateSystem','corrections','sentences',...(Object.hasOwn(d,'coverage')?['coverage']:[])])
      ||!['all-words','selected-ranges'].includes(coverage)
      ||!exact(d.task,['sessionId','taskId'])||canonical(d.task)!==canonical(record.task)||d.operationId!==record.operationId
      ||d.sourceSha256!==record.selection.selected.source.sha256||d.wavSha256!==attempt.result.content.wav.sha256
      ||d.coordinateSystem!=='SOURCE_WAV_ABSOLUTE_SECONDS'||!Array.isArray(d.corrections)||d.corrections.length>1000
      ||!Array.isArray(d.sentences)||!d.sentences.length||d.sentences.length>20000)fail('DIALOGUE_PLAN_INVALID');
    let next=0;
    for(const sentence of d.sentences){
      if(!exact(sentence,['firstWordIndex','lastWordIndex'])||!Number.isSafeInteger(sentence.firstWordIndex)
        ||(coverage==='all-words'?sentence.firstWordIndex!==next:sentence.firstWordIndex<next)
        ||!Number.isSafeInteger(sentence.lastWordIndex)||sentence.lastWordIndex<sentence.firstWordIndex||sentence.lastWordIndex>=20000)fail('DIALOGUE_PLAN_INVALID');
      next=sentence.lastWordIndex+1;
    }
    const seen=new Set();
    for(const c of d.corrections){
      if(!exact(c,['wordIndex','originalText','text','evidence'])||!Number.isSafeInteger(c.wordIndex)||c.wordIndex<0||c.wordIndex>=next||seen.has(c.wordIndex)
        ||!d.sentences.some(s=>c.wordIndex>=s.firstWordIndex&&c.wordIndex<=s.lastWordIndex)
        ||!text(c.originalText,4096)||!text(c.text,120)||!exact(c.evidence,['kind','note'])
        ||!['AUDIO_REVIEW','USER_CONFIRMED','CONTEXT_ONLY'].includes(c.evidence.kind)||!text(c.evidence.note,1024))fail('DIALOGUE_PLAN_INVALID');
      seen.add(c.wordIndex);
    }
  }
  for(const range of plan.ranges){
    if(!object(range)||Object.keys(range).sort().join(',')!=='endSeconds,startSeconds'||
      !Number.isFinite(range.startSeconds)||!Number.isFinite(range.endSeconds)||range.startSeconds<end||range.endSeconds<=range.startSeconds||
      range.endSeconds>record.selection.selected.ingest.clock.durationSeconds+1e-8)fail('SELECTION_PLAN_INVALID');
    end=range.endSeconds;
  }
}
const MAX_BYTES = 32 * 1024 * 1024;
const parsedLedgers=new Map();
const ledgerIdentity=info=>['dev','ino','size','mode','uid','gid','nlink','mtimeNs','ctimeNs','birthtimeNs'].map(key=>String(info[key])).join(':');
const immutable=value=>{const pending=[value];while(pending.length){const next=pending.pop();if(next&&typeof next==='object'&&!Object.isFrozen(next)){for(const child of Object.values(next))pending.push(child);Object.freeze(next);}}return value;};
function retainLedger(path,entry){
  parsedLedgers.delete(path);parsedLedgers.set(path,entry);
  let bytes=0;for(const row of parsedLedgers.values())bytes+=row.bytes;
  while(parsedLedgers.size>4||bytes>MAX_BYTES*2){const oldest=parsedLedgers.keys().next().value;bytes-=parsedLedgers.get(oldest).bytes;parsedLedgers.delete(oldest);}
}
const initial = ownerKey => ({ schemaVersion: 1, ownerKey, revision: 0, days: {}, works: {}, operations: {}, events: {} });
function validate(value, ownerKey) {
  if (!object(value) || value.schemaVersion !== 1 || value.ownerKey !== ownerKey ||
      !['days,events,operations,ownerKey,revision,schemaVersion,works',
        'days,events,operations,ownerKey,preparations,revision,schemaVersion,works'].includes(Object.keys(value).sort().join(',')) ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      !['days', 'works', 'operations', 'events'].every(k => object(value[k]))) fail('LEDGER_CORRUPT');
  if (value.preparations !== undefined) {
    if (!object(value.preparations)) fail('LEDGER_CORRUPT');
    for (const [key, record] of Object.entries(value.preparations)) {
      if (!object(record) || Object.keys(record).filter(key=>!['migrationFrom','migratedTo','selectionPlan','originalCardRecovery'].includes(key)).sort().join(',') !== 'attempts,cancelled,createdAt,currentAttemptId,cwd,intentDigest,operationId,ownerKey,render,selection,task,updatedAt' ||
          record.ownerKey !== ownerKey || !object(record.task) || Object.keys(record.task).sort().join(',') !== 'sessionId,taskId' ||
          typeof record.task.sessionId !== 'string' || typeof record.task.taskId !== 'string' ||
          !isAbsolute(record.cwd ?? '') || typeof record.operationId !== 'string' || key !== digest(record.operationId) ||
          !object(record.selection) || digest(record.selection) !== record.intentDigest ||
          record.selection.cwd !== record.cwd || record.selection.request?.operationId !== record.operationId ||
          digest(record.selection.request?.task ?? null) !== digest(record.task) ||
          ![record.createdAt,record.updatedAt].every(value=>typeof value==='string'&&Number.isFinite(Date.parse(value))) ||
          typeof record.cancelled !== 'boolean' || !Array.isArray(record.attempts) || !record.attempts.length ||
          record.currentAttemptId !== record.attempts.at(-1)?.attemptId) fail('LEDGER_CORRUPT');
      if(record.originalCardRecovery!==undefined) {
        const claim=record.originalCardRecovery;
        if(!object(claim)||Object.keys(claim).sort().join(',')!=='attemptId,code,observation,resultVersion,revision,startedAt,state'||
          claim.revision!=='original-card-r65'||!HASH.test(claim.observation??'')||!record.attempts.some(a=>a.attemptId===claim.attemptId)||
          !Number.isFinite(Date.parse(claim.startedAt))||!['STARTED','UNKNOWN','PREPARED','COMPLETED'].includes(claim.state)||
          !(claim.code===null||/^[A-Z][A-Z0-9_]{0,99}$/.test(claim.code??''))||
          (claim.state==='COMPLETED'? !Number.isSafeInteger(claim.resultVersion)||claim.resultVersion<1 : claim.resultVersion!==null)||
          claim.state!=='UNKNOWN'&&claim.code!==null)fail('LEDGER_CORRUPT');
      }
      if(record.selectionPlan!==undefined)validateSelectionPlan(record,record.selectionPlan);
      if(record.migrationFrom!==undefined){
        const origin=record.migrationFrom,parent=value.preparations[digest(origin?.operationId)];
        if(!object(origin)||Object.keys(origin).sort().join(',')!=='attemptId,failureObservation,intentDigest,operationId'||
          !parent||parent.operationId===record.operationId||parent.migratedTo!==record.operationId||
          parent.currentAttemptId!==origin.attemptId||parent.intentDigest!==origin.intentDigest||
          parent.ownerKey!==record.ownerKey||digest(parent.task)!==digest(record.task)||
          !object(origin.failureObservation)||origin.failureObservation.result?.status!=='FAILED'||
          origin.failureObservation.result?.processSettled!==true||origin.failureObservation.writerQuiescent!==true)
          fail('LEDGER_CORRUPT');
      }
      if(record.migratedTo!==undefined){
        const child=value.preparations[digest(record.migratedTo)];
        if(typeof record.migratedTo!=='string'||!child||child.migrationFrom?.operationId!==record.operationId||
          record.cancelled||record.render||record.attempts.at(-1)?.hostAdopted)fail('LEDGER_CORRUPT');
      }
      const ids = new Set();
      for (const attempt of record.attempts) {
        if (!object(attempt) || !['attemptId','status','stage','errorCode','hostAdopted','startedAt','updatedAt'].every(key=>Object.hasOwn(attempt,key)) ||
            Object.keys(attempt).some(key=>!['attemptId','status','stage','errorCode','hostAdopted','startedAt','updatedAt','writer','failureObservation','processing','analysisRun','analysis','parameters','result','evidence'].includes(key)) ||
            ![attempt.startedAt,attempt.updatedAt].every(value=>typeof value==='string'&&Number.isFinite(Date.parse(value))) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(attempt.attemptId ?? '') || ids.has(attempt.attemptId) ||
            !['PREPARING','TRANSCRIBED_NOT_QC','FAILED','UNKNOWN'].includes(attempt.status) ||
            ![null,'ANALYZING','MODEL_LOADING','TRANSCRIBING','TRANSCRIPT_VALIDATING','ADOPTED','STOPPED'].includes(attempt.stage) ||
            !(attempt.errorCode === null || /^[A-Z0-9_:-]{1,100}$/.test(attempt.errorCode ?? '')) ||
            typeof attempt.hostAdopted !== 'boolean' || attempt.hostAdopted && (!object(attempt.evidence) || attempt.status !== 'TRANSCRIBED_NOT_QC')) fail('LEDGER_CORRUPT');
        if(attempt.processing!==undefined&&(!object(attempt.processing)||
          Object.keys(attempt.processing).sort().join(',')!=='kind,parent,parentAttemptId,processingRevision,runtime'||
          attempt.processing.kind!=='raw-reprocess'||!ids.has(attempt.processing.parentAttemptId)||
          !HASH.test(attempt.processing.processingRevision??'')||!object(attempt.processing.runtime)||!object(attempt.processing.parent)))fail('LEDGER_CORRUPT');
        ids.add(attempt.attemptId);
        if(attempt.writer!==undefined&&(!object(attempt.writer)||Object.keys(attempt.writer).sort().join(',')!=='instanceId,pid'||
          !Number.isSafeInteger(attempt.writer.pid)||attempt.writer.pid<1||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attempt.writer.instanceId??'')))fail('LEDGER_CORRUPT');
        if(attempt.failureObservation!==undefined&&(!object(attempt.failureObservation)||
          Object.keys(attempt.failureObservation).sort().join(',')!=='result,writer,writerQuiescent'||
          attempt.failureObservation.writerQuiescent!==true||!object(attempt.failureObservation.result)||
          attempt.failureObservation.result.status!=='FAILED'||attempt.failureObservation.result.processSettled!==true))fail('LEDGER_CORRUPT');
      }
      if (record.render !== null && (!object(record.render) || !value.works[record.render.workId]?.versions.some(v =>
          v.version === record.render.version && v.operationId === record.operationId && v.reservationId === record.render.reservationId))) fail('LEDGER_CORRUPT');
    }
  }
  for (const [day, sequence] of Object.entries(value.days))
    if (!/^\d{8}$/.test(day) || !Number.isSafeInteger(sequence) || sequence < 1) fail('LEDGER_CORRUPT');
  for (const [id, work] of Object.entries(value.works)) {
    if (!object(work) || work.workId !== id || !object(work.task) || typeof work.task.sessionId !== 'string' ||
        typeof work.task.taskId !== 'string' || !isAbsolute(work.cwd ?? '') || !Array.isArray(work.versions) ||
        !object(work.grants) || !work.versions.length) fail('LEDGER_CORRUPT');
    let last = 0;
    for (const version of work.versions) {
      if (!object(version) || !Number.isSafeInteger(version.version) || version.version <= last ||
          !['RESERVED','PROCESSING','COMPLETED','FAILED'].includes(version.status) ||
          typeof version.operationId !== 'string' || !HASH.test(version.requestDigest ?? '') ||
          !Array.isArray(version.artifacts)) fail('LEDGER_CORRUPT');
      if (version.identities?.executionCwd !== undefined &&
          (!['make','repair'].includes(version.kind) || typeof version.identities.executionCwd!=='string' || !isAbsolute(version.identities.executionCwd)
            || resolve(version.identities.executionCwd)!==version.identities.executionCwd
            || typeof version.snapshot?.outputDirectory!=='string' || !isAbsolute(version.snapshot.outputDirectory))) fail('LEDGER_CORRUPT');
      if (version.artifactPublication !== undefined) {
        if(version.status!=='COMPLETED')fail('LEDGER_CORRUPT');
        try {validateArtifactPublication(version.artifactPublication,work,version,ownerKey);} catch {fail('LEDGER_CORRUPT');}
      }
      if (version.preparationBinding !== undefined) validatePreparationBinding(version.preparationBinding, work, version, 'LEDGER_CORRUPT');
      if(version.durableGeneration!==undefined) {
        const binding=version.durableGeneration;
        if(!object(binding)||Object.keys(binding).sort().join(',')!=='durableJobId,receiptPath,receiptSha256,registrationKey,schemaVersion'||
          binding.schemaVersion!==1||version.kind!=='generate'||version.status!=='COMPLETED'||
          !['durableJobId','registrationKey','receiptPath'].every(key=>typeof binding[key]==='string'&&binding[key].length>0&&binding[key].length<=512)||
          !HASH.test(binding.receiptSha256??''))fail('LEDGER_CORRUPT');
      }
      if(version.postprocessRecovery!==undefined) {
        const recovery=version.postprocessRecovery;
        if(!object(recovery)||Object.keys(recovery).sort().join(',')!=='attempt,code,resultVersion,sourcePin,startedAt,state'||
          recovery.attempt!==1||!['RUNNING','COMPLETED','FAILED'].includes(recovery.state)||
          !HASH.test(recovery.sourcePin??'')||!Number.isFinite(Date.parse(recovery.startedAt))||
          !(recovery.code===null||/^[A-Z0-9_:-]{1,100}$/.test(recovery.code??''))||
          !(recovery.state==='COMPLETED'
            ?recovery.code===null&&Number.isSafeInteger(recovery.resultVersion)&&recovery.resultVersion>version.version
            :recovery.resultVersion===null&&(recovery.state==='FAILED'?typeof recovery.code==='string':recovery.code===null))||
          version.kind!=='generate'||version.status!=='COMPLETED'||!version.durableGeneration)fail('LEDGER_CORRUPT');
      }
      last = version.version;
    }
    for (const grant of Object.values(work.grants))
      if (!object(grant) || typeof grant.enabled !== 'boolean' || !Number.isSafeInteger(grant.revision) || grant.revision < 1) fail('LEDGER_CORRUPT');
    // D7-VC (chat D, D7-2): a work's 视频卡片 plan (absent until the first card edit).
    if (work.plan !== undefined) validateWorkPlanRecordShape(work.plan);
  }
  for (const operation of Object.values(value.operations))
    if (!object(operation) || !value.works[operation.workId]?.versions.some(v => v.version === operation.version) ||
        !HASH.test(operation.digest ?? '')) fail('LEDGER_CORRUPT');
  for (const event of Object.values(value.events))
    if (!object(event) || !HASH.test(event.digest ?? '') || !value.works[event.workId]?.versions.some(v => v.version === event.version)) fail('LEDGER_CORRUPT');
  canonical(value);
  return value;
}

/** A member ledger is authority. Query indexes are disposable derived values. */
export class VideoWorkStore {
  constructor(root) {
    if (!isAbsolute(root) || root.includes('\0')) fail('STORAGE_CONFIG_INVALID');
    this.root = resolve(root);
  }
  async path(ownerKey, create) {
    if (!HASH.test(ownerKey)) fail('MEMBER_CHANGED');
    const member = join(this.root, 'members', ownerKey);
    for (const path of [this.root, join(this.root, 'members'), member]) {
      try {
        if (create) await mkdir(path, { recursive: true, mode: 0o700 });
        const stat = await lstat(path);
        if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)) fail('STORAGE_UNSAFE');
      } catch (error) {
        if (!create && error?.code === 'ENOENT') break;
        if (error instanceof VideoWorksError) throw error;
        fail('WRITE_FAILED');
      }
    }
    return join(member, 'ledger.json');
  }
  async load(path, ownerKey, borrow=false) {
    let observed = false;
    // A concurrent atomic rename may change the inode or unlink our old fd.
    // Reopen at most three times; never consume bytes from an unstable read.
    for (let attempt = 0; attempt < 3; attempt++) {
      let handle;
      try {
        const started=performance.now(),before = await lstat(path,{bigint:true});
        observed = true;
        if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || (before.mode & 0o077n) || before.size > BigInt(MAX_BYTES)) fail('STORAGE_UNSAFE');
        const identity=ledgerIdentity(before),cached=parsedLedgers.get(path);
        const result=state=>{if(borrow)return state;const start=performance.now(),copy=structuredClone(state);recordPerformance('ledger.clone',performance.now()-start);return copy;};
        if(cached?.ownerKey===ownerKey&&cached.identity===identity){
          retainLedger(path,cached);recordPerformance('ledger.cache-hit',performance.now()-started);
          return result(cached.state);
        }
        parsedLedgers.delete(path);recordPerformance('ledger.cache-miss');
        handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const stat = await handle.stat({bigint:true});
        if (!stat.isFile() || (stat.mode & 0o077n) || stat.nlink > 1n || stat.size > BigInt(MAX_BYTES)) fail('STORAGE_UNSAFE');
        if (ledgerIdentity(stat)!==identity || stat.nlink === 0n) continue;
        if (stat.nlink !== 1n) fail('STORAGE_UNSAFE');
        const bytes = Buffer.alloc(Number(stat.size) + 1);
        let size = 0;
        while (size < bytes.length) {
          const result = await handle.read(bytes, size, bytes.length - size, size);
          if (!result.bytesRead) break;
          size += result.bytesRead;
        }
        if (size > MAX_BYTES) fail('LEDGER_LIMIT');
        if(size!==Number(stat.size)||ledgerIdentity(await handle.stat({bigint:true}))!==identity||ledgerIdentity(await lstat(path,{bigint:true}))!==identity)continue;
        recordPerformance('ledger.read',performance.now()-started);recordPerformance('ledger.bytes',0,size);
        let start=performance.now();
        const state=JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes.subarray(0, size)));
        recordPerformance('ledger.parse',performance.now()-start);start=performance.now();
        validate(state, ownerKey);immutable(state);
        recordPerformance('ledger.validate',performance.now()-start);
        retainLedger(path,{ownerKey,identity,state,bytes:size});
        return result(state);
      } catch (error) {
        if (error?.code === 'ENOENT') {
          parsedLedgers.delete(path);
          if (observed) fail('STORAGE_UNSAFE');
          return borrow?immutable(initial(ownerKey)):initial(ownerKey);
        }
        if (error instanceof VideoWorksError) throw error;
        fail('LEDGER_CORRUPT');
      } finally { await handle?.close(); }
    }
    fail('STORAGE_UNSAFE');
  }
  async read(ownerKey, check) {
    check();
    const path = await this.path(ownerKey, false);
    check();
    const state = await this.load(path, ownerKey);
    check();
    return state;
  }
  /** Immutable validated ledger; every use still checks authority and physical identity. */
  async readAuthority(ownerKey,check){
    check();const path=await this.path(ownerKey,false);check();
    const state=await this.load(path,ownerKey,true);check();return state;
  }
  async update(ownerKey, check, mutate) {
    check();
    const path = await this.path(ownerKey, true);
    check();
    let mutationError;
    const queued=performance.now();
    try {
      return await withFileLock(path, async () => {
        recordPerformance('ledger.queue',performance.now()-queued);
        try {
          check();
          const state = await this.load(path, ownerKey);
          check();
          const before = canonical(state);
          const result = await mutate(state);
          check();
          if (before !== canonical(state)) {
            state.revision++;
            validate(state, ownerKey);
            const bytes = canonical(state) + '\n';
            if (Buffer.byteLength(bytes) > MAX_BYTES) fail('LEDGER_LIMIT');
            await this.load(path, ownerKey); // Refuse a replaced linked target.
            check();
            await writeFileAtomic(path, bytes, { mode: 0o600, dirMode: 0o700, assertCurrent: check });
            // The shared atomic writer intentionally omits crash durability.
            for (const target of [path, dirname(path)]) {
              const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
              try {
                const info=await handle.stat();check();
                if(target===path ? !info.isFile()||info.nlink!==1 : !info.isDirectory())fail('STORAGE_UNSAFE');
                await handle.sync();
              } finally { await handle.close(); }
            }
            check();
          }
          return result;
        } catch (error) { mutationError = error; throw error; }
      }, { waitMs: 10000 });
    } catch (error) {
      if (error instanceof VideoWorksError || (error === mutationError && error?.code && !/^E[A-Z]+$/.test(error.code))) throw error;
      fail('WRITE_FAILED');
    }
  }
}
