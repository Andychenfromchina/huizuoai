/** Read-only inspection of the existing generation draft. Never resolves a secret. */
import { SEEDANCE_25_MODEL, SUPPORTED_RATIOS, validateArkProviderBinding } from "../../dsh-ark-generation/lib/executor.js";
import { SEEDANCE_FLASH_MODEL, seedanceModelCapabilities, seedanceTaskTypeParameter } from "../../dsh-ark-generation/lib/seedance-catalog.js";
import { resolveHumanGenerationCount, resolveHumanGenerationDuration, resolveHumanGenerationModel, resolveHumanGenerationPresentation, resolveHumanGenerationRatio, resolveHumanGenerationResolution } from "../../dsh-ark-generation/lib/prepare.js";
import { resolvePresentation } from "../../dsh-ark-generation/lib/seedance-contract-v6.js";
import { DEFAULT_FLASH_PRESET } from "../../dsh-ark-generation/lib/provider-config.js";
const governedModelProfile = model => { try { return seedanceModelCapabilities(model); } catch { return null; } };
import { characterOwner, sameCharacterOwner, preparationAssetsReady, matchCharacterSelector } from "./role-store.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
function requireReady(inspection) {
  if (inspection.readiness.local.state === "ready") return;
  const plan = inspection.preview.parameters, roles = plan.roles;
  throw Object.assign(new Error("GENERATION_PLAN_NOT_READY"), { code: "GENERATION_PLAN_NOT_READY", diagnostics: {
    reasons: inspection.readiness.local.reasons,
    affectedRoles: inspection.affectedRoles.map(({ roleId, reason }) => ({ roleIndex: roles.findIndex(role => role.roleId === roleId), reason })),
    affectedPlans: inspection.affectedPlans.map(({ reason }) => ({ reason })),
    resolvedSpec: { scope: "LOCAL_RESOLVED_PLAN", model: plan.provider?.model,
      resolution: plan.resolution, ratio: plan.ratio,
      durationSeconds: plan.duration.mode === "auto" ? -1 : plan.duration.seconds,
      generateAudio: plan.generateAudio, format: plan.format, ...(plan.taskType === undefined ? {} : { taskType: plan.taskType }) }
  } });
}
const safeText = value => typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const serviceIdentity = value => value?.[Symbol.for("cordis.original")] ?? value;
const publicScopeKeys = ["region", "project", "identityRef", "managementCredentialVersionRef"];
function keys(value, allowed, required = allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail("INVALID_GENERATION_PLAN");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== "string" || !allowed.includes(key) || !descriptors[key].enumerable || !("value" in descriptors[key])) || required.some(key => !Object.hasOwn(descriptors, key))) fail("INVALID_GENERATION_PLAN");
}
function copyPlan(value) {
  // The shared engine validates field ranges; this boundary also refuses accessors/non-JSON before copying.
  let nodes = 0;
  const json = (item, depth = 0) => {
    if (++nodes > 20000 || depth > 8) fail("INVALID_GENERATION_PLAN");
    if (item === null || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) return item;
    if (typeof item === "string" && item.length <= 10000) return item;
    if (!item || typeof item !== "object") fail("INVALID_GENERATION_PLAN");
    if (Array.isArray(item)) {
      const entries = Object.getOwnPropertyDescriptors(item);
      if (item.length > 256 || Reflect.ownKeys(entries).length !== item.length + 1 ||
          Reflect.ownKeys(entries).some(key => key !== "length" && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length || !entries[key].enumerable || !("value" in entries[key])))) fail("INVALID_GENERATION_PLAN");
      return Array.from({ length: item.length }, (_, index) => json(entries[index].value, depth + 1));
    }
    keys(item, Object.keys(item));
    return Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(item)).map(([key, descriptor]) => [key, json(descriptor.value, depth + 1)]));
  };
  const plan = json(value);
  keys(plan, ["provider", "ratio", "resolution", "duration", "generateAudio", "count", "format", "roles", "references", "shots", "presentation", "taskType", "watermark", "returnLastFrame"], ["provider", "ratio", "resolution", "duration", "generateAudio", "count", "format", "roles", "references", "shots"]);
  if(plan.presentation!==undefined){keys(plan.presentation,["modelSubtitles","titleCards","localSubtitles","localCover"],[]);if(Object.values(plan.presentation).some(v=>typeof v!=="boolean"))fail("INVALID_GENERATION_PLAN");}
  for(const key of ["watermark","returnLastFrame"])if(plan[key]!==undefined&&typeof plan[key]!=="boolean")fail("INVALID_GENERATION_PLAN");
  if(plan.taskType!==undefined&&!["auto","reference","edit","extend"].includes(plan.taskType))fail("INVALID_GENERATION_PLAN");
  if (plan.provider !== null) {
    keys(plan.provider, ["configId", "revision", "model", "endpointId"], ["configId", "revision", "model"]);
    if (![plan.provider.configId, plan.provider.revision, plan.provider.model].every(safeText) ||
        (plan.provider.endpointId !== undefined && plan.provider.endpointId !== null && !safeText(plan.provider.endpointId))) fail("INVALID_GENERATION_PLAN");
  }
  if (![plan.ratio, plan.resolution].every(safeText) || typeof plan.generateAudio !== "boolean" || (!Number.isInteger(plan.count) || plan.count<1 || plan.count>(plan.provider?.model===SEEDANCE_FLASH_MODEL?8:1)) || !["mp4","mov"].includes(plan.format) || ![plan.roles, plan.references, plan.shots].every(Array.isArray)) fail("INVALID_GENERATION_PLAN");
  keys(plan.duration, plan.duration?.mode === "auto" ? ["mode"] : ["mode", "seconds"]);
  if (!["auto", "fixed"].includes(plan.duration.mode) || (plan.duration.mode === "fixed" && !(Number.isFinite(plan.duration.seconds) && plan.duration.seconds > 0))) fail("INVALID_GENERATION_PLAN");
  for (const role of plan.roles) { keys(role, ["roleId", "roleRevision"]); if (!safeText(role.roleId) || !hash(role.roleRevision)) fail("INVALID_GENERATION_PLAN"); }
  for (const ref of plan.references) { keys(ref, ["sourceId", "kind", "role"], ["sourceId", "kind"]); if(ref.role!==undefined&&!["first_frame","last_frame","reference_image","reference_video","reference_audio"].includes(ref.role))fail("INVALID_GENERATION_PLAN"); if (!safeText(ref.sourceId) || !["image", "video", "audio"].includes(ref.kind)) fail("INVALID_GENERATION_PLAN"); }
  for (const shot of plan.shots) {
    keys(shot, ["id", "roleId", "voice", "text", "durationSeconds", "referenceSourceIds"]);
    if (!safeText(shot.id) || (shot.roleId !== null && !safeText(shot.roleId)) || !["video", "doubao", "none"].includes(shot.voice) || typeof shot.text !== "string" ||
        (shot.durationSeconds !== null && !(Number.isFinite(shot.durationSeconds) && shot.durationSeconds > 0)) || !Array.isArray(shot.referenceSourceIds) || !shot.referenceSourceIds.every(safeText)) fail("INVALID_GENERATION_PLAN");
  }
  for (const [list, key] of [[plan.roles, "roleId"], [plan.references, "sourceId"], [plan.shots, "id"]]) if (new Set(list.map(entry => entry[key])).size !== list.length) fail("INVALID_GENERATION_PLAN");
  return plan;
}

