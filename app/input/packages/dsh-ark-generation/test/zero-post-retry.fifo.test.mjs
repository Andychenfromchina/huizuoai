import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {createArkExecutor, canonicalDigest} from '../lib/executor.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const retry = {max_paid_submissions:1, automatic_post_retry:false, poll_get_retry:true, reuse_successful_task:true};

test('invalid frozen policy is held without blocking the next valid FIFO job', async t => {
  const workspace = mkdtempSync(resolve(tmpdir(), 'huizuo-generation-fifo-test-'));
  const entered = [];
  let credentials = 0, fetches = 0;
  const scope = {ownerKey:hash('owner'), providerKey:hash('provider'), accountKey:hash('account'), recoveryScope:'scope-one', assertCurrent(){}};
  const executor = await createArkExecutor({workspaceRoot:workspace, ledgerPath:':memory:',
    resolveCredential:async () => { credentials++; throw Error('credential access forbidden in this test'); },
    resolveVideoBinding:async () => null,
    fetchImpl:async () => { fetches++; throw Error('network forbidden in this test'); },
    durableHost:{captureScope:() => scope, captureAuthority:() => () => {},
      runCollection:async record => { entered.push(record.durableJobId); throw Object.assign(Error('intentional pre-create boundary'), {code:'TEST_PRE_CREATE_BOUNDARY'}); },
      registerCompletion(){throw Error('unexpected completion');}, verifyRegistration:() => false,
      notify:async () => {}, collectMedia:async () => {throw Error('unexpected media');}}
  });
  t.after(async () => { await executor.close(); rmSync(workspace, {recursive:true, force:true}); });
  function enroll(suffix, policy) {
    const jobId = `job-${suffix}`, taskId = `task-${suffix}`, workId = `work-${suffix}`, durableJobId = `durable-${suffix}`;
    const job = {schema_version:'ark-human-video-job.v7', job_id:jobId, version:'V1', ...(policy === undefined ? {} : {retry:policy})};
    const bytes = JSON.stringify(job), jobPath = `${jobId}.json`;
    writeFileSync(resolve(workspace, jobPath), bytes);
    const snapshot = {schema_version:'ark-preparation.v2', job_id:jobId, job_version:'V1', owner_id:'owner-one', input_sha256:hash('input'), spec_sha256:hash('spec'), characters_sha256:hash('characters'), provider_sha256:hash('provider'), created_at:'2026-11-13T00:00:00Z'};
    const preparationId = `preparation-${suffix}`;
    executor.durable.savePreparation({preparationId, sessionId:'session-one', taskId, version:1, descriptorPath:`${preparationId}.json`, descriptorSha256:hash(`descriptor-${suffix}`), inputSha256:snapshot.input_sha256, rolesSha256:hash('roles'), step:'PREPARED_OFFLINE', durableJobId, workId, snapshot, preparationSha256:canonicalDigest(snapshot)}, () => true);
    executor.durable.enqueue({durableJobId, requestId:`request-${suffix}`, requestKey:`key-${suffix}`, jobId, jobDigest:canonicalDigest(job), outputDir:`output-${suffix}`, binding:{sessionId:'session-one', taskId, version:'V1', workId, reservationId:`reservation-${suffix}`, operationId:`operation-${suffix}`, jobPath, jobSha256:hash(bytes)}, preparationId,
      intent:{mode:'generate', source:{sessionId:'session-one', humanMessageId:`message-${suffix}`, contentSha256:hash(`human-${suffix}`)}}}, () => true);
  }
  enroll('invalid', undefined);
  enroll('valid', retry);
  await executor.durable.tick();
  await executor.durable.idle();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executor.durable.status('durable-invalid').phase, 'NEEDS_CONFIRMATION');
  assert.equal(executor.durable.status('durable-invalid').code, 'RETRY_POLICY');
  assert.deepEqual(entered, ['durable-valid']);
  assert.equal(fetches, 0);
  assert.equal(credentials, 0);
  assert.equal(executor.durable.status('durable-valid').submission, undefined);
});
