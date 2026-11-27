import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutoRetryStep } from '../../app/membership-auto-retry.mjs';

for (const [status, code] of [[503, 'SERVER'], [200, 'STREAM_CLOSED']]) {
  test(`an incomplete model response (HTTP ${status}) queries its actual request and never replays it`, async () => {
    const queried = [], phases = [];
    const step = createAutoRetryStep({
      client: { async recoverRequest(id, { onPhase }) {
        queried.push(id);
        onPhase({ phase: 'request_recovery', requestId: id });
        return { authorization: { status: 'unknown' }, usage: null };
      } },
      sleep: async () => {},
    });
    step.attemptStarted();
    const original = step.identity();
    const outcome = await step.onFailure({ code }, {
      sendingMarked: true, providerContacted: true, responseStatus: status, usageObserved: false,
      usageAuthority: 'client_reported',
    }, { onPhase: phase => phases.push(phase) });
    assert.deepEqual(queried, [original.requestId]);
    assert.deepEqual(phases, [{ phase: 'request_recovery', requestId: original.requestId }]);
    assert.equal(outcome.action, 'stop');
    assert.equal(outcome.reason, 'RESULT_UNCERTAIN');
    assert.equal(step.identity(), original);
  });
}
