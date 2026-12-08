import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readRenderReceipt } from './render-receipt.js';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { createHostRuns } from '../../../guard/lib/host-runs.js';
import { bindFile } from '../../dsh-reference-media-analysis/lib/files.js';
import { probe } from '../../dsh-reference-media-analysis/lib/media.js';
import { createDeliveryFileAccess, deliveryLocator, deliveryFileIdentityMatches } from './files.js';
import { validDeliveryProjectionRecord } from './projection.js';
import { PRODUCTION_META, PRODUCTION_SCHEMA, PRODUCTION_TEXT, productionRecordFromEvent, validProductionRecord } from './production-record.js';

const PUBLISH = new Set(['platform_publish_direct', 'platform_publish_resume_compose', 'platform_publish_status_read']);
const LOCAL = new Set(['baishang_local_exec', 'baishang_media_prepare', 'baishang_media_export']);
const WATCHED = new Set(['baishang_local_exec', 'baishang_media_prepare', 'baishang_media_export',
  'ark_generation_prepare', 'ark_generation_execute', 'ark_generation_complete', 'video_settings_render', 'video_cards', 'delivery_result', ...PUBLISH]);
const video = path => ['.mp4', '.mov', '.webm'].includes(extname(path).toLowerCase());
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const errorCode = value => typeof value==='string'&&/^[A-Z0-9_:-]{1,160}$/u.test(value)?value:null;
// A failed tool result keeps its real code in the result text: the Host drops result.value on isError.
const textErrorCode = text => { try { return errorCode(JSON.parse(text)?.error?.code); } catch { return null; } };
// The production plan declares its publishing targets in the model call itself.
const declaredPlatforms = call => {
  try {const raw=call?.data?.arguments,args=typeof raw==='string'?JSON.parse(raw):raw,list=args?.platforms;
    return Array.isArray(list)?[...new Set(list.filter(p=>typeof p==='string'&&/^[a-z][a-z0-9_]{0,63}$/u.test(p)))]:[];}
  catch {return [];}
};
const recoveryRender=exec=>exec.name==='video_settings'&&exec.arguments?.request?.action==='retryPreparation';
const adoption=value=>({task:{sessionId:value.session_id,taskId:value.task_id},workId:value.work_id??null,version:value.version,
  operationId:value.operation_id,requestSha256:value.request_sha256??null,manifestSha256:value.manifest_sha256??null});
const events = session => session.snapshotEvents();
const taskName = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(value);
const fileView = f => ({label:f.label,path:f.relativePath,name:f.name,kind:f.kind,sha256:f.sha256,
  mime:f.mime,icon:f.icon,size:f.size,mtimeMs:f.mtimeMs,...(f.identity===undefined?{}:{identity:f.identity}),token:f.token});
const initialChecks = () => [
  {name:'内容质检',status:'NOT_RUN',evidence:null},
  {name:'字幕',status:'NOT_VERIFIED',evidence:null},
  {name:'字幕同步',status:'NOT_VERIFIED',evidence:null},
  {name:'人工听辨',status:'NOT_RUN',evidence:null}
];
function setCheck(checks, item) {
  const at=checks.findIndex(c=>c.name===item.name);
  if(at<0) checks.push(item); else checks[at]=item;
}
async function workspaceJson(cwd, path, expected, pathPolicy) {
  const {resolveDeliveryFile} = createDeliveryFileAccess(pathPolicy);
  if (typeof path !== 'string') return null;
  const file = await resolveDeliveryFile(cwd, path, 'data', '任务记录');
  if (file.size > 1024 * 1024) throw Error('DELIVERY_TASK_RECORD_TOO_LARGE');
  const bytes=await readFile(file.realPath);
  if(expected && createHash('sha256').update(bytes).digest('hex')!==expected) throw Error('DELIVERY_REPORT_CHANGED');
  return JSON.parse(bytes.toString('utf8'));
}
// Inspect only the Host run returned by this operation. Never follow links or
// enumerate arbitrary materials/workspace directories from tool text.
async function runFiles(cwd, receipt) {
  const root = join(cwd, 'media-output'), run = receipt?.output_root;
  if (typeof run !== 'string' || resolve(run) !== run || relative(root, run).split('/').length !== 1 ||
      !/^run-[A-Za-z0-9]+$/u.test(basename(run)) || receipt.cleanup_status !== 'OWNED_GROUP_STOPPED') return [];
  createHostRuns(root).assertOwned(run, {finished:true});
  const found=[]; let count=0;
  async function walk(dir, depth) {
    for (const item of await readdir(dir, {withFileTypes:true})) {
      if (++count > 512) throw Error('DELIVERY_RUN_FILE_LIMIT');
      if (item.isSymbolicLink()) continue;
      const path=join(dir,item.name);
      if (item.isDirectory() && depth < 4) await walk(path,depth+1);
      else if (item.isFile() && (video(path) || /^(?:cover[^/]*\.(?:png|jpe?g)|(?:[^/]*timeline|[^/]*qc)\.json|[^/]*qc\.md|[^/]*copy\.txt|[^/]*\.(?:srt|ass|vtt)|poster\.(?:png|jpe?g))$/iu.test(item.name))) found.push(path);
    }
  }
  await walk(run,0);
  return found.slice(0,24);
}
async function verifiedFile(cwd, item, pathPolicy) {
  const {resolveDeliveryFile,sha256File} = createDeliveryFileAccess(pathPolicy);
  const rel=deliveryLocator(cwd,item.path);
  const file=await resolveDeliveryFile(cwd,rel,item.kind??(video(item.path)?'video':/\.(png|jpe?g)$/iu.test(item.path)?'image':'data'),item.label??basename(item.path));
  if(item.identity!==undefined&&!deliveryFileIdentityMatches(item.identity,file.identity))throw Error('DELIVERY_FILE_IDENTITY_CHANGED');
  const sha256=await sha256File(file.realPath);
  if (item.sha256 !== undefined && sha256 !== item.sha256) throw Error('DELIVERY_OUTPUT_HASH_CHANGED');
  return {...file,sha256};
}
function publicationStatus(result) {
  if (result?.final_publication_verified===true) return 'PUBLISHED_VERIFIED';
  const status=result?.visible_result_status??result?.status;
  if (status==='UNDER_REVIEW'||status==='SUBMITTED_UNDER_REVIEW') return 'UNDER_REVIEW';
  if (status==='PLATFORM_REJECTED') return 'REJECTED';
  if (status==='PLATFORM_REMOVED') return 'REMOVED';
  if (/^SUBMITTED(?:_|$)/u.test(status??'')) return 'SUBMITTED';
  if (['REJECTED','NOT_SUBMITTED','VERIFICATION_BLOCKED'].includes(status)) return status;
  return 'UNKNOWN';
}
function updatePublication(platforms, platform, result, evidence, sourceSha) {
  if (!/^[a-z][a-z0-9_]{0,63}$/u.test(platform)) return;
  const at=platforms.findIndex(p=>p.platform===platform), old=platforms[at];
  const status=publicationStatus(result);
  if (status === 'UNKNOWN' && old?.submitted && old.video_sha256 === sourceSha) return;
  const item={platform,selected:true,status,evidence,
    submitted:old?.submitted===true||['SUBMITTED','UNDER_REVIEW','PUBLISHED_VERIFIED'].includes(status),
    video_sha256:/^[a-f0-9]{64}$/u.test(sourceSha??'')?sourceSha:old?.video_sha256??null,
    cover:old?.cover??{status:'NOT_VERIFIED',evidence:null}};
  if (at<0) platforms.push(item);else platforms[at]=item;
}

