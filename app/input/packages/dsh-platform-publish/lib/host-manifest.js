import { AsyncLocalStorage } from 'node:async_hooks';
import { constants } from 'node:fs';
import { open, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { PlatformBridgeError, bytesDigest, canonicalDigest } from './contracts.js';

import { wechatRenderCopySource, copyAssetText, assertPublishCopyFields, checkCopyLimits, copyLimitError, readStructuredPublishCopy } from './publish-copy.js';
import { publicationModeFromChoice } from './publication-mode.js';
import { PLATFORMS } from './platform-registry.js';

export function readWorkCardDraft(message) {
  const lines=String(message).trim().split(/\r?\n/);
  if(!['请修改以下作品的发布内容，只生成发布预览，暂不发布。','Please update the publication details for this work. Only prepare a preview. Do not publish yet.'].includes(lines[0]))return null;
  const work=/^(?:视频作品|Video work) (.+) \(([^()\s]+)\) · V([1-9]\d*)$/.exec(lines[1]??'');
  const name=/^(?:发布|Publishing)[：:]\s*(.+)$/.exec(lines[2]??'')?.[1];
  const platform=({抖音:'douyin',视频号:'wechat_channels',微信视频号:'wechat_channels',快手:'kuaishou'})[name]??name;
  const title=/^(?:短标题|标题|Short title|Title)[：:](.*)$/.exec(lines[3]??'')?.[1]?.trim();
  const lead=platform==='douyin'?/^(?:首句|Lead)[：:](.*)$/.exec(lines[4]??'')?.[1]?.trim():undefined;
  const body=/^(?:正文|Description)[：:]([\s\S]*)$/.exec(lines.slice(lead===undefined?4:5,-2).join('\n'))?.[1]?.trim();
  const account=/^(?:账号|Account)[：:](.*)$/.exec(lines.at(-2)??'')?.[1]?.trim();
  const scope=/^(?:可见范围|Visibility)[：:](.*)$/.exec(lines.at(-1)??'')?.[1]?.trim();
  if(!work||!PLATFORMS.includes(platform)||account===undefined||scope===undefined)
    throw new PlatformBridgeError('PUBLICATION_DRAFT_INVALID','请保留作品版本、平台、账号与可见范围字段',400);
  const visibility=({'公开':'PUBLIC','仅自己可见':'ONLY_SELF','私密':'ONLY_SELF'})[scope]??scope;
  if(visibility)publicationModeFromChoice(platform,{visibility});
  const copy={title,description:body,...(lead?{lead}:{})};
  assertPublishCopyFields(copy,platform);
  const issues=checkCopyLimits(platform,{...copy,...(platform==='wechat_channels'?{short_title:title}:{})}).filter(i=>i.severity!=='warn');
  if(issues.length)throw copyLimitError(issues);
  return {workId:work[2],displayId:work[1],version:Number(work[3]),platform,copy,account,visibility};
}

// Split off the literal title before resolving platform or version references.
export function readTitleEdit(message){
  const command=String(message).trim();
  const edit=/(?:(?:短标题|标题)\s*(?:请)?(?:修改为|修改成|改为|改成|换为|换成|设为|更新为)|(?:修改|更改|调整|改)(?:一下)?(?:短标题|标题)\s*(?:为|成|[:：]))\s*[:：]?\s*/u.exec(command);
  if(!edit)return null;
  const before=command.slice(0,edit.index);
  if(/[“「『《"'？?]|引用|举例|例如|比如|如果|假设|解释|是否|如何|怎么/u.test(before)||
    /不要|不用|不必|无需|暂不|请勿|禁止|别/u.test(before.split(/[，,。；;\n]/u).at(-1)))return null;
  const value=command.slice(edit.index+edit[0].length);
  const literal=/^(?:「([^」]+)」|『([^』]+)』|“([^”]+)”|"([^"]+)"|《([^》]+)》)/u.exec(value);
  if(!literal&&/^[「『“"《]/u.test(value))return null;
  const text=literal?literal.slice(1).find(x=>x!==undefined):value.split(/[，,。；;\n]/u)[0];
  const after=value.slice(literal?literal[0].length:text.length);
  if(!text.trim()||/[?？]|^(?:吗|么)/u.test(after)||!literal&&/[?？]|[吗么]$/u.test(text))return null;
  return {scope:before+' '+after,title:text.trim()};
}

// The original receipt owns every media path. Only one platform's named copy,
// account and visibility can differ in a dialogue revision.
export function matchesWorkCardManifest(base,edited,platform){
  const row=edited.platforms?.[platform],original=base.platforms?.[platform];
  if(!original||!row||!hash(row.copy?.sha256)||row.copy.path!=='dialogue-copy-'+row.copy.sha256+'.json')return false;
  const expected=structuredClone(base);
  for(const key of ['copy','account','visibility']){
    if(Object.hasOwn(row,key))expected.platforms[platform][key]=row[key];
    else delete expected.platforms[platform][key];
  }
  if(platform==='wechat_channels' && original.short_title_status==='NEEDS_INPUT' && !Object.hasOwn(row,'short_title_status'))
    delete expected.platforms[platform].short_title_status;
  return canonicalDigest(expected)===canonicalDigest(edited);
}

// A durable reference to an existing work version, never an encoded arbitrary
// filesystem root. Only the native Host handoff (or original read-only receipt
// reader) may resolve it. No second publisher, file copy or publication ID.
export const HOST_MANIFEST_PREFIX = '__huizuo_work_manifest__/';
const identity = value => value?.[Symbol.for('cordis.original')] ?? value;
const reject = () => { throw new PlatformBridgeError('DIRECT_PUBLISH_MANIFEST_PATH_INVALID', '清单未绑定当前任务的已授权作品版本', 400); };
const hash = value => /^[a-f0-9]{64}$/.test(value ?? '');
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 300 && !/[\x00-\x1f\x7f]/.test(value);
export const encodeHostManifestReference = row => HOST_MANIFEST_PREFIX + Buffer.from(JSON.stringify(row)).toString('base64url') + '.json';

async function bytesAt(path) {
  if (!isAbsolute(path) || resolve(path) !== path || await realpath(path) !== path) reject();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > 1048576) reject();
    const bytes = await file.readFile(), after = await file.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) reject();
    return bytes;
  } finally { await file.close(); }
}

