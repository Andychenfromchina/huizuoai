/** Ordered Chat rows, local echoes, and running status share the flow slot's parent. */
import { memo, type ReactElement } from 'react'
import type { PendingSubmission } from '@deepseek-ai/dsh-api-session-controller/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ChatFlowSlotProps } from '../contract/slots.ts'
import { ChatNodeSeat } from './ChatNodeSeat.tsx'
import { ChatGroupSeat } from './ChatGroupSeat.tsx'
import { PendingSteeringBubble, PendingSubmissionBubble } from './MessageItem.tsx'
import { chatRenderKey } from './render-entry.ts'
import { RunningStatus } from './RunningStatus.tsx'
import { isRunningTool, type ChatConversationViewNode, type ChatNode } from '../contract/chat-nodes.ts'
import type { StartedToolCall } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatNodeStore } from '../contract/snapshot.ts'

/** Tools that hand the Turn to the user; their wait is never model time. */
const QUESTION_TOOLS: ReadonlySet<string> = new Set(['ask_user_question', 'request_user_input'])

type Translate = ChatFlowSlotProps['t']
function isChatTool(node: ChatConversationViewNode): node is ChatNode<'tool-call'> {
  return node.kind === 'tool-call'
}

type StagePlatform = 'douyin' | 'wechat_channels' | 'kuaishou'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

function jsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}

function isStagePlatform(value: unknown): value is StagePlatform {
  return value === 'douyin' || value === 'wechat_channels' || value === 'kuaishou'
}

/** Only previously completed receipts can identify a continuation or a platform observation. */
function platformStage(call: StartedToolCall, nodes: ChatNodeStore, t: Translate): string {
  const args = jsonObject(call.argsRaw)
  const platforms = args?.platforms
  if (!args || !Array.isArray(platforms) || !platforms.length || !platforms.every(isStagePlatform)) {
    return t(call.name === 'task_status' ? 'chat.stage.taskStatus' : 'chat.stage.platformWork')
  }
  const onlyPlatform = platforms.length === 1 ? platforms[0] : undefined
  const names = platforms.map(platform => t(`chat.stage.${platform}`)).join(' / ')
  const publishing = call.name === 'publish'
  if (!publishing && args.refresh !== true) return t('chat.stage.taskStatus')
  let lastPublish = -1
  let continuePublish = false
  let lastIntentRead = -1
  let readOriginal = false
  const observations = new Map<StagePlatform, string>()
  for (const node of nodes.values()) {
    if (!isChatTool(node)) continue
    const past = node.data.root
    if (isRunningTool(past) || past.isError || past.error || !past.call || past.time >= call.time) continue
    if (node.location.kind !== 'step' && node.location.kind !== 'turn' || node.location.turn.turn !== call.turn) continue
    if (past.name !== 'publish' && past.name !== 'task_status') continue
    const content = past.content.find(block => block.type === 'text')
    if (!content) continue
    const receipt = jsonObject(content.text)
    if (!receipt) continue
    if (past.name === 'publish') {
      const head = jsonObject(past.call.argsRaw)
      if (!publishing || !onlyPlatform || typeof args.manifestPath !== 'string' ||
          head?.manifestPath !== args.manifestPath || !Array.isArray(head.platforms) || !head.platforms.includes(onlyPlatform)) continue
      const row = field(receipt.platforms, onlyPlatform)
      if (!isRecord(row) || past.seq <= lastPublish) continue
      lastPublish = past.seq
      continuePublish = row.state === 'FAILED_NO_WRITE' && row.may_have_submitted === false && row.next === 'FIX_INPUT'
      continue
    }
    const rows = field(receipt.taskReport, 'items')
    const head = jsonObject(past.call.argsRaw)
    const work = receipt.work
    const sameWork = typeof args.workId === 'string' && (args.workId === field(work, 'workId') || args.workId === field(work, 'displayId')) &&
      typeof args.version === 'number' && args.version === field(work, 'version')
    const sameManifest = typeof args.manifestPath === 'string' && args.manifestPath === head?.manifestPath
    for (const platform of platforms) {
      const row = field(receipt.platform_reads, platform)
      if (!isRecord(row)) continue
      const sameIntent = platforms.length === 1 && typeof args.taskIntentId === 'string' && args.taskIntentId.length > 0 &&
        Array.isArray(rows) && rows.some(item => field(item, 'platform') === platform && field(item, 'originalRequestId') === args.taskIntentId)
      if (publishing && sameIntent && past.seq > lastIntentRead) {
        lastIntentRead = past.seq
        readOriginal = row.state === 'UNKNOWN_AFTER_SUBMIT'
      }
      if (publishing ? !sameIntent : !sameWork && !sameManifest) continue
      const observed = field(row.management_read, 'observed_at')
      if (typeof observed !== 'string') continue
      const time = Date.parse(observed)
      if (!Number.isFinite(time) || time > past.time) continue
      const iso = new Date(time).toISOString()
      if (iso > (observations.get(platform) ?? '')) observations.set(platform, iso)
    }
  }
  if (publishing && !readOriginal) {
    const key = typeof args.taskIntentId === 'string' ? 'chat.stage.originalWork'
      : continuePublish ? 'chat.stage.continuePublish' : 'chat.stage.publish'
    return t(key, { platforms: names })
  }
  const last = platforms.map((platform) => {
    const observed = observations.get(platform)
    return (platforms.length > 1 ? t(`chat.stage.${platform}`) + ' ' : '') + (observed ?? t('chat.stage.noObservation'))
  }).join(' / ')
  return t('chat.stage.readOriginal', { platforms: names, last })
}

