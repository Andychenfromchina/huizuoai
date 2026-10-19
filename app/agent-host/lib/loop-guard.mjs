// AG-08 — loop stops.
//
// 1. Identical failures: a counter per (tool family, error code). When the same family fails with the same
//    code 3 times in a row with the SAME input, the 4th identical call is blocked before it runs. Any change
//    in the input (or a success in that family) resets the counter.
// 2. Step budget: at most 60 model steps per task instruction (counted from the last direct human message;
//    "继续" starts a new count for the same task). After that every tool call is blocked.
// Each stop produces exactly one Chinese message for the agent to relay to the user; later blocked calls
// for the same stop get a short reminder instead of a second message. Stops are recorded in telemetry
// (codes and counts only).
import { createHash } from 'node:crypto';
import { familyOf } from './tool-errors.mjs';

export const LOOP_LIMIT = 3;
export const STEP_BUDGET = 60;

/** Canonical, order-independent digest of tool arguments. */
export function argsDigest(args) {
  const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
  return createHash('sha256').update(JSON.stringify(canon(args ?? {}))).digest('hex').slice(0, 24);
}

export function createLoopGuard({ limit = LOOP_LIMIT, budget = STEP_BUDGET, onStop } = {}) {
  const sessions = new Map();
  const state = sid => { let s = sessions.get(sid); if (!s) { s = { fails: new Map(), relayed: new Set(), steps: 0, budgetRelayed: false }; sessions.set(sid, s); if (sessions.size > 64) sessions.delete(sessions.keys().next().value); } return s; };

  return {
    /** A new direct human message starts a new count. */
    humanMessage(sid) { const s = state(sid); s.steps = 0; s.budgetRelayed = false; s.relayed.clear(); },
    /** One model step taken. Returns true while within budget. */
    step(sid) { const s = state(sid); s.steps++; return s.steps <= budget; },
    steps(sid) { return state(sid).steps; },

    /** Record a tool outcome. `code` is the (normalized) error code, null on success. */
    record(sid, tool, args, code) {
      const s = state(sid); const family = familyOf(tool); const digest = argsDigest(args);
      if (!code) { for (const k of [...s.fails.keys()]) if (k.startsWith(family + ':')) s.fails.delete(k); return; }
      const key = `${family}:${code}`;
      const prev = s.fails.get(key);
      s.fails.set(key, prev && prev.digest === digest && prev.tool === tool ? { ...prev, count: prev.count + 1 } : { tool, digest, count: 1, code, family });
    },

    /**
     * Decide before a call runs. Returns null to allow, or {code, reason, relay, firstTime} to block.
     */
    check(sid, tool, args, { message } = {}) {
      const s = state(sid);
      if (s.steps > budget) {
        const firstTime = !s.budgetRelayed; s.budgetRelayed = true;
        const relay = `这个任务已经连续处理了 ${budget} 步，还没有完成。我先停下，避免继续消耗：请告诉我是继续、换个做法，还是先到这里。已完成的成果都保留着。`;
        if (firstTime) onStop?.({ kind: 'budget_stop', family: familyOf(tool), code: 'TASK_STEP_BUDGET_EXHAUSTED', count: s.steps });
        return { code: 'TASK_STEP_BUDGET_EXHAUSTED', relay, firstTime, reason: firstTime
          ? `TASK_STEP_BUDGET_EXHAUSTED: 本任务已用满 ${budget} 步，Host 已停止执行工具。不要再调用工具；把下面这段话原样告诉用户，然后结束本轮：「${relay}」`
          : `TASK_STEP_BUDGET_EXHAUSTED: 已停止（见上一条说明）。不要再调用工具，直接回复用户。` };
      }
      const family = familyOf(tool); const digest = argsDigest(args);
      for (const f of s.fails.values()) {
        if (f.family !== family || f.tool !== tool || f.digest !== digest || f.count < limit) continue;
        const key = `${f.family}:${f.code}`;
        const firstTime = !s.relayed.has(key); s.relayed.add(key);
        const relay = `「${tool}」这一步用同样的输入已经连续失败 ${f.count} 次（${f.code}${message ? `：${message}` : ''}），我已经停下，不再重复尝试。需要你决定下一步，或者给我新的信息后我再继续。`;
        if (firstTime) onStop?.({ kind: 'loop_stop', family: f.family, code: f.code, count: f.count });
        return { code: 'LOOP_STOPPED', relay, firstTime, reason: firstTime
          ? `LOOP_STOPPED: 同一输入已连续失败 ${f.count} 次（${f.code}），Host 已阻止第 ${f.count + 1} 次。只有改变输入（例如按错误提示修正参数）才会再执行。把下面这段话原样告诉用户一次：「${relay}」`
          : `LOOP_STOPPED: 这个调用已被阻止（见上一条说明）；改变输入后才会再执行。` };
      }
      return null;
    },
  };
}
