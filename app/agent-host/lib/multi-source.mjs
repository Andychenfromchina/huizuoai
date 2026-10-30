// Chat C, FOLLOWUP-C-14 (C14-3): a 人设 edit of a folder with several clips, per the owner's decision of 19 Oct 05:45
// (OWNER-DECISIONS-20261019-0545.md item 2): ASR and selection per source, then compose only the kept ranges.
// Design: dev-c/settings-c12/DESIGN-MULTI-CLIP.md. Chat C's half: the produce_video lifecycle. Chat E's half (the engine)
// answers DESIGN §3 in MULTI-CLIP-CONTRACT.md; until it lands, `perSourceSupported` is false and pipelines.mjs keeps the
// 03:38 whole-clip concat path.
//
// The engine is reached only through three calls (the interface the test double implements):
//   prepare(index, request)            one source's selection preparation   → { action:'selectionPrepared', selection }
//   page(index, operationId, offset)   one page of that source's transcript → { selection }
//   compose(request)                   one render of the kept ranges        → baishang-video-settings-render.v1 receipt
// Provisional field names, for chat E to confirm or rename (DESIGN §3.2): the render request's `selectionSources`, and
// the read's `features.perSourceSelection === 1`.

export const MULTI_SOURCE_SCHEMA = 'huizuo-multi-source.v1';
// R69 / UR-10 (C §3.4): up to the folder-listing limit (99), each source prepared on its own (was 16).
export { MAX_SOURCES } from './plan-limits.mjs';

/** Does this engine (a video_settings read value) offer per-source selection and kept-ranges composition? */
export function perSourceSupported(readValue) {
  return readValue?.features?.perSourceSelection === 1;
}

/** The per-source state kept in the pipeline record (p.data.multiSource). */
export function newMultiSource(paths, baseOperationId) {
  return { schema: MULTI_SOURCE_SCHEMA, planOperationId: baseOperationId, state: 'PREPARING', plan: null,
    clips: paths.map((path, index) => ({ index, path, name: path.split('/').pop(), sha256: null, operationId: `${baseOperationId}-s${index + 1}`,
      selection: null, paging: { expected: 0, complete: false, nextOffset: 0 } })) };
}

/** Pages count only in order from offset 0, per source, attempt and transcript (as C11-4 for one source). */
export function notePage(clip, selection, offset) {
  const id = [selection.attemptId ?? null, selection.transcriptSha256 ?? null].join(':');
  if (clip.paging.id !== id) clip.paging = { id, expected: 0, complete: false, nextOffset: 0 };
  // Only an explicit null ends a transcript (as for one source); a missing nextOffset never completes it.
  if (!clip.paging.complete && offset === clip.paging.expected && (selection.nextOffset === null || Number.isSafeInteger(selection.nextOffset))) {
    clip.paging.expected = selection.nextOffset;
    clip.paging.complete = selection.nextOffset === null;
  }
  clip.paging.nextOffset = clip.paging.complete ? null : clip.paging.expected;
}

const RANGE_EPSILON = 1e-6;
/**
 * Check a `parts` plan against the prepared sources and build the composition request fields.
 * Every source must be read to its last page; each part names one prepared source (its operationId, attempt and
 * transcript); ranges are in that source's own time, increasing, non-overlapping. Sources may be left out (nothing
 * kept from them) but not repeated out of order inside one part.
 */
export function buildComposition(ms, plan) {
  const unread = ms.clips.find(clip => clip.paging.complete !== true);
  if (unread) return { ok: false, code: 'SELECTION_PAGES_UNREAD', field: 'selectionPage', nextOffset: unread.paging.nextOffset ?? 0, operationId: unread.operationId,
    message: `素材「${unread.name}」的转写还有未读分页：先传 selectionPage {operationId:"${unread.operationId}",offset:${unread.paging.nextOffset ?? 0}} 读完每个素材的全部分页，再传 selectionPlan。` };
  if (!Array.isArray(plan?.parts) || !plan.parts.length || plan.parts.length > 64 || typeof plan.reason !== 'string' || !plan.reason.trim())
    return { ok: false, code: 'SELECTION_PLAN_INVALID', field: 'selectionPlan', message: '多素材选段需要 reason 和按时间线顺序的 parts（每段注明素材的 operationId）。' };
  const clips = [], selectionSources = [];
  for (const [i, part] of plan.parts.entries()) {
    const clip = ms.clips.find(c => c.operationId === part?.operationId);
    const field = `selectionPlan.parts[${i}]`;
    if (!clip || !clip.selection) return { ok: false, code: 'SELECTION_SOURCE_UNKNOWN', field, message: `${field}.operationId 不是本任务已准备的素材。` };
    if (part.attemptId !== clip.selection.attemptId || part.transcriptSha256 !== clip.selection.transcriptSha256)
      return { ok: false, code: 'SELECTION_SOURCE_MISMATCH', field, message: `${field} 的 attemptId/transcriptSha256 与素材「${clip.name}」的转写不一致。` };
    if (!Array.isArray(part.ranges) || !part.ranges.length) return { ok: false, code: 'SELECTION_PLAN_INVALID', field: field + '.ranges', message: '每段至少一个时间范围。' };
    let last = -Infinity;
    for (const [j, range] of part.ranges.entries()) {
      if (!Number.isFinite(range?.startSeconds) || !Number.isFinite(range?.endSeconds) || range.startSeconds < 0 || range.endSeconds <= range.startSeconds || range.startSeconds < last - RANGE_EPSILON)
        return { ok: false, code: 'SELECTION_PLAN_INVALID', field: `${field}.ranges[${j}]`, message: '时间范围须为该素材自身时间、递增且不重叠。' };
      last = range.endSeconds;
      clips.push({ source: { path: clip.path, sha256: clip.sha256 }, startSeconds: range.startSeconds, endSeconds: range.endSeconds });
    }
    selectionSources.push({ operationId: clip.operationId, attemptId: part.attemptId, transcriptSha256: part.transcriptSha256,
      ranges: part.ranges.map(r => ({ startSeconds: r.startSeconds, endSeconds: r.endSeconds })), ...(part.dialogue !== undefined ? { dialogue: structuredClone(part.dialogue) } : {}) });
  }
  return { ok: true, sourcePlan: { mode: 'concat', clips }, selectionSources };
}

/** What the model sees after each step: every source with its current page, and what to do next. */
export function sourcesView(ms, current = null) {
  const next = ms.clips.find(c => !c.selection) ? 'wait_preparation' : ms.clips.find(c => c.paging.complete !== true) ? 'read_next_page' : 'select_ranges';
  return {
    action: 'selectionPrepared', planOperationId: ms.planOperationId, nextAction: next,
    sources: ms.clips.map(c => ({ index: c.index + 1, name: c.name, operationId: c.operationId, attemptId: c.selection?.attemptId ?? null,
      transcriptSha256: c.selection?.transcriptSha256 ?? null, nextOffset: c.paging.complete ? null : c.paging.nextOffset,
      ...(current && current.operationId === c.operationId ? { offset: current.offset, page: current.page } : {}) })),
  };
}