/** The current tool phase and its own start time, independent of the model and whole-turn clocks. */
function runningStage(nodes: ChatNodeStore, turnStart: number | undefined, t: Translate) {
  let active: StartedToolCall | undefined
  for (const node of nodes.values()) {
    if (!isChatTool(node)) continue
    const root = node.data.root
    if (!isRunningTool(root) || root.phase !== 'start' || (turnStart !== undefined && root.time < turnStart)) continue
    if (!['produce_video', 'video_settings_render', 'publish', 'task_status', 'platform_publish_status_read', 'platform_publish_resume_compose'].includes(root.name)) continue
    if (!active || root.time >= active.time) active = root
  }
  if (!active) return undefined
  const label = active.name === 'publish' || active.name === 'task_status' ? platformStage(active, nodes, t)
    : active.name === 'produce_video' || active.name === 'video_settings_render' ? t('chat.stage.produce') : t('chat.stage.platformCheck')
  return { label, time: active.time }
}
/** Unix epoch ms of the newest question still waiting for the user in this Turn. */
function pendingQuestionTime(nodes: ChatNodeStore, turnStart: number | undefined): number | undefined {
  let latest: number | undefined
  for (const node of nodes.values()) {
    if (!isChatTool(node)) continue
    const root = node.data.root
    if (!isRunningTool(root) || !QUESTION_TOOLS.has(root.name)) continue
    if (turnStart !== undefined && root.time < turnStart) continue
    if (latest === undefined || root.time > latest) latest = root.time
  }
  return latest
}

/** Human-wait milliseconds already settled in this Turn. */
function settledQuestionWait(nodes: ChatNodeStore, turnStart: number | undefined): number {
  let waited = 0
  for (const node of nodes.values()) {
    if (!isChatTool(node)) continue
    const root = node.data.root
    if (isRunningTool(root) || !QUESTION_TOOLS.has(root.name)) continue
    const callTime = root.callTime
    if (typeof callTime !== 'number' || typeof root.time !== 'number' || root.time < callTime) continue
    if (turnStart !== undefined && callTime < turnStart) continue
    waited += root.time - callTime
  }
  return waited
}


/** A local submission echo, or a Host-pending steering item without a local submission. */
type PendingInput = ChatFlowSlotProps['pendingInputs'][number]

/** Whether the echo is a local submission rather than a Host-pending steering item. */
function isLocalSubmission(item: PendingInput): item is PendingSubmission {
  return 'requestId' in item
}

/** Whether the echo is a local submission that opens a new Turn. */
function isTranscriptEcho(item: PendingInput): boolean {
  return isLocalSubmission(item) && item.placement === 'transcript'
}

