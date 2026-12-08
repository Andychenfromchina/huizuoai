import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertCopyWithinLimits } from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';
import { checkCopyLimits, readStructuredPublishCopy } from '../../app/input/packages/dsh-platform-publish/lib/publish-copy.js';
import { parseWechatCopy } from '../../app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js';
import { readWorkCardDraft } from '../../app/input/packages/dsh-platform-publish/lib/host-manifest.js';

const platform = 'wechat_channels';
const description = '正文保留标点，也允许换行。\n第二行';
const rows = [
  ['原封面四字', '客户到了', false], ['独立九字标题', '客户到了大陈马上来', true],
  ['五个汉字', '中'.repeat(5), false], ['六个汉字', '中'.repeat(6), true],
  ['十六个汉字', '中'.repeat(16), true], ['十七个汉字', '中'.repeat(17), false],
  ['空格不计入下限', '一二 三四五', false], ['空格分词', '一二 三四五六', true],
  ['制表符不计入下限', '一二\t三四五', false], ['制表分词', '一二\t三四五六', true],
  ['NBSP 不计入下限', '一二\u00a0三四五', false], ['NBSP 分词', '一二\u00a0三四五六', true],
  ['16 ASCII', 'a'.repeat(16), true], ['17 ASCII', 'a'.repeat(17), true],
  ['32 ASCII 折合十六个汉字', 'a'.repeat(32), true], ['33 ASCII 超过平台上限', 'a'.repeat(33), false],
  ['混排折合十六个汉字', '中'.repeat(15)+'AB', true], ['混排超过平台上限', '中'.repeat(15)+'ABC', false],
  ['空白仍占平台槽位', '中'.repeat(8)+'  '+'中'.repeat(8), false],
  ['换行', '一二三\n四五六', false], ['回车', '一二三\r四五六', false],
  ['Unicode 行分隔', '一二三\u2028四五六', false], ['Unicode 段分隔', '一二三\u2029四五六', false],
  ['零宽空格', '一二三\u200b四五六', false], ['不可见连接符', '一二三\u200d四五六', false],
  ['非连接符', '一二三\u200c四五六', false], ['标题内 BOM', '一二三\ufeff四五六', false],
  ['组合字素不属于表单字符集', '一二三四五e\u0301', false], ['标点', '一二三，四五六', false],
  ['允许符号、正文保留标点', '办公室 + 22℃', true],
];
for (const [label, title, valid] of rows) {
  test('Channels short title publication and original adapter: '+label, ()=>{
    const json=JSON.stringify({short_title:title,description});
    const normal=()=>readStructuredPublishCopy(platform,json);
    const adapter=()=>parseWechatCopy(json);
    if (valid) {
      assert.deepEqual(normal(),{title,description});assert.equal(adapter().shortTitle,title);
    } else {
      const rejected = e=>e.code==='PUBLISH_COPY_LIMIT_EXCEEDED'||e.code==='DIRECT_PUBLISH_COPY_FORMAT_INVALID';
      assert.throws(normal,rejected);assert.throws(adapter,rejected);
    }
  });
}

test('length diagnostics distinguish visible text from the form slots',()=>{
  for (const [title,length,limit,min,unit] of [['一二\t三四五',5,6,true],['A'.repeat(33),17,16,false,'wechat_title'],['中'.repeat(8)+' '+'中'.repeat(8),17,16,false,'wechat_title']]) {
    const [issue]=checkCopyLimits(platform,{short_title:title});
    assert.deepEqual(issue,{platform,field:'short_title',length,limit,...(min?{bound:'min'}:{}),...(unit?{unit}:{})});
  }
});

test('historical read and other platform titles retain their original values',()=>{
  for(const title of ['客户到了','叙事，片段','A'.repeat(32),'A'.repeat(33)]) {
    const raw=JSON.stringify({title,description});
    assert.deepEqual(readStructuredPublishCopy(platform,raw,{validatePublication:false}),{title,description});
    for(const other of ['douyin','kuaishou'])assert.deepEqual(readStructuredPublishCopy(other,raw),{title,description});
  }
});

test('normal work-card revision validates the selected platform title before creating a preview',()=>{
  const make=title=>['请修改以下作品的发布内容，只生成发布预览，暂不发布。','视频作品 0004 (local-test) · V2','发布：视频号','短标题：'+title,'正文：'+description,'账号：','可见范围：'].join('\n');
  for(const title of ['客户到了','A'.repeat(33)]) {
    assert.throws(()=>readWorkCardDraft(make(title)),{code:'PUBLISH_COPY_LIMIT_EXCEEDED'});
  }
  for(const title of ['本地测试作品','AAA BBBB AAAAA BBBBB','A'.repeat(32)]) {
    assert.equal(readWorkCardDraft(make(title)).copy.title,title);
  }
});

test('the publisher reads the registered local copy hash and rejects an overlong ASCII title before platform work',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'wc-visible-copy-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for (const title of ['A'.repeat(17),'A'.repeat(32),'A'.repeat(33),'本地测试作品']) {
    const raw=JSON.stringify({short_title:title,description});
    await writeFile(join(dir,'copy.json'),raw);
    const copy={path:'copy.json',sha256:createHash('sha256').update(raw).digest('hex')};
    const loaded={baseDir:dir,manifest:{platforms:{wechat_channels:{copy}}}};
    if(title.length===33)await assert.rejects(assertCopyWithinLimits(loaded,[platform]),{code:'PUBLISH_COPY_LIMIT_EXCEEDED',external_writes_performed:false});
    else await assertCopyWithinLimits(loaded,[platform]);
    assert.equal(await readFile(join(dir,'copy.json'),'utf8'),raw);
  }
});
