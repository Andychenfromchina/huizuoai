import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mod,createWorld,createHost} from './one-sentence-prd-t6-r1-modules.mjs';
import {validate} from '../../app/agent-host/lib/schema-check.mjs';

const ROOT=fileURLToPath(new URL('../../',import.meta.url));
const skill=(...parts)=>readFileSync(join(ROOT,'app/input/preset/skills',...parts),'utf8');
const approval=skill('new-media-publish-approval/SKILL.md');
const {PLATFORM_REGISTRY}=await import('../../app/input/packages/dsh-platform-publish/lib/platform-registry.js');

test('R3-01 Ark default prompt and skill expose only the public generation entry',()=>{
 const prompt=skill('ark-seedance-video-generation/agents/openai.yaml'),body=skill('ark-seedance-video-generation/SKILL.md');
 assert.match(prompt,/seedance_generate/);assert.match(prompt,/不直接调用 ark_generation_prepare/);
 assert.doesNotMatch(prompt,/通过 ark_generation_prepare|characterName|rights_args/);
 assert.match(body,/seedance_generate\(\{mode:"status"/);assert.match(body,/task_status\(\{jobId:/);
});

test('R3-02 generic generation documents preflight without inventing a second video provider',()=>{
 const body=skill('video-ip-ai-generation/SKILL.md');
 assert.match(body,/不构成第二条视频生成入口/);assert.match(body,/独立音频路径目前仅提供预检/);
 assert.match(body,/历史非 Ark 通用预检/);assert.match(body,/不表示当前员工另有视频生成工具/);
});

test('R3-03 original publishing continues across sessions while new plans and real scope changes stay distinct',()=>{
 assert.match(approval,/首次使用、新会话或正常重启都不要求用户重复原指令/);
 assert.match(approval,/真实账号、作品、平台或可见范围发生变化且原请求未覆盖/);
 assert.match(approval,/用户主动设置每次确认/);assert.match(approval,/planApproval: true/);
 assert.doesNotMatch(approval,/新会话首次发布仍需本会话真人确认/);
 for(const name of ['douyin-ops','kuaishou-ops','wechat-channels-ops','tri-platform-new-media-ops','tri-platform-publish-gate']) {
  const body=skill(name,'SKILL.md');assert.match(body,/首次、新会话或正常重启不重复询问/);
  assert.doesNotMatch(body,/首次及新会话.*确认/);
 }
});

test('R3-04 reupload parameters match the actual publish schema',t=>{
 assert.match(approval,/`reupload`/);assert.match(approval,/`intentResolution`/);
 assert.match(approval,/cleanupFacts/);assert.match(approval,/repostDeletedPlatforms/);
 const host=createHost(mod,createWorld());t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const legacy=[
  'confirmationId','expectedPublishBinding','intentResolution','manifestPath','planApproval','platforms','publicationModes','reupload','version',
 ];
 const publish=host.ctx.tools.get('publish');
 const cleanupFacts=[{platform:'douyin',kind:'DRAFT_ABSENT',source:{humanMessageId:'human-cleanup'}}];
 const previous={version:1,platforms:['douyin'],reupload:true,intentResolution:{cleanupFacts,repostDeletedPlatforms:[]}};
 for(const {parameters} of [publish,mod.views.modelToolView(publish)]){
  assert.deepEqual(Object.keys(parameters.properties).sort(),[...legacy,'previewOnly'].sort());
  assert.equal(parameters.additionalProperties,false);
  assert.equal(parameters.properties.reupload.const,true);
  assert.deepEqual(parameters.properties.intentResolution.required,['cleanupFacts','repostDeletedPlatforms']);
  assert.equal(parameters.properties.intentResolution.properties.repostDeletedPlatforms.maxItems,0);
  for(const args of [{},previous,{previewOnly:true}])assert.deepEqual(validate(parameters,args),[]);
  for(const args of [{previewOnly:false},{previewOnly:'true'},{...previous,intentResolution:{cleanupFacts,repostDeletedPlatforms:['douyin']}}])
   assert.ok(validate(parameters,args).length);
 }
});

test('R3-04 model-visible approval instructions cover both registered tool views',async t=>{
 const {FileSystemSkillProvider}=await import('../../packages/skill/skill-filesystem/lib/index.js');
 const {isModelInvocable,renderSkillContent}=await import('../../packages/skill/skill/lib/index.js');
 const host=createHost(mod,createWorld());t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const provider=new FileSystemSkillProvider(host.ctx,{signal:t.signal,invalidate(){}},{
  includeDefaultRoots:false,customSkillDirs:[join(ROOT,'app/input/preset/skills')],watch:false,
 });
 t.after(()=>provider.dispose());
 const options={cwd:ROOT,signal:t.signal};
 const matches=(await provider.list(options)).filter(row=>row.name==='new-media-publish-approval');
 assert.equal(matches.length,1);
 const guide=await provider.get(matches[0],options);
 assert.ok(isModelInvocable(guide));
 const text=renderSkillContent(guide);
 for(const name of ['publish','task_status']){
  const lines=text.split('\n').filter(line=>line.startsWith('`'+name+'` 支持 '));
  assert.equal(lines.length,1,name);
  const documented=Array.from(lines[0].matchAll(/`(\w+)`/gu),match=>match[1]).slice(1).sort();
  const full=host.ctx.tools.get(name);
  for(const {parameters} of [full,mod.views.modelToolView(full)]){
   assert.deepEqual(documented,Object.keys(parameters.properties).sort(),name);
   assert.deepEqual(validate(parameters,{}),[]);
  }
 }
 for(const example of ['publish({previewOnly:true})','task_status({workId,version})','task_status({jobId})','inspectCurrentPreview:true'])
  assert.ok(text.includes(example),example);
});

test('R3-05 documentation matches each platform registry capabilities',()=>{
 for(const platform of ['douyin','kuaishou']) {
  assert.deepEqual([...PLATFORM_REGISTRY[platform].publicationModes.visibility],['PUBLIC','ONLY_SELF']);
  assert.deepEqual([...PLATFORM_REGISTRY[platform].publicationModes.implementedSchedules],['IMMEDIATE']);
 }
 assert.deepEqual([...PLATFORM_REGISTRY.wechat_channels.publicationModes.visibility],['PUBLIC']);
 assert.deepEqual([...PLATFORM_REGISTRY.wechat_channels.publicationModes.implementedSchedules],
  ['IMMEDIATE','TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI','ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI']);
 assert.match(approval,/抖音、快手登记 `PUBLIC` \/ `ONLY_SELF` 与 `IMMEDIATE`/);
 assert.match(approval,/TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI/);assert.match(approval,/ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI/);
});

test('R3-06 delivery instructions use the Host listener rather than manual internal calls',()=>{
 const operations=skill('tri-platform-new-media-ops/SKILL.md'),report=skill('new-media-delivery-report/SKILL.md'),oneShot=skill('tri-platform-new-media-ops/references/one-shot-production.md');
 for(const body of [operations,report,oneShot])assert.match(body,/Host 自动交付监听器/);
 assert.doesNotMatch(operations,/调用 `delivery_result`/);assert.doesNotMatch(approval,/和 `delivery_result`/);
 assert.doesNotMatch(report,/直送 `delivery_result`|传给delivery_result/);
 assert.doesNotMatch(oneShot,/直接调用 delivery_result/);
});

test('R3-07 agent prompts continue the original task without first-session confirmation',()=>{
 for(const name of ['new-media-publish-approval','tri-platform-new-media-ops','douyin-ops','kuaishou-ops','wechat-channels-ops']) {
  const prompt=skill(name,'agents/openai.yaml');
  assert.match(prompt,/原.*任务/);assert.match(prompt,/不因首次、新会话或正常重启重复确认/);
  assert.match(prompt,/不把授权记忆当作任意新发布授权/);
  assert.match(prompt,/真实账号、内容或范围变化需核对/);assert.match(prompt,/已提交或 UNKNOWN 保持只读/);
  assert.doesNotMatch(prompt,/新会话首次确认仍由真实 Host 判定/);
 }
});

test('R3-08 platform skills expose only their own registry choices',()=>{
 for(const name of ['douyin-ops','kuaishou-ops']) {
  const body=skill(name,'SKILL.md');assert.match(body,/ `PUBLIC` \/ `ONLY_SELF` 与 `IMMEDIATE`/);
  assert.doesNotMatch(body,/可见范围与定时由你按对话决定/);
 }
 const channels=skill('wechat-channels-ops/SKILL.md');
 assert.match(channels,/TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI/);assert.match(channels,/ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI/);
 assert.doesNotMatch(channels,/可见范围与定时由你按对话决定/);
});

test('R3-09 automatic delivery documentation matches its actual consumers',()=>{
 const report=skill('new-media-delivery-report/SKILL.md'),local=skill('local-materials-memory/references/local-exec-media.md');
 const source=readFileSync(join(ROOT,'app/input/packages/dsh-delivery-results/lib/auto-delivery.js'),'utf8');
 assert.match(source,/const WATCHED = new Set/);assert.doesNotMatch(source,/'employee_artifact'/);
 assert.match(report,/自动交付只消费登记工具名单中的正式流水线回执，不会读取任意不可变报告并补入原卡/);
 assert.match(report,/手工补充报告到原卡当前没有公开入口/);
 assert.match(local,/不会据此把任意报告文件补入原卡/);
});

test('R3-10 loaded references never expose the internal delivery tool as a public call',()=>{
 const browser=skill('baishang-browser-control/SKILL.md');
 const local=skill('local-materials-memory/references/local-exec-media.md');
 const publicEntry=skill('video-ip-editing/references/public-entry-and-host-contract.md');
 const rules=skill('video-ip-editing/references/editing-rules-and-delivery.md');
 const requests=skill('video-ip-editing/references/video-settings-requests.md');
 assert.match(browser,/不直接调用内部 `delivery_result`/);assert.match(local,/不直接调用内部 `delivery_result`/);
 assert.match(publicEntry,/不是员工公开调用入口/);assert.match(rules,/不直接调用内部 `delivery_result`/);
 assert.match(requests,/是 Host 内部交付入口，不是员工公开调用/);
 for(const body of [browser,local,publicEntry,rules,requests])assert.doesNotMatch(body,/公开调用仍为 delivery_result/);
});
