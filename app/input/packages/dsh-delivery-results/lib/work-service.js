import {applyArchivedPublicationReceipt,applyPublicationReceipt, applyPublicationSubmitAttempt, summarizePublicationRows} from './publication-status.js';
import {verifyEditedCoverDecode} from './audio-tail-clock.js';
import { sameIdentity } from './same-identity.js';
import {visualFullSourceProjection, contextCorrectionApplies, reconcileSubtitleCueWords, PLAN_LIMITS} from '../../../../../core/packages/settings/video-settings/src/selection-plan-contract.js';
import {selectPlaybackArtifact} from './quicktime.js';
import {inheritedCopyCovers, inheritedCoverVideo, matchesReusedCoverMappings} from './cover-revision.js';
import {validateGenerationStatus} from './generation-status.js';
import { publicationAccess, publicationIdentityAccess, readPublicationBytes, verifyPublicationFiles, validateArtifactPublication } from './artifact-publication.js';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, statSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { open, readFile, readdir, realpath } from 'node:fs/promises';
import {writeFileAtomic} from '@deepseek-ai/dsh-atomic-write';
import { createHostRuns } from '../../../guard/lib/host-runs.js';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { VideoWorkStore, VideoWorksError, canonical, digest, fail, object, HASH, validateSelectionPlan, validateFrameEvidence, validatePreparationBinding, selectedRenderInputs } from './work-store.js';
import { DeliveryResultError, createDeliveryPathPolicy, createDeliveryFileAccess, canonicalDeliveryPath, mimeForPath, deliveryLocator, deliveryArtifactPath, assertDeliveryPath, deliveryFileIdentity, deliveryFileIdentityMatches, openVerifiedDeliveryFile } from './files.js';
import { isGenerationWork, preparationPlanCurrent, readWorkPlan, saveWorkPlan, sanitizePlanInspection, workPlanSnapshotRef } from './work-plan.js';
import { deliveryProjectionRecordFromEvent, validDeliveryProjectionRecord, normalizeDeliveryProjectionText } from './projection.js';
import { archivedKuaishouReport, archivedWechatTaskRead, harvestGenerationResult, harvestPinnedManagementRead, harvestPublicationResults, readArchivedPublicationBindings, readPublicationPreview, readPublicationReceipt, snapshotGenerationArtifacts } from './work-tool-binding.js';
import { isSingleFinalArtifact, validArtifactGraph } from './production-record.js';
import { readPauseAsrEvidence, verifySingleFinalReceipt, TECHNICAL_WARNING_MESSAGES } from './render-receipt.js';
import { verifyEachDeclaredFile } from './delivery-file-results.js';
import { createDurableWorkDelivery } from './durable-work-delivery.js';
import { profileVideoRequest, recordPerformance, validVideoTrace } from './performance.js';
import {createDeliveryHistoryProjection} from './history-projection.js';
import {createDeliveryCheckQueue} from './delivery-check-queue.js';
import { DOWNLOAD_ACCESS_RECHECK_MS } from './http.js';
import {createCardWriter} from './card-writer.js';

const text = (value, max = 512) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);

function legacyDurableJobId(version) {
  const binding=version?.executionBinding;
  if(version?.kind!=='generate'||binding?.schemaVersion!==1||binding.version!=='V'+version.version||
    !text(binding.approvalId)||!text(binding.taskId)||binding.taskId==='UNKNOWN'||!HASH.test(binding.jobDigest??''))return null;
  return 'legacy-'+digest({approvalId:binding.approvalId,jobDigest:binding.jobDigest});
}
const sameOwner = (a, b) => a?.memberId === b?.memberId && a?.platformOrigin === b?.platformOrigin;
const serviceIdentity = value => value?.[Symbol.for('cordis.original')] ?? value;
const sameTask = (a, b) => a.sessionId === b.sessionId && a.taskId === b.taskId;
// Settings tools do not emit delivery projections. Their authenticated inherited
// result can prove a task existed, but is never authority to copy its styles.
function inheritedSettingsTask(loaded, taskId, ownerKey) {
  const inherited=loaded.events.filter(event=>Number.isSafeInteger(event.seq)&&event.seq<loaded.inheritedEventCount);
  for (const call of inherited) {
    if (call.data?.name!=='video_settings') continue;
    // Nested dispatch has a different result envelope; lack of a decoder cannot prove newness.
    if (call.type!=='tool/call') {
      if (call.type?.startsWith('tool/')) fail('HISTORY_UNAVAILABLE',503);
      continue;
    }
    const data=call.data;
    if (!text(data.callId)||!Number.isSafeInteger(data.turn)||!Number.isSafeInteger(data.step)) fail('HISTORY_UNAVAILABLE',503);
    let request;
    try {request=JSON.parse(data.arguments)?.request;} catch {fail('HISTORY_UNAVAILABLE',503);}
    if (!object(request)||!text(request.action)) fail('HISTORY_UNAVAILABLE',503);
    const results=inherited.filter(event=>event.type==='tool/result'&&event.seq>call.seq
      &&event.data?.message?.source?.callId===data.callId);
    if (results.length!==1) fail('HISTORY_UNAVAILABLE',503);
    const event=results[0],message=event.data.message,block=message.content?.[0];
    if (event.data.turn!==data.turn||event.data.step!==data.step||event.data.error!==undefined
      ||message.role!=='user'||!text(message.id)||message.source.kind!=='tool'
      ||!Array.isArray(message.content)||message.content.length!==1||block?.type!=='tool-result'
      ||block.toolCallId!==data.callId||block.isError===true||!Array.isArray(block.content)
      ||block.content.length!==1||block.content[0]?.type!=='text'||typeof block.content[0].text!=='string'
      ||block.content[0].text.length>1024*1024) fail('HISTORY_UNAVAILABLE',503);
    let result;
    try {result=JSON.parse(block.content[0].text);} catch {fail('HISTORY_UNAVAILABLE',503);}
    if (!object(result)||result.ok!==true||result.ownerKey!==ownerKey||result.action!==request.action) fail('HISTORY_UNAVAILABLE',503);
    const tasks=[];
    if (object(result.draft)) tasks.push(result.draft.task);
    if (Array.isArray(result.drafts)) for (const draft of result.drafts) {
      if (!object(draft)) fail('HISTORY_UNAVAILABLE',503);
      tasks.push(draft.task);
    }
    if (['read','ensureTask'].includes(result.action)) tasks.push(result.currentTask);
    if (['openDraft','applyTask'].includes(result.action)&&!object(result.draft)) fail('HISTORY_UNAVAILABLE',503);
    if (request.task!==undefined) tasks.push(request.task);
    for (const task of tasks) {
      if (task===null) continue;
      if (!object(task)||!text(task.sessionId)||!text(task.taskId)) fail('HISTORY_UNAVAILABLE',503);
      if (task.taskId===taskId) return true;
    }
  }
  return false;
}
const DIAGNOSTIC_CATEGORIES=['environment','regression','execution','unknown'];
const code = value => /^[A-Z0-9_:-]{1,100}$/.test(value??'') ? value : null;
// A management read of an existing publication: recorded with its evidence, which may be absent, and without a
// preview reference. A submission result carries the preview reference instead.
const publicationRead=p=>Boolean(p?.publicationBinding)&&!p.publicationPreview&&Object.hasOwn(p,'evidence');
// The platform state a management read confirmed with evidence, or null when the row confirms none.
const managementVerification=p=>p.evidence&&['PUBLISHED_VERIFIED','SUBMITTED_PRESENT','SUBMITTED_PROCESSING','SUBMITTED_UNDER_REVIEW','PLATFORM_REJECTED','REJECTED','REMOVED'].includes(p.status)?p.status:null;
const RENDER_FACT_CHECKS = ['RENDER_BINDING_VERIFIED','INPUT_FILES_VERIFIED','RENDER_REQUEST_FILE_VERIFIED',
  'ARTIFACT_FILES_VERIFIED','PREVIEW_PARENTS_VERIFIED','SNAPSHOT_FILE_VERIFIED'];
// T6-PRELOAD-01 (r5): the bound of the in-process pin proofs one service keeps.
const MAX_PIN_PROOFS = 32;
const RENDER_WARNING_CODES = ['PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED','BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16',
  'ASR_ACCURACY_UNVERIFIED','SYNTHETIC_PREVIEW_NOT_ASR','PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD','LOW_OR_MISSING_WORD_CONFIDENCE'];
const fact = condition => { if (!condition) fail('INVALID_RENDER_FACTS',400); };
// Only a bound snapshot font can follow an application move. Never rewrite the receipt.
export async function verifyRecordedFont(pin,auth) {
  fact(object(pin)&&text(pin.path,4096)&&isAbsolute(pin.path));
  const marker='/汇作AI.app/Contents/Resources/baishang-entry/app/input/preset/skills/video-ip-cover-packaging/';
  const offset=pin.path.indexOf(marker);
  if(offset<0||!['classic-cover-title','classic-cover-subtitle'].includes(pin.fontId))return verifyInputPin(pin,auth);
  const suffix=pin.path.slice(offset+marker.length);
  fact(resolve(pin.path)===pin.path&&/^assets\/fonts\/[^/\\]+\.otf$/u.test(suffix));
  const {mediaResource,MEDIA_MANIFEST_PATH,assertMediaPhysicalFile}=await import('../../dsh-local-media-drawing/media-resources.mjs');
  const role=pin.fontId==='classic-cover-title'?'title_font':'subtitle_font';
  const {dependencies}=JSON.parse(await readFile(MEDIA_MANIFEST_PATH,'utf8'));
  const matches=dependencies.filter(row=>row.id===role);
  const [font]=matches;
  fact(matches.length===1&&font.installed_path===suffix&&font.included===true&&Number.isSafeInteger(font.size)&&font.sha256===pin.sha256&&font.index===pin.faceIndex
    &&font.family_style[0]===pin.family&&font.family_style[1]===pin.style&&(pin.bytes===undefined||pin.bytes===font.size));
  const path=mediaResource(suffix);
  if(path!==pin.path) {
    // Only a removed bundle can be absent. A surviving original must still match.
    const original=await assertMediaPhysicalFile(pin.path).catch(error=>{
      if(error.code!=='ENOENT')throw error;
    });
    if(original)await verifyInputPin(pin,auth);
  }
  return verifyInputPin({...pin,path,bytes:font.size},auth);
}

export async function verifyInputPin(pin,auth,readJson=false,proofs=null) {
  fact(object(pin)&&text(pin.path,4096)&&isAbsolute(pin.path)&&HASH.test(pin.sha256??''));
  fact(await realpath(pin.path)===pin.path);auth.check();
  // T6-PRELOAD-01 (r5): a completed content proof of this pin in this scope is reused only while the
  // leaf identity is unchanged, and a peer that is still reading the same bytes is joined instead of
  // reading them a second time. The path, the authority and the identity are still checked here.
  const key=proofs&&!readJson?proofs.key(pin):null;
  if(key){
    const pending=proofs.pending.get(key);
    if(pending){try{await pending;}catch{/* a peer's failure never becomes this caller's result */}auth.check();}
    const proven=proofs.completed.get(key);
    if(proven&&proven.sha256===pin.sha256&&(pin.bytes===undefined||BigInt(pin.bytes)===BigInt(proven.size))){
      const current=deliveryFileIdentity(lstatSync(pin.path,{bigint:true}));
      auth.check();
      if(deliveryFileIdentityMatches(proven.identity,current)){auth.renderInputPins?.set(pin.path,current);return undefined;}
      proofs.completed.delete(key);
    }
  }
  const read=async()=>{
    const handle=await open(pin.path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try {
      const before=await handle.stat({bigint:true});fact(before.isFile()&&before.nlink===1n);
      if(readJson)fact(before.size<=32*1024*1024);
      const hash=createHash('sha256'),chunks=[];let collected=0;
      for await(const chunk of handle.createReadStream({autoClose:false,highWaterMark:1024*1024})){
        auth.check();
        hash.update(chunk);
        if(readJson){collected+=chunk.length;fact(collected<=32*1024*1024);chunks.push(chunk);}
      }
      const after=await handle.stat({bigint:true});auth.check();
      const identity=deliveryFileIdentity(after);
      fact(deliveryFileIdentityMatches(deliveryFileIdentity(before),identity)&&hash.digest('hex')===pin.sha256);
      if(pin.bytes!==undefined)fact(Number.isSafeInteger(pin.bytes)&&pin.bytes>=0&&BigInt(pin.bytes)===after.size);
      auth.renderInputPins?.set(pin.path,identity);
      if(readJson){
        fact(BigInt(collected)===after.size);
        const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
        fact(object(parsed));return {value:parsed,identity,size:after.size};
      }
      return {value:undefined,identity,size:after.size};
    } finally {await handle.close();auth.check();}
  };
  if(!key)return (await read()).value;
  const work=read();
  proofs.pending.set(key,work.then(()=>{},()=>{}));
  try {
    const {value,identity,size}=await work;
    if(proofs.completed.size>=MAX_PIN_PROOFS)proofs.completed.delete(proofs.completed.keys().next().value);
    proofs.completed.set(key,{sha256:pin.sha256,identity,size:String(size)});
    return value;
  } finally { proofs.pending.delete(key); }
}

function factShape(value, required, optional=[]) {
  fact(object(value) && required.every(key=>Object.hasOwn(value,key)) && Object.keys(value).every(key=>required.includes(key)||optional.includes(key)));
}
const SUBTITLE_RATIOS = ['21:9','16:9','4:3','1:1','3:4','9:16'];
const finite = (value,min,max) => Number.isFinite(value) && value>=min && value<=max;
function factTarget(target,version,receipt) {
  factShape(target,['kind'],target?.kind==='cover'?['platform','orientation']:target?.kind==='subtitle'?['ratio']:[]);
  fact(['cover','subtitle','editing'].includes(target.kind));
  if(target.kind==='subtitle'&&Object.hasOwn(target,'ratio'))fact(SUBTITLE_RATIOS.includes(target.ratio));
  if(target.kind==='cover')fact(text(target.platform,64)&&['vertical','horizontal'].includes(target.orientation));
  fact(Array.isArray(version.snapshot?.targets)&&version.snapshot.targets.some(item=>digest(item)===digest(target)));
  const artifacts=receipt.artifacts.filter(item=>target.kind==='cover'
    ?item.kind==='cover'&&item.platform===target.platform&&item.orientation===target.orientation
    :target.kind==='editing'?(['master','video'].includes(item.kind)&&item.role==='edited-master'||isSingleFinalArtifact(item))
      :item.kind==='video'&&item.role!=='edited-master');
  fact(artifacts.length>0);
  if(target.kind==='subtitle'&&target.ratio) {
    const [rw,rh]=target.ratio.split(':').map(Number);
    fact(artifacts.length===1&&artifacts.every(item=>Number.isSafeInteger(item.width)&&finite(item.width,160,4096)
      &&Number.isSafeInteger(item.height)&&finite(item.height,120,4096)&&item.width*rh===item.height*rw));
  }
  return artifacts;
}
function asrReview(value) {
  factShape(value,['operationId','attemptId','status','semanticQC','warnings','emptyResult']);
  fact(text(value.operationId)&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.attemptId??'')&&
    value.status==='TRANSCRIBED_NOT_QC'&&value.semanticQC==='UNVERIFIED'&&value.emptyResult===false&&Array.isArray(value.warnings));
  json(value);
  return value;
}
function renderFacts(work,version,receipt) {
  const facts=receipt?.facts;
  factShape(facts,['schemaVersion','stage','requestDigest','requestFileSha256','checks','measurements','warnings'],['rendererResult','rendererWarnings','asr']);
  fact(facts.schemaVersion===1&&facts.stage==='LOCAL_RENDER_COMPLETED'&&facts.requestDigest===version.requestDigest&&HASH.test(facts.requestFileSha256??''));
  fact(receipt.schema_version==='baishang-video-settings-render.v1'&&receipt.work_id===work.workId&&receipt.display_id===work.displayId&&
    receipt.operation_id===version.operationId&&receipt.reservation_id===version.reservationId&&receipt.version===version.version&&
    receipt.redo_of_version===(version.baseVersion??null)&&receipt.session_id===work.task.sessionId&&receipt.task_id===work.task.taskId);
  fact(object(version.snapshot)&&digest(version.snapshot)===version.requestDigest&&sameTask(version.snapshot.task??{},work.task)&&
    (version.snapshot.redoOfVersion??null)===(version.baseVersion??null));
  fact(typeof receipt.output_root==='string'&&isAbsolute(receipt.output_root)&&receipt.manifest_path==='manifest.json'&&HASH.test(receipt.manifest_sha256??'')&&HASH.test(receipt.request_sha256??''));
  factShape(receipt.snapshot,['id','sha256','path','file_sha256']);
  fact(text(receipt.snapshot.id)&&receipt.snapshot.path==='snapshot.json'&&HASH.test(receipt.snapshot.sha256??'')&&HASH.test(receipt.snapshot.file_sha256??''));
  fact(Array.isArray(receipt.artifacts)&&receipt.artifacts.length>0&&receipt.artifacts.length<=48&&receipt.artifacts.every(object));
  fact(validArtifactGraph(receipt.artifacts,version.snapshot.source?.sha256));
  const checks=RENDER_FACT_CHECKS.filter(check=>check!=='PREVIEW_PARENTS_VERIFIED'||receipt.artifacts.some(item=>item.kind==='preview'));
  fact(digest(facts.checks)===digest(checks));
  const intent=version.snapshot,evidence=receipt.editing;
  if (facts.asr!==undefined || intent.asr!==undefined) {
    asrReview(facts.asr);asrReview(intent.asr);
    fact(digest(facts.asr)===digest(intent.asr));
  }
  for(const target of intent.targets??[])if(target?.kind==='subtitle'&&Object.hasOwn(target,'ratio'))factTarget(target,version,receipt);
  if(intent.editing)fact(object(evidence));
  if(evidence!==undefined) {
    const subtitleFinal=Array.isArray(intent.targets)&&intent.targets.some(target=>target.kind==='subtitle')
      &&receipt.artifacts.some(isSingleFinalArtifact);
    const authoredSubtitles=subtitleFinal&&Array.isArray(intent.content?.subtitleCues)&&intent.content.subtitleCues.length>0;
    const boundSubtitles=subtitleFinal&&intent.targets.length===1&&intent.source?.kind==='video'&&object(intent.content?.wav)
      &&Array.isArray(intent.content?.transcripts)&&intent.content.transcripts.length>0;
    fact(object(evidence)&&(object(intent.editing)||object(intent.subtitleRevision)||authoredSubtitles||boundSubtitles));
    if(intent.editing)fact(digest(evidence.settings??null)===digest(intent.editing));
    fact(object(evidence.source)&&evidence.source.path===intent.source?.path&&evidence.source.sha256===intent.source?.sha256&&
      digest(evidence.runtime??null)===digest(intent.runtime??null));
  }
  factShape(facts.measurements,[],['targets','editing','renderer']);
  if(Object.hasOwn(facts,'rendererResult')||Object.hasOwn(facts,'rendererWarnings')||Object.hasOwn(facts.measurements,'renderer')) {
    factShape(facts.rendererResult,['path','sha256','bytes']);
    fact(facts.rendererResult.path==='render-result.json'&&HASH.test(facts.rendererResult.sha256??'')&&Number.isSafeInteger(facts.rendererResult.bytes)
      &&facts.rendererResult.bytes>0&&facts.rendererResult.bytes<=32*1024*1024&&object(facts.measurements.renderer));
    fact(Array.isArray(facts.rendererWarnings)&&facts.rendererWarnings.length<=32&&facts.rendererWarnings.every(value=>text(value,200)));
    fact(Buffer.byteLength(canonical({measurements:facts.measurements.renderer,warnings:facts.rendererWarnings}))<=32*1024*1024);
  }
  if(facts.measurements.targets!==undefined) {
    fact(Array.isArray(facts.measurements.targets)&&facts.measurements.targets.length<=10);
    const seen=new Set();
    for(const item of facts.measurements.targets) {
      factShape(item,['target','canvas']);factShape(item.canvas,['width','height']);
      const {width,height}=item.canvas;
      fact(Number.isSafeInteger(width)&&finite(width,160,4096)&&Number.isSafeInteger(height)&&finite(height,120,4096)&&width*height<=16777216);
      fact(factTarget(item.target,version,receipt).some(artifact=>artifact.width===width&&artifact.height===height));
      const key=digest(item.target);fact(!seen.has(key));seen.add(key);
      if(item.target.kind==='cover')fact(digest(version.snapshot.styles?.covers?.[item.target.platform]?.[item.target.orientation]?.canvas??null)===digest(item.canvas));
    }
  }
  if(facts.measurements.editing!==undefined) {
    const item=facts.measurements.editing,evidence=receipt.editing;
    factShape(item,['beforeDurationSeconds','afterDurationSeconds'],['pauseReducedSeconds']);
    fact(finite(item.beforeDurationSeconds,Number.MIN_VALUE,Number.MAX_SAFE_INTEGER)&&finite(item.afterDurationSeconds,Number.MIN_VALUE,Number.MAX_SAFE_INTEGER)&&
      item.beforeDurationSeconds===evidence?.before?.durationSeconds&&item.afterDurationSeconds===evidence?.after?.durationSeconds);
    fact(receipt.artifacts.some(artifact=>['master','video'].includes(artifact.kind)&&artifact.role==='edited-master'||isSingleFinalArtifact(artifact)));
    if(item.pauseReducedSeconds!==undefined)fact(finite(item.pauseReducedSeconds,0,item.beforeDurationSeconds)&&item.pauseReducedSeconds===evidence?.pauseReducedSeconds);
  }
  fact(Array.isArray(facts.warnings)&&facts.warnings.length<=19);
  const warnings=new Set();
  for(const warning of facts.warnings) {
    fact(object(warning));
    if(Object.hasOwn(TECHNICAL_WARNING_MESSAGES,warning.code)) {
      factShape(warning,['code','message']);
      fact(receipt.artifacts.some(isSingleFinalArtifact)&&warning.message===TECHNICAL_WARNING_MESSAGES[warning.code]
        &&Array.isArray(evidence?.qc?.warnings)&&evidence.qc.warnings.includes(warning.code));
    } else {factShape(warning,['code'],['target']);fact(RENDER_WARNING_CODES.includes(warning.code));}
    if(warning.code==='PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD') {
      factTarget(warning.target,version,receipt);
      fact(warning.target.kind==='cover'&&warning.target.orientation==='horizontal'&&['wechat_channels','kuaishou'].includes(warning.target.platform));
    } else fact(warning.target===undefined);
    const key=digest(warning);fact(!warnings.has(key));warnings.add(key);
  }
  if(receipt.artifacts.some(isSingleFinalArtifact)) {
    fact(Array.isArray(evidence?.qc?.warnings)&&evidence.qc.warnings.every(code=>Object.hasOwn(TECHNICAL_WARNING_MESSAGES,code)));
    for(const code of evidence.qc.warnings)fact(facts.warnings.some(w=>w.code===code&&w.message===TECHNICAL_WARNING_MESSAGES[code]));
  }
  return facts;
}
function rendererWarnings(warnings) {
  return warnings.flatMap(value=>{
    if(typeof value==='string') {
      if(RENDER_WARNING_CODES.includes(value))return [{code:value}];
      try {value=JSON.parse(value);} catch {return [];}
    }
    return object(value)&&value.code==='PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD'?[structuredClone(value)]:[];
  });
}
function mediaFailureDetails(code, details) {
  if(code==='EDIT_DISK_SPACE_LOW'&&[details?.requiredBytes,details?.availableBytes].every(value=>Number.isSafeInteger(value)&&value>=0))
    return {requiredBytes:details.requiredBytes,availableBytes:details.availableBytes};
  if(code==='RENDER_TIMEOUT'&&typeof details?.stage==='string'&&/^[A-Za-z0-9_.:-]{1,64}$/.test(details.stage))
    return {stage:details.stage};
  return null;
}
function durationFailure(version,payload) {
  if(['EDIT_DISK_SPACE_LOW','RENDER_TIMEOUT'].includes(payload.code)&&payload.adviceCode===undefined)return null;
  if(payload.details===undefined&&payload.adviceCode===undefined)return null;
  fact(payload.code==='DURATION_UNACHIEVABLE'&&payload.adviceCode==='REVIEW_DURATION_RANGE');
  fact(object(version.snapshot)&&digest(version.snapshot)===version.requestDigest);
  const value=payload.details,range=version.snapshot?.editing?.targetDuration;
  const speed=version.snapshot.editing?.speed??1;fact(finite(speed,.25,4));
  factShape(value,['achievableMinSeconds','achievableMaxSeconds','requestedMinSeconds','requestedMaxSeconds','frameDurationSeconds']);
  fact(finite(value.achievableMinSeconds,0,Number.MAX_SAFE_INTEGER)&&finite(value.achievableMaxSeconds,value.achievableMinSeconds,Number.MAX_SAFE_INTEGER)&&
    finite(value.requestedMinSeconds,.05,Number.MAX_SAFE_INTEGER)&&finite(value.requestedMaxSeconds,value.requestedMinSeconds,Number.MAX_SAFE_INTEGER)&&finite(value.frameDurationSeconds,1/(120*speed),1/speed));
  fact(range?.mode==='range'&&range.minSeconds===value.requestedMinSeconds&&range.maxSeconds===value.requestedMaxSeconds);
  return {details:structuredClone(value),adviceCode:'REVIEW_DURATION_RANGE'};
}
function renderCancellation(version) {
  return version.diagnostics?.findLast(item=>item.kind==='failed'&&item.code==='RENDER_CANCELLED');
}
// A stopped render is a ledger fact. A derived stop is proven by the version's own run root and
// is only ever passed into read projections, never into an ingest, registration or capability guard.
function stoppedRender(version, stopped = null) {
  // Only a stop whose source is this very operation's Host record may be displayed as one.
  return Boolean(stopped) && stopped.stopSource === 'HOST_STOP'
    || version.status==='FAILED'&&(version.partialMedia?.failure?.code==='RENDER_CANCELLED'||Boolean(renderCancellation(version)));
}
// The partial-media shape a proven stop projects, without recording anything in the ledger.
function stoppedPartial(evidence) {
  return { status:'FAILED_NOT_ACCEPTED', outputRoot:evidence.outputRoot, failure:evidence.failure, stages:evidence.stages };
}
const validRenderTarget = target => object(target)&&['cover','subtitle','editing','generation'].includes(target.kind)
  &&(target.kind!=='cover'||(text(target.platform,64)&&['vertical','horizontal'].includes(target.orientation)))
  &&(target.kind!=='subtitle'||!Object.hasOwn(target,'ratio')||SUBTITLE_RATIOS.includes(target.ratio));
/**
 * Read-only stop evidence for a receipt-less version whose ledger never recorded the stop.
 * The original run root is located by its bound operation; the original operation, snapshot and
 * owner must still equal the ledger version. Nothing is written, adopted or registered.
 * @returns the derived partial-media evidence, or null when no stop is proven.
 */
// A file that is absent leaves no evidence; any other failure is real.
async function presentFile(path) {
  try { await readFile(path); return true; }
  catch (error) { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false; throw error; }
}

// One request may ask for several failed versions of the same work. The media-output listing and
// every run root's frozen request are the same bytes for all of them, so they are scanned once and
// reused. Each version keeps its own operation, owner, writer record and declared-artifact proof.
async function runRootCandidates(outputDirectory, proof) {
  const cache = proof?.scan instanceof Map ? proof.scan : null;
  const cached = cache?.get(outputDirectory);
  if (cached) return cached;
  const scanning = (async () => {
    let names;
    try { names = await readdir(outputDirectory); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
    const candidates = [];
    const sorted = names.sort();
    const readCandidate = async name => {
      const root = join(outputDirectory, name);
      // A root without any stop record cannot prove a stop and is never read further.
      if (!await presentFile(join(root, 'render-failure.json')) && !await presentFile(join(root, '.writer-control', 'artifacts-confirmed.json'))) return null;
      let requestBytes;
      try { if (await realpath(root) !== root) return null; requestBytes = await readFile(join(root, 'render-request.json')); }
      catch (error) { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null; throw error; }
      let frozen;
      try { frozen = JSON.parse(requestBytes.toString('utf8')); } catch { return null; }
      const snapshot = frozen.snapshot;
      if (!object(frozen) || !object(snapshot) || frozen.mode !== 'final' || frozen.outputRoot !== root) return null;
      // The full snapshot digest is verified later, for the root that still names this version's own
      // original operation and work. A foreign root costs one read and one parse and nothing else.
      return {root, frozen, snapshot, requestBytes};
    };
    for (let i = 0; i < sorted.length; i += 8) {
      const batch = await Promise.allSettled(sorted.slice(i, i + 8).map(readCandidate));
      for (const r of batch) {
        if (r.status === 'rejected') throw r.reason;
        if (r.value) candidates.push(r.value);
      }
    }
    return candidates;
  })();
  cache?.set(outputDirectory, scanning);
  return scanning;
}
export async function readStoppedRenderEvidence(work, version, ownerKey, proof) {
  if (version.receipt || version.partialMedia) return null;
  // The member library of the current owner is the only place an upper-level acceptance can exist.
  if (!object(proof) || typeof proof.recordsRoot !== 'string' || !isAbsolute(proof.recordsRoot)) return null;
  if (typeof version.operationId !== 'string' || version.operationId.length === 0 || !HASH.test(version.requestDigest ?? '')) return null;
  // The owner is never inferred: the caller proves it and the run root must name the same owner.
  if (!HASH.test(ownerKey ?? '')) return null;
  // A stop is only ever displayed when the Host recorded it for this very member, session, task and
  // operation while that operation's own step was still open. Anything else stays unverified.
  const hostStop = object(proof.hostStop) && proof.hostStop.sessionId === work.task.sessionId && proof.hostStop.taskId === work.task.taskId
    && proof.hostStop.operationId === version.operationId && proof.hostStop.status === 'STOPPED'
    && typeof proof.hostStop.stop?.localBarrierAt === 'string' && Number.isFinite(Date.parse(proof.hostStop.stop.localBarrierAt))
    && Array.isArray(proof.hostStop.steps) && proof.hostStop.steps.length > 0
    && proof.hostStop.steps.every(step => object(step) && step.operationId === version.operationId);
  const stopSourceOf = code => (code !== 'RENDER_CANCELLED' ? null : hostStop ? 'HOST_STOP' : 'UNVERIFIED');
  // The ledger request digest is the digest of the version's own action snapshot.
  if (!object(version.snapshot) || digest(version.snapshot) !== version.requestDigest) return null;
  const outputDirectory = version.snapshot?.outputDirectory ?? join(work.cwd, 'media-output');
  if (!isAbsolute(outputDirectory) || dirname(outputDirectory) === outputDirectory) return null;
  const load = async (root, file) => {
    try { return JSON.parse((await readFile(join(root, file))).toString('utf8')); }
    catch (error) { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null; throw error; }
  };
  const present = async (root, file) => presentFile(join(root, file));
  // A registration record in the operation's own root contradicts an unregistered stop.
  const registered = async root => (await present(root, 'manifest.json')) || await present(root, join('.writer-control', 'artifacts-accepted.json'));
  // Every listed product is re-measured here; a changed byte or a missing file leaves nothing to list.
  const verifyDeclared = async (root, artifacts) => {
    for (const artifact of artifacts) {
      if (!object(artifact) || typeof artifact.path !== 'string' || !HASH.test(artifact.sha256 ?? '')) return false;
      let handle;
      try { handle = await open(join(root, artifact.path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); } catch { return false; }
      try {
        const stat = await handle.stat({ bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n) return false;
        if (Number.isSafeInteger(artifact.bytes) && BigInt(artifact.bytes) !== stat.size) return false;
        const hash = createHash('sha256');
        for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 })) hash.update(chunk);
        if (hash.digest('hex') !== artifact.sha256) return false;
      } finally { await handle.close(); }
    }
    return true;
  };
  // The settings writer record of this very operation, in the member library: it binds the operation,
  // the owner and the run root, and it must show a clean writer exit with no upper-level acceptance.
  const writerRecord = async (root, requestFileSha256) => {
    const recordPath = join(proof.recordsRoot, digest({ ownerKey, operationId: version.operationId, kind: 'settings' }));
    const prepared = await load(recordPath, 'prepared.json');
    if (!object(prepared) || prepared.protocolVersion !== 1 || !HASH.test(prepared.bindingSha256 ?? '') || !object(prepared.binding)) return false;
    const binding = prepared.binding;
    if (binding.operationId !== version.operationId || binding.ownerKey !== ownerKey || binding.runRoot !== root
      || binding.worker?.kind !== 'settings' || binding.worker?.request?.path !== join(root, 'render-request.json')
      || binding.worker?.request?.sha256 !== requestFileSha256) return false;
    if (await present(recordPath, 'artifacts-accepted.json')) return false;
    const outcome = await load(recordPath, 'outcome.json');
    return object(outcome) && outcome.bindingSha256 === prepared.bindingSha256 && outcome.error === null
      && outcome.signal === null && outcome.exitCode === 0 && outcome.readyAccepted === true;
  };
  let found = null;
  // The run roots are shared by every failed version of this work; the version binds one of them.
  for (const candidate of await runRootCandidates(outputDirectory, proof)) {
    const root = candidate.root, frozen = candidate.frozen, snapshot = candidate.snapshot;
    // The run root must be this version's own original operation under the same owner. The ledger's
    // action snapshot carries no id/sha256/ownerKey, so the frozen snapshot and the writer
    // publication binding are the linkage.
    if (snapshot.operationId !== version.operationId || snapshot.workId !== work.workId || snapshot.version !== version.version
      || snapshot.reservationId !== version.reservationId || snapshot.sessionId !== work.task.sessionId
      || snapshot.taskId !== work.task.taskId || snapshot.ownerKey !== ownerKey) continue;
    // Only the matched original is verified in full: its own snapshot digest and its request bytes.
    const { sha256, ...unsigned } = snapshot;
    if (digest(unsigned) !== sha256) continue;
    const requestFileSha256 = createHash('sha256').update(candidate.requestBytes).digest('hex');

    // Shape A: the current renderer recorded its own stop with per-stage evidence.
    const renderFailure = await load(root, 'render-failure.json');
    if (renderFailure) {
      if (!object(renderFailure) || renderFailure.status !== 'FAILED_NOT_ACCEPTED' || typeof renderFailure.code !== 'string'
        || typeof renderFailure.stage !== 'string' || renderFailure.snapshotId !== snapshot.id || renderFailure.snapshotSha256 !== snapshot.sha256
        || renderFailure.requestSha256 !== frozen.requestSha256 || renderFailure.requestFileSha256 !== requestFileSha256
        || await registered(root)) return null;
      const stages = [];
      for (const file of (await readdir(root)).filter(entry => /^render-stage-\d{2}\.json$/.test(entry)).sort()) {
        const stage = await load(root, file);
        if (!object(stage) || stage.schemaVersion !== 1 || stage.status !== 'RENDERED_LOCAL' || stage.mode !== 'final'
          || stage.snapshotId !== snapshot.id || stage.snapshotSha256 !== snapshot.sha256 || stage.sourceSha256 !== frozen.source?.sha256
          || stage.requestSha256 !== frozen.requestSha256 || stage.requestFileSha256 !== renderFailure.requestFileSha256
          || stage.asrAccuracy !== 'UNVERIFIED' || !validRenderTarget(stage.target) || !Array.isArray(stage.artifacts)) return null;
        stages.push(stage);
      }
      // A stop record without its stage evidence, or a second root for the same operation, proves nothing.
      if (!stages.length || found) return null;
      if (!await writerRecord(root, requestFileSha256) || !await verifyDeclared(root, stages.flatMap(stage => stage.artifacts))) return null;
      found = { outputRoot: root, snapshot: { id: snapshot.id, sha256: snapshot.sha256 }, requestSha256: frozen.requestSha256,
        requestFileSha256: renderFailure.requestFileSha256, failure: renderFailure, stages, stopSource: stopSourceOf(renderFailure.code) };
      continue;
    }

    // Shape B: an original operation confirmed its artifacts but was never registered.
    const confirmed = await load(root, join('.writer-control', 'artifacts-confirmed.json'));
    if (!confirmed) continue;
    if (confirmed.status !== 'ARTIFACTS_CONFIRMED' || !object(confirmed.publicationBinding) || await registered(root)) return null;
    const binding = confirmed.publicationBinding;
    if (binding.operationId !== version.operationId || binding.reservationId !== version.reservationId || binding.workId !== work.workId
      || binding.version !== version.version || binding.sessionId !== work.task.sessionId || binding.taskId !== work.task.taskId
      || binding.ownerKey !== ownerKey || binding.snapshotId !== snapshot.id || binding.snapshotSha256 !== snapshot.sha256
      || binding.requestDigest !== version.requestDigest) return null;
    const failure = await load(root, 'failure.json');
    if (!failure || failure.status !== 'FAILED_NOT_ACCEPTED' || failure.snapshotId !== binding.snapshotId) return null;
    const result = await load(root, 'render-result.json');
    if (!object(result) || result.schemaVersion !== 1 || result.status !== 'RENDERED_LOCAL' || result.snapshotId !== binding.snapshotId
      || result.snapshotSha256 !== binding.snapshotSha256 || result.requestSha256 !== binding.requestSha256
      || result.requestFileSha256 !== requestFileSha256 || result.sourceSha256 !== frozen.source?.sha256
      || result.asrAccuracy !== 'UNVERIFIED' || !object(result.measurements) || !Array.isArray(result.warnings)
      || !Array.isArray(result.artifacts) || !result.artifacts.length) return null;
    // Only the renderer's declared products count; process evidence is never listed.
    const declared = new Set(result.artifacts.map(artifact => artifact?.path));
    const delivery = (confirmed.files ?? []).filter(file => file?.capability === 'delivery' && declared.has(file.path));
    if (delivery.length !== result.artifacts.length) return null;
    if (!result.artifacts.every(artifact => delivery.some(file => file.path === artifact.path && file.sha256 === artifact.sha256
      && (artifact.bytes === undefined || file.bytes === artifact.bytes)))) return null;
    // Only targets this very result measured may be reported as completed.
    const measured = result.measurements.targets;
    if (!Array.isArray(measured) || !measured.length || measured.length > 32) return null;
    const targets = measured.map(row => row?.target);
    if (!targets.every(validRenderTarget) || new Set(targets.map(target => digest(target))).size !== targets.length) return null;
    if (found) return null;
    if (!await writerRecord(root, requestFileSha256) || !await verifyDeclared(root, result.artifacts)) return null;
    const stages = targets.map(target => ({ schemaVersion: 1, status: 'RENDERED_LOCAL', mode: 'final', snapshotId: snapshot.id,
      snapshotSha256: snapshot.sha256, sourceSha256: frozen.source?.sha256, requestSha256: binding.requestSha256,
      requestFileSha256: result.requestFileSha256, asrAccuracy: 'UNVERIFIED', target, artifacts: result.artifacts,
      measurements: result.measurements, warnings: result.warnings }));
    // The run root's own recorded reason is never replaced by a derived stop.
    const stageText = value => (text(value, 200) ? value : null);
    const recordedCode = typeof failure.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(failure.code) ? failure.code : null;
    const code = recordedCode ?? (hostStop ? 'RENDER_CANCELLED' : 'ARTIFACTS_NOT_ACCEPTED');
    // A real recorded reason is presented as it is; only an unknown reason stays pending.
    const stopSource = code === 'RENDER_CANCELLED' ? stopSourceOf(code) : recordedCode ? null : 'UNVERIFIED';
    found = { outputRoot: root, snapshot: { id: snapshot.id, sha256: snapshot.sha256 }, requestSha256: binding.requestSha256,
      requestFileSha256: result.requestFileSha256,
      failure: { status: 'FAILED_NOT_ACCEPTED', code, stage: stageText(failure.stage) ?? stageText(failure.details?.stage) ?? 'registration',
        snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, requestSha256: binding.requestSha256, requestFileSha256: result.requestFileSha256 },
      stages, stopSource };
  }
  return found;
}
function unacceptedRenderFiles(work,version,stopped=null) {
  const partial=stopped?stoppedPartial(stopped):version.status==='FAILED'?version.partialMedia:undefined;
  // Probe evidence proves the declared bytes and the missing acceptance; the ledger path keeps its own code.
  if(!partial||!Array.isArray(partial.stages)||(!stopped&&partial.failure?.code!=='RENDER_CANCELLED'))return [];
  const declarations=partial.stages.at(-1)?.artifacts;
  if(!Array.isArray(declarations))return [];
  try {
    return declarations.filter(file=>object(file)&&HASH.test(file.sha256??'')).map(file=>({
      path:deliveryArtifactPath(work.cwd,partial.outputRoot,file.path),sha256:file.sha256,
    }));
  } catch(error) {
    if(!(error instanceof DeliveryResultError))throw error;
    return [];
  }
}
function withoutUnacceptedFiles(artifacts,files) {
  return files.length?artifacts.filter(artifact=>!files.some(file=>file.path===artifact.path&&file.sha256===artifact.sha256)):artifacts;
}
function workOutcome(work,version,stopped=null) {
  const receipt=version.receipt;
  const partial=stopped?stoppedPartial(stopped):version.status==='FAILED'?version.partialMedia:undefined,lastStage=partial?.stages?.at(-1);
  const artifactReceipt=receipt??(lastStage?{output_root:partial.outputRoot,artifacts:lastStage.artifacts}:undefined);
  const unaccepted=unacceptedRenderFiles(work,version,stopped);
  const artifacts=withoutUnacceptedFiles(version.artifacts,unaccepted).map(file=>{
    const value={relativePath:file.path,kind:file.kind,sha256:file.sha256,bytes:Number.isSafeInteger(file.size)?file.size:null,
      role:['video','master','subtitle','transcript','audio','receipt'].includes(file.kind)?file.kind:file.kind==='image'||file.kind==='cover'?'cover':'other'};
    const declaration=Array.isArray(artifactReceipt?.artifacts)&&artifactReceipt.artifacts.find(item=>object(item)&&item.sha256===file.sha256&&
      text(item.path,1024)&&typeof artifactReceipt.output_root==='string'&&isAbsolute(artifactReceipt.output_root)&&deliveryArtifactPath(work.cwd,artifactReceipt.output_root,item.path)===file.path);
    if(declaration) {
      if(['cover','preview'].includes(declaration.kind))value.declarationKind=declaration.kind;
      if(typeof declaration.platform==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(declaration.platform))value.platform=declaration.platform;
      if(['vertical','horizontal'].includes(declaration.orientation))value.orientation=declaration.orientation;
      if(typeof declaration.role==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(declaration.role))value.artifactRole=declaration.role;
      if(file.kind==='preview'&&declaration.role==='after-editing-video'&&declaration.startSeconds===undefined&&declaration.endSeconds===undefined&&
        HASH.test(declaration.parentSha256??'')&&version.artifacts.some(parent=>['video','master'].includes(parent.kind)&&parent.sha256===declaration.parentSha256))value.parentSha256=declaration.parentSha256;
    }
    return value;
  });
  const value={artifacts,verification:{state:'unknown',stage:null,checks:[],reason:version.status!=='COMPLETED'?'RESULT_NOT_COMPLETED':'FACTS_NOT_RECORDED'},
    measurements:null,warnings:null,retainedRecords:{versions:work.versions.filter(item=>item.versionKnown!==false&&item.version<version.version).map(item=>item.version),fileBytes:'NOT_RECHECKED'},advice:null};
  if(version.status==='COMPLETED'&&receipt?.facts!==undefined)try {
    const facts=renderFacts(work,version,receipt);
    fact(receipt.artifacts.length===version.artifacts.length&&receipt.artifacts.every(item=>version.artifacts.some(file=>
      text(item.path,1024)&&deliveryArtifactPath(work.cwd,receipt.output_root,item.path)===file.path&&item.sha256===file.sha256&&
      (item.bytes===undefined||item.bytes===file.size))));
    value.verification={state:'verified_scoped',stage:facts.stage,checks:facts.checks.map(code=>({code,state:'passed',reason:null})),reason:null};
    value.measurements=structuredClone(facts.measurements);value.warnings=structuredClone(facts.warnings);
    // Both witnesses belong to this video. The loudnorm receipt retains more precision
    // than the one-decimal ebur128 summary, including for archived completed works.
    const technical = receipt.editing?.qc?.technical;
    const measured = value.measurements.renderer?.technicalQc;
    if (measured?.state === 'MEASURED' && technical?.status === 'MEASURED' &&
        technical.videoSha256 === measured.videoSha256 && version.artifacts.some(file => file.kind === 'video' && file.sha256 === measured.videoSha256) &&
        technical.loudnessMeasurementStatus === 'FINITE' && technical.targets?.enabled === true &&
        technical.targets.integratedLufs === measured.loudness?.targetLufs &&
        Number.isFinite(technical.integratedLufs) && Number.isFinite(technical.truePeakDbtp) && Number.isFinite(technical.targets.truePeakDbtp)) {
      measured.loudness = { ...measured.loudness, integratedLufs: technical.integratedLufs,
        truePeakDbtp: technical.truePeakDbtp, truePeakLimitDbtp: technical.targets.truePeakDbtp };
    }
    const subtitle = receipt.editing?.integratedSubtitle;
    const words = receipt.editing?.subtitleMap?.after;
    if (measured?.state === 'MEASURED' && subtitle?.videoSha256 === measured.videoSha256 &&
        subtitle.status === 'RENDERED_LOCAL' && Array.isArray(words) && Array.isArray(subtitle.cues)) {
      value.subtitleReview = subtitle.cues.flatMap(cue => {
        if (!Array.isArray(cue?.display?.sourceIndices) || !text(cue.text, 2048) ||
            !finite(cue.start, 0, measured.durationSeconds) || !finite(cue.end, cue.start, measured.durationSeconds + 0.5)) return [];
        const needsReview = cue.display.sourceIndices.some(index => {
          const word = Number.isSafeInteger(index) && index >= 0 ? words[index] : null;
          return word && (word.probability == null || (Number.isFinite(word.probability) && word.probability < 0.5));
        });
        return needsReview ? [{ text: cue.text, startSeconds: cue.start, endSeconds: cue.end }] : [];
      });
    }
    const qc=version.technicalQcObservations?.at(-1);
    if(qc?.originalReceiptSha256===digest(receipt)&&qc.measurement?.state==='MEASURED'&&
      version.artifacts.some(file=>file.kind==='video'&&file.sha256===qc.measurement.videoSha256)){
      value.originalTechnicalQc=value.measurements.renderer.technicalQc;
      value.measurements.renderer.technicalQc=structuredClone(qc.measurement);
    }
    const inferred = receipt.editing?.integratedSubtitle?.scriptInferred ?? receipt.editing?.subtitleCoverage?.summary?.scriptInferred;
    if (inferred?.count > 0) value.subtitleNotice = inferred.notice;
    if(facts.asr!==undefined)value.asr=structuredClone(facts.asr);
  } catch(error) {if(!(error instanceof VideoWorksError))throw error;value.verification.reason='FACTS_INVALID';}
  if(version.status==='FAILED'||partial)try {
    if(version.snapshot?.asr!==undefined) { asrReview(version.snapshot.asr);value.asr=structuredClone(version.snapshot.asr); }
    if(partial) {
      fact(Array.isArray(partial.stages)&&partial.stages.length<=32&&text(partial.failure?.stage,200));
      value.partialMedia={status:'FAILED_NOT_ACCEPTED',failedStage:partial.failure.stage,
        completedTargets:[...new Map(partial.stages.map(stage=>[digest(stage.target),structuredClone(stage.target)])).values()]};
      // Only a read-only derivation carries its own reason and stop source; the ledger keeps its own fields.
      // A pending stop source never states a reason of its own next to "reason pending".
      if(stopped&&stopped.stopSource!=='UNVERIFIED'&&typeof stopped.failure.code==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/.test(stopped.failure.code))value.partialMedia.failureCode=stopped.failure.code;
      if(stopped&&stopped.stopSource)value.partialMedia.stopSource=stopped.stopSource;
      if(unaccepted.length)value.partialMedia.files=unaccepted.map(file=>({relativePath:file.path,sha256:file.sha256}));
      if(lastStage) {
        value.measurements={renderer:structuredClone(lastStage.measurements)};
        fact(object(lastStage.measurements)&&Array.isArray(lastStage.warnings));
        value.warnings=rendererWarnings(lastStage.warnings);
      }
    }
    const diagnostic=version.diagnostics?.findLast(item=>item.kind==='failed');
    const details=diagnostic&&durationFailure(version,diagnostic);
    if(details)value.advice={code:details.adviceCode,details:details.details};
  } catch(error) {if(!(error instanceof VideoWorksError))throw error;}
  return value;
}
function shape(value, required, optional = []) {
  if (!object(value) || required.some(k => !Object.hasOwn(value, k)) || Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) fail('INVALID_REQUEST', 400);
}
function json(value,limit=32*1024*1024) {
  let result;
  try { const serialized = canonical(value); if (Buffer.byteLength(serialized) > limit) fail('PAYLOAD_LIMIT'); result = JSON.parse(serialized); }
  catch (error) { if (error instanceof VideoWorksError) throw error; fail('INVALID_REQUEST', 400); }
  const inspect = v => {
    if (v && typeof v === 'object') for (const [key, item] of Object.entries(v)) {
      if (/^(?:api[_-]?key|secret|password|authorization|cookie|headers|access[_-]?token|refresh[_-]?token)$/i.test(key)) fail('SECRET_FIELD_REJECTED', 400);
      inspect(item);
    }
  };
  inspect(result);
  return result;
}
function stamp(now) {
  const date = new Date(now());
  if (!Number.isFinite(date.getTime())) fail('CLOCK_INVALID');
  const localDate = String(date.getFullYear()).padStart(4,'0') + String(date.getMonth()+1).padStart(2,'0') + String(date.getDate()).padStart(2,'0');
  return { createdAt: date.toISOString(), localDate, timezoneOffsetMinutes: -date.getTimezoneOffset() };
}
function legacyVersionKnown(version) {
  const number=version.record?.production?.render?.version;
  return Number.isSafeInteger(number)&&number>0&&number===version.version;
}
function postprocessFailed(version) {
  return version.kind==='generate'&&version.status==='COMPLETED'&&
    version.record?.status==='PRODUCTION_FAILED'&&version.record.production?.tool==='host_generation_delivery';
}
function displayedWorkState(version,stopped=null) {
  // A proven stop is displayed as the stopped version it is; the ledger keeps its own status.
  if(stopped)return 'FAILED';
  if(version.postprocessRecovery?.state==='WAITING_SELECTION')return 'WAITING_SELECTION';
  return postprocessFailed(version)?version.postprocessRecovery?.state==='RUNNING'?'POSTPROCESS_RECOVERY_UNKNOWN':'POSTPROCESS_FAILED':version.status;
}
function postprocessView(work, selected) {
  const failed=postprocessFailed(selected),claim=selected.postprocessRecovery;
  if(selected.kind!=='generate'||!failed&&!claim)return null;
  let state=claim?.state??'FAILED',resultVersion=null;
  if(state==='COMPLETED') {
    const result=work.versions.find(v=>v.version===claim.resultVersion),receipt=result?.receipt;
    if(Number.isSafeInteger(result?.version)&&result.version>selected.version&&result.status==='COMPLETED'
      &&receipt?.schema_version==='baishang-video-settings-render.v1'&&receipt.work_id===work.workId
      &&receipt.version===result.version&&receipt.operation_id===result.operationId
      &&receipt.session_id===work.task.sessionId&&receipt.task_id===work.task.taskId)resultVersion=result.version;
    else state='UNKNOWN';
  }
  if(!['FAILED','WAITING_SELECTION','RUNNING','UNKNOWN','COMPLETED'].includes(state))state='UNKNOWN';
  const reason=claim?.code??(failed?selected.record.production.error_code:null);
  return {workId:work.workId,sourceVersion:selected.version,operationId:selected.operationId,
    durableJobId:selected.durableGeneration?.durableJobId??null,state,code:typeof reason==='string'&&/^[A-Z][A-Z0-9_:-]{0,99}$/.test(reason)?reason:null,
    resultVersion,retryAvailable:failed&&!claim};
}
function summary(work, available, selected, stoppedVersions = null) {
  const stoppedState = v => displayedWorkState(v, stoppedVersions?.get(v.version) ?? null);
  const latest = work.versions.at(-1), good = work.versions.findLast(v => v.status === 'COMPLETED');
  const titleVersion=selected??good;
  const title=titleVersion?.status==='COMPLETED'&&(titleVersion.identities?.workActionRequest?.coverRevision||titleVersion.identities?.workActionRequest?.coverTitles)
    &&text(titleVersion.snapshot?.content?.title,10000)?titleVersion.snapshot.content.title:work.title;
  return { workId: work.workId, displayId: work.displayId, title, createdAt: work.createdAt,updatedAt:work.updatedAt??null,
    localDate: work.localDate, timezoneOffsetMinutes: work.timezoneOffsetMinutes,
    sourceSessionId: work.task.sessionId, sourceSessionAvailable: available,
    currentVersion: latest.versionKnown===false?null:latest.version, availableVersion: good?.versionKnown===false?null:good?.version ?? null, status: stoppedState(latest),
    versions: work.versions.map(v => ({ version: v.versionKnown===false?null:v.version, status: stoppedState(v), startedAt: v.startedAt, completedAt: v.completedAt })) };
}
// A reservation is not the outcome of the original provider task. This is a
// read-only view; only verified delivery may mark a work version COMPLETED.
function projectGenerationSummary(value, version, status) {
  const row=value.versions.find(item=>item.version===version.version);
  if(!row||['COMPLETED','FAILED'].includes(version.status))return;
  row.status=status===null?'UNKNOWN':['COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED','QC_FAILED','QC','DELIVERY_PENDING'].includes(status.phase)?status.phase:
    ['FAILED','CANCELLED'].includes(status.phase)?'FAILED':
    ['PREPARING','WAITING_FOR_RIGHTS','READY','NEEDS_CONFIRMATION'].includes(status.phase)?'RESERVED':'PROCESSING';
  if(value.currentVersion===version.version)value.status=row.status;
  if(value.selectedVersion===version.version){value.progress.state=row.status;value.progress.stage=status?.phase??null;}
}
function publicMetadata(value, recordMode=false) {
  if(Array.isArray(value))return value.map(item=>publicMetadata(item,recordMode));
  if(object(value))return Object.fromEntries(Object.entries(value).filter(([key,item])=>{
    if(recordMode&&['path','source_input_path'].includes(key))return item===null||
      (typeof item==='string'&&!isAbsolute(item)&&!item.split(/[\\/]/).includes('..'));
    if(recordMode&&key==='token')return true;
    return !/(?:credential|secret|password|authorization|cookie|token|ownerkey|providerbinding|preparation_?binding|selectedrolefingerprint|personassetid|voiceassetid|baseurl|path|root)/i.test(key);
  }).map(([key,item])=>[key,recordMode&&key==='token'?'not-issued':publicMetadata(item,recordMode)]));
  return value;
}
function publicationRows(work,selected) {
  const pins = new Set((selected.identities?.publications ?? []).map(binding => digest(binding)));
  const rows = (selected.publishing ?? []).map(p => {
    const platform = p.platform ?? p.name ?? null, account = p.accountId ?? p.account_id ?? p.account ?? null;
    const videoSha256 = HASH.test(p.artifactSha256 ?? '') ? p.artifactSha256 : null;
    const b = p.publicationBinding;
    const bound = b && pins.has(digest(b)) && b.workId === work.workId && b.taskId === work.task.taskId &&
      b.version === selected.version && b.platform === platform && b.account === account && b.videoSha256 === videoSha256;
    const reason = code(p.reason) ?? (account ? null : 'ACCOUNT_BINDING_UNAVAILABLE');
    const verified = bound ? managementVerification(p) : null;
    return {platform,account,status:p.status,at:Number.isFinite(Date.parse(p.at ?? p.observed_at)) ? p.at ?? p.observed_at : null,
      visibility:['PUBLIC','ONLY_SELF'].includes(p.visibility) ? p.visibility : null,
      intentId:bound ? b.intentId : null,rootIntentId:bound ? b.rootIntentId : null,videoSha256,
      managementVerification:verified,evidenceId:p.evidence?.sha256 ?? p.eventId ?? p.evidence?.call_id ?? null,reason,
      ...(bound&&p.archivedReport?{archivedReport:p.archivedReport}:{}),
      ...(p.evidence?.reported_status?{reportedStatus:p.evidence.reported_status}:{}),
      ...(bound && publicationRead(p) ? {read:{verified:verified !== null,reason}} : {})};
  });
  return summarizePublicationRows(rows);
}

const OBSERVATION_FIELDS = [
  'schema_version', 'member_id', 'session_id', 'task_id', 'work_id', 'version', 'platform',
  'root_intent_id', 'child_intent_id', 'original_receipt_sha256', 'evidence_message_id',
  'evidence_source', 'attachment_sha256', 'shown_at', 'evidence_at', 'confirmation_form_id',
  'confirmation_message_id', 'confirmed_at', 'status', 'public_verification', 'manual_completion',
  'publication_or_retry_permission', 'external_writes_performed', 'idempotency_key'
];
const observationId = value => text(value, 200) && !value.includes('|');
const observationTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

function observationFits(row, work, version, memberId) {
  return object(row) && Object.keys(row).length === OBSERVATION_FIELDS.length &&
    OBSERVATION_FIELDS.every(field => Object.hasOwn(row, field)) &&
    row.schema_version === 'huizuo-publish-user-observation.v1' && row.member_id === memberId &&
    row.session_id === work.task.sessionId && row.task_id === work.task.taskId &&
    row.work_id === work.workId && row.version === version.version &&
    ['douyin', 'wechat_channels', 'kuaishou'].includes(row.platform) &&
    [row.root_intent_id, row.child_intent_id, row.original_receipt_sha256, row.attachment_sha256]
      .every(value => typeof value === 'string' && HASH.test(value)) &&
    [row.member_id, row.session_id, row.work_id, row.evidence_message_id, row.confirmation_form_id,
      row.confirmation_message_id].every(observationId) &&
    row.evidence_message_id !== row.confirmation_message_id &&
    [row.shown_at, row.evidence_at, row.confirmed_at].every(observationTime) &&
    row.shown_at <= row.evidence_at && row.evidence_at <= row.confirmed_at &&
    row.evidence_source === 'user' && row.status === 'USER_OBSERVED' && row.public_verification === 'UNKNOWN' &&
    row.manual_completion === false && row.publication_or_retry_permission === false &&
    row.external_writes_performed === false &&
    row.idempotency_key === [memberId, row.session_id, row.work_id, row.version, row.child_intent_id, row.platform].join('|') &&
    version.identities?.publications?.some(binding => binding.rootIntentId === row.root_intent_id &&
      binding.intentId === row.child_intent_id && binding.originalReceiptSha256 === row.original_receipt_sha256 &&
      binding.platform === row.platform);
}

function detail(work, version, available, stoppedVersions = null) {
  const selected = version === undefined ? work.versions.at(-1) : work.versions.find(v => v.version === version);
  if (!selected) fail('VERSION_NOT_FOUND', 404);
  const stoppedFor = v => stoppedVersions?.get(v.version) ?? null;
  const outcome=workOutcome(work,selected,stoppedFor(selected)), inherited=selected.status==='COMPLETED'?inheritedCoverVideo(work,selected):null;
  const carried=inheritedDelivery(work,inherited,selected), reused=selected.status==='COMPLETED'?inheritedCopyCovers(work,selected):[];
  const parentOutcome=inherited?workOutcome(work,inherited.version,stoppedFor(inherited.version)):null;
  const knownArtifacts=new Map(outcome.artifacts.map(file=>[file.relativePath,file]));
  const ownCovers=(selected.receipt?.artifacts??[]).filter(a=>a.kind==='cover');
  const coverOwner=ownCovers.length?selected:reused[0]?.version??selected;
  for(const owner of new Set(reused.map(row=>row.version))){
    const refs=reused.filter(row=>row.version===owner).flatMap(({artifact,projectArtifact})=>projectArtifact?[artifact,projectArtifact]:[artifact]);
    for(const file of workOutcome(work,owner,stoppedFor(owner)).artifacts)
      if(refs.some(ref=>ref.path===file.relativePath&&ref.sha256===file.sha256))knownArtifacts.set(file.relativePath,file);
  }
  for(const artifact of carried)
    knownArtifacts.set(artifact.path,parentOutcome.artifacts.find(file=>file.relativePath===artifact.path&&file.sha256===artifact.sha256));
  const artifacts=[...deliveryArtifacts(work,selected,stoppedFor(selected)),...carried].map(file=>knownArtifacts.get(file.path)??({
    relativePath:file.path,kind:file.kind,sha256:file.sha256,bytes:Number.isSafeInteger(file.size)?file.size:null,
    role:['video','master','subtitle','transcript','audio','receipt'].includes(file.kind)?file.kind:file.kind==='image'||file.kind==='cover'?'cover':'other'}));
  const master=artifacts.find(file=>file.role==='master')??null,transcripts=artifacts.filter(file=>['transcript','subtitle'].includes(file.role));
  const checks=(selected.record?.production?.checks??[]).map(c=>({code:c.name,state:c.status==='PASS'?'passed':c.status==='FAIL'?'failed':'unknown',reason:['PASS','FAIL'].includes(c.status)?null:c.status}));
  const publishing=publicationRows(work,selected);
  const plannedCopy=Object.fromEntries(['douyin','wechat_channels','kuaishou'].flatMap(platform=>{
    const copy=selected.snapshot?.content?.platformCopy?.[platform];
    return typeof copy?.title==='string'&&typeof copy.description==='string'?[[platform,{title:copy.title,description:copy.description,
      topics:copy.description.match(/#[^#\s]+/gu)??[]}]]:[];
  }));
  const diagnostics=(selected.diagnostics??[]).map(d=>({eventId:d.eventId??null,at:d.at??null,kind:d.kind,
    category:DIAGNOSTIC_CATEGORIES.includes(d.category)?d.category:d.kind==='environment'?'environment':
      ['failed','submission_unknown'].includes(d.kind)?'execution':'unknown',code:d.code,message:null,...(mediaFailureDetails(d.code,d.details)?{details:mediaFailureDetails(d.code,d.details)}:{})}));
  const {workActionRequest:_privateRequest,workOperations:_untrustedOperations,inputUploadBindings:_privateUploads,inputAuthorityDependencies:_privateDependencies,...identities}=selected.identities??{};
  return { ...summary(work, available, selected, stoppedVersions), selectedVersion: selected.versionKnown===false?null:selected.version, snapshot: publicMetadata(selected.snapshot ?? null),
    coverTitles:Object.fromEntries(['title','subtitle'].flatMap(key=>typeof coverOwner.snapshot?.content?.[key]==='string'?[[key,coverOwner.snapshot.content[key]]]:[])),
    coverEditorSources:selected.status==='COMPLETED'?[...ownCovers.map(declared=>({declared,version:selected})),...reused].map(({declared:a,version:owner})=>({
      target:{platform:a.platform,orientation:a.orientation},canvas:{width:a.width,height:a.height},sha256:a.sha256,
      projectSha256:(owner.receipt.artifacts.find(p=>p.kind==='receipt'&&p.role==='cover-project'&&p.platform===a.platform&&p.orientation===a.orientation)?.sha256)??null})):[],
    outcome,
    ...(inherited?.version.snapshot?.targets?.some(t=>t.kind==='editing')&&inherited.version.snapshot.styles?.editing
      ?{inheritedMusicEditing:publicMetadata(inherited.version.snapshot.styles.editing)}:{}),
    ...(parentOutcome?.verification.state==='verified_scoped'&&parentOutcome.measurements?.renderer?.technicalQc?.videoSha256===inherited?.artifact.sha256
      ?{inheritedTechnicalQc:parentOutcome.measurements.renderer.technicalQc}:{}),
    sourceTaskId:work.task.taskId,
    identities: {...publicMetadata(identities),workOperations:workOperations(work,stoppedVersions)},
    readiness:{state:'unknown',checks:null,reason:'NO_VERIFIED_READINESS'},
    postprocess:postprocessView(work,selected),
    progress:{state:displayedWorkState(selected,stoppedFor(selected)),stage:text(selected.progress?.stage,100)?selected.progress.stage:
      selected.diagnostics?.findLast(item=>item.kind==='failed')?.details?.stage??outcome.verification.stage,
      providerTaskId:text(selected.identities?.providerTaskId)?selected.identities.providerTaskId:null,
      actions:[{action:'files',enabled:artifacts.length>0,reason:artifacts.length?null:'NO_RECORDED_ARTIFACTS'},
        {action:'openSourceSession',enabled:available,reason:available?null:'SOURCE_SESSION_UNAVAILABLE'},
        ...['resumeGeneration','readPublication','reviseSubtitle','repair'].map(action=>({action,enabled:false,reason:'CONSUMER_NOT_CONNECTED'}))]},
    proofread:{state:'unavailable',master,transcripts,checks,sourceSha256:null,transcriptSha256s:[],words:[],reason:'TIMELINE_NOT_VERIFIED'},
    publishing:{state:publishing.length?'known':'unknown',items:publishing,plannedCopy,reason:publishing.length?null:'NO_PUBLICATION_EVIDENCE'},
    delivery:{state:artifacts.length?(selected.status==='FAILED'&&selected.partialMedia?'partial':'available'):'unavailable',artifacts,reason:artifacts.length?null:'NO_RECORDED_ARTIFACTS'},
    diagnostics:{state:diagnostics.length?'recorded':'unavailable',items:diagnostics,reason:diagnostics.length?null:'NO_RECORDED_DIAGNOSTICS'},
    record: selected.record ? publicMetadata(normalizeDeliveryProjectionText(selected.record),true) : null };
}
const SUBTITLE_LINE_LIMIT=12;
function subtitleLineLimit(version){
  const snapshot=version.snapshot, ratio=snapshot?.targets?.find(target=>target.kind==='subtitle')?.ratio;
  const style=ratio&&ratio!=='9:16'?snapshot?.styles?.subtitleRatios?.[ratio]:snapshot?.styles?.subtitle;
  return Math.min(style?.maxCharsPerLine??SUBTITLE_LINE_LIMIT,SUBTITLE_LINE_LIMIT);
}
const EXECUTION_ACTIONS=['resumeGeneration','readPublication','reviseSubtitle','repair'];
function validateActionRequest(request,withOwnerEpoch=true) {
  const required=['action',...(withOwnerEpoch?['ownerEpoch']:[]),'workId','version'];
  if(request.action==='readPublication')required.push('platform','account');
  if(request.action==='reviseSubtitle')required.push('operationId','replacements');
  if(request.action==='repair')required.push('operationId');
  shape(request,required,request.action==='readPublication'?['intentId']:request.action==='repair'?['draftRefs','targets','outputDirectory','coverRevision','musicOnly',...(withOwnerEpoch?['recoveryOnly']:[])]:request.action==='reviseSubtitle'?['coverTitles','draftRefs','outputDirectory',...(withOwnerEpoch?['recoveryOnly']:[])]:request.action==='resumeGeneration'&&withOwnerEpoch?['coverFrame']:[]);
  if(request.coverFrame!==undefined) {
    shape(request.coverFrame,['sha256','seconds']);
    if(!HASH.test(request.coverFrame.sha256??'')||!Number.isFinite(request.coverFrame.seconds)||request.coverFrame.seconds<0)
      fail('COVER_FRAME_INVALID',400);
  }
  if(request.recoveryOnly!==undefined&&request.recoveryOnly!==true)fail('INVALID_REQUEST',400);
  if(request.outputDirectory!==undefined) {
    try {if(!isAbsolute(canonicalDeliveryPath(request.outputDirectory)))fail('INVALID_REQUEST',400);} catch {fail('INVALID_REQUEST',400);}
  }
  if(!text(request.workId)||!Number.isSafeInteger(request.version)||request.version<1)fail('INVALID_REQUEST',400);
  if(request.operationId!==undefined&&!text(request.operationId))fail('INVALID_REQUEST',400);
  if(request.action==='readPublication'&&(!text(request.platform,64)||!text(request.account,256)))fail('INVALID_REQUEST',400);
  if(request.intentId!==undefined&&!/^[0-9a-f]{64}$/.test(request.intentId))fail('INVALID_REQUEST',400);
  if(request.action==='reviseSubtitle') {
    if(request.coverTitles!==undefined) {
      shape(request.coverTitles,[],['title','subtitle']);
      if(!Object.keys(request.coverTitles).length||Object.values(request.coverTitles).some(v=>typeof v!=='string'||!v.trim()||[...v].length>4096||/[\u0000-\u0009\u000b-\u001f\u007f\ud800-\udfff]/u.test(v)))fail('INVALID_REQUEST',400);
    }
    if(request.draftRefs!==undefined) {
      if(!Array.isArray(request.draftRefs)||request.draftRefs.length!==1)fail('INVALID_REQUEST',400);
      const [ref]=request.draftRefs;shape(ref,['draftId','version']);
      if(!text(ref.draftId)||!Number.isSafeInteger(ref.version)||ref.version<1)fail('INVALID_REQUEST',400);
    }
    if(!Array.isArray(request.replacements)||!request.replacements.length&&!request.coverTitles&&!request.draftRefs||request.replacements.length>1000)fail('INVALID_REQUEST',400);
    const seen=new Set();
    const sentences=Object.hasOwn(request.replacements[0]??{},'endWordIndex');
    let last=-1;
    for(const replacement of request.replacements) {
      shape(replacement,sentences?['wordIndex','endWordIndex','text']:['wordIndex','text'],sentences?['split']:[]);
      if(!Number.isSafeInteger(replacement.wordIndex)||replacement.wordIndex<0||seen.has(replacement.wordIndex))fail('INVALID_REQUEST',400);
      if(sentences){
        if(replacement.wordIndex<=last||!Number.isSafeInteger(replacement.endWordIndex)||replacement.endWordIndex<replacement.wordIndex||
          typeof replacement.text!=='string'||[...replacement.text].length>SUBTITLE_LINE_LIMIT||replacement.text!==''&&!text(replacement.text,24)||
          /[\u0000-\u001f\u007f]/u.test(replacement.text))fail('INVALID_REQUEST',400);
        if(replacement.split!==undefined){
          // A split carries only the right-hand text and the source word the cut starts at. Whether that
          // boundary is real is decided by the parent's sealed segments, never by the request.
          // A split always repartitions exactly one sealed row, never a range across rows.
          if(replacement.endWordIndex!==replacement.wordIndex)fail('INVALID_REQUEST',400);
          shape(replacement.split,['rightText','sourceWordIndex']);
          if(typeof replacement.split.rightText!=='string'||!text(replacement.split.rightText,24)||
            [...replacement.split.rightText].length>SUBTITLE_LINE_LIMIT||/[\u0000-\u001f\u007f]/u.test(replacement.split.rightText)||
            !Number.isSafeInteger(replacement.split.sourceWordIndex)||replacement.split.sourceWordIndex<0)fail('INVALID_REQUEST',400);
        }
        last=replacement.endWordIndex;
      }else if(!text(replacement.text,1000))fail('INVALID_REQUEST',400);
      seen.add(replacement.wordIndex);
    }
  }
  if(request.action==='repair') {
    if(request.musicOnly!==undefined&&(request.musicOnly!==true||request.coverRevision!==undefined||request.targets!==undefined||request.draftRefs?.length!==1))fail('INVALID_REQUEST',400);
    if(request.coverRevision!==undefined){
      shape(request.coverRevision,[],['title','subtitle','frameSeconds','editedCover','platformCopy']);
      if(request.coverRevision.editedCover!==undefined){
        if(Object.keys(request.coverRevision).join()!=='editedCover'||request.targets?.length!==1||request.draftRefs?.length!==1)fail('INVALID_REQUEST',400);
        shape(request.coverRevision.editedCover,['imageReceiptId','projectReceiptId']);
        if(!Object.values(request.coverRevision.editedCover).every(v=>text(v,256)))fail('INVALID_REQUEST',400);
      }
      if(request.targets?.some(t=>t.kind!=='cover'))fail('INVALID_REQUEST',400);
      for(const key of ['title','subtitle']) {
        const value=request.coverRevision[key];
        if(value!==undefined&&(typeof value!=='string'||!value.trim()||[...value].length>4096||/[\u0000-\u0009\u000b-\u001f\u007f\ud800-\udfff]/u.test(value)))
          throw Object.assign(new VideoWorksError('INVALID_REQUEST',400),{field:'request.coverRevision.'+key,expected:'非空文本，最多4096个Unicode字符，只允许LF换行',
            received_type:value===null?'null':Array.isArray(value)?'array':typeof value==='number'?Number.isInteger(value)?'integer':'number':typeof value});
      }
      const seconds=request.coverRevision.frameSeconds;
      if(seconds!==undefined&&(!Number.isFinite(seconds)||seconds<0))
        throw Object.assign(new VideoWorksError('INVALID_REQUEST',400),{field:'request.coverRevision.frameSeconds',expected:'大于或等于 0 的有限秒数',
          received_type:seconds===null?'null':Array.isArray(seconds)?'array':typeof seconds==='number'?Number.isInteger(seconds)?'integer':'number':typeof seconds});
    }
    if(request.draftRefs!==undefined) {
      if(!Array.isArray(request.draftRefs)||request.draftRefs.length>20)fail('INVALID_REQUEST',400);
      for(const ref of request.draftRefs) {shape(ref,['draftId','version']);if(!text(ref.draftId)||!Number.isSafeInteger(ref.version)||ref.version<1)fail('INVALID_REQUEST',400);}
    }
    if(request.targets!==undefined) {
      if(!Array.isArray(request.targets)||!request.targets.length||request.targets.length>10)fail('INVALID_REQUEST',400);
      for(const target of request.targets) {
        shape(target,['kind'],target.kind==='cover'?['platform','orientation']:target.kind==='subtitle'?['ratio']:[]);
        if(target.kind==='subtitle'&&Object.hasOwn(target,'ratio')&&!SUBTITLE_RATIOS.includes(target.ratio))fail('INVALID_REQUEST',400);
        if(!['editing','subtitle','cover'].includes(target.kind)||(target.kind==='cover'&&(!text(target.platform,64)||!['vertical','horizontal'].includes(target.orientation))))fail('INVALID_REQUEST',400);
      }
    }
  }
}
function workOperations(work, stoppedVersions = null) {
  const rows=[];
  for(const version of work.versions) {
    const request=version.identities?.workActionRequest;
    if(version.kind!=='repair'||!object(request)||!['repair','reviseSubtitle'].includes(request.action)||
      request.workId!==work.workId||request.operationId!==version.operationId||request.version!==version.baseVersion||
      !Number.isSafeInteger(version.baseVersion)||version.baseVersion>=version.version||
      !work.versions.some(base=>base.version===version.baseVersion))continue;
    try {
      validateActionRequest(request,false);
      // A failed local subtitle render can be explicitly remade from its parent.
      // An uncertain commit has no terminal failed event and stays on its original ID.
      const lastFailure = version.diagnostics?.findLast(item => item.kind === 'failed');
      const failedLocalSubtitle = request.action === 'reviseSubtitle' && version.status === 'FAILED'
        && lastFailure?.code === 'RENDER_FAILED' && !version.receipt && !version.record
        && !version.partialMedia && !version.artifacts?.length && !version.publishing?.length;
      rows.push({operationId:version.operationId,baseVersion:version.baseVersion,resultVersion:version.version,
        status:version.status,requestDigest:version.requestDigest,request:json(request),outcome:workOutcome(work,version,stoppedVersions?.get(version.version)??null),
        ...(stoppedRender(version,stoppedVersions?.get(version.version)??null)?{failureCode:'RENDER_CANCELLED'}:
          failedLocalSubtitle ? {failureCode:'RENDER_FAILED'} : {})});
    } catch(error) {
      if(!(error instanceof VideoWorksError))throw error;
      // Old/incomplete bindings cannot authorize reconstruction of a retry.
    }
  }
  return rows;
}
// This is only ledger eligibility; the App also checks the original durable store.
function failedPreparation(version) {
  return version.kind==='generate'&&version.status==='FAILED'&&
    !version.preparation&&!version.preparationBinding&&!version.executionBinding&&!version.receipt&&!version.record&&
    !version.progress&&!version.partialMedia&&!version.artifacts?.length&&!version.publishing?.length&&
    version.diagnostics?.length>0&&version.diagnostics.every(item=>item.kind==='failed'&&item.code==='PREPARATION_FAILED');
}
function executionWorkspace(work, version) {
  return version?.identities?.executionCwd ?? work.cwd;
}
// A cover-only revision reuses the same final picture and subtitle timeline.
function inheritedDelivery(work,inherited,selected){
  if(!inherited)return [];
  const parent=inherited.version, receipt=parent.receipt;
  // Older partial cover repairs registered the new targets only. For file reads, carry
  // an untouched direct-parent target under its own receipt, never its publication binding.
  const targets=selected.identities?.workActionRequest?.targets;
  const ownReceipt=version=>version.receipt?.schema_version==='baishang-video-settings-render.v1'&&
    version.receipt.work_id===work.workId&&version.receipt.session_id===work.task.sessionId&&version.receipt.task_id===work.task.taskId&&
    version.receipt.version===version.version&&version.receipt.operation_id===version.operationId;
  const partial=selected.baseVersion===parent.version&&selected.receipt?.redo_of_version===parent.version&&ownReceipt(parent)&&ownReceipt(selected)&&
    !selected.snapshot.subtitleCoverPins&&!selected.snapshot.reusedCovers&&Array.isArray(targets)&&targets.length>0&&
    canonical(targets)===canonical(selected.snapshot.targets)&&targets.every(t=>t.kind==='cover');
  const retainedCover=item=>partial&&item.kind==='cover'&&item.platform&&item.orientation&&
    !targets.some(t=>t.platform===item.platform&&t.orientation===item.orientation)&&
    !selected.receipt.artifacts.some(a=>a.kind==='cover'&&a.platform===item.platform&&a.orientation===item.orientation)&&
    receipt.artifacts.filter(a=>a.kind==='cover'&&a.platform===item.platform&&a.orientation===item.orientation).length===1;
  return parent.artifacts.filter(artifact=>receipt?.artifacts?.some(item=>item.sha256===artifact.sha256&&
    (retainedCover(item)&&['image','cover'].includes(artifact.kind)||['subtitle','transcript','master'].includes(item.kind)||item.kind==='receipt'&&
      ['content-qc','technical-qc'].includes(item.role)||item.kind==='preview'&&item.role==='after-editing-video')&&
    deliveryArtifactPath(work.cwd,receipt.output_root,item.path)===artifact.path));
}
function deliveryArtifacts(work,version,stopped=null){
  const registered=version.artifacts.length?version.artifacts:work.legacy?version.record?.files??[]:[];
  const own=withoutUnacceptedFiles(registered,unacceptedRenderFiles(work,version,stopped));
  const inherited=version.status==='COMPLETED'?inheritedCoverVideo(work,version):null;
  const covers=version.status==='COMPLETED'?inheritedCopyCovers(work,version):[];
  return [...own,...(inherited?[inherited.artifact]:[]),...covers.flatMap(cover=>cover.projectArtifact?[cover.artifact,cover.projectArtifact]:[cover.artifact])];
}
function privateBound(work,selected) {
  const recovered=selected.receipt && work.versions.filter(v=>v.kind==='generate'&&v.version<selected.version&&
    v.postprocessRecovery?.state==='COMPLETED'&&v.postprocessRecovery.resultVersion===selected.version);
  const timeline=selected.status==='COMPLETED'?inheritedCoverVideo(work,selected):null;
  const covers=selected.status==='COMPLETED'?inheritedCopyCovers(work,selected):[];
  return structuredClone({task:work.task,cwd:executionWorkspace(work,selected),
    ...(recovered?.length===1?{recoveredGenerationVersion:recovered[0].version}:{}),
    ...(covers.length?{coverSourceVersion:selected.receipt?.artifacts.some(a=>a.kind==='cover')?selected.version:covers[0].version.version,
      inheritedEditorCovers:[...(selected.receipt?.artifacts??[]).filter(a=>a.kind==='cover').map(a=>({...a,path:resolve(selected.receipt.output_root,a.path)})),
        ...covers.map(({declared,pin})=>({...declared,path:pin.path}))]}:{}),
    ...(timeline?{subtitleSourceVersion:timeline.version.version}:{}),
    ...(selected.status==='FAILED'&&selected.kind==='repair'&&!selected.artifacts?.length&&!selected.partialMedia&&!selected.receipt
      &&selected.diagnostics?.length===1&&selected.diagnostics[0].kind==='failed'&&selected.diagnostics[0].code==='RENDER_TIMEOUT'
      &&selected.diagnostics[0].details?.stage==='ingest.memo'?{ingestMemoTimedOut:true}:{}),
    completedAt:selected.completedAt,latestVersion:work.versions.at(-1)?.version,
    publicationStates:publicationRows(work,selected).filter(row=>typeof row.status==='string').map(row=>({...row,state:row.status})),
    reservation:{workId:work.workId,displayId:work.displayId,version:selected.version,reservationId:selected.reservationId,
      operationId:selected.operationId,replayed:true,status:selected.status,...(failedPreparation(selected)?{preparationRetryable:true}:{}),...(selected.receipt?{receipt:selected.receipt}:{})},
    ...(selected.partialMedia?.failure?{failure:{status:selected.partialMedia.failure.status,code:selected.partialMedia.failure.code,stage:selected.partialMedia.failure.stage}}:{}),
    status:selected.status,artifacts:deliveryArtifacts(work,selected).map(file=>({...file,path:resolve(work.cwd,file.path)})),requestDigest:selected.requestDigest,identities:selected.identities??{},
    snapshot:selected.snapshot??null,receipt:selected.receipt??null,record:selected.record??null,postprocessRecovery:selected.postprocessRecovery??null,
    executionBinding:selected.executionBinding??null,preparation:selected.preparation??null,preparationBinding:selected.preparationBinding??null});
}
function grant(work, sessionId, enabled) {
  const old = work.grants[sessionId];
  if (old?.enabled === enabled) return;
  work.grants[sessionId] = { enabled, revision: (old?.revision ?? 0) + 1 };
}
const tokenless = record => {
  const copy = structuredClone(record);
  copy.files = (copy.files ?? []).map(({ token, ...file }) => ({ ...file, token: 'not-issued' }));
  return copy;
};

/** Host service; explicit bindings make the same implementation testable without an App. */
/**
 * Subtitle source a reader may state about one version, from that version's own sealed documents only.
 * @param finalSubtitles - verified final subtitle document of the version
 * @param transcripts - verified mapped transcript documents bound to that final subtitle document
 * @returns the stated counts and source codes, or null when the documents do not establish them
 */
export function subtitleSourceFacts(finalSubtitles, transcripts) {
  if (!object(finalSubtitles) || !Array.isArray(transcripts) || !transcripts.length || transcripts.length > 8) return null;
  const cues = finalSubtitles.cues;
  if (!Array.isArray(cues) || !cues.length || cues.length > 10000) return null;
  const code = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
  let facts = null;
  for (const transcript of transcripts) {
    if (!object(transcript) || !Array.isArray(transcript.authored_cues) || !transcript.authored_cues.length
      || transcript.authored_cues.length > 10000 || !code(transcript.provenance) || typeof transcript.asr_run !== 'boolean'
      || !code(transcript.asr_accuracy)) return null;
    const current = { authoredSegments: transcript.authored_cues.length, finalCues: cues.length,
      provenance: transcript.provenance, asrRun: transcript.asr_run, asrAccuracy: transcript.asr_accuracy };
    if (facts === null) facts = current;
    else if (canonical(facts) !== canonical(current)) return null;
  }
  return facts;
}

/**
 * Frame checks the original session actually read inside this work's own output roots.
 * @param events - original session events owned by this work's member
 * @param roots - absolute output roots this version may sample from
 * @param limit - maximum number of distinct samples
 * @returns the read frames in call order, each with its own attachment digest and read time
 */
const FRAME_COMMAND_TOOLS = new Set(['baishang_local_exec', 'bash', 'exec_command', 'run_command', 'terminal_exec']);
/**
 * Seconds and source file a frame sample's own extraction command proves.
 * Only a command that renders this sample's exact path from its own loop states anything.
 * @param events - original session events owned by this work's member
 * @param samples - frame samples already read by the session
 * @returns the same samples, each with seconds and sourceFile when its command proves them
 */
export function frameExtractionFacts(events, samples, media = {}) {
  if (!Array.isArray(events) || !Array.isArray(samples) || !samples.length) return samples ?? [];
  const facts = new Map(), calls = new Map();
  for (const event of events) {
    const data = event?.data;
    if (event?.type === 'tool/call' && typeof data?.arguments === 'string' && FRAME_COMMAND_TOOLS.has(data.name)
      && Number.isSafeInteger(event.seq) && typeof data.callId === 'string') {
      if (!calls.has(data.callId)) calls.set(data.callId, { arguments: data.arguments, turn: data.turn, step: data.step, seq: event.seq });
      continue;
    }
    if (event?.type !== 'tool/result' || data?.error || data?.message?.isError || data?.message?.source?.kind !== 'tool') continue;
    const message = data.message, call = calls.get(message.source?.callId);
    if (!call || message.toolCallId !== message.source?.callId || call.turn !== data.turn || call.step !== data.step
      || call.seq >= event.seq || !Number.isSafeInteger(event.seq)) continue;
    const block = Array.isArray(message.content) ? message.content.find(item => item?.type === 'text') : null;
    let outcome = null;
    try { outcome = JSON.parse(block?.text ?? ''); } catch { continue; }
    // Only a command whose own result reports completion states anything about the frames it wrote.
    if (!object(outcome) || outcome.status !== 'COMPLETED' || outcome.exit_code !== 0) continue;
    let command = call.arguments;
    try { const parsed = JSON.parse(call.arguments); if (typeof parsed?.command === 'string') command = parsed.command; } catch { /* raw command text */ }
    if (!command.includes('-ss') || !command.includes('-frames')) continue;
    const variables = new Map([...command.matchAll(/(\w+)="([^"]+)"/g)].map(match => [match[1], match[2]]));
    const resolve = value => value.replace(/\$\{(\w+)\}|\$(\w+)/g, (whole, braced, plain) => variables.get(braced ?? plain) ?? whole);
    const loop = /for\s+(\w+)\s+in\s+([0-9][0-9. ]*);\s*do/.exec(command);
    // One ffmpeg invocation binds its own -ss seconds, -i media and -y frame file.
    for (const match of command.matchAll(/-ss\s+(\S+)\s+-i\s+"?([^"\s]+)"?[\s\S]*?-y\s+"?([^"\s]+)"?/g)) {
      const secondsText = match[1], inputPath = resolve(match[2]), outputTemplate = resolve(match[3]);
      if (!isAbsolute(inputPath) || !isAbsolute(outputTemplate)) continue;
      const loopVar = loop?.[1];
      const times = loopVar && (secondsText === '$' + loopVar || secondsText === '${' + loopVar + '}')
        ? loop[2].trim().split(/\s+/).map(Number).filter(Number.isFinite)
        : /^[0-9]+(?:\.[0-9]+)?$/.test(secondsText) ? [Number(secondsText)] : [];
      for (const seconds of times) {
        const rendered = loopVar
          ? outputTemplate.split('${' + loopVar + '}').join(String(seconds)).split('$' + loopVar).join(String(seconds))
          : outputTemplate;
        facts.set(rendered, { seconds, inputPath, provenSeq: event.seq });
      }
    }
  }
  const finalPath = typeof media.finalPath === 'string' && isAbsolute(media.finalPath) ? media.finalPath : null;
  const sourcePaths = Array.isArray(media.sourcePaths) ? media.sourcePaths.filter(value => typeof value === 'string' && isAbsolute(value)) : [];
  const sourceSha256 = typeof media.sourceSha256 === 'string' && HASH.test(media.sourceSha256) ? media.sourceSha256 : null;
  const digests = media.digests !== null && typeof media.digests === 'object' ? media.digests : null;
  return samples.map(sample => {
    const fact = typeof sample?.path === 'string' ? facts.get(sample.path) : undefined;
    // The frame must have been read after the command that wrote it reported completion.
    if (!fact || !Number.isSafeInteger(sample?.seq) || sample.seq <= fact.provenSeq) return sample;
    // Attribution is exact: this version's resolved final video, or a path proven to be this work's own source
    // (its registered path, or content whose digest equals the registered source digest). Nothing else is attributed.
    const mediaKind = finalPath !== null && fact.inputPath === finalPath ? 'final'
      : sourcePaths.includes(fact.inputPath) || (sourceSha256 !== null && digests !== null && digests[fact.inputPath] === sourceSha256) ? 'source' : null;
    return { ...sample, seconds: fact.seconds, sourceFile: basename(fact.inputPath), inputPath: fact.inputPath, ...(mediaKind ? { mediaKind } : {}) };
  });
}
export function sessionFrameSamples(events, roots, limit = 8) {
  if (!Array.isArray(events) || !Array.isArray(roots) || !roots.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 32) return [];
  const within = (root, path) => { const rel = relative(root, path); return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel); };
  const calls = new Map(), samples = [], seen = new Set();
  for (const event of events) {
    const data = event?.data;
    if (event?.type === 'tool/call' && data?.name === 'read_image' && typeof data.arguments === 'string') {
      let args; try { args = JSON.parse(data.arguments); } catch { continue; }
      const path = args?.file_path;
      if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || !roots.some(root => within(root, path))) continue;
      if (typeof data.callId !== 'string' || !Number.isSafeInteger(event.seq) || !Number.isSafeInteger(event.time)) continue;
      calls.set(data.callId, { path, turn: data.turn, step: data.step, seq: event.seq, time: event.time });
      continue;
    }
    if (event?.type !== 'tool/result' || data?.error || data?.message?.isError || data?.message?.source?.kind !== 'tool') continue;
    const message = data.message, call = calls.get(message.source.callId);
    if (!call || call.turn !== data.turn || call.step !== data.step || call.seq >= event.seq || message.toolCallId !== message.source.callId) continue;
    const image = (Array.isArray(message.content) ? message.content : []).find(block => block?.type === 'image');
    const digest = typeof image?.attachment?.attachmentId === 'string' ? image.attachment.attachmentId.replace(/^sha256:/, '') : null;
    if (!digest || !HASH.test(digest) || seen.has(digest)) continue;
    seen.add(digest);
    samples.push({ file: basename(call.path), path: call.path, sha256: digest, observedAt: new Date(call.time).toISOString(), seq: call.seq });
    if (samples.length >= limit) break;
  }
  return samples;
}
export function createVideoWorks({ getBindings, sessionQuery, sessionQueryRegistration, sessionInstance, readRecoverySession, captureGenerationDelivery, onGenerationDelivered, getGenerationService, getGenerationServiceRegistration, getPostprocessService, recoverCardPresentation, registry, workspaceRoot, publishReceiptRoot, pathPolicy = createDeliveryPathPolicy({workspaceRoot}), now = Date.now } = {}) {
  const {resolveDeliveryFile, sha256File} = createDeliveryFileAccess(pathPolicy);
  const generationFiles = createDeliveryFileAccess(pathPolicy,true);
  if (typeof getBindings !== 'function') throw new TypeError('videoWorks requires getBindings');
  if (workspaceRoot !== undefined && (typeof workspaceRoot !== 'string' || !isAbsolute(workspaceRoot) || resolve(workspaceRoot) !== workspaceRoot || workspaceRoot.includes('\0'))) throw new TypeError('videoWorks workspaceRoot must be canonical');
  const listeners = new Set();
  const historyProjection=createDeliveryHistoryProjection();
  // Publication byte proofs already earned for one binding. A later read keeps the proof while
  // every leaf identity is unchanged and re-hashes only a leaf whose identity moved.
  const publicationProofs=new Map();
  const pendingSubtitleProofs=new Map();
  let historyScope;
  const grantChanges = new Map();
  const registrations = new WeakMap(), durableAuthorities = new WeakMap();
  const activeGenerationPostprocess = new Set();
  const activeTechnicalQc = new Set();
  const captureDurableDelivery = createDurableWorkDelivery({captureDelivery:captureGenerationDelivery,workspaceRoot,pathPolicy});
  let closed = false;
  function capture(caller, signal, generation = false, includeTaskContext = true) {
    signal?.throwIfAborted();
    const bindings = getBindings();
    let captured;
    try { captured=(generation ? bindings?.captureGenerationOwner ?? bindings?.captureOwner : bindings?.captureOwner)?.call(bindings); } catch { fail('MEMBERSHIP_LOGIN_REQUIRED',403); }
    if (closed || !captured || !text(captured.accountOwner?.memberId) || !text(captured.accountOwner?.platformOrigin) ||
        typeof captured.assertCurrent !== 'function' || !isAbsolute(bindings.root ?? '')) fail('MEMBERSHIP_LOGIN_REQUIRED', 403);
    const ownerKey = digest(captured.accountOwner), ownerEpoch = captured.ownerEpoch ?? captured.generation;
    if (!text(ownerEpoch) || (caller !== undefined && (!object(caller) || !text(caller.sessionId)))) fail('INVALID_AUTHORITY', 403);
    const check = () => { signal?.throwIfAborted(); if (closed || (generation ? getBindings()?.root !== bindings.root : getBindings() !== bindings)) fail('MEMBER_CHANGED', 403);
      try {captured.assertCurrent();}catch {fail('MEMBER_CHANGED',403);} };
    const session = (sessionId, withTaskContext = includeTaskContext) => {
      check();
      let value;
      try {value=bindings.session(sessionId,withTaskContext);}catch {fail('SESSION_NOT_OWNED',403);}
      if (!value || value.id !== sessionId || !sameOwner(value.accountOwner, captured.accountOwner) || !isAbsolute(value.cwd ?? '')) fail('SESSION_NOT_OWNED', 403);
      check();
      return value;
    };
    if (caller) session(caller.sessionId);
    check();
    return { bindings, captured, ownerKey, ownerEpoch, caller, signal, check, session, generation, publications: new Map(),
      store: new VideoWorkStore(join(bindings.root, 'video-works')) };
  }
  const deliveryQueues=new Map();
  function deliveryQueueFor(auth) {
    const accountKey=auth.ownerKey;
    if(deliveryQueues.has(accountKey))return deliveryQueues.get(accountKey);
    const taskControl=new Proxy({}, {get(_target,method){
      if(!['resolveOriginalTask','readOriginalOrder','requestContinue'].includes(method))return undefined;
      return (request,options)=>getBindings()?.deliveryTaskControl?.(method,request,options);
    }});
    const cardWriter=createCardWriter({
      readVersion:fill=>readDeliveryCard({accountKey,taskId:fill.key.taskId,workId:fill.workId,version:fill.key.version}),
      commit:(input,{signal,fill}={})=>recoverDeliveryCard({...input,accountKey:fill.key.accountKey,taskId:fill.key.taskId},{signal}),
    });
    const queue=createDeliveryCheckQueue({root:join(auth.bindings.root,'video-works'),accountKey,taskControl,cardWriter,pathPolicy,
      readCard:readDeliveryCard,listPending:()=>listPendingDeliveryCards({accountKey}),
      verifyFile:async({path,cwd,sha256,kind='data',label='交付文件'},{signal}={})=>{
        const entry=await resolveDeliveryFile(cwd??auth.bindings.root,path,kind,label);signal?.throwIfAborted();
        if(sha256!==undefined&&await sha256File(entry.realPath)!==sha256)fail('DELIVERY_FILE_HASH_MISMATCH');
        signal?.throwIfAborted();return entry;
      }});
    deliveryQueues.set(accountKey,queue);return queue;
  }
  async function sweepDeliveryChecks() {
    const auth=capture(undefined,undefined,true),queue=deliveryQueueFor(auth);
    await queue.sweep();return {mode:await queue.getMode(),items:await queue.needsAction()};
  }
  async function queueDeliveryTrigger(auth,trigger) {
    // Event recovery requires the Host resolver. Older embedded consumers without it keep their original direct path.
    if(typeof getBindings()?.deliveryTaskControl!=='function')return;
    try {await deliveryQueueFor(auth).enqueue({...trigger,at:new Date(now()).toISOString()});}
    catch(error) {
      // Event delivery must not invalidate an already committed media result. Keep the bounded cause on its own version.
      if(!trigger.workId||!Number.isSafeInteger(trigger.version))return;
      try {await auth.store.update(auth.ownerKey,auth.check,state=>{
        const version=state.works[trigger.workId]?.versions.find(item=>item.version===trigger.version);
        if(!version)return;
        version.diagnostics??=[];version.diagnostics.push({eventId:'delivery-trigger-'+digest([trigger,error.code??'DELIVERY_TRIGGER_FAILED']),
          at:new Date(now()).toISOString(),kind:'diagnostic',category:'execution',code:'DELIVERY_TRIGGER_FAILED',details:{cause:code(error.code)??'DELIVERY_TRIGGER_FAILED'}});
        version.diagnostics=version.diagnostics.slice(-100);
      });} catch { /* The original ledger's own failure remains authoritative. */ }
    }
  }
  // Read-only access from the original owned conversation can retain immutable
  // artifact roots after its live cwd changes. This grants no execution authority.
  function historicalWorkspaceRead(work, auth) {
    return auth.workspaceRead === true && !work.legacy && work.versions.length > 0
      && work.versions.every(version => ['make','repair'].includes(version.kind))
      && (!auth.caller || auth.caller.sessionId === work.task.sessionId);
  }
  function originalLocalConversation(work,auth) {
    return !work.legacy&&work.versions.every(v=>['make','repair'].includes(v.kind))
      &&(!auth.caller||auth.caller.sessionId===work.task.sessionId);
  }
  function registeredWorkspace(work,auth,cwd) {
    return originalLocalConversation(work,auth)&&work.versions.some(v=>v.identities?.executionCwd===cwd);
  }
  function authorize(work, auth) {
    auth.check();
    if (auth.caller) {
      const own = auth.session(auth.caller.sessionId);
      if (!work.grants[auth.caller.sessionId]?.enabled || own.cwd !== work.cwd && !historicalWorkspaceRead(work,auth) && !registeredWorkspace(work,auth,own.cwd) && auth.workspaceRevisionWorkId!==work.workId) fail('WORK_NOT_GRANTED', 403);
    }
  }
  function query() {
    const result = typeof sessionQuery === 'function' ? sessionQuery() : sessionQuery;
    if (!result?.listSessions || !result?.readSession) fail('HISTORY_UNAVAILABLE', 503);
    return result;
  }
  // Historical detail observes the exact owned source; execution keeps the live-only binding.
  function readOnlySourceAuthority(auth, work, version) {
    return readOnlySessionAuthority(auth, work.task.sessionId, executionWorkspace(work, version), historicalWorkspaceRead(work, auth));
  }
  async function readOnlySessionAuthority(auth, sessionId, originalCwd, retainOriginalCwd = false) {
    const source = query();
    const sourceIdentity = source[Symbol.for('cordis.original')] ?? source;
    const sourceRegistration = sessionQueryRegistration?.();
    let loaded, headerPin, sourceCwd;
    const check = () => {
      auth.check();
      const current = query();
      if ((current[Symbol.for('cordis.original')] ?? current) !== sourceIdentity ||
          sessionQueryRegistration?.() !== sourceRegistration) fail('SOURCE_CHANGED');
      let live;
      try { live = auth.bindings.session(sessionId,false); } catch { fail('SESSION_NOT_OWNED', 403); }
      if (live) {
        const current=auth.session(sessionId,false);
        if(resolve(current.cwd)!==current.cwd || current.cwd!==originalCwd&&!retainOriginalCwd
          || sourceCwd!==undefined&&sourceCwd!==current.cwd)fail('WORKSPACE_CHANGED',403);
        sourceCwd??=current.cwd;
      }
      if (loaded && digest(loaded.session) !== headerPin) fail('SOURCE_CHANGED');
    };
    const assertCurrent = async () => {
      check();
      let current;
      if(typeof source.observeSession==='function'){
        const observed=await source.observeSession(sessionId,{signal:auth.signal,projectionMode:'none'});
        try{current={session:structuredClone(observed.header)};}finally{observed[Symbol.dispose]();}
      }else current=await source.readSession(sessionId);
      check();
      const header = current?.session;
      if (!header || header.id !== sessionId || !sameOwner(header.accountOwner, auth.captured.accountOwner)) fail('SESSION_NOT_OWNED', 403);
      if (!isAbsolute(header.cwd ?? '') || resolve(header.cwd) !== header.cwd || header.cwd !== originalCwd&&!retainOriginalCwd
        || sourceCwd!==undefined&&sourceCwd!==header.cwd) fail('WORKSPACE_CHANGED', 403);
      sourceCwd??=header.cwd;
      const pin = digest(header);
      if (headerPin !== undefined && pin !== headerPin) fail('SOURCE_CHANGED');
      loaded = current; headerPin = pin; check();
    };
    await assertCurrent();
    return { check, assertCurrent, auth: { ...auth, check, session(id) {
      if (id !== sessionId) return auth.session(id);
      check();
      // Resolve historical relative paths against the ledger's original cwd.
      // The real source header and its current cwd remain pinned above.
      return retainOriginalCwd?{...loaded.session,cwd:originalCwd}:loaded.session;
    } } };
  }
  // File authority only: the persisted work cwd remains its source conversation.
  // The fixed Host root is never read from a report, tool argument or stored work.
  async function arkDeliveryAuthority(auth, header, taskId, version, recovery) {
    if (!workspaceRoot || header.cwd === workspaceRoot) return null;
    const headerPin=digest(header), outputRoot=join(workspaceRoot,'media-output');
    let sourceHeaderPin;
    const check=()=>{
      auth.check();
      const current=auth.session(header.id);
      if(digest(header)!==headerPin||current.cwd!==header.cwd||!sameOwner(header.accountOwner,auth.captured.accountOwner))fail('WORKSPACE_CHANGED',403);
    };
    async function binding() {
      check();
      const loaded=await (recovery?.readSession?recovery.readSession():query().readSession(header.id));check();
      if(loaded.session.id!==header.id||loaded.session.cwd!==header.cwd||!sameOwner(loaded.session.accountOwner,auth.captured.accountOwner)||
        !Array.isArray(loaded.events)||!Number.isSafeInteger(loaded.inheritedEventCount)||loaded.inheritedEventCount<0)fail('SOURCE_CHANGED');
      const nextHeaderPin=digest(loaded.session);
      if(sourceHeaderPin!==undefined&&sourceHeaderPin!==nextHeaderPin)fail('SOURCE_CHANGED');
      sourceHeaderPin=nextHeaderPin;
      const events=loaded.events.filter(e=>Number.isSafeInteger(e.seq)&&e.seq>=loaded.inheritedEventCount), receipts=[];
      for(const event of events) {
        let content;
        if(event.type==='tool/ptc-dispatch') {
          const value=event.data;
          if(value?.name!=='ark_generation_prepare'||value.isError===true||value.error!==undefined||
            !events.some(start=>start.type==='tool/ptc-dispatch-start'&&start.seq<event.seq&&start.data?.name===value.name&&start.data?.subCallId===value.subCallId&&start.data?.rootCallId===value.rootCallId)||
            !events.some(call=>call.type==='tool/call'&&call.seq<event.seq&&call.data?.name==='run_code'&&call.data?.callId===value.rootCallId))continue;
          content=value.content;
        } else {
          if(event.type!=='tool/result')continue;
          const message=event.data?.message, block=message?.content?.[0], callId=message?.source?.callId;
          const call=events.findLast(candidate=>candidate.type==='tool/call'&&candidate.seq<event.seq&&candidate.data?.callId===callId);
          if(message?.source?.kind!=='tool'||typeof callId!=='string'||!callId||message.isError===true||event.data?.error!==undefined||
            call?.data?.name!=='ark_generation_prepare'||call.data.turn!==event.data.turn||call.data.step!==event.data.step)continue;
          // Match the current Host producer explicitly, retaining the legacy result envelope.
          if(message.role==='tool') {
            if(message.toolCallId!==callId||message.isError!==false||
              (event.sourceEventSeqs!==undefined&&(!Array.isArray(event.sourceEventSeqs)||event.sourceEventSeqs.length!==1||event.sourceEventSeqs[0]!==call.seq)))continue;
            content=message.content;
          } else {
            if(message.role!=='user'||block?.isError===true||block?.type!=='tool-result'||block.toolCallId!==callId)continue;
            content=block.content;
          }
        }
        let receipt;try{receipt=JSON.parse(content?.[0]?.text);}catch{continue;}
        if(receipt?.status!=='PREPARED_OFFLINE'||receipt.task_id!==taskId||version!==undefined&&receipt.version!=='V'+version||
          receipt.task_source?.session_id!==header.id||!HASH.test(receipt.job_sha256??'')||!HASH.test(receipt.job_digest??''))continue;
        const human=events.find(e=>e.type==='user/message'&&e.seq<event.seq&&e.data?.id===receipt.task_source.human_message_id&&e.data.role==='user'&&e.data.source?.kind==='user');
        if(!human||digest({source:human.data.source,content:human.data.content})!==receipt.task_source.content_sha256)continue;
        if(!receipts.some(r=>digest(r)===digest(receipt)))receipts.push(receipt);
      }
      if(!receipts.length)return null;
      if(receipts.length!==1)fail('ARK_DELIVERY_BINDING_AMBIGUOUS',403);
      const receipt=receipts[0];
      if(await realpath(workspaceRoot)!==workspaceRoot)fail('WORKSPACE_CHANGED',403);check();
      const jobFile=await resolveDeliveryFile(workspaceRoot,receipt.job_path,'data','Ark任务');check();
      const handle=await open(jobFile.realPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
      let job;
      try {
        const stat=await handle.stat();check();
        if(!stat.isFile()||stat.nlink!==1||stat.size>2*1024*1024)fail('ARK_DELIVERY_BINDING_INVALID',403);
        const bytes=await handle.readFile();check();
        if(bytes.length!==stat.size||createHash('sha256').update(bytes).digest('hex')!==receipt.job_sha256)fail('ARK_DELIVERY_BINDING_CHANGED',403);
        try{job=JSON.parse(bytes.toString('utf8'));}catch{fail('ARK_DELIVERY_BINDING_INVALID',403);}
      } finally {await handle.close();}
      if(digest(job)!==receipt.job_digest||job.job_id!==taskId||job.version!==receipt.version||typeof job.output_dir!=='string')fail('ARK_DELIVERY_BINDING_CHANGED',403);
      const output=resolve(dirname(jobFile.realPath),job.output_dir);
      if(typeof receipt.output_dir!=='string'||isAbsolute(receipt.output_dir)||relative(workspaceRoot,output)!==receipt.output_dir||dirname(output)!==outputRoot||!/^run-[A-Za-z0-9]+$/.test(basename(output)))fail('ARK_DELIVERY_OUTPUT_INVALID',403);
      const runs=createHostRuns(outputRoot);
      runs.assertOwned(dirname(jobFile.realPath),{finished:true});
      let missingStopMarker=false;
      if(!recovery?.snapshot) {
        if(recovery?.copySource) {
          try {lstatSync(join(outputRoot,'.finished-'+basename(output)+'.json'));}
          catch(error) {if(error.code!=='ENOENT')throw error;missingStopMarker=true;}
        }
        if(!missingStopMarker)runs.assertOwned(output,{allowFinished:true});
      }
      check();return {receipt,output,runs,missingStopMarker};
    }
    const initial=await binding();if(!initial)return null;
    const pin=digest(initial.receipt);
    function snapshotRun() {
      const snapshot=recovery.snapshot,run=snapshot.run;
      const root=lstatSync(outputRoot,{bigint:true}),path=resolve(workspaceRoot,run.path),info=lstatSync(path,{bigint:true});
      if(dirname(path)!==outputRoot||String(root.dev)!==run.rootDev||String(root.ino)!==run.rootIno||
        String(info.dev)!==run.dev||String(info.ino)!==run.ino||path===initial.output)fail('GENERATION_SNAPSHOT_CHANGED');
      initial.runs.assertOwned(path,{finished:true});
      return path;
    }
    return {workspaceRoot,outputRoot,sourceOutputDir:initial.output,missingStopMarker:initial.missingStopMarker,check,async assertCurrent(){
      const current=await binding();
      if(!current||digest(current.receipt)!==pin||current.output!==initial.output||current.missingStopMarker!==initial.missingStopMarker)fail('ARK_DELIVERY_BINDING_CHANGED',403);
      if(recovery?.snapshot)snapshotRun();
      check();
    },assertFiles(files){
      check();
      if(initial.missingStopMarker)fail('GENERATION_SOURCE_COPY_ONLY');
      const output=recovery?.snapshot?snapshotRun():initial.output;
      if(!recovery?.snapshot)initial.runs.assertOwned(output,{finished:true});
      for(const file of files) {
        if(typeof file.path!=='string'||isAbsolute(file.path)||relative(workspaceRoot,resolve(workspaceRoot,file.path))!==file.path||!HASH.test(file.sha256??''))fail('ARK_DELIVERY_OUTPUT_INVALID',403);
        const rel=relative(output,resolve(workspaceRoot,file.path));
        if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))fail('ARK_DELIVERY_OUTPUT_INVALID',403);
        const stat=lstatSync(resolve(workspaceRoot,file.path));
        if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)fail('ARK_DELIVERY_OUTPUT_INVALID',403);
        if(recovery?.snapshot&&!recovery.snapshot.files.some(item=>item.path===file.path&&item.sha256===file.sha256&&item.size===stat.size))fail('GENERATION_SNAPSHOT_CHANGED');
      }
    }};
  }
  async function artifactAuthority(work,version,auth,recovery) {
    if(version?.durableGeneration) {
      let managed=durableAuthorities.get(auth);
      if(!managed||managed.binding.durableJobId!==version.durableGeneration.durableJobId) {
        managed=await captureDurableDelivery(version.durableGeneration.durableJobId,auth);auth.check();
        durableAuthorities.set(auth,managed);
      }
      managed.assertWork(work,version);
      await managed.assertCurrent();auth.check();
      return managed;
    }
    const ark=version?.kind==='generate'||version?.record?.production?.tool?.startsWith('ark_generation_')||version?.record?.schema_version==='baishang-delivery-tool-payload.v1';
    if(!ark)return null;
    const snapshot=checkedGenerationSnapshot(work,version);
    if(snapshot&&snapshot.state!=='ready'&&!recovery?.copySource)fail('GENERATION_SNAPSHOT_UNKNOWN');
    if(snapshot?.state==='ready') {
      const header=auth.session(work.task.sessionId);
      if(header.cwd!==work.cwd)fail('WORKSPACE_CHANGED');
      let loaded,prefix;
      const guarded={...auth,check(){auth.check();if(loaded)void loaded.header;}};
      const readSession=async()=>{
        if(typeof readRecoverySession!=='function')fail('RECOVERY_UNAVAILABLE');
        const current=await readRecoverySession(work.task.sessionId,{signal:auth.signal,check:auth.check});
        const evidence=matchGenerationCompletion(work,version,auth,current),binding=version.executionBinding;
        if(!evidence||!binding)fail('GENERATION_SNAPSHOT_CHANGED');
        const {match}=evidence,{exec,value,event}=match;
        const artifacts=[{path:value.video.path,sha256:value.video.sha256,kind:'video'},
          ...(HASH.test(value.last_frame?.sha256??'')?[{path:value.last_frame.path,sha256:value.last_frame.sha256,kind:'image'}]:[])];
        if(event.seq!==snapshot.source.resultSeq||exec.callId!==snapshot.source.callId||
          snapshot.source.eventId!=='tool-'+digest([work.task.sessionId,exec.callId,exec.name,value])||
          exec.arguments.jobPath!==binding.jobPath||exec.arguments.approvalPath!==binding.approvalPath||
          value.job_id!==binding.jobId||value.job_digest!==binding.jobDigest||value.task_id!==binding.taskId||
          value.approval_id!==binding.approvalId||value.approval_digest!==binding.approvalSha256||
          prefix!==undefined&&prefix!==evidence.prefix)fail('GENERATION_SNAPSHOT_CHANGED');
        snapshotArtifacts(snapshot,artifacts,snapshot.source.eventId,exec,value);
        loaded=current;prefix=evidence.prefix;guarded.check();
        return {session:loaded.header,events:loaded.events,inheritedEventCount:loaded.inheritedEventCount};
      };
      const managed=await arkDeliveryAuthority(guarded,header,work.task.taskId,version.version,{snapshot,readSession});
      if(!managed)fail('GENERATION_SNAPSHOT_CHANGED');
      return managed;
    }
    return arkDeliveryAuthority(auth,auth.session(work.task.sessionId),work.task.taskId,work.legacy?undefined:version.version,recovery);
  }
  async function prepareColdLocalRepair(work,version,auth,state,activate) {
    if(auth.caller||work.legacy||!['make','repair'].includes(version?.kind)||
      typeof auth.bindings.prepareLocalRevisionSession!=='function'||typeof auth.bindings.executeWorkAction!=='function')return false;
    const candidate=auth.bindings.workActionCapabilities?.(privateBound(work,version),recoverableSourceFrame(work,version,state));
    if(!candidate?.some(row=>row.action==='repair'&&row.enabled===true))return false;
    const ready=await auth.bindings.prepareLocalRevisionSession({sessionId:work.task.sessionId,cwd:executionWorkspace(work,version)},auth.captured,auth.signal,activate);
    auth.check();return ready===true;
  }
  // A version whose ledger never recorded its stop is proven only by its own run root. This
  // read-only derivation feeds the card projection; no ingest, registration or capability guard reads it.
  // The Host stop of this very operation, or null when no binding can prove one. Only an unavailable
  // stop source degrades to "unverified"; authority and binding failures still fail the read.
  const STOP_EVIDENCE_UNAVAILABLE = new Set(['TASK_REPORT_UNAVAILABLE', 'TASK_CONTROL_UNAVAILABLE']);
  async function operationStopEvidence(auth, read, work, version) {
    if (typeof read !== 'function' || typeof version.operationId !== 'string' || !version.operationId) return null;
    if (auth.bindings.readOperationStop !== read) fail('TASK_CONTROL_SERVICE_CHANGED', 409);
    try {
      const value = await read({ sessionId: work.task.sessionId, taskId: work.task.taskId, operationId: version.operationId },
        { captured: auth.captured, caller: auth.caller, signal: auth.signal, assertCurrent: () => auth.check() });
      auth.check();
      return value ?? null;
    } catch (error) {
      auth.check();
      if (!STOP_EVIDENCE_UNAVAILABLE.has(error?.code)) throw error;
      return null;
    }
  }
  async function readStoppedVersions(work, auth) {
    const stopped = new Map();
    if (!work.legacy) {
      const recordsRoot = join(auth.bindings.root, 'members', auth.ownerKey, 'writer-records');
      const readOperationStop = auth.bindings.readOperationStop;
      // Every failed version of this work reads the same media-output run roots. The scan is shared
      // so the directory is traversed once per request; each version keeps its own proofs.
      const scan = new Map();
      for (const version of work.versions) {
        if (version.receipt || version.partialMedia || version.status === 'COMPLETED') continue;
        const hostStop = await operationStopEvidence(auth, readOperationStop, work, version);
        const evidence = await readStoppedRenderEvidence(work, version, auth.ownerKey, { recordsRoot, hostStop, scan });
        if (evidence) stopped.set(version.version, evidence);
      }
    }
    auth.check();
    return stopped;
  }
  function actions(work,version,auth,available,state,coldLocalRepair=false) {
    let active=false;
    if(available)try {active=auth.session(work.task.sessionId).cwd===executionWorkspace(work,version);}catch(error) {if(error.code!=='SESSION_NOT_OWNED')throw error;}
    const bound=privateBound(work,version);
    const declared=typeof auth.bindings.workActionCapabilities==='function'?auth.bindings.workActionCapabilities(bound,recoverableSourceFrame(work,version,state)):[];
    if(!Array.isArray(declared))fail('ACTION_CAPABILITIES_INVALID');
    return EXECUTION_ACTIONS.map(action=>{
      const candidate=declared.find(row=>row.action===action);
      const evidence=action==='resumeGeneration'?Boolean(version.executionBinding||version.preparationBinding?.durableJobId):
        action==='readPublication'?Array.isArray(version.identities?.publications)&&version.identities.publications.length>0:true;
      const sourceAvailable=active||action==='resumeGeneration'&&version.kind==='generate'||action==='repair'&&coldLocalRepair;
      const enabled=!work.legacy&&sourceAvailable&&evidence&&candidate?.enabled===true&&typeof auth.bindings.executeWorkAction==='function';
      const reason=enabled?null:!sourceAvailable?'SOURCE_SESSION_UNAVAILABLE':!evidence?'EXECUTION_BINDING_UNAVAILABLE':
        text(candidate?.reason,200)?candidate.reason:'CONSUMER_NOT_CONNECTED';
      return {action,enabled,reason,...(reason==='LOCAL_RENDER_BINDING_UNAVAILABLE'&&candidate?.missingBinding?{missingBinding:candidate.missingBinding}:{})};
    });
  }
  const HISTORY_FATAL_CODES = new Set(['SOURCE_CHANGED','MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','OWNER_MISMATCH','SESSION_NOT_OWNED','INVALID_AUTHORITY','HISTORY_UNAVAILABLE']);
  // A read that admitted an authority ends when that authority changed underneath it. These codes
  // terminate the delivery instead of becoming a proofread reason on a card that keeps echoing.
  const DELIVERY_FATAL_CODES = new Set(['MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','WORK_NOT_GRANTED','SESSION_NOT_OWNED','OWNER_MISMATCH','INVALID_AUTHORITY','SOURCE_CHANGED','WORKSPACE_CHANGED']);
  /** Classify one unreadable historical Session without retaining message text or credentials. */
  function historyFailure(error,sessionId){
    if(error?.name==='AbortError')return undefined;
    const candidate=typeof error?.code==='string'?error.code:typeof error?.message==='string'?error.message:'HISTORY_READ_FAILED';
    const code=/^[A-Z][A-Z0-9_]{1,99}$/.test(candidate)?candidate:'HISTORY_READ_FAILED';
    if(HISTORY_FATAL_CODES.has(code))return undefined;
    const category=/FORMAT|DECODE|SCHEMA/.test(code)?'format':/PERMISSION|DENIED|UNAUTHORIZED/.test(code)?'permission':/OWNER/.test(code)?'owner':/NOT_FOUND|MISSING|UNAVAILABLE/.test(code)?'missing':'runtime';
    return {sessionId,code,category};
  }
  async function all(auth,{bounded=false}={}) {
    const state = await auth.store.read(auth.ownerKey, auth.check), works = new Map(Object.entries(state.works)), available = new Set();
    for(const work of works.values())if(work.legacy)for(const version of work.versions)version.versionKnown=legacyVersionKnown(version);
    const registeredTasks=new Set([...works.values()].filter(w=>!w.legacy).map(w=>canonical(w.task)));
    const source = query(),sourceIdentity=serviceIdentity(source),registration=sessionQueryRegistration?.();
    if(!historyScope||historyScope.ownerKey!==auth.ownerKey||historyScope.ownerEpoch!==auth.ownerEpoch||
      historyScope.bindings!==auth.bindings||historyScope.source!==sourceIdentity||historyScope.registration!==registration)
      historyScope={ownerKey:auth.ownerKey,ownerEpoch:auth.ownerEpoch,bindings:auth.bindings,source:sourceIdentity,registration};
    const scope=historyScope,started=performance.now(),batchVersions=typeof source.observeSessionVersions==='function';
    const sessions=batchVersions?await source.observeSessionVersions(historyProjection.versions(scope),auth.signal):await source.listSessions(auth.signal);
    recordPerformance('history.list',performance.now()-started);recordPerformance('history.sessions',0,sessions.length);
    const check=()=>{auth.check();if(historyScope!==scope||serviceIdentity(query())!==sourceIdentity||sessionQueryRegistration?.()!==registration)fail('SOURCE_CHANGED');};
    check();
    historyProjection.retain(new Set(sessions.map(item=>item.header??item.session??item).filter(header=>sameOwner(header.accountOwner,auth.captured.accountOwner)).map(header=>header.id)),scope);
    const sourcePins = [];
    const coldLimit=bounded&&!scope.fullHistory?(scope.opened?4:0):Infinity;scope.opened=true;
    // Consume every fresh batch hit before an awaited read invalidates the batch.
    // New sessions then get the bounded read budget ahead of repeatedly changed ones.
    const rank=item=>{const id=(item.header??item.session??item).id;
      return !historyProjection.has(id,scope)?1:batchVersions&&item.unchanged?0:2;};
    const ordered=sessions.slice().sort((a,b)=>rank(a)-rank(b));
    let cold=0,total=0,indexed=0,coldStarted,batchFresh=batchVersions;
    for (const item of ordered) {
      const header = item.header ?? item.session ?? item;
      if (!sameOwner(header.accountOwner, auth.captured.accountOwner)) continue;
      total++;available.add(header.id);
      const retained=historyProjection.has(header.id,scope);
      // Existing projections still need fresh revision checks. Their metadata
      // cost must not starve cold sessions, nor make completed rows disappear.
      if(bounded&&!scope.fullHistory&&!retained&&cold>0&&performance.now()-coldStarted>=1500){recordPerformance('history.budget-yield');continue;}
      if(!retained){
        if(cold>=coldLimit)continue;
        coldStarted??=performance.now();
        cold++;
      }
      const control={scope,signal:auth.signal,check,sessionInstance};
      let loaded;
      try {
        loaded=batchFresh?historyProjection.readCached(header.id,{...control,sourceVersion:item}):undefined;
        if(!loaded){
          // An awaited source can change every later batch entry. From here on use
          // the existing fresh per-source observation, never the earlier batch token.
          batchFresh=false;
          loaded=await historyProjection.read(source,header.id,control);
        }
        check();
        if (loaded.header.id !== header.id || loaded.header.cwd !== header.cwd ||
            !sameOwner(loaded.header.accountOwner, auth.captured.accountOwner) || !Array.isArray(loaded.rows) ||
            !Number.isSafeInteger(loaded.inheritedEventCount)) fail('SOURCE_CHANGED');
      } catch(error) {
        const failure=historyFailure(error,header.id);
        if(failure===undefined)throw error;
        scope.failure??=failure;
        continue;
      }
      if(historyProjection.capacityExceeded(scope))scope.fullHistory=true;
      available.add(header.id);
      indexed++;
      sourcePins.push([header.id, loaded.pin??digest(loaded.rows)]);
      for (const event of loaded.rows) {
        const record = event.record;
        const taskId = text(record.task_id) ? record.task_id : 'turn-' + event.turn;
        if (registeredTasks.has(canonical({sessionId:header.id,taskId}))) continue;
        const workId = 'legacy-' + digest([auth.ownerKey, header.id, taskId]);
        let work = works.get(workId);
        if (!work) {
          const createdAt = record.production?.observed_at ?? new Date(header.createdAt).toISOString();
          work = { workId, legacy: true, task: { sessionId: header.id, taskId }, cwd: header.cwd,
            displayId: record.video_identity?.id ?? taskId, title: taskId, createdAt,
            localDate: record.video_identity?.date ?? null, timezoneOffsetMinutes: null, grants: {}, versions: [] };
          works.set(workId, work);
        }
        // A copied ledger view may contain a grant, but never hides later source events.
        const recordedVersion=record.production?.render?.version;
        const versionKnown=Number.isSafeInteger(recordedVersion)&&recordedVersion>0;
        const number=versionKnown?recordedVersion:0;
        const old = work.versions.find(v => versionKnown?v.version===number:v.versionKnown===false);
        if (old?.sourceSeq >= event.seq) continue;
        const completed = ['PRODUCED_LOCAL','PRODUCED_LOCAL_ASSETS','COMPLETED_LOCAL','PUBLISHED_VERIFIED'].includes(record.status);
        const value = { version: number, versionKnown, operationId: 'legacy-' + event.seq, requestDigest: record.source_input_sha256,
          status: completed ? 'COMPLETED' : record.status === 'PRODUCTION_FAILED' ? 'FAILED' : 'PROCESSING',
          startedAt: work.createdAt, completedAt: completed ? record.production?.observed_at ?? work.createdAt : null,
          sourceSeq: event.seq, artifacts: [], record: tokenless(record), publishing: record.platforms ?? [] };
        const at = work.versions.findIndex(v => versionKnown?v.version===number:v.versionKnown===false);
        if (at < 0) work.versions.push(value); else work.versions[at] = value;
        work.versions.sort((a,b) => a.version-b.version);
      }
    }
    check();
    const failure=scope.failure??(scope.recoveredFailure?{...scope.recoveredFailure,recovered:indexed===total}:undefined);
    const history={state:scope.failure?'failed':indexed===total?'complete':scope.fullHistory?'limited':'indexing',indexedSessions:indexed,totalSessions:total,
      ...(failure?{failure}:{})};
    scope.recoveredFailure??=scope.failure;scope.failure=undefined;
    return { state, works, available, history, revision: digest([state.revision, sourcePins.sort((a,b) => a[0].localeCompare(b[0]))]) };
  }
  function reservation(work, version, replayed) {
    return { workId: work.workId, displayId: work.displayId, version: version.version, reservationId: version.reservationId,
      operationId: version.operationId, replayed, status: version.status, ...(version.receipt ? { receipt: structuredClone(version.receipt) } : {}),
      ...(version.preparation ? {preparation:structuredClone(version.preparation)} : {}),
      ...(failedPreparation(version)?{preparationRetryable:true}:{}) };
  }
  // Host-only task evidence: exact owned task, never the latest unrelated work.
  async function readTaskSettings(task, caller, signal, version, inputs) {
    shape(task, ['sessionId','taskId']);
    if (![task.sessionId,task.taskId].every(v=>text(v)) || version!==undefined&&(!Number.isSafeInteger(version)||version<1)) fail('INVALID_REQUEST',400);
    const auth=capture(caller,signal), subject=auth.session(task.sessionId);
    auth.workspaceRead=true;
    const check=()=>{auth.check();if(auth.session(task.sessionId).cwd!==subject.cwd)fail('WORKSPACE_CHANGED');};
    const state=await auth.store.read(auth.ownerKey,auth.check), work=Object.values(state.works).find(w=>sameTask(w.task,task));
    check();
    if(work) {
      authorize(work,auth);
      if(work.cwd!==subject.cwd&&!historicalWorkspaceRead(work,auth))fail('WORKSPACE_CHANGED');
      const candidates=version===undefined?[...work.versions].reverse():work.versions.filter(v=>v.version===version);
      for(const item of candidates) {
        if(digest(item.snapshot)!==item.requestDigest||!sameTask(item.snapshot?.task??{},task)
          ||item.snapshot.styles!==undefined&&!object(item.snapshot.styles))fail('EXECUTION_BINDING_CHANGED');
      }
      const selected=candidates.find(v=>object(v.snapshot?.styles));
      if(selected) {
        if(digest(selected.snapshot)!==selected.requestDigest||!sameTask(selected.snapshot.task??{},task))fail('EXECUTION_BINDING_CHANGED');
        const asr=version===undefined||!inputs?undefined:inheritedAsr(state,work,selected,auth,{pauseAsr:selected.snapshot.pauseAsr,...inputs});
        check();
        return {exists:true,frozen:{styles:structuredClone(selected.snapshot.styles),revision:digest(selected.snapshot.styles),version:selected.version,
          ...(asr?{asr}: {})}};
      }
      // Generated V1 supplies source identity, never historical editing styles.
      // The Engine may use only an already persisted creation baseline for this task.
      const generated=version===undefined?null:candidates.find(item=>item.version===version&&item.kind==='generate');
      if(generated?.status==='COMPLETED'&&generated.durableGeneration&&generated.preparationBinding?.durableJobId
        &&!work.legacy&&!work.versions.some(item=>item.kind!=='generate')) {
        const managed=await captureDurableDelivery(generated.preparationBinding.durableJobId,auth);check();
        managed.assertWork(work,generated);await managed.assertCurrent();check();
        const video=managed.receipt.value.video;
        if(!HASH.test(video?.sha256??''))fail('GENERATION_DELIVERY_BINDING_INVALID');
        return {exists:true,generatedSource:{version:generated.version,sha256:video.sha256}};
      }
      // Missing legacy settings may adopt a prospective baseline only after
      // completed local versions. No historical snapshot or receipt is rewritten.
      const canAdoptDefaults=originalLocalConversation(work,auth)&&work.versions.length>0&&
        (version===undefined||version===work.versions.at(-1).version)&&
        work.versions.every(item=>item.status==='COMPLETED'&&object(item.receipt)&&
          digest(item.snapshot)===item.requestDigest&&sameTask(item.snapshot?.task??{},task))&&
        !Object.values(state.preparations??{}).some(record=>sameTask(record.task,task)&&!record.render);
      check();return {exists:true,...(canAdoptDefaults?{canAdoptDefaults:true}:{})};
    }
    if(caller&&caller.sessionId!==task.sessionId)fail('WORK_NOT_GRANTED',403);
    // Query only this session. Inherited records also prevent treating copied history as a new task.
    const loaded=await query().readSession(task.sessionId);check();
    if(loaded.session.id!==task.sessionId||loaded.session.cwd!==subject.cwd||!sameOwner(loaded.session.accountOwner,auth.captured.accountOwner)
      ||!Array.isArray(loaded.events)||!Number.isSafeInteger(loaded.inheritedEventCount)||loaded.inheritedEventCount<0)fail('SOURCE_CHANGED');
    const delivered=loaded.events.some(event=>{
      const record=deliveryProjectionRecordFromEvent(event);
      return record&&record.status!=='PRODUCTION_FAILED'&&(text(record.task_id)?record.task_id:'turn-'+event.data.turn)===task.taskId;
    });
    const exists=subject.currentTask?.taskId===task.taskId||delivered;
    const inherited=exists?false:inheritedSettingsTask(loaded,task.taskId,auth.ownerKey);
    // Only an unexecuted task may adopt today's defaults for prospective work.
    const canInitializeDefaults=version===undefined&&!delivered&&loaded.inheritedEventCount===0&&
      !Object.values(state.preparations??{}).some(record=>sameTask(record.task,task));
    check();return {exists:exists||inherited,...(canInitializeDefaults?{canInitializeDefaults:true}:{})};
  }
  function preparationFields(record,attempt,auth) {
    if(attempt.frameEvidence!==undefined)validateFrameEvidence(record,attempt,attempt.frameEvidence);
    const {analysisRun,analysis,parameters,result,processing}=attempt;
    const file=(value,bytes=false)=>{
      shape(value,['path','sha256'],bytes?['bytes']:[]);
      if(!text(value.path,4096)||!isAbsolute(value.path)||!HASH.test(value.sha256??'')||
        value.bytes!==undefined&&(!Number.isSafeInteger(value.bytes)||value.bytes<1))fail('ASR_EVIDENCE_INVALID');
    };
    if(processing!==undefined) {
      shape(processing,['kind','parentAttemptId','processingRevision','runtime','parent']);
      shape(processing.runtime,['runtimeManifest','worker','producer']);
      shape(processing.parent,['attemptId','request','process','failure','rawResult','runtimeManifest','worker','producer','model']);
      for(const pin of Object.values(processing.runtime))file(pin,true);
      for(const key of ['request','process','failure','rawResult','runtimeManifest','worker','producer'])file(processing.parent[key],true);
      const index=record.attempts.findIndex(item=>item.attemptId===attempt.attemptId),previous=record.attempts[index-1];
      const historical=previous?.processing?.runtime??record.selection.asrRuntime;
      if(processing.kind!=='raw-reprocess'||!previous||processing.parentAttemptId!==previous.attemptId||
        processing.parent.attemptId!==previous.attemptId||processing.processingRevision!==processing.runtime.producer.sha256||
        processing.processingRevision===historical.producer.sha256||
        !sameIdentity(processing.runtime.runtimeManifest,historical.runtimeManifest)||
        !sameIdentity(processing.parent.runtimeManifest,historical.runtimeManifest)||
        !sameIdentity(processing.parent.worker,historical.worker)||!sameIdentity(processing.parent.producer,historical.producer)||
        !sameIdentity(processing.parent,attempt.failureObservation?.result?.reprocess??null))fail('ASR_REPROCESS_BINDING_MISMATCH');
    }
    if(analysisRun!==undefined) {
      shape(analysisRun,['outputRoot','request']);file(analysisRun.request);
      if(!text(analysisRun.outputRoot,4096)||!isAbsolute(analysisRun.outputRoot)||
        analysisRun.request.path!==join(analysisRun.outputRoot,'analysis-request.json'))fail('ASR_ANALYSIS_BINDING_MISMATCH');
    }
    if(analysis!==undefined) {
      shape(analysis,['schemaVersion','source','wav','pcmSha256','samples','sampleRate','channels','sampleWidth','audioStreamIndex','mediaClock','runtime'],record.selection.selected.ingest?['clockId']:[]);
      file(analysis.source,true);file(analysis.wav,true);
      shape(analysis.mediaClock,['formatStartSeconds','videoStartSeconds','audioStartSeconds','audioStartPts','audioTimeBase']);
      const audioTimeBase=typeof analysis.mediaClock.audioTimeBase==='string'?analysis.mediaClock.audioTimeBase.split('/').map(Number):[];
      if(analysis.clockId!==record.selection.selected.ingest?.clock?.id||record.selection.selected.ingest&&(!HASH.test(analysis.clockId??'')||analysis.audioStreamIndex!==record.selection.selected.ingest.clock.audioStreamIndex)||analysis.schemaVersion!==1||!HASH.test(analysis.pcmSha256??'')||!Number.isSafeInteger(analysis.samples)||analysis.samples<1||
        analysis.sampleRate!==16000||analysis.channels!==1||analysis.sampleWidth!==2||!Number.isSafeInteger(analysis.audioStreamIndex)||analysis.audioStreamIndex<0||
        ['formatStartSeconds','audioStartSeconds','audioStartPts'].some(key=>analysis.mediaClock[key]!==0)||
        !Number.isFinite(analysis.mediaClock.videoStartSeconds)||analysis.mediaClock.videoStartSeconds<0||
        audioTimeBase.length!==2||!audioTimeBase.every(value=>Number.isFinite(value)&&value>0)||
        analysis.source.path!==record.selection.selected.source.path||analysis.source.sha256!==record.selection.selected.source.sha256||
        !sameIdentity(analysis.runtime,record.selection.runtime))fail('ASR_ANALYSIS_BINDING_MISMATCH');
    }
    if(parameters!==undefined) {
      shape(parameters,['binding','attemptId','input','language'],['startSeconds','endSeconds']);
      shape(parameters.binding,['ownerKey','sessionId','taskId','operationId']);file(parameters.input);
      const index=record.attempts.findIndex(item=>item.attemptId===attempt.attemptId);
      const priorLanguage=record.attempts.slice(0,Math.max(0,index)).reverse().find(item=>item.parameters)?.parameters.language;
      const requestedLanguage=record.selection.request.asrLanguage;
      const languageBound=/^(?:auto|[a-z]{2,3})$/.test(parameters.language??'')&&
        (requestedLanguage===undefined?['auto','zh'].includes(parameters.language):parameters.language===requestedLanguage)&&
        (priorLanguage===undefined||parameters.language===priorLanguage);
      if(!analysis||parameters.attemptId!==attempt.attemptId||parameters.binding.ownerKey!==auth.ownerKey||
        !sameTask(parameters.binding,record.task)||parameters.binding.operationId!==record.operationId||!languageBound||
        parameters.input.path!==analysis.wav.path||parameters.input.sha256!==analysis.wav.sha256||
        parameters.startSeconds!==undefined&&parameters.startSeconds!==0||parameters.endSeconds!==undefined&&parameters.endSeconds!==null)
        fail('ASR_PARAMETERS_BINDING_MISMATCH');
    }
    if(result!==undefined) {
      const value=result;
      if(value.processSettled!==undefined&&typeof value.processSettled!=='boolean')fail('ASR_RESULT_BINDING_MISMATCH');
      if(!parameters) {
        shape(value,['status','code','automaticRetry','binding','inference','request','analysisFailure'],['processSettled','recoveryReason']);
        file(value.request);file(value.analysisFailure);
        if(!analysisRun||value.status!=='FAILED'||value.inference!==false||value.automaticRetry!==false||!code(value.code)||
          value.recoveryReason!==undefined&&(value.code!=='SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED'||value.recoveryReason!=='ASR_NO_AUDIO_TRACK')||
          digest(value.binding)!==digest({ownerKey:auth.ownerKey,...record.task,operationId:record.operationId})||
          !sameIdentity(value.request,analysisRun.request)||value.analysisFailure.path!==join(analysisRun.outputRoot,'analysis-failure.json'))
          fail('ASR_RESULT_BINDING_MISMATCH');
        return;
      }
      if(!parameters||!object(value.binding)||!sameIdentity(value.binding,parameters.binding)||
        !['TRANSCRIBED_NOT_QC','FAILED','UNKNOWN'].includes(value.status)||value.automaticRetry!==false)fail('ASR_RESULT_BINDING_MISMATCH');
      if(value.status==='TRANSCRIBED_NOT_QC') {
        const inferenceBound=processing?value.inference===false&&value.reusedInference===true&&value.parentAttemptId===processing.parentAttemptId&&
          value.processingRevision===processing.processingRevision:value.inference===true&&value.reusedInference!==true;
        if(!inferenceBound||!Array.isArray(value.warnings)||value.semanticQC!=='UNVERIFIED'||typeof value.emptyResult!=='boolean'||
          !object(value.content)||!Array.isArray(value.content.transcriptRefs)||!value.content.transcriptRefs.length||
          !object(value.recognition))fail('ASR_RESULT_BINDING_MISMATCH');
        shape(value.content,['transcriptRefs','wav']);file(value.content.wav);
        if(!sameIdentity(value.content.wav,parameters.input))fail('ASR_RESULT_BINDING_MISMATCH');
        for(const transcript of value.content.transcriptRefs)file(transcript);
        file(value.request,true);
      }
    }
  }
  function asrWriter(value) {
    shape(value,['pid','instanceId']);
    if(!Number.isSafeInteger(value.pid)||value.pid<1||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.instanceId??''))fail('INVALID_REQUEST',400);
  }
  // File redo inherits only the adopted original inputs, including their original operation and source grant.
  function sameAsrInputs(left,right) {
    // The cover frame is a presentation choice on the source, independent of the audio being transcribed.
    const inputs=value=>[
      object(value?.source)?{...value.source,frameSeconds:undefined}:value?.source??null,
      value?.content?.transcripts??[],value?.content?.wav??null,value?.pauseAsr??null,value?.ingest??null,value?.composition??null,
    ];
    return sameIdentity(inputs(left),inputs(right));
  }
  function inheritedAsr(state,work,base,auth,inputs) {
    const evidence=base?.snapshot?.asr;
    if(evidence===undefined||!sameAsrInputs(inputs,base.snapshot))return;
    asrReview(evidence);
    if(digest(base.snapshot)!==base.requestDigest||!sameTask(base.snapshot.task??{},work.task)||
      base.receipt&&!sameIdentity(base.receipt.facts?.asr??null,evidence))fail('ASR_EVIDENCE_CONFLICT');
    const operation=state.operations[digest(evidence.operationId)],original=work.versions.find(v=>v.version===operation?.version);
    if(operation?.workId!==work.workId||!original||original.version>base.version||original.operationId!==evidence.operationId||
      digest(original.snapshot)!==original.requestDigest||!sameTask(original.snapshot.task??{},work.task)||
      !sameIdentity(original.snapshot.asr??null,evidence))fail('ASR_EVIDENCE_CONFLICT');
    // Corrected/mapped files carry historical review, not the original ASR-file adoption.
    if(!sameAsrInputs(base.snapshot,original.snapshot))return;
    const record=state.preparations?.[digest(evidence.operationId)],attempt=record?.attempts.at(-1);
    if(!record||record.ownerKey!==auth.ownerKey||!sameTask(record.task,work.task)||record.cwd!==work.cwd||
      record.operationId!==evidence.operationId||digest(record.selection)!==record.intentDigest||
      !sameTask(record.selection.request.task,work.task)||record.selection.request.operationId!==record.operationId||
      record.selection.cwd!==work.cwd)fail('ASR_PREPARATION_CONFLICT');
    if(record.cancelled||!attempt?.hostAdopted||attempt.stage!=='ADOPTED'||attempt.status!=='TRANSCRIBED_NOT_QC'||
      record.currentAttemptId!==evidence.attemptId||attempt.attemptId!==evidence.attemptId||
      attempt.result?.status!=='TRANSCRIBED_NOT_QC'||attempt.result.processSettled!==true||attempt.result.emptyResult!==false)
      fail('ASR_PREPARATION_NOT_ADOPTED');
    preparationFields(record,attempt,auth);asrReview(attempt.evidence);
    if(!sameIdentity(attempt.evidence,evidence)||!sameIdentity(attempt.result.warnings,evidence.warnings))fail('ASR_EVIDENCE_CONFLICT');
    const linked=record.render;
    if(!linked||linked.workId!==work.workId||linked.version!==original.version||original.reservationId!==linked.reservationId)fail('ASR_EVIDENCE_CONFLICT');
    const selected=selectedRenderInputs(record),source=selected.source,
      // New authored reservations pin cues alone; older reservations pinned the
      // combined ASR inputs. Reconstruct the exact recorded contract for each.
      content=selected.content.subtitleCues?.length&&(original.snapshot.pauseAsr!==undefined||original.identities?.displayOriginalContentSha256===digest(selected.content))
        ?selected.content:{...selected.content,transcripts:attempt.result.content.transcriptRefs,wav:attempt.result.content.wav};
    const pauseAsr=original.snapshot.pauseAsr;
    if(pauseAsr!==undefined&&!sameIdentity(pauseAsr,{transcripts:attempt.result.content.transcriptRefs,wav:attempt.result.content.wav}))fail('ASR_EVIDENCE_CONFLICT');
    const frozenContent=original.snapshot.content;
    const {title:rawTitle,subtitle:rawSubtitle,subtitleText:rawSubtitleText,...rawBody}=content;
    const {title:frozenTitle,subtitle:frozenSubtitle,subtitleText:frozenSubtitleText,...frozenBody}=frozenContent;
    const rawContentMatches=original.identities?.displayOriginalContentSha256===undefined?sameIdentity(frozenContent,content):
      original.identities?.displayOriginalContentSha256===digest(content)&&sameIdentity(frozenBody,rawBody);
    if(!sameIdentity(original.snapshot.source,source)||!rawContentMatches||!sameIdentity(original.snapshot.ingest??null,selected.ingest??null)||!sameIdentity(original.snapshot.composition??null,selected.composition??null))fail('ASR_SELECTION_CHANGED');
    const sourceBinding=record.selection.sourceBinding;
    if(!object(sourceBinding)||Object.keys(sourceBinding).length!==1||
      !(text(sourceBinding.sourceId)||sourceBinding.sessionId===work.task.sessionId))fail('ASR_SELECTION_CHANGED');
    auth.check();
    return structuredClone({evidence,source,content,sourceBinding,...(pauseAsr?{pauseAsr}:{}),...(selected.composition?{composition:selected.composition}:{}),...(selected.ingest?{ingest:selected.ingest}:{})});
  }
  async function failureObservation(record,previous,observation,auth) {
    shape(observation,['result','writer','writerQuiescent']);asrWriter(observation.writer);
    const result=observation.result;
    if(!previous.writer||!sameIdentity(observation.writer,previous.writer)||observation.writerQuiescent!==true||
      !object(result)||result.status!=='FAILED'||result.processSettled!==true)fail('ASR_RETRY_NOT_ALLOWED');
    preparationFields(record,{...previous,result},auth);
    for(const key of ['request','analysisFailure'])
      if(previous.result?.[key]&&!sameIdentity(previous.result[key],result[key]??null))fail('ASR_RESULT_BINDING_MISMATCH');
    if(!previous.parameters)return;
    const binding={ownerKey:auth.ownerKey,...record.task,operationId:record.operationId};
    const operationHash=createHash('sha256').update(JSON.stringify(binding)).digest('hex').slice(0,32);
    const outputRoot=join(record.cwd,'media-output','asr-preparations',operationHash,previous.attemptId);
    if(result.request?.path!==join(outputRoot,'request.json')||!HASH.test(result.request?.sha256??''))fail('ASR_RESULT_BINDING_MISMATCH');
    const request=await readFactFile({cwd:record.cwd},{output_root:outputRoot},'request.json',result.request.sha256,auth,result.request.bytes);
    const runtime=previous.processing?.runtime??record.selection.asrRuntime;
    const expected={schemaVersion:1,kind:previous.processing?'local-asr-reprocess':'local-asr-preparation',binding,
      runtimeSha256:runtime.runtimeManifest.sha256,entrySha256:runtime.producer.sha256,
      input:previous.analysis.wav,outputRoot,language:previous.parameters.language,startSeconds:previous.parameters.startSeconds??0,endSeconds:previous.parameters.endSeconds??null};
    if(previous.processing)Object.assign(expected,{parent:previous.processing.parent,processingRevision:previous.processing.processingRevision,workerSha256:runtime.worker.sha256});
    if(!sameIdentity(request,expected))fail('ASR_RESULT_BINDING_MISMATCH');
  }
  // The member ledger supplies the path. A cold read never creates an Agent or grants execution.
  async function preparationRead(input, caller, signal) {
    const sessionId = input.task.sessionId;
    if (caller && caller.sessionId !== sessionId) fail('WORK_NOT_GRANTED', 403);
    const auth = capture(caller, signal, false, false);
    if (auth.bindings.session(sessionId, false)) {
      const cwd = auth.session(sessionId).cwd;
      const check = () => { if (auth.session(sessionId).cwd !== cwd) fail('WORKSPACE_CHANGED', 403); };
      const state = await auth.store.readAuthority(auth.ownerKey, check);
      check();
      return { state, auth, assertCurrent: check };
    }
    const state = await auth.store.readAuthority(auth.ownerKey, auth.check);
    const key = digest(input.operationId), record = state.preparations?.[key], ref = state.operations[key];
    if (record && (record.ownerKey !== auth.ownerKey || record.operationId !== input.operationId || !sameTask(record.task, input.task)))
      fail('ASR_PREPARATION_CONFLICT');
    const work = ref && state.works[ref.workId], version = work?.versions.find(row => row.version === ref.version);
    if (ref && (!work || work.legacy || !version || !['make','repair'].includes(version.kind) ||
      !sameTask(work.task, input.task) || version.operationId !== input.operationId || !work.grants[sessionId]?.enabled))
      fail('OPERATION_CONFLICT');
    const cwd = version ? executionWorkspace(work, version) : record?.cwd;
    if (!cwd) fail('SESSION_NOT_OWNED', 403);
    if (record && record.cwd !== cwd) fail('WORKSPACE_CHANGED', 403);
    const source = await readOnlySessionAuthority(auth, sessionId, cwd);
    const assertCurrent = async () => {
      await source.assertCurrent();
      if (!ref) return;
      const current = await auth.store.readAuthority(auth.ownerKey, source.check);
      const grant = current.works[ref.workId]?.grants[sessionId];
      if (!grant?.enabled || grant.revision !== work.grants[sessionId].revision) fail('WORK_NOT_GRANTED', 403);
      if (!current.operations[key] || !sameIdentity(current.operations[key], ref)) fail('OPERATION_CONFLICT');
    };
    return { state, auth: source.auth, assertCurrent, archiveCwd: cwd };
  }
  /** Internal preparation records never allocate a work or infer from a session's latest task. */
  async function asrPreparation(input, caller, signal) {
    if(input?.action==='list') {
      shape(input,['action','sessionId']);
      if(!text(input.sessionId))fail('INVALID_REQUEST',400);
      const auth=capture(caller,signal),subject=auth.session(input.sessionId);
      if(caller&&caller.sessionId!==input.sessionId)fail('WORK_NOT_GRANTED',403);
      const check=()=>{auth.check();if(auth.session(input.sessionId).cwd!==subject.cwd)fail('WORKSPACE_CHANGED');};
      const state=await auth.store.readAuthority(auth.ownerKey,check);check();
      const records=Object.values(state.preparations??{}).filter(record=>record.task.sessionId===input.sessionId&&!record.migratedTo)
        .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.operationId.localeCompare(b.operationId)).slice(0,50);
      for(const record of records)for(const attempt of record.attempts)preparationFields(record,attempt,auth);
      check();return structuredClone(records);
    }
    const fields={read:[],begin:['selection','intentDigest','attemptId'],update:['attemptId'],adopt:['attemptId','evidence'],plan:['attemptId','plan'],cancel:['attemptId']};
    const optional={read:[],begin:['expectedAttemptId','writer','failureObservation','processing','migrationFrom'],update:['stage','analysisRun','analysis','parameters','result','status','errorCode','frameEvidence'],adopt:[],plan:[],cancel:[]};
    if(!object(input)||!Object.hasOwn(fields,input.action))fail('INVALID_REQUEST',400);
    shape(input,['action','task','operationId',...fields[input.action]],optional[input.action]);
    shape(input.task,['sessionId','taskId']);
    if(![input.task.sessionId,input.task.taskId,input.operationId].every(v=>text(v)))fail('INVALID_REQUEST',400);
    if(input.action==='read') {
      const {state,auth,assertCurrent,archiveCwd}=await preparationRead(input,caller,signal);
      const readRecord=operationId=>{
        const record=state.preparations?.[digest(operationId)];
        if(record&&(record.ownerKey!==auth.ownerKey||record.operationId!==operationId||!sameTask(record.task,input.task)))
          fail('ASR_PREPARATION_CONFLICT');
        if(record&&archiveCwd&&record.cwd!==archiveCwd)fail('WORKSPACE_CHANGED',403);
        return record;
      };
      let record=readRecord(input.operationId);
      const seen=new Set(),recoveryHistory=[];
      while(record){
        if(seen.has(record.operationId)||seen.size>=1000)fail('ASR_PREPARATION_CONFLICT');
        seen.add(record.operationId);
        for(const attempt of record.attempts)preparationFields(record,attempt,auth);
        if(!record.migratedTo)break;
        for(const item of record.attempts)recoveryHistory.push({attemptId:item.attemptId,operationId:record.operationId,
          status:item.result?.status??item.status,stage:item.stage,errorCode:item.result?.code??item.errorCode,processSettled:item.result?.processSettled===true});
        const next=readRecord(record.migratedTo);
        if(next?.migrationFrom?.operationId!==record.operationId)fail('ASR_PREPARATION_CONFLICT');
        record=next;
      }
      await assertCurrent();
      return structuredClone(record?{...record,...(recoveryHistory.length?{recoveryHistory}:{})}:null);
    }
    const auth=capture(caller,signal),subject=auth.session(input.task.sessionId),body=json(input),opKey=digest(input.operationId);
    if(caller&&caller.sessionId!==input.task.sessionId)fail('WORK_NOT_GRANTED',403);
    const check=()=>{auth.check();if(auth.session(input.task.sessionId).cwd!==subject.cwd)fail('WORKSPACE_CHANGED');};
    const owned=(record,historical=false)=>{
      if(record&&(record.ownerKey!==auth.ownerKey||!sameTask(record.task,input.task)||!historical&&record.cwd!==subject.cwd))fail('ASR_PREPARATION_CONFLICT');
      return record;
    };
    if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(input.attemptId??''))fail('INVALID_REQUEST',400);
    return auth.store.update(auth.ownerKey,check,async state=>{
      check();let record=owned(state.preparations?.[opKey],input.action==='cancel');
      const at=new Date(now()).toISOString();
      if(input.action==='begin') {
        if(body.writer!==undefined)asrWriter(body.writer);
        if((body.failureObservation!==undefined||body.processing!==undefined)&&input.expectedAttemptId===undefined)fail('INVALID_REQUEST',400);
        shape(body.selection,['request','selected','sourceBinding','cwd','rendererIdentity','runtime','asrRuntime']);
        shape(body.selection.selected,['source','content','styles','fonts','defaultsRevision'],['editing','ingest','composition']);
        if(!HASH.test(input.intentDigest??'')||digest(body.selection)!==input.intentDigest||body.selection.cwd!==subject.cwd||
          !sameTask(body.selection.request?.task??{},input.task)||body.selection.request?.operationId!==input.operationId||
          body.selection.request?.action!=='render'||Object.hasOwn(body.selection.request,'ownerEpoch'))fail('ASR_SELECTION_INVALID');
        if(state.operations[opKey])fail('EXECUTION_ALREADY_RESERVED');
        if(record) {
          if(record.migratedTo||record.intentDigest!==input.intentDigest||!sameIdentity(record.selection,body.selection))fail('ASR_PREPARATION_CONFLICT');
          if(input.expectedAttemptId===undefined)return structuredClone(record);
          const previous=record.attempts.at(-1);
          if(record.cancelled||record.render||previous.hostAdopted||!['FAILED','UNKNOWN','PREPARING'].includes(previous.status)||previous.attemptId!==input.expectedAttemptId||
            record.attempts.some(attempt=>attempt.attemptId===input.attemptId))fail('ASR_RETRY_NOT_ALLOWED');
          if(!body.writer||!body.failureObservation)fail('ASR_RETRY_NOT_ALLOWED');
          await failureObservation(record,previous,body.failureObservation,auth);check();
          if(body.failureObservation.result.reprocess&&!body.processing)fail('ASR_REPROCESS_REQUIRED');
        } else {
          if(input.expectedAttemptId!==undefined)fail('ASR_PREPARATION_NOT_FOUND',404);
          let migration;
          if(body.migrationFrom!==undefined){
            migration=body.migrationFrom;
            shape(migration,['operationId','attemptId','intentDigest','failureObservation']);
            const parent=owned(state.preparations?.[digest(migration.operationId)],true),previous=parent?.attempts.at(-1);
            if(!parent||parent.migratedTo||parent.cancelled||parent.render||previous?.hostAdopted||previous?.processing||
              previous?.attemptId!==migration.attemptId||parent.intentDigest!==migration.intentDigest||
              migration.operationId===input.operationId||state.operations[digest(migration.operationId)]||
              !body.writer||body.failureObservation||body.processing||input.expectedAttemptId!==undefined)
              fail('ASR_MIGRATION_NOT_ALLOWED');
            await failureObservation(parent,previous,migration.failureObservation,auth);check();
            const oldRuntime=parent.selection.asrRuntime,newRuntime=body.selection.asrRuntime;
            const correctedManifest=migration.failureObservation.result.code==='ASR_RESOURCE_CHANGED'
              &&oldRuntime.runtimeManifest?.path===newRuntime.runtimeManifest?.path
              &&oldRuntime.runtimeManifest?.sha256!==newRuntime.runtimeManifest?.sha256
              &&sameIdentity(oldRuntime.worker,newRuntime.worker)&&sameIdentity(oldRuntime.producer,newRuntime.producer);
            if(!correctedManifest&&!['ASR_CHILD_START_FAILED','ASR_EXECUTABLE_MISSING','ASR_TIMEOUT','ASR_LOG_LIMIT',
              'ASR_PROGRESS_HANDLER_FAILED','RENDER_TIMEOUT','RENDER_LOG_LIMIT',
              'ASR_WORKER_KILLED','ASR_WORKER_FAILED'].includes(migration.failureObservation.result.code))
              fail('ASR_MIGRATION_NOT_ALLOWED');
            const original=structuredClone(parent.selection.request),next=structuredClone(body.selection.request);
            delete original.operationId;delete next.operationId;
            if(original.asrLanguage===undefined&&previous.parameters?.language)original.asrLanguage=previous.parameters.language;
            if(original.outputDirectory===undefined)delete next.outputDirectory;
            if(!sameIdentity(original,next)||!sameIdentity(body.selection.sourceBinding,parent.selection.sourceBinding))
              fail('ASR_SELECTION_CHANGED');
            const oldSource=parent.selection.selected.composition?.source??parent.selection.selected.ingest?.originalSource??parent.selection.selected.source;
            const newSource=body.selection.selected.composition?.source??body.selection.selected.ingest?.originalSource??body.selection.selected.source;
            if(digest([oldSource.path,oldSource.sha256,oldSource.kind])!==digest([newSource.path,newSource.sha256,newSource.kind]))
              fail('SOURCE_CHANGED');
            const oldSelected=structuredClone(parent.selection.selected),newSelected=body.selection.selected;
            const loudness={enabled:false,integratedLufs:-16,truePeakDbtp:-1.5,lra:11};
            if(oldSelected.styles.editing&&!oldSelected.styles.editing.audio.loudness)oldSelected.styles.editing.audio.loudness=loudness;
            if(oldSelected.editing&&!oldSelected.editing.audio.loudness)oldSelected.editing.audio.loudness=loudness;
            for(const key of ['styles','editing','content','defaultsRevision'])
              if(!sameIdentity(oldSelected[key]??null,newSelected[key]??null))fail('ASR_SELECTION_CHANGED');
            parent.migratedTo=input.operationId;parent.updatedAt=at;
          }
          record={...(migration?{migrationFrom:migration}:{}),ownerKey:auth.ownerKey,task:body.task,cwd:subject.cwd,operationId:input.operationId,intentDigest:input.intentDigest,
            selection:body.selection,currentAttemptId:input.attemptId,attempts:[],cancelled:false,render:null,createdAt:at,updatedAt:at};
          (state.preparations??={})[opKey]=record;
        }
        if(record.attempts.length>=1000)fail('PAYLOAD_LIMIT');
        record.currentAttemptId=input.attemptId;
        record.attempts.push({attemptId:input.attemptId,status:'PREPARING',stage:body.processing?'TRANSCRIPT_VALIDATING':'ANALYZING',errorCode:null,
          hostAdopted:false,startedAt:at,updatedAt:at,...(body.writer?{writer:body.writer}:{}),
          ...(body.failureObservation?{failureObservation:body.failureObservation}:{}),...(body.processing?{processing:body.processing}:{})});
        preparationFields(record,record.attempts.at(-1),auth);
      } else {
        if(!record)fail('ASR_PREPARATION_NOT_FOUND',404);
        if(record.migratedTo)fail('ASR_PREPARATION_MIGRATED');
        if(record.currentAttemptId!==input.attemptId)fail('ASR_ATTEMPT_CONFLICT');
        const attempt=record.attempts.at(-1);
        if(input.action==='cancel') {
          record.cancelled=true;
          if(!attempt.hostAdopted) {attempt.status='FAILED';attempt.stage='STOPPED';attempt.errorCode='ASR_CANCELLED';}
        } else if(input.action==='plan') {
          if(record.cancelled||record.migratedTo)fail('SELECTION_PREPARATION_UNAVAILABLE');
          validateSelectionPlan(record,body.plan);
          if(record.selectionPlan&&!sameIdentity(record.selectionPlan,body.plan))fail('SELECTION_PLAN_CONFLICT');
          record.selectionPlan=body.plan;
        } else if(input.action==='adopt') {
          asrReview(body.evidence);
          const result=attempt.result;
          preparationFields(record,attempt,auth);
          if(record.cancelled||attempt.status!=='TRANSCRIBED_NOT_QC'||!object(result)||result.status!=='TRANSCRIBED_NOT_QC'||
            result.semanticQC!=='UNVERIFIED'||result.emptyResult!==false||body.evidence.operationId!==input.operationId||
            body.evidence.attemptId!==input.attemptId||!sameIdentity(result.warnings,body.evidence.warnings))fail('ASR_ADOPTION_NOT_ALLOWED');
          if(attempt.evidence&&!sameIdentity(attempt.evidence,body.evidence))fail('ASR_EVIDENCE_CONFLICT');
          attempt.evidence=body.evidence;attempt.hostAdopted=true;attempt.stage='ADOPTED';
        } else {
          if(input.stage!==undefined&&![null,'ANALYZING','MODEL_LOADING','TRANSCRIBING','TRANSCRIPT_VALIDATING','STOPPED'].includes(input.stage))fail('INVALID_REQUEST',400);
          if(input.status!==undefined&&!['PREPARING','TRANSCRIBED_NOT_QC','FAILED','UNKNOWN'].includes(input.status))fail('INVALID_REQUEST',400);
          if(input.errorCode!==undefined&&input.errorCode!==null&&!code(input.errorCode))fail('INVALID_REQUEST',400);
          // Private Host evidence extends this exact attempt. It never changes
          // the original ASR outcome or promotes a pending PNG to presentation.
          if(body.frameEvidence!==undefined){
            if(record.cancelled||record.render)fail('SELECTION_PREPARATION_UNAVAILABLE');
            validateFrameEvidence(record,attempt,body.frameEvidence,attempt.frameEvidence);
            attempt.frameEvidence=body.frameEvidence;
          }
          for(const field of ['analysisRun','analysis','parameters','result'])if(body[field]!==undefined) {
            if(!object(body[field]))fail('INVALID_REQUEST',400);
            if(attempt[field]!==undefined&&!sameIdentity(attempt[field],body[field]))fail('ASR_EVIDENCE_CONFLICT');
            attempt[field]=body[field];
          }
          preparationFields(record,attempt,auth);
          if(!record.cancelled&&!attempt.hostAdopted) {
            if(['FAILED','UNKNOWN','TRANSCRIBED_NOT_QC'].includes(attempt.status)&&input.status!==undefined&&input.status!==attempt.status)fail('ASR_ATTEMPT_SETTLED');
            if(input.status==='TRANSCRIBED_NOT_QC'&&attempt.result?.status!=='TRANSCRIBED_NOT_QC')fail('ASR_RESULT_BINDING_MISMATCH');
            if(input.status!==undefined)attempt.status=input.status;
            if(input.stage!==undefined&&attempt.status==='PREPARING')attempt.stage=input.stage;
            if(input.errorCode!==undefined)attempt.errorCode=input.errorCode;
          }
        }
        attempt.updatedAt=at;
      }
      record.updatedAt=at;json(record);check();return structuredClone(record);
    });
  }
  async function lookupExecution(input, caller, signal) {
    shape(input,['task','operationId','renderRequestDigest']);shape(input.task,['sessionId','taskId']);
    if(![input.task.sessionId,input.task.taskId,input.operationId].every(value=>text(value))||
      !HASH.test(input.renderRequestDigest??''))fail('INVALID_REQUEST',400);
    const auth=capture(caller??{sessionId:input.task.sessionId},signal,false,false),subject=auth.session(input.task.sessionId);
    const cwd=subject.cwd,opKey=digest(input.operationId);
    const state=await auth.store.readAuthority(auth.ownerKey,auth.check);auth.check();
    if(auth.session(input.task.sessionId).cwd!==cwd)fail('WORKSPACE_CHANGED',403);
    const previous=state.operations[opKey];
    if(!previous)return undefined;
    const {work,version}=originalRenderVersion(state,previous,input,auth,cwd);
    if(version.identities?.renderRequestDigest!==input.renderRequestDigest)fail('OPERATION_CONFLICT');
    if(version.status==='FAILED')fail('EXECUTION_BINDING_UNAVAILABLE',409);
    if(!object(version.snapshot)||digest(version.snapshot)!==version.requestDigest||
      !sameTask(version.snapshot.task??{},input.task))fail('SNAPSHOT_MISMATCH');
    if(version.receipt&&version.status!=='COMPLETED')fail('RECEIPT_MISMATCH');
    const access=makeAccess(auth,work,version);
    await access.assertCurrent();
    if(version.receipt){
      const files=await verifiedArtifacts(work,{receipt:version.receipt},auth,version);
      access.assertFiles(files);await access.assertCurrent();
    }
    const current=await auth.store.readAuthority(auth.ownerKey,auth.check),operation=current.operations[opKey];
    const selected=current.works[work.workId]?.versions.find(value=>value.version===version.version);
    if(!operation||digest(operation)!==digest(previous)||!selected||digest(selected)!==digest(version))fail('EXECUTION_BINDING_CHANGED',403);
    await access.assertCurrent();
    if(auth.session(input.task.sessionId).cwd!==cwd)fail('WORKSPACE_CHANGED',403);
    const sessionId=auth.caller.sessionId,grantRevision=work.grants[sessionId]?.revision;
    const binding=value=>digest({version:value.version,operationId:value.operationId,reservationId:value.reservationId,
      requestDigest:value.requestDigest,kind:value.kind,baseVersion:value.baseVersion??null,snapshot:value.snapshot,identities:value.identities??null});
    const originalBinding=binding(version);
    let currentAccess=access,currentVersionPin=digest(version);
    const assertCurrent=async()=>{
      access.check();
      const current=await auth.store.readAuthority(auth.ownerKey,()=>access.check()),selectedWork=current.works[work.workId];
      const selected=selectedWork?.versions.find(value=>value.version===version.version);
      if(!selectedWork||!sameTask(selectedWork.task,work.task)||selectedWork.cwd!==work.cwd||auth.session(input.task.sessionId).cwd!==cwd||
        !selected||selected.status==='FAILED'||binding(selected)!==originalBinding||
        version.receipt&&digest(selected.receipt??null)!==digest(version.receipt)||
        digest(current.operations[opKey]??null)!==digest(previous))fail('EXECUTION_BINDING_CHANGED',403);
      if(!selectedWork.grants[sessionId]?.enabled||selectedWork.grants[sessionId].revision!==grantRevision)fail('WORK_NOT_GRANTED',403);
      authorize(selectedWork,auth);
      const selectedPin=digest(selected);
      if(selectedPin!==currentVersionPin){
        const nextAccess=makeAccess(auth,selectedWork,selected);
        await nextAccess.assertCurrent();
        if(selected.receipt){
          const files=await verifiedArtifacts(selectedWork,{receipt:selected.receipt},auth,selected);
          nextAccess.assertFiles(files);
        }
        currentAccess=nextAccess;currentVersionPin=selectedPin;
      }
      await currentAccess.assertCurrent();access.check();
    };
    await assertCurrent();
    return {reservation:reservation(work,version,true),requestDigest:version.requestDigest,snapshot:structuredClone(version.snapshot),
      ...(version.identities?.inputAuthorityRevision===undefined?{}:{inputAuthorityRevision:version.identities.inputAuthorityRevision}),
      ...(version.identities?.inputUploadBindings===undefined?{}:{inputUploadBindings:json(version.identities.inputUploadBindings)}),
      ...(version.identities?.inputAuthorityDependencies===undefined?{}:{inputAuthorityDependencies:json(version.identities.inputAuthorityDependencies)}),assertCurrent};
  }
  function originalRenderVersion(state,reference,input,auth,cwd) {
    const work=state.works[reference.workId],version=work?.versions.find(row=>row.version===reference.version);
    if(!work||work.legacy||!version||!sameTask(work.task,input.task)||version.operationId!==input.operationId||
      !['make','repair'].includes(version.kind))fail('OPERATION_CONFLICT');
    authorize(work,auth);
    if(executionWorkspace(work,version)!==cwd)fail('WORKSPACE_CHANGED',403);
    return {work,version};
  }

  // Public status contains no renderer inputs, file paths, or authority to retry.
  async function readRenderOperation(input,caller,signal) {
    shape(input,['task','operationId']);shape(input.task,['sessionId','taskId']);
    if(![input.task.sessionId,input.task.taskId,input.operationId].every(value=>text(value)))fail('INVALID_REQUEST',400);
    const {state,auth,assertCurrent}=await preparationRead(input,caller,signal);
    const cwd=auth.session(input.task.sessionId).cwd;
    await assertCurrent();
    const reference=state.operations[digest(input.operationId)];
    if(!reference)return null;
    const {work,version}=originalRenderVersion(state,reference,input,{...auth,caller:caller??{sessionId:input.task.sessionId}},cwd);
    const failureCode=version.status==='FAILED'&&code(version.diagnostics?.findLast(row=>row.kind==='failed')?.code);
    return {task:{...work.task},operationId:version.operationId,workId:work.workId,version:version.version,
      reservationId:version.reservationId,kind:version.kind,status:version.status,...(failureCode?{failureCode}:{})};
  }

  async function reserveExecution(input, caller, signal, authoredCueRevision) {
    shape(input, ['task','operationId','kind','title','requestDigest'], ['baseVersion','identities','snapshot']);
    shape(input.task, ['sessionId','taskId']);
    // Render titles may retain authored line breaks; identifiers and generated
    // work requests keep their original single-line validation and length cap.
    const titleValid=['make','repair'].includes(input.kind)
      ? typeof input.title==='string'&&input.title.trim().length>0&&input.title.length<=512&&!/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(input.title)
      : text(input.title);
    if (![input.task.sessionId,input.task.taskId,input.operationId].every(v => text(v)) || !titleValid ||
        !['make','repair','generate'].includes(input.kind) || !HASH.test(input.requestDigest ?? '') ||
        (input.baseVersion !== undefined && (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < 1))) fail('INVALID_REQUEST', 400);
    const auth = capture(caller, signal, input.kind==='generate'), subject = auth.session(input.task.sessionId);
    const body = json(input), opKey = digest(input.operationId), inputDigest = digest(body);
    const copyOnly=body.snapshot?.reusedCovers!==undefined;

    // Reconstruct visible text independently before entering the synchronous store CAS.
    // The original preparation remains raw; only the execution snapshot is projected.
    const readDisplay=auth.bindings.readTaskDisplayInputs;
    let displayProof=null,displayStatePin,displayContent,preparedRenderer,readCapabilities,priorCueWords;
    const displayState=state=>({preparation:state.preparations?.[opKey]??null,
      inheritedPreparation:body.snapshot?.asr?.operationId?state.preparations?.[digest(body.snapshot.asr.operationId)]??null:null,
      work:Object.values(state.works).find(w=>sameTask(w.task,body.task))??null,operation:state.operations[opKey]??null});
    const checkDisplay=()=>{
      auth.check();signal?.throwIfAborted();
      if(digest(input)!==inputDigest||auth.bindings.readTaskDisplayInputs!==readDisplay)fail('DISPLAY_INPUT_SOURCE_CHANGED');
      if(readCapabilities&&auth.bindings.capabilities!==readCapabilities)fail('RENDERER_CHANGED');
      displayProof?.check();
    };
    if(['make','repair'].includes(body.kind)){
      const state=await auth.store.read(auth.ownerKey,auth.check);checkDisplay();
      const previous=state.operations[opKey];
      const historicalReplay=previous?.digest===inputDigest;
      if(historicalReplay){
        displayStatePin=digest(displayState(state));
        const frozen=state.works[previous.workId]?.versions.find(version=>version.version===previous.version);
        if(body.snapshot?.subtitleDisplay!==undefined||frozen?.identities?.displayOriginalContentSha256!==undefined){
          if(!frozen?.snapshot||digest(frozen.snapshot)!==body.requestDigest||!sameIdentity(frozen.snapshot,body.snapshot))fail('SNAPSHOT_MISMATCH');
          displayContent=json(frozen.snapshot.content);
        }
      }
      if(!historicalReplay&&!copyOnly){
        if(typeof readDisplay!=='function')fail('DISPLAY_INPUT_READER_UNAVAILABLE');
        displayStatePin=digest(displayState(state));
        const action=body.identities?.workActionRequest;
        if(action?.action==='reviseSubtitle'&&Array.isArray(action.replacements)&&action.replacements[0]?.endWordIndex===undefined){
          const work=state.works[action.workId],base=work?.versions.find(v=>v.version===body.baseVersion);
          const media=base?inheritedCoverVideo(work,base)?.version??base:null;
          if(media?.snapshot?.cueEdits?.some(row=>action.replacements.some(change=>change.wordIndex>=row.wordIndex&&change.wordIndex<=row.endWordIndex))){
            authorize(work,auth);
            const files=media.receipt?.artifacts.filter(file=>file.kind==='transcript'&&file.role==='final-subtitle')??[];
            if(files.length!==1)fail('SUBTITLE_CUE_TIMELINE_INVALID');
            const [file]=files,track=await readFactFile(work,media.receipt,file.path,file.sha256,auth,file.bytes);
            checkDisplay();
            if(track.binding?.snapshot?.workId!==work.workId||track.binding.snapshot.version!==media.version||!Array.isArray(track.words))fail('SUBTITLE_CUE_TIMELINE_INVALID');
            priorCueWords=track.words.map(word=>word.word);
          }
        }
        const preparation=state.preparations?.[opKey],attempt=preparation?.attempts.at(-1);
        let source=body.snapshot?.source,content=body.snapshot?.content,ingest=body.snapshot?.ingest,subtitleRevision=body.snapshot?.subtitleRevision??undefined,historicalProducer;
        if(preparation){
          const visual=preparation.selectionPlan?.basis==='VISUAL_FRAMES';
          if(!sameTask(preparation.task,body.task)||preparation.cwd!==subject.cwd||preparation.cancelled||
            (visual?attempt?.hostAdopted!==false||!['FAILED','TRANSCRIBED_NOT_QC'].includes(attempt.status)||attempt.result?.processSettled!==true
              :!attempt?.hostAdopted||attempt.status!=='TRANSCRIBED_NOT_QC'))fail('ASR_PREPARATION_NOT_ADOPTED');
          const selected=selectedRenderInputs(preparation);
          if(visual){
            if(preparation.selection.request.targets?.some(target=>target.kind==='subtitle')||preparation.selection.request.dialogueReview
              ||preparation.selection.selected.content.subtitleCues?.length)fail('SELECTION_VISUAL_SPEECH_REQUIRED');
          }
          readCapabilities=auth.bindings.capabilities;
          if(typeof readCapabilities!=='function')fail('RENDERER_CHANGED');
          const caps=await readCapabilities.call(auth.bindings,{signal});checkDisplay();
          preparedRenderer=caps?.rendererIdentity;
          if(!preparedRenderer||!sameIdentity(body.snapshot?.rendererIdentity,preparedRenderer))fail('RENDERER_CHANGED');
          source=selected.source;ingest=selected.ingest;
          // The owned preparation proves who produced the old ingest. Rendering
          // still uses the current trusted capability, independently of that history.
          if(ingest)historicalProducer=json({rendererIdentity:preparation.selection.rendererIdentity,runtime:preparation.selection.runtime});
          // Authored timing is the render source; ASR remains analysis evidence.
          content=visual||selected.content.subtitleCues?.length?selected.content:
            {...selected.content,transcripts:attempt.result.content.transcriptRefs,wav:attempt.result.content.wav};
          const dialogue=preparation.selectionPlan?.dialogue;
          const contextual=dialogue?.contextProposalCount??dialogue?.corrections.filter(change=>change.evidence.kind==='CONTEXT_ONLY'&&change.text!==change.originalText).length??0;
          const replacements=(dialogue?.corrections??[])
            .filter(change=>change.text!==change.originalText&&(change.evidence.kind!=='CONTEXT_ONLY'
              ||contextual<=PLAN_LIMITS.contextCorrections&&contextCorrectionApplies(change.originalText,change.text,change.evidence.context)))
            .map(change=>({wordIndex:change.wordIndex,text:change.text}));
          subtitleRevision=replacements.length?{originalMaster:{path:source.path,sha256:source.sha256},baseTranscriptRefs:content.transcripts,replacements}:undefined;
        }
        if(!preparation&&body.kind==='repair'&&ingest){
          const work=Object.values(state.works).find(item=>sameTask(item.task,body.task)),base=work?.versions.find(version=>version.version===body.baseVersion);
          if(work&&base){
            authorize(work,auth);
            const request=body.identities?.workActionRequest;
            const sourceVersion=request?.action==='reviseSubtitle'||request?.musicOnly===true?inheritedCoverVideo(work,base)?.version:null;
            // A cover-only version inherits its media from that ancestor; its own sealed request never produced this ingest.
            const producerBase=sourceVersion??base;
            const inherited=inheritedAsr(state,work,sourceVersion??base,auth,body.snapshot);
            if(inherited){
              if(!sameIdentity(body.snapshot.asr??null,inherited.evidence))fail('ASR_EVIDENCE_CONFLICT');
              const original=state.preparations[digest(inherited.evidence.operationId)];
              historicalProducer={rendererIdentity:json(original.selection.rendererIdentity),runtime:json(original.selection.runtime)};
            }
            if(!historicalProducer&&producerBase?.receipt&&typeof producerBase.receipt.facts?.requestFileSha256==='string'){
              const original=await readFactFile(work,producerBase.receipt,'render-request.json',producerBase.receipt.facts.requestFileSha256,auth);
              if(original.requestSha256!==producerBase.receipt.request_sha256||
                !sameIdentity(original.snapshot?.rendererIdentity,producerBase.snapshot.rendererIdentity)||
                !sameIdentity(original.snapshot?.ingest??null,ingest))fail('RENDER_REQUEST_CHANGED');
              historicalProducer={rendererIdentity:json(original.snapshot.rendererIdentity),runtime:json(original.runtime)};
            }
          }
        }
        displayProof=await readDisplay.call(auth.bindings,{mode:'final',targets:json(body.snapshot.targets),task:json(body.task),operationId:body.operationId,
          source:json(source),content:json(content),...((preparation?.selectionPlan??body.snapshot.dialoguePlan)?.dialogue?{sentenceEnds:(preparation?.selectionPlan??body.snapshot.dialoguePlan).dialogue.sentences.map(sentence=>sentence.lastWordIndex)}:{}),...(ingest?{ingest:json(ingest)}:{}),...(subtitleRevision===undefined?{}:{subtitleRevision:json(subtitleRevision)})},
          auth.captured,{signal:signal??new AbortController().signal,...(historicalProducer?{historicalProducer}:{}),assertCurrent:async()=>{
            checkDisplay();if(auth.session(body.task.sessionId).cwd!==subject.cwd)fail('WORKSPACE_CHANGED');
          }});
        checkDisplay();
        if(displayProof){
          await displayProof.assertCurrent();checkDisplay();
          displayContent=json(displayProof.content);
          if(body.title!==(displayContent.title||body.task.taskId)||!sameIdentity(body.snapshot?.content??null,displayContent)||
            !sameIdentity(body.snapshot?.subtitleDisplay??null,displayProof.subtitleDisplay??null))fail('DISPLAY_PROJECTION_CHANGED');
          if(Object.hasOwn(body.identities??{},'displayOriginalContentSha256'))fail('DISPLAY_PROJECTION_CHANGED');
          if(preparation)body.identities={...body.identities,displayOriginalContentSha256:digest(content)};
        }else if(body.snapshot?.subtitleDisplay!==undefined)fail('DISPLAY_PROJECTION_CHANGED');
      }
    }
    return auth.store.update(auth.ownerKey, auth.check, state => {
      checkDisplay();
      if(displayStatePin!==undefined&&digest(displayState(state))!==displayStatePin)fail('DISPLAY_INPUT_SOURCE_CHANGED');
      if(auth.session(input.task.sessionId).cwd!==subject.cwd)fail('WORKSPACE_CHANGED');
      const taskWork=Object.values(state.works).find(w=>sameTask(w.task,input.task));
      const moved=body.identities?.executionCwd;
      if(moved!==undefined&&(moved!==subject.cwd||!['make','repair'].includes(input.kind)
        ||typeof body.snapshot?.outputDirectory!=='string'||!isAbsolute(body.snapshot.outputDirectory)))fail('EXECUTION_BINDING_CHANGED');
      if(taskWork&&taskWork.cwd!==subject.cwd&&!registeredWorkspace(taskWork,auth,subject.cwd)) {
        const base=taskWork.versions.find(v=>v.version===input.baseVersion);
        if(!originalLocalConversation(taskWork,auth)||input.kind!=='repair'||moved!==subject.cwd
          ||base?.status!=='COMPLETED'||!base.receipt||taskWork.versions.some(v=>!['COMPLETED','FAILED'].includes(v.status))
          ||Object.values(state.preparations??{}).some(p=>sameTask(p.task,input.task)&&p.render===null&&(p.attempts.at(-1)?.result?.processSettled!==true||!p.cancelled&&p.attempts.at(-1)?.status!=='FAILED')))fail('WORKSPACE_CHANGED');
        auth.workspaceRevisionWorkId=taskWork.workId;
      }
      if(caller&&caller.sessionId!==input.task.sessionId&&(!taskWork||input.kind!=='repair'||input.baseVersion===undefined))fail('WORK_NOT_GRANTED',403);
      const preparation=state.preparations?.[opKey],attempt=preparation?.attempts.at(-1);
      const needsPauseAsr=Boolean(body.snapshot?.content?.subtitleCues?.length&&body.snapshot.editing&&body.snapshot.editing.pause!=='preserve');
      if(state.operations[opKey]?.digest!==inputDigest&&needsPauseAsr!==(body.snapshot?.pauseAsr!==undefined))fail('ASR_EVIDENCE_CONFLICT');
      if(preparation) {
        if(!sameTask(preparation.task,input.task)||preparation.cwd!==subject.cwd)fail('ASR_PREPARATION_CONFLICT');
        if(preparation.cancelled)fail('ASR_PREPARATION_CANCELLED');
        const visual=preparation.selectionPlan?.basis==='VISUAL_FRAMES';
        if(visual){
          if(preparation.selection.request.targets?.some(target=>target.kind==='subtitle')||preparation.selection.request.dialogueReview
            ||preparation.selection.selected.content.subtitleCues?.length)fail('SELECTION_VISUAL_SPEECH_REQUIRED');
          if(attempt?.hostAdopted!==false||!['FAILED','TRANSCRIBED_NOT_QC'].includes(attempt.status)||attempt.result?.processSettled!==true
            ||body.snapshot?.asr!==undefined)fail('ASR_EVIDENCE_CONFLICT');
        }else{
          if(!attempt?.hostAdopted||attempt.status!=='TRANSCRIBED_NOT_QC')fail('ASR_PREPARATION_NOT_ADOPTED');
          asrReview(body.snapshot?.asr);
          if(!sameIdentity(body.snapshot.asr,attempt.evidence))fail('ASR_EVIDENCE_CONFLICT');
        }
        const saved=preparation.selection,selected=selectedRenderInputs(preparation),snapshot=body.snapshot;
        if(snapshot.pauseAsr!==undefined&&(!sameIdentity(saved.request.lockedDialogue??null,snapshot.lockedDialogue??null)
          ||!sameIdentity(snapshot.pauseAsr,{transcripts:attempt.result.content.transcriptRefs,wav:attempt.result.content.wav})))fail('ASR_EVIDENCE_CONFLICT');
        // Mirror only the old absent-loudness semantics in the new render snapshot.
        // The stored selection and every failed attempt remain unchanged.
        if(selected.editing?.audio&&!Object.hasOwn(selected.editing.audio,'loudness')) {
          if(!selected.ingest||!selected.styles.editing?.audio||Object.hasOwn(selected.styles.editing.audio,'loudness')||
            preparation.attempts.length<2||!attempt.failureObservation||attempt.result?.processSettled!==true)fail('ASR_SELECTION_CHANGED');
          const loudness={enabled:false,integratedLufs:-16,truePeakDbtp:-1.5,lra:11};
          selected.styles.editing.audio.loudness={...loudness};selected.editing.audio.loudness={...loudness};
        }
        const asrContent=visual?selected.content:{...selected.content,transcripts:attempt.result.content.transcriptRefs,wav:attempt.result.content.wav};
        const previous=state.operations[opKey],frozenWork=previous&&state.works[previous.workId];
        const frozen=frozenWork?.versions.find(version=>version.version===previous.version);
        // Old authored reservations also froze ASR references. Admit only that exact
        // original snapshot, independently matched to the still-current preparation.
        const legacyReplay=previous?.digest===inputDigest&&frozenWork===taskWork&&
          sameTask(frozen?.snapshot?.task??{},body.task)&&frozen?.snapshot?.subtitleDisplay===undefined&&
          frozen?.identities?.displayOriginalContentSha256===undefined&&
          (frozen?.operationId===undefined||frozen.operationId===body.operationId)&&
          (frozen?.requestDigest===undefined||frozen.requestDigest===body.requestDigest)&&
          (frozen?.kind===undefined||frozen.kind===body.kind)&&
          digest(frozen?.snapshot??null)===body.requestDigest&&sameIdentity(frozen.snapshot,snapshot)&&
          sameIdentity(snapshot.content,asrContent);
        const expectedContent=selected.content.subtitleCues?.length&&!legacyReplay?selected.content:asrContent;
        // Bind first-final text changes to the already validated original selection.
        // Apply eligible task-material corrections without changing their evidence;
        // the frozen plan must match so missing/changed corrections cannot silently render.
        // Match the Engine's render-only dialogue projection. Cover and other planning
        // metadata stay in the preparation; every render-bound dialogue field remains exact.
        const dialoguePlan=preparation.selectionPlan?.dialogue?{
          attemptId:preparation.selectionPlan.attemptId,
          transcriptSha256:preparation.selectionPlan.transcriptSha256,
          ranges:structuredClone(preparation.selectionPlan.ranges),
          reason:preparation.selectionPlan.reason,
          dialogue:structuredClone(preparation.selectionPlan.dialogue),
        }:null;
        const dialogue=dialoguePlan?.dialogue;
        const contextual=dialogue?.contextProposalCount??dialogue?.corrections.filter(change=>change.evidence.kind==='CONTEXT_ONLY'&&change.text!==change.originalText).length??0;
        const replacements=(dialogue?.corrections??[])
          .filter(change=>change.text!==change.originalText&&(change.evidence.kind!=='CONTEXT_ONLY'
            ||contextual<=PLAN_LIMITS.contextCorrections&&contextCorrectionApplies(change.originalText,change.text,change.evidence.context)))
          .map(change=>({wordIndex:change.wordIndex,text:change.text}));
        const subtitleRevision=replacements.length?{originalMaster:{path:selected.source.path,sha256:selected.source.sha256},
          baseTranscriptRefs:expectedContent.transcripts,replacements}:null;
        for(const [key,value] of Object.entries({source:selected.source,styles:selected.styles,ingest:selected.ingest??null,composition:selected.composition??null,
          editing:selected.editing??null,content:displayContent??expectedContent,rendererIdentity:preparedRenderer??frozen?.snapshot?.rendererIdentity,
          targets:saved.request.targets,draftRefs:saved.request.draftRefs??[],outputDirectory:saved.request.outputDirectory??null,redoOfVersion:saved.request.redoOfVersion??null,subtitleRevision,dialoguePlan,
          ...(visual?{clip:visualFullSourceProjection(saved.request,saved.selected,preparation.selectionPlan)?.clip??saved.request.clip??null}:{})}))
          if(!sameIdentity(snapshot[key]??null,value))fail('ASR_SELECTION_CHANGED');
        // Installation paths may change; the runtime roles and chosen font bytes stay bound.
        const sameRuntime = sameIdentity(Object.fromEntries(Object.entries(snapshot.runtime??{}).map(([role,pin])=>[role,pin.sha256])),
          Object.fromEntries(Object.entries(saved.runtime??{}).map(([role,pin])=>[role,pin.sha256])));
        // A completed speech preparation may cross the audited desktop re-signing. Execute only
        // the currently bound binaries, after the independent renderer and ingest checks above.
        const signedRuntime = !sameRuntime && !visual && attempt.result?.processSettled===true &&
          attempt.result.emptyResult===false && auth.bindings.canReadSealedSelection?.(saved)===true &&
          sameIdentity(snapshot.runtime,auth.bindings.runtime);
        if((!sameRuntime&&!signedRuntime)||
          !sameIdentity(snapshot.fonts?.map(({fontId,faceIndex,sha256})=>({fontId,faceIndex,sha256})),
            selected.fonts?.map(({fontId,faceIndex,sha256})=>({fontId,faceIndex,sha256}))))fail('ASR_SELECTION_CHANGED');
      } else {
        const base=taskWork?.versions.find(v=>v.version===input.baseVersion),workAction=body.identities?.workActionRequest;
        if(body.snapshot?.pauseAsr!==undefined){
          const inherited=base&&inheritedAsr(state,taskWork,base,auth,body.snapshot);
          if(!inherited||!sameIdentity(body.snapshot.pauseAsr,inherited.pauseAsr??null)||!sameIdentity(body.snapshot.asr??null,inherited.evidence))fail('ASR_EVIDENCE_CONFLICT');
        }
        if(workAction!==undefined&&body.snapshot?.asr!==undefined) {
          // Receipt-backed repair and word correction retain their checked clean-master path.
          validateActionRequest(workAction,false);
          const failed=base?.status==='FAILED'&&!base.receipt&&workAction.action==='repair'
            ?inheritedAsr(state,taskWork,base,auth,body.snapshot):undefined;
          const sourceVersion=(workAction.action==='reviseSubtitle'||workAction.musicOnly===true)&&base?inheritedCoverVideo(taskWork,base)?.version:null;
          const original=(sourceVersion??base)?.receipt?.facts?.asr??failed?.evidence;
          if(input.kind!=='repair'||!['repair','reviseSubtitle'].includes(workAction.action)||workAction.workId!==taskWork?.workId||
            workAction.version!==input.baseVersion||workAction.operationId!==input.operationId||!original||!sameIdentity(original,body.snapshot.asr))fail('ASR_EVIDENCE_CONFLICT');
          if(failed&&(!sameAsrInputs(body.snapshot,failed)||!sameIdentity(body.snapshot.sourceBinding??null,failed.sourceBinding)))fail('ASR_EVIDENCE_CONFLICT');
          asrReview(original);asrReview(body.snapshot.asr);
        } else {
          if(taskWork)authorize(taskWork,auth);
          const inherited=input.kind==='repair'&&base?inheritedAsr(state,taskWork,base,auth,body.snapshot):undefined;
          const matches=inherited&&sameAsrInputs(body.snapshot,inherited);
          if(body.snapshot?.asr!==undefined||matches) {
            if(!matches||!sameIdentity(body.snapshot?.asr??null,inherited.evidence)||
              !sameIdentity(body.snapshot?.sourceBinding??null,inherited.sourceBinding))fail('ASR_EVIDENCE_CONFLICT');
          }
        }
      }
      const previous = state.operations[opKey];
      if (previous) {
        if (previous.digest !== inputDigest) fail('OPERATION_CONFLICT');
        const work = state.works[previous.workId];
        authorize(work, auth);
        return reservation(work, work.versions.find(v => v.version === previous.version), true);
      }
      if(Object.hasOwn(input.identities??{},'displayOriginalContentSha256'))fail('DISPLAY_PROJECTION_CHANGED');
      // New formal executions freeze the exact intent; historical operation replay remains above this guard.
      if (['make','repair'].includes(input.kind)) {
        if (!object(body.snapshot)||digest(body.snapshot)!==input.requestDigest||!sameTask(body.snapshot.task??{},input.task)) fail('SNAPSHOT_MISMATCH');
        if (input.kind==='repair'&&(!taskWork||taskWork.legacy||input.baseVersion===undefined||!taskWork.versions.some(v=>v.version===input.baseVersion))) fail('VERSION_NOT_FOUND',404);
        if (input.kind==='make'&&input.baseVersion!==undefined) fail('INVALID_REQUEST',400);
        if ((body.snapshot.redoOfVersion??null)!==(input.baseVersion??null)) fail('SNAPSHOT_MISMATCH');
        // A generated video is edited as a version of its own generation work. Rendering it under another task of the
        // same conversation would file the result, its covers and its publish manifest under that other work.
        const sources=[body.snapshot.source?.sha256,body.snapshot.ingest?.originalSource?.sha256].filter(value=>HASH.test(value??''));
        if (input.kind==='make'&&Object.values(state.works).some(other=>!other.legacy&&other.task.sessionId===input.task.sessionId&&!sameTask(other.task,input.task)
          &&other.versions.some(v=>v.kind==='generate'&&v.artifacts.some(file=>file.kind==='video'&&sources.includes(file.sha256))))) fail('SOURCE_WORK_MISMATCH',409);
      }
      let work = taskWork;
      if (work) {
        authorize(work, auth);
      } else {
        const time = stamp(now), sequence = (state.days[time.localDate] ?? 0) + 1;
        if (!Number.isSafeInteger(sequence)) fail('NUMBER_LIMIT');
        state.days[time.localDate] = sequence;
        work = { workId: randomUUID(), displayId: time.localDate + String(sequence).padStart(4,'0'), title: input.title,
          ...time, task: json(input.task), cwd: subject.cwd, grants: {}, versions: [] };
        grant(work,input.task.sessionId,true);
        state.works[work.workId] = work;
      }
      if (input.baseVersion !== undefined && !work.versions.some(v => v.version === input.baseVersion)) fail('VERSION_NOT_FOUND', 404);
      const version = { version: (work.versions.at(-1)?.version ?? 0) + 1, reservationId: randomUUID(),
        operationId: input.operationId, requestDigest: input.requestDigest, kind: input.kind, status: 'RESERVED',
        startedAt: new Date(now()).toISOString(), completedAt: null, artifacts: [], publishing: [], diagnostics: [],
        ...(input.baseVersion === undefined ? {} : { baseVersion: input.baseVersion }),
        ...(body.identities ? { identities: body.identities } : {}), ...(body.snapshot ? { snapshot: body.snapshot } : {}) };
      if(version.identities?.workActionRequest?.coverRevision!==undefined||copyOnly){
        if(copyOnly&&version.identities?.workActionRequest?.coverRevision===undefined)fail('COVER_VERSION_BINDING_INVALID');
        validateActionRequest(version.identities.workActionRequest,false);
        inheritedCoverVideo(work,version,{pending:true});
        inheritedCopyCovers(work,version);
      }
      const action=version.identities?.workActionRequest;
      const base=work.versions.find(v=>v.version===version.baseVersion);
      const media=(action?.action==='reviseSubtitle'||action?.musicOnly===true)&&base?inheritedCoverVideo(work,base)?.version??base:base;
      const lineChanges=action?.replacements?.filter(row=>Object.hasOwn(row,'endWordIndex'))??[];
      const authoredRevision=action?.action==='reviseSubtitle'&&lineChanges.length>0
        &&media?.snapshot?.subtitleDisplay?.basis==='AUTHORED_CUES';
      if(authoredRevision){
        validateActionRequest(action,false);
        const cues=version.snapshot?.content?.subtitleCues;
        if(version.kind!=='repair'||action.workId!==work.workId||action.version!==version.baseVersion||
          action.operationId!==version.operationId||media.status!=='COMPLETED'||!media.receipt||
          media.snapshot.cueEdits!==undefined||version.snapshot?.cueEdits!==undefined||
          version.snapshot?.subtitleDisplay?.basis!=='AUTHORED_CUES'||!Array.isArray(cues)||!cues.length||
          !sameIdentity(authoredCueRevision??null,{
            baseReservationId:media.reservationId,baseRequestDigest:media.requestDigest,
            actionSha256:digest(action),cuesSha256:digest(cues),
          }))fail('SUBTITLE_CUE_BINDING_INVALID');
      }else if(authoredCueRevision!==undefined)fail('SUBTITLE_CUE_BINDING_INVALID');
      else if(version.snapshot?.cueEdits!==undefined||lineChanges.length||(action?.action==='reviseSubtitle'||action?.musicOnly===true)&&media?.snapshot?.cueEdits){
        if(!media||version.kind!=='repair'||!action||action.coverRevision!==undefined||action.workId!==work.workId||
          action.version!==version.baseVersion||action.operationId!==version.operationId)fail('SUBTITLE_CUE_BINDING_INVALID');
        validateActionRequest(action,false);
        const carried=(media.snapshot?.cueEdits??[]).filter(old=>!lineChanges.some(row=>row.wordIndex<=old.endWordIndex&&old.wordIndex<=row.endWordIndex));
        const expected=priorCueWords?reconcileSubtitleCueWords(carried,action.replacements,priorCueWords):[...carried,...lineChanges].sort((a,b)=>a.wordIndex-b.wordIndex);
        if(!expected.length||!sameIdentity(expected,version.snapshot?.cueEdits??null))fail('SUBTITLE_CUE_BINDING_INVALID');
      }
      if(version.snapshot?.subtitleCoverPins!==undefined)inheritedCopyCovers(work,version);
      work.versions.push(version);
      work.updatedAt=version.startedAt;
      state.operations[opKey] = { workId: work.workId, version: version.version, digest: inputDigest };
      if(preparation)preparation.render={workId:work.workId,version:version.version,reservationId:version.reservationId};
      return reservation(work, version, false);
    });
  }
  // T6-PRELOAD-01 (r6): one read proves a published leaf.
  // The publication has already proved this leaf's physical identity and the hash that belongs to
  // it. The bytes are read once and the hash is computed from the very buffer that is parsed, so
  // the leaf is no longer read a second time only to hash it again. The identity is proved before
  // and after the read, the file is still opened without following links, and the content still
  // has to match the recorded hash. Nothing is skipped: only the repeated read is gone.
  async function readProvenLeaf(file,pin,auth) {
    // T6-PRELOAD-01 (r6): the original pin's complete identity is proved before the file descriptor
    // is opened, and the opened descriptor's own physical identity is proved again before a single
    // byte is read. The size limit stays in force, so nothing is skipped to save time.
    const info=lstatSync(file.realPath,{bigint:true});auth.check();
    fact(info.isFile()&&info.nlink===1n&&file.size<=32*1024*1024
      &&deliveryFileIdentityMatches(pin.identity,deliveryFileIdentity(info)));
    const handle=await open(file.realPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try {
      const before=await handle.stat({bigint:true});auth.check();
      // Every field of the original pin is checked against the opened descriptor before the read.
      fact(before.isFile()&&before.nlink===1n&&BigInt(file.size)===before.size
        &&deliveryFileIdentityMatches(pin.identity,deliveryFileIdentity(before)));
      const bytes=await handle.readFile();auth.check();
      const after=await handle.stat({bigint:true});auth.check();
      fact(deliveryFileIdentityMatches(pin.identity,deliveryFileIdentity(after))&&
        deliveryFileIdentityMatches(pin.identity,deliveryFileIdentity(lstatSync(file.realPath,{bigint:true}))));
      fact(bytes.length===file.size&&createHash('sha256').update(bytes).digest('hex')===pin.sha256);
      return bytes;
    } finally {await handle.close();auth.check();}
  }
  async function readFactFile(work,receipt,path,expected,auth,expectedBytes,format='json') {
    fact(text(path,1024)&&!isAbsolute(path)&&!path.split(/[\\/]/).includes('..')&&
      (HASH.test(expected??'')||expected===null&&path==='host-request.json'));
    const published=auth.publications?.get(receipt.output_root);
    // T6-PRELOAD-01 (r6): the reuse of the verified original registration is allowed only for a
    // recorded identity read of the subtitle evidence. Every other read keeps the original proof.
    const reuse=auth.reuseProvenRegistration===true;
    const publishedPin=published?.assertFile(join(receipt.output_root,path),expected??published.files.get(join(receipt.output_root,path))?.sha256,'evidence');
    const file=await resolveDeliveryFile(work.cwd,deliveryArtifactPath(work.cwd,receipt.output_root,path),'data','本地渲染证据');auth.check();
    if(publishedPin&&!deliveryFileIdentityMatches(publishedPin.identity,file.identity))fail('FILE_IDENTITY_CHANGED');
    if(format!=='json'){
      fact(HASH.test(expected??'')&&(format==='pin'||format==='text')&&(expectedBytes===undefined||file.size===expectedBytes)
        &&(format!=='text'||file.size<=32*1024*1024));
      // T6-PRELOAD-01 (r6): the reuse of the verified original registration is limited to the real
      // cue measurement images: a pin whose publication leaf carries the evidence capability and is
      // an image. Every other pin, and any leaf with a different capability, keeps the original
      // verification. A reused pin needs no content, so its bytes are not read again at all. The
      // recorded hash still has to be the one the caller asked for, and every leaf is still proved
      // on its own.
      if(reuse&&publishedPin&&format==='pin'&&publishedPin.sha256===expected
        &&publishedPin.capability==='evidence'&&path.endsWith('.png')){
        published.assertFile(file.realPath,expected,'evidence');auth.check();
        return undefined;
      }
      const reader=await openVerifiedDeliveryFile({...file,sha256:expected,...(publishedPin?{identity:publishedPin.identity}:{})},pathPolicy,
        async()=>auth.check());
      try{const bytes=format==='text'?await reader.handle.readFile():undefined;await reader.assertCurrent();published?.assertFile(file.realPath,expected,'evidence');
        fact(bytes===undefined||bytes.length===file.size&&bytes.length<=32*1024*1024);
        return bytes===undefined?undefined:new TextDecoder('utf8',{fatal:true}).decode(bytes);
      }finally{await reader.close();auth.check();}
    }
    if(publishedPin){
      if(reuse){
        // T6-PRELOAD-01 (r6): the bytes are read once and proved from the very buffer that is parsed,
        // so the leaf is not read a second time only to hash it again. The original identity is proved
        // before the read, the recorded hash is proved from the read bytes, and the path is proved again.
        fact(file.size<=32*1024*1024&&(expectedBytes===undefined||file.size===expectedBytes));
        const bytes=await readProvenLeaf(file,publishedPin,auth);
        published.assertFile(file.realPath,publishedPin.sha256,'evidence');
        let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{fail('INVALID_RENDER_FACTS',400);}fact(object(value));return value;
      }
      const reader=await openVerifiedDeliveryFile({...file,sha256:publishedPin.sha256,identity:publishedPin.identity},pathPolicy,async()=>auth.check());
      try{fact(file.size<=32*1024*1024&&(expectedBytes===undefined||file.size===expectedBytes));const bytes=await reader.handle.readFile();await reader.assertCurrent();published.assertFile(file.realPath,publishedPin.sha256,'evidence');
        let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{fail('INVALID_RENDER_FACTS',400);}fact(object(value));return value;
      }finally{await reader.close();}
    }
    const handle=await open(file.realPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try {
      const stat=await handle.stat();auth.check();
      fact(stat.isFile()&&stat.nlink===1&&stat.size<=32*1024*1024&&(expectedBytes===undefined||stat.size===expectedBytes));
      const bytes=await handle.readFile();auth.check();
      fact(bytes.length===stat.size&&(expected===null||createHash('sha256').update(bytes).digest('hex')===expected));
      let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{fail('INVALID_RENDER_FACTS',400);}
      fact(object(value));return value;
    } finally {await handle.close();auth.check();}
  }

  // T6-PRELOAD-01 (r5): the cut points of an authored-cue version are derived from the upstream
  // authored-word transcription of this work's own version chain root. The cheap freshness read
  // proves that source with the same pins the real derivation uses: the chain itself, the root
  // transcription and the two small sealed JSONs of this version. Nothing is derived here, so the
  // expensive authored derivation never runs on a freshness read.
  async function cutSourceProof(work,version,receipt,check) {
    const chain=[version.version],seen=new Set(chain);
    let current=version;
    for(;;){
      const snapshot=current.snapshot??{};
      const declared=typeof snapshot.redoOfVersion==='number'?snapshot.redoOfVersion:current.receipt?.redo_of_version;
      if(declared===null||declared===undefined)break;
      if(!Number.isSafeInteger(declared)||declared<1||declared>=current.version||seen.has(declared))
        return {ok:false,code:'SUBTITLE_SPLIT_EVIDENCE_VERSION_MISMATCH',chain,witness:null};
      const prior=work.versions.find(item=>item.version===declared);
      if(!prior)return {ok:false,code:'SUBTITLE_SPLIT_EVIDENCE_VERSION_MISMATCH',chain,witness:null};
      seen.add(declared);chain.push(declared);current=prior;
    }
    const root=current.snapshot??{},rootContent=root.content??{};
    const transcripts=rootContent.transcripts,wav=rootContent.wav;
    const sourceFile=item=>!!item&&typeof item.path==='string'&&isAbsolute(item.path)&&HASH.test(item.sha256??'');
    // A root without an upstream transcription never had cut points: nothing is revoked by it.
    if(!Array.isArray(transcripts)||!transcripts.length||!transcripts.every(sourceFile)||!sourceFile(wav))
      return {ok:false,code:'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE',absent:true,chain,witness:null};
    // The upstream transcription is pinned by its own bytes: a missing or replaced file is not this source.
    for(const ref of transcripts){
      let pinned;
      try{await check();pinned=await sha256File(ref.path,pathPolicy);await check();}
      catch(error){return {ok:false,code:error?.code==='FILE_MISSING'?'ENOENT':'SOURCE_CHANGED',chain,witness:null};}
      if(pinned!==ref.sha256)return {ok:false,code:'SOURCE_CHANGED',chain,witness:null};
    }
    // The two small sealed JSONs of this version are the other half of the cut source.
    const documents=[];
    for(const role of ['mapped-transcript','editing']){
      const matches=(receipt?.artifacts??[]).filter(item=>item.role===role);
      if(matches.length!==1)return {ok:false,code:'TIMELINE_NOT_VERIFIED',chain,witness:null};
      const artifact=matches[0];
      let pinned;
      try{
        await check();
        pinned=await sha256File(resolve(work.cwd,deliveryArtifactPath(work.cwd,receipt.output_root,artifact.path)),pathPolicy);
        await check();
      }catch(error){return {ok:false,code:'SOURCE_CHANGED',chain,witness:null};}
      if(pinned!==artifact.sha256)return {ok:false,code:'SOURCE_CHANGED',chain,witness:null};
      documents.push([role,artifact.sha256]);
    }
    // The frame rate of this version is sealed with the request revision. Without it the real
    // derivation has no cut point either, so the cheap read must not confirm one.
    const rate=version.snapshot?.ingest?.clock?.frameRate;
    if(!Number.isFinite(rate?.numerator)||!Number.isFinite(rate?.denominator)||rate.denominator<=0)
      return {ok:false,code:'NO_WORD_EVIDENCE',chain,witness:null};
    return {ok:true,code:null,chain,witness:digest({
      chain,source:version.snapshot?.source?.sha256??null,wav:wav.sha256,
      transcripts:transcripts.map(item=>item.sha256),documents,
      frameRate:version.snapshot?.ingest?.clock?.frameRate??null,snapshot:receipt?.snapshot?.sha256??null})};
  }

  async function boundRenderInput(work,version,receipt,auth,requireHost=false) {
    fact(object(version.snapshot)&&digest(version.snapshot)===version.requestDigest&&sameTask(version.snapshot.task??{},work.task));
    const outputRoot=version.snapshot.outputDirectory??join(work.cwd,'media-output');
    fact(isAbsolute(canonicalDeliveryPath(outputRoot))&&dirname(receipt.output_root)===outputRoot);
    const runs=createHostRuns(outputRoot,{userSelectedRoot:version.snapshot.outputDirectory!==undefined});
    if(auth.publications?.has(receipt.output_root))auth.publications.get(receipt.output_root).check();
    else runs.assertOwned(receipt.output_root,{allowFinished:true});
    factShape(receipt.snapshot,['id','sha256','path','file_sha256']);
    fact(receipt.snapshot.path==='snapshot.json'&&HASH.test(receipt.snapshot.sha256??'')&&HASH.test(receipt.request_sha256??'')
      &&isAbsolute(receipt.output_root??''));
    const snapshot=await readFactFile(work,receipt,receipt.snapshot.path,receipt.snapshot.file_sha256,auth);
    const {sha256,...unsignedSnapshot}=snapshot;
    fact(sha256===receipt.snapshot.sha256&&digest(unsignedSnapshot)===sha256&&snapshot.id===receipt.snapshot.id&&snapshot.ownerKey===auth.ownerKey&&
      snapshot.workId===work.workId&&snapshot.displayId===work.displayId&&snapshot.operationId===version.operationId&&snapshot.reservationId===version.reservationId&&
      snapshot.sessionId===work.task.sessionId&&snapshot.taskId===work.task.taskId&&snapshot.version===version.version);
    for(const key of ['targets','draftRefs','styles','fonts','rendererIdentity','outputDirectory','ingest','composition','dialoguePlan'])fact(digest(snapshot[key]??null)===digest(version.snapshot[key]??null));
    const request=await readFactFile(work,receipt,'render-request.json',receipt.facts.requestFileSha256,auth);
    const {requestSha256,...unsignedRequest}=request;
    fact(request.schemaVersion===1&&request.mode==='final'&&request.outputRoot===receipt.output_root&&requestSha256===receipt.request_sha256&&object(request.snapshot)&&
      digest(unsignedRequest)===receipt.request_sha256&&digest(request.snapshot)===digest(snapshot));
    for(const key of ['source','content','editing','runtime','subtitleRevision','subtitleDisplay','clip','reusedCovers','coverSource','pauseAsr'])fact(digest(request[key]??null)===digest(version.snapshot[key]??null));
    if(requireHost) {
      const host=await readFactFile(work,receipt,'host-request.json',null,auth),{requestSha256:ignored,...hostBody}=host;
      fact((ignored===undefined||ignored===receipt.request_sha256)&&digest(hostBody)===receipt.request_sha256&&digest(hostBody)===digest(unsignedRequest));
    }
    if(auth.publications?.has(receipt.output_root))auth.publications.get(receipt.output_root).check();
    else runs.assertOwned(receipt.output_root,{allowFinished:true});
    return {request,snapshot};
  }
  // T6-PRELOAD-01 (r5): the registered publication is proved by the identity it already carries.
  // The confirmation receipt, its five writer records, the manifest and the whole parent chain are
  // still read and checked, and every leaf keeps its own identity. Only the repeated content read of
  // the registered media is left out. A replaced leaf keeps a different identity and stays refused.
  // A device number that changed across boots is accepted only through the one-to-one old/new
  // mapping the byte proof uses, so a real renumbering passes and a split or merged device refuses.
  async function verifyPublicationIdentity(value,work,version,ownerKey,check,receipt) {
    const invalid=()=>{throw Object.assign(new Error('ARTIFACT_PUBLICATION_INVALID'),{code:'ARTIFACT_PUBLICATION_INVALID'});};
    const {access,identityAt}=await publicationIdentityAccess(value,work,version,ownerKey,check,receipt);
    const readReceipt=async pin=>{
      const identity=identityAt(pin.path);
      if(!identity)invalid();
      const bytes=await readPublicationBytes(pin.path,{...pin,identity},check);
      if(createHash('sha256').update(bytes).digest('hex')!==pin.sha256)invalid();
      return bytes;
    };
    for(const record of value.confirmation.records)await readReceipt(record);
    const proof=await readReceipt(value.confirmation.proof);
    let parsed;try{parsed=JSON.parse(proof.toString('utf8'));}catch{invalid();}
    if(canonical(parsed)!==canonical(value.confirmation.result))invalid();
    await readReceipt(value.manifest);
    access.assertFiles();
    return access;
  }
  async function verifyRenderFacts(work,version,receipt,auth,{replacingCovers=[],recorded=false,contentProof='full'}={}) {
    // All per-file accesses from this request share the completed byte proof,
    // not their token/file checks. A fresh capture has a fresh publications map.
    // The proof scope is part of the binding: an identity proof never serves a byte proof.
    const binding=version.artifactPublication?digest([auth.ownerKey,work.workId,version.version,version.requestDigest,
      version.snapshot,receipt,version.artifactPublication,replacingCovers,recorded,contentProof]):null;
    const verify=()=>readRenderFacts(work,version,receipt,auth,{replacingCovers,recorded,contentProof},binding);
    if(!binding||!recorded||contentProof!=='identity'||replacingCovers.length)return verify();
    const scope=canonical([binding,auth.ownerEpoch,auth.bindings.root,auth.caller?.sessionId??null]);
    while(pendingSubtitleProofs.has(scope)){
      await pendingSubtitleProofs.get(scope);
      authorize(work,auth);
      if(publicationProofs.has(binding))return verify();
    }
    const result=verify();
    // Peers wait only for completion, never receive this caller's result or error.
    pendingSubtitleProofs.set(scope,result.then(()=>{},()=>{}));
    try{return await result;}finally{pendingSubtitleProofs.delete(scope);}
  }
  async function readRenderFacts(work,version,receipt,auth,{replacingCovers,recorded,contentProof},binding) {
    let physicalAccess;
    const previous=binding&&auth.publications?.get(receipt.output_root)?.renderFacts;
    if(previous?.binding===binding){previous.check();return previous.value;}
    const inputPins=new Map();
    // T6-PRELOAD-01 (r6): only a recorded version that is read under the identity content proof may
    // reuse the verified original registration. A full proof, a write and an export keep the original
    // verification, and no reuse may skip a check that the original verification performed.
    auth={...auth,renderInputPins:inputPins,reuseProvenRegistration:recorded===true&&contentProof==='identity'};
    const pinScope=pinProofScope(auth);
    const retain=value=>{
      if(binding){
        const published=auth.publications.get(receipt.output_root);
        const check=(allFiles=true)=>{
          authorize(work,auth);published.assertFiles(allFiles);
          for(const [path,identity] of inputPins){
            fact(realpathSync(path)===path&&deliveryFileIdentityMatches(identity,deliveryFileIdentity(lstatSync(path,{bigint:true}))));
          }
          authorize(work,auth);
        };
        check();published.renderFacts={binding,value,check};
      }
      return value;
    };
    if(version.artifactPublication){
      // A publication already proven for this exact binding keeps its byte proof while every leaf
      // identity is unchanged. Any moved identity falls back to the full byte proof below.
      const proven=binding&&publicationProofs.get(binding);
      if(proven){
        try {
          proven.access.assertFiles();
          for(const [path,identity] of proven.inputPins)
            fact(realpathSync(path)===path&&deliveryFileIdentityMatches(identity,deliveryFileIdentity(lstatSync(path,{bigint:true}))));
          for(const [path,identity] of proven.inputPins)inputPins.set(path,identity);
          (auth.publications??=new Map()).set(receipt.output_root,{...proven.access});
          return retain(proven.value);
        } catch { publicationProofs.delete(binding); }
      }
      // T6-PRELOAD-01 (r5): the first screen proves the registered tree by its recorded identity.
      // The full byte proof stays the rule for the whole delivery set and for every write path.
      const access=contentProof==='identity'&&!replacingCovers.length
        ?await verifyPublicationIdentity(version.artifactPublication,work,version,auth.ownerKey,async()=>authorize(work,auth),receipt)
        :await verifyPublicationFiles(version.artifactPublication,work,version,auth.ownerKey,async()=>authorize(work,auth),receipt,replacingCovers);
      physicalAccess=access;
      (auth.publications??=new Map()).set(receipt.output_root,{...access});
    }
    const keepProof=value=>{
      if(binding&&version.artifactPublication){
        if(physicalAccess){
          publicationProofs.delete(binding);
          publicationProofs.set(binding,{access:physicalAccess,value,inputPins:new Map(inputPins)});
          while(publicationProofs.size>8)publicationProofs.delete(publicationProofs.keys().next().value);
        }
      }
      return value;
    };
    if(receipt?.facts===undefined) {
      fact(!receipt?.artifacts?.some(artifact=>Object.hasOwn(artifact,'renderGraphVersion')));
      fact(version.snapshot?.asr===undefined);
      fact(!(version.snapshot?.targets??[]).some(target=>target?.kind==='subtitle'&&Object.hasOwn(target,'ratio')));
      return keepProof(retain(undefined));
    }
    const facts=renderFacts(work,version,receipt);
    const manifest=await readFactFile(work,receipt,receipt.manifest_path,receipt.manifest_sha256,auth);
    fact(manifest.schema_version==='baishang-video-settings-manifest.v1'&&manifest.package_id===work.task.taskId);
    for(const key of ['work_id','display_id','operation_id','reservation_id','session_id','task_id','version','redo_of_version',
      'snapshot','request_sha256','artifacts','facts'])fact(Object.hasOwn(manifest,key)&&digest(manifest[key]??null)===digest(receipt[key]??null));
    fact(digest(manifest.editing??null)===digest(receipt.editing??null));
    const {request,snapshot}=await boundRenderInput(work,version,receipt,auth,Boolean(facts.rendererResult));
    if(version.snapshot?.subtitleCoverPins!==undefined){
      const pins=inheritedCopyCovers(work,version).map(c=>c.pin);
      const parent=inheritedCoverVideo(work,version,{pending:true})?.artifact;
      const final=parent?{path:relative(receipt.output_root,resolve(work.cwd,parent.path)),sha256:parent.sha256}
        :receipt.artifacts.find(isSingleFinalArtifact)??receipt.artifacts.find(a=>a.kind==='video');
      fact(final&&manifest.video?.path===final.path&&manifest.video.sha256===final.sha256
        &&!receipt.artifacts.some(a=>a.kind===(parent?'video':'cover'))
        &&matchesReusedCoverMappings(manifest.platforms,receipt.output_root,pins,receipt.artifacts,receipt.snapshot.sha256));
      for(const pin of pins)await verifyInputPin(pin,auth,false,pinScope);
    }
    if(request.reusedCovers!==undefined){
      const {artifact}=inheritedCoverVideo(work,version,{pending:true});
      const pins=inheritedCopyCovers(work,version).map(cover=>cover.pin);
      fact(digest(request.reusedCovers)===digest(pins)&&matchesReusedCoverMappings(manifest.platforms,receipt.output_root,pins)
        &&manifest.video?.path===relative(receipt.output_root,resolve(work.cwd,artifact.path))&&manifest.video.sha256===artifact.sha256
        &&receipt.artifacts.every(file=>file.kind==='receipt'&&file.role==='platform-copy'));
      for(const pin of pins)await verifyInputPin(pin,auth,false,pinScope);
    }
    if(facts.rendererResult) {
      if(request.reusedCovers===undefined)for(const target of version.snapshot.targets??[])factTarget(target,version,receipt);
      const pin=facts.rendererResult,renderer=await readFactFile(work,receipt,pin.path,pin.sha256,auth,pin.bytes);
      fact(renderer.schemaVersion===1&&renderer.status==='RENDERED_LOCAL'&&renderer.snapshotId===snapshot.id&&renderer.snapshotSha256===snapshot.sha256
        &&renderer.sourceSha256===request.source?.sha256&&renderer.requestSha256===receipt.request_sha256&&renderer.requestFileSha256===facts.requestFileSha256);
      fact(digest(renderer.artifacts)===digest(receipt.artifacts)&&digest(renderer.editing??null)===digest(receipt.editing??null)
        &&digest(renderer.measurements)===digest(facts.measurements.renderer)&&digest(renderer.warnings)===digest(facts.rendererWarnings));
      await verifyRendererObservations(work,receipt,renderer,request,snapshot,auth,recorded,
        version.artifactPublication?auth.publications.get(receipt.output_root):undefined);
    }
    authorize(work,auth);
    return keepProof(retain({request,snapshot}));
  }
  function renderBinding(snapshot,target,requestSha256) {
    return {snapshot:Object.fromEntries(['id','sha256','version','defaultsRevision','ownerKey','sessionId','taskId','workId','displayId','operationId','reservationId']
      .filter(key=>snapshot[key]!==undefined).map(key=>[key,snapshot[key]])),target,requestSha256,mode:'final'};
  }
  function completedTarget(target,request) {
    fact(object(target)&&['subtitle','cover','editing'].includes(target.kind));
    factShape(target,['kind'],target.kind==='cover'?['platform','orientation']:target.kind==='subtitle'?['ratio']:[]);
    if(target.kind==='subtitle'&&target.ratio!==undefined)fact(SUBTITLE_RATIOS.includes(target.ratio));
    if(target.kind==='cover')fact(text(target.platform,64)&&['vertical','horizontal'].includes(target.orientation));
    fact(request.snapshot.targets.some(item=>digest(item)===digest(target))||
      target.kind==='editing'&&Boolean(request.editing||request.clip||request.subtitleRevision));
  }
  async function verifyRendererObservations(work,receipt,renderer,request,snapshot,auth,recorded=false,verifiedPublication) {
    const pinScope=pinProofScope(auth);
    fact(Array.isArray(renderer.artifacts)&&renderer.artifacts.length>0&&renderer.artifacts.length<=48&&object(renderer.measurements)
      &&Array.isArray(renderer.warnings)&&renderer.warnings.length<=32&&renderer.warnings.every(value=>{
        if(text(value,200))return true;
        if(!object(value))return false;
        if(value.code==='TEXT_FONT_FITTED')return Object.keys(value).sort().join(',')==='code,from,role,to'
          &&['title','subtitle'].includes(value.role)&&Number.isSafeInteger(value.from)&&value.from>0
          &&Number.isSafeInteger(value.to)&&value.to>0&&value.to<value.from;
        if(value.code==='TEXT_SAFE_INSET_EXCEEDED'||value.code==='TEXT_MAX_WIDTH_EXCEEDED') {
          if(Object.keys(value).sort().join(',')!=='bounds,code,role'||!['title','subtitle'].includes(value.role)
            ||!Array.isArray(value.bounds)||value.bounds.length!==4)return false;
          const [left,top,right,bottom]=value.bounds;
          return [left,top,right,bottom].every(n=>typeof n==='number'&&finite(n,0,4096))&&left<=right&&top<=bottom;
        }
        return value.code==='PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD'&&Object.hasOwn(value,'target')
          &&Object.keys(value).every(key=>['code','target'].includes(key));
      }));
    fact(Buffer.byteLength(canonical({measurements:renderer.measurements,warnings:renderer.warnings}))<=32*1024*1024);
    for(const warning of rendererWarnings(renderer.warnings))if(warning.target!==undefined) {
      completedTarget(warning.target,request);
      fact(warning.target.kind==='cover'&&warning.target.orientation==='horizontal'&&['wechat_channels','kuaishou'].includes(warning.target.platform));
    }
    const declarations=renderer.artifacts,masters=declarations.filter(a=>['video','master'].includes(a.kind)&&a.role==='edited-master');
    fact(validArtifactGraph(declarations,request.source?.sha256));
    const videos=declarations.filter(a=>a.kind==='video'&&a.role!=='edited-master');
    for(const artifact of declarations) {
      fact(text(artifact.path,1024)&&!isAbsolute(artifact.path)&&!artifact.path.split(/[\\/]/).includes('..')&&HASH.test(artifact.sha256??''));
      if(['video','master','cover','preview'].includes(artifact.kind))fact(Number.isSafeInteger(artifact.width)&&finite(artifact.width,1,4096)
        &&Number.isSafeInteger(artifact.height)&&finite(artifact.height,1,4096));
      if(artifact.kind==='cover')completedTarget({kind:'cover',platform:artifact.platform,orientation:artifact.orientation},request);
      if(artifact.role==='edited-master')fact(Boolean(request.editing||request.clip||request.subtitleRevision));
      if(artifact.role==='final-video'&&!isSingleFinalArtifact(artifact))fact(masters.length===1&&artifact.parentSha256===masters[0].sha256);
      if(artifact.kind==='preview') {
        if(['before-editing','before-editing-video'].includes(artifact.role))fact(artifact.parentSha256===request.source.sha256);
        else if(artifact.role==='clean-cover-frame')fact(declarations.some(isSingleFinalArtifact)
          &&request.snapshot.targets.some(target=>target.kind==='cover')&&artifact.parentSha256===request.source.sha256);
        else if(['after-editing','after-editing-video'].includes(artifact.role))fact(declarations.some(parent=>(masters.includes(parent)||isSingleFinalArtifact(parent))&&parent.sha256===artifact.parentSha256));
        else fact(declarations.some(a=>['video','cover'].includes(a.kind)&&a.sha256===artifact.parentSha256));
      }
    }
    fact(Array.isArray(renderer.measurements.targets)&&renderer.measurements.targets.length<=10);
    const measuredTargets=new Set();
    for(const item of renderer.measurements.targets) {
      fact(object(item));completedTarget(item.target,request);
      const key=digest(item.target);fact(!measuredTargets.has(key));measuredTargets.add(key);
      fact(object(item.canvas)&&Number.isSafeInteger(item.canvas.width)&&finite(item.canvas.width,1,4096)
        &&Number.isSafeInteger(item.canvas.height)&&finite(item.canvas.height,1,4096));
      const candidates=declarations.filter(artifact=>item.target.kind==='cover'
        ?artifact.kind==='cover'&&artifact.platform===item.target.platform&&artifact.orientation===item.target.orientation
        :item.target.kind==='editing'?(['master','video'].includes(artifact.kind)&&artifact.role==='edited-master'||isSingleFinalArtifact(artifact))
          :artifact.kind==='video'&&artifact.role!=='edited-master');
      fact(candidates.some(artifact=>artifact.width===item.canvas.width&&artifact.height===item.canvas.height));
    }
    if(renderer.target)fact(measuredTargets.has(digest(renderer.target)));
    if(request.content?.editedCover){
      const edited=request.content.editedCover;
      fact(request.snapshot.targets.length===1&&request.snapshot.targets[0].kind==='cover'
        &&renderer.artifacts.filter(a=>a.kind==='cover'&&a.sha256===edited.image?.sha256).length===1
        &&renderer.artifacts.filter(a=>a.kind==='receipt'&&a.role==='cover-project'&&a.sha256===edited.project?.sha256).length===1);
      await verifyInputPin(edited.image,auth,false,pinScope);const document=await verifyInputPin(edited.project,auth,true);
      fact(document.schemaVersion===1&&document.imageSha256===edited.image.sha256&&digest(document.binding)===digest(edited.binding));
      const row=renderer.measurements.targets.find(item=>item.target.kind==='cover');
      fact(row&&digest(row.editedCover)===digest(edited)&&row.boxes?.length===0&&row.text?.length===0);
      verifyEditedCoverDecode(edited,row,renderer.commands);
    }
    const coverSource=request.reusedCovers===undefined&&!request.content?.editedCover
      ?request.coverSource?.image??request.coverSource?.master??request.coverSource?.editing
      :undefined;
    const inputPins=[request.source,...(coverSource?[coverSource]:[]),...(snapshot.fonts??[]),...(request.content?.transcripts??[]),...(request.content?.wav?[request.content.wav]:[])];
    let boundAnalysisSamples;
    const originalTranscriptOf=pin=>declarations.some(isSingleFinalArtifact)&&(request.content?.transcripts??[]).some(ref=>ref.path===pin.path&&ref.sha256===pin.sha256);
    // T6-PRELOAD-01 (r5): the pins are independent leaves of one authority scope, so they are read
    // together. The first failure is still reported in declaration order, exactly as before.
    const pinned=await Promise.allSettled(inputPins.map(pin=>recorded&&snapshot.fonts?.includes(pin)
      ?verifyRecordedFont(pin,auth)
      :verifyInputPin(pin,auth,originalTranscriptOf(pin),pinScope)));
    for(let index=0;index<inputPins.length;index+=1){
      const outcome=pinned[index];
      if(outcome.status==='rejected')throw outcome.reason;
      if(!originalTranscriptOf(inputPins[index]))continue;
      const document=outcome.value;
      fact(object(document?.source)&&document.source.sha256===request.content?.wav?.sha256
        &&Number.isSafeInteger(document.source.samples)&&document.source.samples>0&&document.source.samples<=19200001
        &&(boundAnalysisSamples===undefined||document.source.samples===boundAnalysisSamples));
      boundAnalysisSamples=document.source.samples;
    }
    const derived=renderer.editing?.artifacts??[];
    fact(Array.isArray(derived)&&derived.length<=48);
    for(const artifact of derived) {
      fact(text(artifact.path,1024)&&!isAbsolute(artifact.path)&&!artifact.path.split(/[\\/]/).includes('..'));
      const path=join(receipt.output_root,artifact.path);
      if(verifiedPublication?.files.has(path)&&HASH.test(artifact.sha256??'')){
        auth.check();
        let current;
        try{current=verifiedPublication.assertFile(path,artifact.sha256,'evidence');}
        catch(error){
          auth.check();
          if(error?.code==='ARTIFACT_PUBLICATION_INVALID')fact(false);
          throw error;
        }
        if(artifact.bytes!==undefined)fact(Number.isSafeInteger(artifact.bytes)&&artifact.bytes>=0&&String(artifact.bytes)===current.identity.size);
        auth.renderInputPins?.set(path,current.identity);
        auth.check();
      }else await verifyInputPin({...artifact,path},auth,false,pinScope);
    }
    if(declarations.some(isSingleFinalArtifact)) {
      let evidence;
      try {
        const pauseEvidence=request.pauseAsr===undefined?undefined:await readPauseAsrEvidence(request.pauseAsr,(pin,parse)=>verifyInputPin(pin,auth,parse));
        evidence=await verifySingleFinalReceipt(declarations,request,
        (path,sha,bytes)=>readFactFile(work,receipt,path,sha,auth,bytes),
        (path,sha,bytes,asText=false)=>readFactFile(work,receipt,path,sha,auth,bytes,asText?'text':'pin'),
        renderer.measurements,renderer.target?[renderer.target]:snapshot.targets,pauseEvidence?.samples??boundAnalysisSamples,renderer.commands,pauseEvidence?.words);
      } catch(error) {if(error?.message==='DELIVERY_RENDER_NOT_VERIFIED')fail('INVALID_RENDER_FACTS',400);throw error;}
      fact(object(renderer.editing)&&digest({...renderer.editing,artifacts:renderer.editing.artifacts?.filter(a=>a.role!=='editing')})===digest(evidence));
      return;
    }
    const subtitle=request.snapshot.targets.find(target=>target.kind==='subtitle');
    const qc=declarations.filter(a=>a.kind==='receipt'&&a.role==='subtitle-qc');
    if(subtitle&&videos.length)fact(qc.length===1);
    for(const artifact of qc) {
      fact(subtitle!==undefined);
      const timeline=await readFactFile(work,receipt,artifact.path,artifact.sha256,auth,artifact.bytes);
      fact(timeline.status==='RENDERED_LOCAL'&&timeline.renderStatus==='RENDERED_AND_DECODED'
        &&digest(timeline.binding)===digest(renderBinding(snapshot,subtitle,request.requestSha256))
        &&videos.some(a=>a.sha256===timeline.decode?.outputSha256));
      const measured=renderer.measurements.targets?.filter(row=>digest(row.target)===digest(subtitle));
      fact(measured?.length===1&&digest(measured[0].subtitle)===digest(timeline.measurements)
        &&digest(measured[0].decode)===digest(timeline.decode)&&digest(measured[0].canvas)===digest(timeline.dimensions));
      const knownPins=[...inputPins,...derived.map(a=>({...a,path:join(receipt.output_root,a.path)})),
        ...(request.editing||request.clip||request.subtitleRevision?declarations.map(a=>({...a,path:join(receipt.output_root,a.path)})):[]),
        ...masters.map(a=>({...a,path:join(receipt.output_root,a.path)}))];
      fact(knownPins.some(pin=>pin.path===timeline.video?.path&&pin.sha256===timeline.video.sha256));
      fact(knownPins.some(pin=>pin.sha256===timeline.wav_sha256&&extname(pin.path)==='.wav'));
      fact(Array.isArray(timeline.transcripts)&&timeline.transcripts.every(pin=>knownPins.some(p=>p.path===pin.path&&p.sha256===pin.sha256)));
      for(const pin of [timeline.video,...timeline.transcripts])await verifyInputPin(pin,auth,false,pinScope);
      const final=timeline.finalSubtitles;fact(object(final)&&final.kind==='transcript'&&final.role==='final-subtitle'
        &&text(final.path,1024)&&!isAbsolute(final.path)&&!final.path.split(/[\\/]/).includes('..'));
      const finalPath=join(dirname(artifact.path),final.path);
      fact(declarations.some(a=>a.kind==='transcript'&&a.role==='final-subtitle'&&a.path===finalPath&&a.sha256===final.sha256&&a.bytes===final.bytes));
      const subtitles=await readFactFile(work,receipt,finalPath,final.sha256,auth,final.bytes);
      fact(digest(subtitles.binding)===digest(timeline.binding)&&digest(subtitles.transcripts)===digest(timeline.transcripts)
        &&subtitles.wavSha256===timeline.wav_sha256);
      fact(Array.isArray(timeline.cues)&&timeline.cues.length<=10000);
      fact(digest(subtitles.cues)===digest(timeline.cues.map(cue=>({...cue,png:basename(cue.png)}))));
      for(const cue of timeline.cues) {
        fact(object(cue)&&text(cue.png,4096)&&isAbsolute(cue.png)&&HASH.test(cue.png_sha256??''));
        const png=relative(receipt.output_root,cue.png);fact(!isAbsolute(png)&&!png.split(/[\\/]/).includes('..'));
        const file=await resolveDeliveryFile(work.cwd,deliveryLocator(work.cwd,cue.png),'image','字幕测量图');auth.check();
        fact(await sha256File(file.realPath)===cue.png_sha256);auth.check();
      }
    }
  }
  async function verifyPartialMedia(work,version,media,auth) {
    factShape(media,['outputRoot','snapshot','requestSha256','requestFileSha256','failure','stages']);
    fact(isAbsolute(media.outputRoot??'')&&HASH.test(media.requestSha256??'')&&HASH.test(media.requestFileSha256??'')
      &&Array.isArray(media.stages)&&media.stages.length<=32);
    const receipt={output_root:media.outputRoot,snapshot:media.snapshot,request_sha256:media.requestSha256,facts:{requestFileSha256:media.requestFileSha256}};
    const {request,snapshot}=await boundRenderInput(work,version,receipt,auth,true);
    const failure=media.failure;
    fact(object(failure)&&failure.status==='FAILED_NOT_ACCEPTED'&&code(failure.code)&&text(failure.stage,200)
      &&failure.snapshotId===snapshot.id&&failure.snapshotSha256===snapshot.sha256&&failure.requestSha256===media.requestSha256
      &&failure.requestFileSha256===media.requestFileSha256);
    async function evidence(value,path) {
      factShape(value.evidence,['path','sha256','bytes']);
      fact(value.evidence.path===path&&HASH.test(value.evidence.sha256??'')&&Number.isSafeInteger(value.evidence.bytes)&&value.evidence.bytes>0);
      const {evidence:pin,...body}=value,parsed=await readFactFile(work,receipt,pin.path,pin.sha256,auth,pin.bytes);
      fact(digest(parsed)===digest(body));
    }
    await evidence(failure,'render-failure.json');
    const previous=new Map();let latest,files=[];
    for(let index=0;index<media.stages.length;index++) {
      const stage=media.stages[index];
      fact(object(stage)&&stage.schemaVersion===1&&stage.status==='RENDERED_LOCAL'&&stage.mode==='final'
        &&stage.snapshotId===snapshot.id&&stage.snapshotSha256===snapshot.sha256&&stage.sourceSha256===request.source.sha256
        &&stage.requestSha256===media.requestSha256&&stage.requestFileSha256===media.requestFileSha256&&stage.asrAccuracy==='UNVERIFIED');
      completedTarget(stage.target,request);
      fact(digest(stage.binding)===digest(renderBinding(snapshot,stage.target,media.requestSha256)));
      await evidence(stage,'render-stage-'+String(index+1).padStart(2,'0')+'.json');
      fact(Array.isArray(stage.artifacts)&&stage.artifacts.length>0&&stage.artifacts.length<=48);
      for(const [path,artifact] of previous)fact(stage.artifacts.some(a=>a.path===path&&digest(a)===digest(artifact)));
      for(const artifact of stage.artifacts)previous.set(artifact.path,artifact);
      // A completed stage validates its own target, never unfinished targets.
      const stageReceipt={...receipt,artifacts:stage.artifacts};
      factTarget(stage.target,{...version,snapshot:{...version.snapshot,targets:[...(version.snapshot.targets??[]),stage.target]}},stageReceipt);
      await verifyRendererObservations(work,stageReceipt,stage,request,snapshot,auth);
      files=await verifiedArtifacts(work,{receipt:stageReceipt},auth,version,{finished:false});
      latest=stage;
    }
    authorize(work,auth);
    return {files,latest};
  }

  function mediaArtifactAuthority(work,version,receipt=version.receipt,finished=true,auth) {
    if(version.artifactPublication){
      const access=auth?.publications?.get(receipt.output_root)??publicationAccess(version.artifactPublication,work,version,version.artifactPublication.confirmation.result.publicationBinding.ownerKey,receipt);
      return access.check;
    }
    const run=receipt?.schema_version==='baishang-video-settings-render.v1'?receipt.output_root:version.partialMedia?.outputRoot;
    if(run===undefined)return null;
    const root=version.snapshot?.outputDirectory??join(work.cwd,'media-output');
    fact(isAbsolute(canonicalDeliveryPath(root))&&dirname(run)===root);
    const runs=createHostRuns(root,{userSelectedRoot:version.snapshot?.outputDirectory!==undefined});
    return ()=>runs.assertOwned(run,finished?{finished:true}:{allowFinished:true});
  }

  function validateArtifactDeclarations(declarations) {
    if (!Array.isArray(declarations) || !declarations.length || declarations.length > 48) fail('ARTIFACTS_REQUIRED');
    for (const item of declarations) {
      if (!object(item) || !text(item.path,1024) || !HASH.test(item.sha256 ?? '')) fail('ARTIFACT_INVALID');
      if(!['video','master','cover','image','preview','audio','subtitle','transcript','receipt','document','data','other'].includes(item.kind??'data'))fail('ARTIFACT_INVALID');
      if(item.kind==='master'&&!['.mp4','.mov'].includes(extname(item.path).toLowerCase()))fail('ARTIFACT_INVALID');
    }
    if(new Set(declarations.map(item=>item.path)).size!==declarations.length)fail('ARTIFACT_DUPLICATE');
  }
  function rethrowFileError(error,path) {
    // Node filesystem errors name the failed leaf. Never convert failures of an
    // authority receipt, workspace, run or other file into an artifact rejection.
    if(error?.path===path) {
      if(['ENOENT','ENOTDIR'].includes(error.code))fail('FILE_MISSING');
      if(error.code==='ELOOP')fail('SYMLINK_REJECTED');
      if(['EACCES','EPERM'].includes(error.code))fail('FILE_HASH_UNAVAILABLE');
    }
    throw error;
  }
  // T6-PRELOAD-01 (r5): the scope one completed file proof belongs to. The preview proof and the opened
  // leaf proof of the same read share it, so neither is inherited by another binding, authority generation,
  // private root or session.
  const proofScope=(auth,work,version)=>canonical([auth.ownerKey??null,auth.ownerEpoch??null,auth.bindings?.root??null,auth.caller?.sessionId??null,work.workId,version.version,version.requestDigest??null,version.artifactPublication?digest(version.artifactPublication):null]);
  async function verifyArtifact(work,item,auth,version,cwd,receipt,managed,keepIdentity=false,reuseProof=false) {
    const path = receipt ? deliveryArtifactPath(cwd, receipt.output_root, item.path) : item.path;
    managed?.assertFiles([{path,sha256:item.sha256}]);
    const reader = version.kind === 'generate' ? generationFiles : {resolveDeliveryFile,sha256File};
    const file = await reader.resolveDeliveryFile(cwd, path, item.kind === 'cover' ? 'image' : item.kind ?? 'data', item.label ?? item.kind ?? 'file');
    auth.check();
    if(version.artifactPublication)(auth.publications?.get((receipt??version.receipt).output_root)??publicationAccess(version.artifactPublication,work,version,auth.ownerKey,receipt??version.receipt)).assertFile(file.realPath,item.sha256);
    let sha256;
    // T6-PRELOAD-01 (r5): a completed per-file proof belongs to one binding, authority generation,
    // private root and session. Another scope never inherits it, and the identity is still compared.
    const proofKey=reuseProof?canonical([proofScope(auth,work,version),file.realPath]):null;
    // T6-PRELOAD-01 (r5): a peer of the same scope that is still proving this very leaf is joined
    // instead of reading the same bytes a second time. A peer's failure never becomes this result.
    const pendingProof=reuseProof?pendingPlaybackProofs.get(proofKey):undefined;
    if(pendingProof){try{await pendingProof;}catch{/* not this caller's result */}auth.check();}
    const proof=reuseProof&&playbackProofs.get(proofKey);
    if(proof&&proof.sha256===item.sha256&&deliveryFileIdentityMatches(proof.identity,file.identity))sha256=proof.sha256;
    else{
      const proving=(async()=>{try{return await reader.sha256File(file.realPath);}catch(error){rethrowFileError(error,file.realPath);}})();
      if(reuseProof)pendingPlaybackProofs.set(proofKey,proving.then(()=>{},()=>{}));
      try{sha256=await proving;}finally{if(reuseProof)pendingPlaybackProofs.delete(proofKey);}
    }
    auth.check();
    if (sha256 !== item.sha256) fail('ARTIFACT_CHANGED');
    if(item.bytes!==undefined&&item.bytes!==file.size)fail('ARTIFACT_CHANGED');
    if(reuseProof){if(playbackProofs.size>=128)playbackProofs.delete(playbackProofs.keys().next().value);playbackProofs.set(proofKey,{sha256,identity:file.identity});}
    return { path: file.relativePath, kind: file.kind, label: file.label, sha256, size: file.size, mime: file.mime, ...((keepIdentity||version.artifactPublication)?{identity:file.identity}:{}) };
  }
  async function verifiedArtifacts(work, payload, auth, version, {finished=true}={}) {
    const managed=await artifactAuthority(work,version,auth), cwd=managed?.workspaceRoot??work.cwd;
    const receipt = payload.receipt;
    const checkRun=mediaArtifactAuthority(work,version,receipt??version.receipt,finished,auth);
    checkRun?.();
    const declarations = receipt?.artifacts ?? payload.artifacts ?? payload.record?.files ?? [];
    validateArtifactDeclarations(declarations);
    const files = [];
    for (const item of declarations) files.push(await verifyArtifact(work,item,auth,version,cwd,receipt,managed));
    if (new Set(files.map(f => f.path)).size !== files.length) fail('ARTIFACT_DUPLICATE');
    await managed?.assertCurrent();
    checkRun?.();
    return files;
  }
  async function originalSessionEvents(work, auth) {
    let events = [], live = sessionInstance?.(work.task.sessionId);
    if (live && typeof live.snapshotEvents === 'function' && typeof live.isOwnSeq === 'function') {
      if (live.header?.id !== work.task.sessionId || !sameOwner(live.header.accountOwner, auth.captured.accountOwner)) fail('SESSION_NOT_OWNED', 403);
      events = live.snapshotEvents().filter(event => live.isOwnSeq(event.seq));
    } else {
      if (!sessionQuery) return [];
      let loaded;
      try { loaded = await query().readSession(work.task.sessionId); }
      catch (error) { auth.check(); if (error.status === 403 || error.name === 'AbortError') throw error; return []; }
      auth.check();
      if (!loaded?.session || !Array.isArray(loaded.events) || !Number.isSafeInteger(loaded.inheritedEventCount) || loaded.inheritedEventCount < 0) return [];
      if (loaded.session?.id !== work.task.sessionId || !sameOwner(loaded.session.accountOwner, auth.captured.accountOwner)) fail('SESSION_NOT_OWNED', 403);
      events = loaded.events.filter(event => event.seq >= loaded.inheritedEventCount);
    }
    return events;
  }
  async function withOriginalManagementReads(work,version,auth) {
    if(!version?.identities?.publications?.length||!publishReceiptRoot)return version;
    let events=[],live=sessionInstance?.(work.task.sessionId);
    if(live&&typeof live.snapshotEvents==='function'&&typeof live.isOwnSeq==='function'){
      if(live.header?.id!==work.task.sessionId||!sameOwner(live.header.accountOwner,auth.captured.accountOwner))fail('SESSION_NOT_OWNED',403);
      events=live.snapshotEvents().filter(event=>live.isOwnSeq(event.seq));
    }
    else {
      if(!sessionQuery)return version;
      let loaded;try{loaded=await query().readSession(work.task.sessionId);}catch(error){auth.check();if(error.status===403||error.name==='AbortError')throw error;return version;}
      auth.check();if(!loaded?.session||!Array.isArray(loaded.events)||!Number.isSafeInteger(loaded.inheritedEventCount)||loaded.inheritedEventCount<0)return version;
      if(loaded.session?.id!==work.task.sessionId||!sameOwner(loaded.session.accountOwner,auth.captured.accountOwner))fail('SESSION_NOT_OWNED',403);
      events=loaded.events.filter(event=>event.seq>=loaded.inheritedEventCount);
    }
    const attempts=new Map(),rows=[],seen=new Set((version.publishing??[]).map(p=>p.evidence?.sha256).filter(Boolean));
    async function archive(input) {
      try {
        const row=await archivedKuaishouReport({work,version,root:publishReceiptRoot,check:auth.check,...input});
        if(row&&!seen.has(row.evidence.sha256)){seen.add(row.evidence.sha256);rows.push(row);}
      } catch(error){auth.check();if(error?.status===403||error?.name==='AbortError')throw error;}
    }
    for(const event of events){
      const data=event.data;
      if(event.type==='user/message'&&data?.source?.kind==='publish-followup'&&data.source.platform==='kuaishou'){
        await archive({followup:data.source});continue;
      }
      if(event.type==='tool/call'&&['platform_publish_status_read','task_status'].includes(data?.name)){
        let args;try{args=typeof data.arguments==='string'?JSON.parse(data.arguments):data.arguments;}catch{continue;}
        if(data.name==='task_status'){
          if(args?.refresh===true&&args.version===version.version&&[work.workId,work.displayId].includes(args.workId))
            attempts.set(data.callId,{args,turn:data.turn,step:data.step,seq:event.seq,taskStatus:true});
          continue;
        }
        const rootOnly=args?.platform==='kuaishou'&&typeof args.manifestPath==='string'&&Object.keys(args).every(k=>k==='platform'||k==='manifestPath');
        if(rootOnly||args?.intentId&&version.identities.publications.some(b=>b.intentId===args.intentId&&b.platform===args.platform))
          attempts.set(data.callId,{args,turn:data.turn,step:data.step,seq:event.seq});
        continue;
      }
      if(event.type!=='tool/result'||data?.error||data?.message?.isError||data?.message?.source?.kind!=='tool')continue;
      const msg=data.message,call=attempts.get(msg.source.callId);
      if(!call||call.turn!==data.turn||call.step!==data.step||call.seq>=event.seq||msg.toolCallId!==msg.source.callId)continue;
      const block=msg.content?.[0];if(block?.type!=='text')continue;
      let value;try{value=JSON.parse(block.text);}catch{continue;}
      if(call.taskStatus){
        try {
          const row=await archivedWechatTaskRead({work,version,root:publishReceiptRoot,check:auth.check,args:call.args,value,resultTime:event.time});
          if(row&&!seen.has(row.evidence.sha256)){seen.add(row.evidence.sha256);rows.push(row);}
        } catch(error){auth.check();if(error?.status===403||error?.name==='AbortError')throw error;}
        continue;
      }
      if(!object(value)||value.intent_id!==call.args.intentId||value.platform!==call.args.platform||value.manifest_path!==call.args.manifestPath||
        (value.schema_version!=='baishang-management-status-read.v1'&&!object(value._shortened))||seen.has(value.receipt?.sha256))continue;
      if(!call.args.intentId){
        if(text(msg.source.callId)&&Number.isSafeInteger(call.turn)&&Number.isSafeInteger(call.step))await archive({value});
        continue;
      }
      let verified;
      try{verified=await harvestPinnedManagementRead({works:[{...work,versions:[version]}],value,check:auth.check,publishReceiptRoot});}
      catch(error){auth.check();if(error?.status===403||error?.name==='AbortError')throw error;continue;}
      for(const obs of verified){
        seen.add(obs.sourceReceiptSha256);
        rows.push({...obs.payload,at:obs.observedAt,eventId:obs.sourceReceiptSha256});
      }
    }
    auth.check();
    if(!rows.length)return version;
    return {...version,publishing:[...(version.publishing??[]),...rows].sort((a,b)=>(Date.parse(a.at)||0)-(Date.parse(b.at)||0))};
  }
  // R71 D1/D2: the ledger version, its verified files and the native presentation are separate evidence.
  // Only the original receipt may be replayed for presentation; no model turn or new media operation is created here.
  async function deliveryPresentationRecord(auth, work, selected) {
    const wanted=selected.record;
    if(!wanted||!validDeliveryProjectionRecord(wanted)||wanted.work_ref?.workId!==work.workId
      ||wanted.work_ref?.version!==selected.version||wanted.work_ref?.operationId!==selected.operationId)return null;
    let events=[],live=sessionInstance?.(work.task.sessionId);
    if(live&&typeof live.snapshotEvents==='function')events=live.snapshotEvents().filter(event=>live.isOwnSeq?.(event.seq)!==false);
    else if(typeof readRecoverySession==='function') {
      const loaded=await readRecoverySession(work.task.sessionId,{signal:auth.signal,check:auth.check});auth.check();
      events=loaded.events.filter(event=>event.seq>=loaded.inheritedEventCount);
    } else {
      const loaded=await query().readSession(work.task.sessionId);auth.check();
      if(!sameOwner(loaded.session?.accountOwner,auth.captured.accountOwner))fail('SESSION_NOT_OWNED',403);
      events=loaded.events.filter(event=>event.seq>=loaded.inheritedEventCount);
    }
    return events.map(deliveryProjectionRecordFromEvent).find(record=>record&&record.work_ref?.workId===work.workId
      &&record.work_ref.version===selected.version&&record.work_ref.operationId===selected.operationId
      &&record.source_input_sha256===wanted.source_input_sha256&&record.production?.call_id===wanted.production?.call_id)??null;
  }
  async function readDeliveryCard(request,{signal}={}) {
    if(!object(request)||request.accountKey===undefined||!text(request.taskId))fail('DELIVERY_CARD_REQUEST_INVALID');
    const auth=capture(undefined,signal,true);
    if(request.accountKey!==auth.ownerKey)fail('TASK_NOT_OWNED',403);
    const state=await auth.store.readAuthority(auth.ownerKey,auth.check);
    const works=Object.values(state.works).filter(work=>!work.legacy&&work.task.taskId===request.taskId&&(!request.workId||work.workId===request.workId));
    const matches=works.flatMap(work=>work.versions.filter(version=>request.version===undefined||request.version===null||version.version===request.version)
      .map(version=>({work,version})));
    if(matches.length>1)fail('DELIVERY_CARD_BINDING_AMBIGUOUS');
    if(!matches.length)return null;
    const {work,version:selected}=matches[0];
    const stopped=await readStoppedRenderEvidence(work,selected,auth.ownerKey,{recordsRoot:join(auth.bindings.root,'members',auth.ownerKey,'writer-records'),
      hostStop:await operationStopEvidence(auth,auth.bindings.readOperationStop,work,selected)});auth.check();
    const declared=selected.receipt?.artifacts??withoutUnacceptedFiles(selected.artifacts,unacceptedRenderFiles(work,selected,stopped));
    const missing=[],files=[];
    for(const declaration of declared) {
      const descriptor=selected.receipt?{...declaration,path:deliveryArtifactPath(work.cwd,selected.receipt.output_root,declaration.path)}:declaration;
      try {
        const [file]=await verifiedArtifacts(work,{artifacts:[descriptor]},auth,selected);
        files.push({...file,platform:declaration.platform,orientation:declaration.orientation,role:declaration.role,declarationKind:declaration.kind});
      } catch(error) {
        auth.check();
        if(declaration.kind==='cover')missing.push('cover');
        else if(['subtitle','transcript'].includes(declaration.kind))missing.push('subtitles');
        else throw error;
      }
    }
    let video=files.find(file=>file.kind==='video')??null;
    if(!video&&selected.status==='COMPLETED'){
      const inherited=inheritedCoverVideo(work,selected);
      if(inherited){
        const replacingCovers=declared.filter(item=>item.kind==='cover');
        const source=makeAccess(auth,work,inherited.version,{replacingCovers});
        await source.assertCurrent();
        [video]=await verifiedArtifacts(work,{artifacts:[inherited.artifact]},auth,inherited.version);
        source.assertFiles([video]);await source.assertCurrent();files.push(video);
      }
    }
    if(selected.status==='COMPLETED'&&!video&&selected.kind!=='generate')fail('DELIVERY_VIDEO_UNAVAILABLE');
    if(!video&&selected.kind!=='generate')missing.push('video');
    for(const target of selected.snapshot?.targets??[]) {
      if(target.kind==='cover'&&!files.some(file=>['cover','image'].includes(file.kind)&&file.platform===target.platform&&file.orientation===target.orientation))missing.push('cover');
      if(target.kind==='subtitle'&&!files.some(file=>['subtitle','transcript'].includes(file.kind))
        &&selected.receipt?.editing?.integratedSubtitle?.status!=='RENDERED_LOCAL')missing.push('subtitles');
    }
    const record=await deliveryPresentationRecord(auth,work,selected);auth.check();
    const linked=record&&files.every(file=>record.files.some(item=>item.path===file.path&&item.sha256===file.sha256&&
      (item.kind===file.kind||item.kind==='image'&&file.kind==='cover')));
    const complete=Boolean(!stopped&&!stoppedRender(selected)&&record&&linked&&!missing.length&&
      ['PRODUCED_LOCAL','PRODUCED_LOCAL_ASSETS','COMPLETED_LOCAL','PUBLISHED_VERIFIED'].includes(record.status));
    return {complete,revision:state.revision,workId:work.workId,taskId:work.task.taskId,sessionId:work.task.sessionId,version:selected.version,
      latestVersion:Math.max(...work.versions.map(item=>item.version)),title:work.title,
      kind:selected.kind,cwd:work.cwd,operationId:selected.operationId,requestDigest:selected.requestDigest,receipt:selected.receipt??null,
      durableJobId:selected.preparationBinding?.durableJobId??selected.durableGeneration?.durableJobId??legacyDurableJobId(selected),status:selected.status,
      video,subtitles:files.filter(file=>['subtitle','transcript'].includes(file.kind)),covers:files.filter(file=>['cover','image'].includes(file.kind)),
      artifacts:files,missing:[...new Set(missing)],record:record??selected.record??null,snapshot:selected.snapshot??null};
  }
  async function notifyCardDelivered(request) {
    const accountKey=request.accountKey??capture(undefined,undefined,true).ownerKey;
    const current=await readDeliveryCard({...request,accountKey});
    if(!current?.complete||!current.record)return false;
    const record=current.record;
    try {
      if(typeof getBindings()?.markCardDelivered!=='function')fail('TASK_CARD_BINDING_UNAVAILABLE');
      return await getBindings().markCardDelivered({accountKey,sessionId:current.sessionId,taskId:current.taskId,
        workId:current.workId,version:current.version,operationId:current.operationId,
        recordDigest:digest(record),recordedAt:record.production?.observed_at??new Date(now()).toISOString()});
    } catch(error) {
      const auth=capture(undefined,undefined,true);
      await auth.store.update(auth.ownerKey,auth.check,state=>{
        const version=state.works[current.workId]?.versions.find(item=>item.version===current.version);
        if(!version)fail('VERSION_NOT_FOUND',404);
        version.diagnostics??=[];version.diagnostics.push({eventId:'card-evidence-'+digest(record),at:new Date(now()).toISOString(),
          kind:'diagnostic',category:'execution',code:'CARD_EVIDENCE_SAVE_FAILED',details:{cause:code(error.code)??'TASK_CARD_BINDING_UNAVAILABLE'}});
        version.diagnostics=version.diagnostics.slice(-100);
      });
      return false;
    }
  }
  async function recoverDeliveryCard(input,{signal}={}) {
    if(typeof recoverCardPresentation!=='function')fail('DELIVERY_RECOVERY_UNAVAILABLE');
    const current=await readDeliveryCard({accountKey:input.accountKey,taskId:input.taskId,workId:input.workId,version:input.version},{signal});
    if(!current||current.operationId!==input.operationId||current.requestDigest!==input.requestDigest)fail('RESERVATION_MISMATCH');
    let presented=false;
    if(!current.complete) {
      const recovery={eventId:input.eventId,sessionId:current.sessionId,workId:current.workId,version:current.version,
        operationId:current.operationId,at:input.at,kind:input.kind,signal,alreadyDelivered:async()=>Boolean((await readDeliveryCard({accountKey:input.accountKey,
          taskId:input.taskId,workId:input.workId,version:input.version},{signal}))?.complete)};
      if(current.kind==='generate') {
        if(current.status!=='COMPLETED'||!current.durableJobId)fail('DELIVERY_ORIGINAL_RECEIPT_UNAVAILABLE');
        const auth=capture(undefined,signal,true),state=await auth.store.readAuthority(auth.ownerKey,auth.check);
        const work=state.works[current.workId],version=work?.versions.find(item=>item.version===current.version);
        if(!work||!version)fail('RESERVATION_MISMATCH');
        const managed=await captureDurableDelivery(current.durableJobId,auth);
        managed.assertWork(work,version);await managed.assertCurrent();
        presented=await recoverCardPresentation({...recovery,generation:managed.receipt.value,durableJobId:current.durableJobId});
      } else {
        if(!current.receipt)fail('DELIVERY_ORIGINAL_RECEIPT_UNAVAILABLE');
        presented=await recoverCardPresentation({...recovery,receipt:current.receipt});
      }
    }
    const saved=await readDeliveryCard({accountKey:input.accountKey,taskId:input.taskId,workId:input.workId,version:input.version},{signal});
    const partial=input.payload?.delivery?.kind==='PARTIAL';
    if(!saved?.complete&&!(partial&&saved?.video&&saved.missing.length&&saved.record?.status==='PRODUCTION_FAILED'))fail('DELIVERY_CARD_WRITE_UNVERIFIED');
    if(!presented)await notifyCardDelivered({accountKey:input.accountKey,taskId:input.taskId,workId:input.workId,version:input.version});
    return {workId:saved.workId,version:saved.version,status:partial?'PARTIAL':'COMPLETED',revision:saved.revision};
  }
  async function listPendingDeliveryCards({accountKey}={}) {
    const auth=capture(undefined,undefined,true);
    if(accountKey!==auth.ownerKey)fail('TASK_NOT_OWNED',403);
    const state=await auth.store.readAuthority(auth.ownerKey,auth.check),pending=[];
    for(const work of Object.values(state.works)) {
      if(work.legacy)continue;
      for(const version of work.versions) {
        if(!['COMPLETED','FAILED','PROCESSING'].includes(version.status)||stoppedRender(version))continue;
        const declared=version.receipt?.artifacts??version.artifacts??[];
        const linked=version.record&&declared.every(file=>version.record.files?.some(item=>item.sha256===file.sha256));
        if(linked&&version.kind!=='generate')continue;
        if(version.record&&version.kind==='generate'&&version.status==='COMPLETED')continue;
        pending.push({taskId:work.task.taskId,sessionId:work.task.sessionId,workId:work.workId,version:version.version,
          durableJobId:version.preparationBinding?.durableJobId??version.durableGeneration?.durableJobId??null});
        if(pending.length>=512)return pending;
      }
    }
    auth.check();return pending;
  }
  // D7-VC (chat D, D7-2): model options, catalog choices and readiness for the card's plan editor. A failure is shown,
  // never treated as ready; member/grant changes still throw.
  async function planInspection(work,plan,auth,signal) {
    if(plan===null)return null;
    if(typeof auth.bindings.inspectPlan!=='function')return {state:'unavailable',reason:'PLAN_INSPECTION_UNAVAILABLE'};
    try {
      const inspected=await auth.bindings.inspectPlan(json(plan),{captured:auth.captured,sessionId:work.task.sessionId,draftId:null,signal});
      auth.check();
      const view=sanitizePlanInspection(inspected);
      return view?{state:'known',reason:null,...view}:{state:'unavailable',reason:'PLAN_INSPECTION_INVALID'};
    } catch(error) {
      auth.check();
      if(error?.status===403||['MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','WORK_NOT_GRANTED'].includes(error?.code))throw error;
      return {state:'unavailable',reason:code(error?.code)?error.code:'PLAN_INSPECTION_UNAVAILABLE'};
    }
  }
  async function readiness(work,selected,auth,access,available) {
    const unavailable={state:'unavailable',checks:null,reason:'SOURCE_SESSION_UNAVAILABLE'};
    if(!available)return unavailable;
    if(work.legacy||!object(selected.snapshot))return {state:'unknown',checks:null,reason:'NO_BOUND_READINESS_INPUT'};
    const sessionCurrent=()=>{
      try {if(auth.session(work.task.sessionId).cwd!==executionWorkspace(work,selected)&&selected.kind!=='generate'&&!historicalWorkspaceRead(work,auth))fail('WORKSPACE_CHANGED',403);return true;}
      catch(error) {auth.check();if(error.code==='SESSION_NOT_OWNED')return false;throw error;}
    };
    try {
      await access.assertCurrent();if(!sessionCurrent())return unavailable;
      if(digest(selected.snapshot)!==selected.requestDigest)fail('READINESS_SNAPSHOT_CHANGED');
      if(selected.kind==='generate') {
        if(typeof auth.bindings.inspectPlan!=='function')fail('PLAN_INSPECTION_UNAVAILABLE');
        const inspected=await auth.bindings.inspectPlan(json(selected.snapshot.draft?.plan),{
          captured:auth.captured,sessionId:work.task.sessionId,draftId:selected.identities?.settingsDraft?.draftId??null,signal:auth.signal});
        await access.assertCurrent();if(!sessionCurrent())return unavailable;
        const checks=inspected?.readiness;
        for(const [key,states] of [['filled',['complete','incomplete']],['local',['ready','blocked']]]) {
          const entry=checks?.[key];
          if(!states.includes(entry?.state)||!Array.isArray(entry.reasons)||entry.reasons.some(reason=>!code(reason)))fail('READINESS_INVALID');
        }
        return {state:'known',checks:{filled:json(checks.filled),local:json(checks.local),
          verified:{state:'unverified',checkedAt:null,scope:null,evidenceId:null,reasons:['NO_TRUSTED_SUCCESS_EVIDENCE']}},reason:null};
      }
      // For locally rendered work, readiness is a readback of this immutable
      // version's source and outputs. It grants no model or publishing action.
      const source=selected.snapshot.source;
      if(!source||!text(source.path,2048)||!HASH.test(source.sha256??''))fail('LOCAL_SOURCE_BINDING_UNAVAILABLE');
      const sourceFile=await resolveDeliveryFile(work.cwd,deliveryLocator(work.cwd,source.path),'data','source');
      if(await sha256File(sourceFile.realPath)!==source.sha256)fail('SOURCE_CHANGED');
      await access.assertCurrent();
      const reasons=[];
      if(!selected.artifacts.length)reasons.push('LOCAL_COMPLETION_NOT_RECORDED');
      else await verifiedArtifacts(work,{artifacts:selected.artifacts},auth,selected);
      await access.assertCurrent();if(!sessionCurrent())return unavailable;
      return {state:'known',checks:{filled:{state:'complete',reasons:[]},local:{state:reasons.length?'blocked':'ready',reasons},
        verified:{state:'unverified',checkedAt:null,scope:null,evidenceId:null,reasons:['LOCAL_FILES_ONLY_NO_CALL_EVIDENCE']}},reason:null};
    } catch(error) {
      await access.assertCurrent();if(!sessionCurrent())return unavailable;
      return {state:'unknown',checks:null,reason:code(error.code)??'READINESS_UNAVAILABLE'};
    }
  }
  async function publicationPreview(work,selected,publication,auth,access,statusAccess=access) {
    const platform=publication.platform??publication.name??null,account=publication.accountId??publication.account_id??publication.account??null;
    const empty={state:'unavailable',workId:work.workId,version:selected.versionKnown===false?null:selected.version,platform,account,manifestSha256:null,
      video:null,portraitCover:null,landscapeCover:null,copy:null,
      adoption:{state:'unknown',items:[],reason:'NO_PLATFORM_ADOPTION_EVIDENCE'},reason:'NO_BOUND_PUBLICATION_PREVIEW'};
    if(work.legacy)return empty;
    // A read-only observation inherits the preceding native publication's
    // binding, not a later attempt that happens to share its platform/account.
    const index=(selected.publishing??[]).indexOf(publication);
    const binding=publication.publicationBinding??(index<0?null:selected.publishing.slice(0,index+1).findLast(item=>
      item.platform===platform&&item.accountId===account&&item.publicationBinding)?.publicationBinding);
    const references=(selected.publicationPreviews??[]).filter(item=>item.binding.platform===platform&&item.binding.account===account&&
      item.binding.videoSha256===publication.artifactSha256&&(!binding||digest(item.binding)===digest(binding)));
    if(references.length!==1)return {...empty,reason:references.length?'PUBLICATION_BINDING_AMBIGUOUS':empty.reason};
    try {
      await access.assertCurrent();
      const preview=await readPublicationPreview({pathPolicy,work,version:selected,reference:references[0],check:()=>access.check()});
      await access.assertCurrent();
      const media={};
      for(const key of ['video','portraitCover','landscapeCover']) {
        const file=preview[key];
        if(!file) {media[key]=null;continue;}
        const issued=registry?.registerMany([file],access)?.[0];
        media[key]={relativePath:file.relativePath,kind:file.kind,sha256:file.sha256,bytes:file.size,
          downloadUrl:issued?'/api/baishang/delivery-results/download/'+issued.token:null};
      }
      return {...empty,...preview,...media,source:'package-manifest'};
    } catch(error) {
      // An unavailable file cannot invalidate the status receipt or issue a token.
      // Fail closed on access/identity changes and on any other proof failure.
      if(statusAccess!==access&&['ENOENT','FILE_MISSING'].includes(error.code)) {
        await statusAccess.assertCurrent();
        return {...empty,reason:'FILE_MISSING'};
      }
      await access.assertCurrent();
      if(error.status===403||error.name==='AbortError'||error.code==='PUBLICATION_BINDING_CHANGED')throw error;
      return {...empty,reason:code(error.code)??'PUBLICATION_PREVIEW_UNAVAILABLE'};
    }
  }
  // T6-PRELOAD-01 (r7): a registered media result is prepared in the background for the very member,
  // work and version that registered it. The preparation is read-only: it grants nothing, issues no
  // link and never delays the registration receipt. One preparation runs per member, work and
  // version, so a repeated delivery of the same registration never prepares it twice.
  const backgroundPreparations=new Map();
  const backgroundPreparationKey=(auth,workId,version)=>canonical([auth.ownerKey,auth.ownerEpoch,workId,version]);
  function startBackgroundPreparation(auth,caller,workId,version) {
    const key=backgroundPreparationKey(auth,workId,version);
    if(backgroundPreparations.has(key))return;
    // The sealed projection is published first. The complete derivation continues separately,
    // so opening a card never waits for the optional word-level evidence before it can read.
    const sealed=(async()=>{
      await call({action:'detail',projection:'proofreading',derivationMode:'deferred',ownerEpoch:auth.ownerEpoch,workId,version},
        caller,undefined,{backgroundPreparation:true});
    })().catch(()=>{});
    const full=sealed.then(()=>call({action:'detail',projection:'proofreading',ownerEpoch:auth.ownerEpoch,workId,version},
      caller,undefined,{backgroundPreparation:true})).catch(()=>{});
    if(backgroundPreparations.size>=64)backgroundPreparations.delete(backgroundPreparations.keys().next().value);
    backgroundPreparations.set(key,{sealed,full});
  }
  async function pendingBackgroundPreparation(auth,workId,version,deferred=false) {
    const running=backgroundPreparations.get(backgroundPreparationKey(auth,workId,version));
    // A deferred open joins only the sealed preparation. A default full read joins the
    // corresponding derivation instead of repeating the same native evidence work.
    if(running)await (deferred?running.sealed:running.full);
  }
  async function ingestExecution(input, caller, signal, commitAuthority) {
    const auth=capture(caller,signal);
    if(input?.kind==='media_completed'&&(input.payload?.artifactPublication!==undefined||input.payload?.receipt?.facts?.rendererResult)){
      if(!commitAuthority||!Number.isSafeInteger(commitAuthority.revision)||commitAuthority.revision<0||typeof commitAuthority.check!=='function'
        ||!Array.isArray(commitAuthority.uploadBindings)||commitAuthority.uploadBindings.length>16
        ||!Array.isArray(commitAuthority.dependencies)||commitAuthority.dependencies.length>128)fail('SOURCE_AUTHORITY_REQUIRED',403);
      const ownerCheck=auth.check,sourceCheck=commitAuthority.check;
      auth.check=()=>{ownerCheck();if(sourceCheck()!==undefined)fail('SOURCE_AUTHORITY_REQUIRED',403);ownerCheck();};
      auth.inputAuthorityRevision=commitAuthority.revision;
      auth.inputUploadBindings=json(commitAuthority.uploadBindings);
      auth.inputAuthorityDependencies=json(commitAuthority.dependencies);
      auth.check();
    }
    const trigger=async failed=>{
      if(input?.kind!=='media_completed')return null;
      const state=await auth.store.read(auth.ownerKey,auth.check),work=state.works[input.workId],version=work?.versions.find(item=>item.version===input.version);
      if(!work||!version)return null;
      await queueDeliveryTrigger(auth,{kind:failed?'CARD_WRITE_FAILED':version.kind==='generate'?'ORDER_RECEIPT':'RENDER_WRITTEN',
        taskId:work.task.taskId,sessionId:work.task.sessionId,workId:work.workId,version:version.version,
        durableJobId:version.preparationBinding?.durableJobId??version.durableGeneration?.durableJobId??null});
      return version;
    };
    try {
      const result=await ingestCapturedExecution(input,auth);
      const registered=await trigger(false);
      // T6-PRELOAD-01 (r7): the registered media result is prepared in the background for the very
      // member, work and version that registered it. The receipt is never delayed by it, a repeated
      // delivery never prepares the same version again and the preparation grants nothing.
      if(result.replayed!==true&&registered?.status==='COMPLETED'&&registered.kind!=='generate')
        startBackgroundPreparation(auth,caller,input.workId,input.version);
      return result;
    }
    catch(error) {if(error?.code!=='RENDER_CANCELLED')await trigger(true).catch(()=>{});throw error;}
  }
  async function ingestCapturedExecution(input, auth, expected) {
    shape(input, ['eventId','operationId','workId','version','kind','at','requestDigest','payload']);
    if (![input.eventId,input.operationId,input.workId].every(v => text(v)) || !Number.isSafeInteger(input.version) || input.version < 1 ||
        !['started','progress','media_completed','failed','submission_unknown','publishing_observed','diagnostic'].includes(input.kind) ||
        !HASH.test(input.requestDigest ?? '') || !text(input.at,64) || !Number.isFinite(Date.parse(input.at)) || !object(input.payload)) fail('INVALID_REQUEST',400);
    const body = json(input,input.kind==='media_completed'?32*1024*1024:2*1024*1024), eventKey = digest(input.eventId);
    if(body.payload.durableGeneration!==undefined&&(!expected?.durable||durableAuthorities.get(auth)!==expected.durable||
      digest(body.payload.durableGeneration)!==digest(expected.durable.binding)))fail('GENERATION_DELIVERY_AUTHORITY_REQUIRED',403);
    if(body.payload.mediaFailure!==undefined&&input.kind!=='failed')fail('INVALID_RENDER_FACTS',400);
    if(input.kind==='media_completed'&&Object.hasOwn(body.payload,'facts'))fail('INVALID_RENDER_FACTS',400);
    if(input.kind==='diagnostic'&&body.payload.category!==undefined&&!DIAGNOSTIC_CATEGORIES.includes(body.payload.category))fail('DIAGNOSTIC_CATEGORY_INVALID',400);
    // Observation time is first-write-wins; a poll of the same fact is not a new event.
    const eventDigest = digest({...body,at:null});
    return auth.store.update(auth.ownerKey, auth.check, async state => {
      const work = state.works[input.workId], version = work?.versions.find(v => v.version === input.version);
      if (!version || version.operationId !== input.operationId || version.requestDigest !== input.requestDigest) fail('RESERVATION_MISMATCH');
      authorize(work,auth);
      if(stoppedRender(version)&&(input.kind==='media_completed'||
        input.kind==='failed'&&body.payload.code!=='RENDER_CANCELLED'))fail('RENDER_CANCELLED');
      if(expected?.durable) {
        if(input.kind!=='media_completed'||body.payload.durableGeneration===undefined)fail('GENERATION_DELIVERY_AUTHORITY_REQUIRED',403);
        expected.durable.assertWork(work,version);
        version.durableGeneration=body.payload.durableGeneration;
      }
      if(input.kind==='media_completed'&&(body.payload.artifactPublication!==undefined||body.payload.receipt?.facts?.rendererResult)
        &&(!Number.isSafeInteger(auth.inputAuthorityRevision)||version.identities?.inputAuthorityRevision!==auth.inputAuthorityRevision
          ||!Array.isArray(version.identities?.inputUploadBindings)||digest(version.identities.inputUploadBindings)!==digest(auth.inputUploadBindings)
          ||!Array.isArray(version.identities?.inputAuthorityDependencies)||digest(version.identities.inputAuthorityDependencies)!==digest(auth.inputAuthorityDependencies)))fail('SOURCE_AUTHORITY_REQUIRED',403);
      if(expected&&(generationSourcePin(work,version)!==expected.source||auth.caller&&
        work.grants[auth.caller.sessionId]?.revision!==expected.grantRevision))fail('EXECUTION_BINDING_CHANGED');
      if(expected?.generationProgress&&Number.isSafeInteger(version.progress?.durableRevision)&&
          version.progress.durableRevision>=input.payload.durableRevision)
        return {workId:work.workId,version:version.version,status:version.status,replayed:true};
      if(expected?.snapshot) {
        const pending=checkedGenerationSnapshot(work,version),ready=expected.snapshot;
        if(!pending||pending.state!=='intent'||ready.source.eventId!==input.eventId||
          digest({...pending,state:'ready',files:ready.files})!==digest(ready))fail('GENERATION_SNAPSHOT_CHANGED');
        version.generationSnapshot=ready;
        checkedGenerationSnapshot(work,version);
      }
      if(body.payload.artifactPublication!==undefined){
        if(input.kind!=='media_completed'||!body.payload.receipt||version.status==='FAILED')fail('ARTIFACT_PUBLICATION_INVALID');
        validateArtifactPublication(body.payload.artifactPublication,work,version,auth.ownerKey,body.payload.receipt);
        if(version.artifactPublication&&digest(version.artifactPublication)!==digest(body.payload.artifactPublication))fail('COMPLETION_CONFLICT');
        version.artifactPublication=body.payload.artifactPublication;
      }
      const previous = state.events[eventKey];
      if (previous) {
        if (previous.digest !== eventDigest) fail('EVENT_CONFLICT');
        if(input.kind==='failed'&&version.partialMedia&&body.payload.mediaFailure!==undefined&&digest(version.partialMedia)===digest(body.payload.mediaFailure)) {
          await verifyPartialMedia(work,version,body.payload.mediaFailure,auth);
          authorize(work,auth);
        }
        if(input.kind==='media_completed') {
          if(version.artifactPublication&&body.payload.artifactPublication===undefined)fail('ARTIFACT_PUBLICATION_INVALID');
          await verifyRenderFacts(work,version,body.payload.receipt,auth);
          const artifacts=await verifiedArtifacts(work,body.payload,auth,version,{finished:false});
          authorize(work,auth);
          if(digest(version.artifacts)!==digest(artifacts)){
            // Only a reverified original writer publication can account for a delivery file's
            // changed device number or ctime. Keep all stored artifacts and operation identity.
            const published=auth.publications.get(body.payload.receipt?.output_root);
            if(!published||version.artifacts.length!==artifacts.length)fail('COMPLETION_CONFLICT');
            for(const [index,current] of artifacts.entries()){
              const stored=version.artifacts[index],path=resolve(work.cwd,current.path);
              const identity=published.assertFile(path,current.sha256).identity;
              if(!stored.identity||!deliveryFileIdentityMatches(identity,current.identity)
                ||digest({...stored,identity:{...stored.identity,dev:identity.dev,ctimeNs:identity.ctimeNs}})!==digest(current))fail('COMPLETION_CONFLICT');
            }
          }
          if((version.receipt?.facts!==undefined||body.payload.receipt?.facts!==undefined)&&digest(version.receipt??null)!==digest(body.payload.receipt??null))fail('COMPLETION_CONFLICT');
        }
        await expected?.assertHistoryCurrent();authorize(work,auth);
        return { workId: work.workId, version: version.version, status: version.status, replayed: true };
      }
      if(body.payload.executionBinding!==undefined) {
        const binding=body.payload.executionBinding;
        const modern=binding?.schemaVersion===2;
        shape(binding,['schemaVersion','jobPath','jobSha256','jobDigest','jobId','version',...(modern?['requestId']:['approvalPath','approvalSha256','approvalId']),'taskId','providerBinding']);
        if(version.kind!=='generate'||![1,2].includes(binding.schemaVersion)||binding.version!=='V'+version.version||
          !['jobSha256','jobDigest',...(modern?[]:['approvalSha256'])].every(k=>HASH.test(binding[k]??''))||
          !['jobId',modern?'requestId':'approvalId'].every(k=>text(binding[k]))||
          !text(binding.taskId)||binding.taskId==='UNKNOWN'||!object(binding.providerBinding))fail('EXECUTION_BINDING_INVALID');
        const managed=await artifactAuthority(work,expected?.snapshot?{...version,executionBinding:binding}:version,auth), executionCwd=managed?.workspaceRoot??work.cwd;
        for(const key of ['jobPath',...(modern?[]:['approvalPath'])]) {
          const path=binding[key];
          if(!text(path,2048)||!modern&&(isAbsolute(path)||(key==='approvalPath'&&!path.startsWith('approved/'))))fail('EXECUTION_BINDING_INVALID');
          const file=await resolveDeliveryFile(executionCwd,path,'data','执行绑定');
          auth.check();
          const fileSha=await sha256File(file.realPath);
          auth.check();
          if(fileSha!==binding[key==='jobPath'?'jobSha256':'approvalSha256'])fail('EXECUTION_BINDING_CHANGED');
        }
        await managed?.assertCurrent();
        if(version.executionBinding&&digest(version.executionBinding)!==digest(binding))fail('EXECUTION_BINDING_CONFLICT');
        version.executionBinding=binding;
      }
      if(body.payload.preparationBinding!==undefined&&body.payload.preparation===undefined)fail('PREPARATION_BINDING_INVALID');
      if(body.payload.preparation!==undefined) {
        const recovering=failedPreparation(version);
        if(version.kind!=='generate'||input.kind!=='progress'||!object(body.payload.preparation))fail('PREPARATION_INVALID');
        if(version.preparation&&digest(version.preparation)!==digest(body.payload.preparation))fail('PREPARATION_CONFLICT');
        if(body.payload.preparationBinding!==undefined) {
          if(version.preparation!==undefined&&version.preparationBinding===undefined)fail('PREPARATION_BINDING_LEGACY');
          validatePreparationBinding(body.payload.preparationBinding,work,{...version,preparation:body.payload.preparation});
          if(version.preparationBinding&&digest(version.preparationBinding)!==digest(body.payload.preparationBinding))fail('PREPARATION_BINDING_CONFLICT');
          version.preparationBinding=body.payload.preparationBinding;
        }
        version.preparation=body.payload.preparation;
        if(recovering&&body.payload.preparationBinding!==undefined) {
          version.status='RESERVED';version.completedAt=null;
          version.diagnostics.push({eventId:input.eventId,at:input.at,kind:'diagnostic',category:'execution',code:'PREPARATION_RECOVERED'});
        }
      }
      if(body.payload.publicationBinding!==undefined) {
        const binding=body.payload.publicationBinding;
        shape(binding,['workId','taskId','rootIntentId','intentId','platform','account','version','packageId','manifestSha256','videoSha256','originalReceiptSha256']);
        if(input.kind!=='publishing_observed'||binding.workId!==work.workId||binding.taskId!==work.task.taskId||binding.version!==version.version||
          !['rootIntentId','intentId','manifestSha256','videoSha256','originalReceiptSha256'].every(k=>HASH.test(binding[k]??''))||
          !['platform','account','packageId'].every(k=>text(binding[k],300))||binding.platform!==body.payload.platform||binding.account!==body.payload.accountId||
          binding.videoSha256!==body.payload.artifactSha256)fail('PUBLICATION_BINDING_REQUIRED');
        version.identities??={};version.identities.publications??=[];
        const existing=version.identities.publications.find(p=>p.intentId===binding.intentId&&p.platform===binding.platform);
        if(existing&&digest(existing)!==digest(binding))fail('PUBLICATION_BINDING_CONFLICT');
        if(!existing)version.identities.publications.push(binding);
      }
      if(body.payload.publicationPreview!==undefined) {
        shape(body.payload.publicationPreview,['manifestPath'],['resume']);
        const resume=body.payload.publicationPreview.resume;
        if(resume!==undefined){shape(resume,['id','sha256']);if(!HASH.test(resume.id??'')||!HASH.test(resume.sha256??''))fail('PUBLICATION_BINDING_REQUIRED');}
        if(!body.payload.publicationBinding||input.kind!=='publishing_observed')fail('PUBLICATION_BINDING_REQUIRED');
        const reference={binding:body.payload.publicationBinding,manifestPath:body.payload.publicationPreview.manifestPath,...(resume?{resume}:{})};
        if(!text(reference.manifestPath,2048))fail('PUBLICATION_PREVIEW_INVALID');
        try {canonicalDeliveryPath(reference.manifestPath);} catch {fail('PUBLICATION_PREVIEW_INVALID');}
        // Preview availability must never suppress a durable publication status.
        // The detail reader independently verifies this reference and its files.
        version.publicationPreviews??=[];
        const existing=version.publicationPreviews.find(item=>item.binding.intentId===reference.binding.intentId&&item.binding.platform===reference.binding.platform);
        if(existing&&digest(existing)!==digest(reference)) {
          if(existing.resume||!resume||digest({binding:reference.binding,manifestPath:reference.manifestPath})!==digest(existing))fail('PUBLICATION_BINDING_CONFLICT');
          existing.resume=resume;
        }
        if(!existing)version.publicationPreviews.push(reference);
      }
      if (input.kind === 'media_completed') {
        if (body.payload.receipt && (body.payload.receipt.session_id !== work.task.sessionId ||
            body.payload.receipt.task_id !== work.task.taskId || body.payload.receipt.version !== version.version ||
            !isAbsolute(body.payload.receipt.output_root ?? ''))) fail('RECEIPT_MISMATCH');
        if (body.payload.record && (!validDeliveryProjectionRecord(body.payload.record) || body.payload.record.task_id !== work.task.taskId)) fail('RECORD_INVALID');
        await verifyRenderFacts(work,version,body.payload.receipt,auth);
        const artifacts = await verifiedArtifacts(work,body.payload,auth,version,{finished:false});
        authorize(work,auth);
        if (version.status === 'COMPLETED' && digest(version.artifacts) !== digest(artifacts)) fail('COMPLETION_CONFLICT');
        if(version.status==='COMPLETED'&&(version.receipt?.facts!==undefined||body.payload.receipt?.facts!==undefined)&&
          digest(version.receipt??null)!==digest(body.payload.receipt??null))fail('COMPLETION_CONFLICT');
        version.status = 'COMPLETED'; version.completedAt ??= input.at; version.artifacts = artifacts;
        if (body.payload.receipt) version.receipt = body.payload.receipt;
        if (body.payload.record) version.record = tokenless(body.payload.record);
      } else if (input.kind === 'failed') {
        const failure=durationFailure(version,body.payload);
        if(body.payload.mediaFailure!==undefined&&version.status!=='COMPLETED') {
          try {
            fact(body.payload.mediaFailure?.failure?.code===body.payload.code);
            const partial=await verifyPartialMedia(work,version,body.payload.mediaFailure,auth);
            if(version.partialMedia) {
              const previous=version.partialMedia.stages??[];
              fact(previous.length<=body.payload.mediaFailure.stages.length&&previous.every((stage,index)=>digest(stage)===digest(body.payload.mediaFailure.stages[index])));
            }
            version.partialMedia=body.payload.mediaFailure;
            version.artifacts=body.payload.code==='RENDER_CANCELLED'
              ?withoutUnacceptedFiles(version.artifacts,partial.files):partial.files;
          } catch(error) {
            authorize(work,auth);
            version.diagnostics.push({eventId:input.eventId,at:input.at,kind:'diagnostic',category:'execution',code:'PARTIAL_MEDIA_INVALID'});
          }
        }
        if (version.status !== 'COMPLETED') { version.status = 'FAILED'; version.completedAt ??= input.at; }
        version.diagnostics.push({ eventId: input.eventId, at: input.at, kind: input.kind, category:'execution',code: /^[A-Z0-9_:-]{1,100}$/.test(body.payload.code ?? '') ? body.payload.code : 'EXECUTION_FAILED',...(failure??{}),...(mediaFailureDetails(body.payload.code,body.payload.details)?{details:mediaFailureDetails(body.payload.code,body.payload.details)}:{}) });
      } else if (input.kind === 'started') {
        if (version.status === 'RESERVED') version.status = 'PROCESSING';
      } else if (input.kind === 'progress') {
        if (!['COMPLETED','FAILED'].includes(version.status)) {
          const {preparationBinding:_privateBinding,...progress}=body.payload;
          version.progress=progress;
        }
      } else if (input.kind === 'submission_unknown' && version.kind === 'generate' && body.payload.platform === undefined) {
        version.diagnostics.push({eventId:input.eventId,at:input.at,kind:input.kind,category:'execution',
          code:/^[A-Z0-9_:-]{1,100}$/.test(body.payload.code??'')?body.payload.code:'GENERATION_SUBMISSION_UNKNOWN'});
      } else if (input.kind === 'publishing_observed' || input.kind === 'submission_unknown') {
        if (body.payload.artifactSha256 && !deliveryArtifacts(work,version).some(f => f.sha256 === body.payload.artifactSha256)) fail('PUBLICATION_ARTIFACT_MISMATCH');
        if (!text(body.payload.platform,64) || !text(body.payload.accountId,256) || !HASH.test(body.payload.artifactSha256 ?? '')) fail('PUBLICATION_BINDING_REQUIRED');
        version.publishing.push({ ...body.payload, eventId: input.eventId, at: input.at, ...(input.kind === 'submission_unknown' ? { status: 'UNKNOWN' } : {}) });
      } else {
        version.diagnostics.push({ eventId: input.eventId, at: input.at, kind: input.kind,category:body.payload.category??'unknown',
          code: /^[A-Z0-9_:-]{1,100}$/.test(body.payload.code ?? '') ? body.payload.code : 'OBSERVATION_RECORDED' });
      }
      const cancellation=renderCancellation(version),recent=version.diagnostics.slice(-100);
      if(stoppedRender(version)&&cancellation&&!recent.includes(cancellation))recent[0]=cancellation;
      version.diagnostics=recent;
      await expected?.assertHistoryCurrent();authorize(work,auth);
      state.events[eventKey] = { workId: work.workId, version: version.version, digest: eventDigest, at:input.at };
      work.updatedAt=new Date(now()).toISOString();
      return { workId: work.workId, version: version.version, status: version.status, replayed: false };
    });
  }
  // Existing work progress channel, restricted to the original enrolled task.
  // The UI reads full live status through readGeneration; no private scope or
  // provider/task/credential payload is persisted or sent to a renderer here.
  async function observeGenerationProgress(event,scope) {
    validateGenerationStatus(event,event?.durableJobId);
    if(typeof event.durableJobId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(event.durableJobId))fail('GENERATION_STATUS_INVALID');
    const auth=capture(undefined,scope?.signal,true),baseCheck=auth.check;
    auth.check=()=>{
      baseCheck();
      if(typeof scope?.assertCurrent!=='function'||scope.ownerKey!==auth.ownerKey)fail('MEMBER_CHANGED',403);
      const result=scope.assertCurrent();
      if(result!==undefined){if(result?.then)Promise.resolve(result).catch(()=>{});fail('MEMBER_CHANGED',403);}
    };
    auth.check();
    const service=new Proxy({}, {get(_target,key){const current=getGenerationService?.(),value=current?.[key];return typeof value==='function'?value.bind(current):value;}});
    const ownerCheck=auth.check;
    auth.check=()=>{ownerCheck();if(typeof service.status!=='function')fail('GENERATION_CONTROL_UNAVAILABLE');};
    auth.check();
    const current=service.status(event.durableJobId);validateGenerationStatus(current,event.durableJobId);auth.check();
    if(current.revision>event.revision)return;
    if(current.revision!==event.revision||current.phase!==event.phase||current.updatedAt!==event.updatedAt)fail('GENERATION_STATUS_INVALID');
    const state=await auth.store.readAuthority(auth.ownerKey,auth.check);auth.check();
    const matches=Object.values(state.works).flatMap(work=>work.legacy?[]:work.versions
      .filter(version=>version.kind==='generate'&&(version.preparationBinding?.durableJobId??legacyDurableJobId(version))===event.durableJobId)
      .map(version=>({work,version})));
    if(matches.length!==1)fail('PREPARATION_BINDING_UNAVAILABLE');
    const {work,version}=matches[0];
    if(version.preparationBinding)validatePreparationBinding(version.preparationBinding,work,version);
    const bound=await getBoundExecution(work.task,version.version,{sessionId:work.task.sessionId});auth.check();
    if(!bound?.authority||digest(bound.preparationBinding??null)!==digest(version.preparationBinding??null)||
      digest(bound.executionBinding??null)!==digest(version.executionBinding??null))fail('PREPARATION_BINDING_DRIFT');
    await bound.authority.assertCurrent();auth.check();
    const provider=version.preparationBinding?.providerBinding??version.executionBinding?.providerBinding;
    if(scope.providerKey!==digest(provider)||scope.accountKey!==digest({ownerKey:auth.ownerKey,provider:provider.kind,
      baseUrl:provider.baseUrl,credentialRef:provider.credentialRef}))fail('PREPARATION_BINDING_DRIFT');
    if(!(Number.isSafeInteger(version.progress?.durableRevision)&&version.progress.durableRevision>=event.revision))
      await ingestCapturedExecution({eventId:'generation-'+digest([event.durableJobId,event.revision]),
      operationId:version.operationId,workId:work.workId,version:version.version,kind:'progress',at:event.updatedAt,
      requestDigest:version.requestDigest,payload:{stage:event.phase,durableRevision:event.revision,durableJobId:event.durableJobId}},auth,
      {source:generationSourcePin(work,version),generationProgress:true,assertHistoryCurrent:async()=>{auth.check();await bound.authority.assertCurrent();auth.check();}});
    auth.check();
    if(event.phase==='DELIVERED') {
      const managed=await captureDurableDelivery(event.durableJobId,auth);auth.check();
      await presentRegisteredGeneration(managed,work,version,auth);
    }
  }

  async function generationState(work,version,auth,action='readGeneration',request={},signal,includeQuote=true) {
    if(work.legacy||version?.kind!=='generate')fail('PREPARATION_BINDING_UNAVAILABLE');
    if(version.preparationBinding)validatePreparationBinding(version.preparationBinding,work,version);
    const durableJobId=version.preparationBinding?.durableJobId??legacyDurableJobId(version);
    if(!durableJobId)fail('PREPARATION_BINDING_UNAVAILABLE');
    if(request.durableJobId!==undefined&&request.durableJobId!==durableJobId)fail('PREPARATION_BINDING_DRIFT');
    const bound=await getBoundExecution(work.task,version.version,{sessionId:work.task.sessionId},signal);
    auth.check();
    if(!bound?.authority||digest(bound.preparationBinding??null)!==digest(version.preparationBinding??null)||
      digest(bound.executionBinding??null)!==digest(version.executionBinding??null))fail('PREPARATION_BINDING_DRIFT');
    const service=new Proxy({}, {get(_target,key){const current=getGenerationService?.(),value=current?.[key];return typeof value==='function'?value.bind(current):value;}});
    const method={readGeneration:'readOriginal',cancelGeneration:'cancelOriginal'}[action];
    if(typeof service[method]!=='function')fail('GENERATION_CONTROL_UNAVAILABLE');
    const controller=new AbortController(),currentSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    const check=()=>{
      auth.check();bound.authority.check();currentSignal.throwIfAborted();
      if(typeof service[method]!=='function')fail('GENERATION_CONTROL_UNAVAILABLE');
    };
    await bound.authority.assertCurrent();check();
    const input={workId:work.workId,version:'V'+version.version,durableJobId,
      ...(action==='readGeneration'?{}:{expectedRevision:request.expectedRevision})};
    let returned=await service[method](input,{signal:currentSignal,assertCurrent:check});
    check();await bound.authority.assertCurrent();check();
    const validateResult=(value,quote=false)=>{
      shape(value,['workId','version','durableJobId','status',...(quote?['quoteCard']:[])]);
      if(value.workId!==input.workId||value.version!==input.version||value.durableJobId!==durableJobId)fail('PREPARATION_BINDING_DRIFT');
      const returned=value;
    const status=returned.status;
      validateGenerationStatus(status,durableJobId);
      return status;
    };
    let status=validateResult(returned),quoteCard;
    if(includeQuote&&action==='readGeneration'&&typeof service.readOriginalQuote==='function') {
      try {
        const quoted=await service.readOriginalQuote({...input,expectedRevision:status.revision},{signal:currentSignal,assertCurrent:check});
        check();await bound.authority.assertCurrent();check();
        const quotedStatus=validateResult(quoted,true);
        if(quotedStatus.revision<status.revision)fail('DURABLE_STATE_CONFLICT');
        // Quote is informational; only the original task locator binds this read.
        quoteCard=validateQuote(quoted.quoteCard);status=quotedStatus;
      } catch(error) {
        check();await bound.authority.assertCurrent();check();
        if(!['GENERATION_QUOTE_UNAVAILABLE','QUOTE_EXPIRED','DURABLE_STATE_CONFLICT'].includes(error?.code))throw error;
        returned=await service.readOriginal(input,{signal:currentSignal,assertCurrent:check});
        check();await bound.authority.assertCurrent();check();status=validateResult(returned);
      }
    }
    check();
    return {workId:work.workId,version:version.version,durableJobId,generation:{status:json(status),...(quoteCard?{quoteCard}: {})}};
    function validateQuote(card) {
      shape(card,['schemaVersion','kind','jobId','jobVersion','model','provider','spec','characters','estimate','expiresAt','requiresNativePaidConfirmation','providerBill','memberCharge']);
      shape(card.provider,['displayName']);shape(card.spec,['resolution','ratio','durationSeconds','generateAudio']);
      shape(card.estimate,['currency','scale','minUnits','maxUnits','basis']);
      const units=v=>typeof v==='string'&&/^(?:0|[1-9][0-9]*)$/.test(v);
      const estimate=card.estimate;
      const amountValid=estimate.basis==='UNKNOWN'?estimate.minUnits===null&&estimate.maxUnits===null
        :estimate.basis==='ESTIMATE_ONLY'&&units(estimate.minUnits)&&units(estimate.maxUnits)&&BigInt(estimate.minUnits)<=BigInt(estimate.maxUnits);
      if(card.schemaVersion!==1||card.kind!=='seedance_quote'||card.jobId!==work.task.taskId||card.jobVersion!==input.version||
        !text(card.model,128)||!text(card.provider.displayName,64)||!text(card.spec.resolution)||!text(card.spec.ratio)||
        !(card.expiresAt===null||typeof card.expiresAt==='string'&&Number.isFinite(Date.parse(card.expiresAt)))||
        card.requiresNativePaidConfirmation!==false||card.providerBill!=='UNKNOWN'||card.memberCharge!=='UNKNOWN'||
        !(card.spec.durationSeconds===-1||Number.isSafeInteger(card.spec.durationSeconds)&&card.spec.durationSeconds>=1)||
        typeof card.spec.generateAudio!=='boolean'||estimate.currency!=='CNY'||estimate.scale!==1000000||!amountValid||
        !Array.isArray(card.characters))fail('GENERATION_QUOTE_INVALID');
      for(const character of card.characters){shape(character,['name','usesVoice']);if(!text(character.name,64)||typeof character.usesVoice!=='boolean')fail('GENERATION_QUOTE_INVALID');}
      return json(card);
    }
  }

  const playbackProofs=new Map(),pendingPlaybackProofs=new Map();
  // T6-PRELOAD-01 (r5): a completed pin proof of one binding, authority generation, private root and
  // session. Another scope never inherits it, and a peer reading the same bytes is joined instead of
  // reading them a second time.
  const pinProofs=new Map(),pendingPinProofs=new Map();
  // T6-PRELOAD-01 (r5): the other scope never competes with the first screen. It starts only when no
  // foreground read of this work started inside the quiet window, and it waits at most the cap.
  const lastForegroundRead=new Map();
  // T6-PRELOAD-01 (r5): a repeated trigger of the same remembered target joins the running preparation
  // instead of reading the same bytes again.
  const pendingPreparations=new Map();
  // T6-PRELOAD-01 (r5): the complete source proof of one version runs in the background for the binding
  // of this round and stays joinable. It is never skipped: every capability action still asserts it, and
  // a later identity read of the same version reports its completion.
  const backgroundSourceProofs=new Map();
  // T6-PRELOAD-01 (r5): the registered publication of one version is proved by its recorded identity,
  // and a proof this service already completed for the same binding is reused after every leaf identity
  // is checked again. Only a binding without a completed proof reads the small receipts again.
  const publicationLightProofs=new Map();
  const installProvenPublication=async(auth,work,version,receipt)=>{
    if(!version.artifactPublication)return;
    const binding=digest([auth.ownerKey,work.workId,version.version,version.requestDigest,version.snapshot,receipt,version.artifactPublication,[],true,'identity']);
    const proven=publicationLightProofs.get(binding)??publicationProofs.get(binding);
    let access=proven?.access??null;
    if(access){
      try{
        access.assertFiles();
        for(const [path,identity] of proven.inputPins)
          fact(realpathSync(path)===path&&deliveryFileIdentityMatches(identity,deliveryFileIdentity(lstatSync(path,{bigint:true}))));
      }catch{publicationLightProofs.delete(binding);publicationProofs.delete(binding);access=null;}
    }
    if(!access){
      access=await verifyPublicationIdentity(version.artifactPublication,work,version,auth.ownerKey,async()=>authorize(work,auth),receipt);
      publicationLightProofs.set(binding,{access,inputPins:new Map()});
      while(publicationLightProofs.size>8)publicationLightProofs.delete(publicationLightProofs.keys().next().value);
    }
    (auth.publications??=new Map()).set(receipt.output_root,{...access});
  };
  const sourceProofKey=(work,version,auth)=>canonical([auth.ownerKey??null,auth.ownerEpoch??null,auth.bindings?.root??null,auth.caller?.sessionId??null,work.workId,version.version,version.requestDigest??null]);
  const sourceProofState=(work,version,receipt,auth)=>backgroundSourceProofs.get(sourceProofKey(work,version,auth))??{state:'pending',reason:'SOURCE_PROOF_RUNNING'};
  const backgroundSourceProof=(work,version,receipt,auth)=>{
    const key=sourceProofKey(work,version,auth);
    const existing=backgroundSourceProofs.get(key);
    if(existing)return existing;
    const entry={state:'pending',reason:'SOURCE_PROOF_RUNNING'};
    backgroundSourceProofs.set(key,entry);
    while(backgroundSourceProofs.size>16)backgroundSourceProofs.delete(backgroundSourceProofs.keys().next().value);
    // The background proof runs on its own publications map: a half-built publication of this proof
    // must never be read by the foreground of the same request.
    const isolated={...auth,publications:new Map()};
    void verifyRenderFacts(work,version,receipt,isolated,{recorded:true,contentProof:'identity'})
      .then(()=>{entry.state='ready';entry.reason=null;},
        error=>{entry.state='failed';entry.reason=/^[A-Z][A-Z0-9_]{0,99}$/.test(error?.code??'')?error.code:'SOURCE_PROOF_FAILED';});
    return entry;
  };
  const QUIET_WINDOW_MS=400,QUIET_STEP_MS=50,QUIET_MAX_MS=20000;
  const quiet=async workId=>{
    const deadline=now()+QUIET_MAX_MS;
    while(now()<deadline){
      const last=lastForegroundRead.get(workId);
      if(last===undefined||now()-last>=QUIET_WINDOW_MS)return;
      await new Promise(resolve=>{const timer=setTimeout(resolve,QUIET_STEP_MS);timer.unref?.();});
    }
  };
  const pinProofScope=auth=>({key:pin=>canonical([auth.ownerKey??null,auth.ownerEpoch??null,auth.bindings?.root??null,auth.caller?.sessionId??null,pin.path,pin.sha256]),completed:pinProofs,pending:pendingPinProofs});
  // T6-PRELOAD-01: paging slices one sealed proofread projection. The same sealed evidence is prepared once per
  // authority generation instead of being re-read and re-derived for every page; the four authority checks still
  // decide on every request, and every sealed digest is part of the key.
  const proofreadProjections=new Map();
  // D7-VC (chat D, D7-2): chat C's task snapshot reads one work's card plan here (SNAPSHOT-CONTRACT §1
  // generationPlan, source 'video-card'). Read-only; the caller is the generating session, checked like any work read.
  async function workPlanSnapshot(workId, caller, signal) {
    const auth=capture(caller,signal);
    if(!text(workId))fail('INVALID_REQUEST',400);
    const state=await auth.store.read(auth.ownerKey,auth.check),work=state.works[workId];
    if(!work)fail('WORK_NOT_FOUND',404);
    if(work.legacy)fail('PLAN_NOT_APPLICABLE',409);
    authorize(work,auth);
    const ref=workPlanSnapshotRef(work);
    auth.check();
    return ref;
  }
  // D8 (chat D, owner decision 19 Oct "editing before payment"): before chat C submits a prepared generate version
  // (ark_generation_execute, the paid step), it asks whether the card plan was saved after that preparation started.
  // If so: WORK_PLAN_CHANGED (with workId/version), nothing is submitted or charged, and the work is prepared again from
  // the card plan. Read-only.
  // Target {durableJobId, taskId?, version?}: the prepare receipt carries durable_job_id, task_id and version ('V1'),
  // not a work id. The version is found by its durable job binding, or else by the caller's own task and version
  // (review fix: a binding written late must not fail open). Only when neither finds a version is the answer
  // {matched:false}: no work version exists, so no card can have edited a plan for it. (workId, versionNumber) also works.
  // Generation scope, like getBoundExecution (review fix: a non-generation capture refused legitimate generations).
  async function assertPreparationPlanCurrent(target, versionNumber, caller, signal) {
    const byJob=object(target);
    if(byJob){signal=caller;caller=versionNumber;}
    const auth=capture(caller,signal,true);
    const jobId=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
    const taskVersion=byJob&&target.version!==undefined?(typeof target.version==='string'&&/^V[1-9][0-9]{0,8}$/.test(target.version)?Number(target.version.slice(1))
      :Number.isSafeInteger(target.version)&&target.version>0?target.version:NaN):undefined;
    if(byJob?(Object.keys(target).some(k=>!['durableJobId','taskId','version'].includes(k))||typeof target.durableJobId!=='string'||!jobId.test(target.durableJobId)
        ||(target.taskId===undefined)!==(target.version===undefined)||(target.taskId!==undefined&&(!text(target.taskId)||!Number.isSafeInteger(taskVersion)||!caller)))
      :(!text(target)||!Number.isSafeInteger(versionNumber)||versionNumber<1))fail('INVALID_REQUEST',400);
    const state=await auth.store.read(auth.ownerKey,auth.check);
    let work,version;
    if(byJob) {
      for(const item of Object.values(state.works)) {
        const found=item.legacy?null:item.versions.find(v=>v.kind==='generate'&&
          [v.preparationBinding?.durableJobId,v.durableGeneration?.durableJobId,legacyDurableJobId(v)].includes(target.durableJobId));
        if(found){work=item;version=found;break;}
      }
      if(!work&&target.taskId!==undefined) {
        work=Object.values(state.works).find(item=>!item.legacy&&item.task?.sessionId===caller.sessionId&&item.task?.taskId===target.taskId);
        version=work?.versions.find(v=>v.version===taskVersion);
        if(!version)work=undefined;
      }
      if(!work){auth.check();return {durableJobId:target.durableJobId,matched:false,current:true};}
    } else {
      work=state.works[target];
      if(!work)fail('WORK_NOT_FOUND',404);
      if(work.legacy)fail('PLAN_NOT_APPLICABLE',409);
      version=work.versions.find(item=>item.version===versionNumber);
    }
    authorize(work,auth);
    if(!version)fail('VERSION_NOT_FOUND',404);
    if(version.kind!=='generate')fail('PLAN_NOT_APPLICABLE',409);
    const current=preparationPlanCurrent(work,version);
    auth.check();
    // The error names the work, so a new request can prepare again from that work's card plan (workPlanSnapshot).
    if(!current)throw Object.assign(new VideoWorksError('WORK_PLAN_CHANGED',409),{workId:work.workId,version:version.version});
    return {workId:work.workId,version:version.version,matched:true,current:true,cardRevision:work.plan?.revision??0};
  }
  // Review fix (D-8): the card says "V{n} will not be submitted" only while a pre-submit check is registered. Chat C (and
  // T5, after the paid-confirmation click) register theirs; without one the card says the edit applies to later
  // preparations only. Returns the unregister function.
  const preSubmitChecks=new Set();
  function registerPreSubmitPlanCheck(name) {
    if(!text(name,64))fail('INVALID_REQUEST',400);
    const token={name};preSubmitChecks.add(token);
    return () => { preSubmitChecks.delete(token); };
  }
  const guardedPending=value=>value?.pending?{...value,pending:{...value.pending,guarded:preSubmitChecks.size>0}}:value;
  // The ordinary library can locate a known original session without a model turn.
  // Inspection never calls the renderer, publishes a manifest or clears old claims.
  async function originalRecovery(request, auth, result) {
    const write=['recoverOriginalRecovery','retryPostprocess'].includes(request.action),postprocess=request.action==='retryPostprocess',list=request.action==='listOriginalRecovery';
    shape(request,['action','ownerEpoch','sessionId',...(!list?['taskId','operationId']:[]),...(write?['expectedObservation']:[]),...(postprocess?['workId','version','durableJobId']:[])]);
    if(!text(request.sessionId)||!list&&(!text(request.taskId)||!text(request.operationId))||write&&!HASH.test(request.expectedObservation??''))fail('INVALID_REQUEST',400);
    if(auth.caller)fail('UI_ONLY',403);
    const reader=query(),readerKey=serviceIdentity(reader),registration=sessionQueryRegistration?.();
    if(typeof reader.observeSession!=='function')fail('SOURCE_STATE_UNAVAILABLE');
    const check=()=>{auth.check();if(serviceIdentity(query())!==readerKey||sessionQueryRegistration?.()!==registration)fail('SOURCE_CHANGED');};
    const observation=await reader.observeSession(request.sessionId,{signal:auth.signal,projectionMode:'none'});
    let header;
    try {check();header=structuredClone(observation.header);if(header?.id!==request.sessionId||!sameOwner(header.accountOwner,auth.captured.accountOwner)||!isAbsolute(header.cwd??''))fail('SESSION_NOT_OWNED',403);}
    finally {observation?.[Symbol.dispose]?.();}
    if(typeof auth.bindings.readSourceConversation!=='function')fail('SOURCE_STATE_UNAVAILABLE');
    const source=await auth.bindings.readSourceConversation({sessionId:header.id,cwd:header.cwd},auth.captured,auth.signal);check();
    if(!['available','archived','missing','unknown','forbidden','unbound'].includes(source?.status))fail('SOURCE_STATE_UNAVAILABLE');
    if(source.status==='available'&&(source.sessionId!==header.id||source.workspace?.path!==header.cwd))fail('SOURCE_BINDING_MISMATCH');
    const state=await auth.store.read(auth.ownerKey,check),records=Object.values(state.preparations??{}).filter(r=>r.task.sessionId===header.id);
    const works=Object.values(state.works).filter(w=>w.task.sessionId===header.id&&!w.legacy);
    const publicSource={status:source.status,reason:source.reason??null};
    if(list)return result(request.action,{sessionId:header.id,source:publicSource,items:records.filter(r=>!r.migratedTo).map(r=>({task:json(r.task),operationId:r.operationId,
      sourceSha256:r.selection.request.source?.sha256??null,status:r.attempts.at(-1).status,attemptId:r.currentAttemptId,
      workId:works.find(w=>sameTask(w.task,r.task))?.workId??null,canRecover:false})),
      works:works.map(w=>({workId:w.workId,displayId:w.displayId,task:json(w.task),versions:w.versions.map(v=>({version:v.version,status:v.status,operationId:v.operationId}))})),
      reason:records.length?null:'ORIGINAL_PREPARATION_UNAVAILABLE'});
    const original=state.preparations?.[digest(request.operationId)];
    if(!original||original.task.sessionId!==header.id||original.task.taskId!==request.taskId||original.cwd!==header.cwd)fail('ORIGINAL_TASK_BINDING_MISMATCH');
    let record=original;const seen=new Set();
    while(record.migratedTo){if(seen.has(record.operationId))fail('ASR_PREPARATION_CONFLICT');seen.add(record.operationId);const next=state.preparations[digest(record.migratedTo)];
      if(!next||next.migrationFrom?.operationId!==record.operationId||!sameTask(next.task,record.task))fail('ASR_PREPARATION_CONFLICT');record=next;}
    const related=works.filter(w=>sameTask(w.task,record.task));if(related.length>1)fail('ORIGINAL_TASK_BINDING_MISMATCH');
    const work=related[0],claimRecord=records.find(r=>sameTask(r.task,record.task)&&r.originalCardRecovery),claim=claimRecord?.originalCardRecovery;
    if(write&&claim)fail('ORIGINAL_RECOVERY_CONSUMED');
    if(work&&work.cwd!==header.cwd)fail('WORKSPACE_CHANGED');
    const taskLedger=value=>digest([Object.values(value.preparations??{}).filter(r=>sameTask(r.task,record.task)),Object.values(value.works).filter(w=>sameTask(w.task,record.task))]);
    const ledgerPin=taskLedger(state);
    const versions=work?.versions??[],rendered=record.render&&versions.find(v=>v.version===record.render.version&&v.operationId===record.operationId);
    const sourceVersion=versions.find(v=>v.kind==='generate'&&v.status==='COMPLETED');
    const postprocessTarget=sourceVersion?.durableGeneration?{workId:work.workId,version:sourceVersion.version,durableJobId:sourceVersion.durableGeneration.durableJobId}:null;
    if(postprocess&&(!postprocessTarget||request.workId!==postprocessTarget.workId||request.version!==postprocessTarget.version||request.durableJobId!==postprocessTarget.durableJobId))fail('ORIGINAL_GENERATION_BINDING_UNAVAILABLE');
    const recovery={postprocess:postprocessTarget,task:json(record.task),operationId:record.operationId,sourceSha256:record.selection.request.source?.sha256??null,
      attemptId:record.currentAttemptId,canRecover:false,reason:null,state:claim?.state??'UNVERIFIED',delivered:false,
      workId:work?.workId??null,resultVersion:null,observation:null,history:record.attempts.map(a=>({attemptId:a.attemptId,status:a.status,code:a.errorCode})),previousRecovery:claim?json(claim):null};
    const unavailable=reason=>{recovery.reason=reason;recovery.observation=digest([auth.ownerEpoch,record,versions,reason]);return result(request.action,{source:publicSource,recovery});};
    if(source.status!=='available')return unavailable(source.reason??'SOURCE_SESSION_UNAVAILABLE');
    try {if(auth.session(header.id).cwd!==header.cwd)fail('WORKSPACE_CHANGED');}catch(error){if(error.code==='SESSION_NOT_OWNED')return unavailable('SOURCE_SESSION_NOT_LOADED');throw error;}
    // Existing committed results are selected by their original reservation, never remade.
    if(rendered?.status==='COMPLETED'&&rendered.receipt){
      const bound=await getBoundExecution(record.task,rendered.version,{sessionId:header.id},auth.signal);check();
      await bound?.authority?.assertCurrent();check();
      if(!bound?.receipt||bound.reservation.workId!==work.workId||bound.reservation.operationId!==record.operationId||digest(bound.receipt)!==digest(rendered.receipt))fail('RECEIPT_MISMATCH');
      recovery.state='COMPLETED';recovery.resultVersion=rendered.version;recovery.delivered=true;return unavailable('ORIGINAL_RESULT_AVAILABLE');
    }
    if(record.cancelled||record.attempts.at(-1).hostAdopted)return unavailable('ORIGINAL_PREPARATION_NOT_RECOVERABLE');
    if(record.render||versions.some(v=>!['COMPLETED','FAILED'].includes(v.status)))return unavailable('ORIGINAL_SUBMISSION_UNKNOWN');
    if(versions.some(v=>v.kind!=='generate'&&v.status==='COMPLETED'))return unavailable('LATER_RESULT_REQUIRES_VERIFICATION');
    if(claim)return unavailable('ORIGINAL_RECOVERY_CONSUMED');
    const generated=versions.filter(v=>v.kind==='generate'&&v.status==='COMPLETED');
    let managed;
    if(generated.length){
      if(generated.length!==1||!generated[0].durableGeneration) return unavailable('ORIGINAL_GENERATION_BINDING_UNAVAILABLE');
      const version=generated[0];
      if(version.postprocessRecovery&&(version.postprocessRecovery.state!=='FAILED'||version.postprocessRecovery.sourcePin!==generationSourcePin(work,version)))return unavailable('ORIGINAL_POSTPROCESS_CLAIM_UNVERIFIED');
      managed=await captureDurableDelivery(version.durableGeneration.durableJobId,auth);managed.assertWork(work,version);await managed.assertCurrent();check();
      if(record.selection.request.source?.sha256!==managed.receipt.value.video.sha256)return unavailable('ORIGINAL_SOURCE_MISMATCH');
      let origin=record;const parents=new Set();
      while(origin.migrationFrom){if(parents.has(origin.operationId))fail('ASR_PREPARATION_CONFLICT');parents.add(origin.operationId);origin=state.preparations[digest(origin.migrationFrom.operationId)];if(!origin)fail('ASR_PREPARATION_CONFLICT');}
      const operation='generation-postprocess-'+digest([version.durableGeneration.durableJobId,managed.record.jobDigest]);
      if(![operation,operation+'-recovery-1'].includes(origin.operationId))return unavailable('ORIGINAL_GENERATION_BINDING_UNAVAILABLE');
    }
    const service=getPostprocessService?.(),serviceKey=serviceIdentity(service);
    if(typeof service?.inspect!=='function'||typeof service?.retry!=='function')return unavailable('POSTPROCESS_RETRY_UNAVAILABLE');
    const recordPin=digest(record),versionsPin=digest(versions),selectedOperation=record.operationId;
    const assertCurrent=async()=>{
      check();if(serviceIdentity(getPostprocessService?.())!==serviceKey)fail('POSTPROCESS_SERVICE_CHANGED');
      if(auth.session(header.id).cwd!==header.cwd)fail('WORKSPACE_CHANGED');
      const currentSource=await auth.bindings.readSourceConversation({sessionId:header.id,cwd:header.cwd},auth.captured,auth.signal);check();
      if(currentSource?.status!=='available'||currentSource.sessionId!==header.id||currentSource.workspace?.path!==header.cwd)fail('SOURCE_CHANGED');
      await managed?.assertCurrent();check();
    };
    const input={ownerEpoch:auth.ownerEpoch,task:json(record.task),operationId:selectedOperation,expectedAttemptId:record.currentAttemptId};
    const otherObservations=[];
    for(const other of records.filter(r=>sameTask(r.task,record.task)&&!r.migratedTo&&r.operationId!==selectedOperation)) {
      const observed=await service.inspect({...input,operationId:other.operationId,expectedAttemptId:other.currentAttemptId},{signal:auth.signal,assertCurrent});await assertCurrent();
      const value=observed?.preparation;
      if(observed?.ok!==true||!value||!sameTask(value.task??{},record.task)||value.operationId!==other.operationId||value.attemptId!==other.currentAttemptId||value.status!=='FAILED'||value.processSettled!==true||value.hostAdopted||value.render)return unavailable('OTHER_ORIGINAL_SUBMISSION_UNKNOWN');
      otherObservations.push(value);
    }
    const inspected=await service.inspect(input,{signal:auth.signal,assertCurrent});await assertCurrent();
    const prep=inspected?.preparation;
    const identity=inspected?.ok===true&&prep&&sameTask(prep.task??{},record.task)&&prep.operationId===selectedOperation&&prep.attemptId===record.currentAttemptId;
    const ready=identity&&prep.status==='FAILED'&&prep.processSettled===true&&prep.canRetry===true&&!prep.cancelled&&!prep.hostAdopted&&!prep.render
      &&['retryInference','reprocessRaw'].includes(prep.recovery?.action);
    recovery.state=identity?prep.status:'UNKNOWN';recovery.canRecover=Boolean(ready);recovery.reason=ready?null:identity?(prep.recovery?.reason??'ORIGINAL_PROCESS_NOT_SETTLED'):'ORIGINAL_OBSERVATION_MISMATCH';
    recovery.observation=digest([auth.ownerEpoch,record,versions,prep??null,otherObservations]);
    const fresh=await auth.store.read(auth.ownerKey,check);await assertCurrent();
    if(taskLedger(fresh)!==ledgerPin||digest(fresh.preparations?.[digest(selectedOperation)]??null)!==recordPin||digest(work?fresh.works[work.workId]?.versions??null:[])!==versionsPin)fail('ORIGINAL_OBSERVATION_CHANGED');
    if(!write)return result(request.action,{source:publicSource,recovery});
    if(!ready)fail(recovery.reason??'ORIGINAL_RECOVERY_UNAVAILABLE');
    if(request.expectedObservation!==recovery.observation)fail('ORIGINAL_OBSERVATION_CHANGED');
    // A single repair-bound continuation is additional history, not reset attempt 1.
    await auth.store.update(auth.ownerKey,check,current=>{
      const saved=current.preparations?.[digest(selectedOperation)];
      if(Object.values(current.preparations??{}).some(r=>sameTask(r.task,record.task)&&r.originalCardRecovery))fail('ORIGINAL_RECOVERY_CONSUMED');
      if(taskLedger(current)!==ledgerPin||!saved||digest(saved)!==recordPin||digest(work?current.works[work.workId]?.versions??null:[])!==versionsPin)fail('ORIGINAL_OBSERVATION_CHANGED');
      saved.originalCardRecovery={revision:'original-card-r65',observation:recovery.observation,attemptId:record.currentAttemptId,
        state:'STARTED',startedAt:new Date(now()).toISOString(),resultVersion:null,code:null};
    });
    try {
      const returned=await service.retry(input,{signal:auth.signal,assertCurrent});await assertCurrent();
      if(returned?.ok!==true)fail(code(returned?.error?.code)?returned.error.code:'ORIGINAL_RECOVERY_UNKNOWN');
      let completed=null,prepared=false;
      if(returned.render){
        const value=returned.render;
        if(value.schema_version!=='baishang-video-settings-render.v1'||value.session_id!==record.task.sessionId||value.task_id!==record.task.taskId)fail('POSTPROCESS_RESULT_UNVERIFIED');
        const latest=await asrPreparation({action:'read',task:record.task,operationId:selectedOperation},undefined,auth.signal);await assertCurrent();
        if(!latest?.render||latest.render.workId!==value.work_id||latest.render.version!==value.version||latest.operationId!==value.operation_id)fail('POSTPROCESS_RESULT_UNVERIFIED');
        completed=await getBoundExecution(record.task,value.version,{sessionId:header.id},auth.signal);await completed?.authority?.assertCurrent();await assertCurrent();
        if(completed?.status!=='COMPLETED'||!completed.receipt||completed.reservation.workId!==value.work_id||completed.reservation.operationId!==value.operation_id||digest(completed.receipt)!==digest(value))fail('POSTPROCESS_RESULT_UNVERIFIED');
      } else if(returned.action==='selectionPrepared'&&sameTask(returned.selection?.task??{},record.task)) {
        const latest=await asrPreparation({action:'read',task:record.task,operationId:selectedOperation},undefined,auth.signal);await assertCurrent();
        const attempt=latest?.attempts.at(-1),selection=returned.selection;
        prepared=latest?.operationId===selection.operationId&&latest.currentAttemptId===selection.attemptId
          &&!latest.cancelled&&!latest.render&&!attempt?.hostAdopted&&attempt?.status==='TRANSCRIBED_NOT_QC'
          &&attempt.result?.status==='TRANSCRIBED_NOT_QC'&&attempt.result.processSettled===true&&attempt.result.emptyResult===false
          &&HASH.test(selection.sourceSha256??'')&&selection.sourceSha256===latest.selection?.selected?.source?.sha256
          &&object(selection.request)&&digest(selection.request)===digest(latest.selection.request);
      }
      if(!completed&&!prepared)fail('ORIGINAL_RESULT_UNCONFIRMED');
      await auth.store.update(auth.ownerKey,check,current=>{
        const saved=current.preparations?.[digest(selectedOperation)]?.originalCardRecovery;
        if(saved?.observation!==recovery.observation||saved.state!=='STARTED')fail('ORIGINAL_OBSERVATION_CHANGED');
        saved.state=completed?'COMPLETED':'PREPARED';saved.resultVersion=completed?.reservation.version??null;
      });await assertCurrent();
      return result(request.action,{source:publicSource,recovery:{...recovery,state:completed?'COMPLETED':'PREPARED',canRecover:false,
        reason:completed?'ORIGINAL_RESULT_AVAILABLE':'ORIGINAL_SELECTION_REVIEW_REQUIRED',delivered:Boolean(completed),
        workId:completed?.reservation.workId??work?.workId??null,resultVersion:completed?.reservation.version??null}});
    } catch(error) {
      auth.check();
      await auth.store.update(auth.ownerKey,check,current=>{const saved=current.preparations?.[digest(selectedOperation)]?.originalCardRecovery;
        if(saved?.observation===recovery.observation&&saved.state==='STARTED'){saved.state='UNKNOWN';saved.code=/^[A-Z][A-Z0-9_]{0,99}$/.test(error?.code??'')?error.code:'ORIGINAL_RECOVERY_UNKNOWN';}});
      throw error;
    }
  }

  async function call(request, caller, signal, control={}) {
    let generation=['readGeneration','cancelGeneration','resumeGeneration'].includes(request?.action);
    let auth = capture(caller, signal, generation || ['detail','files','rememberTarget'].includes(request?.action)), selectedWorks;
    if(['detail','files','resumeGeneration','repair'].includes(request?.action)) {
      if(request.workId&&!control.backgroundPreparation)lastForegroundRead.set(request.workId,now());
      // The detail path only reads this ledger. Borrowing the validated state keeps the whole-book
      // copy out of every read; every mutation still goes through the store's own update path.
      const state=await auth.store.readAuthority(auth.ownerKey,auth.check),work=state.works[request.workId];
      const selected=request.version===undefined?work?.versions.at(-1):work?.versions.find(v=>v.version===request.version);
      if(request.action!=='repair'&&work&&!work.legacy&&selected?.kind==='generate') {
        generation=true;control.onGenerationScope?.();authorize(work,auth);
        let available=false;
        try {available=Boolean(auth.session(work.task.sessionId));}catch(error){if(error.code!=='SESSION_NOT_OWNED')throw error;}
        selectedWorks={works:new Map([[work.workId,work]]),available:new Set(available?[work.task.sessionId]:[]),revision:state.revision,state};
      } else {
        generation=false;auth=capture(caller,signal);
        if(state.ownerKey!==auth.ownerKey)fail('MEMBER_CHANGED',403);
        if(work&&(!work.legacy||control.playbackOnly)){
          authorize(work,auth);let available=false;
          try{available=Boolean(auth.session(work.task.sessionId));}catch(error){if(error.code!=='SESSION_NOT_OWNED')throw error;}
          selectedWorks={works:new Map([[work.workId,work]]),available:new Set(available?[work.task.sessionId]:[]),revision:state.revision,state};
        } else if(request.action==='repair') selectedWorks={works:new Map()};
      }
    }
    if (!object(request) || !generation && request.ownerEpoch !== auth.ownerEpoch) fail('MEMBER_CHANGED',403);
    auth.workspaceRead=!generation&&['list','detail','files'].includes(request.action);
    const result = (action, payload) => ({ ok:true, action, ownerKey:auth.ownerKey, ownerEpoch:auth.ownerEpoch, ...payload });
    if(request.action==='rememberTarget') {
      // T6-PRELOAD-01 (r5): the member's own note of the card this member really opened. Only a
      // real foreground selection of an authorized card may write it. The note carries a location
      // only: no permission, no token and no access link is kept or handed over.
      shape(request,['action','ownerEpoch','workId','version','sessionId']);
      if(!text(request.sessionId,256))fail('INVALID_REQUEST',400);
      if(request.ownerEpoch!==auth.ownerEpoch)fail('MEMBER_CHANGED',403);
      const state=await auth.store.readAuthority(auth.ownerKey,auth.check);
      const work=state.works[request.workId];
      if(!work)fail('WORK_NOT_FOUND',404);
      if(work.task.sessionId!==request.sessionId)fail('WORK_NOT_GRANTED',403);
      if(!work.grants[request.sessionId]?.enabled)fail('WORK_NOT_GRANTED',403);
      const version=work.versions.find(item=>item.version===request.version);
      if(!version||version.status!=='COMPLETED'||!version.receipt)fail('VERSION_NOT_FOUND',404);
      if(!version.receipt.artifacts?.some(isSingleFinalArtifact))fail('VERSION_NOT_FOUND',404);
      const hint={workId:work.workId,version:version.version,sessionId:request.sessionId};
      const previous=await readWorkHint(auth);
      if(previous?.workId!==hint.workId||previous?.version!==hint.version||previous?.sessionId!==hint.sessionId)
        await writeWorkHint(auth,hint);
      return result('rememberTarget',hint);
    }
    if(request.action?.startsWith('deliveryCheck.')) {
      if(caller!==undefined)fail('UI_ONLY',403);
      const action=request.action,queue=deliveryQueueFor(auth);
      if(action==='deliveryCheck.setMode') {
        shape(request,['action','ownerEpoch','mode']);
        if(!['off','observe','auto'].includes(request.mode))fail('DELIVERY_MODE_INVALID');
        await queue.setMode(request.mode);return result(action,{mode:await queue.getMode()});
      }
      if(action==='deliveryCheck.getMode') {shape(request,['action','ownerEpoch']);return result(action,{mode:await queue.getMode()});}
      if(action==='deliveryCheck.logs') {
        shape(request,['action','ownerEpoch','taskId']);
        if(request.taskId!==undefined&&!text(request.taskId))fail('INVALID_REQUEST',400);
        return result(action,{items:await queue.logs(request.taskId)});
      }
      if(action==='deliveryCheck.list'||action==='deliveryCheck.sweep') {
        shape(request,['action','ownerEpoch']);
        if(action==='deliveryCheck.sweep')await queue.sweep();
        return result(action,{mode:await queue.getMode(),items:await queue.needsAction()});
      }
      fail('INVALID_REQUEST',400);
    }
    if(request.action==='stopTask') {
      if(caller!==undefined)fail('UI_ONLY',403);
      shape(request,['action','ownerEpoch','workId','version','task','stopBinding']);
      shape(request.task,['sessionId','taskId']);
      if(!text(request.workId)||!Number.isSafeInteger(request.version)||request.version<1||request.version>9999||
        !text(request.task.sessionId)||!text(request.task.taskId)||typeof request.stopBinding!=='string'||!HASH.test(request.stopBinding))fail('INVALID_REQUEST',400);
      const target=Object.freeze({workId:request.workId,version:request.version,
        task:Object.freeze(json(request.task)),stopBinding:request.stopBinding});
      const state=await auth.store.read(auth.ownerKey,auth.check),work=state.works[target.workId];
      if(!work)fail('WORK_NOT_FOUND',404);authorize(work,auth);
      const selected=work.versions.find(v=>v.version===target.version);
      if(!selected)fail('VERSION_NOT_FOUND',404);
      if(work.legacy||!sameTask(work.task,target.task))fail('TASK_STOP_BINDING_CHANGED',409);
      const readReport=auth.bindings.readTaskReport,stop=auth.bindings.stopTask;
      if(typeof readReport!=='function'||typeof stop!=='function')fail('TASK_CONTROL_UNAVAILABLE',503);
      // Stopping uses the existing ledger/owner/version authority, without waiting
      // for media hashes. Native run identity and the local barrier stay with Host.
      const access=makeAccess(auth,work,selected,{artifacts:false,metadataOnly:true});
      const check=()=>{
        access.check();
        if(auth.bindings.readTaskReport!==readReport||auth.bindings.stopTask!==stop)fail('TASK_CONTROL_SERVICE_CHANGED',409);
        if(auth.session(target.task.sessionId).cwd!==executionWorkspace(work,selected))fail('WORKSPACE_CHANGED',403);
      };
      const assertCurrent=async()=>{
        check();const current=await access.assertCurrent();check();
        if(!current||current.legacy||!sameTask(current.task,target.task))fail('TASK_STOP_BINDING_CHANGED',409);
      };
      const boundReport=(report,code)=>{
        if(!object(report)||report.schema!=='huizuo-task-report.v1'||!object(report.task)||!sameTask(report.task,target.task)||
          !Array.isArray(report.items)||!report.items.some(item=>item?.workId===target.workId&&item.version===target.version)||
          report.stopBinding!==null&&report.stopBinding!==undefined&&
            (typeof report.stopBinding!=='string'||!HASH.test(report.stopBinding)))fail(code,409);
        return json({...report,stopBinding:report.stopBinding??null});
      };
      const options={captured:auth.captured,caller,signal,assertCurrent};
      await assertCurrent();
      const before=await readReport.call(auth.bindings,{workId:target.workId,version:target.version,task:target.task},options);
      await assertCurrent();
      if(before===null||before===undefined)fail('TASK_STOP_BINDING_CHANGED',409);
      const active=boundReport(before,'TASK_REPORT_BINDING_INVALID');
      if(!['RUNNING','PARTIAL'].includes(active.status)||active.stop||active.stopBinding!==target.stopBinding)fail('TASK_STOP_BINDING_CHANGED',409);
      const stopped=await stop.call(auth.bindings,target,options);
      await assertCurrent();
      const report=boundReport(stopped,'TASK_STOP_UNCONFIRMED'),barrier=report.stop;
      if(report.status!=='STOPPED'||stopped.stopBinding!==null||!object(barrier)||
        typeof barrier.requestedAt!=='string'||!Number.isFinite(Date.parse(barrier.requestedAt))||
        typeof barrier.localBarrierAt!=='string'||!Number.isFinite(Date.parse(barrier.localBarrierAt))||
        Date.parse(barrier.localBarrierAt)<Date.parse(barrier.requestedAt)||typeof barrier.remoteAccepted!=='boolean')fail('TASK_STOP_UNCONFIRMED',409);
      return result('stopTask',{result:{workId:target.workId,version:target.version,stopBinding:target.stopBinding,taskReport:report}});
    }

    if(['listOriginalRecovery','inspectOriginalRecovery','recoverOriginalRecovery','retryPostprocess'].includes(request.action))return originalRecovery(request,auth,result);
    if(['readGeneration','cancelGeneration'].includes(request.action)) {
      const write=request.action!=='readGeneration';
      shape(request,['action','ownerEpoch','workId','version','durableJobId',...(write?['expectedRevision']:[])]);
      if(!text(request.workId)||!Number.isSafeInteger(request.version)||request.version<1||request.version>9999||
        typeof request.durableJobId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(request.durableJobId)||
        write&&(!Number.isSafeInteger(request.expectedRevision)||request.expectedRevision<0))fail('INVALID_REQUEST',400);
      if(write&&caller)fail('UI_ONLY',403);
      const state=await auth.store.read(auth.ownerKey,auth.check),work=state.works[request.workId];
      if(!work)fail('WORK_NOT_FOUND',404);authorize(work,auth);
      const version=work.versions.find(v=>v.version===request.version);if(!version)fail('VERSION_NOT_FOUND',404);
      const returned=await generationState(work,version,auth,request.action,request,signal);
      return result(request.action,{result:returned});
    }
    if(request.action==='sourceConversation') {
      shape(request,['action','ownerEpoch','workId','version']);
      if(!text(request.workId)||!Number.isSafeInteger(request.version)||request.version<1)fail('INVALID_REQUEST',400);
      const state=await auth.store.read(auth.ownerKey,auth.check),work=state.works[request.workId];
      const response=sourceConversation=>result('sourceConversation',{workId:request.workId,version:request.version,sourceConversation});
      if(!work) {
        if(/^legacy-[a-f0-9]{64}$/.test(request.workId))return response({status:'unbound',reason:'SOURCE_BINDING_UNAVAILABLE'});
        fail('WORK_NOT_FOUND',404);
      }
      authorize(work,auth);
      const version=work.versions.find(v=>v.version===request.version);
      if(!version)fail('VERSION_NOT_FOUND',404);
      if(work.legacy&&!legacyVersionKnown(version))return response({status:'unbound',reason:'SOURCE_BINDING_UNAVAILABLE'});
      // Navigation checks ledger authority; media validation belongs to media actions.
      const access=makeAccess(auth,work,version,{artifacts:false,metadataOnly:true});
      await access.assertCurrent();
      if(!text(work.task?.sessionId)||!text(work.task?.taskId)||!isAbsolute(work.cwd??''))return response({status:'unbound',reason:'SOURCE_BINDING_UNAVAILABLE'});
      if(typeof auth.bindings.readSourceConversation!=='function')return response({status:'unknown',reason:'SOURCE_STATE_UNAVAILABLE'});
      let source;
      try { source=await auth.bindings.readSourceConversation({sessionId:work.task.sessionId,cwd:work.cwd},auth.captured,signal); }
      catch(error) {
        await access.assertCurrent();
        if(['MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','WORK_NOT_GRANTED'].includes(error?.code))throw error;
        return response({status:'unknown',reason:'SOURCE_STATE_UNAVAILABLE'});
      }
      const current=await access.assertCurrent();
      if(!current||!sameTask(current.task,work.task)||!current.versions.some(v=>v.version===version.version&&v.operationId===version.operationId))
        return response({status:'forbidden',reason:'SOURCE_BINDING_MISMATCH'});
      if(!object(source)||!['available','archived','missing','unbound','unknown','forbidden'].includes(source.status)
        ||!(source.reason===null||code(source.reason)))return response({status:'unknown',reason:'SOURCE_STATE_UNAVAILABLE'});
      if(source.status!=='available')return response({status:source.status,reason:source.reason});
      if(source.sessionId!==work.task.sessionId||!object(source.workspace)||!text(source.workspace.workspaceId)
        ||source.workspace.path!==work.cwd)return response({status:'forbidden',reason:'SOURCE_BINDING_MISMATCH'});
      return response({status:'available',reason:source.reason,sessionId:source.sessionId,
        workspace:{workspaceId:source.workspace.workspaceId,path:source.workspace.path}});
    }
    if(control.playbackOnly&&!selectedWorks)fail('WORK_NOT_FOUND',404);
    // Perf (D-8, VIDEO-PAGES-PERFORMANCE-PRD R3): the plan and post-process actions apply only to ledger works, so they
    // read the ledger instead of rebuilding every legacy session projection (all()). A legacy projection id is not applicable.
    const ledgerOnly=!selectedWorks&&['readPlan','savePlan','retryPostprocess'].includes(request.action);
    if(ledgerOnly&&/^legacy-[a-f0-9]{64}$/.test(request.workId??''))fail(request.action==='retryPostprocess'?'POSTPROCESS_NOT_APPLICABLE':'PLAN_NOT_APPLICABLE',409);
    const current = selectedWorks ?? (ledgerOnly
      ? {works:new Map(Object.entries((await auth.store.read(auth.ownerKey,auth.check)).works))} : await all(auth,{bounded:request.action==='list'}));
    // D7-VC (chat D, FOLLOWUP-D-7 D7-2, owner decision D1): one work's generation plan, edited only in its 视频卡片.
    // Reading is a normal work read; saving is UI-only and optimistic (expectedRevision). Neither ever generates,
    // charges, or touches a version: the plan is what this work's next generation starts from (chat C's snapshot).
    if(request.action==='readPlan'||request.action==='savePlan') {
      const write=request.action==='savePlan';
      shape(request,['action','ownerEpoch','workId',...(write?['expectedRevision','plan']:[])]);
      if(!text(request.workId))fail('INVALID_REQUEST',400);
      if(write&&caller)fail('UI_ONLY',403);
      const work=current.works.get(request.workId);
      if(!work)fail('WORK_NOT_FOUND',404);
      if(work.legacy)fail('PLAN_NOT_APPLICABLE',409);
      authorize(work,auth);
      let value;
      if(write) {
        const at=new Date(now()).toISOString();
        await auth.store.update(auth.ownerKey,auth.check,state=>{
          const saved=state.works[work.workId];
          if(!saved||saved.legacy)fail('WORK_NOT_FOUND',404);
          authorize(saved,auth);
          value=saveWorkPlan(saved,{expectedRevision:request.expectedRevision,plan:request.plan},at);
          if(value.changed)saved.updatedAt=at;
        });
        if(value.changed)for(const notify of listeners)notify();
      } else value=readWorkPlan(work);
      value=guardedPending(value);
      auth.check();
      return result(request.action,{result:{...value,inspection:await planInspection(work,value.plan,auth,signal)}});
    }
    // D7-VC (chat D, D7-1, SR-03): 「重新制作字幕封面」. UI-only, one attempt per click, through chat C's
    // generationPostprocess.retry (SNAPSHOT-CONTRACT §3): same delivered source, same snapshot, no queue entry,
    // no provider call. A stale attempt is POSTPROCESS_STATE_CHANGED; nothing here retries automatically.
    if (request.action === 'list') {
      shape(request,['action','ownerEpoch'],['query','status','from','to','cursor','limit','sort']);
      const limit = request.limit ?? 30;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || ['query','status','from','to','cursor'].some(k =>
        request[k] !== undefined && (typeof request[k] !== 'string' || request[k].length > (k==='cursor'?4096:512)))) fail('INVALID_REQUEST',400);
      if(['from','to'].some(k=>request[k]!==undefined&&!Number.isFinite(Date.parse(request[k]))))fail('INVALID_REQUEST',400);
      if(request.sort!==undefined&&!['newest','oldest'].includes(request.sort))fail('INVALID_REQUEST',400);
      const filters = { query:request.query??'', status:request.status??'', from:request.from??'', to:request.to??'',sort:request.sort??'newest' };
      const fingerprint = digest(filters), rows = [];
      for(const w of current.works.values()) {
        try { authorize(w,auth); } catch (error) { if (error.code === 'WORK_NOT_GRANTED') continue; throw error; }
        const row=summary(w,current.available.has(w.task.sessionId));
        if(filters.query&&!(row.title+' '+row.displayId+' '+row.workId).toLowerCase().includes(filters.query.toLowerCase())||
          filters.from&&Date.parse(row.createdAt)<Date.parse(filters.from)||filters.to&&Date.parse(row.createdAt)>Date.parse(filters.to))continue;
        const version=w.versions.at(-1);
        if(!w.legacy&&version.kind==='generate'&&version.status!=='COMPLETED') {
          const status=Number.isSafeInteger(version.progress?.durableRevision)&&text(version.progress?.stage,100)?{phase:version.progress.stage}:null;
          projectGenerationSummary(row,version,status);
        }
        if(!filters.status||row.status===filters.status)rows.push(row);
      }
      rows.sort((a,b)=>(filters.sort==='oldest'?1:-1)*(Date.parse(a.createdAt)-Date.parse(b.createdAt))||a.workId.localeCompare(b.workId));
      const viewRevision=digest(rows.map(row=>row.workId));
      let offset=0;
      if(request.cursor) {
        let cursor;try {cursor=JSON.parse(Buffer.from(request.cursor,'base64url').toString('utf8'));}catch {fail('PAGE_INVALID');}
        if(cursor.ownerKey!==auth.ownerKey || cursor.ownerEpoch!==auth.ownerEpoch || cursor.fingerprint!==fingerprint || cursor.revision!==viewRevision) fail('PAGE_STALE');
        if(!Number.isSafeInteger(cursor.offset)||cursor.offset<0||cursor.offset>rows.length)fail('PAGE_INVALID');
        offset=cursor.offset;
      }
      const page=rows.slice(offset,offset+limit);
      // Only this bounded page resolves image metadata. Full media/source proof runs when the image is fetched.
      for(const row of page)row.thumbnail=await thumbnail(current.works.get(row.workId),row.currentVersion,auth);
      auth.check();
      const queue=deliveryQueueFor(auth);
      await queue.sweep();
      return result('list',{items:page,history:current.history,needsAction:await queue.needsAction(),deliveryMode:await queue.getMode(),
        nextCursor:current.history.state==='complete'&&offset+limit<rows.length?Buffer.from(canonical({ownerKey:auth.ownerKey,ownerEpoch:auth.ownerEpoch,fingerprint,revision:viewRevision,offset:offset+limit})).toString('base64url'):null});
    }
    if(request.action==='bindContext'||request.action==='revokeGrant') {
      shape(request,['action','ownerEpoch','sessionId','workId'],request.action==='bindContext'?['version']:[]);
      if(caller) fail('UI_ONLY',403);
      if(request.action==='revokeGrant'&&request.workId===null)fail('INVALID_REQUEST',400);
      const session=auth.session(request.sessionId);
      if(request.workId!==null&&!text(request.workId))fail('INVALID_REQUEST',400);
      const work=request.workId===null?null:current.works.get(request.workId);
      if(request.workId!==null&&!work)fail('WORK_NOT_FOUND',404);
      if(work&&work.cwd!==session.cwd)fail('WORKSPACE_CHANGED',403);
      if(request.version!==undefined&&!work?.versions.some(v=>v.version===request.version))fail('VERSION_NOT_FOUND',404);
      if(request.action==='bindContext'&&typeof auth.bindings.injectWorkContext!=='function')fail('CONTEXT_SERVICE_UNAVAILABLE');
      if(request.action==='bindContext'&&work)auth.session(work.task.sessionId);
      const selected=work?.versions.find(v=>v.version===(request.version??work.versions.at(-1).version));
      if(request.action==='bindContext'&&selected?.versionKnown===false)fail('EXECUTION_BINDING_UNAVAILABLE',409);
      await auth.store.update(auth.ownerKey,auth.check,state=>{
        auth.session(request.sessionId);
        if(work) {const saved=state.works[work.workId]??=structuredClone(work);grant(saved,request.sessionId,request.action==='bindContext');
          if(request.action==='bindContext')saved.grants[request.sessionId].selectedVersion=selected.version;}
      });
      for(const item of (work?[work]:[])) {
        const key=canonical([auth.ownerKey,item.workId,request.sessionId]);
        grantChanges.set(key,(grantChanges.get(key)??0)+1);
      }
      for(const notify of listeners)notify();
      auth.check();
      if(request.action==='bindContext') {
        const fresh=work?await auth.store.read(auth.ownerKey,auth.check):null;
        const targetAuth=capture({sessionId:request.sessionId},signal);
        const access=work?makeAccess(targetAuth,fresh.works[work.workId],selected):null;
        await access?.assertCurrent();auth.session(request.sessionId);
        await auth.bindings.injectWorkContext(request.sessionId,work?{kind:'video-work-context.v1',workId:work.workId,
          displayId:work.displayId,version:selected.version,sourceSessionId:work.task.sessionId,ownerEpoch:auth.ownerEpoch}:null);
        auth.check();auth.session(request.sessionId);if(work)auth.session(work.task.sessionId);
        await access?.assertCurrent();
      }
      return result(request.action,request.action==='revokeGrant'?{revoked:true}:
        {workId:work?.workId??null,version:work?request.version??work.versions.at(-1).version:null});
    }
    if(EXECUTION_ACTIONS.includes(request.action)) {
      validateActionRequest(request);
      const work=current.works.get(request.workId),version=work?.versions.find(v=>v.version===request.version);
      if(!version||work.legacy)fail('EXECUTION_BINDING_UNAVAILABLE',409);
      authorize(work,auth);
      let available=current.available.has(work.task.sessionId);
      if(!available&&request.action==='repair'&&!request.recoveryOnly)
        available=await prepareColdLocalRepair(work,version,auth,current.state,true);
      const capability=actions(work,version,auth,available,current.state).find(item=>item.action===request.action);
      if(!capability?.enabled){
        if(capability?.missingBinding)throw Object.assign(new VideoWorksError(capability.reason),{missingBinding:capability.missingBinding});
        fail(capability?.reason??'ACTION_UNAVAILABLE');
      }
      if(request.coverFrame!==undefined&&(caller||!postprocessFailed(version)))fail('COVER_FRAME_UNAVAILABLE');
      if(request.action==='reviseSubtitle'&&request.replacements[0]?.endWordIndex!==undefined){
        const timeline=version.status==='COMPLETED'?inheritedCoverVideo(work,version)?.version:null;
        const limit=subtitleLineLimit(timeline??version);
        if(request.replacements.some(row=>[...row.text].length>limit))fail('SUBTITLE_CUE_TEXT_TOO_LONG',400);
      }
      const replacingCovers=request.action==='repair'&&request.coverRevision&&request.targets?.every(target=>target.kind==='cover')?request.targets:[];
      const access=makeAccess(auth,work,version,{artifacts:request.action!=='resumeGeneration',generationContinuation:request.action==='resumeGeneration',replacingCovers});
      await access.assertCurrent();
      const bound=await getBoundExecution(work.workId,version.version,caller,signal);
      await access.assertCurrent();
      if(request.action==='readPublication') {
        // F11: two independently signed original operations of one platform stay selectable. Without an explicit
        // intent the read is refused instead of silently taking the newest registered binding.
        const selectedIntentId=request.intentId??control.publicationIntentId;
        let publications=bound.identities.publications.filter(item=>item.platform===request.platform&&item.account===request.account&&
          (selectedIntentId===undefined||item.intentId===selectedIntentId));
        // F11: only independently signed original operations (distinct roots) require an explicit choice.
        if(publications.length>1&&selectedIntentId===undefined&&new Set(publications.map(item=>item.rootIntentId??item.intentId)).size>1)
          fail('PUBLICATION_BINDING_AMBIGUOUS');
        if(publications.length>1) {
          const current=(version.publishing??[]).findLast(item=>item.platform===request.platform&&item.accountId===request.account&&item.publicationBinding)?.publicationBinding;
          publications=publications.filter(item=>current&&digest(item)===digest(current));
        }
        if(publications.length!==1)fail('PUBLICATION_BINDING_UNAVAILABLE');
        bound.publication=publications[0];
        const references=(version.publicationPreviews??[]).filter(item=>digest(item.binding)===digest(bound.publication));
        if(references.length>1)fail('PUBLICATION_BINDING_UNAVAILABLE');
        if(references[0]?.resume)bound.publication={...bound.publication,resume:json(references[0].resume)};
      }
      const controller=new AbortController();
      let checking=false,stopped=false;
      const check=()=>{
        if(stopped||controller.signal.aborted)return;
        try {access.check();} catch(error) {controller.abort(error);return;}
        // Keep revocation checks live without overlapping slow background reads.
        if(checking)return;
        checking=true;
        void access.assertCurrent().catch(error=>controller.abort(error)).finally(()=>{checking=false;});
      };
      const unwatch=access.subscribe(check),timer=setInterval(check,100);timer.unref?.();
      try {
        const returned=await auth.bindings.executeWorkAction(json(request),bound,{captured:auth.captured,caller,
          proofreadStartedAt:caller?.sessionId===bound.task.sessionId?control.proofreadStartedAt:undefined,
          signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal,assertCurrent:()=>access.assertCurrent()});
        await access.assertCurrent();
        const owned=json(returned);
        if(owned.schema_version==='baishang-video-settings-render.v1') {
          const completed=await getBoundExecution(work.workId,owned.version,caller,signal);
          await access.assertCurrent();
          if(!completed.receipt||digest(completed.receipt)!==digest(owned))fail('RECEIPT_MISMATCH');
          return result(request.action,{result:owned});
        }
        return result(request.action,{result:publicMetadata(owned,true)});
      } finally {stopped=true;clearInterval(timer);unwatch();}
    }
    shape(request,['action','ownerEpoch','workId'],request.action==='detail'?['version','projection','proofreadOffset','proofreadLimit','derivationMode']:
      request.action==='files'?['version','preview']:['version']);
    if(request.action==='detail'&&request.projection!==undefined&&!['basic','readiness','progress','proofreading','proofreadingIdentity','publishing'].includes(request.projection))fail('INVALID_REQUEST',400);
    if(request.proofreadOffset!==undefined||request.proofreadLimit!==undefined){
      if(request.action!=='detail'||request.projection!=='proofreading'||!Number.isSafeInteger(request.proofreadOffset??0)||(request.proofreadOffset??0)<0||
        !Number.isSafeInteger(request.proofreadLimit??200)||(request.proofreadLimit??200)<1||(request.proofreadLimit??200)>200)fail('INVALID_REQUEST',400);
    }
    if(request.derivationMode!==undefined&&(request.action!=='detail'||request.projection!=='proofreading'||request.derivationMode!=='deferred'))fail('INVALID_REQUEST',400);
    let work=current.works.get(request.workId);
    if(!work)fail('WORK_NOT_FOUND',404);
    authorize(work,auth);
    if(request.action==='detail') {
      const full=request.projection===undefined,includes=section=>full||request.projection===section;
      if(full&&Number.isSafeInteger(request.version)&&request.version>0) {
        const version=work.versions.find(item=>item.version===request.version);
        if(version&&!version.preparationBinding?.durableJobId&&!version.durableGeneration)work=await recoverGenerationResult(work,version,auth)??work;
      }
      const persistedVersion=request.version===undefined?work.versions.at(-1):work.versions.find(v=>v.version===request.version);
      if(includes('publishing')||request.projection==='basic'){
        const version=await withOriginalManagementReads(work,persistedVersion,auth);
        if(version!==persistedVersion)work={...work,versions:work.versions.map(v=>v===persistedVersion?version:v)};
      }
      const available=current.available.has(work.task.sessionId);
      const coldLocalRepair=!available&&await prepareColdLocalRepair(work,persistedVersion,auth,current.state,false);
      const stoppedVersions=await readStoppedVersions(work,auth);
      const value=detail(work,request.version,available||coldLocalRepair,stoppedVersions);
      const selected=request.version===undefined?work.versions.at(-1):work.versions.find(v=>v.version===request.version);
      if (Array.isArray(selected.userObservations)) {
        const memberId = auth.captured.accountOwner.memberId;
        const observations = selected.userObservations.filter(row => observationFits(row, work, selected, memberId));
        if (observations.length) value.user_observations = observations.map(({
          work_id, version, platform, root_intent_id, child_intent_id, status, public_verification, manual_completion, attachment_sha256,
          shown_at, evidence_at, evidence_message_id, confirmation_form_id, confirmation_message_id, confirmed_at
        }) => ({work_id, version, platform, root_intent_id, child_intent_id, status, public_verification, manual_completion, attachment_sha256,
          shown_at, evidence_at, evidence_message_id, confirmation_form_id, confirmation_message_id, confirmed_at}));
      }
      // D7-VC: the card offers its 生成方案 tab only on generation works (the plan itself is read with readPlan).
      if(!work.legacy)value.planAvailable=isGenerationWork(work);
      // F05: display-only subtitle source and original-session frame checks. An input that cannot be
      // verified states nothing; the card keeps its existing sync status.
      if (selected?.status === 'COMPLETED' && selected.receipt?.schema_version === 'baishang-video-settings-render.v1'
        && (full || request.projection === 'basic')) {
        try {
          const receipt = selected.receipt;
          const final = receipt.artifacts?.find(isSingleFinalArtifact);
          const subtitle = receipt.artifacts?.find(item => item.kind === 'transcript' && item.role === 'final-subtitle');
          const mapped = (receipt.artifacts ?? []).filter(item => item.kind === 'transcript' && item.role === 'mapped-transcript');
          if (final && subtitle && mapped.length) {
            const documents = await readFactFile(work, receipt, subtitle.path, subtitle.sha256, auth, subtitle.bytes);
            if (documents.schemaVersion === 1 && documents.status === 'SUBTITLE_DATA_NOT_QC' && documents.videoSha256 === final.sha256) {
              const transcripts = [];
              for (const item of mapped) transcripts.push(await readFactFile(work, receipt, item.path, item.sha256, auth, item.bytes));
              const source = subtitleSourceFacts(documents, transcripts);
              if (source) value.outcome.subtitleSource = { ...source, subtitleSha256: subtitle.sha256, transcriptSha256s: mapped.map(item => item.sha256) };
            }
          }
          const roots = [receipt.output_root, selected.snapshot?.outputDirectory].filter(root => typeof root === 'string' && isAbsolute(root));
          // One sequential read of the existing events; attribution uses only this version's two canonical
          // registered paths. No path claimed by a historical command is opened for display.
          const sessionEvents = await originalSessionEvents(work, auth);
          const readSamples = sessionFrameSamples(sessionEvents, roots);
          const registeredSource = selected.snapshot?.ingest?.originalSource ?? null;
          const media = {
            finalPath: final ? resolve(work.cwd, deliveryArtifactPath(work.cwd, receipt.output_root, final.path)) : null,
            sourcePaths: typeof registeredSource?.path === 'string' && isAbsolute(registeredSource.path) ? [resolve(registeredSource.path)] : [],
            sourceSha256: typeof registeredSource?.sha256 === 'string' ? registeredSource.sha256 : null,
          };
          const samples = frameExtractionFacts(sessionEvents, readSamples, media).map(({ inputPath, ...rest }) => rest);
          if (samples.length) value.outcome.subtitleSamples = samples;
        } catch (error) {
          auth.check();
          if (['MEMBER_CHANGED', 'MEMBERSHIP_LOGIN_REQUIRED', 'WORK_NOT_GRANTED', 'SESSION_NOT_OWNED'].includes(error?.code)) throw error;
        }
      }
      if(value.postprocess&&recoverableSourceFrame(work,selected,current.state)){
        value.postprocess.retryAvailable=true;value.postprocess.coverFrame=structuredClone(selected.postprocessRecovery.coverFrame);
      }
      value.sections={basic:'ready',readiness:includes('readiness')?'loading':'unknown',progress:includes('progress')?'loading':'unknown',
        proofreading:includes('proofreading')?'loading':'unknown',publishing:includes('publishing')?'loading':'unknown'};
      value.progress.actions=[...value.progress.actions.filter(item=>!EXECUTION_ACTIONS.includes(item.action)),
        ...actions(work,selected,auth,available,current.state,coldLocalRepair)];
      if(request.projection==='basic'){
        const access=makeAccess(auth,work,selected,{artifacts:false,metadataOnly:true});await access.assertCurrent();
        value.thumbnail=await thumbnail(work,value.selectedVersion,auth);
        return result('detail',{work:value});
      }
      const publishingOnly=request.projection==='publishing';
      // T6-PRELOAD-01 (r5): only the explicit subtitle entry proves the registered tree by its
      // recorded identity. Every other entry keeps the byte proof of the whole tree.
      const subtitleEntry=request.projection==='proofreading'||request.projection==='proofreadingIdentity';
      // T6-PRELOAD-01 (r5): the first screen of a cold open confirms the member, the authority and this
      // version now, and proves the whole source in the background. The complete source proof is never
      // skipped: it runs for this binding, stays joinable, and every capability action still asserts it.
      const mediaAccess=makeAccess(auth,work,selected,{readOnlySource:!generation,artifacts:!generation||selected.artifacts.length>0,contentProof:subtitleEntry?'identity':'full',metadataOnly:request.projection==='proofreadingIdentity'});
      const detailAccess=publishingOnly?makeAccess(auth,work,selected,{artifacts:false,metadataOnly:true,
        readOnlySource:!generation&&Boolean(selected.publicationPreviews?.length),publicationHistory:true}):mediaAccess;
      if((includes('progress')||includes('readiness'))&&(selected?.preparationBinding?.durableJobId||selected?.progress?.durableJobId===legacyDurableJobId(selected)&&legacyDurableJobId(selected))) {
        value.generation=(await generationState(work,selected,auth,'readGeneration',{},signal)).generation;
        projectGenerationSummary(value,selected,value.generation.status);
      }
      const latest=work.versions.at(-1);
      if(includes('progress')&&latest!==selected&&!work.legacy&&latest.kind==='generate'&&latest.status!=='COMPLETED') {
        let status=null;
        try {status=(await generationState(work,latest,auth,'readGeneration',{},signal,false)).generation.status;}
        catch(error) {auth.check();if(error?.status===403||['MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','WORK_NOT_GRANTED'].includes(error?.code))throw error;}
        projectGenerationSummary(value,latest,status);
      }

      // Optional Host-only projection over the existing task journal. Basic card
      // reads stay cheap; this never grants execution or probes a provider.
      if(includes('progress')&&typeof auth.bindings.readTaskReport==='function'){
        await detailAccess.assertCurrent();
        const report=await auth.bindings.readTaskReport({task:json(work.task),workId:work.workId,version:selected.version},
          {captured:auth.captured,caller,signal,assertCurrent:()=>detailAccess.assertCurrent()});
        await detailAccess.assertCurrent();
        if(report!==null&&report!==undefined){
          if(report.schema!=='huizuo-task-report.v1'||report.task?.sessionId!==work.task.sessionId||report.task?.taskId!==work.task.taskId||
            !Array.isArray(report.items)||!report.items.some(item=>item?.workId===work.workId&&item.version===selected.version)||
            report.stopBinding!==null&&report.stopBinding!==undefined&&
              (typeof report.stopBinding!=='string'||!HASH.test(report.stopBinding)))fail('TASK_REPORT_BINDING_INVALID',409);
          value.taskReport=json({...report,stopBinding:report.stopBinding??null});
        }
      }
      if(includes('progress')) {
        const generation=value.generation?.status, effects={model:null,encoding:null,upload:null,submit:null};
        if(value.progress.providerTaskId||generation?.lifecycle?.providerTaskId||generation?.recovery?.providerTaskId)effects.model=true;
        const receipt=selected.receipt,pin=receipt?.facts?.rendererResult;
        if(value.outcome.verification.state==='verified_scoped'&&pin) {
          let count=receipt.editing?.encoding?.finalEncodeCount;
          if(count===undefined) {
            try {
              const source=await readOnlySourceAuthority(auth,work,selected),checkRun=mediaArtifactAuthority(work,selected,receipt,true,source.auth);
              const check=()=>{detailAccess.check();source.check();checkRun?.();};
              check();
              const rendered=await readFactFile(work,receipt,pin.path,pin.sha256,{...source.auth,check},pin.bytes);
              if(rendered.requestSha256===receipt.request_sha256&&rendered.snapshotSha256===receipt.snapshot.sha256)
                count=rendered.encoding?.finalEncodeCount;
            } catch(error) {await detailAccess.assertCurrent();if(error?.status===403||error?.name==='AbortError')throw error;}
          }
          if(Number.isSafeInteger(count)&&count>=0)effects.encoding=count>0;
        }
        // A resumed submission can reuse an earlier upload. Read both receipts pinned to this version.
        const attempts=[];
        for(const ref of selected.publicationPreviews??[]) {
          const b=ref.binding;
          if(b.workId!==work.workId||b.taskId!==work.task.taskId||b.version!==selected.version)continue;
          for(const [folder,id,hash] of [['direct-human-receipts',b.intentId,b.originalReceiptSha256],
            ...(ref.resume?[['direct-human-resume-receipts',ref.resume.id,ref.resume.sha256]]:[])]) {
            try {
              const read=await readPublicationReceipt(publishReceiptRoot,folder,id,()=>detailAccess.check());
              const match=read.sha256===hash&&read.value.intent_id===b.intentId&&read.value.manifest_sha256===b.manifestSha256&&read.value.source_video_sha256===b.videoSha256;
              attempts.push(match?(folder==='direct-human-receipts'?read.value.results?.[b.platform]:read.value.platform===b.platform?read.value.result:null):null);
            } catch(error) {await detailAccess.assertCurrent();if(error?.status===403||error?.name==='AbortError')throw error;attempts.push(null);}
          }
        }
        for(const key of ['upload','submit']) {
          const field=key+'_attempted';
          if(attempts.some(row=>row?.[field]===true))effects[key]=true;
          else if(attempts.length&&attempts.every(row=>row?.[field]===false)&&selected.publishing?.every(row=>row.publicationBinding))effects[key]=false;
        }
        if(value.publishing.items.some(row=>['SUBMITTED','SUBMITTED_PRESENT','SUBMITTED_PROCESSING','SUBMITTED_UNDER_REVIEW','UNDER_REVIEW','PUBLISHED_VERIFIED','PLATFORM_REJECTED'].includes(row.status)))effects.submit=true;
        value.progress.effects=effects;
      }
      if(includes('readiness'))value.readiness=await readiness(work,selected,auth,detailAccess,current.available.has(work.task.sessionId));
      if(includes('publishing'))for(let i=0;i<value.publishing.items.length;i++)value.publishing.items[i].preview=
        await publicationPreview(work,selected,selected.publishing[i],auth,mediaAccess,detailAccess);
      if(includes('publishing')&&!work.legacy&&auth.bindings.readPublicationBindings){
        const videoHashes=value.delivery.artifacts.filter(f=>f.kind==='video').map(f=>f.sha256);
        const target={task:work.task,workId:work.workId,version:selected.version,videoHashes};
        let refs;
        try {refs=await auth.bindings.readPublicationBindings(target,{captured:auth.captured,caller,signal,assertCurrent:()=>detailAccess.assertCurrent()});}
        catch(error) {
          if(!publishingOnly||error.code!=='TASK_REPORT_UNAVAILABLE'||!selected.publicationPreviews?.length)throw error;
          await detailAccess.assertCurrent();
          const source=await auth.bindings.readSourceConversation?.({sessionId:work.task.sessionId,cwd:work.cwd},auth.captured,signal);
          if(source?.status!=='archived')throw error;
          refs=await readArchivedPublicationBindings({work,version:selected,pathPolicy,publishReceiptRoot,check:()=>detailAccess.check()});
        }
        for(const binding of refs){
          let receipt;
          try {receipt=await readPublicationReceipt(publishReceiptRoot,'publish-task-results',binding.intentId,()=>detailAccess.check());}
          catch(error){if(error.code!=='FILE_MISSING')throw error;}
          const project=binding.archivedChild?applyArchivedPublicationReceipt:applyPublicationReceipt;
          if(receipt)await project(value.publishing.items,receipt.value,binding,async (folder,id)=>{
            try {return (await readPublicationReceipt(publishReceiptRoot,folder,id,()=>detailAccess.check())).value;}
            catch(error){
              await detailAccess.assertCurrent();
              if(error.status===403||error.name==='AbortError')throw error;
              // History is optional; a missing or unreadable old receipt must not hide the current attempt.
              return null;
            }
          });
          for(const attempt of binding.submitAttempts??[]){
            let record;
            try {record=await readPublicationReceipt(publishReceiptRoot,'publish-task-state',binding.intentId+'/'+attempt.platform,()=>detailAccess.check());}
            catch(error){if(error.code==='FILE_MISSING')continue;throw error;}
            applyPublicationSubmitAttempt(value.publishing.items,binding,attempt,record.value);
          }
        }
        if(value.publishing.items.length){summarizePublicationRows(value.publishing.items);Object.assign(value.publishing,{state:'known',reason:null});}
      }
      await detailAccess.assertCurrent();
      value.progress.actions=[...value.progress.actions.filter(item=>!EXECUTION_ACTIONS.includes(item.action)),
        ...actions(work,selected,auth,available,current.state,coldLocalRepair)];
      if(!current.available.has(work.task.sessionId))value.proofread.reason='SOURCE_SESSION_UNAVAILABLE';
      else if((includes('proofreading')||includes('proofreadingIdentity'))&&!work.legacy&&selected.kind!=='generate') {
        const access=detailAccess;await access.assertCurrent();
        // T6-PRELOAD-01: the cheap freshness read asks for the identity alone. It never derives the
        // projection, so the optional authored derivation never runs and no word is produced.
        const identityOnly=includes('proofreadingIdentity')&&!includes('proofreading');
        try {
          const inherited=selected.status==='COMPLETED'?inheritedCoverVideo(work,selected):null;
          const timelineOwner=inherited?.version??selected;
          const source=await readOnlySourceAuthority(auth,work,timelineOwner);
          const timelineAccess=timelineOwner===selected?access:makeAccess(auth,work,timelineOwner,{readOnlySource:true,metadataOnly:identityOnly});
          // The same access object is never asserted twice for one reason: the timeline of this very
          // version is the detail access itself. An inherited timeline keeps its own access.
          if(timelineAccess!==access)await timelineAccess.assertCurrent();
          // T6-PRELOAD-01 (r5): the light first screen proves the registered publication by its recorded
          // identity, with the device migration the byte proof uses, so the run check below never falls
          // back to an unproven publication access.
          if(identityOnly&&timelineOwner.artifactPublication)await installProvenPublication(source.auth,work,timelineOwner,timelineOwner.receipt);
          const checkRun=mediaArtifactAuthority(work,timelineOwner,timelineOwner.receipt,true,source.auth);
          checkRun?.();
          const assertTimelineCurrent=()=>{access.check();if(timelineAccess!==access)timelineAccess.check();source.check();checkRun?.();};
          // The optional read runs after the base timeline. Before any sealed sentence is delivered the same
          // four checks must still hold, and a failure here ends the delivery: it is marked so the outer
          // handler can never echo it back as an ordinary proofread reason.
          const recheckTimelineCurrent=async()=>{
            try {
              await access.assertCurrent();
              if(timelineAccess!==access)await timelineAccess.assertCurrent();
              await source.assertCurrent();
              assertTimelineCurrent();
            }
            catch(error){ if(error&&typeof error==='object')error.timelineAuthorityChanged=true; throw error; }
          };
          const receipt=timelineOwner.receipt;
          const final=receipt?.artifacts?.find(isSingleFinalArtifact);
          const subtitle=receipt?.artifacts?.find(item=>item.kind==='transcript'&&item.role==='final-subtitle');
          const mapped=receipt?.artifacts?.filter(item=>item.kind==='transcript'&&item.role==='mapped-transcript')??[];
          // T6-PRELOAD-01: the sealed subtitle evidence is always read from the file itself. Its digest is
          // the identity of the subtitle revision, so a replaced file is refused even when its length is
          // the same as the length of the file it replaces.
          const sealedSubtitle=async()=>{
            if(!final||!subtitle||!mapped.length)fail('TIMELINE_NOT_VERIFIED');
            const data=await readFactFile(work,receipt,subtitle.path,subtitle.sha256,
              {...source.auth,check:assertTimelineCurrent},subtitle.bytes);
            const pin=data.binding?.snapshot;
            if(receipt.session_id!==work.task.sessionId||receipt.task_id!==work.task.taskId||
              receipt.work_id!==work.workId||receipt.version!==timelineOwner.version||
              data.schemaVersion!==1||data.status!=='SUBTITLE_DATA_NOT_QC'||data.videoSha256!==final.sha256||
              data.binding.requestSha256!==receipt.request_sha256||pin?.id!==receipt.snapshot.id||pin?.sha256!==receipt.snapshot.sha256||
              pin?.workId!==work.workId||pin?.version!==timelineOwner.version||
              !Array.isArray(data.words)||!data.words.length||data.words.length>100000||
              canonical(data.transcripts?.map(item=>item.sha256)??[])!==canonical(mapped.map(item=>item.sha256)))fail('TIMELINE_NOT_VERIFIED');
            return data;
          };
          // T6-PRELOAD-01: the cheap freshness read confirms the permission, the authority epoch, the media
          // identity and the sealed subtitle identity of the current revision, and then it stops there. The
          // projection is never derived, so the expensive authored derivation never runs. A replaced final
          // video, a changed request revision, a replaced sealed subtitle file and a withdrawn grant are
          // all refused here, and a refused read never confirms a prepared page.
          if(identityOnly){
            await sealedSubtitle();
            await access.assertCurrent();if(timelineAccess!==access)await timelineAccess.assertCurrent();await source.assertCurrent();checkRun?.();
            // The complete source proof of this binding continues in the background and stays joinable.
            // A later read of the same version only supplements this answer; it never rewrites it.
            // The complete source proof is not started here: it would compete with this very first
            // screen. It starts when the card's own preview and opened-leaf proofs are prepared, and
            // every capability action still asserts it on its own. Nothing is skipped.
            const sourceProof=sourceProofState(work,timelineOwner,receipt,source.auth);
            // T6-PRELOAD-01 (r5): a prepared projection may only be confirmed while the cut source it was
            // derived from is still this source. The proof is the cheap pin of that source: the chain,
            // the root transcription and the two small sealed JSONs of this version. It never derives.
            const cutSource=timelineOwner.snapshot?.subtitleDisplay?.basis==='AUTHORED_CUES'
              ?await cutSourceProof(work,timelineOwner,receipt,assertTimelineCurrent):null;
            if(cutSource)value.proofread.splitSource=
              {state:cutSource.ok?'available':'unavailable',reason:cutSource.code,chain:cutSource.chain,witness:cutSource.witness};
            // The split availability of this round is the availability the full read would report for
            // the same cut source, so both paths describe one source.
            if(cutSource)value.proofread.splitEvidence=
              {available:cutSource.ok,reason:cutSource.ok?null:cutSource.code};
            // The identity read answers whether this round still confirms the projection. A cut source that
            // is gone or replaced revokes the old cut points, so nothing is confirmed here and the current
            // projection is read from the Host again; the sealed sentences stay readable either way. A root
            // that never declared a cut source has no cut points to revoke and still confirms it.
            const cutRevoked=Boolean(cutSource)&&!cutSource.ok&&cutSource.absent!==true;
            Object.assign(value.proofread,{state:cutRevoked?'unavailable':'available',
              reason:cutRevoked?cutSource.code:null,
              sourceSha256:timelineOwner.snapshot?.source?.sha256??null,
              playbackSha256:final.sha256,subtitleSha256:subtitle.sha256,
              revisionSha256:receipt.request_sha256??null,
              transcriptSha256s:mapped.map(item=>item.sha256),
              basis:timelineOwner.snapshot?.subtitleDisplay?.basis??null,
              timelineVersion:timelineOwner.version,maxCharsPerLine:subtitleLineLimit(timelineOwner),
              sourceProof:{state:sourceProof.state,reason:sourceProof.reason}});
            value.sections.proofreading='ready';
            return result('detail',{work:value});
          }
          const projectionKey=canonical([auth.ownerKey,auth.captured?.ownerEpoch??null,work.workId,timelineOwner.version,
            receipt?.request_sha256??null,receipt?.snapshot?.sha256??null,timelineOwner.snapshot?.source?.sha256??null,
            timelineOwner.snapshot?.subtitleDisplay?.basis??null,final?.sha256??null,subtitle?.sha256??null,
            mapped.map(item=>item.sha256),work.grants??null]);
          // T6-PRELOAD-01: a shared projection is only usable when it carries the whole identity it was
          // prepared under. A partial entry is dropped and the page is read from the Host again.
          const preparedIdentity = entry => {
            const binding=entry?.binding;
            return !!binding&&binding.ownerKey===auth.ownerKey&&
              (binding.ownerEpoch??null)===(auth.captured?.ownerEpoch??null)&&binding.workId===work.workId&&
              binding.version===timelineOwner.version&&
              (binding.requestSha256??null)===(receipt?.request_sha256??null)&&
              (binding.snapshotSha256??null)===(receipt?.snapshot?.sha256??null)&&
              (binding.sourceSha256??null)===(timelineOwner.snapshot?.source?.sha256??null)&&
              (binding.basis??null)===(timelineOwner.snapshot?.subtitleDisplay?.basis??null)&&
              binding.finalSha256===final?.sha256&&binding.subtitleSha256===subtitle?.sha256&&
              canonical(binding.mappedSha256s??[])===canonical(mapped.map(item=>item.sha256))&&
              canonical(binding.grants??null)===canonical(work.grants??null)&&
              entry.timeline?.playbackSha256===final?.sha256&&entry.timeline?.subtitleSha256===subtitle?.sha256&&
              entry.timeline?.revisionSha256===receipt?.request_sha256;
          };
          // T6-PRELOAD-01 (r7): a background preparation of this very version that is still running is
          // joined here, so this read continues the prepared proof instead of reading the same sealed
          // file a second time. It grants nothing, it proves nothing new and it never fails this read.
          if(!control.backgroundPreparation)await pendingBackgroundPreparation(auth,work.workId,timelineOwner.version,request.derivationMode==='deferred');
          let prepared=proofreadProjections.get(projectionKey)??null;
          if(prepared){
            // A shared projection must still stand on the same sealed file. Identity is re-checked on every request:
            // a missing path or a replaced file drops the entry, and the full read then rejects on the sealed
            // sha256 exactly as before. A cached entry never replaces that verification.
            try{
              const file=await resolveDeliveryFile(work.cwd,deliveryArtifactPath(work.cwd,receipt.output_root,subtitle.path),'data','本地渲染证据');
              assertTimelineCurrent();
              const publishedPin=source.auth.publications?.get(receipt.output_root)?.assertFile(join(receipt.output_root,subtitle.path),subtitle.sha256,'evidence');
              if(prepared.sealed!==true||!deliveryFileIdentityMatches(prepared.identity,file.identity)||
                (publishedPin&&!deliveryFileIdentityMatches(publishedPin.identity,file.identity))||
                !preparedIdentity(prepared)){prepared=null;proofreadProjections.delete(projectionKey);}
            }catch(error){prepared=null;proofreadProjections.delete(projectionKey);}
          }
          let timeline,cues;
          if(prepared){timeline=json(prepared.timeline);cues=prepared.cues===null?undefined:json(prepared.cues);}
          else if(final&&subtitle&&mapped.length){
            // The renderer's final subtitle document already binds the edited clock to the final video.
            // Read the sealed evidence; a read never replays a render, an ASR or a technical probe.
            const data=await sealedSubtitle();
            // T6-PRELOAD-01: the projection carries the identity of the final video and of the sealed subtitle
            // revision it was read from, so a prepared page can never be reused for another one.
            timeline={sourceSha256:timelineOwner.snapshot?.source?.sha256,playbackSha256:final.sha256,
              subtitleSha256:subtitle.sha256,revisionSha256:receipt.request_sha256,
              transcriptSha256s:mapped.map(item=>item.sha256),words:data.words.map((word,wordIndex)=>
                ({wordIndex,text:word.word,startSeconds:word.start,endSeconds:word.end}))};
            if(Array.isArray(data.cues)&&data.cues.length&&data.cues.length<=data.words.length){
              // display.sourceIndices refer to the uncut source. Match each cue to whole words on the edited clock.
              const segments=[];let cursor=0;
              for(const [index,cue] of data.cues.entries()){
                const visible=cue?.display===undefined?cue?.text:cue.display?.text;
                if(typeof visible!=='string'||!Number.isFinite(cue?.end)||cue.end<=cue.start||data.words[cursor]?.start!==cue.start)break;
                const first=cursor;
                while(cursor<data.words.length&&data.words[cursor].start>=cue.start&&data.words[cursor].end<=cue.end)cursor++;
                const words=timeline.words.slice(first,cursor);
                if(!words.length||words.at(-1).endSeconds!==cue.end||words.map(word=>word.text).join('')!==cue.text)break;
                segments.push({index,start:cue.start,end:cue.end,text:visible,wordIndices:words.map(word=>word.wordIndex)});
              }
              if(segments.length===data.cues.length&&cursor===data.words.length)cues=segments;
            }
          }else{
            if(typeof auth.bindings.proofreadWork!=='function')fail('TIMELINE_NOT_VERIFIED');
            timeline=await auth.bindings.proofreadWork(privateBound(work,timelineOwner),{captured:auth.captured,caller,signal,
              readSourceSession:()=>({...source.auth.session(work.task.sessionId),currentTask:null}),
              assertCurrent:async()=>assertTimelineCurrent()});
          }
          await access.assertCurrent();if(timelineAccess!==access)await timelineAccess.assertCurrent();await source.assertCurrent();checkRun?.();
          shape(timeline,['sourceSha256','transcriptSha256s','words'],['playbackSha256','subtitleSha256','revisionSha256']);
          if(timeline.playbackSha256!==undefined&&(!HASH.test(timeline.playbackSha256)||
            !timelineOwner.artifacts.some(item=>item.kind==='video'&&item.sha256===timeline.playbackSha256)))fail('TIMELINE_NOT_VERIFIED');
          if(!HASH.test(timeline.sourceSha256??'')||!Array.isArray(timeline.transcriptSha256s)||!timeline.transcriptSha256s.length||
            timeline.transcriptSha256s.some(hash=>!HASH.test(hash))||!Array.isArray(timeline.words)||timeline.words.length>100000)fail('TIMELINE_NOT_VERIFIED');
          const seen=new Set();
          for(const word of timeline.words) {
            shape(word,['wordIndex','text','startSeconds','endSeconds'],['sourceWordIndex','cutBefore']);
            if(!Number.isSafeInteger(word.wordIndex)||word.wordIndex<0||seen.has(word.wordIndex)||!text(word.text,1000)||
              !Number.isFinite(word.startSeconds)||word.startSeconds<0||!Number.isFinite(word.endSeconds)||word.endSeconds<word.startSeconds||
              word.sourceWordIndex!==undefined&&word.sourceWordIndex!==null&&(!Number.isSafeInteger(word.sourceWordIndex)||word.sourceWordIndex<0)||
              word.cutBefore!==undefined&&typeof word.cutBefore!=='boolean')fail('TIMELINE_NOT_VERIFIED');
            seen.add(word.wordIndex);
          }
          // Only the sealed base projection is shared. The optional authored derivation still runs on every
          // request, because its availability is not part of any sealed digest and must never be assumed.
          if(!prepared&&final&&subtitle&&mapped.length){
            try{
              const file=await resolveDeliveryFile(work.cwd,deliveryArtifactPath(work.cwd,receipt.output_root,subtitle.path),'data','本地渲染证据');
              assertTimelineCurrent();
              if(proofreadProjections.size>=128)proofreadProjections.delete(proofreadProjections.keys().next().value);
              proofreadProjections.set(projectionKey,json({timeline,cues:cues??null,sealed:true,identity:file.identity,
                binding:{ownerKey:auth.ownerKey,ownerEpoch:auth.captured?.ownerEpoch??null,workId:work.workId,
                  version:timelineOwner.version,requestSha256:receipt?.request_sha256??null,
                  snapshotSha256:receipt?.snapshot?.sha256??null,sourceSha256:timelineOwner.snapshot?.source?.sha256??null,
                  basis:timelineOwner.snapshot?.subtitleDisplay?.basis??null,finalSha256:final.sha256,
                  subtitleSha256:subtitle.sha256,mappedSha256s:mapped.map(item=>item.sha256),grants:work.grants??null}}));
            }catch(error){proofreadProjections.delete(projectionKey);}
          }
          // A version sealed as authored whole sentences always submits by parent row index, so the basis
          // is stated even when no word boundary could be derived.
          const authoredSealed=Boolean(cues)&&timelineOwner.snapshot?.subtitleDisplay?.basis==='AUTHORED_CUES';
          const deferredAuthored=authoredSealed&&request.derivationMode==='deferred';
          // The optional authored derivation is never cached. Its word boundaries come from mutable
          // sources this read does not own — the original upstream transcription and the service that
          // owns it — so a cached derivation could echo boundaries whose source is already gone.
          if(authoredSealed&&!deferredAuthored&&typeof auth.bindings.authoredCueTimeline==='function'){
            // The renderer's final subtitle document carries one synthetic word per sealed sentence, so this
            // read alone can never offer an intra-sentence cut. Derive real boundaries from this work's own
            // sealed evidence. A failure here must never take text editing down with it.
            try{
              const projected=await auth.bindings.authoredCueTimeline(privateBound(work,timelineOwner),{captured:auth.captured,caller,signal,
                readSourceSession:()=>({...source.auth.session(work.task.sessionId),currentTask:null}),
                assertCurrent:async()=>assertTimelineCurrent()});
              await recheckTimelineCurrent();
              if(projected?.ok===true){
                timeline.words=projected.words;cues=projected.cues;
                value.proofread.splitEvidence=projected.evidence;
              }else{
                value.proofread.splitEvidence={available:false,reason:projected?.code??'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE'};
              }
            }catch(error){
              // An authority change during this read ends the delivery; it is never an unavailable reason.
              if(error?.timelineAuthorityChanged||DELIVERY_FATAL_CODES.has(error?.code))throw error;
              // Only unreadable optional evidence with all four authorities intact keeps the 46 sentences.
              await recheckTimelineCurrent();
              value.proofread.splitEvidence={available:false,reason:/^[A-Z0-9_:-]{1,100}$/.test(error?.code??'')?error.code:'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE'};
            }
          }
          // T6-PRELOAD-01 (r5): the full read reports the same cut source the cheap freshness read
          // proves, so both paths describe one source. A source that is gone only revokes the cut points:
          // the sealed sentences stay readable and the delivery is never ended by this proof.
          if(authoredSealed){
            const cutSource=await cutSourceProof(work,timelineOwner,receipt,assertTimelineCurrent);
            value.proofread.splitSource=
              {state:cutSource.ok?'available':'unavailable',reason:cutSource.code,chain:cutSource.chain,witness:cutSource.witness};
          }
          Object.assign(value.proofread,json(timeline),{state:'available',reason:null,timelineVersion:timelineOwner.version});
          if(deferredAuthored)Object.assign(value.proofread,{
            authoredDerivation:{state:'pending',reason:null},
            splitEvidence:{available:false,reason:'SPLIT_DERIVATION_PENDING'}
          });
          if(authoredSealed)value.proofread.basis='AUTHORED_CUES';
          if(cues)Object.assign(value.proofread,{cues,maxCharsPerLine:subtitleLineLimit(timelineOwner)});
        } catch(error) {
          await access.assertCurrent();
          // A changed original session, inherited timeline or media authority must never be echoed
          // back as an ordinary proofread reason.
          if(error?.timelineAuthorityChanged||DELIVERY_FATAL_CODES.has(error?.code))throw error;
          value.proofread.reason=/^[A-Z0-9_:-]{1,100}$/.test(error.code??'')?error.code:'TIMELINE_NOT_VERIFIED';
        }
      }
      if(request.projection==='proofreading'){
        const offset=request.proofreadOffset??0,limit=request.proofreadLimit??200,total=value.proofread.words.length;
        if(offset>total)fail('INVALID_REQUEST',400);
        value.proofread.words=value.proofread.words.slice(offset,offset+limit);
        if(value.proofread.cues)value.proofread.cues=value.proofread.cues.filter(cue=>
          cue.wordIndices[0]<offset+limit&&cue.wordIndices.at(-1)>=offset);
        value.proofread.paging={offset,total,nextOffset:offset+limit<total?offset+limit:null};
      }
      for(const key of ['readiness','progress','proofreading','publishing'])if(includes(key))value.sections[key]='ready';
      return result('detail',{work:value});
    }
    if(request.action==='files') {
      if(!Number.isSafeInteger(request.version)||!registry)fail('INVALID_REQUEST',400);
      const version=work.versions.find(v=>v.version===request.version);
      if(!version)fail('VERSION_NOT_FOUND',404);
      if(control.playbackOnly&&work.legacy&&!legacyVersionKnown(version))fail('VERSION_NOT_FOUND',404);
      // T6-PRELOAD-01 (r5): the chosen preview asks for an explicit file range of this very version.
      const preview=request.preview===true;
      const finalVideos=deliveryArtifacts(work,version).filter(item=>item.kind==='video');
      const final=version.status==='COMPLETED'&&finalVideos.length===1?finalVideos[0]:null;
      const binding=!caller&&final&&HASH.test(final.sha256)&&(!work.legacy||legacyVersionKnown(version))
        ?join(dirname(await auth.store.path(auth.ownerKey,Boolean(control.relocate))),
          'final-location-'+digest([work.workId,version.version,final.path,final.sha256])+'.json'):null;
      if(control.relocate){
        if(!binding||control.relocate.sha256!==final.sha256)fail('FILE_VERSION_BINDING_MISMATCH');
        const entry=await verifiedFinalCopy(auth,work,version,final,control.relocate.path);
        await writeFileAtomic(binding,JSON.stringify({path:entry.realPath})+'\n',{mode:0o600,dirMode:0o700,assertCurrent:()=>{
          entry.access.check();
          if(realpathSync(entry.realPath)!==entry.realPath||!deliveryFileIdentityMatches(entry.identity,deliveryFileIdentity(lstatSync(entry.realPath,{bigint:true}))))fail('FILE_IDENTITY_CHANGED');
        }});
        auth.check();return result('relocate',{workId:work.workId,version:version.version,sha256:final.sha256});
      }
      const saved=binding?await readFinalLocation(binding):null;
      // A missing parent directory also removes its recorded delivery leaf.
      const originalMissing=error=>{
        const origin=final&&resolve(work.cwd,final.path);
        return origin&&error.path&&['ENOENT','ENOTDIR'].includes(error.code)&&
          (error.path===origin||origin.startsWith(error.path+sep));
      };
      const fileScope=preview?{preview:true,contentProof:'identity',reuseProof:true}:control;
      if(!saved){
        try{
          // T6-PRELOAD-01 (r5): the preview scope serves the parent final film and the one registered
          // full-length derivative. It never stands for the whole delivery set and it never rejects
          // the files it does not carry.
          const original=await originalDeliveryFiles(work,version,auth,fileScope);
          if(control.playbackOnly)return original;
          return result('files',preview?{...original,preview:true}:original);
        }catch(error){
          if(originalMissing(error))fail('FILE_MISSING');
          throw error;
        }
      }
      const verifyCopy=()=>verifiedFinalCopy(auth,work,version,final,saved);
      if(control.playbackOnly)return verifyCopy();
      const previewSet=preview?previewDeclarations(work,version):null;
      if(previewSet&&!previewSet.some(item=>item.kind==='video'&&item.sha256===final.sha256&&item.path===final.path))
        return result('files',{preview:true,files:[],rejected:[]});
      const copied=await verifyEachDeclaredFile([final],async()=>{
        const entry=await verifyCopy(),[file]=registry.registerMany([entry],entry.access);
        return [{token:file.token,name:file.name,kind:file.kind,mime:file.mime,sha256:file.sha256,bytes:file.size,
          relativePath:file.relativePath,absolutePath:file.realPath,downloadUrl:'/api/baishang/delivery-results/download/'+file.token}];
      },auth.check,fail);
      let others;
      try{others=await originalDeliveryFiles(work,version,auth,fileScope,true);}
      catch(error){
        // The original render proof may still name the missing video. No sibling gets a token without its proof.
        if(!originalMissing(error)&&error.code!=='FILE_MISSING')throw error;
        others={files:[],rejected:(previewSet??deliveryArtifacts(work,version)).filter(item=>item.kind!=='video').map(item=>({
          relativePath:item.path,kind:item.kind,sha256:item.sha256,code:'ORIGINAL_DELIVERY_UNVERIFIED'}))};
      }
      auth.check();
      return result('files',{...(preview?{preview:true}:{}),files:[...copied.files,...others.files],rejected:[...copied.rejected,...others.rejected]});
    }
    fail('INVALID_ACTION',400);
  }
  async function readFinalLocation(binding){
    let handle;
    try{handle=await open(binding,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
    catch(error){if(error.code==='ENOENT')return null;throw error;}
    try{
      const stat=await handle.stat();
      if(!stat.isFile()||stat.nlink!==1||stat.size>16384||(stat.mode&0o077))fail('STORAGE_UNSAFE');
      const saved=JSON.parse(await handle.readFile('utf8'));
      if(typeof saved?.path!=='string'||!isAbsolute(saved.path))fail('STORAGE_UNSAFE');
      return saved.path;
    }finally{await handle.close();}
  }
  async function verifiedFinalCopy(auth,work,version,final,path){
    // The member's delivery record is the content pin. A presentation copy has its own file identity.
    const access=makeAccess(auth,work,version,{artifacts:false,metadataOnly:true,readOnlySource:!auth.generation});
    await access.assertCurrent();
    const actual=await resolveDeliveryFile(work.cwd,path,'video',final.label??'video');
    const sha256=await sha256File(actual.realPath);
    if(sha256!==final.sha256)fail('ARTIFACT_CHANGED');
    await access.assertCurrent();
    return {...actual,name:basename(final.path),mime:mimeForPath(final.path),presentationName:basename(final.path),sha256,access};
  }
  // T6-PRELOAD-01 (r5): the member's private note of the last card this member really opened.
  // It is a location only (work, version, session) inside the member's own private directory.
  // It grants nothing: the permission and the access link are always obtained in the current round.
  const WORK_HINT_FILE='work-hint.json';
  async function workHintPath(auth) {
    const ledger=await auth.store.path(auth.ownerKey,true);
    return join(dirname(ledger),WORK_HINT_FILE);
  }
  async function readWorkHint(auth) {
    const path=await workHintPath(auth);
    let handle;
    try{handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));}
    catch(error){if(error.code==='ENOENT')return null;throw error;}
    try{
      const stat=await handle.stat();auth.check();
      if(!stat.isFile()||stat.nlink!==1||stat.size>4096||(stat.mode&0o077))return null;
      const value=JSON.parse(await handle.readFile('utf8'));
      if(!object(value)||!text(value.workId,128)||!/^[\w-]{1,128}$/u.test(value.workId)||
        !Number.isSafeInteger(value.version)||value.version<1||!text(value.sessionId,256))return null;
      return {workId:value.workId,version:value.version,sessionId:value.sessionId};
    }catch{return null;}finally{await handle.close();}
  }
  async function writeWorkHint(auth,hint) {
    const path=await workHintPath(auth);
    await writeFileAtomic(path,canonical(hint)+'\n',{mode:0o600,dirMode:0o700,assertCurrent:()=>auth.check()});
  }
  // The chosen preview of a version is its own parent final film and the one registered full-length
  // derivative of that final film. Anything else stays in the whole delivery set.
  function previewDeclarations(work,version,inherited=version.status==='COMPLETED'?inheritedCoverVideo(work,version):null,carried=inheritedDelivery(work,inherited,version)) {
    const owner=inherited?.version??version;
    const receipt=owner.receipt;
    const final=receipt?.artifacts?.filter(isSingleFinalArtifact)??[];
    if(final.length!==1)return [];
    const declarations=[...deliveryArtifacts(work,version),...carried];
    const registered=item=>declarations.filter(file=>file.kind===item.kind&&file.sha256===item.sha256&&
      resolve(work.cwd,file.path)===resolve(receipt.output_root,item.path));
    const parents=registered(final[0]);
    if(parents.length!==1)return [];
    const previews=receipt.artifacts.filter(item=>item.kind==='preview'&&item.role==='after-editing-video'&&
      item.parentSha256===final[0].sha256&&item.startSeconds===undefined&&item.endSeconds===undefined);
    if(previews.length>1)return [];
    if(!previews.length)return parents;
    const child=registered(previews[0]);
    return child.length===1?[parents[0],child[0]]:[];
  }
  async function originalDeliveryFiles(work,version,auth,control,omitVideo=false){
    const inherited=version.status==='COMPLETED'?inheritedCoverVideo(work,version):null;
    const reused=version.status==='COMPLETED'?inheritedCopyCovers(work,version):[];
    const carried=inheritedDelivery(work,inherited,version);
    const allDeclarations=control.preview?previewDeclarations(work,version,inherited,carried):
      control.playbackOnly?[inherited?.artifact??selectPlaybackArtifact(version)]:[...deliveryArtifacts(work,version),...carried];
    const declarations=omitVideo?allDeclarations.filter(item=>item.kind!=='video'):allDeclarations;
    if(!declarations.length)return {files:[],rejected:[]};
    // Authority and record failures are request-wide; only the file checks below
    // can become per-file rejections. Retained tokens each own their file checks.
    validateArtifactDeclarations(declarations);
    // Every file token retains its source identity, including ordinary render results.
    const readOnlySource = version.kind !== 'generate' || !version.durableGeneration;
    const sourceAuthority = readOnlySource ? await readOnlySourceAuthority(auth, work, version) : null;
    const managed=await artifactAuthority(work,version,sourceAuthority?.auth??auth), cwd=managed?.workspaceRoot??work.cwd;
    // T6-PRELOAD-01 (r5): the preview scope proves its own leaves and the publication identity; the
    // complete source proof of the original film is scheduled separately by the capability that needs it.
    const light=control.preview===true;
    if(light)await installProvenPublication(auth,work,version,version.receipt);
    const requestAccess=makeAccess(auth,work,version,{initialManaged:managed,readOnlySource,contentProof:control.contentProof??'full',metadataOnly:light}), accesses=new Map();
    await requestAccess.assertCurrent();
    const checkRun=mediaArtifactAuthority(work,version,version.receipt,true,auth);checkRun?.();
    for(const item of declarations) {
      const owner=inherited?.artifact===item||carried.includes(item)?inherited.version:reused.find(cover=>cover.artifact===item||cover.projectArtifact===item)?.version??version;
      const ownerManaged=owner===version?managed:await artifactAuthority(work,owner,sourceAuthority?.auth??auth);
      // An inherited file is accessible through the child's verified cover revision.
      // Only cover images actually superseded by this child's receipt can be absent upstream.
      const replacingCovers=owner===inherited?.version?version.receipt.artifacts.filter(a=>a.kind==='cover'):[];
      if(light)await installProvenPublication(auth,work,owner,owner.receipt);
      const parent=makeAccess(auth,work,owner,{initialManaged:ownerManaged,readOnlySource,replacingCovers,contentProof:control.contentProof??'full',metadataOnly:light});
      const access=owner===version?parent:{...parent,
        check(){requestAccess.check();parent.check();},
        async assertCurrent(){await requestAccess.assertCurrent();await parent.assertCurrent();},
        assertFiles(files){requestAccess.check();parent.assertFiles(files);},
        subscribe(listener){const a=requestAccess.subscribe(listener),b=parent.subscribe(listener);return()=>{a();b();};}};
      await access.assertCurrent();
      accesses.set(item,{access,owner,managed:ownerManaged,cwd:ownerManaged?.workspaceRoot??work.cwd});
    }
    const verified=await verifyEachDeclaredFile(declarations,async item=>{
      const context=accesses.get(item),owner=context.owner;
      const file=await verifyArtifact(work,item,auth,owner,context.cwd,undefined,context.managed,true,control.playbackOnly||control.reuseProof===true);
      const actual=await (owner.kind==='generate'?generationFiles.resolveDeliveryFile:resolveDeliveryFile)(context.cwd,file.path,file.kind,file.label);
      authorize(work,auth);
      if(owner.kind!=='generate'&&!deliveryFileIdentityMatches(file.identity,actual.identity))fail('FILE_IDENTITY_CHANGED');
      const access=context.access, files=[file];
      try {access.assertFiles(files);}catch(error){rethrowFileError(error,actual.realPath);}
      return [{...item,file,entry:{...actual,sha256:file.sha256,proofScope:proofScope(auth,work,owner)},access}];
    },()=>auth.check(),fail);
    if(new Set(verified.files.map(item=>item.file.path)).size!==verified.files.length)fail('ARTIFACT_DUPLICATE');
    await managed?.assertCurrent();checkRun?.();await requestAccess.assertCurrent();
    // A preparation verifies the leaves and remembers their proof; it grants nothing and issues no link.
    if(control.verifyOnly)return {files:verified.files.map(item=>({path:item.file.path,sha256:item.file.sha256,identity:item.file.identity,realPath:item.entry.realPath,kind:item.file.kind,entry:item.entry,access:item.access})),rejected:verified.rejected};
    if(control.playbackOnly){
      if(verified.files.length!==1)fail(verified.rejected[0]?.code??'FILE_MISSING');
      const selected=verified.files[0];await selected.access.assertCurrent();selected.access.assertFiles([selected.file]);
      return {...selected.entry,access:selected.access};
    }
    const tokens=await verifyEachDeclaredFile(verified.files,item=>{
      const files=[item.file],access=item.access;
      try {
        access.assertFiles(files);
        return Promise.resolve(registry.registerMany([item.entry],access));
      }catch(error){rethrowFileError(error,item.entry.realPath);}
    },()=>auth.check(),fail);
    await requestAccess.assertCurrent();checkRun?.();
    const issued=tokens.files.map(({token,name,kind,mime,sha256,size,relativePath,realPath})=>({token,name,kind,mime,sha256,bytes:size,relativePath,absolutePath:realPath,downloadUrl:'/api/baishang/delivery-results/download/'+token}));
    const rejected=[...verified.rejected,...tokens.rejected];
    return {files:issued,rejected};
  }
  async function thumbnail(work,number,auth){
    const version=work.versions.find(item=>item.version===number);
    const none={state:'none',version:number};
    if(!version)return none;
    const reused=version.status==='COMPLETED'?inheritedCopyCovers(work,version):[];
    const declarations=deliveryArtifacts(work,version);
    const item=declarations.find(file=>['image','cover'].includes(file.kind)&&HASH.test(file.sha256??'')&&/\.(png|jpe?g|webp)$/iu.test(file.path??''));
    if(!item)return none;
    if(!registry)return {state:'unavailable',version:number};
    try{
      const owner=reused.find(cover=>cover.artifact===item)?.version??version;
      const reader=owner.kind==='generate'?generationFiles:{resolveDeliveryFile};
      const entry=await reader.resolveDeliveryFile(executionWorkspace(work,owner),item.path,'image','cover');
      auth.check();
      const access=makeAccess(auth,work,owner,{readOnlySource:owner.kind!=='generate'||!owner.durableGeneration});
      const current=access.assertCurrent.bind(access);let proof;
      access.assertCurrent=async()=>{
        const state=await current();
        proof??=verifyArtifact(work,item,auth,owner,access.workspaceRoot??work.cwd,undefined,undefined,true);
        const file=await proof;
        if(await realpath(resolve(access.workspaceRoot??work.cwd,file.path))!==entry.realPath||file.size!==entry.size)fail('FILE_IDENTITY_CHANGED');
        access.assertFiles([file]);return state;
      };
      const issued=registry.registerMany([{...entry,sha256:item.sha256}],access)[0];
      return {state:'recorded',version:number,sha256:item.sha256,downloadUrl:'/api/baishang/delivery-results/download/'+issued.token};
    }catch(error){
      auth.check();if(['MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','WORK_NOT_GRANTED'].includes(error?.code))throw error;
      return {state:'unavailable',version:number};
    }
  }
  function makeAccess(auth, work, version, { artifacts = true, initialManaged, readOnlySource = false, generationContinuation = false, metadataOnly=false, publicationHistory=false, replacingCovers=[], contentProof='full' } = {}) {
    const sessionId=auth.caller?.sessionId, grantRevision=sessionId?work.grants[sessionId]?.revision:null;
    const key=canonical([auth.ownerKey,work.workId,sessionId??null]),change=grantChanges.get(key)??0;
    const callerCwd=sessionId?auth.session(sessionId).cwd:null;
    if(sessionId&&callerCwd!==executionWorkspace(work,version)&&!historicalWorkspaceRead(work,auth))fail('WORKSPACE_CHANGED',403);
    let managed=initialManaged, currentWorks, checkedLedger, publicationVerified=false, publicationVerification, publicationInput, publicationCheck;
    const fileChecks=new Map();
    // A generation continuation spans its own completion commit; result readers still pin status.
    const versionBinding=value=>digest({executionCwd:executionWorkspace(work,value),status:generationContinuation?null:value.status??null,requestDigest:value.requestDigest??null,
      snapshot:value.snapshot??null,receipt:value.receipt??null,partialMedia:value.partialMedia??null,artifactPublication:value.artifactPublication??null,
      ...(publicationHistory?{publicationPreviews:value.publicationPreviews??null,publications:value.identities?.publications??null}:{} )});
    const versionPin=versionBinding(version);
    const mediaRun=value=>value.receipt?.schema_version==='baishang-video-settings-render.v1'
      ?value.receipt.output_root:value.partialMedia?.outputRoot;
    const contains=(root,path)=>{const rel=relative(root,path);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel);};
    function fileAuthority(file) {
      const path=resolve(managed?.workspaceRoot??work.cwd,canonicalDeliveryPath(file.path));
      assertDeliveryPath(path,pathPolicy);
      if(!HASH.test(file.sha256??''))fail('ARTIFACT_INVALID');
      if(version.kind==='generate'&&version.durableGeneration) {
        const check=()=>{assertDeliveryPath(path,pathPolicy);const info=statSync(path);
          if(!info.isFile()||file.size!==undefined&&file.size!==info.size)fail('FILE_CONTENT_CHANGED');};
        check();return {check,sha256:file.sha256};
      }
      const info=lstatSync(path,{bigint:true}),identity=deliveryFileIdentity(info);
      if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1n||
        file.identity!==undefined&&!deliveryFileIdentityMatches(file.identity,identity))fail('FILE_IDENTITY_CHANGED');
      let checkRun;
      const reused=version.status==='COMPLETED'?inheritedCopyCovers(work,version):[];
      const inherited=version.status==='COMPLETED'&&(version.snapshot?.reusedCovers!==undefined||version.snapshot?.subtitleCoverPins!==undefined)?inheritedCoverVideo(work,version):null;
      const owner=reused.find(cover=>cover.pin.path===path&&cover.pin.sha256===file.sha256)?.version??
        (inherited?.artifact.sha256===file.sha256&&resolve(work.cwd,inherited.artifact.path)===path?inherited.version:version);
      const original=mediaRun(owner);
      if(original) {
        if(contains(original,path)){
          checkRun=mediaArtifactAuthority(work,owner,owner.receipt,true,auth);
          if(owner.artifactPublication){const published=auth.publications?.get(owner.receipt.output_root)??publicationAccess(owner.artifactPublication,work,owner,auth.ownerKey);
            published.assertFile(path,file.sha256);checkRun=()=>published.assertFile(path,file.sha256);}
        }
        else {
          // Independent reports use their actual finished Host run, never the failed media run.
          const roots=[{path:join(work.cwd,'media-output'),selected:false},
            ...(version.snapshot?.outputDirectory?[{path:version.snapshot.outputDirectory,selected:true}]:[])];
          const source=roots.find(root=>{const parts=relative(root.path,path).split(sep);return parts.length>1&&/^run-[A-Za-z0-9]+$/.test(parts[0]);});
          if(!source)fail('DIAGNOSTIC_SOURCE_NOT_AUTHORIZED',403);
          const run=join(source.path,relative(source.path,path).split(sep)[0]);
          const runs=createHostRuns(source.path,{userSelectedRoot:source.selected}),runInfo=lstatSync(run,{bigint:true});
          checkRun=()=>{
            for(const known of Object.values(currentWorks??{}))for(const other of known.versions??[]){
              const bound=mediaRun(other);
              if(bound&&contains(bound,path))fail('FILE_VERSION_BINDING_MISMATCH',403);
            }
            runs.assertOwned(run,{finished:true});
            const current=lstatSync(run,{bigint:true});
            if(current.dev!==runInfo.dev||current.ino!==runInfo.ino)fail('FILE_IDENTITY_CHANGED');
          };
        }
      }
      if(!original&&!work.legacy){
        const roots=[{path:join(work.cwd,'media-output'),selected:false},...(version.snapshot?.outputDirectory?[{path:version.snapshot.outputDirectory,selected:true}]:[])];
        const source=roots.find(root=>{const parts=relative(root.path,path).split(sep);return parts.length>1&&/^run-[A-Za-z0-9]+$/.test(parts[0]);});
        if(source){const run=join(source.path,relative(source.path,path).split(sep)[0]),runs=createHostRuns(source.path,{userSelectedRoot:source.selected});
          const rootIdentity=lstatSync(run,{bigint:true});checkRun=()=>{runs.assertOwned(run,{finished:true});const current=lstatSync(run,{bigint:true});if(current.dev!==rootIdentity.dev||current.ino!==rootIdentity.ino)fail('FILE_IDENTITY_CHANGED');};}
      }
      const check=()=>{
        assertDeliveryPath(path,pathPolicy);checkRun?.();
        const current=lstatSync(path,{bigint:true});
        if(!current.isFile()||current.nlink!==1n||digest(deliveryFileIdentity(current))!==digest(identity))fail('FILE_IDENTITY_CHANGED');
      };
      check();return {check,sha256:file.sha256,identity};
    }
    let sourceAuthority;
    return {
      ownerKey:auth.ownerKey, ownerEpoch:auth.ownerEpoch, workId:work.workId, version:version.version, sessionId:sessionId??null,
      check() { auth.check(); sourceAuthority?.check(); managed?.check(); for(const file of fileChecks.values())file.check(); if(sessionId) {if(auth.session(sessionId).cwd!==callerCwd)fail('WORKSPACE_CHANGED',403);if((grantChanges.get(key)??0)!==change)fail('WORK_NOT_GRANTED',403);} },
      async assertCurrent() {
        this.check();
        const state=await auth.store.readAuthority(auth.ownerKey,auth.check), current=state.works[work.workId];
        currentWorks=state.works;
        if(sessionId) {
          const currentGrant=current?.grants[sessionId];
          if(currentGrant ? !currentGrant.enabled || currentGrant.revision!==grantRevision :
              !work.legacy || sessionId!==work.task.sessionId) fail('WORK_NOT_GRANTED',403);
        }
        if(current&&current.cwd!==work.cwd)fail('WORKSPACE_CHANGED',403);
        if(state!==checkedLedger&&!work.legacy){
          const selected=current?.versions.find(item=>item.version===version.version);
          if(!selected||versionBinding(selected)!==versionPin)fail('EXECUTION_BINDING_CHANGED',403);
        }
        if(state!==checkedLedger&&version.generationSnapshot!==undefined) {
          const selected=current?.versions.find(item=>item.version===version.version);
          if(!selected||generationSourcePin(current,selected)!==generationSourcePin(work,version)||
            digest(selected.generationSnapshot??null)!==digest(version.generationSnapshot)||
            digest(selected.executionBinding??null)!==digest(version.executionBinding??null))fail('GENERATION_SNAPSHOT_CHANGED');
        }
        checkedLedger=state;
        if (readOnlySource) {
          sourceAuthority ??= await readOnlySourceAuthority(auth, work, version);
          await sourceAuthority.assertCurrent(); this.check();
        }
        if(artifacts&&managed===undefined)managed=await artifactAuthority(work,version,sourceAuthority?.auth??auth);
        await managed?.assertCurrent();
        if(!metadataOnly&&version.artifactPublication){
          if(!publicationVerified){
            // The foreground read and existing watcher share byte verification,
            // while each waiter retains its own live grant and source checks.
            publicationVerification??=verifyRenderFacts(work,version,version.receipt,sourceAuthority?.auth??auth,{replacingCovers,recorded:true,contentProof});
            try{const verified=await publicationVerification;this.check();publicationInput=verified?.request;
              publicationCheck=auth.publications?.get(version.receipt.output_root)?.renderFacts?.check;publicationVerified=true;
            }catch(error){publicationVerification=undefined;throw error;}
          }
          // Retain source/evidence identity after issuing tokens. Sibling delivery
          // leaves remain owned by their independent fileChecks below.
          publicationCheck?.(false);
          if(!publicationInput||typeof auth.bindings.assertReportSource!=='function')fail('SOURCE_AUTHORITY_REQUIRED');
          await auth.bindings.assertReportSource(structuredClone(publicationInput),{captured:auth.captured,caller:auth.caller,signal:auth.signal,verifyBytes:false,...(sourceAuthority?{readSourceSession:()=>({...sourceAuthority.auth.session(work.task.sessionId),currentTask:null})}:{}),assertCurrent:async()=>{this.check();await sourceAuthority?.assertCurrent();authorize(work,auth);}});
        }
        if(managed)this.workspaceRoot=managed.workspaceRoot;
        this.check();
        return current;
      },
      async forRenderReceipt(receipt){
        if(!version.artifactPublication)return null;
        if(version.status!=='COMPLETED'||digest(receipt)!==digest(version.receipt))fail('RECEIPT_MISMATCH');
        await this.assertCurrent();const access=auth.publications?.get(version.receipt.output_root)??publicationAccess(version.artifactPublication,work,version,auth.ownerKey);
        const inherited=version.snapshot?.reusedCovers===undefined&&version.snapshot?.subtitleCoverPins===undefined?null:inheritedCoverVideo(work,version);
        return {check:()=>{this.check();access.check();},assertCurrent:()=>this.assertCurrent(),assertFile:(path,hash,capability)=>access.assertFile(path,hash,capability),
          ...(inherited||version.snapshot?.subtitleCoverPins!==undefined?{reusedCovers:inheritedCopyCovers(work,version).map(cover=>cover.pin)}:{}),...(inherited?{inheritedVideo:inherited.artifact}:{})};
      },
      assertFiles(files) {
        this.check();
        for(const file of files){
          const path=resolve(managed?.workspaceRoot??work.cwd,canonicalDeliveryPath(file.path)),old=fileChecks.get(path);
          if(old){
            if(old.sha256!==file.sha256||old.identity!==undefined&&file.identity!==undefined&&!deliveryFileIdentityMatches(file.identity,old.identity))fail('FILE_IDENTITY_CHANGED');
            old.check();
          }else fileChecks.set(path,fileAuthority(file));
        }
        managed?.assertFiles(files.map(file=>({...file,path:deliveryLocator(managed.workspaceRoot,file.path)})));
      },
      subscribe(listener) { listeners.add(listener); return ()=>listeners.delete(listener); }
    };
  }
  async function accessForSession(sessionId, taskId, caller, signal) {
    const auth=capture(caller,signal), session=auth.session(sessionId);
    const state=await auth.store.read(auth.ownerKey,auth.check);
    const work=Object.values(state.works).find(w=>sameTask(w.task,{sessionId,taskId}))??
      {workId:'legacy-'+digest([auth.ownerKey,sessionId,taskId]),legacy:true,task:{sessionId,taskId},cwd:session.cwd,grants:{}};
    if(caller&&(!work.legacy||work.grants[caller.sessionId]))authorize(work,auth);
    else if(caller&&caller.sessionId!==sessionId)fail('WORK_NOT_GRANTED',403);
    const version=work.versions?.at(-1)??{version:1};
    const access=makeAccess(auth,work,version);
    await access.assertCurrent();
    return access;
  }

  async function rendererReportAuthority(auth,header,sourceInput) {
    const suppliedResult=Array.isArray(sourceInput.artifacts)&&sourceInput.artifacts.some(file=>
      ['data','document'].includes(file?.kind)&&typeof file.path==='string'&&basename(file.path)==='render-result.json');
    const match=/^V([1-9][0-9]*)$/.exec(sourceInput.version??'');
    if(!match||!text(sourceInput.task_id)||!Number.isSafeInteger(Number(match[1]))) {
      if(suppliedResult)fail('RENDER_REPORT_BINDING_REQUIRED',403);
      return;
    }
    const state=await auth.store.read(auth.ownerKey,auth.check);
    const works=Object.values(state.works).filter(work=>!work.legacy&&sameTask(work.task,{sessionId:header.id,taskId:sourceInput.task_id}));
    if(works.length>1)fail('RENDER_REPORT_BINDING_REQUIRED',403);
    const work=works[0],selected=work?.versions.find(item=>item.version===Number(match[1]));
    if(!selected?.receipt?.artifacts?.some(isSingleFinalArtifact)) {
      if(suppliedResult)fail('RENDER_REPORT_BINDING_REQUIRED',403);
      return;
    }
    authorize(work,auth);
    if(selected.status!=='COMPLETED'||work.cwd!==header.cwd||auth.session(header.id).cwd!==work.cwd)
      fail('RENDER_REPORT_BINDING_REQUIRED',403);
    const receipt=selected.receipt,pin=receipt.facts?.rendererResult,video=receipt.artifacts.find(isSingleFinalArtifact);
    if(!pin||pin.path!=='render-result.json'||!Array.isArray(sourceInput.artifacts)||
      !sourceInput.artifacts.some(file=>file.kind==='video'&&file.sha256===video.sha256&&
        deliveryLocator(work.cwd,file.path)===deliveryArtifactPath(work.cwd,receipt.output_root,video.path)))
      fail('RENDER_REPORT_BINDING_REQUIRED',403);
    const access=makeAccess(auth,work,selected),binding=digest({receipt,snapshot:selected.snapshot,requestDigest:selected.requestDigest});
    const baseAssertCurrent=async()=>{
      const current=await access.assertCurrent(),entry=current?.versions.find(item=>item.version===selected.version);
      if(!entry||entry.status!=='COMPLETED'||digest({receipt:entry.receipt,snapshot:entry.snapshot,requestDigest:entry.requestDigest})!==binding)
        fail('RENDER_REPORT_BINDING_CHANGED',403);
      authorize(current,auth);
    };
    await baseAssertCurrent();
    const verified=await verifyRenderFacts(work,selected,receipt,auth,{recorded:true});
    const request=verified?.request,ingest=request?.snapshot?.ingest;
    let reportSource;
    if(ingest&&ingest.normalization?.mode!=='none') {
      const source={kind:request.source?.kind,path:request.source?.path,sha256:request.source?.sha256};
      fact(source.kind==='video'&&digest(source)===digest(ingest.workingSource)&&
        digest(ingest)===digest(selected.snapshot.ingest));
      if(typeof auth.bindings.assertReportSource!=='function')fail('RENDER_REPORT_SOURCE_AUTHORITY_REQUIRED',403);
      reportSource={request:{path:join(receipt.output_root,'render-request.json'),sha256:receipt.facts.requestFileSha256},
        source:{path:source.path,sha256:source.sha256}};
    }
    const assertCurrent=async()=>{
      await baseAssertCurrent();
      if(reportSource)await auth.bindings.assertReportSource(structuredClone(request),{
        captured:auth.captured,caller:auth.caller,signal:auth.signal,assertCurrent:baseAssertCurrent});
      await baseAssertCurrent();
    };
    await assertCurrent();
    const published=selected.artifactPublication?(auth.publications?.get(receipt.output_root)??publicationAccess(selected.artifactPublication,work,selected,auth.ownerKey)):null;
    const reportPath=file=>resolve(work.cwd,canonicalDeliveryPath(file.path??file.realPath));
    const insideRun=path=>{const rel=relative(receipt.output_root,path);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel);};
    return {assertArtifact(file){const path=reportPath(file);if(!published||!insideRun(path))return false;published.assertFile(path,file.sha256,'evidence');return true;},
      filterDeliveryFiles(files){return files.filter(file=>{const path=reportPath(file);if(!published||!insideRun(path))return true;const pin=published.assertFile(path,file.sha256,'evidence');return pin.capability==='delivery';});},
      preparation:{workspaceRoot:work.cwd,outputRoot:selected.snapshot?.outputDirectory??join(work.cwd,'media-output'),userSelectedRoot:selected.snapshot?.outputDirectory!==undefined},
      reportArtifacts:[{label:'渲染结果凭据',kind:'data',path:deliveryArtifactPath(work.cwd,receipt.output_root,pin.path),sha256:pin.sha256}],
      reportSource,check:()=>access.check(),assertCurrent};
  }
  function captureReadAuthority(caller,signal) {
    const auth=capture(caller,signal);
    return {check:auth.check,async forReport(header,sourceInput,managedRoot) {
      const checkHeader=()=>{
        auth.check();
        if(!sameOwner(header.accountOwner,auth.captured.accountOwner)||!isAbsolute(header.cwd??''))fail('SESSION_NOT_OWNED',403);
      };
      checkHeader();
      let managed;
      if(managedRoot) {
        if(managedRoot.workspaceRoot!==workspaceRoot||managedRoot.outputRoot!==join(workspaceRoot,'media-output')||!text(sourceInput.task_id))fail('ARK_DELIVERY_BINDING_REQUIRED',403);
        const match=/^V([1-9][0-9]*)$/.exec(sourceInput.version??''), version=match?Number(match[1]):undefined;
        if(version!==undefined&&!Number.isSafeInteger(version))fail('ARK_DELIVERY_BINDING_REQUIRED',403);
        managed=await arkDeliveryAuthority(auth,header,sourceInput.task_id,version);
        if(!managed)fail('ARK_DELIVERY_BINDING_REQUIRED',403);
        managed.assertFiles([{path:managedRoot.inputPath,sha256:managedRoot.inputSha256},...(sourceInput.artifacts??[])].map(file=>({...file,path:deliveryLocator(managedRoot.workspaceRoot,file.path)})));
        await managed.assertCurrent();
      }
      const renderer=await rendererReportAuthority(auth,header,sourceInput);
      const submissions=(sourceInput.platforms??[]).filter(item=>item.submission!==undefined);
      if(!submissions.length)return {workspaceRoot:managed?.workspaceRoot,preparation:renderer?.preparation,assertArtifact:renderer?.assertArtifact,filterDeliveryFiles:renderer?.filterDeliveryFiles,reportArtifacts:renderer?.reportArtifacts,reportSource:renderer?.reportSource,assertFiles(files){managed?.assertFiles(files.map(file=>({...file,path:deliveryLocator(managed.workspaceRoot,file.path)})));},check(){checkHeader();managed?.check();renderer?.check();},async assertCurrent(){checkHeader();await managed?.assertCurrent();await renderer?.assertCurrent();checkHeader();}};
      if(!text(sourceInput.task_id))fail('PUBLICATION_WORK_BINDING_REQUIRED',403);
      async function resolve() {
        checkHeader();
        const state=await auth.store.read(auth.ownerKey,auth.check);
        const matches=Object.values(state.works).filter(work=>!work.legacy&&sameTask(work.task,{sessionId:header.id,taskId:sourceInput.task_id}));
        if(matches.length!==1)fail('PUBLICATION_WORK_BINDING_REQUIRED',403);
        const work=matches[0];authorize(work,auth);
        if(work.cwd!==header.cwd)fail('WORKSPACE_CHANGED',403);
        const bindings=submissions.map(item=>{
          const submission=item.submission,receiptSha=submission?.direct_receipt?.sha256??item.evidence_sha256;
          const matching=work.versions.flatMap(version=>(version.identities?.publications??[]).filter(binding=>
            binding.workId===work.workId&&binding.taskId===sourceInput.task_id&&binding.version===version.version&&
            binding.platform===item.platform&&binding.account===item.account&&binding.intentId===submission?.intent_id&&
            binding.packageId===(submission?.package_id??sourceInput.task_id)&&binding.originalReceiptSha256===receiptSha&&
            version.artifacts.some(file=>file.kind==='video'&&file.sha256===binding.videoSha256)));
          if(matching.length!==1)fail('PUBLICATION_BINDING_REQUIRED',403);
          return matching[0];
        });
        checkHeader();return {work,bindings};
      }
      const initial=await resolve(),pin=digest(initial.bindings),access=makeAccess(auth,initial.work,initial.work.versions.at(-1));
      return {...access,async publicationFactsForReport(){
        await this.assertCurrent();
        const {work,bindings}=await resolve(),rows=[],versions=new Map();
        for(const b of bindings){
          if(sourceInput.version!=='V'+b.version)continue;
          if(!versions.has(b.version)){
            const selected=work.versions.find(v=>v.version===b.version);
            versions.set(b.version,publicationRows(work,await withOriginalManagementReads(work,selected,auth)));
          }
          const row=versions.get(b.version).findLast(r=>r.platform===b.platform&&r.account===b.account&&r.intentId===b.intentId&&
            r.rootIntentId===b.rootIntentId&&r.videoSha256===b.videoSha256);
          if(row)rows.push({...row,workId:work.workId,taskId:b.taskId,version:b.version});
        }
        await this.assertCurrent();return rows;
      },preparation:renderer?.preparation,assertArtifact:renderer?.assertArtifact,filterDeliveryFiles:renderer?.filterDeliveryFiles,reportArtifacts:renderer?.reportArtifacts,reportSource:renderer?.reportSource,assertFiles(files){managed?.assertFiles(files.map(file=>({...file,path:deliveryLocator(managed.workspaceRoot,file.path)})));},async assertCurrent(){
        await access.assertCurrent();
        const current=await resolve();
        if(current.work.workId!==initial.work.workId||digest(current.bindings)!==pin)fail('PUBLICATION_BINDING_CHANGED',403);
        await managed?.assertCurrent();await renderer?.assertCurrent();access.check();
      }};
    },async forRecord(header,record) {
      auth.check();
      if(!sameOwner(header.accountOwner,auth.captured.accountOwner)||!isAbsolute(header.cwd??''))fail('SESSION_NOT_OWNED',403);
      const state=await auth.store.read(auth.ownerKey,auth.check);
      const taskId=text(record.task_id)?record.task_id:'turn-'+record.seq;
      const work=Object.values(state.works).find(w=>sameTask(w.task,{sessionId:header.id,taskId}))??
        {workId:'legacy-'+digest([auth.ownerKey,header.id,taskId]),legacy:true,task:{sessionId:header.id,taskId},cwd:header.cwd,grants:{}};
      if(work.cwd!==header.cwd)fail('WORKSPACE_CHANGED',403);
      if(caller&&(!work.legacy||work.grants[caller.sessionId]))authorize(work,auth);
      else if(caller&&caller.sessionId!==header.id)fail('WORK_NOT_GRANTED',403);
      const match=/^V([1-9][0-9]*)$/.exec(record.content?.version??'');
      const requestedVersion=record.work_ref?.version??(match?Number(match[1]):undefined);
      const version=requestedVersion===undefined?work.versions?.at(-1)??{version:1,record}:
        work.versions?.find(v=>v.version===requestedVersion)??(work.legacy?work.versions?.at(-1)??{version:1,record}:undefined);
      if(!version)fail('VERSION_NOT_FOUND',404);
      const access=makeAccess(auth,work,version);
      await access.assertCurrent();
      if(Array.isArray(record.files))access.assertFiles(record.files);
      return access;
    }};
  }
  function generationSourcePin(work,version) {
    return digest({workId:work.workId,task:work.task,cwd:work.cwd,version:version.version,kind:version.kind,
      operationId:version.operationId,reservationId:version.reservationId??null,requestDigest:version.requestDigest,
      preparation:version.preparation??null,preparationBinding:version.preparationBinding??null});
  }
  // The engine independently verifies its own render admission and completed ingest.
  // This ledger permits only the unchanged rejected frame, before a render reservation.
  function recoverableSourceFrame(work,version,state) {
    const claim=version.postprocessRecovery,b=version.preparationBinding;
    if(!state||!postprocessFailed(version)||!claim?.coverFrame||claim.state!=='FAILED'||claim.code!=='TASK_EXECUTION_UNTRUSTED'||
      claim.previousRefusal||claim.resultVersion!==null||claim.selection||claim.humanSource||claim.sourcePin!==generationSourcePin(work,version)||
      !b?.durableJobId||!HASH.test(version.preparation?.job_digest??'')||work.versions.some(v=>v.version>version.version)||
      !version.artifacts.some(a=>a.kind==='video'&&a.sha256===claim.coverFrame.sha256))return false;
    const operation='generation-postprocess-'+digest([b.durableJobId,version.preparation.job_digest]);
    return [operation,operation+'-recovery-1'].every(id=>!state.preparations?.[digest(id)]&&!state.operations?.[digest(id)]);
  }
  function checkedGenerationSnapshot(work,version) {
    const value=version?.generationSnapshot;if(value===undefined)return null;
    const keys=(item,names)=>object(item)&&Object.keys(item).sort().join(',')===names.split(',').sort().join(',');
    const path=value=>text(value,2048)&&!isAbsolute(value)&&workspaceRoot&&relative(workspaceRoot,resolve(workspaceRoot,value))===value;
    if(!keys(value,'state,token,sourcePin,source,originalArtifacts,run,files')||version.kind!=='generate'||work.legacy||
      !['intent','unknown','ready'].includes(value.state)||!/^[0-9a-f-]{36}$/u.test(value.token??'')||
      !HASH.test(value.sourcePin??'')||value.sourcePin!==generationSourcePin(work,version)||
      !keys(value.source,'eventId,callId,resultSeq,valueDigest')||!/^tool-[0-9a-f]{64}$/u.test(value.source.eventId??'')||
      !text(value.source.callId)||!Number.isSafeInteger(value.source.resultSeq)||value.source.resultSeq<0||Object.is(value.source.resultSeq,-0)||
      !HASH.test(value.source.valueDigest??'')||!Array.isArray(value.originalArtifacts)||![1,2].includes(value.originalArtifacts.length)||
      value.originalArtifacts.some((file,index)=>!keys(file,'path,sha256,kind')||!path(file.path)||!HASH.test(file.sha256??'')||file.kind!==(index?'image':'video')))
      fail('GENERATION_SNAPSHOT_INVALID');
    if(value.run!==null&&(!keys(value.run,'path,dev,ino,rootDev,rootIno')||!/^media-output\/run-[A-Za-z0-9]+$/u.test(value.run.path??'')||
      !['dev','ino','rootDev','rootIno'].every(key=>/^(0|[1-9][0-9]*)$/u.test(value.run[key]??''))))fail('GENERATION_SNAPSHOT_INVALID');
    if(value.state==='ready') {
      if(!value.run||!Array.isArray(value.files)||value.files.length!==value.originalArtifacts.length||
        value.files.some((file,index)=>!keys(file,'sourcePath,path,sha256,kind,size')||!path(file.path)||
          dirname(file.path)!==value.run.path||file.sourcePath!==value.originalArtifacts[index].path||
          file.sha256!==value.originalArtifacts[index].sha256||file.kind!==value.originalArtifacts[index].kind||
          basename(file.path)!==basename(file.sourcePath)||file.path===file.sourcePath||
          !Number.isSafeInteger(file.size)||file.size<1))fail('GENERATION_SNAPSHOT_INVALID');
    } else if(value.files!==null)fail('GENERATION_SNAPSHOT_INVALID');
    return value;
  }
  function snapshotArtifacts(snapshot,artifacts,eventId,exec,value) {
    if(snapshot.state!=='ready')fail('GENERATION_SNAPSHOT_UNKNOWN');
    if(snapshot.source.eventId!==eventId||snapshot.source.callId!==exec.callId||snapshot.source.valueDigest!==digest(value)||
      digest(snapshot.originalArtifacts)!==digest(artifacts))fail('GENERATION_SNAPSHOT_CHANGED');
    return snapshot.files.map(file=>({path:file.path,sha256:file.sha256,kind:file.kind,bytes:file.size}));
  }
  async function snapshotAndIngestGeneration(work,version,input,exec,value,managed,auth,expected) {
    const intent={state:'intent',token:randomUUID(),sourcePin:expected.source,
      source:{eventId:input.eventId,callId:exec.callId,resultSeq:expected.resultSeq,valueDigest:digest(value)},
      originalArtifacts:input.payload.artifacts,run:null,files:null};
    const row=state=>{
      const current=state.works[work.workId],selected=current?.versions.find(item=>item.version===version.version);
      if(!selected||generationSourcePin(current,selected)!==expected.source||
        auth.caller&&current.grants[auth.caller.sessionId]?.revision!==expected.grantRevision)fail('EXECUTION_BINDING_CHANGED');
      authorize(current,auth);return selected;
    };
    // The durable intent is the allocation gate. A crash before onAllocated
    // may leave an empty unrecorded run; it never authorizes another allocation.
    await auth.store.update(auth.ownerKey,auth.check,async state=>{
      const selected=row(state);
      if(selected.generationSnapshot!==undefined)fail('GENERATION_SNAPSHOT_UNKNOWN');
      if(state.events[digest(input.eventId)]||selected.status==='COMPLETED')fail('GENERATION_SNAPSHOT_CHANGED');
      await expected.assertHistoryCurrent();await managed.assertCurrent();auth.check();
      selected.generationSnapshot=json(intent);
    });
    let ready,completion;
    try {
      const check=async()=>{
        auth.check();
        const state=await auth.store.read(auth.ownerKey,auth.check),selected=row(state);
        if(digest(selected.generationSnapshot??null)!==digest(intent))fail('GENERATION_SNAPSHOT_CHANGED');
      };
      const copied=await snapshotGenerationArtifacts({workspaceRoot:managed.workspaceRoot,sourceOutputDir:managed.sourceOutputDir,
        artifacts:intent.originalArtifacts,check,async onAllocated(run) {
          await auth.store.update(auth.ownerKey,auth.check,async state=>{
            const selected=row(state);
            if(digest(selected.generationSnapshot??null)!==digest(intent)||intent.run!==null)fail('GENERATION_SNAPSHOT_CHANGED');
            await expected.assertHistoryCurrent();auth.check();
            selected.generationSnapshot={...intent,run};
          });
          intent.run=run;
        }});
      ready={...intent,state:'ready',run:copied.run,files:copied.files};
      checkedGenerationSnapshot(work,{...version,generationSnapshot:ready});
      completion={...input,payload:{...input.payload,artifacts:snapshotArtifacts(ready,input.payload.artifacts,input.eventId,exec,value)}};
      await managed.assertCurrent();await expected.assertHistoryCurrent();auth.check();
      return await ingestCapturedExecution(completion,auth,{...expected,snapshot:ready});
    } catch(error) {
      // A thrown atomic write may already have committed. Confirm only this
      // exact completed event; otherwise retain a non-retryable unknown intent.
      try {
        const state=await auth.store.read(auth.ownerKey,auth.check),selected=row(state);
        if(ready&&completion&&selected.status==='COMPLETED'&&digest(selected.generationSnapshot??null)===digest(ready)&&
          state.events[digest(input.eventId)]?.digest===digest({...completion,at:null})) {
          await expected.assertHistoryCurrent();auth.check();
          return {workId:work.workId,version:version.version,status:'COMPLETED',replayed:true};
        }
        await auth.store.update(auth.ownerKey,auth.check,locked=>{
          const current=row(locked),snapshot=current.generationSnapshot;
          if(snapshot?.token===intent.token&&snapshot.sourcePin===intent.sourcePin&&snapshot.state==='intent')
            current.generationSnapshot={...snapshot,state:'unknown'};
        });
      } catch {}
      throw error;
    }
  }
  async function harvestAndIngestGeneration(work,version,exec,value,auth,at,expected) {
    authorize(work,auth);
    const snapshot=checkedGenerationSnapshot(work,version);
    if(snapshot&&snapshot.state!=='ready')fail('GENERATION_SNAPSHOT_UNKNOWN');
    const managed=await artifactAuthority(work,version,auth,expected?{copySource:true,readSession:expected.readSession}:undefined);
    const harvested=await harvestGenerationResult({pathPolicy,work:managed?{...work,cwd:managed.workspaceRoot}:work,version,exec,value,
      check:()=>{authorize(work,auth);managed?.check();}});
    await managed?.assertCurrent();auth.check();
    if(!harvested)return null;
    await expected?.assertHistoryCurrent();auth.check();
    const input={eventId:'tool-'+digest([work.task.sessionId,exec.callId,exec.name,value]),
      operationId:version.operationId,workId:work.workId,version:version.version,requestDigest:version.requestDigest,at,...harvested};
    if(snapshot&&harvested.kind==='media_completed')input.payload.artifacts=snapshotArtifacts(snapshot,input.payload.artifacts,input.eventId,exec,value);
    if(expected&&managed?.missingStopMarker) {
      if(harvested.kind!=='media_completed')fail('GENERATION_SOURCE_COPY_ONLY');
      return snapshotAndIngestGeneration(work,version,input,exec,value,managed,auth,expected);
    }
    return ingestCapturedExecution(input,auth,expected);
  }
  function matchGenerationCompletion(work,version,auth,loaded) {
    const header=loaded.header,events=loaded.events,inherited=loaded.inheritedEventCount;
    if(header.id!==work.task.sessionId||header.cwd!==work.cwd||!sameOwner(header.accountOwner,auth.captured.accountOwner)||
      !Array.isArray(events)||!Number.isSafeInteger(inherited)||inherited<0)fail('SOURCE_CHANGED');
    const own=events.filter(event=>Number.isSafeInteger(event.seq)&&event.seq>=inherited),matches=[];
    for(const event of own) {
      let exec,content;
      if(event.type==='tool/result') {
        const message=event.data?.message,callId=message?.source?.callId,block=message?.content?.[0];
        const call=own.findLast(item=>item.type==='tool/call'&&item.seq<event.seq&&item.data?.callId===callId);
        if(message?.source?.kind!=='tool'||!text(callId)||message.isError===true||event.data?.error!==undefined||
          call?.data?.name!=='ark_generation_complete'||event.data.turn!==call.data.turn||event.data.step!==call.data.step||
          event.sourceEventSeqs!==undefined&&(!Array.isArray(event.sourceEventSeqs)||event.sourceEventSeqs.length!==1||event.sourceEventSeqs[0]!==call.seq))continue;
        if(message.role==='tool') {
          if(message.toolCallId!==callId||message.isError!==false)continue;
          content=message.content;
        } else {
          if(message.role!=='user'||block?.type!=='tool-result'||block.toolCallId!==callId||block.isError===true)continue;
          content=block.content;
        }
        let args=call.data.arguments;
        if(typeof args==='string')try{args=JSON.parse(args);}catch{continue;}
        exec={name:call.data.name,callId,arguments:args};
      } else if(event.type==='tool/ptc-dispatch') {
        const data=event.data;
        if(data?.name!=='ark_generation_complete'||data.isError!==false||data.error!==undefined||!text(data.subCallId))continue;
        const start=own.findLast(item=>item.type==='tool/ptc-dispatch-start'&&item.seq<event.seq&&item.data?.subCallId===data.subCallId);
        const root=start&&own.findLast(item=>item.type==='tool/call'&&item.seq<start.seq&&item.data?.callId===data.rootCallId);
        if(!start||root?.data?.name!=='run_code'||start.data.name!==data.name||start.data.rootCallId!==data.rootCallId||
          start.data.parentCallId!==data.parentCallId||digest(start.data.arguments??null)!==digest(data.arguments??null))continue;
        exec={name:data.name,callId:data.subCallId,arguments:start.data.arguments};content=data.content;
      } else continue;
      let value;try{value=JSON.parse(content?.[0]?.type==='text'?content[0].text:'');}catch{continue;}
      if(!object(exec.arguments)||!['ark-generation-completion.v1','ark-generation-completion.v2'].includes(value?.schema_version)||value.provider!=='volcengine-ark'||
        value.state!=='SUCCEEDED'||value.job_id!==work.task.taskId||version.preparation?.task_id!==value.job_id||
        version.preparation.version!=='V'+version.version||!HASH.test(value.video?.sha256??'')||!Number.isFinite(event.time))continue;
      const pin=digest({exec,value});
      if(!matches.some(item=>item.pin===pin))matches.push({exec,value,event,pin});
    }
    if(!matches.length)return null;
    if(matches.length!==1)fail('GENERATION_RECOVERY_AMBIGUOUS');
    const match=matches[0],prefix=digest({header,inherited,events:events.filter(event=>event.seq<=match.event.seq)});
    return {match,prefix};
  }
  // Exact persisted completion only; opening another version or listing cards cannot register it.
  async function recoverGenerationResult(work,version,auth) {
    if(work.legacy||version.kind!=='generate'||version.status==='COMPLETED'||!version.preparation||typeof readRecoverySession!=='function')return null;
    const source=generationSourcePin(work,version),access=makeAccess(auth,work,version,{artifacts:false});
    const sourceSession=auth.session(work.task.sessionId);
    const check=()=>{access.check();if(auth.session(work.task.sessionId).cwd!==work.cwd||sourceSession.cwd!==work.cwd)fail('WORKSPACE_CHANGED');};
    const current=await access.assertCurrent();check();
    const currentVersion=current?.versions.find(item=>item.version===version.version);
    if(!currentVersion||generationSourcePin(current,currentVersion)!==source)fail('EXECUTION_BINDING_CHANGED');
    const loaded=await readRecoverySession(work.task.sessionId,{signal:auth.signal,check});check();
    const evidence=matchGenerationCompletion(work,version,auth,loaded);
    if(!evidence)return null;
    const {match,prefix}=evidence;
    const historyCheck=()=>{check();void loaded.header;};
    const retained={...auth,check:historyCheck};
    const expected={source,resultSeq:match.event.seq,grantRevision:auth.caller?work.grants[auth.caller.sessionId]?.revision:null,
      async readSession() {
        const current=await readRecoverySession(work.task.sessionId,{signal:auth.signal,check:historyCheck});historyCheck();
        return {session:current.header,events:current.events,inheritedEventCount:current.inheritedEventCount};
      },
      async assertHistoryCurrent() {
        historyCheck();
        const latest=await readRecoverySession(work.task.sessionId,{signal:auth.signal,check:historyCheck});
        historyCheck();
        if(digest({header:latest.header,inherited:latest.inheritedEventCount,events:latest.events.filter(event=>event.seq<=match.event.seq)})!==prefix)fail('SOURCE_CHANGED');
        historyCheck();
      }};
    await harvestAndIngestGeneration(work,version,match.exec,match.value,retained,new Date(match.event.time).toISOString(),expected);
    const refreshed=await access.assertCurrent();historyCheck();
    const selected=refreshed?.versions.find(item=>item.version===version.version);
    if(!selected||generationSourcePin(refreshed,selected)!==source)fail('EXECUTION_BINDING_CHANGED');
    return refreshed;
  }
  async function observeToolResult(session,exec,value) {
    const auth=capture({sessionId:session.id},undefined,exec?.name?.startsWith('ark_generation_'));
    let observed;
    const at=new Date(now()).toISOString();
    const request=exec.arguments?.request;
    if(exec.name==='video_settings_render'||exec.name==='video_cards'&&['repair','reviseSubtitle'].includes(request?.action)) {
      const operationId=request?.operationId??exec.callId;
      if(!text(operationId))return null;
      const current=await auth.store.read(auth.ownerKey,auth.check),operation=current.operations[digest(operationId)];
      // A controlled error before reservation has no content version to present.
      if(!operation)return null;
      const work=current.works[operation.workId],version=work?.versions.find(v=>v.version===operation.version);
      if(!version||work.legacy||version.operationId!==operationId||!['make','repair'].includes(version.kind))fail('RESERVATION_MISMATCH');
      authorize(work,auth);
      if(exec.name==='video_settings_render'?!sameTask(request?.task??{},work.task)
        :request.workId!==work.workId||request.version!==version.baseVersion||version.kind!=='repair')fail('RESERVATION_MISMATCH');
      observed={workId:work.workId,version:version.version};
      await queueDeliveryTrigger(auth,{kind:'RENDER_ENDED',taskId:work.task.taskId,sessionId:work.task.sessionId,workId:work.workId,version:version.version});
    }
    if(['platform_publish_direct','platform_publish_resume_compose','platform_publish_status_read'].includes(exec.name)) {
      const current=await auth.store.read(auth.ownerKey,auth.check);
      const works=Object.values(current.works).filter(work=>work.task.sessionId===session.id);
      const observations=await harvestPublicationResults({pathPolicy,publishReceiptRoot,works,value,check:auth.check});
      if(observations.some(other=>other.workId!==observations[0].workId||other.version!==observations[0].version))fail('PUBLICATION_BINDING_AMBIGUOUS');
      for(const observation of observations) {
        const {payload,observedAt,sourceReceiptSha256,...identity}=observation;
        await ingestExecution({...identity,eventId:'publication-'+digest([session.id,sourceReceiptSha256??exec.callId,payload]),kind:'publishing_observed',
          at:observedAt??at,payload},auth.caller);
        auth.check();
        const work=current.works[observation.workId];
        observed={workId:work.workId,version:observation.version};
      }
    }
    if(['ark_generation_execute','ark_generation_complete'].includes(exec.name)) {
      const current=await auth.store.read(auth.ownerKey,auth.check);
      const work=Object.values(current.works).find(w=>sameTask(w.task,{sessionId:session.id,taskId:value?.job_id}));
      const versions=work?.versions.filter(v=>v.kind==='generate'&&v.preparation?.task_id===value?.job_id&&v.preparation.version==='V'+v.version)??[];
      for(const version of versions) {
        authorize(work,auth);
        if(!await harvestAndIngestGeneration(work,version,exec,value,auth,at))continue;
        auth.check();observed={workId:work.workId,version:version.version};break;
      }
    }
    return observed?resolveToolResult(observed.workId,observed.version,auth.caller,value):null;
  }
  async function linkPresentation(session,record,exec) {
    const auth=capture({sessionId:session.id});
    return auth.store.update(auth.ownerKey,auth.check,state=>{
      if(!validDeliveryProjectionRecord(record)||!text(exec.name)||!text(exec.callId))fail('RECORD_INVALID');
      const request=exec.arguments?.request,operationId=request?.operationId??exec.callId;
      const operation=text(operationId)?state.operations[digest(operationId)]:undefined;
      const formal=exec.name==='host_generation_postprocess'||exec.name==='video_settings_render'||exec.name==='video_cards'&&['repair','reviseSubtitle'].includes(request?.action);
      if(formal&&!operation)return record;
      const work=formal?state.works[operation.workId]:record.work_ref?state.works[record.work_ref.workId]:
        Object.values(state.works).find(w=>sameTask(w.task,{sessionId:session.id,taskId:record.task_id}));
      if(!work||work.legacy)return record;
      authorize(work,auth);
      if(work.task.taskId!==record.task_id)fail('RECORD_INVALID');
      const number=formal?operation.version:record.work_ref?.version??(operation?.workId===work.workId?operation.version:undefined)??record.production?.render?.version;
      const version=work.versions.find(v=>v.version===number);
      if(!version)return record;
      if(formal&&(version.operationId!==operationId||record.work_ref&&(record.work_ref.workId!==work.workId
        ||record.work_ref.version!==version.version||record.work_ref.operationId!==version.operationId)))fail('RESERVATION_MISMATCH');
      if(formal&&(['video_settings_render','host_generation_postprocess'].includes(exec.name)?!sameTask(request?.task??{},work.task)
        :request.workId!==work.workId||request.version!==version.baseVersion||version.kind!=='repair'))fail('RESERVATION_MISMATCH');
      const linked={...record,work_ref:{workId:work.workId,displayId:work.displayId,version:version.version,operationId:version.operationId}};
      const saved=tokenless(linked),stable=structuredClone(saved);
      delete stable.seq;
      if(stable.production)delete stable.production.observed_at;
      const eventKey=digest('presentation-'+digest([session.id,exec.name,exec.callId])),eventDigest=digest(stable),previous=state.events[eventKey];
      if(previous) {
        if(previous.workId!==work.workId||previous.version!==version.version||previous.digest!==eventDigest)fail('EVENT_CONFLICT');
        if(linked.production&&previous.at)linked.production={...linked.production,observed_at:previous.at};
        return linked;
      }
      // Presentation attaches evidence to the already committed execution. It never allocates or changes status.
      const older=Number.isSafeInteger(saved.seq)&&Number.isSafeInteger(version.record?.seq)?saved.seq<version.record.seq:
        Date.parse(saved.production?.observed_at)<Date.parse(version.record?.production?.observed_at);
      if(!older)version.record=saved;
      state.events[eventKey]={workId:work.workId,version:version.version,digest:eventDigest,
        ...(saved.production?.observed_at?{at:saved.production.observed_at}:{})};
      work.updatedAt=new Date(now()).toISOString();
      return linked;
    });
  }
  // Resolve a prior work by exact ID or display number within the same member
  // and source session. No task switch, execution grant or refresh is returned.
  async function readHistoricalPublication(id,number,caller,signal) {
    const auth=capture(caller,signal);
    const state=await auth.store.readAuthority(auth.ownerKey,auth.check);
    const matches=Object.values(state.works).filter(work=>!work.legacy&&work.task.sessionId===caller.sessionId&&
      (work.workId===id||work.displayId===id));
    if(matches.length!==1)return null;
    const [work]=matches,selected=work.versions.find(v=>v.version===number),receipt=selected?.receipt;
    if(receipt?.work_id!==work.workId||receipt.display_id!==work.displayId||receipt.session_id!==caller.sessionId||
      receipt.task_id!==work.task.taskId||receipt.version!==number||receipt.operation_id!==selected.operationId||
      !receipt.output_root||!receipt.manifest_path)return null;
    authorize(work,auth);
    const version=await withOriginalManagementReads(work,selected,auth);
    await makeAccess(auth,work,selected,{artifacts:false,metadataOnly:true,publicationHistory:true}).assertCurrent();
    return {workId:work.workId,displayId:work.displayId,taskId:work.task.taskId,latestVersion:work.versions.at(-1).version,
      manifestPath:join(receipt.output_root,receipt.manifest_path),publicationStates:publicationRows(work,version)};
  }
  // This metadata check reads the owned ledger and the exact original receipts.
  // The media preview and the current platform session are independent of these pins.
  async function userObservationOperation(state, workId, number, rootIntentId, auth, check) {
    const work = state.works[workId];
    if (!work || work.legacy || work.task.sessionId !== auth.caller.sessionId) fail('OBSERVATION_WORK_NOT_OWNED', 403);
    authorize(work, auth);
    const version = work.versions.find(row => row.version === number);
    const render = version?.receipt;
    const bindings = version?.identities?.publications?.filter(pin => pin.rootIntentId === rootIntentId);
    if (!publishReceiptRoot || !bindings?.length || version.status !== 'COMPLETED' ||
        render?.work_id !== workId || render.session_id !== work.task.sessionId ||
        render.task_id !== work.task.taskId || render.version !== number || render.operation_id !== version.operationId)
      fail('OBSERVATION_ORIGINAL_OPERATION_MISMATCH');
    const {value: aggregate} = await readPublicationReceipt(publishReceiptRoot, 'publish-task-results', rootIntentId, check);
    const intents = [];
    for (const binding of bindings) {
      const {platform, intentId, originalReceiptSha256, packageId, manifestSha256, videoSha256} = binding;
      const slot = aggregate.child_intents?.[platform];
      if (intents.some(row => row.platform === platform) || aggregate.schema_version !== 'baishang-publish-task-result.v1' ||
          aggregate.intent_id !== rootIntentId || slot?.intent_id !== intentId ||
          aggregate.package_id !== packageId || aggregate.manifest_sha256 !== manifestSha256 ||
          aggregate.source_video_sha256 !== videoSha256 || binding.workId !== workId ||
          binding.taskId !== work.task.taskId || binding.version !== number || render.manifest_sha256 !== manifestSha256 ||
          !version.artifacts.some(artifact => artifact.kind === 'video' && artifact.sha256 === videoSha256))
        fail('OBSERVATION_ORIGINAL_OPERATION_MISMATCH');
      const {value: original, sha256} = await readPublicationReceipt(publishReceiptRoot, 'direct-human-receipts', intentId, check);
      const child = original.task_child;
      if (sha256 !== originalReceiptSha256 || original.schema_version !== 'baishang-direct-human-publish-receipt.v3' ||
          original.intent_id !== intentId || original.requested_platforms?.length !== 1 || original.requested_platforms[0] !== platform ||
          child?.root_id !== rootIntentId || child.intent_id !== intentId || child.platform !== platform ||
          child.attempt !== slot.attempt || child.input_digest !== slot.input_digest ||
          ['package_id', 'manifest_path', 'manifest_sha256', 'source_video_sha256']
            .some(field => original[field] !== aggregate[field] || child[field] !== aggregate[field]))
        fail('OBSERVATION_ORIGINAL_OPERATION_MISMATCH');
      intents.push({platform, rootIntentId, childIntentId: intentId, originalReceiptSha256,
        workId, version: number, sessionId: work.task.sessionId, taskId: work.task.taskId});
    }
    check();
    return {work, version, intents};
  }
  async function getUserObservationOperation(workId, number, rootIntentId, caller, signal) {
    if (!observationId(workId) || !Number.isSafeInteger(number) || number < 1 ||
        typeof rootIntentId !== 'string' || !HASH.test(rootIntentId)) fail('OBSERVATION_INPUT_INVALID', 400);
    const auth = capture(caller, signal);
    const state = await auth.store.readAuthority(auth.ownerKey, auth.check);
    const matches = Object.values(state.works).filter(work => work.task.sessionId === caller.sessionId &&
      (work.workId === workId || work.displayId === workId));
    if (matches.length !== 1) fail('OBSERVATION_WORK_NOT_OWNED', 403);
    const {work, version, intents} = await userObservationOperation(state, matches[0].workId, number, rootIntentId, auth, auth.check);
    const copies = version.snapshot?.content?.platformCopy;
    const platformCopy = Object.fromEntries(intents.flatMap(({platform}) => {
      const copy = copies?.[platform];
      return typeof copy?.title === 'string' && typeof copy.description === 'string'
        ? [[platform, {title: copy.title, description: copy.description}]] : [];
    }));
    return {workId: work.workId, version: number, title: summary(work, true, version).title, sessionId: work.task.sessionId,
      taskId: work.task.taskId, memberId: auth.captured.accountOwner.memberId, intents, platformCopy};
  }
  async function registerUserObservations(input, caller, signal, assertCurrent) {
    if (!Array.isArray(input) || input.length < 1 || input.length > 3 || typeof assertCurrent !== 'function')
      fail('OBSERVATION_INPUT_INVALID', 400);
    const records = json(input, 16 * 1024);
    const [first] = records;
    if (!observationId(first?.work_id) || !Number.isSafeInteger(first.version) || first.version < 1 ||
        typeof first.root_intent_id !== 'string' || !HASH.test(first.root_intent_id)) fail('OBSERVATION_INPUT_INVALID', 400);
    const auth = capture(caller, signal);
    const check = () => { auth.check(); assertCurrent(); auth.check(); };
    const result = await auth.store.update(auth.ownerKey, check, async state => {
      const {work, version} = await userObservationOperation(state, first.work_id, first.version, first.root_intent_id, auth, check);
      const memberId = auth.captured.accountOwner.memberId;
      if (!records.every(row => observationFits(row, work, version, memberId) &&
          row.root_intent_id === first.root_intent_id && row.evidence_message_id === first.evidence_message_id &&
          row.confirmation_message_id === first.confirmation_message_id && row.confirmation_form_id === first.confirmation_form_id) ||
          new Set(records.map(row => row.platform)).size !== records.length ||
          new Set(records.map(row => row.attachment_sha256)).size !== records.length)
        fail('OBSERVATION_RECORD_INVALID', 400);
      const saved = version.userObservations ?? [];
      const confirmed = records.map(row => saved.find(existing => existing.idempotency_key === row.idempotency_key) ?? row);
      const added = confirmed.filter(row => !saved.includes(row));
      if (confirmed.some((row, index) => row.attachment_sha256 !== records[index].attachment_sha256 ||
          row.shown_at !== records[index].shown_at)) fail('OBSERVATION_CONFLICT');
      if (added.length) version.userObservations = [...saved, ...added];
      return {registered: added.length, records: confirmed.map(row => ({...row}))};
    });
    check();
    if (result.registered) for (const notify of listeners) notify();
    return result;
  }
  async function getBoundExecution(workId,version,caller,signal) {
    const selector=object(workId)?json(workId):null;
    if(selector) {
      shape(selector,['sessionId','taskId']);
      if(!text(selector.sessionId)||!text(selector.taskId)||caller?.sessionId!==selector.sessionId)fail('INVALID_REQUEST',400);
    } else if(!text(workId))fail('INVALID_REQUEST',400);
    if(!Number.isSafeInteger(version)||version<1)fail('INVALID_REQUEST',400);
    let auth=capture(undefined,signal,true);const state=await auth.store.readAuthority(auth.ownerKey,auth.check);
    let work;
    if(selector) {
      const candidates=Object.values(state.works).filter(item=>sameTask(item.task,selector));
      if(candidates.length>1)fail('EXECUTION_BINDING_AMBIGUOUS');
      if(!candidates.length)return null;
      work=candidates[0];
    } else work=state.works[workId];
    if(!work)fail('WORK_NOT_FOUND',404);
    const selected=work.versions.find(v=>v.version===version);
    if(!selected)fail('VERSION_NOT_FOUND',404);
    if(selected.kind!=='generate'){auth=capture(caller,signal);authorize(work,auth);}
    const boundView=async()=>{
      const version=caller?.sessionId===work.task.sessionId?await withOriginalManagementReads(work,selected,auth):selected;
      if(version!==selected)await makeAccess(auth,work,selected,{artifacts:false,metadataOnly:true,publicationHistory:true}).assertCurrent();
      auth.check();return privateBound(work,version);
    };
    if(selected.kind!=='generate'&&!selector)return boundView();
    const access=makeAccess(auth,work,selected,{artifacts:false,
      generationContinuation:selected.kind==='generate'&&Boolean(selected.preparationBinding?.durableJobId||selected.executionBinding)});
    const fingerprint=(current,entry)=>digest({task:current.task,cwd:current.cwd,version:entry.version,kind:entry.kind,operationId:entry.operationId,
      reservationId:entry.reservationId,requestDigest:entry.requestDigest,preparation:entry.preparation??null,preparationBinding:entry.preparationBinding??null,postprocessRecovery:entry.postprocessRecovery??null});
    const original=fingerprint(work,selected);
    const originalLegacyBinding=!selected.preparationBinding?.durableJobId&&selected.executionBinding?digest(selected.executionBinding):null;
    const authority={
      check() {access.check();if(selected.kind!=='generate'&&auth.session(selector.sessionId).cwd!==executionWorkspace(work,selected))fail('WORKSPACE_CHANGED',403);},
      async assertCurrent() {
        authority.check();
        const current=await access.assertCurrent(),entry=current?.versions.find(value=>value.version===version);
        if(!current||!entry||fingerprint(current,entry)!==original||
          originalLegacyBinding!==null&&digest(entry.executionBinding??null)!==originalLegacyBinding)fail('EXECUTION_BINDING_CHANGED');
        authority.check();
      }
    };
    await authority.assertCurrent();
    const view=await boundView();await authority.assertCurrent();return {...view,authority};
  }
  async function resolveToolResult(workId,version,caller,value) {
    const auth=capture(caller),state=await auth.store.read(auth.ownerKey,auth.check),work=state.works[workId];
    const selected=work?.versions.find(v=>v.version===version);
    if(!selected)fail('VERSION_NOT_FOUND',404);
    authorize(work,auth);
    if(value?.schema_version==='baishang-video-settings-render.v1'&&(!selected.receipt||!sameIdentity(selected.receipt,value)))fail('RECEIPT_MISMATCH');
    const access=makeAccess(auth,work,selected,{readOnlySource:true});await access.assertCurrent();
    let deliveryValue;
    const snapshot=checkedGenerationSnapshot(work,selected);
    if(snapshot) {
      if(snapshot.state!=='ready'||selected.status!=='COMPLETED'||!['ark-generation-completion.v1','ark-generation-completion.v2'].includes(value?.schema_version)||
        snapshot.source.valueDigest!==digest(value)||snapshot.source.eventId!=='tool-'+digest([work.task.sessionId,snapshot.source.callId,'ark_generation_complete',value]))
        fail('GENERATION_SNAPSHOT_CHANGED');
      deliveryValue=structuredClone(value);
      for(const key of ['video','last_frame'])if(value[key]) {
        const file=snapshot.files.find(item=>item.sourcePath===value[key].path&&item.sha256===value[key].sha256);
        if(!file)fail('GENERATION_SNAPSHOT_CHANGED');
        deliveryValue[key].path=file.path;
      }
    }
    return {task:structuredClone(work.task),cwd:access.workspaceRoot??work.cwd,access,versionStatus:selected.status,
      ...(deliveryValue?{deliveryValue}:{}),
      work_ref:{workId:work.workId,displayId:work.displayId,version:selected.version,operationId:selected.operationId}};
  }

  async function refreshTechnicalQc({task,workId,version,operationId},caller,signal) {
    const auth=capture(caller,signal), measure=auth.bindings.measureTechnicalQc;
    if(typeof measure!=='function')return null;
    const state=await auth.store.read(auth.ownerKey,auth.check),work=state.works[workId],selected=work?.versions.at(-1);
    if(!work||work.legacy||!sameTask(work.task,task)||selected?.version!==version||
      selected.operationId!==operationId||selected.status!=='COMPLETED')return null;
    authorize(work,auth);
    const receipt=selected.receipt,originalQc=receipt?.facts?.measurements?.renderer?.technicalQc;
    if(!['NOT_RUN','UNKNOWN'].includes(originalQc?.state))return null;
    const originalReceiptSha256=digest(receipt);
    const existing=selected.technicalQcObservations?.at(-1);
    if(existing?.originalReceiptSha256===originalReceiptSha256&&existing.measurement.state==='MEASURED')
      return structuredClone(existing.measurement);
    const key=digest([auth.ownerKey,workId,version,operationId]);
    if(activeTechnicalQc.has(key))return null;
    activeTechnicalQc.add(key);
    try{
      const playback=selectPlaybackArtifact({...selected,record:null});
      const access=makeAccess(auth,work,selected,{readOnlySource:true});
      await access.assertCurrent();
      const file=await verifyArtifact(work,playback,auth,selected,access.workspaceRoot??work.cwd,undefined,undefined,true);
      const source={path:await realpath(resolve(access.workspaceRoot??work.cwd,file.path)),sha256:file.sha256};
      const durationSeconds=receipt.editing?.after?.durationSeconds,loudness=receipt.editing?.settings?.audio?.loudness;
      fact(Number.isFinite(durationSeconds)&&durationSeconds>0&&Number.isFinite(loudness?.integratedLufs));
      const assertCurrent=async()=>{await access.assertCurrent();access.assertFiles([file]);};
      await assertCurrent();
      const measurement=json(await measure.call(auth.bindings,{source,durationSeconds,loudness},auth.captured,{signal,assertCurrent}));
      await assertCurrent();
      fact(measurement.schemaVersion===1&&(measurement.state==='NOT_RUN'&&text(measurement._reason,200)||
        measurement.state==='MEASURED'&&measurement.videoSha256===source.sha256&&
        measurement.durationSeconds===Math.round(durationSeconds*1000000)/1000000&&
        measurement.loudness?.targetLufs===loudness.integratedLufs));
      return await auth.store.update(auth.ownerKey,auth.check,current=>{
        const currentWork=current.works[workId],currentVersion=currentWork?.versions.at(-1);
        if(currentVersion?.version!==version||currentVersion.operationId!==operationId||currentVersion.status!=='COMPLETED'||
          currentVersion.requestDigest!==selected.requestDigest||digest(currentVersion.receipt??null)!==originalReceiptSha256)fail('EXECUTION_BINDING_CHANGED');
        authorize(currentWork,auth);access.assertFiles([file]);
        const observations=currentVersion.technicalQcObservations??=[];
        if(observations.at(-1)?.measurement.state==='MEASURED')return structuredClone(observations.at(-1).measurement);
        if(!sameIdentity(observations.at(-1)?.measurement??null,measurement))
          observations.push({originalReceiptSha256,mediaSha256:source.sha256,at:new Date(now()).toISOString(),measurement});
        return structuredClone(measurement);
      });
    }finally{activeTechnicalQc.delete(key);}
  }
  // The fixed Host consumer obtains a ledger capability; no fake tool event is
  // inserted into the conversation. The original session must already be live.
  async function readGenerationSelection(managed,work,version,auth,expected) {
    const service=getPostprocessService?.(),key=serviceIdentity(service);
    if(typeof service?.inspect!=='function')fail('POSTPROCESS_RETRY_UNAVAILABLE');
    const check=async()=>{auth.check();await managed.assertCurrent();await auth.assertPostprocessHuman?.();auth.check();
      if(serviceIdentity(getPostprocessService?.())!==key)fail('POSTPROCESS_SERVICE_CHANGED');};
    await check();
    const response=await service.inspect({ownerEpoch:auth.ownerEpoch,task:work.task,operationId:expected.operationId},{signal:auth.signal,assertCurrent:check});
    await check();
    if(response?.ok===false&&response.error?.code)fail(response.error.code);
    const prep=response?.preparation,selection=response?.selection;
    if(response?.ok!==true||!selection||!prep||prep.cancelled===true||prep.processSettled!==true||prep.render
      ||!['TRANSCRIBED_NOT_QC','FAILED'].includes(prep.status)||digest(prep.task)!==digest(work.task)
      ||prep.operationId!==expected.operationId||prep.attemptId!==expected.attemptId
      ||digest(selection.task)!==digest(work.task)||selection.operationId!==expected.operationId||selection.attemptId!==expected.attemptId
      ||expected.sourceSha256!==managed.receipt.value.video.sha256||selection.request?.source?.sha256!==expected.sourceSha256
      ||digest(selection.request)!==expected.requestDigest)fail('SELECTION_PREPARATION_CHANGED');
    return {ok:true,action:'selectionPrepared',selection};
  }
  async function presentRegisteredGeneration(managed,work,version,auth,retryPostprocess=false,selectionRequest,restoreCoverFrameAdmission=false) {
    if(typeof onGenerationDelivered!=='function')fail('GENERATION_DELIVERY_UNAVAILABLE');
    managed.assertWork(work,version);
    if(version.status!=='COMPLETED'||digest(version.durableGeneration)!==digest(managed.binding))
      fail('GENERATION_REGISTRATION_UNVERIFIED');
    const assertCurrent=async()=>{auth.check();await managed.assertCurrent();await auth.assertPostprocessHuman?.();auth.check();};
    await assertCurrent();
    const result=await resolveToolResult(work.workId,version.version,{sessionId:work.task.sessionId},managed.receipt.value);
    await assertCurrent();
    const delivered=await onGenerationDelivered({durableJobId:managed.record.durableJobId,originalOperationId:version.operationId,
      work:result,value:structuredClone(managed.receipt.value),signal:auth.signal,assertCurrent,retryPostprocess,...(restoreCoverFrameAdmission?{restoreCoverFrameAdmission:true}:{}),...(selectionRequest?{selectionRequest}:{})});
    await assertCurrent();
    if(delivered?.ok===true&&delivered.action==='selectionPrepared') {
      if(selectionRequest)fail('SELECTION_RENDER_UNVERIFIED');
      const context=delivered.selection,sourcePin=generationSourcePin(work,version);
      const selection={operationId:context.operationId,attemptId:context.attemptId,sourceSha256:context.request.source.sha256,requestDigest:digest(context.request),planDigest:null};
      const read=await readGenerationSelection(managed,work,version,auth,selection);
      await auth.store.update(auth.ownerKey,auth.check,current=>{
        const live=current.works[work.workId],selected=live?.versions.find(v=>v.version===version.version);
        if(!selected||generationSourcePin(live,selected)!==sourcePin)fail('EXECUTION_BINDING_CHANGED');
        authorize(live,auth);managed.assertWork(live,selected);
        const claim=selected.postprocessRecovery;
        if(claim&&(claim.state!=='RUNNING'||claim.selection||claim.sourcePin!==sourcePin))fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
        selected.postprocessRecovery={...(claim??{attempt:1,sourcePin,startedAt:new Date(now()).toISOString(),code:null,resultVersion:null}),state:'WAITING_SELECTION',selection};
      });
      return read;
    }
    return delivered;
  }
  // One explicit local recovery uses the original delivered source. The durable
  // claim survives a double click or process exit; it never dispatches Create.
  async function resumeGenerationPostprocess(workId,number,caller,signal,selectionPlan,humanSource,coverFrame) {
    const key=canonical([workId,number]);
    if(activeGenerationPostprocess.has(key))fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
    activeGenerationPostprocess.add(key);
    try{return await continueGenerationPostprocess(workId,number,caller,signal,selectionPlan,humanSource,coverFrame);}
    finally{activeGenerationPostprocess.delete(key);}
  }
  async function continueGenerationPostprocess(workId,number,caller,signal,selectionPlan,humanSource,coverFrame) {
    const auth=capture(caller,signal,true),state=await auth.store.read(auth.ownerKey,auth.check);
    const work=state.works[workId],version=work?.versions.find(v=>v.version===number);
    if(!version||version.kind!=='generate'||version.status!=='COMPLETED'||!version.preparationBinding?.durableJobId)fail('GENERATION_POSTPROCESS_UNAVAILABLE');
    authorize(work,auth);
    let managed=await captureDurableDelivery(version.preparationBinding.durableJobId,auth);
    const originalCheck=auth.check;auth.check=()=>{originalCheck();managed.check();};
    durableAuthorities.set(auth,managed);managed.assertWork(work,version);
    await managed.assertCurrent();auth.check();
    const sourcePin=generationSourcePin(work,version);
    const restoreFrame=coverFrame!==undefined&&recoverableSourceFrame(work,version,state);
    if(restoreFrame&&version.preparation.job_digest!==managed.record.jobDigest)fail('EXECUTION_BINDING_CHANGED');
    if(coverFrame!==undefined) {
      const claim=version.postprocessRecovery;
      if(caller||!postprocessFailed(version)||selectionPlan||humanSource)fail('COVER_FRAME_UNAVAILABLE');
      if(claim&&((claim.state!=='RUNNING'&&!restoreFrame)||digest(coverFrame)!==digest(claim.coverFrame??null)))fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
      const plan=await auth.bindings.prepareGenerationPostprocess(version.preparationBinding.durableJobId,
        {sessionId:work.task.sessionId,signal,coverFrame});
      auth.check();await managed.assertCurrent();auth.check();
      if(plan.workId!==workId||plan.sourceVersion!==number||plan.request?.selectionGoal||
        plan.request?.source?.sha256!==coverFrame.sha256||plan.request.source.frameSeconds!==coverFrame.seconds)fail('COVER_FRAME_UNAVAILABLE');
    }
    const followup=humanSource||version.postprocessRecovery?.humanSource?structuredClone(humanSource??version.postprocessRecovery.humanSource):undefined;
    if(humanSource&&version.postprocessRecovery&&digest(followup)!==digest(version.postprocessRecovery.humanSource??null))
      fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
    if(followup){
      const prepare=auth.bindings?.prepareGenerationPostprocess,reader=auth.bindings?.readDisplayHumanSource;
      if(typeof prepare!=='function'||typeof reader!=='function')fail('GENERATION_POSTPROCESS_UNAVAILABLE');
      const plan=await prepare.call(auth.bindings,version.preparationBinding.durableJobId,
        {sessionId:work.task.sessionId,signal,humanSource:followup});
      auth.check();await managed.assertCurrent();auth.check();
      if(plan.workId!==workId||plan.sourceVersion!==number||digest(plan.humanSource??null)!==digest(followup)||!plan.request)
        fail('DISPLAY_HUMAN_SOURCE_CHANGED');
      auth.assertPostprocessHuman=async()=>{
        const current=async()=>{auth.check();await managed.assertCurrent();auth.check();
          if(auth.bindings.prepareGenerationPostprocess!==prepare||auth.bindings.readDisplayHumanSource!==reader)fail('SOURCE_SERVICE_CHANGED');};
        await current();await reader.call(auth.bindings,followup,auth.captured,{signal,assertCurrent:current});await current();
      };
      await auth.assertPostprocessHuman();
    }
    const failedRegistration=version.postprocessRecovery?.state==='FAILED'&&version.postprocessRecovery.code==='SELECTION_PREPARATION_CHANGED'
      &&!version.postprocessRecovery.selection&&version.postprocessRecovery.sourcePin===sourcePin;
    // A delivered source whose postprocess never started has no claim and no Host preparation. A later explicit
    // instruction starts it once, under the same durable claim as a recovery; without one, only an existing Host
    // preparation can be adopted.
    const unstarted=!postprocessFailed(version)&&!version.postprocessRecovery;
    // "Never started" is read from this ledger, not inferred: no claim on the source version, no later version of the
    // work, and neither a preparation nor a reserved operation under either postprocess identity of this job.
    const postprocessId='generation-postprocess-'+digest([managed.record.durableJobId,managed.record.jobDigest]);
    const firstStart=Boolean(unstarted&&followup&&selectionPlan===undefined&&!work.versions.some(other=>other.version>number)
      &&[postprocessId,postprocessId+'-recovery-1'].every(id=>!state.preparations?.[digest(id)]&&!state.operations?.[digest(id)]));
    if((unstarted||failedRegistration)&&!firstStart) {
      if(selectionPlan!==undefined||followup)fail('SELECTION_PREPARATION_CHANGED');
      // A Host that already obtained a real preparation can adopt that exact
      // waiting state. No missing-row inference and no new renderer dispatch.
      const operationId='generation-postprocess-'+digest([managed.record.durableJobId,managed.record.jobDigest])+(failedRegistration?'-recovery-1':'');
      const record=state.preparations?.[digest(operationId)],priorClaim=structuredClone(version.postprocessRecovery??null);
      if(!record||digest(record.task)!==digest(work.task)||record.cancelled||record.render)fail('GENERATION_POSTPROCESS_UNAVAILABLE');
      if(failedRegistration){const attempt=record.attempts.at(-1);
        if(attempt?.attemptId!==record.currentAttemptId||attempt.hostAdopted||record.selectionPlan
          ||attempt.errorCode!=='ASR_EMPTY_RESULT'||attempt.result?.emptyResult!==true||attempt.result.processSettled!==true)fail('SELECTION_PREPARATION_CHANGED');}
      const selection={operationId,attemptId:record.currentAttemptId,sourceSha256:record.selection.request.source?.sha256,
        requestDigest:digest(record.selection.request),planDigest:null};
      const read=await readGenerationSelection(managed,work,version,auth,selection);
      await auth.store.update(auth.ownerKey,auth.check,current=>{
        const live=current.works[workId],selected=live?.versions.find(v=>v.version===number);
        if(!selected||generationSourcePin(live,selected)!==sourcePin||digest(selected.postprocessRecovery??null)!==digest(priorClaim)
          ||digest(current.preparations?.[digest(operationId)]??null)!==digest(record))fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
        authorize(live,auth);managed.assertWork(live,selected);
        selected.postprocessRecovery={...(priorClaim??{attempt:1,sourcePin,startedAt:new Date(now()).toISOString(),resultVersion:null}),code:null,state:'WAITING_SELECTION',selection};
      });
      return read;
    }
    const claim=version.postprocessRecovery;
    const clockRejected=claim?.state==='FAILED'&&claim.code==='INVALID_RENDER_FACTS'
      &&claim.rejectedSelection?.code==='AUTHORED_SELECTION_MUST_PRESERVE_SOURCE';
    const adoptedRejected=claim?.state==='FAILED'&&['INVALID_STYLE','TASK_EXECUTION_UNTRUSTED','SOURCE_SERVICE_CHANGED','VIDEO_SETTINGS_FAILED'].includes(claim.code)
      &&claim.rejectedSelection?.code==='AUTHORED_SELECTION_MUST_PRESERVE_SOURCE';
    const visualRejected=claim?.state==='FAILED'&&['SELECTION_VISUAL_RENDER_UNAVAILABLE','SELECTION_PREPARATION_UNAVAILABLE','INVALID_RENDER_FACTS'].includes(claim.code)
      &&claim.resultVersion===null&&HASH.test(claim.selection?.planDigest??'')&&!claim.rejectedSelection;
    // A plan refused for its missing cover title rendered nothing: the same claim takes one different, completed plan.
    const coverRejected=claim?.state==='FAILED'&&claim.code==='COVER_TITLE_REQUIRED'&&claim.resultVersion===null&&!claim.rejectedSelection;
    const correcting=claim?.state==='FAILED'&&claim.selection?.planDigest
      &&(visualRejected||coverRejected||claim.code==='AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'&&!claim.rejectedSelection||clockRejected||adoptedRejected);
    const waiting=claim?.state==='WAITING_SELECTION'||correcting?claim:undefined;
    let selectionRequest;
    if(waiting) {
      if(waiting.sourcePin!==sourcePin)fail('EXECUTION_BINDING_CHANGED');
      if(visualRejected){
        const record=state.preparations?.[digest(waiting.selection.operationId)];
        if(!record||record.currentAttemptId!==waiting.selection.attemptId||record.cancelled||record.render||record.selectionPlan
          ||record.attempts.at(-1)?.hostAdopted||state.operations[digest(record.operationId)]
          ||digest(record.selection.request)!==waiting.selection.requestDigest)fail('SELECTION_PREPARATION_CHANGED');
        if(claim.code==='INVALID_RENDER_FACTS'&&selectionPlan!==undefined&&!visualFullSourceProjection(record.selection.request,record.selection.selected,selectionPlan))fail('SELECTION_PREPARATION_CHANGED');
      }
      const read=await readGenerationSelection(managed,work,version,auth,waiting.selection);
      if(selectionPlan===undefined)return {...read,...(followup?{humanSource:structuredClone(followup)}:{})};
      if((visualRejected||clockRejected||adoptedRejected)&&digest(selectionPlan)!==waiting.selection.planDigest)fail('SELECTION_PREPARATION_CHANGED');
      if(coverRejected&&digest(selectionPlan)===waiting.selection.planDigest)fail('COVER_TITLE_REQUIRED');
      selectionRequest={...read.selection.request,ownerEpoch:auth.ownerEpoch,selectionPlan};
    }else if(selectionPlan!==undefined)fail('SELECTION_PREPARATION_CHANGED');
    await auth.store.update(auth.ownerKey,auth.check,current=>{
      const live=current.works[workId],selected=live?.versions.find(v=>v.version===number);
      if(!selected||generationSourcePin(live,selected)!==sourcePin
        ||(!waiting&&!postprocessFailed(selected)&&!(firstStart&&!selected.postprocessRecovery)))fail('EXECUTION_BINDING_CHANGED');
      authorize(live,auth);managed.assertWork(live,selected);
      if(waiting) {
        if(digest(selected.postprocessRecovery)!==digest(waiting)||!correcting&&waiting.selection.planDigest!==null)fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
        const record=current.preparations?.[digest(waiting.selection.operationId)];
        if(!record||record.currentAttemptId!==waiting.selection.attemptId||record.cancelled||record.render
          ||correcting&&(current.operations[digest(record.operationId)]||
            (adoptedRejected?digest(record.selectionPlan??null)!==waiting.selection.planDigest||record.attempts.at(-1)?.hostAdopted!==true
              :record.selectionPlan||record.attempts.at(-1)?.hostAdopted))
          ||digest(record.selection.request)!==waiting.selection.requestDigest)fail('SELECTION_PREPARATION_CHANGED');
        validateSelectionPlan(record,selectionPlan);
        selected.postprocessRecovery={...waiting,state:'RUNNING',code:null,
          ...(correcting&&!visualRejected&&!waiting.rejectedSelection?{rejectedSelection:{code:waiting.code,planDigest:waiting.selection.planDigest}}:{}),
          selection:{...waiting.selection,planDigest:digest(selectionPlan)}};
      }else{
        const claim=selected.postprocessRecovery;
        if(claim){
          // A stopped Host may have committed the claim before it invoked the
          // engine. The engine records its preparation before starting ASR.
          // Continue only that unstarted operation, retaining the same claim.
          const operationId='generation-postprocess-'+digest([managed.record.durableJobId,managed.record.jobDigest])+'-recovery-1';
          if(restoreFrame){
            if(!recoverableSourceFrame(live,selected,current)||digest(claim)!==digest(version.postprocessRecovery))fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
            selected.postprocessRecovery={...claim,state:'RUNNING',code:null,previousRefusal:claim.code};
          }else if(claim.state!=='RUNNING'||claim.sourcePin!==sourcePin||claim.selection||
            digest(claim)!==digest(version.postprocessRecovery??null)||current.preparations?.[digest(operationId)]||
            current.operations?.[digest(operationId)])fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
        }else selected.postprocessRecovery={attempt:1,sourcePin,state:'RUNNING',startedAt:new Date(now()).toISOString(),code:null,resultVersion:null,
          ...(followup?{humanSource:structuredClone(followup)}:{}),...(coverFrame?{coverFrame:structuredClone(coverFrame)}:{})};
      }
    });
    // The claim is our own authorised write. Re-capture the work capability at
    // its new revision; retain all original source, grant and receipt checks.
    managed=await captureDurableDelivery(version.preparationBinding.durableJobId,{...auth,check:originalCheck});
    durableAuthorities.set(auth,managed);managed.assertWork(work,version);
    try {
      const returned=await presentRegisteredGeneration(managed,work,version,auth,true,selectionRequest,restoreFrame||Boolean(coverFrame&&version.postprocessRecovery?.previousRefusal));
      if(returned?.ok===true&&returned.action==='selectionPrepared')return {...returned,...(followup?{humanSource:structuredClone(followup)}:{})};
      if(returned?.schema_version!=='baishang-video-settings-render.v1'||returned.work_id!==workId||
        !Number.isSafeInteger(returned.version)||returned.version<=number)fail('POSTPROCESS_RESULT_UNVERIFIED');
      const bound=await getBoundExecution(workId,returned.version,{sessionId:work.task.sessionId},signal);
      if(!bound.receipt||digest(bound.receipt)!==digest(returned))fail('POSTPROCESS_RESULT_UNVERIFIED');
      await auth.store.update(auth.ownerKey,auth.check,current=>{
        const live=current.works[workId],selected=live?.versions.find(v=>v.version===number);
        if(!selected||generationSourcePin(live,selected)!==sourcePin||selected.postprocessRecovery?.state!=='RUNNING')fail('EXECUTION_BINDING_CHANGED');
        authorize(live,auth);selected.postprocessRecovery={...selected.postprocessRecovery,state:'COMPLETED',resultVersion:returned.version};
      });
      return returned;
    } catch(error) {
      auth.check();await managed.assertCurrent();auth.check();
      await auth.store.update(auth.ownerKey,auth.check,current=>{
        const live=current.works[workId],selected=live?.versions.find(v=>v.version===number);
        if(!selected||generationSourcePin(live,selected)!==sourcePin||selected.postprocessRecovery?.state!=='RUNNING')fail('EXECUTION_BINDING_CHANGED');
        authorize(live,auth);
        selected.postprocessRecovery={...selected.postprocessRecovery,state:'FAILED',code:/^[A-Z0-9_:-]{1,100}$/.test(error?.code??'')?error.code:'GENERATION_POSTPROCESS_FAILED'};
      });
      throw error;
    }
  }
  async function registerGenerationCompletion(durableJobId,{signal}={}) {
    const auth=capture(undefined,signal,true),managed=await captureDurableDelivery(durableJobId,auth);auth.check();
    const originalCheck=auth.check,sessionId=managed.record.binding.sessionId;
    auth.check=()=>{originalCheck();managed.check();};
    // managed was captured under originalCheck. Its checks must never recurse
    // through the augmented auth object.
    durableAuthorities.set(auth,managed);
    const state=await auth.store.read(auth.ownerKey,auth.check);auth.check();
    const work=state.works[managed.record.binding.workId],version=work?.versions.find(v=>v.version===Number(managed.executionBinding.version.slice(1)));
    if(!version)fail('VERSION_NOT_FOUND',404);
    authorize(work,auth);managed.assertWork(work,version);
    const source=generationSourcePin(work,version),grantRevision=work.grants[sessionId]?.revision;
    const input={eventId:'generation-'+digest([auth.ownerKey,managed.binding.registrationKey]),
      operationId:version.operationId,workId:work.workId,version:version.version,kind:'media_completed',
      at:new Date(now()).toISOString(),requestDigest:version.requestDigest,
      payload:{executionBinding:managed.executionBinding,artifacts:managed.artifacts,durableGeneration:managed.binding}};
    await managed.assertCurrent();auth.check();
    const result=await ingestCapturedExecution(input,auth,{source,grantRevision,durable:managed,assertHistoryCurrent:managed.assertCurrent});
    await queueDeliveryTrigger(auth,{kind:'ORDER_RECEIPT',taskId:work.task.taskId,sessionId:work.task.sessionId,workId:work.workId,version:version.version,durableJobId:managed.record.durableJobId});
    auth.check();
    await managed.assertCurrent();auth.check();
    let saved=await auth.store.read(auth.ownerKey,auth.check);auth.check();
    const committed=saved.works[work.workId],selected=committed?.versions.find(v=>v.version===version.version);
    if(result.status!=='COMPLETED'||selected?.status!=='COMPLETED'||generationSourcePin(committed,selected)!==source||
      digest(selected.durableGeneration)!==digest(managed.binding)||saved.events[digest(input.eventId)]?.digest!==digest({...input,at:null}))
      fail('GENERATION_REGISTRATION_UNVERIFIED');
    managed.assertWork(committed,selected);
    // The original collector still owns cancellation and its lease while local
    // postprocessing and the durable native card complete.
    await presentRegisteredGeneration(managed,committed,selected,auth);auth.check();
    saved=await auth.store.read(auth.ownerKey,auth.check);auth.check();
    const presented=saved.works[work.workId],presentedVersion=presented?.versions.find(v=>v.version===version.version);
    if(presentedVersion?.status!=='COMPLETED'||generationSourcePin(presented,presentedVersion)!==source||
      digest(presentedVersion.durableGeneration)!==digest(managed.binding))fail('GENERATION_REGISTRATION_UNVERIFIED');
    managed.assertWork(presented,presentedVersion);
    const ledgerPath=await auth.store.path(auth.ownerKey,false);auth.check();
    const fd=openSync(ledgerPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    let ledgerIdentity;
    try {
      const stat=fstatSync(fd,{bigint:true}),expected=canonical(saved)+'\n';
      if(!stat.isFile()||stat.nlink!==1n||stat.size!==BigInt(Buffer.byteLength(expected))||stat.size>32n*1024n*1024n)
        fail('GENERATION_REGISTRATION_UNVERIFIED');
      ledgerIdentity=deliveryFileIdentity(stat);
      if(readFileSync(fd,'utf8')!==expected||digest(deliveryFileIdentity(fstatSync(fd,{bigint:true})))!==digest(ledgerIdentity)||
        digest(deliveryFileIdentity(lstatSync(ledgerPath,{bigint:true})))!==digest(ledgerIdentity))
        fail('GENERATION_REGISTRATION_UNVERIFIED');
      auth.check();
    } finally {closeSync(fd);}
    const registration=Object.freeze({registrationKey:managed.binding.registrationKey,receiptSha256:managed.binding.receiptSha256});
    registrations.set(registration,{managed,auth,record:managed.record,ledgerPath,ledgerIdentity});
    return registration;
  }
  function verifyGenerationRegistration(registration,record,scope) {
    const proof=registration&&registrations.get(registration);
    if(!proof||typeof scope?.assertCurrent!=='function')return false;
    try {
      proof.auth.check();if(scope.assertCurrent()!==undefined)return false;
      if(digest(deliveryFileIdentity(lstatSync(proof.ledgerPath,{bigint:true})))!==digest(proof.ledgerIdentity))return false;
      const original=proof.record;
      if(scope.ownerKey!==proof.auth.ownerKey||scope.providerKey!==original.providerKey||scope.accountKey!==original.accountKey||
        ['durableJobId','approvalId','requestId','jobDigest','outputDir','taskId','ownerKey','providerKey','accountKey'].some(key=>record?.[key]!==original[key])||
        digest(record.binding)!==digest(original.binding))return false;
      proof.managed.check();proof.auth.check();return true;
    } catch {return false;}
  }
  return { async relocateFile(request,signal){
      const current=capture(undefined,signal);
      if(request.ownerEpoch!==current.ownerEpoch)fail('MEMBER_CHANGED',403);
      const result=await call({action:'files',ownerEpoch:request.ownerEpoch,workId:request.workId,version:request.version},undefined,signal,{relocate:request});
      current.check();return result;
    },async playbackFile(request,signal){
      const current=capture(undefined,signal);
      if(request.ownerEpoch!==current.ownerEpoch)fail('MEMBER_CHANGED',403);
      const target=await call({action:'files',ownerEpoch:request.ownerEpoch,workId:request.workId,version:request.version},undefined,signal,{playbackOnly:true});
      current.check();const access=target.access;
      return {...target,access:{...access,check(){current.check();access.check();},async assertCurrent(){current.check();await access.assertCurrent();current.check();}}};
    },
    call:(request,...args)=>profileVideoRequest('video-works.'+(request?.action??'unknown'),()=>{
      if(Object.hasOwn(request??{},'traceId')){
        if(!['list','detail','files'].includes(request.action)||!validVideoTrace(request.traceId))fail('INVALID_REQUEST',400);
        const {traceId,...input}=request;return call(input,...args);
      }
      return call(request,...args);
    },request?.traceId), asrPreparation, readRenderOperation, lookupExecution, reserveExecution, readTaskSettings, ingestExecution, accessForSession, captureReadAuthority, linkPresentation,
    registerGenerationCompletion,verifyGenerationRegistration,observeGenerationProgress,resumeGenerationPostprocess,
    readHistoricalPublication,getUserObservationOperation,registerUserObservations,getBoundExecution,resolveToolResult,observeToolResult,refreshTechnicalQc,readDeliveryCard,notifyCardDelivered,recoverDeliveryCard,sweepDeliveryChecks,
    workPlanSnapshot, assertPreparationPlanCurrent, registerPreSubmitPlanCheck,
    async prepareSelectedTarget() {
      // T6-PRELOAD-01 (r5): one authorized target is prepared before the member asks for it.
      // The note is re-checked here: the member, the session's own work, the version and its
      // completed receipt must still be this member's. Nothing is granted and no link is issued;
      // the heavy read-only verification is only started, and the later real read continues it.
      const hintAuth=capture(undefined,undefined,true);
      const hint=await readWorkHint(hintAuth);
      if(!hint)return null;
      const pendingKey=canonical([hintAuth.ownerKey,hint.workId,hint.version,hint.sessionId]);
      const running=pendingPreparations.get(pendingKey);
      if(running)return running;
      // T6-PRELOAD-01 (r5): this preparation is registered before the ledger is read, so a repeated
      // trigger joins it at once instead of reading the ledger and the leaves a second time.
      let settleReady;
      const earlyReady=new Promise(resolve=>{settleReady=resolve;});
      const phases=[];
      const mark=(phase,extra)=>{phases.push({phase,at:Math.round(performance.now()*10)/10,...extra});};
      const target={workId:hint.workId,version:hint.version,sessionId:hint.sessionId,ready:earlyReady,phases};
      pendingPreparations.set(pendingKey,target);
      const release=value=>{if(pendingPreparations.get(pendingKey)===target)pendingPreparations.delete(pendingKey);settleReady(value);};
      mark('prewarm.start');
      // The first screen is prepared as early as the hint allows: the identity read reads the ledger and
      // authorizes on its own, so starting it here skips no ownership or authorization check.
      const prepareIdentity=async caller=>{
        const started=performance.now();
        mark('prewarm.identity-start');
        try{await call({action:'detail',projection:'proofreadingIdentity',workId:hint.workId,version:hint.version,ownerEpoch:hintAuth.ownerEpoch},caller,undefined,{backgroundPreparation:true});}
        catch{/* a preparation never decides the outcome of the member's own read */}
        mark('prewarm.identity-end',{elapsedMs:Math.round((performance.now()-started)*10)/10});
      };
      const identityRun=prepareIdentity(undefined);
      const state=await hintAuth.store.readAuthority(hintAuth.ownerKey,hintAuth.check);
      mark('prewarm.ledger-ready');
      const work=state.works[hint.workId];
      if(!work||work.task.sessionId!==hint.sessionId){release(null);return null;}
      const version=work.versions.find(item=>item.version===hint.version);
      if(!version||version.status!=='COMPLETED'||!version.receipt){release(null);return null;}
      if(!version.receipt.artifacts?.some(isSingleFinalArtifact)){release(null);return null;}
      if(!work.grants[hint.sessionId]?.enabled){release(null);return null;}
      // The member's own 'files' read keeps the generation scope only for a generated version of a
      // current work, and it reads as a historical workspace only outside that scope. The preparation
      // uses the same scope, so a proof belongs to the generation and the session its own read carries.
      const generation=!work.legacy&&version.kind==='generate';
      // The window-less capture above only read the note. Every preparation below then runs under the
      // exact scope its own later read will carry: the card itself reads with no caller, a conversation
      // reads with this session. No scope inherits another scope's proof, and nothing is granted.
      const prepare=async auth=>{
        const started=performance.now();
        auth.workspaceRead=!generation;
        const current=await auth.store.readAuthority(auth.ownerKey,auth.check);
        const own=current.works[hint.workId],ownVersion=own?.versions.find(item=>item.version===hint.version);
        if(!own||own.task.sessionId!==hint.sessionId||!ownVersion||ownVersion.status!=='COMPLETED'||!ownVersion.receipt)return null;
        if(!ownVersion.receipt.artifacts?.some(isSingleFinalArtifact)||!own.grants[hint.sessionId]?.enabled)return null;
        authorize(own,auth);
        const access=makeAccess(auth,own,ownVersion,{readOnlySource:true,contentProof:'identity'});
        // The identity proof comes first; the preview files of the same identity and generation follow
        // it. Nothing is granted and no link is issued: the leaves are only verified and remembered, and
        // the member's own later read re-checks their identity before it reuses the completed proof.
        await access.assertCurrent();
        recordPerformance('prewarm.authority',performance.now()-started);
        const previewStarted=performance.now();
        mark('prewarm.preview-start');
        const prepared=await originalDeliveryFiles(own,ownVersion,auth,{preview:true,contentProof:'identity',reuseProof:true,verifyOnly:true});
        mark('prewarm.preview-end',{elapsedMs:Math.round((performance.now()-previewStarted)*10)/10});
        const openStarted=performance.now();
        // T6-PRELOAD-01 (r5): the first frame of the chosen preview is opened once here, under the same
        // scope the member's own later read carries. The leaf is opened, checked and hashed in full and
        // closed again: only its proof stays. No token, no link and no handle is issued or kept.
        // The full-length derivative is the leaf the first frame streams, so its opened-leaf proof is
        // prepared before the parent film's.
        const leaves=[...(prepared?.files??[])].sort((left,right)=>(left.kind==='preview'?0:1)-(right.kind==='preview'?0:1));
        for(const item of leaves){
          if(!['video','preview'].includes(item.kind)||typeof registry?.prepareFile!=='function')continue;
          // The same bounded access cadence the download route uses: the full assertion runs at every
          // boundary and at least once per interval, and the cheap check still runs on every chunk.
          // The preview content proof of this very leaf, scope and identity was completed above, so the
          // opened-leaf proof accepts it instead of reading the same bytes a second time.
          const completed=playbackProofs.get(canonical([item.entry.proofScope,item.entry.realPath]));
          mark('prewarm.open-proof-start',{kind:item.kind});
          await registry.prepareFile(item.entry,()=>item.access.assertCurrent(),
            {accessIntervalMs:DOWNLOAD_ACCESS_RECHECK_MS,quickCheck:()=>item.access.check(),
             knownProof:completed?{sha256:completed.sha256,identity:completed.identity,scope:item.entry.proofScope}:null});
          mark('prewarm.open-proof-end',{kind:item.kind});
        }
        recordPerformance('prewarm.open-proof',performance.now()-openStarted);
        // The complete source proof of this version starts only now, when the first screen, the preview
        // proofs and the opened-leaf proofs of this scope no longer compete with it.
        void quiet(own.workId).then(()=>backgroundSourceProof(own,ownVersion,ownVersion.receipt,auth));
        return prepared;
      };
      let sessionAuth=null;
      try{sessionAuth=capture({sessionId:hint.sessionId},undefined,generation);}catch{sessionAuth=null;}
      void (async()=>{
        try{
          // The card's own first screen comes first, then its delivery proofs. The conversation's own
          // scope follows only when it no longer competes with a foreground read of this work.
          await identityRun;
          const own=await prepare(hintAuth).catch(()=>null);mark('prewarm.card-scope');
          const session=sessionAuth?await quiet(hint.workId).then(()=>prepare(sessionAuth)).catch(()=>null):null;
          mark('prewarm.session-scope');
          release(session??own);
        }catch{release(null);}
      })();
      return target;
    },
    close() { closed=true;playbackProofs.clear();pendingPlaybackProofs.clear();backgroundSourceProofs.clear();publicationLightProofs.clear();pinProofs.clear();pendingPinProofs.clear();lastForegroundRead.clear();pendingPreparations.clear();registry?.clearOpenProofs?.();proofreadProjections.clear();backgroundPreparations.clear();historyProjection.clear();for(const notify of listeners)notify();listeners.clear();
      return Promise.allSettled([...deliveryQueues.values()].map(queue=>queue.close())); } };
}
