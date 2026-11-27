/**
 * The Host business execution identity of a scheduled delivery: unchanged for a timed occurrence, distinct per Run now action.
 * Evaluates the actual expression in schedule-task-source.js. Run: node --test tests/migration/run-now-execution-identity.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/schedule-task-source.js',import.meta.url),'utf8');
const begin=source.indexOf('execution_id: hash('),end=source.indexOf(' };',begin);
assert.ok(begin>0&&end>begin);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const executionId=new Function('hash','delivery','return '+source.slice(begin+'execution_id: '.length,end));
const delivery={record:{id:'schedule-97eb'},version:'a'.repeat(64),scheduledAt:'2026-11-22T12:00:00.000Z'};

test('a timed occurrence keeps the R8 execution identity',()=>{
 assert.equal(executionId(hash,delivery),hash([delivery.record.id,delivery.version,delivery.scheduledAt]));
});
test('two Run now actions at the same millisecond are different business executions',()=>{
 const first=executionId(hash,{...delivery,runId:'click-a'}),second=executionId(hash,{...delivery,runId:'click-b'});
 assert.notEqual(first,second);
 assert.notEqual(first,executionId(hash,delivery));
});
test('the same action always maps to the same business execution',()=>{
 assert.equal(executionId(hash,{...delivery,runId:'click-a'}),executionId(hash,{...delivery,runId:'click-a'}));
});
