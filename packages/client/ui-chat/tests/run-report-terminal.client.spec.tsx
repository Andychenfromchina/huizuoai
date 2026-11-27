// @vitest-environment jsdom
/** Original seq0–8: a terminal early failure must close analysis instead of breaking the event feed. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import * as React from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { defineStore } from '@deepseek-ai/dsh-client-store'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import {
  ConversationNodeAssembler as RuntimeConversationNodeAssembler,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  ConversationNodeDefinition, ConversationTimelineSnapshot, ConversationViewDefinition, ConversationViewNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { turnErrorDefinition } from '../src/client/conversation-nodes/turn-error.ts'
import { turnTailDefinition } from '../src/client/conversation-nodes/turn-tail.ts'
import { TurnErrorNodeView } from '../src/client/chat/MessageItem.tsx'

interface BrowserModuleDefinition {
  factory(require: (id: string) => unknown): {
    runReportUi: { runReportDefinition: ConversationNodeDefinition }
  }
}

function loadRunReportDefinition(): ConversationNodeDefinition {
  const source = readFileSync(resolve(import.meta.dirname, '../../../../app/input/packages/dsh-delivery-results/lib/client.js'), 'utf8')
  let definition: BrowserModuleDefinition | undefined
  runInNewContext(source, {
    ...globalThis,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
    structuredClone: globalThis.structuredClone,
    crypto: globalThis.crypto,
    performance: globalThis.performance,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    console: globalThis.console,
    window: { __ModuleLoader__: { load(value: BrowserModuleDefinition) { definition = value } } },
  })
  if (definition === undefined) throw new Error('delivery browser module was not registered')
  const module = definition.factory((id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return { Fragment, jsx, jsxs }
    if (id === '@deepseek-ai/dsh-client-store') return { defineStore }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`Unexpected delivery browser dependency: ${id}`)
  })
  return module.runReportUi.runReportDefinition
}

class TestEventDefinitions {
  constructor(readonly definitions: readonly ConversationNodeDefinition[]) {}
  entries(): readonly ConversationNodeDefinition[] { return this.definitions }
  fallbackEntry(): ConversationNodeDefinition | undefined { return undefined }
}

class TestViewDefinitions {
  constructor(readonly definitions: readonly ConversationViewDefinition[]) {}
  entries(): readonly ConversationViewDefinition[] { return this.definitions }
}

class ConversationNodeAssembler extends RuntimeConversationNodeAssembler {
  constructor(events: TestEventDefinitions, views: TestViewDefinitions) {
    super(events, views)
    for (const view of views.entries()) this.activateTarget(view.target)
  }
}

interface ViewSnapshot {
  readonly nodes: readonly ConversationViewNode[]
  readonly timeline: ConversationTimelineSnapshot
}

function chatView(): ConversationViewDefinition<ConversationViewNode, ViewSnapshot | null> {
  let current: ViewSnapshot | null = null
  return {
    target: 'chat',
    create: () => ({
      empty: current,
      replace: ({ nodes, timeline }) => {
        current = { nodes, timeline }
        return current
      },
      apply: ({ upserts, timeline }) => {
        const nodes = new Map((current?.nodes ?? []).map(node => [node.key, node]))
        for (const node of upserts) nodes.set(node.key, node)
        current = { nodes: [...nodes.values()], timeline }
        return current
      },
    }),
  }
}

function at(seq: number, type: string, data: unknown): SessionEvent {
  return { seq: SessionSeq(seq), time: 1_700_000_000_000 + seq, type, data } as SessionEvent
}

function input(event: SessionEvent): SessionEventLikeEntry {
  return { type: 'event', event }
}

const original = [
  at(0, 'permission/preset', { preset: 'workspace-write' }),
  at(1, 'sandbox/mode', { mode: 'workspace-write' }),
  at(2, 'approval/policy', { policy: 'ask' }),
  at(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [] }),
  at(4, 'turn/start', { turn: 1 }),
  at(5, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
  at(6, 'step/start', { turn: 1, step: 1 }),
  at(7, 'step/end', { turn: 1, step: 1 }),
  at(8, 'turn/end', { turn: 1, reason: { kind: 'error', error: {
    message: 'unknown prompt variable "{{cwd}}" in section "deployment:persona-prefix"; registered variables: provider, model', code: 'UNKNOWN',
  } } }),
]

function readSnapshot(assembler: ConversationNodeAssembler): ViewSnapshot {
  const snapshot = assembler.snapshot('chat') as ViewSnapshot | null
  if (snapshot === null) throw new Error('chat snapshot is not materialized')
  return snapshot
}

function visibility(node: ConversationViewNode | undefined): string | undefined {
  return (node as (ConversationViewNode & { readonly visibility?: string }) | undefined)?.visibility
}

describe('run-report terminal event recovery', () => {
  afterEach(cleanup)

  it('closes the original turn, hides the same report node, and renders the failure after follow and reconnect', () => {
    const assembler = new ConversationNodeAssembler(
      new TestEventDefinitions([turnErrorDefinition, turnTailDefinition, loadRunReportDefinition()]),
      new TestViewDefinitions([chatView()]),
    )
    assembler.replaceWindow(original.slice(0, 8).map(input), false)
    assembler.flush()
    expect(assembler.openTurn()).toBe(1)
    expect(visibility(readSnapshot(assembler).nodes.find(node => node.kind === 'run-report-live'))).toBe('visible')

    assembler.append(input(original[8]!))
    expect(() => assembler.flush()).not.toThrow()
    let snapshot = readSnapshot(assembler)
    expect(assembler.openTurn()).toBeUndefined()
    expect(snapshot.timeline.turns.get(1)?.status).toBe('closed')
    expect(visibility(snapshot.nodes.find(node => node.kind === 'run-report-live'))).toBe('hidden')
    const error = snapshot.nodes.find(node => node.kind === 'turn-error')
    expect(visibility(error)).toBe('visible')
    expect(error?.data).toMatchObject({ turn: 1, code: 'UNKNOWN' })
    expect(String((error?.data as { message?: string } | undefined)?.message)).toContain('unknown prompt variable "{{cwd}}"')

    render(<TurnErrorNodeView {...({ node: error, t: (key: string) => key } as React.ComponentProps<typeof TurnErrorNodeView>)} />)
    expect(screen.getByText('message.turnError')).toBeTruthy()
    expect(screen.getByText(/unknown prompt variable "\{\{cwd\}\}"/)).toBeTruthy()
    cleanup()

    assembler.replaceWindow(original.map(input), false)
    expect(() => assembler.flush()).not.toThrow()
    snapshot = readSnapshot(assembler)
    expect(assembler.openTurn()).toBeUndefined()
    expect(snapshot.timeline.turns.get(1)?.status).toBe('closed')
    expect(visibility(snapshot.nodes.find(node => node.kind === 'run-report-live'))).toBe('hidden')
    expect(snapshot.nodes.some(node => node.kind === 'turn-error' && visibility(node) === 'visible')).toBe(true)
  })
})
