import { localH264 } from './local-h264.js';
import { spawn, spawnSync } from 'node:child_process';
import { commandDirectory, seatbeltProfile } from './policy.js';
import { createHostRuns } from './host-runs.js';

const SANDBOX = '/usr/bin/sandbox-exec';
const OUTPUT_LIMIT = 64 * 1024;
const cleanEnvironment = tempRoot => ({
  PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
  LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TMPDIR: tempRoot,
  PYTHONDONTWRITEBYTECODE: '1',
  BAISHANG_OUTPUT_DIR: tempRoot,
});

export function assertConfinement(policy) {
  if (process.platform !== 'darwin') throw Error('EMPLOYEE_CONFINEMENT_UNAVAILABLE');
  const probe = spawnSync(SANDBOX, ['-p', seatbeltProfile(policy, '/dev/null'), '/usr/bin/true'], {
    env: cleanEnvironment('/private/tmp'), encoding: 'utf8', timeout: 5000,
  });
  if (probe.status !== 0 || probe.error) throw Error('EMPLOYEE_CONFINEMENT_UNAVAILABLE');
}

export async function localExec(policy, args, signal) {
  if (args && Object.hasOwn(args, 'local_edit')) {
    if (signal?.aborted) throw Error('EMPLOYEE_LOCAL_EXEC_ABORTED_BEFORE_START');
    assertConfinement(policy);
    return localH264(policy, args, signal);
  }
  if (!args || Object.keys(args).some(k => !['command', 'workdir', 'timeoutMs'].includes(k))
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
  assertConfinement(policy); // Never fall back to unrestricted Bash, even in Full access.
  const runs = createHostRuns(policy.outputRoot);
  const tempRoot = runs.allocate();
  let child;
  return new Promise((resolve, reject) => {
      child = spawn(SANDBOX, ['-p', seatbeltProfile(policy, tempRoot), '/bin/bash', '--noprofile', '--norc', '-c', args.command], {
        cwd: workdir, env: cleanEnvironment(tempRoot), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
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
            // A sibling sidecar is Host-owned: the confined worker cannot write its parent.
            runs.finish(tempRoot);
          } catch { cleanupStatus = 'UNKNOWN'; }
        }
        resolve({ schema_version: 'baishang-local-exec.v1', status: cancelled ? 'CANCELLED' : timedOut ? 'TIMED_OUT' : exitCode === 0 ? 'COMPLETED' : 'FAILED',
          exit_code: exitCode, signal: exitSignal, stdout, stderr, truncated,
          cleanup_status: cleanupStatus,
          output_root: tempRoot,
          confinement: 'MACOS_SEATBELT_ALWAYS_ON', retry_unconfined: false,
          maintenance_authority: 'NONE', local_effect: 'NOT_ROLLED_BACK', platform_verification: 'NOT_RUN' });
      });
  });
}
