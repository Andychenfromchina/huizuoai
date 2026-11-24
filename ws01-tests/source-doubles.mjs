import { registerHooks } from 'node:module'

const sources = new Map()
const aliases = new Map()
const relative = new Map()

function double(id, source) {
  const url = `ws01-double:${id}`
  sources.set(url, source)
  return url
}

function alias(specifier, id) {
  aliases.set(specifier, id)
}

function relatives(owner, entries) {
  relative.set(owner, new Map(Object.entries(entries)))
}

const doubles = 'globalThis.__WS01_SOURCE_DOUBLES__'

alias('@deepseek-ai/dsh-llm', double('dsh-llm', `
export class LlmAdapter {}
export class LlmError extends Error {
  constructor(message, code, details) {
    super(message, details?.cause === undefined ? {} : { cause: details.cause })
    this.name = 'LlmError'
    this.code = code
    this.failure = { message, code }
  }
}
export const ReasoningEffortId = value => value
export const attributionHeaders = () => ({ 'user-agent': 'ws01-synthetic' })
export const contentHasImage = () => false
export const createAssistantMessage = value => value
export const createDeveloperMessage = value => value
export const errorChain = error => error instanceof Error ? error.message : String(error)
export const markAgentLoopRequest = value => value
export const CONTEXT_WINDOW_EXCEEDED_CODE = 'CONTEXT_WINDOW_EXCEEDED'
`))

alias('@deepseek-ai/dsh-timeout', double('dsh-timeout', `
export const idleWatchdog = signal => ({
  signal,
  next: iterator => iterator.next(),
  [Symbol.dispose]() {},
})
export const timeoutOf = () => undefined
`))

alias('@deepseek-ai/dsh-agent', double('dsh-agent', `
export class AgentModel {}
export const agentEvents = () => { throw new Error('not used by this unit') }
export const assembleContextFor = () => ({})
`))

alias('@deepseek-ai/dsh-util-values', double('dsh-util-values', `
export const assertNever = value => { throw new Error(String(value)) }
export const deepFreeze = value => value
`))

alias('@deepseek-ai/dsh-scope', double('dsh-scope', `
export const createScope = () => { throw new Error('not used by this unit') }
`))

alias('@deepseek-ai/dsh-session', double('dsh-session', `
export const canonicalHeader = value => value
export const headerEquals = (left, right) => JSON.stringify(left) === JSON.stringify(right)
export class ToolCallRecovery {}
`))

alias('@deepseek-ai/dsh-system-prompt', double('dsh-system-prompt', `
export const joinContextSections = () => ''
export const renderContextSections = () => []
export const renderPrompt = () => []
`))

alias('@deepseek-ai/dsh-tools', double('dsh-tools', `
export class ToolActivationError extends Error {}
export class ToolBatchExecutionError extends Error {}
`))

alias('@deepseek-ai/cordis', double('cordis', 'export class Context {}'))

alias('@deepseek-ai/schemastery', double('schemastery', `
const schema = {
  step() { return this }, min() { return this }, max() { return this },
  default() { return this }, volatile() { return this }, required() { return this },
}
const make = () => Object.create(schema)
export default {
  number: make, string: make, boolean: make,
  object: make, array: make,
}
`))

alias('@deepseek-ai/dsh-compaction', double('dsh-compaction', `
export class CompactionEngine {
  constructor(ctx) { this.ctx = ctx }
}
export class ManualCompactionError extends Error {}
`))

const piContext = double('pi-context', `
export const requestImageTarget = () => { throw new Error('not used by this unit') }
export const toPiContext = options => ({ messages: options.messages, tools: options.tools })
`)
const piModels = double('pi-models', `
export const conversationUpdates = () => ({})
export const createModels = auth => ${doubles}.createModels(auth)
export const getSupportedThinkingLevels = model => model.reasoning ? ['off', 'high', 'max'] : ['off']
`)
const piStream = double('pi-stream', 'export const toStreamChunks = events => events')
relatives('/packages/llm/llm-pi-ai/src/adapter.ts', {
  './context.ts': piContext,
  './models.ts': piModels,
  './stream.ts': piStream,
})

const loopInbox = double('loop-inbox', 'export class ReactLoopInbox {}')
const loopRuntime = double('loop-runtime', `
export class RuntimeContextProjection {}
export class SystemPromptProjection {}
`)
const loopAssistant = double('loop-assistant', `
export class AssistantStreamAttempt {
  constructor() {
    this.content = []
    this.stream = []
    this.finish = { kind: 'stop' }
    this.ended = false
  }
  start() {}
  push(chunk) {
    this.stream.push(chunk)
    if (chunk.type === 'finish') this.finish = chunk.reason
  }
  settle(_type, commit) { commit(); this.ended = true }
  abandon() { this.ended = true }
  blocks() { return this.content }
  interruptedBlocks() { return this.content }
}
`)
relatives('/packages/core/agent-loop/src/agent.ts', {
  './inbox.ts': loopInbox,
  './runtime-context.ts': loopRuntime,
  './assistant-stream.ts': loopAssistant,
})

const compactionConfig = double('compaction-config', `
export class TargetPressureConfigError extends Error {}
export const resolveConfig = config => ({ ...config, auto: config.auto ?? true })
export const resolveCompactSpec = () => { throw new Error('not used by this unit') }
export const resolveTargetPolicy = () => { throw new Error('not used by this unit') }
`)
const compactionRegion = double('compaction-region', `
export const assertNoActiveCompaction = () => {}
export const compactSurfaceRegion = () => { throw new Error('not used by this unit') }
export const selectCompactableRange = () => { throw new Error('not used by this unit') }
`)
const compactionSummarizer = double('compaction-summarizer', `
export const summarizeWithLlm = () => { throw new Error('not used by this unit') }
`)
relatives('/packages/compaction/compaction-basic/src/index.ts', {
  './config.ts': compactionConfig,
  './region.ts': compactionRegion,
  './summarizer.ts': compactionSummarizer,
})

/** Register in-memory framework and SDK doubles without resolving installed dependencies. */
export function installSourceDoubles() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const aliased = aliases.get(specifier)
      if (aliased !== undefined) return { url: aliased, shortCircuit: true }
      if (specifier.startsWith('.') && context.parentURL !== undefined) {
        for (const [owner, entries] of relative) {
          if (!context.parentURL.endsWith(owner)) continue
          const replacement = entries.get(specifier)
          if (replacement !== undefined) return { url: replacement, shortCircuit: true }
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      const source = sources.get(url)
      if (source !== undefined) return { format: 'module', source, shortCircuit: true }
      return nextLoad(url, context)
    },
  })
}
