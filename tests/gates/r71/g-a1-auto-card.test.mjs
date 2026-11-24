// G-A1 (PRD R2, R4, acceptance A1): a finished video that has no card gets its card within 60 s, from the restart sweep,
// without 「继续」: one card for (account, task, version), the same video, playable, with the agreed subtitle and cover.
// Mode observe writes nothing but a 「本会补卡」 record; mode off writes nothing. Missing evidence gives 待核实 with a
// reason, never a card.
//
// Owner: chat D (R2 single card writer and durable delivery-check queue; R4 the off/observe/auto setting).
// RED on 801b1202: there is no delivery-check queue (contract('delivery.module') is absent).
// GREEN: written on D's queue API when R71-DELIVERY-QUEUE-CONTRACT lands (4 Nov 12:00); see R71-GATES.md §3.2.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {root} from './lib/env.mjs';
import {contract} from './lib/contracts.mjs';

const MODULE=contract('delivery.module'),CREATE=contract('delivery.create');
test('G-A1 the delivery-check queue exists with its factory',async()=>{
  assert.ok(existsSync(new URL(MODULE,root)),`${MODULE} is absent (chat D's R71-DELIVERY-QUEUE-CONTRACT; R71_CONTRACT_DELIVERY_MODULE overrides)`);
  const mod=await import(new URL(MODULE,root).href);
  assert.equal(typeof mod[CREATE],'function',`${MODULE} does not export ${CREATE}`);
});
for(const name of ['auto: one card within 60 s from the restart sweep, nothing generated, rendered or posted',
  'observe: no card, one 「本会补卡」 record with the same key','off: nothing written',
  'missing evidence: no card; 待核实 with its reason in 「需要你处理」','a second sweep adds nothing'])
  test(`G-A1 ${name}`,t=>{t.todo('NOT_RUN: written on D\'s queue API once R71-DELIVERY-QUEUE-CONTRACT lands');});
