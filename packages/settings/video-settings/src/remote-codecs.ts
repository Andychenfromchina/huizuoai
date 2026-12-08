/**
 * Member-scoped video wire validation. These constraints retain the reviewed
 * legacy request and result contracts; TypeScript types alone do not express
 * their cross-field and format invariants.
 */
import { z, type ZodType } from 'zod'
import type { JsonValue, VideoWorksRequest, VideoWorksResponse } from './types.ts'

const originalText=z.string().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/).refine(v=>v.trim().length>0)

const originalTask=z.strictObject({ sessionId:originalText,taskId:originalText })

const originalHash=z.string().regex(/^[a-f0-9]{64}$/)

const originalVersion=z.number().int().min(1).max(9999)

const originalSource=z.strictObject({ status:z.enum(['available','archived','missing','unknown','forbidden','unbound']),reason:z.string().nullable() })

const originalRequest=z.union([
  z.strictObject({ action:z.literal('listOriginalRecovery'),ownerEpoch:originalText,sessionId:originalText }),
  z.strictObject({ action:z.literal('inspectOriginalRecovery'),ownerEpoch:originalText,sessionId:originalText,taskId:originalText,operationId:originalText }),
  z.strictObject({ action:z.literal('recoverOriginalRecovery'),ownerEpoch:originalText,sessionId:originalText,taskId:originalText,operationId:originalText,expectedObservation:originalHash }),
  z.strictObject({ action:z.literal('retryPostprocess'),ownerEpoch:originalText,sessionId:originalText,taskId:originalText,operationId:originalText,expectedObservation:originalHash,workId:originalText,version:originalVersion,durableJobId:originalText }),
])

const originalList=z.strictObject({
  ok:z.literal(true),ownerKey:originalHash,ownerEpoch:originalText,action:z.literal('listOriginalRecovery'),sessionId:originalText,source:originalSource,
  items:z.array(
    z.strictObject({
      task: originalTask, operationId: originalText, sourceSha256: originalHash.nullable(), status: originalText,
      attemptId: originalText, workId: originalText.nullable(), canRecover: z.literal(false),
    }),
  ),
  works:z.array(
    z.strictObject({
      workId: originalText, displayId: originalText, task: originalTask,
      versions: z.array(z.strictObject({ version: originalVersion, status: originalText, operationId: originalText })),
    }),
  ),reason:z.string().nullable(),
}).refine(v=>v.items.every(i=>i.task.sessionId===v.sessionId)&&v.works.every(w=>w.task.sessionId===v.sessionId))

const originalInspection=z.strictObject({
  ok:z.literal(true),ownerKey:originalHash,ownerEpoch:originalText,action:z.enum(['inspectOriginalRecovery','recoverOriginalRecovery','retryPostprocess']),source:originalSource,
  recovery:z.strictObject({
    postprocess:z.strictObject({ workId:originalText,version:originalVersion,durableJobId:originalText }).nullable(),
    task:originalTask,operationId:originalText,sourceSha256:originalHash.nullable(),attemptId:originalText,
    canRecover: z.boolean(), reason: z.string().nullable(), state: originalText, delivered: z.boolean(),
    workId: originalText.nullable(), resultVersion: originalVersion.nullable(), observation: originalHash,
    history:z.array(z.strictObject({ attemptId:originalText,status:originalText,code:z.string().nullable() })),
    previousRecovery:z.strictObject({ revision:z.literal('original-card-r65'),observation:originalHash,attemptId:originalText,state:z.enum(['STARTED','UNKNOWN','COMPLETED','PREPARED']),startedAt:z.string().refine(v=>Number.isFinite(Date.parse(v))),resultVersion:originalVersion.nullable(),code:z.string().nullable().optional() }).nullable(),
  }).refine(v=>!v.delivered||v.state==='COMPLETED'&&!v.canRecover&&v.workId!==null&&v.resultVersion!==null),
})

const generationHash = z.string().regex(/^[a-f0-9]{64}$/)
const generationUnits = z.string().regex(/^(0|[1-9][0-9]{0,29})$/)
const generationVersion = z.string().regex(/^V[1-9][0-9]{0,3}$/)

const generationText=(max:number=128)=>z.string().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]+$/)
const coverTitleText = z.string().refine(s => !!s.trim() && Array.from(s).length <= 4096
  && !/[\u0000-\u0009\u000b-\u001f\u007f\ud800-\udfff]/u.test(s))

const generationInteger=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

const generationTime=z.string().refine(v=>Number.isFinite(Date.parse(v)))

const generationRecovery=z.strictObject({
  schemaVersion:z.literal(1),round:generationInteger.min(1),roundStart:generationInteger,
  failures:z.array(z.strictObject({
    ordinal:generationInteger.min(1),round:generationInteger.min(1),
    phase:z.enum(['GENERATING','DOWNLOADING','QC','DELIVERY_PENDING','SUBMISSION_UNCERTAIN']),
    code:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),field:z.literal('collection'),at:generationTime,revision:generationInteger.min(1),
    reason:z.enum(['LITERAL_NON_PUBLIC','DNS_EMPTY','DNS_NON_PUBLIC','DNS_FAMILY_MISMATCH','UNKNOWN']).optional(),
    resourceId:z.enum(['video','last_frame','UNKNOWN']).optional(),
  }).refine(f=>(f.reason===undefined&&f.resourceId===undefined)||f.code==='UNTRUSTED_MEDIA_DESTINATION')),
  reason:z.enum(['TWO_FAILURES','RECOVERY_PREREQUISITE_REQUIRED','OUTCOME_UNKNOWN']).nullable(),
  providerTaskId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/).nullable(),
  localTaskId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),
  workId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),version:generationVersion,
  sendFact:z.enum(['NOT_SENT','UNKNOWN','ACCEPTED','REJECTED']),
}).refine(r=>r.roundStart<=r.failures.length&&r.failures.every((f,i)=>f.ordinal===i+1&&f.round<=r.round))

const generationId=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/)

const generationLifecycle=z.strictObject({ schemaVersion:z.literal(1),
  state:z.enum(['PREPARED','CONFIRMED','QUEUED','SUBMITTING','SUBMITTED','POLLING','COLLECTING','DOWNLOADED','DELIVERED','CANCELLED','FAILED_NOT_SENT','FAILED','UNKNOWN_AFTER_SEND','STOPPED','COLLECTION_DEADLINE_REACHED']),
  terminal:z.boolean(),occupiesCapacity:z.boolean(),
  queue:z.union([z.strictObject({ position:z.union([generationInteger.min(1),z.null()]),queuedMs:z.union([generationInteger,z.null()]),
    reason:z.union([z.enum(['CAPACITY_FULL','FIFO_AHEAD','RETRY_BACKOFF','NOT_DISPATCHABLE_NO_REQUEST','DISPATCH_PENDING','QUEUE_POLICY_UNAVAILABLE']),z.null()]),
    blocked:z.union([z.string().regex(/^QUEUE_BLOCKED:[A-Z][A-Z0-9_:]{1,160}$/),z.null()]),active:z.union([generationInteger,z.null()]),
    capacity:z.union([generationInteger.min(1),z.null()]),checkedAt:z.union([generationTime,z.null()]) }),z.null()]),
  providerTaskId:z.union([generationId,z.null()]),deadlineAt:z.union([generationTime,z.null()]) })

