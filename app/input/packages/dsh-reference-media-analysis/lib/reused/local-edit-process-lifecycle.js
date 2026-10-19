import { spawn } from "node:child_process";

const MAX_STDERR_BYTES = 1024 * 1024;
const FIXED_ENV = Object.freeze({
  PATH: "",
  LANG: "C",
  LC_ALL: "C",
  AV_LOG_FORCE_NOCOLOR: "1",
});

export class LocalEditFixedProcessError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditFixedProcessError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditFixedProcessError(code, message);
}

function terminateProcessGroup(child, state, reason) {
  if (state.terminationReason !== undefined) return;
  state.terminationReason = reason;
  if (!Number.isSafeInteger(child.pid) || child.pid < 1) return;
  try {
    process.kill(-child.pid, "SIGTERM");
    state.termSent = true;
  } catch (error) {
    if (error?.code !== "ESRCH") state.killError = error;
  }
  if (state.killPromise === undefined) {
    state.killPromise = new Promise((resolveKill) => {
      state.resolveKill = resolveKill;
      state.killTimer = setTimeout(() => {
        state.killTimer = undefined;
        try {
          if (processGroupExists(child.pid)) {
            process.kill(-child.pid, "SIGKILL");
            state.killSent = true;
          }
        } catch (error) {
          if (error?.code !== "ESRCH") state.killError = error;
        }
        state.resolveKill = undefined;
        resolveKill();
      }, 250);
    });
  }
}

function processGroupExists(processGroupId) {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    if (error?.code === "EPERM") return true;
    fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_KILL_FAILED", "owned process-group state could not be queried");
  }
}

async function assertTerminatedProcessGroupGone(processGroupId, label) {
  const deadline = Date.now() + 1_000;
  while (processGroupExists(processGroupId)) {
    if (Date.now() >= deadline) {
      try {
        process.kill(-processGroupId, "SIGKILL");
      } catch (error) {
        if (error?.code !== "ESRCH") throw error;
      }
      if (processGroupExists(processGroupId)) {
        fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_KILL_FAILED", `${label} process group remained after SIGKILL`);
      }
      return;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
}

function collectStream(stream, limit, label, state, child, processState) {
  stream.on("data", (chunk) => {
    state.size += chunk.length;
    if (state.size > limit) {
      state.overflow = true;
      terminateProcessGroup(child, processState, "OUTPUT_LIMIT");
      return;
    }
    state.chunks.push(Buffer.from(chunk));
  });
  stream.on("error", (error) => {
    state.error = new Error(`${label} stream failed: ${error.message}`);
    terminateProcessGroup(child, processState, "STREAM_ERROR");
  });
}

// Standard AbortSignal is supplied by the owning tool, never by model arguments.
export function assertNotCancelled(signal) {
  if (signal?.aborted) fail("LOCAL_EDIT_FIXED_MEDIA_CANCELLED", "owned media operation was cancelled");
}

/** Internal bounded spawn shared by the fixed media runner and fixed native helper. */
export async function runOwnedProcess({ executable, args, fds = [], timeoutMs, stdoutLimit, label, signal, stderrLimit = MAX_STDERR_BYTES }) {
  if (signal !== undefined && !(signal instanceof AbortSignal)) fail("LOCAL_EDIT_FIXED_MEDIA_INTERNAL_ERROR", "signal must be a platform AbortSignal");
  assertNotCancelled(signal);
  let child;
  try {
    child = spawn(executable, args, {
      cwd: "/", env: FIXED_ENV, stdio: ["ignore", "pipe", "pipe", ...fds],
      windowsHide: true, detached: true,
    });
  } catch (error) {
    fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_START_FAILED", `${label} failed to start: ${error.message}`);
  }
  const stdout = { size: 0, chunks: [], overflow: false, error: undefined };
  const stderr = { size: 0, chunks: [], overflow: false, error: undefined };
  const processState = {};
  collectStream(child.stdout, stdoutLimit, `${label} stdout`, stdout, child, processState);
  collectStream(child.stderr, stderrLimit, `${label} stderr`, stderr, child, processState);
  // An error event does not prove a spawned child has closed its stdio or exited.
  const closed = new Promise(resolveClose => {
    let startError;
    child.once("error", error => { startError = error; });
    child.once("close", (code, exitSignal) => resolveClose({ code, signal: exitSignal, startError }));
  });
  const cancel = () => terminateProcessGroup(child, processState, "CANCELLED");
  const timer = setTimeout(() => terminateProcessGroup(child, processState, "TIMEOUT"), timeoutMs);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel(); // Covers cancellation during synchronous spawn/setup.
  let result;
  try { result = await closed; }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
  if (processState.killPromise === undefined && Number.isSafeInteger(child.pid) && child.pid > 0 && processGroupExists(child.pid)) {
    terminateProcessGroup(child, processState, "REMAINING_PROCESS_GROUP");
  }
  if (processState.killPromise !== undefined) {
    await processState.killPromise;
    try { await assertTerminatedProcessGroupGone(child.pid, label); }
    catch { fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_KILL_FAILED", `${label} process-group termination could not be confirmed`); }
  }
  if (processState.killError !== undefined) fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_KILL_FAILED", `${label} process-group termination failed`);
  if (result.startError !== undefined) fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_START_FAILED", `${label} failed to start: ${result.startError.message}`);
  if (processState.terminationReason === "TIMEOUT") fail("LOCAL_EDIT_FIXED_MEDIA_TIMEOUT", `${label} exceeded the fixed worker timeout and was reaped`);
  if (processState.terminationReason === "CANCELLED" || signal?.aborted) fail("LOCAL_EDIT_FIXED_MEDIA_CANCELLED", `${label} was cancelled and its process group was reaped`);
  if (processState.terminationReason === "REMAINING_PROCESS_GROUP") fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_FAILED", `${label} left a process group requiring termination`);
  if (stdout.overflow || stderr.overflow) fail("LOCAL_EDIT_FIXED_MEDIA_OUTPUT_LIMIT", `${label} exceeded a fixed output byte limit and was reaped`);
  if (stdout.error || stderr.error) fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_FAILED", stdout.error?.message ?? stderr.error.message);
  const stderrBytes = Buffer.concat(stderr.chunks);
  if (result.code !== 0 || result.signal !== null) {
    const detail = stderrBytes.toString("utf8").slice(0, 2_048).replace(/[\r\n]+/gu, " ");
    fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_FAILED", `${label} failed (${result.code ?? result.signal}): ${detail}`);
  }
  return Object.freeze({ stdout: Buffer.concat(stdout.chunks), stderr: stderrBytes });
}
