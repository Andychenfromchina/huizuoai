import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from './types.ts'

type ReminderMessage = Pick<UserMessage, 'content'> & { readonly source?: { readonly kind: string } }

/** Read occurrence identities from the native single and batch reminder formats.
 * @param message - Archived inbox or user message.
 * @returns Ordered task and occurrence pairs, or no matches for other messages.
 */
export function scheduleReminderOccurrences(
  message: ReminderMessage,
): readonly { id: string; scheduledAt: string }[] {
  return occurrences(message)
}

/** Identify one claimed Channels read from the actual schedule instruction.
 * @param messages - Messages taken by this turn's native inbox claim.
 * @param end - This turn's native terminal event, if it has ended.
 * @returns Its task, time and original message identity, or undefined for other inputs.
 */
export function channelsReadReminder(messages: readonly UserMessage[], end?: SessionEvent<'turn/end'>): { id: string; scheduledAt: string; messageId: string } | undefined {
  const message = messages[0]
  if (messages.length !== 1 || !message) return
  const reason = end?.data.reason
  const channelsAdmission = reason?.kind === 'blocked' && (reason.code === 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND' || reason.code === 'SCHEDULE_PLATFORM_READ_UNAVAILABLE')
  const items = occurrences(message, value => typeof value === 'string' && (
    /\bplatform_publish_status_read\b/u.test(value) && /\bwechat_channels\b/u.test(value)
    || channelsAdmission && /视频号|\bwechat_channels\b/u.test(value)
  ))
  if (items.length === 1 && items[0]) return { ...items[0], messageId: message.id }
}

function occurrences(
  message: ReminderMessage,
  matchesPrompt?: (value: unknown) => boolean,
): readonly { id: string; scheduledAt: string }[] {
  if (message.source?.kind !== 'schedule' || message.content.length !== 1) return []
  const part = message.content[0]
  if (part?.type !== 'text') return []
  const [kind, framing, ...lines] = part.text.split('\n')
  if (framing !== 'This is a scheduled message from the user') return []
  try {
    if (kind === '[SCHEDULE REMINDER BATCH]' && lines.length === 1 && lines[0]?.startsWith('reminders_json: ')) {
      const entries: unknown = JSON.parse(lines[0].slice('reminders_json: '.length))
      if (!Array.isArray(entries) || !entries.every((entry: unknown): entry is {
        schedule_id: string
        occurrence_at: string
        reminder_prompt?: unknown
      } => entry !== null && typeof entry === 'object'
        && 'schedule_id' in entry && typeof entry.schedule_id === 'string'
        && 'occurrence_at' in entry && typeof entry.occurrence_at === 'string')) return []
      if (matchesPrompt && (entries.length !== 1 || !matchesPrompt(entries[0]?.reminder_prompt))) return []
      return entries.map(entry => ({ id: entry.schedule_id, scheduledAt: entry.occurrence_at }))
    }
    if (kind === '[SCHEDULE REMINDER]' && lines[0]?.startsWith('schedule_id_json: ') && lines[1]?.startsWith('occurrence_at: ')) {
      const id: unknown = JSON.parse(lines[0].slice('schedule_id_json: '.length))
      if (matchesPrompt) {
        const prompt = lines.at(-1)
        if (!prompt?.startsWith('reminder_prompt_json: ') || !matchesPrompt(JSON.parse(prompt.slice('reminder_prompt_json: '.length)))) return []
      }
      if (typeof id === 'string') return [{ id, scheduledAt: lines[1].slice('occurrence_at: '.length) }]
    }
  } catch { /* A malformed reminder cannot identify a scheduled occurrence. */ }
  return []
}