const generationSubmission=z.strictObject({ schemaVersion:z.literal(1),requestId:z.string(),attemptCount:generationInteger.min(1),
  attempts:z.array(z.strictObject({ n:generationInteger.min(1),at:generationTime,outcome:z.enum(['ACCEPTED','NOT_ACCEPTED_PROVEN','RATE_LIMITED','REJECTED','UNKNOWN']),
    httpStatus:z.union([generationInteger.min(100).max(599),z.null()]),providerCode:z.union(
      [z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{0,79}$/),z.null()],
    ) })).min(1).max(10),
  originalCheck:z.union([z.strictObject({ verdict:z.enum(['PENDING','ACCEPTED','NOT_ACCEPTED','UNKNOWN']),checkedAt:generationTime,reads:generationInteger,
    reason:z.enum(['SETTLING','EMPTY_WINDOW','SEED_MATCH','CANDIDATES_PRESENT','AMBIGUOUS_CANDIDATES','LIST_INCOMPLETE','LIST_UNTRUSTED','NO_POSITIVE_CONTROL','RETENTION_EXCEEDED']) }),z.null()]),
  tasksCreated:z.union([z.literal(0),z.literal(1),z.null()]),
}).refine(s=>s.attempts.length<=s.attemptCount&&s.attempts.every((a,i)=>a.n===s.attemptCount-s.attempts.length+i+1)
 &&(s.tasksCreated!==0||s.attempts.length===s.attemptCount&&s.attempts.every(a=>a.outcome==='NOT_ACCEPTED_PROVEN'||a.outcome==='REJECTED'))
 &&(s.tasksCreated!==1||s.attempts.some(a=>a.outcome==='ACCEPTED')||s.originalCheck?.verdict==='ACCEPTED'))

const generationCostJob=z.strictObject({ jobId:generationId,provider:z.literal('volcengine-ark'),model:generationId,spec:z.string().min(1).max(200),
  requestRef:z.string(),providerTaskId:z.union([generationId,z.null()]),
  usage:z.union([z.strictObject({ completionTokens:generationInteger,totalTokens:z.union([generationInteger,z.null()]) }),z.null()]),
  status:z.enum(['QUEUED','SUBMITTED','COMPLETED','NOT_CHARGED','UNKNOWN']),originalChecked:z.boolean(),resubmissions:generationInteger.max(2) })

const GenerationStatusBaseWire=z.strictObject({ schemaVersion:z.literal(1),durableJobId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),revision:generationInteger.min(1),phase:z.enum(['PREPARING','READY','QUEUED','SUBMITTING','GENERATING','DOWNLOADING','QC','DELIVERY_PENDING','DELIVERED','SUBMISSION_UNCERTAIN','COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED','QC_FAILED','FAILED','CANCELLED']),code:z.union([z.string().regex(/^[A-Z][A-Z0-9_]{0,99}$/),z.null()]),updatedAt:generationTime,elapsedMs:generationInteger,queuePosition:z.union([generationInteger.min(1),z.null()]),taskIdKnown:z.boolean(),canCancel:z.boolean(),providerOutcome:z.enum(['UNKNOWN','REJECTED','SUCCEEDED','FAILED','EXPIRED','CANCELLED']),providerError:z.union([z.strictObject({ code:z.enum(['InvalidParameter', 'InvalidRequest', 'AuthenticationError', 'PermissionDenied', 'InvalidApiKey']),field:z.enum(['submission', 'model', 'content', 'resolution', 'ratio', 'duration', 'generate_audio', 'return_last_frame', 'watermark', 'output_format', 'omni_reference_task_type']),retryable:z.literal(false),httpStatus:z.union([z.literal(400),z.literal(401),z.literal(403),z.literal(422)]) }),z.null()]).optional(),usage:z.union([z.strictObject({ completionTokens:generationInteger,totalTokens:z.union([generationInteger,z.null()]) }).refine(v=>v.totalTokens===null||v.totalTokens>=v.completionTokens),z.null()]).optional(),usageCost:z.union([z.strictObject({ schema_version:z.literal('ark-usage-cost.v1'),catalog_revision:generationInteger.min(1),catalog_sha256:generationHash,model:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),resolution:z.enum(['480p','720p','1080p','4k']),input_video_ms:z.number().min(0),completion_tokens:z.string().max(128).regex(/^(0|[1-9][0-9]*)$/),rate_micro_cny_per_million:z.string().max(128).regex(/^(0|[1-9][0-9]*)$/),currency:z.literal('CNY'),amount_scale:z.literal(1000000),amount_units:z.string().max(128).regex(/^(0|[1-9][0-9]*)$/),rounding:z.literal('CEILING_MICRO_CNY'),basis:z.literal('USAGE_AT_FROZEN_RATE'),scope:z.literal('VIDEO_TOKENS_ONLY'),provider_bill:z.literal('UNKNOWN') }),z.null()]).optional(),recovery:generationRecovery.optional(),lifecycle:generationLifecycle.optional(),submission:generationSubmission.optional(),cost:generationCostJob.optional(),providerBill:z.literal('UNKNOWN'),memberCharge:z.literal('UNKNOWN') }).refine(v=>v.providerError==null||v.providerOutcome==='REJECTED'&&!v.taskIdKnown).refine(v=>v.usageCost==null||v.usage!=null&&v.usageCost.completion_tokens===String(v.usage.completionTokens)&&/^(0|[1-9][0-9]*)$/.test(v.usageCost.completion_tokens)&&/^(0|[1-9][0-9]*)$/.test(v.usageCost.rate_micro_cny_per_million)&&v.usageCost.amount_units===((BigInt(v.usageCost.completion_tokens)*BigInt(v.usageCost.rate_micro_cny_per_million)+999999n)/1000000n).toString()).refine(v=>v.lifecycle?.queue==null||v.phase==='QUEUED').refine(v=>v.submission===undefined||v.submission.requestId==='request-'+v.durableJobId)

