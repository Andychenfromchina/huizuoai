import {createEditorHandler,EDITOR_ROUTE} from './editor-http.js';
import { digest } from './work-store.js';
import { createAutomaticDelivery } from './auto-delivery.js';
import { createActionHandler, createDownloadHandler, ACTION_ROUTE, DOWNLOAD_ROUTE } from "./http.js";
import { DeliveryResultError, createDeliveryPathPolicy } from "./files.js";
import { createDeliveryRegistry } from "./registry.js";
import { createDeliveryResultRefresher, createDeliveryResultTool, createProofreadCommand } from "./tool-definition.js";
import { createDeliveryPreparationRunner, createValidatorRunner } from "./validator.js";
import { deliveryResultsProjectionDefinition } from "./projection.js";
import { createVideoWorks } from './work-service.js';
import { readColdSessionLog } from '../../../../../core/packages/session-query/session-query/lib/index.js';

export const name = "baishang-delivery-results";
export const inject = ["tools", "webServer"];

function postprocessFailure(error) {
  const code=/^[A-Z][A-Z0-9_]{0,99}$/.test(error?.code??'')?error.code:'GENERATION_POSTPROCESS_FAILED';
  const stage=error?.details?.stage;
  return {code,...(code==='RENDER_TIMEOUT'&&/^(?:asr|probe|editing|ingest\.(?:initial|memo|input-pins|worker|response|media-pins|identity-before|inspect-original|inspect-working|compare-media|final-pins|identity-after))$/.test(stage??'')?{details:{stage}}:{})};
}

const serviceIdentity = value => value?.[Symbol.for('cordis.original')] ?? value;

// Reuse the original frozen job and the ordinary renderer. No agent turn or tool
// result is invented when the Host finishes after the model has already replied.
export async function deliverGeneratedWork(ctx,works,automatic,completion) {
  const {task}=completion.work,session=ctx.get('sessions')?.get(task.sessionId);
  const bindings=ctx.get('videoSettingsBindings'),settings=ctx.get('videoSettings');
  const check=async()=>{
    await completion.assertCurrent();completion.signal?.throwIfAborted();
    if(!session||ctx.get('sessions')?.get(task.sessionId)!==session||
      serviceIdentity(ctx.get('videoSettingsBindings'))!==serviceIdentity(bindings)||
      serviceIdentity(ctx.get('videoSettings'))!==serviceIdentity(settings))
      throw new DeliveryResultError('SOURCE_CHANGED','原交付会话或服务已变化',409);
  };
  await check();
  if(!completion.retryPostprocess&&!completion.selectionRequest&&await automatic.replayGeneration(session,{...completion,assertCurrent:check}))return;
  let selected=completion;
  try {
    if(typeof bindings?.prepareGenerationPostprocess!=='function')
      throw new DeliveryResultError('GENERATION_POSTPROCESS_UNAVAILABLE','本地后期入口暂不可用',409);
    // A stored selection request keeps its dialogue pin; the binding re-derives that pin from the original durable job
    // before the engine will accept it, also after a restart.
    const prepared=completion.selectionRequest&&!completion.selectionRequest.lockedDialogue?null
      :await bindings.prepareGenerationPostprocess(completion.durableJobId,{sessionId:task.sessionId,signal:completion.signal});
    const plan=completion.selectionRequest?{request:completion.selectionRequest}:prepared;
    if(completion.retryPostprocess===true&&!completion.selectionRequest) {
      if(!plan.request)throw new DeliveryResultError('GENERATION_POSTPROCESS_UNAVAILABLE','原请求没有可恢复的字幕封面计划',409);
      if(!plan.request.operationId.endsWith('-recovery-1'))plan.request={...plan.request,operationId:plan.request.operationId+'-recovery-1'};
    }
    await check();
    if(plan.request) {
      if(typeof settings?.renderGenerationPostprocess!=='function')
        throw new DeliveryResultError('GENERATION_POSTPROCESS_UNAVAILABLE','本地后期入口暂不可用',409);
      const response=await settings.renderGenerationPostprocess(plan.request,{sessionId:task.sessionId},
        {signal:completion.signal,assertCurrent:check,...(completion.restoreCoverFrameAdmission===true?{restoreCoverFrameAdmission:true}:{})});await check();
      if(response?.ok!==true)throw Object.assign(Error('GENERATION_POSTPROCESS_FAILED'),postprocessFailure(response?.error));
      if(response.action==='selectionPrepared') {
        const selection=response.selection,{ownerEpoch:_epoch,...request}=plan.request;
        if(!selection||selection.operationId!==plan.request.operationId||digest(selection.task)!==digest(task)
          ||digest(selection.request)!==digest(request))
          throw new DeliveryResultError('SELECTION_PREPARATION_CHANGED','原素材分析绑定不匹配',409);
        // This is an actual preparation, not a completed render. The WorkStore
        // consumer verifies readPreparation and persists the waiting claim.
        await check();return response;
      }
      const value=response.render;
      if(value?.schema_version!=='baishang-video-settings-render.v1'||value.operation_id!==plan.request.operationId||
        value.work_id!==completion.work.work_ref.workId||value.session_id!==task.sessionId||value.task_id!==task.taskId)
        throw new DeliveryResultError('POSTPROCESS_RESULT_UNVERIFIED','本地后期尚未返回原操作的成片回执',409);
      const work=await works.resolveToolResult(value.work_id,value.version,{sessionId:task.sessionId},value);await check();
      selected={...completion,work,value,request:plan.request};
    }
  } catch(error) {
    // A genuine rendering failure is visible with the original source retained.
    // Revoked authority or cancellation must still prevent any presentation.
    await check();
    selected={...completion,error:postprocessFailure(error)};
  }
  if(completion.retryPostprocess===true&&selected.error)
    throw Object.assign(Error(selected.error.code),selected.error);
  await automatic.presentGeneration(session,{...selected,assertCurrent:check});
  await check();
  return selected.value;
}

