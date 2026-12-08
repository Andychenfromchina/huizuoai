import { runMediaProcess } from './media-process.mjs';
import { MEDIA_FREE_SPACE_TARGET_BYTES, checkMediaDisk, imageSourceLimits, validateImageSource, assertEditingColorSupported, subtitleCueUpperBound } from './media-disk.mjs';
import { createHash } from 'node:crypto';
import { constants, createReadStream, lstatSync, realpathSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { validateDefaultMediaManifest } from './default-media-samples.mjs';
import { recordPerformance, videoCorrelationId } from '../dsh-delivery-results/lib/performance.js';
import { MEDIA_MANIFEST_PATH, MEDIA_FONT_ROOT, mediaResource, assertMediaPhysicalFile } from './media-resources.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const limits = Object.freeze({
  minWidth:160,minHeight:120,maxWidth:4096,maxHeight:4096,maxPixels:16777216,
  maxSubtitleLines:8,maxSubtitleChars:120,maxCoverLines:8,
  minFontSizePx:1,maxFontSizePx:4096,maxStrokeWidthPx:128,
  maxLineSpacingPx:1024,maxGapEm:10,minTextMaxWidth:0.01,maxTextMaxWidth:1,maxSafeInset:0.49,
  minZoom:0.01,maxZoom:8,minBrightness:0,maxBrightness:4,maxGradientStrength:255,
});
const fail = (code, detail = '', details) => { const error = new Error(code + (detail ? ': ' + detail : '')); error.code=code; if(details) error.details=details; throw error; };
const sorted = value => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  if (typeof value === 'number' && !Number.isFinite(value)) fail('INVALID_NUMBER');
  return value;
};
export function snapshotSha256(snapshot) {
  const { sha256: _sha, ...body } = snapshot;
  return createHash('sha256').update(JSON.stringify(sorted(body))).digest('hex');
}
export function renderRequestSha256(input) {
  const { requestSha256: _sha, ...body } = input;
  return createHash('sha256').update(JSON.stringify(sorted(body))).digest('hex');
}
async function pin(filename, check = () => {}) {
  await check();
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.isSymbolicLink()) fail('RESOURCE_NOT_REGULAR');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) { await check(); hash.update(chunk); }
  await check();
  if (!sameFileIdentity(stat, await fs.lstat(filename))) fail('RESOURCE_CHANGED');
  return { path: filename, sha256: hash.digest('hex'), bytes: stat.size };
}
async function verify(ref, check = () => {}) {
  if (!ref || typeof ref.path !== 'string' || !path.isAbsolute(ref.path) || !/^[a-f0-9]{64}$/.test(ref.sha256)) fail('INVALID_RESOURCE_BINDING');
  const actual = await pin(ref.path, check);
  if (actual.sha256 !== ref.sha256 || ref.bytes !== undefined && actual.bytes !== ref.bytes) fail('RESOURCE_CHANGED', path.basename(ref.path));
  return actual;
}
async function rendererIdentity(captureIdentities = false) {
  const files = [], identities = [];
  async function visit(directory) {
    for (const item of (await fs.readdir(directory, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
      const filename = path.join(directory, item.name);
      if (item.isSymbolicLink()) fail('RENDERER_SYMLINK');
      if (item.isDirectory()) {
        if (item.name === '__pycache__') fail('RENDERER_CACHE_UNEXPECTED');
        await visit(filename);
      } else {
        const before = await fs.lstat(filename), actual = await pin(filename), after = await fs.lstat(filename);
        if (!sameFileIdentity(before, after)) fail('RENDERER_CHANGED');
        files.push({ ...actual, path: path.relative(ROOT, filename).split(path.sep).join('/') });
        if (captureIdentities) identities.push(fileIdentity(filename, after));
      }
    }
  }
  await visit(ROOT);
  const identity = { schemaVersion: 1, receiptPolicy: 'codec-peak-v1', files };
  return captureIdentities ? { identity, identities } : identity;
}
const identityKeys = ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'];
function sameFileIdentity(before, after) { return after.isFile() && !after.isSymbolicLink() && identityKeys.every(key => before[key] === after[key]); }
function fileIdentity(filename, stat) { return { path: filename, ...Object.fromEntries(identityKeys.map(key => [key, stat[key]])) }; }
async function python() {
  try {
    const dependencies = JSON.parse(await fs.readFile(MEDIA_MANIFEST_PATH, 'utf8'));
    if (!Array.isArray(dependencies.dependencies)) fail('MEDIA_PYTHON_UNAVAILABLE');
    const bundled = dependencies.dependencies.filter(item => item?.id === 'bundled_python');
    if (bundled.length) {
      if (bundled.length !== 1 || dependencies.dependencies.filter(item => ['bundled_python', 'existing_python'].includes(item?.id)).length !== 1) fail('MEDIA_PYTHON_UNAVAILABLE');
      const ref = bundled[0], packagesRoot = path.dirname(ROOT);
      if (ref.path_base !== 'packages_root' || ref.included !== true
        || ref.path !== 'dsh-asr-runtime-darwin-arm64/python/bin/python3.9'
        || !Number.isSafeInteger(ref.size) || ref.size <= 0) fail('MEDIA_PYTHON_UNAVAILABLE');
      const filename = path.resolve(packagesRoot, ref.path);
      await assertMediaPhysicalFile(filename);
      const before = await fs.lstat(filename);
      const interpreter = await verify({ path: filename, sha256: ref.sha256, bytes: ref.size });
      const after = await fs.lstat(filename);
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) fail('MEDIA_PYTHON_UNAVAILABLE');
      await assertMediaPhysicalFile(filename);
      return interpreter;
    }
    // Legacy frozen packages alone may retain the original strict reference.
    const legacy = dependencies.dependencies.filter(item => item?.id === 'existing_python');
    if (legacy.length !== 1) fail('MEDIA_PYTHON_UNAVAILABLE');
    return await verify(legacy[0]);
  } catch(error) { fail('MEDIA_PYTHON_UNAVAILABLE',String(error)); }
}
export async function runVideoSettingsProcess(executable,args,options={}) {
  const started=performance.now();recordPerformance('resource.process-start');
  try{return await runMediaProcess(executable,args,{cwd:ROOT,...options});}
  finally{recordPerformance('resource.process-wait',performance.now()-started);}
}
const child = runVideoSettingsProcess;
// numba/llvmlite allocate private executable pages. Under the hardened runtime an interpreter
// signed without JIT entitlements is SIGKILLed as an invalid page before writing anything, so one
// short in-process probe separates a blocked runtime from an ordinary import failure.
const ASR_JIT_PROBE='import sys;sys.path.insert(0,sys.argv[1]);import numba\nfrom numba import njit\n@njit\ndef f(x):\n    return x+1\nprint("JIT_OK",f(1))';
async function asrJitProbe(interpreter,vendor,check){
  await check();
  const run=await child(interpreter,['-I','-S','-B','-c',ASR_JIT_PROBE,vendor],{timeoutMs:30000});
  await check();
  if(run.exitCode===0&&run.signal===null&&!run.error&&/^JIT_OK 2$/m.test(run.stdout))return;
  if(run.signal==='SIGKILL'&&run.stdout===''&&run.stderr==='')fail('ASR_RUNTIME_CODESIGN_BLOCKED');
  fail('ASR_RUNTIME_PROBE_FAILED');
}
const resourceReads = new Map(), fontCatalogs = new Map();
let capabilityIdentity,sampleAvailabilityCache;
/** One subscriber leaving must not cancel another; the last subscriber stops the child. */
export function sharedResourceRead(key, signal, load) {
  signal?.throwIfAborted();
  let job=resourceReads.get(key);
  recordPerformance(job?'resource.join':'resource.start');
  if(!job){
    if(resourceReads.size>=8)fail('RESOURCE_READ_BUSY');
    const controller=new AbortController();
    job={controller,users:0,promise:undefined};
    resourceReads.set(key,job);
    job.promise=Promise.resolve().then(()=>load(controller.signal));
    void job.promise.finally(()=>{if(resourceReads.get(key)===job)resourceReads.delete(key)}).catch(()=>{});
  }
  job.users++;
  let abort;
  const cancelled=new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal?.addEventListener('abort',abort,{once:true})});
  return Promise.race([job.promise,cancelled]).finally(()=>{
    signal?.removeEventListener('abort',abort);
    if(--job.users===0&&!job.controller.signal.aborted){
      recordPerformance('resource.last-subscriber-left');
      job.controller.abort(new Error('RESOURCE_READ_CANCELLED'));
      if(resourceReads.get(key)===job)resourceReads.delete(key);
    }
  });
}
async function resourceStamp(roots,signal){
  const started=performance.now();
  const rows=[];
  async function visit(filename){
    signal?.throwIfAborted();
    let stat;
    try{stat=await fs.lstat(filename,{bigint:true})}catch(error){if(error.code==='ENOENT'){rows.push([filename,'MISSING']);return}throw error}
    rows.push([filename,...['dev','ino','size','mode','uid','mtimeNs','ctimeNs'].map(k=>String(stat[k]))]);
    if(stat.isDirectory())for(const item of (await fs.readdir(filename)).sort())await visit(path.join(filename,item));
    else if(stat.isSymbolicLink()){
      const target=await fs.realpath(filename),actual=await fs.stat(filename,{bigint:true});
      rows.push([target,...['dev','ino','size','mode','uid','mtimeNs','ctimeNs'].map(k=>String(actual[k]))]);
    }
  }
  for(const root of roots)await visit(root);
  signal?.throwIfAborted();
  recordPerformance('resource.stat-scan',performance.now()-started);recordPerformance('resource.entries',0,rows.length);
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
export async function getVideoSettingsFontCatalog({fontPaths=[],signal}={}){
  if(!Array.isArray(fontPaths)||fontPaths.some(p=>typeof p!=='string'))fail('FONT_UNAVAILABLE');
  const paths=[...new Set(fontPaths)].sort(),key=JSON.stringify(paths);
  return sharedResourceRead('fonts:'+key,signal,async sharedSignal=>{
    // Reject unregistered input before stat/realpath/read of any caller path.
    const manifest=JSON.parse(await fs.readFile(MEDIA_MANIFEST_PATH,'utf8'));
    const fontRoot=MEDIA_FONT_ROOT;
    const declared=new Set();
    for(const role of ['title_font','subtitle_font','video_subtitle_font']){
      const rows=Array.isArray(manifest.dependencies)?manifest.dependencies.filter(r=>r?.id===role):[];
      if(rows.length!==1||rows[0].included!==true||typeof rows[0].installed_path!=='string'||path.isAbsolute(rows[0].installed_path))fail('FONT_UNAVAILABLE');
      const filename=mediaResource(rows[0].installed_path);
      if(!filename.startsWith(fontRoot+path.sep))fail('FONT_UNAVAILABLE');
      declared.add(filename);
    }
    if(paths.some(p=>!declared.has(p)))fail('FONT_UNAVAILABLE');
    for(const filename of declared){
      sharedSignal.throwIfAborted();
      try{await assertMediaPhysicalFile(filename)}catch{fail('FONT_UNAVAILABLE')}
    }
    const roots=[ROOT,path.resolve(ROOT,'../../../../desktop-runtime.json'),path.resolve(ROOT,'../dsh-asr-runtime-darwin-arm64/python/bin/python3.9')];
    const stamp=await resourceStamp(roots,sharedSignal),cached=fontCatalogs.get(key);
    if(cached?.stamp===stamp){recordPerformance('font.cache-hit');return structuredClone(cached.value);}
    recordPerformance(cached?'font.identity-changed':'font.cache-cold');
    const interpreter=await python(),executable=interpreter.path;
    sharedSignal.throwIfAborted();await verify(interpreter);
    const run=await child(executable,['-I','-B',path.join(ROOT,'draw.py'),'fonts',...paths.flatMap(p=>['--font-file',p])],{signal:sharedSignal});
    sharedSignal.throwIfAborted();await verify(interpreter);
    if(run.exitCode!==0||run.error)fail('FONT_CATALOG_FAILED');
    const catalog=JSON.parse(run.stdout);
    if(await resourceStamp(roots,sharedSignal)!==stamp)fail('RESOURCE_CHANGED');
    const value={fonts:catalog.fonts.filter(f=>f.fontId).map(({error,...f})=>({...f,...(error?{reason:error}:{})})),limits};
    if(JSON.stringify(value).length<=4*1024*1024){
      if(fontCatalogs.size>=8)fontCatalogs.delete(fontCatalogs.keys().next().value);
      fontCatalogs.set(key,{stamp,value});
    }
    return structuredClone(value);
  });
}

/** Running architecture is checked: an x64 process on Silicon must relaunch natively. */
export function mediaPlatformReadiness({platform,architecture,kernelRelease}) {
  const parsed=typeof kernelRelease==='string'&&/^[0-9]+\.[0-9]+\.[0-9]+$/.test(kernelRelease);
  const kernel=parsed?Number(kernelRelease.split('.')[0]):null;
  const code=platform!=='darwin'?'MEDIA_MACOS_REQUIRED':architecture!=='arm64'?'MEDIA_NATIVE_ARM64_REQUIRED'
    :kernel===null?'MEDIA_OS_VERSION_UNKNOWN':null;
  return {installation:{minimumMacOS:15,state:!code&&kernel>=24?'READY':'UNAVAILABLE',
      code:code??(kernel<24?'MEDIA_MACOS_15_REQUIRED':null)},
    asr:{minimumMacOS:15,state:!code&&kernel>=24?'READY':'UNAVAILABLE',
      code:code??(kernel<24?'ASR_MACOS_15_REQUIRED':null)}};
}
async function readinessDirectory(directory,write,check,creatableLevels=0) {
  await check();
  if(typeof directory!=='string'||!path.isAbsolute(directory)||path.resolve(directory)!==directory)fail('MEDIA_DIRECTORY_UNAVAILABLE');
  const requested=directory;
  while(creatableLevels>0){
    try{await fs.lstat(directory);break;}
    catch(error){if(error.code!=='ENOENT')throw error;}
    directory=path.dirname(directory);creatableLevels--;
  }
  if(await fs.realpath(directory)!==directory)fail('MEDIA_DIRECTORY_UNAVAILABLE');
  const before=await fs.lstat(directory);
  if(!before.isDirectory()||before.isSymbolicLink())fail('MEDIA_DIRECTORY_UNAVAILABLE');
  await fs.access(directory,constants.X_OK|constants.R_OK|(write?constants.W_OK:0));
  // Actually exercise directory access; POSIX mode bits alone do not prove macOS/TCC access.
  const handle=await fs.opendir(directory);
  try{await handle.read();}finally{await handle.close();}
  await check();const after=await fs.lstat(directory);
  if(!after.isDirectory()||after.isSymbolicLink()||after.dev!==before.dev||after.ino!==before.ino
    ||await fs.realpath(directory)!==directory)fail('MEDIA_DIRECTORY_CHANGED');
  return {device:String(after.dev),inode:String(after.ino),permissionCheck:'ACCESS_AND_DIRECTORY_READ',
    ...(directory!==requested?{checkedPath:directory,willCreate:true}:{})};
}
async function readinessPin(ref,check) {
  await check();
  if(!ref||typeof ref.path!=='string'||await fs.realpath(ref.path)!==ref.path)fail('INSTALLED_ASR_DEPENDENCY_UNBOUND');
  const before=await fs.lstat(ref.path);
  const actual=await verify(ref,check);await check();
  if(!sameFileIdentity(before,await fs.lstat(ref.path)))fail('RESOURCE_CHANGED');
  return actual;
}
async function readinessTree(root,files,check,aliases=[],hashFiles=true) {
  if(!Array.isArray(files)||!files.length||files.length>100000)fail('INSTALLED_ASR_DEPENDENCY_UNBOUND');
  const names=new Set();
  for(const ref of files) {
    if(!ref||typeof ref.path!=='string'||!ref.path||ref.path.includes('\\')||ref.path.includes('\0')
      ||ref.path.split('/').some(p=>!p||p==='.'||p==='..')||names.has(ref.path)
      ||!Number.isSafeInteger(ref.bytes)||ref.bytes<0)fail('ASR_RUNTIME_FILE_INVALID');
    names.add(ref.path);
  }
  // Match the pinned ASR worker's exact-tree contract: only manifest-declared,
  // root-contained, unchained aliases are allowed. Never follow them in the walk.
  if(!Array.isArray(aliases)||aliases.length>100000)fail('ASR_RUNTIME_ALIAS_INVALID');
  const declared=new Map();
  for(const alias of aliases){
    const relative=alias?.path,target=alias?.target;
    if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.includes('\0')
      ||relative.split('/').some(p=>!p||p==='.'||p==='..')||names.has(relative)||declared.has(relative)
      ||typeof target!=='string'||!target||path.isAbsolute(target)||target.includes('\\')||target.includes('\0'))
      fail('ASR_RUNTIME_ALIAS_INVALID');
    declared.set(relative,target);
  }
  const observed=[],observedAliases=new Set();
  const inspectDirectory=async (dir,directories)=>{
    if(await fs.realpath(dir)!==dir||(await fs.lstat(dir)).isSymbolicLink())fail('ASR_RUNTIME_ROOT_INVALID');
    for(const entry of await fs.readdir(dir,{withFileTypes:true})){
      const file=path.join(dir,entry.name);
      if(entry.isSymbolicLink()){
        const name=path.relative(root,file),target=await fs.readlink(file);
        if(declared.get(name)!==target)fail('ASR_RUNTIME_SYMLINK');
        const terminal=path.resolve(path.dirname(file),target);
        if((terminal!==root&&!terminal.startsWith(root+path.sep))||await fs.realpath(terminal)!==terminal)
          fail('ASR_RUNTIME_ALIAS_INVALID');
        const info=await fs.lstat(terminal);
        if(!info.isFile()&&!info.isDirectory())fail('ASR_RUNTIME_ALIAS_INVALID');
        // Ask the filesystem to dereference the original alias: resolve/realpath
        // can hide an invalid file/.. or link/.. component before checking it.
        const actual=await fs.stat(file);
        if(actual.dev!==info.dev||actual.ino!==info.ino)fail('ASR_RUNTIME_ALIAS_INVALID');
        observedAliases.add(name);
      }else if(entry.isDirectory())directories.push(file);
      else if(entry.isFile())observed.push(path.relative(root,file));
      else fail('ASR_RUNTIME_FILE_INVALID');
    }
  };
  const inventory=async()=>{
    observed.length=0;observedAliases.clear();
    const directories=[root];
    // Bound outstanding directory reads and recheck the caller between batches.
    for(let next=0;next<directories.length;){
      await check();
      const batch=directories.slice(next,next+16);
      next+=batch.length;
      await Promise.all(batch.map(dir=>inspectDirectory(dir,directories)));
    }
    await check();
    if(observed.length!==names.size||observed.some(name=>!names.has(name))
      ||observedAliases.size!==declared.size)fail('ASR_RUNTIME_CHANGED');
  };
  await inventory();
  if(!hashFiles)return; // R71 E1: inventory is light; the full hash runs once per process in the background.
  for(const ref of files)await readinessPin({...ref,path:path.join(root,ref.path)},check);
  await inventory();
}
const asrFullVerifications=new Map();
function asrFullVerification(asrRuntime,runtime){
  const key=asrRuntime.runtimeManifest.path+'\n'+asrRuntime.runtimeManifest.sha256;
  let row=asrFullVerifications.get(key);
  if(!row){
    row={state:'RUNNING',code:null,runtime};asrFullVerifications.set(key,row);
    row.done=readinessDependenciesFull(asrRuntime,runtime,async()=>{}).then(()=>{row.state='VERIFIED';},
      error=>{row.state='FAILED';row.code=/^[A-Z0-9_]+$/.test(error?.code??'')?error.code:'MEDIA_DEPENDENCY_UNAVAILABLE';});
  }
  return row;
}
export function asrRuntimeVerification(asrRuntime,runtime){
  if(runtime)return asrFullVerification(asrRuntime,runtime);
  return asrFullVerifications.get(asrRuntime.runtimeManifest.path+'\n'+asrRuntime.runtimeManifest.sha256);
}
export function prewarmMediaReadiness({asrRuntime,runtime}={}){
  if(!asrRuntime||!runtime||process.platform!=='darwin'||process.arch!=='arm64')return null;
  return asrFullVerification(asrRuntime,runtime).done.then(()=>undefined);
}
async function readinessDependencies(asrRuntime,runtime,check) {
  if(!asrRuntime||!runtime)fail('INSTALLED_ASR_DEPENDENCY_UNBOUND');
  const full=asrFullVerification(asrRuntime,runtime);
  if(full.state==='FAILED')fail(full.code);
  for(const ref of [runtime.ffmpeg,runtime.ffprobe,asrRuntime.runtimeManifest,asrRuntime.worker,asrRuntime.producer])
    await readinessPin(ref,check);
  const manifestPin=asrRuntime.runtimeManifest;
  const info=await fs.lstat(manifestPin.path);
  if(info.size>16*1024*1024)fail('ASR_RUNTIME_FILE_INVALID');
  const raw=await fs.readFile(manifestPin.path);await check();
  if(createHash('sha256').update(raw).digest('hex')!==manifestPin.sha256)fail('ASR_RUNTIME_CHANGED');
  const manifest=JSON.parse(raw);
  if(manifest.schema!=='huizuo-asr-runtime.v2'||manifest.platform!==process.platform||manifest.machine!==process.arch)
    fail('ASR_RUNTIME_PLATFORM_MISMATCH');
  const base=path.dirname(manifestPin.path);
  const relative=value=>{
    if(typeof value!=='string'||!value||value.includes('\\')||value.includes('\0')
      ||value.split('/').some(part=>!part||part==='.'||part==='..'))fail('ASR_RUNTIME_FILE_INVALID');
    return path.join(base,value);
  };
  const prefix=relative(manifest.python?.prefix),vendor=relative(manifest.vendor?.path);
  await readinessTree(prefix,manifest.python?.files,check,manifest.python?.excludedSystemAliases,false);
  await readinessTree(vendor,manifest.vendor?.files,check,undefined,false);
  await readinessPin({path:relative(manifest.python?.path),sha256:manifest.python?.sha256},check);
  for(const executable of [runtime.ffmpeg.path,runtime.ffprobe.path,relative(manifest.python.path)]){
    await check();await fs.access(executable,constants.R_OK|constants.X_OK);await check();
  }
  const model=relative(manifest.model?.path),modelInfo=await fs.lstat(model);await check();
  if(!modelInfo.isFile()||await fs.realpath(model)!==model||manifest.model?.bytes!==undefined&&modelInfo.size!==manifest.model.bytes)fail('RESOURCE_CHANGED');
  for(const ref of [asrRuntime.runtimeManifest,asrRuntime.worker,asrRuntime.producer])await readinessPin(ref,check);
  if(full.state==='FAILED')fail(full.code);
  // Keep the existing public readiness/wire contract while the separately observable full verification runs.
  // Rendering still performs its own pinned checks; an in-flight background hash is not reported as VERIFIED.
  return {state:'READY',code:null,verification:'PINNED_FILES_ONLY_INFERENCE_NOT_RUN'};
}
async function readinessDependenciesFull(asrRuntime,runtime,check) {
  if(!asrRuntime||!runtime)fail('INSTALLED_ASR_DEPENDENCY_UNBOUND');
  for(const ref of [runtime.ffmpeg,runtime.ffprobe,asrRuntime.runtimeManifest,asrRuntime.worker,asrRuntime.producer])
    await readinessPin(ref,check);
  const manifestPin=asrRuntime.runtimeManifest;
  const info=await fs.lstat(manifestPin.path);
  if(info.size>16*1024*1024)fail('ASR_RUNTIME_FILE_INVALID');
  const raw=await fs.readFile(manifestPin.path);await check();
  if(createHash('sha256').update(raw).digest('hex')!==manifestPin.sha256)fail('ASR_RUNTIME_CHANGED');
  const manifest=JSON.parse(raw);
  if(manifest.schema!=='huizuo-asr-runtime.v2'||manifest.platform!==process.platform||manifest.machine!==process.arch)
    fail('ASR_RUNTIME_PLATFORM_MISMATCH');
  const base=path.dirname(manifestPin.path);
  const relative=value=>{
    if(typeof value!=='string'||!value||value.includes('\\')||value.includes('\0')
      ||value.split('/').some(part=>!part||part==='.'||part==='..'))fail('ASR_RUNTIME_FILE_INVALID');
    return path.join(base,value);
  };
  const prefix=relative(manifest.python?.prefix),vendor=relative(manifest.vendor?.path);
  await readinessTree(prefix,manifest.python?.files,check,manifest.python?.excludedSystemAliases);
  await readinessTree(vendor,manifest.vendor?.files,check);
  await readinessPin({path:relative(manifest.python?.path),sha256:manifest.python?.sha256},check);
  for(const executable of [runtime.ffmpeg.path,runtime.ffprobe.path,relative(manifest.python.path)]){
    await check();await fs.access(executable,constants.R_OK|constants.X_OK);await check();
  }
  await readinessPin({...manifest.model,path:relative(manifest.model?.path)},check);
  for(const ref of [asrRuntime.runtimeManifest,asrRuntime.worker,asrRuntime.producer])await readinessPin(ref,check);
  await asrJitProbe(relative(manifest.python.path),vendor,check);
  return {state:'READY',code:null,verification:'PINNED_FILES_ONLY_INFERENCE_NOT_RUN'};
}
/** Setup inspection only. Every execution still checks current identity, permission, runtime and free space. */
export async function verifyAutoEditorRuntime(root,check) {
  await check();
  const manifestPath=path.join(root,'runtime-manifest.json'),before=await fs.lstat(manifestPath);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>1024*1024||await fs.realpath(manifestPath)!==manifestPath)fail('AUTO_EDITOR_RUNTIME_UNAVAILABLE');
  const manifest=JSON.parse(await fs.readFile(manifestPath,'utf8')),binary=manifest.binary;
  if(manifest.schema!=='huizuo-auto-editor-runtime-candidate.v1'||manifest.architecture!=='arm64'
    ||binary?.path!=='bin/auto-editor'||!Number.isSafeInteger(binary.bytes)||binary.bytes<=0||!/^[a-f0-9]{64}$/.test(binary.sha256??''))fail('AUTO_EDITOR_RUNTIME_UNAVAILABLE');
  const file=path.join(root,binary.path),stat=await fs.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||(stat.mode&0o777)!==0o755||stat.size!==binary.bytes)fail('AUTO_EDITOR_RUNTIME_UNAVAILABLE');
  await readinessPin({path:file,sha256:binary.sha256},check);
  if(!sameFileIdentity(before,await fs.lstat(manifestPath)))fail('AUTO_EDITOR_RUNTIME_UNAVAILABLE');
  return {state:'READY',code:null,verification:'BYTES_VERIFIED_NOT_EXECUTED'};
}
export async function readMediaReadiness({directories,defaultOutput=false,asrRuntime,runtime,requirements,signal,assertCurrent,onComponent}) {
  const fullCheck=async()=>{signal?.throwIfAborted();await assertCurrent();signal?.throwIfAborted();};
  // R71 E1: abort is checked each time, but the full owner/session check is bounded, first and always last.
  let lastFull=-Infinity;
  const check=async()=>{signal?.throwIfAborted();if(performance.now()-lastFull<100)return;await fullCheck();lastFull=performance.now();};
  await fullCheck();lastFull=performance.now();
  const platform=mediaPlatformReadiness({platform:process.platform,architecture:process.arch,kernelRelease:os.release()});
  let dependencies={state:'UNAVAILABLE',code:'INSTALLED_ASR_DEPENDENCY_UNBOUND',verification:'NOT_RUN'};
  if(requirements?.asr===false)dependencies={state:'NOT_REQUIRED',code:'ASR_NOT_REQUIRED',verification:'NOT_RUN'};
  else if(asrRuntime&&runtime&&platform.asr.state==='READY'){
    onComponent?.('asr');
    try{dependencies=await readinessDependencies(asrRuntime,runtime,check);}
    catch(error){await check();dependencies={state:'UNAVAILABLE',code:/^[A-Z0-9_]+$/.test(error.code??'')?error.code:'MEDIA_DEPENDENCY_UNAVAILABLE',verification:'FAILED'};}
  }else if(asrRuntime&&runtime)dependencies.code=platform.asr.code;
  let autoEditor;
  if(requirements?.autoEditor){
    onComponent?.('auto_editor');
    try{autoEditor=await verifyAutoEditorRuntime(path.join(path.dirname(ROOT),'dsh-auto-editor-runtime-darwin-arm64'),check);}
    catch(error){await check();autoEditor={state:'UNAVAILABLE',code:'AUTO_EDITOR_RUNTIME_UNAVAILABLE',verification:'FAILED'};}
  }
  const rows=[];
  for(const role of ['materials','output','storage']){
    const directory=directories?.[role];
    if(directory===null||directory===undefined){rows.push({role,path:null,state:'NOT_CONFIGURED',code:'MEDIA_DIRECTORY_NOT_CONFIGURED'});continue;}
    try{
      // The attachment store creates attachments/v1 on first write. allocateRun creates media-output.
      let creatableLevels=0;
      if(role==='storage'&&typeof directory==='string'&&directory.endsWith(path.sep+path.join('attachments','v1')))creatableLevels=2;
      if(role==='output'&&defaultOutput&&typeof directory==='string'&&path.basename(directory)==='media-output')creatableLevels=1;
      onComponent?.(role==='storage'?role:role+'_folder');
      const identity=await readinessDirectory(directory,role!=='materials',check,creatableLevels);
      rows.push({role,path:directory,state:'READY',code:null,...identity});
    }
    catch(error){await check();rows.push({role,path:directory,state:'UNAVAILABLE',code:error.code==='MEDIA_DIRECTORY_CHANGED'?error.code:
      ['ENOENT','ENOTDIR'].includes(error.code)?'SOURCE_NOT_FOUND':['EACCES','EPERM'].includes(error.code)?'MEDIA_DIRECTORY_PERMISSION_DENIED':'MEDIA_DIRECTORY_UNAVAILABLE'});}
  }
  let disk={state:'UNAVAILABLE',targetFreeBytes:MEDIA_FREE_SPACE_TARGET_BYTES,volumes:[],code:'MEDIA_DIRECTORY_NOT_CONFIGURED'};
  const destinations=rows.filter(row=>['output','storage'].includes(row.role)&&row.state==='READY')
    .map(row=>({role:row.role,path:row.checkedPath??row.path,estimatedBytes:0}));
  if(destinations.length===2){
    onComponent?.('disk');
    try{const result=await checkMediaDisk([{destinations}],check);
      const targetMet=result.volumes.every(v=>BigInt(v.freeBytes)>=BigInt(MEDIA_FREE_SPACE_TARGET_BYTES));
      disk={state:'READY',targetFreeBytes:MEDIA_FREE_SPACE_TARGET_BYTES,targetMet,volumes:result.volumes,
        code:null,scope:'SETUP_HEADROOM_ONLY_TASK_REQUIRED_BYTES_CHECKED_BEFORE_WRITE'};}
    catch(error){await check();disk={state:'UNAVAILABLE',targetFreeBytes:MEDIA_FREE_SPACE_TARGET_BYTES,volumes:error.disk??[],code:error.code??'EDIT_DISK_SPACE_CHECK_FAILED'};}
  }
  await fullCheck();
  return {schemaVersion:1,state:(requirements?.asr===false||platform.asr.state==='READY'&&dependencies.state==='READY')&&(!requirements?.autoEditor||autoEditor?.state==='READY')
    &&rows.every(row=>row.state==='READY')&&disk.state==='READY'?'READY':'UNAVAILABLE',
    platform,dependencies,...(autoEditor?{autoEditor}:{}),directories:rows,disk};
}

