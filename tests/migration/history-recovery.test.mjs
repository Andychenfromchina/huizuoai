import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Reuse the candidate's existing core/packages -> packages loader adaptation for R71 sources.
const { registerHooks } = await import('node:module');
registerHooks({ resolve(specifier, context, next) {
  const mapped = specifier.replace('core/packages/', 'packages/').replace('core/vendor/', 'vendor/');
  return next(mapped, context);
} });
const { createVideoWorks } = await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const { VideoWorkStore, digest } = await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');

const accountOwner = { platformOrigin: 'https://member.invalid', memberId: 'member-a' };
const headers = [
  { id: 'good', cwd: '/ws/good', createdAt: '2026-01-01T00:00:00.000Z', accountOwner },
  { id: 'bad', cwd: '/ws/bad', createdAt: '2026-01-01T00:00:00.000Z', accountOwner },
  { id: 'ownerless', cwd: '/ws/ownerless', createdAt: '2026-01-01T00:00:00.000Z' },
];

test('repair reads its registered work when unrelated session history is unavailable', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'target-work-repair-')));
  t.after(() => rm(root, {recursive:true, force:true}));
  const store = new VideoWorkStore(join(root,'video-works'));
  const task = {sessionId:'good',taskId:'original'}, calls = [];
  const work = {workId:'original',displayId:'test-work',cwd:'/ws/good',task,grants:{good:{enabled:true,revision:1}},
    versions:[{version:1,kind:'make',status:'FAILED',operationId:'original-op',reservationId:'reservation',requestDigest:'a'.repeat(64),artifacts:[]}]};
  await store.update(digest(accountOwner),()=>{},state=>{state.works.original=work;});
  const bindings = {root,captureOwner:()=>({accountOwner,ownerEpoch:'epoch',assertCurrent(){}}),
    session:id=>headers.find(row=>row.id===id),workActionCapabilities:()=>[{action:'repair',enabled:true}],
    async executeWorkAction(request,bound){calls.push([bound.reservation.workId,bound.reservation.version]);return {operationId:request.operationId};}};
  const works = createVideoWorks({getBindings:()=>bindings,sessionQuery:{
    async listSessions(){throw Object.assign(new Error('HISTORY_UNAVAILABLE'),{code:'HISTORY_UNAVAILABLE'});},
    async readSession(){throw new Error('unrelated history must not be read');}
  }});
  t.after(()=>works.close());
  const request={action:'repair',ownerEpoch:'epoch',workId:work.workId,version:1,operationId:'recover-op'};
  const result=await works.call(request,{sessionId:'good'});
  assert.equal(result.ok,true);assert.deepEqual(calls,[['original',1]]);
  await assert.rejects(works.call({...request,workId:'missing'},{sessionId:'good'}),{code:'EXECUTION_BINDING_UNAVAILABLE'});
  await assert.rejects(works.call({...request,ownerEpoch:'stale'},{sessionId:'good'}),{code:'MEMBER_CHANGED'});
  await assert.rejects(works.call(request,{sessionId:'bad'}),{code:'WORK_NOT_GRANTED'});
  assert.equal(calls.length,1);
});

test('history preserves the first per-Session failure and its recovery without assigning ownerless data', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huizuo-history-recovery-')));
  let failBad = true;
  const observed = [];
  const query = {
    async listSessions() { return headers; },
    async readSession() { throw new Error('full reads are not used by this fixture'); },
    async observeSession(id) {
      observed.push(id);
      if (id === 'bad' && failBad) throw Object.assign(new Error('SESSION_FORMAT_INVALID'), { code: 'SESSION_FORMAT_INVALID' });
      const header = headers.find(row => row.id === id);
      return { header, cursor: 0, inheritedEventCount: 0, events: [], source: 'cold', revision: 1,
        [Symbol.dispose]() {} };
    },
  };
  const bindings = {
    root,
    captureOwner: () => ({ accountOwner, ownerEpoch: 'epoch-a', assertCurrent() {} }),
    session: id => ({ id, cwd: `/ws/${id}`, accountOwner }),
  };
  const works = createVideoWorks({ getBindings: () => bindings, sessionQuery: query });
  try {
    // The bounded first page intentionally opens no cold Session; the next read admits the fixture records.
    await works.call({ action: 'list', ownerEpoch: 'epoch-a', limit: 20 });
    const first = await works.call({ action: 'list', ownerEpoch: 'epoch-a', limit: 20 });
    assert.equal(first.history.state, 'failed');
    assert.equal(first.history.indexedSessions, 1);
    assert.equal(first.history.totalSessions, 2);
    assert.deepEqual(first.history.failure, { sessionId: 'bad', code: 'SESSION_FORMAT_INVALID', category: 'format' });
    assert.equal(observed.includes('ownerless'), false);
    failBad = false;
    const second = await works.call({ action: 'list', ownerEpoch: 'epoch-a', limit: 20 });
    assert.equal(second.history.state, 'complete');
    assert.equal(second.history.indexedSessions, 2);
    assert.equal(second.history.totalSessions, 2);
    assert.deepEqual(second.history.failure, { sessionId: 'bad', code: 'SESSION_FORMAT_INVALID', category: 'format', recovered: true });
    assert.equal(observed.includes('ownerless'), false);
  } finally {
    await works.close();
    await rm(root, { recursive: true, force: true });
  }
});
