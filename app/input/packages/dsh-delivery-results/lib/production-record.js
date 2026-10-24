// Production is independent of content QC and publication. Historical v1
// reports retain their original contract; these records describe Host outcomes.
export const PRODUCTION_SCHEMA = 'baishang-delivery-tool-payload.v2';
export const PRODUCTION_META = 'baishang.delivery-production.v1';
export const PRODUCTION_TEXT = Object.freeze({
  PRODUCED_LOCAL_ASSETS: ['本地素材已产出。', '本次版本的本地素材可直接打开；尚未发布，旧版本文件仍保留。'],
  PRODUCED_LOCAL: ['视频已产出。', '已完成的文件可直接打开；质检、字幕、封面和发布状态分别列出。'],
  PRODUCTION_FAILED: ['本次处理失败，已有成果仍保留。', '失败不改变原文件或既有发布结果；按分项状态继续原任务。'],
  PROCESSING: ['任务处理中，已有成果可查看。', '后续处理结果将更新同一任务交付卡。']
});
const productionObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const productionText = (v, n = 512) => typeof v === 'string' && v.trim().length > 0 && v.length <= n;
const productionSha = v => /^[a-f0-9]{64}$/u.test(v ?? '');
const states = new Set(['PASS', 'FAIL', 'BLOCKED', 'NEEDS_REVIEW', 'NOT_RUN', 'NOT_VERIFIED', 'NOT_APPLICABLE', 'AVAILABLE']);
const publication = new Set(['NOT_REQUESTED', 'NOT_SUBMITTED', 'SUBMITTED', 'UNDER_REVIEW', 'PUBLISHED_VERIFIED', 'REJECTED', 'REMOVED', 'UNKNOWN', 'VERIFICATION_BLOCKED']);

const productionEvidence = value => value === null || (productionObject(value) && (
  (productionText(value.path) && productionSha(value.sha256)) ||
  (productionText(value.tool) && productionText(value.call_id))));

export const isSingleFinalArtifact = value => value?.kind === 'video' && value.role === 'final-video' && value.renderGraphVersion === 1;
// A marker changes only this explicit graph. Unmarked historical artifacts retain their old contract.
export function validArtifactGraph(artifacts, sourceSha256) {
  if (!Array.isArray(artifacts)) return false;
  const marked = artifacts.filter(a => a && Object.hasOwn(a, 'renderGraphVersion'));
  if (!marked.length) return true;
  return marked.length === 1 && isSingleFinalArtifact(marked[0]) && productionSha(sourceSha256)
    && marked[0].parentSha256 === sourceSha256 && marked[0].sha256 !== sourceSha256
    && artifacts.filter(a => ['video','master'].includes(a?.kind)).length === 1
    && artifacts.filter(a => a?.kind === 'receipt' && a.role === 'editing').length === 1
    && new Set(artifacts.map(a => a?.path)).size === artifacts.length;
}

function validRenderBinding(render, record) {
  if (!productionObject(render) || !productionText(render.session_id) || !productionSha(render.request_sha256) ||
      !Number.isSafeInteger(render.version) || render.version < 1 ||
      !(render.redo_of_version === null || (Number.isSafeInteger(render.redo_of_version) &&
        render.redo_of_version > 0 && render.redo_of_version < render.version)) ||
      !productionObject(render.snapshot) || !productionText(render.snapshot.id) ||
      !productionText(render.snapshot.path,1024) || !productionSha(render.snapshot.sha256) ||
      !productionSha(render.snapshot.file_sha256) || !productionObject(render.manifest) ||
      !productionText(render.manifest.path,1024) || !productionSha(render.manifest.sha256) ||
      !Array.isArray(render.artifacts) || !render.artifacts.length || render.artifacts.length > 24 ||
      new Set(render.artifacts.map(a=>a?.path)).size !== render.artifacts.length || !validArtifactGraph(render.artifacts,render.source_sha256)) return false;
  return render.artifacts.every(a => productionObject(a) && ['video','master','cover','preview','audio','transcript','subtitle','receipt'].includes(a.kind) &&
    productionText(a.path,1024) && productionSha(a.sha256) &&
    (['video','master','cover','preview'].includes(a.kind) ? Number.isSafeInteger(a.width) && a.width > 0 &&
    Number.isSafeInteger(a.height) && a.height > 0 : Number.isSafeInteger(a.bytes) && a.bytes >= 0) &&
    record.files.some(f=>f.path===a.path && f.sha256===a.sha256 &&
      f.kind===(a.kind==='cover'?'image':a.kind)) &&
    (a.kind!=='cover' || (/^[a-z][a-z0-9_]{0,63}$/u.test(a.platform??'') && ['vertical','horizontal'].includes(a.orientation))) &&
    (a.kind!=='preview' || (productionSha(a.parentSha256) &&
      (['before-editing','before-editing-video'].includes(a.role) ? productionSha(render.source_sha256)&&a.parentSha256===render.source_sha256 :
       ['after-editing','after-editing-video'].includes(a.role) ? render.artifacts.some(p=>(p.kind==='master'&&p.role==='edited-master'||isSingleFinalArtifact(p))&&p.sha256===a.parentSha256) :
       a.role==='clean-cover-frame' ? productionSha(render.source_sha256)&&a.parentSha256===render.source_sha256&&/\.png$/iu.test(a.path)&&
         render.artifacts.some(isSingleFinalArtifact)&&render.artifacts.some(p=>p.kind==='cover') :
       render.artifacts.some(p=>['video','cover'].includes(p.kind)&&p.sha256===a.parentSha256)))) &&
    (a.kind!=='video'||a.role!=='final-video'||isSingleFinalArtifact(a)||render.artifacts.some(p=>p.kind==='master'&&p.role==='edited-master'&&p.sha256===a.parentSha256)));
}

