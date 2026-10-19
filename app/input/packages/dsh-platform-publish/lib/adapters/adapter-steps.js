// Round 8 (B2, PB-09): adapter step facts.
//
// The Host-side publish state machine (PB-09, chat A) persists the furthest
// step each platform reached for one publish task. Every adapter reports a
// step through ONE optional hook in the operation input:
//
//   input.onStep(Object.freeze({ schema_version: 'huizuo-adapter-step.v1',
//     platform, step, at: <ISO>, intent_id, upload_ref }))
//
// The hook is awaited. A missing or non-function onStep is ignored (today's
// behaviour). The function itself never enters a receipt, evidence or JSON:
// only the frozen event above is handed to it.
//
// Two kinds of step:
//   - claims (FILE_SELECTED, SUBMIT_CLICKED): awaited immediately BEFORE the
//     one file selection / the first submit click is dispatched, inside the
//     transport's pre-mutation callback. If the hook rejects, the mutation is
//     not performed and the operation fails DEFINITIVE_NOT_APPLIED with code
//     ADAPTER_STEP_HOOK_FAILED. Once the hook resolved, the claim stands even
//     if the transport then refuses to dispatch (binding drift): the Host
//     treats the step as reached (read only afterwards).
//   - facts (UPLOADED, COVERS_APPLIED, FORM_FILLED): awaited right after the
//     adapter confirmed them. If the hook rejects, the operation stops there
//     and fails UNCERTAIN with code ADAPTER_STEP_HOOK_FAILED (a file was
//     already selected on the page); nothing is retried.
//
// Steps are monotonic for the Host: an operation that continues an earlier
// one (completeBoundCompose) may report a step again; the Host keeps the
// furthest. FILE_SELECTED is only ever reported by a fresh upload.
import { AdapterOperationError } from "../executor.js";

export const ADAPTER_STEP_SCHEMA = "huizuo-adapter-step.v1";
export const ADAPTER_STEPS = Object.freeze(["FILE_SELECTED", "UPLOADED", "COVERS_APPLIED", "FORM_FILLED", "SUBMIT_CLICKED"]);
export const ADAPTER_CLAIM_STEPS = Object.freeze(["FILE_SELECTED", "SUBMIT_CLICKED"]);
export const ADAPTER_STEP_HOOK_FAILED = "ADAPTER_STEP_HOOK_FAILED";
const PLATFORMS = new Set(["douyin", "kuaishou", "wechat_channels"]);

function safeRef(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512 ? value : null;
}

/** The step hook carried by an operation input, or null (absent / not a function). */
export function adapterStepHook(input) {
  let hook;
  try { hook = input && typeof input === "object" ? input.onStep : undefined; } catch { return null; }
  return typeof hook === "function" ? hook : null;
}

/**
 * Report one step through input.onStep (awaited). Returns the frozen event, or
 * null when the input carries no hook. Throws AdapterOperationError
 * ADAPTER_STEP_HOOK_FAILED when the hook rejects: DEFINITIVE_NOT_APPLIED for a
 * claim (the caller must not perform the guarded mutation), UNCERTAIN for a fact.
 */
export const ADAPTER_STEP_HOOK_TIMEOUT_MS = 10_000;

export async function emitAdapterStep(input, platform, step) {
  if (!ADAPTER_STEPS.includes(step)) throw new TypeError(`unknown adapter step ${String(step)}`);
  if (!PLATFORMS.has(platform)) throw new TypeError(`unknown adapter step platform ${String(platform)}`);
  const hook = adapterStepHook(input);
  if (hook === null) return null;
  const event = Object.freeze({
    schema_version: ADAPTER_STEP_SCHEMA,
    platform,
    step,
    at: new Date().toISOString(),
    intent_id: safeRef(input.intentId),
    upload_ref: safeRef(input.uploadRef),
  });
  let timer;
  try {
    // Review fix: bounded. A Host write that hangs must not park the transport inside the
    // mutation boundary; for a claim, a timeout means the action is not performed.
    await Promise.race([Promise.resolve().then(() => hook.call(undefined, event)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`step hook did not finish within ${ADAPTER_STEP_HOOK_TIMEOUT_MS} ms`)), ADAPTER_STEP_HOOK_TIMEOUT_MS); })]);
  } catch (cause) {
    const claim = ADAPTER_CLAIM_STEPS.includes(step);
    const error = new AdapterOperationError(
      `${platform} ${step} step hook failed${claim ? "; the guarded action was not performed" : "; stopped without retry"}: ${String(cause?.message ?? cause).slice(0, 200)}`,
      { code: ADAPTER_STEP_HOOK_FAILED, outcome: claim ? "DEFINITIVE_NOT_APPLIED" : "UNCERTAIN" });
    error.step = step;
    Object.defineProperty(error, "cause", { value: cause, enumerable: false, configurable: true });
    throw error;
  } finally { clearTimeout(timer); }
  return event;
}

export function isAdapterStepHookFailure(error) {
  return error instanceof AdapterOperationError && error.code === ADAPTER_STEP_HOOK_FAILED;
}
