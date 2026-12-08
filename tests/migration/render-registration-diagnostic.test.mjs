import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../../app/video-settings.mjs';
import {digest} from '../../app/input/packages/dsh-delivery-results/lib/work-store.js';

test('registration diagnosis only reports evidence for the current member and original reservation', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(),'registration-diagnosis-')));
  t.after(() => rm(root,{recursive:true,force:true}));
  const accountOwner = {memberId:'member-a',platformOrigin:'https://test.invalid'};
  const task = {sessionId:'session-a',taskId:'task-a'};
  const session = {id:task.sessionId,header:{...task,id:task.sessionId,accountOwner,cwd:root}};
  const services = new Map();
  const ctx = {
    get:name => services.get(name), provide:(name,value) => services.set(name,value),
    reflect:{_getImpl:name => services.get(name)}, sessions:{get:id => id===session.id ? session : undefined},
    on:() => () => {}, inject() {}, effect(fn) { const end=fn(); if (typeof end==='function') t.after(end); },
    fileUploads:{registerMediaPreflight:() => () => {}}
  };
  const reservation = {workId:'work',reservationId:'reservation',operationId:'operation',version:1};
  let member = accountOwner, locator = {...reservation,status:'PROCESSING'};
  ctx.provide('membershipSession',{captureBusinessSession:() => ({accountOwner:member,assertCurrent(){}})});
  ctx.provide('videoWorks',{readRenderOperation:async () => locator});
  const inert = {path:join(root,'unused'),sha256:'1'.repeat(64)};
  apply(ctx,{root,runtime:{ffprobe:inert,ffmpeg:inert},pathProtection:{workspaceRoot:root}});
  const host=ctx.get('videoSettingsBindings'), owner=host.captureOwner(), caller={sessionId:session.id};
  const bound = {task, reservation, cwd:root, snapshot:{}, status:'PROCESSING',receipt:null,requestDigest:'a'.repeat(64)};
  const query = () => host.readRegistrationDiagnostic(bound, owner, caller);
  const recordId=digest({ownerKey:owner.ownerEpoch,operationId:reservation.operationId,kind:'settings'});
  const dir=join(root,'members',owner.ownerEpoch,'writer-records',recordId);
  const record=join('writer-records',recordId,'manifest-completed.json');
  assert.deepEqual(await query(),{outcome:'RESULT_UNKNOWN',record,registeredReceipt:false,reason:'WRITER_EVIDENCE_MISSING'});
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'manifest-completed.json'),JSON.stringify({
    schemaVersion:1, confirmation:{recordId,result:{status:'ARTIFACTS_CONFIRMED',outputRoot:{path:root},
      publicationBinding:{...reservation,...task,ownerKey:'another-owner',requestDigest:bound.requestDigest}}},
    manifest:{path:join(root,'manifest.json')}
  }));
  assert.deepEqual(await query(),{outcome:'RESULT_UNKNOWN',record,registeredReceipt:false,reason:'WRITER_RECORD_UNVERIFIED'});
  locator={...locator,reservationId:'another-reservation'};
  assert.equal(await query(),undefined);
  await assert.rejects(host.readRegistrationDiagnostic(bound,owner,{sessionId:'foreign-session'}),{code:'TASK_NOT_OWNED'});
  member = {...accountOwner,memberId:'member-b'};
  await assert.rejects(query(),{code:'MEMBER_CHANGED'});
});
