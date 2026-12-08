import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {WECHAT_VISIBILITY_READ_EXPRESSION} from '../../app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js';
const {JSDOM}=createRequire(new URL('../../packages/client/ui-model-selection/package.json',import.meta.url))('jsdom');
const origin='https://channels.weixin.qq.com', account='sphBoundAccount';
const observe=Function('document','location','window','getComputedStyle','return '+WECHAT_VISIBILITY_READ_EXPRESSION);
const controls=id=>'<div class="opr-item-wrap"><button class="action-content" id="trigger-'+id+'" aria-controls="'+id+'">可见权限</button></div>';
const panel=(id,label)=>'<div role="dialog" id="'+id+'" aria-labelledby="trigger-'+id+'">可见权限 '+label+'<button>保存</button></div>';
const cases=[
 ['same row among two linked dialogs',{},'VISIBILITY_DIALOG_READ'],
 ['one dialog explicitly belongs to the other work',{onlyOther:true},'DIALOG_NOT_UNIQUE'],
 ['duplicate ids within the page',{duplicate:true},'DIALOG_NOT_UNIQUE'],
 ['foreign stable account in the current header',{account:'sphOther'},'DIALOG_NOT_VERIFIED'],
 ['wrong outer route',{outer:'/platform/post/create'},'DIALOG_NOT_VERIFIED'],
 ['unproven outer account',{missing:true},'DIALOG_NOT_VERIFIED'],
 ['only a video title mentions the expected account',{missing:true,spoof:true},'DIALOG_NOT_VERIFIED'],
 ['bound row can read one post-open legacy dialog with no owner marker',{legacy:true},'VISIBILITY_DIALOG_READ'],
 ['an unlinked dialog was already open before inspection',{legacy:true,precheck:true},'DIALOG_NOT_UNIQUE'],
];
for(const [name,options,expected] of cases)test('WeChat original management visibility: '+name,t=>{
 const outer=new JSDOM('<header>'+(options.missing?'':('视频号ID：'+(options.account??account)))+'</header>'+
  (options.spoof?'<main>'+account+'</main>':''),{url:origin+(options.outer??'/platform/post/list')});
 const rows=['target','other'].map(id=>'<div class="post-feed-item">'+id+controls(id)+'</div>').join('');
 const dialogs=options.legacy?'<div role="dialog">可见权限 仅自己可见</div>':(options.onlyOther?'':panel('target','仅自己可见'))+panel(options.duplicate?'target':'other','公开');
 const frame=new JSDOM('<div class="post-list-body">'+rows+'</div>'+dialogs,{url:origin+'/micro/content/post/list'});
 t.after(()=>{frame.window.close();outer.window.close();});
 let clicks=0;frame.window.document.addEventListener('click',()=>clicks++);
 for(const win of [outer.window,frame.window])win.HTMLElement.prototype.getBoundingClientRect=()=>({width:100,height:20});
 const doc=frame.window.document;if(options.legacy)doc.querySelectorAll('[aria-controls]').forEach(el=>el.removeAttribute('aria-controls'));
 const call=observe(doc,frame.window.location,{top:outer.window},n=>n.ownerDocument.defaultView.getComputedStyle(n));
 const result=call({mode:'READ',expectedRowText:doc.querySelector('.post-feed-item').textContent,expectedAccountId:account,openedForRow:!options.precheck});
 assert.equal(result.status,expected);if(expected==='VISIBILITY_DIALOG_READ')assert.match(result.text,/仅自己可见/);
 assert.equal(clicks,0,'reading a dialog must not click visibility or save');
});