const generationCostFacts=(v: z.infer<typeof GenerationStatusBaseWire>): {
  requestRef: string
  status: 'QUEUED' | 'SUBMITTED' | 'COMPLETED' | 'NOT_CHARGED' | 'UNKNOWN'
  providerTaskId: string | null
  usage: { completionTokens: number; totalTokens: number | null } | null
  originalChecked: boolean
}=>{
  const s=v.submission??null,t=typeof v.lifecycle?.providerTaskId==='string'?v.lifecycle.providerTaskId:null
  const state=s?.tasksCreated===0?'NOT_CHARGED':t?(['SUCCEEDED','FAILED','EXPIRED','CANCELLED'].includes(v.providerOutcome)&&!['SUBMITTING','GENERATING','DOWNLOADING','QC'].includes(v.phase)?'COMPLETED':'SUBMITTED')
    :v.phase==='SUBMISSION_UNCERTAIN'||s&&s.tasksCreated===null&&s.attempts.some(a=>a.outcome==='UNKNOWN')?'UNKNOWN':'QUEUED'
  return { requestRef:s?.requestId??'request-'+v.durableJobId,status:state,providerTaskId:state==='SUBMITTED'||state==='COMPLETED'?t:null,
    usage:state==='COMPLETED'&&v.usage!=null?{ completionTokens:v.usage.completionTokens,totalTokens:v.usage.totalTokens }:null,originalChecked:s?.originalCheck!=null }
}

const GenerationStatusWire=GenerationStatusBaseWire.refine(
  (v) => {
    if (v.cost === undefined) return true
    const facts = generationCostFacts(v), cost = v.cost
    return cost.jobId === v.durableJobId && cost.requestRef === facts.requestRef && cost.status === facts.status
      && cost.providerTaskId === facts.providerTaskId && JSON.stringify(cost.usage) === JSON.stringify(facts.usage)
      && cost.originalChecked === facts.originalChecked
  },
)

const WorkGenerationViewWire=z.strictObject({
  status:GenerationStatusWire,
  quoteCard:z.strictObject({ schemaVersion:z.literal(1),kind:z.literal('seedance_quote'),jobId:generationText(),jobVersion:generationVersion,model:generationText(),provider:z.strictObject({ displayName:generationText(64) }),spec:z.strictObject({ resolution:generationText(),ratio:generationText(),durationSeconds:z.union([generationInteger.min(1),z.literal(-1)]),generateAudio:z.boolean() }),characters:z.array(z.strictObject({ name:generationText(64),usesVoice:z.boolean() })),estimate:z.strictObject({ currency:z.literal('CNY'),scale:z.literal(1000000),minUnits:generationUnits.nullable(),maxUnits:generationUnits.nullable(),basis:z.enum(['ESTIMATE_ONLY','UNKNOWN']) }).refine(v=>v.basis==='UNKNOWN'?v.minUnits===null&&v.maxUnits===null:v.minUnits!==null&&v.maxUnits!==null&&BigInt(v.minUnits)<=BigInt(v.maxUnits)),expiresAt:generationTime.nullable(),requiresNativePaidConfirmation:z.literal(false),providerBill:z.literal('UNKNOWN'),memberCharge:z.literal('UNKNOWN') }).optional(),
})

const TaskReportBaseWire=z.strictObject({
  schema:z.literal('huizuo-task-report.v1'),task:originalTask,stopBinding:generationHash.nullable(),
  status:z.enum(['RUNNING','COMPLETED','PARTIAL','STOPPED','FAILED']),defaultsRevision:generationText(512).nullable(),
  items:z.array(z.strictObject({ id:generationText(512),kind:z.enum(['edit','generate','publish']),dependsOn:z.array(generationText(512)),
    state:z.enum(['PENDING','RUNNING','SUCCEEDED','FAILED','SKIPPED','UNKNOWN','STOPPED']),reasonCode:generationText(512).nullable(),
    workId: generationText(512).nullable(), version: originalVersion.nullable(),
    sourceRef: generationText(4096).nullable(), originalRequestId: generationText(512).nullable(),
    platform:generationText(64).nullable(),url:generationText(4096).nullable(),
    cost:z.strictObject({ amountUnits:z.string().regex(/^(0|[1-9][0-9]{0,38})$/).nullable(),currency:z.literal('CNY'),amountScale:z.literal(1000000),
      evidence:z.enum(['UNKNOWN','LOCAL_LEDGER','PROVIDER']) }),adaptations:z.array(generationText(4096)) })),
  stop:z.strictObject({ requestedAt:generationTime,localBarrierAt:generationTime.nullable(),remoteAccepted:z.boolean() }).nullable(),
})

const TaskRunWire=z.strictObject({
  schema:z.literal('huizuo-task-run.v1'),id:generationHash,
  sentence:z.strictObject({ text:z.string().min(1),humanMessageId:originalText,contentSha256:generationHash,capturedAt:generationTime }),
  plan:z.strictObject({ source:z.literal('HOST_PIPELINES'),items:z.array(z.strictObject({
    id:originalText,kind:z.enum(['produce','seedance','publish']),settingsSha256:generationHash,
    dependsOn:z.array(originalText),title:z.string().nullable(),roles:z.array(generationText(128)),
    generation:z.strictObject({ duration:z.number().nonnegative().nullable(),ratio:generationText(128).nullable() }).nullable(),
    publication:z.strictObject({ platforms:z.array(generationText(64)),unsupported:z.array(generationText(64)) }).nullable(),
  })) }),
  steps:z.array(z.strictObject({ pipelineId:originalText,callId:originalText,operationId:originalText.nullable(),
    stage: originalText, tool: originalText, state: originalText, startedAt: generationTime.nullable(),
    endedAt: generationTime.nullable(), reasonCode: originalText.nullable() })),
  result:TaskReportBaseWire.pick({ status:true,items:true,stop:true }),
  time:z.strictObject(
    {
      startedAt: generationTime, updatedAt: generationTime, finishedAt: generationTime.nullable(),
      elapsedMs: z.number().nonnegative().nullable(),
    },
  ),
  cost:TaskReportBaseWire.shape.items.element.shape.cost,
  failureReasons:z.array(
    z.strictObject({
      pipelineId: originalText, callId: originalText.nullable(), code: originalText,
      message: z.string().nullable(), at: generationTime.nullable(),
    }),
  ),
})

const TaskReportWire=TaskReportBaseWire.extend({ run:TaskRunWire.nullable().optional() })

const StopTaskRequestWire=z.strictObject({ action:z.literal('stopTask'),ownerEpoch:originalText,workId:originalText,version:originalVersion,task:originalTask,stopBinding:generationHash })

