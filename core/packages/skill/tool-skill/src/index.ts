/**
 * Durable session skill catalog and model-facing `skill` loader tool.
 *
 * @module @deepseek-ai/dsh-tool-skill
 */

import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type UserMessage } from '@deepseek-ai/dsh-session'
import {
  escapeText,
  isModelInvocable,
  isSkillName,
  isSkillRevision,
  isUserInvocable,
  renderSkillContent,
  type SkillDefinition,
  type SkillInvocationSource,
  type SkillRevision,
  type SkillSource,
  type SkillSummary,
} from '@deepseek-ai/dsh-skill'

export const name = 'tool-skill'
export const inject = ['agents', 'tools', 'skills', 'sessionProjections']

const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 500
/**
 * Durable provider and item records for one published session skill catalog. The catalog is a
 * `catalog`-form context, so it records the entries it published beside the
 * model-facing prose: a consumer presenting the list must not re-parse the
 * `<available_skills>` block, whose framing exists for the model.
 */
export interface SkillCatalogSource {
  readonly kind: 'skill-catalog'
  readonly form: 'catalog'
  /** Marks a replacement catalog rather than this session's first publication. */
  readonly update?: true
  /** Exactly the entries this message published, in catalog order. */
  readonly entries: readonly {
    readonly name: string
    readonly description: string
    /** Optional product identity; older catalogs remain readable without it. */
    readonly revision?: SkillRevision
    readonly provider?: string
    readonly source?: string
    readonly path?: string
  }[]
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'skill-catalog': SkillCatalogSource
  }
}

/** Durable entry list mirroring the rendered catalog lines, for non-model consumers. */
function catalogSourceEntries(
  skills: SkillSummary[],
  descriptionMaxLength: number,
): SkillCatalogSource['entries'] {
  return skills.map(skill => ({
    name: skill.name,
    description: catalogDescription(skill.description, descriptionMaxLength),
    ...skill.revision === undefined ? {} : {
      revision: skill.revision,
      provider: skill.provider,
      source: skill.source,
      ...skill.path === undefined ? {} : { path: skill.path },
    },
  }))
}

/** Minimal resume state; message bodies remain owned by the Session surface. */
const skillSnapshotStateSchema = zod.object({
  latest: zod.record(zod.string(), zod.object({
    seq: zod.number().int().nonnegative(),
    source: zod.custom<SkillInvocationSource>(invocationSource),
  })),
  messageSeqs: zod.record(zod.string(), zod.number().int().nonnegative()),
  catalogPublished: zod.boolean(),
})
type SkillSnapshotState = zod.infer<typeof skillSnapshotStateSchema>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Loaded skill identities and admission IDs; never an authorization grant. */
    skillSnapshots: SkillSnapshotState
  }
}

/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
}

/** Validate and default the model-facing skill catalog configuration. */
export const Config: z<Config> = z.object({
  catalogDescriptionMaxLength: z.number().default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH),
})