export function createAutomaticDelivery(registry, {readGoal=()=>null, inspectVideo=probe, now=()=>Date.now(),
  pathPolicy, captureAuthority, resolveWorkResult, observeToolResult, linkPresentation=async(_session,record)=>record, onCardDelivered, flush}={}) {
  const tails=new WeakMap(), pending=new Set(), hostChildren=new WeakMap(), settledHostParents=new WeakSet();
  let closing=false;
  async function produce(exec, result, context) {
    const {session,taskId,turn,callSeq,authority}=context, value=context.work?.deliveryValue??result.value;
    let cwd=context.work?.cwd??context.cwd;
    const action=exec.arguments?.request?.action;
    authority.check();
    const recovered=exec.name==='host_delivery_repair';
    const published=PUBLISH.has(exec.name), settingsRender=recovered||context.hostRender===true||exec.name==='video_settings_render'||exec.name==='video_cards'&&['repair','reviseSubtitle'].includes(action);
    // The card names the tool the model actually called; a Host substep keeps its outer tool.
    const productionTool=context.outerTool??exec.name;
    // Unbound commands keep their tool results without creating a formal work card.
    if((LOCAL.has(exec.name)||settingsRender||exec.name==='video_cards')&&!context.work)return;
    const controlledFailure=result.isError===true||value?.ok===false;
    const failureCode=result.error?.info?.code??value?.error?.code??value?.outcome_code
      ??(result.isError===true?textErrorCode(result.content?.find(block=>block?.type==='text')?.text):null)
      ??(published?'PUBLISH_OPERATION_FAILED':'MEDIA_OPERATION_FAILED');
    const commitUnknown=controlledFailure&&failureCode==='RENDER_COMMIT_UNKNOWN';
    let task=taskId, report=null, exportedReport=null, exportedEvidence=null;
    for (const id of [value?.package_id,value?.job_id,value?.task_id,exec.arguments?.taskId]) {
      if(taskName(id)){task=id;break;}
    }
    // Paths only recover the original business identity, never an execution grant.
    if (task===taskId) for (const path of [exec.arguments?.jobPath,exec.arguments?.manifestPath]) {
      try {const source=await workspaceJson(cwd,path,undefined,pathPolicy);const id=source?.job_id??source?.package_id;if(taskName(id)){task=id;break;}}
      catch { /* Preserve the operation's original failure. */ }
    }
    if(context.work)task=context.work.task.taskId;
    if(!context.work&&['ark_generation_execute','ark_generation_complete'].includes(exec.name)) {
      const access=await authority.forRecord(session.header,{task_id:task,production:{tool:exec.name}});
      await access.assertCurrent();
      cwd=access.workspaceRoot??cwd;context.fileAccess=access;
    }
    if (settingsRender&&exec.name==='video_settings_render') {
      const requested=exec.arguments?.request?.task;
      if (requested?.sessionId!==session.header.id || !taskName(requested.taskId)) return;
      if(requested.taskId!==task)throw Error('DELIVERY_WORK_BINDING_MISMATCH');
      task=requested.taskId;
    }
    const manual=exec.name==='delivery_result'&&!result.isError&&validDeliveryProjectionRecord(value);
    if (manual) {
      try {report=await workspaceJson(cwd,value.source_input_path,value.source_input_sha256,pathPolicy);if(taskName(report?.task_id))task=report.task_id;}
      catch {return;} // The accepted report changed before it could be linked.
    }
    if(context.work&&task!==context.work.task.taskId)throw Error('DELIVERY_WORK_BINDING_MISMATCH');
    const history=events(session).filter(e=>session.isOwnSeq(e.seq)).map(productionRecordFromEvent).filter(Boolean);
    const eventDigest=digest({tool:exec.name,callId:exec.callId,arguments:exec.arguments,value:result.value,isError:result.isError===true});
    const observed=history.find(r=>r.production.call_id===exec.callId&&r.production.tool===productionTool);
    if(observed) {
      if(observed.production.event_digest!==undefined&&observed.production.event_digest!==eventDigest)throw Error('DELIVERY_EVENT_CONFLICT');
      if(controlledFailure&&observed.production.error_code!==errorCode(failureCode))throw Error('DELIVERY_EVENT_CONFLICT');
      if(typeof flush!=='function')throw Error('DURABILITY_UNAVAILABLE');
      await flush(session);authority.check();return;
    }
    const related=history.filter(r=>context.work?r.work_ref?.workId===context.work.work_ref.workId:!r.work_ref&&r.task_id===task);
    if(context.work&&related.some(r=>r.work_ref.version>context.work.work_ref.version)) {
      if(typeof flush!=='function')throw Error('DURABILITY_UNAVAILABLE');
      await flush(session);authority.check();return;
    }
    const previous=related.at(-1);
    const declared=[], problems=[];
    let render=null, invalidRender=false;
    if (settingsRender && !controlledFailure) {
      try {
        const lastVersion=Math.max(0,...related.map(r=>r.production.render?.version??0));
        if (!recovered && Number.isSafeInteger(value?.version) && value.version<=lastVersion) {
          if(typeof flush!=='function')throw Error('DURABILITY_UNAVAILABLE');
          await flush(session);authority.check();return;
        } // Late/replayed results cannot replace a newer card.
        render=await readRenderReceipt(cwd,context.work?.task.sessionId??session.header.id,task,value,pathPolicy,context.work?.access??context.fileAccess);
        declared.push(...render.declared);
      } catch {
        invalidRender=true;problems.push('DELIVERY_RENDER_NOT_VERIFIED');
        // Recovery may still prove the video even when a requested cover or subtitle is unreadable.
        // Keep only those individually verified files in a PARTIAL/FAILED card; never infer a complete render.
        if(recovered&&typeof value?.output_root==='string'&&Array.isArray(value.artifacts))
          declared.push(...value.artifacts.map(item=>({...item,path:isAbsolute(item.path)?item.path:join(value.output_root,item.path)})));
      }
    }
    if (exec.name==='baishang_local_exec' && value) {
      try {for (const path of await runFiles(cwd,value)) declared.push({path});}
      catch {problems.push('DELIVERY_RUN_NOT_VERIFIED');}
    }
    if (context.hostGeneration===true||exec.name.startsWith('ark_generation_')||exec.name==='video_cards'&&action==='resumeGeneration') {
      for (const item of [value?.video,value?.last_frame]) if (item?.path && item.sha256) declared.push(item);
    }
    if (manual) declared.push(...value.files);
    if (exec.name==='baishang_media_export' && !result.isError && value) {
      // Export's bytes already belong to this tool's opaque session reference.
      // Materialize only that result in an ordinary owned output run for the
      // existing open/save actions; never read a caller-supplied export path.
      try {
        const extension=({'application/json':'json','image/png':'png'})[value.mime];
        if(!extension||typeof value.base64!=='string'||value.base64.length>32*1024*1024||!/^[a-f0-9]{64}$/u.test(value.sha256??''))throw Error('INVALID_EXPORT');
        const bytes=Buffer.from(value.base64,'base64');
        if(bytes.toString('base64')!==value.base64||createHash('sha256').update(bytes).digest('hex')!==value.sha256)throw Error('INVALID_EXPORT');
        const old=previous?.files.find(file=>file.sha256===value.sha256&&extname(file.path)===`.${extension}`);
        if(old){declared.push(old);exportedEvidence={path:old.path,sha256:value.sha256};}
        else {
          const runs=createHostRuns(join(cwd,'media-output')),output=runs.allocate();
          const path=join(output,`media-export-${value.sha256.slice(0,12)}.${extension}`);
          try {await writeFile(path,bytes,{flag:'wx',mode:0o600});}
          finally {runs.finish(output);}
          declared.push({path,sha256:value.sha256});
          exportedEvidence={path:relative(cwd,path),sha256:value.sha256};
        }
        if(value.mime==='application/json')try{exportedReport=JSON.parse(bytes.toString('utf8'));}catch{}
      } catch {problems.push('DELIVERY_EXPORT_NOT_AVAILABLE');}
    }
    if (exec.name==='baishang_media_prepare' && !result.isError && exec.arguments?.local_exec_call_id) {
      const calls=events(session).filter(e=>session.isOwnSeq(e.seq));
      const call=calls.find(e=>e.type==='tool/call'&&e.data?.callId===exec.arguments.local_exec_call_id&&e.data?.name==='baishang_local_exec');
      const finished=call&&calls.find(e=>e.type==='tool/result'&&e.seq>call.seq&&e.data?.message?.source?.callId===call.data.callId);
      try {
        const block=finished.data.message.content[0], r=JSON.parse(block.content[0].text);
        if (!block.isError&&r.status==='COMPLETED'&&r.exit_code===0) declared.push({path:join(r.output_root,exec.arguments.local_exec_media_path),sha256:exec.arguments.media_sha256});
      } catch { /* Only a completed local tool result can declare this file. */ }
    }
    let failed=!commitUnknown&&(invalidRender||controlledFailure||['FAILED','CANCELLED','CANCELED','EXPIRED','REJECTED'].includes(value?.state??value?.status));
    if (!failed && !commitUnknown && !declared.length && !previous && !problems.length && !['ark_generation_prepare','ark_generation_execute'].includes(exec.name)) return;
    // Publishing alone must not invent a produced video or a production failure.
    if (published && !previous) return;
    async function verifyFiles(items) {
      const files=[];
      for (const item of items) {
        const path=deliveryLocator(cwd,item.path);
        const at=files.findIndex(f=>f.relativePath===path);
        try {const file=await verifiedFile(cwd,item,pathPolicy);if(at<0)files.push(file);else files[at]=file;}
        catch {if(at>=0)files.splice(at,1);problems.push('DELIVERY_FILE_UNAVAILABLE');}
      }
      return files;
    }
    let retained=await verifyFiles([...(render?[]:previous?.files??[]),...declared]);
    if(render && retained.length!==render.declared.length) {
      // A render replaces the prior version only as one completely verified set.
      render=null;invalidRender=true;failed=true;
      retained=await verifyFiles(previous?.files??[]);
    }
    const previousRender=previous?.production.render;
    const retainedRender=previousRender?.artifacts.every(a=>retained.some(f=>
      f.relativePath===a.path&&f.sha256===a.sha256&&f.kind===(a.kind==='cover'?'image':a.kind)))?previousRender:undefined;
    let preserveSuccess=false;
    if(settingsRender&&failed&&retainedRender&&['PRODUCED_LOCAL','PRODUCED_LOCAL_ASSETS'].includes(previous.status)&&
      (!context.work||previous.work_ref?.version===context.work.work_ref.version)) {
      // Error payloads have no trustworthy version. Compare actual session call
      // order with the first presentation of the retained successful version.
      const origin=related.find(r=>r.production.render?.version===retainedRender.version&&
        r.production.render.snapshot.sha256===retainedRender.snapshot.sha256);
      const start=events(session).findLast(e=>session.isOwnSeq(e.seq)&&
        ((e.type==='tool/call'&&e.data?.callId===origin?.production.call_id&&e.data?.name==='video_settings_render')||
         (e.type==='tool/ptc-dispatch-start'&&e.data?.subCallId===origin?.production.call_id&&e.data?.name==='video_settings_render')));
      preserveSuccess=!Number.isSafeInteger(callSeq)||!Number.isSafeInteger(start?.seq)||callSeq<=start.seq;
    }
    const declaredVideos=new Set(declared.filter(f=>video(f.path)).map(f=>deliveryLocator(cwd,f.path)));
    const latest=manual&&value.content?retained.find(f=>f.kind==='video'&&f.sha256===value.content.video_sha256):
      retained.findLast(f=>f.kind==='video'&&declaredVideos.has(f.relativePath))??
      retained.find(f=>f.kind==='video'&&f.sha256===previous?.production.video_sha256)??retained.findLast(f=>f.kind==='video');
    const sameVideo=Boolean(previous && latest && latest.sha256===previous.production.video_sha256);
    let specs=sameVideo?previous.production.specs:null;
    if (latest && (!sameVideo || !specs)) {
      let bound;
      try {bound=await bindFile(cwd,latest.relativePath,latest.sha256,{protection:pathPolicy});specs=await inspectVideo(bound);await bound.check();}
      catch {specs=null;problems.push('VIDEO_SPEC_NOT_VERIFIED');}
      finally {await bound?.close();}
    }
    const preserveCommitted=commitUnknown&&retainedRender&&previous.work_ref&&context.work&&
      digest(previous.work_ref)===digest(context.work.work_ref)&&retainedRender.version===context.work.work_ref.version&&
      ['PRODUCED_LOCAL','PRODUCED_LOCAL_ASSETS'].includes(previous.status);
    const status=commitUnknown?(preserveCommitted?previous.status:'PROCESSING'):published||preserveSuccess?previous.status:failed?'PRODUCTION_FAILED':latest?'PRODUCED_LOCAL':render?'PRODUCED_LOCAL_ASSETS':'PROCESSING';
    const renderMetadata=render?.metadata??(published||settingsRender?retainedRender:undefined);
    // The real source identity comes from the verified render receipt, never from the card digest.
    const sourceSha=renderMetadata?.source_sha256, requestSource=exec.arguments?.request?.source;
    let source=null;
    if(/^[a-f0-9]{64}$/u.test(sourceSha??'')) {
      if(typeof requestSource?.path==='string'&&requestSource.sha256===sourceSha) {
        try {source={path:deliveryLocator(cwd,requestSource.path),sha256:sourceSha};} catch { /* Keep the receipt hash without a path. */ }
      }
      if(!source&&previous?.source?.sha256===sourceSha)source={path:previous.source.path,sha256:sourceSha};
    }
    const subtitlePins=files=>files.filter(file=>['subtitle','transcript'].includes(file.kind))
      .map(file=>[file.relativePath??file.path,file.sha256]).sort((a,b)=>a[0].localeCompare(b[0]));
    const finalSubtitles=renderMetadata?.artifacts.filter(artifact=>artifact.kind==='subtitle'||artifact.kind==='transcript'&&artifact.role==='final-subtitle')??[];
    const sameCheckInputs=Boolean(sameVideo&&context.work&&previous.work_ref&&renderMetadata&&previousRender&&
      digest(previous.work_ref)===digest(context.work.work_ref)&&context.work.work_ref.version===renderMetadata.version&&
      digest(previousRender)===digest(renderMetadata)&&finalSubtitles.length&&
      finalSubtitles.every(artifact=>retained.some(file=>file.relativePath===artifact.path&&file.sha256===artifact.sha256))&&
      digest(subtitlePins(previous.files))===digest(subtitlePins(retained)));
    const checks=sameCheckInputs?structuredClone(previous.production.checks):initialChecks();
    const nativeEvidence={tool:exec.name,call_id:exec.callId};
    if(preserveSuccess) setCheck(checks,{name:'其他制作请求',status:'FAIL',evidence:nativeEvidence});
    if(commitUnknown) setCheck(checks,{name:'制作提交确认',status:'NOT_VERIFIED',evidence:nativeEvidence});
    if(render&&(render.metadata.artifacts.some(a=>a.kind==='cover')||render.declared.some(a=>a.role==='cover')))
      setCheck(checks,{name:'封面',status:'AVAILABLE',evidence:render.metadata.manifest});
    // Mechanical QC belongs only to the selected, revalidated completion video.
    if (['ark-generation-completion.v1','ark-generation-completion.v2'].includes(value?.schema_version) && typeof value.qc?.passed==='boolean' &&
        latest && value.video?.sha256===latest.sha256 && typeof value.video.path==='string' &&
        (isAbsolute(value.video.path)?relative(cwd,value.video.path):value.video.path)===latest.relativePath)
      setCheck(checks,{name:'源视频机械检查',status:value.qc.passed?'PASS':'FAIL',evidence:nativeEvidence});
    if(exportedReport?.schema_version==='av-qc-report.v1' && exportedReport.media_sha256===latest?.sha256 &&
        ['PASS','FAIL'].includes(exportedReport.technical_status))
      setCheck(checks,{name:'技术检查',status:exportedReport.technical_status,evidence:exportedEvidence});
    const platforms=structuredClone(render?[]:previous?.platforms??[]);
    if (manual) {
      const evidence={path:value.source_input_path,sha256:value.source_input_sha256};
      if (value.content) {
        setCheck(checks,{name:'内容质检',status:value.content.qc_status,evidence});
        setCheck(checks,{name:'技术检查',status:value.content.technical_status,evidence});
        setCheck(checks,{name:'字幕同步',status:value.content.subtitle_sync_status,evidence});
        setCheck(checks,{name:'字幕',status:value.content.subtitle_sha256?'AVAILABLE':'NOT_APPLICABLE',evidence});
      }
      for (const row of report.platforms??[]) {
        const at=platforms.findIndex(p=>p.platform===row.platform);
        const item={platform:row.platform,selected:row.status!=='NOT_REQUESTED',status:row.status==='WAITING_HUMAN_APPROVAL'?'NOT_SUBMITTED':row.status,
          cover:{status:'NOT_VERIFIED',evidence:null},evidence:row.status==='NOT_REQUESTED'?null:evidence};
        if(at<0)platforms.push(item);else platforms[at]=item;
      }
    }
    // The plan's declared platforms are listed before any publish observation exists.
    for (const platform of context.plannedPlatforms??[]) {
      if(platforms.some(p=>p.platform===platform))continue;
      platforms.push({platform,selected:true,status:'NOT_SUBMITTED',submitted:false,video_sha256:null,
        cover:{status:'NOT_VERIFIED',evidence:null},evidence:null});
    }
    if (published && !result.isError) {
      if(value?.schema_version==='baishang-publish-task-result.v1'&&Array.isArray(value.requested_platforms))
        for (const platform of value.requested_platforms) updatePublication(platforms,platform,value.results?.[platform],nativeEvidence,value.source_video_sha256);
      else if(value?.package_id===task&&typeof value.platform==='string')
        updatePublication(platforms,value.platform,value.inspection??value.result??value,nativeEvidence,value.source_video_sha256);
    }
    // An unknown platform result needs a human check against the local master.
    if(platforms.some(p=>p.status==='UNKNOWN')) {
      const file=latest??retained.findLast(f=>f.kind==='video');
      setCheck(checks,{name:'平台状态人工核查',status:'NEEDS_REVIEW',evidence:file?{path:file.relativePath,sha256:file.sha256}:null});
    }
    const code=errorCode(invalidRender?'DELIVERY_RENDER_NOT_VERIFIED':failed||commitUnknown?failureCode:problems[0]);
    const access=context.work?.access??context.fileAccess??await authority.forRecord(session.header,{task_id:task});
    await access.assertCurrent();
    access.assertFiles?.(retained.map(file=>({path:file.relativePath,sha256:file.sha256,identity:file.identity})));
    let record={schema_version:PRODUCTION_SCHEMA,task_id:task,source_input_path:null,...(context.work?{work_ref:context.work.work_ref}:{}),
      source_input_sha256:digest({task,callId:exec.callId,status,files:retained.map(f=>({path:f.relativePath,sha256:f.sha256})),specs,checks,platforms,errorCode:code,render:renderMetadata}),
      ...(source?{source}:{}),
      headline:PRODUCTION_TEXT[status][0],summary:PRODUCTION_TEXT[status][1],status,
      production:{tool:productionTool,call_id:exec.callId,event_digest:eventDigest,observed_at:new Date(now()).toISOString(),error_code:code,
        video_sha256:latest?.sha256??null,specs,checks,...(renderMetadata?{render:renderMetadata}:{})},platforms,files:registry.registerMany(retained,access).map(fileView)};
    if (!validProductionRecord(record)) throw Error('AUTOMATIC_DELIVERY_RECORD_INVALID');
    await context.assertCurrent?.();
    record=await linkPresentation(session,record,context.workExec??exec,value);
    await access.assertCurrent();
    if(typeof flush!=='function')throw Error('DURABILITY_UNAVAILABLE');
    // Retry a failed flush without appending a second native event.
    if(previous?.source_input_sha256===record.source_input_sha256) {await flush(session);authority.check();return;}
    await context.assertCurrent?.();
    session.append('deliverables/presented',{kind:PRODUCTION_META,turn,callId:exec.callId,record});
    await flush(session);
    authority.check();
    if(onCardDelivered)await onCardDelivered(session,record,exec);
    return record;
  }
  function enqueue(exec,result,session,call,start,hostCheck,outer={}) {
    const goal=readGoal(exec.agent);
    if(typeof captureAuthority!=='function')throw Error('AUTHORITY_REQUIRED');
    const authority=captureAuthority(session.id);
    const context={session,cwd:session.header.cwd,taskId:goal?.phase==='active'?goal.id:session.header.id,turn:call.data.turn,callSeq:start?.seq,authority,...(hostCheck?{assertCurrent:hostCheck}:{}),
      ...(outer.tool?{outerTool:outer.tool}:{}),...(outer.platforms?.length?{plannedPlatforms:outer.platforms}:{})};
    // Reuse the formal render binding for an actual retry receipt. The recorded
    // production tool/call remains video_settings and its original native call.
    if(hostCheck&&recoveryRender(exec)){
      context.hostRender=true;
      context.workExec={...exec,name:'video_settings_render',arguments:{request:{...exec.arguments.request,operationId:result.value.operation_id}}};
    }
    const work=(tails.get(session)??Promise.resolve()).catch(()=>{}).then(async()=>{
      authority.check();hostCheck?.();
      if(typeof observeToolResult==='function')context.work=await observeToolResult(session,context.workExec??exec,result.value);
      authority.check();
      if(exec.name==='video_cards'&&!context.work&&!result.isError&&result.value?.ok!==false) {
        if(typeof resolveWorkResult!=='function')throw Error('AUTHORITY_REQUIRED');
        context.work=await resolveWorkResult(exec,result);
      }
      if(hostCheck) {
        hostCheck();const value=result.value,work=context.work,request=(context.workExec??exec).arguments?.request;
        if(result.isError===true||value?.schema_version!=='baishang-video-settings-render.v1'||work?.versionStatus!=='COMPLETED'||
          work.task.sessionId!==session.id||work.task.taskId!==request?.task?.taskId||value.session_id!==session.id||
          value.task_id!==work.task.taskId||value.operation_id!==request.operationId||work.work_ref.operationId!==request.operationId||
          work.work_ref.version!==value.version)throw Error('DELIVERY_WORK_BINDING_MISMATCH');
      }
      return produce(exec,result,context);
    });
    tails.set(session,work);pending.add(work);
    work.finally(()=>pending.delete(work)).catch(()=>{});
    return work;
  }
  // Native Host substeps have no PTC dispatch events. Correlate the live,
  // registry-owned parent token with its settled parent before presenting a card.
  function nativeCall(session,rootId) {
    if(session.id!==session.header?.id)return null;
    const calls=events(session).filter(e=>session.isOwnSeq(e.seq)&&e.type==='tool/call'&&e.data?.callId===rootId);
    return calls.length===1&&Number.isSafeInteger(calls[0].seq)&&calls[0].seq>=0&&calls[0].data.name==='produce_video'&&Number.isSafeInteger(calls[0].data.turn)&&calls[0].data.turn>=0?calls[0]:null;
  }
  function nativeResult(exec,result) {
    const session=exec.agent?.session;
    if(!session||typeof session.snapshotEvents!=='function'||typeof session.isOwnSeq!=='function')return;
    if(exec.name==='produce_video'&&exec.parent===undefined&&exec.callId===exec.rootCallId) {
      if(typeof exec.token!=='symbol'||Symbol.keyFor(exec.token)!==undefined||settledHostParents.has(exec.token))return;
      // The registry mints non-registered Symbols. Keep their terminal identity
      // weakly: a late child still holding that token can never become pending
      // again, while completed calls retain neither a capacity slot nor payload.
      settledHostParents.add(exec.token);
      const children=hostChildren.get(session),entry=children?.get(exec.token);
      children?.delete(exec.token);
      // With platforms produce_video keeps the publication's own status/overall and reports its fresh render apart in
      // `produced`; that report must carry the exact adopted receipt identity checked below. Publication is never DONE here.
      const production=result.value?.status==='DONE'?result.value:result.value?.produced?.adoptedOutput?result.value.produced:null;
      if(!entry?.exec||entry.conflict||result.isError===true||!production)return;
      const adopted=production.adoptedOutput;
      if(adopted){const {settledFailures,...identity}=adopted;if(!isDeepStrictEqual(identity,adoption(entry.result.value)))return;}
      if(entry.recovery&&!adopted||entry.failures?.some(f=>!adopted?.settledFailures?.includes(f.operationId)||!isDeepStrictEqual(f.task,adopted?.task)))return;
      const call=nativeCall(session,exec.callId),callPin=call&&digest(call);
      if(!call||callPin!==entry.callPin)return;
      const check=()=>{exec.signal?.throwIfAborted();entry.exec.signal?.throwIfAborted();
        if(nativeCall(session,exec.callId)===null||digest(nativeCall(session,exec.callId))!==callPin)throw Error('DELIVERY_EVENT_CONFLICT');};
      return enqueue(entry.exec,entry.result,session,call,call,check,{tool:call.data.name,platforms:declaredPlatforms(call)});
    }
    if(exec.name!=='video_settings_render'&&!recoveryRender(exec)||typeof exec.parent!=='symbol'||Symbol.keyFor(exec.parent)!==undefined||
      settledHostParents.has(exec.parent)||typeof exec.rootCallId!=='string'||
      !exec.callId.startsWith(exec.rootCallId+':host:')||!/^:[1-9][0-9]*$/.test(exec.callId.slice((exec.rootCallId+':host').length)))return;
    const call=nativeCall(session,exec.rootCallId);
    if(!call)return;
    let children=hostChildren.get(session);if(!children){children=new Map();hostChildren.set(session,children);}
    const previous=children.get(exec.parent);
    if(!previous&&children.size>=128)throw Error('DELIVERY_PENDING_LIMIT');
    const raw=result.value;
    if(result.isError===true&&!raw?.render&&!raw?.artifacts?.length&&!raw?.video&&!raw?.output_root&&!raw?.work_id&&!raw?.version&&
      raw?.schema_version!=='baishang-video-settings-render.v1'&&raw?.status!=='UNKNOWN'&&raw?.state!=='UNKNOWN'&&
      !['OUTCOME_UNKNOWN','RENDER_COMMIT_UNKNOWN','SUBMISSION_UNCERTAIN'].includes(result.error?.info?.code)){
      if(raw?.status==='FAILED'&&raw.processSettled===true)return;
      const operationId=exec.arguments?.request?.operationId;
      // A timeout alone is not proof. Only the original Host's later persisted
      // settled-attempt observation may discharge this pending failure.
      if(typeof operationId==='string'){
        const entry=previous??{callPin:digest(call),failures:[]};entry.failures??=[];
        const failure={operationId,task:structuredClone(exec.arguments?.request?.task)};
        if(!entry.failures.some(f=>isDeepStrictEqual(f,failure)))entry.failures.push(failure);
        if(entry.failures.length>80)entry.conflict=true;
        children.set(exec.parent,entry);return;
      }
    }
    if(recoveryRender(exec)&&raw?.ok===true&&raw.action==='retryPreparation')result={...result,value:raw.render};
    if(result.isError===true||result.value?.schema_version!=='baishang-video-settings-render.v1'){
      children.set(exec.parent,{conflict:true});return;
    }
    const pin=digest({task:exec.arguments?.request?.task,receipt:adoption(result.value)});
    if(previous?.exec){if(previous.pin!==pin||!isDeepStrictEqual(previous.result.value,result.value))previous.conflict=true;return;}
    children.set(exec.parent,{...previous,pin,callPin:digest(call),recovery:recoveryRender(exec),exec:{...exec,arguments:structuredClone(exec.arguments)},result:{...result,value:structuredClone(result.value)}});
  }
  return {
    // R71: a previously committed render receipt can restore its missing native card without a model turn or render.
    // The turn comes from the actual original journal, never from the newest conversation or an inferred task.
    async presentRecovered(session,completion) {
      if(closing)throw Error('DELIVERY_SERVICE_CLOSED');
      const pendingWork=(tails.get(session)??Promise.resolve()).catch(()=>{}).then(async()=>{
        const {work,receipt,eventId,signal}=completion;
        if(!work?.work_ref||receipt?.schema_version!=='baishang-video-settings-render.v1'||typeof eventId!=='string'
          ||work.task.sessionId!==session.id||receipt.work_id!==work.work_ref.workId||receipt.version!==work.work_ref.version)
          throw Error('DELIVERY_RECOVERY_BINDING_INVALID');
        if(await completion.alreadyDelivered?.())return;
        const own=events(session).filter(event=>session.isOwnSeq(event.seq));
        const calls=own.filter(event=>event.type==='tool/call');
        const operationId=receipt.operation_id;
        let call=calls.find(event=>['video_settings_render','video_cards'].includes(event.data?.name)
          &&(event.data.callId===operationId||event.data.arguments?.request?.operationId===operationId));
        if(!call&&/:host:[1-9][0-9]*$/u.test(operationId)) {
          const parentId=operationId.replace(/:host:[1-9][0-9]*$/u,'');
          call=calls.find(event=>event.data?.name==='produce_video'&&event.data.callId===parentId);
        }
        if(!Number.isSafeInteger(call?.data?.turn))throw Error('DELIVERY_RECOVERY_SOURCE_MISSING');
        const authority=captureAuthority(session.id);
        const assertCurrent=async()=>{signal?.throwIfAborted();authority.check();await work.access.assertCurrent();authority.check();};
        await assertCurrent();
        const exec={name:'host_delivery_repair',callId:eventId,arguments:{}};
        const presented=await produce(exec,{value:structuredClone(receipt),isError:false},{session,cwd:work.cwd,taskId:work.task.taskId,
          turn:call.data.turn,callSeq:call.seq,authority,work,hostRender:true,assertCurrent,
          outerTool:call.data.name,plannedPlatforms:declaredPlatforms(call)});
        await assertCurrent();
        return presented??null;
      });
      tails.set(session,pendingWork);pending.add(pendingWork);
      pendingWork.finally(()=>pending.delete(pendingWork)).catch(()=>{});
      return pendingWork;
    },
    async replayGeneration(session,completion) {
      if(closing)throw Error('DELIVERY_SERVICE_CLOSED');
      if(completion.work?.task?.sessionId!==session.id||typeof completion.assertCurrent!=='function')
        throw Error('GENERATION_DELIVERY_BINDING_INVALID');
      await completion.assertCurrent();
      const previous=events(session).filter(event=>session.isOwnSeq(event.seq)).map(productionRecordFromEvent)
        .find(record=>record?.work_ref?.workId===completion.work.work_ref.workId&&
          ['host_generation_delivery','host_generation_postprocess'].includes(record.production.tool)&&
          record.production.call_id==='generation-delivery-'+digest([completion.durableJobId,record.work_ref])&&
          !(completion.retryPostprocess===true&&record.status==='PRODUCTION_FAILED'));
      if(!previous)return false;
      if(typeof flush!=='function')throw Error('DURABILITY_UNAVAILABLE');
      await flush(session);await completion.assertCurrent();return true;
    },
    // Host ledger completion is a native delivery event, never a fabricated tool call.
    presentGeneration(session,completion) {
      if(closing)throw Error('DELIVERY_SERVICE_CLOSED');
      const pendingWork=(tails.get(session)??Promise.resolve()).catch(()=>{}).then(async()=>{
        const {work,value,request,originalOperationId,durableJobId}=completion;
        if(typeof completion.assertCurrent!=='function'||work?.task?.sessionId!==session.id||
          work.versionStatus!=='COMPLETED'||typeof originalOperationId!=='string'||typeof durableJobId!=='string')
          throw Error('GENERATION_DELIVERY_BINDING_INVALID');
        await completion.assertCurrent();
        const own=events(session).filter(event=>session.isOwnSeq(event.seq));
        let source=own.find(event=>(event.type==='tool/call'&&event.data?.callId===originalOperationId||
          event.type==='tool/ptc-dispatch-start'&&event.data?.subCallId===originalOperationId)&&event.data?.name==='ark_generation_prepare');
        // seedance_generate invokes Host substeps through tools.execute; only
        // run_code emits PTC substep events. Its stored preparation operation
        // still carries the exact parent call ID plus the Host sequence.
        if(!source&&/:host:[1-9][0-9]*$/.test(originalOperationId)){
          const parentId=originalOperationId.replace(/:host:[1-9][0-9]*$/,'');
          source=own.find(event=>(event.type==='tool/call'&&event.data?.callId===parentId||
            event.type==='tool/ptc-dispatch-start'&&event.data?.subCallId===parentId)&&event.data?.name==='seedance_generate');
        }
        const call=source?.type==='tool/ptc-dispatch-start'
          ?own.find(event=>event.type==='tool/call'&&event.data?.callId===source.data.rootCallId&&event.seq<source.seq):source;
        if(!Number.isSafeInteger(call?.data?.turn))throw Error('GENERATION_DELIVERY_SOURCE_MISSING');
        if(request?(value?.schema_version!=='baishang-video-settings-render.v1'||value.operation_id!==request.operationId)
          :!['ark-generation-completion.v1','ark-generation-completion.v2'].includes(value?.schema_version)||value.state!=='SUCCEEDED')
          throw Error('GENERATION_DELIVERY_RESULT_INVALID');
        const callId='generation-delivery-'+digest([durableJobId,work.work_ref]);
        const exec={name:request?'host_generation_postprocess':'host_generation_delivery',callId,
          arguments:request?{request}:{}};
        const authority=captureAuthority(session.id);
        const result={value,...(completion.error?{isError:true,error:{info:{code:completion.error.code}}}:{})};
        const presented=await produce(exec,result,{session,cwd:work.cwd,taskId:work.task.taskId,turn:call.data.turn,callSeq:source.seq,
          authority,work,hostGeneration:!request,hostRender:Boolean(request),assertCurrent:completion.assertCurrent});
        await completion.assertCurrent();
        return presented??null;
      });
      tails.set(session,pendingWork);pending.add(pendingWork);
      pendingWork.finally(()=>pending.delete(pendingWork)).catch(()=>{});
      return pendingWork;
    },
    observe(exec,result) {
      if(closing)return;
      if(exec.name==='produce_video')return nativeResult(exec,result);
      if(recoveryRender(exec))return nativeResult(exec,result);
      if(!WATCHED.has(exec.name)||!exec.agent?.session)return;
      if(exec.name==='video_settings_render'&&exec.parent!==undefined&&nativeCall(exec.agent.session,exec.rootCallId))
        return nativeResult(exec,result);
      if(exec.name==='video_cards') {
        const action=exec.arguments?.request?.action;
        if(!['repair','reviseSubtitle','resumeGeneration'].includes(action))return;
        const schema=action==='resumeGeneration'?'ark-generation-completion.v1':'baishang-video-settings-render.v1';
        // Failed requests resolve only through their original committed operation.
        if(!result.isError&&result.value?.ok!==false&&!(action==='resumeGeneration'?['ark-generation-completion.v1','ark-generation-completion.v2']:[schema]).includes(result.value?.schema_version))return;
      }
      const session=exec.agent.session;
      if (typeof session.snapshotEvents!=='function'||typeof session.isOwnSeq!=='function') return;
      const own=events(session).filter(e=>session.isOwnSeq(e.seq));
      let call=own.findLast(e=>e.type==='tool/call'&&e.data?.callId===exec.callId&&e.data?.name===exec.name), start=call;
      if(exec.parent!==undefined) {
        start=own.findLast(e=>e.type==='tool/ptc-dispatch-start'&&e.data?.subCallId===exec.callId&&e.data?.name===exec.name&&e.data?.rootCallId===exec.rootCallId);
        call=start&&own.findLast(e=>e.type==='tool/call'&&e.seq<start.seq&&e.data?.callId===exec.rootCallId&&e.data?.name==='run_code');
      }
      if (!call) return;
      return enqueue(exec,result,session,call,start);
    },
    async close() {closing=true;await Promise.allSettled(pending);}
  };
}
