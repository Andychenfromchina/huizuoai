import { invokePinnedMediaHelper } from "./local-edit-fixed-binary-binding.js";
import { runOwnedProcess, assertNotCancelled, LocalEditFixedProcessError } from "./local-edit-process-lifecycle.js";
export { LocalEditFixedProcessError } from "./local-edit-process-lifecycle.js";
const fail = (code, message) => { throw new LocalEditFixedProcessError(code, message); };

export const LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_DEPENDENCY = Object.freeze({
  executable: "@baishang-ai/dsh-media-runtime-darwin-arm64/bin/baishang-media-helper",
  target: "darwin-arm64",
  operation: "rewind-fd3",
  primitive: "lseek(HELD_MEDIA_FD,0,SEEK_SET)",
  helper_sha256_source: "RESOLVED_RUNTIME_MANIFEST_VERIFIED_BEFORE_EACH_INVOCATION",
  timeout_ms: 5_000,
  status: "EMBEDDED_NATIVE_HELPER_CANDIDATE_NOT_PRODUCTION_ACCEPTED",
});

async function rewindHeldMediaFd(mediaFd, label, signal) {
  const result = await invokePinnedMediaHelper({ operation: "rewind-fd3", fds: [mediaFd], signal });
  if (result.error !== undefined || result.status !== 0) {
    fail(
      "LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_FAILED",
      `${label} held media FD rewind failed: ${result.error?.message ?? result.stderr?.trim() ?? result.status}`,
    );
  }
}

/** Fixed executable/argv/held FD checks stay at the original internal boundary. */
export async function runFixedProcess({ executable, args, mediaFd, timeoutMs, stdoutLimit, label, signal }) {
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
  assertNotCancelled(signal);
  let result, problem;
  try {
    await rewindHeldMediaFd(mediaFd, `${label} START`, signal);
    assertNotCancelled(signal);
    result = await runOwnedProcess({ executable, args, fds: [mediaFd], timeoutMs, stdoutLimit, label, signal });
  } catch (error) { problem = error; }
  // END rewind is cleanup: it must finish even after the caller cancels.
  // Never touch a held FD if process termination could not be confirmed.
  if (problem?.code !== "LOCAL_EDIT_FIXED_MEDIA_PROCESS_KILL_FAILED") {
    try { await rewindHeldMediaFd(mediaFd, `${label} END`); }
    catch (error) { problem = error; }
  }
  if (problem) throw problem;
  assertNotCancelled(signal);
  return result;
}
