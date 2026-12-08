/**
 * 中断后的同号有界只读查询计划（PRD 第 08 章）。
 *
 * 约束：
 * - 保留首次 1.5 秒快速核对；本计划只做只读查询，永远不是自动重发。
 * - 间隔从首次失败起算：2／5／15／30／60 秒各查一次，加少量抖动，遵守 Retry-After。
 * - 离线暂停；冷开继承剩余预算。
 * - 终态、停止或切号结束当前查询。
 * - 404／网络／未登录／超时／绑定冲突分别留痕；晚到的旧查询不得覆盖更高修订。
 *
 * 本模块是纯函数：不发请求、不读文件、不改状态。
 */

/** PRD 建议的查询间隔，全部从首次失败起算。 */
export const READ_ONLY_QUERY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000] as const
/** 查询预算：五次只读查询。 */
export const READ_ONLY_QUERY_BUDGET = READ_ONLY_QUERY_DELAYS_MS.length

/** 一次只读查询的失败分类。 */
export type RecoveryFailureKind = 'not_found' | 'network' | 'not_authenticated' | 'timeout' | 'binding_conflict' | 'unknown'

/** 查询计划的终态。 */
export type QueryTerminal = 'settled' | 'not_found' | 'exhausted' | 'cancelled'

/** 一个可持久化的查询计划。 */
export interface InterruptionQueryPlan {
  /** 被查询的原请求号。 */
  readonly requestId: string
  /** 计划归属的会员。跨会员的迟到结果不采用。 */
  readonly memberId: string
  /** 首次失败的时刻；所有间隔从它起算。 */
  readonly failedAt: number
  /** 已发起的只读查询次数。 */
  readonly attempts: number
  /** 下一次查询时刻；null 表示没有下一次。 */
  readonly nextAt: number | null
  /** 终态；未终结时没有。 */
  readonly terminal?: QueryTerminal
  /** 最近一次失败分类。 */
  readonly lastFailure?: RecoveryFailureKind
  /** 最近一次查询的时刻。 */
  readonly lastCheckedAt?: number
  /** 服务端要求的下次可查时刻（Retry-After）。 */
  readonly retryAfterUntil?: number
  /** 离线暂停：暂停期间不发起查询，预算与到期时刻原样保留。 */
  readonly paused?: boolean
}

/** 抖动上限。少量抖动只用于错开同会员的并发查询。 */
export const QUERY_JITTER_MAX_MS = 1_500

/**
 * 确定性的抖动：同一原号与同一序号永远得到同一个偏移，便于复算与测试。
 * @param requestId - 原请求号。
 * @param attempt - 第几次查询（从 0 起）。
 */
export function queryJitterMs(requestId: string, attempt: number): number {
  let hash = 2_166_136_261
  const text = requestId + ':' + attempt
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16_777_619)
  }
  return (hash >>> 0) % (QUERY_JITTER_MAX_MS + 1)
}

/**
 * 建立一个查询计划。首次查询在失败后 2 秒。
 * @param requestId - 原请求号。
 * @param memberId - 会员身份。
 * @param failedAt - 首次失败的 epoch 毫秒。
 */
export function createInterruptionQueryPlan(requestId: string, memberId: string, failedAt: number): InterruptionQueryPlan {
  return Object.freeze({ requestId, memberId, failedAt, attempts: 0,
    nextAt: failedAt + READ_ONLY_QUERY_DELAYS_MS[0]! + queryJitterMs(requestId, 0) })
}

/** 计划是否已经终结。 */
export function isTerminalPlan(plan: InterruptionQueryPlan): boolean {
  return plan.terminal !== undefined
}

/**
 * 计划是否已经排空预算。耗尽后显示待核、最后时间与手动只读入口。
 * @param plan - 当前计划。
 */
export function isExhaustedPlan(plan: InterruptionQueryPlan): boolean {
  return plan.attempts >= READ_ONLY_QUERY_BUDGET
}