/** Render the flow without adding a DOM parent or changing keyed row positions. */
export const ChatFlow = memo(function ChatFlow({
  entries, pendingInputs, lastInputTurn, deferCollapse,
  useSession, useChat, useChatNode, useChatNodeBottom, useChatNodeProcess, useChatGroup, usePresentation, useConnectionState,
  useStore, actions, renderSlot, renderFactorySlot, t, useGroupAction, useGroupHeaderAction,
  cwd, openFile, inspectCall, forkAt, loadImage,
}: ChatFlowSlotProps) {
  const nodeStore = useChat(snapshot => snapshot.nodes)
  const running = useSession(snapshot => snapshot.running)
  const disconnected = useConnectionState(state => state === 'disconnected' || state === 'connecting')
  const latestTurnAnchor = useChat(snapshot => snapshot.navigation.items().at(-1)?.anchorKey)
  const runningStartTime = useChatNode(latestTurnAnchor ?? '', (node) => {
    const location = node?.location
    return location?.kind === 'turn' || location?.kind === 'step'
      ? location.turn.status === 'open' ? location.turn.start?.time : undefined
      : undefined
  })
  const latestTurnOpen = useChatNode(latestTurnAnchor ?? '', (node) => {
    const location = node?.location
    return (location?.kind === 'turn' || location?.kind === 'step') && location.turn.status === 'open'
  })
  const holding = !running && latestTurnOpen
  const awaitingSince = useChat(snapshot => pendingQuestionTime(snapshot.nodes, runningStartTime))
  const waitedMs = useChat(snapshot => settledQuestionWait(snapshot.nodes, runningStartTime))
  const stage = useChat(snapshot => runningStage(snapshot.nodes, runningStartTime, t),
    (left, right) => left?.time === right?.time && left?.label === right?.label)
  const seatProps = {
    nodeStore, useChatNode, useChatNodeBottom, useChatNodeProcess, usePresentation,
    useStore, actions, renderSlot, t, useGroupAction, deferCollapse,
    cwd, openFile, inspectCall, forkAt, loadImage,
  }
  const rows = entries.map((entry) => {
    switch (entry.kind) {
      case 'node':
        return <ChatNodeSeat {...seatProps} key={chatRenderKey(entry)} nodeKey={entry.key}
          {...entry.groupPart === undefined ? {} : { groupPart: entry.groupPart }} />
      case 'group':
        return <ChatGroupSeat {...seatProps} key={chatRenderKey(entry)} groupKey={entry.key}
          useChatGroup={useChatGroup} useGroupHeaderAction={useGroupHeaderAction} />
      default:
        return assertNever(entry)
    }
  })
  // Transcript echoes open the running Turn and precede the status; steering
  // and Inbox echoes follow it, so the status stays on the running Turn's tail.
  // The first transcript echo opens the next Turn, whose first claim takes the
  // steering already pending ahead of it before that prompt; those echoes lead
  // the same Turn in claim order.
  const firstTranscript = pendingInputs.findIndex(isTranscriptEcho)
  const leadingRows: ReactElement[] = []
  const openingRows: ReactElement[] = []
  const pendingRows: ReactElement[] = []
  for (const [index, item] of pendingInputs.entries()) {
    const row = isLocalSubmission(item)
      ? <PendingSubmissionBubble key={item.requestId} submission={item}
        loadImage={loadImage} renderFactorySlot={renderFactorySlot} t={t} />
      : <PendingSteeringBubble key={item.id} content={item.content}
        loadImage={loadImage} renderFactorySlot={renderFactorySlot} t={t} />
    if (index <= firstTranscript) leadingRows.push(row)
    else if (isTranscriptEcho(item)) openingRows.push(row)
    else pendingRows.push(row)
  }
  const tail = entries.at(-1)
  const node = tail?.kind === 'node' ? nodeStore.get(tail.key) : undefined
  // An empty opening control follows the echoes that lead its Turn.
  // All rows share this keyed list so inserting the control keeps the echoes mounted.
  if (node?.kind === 'turn-process' && node.location.kind === 'turn'
    && node.location.turn.status === 'open' && node.location.turn.turn !== lastInputTurn) {
    rows.splice(rows.length - 1, 0, ...leadingRows.splice(0))
  }
  // Rows enter before the keyed status and echoes after it, so React never moves its DOM node. The
  // running bit and the Turn's end arrive separately: after the bit clears, an open latest Turn keeps
  // the status slot (hidden) until its actions row takes the slot in the same commit.
  return [
    ...rows, ...leadingRows, ...openingRows,
    ...running || holding ? [<RunningStatus key="running" startTime={runningStartTime} paused={disconnected}
      holding={holding} awaitingUser={running && awaitingSince !== undefined} awaitingSince={awaitingSince}
      waitedMs={waitedMs} stage={stage?.label}
      stageSince={stage?.time} t={t} />] : [],
    ...pendingRows,
  ]
})