const StopTaskResultWire=z.strictObject({ ok:z.literal(true),ownerKey:generationHash,ownerEpoch:originalText,action:z.literal('stopTask'),
  result:z.strictObject({ workId:originalText,version:originalVersion,stopBinding:generationHash,taskReport:TaskReportWire }),
}).refine((v)=>{
  const r=v.result,report=r.taskReport,stop=report.stop
  return report.status==='STOPPED'&&report.stopBinding===null&&stop!==null&&stop.localBarrierAt!==null
  &&Date.parse(stop.localBarrierAt)>=Date.parse(stop.requestedAt)&&report.items.some(i=>i.workId===r.workId&&i.version===r.version)
})

const currentPostprocess=z.strictObject({ workId:originalText,sourceVersion:originalVersion,operationId:originalText,durableJobId:originalText.nullable(),state:z.enum(['FAILED','WAITING_SELECTION','RUNNING','UNKNOWN','COMPLETED']),code:z.string().regex(/^[A-Z][A-Z0-9_:-]{0,99}$/).nullable(),resultVersion:originalVersion.nullable(),retryAvailable:z.boolean(),coverFrame:z.strictObject({ sha256:originalHash,seconds:z.number().nonnegative() }).optional() }).refine(v=>(v.state==='COMPLETED')===(v.resultVersion!==null)&&(v.resultVersion===null||v.resultVersion>v.sourceVersion)&&(!v.retryAvailable||v.state==='FAILED'))

let JsonValueRemoteCodec$schema$value: ZodType<JsonValue> | undefined

const JsonValueRemoteCodec$schema = (): ZodType<JsonValue> => (JsonValueRemoteCodec$schema$value ??= z.union(
  [
    z.literal(null), z.string(), z.number(), z.literal(false), z.literal(true),
    z.array(z.lazy(() => JsonValueRemoteCodec$schema())), z.record(z.string(), z.lazy(() => JsonValueRemoteCodec$schema())),
  ],
))

const VideoErrorDetailsWire=z.strictObject({
  requiredBytes:generationInteger.optional(),availableBytes:generationInteger.optional(),
  stage: z.enum([
    'selection', 'asr', 'probe', 'editing', 'ingest.initial', 'ingest.memo', 'ingest.input-pins', 'ingest.worker',
    'ingest.response', 'ingest.media-pins', 'ingest.identity-before', 'ingest.inspect-original', 'ingest.inspect-working',
    'ingest.compare-media', 'ingest.final-pins', 'ingest.identity-after',
  ]).optional(),
  conflictWordIndex: generationInteger.max(19999).optional(),
  wordStart: z.number().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  wordEnd: z.number().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  frameRate:z.string().regex(/^[1-9][0-9]{0,9}(?:\/[1-9][0-9]{0,9})?$/).optional(),speed:z.number().min(.25).max(4).optional(),
  coordinateSystem:z.literal('SOURCE_WAV_ABSOLUTE_SECONDS').optional(),sourceSha256:generationHash.optional(),wavSha256:generationHash.optional(),
  requestedRanges:z.array(
    z.strictObject({
      startSeconds: z.number().min(0).max(Number.MAX_SAFE_INTEGER),
      endSeconds: z.number().min(0).max(Number.MAX_SAFE_INTEGER),
    }).refine(r => r.endSeconds > r.startSeconds),
  ).max(4).optional(),
  alignedRanges:z.array(
    z.tuple([z.number().min(0).max(Number.MAX_SAFE_INTEGER),z.number().min(0).max(Number.MAX_SAFE_INTEGER)]).refine(r=>r[1]>r[0]),
  ).max(4).optional(),
  rangesTruncated:z.boolean().optional(),automaticSnap:z.literal('NOT_APPLIED').optional(),
})

const workTargetWire = z.union([z.object({
  'kind': z.literal('subtitle'),
  'ratio': z.union([z.literal('21:9'), z.literal('16:9'), z.literal('4:3'), z.literal('1:1'), z.literal('3:4'), z.literal('9:16')]).optional(),
}), z.object({
  'kind': z.literal('cover'),
  'platform': z.string(),
  'orientation': z.union([z.literal('vertical'), z.literal('horizontal')]),
}), z.object({
  'kind': z.literal('editing'),
}), z.object({
  'kind': z.literal('generation'),
})])

const workArtifactWire = z.object({
  'relativePath': z.string(),
  'kind': z.string(),
  'sha256': z.string(),
  'bytes': z.union([z.literal(null), z.number()]),
  'role': z.union([z.literal('subtitle'), z.literal('cover'), z.literal('audio'), z.literal('video'), z.literal('master'), z.literal('transcript'), z.literal('receipt'), z.literal('other')]),
})

const nullablePublishingFileWire = z.union([z.literal(null), z.object({
  'relativePath': z.string(),
  'kind': z.string(),
  'sha256': z.string(),
  'bytes': z.number(),
  'downloadUrl': z.union([z.literal(null), z.string()]),
})])

const workSummaryFields = {
  'workId': z.string(),
  'displayId': z.string(),
  'title': z.string(),
  'createdAt': z.string(),
  'updatedAt': z.union([z.literal(null), z.string()]),
  'localDate': z.union([z.literal(null), z.string()]),
  'timezoneOffsetMinutes': z.union([z.literal(null), z.number()]),
  'sourceSessionId': z.string(),
  'sourceSessionAvailable': z.boolean(),
  'thumbnail':z.strictObject({ state:z.enum(['recorded','none','unavailable']),version:z.number().int().positive().nullable(),sha256:generationHash.optional(),downloadUrl:z.string().regex(/^\/api\/baishang\/delivery-results\/download\/[A-Za-z0-9_-]{32,128}$/).optional() }).optional(),
  'currentVersion': z.union([z.literal(null), z.number()]),
  'availableVersion': z.union([z.literal(null), z.number()]),
  'status': z.string(),
  'versions': z.array(z.object({
    'version': z.union([z.literal(null), z.number()]),
    'status': z.string(),
    'startedAt': z.string(),
    'completedAt': z.union([z.literal(null), z.string()]),
  })),
}

