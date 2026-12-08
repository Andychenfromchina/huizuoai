import { normalize_audio_clock_clm } from './local-audio-clock.js';
import { localH264, boundMedia } from './local-h264.js';
import { spawn } from 'node:child_process';
import { commandDirectory, selectedOutputRoot, assertUserPath } from './policy.js';
import { createHostRuns } from './host-runs.js';
import { commandEnvironment } from './exec-env.js';

const OUTPUT_LIMIT = 64 * 1024;
// AG-04 / phase 3: the command environment ($BAISHANG_*, including the App's Node) is built in exec-env.js.
const cleanEnvironment = (tempRoot, workspace) => commandEnvironment(tempRoot, workspace);

export async function localExec(policy, args, signal, confirmClock) {
  if (args && Object.hasOwn(args, 'normalize_audio_clock_clm')) return normalize_audio_clock_clm(policy, args, signal, confirmClock);
  if (args && Object.hasOwn(args, 'source_hash')) {
    const input = args.source_hash;
    if (Object.keys(args).length !== 1 || !input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).length !== 1 || typeof input.path !== 'string') throw Error('EMPLOYEE_LOCAL_EXEC_INVALID_ARGUMENTS');
    signal?.throwIfAborted();
    const path = assertUserPath(policy, input.path);
    const pin = await boundMedia(path, Number.MAX_SAFE_INTEGER, signal);
    signal?.throwIfAborted();
    if (assertUserPath(policy, input.path) !== path) throw Error('EMPLOYEE_H264_FILE_DRIFT');
    return { schema_version: 'baishang-local-exec.v1', status: 'COMPLETED', exit_code: 0,
      stdout: `${pin.sha256}  ${path}\n`, stderr: '', truncated: false,
      confinement: 'MACOS_NATIVE_PERMISSIONS', platform_verification: 'NOT_RUN' };
  }
  if (args && Object.hasOwn(args, 'local_edit')) {
    if (signal?.aborted) throw Error('EMPLOYEE_LOCAL_EXEC_ABORTED_BEFORE_START');
    return localH264(policy, args, signal);
  }
  if (!args || Object.keys(args).some(k => !['command', 'workdir', 'timeoutMs', 'outputDirectory'].includes(k))
    || typeof args.command !== 'string' || args.command.trim().length === 0
    || args.command.length > 64 * 1024 || args.command.includes('\0')) {
    throw Error('EMPLOYEE_LOCAL_EXEC_INVALID_ARGUMENTS');
  }
  const timeoutMs = args.timeoutMs ?? 120000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 900000) {
    throw Error('EMPLOYEE_LOCAL_EXEC_INVALID_TIMEOUT');
  }
  const workdir = commandDirectory(policy, args.workdir);
  if (signal?.aborted) throw Error('EMPLOYEE_LOCAL_EXEC_ABORTED_BEFORE_START');
  const outputRoot = selectedOutputRoot(policy, args.outputDirectory);
  const runs = args.outputDirectory === undefined ? createHostRuns(outputRoot) : null;
  const tempRoot = runs ? runs.allocate() : outputRoot;
  let child;
  return new Promise((resolve, reject) => {
      child = spawn('/bin/bash', ['--noprofile', '--norc', '-c', args.command], {
        cwd: workdir, env: cleanEnvironment(tempRoot, policy.workspace), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '', truncated = false, timedOut = false, cancelled = false;
      let cleanupStatus = 'OWNED_GROUP_STOPPED', closeTimer;
      const capture = stream => chunk => {
        const text = chunk.toString();
        if (stream === 'stdout') { stdout += text; if (stdout.length > OUTPUT_LIMIT) { stdout = stdout.slice(-OUTPUT_LIMIT); truncated = true; } }
        else { stderr += text; if (stderr.length > OUTPUT_LIMIT) { stderr = stderr.slice(-OUTPUT_LIMIT); truncated = true; } }
      };
      child.stdout.on('data', capture('stdout')); child.stderr.on('data', capture('stderr'));
      const stopOwnedGroup = () => {
        if (!child.pid) return;
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
          // Event callbacks must never turn a cleanup failure into a Host crash.
          if (error.code !== 'ESRCH') cleanupStatus = 'UNKNOWN';
        }
        closeTimer ??= setTimeout(() => {
          cleanupStatus = 'UNKNOWN';
          child.stdout.destroy(); child.stderr.destroy();
        }, 1000);
      };
      const abort = () => { cancelled = true; stopOwnedGroup(); };
      const timer = setTimeout(() => { timedOut = true; stopOwnedGroup(); }, timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      child.once('error', error => { clearTimeout(timer); clearTimeout(closeTimer); signal?.removeEventListener('abort', abort); reject(error); });
      // Stop remaining owned pipeline children before waiting for pipe closure.
      child.once('exit', stopOwnedGroup);
      child.once('close', (exitCode, exitSignal) => {
        clearTimeout(timer); clearTimeout(closeTimer); signal?.removeEventListener('abort', abort);
        if (cleanupStatus === 'OWNED_GROUP_STOPPED') {
          try {
            // Default runs retain their completion marker; explicit output directories are ordinary user paths.
            runs?.finish(tempRoot);
          } catch { cleanupStatus = 'UNKNOWN'; }
        }
        resolve({ schema_version: 'baishang-local-exec.v1', status: cancelled ? 'CANCELLED' : timedOut ? 'TIMED_OUT' : exitCode === 0 ? 'COMPLETED' : 'FAILED',
          exit_code: exitCode, signal: exitSignal, stdout, stderr, truncated,
          cleanup_status: cleanupStatus,
          output_root: tempRoot,
          confinement: 'MACOS_NATIVE_PERMISSIONS', retry_unconfined: false,
          maintenance_authority: 'NONE', local_effect: 'NOT_ROLLED_BACK', platform_verification: 'NOT_RUN' });
      });
  });
}