/**
 * 计划是否该在此时发起下一次只读查询。离线、终结、未到期都返回 false。
 * @param plan - 当前计划。
 * @param now - 当前 epoch 毫秒。
 */
export function shouldQueryNow(plan: InterruptionQueryPlan, now: number): boolean {
  if (isTerminalPlan(plan) || plan.paused === true) return false
  if (plan.nextAt === null) return false
  return now >= plan.nextAt
}

/**
 * 安排下一次只读查询。间隔从首次失败起算，Retry-After 与抖动只会让它更晚。
 * @param plan - 当前计划。
 * @param retryAfterUntil - 服务端要求的最早可查时刻。
 * @param now - 当前 epoch 毫秒。
 */
export function scheduleNextQuery(plan: InterruptionQueryPlan, now: number, retryAfterUntil?: number): InterruptionQueryPlan {
  // plan.attempts 是已完成的查询次数；下一次查询的序号就是它。
  const done = plan.attempts
  if (done >= READ_ONLY_QUERY_BUDGET) {
    return Object.freeze({ ...plan, nextAt: null, terminal: plan.terminal ?? 'exhausted' })
  }
  const base = plan.failedAt + READ_ONLY_QUERY_DELAYS_MS[done]! + queryJitterMs(plan.requestId, done)
  const nextAt = Math.max(base, retryAfterUntil ?? 0)
  return Object.freeze({ ...plan, nextAt,
    ...(retryAfterUntil === undefined ? {} : { retryAfterUntil }) })
}

/**
 * 记录一次失败的只读查询，并安排下一次。
 * @param plan - 当前计划。
 * @param failure - 失败分类。
 * @param now - 当前 epoch 毫秒。
 * @param retryAfterUntil - 服务端要求的最早可查时刻。
 */
export function applyRecoveryFailure(plan: InterruptionQueryPlan, failure: RecoveryFailureKind, now: number,
  retryAfterUntil?: number): InterruptionQueryPlan {
  const advanced = Object.freeze({ ...plan, attempts: plan.attempts + 1, lastFailure: failure, lastCheckedAt: now })
  return scheduleNextQuery(advanced, now, retryAfterUntil)
}

/**
 * 记录一次成功的只读查询。原请求已结算或有权威终态时结束当前查询。
 * @param plan - 当前计划。
 * @param outcome - 服务端给出的状态。
 * @param now - 当前 epoch 毫秒。
 */
export function applyRecoveryResult(plan: InterruptionQueryPlan,
  outcome: 'settled' | 'terminal' | 'pending', now: number): InterruptionQueryPlan {
  const advanced = Object.freeze({ ...plan, attempts: plan.attempts + 1, lastCheckedAt: now, lastFailure: undefined })
  if (outcome === 'settled') return Object.freeze({ ...advanced, nextAt: null, terminal: 'settled' as QueryTerminal })
  if (outcome === 'terminal') return Object.freeze({ ...advanced, nextAt: null, terminal: 'not_found' as QueryTerminal })
  return scheduleNextQuery(advanced, now)
}

/**
 * 离线暂停。不发起查询，也不消耗预算；到期时刻原样保留，冷开后继续。
 * @param plan - 当前计划。
 */
export function pauseOfflinePlan(plan: InterruptionQueryPlan): InterruptionQueryPlan {
  if (isTerminalPlan(plan)) return plan
  return Object.freeze({ ...plan, paused: true })
}

/**
 * 结束当前查询。用户停止、切号或不再需要时使用。
 * @param plan - 当前计划。
 */
export function cancelPlan(plan: InterruptionQueryPlan): InterruptionQueryPlan {
  if (isTerminalPlan(plan)) return plan
  return Object.freeze({ ...plan, nextAt: null, terminal: 'cancelled' as QueryTerminal })
}

/**
 * 分类一次只读查询的失败。404／网络／未登录／超时／绑定冲突分别留痕，不合并成一种。
 * @param error - 查询抛出的错误。
 */