const originalR71WorksRequest = () => z.union([originalRequest,z.strictObject({ action:z.literal('readPlan'),ownerEpoch:z.string(),workId:generationText(512) }),z.strictObject({ action:z.literal('savePlan'),ownerEpoch:z.string(),workId:generationText(512),expectedRevision:generationInteger,plan:z.lazy(()=>JsonValueRemoteCodec$schema()) }),z.strictObject({ action:z.literal('readGeneration'),ownerEpoch:z.string(),workId:z.string().min(1).max(512),version:z.number().int().min(1).max(9999),durableJobId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/) }),z.strictObject({ action:z.literal('cancelGeneration'),ownerEpoch:z.string(),workId:z.string().min(1).max(512),version:z.number().int().min(1).max(9999),durableJobId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),expectedRevision:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }),z.object({
  'action': z.literal('resumeGeneration'),
  'coverFrame': z.strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/u), seconds: z.number().nonnegative() }).optional(),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'version': z.number(),
}), z.object({
  'action': z.literal('readPublication'),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'version': z.number(),
  'platform': z.string(),
  'account': z.string(),
}), z.strictObject({
  'action': z.literal('reviseSubtitle'),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'version': z.number(),
  'operationId': z.string(),
  'recoveryOnly': z.literal(true).optional(),
  'outputDirectory': z.string().optional(),
  'coverTitles': z.strictObject({ title:coverTitleText.optional(),subtitle:coverTitleText.optional() }).refine(v=>v.title!==undefined||v.subtitle!==undefined).optional(),
  'draftRefs': z.array(z.strictObject({ draftId:generationText(256),version:z.number().int().positive() })).length(1).optional(),
  'replacements': z.union([
    z.array(z.strictObject({ wordIndex:z.number(),text:z.string() })),
    z.array(z.strictObject({ wordIndex:z.number().int().nonnegative(),endWordIndex:z.number().int().nonnegative(),
      text:z.string().refine(s=>Array.from(s).length<=12 && (s==='' || !!s.trim()) && !/[\u0000-\u001f\u007f]/u.test(s)),
      split:z.strictObject({ rightText:z.string().refine(s=>Array.from(s).length<=12 && !!s.trim() && !/[\u0000-\u001f\u007f]/u.test(s)),
        sourceWordIndex:z.number().int().nonnegative() }).optional() }))
      .min(1).max(500).refine(rows => rows.every((row, i) => {
        const previous = rows[i - 1]
        return row.endWordIndex >= row.wordIndex && (i === 0 || previous !== undefined && row.wordIndex > previous.endWordIndex)
      })),
  ]),
}).refine(r=>r.replacements.length>0||!!r.coverTitles||!!r.draftRefs), z.strictObject({
  'action': z.literal('repair'),
  'recoveryOnly': z.literal(true).optional(),
  'musicOnly': z.literal(true).optional(),
  'coverRevision': z.union([z.strictObject({ title:generationText(10000).optional(),subtitle:generationText(10000).optional(),frameSeconds:z.number().min(0).optional(),platformCopy:z.partialRecord(z.enum(['douyin','wechat_channels','kuaishou']),z.strictObject({ title:generationText(4096),description:z.string().min(1).max(16000).regex(/^[^\u0000-\u0008\u000b-\u001f\u007f]+$/u),lead:generationText(4096).optional() })).optional() }),z.strictObject({ editedCover:z.strictObject({ imageReceiptId:z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u),projectReceiptId:z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u) }).refine(r=>r.imageReceiptId!==r.projectReceiptId) })]).optional(),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'version': z.number(),
  'operationId': z.string(),
  'outputDirectory': z.string().optional(),
  'draftRefs': z.array(z.object({
    'draftId': z.string(),
    'version': z.number(),
  })).optional(),
  'targets': z.array(workTargetWire).optional(),
}).refine(r=>!r.musicOnly||(!r.coverRevision&&!r.targets&&r.draftRefs?.length===1)).refine(r=>r.coverRevision===undefined||('editedCover' in r.coverRevision?(r.draftRefs?.length===1&&r.targets?.length===1&&r.targets[0]?.kind==='cover'):(!r.draftRefs?.length&&(!r.targets||r.targets.length>0&&r.targets.every(t=>t.kind==='cover'))))), StopTaskRequestWire, z.object({
  'action': z.literal('sourceConversation'),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'version': z.number(),
}), z.strictObject({
  'action': z.literal('list'),
  'sort': z.enum(['newest','oldest']).optional(),
  'traceId': z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/).optional(),
  'ownerEpoch': z.string(),
  'query': z.string().optional(),
  'status': z.string().optional(),
  'from': z.string().optional(),
  'to': z.string().optional(),
  'cursor': z.string().optional(),
  'limit': z.number().optional(),
}), z.strictObject({
  'action': z.literal('detail'),
  'projection': z.enum(['basic','readiness','progress','proofreading','proofreadingIdentity','publishing']).optional(),
  'proofreadOffset':z.number().int().min(0).optional(),
  'proofreadLimit':z.number().int().min(1).max(200).optional(),
  'traceId': z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/).optional(),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'version': z.number().optional(),
}), z.strictObject({
  'action': z.literal('files'),
  'traceId': z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/).optional(),
  'preview': z.literal(true).optional(),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'version': z.number(),
}), z.object({
  'action': z.literal('rememberTarget'),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'version': z.number(),
  'sessionId': z.string(),
}), z.object({
  'action': z.literal('bindContext'),
  'ownerEpoch': z.string(),
  'sessionId': z.string(),
  'workId': z.union([z.literal(null), z.string()]),
  'version': z.number().optional(),
}), z.object({
  'action': z.literal('revokeGrant'),
  'ownerEpoch': z.string(),
  'workId': z.string(),
  'sessionId': z.string(),
})])

