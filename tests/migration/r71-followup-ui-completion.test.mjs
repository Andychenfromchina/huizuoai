import test from 'node:test'
import assert from 'node:assert/strict'
import { sourceModules } from './membership-login-task-recovery-r1-fixture.mjs'

const actual = sourceModules({
  '@deepseek-ai/dsh-session/surface': await import('../../packages/core/session/lib/types/surface.js'),
  '@deepseek-ai/dsh-brand': await import('../../packages/util/brand/lib/index.js'),
  '@deepseek-ai/dsh-util-values': await import('../../packages/util/values/lib/index.js'),
  '@deepseek-ai/dsh-token-meter/client': await import('../../packages/llm/token-meter/lib/types/client.js'),
})
const { registerConversationNodes } = actual('packages/client/ui-chat/src/client/conversation-nodes/register.ts')
const { ConversationNodeAssembler } = actual('packages/client/ui-conversation/src/client/conversation/assembler.ts')

function assemblerFixture() {
  const events = [], views = [], groups = []
  let fallback
  registerConversationNodes({ uiConversation: {
    events: { register: definition => events.push(definition), registerFallback: definition => { fallback = definition } },
    views: { register: definition => views.push(definition) },
    groups: { register: definition => groups.push(definition) },
  } })
  const assembler = new ConversationNodeAssembler(
    { entries: () => events, fallbackEntry: () => fallback },
    { entries: () => views },
    { entries: () => groups, forTarget: target => groups.find(definition => definition.target === target) },
  )
  return assembler
}

function event(seq, type, data) {
  return { event: { seq, time: seq * 1000, type, data, surfaceOp: 'append' } }
}

const openEvents = () => [
  event(1, 'turn/start', { turn: 1 }),
  event(2, 'step/start', { turn: 1, step: 1 }),
  event(3, 'tool/call', { turn: 1, step: 1, callId: 'call-local-render', name: 'produce_video', arguments: '{}' }),
  event(4, 'tool/result', { turn: 1, step: 1, message: {
    id: 'tool-result-message', role: 'user', source: { kind: 'tool', callId: 'call-local-render' },
    content: [{ type: 'text', text: '{"ok":true}' }], isError: false,
  } }),
  event(5, 'step/end', { turn: 1, step: 1 }),
]

function onlyProcessGroup(assembler) {
  const entries = assembler.grouped('chat').entries.filter(entry => entry.kind === 'group')
  assert.equal(entries.length, 1)
  return assembler.grouped('chat').groupSource(entries[0].key).getSnapshot()
}

for (const reason of [
  { kind: 'completed' },
  { kind: 'error', error: { code: 'TRANSPORT', message: 'fixture closed after tools' } },
]) test(`turn end closes a tool-only process group without a final answer: ${reason.kind}`, () => {
  const assembler = assemblerFixture()
  assembler.replaceWindow(openEvents(), false)
  assembler.activateTarget('chat')
  assembler.flush()
  assert.equal(onlyProcessGroup(assembler).data.closed, false)
  assembler.append(event(6, 'turn/end', { turn: 1, reason }))
  assembler.flush()
  const group = onlyProcessGroup(assembler)
  assert.equal(group.data.closed, true)
  assert.equal(group.data.summary.running, undefined)
  assert.equal(group.data.summary.runningDetail, '')
})
