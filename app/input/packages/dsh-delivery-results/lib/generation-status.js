import {fail,object,HASH} from './work-store.js';
import {COST_JOB_KEYS,costJobFacts} from './cost-job.js';
const fields=['schemaVersion','durableJobId','revision','phase','code','updatedAt','elapsedMs','queuePosition','taskIdKnown','canCancel','providerOutcome','providerBill','memberCharge'];
const costFields=['schema_version','catalog_revision','catalog_sha256','model','resolution','input_video_ms','completion_tokens','rate_micro_cny_per_million','currency','amount_scale','amount_units','rounding','basis','scope','provider_bill'];
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const decimal=v=>typeof v==='string'&&v.length<=128&&/^(0|[1-9][0-9]*)$/.test(v);
const exact=(v,keys)=>object(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
/** Shared current-status boundary for work UI, background progress, and the Host-only status tool. */
export function validateGenerationStatus(status,durableJobId) {
 const keys=[...fields,...(['usage','usageCost','providerError','recovery','lifecycle','submission','cost'].filter(k=>Object.hasOwn(status??{},k)))];
 if(!exact(status,keys)||status.schemaVersion!==1||status.durableJobId!==durableJobId||(!integer(status.revision)||status.revision<1)||!integer(status.elapsedMs)||
  // R69 (UR-12, UR-16; C §4.2): no phase waits for a payment confirmation or for rights. A legacy row is projected as
  // CANCELLED / LEGACY_JOB_NOT_SENT (never sent, nothing charged), so these names never reach the card.
  !['PREPARING','READY','QUEUED','SUBMITTING','GENERATING','DOWNLOADING','QC','DELIVERY_PENDING','DELIVERED','SUBMISSION_UNCERTAIN','COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED','QC_FAILED','FAILED','CANCELLED'].includes(status.phase)||
  !(status.code===null||typeof status.code==='string'&&/^[A-Z][A-Z0-9_]{0,99}$/.test(status.code))||
  typeof status.updatedAt!=='string'||!Number.isFinite(Date.parse(status.updatedAt))||
  !(status.queuePosition===null||integer(status.queuePosition)&&status.queuePosition>0)||
  typeof status.taskIdKnown!=='boolean'||typeof status.canCancel!=='boolean'||
  !['UNKNOWN','REJECTED','SUCCEEDED','FAILED','EXPIRED','CANCELLED'].includes(status.providerOutcome)||
  status.providerBill!=='UNKNOWN'||status.memberCharge!=='UNKNOWN')fail('GENERATION_STATUS_INVALID');
 const recovery=status.recovery;
 if(recovery!==undefined){
  const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(v);
  if(!exact(recovery,['schemaVersion','round','roundStart','failures','reason','providerTaskId','localTaskId','workId','version','sendFact'])||
   recovery.schemaVersion!==1||!integer(recovery.round)||recovery.round<1||!integer(recovery.roundStart)||!Array.isArray(recovery.failures)||
   recovery.roundStart>recovery.failures.length||![null,'TWO_FAILURES','RECOVERY_PREREQUISITE_REQUIRED','OUTCOME_UNKNOWN'].includes(recovery.reason)||
   !(recovery.providerTaskId===null||id(recovery.providerTaskId))||!id(recovery.localTaskId)||!id(recovery.workId)||
   !/^V[1-9][0-9]{0,3}$/.test(recovery.version)||!['NOT_SENT','UNKNOWN','ACCEPTED','REJECTED'].includes(recovery.sendFact))fail('GENERATION_STATUS_INVALID');
  recovery.failures.forEach((f,i)=>{
   const diagnosticKeys=['reason','resourceId'].filter(k=>Object.hasOwn(f??{},k));
   if(!exact(f,['ordinal','round','phase','code','field','at','revision',...diagnosticKeys])||f.ordinal!==i+1||!integer(f.round)||f.round<1||f.round>recovery.round||
    !['GENERATING','DOWNLOADING','QC','DELIVERY_PENDING','SUBMISSION_UNCERTAIN'].includes(f.phase)||!id(f.code)||f.field!=='collection'||
    typeof f.at!=='string'||!Number.isFinite(Date.parse(f.at))||!integer(f.revision)||f.revision<1)fail('GENERATION_STATUS_INVALID');
   if(diagnosticKeys.length&&(f.code!=='UNTRUSTED_MEDIA_DESTINATION'||
     Object.hasOwn(f,'reason')&&!['LITERAL_NON_PUBLIC','DNS_EMPTY','DNS_NON_PUBLIC','DNS_FAMILY_MISMATCH','UNKNOWN'].includes(f.reason)||
     Object.hasOwn(f,'resourceId')&&!['video','last_frame','UNKNOWN'].includes(f.resourceId)))fail('GENERATION_STATUS_INVALID');
  });
 }
 // C-9 (chat C): the Seedance state machine's public view. Optional; closed shape; never a fee or a promise.
 const life=status.lifecycle;
 if(life!==undefined){
  const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(v);
  const states=['PREPARED','CONFIRMED','QUEUED','SUBMITTING','SUBMITTED','POLLING','COLLECTING','DOWNLOADED','DELIVERED','CANCELLED','FAILED_NOT_SENT','FAILED','UNKNOWN_AFTER_SEND','STOPPED','COLLECTION_DEADLINE_REACHED'];
  const reasons=[null,'CAPACITY_FULL','FIFO_AHEAD','RETRY_BACKOFF','NOT_DISPATCHABLE_NO_REQUEST','DISPATCH_PENDING','QUEUE_POLICY_UNAVAILABLE'];
  const q=life?.queue;
  if(!exact(life,['schemaVersion','state','terminal','occupiesCapacity','queue','providerTaskId','deadlineAt'])||life.schemaVersion!==1||!states.includes(life.state)||
   typeof life.terminal!=='boolean'||typeof life.occupiesCapacity!=='boolean'||!(life.providerTaskId===null||id(life.providerTaskId))||
   !(life.deadlineAt===null||typeof life.deadlineAt==='string'&&Number.isFinite(Date.parse(life.deadlineAt)))||
   (q!==null&&(!exact(q,['position','queuedMs','reason','blocked','active','capacity','checkedAt'])||status.phase!=='QUEUED'||
    !(q.position===null||integer(q.position)&&q.position>0)||!(q.queuedMs===null||integer(q.queuedMs))||!reasons.includes(q.reason)||
    !(q.blocked===null||typeof q.blocked==='string'&&/^QUEUE_BLOCKED:[A-Z][A-Z0-9_:]{1,160}$/.test(q.blocked))||
    !(q.active===null||integer(q.active))||!(q.capacity===null||integer(q.capacity)&&q.capacity>0)||
    !(q.checkedAt===null||typeof q.checkedAt==='string'&&Number.isFinite(Date.parse(q.checkedAt))))))fail('GENERATION_STATUS_INVALID');
 }
 const rejected=status.providerError;
 if(rejected!==undefined&&rejected!==null&&(!exact(rejected,['code','field','retryable','httpStatus'])
   ||status.providerOutcome!=='REJECTED'||status.taskIdKnown!==false
   ||!['InvalidParameter','InvalidRequest','AuthenticationError','PermissionDenied','InvalidApiKey'].includes(rejected.code)
   ||!['submission','model','content','resolution','ratio','duration','generate_audio','return_last_frame','watermark','output_format','omni_reference_task_type'].includes(rejected.field)
   ||rejected.retryable!==false||![400,401,403,422].includes(rejected.httpStatus)))fail('GENERATION_STATUS_INVALID');
 const usage=status.usage;
 if(usage!==undefined&&usage!==null&&(!exact(usage,['completionTokens','totalTokens'])||!integer(usage.completionTokens)||
  !(usage.totalTokens===null||integer(usage.totalTokens)&&usage.totalTokens>=usage.completionTokens)))fail('GENERATION_STATUS_INVALID');
 const cost=status.usageCost;
 if(cost!==undefined&&cost!==null) {
  if(!exact(cost,costFields)||cost.schema_version!=='ark-usage-cost.v1'||!integer(cost.catalog_revision)||cost.catalog_revision<1||
   !HASH.test(cost.catalog_sha256??'')||typeof cost.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(cost.model)||
   !['480p','720p','1080p','4k'].includes(cost.resolution)||(!Number.isFinite(cost.input_video_ms)||cost.input_video_ms<0)||!decimal(cost.completion_tokens)||
   !decimal(cost.rate_micro_cny_per_million)||!decimal(cost.amount_units)||cost.currency!=='CNY'||cost.amount_scale!==1000000||
   cost.rounding!=='CEILING_MICRO_CNY'||cost.basis!=='USAGE_AT_FROZEN_RATE'||cost.scope!=='VIDEO_TOKENS_ONLY'||cost.provider_bill!=='UNKNOWN'||
   !usage||cost.completion_tokens!==String(usage.completionTokens))fail('GENERATION_STATUS_INVALID');
  if(cost.amount_units!==((BigInt(cost.completion_tokens)*BigInt(cost.rate_micro_cny_per_million)+999999n)/1000000n).toString())
   fail('GENERATION_STATUS_INVALID');
 }
 // R69 / UR-02 (C §4.2): one closed `submission` block per paid request. The attempts are the last ≤ 10, numbered up to the
 // exact attemptCount; tasksCreated is 1 once a task is held, 0 only when every attempt is proven not accepted or rejected,
 // and null otherwise (never a zero for an unknown).
 const sub=status.submission;
 if(sub!==undefined){
  const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
  if(!exact(sub,['schemaVersion','requestId','attemptCount','attempts','originalCheck','tasksCreated'])||sub.schemaVersion!==1
   ||sub.requestId!=='request-'+durableJobId||!integer(sub.attemptCount)||sub.attemptCount<1
   ||!Array.isArray(sub.attempts)||sub.attempts.length<1||sub.attempts.length>10||sub.attempts.length>sub.attemptCount
   ||!sub.attempts.every((a,i)=>exact(a,['n','at','outcome','httpStatus','providerCode'])&&a.n===sub.attemptCount-sub.attempts.length+i+1&&date(a.at)
     &&SUBMISSION_OUTCOMES.includes(a.outcome)&&(a.httpStatus===null||integer(a.httpStatus)&&a.httpStatus>=100&&a.httpStatus<=599)
     &&(a.providerCode===null||typeof a.providerCode==='string'&&/^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(a.providerCode)))
   ||!(sub.originalCheck===null||exact(sub.originalCheck,['verdict','checkedAt','reads','reason'])&&ORIGINAL_VERDICTS.includes(sub.originalCheck.verdict)
     &&date(sub.originalCheck.checkedAt)&&integer(sub.originalCheck.reads)&&ORIGINAL_REASONS.includes(sub.originalCheck.reason))
   ||![0,1,null].includes(sub.tasksCreated)
   ||sub.tasksCreated===0&&(sub.attempts.length!==sub.attemptCount||!sub.attempts.every(a=>['NOT_ACCEPTED_PROVEN','REJECTED'].includes(a.outcome)))
   ||sub.tasksCreated===1&&!sub.attempts.some(a=>a.outcome==='ACCEPTED')&&sub.originalCheck?.verdict!=='ACCEPTED')fail('GENERATION_STATUS_INVALID');
 }
 // R69 (C §4.2 v1.2, D §2): chat D's CostJob, derived by projectCostJob from this same status; no amount, currency or
 // estimate (owner O12-A). It must agree with `submission`, `lifecycle` and `usage`.
 const job=status.cost;
 if(job!==undefined){
  const derived=costJobFacts(status);
  if(!exact(job,COST_JOB_KEYS)||job.jobId!==durableJobId||job.provider!=='volcengine-ark'
   ||typeof job.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(job.model)||typeof job.spec!=='string'||!job.spec||job.spec.length>200
   ||job.requestRef!==derived.requestRef||job.status!==derived.status||job.providerTaskId!==derived.providerTaskId
   ||JSON.stringify(job.usage)!==JSON.stringify(derived.usage)||job.originalChecked!==derived.originalChecked
   ||!integer(job.resubmissions)||job.resubmissions>2)fail('GENERATION_STATUS_INVALID');
 }
 return status;
}
const SUBMISSION_OUTCOMES=['ACCEPTED','NOT_ACCEPTED_PROVEN','RATE_LIMITED','REJECTED','UNKNOWN'];
const ORIGINAL_VERDICTS=['PENDING','ACCEPTED','NOT_ACCEPTED','UNKNOWN'];
const ORIGINAL_REASONS=['SETTLING','EMPTY_WINDOW','SEED_MATCH','CANDIDATES_PRESENT','AMBIGUOUS_CANDIDATES','LIST_INCOMPLETE','LIST_UNTRUSTED','NO_POSITIVE_CONTROL','RETENTION_EXCEEDED'];
export { projectCostJob } from './cost-job.js';

