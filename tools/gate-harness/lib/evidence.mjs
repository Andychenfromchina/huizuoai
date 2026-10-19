// Read-only evidence from a run root: the Host's task record, works ledger, Ark ledger and
// output files. The harness judges only from what the Host itself wrote.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

/** <userData>/agent-host/task-records/<sha256('huizuo-telemetry:'+sessionId)[0:16]>.json */
export function taskRecordPath(paths, sessionId) {
  const handle = createHash('sha256').update(`huizuo-telemetry:${sessionId}`).digest('hex').slice(0, 16);
  return join(paths.dataRoot, 'agent-host', 'task-records', `${handle}.json`);
}
export function readTaskRecord(paths, sessionId) {
  const file = taskRecordPath(paths, sessionId);
  try { return { file, record: JSON.parse(readFileSync(file, 'utf8')) }; } catch { return { file, record: null }; }
}

/** All pipelines of a task record, newest last. */
export function pipelines(record) {
  return Object.entries(record?.pipelines ?? {}).map(([id, p]) => ({ id, ...p }));
}

/** ffprobe a file: playable means a decodable video stream with a positive duration. */
export function probe(file, ffprobe = 'ffprobe') {
  if (!file || !existsSync(file)) return { ok: false, reason: 'MISSING', file };
  const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) return { ok: false, reason: 'FFPROBE_FAILED', file, stderr: (r.stderr ?? '').slice(0, 300) };
  try {
    const j = JSON.parse(r.stdout);
    const types = (j.streams ?? []).map((s) => s.codec_type);
    const duration = Number(j.format?.duration);
    return { ok: types.includes('video') && duration > 0, file, durationSeconds: duration, hasVideo: types.includes('video'), hasAudio: types.includes('audio'), bytes: statSync(file).size };
  } catch { return { ok: false, reason: 'FFPROBE_PARSE', file }; }
}

/** Files of a manifest-described version: video, covers, subtitles (format-tolerant). */
export function versionFiles(version) {
  const files = { video: version?.video ?? null, manifest: version?.manifestPath ?? null, covers: [], subtitles: [] };
  if (files.manifest && existsSync(files.manifest)) {
    try {
      const m = JSON.parse(readFileSync(files.manifest, 'utf8'));
      const walk = (v, key = '') => {
        if (typeof v === 'string') {
          if (/cover/i.test(key) && /\.(png|jpe?g|webp)$/i.test(v)) files.covers.push(v);
          if (/subtit|caption|srt|vtt|ass/i.test(key) || /\.(srt|vtt|ass)$/i.test(v)) files.subtitles.push(v);
        } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
        else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
      };
      walk(m);
      files.manifestJson = m;
    } catch { files.manifestError = 'UNREADABLE'; }
  }
  return files;
}

/** The Ark durable ledger rows (read-only sqlite), or null when absent / unreadable. */
export async function arkRows(paths) {
  const file = join(paths.workspaceRoot, 'approved', '.ark-generation-consumption.sqlite');
  if (!existsSync(file)) return null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare('SELECT job_id, state, task_id, sd_phase, sd_send_fact, sd_attempt, sd_provider_outcome, created_at, updated_at FROM ark_submissions ORDER BY created_at').all();
    } finally { db.close(); }
  } catch (error) { return { error: String(error?.message ?? error).slice(0, 200) }; }
}

/** Every works ledger under the member's video-works store (format-tolerant JSON). */
export function worksLedgers(paths) {
  const root = join(paths.dshHome, 'baishang-ai', 'video-settings', 'video-works', 'members');
  if (!existsSync(root)) return [];
  const out = [];
  for (const member of readdirSync(root)) {
    const file = join(root, member, 'ledger.json');
    if (existsSync(file)) { try { out.push({ file, ledger: JSON.parse(readFileSync(file, 'utf8')) }); } catch { out.push({ file, ledger: null }); } }
  }
  return out;
}