export function validProductionRecord(record) {
  if(record?.work_ref!==undefined) {
    const ref=record.work_ref;
    if(!productionObject(ref)||Object.keys(ref).sort().join(',')!=='displayId,operationId,version,workId'||
      !['workId','displayId','operationId'].every(k=>productionText(ref[k]))||!Number.isSafeInteger(ref.version)||ref.version<1)return false;
  }
  if (!productionObject(record) || record.schema_version !== PRODUCTION_SCHEMA || !productionText(record.task_id) ||
      record.source_input_path !== null || !productionSha(record.source_input_sha256) ||
      !PRODUCTION_TEXT[record.status] || record.headline !== PRODUCTION_TEXT[record.status][0] ||
      record.summary !== PRODUCTION_TEXT[record.status][1]) return false;
  const p = record.production;
  if (!productionObject(p) || !productionText(p.tool) || !productionText(p.call_id) || !productionText(p.observed_at, 64) ||
      !Number.isFinite(Date.parse(p.observed_at)) ||
      !(p.error_code === null || productionText(p.error_code, 160)) ||
      !Array.isArray(p.checks) || p.checks.length > 24 || p.checks.some(c =>
        !productionObject(c) || !productionText(c.name, 80) || !states.has(c.status) ||
        (!productionEvidence(c.evidence) || (['PASS','FAIL','AVAILABLE'].includes(c.status) && c.evidence===null)))) return false;
  if (!(p.specs === null || (productionObject(p.specs) && Number.isFinite(p.specs.duration) && p.specs.duration > 0 &&
      Number.isSafeInteger(p.specs.width) && p.specs.width > 0 &&
      Number.isSafeInteger(p.specs.height) && p.specs.height > 0 && productionText(p.specs.video_codec, 64)))) return false;
  if (!Array.isArray(record.files) || record.files.length > 24 || record.files.some(f => !productionObject(f) ||
      !['label', 'path', 'name', 'kind', 'mime', 'icon', 'token'].every(k => productionText(f[k], 1024)) || !productionSha(f.sha256) ||
      !Number.isSafeInteger(f.size) || f.size < 0 || !Number.isSafeInteger(f.mtimeMs) || f.mtimeMs < 0)) return false;
  if (!(p.video_sha256 === null || (productionSha(p.video_sha256) && record.files.some(f => f.kind === 'video' && f.sha256 === p.video_sha256)))) return false;
  if (p.render !== undefined && (!validRenderBinding(p.render,record) ||
      p.video_sha256 !== (p.render.artifacts.find(a=>a.kind==='video')?.sha256??null))) return false;
  if (record.status === 'PRODUCED_LOCAL_ASSETS' && (!p.render || !p.render.artifacts.some(a=>a.kind==='cover') || !record.files.length || p.video_sha256 !== null || record.files.some(f=>f.kind==='video'))) return false;
  if (record.status === 'PRODUCED_LOCAL' && !record.files.some(f => f.kind === 'video')) return false;
  if (!Array.isArray(record.platforms) || record.platforms.length > 128 ||
      new Set(record.platforms.map(p => p?.platform)).size !== record.platforms.length) return false;
  return record.platforms.every(p => productionObject(p) && /^[a-z][a-z0-9_]{0,63}$/u.test(p.platform ?? '') &&
    typeof p.selected === 'boolean' && publication.has(p.status) &&
    (p.submitted === undefined || typeof p.submitted === 'boolean') &&
    (p.video_sha256 === undefined || p.video_sha256 === null || productionSha(p.video_sha256)) &&
    (p.selected ? p.status !== 'NOT_REQUESTED' : p.status === 'NOT_REQUESTED') &&
    productionObject(p.cover) && states.has(p.cover.status) &&
    productionEvidence(p.cover.evidence) &&
    (!['PASS','FAIL','AVAILABLE'].includes(p.cover.status) || p.cover.evidence !== null) &&
    productionEvidence(p.evidence) &&
    (!['PUBLISHED_VERIFIED', 'SUBMITTED', 'UNDER_REVIEW'].includes(p.status) || p.evidence !== null));
}

export function productionRecordFromEvent(event) {
  const d = event?.data;
  if (event?.type !== 'deliverables/presented' || d?.kind !== PRODUCTION_META ||
      !Number.isSafeInteger(event.seq) || event.seq < 0 || !Number.isSafeInteger(d.turn) || d.turn < 0 ||
      !productionText(d.callId) || d.record?.production?.call_id !== d.callId || !validProductionRecord(d.record)) return null;
  return {...d.record, seq: event.seq};
}
