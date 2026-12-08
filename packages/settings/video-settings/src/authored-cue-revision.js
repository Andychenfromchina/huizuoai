/**
 * Revisions of a delivered version whose subtitles were sealed as authored whole sentences
 * (subtitleDisplay.basis === 'AUTHORED_CUES'). A text edit keeps the sealed sentence times;
 * only a split needs word evidence from the source transcript and the parent's sealed segments.
 */

import { simplifiedDisplayTexts } from './authored-word-spelling.js';

const spelling = value => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '');
const EPS = 1e-6;
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

// Use the sealed line's spelling to locate a timed word at the caret.
// Corrections outside that spelling remain part of the displayed text without acquiring a word time.
function authoredCueSpans(cue, sourceWords) {
  if (!Array.isArray(sourceWords)) return { ok: false, reason: 'NO_WORD_EVIDENCE' };
  const run = sourceWords.filter(word => word.start < cue.end - EPS && word.end > cue.start + EPS);
  if (!run.length || Math.abs(run[0].start - cue.start) > EPS || Math.abs(run.at(-1).end - cue.end) > EPS
    || run.some((word, i) => typeof word.text !== 'string' || !Number.isFinite(word.start) || !Number.isFinite(word.end)
      || word.end <= word.start || !Number.isSafeInteger(word.wordIndex) || word.wordIndex < 0
      || i > 0 && (word.wordIndex <= run[i - 1].wordIndex || word.start < run[i - 1].end - EPS))) {
    return { ok: false, reason: 'NO_WORD_EVIDENCE' };
  }
  const forms = simplifiedDisplayTexts(run.map(word => word.text)).map(spelling);
  const source = forms.join('');
  const letters = Array.from(graphemes.segment(cue.text), item => item.segment);
  const folded = simplifiedDisplayTexts(letters);
  let authored = '', textOffset = 0;
  const offsets = new Map([[0, 0]]);
  for (const [i, letter] of letters.entries()) {
    authored += spelling(folded[i]);
    textOffset += letter.length;
    offsets.set(authored.length, textOffset);
  }
  if (!authored) return { ok: false, reason: 'NO_WORD_EVIDENCE' };
  const exact = source === authored;
  const found = new Map();
  const uniqueOffset = text => {
    if (!text) return -1;
    if (!found.has(text)) {
      const at = authored.indexOf(text);
      found.set(text, at >= 0 && at === authored.lastIndexOf(text)
        && source.indexOf(text) === source.lastIndexOf(text) ? at : -1);
    }
    return found.get(text);
  };
  // A single word can establish its start despite corrections on either side only when
  // other distinct source words place it strictly between two matches in the same order.
  const anchors = exact ? [] : forms.map(uniqueOffset);
  const firstAnchor = anchors.findIndex(at => at >= 0), lastAnchor = anchors.findLastIndex(at => at >= 0);
  let previousEnd = 0;
  for (const [i, at] of anchors.entries()) {
    if (at < 0) continue;
    if (at < previousEnd) return { ok: false, reason: 'AMBIGUOUS' };
    previousEnd = at + forms[i].length;
  }
  const spans = [];
  let first = 0, from = 0, sourceOffset = 0;
  for (let i = 1; i < run.length; i++) {
    const left = forms[i - 1], right = forms[i];
    sourceOffset += left.length;
    // A separately timed punctuation or space gives two clocks for one visible caret.
    if (!left || !right) continue;
    let at;
    if (exact) at = sourceOffset;
    else if (i > firstAnchor && i < lastAnchor && anchors[i] >= 0) at = anchors[i];
    else {
      const pairAt = uniqueOffset(left + right);
      if (pairAt < 0) continue;
      at = pairAt + left.length;
    }
    const to = offsets.get(at);
    if (to === undefined) continue;
    if (to <= from) return { ok: false, reason: 'AMBIGUOUS' };
    spans.push({ first, last: i - 1, text: cue.text.slice(from, to) });
    first = i; from = to;
  }
  if (!spans.length && source !== authored) return { ok: false, reason: 'NO_WORD_EVIDENCE' };
  spans.push({ first, last: run.length - 1, text: cue.text.slice(from) });
  return { ok: true, run, spans };
}