/**
 * Register the model-facing skill loader and its visibility-matched
 * durable session catalog. The catalog is emitted only when the calling agent
 * resolves this plugin's exact tool registration; a restriction or scoped
 * same-name shadow therefore removes both the schema and its call guidance.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const catalogDescriptionMaxLength = config.catalogDescriptionMaxLength ?? DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH
  assertPositiveInteger('catalogDescriptionMaxLength', catalogDescriptionMaxLength, 3)

  ctx.sessionProjections.register({
    key: 'skillSnapshots', stateVersion: 1, stateSchema: skillSnapshotStateSchema,
    init: () => ({ latest: {}, messageSeqs: {}, catalogPublished: false }),
    apply: (state, event) => {
      if (event.type !== 'user/message') return state
      const source = event.data.source
      const catalog = source.kind === 'skill-catalog' && readCatalogEntries(source) !== undefined
      const invocation = invocationSource(source)
      if (!catalog && !invocation) return state
      return {
        latest: invocation ? { ...state.latest, [source.name]: { seq: event.seq, source } } : state.latest,
        messageSeqs: { ...state.messageSeqs, [event.data.id]: event.seq },
        catalogPublished: state.catalogPublished || catalog,
      }
    },
  })

  // Only admission bookkeeping: loaded identities and recovery live in the Session log.
  const pending = new WeakMap<Agent, { turn: number; step: number; messages: readonly UserMessage[] }>()
  ctx.on('agent/pre-step', async ({ agent, turn, step }, next) => {
    const decision = await next()
    pending.delete(agent)
    if (decision.kind === 'enter') pending.set(agent, { turn, step, messages: decision.messages.filter(message =>
      message.source.kind === 'skill-catalog' || invocationSource(message.source)) })
    return decision
  })

  const skillTool = defineTool({
    name: 'skill',
    description: 'Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.',
    parameters: {
      name: { type: 'string', required: true, description: 'The exact skill name from the available skills list.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          resourceBase: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'directory' },
                  path: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'url' },
                  url: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'opaque' },
                  description: { type: 'string', required: true },
                },
              },
            ],
          },
          content: { type: 'string', required: true },
          revision: {
            type: 'object',
            additionalProperties: false,
            properties: {
              bodySha256: { type: 'string', required: true },
              referenceSetSha256: { type: 'string', required: true },
              buildId: { type: 'string', required: true },
              interfaceVersion: { type: 'string', required: true },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.revision === undefined
          ? renderSkillContent(value)
          : `Loaded product skill "${value.name}" (${revisionLabel(value.revision)}). Its instructions follow in a separate skill snapshot; this result records the load, not a new authorization.`,
      }],
    },
    async execute(args, exec) {
      if (!isSkillName(args.name)) {
        throw new Error(`invalid skill name "${args.name}"`)
      }
      // The agent is its own scope key, so the lookup resolves the layered
      // registry exactly as this agent's composition sees it.
      const lookup = { cwd: exec.agent?.session.header.cwd, signal: exec.signal, scope: exec.agent }
      const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name)
      if (!summary) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      if (!isModelInvocable(summary)) {
        throw new Error(`skill "${args.name}" is not available for model invocation`)
      }
      const skill = await ctx.skills.get(args.name, lookup)
      if (!skill) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      if (!isModelInvocable(skill)) {
        throw new Error(`skill "${args.name}" is not available for model invocation`)
      }
      if (skill.revision !== undefined) exec.deferContext(skillContext(skill, 'tool'))
      return {
        name: skill.name,
        ...skill.revision === undefined ? {} : { revision: skill.revision },
        provider: skill.provider,
        ...skill.resourceBase !== undefined ? {
          resourceBase: { ...skill.resourceBase },
        } : {},
        content: skill.content,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: `Load skill ${args.name}`, kind: 'read', rawInput: args.name }
    },
  })
  ctx.tools.register(skillTool)

  // User-explicit skill invocation: a claimed user message whose first line
  // starts with `/<name>` naming a user-invocable skill is a deterministic
  // load gesture. The rendered body enters this step as injected
  // instructions context appended after every other injection — background
  // first (workspace rules, runtime policy, the catalog), the material the
  // model must act on last, closest to its answer. Registration order makes
  // that placement deterministic: this listener registers before the catalog
  // listener, so the waterfall hands it the catalog-bearing list to extend.
  // Only `source.kind === 'user'` messages are scanned — external text
  // cannot forge the gesture — and a token naming no user-invocable skill
  // stays ordinary prose (the command registry is a different closed
  // namespace, resolved client-side before a line ever becomes a prompt).
  // This is the only entry point for `disable-model-invocation` skills; the
  // catalog and the `skill` tool below never see them.
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const names = invokedSkillNames(messages)
    if (names.length === 0) return decision
    signal.throwIfAborted()
    const lookup = { cwd: agent.session.header.cwd, signal, scope: agent }
    const injections: UserMessage[] = []
    for (const name of names) {
      const skill = await ctx.skills.get(name, lookup)
      signal.throwIfAborted()
      // Unknown names and user-disabled skills stay plain prose: the
      // gesture was never a claim this boundary recognizes. The check sits
      // on the loaded definition — the single lookup that produces what is
      // actually injected.
      if (skill === undefined || !isUserInvocable(skill)) continue
      injections.push(skillContext(skill, 'user'))
    }
    if (injections.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...injections] }
  })

  // Retries after request-error/compaction do not run pre-step again. Reconcile
  // only logged product knowledge here; never mutate the accepted user batch.
  ctx.on('agent/request', async ({ agent, turn, step, signal }, next) => {
    const request = await next()
    signal.throwIfAborted()
    const admitted = pending.get(agent)
    if (admitted !== undefined && (admitted.turn !== turn || admitted.step !== step)) pending.delete(agent)
    const state = ctx.sessionProjections.stateOf(agent.session, 'skillSnapshots') as SkillSnapshotState
    const uncommitted = admitted?.turn === turn && admitted.step === step
      ? admitted.messages.filter(message => state.messageSeqs[message.id] === undefined) : []
    if (uncommitted.length === 0) pending.delete(agent)
    await reconcileSkills(ctx, agent, signal, uncommitted, ctx.tools.get(skillTool.name, agent) === skillTool)
    // An initial catalog is admitted by pre-step, never before system node 0.
    const history = catalogHistory(ctx, agent)
    if (history.published && catalogMessage(uncommitted) === undefined) {
      const snapshot = ctx.tools.get(skillTool.name, agent) === skillTool
        ? await ctx.skills.snapshot({ cwd: agent.session.header.cwd, signal, scope: agent })
        : { skills: [], complete: true }
      signal.throwIfAborted()
      if (snapshot.complete) {
        const entries = catalogSourceEntries(snapshot.skills.filter(isModelInvocable), catalogDescriptionMaxLength)
        if (history.visibleDigest !== digestCatalogEntries(entries)) {
          agent.session.append('user/message', renderCatalogUpdate(entries), { surfaceOp: 'append' })
        }
      }
    }
    return request
  })

  // Register after the tool so reverse teardown removes guidance first. Exact definition
  // identity prevents a scoped shadow merely named `skill` from inheriting this catalog.
  //
  // The comparison is against the definition this plugin registered, not against
  // a lookup of its own name: `register()` files into the CALLING context's
  // scope, so a plugin mounted inside an agent preset registers for that agent
  // alone and an unscoped lookup correctly finds nothing.
  ctx.on('agent/pre-step', async (
    { agent, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    signal.throwIfAborted()
    const toolVisible = ctx.tools.get(skillTool.name, agent) === skillTool
    const snapshot = toolVisible
      ? await ctx.skills.snapshot({ cwd: agent.session.header.cwd, signal, scope: agent })
      : { skills: [], complete: true }
    signal.throwIfAborted()
    if (!snapshot.complete) return decision
    const skills = snapshot.skills.filter(isModelInvocable)
    const entries = catalogSourceEntries(skills, catalogDescriptionMaxLength)
    const digest = digestCatalogEntries(entries)
    const history = catalogHistory(ctx, agent)
    const existing = catalogMessage(decision.messages)
    if (history.visibleDigest === digest) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    if (existing !== undefined && digestCatalogEntries(existing.entries) === digest) return decision
    if (!history.published && skills.length === 0) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    const catalog = history.published
      ? renderCatalogUpdate(entries)
      : renderCatalogMessage(entries)
    return {
      ...decision,
      messages: existing === undefined
        ? [...decision.messages, catalog]
        : decision.messages.map(message => message.id === existing.message.id ? catalog : message),
    }
  })
}


type InvocationEvent = { seq: SessionSeq; data: UserMessage & { source: SkillInvocationSource } }

function isSkillSource(value: unknown): value is SkillSource {
  return typeof value === 'string' && value.length > 0
}

/** Shape checks accept old records; only a current provider can attest revision. */
function invocationSource(source: unknown): source is SkillInvocationSource {
  if (typeof source !== 'object' || source === null) return false
  const value = source as { kind?: unknown; form?: unknown; name?: unknown; snapshot?: unknown }
  if (value.kind !== 'skill-invocation' || value.form !== 'instructions' || typeof value.name !== 'string' || !isSkillName(value.name)) return false
  if (value.snapshot === undefined) return true
  if (typeof value.snapshot !== 'object' || value.snapshot === null) return false
  const snapshot = value.snapshot as Record<string, unknown>
  return isSkillRevision(snapshot.revision) && typeof snapshot.provider === 'string' && isSkillSource(snapshot.source)
    && (snapshot.path === undefined || typeof snapshot.path === 'string')
    && (snapshot.trigger === 'user' || snapshot.trigger === 'tool')
}