export function contentWithoutModes(value) {
  const copy = structuredClone(value);
  delete copy.publication_modes;
  for (const plan of Object.values(copy.platforms ?? {}))
    for (const key of ['schedule','visibility','schedule_policy','schedule_frozen_at']) delete plan[key];
  return copy;
}

export function createHostManifestAccess(ctx, sessionAuthority, isClosed) {
  const scope = new AsyncLocalStorage();
  async function resolveReference(reference, frozenBytes = null) {
    if (!reference.startsWith(HOST_MANIFEST_PREFIX)) return null;
    const active = scope.getStore();
    if (!active || isClosed() || !active.readOnly && active.reference !== reference) reject();
    let row;
    try { row = JSON.parse(Buffer.from(reference.slice(HOST_MANIFEST_PREFIX.length, -5), 'base64url').toString()); } catch { reject(); }
    if (!Array.isArray(row) || row.length !== 6 || encodeHostManifestReference(row) !== reference) reject();
    const [sessionId, taskId, workId, version, fileName, sha256] = row;
    if (![sessionId, taskId, workId, fileName].every(text) || !Number.isSafeInteger(version) || version < 1
      || fileName !== basename(fileName) || /[\\/]/.test(fileName) || !hash(sha256)) reject();
    const works = ctx.get('videoWorks'), paths = ctx.get('videoSettingsBindings');
    if (typeof works?.getBoundExecution !== 'function' || typeof paths?.assertContentReadPath !== 'function') reject();
    const read = works.getBoundExecution, allowPath = paths.assertContentReadPath;
    const check = () => {
      if (isClosed() || identity(ctx.get('videoWorks')) !== identity(works) || identity(ctx.get('videoSettingsBindings')) !== identity(paths)
        || works.getBoundExecution !== read || paths.assertContentReadPath !== allowPath) reject();
      active.signal?.throwIfAborted(); active.member?.assertCurrent();
    };
    check();
    const task = { sessionId, taskId }, bound = await read.call(works, task, version, { sessionId }, active.signal);
    check();
    const receipt = bound?.receipt, reservation = bound?.reservation;
    if (bound?.status !== 'COMPLETED' || canonicalDigest(bound.task) !== canonicalDigest(task)
      || typeof bound.authority?.check !== 'function' || typeof bound.authority?.assertCurrent !== 'function'
      || receipt?.schema_version !== 'baishang-video-settings-render.v1'
      || receipt.session_id !== sessionId || receipt.task_id !== taskId || receipt.work_id !== workId || receipt.version !== version
      || reservation?.workId !== workId || reservation.version !== version || reservation.operationId !== receipt.operation_id
      || !text(receipt.operation_id) || !text(receipt.reservation_id) || reservation.reservationId !== receipt.reservation_id
      || !hash(receipt.manifest_sha256) || !isAbsolute(receipt.output_root ?? '') || resolve(receipt.output_root) !== receipt.output_root
      || !text(receipt.manifest_path) || basename(receipt.manifest_path) !== receipt.manifest_path) reject();
    const original = join(receipt.output_root, receipt.manifest_path), path = join(receipt.output_root, fileName);
    const assertCurrent = async () => { check(); await bound.authority.assertCurrent(); check(); bound.authority.check(); };
    await assertCurrent();
    const sealedRead = active.readOnly && frozenBytes !== null;
    paths.assertContentReadPath(original, {allowMissing:sealedRead}); paths.assertContentReadPath(path, {allowMissing:sealedRead});
    const bytes = frozenBytes ?? await bytesAt(path);
    if (bytesDigest(bytes) !== sha256) reject();
    if (path === original) {
      if (sha256 !== receipt.manifest_sha256) reject();
    } else {
      // Host visibility/schedule choices are a new sibling manifest with the
      // original content unchanged. The original render receipt stays intact.
      const draft=/^manifest\.dialogue-(douyin|wechat_channels|kuaishou)-([a-f0-9]{12})\.json$/.exec(fileName);
      if(draft?draft[2]!==sha256.slice(0,12):fileName!==basename(original).replace(/\.json$/i,'')+'.modes-'+sha256.slice(0,12)+'.json')reject();
      if(!sealedRead){
        const base=await bytesAt(original), previous=JSON.parse(base),next=JSON.parse(bytes);
        if(bytesDigest(base)!==receipt.manifest_sha256||(draft?!matchesWorkCardManifest(previous,next,draft[1])
          :canonicalDigest(contentWithoutModes(previous))!==canonicalDigest(contentWithoutModes(next))))reject();
      }
    }
    await assertCurrent();
    return { path, bytes, assertCurrent, assertAssetPath: path => paths.assertContentReadPath(path),
      workRevision: structuredClone({task,workId,version,baseVersion:receipt.redo_of_version??null,request:bound.identities?.workActionRequest??null,
        ...(hash(bound.snapshot?.ingest?.originalSource?.sha256)?{sourceSha256:bound.snapshot.ingest.originalSource.sha256}:{})}) };
  }
  return Object.freeze({
    resolve: resolveReference,
    assertCurrent: () => scope.getStore()?.current?.(),
    // A model-direct publish tool keeps the absolute path the produce tool returned, and its
    // arguments are not rewritten at that boundary. Only the one path this scope already proved
    // for the current task translates to its reference; every other absolute path stays rejected.
    translateAbsolute(path) {
      const active = scope.getStore();
      if (!active || typeof active.reference !== 'string' || typeof active.path !== 'string') return null;
      if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || active.path !== path) return null;
      return active.reference;
    },
    readOnly: run => scope.run({ readOnly:true }, run),
    async readWorkDraft(pin, platform) {
      const {sessionId,taskId,workId,version,sha256}=pin.binding;
      return this.readOnly(async()=>{
        const loaded=await resolveReference(encodeHostManifestReference([sessionId,taskId,workId,version,basename(pin.path),sha256]));
        if(loaded.path!==pin.path)reject();
        const row=JSON.parse(loaded.bytes).platforms?.[platform],copy=row?.copy;
        if(!copy||!hash(copy.sha256)||copy.path!=='dialogue-copy-'+copy.sha256+'.json')reject();
        const path=join(dirname(loaded.path),copy.path);
        loaded.assertAssetPath(path);
        const bytes=await bytesAt(path);
        if(bytesDigest(bytes)!==copy.sha256)reject();
        const {title,description}=readStructuredPublishCopy(platform,copyAssetText(copy,bytes),{validatePublication:false});
        await loaded.assertCurrent();
        return {title,description,account:row.account??null,turn:pin.turn};
      });
    },
    async prepareWorkDraft(draft,exec) {
      const sessionId=exec.agent.session.id, works=ctx.get('videoWorks');
      const selected=await works.getBoundExecution(draft.workId,draft.version,{sessionId},exec.signal);
      if(selected?.task?.sessionId!==sessionId||selected.reservation?.displayId!==draft.displayId||selected.status!=='COMPLETED')reject();
      const receipt=selected.receipt, original=join(receipt.output_root,receipt.manifest_path);
      const binding={...selected.task,workId:draft.workId,version:draft.version,sha256:receipt.manifest_sha256};
      const previous=draft.previous;
      if(previous&&(previous.binding.sessionId!==sessionId||previous.binding.taskId!==selected.task.taskId||
        previous.binding.workId!==draft.workId||previous.binding.version!==draft.version||
        !basename(previous.path).startsWith('manifest.dialogue-'+draft.platform+'-')))reject();
      return this.withManifest(previous?.path??original,exec,previous?.binding??binding,async ref=>{
        const loaded=await resolveReference(ref),manifest=JSON.parse(loaded.bytes),row=manifest.platforms?.[draft.platform];
        if(!row||!manifest.video)reject();
        let editedCopy=draft.copy;
        if(draft.title!==undefined){
          const source=row.copy??manifest.platform_copy?.[draft.platform]??wechatRenderCopySource(manifest,draft.platform);
          if(!source)throw new PlatformBridgeError('PUBLICATION_COPY_MISSING','这版作品还没有该平台的文案，无法继承正文。',400);
          const copyPath=resolve(dirname(original),source.path);
          loaded.assertAssetPath(copyPath);
          const priorBytes=await bytesAt(copyPath);
          if(bytesDigest(priorBytes)!==source.sha256)reject();
          editedCopy=JSON.parse(copyAssetText(source,priorBytes));
          const key=draft.platform==='wechat_channels'&&editedCopy.short_title!=null?'short_title':
            draft.platform==='wechat_channels'&&editedCopy.shortTitle!=null?'shortTitle':'title';
          editedCopy[key]=draft.title;
        }
        const copy=Buffer.from(JSON.stringify(editedCopy)),copyHash=bytesDigest(copy);
        if(draft.title!==undefined || draft.platform==='wechat_channels' && row.short_title_status==='NEEDS_INPUT'){
          const fields=readStructuredPublishCopy(draft.platform,copy.toString('utf8'));
          const issues=checkCopyLimits(draft.platform,{...fields,short_title:fields.title}).filter(i=>i.severity!=='warn');
          if(issues.length)throw copyLimitError(issues);
          if(draft.platform==='wechat_channels')delete row.short_title_status;
        }
        row.copy={path:'dialogue-copy-'+copyHash+'.json',sha256:copyHash};
        if(draft.account)row.account=draft.account;else if(draft.account!==undefined)delete row.account;
        if(draft.visibility)row.visibility=draft.visibility;
        const bytes=Buffer.from(JSON.stringify(manifest)),sha256=bytesDigest(bytes);
        const fileName='manifest.dialogue-'+draft.platform+'-'+sha256.slice(0,12)+'.json';
        for(const [name,data] of [[row.copy.path,copy],[fileName,bytes]]){
          await loaded.assertCurrent();
          const path=join(dirname(original),name);
          try {await writeFile(path,data,{flag:'wx',mode:0o600});}
          catch(error){if(error.code!=='EEXIST')throw error;}
          if(!(await bytesAt(path)).equals(data))reject();
        }
        await loaded.assertCurrent();
        return {path:join(dirname(original),fileName),binding:{...binding,sha256}};
      });
    },
    async withManifest(path, exec, binding, run) {
      if (!binding || !isAbsolute(path) || resolve(path) !== path) reject();
      const agent = ctx.agents?.get(exec.agent?.session?.id);
      if (!agent || identity(agent.session) !== identity(exec.agent.session)) reject();
      const member = sessionAuthority.captureMember({ ...exec, agent });
      if (binding.sessionId !== agent.session.id || !hash(binding.sha256)) reject();
      const reference = encodeHostManifestReference([binding.sessionId,binding.taskId,binding.workId,binding.version,basename(path),binding.sha256]);
      const active = { reference, path, member, signal:exec.signal };
      return scope.run(active, async () => {
        const loaded = await resolveReference(reference);
        if (loaded.path !== path) reject();
        await loaded.assertCurrent();
        active.current = loaded.assertCurrent;
        return run(reference);
      });
    },
  });
}
