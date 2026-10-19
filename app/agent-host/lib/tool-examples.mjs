// AG-02 — one valid example request per action of the most-used business tools.
// Shown to the model inside a normalized error (field `example`) so a malformed call can be corrected
// in one step. Every example is validated against the tool's real schema in test/ag02.test.mjs.
// Angle-bracket strings are values the model must take from earlier tool results, never invent.
const E = '<ownerEpoch，取自 video_settings.read>';
const TASK = { sessionId: '<sessionId，取自 video_settings.read>', taskId: '<taskId，取自 video_settings.ensureTask>' };
const SHA = '<源文件 SHA-256>';
const HEX = '0'.repeat(64);

export const TOOL_EXAMPLES = Object.freeze({
  video_settings: {
    read: { request: { action: 'read' } },
    ensureTask: { request: { action: 'ensureTask', ownerEpoch: E } },
    openDraft: { request: { action: 'openDraft', ownerEpoch: E, target: { kind: 'subtitle', ratio: '9:16' }, scope: 'task', task: TASK } },
    patchDraft: { request: { action: 'patchDraft', ownerEpoch: E, ref: { draftId: '<draftId>', version: 1 }, patch: { fontSizePx: 100 } } },
    preview: { request: { action: 'preview', ownerEpoch: E, ref: { draftId: '<draftId>', version: 2 }, content: { title: '新品上线' }, source: { path: '<素材绝对路径>', sha256: SHA } } },
    applyTask: { request: { action: 'applyTask', ownerEpoch: E, ref: { draftId: '<draftId>', version: 2 }, task: TASK } },
    saveDefault: { request: { action: 'saveDefault', ownerEpoch: E, ref: { draftId: '<draftId>', version: 2 }, expectedRevision: '<draft.baseRevision>' } },
    readPreparation: { request: { action: 'readPreparation', ownerEpoch: E, task: TASK, operationId: '<原 render 的 operationId>' } },
  },
  video_settings_render: {
    render: { request: { action: 'render', ownerEpoch: E, task: TASK, targets: [{ kind: 'editing' }, { kind: 'subtitle', ratio: '9:16' }, { kind: 'cover', platform: 'douyin', orientation: 'vertical' }], content: { title: '新品上线' }, source: { path: '<素材绝对路径>', sha256: SHA } } },
    redo: { request: { action: 'render', ownerEpoch: E, task: TASK, targets: [{ kind: 'subtitle', ratio: '9:16' }], draftRefs: [{ draftId: '<draftId>', version: 2 }], content: {}, source: { path: '<素材绝对路径>', sha256: SHA }, redoOfVersion: 1 } },
  },
  video_cards: {
    list: { request: { action: 'list', ownerEpoch: E } },
    detail: { request: { action: 'detail', ownerEpoch: E, workId: '<workId>', version: 1 } },
    reviseSubtitle: { request: { action: 'reviseSubtitle', ownerEpoch: E, workId: '<workId>', version: 1, replacements: [{ wordIndex: 3, text: '汇作' }] } },
  },
  platform_publish_direct: { default: { manifestPath: '<render 回包中的 publish-manifest.json 绝对路径>', platforms: ['douyin'] } },
  platform_publish_resume_compose: { default: { manifestPath: '<原任务的 publish-manifest.json>', platform: 'douyin', intentId: HEX } },
  platform_publish_status_read: { default: { manifestPath: '<原任务的 publish-manifest.json>', platform: 'douyin', intentId: HEX } },
  platform_publish_reconcile_deleted_draft: { default: { manifestPath: '<原任务的 publish-manifest.json>', platform: 'douyin', intentId: HEX } },
  ark_generation_prepare: {
    compile: { taskId: 'task-1', version: 'V1', characterName: '大陈', topic: '双十一活动介绍', basePromptPath: 'workspace:ark-prompts/prompt.txt', dialoguePath: 'workspace:ark-prompts/locked-dialogue.v1.json', settings: { model: '<模型名>', resolution: '720p', ratio: '9:16', duration_seconds: 5, fps_assumption: 24, generate_audio: true, return_last_frame: false, output_format: 'mp4', watermark: false } },
    freeze: { preparationPath: '<上一步返回的 preparationPath>' },
  },
  // Consent-gated tools: real-shaped values; the hint (CONSENT_GATED) says to take them from the prepare receipt.
  ark_generation_rights_confirm: { default: { taskId: 'dachen-1111', version: 'V1', characterName: '小林', rightsPath: 'ark-rights/dachen-1111/V1/rights-attestation.json' } },
  ark_generation_paid_authorize: { default: { jobPath: 'approved/ark-jobs/job-1.json', approvalPath: 'approved/ark-approvals/job-1.json' } },
  ark_generation_execute: { default: { jobPath: 'approved/ark-jobs/job-1.json', approvalPath: 'approved/ark-approvals/job-1.json' } },
  ark_generation_complete: { default: { jobPath: 'approved/ark-jobs/job-1.json', approvalPath: 'approved/ark-approvals/job-1.json' } },
  delivery_result: { default: { inputPath: '<交付报告 JSON 的绝对路径>' } },
  baishang_local_exec: {
    command: { command: 'shasum -a 256 "<素材绝对路径>"', workdir: '<受管 workspace 绝对路径>' },
    local_edit: { local_edit: { asset_path: '<素材绝对路径>', start_ms: 65000, duration_ms: 30000 } },
  },
  baishang_media_prepare: { default: { media_path: '<素材绝对路径>', media_sha256: HEX } },
  local_materials_memory: { default: {} },
  baishang_maintenance_handoff: { default: { summary: '<一两句脱敏的问题描述>' } },
});

/** Pick the example matching the failed call's action (if any). */
export function exampleFor(tool, args) {
  const set = TOOL_EXAMPLES[tool];
  if (!set) return null;
  const action = args?.request?.action;
  if (tool === 'video_settings_render') return args?.request?.redoOfVersion !== undefined ? set.redo : set.render;
  if (tool === 'ark_generation_prepare') return args?.preparationPath ? set.freeze : set.compile;
  if (tool === 'baishang_local_exec') return args?.local_edit ? set.local_edit : set.command;
  if (action) return set[action] ?? null;
  return set.default ?? null;
}
