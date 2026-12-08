import { createHash, randomUUID } from 'node:crypto';
// C-9 (chat C): the one Seedance state machine: transitions, journal, capacity predicate, queue diagnosis.
import { assertTransition, transitionTriggerSql, isTransition, journalAppend, journalEntry, OCCUPIES_SQL, DISPATCHABLE_SQL,
  COLLECTION_DEADLINE_MS, lifecycleView, preparationState, queueDiagnosis, sameVerdict, isSingleSubmissionRetry } from './seedance-queue.mjs';

const LEASE_MS = 90_000;
const HEX = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const ACTIVE = ['GENERATING', 'DOWNLOADING', 'QC', 'DELIVERY_PENDING', 'SUBMISSION_UNCERTAIN'];
// A tick's own bookkeeping is not a fact. Only these three top-level fields may advance without a release;
// cost, account, authority, business state and any terminal state stay facts and always release.
const OBSERVATION_METADATA = new Set(['revision', 'updatedAt', 'elapsedMs']);
function canonicalObservation(value) {
  if (Array.isArray(value)) return value.map(canonicalObservation);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalObservation(value[key])]));
}
export function stableObservation(value) {
  const facts = {};
  for (const key of Object.keys(value)) if (!OBSERVATION_METADATA.has(key)) facts[key] = value[key];
  return JSON.stringify(canonicalObservation(facts));
}
// Only local collection vocabulary may survive this boundary. Never save an
// arbitrary exception message, stack, URL, provider body or caller-supplied field.
const COLLECTION_ERROR_CODES = new Set([
  'QC_TOOL_UNAVAILABLE','QC_TOOL_DIGEST_MISMATCH','QC_TOOL_EXECUTION_FAILED','QC_TOOL_OUTPUT_INVALID',
  'QC_MEDIA_PROBE_REJECTED','QC_MEDIA_DECODE_REJECTED','QC_SPEC_MISMATCH',
  'COLLECTION_BINDING_MISMATCH', 'COLLECTION_CONTEXT_REQUIRED', 'COLLECTION_DEADLINE_REACHED', 'COLLECTION_SYNC_CONTROL_REQUIRED',
  'DOWNLOAD_CONFIG', 'DOWNLOAD_DISK_FULL', 'DOWNLOAD_INCOMPLETE', 'DOWNLOAD_IO_ERROR', 'DOWNLOAD_NETWORK_ERROR',
  'DOWNLOAD_FIRST_BYTE_TIMEOUT', 'DOWNLOAD_STALLED', 'DOWNLOAD_CANCELLED', 'DOWNLOAD_CHECKPOINT_FAILED',
  'EMPTY_MEDIA', 'MEDIA_BODY_INVALID', 'MEDIA_ENCODING_INVALID', 'MEDIA_LENGTH_INVALID', 'MEDIA_QC_FAILED',
  'MEDIA_RANGE_INVALID', 'MEDIA_REDIRECT_LIMIT', 'MEDIA_TYPE', 'MEDIA_TOO_LARGE', 'MEDIA_URL_EXPIRED_UNCOLLECTED',
  'OUTPUT_COMMIT_FAILED', 'OUTPUT_CONFLICT', 'OUTPUT_IDENTITY_CHANGED', 'OUTPUT_CLAIM_DRIFT',
  'PART_DIGEST_CHANGED', 'PART_IDENTITY_CHANGED', 'PART_RESUME_UNSAFE', 'TASK_RESPONSE_DRIFT',
  'UNTRUSTED_MEDIA_DESTINATION', 'UNTRUSTED_MEDIA_URL', 'RESUME_INPUT_DRIFT', 'RESUME_PROVIDER_DRIFT',
  'DELIVERY_FILE_DRIFT', 'DELIVERY_EVIDENCE_INVALID', 'MEDIA_PROGRESS_INVALID', 'MEDIA_PROGRESS_UNVERIFIED',
  'PREPARATION_BINDING_DRIFT', 'PROVIDER_BINDING_DRIFT', 'PROVIDER_USAGE_DRIFT', 'QUERY_UNAVAILABLE',
]);
const DESTINATION_REASONS = new Set(['LITERAL_NON_PUBLIC','DNS_EMPTY','DNS_NON_PUBLIC','DNS_FAMILY_MISMATCH']);
function destinationDiagnostic(error) {
  return error?.code==='UNTRUSTED_MEDIA_DESTINATION'?{
    reason:DESTINATION_REASONS.has(error.reason)?error.reason:'UNKNOWN',
    resourceId:['video','last_frame'].includes(error.resourceId)?error.resourceId:'UNKNOWN'
  }:{};
}
function collectionError(error) {
  const observed = typeof error?.code === 'string' ? error.code : '';
  const code = COLLECTION_ERROR_CODES.has(observed) || /^DOWNLOAD_HTTP_[1-5][0-9]{2}$/.test(observed)
    ? observed : 'COLLECTION_INTERRUPTED';
  const retryable = ['DOWNLOAD_NETWORK_ERROR','DOWNLOAD_FIRST_BYTE_TIMEOUT','DOWNLOAD_STALLED','DOWNLOAD_INCOMPLETE',
    'DOWNLOAD_HTTP_408','DOWNLOAD_HTTP_429','QUERY_UNAVAILABLE'].includes(code) || /^DOWNLOAD_HTTP_5[0-9]{2}$/.test(code);
  return { code, field: 'collection', retryable, ...destinationDiagnostic({...error,code}) };
}

export class DurableGenerationError extends Error {
  constructor(code, field = 'job', hint = '请通过原任务查看状态，不要重新提交', retryable = false) {
    super(hint);
    this.name = 'DurableGenerationError';
    this.code = code;
    this.status = 409;
    this.detail = { code, field, expected: 'CURRENT_BOUND_HOST_AUTHORITY', hint, retryable };
  }
}
const fail = (code, field) => { throw new DurableGenerationError(code, field); };
function id(value, field) { if (typeof value !== 'string' || !ID.test(value)) fail('DURABLE_INPUT_INVALID', field); return value; }
function digest(value, field) { if (typeof value !== 'string' || !HEX.test(value)) fail('DURABLE_INPUT_INVALID', field); return value; }
function integer(value, field, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('DURABLE_INPUT_INVALID', field);
  return value;
}
function closed(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) fail('DURABLE_INPUT_INVALID');
}
function relative(value, field) {
  if (typeof value !== 'string' || !value || /[\0-\x1f]/.test(value)) fail('DURABLE_INPUT_INVALID', field);
  return value;
}
function synchronousValue(check, ...args) {
  if (typeof check !== 'function') fail('DURABLE_AUTHORITY_REQUIRED');
  const result = check(...args);
  if (result && typeof result.then === 'function') {
    Promise.resolve(result).catch(() => {});
    fail('DURABLE_ASYNC_AUTHORITY_INVALID');
  }
  return result;
}
function synchronousCheck(check, ...args) {
  const result=synchronousValue(check,...args);
  if(result===false)fail('DURABLE_AUTHORITY_REVOKED');
  return result;
}
function ownerAuthority(scope) {
  if (typeof scope?.assertCurrent !== 'function') fail('DURABLE_AUTHORITY_REQUIRED');
  digest(scope.ownerKey, 'ownerKey');id(scope.recoveryScope, 'recoveryScope');
  synchronousCheck(scope.assertCurrent);
}
function authority(scope) {
  ownerAuthority(scope);digest(scope.providerKey, 'providerKey');digest(scope.accountKey, 'accountKey');
}
function bindings(value) {
  const keys=['sessionId','taskId','version','workId','reservationId','operationId','jobPath','jobSha256'];
  const legacy=Object.hasOwn(value??{},'approvalPath');
  if(legacy)keys.push('approvalPath','approvalSha256');
  closed(value,keys);
  for (const k of ['sessionId','taskId','workId','reservationId','operationId']) id(value[k], k);
  if(typeof value.version!=='string'||!/^V[1-9][0-9]{0,3}$/.test(value.version))fail('DURABLE_INPUT_INVALID','version');
  relative(value.jobPath,'jobPath');digest(value.jobSha256,'jobSha256');
  if(legacy){relative(value.approvalPath,'approvalPath');digest(value.approvalSha256,'approvalSha256');}
  return JSON.stringify(Object.fromEntries(keys.map(k=>[k,value[k]])));
}
function safeError(value) {
  if (value == null) return null;
  const diagnosticKeys=value.code==='UNTRUSTED_MEDIA_DESTINATION'?['reason','resourceId'].filter(k=>Object.hasOwn(value,k)):[];
  closed(value, ['code', 'field', 'retryable', ...diagnosticKeys]);
  id(value.code, 'error.code'); id(value.field, 'error.field');
  if (typeof value.retryable !== 'boolean') fail('DURABLE_INPUT_INVALID', 'error.retryable');
  // Do not persist raw provider message, URL, credential, prompt or response body.
  return JSON.stringify({...value,...(diagnosticKeys.length?destinationDiagnostic(value):{})});
}
// Preserve literal diagnostic wording, never infer a cause from it. Only a
// closed technical vocabulary and unit-bearing quantities survive; arbitrary
// provider prose and reflected request values are explicitly redacted.
const DIAGNOSTIC_WORDS = new Set(('a an and are as at be because between but by can cannot content contains count could duration each empty exceeds expected failed field file format for from greater has have image images in input invalid is length less limit maximum minimum missing model more must no not number of only or output parameter parameters provided reference request required resolution seconds should size specified sum support supported supports than that the this to too total type unsupported valid value values video videos was were when with within audio audios equal ratio access accessible account asset assets authorization authorized unavailable denied forbidden does exist exists expired found permission project region mismatch mismatched status processing pending dimensions height width range wav mp3 generate_audio return_last_frame watermark output_format omni_reference_task_type image_url video_url audio_url url first_frame last_frame reference_image reference_video reference_audio').split(' '));
const DIAGNOSTIC_QUANTITY = /^\d{1,9}(?:\.\d{1,3})?\s*(?:milliseconds?|seconds?|ms|s|bytes?|kb|mb|gb|pixels?|fps)$/i;
export function redactProviderDiagnostic(message, privateValues = []) {
  if (typeof message !== 'string' || !message.trim()) return null;
  const mark='[redacted]';let text=message.toLowerCase(),redacted=false,truncated=false;
  const mask=()=>{redacted=true;return mark;};
  // Match against unchanged text so nested and overlapping private values cannot
  // invalidate each other's matches. Replace each covered span only once.
  const covered=new Uint8Array(text.length);
  const values=new Set(privateValues.filter(value=>typeof value==='string'&&value.length).map(value=>value.toLowerCase()));
  for(const value of values){
    if(value.length>text.length)continue;
    // KMP prefix fallback visits the text once per value, including self-overlap.
    const fallback=new Uint32Array(value.length);
    for(let i=1,matched=0;i<value.length;i++){
      while(matched&&value[i]!==value[matched])matched=fallback[matched-1];
      if(value[i]===value[matched])matched++;
      fallback[i]=matched;
    }
    let coveredEnd=0,matched=0;
    for(let i=0;i<text.length;i++){
      while(matched&&text[i]!==value[matched])matched=fallback[matched-1];
      if(text[i]===value[matched])matched++;
      if(matched!==value.length)continue;
      const end=i+1;
      // Earlier occurrences of this same value have already covered their prefix.
      covered.fill(1,Math.max(end-value.length,coveredEnd),end);coveredEnd=end;
      matched=fallback[matched-1];
    }
  }
  const parts=[];let plainStart=0,index=0;
  while(index<text.length){
    if(!covered[index]){index++;continue;}
    parts.push(text.slice(plainStart,index),mask());
    while(index<text.length&&covered[index])index++;
    plainStart=index;
  }
  text=parts.join('')+text.slice(plainStart);
  // Mask known private values in the bounded provider response before selecting an excerpt.
  truncated=text.length>8192;
  text=text.slice(0,8192);
  text=text.replace(/\b(?:bearer\s+\S+|request[\s_-]*id\s*:\s*\S+)|\b[a-z][a-z0-9+.-]*:\/\/\S+|\bdata:\S+/gi,mask);
  text=text.replace(/"[^"]*"|'[^']*'|\x60[^\x60]*\x60/g,quoted=>{
    const field=quoted.slice(1,-1).toLowerCase();return DIAGNOSTIC_WORDS.has(field)?field:mask();
  });
  const tokens=text.match(/\[redacted\]|\d{1,9}(?:\.\d{1,3})?\s*(?:milliseconds?|seconds?|ms|s|bytes?|kb|mb|gb|pixels?|fps)\b|[a-z_][a-z0-9_-]*|[.,:;()!?]|[^\s]+/gi)??[];
  const output=[];let length=0;
  for(const token of tokens){
    const lower=token.toLowerCase().replace(/\s+/g,' ');
    const safe=DIAGNOSTIC_WORDS.has(lower)||DIAGNOSTIC_QUANTITY.test(lower)||/^[.,:;()!?]$/.test(lower);
    const value=safe?lower:mask();
    if(value===mark&&output.at(-1)===mark)continue;
    if(length+value.length+1>1200){truncated=true;break;}
    output.push(value);length+=value.length+1;
  }
  const excerpt=output.join(' ').replace(/\s+([.,:;!?])/g,'$1').replace(/\(\s+/g,'(').replace(/\s+\)/g,')');
  return {message:excerpt||mark,redacted,truncated};
}
function retainedProviderDiagnostic(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='message,redacted,truncated'
    ||typeof value.message!=='string'||value.message.length>1200||typeof value.redacted!=='boolean'||typeof value.truncated!=='boolean')return null;
  const checked=redactProviderDiagnostic(value.message);
  if(!checked||checked.message!==value.message||checked.truncated)return null;
  return {message:value.message,redacted:value.redacted||checked.redacted,truncated:value.truncated};
}
function admissionFacts(value) {
  const keys=['preparationSha256','quoteSha256','rightsSha256','humanEventSha256','maxAmountUnits','currency','amountScale','expiresAtMs'];
  closed(value,keys);
  for(const k of keys.slice(0,4))digest(value[k],k);
  if(value.currency!=='CNY'||value.amountScale!==1000000||typeof value.maxAmountUnits!=='string'||
    !/^[1-9][0-9]{0,79}$/.test(value.maxAmountUnits))fail('DURABLE_INPUT_INVALID','maxAmountUnits');
  integer(value.expiresAtMs,'expiresAtMs',1);
  return JSON.stringify(Object.fromEntries(keys.map(k=>[k,value[k]])));
}
function requestIntent(value) {
  closed(value,['mode','source']);
  if(value.mode!=='generate')fail('GENERATION_NOT_REQUESTED');
  const source=value.source,keys=['sessionId','humanMessageId','contentSha256'];
  if(source?.planId!==undefined)keys.push('planId','planRevision');
  if(source?.requirementsSha256!==undefined)keys.push('requirementsSha256');
  closed(source,keys);id(source.sessionId,'sessionId');id(source.humanMessageId,'humanMessageId');digest(source.contentSha256,'contentSha256');
  // Each plan kind keeps its own revision identity: a schedule plan (schedule:<task id>) the SHA-256 of its saved
  // definition, a goal plan its positive integer revision.
  if(source.planId!==undefined){
    id(source.planId,'planId');
    if(source.planId.startsWith('schedule:'))digest(source.planRevision,'planRevision');else integer(source.planRevision,'planRevision',1);
  }
  if(source.requirementsSha256!==undefined)digest(source.requirementsSha256,'requirementsSha256');
  return JSON.stringify({mode:'generate',source:Object.fromEntries(keys.map(k=>[k,source[k]]))});
}
function preparationSnapshot(value) {
  if(value?.schema_version==='ark-preparation.v2'){
    const required=['schema_version','job_id','job_version','owner_id','input_sha256','spec_sha256','characters_sha256','provider_sha256','created_at'];
    const optional=['owner_generation','catalog_revision','catalog_sha256','policy_sha256','docs_sha256','member_cost_policy_sha256'];
    if(required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!required.includes(k)&&!optional.includes(k)))fail('DURABLE_INPUT_INVALID','preparation');
    id(value.job_id,'job_id');id(value.owner_id,'owner_id');
    if(!/^V[1-9][0-9]{0,3}$/.test(value.job_version)||!Number.isFinite(Date.parse(value.created_at)))fail('DURABLE_INPUT_INVALID','preparation');
    for(const k of ['input_sha256','spec_sha256','characters_sha256','provider_sha256'])digest(value[k],k);
    return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])));
  }
  const keys=['schema_version','job_id','job_version','owner_id','owner_generation','input_sha256','spec_sha256',
    'characters_sha256','provider_sha256','catalog_revision','catalog_sha256','policy_sha256','docs_sha256','member_cost_policy_sha256','created_at'];
  closed(value,keys);
  if(value.schema_version!=='ark-preparation.v1'||typeof value.job_version!=='string'||!/^V[1-9][0-9]{0,3}$/.test(value.job_version))fail('REPREPARE_REQUIRED');
  id(value.job_id,'job_id');id(value.owner_id,'owner_id');integer(value.owner_generation,'owner_generation');
  integer(value.catalog_revision,'catalog_revision',1);
  for(const k of ['input_sha256','spec_sha256','characters_sha256','provider_sha256','catalog_sha256','policy_sha256','docs_sha256','member_cost_policy_sha256'])digest(value[k],k);
  if(typeof value.created_at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value.created_at)||!Number.isSafeInteger(Date.parse(value.created_at)))fail('DURABLE_INPUT_INVALID','created_at');
  return JSON.stringify(Object.fromEntries(keys.map(k=>[k,value[k]])));
}
export function effectiveConcurrency(configured = 2, verifiedLimit = null) {
  integer(configured,'maxConcurrent',1);
  return verifiedLimit===null?configured:Math.min(configured,integer(verifiedLimit,'verifiedProviderLimit',1));
}
export function collectionDelay(attempt, retryAfterMs = 0, random = Math.random) {
  integer(attempt, 'attempt'); integer(retryAfterMs, 'retryAfterMs');
  const base = Math.min(60_000, 5_000 * (2 ** Math.min(attempt, 4)));
  const sample = random();
  if (!Number.isFinite(sample) || sample < 0 || sample > 1) fail('DURABLE_INPUT_INVALID', 'jitter');
  return Math.max(retryAfterMs, 5_000, Math.min(60_000, Math.round(base * (0.8 + 0.2 * sample))));
}