const originalR71WorksResult = () => z.union([originalList,originalInspection,z.strictObject({ ok:z.literal(true),ownerKey:z.string(),ownerEpoch:z.string(),action:z.enum(['readGeneration','cancelGeneration']),result:z.strictObject({ workId:z.string().min(1).max(512),version:z.number().int().min(1).max(9999),durableJobId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),generation:WorkGenerationViewWire }) }),z.intersection(z.object({
  'ok': z.literal(true),
  'ownerKey': z.string(),
  'ownerEpoch': z.string(),
}), z.object({
  'action': z.literal('list'),
  'items': z.array(z.object({
    ...workSummaryFields,
  })),
  'nextCursor': z.union([z.literal(null), z.string()]),
  'history':z.strictObject({ state:z.enum(['indexing','limited','complete']),indexedSessions:z.number().int().min(0),totalSessions:z.number().int().min(0) }).optional(),
})), z.object({
  'ok': z.literal(true),
  'ownerKey': z.string(),
  'ownerEpoch': z.string(),
}).extend({
  'action': z.literal('detail'),
  'work': z.object({
    'coverTitles': z.object({ title:z.string().optional(),subtitle:z.string().optional() }).optional(),
    'coverEditorSources': z.array(z.strictObject({ target:z.strictObject({ platform:z.enum(['douyin','wechat_channels','xiaohongshu','kuaishou']),orientation:z.enum(['vertical','horizontal']) }),canvas:z.strictObject({ width:z.number().int().min(1).max(4096),height:z.number().int().min(1).max(4096) }),sha256:z.string().regex(/^[a-f0-9]{64}$/u),projectSha256:z.string().regex(/^[a-f0-9]{64}$/u).nullable() })).max(10).optional(),
    'postprocess': currentPostprocess.nullable().optional(),
    'taskReport': TaskReportWire.optional(),
    'planAvailable': z.boolean().optional(),
    'sections': z.strictObject({ basic:z.literal('ready'),readiness:z.enum(['unknown','loading','ready']),progress:z.enum(['unknown','loading','ready']),proofreading:z.enum(['unknown','loading','ready']),publishing:z.enum(['unknown','loading','ready']) }).optional(),
    'selectedVersion': z.union([z.literal(null), z.number()]),
    'inheritedMusicEditing': z.lazy(() => JsonValueRemoteCodec$schema()).optional(),
    'generation': WorkGenerationViewWire.optional(),
    'outcome': z.object({
      'asr': z.object({
        'operationId': z.string(),
        'attemptId': z.string(),
        'status': z.literal('TRANSCRIBED_NOT_QC'),
        'semanticQC': z.literal('UNVERIFIED'),
        'warnings': z.array(z.union([z.literal(null), z.string(), z.number(), z.literal(false), z.literal(true), z.array(z.lazy(() => JsonValueRemoteCodec$schema())), z.record(z.string(), z.lazy(() => JsonValueRemoteCodec$schema()))])),
        'emptyResult': z.literal(false),
      }).optional(),
      'partialMedia': z.object({
        'status': z.literal('FAILED_NOT_ACCEPTED'),
        'failedStage': z.string(),
        'completedTargets': z.array(workTargetWire),
        'files': z.array(z.object({ relativePath: z.string(), sha256: z.string() })).optional(),
      }).optional(),
      'artifacts': z.array(z.intersection(workArtifactWire, z.object({
        'platform': z.string().optional(),
        'orientation': z.union([z.literal('vertical'), z.literal('horizontal')]).optional(),
        'artifactRole': z.string().optional(),
      }))),
      'verification': z.object({
        'state': z.union([z.literal('unknown'), z.literal('verified_scoped')]),
        'stage': z.union([z.literal(null), z.literal('LOCAL_RENDER_COMPLETED')]),
        'checks': z.array(z.object({
          'code': z.union([z.literal('RENDER_BINDING_VERIFIED'), z.literal('INPUT_FILES_VERIFIED'), z.literal('RENDER_REQUEST_FILE_VERIFIED'), z.literal('ARTIFACT_FILES_VERIFIED'), z.literal('PREVIEW_PARENTS_VERIFIED'), z.literal('SNAPSHOT_FILE_VERIFIED')]),
          'state': z.literal('passed'),
          'reason': z.literal(null),
        })),
        'reason': z.union([z.literal(null), z.literal('FACTS_NOT_RECORDED'), z.literal('FACTS_INVALID'), z.literal('RESULT_NOT_COMPLETED')]),
      }),
      'measurements': z.union([z.literal(null), z.object({
        'renderer': z.record(z.string(), z.union([z.literal(null), z.string(), z.number(), z.literal(false), z.literal(true), z.array(z.lazy(() => JsonValueRemoteCodec$schema())), z.record(z.string(), z.lazy(() => JsonValueRemoteCodec$schema()))])).optional(),
        'targets': z.array(z.object({
          'target': workTargetWire,
          'canvas': z.object({
            'width': z.number(),
            'height': z.number(),
          }),
        })).optional(),
        'editing': z.object({
          'beforeDurationSeconds': z.number(),
          'afterDurationSeconds': z.number(),
          'pauseReducedSeconds': z.number().optional(),
        }).optional(),
      })]),
      'warnings': z.union([z.literal(null), z.array(z.object({
        'code': z.union([z.literal('ASR_ACCURACY_UNVERIFIED'), z.literal('BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16'), z.literal('PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED'), z.literal('SYNTHETIC_PREVIEW_NOT_ASR'), z.literal('PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD'), z.literal('LOW_OR_MISSING_WORD_CONFIDENCE'), z.literal('BLACK_SPAN'), z.literal('FIRST_FRAME_BLACK'), z.literal('SILENCE_SPAN'), z.literal('CLIPPED_PCM_SAMPLES'), z.literal('LOUDNESS_TARGET_MISSED')]),
        'message': z.string().optional(),
        'target': workTargetWire.optional(),
      }))]),
      'retainedRecords': z.object({
        'versions': z.array(z.number()),
        'fileBytes': z.literal('NOT_RECHECKED'),
      }),
      'advice': z.union([z.literal(null), z.object({
        'code': z.literal('REVIEW_DURATION_RANGE'),
        'details': z.object({
          'achievableMinSeconds': z.number(),
          'achievableMaxSeconds': z.number(),
          'requestedMinSeconds': z.number(),
          'requestedMaxSeconds': z.number(),
          'frameDurationSeconds': z.number(),
        }),
      })]),
    }).optional(),
    'snapshot': z.union([z.literal(null), z.string(), z.number(), z.literal(false), z.literal(true), z.array(z.lazy(() => JsonValueRemoteCodec$schema())), z.record(z.string(), z.lazy(() => JsonValueRemoteCodec$schema()))]),
    'identities': z.record(z.string(), z.union([z.literal(null), z.string(), z.number(), z.literal(false), z.literal(true), z.array(z.lazy(() => JsonValueRemoteCodec$schema())), z.record(z.string(), z.lazy(() => JsonValueRemoteCodec$schema()))])),
    'readiness': z.object({
      'state': z.union([z.literal('unknown'), z.literal('known'), z.literal('unavailable')]),
      'checks': z.union([z.literal(null), z.object({
        'filled': z.object({
          'state': z.union([z.literal('complete'), z.literal('incomplete')]),
          'reasons': z.array(z.string()),
        }),
        'local': z.object({
          'state': z.union([z.literal('ready'), z.literal('blocked')]),
          'reasons': z.array(z.string()),
        }),
        'verified': z.object({
          'state': z.union([z.literal('verified'), z.literal('unverified')]),
          'checkedAt': z.union([z.literal(null), z.string()]),
          'scope': z.union([z.literal(null), z.string()]),
          'evidenceId': z.union([z.literal(null), z.string()]),
          'reasons': z.array(z.string()),
        }),
      })]),
      'reason': z.union([z.literal(null), z.string()]),
    }),
    'progress': z.object({
      'state': z.string(),
      'stage': z.union([z.literal(null), z.string()]),
      'providerTaskId': z.union([z.literal(null), z.string()]),
      'actions': z.array(z.object({
        'action': z.union([z.literal('resumeGeneration'), z.literal('readPublication'), z.literal('reviseSubtitle'), z.literal('repair'), z.literal('files'), z.literal('openSourceSession')]),
        'missingBinding': z.enum(['task','version','writer','preparation','source','member']).optional(),
        'enabled': z.boolean(),
        'reason': z.union([z.literal(null), z.string()]),
      })),
    }),
    'proofread': z.object({
      'paging':z.strictObject({ offset:z.number().int().min(0),total:z.number().int().min(0),nextOffset:z.number().int().min(0).nullable() }).optional(),
      'state': z.union([z.literal('unavailable'), z.literal('available')]),
      'master': z.union([z.literal(null), workArtifactWire]),
      'transcripts': z.array(workArtifactWire),
      'checks': z.array(z.object({
        'code': z.string(),
        'state': z.union([z.literal('unknown'), z.literal('passed'), z.literal('failed')]),
        'reason': z.union([z.literal(null), z.string()]),
      })),
      'reason': z.union([z.literal(null), z.string()]),
      'sourceSha256': z.union([z.literal(null), z.string()]),
      'transcriptSha256s': z.array(z.string()),
      'words': z.array(z.object({
        'wordIndex': z.number(),
        'text': z.string(),
        'startSeconds': z.number(),
        'endSeconds': z.number(),
      })),
    }),
    'publishing': z.object({
      'state': z.union([z.literal('unknown'), z.literal('known')]),
      'items': z.array(z.object({
        'preview': z.object({
          'state': z.union([z.literal('unavailable'), z.literal('available'), z.literal('partial')]),
          'workId': z.string(),
          'version': z.union([z.literal(null), z.number()]),
          'platform': z.union([z.literal(null), z.string()]),
          'account': z.union([z.literal(null), z.string()]),
          'manifestSha256': z.union([z.literal(null), z.string()]),
          'video': nullablePublishingFileWire,
          'portraitCover': nullablePublishingFileWire,
          'landscapeCover': nullablePublishingFileWire,
          'copy': z.union([z.literal(null), z.object({
            'title': z.union([z.literal(null), z.string()]),
            'text': z.string(),
            'sha256': z.string(),
            'source': z.literal('package-manifest'),
          })]),
          'adoption': z.object({
            'state': z.literal('unknown'),
            'items': z.array(z.union([z.literal(null), z.string(), z.number(), z.literal(false), z.literal(true), z.array(z.lazy(() => JsonValueRemoteCodec$schema())), z.record(z.string(), z.lazy(() => JsonValueRemoteCodec$schema()))])),
            'reason': z.string(),
          }),
          'reason': z.union([z.literal(null), z.string()]),
          'source': z.literal('package-manifest').optional(),
        }).optional(),
        'platform': z.union([z.literal(null), z.string()]),
        'account': z.union([z.literal(null), z.string()]),
        'status': z.string(),
        'at': z.union([z.literal(null), z.string()]),
        'evidenceId': z.union([z.literal(null), z.string()]),
        'reason': z.union([z.literal(null), z.string()]),
      })),
      'reason': z.union([z.literal(null), z.string()]),
    }),
    'delivery': z.object({
      'state': z.union([z.literal('unavailable'), z.literal('available'), z.literal('partial')]),
      'artifacts': z.array(workArtifactWire),
      'reason': z.union([z.literal(null), z.string()]),
    }),
    'diagnostics': z.object({
      'state': z.union([z.literal('unavailable'), z.literal('recorded')]),
      'items': z.array(z.object({
        'eventId': z.union([z.literal(null), z.string()]),
        'at': z.union([z.literal(null), z.string()]),
        'kind': z.string(),
        'category': z.union([z.literal('execution'), z.literal('unknown'), z.literal('environment'), z.literal('regression')]).optional(),
        'code': z.string(),
        'message': z.union([z.literal(null), z.string()]),
      })),
      'reason': z.union([z.literal(null), z.string()]),
    }),
    'record': z.union([z.literal(null), z.string(), z.number(), z.literal(false), z.literal(true), z.array(z.lazy(() => JsonValueRemoteCodec$schema())), z.record(z.string(), z.lazy(() => JsonValueRemoteCodec$schema()))]),
    ...workSummaryFields,
  }),
}), StopTaskResultWire, z.intersection(z.object({
  'ok': z.literal(true),
  'ownerKey': z.string(),
  'ownerEpoch': z.string(),
}), z.object({
  'action': z.literal('files'),
  'preview': z.literal(true).optional(),
  'files': z.array(z.object({
    'name': z.string(),
    'kind': z.string(),
    'relativePath': z.string(),
    'absolutePath': z.string().optional(),
    'sha256': z.string(),
    'bytes': z.number(),
    'mime': z.string(),
    'token': z.string(),
    'downloadUrl': z.string(),
  })),
  'rejected': z.array(z.object({
    'relativePath': z.string(),
    'kind': z.string(),
    'sha256': z.string(),
    'code': z.string(),
  })).optional(),
})), z.intersection(z.object({
  'ok': z.literal(true),
  'ownerKey': z.string(),
  'ownerEpoch': z.string(),
}), z.object({
  'action': z.literal('rememberTarget'),
  'workId': z.string(),
  'version': z.number(),
  'sessionId': z.string(),
})), z.intersection(z.object({
  'ok': z.literal(true),
  'ownerKey': z.string(),
  'ownerEpoch': z.string(),
}), z.object({
  'action': z.literal('sourceConversation'),
  'workId': z.string(),
  'version': z.number(),
  'sourceConversation': z.union([z.object({
    'status': z.literal('available'),
    'reason': z.literal(null),
    'sessionId': z.string(),
    'workspace': z.object({
      'workspaceId': z.string(),
      'path': z.string(),
    }),
  }), z.object({
    'status': z.union([z.literal('unknown'), z.literal('archived'), z.literal('missing'), z.literal('unbound'), z.literal('forbidden')]),
    'reason': z.string(),
  })]),
})), z.intersection(z.object({
  'ok': z.literal(true),
  'ownerKey': z.string(),
  'ownerEpoch': z.string(),
}), z.object({
  'action': z.literal('bindContext'),
  'workId': z.union([z.literal(null), z.string()]),
  'version': z.union([z.literal(null), z.number()]),
})), z.intersection(z.object({
  'ok': z.literal(true),
  'ownerKey': z.string(),
  'ownerEpoch': z.string(),
}), z.object({
  'action': z.literal('revokeGrant'),
  'revoked': z.boolean(),
})), z.intersection(z.object({
  'ok': z.literal(true),
  'ownerKey': z.string(),
  'ownerEpoch': z.string(),
}), z.object({
  'action': z.union([z.literal('readPlan'),z.literal('savePlan'),z.literal('resumeGeneration'), z.literal('readPublication'), z.literal('reviseSubtitle'), z.literal('repair')]),
  'result': z.union([z.literal(null), z.string(), z.number(), z.literal(false), z.literal(true), z.array(z.lazy(() => JsonValueRemoteCodec$schema())), z.record(z.string(), z.lazy(() => JsonValueRemoteCodec$schema()))]),
})), videoWorksFailureWire])

