/** Local ASR preparation, before the existing immutable render request is frozen.
 * Host supplies every executable/runtime pin and the task-current callback.
 * No card creation, cloud fallback, automatic retry, or media renderer mutation.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, realpath, readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

const sha = value => createHash('sha256').update(value).digest('hex');
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const fail = code => { throw Object.assign(new Error(code), { code }); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const HEX = /^[a-f0-9]{64}$/;
const NORMALIZE_FAILURES = new Set(['ASR_RESULT_INVALID', 'ASR_RESULT_TEXT_INVALID',
  'ASR_WORD_TIMESTAMPS_MISSING', 'ASR_TIMESTAMPS_INVALID', 'ASR_WORD_TIMESTAMPS_INVALID',
  'ASR_WORD_PROBABILITY_INVALID', 'ASR_TIMING_GROUPS_CONFLICT', 'ASR_WINDOW_TIMESTAMP_OUT_OF_RANGE']);
const NORMALIZATION_REVISION = 'WHISPER_SHARED_BOUNDARY_V2';
const DIAGNOSTIC_CONSTRAINTS = new Set(['object required', 'str required', 'list required',
  'no control characters', 'nonempty text requires timed words', 'finite number required; boolean excluded',
  'start >= 0', 'end >= start', 'end > start', 'segment start >= previous segment end minus 1e-8',
  'nonblank string, at most 4096 characters, no control characters',
  'word start >= previous word end minus 1e-8', 'finite number in [0, 1]; boolean excluded',
  'zero-duration words require an adjacent positive interval with an exact shared boundary in the same segment',
  'grouped word at most 4096 characters', 'existing timing_groups must not be overwritten']);

function safeDiagnostic(value, code) {
  const keys = (object, expected) => object && typeof object === 'object' && !Array.isArray(object) &&
    Object.keys(object).sort().join(',') === expected;
  if (!keys(value, 'actual,constraint,field,indexSpace,reason,schemaVersion,segmentIndex,stage,wordIndex') ||
      value.schemaVersion !== 1 || value.reason !== code || !NORMALIZE_FAILURES.has(code) ||
      !['TRANSCRIPT_VALIDATING', 'TIMESTAMP_NORMALIZATION'].includes(value.stage) ||
      value.indexSpace !== 'ORIGINAL_ASR_SEGMENT_WORDS' ||
      !['result', 'text', 'segments', 'segment', 'words', 'word', 'start', 'end', 'probability', 'timing_groups'].includes(value.field) ||
      ![value.segmentIndex, value.wordIndex].every(index => index === null || Number.isSafeInteger(index) && index >= 0)) return;
  const actual = value.actual;
  const safeActual = actual === null || typeof actual === 'boolean' ||
    typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual) <= 1e100 ||
    keys(actual, 'finite,type') && actual.type === 'number' && typeof actual.finite === 'boolean' ||
    keys(actual, 'length,type') && ['string', 'array', 'object'].includes(actual.type) &&
      Number.isSafeInteger(actual.length) && actual.length >= 0 ||
    keys(actual, 'type') && actual.type === 'unsupported';
  if (!safeActual || typeof value.constraint !== 'string' || value.constraint.length > 192) return;
  const window = /^end <= sampled window duration ([0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?) seconds$/.exec(value.constraint);
  if (!DIAGNOSTIC_CONSTRAINTS.has(value.constraint) &&
      !(window && Number.isFinite(Number(window[1])) && Number(window[1]) <= 1e100)) return;
  return structuredClone(value);
}


function sandboxFor(root) {
  return `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath ${JSON.stringify(root)}))(allow file-write* (literal "/dev/null"))`;
}

function workerArgs(runtime, pins, root, request) {
  return ['-I', '-S', '-B', '-X',
    `pycache_prefix=${path.join(runtime.vendor.path, '.no-bytecode')}`, pins.worker.path,
    '--runtime-manifest', pins.runtimeManifest.path, '--runtime-manifest-sha256', pins.runtimeManifest.sha256,
    '--entry-sha256', pins.producer.sha256, '--request', request.path, '--request-sha256', request.sha256];
}

function processOrigin(receipt, runtime, pins, root, request) {
  const args = workerArgs(runtime, pins, root, request);
  const origin = receipt?.executable === runtime.python.path && same(receipt.args, args)
    || receipt?.executable === '/usr/bin/sandbox-exec' && same(receipt.args, ['-p', sandboxFor(root), runtime.python.path, ...args]);
  return origin && receipt?.spawned === true && receipt.cwd === root &&
    typeof receipt.startedAt === 'string' && typeof receipt.finishedAt === 'string' &&
    Number.isFinite(Date.parse(receipt.startedAt)) && Number.isFinite(Date.parse(receipt.finishedAt)) &&
    Date.parse(receipt.finishedAt) >= Date.parse(receipt.startedAt);
}

function pinShape(ref) {
  return ref && typeof ref.path === 'string' && path.isAbsolute(ref.path) && path.resolve(ref.path) === ref.path &&
    HEX.test(ref.sha256) && (ref.bytes === undefined || Number.isSafeInteger(ref.bytes) && ref.bytes >= 0);
}

export async function pinFile(file) {
  if (!path.isAbsolute(file) || await realpath(file) !== file) fail('ASR_PATH_NOT_CANONICAL');
  const before = await lstat(file);
  if (!before.isFile()) fail('ASR_REGULAR_FILE_REQUIRED');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const after = await lstat(file);
  if (before.ino !== after.ino || before.dev !== after.dev || before.size !== after.size || before.mtimeMs !== after.mtimeMs) fail('ASR_RESOURCE_CHANGED');
  return { path: file, sha256: hash.digest('hex'), bytes: after.size };
}

async function verify(ref) {
  if (!ref || !HEX.test(ref.sha256)) fail('ASR_INVALID_PIN');
  const actual = await pinFile(ref.path);
  if (actual.sha256 !== ref.sha256 || ref.bytes !== undefined && actual.bytes !== ref.bytes) fail('ASR_RESOURCE_CHANGED');
  return actual;
}

async function pinnedJson(ref, limit = 16 * 1024 * 1024) {
  const actual = await verify(ref);
  if (actual.bytes > limit) fail('ASR_JSON_LIMIT');
  const bytes = await readFile(ref.path);
  if (sha(bytes) !== ref.sha256) fail('ASR_RESOURCE_CHANGED');
  return JSON.parse(bytes.toString('utf8'));
}

async function directory(dir) {
  if (!path.isAbsolute(dir) || await realpath(dir) !== dir || !(await lstat(dir)).isDirectory()) fail('ASR_OUTPUT_ROOT_INVALID');
}

async function runtimeView(runtime, manifestPath, installedManifestPath = manifestPath) {
  if (runtime.schema !== 'huizuo-asr-runtime.v2') return runtime;
  const root = path.dirname(manifestPath), view = structuredClone(runtime);
  for (const [section, fields] of [['python', ['path', 'prefix']], ['vendor', ['path']], ['model', ['path']]]) {
    if (!view[section] || typeof view[section] !== 'object' || Array.isArray(view[section])) fail('INSTALLED_ASR_DEPENDENCY_UNBOUND');
    for (const field of fields) {
      const relative = view[section][field];
      if (typeof relative !== 'string' || !relative || relative.startsWith('/') || relative.includes('\\') || relative.includes('\0')
          || relative.split('/').some(part => !part || part === '.' || part === '..')) fail('ASR_RUNTIME_FILE_INVALID');
      const installedRoot = path.dirname(installedManifestPath), resolved = path.join(installedRoot, relative);
      if (!resolved.startsWith(installedRoot + path.sep) || await realpath(resolved) !== resolved) fail('ASR_RUNTIME_ROOT_INVALID');
      const info = await lstat(resolved), isDirectory = field === 'prefix' || section === 'vendor';
      if (isDirectory ? !info.isDirectory() : !info.isFile()) fail('ASR_RUNTIME_ROOT_INVALID');
      view[section][field] = path.join(root, relative);
    }
  }
  return view;
}

async function failureRecord(root, requestSha256, receipt) {
  let failure;
  let filePresent = false;
  try {
    failure = await pinnedJson(await pinFile(path.join(root, 'asr-failure.json')), 65536);
    filePresent = true;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!failure) {
    // Runtime validation can fail before the producer/atomic writer is loaded.
    const last = (receipt?.stderr || '').trim().split('\n').at(-1);
    try { failure = JSON.parse(last); } catch {}
  }
  if (failure?.schemaVersion === 1 && failure.status === 'FAILED' && failure.requestSha256 === requestSha256 &&
      /^[A-Z][A-Z0-9_]{1,100}$/.test(failure.code)) return { code: failure.code, receiptOnly: !filePresent,
        diagnostic: filePresent ? safeDiagnostic(failure.diagnostic, failure.code) : undefined };
  if (filePresent || failure?.schemaVersion === 1 && failure.status === 'FAILED') fail('ASR_FAILURE_BINDING_MISMATCH');
  return null;
}

export function asrProcessingBudget(request, timeoutMs, progressTimeoutMs=600000) {
  // Pinned input is decoded16kHz monoPCM16. Bytes give a conservative time upper bound including its WAV header.
  const seconds=request.endSeconds===null||request.endSeconds===undefined ? request.input.bytes/32000 : request.endSeconds-request.startSeconds;
  if(!Number.isFinite(seconds)||seconds<=0)fail('ASR_TIMEOUT_INVALID');
  const hard=timeoutMs??Math.min(3600000,Math.max(600000,Math.ceil((60+12*seconds)*1000)));
  if(!Number.isSafeInteger(hard)||hard<1||hard>3600000||!Number.isSafeInteger(progressTimeoutMs)||progressTimeoutMs<1||progressTimeoutMs>600000)fail('ASR_TIMEOUT_INVALID');
  return {timeoutMs:hard,progressTimeoutMs:Math.min(hard,progressTimeoutMs)};
}

function runChild(executable, args, cwd, signal, timeoutMs, onLine, progressTimeoutMs=timeoutMs, onStderr) {
  return new Promise(resolve => {
    const startedAt = new Date().toISOString();
    const env = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', TMPDIR: cwd };
    if (signal?.aborted) return resolve({ startedAt, finishedAt: startedAt, exitCode: null, code: 'ASR_CANCELLED', spawned: false });
    const child = spawn(executable, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', lineBuffer = '', size = 0, code = null, closed = false, settled = false, pending = 0, killTimer;
    let exitCode, exitSignal, idleTimer, progressEvents=0, timeoutReason=null;
    const started=performance.now();
    const finish = () => {
      if (!closed || settled || pending && !code) return;
      settled = true;
      clearTimeout(timer); clearTimeout(idleTimer); clearTimeout(killTimer);
      signal?.removeEventListener('abort', abort);
      resolve({ startedAt, finishedAt: new Date().toISOString(), exitCode, exitSignal, code,
        spawned: Boolean(child.pid), executable, args, cwd, env, stdout, stderr,
        budget:{timeoutMs,progressTimeoutMs,progressEvents,timeoutReason,elapsedMs:performance.now()-started} });
    };
    const stop = reason => {
      if (code || settled) return;
      code = reason;
      if (!closed) {
        try { process.kill(-child.pid, 'SIGTERM'); } catch {}
        killTimer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 2000);
      }
      finish();
    };
    const abort = () => stop('ASR_CANCELLED');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(() => {if(!code&&!settled){timeoutReason='HARD_LIMIT';stop('ASR_TIMEOUT');}}, timeoutMs);
    const renew=()=>{clearTimeout(idleTimer);idleTimer=setTimeout(()=>{if(!code&&!settled){timeoutReason='NO_PROGRESS';stop('ASR_TIMEOUT');}},progressTimeoutMs);};
    const progress=()=>{if(!code&&!closed&&!settled){progressEvents++;renew();}};
    renew();
    for (const [stream, name] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']]) {
      stream.on('data', data => {
        size += data.length;
        if (size > 2 * 1024 * 1024) return stop('ASR_PROCESS_OUTPUT_LIMIT');
        if (name === 'stdout') {
          stdout += data.toString('utf8');
          lineBuffer += data.toString('utf8');
          const lines = lineBuffer.split('\n');
          lineBuffer = lines.pop();
          for (const line of lines) {
            try {
              const notification = onLine?.(line,progress);
              if (notification && typeof notification.then === 'function') {
                pending++;
                Promise.resolve(notification).catch(() => stop('ASR_PROGRESS_HANDLER_FAILED')).finally(() => { pending--; finish(); });
              }
            } catch { stop('ASR_PROGRESS_HANDLER_FAILED'); }
          }
        } else {
          stderr += data.toString('utf8');
          try {if(onStderr?.(data.toString('utf8')))progress();}catch {stop('ASR_PROGRESS_HANDLER_FAILED');}
        }
      });
    }
    child.on('error', error => { code = code || (error.code === 'ENOENT' ? 'ASR_EXECUTABLE_MISSING' : 'ASR_CHILD_START_FAILED'); });
    child.on('close', (closedCode, closedSignal) => {
      closed = true;
      exitCode = closedCode; exitSignal = closedSignal;
      clearTimeout(killTimer);
      finish();
    });
  });
}

// File hashes recorded by the original desktop ASR writer. The signed
// replacement changed native file hashes, and an updated worker comment changes the current asset hash.
// A complete historical role set must match one of the two prior releases. Historical binaries never execute.
const sealedArchiveRoles = {
  runtimeManifest: ['packages/dsh-asr-runtime-darwin-arm64/manifest.json',
    '36d7f70c49ac42907c3e0472e5cc95f24993ce799dbed3034dd203099fccf15a','ec6e9a88b4af34511a72a5121fea7213117e72f2f91b073f15c116797ecd39a1'],
  worker: ['preset/skills/video-ip-editing/scripts/transcribe_installed_small.py',
    'b6be629e8cc7f61e8d058a1cd9f42f503d7b11716987af2f506217f8eca110aa','b6be629e8cc7f61e8d058a1cd9f42f503d7b11716987af2f506217f8eca110aa','da0062a43e9289ab1c7a8c42340332fc41227818bf04bbeb38f61dfd6d186bb1'],
  producer: ['preset/skills/video-ip-editing/scripts/transcribe_local_wav.py',
    'a1ad8d2ada1b0d1708b49a818b1aa7a76c36f01df0f84ed2343715d0c1c3391d'],
  ffmpeg: ['packages/dsh-media-runtime-darwin-arm64/bin/ffmpeg',
    '00a5a0329d4e014b403fcaaa7404e48af0bd436e966ba3041a1359a2c21bde04','de8993b506855848eb2fe6fec8cd44171aa7adf89fd0276eec2bbc80b326f244'],
  ffprobe: ['packages/dsh-media-runtime-darwin-arm64/bin/ffprobe',
    '61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8','16b887dfa47e1a6e68fdfc82a338620ee4b96c500ffe24cc5571bb01bc9b241a'],
};

export function matchesSealedAsrRoles(previous, installed, roles) {
  const suffix='/汇作AI.app/Contents/Resources/baishang-entry/app/input/';
  const manifest=installed?.runtimeManifest;
  if(!pinShape(manifest)||!manifest.path.endsWith(suffix+sealedArchiveRoles.runtimeManifest[0]))return false;
  const base=manifest.path.slice(0,-sealedArchiveRoles.runtimeManifest[0].length);
  // Match the archived pins as one release. Mixing unsigned and signed roles is invalid.
  return ['original', 'signed'].some(release => roles.every(role => {
    const [relative, originalHash, signedHash = originalHash, currentHash = signedHash] = sealedArchiveRoles[role];
    const prior = previous?.[role], current = installed[role];
    return pinShape(prior) && pinShape(current) && prior.path === '/Applications' + suffix + relative
      && prior.sha256 === (release === 'original' ? originalHash : signedHash)
      && current.path === base + relative && current.sha256 === currentHash;
  }));
}

export function createLocalAsrAdapter(configuration) {
  // Copy configuration so a caller cannot swap trusted paths during an await.
  const { assertCurrent } = configuration;
  if (typeof assertCurrent !== 'function') fail('ASR_HOST_IDENTITY_GUARD_REQUIRED');
  const config = structuredClone({ runtimeManifest: configuration.runtimeManifest,
    worker: configuration.worker, producer: configuration.producer, runsRoot: configuration.runsRoot });

  async function context(parameters, { historicalRuntime, expectedRequest, expectedResult, parent, query = false, failureOnly = false } = {}) {
    const p = structuredClone(parameters);
    const binding = {};
    for (const key of ['ownerKey', 'sessionId', 'taskId', 'operationId']) {
      const value = p.binding?.[key];
      if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\x00-\x1f]/.test(value)) fail('ASR_TASK_BINDING_REQUIRED');
      binding[key] = value;
    }
    await assertCurrent(binding);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(p.attemptId || '')) fail('ASR_ATTEMPT_ID_INVALID');
    if (p.language !== undefined && (typeof p.language !== 'string' || !/^(auto|[a-z]{2,3})$/.test(p.language))) fail('ASR_LANGUAGE_UNSUPPORTED');
    const start = p.startSeconds ?? 0, end = p.endSeconds ?? null;
    if (!Number.isFinite(start) || start < 0 || end !== null && (!Number.isFinite(end) || end <= start)) fail('ASR_WINDOW_INVALID');
    await directory(config.runsRoot);
    if (historicalRuntime && !query) fail('ASR_HISTORICAL_QUERY_ONLY');
    const pins = structuredClone(historicalRuntime || config);
    if (![pins.runtimeManifest, pins.worker, pins.producer].every(pinShape)) fail('ASR_INVALID_PIN');
    if (failureOnly && (!query || !historicalRuntime || parent)) fail('ASR_HISTORICAL_QUERY_ONLY');
    let runtime;
    const sealedArchive = query && historicalRuntime && !parent && !failureOnly &&
      expectedResult?.status==='TRANSCRIBED_NOT_QC' && expectedResult.processSettled===true && expectedResult.emptyResult===false &&
      matchesSealedAsrRoles(pins,config,['runtimeManifest','worker','producer']);
    if (!failureOnly) {
    const declaredRuntime = await pinnedJson(sealedArchive ? config.runtimeManifest : {...pins.runtimeManifest,path:config.runtimeManifest.path});
    if (!['huizuo-asr-runtime.v1', 'huizuo-asr-runtime.v2'].includes(declaredRuntime.schema) || process.platform !== 'darwin' || declaredRuntime.platform !== process.platform || declaredRuntime.machine !== process.arch) fail('ASR_RUNTIME_PLATFORM_MISMATCH');
    runtime = await runtimeView(declaredRuntime, pins.runtimeManifest.path, config.runtimeManifest.path);
    // Interpreter identity is checked BEFORE executing it, not just by itself.
    if (sealedArchive) {
      await verify(config.worker); await verify(config.producer);
      await verify({...declaredRuntime.model,path:path.resolve(path.dirname(config.runtimeManifest.path),declaredRuntime.model.path)});
    }
    if (!historicalRuntime) { await verify(runtime.python); await verify(pins.worker); await verify(pins.producer); }
    if (path.dirname(pins.worker.path) !== path.dirname(pins.producer.path) || path.basename(pins.producer.path) !== 'transcribe_local_wav.py') fail('ASR_PRODUCER_PATH_INVALID');
    }
    const input = await verify(p.input);
    const operationRoot = path.join(config.runsRoot, sha(JSON.stringify(binding)).slice(0, 32));
    const root = path.join(operationRoot, p.attemptId);
    const request = { schemaVersion: 1, kind: 'local-asr-preparation', binding,
      runtimeSha256: pins.runtimeManifest.sha256, entrySha256: pins.producer.sha256, input, outputRoot: root,
      language: p.language ?? 'auto', startSeconds: start, endSeconds: end };
    if (parent) Object.assign(request, { kind: 'local-asr-reprocess', parent: structuredClone(parent),
      processingRevision: pins.producer.sha256, workerSha256: pins.worker.sha256 });
    const bytes = jsonBytes(request);
    const requestRef = { path: path.join(root, 'request.json'), sha256: sha(bytes), bytes: bytes.length };
    if (expectedRequest) {
      if (!pinShape(expectedRequest) || expectedRequest.path !== requestRef.path || expectedRequest.sha256 !== requestRef.sha256) fail('ASR_REQUEST_BINDING_MISMATCH');
      await pinnedJson(expectedRequest, 65536);
    }
    await assertCurrent(binding);
    return { pins, runtime, binding, attemptId: p.attemptId, root, operationRoot, request, requestRef, bytes, failureOnly, sealedArchive,
      expectedResult: expectedResult === undefined ? undefined : structuredClone(expectedResult) };
  }

  async function verifyParent(parent, c) {
    if (!parent || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(parent.attemptId || '') ||
        parent.attemptId === c.attemptId || Object.keys(parent).sort().join(',') !==
        'attemptId,failure,model,process,producer,rawResult,request,runtimeManifest,worker') fail('ASR_REPROCESS_PARENT_INVALID');
    const root = path.join(c.operationRoot, parent.attemptId);
    await directory(root);
    const refs = { request: 'request.json', process: 'process.json', failure: 'asr-failure.json', rawResult: 'raw-asr.json' };
    for (const [key, name] of Object.entries(refs)) {
      if (!pinShape(parent[key]) || parent[key].path !== path.join(root, name)) fail('ASR_REPROCESS_PARENT_PATH_MISMATCH');
    }
    if (![parent.runtimeManifest, parent.worker, parent.producer, parent.model].every(pinShape) ||
        path.dirname(parent.worker.path) !== path.dirname(parent.producer.path) ||
        path.basename(parent.producer.path) !== 'transcribe_local_wav.py') fail('ASR_REPROCESS_PARENT_INVALID');
    const request = await pinnedJson(parent.request, 65536);
    if (request.schemaVersion !== 1 || request.kind !== 'local-asr-preparation' || request.outputRoot !== root ||
        request.runtimeSha256 !== parent.runtimeManifest.sha256 || request.entrySha256 !== parent.producer.sha256 ||
        !same(request.binding, c.binding) || !same(request.input, c.request.input) ||
        request.language !== c.request.language || request.startSeconds !== c.request.startSeconds ||
        request.endSeconds !== c.request.endSeconds) fail('ASR_REPROCESS_PARENT_BINDING_MISMATCH');
    const manifestPath = parent.runtimeManifest.sha256 === config.runtimeManifest.sha256 ? config.runtimeManifest.path : parent.runtimeManifest.path;
    const manifest = await pinnedJson({...parent.runtimeManifest,path:manifestPath});
    if (!['huizuo-asr-runtime.v1', 'huizuo-asr-runtime.v2'].includes(manifest.schema) ||
        manifest.platform !== process.platform || manifest.machine !== process.arch) fail('ASR_RUNTIME_PLATFORM_MISMATCH');
    const runtime = await runtimeView(manifest, parent.runtimeManifest.path, manifestPath);
    if (!same(runtime.model, parent.model) || runtime.model.sha256 !== c.runtime.model.sha256) fail('ASR_REPROCESS_MODEL_MISMATCH');
    const receipt = await pinnedJson(parent.process);
    // Compare the executable hashes and arguments recorded for the original run.
    // The argument list alone does not identify those executable bytes.
    if (receipt.schemaVersion !== 1 || receipt.kind !== 'local-asr-process' ||
        receipt.attemptId !== parent.attemptId || receipt.requestSha256 !== parent.request.sha256 ||
        !same(receipt.binding, c.binding) || receipt.code != null ||
        !Number.isInteger(receipt.exitCode) || receipt.exitCode < 1 || receipt.exitCode > 255 || receipt.exitSignal != null ||
        !processOrigin(receipt, runtime, parent, root, parent.request)) fail('ASR_REPROCESS_PROCESS_UNCONFIRMED');
    const failure = await pinnedJson(parent.failure, 65536);
    if (failure.schemaVersion !== 1 || failure.status !== 'FAILED' || failure.requestSha256 !== parent.request.sha256 ||
        failure.automaticRetry !== false || !NORMALIZE_FAILURES.has(failure.code)) fail('ASR_REPROCESS_FAILURE_INELIGIBLE');
    let raw;
    try { raw = await pinnedJson(parent.rawResult); }
    catch (error) { if (error instanceof SyntaxError) fail('ASR_REPROCESS_RAW_INVALID'); throw error; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.status === 'NON_JSON_ASR_RESULT' ||
        typeof raw.text !== 'string' || !Array.isArray(raw.segments)) fail('ASR_REPROCESS_RAW_INVALID');
    await verify(request.input);
    await assertCurrent(c.binding);
    return parent;
  }

  async function recoverContext(c) {
    await directory(c.root);
    await pinnedJson(c.requestRef, 65536);
    const parent = c.request.parent;
    if (parent) await verifyParent(parent, c);
    let processReceipt, processBound = false;
    try { processReceipt = await pinnedJson(await pinFile(path.join(c.root, 'process.json'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (processReceipt && ['schemaVersion', 'kind', 'binding', 'attemptId', 'requestSha256'].some(key => Object.hasOwn(processReceipt, key))) {
      if (processReceipt.schemaVersion !== 1 || processReceipt.kind !== 'local-asr-process' ||
          processReceipt.requestSha256 !== c.requestRef.sha256 || processReceipt.attemptId !== c.attemptId ||
          !same(processReceipt.binding, c.binding)) fail('ASR_PROCESS_BINDING_MISMATCH');
      processBound = true;
    }
    const failure = await failureRecord(c.root, c.requestRef.sha256, processReceipt);
    const workerCode = failure?.code;
    const validCode = typeof processReceipt?.code === 'string' && /^[A-Z][A-Z0-9_]{1,100}$/.test(processReceipt.code);
    const exited = Number.isInteger(processReceipt?.exitCode) && processReceipt.exitCode >= 0 && processReceipt.exitCode <= 255;
    const signalled = typeof processReceipt?.exitSignal === 'string' && /^SIG[A-Z0-9]+$/.test(processReceipt.exitSignal);
    const processIdentityBound = !parent || processOrigin(processReceipt, c.runtime, c.pins, c.root, c.requestRef);
    const processSettled = processBound && processIdentityBound && (exited || signalled || processReceipt.spawned === false);
    const exitFailed = exited && processReceipt.exitCode !== 0 || signalled;
    const processUnclear = !processIdentityBound || processReceipt !== undefined && (!processReceipt ||
      (processReceipt.code != null && !validCode) ||
      (processReceipt.exitSignal != null && !signalled) ||
      (!validCode && !exited && !signalled) ||
      (!processBound && (validCode || exitFailed)));
    if(c.sealedArchive && (!processBound || !processSettled || processUnclear || !exited || processReceipt.exitCode!==0 ||
        processReceipt.exitSignal!=null || processReceipt.code!=null || !processOrigin(processReceipt,c.runtime,c.pins,c.root,c.requestRef))) {
      fail('ASR_PROCESS_BINDING_MISMATCH');
    }
    // A worker killed by a signal before writing anything is a different outcome from an
    // ordinary non-zero exit: Build 110 SIGKILLed the packaged interpreter at numba
    // initialization, which the generic worker code could not describe or recover from.
    const killed = processBound && signalled && !validCode && !workerCode
      && processReceipt.stdout === '' && processReceipt.stderr === '';
    const code = (processBound && validCode ? processReceipt.code : null) || workerCode ||
      (processBound && exitFailed ? (killed ? 'ASR_WORKER_KILLED' : 'ASR_WORKER_FAILED') : null);
    // No worker wrote asr-failure.json, so the Host describes the outcome from its own receipt.
    const killedDiagnostic = killed ? { schemaVersion: 1, source: 'HOST_PROCESS_RECEIPT', reason: 'ASR_WORKER_KILLED',
      exitSignal: processReceipt.exitSignal, exitCode: processReceipt.exitCode,
      elapsedMs: Number.isFinite(processReceipt.budget?.elapsedMs) ? processReceipt.budget.elapsedMs : null,
      budget: { timeoutMs: processReceipt.budget?.timeoutMs ?? null, progressTimeoutMs: processReceipt.budget?.progressTimeoutMs ?? null,
        progressEvents: processReceipt.budget?.progressEvents ?? null, timeoutReason: processReceipt.budget?.timeoutReason ?? null },
      processReceiptPath: path.join(c.root, 'process.json') } : undefined;
    let result, transcript;
    try {
      result = await pinnedJson(await pinFile(path.join(c.root, 'asr-result.json')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    // A renderer-only upgrade does not invalidate an already recorded empty
    // transcript. Verify its historical producer and exited process before the
    // ordinary artifact checks; no historical executable is ever started.
    let historicalEmpty = false;
    if (c.failureOnly && result !== undefined && c.expectedResult?.status === 'TRANSCRIBED_NOT_QC'
        && c.expectedResult.emptyResult === true && c.expectedResult.processSettled === true) {
      const manifestPath = c.pins.runtimeManifest.sha256 === config.runtimeManifest.sha256 ? config.runtimeManifest.path : c.pins.runtimeManifest.path;
      const manifest = await pinnedJson({...c.pins.runtimeManifest,path:manifestPath});
      if (!['huizuo-asr-runtime.v1','huizuo-asr-runtime.v2'].includes(manifest.schema)
          || manifest.platform !== process.platform || manifest.machine !== process.arch) fail('ASR_RUNTIME_PLATFORM_MISMATCH');
      c.runtime = await runtimeView(manifest, c.pins.runtimeManifest.path, manifestPath);
      for (const key of ['worker','producer']) await verify({...c.pins[key],path:c.pins[key].sha256 === config[key].sha256 ? config[key].path : c.pins[key].path});
      historicalEmpty = processBound && processSettled && !processUnclear && !code && exited
        && processReceipt.exitCode === 0 && !signalled && processOrigin(processReceipt, c.runtime, c.pins, c.root, c.requestRef);
    }
    // Other historical outcomes retain the receipt-only retry boundary.
    if (c.failureOnly && !historicalEmpty) {
      // A corrected manifest may recover a worker that failed before loading the
      // producer. Require the original closed argv and unchanged worker/producer;
      // any output or progress keeps an uncertain inference outcome blocked.
      let correctedManifestFailure = false;
      if (code === 'ASR_RESOURCE_CHANGED' && failure?.receiptOnly && processSettled && !processUnclear &&
          exited && processReceipt.exitCode > 0 && processReceipt.exitSignal == null && processReceipt.code == null &&
          processReceipt.stdout === '' && processReceipt.budget?.progressEvents === 0 &&
          c.pins.runtimeManifest.path === config.runtimeManifest.path && c.pins.runtimeManifest.sha256 !== config.runtimeManifest.sha256 &&
          same(c.pins.worker, config.worker) && same(c.pins.producer, config.producer) &&
          same((await readdir(c.root)).sort(), ['process.json', 'request.json'])) {
        const manifest = await pinnedJson(config.runtimeManifest);
        if (!['huizuo-asr-runtime.v1','huizuo-asr-runtime.v2'].includes(manifest.schema) ||
            manifest.platform !== process.platform || manifest.machine !== process.arch) fail('ASR_RUNTIME_PLATFORM_MISMATCH');
        const runtime = await runtimeView(manifest, config.runtimeManifest.path);
        await verify(runtime.python); await verify(config.worker); await verify(config.producer);
        correctedManifestFailure = processOrigin(processReceipt, runtime, c.pins, c.root, c.requestRef);
      }
      await assertCurrent(c.binding);
      const retryable = result === undefined && !processUnclear && processSettled &&
        (correctedManifestFailure || ['ASR_CHILD_START_FAILED','ASR_EXECUTABLE_MISSING','ASR_TIMEOUT','ASR_LOG_LIMIT',
         'ASR_PROGRESS_HANDLER_FAILED','RENDER_TIMEOUT','RENDER_LOG_LIMIT','ASR_WORKER_KILLED'].includes(code));
      return {status:retryable?'FAILED':'UNKNOWN',code:retryable?code:'ASR_HISTORICAL_OUTCOME_UNCONFIRMED',
        automaticRetry:false,processSettled:retryable,runRoot:c.root,request:c.requestRef,binding:c.binding};
    }
    if (result !== undefined) {
      if (result?.schemaVersion !== 1 || result.status !== 'TRANSCRIBED_NOT_QC' || result.inference !== !parent ||
          result.requestSha256 !== c.requestRef.sha256 || result.runtimeSha256 !== c.pins.runtimeManifest.sha256 || result.entrySha256 !== c.pins.producer.sha256 ||
          !same(result.binding, c.binding) || !same(result.input, c.request.input) || !same(result.model, parent?.model || c.runtime.model) ||
          result.transcript?.path !== path.join(c.root, 'transcript.json') || result.rawResult?.path !== (parent?.rawResult.path || path.join(c.root, 'raw-asr.json')) ||
          parent && (result.reusedInference !== true || result.parentAttemptId !== parent.attemptId ||
            result.parentRequestSha256 !== parent.request.sha256 || result.processingRevision !== c.request.processingRevision ||
            !same(result.rawResult, parent.rawResult))) fail('ASR_RESULT_BINDING_MISMATCH');
      if (result.normalizationRevision !== undefined && result.normalizationRevision !== NORMALIZATION_REVISION) fail('ASR_NORMALIZATION_REVISION_MISMATCH');
      transcript = await pinnedJson(result.transcript);
      await verify(result.rawResult);
      if (transcript.schema_version !== 'baishang-local-wav-transcript.v1' || transcript.status !== 'TRANSCRIBED_NOT_QC' ||
          transcript.source?.sha256 !== c.request.input.sha256 || transcript.source?.path !== c.request.input.path ||
          transcript.timeline?.coordinate_system !== 'SOURCE_WAV_ABSOLUTE_SECONDS' || !Array.isArray(transcript.words) ||
          result.words !== transcript.words.length || !same(result.recognition, transcript.asr_result) ||
          transcript.normalizationRevision !== result.normalizationRevision) fail('ASR_TRANSCRIPT_BINDING_MISMATCH');
      if ((historicalEmpty || c.sealedArchive) && ((historicalEmpty ? transcript.words.length !== 0 : transcript.words.length === 0) || !isDeepStrictEqual(c.expectedResult.binding, c.binding, true)
          || c.expectedResult.request?.path !== c.requestRef.path || c.expectedResult.request.sha256 !== c.requestRef.sha256
          || !isDeepStrictEqual(c.expectedResult.content, {transcriptRefs:[{path:result.transcript.path,sha256:result.transcript.sha256}],
            wav:{path:c.request.input.path,sha256:c.request.input.sha256}}, true)
          || !isDeepStrictEqual(c.expectedResult.recognition, transcript.asr_result, true))) fail('ASR_HISTORICAL_RESULT_CHANGED');
    }
    await assertCurrent(c.binding);
    // A committed artifact is evidence of work, not permission to override a stop.
    // Old unbound process failures cannot authorize adoption or a claimed failure.
    if (code || processUnclear || !result) {
      let reprocess;
      let recoveryReason = !parent && !result && NORMALIZE_FAILURES.has(code) && !processSettled
        ? 'ASR_REPROCESS_PROCESS_UNCONFIRMED' : undefined;
      if (!parent && !result && processSettled && !processUnclear && !validCode && NORMALIZE_FAILURES.has(code) &&
          processReceipt.spawned === true && exited && processReceipt.exitCode !== 0 && !signalled) {
        try {
          const candidate = { attemptId: c.attemptId, request: c.requestRef,
            process: await pinFile(path.join(c.root, 'process.json')), failure: await pinFile(path.join(c.root, 'asr-failure.json')),
            rawResult: await pinFile(path.join(c.root, 'raw-asr.json')), runtimeManifest: c.pins.runtimeManifest,
            worker: c.pins.worker, producer: c.pins.producer, model: c.runtime.model };
          // The prospective child has a different id; this call only validates
          // a recoverable parent, and never allocates or executes a child.
          reprocess = await verifyParent(candidate, { ...c, attemptId: null });
        } catch (error) {
          if (!['ENOENT', 'ASR_REPROCESS_PROCESS_UNCONFIRMED', 'ASR_REPROCESS_FAILURE_INELIGIBLE',
            'ASR_REPROCESS_RAW_INVALID'].includes(error.code)) throw error;
          recoveryReason = error.code === 'ENOENT'
            ? ({ [path.join(c.root, 'raw-asr.json')]: 'ASR_REPROCESS_RAW_MISSING',
              [path.join(c.root, 'process.json')]: 'ASR_REPROCESS_PROCESS_UNCONFIRMED',
              [path.join(c.root, 'asr-failure.json')]: 'ASR_REPROCESS_FAILURE_MISSING' }[error.path] || 'ASR_REPROCESS_EVIDENCE_MISSING')
            : error.code;
        }
      }
      return {
        status: code ? 'FAILED' : 'UNKNOWN', code: code || (processUnclear ? 'ASR_PROCESS_OUTCOME_UNCONFIRMED' : 'ASR_RESULT_NOT_COMMITTED'),
        inference: result ? result.inference : 'UNKNOWN', automaticRetry: false, processSettled,
        runRoot: c.root, request: c.requestRef, binding: c.binding, ...(reprocess ? { reprocess } : {}),
        ...(recoveryReason ? { recoveryReason } : {}),
        ...(failure?.diagnostic && failure.diagnostic.reason === code ? { diagnostic: failure.diagnostic }
          : killedDiagnostic ? { diagnostic: killedDiagnostic } : {})
      };
    }
    return { status: 'TRANSCRIBED_NOT_QC', inference: !parent, semanticQC: 'UNVERIFIED', processSettled,
      ...(result.normalizationRevision ? { normalizationRevision: result.normalizationRevision } : {}),
      ...(parent ? { reusedInference: true, parentAttemptId: parent.attemptId,
        parentRequestSha256: parent.request.sha256, processingRevision: c.request.processingRevision } : {}),
      binding: c.binding, runRoot: c.root, request: c.requestRef,
      // These are the existing Engine's public fields, before render reservation.
      content: { transcriptRefs: [{ path: result.transcript.path, sha256: result.transcript.sha256 }],
        wav: { path: c.request.input.path, sha256: c.request.input.sha256 } },
      recognition: transcript.asr_result, warnings: transcript.timeline.warnings,
      emptyResult: transcript.words.length === 0, automaticRetry: false };
  }

  async function execute(c, { signal, timeoutMs, progressTimeoutMs=600000, onStage } = {}) {
      const budget=asrProcessingBudget(c.request,timeoutMs,progressTimeoutMs);
      if (onStage !== undefined && typeof onStage !== 'function') fail('ASR_PROGRESS_HANDLER_INVALID');
      if (signal?.aborted) fail('ASR_CANCELLED');
      try { await mkdir(c.operationRoot, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      await directory(c.operationRoot);
      try { await mkdir(c.root, { mode: 0o700 }); } catch (e) { if (e.code === 'EEXIST') fail('ASR_ATTEMPT_EXISTS_QUERY_REQUIRED'); throw e; }
      await directory(c.root);
      await writeFile(c.requestRef.path, c.bytes, { flag: 'wx', mode: 0o600 });
      // Use the installed interpreter directly. Retain local model pins, the
      // no-download/audit guards and the exclusive attempt output directory.
      const args = workerArgs(c.runtime, c.pins, c.root, c.requestRef);
      await assertCurrent(c.binding);
      const stages=c.request.parent?['TRANSCRIPT_VALIDATING']:['MODEL_LOADING','TRANSCRIBING','TRANSCRIPT_VALIDATING'];
      let stageIndex=-1,partial='',lastFrame=0,totalFrames=null,discardPartial=false;
      const frameLimit=Math.ceil(c.request.input.bytes/320);
      const stderrProgress=chunk=>{
        const lines=(partial+chunk).split(/[\r\n]/);partial=lines.pop();
        if(discardPartial){if(lines.length){lines.shift();discardPartial=false;}else{partial='';return false;}}
        if(partial.length>2048){partial='';discardPartial=true;}
        let advanced=false;
        for(const line of lines){
          if(stageIndex!==stages.indexOf('TRANSCRIBING')||stageIndex<0||line.length>2048)continue;
          const match=line.match(/\|\s*([0-9]{1,12})\/([0-9]{1,12})\s*\[/);if(!match)continue;
          const value=Number(match[1]),total=Number(match[2]);
          if(total<1||total>frameLimit||value>total||totalFrames!==null&&total!==totalFrames)continue;
          totalFrames=total;if(value>lastFrame){lastFrame=value;advanced=true;}
        }
        return advanced;
      };
      const receipt = await runChild(c.runtime.python.path, args, c.root, signal, budget.timeoutMs, (line,progress) => {
        let event;
        try { event = JSON.parse(line); } catch { return; }
        const index=stages.indexOf(event.stage);
        if (event.type === 'ASR_STAGE' && event.requestSha256 === c.requestRef.sha256 && index>stageIndex) {
          stageIndex=index;progress();return onStage?.(event.stage);
        }
      },budget.progressTimeoutMs,stderrProgress);
      await writeFile(path.join(c.root, 'process.json'), jsonBytes({ schemaVersion: 1, kind: 'local-asr-process',
        binding: c.binding, attemptId: c.attemptId, requestSha256: c.requestRef.sha256, ...receipt }), { flag: 'wx', mode: 0o600 });
      await assertCurrent(c.binding);
      return recoverContext(c);
  }

  return {
    async prepare(parameters, options) { return execute(await context(parameters), options); },
    async reprocess(parameters, { parent, ...options } = {}) {
      if (!parent) fail('ASR_REPROCESS_PARENT_REQUIRED');
      const c = await context(parameters, { parent });
      await verifyParent(c.request.parent, c);
      return execute(c, options);
    },
    async recover(parameters, options = {}) { return recoverContext(await context(parameters, { ...options, query: true })); },
  };
}