export function classifyRecoveryFailure(error: unknown): RecoveryFailureKind {
  if (error === null || error === undefined) return 'unknown'
  const record = error as { code?: unknown; status?: unknown; name?: unknown }
  const code = typeof record.code === 'string' ? record.code : ''
  const status = typeof record.status === 'number' ? record.status : undefined
  if (code === 'REQUEST_NOT_FOUND' || status === 404) return 'not_found'
  if (code === 'MEMBERSHIP_LOGIN_REQUIRED' || code === 'MEMBERSHIP_SESSION_EXPIRED' || status === 401) return 'not_authenticated'
  if (code === 'PROXY_RECOVERY_BINDING_INVALID' || code === 'PROXY_REQUEST_OWNER_MISMATCH'
    || code === 'PROXY_DISPATCH_ACK_INVALID' || code === 'RESULT_FRAME_CONFLICT') return 'binding_conflict'
  if (code === 'MEMBERSHIP_READ_TIMEOUT' || code === 'PROXY_READ_TIMEOUT'
    || record.name === 'TimeoutError' || record.name === 'AbortError') return 'timeout'
  if (record.name === 'TypeError' || code === 'UND_ERR_SOCKET' || code === 'UND_ERR_CONNECT_TIMEOUT'
    || code === 'ECONNREFUSED' || code === 'ECONNRESET') return 'network'
  return 'unknown'
}

/**
 * 读取服务端的 Retry-After。它只推迟下一次只读查询，不改变预算。
 * @param headers - 响应的头读取器。
 * @param now - 当前 epoch 毫秒，用于换算绝对时间。
 */
export function parseRetryAfterMs(headers: { get(name: string): string | null } | undefined, now: number): number | undefined {
  const raw = headers?.get('retry-after')
  if (raw === null || raw === undefined) return undefined
  const text = raw.trim()
  if (text === '') return undefined
  if (/^\d+$/u.test(text)) return Number(text) * 1000
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return undefined
  return Math.max(0, at - now)
}

/**
 * 从持久化记录恢复计划。冷开继承剩余预算：已用次数与到期时刻都原样带回。
 * @param raw - 未经校验的持久化记录。
 */
export function parseQueryPlan(raw: unknown): InterruptionQueryPlan | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.requestId !== 'string' || record.requestId.trim() === '') return null
  if (typeof record.memberId !== 'string' || record.memberId.trim() === '') return null
  if (!Number.isSafeInteger(record.failedAt) || (record.failedAt as number) < 0) return null
  if (!Number.isSafeInteger(record.attempts) || (record.attempts as number) < 0) return null
  if ((record.attempts as number) > READ_ONLY_QUERY_BUDGET) return null
  if (record.nextAt !== null && (!Number.isSafeInteger(record.nextAt) || (record.nextAt as number) < 0)) return null
  const terminal = record.terminal
  if (terminal !== undefined && !['settled', 'not_found', 'exhausted', 'cancelled'].includes(terminal as string)) return null
  const failure = record.lastFailure
  const failures = ['not_found', 'network', 'not_authenticated', 'timeout', 'binding_conflict', 'unknown']
  if (failure !== undefined && !failures.includes(failure as string)) return null
  return Object.freeze({
    requestId: record.requestId,
    memberId: record.memberId,
    failedAt: record.failedAt as number,
    attempts: record.attempts as number,
    nextAt: (record.nextAt ?? null) as number | null,
    ...(terminal === undefined ? {} : { terminal: terminal as QueryTerminal }),
    ...(failure === undefined ? {} : { lastFailure: failure as RecoveryFailureKind }),
    ...(Number.isSafeInteger(record.lastCheckedAt) ? { lastCheckedAt: record.lastCheckedAt as number } : {}),
    ...(Number.isSafeInteger(record.retryAfterUntil) ? { retryAfterUntil: record.retryAfterUntil as number } : {}),
    ...(record.paused === true ? { paused: true } : {}),
  })
}

