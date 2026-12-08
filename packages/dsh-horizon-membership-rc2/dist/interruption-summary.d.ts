/**
 * 一次模型中断的客户端事实投影：真实费用、正文阶段、交付结果与可恢复性。
 *
 * 约束（PRD 第 08／10 章与执行说明一.3）：
 * - 79c2f847 已结 ¥0.1086794：主卡必须展示真实费用、NO_TEXT 与交付失败；
 *   不得写「费用未知」，也不得写「正文已找回」。
 * - 旧单没有结果留存时，正文明确「不可恢复」，费用独立保留。
 * - 新结果恢复只用于新请求：恢复成功时附恢复时间与来源。
 * - 未核实不填零；查无匹配一律显示「待核」。
 */
/** 一次中断已被客户端证明的事实。未知一律不推断。 */
export interface InterruptionEvidence {
  /** 这次失败所属的原请求号。 */
  readonly requestId?: string
  /** 原请求的结算查询结论。 */
  readonly settlement?: 'settled' | 'not_found' | 'unknown'
  /** 精确扣费金额；只在已结算且有权威回执时存在。 */
  readonly chargedCny?: string
  /** 费用事件号；有结算才有。 */
  readonly usageEventId?: string
  /** 是否收到过任何模型输出（推理或工具增量）。 */
  readonly outputSeen?: boolean
  /** 是否收到过可见正文。 */
  readonly textSeen?: boolean
  /** 是否验过受理回执。回执只证明代理受理，不证明模型收件。 */
  readonly acknowledged?: boolean
  /** 底层诊断码，只作详情，不作业务结论。 */
  readonly causeCode?: string
}
/** 原请求正文当前的可取回状态。 */
export type ResultAvailability = {
  kind: 'unavailable'
  reason: 'not_retained' | 'expired' | 'conflict' | 'gap' | 'no_result_store'
} | {
  kind: 'partial'
  recoveredAt: string
  source: 'result_store'
  text: string
  gapAt: number | null
  lastPersistedSeq: number | null
} | {
  kind: 'recoverable'
  expiresAt?: string
} | {
  kind: 'recovered'
  recoveredAt: string
  source: 'result_store'
  text?: string
}
/** 中断卡片需要的最小结构化事实。 */
export interface InterruptionSummary {
  /** 已结算的精确金额；未核实时保持待核，绝不填零。 */
  readonly fee: {
    kind: 'settled'
    cny: string
    usageEventId?: string
  } | {
    kind: 'pending'
  }
  /** 正文阶段。推理不算正文。 */
  readonly text: 'NO_TEXT' | 'PARTIAL_TEXT'
  /** 正文可取回状态。 */
  readonly content: ResultAvailability
  /** 主卡文案。 */
  readonly message: string
}
/** 中断发生前的失败层。只反映客户端当时掌握的事实。 */
export declare function interruptionStage(evidence: InterruptionEvidence): string
/** 正文可取回状态的文案。缺内容必须明确「不可恢复」，不得说正文已找回。 */
export declare function describeContentAvailability(availability: ResultAvailability): string
/**
 * 投影一次中断。已结算必须给出精确金额；未核实一律待核；正文缺失明确不可恢复。
 * @param evidence - 客户端已证明的事实。
 * @param content - 正文可取回状态。
 */
export declare function summarizeInterruption(evidence: InterruptionEvidence, content: ResultAvailability): InterruptionSummary
/** 把只读恢复结果投影为展示可用性：缺段仍显示部分，过期显示原文不可取回。 */
export declare function projectRecoveredBody(body: {
  text: string
  complete: boolean
  partial: boolean
  expired: boolean
  conflict: boolean
  gapAt: number | null
  lastPersistedSeq: number | null
  notice?: string
}): ResultAvailability
