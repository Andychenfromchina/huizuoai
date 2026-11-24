// Host loop telemetry and explicit-stop policy. Failure counts and idle time never
// block another model call; only a durable user stop prevents subsequent work.
import { createHash } from 'node:crypto';
import { familyOf } from './tool-errors.mjs';

export const LOOP_LIMIT = 3;
export const STEP_BUDGET = 60;
export const NO_PROGRESS_WINDOW_MS = 10 * 60_000;

/** Canonical, order-independent digest of tool arguments. */
export function argsDigest(args) {
  const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
  return createHash('sha256').update(JSON.stringify(canon(args ?? {}))).digest('hex').slice(0, 24);
}

export function createLoopGuard({ budget = STEP_BUDGET, onStop, now = Date.now } = {}) {
  const sessions = new Map();
  const taskBudget = Number.isSafeInteger(budget) && budget > 0 ? Math.min(budget, STEP_BUDGET) : STEP_BUDGET;
  const taskFamily = tool => ({ produce_video: 'video', seedance_generate: 'ark', publish: 'publish' }[tool] ?? familyOf(tool));
  const state = sid => {
    let s = sessions.get(sid);
    if (!s) {
      s = { fails: new Map(), relayed: new Set(), steps: 0, budgetRelayed: false, tasks: new Map(), task: null };
      sessions.set(sid, s);
      if (sessions.size > 64) sessions.delete(sessions.keys().next().value);
    }
    return s;
  };
  const taskStop = s => {
    const t = s.task;
    if (!t) return null;
    if (t.stopped) return { code: 'TASK_STOPPED', reason: '任务已停止，未执行后续步骤。已受理的远端请求仍按原编号核对；不代表撤回或退款。' };
    return null;
  };
  const reportTaskStop = (s, stop) => {
    if (!stop) return null;
    const firstTime = !s.task.relayed.has(stop.code);
    s.task.relayed.add(stop.code);
    if (firstTime) onStop?.({ kind: 'loop_stop', family: 'task', code: stop.code, count: s.task.idleSteps });
    return { ...stop, relay: stop.reason, firstTime };
  };

  return {
    // Private Host entry, never sourced from tool arguments. Rebinding the same
    // task or a repeated observation cannot erase a stop.
    observeTask(sid, { key, progress = [], stopped = false }) {
      if (typeof key !== 'string' || !key || !Array.isArray(progress) || progress.some(x => typeof x !== 'string')) throw new TypeError('Invalid Host task observation');
      const s = state(sid);
      let t = s.tasks.get(key);
      if (!t) { t = { key, seen: new Set(), running: new Set(), idleSteps: 0, lastProgressAt: now(), stopped: false, fails: new Map(), relayed: new Set() }; s.tasks.set(key, t); }
      s.task = t;
      taskStop(s); // Expiry is terminal even if a late observation arrives first.
      let advanced = false;
      for (const fact of progress) if (!t.seen.has(fact)) { t.seen.add(fact); advanced = true; }
      if (advanced && !t.stopped && !t.exhausted) { t.idleSteps = 0; t.lastProgressAt = now(); }
      t.stopped ||= stopped;
    },
    clearTask(sid) { state(sid).task = null; },
    // Only the actual Host execute hook owns this lifetime. A closure remains
    // bound to the original task even if another human task starts meanwhile.
    beginTool(sid, { resetIdle = true } = {}) {
      const s = state(sid), t = s.task;
      if (!t || taskStop(s)) return () => {};
      if (!t.running.size) t.busyStartedAt = now();
      const token = {}; t.running.add(token);
      return () => {
        if (!t.running.delete(token)) return;
        if (resetIdle) t.lastProgressAt = now();
        // A completion query may block on real work, but a repeated phase is
        // not progress: pause its occupied time without erasing prior idle time.
        else if (!t.running.size) t.lastProgressAt = Math.min(now(), t.lastProgressAt + now() - t.busyStartedAt);
      };
    },
    stop(sid) { const t = state(sid).task; if (t) t.stopped = true; },
    humanMessage(sid, {key, messageId, originMessageId} = {}) {
      const s = state(sid); s.steps = 0; s.budgetRelayed = false; s.relayed.clear();
      const t = s.task;
      // Only the Host's current owner/source binding can renew idle time.
      // Replayed source messages, other tasks, explicit stops and spent budgets
      // retain their barriers; failure counts and remote outcomes never reset.
      if (!t || t.key !== key || typeof messageId !== 'string' || !messageId ||
          typeof originMessageId !== 'string' || !originMessageId || messageId === originMessageId ||
          messageId === t.lastHumanMessageId) return;
      t.lastHumanMessageId = messageId;
      taskStop(s);
      if (t.stopped || t.running.size || t.idleSteps > taskBudget || t.exhaustedBy === 'steps') return;
      t.lastProgressAt = now();
      if (t.exhaustedBy === 'idle') { t.exhausted = false; delete t.exhaustedBy; t.relayed.delete('TASK_NO_PROGRESS'); }
    },
    step(sid) { const s = state(sid); s.steps++; if (s.task) s.task.idleSteps++; return s.task ? !taskStop(s) : s.steps <= budget; },
    steps(sid) { return state(sid).steps; },
    stepDecision(sid) {
      const s = state(sid), stop = s.task ? reportTaskStop(s, taskStop(s)) : null;
      return stop?.code === 'TASK_STOPPED' ? stop : null;
    },
    record(sid, tool, args, code) {
      const s = state(sid), family = familyOf(tool), digest = argsDigest(args);
      if (s.task) {
        if (!code) return; // Failure allowance belongs to this task; reads or other branches cannot refill it.
        const trustedFamily = taskFamily(tool), key = trustedFamily + ':' + code, prev = s.task.fails.get(key);
        s.task.fails.set(key, { family: trustedFamily, code, count: (prev?.count ?? 0) + 1 });
        return;
      }
      if (!code) { for (const k of [...s.fails.keys()]) if (k.startsWith(family + ':')) s.fails.delete(k); return; }
      const key = family + ':' + code, prev = s.fails.get(key);
      s.fails.set(key, prev && prev.digest === digest && prev.tool === tool ? { ...prev, count: prev.count + 1 } : { tool, digest, count: 1, code, family });
    },
    check(sid, tool) {
      const s = state(sid);
      if (tool === 'task_status') return null;
      const stopped = s.task ? reportTaskStop(s, taskStop(s)) : null;
      return stopped?.code === 'TASK_STOPPED' ? stopped : null;
    },
  };
}