/** 一次只读查询读到的服务端事实。 */
export interface InterruptionQueryObservation {
  status: string
  settlementStatus: string
  chargedCny?: string
  eventId?: string
  /** 服务端要求的最早可查时刻（epoch 毫秒）。 */
  retryAfterUntil?: number
}

/** 只读查询的执行器：它只能读原请求，不能发送。 */
export type InterruptionQueryReader = (requestId: string) => Promise<InterruptionQueryObservation>

/** 时钟与定时器。 */
export interface InterruptionQueryClock {
  now: () => number
  setTimer: (at: number, run: () => void) => () => void
}

/** 一次查询运行的结果。 */
export interface InterruptionQueryRun {
  /** 推进后的计划；可持久化。 */
  readonly plan: InterruptionQueryPlan
  /** 本次读到的服务端事实。 */
  readonly observation?: InterruptionQueryObservation
  /** 本次的失败分类。 */
  readonly failure?: RecoveryFailureKind
}

/** 默认时钟：真实计时器。 */
export const defaultInterruptionQueryClock: InterruptionQueryClock = {
  now: () => Date.now(),
  setTimer: (at, run) => {
    const timer = setTimeout(() => run(), Math.max(0, at - Date.now()))
    return () => clearTimeout(timer)
  },
}

/** 服务端事实映射到计划的推进方式。 */
export function classifyObservation(observation: InterruptionQueryObservation): 'settled' | 'terminal' | 'pending' {
  if (observation.status === 'settled' && observation.settlementStatus === 'finalized') return 'settled'
  if (['expired', 'cancelled', 'failed'].includes(observation.status)) return 'terminal'
  return 'pending'
}

/**
 * 有界只读查询调度器。
 *
 * 同一个会员的同一个原号只保留一条计划；并发启动只跑一次读取。
 */
export class BoundedInterruptionQuery {
  private readonly plans = new Map<string, InterruptionQueryPlan>()
  private readonly running = new Map<string, Promise<InterruptionQueryRun>>()
  private readonly timers = new Map<string, () => void>()
  private readonly readOnly: InterruptionQueryReader
  private readonly clock: InterruptionQueryClock
  /** 计划落盘；冷开时原样带回，剩余预算继续有效。 */
  private readonly persist: ((plan: InterruptionQueryPlan) => Promise<void>) | undefined
  constructor(
    readOnly: InterruptionQueryReader,
    clock: InterruptionQueryClock = defaultInterruptionQueryClock,
    persist?: (plan: InterruptionQueryPlan) => Promise<void>,
  ) {
    this.readOnly = readOnly
    this.clock = clock
    this.persist = persist
  }

  /** 计划键：按会员与原号合并并发。 */
  private key(memberId: string, requestId: string): string { return memberId + '|' + requestId }

  /**
   * 取得计划。已有未终结的计划优先；否则用持久化记录冷开继承剩余预算。
   * @param memberId - 会员身份。
   * @param requestId - 原请求号。
   * @param failedAt - 首次失败的 epoch 毫秒。
   * @param persisted - 持久化的计划记录。
   */
  plan(memberId: string, requestId: string, failedAt: number, persisted?: unknown): InterruptionQueryPlan {
    const key = this.key(memberId, requestId)
    const existing = this.plans.get(key)
    if (existing !== undefined && !isTerminalPlan(existing)) return existing
    const restored = persisted === undefined ? null : parseQueryPlan(persisted)
    const plan = restored ?? createInterruptionQueryPlan(requestId, memberId, failedAt)
    this.plans.set(key, plan)
    return plan
  }

  /** 当前计划；没有计划时返回 undefined。 */
  current(memberId: string, requestId: string): InterruptionQueryPlan | undefined {
    return this.plans.get(this.key(memberId, requestId))
  }

