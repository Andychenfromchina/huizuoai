import assert from 'node:assert/strict';
import test from 'node:test';
import { DeepSeekAdapter, resolveAdapterOptions } from '../src/chat-completions/index.js';

test('Chat sends native tool results with their original call identities', async () => {
  let wire;
  const adapter = new DeepSeekAdapter({
    options: () => resolveAdapterOptions({ models: [{id:'deepseek-v4-flash'}] }),
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),

    resolveApiKey: async () => 'test', resolveUserId: () => 'test',
    fetch: async (_url, options) => {
      wire = JSON.parse(options.body);
      return new Response('fixture boundary', {status: 400});
    },
  });
  const input = [
    {role:'assistant', content:[
      {type:'tool-call', id:'call_a', name:'task_status', arguments:'{}'},
      {type:'tool-call', id:'call_b', name:'glob', arguments:'{}'},
    ]},
    {role:'tool', toolCallId:'call_a', isError:false, content:[{type:'text',text:'no previous work'}]},
    {role:'tool', toolCallId:'call_b', isError:false, content:[{type:'text',text:'clip.mp4'}]},
  ];
  await assert.rejects(async () => {
    for await (const _chunk of adapter.stream({provider:'deepseek-official',model:'deepseek-v4-flash',messages:input})) {}
  }, error => { if (!wire) throw error; return true; });
  assert.deepEqual(wire.messages.slice(-2), [
    {role:'tool',tool_call_id:'call_a',content:'no previous work'},
    {role:'tool',tool_call_id:'call_b',content:'clip.mp4'},
  ]);
});

test('a frame from a native tool is projected to the route dimensions and travels inline', async () => {
  const ref = {attachmentId:'test-frame', name:'test.png', mediaType:'image/png', width:120, height:160, bytes:3};
  let target, wire;
  const adapter = new DeepSeekAdapter({
    options: () => resolveAdapterOptions({models:[{id:'deepseek-v4-flash',inputModalities:['text','image'],imagePixelBudget:19200}]}),
    resolveAttachments: () => ({
      readImageRequest: async (_ref, requested) => {
        target = requested;
        return {attachment:ref, mediaType:'image/png', width:120, height:160, bytes:3, data:Buffer.from([1,2,3])};
      },
    }),
    prepareExtensions: async () => ({fields:{},accept:async () => {}}),
    resolveApiKey: async () => 'test', resolveUserId: () => 'test',
    fetch: async (_url, init) => { wire = JSON.parse(init.body); return new Response('fixture', {status:400}); },
  });
  const input = [
    {role:'assistant',content:[{type:'tool-call',id:'call_frame',name:'read_image',arguments:'{}'}]},
    {role:'tool',toolCallId:'call_frame',content:[{type:'image',attachment:ref}]},
  ];
  await assert.rejects(async () => {
    for await (const _ of adapter.stream({provider:'test',model:'deepseek-v4-flash',messages:input})) {}
  });
  assert.equal(target?.width,120);
  assert.equal(target?.height,160);
  assert.ok(target?.maxBytes > 0);
  assert.equal(wire.messages.at(-2).tool_call_id,'call_frame');
  assert.ok(wire.messages.at(-1).content.some(block => block.image_url?.url === 'data:image/png;base64,AQID'));
});
