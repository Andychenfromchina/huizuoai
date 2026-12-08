import {resolveEditedCover} from './cover-editor.mjs';
import {postprocessIntent, classifyTaskInstruction, TASK_INSTRUCTION} from './agent-host/lib/same-task.mjs';
import { sameIdentity } from './input/packages/dsh-delivery-results/lib/same-identity.js';
import {validateGenerationStatus} from './input/packages/dsh-delivery-results/lib/generation-status.js';
import {mountReadiness} from './readiness.mjs';
import {matchCharacterSelector} from './input/packages/dsh-character-settings/lib/role-store.js';
/** App-owned bindings for the shared video settings engine. No caller-selected runtime modules. */
import { createHash, randomUUID } from 'node:crypto';
import { constants, mkdirSync, lstatSync, openSync, closeSync, fstatSync, readSync, readFileSync, realpathSync } from 'node:fs';
import { readdir, lstat, mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { release } from 'node:os';
import z from '@deepseek-ai/schemastery';
import yaml from 'js-yaml';
import { readPreparationFile } from './input/packages/dsh-ark-generation/lib/prepare.js';
import { resolvePresentation, generationPostprocessSpec } from './input/packages/dsh-ark-generation/lib/seedance-contract-v6.js';
import { symbols } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { readMediaReadiness, prewarmMediaReadiness, getVideoSettingsCapabilities, getVideoSettingsFontCatalog, checkVideoFontCoverage, renderVideoSettings, renderRequestSha256, runVideoSettingsProcess, requiresVideoExecution, prepareVideoSettings, retainStoppedRender } from './input/packages/dsh-local-media-drawing/video-settings.mjs';
import { createLocalAsrAdapter, matchesSealedAsrRoles } from './input/preset/skills/video-ip-editing/scripts/asr-adapter.mjs';
import { DELIVERY_PROJECTION_KEY, validDeliveryProjectionRecord, deliveryProjectionRecordFromEvent } from './input/packages/dsh-delivery-results/lib/projection.js';
import { createHostRuns } from './input/guard/lib/host-runs.js';
import { fileProtection, selectedOutputRoot, assertUserPath } from './input/guard/lib/policy.js';
import { createGenerationPlanBindings } from './input/packages/dsh-character-settings/lib/plan.js';
import { selectOriginalRun } from './agent-host/lib/pipelines.mjs';
import { continuationIntent } from './agent-host/lib/same-task.mjs';
import { sessionHandle } from './agent-host/lib/telemetry.mjs';
import { readArkTaskSource, createArkSessionAuthority } from './input/packages/dsh-ark-generation/lib/tools.js';
import { taskQuestionAnswers, taskQuestionText } from './input/packages/dsh-delivery-results/lib/task-question-source.js';
import { readCompletedGenerationIngest } from './input/packages/dsh-delivery-results/lib/files.js';
import { taskExecutionFor, taskSettingsAccessor } from './agent-host/lib/task-settings.mjs';
import { subtitleDisplayProjection, displayTextWithoutPunctuation } from './input/packages/dsh-delivery-results/lib/work-store.js';
import { simplifiedDisplayText, simplifiedDisplayTexts } from './input/packages/dsh-delivery-results/lib/simplified-display.js';

import { validateIngestBinding } from './input/packages/dsh-local-media-drawing/ingest-closure.mjs';
import { writePublicationManifest, readPublicationBytes, publicationFileIdentity } from './input/packages/dsh-delivery-results/lib/artifact-publication.js';
import { collectArtifactFiles, createWriterControl } from './input/packages/dsh-local-media-drawing/writer-control.mjs';
import { createMediaComposition } from './input/packages/dsh-local-media-drawing/media-composition.mjs';
import { createMediaIngest, isIngestInitialPreflightRejection, proveIngestDiskSettlement, createVerifiedIngestPins, verifyArchivedReportCache, archivedWriterRenderer, originalDesktopTranscode } from './input/packages/dsh-local-media-drawing/media-ingest.mjs';
import { INPUT_OPTIONS, sourceIsHdr } from './input/packages/dsh-local-media-drawing/ingest-contract.mjs';
import { estimateMediaImport, estimateIngestDisk, estimateMediaDisk, checkMediaDisk, recheckMediaDisk, estimateRenderBudget } from './input/packages/dsh-local-media-drawing/media-disk.mjs';

// Peer operations may join after this operation's preflight. Keep our original
// identities first, capture the current peers, then use the unchanged strict
// disk checker for every path and the combined per-volume byte requirement.
export function recheckActiveMediaDisk(plans, previous, check = () => {}, concurrentPlans = []) {
  const identities = [...previous.identities];
  for (const plan of concurrentPlans) for (const {path} of plan.destinations) {
    check();
    let info; try { info = lstatSync(path); } catch { fail('EDIT_DISK_SPACE_CHECK_FAILED'); }
    check(); identities.push({path, device:String(info.dev), inode:String(info.ino)});
  }
  return recheckMediaDisk([...plans, ...concurrentPlans], {...previous, identities}, check);
}

export const name = 'baishang-video-settings-bindings';
export const inject = ['sessions', 'agents', 'attachments', 'fileUploads', 'sessionProjections'];
const binary = () => z.object({ path: z.string().required(), sha256: z.string().pattern(/^[a-f0-9]{64}$/).required() }).required();
export const Config = z.object({ root: z.string().required(), userData: z.string(), runtime: z.object({ ffmpeg: binary(), ffprobe: binary() }).required(),
  ingest: z.any(),
  asr: z.object({ runtimeManifest: binary(), worker: binary(), producer: binary() }),
  pathProtection: z.object({ workspaceRoot: z.string().required(), appDataRoot: z.string(), readOnlyPaths: z.array(z.string()), readProtectedPaths: z.array(z.string()) }) });
const error = code => Object.assign(new Error(code), { code });
const fail = code => { throw error(code); };
const absolute = value => typeof value === 'string' && isAbsolute(value) && resolve(value) === value && !value.includes('\0');
const ownerMatches = (left, right) => left?.platformOrigin === right?.platformOrigin && left?.memberId === right?.memberId;
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const digest = value => createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
// Cordis returns a fresh scope proxy for Service instances; compare the provided implementation.
const serviceIdentity = value => value?.[symbols.original] ?? value;
const privateFree = value => Array.isArray(value) ? value.map(privateFree) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([key]) => !/(?:credential|provider_?binding|secret|password|authorization|cookie|base_?url)/i.test(key)).map(([key, item]) => [key, privateFree(item)])) : value;

// Pin this operation to the same task snapshot during chunk checks.
function taskSnapshotPin(ctx) {
  const global = globalThis[Symbol.for('huizuo.task-settings.scope.v1')];
  let service; try { service = ctx.get('taskSettings'); } catch { service = undefined; }
  const scope = global?.schema === 'huizuo-task-settings.v1' ? global : service;
  const pinned = scope?.current?.();
  if (!pinned || typeof pinned.sha256 !== 'string') return () => {};
  const sha = pinned.sha256;
  return () => { const now = scope.current?.(); if (now !== pinned || now?.sha256 !== sha) fail('TASK_SETTINGS_DRIFT'); };
}

// A thrown tool error has no result value from which automatic delivery could derive a task ID.
function defaultSessionFailure(record, session, events) {
  if (record.task_id !== session.id || record.status !== 'PRODUCTION_FAILED' || record.work_ref || record.production?.render) return false;
  const tool = record.production?.tool, callId = record.production?.call_id;
  const calls = events.filter(event => event.seq < record.seq && event.data?.name === tool &&
    (event.type === 'tool/call' && event.data.callId === callId || event.type === 'tool/ptc-dispatch-start' && event.data.subCallId === callId));
  if (calls.length !== 1) return false;
  const call = calls[0];
  let args, failed;
  if (call.type === 'tool/call') {
    try { args = JSON.parse(call.data.arguments); } catch { return false; }
    const results = events.filter(event => event.type === 'tool/result' && event.seq > call.seq &&
      event.data?.message?.source?.callId === callId && event.data.turn === call.data.turn && event.data.step === call.data.step);
    if (results.length !== 1) return false;
    const message = results[0].data.message, block = message.content?.[0];
    failed = message.role === 'user' && message.source.kind === 'tool' && block?.type === 'tool-result' && block.toolCallId === callId && block.isError === true;
  } else {
    if (!events.some(event => event.type === 'tool/call' && event.seq < call.seq && event.data?.name === 'run_code' && event.data.callId === call.data.rootCallId)) return false;
    args = call.data.arguments;
    const results = events.filter(event => event.type === 'tool/ptc-dispatch' && event.seq > call.seq &&
      event.data?.subCallId === callId && event.data.name === tool && event.data.rootCallId === call.data.rootCallId);
    failed = results.length === 1 && results[0].data.isError === true;
  }
  return failed && args && typeof args === 'object' && !Array.isArray(args) &&
    !['taskId', 'jobPath', 'manifestPath'].some(key => Object.hasOwn(args, key)) && !args.request?.task;
}

/** The packaged ASR native runtime requires macOS 14; other video capabilities keep their existing gate. */
export function assertAsrPlatform(platform, kernelRelease) {
  if (platform !== 'darwin') fail('ASR_RUNTIME_PLATFORM_MISMATCH');
  if (typeof kernelRelease !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(kernelRelease) || Number(kernelRelease.split('.')[0]) < 23) fail('ASR_MACOS_14_REQUIRED');
}