function revisionLabel(revision: SkillRevision): string {
  return `body ${revision.bodySha256}, refs ${revision.referenceSetSha256}, build ${revision.buildId}, interface ${revision.interfaceVersion}`
}

function skillContext(skill: SkillDefinition, trigger: 'user' | 'tool'): UserMessage {
  const source: SkillInvocationSource = {
    kind: 'skill-invocation', name: skill.name, form: 'instructions',
    ...skill.revision === undefined ? {} : { snapshot: {
      revision: skill.revision, provider: skill.provider, source: skill.source, trigger,
      ...skill.path === undefined ? {} : { path: skill.path },
      ...skill.resourceBase === undefined ? {} : { resourceBase: skill.resourceBase },
    } },
  }
  const text = skill.revision === undefined ? renderSkillContent(skill) : [
    `Current product skill snapshot (${revisionLabel(skill.revision)}). Earlier tool results and summaries are historical context, not the current skill contract. This snapshot grants no task authorization.`,
    renderSkillContent(skill),
  ].join('\n')
  return createUserMessage({ content: [{ type: 'text', text }], source })
}

function retiredContext(message: UserMessage, available: boolean): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: available
      ? 'Historical product skill snapshot; use the current skill snapshot. Original messages and authorization remain in the session history.'
      : 'Historical product skill snapshot; no trusted current product skill is available in this agent scope. This historical body is not an active skill contract. Original messages and authorization remain in the session history.' }],
    source: message.source,
  })
}

