// Round 2 (product owner, 13 Oct 2026): WeChat Channels 定时发表.
// The canary posts with the time set 24 hours ahead so the test post can be
// deleted before it goes out. Recorded on the live create page (fixtures
// wechat_channels/compose/schedule-picker-open, schedule-set):
//
//   .post-time-wrap
//     label > input[type=radio] + 不定时 | 定时
//     .weui-desktop-picker__date-time > dt input[readonly]  value "YYYY-MM-DD HH:MM"
//     dd  (date panel: 2026年 10月, table a = days, faded = other month, disabled = past)
//       .weui-desktop-picker__time > dt input  value "HH:MM"
//       dd  ol.__time__hour li 00..23, ol.__time__minute li 00..59
//
// One expression, run in the create frame's default context (the wujie
// document proxies to the shadow root). In a recorded page (tests) the field
// is found inside the serialized shadow roots instead. Every click is on one
// visible, enabled, uniquely matched element, and the result is read back.
//
// Round 6 (B2): the CSS lookups come from selectors/wechat_channels.v1.json (WX),
// spliced into the expression (byte-identical to the literal one). The className
// regex tests below (picker__date-time, picker__time, __right, __time__hour,
// __time__minute, picker__disabled/faded) check class tokens of nodes already
// found; they are not lookups and stay literal.
import { WX } from './wechat-selectors.js';

export const WECHAT_SCHEDULE_EXPRESSION = `(({action,value})=>{
  const norm=v=>String(v||'').replace(/\\s+/g,' ').trim();
  const visible=n=>{if(!n||!n.isConnected)return false;const r=n.getBoundingClientRect(),s=getComputedStyle(n);return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
  const roots=[document];
  for(const host of Array.from(document.querySelectorAll('*')).slice(0,20000)) if(host.shadowRoot) roots.push(host.shadowRoot);
  const wraps=[];for(const root of roots) for(const w of root.querySelectorAll('${WX.scheduleWrap}')) if(!wraps.includes(w)) wraps.push(w);
  const shown=wraps.filter(visible);
  if(shown.length!==1) return {ok:false,reason:'SCHEDULE_FIELD_NOT_UNIQUE',count:shown.length};
  const wrap=shown[0];
  const radios=Array.from(wrap.querySelectorAll('label')).filter(l=>l.querySelector('input[type="radio"]'));
  const radio=t=>radios.filter(l=>norm(l.innerText||l.textContent)===t);
  const dateRoot=Array.from(wrap.querySelectorAll('dl')).filter(n=>/weui-desktop-picker__date-time/.test(n.className));
  const dateInput=dateRoot.length===1?Array.from(dateRoot[0].querySelectorAll(':scope > dt input')):[];
  const datePanel=dateRoot.length===1?Array.from(dateRoot[0].querySelectorAll(':scope > dd')):[];
  const timeRoot=Array.from(wrap.querySelectorAll('dl')).filter(n=>/(?:^|\\s)weui-desktop-picker__time(?:\\s|$)/.test(n.className));
  const timeInput=timeRoot.length===1?Array.from(timeRoot[0].querySelectorAll(':scope > dt input')):[];
  const timePanel=timeRoot.length===1?Array.from(timeRoot[0].querySelectorAll(':scope > dd')):[];
  const labels=datePanel.length===1?Array.from(datePanel[0].querySelectorAll('${WX.schedulePanelLabels}')).map(n=>norm(n.textContent)):[];
  const state=()=>({
    timed_option_count:radio('定时').length, immediate_option_count:radio('不定时').length,
    timed:radio('定时').length===1&&radio('定时')[0].querySelector('input').checked===true,
    immediate:radio('不定时').length===1&&radio('不定时')[0].querySelector('input').checked===true,
    date_input_count:dateInput.length, value:dateInput.length===1?String(dateInput[0].value||''):null,
    time_value:timeInput.length===1?String(timeInput[0].value||''):null,
    date_panel_open:datePanel.length===1&&visible(datePanel[0]), time_panel_open:timePanel.length===1&&visible(timePanel[0]),
    panel_labels:labels
  });
  if(action==='READ') return {ok:true,...state()};
  const one=(nodes,reason)=>{const ok=nodes.filter(visible);if(ok.length!==1)return {ok:false,reason,count:ok.length,...state()};ok[0].click();return {ok:true,clicked:true};};
  // The picker inputs open on a pointer sequence (a bare HTMLElement.click()
  // on the readonly input does not open them live).
  const press=(nodes,reason)=>{const ok=nodes.filter(visible);if(ok.length!==1)return {ok:false,reason,count:ok.length,...state()};const n=ok[0];
    const opts={bubbles:true,cancelable:true,composed:true,view:window,button:0};
    try{n.focus();}catch{}
    for(const type of ['pointerdown','mousedown','pointerup','mouseup']){try{n.dispatchEvent(new (type.startsWith('pointer')&&typeof PointerEvent==='function'?PointerEvent:MouseEvent)(type,opts));}catch{}}
    n.click();return {ok:true,clicked:true};};
  const enabledCell=n=>!/weui-desktop-picker__(?:disabled|faded)/.test(String(n.className||''));
  switch(action){
    case 'SELECT_TIMED': return one(radio('定时'),'TIMED_OPTION_NOT_UNIQUE');
    case 'OPEN_DATE': return press(dateInput,'DATE_INPUT_NOT_UNIQUE');
    case 'NEXT_MONTH': return one(datePanel.length===1?Array.from(datePanel[0].querySelectorAll('${WX.schedulePanelHeaderButtons}')).filter(b=>/__right/.test(b.className)):[],'NEXT_MONTH_NOT_UNIQUE');
    case 'PICK_DAY': return one(datePanel.length===1?Array.from(datePanel[0].querySelectorAll('table a')).filter(a=>enabledCell(a)&&norm(a.textContent)===String(value)):[],'DAY_NOT_UNIQUE');
    case 'OPEN_TIME': return press(timeInput,'TIME_INPUT_NOT_UNIQUE');
    case 'PICK_HOUR': return one(timePanel.length===1?Array.from(timePanel[0].querySelectorAll('ol')).filter(o=>/__time__hour/.test(o.className)).flatMap(o=>Array.from(o.children)).filter(li=>enabledCell(li)&&norm(li.textContent)===value):[],'HOUR_NOT_UNIQUE');
    case 'PICK_MINUTE': return one(timePanel.length===1?Array.from(timePanel[0].querySelectorAll('ol')).filter(o=>/__time__minute/.test(o.className)).flatMap(o=>Array.from(o.children)).filter(li=>enabledCell(li)&&norm(li.textContent)===value):[],'MINUTE_NOT_UNIQUE');
    case 'CLOSE': return one(Array.from(wrap.querySelectorAll('${WX.scheduleFieldLabel}')).filter(n=>norm(n.textContent)==='发表时间'),'CLOSE_TARGET_NOT_UNIQUE');
    default: return {ok:false,reason:'UNKNOWN_ACTION'};
  }
})`;

