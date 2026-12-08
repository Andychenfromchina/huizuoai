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
export declare const READ_ONLY_QUERY_DELAYS_MS: readonly [2000, 5000, 15000, 30000, 60000]
/** 查询预算：五次只读查询。 */
export declare const READ_ONLY_QUERY_BUDGET: 5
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
export declare const QUERY_JITTER_MAX_MS = 1500
/**
 * 确定性的抖动：同一原号与同一序号永远得到同一个偏移，便于复算与测试。
 * @param requestId - 原请求号。
 * @param attempt - 第几次查询（从 0 起）。
 */
export declare function queryJitterMs(requestId: string, attempt: number): number
/**
 * 建立一个查询计划。首次查询在失败后 2 秒。
 * @param requestId - 原请求号。
 * @param memberId - 会员身份。
 * @param failedAt - 首次失败的 epoch 毫秒。
 */
export declare function createInterruptionQueryPlan(requestId: string, memberId: string, failedAt: number): InterruptionQueryPlan
/** 计划是否已经终结。 */
export declare function isTerminalPlan(plan: InterruptionQueryPlan): boolean
/**
 * 计划是否已经排空预算。耗尽后显示待核、最后时间与手动只读入口。
 * @param plan - 当前计划。
 */
export declare function isExhaustedPlan(plan: InterruptionQueryPlan): boolean
/**
 * 计划是否该在此时发起下一次只读查询。离线、终结、未到期都返回 false。
 * @param plan - 当前计划。
 * @param now - 当前 epoch 毫秒。
 */
export declare function shouldQueryNow(plan: InterruptionQueryPlan, now: number): boolean
/**
 * 安排下一次只读查询。间隔从首次失败起算，Retry-After 与抖动只会让它更晚。
 * @param plan - 当前计划。
 * @param retryAfterUntil - 服务端要求的最早可查时刻。
 * @param now - 当前 epoch 毫秒。
 */
export declare function scheduleNextQuery(plan: InterruptionQueryPlan, now: number, retryAfterUntil?: number): InterruptionQueryPlan
/**
 * 记录一次失败的只读查询，并安排下一次。
 * @param plan - 当前计划。
 * @param failure - 失败分类。
 * @param now - 当前 epoch 毫秒。
 * @param retryAfterUntil - 服务端要求的最早可查时刻。
 */
export declare function applyRecoveryFailure(
  plan: InterruptionQueryPlan,
  failure: RecoveryFailureKind,
  now: number,
  retryAfterUntil?: number,
): InterruptionQueryPlan
/**
 * 记录一次成功的只读查询。原请求已结算或有权威终态时结束当前查询。
 * @param plan - 当前计划。
 * @param outcome - 服务端给出的状态。
 * @param now - 当前 epoch 毫秒。
 */
export declare function applyRecoveryResult(
  plan: InterruptionQueryPlan,
  outcome: 'settled' | 'terminal' | 'pending',
  now: number,
): InterruptionQueryPlan
/**
 * 离线暂停。不发起查询，也不消耗预算；到期时刻原样保留，冷开后继续。
 * @param plan - 当前计划。
 */
export declare function pauseOfflinePlan(plan: InterruptionQueryPlan): InterruptionQueryPlan
/**
 * 结束当前查询。用户停止、切号或不再需要时使用。
 * @param plan - 当前计划。
 */
export declare function cancelPlan(plan: InterruptionQueryPlan): InterruptionQueryPlan
/**
 * 分类一次只读查询的失败。404／网络／未登录／超时／绑定冲突分别留痕，不合并成一种。
 * @param error - 查询抛出的错误。
 */
export declare function classifyRecoveryFailure(error: unknown): RecoveryFailureKind
/**
 * 读取服务端的 Retry-After。它只推迟下一次只读查询，不改变预算。
 * @param headers - 响应的头读取器。
 * @param now - 当前 epoch 毫秒，用于换算绝对时间。
 */
export declare function parseRetryAfterMs(headers: {
  get(name: string): string | null
} | undefined, now: number): number | undefined
/**
 * 从持久化记录恢复计划。冷开继承剩余预算：已用次数与到期时刻都原样带回。
 * @param raw - 未经校验的持久化记录。
 */
export declare function parseQueryPlan(raw: unknown): InterruptionQueryPlan | null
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
export declare const defaultInterruptionQueryClock: InterruptionQueryClock
/** 服务端事实映射到计划的推进方式。 */
export declare function classifyObservation(observation: InterruptionQueryObservation): 'settled' | 'terminal' | 'pending'
/**
 * 有界只读查询调度器。
 *
 * 同一个会员的同一个原号只保留一条计划；并发启动只跑一次读取。
 */
export declare class BoundedInterruptionQuery {
  private readonly plans
  private readonly running
  private readonly timers
  private readonly readOnly
  private readonly clock
  /** 计划落盘；冷开时原样带回，剩余预算继续有效。 */
  private readonly persist
  constructor(readOnly: InterruptionQueryReader, clock?: InterruptionQueryClock, persist?: (
    plan: InterruptionQueryPlan,
  ) => Promise<void>)
  /** 计划键：按会员与原号合并并发。 */
  private key
  /**
     * 取得计划。已有未终结的计划优先；否则用持久化记录冷开继承剩余预算。
     * @param memberId - 会员身份。
     * @param requestId - 原请求号。
     * @param failedAt - 首次失败的 epoch 毫秒。
     * @param persisted - 持久化的计划记录。
     */
  plan(memberId: string, requestId: string, failedAt: number, persisted?: unknown): InterruptionQueryPlan
  /** 当前计划；没有计划时返回 undefined。 */
  current(memberId: string, requestId: string): InterruptionQueryPlan | undefined
  /**
     * 执行一次只读查询并推进计划。不到期时原样返回，不发查询。
     * @param memberId - 会员身份。
     * @param requestId - 原请求号。
     * @param failedAt - 首次失败的 epoch 毫秒。
     * @param persisted - 持久化的计划记录。
     */
  runOnce(memberId: string, requestId: string, failedAt: number, persisted?: unknown): Promise<InterruptionQueryRun>
  /**
     * 启动或继续这条查询。并发启动只跑一次读取，之后按计划继续。
     * @param memberId - 会员身份。
     * @param requestId - 原请求号。
     * @param failedAt - 首次失败的 epoch 毫秒。
     * @param persisted - 持久化的计划记录。
     */
  start(memberId: string, requestId: string, failedAt: number, persisted?: unknown): Promise<InterruptionQueryRun>
  /**
     * 离线暂停：保留预算与到期时刻，冷开后继续。
     * @param memberId - 会员身份。
     * @param requestId - 原请求号。
     */
  pause(memberId: string, requestId: string): InterruptionQueryPlan | undefined
  /**
     * 结束当前查询。用户停止、切号或不再需要时使用。
     * @param memberId - 会员身份。
     * @param requestId - 原请求号。
     */
  cancel(memberId: string, requestId: string): InterruptionQueryPlan | undefined
  /**
     * 按计划安排下一次只读查询。
     * @param memberId - 会员身份。
     * @param requestId - 原请求号。
     * @param plan - 当前计划。
     */
  private schedule
}
