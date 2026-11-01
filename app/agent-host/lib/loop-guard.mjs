// Host loop policy. Legacy calls retain their fixed budget. A trusted task uses
// actual Host progress; model arguments and successful status reads cannot reset it.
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

export function createLoopGuard({ limit = LOOP_LIMIT, budget = STEP_BUDGET, onStop, now = Date.now } = {}) {
  const sessions = new Map();
  const taskBudget = Number.isSafeInteger(budget) && budget > 0 ? Math.min(budget, STEP_BUDGET) : STEP_BUDGET;
  const taskLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, LOOP_LIMIT) : LOOP_LIMIT;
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
    if (t.exhausted || t.idleSteps > taskBudget || !t.running.size && now() - t.lastProgressAt >= NO_PROGRESS_WINDOW_MS) {
      t.exhaustedBy ??= t.idleSteps > taskBudget ? 'steps' : 'idle';
      t.exhausted = true;
      return { code: 'TASK_NO_PROGRESS', reason: '任务没有取得新的有效进展，已结束自动推进。保留已有结果、原请求和失败原因，汇总未完成项；不得更换参数或请求编号重试。' };
    }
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
      const s = state(sid);
      return s.task ? reportTaskStop(s, taskStop(s)) : s.steps > budget + 3 ? { code: 'TASK_STEP_BUDGET_EXHAUSTED', reason: 'TASK_STEP_BUDGET_EXHAUSTED' } : null;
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
    check(sid, tool, args, { message } = {}) {
      const s = state(sid);
      if (s.task) {
        // An original read remains available after a stop; it grants no write.
        if (tool === 'task_status') return null;
        if (tool === 'ask_user_question') return {code:'TASK_QUESTION_DISABLED',reason:'当前一句话任务已关闭问用户工具。按已冻结设置继续安全步骤；缺少条件的分支应结束并报告具体原因，不等待用户确认继续。'};
        const stopped = reportTaskStop(s, taskStop(s));
        if (stopped) return stopped;
        for (const f of s.task.fails.values()) {
          if (f.family !== taskFamily(tool) || f.count < taskLimit) continue;
          const key = f.family + ':' + f.code, firstTime = !s.task.relayed.has(key);
          s.task.relayed.add(key);
          const relay = '该处理分支连续失败，已停止重复尝试（' + f.code + '）。保留原失败和未知结果；继续独立分支并汇总结果，不等待用户继续。';
          if (firstTime) onStop?.({ kind: 'loop_stop', family: f.family, code: f.code, count: f.count });
          return { code: 'LOOP_STOPPED', reason: relay, relay, firstTime };
        }
        return null;
      }
      if (s.steps > budget) {
        const firstTime = !s.budgetRelayed; s.budgetRelayed = true;
        const relay = `这个任务已经连续处理了 ${budget} 步，还没有完成。我先停下，避免继续消耗：请告诉我是继续、换个做法，还是先到这里。已完成的成果都保留着。`;
        if (firstTime) onStop?.({ kind: 'budget_stop', family: familyOf(tool), code: 'TASK_STEP_BUDGET_EXHAUSTED', count: s.steps });
        return { code: 'TASK_STEP_BUDGET_EXHAUSTED', relay, firstTime, reason: firstTime
          ? `TASK_STEP_BUDGET_EXHAUSTED: 本任务已用满 ${budget} 步，Host 已停止执行工具。不要再调用工具；把下面这段话原样告诉用户，然后结束本轮：「${relay}」`
          : 'TASK_STEP_BUDGET_EXHAUSTED: 已停止（见上一条说明）。不要再调用工具，直接回复用户。' };
      }
      const family = familyOf(tool), digest = argsDigest(args);
      for (const f of s.fails.values()) {
        if (f.family !== family || f.tool !== tool || f.digest !== digest || f.count < limit) continue;
        const key = f.family + ':' + f.code, firstTime = !s.relayed.has(key); s.relayed.add(key);
        const relay = `「${tool}」这一步用同样的输入已经连续失败 ${f.count} 次（${f.code}${message ? '：' + message : ''}），我已经停下，不再重复尝试。需要你决定下一步，或者给我新的信息后我再继续。`;
        if (firstTime) onStop?.({ kind: 'loop_stop', family: f.family, code: f.code, count: f.count });
        return { code: 'LOOP_STOPPED', relay, firstTime, reason: firstTime
          ? `LOOP_STOPPED: 同一输入已连续失败 ${f.count} 次（${f.code}），Host 已阻止第 ${f.count + 1} 次。只有改变输入（例如按错误提示修正参数）才会再执行。把下面这段话原样告诉用户一次：「${relay}」`
          : 'LOOP_STOPPED: 这个调用已被阻止（见上一条说明）；改变输入后才会再执行。' };
      }
      return null;
    },
  };
}
