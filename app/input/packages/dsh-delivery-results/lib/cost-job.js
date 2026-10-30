// R69 (C §4.2 v1.2, D §2): chat D's CostJob, derived from a generation status alone. No imports, so the paid path
// (executor.js) can project it without loading the work store. Never an amount, currency or estimate (owner O12-A).
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
export const COST_JOB_KEYS=['jobId','provider','model','spec','requestRef','providerTaskId','usage','status','originalChecked','resubmissions'];
const PROVIDER_FINAL=['SUCCEEDED','FAILED','EXPIRED','CANCELLED'];
const IN_FLIGHT=['SUBMITTING','GENERATING','DOWNLOADING','QC'];
/** The no-double-charge facts of one paid job, from the status alone (C §4.2): never an amount. */
export function costJobFacts(status){
 const sub=status?.submission??null,taskId=typeof status?.lifecycle?.providerTaskId==='string'?status.lifecycle.providerTaskId:null;
 let state;
 if(sub?.tasksCreated===0)state='NOT_CHARGED';
 else if(taskId)state=PROVIDER_FINAL.includes(status.providerOutcome)&&!IN_FLIGHT.includes(status.phase)?'COMPLETED':'SUBMITTED';
 else if(status?.phase==='SUBMISSION_UNCERTAIN'||sub&&sub.tasksCreated===null&&sub.attempts.some(a=>a.outcome==='UNKNOWN'))state='UNKNOWN';
 else state='QUEUED';
 return {requestRef:sub?.requestId??'request-'+status?.durableJobId,status:state,providerTaskId:['SUBMITTED','COMPLETED'].includes(state)?taskId:null,
  usage:state==='COMPLETED'&&object(status.usage)?{completionTokens:status.usage.completionTokens,totalTokens:status.usage.totalTokens}:null,
  originalChecked:sub?.originalCheck!=null};
}
const specText=spec=>!object(spec)?'未知规格':[spec.resolution??'未知清晰度',spec.ratio==='adaptive'?'自适应画幅':spec.ratio??'未知画幅',
 spec.durationSeconds===-1?'自适应时长':Number.isSafeInteger(spec.durationSeconds)?spec.durationSeconds+' 秒':'未知时长'].join(' · ');
/**
 * Chat D's CostJob for one paid job (R69-REPORT-CONTRACT.md §2 v1.1, without stepId, which the run report adds):
 * { jobId, provider, model, spec, requestRef, providerTaskId, usage, status, originalChecked, resubmissions }.
 * Only quote.model and quote.spec are read; a legacy usageCost on the row is never copied (owner O12-A).
 */
export function projectCostJob({status,quote,resubmissions=0}){
 const facts=costJobFacts(status);
 return {jobId:status.durableJobId,provider:'volcengine-ark',model:typeof quote?.model==='string'?quote.model:'未知模型',spec:specText(quote?.spec),
  requestRef:facts.requestRef,providerTaskId:facts.providerTaskId,usage:facts.usage,status:facts.status,originalChecked:facts.originalChecked,
  resubmissions:Number.isSafeInteger(resubmissions)&&resubmissions>=0&&resubmissions<=2?resubmissions:0};
}
