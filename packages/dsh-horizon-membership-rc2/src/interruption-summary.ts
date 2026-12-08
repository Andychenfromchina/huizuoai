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
export type ResultAvailability =
  | { kind: 'unavailable'; reason: 'not_retained' | 'expired' | 'conflict' | 'gap' | 'no_result_store' }
  | { kind: 'partial'; recoveredAt: string; source: 'result_store'; text: string; gapAt: number | null; lastPersistedSeq: number | null }
  | { kind: 'recoverable'; expiresAt?: string }
  | { kind: 'recovered'; recoveredAt: string; source: 'result_store' ; text?: string }

/** 中断卡片需要的最小结构化事实。 */
export interface InterruptionSummary {
  /** 已结算的精确金额；未核实时保持待核，绝不填零。 */
  readonly fee: { kind: 'settled'; cny: string; usageEventId?: string } | { kind: 'pending' }
  /** 正文阶段。推理不算正文。 */
  readonly text: 'NO_TEXT' | 'PARTIAL_TEXT'
  /** 正文可取回状态。 */
  readonly content: ResultAvailability
  /** 主卡文案。 */
  readonly message: string
}

const partialReply = '已收到部分回复，后续内容中断。'
const noTextReply = '连接已中断，尚未收到回复正文。'
const acknowledgedNoOutput = '已收到受理回执，回复在输出前中断。'
const noAcknowledgement = '未取得有效受理回执。'

/** 中断发生前的失败层。只反映客户端当时掌握的事实。 */
export function interruptionStage(evidence: InterruptionEvidence): string {
  if (evidence.textSeen === true) return partialReply
  if (evidence.outputSeen === true) return noTextReply
  if (evidence.acknowledged === true) return acknowledgedNoOutput
  return noAcknowledgement
}

/** 正文可取回状态的文案。缺内容必须明确「不可恢复」，不得说正文已找回。 */
export function describeContentAvailability(availability: ResultAvailability): string {
  if (availability.kind === 'recovered') {
    return '已按原号取回正文（恢复时间 ' + availability.recoveredAt + '，来源：结果留存）。'
      + (availability.text ? '\n' + availability.text : '')
  }
  if (availability.kind === 'partial') {
    return '已按原号取回部分正文（恢复时间 ' + availability.recoveredAt + '，来源：结果留存）；仍有缺口，不能拼成完整终稿。'
      + '\n' + availability.text
  }
  if (availability.kind === 'recoverable') {
    return availability.expiresAt === undefined
      ? '正文可在有效期内按原号取回。'
      : '正文可在有效期内按原号取回（到期 ' + availability.expiresAt + '）。'
  }
  if (availability.reason === 'expired') return '正文不可恢复（原文不可取回）：留存已到期，账项独立保留。'
  if (availability.reason === 'conflict') return '正文不可恢复：结果帧冲突，本次交付已停止。'
  if (availability.reason === 'gap') return '正文不可恢复：结果有缺口，不能拼成完整终稿。'
  if (availability.reason === 'no_result_store') return '正文不可恢复：当前服务端没有结果留存接口。'
  return '正文不可恢复：本次请求未留存正文，查单记录只有状态与摘要，无法还原内容。'
}

/**
 * 投影一次中断。已结算必须给出精确金额；未核实一律待核；正文缺失明确不可恢复。
 * @param evidence - 客户端已证明的事实。
 * @param content - 正文可取回状态。
 */
export function summarizeInterruption(evidence: InterruptionEvidence, content: ResultAvailability): InterruptionSummary {
  const text: 'NO_TEXT' | 'PARTIAL_TEXT' = evidence.textSeen === true ? 'PARTIAL_TEXT' : 'NO_TEXT'
  const settled = evidence.settlement === 'settled'
  const amount = evidence.chargedCny
  const hasAmount = settled && typeof amount === 'string' && /^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/u.test(amount)
  const fee: InterruptionSummary['fee'] = hasAmount
    ? Object.freeze({ kind: 'settled' as const, cny: amount,
      ...(evidence.usageEventId === undefined ? {} : { usageEventId: evidence.usageEventId }) })
    : Object.freeze({ kind: 'pending' as const })
  const stage = interruptionStage(evidence)
  const detail = describeContentAvailability(content)
  let message: string
  if (hasAmount) {
    // 真实费用与正文状态同时给出；查单记录无法还原内容时不承诺恢复。
    message = text === 'PARTIAL_TEXT'
      ? '会员已扣 ¥' + amount + '。本机只收到部分正文，查单记录无法还原缺失部分。'
      : '会员已扣 ¥' + amount + '。本机未收到正文，查单记录无法还原内容。'
  } else if (settled) {
    // 已结算但金额未证实时仍走旧文案，不写「费用未知」，也不虚构零费用。
    message = stage + '原请求已结算，可在关联请求中核对账单。'
  } else if (evidence.settlement === 'not_found') {
    message = stage + '暂未查到原请求，处理和计费状态待确认。'
  } else {
    message = stage + '原请求状态待确认，可在关联请求中核对。'
  }
  if (evidence.causeCode !== undefined && evidence.causeCode !== '') message += '（诊断码 ' + evidence.causeCode + '）'
  // 「未留存」已由正文不可恢复的结算文案说明，不再重复；其余原因与可取回状态必须单独给出。
  const contentExplained = content.kind !== 'unavailable' || content.reason !== 'not_retained'
  return Object.freeze({ fee, text, content, message: contentExplained ? message + detail : message })
}

/** 把只读恢复结果投影为展示可用性：缺段仍显示部分，过期显示原文不可取回。 */
export function projectRecoveredBody(body: {
  text: string
  complete: boolean
  partial: boolean
  expired: boolean
  conflict: boolean
  gapAt: number | null
  lastPersistedSeq: number | null
  notice?: string
}): ResultAvailability {
  if (body.expired) return { kind: 'unavailable', reason: 'expired' }
  if (body.conflict) return { kind: 'unavailable', reason: 'conflict' }
  // 没有正文就不得声称已恢复：空正文与有正文必须分开。
  if (body.text.length === 0) return { kind: 'unavailable', reason: 'not_retained' }
  const recoveredAt = new Date().toISOString()
  if (body.complete) return { kind: 'recovered', recoveredAt, source: 'result_store', text: body.text }
  return { kind: 'partial', recoveredAt, source: 'result_store', text: body.text, gapAt: body.gapAt, lastPersistedSeq: body.lastPersistedSeq }
}