function mediaKind(name, bytes) {
  const extension = extname(name).toLowerCase();
  const named = ['.png', '.jpg', '.jpeg', '.webp'].includes(extension) ? 'image'
    : ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.lrf'].includes(extension) ? 'video'
    : ['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg'].includes(extension) ? 'audio' : undefined;
  const image = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    || (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP');
  const atom = bytes.toString('ascii', 4, 8), brand = bytes.toString('ascii', 8, 12);
  const audio = (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE')
    || bytes.toString('ascii', 0, 3) === 'ID3' || bytes.toString('ascii', 0, 4) === 'fLaC'
    || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)
    || (atom === 'ftyp' && (brand.startsWith('M4A') || brand.startsWith('M4B')))
    || (named === 'audio' && (bytes.toString('ascii', 0, 4) === 'OggS' || atom === 'ftyp'));
  const video = bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    || (atom === 'ftyp' && !['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand))
    || ['moov', 'mdat', 'wide'].includes(atom);
  const detected = image ? 'image' : audio ? 'audio' : video ? 'video' : undefined;
  if (named && detected && named !== detected) fail('INVALID_SOURCE');
  // This classifies intake; the fixed renderer still validates and decodes the exact bytes.
  return detected ?? named ?? fail('INVALID_SOURCE');
}

/** Shared local readiness for settings and Agent. No credential values or provider calls. */
export async function readGenerationReadiness(ctx, { captured, signal, assertCurrent, verifyFFmpeg, selectedRoles, onComponent, rendererOnly = false }) {
  const check = () => {
    captured.assertCurrent(); signal?.throwIfAborted(); assertCurrent();
  };
  const wait = async fn => { check(); const value = await fn(); check(); return value; };
  const ready = () => ({ state: 'ready', code: null });
  const blocked = code => ({ state: 'blocked', code });
  const unknown = code => ({ state: 'unknown', code });
  const [providers, roles, generation] = rendererOnly ? [] : ['arkProviderConfigs','characterSettings','arkGenerationSettings'].map(name=>ctx.get(name));
  const result = { schemaVersion: 1, localState: 'blocked',
    provider: unknown('PROVIDER_SERVICE_UNAVAILABLE'), credential: unknown('CREDENTIAL_PRESENCE_UNKNOWN'),
    roles: { ...unknown('ROLE_SERVICE_UNAVAILABLE'), readyCount: 0, totalCount: 0 },
    policy: unknown('GENERATION_POLICY_UNAVAILABLE'), catalog: unknown('GENERATION_CATALOG_UNAVAILABLE'),
    ffmpeg: unknown('FFMPEG_UNAVAILABLE'), providerVerification: 'NOT_RUN' };
  let binding;
  if (typeof providers?.read === 'function') {
    try {
      onComponent?.('provider');
      const catalog = await wait(() => providers.read(captured));
      const profile = Array.isArray(catalog?.providers) ? catalog.providers.find(item => item.id === catalog.defaultConfigId) : null;
      result.provider = profile ? ready() : blocked('PROVIDER_REQUIRED');
      result.credential = profile?.credential?.configured === true ? ready()
        : profile?.credential?.configured === false ? blocked('CREDENTIAL_NOT_CONFIGURED') : unknown('CREDENTIAL_PRESENCE_UNKNOWN');
      if (profile && result.credential.state === 'ready') {
        if (typeof providers.resolveActiveSelection !== 'function') result.provider = blocked('PROVIDER_BINDING_UNAVAILABLE');
        else binding = await wait(() => providers.resolveActiveSelection({
          configId: profile.id, revision: profile.revision, model: profile.model, endpointId: profile.endpointId ?? null
        }, captured));
      }
    } catch { check(); result.provider = blocked('PROVIDER_BINDING_UNAVAILABLE'); }
  }
  if (typeof roles?.read === 'function' && (selectedRoles === undefined || selectedRoles.length)) {
    try {
      onComponent?.('role_assets');
      const catalog = await wait(() => roles.read(captured, binding));
      if (!Array.isArray(catalog?.config?.characters)) fail('ROLE_SERVICE_UNAVAILABLE');
      // One judgement for every role. A role that carries its own readiness was already checked against the active
      // binding (builtin assets and public selections). A manual role carries none: its assets stand on their own, and a
      // stale stored binding is re-bound and then access-verified by the preparation plan (ROLE_CONFIG_EXCLUDED /
      // ROLE_ASSET_ACCESS_UNVERIFIED), so a binding difference is not an asset defect here.
      const roleUsable = role => role.readiness ? role.readiness.local?.state === 'ready' : role.videoReady === true;
      const totalCount = catalog.config.characters.length;
      const readyCount = binding ? catalog.config.characters.filter(roleUsable).length : 0;
      result.roles = { ...(!totalCount || readyCount ? ready() : !binding
        ? unknown('PROVIDER_BINDING_UNAVAILABLE') : blocked('ROLE_ASSETS_INCOMPLETE')), readyCount, totalCount };
      if (selectedRoles) result.roles.selected = selectedRoles.map(name => {
        let role; try { role = matchCharacterSelector(catalog.config.characters, name); } catch { return {subject:name,...blocked('ROLE_NOT_FOUND')}; }
        if (!binding) return {subject:name,...unknown('PROVIDER_BINDING_UNAVAILABLE')};
        return {subject:name,...(roleUsable(role) ? ready() : blocked('ROLE_ASSETS_INCOMPLETE'))};
      });
    } catch { check(); result.roles = { ...blocked('ROLE_SERVICE_UNAVAILABLE'), readyCount: 0, totalCount: 0 }; }
  }
  if (typeof generation?.readReadiness === 'function') {
    try {
      onComponent?.('policy_catalog');
      const contracts = await wait(() => generation.readReadiness({ signal, assertCurrent: check }));
      const codes = new Set(['CATALOG_EXPIRED', 'CATALOG_SIGNATURE_INVALID', 'CATALOG_ROLLBACK',
        'MACHINE_POLICY_DIGEST_MISMATCH', 'DOC_SOURCE_DRIFT', 'SNAPSHOT_CLOCK_SKEW', 'GENERATION_PROFILE_UNTRUSTED']);
      for (const key of ['policy', 'catalog']) {
        const fallback = key === 'policy' ? 'GENERATION_POLICY_UNAVAILABLE' : 'GENERATION_CATALOG_UNAVAILABLE';
        const value = contracts?.[key];
        result[key] = value?.state === 'ready' && value.code === null ? ready()
          : (value?.state === 'unknown' ? unknown : blocked)(codes.has(value?.code) ? value.code : fallback);
      }
    } catch { check(); result.policy = blocked('GENERATION_POLICY_UNAVAILABLE'); result.catalog = blocked('GENERATION_CATALOG_UNAVAILABLE'); }
  }
  onComponent?.('renderer');
  try { await wait(verifyFFmpeg); result.ffmpeg = ready(); }
  catch { check(); result.ffmpeg = blocked('FFMPEG_UNAVAILABLE'); }
  check();
  // Role readiness is informational here; preparation validates the roles actually selected.
  result.localState = (rendererOnly ? ['ffmpeg'] : ['provider', 'credential', 'policy', 'catalog', 'ffmpeg']).every(key => result[key].state === 'ready') ? 'ready' : 'blocked';
  return result;
}

export function apply(ctx, config) {
  if (!config || Object.keys(config).some(key => !['root', 'userData', 'runtime', 'asr', 'ingest', 'pathProtection'].includes(key)) || !absolute(config.root)
    ||config.userData!==undefined&&!absolute(config.userData)
    || !config.runtime || Object.keys(config.runtime).sort().join(',') !== 'ffmpeg,ffprobe') fail('VIDEO_SETTINGS_CONFIG_INVALID');
  if (config.asr !== undefined && (!config.asr || Object.keys(config.asr).sort().join(',') !== 'producer,runtimeManifest,worker')) fail('VIDEO_SETTINGS_CONFIG_INVALID');
  for (const file of [...Object.values(config.runtime), ...Object.values(config.asr ?? {})]) {
    if (!file || Object.keys(file).sort().join(',') !== 'path,sha256' || !absolute(file.path)
      || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '')) fail('VIDEO_SETTINGS_CONFIG_INVALID');
  }
  const protection = config.pathProtection;
  if (protection !== undefined && (!protection || Array.isArray(protection)
    || Object.keys(protection).some(key => !['workspaceRoot', 'appDataRoot', 'readOnlyPaths', 'readProtectedPaths'].includes(key))
    || !absolute(protection.workspaceRoot) || protection.appDataRoot !== undefined && !absolute(protection.appDataRoot)
    || protection.readOnlyPaths !== undefined && (!Array.isArray(protection.readOnlyPaths) || protection.readOnlyPaths.some(path => !absolute(path)))
    || protection.readProtectedPaths !== undefined && (!Array.isArray(protection.readProtectedPaths) || protection.readProtectedPaths.some(path => !absolute(path))))) fail('VIDEO_SETTINGS_CONFIG_INVALID');
  // Local renders can exceed the desktop HTTP client's five-minute wait for response headers.
  ctx.on('connection/request', async (request, response, next) => {
    const path = request.url?.split('?', 1)[0];
    if (request.method !== 'POST' || (path !== '/api/videoSettings/works' && path !== '/api/videoSettings/call')) return next();
    const timer = setInterval(() => {
      if (!response.destroyed && !response.headersSent && !response.writableEnded) response.writeProcessing();
    }, 60_000);
    timer.unref();
    try { return await next(); } finally { clearInterval(timer); }
  });
  const outputPolicy = protection === undefined ? undefined : Object.freeze({ workspace: protection.workspaceRoot,
    ...fileProtection(protection, protection.workspaceRoot) });
  const runtime = Object.freeze(Object.fromEntries(Object.entries(config.runtime).map(([key, value]) => [key, Object.freeze({ ...value })])));
  const asrRuntime = config.asr === undefined ? undefined
    : Object.freeze(Object.fromEntries(Object.entries(config.asr).map(([key, value]) => [key, Object.freeze({ ...value })])));
  if (asrRuntime) void prewarmMediaReadiness({ asrRuntime, runtime }).catch(() => {});
  const roots = new Map(), runs = new Map(), writers = new Set(), controller = new AbortController();
  const ingestBinding = config.ingest === undefined ? undefined : validateIngestBinding(config.ingest);
  if (ingestBinding && ['ffmpeg','ffprobe'].some(key=>ingestBinding.runtime[key].path!==runtime[key].path||ingestBinding.runtime[key].sha256!==runtime[key].sha256)) fail('VIDEO_SETTINGS_CONFIG_INVALID');
  const writerControl = ingestBinding ? createWriterControl(ingestBinding) : undefined;
  const mediaIngest = createMediaIngest(ingestBinding,{writerControl});
  const reportCachePins=new WeakMap();
  const mediaComposition = createMediaComposition(runtime);
  const asrOperations = new Map(), renderBudgets = new Map(), sourceDimensions = new WeakMap();
  const mediaBudgets = new Map();
  const taskControls = new Set();
  let controlRegistrations=0,controlRemovals=0;
  let taskControlEpoch = 0;
  let resumeFlight=null;
  const resumeJobs=new Map();
  const allDiskPlans = () => [...renderBudgets.values()].map(value=>value.diskPlan).concat([...mediaBudgets.values()]);
  const plans = createGenerationPlanBindings(ctx);
  let closed = false, sourceRegistration = 0, asrRegistration = 0, uploadRegistration = 0;
  const uploadSessionEpochs = new WeakMap(), uploadAgentEpochs = new WeakMap();
  ctx.on('internal/service', service => {
    if (service === 'membershipSession') scheduleWriterRecovery();
    if (['sessionQuery','workspaceRegistry','sessionController','jobs','goals','agents','sessions'].includes(service)) sourceRegistration++;
    if (['videoWorks', 'sessions', 'agents'].includes(service)) asrRegistration++;
    if (['agents', 'sessions', 'attachments', 'fileUploads'].includes(service)) uploadRegistration++;
  });
  ctx.on('session/disposed', session => {
    uploadSessionEpochs.set(session, (uploadSessionEpochs.get(session) ?? 0) + 1);
  });
  ctx.on('agent/disposed', ({ agent }) => {
    uploadAgentEpochs.set(agent, (uploadAgentEpochs.get(agent) ?? 0) + 1);
  }, { global: true });
  ctx.effect(() => async () => {
    closed = true;
    controller.abort();
    await Promise.allSettled([resumeFlight,...resumeJobs.values()].filter(Boolean));
    await Promise.allSettled([...writers]);
    renderBudgets.clear();
  });

  function captureOwner() { return captureGenerationOwner(); }
  function diskSettlementAuthority(captured) {
    return { signal:controller.signal, check:()=>{
      if(closed)fail('VIDEO_SETTINGS_CLOSED');
      captured.assertCurrent();controller.signal.throwIfAborted();
    } };
  }

  // The upload store, never the caller, chooses the real destination. No directories
  // are created by this preflight; a first-use store pins its existing parent.
  async function reserveMediaUpload({agent,sourceBytes,signal}) {
    const captured=captureOwner(),attachments=ctx.attachments,uploads=ctx.fileUploads;
    const storageRoot=attachments.root,registration=uploadRegistration;
    if(!absolute(storageRoot))fail('MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE');
    const checkOwner=()=>{
      signal?.throwIfAborted();controller.signal.throwIfAborted();captured.assertCurrent();
      if(closed||ctx.agents.get(agent.id)!==agent)fail('MEDIA_UPLOAD_SESSION_CHANGED');
      if(ctx.attachments!==attachments||ctx.fileUploads!==uploads||attachments.root!==storageRoot||registration!==uploadRegistration)
        fail('MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE');
    };
    const inspect=async()=>{
      let nearest=null;
      for(let path=storageRoot;;path=dirname(path)){
        checkOwner();let info;
        try{info=await lstat(path);}catch(error){if(error.code!=='ENOENT'||nearest||path===dirname(path))throw error;}
        checkOwner();
        if(info){
          if(!info.isDirectory()||info.isSymbolicLink()||await realpath(path)!==path)fail('MEDIA_UPLOAD_DESTINATION_CHANGED');
          nearest??={path,device:String(info.dev),inode:String(info.ino)};
        }
        if(path===dirname(path))break;
      }
      checkOwner();return nearest;
    };
    const parent=await inspect();
    const check=async()=>{
      checkOwner();await inspect();const current=await lstat(parent.path);checkOwner();
      if(!current.isDirectory()||current.isSymbolicLink()||String(current.dev)!==parent.device||String(current.ino)!==parent.inode)
        fail('MEDIA_UPLOAD_DESTINATION_CHANGED');
    };
    const key={},plan=estimateMediaImport({sourceBytes,storagePath:parent.path});
    mediaBudgets.set(key,plan);
    try{await checkMediaDisk(allDiskPlans(),check);await check();return{check,release:()=>mediaBudgets.delete(key)};}
    catch(error){mediaBudgets.delete(key);throw error;}
  }
  ctx.effect(() => ctx.fileUploads.registerMediaPreflight(reserveMediaUpload));
  // Local editing and generation revalidate the current business account on every check.
  // A same-account service/token refresh is not cancellation; logout and owner changes fail.
  function captureGenerationOwner() {
    const read = () => {
      if (closed) fail('MEMBER_CHANGED');
      const current = ctx.get('membershipSession')?.captureBusinessSession?.();
      if (typeof current?.accountOwner?.memberId !== 'string' || !current.accountOwner.memberId || typeof current.accountOwner.platformOrigin !== 'string' || !current.accountOwner.platformOrigin || typeof current.assertCurrent !== 'function') fail('MEMBERSHIP_LOGIN_REQUIRED');
      current.assertCurrent();
      return { platformOrigin: current.accountOwner.platformOrigin, memberId: current.accountOwner.memberId };
    };
    const accountOwner = Object.freeze(read()), ownerEpoch = digest(accountOwner);
    const assertCurrent = () => { if (!ownerMatches(read(), accountOwner)) fail('MEMBER_CHANGED'); };
    return Object.freeze({ accountOwner, generation: ownerEpoch, ownerEpoch, assertCurrent });
  }
  const recoveryBoots = new Set();
  async function recoverKnownWriterScratch() {
    if (!writerControl || closed) return {status:'NOT_CONFIGURED'};
    const captured=captureOwner(),ownerKey=digest(captured.accountOwner),recordRoot=join(config.root,'members',ownerKey,'writer-records');
    if(recoveryBoots.has(captured.ownerEpoch)) return {status:'ALREADY_OBSERVED'};
    recoveryBoots.add(captured.ownerEpoch);
    const started=performance.now(),budgetMs=120000;
    const check=async()=>{captured.assertCurrent();controller.signal.throwIfAborted();if(performance.now()-started>=budgetMs)throw Object.assign(error('RENDER_TIMEOUT'),{details:{stage:'asr'}});};
    const remaining=()=>{captured.assertCurrent();controller.signal.throwIfAborted();const left=Math.floor(budgetMs-(performance.now()-started));if(left<=0)throw Object.assign(error('RENDER_TIMEOUT'),{details:{stage:'asr'}});return left;};
    let names;try{names=await readdir(recordRoot);}catch(error){if(error.code==='ENOENT')return {status:'NO_TRUSTED_RECORDS'};throw error;}
    await check();if(names.length>10000)fail('EDIT_WRITER_UNKNOWN');
    const observations=[];
    for(const recordId of names.filter(name=>/^[a-f0-9]{64}$/.test(name))) {
      await check();const path=join(recordRoot,recordId),info=await lstat(path);await check();
      if(!info.isDirectory()||info.isSymbolicLink()){observations.push({recordId,status:'UNKNOWN_RETAINED'});continue;}
      const files=await readdir(path);await check();
      if(!files.includes('accepted.json')||files.includes('artifacts-request.json')||files.includes('claim-request.json')||files.includes('cleanup-accepted.json')){observations.push({recordId,status:'RETAINED_NO_NEW_CLAIM'});continue;}
      try{
        // A settings worker's exit does not settle publication. Only ingest records may auto-clean.
        const preparedPath=join(path,'prepared.json'),fd=await open(preparedPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        let prepared;
        try{
          const first=await fd.stat({bigint:true});
          if(!first.isFile()||first.nlink!==1n||first.uid!==BigInt(process.geteuid())||(first.mode&0o777n)!==0o600n||first.size>1048576n)fail('EDIT_WRITER_UNKNOWN');
          const bytes=Buffer.alloc(Number(first.size)+1);let offset=0;
          while(offset<bytes.length){await check();const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
          const last=await fd.stat({bigint:true}),after=await lstat(preparedPath,{bigint:true});
          if(offset!==Number(first.size)||!['dev','ino','mode','uid','nlink','size','mtimeNs','ctimeNs'].every(key=>first[key]===last[key]&&first[key]===after[key]))fail('EDIT_WRITER_UNKNOWN');
          prepared=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset)));
        }finally{await fd.close();}
        await check();const binding=prepared?.binding;
        if(binding?.worker?.kind!=='ingest'||typeof binding.operationId!=='string'||recordId!==digest({ownerKey,operationId:binding.operationId,kind:'ingest'})){
          observations.push({recordId,status:'RETAINED_NO_NEW_CLAIM'});continue;
        }
        const result=await writerControl.claim(recordId,{recordRoot,ownerKey,signal:controller.signal,check,remaining,budgetMs});observations.push({recordId,status:result.status,scope:result.scope});
      }
      catch(error){await check();observations.push({recordId,status:'UNKNOWN_RETAINED',code:error.code??'EDIT_WRITER_UNKNOWN'});}
    }
    return {status:'BOUNDED_RECOVERY_OBSERVED',observations,diskReservation:'NOT_RELEASED',writerTree:'NOT_PROVEN'};
  }
  async function outputParents(path,check){
    const result=[];for(let at=dirname(path);;at=dirname(at)){await check();const info=await lstat(at,{bigint:true});
      if(!info.isDirectory()||info.isSymbolicLink()||await realpath(at)!==at)fail('OUTPUT_UNAVAILABLE');
      result.unshift({path:at,identity:Object.fromEntries(['dev','ino','mode','uid'].map(key=>[key,String(info[key])]))});if(at===dirname(at))break;}
    await check();return result;
  }
  function scheduleWriterRecovery() {
    const operation=Promise.resolve().then(recoverKnownWriterScratch).catch(error=>({status:'UNKNOWN_RETAINED',code:error.code??'EDIT_WRITER_UNKNOWN'}));
    writers.add(operation);operation.finally(()=>writers.delete(operation));return operation;
  }
  ctx.provide('videoWriterRecovery',{recover:scheduleWriterRecovery});
  scheduleWriterRecovery();

  async function readWorkOperation(method,input,captured,caller,signal) {
    captured.assertCurrent();
    const owned=method==='readRenderOperation'&&!ctx.sessions.get(input.task.sessionId)?null:subject(input.task.sessionId,captured);
    const service=ctx.get('videoWorks');
    const registration=ctx.reflect._getImpl('videoWorks'),epoch=asrRegistration,cwd=owned?.session.header.cwd;
    const check=()=>{
      captured.assertCurrent();owned?.check();signal?.throwIfAborted();controller.signal.throwIfAborted();
      if(owned&&owned.session.header.cwd!==cwd)fail('WORKSPACE_CHANGED');
      if(epoch!==asrRegistration||ctx.reflect._getImpl('videoWorks')!==registration||
        serviceIdentity(ctx.get('videoWorks'))!==serviceIdentity(service))fail('VIDEO_WORKS_SERVICE_CHANGED');
    };
    check();
    if(typeof service?.[method]!=='function')fail('VIDEO_WORKS_UNAVAILABLE');
    const result=await service[method](input,caller,signal?AbortSignal.any([controller.signal,signal]):controller.signal);
    check();
    if(!result||method==='readRenderOperation')return result;
    if(typeof result.assertCurrent!=='function')fail('EXECUTION_BINDING_CHANGED');
    return {...result,assertCurrent:async()=>{check();await result.assertCurrent();check();}};
  }

  function subject(sessionId, captured) {
    captured.assertCurrent();
    const session = ctx.sessions.get(sessionId), header = session?.header;
    if (!session || session.id !== sessionId || !header || !absolute(header.cwd)
      || !ownerMatches(header.accountOwner, captured.accountOwner)) fail('TASK_NOT_OWNED');
    return { session, check() {
      captured.assertCurrent();
      if (ctx.sessions.get(sessionId) !== session || session.header !== header
        || !ownerMatches(header.accountOwner, captured.accountOwner)) fail('TASK_NOT_OWNED');
    } };
  }
  function captureUploadAuthority(sessionId, receiptId, expected) {
    if (typeof sessionId !== 'string' || !sessionId || typeof receiptId !== 'string' || !receiptId) fail('INVALID_SOURCE');
    const captured = captureOwner();
    try {
      const epoch = uploadRegistration;
      const watched = [['agents', 'get'], ['sessions', 'get'], ['attachments', 'fileHostPath'], ['fileUploads', 'resolve']].map(([name, methodName]) => {
        const registration = ctx.reflect._getImpl(name), implementation = serviceIdentity(ctx.get(name));
        if (!registration || !implementation || typeof implementation[methodName] !== 'function') fail('SOURCE_CHANGED');
        return { name, methodName, registration, implementation, value: serviceIdentity(registration.value), method: implementation[methodName] };
      });
      const owned = subject(sessionId, captured), agent = ctx.agents.get(sessionId);
      if (!agent || agent.session !== owned.session || owned.session.header.origin === 'subagent') fail('TASK_NOT_OWNED');
      const sessionEpoch = uploadSessionEpochs.get(owned.session) ?? 0, agentEpoch = uploadAgentEpochs.get(agent) ?? 0;
      const attachments = ctx.attachments, uploads = ctx.fileUploads, ref = uploads.resolve(agent, receiptId);
      if (!ref || typeof ref !== 'object' || typeof ref.then === 'function' || typeof ref.attachmentId !== 'string'
        || !/^sha256:[a-f0-9]{64}$/.test(ref.attachmentId) || typeof ref.name !== 'string' || !Number.isSafeInteger(ref.bytes) || ref.bytes < 1) fail('INVALID_SOURCE');
      const path = attachments.fileHostPath(ref);
      if (!absolute(path)) fail('SOURCE_CHANGED');
      // The native upload API only mints receipt IDs; an absent receipt is never reconstructed from its file.
      const binding = Object.freeze({ schemaVersion: 1, sessionId, receiptId, attachmentId: ref.attachmentId, name: ref.name, bytes: ref.bytes, path });
      if (expected !== undefined && (!expected || typeof expected !== 'object' || Array.isArray(expected)
        || Object.keys(expected).sort().join(',') !== Object.keys(binding).sort().join(',')
        || Object.keys(binding).some(key => expected[key] !== binding[key]))) fail('SOURCE_CHANGED');
      let failure;
      const check = () => {
        if (failure) throw failure;
        try {
          captured.assertCurrent();
          if (epoch !== uploadRegistration || watched.some(pin => ctx.reflect._getImpl(pin.name) !== pin.registration
            || serviceIdentity(pin.registration.value) !== pin.value || serviceIdentity(ctx.get(pin.name)) !== pin.implementation
            || pin.implementation[pin.methodName] !== pin.method)) fail('SOURCE_CHANGED');
          owned.check();
          if ((uploadSessionEpochs.get(owned.session) ?? 0) !== sessionEpoch || (uploadAgentEpochs.get(agent) ?? 0) !== agentEpoch
            || ctx.agents.get(sessionId) !== agent || agent.session !== owned.session || owned.session.header.origin === 'subagent') fail('TASK_NOT_OWNED');
          if (uploads.resolve(agent, receiptId) !== ref || typeof ref.then === 'function' || ref.attachmentId !== binding.attachmentId || ref.name !== binding.name
            || ref.bytes !== binding.bytes || attachments.fileHostPath(ref) !== binding.path) fail('SOURCE_CHANGED');
        } catch (cause) {
          failure = error(['MEMBER_CHANGED', 'TASK_NOT_OWNED', 'INVALID_SOURCE', 'SOURCE_CHANGED'].includes(cause?.code) ? cause.code : 'SOURCE_CHANGED');
          throw failure;
        }
      };
      check();
      return Object.freeze({ binding, check });
    } catch (failure) {
      if (['MEMBER_CHANGED', 'TASK_NOT_OWNED', 'INVALID_SOURCE', 'SOURCE_CHANGED'].includes(failure?.code)) throw failure;
      fail('SOURCE_CHANGED');
    }
  }
  async function hostRuns(cwd, outputDirectory, check = () => { if (closed) fail('MEMBER_CHANGED'); }) {
    check();
    if (!absolute(cwd)) fail('TASK_NOT_OWNED');
    const info = await lstat(cwd); check();
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(cwd) !== cwd) fail('TASK_NOT_OWNED');
    check();
    const root = outputDirectory ?? join(cwd, 'media-output');
    if (!absolute(root)) fail('OUTPUT_DIRECTORY_INVALID');
    if (!outputPolicy) fail('OUTPUT_DIRECTORY_POLICY_UNAVAILABLE');
    if (await realpath(outputPolicy.workspace) !== outputPolicy.workspace) fail('OUTPUT_DIRECTORY_POLICY_UNAVAILABLE');
    check();
    selectedOutputRoot(outputPolicy, root, { allowMissing: true });
    const key = JSON.stringify([root, outputDirectory !== undefined]);
    let pending = roots.get(key);
    if (!pending) {
      pending = (async () => {
        const missing = [];
        for (let parent = root; ; parent = dirname(parent)) {
          try { selectedOutputRoot(outputPolicy, parent); break; }
          catch (failure) {
            if (failure?.code !== 'ENOENT') throw failure;
            missing.unshift(parent);
          }
        }
        // Validate the existing canonical ancestor before creating each missing component.
        for (const directory of missing) {
          check();
          selectedOutputRoot(outputPolicy, dirname(directory));
          try { mkdirSync(directory, { mode: 0o700 }); }
          catch (failure) { if (failure?.code !== 'EEXIST') throw failure; }
          selectedOutputRoot(outputPolicy, directory);
        }
        check();
        selectedOutputRoot(outputPolicy, root);
        return createHostRuns(root, { userSelectedRoot: outputDirectory !== undefined });
      })();
      roots.set(key, pending);
      void pending.catch(() => { if (roots.get(key) === pending) roots.delete(key); });
    }
    const host = await pending; check();
    return host;
  }

  const asrKey = (task, operationId, attemptId, captured) => digest([captured.accountOwner, task, operationId, attemptId]);
  const asrBinding = scope => ({ ownerKey: digest(scope.captured.accountOwner), sessionId: scope.task.sessionId, taskId: scope.task.taskId, operationId: scope.operationId });
  const fileRef = pin => ({ path: pin.path, sha256: pin.sha256 });
  const analysisFailures = new Set(['ASR_ANALYSIS_PROCESS_FAILED', 'ASR_ANALYSIS_PROBE_INVALID', 'SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED', 'ASR_ANALYSIS_WAV_INVALID', 'RENDER_TIMEOUT', 'RENDER_LOG_LIMIT']);
  const processClosed = receipt => Number.isSafeInteger(receipt.pid) && receipt.pid > 0
    && (Number.isSafeInteger(receipt.exitCode) && receipt.exitCode >= 0 && receipt.exitSignal === null
      || receipt.exitCode === null && typeof receipt.exitSignal === 'string' && /^SIG[A-Z0-9]+$/.test(receipt.exitSignal));
  function canReadSealedSelection(selection) {
    const ingest=selection.selected.ingest;
    return (ingest?.normalization.mode==='none'||originalDesktopTranscode(ingest,selection)) &&
      matchesSealedAsrRoles({...selection.runtime,...selection.asrRuntime},{...runtime,...asrRuntime},
        ['runtimeManifest','worker','producer','ffmpeg','ffprobe']);
  }
  function asrOperation(input, options, execute, tracked = true) {
    const mediaOnly = options.mediaOnly === true;
    if (!mediaOnly) {
      if (!asrRuntime) fail('INSTALLED_ASR_DEPENDENCY_UNBOUND');
      assertAsrPlatform(process.platform, release());
    }
    const frozen = structuredClone(input), { task, operationId, attemptId, selection, processing } = frozen;
    const { captured, caller, assertCurrent } = options;
    const failureOnly = !tracked && options.failureOnly === true;
    const sealedRead = !tracked && !failureOnly && options.sealedSelectionRead === true && canReadSealedSelection(selection);
    captured.assertCurrent();
    if (typeof assertCurrent !== 'function' || caller && caller.sessionId !== task.sessionId
      || mediaOnly && !sameIdentity(Object.entries(selection.runtime).map(([role,pin])=>[role,pin?.sha256??null]).sort(),Object.entries(runtime).map(([role,pin])=>[role,pin?.sha256??null]).sort())
      || !mediaOnly && !failureOnly && !sealedRead && ((tracked ? !sameIdentity(Object.entries(processing?.runtime ?? selection.asrRuntime).map(([role,pin])=>[role,pin?.sha256??null]).sort(),Object.entries(asrRuntime).map(([role,pin])=>[role,pin?.sha256??null]).sort()) : selection.asrRuntime.runtimeManifest.sha256!==asrRuntime.runtimeManifest.sha256)
        || !sameIdentity(Object.entries(selection.runtime).map(([role,pin])=>[role,pin?.sha256??null]).sort(),Object.entries(runtime).map(([role,pin])=>[role,pin?.sha256??null]).sort()))
      || !sameIdentity(selection.request.task,task) || selection.request.operationId !== operationId) fail('ASR_PREPARATION_BINDING_CHANGED');
    const owned = subject(task.sessionId, captured), session = owned.session, agent = ctx.agents.get(task.sessionId);
    const service = ctx.get('videoWorks'), registrations = ['videoWorks', 'sessions', 'agents'].map(name => [name, ctx.reflect._getImpl(name)]);
    const currentCwd = session.header.cwd;
    if (!failureOnly && selection.cwd !== currentCwd || caller && (!agent || agent.session !== session)) fail('TASK_NOT_OWNED');
    const local = new AbortController(), signal = AbortSignal.any([controller.signal, local.signal, ...(options.signal ? [options.signal] : [])]);
    const key = asrKey(task, operationId, attemptId, captured);
    if (tracked && asrOperations.has(key)) fail('ASR_PREPARATION_BUSY');
    const syncCheck = () => {
      signal.throwIfAborted(); owned.check();
      if (session.header.cwd !== currentCwd || ctx.agents.get(task.sessionId) !== agent
        || registrations.some(([name, held]) => ctx.reflect._getImpl(name) !== held)
        || serviceIdentity(ctx.get('videoWorks')) !== serviceIdentity(service)) fail('ASR_PREPARATION_BINDING_CHANGED');
    };
    const check = async () => { syncCheck(); await assertCurrent(); syncCheck(); };
    const checked = async promise => { const value = await promise; await check(); return value; };
    const invalidate = () => { try { syncCheck(); } catch (failure) { local.abort(failure); } };
    const releases = [
      ctx.on('membership-session/display-updated', invalidate),
      ctx.on('internal/service', name => { if (['membershipSession', 'videoWorks', 'sessions', 'agents'].includes(name)) local.abort(error('ASR_PREPARATION_BINDING_CHANGED')); }),
      ctx.on('session/disposed', value => { if (value === session) local.abort(error('TASK_NOT_OWNED')); }),
      ctx.on('agent/disposed', event => { if (agent && event.agent === agent) local.abort(error('TASK_NOT_OWNED')); }),
    ];
    const active = { abort: reason => local.abort(reason), promise: undefined };
    if (tracked) asrOperations.set(key, active);
    const operation = (async () => {
      try { await check(); const result = await execute({ ...frozen, captured, caller, signal, check, checked, checkRead: syncCheck, abort: active.abort }); await check(); return result; }
      finally { for (const release of releases) release(); if (tracked && asrOperations.get(key) === active) asrOperations.delete(key); }
    })();
    active.promise = operation;
    writers.add(operation);
    void operation.finally(() => writers.delete(operation)).catch(() => {});
    return operation;
  }

  async function pinAnalysisFile(ref, scope) {
    if (!absolute(ref.path) || ref.sha256 !== undefined && !hash(ref.sha256)) fail('ASR_ANALYSIS_BINDING_INVALID');
    if (await scope.checked(realpath(ref.path)) !== ref.path) fail('ASR_ANALYSIS_SOURCE_CHANGED');
    const before = await scope.checked(lstat(ref.path));
    if (!before.isFile() || before.isSymbolicLink() || before.size < 1) fail('ASR_ANALYSIS_SOURCE_CHANGED');
    const handle = await open(ref.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      await scope.check();
      const opened = await scope.checked(handle.stat());
      if (opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size) fail('ASR_ANALYSIS_SOURCE_CHANGED');
      const contentHash = createHash('sha256');
      // Stream checks stay live; persisted grants are revalidated before opening and after the complete hash.
      for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 })) { await (scope.checkRead ?? scope.check)(); contentHash.update(chunk); }
      const after = await scope.checked(lstat(ref.path));
      if (after.ino !== before.ino || after.dev !== before.dev || after.size !== before.size || after.mtimeMs !== before.mtimeMs) fail('ASR_ANALYSIS_SOURCE_CHANGED');
      const sha256 = contentHash.digest('hex');
      if (ref.sha256 !== undefined && sha256 !== ref.sha256) fail('ASR_ANALYSIS_SOURCE_CHANGED');
      return { path: ref.path, sha256, bytes: before.size };
    } finally { await handle.close(); }
  }

  async function analysisPcm(wav, scope) {
    const handle = await open(wav.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      await scope.check();
      const read = async (size, position, streaming = false) => {
        const bytes = Buffer.alloc(size), result = await handle.read(bytes, 0, size, position);
        await (streaming ? scope.checkRead ?? scope.check : scope.check)();
        if (result.bytesRead !== size) fail('ASR_ANALYSIS_WAV_INVALID');
        return bytes;
      };
      const header = await read(12, 0);
      if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8) !== 'WAVE' || header.readUInt32LE(4) + 8 !== wav.bytes) fail('ASR_ANALYSIS_WAV_INVALID');
      let offset = 12, format, pcm;
      while (offset + 8 <= wav.bytes) {
        const chunk = await read(8, offset), size = chunk.readUInt32LE(4), kind = chunk.toString('ascii', 0, 4);
        offset += 8;
        if (offset + size > wav.bytes) fail('ASR_ANALYSIS_WAV_INVALID');
        if (kind === 'fmt ') {
          if (format || size < 16) fail('ASR_ANALYSIS_WAV_INVALID');
          format = await read(16, offset);
          if (format.readUInt16LE(0) !== 1 || format.readUInt16LE(2) !== 1 || format.readUInt32LE(4) !== 16000
            || format.readUInt32LE(8) !== 32000 || format.readUInt16LE(12) !== 2 || format.readUInt16LE(14) !== 16) fail('ASR_ANALYSIS_WAV_INVALID');
        } else if (kind === 'data') {
          if (pcm || !size || size % 2) fail('ASR_ANALYSIS_WAV_INVALID');
          const pcmHash = createHash('sha256');
          for (let index = 0; index < size; index += 65536) pcmHash.update(await read(Math.min(65536, size - index), offset + index, true));
          pcm = { pcmSha256: pcmHash.digest('hex'), samples: size / 2, sampleRate: 16000, channels: 1, sampleWidth: 2 };
        }
        offset += size + size % 2;
      }
      if (!format || !pcm || offset !== wav.bytes) fail('ASR_ANALYSIS_WAV_INVALID');
      await pinAnalysisFile(wav, scope);
      return pcm;
    } finally { await handle.close(); }
  }

  async function analyseAsr(scope) {
    const { selection, checked, check, signal } = scope;
    if (selection.selected.source.kind !== 'video') fail('ASR_ANALYSIS_VIDEO_REQUIRED');
    const ingest = selection.selected.ingest;
    if (ingest && !sameIdentity(ingest.workingSource,{kind:selection.selected.source.kind,path:selection.selected.source.path,sha256:selection.selected.source.sha256})) fail('ASR_ANALYSIS_BINDING_MISMATCH');
    const source = await pinAnalysisFile(selection.selected.source, scope);
    for (const ref of Object.values(asrRuntime)) await pinAnalysisFile(ref, scope);
    const host = await checked(hostRuns(selection.cwd)), outputRoot = host.allocate(), binding = asrBinding(scope);
    let request, analysisClaimed = false;
    const processes = [];
    try {
      const input = { schemaVersion: 1, binding, attemptId: scope.attemptId, intentDigest: digest(selection), source, ...(ingest ? {clockId:ingest.clock.id} : {}),
        runtime: structuredClone(runtime), outputRoot };
      const requestPath = join(outputRoot, 'analysis-request.json');
      await checked(writeFile(requestPath, JSON.stringify(input, null, 2) + '\n', { flag: 'wx', mode: 0o600 }));
      request = fileRef(await pinAnalysisFile({ path: requestPath }, scope));
      await scope.update({ analysisRun: { outputRoot, request } });
      analysisClaimed = true;
      const run = async (kind, args, label) => {
        await pinAnalysisFile(runtime[kind], scope); await check();
        const receipt = await runVideoSettingsProcess(runtime[kind].path, args, { signal, cwd: outputRoot, timeoutMs: 600000 });
        await check();
        const processPath = join(outputRoot, `${label}-process.json`), closedReceipt = {
          ...receipt, exitSignal: receipt.signal, requestSha256: request.sha256, attemptId: scope.attemptId };
        await checked(writeFile(processPath, JSON.stringify(closedReceipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 }));
        if (!processClosed(closedReceipt)) fail('ASR_ANALYSIS_PROCESS_UNKNOWN');
        processes.push(fileRef(await pinAnalysisFile({ path: processPath }, scope)));
        await pinAnalysisFile(runtime[kind], scope); await pinAnalysisFile(source, scope);
        if (receipt.error || receipt.exitCode !== 0 || receipt.signal !== null) fail(receipt.error || 'ASR_ANALYSIS_PROCESS_FAILED');
        return receipt.stdout;
      };
      const probeText = await run('ffprobe', ['-v', 'error', ...INPUT_OPTIONS, '-show_entries',
        'stream=index,codec_type,start_time,start_pts,time_base,duration:format=start_time,duration', '-of', 'json', source.path], 'probe');
      let probe;
      try { probe = JSON.parse(probeText); } catch { fail('ASR_ANALYSIS_PROBE_INVALID'); }
      if (!Array.isArray(probe?.streams)) fail('ASR_ANALYSIS_PROBE_INVALID');
      const video = probe.streams?.find(stream => stream.codec_type === 'video' && (!ingest || stream.index===ingest.clock.videoStreamIndex)), audio = probe.streams?.find(stream => stream.codec_type === 'audio' && (!ingest || stream.index===ingest.clock.audioStreamIndex));
      const zero = value => (typeof value === 'number' || typeof value === 'string' && value.trim() !== '') && Number(value) === 0;
      const timebase = value => typeof value === 'string' && /^[1-9][0-9]*\/[1-9][0-9]*$/.test(value);
      const videoStart = typeof video?.start_time === 'number' || typeof video?.start_time === 'string' && video.start_time.trim() !== '' ? Number(video.start_time) : NaN;
      if (video && !audio) throw Object.assign(error('SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED'), { recoveryReason: 'ASR_NO_AUDIO_TRACK' });
      if (!video || !audio || !Number.isSafeInteger(audio.index) || !zero(probe.format?.start_time)
        || !Number.isFinite(videoStart) || videoStart < 0
        || !zero(audio.start_time) || !zero(audio.start_pts) || !timebase(audio.time_base)) fail('SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED');
      if (ingest && videoStart!==0) fail('ASR_ANALYSIS_BINDING_MISMATCH');
      const wavPath = join(outputRoot, 'source-analysis.wav');
      await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-n', ...INPUT_OPTIONS, '-i', source.path, '-map', ingest ? '0:'+ingest.clock.audioStreamIndex : '0:a:0',
        '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', wavPath], 'analysis');
      const wav = await pinAnalysisFile({ path: wavPath }, scope), pcm = await analysisPcm(wav, scope);
      await pinAnalysisFile(source, scope); await check();
      return { schemaVersion: 1, source, wav, ...pcm, ...(ingest ? {clockId:ingest.clock.id} : {}), audioStreamIndex: audio.index,
        mediaClock: { formatStartSeconds: 0, videoStartSeconds: videoStart, audioStartSeconds: 0, audioStartPts: 0,
          audioTimeBase: audio.time_base }, runtime: structuredClone(runtime) };
    } catch (failure) {
      if (!analysisClaimed || !analysisFailures.has(failure?.code)) throw failure;
      await check();
      const failurePath = join(outputRoot, 'analysis-failure.json');
      const detail = failure.code === 'SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED' && failure.recoveryReason === 'ASR_NO_AUDIO_TRACK'
        ? { recoveryReason: 'ASR_NO_AUDIO_TRACK' } : {};
      await checked(writeFile(failurePath, JSON.stringify({ schemaVersion: 1, requestSha256: request.sha256, binding,
        attemptId: scope.attemptId, code: failure.code, ...detail, inference: false, processes }, null, 2) + '\n', { flag: 'wx', mode: 0o600 }));
      return { status: 'FAILED', code: failure.code, ...detail, automaticRetry: false, binding, inference: false, request,
        analysisFailure: fileRef(await pinAnalysisFile({ path: failurePath }, scope)), processSettled: processes.length > 0 };
    } finally { host.finish(outputRoot); }
  }

  async function recoverAnalysis(scope, analysisRun) {
    const unknown = { status: 'UNKNOWN', code: 'ASR_PREPARATION_RECEIPT_UNAVAILABLE', automaticRetry: false };
    if (!analysisRun) return unknown;
    const { outputRoot, request } = analysisRun, binding = asrBinding(scope);
    if (!absolute(outputRoot) || dirname(outputRoot) !== join(scope.selection.cwd, 'media-output') || !/^run-[A-Za-z0-9]+$/.test(basename(outputRoot))
      || request.path !== join(outputRoot, 'analysis-request.json')) fail('ASR_PREPARATION_BINDING_CHANGED');
    await pinAnalysisFile(request, scope);
    const input = JSON.parse(await scope.checked(readFile(request.path, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })));
    if (input.schemaVersion !== 1 || input.outputRoot !== outputRoot || !sameIdentity(input.binding,binding)
      || input.attemptId !== scope.attemptId || input.intentDigest !== digest(scope.selection)
      || input.clockId !== scope.selection.selected.ingest?.clock.id
      || input.source?.path !== scope.selection.selected.source.path || input.source?.sha256 !== scope.selection.selected.source.sha256
      || !sameIdentity(input.runtime,scope.selection.runtime)) fail('ASR_PREPARATION_BINDING_CHANGED');
    const failurePath = join(outputRoot, 'analysis-failure.json');
    let failurePin;
    try { failurePin = await pinAnalysisFile({ path: failurePath }, scope); }
    catch (failure) { if (failure.code === 'ENOENT') return unknown; throw failure; }
    const failure = JSON.parse(await scope.checked(readFile(failurePath, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })));
    if (failure.schemaVersion !== 1 || failure.requestSha256 !== request.sha256 || !sameIdentity(failure.binding,binding)
      || failure.attemptId !== scope.attemptId || failure.inference !== false || !analysisFailures.has(failure.code)
      || failure.recoveryReason !== undefined && (failure.code !== 'SUBTITLE_MEDIA_TIME_ORIGIN_UNSUPPORTED'
        || failure.recoveryReason !== 'ASR_NO_AUDIO_TRACK')) fail('ASR_PREPARATION_BINDING_CHANGED');
    let processSettled = Array.isArray(failure.processes) && failure.processes.length > 0 && failure.processes.length <= 2;
    if (processSettled) {
      const names = new Set();
      for (const ref of failure.processes) {
        if (!hash(ref?.sha256)) fail('ASR_PREPARATION_BINDING_CHANGED');
        const name = basename(ref.path);
        if (dirname(ref.path) !== outputRoot || !['probe-process.json', 'analysis-process.json'].includes(name) || names.has(name)) fail('ASR_PREPARATION_BINDING_CHANGED');
        names.add(name); await pinAnalysisFile(ref, scope);
        const process = JSON.parse(await scope.checked(readFile(ref.path, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })));
        if (process.requestSha256 !== request.sha256 || process.attemptId !== scope.attemptId) fail('ASR_PREPARATION_BINDING_CHANGED');
        processSettled = processSettled && processClosed(process);
        await pinAnalysisFile(ref, scope);
      }
      processSettled = processSettled && names.has('probe-process.json');
    }
    await pinAnalysisFile(request, scope); await pinAnalysisFile(failurePin, scope);
    return { status: 'FAILED', code: failure.code, automaticRetry: false, binding, inference: false, request,
      ...(failure.recoveryReason ? { recoveryReason: failure.recoveryReason } : {}),
      analysisFailure: fileRef(failurePin), processSettled };
  }

  /** Reuse only the original extraction record and its exact PCM; never run ffmpeg here. */
  async function verifyAsrAnalysis(scope, attempt) {
    const { analysis, analysisRun, parameters } = attempt, binding = asrBinding(scope);
    if (!analysis || !analysisRun || !parameters || parameters.attemptId !== attempt.attemptId
      || !sameIdentity(parameters.binding,binding) || !sameIdentity(parameters.input,fileRef(analysis.wav))
      || analysis.clockId !== scope.selection.selected.ingest?.clock.id
      || analysis.source.path !== scope.selection.selected.source.path || analysis.source.sha256 !== scope.selection.selected.source.sha256
      || !sameIdentity(analysis.runtime,scope.selection.runtime)) fail('ASR_PREPARATION_BINDING_CHANGED');
    const { outputRoot, request } = analysisRun;
    if (!absolute(outputRoot) || dirname(outputRoot) !== join(scope.selection.cwd, 'media-output') || !/^run-[A-Za-z0-9]+$/.test(basename(outputRoot))
      || request.path !== join(outputRoot, 'analysis-request.json') || analysis.wav.path !== join(outputRoot, 'source-analysis.wav')) fail('ASR_PREPARATION_BINDING_CHANGED');
    await pinAnalysisFile(request, scope);
    const input = JSON.parse(await scope.checked(readFile(request.path, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })));
    if (input.schemaVersion !== 1 || input.outputRoot !== outputRoot || !sameIdentity(input.binding,binding)
      || input.attemptId !== attempt.attemptId || input.intentDigest !== digest(scope.selection)
      || input.clockId !== scope.selection.selected.ingest?.clock.id || input.clockId !== analysis.clockId
      || !sameIdentity(input.source,analysis.source) || !sameIdentity(input.runtime,scope.selection.runtime)) fail('ASR_PREPARATION_BINDING_CHANGED');
    await pinAnalysisFile(analysis.source, scope);
    const wav = await pinAnalysisFile(analysis.wav, scope), pcm = await analysisPcm(wav, scope);
    for (const [key, value] of Object.entries(pcm)) if (analysis[key] !== value) fail('ASR_ANALYSIS_BINDING_MISMATCH');
    if (wav.bytes !== analysis.wav.bytes) fail('ASR_ANALYSIS_BINDING_MISMATCH');
    await pinAnalysisFile(request, scope);
    return structuredClone(analysis);
  }

  function readOriginalJournal(handle) {
    if(!absolute(config.userData)||!/^[a-f0-9]{16}$/.test(handle))fail('ORIGINAL_JOURNAL_UNAVAILABLE');
    const directory=join(config.userData,'agent-host','task-records');
    if(realpathSync(directory)!==directory)fail('ORIGINAL_JOURNAL_UNAVAILABLE');
    const fd=openSync(join(directory,handle+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
    try{
      const before=fstatSync(fd);
      if(!before.isFile()||before.size>32*1024*1024)fail('ORIGINAL_JOURNAL_UNAVAILABLE');
      const text=readFileSync(fd,'utf8'),after=fstatSync(fd);
      if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)fail('ORIGINAL_JOURNAL_CHANGED');
      return JSON.parse(text);
    }finally{closeSync(fd);}
  }


  async function inspectRenderWriter(request, options) {
    const captured=captureOwner(), owned=subject(request.task.sessionId,captured);
    const check=async()=>{captured.assertCurrent();options.captured.assertCurrent();owned.check();
      options.signal.throwIfAborted();controller.signal.throwIfAborted();await options.assertCurrent();
      if(closed||request.ownerEpoch!==captured.ownerEpoch||!ownerMatches(options.captured.accountOwner,captured.accountOwner)
        ||options.caller&&options.caller.sessionId!==request.task.sessionId)fail('TASK_NOT_OWNED');};
    await check();
    const ownerKey=digest(captured.accountOwner),recordRoot=join(config.root,'members',ownerKey,'writer-records');
    const recordId=digest({ownerKey,operationId:request.operationId,kind:'ingest'}),recordPath=join(recordRoot,recordId);
    let info;try{info=await lstat(recordPath);}catch(error){if(error.code!=='ENOENT')throw error;}
    await check();
    if(!request.writerContinuation){
      if(info)fail('EDIT_WRITER_UNKNOWN');
      if(!request.continuation){
        let journal;try{journal=readOriginalJournal(sessionHandle(request.task.sessionId));}catch(error){if(error.code!=='ENOENT')throw error;}
        const attempts=Object.values(journal?.pipelines??{}).flatMap(p=>p.steps??[]).filter(s=>s.stage==='render'&&s.operationId===request.operationId);
        if(attempts.length>1||attempts.some(s=>s.end||s.state!=='STARTED'||!s.renderInput
          ||!sameIdentity(s.renderInput.request,request)))fail('ORIGINAL_WRITER_HISTORY_INCOMPLETE');
      }
      return;
    }
    const selector=request.writerContinuation;
    if(!info||!info.isDirectory()||info.isSymbolicLink()||!writerControl
      ||Object.keys(selector).sort().join(',')!=='preparedSha256,recordId'||!hash(selector.recordId)||!hash(selector.preparedSha256)
      ||selector.recordId!==recordId||request.continuation||request.sourcePlan||request.selectionPlan)fail('EDIT_WRITER_UNKNOWN');
    const selected=await writerControl.inspectContinuation({recordRoot,ownerKey,operationId:request.operationId,check});await check();
    if(selected.previous.recordId!==selector.recordId||selected.previous.files.prepared.sha256!==selector.preparedSha256
      ||!sameIdentity(selected.worker.originalSource,{kind:'video',path:request.source?.path,sha256:request.source?.sha256})
      ||!sameIdentity(selected.worker.sourceTracks??null,request.sourceTracks??null))fail('EDIT_WRITER_UNKNOWN');
    const agent=ctx.agents.get(request.task.sessionId);
    if(!agent||agent.session!==owned.session)fail('TASK_NOT_OWNED');
    const human=readArkTaskSource({agent},createArkSessionAuthority(ctx,owned.session.header.cwd));
    const handle=sessionHandle(request.task.sessionId),journal=readOriginalJournal(handle);
    const original=selectOriginalRun(journal,{header:owned.session.header,human,ownerKey,sessionHandle:handle});
    const pipeline=original&&journal.pipelines?.[original.pipelineId];
    const matches=Object.values(journal.pipelines??{}).filter(p=>p.steps?.some(step=>step.stage==='render'&&step.operationId===request.operationId));
    const attempts=pipeline?.steps?.filter(step=>step.stage==='render'&&step.operationId===request.operationId)??[];
    if(!original||original.name!=='produce_video'||matches.length!==1||matches[0]!==pipeline||attempts.length!==1
      ||!sameIdentity(pipeline.data.task,request.task)||pipeline.data.stop||['STOPPED','SUPERSEDED','DONE'].includes(pipeline.status)
      ||pipeline.data.version||pipeline.data.manifestPath||pipeline.data.multiSource||pipeline.data.sourcePlan
      ||pipeline.data.source!==request.source.path||!sameIdentity(pipeline.data.sourceTracks??null,request.sourceTracks??null)
      ||attempts[0].state!=='STARTED'||!attempts[0].end||attempts[0].code!=='EDIT_INGEST_WORKER_FAILED')fail('ORIGINAL_WRITER_HISTORY_INCOMPLETE');
    // The old journal has no complete render body. It is never backfilled or
    // hashed as one; only its existing source/settings/operation selection is used.
    const trim=pipeline.data.args?.trim;
    if(trim&&(!Number.isFinite(trim.start_ms)||!Number.isFinite(trim.duration_ms)||trim.start_ms<0||trim.duration_ms<=0))fail('ORIGINAL_WRITER_HISTORY_INCOMPLETE');
    const expectedClip=trim?{startSeconds:trim.start_ms/1000,endSeconds:(trim.start_ms+trim.duration_ms)/1000}:null;
    if(!sameIdentity(request.clip??null,expectedClip))fail('ORIGINAL_WRITER_HISTORY_INCOMPLETE');
    await check();
    if(ctx.agents.get(request.task.sessionId)!==agent||!sameIdentity(readOriginalJournal(handle),journal))fail('ORIGINAL_JOURNAL_CHANGED');
    return selected;
  }

  function resumeOriginalRuns(options) {
    const target=options?.target;
    if(target&&(!['runId','sessionId','taskId'].every(key=>typeof target[key]==='string'&&target[key].length>0&&target[key].length<=512)
      ||Object.keys(target).sort().join(',')!=='runId,sessionId,taskId'||options.cause!=='delivery-check'))fail('ORIGINAL_RESUME_ADMISSION_REQUIRED');
    if(options?.cause==='delivery-check'&&!target)fail('ORIGINAL_RESUME_ADMISSION_REQUIRED');
    if(resumeFlight)return target?{status:'PENDING',reason:'PIPELINE_BUSY'}:resumeFlight;
    const operation=async()=>{
      if(!config.userData)return {status:'PENDING',reason:'ORIGINAL_JOURNAL_UNAVAILABLE'};
      if(!['normal-ready','membership-ready','wake','delivery-check'].includes(options?.cause)||typeof options.assertCurrent!=='function')fail('ORIGINAL_RESUME_ADMISSION_REQUIRED');
      const captured=captureOwner(),epoch=sourceRegistration,services=Object.fromEntries(
        ['workspaceRegistry','sessionQuery','sessionController','jobs','goals'].map(name=>[name,ctx.get(name)]));
      const {workspaceRegistry:registry,sessionQuery:query,sessionController:activation,jobs,goals}=services;
      if(typeof registry?.list!=='function'||typeof query?.observeSession!=='function'||typeof activation?.resolveAgent!=='function'
        ||typeof jobs?.start!=='function'||typeof jobs?.attachController!=='function'||typeof goals?.get!=='function')return {status:'PENDING',reason:'ORIGINAL_SERVICES_UNAVAILABLE'};
      const methodOwners=[registry,query,activation,jobs,goals].map(serviceIdentity),methodNames=['list','observeSession','resolveAgent','start','get'];
      const methods=methodOwners.map((value,i)=>value[methodNames[i]]);
      const check=()=>{
        options.assertCurrent();options.signal?.throwIfAborted();controller.signal.throwIfAborted();captured.assertCurrent();
        if(closed||epoch!==sourceRegistration||Object.entries(services).some(([name,value])=>serviceIdentity(ctx.get(name))!==serviceIdentity(value)))
          fail('SOURCE_SERVICE_CHANGED');
        if(methods.some((method,i)=>method!==methodOwners[i][methodNames[i]]))fail('SOURCE_SERVICE_CHANGED');
      };
      check();const results=[],ids=target?[target.sessionId]:[...new Set(registry.list().flatMap(w=>w.sessionIds??[]))];
      for(const id of ids){
        check();if(resumeJobs.has(id)||registry.archivedSessionIds?.includes(id))continue;
        let observation;
        try{
          observation=await query.observeSession(id,{projectionMode:'none',signal:options.signal});check();
          const header=observation.header,cwd=header?.cwd;
          const identity=()=>{
            check();
            const workspaces=registry.list().filter(w=>w.path===cwd);
            if(header?.id!==id||!absolute(cwd)||!ownerMatches(header.accountOwner,captured.accountOwner)
              ||header.origin!==undefined||header.parentSession!==undefined||header.delegationDepth!==undefined&&header.delegationDepth!==0
              ||registry.archivedSessionIds?.includes(id)||workspaces.length!==1||!workspaces[0].sessionIds?.includes(id))fail('ORIGINAL_SESSION_CHANGED');
          };
          identity();
          // Activation is process-local and absent from durable goal events.
          // Leave armed goals to the original round driver, without disarming it.
          const goalCheck=agent=>{
            const goal=goals.get(agent);
            if(goal?.phase==='active'&&goal.activation==='armed')fail('ORIGINAL_GOAL_DRIVER_ACTIVE');
          };
          const liveAgent=ctx.agents.get(id);if(liveAgent)goalCheck(liveAgent);
          const handle=sessionHandle(id),record=readOriginalJournal(handle);
          const human=readArkTaskSource({agent:{session:observation}},createArkSessionAuthority(ctx,cwd));identity();
          const selected=selectOriginalRun(record,{header,human,sessionHandle:handle,ownerKey:digest(captured.accountOwner)});
          if(!selected)continue;
          // Lifecycle observations may inspect the durable journal, but they are
          // not a new human instruction. Only the exact delivery-check target
          // can cross into Agent activation and original-tool execution.
          if(options.cause!=='delivery-check'){
            results.push({sessionId:id,runId:selected.runId,status:'PENDING',reason:'ORIGINAL_CONFIRMATION_REQUIRED'});continue;
          }
          const originalTaskId=record.pipelines?.[selected.pipelineId]?.data?.task?.taskId??record.pipelines?.[selected.pipelineId]?.data?.taskId??null;
          if(target&&(selected.runId!==target.runId||originalTaskId!==target.taskId)) {
            results.push({sessionId:id,runId:selected.runId,status:'PENDING',reason:'ORIGINAL_TASK_CHANGED'});continue;
          }
          const found=await activation.resolveAgent(id);identity();
          if(found.error)throw found.error;
          const agent=found.agent;
          const agentCheck=()=>{
            identity();
            if(ctx.agents.get(id)!==agent||agent.session?.header?.id!==id||agent.session.header.cwd!==cwd
              ||!ownerMatches(agent.session.header.accountOwner,captured.accountOwner))fail('ORIGINAL_SESSION_CHANGED');
            goalCheck(agent);
          };
          agentCheck();
          const controls=[...taskControls].filter(c=>c.accepts?.(agent,selected.name));
          if(controls.length!==1||typeof controls[0].resume!=='function'){
            results.push({sessionId:id,status:'PENDING',reason:'ORIGINAL_PRESET_UNAVAILABLE',registeredControls:taskControls.size,controlRegistrations,controlRemovals,visibleTool:!!agent.ctx?.tools?.get?.(selected.name,agent),presetService:!!ctx.get('agentPresets'),admission:[...taskControls].map(c=>c.diagnoseAdmission?.(agent,selected.name)??null)});continue;
          }
          const control=controls[0],abort=new AbortController(),off=jobs.attachController('huizuo-original-run');
          const admitted=()=>{agentCheck();if(!taskControls.has(control)||!control.accepts(agent,selected.name))fail('TASK_CONTROL_SERVICE_CHANGED');};
          let done,jobSignal;
          const killed=()=>abort.signal.aborted||controller.signal.aborted||options.signal?.aborted||jobSignal?.aborted;
          try{
            admitted();
            const jobId=ctx.agents.withInitiator(agent,()=>jobs.start({kind:'huizuo-original-run',owner:id,label:'恢复原任务 '+selected.runId,
              run(){
                admitted();
                const work=agent.runMaintenance(async maintenanceSignal=>{
                  // The starter claims maintenance synchronously; dispatch
                  // waits until jobs.start has published the owned running job.
                  await Promise.resolve();admitted();
                  const signal=AbortSignal.any([maintenanceSignal,abort.signal,controller.signal,...(options.signal?[options.signal]:[])]);
                  jobSignal=signal;signal.throwIfAborted();
                  return ctx.agents.withInitiator(agent,()=>control.resume(selected,{agent,signal,assertCurrent:admitted,readRecord:()=>readOriginalJournal(handle)}));
                },admitted);
                done=work.then(result=>({status:killed()?'killed':result?.isError||result?.value?.status==='NEEDS_ATTENTION'?'failed':'completed',
                  detail:result?.value?.error?.code??(result?.isError?'ORIGINAL_TOOL_REJECTED':undefined)}),
                  error=>({status:killed()?'killed':'failed',detail:error?.code??'ORIGINAL_RESUME_STOPPED'}))
                  .finally(()=>{resumeJobs.delete(id);off();});
                return {cancel:reason=>abort.abort(reason),done};
              }}));
            resumeJobs.set(id,done);results.push({sessionId:id,runId:selected.runId,jobId,status:'STARTED'});
          }catch(error){off();throw error;}
        }catch(error){results.push({sessionId:id,status:'PENDING',reason:error?.code??'ORIGINAL_RESUME_UNAVAILABLE'});check();}
        finally{observation?.[Symbol.dispose]?.();}
      }
      return {status:'OBSERVED',results};
    };
    // Keep bounded codes for native lifecycle recovery, which has no model turn
    // or tool message when admission refuses a session. Never store request text.
    const observed=async result=>{
      if(config.userData)try{await writeFile(join(config.userData,'agent-host','original-run-observation.json'),
        JSON.stringify({at:new Date().toISOString(),cause:options?.cause,...result}),{mode:0o600});}catch{}
      return result;
    };
    resumeFlight=operation().then(observed,async failure=>{
      await observed({status:'STOPPED',reason:/^[A-Z][A-Z0-9_]{2,80}$/.test(failure?.code??'')?failure.code:'ORIGINAL_RESUME_UNAVAILABLE'});
      throw failure;
    }).finally(()=>{resumeFlight=null;});return resumeFlight;
  }

  async function taskControlAccess(target, options, allowStored = false, runReport = false, read = null) {
    if(!runReport&&(!target?.task?.sessionId||!target.task.taskId||typeof target.workId!=='string'||!target.workId||!Number.isSafeInteger(target.version)||target.version<1))fail('TASK_REPORT_BINDING_INVALID');
    const sessionId=runReport?target.sessionId:target.task.sessionId;
    const epoch=taskControlEpoch;let owned,observation;
    const dispose=()=>{observation?.[Symbol.dispose]?.();observation=undefined;};
    const check=()=>{
      if(closed||epoch!==taskControlEpoch)fail('TASK_CONTROL_SERVICE_CHANGED');
      owned?.check();options.captured.assertCurrent();options.signal?.throwIfAborted();controller.signal.throwIfAborted();
    };
    try {
      check();
      if(allowStored&&!ctx.sessions.get(sessionId)){
        // A cold card observes its original stored session; it never resumes an
        // Agent or obtains cancellation/execution authority.
        const query=ctx.get('sessionQuery'),registry=ctx.get('workspaceRegistry'),sourceEpoch=sourceRegistration;
        if(typeof query?.observeSession!=='function'||typeof registry?.list!=='function')fail('TASK_REPORT_UNAVAILABLE');
        // Cordis creates a new callable wrapper for each method read. Pin the
        // actual implementations and keep invocation on the scoped services.
        const queryImpl=serviceIdentity(query),registryImpl=serviceIdentity(registry);
        const observe=queryImpl.observeSession,list=registryImpl.list;
        const sourceCheck=()=>{
          if(sourceEpoch!==sourceRegistration||serviceIdentity(ctx.get('sessionQuery'))!==queryImpl
            ||serviceIdentity(ctx.get('workspaceRegistry'))!==registryImpl
            ||queryImpl.observeSession!==observe||registryImpl.list!==list)fail('SOURCE_SERVICE_CHANGED');
        };
        sourceCheck();
        observation=await query.observeSession(sessionId,{signal:options.signal,projectionMode:'none'});
        check();sourceCheck();
        const header=observation.header,cwd=header?.cwd;
        const storedCheck=()=>{
          if(observation.header!==header||header?.id!==sessionId||!absolute(cwd)||header.cwd!==cwd
            ||!ownerMatches(header.accountOwner,options.captured.accountOwner))fail('TASK_NOT_OWNED');
          if(!Array.isArray(registry.archivedSessionIds)||registry.archivedSessionIds.includes(sessionId))fail('TASK_REPORT_UNAVAILABLE');
          const workspaces=registry.list().filter(row=>row.path===cwd&&row.sessionIds?.includes(sessionId));
          if(workspaces.length!==1||typeof workspaces[0].id!=='string'||ctx.sessions.get(sessionId))fail('TASK_REPORT_UNAVAILABLE');
        };
        storedCheck();
        owned={session:{header},check(){sourceCheck();storedCheck();}};
      }else owned=subject(sessionId,options.captured);
      check();await options.assertCurrent();check();
      let selected=null;
      const header = owned.session.header;
      // A report can belong to a project outside the preset's default working directory.
      const source = runReport && allowStored ? {header, workspace: header.cwd} : {header};
      for(const control of taskControls){
        const report=read ? read(control,source) : runReport ? control.readRunReport?.(target,source) : target.publicationReceipts ? control.publicationReceipts?.(target,source) : control.read(target,source);check();
        if(report!==null&&report!==undefined&&(!runReport||read||report.length)){
          if(selected)fail('TASK_REPORT_BINDING_AMBIGUOUS');
          selected={control,report,header:owned.session.header};
        }
      }
      return {check,selected,dispose};
    }catch(error){dispose();throw error;}
  }

  // original post-process operation (its -recovery-1 successor shares it) -> the dialogue pin prepareGenerationPostprocess
  // issued, with the live delivery and work leases it was derived from. An entry ends with the render it authorised or
  // with its leases; the next preparation issues a new one from the durable job. Never filled from a request.
  const generationDialogues = new Map();
  const bindings = Object.freeze({
    canReadSealedSelection,
    root: config.root,
    runtime,
    asrRuntime,
    captureOwner,
    captureGenerationOwner,
    resumeOriginalRuns,
    registerTaskControl(control) {
      if(closed||typeof control?.read!=='function'||typeof control?.stop!=='function')fail('TASK_CONTROL_UNAVAILABLE');
      taskControls.add(control);taskControlEpoch++;controlRegistrations++;
      return ()=>{if(taskControls.delete(control)){taskControlEpoch++;controlRemovals++;}};
    },
    async readRunReport(request, signal) {
      if (!request || typeof request !== 'object' || Array.isArray(request)
        || Object.keys(request).some(key => !['sessionId','ownerEpoch','runId','turn'].includes(key))
        || typeof request.sessionId !== 'string' || !request.sessionId || request.sessionId.length > 200
        || typeof request.ownerEpoch !== 'string' || !request.ownerEpoch || request.ownerEpoch.length > 200
        || (Object.hasOwn(request,'runId') === Object.hasOwn(request,'turn'))
        || (Object.hasOwn(request,'runId') ? !hash(request.runId) : !Number.isSafeInteger(request.turn) || request.turn < 0))
        fail('RUN_REPORT_BINDING_INVALID');
      const captured=captureOwner();
      if(request.ownerEpoch!==captured.ownerEpoch)fail('MEMBER_CHANGED');
      const {ownerEpoch,...target}=request;
      const options={captured,signal,assertCurrent:()=>captured.assertCurrent()};
      const access=await taskControlAccess(target,options,true,true);
      try {
        access.check();
        const rows=access.selected?.report??[];
        if(!Array.isArray(rows)||rows.length>16)fail('RUN_REPORT_BINDING_INVALID');
        return rows.map(row=>({...structuredClone(row),ownerEpoch}));
      }finally{access.dispose();}
    },
    async stopRunReport(request, signal) {
      if(!request || Object.keys(request).sort().join(',')!=='ownerEpoch,requestId,runId,sessionId'
        || typeof request.sessionId!=='string'||!request.sessionId||request.sessionId.length>200
        || !hash(request.runId)||typeof request.requestId!=='string'
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request.requestId))
        fail('RUN_REPORT_BINDING_INVALID');
      const captured=captureOwner();
      if(request.ownerEpoch!==captured.ownerEpoch)fail('MEMBER_CHANGED');
      const options={captured,signal,assertCurrent:()=>captured.assertCurrent()},target={sessionId:request.sessionId,runId:request.runId};
      const access=await taskControlAccess(target,options,false,true);
      try {
        access.check();
        if(typeof access.selected?.control.stopRunReport!=='function')fail('RUN_WORKER_UNAVAILABLE');
        const result=access.selected.control.stopRunReport({...target,requestId:request.requestId});
        access.check();return result;
      }finally{access.dispose();}
    },

    async regenerateRunReport(request, signal) {
      if(!request||Object.keys(request).sort().join(',')!=='ownerEpoch,requestId,runId,sessionId,stepId,version,workId'
        ||typeof request.sessionId!=='string'||!request.sessionId||request.sessionId.length>200||!hash(request.runId)
        ||!['stepId','workId'].every(k=>typeof request[k]==='string'&&/^[A-Za-z0-9._:-]{1,200}$/.test(request[k]))
        ||!Number.isSafeInteger(request.version)||request.version<1
        ||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request.requestId??''))
        fail('RUN_REPORT_BINDING_INVALID');
      const captured=captureOwner();if(request.ownerEpoch!==captured.ownerEpoch)fail('MEMBER_CHANGED');
      signal?.throwIfAborted();
      // Request cancellation stops admission. Once accepted, only its own maintenance job stops the worker.
      const access=await taskControlAccess({sessionId:request.sessionId,runId:request.runId},
        {captured,assertCurrent:()=>captured.assertCurrent()},false,true);
      try{
        signal?.throwIfAborted();access.check();
        const control=access.selected?.control,agent=ctx.agents.get(request.sessionId),jobs=ctx.get('jobs');
        if(typeof control?.regenerateRunReport!=='function'||typeof agent?.runMaintenance!=='function'
          ||typeof jobs?.start!=='function'||typeof jobs?.attachController!=='function')fail('RUN_WORKER_UNAVAILABLE');
        const startJob=jobs.start,attach=jobs.attachController;
        const check=()=>{
          access.check();
          if(ctx.agents.get(request.sessionId)!==agent||agent.session?.header!==access.selected.header
            ||!control.accepts?.(agent,'seedance_generate')||serviceIdentity(ctx.get('jobs'))!==serviceIdentity(jobs)
            ||jobs.start!==startJob||jobs.attachController!==attach)fail('RUN_WORKER_UNAVAILABLE');
        };
        const {ownerEpoch,...target}=request;check();
        return await control.regenerateRunReport(target,{agent,assertCurrent:check,start(run){
          check();const abort=new AbortController(),off=jobs.attachController('huizuo-run-regenerate');
          try{
            ctx.agents.withInitiator(agent,()=>jobs.start({kind:'huizuo-run-regenerate',owner:request.sessionId,label:'重新生成视频',
              run(){
                const work=agent.runMaintenance(async maintenanceSignal=>{
                  await Promise.resolve();check();
                  const workerSignal=AbortSignal.any([maintenanceSignal,abort.signal,controller.signal]);
                  workerSignal.throwIfAborted();
                  return ctx.agents.withInitiator(agent,()=>run(workerSignal));
                },check);
                const done=work.then(result=>({status:abort.signal.aborted?'killed':result?.isError||result?.value?.status==='NEEDS_ATTENTION'?'failed':'completed',
                  detail:result?.value?.error?.code}),error=>({status:abort.signal.aborted?'killed':'failed',detail:error?.code??'RUN_WORKER_UNAVAILABLE'})).finally(off);
                return {cancel:reason=>abort.abort(reason),done};
              }}));
          }catch(error){off();throw error;}
        }});
      }finally{access.dispose();}
    },

    async readRunReportAccount(request, signal) {
      if(!request||Object.keys(request).sort().join(',')!=='ownerEpoch,requestId,runId,sessionId'
        ||typeof request.sessionId!=='string'||!request.sessionId||request.sessionId.length>200||!hash(request.runId)
        ||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request.requestId??''))
        fail('RUN_REPORT_BINDING_INVALID');
      const captured=captureOwner();if(request.ownerEpoch!==captured.ownerEpoch)fail('MEMBER_CHANGED');
      const options={captured,signal,assertCurrent:()=>captured.assertCurrent()},target={sessionId:request.sessionId,runId:request.runId};
      const access=await taskControlAccess(target,options,true,true);
      try{
        access.check();const control=access.selected?.control;
        if(typeof control?.readRunReportAccount!=='function')fail('ACCOUNT_QUERY_UNAVAILABLE');
        const value=await control.readRunReportAccount({...target,requestId:request.requestId},{header:access.selected.header},
          {signal,assertCurrent:access.check});
        access.check();return value;
      }finally{access.dispose();}
    },
    async readPublicationBindings(target, options) {
      const access=await taskControlAccess({...target,publicationReceipts:true},options,true);
      try {await options.assertCurrent();access.check();return access.selected?.report??[];}
      finally {access.dispose();}
    },
    async readTaskReport(target, options) {
      const access=await taskControlAccess(target,options,true);
      try {await options.assertCurrent();access.check();return access.selected?.report??null;}
      finally {access.dispose();}
    },
    // Read-only stop evidence for one operation of one task in one session; the Host control decides.
    async readOperationStop(target, options) {
      if(!target||typeof target!=='object'||Array.isArray(target)||Object.keys(target).sort().join(',')!=='operationId,sessionId,taskId'
        ||![target.sessionId,target.taskId,target.operationId].every(value=>typeof value==='string'&&value.length>0&&value.length<=200))fail('OPERATION_STOP_BINDING_INVALID');
      const access=await taskControlAccess(target,options,true,true,(control,source)=>control.readOperationStop?.(target,source));
      try {await options.assertCurrent();access.check();return access.selected?.report??null;}
      finally {access.dispose();}
    },
    async stopTask(target, options) {
      const access=await taskControlAccess(target,options);access.check();
      if(!hash(target.stopBinding)||access.selected?.report.stopBinding!==target.stopBinding)fail('TASK_STOP_BINDING_CHANGED');
      const result=access.selected.control.stop(target);access.check();
      await options.assertCurrent();access.check();return result;
    },
    async deliveryTaskControl(method, request, options = {}) {
      if(!['resolveOriginalTask','readOriginalOrder','readWorkPreview','currentFollowupIntents','requestContinue'].includes(method))fail('TASK_CONTROL_UNAVAILABLE');
      const captured=captureOwner();
      if(request?.accountKey!==digest(captured.accountOwner))fail('TASK_NOT_OWNED');
      const controlOptions={signal:options.signal,assertCurrent:async()=>{captured.assertCurrent();await options.assertCurrent?.();}};
      let selected;
      for(const control of [...taskControls]) {
        if(typeof control[method]!=='function')continue;
        const value=await control[method](request,controlOptions);
        if(value===null||value===undefined)continue;
        if(selected)fail('DELIVERY_TASK_BINDING_AMBIGUOUS');
        selected=value;
      }
      captured.assertCurrent();
      return selected??null;
    },
    async markCardDelivered(request) {
      const captured=captureOwner();
      if(request?.accountKey!==digest(captured.accountOwner))fail('TASK_NOT_OWNED');
      let delivered=0;
      for(const control of [...taskControls]) {
        if(typeof control.markCardDelivered!=='function')continue;
        if(await control.markCardDelivered(request))delivered++;
      }
      captured.assertCurrent();
      if(delivered!==1)fail('TASK_CARD_BINDING_UNAVAILABLE');
      return true;
    },
    assertContentReadPath(path, options) {
      if (closed) fail('MEMBER_CHANGED');
      if (!outputPolicy) fail('SOURCE_NOT_AUTHORIZED');
      assertUserPath(outputPolicy, path, options);
    },
    async asrPreparation(input, captured, caller, signal) {
      const request = structuredClone(input), sessionId = request.action === 'list' ? request.sessionId : request.task.sessionId;
      const owned = request.action === 'read' && !ctx.sessions.get(sessionId) ? null : subject(sessionId, captured);
      const service = ctx.get('videoWorks');
      const registration = ctx.reflect._getImpl('videoWorks'), epoch = asrRegistration;
      const check = () => {
        captured.assertCurrent(); owned?.check(); signal?.throwIfAborted();
        if (epoch !== asrRegistration || ctx.reflect._getImpl('videoWorks') !== registration || serviceIdentity(ctx.get('videoWorks')) !== serviceIdentity(service)) fail('VIDEO_WORKS_SERVICE_CHANGED');
      };
      check();
      if (typeof service?.asrPreparation !== 'function') fail('ASR_PREPARATION_UNAVAILABLE');
      const result = await service.asrPreparation(request, caller, signal); check();
      return result;
    },
    prepareSelectionFrames(input, options) {
      return asrOperation(input, { ...options, mediaOnly: true }, async scope => {
        const {task,operationId,attemptId,selection,captured,caller,signal,check,checked}=scope;
        const timestamps=input.timestamps,ingest=selection.selected.ingest,clock=ingest?.clock;
        const fps=clock?.frameRate?.numerator/clock?.frameRate?.denominator;
        if(!clock||!Number.isFinite(fps)||fps<=0||!Number.isSafeInteger(clock.frameCount)||clock.frameCount<1
          ||!Array.isArray(timestamps)||timestamps.length<1||timestamps.length>6||new Set(timestamps).size!==timestamps.length
          ||timestamps.some((time,index)=>!Number.isFinite(time)||time<0||time>=clock.durationSeconds||index>0&&time<=timestamps[index-1]))
          fail('SELECTION_FRAME_REQUEST_INVALID');
        const read=async()=>{
          const record=await checked(bindings.asrPreparation({action:'read',task,operationId},captured,caller,signal));
          if(!record||record.cancelled||record.render||record.currentAttemptId!==attemptId
            ||record.attempts.at(-1)?.attemptId!==attemptId||!sameIdentity(record.selection,selection))
            fail('SELECTION_PREPARATION_CHANGED');
          return record;
        };
        let record=await read(),evidence=record.attempts.at(-1).frameEvidence;
        const existing=evidence?.frames??[],needed=timestamps.filter(time=>!existing.some(frame=>frame.requestedSeconds===time));
        if(existing.length+needed.length>6)fail('SELECTION_FRAME_REQUEST_INVALID');
        const requestedIndexes=timestamps.map(time=>Math.ceil(time*fps-1e-8));
        if(requestedIndexes.some(index=>index<0||index>=clock.frameCount)||new Set(requestedIndexes).size!==requestedIndexes.length
          ||needed.some(time=>existing.some(frame=>frame.observedFrameIndex===Math.ceil(time*fps-1e-8))))
          fail('SELECTION_FRAME_REQUEST_INVALID');
        for(const frame of existing.filter(frame=>timestamps.includes(frame.requestedSeconds))){
          const pin=await pinAnalysisFile(frame.png,scope);
          if(pin.bytes!==frame.png.bytes)fail('SELECTION_FRAME_CHANGED');
        }
        if(!needed.length)return structuredClone(evidence);
        await pinAnalysisFile(selection.selected.source,scope);
        await pinAnalysisFile(runtime.ffmpeg,scope);
        // Same original disk gate and aggregate in-flight accounting. Reserve
        // bounded full-resolution PNGs and process receipts before any mkdir.
        const budget={},plan=estimateMediaImport({sourceBytes:needed.length*150*1024*1024,storagePath:selection.cwd});
        plan.scope='SELECTION_FRAME_PNG_AND_PROCESS_RECEIPTS';
        plan.destinations[0].role='selection-frame-output';
        mediaBudgets.set(budget,plan);
        let releaseBudget=true;
        try{
          const disk=await checkMediaDisk(allDiskPlans(),check);await check();
          const recheck=()=>recheckActiveMediaDisk([plan],disk,scope.checkRead,allDiskPlans().filter(other=>other!==plan));
          recheck();
          await checked(hostRuns(selection.cwd,undefined,scope.checkRead));
          const root=join(selection.cwd,'media-output','selection-frames');
          selectedOutputRoot(outputPolicy,root,{allowMissing:true});recheck();
          try{await checked(mkdir(root,{mode:0o700}));}catch(error){if(error.code!=='EEXIST')throw error;}
          selectedOutputRoot(outputPolicy,root);
          const rootInfo=await checked(lstat(root));
          if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink()||(rootInfo.mode&0o077)!==0
            ||await checked(realpath(root))!==root)fail('SELECTION_FRAME_OUTPUT_CHANGED');
          for(const time of needed){
            record=await read();evidence=record.attempts.at(-1).frameEvidence;
            // The original attempt and exact requested clock point own this
            // exclusive directory. An uncommitted earlier claim is UNKNOWN;
            // it is never silently replaced by another writer after restart.
            const claim=join(root,digest({ownerKey:record.ownerKey,task,operationId,attemptId,clockId:clock.id,requestedSeconds:time}));
            recheck();
            try{await checked(mkdir(claim,{mode:0o700}));}
            catch(error){
              if(error.code!=='EEXIST')throw error;
              // The old disk gate ran only before process dispatch. Its returned
              // failure plus the untouched empty run can resume once; missing
              // output alone, or any post-dispatch failure, is never proof.
              let previousFailure,previousRun,claimInfo,runInfo;
              try{
                const journal=readOriginalJournal(sessionHandle(task.sessionId));
                const matching=Object.values(journal.pipelines??{}).filter(p=>p.data?.selectionContext?.operationId===operationId);
                const p=matching.length===1?matching[0]:null,c=p?.data.selectionContext;
                if(!p||p.status!=='RUNNING'||p.data.stop||!sameIdentity(p.data.task,task)
                  ||!sameIdentity(c.task,task)||c.attemptId!==attemptId||c.sourceSha256!==selection.selected.source.sha256||c.clockId!==clock.id)throw Error();
                const steps=p.steps.filter(s=>s.stage==='selection-frames'&&s.operationId===operationId);
                const failed=steps.filter(s=>s.code==='EDIT_DISK_SPACE_CHECK_FAILED');
                if(failed.length!==1)throw Error();previousFailure=failed[0];
                const after=steps.slice(steps.indexOf(previousFailure)+1),active=after.filter(s=>s.state==='STARTED'&&!s.end);
                if(previousFailure.state!=='FAILED'||previousFailure.toolOutcome!=='RETURNED'||!previousFailure.end||active.length!==1
                  ||after.some(s=>s!==active[0]&&(s.state!=='FAILED'||s.code!=='SELECTION_FRAME_OUTCOME_UNKNOWN'||s.toolOutcome!=='RETURNED'||!s.end)))throw Error();
                claimInfo=await checked(lstat(claim));
                const names=await checked(readdir(claim));
                if(!claimInfo.isDirectory()||claimInfo.isSymbolicLink()||claimInfo.uid!==process.getuid()||(claimInfo.mode&0o077)
                  ||await checked(realpath(claim))!==claim||names.length!==1||!/^run-[A-Za-z0-9]+$/.test(names[0]))throw Error();
                previousRun=join(claim,names[0]);runInfo=await checked(lstat(previousRun));
                if(!runInfo.isDirectory()||runInfo.isSymbolicLink()||runInfo.uid!==process.getuid()||(runInfo.mode&0o077)
                  ||await checked(realpath(previousRun))!==previousRun||(await checked(readdir(previousRun))).length)throw Error();
                const start=Date.parse(previousFailure.at),end=Date.parse(previousFailure.end);
                if(!Number.isFinite(start)||!Number.isFinite(end)||end<start
                  ||[claimInfo,runInfo].some(info=>info.birthtimeMs<start||info.ctimeMs>end||info.mtimeMs>end))throw Error();
              }catch{await check();fail('SELECTION_FRAME_OUTCOME_UNKNOWN');}
              recheck();await check();
              const current=await checked(lstat(previousRun)),parent=await checked(lstat(claim));
              if(current.dev!==runInfo.dev||current.ino!==runInfo.ino||current.ctimeMs!==runInfo.ctimeMs
                ||parent.dev!==claimInfo.dev||parent.ino!==claimInfo.ino||parent.ctimeMs!==claimInfo.ctimeMs
                ||(await checked(readdir(previousRun))).length)fail('SELECTION_FRAME_OUTCOME_UNKNOWN');
              await checked(writeFile(join(claim,'preflight-recovery.json'),JSON.stringify({task,operationId,attemptId,clockId:clock.id,
                requestedSeconds:time,source:selection.selected.source,previousFailure,previousRun,
                status:'RETURNED_PRE_DISPATCH_DISK_FAILURE_REVALIDATED',at:new Date().toISOString()},null,2)+'\n',{flag:'wx',mode:0o600}));
            }
            let runRoot,settled=false;
            try{
              const frameHost=await checked(hostRuns(selection.cwd,claim,scope.checkRead));recheck();runRoot=frameHost.allocate();
              const output=join(runRoot,'frame.png');
              await pinAnalysisFile(selection.selected.source,scope);await pinAnalysisFile(runtime.ffmpeg,scope);await check();recheck();
              const process=await runVideoSettingsProcess(runtime.ffmpeg.path,['-hide_banner','-nostdin','-v','info','-threads','1',
                '-copyts','-start_at_zero',...INPUT_OPTIONS,'-ss',String(time),'-i',selection.selected.source.path,'-map','0:v:0','-vf','select=gte(t\\,'+String(time)+'),select=eq(n\\,0),showinfo',
                '-frames:v','1','-an','-threads','1','-c:v','png','-fs',String(128*1024*1024),'-f','image2','-n',output],
                {signal,cwd:runRoot,timeoutMs:120000});
              settled=process.processControl?.directChildReaped===true&&process.processControl.closeObserved===true
                &&process.processControl.groupState==='ABSENT'&&process.processControl.quiescence==='GROUP_STOPPED';
              if(!settled)releaseBudget=false;
              await checked(writeFile(join(runRoot,'frame-process.json'),JSON.stringify({task,operationId,attemptId,
                clockId:clock.id,requestedSeconds:time,source:selection.selected.source,process},null,2)+'\n',{flag:'wx',mode:0o600}));
              if(!settled)fail('SELECTION_FRAME_WRITER_UNKNOWN');
              await pinAnalysisFile(selection.selected.source,scope);await pinAnalysisFile(runtime.ffmpeg,scope);
              if(process.error||process.exitCode!==0||process.signal!==null)fail(process.error??'SELECTION_FRAME_PROCESS_FAILED');
              const observations=[...process.stderr.matchAll(/\bpts_time:\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/g)].map(match=>Number(match[1]));
              if(observations.length!==1||process.stderrTruncatedBytes)fail('SELECTION_FRAME_CLOCK_UNVERIFIED');
              const observed=observations[0],index=Math.round(observed*fps),seconds=index/fps;
              if(!Number.isSafeInteger(index)||index<0||index>=clock.frameCount||Math.abs(seconds-observed)>0.00001
                ||observed<time-0.00001||Math.abs(time-seconds)>1/fps+1e-8)fail('SELECTION_FRAME_CLOCK_UNVERIFIED');
              const png=await pinAnalysisFile({path:output},scope);
              if(png.bytes<45||png.bytes>128*1024*1024)fail('SELECTION_FRAME_PNG_INVALID');
              const file=await open(output,constants.O_RDONLY|constants.O_NOFOLLOW);
              let width,height;
              try{
                const header=Buffer.alloc(24),tail=Buffer.alloc(12);
                const a=await checked(file.read(header,0,24,0)),b=await checked(file.read(tail,0,12,png.bytes-12));
                if(a.bytesRead!==24||b.bytesRead!==12||!header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
                  ||header.toString('ascii',12,16)!=='IHDR'||tail.toString('ascii',4,8)!=='IEND')fail('SELECTION_FRAME_PNG_INVALID');
                width=header.readUInt32BE(16);height=header.readUInt32BE(20);
                if(width<1||height<1||width*height>67108864)fail('SELECTION_FRAME_PNG_INVALID');
              }finally{await file.close();}
              await pinAnalysisFile(png,scope);await check();
              const frame={requestedSeconds:time,observedFrameIndex:index,observedSeconds:seconds,png:{...png,width,height}};
              frame.frameId=digest({ownerKey:record.ownerKey,task,operationId,attemptId,workingSource:ingest.workingSource,
                clockId:clock.id,...frame});
              const next=evidence?structuredClone(evidence):{clockId:clock.id,coverRequirements:{
                title:!selection.selected.content.title?.trim(),subtitle:!selection.selected.content.subtitle?.trim(),
                frame:selection.selected.source.frameSeconds===undefined},frames:[]};
              next.frames.push(frame);
              record=await bindings.asrPreparation({action:'update',task,operationId,attemptId,frameEvidence:next},captured,caller,signal);
              if(!sameIdentity(record.attempts.at(-1).frameEvidence,next))fail('SELECTION_FRAME_COMMIT_UNKNOWN');
              await options.assertFrameCommit(record);await check();
              evidence=next;frameHost.finish(runRoot);
            }catch(error){if(!settled&&runRoot)releaseBudget=false;throw error;}
          }
          await read();await check();return structuredClone(evidence);
        }finally{if(releaseBudget)mediaBudgets.delete(budget);}
      });
    },
    prepareAsr(input, options) {
      return asrOperation(input, options, async scope => {
        const { task, operationId, attemptId, captured, caller, signal, checked, check, selection, processing } = scope;
        const update = patch => checked(bindings.asrPreparation({ action: 'update', task, operationId, attemptId, ...patch }, captured, caller, signal));
        const record = await checked(bindings.asrPreparation({ action: 'read', task, operationId }, captured, caller, signal));
        const attemptIndex = record?.attempts.findIndex(item => item.attemptId === attemptId) ?? -1;
        if (record?.currentAttemptId !== attemptId || attemptIndex < 0 || !sameIdentity(record.selection,selection)) fail('ASR_PREPARATION_BINDING_CHANGED');
        // Preserve the first recorded language when retrying a legacy request without asrLanguage.
        const priorLanguage = record.attempts.slice(0, attemptIndex).reverse().find(item => item.parameters)?.parameters.language;
        let analysis, previous;
        if (processing) {
          const current = record?.attempts.find(item => item.attemptId === attemptId);
          previous = record?.attempts.find(item => item.attemptId === processing.parentAttemptId);
          if (record?.currentAttemptId !== attemptId || !sameIdentity(record.selection,selection) || !previous
            || !sameIdentity(current?.processing ?? null,processing) || processing.parent.attemptId !== previous.attemptId
            || processing.kind !== 'raw-reprocess' || processing.processingRevision !== asrRuntime.producer.sha256
            || !sameIdentity(processing.parent,current.failureObservation?.result?.reprocess ?? null)) fail('ASR_REPROCESS_BINDING_MISMATCH');
          await update({ stage: 'TRANSCRIPT_VALIDATING' });
          analysis = await verifyAsrAnalysis(scope, previous);
        } else {
          await update({ stage: 'ANALYZING' });
          analysis = await analyseAsr({ ...scope, update });
        }
        if (analysis.status === 'FAILED') return analysis;
        const parameters = previous ? { ...structuredClone(previous.parameters), attemptId }
          : { binding: asrBinding(scope), attemptId, input: fileRef(analysis.wav), language: priorLanguage ?? selection.request.asrLanguage ?? 'auto' };
        const runsRoot = join(selection.cwd, 'media-output', 'asr-preparations');
        await checked(mkdir(runsRoot, { recursive: true, mode: 0o700 }));
        const rootInfo = await checked(lstat(runsRoot));
        if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || await checked(realpath(runsRoot)) !== runsRoot || rootInfo.mode & 0o077) fail('ASR_RUNS_ROOT_INVALID');
        await update({ analysis, parameters });
        const adapter = createLocalAsrAdapter({ ...asrRuntime, runsRoot, assertCurrent: async binding => {
          if (!sameIdentity(binding,parameters.binding)) fail('ASR_PREPARATION_BINDING_CHANGED');
          await check();
        } });
        let stages = Promise.resolve();
        try {
          const control = { signal, onStage(stage) {
            stages = stages.then(() => update({ stage }));
            void stages.catch(failure => scope.abort(failure));
          } };
          const result = processing ? await adapter.reprocess(parameters, { ...control, parent: processing.parent })
            : await adapter.prepare(parameters, control);
          await stages; await check();
          return result;
        } finally { await stages; }
      });
    },
    recoverAsr(record, options) {
      const saved = structuredClone(record), attempt = saved.attempts.find(item => item.attemptId === saved.currentAttemptId);
      if (!attempt || saved.ownerKey !== digest(options.captured.accountOwner) || saved.cwd !== saved.selection.cwd) fail('ASR_PREPARATION_BINDING_CHANGED');
      return asrOperation({ task: saved.task, operationId: saved.operationId, attemptId: attempt.attemptId, selection: saved.selection }, options, async scope => {
        // Historical producer/worker pins bind receipts, while only the current runtime is executable.
        const sealedRead=options.sealedSelectionRead===true && !attempt.processing &&
          attempt.result?.status==='TRANSCRIBED_NOT_QC' && attempt.result.emptyResult===false && attempt.result.processSettled===true &&
          canReadSealedSelection(saved.selection);
        for (const ref of [saved.selection.selected.source, ...(options.failureOnly ? [] : sealedRead ?
          [runtime.ffmpeg,runtime.ffprobe,asrRuntime.runtimeManifest] : [
          ...Object.entries(saved.selection.runtime).map(([role,pin])=>({...pin,path:runtime[role].path})),
          {...saved.selection.asrRuntime.runtimeManifest,path:asrRuntime.runtimeManifest.path}])]) await pinAnalysisFile(ref, scope);
        if (!attempt.parameters) return recoverAnalysis(scope, attempt.analysisRun);
        const expected = { ownerKey: digest(scope.captured.accountOwner), sessionId: saved.task.sessionId, taskId: saved.task.taskId, operationId: saved.operationId };
        if (saved.ownerKey !== expected.ownerKey || attempt.parameters.attemptId !== attempt.attemptId
          || !sameIdentity(attempt.parameters.binding,expected) || !attempt.analysis
          || !sameIdentity(attempt.parameters.input,{ path: attempt.analysis.wav.path, sha256: attempt.analysis.wav.sha256 })
          || attempt.analysis.clockId !== saved.selection.selected.ingest?.clock.id
          || attempt.analysis.source.path !== saved.selection.selected.source.path
          || attempt.analysis.source.sha256 !== saved.selection.selected.source.sha256) fail('ASR_PREPARATION_BINDING_CHANGED');
        const analysisAttempt = attempt.processing ? saved.attempts.find(item => item.attemptId === attempt.processing.parentAttemptId) : attempt;
        if (!analysisAttempt) fail('ASR_REPROCESS_BINDING_MISMATCH');
        const analysis = await verifyAsrAnalysis(scope, analysisAttempt);
        if (!sameIdentity(analysis,attempt.analysis)) fail('ASR_REPROCESS_BINDING_MISMATCH');
        const adapter = createLocalAsrAdapter({ ...asrRuntime, runsRoot: join(saved.selection.cwd, 'media-output', 'asr-preparations'),
          assertCurrent: async binding => { if (!sameIdentity(binding,expected)) fail('ASR_PREPARATION_BINDING_CHANGED'); await scope.check(); } });
        return scope.checked(adapter.recover(attempt.parameters, { historicalRuntime: attempt.processing?.runtime ?? saved.selection.asrRuntime,
          expectedRequest: attempt.result?.request, expectedResult: attempt.result, failureOnly: options.failureOnly === true, ...(attempt.processing ? { parent: attempt.processing.parent } : {}) }));
      }, false);
    },
    async cancelAsr(input, captured) {
      captured.assertCurrent();
      const active = asrOperations.get(asrKey(input.task, input.operationId, input.attemptId, captured));
      if (active) { active.abort(error('ASR_CANCELLED')); await Promise.allSettled([active.promise]); }
      captured.assertCurrent();
    },
    async readTaskDisplayInputs(input, captured, options) {
      const request = structuredClone(input);
      const readHuman = bindings.readTaskDisplayHuman, allowPath = bindings.assertContentReadPath, verifyIngest = bindings.verifyIngest;
      let proof, result, resultSha;
      const data = () => result && ({ human: result.human, taskSnapshotSha256: result.taskSnapshotSha256,
        source: result.source, wav: result.wav, pcm: result.pcm, documents: result.documents, units: result.units,
        content: result.content, subtitleDisplay: result.subtitleDisplay });
      // Each stream chunk and ingest tick retains owner, task, service and cancellation checks.
      const quick = () => {
        captured.assertCurrent(); options.signal?.throwIfAborted(); controller.signal.throwIfAborted();
        if (closed || bindings.readTaskDisplayHuman !== readHuman || bindings.assertContentReadPath !== allowPath
          || request.ingest !== undefined && bindings.verifyIngest !== verifyIngest)
          fail('DISPLAY_INPUT_SOURCE_CHANGED');
        if (proof?.quickCheck) proof.quickCheck(); else proof?.check();
      };
      // At every file boundary: also the human proof and the complete result digest.
      const check = () => {
        quick();
        proof?.check();
        if (resultSha !== undefined && digest(data()) !== resultSha) fail('DISPLAY_INPUT_SOURCE_CHANGED');
      };
      const scope = {
        async check() { check(); await options.assertCurrent(); check(); },
        // Stream chunks retain owner, task, service and cancellation checks;
        // full persisted authority is checked at each file boundary.
        checkRead: quick,
        async checked(promise) { const value = await promise; await this.check(); return value; }
      };
      await scope.check();
      proof = await readHuman.call(bindings, request.task, captured, options);
      await scope.check();
      if (!proof) return null;
      const originalHuman = digest(proof.human), snapshotSha = proof.taskSnapshotSha256;
      const freshHuman = async () => {
        await scope.check();
        const current = await readHuman.call(bindings, request.task, captured, options);
        await scope.check(); current?.check();
        if (!current || current.taskSnapshotSha256 !== snapshotSha || digest(current.human) !== originalHuman)
          fail('DISPLAY_HUMAN_SOURCE_CHANGED');
      };
      const pin = async (ref, sourceFile = false) => {
        if (!ref || !absolute(ref.path) || !hash(ref.sha256)) fail('DISPLAY_INPUT_INVALID');
        await scope.check();
        if (sourceFile && request.ingest !== undefined) {
          // A Host-produced cache file is read through its verified ingest receipt,
          // never by relaxing the employee guard for the surrounding private directory.
          const source = request.source, working = request.ingest?.workingSource;
          if (typeof verifyIngest !== 'function' || !working || source.kind !== working.kind
            || source.path !== working.path || source.sha256 !== working.sha256) fail('DISPLAY_INPUT_SOURCE_CHANGED');
          await verifyIngest.call(bindings, request.ingest, { signal: options.signal, assertCurrent: () => scope.check(), assertTick: quick,
            ...(options.historicalProducer ? { historicalProducer: options.historicalProducer } : {}) });
        } else await allowPath.call(bindings, ref.path);
        await scope.check();
        return pinAnalysisFile(ref, scope);
      };
      const source = await pin(request.source, true), content = request.content ?? {};
      if (Object.hasOwn(content, 'cues') || content.subtitleCues !== undefined && content.transcripts?.length) fail('DISPLAY_INPUT_INVALID');
      const refs = content.transcripts ?? [];
      if (!Array.isArray(refs) || (refs.length > 0) !== (content.wav !== undefined)
        || new Set(refs.map(ref => ref?.path)).size !== refs.length) fail('DISPLAY_INPUT_INVALID');
      const wav = content.wav === undefined ? undefined : await pin(content.wav);
      const pcm = wav === undefined ? undefined : await analysisPcm(wav, scope);
      const documents = [], units = [], transcriptSentenceEnds = [];
      let previousSample = 0;
      for (const ref of refs) {
        const pinned = await pin(ref);
        if (pinned.bytes > 32 * 1024 * 1024) fail('TRANSCRIPT_TOO_LARGE');
        const handle = await open(ref.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        let bytes;
        try {
          await scope.check();
          bytes = Buffer.alloc(pinned.bytes + 1);
          let offset = 0;
          while (offset < bytes.length) {
            const part = await scope.checked(handle.read(bytes, offset, bytes.length - offset, offset));
            if (!part.bytesRead) break;
            offset += part.bytesRead;
          }
          if (offset !== pinned.bytes) fail('DISPLAY_INPUT_SOURCE_CHANGED');
          bytes = bytes.subarray(0, offset);
          if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) fail('DISPLAY_INPUT_SOURCE_CHANGED');
        } finally { await handle.close(); }
        await pin(ref);
        let document;
        try { document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
        catch { fail('TRANSCRIPT_INVALID'); }
        if (!document || document.schema_version !== 'baishang-local-wav-transcript.v1'
          || document.status !== 'TRANSCRIBED_NOT_QC' || document.source?.sha256 !== wav.sha256
          || document.source?.samples !== pcm.samples || !Array.isArray(document.words)) fail('TRANSCRIPT_INVALID');
        const timeline = Object.hasOwn(document, 'timeline') ? document.timeline
          : { coordinate_system: 'SOURCE_WAV_ABSOLUTE_SECONDS', start_sample: 0, end_sample: pcm.samples, sample_rate: 16000 };
        if (!timeline || timeline.coordinate_system !== 'SOURCE_WAV_ABSOLUTE_SECONDS' || timeline.sample_rate !== 16000
          || !Number.isSafeInteger(timeline.start_sample) || !Number.isSafeInteger(timeline.end_sample)
          || timeline.start_sample < previousSample || timeline.start_sample >= timeline.end_sample
          || timeline.end_sample > pcm.samples) fail('TRANSCRIPT_INVALID');
        previousSample = timeline.end_sample;
        if (document.segments !== undefined && (!Array.isArray(document.segments)
          || document.segments.some(segment => !segment || !Array.isArray(segment.words))
          || digest(document.segments.flatMap(segment => segment.words)) !== digest(document.words))) fail('TRANSCRIPT_INVALID');
        if (units.length + document.words.length > 20000) fail('TRANSCRIPT_TOO_LARGE');
        let previousEnd = timeline.start_sample / 16000;
        for (const word of document.words) {
          if (!word || typeof word.word !== 'string' || !word.word.trim() || [...word.word].length > 4096
            || /[\u0000-\u0009\u000b-\u001f\u007f]/u.test(word.word) || !Number.isFinite(word.start) || !Number.isFinite(word.end)
            || word.start < previousEnd - 1e-8 || word.end <= word.start || word.end > timeline.end_sample / 16000 + 1e-8)
            fail('TRANSCRIPT_INVALID');
          units.push({ text: word.word, start: word.start, end: word.end,
            ...(word.layers === undefined ? {} : { layers: structuredClone(word.layers) }) });
          previousEnd = word.end;
        }
        let sentenceOffset = units.length - document.words.length;
        for (const segment of document.segments ?? [{words:document.words}]) {
          sentenceOffset += segment.words.length;
          if (segment.words.length) transcriptSentenceEnds.push(sentenceOffset - 1);
        }
        documents.push(document);
      }
      if (refs.length && !units.length) fail('TRANSCRIPT_NOT_AVAILABLE');
      if (!refs.length) {
        if (content.subtitleCues !== undefined && (!Array.isArray(content.subtitleCues)
          || !content.subtitleCues.length || content.subtitleCues.length > 20000)) fail('DISPLAY_INPUT_INVALID');
        let previousEnd = 0;
        for (const cue of content.subtitleCues ?? []) {
          if (!cue || typeof cue.text !== 'string' || !cue.text.trim() || cue.text.length > 4096
            || !Number.isFinite(cue.start) || !Number.isFinite(cue.end)
            || cue.start < previousEnd || cue.end <= cue.start) fail('DISPLAY_INPUT_INVALID');
          units.push(structuredClone(cue));
          previousEnd = cue.end;
        }
      }
      let projected;
      if (request.mode !== undefined) {
        if (request.mode !== 'final' && request.mode !== 'preview') fail('SUBTITLE_DISPLAY_INVALID');
        const human = proof.human;
        if (typeof human?.rawText !== 'string' || !hash(human.contentSha256)) fail('DISPLAY_HUMAN_SOURCE_INVALID');
        // Only the observed original human (including a bound redo requirement)
        // can grant an exception. Material, transcript and tool strings cannot.
        const instruction = [human.requirements?.text, human.rawText].filter(value => typeof value === 'string').join('\n').trim();
        let titleQuestionMarks = false, subtitleVerbatim;
        for (const line of instruction.split(/\n/u).map(value => value.trim()).filter(Boolean)) {
          if (/^主标题请保留问号和叹号(?:\s+其他字幕按默认)?$/u.test(line)) titleQuestionMarks = true;
          else {
            const verbatim = /^字幕逐字原样使用 ([\s\S]+) 保留全部标点$/u.exec(line);
            if (verbatim) {
              if (subtitleVerbatim !== undefined && subtitleVerbatim !== verbatim[1]) fail('VISIBLE_TEXT_EXCEPTION_UNVERIFIED');
              subtitleVerbatim = verbatim[1];
            } else if (/(?:保留.{0,12}(?:标点|问号|叹号)|verbatim|keep.{0,20}punctuation)/iu.test(line)
              && !/(?:不要|不|无需)保留标点/u.test(line)) fail('VISIBLE_TEXT_EXCEPTION_UNVERIFIED');
          }
        }
        if ((titleQuestionMarks || subtitleVerbatim !== undefined) && /(?:不要|无需|不)保留标点/u.test(instruction)) fail('VISIBLE_TEXT_EXCEPTION_UNVERIFIED');
        const showSubtitles = request.targets === undefined || request.targets.some(target => target.kind === 'subtitle');
        const semantic = showSubtitles ? structuredClone(units) : [];
        if (showSubtitles && request.subtitleRevision !== undefined) {
          const revision = request.subtitleRevision;
          if (!refs.length || !Array.isArray(revision?.replacements)) fail('SUBTITLE_DISPLAY_INVALID');
          const seen = new Set();
          for (const replacement of revision.replacements) {
            const index = replacement?.wordIndex;
            if (!Number.isSafeInteger(index) || index < 0 || index >= semantic.length || seen.has(index)
              || typeof replacement.text !== 'string' || !replacement.text.trim()) fail('SUBTITLE_DISPLAY_INVALID');
            seen.add(index);
            // A flat word correction cannot invent a replacement for each layer.
            if (semantic[index].layers && semantic[index].text !== replacement.text) fail('SUBTITLE_DISPLAY_INVALID');
            semantic[index].text = replacement.text;
          }
        }
        if (showSubtitles && subtitleVerbatim !== undefined && (semantic.length ? semantic.map(unit => unit.text).join('') !== subtitleVerbatim
          : content.subtitleText !== subtitleVerbatim)) fail('VISIBLE_TEXT_EXCEPTION_UNVERIFIED');
        const visible = structuredClone(content);
        for (const field of ['title', 'subtitle', 'subtitleText']) {
          if (visible[field] === undefined || field === 'subtitleText' && !showSubtitles) continue;
          if (field === 'title' && titleQuestionMarks) visible[field] = visible[field].split(/([?？!！])/u)
            .map(part => /^[?？!！]$/u.test(part) ? part : displayTextWithoutPunctuation(part)).join('');
          else if (!(field === 'subtitleText' && subtitleVerbatim === visible[field]))
            visible[field] = displayTextWithoutPunctuation(visible[field]);
        }
        if (showSubtitles && subtitleVerbatim === undefined && typeof visible.subtitleText === 'string') visible.subtitleText = simplifiedDisplayText(visible.subtitleText);
        // Engine and independent reserve derive these global indices from the
        // validated adopted dialogue plan; selected ranges need not include the full tail.
        const sentenceEnds = showSubtitles ? request.sentenceEnds : undefined;
        if (sentenceEnds !== undefined && (!Array.isArray(sentenceEnds)
          || !sentenceEnds.length
          || sentenceEnds.some((index, i, all) => !Number.isSafeInteger(index) || index < 0 || index >= semantic.length || i > 0 && index <= all[i - 1]))) fail('SUBTITLE_DISPLAY_INVALID');
        const ends = sentenceEnds === undefined ? new Set(refs.length ? transcriptSentenceEnds : semantic.map((_, index) => index)) : new Set(sentenceEnds);
        const simplified = subtitleVerbatim === undefined ? simplifiedDisplayTexts(semantic.map(unit => unit.text)) : null;
        const displayed = semantic.map((unit, index) => {
          const project = text => subtitleVerbatim === undefined && ends.has(index) ? displayTextWithoutPunctuation(text) : text;
          if (unit.layers) {
            const layers = unit.layers.map(layer => ({ trackId: layer.trackId, text: project(subtitleVerbatim === undefined ? simplifiedDisplayText(layer.text) : layer.text) }));
            return { text: layers.map(layer => layer.text).join('\n'), layers };
          }
          let text = simplified?.[index] ?? unit.text;
          if (simplified && refs.length) {
            // ASR can attach a separator to either token next to a Han character.
            // Keep separators between Latin words and keep the original timed unit.
            if (/^ +\p{Script=Han}/u.test(text) || /\p{Script=Han} *$/u.test(semantic[index - 1]?.text ?? '')) text = text.replace(/^ +/u, '');
            if (/\p{Script=Han} +$/u.test(text) || /^ *\p{Script=Han}/u.test(semantic[index + 1]?.text ?? '')) text = text.replace(/ +$/u, '');
          }
          return { text: project(text) };
        });
        const display = semantic.length ? subtitleDisplayProjection({
          mode: request.mode, snapshot: { ownerKey: digest(captured.accountOwner),
            sessionId: request.task.sessionId, taskId: request.task.taskId, operationId: request.operationId },
          source: request.source, content,
          ...(request.subtitleRevision === undefined ? {} : { subtitleRevision: request.subtitleRevision })
        }, semantic, displayed) : undefined;
        projected = { content: visible, ...(display === undefined ? {} : { subtitleDisplay: display }) };
      }
      const assertCurrent = async () => {
        await scope.check();
        await pin(request.source, true);
        if (content.wav !== undefined) await pin(content.wav);
        for (const ref of refs) await pin(ref);
        await freshHuman();
        check();
      };
      result = { human: structuredClone(proof.human), taskSnapshotSha256: snapshotSha,
        source, ...(wav === undefined ? {} : { wav, pcm }), documents, units, ...projected, check, assertCurrent };
      resultSha = digest(data());
      await assertCurrent();
      return result;
    },
    async readTaskDisplayHuman(task, captured, options) {
      const requested=structuredClone(task),owned=subject(requested.sessionId,captured),cwd=owned.session.header.cwd;
      const key=Symbol.for('huizuo.task-settings.scope.v1'),global=globalThis[key];
      const scope=global?.schema==='huizuo-task-settings.v1'?global:ctx.get('taskSettings');
      if(typeof scope?.current!=='function')fail('TASK_SETTINGS_UNAVAILABLE');
      const current=scope.current,readTask=scope.task,assertScope=scope.assertCurrent,snapshot=current.call(scope),snapshotSha=snapshot?.sha256;
      const boundTask=typeof readTask==='function'?readTask.call(scope):snapshot?.task;
      const reader=bindings.readDisplayHumanSource;
      const quickCheck=()=>{
        captured.assertCurrent();owned.check();options.signal?.throwIfAborted();controller.signal.throwIfAborted();
        if(closed||owned.session.header.cwd!==cwd||scope.current!==current||current.call(scope)!==snapshot
          ||scope.assertCurrent!==assertScope||globalThis[key]!==global||(scope!==global&&ctx.get('taskSettings')!==scope)||bindings.readDisplayHumanSource!==reader)fail('TASK_SETTINGS_DRIFT');
        if(scope.task!==readTask||(typeof readTask==='function'?readTask.call(scope):snapshot?.task)!==boundTask)fail('TASK_SETTINGS_DRIFT');
        if(!snapshot||snapshot.task?.sessionId!==requested.sessionId||boundTask?.sessionId!==requested.sessionId)fail('TASK_EXECUTION_UNTRUSTED');
      };
      const check=()=>{
        quickCheck();
        return taskExecutionFor(snapshot,{expectedSha256:snapshotSha,ownerKey:digest(captured.accountOwner)});
      };
      // The existing Host scope carries the original pipeline's frozen human
      // identity. Tool/renderer arguments cannot supply or replace that identity.
      if(!check())return null;
      const assertCurrent=async()=>{check();await assertScope?.call(scope);check();await options.assertCurrent();check();};
      await assertCurrent();
      const expected={...snapshot.execution.humanSource,cwd};
      const human=await reader.call(bindings,expected,captured,{...options,assertCurrent,frozenTaskSnapshot:snapshot});
      check();return {human,taskSnapshotSha256:snapshotSha,check,quickCheck};
    },
    async readDisplayHumanSource(expected, captured, options) {
      const request=structuredClone(expected);
      if(!request||typeof request.sessionId!=='string'||!request.sessionId||!absolute(request.cwd)
        ||typeof request.humanMessageId!=='string'||!request.humanMessageId||!hash(request.contentSha256))fail('DISPLAY_HUMAN_SOURCE_INVALID');
      const names=['sessionQuery','workspaceRegistry','goals','videoSettingsBindings'];
      const services=names.map(name=>ctx.get(name)),[query,registry,goals,currentBindings]=services,epoch=sourceRegistration;
      // Scope proxies wrap methods on every read; pin the underlying implementation.
      const implementations=services.map(serviceIdentity),[queryImpl,registryImpl,goalsImpl,bindingsImpl]=implementations;
      const watched=[[queryImpl,'observeSession'],[registryImpl,'list'],[goalsImpl,'get'],
        [bindingsImpl,typeof bindingsImpl?.captureGenerationOwner==='function'?'captureGenerationOwner':'captureOwner']];
      if(watched.some(([service,key])=>typeof service?.[key]!=='function'))fail('SOURCE_STATE_UNAVAILABLE');
      const methods=watched.map(([service,key])=>service[key]);
      const captures=[bindingsImpl.captureOwner,bindingsImpl.captureGenerationOwner];
      const frozen=options.frozenTaskSnapshot,key=Symbol.for('huizuo.task-settings.scope.v1'),global=globalThis[key];
      const scope=frozen?(global?.schema==='huizuo-task-settings.v1'?global:ctx.get('taskSettings')):undefined;
      const current=scope?.current;
      const check=()=>{
        captured.assertCurrent();options.signal?.throwIfAborted();controller.signal.throwIfAborted();
        if(closed||epoch!==sourceRegistration||names.some((name,i)=>serviceIdentity(ctx.get(name))!==serviceIdentity(services[i]))
          ||watched.some(([service,key],i)=>service[key]!==methods[i])
          ||bindingsImpl.captureOwner!==captures[0]||bindingsImpl.captureGenerationOwner!==captures[1])fail('SOURCE_SERVICE_CHANGED');
        if(frozen){
          const source=frozen.execution?.humanSource;
          if(typeof current!=='function'||scope.current!==current||current.call(scope)!==frozen||globalThis[key]!==global
            ||(scope!==global&&serviceIdentity(ctx.get('taskSettings'))!==serviceIdentity(scope))
            ||source?.sessionId!==request.sessionId||source.humanMessageId!==request.humanMessageId||source.contentSha256!==request.contentSha256
            ||!taskExecutionFor(frozen,{expectedSha256:frozen.sha256,ownerKey:digest(captured.accountOwner)}))fail('TASK_EXECUTION_UNTRUSTED');
        }
      };
      let observation,authority;
      try {
        check();observation=await query.observeSession(request.sessionId,{signal:options.signal,projectionMode:'none'});check();
        const header=observation.header;
        const identity=()=>{
          check();
          if(observation.header!==header||header?.id!==request.sessionId||header.cwd!==request.cwd
            ||!ownerMatches(header.accountOwner,captured.accountOwner)||header.origin!==undefined||header.parentSession!==undefined
            ||header.delegationDepth!==undefined&&header.delegationDepth!==0)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
          if(!Array.isArray(registry.archivedSessionIds)||registry.archivedSessionIds.includes(request.sessionId))fail('SOURCE_STATE_UNAVAILABLE');
          const workspaces=registry.list().filter(row=>row.path===request.cwd&&row.sessionIds?.includes(request.sessionId));
          check();if(workspaces.length!==1||typeof workspaces[0].id!=='string')fail('SOURCE_WORKSPACE_UNAVAILABLE');
        };
        identity();authority=createArkSessionAuthority(ctx,request.cwd);
        const live=frozen?ctx.agents?.get(request.sessionId):undefined,liveSession=live?.session;
        const historicalHuman=()=>{
          if(!live||frozen?.capturedBy!=='produce_video'||!Number.isFinite(Date.parse(frozen.capturedAt)))return;
          const events=observation.events,own=e=>Number.isSafeInteger(e.seq)&&e.seq>=observation.inheritedEventCount&&liveSession.isOwnSeq?.(e.seq);
          const isHuman=e=>e?.type==='user/message'&&e.data?.role==='user'&&e.data.source?.kind==='user'
            &&Object.keys(e.data.source).every(k=>['kind','rpcId','clientTimeZone'].includes(k));
          const text=e=>(e.data.content??[]).filter(b=>b.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n').replace(/\r\n?/gu,'\n').trim();
          const current=(liveSession.snapshotEvents?.()??liveSession.events)?.findLast(isHuman),latest=events.findLast(isHuman);
          if(!current||!own(current)||!sameIdentity(current,latest)||!/\boperationId\b/u.test(text(current))
            ||!/\battemptId\b/u.test(text(current))||!authority.isTaskContinuation(live,text(current)))return;
          // Only the verified frozen task supplies the cutoff and expected hash.
          // Rebuild display text from its original native records, not today's plan.
          const history=events.filter(e=>own(e)&&Number.isFinite(e.time)&&e.time<=Date.parse(frozen.capturedAt));
          const humans=history.filter(isHuman),matches=humans.filter(e=>e.data.id===request.humanMessageId);
          if(matches.length!==1)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
          const human=matches[0],turn=history.findLast(e=>e.seq<=human.seq&&e.type==='turn/start')?.data?.turn;
          if(!Number.isSafeInteger(turn))fail('DISPLAY_HUMAN_SOURCE_CHANGED');
          const answers=taskQuestionAnswers(liveSession,history,human,turn),base=taskQuestionText(text(human),answers),calls=new Map(),rows=[],seen=new Set();
          for(const event of history){
            const message=event.data?.message;
            if(event.type==='assistant/message'&&message?.role==='assistant'&&message.source?.kind==='model')for(const call of message.content??[]){
              if(call.type!=='tool-call'||!['schedule_create','schedule_edit'].includes(call.name))continue;
              if(typeof call.id!=='string'||!call.id||calls.has(call.id))fail('DISPLAY_HUMAN_SOURCE_CHANGED');
              let input;try{input=JSON.parse(call.arguments);}catch{fail('DISPLAY_HUMAN_SOURCE_CHANGED');}
              calls.set(call.id,{event,name:call.name,input});
            }
            if(event.type!=='tool/result'||!calls.has(message?.toolCallId))continue;
            const call=calls.get(message.toolCallId);
            if(message.role!=='tool'||message.isError!==false||message.source?.kind!=='tool'||message.source.callId!==message.toolCallId
              ||seen.has(message.toolCallId)||event.seq<=call.event.seq||event.data.turn!==call.event.data.turn||event.data.step!==call.event.data.step
              ||message.content?.length!==1||message.content[0].type!=='text')fail('DISPLAY_HUMAN_SOURCE_CHANGED');
            let output;try{output=JSON.parse(message.content[0].text);}catch{fail('DISPLAY_HUMAN_SOURCE_CHANGED');}
            seen.add(message.toolCallId);rows.push({...call,result:event,output});
          }
          const creates=rows.filter(row=>{
            if(row.name!=='schedule_create')return false;
            let origin=humans.findLast(e=>e.seq<row.event.seq);
            while(origin&&continuationIntent(text(origin)))origin=humans.findLast(e=>e.seq<origin.seq);
            return origin?.data.id===human.data.id&&row.input.target==='this_session'&&row.input.prompt===row.output?.prompt&&row.output.kind==='rrule'
              &&row.output.target?.kind==='session'&&row.output.target.sessionId===request.sessionId&&row.output.status==='active';
          });
          if(creates.length!==1)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
          let state=creates[0].output,previous=creates[0].result.seq;const edits=new Map();
          for(const row of rows.filter(row=>row.name==='schedule_edit'&&row.input.id===state.id)){
            const editor=humans.findLast(e=>e.seq<row.event.seq),editTurn=history.findLast(e=>e.seq<=editor?.seq&&e.type==='turn/start')?.data?.turn;
            if(!editor||editTurn!==row.event.data.turn||row.event.seq<=previous||row.input.action!=='update'
              ||row.output?.id!==state.id||row.output.kind!=='rrule'||row.output.target?.kind!=='session'||row.output.target.sessionId!==request.sessionId
              ||!['active','paused'].includes(row.output.status)||!(Date.parse(row.output.updatedAt)>Date.parse(state.updatedAt))
              ||['title','prompt'].some(k=>row.output[k]!== (row.input[k]??state[k]))
              ||row.input.rrule!==undefined&&row.output.rrule!==row.input.rrule)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
            edits.set(editor.data.id,taskQuestionText(text(editor),taskQuestionAnswers(liveSession,history.filter(e=>e.seq<row.event.seq),editor,editTurn)));
            state=row.output;previous=row.result.seq;
          }
          const requirements=base+(edits.size?'\n已确认的计划修改（后文覆盖同项旧要求）：\n'+[...edits.values()].join('\n'):'');
          // The live source hashes the consolidated schedule requirements, including any answers in its text.
          const contentSha256=digest({source:human.data.source,content:human.data.content,
            ...(requirements!==base?{scheduleRequirements:requirements}:answers.length?{questionAnswers:answers}:{})});
          if(contentSha256!==request.contentSha256)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
          identity();return {humanMessageId:human.data.id,sessionId:request.sessionId,contentSha256,turn,capturedAt:new Date(human.time).toISOString(),rawText:text(human),
            ...(answers.length?{questionAnswers:structuredClone(answers)}:{}),requirements:{humanMessageId:human.data.id,contentSha256,text:requirements}};
        };
        const read=()=>{
          identity();
          let session=observation;
          if(frozen){
            const events=observation.events,matches=Array.isArray(events)?events.filter(e=>e.type==='user/message'&&e.data?.id===request.humanMessageId):[];
            if(matches.length!==1||!Number.isSafeInteger(observation.inheritedEventCount)||observation.inheritedEventCount<0
              ||!Number.isSafeInteger(matches[0].seq)||matches[0].seq<observation.inheritedEventCount)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
            const message=matches[0].data;
            // A plain original human is fully identified by the frozen source and content.
            // Other frozen digests can include verified answers or native plan edits.
            const plainFrozenHuman=message.source?.kind==='user'&&digest({source:message.source,content:message.content})===request.contentSha256;
            // A scheduled human includes verified answers and native plan edits.
            // Keep the real registered agent so the existing reader can prove its
            // delivery; truncating at the original user would erase that proof.
            if(live&&!plainFrozenHuman){
              if(ctx.agents.get(request.sessionId)!==live||ctx.sessions?.get(request.sessionId)!==liveSession
                ||live.session!==liveSession||liveSession.header.id!==header.id||liveSession.header.cwd!==request.cwd)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
              const historical=historicalHuman();if(historical)return historical;
              const active=readArkTaskSource({agent:live,signal:options.signal},authority);
              active.assertActivePlan?.();identity();
              if(active.sessionId===request.sessionId&&active.humanMessageId===request.humanMessageId&&active.contentSha256===request.contentSha256)
                return structuredClone({...active});
            }
            // Only display projection may read the frozen task's original user event.
            // Live intent and followup authorization still read the current user.
            session={header,events:events.filter(e=>e.seq<=matches[0].seq)};
          }
          const human=readArkTaskSource({agent:{session},signal:options.signal},authority);
          human.assertActivePlan?.();identity();
          if(human.sessionId!==request.sessionId||human.humanMessageId!==request.humanMessageId
            ||human.contentSha256!==request.contentSha256)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
          // The existing reader alone supplies raw text and adjacent redo requirements.
          // No renderer, transcript or model-produced field can become an exception.
          return structuredClone({...human});
        };
        const human=read();await options.assertCurrent();identity();
        if(!sameIdentity(read(),human))fail('DISPLAY_HUMAN_SOURCE_CHANGED');
        return human;
      } finally {authority?.close();observation?.[Symbol.dispose]?.();}
    },
    async readSourceConversation({ sessionId, cwd }, captured, signal) {
      const query = ctx.get('sessionQuery'), registry = ctx.get('workspaceRegistry'), epoch = sourceRegistration;
      const check = () => {
        captured.assertCurrent(); signal?.throwIfAborted();
        if (closed || epoch !== sourceRegistration || serviceIdentity(ctx.get('sessionQuery')) !== serviceIdentity(query)
          || serviceIdentity(ctx.get('workspaceRegistry')) !== serviceIdentity(registry)) fail('SOURCE_SERVICE_CHANGED');
      };
      check();
      if (typeof query?.observeSession !== 'function' || typeof registry?.list !== 'function')
        return { status: 'unknown', reason: 'SOURCE_STATE_UNAVAILABLE' };
      let observation;
      try {
        observation = await query.observeSession(sessionId, { signal, projectionMode: 'none' });
        check();
        const header = observation.header;
        if (header?.id !== sessionId || !ownerMatches(header.accountOwner, captured.accountOwner) || header.cwd !== cwd)
          return { status: 'forbidden', reason: 'SOURCE_BINDING_MISMATCH' };
        const archived = registry.archivedSessionIds;
        if (!Array.isArray(archived)) return { status: 'unknown', reason: 'SOURCE_STATE_UNAVAILABLE' };
        if (archived.includes(sessionId)) return { status: 'archived', reason: 'SOURCE_SESSION_ARCHIVED' };
        const workspaces = registry.list().filter(item => item.path === cwd && item.sessionIds?.includes(sessionId));
        check();
        if (workspaces.length !== 1 || typeof workspaces[0].id !== 'string')
          return { status: 'unknown', reason: 'SOURCE_WORKSPACE_UNAVAILABLE' };
        return { status: 'available', reason: null, sessionId,
          workspace: { workspaceId: workspaces[0].id, path: cwd } };
      } catch (error) {
        check();
        if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return { status: 'missing', reason: 'SOURCE_SESSION_MISSING' };
        return { status: 'unknown', reason: 'SOURCE_STATE_UNAVAILABLE' };
      } finally { observation?.[Symbol.dispose]?.(); }
    },
    async prepareLocalRevisionSession({sessionId,cwd}, captured, signal, activate) {
      const epoch=sourceRegistration,query=ctx.get('sessionQuery'),activation=ctx.get('sessionController');
      if(typeof activation?.resolveAgent!=='function'||typeof query?.observeSession!=='function')return false;
      const check=()=>{
        captured.assertCurrent();signal?.throwIfAborted();controller.signal.throwIfAborted();
        if(closed||epoch!==sourceRegistration||serviceIdentity(ctx.get('sessionController'))!==serviceIdentity(activation)
          ||serviceIdentity(ctx.get('sessionQuery'))!==serviceIdentity(query))fail('SOURCE_SERVICE_CHANGED');
      };
      const source=await bindings.readSourceConversation({sessionId,cwd},captured,signal);check();
      if(source.status!=='available'||source.sessionId!==sessionId||source.workspace?.path!==cwd)return false;
      let observed;
      try {
        observed=await query.observeSession(sessionId,{signal});
        check();
        const header=observed.header,values=observed.projections?.values,inbox=values?.inbox;
        const lastTurn=observed.events.findLast(event=>event.type==='turn/start'||event.type==='turn/end');
        if(header?.id!==sessionId||header.cwd!==cwd||!ownerMatches(header.accountOwner,captured.accountOwner)
          ||header.origin!==undefined||header.parentSession!==undefined||header.delegationDepth!==undefined&&header.delegationDepth!==0
          ||lastTurn?.type==='turn/start'||values?.goal?.goal?.phase==='active'
          ||!Array.isArray(inbox?.['next-turn'])||!Array.isArray(inbox['next-step'])||inbox['next-turn'].length||inbox['next-step'].length)return false;
      } catch {
        check();return false;
      } finally {observed?.[Symbol.dispose]?.();}
      if(!activate)return true;
      const found=await activation.resolveAgent(sessionId);check();
      if(found.error)throw found.error;
      const owned=subject(sessionId,captured),agent=found.agent;
      if(agent?.session!==owned.session||ctx.agents.get(sessionId)!==agent||owned.session.header.cwd!==cwd)fail('SOURCE_BINDING_MISMATCH');
      const current=await bindings.readSourceConversation({sessionId,cwd},captured,signal);check();owned.check();
      return current.status==='available'&&current.workspace?.workspaceId===source.workspace.workspaceId&&current.workspace?.path===cwd
        &&agent.isQuiescent===true&&agent.inbox.nextTurn.length===0&&agent.inbox.nextStep.length===0
        &&ctx.agents.turnBoundaryOf(owned.session).openTurnStartSeq===null&&ctx.get('goals')?.get(agent)?.phase!=='active';
    },
    async works(request, caller, signal) {
      let generation=['readGeneration','cancelGeneration','resumeGeneration'].includes(request?.action);
      const captured = captureGenerationOwner(), mediaOwner=generation?null:captureOwner(), service = ctx.get('videoWorks');
      if (typeof service?.call !== 'function') fail('VIDEO_WORKS_UNAVAILABLE');
      signal?.throwIfAborted(); captured.assertCurrent();
      // This callback is private Host control. Only an account-owned ledger row can select generation scope.
      const result = await service.call(request, caller, signal, {onGenerationScope(){generation=true;}});
      captured.assertCurrent(); signal?.throwIfAborted();
      if (!generation) {mediaOwner?.assertCurrent();if(ctx.get('videoWorks') !== service)fail('VIDEO_WORKS_SERVICE_CHANGED');}
      return result;
    },
    async taskHistory(task, captured, caller, version, signal, inputs) {
      captured.assertCurrent();
      const owned=subject(task.sessionId,captured), service=ctx.get('videoWorks');
      const registration=ctx.reflect._getImpl('videoWorks'), epoch=asrRegistration, cwd=owned.session.header.cwd;
      const check=()=>{
        owned.check();signal?.throwIfAborted();controller.signal.throwIfAborted();
        if(owned.session.header.cwd!==cwd)fail('WORKSPACE_CHANGED');
        if(epoch!==asrRegistration||ctx.reflect._getImpl('videoWorks')!==registration||serviceIdentity(ctx.get('videoWorks'))!==serviceIdentity(service))fail('VIDEO_WORKS_SERVICE_CHANGED');
      };
      check();
      if(typeof service?.readTaskSettings!=='function')fail('TASK_HISTORY_UNAVAILABLE');
      const result=await service.readTaskSettings(task,caller,signal?AbortSignal.any([controller.signal,signal]):controller.signal,version,inputs);
      check();
      return result;
    },
    readRenderOperation(input,captured,caller,signal) {
      return readWorkOperation('readRenderOperation',input,captured,caller,signal);
    },
    lookupExecution(input,captured,caller,signal) {
      return readWorkOperation('lookupExecution',input,captured,caller,signal);
    },
    async readRegistrationDiagnostic(bound, captured, caller, signal) {
      const { task, reservation, requestDigest } = bound;
      if (caller?.sessionId !== task.sessionId) fail('TASK_NOT_OWNED');
      const owned = subject(task.sessionId, captured);
      const sessionCwd = owned.session.header.cwd;
      const service = ctx.get('videoWorks');
      const registration = ctx.reflect._getImpl('videoWorks');
      const check = () => {
        owned.check();
        if (owned.session.header.cwd !== sessionCwd) fail('TASK_EXECUTION_UNTRUSTED');
        signal?.throwIfAborted();
        controller.signal.throwIfAborted();
        if (ctx.reflect._getImpl('videoWorks') !== registration || serviceIdentity(ctx.get('videoWorks')) !== serviceIdentity(service)) fail('VIDEO_WORKS_SERVICE_CHANGED');
      };
      const { operationId, reservationId, version, workId } = reservation;
      const ownerKey = digest(captured.accountOwner);
      const recordId = digest({ownerKey, operationId, kind:'settings'});
      const record = join('writer-records', recordId, 'manifest-completed.json');
      const locator = await service.readRenderOperation({task, operationId}, caller, signal);
      check();
      if (!locator || locator.workId !== workId || locator.version !== version || locator.reservationId !== reservationId
        || locator.status !== 'PROCESSING' || bound.status !== 'PROCESSING' || bound.receipt) return;
      const unknown = { outcome:'RESULT_UNKNOWN', registeredReceipt:false, record };
      let evidence;
      try {
        const packet = JSON.parse(await readPublicationBytes(join(config.root,'members',ownerKey,record), undefined, check));
        const result = packet.confirmation?.result, bind = result?.publicationBinding;
        const expected = { ownerKey, operationId, reservationId, version, workId, requestDigest, sessionId:task.sessionId, taskId:task.taskId };
        if (packet.schemaVersion !== 1 || packet.confirmation?.recordId !== recordId || result?.status !== 'ARTIFACTS_CONFIRMED'
          || !bind || Object.entries(expected).some(([key,value]) => bind[key] !== value)) return {...unknown,reason:'WRITER_RECORD_UNVERIFIED'};
        const root = result.outputRoot?.path, manifest = packet.manifest;
        if (!absolute(root) || manifest?.path !== join(root,'manifest.json')) return {...unknown,reason:'WRITER_RECORD_UNVERIFIED'};
        const file = JSON.parse(await readPublicationBytes(manifest.path, manifest, check));
        if (file.work_id !== workId || file.reservation_id !== reservationId || file.operation_id !== operationId || file.version !== version
          || file.session_id !== task.sessionId || file.task_id !== task.taskId || file.snapshot?.sha256 !== bind.snapshotSha256
          || file.snapshot?.id !== bind.snapshotId || file.request_sha256 !== bind.requestSha256) return {...unknown,reason:'WRITER_RECORD_UNVERIFIED'};
        const frozenParent = bound.snapshot?.outputDirectory ?? join(bound.cwd,'media-output');
        const observedParent = dirname(root);
        evidence = {...unknown, frozenParent, observedParent, observedManifest:manifest.path,
          outcome:observedParent === frozenParent ? 'RESULT_UNKNOWN' : 'EXISTS_EVIDENCE_MISMATCH',
          reason:observedParent === frozenParent ? 'REGISTRATION_RECEIPT_MISSING' : 'OUTPUT_PARENT_MISMATCH'};
      } catch (failure) {
        check();
        evidence = {...unknown,reason:failure.code === 'ENOENT' ? 'WRITER_EVIDENCE_MISSING' : 'WRITER_RECORD_UNVERIFIED'};
      }
      const latest = await service.readRenderOperation({task, operationId}, caller, signal);
      check();
      if (latest?.status === locator.status && latest.workId === workId && latest.version === version && latest.reservationId === reservationId) return evidence;
    },
    async reserveExecution(input, captured, caller, signal, authoredCueRevision) {
      captured.assertCurrent();
      const service = ctx.get('videoWorks');
      if (typeof service?.reserveExecution !== 'function') fail('VIDEO_WORKS_UNAVAILABLE');
      // The caller's stop must reach the display proof reads; before this only service shutdown could stop them.
      const result = await service.reserveExecution(input, caller,
        signal ? AbortSignal.any([controller.signal, signal]) : controller.signal, authoredCueRevision);
      captured.assertCurrent();
      if (ctx.get('videoWorks') !== service) fail('VIDEO_WORKS_SERVICE_CHANGED');
      return result;
    },
    async ingestExecution(event, captured, signal, caller, commitAuthority) {
      captured.assertCurrent();
      const service = ctx.get('videoWorks');
      if (typeof service?.ingestExecution !== 'function') fail('VIDEO_WORKS_UNAVAILABLE');
      const result = await service.ingestExecution(event, caller, signal?AbortSignal.any([signal,controller.signal]):controller.signal, commitAuthority);
      captured.assertCurrent();
      if (ctx.get('videoWorks') !== service) fail('VIDEO_WORKS_SERVICE_CHANGED');
      return result;
    },
    generationReadiness(captured, { signal, roles, onComponent, rendererOnly }) {
      const operationSignal = AbortSignal.any([signal, controller.signal]);
      const check = () => { captured.assertCurrent(); operationSignal.throwIfAborted(); if (closed) fail('GENERATION_SERVICE_CHANGED'); };
      const scope = { check, checked: async promise => { check(); const value = await promise; check(); return value; } };
      return readGenerationReadiness(ctx, { captured, signal: operationSignal, assertCurrent: check, selectedRoles:roles,onComponent,rendererOnly,
        verifyFFmpeg: () => pinAnalysisFile(runtime.ffmpeg, scope) });
    },
    inspectPlan(plan, options) { return plans.inspectPlan(plan, options); },
    async resolveGenerationSelection(selection, options) {
      const card = taskSettingsAccessor().current()?.generationPlan;
      const expected = card?.source === 'video-card' ? card.plan.provider : null;
      const saved = card?.defaultProvider;
      const matchesSaved = expected && saved && expected.configId === saved.configId &&
        (expected.endpointId ?? null) === (saved.endpointId ?? null) &&
        (saved.revision === null || expected.revision === saved.revision);
      const selected = await plans.resolveNamedPlan(selection, matchesSaved ? { ...options, cardProvider: expected } : options);
      const actual = selected.plan.provider;
      if (expected && (expected.configId !== actual.configId || expected.revision !== actual.revision ||
          expected.model !== actual.model || (expected.endpointId ?? null) !== (actual.endpointId ?? null))) {
        throw Object.assign(new Error('WORK_PLAN_PROVIDER_UNSUPPORTED: 视频卡片方案的模型配置与本次准备采用的配置不同。'), { code: 'WORK_PLAN_PROVIDER_UNSUPPORTED' });
      }
      return selected;
    },
    async assertReportSource(input, { captured, caller, signal, assertCurrent, verifyBytes, readSourceSession }) {
      const service = ctx.get('videoSettings'), works = ctx.get('videoWorks');
      if (typeof service?.assertReportSource !== 'function' || !works || typeof assertCurrent !== 'function') fail('RENDER_REPORT_SOURCE_AUTHORITY_REQUIRED');
      const operationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const check = async () => {
        captured.assertCurrent(); operationSignal.throwIfAborted();
        if (serviceIdentity(ctx.get('videoSettings')) !== serviceIdentity(service) || ctx.get('videoWorks') !== works) fail('VIDEO_SETTINGS_SERVICE_CHANGED');
        await assertCurrent(); captured.assertCurrent(); operationSignal.throwIfAborted();
      };
      await check();
      const ingest = input.snapshot?.ingest, normalization = ingest?.normalization;
      if (ingest && !['none','vfr-cfr','hdr-sdr-cfr','timeline-cfr'].includes(normalization?.mode)) fail('SOURCE_NOT_AUTHORIZED');
      const ownerKey=digest(captured.accountOwner),memberRoot=join(config.root,'members',ownerKey);
      if (normalization && normalization.mode !== 'none') {
        if (!hash(normalization.cacheKey) || input.source?.kind !== 'video' ||
          digest({kind:input.source.kind,path:input.source.path,sha256:input.source.sha256}) !== digest(ingest.workingSource)) fail('SOURCE_NOT_AUTHORIZED');
        const current=join(memberRoot,'media-ingest','entries',normalization.cacheKey,normalization.mode === 'timeline-cfr' ? 'working.mov' : 'working.mp4');
        if (input.source.path !== current) {
          if (verifyBytes!==false || !readSourceSession || input.mode!=='final' || input.snapshot.ownerKey !== ownerKey) fail('SOURCE_NOT_AUTHORIZED');
          let pin=reportCachePins.get(captured);
          if (!pin) {pin=createVerifiedIngestPins();reportCachePins.set(captured,pin);}
          await verifyArchivedReportCache(ingest,memberRoot,ownerKey,pin,check,()=>{captured.assertCurrent();operationSignal.throwIfAborted();});
        }
      }
      await service.assertReportSource(input, caller, {signal:operationSignal,assertCurrent:check,verifyBytes,readSourceSession});
      await check();
    },
    async proofreadWork(bound, { captured, caller, signal, assertCurrent, readSourceSession }) {
      const service = ctx.get('videoSettings'), works = ctx.get('videoWorks');
      if (typeof service?.proofreadWork !== 'function' || !works || typeof works.getBoundExecution !== 'function'
        || typeof assertCurrent !== 'function') fail('PROOFREAD_UNAVAILABLE');
      const operationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const check = async () => {
        captured.assertCurrent(); operationSignal.throwIfAborted();
        if (serviceIdentity(ctx.get('videoSettings')) !== serviceIdentity(service) || ctx.get('videoWorks') !== works) fail('VIDEO_SETTINGS_SERVICE_CHANGED');
        await assertCurrent(); captured.assertCurrent(); operationSignal.throwIfAborted();
      };
      await check();
      const result = await service.proofreadWork(bound, caller, {
        signal: operationSignal, assertCurrent: check, readSourceSession,
        // Only this work's own earlier versions may supply the sealed transcript evidence.
        readBase: async version => {
          await check();
          const base = await works.getBoundExecution(bound.reservation.workId, version, caller, operationSignal);
          await check();
          return base;
        },
      });
      await check();
      return result;
    },
    async authoredCueTimeline(bound, { captured, caller, signal, assertCurrent, readSourceSession }) {
      const service = ctx.get('videoSettings'), works = ctx.get('videoWorks');
      if (typeof service?.authoredCueTimeline !== 'function' || !works || typeof works.getBoundExecution !== 'function'
        || typeof assertCurrent !== 'function') fail('PROOFREAD_UNAVAILABLE');
      const operationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const check = async () => {
        captured.assertCurrent(); operationSignal.throwIfAborted();
        if (serviceIdentity(ctx.get('videoSettings')) !== serviceIdentity(service) || ctx.get('videoWorks') !== works) fail('VIDEO_SETTINGS_SERVICE_CHANGED');
        await assertCurrent(); captured.assertCurrent(); operationSignal.throwIfAborted();
      };
      await check();
      const result = await service.authoredCueTimeline(bound, caller, {
        signal: operationSignal, assertCurrent: check, readSourceSession,
        // Only this work's own earlier versions may supply the sealed transcript evidence.
        readBase: async version => {
          await check();
          const base = await works.getBoundExecution(bound.reservation.workId, version, caller, operationSignal);
          await check();
          return base;
        },
      });
      await check();
      return result;
    },
    workActionCapabilities(bound,canRestoreFrame=false) {
      const execution = bound.executionBinding, receipt = bound.receipt;
      const durable = ctx.get('arkGenerationDurable');
      const postprocess=bound.status==='COMPLETED'&&bound.record?.status==='PRODUCTION_FAILED'&&
        bound.record.production?.tool==='host_generation_delivery'&&(!bound.postprocessRecovery||canRestoreFrame||
          (bound.postprocessRecovery.state==='RUNNING'||bound.postprocessRecovery.state==='FAILED'&&bound.postprocessRecovery.code==='SELECTION_PREPARATION_CHANGED')&&!bound.postprocessRecovery.selection)&&
        typeof ctx.get('videoWorks')?.resumeGenerationPostprocess==='function'&&typeof bound.preparationBinding?.durableJobId==='string';
      const resume = postprocess || (bound.status !== 'COMPLETED' || !bound.record) && typeof durable?.readOriginal === 'function' && typeof durable?.resumeOriginal === 'function' &&
        (typeof bound.preparationBinding?.durableJobId === 'string' || typeof durable.adoptLegacyOriginal === 'function' &&
          execution?.schemaVersion === 1 && execution.version === 'V' + bound.reservation.version &&
          typeof execution.taskId === 'string' && execution.taskId !== 'UNKNOWN' &&
          ['jobSha256', 'jobDigest', 'approvalSha256'].every(key => hash(execution[key])));
      const publish = typeof ctx.get('platformPublishReadback')?.readOriginalPublicationStatus === 'function'
        && Array.isArray(bound.identities?.publications) && bound.identities.publications.length > 0;
      const repairAvailable = typeof ctx.get('videoSettings')?.repairWork === 'function';
      const local = repairAvailable
        && receipt?.schema_version === 'baishang-video-settings-render.v1' && !!bound.reservation?.version && receipt.version === bound.reservation.version;
      const failedRepair = bound.status === 'FAILED' && !receipt;
      const localAction = (action, enabled) => {
        if (enabled) return {action,enabled,reason:null};
        let missingBinding = 'preparation';
        if (!bound.task?.taskId) missingBinding='task';
        else if (!bound.reservation?.version || receipt && receipt.version !== bound.reservation.version) missingBinding='version';
        else if (!repairAvailable || action === 'repair' && failedRepair && !writerControl) missingBinding='writer';
        else if (!receipt && !bound.snapshot?.source) missingBinding='source';
        return {action,enabled,reason:'LOCAL_RENDER_BINDING_UNAVAILABLE',missingBinding};
      };
      return [{ action: 'resumeGeneration', enabled: resume, reason: resume ? null : 'ORIGINAL_GENERATION_BINDING_UNAVAILABLE' },
        { action: 'readPublication', enabled: publish, reason: publish ? null : 'ORIGINAL_PUBLICATION_BINDING_UNAVAILABLE' },
        localAction('reviseSubtitle',local),localAction('repair',local || failedRepair && repairAvailable && !!writerControl)];
    },
    async executeWorkAction(request, bound, { captured, caller, signal, assertCurrent, proofreadStartedAt }) {
      if (request?.workId !== bound?.reservation?.workId || request?.version !== bound?.reservation?.version) fail('WORK_BINDING_MISMATCH');
      if(request.action==='resumeGeneration')captured=captureGenerationOwner();
      const service=request.action==='resumeGeneration'?new Proxy({}, {get(_target,key){const current=ctx.get('videoWorks'),value=current?.[key];return typeof value==='function'?value.bind(current):value;}}):ctx.get('videoWorks');
      if (!service || typeof assertCurrent !== 'function') fail('WORK_AUTHORITY_REQUIRED');
      const operationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const check = async () => {
        captured.assertCurrent(); operationSignal.throwIfAborted();
        if(request.action!=='resumeGeneration'&&ctx.get('videoWorks')!==service)fail('VIDEO_WORKS_SERVICE_CHANGED');
        await assertCurrent(); captured.assertCurrent(); operationSignal.throwIfAborted();
      };
      const ingest = async (kind, payload, at = new Date().toISOString()) => {
        await check();
        await service.ingestExecution({ eventId: `work-action-${digest([bound.reservation.operationId, kind, payload])}`,
          operationId: bound.reservation.operationId, workId: bound.reservation.workId, version: bound.reservation.version,
          requestDigest: bound.requestDigest, kind, at, payload }, caller, operationSignal);
        await check();
      };
      await check();
      if (request.action === 'resumeGeneration') {
        if(bound.status==='COMPLETED'&&bound.record?.status==='PRODUCTION_FAILED'&&bound.record.production?.tool==='host_generation_delivery') {
          if(typeof service.resumeGenerationPostprocess!=='function')fail('GENERATION_POSTPROCESS_UNAVAILABLE');
          const frame=request.coverFrame??bound.postprocessRecovery?.coverFrame;
          const resume=()=>service.resumeGenerationPostprocess(bound.reservation.workId,bound.reservation.version,caller,operationSignal,undefined,undefined,frame);
          let rendered;
          if(frame){
            const prepared=await bindings.prepareGenerationPostprocess(bound.preparationBinding.durableJobId,
              {sessionId:bound.task.sessionId,signal:operationSignal,coverFrame:frame});
            await check();
            const epoch=taskControlEpoch;
            const scopes=[...taskControls].map(c=>c.captureWork?.(bound,undefined,prepared.request.source)).filter(Boolean);
            if(scopes.length!==1)fail('TASK_EXECUTION_UNTRUSTED');
            const scopedCheck=async()=>{await check();if(taskControlEpoch!==epoch)fail('TASK_CONTROL_SERVICE_CHANGED');};
            rendered=await scopes[0].run(resume,scopedCheck);
          }else rendered=await resume();
          await check();return rendered;
        }
        if(request.coverFrame!==undefined)fail('COVER_FRAME_UNAVAILABLE');
        const adapter=new Proxy({}, {get(_target,key){const current=ctx.get('arkGenerationDurable'),value=current?.[key];return typeof value==='function'?value.bind(current):value;}});
        if (typeof adapter?.readOriginal !== 'function' || typeof adapter?.resumeOriginal !== 'function')
          fail('ORIGINAL_GENERATION_BINDING_UNAVAILABLE');
        const original = await service.getBoundExecution(bound.task, bound.reservation.version, { sessionId: bound.task.sessionId }, operationSignal);
        await check();
        if (!original?.authority || digest(original.executionBinding) !== digest(bound.executionBinding) ||
          digest(original.preparationBinding) !== digest(bound.preparationBinding) ||
          digest(original.reservation) !== digest(bound.reservation)) fail('PREPARATION_BINDING_DRIFT');
        const current = () => {
          captured.assertCurrent(); operationSignal.throwIfAborted(); original.authority.check();
          if(typeof adapter.readOriginal!=='function'||typeof adapter.resumeOriginal!=='function')fail('GENERATION_SERVICE_CHANGED');
        };
        const wait = async fn => { await check(); await original.authority.assertCurrent(); current(); const result = await fn(); current(); await check(); await original.authority.assertCurrent(); current(); return result; };
        const locator = { workId: bound.reservation.workId, version: 'V' + bound.reservation.version };
        const control = { signal: operationSignal, assertCurrent: current };
        let result;
        if (typeof bound.preparationBinding?.durableJobId === 'string')
          result = await wait(() => adapter.readOriginal({ ...locator, durableJobId: bound.preparationBinding.durableJobId }, control));
        else {
          if (!bound.executionBinding || typeof adapter.adoptLegacyOriginal !== 'function') fail('ORIGINAL_GENERATION_BINDING_UNAVAILABLE');
          result = await wait(() => adapter.adoptLegacyOriginal(locator, control));
        }
        const expectedId = bound.preparationBinding?.durableJobId ??
          'legacy-' + digest({ approvalId: bound.executionBinding.approvalId, jobDigest: bound.executionBinding.jobDigest });
        const validate = value => {
          if (value?.workId !== locator.workId || value.version !== locator.version || value.durableJobId !== expectedId)
            fail('PREPARATION_BINDING_DRIFT');
          validateGenerationStatus(value.status, expectedId); return value;
        };
        validate(result);
        if (['COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED'].includes(result.status.phase))
          result = validate(await wait(() => adapter.resumeOriginal({ ...locator, durableJobId: expectedId, expectedRevision: result.status.revision }, control)));
        await ingest('progress', { stage: result.status.phase, durableRevision: result.status.revision, durableJobId: expectedId });
        current();
        return { schema_version: 'huizuo-generation-resume.v1', generation_status: structuredClone(result.status),
          durable_job_id: expectedId, work_id: bound.reservation.workId, display_id: bound.reservation.displayId,
          operation_id: bound.reservation.operationId, reservation_id: bound.reservation.reservationId };
      }
      if (request.action === 'readPublication') {
        const adapter = ctx.get('platformPublishReadback');
        if (typeof adapter?.readOriginalPublicationStatus !== 'function' || !bound.publication) fail('ORIGINAL_PUBLICATION_BINDING_UNAVAILABLE');
        const observation = await adapter.readOriginalPublicationStatus(structuredClone(bound.publication), { signal: operationSignal });
        await check();
        if (ctx.get('platformPublishReadback') !== adapter || digest(observation?.binding) !== digest(bound.publication)) fail('PUBLICATION_BINDING_CHANGED');
        const {resume, ...publicationBinding} = bound.publication;
        await ingest('publishing_observed', { platform: publicationBinding.platform, accountId: publicationBinding.account,
          publicationBinding, artifactSha256: publicationBinding.videoSha256, status: observation.status,
          reason: observation.reason_code ?? null, evidence: privateFree(observation.evidence ?? null) }, observation.observed_at);
        return privateFree(observation);
      }
      if (request.action === 'reviseSubtitle' || request.action === 'repair') {
        const adapter = ctx.get('videoSettings');
        if (typeof adapter?.repairWork !== 'function') fail('LOCAL_REPAIR_UNAVAILABLE');
        // Only the private bound work from videoWorks may resolve the original
        // Host snapshot. Renderer arguments never select a pipeline or hash.
        const epoch=taskControlEpoch,implementation=serviceIdentity(adapter),repair=implementation.repairWork,read=implementation.call;
        const controls=[...taskControls].map(control=>({control,capture:control.captureWork}));
        let base=bound, matches, recoveredSource, recoveredAuthority;
        for (;;) {
          matches=controls.flatMap(({control,capture})=>typeof capture==='function'?[capture.call(control,base,bound.status==='COMPLETED'&&bound.reservation.status==='COMPLETED'&&bound.receipt?proofreadStartedAt:undefined,recoveredSource)].filter(Boolean):[]);
          const recoveryVersion=base.recoveredGenerationVersion,version=base.receipt?.redo_of_version??recoveryVersion;
          if(matches.length||base.status!=='COMPLETED'||!Number.isSafeInteger(version)||version<1||version>=base.reservation.version)break;
          // Direct card revisions may have no Host pipeline of their own. Resolve
          // execution from their recorded parent while rendering the selected revision.
          const original=await service.getBoundExecution(bound.reservation.workId,version,caller,operationSignal);
          await check();
          if(!original||original.reservation.workId!==bound.reservation.workId||original.reservation.version!==version
            ||original.cwd!==bound.cwd||!sameIdentity(original.task,bound.task))fail('TASK_EXECUTION_UNTRUSTED');
          if(version===recoveryVersion){
            // A recovered local render records its result on the originating generation instead of redo_of_version.
            const claim=original.postprocessRecovery,job=original.preparationBinding?.durableJobId,jobDigest=original.executionBinding?.jobDigest;
            const source=base.snapshot?.ingest?.originalSource??base.snapshot?.source;
            const initial='generation-postprocess-'+digest([job,jobDigest]),recovery=initial+'-recovery-1';
            const operation=claim?.selection?.operationId??recovery;
            if(!original.authority||!job||!hash(jobDigest)||claim?.state!=='COMPLETED'||claim.resultVersion!==base.reservation.version
              ||!source||original.record?.production?.video_sha256!==source.sha256||claim.coverFrame&&claim.coverFrame.sha256!==source.sha256
              ||![initial,recovery].includes(operation)||base.receipt.operation_id!==operation||base.reservation.operationId!==operation
              ||base.receipt.session_id!==bound.task.sessionId||base.receipt.task_id!==bound.task.taskId
              ||base.receipt.work_id!==bound.reservation.workId||base.receipt.version!==base.reservation.version)fail('TASK_EXECUTION_UNTRUSTED');
            recoveredSource=source;recoveredAuthority=original.authority;
            await recoveredAuthority.assertCurrent();await check();
          }
          base=original;
        }
        if(matches.length!==1)fail('TASK_EXECUTION_UNTRUSTED');
        const scope=matches[0],requestPin=digest(request);
        const current=()=>{
          captured.assertCurrent();operationSignal.throwIfAborted();controller.signal.throwIfAborted();
          if(closed||taskControlEpoch!==epoch||digest(request)!==requestPin
            ||controls.some(({control,capture})=>!taskControls.has(control)||control.captureWork!==capture)
            ||serviceIdentity(ctx.get('videoSettings'))!==implementation||implementation.repairWork!==repair||implementation.call!==read)
            fail('VIDEO_SETTINGS_SERVICE_CHANGED');
          recoveredAuthority?.check();scope.check();
        };
        const scopedCheck=async()=>{
          current();await check();current();
        };
        return scope.run(async()=>{
          await scopedCheck();
          const result=await repair.call(adapter,request,bound,caller,{signal:operationSignal,assertCurrent:scopedCheck,
            readBase:async version=>{
              await scopedCheck();
              const base=await service.getBoundExecution(bound.reservation.workId,version,caller,operationSignal);
              await scopedCheck();return base;
            },
            ...(!bound.receipt&&bound.ingestMemoTimedOut?{assertWriterNotPrepared:async()=>{
              await scopedCheck();
              const member=join(config.root,'members',digest(captured.accountOwner)), directory=join(member,'writer-records');
              const recordId=digest({ownerKey:digest(captured.accountOwner),operationId:bound.reservation.operationId,kind:'settings'});
              for(const path of [member,directory]){
                const info=await lstat(path);
                if(!info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o077)!==0||await realpath(path)!==path)fail('EXECUTION_BINDING_UNAVAILABLE');
              }
              try{await lstat(join(directory,recordId));fail('EXECUTION_BINDING_UNAVAILABLE');}
              catch(error){if(error?.code!=='ENOENT')throw error;}
              await scopedCheck();
            }}:{}),
            // A receipt-less version is read only through its original writer proof. The durable
            // writer record decides, so a version stopped before registration stays readable even
            // when an older build never marked it FAILED. Nothing is written back to the ledger.
            ...(!bound.receipt?{assertFailedWriter:async input=>{
              await scopedCheck();if(!writerControl||input.snapshot.operationId!==bound.reservation.operationId)fail('EXECUTION_BINDING_UNAVAILABLE');
              const ownerKey=digest(captured.accountOwner),recordRoot=join(config.root,'members',ownerKey,'writer-records');
              await writerControl.assertFailedSettings({recordRoot,ownerKey,operationId:bound.reservation.operationId,runRoot:input.outputRoot,check:scopedCheck,signal:operationSignal});
              await scopedCheck();
            }}:{})});
          await scopedCheck();return result;
        },scopedCheck);
      }
      fail('INVALID_ACTION');
    },
    // Private pipeline preparation: the original ledger and frozen job choose postprocessing.
    // R69 / UR-13 (chat E DESIGN.md §3.3): after a post-process render and before its version is adopted, the delivered
    // source is re-read: the plan's pin must be the delivered video and its bytes unchanged. Read-only; any difference
    // refuses with POSTPROCESS_SOURCE_CHANGED, so a render made from (or over) a changed source is never adopted.
    async assertGenerationPostprocessSource(durableJobId, plan, { signal } = {}) {
      const captured=captureGenerationOwner(), resume=ctx.get('arkGenerationResume');
      const check=()=>{captured.assertCurrent();signal?.throwIfAborted();controller.signal.throwIfAborted();};
      check();
      if(typeof resume?.captureDelivery!=='function'||!outputPolicy?.workspace)fail('GENERATION_POSTPROCESS_UNAVAILABLE');
      const delivery=await resume.captureDelivery(durableJobId,{signal,assertCurrent:check});check();
      await delivery.assertCurrent();check();
      const video=delivery.receipt?.value?.video, pin=plan?.request?.source;
      if(typeof video?.path!=='string'||typeof video.sha256!=='string'||!pin
        ||pin.path!==resolve(outputPolicy.workspace,video.path)||pin.sha256!==video.sha256)fail('POSTPROCESS_SOURCE_CHANGED');
      try{await delivery.assertFiles([{path:video.path,sha256:video.sha256,kind:'video'}]);}
      catch(error){if(signal?.aborted||controller.signal.aborted)throw error;fail('POSTPROCESS_SOURCE_CHANGED');}
      check();
      return {path:pin.path,sha256:pin.sha256};
    },
    /**
     * The dialogue pin is not a caller field. It is accepted only as issued below for this owner, task, source and
     * frozen file while that delivery and work binding are still current; a tool call must also be running inside the
     * Host generation pipeline of the same session. Copied request fields alone are not authority.
     * Returns the release for this entry; it never removes a newer issue or another operation.
     */
    async assertGenerationDialogue(request, caller) {
      const operation=String(request.operationId).replace(/-recovery-1$/u,''),captured=captureGenerationOwner(),issued=generationDialogues.get(operation);
      const release=()=>{if(generationDialogues.get(operation)===issued)generationDialogues.delete(operation);};
      const key=Symbol.for('huizuo.task-settings.scope.v1'),global=globalThis[key];
      const pipeline=(global?.schema==='huizuo-task-settings.v1'?global:ctx.get('taskSettings'))?.current?.()?.task;
      captured.assertCurrent();
      if(issued?.sha256!==digest({ownerKey:digest(captured.accountOwner),task:request.task,
          source:{path:request.source?.path,sha256:request.source?.sha256},lockedDialogue:request.lockedDialogue})
        ||caller?.tool&&(pipeline?.sessionId!==request.task.sessionId||!String(pipeline.pipelineId).startsWith('seedance:')))fail('INVALID_REQUEST');
      await issued.assertCurrent().catch(error=>{release();throw error;});captured.assertCurrent();
      return release;
    },
    async readCompletedGenerationIngest(request,options) {
      const ownerKey=digest(options.captured.accountOwner);
      return readCompletedGenerationIngest(request,{...options,ownerKey,memberRoot:join(config.root,'members',ownerKey)});
    },
    async prepareGenerationPostprocess(durableJobId, { sessionId, signal, humanSource, coverFrame, localRevision = false }) {
      const captured=captureGenerationOwner(), works=ctx.get('videoWorks'), resume=ctx.get('arkGenerationResume');
      const check=()=>{captured.assertCurrent();signal?.throwIfAborted();controller.signal.throwIfAborted();};
      check();
      if(typeof works?.getBoundExecution!=='function'||typeof resume?.captureDelivery!=='function'||!outputPolicy?.workspace)
        fail('GENERATION_POSTPROCESS_UNAVAILABLE');
      const delivery=await resume.captureDelivery(durableJobId,{signal,assertCurrent:check});check();
      await delivery.assertCurrent();check();
      const record=delivery.record,b=record?.binding;
      if(record?.ownerKey!==digest(captured.accountOwner)||b?.sessionId!==sessionId)fail('TASK_NOT_OWNED');
      const version=Number(String(b.version).slice(1));
      const bound=await works.getBoundExecution(b.workId,version,{sessionId},signal);check();
      if(!bound?.authority||bound.task.taskId!==b.taskId||bound.task.sessionId!==sessionId||
        bound.reservation.workId!==b.workId||bound.reservation.operationId!==b.operationId||
        bound.reservation.reservationId!==b.reservationId)fail('WORK_BINDING_MISMATCH');
      await bound.authority.assertCurrent();check();
      const frozen=readPreparationFile(outputPolicy.workspace,b.jobPath,{json:true});
      if(frozen.sha256!==b.jobSha256||digest(frozen.value)!==record.jobDigest)fail('SOURCE_CHANGED');
      const job=frozen.value, video=delivery.receipt.value.video;
      if(job.schema_version!=='ark-human-video-job.v7')return {status:'NOT_REQUESTED',reason:'LEGACY_REQUEST',sourceVideo:resolve(outputPolicy.workspace,video.path)};
      const oldClaim=localRevision?null:bound.postprocessRecovery;
      const followup=humanSource||oldClaim?.humanSource?structuredClone(humanSource??oldClaim.humanSource):undefined;
      if(localRevision&&(!humanSource||coverFrame!==undefined))fail('GENERATION_POSTPROCESS_HUMAN_SCOPE_UNVERIFIED');
      let components;
      if(humanSource&&oldClaim&&digest(followup)!==digest(oldClaim.humanSource??null))
        fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
      if(followup){
        if(Object.keys(followup).sort().join(',')!=='contentSha256,cwd,humanMessageId,sessionId'
          ||followup.sessionId!==sessionId||followup.cwd!==bound.preparationBinding?.cwd)fail('DISPLAY_HUMAN_SOURCE_CHANGED');
        const human=await bindings.readDisplayHumanSource(followup,captured,{signal,async assertCurrent(){
          check();await delivery.assertCurrent();await bound.authority.assertCurrent();check();
        }});check();
        // Only the explicit later instruction can expand this original recovery.
        // Quoted, negative, conditional and model text never supplies this scope.
        if(localRevision){
          if(!postprocessIntent(human.rawText))fail('GENERATION_POSTPROCESS_HUMAN_SCOPE_UNVERIFIED');
          components=new Set(classifyTaskInstruction(human.rawText).actions.filter(a=>[TASK_INSTRUCTION.REDO_LOCAL,TASK_INSTRUCTION.RESUME_LOCAL].includes(a.type)).flatMap(a=>a.components));
          if(!components.has('subtitle')&&!components.has('cover'))fail('GENERATION_POSTPROCESS_HUMAN_SCOPE_UNVERIFIED');
        }else if(!/^(?:请\s*)?(?:制作|添加|加上|需要)\s*字幕\s*(?:和|及|与|、)\s*抖音\s*(?:横竖|横版和竖版)\s*封面[。！!]?$/u.test(human.rawText?.normalize('NFKC').trim()??''))
          fail('GENERATION_POSTPROCESS_HUMAN_SCOPE_UNVERIFIED');
      }
      const dialogue=job.locked_dialogue?readPreparationFile(dirname(frozen.sourcePath),job.locked_dialogue.path,{json:true}):null;
      if(dialogue&&dialogue.sha256!==job.locked_dialogue.sha256)fail('SOURCE_CHANGED');
      const savedFrame=oldClaim?.coverFrame, frame=coverFrame??savedFrame;
      const durationSeconds=delivery.receipt.value.qc.duration_seconds;
      if(frame!==undefined) {
        if(coverFrame&&savedFrame&&(coverFrame.sha256!==savedFrame.sha256||coverFrame.seconds!==savedFrame.seconds))
          fail('GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
        if(bound.status!=='COMPLETED'||bound.record?.status!=='PRODUCTION_FAILED'||bound.record.production?.tool!=='host_generation_delivery'
          ||job.presentation?.localCover===false||job.cover?.frameSeconds!==undefined||typeof job.cover?.title!=='string'||!job.cover.title.trim()
          ||typeof job.cover?.subtitle!=='string'||followup||bound.postprocessRecovery?.selection)fail('COVER_FRAME_UNAVAILABLE');
        if(frame.sha256!==video.sha256||!Number.isFinite(frame.seconds)||frame.seconds<0||
          !Number.isFinite(durationSeconds)||frame.seconds>=durationSeconds)fail('COVER_FRAME_INVALID');
      }
      const cover=frame?{...job.cover,frameSeconds:frame.seconds}:job.cover??{},title=cover.title;
      const localJob=localRevision?{...job,cover,presentation:{...job.presentation,localSubtitles:components.has('subtitle'),localCover:components.has('cover')}}:frame?{...job,cover}:job;
      const {presentation,subtitle,subtitleCues,timed,targets,needsCoverAnalysis}=generationPostprocessSpec(localJob,dialogue?.value?.lines??[],
        {durationSeconds,followup:!!followup&&!localRevision});
      if(presentation.localCover&&title!==undefined&&(typeof title!=='string'||!title.trim()))fail('COVER_TITLE_REQUIRED');
      const source={path:resolve(outputPolicy.workspace,video.path),sha256:video.sha256,...(cover.frameSeconds===undefined?{}:{frameSeconds:cover.frameSeconds})};
      await delivery.assertFiles([{path:video.path,sha256:video.sha256,kind:'video'}]);check();
      await bound.authority.assertCurrent();check();
      const owner=captureOwner();owner.assertCurrent();
      const baseOperation='generation-postprocess-'+digest([durableJobId,record.jobDigest]);
      const operationId=oldClaim?.selection?.operationId??(baseOperation+(oldClaim?'-recovery-1':''));
      if(![baseOperation,baseOperation+'-recovery-1'].includes(operationId))fail('GENERATION_POSTPROCESS_UNAVAILABLE');
      const lockedDialogue=dialogue&&subtitle==='REQUESTED'&&targets.length?{path:dialogue.sourcePath,sha256:dialogue.sha256}:undefined;
      if(lockedDialogue&&!localRevision)generationDialogues.set(baseOperation,{sha256:digest({ownerKey:record.ownerKey,task:bound.task,source:{path:source.path,sha256:source.sha256},lockedDialogue}),
        async assertCurrent(){await delivery.assertCurrent();await bound.authority.assertCurrent();}});
      return {status:targets.length?'PENDING':'NOT_REQUESTED',presentation,subtitle,subtitleSource:subtitle==='REQUESTED'?(timed?'AUTHORED_TIMING_NOT_ASR':'LOCAL_ASR'):null,sourceVideo:source.path,
        ...(followup?{humanSource:structuredClone(followup)}:{}),
        workId:b.workId,sourceVersion:version,...(oldClaim?.state==='WAITING_SELECTION'
          ||oldClaim?.state==='FAILED'&&['SELECTION_VISUAL_RENDER_UNAVAILABLE','SELECTION_PREPARATION_UNAVAILABLE','INVALID_RENDER_FACTS'].includes(oldClaim.code)
            &&oldClaim.resultVersion===null&&hash(oldClaim.selection?.planDigest)&&!oldClaim.rejectedSelection
          ||oldClaim?.state==='FAILED'&&oldClaim.code==='AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'
            &&oldClaim.selection&&!oldClaim.rejectedSelection
          ||oldClaim?.state==='FAILED'&&['INVALID_RENDER_FACTS','INVALID_STYLE','TASK_EXECUTION_UNTRUSTED','SOURCE_SERVICE_CHANGED','VIDEO_SETTINGS_FAILED'].includes(oldClaim.code)
            &&oldClaim.selection?.planDigest&&oldClaim.rejectedSelection?.code==='AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'?{waitingSelection:true}:{}),
        ...(targets.length?{request:{action:'render',ownerEpoch:owner.ownerEpoch,task:bound.task,
          operationId,targets,source,
          ...(lockedDialogue?{lockedDialogue}:{}),
          ...(job.platformCopy!==undefined&&!presentation.localCover&&subtitle!=='REQUESTED'?{sourceCopy:true}:{}),
          ...(needsCoverAnalysis?{selectionGoal:'阅读当前生成素材的全部转写并查看真实画面，保留完整原片和已有台词时码；只补齐缺少的封面文案与选帧。缺少主标题时按本片内容拟定适配已保存封面模板的短主标题（通常不超过6字），不要照抄作品主题或生成规格；缺少副标题时按本片证据简写成最多10个字的短语（含标点、空格和换行）；保留明确指定内容和原样式。排版质量不通过时按具体问题修订文案，不自行改样式或截断明确原文；不把创作台词当作实际语音识别或听辨证据。',
            clip:{startSeconds:0,endSeconds:delivery.receipt.value.qc.duration_seconds}}:{}),
          content:{...(title?{title}:{}),...(cover.subtitle===undefined?{}:{subtitle:cover.subtitle}),...(subtitle==='REQUESTED'&&subtitleCues?{subtitleCues}:{}),...(job.platformCopy===undefined?{}:{platformCopy:structuredClone(job.platformCopy)})}}}:{})};
    },
    async prepareGeneration(plan, input, reservation, { captured, signal, readHuman, sourceFiles, referenceBindings }) {
      captured.assertCurrent(); signal?.throwIfAborted();
      const pinnedSources = structuredClone(sourceFiles);
      const owned={get session(){const session=ctx.sessions.get(input.task.sessionId);if(!session||!ownerMatches(session.header?.accountOwner,captured.accountOwner))fail('TASK_NOT_OWNED');return session;},check(){captured.assertCurrent();void this.session;}};
      const currentService=name=>new Proxy({}, {get(_target,key){const current=ctx.get(name),value=current?.[key];return typeof value==='function'?value.bind(current):value;}});
      const service=currentService('arkGenerationSettings'),roles=currentService('characterSettings'),works=currentService('videoWorks');
      if(typeof service.prepare!=='function'||typeof roles.fingerprintPreparation!=='function'||typeof readHuman!=='function'||typeof works.getBoundExecution!=='function')fail('GENERATION_CONSUMER_UNAVAILABLE');
      owned.check(); signal?.throwIfAborted();
      const resolved = await plans.resolvePlanBindings(plan, { captured, sessionId: input.task.sessionId, signal, draftId: input.settingsDraft.draftId });
      const frozenRoles = [];
      let originalWork;
      const assertPreparationAuthority = () => {
        owned.check();
        originalWork?.authority?.check?.();
        for (const selected of frozenRoles)
          if (roles.fingerprintPreparation(captured, { selected, providerBinding: resolved.providerBinding, requireInScope: true }) !== selected.selectedRoleFingerprint) fail('GENERATION_ROLE_DRIFT');
      };
      const check = () => { assertPreparationAuthority(); signal?.throwIfAborted(); };
      check();
      for (const { roleId, roleRevision, characterName, catalogRevision, personAssetId, voiceAssetId } of resolved.roleBindings) {
        const selected = { roleId, roleRevision, characterName, catalogRevision, personAssetId, voiceAssetId };
        const selectedRoleFingerprint = roles.fingerprintPreparation(captured, { selected, providerBinding: resolved.providerBinding, requireInScope: true });
        if (!hash(selectedRoleFingerprint)) fail('GENERATION_ROLE_BINDING_INVALID');
        frozenRoles.push({ ...selected, selectedRoleFingerprint });
        check();
      }
      const preparationBinding = structuredClone({ providerBinding: resolved.providerBinding, roleBindings: frozenRoles });
      const roleBindings = frozenRoles.map(({ roleId, roleRevision, characterName, catalogRevision }) => ({ roleId, roleRevision, characterName, catalogRevision }));
      originalWork = await works.getBoundExecution(input.task, reservation.version, { sessionId: input.task.sessionId }, signal);
      check();
      if (!originalWork || typeof originalWork.authority?.check !== 'function' || typeof originalWork.authority?.assertCurrent !== 'function' ||
          digest(originalWork.task) !== digest(input.task) ||
          originalWork.reservation?.workId !== reservation.workId || originalWork.reservation.version !== reservation.version ||
          originalWork.reservation.operationId !== reservation.operationId || originalWork.reservation.reservationId !== reservation.reservationId ||
          !hash(originalWork.requestDigest) || digest(originalWork.snapshot) !== originalWork.requestDigest ||
          digest(originalWork.snapshot?.draft?.plan) !== digest(plan)) fail('PREPARATION_BINDING_DRIFT');
      await originalWork.authority.assertCurrent();check();
      if(reservation.replayed) {
        if(!originalWork.reservation.preparationRetryable)fail('EXECUTION_ALREADY_RESERVED');
        const durable=ctx.get('arkGenerationDurable');
        if(typeof durable?.locatePreparation!=='function')fail('PREPARATION_RECOVERY_UNAVAILABLE');
        let absent=false;
        try { durable.locatePreparation(input.task.taskId,reservation.version); }
        catch(error) { if(error.code!=='PREPARATION_NOT_FOUND')throw error;absent=true; }
        if(!absent)fail('ORIGINAL_PREPARATION_EXISTS');
        check();
      }
      const originalBinding = { ...preparationBinding, task: structuredClone(originalWork.task), cwd: originalWork.cwd,
        workId: reservation.workId, version: reservation.version, operationId: reservation.operationId,
        reservationId: reservation.reservationId, requestDigest: originalWork.requestDigest };
      const receipt = await service.prepare({ generation: plan, providerBinding: resolved.providerBinding, roleBindings,
        taskId: input.task.taskId, version: `V${reservation.version}`, topic: input.topic, ...(input.cover===undefined?{}:{cover:structuredClone(input.cover)}),...(input.platformCopy===undefined?{}:{platformCopy:structuredClone(input.platformCopy)}),
        // The Engine has resolved and checked both managed and session-relative inputs.
        basePromptPath: pinnedSources.basePrompt.path, ...(input.dialoguePath===undefined?{}:{dialoguePath:pinnedSources.dialogue.path}),
        ...(referenceBindings?.length?{referenceBindings:structuredClone(referenceBindings)}:{}),
        }, {
        signal, readHuman: () => { check(); return readHuman(); }, sourceFiles: pinnedSources,
        preparationBinding: structuredClone(originalBinding), assertPreparationAuthority,
      });
      check();await originalWork.authority.assertCurrent();check();
      // Only the engine consumes this private envelope; its tool result remains the safe receipt.
      return { preparation: { ...receipt, work_id: reservation.workId, display_id: reservation.displayId,
        operation_id: reservation.operationId, reservation_id: reservation.reservationId }, preparationBinding };
    },
    session(sessionId, includeTaskContext = true) {
      const captured = captureOwner();
      if (!ctx.sessions.get(sessionId)) return undefined;
      const owned = subject(sessionId, captured), session = owned.session;
      if (includeTaskContext === false) {
        owned.check();
        return { id: sessionId, cwd: session.header.cwd, accountOwner: { ...session.header.accountOwner }, currentTask: null };
      }
      const projection = ctx.sessionProjections.stateOf(session, DELIVERY_PROJECTION_KEY);
      const agent = ctx.agents.get(sessionId), activeGoal = agent && ctx.get('goals')?.get(agent)?.phase === 'active';
      const events = !activeGoal && typeof session.snapshotEvents === 'function' && typeof session.isOwnSeq === 'function'
        ? session.snapshotEvents().filter(event => session.isOwnSeq(event.seq)) : [];
      const existingSessionTask = events.some(event => {
        const record = deliveryProjectionRecordFromEvent(event);
        return record?.task_id === sessionId && !defaultSessionFailure(record, session, events);
      });
      let newest, fallback;
      for (const entry of projection?.turns ?? []) {
        const record = entry?.record;
        if (!validDeliveryProjectionRecord(record) || typeof record.task_id !== 'string' || !record.task_id || !Number.isSafeInteger(record.seq)) continue;
        if (!newest || record.seq > newest.seq) newest = record;
        if ((existingSessionTask || !defaultSessionFailure(record, session, events)) && (!fallback || record.seq > fallback.seq)) fallback = record;
      }
      owned.check();
      return { id: sessionId, cwd: session.header.cwd, accountOwner: { ...session.header.accountOwner },
        currentTask: newest ? { sessionId, taskId: newest.task_id } : null,
        ...(newest && newest !== fallback ? { currentTaskFallback: fallback ? { sessionId, taskId: fallback.task_id } : null } : {}) };
    },
    captureUploadAuthority,
    resolveEditedCover: (sessionId,receipts,expected) => resolveEditedCover(sessionId,receipts,expected,captureUploadAuthority),
    async resolveUpload(sessionId, receiptId, verifyBytes = true) {
      const authority = captureUploadAuthority(sessionId, receiptId), { binding } = authority;
      const { path, name, bytes } = binding, digest = binding.attachmentId.slice('sha256:'.length);
      let handle;
      try {
        if (await realpath(path) !== path) fail('SOURCE_CHANGED');
        authority.check();
        const before = await lstat(path);
        authority.check();
        if (!before.isFile() || before.isSymbolicLink() || before.size !== bytes) fail('SOURCE_CHANGED');
        handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        authority.check();
        const opened = await handle.stat();
        authority.check();
        if (opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size) fail('SOURCE_CHANGED');
        const hash = verifyBytes ? createHash('sha256') : null;
        let prefix = Buffer.alloc(0);
        if (hash) for await (const chunk of handle.createReadStream({ autoClose: false })) {
          authority.check();
          hash.update(chunk);
          if (prefix.length < 32) prefix = Buffer.concat([prefix, chunk]).subarray(0, 32);
        }
        else {const buffer=Buffer.alloc(32);const {bytesRead}=await handle.read(buffer,0,buffer.length,0);prefix=buffer.subarray(0,bytesRead);authority.check();}
        const after = await lstat(path);
        authority.check();
        if (after.ino !== before.ino || after.dev !== before.dev
          || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || hash && hash.digest('hex') !== digest) fail('SOURCE_CHANGED');
        return { path, sha256: digest, kind: mediaKind(name, prefix) };
      } catch (failure) {
        if (['MEMBER_CHANGED', 'TASK_NOT_OWNED', 'INVALID_SOURCE', 'SOURCE_CHANGED'].includes(failure?.code)) throw failure;
        fail('SOURCE_CHANGED');
      } finally { await handle?.close().catch(() => {}); }
    },
    async injectContext(sessionId, context) {
      const captured = captureOwner(), owned = subject(sessionId, captured), agent = ctx.agents.get(sessionId);
      if (!agent || agent.session !== owned.session || typeof agent.inject !== 'function') fail('TASK_NOT_OWNED');
      const selected = context === null ? null : structuredClone({ kind: context.kind, draftId: context.draftId,
        draftVersion: context.draftVersion, target: context.target, scope: context.scope, task: context.task,
        previewId: context.previewId, ownerEpoch: context.ownerEpoch });
      const message = createUserMessage({ source: { kind: 'video-settings-context', context: selected },
        content: [{ type: 'text', text: selected === null
          ? '当前视频设置编辑上下文已解除；此前的编辑对象不再是当前选择。'
          : `当前视频设置编辑上下文（仅描述已选对象，不是新的制作或保存授权）：\n${JSON.stringify(selected)}` }] });
      owned.check();
      if (ctx.agents.get(sessionId) !== agent) fail('TASK_NOT_OWNED');
      agent.inject(message);
    },
    async injectWorkContext(sessionId, context) {
      const captured = captureOwner(), owned = subject(sessionId, captured), agent = ctx.agents.get(sessionId);
      if (!agent || agent.session !== owned.session || typeof agent.inject !== 'function') fail('TASK_NOT_OWNED');
      const selected = context === null ? null : structuredClone({ kind: context.kind, workId: context.workId,
        displayId: context.displayId, version: context.version, sourceSessionId: context.sourceSessionId, ownerEpoch: context.ownerEpoch });
      if (selected !== null && (selected.kind !== 'video-work-context.v1' || selected.ownerEpoch !== captured.ownerEpoch
        || typeof selected.workId !== 'string' || !Number.isSafeInteger(selected.version) || selected.version < 1)) fail('INVALID_WORK_CONTEXT');
      const source = selected === null ? null : subject(selected.sourceSessionId, captured);
      if (source && source.session.header.cwd !== owned.session.header.cwd) fail('WORKSPACE_CHANGED');
      const message = createUserMessage({ source: { kind: 'video-work-context', context: selected },
        content: [{ type: 'text', text: selected === null
          ? '当前视频作品选择已解除；此前作品不再是当前操作对象。'
          : `当前视频作品上下文（仅描述已选作品和版本，不是新的制作、生成或发布授权）：\n${JSON.stringify(selected)}` }] });
      owned.check();
      if (ctx.agents.get(sessionId) !== agent) fail('TASK_NOT_OWNED');
      agent.inject(message);
      owned.check();
      source?.check();
    },
    async prepareComposition(input, options) {
      const captured=captureOwner(),signal=AbortSignal.any([options.signal,controller.signal]);
      const check=async()=>{captured.assertCurrent();signal.throwIfAborted();await options.assertCurrent();captured.assertCurrent();signal.throwIfAborted();};
      const snapshot=taskSnapshotPin(ctx),tick=options.assertTick?async()=>{captured.assertCurrent();signal.throwIfAborted();await options.assertTick();snapshot();captured.assertCurrent();}:undefined;
      const operation=mediaComposition.prepare(input,{...options,signal,assertCurrent:check,assertTick:tick,ownerKey:digest(captured.accountOwner),memberRoot:join(config.root,'members',digest(captured.accountOwner))});
      writers.add(operation);try{return await operation;}finally{writers.delete(operation);}
    },
    async verifyComposition(input, options) {
      const captured=captureOwner(),signal=AbortSignal.any([options.signal,controller.signal]);
      const check=async()=>{captured.assertCurrent();signal.throwIfAborted();await options.assertCurrent();captured.assertCurrent();signal.throwIfAborted();};
      const snapshot=taskSnapshotPin(ctx),tick=options.assertTick?async()=>{captured.assertCurrent();signal.throwIfAborted();await options.assertTick();snapshot();captured.assertCurrent();}:undefined;
      await mediaComposition.verify(input,{ownerKey:digest(captured.accountOwner),assertCurrent:check,assertTick:tick});
    },
    async checkRenderAdmission(request, options) { await inspectRenderWriter(request,options); },
    async prepareIngest(source, options) {
      const captured = captureOwner(), signal = AbortSignal.any([options.signal,controller.signal]);
      const check = async () => {captured.assertCurrent(); signal.throwIfAborted(); await options.assertCurrent(); captured.assertCurrent(); signal.throwIfAborted();};
      const snapshot=taskSnapshotPin(ctx),tick=options.assertTick?async()=>{captured.assertCurrent();signal.throwIfAborted();await options.assertTick();snapshot();captured.assertCurrent();}:undefined;
      const memberRoot=join(config.root,'members',digest(captured.accountOwner));
      await check();const sourceInfo=await lstat(source.path);await check();
      if(!sourceInfo.isFile()||sourceInfo.isSymbolicLink())fail('SOURCE_CHANGED');
      const key={},diskPlan=estimateIngestDisk({sourceBytes:sourceInfo.size,durationSeconds:options.durationSeconds,cacheParent:memberRoot});
      // Only the original error bound to this options object proves no writer began.
      const ingestOptions={...options,ownerKey:digest(captured.accountOwner),signal,assertCurrent:check,assertTick:tick,memberRoot};
      if(options.renderRequest){
        const request=options.renderRequest;
        if(!request.writerContinuation||request.operationId!==options.operationId
          ||!sameIdentity(source,{kind:'video',path:request.source?.path,sha256:request.source?.sha256}))fail('EDIT_WRITER_UNKNOWN');
        const selected=await inspectRenderWriter(request,{captured:options.captured,caller:options.caller,signal,assertCurrent:check});
        ingestOptions.writerContinuation=selected.previous;
      }
      // Capture peer forecasts and publish this one in the same JS turn.
      ingestOptions.inFlightDiskPlans=allDiskPlans();
      mediaBudgets.set(key,diskPlan);
      const operation = mediaIngest.prepare(source,ingestOptions);
      writers.add(operation);
      try{const value=await operation;mediaBudgets.delete(key);return value;}
      catch(error){
        if(isIngestInitialPreflightRejection(error,ingestOptions) ||
          await proveIngestDiskSettlement(ingestOptions,diskSettlementAuthority(captured)).catch(()=>false))
          mediaBudgets.delete(key);
        throw error;
      }
      finally{writers.delete(operation);}
    },
    async verifyIngest(ingest, options) {
      const captured = captureOwner(), signal = AbortSignal.any([options.signal,controller.signal]);
      const check = async () => {captured.assertCurrent(); signal.throwIfAborted(); await options.assertCurrent(); captured.assertCurrent(); signal.throwIfAborted();};
      const snapshot=taskSnapshotPin(ctx),tick=options.assertTick?async()=>{captured.assertCurrent();signal.throwIfAborted();await options.assertTick();snapshot();captured.assertCurrent();}:undefined;
      const operation = mediaIngest.verify(ingest,{...options,ownerKey:digest(captured.accountOwner),signal,assertCurrent:check,assertTick:tick,durationSeconds:ingest.clock.durationSeconds,memberRoot:join(config.root,'members',digest(captured.accountOwner))});
      writers.add(operation);try{await operation;}finally{writers.delete(operation);}
    },
    async measureTechnicalQc(input, captured, {signal,assertCurrent}) {
      const active=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
      const tick=()=>{captured.assertCurrent();active.throwIfAborted();};
      const check=async()=>{tick();await assertCurrent();tick();};
      await check();
      if(!writerControl)fail('MEDIA_RUNTIME_UNAVAILABLE');
      const operation=writerControl.measureTechnicalQc(input,{signal:active,check,tick});
      writers.add(operation);
      try{return await operation;}finally{writers.delete(operation);}
    },
    async inspectSource(source, options) {
      if (closed) fail('VIDEO_SETTINGS_CLOSED');
      const captured = captureOwner();
      const check = async () => { captured.assertCurrent(); options.signal.throwIfAborted(); await options.assertCurrent(); captured.assertCurrent(); };
      await check();
      if (source.kind !== 'video') return undefined;
      const scope = { check, checkRead() { captured.assertCurrent(); options.signal.throwIfAborted(); controller.signal.throwIfAborted(); },
        async checked(promise) { const result = await promise; await check(); return result; } }, probeRuntime = runtime.ffprobe;
      const operation = (async () => {
        await pinAnalysisFile(source, scope); await pinAnalysisFile(probeRuntime, scope); await check();
        const result = await runVideoSettingsProcess(probeRuntime.path, ['-v', 'error', ...INPUT_OPTIONS, '-show_entries',
          'stream=index,codec_type,width,height,duration,sample_rate,channels,color_transfer,color_primaries,color_space,color_range,avg_frame_rate,r_frame_rate,time_base:stream_disposition=attached_pic:format=duration',
          '-of', 'json', source.path], { signal: AbortSignal.any([options.signal, controller.signal]), cwd: dirname(source.path), timeoutMs: 120000 });
        await check(); await pinAnalysisFile(source, scope); await pinAnalysisFile(probeRuntime, scope);
        if (result.error || result.exitCode !== 0 || result.signal) fail('EDIT_SOURCE_PROBE_FAILED');
        let probe;
        try { probe = JSON.parse(result.stdout); } catch { fail('EDIT_SOURCE_PROBE_FAILED'); }
        const videos = Array.isArray(probe?.streams) ? probe.streams.filter(stream => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1) : [];
        videos.sort((a,b)=>a.index-b.index);
        const stream = videos[(options.sourceTracks?.video??1)-1];
        if (!stream) fail('EDIT_SOURCE_TRACK_UNAVAILABLE');
        const durationSeconds = Number(stream.duration ?? probe.format?.duration);
        if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || !Number.isSafeInteger(stream.index) || stream.index < 0) fail('EDIT_SOURCE_PROBE_FAILED');
        const tag = (name, rational = false) => {
          const value = stream[name];
          if (value === undefined || value === 'unknown' || value === 'unspecified' || value === 'N/A') return null;
          if (typeof value !== 'string' || value.length > 64 || !(rational ? /^[0-9]+\/[0-9]+$/ : /^[a-z0-9_-]+$/).test(value)) fail('EDIT_SOURCE_PROBE_FAILED');
          return value;
        };
        sourceIsHdr({primaries:tag('color_primaries'),transfer:tag('color_transfer'),matrix:tag('color_space'),range:tag('color_range')});
        await check();
        const inspection = { schemaVersion: 1, sourceSha256: source.sha256, ffprobeSha256: probeRuntime.sha256, streamIndex: stream.index, durationSeconds,
          colorPrimaries: tag('color_primaries'), colorTransfer: tag('color_transfer'), colorSpace: tag('color_space'), colorRange: tag('color_range'),
          avgFrameRate: tag('avg_frame_rate', true), rFrameRate: tag('r_frame_rate', true), timeBase: tag('time_base', true) };
        const audios=probe.streams.filter(item=>item.codec_type==='audio').sort((a,b)=>a.index-b.index),audio=audios[(options.sourceTracks?.audio??1)-1];
        if (!audio && (audios.length || options.sourceTracks?.audio !== undefined)) fail('EDIT_SOURCE_TRACK_UNAVAILABLE');
        sourceDimensions.set(inspection, {width:stream.width,height:stream.height,sampleRate:audio?Number(audio.sample_rate):0,channels:audio?.channels??0});
        return inspection;
      })();
      writers.add(operation);
      try { return await operation; } finally { writers.delete(operation); }
    },
    async prepareExecution(input, { signal }) {
      const captured = captureOwner(); captured.assertCurrent();
      const started = performance.now();
      const stable = input.snapshot.ingest;
      if (stable && digest(stable.workingSource)!==digest({kind:input.source.kind,path:input.source.path,sha256:input.source.sha256})) fail('SOURCE_CHANGED');
      const image = input.source.kind === 'image';
      const inspection = image ? null : stable ? { sourceSha256:stable.workingSource.sha256,ffprobeSha256:runtime.ffprobe.sha256,durationSeconds:stable.clock?.durationSeconds } : input.snapshot.sourceInspection;
      if (!image && (!inspection || inspection.sourceSha256 !== input.source.sha256 || inspection.ffprobeSha256 !== runtime.ffprobe.sha256
        || !Number.isFinite(inspection.durationSeconds) || inspection.durationSeconds <= 0 || inspection.durationSeconds > Number.MAX_SAFE_INTEGER)) fail('EDIT_SOURCE_PROBE_FAILED');
      const videoFacts = image ? null : { ...(stable ? {width:stable.normalization?.parameters?.width,height:stable.normalization?.parameters?.height,sampleRate:stable.normalization?.parameters?.nativeAudioRate,channels:stable.normalization?.parameters?.nativeAudioChannels}:sourceDimensions.get(inspection)),durationSeconds:inspection.durationSeconds };
      if (renderBudgets.has(input.outputRoot)) fail('EXECUTION_ALREADY_RESERVED');
      if (input.mode === 'final') { const run = runs.get(input.outputRoot); if (!run || run.finishing) fail('OUTPUT_UNAVAILABLE'); run.host.assertOwned(input.outputRoot); }
      else if (input.outputRoot !== join(config.root, 'members', digest(captured.accountOwner), 'previews', input.snapshot.id)) fail('OUTPUT_UNAVAILABLE');
      const rootInfo = await lstat(input.outputRoot); captured.assertCurrent();
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || await realpath(input.outputRoot) !== input.outputRoot) fail('OUTPUT_UNAVAILABLE');
      captured.assertCurrent();
      const budgetPlan = estimateRenderBudget(input, videoFacts);
      const { budgetMs } = budgetPlan;
      const deadline = started + budgetMs;
      const check = () => { captured.assertCurrent(); signal.throwIfAborted(); if (performance.now() >= deadline) throw Object.assign(error('RENDER_TIMEOUT'), { stage: 'HOST_RENDER_PREFLIGHT', details:{stage:'probe'} }); };
      const operation = prepareVideoSettings(input, { check }); writers.add(operation);
      try {
        const preparation = await operation; check();
        const diskPlan=estimateMediaDisk(input,{...preparation.diskInputs,...videoFacts});
        const pendingKey={};mediaBudgets.set(pendingKey,diskPlan);
        let diskBefore;
        try{diskBefore=await checkMediaDisk(allDiskPlans(),check);check();}
        finally{mediaBudgets.delete(pendingKey);}
        const remainingTimeoutMs = Math.floor(deadline - performance.now());
        if (remainingTimeoutMs <= 0) throw Object.assign(error('RENDER_TIMEOUT'), { stage: 'HOST_RENDER_PREFLIGHT', details:{stage:'probe'} });
        // The saved execution envelope is created only after final authorization and filesystem preflight.
        if (renderBudgets.has(input.outputRoot)) fail('EXECUTION_ALREADY_RESERVED');
        renderBudgets.set(input.outputRoot, { input, captured, ...budgetPlan, started, deadline, preparation, rootInfo, diskPlan, diskBefore, writerTree:'NOT_STARTED', snapshotSha256: input.snapshot.sha256 });
        return;
      } finally { writers.delete(operation); }
    },
    releaseExecution(input) {
      const budget=renderBudgets.get(input.outputRoot);
      if (budget?.input !== input) return;
      if (budget.writerTree === 'NOT_STARTED') {
        renderBudgets.delete(input.outputRoot);
      } else if (budget.diskSettlement && !budget.settlingDisk) {
        const observation=Promise.resolve().then(()=>budget.diskSettlement(diskSettlementAuthority(budget.captured)))
          .then(settled=>{if(settled&&renderBudgets.get(input.outputRoot)===budget)renderBudgets.delete(input.outputRoot);},
            ()=>{/* Keep the reservation when the writer proof is unavailable. */});
        budget.settlingDisk=observation;
        writers.add(observation);
        void observation.then(()=>writers.delete(observation));
      }
    },
    async capabilities(options) { return getVideoSettingsCapabilities(options); },
    async mediaReadiness(captured,options) {
      const signal=AbortSignal.any([options.signal,controller.signal]);
      const check=async()=>{captured.assertCurrent();signal.throwIfAborted();if(closed)fail('VIDEO_SETTINGS_CLOSED');await options.assertCurrent();captured.assertCurrent();signal.throwIfAborted();};
      const attachments=ctx.attachments,storage=attachments.root;
      const current=async()=>{await check();if(serviceIdentity(ctx.attachments)!==serviceIdentity(attachments)||attachments.root!==storage)fail('SOURCE_SERVICE_CHANGED');};
      const cwd=options.cwd??outputPolicy?.workspace,defaultOutput=options.directories.output==null&&typeof cwd==='string'&&absolute(cwd);
      return readMediaReadiness({directories:{materials:options.directories.materials,output:defaultOutput?join(cwd,'media-output'):options.directories.output,storage:absolute(storage)?storage:null},defaultOutput,asrRuntime,runtime,requirements:options.requirements,signal,assertCurrent:current,onComponent:options.onComponent});
    },
    async fontCatalog(options) { return getVideoSettingsFontCatalog(options); },
    fontCoverage: checkVideoFontCoverage,
    requestSha256: renderRequestSha256,
    async allocateRun(cwd, outputDirectory) {
      const captured = captureOwner();
      try {
        const host = await hostRuns(cwd, outputDirectory, captured.assertCurrent);
        captured.assertCurrent();
        const outputRoot = host.allocate();
        runs.set(outputRoot, { cwd, host, outputParents:await outputParents(outputRoot,captured.assertCurrent), writers: new Set(), finishing: false, writerTree: 'NOT_STARTED' });
        return outputRoot;
      } catch (failure) { if (failure?.code === 'MEMBER_CHANGED') throw failure; fail('OUTPUT_UNAVAILABLE'); }
    },
    async render(input, { signal, beforeFreeze, freeze, requestDigest, assertCurrent, onWriterResult }) {
      if (typeof beforeFreeze !== 'function' || typeof freeze !== 'function') fail('INVALID_RENDER_EXECUTION');
      if (closed) fail('MEMBER_CHANGED');
      const run = runs.get(input.outputRoot);
      if (input.mode === 'final' && !run) fail('OUTPUT_NOT_OWNED');
      if (run?.finishing) fail('OUTPUT_NOT_OWNED');
      run?.host.assertOwned(input.outputRoot);
      const budget = renderBudgets.get(input.outputRoot);
      if ((!budget || budget.input !== input || input.execution !== undefined || input.snapshot.sha256 !== budget.snapshotSha256)) fail('INVALID_RENDER_EXECUTION');
      const remainingTimeoutMs = budget ? () => {
        budget.captured.assertCurrent();
        signal.throwIfAborted(); controller.signal.throwIfAborted();
        const remaining = Math.floor(budget.deadline - performance.now());
        if (remaining <= 0) throw Object.assign(error('RENDER_TIMEOUT'), { stage: 'HOST_RENDER_DEADLINE', details:{stage:'editing'} });
        return remaining;
      } : undefined;
      const operation = Promise.resolve().then(async () => {
        if (budget) {
          remainingTimeoutMs();
          const info = await lstat(input.outputRoot); budget.captured.assertCurrent();
          if (info.dev !== budget.rootInfo.dev || info.ino !== budget.rootInfo.ino || info.isSymbolicLink() || await realpath(input.outputRoot) !== input.outputRoot) fail('OUTPUT_UNAVAILABLE');
          remainingTimeoutMs();
        }
        let frozen = false;
        const result = await renderVideoSettings(input, { writerControl,writerOptions:{recordRoot:join(config.root,'members',digest(budget.captured.accountOwner),'writer-records'),assertCurrent:budget.captured.assertCurrent,
            onDiskSettlement:proof=>{budget.diskSettlement=proof;},
            confirmArtifacts:async({recordId,result,request})=>{
              if(!run||typeof assertCurrent!=='function'||!/^[a-f0-9]{64}$/.test(requestDigest??''))fail('ARTIFACT_PUBLICATION_REQUIRED');
              const check=async()=>{remainingTimeoutMs();await assertCurrent();remainingTimeoutMs();};
              // Per MiB: owner, cancellation, the render deadline and the task snapshot. Full authority stays at each file boundary.
              const checkTaskSnapshot=taskSnapshotPin(ctx),tick=async()=>{remainingTimeoutMs();checkTaskSnapshot();};
              const snapshot=request.snapshot,publicationBinding={ownerKey:snapshot.ownerKey,workId:snapshot.workId,sessionId:snapshot.sessionId,taskId:snapshot.taskId,
                version:snapshot.version,operationId:snapshot.operationId,reservationId:snapshot.reservationId,requestDigest,
                snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,requestSha256:request.requestSha256};
              await check();
              onWriterResult?.();
              if(digest(await outputParents(input.outputRoot,check))!==digest(run.outputParents))fail('OUTPUT_UNAVAILABLE');
              const files=await collectArtifactFiles(input.outputRoot,result,check,tick);
              await check();run.publicationStarted=true;
              const confirmation=await writerControl.confirmArtifacts(recordId,{recordRoot:join(config.root,'members',digest(budget.captured.accountOwner),'writer-records'),
                ownerKey:snapshot.ownerKey,signal:AbortSignal.any([signal,controller.signal]),check,tick,remaining:remainingTimeoutMs,budgetMs:budget.budgetMs,publicationBinding,files,outputParents:run.outputParents});
              await check();run.confirmation=confirmation;run.publicationBinding=publicationBinding;
            }},signal: AbortSignal.any([signal, controller.signal]),
          ...(remainingTimeoutMs ? { remainingTimeoutMs, preparation: budget.preparation } : {}),
          diskReceipt: budget ? ()=>({plan:budget.diskPlan,before:budget.diskBefore,launch:budget.diskLaunch}) : undefined,
          onProcess: event => {
            const writerTree=event.phase === 'spawned' ? 'NOT_PROVEN' : event.processControl.writerTree;
            if(run)run.writerTree=writerTree;
            if(budget)budget.writerTree=writerTree;
          },
          freeze: async checkPrepared => {
            if (frozen) fail('EXECUTION_ALREADY_RESERVED');
            await beforeFreeze();
            checkPrepared();
            if (budget) {
              const plans=allDiskPlans();
              budget.diskBefore=await checkMediaDisk(plans,remainingTimeoutMs);
              checkPrepared();
              const remaining = remainingTimeoutMs();
              input.execution = Object.freeze({ schemaVersion: 1, scratchRoot: 'tmp', budgetMs: budget.budgetMs, remainingTimeoutMs: remaining, ...(budget.progressTimeoutMs ? {progressTimeoutMs:budget.progressTimeoutMs}: {}) });
            } else { signal.throwIfAborted(); controller.signal.throwIfAborted(); }
            frozen = true;
            await freeze();
            remainingTimeoutMs?.(); signal.throwIfAborted(); controller.signal.throwIfAborted();
            // Only durable Engine FROZEN state can precede creation of the private scratch child.
            if (budget) {
              run?.host.assertOwned(input.outputRoot);const tmp=join(input.outputRoot,'tmp');mkdirSync(tmp,{mode:0o700});remainingTimeoutMs();
              const info=lstatSync(tmp);if(!info.isDirectory()||info.isSymbolicLink()||info.dev!==budget.rootInfo.dev)fail('OUTPUT_UNAVAILABLE');
              if(run)run.tmpIdentity={dev:info.dev,ino:info.ino};
              const tmpPlan={destinations:[{role:'owned-tmp-volume-budgeted-on-same-device-parent',path:tmp,estimatedBytes:0}]};
              const withTmp={...budget.diskBefore,identities:[...budget.diskBefore.identities,{path:tmp,device:String(info.dev),inode:String(info.ino)}]};
              budget.diskLaunch=recheckActiveMediaDisk([budget.diskPlan,tmpPlan],withTmp,remainingTimeoutMs,allDiskPlans().filter(other=>other!==budget.diskPlan));
            }
          },
        });
        if (!frozen) fail('INVALID_RENDER_EXECUTION');
        remainingTimeoutMs?.();
        return result;
      });
      writers.add(operation); run?.writers.add(operation);
      try { return await operation; }
      catch (failure) { if(run?.publicationStarted)throw Object.assign(error('RENDER_COMMIT_UNKNOWN'),{cause:failure});throw failure; }
      finally { writers.delete(operation); run?.writers.delete(operation); if(budget?.writerTree==='NOT_STARTED')renderBudgets.delete(input.outputRoot); }
    },
    async retainStoppedRender(input,captured) {
      const run=runs.get(input.outputRoot),budget=renderBudgets.get(input.outputRoot);
      if(!run||budget?.input!==input||run.finishing||run.writers.size)return;
      const check=()=>{
        captured.assertCurrent();budget.captured.assertCurrent();controller.signal.throwIfAborted();
        if(!ownerMatches(captured.accountOwner,budget.captured.accountOwner)||runs.get(input.outputRoot)!==run)fail('MEMBER_CHANGED');
        run.host.assertOwned(input.outputRoot);
      };
      check();return retainStoppedRender(input,check);
    },
    async finalizeArtifactPublication(input,{receipt,manifest,signal,assertCurrent}) {
      const run=runs.get(input.outputRoot),budget=renderBudgets.get(input.outputRoot);
      if(!run?.confirmation||!budget||budget.input!==input||typeof assertCurrent!=='function')fail('ARTIFACT_PUBLICATION_REQUIRED');
      const check=async()=>{budget.captured.assertCurrent();signal.throwIfAborted();controller.signal.throwIfAborted();await assertCurrent();budget.captured.assertCurrent();signal.throwIfAborted();};
      await check();const recordPath=dirname(run.confirmation.records[0].path);
      const plan={schemaVersion:1,confirmation:run.confirmation,receipt,manifest,input};
      await writePublicationManifest(join(recordPath,'manifest-plan.json'),JSON.stringify(plan),check);
      const file=await writePublicationManifest(join(input.outputRoot,'manifest.json'),manifest,check);
      const publication={schemaVersion:1,confirmation:run.confirmation,manifest:file};
      await writePublicationManifest(join(recordPath,'manifest-completed.json'),JSON.stringify(publication),check);
      await check();return publication;
    },
    async recoverArtifactPublication(reservation,{task,cwd,requestDigest,captured,signal,assertCurrent,prepare,reconcileCancellation,recoveryOnly}) {
      if(typeof prepare!=='function'||typeof assertCurrent!=='function')fail('ARTIFACT_PUBLICATION_REQUIRED');
      const owned=subject(task.sessionId,captured);
      const check=async()=>{owned.check();signal.throwIfAborted();controller.signal.throwIfAborted();await assertCurrent();owned.check();
        if(owned.session.header.cwd!==cwd)fail('WORKSPACE_CHANGED');signal.throwIfAborted();controller.signal.throwIfAborted();};
      const checkTaskSnapshot=taskSnapshotPin(ctx);
      const tick=async()=>{owned.check();signal.throwIfAborted();controller.signal.throwIfAborted();checkTaskSnapshot();if(owned.session.header.cwd!==cwd)fail('WORKSPACE_CHANGED');};
      await check();const ownerKey=digest(captured.accountOwner),recordId=digest({ownerKey,operationId:reservation.operationId,kind:'settings'});
      const recordRoot=join(config.root,'members',ownerKey,'writer-records'),recordPath=join(recordRoot,recordId);
      const readBytes=(file,pin)=>readPublicationBytes(file,pin,check,tick);
      const decode=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      const read=async name=>decode(await readBytes(join(recordPath,name)));
      let request;
      const recordNames=await readdir(recordPath);
      if(recordNames.includes('artifacts-request.json'))request=await read('artifacts-request.json');
      else {
        // A successful original worker may time out before its first artifact confirmation.
        // Reuse those bytes and that reservation; a dispatched/uncertain confirmation is never restarted.
        const prepared=await read('prepared.json'),writer=prepared.binding;
        if(!writer||writer.ownerKey!==ownerKey||writer.operationId!==reservation.operationId||writer.worker?.kind!=='settings'
          ||typeof writer.runRoot!=='string'||writer.worker.request?.path!==join(writer.runRoot,'render-request.json'))fail('ARTIFACT_PUBLICATION_INVALID');
        const outputRoot=writer.runRoot,controlPath=join(outputRoot,'.writer-control');
        if(recordNames.some(name=>name.startsWith('artifacts-')||name.startsWith('manifest-'))
          ||(await readdir(controlPath)).some(name=>name.startsWith('artifacts-')||name==='unknown.json')
          ||(await readdir(outputRoot)).includes('manifest.json'))fail('ARTIFACT_PUBLICATION_INVALID');
        const phase=decode(await readBytes(join(controlPath,'state.json'))).phase;
        const cancelled=phase==='READY'&&reconcileCancellation===true&&reservation.status==='PROCESSING';
        if(phase!=='TERMINAL'&&!cancelled)fail('ARTIFACT_PUBLICATION_INVALID');
        const workerBytes=await readBytes(writer.worker.request.path),input=decode(await readBytes(join(outputRoot,'host-request.json')));
        const {requestSha256,...workerInput}=decode(workerBytes),snapshot=input.snapshot;
        if(workerBytes.length!==writer.worker.request.bytes||createHash('sha256').update(workerBytes).digest('hex')!==writer.worker.request.sha256
          ||digest(workerInput)!==digest(input)||input.mode!=='final'||input.outputRoot!==outputRoot||!snapshot
          ||snapshot.ownerKey!==ownerKey||snapshot.workId!==reservation.workId||snapshot.version!==reservation.version
          ||snapshot.reservationId!==reservation.reservationId||snapshot.operationId!==reservation.operationId
          ||snapshot.sessionId!==task.sessionId||snapshot.taskId!==task.taskId
          ||dirname(outputRoot)!==(snapshot.outputDirectory??join(cwd,'media-output'))||renderRequestSha256(input)!==requestSha256)fail('ARTIFACT_PUBLICATION_INVALID');
        const sourceService=ctx.get('videoSettings');
        if(typeof sourceService?.assertReportSource!=='function')fail('ARTIFACT_PUBLICATION_INVALID');
        await sourceService.assertReportSource(input,undefined,{signal:AbortSignal.any([signal,controller.signal]),assertCurrent:check});
        if(serviceIdentity(ctx.get('videoSettings'))!==serviceIdentity(sourceService))fail('SOURCE_SERVICE_CHANGED');
        if(cancelled){
          const failure=decode(await readBytes(join(outputRoot,'failure.json')));
          if(failure.status!=='FAILED_NOT_ACCEPTED'||failure.code!=='RENDER_CANCELLED'||failure.snapshotId!==snapshot.id)fail('ARTIFACT_PUBLICATION_INVALID');
          await writerControl.assertFailedSettings({recordRoot,ownerKey,operationId:reservation.operationId,runRoot:outputRoot,check,signal,cancellationOnly:true});
          await check();return {failureCode:'RENDER_CANCELLED'};
        }
        const raw=decode(await readBytes(join(outputRoot,'render-result.json'))),files=await collectArtifactFiles(outputRoot,raw,check,tick);
        const publicationBinding={ownerKey,workId:reservation.workId,sessionId:task.sessionId,taskId:task.taskId,version:reservation.version,
          operationId:reservation.operationId,reservationId:reservation.reservationId,requestDigest,snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,requestSha256};
        const budget=prepared.workerExecution;
        if(!Number.isSafeInteger(budget?.budgetMs)||budget.budgetMs<1||budget.budgetMs>2700000
          ||!Number.isSafeInteger(budget.remainingTimeoutMs)||budget.remainingTimeoutMs<1||budget.remainingTimeoutMs>budget.budgetMs)fail('ARTIFACT_PUBLICATION_INVALID');
        const deadline=performance.now()+budget.remainingTimeoutMs;
        const remaining=()=>{const value=Math.floor(deadline-performance.now());if(value<=0)fail('RENDER_TIMEOUT');return value;};
        await writerControl.confirmArtifacts(recordId,{recordRoot,ownerKey,signal:AbortSignal.any([signal,controller.signal]),check,tick,
          publicationBinding,files,outputParents:await outputParents(outputRoot,check),budgetMs:budget.budgetMs,remaining});
        await check();request=await read('artifacts-request.json');
      }
      const b=request.publicationBinding;
      if(!b||b.ownerKey!==ownerKey||b.workId!==reservation.workId||b.version!==reservation.version||b.reservationId!==reservation.reservationId||
        b.operationId!==reservation.operationId||b.requestDigest!==requestDigest||b.sessionId!==task.sessionId||b.taskId!==task.taskId)fail('ARTIFACT_PUBLICATION_INVALID');
      const producer=request.binding?.implementation;
      const implementationChanged=producer!==undefined&&digest(producer)!==digest(ingestBinding.implementation);
      const readCompleted=recoveryOnly===true&&['artifacts-accepted.json','manifest-plan.json','manifest-completed.json'].every(name=>recordNames.includes(name));
      if(implementationChanged&&!readCompleted)fail('RENDER_COMMIT_UNKNOWN');
      const options={recordRoot,ownerKey,signal:AbortSignal.any([signal,controller.signal]),check,tick,publicationBinding:b,files:request.files,outputParents:request.outputParents,readHistorical:recoveryOnly===true};
      const confirmation=await writerControl.recoverArtifactConfirmation(recordId,options).catch(async failure=>{
        if(failure?.code!=='EDIT_WRITER_UNKNOWN'||recordNames.includes('artifacts-accepted.json')||!recordNames.includes('artifacts-process.json')
          ||!Array.isArray(request.files)||!request.files.some(file=>file?.capability==='delivery'&&['editing/edited-final.mp4','editing/edited-final.mov'].includes(file.path)))throw failure;
        const attempt=await read('artifacts-process.json');
        // A failed confirmation for this exact final edit leaves the original commit open.
        if(attempt?.exitCode===2&&attempt.signal===null&&!attempt.error&&Array.isArray(attempt.argv)&&attempt.argv.at(-2)==='--request-sha256'
          &&attempt.argv.at(-1)===digest(request))fail('RENDER_COMMIT_UNKNOWN');
        throw failure;
      });
      const outputRoot=confirmation.result.outputRoot.path;
      const evidence=name=>{
        const pins=confirmation.result.files.filter(file=>file.path===name&&file.capability==='evidence');
        if(pins.length!==1)fail('ARTIFACT_PUBLICATION_INVALID');return {...pins[0],path:join(outputRoot,name)};
      };
      const inputPin=evidence('host-request.json'),resultPin=evidence('render-result.json');
      const input=decode(await readBytes(inputPin.path,inputPin)),raw=decode(await readBytes(resultPin.path,resultPin));
      const snapshot=input.snapshot;
      if(input.mode!=='final'||input.outputRoot!==outputRoot||!snapshot||snapshot.ownerKey!==ownerKey||snapshot.workId!==b.workId||
        snapshot.sessionId!==b.sessionId||snapshot.taskId!==b.taskId||snapshot.operationId!==b.operationId||snapshot.version!==b.version||
        snapshot.reservationId!==b.reservationId||snapshot.id!==b.snapshotId||snapshot.sha256!==b.snapshotSha256||
        dirname(outputRoot)!==(snapshot.outputDirectory??join(cwd,'media-output'))||renderRequestSha256(input)!==b.requestSha256)fail('ARTIFACT_PUBLICATION_INVALID');
      const sourceService=ctx.get('videoSettings');
      if(typeof sourceService?.assertReportSource!=='function')fail('ARTIFACT_PUBLICATION_INVALID');
      await sourceService.assertReportSource(input,undefined,{signal:options.signal,assertCurrent:check});
      if(serviceIdentity(ctx.get('videoSettings'))!==serviceIdentity(sourceService))fail('SOURCE_SERVICE_CHANGED');
      const result={...raw,evidence:{path:resultPin.path,bytes:resultPin.bytes,sha256:resultPin.sha256}};
      const rendererSha256=producer&&archivedWriterRenderer(producer,ingestBinding.implementation,readCompleted);
      const historical=rendererSha256!==undefined&&digest(snapshot.rendererIdentity)===rendererSha256;
      if(implementationChanged&&!historical)fail('RENDERER_CHANGED');
      let confirmedWriter=historical?{rendererSha256,implementation:producer}:undefined;
      // R3 to R6 changed two renderer-side JS files. The signed native producer
      // and the confirmed cover files are identical; finish this original manifest.
      const r3Renderer='a236dbddedea05b7231f12a86aa07bb41834231ffaa8f30ad876730dc32b698a';
      if(recoveryOnly===true&&recordNames.includes('artifacts-accepted.json')&&!implementationChanged
        &&producer?.sha256==='e4204cd9fbc209fc9fc00836b83896db44abdc4438411f57c11148bc3da24612'
        &&!snapshot.ingest&&snapshot.targets?.length&&snapshot.targets.every(target=>target.kind==='cover')
        &&digest(snapshot.rendererIdentity)===r3Renderer){
        const caps=await getVideoSettingsCapabilities({signal:options.signal});
        await check();
        if(digest(caps.rendererIdentity)==='97ca329d7d7f241f811b4e9e647bc63a5721dfcb2abd9ec090c13df03326b29a')
          confirmedWriter={rendererSha256:r3Renderer,implementation:producer};
      }
      const {receipt,manifest}=await prepare(input,result,confirmedWriter);
      if(typeof manifest!=='string'||receipt?.output_root!==outputRoot||receipt.manifest_sha256!==createHash('sha256').update(manifest).digest('hex'))fail('ARTIFACT_PUBLICATION_INVALID');
      if(serviceIdentity(ctx.get('videoSettings'))!==serviceIdentity(sourceService))fail('SOURCE_SERVICE_CHANGED');
      await check();
      if(digest(await writerControl.readArtifactConfirmation(recordId,options))!==digest(confirmation))fail('ARTIFACT_PUBLICATION_INVALID');
      const plan={schemaVersion:1,confirmation,receipt,manifest,input};
      const manifestPath=join(outputRoot,'manifest.json');
      let savedPlan;try{savedPlan=await read('manifest-plan.json');}catch(failure){if(failure.code!=='ENOENT'||historical)throw failure;
        if(recoveryOnly){
          try{await lstat(manifestPath);fail('RENDER_COMMIT_UNKNOWN');}catch(observed){if(observed.code!=='ENOENT')throw observed;}
        }
        await writePublicationManifest(join(recordPath,'manifest-plan.json'),JSON.stringify(plan),check,recoveryOnly===true);savedPlan=plan;}
      if(digest(savedPlan)!==digest(plan))fail('ARTIFACT_PUBLICATION_INVALID');
      let publication;try{publication=await read('manifest-completed.json');}catch(failure){if(failure.code!=='ENOENT'||historical)throw failure;
        const file=await writePublicationManifest(manifestPath,manifest,check,recoveryOnly===true&&recordNames.includes('manifest-plan.json'));
        publication={schemaVersion:1,confirmation,manifest:file};await writePublicationManifest(join(recordPath,'manifest-completed.json'),JSON.stringify(publication),check,recoveryOnly===true);}
      if(publication.schemaVersion!==1||digest(publication.confirmation)!==digest(confirmation)||
        publication.manifest?.path!==join(outputRoot,'manifest.json')||publication.manifest.sha256!==receipt.manifest_sha256)fail('ARTIFACT_PUBLICATION_INVALID');
      const manifestBytes=await readBytes(publication.manifest.path,publication.manifest);
      if(!manifestBytes.equals(Buffer.from(manifest)))fail('ARTIFACT_PUBLICATION_INVALID');
      await sourceService.assertReportSource(input,undefined,{signal:options.signal,assertCurrent:check,verifyBytes:false});
      if(serviceIdentity(ctx.get('videoSettings'))!==serviceIdentity(sourceService))fail('SOURCE_SERVICE_CHANGED');
      await check();return {receipt,artifactPublication:publication};
    },
    async finishRun(cwd, outputRoot) {
      const run = runs.get(outputRoot);
      if (!run || run.cwd !== cwd) fail('OUTPUT_NOT_OWNED');
      run.finishing = true;
      await Promise.allSettled([...run.writers]);
      // Group-only evidence cannot publish the old all-writers-stopped marker or authorize deletion.
      if (run.writerTree !== 'NOT_STARTED') {
        await writeFile(join(outputRoot, 'host-writer-status.json'), JSON.stringify({ schemaVersion: 1, writerTree: run.writerTree, cleanup: 'NOT_PROVEN', tmp: 'RETAINED' })+'\n', {flag:'wx',mode:0o600});
        return;
      }
      try { run.host.finish(outputRoot); }
      catch { fail('OUTPUT_UNAVAILABLE'); }
    },
  });
  ctx.provide('videoSettingsBindings', bindings);
  mountReadiness(ctx, bindings, {root: config.root});
}
