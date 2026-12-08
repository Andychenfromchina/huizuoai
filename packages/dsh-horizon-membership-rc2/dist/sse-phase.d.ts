/**
 * 服务端 → 客户端 SSE 阶段契约（platform_proxy，horizon-adapter-v1.1）的纯解释层。
 *
 * 权威契约：/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/mm-build110-live-coordination/RETURN-INBOX/server-sse-phase-contract.md
 *
 * 本模块只解释阶段，不产生任何网络动作，也不自动重发。注释帧永不计入
 * firstOutput／firstText／usage／完成；提前 200 只表示会员服务已受理原请求。
 */
/** 契约规定的六个阶段，顺序固定，各自从自己的响应头或注释记录一次。 */
export declare const SERVER_PHASES: readonly ['server_authorized', 'upstream_headers', 'first_reasoning', 'first_text', 'usage_persisted', 'settled']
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
export declare function parsePhaseComment(raw: unknown): PhaseComment | undefined
/**
 * 响应头阶段。提前 200 只记 server_authorized；旧服务端没有该头时，它的 200 就是上游响应。
 * @param headerPhase - 响应头里的 x-horizon-phase。
 */
export declare function resolveHeaderPhase(headerPhase: string | null | undefined): 'server_authorized' | 'response_headers'
/**
 * 应用一条阶段注释。注释永不改变 firstOutput／firstText／usage／完成。
 *
 * server_authorized 注释会撤回被当成上游响应的下游 200：提前 200 只证明会员服务已受理原请求。
 * @param state - 当前阶段状态。
 * @param comment - 已识别的阶段注释。
 */
export declare function applyPhaseComment(state: PhaseState, comment: PhaseComment): PhaseState