// A plain fetch exception (including a DNS-looking message) is never proof of zero sent bytes.
// The verifier is supplied by the trusted Host transport or this executor's
// invocation closure, never from tool JSON. Invocation proof is not a claim
// about transport bytes; it proves the transport was never called at all.
export function classifyCreateOutcome(result, verifyNotSent = () => false) {
  if (!result?.httpStatus && !result?.taskId &&
      (result?.invocationEvidence && synchronousValue(verifyNotSent,result.invocationEvidence)===true ||
       result?.transportEvidence && synchronousValue(verifyNotSent,result.transportEvidence)===true)) {
    return { kind: 'NOT_SENT', code: 'CREATE_NOT_SENT_PROVEN', taskId: null };
  }
  const status = result?.httpStatus;
  const taskId = typeof result?.taskId === 'string' && ID.test(result.taskId) ? result.taskId : null;
  if (Number.isInteger(status) && status >= 200 && status < 300 && taskId) return { kind: 'ACCEPTED', code: 'TASK_ACCEPTED', taskId };
  const rejected = new Set(['InvalidParameter', 'InvalidRequest', 'AuthenticationError', 'PermissionDenied', 'InvalidApiKey']);
  if (!taskId && [400,401,403,422].includes(status) && rejected.has(result?.providerCode)) {
    return { kind: 'REJECTED', code: 'CREATE_REJECTED', taskId: null };
  }
  return { kind: 'UNKNOWN', code: 'SUBMISSION_UNCERTAIN', taskId: null };
}

/**
 * Extends the existing SubmissionLedger connection. Does not open a database,
 * resolve credentials, scan historical data, create jobs or grant authorization.
 */
// R69 / UR-02 (C §5.4): what the row keeps of a check. `result` is checkOriginalCreate's result (the next `previous`).
function originalCheckRecord(result, at) {
  const evidence = result?.evidence ?? {};
  const reads = Array.isArray(evidence.emptyReads) ? evidence.emptyReads.length : 0;
  return JSON.stringify({ verdict: result.verdict, reason: result.reason, checkedAt: new Date(at).toISOString(), reads: Math.max(1, reads),
    evidenceSha256: createHash('sha256').update(JSON.stringify(evidence)).digest('hex'),
    result: JSON.parse(JSON.stringify({ verdict: result.verdict, ...(result.taskId ? { taskId: result.taskId } : {}), reason: result.reason, evidence })) });
}
const ATTEMPT_OUTCOME = { TASK_ACCEPTED: 'ACCEPTED', TASK_ACCEPTED_RECOVERED: 'ACCEPTED', CREATE_REJECTED: 'REJECTED',
  CREATE_NOT_SENT_PROVEN: 'NOT_ACCEPTED_PROVEN', ORIGINAL_CHECKED_NOT_ACCEPTED: 'NOT_ACCEPTED_PROVEN', PAID_RESUBMIT_LIMIT: 'NOT_ACCEPTED_PROVEN',
  CREATE_RATE_LIMITED: 'RATE_LIMITED' };
/**
 * R69 / UR-02 (C §4.2): the closed `submission` block of a task-intent request: every POST (the last ≤ 10, numbered up to
 * the exact count), its settled outcome, the last original check, and tasksCreated (1 once a task is held, 0 only when every
 * attempt is proven not accepted or rejected, null otherwise: never a zero for an unknown).
 */