// Local-only adapter. The Engine remains the owner of saved requests, process
// settlement, snapshot checks and actual ASR/render execution.
export function createOriginalPostprocessService(ctx) {
  const invoke=async(action,input,control)=>{
    const settings=ctx.get('videoSettings'),identity=serviceIdentity(settings);
    await control.assertCurrent();control.signal?.throwIfAborted();
    if(typeof settings?.call!=='function')throw new DeliveryResultError('POSTPROCESS_RETRY_UNAVAILABLE','本地恢复入口不可用',503);
    const request={action,ownerEpoch:input.ownerEpoch,task:input.task,operationId:input.operationId,
      ...(action==='retryPreparation'?{expectedAttemptId:input.expectedAttemptId}:{})};
    const response=await settings.call(request,control.signal);
    await control.assertCurrent();control.signal?.throwIfAborted();
    if(serviceIdentity(ctx.get('videoSettings'))!==identity)throw new DeliveryResultError('POSTPROCESS_SERVICE_CHANGED','本地恢复服务已变化',409);
    return response;
  };
  return {inspect:(input,control)=>invoke('readPreparation',input,control),retry:(input,control)=>invoke('retryPreparation',input,control)};
}

export function apply(ctx, config = {}) {
  const pathPolicy = createDeliveryPathPolicy(config);
  const registry = createDeliveryRegistry({
    pathPolicy,
    maxEntries: config.maxEntries,
    ttlMs: config.tokenTtlMs
  });
  const originalPostprocess=createOriginalPostprocessService(ctx);
  const works=createVideoWorks({getBindings:()=>ctx.get('videoSettingsBindings'),sessionQuery:()=>ctx.get('sessionQuery'),sessionQueryRegistration:()=>ctx.reflect._getImpl('sessionQuery'),registry,workspaceRoot:config.workspaceRoot,publishReceiptRoot:config.publishReceiptRoot,pathPolicy,
    sessionInstance:id=>ctx.get('sessions')?.get(id),
    getPostprocessService:()=>originalPostprocess,
    async recoverCardPresentation(request) {
      const session=ctx.get('sessions')?.get(request.sessionId);
      if(!session)throw new DeliveryResultError('SOURCE_SESSION_NOT_LOADED','原会话尚未打开，暂时只保留恢复记录。',409);
      const value=request.receipt??request.generation;
      const work=await works.resolveToolResult(request.workId,request.version,undefined,value);
      if(request.generation)return automatic.presentGeneration(session,{work,value,durableJobId:request.durableJobId,
        originalOperationId:request.operationId,assertCurrent:async()=>{request.signal?.throwIfAborted();await work.access.assertCurrent();}});
      return automatic.presentRecovered(session,{...request,work});
    },
    onGenerationDelivered:completion=>deliverGeneratedWork(ctx,works,automatic,completion),
    getGenerationService:()=>ctx.get('arkGenerationDurable'),
    getGenerationServiceRegistration:()=>ctx.reflect._getImpl('arkGenerationDurable'),
    async captureGenerationDelivery(durableJobId,control) {
      const service=ctx.get('arkGenerationResume'),registration=ctx.reflect._getImpl('arkGenerationResume'),identity=serviceIdentity(service);
      if(!registration||typeof service?.captureDelivery!=='function')throw new DeliveryResultError('GENERATION_DELIVERY_UNAVAILABLE','生成结果尚未接入作品登记',409);
      const check=()=>{
        control.assertCurrent();control.signal?.throwIfAborted();
        if(ctx.reflect._getImpl('arkGenerationResume')!==registration||serviceIdentity(ctx.get('arkGenerationResume'))!==identity||
          serviceIdentity(registration.value)!==identity)throw new DeliveryResultError('SOURCE_CHANGED','原生成服务已变化',409);
      };
      check();
      const authority=await service.captureDelivery(durableJobId,{signal:control.signal,assertCurrent:check});check();
      if(!authority||!['check','assertCurrent','assertFiles'].every(key=>typeof authority[key]==='function'))
        throw new DeliveryResultError('GENERATION_DELIVERY_UNAVAILABLE','原生成登记权限不可用',409);
      return {...authority,
        check(){check();if(authority.check()!==undefined)throw new DeliveryResultError('SOURCE_CHANGED','原生成登记权限已变化',409);check();},
        async assertCurrent(){check();await authority.assertCurrent();check();},
        async assertFiles(files){check();await authority.assertFiles(files);check();}
      };
    },
    async readRecoverySession(sessionId,{signal,check}) {
      const sessions=ctx.get('sessions'),persistence=ctx.get('sessionPersistence'),live=sessions?.get(sessionId);
      const sessionsIdentity=serviceIdentity(sessions),persistenceIdentity=serviceIdentity(persistence);
      if(!sessions||typeof persistence?.captureAdmission!=='function')throw new DeliveryResultError('RECOVERY_UNAVAILABLE','会话持久化尚不可用',503);
      const admission=persistence.captureAdmission();
      const assertCurrent=(header,failure)=>{
        check();signal?.throwIfAborted();
        if(serviceIdentity(ctx.get('sessions'))!==sessionsIdentity||serviceIdentity(ctx.get('sessionPersistence'))!==persistenceIdentity||live&&sessions.get(sessionId)!==live)
          throw new DeliveryResultError('SOURCE_CHANGED','原会话读取服务已变化',409);
        persistence.assertAdmission(admission,header,failure);
      };
      assertCurrent(live?.header);
      if(live&&!await sessions.flush(live))throw new DeliveryResultError('DURABILITY_UNAVAILABLE','会话持久化尚不可用',503);
      assertCurrent(live?.header);
      return readColdSessionLog(persistence,sessionId,signal,{admission,assertCurrent});
    }});
  ctx.provide('videoWorks',works);
  ctx.inject(['commands'], active => active.commands.register(createProofreadCommand(works)));
  const automatic = createAutomaticDelivery(registry, {pathPolicy,readGoal: agent => ctx.get('goals')?.get(agent),
    captureAuthority:(sessionId)=>works.captureReadAuthority({sessionId}),
    observeToolResult:(session,exec,value)=>works.observeToolResult(session,exec,value),
    linkPresentation:(session,record,exec,value)=>works.linkPresentation(session,record,exec,value),
    onCardDelivered:(session,record)=>works.notifyCardDelivered({taskId:record.task_id,workId:record.work_ref.workId,version:record.work_ref.version}),
    flush:async session=>{if(!await ctx.get('sessions')?.flush(session))throw new DeliveryResultError('DURABILITY_UNAVAILABLE','会话持久化尚不可用',503);}
  });
  ctx.on('tools/result', (exec, result) => automatic.observe(exec, result));
  // T6-PRELOAD-01 (r5): once the member is back, the one card this member really opened last is
  // prepared early. The entry is never delayed: the preparation runs in the background, grants
  // nothing and issues no link, and the member's own later read continues the same proof.
  const prepareSelectedTarget=()=>{void works.prepareSelectedTarget?.().catch(()=>{});};
  ctx.on('internal/service',name=>{if(name==='membershipSession'){void works.sweepDeliveryChecks().catch(()=>{});prepareSelectedTarget();}});
  ctx.on('membership-session/display-updated',()=>{prepareSelectedTarget();});
  // The member can also be restored before this plugin is loaded. The membership service is
  // already there then, so the one card this member really opened last is prepared now.
  // The entry is never delayed and the preparation still grants nothing and issues no link.
  if(ctx.get('membershipSession'))prepareSelectedTarget();
  const validateDeliveryInput = createValidatorRunner(config,{pathPolicy});
  let prepareDeliveryInput;
  try { prepareDeliveryInput = createDeliveryPreparationRunner(config, validateDeliveryInput); }
  catch (error) {
    // Preparation configuration must not disable read-only historical recovery.
    // New executions fail explicitly; never fall back to the legacy execute path.
    prepareDeliveryInput = async () => { throw error; };
  }
  ctx.tools.register(createDeliveryResultTool(registry, validateDeliveryInput, prepareDeliveryInput,
    {captureAuthority:(sessionId)=>works.captureReadAuthority({sessionId})}));
  const refreshRecord = createDeliveryResultRefresher(registry, validateDeliveryInput, (request, signal) => {
    const query = ctx.get("sessionQuery");
    if (typeof query?.readEvent !== "function") {
      throw new DeliveryResultError("RECOVERY_UNAVAILABLE", "会话读取服务尚不可用，暂不能恢复交付文件", 503);
    }
    return query.readEvent(request, signal);
  }, {pathPolicy,captureAuthority:signal=>works.captureReadAuthority(undefined,signal)});
  ctx.effect(() => {
    const disposeEditor = ctx.webServer.register({kind:'prefix',path:EDITOR_ROUTE,
      handler:createEditorHandler({captureAuthority:()=>works.captureReadAuthority()})});
    const disposeAction = ctx.webServer.register({
      kind: "exact",
      path: ACTION_ROUTE,
      handler: createActionHandler(registry, { refreshRecord, relocateFile:(request,signal)=>works.relocateFile(request,signal), resolvePlayback:(request,signal)=>works.playbackFile(request,signal), captureAuthority:signal=>works.captureReadAuthority(undefined,signal) })
    });
    const disposeDownload = ctx.webServer.register({
      kind: "prefix",
      path: DOWNLOAD_ROUTE,
      handler: createDownloadHandler(registry)
    });
    return async () => {
      await works.close();
      await automatic.close();
      disposeEditor?.();
      disposeAction?.();
      disposeDownload?.();
      registry.clear();
    };
  }, "baishang-delivery-results: verified local delivery actions");
  ctx.inject(["sessionProjections"], (projectionCtx) => {
    projectionCtx.sessionProjections.register(deliveryResultsProjectionDefinition);
  });
}
