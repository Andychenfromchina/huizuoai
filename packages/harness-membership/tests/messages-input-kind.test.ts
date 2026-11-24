import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyMessagesInputKind, type MembershipMessagesInputKind } from '../src/messages-input-kind.ts';

const text = { type: 'text', text: 'synthetic text' };
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } };
const document = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'AA==' } };
const file = { type: 'file', file_id: 'synthetic-file' };
const payload = (content: unknown, extra: Record<string, unknown> = {}) => ({
  model: 'deepseek-flash', stream: true, max_tokens: 32,
  messages: [{ role: 'user', content }], ...extra,
});
const result = (content: unknown) => ({ type: 'tool_result', tool_use_id: 'synthetic-tool', content });
const cases: Array<[string, Record<string, unknown>, MembershipMessagesInputKind]> = [
  ['plain Native text', payload([text]), 'text'],
  ['string content', payload('synthetic text'), 'text'],
  ['empty text and empty tool result', payload([text, result([])]), 'text'],
  ['system string', payload([text], { system: 'synthetic system' }), 'text'],
  ['system text blocks', payload([text], { system: [text] }), 'text'],
  ['Native thinking replay', payload([{ type: 'thinking', thinking: '', signature: 'synthetic-signature' }, text]), 'text'],
  ['unemitted redacted thinking remains unknown', payload([{ type: 'redacted_thinking', data: 'synthetic-redaction' }, text]), 'unknown'],
  ['tool arguments are data, not model content', payload([{ type: 'tool_use', id: 'synthetic-tool', name: 'read',
    input: { type: 'image', source: { type: 'future' }, content: [document] } }]), 'text'],
  ['developer tool additions and removals in Native system messages', payload([text], {
    messages: [{ role: 'system', content: [
      { type: 'tool_addition', tool: { type: 'tool_reference', name: 'read' } },
      { type: 'tool_removal', tool: { type: 'tool_reference', name: 'write' } },
    ] }, { role: 'user', content: [text] }],
  }), 'text'],
  ['inline image', payload([image]), 'vision'],
  ['image and text', payload([text, image]), 'vision'],
  ['image file reference stays image', payload([{ type: 'image', source: { type: 'file', file_id: 'synthetic-image' } }]), 'vision'],
  ['explicit document', payload([document]), 'file'],
  ['explicit file', payload([file]), 'file'],
  ['text and document', payload([text, document]), 'file'],
  ['document text source', payload([{ type: 'document', source: { type: 'text', data: '' } }]), 'file'],
  ['file source', payload([{ type: 'file', source: { type: 'file', file_id: 'synthetic-file' } }]), 'file'],
  ['document URL source', payload([{ type: 'document', source: { type: 'url', url: 'https://synthetic.invalid/document' } }]), 'file'],
  ['image and document mixed', payload([image, document]), 'unknown'],
  ['image and file across messages', payload([image], { messages: [
    { role: 'user', content: [image] }, { role: 'user', content: [file] },
  ] }), 'unknown'],
  ['tool result text', payload([result([text])]), 'text'],
  ['tool result string', payload([result('synthetic result')]), 'text'],
  ['tool result image', payload([text, result([text, image])]), 'vision'],
  ['tool result document', payload([result([document])]), 'file'],
  ['tool result mixed media', payload([result([image, file])]), 'unknown'],
  ['unsupported nested tool result', payload([result([result([text])])]), 'unknown'],
  ['tool result does not accept thinking as input', payload([result([{ type: 'thinking', thinking: '' }])]), 'unknown'],
  ['unknown block overrides text', payload([text, { type: 'future', text: 'looks textual' }]), 'unknown'],
  ['unknown block overrides image', payload([image, { type: 'future' }]), 'unknown'],
  ['unknown tool result block', payload([result([{ type: 'future', content: [text] }])]), 'unknown'],
  ['unknown system content', payload([text], { system: [{ type: 'future', text: 'synthetic' }] }), 'unknown'],
  ['invalid system', payload([text], { system: 1 }), 'unknown'],
  ['raw generic file block has not been projected', payload([{ type: 'file', attachment: { name: 'synthetic.txt' } }]), 'unknown'],
  ['ordinary projected file handle is text', payload([{ type: 'text', text: '[File synthetic.pdf: read-only copy saved at synthetic-path]' }]), 'text'],
  ['offloaded image handle is text', payload([{ type: 'text', text: '[Image synthetic.png was offloaded]' }]), 'text'],
  ['metadata and extensions are not content', payload([text], {
    metadata: { user_id: 'member_synthetic', type: 'future' },
    dsh_session_log: { content: [image] }, dsh_plugin_packages: [{ type: 'future' }],
    tools: [{ type: 'web_search_20250305', name: 'web_search' }],
  }), 'text'],
  ['null block', payload([null]), 'unknown'],
  ['number content', payload(12), 'unknown'],
  ['object instead of content list', payload(text), 'unknown'],
  ['invalid text value', payload([{ type: 'text', text: 1 }]), 'unknown'],
  ['missing image source', payload([{ type: 'image' }]), 'unknown'],
  ['unknown image source', payload([{ type: 'image', source: { type: 'url', url: 'https://synthetic.invalid/image' } }]), 'unknown'],
  ['invalid image data', payload([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: null } }]), 'unknown'],
  ['missing file source', payload([{ type: 'file' }]), 'unknown'],
  ['invalid thinking', payload([{ type: 'thinking', thinking: 1 }]), 'unknown'],
  ['invalid tool input', payload([{ type: 'tool_use', id: 'synthetic-tool', name: 'read', input: [] }]), 'unknown'],
  ['invalid tool reference', payload([{ type: 'tool_addition', tool: { type: 'future', name: 'read' } }]), 'unknown'],
  ['missing tool result content', payload([{ type: 'tool_result', tool_use_id: 'synthetic-tool' }]), 'unknown'],
  ['invalid tool result status', payload([{ ...result([text]), is_error: 'false' }]), 'unknown'],
  ['untranslated developer role', payload([text], { messages: [{ role: 'developer', content: [text] }] }), 'unknown'],
  ['unknown message role', payload([text], { messages: [{ role: 'future', content: [text] }] }), 'unknown'],
  ['missing messages', {}, 'unknown'],
  ['empty messages', { messages: [] }, 'unknown'],
];
for (const [name, body, expected] of cases) {
  test(name, () => {
    const before = JSON.stringify(body);
    assert.equal(classifyMessagesInputKind(body), expected);
    assert.equal(JSON.stringify(body), before, 'classification must not mutate the sealed body');
  });
}