function submissionView(r) {
  if (r.sd_request_intent === null || r.approval_id !== 'request-' + r.sd_id) return {};
  let journal; try { journal = JSON.parse(r.sd_journal ?? '[]'); } catch { return {}; }
  if (!Array.isArray(journal)) return {};
  const attempts = [];
  for (const entry of journal) {
    if (entry?.code === 'CREATE_DISPATCH_INTENT') { attempts.push({ at: entry.at, outcome: 'UNKNOWN', httpStatus: null, providerCode: null }); continue; }
    const last = attempts.at(-1);
    if (last && Object.hasOwn(ATTEMPT_OUTCOME, entry?.code)) last.outcome = ATTEMPT_OUTCOME[entry.code];
  }
  const count = Math.max(r.sd_dispatches ?? 0, attempts.length);
  if (!count || !attempts.length) return {};
  const latest = attempts.at(-1);
  if (Number.isSafeInteger(r.http_status)) latest.httpStatus = r.http_status;
  if (latest.outcome === 'REJECTED') { try { latest.providerCode = JSON.parse(r.sd_error)?.code ?? null; } catch { latest.providerCode = null; } }
  const shown = attempts.slice(-10).map((a, i, list) => ({ n: count - list.length + i + 1, at: a.at, outcome: a.outcome, httpStatus: a.httpStatus,
    providerCode: typeof a.providerCode === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(a.providerCode) ? a.providerCode : null }));
  let check = null;
  try { const v = r.sd_original_check === null ? null : JSON.parse(r.sd_original_check); if (v) check = { verdict: v.verdict, checkedAt: v.checkedAt, reads: v.reads, reason: v.reason }; } catch { check = null; }
  const complete = attempts.length === count;
  const tasksCreated = r.task_id !== null ? 1 : complete && attempts.every(a => ['NOT_ACCEPTED_PROVEN', 'REJECTED'].includes(a.outcome)) ? 0 : null;
  return { submission: { schemaVersion: 1, requestId: r.approval_id, attemptCount: count, attempts: shown, originalCheck: check, tasksCreated } };
}
export function createDurableGenerationStore(ledger, { now = Date.now, readRetryPolicy } = {}) {
  const db = ledger?.db;
  if (!db?.prepare || !db?.exec) fail('DURABLE_LEDGER_REQUIRED');
  const timestamp = () => integer(now(), 'clock');
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  transaction(() => {
    const existing = new Set(db.prepare('PRAGMA table_info(ark_submissions)').all().map(r => r.name));
    for (const key of ['approval_id','nonce','job_id','job_digest','output_dir','state','task_id','poll_lease_token','poll_lease_expires_at','created_at','updated_at']) {
      if (!existing.has(key)) fail('DURABLE_LEDGER_SCHEMA', key);
    }
    const columns = {
      sd_id: 'TEXT', sd_owner: 'TEXT', sd_provider: 'TEXT', sd_account: 'TEXT', sd_scope: 'TEXT', sd_binding: 'TEXT',
      sd_phase: 'TEXT', sd_send_fact: 'TEXT', sd_revision: 'INTEGER NOT NULL DEFAULT 0',
      sd_epoch: 'INTEGER NOT NULL DEFAULT 0', sd_service: 'TEXT', sd_next_at: 'INTEGER',
      sd_deadline: 'INTEGER', sd_first_intent: 'INTEGER', sd_attempt: 'INTEGER NOT NULL DEFAULT 0',
      sd_remote_done: 'INTEGER NOT NULL DEFAULT 0', sd_error: 'TEXT', sd_delivery: 'TEXT', sd_recovery: 'TEXT',
      sd_request_id: 'TEXT', sd_correlation: 'TEXT', sd_provider_outcome: "TEXT NOT NULL DEFAULT 'UNKNOWN'", sd_request_evidence:'TEXT',
      sd_preparation_id:'TEXT',sd_admission:'TEXT',sd_request_intent:'TEXT',sd_dispatch_token:'TEXT',sd_legacy_source:'TEXT',sd_media:'TEXT',sd_usage:'TEXT',sd_usage_cost:'TEXT',sd_resume_phase:'TEXT',sd_source_root:'TEXT',
      sd_batch:'TEXT',sd_journal:'TEXT',sd_queue:'TEXT', // C-9: transition journal; last queue diagnosis (additive, nullable)
      // Historical automatic-resubmit count (retained, never incremented by the single-submission policy), the last original-check verdict,
      // and the exact number of POSTs of this request (the journal keeps only its last 64 entries).
      sd_resubmits:'INTEGER NOT NULL DEFAULT 0',sd_original_check:'TEXT',sd_dispatches:'INTEGER NOT NULL DEFAULT 0',sd_unknown_retry:'INTEGER NOT NULL DEFAULT 0'
    };
    for (const [name, type] of Object.entries(columns)) {
      if (!existing.has(name)) db.exec('ALTER TABLE ark_submissions ADD COLUMN ' + name + ' ' + type);
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ark_submissions_sd_id ON ark_submissions(sd_id) WHERE sd_id IS NOT NULL');
    db.exec('CREATE INDEX IF NOT EXISTS ark_submissions_sd_due ON ark_submissions(sd_owner,sd_provider,sd_scope,sd_next_at)');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ark_submissions_sd_task ON ark_submissions(sd_owner,sd_account,task_id) WHERE sd_id IS NOT NULL AND task_id IS NOT NULL');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ark_submissions_job_digest_uq ON ark_submissions(job_digest)');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ark_submissions_output_dir_uq ON ark_submissions(output_dir)');
    db.exec(`
      CREATE TABLE IF NOT EXISTS ark_preparations (
        preparation_id TEXT PRIMARY KEY, owner_key TEXT NOT NULL, provider_key TEXT NOT NULL,
        recovery_scope TEXT NOT NULL, account_key TEXT NOT NULL, session_id TEXT NOT NULL, task_id TEXT NOT NULL,
        version INTEGER NOT NULL, descriptor_path TEXT NOT NULL, descriptor_sha256 TEXT NOT NULL,
        input_sha256 TEXT NOT NULL, policy_sha256 TEXT NOT NULL, catalog_sha256 TEXT NOT NULL,
        roles_sha256 TEXT NOT NULL, rights_sha256 TEXT, step TEXT NOT NULL,
        revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        durable_job_id TEXT NOT NULL UNIQUE, work_id TEXT NOT NULL, snapshot TEXT NOT NULL, snapshot_sha256 TEXT NOT NULL,
        UNIQUE(owner_key,session_id,task_id,version)
      ) STRICT;
      DROP TRIGGER IF EXISTS ark_durable_fence_update;
      CREATE TRIGGER ark_durable_fence_update BEFORE UPDATE ON ark_submissions
      WHEN OLD.sd_id IS NOT NULL AND (NEW.sd_revision <= OLD.sd_revision OR
        NEW.sd_id IS NOT OLD.sd_id OR NEW.sd_owner IS NOT OLD.sd_owner OR
        NEW.sd_provider IS NOT OLD.sd_provider OR NEW.sd_account IS NOT OLD.sd_account OR NEW.sd_scope IS NOT OLD.sd_scope OR
        NEW.approval_id IS NOT OLD.approval_id OR NEW.nonce IS NOT OLD.nonce OR
        NEW.output_dir IS NOT OLD.output_dir OR
        ((NEW.job_digest IS NOT OLD.job_digest OR NEW.sd_binding IS NOT OLD.sd_binding) AND NOT
          (OLD.sd_send_fact='NOT_SENT' AND OLD.task_id IS NULL AND
           OLD.sd_phase IN ('QUEUED','NEEDS_CONFIRMATION') AND OLD.poll_lease_token IS NULL AND NEW.sd_request_intent IS NOT NULL AND
           (OLD.sd_request_intent IS NULL OR
             (NEW.sd_request_intent IS OLD.sd_request_intent AND OLD.sd_legacy_source IS NULL AND
              OLD.sd_dispatches=0 AND OLD.sd_first_intent IS NULL AND OLD.sd_dispatch_token IS NULL AND
              json_valid(coalesce(OLD.sd_journal,'[]')) AND json_type(coalesce(OLD.sd_journal,'[]'))='array' AND NOT EXISTS
                (SELECT 1 FROM json_each(coalesce(OLD.sd_journal,'[]')) WHERE json_extract(value,'$.code')='CREATE_DISPATCH_INTENT') AND
              coalesce(json_extract(NEW.sd_legacy_source,'$.retryPolicyUpgrade'),0)=1 AND
              json_extract(NEW.sd_legacy_source,'$.jobDigest') IS OLD.job_digest AND
              NEW.outcome_code='ORIGINAL_UNSENT_REQUEST_CONVERTED')))) OR
        NEW.sd_preparation_id IS NOT OLD.sd_preparation_id OR NEW.sd_admission IS NOT OLD.sd_admission OR
        (OLD.task_id IS NOT NULL AND NEW.task_id IS NOT OLD.task_id))
      BEGIN SELECT RAISE(ABORT,'ARK_DURABLE_WRITER_REQUIRED'); END;
      CREATE TRIGGER IF NOT EXISTS ark_durable_fence_delete BEFORE DELETE ON ark_submissions
      WHEN OLD.sd_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'ARK_DURABLE_FACT_RETAINED'); END;
    `);
    db.exec(`DROP TRIGGER IF EXISTS ark_request_fact_update;
      CREATE TRIGGER ark_request_fact_update BEFORE UPDATE ON ark_submissions
      WHEN (OLD.sd_request_intent IS NOT NULL AND NEW.sd_request_intent IS NOT OLD.sd_request_intent) OR
        (OLD.sd_legacy_source IS NOT NULL AND NEW.sd_legacy_source IS NOT OLD.sd_legacy_source)
      BEGIN SELECT RAISE(ABORT,'ARK_REQUEST_FACT_RETAINED'); END;`);
    // C-9: the transition table is also a trigger, so no writer can move a phase outside it.
    db.exec(transitionTriggerSql());
    const preparationColumns=new Set(db.prepare('PRAGMA table_info(ark_preparations)').all().map(r=>r.name));
    if(!preparationColumns.has('host_binding'))db.exec('ALTER TABLE ark_preparations ADD COLUMN host_binding TEXT');
    if(!preparationColumns.has('legacy_source'))db.exec('ALTER TABLE ark_preparations ADD COLUMN legacy_source TEXT');
  });
  const scopeArgs = scope => [scope.ownerKey, scope.providerKey, scope.recoveryScope];
  function row(scope, jobId) {
    authority(scope); id(jobId, 'durableJobId');
    const value = db.prepare('SELECT rowid AS queue_order,* FROM ark_submissions WHERE sd_id=? AND sd_owner=? AND sd_provider=? AND sd_scope=?').get(jobId, ...scopeArgs(scope));
    if (!value || value.sd_account !== scope.accountKey) fail('DURABLE_JOB_NOT_FOUND');
    return value;
  }
  function change(r, values) {
    // C-9: every phase/send-fact change is checked against the one table and journaled in this same transaction,
    // before the action it enables. Legacy uncertainty keeps its archived raw diagnosis.
    if (values.sd_phase !== undefined && values.sd_phase !== r.sd_phase) assertTransition(r.sd_id === null ? null : r.sd_phase, values.sd_phase);
    if (r.sd_queue != null && values.sd_phase !== undefined && values.sd_phase !== 'QUEUED' && values.sd_queue === undefined && !legacyHistory(r)) values = { ...values, sd_queue: null };
    if (isTransition(r, values)) values = { ...values, sd_journal: journalAppend(r.sd_journal, journalEntry(r, values, { revision: r.sd_revision + 1, at: new Date(timestamp()).toISOString() })) };
    const keys = Object.keys(values);
    const result = db.prepare('UPDATE ark_submissions SET ' + keys.map(k => k + '=?').join(',') +
      ',sd_revision=sd_revision+1,updated_at=? WHERE approval_id=? AND sd_revision=?')
      .run(...keys.map(k => values[k]), new Date(Math.max(timestamp(), Date.parse(r.updated_at) || 0)).toISOString(), r.approval_id, r.sd_revision);
    if (result.changes !== 1) fail('DURABLE_STATE_CONFLICT');
  }
  function current(scope, token) {
    closed(token, ['jobId','serviceId','epoch','token']);
    const r = row(scope, token.jobId);
    if (r.sd_service !== token.serviceId || r.sd_epoch !== token.epoch || r.poll_lease_token !== token.token ||
        r.poll_lease_expires_at <= timestamp()) fail('DURABLE_WORKER_STALE');
    if (['CANCELLED','COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED','DELIVERED','FAILED','QC_FAILED'].includes(r.sd_phase)) fail('DURABLE_WORKER_STOPPED');
    // C-9: the 24 h deadline bounds work whose provider result is still unknown; a known success is always collected.
    if (r.sd_deadline !== null && timestamp() >= r.sd_deadline && r.sd_provider_outcome === 'UNKNOWN') fail('COLLECTION_DEADLINE_REACHED');
    return r;
  }
  // Keep the dispatch deadline as history; known-success media uses its bounded recovery round.
  const collectionDeadline = r => r.sd_provider_outcome === 'SUCCEEDED' ? null : r.sd_deadline;
  function view(r) {
    return {
      durableJobId: r.sd_id, approvalId: r.approval_id, requestId:r.sd_request_intent===null?null:r.approval_id, requestIntent:r.sd_request_intent===null?null:JSON.parse(r.sd_request_intent),legacySource:r.sd_legacy_source===null?null:JSON.parse(r.sd_legacy_source), jobId:r.job_id, jobDigest: r.job_digest,
      state: r.state, phase: r.sd_phase, resumePhase: r.sd_resume_phase, sendFact: r.sd_send_fact, taskId: r.task_id,outputDir:r.output_dir,
      binding: JSON.parse(r.sd_binding), sourceRoot:r.sd_source_root, revision: r.sd_revision, nextAt: r.sd_next_at,
      deadlineAt: collectionDeadline(r), attempt: r.sd_attempt, providerRequestId: r.sd_request_id,
      delivery: r.sd_delivery === null ? null : JSON.parse(r.sd_delivery),
      preparationId:r.sd_preparation_id,admission:r.sd_admission===null?null:JSON.parse(r.sd_admission),
      media:r.sd_media===null?{resources:{},artifacts:null}:JSON.parse(r.sd_media),
      ownerKey:r.sd_owner,providerKey:r.sd_provider,accountKey:r.sd_account,recoveryScope:r.sd_scope
    };
  }
  function scopedWrite(scope, operation) { authority(scope); return transaction(() => { const r = operation(); authority(scope); return r; }); }
  function releaseValues() { return { poll_lease_token: null, poll_lease_expires_at: null, sd_service: null }; }
  // R64's 429 response was not proof that Create never ran. Scope and preserve
  // that row before any new dispatch; opening the ledger alone changes no jobs.
  function legacyCreate(r) {
    if (!['QUEUED','NEEDS_CONFIRMATION'].includes(r.sd_phase) || r.sd_send_fact !== 'NOT_SENT' ||
        r.task_id !== null || r.sd_provider_outcome !== 'UNKNOWN') return null;
    let error, queue;
    try { error = r.sd_error === null ? null : JSON.parse(r.sd_error); } catch { error = undefined; }
    try { queue = r.sd_queue === null ? null : JSON.parse(r.sd_queue); } catch { queue = undefined; }
    const marked = r.http_status === 429 || r.outcome_code === 'CREATE_RATE_LIMITED' ||
      error?.code === 'CREATE_RATE_LIMITED' || queue?.reason === 'RETRY_BACKOFF:429' ||
      queue?.predicate === 'QUEUE_BLOCKED:RETRY_BACKOFF:429';
    if (!marked) return null;
    return r.state === 'QUEUED' && r.http_status === 429 && r.outcome_code === 'CREATE_RATE_LIMITED' &&
      error?.code === 'CREATE_RATE_LIMITED' && error.field === 'submission' && error.retryable === true &&
      r.sd_remote_done === 0 && (queue === null || queue?.schemaVersion === 1 && queue.blocked === true &&
        queue.reason === 'RETRY_BACKOFF:429' && queue.predicate === 'QUEUE_BLOCKED:RETRY_BACKOFF:429')
      ? 'EXACT' : 'AMBIGUOUS';
  }
  function legacyHistory(r) {
    try { const h = JSON.parse(r.sd_legacy_source); return h?.kind === 'LEGACY_CREATE_UNCERTAINTY' ? h : null; }
    catch { return null; }
  }
  function originalLegacyDeadline(r) {
    const valid = value => Number.isSafeInteger(value) && value >= 0 &&
      value <= timestamp() && value <= 8_640_000_000_000_000 - COLLECTION_DEADLINE_MS;
    let start = r.sd_first_intent;
    if (start === null) {
      // A creation date alone cannot establish when dispatch began. Require the same original
      // transition in the retained journal; malformed supplied intent never falls back.
      start = Date.parse(r.created_at);
      let journal; try { journal = JSON.parse(r.sd_journal); } catch { return null; }
      if (!Array.isArray(journal) || !journal.some(e => e.from === 'SUBMITTING' && e.to === 'QUEUED' &&
          e.sendFact === 'NOT_SENT' && e.code === 'CREATE_RATE_LIMITED' && e.at === r.created_at)) return null;
    }
    if (!valid(start)) return null;
    const deadline = start + COLLECTION_DEADLINE_MS;
    if (r.sd_deadline === null) return deadline;
    if (!Number.isSafeInteger(r.sd_deadline) || r.sd_deadline < 0 || r.sd_deadline > 8_640_000_000_000_000) return null;
    return Math.min(deadline, r.sd_deadline);
  }
  function quarantineLegacy(scope, r) {
    const kind = legacyCreate(r);
    if (!kind || r.poll_lease_token && r.poll_lease_expires_at > timestamp()) return r;
    // This immutable slot is already consumed by some old-source adaptations.
    // Do not overwrite it or silently permit their conflicting Create evidence.
    if (r.sd_legacy_source !== null) fail('LEGACY_CREATE_RECONCILIATION_REQUIRED');
    const { queue_order, ...submission } = r;
    const deadline = kind === 'EXACT' ? originalLegacyDeadline(r) : null;
    change(r, { sd_legacy_source: JSON.stringify({schemaVersion:1,kind:'LEGACY_CREATE_UNCERTAINTY',
      approvalId:r.approval_id,jobDigest:r.job_digest,disposition:kind,submission}) });
    r = row(scope, r.sd_id);
    if (r.sd_phase === 'NEEDS_CONFIRMATION') {
      change(r, {sd_phase:'QUEUED',state:'QUEUED',sd_queue:r.sd_queue}); r = row(scope,r.sd_id);
    }
    change(r, {sd_phase:'SUBMITTING',state:'SUBMITTING',sd_queue:r.sd_queue,...releaseValues()}); r = row(scope,r.sd_id);
    change(r, {sd_phase:'SUBMISSION_UNCERTAIN',state:'SUBMISSION_UNCERTAIN',sd_send_fact:'UNKNOWN',
      sd_deadline:deadline ?? 0,sd_next_at:timestamp(),sd_queue:r.sd_queue,sd_epoch:r.sd_epoch+1,...releaseValues()});
    r = row(scope,r.sd_id);
    if (deadline === null || deadline <= timestamp()) {
      change(r, {sd_phase:deadline === null ? 'COLLECTION_STOPPED' : 'COLLECTION_DEADLINE_REACHED',
        sd_resume_phase:'SUBMISSION_UNCERTAIN',sd_queue:r.sd_queue,...releaseValues()});
      r = row(scope,r.sd_id);
    }
    return r;
  }

  function mediaProgress(r,value) {
    const keys=['version','taskId','resourceId','temp','offset','sha256','validator','total','urlDigest','retriesUsed','backoffMs','refreshUsed','complete','deadlineAt','identity','mime','mediaMime','destinationFileName','partPath','committed','qcPassed'];
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k))||
      value.version!==1||value.taskId!==r.task_id||!['video','last_frame'].includes(value.resourceId)||value.deadlineAt!==collectionDeadline(r)||
      typeof value.complete!=='boolean'||typeof value.refreshUsed!=='boolean')fail('MEDIA_PROGRESS_INVALID');
    for(const key of ['offset','retriesUsed','backoffMs'])integer(value[key],key);
    for(const key of ['sha256','urlDigest'])digest(value[key],key);
    closed(value.identity,['dev','ino']);for(const key of ['dev','ino'])integer(value.identity[key],key);
    if(value.total!==null)integer(value.total,'total',value.offset);
    if(value.validator!==null){closed(value.validator,['type','value']);if(!['etag','last-modified'].includes(value.validator.type)||typeof value.validator.value!=='string'||value.validator.value.length>512||/[\r\n]/.test(value.validator.value))fail('MEDIA_PROGRESS_INVALID');}
    for(const key of ['temp','partPath'])if(value[key]!==undefined&&(typeof value[key]!=='string'||value[key].length>4096||!value[key].startsWith('/')||/[\0-\x1f]/.test(value[key])))fail('MEDIA_PROGRESS_INVALID');
    if(value.committed!==undefined&&(value.committed!==true||value.qcPassed!==true||!value.complete))fail('MEDIA_PROGRESS_INVALID');
    return JSON.parse(JSON.stringify(value));
  }
  function mediaWrite(scope,token,operation,verify) {
    return scopedWrite(scope,()=>{
      const r=current(scope,token);
      if(!r.task_id||!['DOWNLOADING','QC'].includes(r.sd_phase))fail('DURABLE_PHASE_INVALID');
      const media=r.sd_media===null?{resources:{},artifacts:null}:JSON.parse(r.sd_media);
      operation(r,media);
      const serialized=JSON.stringify(media);
      if(Buffer.byteLength(serialized)>128*1024)fail('MEDIA_PROGRESS_INVALID');
      if(synchronousValue(verify,media,view(r))!==true)fail('MEDIA_PROGRESS_UNVERIFIED');
      change(r,{sd_media:serialized});return view(row(scope,token.jobId));
    });
  }

  function dispatchRetry(r) {
    const value=typeof readRetryPolicy==='function'?readRetryPolicy(view(r)):null;
    if(!isSingleSubmissionRetry(value))fail('RETRY_POLICY','retry');
    return value;
  }

  const store = {
    enqueue(scope, input, verifyAdmission) {
      // R69 / UR-12 (C §1): a paid request is only the member's task intent. The approval-era form (approval id, nonce,
      // Host budget, native admission) is no longer accepted. Existing column names are historical; nothing stores an
      // approval, a budget or a native proof.
      const batch = input.batch;
      let batchJson = null;
      if (batch !== undefined) {
        closed(batch,['id','index','count']);
        digest(batch.id,'batch.id'); integer(batch.count,'batch.count',1,8); integer(batch.index,'batch.index',1,batch.count);
        batchJson = JSON.stringify({id:batch.id,index:batch.index,count:batch.count});
      }
      closed(input,['durableJobId','requestId','requestKey','jobId','jobDigest','outputDir','binding','preparationId','intent',...(batch ? ['batch'] : [])]);
      const intent=requestIntent(input.intent);
      input={...input,approvalId:input.requestId,nonce:input.requestKey};
      for (const key of ['durableJobId','approvalId','nonce','jobId']) id(input[key], key);
      digest(input.jobDigest, 'jobDigest'); relative(input.outputDir, 'outputDir');
      const binding = bindings(input.binding);
      const admission=null;id(input.preparationId,'preparationId');
      return scopedWrite(scope, () => {
        const old = db.prepare('SELECT * FROM ark_submissions WHERE approval_id=? OR nonce=? OR job_digest=? OR output_dir=?')
          .get(input.approvalId, input.nonce, input.jobDigest, input.outputDir);
        if (old) {
          if (old.sd_id === input.durableJobId && old.approval_id === input.approvalId && old.nonce === input.nonce &&
              old.job_digest === input.jobDigest && old.output_dir === input.outputDir && old.sd_binding === binding &&
              old.sd_owner === scope.ownerKey && old.sd_provider === scope.providerKey && old.sd_account === scope.accountKey && old.sd_scope === scope.recoveryScope &&
              old.sd_preparation_id===input.preparationId&&old.sd_admission===admission&&old.sd_request_intent===intent&&old.sd_batch===batchJson) return view(old);
          fail('APPROVAL_ALREADY_CONSUMED');
        }
        const siblings=db.prepare('SELECT sd_batch FROM ark_submissions WHERE sd_owner=? AND sd_scope=? AND sd_request_intent=?')
          .all(scope.ownerKey,scope.recoveryScope,intent);
        for (const sibling of siblings) {
          const prior=JSON.parse(sibling.sd_batch);
          if (!prior || !batch || prior.id!==batch.id || prior.count!==batch.count || prior.index===batch.index)
            fail('GENERATION_REQUEST_ALREADY_SUBMITTED','taskSource');
        }
        const preparation=store.preparation(scope,input.preparationId),p=preparation.input;
        if(p.step!=='PREPARED_OFFLINE'||p.durableJobId!==input.durableJobId||p.snapshot.job_id!==input.jobId||
          p.snapshot.job_version!==input.binding.version||p.sessionId!==input.binding.sessionId||p.taskId!==input.binding.taskId||p.workId!==input.binding.workId)fail('PREPARATION_BINDING_DRIFT');
        // The existing Host checks the actual task source and account in this transaction.
        synchronousCheck(verifyAdmission,input,preparation);
        const at = new Date(timestamp()).toISOString();
        // C-9: the admitted request is the confirmation; it is journaled as PREPARED → CONFIRMED → QUEUED.
        const journal=journalAppend(journalAppend(null,{rev:preparation.revision+1,at,from:'PREPARED',to:'CONFIRMED',phase:[null,null],sendFact:'NOT_SENT',code:'TASK_INTENT_ADMITTED'}),
          {rev:preparation.revision+1,at,from:'CONFIRMED',to:'QUEUED',phase:[null,'QUEUED'],sendFact:'NOT_SENT',code:'QUEUED'});
        db.prepare(`INSERT INTO ark_submissions
          (approval_id,nonce,job_id,job_digest,output_dir,state,created_at,updated_at,
           sd_id,sd_owner,sd_provider,sd_scope,sd_account,sd_binding,sd_phase,sd_send_fact,sd_revision,sd_next_at,sd_preparation_id,sd_admission,sd_request_intent,sd_journal,sd_batch)
          VALUES (?,?,?,?,?,'QUEUED',?,?,?,?,?,?,?,?,'QUEUED','NOT_SENT',?,?,?,?,?,?,?)`)
          .run(input.approvalId,input.nonce,input.jobId,input.jobDigest,input.outputDir,at,at,
            input.durableJobId,...scopeArgs(scope),scope.accountKey,binding,preparation.revision+1,timestamp(),input.preparationId,admission,intent,journal,batchJson);
        const legacy=db.prepare('SELECT legacy_source FROM ark_preparations WHERE preparation_id=?').get(input.preparationId)?.legacy_source;
        if(legacy)change(row(scope,input.durableJobId),{sd_legacy_source:legacy});
        return view(row(scope, input.durableJobId));
      });
    },
    adoptLegacy(scope, input, verifyOriginalBinding, sourceRoot = null) {
      closed(input,['durableJobId','approvalId','jobDigest','taskId','binding']);
      for (const key of ['durableJobId','approvalId','taskId']) id(input[key],key);
      digest(input.jobDigest,'jobDigest');const binding=bindings(input.binding);
      return scopedWrite(scope,()=>{
        const r=db.prepare('SELECT * FROM ark_submissions WHERE approval_id=?').get(input.approvalId);
        if(!r||r.job_digest!==input.jobDigest||r.task_id!==input.taskId)fail('LEGACY_BINDING_MISMATCH');
        if(r.sd_id!==null){
          const adopted=row(scope,input.durableJobId);
          if(adopted.approval_id!==input.approvalId||adopted.sd_binding!==binding||adopted.sd_source_root!==sourceRoot)fail('LEGACY_BINDING_MISMATCH');
          return view(adopted);
        }
        if(!['SUBMITTED','POLLING'].includes(r.state)||r.poll_lease_token&&r.poll_lease_expires_at>timestamp())fail('LEGACY_TASK_NOT_ADOPTABLE');
        if(synchronousValue(verifyOriginalBinding,Object.freeze({...r}),Object.freeze({...input}),scope)!==true)fail('LEGACY_BINDING_MISMATCH');
        const first=Date.parse(r.created_at);
        if(!Number.isSafeInteger(first)||first<0||first>timestamp())fail('LEGACY_BINDING_MISMATCH');
        change(r,{sd_id:input.durableJobId,sd_owner:scope.ownerKey,sd_provider:scope.providerKey,
          sd_account:scope.accountKey,sd_scope:scope.recoveryScope,sd_binding:binding,
          sd_phase:'GENERATING',sd_send_fact:'ACCEPTED',
          sd_first_intent:first,sd_deadline:null,sd_next_at:timestamp(),sd_source_root:sourceRoot,...releaseValues()});
        return view(row(scope,input.durableJobId));
      });
    },
    get(scope, jobId) {
      const r=row(scope,jobId);
      return legacyCreate(r)?scopedWrite(scope,()=>view(quarantineLegacy(scope,row(scope,jobId)))):view(r);
    },
    list(scope) {
      authority(scope);
      return db.prepare('SELECT * FROM ark_submissions WHERE sd_owner=? AND sd_provider=? AND sd_scope=? AND sd_account=? ORDER BY rowid').all(...scopeArgs(scope),scope.accountKey).map(view);
    },
    // Only already-enrolled rows in this same ledger and original workspace.
    // Membership supplies live authority; persisted keys supply identity only.
    listOriginal(owner) {
      ownerAuthority(owner);
      return db.prepare('SELECT * FROM ark_submissions WHERE sd_owner=? AND sd_scope=? ORDER BY rowid').all(owner.ownerKey,owner.recoveryScope).map(view);
    },
    locatePreparation(owner,taskId,version) {
      ownerAuthority(owner);id(taskId,'taskId');integer(version,'version',1,9999);
      const rows=db.prepare('SELECT work_id,durable_job_id,session_id FROM ark_preparations WHERE owner_key=? AND recovery_scope=? AND task_id=? AND version=?')
        .all(owner.ownerKey,owner.recoveryScope,taskId,version);
      if(rows.length!==1)fail(rows.length?'PREPARATION_BINDING_AMBIGUOUS':'PREPARATION_NOT_FOUND');
      return {workId:rows[0].work_id,durableJobId:rows[0].durable_job_id,sessionId:rows[0].session_id,version:'V'+version};
    },
    originalScope(owner,selector) {
      ownerAuthority(owner);
      const keys=Object.keys(selector??{});
      if(keys.length!==1||!['durableJobId','descriptorPath','preparationId'].includes(keys[0]))fail('DURABLE_INPUT_INVALID');
      const key=keys[0],value=selector[key];
      if(key==='descriptorPath')relative(value,key);else id(value,key);
      let identity;
      if(key==='durableJobId')identity=db.prepare('SELECT sd_provider AS providerKey,sd_account AS accountKey FROM ark_submissions WHERE sd_id=? AND sd_owner=? AND sd_scope=?')
        .get(value,owner.ownerKey,owner.recoveryScope);
      if(!identity){
        const column={durableJobId:'durable_job_id',descriptorPath:'descriptor_path',preparationId:'preparation_id'}[key];
        const where=key==='descriptorPath'?"(descriptor_path=? OR json_extract(legacy_source,'$.preparation.input.descriptorPath')=?)":column+'=?';
        identity=db.prepare('SELECT provider_key AS providerKey,account_key AS accountKey FROM ark_preparations WHERE '+where+' AND owner_key=? AND recovery_scope=?')
          .get(...(key==='descriptorPath'?[value,value]:[value]),owner.ownerKey,owner.recoveryScope);
      }
      if(!identity)fail('DURABLE_JOB_NOT_FOUND');
      const scope=Object.freeze({...owner,...identity});authority(scope);return scope;
    },
    status(scope, jobId) {
      authority(scope);id(jobId,'durableJobId');
      const submission=db.prepare('SELECT sd_id FROM ark_submissions WHERE sd_id=?').get(jobId);
      if(!submission){
        const p=db.prepare('SELECT preparation_id FROM ark_preparations WHERE durable_job_id=?').get(jobId);
        if(!p)fail('DURABLE_JOB_NOT_FOUND');
        return store.preparationStatus(scope,p.preparation_id);
      }
      let r = row(scope, jobId);
      const legacy = legacyCreate(r), deadline = legacy === 'EXACT' ? originalLegacyDeadline(r) : null;
      // Reads can precede migration, or run inside cancel's transaction. Project
      // the same uncertainty without changing raw evidence, leases or revisions.
      if (legacy) r = {...r, sd_send_fact:'UNKNOWN', sd_error:null, sd_deadline:deadline ?? 0,
        sd_phase:deadline === null ? 'COLLECTION_STOPPED' : deadline <= timestamp() ? 'COLLECTION_DEADLINE_REACHED' : 'SUBMISSION_UNCERTAIN'};
      // R69 (UR-12, UR-16; C §4.2): an approval-era row that was never sent waits for no confirmation. It is shown as
      // CANCELLED / LEGACY_JOB_NOT_SENT (never sent, nothing charged); a new generate request still converts it.
      const legacyUnsent = !legacy && r.sd_request_intent === null && r.sd_phase === 'NEEDS_CONFIRMATION' && r.sd_send_fact === 'NOT_SENT' && r.task_id === null;
      if (legacyUnsent) r = {...r, sd_phase:'CANCELLED'};
      const queuePosition = r.sd_phase === 'QUEUED' ? db.prepare("SELECT count(*) AS n FROM ark_submissions WHERE sd_owner=? AND sd_provider=? AND sd_scope=? AND sd_account=? AND sd_phase='QUEUED' AND rowid<=?").get(...scopeArgs(scope),scope.accountKey,r.queue_order).n : null;
      const history=legacyHistory(r);
      let error;try{error=r.sd_error===null?null:JSON.parse(r.sd_error);}catch(e){if(!history)throw e;error=null;}
      const providerError=classifyCreateOutcome({httpStatus:r.http_status,providerCode:error?.code,taskId:r.task_id}).kind==='REJECTED'
        && ['submission','model','content','resolution','ratio','duration','generate_audio','return_last_frame','watermark','output_format','omni_reference_task_type'].includes(error?.field)
        && error.retryable===false ? {code:error.code,field:error.field,retryable:false,httpStatus:r.http_status}:null;
      const lifecycle=lifecycleView(r,{now:timestamp(),position:queuePosition});
      if (legacy) lifecycle.deadlineAt = deadline === null ? null : new Date(deadline).toISOString();
      return Object.freeze({ schemaVersion:1, durableJobId:r.sd_id, revision:r.sd_revision, phase:r.sd_phase,
        code:legacyUnsent ? 'LEGACY_JOB_NOT_SENT' : legacy ? r.sd_phase : history ? (['SUBMISSION_UNCERTAIN','COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED'].includes(r.sd_phase)?r.sd_phase:r.outcome_code) : r.sd_provider_outcome==='REJECTED'?r.outcome_code:error ? error.code : lifecycle.queue?.blocked ? 'QUEUE_BLOCKED' : r.outcome_code, updatedAt:r.updated_at,
        ...(r.sd_provider_outcome==='REJECTED'?{providerError}:{}),
        elapsedMs:Math.max(0,timestamp()-(Number.isSafeInteger(r.sd_first_intent)&&r.sd_first_intent>=0?r.sd_first_intent:Number.isSafeInteger(Date.parse(r.created_at))?Date.parse(r.created_at):timestamp())), queuePosition,
        taskIdKnown:r.task_id!==null, canCancel:['QUEUED','NEEDS_CONFIRMATION','SUBMITTING',...ACTIVE].includes(r.sd_phase),
        providerOutcome:r.sd_provider_outcome,
        ...(r.sd_recovery===null?{}:{recovery:{...JSON.parse(r.sd_recovery),providerTaskId:r.task_id,localTaskId:r.job_id,
          workId:JSON.parse(r.sd_binding).workId,version:JSON.parse(r.sd_binding).version,sendFact:r.sd_send_fact}}),
        usage:r.sd_usage===null?null:JSON.parse(r.sd_usage),usageCost:r.sd_usage_cost===null?null:JSON.parse(r.sd_usage_cost),
        providerBill:'UNKNOWN', memberCharge:'UNKNOWN', lifecycle, ...submissionView(r) });
    },
    claim(scope, jobId, serviceId, { dispatch = false, configured = 2, verifiedLimit = null, checkPolicy = () => {} } = {}) {
      id(serviceId, 'serviceId');
      return scopedWrite(scope, () => {
        let r = quarantineLegacy(scope, row(scope, jobId));
        if(['DELIVERED','FAILED','QC_FAILED','CANCELLED','COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED'].includes(r.sd_phase))return null;
        if (r.poll_lease_token && r.poll_lease_expires_at > timestamp()) return null;
        if (r.sd_deadline !== null && timestamp() >= r.sd_deadline && r.sd_send_fact !== 'NOT_SENT' && r.sd_provider_outcome === 'UNKNOWN' && !['DELIVERED','FAILED','QC_FAILED','CANCELLED'].includes(r.sd_phase)) {
          change(r,{sd_phase:'COLLECTION_DEADLINE_REACHED',sd_resume_phase:r.sd_phase,sd_error:safeError({code:'COLLECTION_DEADLINE_REACHED',field:'collection',retryable:false}),...releaseValues()});
          return null;
        }
        // The intent was durable before fetch; after a crash it cannot authorize another POST.
        if (r.sd_phase === 'SUBMITTING') {
          const unknown = r.sd_send_fact !== 'NOT_SENT';
          change(r,{state:unknown?'SUBMISSION_UNCERTAIN':'QUEUED',sd_phase:unknown?'SUBMISSION_UNCERTAIN':r.sd_request_intent?'QUEUED':'NEEDS_CONFIRMATION',sd_send_fact:unknown?'UNKNOWN':'NOT_SENT',...releaseValues()});
          r=row(scope,jobId);
        }
        if (dispatch) {
          synchronousCheck(checkPolicy);
          if (r.sd_phase!=='QUEUED' || r.sd_send_fact!=='NOT_SENT'||r.task_id!==null||r.sd_provider_outcome!=='UNKNOWN'||r.sd_next_at>timestamp()) return null;
          let retry;
          try{retry=dispatchRetry(r);}catch(error){
            // An unreadable/malformed frozen job waits for explicit repair; it cannot block later valid queue entries.
            change(r,{sd_phase:'NEEDS_CONFIRMATION',sd_error:safeError({code:error?.code??'RETRY_POLICY',field:'retry',retryable:false}),...releaseValues()});
            return null;
          }
          // Old persisted auto-requeues are held before they can acquire another Create lease.
          if((r.sd_dispatches??0)>=retry.max_paid_submissions){
            change(r,{sd_phase:'NEEDS_CONFIRMATION',sd_error:safeError({code:'PAID_RESUBMIT_LIMIT',field:'submission',retryable:false}),...releaseValues()});
            return null;
          }
          // C-9 SD-11: FIFO per member among the jobs the dispatcher can actually send. A job waiting for its retry time,
          // or an old approval row this dispatcher never sends, keeps its place but never blocks the jobs behind it.
          const oldest=db.prepare(`SELECT sd_id FROM ark_submissions WHERE sd_owner=:owner AND sd_provider=:provider AND sd_scope=:scope AND sd_account=:account AND ${DISPATCHABLE_SQL} ORDER BY rowid LIMIT 1`)
            .get({owner:scope.ownerKey,provider:scope.providerKey,scope:scope.recoveryScope,account:scope.accountKey,now:timestamp()});
          if(oldest?.sd_id!==jobId)return null;
          // Capacity is held only by SUBMITTING / SUBMITTED / POLLING / COLLECTING, and by sent-but-unknown work until its
          // deadline. Finished, stopped-with-a-result, cancelled and failed jobs release it. Uncertain POSTs are never resent.
          const active=db.prepare(`SELECT count(*) AS n FROM ark_submissions WHERE sd_owner=:owner AND sd_account=:account AND ${OCCUPIES_SQL}`)
            .get({owner:scope.ownerKey,account:scope.accountKey,now:timestamp()}).n;
          if(active>=effectiveConcurrency(configured,verifiedLimit))return null;
        } else if (!ACTIVE.includes(r.sd_phase) || r.sd_next_at>timestamp()) return null;
        const token={jobId,serviceId,epoch:r.sd_epoch+1,token:randomUUID()};
        change(r,{sd_phase:dispatch?'SUBMITTING':r.sd_phase,state:dispatch?'SUBMITTING':r.state,
          sd_service:serviceId,sd_epoch:token.epoch,poll_lease_token:token.token,poll_lease_expires_at:timestamp()+LEASE_MS});
        return Object.freeze(token);
      });
    },
    assertCurrent(scope, token) { return view(current(scope, token)); },
    /** C-9: why a QUEUED job has not been sent (read only; the same predicates as claim). */
    queueDiagnosis(scope, jobId, { capacity }) {
      const r=row(scope, jobId);integer(capacity,'capacity',1);
      if(legacyCreate(r))return null;
      return queueDiagnosis(db,scope,jobId,{capacity,now:timestamp()});
    },
    /** C-9 watchdog: store the queue verdict on the QUEUED row when its meaning changed (one revision per change). */
    noteQueue(scope, jobId, verdict) {
      return scopedWrite(scope,()=>{
        const r=quarantineLegacy(scope,row(scope,jobId));
        if(legacyCreate(r)||r.sd_phase!=='QUEUED'||r.sd_send_fact!=='NOT_SENT')return null;
        let old=null;try{old=r.sd_queue?JSON.parse(r.sd_queue):null;}catch{old=null;}
        if(sameVerdict(old,verdict))return null;
        const at=new Date(timestamp()).toISOString();
        const value=verdict===null?null:{...verdict,checkedAt:at,since:old?.blocked&&verdict.blocked?old.since:at};
        change(r,{sd_queue:value===null?null:JSON.stringify(value)});
        return store.status(scope,jobId);
      });
    },
    requireFreshConfirmation(scope, jobId) {
      return scopedWrite(scope,()=>{
        const r=quarantineLegacy(scope,row(scope,jobId));
        if(r.sd_phase==='QUEUED'&&r.sd_send_fact==='NOT_SENT'&&(!r.poll_lease_token||r.poll_lease_expires_at<=timestamp()))
          change(r,{sd_phase:'NEEDS_CONFIRMATION',outcome_code:'PAID_CONFIRMATION_REPREPARE_REQUIRED',...releaseValues()});
      });
    },
    saveUsage(scope,token,usage,usageCost=null) {
      closed(usage,['completionTokens','totalTokens']);integer(usage.completionTokens,'completionTokens');
      if(usage.totalTokens!==null)integer(usage.totalTokens,'totalTokens',usage.completionTokens);
      return scopedWrite(scope,()=>{
        const r=current(scope,token);if(!r.task_id||r.sd_send_fact!=='ACCEPTED')fail('TASK_NOT_POLLABLE');
        const serialized=JSON.stringify(usage),cost=usageCost===null?null:JSON.stringify(usageCost);
        if(r.sd_usage!==null&&r.sd_usage!==serialized||r.sd_usage_cost!==null&&r.sd_usage_cost!==cost)fail('PROVIDER_USAGE_DRIFT');
        if(r.sd_usage!==serialized||r.sd_usage_cost!==cost)change(r,{sd_usage:serialized,sd_usage_cost:cost});
        return store.status(scope,token.jobId);
      });
    },
    renew(scope, token) {
      return scopedWrite(scope,()=>{const r=current(scope,token);change(r,{poll_lease_expires_at:Math.min(timestamp()+LEASE_MS,r.sd_provider_outcome==='UNKNOWN'?r.sd_deadline??Number.MAX_SAFE_INTEGER:Number.MAX_SAFE_INTEGER)});return view(row(scope,token.jobId));});
    },
    beginDispatch(scope, token, assertFreshAdmission, requestEvidence = null) {
      if(typeof assertFreshAdmission!=='function')fail('DURABLE_AUTHORITY_REQUIRED');
      if(requestEvidence!==null){
        // R69 (C §5.3, owner O2): the request's own seed, sent in Create, is the only evidence that adopts a task after a lost answer.
        closed(requestEvidence,Object.hasOwn(requestEvidence,'seed')?['bodySha256','model','content','seed']:['bodySha256','model','content']);
        digest(requestEvidence.bodySha256,'request.bodySha256');id(requestEvidence.model,'request.model');
        if(Object.hasOwn(requestEvidence,'seed'))integer(requestEvidence.seed,'request.seed',0,2147483647);
        if(!Array.isArray(requestEvidence.content)||requestEvidence.content.length>64)fail('DURABLE_INPUT_INVALID');
        requestEvidence.content.forEach((item,index)=>{closed(item,['index','type','role']);
          if(item.index!==index||!['text','image_url','video_url','audio_url'].includes(item.type)||![null,'first_frame','last_frame','reference_image','reference_video','reference_audio'].includes(item.role))fail('DURABLE_INPUT_INVALID');});
      }
      return scopedWrite(scope,()=>{
        const r=current(scope,token);
        if(r.sd_phase!=='SUBMITTING'||r.sd_send_fact!=='NOT_SENT')fail('CREATE_ALREADY_DISPATCHED');
        if((r.sd_dispatches??0)>=dispatchRetry(r).max_paid_submissions)fail('CREATE_ALREADY_DISPATCHED');
        if(r.sd_request_intent===null&&(r.sd_admission===null||JSON.parse(r.sd_admission).expiresAtMs<=timestamp()))fail('PAID_APPROVAL_EXPIRED');
        synchronousCheck(assertFreshAdmission,view(r));
        const start=r.sd_first_intent??timestamp();
        // C-9: the 24 h absolute collection deadline starts at this send intent (then COLLECTION_DEADLINE_REACHED / UNKNOWN).
        // An unsent preparation has no collection deadline; this one allowed send establishes it.
        change(r,{sd_send_fact:'DISPATCH_INTENT',sd_dispatch_token:token.token,sd_first_intent:start,sd_deadline:timestamp()+COLLECTION_DEADLINE_MS,outcome_code:'CREATE_DISPATCH_INTENT',
          sd_dispatches:(r.sd_dispatches??0)+1,
          sd_request_evidence:requestEvidence===null?null:JSON.stringify(requestEvidence)});
        return view(row(scope,token.jobId));
      });
    },
    recordOutcome(scope, token, result, verifyNotSent) {
      return scopedWrite(scope,()=>{
        let r;
        try{r=current(scope,token);}catch(error){
          r=row(scope,token.jobId);
          if(r.sd_dispatch_token!==token.token||r.task_id!==null||
            !['COLLECTION_STOPPED','SUBMISSION_UNCERTAIN'].includes(r.sd_phase)||
            !['DISPATCH_INTENT','UNKNOWN'].includes(r.sd_send_fact))throw error;
        }
        if(!['DISPATCH_INTENT','UNKNOWN'].includes(r.sd_send_fact))fail('CREATE_ALREADY_DISPATCHED');
        const stopped=r.sd_phase==='COLLECTION_STOPPED';
        const outcome=classifyCreateOutcome(result,verifyNotSent);
        const accepted=outcome.kind==='ACCEPTED',notSent=outcome.kind==='NOT_SENT',rejected=outcome.kind==='REJECTED';
        const state=accepted?'SUBMITTED':notSent?'QUEUED':rejected?'FAILED':'SUBMISSION_UNCERTAIN';
        const requestId=typeof result?.requestId==='string'&&ID.test(result.requestId)?result.requestId:null;
        // Keep exact structural parameter paths with the same request; never raw messages or URLs.
        const parameter=typeof result?.providerField==='string'&&/^content(?:\[(?:0|[1-9][0-9]?)\]|\.(?:0|[1-9][0-9]?))(?:\.(?:image|video|audio)_url(?:\.url)?)?$/.test(result.providerField)?result.providerField:null;
        change(r,{state,task_id:outcome.taskId,sd_phase:stopped&&!rejected?(notSent?'CANCELLED':'COLLECTION_STOPPED'):accepted?'GENERATING':notSent?'NEEDS_CONFIRMATION':state,
          sd_resume_phase:stopped?(accepted?'GENERATING':'SUBMISSION_UNCERTAIN'):r.sd_resume_phase,
          sd_send_fact:outcome.kind,sd_next_at:timestamp(),sd_remote_done:rejected?1:0,sd_request_id:requestId,...(notSent?{sd_deadline:null}:{}),
          sd_provider_outcome:rejected?'REJECTED':'UNKNOWN',
          sd_request_evidence:r.sd_request_evidence===null?null:JSON.stringify({...JSON.parse(r.sd_request_evidence),providerParameter:parameter,
            providerDiagnostic:retainedProviderDiagnostic(result?.providerDiagnostic)}),
          // Persist only the classifier's known rejection code and a fixed public parameter name.
          // Provider messages and values may contain private prompts, URLs or credentials.
          sd_error:rejected?safeError({code:result.providerCode,
            field:['model','content','resolution','ratio','duration','generate_audio','return_last_frame','watermark','output_format','omni_reference_task_type'].includes(result.providerField)?result.providerField:'submission',
            retryable:false}):r.sd_error,
          http_status:Number.isInteger(result?.httpStatus)?result.httpStatus:null,outcome_code:outcome.code,...releaseValues()});
        return view(row(scope,token.jobId));
      });
    },
    rejectQueuedInput(scope,token,error) {
      return scopedWrite(scope,()=>{
        const r=current(scope,token);
        if(r.sd_phase!=='SUBMITTING'||r.sd_send_fact!=='NOT_SENT'||r.task_id!==null)fail('DURABLE_STATE_CONFLICT');
        if(error?.code!=='API_PARAMETER_UNSUPPORTED'||error.field!=='reference.durationSeconds'||error.retryable!==false)fail('DURABLE_INPUT_INVALID');
        change(r,{state:'FAILED',sd_phase:'FAILED',sd_error:safeError({...error,code:'REFERENCE_DURATION_UNSUPPORTED'}),outcome_code:'LOCAL_INPUT_REJECTED',...releaseValues()});
        return view(row(scope,token.jobId));
      });
    },
    deferQueued(scope,jobId,error) {
      return scopedWrite(scope,()=>{
        const r=quarantineLegacy(scope,row(scope,jobId));
        if(legacyCreate(r)||r.sd_phase!=='QUEUED'||r.sd_send_fact!=='NOT_SENT')return;
        change(r,{sd_next_at:timestamp()+collectionDelay(r.sd_attempt),sd_attempt:r.sd_attempt+1,sd_error:safeError(error)});
      });
    },
    // Older callers can only resume a proven unsent job within its original limit.
    retryUnknown(scope, jobId, assertFreshAdmission) {
      return store.confirmUnsent(scope,jobId,assertFreshAdmission);
    },
    confirmUnsent(scope, jobId, assertFreshAdmission) {
      if(typeof assertFreshAdmission!=='function')fail('DURABLE_AUTHORITY_REQUIRED');
      store.get(scope,jobId); // Commit the scoped quarantine even when confirmation is refused.
      return scopedWrite(scope,()=>{
        const r=row(scope,jobId);synchronousCheck(assertFreshAdmission,view(r));
        if(legacyCreate(r)||r.sd_phase!=='NEEDS_CONFIRMATION'||r.sd_send_fact!=='NOT_SENT'||r.task_id!==null||r.sd_provider_outcome!=='UNKNOWN')fail('CREATE_ALREADY_DISPATCHED');
        if((r.sd_dispatches??0)>=dispatchRetry(r).max_paid_submissions)fail('CREATE_ALREADY_DISPATCHED');
        change(r,{state:'QUEUED',sd_phase:'QUEUED'});return view(row(scope,jobId));
      });
    },
    reconcile(scope, token, matches, verifyCorrelation, check = null) {
      return scopedWrite(scope,()=>{
        const r=current(scope,token);
        if(r.sd_phase!=='SUBMISSION_UNCERTAIN'||r.task_id!==null)fail('DURABLE_STATE_CONFLICT');
        let evidence=null;
        if(Array.isArray(matches)&&matches.length===1&&typeof verifyCorrelation==='function')evidence=synchronousValue(verifyCorrelation,matches[0],view(r));
        if(!evidence||evidence.approvalId!==r.approval_id||evidence.jobDigest!==r.job_digest||
          evidence.providerKey!==r.sd_provider||evidence.accountKey!==r.sd_account||!HEX.test(evidence.evidenceSha256??'')||!ID.test(evidence.taskId??'')) {
          change(r,{sd_next_at:timestamp()+60_000,outcome_code:'RECONCILIATION_UNKNOWN',...releaseValues()});return view(row(scope,token.jobId));
        }
        change(r,{state:'SUBMITTED',task_id:evidence.taskId,sd_send_fact:'ACCEPTED',sd_phase:'GENERATING',
          sd_correlation:evidence.evidenceSha256,sd_next_at:timestamp(),outcome_code:'TASK_ACCEPTED_RECOVERED',
          ...(check?{sd_original_check:originalCheckRecord(check,timestamp())}:{}),...releaseValues()});
        return view(row(scope,token.jobId));
      });
    },
    // Non-acceptance and every later attempt stay recorded; automatic POST retry remains off.
    provenNotAccepted(scope, token, result) {
      return scopedWrite(scope,()=>{
        const r=current(scope,token);
        if(r.sd_phase!=='SUBMISSION_UNCERTAIN'||r.task_id!==null||r.sd_request_intent===null||r.sd_legacy_source!==null
          ||!['UNKNOWN','DISPATCH_INTENT'].includes(r.sd_send_fact))fail('DURABLE_STATE_CONFLICT');
        const resubmits=r.sd_resubmits??0,evidence=result?.evidence;
        if(result?.verdict!=='NOT_ACCEPTED'||result.reason!=='EMPTY_WINDOW'||evidence?.attempt!==resubmits+1
          ||!Array.isArray(evidence.emptyReads)||evidence.emptyReads.length<2)fail('ORIGINAL_CHECK_UNPROVEN');
        const check=originalCheckRecord(result,timestamp());
        change(r,{state:'QUEUED',sd_phase:'NEEDS_CONFIRMATION',sd_send_fact:'NOT_SENT',sd_next_at:timestamp(),sd_deadline:null,http_status:null,
          sd_original_check:check,sd_error:safeError({code:'PAID_RESUBMIT_LIMIT',field:'submission',retryable:true}),
          outcome_code:'ORIGINAL_CHECKED_NOT_ACCEPTED',...releaseValues()});
        return view(row(scope,token.jobId));
      });
    },
    // R69 / UR-02: a PENDING or UNKNOWN verdict keeps the row uncertain (no resubmit, no adoption) and is read again on the
    // backoff; the verdict is kept for the next check of the same attempt (§5.3 rule 6 needs the earlier empty read).
    originalChecked(scope, token, result) {
      return scopedWrite(scope,()=>{
        const r=current(scope,token);
        if(r.sd_phase!=='SUBMISSION_UNCERTAIN'||r.task_id!==null)fail('DURABLE_STATE_CONFLICT');
        if(!['PENDING','UNKNOWN'].includes(result?.verdict))fail('DURABLE_INPUT_INVALID');
        change(r,{sd_original_check:originalCheckRecord(result,timestamp()),sd_next_at:timestamp()+(result.verdict==='PENDING'?30_000:60_000),
          outcome_code:result.verdict==='PENDING'?'ORIGINAL_CHECK_PENDING':'ORIGINAL_CHECK_UNKNOWN',...releaseValues()});
        return view(row(scope,token.jobId));
      });
    },
    /** R69 (C §4.2): what the status `cost` block needs beyond the status itself: the frozen job and the resubmits. */
    costFacts(scope, jobId) {
      if(!db.prepare('SELECT sd_id FROM ark_submissions WHERE sd_id=?').get(jobId))return null;
      const r=row(scope,jobId),binding=JSON.parse(r.sd_binding);
      return Object.freeze({jobPath:binding.jobPath,jobSha256:binding.jobSha256,resubmissions:r.sd_resubmits??0});
    },
    /** The row facts originalCheckInput reads (§5.3), and nothing else. */
    originalCheckRow(scope, jobId) {
      const r=row(scope,jobId);
      return Object.freeze({approval_id:r.approval_id,job_digest:r.job_digest,sd_provider:r.sd_provider,sd_account:r.sd_account,
        sd_journal:r.sd_journal,sd_resubmits:r.sd_resubmits??0,sd_request_evidence:r.sd_request_evidence,sd_request_intent:r.sd_request_intent});
    },
    /** Every task ID this credential's ledger holds, with its first send time: the bound set and the positive control (§5.3 rules 4–5). */
    accountTasks(scope) {
      authority(scope);
      return db.prepare('SELECT task_id,sd_first_intent,created_at FROM ark_submissions WHERE sd_owner=? AND sd_account=? AND task_id IS NOT NULL').all(scope.ownerKey,scope.accountKey)
        .map(r=>({taskId:r.task_id,sentAtMs:Number.isSafeInteger(r.sd_first_intent)?r.sd_first_intent:Date.parse(r.created_at)}));
    },
    /** Exact ID join for an explicit account read; no rows or state are changed. */
    accountTaskBindings(scope, taskIds) {
      authority(scope);
      if(!Array.isArray(taskIds)||taskIds.length>100||taskIds.some(id=>typeof id!=='string'||id.length>200))fail('ACCOUNT_QUERY_INVALID');
      const select=db.prepare('SELECT sd_id FROM ark_submissions WHERE sd_owner=? AND sd_provider=? AND sd_account=? AND task_id=?');
      return taskIds.map(taskId=>{
        const rows=select.all(scope.ownerKey,scope.providerKey,scope.accountKey,taskId);
        return {taskId,jobId:rows.length===1?rows[0].sd_id:null};
      });
    },
    /** The last original-check result of a row, as checkOriginalCreate's `previous`. */
    originalCheck(scope, jobId) {
      const r=row(scope,jobId);
      try{const value=r.sd_original_check===null?null:JSON.parse(r.sd_original_check);return value?.result??null;}catch{return null;}
    },
    checkpoint(scope, token, phase, delivery = null) {
      if(!['DOWNLOADING','QC','DELIVERY_PENDING'].includes(phase))fail('DURABLE_PHASE_INVALID');
      return scopedWrite(scope,()=>{
        const r=current(scope,token);
        if(!r.task_id||r.sd_send_fact!=='ACCEPTED')fail('TASK_NOT_POLLABLE');
        const rank={GENERATING:0,DOWNLOADING:1,QC:2,DELIVERY_PENDING:3};
        if(rank[r.sd_phase]===undefined||rank[phase]<rank[r.sd_phase]||rank[phase]>rank[r.sd_phase]+1)fail('DURABLE_PHASE_INVALID');
        let serialized=r.sd_delivery;
        if(phase==='DELIVERY_PENDING'){
          closed(delivery,['taskId','artifactSha256','receiptSha256','bytes','qcPassed','registrationKey']);
          if(delivery.taskId!==r.task_id||delivery.qcPassed!==true||delivery.registrationKey!==r.approval_id)fail('DELIVERY_EVIDENCE_INVALID');
          digest(delivery.artifactSha256,'artifactSha256');digest(delivery.receiptSha256,'receiptSha256');integer(delivery.bytes,'bytes',1);
          serialized=JSON.stringify(Object.fromEntries(['taskId','artifactSha256','receiptSha256','bytes','qcPassed','registrationKey'].map(k=>[k,delivery[k]])));
          if(r.sd_delivery!==null&&r.sd_delivery!==serialized)fail('DELIVERY_EVIDENCE_INVALID');
        }else if(delivery!==null)fail('DELIVERY_EVIDENCE_INVALID');
        change(r,{state:'POLLING',sd_phase:phase,sd_delivery:serialized,sd_provider_outcome:'SUCCEEDED'});
        return view(row(scope,token.jobId));
      });
    },
    saveDownloadProgress(scope,token,progress,verify) {
      return mediaWrite(scope,token,(r,media)=>{
        const next=mediaProgress(r,progress),old=media.resources[next.resourceId];
        const replaced=old&&JSON.stringify(old.identity)!==JSON.stringify(next.identity);
        if(old&&(next.retriesUsed<old.retriesUsed||next.backoffMs<old.backoffMs||old.refreshUsed&&!next.refreshUsed))fail('MEDIA_PROGRESS_INVALID');
        if(replaced){
          // A new empty owned part may replace an unknown old writer, never its bytes.
          if(old.committed||next.committed||next.complete||next.offset!==0||next.total!==null||next.validator!==null||
            next.sha256!=='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'||
            old.temp===next.temp||(old.partPath&&old.partPath===(next.partPath??next.temp)))fail('MEDIA_PROGRESS_INVALID');
          media.retainedParts??=[];
          media.retainedParts.push(old);
        }else if(old&&(next.temp!==old.temp&&!next.committed||next.retriesUsed<old.retriesUsed||next.backoffMs<old.backoffMs||
          old.refreshUsed&&!next.refreshUsed||old.committed&&!next.committed))fail('MEDIA_PROGRESS_INVALID');
        media.resources[next.resourceId]=next;
      },verify);
    },
    saveMediaArtifacts(scope,token,evidence,verify) {
      return mediaWrite(scope,token,(r,media)=>{
        closed(evidence,['kind','taskId','artifacts','qc']);
        if(r.sd_phase!=='QC'||!['MEDIA_QC_PASSED','MEDIA_COMMITTED'].includes(evidence.kind)||evidence.taskId!==r.task_id||
          !Array.isArray(evidence.artifacts)||evidence.artifacts.length<1||evidence.artifacts.length>2||
          evidence.qc?.passed!==true||evidence.qc.probe_passed!==true||evidence.qc.complete_decode_passed!==true||evidence.qc.errors?.length!==0)fail('MEDIA_PROGRESS_INVALID');
        const seen=new Set();
        for(const item of evidence.artifacts){
          if(Object.keys(item).some(k=>!['temp','destination','size','sha256','mime_type','response_mime_type','progress'].includes(k)))fail('MEDIA_PROGRESS_INVALID');
          const progress=mediaProgress(r,item.progress);
          if(seen.has(progress.resourceId)||!progress.complete||item.temp!==progress.temp||item.sha256!==progress.sha256||item.size!==progress.offset||
            progress.resourceId==='last_frame'&&evidence.qc.last_frame_decode_passed!==true)fail('MEDIA_PROGRESS_INVALID');
          seen.add(progress.resourceId);
          const old=media.resources[progress.resourceId];
          if(!old||old.sha256!==progress.sha256||old.offset!==progress.offset||JSON.stringify(old.identity)!==JSON.stringify(progress.identity)||old.committed&&!progress.committed)fail('MEDIA_PROGRESS_INVALID');
          media.resources[progress.resourceId]=progress;
        }
        if(media.artifacts&&JSON.stringify(media.artifacts.qc)!==JSON.stringify(evidence.qc))fail('MEDIA_PROGRESS_INVALID');
        if(media.artifacts?.kind!=='MEDIA_COMMITTED'||evidence.kind==='MEDIA_COMMITTED')media.artifacts=JSON.parse(JSON.stringify(evidence));
      },verify);
    },
    defer(scope, token, error = null, retryAfterMs = 0, random = Math.random) {
      return scopedWrite(scope,()=>{
        const r=current(scope,token),delay=collectionDelay(r.sd_attempt,retryAfterMs,random);
        if(!ACTIVE.includes(r.sd_phase))fail('DURABLE_PHASE_INVALID');
        const deadline=collectionDeadline(r),serialized=safeError(error), values={sd_next_at:deadline===null?timestamp()+delay:Math.min(timestamp()+delay,deadline),
          sd_attempt:r.sd_attempt+1,...(error?{sd_error:serialized}:{}),...releaseValues()};
        // Polling, queue position and lease revisions are not failed media operations.
        // Keep the history on the original durable row across workers and explicit recovery rounds.
        if(error) {
          const recovery=r.sd_recovery===null?{schemaVersion:1,round:1,roundStart:0,failures:[],reason:null}:JSON.parse(r.sd_recovery);
          const local=error.field==='collection'&&!/^QUERY_|^RECONCILIATION_/.test(error.code)&&error.code!=='COLLECTION_INTERRUPTED';
          if(local)recovery.failures.push({ordinal:recovery.failures.length+1,round:recovery.round,phase:r.sd_phase,
            code:error.code,field:error.field,at:new Date(timestamp()).toISOString(),revision:r.sd_revision,
            ...destinationDiagnostic(error)});
          const count=recovery.failures.slice(recovery.roundStart).filter(f=>f.phase===r.sd_phase).length;
          recovery.reason=count>=2?'TWO_FAILURES':error.code==='COLLECTION_INTERRUPTED'?'OUTCOME_UNKNOWN':
            error.retryable===false?'RECOVERY_PREREQUISITE_REQUIRED':null;
          values.sd_recovery=JSON.stringify(recovery);
          if(recovery.reason)Object.assign(values,{sd_phase:'COLLECTION_STOPPED',sd_resume_phase:r.sd_phase,
            sd_epoch:r.sd_epoch+1,sd_next_at:null,outcome_code:'LOCAL_COLLECTION_STOPPED'});
        }
        change(r,values);
        return view(row(scope,token.jobId));
      });
    },
    finish(scope, token, outcome, registration = null, verifyRegistration, providerFailure = null) {
      if(!['DELIVERED','QC_FAILED','FAILED','EXPIRED','CANCELLED'].includes(outcome))fail('DURABLE_PHASE_INVALID');
      return scopedWrite(scope,()=>{
        const r=current(scope,token);
        if(!r.task_id)fail('TASK_NOT_POLLABLE');
        if(outcome==='QC_FAILED'&&r.sd_phase!=='QC'||['FAILED','EXPIRED','CANCELLED'].includes(outcome)&&r.sd_phase!=='GENERATING')fail('DURABLE_PHASE_INVALID');
        if(outcome==='DELIVERED'){
          closed(registration,['registrationKey','receiptSha256']);
          const d=r.sd_delivery&&JSON.parse(r.sd_delivery);
          if(r.sd_phase!=='DELIVERY_PENDING'||!d||registration.registrationKey!==r.approval_id||registration.receiptSha256!==d.receiptSha256)fail('DELIVERY_EVIDENCE_INVALID');
          // A receipt-shaped object is not proof of work-service registration. The Host
          // verifies its existing controlled consumer and original artifact authority.
          if(synchronousValue(verifyRegistration,registration,view(r),scope)!==true)fail('DELIVERY_REGISTRATION_UNVERIFIED');
        }
        change(r,{state:outcome==='DELIVERED'?'SUCCEEDED':outcome,sd_phase:outcome==='EXPIRED'?'FAILED':outcome,
          sd_remote_done:1,sd_provider_outcome:['DELIVERED','QC_FAILED'].includes(outcome)?'SUCCEEDED':outcome,
          sd_error:providerFailure?safeError(providerFailure):null,outcome_code:outcome,...releaseValues()});
        return view(row(scope,token.jobId));
      });
    },
    originalLocator(scope,jobId) {
      authority(scope);id(jobId,'durableJobId');
      const enrolled=db.prepare('SELECT sd_id FROM ark_submissions WHERE sd_id=?').get(jobId);
      if(enrolled){const r=row(scope,jobId),binding=JSON.parse(r.sd_binding);return {workId:binding.workId,version:binding.version,durableJobId:jobId};}
      const r=db.prepare('SELECT preparation_id FROM ark_preparations WHERE durable_job_id=?').get(jobId);
      if(!r)fail('DURABLE_JOB_NOT_FOUND');
      const p=store.preparation(scope,r.preparation_id);
      return {workId:p.input.workId,version:p.input.snapshot.job_version,durableJobId:jobId};
    },
    cancel(scope, jobId, expectedRevision) {
      return scopedWrite(scope,()=>{
        if(expectedRevision!==undefined){integer(expectedRevision,'expectedRevision',1);if(store.status(scope,jobId).revision!==expectedRevision)fail('DURABLE_STATE_CONFLICT');}
        if(!db.prepare('SELECT sd_id FROM ark_submissions WHERE sd_id=?').get(jobId)){
          const existing=db.prepare('SELECT preparation_id FROM ark_preparations WHERE durable_job_id=?').get(jobId);
          if(!existing)fail('DURABLE_JOB_NOT_FOUND');
          const p=store.preparation(scope,existing.preparation_id);
          if(!['CANCELLED','REFERENCE_DURATION_REJECTED'].includes(p.input.step))db.prepare("UPDATE ark_preparations SET step='CANCELLED',revision=revision+1,updated_at=? WHERE preparation_id=?").run(timestamp(),existing.preparation_id);
          return store.preparationStatus(scope,existing.preparation_id);
        }
        const r=quarantineLegacy(scope,row(scope,jobId));
        if(legacyCreate(r))fail('DURABLE_WORKER_BUSY');
        if(['DELIVERED','FAILED','QC_FAILED','CANCELLED','COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED'].includes(r.sd_phase))return view(r);
        const notSent=r.sd_send_fact==='NOT_SENT';
        change(r,{state:notSent?'CANCELLED':r.state,sd_phase:notSent?'CANCELLED':'COLLECTION_STOPPED',
          sd_resume_phase:notSent?null:r.sd_phase,sd_epoch:r.sd_epoch+1,outcome_code:notSent?'CANCELLED_BEFORE_CREATE':'LOCAL_COLLECTION_STOPPED',...releaseValues()});
        return view(row(scope,jobId));
      });
    },
    resume(scope,jobId,expectedRevision) {
      integer(expectedRevision,'expectedRevision',1);
      return scopedWrite(scope,()=>{
        const r=row(scope,jobId);
        if(r.sd_revision!==expectedRevision)fail('DURABLE_STATE_CONFLICT');
        if(legacyHistory(r)&&(!Number.isSafeInteger(r.sd_deadline)||r.sd_deadline<=timestamp()))fail('COLLECTION_DEADLINE_REACHED');
        if(!['COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED'].includes(r.sd_phase)||r.sd_send_fact==='NOT_SENT')fail('TASK_NOT_POLLABLE');
        const phase=r.task_id===null?'SUBMISSION_UNCERTAIN':r.sd_resume_phase??(r.sd_delivery?'DELIVERY_PENDING':'GENERATING');
        if(!ACTIVE.includes(phase))fail('DURABLE_PHASE_INVALID');
        const recovery=r.sd_recovery===null?null:JSON.parse(r.sd_recovery);
        if(recovery){recovery.round++;recovery.roundStart=recovery.failures.length;recovery.reason=null;}
        change(r,{sd_phase:phase,sd_deadline:legacyHistory(r)?r.sd_deadline:null,sd_next_at:timestamp(),sd_epoch:r.sd_epoch+1,sd_error:legacyHistory(r)?r.sd_error:null,
          sd_recovery:recovery===null?null:JSON.stringify(recovery),outcome_code:'LOCAL_COLLECTION_RESUMED',...releaseValues()});
        return store.status(scope,jobId);
      });
    },
    suspend(scope, token) {
      return scopedWrite(scope,()=>{
        const r=current(scope,token);
        const sending=r.sd_phase==='SUBMITTING';
        change(r,{state:sending?(r.sd_send_fact==='NOT_SENT'?'QUEUED':'SUBMISSION_UNCERTAIN'):r.state,
          sd_phase:sending?(r.sd_send_fact==='NOT_SENT'?(r.sd_request_intent?'QUEUED':'NEEDS_CONFIRMATION'):'SUBMISSION_UNCERTAIN'):r.sd_phase,
          sd_send_fact:sending&&r.sd_send_fact!=='NOT_SENT'?'UNKNOWN':r.sd_send_fact,sd_epoch:r.sd_epoch+1,...releaseValues()});
      });
    },
    convertUnsent(scope,jobId,expectedRevision,input,verify) {
      input={retryPolicyUpgrade:false,...input};
      closed(input,['descriptorPath','descriptorSha256','preparationSha256','snapshot','hostBinding','binding','jobDigest','originalJobDigest','outputClaim','intent','retryPolicyUpgrade']);
      if(input.retryPolicyUpgrade!==undefined&&typeof input.retryPolicyUpgrade!=='boolean')fail('DURABLE_INPUT_INVALID');
      relative(input.descriptorPath,'descriptorPath');digest(input.descriptorSha256,'descriptorSha256');
      digest(input.preparationSha256,'preparationSha256');digest(input.jobDigest,'jobDigest');digest(input.originalJobDigest,'originalJobDigest');
      const snapshot=preparationSnapshot(input.snapshot),binding=bindings(input.binding),intent=requestIntent(input.intent);
      return scopedWrite(scope,()=>{
        const status=store.status(scope,jobId);if(status.revision!==expectedRevision)fail('DURABLE_STATE_CONFLICT');
        const prior=store.preparationSource(scope,{durableJobId:jobId}),p=prior?.input;
        const retryPolicyUpgrade=input.retryPolicyUpgrade===true;
        if(!p||p.snapshot.schema_version!==(retryPolicyUpgrade?'ark-preparation.v2':'ark-preparation.v1')||p.step==='CANCELLED'||input.snapshot.schema_version!=='ark-preparation.v2'||
          input.snapshot.job_id!==p.taskId||input.snapshot.job_version!==p.snapshot.job_version||input.snapshot.owner_id!==scope.ownerKey||
          input.snapshot.provider_sha256!==scope.providerKey)fail('PREPARATION_BINDING_DRIFT');
        if(retryPolicyUpgrade&&(p.step!=='PREPARED_OFFLINE'||preparationSnapshot({...p.snapshot,input_sha256:input.snapshot.input_sha256})!==snapshot))fail('PREPARATION_BINDING_DRIFT');
        const original=prior.hostBinding;
        if(!original||['workId','version','taskId','sessionId','reservationId','operationId'].some(k=>input.hostBinding[k]!==original[k]||input.binding[k]!==original[k]))fail('PREPARATION_BINDING_DRIFT');
        const enrolled=db.prepare('SELECT * FROM ark_submissions WHERE sd_id=?').get(jobId);
        if(enrolled){
          const r=row(scope,jobId);
          if(legacyCreate(r))fail('CREATE_ALREADY_DISPATCHED');
          if(r.job_digest!==input.originalJobDigest||r.task_id!==null||r.sd_send_fact!=='NOT_SENT'||!retryPolicyUpgrade&&r.sd_request_intent!==null||
            !['QUEUED','NEEDS_CONFIRMATION'].includes(r.sd_phase)||r.poll_lease_token!==null)fail('CREATE_ALREADY_DISPATCHED');
          if(retryPolicyUpgrade){
            let journal;try{journal=JSON.parse(r.sd_journal??'[]');}catch{fail('CREATE_ALREADY_DISPATCHED');}
            if(r.sd_dispatches!==0||r.sd_first_intent!==null||r.sd_dispatch_token!==null||r.sd_legacy_source!==null||
              !Array.isArray(journal)||journal.some(e=>e?.code==='CREATE_DISPATCH_INTENT'))fail('CREATE_ALREADY_DISPATCHED');
            if(r.sd_request_intent===null||requestIntent(JSON.parse(r.sd_request_intent))!==intent)fail('PREPARATION_BINDING_DRIFT');
          }
        }else if(db.prepare('SELECT 1 FROM ark_submissions WHERE job_id=?').get(p.taskId))fail('CREATE_ALREADY_DISPATCHED');
        synchronousCheck(verify,prior,enrolled?view(enrolled):null);
        const history={preparation:prior,jobDigest:input.originalJobDigest,approvalId:enrolled?.approval_id??input.outputClaim?.approval_id??null,claim:input.outputClaim??null,retryPolicyUpgrade,
          binding:enrolled?.sd_binding?JSON.parse(enrolled.sd_binding):null};
        if(enrolled)change(enrolled,{job_digest:input.jobDigest,sd_binding:binding,sd_request_intent:retryPolicyUpgrade?enrolled.sd_request_intent:intent,sd_legacy_source:JSON.stringify(history),
          sd_phase:'QUEUED',state:'QUEUED',sd_next_at:timestamp(),sd_error:null,outcome_code:'ORIGINAL_UNSENT_REQUEST_CONVERTED'});
        db.prepare("UPDATE ark_preparations SET descriptor_path=?,descriptor_sha256=?,input_sha256=?,roles_sha256=?,policy_sha256='',catalog_sha256='',rights_sha256=NULL,step='PREPARED_OFFLINE',snapshot=?,snapshot_sha256=?,host_binding=?,legacy_source=?,revision=revision+1,updated_at=? WHERE preparation_id=?")
          .run(input.descriptorPath,input.descriptorSha256,input.snapshot.input_sha256,input.snapshot.characters_sha256,snapshot,input.preparationSha256,
            JSON.stringify(input.hostBinding),JSON.stringify(history),timestamp(),p.preparationId);
        return {preparation:store.preparationSource(scope,{durableJobId:jobId}),submission:enrolled?view(row(scope,jobId)):null};
      });
    },
    savePreparation(scope, input, verifySnapshot, hostBinding = null) {
      const ordinary=input.snapshot?.schema_version==='ark-preparation.v2';
      if(ordinary)input={policySha256:null,catalogSha256:null,rightsSha256:null,...input};
      closed(input,['preparationId','sessionId','taskId','version','descriptorPath','descriptorSha256','inputSha256','policySha256','catalogSha256','rolesSha256','rightsSha256','step','durableJobId','workId','snapshot','preparationSha256']);
      for(const k of ['preparationId','sessionId','taskId'])id(input[k],k);
      integer(input.version,'version',1,9999);relative(input.descriptorPath,'descriptorPath');
      for(const k of ['descriptorSha256','inputSha256','rolesSha256'])digest(input[k],k);
      if(!ordinary)for(const k of ['policySha256','catalogSha256'])digest(input[k],k);
      if(input.rightsSha256!==null)digest(input.rightsSha256,'rightsSha256');
      for(const k of ['durableJobId','workId'])id(input[k],k);
      digest(input.preparationSha256,'preparationSha256');const snapshot=preparationSnapshot(input.snapshot);
      if(input.snapshot.job_version!=='V'+input.version||input.snapshot.input_sha256!==input.inputSha256||
        !ordinary&&(input.snapshot.policy_sha256!==input.policySha256||input.snapshot.catalog_sha256!==input.catalogSha256))fail('PREPARATION_BINDING_DRIFT');
      if(!['DRAFT_COMPILED','WAITING_FOR_RIGHTS','PREPARED_OFFLINE'].includes(input.step))fail('DURABLE_PHASE_INVALID');
      if(input.step==='PREPARED_OFFLINE'&&input.snapshot.schema_version!=='ark-preparation.v2'&&input.rightsSha256===null)fail('PREPARATION_BINDING_DRIFT');
      return scopedWrite(scope,()=>{
        const old=db.prepare('SELECT * FROM ark_preparations WHERE preparation_id=?').get(input.preparationId);
        if(old){const expected=store.preparation(scope,input.preparationId);if(Object.keys(input).some(k=>k==='snapshot'?preparationSnapshot(expected.input.snapshot)!==snapshot:expected.input[k]!==input[k]))fail('PREPARATION_BINDING_DRIFT');return expected;}
        synchronousCheck(verifySnapshot,input.snapshot,input.preparationSha256,scope);
        db.prepare('INSERT INTO ark_preparations (preparation_id,owner_key,provider_key,recovery_scope,account_key,session_id,task_id,version,descriptor_path,descriptor_sha256,input_sha256,policy_sha256,catalog_sha256,roles_sha256,rights_sha256,step,revision,updated_at,durable_job_id,work_id,snapshot,snapshot_sha256,host_binding) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
          input.preparationId,...scopeArgs(scope),scope.accountKey,input.sessionId,input.taskId,input.version,input.descriptorPath,input.descriptorSha256,
          input.inputSha256,input.policySha256??'',input.catalogSha256??'',input.rolesSha256,input.rightsSha256,input.step,1,timestamp(),input.durableJobId,input.workId,snapshot,input.preparationSha256,
          hostBinding===null?null:JSON.stringify(hostBinding));
        return store.preparation(scope,input.preparationId);
      });
    },
    preparation(scope, preparationId) {
      authority(scope);id(preparationId,'preparationId');
      const r=db.prepare('SELECT * FROM ark_preparations WHERE preparation_id=? AND owner_key=? AND provider_key=? AND recovery_scope=? AND account_key=?').get(preparationId,...scopeArgs(scope),scope.accountKey);
      if(!r)fail('PREPARATION_NOT_FOUND');
      return {durableJobId:r.durable_job_id,revision:r.revision,requiresRevalidation:true,paidAdmission:false,input:{
        preparationId:r.preparation_id,sessionId:r.session_id,taskId:r.task_id,version:r.version,
        descriptorPath:r.descriptor_path,descriptorSha256:r.descriptor_sha256,inputSha256:r.input_sha256,
        policySha256:r.policy_sha256||null,catalogSha256:r.catalog_sha256||null,rolesSha256:r.roles_sha256,rightsSha256:r.rights_sha256,step:r.step,
        durableJobId:r.durable_job_id,workId:r.work_id,snapshot:JSON.parse(r.snapshot),preparationSha256:r.snapshot_sha256}};
    },
    preparationSource(scope, {descriptorPath, durableJobId}) {
      authority(scope);
      if(descriptorPath!==undefined)relative(descriptorPath,'descriptorPath');
      else id(durableJobId,'durableJobId');
      const selector=descriptorPath!==undefined?'(descriptor_path=? OR json_extract(legacy_source,\'$.preparation.input.descriptorPath\')=?)':'durable_job_id=?';
      const r=db.prepare('SELECT preparation_id,host_binding,legacy_source FROM ark_preparations WHERE '+selector+' AND owner_key=? AND provider_key=? AND recovery_scope=? AND account_key=?')
        .get(...(descriptorPath!==undefined?[descriptorPath,descriptorPath]:[durableJobId]),...scopeArgs(scope),scope.accountKey);
      if(!r)return null;
      return {...store.preparation(scope,r.preparation_id),hostBinding:r.host_binding===null?null:JSON.parse(r.host_binding),legacySource:r.legacy_source===null?null:JSON.parse(r.legacy_source)};
    },
    rejectPreparationInput(scope,preparationId,revision,assertCurrent) {
      return scopedWrite(scope,()=>{
        const p=store.preparation(scope,preparationId);synchronousCheck(assertCurrent);
        if(p.revision!==revision||p.input.step!=='PREPARED_OFFLINE'||db.prepare('SELECT sd_id FROM ark_submissions WHERE sd_id=?').get(p.input.durableJobId))fail('DURABLE_STATE_CONFLICT');
        db.prepare("UPDATE ark_preparations SET step='REFERENCE_DURATION_REJECTED',revision=revision+1,updated_at=? WHERE preparation_id=?").run(timestamp(),preparationId);
        return store.preparationStatus(scope,preparationId);
      });
    },
    preparationStatus(scope, preparationId) {
      const p=store.preparation(scope,preparationId),jobId=p.input.durableJobId;
      if(db.prepare('SELECT sd_id FROM ark_submissions WHERE sd_id=?').get(jobId))return store.status(scope,jobId);
      const r=db.prepare('SELECT updated_at FROM ark_preparations WHERE preparation_id=?').get(preparationId);
      // R69 (UR-16; C §4.2): a historical preparation that waited for rights is shown as CANCELLED / LEGACY_JOB_NOT_SENT.
      const step=p.input.step==='WAITING_FOR_RIGHTS'?'CANCELLED':p.input.step;
      const phases={DRAFT_COMPILED:'PREPARING',PREPARED_OFFLINE:'READY',CANCELLED:'CANCELLED',REFERENCE_DURATION_REJECTED:'FAILED'};
      return Object.freeze({schemaVersion:1,durableJobId:jobId,revision:p.revision,phase:phases[step],code:p.input.step==='WAITING_FOR_RIGHTS'?'LEGACY_JOB_NOT_SENT':step==='REFERENCE_DURATION_REJECTED'?'REFERENCE_DURATION_UNSUPPORTED':null,
        updatedAt:new Date(r.updated_at).toISOString(),elapsedMs:Math.max(0,timestamp()-Date.parse(p.input.snapshot.created_at)),
        queuePosition:null,taskIdKnown:false,canCancel:!['CANCELLED','REFERENCE_DURATION_REJECTED'].includes(step),providerOutcome:'UNKNOWN',usage:null,usageCost:null,providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
        lifecycle:{schemaVersion:1,state:preparationState(step),terminal:['CANCELLED','REFERENCE_DURATION_REJECTED'].includes(step),occupiesCapacity:false,queue:null,providerTaskId:null,deadlineAt:null}});
    },
    advancePreparation(scope, preparationId, revision, {step,rightsSha256}, assertRevalidated, hostBinding) {
      if(typeof assertRevalidated!=='function')fail('DURABLE_AUTHORITY_REQUIRED');
      return scopedWrite(scope,()=>{
        const value=store.preparation(scope,preparationId);integer(revision,'revision',1);
        if(db.prepare('SELECT sd_id FROM ark_submissions WHERE sd_preparation_id=?').get(preparationId))fail('PREPARATION_ALREADY_ENROLLED');
        if(value.revision!==revision)fail('DURABLE_STATE_CONFLICT');
        synchronousCheck(assertRevalidated,value);
        if(!(['DRAFT_COMPILED','WAITING_FOR_RIGHTS'].includes(value.input.step)&&step==='PREPARED_OFFLINE'||value.input.step==='DRAFT_COMPILED'&&step==='WAITING_FOR_RIGHTS'))fail('DURABLE_PHASE_INVALID');
        if(step==='PREPARED_OFFLINE'&&value.input.snapshot.schema_version!=='ark-preparation.v2')digest(rightsSha256,'rightsSha256');else if(rightsSha256!==null&&value.input.snapshot.schema_version!=='ark-preparation.v2')fail('DURABLE_INPUT_INVALID','rightsSha256');
        const result=db.prepare('UPDATE ark_preparations SET step=?,rights_sha256=?,revision=revision+1,updated_at=? WHERE preparation_id=? AND revision=?').run(step,rightsSha256,timestamp(),preparationId,revision);
        if(result.changes!==1)fail('DURABLE_STATE_CONFLICT');
        if(hostBinding!==undefined)db.prepare('UPDATE ark_preparations SET host_binding=? WHERE preparation_id=?').run(JSON.stringify(hostBinding),preparationId);
        return store.preparation(scope,preparationId);
      });
    }
  };
  return Object.freeze(store);
}

