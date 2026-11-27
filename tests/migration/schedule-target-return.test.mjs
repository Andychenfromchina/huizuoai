import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,recordPromptEdit} from './scheduled-edit-publish-authority.test.mjs';
import {readScheduledTaskSource} from '../../app/input/packages/dsh-delivery-results/lib/schedule-task-source.js';

for(const variant of ['new_once','new','wrong-kind','wrong-target','missing-human','unpaired-move','unpaired-restore','final-new','unknown-delivery','implicit-conversion'])
test(`native target roundtrip stays in the original authorized session: ${variant}`,async()=>{
 const f=fixture(),first=recordPromptEdit(f);
 const originalId='schedule-2aa6de65-04e7-4b17-84f7-8afc6c4d1a93',originalSession='session-22e33b3c-07ee-4f8b-a5dc-851a36def76e';
 const map=value=>JSON.parse(JSON.stringify(value).replaceAll(originalId,f.task.record.id).replaceAll(originalSession,f.agent.session.header.id));
 const move=map(native.move),restore=map(native.restore);
 const moved=JSON.parse(move.result.data.message.content[0].text),restored=JSON.parse(restore.result.data.message.content[0].text);
 // The existing prior edit is the authorized 15:30 change; retain the exact
 // native DTSTART and pre-target-edit revision for this historical roundtrip.
 const prior=JSON.parse(first.result.data.message.content[0].text);
 prior.rrule=moved.rrule;prior.title=moved.title;prior.updatedAt=JSON.parse(move.call.data.arguments).expectedUpdatedAt;
 const priorInput=JSON.parse(first.call.data.message.content[0].arguments);priorInput.rrule=prior.rrule;priorInput.title=prior.title;
 first.call.data.message.content[0].arguments=JSON.stringify(priorInput);
 prior.lastDelivery=structuredClone(moved.lastDelivery);first.result.data.message.content[0].text=JSON.stringify(prior);
 f.task={...f.task,record:{...f.task.record,rrule:prior.rrule},updatedAt:prior.updatedAt};
 if(variant==='new'){
  const input=JSON.parse(move.call.data.arguments);input.target='new';move.call.data.arguments=JSON.stringify(input);
  moved.target={kind:'new',create:moved.target.create};
 }
 if(variant==='wrong-kind')moved.target={kind:'session',sessionId:'session-foreign'};
 if(variant==='wrong-target')restored.target={kind:'session',sessionId:'session-foreign'};
 if(variant==='final-new')restored.target=structuredClone(moved.target);
 if(variant==='unknown-delivery')restored.lastDelivery={...moved.lastDelivery,targetSessionId:moved.target.sessionId,deliveredAt:'2026-11-14T09:50:00.000Z'};
 if(variant==='implicit-conversion'){const input=JSON.parse(restore.call.data.arguments);delete input.target;restore.call.data.arguments=JSON.stringify(input);}
 move.result.data.message.content[0].text=JSON.stringify(moved);restore.result.data.message.content[0].text=JSON.stringify(restored);
 for(const [which,pair] of [['move',move],['restore',restore]]){
  const {turn,step}=pair.call.data;f.add('turn/start',{turn});
  if(!(variant==='missing-human'&&which==='move'))f.add('user/message',pair.human.data);
  f.add('assistant/message',{turn,step,message:{role:'assistant',source:{kind:'model'},content:[{
   type:'tool-call',name:'schedule_edit',id:pair.call.data.callId,arguments:pair.call.data.arguments}]}});
  f.add('tool/call',pair.call.data);
  if(variant!==`unpaired-${which}`)f.add('tool/result',pair.result.data);
  f.add('turn/end',{turn});
 }
 // The native runtime still delivers only to this original Session. Negative
 // result snapshots never gain authority merely by claiming another target.
 f.task={...f.task,record:{...f.task.record,title:restored.title,prompt:restored.prompt,rrule:restored.rrule},updatedAt:restored.updatedAt};
 await f.runtime.runNow(f.task.record.id);
 let value,error;try{value=readScheduledTaskSource(f.exec,f.authority,source=>source?.kind==='user');}catch(caught){error=caught;}
 if(['new_once','new'].includes(variant)){
  assert.equal(error,undefined,error?.stack);assert.equal(value?.planContext.kind,'schedule');
  assert.equal(value.planContext.session_id,f.agent.session.header.id);assert.match(value.objective,/this_session/);
  value.assertActivePlan();f.task={...f.task,status:'paused'};assert.throws(value.assertActivePlan);
 }else{assert.equal(value,undefined);assert.equal(error?.code,'SCHEDULE_TASK_SOURCE_UNBOUND');}
 f.idle.resolve();await f.runtime.dispose();
});

