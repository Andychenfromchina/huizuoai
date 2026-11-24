// G-A3 (PRD R2, acceptance A3): the restart sweep, a double 「继续」 and a replayed receipt arrive together; the result
// version is delivered once: one new card, and zero re-renders, charges and posts. A stale (older-version) event never
// overwrites the newer card. A later sweep adds nothing.
//
// Owners: chat D (the single writer and the (account, task, version) dedupe), chat C (「继续」 lands on the same card).
// RED on 801b1202: no delivery-check queue (contract('delivery.module') is absent).
// GREEN: written on D's queue API and C's resume entry when their contracts land; see R71-GATES.md §3.4.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {root} from './lib/env.mjs';
import {contract} from './lib/contracts.mjs';

const MODULE=contract('delivery.module');
test('G-A3 the single card writer and its queue exist',()=>{
  assert.ok(existsSync(new URL(MODULE,root)),`${MODULE} is absent (chat D's R71-DELIVERY-QUEUE-CONTRACT)`);
});
for(const name of ['sweep + double 「继续」 + replayed receipt in one tick: one card, zero renders, charges and posts',
  'a stale older-version event does not overwrite the newer card','a sweep afterwards adds nothing'])
  test(`G-A3 ${name}`,t=>{t.todo('NOT_RUN: written on D\'s queue API and C\'s resume entry once their contracts land');});