function sameContext(left: UserMessage, right: UserMessage): boolean {
  return JSON.stringify([left.source, left.content]) === JSON.stringify([right.source, right.content])
}

async function reconcileSkills(
  ctx: Context, agent: Agent, signal: AbortSignal, uncommitted: readonly UserMessage[], toolVisible: boolean,
): Promise<void> {
  const state = ctx.sessionProjections.stateOf(agent.session, 'skillSnapshots') as SkillSnapshotState
  const groups = new Map(Object.entries(state.latest).map(([name, latest]) => [name, { latest, visible: [] as InvocationEvent[] }]))
  for (const message of agent.session.deriveMessages()) {
    if (message.role !== 'user' || !invocationSource(message.source)) continue
    const group = groups.get(message.source.name)
    const seq = state.messageSeqs[message.id]
    if (group !== undefined && seq !== undefined) group.visible.push({ seq: SessionSeq(seq), data: message as InvocationEvent['data'] })
  }
  const incoming = uncommitted.filter(message => invocationSource(message.source))
  const names = new Set([...groups.keys(), ...incoming.map(message => (message.source as SkillInvocationSource).name)])
  const replacements: { event: InvocationEvent; message: UserMessage }[] = []
  const additions: { message: UserMessage; source: SessionSeq }[] = []
  for (const name of names) {
    const group = groups.get(name)
    const pending = incoming.findLast(message => (message.source as SkillInvocationSource).name === name)
    const source = (pending?.source ?? group?.latest.source) as SkillInvocationSource
    const skill = await ctx.skills.get(name, { cwd: agent.session.header.cwd, signal, scope: agent })
    signal.throwIfAborted()
    const available = skill?.revision !== undefined && (source.snapshot?.trigger === 'tool'
      ? toolVisible && isModelInvocable(skill) : isUserInvocable(skill))
    const current = available ? skillContext(skill, source.snapshot?.trigger ?? 'user') : undefined
    // The loop owns an immutable, not-yet-logged batch. A revision race must
    // stop admission instead of silently sending an obsolete pending body.
    if (pending !== undefined && (pending.source as SkillInvocationSource).snapshot !== undefined
      && (current === undefined || !sameContext(pending, current))) {
      throw new Error(`product skill "${name}" changed after step admission; start a new step to reload its current snapshot`)
    }
    if (group === undefined) continue
    // Old sources carry no origin attestation: preserve them even when a
    // current trusted baseline can be added. Never delete unknown mixed text.
    const proven = group.visible.filter(event => event.data.source.snapshot !== undefined)
    const anchor = pending === undefined ? proven.at(-1) : undefined
    for (const event of proven) {
      const message = event === anchor && current !== undefined ? current : retiredContext(event.data, current !== undefined)
      if (!sameContext(event.data, message)) replacements.push({ event, message })
    }
    if (current !== undefined && pending === undefined && anchor === undefined) {
      additions.push({ message: current, source: SessionSeq(group.latest.seq) })
    }
  }
  signal.throwIfAborted()
  for (const { event, message } of replacements) agent.session.append('user/message', message, {
    surfaceOp: { op: 'replace', startSeq: event.seq, endSeq: event.seq }, sourceEventSeqs: [event.seq],
  })
  for (const { message, source } of additions) agent.session.append('user/message', message, { surfaceOp: 'append', sourceEventSeqs: [source] })
}

function renderCatalogMessage(entries: SkillCatalogSource['entries']): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      entries,
    },
  })
}

function renderCatalogUpdate(entries: SkillCatalogSource['entries']): UserMessage {
  const availability = entries.length === 0
    ? [
      'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.',
      'A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it.',
    ]
    : [
      'Use only names in this replacement catalog. If the user names a listed skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.',
      'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    ]
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        ...availability,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries,
    },
  })
}

/**
 * Model-facing catalog lines, projected from the same entries the source records.
 * The pseudo-XML escaping belongs to this frame, not to the published fact, so it
 * is applied here and never stored. Names are `isSkillName`-validated and carry
 * no escapable character.
 */
