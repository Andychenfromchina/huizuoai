import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const SHA = /^[a-f0-9]{64}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

async function readEvidence(path) {
  let handle;
  try {
    if (await realpath(path) !== path) return null;
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 262144) return null;
    return await handle.readFile();
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null;
    throw error;
  } finally { await handle?.close(); }
}

function sourcePlan(plan, path) {
  if (!record(plan) || typeof plan.source !== 'string' || !/DJI_[^/]+\.(?:MP4|MOV)$/i.test(plan.source)) return null;
  const versioned = path === 'edit-plan-v1.json';
  const sha = versioned ? plan.source_sha256_expected : plan.source_sha256;
  const segments = versioned ? plan.segments : plan.slices;
  if (!SHA.test(sha ?? '') || !Array.isArray(segments) || !segments.length) return null;
  const slices = segments.map(segment => ({
    start: versioned ? segment?.src_start : segment?.source_start,
    end: versioned ? segment?.src_end : segment?.source_end
  }));
  if (!slices.every(slice => Number.isFinite(slice.start) && slice.start >= 0 &&
      Number.isFinite(slice.end) && slice.end > slice.start)) return null;
  return { source_sha256: sha, slices };
}

function contradictsRealFootage(manifest, platform, plan, qcText) {
  const values = [manifest.media_kind, manifest.source_type, manifest.video?.media_kind,
    manifest.source?.kind, manifest.platforms?.[platform]?.media_kind, plan.media_kind, plan.source_type];
  const explicitGenerated = values.some(value => typeof value === 'string' &&
    /^(?:AI_GENERATED(?:_VIDEO)?|GENERATED(?:_VIDEO)?|SYNTHETIC_VIDEO)$/i.test(value));
  const rest = qcText.replace(/非\s*AI\s*生成/gi, '');
  return explicitGenerated || /\bAI_GENERATED\b|(?:本片|视频|内容)\s*(?:为|是|由)\s*AI\s*生成/i.test(rest);
}

// This only derives a metadata correction from existing, manifest-bound local
// video and QC hashes. It never creates source evidence, a sidecar, or publishing authority.
export async function inferRealFootageEvidence(loaded, platform, videoSha256) {
  const manifest = loaded?.manifest;
  if (!record(manifest) || typeof loaded.baseDir !== 'string' || !SHA.test(loaded.digest ?? '') ||
      !SHA.test(videoSha256 ?? '') || typeof manifest.package_id !== 'string') return null;
  const declaredVideo = manifest.platforms?.[platform]?.video ?? manifest.video ?? manifest.final_video;
  if (declaredVideo?.sha256 !== videoSha256) return null;
  const qc = manifest.content_gate?.machine_content_qc?.report;
  if (!record(qc) || typeof qc.path !== 'string' || !SHA.test(qc.sha256 ?? '')) return null;
  const qcBytes = await readEvidence(resolve(loaded.baseDir, qc.path));
  if (!qcBytes || digest(qcBytes) !== qc.sha256) return null;
  const qcText = qcBytes.toString('utf8');
  const candidates = [];
  for (const path of ['edit-plan.json', 'edit-plan-v1.json']) {
    const bytes = await readEvidence(join(loaded.baseDir, path));
    if (!bytes) continue;
    let plan;
    try { plan = JSON.parse(bytes); } catch { continue; }
    const source = sourcePlan(plan, path);
    if (!source || plan.run_id !== manifest.package_id || !qcText.includes(source.source_sha256) ||
        !qcText.includes('真人实拍') || !qcText.includes('非 AI 生成')) continue;
    if (contradictsRealFootage(manifest, platform, plan, qcText)) {
      const error = new Error('既有真人实拍来源与显式生成素材声明冲突，保持原披露并停止自动纠正');
      error.code = 'DIRECT_PUBLISH_DISCLOSURE_CONFLICT';
      throw error;
    }
    candidates.push({ source, path, sha256: digest(bytes) });
  }
  if (!candidates.length) return null;
  if (candidates.some(item => JSON.stringify(item.source) !== JSON.stringify(candidates[0].source))) {
    const error = new Error('既有剪辑来源证据不唯一，不能自动纠正披露');
    error.code = 'DIRECT_PUBLISH_DISCLOSURE_CONFLICT';
    throw error;
  }
  const found = candidates[0];
  return {
    schema_version: 'local-real-footage-evidence.v1',
    package_id: manifest.package_id,
    manifest_sha256: loaded.digest,
    final_video_sha256: videoSha256,
    source_video_sha256: found.source.source_sha256,
    edit_plan: { path: found.path, sha256: found.sha256 },
    content_qc: { path: qc.path, sha256: qc.sha256 },
    from: manifest.platforms?.[platform]?.aigc_disclosure ?? manifest.aigc_disclosure ?? 'PLATFORM_UI_REQUIRED',
    to: 'NOT_APPLICABLE_REAL_FOOTAGE',
    inferred: true
  };
}
