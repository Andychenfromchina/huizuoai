/**
 * 错误卡与关联请求的精确定位：从失败事件带入的原号，按原会员、原会话、原轮步定位那一笔。
 *
 * 约束（PRD 第 10 章与验收 T08）：
 * - 8/8 首开即选正确原号；刷新保留明确手选，再点错误卡回到故障号。
 * - 旧档只在唯一可证时定位；多义时列出候选，禁止默认展示别笔费用。
 * - 晚到的旧查询不得覆盖更高修订。
 *
 * 本模块是纯函数：不发请求、不读文件、不改状态。
 */

/** 失败事件带入的定位凭据。 */
export interface MemberTurnFocus {
  /** 这次失败所属的原请求号。 */
  readonly requestId: string
  /** 服务端尝试号；已知时用于排除换过尝试的旧记录。 */
  readonly attemptId?: string
  /** 原会话。 */
  readonly sessionId: string
  /** 原轮起点。 */
  readonly turnStartSeq: number
  /** 失败步的事件序号。只作定位凭据与显示，不用来筛候选。 */
  readonly stepSeq?: number
  /** 身份修订。旧修订的迟到结果不得覆盖。 */
  readonly identityRevision: number
}

/** 一条关联请求。字段取自 Host 的关联请求列表。 */
export interface MemberTurnCandidate {
  readonly requestId: string
  readonly callKind?: string
  readonly stepStartSeq?: number | null
  readonly proxyEvidence?: { readonly attemptId?: string } | undefined
  /** 客户端自报用量的请求；它们不是服务端账页的目标。 */
  readonly directUsage?: unknown
}

const uuid = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)

/**
 * 校验并标准化一份定位凭据。任何一项不可信就整体作废，绝不部分采信。
 * @param raw - 未经校验的定位凭据。
 * @returns 通过全部校验的定位凭据，或 null。
 */
export function normalizeTurnFocus(raw: unknown): MemberTurnFocus | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (!uuid(record.requestId)) return null
  if (typeof record.sessionId !== 'string' || record.sessionId.trim() === '' || record.sessionId.length > 200) return null
  if (!Number.isSafeInteger(record.turnStartSeq) || (record.turnStartSeq as number) < 0) return null
  if (!Number.isSafeInteger(record.identityRevision) || (record.identityRevision as number) < 0) return null
  if (record.stepSeq !== undefined && (!Number.isSafeInteger(record.stepSeq) || (record.stepSeq as number) < 0)) return null
  if (record.attemptId !== undefined && (typeof record.attemptId !== 'string' || record.attemptId.trim() === '')) return null
  return Object.freeze({
    requestId: (record.requestId).toLowerCase(),
    ...(record.attemptId === undefined ? {} : { attemptId: record.attemptId }),
    sessionId: record.sessionId,
    turnStartSeq: record.turnStartSeq as number,
    ...(record.stepSeq === undefined ? {} : { stepSeq: record.stepSeq as number }),
    identityRevision: record.identityRevision as number,
  })
}

/**
 * 生成刷新前后保持稳定的定位键。
 * @param focus - 已核验的定位凭据。
 * @returns 此定位凭据的唯一键。
 */
export function focusKey(focus: MemberTurnFocus): string {
  return [focus.sessionId, focus.turnStartSeq, focus.requestId, focus.attemptId ?? '', focus.identityRevision].join('|')
}

/** 定位结果。多义与缺失都不给默认项。 */
export type FocusResolution =
  | { readonly kind: 'exact'; readonly requestId: string }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly string[] }
  | { readonly kind: 'mismatch'; readonly requestId: string; readonly candidates: readonly string[] }
  | { readonly kind: 'missing'; readonly candidates: readonly string[] }

/**
 * 生成候选的原请求号列表。
 * @param candidates - 本轮关联请求。
 * @returns 按原顺序排列的小写请求号。
 */
export function candidateIds(candidates: readonly MemberTurnCandidate[]): string[] {
  return candidates.map(candidate => candidate.requestId.toLowerCase())
}

/**
 * 按原号定位那一笔。请求号唯一可证才是 exact；换过尝试的旧记录算 mismatch。
 * @param candidates - 本轮全部关联请求。
 * @param focus - 失败事件带入的定位凭据。
 * @returns 原号匹配、歧义、失配或缺失的结果。
 */