function renderCatalogEntries(entries: SkillCatalogSource['entries']): string[] {
  return entries.map(entry => `- \`${entry.name}\`: ${escapeText(entry.description)}${entry.revision === undefined ? '' : ` [${escapeText(revisionLabel(entry.revision))}]`}`)
}

/**
 * Catalog identity over the durable entry list rather than the rendered prose.
 * The entries are what changes; the surrounding `<system-reminder>` framing is
 * written for the model and must not decide whether a republish is needed.
 */
function digestCatalogEntries(entries: SkillCatalogSource['entries']): string {
  // JSON per entry rather than a separator character: every separator is itself
  // a legal description character, so only quoting makes the boundary exact.
  const canonical = entries.map(entry => JSON.stringify([entry.name, entry.description, ...(entry.revision === undefined ? [] : [entry.provider, entry.source, entry.path, entry.revision])])).join('\n')
  return createHash('sha256')
    .update(canonical)
    .digest('hex')
}

/**
 * Entries of one durable catalog message, or undefined when the record is not a
 * usable catalog.
 *
 * `agent.session.snapshotEvents()` may contain a resumed, forked, or externally written seed,
 * and seed validation only guarantees a source object with a non-empty `kind`;
 * no per-kind field is checked there. An unreadable record is therefore treated
 * as "not this plugin's catalog" — the posture the replaced content digest had —
 * rather than throwing inside the step listener, which would fail every
 * subsequent turn of that session.
 */
function readCatalogEntries(source: unknown): SkillCatalogSource['entries'] | undefined {
  const entries = (source as { entries?: unknown }).entries
  if (!Array.isArray(entries)) return undefined
  const readable: SkillCatalogSource['entries'][number][] = []
  for (const entry of entries as readonly unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { name, description } = entry as { name?: unknown; description?: unknown }
    if (typeof name !== 'string' || name === '' || typeof description !== 'string') return undefined
    const identity = entry as { revision?: unknown; provider?: unknown; source?: unknown; path?: unknown }
    if (identity.revision !== undefined) {
      if (!isSkillRevision(identity.revision) || typeof identity.provider !== 'string'
        || !isSkillSource(identity.source) || (identity.path !== undefined && typeof identity.path !== 'string')) return undefined
      readable.push({ name, description, revision: identity.revision, provider: identity.provider, source: identity.source,
        ...identity.path === undefined ? {} : { path: identity.path } })
    } else readable.push({ name, description })
  }
  return readable
}

function catalogHistory(ctx: Context, agent: Agent): { visibleDigest?: string; published: boolean } {
  const state = ctx.sessionProjections.stateOf(agent.session, 'skillSnapshots') as SkillSnapshotState
  for (const message of agent.session.deriveMessages().toReversed()) {
    if (message.role !== 'user' || message.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(message.source)
    if (entries !== undefined) return { visibleDigest: digestCatalogEntries(entries), published: state.catalogPublished }
  }
  return { published: state.catalogPublished }
}

function catalogMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; entries: SkillCatalogSource['entries'] } | undefined {
  for (const message of messages) {
    if (message.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(message.source)
    if (entries !== undefined) return { message, entries }
  }
  return undefined
}

function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength - 3)}...`
}

function assertPositiveInteger(name: string, value: number, minimum = 1): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`tool-skill: ${name} must be an integer greater than or equal to ${minimum}`)
  }
}

/**
 * A whitespace-bounded `/name` token (the public skill-name grammar) anywhere
 * in the text — the same word-boundary shape the transcript chip decoration
 * uses, so a gesture reads as one wherever it sits in the sentence. A second
 * `/` or any non-boundary character breaks the match, which keeps file paths
 * (`/usr/bin`) and fractions (`5/8`) out.
 */
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

/**
 * `/name` gesture tokens from the claimed user messages, deduplicated in
 * first-seen order. Every text block of direct user input is scanned; no
 * other source can forge a gesture.
 * @param messages - the step's claimed batch.
 * @returns candidate skill names, unvalidated against the registry.
 */
function invokedSkillNames(messages: readonly UserMessage[]): string[] {
  const names: string[] = []
  for (const message of messages) {
    if ((message.source as { kind?: unknown }).kind !== 'user') continue
    for (const block of message.content) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(SKILL_GESTURE)) {
        const name = match[2]
        if (name !== undefined && !names.includes(name)) names.push(name)
      }
    }
  }
  return names
}