const videoWorksFailureWire = z.object({
  'ok': z.literal(false),
  'action': z.union([z.literal('stopTask'),z.literal('readPlan'),z.literal('savePlan'),z.literal('retryPostprocess'),z.literal('listOriginalRecovery'),z.literal('inspectOriginalRecovery'),z.literal('recoverOriginalRecovery'),z.literal('readGeneration'), z.literal('cancelGeneration'), z.literal('bindContext'), z.literal('resumeGeneration'), z.literal('readPublication'), z.literal('reviseSubtitle'), z.literal('repair'), z.literal('sourceConversation'), z.literal('list'), z.literal('detail'), z.literal('files'), z.literal('rememberTarget'), z.literal('revokeGrant')]),
  'error': z.object({
    'preMediaRejection': z.strictObject({
      'revision': z.number().int().min(2).max(Number.MAX_SAFE_INTEGER),
      'inputDigest': z.string().regex(/^[a-f0-9]{64}$/),
      'inputRevision': z.string().regex(/^[a-f0-9]{64}$/),
    }).optional(),
    'code': z.string(),
    'stage': z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/).optional(),
    'operationId': z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/).optional(),
    'received_type': z.enum(['missing','null','boolean','integer','number','string','array','object']).optional(),
    'message': z.string(),
    'details': VideoErrorDetailsWire.optional(),
    'execution': z.strictObject({ state:z.enum(['NOT_STARTED','UNKNOWN']) }).optional(),
    'retryable': z.boolean(),
    'field': z.string().optional(),
    'expected': z.string().optional(),
    'hint': z.string().optional(),
    'diagnostics': z.object({
      'failureField': z.enum(['container.start_time','video.start_time','video.start_pts','video.time_base','audio.start_time','audio.start_pts','audio.time_base','video.geometry','video.first_pts','video.timestamps','probe.exitCode','pcm.exitCode','encode.exitCode','video.duration','video.frames','audio.decoded_bytes','file.bytes']).optional(),
      'resourceFacts': z.strictObject({ actualBytes:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),maxBytes:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),durationMilliseconds:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),maxDurationMilliseconds:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),frameCount:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),maxFrames:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),decodedAudioBytes:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),maxDecodedAudioBytes:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional() }).optional(),
      'clockFacts': z.object({
        'containerStartTime': z.union([z.literal(null), z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/)]).optional(),
        'videoStartTime': z.union([z.literal(null), z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/)]).optional(),
        'videoStartPts': z.union([z.literal(null), z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/)]).optional(),
        'videoTimeBase': z.union([z.literal(null), z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/)]).optional(),
        'audioStartTime': z.union([z.literal(null), z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/)]).optional(),
        'audioStartPts': z.union([z.literal(null), z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/)]).optional(),
        'audioTimeBase': z.union([z.literal(null), z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/)]).optional(),
      }).optional(),
    }).optional(),
  }),
})

