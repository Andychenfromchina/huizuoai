import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const MAX_STDERR_BYTES = 1024 * 1024;
const FIXED_ENV = Object.freeze({
  PATH: "/usr/bin:/bin",
  LANG: "C",
  LC_ALL: "C",
  AV_LOG_FORCE_NOCOLOR: "1",
});
const FD_REWIND_HELPER = "import os\nimport sys\nstatus = os.lseek(3, 0, os.SEEK_SET)\nraise SystemExit(0 if status == 0 else 1)\n";

export const LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_DEPENDENCY = Object.freeze({
  executable: "/usr/bin/python3",
  observed_executable_sha256: "b8763cf250e607a778bb4603cecb5b90338814d0a3dfcba0d57b1de242f610e9",
  observed_version: "Python 3.9.6",
  observed_os_build: "25G83",
  isolation_flag: "-I",
  operation: "os.lseek(HELD_MEDIA_FD,0,SEEK_SET)",
  helper_sha256: createHash("sha256").update(FD_REWIND_HELPER).digest("hex"),
  timeout_ms: 5_000,
  status: "APPLE_SEALED_SYSTEM_VOLUME_TCB_UNVERIFIED_FOR_PRODUCTION",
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
    throw error;
  }
}

function rewindHeldMediaFd(mediaFd, label) {
  const result = spawnSync(
    LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_DEPENDENCY.executable,
    [LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_DEPENDENCY.isolation_flag, "-c", FD_REWIND_HELPER],
    {
      cwd: "/",
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
      timeout: LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_DEPENDENCY.timeout_ms,
      maxBuffer: 64 * 1024,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe", mediaFd],
    },
  );
  if (result.error !== undefined || result.status !== 0) {
    fail(
      "LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_FAILED",
      `${label} held media FD rewind failed: ${result.error?.message ?? result.stderr?.trim() ?? result.status}`,
    );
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

/** Internal runner: not exported by package.json and never receives Host caller argv. */
export async function runFixedProcess({ executable, args, mediaFd, timeoutMs, stdoutLimit, label }) {
  if (
    typeof executable !== "string"
    || executable.length < 1
    || !Array.isArray(args)
    || args.some((value) => typeof value !== "string" || value.includes("\0"))
    || !Number.isSafeInteger(mediaFd)
    || mediaFd < 0
    || !Number.isSafeInteger(timeoutMs)
    || timeoutMs < 1
    || !Number.isSafeInteger(stdoutLimit)
    || stdoutLimit < 1
    || typeof label !== "string"
    || label.length < 1
  ) {
    fail("LOCAL_EDIT_FIXED_MEDIA_INTERNAL_ERROR", "fixed process invocation is invalid");
  }
  rewindHeldMediaFd(mediaFd, `${label} START`);
  let child;
  try {
    child = spawn(executable, args, {
      cwd: "/",
      env: FIXED_ENV,
      stdio: ["ignore", "pipe", "pipe", mediaFd],
      windowsHide: true,
      detached: true,
    });
  } catch (error) {
    rewindHeldMediaFd(mediaFd, `${label} synchronous-start-error END`);
    fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_START_FAILED", `${label} failed to start: ${error.message}`);
  }
  const stdout = { size: 0, chunks: [], overflow: false, error: undefined };
  const stderr = { size: 0, chunks: [], overflow: false, error: undefined };
  const processState = {
    terminationReason: undefined,
    termSent: false,
    killSent: false,
    killTimer: undefined,
    killPromise: undefined,
    resolveKill: undefined,
    killError: undefined,
  };
  collectStream(child.stdout, stdoutLimit, `${label} stdout`, stdout, child, processState);
  collectStream(child.stderr, MAX_STDERR_BYTES, `${label} stderr`, stderr, child, processState);
  const timer = setTimeout(() => terminateProcessGroup(child, processState, "TIMEOUT"), timeoutMs);
  const result = await new Promise((resolveProcess) => {
    let resolved = false;
    const finish = (value) => {
      if (resolved) return;
      resolved = true;
      resolveProcess(value);
    };
    child.once("error", (error) => finish({ code: null, signal: null, startError: error }));
    child.once("close", (code, signal) => finish({ code, signal, startError: undefined }));
  });
  clearTimeout(timer);
  if (result.startError !== undefined) {
    if (processState.killTimer !== undefined) clearTimeout(processState.killTimer);
    rewindHeldMediaFd(mediaFd, `${label} start-error END`);
    fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_START_FAILED", `${label} failed to start: ${result.startError.message}`);
  }
  if (processState.killPromise !== undefined) {
    if (!processGroupExists(child.pid) && processState.killTimer !== undefined) {
      clearTimeout(processState.killTimer);
      processState.killTimer = undefined;
      processState.resolveKill?.();
      processState.resolveKill = undefined;
    }
    await processState.killPromise;
    await assertTerminatedProcessGroupGone(child.pid, label);
  }
  rewindHeldMediaFd(mediaFd, `${label} END`);
  if (processState.killError !== undefined) {
    fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_KILL_FAILED", `${label} process-group termination failed`);
  }
  if (processState.terminationReason === "TIMEOUT") {
    fail("LOCAL_EDIT_FIXED_MEDIA_TIMEOUT", `${label} exceeded the fixed worker timeout and was reaped`);
  }
  if (stdout.overflow || stderr.overflow) {
    fail("LOCAL_EDIT_FIXED_MEDIA_OUTPUT_LIMIT", `${label} exceeded a fixed output byte limit and was reaped`);
  }
  if (stdout.error || stderr.error) {
    fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_FAILED", stdout.error?.message ?? stderr.error.message);
  }
  const stderrBytes = Buffer.concat(stderr.chunks);
  if (result.code !== 0 || result.signal !== null) {
    const detail = stderrBytes.toString("utf8").slice(0, 2_048).replace(/[\r\n]+/gu, " ");
    fail("LOCAL_EDIT_FIXED_MEDIA_PROCESS_FAILED", `${label} failed (${result.code ?? result.signal}): ${detail}`);
  }
  return Object.freeze({ stdout: Buffer.concat(stdout.chunks), stderr: stderrBytes });
}