/**
 * Sealed half-open source frame intervals of a delivered version, or null when they cannot be trusted.
 * @param {{sourceStartFrame:number,sourceEndFrame:number}[]} segments
 * @returns {[number,number][]|null}
 */
export function sealedFrameRanges(segments) {
  if (!Array.isArray(segments) || !segments.length) return null;
  const ranges = [];
  for (const segment of segments) {
    const start = segment?.sourceStartFrame, end = segment?.sourceEndFrame;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return null;
    if (ranges.length && start <= ranges.at(-1)[1]) return null;
    ranges.push([start, end]);
  }
  return ranges;
}

/**
 * Source-clock second range of one sealed segment, or null when it cannot be trusted.
 * @param {{sourceStartSeconds?:number,sourceEndSeconds?:number,sourceStartFrame:number,sourceEndFrame:number}} segment
 * @param {number} sourceFps
 * @returns {[number,number]|null}
 */
function sealedSegmentSeconds(segment, sourceFps) {
  const start = segment.sourceStartSeconds ?? segment.sourceStartFrame / sourceFps;
  const end = segment.sourceEndSeconds ?? segment.sourceEndFrame / sourceFps;
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? [start, end] : null;
}

/**
 * Word-level timing for one sealed cue, derived from the source transcript and the parent's segments.
 * @param {{cue:{start:number,end:number},authored:{start:number,end:number,text:string},
 *   sourceWords:{wordIndex:number,text:string,start:number,end:number}[],
 *   segments:object[],sourceFps:number}} input
 * @returns {{ok:true,words:{wordIndex:number,text:string,startSeconds:number,endSeconds:number,cutBefore:boolean}[],
 *   segmentIndices:number[]}
 *   |{ok:false,reason:'NO_WORD_EVIDENCE'|'AMBIGUOUS'|'CROSSES_CUT'|'MAPPING_UNAVAILABLE'|'MAPPING_MISMATCH'}}
 */
export function deriveAuthoredCueWords({ cue, authored, sourceWords, segments, sourceFps }) {
  if (!cue || !authored || !Array.isArray(sourceWords) || !Array.isArray(segments) || !segments.length
    || !Number.isFinite(sourceFps) || sourceFps <= 0) return { ok: false, reason: 'NO_WORD_EVIDENCE' };
  const matched = authoredCueSpans(authored, sourceWords);
  if (!matched.ok) return matched;
  const toOutput = (seconds, segment) => {
    const range = sealedSegmentSeconds(segment, sourceFps);
    if (!range || seconds < range[0] - EPS || seconds > range[1] + EPS || !Number.isFinite(segment.outputStartSeconds)) return null;
    return segment.outputStartSeconds + (seconds - range[0]);
  };
  const times = [];
  for (const word of matched.run) {
    const segment = segments.findIndex(item => toOutput(word.start, item) !== null && toOutput(word.end, item) !== null);
    if (segment < 0) return { ok: false, reason: 'CROSSES_CUT' };
    times.push({ start: toOutput(word.start, segments[segment]), end: toOutput(word.end, segments[segment]), segment });
  }
  if (Math.abs(times[0].start - cue.start) > EPS || Math.abs(times.at(-1).end - cue.end) > EPS)
    return { ok: false, reason: 'MAPPING_MISMATCH' };
  const words = matched.spans.map(({ first, last, text }) => ({
    wordIndex: matched.run[first].wordIndex, text, startSeconds: times[first].start, endSeconds: times[last].end,
    cutBefore: first > 0 && times[first - 1].segment === times[first].segment,
  }));
  return { ok: true, words, segmentIndices: matched.spans.map(span => times[span.first].segment) };
}

/**
 * Apply text edits and splits to sealed authored cues. Times of untouched sentences never change.
 * A split is only accepted on a boundary inside one sealed segment: the word before the cut and
 * the word at the cut must both lie in the same retained range. Without verified segments the
 * boundary cannot be checked, so a split is refused rather than guessed.
 * @param {{cues:object[],replacements:object[],wordIndices:number[]|null,
 *   sourceWords:{wordIndex:number,text:string,start:number,end:number}[]|null,
 *   segments?:object[]|null,sourceFps?:number}} input
 * @returns {{ok:true,cues:object[]}|{ok:false,code:string}}
 */