function publicSelectionIssue(selection, summary, binding) {
  try {
    keys(selection, ["configId", "revision", "credentialRef", "scope"]);
    keys(selection.scope, publicScopeKeys);
    if (![selection.configId, selection.revision, selection.credentialRef].every(safeText) ||
        publicScopeKeys.some(key => selection.scope[key] !== null && !safeText(selection.scope[key]))) return "PUBLIC_PROVIDER_SELECTION_INVALID";
  } catch { return "PUBLIC_PROVIDER_SELECTION_INVALID"; }
  if (summary?.schemaVersion !== 1 || !Array.isArray(summary.providers)) return "PUBLIC_SCOPE_UNVERIFIED";
  const current = summary.providers.find(profile => profile.configId === selection.configId);
  if (!current || ["configId", "revision", "credentialRef"].some(key => selection[key] !== current[key] || selection[key] !== binding[key])) return "PROVIDER_BINDING_CHANGED";
  if (current.configured !== true) return "CREDENTIAL_NOT_CONFIGURED";
  if (current.verificationRequired !== false || current.credentialVersionRef !== selection.credentialRef || selection.credentialRef === "ARK_API_KEY") return "CREDENTIAL_VERSION_UNPROVABLE";
  if (publicScopeKeys.some(key => !safeText(selection.scope[key]) || !safeText(current.scope?.[key]))) return "PUBLIC_SCOPE_UNVERIFIED";
  if (publicScopeKeys.some(key => selection.scope[key] !== current.scope[key])) return "PUBLIC_SCOPE_CHANGED";
  return null;
}