/**
 * Host-lifecycle collection only. No Create callback, credential cache or session
 * retention. Call start/stop from the existing Host mount, not session jobs.stop.
 * Each collector awaits check() before/after every external operation, including
 * download/QC/registration; this outer runner also fences its whole callback.
 */
export function createDurableCollector({ store, captureScope, captureOwnerScope, collect, reconcile, verifyRegistration, notify = () => {}, beforeDrain, captureQueuePolicy,
  configured = 2, verifiedLimit = null, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const serviceId=randomUUID(),active=new Map(),sentRevision=new Map(),continuations=new Map(),readers=new Set();
  let started=false,closed=false,timer=null,draining=null,stopping=null;
  async function publish(scope,jobId,signal){
    if(closed)return;
    authority(scope);const event=store.status(scope,jobId);
    for(const reader of [...readers])if(reader.jobId===jobId)reader.wake();
    if((sentRevision.get(jobId)??0)>=event.revision)return;
    const check=()=>{if(closed)fail('DURABLE_SERVICE_CLOSED');signal?.throwIfAborted();authority(scope);};
    check();await notify(event,{...scope,signal,assertCurrent:check});if(closed)return;
    check();
    authority(scope);sentRevision.set(jobId,Math.max(sentRevision.get(jobId)??0,event.revision));
  }
  async function run(scope,job,token,abort){
    const check=()=>{if(closed)fail('DURABLE_SERVICE_CLOSED');abort.signal.throwIfAborted();authority(scope);return store.assertCurrent(scope,token);};
    try{
      check();store.renew(scope,token);await publish(scope,job.durableJobId,abort.signal);check();
      const control=Object.freeze({signal:abort.signal,assertCurrent:check,
        checkpoint:async(phase,delivery)=>{check();const result=store.checkpoint(scope,token,phase,delivery);await publish(scope,job.durableJobId,abort.signal);check();return result;},
        saveDownloadProgress:(progress,verify)=>{check();return store.saveDownloadProgress(scope,token,progress,verify);},
        saveMediaArtifacts:(evidence,verify)=>{check();return store.saveMediaArtifacts(scope,token,evidence,verify);},
        saveUsage:(usage,cost)=>{check();return store.saveUsage(scope,token,usage,cost);},
        heartbeat:()=>{check();return store.renew(scope,token);}});
      if(job.taskId===null){
        if(!reconcile){store.defer(scope,token,{code:'RECONCILIATION_UNAVAILABLE',field:'submission',retryable:false});await publish(scope,job.durableJobId,abort.signal);return;}
        const result=await reconcile(job,control);check();
        if(result?.limitation)store.defer(scope,token,result.limitation,60_000);
        // Preserve the original-check verdict; proven absence remains terminal and never requeues a paid Create.
        else if(result?.verdict==='NOT_ACCEPTED')store.provenNotAccepted(scope,token,result);
        else if(result?.verdict==='PENDING'||result?.verdict==='UNKNOWN')store.originalChecked(scope,token,result);
        else store.reconcile(scope,token,result?.matches,result?.verifyCorrelation,result?.verdict?result:null);
      }else{
        const result=await collect(job,control);check();
        if(result?.outcome)store.finish(scope,token,result.outcome,result.registration??null,verifyRegistration,result.providerFailure);
        else store.defer(scope,token,result?.error??null,result?.retryAfterMs??0);
      }
      await publish(scope,job.durableJobId,abort.signal);
    }catch(error){
      try{
        // A revoked owner/service cannot write. Preserve its facts for later legal recovery.
        authority(scope);
        if(closed||abort.signal.aborted)store.suspend(scope,token);
        else if(error?.code==='DURABLE_WORKER_STALE'||error?.code==='DURABLE_WORKER_STOPPED')return;
        else {store.defer(scope,token,collectionError(error));await publish(scope,job.durableJobId,abort.signal);}
      }catch{ /* Lease expires; never overwrite a successor or convert uncertainty to failure. */ }
    }
  }
  async function drain(){
    if(closed)return;
    try{
      const owner=captureOwnerScope?.(),selected=owner?null:captureScope();
      if(owner)ownerAuthority(owner);else authority(selected);
      await beforeDrain?.();if(closed)return;
      for(const job of owner?store.listOriginal(owner):store.list(selected)){
        const scope=owner?store.originalScope(owner,{durableJobId:job.durableJobId}):selected;
        const running=active.get(job.durableJobId);
        if(running){
          // The existing Host tick renews long postprocessing; it must not
          // launch a second completion notification while the first awaits it.
          if(ACTIVE.includes(job.phase))running.heartbeat();
          continue;
        }
        // Replay the durable revision after restart or a failed notification; consumers deduplicate it.
        try{await publish(scope,job.durableJobId);}catch(error){if(closed)throw error;authority(scope);}
        if(closed)return;
        if(active.has(job.durableJobId)||!ACTIVE.includes(job.phase)&&job.phase!=='SUBMITTING')continue;
        const policy=captureQueuePolicy?await captureQueuePolicy(scope):{configured,verifiedLimit};
        if(closed)return;
        authority(scope);
        if(policy.check)synchronousCheck(policy.check);
        const capacity=effectiveConcurrency(policy.configured,policy.verifiedLimit);
        // C-9: a job already sent holds its slot; lowering the concurrency never pauses or kills its collection.
        if(job.phase==='SUBMITTING'&&[...active.values()].filter(task=>task.accountKey===scope.accountKey&&task.ownerKey===scope.ownerKey).length>=capacity)continue;
        const token=store.claim(scope,job.durableJobId,serviceId);if(!token)continue;
        continuations.set(job.durableJobId,scope);
        const current=store.get(scope,job.durableJobId),abort=new AbortController();
        const promise=Promise.resolve().then(()=>run(scope,current,token,abort)).finally(()=>active.delete(job.durableJobId));
        active.set(job.durableJobId,{promise,abort,accountKey:scope.accountKey,ownerKey:scope.ownerKey,
          heartbeat(){abort.signal.throwIfAborted();authority(scope);store.renew(scope,token);}});
      }
    }catch(error){
      // Only our own retired service scope is expected during stop. Other
      // account, notification and queue errors must reach the awaiting closer.
      if(!closed||error?.code!=='DURABLE_SERVICE_CLOSED')throw error;
    }
  }
  async function tick(){
    if(closed)return;
    if(!draining)draining=drain().finally(()=>{draining=null;});
    await draining;
  }
  function schedule(){
    if(closed||!started)return;
    timer=setTimer(()=>{timer=null;void tick().catch(()=>{}).finally(schedule);},1000);
    timer?.unref?.();
  }
  return Object.freeze({
    // Reuse collector transitions, with one bounded reread if notification is lost.
    // No collection, submit, resume or cancellation is initiated by a status wait.
    waitForRevision(scope,jobId,afterRevision,{signal,assertCurrent,previousObservation}={}) {
      id(jobId,'jobId');integer(afterRevision,'afterRevision',1);
      // The only comparison this wait may make beyond the revision is the one immutable previous
      // observation the verified status tool already returned for this same person, member and job at
      // exactly this afterRevision. Nothing is kept here between calls and nothing is re-recorded while
      // awaiting; without it the existing bounded contract applies unchanged. With it, a wait cycle is
      // not a fact: the same 15s clock only re-reads, and only a real change or a terminal state releases.
      const previous=typeof previousObservation==='string'&&previousObservation?previousObservation:null;
      return new Promise((resolve,reject)=>{
        let settled=false,timeout=null;
        const reader={jobId,wake:force=>{
          if(settled)return;
          try{
            if(closed)fail('DURABLE_SERVICE_CLOSED');
            signal?.throwIfAborted();authority(scope);synchronousCheck(assertCurrent);
            const value=store.status(scope,jobId);
            if(value.revision<afterRevision)fail('GENERATION_STATUS_REVISION_REGRESSED');
            const active=['QUEUED','SUBMITTING','GENERATING','DOWNLOADING','QC','DELIVERY_PENDING'].includes(value.phase);
            // A cold open, an account switch, another job, another person or a misaligned revision has no
            // authenticated previous observation and keeps the existing bounded contract.
            const changed=previous===null?value.revision!==afterRevision:stableObservation(value)!==previous;
            if(force||changed||!active)finish(null,value);
          }catch(error){finish(error);}
        }};
        const finish=(error,value)=>{if(settled)return;settled=true;readers.delete(reader);
          if(timeout!==null)clearTimer(timeout);timeout=null;signal?.removeEventListener('abort',abort);
          error?reject(error):resolve(value);};
        const abort=()=>reader.wake();
        // One clock, two contracts. A miss keeps the existing bounded release. A trusted baseline only
        // re-reads on that clock, so a pure wait cycle never hands an unchanged status to the next model step.
        const arm=()=>{timeout=setTimer(()=>{timeout=null;if(settled)return;
          if(previous===null){reader.wake(true);return;}
          reader.wake();if(!settled)arm();},15000);};
        reader.wake();if(settled)return;
        readers.add(reader);signal?.addEventListener('abort',abort,{once:true});
        arm();
        // Recheck after subscribing so a transition between the first read and subscription is not lost.
        reader.wake();
      });
    },
    tick,
    hasActiveWork(){
      // Keep retiring callbacks counted until their actual promise closes, even
      // after owner changes or stop aborts them. Persisted rows alone are idle.
      if(active.size>0||draining!==null)return true;
      if(closed||!started)return false;
      for(const [jobId,scope] of continuations){
        try{const job=store.get(scope,jobId);if(ACTIVE.includes(job.phase))return true;}
        catch{ /* A revoked scope cannot launch another callback. */ }
      }
      return false;
    },
    start(){if(closed)fail('DURABLE_SERVICE_CLOSED');if(!started){started=true;void tick().catch(()=>{});schedule();}},
    async idle(){if(stopping)return stopping;try{await draining;}finally{await Promise.allSettled([...active.values()].map(x=>x.promise));}},
    stop(){
      if(stopping)return stopping;
      closed=true;if(timer!==null)clearTimer(timer);
      for(const reader of [...readers])reader.wake();
      const pending=draining,tasks=[...active.values()];
      stopping=Promise.resolve().then(async()=>{
        for(const task of tasks)task.abort.abort();
        try{await pending;}finally{await Promise.allSettled(tasks.map(x=>x.promise));}
      });
      return stopping;
    },
    async cancelAndWait(scope,jobId,expectedRevision){
      authority(scope);
      const task=active.get(jobId);
      const result=store.cancel(scope,jobId,expectedRevision);
      task?.abort.abort();
      for(const reader of [...readers])if(reader.jobId===jobId)reader.wake();
      if(task)await task.promise;
      authority(scope);
      if(active.has(jobId))fail('DURABLE_WORKER_BUSY');
      return result;
    },
    cancel(scope,jobId,expectedRevision){const result=store.cancel(scope,jobId,expectedRevision);active.get(jobId)?.abort.abort();
      for(const reader of [...readers])if(reader.jobId===jobId)reader.wake();return result;}
  });
}

