/**
 * 服务端 → 客户端 SSE 阶段契约（platform_proxy，horizon-adapter-v1.1）的纯解释层。
 *
 * 权威契约：/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/mm-build110-live-coordination/RETURN-INBOX/server-sse-phase-contract.md
 *
 * 本模块只解释阶段，不产生任何网络动作，也不自动重发。注释帧永不计入
 * firstOutput／firstText／usage／完成；提前 200 只表示会员服务已受理原请求。
 */

/** 契约规定的六个阶段，顺序固定，各自从自己的响应头或注释记录一次。 */
export const SERVER_PHASES = ['server_authorized', 'upstream_headers', 'first_reasoning', 'first_text', 'usage_persisted', 'settled'] as const
/** 一个已识别的服务端阶段。 */
export type ServerPhase = typeof SERVER_PHASES[number]

/** 客户端可以对外报告的传输阶段。 */
export type TransportStage = 'before_send' | 'sending' | 'server_authorized' | 'response_headers' | 'acknowledged' | 'first_output'

/** 一条被识别的阶段注释。注释不是模型内容，也不带语义进度。 */
export interface PhaseComment {
  readonly name: ServerPhase
  /** 只有 upstream_headers 注释才带上游状态。 */
  readonly status?: number
}

/** 阶段解释状态。upstreamProven 区分「上游真的回过头」与「下游提前 200」。 */
export interface PhaseState {
  readonly stage: TransportStage
  /** 上游 HTTP 状态；只来自 upstream_headers 注释或旧服务端的真实上游响应。 */
  readonly upstreamStatus?: number
  /** 已经由 upstream_headers 注释证明上游状态。 */
  readonly upstreamProven: boolean
}

/** 未知帧与旧帧走兼容投影：忽略，不猜测。 */
export function parsePhaseComment(raw: unknown): PhaseComment | undefined {
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (!text.startsWith('huizuo-phase ')) return undefined
  const name = text.slice('huizuo-phase '.length).split(/[\s=]/u, 1)[0]
  if (!name || !(SERVER_PHASES as readonly string[]).includes(name)) return undefined
  const status = /\bstatus=(\d{3})\b/u.exec(text)?.[1]
  const parsed = status === undefined ? undefined : Number(status)
  return Object.freeze({
    name: name as ServerPhase,
    ...(parsed !== undefined && Number.isInteger(parsed) && parsed >= 100 && parsed <= 599 ? { status: parsed } : {}),
  })
}

/**
 * 响应头阶段。提前 200 只记 server_authorized；旧服务端没有该头时，它的 200 就是上游响应。
 * @param headerPhase - 响应头里的 x-horizon-phase。
 */
export function resolveHeaderPhase(headerPhase: string | null | undefined): 'server_authorized' | 'response_headers' {
  return headerPhase === 'server_authorized' ? 'server_authorized' : 'response_headers'
}

/**
 * 应用一条阶段注释。注释永不改变 firstOutput／firstText／usage／完成。
 *
 * server_authorized 注释会撤回被当成上游响应的下游 200：提前 200 只证明会员服务已受理原请求。
 * @param state - 当前阶段状态。
 * @param comment - 已识别的阶段注释。
 */
export function applyPhaseComment(state: PhaseState, comment: PhaseComment): PhaseState {
  if (comment.name === 'upstream_headers') {
    return Object.freeze({
      stage: 'response_headers' as TransportStage,
      upstreamStatus: comment.status ?? state.upstreamStatus,
      upstreamProven: true,
    })
  }
  if (comment.name === 'server_authorized') {
    // 上游状态已被证明时，server_authorized 不再改变更强的阶段事实。
    if (state.upstreamProven) return state
    // 已验回执与首输出比「已受理」更强，不能被降级。
    if (state.stage === 'acknowledged' || state.stage === 'first_output') return state
    return Object.freeze({ stage: 'server_authorized' as TransportStage, upstreamStatus: undefined, upstreamProven: false })
  }
  return state
}