/** Provider service resolves this public selection to an existing private historical binding. */
export function createGenerationPlanBindings(ctx) {
  let closed = false;
  const changedRefs = new Set();
  ctx.on?.("credentials/reference-updated", ref => { if (typeof ref === "string") changedRefs.add(ref); });
  ctx.effect?.(() => () => { closed = true; });
  async function inspect(input, { captured, sessionId, signal, draftId = null } = {}, preparation = false) {
      if (typeof captured?.assertCurrent !== "function") fail("MEMBERSHIP_LOGIN_REQUIRED");
      const owner = characterOwner(captured.accountOwner), plan = copyPlan(input);
      const watchService = name => new Proxy({}, {get(_target,key){const service=ctx.get(name);const value=service?.[key];return typeof value==='function'?value.bind(service):value;}});
      const providers = watchService("arkProviderConfigs"), roles = watchService("characterSettings"), generation = watchService("arkGenerationSettings");
      if (!providers || typeof providers.read !== "function" || typeof providers.resolveBinding !== "function" || typeof providers.describeBinding !== "function") fail("PROVIDER_SERVICE_UNAVAILABLE");
      if (!roles || typeof roles.read !== "function" || typeof roles.resolveVideoBinding !== "function" || preparation && typeof roles.readPreparationBinding !== "function") fail("ROLE_SERVICE_UNAVAILABLE");
      const session = sessionId === undefined ? undefined : ctx.get("sessions")?.get(sessionId);
      const check = () => {
        signal?.throwIfAborted();
        captured.assertCurrent();
        if (closed) fail("GENERATION_SERVICE_CHANGED");
        const current=sessionId===undefined?undefined:ctx.get("sessions")?.get(sessionId);
        if(sessionId!==undefined&&(!current||!sameCharacterOwner(current.header?.accountOwner,owner)))fail("TASK_NOT_OWNED");
      };
      const wait = async operation => { check(); const value = await operation(); check(); return value; };
      check();
      const catalog = await wait(() => providers.read(captured));
      if (!Array.isArray(catalog?.providers)) fail("PROVIDER_CATALOG_INVALID");
      const providerOptions = catalog.providers.flatMap(profile => {
        const models = Array.isArray(profile.models) ? profile.models
          : profile.model === null ? ["doubao-seedance-2-0-260128", "doubao-seedance-2-5-260628"] : [profile.model];
        return models.filter(model => governedModelProfile(model)).map(model => ({
          configId: profile.id, revision: profile.revision, label: profile.name, model,
          endpointId: profile.endpointId ?? null, configured: profile.credential?.configured === true
        }));
      });
      const filled = [], local = [], affectedRoles = [], affectedPlans = [];
      if (!plan.provider) filled.push("PROVIDER_REQUIRED");
      let binding, description;
      if (plan.provider) {
        try {
          binding = validateArkProviderBinding(await wait(() => providers.resolveBinding(plan.provider, captured)), plan.provider.model);
          if (binding.configId !== plan.provider.configId ||
              (plan.provider.endpointId !== undefined && binding.endpointId !== plan.provider.endpointId)) fail("PROVIDER_SELECTION_CHANGED");
          description = await wait(() => providers.describeBinding(plan.provider, captured));
          if (description?.configured !== true) local.push("CREDENTIAL_NOT_CONFIGURED");
        } catch (error) { check(); binding = undefined; local.push(error?.code === "PROVIDER_SELECTION_CHANGED" ? error.code : "PROVIDER_BINDING_UNAVAILABLE"); }
      }
      const roleCatalog = await wait(() => roles.read(captured, binding));
      if (!hash(roleCatalog?.revision) || !Array.isArray(roleCatalog?.config?.characters)) fail("ROLE_CATALOG_INVALID");
      const model = governedModelProfile(plan.provider?.model);
      const runtime = typeof generation?.capabilities === "function" ? await wait(() => generation.capabilities()) : null;
      if (runtime && (runtime.schemaVersion !== 1 || runtime.scope !== "OFFICIAL_API_PARAMETER_CAPABILITIES" || !Array.isArray(runtime.models))) fail("GENERATION_CAPABILITIES_INVALID");
      const liveModel = runtime?.models.find(entry => entry.model === plan.provider?.model);
      const capabilityReasons = [...(!runtime ? ["GENERATION_CONSUMER_UNAVAILABLE"] : []), ...(!model || (runtime && !liveModel) ? ["MODEL_UNSUPPORTED"] : [])];
      const capabilities = { ratios: liveModel?.ratios ? [...liveModel.ratios] : model ? [...SUPPORTED_RATIOS] : [], resolutions: liveModel?.resolutions ? [...liveModel.resolutions] : model ? [...model.resolutions] : [],
        minDurationSeconds: liveModel?.duration?.fixedMin ?? model?.duration_min ?? null, maxDurationSeconds: liveModel?.duration?.fixedMax ?? model?.duration_max ?? null,
        autoDuration: liveModel?.duration?.auto === true || model?.auto === true, roleMode: "selected-references", voices: ["video", "none"], reasons: capabilityReasons };
      local.push(...capabilityReasons);
      if (!model) local.push("MODEL_UNSUPPORTED");
      if (!capabilities.resolutions.includes(plan.resolution) || !capabilities.ratios.includes(plan.ratio)) local.push("VIDEO_SPEC_UNSUPPORTED");
      // R69 / UR-15 (C §3.2 F1–F2): a fixed duration is fitted at preparation (whole seconds, the model's range).
      if (plan.duration.mode === "fixed" && !(Number.isFinite(plan.duration.seconds) && plan.duration.seconds > 0)) local.push("DURATION_UNSUPPORTED");
      if(plan.provider?.model===SEEDANCE_FLASH_MODEL&&plan.duration.mode==='fixed'&&(!Number.isInteger(plan.duration.seconds)||plan.duration.seconds<4||plan.duration.seconds>30))
        local.push("DURATION_UNSUPPORTED");
      if (plan.duration.mode === "auto" && !capabilities.autoDuration) local.push("DURATION_UNSUPPORTED");
      if (model && !model.formats.includes(plan.format)) local.push("VIDEO_SPEC_UNSUPPORTED");
      const taskType = model ? seedanceTaskTypeParameter(plan.provider.model, plan.taskType) : undefined;
      if (taskType !== undefined && !model.taskTypes.includes(taskType)) local.push("VIDEO_SPEC_UNSUPPORTED");
      if (runtime?.maxRoleReferences !== undefined && plan.roles.length > runtime.maxRoleReferences) local.push("ROLE_COMBINATION_UNSUPPORTED");
      if (plan.shots.length) local.push("GENERATION_SHOTS_UNSUPPORTED");
      const selected = [], roleBindings = [];
      let publicSummary, publicSummaryRead = false;
      for (const ref of plan.roles) {
        const role = roleCatalog.config.characters.find(item => item.id === ref.roleId);
        if (!role) { affectedRoles.push({roleId:ref.roleId,reason:"ROLE_UNAVAILABLE"});continue; }
        selected.push(role);
        if (role.builtinAssets) {
          const profile = catalog.providers.find(item => item.id === binding?.configId);
          if (binding && (!profile || binding.revision !== profile.revision
            || binding.credentialRef !== profile.credentialRef)) {
            affectedRoles.push({ roleId: role.id, reason: "PROVIDER_BINDING_CHANGED" }); continue;
          }
          if (role.readiness?.local?.state !== "ready") {
            const reason = role.readiness?.local?.reasons?.find(value => typeof value === "string" && /^[A-Z][A-Z0-9_]{0,100}$/.test(value));
            affectedRoles.push({ roleId: role.id, reason: reason ?? "ROLE_ASSETS_INCOMPLETE" }); continue;
          }
        }
        const manual = Array.isArray(role.arkExcludedConfigIds);
        if (manual && binding && role.arkExcludedConfigIds.includes(binding.configId)) {
          affectedRoles.push({ roleId: role.id, reason: "ROLE_CONFIG_EXCLUDED" }); continue;
        }
        const differentConnection = binding && (role.arkProviderConfigId !== binding.configId || role.arkProviderCredentialRef !== binding.credentialRef);
        if (!manual && !role.builtinAssets && differentConnection) {
          affectedRoles.push({ roleId: role.id, reason: role.arkProviderConfigId === binding.configId ? "CHARACTER_CREDENTIAL_CHANGED" : "CHARACTER_PROVIDER_MISMATCH" }); continue;
        }
        if (!binding) continue;
        if (Object.hasOwn(role, "providerSelection") && !preparation) {
          if (!publicSummaryRead) {
            publicSummaryRead = true;
            const publicAssets = watchService("arkPublicAssets");
            try {
              if (typeof publicAssets?.readConfigSummary === "function") publicSummary = await wait(() => publicAssets.readConfigSummary(captured, { signal }));
            } catch { check(); }
          }
          const reason = publicSelectionIssue(role.providerSelection, publicSummary, binding);
          if (reason) { affectedRoles.push({ roleId: role.id, reason }); continue; }
          if (preparation ? !preparationAssetsReady(role) : role.readiness?.local?.state !== "ready") {
            affectedRoles.push({ roleId: role.id, reason: "PUBLIC_SELECTION_UNVERIFIED" }); continue;
          }
        }
        try { const resolved = await wait(() => (preparation ? roles.readPreparationBinding : roles.resolveVideoBinding)(role.name, roleCatalog.revision, binding.configId, binding.credentialRef, captured));
          if (manual && differentConnection) {
            const access = await wait(() => providers.readRoleAssetAccess?.({ roleId: role.id,
              personAssetId: resolved.personAssetId, voiceAssetId: resolved.voiceAssetId }, binding, captured));
            if (access?.person !== "verified" || (plan.generateAudio && resolved.voiceAssetId && access.voice !== "verified")) {
              affectedRoles.push({ roleId: role.id, reason: "ROLE_ASSET_ACCESS_UNVERIFIED" }); continue;
            }
          }
          roleBindings.push({ roleId: role.id, roleRevision: roleCatalog.revision, ...resolved }); }
        catch (error) { check(); affectedRoles.push({ roleId: role.id, reason:
          ["ROLE_CONFIG_EXCLUDED","ROLE_ASSET_ACCESS_UNVERIFIED","CHARACTER_PROVIDER_MISMATCH","VIDEO_BINDING_INCOMPLETE","STORAGE_INVALID","REVISION_CONFLICT","INVALID_INPUT","NOT_FOUND","AMBIGUOUS_CHARACTER"].includes(error?.code) ? error.code : "ROLE_ASSETS_INCOMPLETE" }); }
      }
      if(plan.provider?.model===SEEDANCE_FLASH_MODEL){
        const refs=plan.references, frames=refs.filter(r=>r.role==='first_frame'||r.role==='last_frame');
        const images=refs.filter(r=>r.kind==='image').length+selected.filter(r=>r.personConfigured||r.imageConfigured).length;
        const videos=refs.filter(r=>r.kind==='video').length;
        const audios=refs.filter(r=>r.kind==='audio').length+(plan.generateAudio?selected.filter(r=>r.voiceConfigured).length:0);
        if(images>model.images||videos>model.videos||audios>model.audios)local.push("API_REFERENCE_LIMIT");
        if(frames.length&&(frames.length!==refs.length||selected.length||frames.filter(r=>r.role==='first_frame').length!==1||
          frames.filter(r=>r.role==='last_frame').length>1||plan.ratio!=='adaptive'||plan.taskType&&plan.taskType!=='auto'))local.push("VIDEO_FRAME_MODE_UNSUPPORTED");
        if(['edit','extend'].includes(plan.taskType)&&(!videos||plan.ratio!=='adaptive'||plan.taskType==='edit'&&plan.duration.mode!=='auto'))local.push("VIDEO_SPEC_UNSUPPORTED");
      }
      if (binding && selected.some(role => role.builtinAssets)) {
        // Recheck the selected member configuration after all role awaits.
        const latest = await wait(() => providers.read(captured));
        if (!Array.isArray(latest?.providers)) fail("PROVIDER_CATALOG_INVALID");
        const profile = latest.providers.find(item => item.id === binding.configId);
        const reason = !profile || binding.revision !== profile.revision
          || binding.credentialRef !== profile.credentialRef ? "PROVIDER_BINDING_CHANGED"
          : profile.credential?.configured !== true ? "CREDENTIAL_NOT_CONFIGURED"
          : profile.verification?.some(entry => entry.status === "failed" && entry.configId === binding.configId
            && (entry.connectionMatched === true || entry.revision === binding.revision) && entry.credentialRef === binding.credentialRef && entry.modelId === binding.model)
            ? "PROVIDER_VERIFICATION_FAILED" : null;
        if (reason) for (const role of selected) {
          if (role.builtinAssets && !affectedRoles.some(entry => entry.roleId === role.id)) affectedRoles.push({ roleId: role.id, reason });
        }
      }
      if (binding) {
        const current = catalog.providers.find(profile => profile.id === binding.configId);
        if (!current) affectedPlans.push({ reason: "PROVIDER_REMOVED" });
        else if (current.credentialRef !== binding.credentialRef) {
          affectedPlans.push({ reason: "CREDENTIAL_REFERENCE_CHANGED" });
          for (const role of selected) if (!affectedRoles.some(entry => entry.roleId === role.id)) affectedRoles.push({ roleId: role.id, reason: "CREDENTIAL_REFERENCE_CHANGED" });
        }
        if (binding.configId === "legacy-ark" && changedRefs.has(binding.credentialRef)) affectedPlans.push({ reason: "LEGACY_CREDENTIAL_UPDATED_UNVERIFIABLE" });
      }
      const roleIds = new Set(plan.roles.map(role => role.roleId)), referenceIds = new Set(plan.references.map(ref => ref.sourceId));
      for (const shot of plan.shots) {
        if (shot.roleId === null || !roleIds.has(shot.roleId)) local.push("SHOT_ROLE_UNAVAILABLE");
        if (shot.voice === "doubao" || (shot.voice === "video" && (!plan.generateAudio || shot.roleId !== plan.roles[0]?.roleId))) local.push("SHOT_VOICE_UNSUPPORTED");
        if (shot.referenceSourceIds.some(id => !referenceIds.has(id))) local.push("SHOT_REFERENCE_UNAVAILABLE");
      }
      const seconds = plan.shots.reduce((sum, shot) => sum + (shot.durationSeconds ?? 0), 0);
      if (plan.duration.mode === "fixed" && seconds > plan.duration.seconds) local.push("STORYBOARD_EXCEEDS_DURATION");
      const blocked = [...new Set([...filled, ...local, ...affectedRoles.map(entry => entry.reason), ...affectedPlans.filter(entry => entry.reason !== "LEGACY_CREDENTIAL_UPDATED_UNVERIFIABLE").map(entry => entry.reason)])];
      check();
      const proofs = binding?.configId === "legacy-ark" ? [] : catalog.providers.find(p => p.id === binding?.configId)?.verification ?? [];
      const modelProof = proofs.filter(proof => proof.verificationKind === "model-call" && proof.connectionMatched === true &&
        sameCharacterOwner(proof.accountOwner, captured.accountOwner) && proof.configId === binding.configId &&
        proof.revision === binding.revision && proof.credentialRef === binding.credentialRef && proof.modelId === binding.model &&
        (proof.endpointId ?? null) === (binding.endpointId ?? null) && Number.isFinite(new Date(proof.verifiedAt).getTime()))
        .sort((a,b) => b.verifiedAt - a.verifiedAt || Number(b.status === "failed") - Number(a.status === "failed"))[0];
      const modelVerified = modelProof?.status === "passed" && (!modelProof.actualModel || modelProof.actualModel === binding.model);
      const inspection = {
        readiness: { filled: { state: filled.length ? "incomplete" : "complete", reasons: filled },
          local: { state: blocked.length ? "blocked" : "ready", reasons: blocked },
          verified: modelVerified ? { state: "verified", checkedAt: new Date(modelProof.verifiedAt).toISOString(),
            scope: "provider-model", evidenceId: null, reasons: [] } : { state: "unverified", checkedAt: null, scope: null, evidenceId: null,
            reasons: [binding?.configId === "legacy-ark" ? "LEGACY_CREDENTIAL_VERSION_UNPROVABLE" : "NO_TRUSTED_SUCCESS_EVIDENCE"] } },
        providerOptions, capabilities, affectedRoles, affectedPlans: affectedPlans.map(entry => ({ draftId: safeText(draftId) ? draftId : null, ...entry })),
        preview: { kind: "storyboard-illustration", parameters: plan, shots: plan.shots,
          warnings: [...new Set(["STORYBOARD_IS_NOT_GENERATED_VIDEO", ...blocked])] }
      };
      return { inspection, providerBinding: binding, roleBindings, check };
  }
  return Object.freeze({
    /** Host-only intent resolution; names never supply role/provider authority. */
    resolveNamedPlan: async function resolveNamedPlan(selection, options) {
      keys(selection, ["characterNames", "durationSeconds", "count", "model", "resolution", "ratio", "generateAudio", "presentation", "taskType", "format", "watermark", "returnLastFrame", "references"], []);
      if (["model", "resolution", "ratio"].some(key => selection[key] !== undefined && !safeText(selection[key]))
        || selection.generateAudio !== undefined && typeof selection.generateAudio !== "boolean") fail("INVALID_GENERATION_PLAN");
      const defaults = options.defaults === undefined ? null : copyPlan(options.defaults);
      const names = selection.characterNames ?? [], normalize = name => name.normalize("NFKC").trim().toLocaleLowerCase("zh-CN");
      if(!Array.isArray(names)||!names.every(name=>safeText(name)&&name.length<=64)||new Set(names.map(normalize)).size!==names.length
        ||selection.durationSeconds!==undefined&&(!Number.isFinite(selection.durationSeconds)||selection.durationSeconds!==-1&&selection.durationSeconds<=0))fail("INVALID_GENERATION_PLAN");
      const { captured, sessionId, signal } = options;
      const currentService=name=>new Proxy({}, {get(_target,key){const service=ctx.get(name);const value=service?.[key];return typeof value==='function'?value.bind(service):value;}});
      const providers=currentService('arkProviderConfigs'),roles=currentService('characterSettings');
      let resolved, fingerprints = [];
      const check = () => {
        captured.assertCurrent(); signal?.throwIfAborted();
        if(closed)fail("GENERATION_SERVICE_CHANGED");
        const session=ctx.get("sessions")?.get(sessionId);
        if(!session||!sameCharacterOwner(session.header?.accountOwner,captured.accountOwner))fail("TASK_NOT_OWNED");
        resolved?.check();
        for (const selected of fingerprints)
          if (roles.fingerprintPreparation(captured, { selected, providerBinding: resolved.providerBinding, requireInScope: true }) !== selected.selectedRoleFingerprint) fail("GENERATION_ROLE_DRIFT");
      };
      const wait = async fn => { check(); const value = await fn(); check(); return value; };
      if (typeof providers?.resolveActiveSelection !== "function" || typeof roles?.fingerprintPreparation !== "function") fail("GENERATION_SERVICE_UNAVAILABLE");
      const catalog = await wait(() => providers.read(captured));
      const human = options.readHuman?.();
      const scheduled = human?.planContext?.kind === "schedule" ? human.planContext.generation_binding : null;
      if (scheduled && !options.scheduleCandidate) {
        if (scheduled.version !== human.planContext.revision || !scheduled.profiles?.length) fail("SCHEDULE_GENERATION_BINDING_UNAVAILABLE");
        const first = scheduled.profiles[0];
        const frozenModel = resolveHumanGenerationModel(human.rawText, undefined) ?? first.model;
        if (selection.model && selection.model !== frozenModel) fail("SCHEDULE_GENERATION_MODEL_CHANGED");
        const firstProfile = catalog.providers.find(p=>p.id === first.id);
        const primaryPreset = firstProfile?.flashPreset ?? DEFAULT_FLASH_PRESET;
        for (const [index,pin] of scheduled.profiles.entries()) {
          const current = catalog.providers.find(p=>p.id === pin.id);
          if (!current || current.revision !== pin.revision || (current.endpointId ?? null) !== pin.endpoint) fail("SCHEDULE_GENERATION_PROVIDER_CHANGED");
          if (options.cardProvider && (options.cardProvider.configId !== pin.id || options.cardProvider.revision !== pin.revision))
            fail("WORK_PLAN_PROVIDER_UNSUPPORTED");
          const provider = {configId:pin.id,revision:pin.revision,model:frozenModel,endpointId:pin.endpoint};
          try {
            return await resolveNamedPlan(selection,{...options,cardProvider:provider,scheduleCandidate:pin,schedulePreset:primaryPreset});
          } catch (error) {
            const reasons = error?.diagnostics?.reasons;
            if (index+1 === scheduled.profiles.length || error?.code !== "GENERATION_PLAN_NOT_READY" ||
              !Array.isArray(reasons) || !reasons.length || !reasons.every(reason=>["ROLE_ASSETS_INCOMPLETE","ROLE_ASSET_ACCESS_UNVERIFIED","ROLE_CONFIG_EXCLUDED"].includes(reason))) throw error;
          }
        }
      }
      const cardProvider = options.cardProvider;
      const savedProvider = cardProvider ?? (catalog.defaultConfigId == null ? defaults?.provider : null);
      const configId = savedProvider?.configId ?? catalog.defaultConfigId;
      const profile = catalog.providers?.find(item => item.id === configId);
      if (!profile) fail("PROVIDER_BINDING_UNAVAILABLE");
      const humanText = human?.requirements?.text ?? human?.rawText;
      const requestedModel = resolveHumanGenerationModel(humanText, selection.model);
      const model = requestedModel ?? savedProvider?.model ?? profile.model;
      if (!safeText(model)) fail("PROVIDER_BINDING_UNAVAILABLE");
      const connection = cardProvider ?? { configId: profile.id, revision: profile.revision, endpointId: profile.endpointId };
      const provider = { configId: connection.configId, revision: connection.revision, model, endpointId: connection.endpointId ?? null };
      let binding = await wait(() => providers.resolveActiveSelection(provider, captured));
      const roleCatalog = await wait(() => roles.read(captured, binding));
      if (scheduled) {
        const selected = selection.characterNames === undefined
          ? (defaults?.roles ?? []).map(ref=>roleCatalog.config.characters.find(role=>role.id===ref.roleId))
          : names.map(name=>matchCharacterSelector(roleCatalog.config.characters,name));
        for (const role of selected) if (!role || !scheduled.roles.some(pin => pin.id === role.id && pin.updatedAt === role.updatedAt))
          fail("SCHEDULE_GENERATION_ROLE_CHANGED");
      }
      resolvePresentation(selection.presentation);
      const presentation=resolveHumanGenerationPresentation(humanText,defaults?.presentation);
      const flash = model === SEEDANCE_FLASH_MODEL;
      const preset = flash ? options.schedulePreset ?? profile.flashPreset ?? DEFAULT_FLASH_PRESET : null;
      const references = structuredClone(selection.references ?? defaults?.references ?? []);
      const taskType = selection.taskType ?? defaults?.taskType;
      const adaptiveRatio = flash && (taskType === "edit" || taskType === "extend" || references.some(ref => ["first_frame","last_frame"].includes(ref.role)));
      const specifiedCount = flash ? resolveHumanGenerationCount(humanText, selection.count) : selection.count;
      // R18 (livefix r1): what the member wrote down wins over every saved or selected specification. The Host
      // leaves the employee's own model, resolution, ratio and duration out of this selection, so the member's
      // saved configuration owns them; a video-card plan keeps its own explicit values.
      const humanResolution = resolveHumanGenerationResolution(humanText);
      const humanRatio = resolveHumanGenerationRatio(humanText);
      const humanDuration = resolveHumanGenerationDuration(humanText, undefined);
      const presetDuration = preset ? (preset.duration === -1 ? {mode:"auto"} : {mode:"fixed",seconds:preset.duration}) : undefined;
      const selectedDuration = selection.durationSeconds === undefined ? undefined
        : selection.durationSeconds === -1 ? {mode:"auto"} : {mode:"fixed",seconds:selection.durationSeconds};
      const duration = humanDuration !== undefined ? (humanDuration === -1 ? {mode:"auto"} : {mode:"fixed",seconds:humanDuration})
        : (flash && taskType === "edit" ? {mode:"auto"}
          : presetDuration ?? defaults?.duration ?? selectedDuration ?? {mode:"auto"});
      const plan = { provider, ratio: humanRatio ?? selection.ratio ?? (adaptiveRatio ? "adaptive" : preset?.ratio ?? defaults?.ratio ?? "9:16"),
        resolution: humanResolution ?? selection.resolution ?? preset?.resolution ?? defaults?.resolution ?? "720p", duration,
        generateAudio: selection.generateAudio ?? preset?.generateAudio ?? defaults?.generateAudio ?? true, count: specifiedCount ?? preset?.count ?? defaults?.count ?? 1,
        format: selection.format ?? preset?.format ?? defaults?.format ?? "mp4", presentation,
        ...Object.fromEntries(["watermark","returnLastFrame"].filter(k=>selection[k]!==undefined||defaults?.[k]!==undefined).map(k=>[k,selection[k]??defaults[k]])), ...(selection.taskType??defaults?.taskType ? {taskType:selection.taskType??defaults.taskType} : {}), roles: selection.characterNames===undefined ? structuredClone(defaults?.roles??[]) : names.map(name => {
          const role = matchCharacterSelector(roleCatalog.config.characters, name);
          return { roleId: role.id, roleRevision: roleCatalog.revision };
        }), references, shots: structuredClone(defaults?.shots ?? []) };
      // Resolve an implicit new preparation before freezing or quoting. Never alter a frozen job.
      const voiceCount = plan.generateAudio ? plan.roles.filter(ref => roleCatalog.config.characters
        .some(role => role.id === ref.roleId && role.voiceConfigured)).length : 0;
      if (!scheduled && requestedModel === undefined && provider.model === "doubao-seedance-2-0-260128"
        && provider.endpointId === null && profile.models?.includes(SEEDANCE_25_MODEL)
        && voiceCount + plan.references.filter(ref => ref.kind === "audio").length > 1) {
        const compatible = seedanceModelCapabilities(SEEDANCE_25_MODEL);
        let permitted = true;
        try { resolveHumanGenerationModel(humanText, SEEDANCE_25_MODEL); }
        catch (error) { if (error.code !== "TASK_MODEL_EXCLUDED") throw error; permitted = false; }
        if (permitted && compatible.resolutions.includes(plan.resolution) && compatible.formats.includes(plan.format)
          && (plan.duration.mode === "auto" ? compatible.auto
            : plan.duration.seconds >= compatible.duration_min && plan.duration.seconds <= compatible.duration_max)) {
          provider.model = SEEDANCE_25_MODEL;
          binding = await wait(() => providers.resolveActiveSelection(provider, captured));
        }
      }
      resolveHumanGenerationModel(humanText, provider.model);
      resolved = await wait(() => inspect(plan, options, true));
      requireReady(resolved.inspection);
      // The original user's explicit pre-submit condition is local to this generation request.
      const instruction = String(humanText ?? "").replace(/`{3}[^]*?`{3}|“[^”]*”|「[^」]*」|^\s*>[^\n]*/gmu, "");
      const holdOnMismatch = /(?:如(?:果)?|若)[^。！？\n]{0,72}(?:参数|配置|原声|音色)[^。！？\n]{0,52}(?:不匹配|不一致|无法核实)[，,、\s]*(?:请|就|则|必须)?(?:停在提交前|在提交前停止|停止提交|不要提交|不得提交)/u.test(instruction);
      if (holdOnMismatch && resolved.inspection.readiness.verified.state !== "verified") fail("MODEL_ELIGIBILITY_UNVERIFIED");
      fingerprints = resolved.roleBindings.map(({ roleId, roleRevision, characterName, catalogRevision, personAssetId, voiceAssetId }) => {
        const selected = { roleId, roleRevision, characterName, catalogRevision, personAssetId, voiceAssetId };
        return { ...selected, selectedRoleFingerprint: roles.fingerprintPreparation(captured, { selected, providerBinding: resolved.providerBinding, requireInScope: true }) };
      });
      const assertCurrent = async () => {
        check();
        if (!cardProvider && (await wait(() => providers.read(captured))).defaultConfigId !== catalog.defaultConfigId) fail("PROVIDER_SELECTION_CHANGED");
        const latest = await wait(() => providers.resolveActiveSelection(provider, captured));
        if (scheduled && latest.revision !== provider.revision) fail("SCHEDULE_GENERATION_PROVIDER_CHANGED");
        if (["configId","kind","baseUrl","model","endpointId","credentialRef"].some(key=>latest[key]!==binding[key])) fail("PROVIDER_SELECTION_CHANGED");
        if (!cardProvider && (await wait(() => providers.read(captured))).defaultConfigId !== catalog.defaultConfigId) fail("PROVIDER_SELECTION_CHANGED");
      };
      await assertCurrent(); check();
      return { plan, check, assertCurrent };
    },
    async inspectPlan(input, options) {
      const result = await inspect(input, options);
      result.check();
      return result.inspection;
    },
    /** Host-only: never merge this result into a Remote/tool response or persisted UI style. */
    async resolvePlanBindings(input, options) {
      // Identity capture only; trusted locked dialogue determines voice use during preparation.
      const result = await inspect(input, options, true);
      result.check();
      requireReady(result.inspection);
      return { providerBinding: result.providerBinding, roleBindings: result.roleBindings };
    }
  });
}
