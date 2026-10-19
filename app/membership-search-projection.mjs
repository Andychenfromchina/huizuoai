/** Host-only current-step tool causes; the native registry owns replay and checkpoints. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalJson } from '@horizon/harness-membership';

export const membershipSearchCauseKey = 'membershipWebSearchCause';

/** Parameters are compared without retaining a second copy of tool text in projection state. */
export const searchArgumentsDigest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const digest = (value, encoded) => {
  try { return searchArgumentsDigest(encoded ? JSON.parse(value) : value); }
  catch { return null; } // Invalid logged arguments cannot establish a dispatch cause.
};
const seq = z.number().int().nonnegative();
const callSchema = z.object({
  id: z.string(), seq, name: z.string(), argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
});
const stateSchema = z.object({
  sessionId: z.string(), inheritedEventCount: seq,
  turn: z.object({ number: z.number().int().positive(), seq }).nullable(),
  step: z.object({ number: z.number().int().positive(), seq }).nullable(),
  roots: z.array(callSchema),
  dispatches: z.array(callSchema.extend({ rootCallId: z.string(), parentCallId: z.string() })),
}).strict();

export const membershipSearchCauseProjection = {
  key: membershipSearchCauseKey,
  stateVersion: 1,
  stateSchema,
  init: (header, inheritedEventCount) => ({
    sessionId: header.id, inheritedEventCount, turn: null, step: null, roots: [], dispatches: [],
  }),
  apply(state, event) {
    if (event.seq < state.inheritedEventCount) return state;
    const data = event.data;
    switch (event.type) {
      case 'turn/start':
        return { ...state, turn: { number: data.turn, seq: event.seq }, step: null, roots: [], dispatches: [] };
      case 'turn/end':
        return { ...state, turn: null, step: null, roots: [], dispatches: [] };
      case 'step/start':
        return { ...state, step: state.turn?.number === data.turn
          ? { number: data.step, seq: event.seq } : null, roots: [], dispatches: [] };
      case 'step/end':
        return { ...state, step: null, roots: [], dispatches: [] };
      case 'tool/call':
        if (!state.turn || !state.step || data.turn !== state.turn.number || data.step !== state.step.number) return state;
        return { ...state, roots: [...state.roots, {
          id: data.callId, seq: event.seq, name: data.name, argumentsDigest: digest(data.arguments, true),
        }] };
      case 'tool/ptc-dispatch-start':
        if (!state.turn || !state.step) return state;
        return { ...state, dispatches: [...state.dispatches, {
          id: data.subCallId, seq: event.seq, rootCallId: data.rootCallId, parentCallId: data.parentCallId,
          name: data.name, argumentsDigest: digest(data.arguments, false),
        }] };
      default:
        return state;
    }
  },
};
