/** `question` namespace dictionaries. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'error.incomplete': '请先完成这道问题。',
  'error.unanswered': '请选择一个选项或填写自定义答案。',
  'nav.prev': '上一题',
  'nav.next': '下一题',
  'nav.minimize': '收起问题卡片',
  'nav.maximize': '展开问题卡片',
  'nav.cancel': '放弃整组问题',
  'option.recommended': '推荐',
  'custom.placeholder': '输入你的答案',
  'action.skip': '跳过',
  'action.next': '下一题',
  'plan.header': '计划待审',
  'plan.approve': '同意执行',
  'plan.decline': '拒绝',
  'plan.discuss': '要求修改',
  'recovery.title': '原会员请求等待确认',
  'recovery.waiting': '等待你明确选择是否继续原请求。',
  'recovery.answered': '已提交本次选择；后续处理结果尚未确认。',
  'recovery.closed': '此确认已关闭，不能再继续；原请求与失败记录仍保留。',
  'recovery.scope': '继续前会重新核对原账户、会话、当前步骤及授权。此选择不代表请求已发送、供应商已受理或已结算。',
  'recovery.stop': '停止并保留结果',
  'recovery.continue': '继续原请求',
  'recovery.close': '关闭确认',
} satisfies Record<string, string>

/** The question namespace key union. */
export type QuestionKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'error.incomplete': 'Please complete this question first.',
  'error.unanswered': 'Please select an option or enter a custom answer.',
  'nav.prev': 'Previous question',
  'nav.next': 'Next question',
  'nav.minimize': 'Collapse the question card',
  'nav.maximize': 'Expand the question card',
  'nav.cancel': 'Dismiss all questions',
  'option.recommended': 'Recommended',
  'custom.placeholder': 'Type your answer',
  'action.skip': 'Skip',
  'action.next': 'Next',
  'plan.header': 'Plan review',
  'plan.approve': 'Approve',
  'plan.decline': 'Refuse',
  'plan.discuss': 'Request changes',
  'recovery.title': 'Original membership request needs confirmation',
  'recovery.waiting': 'Choose explicitly whether to continue the original request.',
  'recovery.answered': 'This choice was submitted; the subsequent outcome is not confirmed.',
  'recovery.closed': 'This confirmation is closed and cannot continue. The original request and failure record remain.',
  'recovery.scope': 'Before continuing, the original account, session, open step and authorization will be rechecked. This choice does not establish dispatch, provider receipt or settlement.',
  'recovery.stop': 'Stop and keep results',
  'recovery.continue': 'Continue original request',
  'recovery.close': 'Close confirmation',
} satisfies Record<QuestionKey, string>