export function reviseAuthoredCues({ cues, replacements, wordIndices, sourceWords, segments = null, sourceFps = Number.NaN }) {
  if (!Array.isArray(cues) || !cues.length || !Array.isArray(replacements) || !replacements.length)
    return { ok: false, code: 'SUBTITLE_CUE_TIMELINE_INVALID' };
  const indexOf = wordIndex => (Array.isArray(wordIndices) ? wordIndices[wordIndex] : wordIndex);
  const edits = new Map();
  for (const item of replacements) {
    const keys = Object.keys(item ?? {}).sort().join(',');
    if (keys !== 'endWordIndex,text,wordIndex' && keys !== 'endWordIndex,split,text,wordIndex')
      return { ok: false, code: 'INVALID_REQUEST' };
    if (!Number.isSafeInteger(item.wordIndex) || item.wordIndex < 0 || item.endWordIndex !== item.wordIndex
      || typeof item.text !== 'string') return { ok: false, code: 'SUBTITLE_CUE_RANGE_UNSUPPORTED' };
    const index = indexOf(item.wordIndex);
    if (!Number.isSafeInteger(index) || index < 0 || index >= cues.length || edits.has(index))
      return { ok: false, code: 'SUBTITLE_CUE_TIMELINE_INVALID' };
    const split = item.split;
    let word;
    if (split !== undefined) {
      if (Object.keys(split).sort().join(',') !== 'rightText,sourceWordIndex' || typeof split.rightText !== 'string'
        || !Number.isSafeInteger(split.sourceWordIndex)) return { ok: false, code: 'INVALID_REQUEST' };
      const cue = cues[index];
      const matched = authoredCueSpans(cue, sourceWords);
      if (!matched.ok) return { ok: false, code: 'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE' };
      const { run, spans } = matched;
      const position = spans.findIndex(span => run[span.first].wordIndex === split.sourceWordIndex);
      if (position <= 0
        || !item.text.trim() || !split.rightText.trim()
        || spelling(item.text) !== spelling(spans.slice(0, position).map(span => span.text).join(''))
        || spelling(split.rightText) !== spelling(spans.slice(position).map(span => span.text).join('')))
        return { ok: false, code: 'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE' };
      const cut = spans[position].first;
      word = run[cut];
      // Both words around the cut must sit in the same sealed segment of the parent version.
      if (!sealedFrameRanges(segments) || !Number.isFinite(sourceFps) || sourceFps <= 0)
        return { ok: false, code: 'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE' };
      const segmentOf = candidate => segments.findIndex(segment => {
        const range = sealedSegmentSeconds(segment, sourceFps);
        return range !== null && candidate.start >= range[0] - EPS && candidate.end <= range[1] + EPS;
      });
      const before = segmentOf(run[cut - 1]), at = segmentOf(run[cut]);
      if (before < 0 || at < 0 || before !== at) return { ok: false, code: 'SUBTITLE_SPLIT_CROSSES_CUT' };
    }
    edits.set(index, { text: item.text, split: split ?? null, word });
  }
  // Apply against the parent's unchanged indices: a split or a deletion never renumbers a later row.
  const next = [];
  for (const [index, cue] of cues.entries()) {
    const edit = edits.get(index);
    if (!edit) { next.push({ ...cue }); continue; }
    if (edit.split) {
      next.push({ ...cue, text: edit.text, end: edit.word.start }, { ...cue, start: edit.word.start, text: edit.split.rightText });
      continue;
    }
    if (edit.text !== '') next.push({ ...cue, text: edit.text });
  }
  if (!next.length) return { ok: false, code: 'INVALID_SUBTITLE_CUE_EDIT' };
  for (let i = 1; i < next.length; i++) if (next[i].start < next[i - 1].end - EPS) return { ok: false, code: 'SUBTITLE_CUE_TIMELINE_INVALID' };
  return { ok: true, cues: next };
}
