// Round 2 (live 13 Oct 2026): WeChat Channels moved the AI disclosure into the
// 视频标注 select (.mark-tag-select): 选择视频标注 → 含AI生成内容. Recorded in
// fixtures wechat_channels/compose/filled. One expression, run in the create
// frame's default context; it clicks only one visible, uniquely matched node.
// Round 6 (B2): the lookups come from selectors/wechat_channels.v1.json (WX),
// spliced into the expression; it is byte-identical to the round 2 literal one.
import { WX } from './wechat-selectors.js';

export const WECHAT_AI_MARK_TAG = '含AI生成内容';

export const WECHAT_MARK_TAG_EXPRESSION = `(({action,value})=>{
  const norm=v=>String(v||'').replace(/\\s+/g,' ').trim();
  const visible=n=>{if(!n||!n.isConnected)return false;const r=n.getBoundingClientRect(),s=getComputedStyle(n);return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
  const roots=[document];
  for(const host of Array.from(document.querySelectorAll('*')).slice(0,20000)) if(host.shadowRoot) roots.push(host.shadowRoot);
  const selects=[];for(const root of roots) for(const n of root.querySelectorAll('${WX.markTagSelect}')) if(!selects.includes(n)&&visible(n)) selects.push(n);
  if(selects.length!==1) return {ok:false,reason:'MARK_TAG_SELECT_NOT_UNIQUE',count:selects.length};
  const select=selects[0];
  const display=Array.from(select.querySelectorAll('${WX.markTagSelectDisplay}'));
  const placeholder=display.length===1&&display[0].querySelector('${WX.markTagPlaceholder}')!==null;
  const shown=display.length===1&&!placeholder?norm(display[0].innerText||display[0].textContent):null;
  const options=Array.from(select.querySelectorAll('${WX.markTagOption}')).filter(visible);
  const state={ok:true,display_count:display.length,value:shown,placeholder,options_open:options.length>0};
  if(action==='READ') return state;
  if(action==='OPEN'){ if(display.length!==1||!visible(display[0])) return {...state,ok:false,reason:'DISPLAY_NOT_UNIQUE'}; display[0].click(); return {ok:true,clicked:true}; }
  if(action==='PICK'){
    const hits=options.filter(o=>{const main=o.querySelector('${WX.markTagOptionMain}');return main&&norm(main.textContent)===value;});
    if(hits.length!==1) return {...state,ok:false,reason:'OPTION_NOT_UNIQUE',count:hits.length};
    hits[0].click(); return {ok:true,clicked:true};
  }
  return {ok:false,reason:'UNKNOWN_ACTION'};
})`;

/** Choose 含AI生成内容 once and read it back. Never replaces another chosen label. */
export async function applyWechatAiMarkTag(evaluate, { pause = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const error = (code, message, outcome, diagnostic) => Object.assign(new Error(message), { code, outcome,
    receiptDiagnostic: Object.freeze({ schema_version: 'wechat-mark-tag-diagnostic.v1', ...diagnostic }) });
  const before = await evaluate('READ');
  if (before?.ok !== true) throw error('WECHAT_AIGC_DISCLOSURE_CONTROL_MISSING', '视频号未唯一找到视频标注控件', 'DEFINITIVE_NOT_APPLIED', { stage: 'READ', reason: before?.reason ?? null });
  if (before.value === WECHAT_AI_MARK_TAG) return { changed: false };
  if (before.value !== null) throw error('WECHAT_AIGC_MARK_TAG_CONFLICT', `视频号视频标注已是「${before.value}」，不覆盖`, 'DEFINITIVE_NOT_APPLIED', { stage: 'READ', value: before.value });
  if (!before.options_open) {
    const opened = await evaluate('OPEN');
    if (opened?.ok !== true) throw error('WECHAT_AIGC_DISCLOSURE_CONTROL_MISSING', '视频号视频标注无法打开', 'UNCERTAIN', { stage: 'OPEN', reason: opened?.reason ?? null });
    await pause(400);
  }
  const picked = await evaluate('PICK', WECHAT_AI_MARK_TAG);
  if (picked?.ok !== true) throw error('WECHAT_AIGC_DISCLOSURE_CONTROL_MISSING', '视频号视频标注中未唯一出现「含AI生成内容」', 'UNCERTAIN', { stage: 'PICK', reason: picked?.reason ?? null, count: picked?.count ?? null });
  await pause(400);
  const after = await evaluate('READ');
  if (after?.value !== WECHAT_AI_MARK_TAG) throw error('WECHAT_AIGC_DISCLOSURE_NOT_APPLIED', '视频号视频标注回读不是「含AI生成内容」', 'UNCERTAIN', { stage: 'READBACK', value: after?.value ?? null });
  return { changed: true };
}
