// 107 R4 prompt correction: the scheduled-video context and the resume tool description state the gate's actual
// policy instead of a blanket first-use confirmation. Text-level: both strings are read from the source as written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const host = read('app/agent-host/lib/index.mjs'), tools = read('app/input/packages/dsh-platform-publish/lib/tools.js');
const scheduled = /name: 'huizuo:scheduled-video'[\s\S]*?\? '([^']+)'/u.exec(host)?.[1];
const resumeAt = tools.indexOf('name: DIRECT_HUMAN_RESUME_COMPOSE_TOOL,');
const resume = /description: "([^"]+)"/u.exec(tools.slice(resumeAt))?.[1];

test('owner-directed scheduled continuation proceeds on valid existing authority', () => {
  assert.ok(scheduled && resume);
  assert.equal(scheduled.includes('首次计划发布必须展示并等待真实确认'), false);
  assert.equal(/still requires its first visible confirmation card|Authorization is confirmed in chat for this task/u.test(resume), false);
  assert.match(scheduled, /同一计划、会员、平台和范围/u);
  assert.match(scheduled, /现有有效授权放行时直接继续，不因首次运行、重启或新一轮另行索要确认/u);
  assert.match(resume, /same occurrence, member, platform and scope/u);
  assert.match(resume, /valid existing authority admits the task it continues directly; first use, a new session or a restart does not by itself require another confirmation/u);
});

test('confirmation is still asked for when the gate requests a decision', () => {
  assert.match(scheduled, /仅当工具返回 CONFIRMATION_REQUIRED（用户选择了每次确认、确需计划审批或授权决定、或范围、账号归属已变化）时，展示返回的预览并等待真实用户答复/u);
  assert.match(resume, /Ask only when the gate returns CONFIRMATION_REQUIRED \(the user chose confirmation each time, a plan approval or consent decision is genuinely required, or the owner or scope changed\): then show the returned preview, wait for a real human reply and repeat the same arguments\./u);
});

test('existing claims, stopping and deduplication wording is preserved', () => {
  for (const kept of ['已有计划沿原 ID 续接，不能重建替代', 'target 必须为 this_session', '保存计划不等于成片或发布完成', '运行时仍用 produce_video/publish 原流程', '登录、账号校验、防重和UNKNOWN守卫保持有效。'])
    assert.ok(scheduled.includes(kept), kept);
  for (const kept of ['Resume the exact original Host-owned page of an existing user publishing task without reuploading video.',
    'confirmationId is only a locator, never permission.', 'Preserve original source/page identity and the single submit transaction; never replay submitted or uncertain writes.',
    'Existing cover and recovery flags keep their meanings.']) assert.ok(resume.includes(kept), kept);
});
