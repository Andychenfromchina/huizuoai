/**
 * Word-level read projection for a delivered version whose subtitles were sealed as authored whole
 * sentences (subtitleDisplay.basis === 'AUTHORED_CUES').
 *
 * The renderer's final subtitle document carries one synthetic word per sealed sentence, so a card
 * that reads it can never offer an intra-sentence cut. This projection derives real word boundaries
 * from already sealed evidence: the parent's output-clock cues, the ledger's authored source-clock
 * cues, the parent's sealed segments and the same-source transcript words.
 *
 * Corrected text keeps its authored spelling. Only verified adjacent source words supply a cut.
 * When a sentence has no such words it remains editable as a whole.
 */

import { deriveAuthoredCueWords, sealedFrameRanges } from './authored-cue-revision.js';

/**
 * @param {{outputCues:object[],authoredCues:object[],
 *   sourceWords:{wordIndex:number,text:string,start:number,end:number}[]|null,
 *   segments:object[]|null,sourceFps:number}} input
 * @returns {{ok:true,evidence:{available:boolean,reason:string|null},
 *   words:{wordIndex:number,sourceWordIndex:number|null,text:string,startSeconds:number,endSeconds:number,
 *     cutBefore:boolean}[],
 *   cues:{index:number,start:number,end:number,text:string,wordIndices:number[],
 *     split:{available:boolean,reason:string|null}}[]}
 *   |{ok:false,code:string,cueIndex?:number}}
 */
export function deriveAuthoredCueTimeline({ outputCues, authoredCues, sourceWords, segments, sourceFps, evidenceReason }) {
  if (!Array.isArray(outputCues) || !outputCues.length || outputCues.length > 20000
    || !Array.isArray(authoredCues) || authoredCues.length !== outputCues.length) {
    return { ok: false, code: 'SUBTITLE_CUE_TIMELINE_INVALID' };
  }
  for (const [index, cue] of outputCues.entries()) {
    const authored = authoredCues[index];
    if (!cue || !authored || typeof cue.text !== 'string' || !cue.text || authored.text !== cue.text
      || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start) {
      return { ok: false, code: 'SUBTITLE_CUE_TIMELINE_INVALID', cueIndex: index };
    }
  }
  const evidence = !Array.isArray(sourceWords) || !sourceWords.length || !sealedFrameRanges(segments)
    || !Number.isFinite(sourceFps) || sourceFps <= 0
    ? { available: false, reason: typeof evidenceReason === 'string' && evidenceReason ? evidenceReason : 'NO_WORD_EVIDENCE' }
    : { available: true, reason: null };
  const words = [], cues = [];
  for (const [index, cue] of outputCues.entries()) {
    const derived = evidence.available
      ? deriveAuthoredCueWords({
        cue: { start: cue.start, end: cue.end }, authored: authoredCues[index], sourceWords, segments, sourceFps,
      })
      : { ok: false, reason: evidence.reason };
    const wordIndices = [];
    let cuttable = false;
    if (derived.ok) {
      for (const word of derived.words) {
        const cutBefore = word.cutBefore;
        if (cutBefore) cuttable = true;
        wordIndices.push(words.length);
        words.push({
          wordIndex: words.length, sourceWordIndex: word.wordIndex, text: word.text,
          startSeconds: word.startSeconds, endSeconds: word.endSeconds, cutBefore,
        });
      }
    } else {
      wordIndices.push(words.length);
      words.push({
        wordIndex: words.length, sourceWordIndex: null, text: cue.text,
        startSeconds: cue.start, endSeconds: cue.end, cutBefore: false,
      });
    }
    cues.push({
      index, start: cue.start, end: cue.end,
      text: cue.display === undefined ? cue.text : cue.display?.text ?? cue.text,
      wordIndices,
      split: derived.ok === true
        ? { available: cuttable, reason: cuttable ? null : wordIndices.length > 1 ? 'CROSSES_CUT' : 'NO_WORD_EVIDENCE' }
        : { available: false, reason: derived.reason },
    });
  }
  if (!words.length || words.length > 100000) return { ok: false, code: 'SUBTITLE_CUE_TIMELINE_INVALID' };
  return { ok: true, evidence, words, cues };
}
