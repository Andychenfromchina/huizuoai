import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const clientPath = process.env.WORK_CARD_CLIENT ?? fileURLToPath(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js', import.meta.url));
const source = readFileSync(clientPath, 'utf8');
const start = source.indexOf('    function WorkCardSummary');
const end = source.indexOf('    function ConversationLegacyCard', start);
assert.ok(start >= 0 && end > start, 'WorkCardSummary source must be readable');
const implementation = source.slice(start, end);

function mount(basic, prepareProofread) {
  const effects = [];
  const calls = [];
  const React = {
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: callback => { effects.push(callback); },
  };
  const context = {
    React,
    AbortController,
    h: () => null,
    usePagePerformance: () => {},
    WorkThumbnail: () => null,
    PublicationObservation: () => null,
    IconRightUpOutlineRegular: null,
    PUBLISH_PLATFORM_NAMES: {},
    currentPublicationRows: () => [],
    workTitle: () => '仅一成赚钱',
    workState: () => '本地制作完成',
    validWorkVersion: value => Number.isSafeInteger(value) && value > 0,
    presentWorkError: String,
  };
  vm.runInNewContext(implementation, context);
  const readWorks = async request => {
    calls.push(request);
    if (request.projection === 'basic') {
      if (basic instanceof Error) throw basic;
      return { action: 'detail', work: basic };
    }
    throw new Error('UNEXPECTED_FULL_PROOFREAD_READ');
  };
  context.WorkCardSummary({ workId: 'work', version: 3, readWorks, openList: () => true, t: value => value, prepareProofread });
  assert.equal(effects.length, 1);
  const cleanup = effects[0]();
  return { calls, cleanup, prepareProofread };
}

const work = {
  workId: 'work', selectedVersion: 3,
  versions: [{ version: 3, status: 'COMPLETED' }],
  publishing: { items: [{ platform: 'douyin' }] },
  sections: { publishing: 'ready' },
};
const flush = () => new Promise(resolve => setImmediate(resolve));

test('a visible work card holds the shared deferred preparation instead of starting a full read', async () => {
  const preparations = [];
  let releases = 0;
  const prepareProofread = (workId, version) => {
    preparations.push([workId, version]);
    return { entry: { promise: Promise.resolve(null) }, release: () => { releases++; } };
  };
  const mounted = mount(work, prepareProofread);
  await flush(); await flush();
  assert.deepEqual(preparations, [['work', 3]]);
  assert.equal(mounted.calls.length, 1);
  assert.equal(mounted.calls[0].projection, 'basic');
  assert.equal(releases, 0);
  mounted.cleanup();
  assert.equal(releases, 1);
});

test('a failed basic read never starts a preparation', async () => {
  let preparations = 0;
  const mounted = mount(new Error('BASIC_READ_FAILED'), () => { preparations++; return null; });
  await flush(); await flush();
  assert.equal(preparations, 0);
  assert.equal(mounted.calls.length, 1);
  mounted.cleanup();
});
