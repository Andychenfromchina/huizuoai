// AG-05 telemetry — local file only, no content, 30-day retention, with an off switch.
//
//   <userData>/telemetry/agent-events-YYYYMMDD.jsonl   one JSON object per line
//   <userData>/telemetry/setting.json                  {"enabled": false} turns it off (survives restarts)
//   HUIZUO_TELEMETRY=off                               turns it off for one process
//
// What a line can contain is a closed list, and every string must look like an identifier
// (tool names, error codes, closed outcome words). Anything else is dropped before it reaches disk,
// so a prompt, file path, title, message or argument cannot be written by accident.
// No network module is imported. Values are allow-listed, every event has a kind, and the setting file
// is honoured at creation.
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

export const TELEMETRY_SCHEMA = 'huizuo-agent-events.v1';
export const RETENTION_DAYS = 30;
const FILE = /^agent-events-(\d{4})(\d{2})(\d{2})\.jsonl$/u;
const IDENT = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/u;
export const KINDS = Object.freeze(['session_start', 'tool_call', 'turn_end', 'task_outcome', 'guard_stop', 'loop_stop', 'budget_stop']);
export const OUTCOMES = Object.freeze(['success', 'partial', 'failed', 'blocked', 'guard_stop', 'budget_stop', 'cancelled', 'in_progress', 'unknown']);

export const telemetryDir = userData => { if (typeof userData !== 'string' || !userData) throw new Error('TELEMETRY_USER_DATA_REQUIRED'); return join(resolve(userData), 'telemetry'); };
export const dayStamp = (d = new Date()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
const ident = v => typeof v === 'string' && IDENT.test(v) ? v : null;
const num = v => typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
const bool = v => typeof v === 'boolean' ? v : null;
const isOff = v => ['off', 'false', '0', 'disabled', 'no'].includes(String(v ?? '').trim().toLowerCase());
/** Opaque, non-reversible session handle (never the raw id). */
export const sessionHandle = id => typeof id === 'string' && id ? createHash('sha256').update('huizuo-telemetry:' + id).digest('hex').slice(0, 16) : null;

export function readTelemetrySetting(userData) {
  try { return JSON.parse(readFileSync(join(telemetryDir(userData), 'setting.json'), 'utf8'))?.enabled !== false; } catch { return true; }
}
export function writeTelemetrySetting(userData, enabled) {
  const dir = telemetryDir(userData); mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'setting.json'), JSON.stringify({ schema: 'huizuo-telemetry-setting.v1', enabled: enabled === true, updatedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
  return enabled === true;
}

/** Shape one event; returns null for an event of unknown kind. Exported for tests. */
export function shapeEvent(e, now = new Date()) {
  const kind = KINDS.includes(e?.kind) ? e.kind : (e?.tool ? 'tool_call' : null);
  if (!kind) return null;
  const outcome = typeof e.outcome === 'string' ? (OUTCOMES.includes(e.outcome) ? e.outcome : 'unknown') : null;
  const rec = {
    schema: TELEMETRY_SCHEMA, ts: now.toISOString(), kind,
    session: typeof e.session === 'string' && /^[0-9a-f]{16}$/.test(e.session) ? e.session : null,
    turn: num(e.turn), tool: ident(e.tool), ok: bool(e.ok), errorCode: typeof e.errorCode === 'string' && /^[A-Z][A-Z0-9_]{2,79}$/.test(e.errorCode) ? e.errorCode : null,
    latencyMs: num(e.latencyMs), outcome,
    guardStop: e.guardStop && typeof e.guardStop === 'object' ? { family: ident(e.guardStop.family), code: ident(e.guardStop.code), count: num(e.guardStop.count) } : null,
    counters: e.counters && typeof e.counters === 'object' ? { toolCalls: num(e.counters.toolCalls), errors: num(e.counters.errors), questions: num(e.counters.questions), guardStops: num(e.counters.guardStops) } : null,
  };
  for (const k of Object.keys(rec)) if (rec[k] === null) delete rec[k];
  return rec;
}

function sweepDir(dir, cutoff) {
  let names = []; try { names = readdirSync(dir); } catch { return []; }
  const removed = [];
  for (const name of names) { const m = FILE.exec(name); if (!m) continue; const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime(); if (day >= cutoff) continue; try { if (statSync(join(dir, name)).isFile()) { rmSync(join(dir, name)); removed.push(name); } } catch { /* best effort */ } }
  return removed;
}

export function createTelemetry({ userDataRoot, enabled, retentionDays = RETENTION_DAYS, now = () => new Date() } = {}) {
  const off = enabled === false || isOff(enabled) || isOff(process.env.HUIZUO_TELEMETRY) || (userDataRoot ? !readTelemetrySetting(userDataRoot) : true);
  const dir = off ? null : telemetryDir(userDataRoot);
  let lastSweepDay = null;
  // Retention applies even while switched off: files written before the switch still age out.
  function sweep() {
    if (!dir) return { removed: [] };
    const removed = []; const cutoff = now().getTime() - retentionDays * 86400000;
    let names = []; try { names = readdirSync(dir); } catch { return { removed }; }
    for (const name of names) {
      const m = FILE.exec(name); if (!m) continue;
      const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
      if (day >= cutoff) continue;
      try { if (statSync(join(dir, name)).isFile()) { rmSync(join(dir, name)); removed.push(name); } } catch { /* best effort */ }
    }
    return { removed };
  }
  function append(event) {
    const rec = shapeEvent(event, now());
    if (!rec || !dir) return rec;
    try {
      const day = dayStamp(now());
      if (day !== lastSweepDay) { lastSweepDay = day; sweep(); }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      appendFileSync(join(dir, `agent-events-${day}.jsonl`), JSON.stringify(rec) + '\n', { mode: 0o600 });
    } catch { /* telemetry never fails a business turn */ }
    return rec;
  }
  if (off && userDataRoot) { try { const d = telemetryDir(userDataRoot); sweepDir(d, now().getTime() - retentionDays * 86400000); } catch { /* best effort */ } }
  return Object.freeze({ enabled: !off, dir, append, sweep });
}