export async function getVideoSettingsCapabilities({fontPaths=[],signal}={}) {
  const fonts=await getVideoSettingsFontCatalog({fontPaths,signal});
  return sharedResourceRead('capabilities:'+JSON.stringify([...new Set(fontPaths)].sort()),signal,async sharedSignal=>{
    const stamp=await resourceStamp([ROOT],sharedSignal);
    if(capabilityIdentity?.stamp!==stamp){
      const identity=await rendererIdentity();
      sharedSignal.throwIfAborted();
      if(await resourceStamp([ROOT],sharedSignal)!==stamp)fail('RENDERER_CHANGED');
      capabilityIdentity={stamp,identity};
    }
    const media=await getVideoSettingsSampleAvailability({signal:sharedSignal});sharedSignal.throwIfAborted();
    const samples = [...media.samples];
    const layout = capabilityIdentity.identity.files.find(file => file.path === 'samples/cover-layout-sample.png');
    if (layout && media.status === 'AVAILABLE') samples.push({ sampleId: 'cover-layout-sample', label: '排版样图',
      provenance: 'BUNDLED_LAYOUT_EXAMPLE', source: { path: path.join(ROOT, layout.path), sha256: layout.sha256, kind: 'image' } });
    return {schemaVersion:1,...fonts,rendererIdentity:structuredClone(capabilityIdentity.identity),samples,sampleAvailability:{status:media.status,code:media.code}};
  });
}
export async function checkVideoFontCoverage(fonts,text,{signal,assertCurrent}) {
  const request=JSON.stringify({fonts,text});
  if(Buffer.byteLength(request)>128*1024)fail('FONT_COVERAGE_UNAVAILABLE');
  const check=async()=>{signal.throwIfAborted();await assertCurrent();};
  await check();const interpreter=await python();await verify(interpreter);
  for(const font of fonts){await verify(font);await check();}
  const run=await child(interpreter.path,['-I','-B',path.join(ROOT,'draw.py'),'fonts','--coverage-json',request],{signal});
  await check();await verify(interpreter);
  for(const font of fonts){await verify(font);await check();}
  if(run.exitCode!==0||run.error)fail('FONT_COVERAGE_UNAVAILABLE');
  let result;try{result=JSON.parse(run.stdout);}catch{fail('FONT_COVERAGE_UNAVAILABLE');}
  if(result?.schemaVersion!==1||!Array.isArray(result.fonts)||result.fonts.length!==fonts.length)fail('FONT_COVERAGE_UNAVAILABLE');
  return result.fonts;
}
/** Metadata cache only; actual preview/render still pins its selected media bytes. */
export async function getVideoSettingsSampleAvailability({signal}={}){
  return sharedResourceRead('sample-availability',signal,async sharedSignal=>{
    const roots=[path.join(ROOT,'samples')],stamp=await resourceStamp(roots,sharedSignal);
    const hit=sampleAvailabilityCache?.stamp===stamp;
    console.info('[HUIZUO_VIDEO_CACHE]',JSON.stringify({schemaVersion:1,correlationId:videoCorrelationId()??null,cache:'sample-availability',keyDigest:stamp,event:hit?'hit':sampleAvailabilityCache?'identity-changed':'cold'}));
    if(hit){recordPerformance('sample.cache-hit');return structuredClone(sampleAvailabilityCache.value);}
    recordPerformance('sample.full-check');const value=await loadDefaultMediaSamples();sharedSignal.throwIfAborted();
    if(await resourceStamp(roots,sharedSignal)!==stamp)fail('RESOURCE_CHANGED');
    if(value.status==='AVAILABLE')sampleAvailabilityCache={stamp,value};else sampleAvailabilityCache=undefined;
    return structuredClone(value);
  });
}
// User-supplied examples have separate pinned authorization/derivation records.
// Ark's existing unverified-source gate remains unchanged by this adapter.
export async function loadDefaultMediaSamples() {
  try {
    let filename = path.join(ROOT, 'samples/user-default-media.json');
    try { await fs.lstat(filename); }
    catch (error) { if (error.code !== 'ENOENT') throw error; filename = path.join(ROOT, 'samples/ark-default-media.json'); }
    if (await fs.realpath(filename) !== filename) fail('ARK_SAMPLE_RESOURCE_UNAVAILABLE');
    await pin(filename);
    const manifest = JSON.parse(await fs.readFile(filename, 'utf8'));
    if (manifest.schemaVersion !== (path.basename(filename) === 'user-default-media.json' ? 2 : 1)) fail('ARK_SAMPLE_MANIFEST_INVALID');
    const shape = validateDefaultMediaManifest(manifest, []);
    if (manifest.schemaVersion === 1) return shape;
    if (shape.code !== 'ARK_SAMPLE_RESOURCE_UNAVAILABLE') return shape;
    const resources = [manifest.source.evidence, manifest.distribution.evidence, manifest.media.image, manifest.media.video.file,
      ...Object.values(manifest.media.subtitleVariants ?? {}).map(video => video.file)];
    const verified = await Promise.all(resources.map(async ref => {
      const filename = path.join(ROOT, ref.path);
      if (await fs.realpath(filename) !== filename) fail('ARK_SAMPLE_RESOURCE_UNAVAILABLE');
      return { ...await pin(filename), path: ref.path };
    }));
    const result = validateDefaultMediaManifest(manifest, verified);
    return { ...result, samples: result.samples.map(sample => ({ ...sample,
      source: { path: path.join(ROOT, sample.source.path), sha256: sample.source.sha256, kind: sample.source.kind } })) };
  } catch { return {status:'UNAVAILABLE',code:'ARK_SAMPLE_RESOURCE_UNAVAILABLE',samples:[]}; }
}
function validateInput(input) {
  if(input?.schemaVersion!==1 || !['preview','final'].includes(input.mode)) fail('INVALID_RENDER_REQUEST');
  const snapshot=input.snapshot;
  if(!snapshot || typeof snapshot.id!=='string' || !snapshot.id || snapshot.sha256!==snapshotSha256(snapshot)) fail('SNAPSHOT_SHA_MISMATCH');
  if(input.mode==='final' && (['ownerKey','sessionId','taskId','workId','operationId','reservationId'].some(key=>typeof snapshot[key]!=='string' || !snapshot[key].trim())
    || !Number.isSafeInteger(snapshot.version) || snapshot.version<1 || !/^[a-f0-9]{64}$/.test(snapshot.defaultsRevision))) fail('FORMAL_SNAPSHOT_REQUIRED');
  if(!Array.isArray(snapshot.targets) || snapshot.targets.length<1 && !Array.isArray(input.reusedCovers) || snapshot.targets.length>32) fail('INVALID_TARGETS');
  const seen=new Set();
  let subtitleCount=0;
  for(const t of snapshot.targets) {
    if(!t || typeof t!=='object' || Array.isArray(t)) fail('INVALID_TARGET');
    if(t.kind==='subtitle') {
      if(Object.keys(t).some(key=>!['kind','ratio'].includes(key)) || ('ratio' in t && !['21:9','16:9','4:3','1:1','3:4','9:16'].includes(t.ratio))) fail('INVALID_TARGET');
      subtitleCount++;
    } else if(t.kind==='editing') {
      if(Object.keys(t).some(key=>key!=='kind')) fail('INVALID_TARGET');
    } else if(t.kind==='cover') {
      if(Object.keys(t).some(key=>!['kind','platform','orientation'].includes(key)) || typeof t.platform!=='string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(t.platform) || !['vertical','horizontal'].includes(t.orientation)) fail('INVALID_TARGET');
    } else fail('INVALID_TARGET');
    const key=JSON.stringify(sorted(t)); if(seen.has(key)) fail('DUPLICATE_TARGET'); seen.add(key);
    if(subtitleCount>1) fail('MULTIPLE_SUBTITLE_TARGETS');
  }
  if(!Array.isArray(snapshot.fonts) || snapshot.fonts.length>128) fail('INVALID_FONT_PINS');
  if(!['image','video'].includes(input.source?.kind)) fail('INVALID_SOURCE_KIND');
  if(typeof input.outputRoot!=='string' || !path.isAbsolute(input.outputRoot)) fail('INVALID_OUTPUT_ROOT');
  if(!input.content || typeof input.content!=='object') fail('INVALID_CONTENT');
  if(snapshot.targets.some(t=>t.kind==='editing') && !input.editing) fail('EDITING_SETTINGS_REQUIRED');
  if((input.editing || input.subtitleRevision || input.clip) && input.source.kind!=='video') fail('EDIT_VIDEO_REQUIRED');
}
async function safeArtifact(outputRoot, artifact) {
  const relative=artifact.path;
  if(typeof relative!=='string' || !relative || path.isAbsolute(relative) || relative.split(/[\\/]/).some(p=>!p || p==='.' || p==='..')) fail('ARTIFACT_PATH_INVALID');
  let current=outputRoot;
  for(const piece of relative.split('/')) {current=path.join(current,piece);if((await fs.lstat(current)).isSymbolicLink()) fail('ARTIFACT_SYMLINK');}
  const actual=await pin(current);
  if(actual.sha256!==artifact.sha256) fail('ARTIFACT_SHA_MISMATCH');
}
async function completedStages(outputRoot,frozen,requestFileSha256,check=()=>{}) {
  const names=(await fs.readdir(outputRoot)).filter(name=>/^render-stage-\d{2}\.json$/.test(name)).sort();
  if(names.length>32)fail('RESULT_BINDING_MISMATCH');
  const stages=[];
  for(const name of names) {
    check();
    const filename=path.join(outputRoot,name),evidence=await pin(filename,check),raw=await fs.readFile(filename);
    if(evidence.sha256!==createHash('sha256').update(raw).digest('hex'))fail('RESULT_BINDING_MISMATCH');
    const stage=JSON.parse(raw);
    if(stage.status!=='RENDERED_LOCAL'||stage.mode!==frozen.mode||stage.snapshotId!==frozen.snapshot.id
      ||stage.snapshotSha256!==frozen.snapshot.sha256||stage.sourceSha256!==frozen.source.sha256
      ||stage.requestSha256!==frozen.requestSha256||stage.requestFileSha256!==requestFileSha256
      ||!Array.isArray(stage.artifacts))fail('RESULT_BINDING_MISMATCH');
    for(const artifact of stage.artifacts) {check();await safeArtifact(outputRoot,artifact);}
    stages.push({...stage,evidence});
  }
  check();return stages;
}
/** Retain completed worker stages after this owned operation stopped before work registration. */
export async function retainStoppedRender(input,check) {
  const requestPath=path.join(input.outputRoot,'render-request.json');
  let request;
  try {request=await pin(requestPath,check);} catch(error) {if(error.code==='ENOENT')return;throw error;}
  const raw=await fs.readFile(requestPath),frozen=JSON.parse(raw);
  if(request.sha256!==createHash('sha256').update(raw).digest('hex')||frozen.requestSha256!==renderRequestSha256(input)
    ||frozen.requestSha256!==renderRequestSha256(frozen))fail('RESULT_BINDING_MISMATCH');
  const mediaStages=await completedStages(input.outputRoot,frozen,request.sha256,check);
  if(!mediaStages.length)return;
  const binding={status:'FAILED_NOT_ACCEPTED',code:'RENDER_CANCELLED',snapshotId:frozen.snapshot.id,
    snapshotSha256:frozen.snapshot.sha256,requestSha256:frozen.requestSha256,requestFileSha256:request.sha256};
  const filename=path.join(input.outputRoot,'render-failure.json');
  check();
  try {await fs.writeFile(filename,JSON.stringify({...binding,message:'RENDER_CANCELLED',stage:'registration'})+'\n',
    {flag:'wx',mode:0o600});} catch(error) {if(error.code!=='EEXIST')throw error;}
  const evidence=await pin(filename,check);
  const failureBytes=await fs.readFile(filename);
  if(evidence.sha256!==createHash('sha256').update(failureBytes).digest('hex'))fail('RESULT_BINDING_MISMATCH');
  const renderFailure=JSON.parse(failureBytes);
  if(!renderFailure||Object.entries(binding).some(([key,value])=>renderFailure[key]!==value))return;
  check();
  return {details:{mediaStages,renderFailure:{...renderFailure,evidence}}};
}
export function requiresVideoExecution(input) {
  return input.source.kind === 'video' && !!(input.editing || input.clip || input.subtitleRevision || input.snapshot.targets.some(target => ['editing', 'subtitle'].includes(target.kind)));
}
function preparationSha256(input) { const { execution: _execution, ...body } = input; return renderRequestSha256(body); }
// Read only bounded format metadata from the already pinned source. Decoding remains the worker's job.
async function imageDimensions(source, identity, check) {
  const fd=await fs.open(source.path,constants.O_RDONLY|constants.O_NOFOLLOW);
  let header;
  try {
    check();const before=await fd.stat();check();
    if(!sameFileIdentity(identity,before))fail('RESOURCE_CHANGED');
    header=Buffer.alloc(Math.min(before.size,1048576));
    let offset=0;
    while(offset<header.length) {
      const {bytesRead}=await fd.read(header,offset,header.length-offset,offset);check();
      if(!bytesRead)fail('RESOURCE_CHANGED');offset+=bytesRead;
    }
    const after=await fd.stat();check();
    if(!sameFileIdentity(identity,after))fail('RESOURCE_CHANGED');
  } finally { await fd.close(); }
  const current=await fs.lstat(source.path);check();
  if(!sameFileIdentity(identity,current))fail('RESOURCE_CHANGED');
  let width,height;
  if(header.length>=33 && header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    && header.readUInt32BE(8)===13 && header.toString('ascii',12,16)==='IHDR') {
    width=header.readUInt32BE(16);height=header.readUInt32BE(20);
  } else if(header.length>=4 && header.readUInt16BE(0)===0xffd8) {
    let offset=2;
    while(offset<header.length) {
      if(header[offset++]!==0xff)break;
      while(header[offset]===0xff)offset++;
      const marker=header[offset++];
      if(marker===0xda||marker===0xd9||marker===undefined)break;
      if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
      if(offset+2>header.length)break;
      const length=header.readUInt16BE(offset);
      if(length<2||offset+length>header.length)break;
      if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
        if(length<8||header[offset+7]<1||header[offset+7]>4||length!==8+3*header[offset+7])break;
        height=header.readUInt16BE(offset+3);width=header.readUInt16BE(offset+5);break;
      }
      offset+=length;
    }
  } else if(header.length>=25 && header.toString('ascii',0,4)==='RIFF' && header.toString('ascii',8,12)==='WEBP'
    && header.readUInt32LE(4)+8===identity.size) {
    const type=header.toString('ascii',12,16),length=header.readUInt32LE(16);
    if(length+20+(length%2)<=identity.size) {
      if(type==='VP8X' && length===10 && header.length>=30) {
        width=header.readUIntLE(24,3)+1;height=header.readUIntLE(27,3)+1;
      } else if(type==='VP8 ' && length>=10 && header.length>=30 && header.subarray(23,26).equals(Buffer.from([157,1,42]))) {
        width=header.readUInt16LE(26)&0x3fff;height=header.readUInt16LE(28)&0x3fff;
      } else if(type==='VP8L' && length>=5 && header[20]===0x2f) {
        const bits=header.readUInt32LE(21);width=(bits&0x3fff)+1;height=((bits>>>14)&0x3fff)+1;
      }
    }
  }
  validateImageSource(width,height,identity.size);
  return {width,height,durationSeconds:null};
}
function transcriptPins(input) {
  return [...(input.content.transcripts ?? []), ...(input.content.wav ? [input.content.wav] : []),
    ...(input.pauseAsr ? [...input.pauseAsr.transcripts, input.pauseAsr.wav] : [])];
}
// The Host runs expensive read-only checks before freezing execution.remainingTimeoutMs.
export async function prepareVideoSettings(input, { check = () => {} } = {}) {
  validateInput(input); assertEditingColorSupported(input); check();
  const frozen = JSON.parse(JSON.stringify(input));
  const renderer = await rendererIdentity(true); check();
  if (JSON.stringify(sorted(renderer.identity)) !== JSON.stringify(sorted(frozen.snapshot.rendererIdentity))) fail('RENDERER_IDENTITY_CHANGED');
  const musicRef=frozen.editing?.audio?.music?.mode==='selected' ? frozen.editing.audio.music.resource : null;
  const refs = [frozen.source, ...frozen.snapshot.fonts, ...transcriptPins(frozen), ...(musicRef ? [musicRef] : []),
    ...((frozen.source.kind === 'video' || frozen.snapshot.targets.some(t => t.kind === 'subtitle')) ? [frozen.runtime.ffmpeg, frozen.runtime.ffprobe] : [])];
  const identities = renderer.identities;
  for (const ref of refs) {
    const before = await fs.lstat(ref.path); check();
    if(ref===frozen.source&&frozen.source.kind==='image'&&before.size>imageSourceLimits.maxBytes)fail('EDIT_SOURCE_PROBE_FAILED');
    await verify(ref); check();
    const after = await fs.lstat(ref.path); check();
    if (!sameFileIdentity(before, after)) fail('RESOURCE_CHANGED');
    identities.push(fileIdentity(ref.path, after));
  }
  const interpreter=await python(); check();
  let words = frozen.content.subtitleCues ?? [];
  const transcripts = frozen.content.transcripts ?? [];
  if (transcripts.length) {
    words = [];
    for (const ref of transcripts) {
      const value=JSON.parse(await fs.readFile(ref.path,'utf8')); check();
      if(!Array.isArray(value.words)) fail('INVALID_TRANSCRIPT');
      for (const word of value.words) words.push(word);
      const before=identities.find(row=>row.path===ref.path);const after=await fs.lstat(ref.path);check();
      if(!before||!sameFileIdentity(before,after))fail('RESOURCE_CHANGED');
    }
  }
  const duration=frozen.snapshot.ingest?.clock?.durationSeconds??frozen.snapshot.sourceInspection?.durationSeconds;
  const cueUpperBound=words.length ? subtitleCueUpperBound(frozen,words,duration)
    : frozen.mode==='preview'&&frozen.snapshot.targets.some(t=>t.kind==='subtitle')?1:0;
  const sourceIdentity=identities.find(row=>row.path===frozen.source.path);
  const sourceBytes=sourceIdentity?.size;
  const dimensions=frozen.source.kind==='image' ? await imageDimensions(frozen.source,sourceIdentity,check) : {};
  const transcriptBytes=transcripts.reduce((sum,ref)=>sum+(identities.find(row=>row.path===ref.path)?.size??0),0);
  check();
  return Object.freeze({ inputSha256: preparationSha256(frozen), interpreter: Object.freeze(interpreter), identities, diskInputs:{sourceKind:frozen.source.kind,sourceSha256:frozen.source.sha256,...dimensions,sourceBytes,transcriptBytes,cueUpperBound} });
}
export async function renderVideoSettings(input,{signal,remainingTimeoutMs,preparation,freeze,onProcess,diskReceipt,writerControl,writerOptions}={}) {
  validateInput(input);
  if (typeof freeze !== 'function' || requiresVideoExecution(input) && (!preparation || typeof remainingTimeoutMs !== 'function')) fail('INVALID_RENDER_EXECUTION');
  if (input.execution !== undefined) {
    if (!input.execution || typeof input.execution !== 'object' || Array.isArray(input.execution)) fail('INVALID_RENDER_EXECUTION');
    const e = input.execution;
    if (Object.keys(e).sort().join(',') !== (e.progressTimeoutMs===undefined?'budgetMs,remainingTimeoutMs,schemaVersion,scratchRoot':'budgetMs,progressTimeoutMs,remainingTimeoutMs,schemaVersion,scratchRoot') || e.schemaVersion !== 1 || e.scratchRoot !== 'tmp'
      || !Number.isSafeInteger(e.budgetMs) || e.budgetMs <= 0 || e.budgetMs > 2700000
      || !Number.isSafeInteger(e.remainingTimeoutMs) || e.remainingTimeoutMs <= 0 || e.remainingTimeoutMs > e.budgetMs
      || e.progressTimeoutMs!==undefined&&(!Number.isSafeInteger(e.progressTimeoutMs)||e.progressTimeoutMs<1||e.progressTimeoutMs>Math.min(300000,e.budgetMs))
      || typeof remainingTimeoutMs !== 'function') fail('INVALID_RENDER_EXECUTION');
  }
  const remaining = () => {
    if (signal?.aborted) fail('RENDER_CANCELLED');
    if (typeof remainingTimeoutMs !== 'function') return 600000;
    const value = remainingTimeoutMs();
    if (!Number.isSafeInteger(value) || value <= 0) fail('RENDER_TIMEOUT', 'HOST_BEFORE_WORKER', {stage:'editing'});
    return value;
  };
  let frozen=JSON.parse(JSON.stringify(input));
  const prepared = preparation ?? await prepareVideoSettings(frozen, { check: remaining }); remaining();
  if (prepared.inputSha256 !== preparationSha256(frozen)) fail('RENDER_REQUEST_CHANGED');
  for (const before of prepared.identities) {
    const after = await fs.lstat(before.path); remaining();
    if (!sameFileIdentity(before, after)) fail('RESOURCE_CHANGED');
  }
  const interpreter=prepared.interpreter, executable=interpreter.path;
  const musicRef=frozen.editing?.audio?.music?.mode==='selected' ? frozen.editing.audio.music.resource : null;
  const outputRoot=path.resolve(frozen.outputRoot);
  const parent=await fs.realpath(path.dirname(outputRoot)); remaining();
  if(parent!==path.dirname(outputRoot)) fail('OUTPUT_PARENT_ALIAS');
  try {await fs.mkdir(outputRoot,{mode:0o700}); remaining();}
  catch(error) {
    if(error.code!=='EEXIST') throw error;
    const stat=await fs.lstat(outputRoot); remaining();
    if(!stat.isDirectory() || stat.isSymbolicLink()) fail('OUTPUT_EXISTS');
    const names = await fs.readdir(outputRoot); remaining();
    for(const name of names) {
      if(name!=='snapshot.json') fail('OUTPUT_EXISTS');
      await pin(path.join(outputRoot,name)); remaining();
      const value=JSON.parse(await fs.readFile(path.join(outputRoot,name),'utf8')); remaining();
      if(JSON.stringify(sorted(value))!==JSON.stringify(sorted(frozen.snapshot))) fail('OUTPUT_BINDING_MISMATCH');
    }
  }
  // Exclusive request/result files retain failures and never overwrite an earlier version.
  let claimed=false;
  try {
    // The last expensive interpreter and source/grant checks precede measuring the saved remainder.
    const interpreterBefore=await fs.lstat(interpreter.path); remaining();
    await verify(interpreter); remaining();
    const interpreterAfter=await fs.lstat(interpreter.path); remaining();
    if (!sameFileIdentity(interpreterBefore, interpreterAfter)) fail('RESOURCE_CHANGED');
    const launchIdentities=[...prepared.identities,fileIdentity(interpreter.path,interpreterAfter)];
    const checkPrepared=()=>{ remaining(); for(const before of launchIdentities) { if(!sameFileIdentity(before,lstatSync(before.path)) || realpathSync(before.path)!==before.path) fail('RESOURCE_CHANGED'); } remaining(); };
    await freeze(checkPrepared); remaining();
    checkPrepared();
    if (prepared.inputSha256 !== preparationSha256(input)) fail('RENDER_REQUEST_CHANGED');
    frozen=JSON.parse(JSON.stringify(input));
    if (requiresVideoExecution(input)) {
      const e=input.execution;
      if (!e || Object.keys(e).sort().join(',') !== (e.progressTimeoutMs===undefined?'budgetMs,remainingTimeoutMs,schemaVersion,scratchRoot':'budgetMs,progressTimeoutMs,remainingTimeoutMs,schemaVersion,scratchRoot') || e.schemaVersion!==1 || e.scratchRoot!=='tmp'
        || !Number.isSafeInteger(e.budgetMs) || e.budgetMs<=0 || e.budgetMs>2700000 || !Number.isSafeInteger(e.remainingTimeoutMs) || e.remainingTimeoutMs<=0 || e.remainingTimeoutMs>e.budgetMs || e.progressTimeoutMs!==undefined&&(!Number.isSafeInteger(e.progressTimeoutMs)||e.progressTimeoutMs<1||e.progressTimeoutMs>Math.min(300000,e.budgetMs))) fail('INVALID_RENDER_EXECUTION');
    }
    frozen.requestSha256=renderRequestSha256(frozen);
    const requestPath=path.join(outputRoot,'render-request.json');
    const requestBytes=JSON.stringify(frozen,null,2)+'\n';
    const requestFileSha256=createHash('sha256').update(requestBytes).digest('hex');
    remaining();
    await fs.writeFile(requestPath,requestBytes,{flag:'wx',mode:0o600});
    claimed=true;
    remaining();
    const stageStarted=performance.now();
    if (!writerControl || !writerOptions || !frozen.execution) fail('EDIT_WRITER_CONTROL_INVALID');
    const run=await writerControl.launch({runRoot:outputRoot,kind:'settings',request:{path:requestPath,bytes:Buffer.byteLength(requestBytes),sha256:requestFileSha256},workerExecution:frozen.execution,
      ownerKey:frozen.snapshot.ownerKey,operationId:frozen.snapshot.operationId,recordRoot:writerOptions.recordRoot,
      signal,check:async()=>{remaining();await writerOptions.assertCurrent();remaining();},remaining,onLifecycle:onProcess,onDiskSettlement:writerOptions.onDiskSettlement});
    await fs.writeFile(path.join(outputRoot,'process.json'),JSON.stringify({...run,interpreter,...(diskReceipt ? {disk:diskReceipt()} : {}),...(frozen.execution ? {execution:{...frozen.execution,elapsedMs:performance.now()-stageStarted,stage:'SETTINGS_WORKER',timedOut:run.error==='RENDER_TIMEOUT'}}:{})},null,2)+'\n',{flag:'wx',mode:0o600});
    await verify(interpreter);
    if(run.error || run.exitCode!==0) {
      let editingFailure, renderFailure;
      if(!run.error) {
        try { editingFailure=JSON.parse(await fs.readFile(path.join(outputRoot,'editing-failure.json'),'utf8')); }
        catch(error) { if(error.code!=='ENOENT') throw error; }
        try { renderFailure=JSON.parse(await fs.readFile(path.join(outputRoot,'render-failure.json'),'utf8')); }
        catch(error) { if(error.code!=='ENOENT') throw error; }
      }
      const mediaStages=await completedStages(outputRoot,frozen,requestFileSha256);
      if(renderFailure && (renderFailure.requestSha256!==frozen.requestSha256 || renderFailure.requestFileSha256!==requestFileSha256
        || renderFailure.snapshotId!==frozen.snapshot.id || renderFailure.snapshotSha256!==frozen.snapshot.sha256)) fail('RESULT_BINDING_MISMATCH');
      if(mediaStages.length) {
        await verify(frozen.source);
        for(const ref of [...frozen.snapshot.fonts,...transcriptPins(frozen)]) await verify(ref);
        if(musicRef) await verify(musicRef);
        if(frozen.source.kind==='video' || frozen.snapshot.targets.some(t=>t.kind==='subtitle')) {
          await verify(frozen.runtime.ffmpeg); await verify(frozen.runtime.ffprobe);
        }
        if(JSON.stringify(sorted(await rendererIdentity()))!==JSON.stringify(sorted(frozen.snapshot.rendererIdentity))) fail('RENDERER_IDENTITY_CHANGED');
      }
      let fontDetails;
      if(!editingFailure && renderFailure?.code==='FONT_MISSING_GLYPHS') {
        try {fontDetails=JSON.parse(renderFailure.message.split(': ').slice(1).join(': '));} catch { /* Keep the original failure when no structured choice is available. */ }
      }
      const details={...(fontDetails && typeof fontDetails==='object' && !Array.isArray(fontDetails) ? {...fontDetails,fontField:'fontId'}:{}),...editingFailure?.details,...(renderFailure?.details??{}),...(mediaStages.length?{mediaStages}:{}),...(renderFailure?{renderFailure:{...renderFailure,evidence:await pin(path.join(outputRoot,'render-failure.json'))}}:{})};
      const dependencyCode=run.stderr.match(/^(MEDIA_(?:PYTHON39_ISOLATED_REQUIRED|PYTHON_BINDING_MISMATCH|PILLOW_ABI_UNAVAILABLE|PILLOW_BINDING_MISMATCH|DEPENDENCY_UNAVAILABLE))(?::|$)/m)?.[1];
      fail(run.error ?? editingFailure?.code ?? renderFailure?.code ?? dependencyCode ?? 'RENDER_FAILED',editingFailure?.message ?? renderFailure?.message ?? run.stderr.trim(),details);
    }
    const result=JSON.parse(await fs.readFile(path.join(outputRoot,'render-result.json'),'utf8'));
    if(result.status!=='RENDERED_LOCAL' || result.snapshotId!==frozen.snapshot.id || result.snapshotSha256!==frozen.snapshot.sha256 || result.sourceSha256!==frozen.source.sha256) fail('RESULT_BINDING_MISMATCH');
    if(result.requestSha256!==frozen.requestSha256 || result.requestFileSha256!==requestFileSha256) fail('RESULT_REQUEST_BINDING_MISMATCH');
    if(!Array.isArray(result.artifacts) || result.artifacts.length===0) fail('RENDER_NO_ARTIFACT');
    for(const artifact of result.artifacts) await safeArtifact(outputRoot,artifact);
    await verify(frozen.source);
    for(const ref of frozen.snapshot.fonts) await verify(ref);
    for(const ref of transcriptPins(frozen)) await verify(ref);
    if(musicRef) await verify(musicRef);
    if(frozen.source.kind==='video' || frozen.snapshot.targets.some(t=>t.kind==='subtitle')) {
      await verify(frozen.runtime.ffmpeg); await verify(frozen.runtime.ffprobe);
    }
    if(JSON.stringify(sorted(await rendererIdentity()))!==JSON.stringify(sorted(frozen.snapshot.rendererIdentity))) fail('RENDERER_IDENTITY_CHANGED');
    remaining();
    if(signal?.aborted) fail('RENDER_CANCELLED');
    if(frozen.mode==='final') {
      if(typeof writerOptions.confirmArtifacts!=='function')fail('ARTIFACT_PUBLICATION_REQUIRED');
      await writerOptions.confirmArtifacts({recordId:run.writerControl?.recordId,result,request:frozen});remaining();
    }
    return {...result,evidence:await pin(path.join(outputRoot,'render-result.json'))};
  } catch(error) {
    if(claimed) await fs.writeFile(path.join(outputRoot,'failure.json'),JSON.stringify({status:'FAILED_NOT_ACCEPTED',snapshotId:frozen.snapshot.id,error:String(error),code:error.code,details:error.details},null,2)+'\n',{flag:'wx',mode:0o600}).catch(()=>{});
    throw error;
  }
}