/** "2026-10-14T03:40:00+08:00" → "2026-10-14 03:40" (Shanghai wall clock, minute precision). */
export function wechatScheduleText(scheduleIso) {
  const instant = Date.parse(scheduleIso);
  if (!Number.isFinite(instant) || instant % 60_000 !== 0) throw scheduleError('WECHAT_SCHEDULE_INVALID', '视频号定时时间必须精确到整分钟');
  return new Date(instant + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
}

function scheduleError(code, message, outcome = 'DEFINITIVE_NOT_APPLIED', diagnostic = null) {
  const error = new Error(message);
  error.code = code;
  error.outcome = outcome;
  if (diagnostic) error.receiptDiagnostic = Object.freeze({ schema_version: 'wechat-schedule-diagnostic.v1', ...diagnostic });
  return error;
}

/** Read-only: { timed, value } of the 定时发表 field. */
export async function readWechatSchedule(evaluate) {
  const read = await evaluate('READ');
  if (read?.ok !== true) throw scheduleError('WECHAT_SCHEDULE_FIELD_MISSING', '视频号未唯一找到定时发表字段', 'DEFINITIVE_NOT_APPLIED', { stage: 'READ', reason: read?.reason ?? null });
  return read;
}

/**
 * Select 定时 and set the 发表时间 to `scheduleText` ("YYYY-MM-DD HH:MM"), then
 * read it back. `evaluate(action, value)` runs WECHAT_SCHEDULE_EXPRESSION in the
 * create frame. Throws before the first click (DEFINITIVE_NOT_APPLIED) or after
 * (UNCERTAIN) unless the read-back shows exactly 定时 + scheduleText.
 */
export async function applyWechatSchedule(evaluate, scheduleText, { pause = ms => new Promise(r => setTimeout(r, ms)), onBeforeMutation = async () => {} } = {}) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(scheduleText ?? '');
  if (!match) throw scheduleError('WECHAT_SCHEDULE_INVALID', '视频号定时文本无效');
  const [, year, month, day, hour, minute] = match;
  const before = await readWechatSchedule(evaluate);
  if (before.timed && before.value === scheduleText) return { changed: false, value: before.value };
  // Live: the 发表时间 picker only renders after 定时 is chosen.
  if (before.timed_option_count !== 1 || (before.timed && before.date_input_count !== 1)) {
    throw scheduleError('PLATFORM_UI_CHANGED', '视频号定时发表控件结构已变化；未点击任何控件', 'DEFINITIVE_NOT_APPLIED', { stage: 'PRECHECK', state: before });
  }
  await onBeforeMutation();
  const steps = [];
  const step = async (action, value = null, settle = 300) => {
    const result = await evaluate(action, value);
    steps.push({ action, ok: result?.ok === true, reason: result?.reason ?? null, count: result?.count ?? null });
    if (result?.ok !== true) {
      throw scheduleError('WECHAT_SCHEDULE_NOT_APPLIED', `视频号定时发表设置失败（${action}）`, 'UNCERTAIN', { stage: action, steps });
    }
    await pause(settle);
  };
  if (!before.timed) await step('SELECT_TIMED', null, 600);
  let state = await readWechatSchedule(evaluate);
  if (!state.timed || state.date_input_count !== 1) {
    throw scheduleError('WECHAT_SCHEDULE_NOT_APPLIED', '视频号选择定时后未出现唯一发表时间输入', 'UNCERTAIN', { stage: 'SELECT_TIMED', steps, state });
  }
  if (!state.date_panel_open) { await step('OPEN_DATE', null, 600); state = await readWechatSchedule(evaluate); }
  if (!state.date_panel_open) {
    throw scheduleError('WECHAT_SCHEDULE_NOT_APPLIED', '视频号发表时间日历未打开', 'UNCERTAIN', { stage: 'OPEN_DATE', steps, state });
  }
  for (let turn = 0; turn < 2; turn += 1) {
    const [y, m] = (state.panel_labels ?? []).map(label => Number.parseInt(label, 10));
    if (y === Number(year) && m === Number(month)) break;
    if (!(y < Number(year) || (y === Number(year) && m < Number(month)))) break;
    await step('NEXT_MONTH');
    state = await readWechatSchedule(evaluate);
  }
  const [shownYear, shownMonth] = (state.panel_labels ?? []).map(label => Number.parseInt(label, 10));
  if (shownYear !== Number(year) || shownMonth !== Number(month)) {
    throw scheduleError('WECHAT_SCHEDULE_NOT_APPLIED', '视频号定时日历未翻到目标月份', 'UNCERTAIN', { stage: 'MONTH', steps, panel_labels: state.panel_labels ?? [] });
  }
  await step('PICK_DAY', String(Number(day)));
  state = await readWechatSchedule(evaluate);
  if (!state.time_panel_open) await step('OPEN_TIME');
  await step('PICK_HOUR', hour);
  await step('PICK_MINUTE', minute);
  state = await readWechatSchedule(evaluate);
  if (state.date_panel_open || state.time_panel_open) {
    try { await step('CLOSE', null, 400); } catch { /* the read-back below decides */ }
  }
  const after = await readWechatSchedule(evaluate);
  if (!after.timed || after.value !== scheduleText) {
    throw scheduleError('WECHAT_SCHEDULE_READBACK_MISMATCH', `视频号定时发表回读为「${after.value ?? ''}」，不是「${scheduleText}」`, 'UNCERTAIN',
      { stage: 'READBACK', steps, timed: after.timed, value: after.value });
  }
  return { changed: true, value: after.value, steps };
}
