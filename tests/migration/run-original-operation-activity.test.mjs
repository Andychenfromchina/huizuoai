import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRunReport } from '../../app/agent-host/lib/run-report-facts.mjs'

function fixture() {
  const id = 'edit-1', ownerKey = 'member', sessionId = 'session', taskId = 'native-task'
  const planItem = { id, settingsSha256: 'digest' }
  const scope = {ownerKey, sessionId, runId:'run'}
  const journal = [
    {operationId:'foreign', callId:'other-1', stage:'selection', state:'DONE', end:'2026-12-01T12:00:00.500Z'},
    {operationId:'original', callId:'selection-1', stage:'selection-image', state:'DONE', end:'2026-12-01T12:00:00.600Z'},
    {operationId:'original', callId:'render-2', stage:'render', state:'STARTED', code:'RENDER_COMMIT_UNKNOWN', editPhase:'VERIFYING_OUTPUT'},
  ]
  const rec = {session:'native-session',
    pipelines:{[id]:{id,data:{task:{sessionId,taskId}},steps:journal}},
    settingsSnapshots:{[id]:{ownerKey,sha256:'digest',task:{sessionId,taskId,pipelineId:id}}},
    taskRuns:{run:{id:'run',ownerKey,sessionId,sessionHandle:'native-session',bindings:[{pipelineId:id,taskId}],
      plan:{items:[planItem]},report:{steps:[{stepId:id,state:'RUNNING'},{stepId:id+':publish-plan:kuaishou',state:'PENDING'}]}}}}
  return {work:rec.pipelines[id],snapshot:rec.settingsSnapshots[id],run:rec.taskRuns.run,rec,scope}
}

test('reopening a long run describes the same original operation without adopting another step or changing its state', () => {
  const {rec,scope} = fixture(), before = structuredClone(rec)
  const read = () => readRunReport(rec,scope)
  const [{ activity, state }, downstream] = read().steps
  assert.equal(state,'RUNNING')
  assert.deepEqual(activity,{stage:'render',callId:'render-2',operationId:'original',waitCode:'RENDER_COMMIT_UNKNOWN',phase:'VERIFYING_OUTPUT',
    checkpoint:{stage:'selection-image',callId:'selection-1',at:'2026-12-01T12:00:00.600Z'}})
  assert.equal(downstream.activity,undefined)
  assert.deepEqual(read(),read())
  assert.deepEqual(rec,before)
})

test('missing reasons stay unknown, and an unrelated completed operation cannot act as a checkpoint', () => {
  const {rec,scope,work} = fixture()
  work.steps.splice(1,1); delete work.steps[1].code; delete work.steps[1].editPhase
  const {activity,state} = readRunReport(rec,scope).steps[0]
  assert.equal(activity.checkpoint,null);assert.equal(activity.waitCode,null);assert.equal(activity.phase,null);assert.equal(state,'RUNNING')
  work.steps.push({operationId:'next',callId:'render-3',stage:'render',state:'DONE'})
  assert.equal(readRunReport(rec,scope).steps[0].activity,undefined)
})

test('a missing or mismatched snapshot affects only optional progress for that branch', () => {
  for (const change of [x=>{x.snapshot.ownerKey='other'},x=>{x.snapshot.task.sessionId='other'},
    x=>{x.work.data.task.taskId='other'},x=>{x.run.plan.items[0].settingsSha256='other'},
    x=>{x.run.bindings.push({...x.run.bindings[0]})},x=>{delete x.rec.settingsSnapshots}]) {
    const f=fixture();change(f)
    assert.equal(readRunReport(f.rec,f.scope).steps[0].activity,undefined)
    assert.equal(readRunReport(f.rec,{...f.scope,ownerKey:'other'}),null)
  }
})