export function resolveFocusedRequest(candidates: readonly MemberTurnCandidate[], focus: MemberTurnFocus): FocusResolution {
  const wanted = focus.requestId.toLowerCase()
  const matches = candidates.filter(candidate => candidate.requestId.toLowerCase() === wanted)
  const [match] = matches
  if (!match) return Object.freeze({ kind: 'missing' as const, candidates: candidateIds(candidates) })
  if (matches.length > 1) return Object.freeze({ kind: 'ambiguous' as const, candidates: candidateIds(matches) })
  const attemptId = focus.attemptId
  const observed = match.proxyEvidence?.attemptId
  if (attemptId !== undefined && observed !== undefined && observed !== attemptId) {
    // 原号在列，但本地记录的尝试号已变；不展示这一笔的费用。
    return Object.freeze({ kind: 'mismatch' as const, requestId: wanted, candidates: candidateIds(candidates) })
  }
  return Object.freeze({ kind: 'exact' as const, requestId: match.requestId.toLowerCase() })
}

/**
 * 筛选能归属到账页的主模型请求。
 * @param candidates - 本轮关联请求。
 * @returns 按原顺序排列、没有客户端自报用量的主请求号。
 */
export function proxyMainCandidates(candidates: readonly MemberTurnCandidate[]): string[] {
  return candidates
    .filter(candidate => candidate.callKind === 'main' && candidate.directUsage === undefined)
    .map(candidate => candidate.requestId.toLowerCase())
}

/** 选中来源。 */
export type SelectionSource = 'focus' | 'manual' | 'unique' | 'none'

/** 面板当前选中项。 */
export interface TurnSelection {
  /** 选中的原号；多义或缺失时为 null，绝不落到别笔。 */
  readonly requestId: string | null
  readonly source: SelectionSource
  /** 可供用户手选的候选。 */
  readonly candidates: readonly string[]
}

/** 面板当前的选中状态。 */
export interface PreviousSelection {
  readonly requestId: string | null
  readonly source: SelectionSource
}

/** 一次选择计算的全部输入。 */
export interface SelectionInput {
  readonly candidates: readonly MemberTurnCandidate[]
  /** 错误卡带入的定位凭据。 */
  readonly focus?: MemberTurnFocus | null
  /** true 表示这是用户刚点的错误卡，而不是刷新。 */
  readonly explicit?: boolean
  /** 面板当前选中项；刷新时保留。 */
  readonly previous?: PreviousSelection | null
}

/**
 * 决定面板选中哪一笔。
 *
 * - 定位可证时选它；用户刚点错误卡时，定位优先于旧的手选。
 * - 刷新时保留明确的手选。
 * - 没有定位凭据时，只在唯一可证的一笔上默认选中。
 * - 其余情况不选：多义与缺失都列出候选，禁止默认展示别笔费用。
 * @param input - 一次选择计算的全部输入。
 * @returns 带选中来源和候选项的面板选择。
 */
export function resolveTurnSelection(input: SelectionInput): TurnSelection {
  const candidates = input.candidates
  const focus = input.focus ?? null
  const manual = input.previous?.source === 'manual' && input.previous.requestId !== null
    && candidateIds(candidates).includes(input.previous.requestId.toLowerCase())
    ? input.previous.requestId.toLowerCase() : undefined
  if (focus !== null) {
    const resolution = resolveFocusedRequest(candidates, focus)
    if (resolution.kind === 'exact') {
      // 定位可证时选它；用户刚点错误卡（explicit）时定位优先于旧的手选。
      if (manual === undefined || input.explicit === true) {
        return Object.freeze({ requestId: resolution.requestId, source: 'focus', candidates: candidateIds(candidates) })
      }
      return Object.freeze({ requestId: manual, source: 'manual', candidates: candidateIds(candidates) })
    }
    if (manual !== undefined) {
      return Object.freeze({ requestId: manual, source: 'manual', candidates: candidateIds(candidates) })
    }
    // 原号不可证：不给默认项，列出候选让用户选。
    return Object.freeze({ requestId: null, source: 'none', candidates: resolution.candidates })
  }
  if (manual !== undefined) {
    return Object.freeze({ requestId: manual, source: 'manual', candidates: candidateIds(candidates) })
  }
  const unique = proxyMainCandidates(candidates)
  const [onlyRequest] = unique
  if (unique.length === 1 && onlyRequest !== undefined) {
    return Object.freeze({ requestId: onlyRequest, source: 'unique', candidates: candidateIds(candidates) })
  }
  return Object.freeze({ requestId: null, source: 'none', candidates: unique })
}

/** 会员身份与修订。旧修订的迟到结果不得覆盖。 */
export interface MemberIdentityRevision {
  readonly memberId: string
  readonly revision: number
}

/**
 * 迟到的旧结果是否已经过期。切号或修订前进后，旧回复一律不采用。
 * @param current - 当前观察到的身份。
 * @param expected - 发起这次读取时的身份。
 * @returns 会员身份或修订已变化时为 true。
 */
export function isStaleIdentity(current: MemberIdentityRevision, expected: MemberIdentityRevision): boolean {
  return current.memberId !== expected.memberId || current.revision !== expected.revision
}