// Exact native seq599/600 and 653/654 fields; only task/session IDs are mapped
// to the existing in-memory native ScheduleRuntime fixture. No Host or business runs.
const native={
  "move": {
    "call": {
      "type": "tool/call",
      "seq": 599,
      "time": 1794649783841,
      "data": {
        "turn": 12,
        "step": 2,
        "callId": "call_00_NcuHQaY6YInSp4JJDbf59664",
        "name": "schedule_edit",
        "arguments": "{\"action\": \"update\", \"expectedUpdatedAt\": \"2026-11-14T08:09:32.278Z\", \"id\": \"schedule-2aa6de65-04e7-4b17-84f7-8afc6c4d1a93\", \"prompt\": \"【每日定时任务 15:30（Asia/Shanghai）：剪辑最新未发布原片并发布抖音、视频号、快手】\\n\\n沿用本人已确认的需求，执行一次完整流程（不扩大范围、不改平台）：\\n\\n0) 执行方式：本条消息内一次性走完「选材 → 剪辑 → 发布」，不要跨消息续接旧的制作流程；若某一步被 Host 拒绝且不可重试，重新从选材开始发起新的制作请求，不反复重试同一条已冻结的 pipeline。\\n1) 素材根目录：用 local_materials_memory 取得当前素材位置（已配置为 /Users/andy/Documents/视频素材），只在该根目录内找素材，不猜路径、不切换根目录。\\n2) 选材规则：只从「确实存在可用 MP4 原片」的目录中挑选，取最新且未发布的那一条原片。拍摄日期按原片文件名里可核验的日期判断（形如 DJI_YYYYMMDDHHMMSS_xxxx_D.MP4 取 YYYYMMDD），目录名只是辅助；兼容已有九位目录（例如 202608141）与八位目录（例如 20260803）。\\n3) 必须跳过：只有 LRF 没有 MP4 的目录、空目录、成片输出目录与内部工作/测试目录（例如 1010验收输出、以 . 开头的内部目录）。同名 LRF 只是代理文件，不能与 MP4 当作两条素材或重复使用。\\n4) 只有确实没有任何可用新原片时才记录「本次跳过」并结束，不猜测内容、不用旧任务素材替代、不重复发布已发布过的旧作品。\\n5) 剪辑：用 produce_video 出竖屏成片（字幕 + 封面）；转写为空或只是噪声词时不臆造字幕文案。横竖屏、时长、样式未特别要求时沿用已保存设置与工具默认。\\n6) 发布范围：只发抖音、视频号、快手这三个平台；文案按当次实际内容逐平台拟定，不用占位标题。\\n7) 发布许可与防重：首个发布在对话中展示作品摘要并等待真人确认；同一会话后续续办按已记住设置处理。已提交或结果不明时只用 task_status 只读核验，不重传、不重复提交、不换任务重发。\\n8) 如实交付：按平台分别报告实际状态（已发布 / 已提交审核中 / 未完成 / 本次跳过及原因），未核项要写明。\", \"target\": \"new_once\"}"
      }
    },
    "result": {
      "type": "tool/result",
      "seq": 600,
      "time": 1794649783973,
      "data": {
        "turn": 12,
        "step": 2,
        "message": {
          "role": "tool",
          "source": {
            "kind": "tool",
            "callId": "call_00_NcuHQaY6YInSp4JJDbf59664"
          },
          "toolCallId": "call_00_NcuHQaY6YInSp4JJDbf59664",
          "content": [
            {
              "type": "text",
              "text": "{\"id\":\"schedule-2aa6de65-04e7-4b17-84f7-8afc6c4d1a93\",\"kind\":\"rrule\",\"title\":\"每日取最新未发布原片剪辑并发布三平台\",\"prompt\":\"【每日定时任务 15:30（Asia/Shanghai）：剪辑最新未发布原片并发布抖音、视频号、快手】\\n\\n沿用本人已确认的需求，执行一次完整流程（不扩大范围、不改平台）：\\n\\n0) 执行方式：本条消息内一次性走完「选材 → 剪辑 → 发布」，不要跨消息续接旧的制作流程；若某一步被 Host 拒绝且不可重试，重新从选材开始发起新的制作请求，不反复重试同一条已冻结的 pipeline。\\n1) 素材根目录：用 local_materials_memory 取得当前素材位置（已配置为 /Users/andy/Documents/视频素材），只在该根目录内找素材，不猜路径、不切换根目录。\\n2) 选材规则：只从「确实存在可用 MP4 原片」的目录中挑选，取最新且未发布的那一条原片。拍摄日期按原片文件名里可核验的日期判断（形如 DJI_YYYYMMDDHHMMSS_xxxx_D.MP4 取 YYYYMMDD），目录名只是辅助；兼容已有九位目录（例如 202608141）与八位目录（例如 20260803）。\\n3) 必须跳过：只有 LRF 没有 MP4 的目录、空目录、成片输出目录与内部工作/测试目录（例如 1010验收输出、以 . 开头的内部目录）。同名 LRF 只是代理文件，不能与 MP4 当作两条素材或重复使用。\\n4) 只有确实没有任何可用新原片时才记录「本次跳过」并结束，不猜测内容、不用旧任务素材替代、不重复发布已发布过的旧作品。\\n5) 剪辑：用 produce_video 出竖屏成片（字幕 + 封面）；转写为空或只是噪声词时不臆造字幕文案。横竖屏、时长、样式未特别要求时沿用已保存设置与工具默认。\\n6) 发布范围：只发抖音、视频号、快手这三个平台；文案按当次实际内容逐平台拟定，不用占位标题。\\n7) 发布许可与防重：首个发布在对话中展示作品摘要并等待真人确认；同一会话后续续办按已记住设置处理。已提交或结果不明时只用 task_status 只读核验，不重传、不重复提交、不换任务重发。\\n8) 如实交付：按平台分别报告实际状态（已发布 / 已提交审核中 / 未完成 / 本次跳过及原因），未核项要写明。\",\"rrule\":\"DTSTART;TZID=Asia/Shanghai:20260101T153000\\nRRULE:FREQ=DAILY\",\"scheduledAt\":\"2026-11-15T07:30:00.000Z\",\"target\":{\"kind\":\"new_once\",\"sessionId\":\"session-79cc1d34-3c68-4344-8d43-0721fd9f2d7c\",\"create\":{\"cwd\":\"/Users/andy/Documents/视频素材\",\"agentPreset\":\"new-media\"}},\"status\":\"active\",\"updatedAt\":\"2026-11-14T09:49:43.936Z\",\"scheduledAtLocal\":\"2026-11-15T15:30:00+08:00\",\"lastDelivery\":{\"scheduledAt\":\"2026-11-14T08:09:32.228Z\",\"deliveredAt\":\"2026-11-14T08:09:32.278Z\",\"targetSessionId\":\"session-22e33b3c-07ee-4f8b-a5dc-851a36def76e\"}}"
            }
          ],
          "isError": false,
          "id": "5fe14c64-12ed-4729-9137-52241b00d7b5"
        }
      }
    },
    "human": {
      "type": "user/message",
      "seq": 585,
      "time": 1794649754222,
      "data": {
        "content": [
          {
            "type": "text",
            "text": "授权你可以自由制定计划时间和投递目标，包括改为「每次新会话」"
          }
        ],
        "source": {
          "kind": "user",
          "rpcId": "afeffcec-1934-4e8f-88f8-4e333efda6bc",
          "clientTimeZone": "Asia/Shanghai"
        },
        "role": "user",
        "id": "e9d84482-ff5f-4038-a34a-f7f91803d13c"
      },
      "surfaceOp": "append"
    }
  },
  "restore": {
    "call": {
      "type": "tool/call",
      "seq": 653,
      "time": 1794650365955,
      "data": {
        "turn": 13,
        "step": 2,
        "callId": "call_00_0IcWxYjbvYJOjuBtQYL74711",
        "name": "schedule_edit",
        "arguments": "{\"action\": \"update\", \"expectedUpdatedAt\": \"2026-11-14T09:49:43.936Z\", \"id\": \"schedule-2aa6de65-04e7-4b17-84f7-8afc6c4d1a93\", \"prompt\": \"【每日定时任务 15:30（Asia/Shanghai）：剪辑最新未发布原片并发布抖音、视频号、快手】\\n\\n沿用本人已确认的需求，执行一次完整流程（不扩大范围、不改平台）：\\n\\n1) 素材根目录：用 local_materials_memory 取得当前素材位置（已配置为 /Users/andy/Documents/视频素材），只在该根目录内找素材，不猜路径、不切换根目录。\\n2) 选材规则：只从「确实存在可用 MP4 原片」的目录中挑选，取最新且未发布的那一条原片。拍摄日期按原片文件名里可核验的日期判断（形如 DJI_YYYYMMDDHHMMSS_xxxx_D.MP4 取 YYYYMMDD），目录名只是辅助；兼容已有九位目录（例如 202608141）与八位目录（例如 20260803）。\\n3) 必须跳过：只有 LRF 没有 MP4 的目录、空目录、成片输出目录与内部工作/测试目录（例如 1010验收输出、以 . 开头的内部目录）。同名 LRF 只是代理文件，不能与 MP4 当作两条素材或重复使用。\\n4) 只有确实没有任何可用新原片时才记录「本次跳过」并结束，不猜测内容、不用旧任务素材替代、不重复发布已发布过的旧作品。\\n5) 剪辑：用 produce_video 出竖屏成片（字幕 + 封面）；转写为空或只是噪声词时不臆造字幕文案。横竖屏、时长、样式未特别要求时沿用已保存设置与工具默认。\\n6) 发布范围：只发抖音、视频号、快手这三个平台；文案按当次实际内容逐平台拟定，不用占位标题。\\n7) 发布许可与防重：首个发布在对话中展示作品摘要并等待真人确认；同一会话后续续办按已记住设置处理。已提交或结果不明时只用 task_status 只读核验，不重传、不重复提交、不换任务重发。\\n8) 如实交付：按平台分别报告实际状态（已发布 / 已提交审核中 / 未完成 / 本次跳过及原因），未核项要写明。\", \"target\": \"this_session\"}"
      }
    },
    "result": {
      "type": "tool/result",
      "seq": 654,
      "time": 1794650366012,
      "data": {
        "turn": 13,
        "step": 2,
        "message": {
          "role": "tool",
          "source": {
            "kind": "tool",
            "callId": "call_00_0IcWxYjbvYJOjuBtQYL74711"
          },
          "toolCallId": "call_00_0IcWxYjbvYJOjuBtQYL74711",
          "content": [
            {
              "type": "text",
              "text": "{\"id\":\"schedule-2aa6de65-04e7-4b17-84f7-8afc6c4d1a93\",\"kind\":\"rrule\",\"title\":\"每日取最新未发布原片剪辑并发布三平台\",\"prompt\":\"【每日定时任务 15:30（Asia/Shanghai）：剪辑最新未发布原片并发布抖音、视频号、快手】\\n\\n沿用本人已确认的需求，执行一次完整流程（不扩大范围、不改平台）：\\n\\n1) 素材根目录：用 local_materials_memory 取得当前素材位置（已配置为 /Users/andy/Documents/视频素材），只在该根目录内找素材，不猜路径、不切换根目录。\\n2) 选材规则：只从「确实存在可用 MP4 原片」的目录中挑选，取最新且未发布的那一条原片。拍摄日期按原片文件名里可核验的日期判断（形如 DJI_YYYYMMDDHHMMSS_xxxx_D.MP4 取 YYYYMMDD），目录名只是辅助；兼容已有九位目录（例如 202608141）与八位目录（例如 20260803）。\\n3) 必须跳过：只有 LRF 没有 MP4 的目录、空目录、成片输出目录与内部工作/测试目录（例如 1010验收输出、以 . 开头的内部目录）。同名 LRF 只是代理文件，不能与 MP4 当作两条素材或重复使用。\\n4) 只有确实没有任何可用新原片时才记录「本次跳过」并结束，不猜测内容、不用旧任务素材替代、不重复发布已发布过的旧作品。\\n5) 剪辑：用 produce_video 出竖屏成片（字幕 + 封面）；转写为空或只是噪声词时不臆造字幕文案。横竖屏、时长、样式未特别要求时沿用已保存设置与工具默认。\\n6) 发布范围：只发抖音、视频号、快手这三个平台；文案按当次实际内容逐平台拟定，不用占位标题。\\n7) 发布许可与防重：首个发布在对话中展示作品摘要并等待真人确认；同一会话后续续办按已记住设置处理。已提交或结果不明时只用 task_status 只读核验，不重传、不重复提交、不换任务重发。\\n8) 如实交付：按平台分别报告实际状态（已发布 / 已提交审核中 / 未完成 / 本次跳过及原因），未核项要写明。\",\"rrule\":\"DTSTART;TZID=Asia/Shanghai:20260101T153000\\nRRULE:FREQ=DAILY\",\"scheduledAt\":\"2026-11-15T07:30:00.000Z\",\"target\":{\"kind\":\"session\",\"sessionId\":\"session-22e33b3c-07ee-4f8b-a5dc-851a36def76e\"},\"status\":\"active\",\"updatedAt\":\"2026-11-14T09:59:25.985Z\",\"scheduledAtLocal\":\"2026-11-15T15:30:00+08:00\",\"lastDelivery\":{\"scheduledAt\":\"2026-11-14T08:09:32.228Z\",\"deliveredAt\":\"2026-11-14T08:09:32.278Z\",\"targetSessionId\":\"session-22e33b3c-07ee-4f8b-a5dc-851a36def76e\"}}"
            }
          ],
          "isError": false,
          "id": "71595fcf-4308-4762-bc29-a95486da9033"
        }
      },
      "sourceEventSeqs": [
        653
      ],
      "surfaceOp": "append"
    },
    "human": {
      "type": "user/message",
      "seq": 637,
      "time": 1794650342724,
      "data": {
        "content": [
          {
            "type": "text",
            "text": "只修改自动计划，不执行视频任务：将 schedule-2aa6de65-04e7-4b17-84f7-8afc6c4d1a93 的投递目标改回本会话（this_session），暂时保留每日 15:30。删除正文新增的第 0 条，尤其删除“Host 拒绝且不可重试时重新发起新的制作请求”的要求；保留其余选材、剪辑、三平台和防重复规则。已提交或结果未知时仍只读核查原操作。18:15 的一次性补跑保持暂停，不恢复、不立即运行。只保存并核验计划。"
          }
        ],
        "source": {
          "kind": "user",
          "rpcId": "042d08a3-1805-4448-8ee0-0b7e2a0217a8",
          "clientTimeZone": "Asia/Shanghai"
        },
        "role": "user",
        "id": "b77b7bc7-566d-4af3-938e-b4de51d8a081"
      },
      "surfaceOp": "append"
    }
  }
};