// R71 member-scoped delivery checks (appended after the reviewed cumulative wire delta).
const deliveryCheckModeWire=z.enum(['off','observe','auto'])
const deliveryCheckReasonWire=z.strictObject(
  { reasonId:originalText,text:originalText,nextAction:originalText,nextActionKind:originalText.optional() },
)
const deliveryCheckItemWire=z.strictObject({
  schema_version:z.literal('huizuo-needs-action.v1'),itemId:originalText,
  kind:z.enum(['NEEDS_REVIEW','PARTIAL','OUTSIDE_PENDING','CHOOSE_ONE']),
  taskId:originalText.nullable(),workId:originalText.nullable(),version:originalVersion.nullable(),title:originalText,
  reason:deliveryCheckReasonWire,
  action:z.strictObject({ kind:z.enum(['OPEN_CARD','RECHECK_ORDER','CHOOSE_TASK','SHOW_FILE']),label:originalText,args:z.lazy(()=>JsonValueRemoteCodec$schema()) }),
  createdAt:originalText,updatedAt:originalText,
})
const deliveryCheckLogWire=z.strictObject({
  at:originalText,taskId:originalText,stage:z.enum(['render','generate','subtitle','cover','card']),version:originalVersion.nullable(),
  trigger:z.enum(['RENDER_WRITTEN','RENDER_ENDED','ORDER_RECEIPT','CARD_WRITE_FAILED','SWEEP']),
  evidence:z.array(
    z.lazy(()=>JsonValueRemoteCodec$schema()),
  ),result:originalText,reasonId:originalText.nullable(),mode:deliveryCheckModeWire,
})
const deliveryCheckRequestWire=z.union([
  z.strictObject({ action:z.enum(['deliveryCheck.getMode','deliveryCheck.list','deliveryCheck.sweep']),ownerEpoch:originalText }),
  z.strictObject({ action:z.literal('deliveryCheck.setMode'),ownerEpoch:originalText,mode:deliveryCheckModeWire }),
  z.strictObject({ action:z.literal('deliveryCheck.logs'),ownerEpoch:originalText,taskId:originalText.optional() }),
])
const deliveryCheckResultWire=z.union([
  z.strictObject({ ok:z.literal(true),ownerKey:originalHash,ownerEpoch:originalText,action:z.enum(['deliveryCheck.getMode','deliveryCheck.setMode']),mode:deliveryCheckModeWire }),
  z.strictObject({ ok:z.literal(true),ownerKey:originalHash,ownerEpoch:originalText,action:z.enum(['deliveryCheck.list','deliveryCheck.sweep']),mode:deliveryCheckModeWire,items:z.array(deliveryCheckItemWire) }),
  z.strictObject({ ok:z.literal(true),ownerKey:originalHash,ownerEpoch:originalText,action:z.literal('deliveryCheck.logs'),items:z.array(deliveryCheckLogWire) }),
  videoWorksFailureWire.extend({ action:z.enum(['deliveryCheck.getMode','deliveryCheck.setMode','deliveryCheck.list','deliveryCheck.sweep','deliveryCheck.logs']) }),
])

const videoWorksRequestWire = z.union([originalR71WorksRequest(), deliveryCheckRequestWire])
const videoWorksResultWire = z.union([
  // The original result owns its base fields; this half validates only additive fields.
  z.intersection(
    originalR71WorksResult(),
    z.strictObject({ needsAction: z.array(deliveryCheckItemWire).optional(), deliveryMode: deliveryCheckModeWire.optional() }),
  ),
  deliveryCheckResultWire,
])
/** Complete member-scoped works request, including delivery-check operations. */
export const videoWorksRequest: ZodType<VideoWorksRequest> = z.custom<VideoWorksRequest>(
  value => videoWorksRequestWire.safeParse(value).success,
)
/** Complete member-scoped works result, including delivery-check observations. */
export const videoWorksResult: ZodType<VideoWorksResponse> = z.custom<VideoWorksResponse>(
  value => videoWorksResultWire.safeParse(value).success,
)