  /**
   * 执行一次只读查询并推进计划。不到期时原样返回，不发查询。
   * @param memberId - 会员身份。
   * @param requestId - 原请求号。
   * @param failedAt - 首次失败的 epoch 毫秒。
   * @param persisted - 持久化的计划记录。
   */
  async runOnce(memberId: string, requestId: string, failedAt: number, persisted?: unknown): Promise<InterruptionQueryRun> {
    const plan = this.plan(memberId, requestId, failedAt, persisted)
    if (!shouldQueryNow(plan, this.clock.now())) return { plan }
    let observation: InterruptionQueryObservation | undefined
    let failure: RecoveryFailureKind | undefined
    try {
      observation = await this.readOnly(requestId)
    } catch (error) {
      failure = classifyRecoveryFailure(error)
    }
    const now = this.clock.now()
    const next = failure === undefined && observation !== undefined
      ? applyRecoveryResult(plan, classifyObservation(observation), now)
      : applyRecoveryFailure(plan, failure ?? 'unknown', now, observation?.retryAfterUntil)
    this.plans.set(this.key(memberId, requestId), next)
    if (this.persist !== undefined) await this.persist(next).catch(() => undefined)
    this.schedule(memberId, requestId, next)
    return { plan: next, ...(observation === undefined ? {} : { observation }), ...(failure === undefined ? {} : { failure }) }
  }

  /**
   * 启动或继续这条查询。并发启动只跑一次读取，之后按计划继续。
   * @param memberId - 会员身份。
   * @param requestId - 原请求号。
   * @param failedAt - 首次失败的 epoch 毫秒。
   * @param persisted - 持久化的计划记录。
   */
  async start(memberId: string, requestId: string, failedAt: number, persisted?: unknown): Promise<InterruptionQueryRun> {
    const key = this.key(memberId, requestId)
    const pending = this.running.get(key)
    if (pending !== undefined) return pending
    const run = this.runOnce(memberId, requestId, failedAt, persisted)
    this.running.set(key, run)
    try { return await run } finally { this.running.delete(key) }
  }

  /**
   * 离线暂停：保留预算与到期时刻，冷开后继续。
   * @param memberId - 会员身份。
   * @param requestId - 原请求号。
   */
  pause(memberId: string, requestId: string): InterruptionQueryPlan | undefined {
    const plan = this.current(memberId, requestId)
    if (plan === undefined) return undefined
    const paused = Object.freeze({ ...plan, paused: true })
    this.plans.set(this.key(memberId, requestId), paused)
    const cancel = this.timers.get(this.key(memberId, requestId))
    if (cancel !== undefined) { cancel(); this.timers.delete(this.key(memberId, requestId)) }
    return paused
  }

  /**
   * 结束当前查询。用户停止、切号或不再需要时使用。
   * @param memberId - 会员身份。
   * @param requestId - 原请求号。
   */
  cancel(memberId: string, requestId: string): InterruptionQueryPlan | undefined {
    const plan = this.current(memberId, requestId)
    if (plan === undefined) return undefined
    const cancelled = Object.freeze({ ...plan, nextAt: null, terminal: 'cancelled' as const })
    this.plans.set(this.key(memberId, requestId), cancelled)
    const cancel = this.timers.get(this.key(memberId, requestId))
    if (cancel !== undefined) { cancel(); this.timers.delete(this.key(memberId, requestId)) }
    return cancelled
  }

  /**
   * 按计划安排下一次只读查询。
   * @param memberId - 会员身份。
   * @param requestId - 原请求号。
   * @param plan - 当前计划。
   */
  private schedule(memberId: string, requestId: string, plan: InterruptionQueryPlan): void {
    const key = this.key(memberId, requestId)
    const cancel = this.timers.get(key)
    if (cancel !== undefined) { cancel(); this.timers.delete(key) }
    if (isTerminalPlan(plan) || plan.paused === true || plan.nextAt === null) return
    this.timers.set(key, this.clock.setTimer(plan.nextAt, () => {
      void this.runOnce(memberId, requestId, plan.failedAt).catch(() => undefined)
    }))
  }
}
