import test from 'node:test';
import assert from 'node:assert/strict';
import { gateRunSucceeded } from '../../tools/gate-harness/lib/report.mjs';

// The required Tier 1 set is specified by GATE-VERDICT-RULES.md, not derived from the implementation.
const required = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A9', 'G1', 'G2', 'G3', 'G5'];
function report() {
  return { gateRun: true, options: { gates: [...required] },
    gates: required.map((id) => ({ id, status: 'PASS' })) };
}
function pendingA9() {
  const value = report();
  Object.assign(value.gates.find((gate) => gate.id === 'A9'), {
    status: 'NOT_RUN', staticCheckPassed: true, dynamicCheck: 'CLT_PRESENT',
    reason: 'static check passed; this Mac has Command Line Tools',
    checks: [{ name: 'static dependency check', ok: true }, { name: 'runtime guard present', ok: true },
      { name: 'A1 and A2 on a clean Mac', ok: 'NA' }],
  });
  return value;
}

test('a complete macOS Tier 1 result passes without changing its evidence', () => {
  assert.equal(gateRunSucceeded(report()), true);
});

test('Tier 1 permits only the static-passed A9 pending clean-Mac check, retaining NOT_RUN', () => {
  const value = pendingA9();
  const before = structuredClone(value);
  assert.equal(gateRunSucceeded(value), true);
  assert.deepEqual(value, before);
});

test('static failure, absent evidence and non-CLT A9 reasons are never waived', () => {
  for (const change of [
    (a9) => { a9.status = 'FAIL'; },
    (a9) => { a9.staticCheckPassed = false; },
    (a9) => { delete a9.staticCheckPassed; },
    (a9) => { a9.dynamicCheck = 'NOT_MAC'; },
    (a9) => { a9.dynamicCheck = 'MISSING_A1_A2'; },
    (a9) => { a9.checks[0].ok = false; },
    (a9) => { a9.checks = []; },
  ]) {
    const value = pendingA9(); change(value.gates.find((gate) => gate.id === 'A9'));
    assert.equal(gateRunSucceeded(value), false);
  }
});

test('other NOT_RUN, FAIL, ERROR and missing or duplicate gate results cannot pass', () => {
  for (const status of ['NOT_RUN', 'FAIL', 'ERROR']) {
    const value = pendingA9(); value.gates[0].status = status;
    assert.equal(gateRunSucceeded(value), false);
  }
  for (const base of [report, pendingA9]) {
    const missing = base(); missing.gates.pop();
    assert.equal(gateRunSucceeded(missing), false);
    const duplicate = base(); duplicate.gates.push(duplicate.gates[0]);
    assert.equal(gateRunSucceeded(duplicate), false);
  }
  const partial = pendingA9(); partial.options.gates = ['A9']; partial.gates = partial.gates.filter((gate) => gate.id === 'A9');
  assert.equal(gateRunSucceeded(partial), false);
});

test('non-gate runs and empty selections cannot succeed even with passing results', () => {
  for (const base of [report, pendingA9]) {
    const value = base(); value.gateRun = false;
    assert.equal(gateRunSucceeded(value), false);
  }
  assert.equal(gateRunSucceeded({ gateRun: true, options: { gates: [] }, gates: [] }), false);
});
