export type MembershipMessagesInputKind = 'text' | 'vision' | 'file' | 'unknown';

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

const nonempty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function merge(left: MembershipMessagesInputKind, right: MembershipMessagesInputKind): MembershipMessagesInputKind {
  if (left === 'unknown' || right === 'unknown') return 'unknown';
  if (left === 'text') return right;
  return right === 'text' || right === left ? left : 'unknown';
}

function contentKind(content: unknown, inputOnly = false): MembershipMessagesInputKind {
  if (typeof content === 'string') return 'text';
  if (!Array.isArray(content)) return 'unknown';
  let kind: MembershipMessagesInputKind = 'text';
  for (const value of content) {
    const block = object(value);
    if (!block) return 'unknown';
    const type = block.type;
    let next: MembershipMessagesInputKind = 'unknown';
    if (type === 'text') {
      next = typeof block.text === 'string' ? 'text' : 'unknown';
    } else if (type === 'image') {
      const source = object(block.source);
      if (source?.type === 'base64' && nonempty(source.media_type) && nonempty(source.data)
        || source?.type === 'file' && nonempty(source.file_id)) next = 'vision';
    } else if (type === 'document' || type === 'file') {
      const source = object(block.source);
      if (nonempty(block.file_id)
        || source?.type === 'base64' && nonempty(source.media_type) && nonempty(source.data)
        || source?.type === 'text' && typeof source.data === 'string'
        || source?.type === 'file' && nonempty(source.file_id)
        || source?.type === 'url' && nonempty(source.url)) next = 'file';
    } else if (!inputOnly) {
      if (type === 'thinking') {
        next = typeof block.thinking === 'string'
          && (block.signature === undefined || typeof block.signature === 'string') ? 'text' : 'unknown';
      } else if (type === 'tool_use') {
        next = nonempty(block.id) && nonempty(block.name) && object(block.input) ? 'text' : 'unknown';
      } else if (type === 'tool_addition' || type === 'tool_removal') {
        const tool = object(block.tool);
        next = tool?.type === 'tool_reference' && nonempty(tool.name) ? 'text' : 'unknown';
      } else if (type === 'tool_result') {
        // Native serializes only input content here, never arbitrary tool arguments.
        next = nonempty(block.tool_use_id) && (block.is_error === undefined || typeof block.is_error === 'boolean')
          ? contentKind(block.content, true) : 'unknown';
      }
    }
    kind = merge(kind, next);
    if (kind === 'unknown') return kind;
  }
  return kind;
}

/** Classify the serialized Messages body, after ordinary file/image projections. */
export function classifyMessagesInputKind(payload: Readonly<Record<string, unknown>>): MembershipMessagesInputKind {
  if (!Array.isArray(payload.messages) || payload.messages.length === 0) return 'unknown';
  let kind: MembershipMessagesInputKind = payload.system === undefined ? 'text' : contentKind(payload.system, true);
  for (const value of payload.messages) {
    const message = object(value);
    if (!message || typeof message.role !== 'string' || !['user', 'assistant', 'system'].includes(message.role)) return 'unknown';
    kind = merge(kind, contentKind(message.content));
    if (kind === 'unknown') return kind;
  }
  return kind;
}
