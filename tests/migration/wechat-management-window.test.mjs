import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { classifyStatusRead } from '../../app/input/packages/dsh-platform-publish/lib/publish-followup.js';
import { validateVisibleManagementEvidence } from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';
import { matchingRows, visibleWechatManagementEvidence } from '../../app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js';

const submittedAt = Date.parse('2026-11-19T17:30:00+08:00');
const observedAt = Date.parse('2026-11-19T18:04:00+08:00');
const title = '苏菲把方案改成数据版故事，开头是市场年增长287%。陈总说：投资人不是不看数据，是不信数据背后没有人。';
const workMatch = { text: title.slice(0, 32), titlePrefix: [...title].slice(0, 12).join(''), submittedAt, observedAt };
const row = (text, publishedAtText) => ({ rowKey: `key:${publishedAtText}:${text.slice(0, 4)}`, text, publishedAtText, thumbnailPresent: true });

test('V1: the real online first row is uniquely matched with read evidence', () => {
  const matches = matchingRows([row(`${title}，后续完整内容`, '2026年11月19日 17:32')], workMatch);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].matchEvidence.timeDifferenceSeconds, 120);
  assert.equal(matches[0].matchEvidence.titlePrefix, workMatch.titlePrefix);
});

test('V2: a truncated management title still matches the 12-character prefix', () => {
  const truncated = `${title.slice(0, 20)}…`;
  const matches = matchingRows([row(truncated, '2026年11月19日 17:32')], workMatch);
  assert.equal(matches.length, 1);
});

test('V3: two similar candidates remain ambiguous rather than guessing', () => {
  const rows = [
    row(`${title}，后续完整内容`, '2026年11月19日 17:32'),
    row(`${title}，另一个版本`, '2026年11月19日 17:33'),
  ];
  assert.equal(matchingRows(rows, workMatch).length, 2);
});

test('V4: descending scan stops at the lower time bound', () => {
  const rows = [
    row('不相关标题', '2026年11月19日 16:00'),
    row(`${title}，不应被读到`, '2026年11月19日 17:32'),
  ];
  assert.equal(matchingRows(rows, workMatch).length, 0);
});

test('V5: relative timestamps are evaluated at observation time', () => {
  const relativeMatch = {...workMatch, submittedAt: Date.parse('2026-11-19T17:35:00+08:00')};
  const matches = matchingRows([row(`${title}，实时在线`, '刚刚')], relativeMatch);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].matchEvidence.timeDifferenceSeconds, 1740);
});

test('V6: rows outside the submission window are not publication proof', () => {
  const matches = matchingRows([row(`${title}，旧作品`, '2026年11月19日 16:00')], workMatch);
  assert.equal(matches.length, 0);
});

// A management refresh is a read, even when it matches a submission time.
test('an original WeChat read emits management evidence accepted by the work card',()=>{
 const text=title.slice(0,12),date='2026年11月19日 17:32',shown=text+'… '+date+' 已发布';
 const matches=matchingRows([row(shown,date)],{...workMatch,text});
 Object.assign(matches[0],{publishedAtEvidenceValid:true,status:'PUBLISHED',digest:createHash('sha256').update(shown).digest('hex')});
 const evidence=visibleWechatManagementEvidence({matches,inspectionComplete:true,listRootVerified:true,rowsScopedToList:true,rowsTruncated:false,rawVisibleRowCount:1,rowCount:1},
  {candidate:{statusRead:true,workMatch:{...workMatch,text}}},observedAt,submittedAt);
 assert.equal(evidence?.source,'STATUS_READ');assert.equal(evidence.submission_correlation,null);
 assert.equal(validateVisibleManagementEvidence(evidence,{platform:'wechat_channels',workMatchText:text,source:'STATUS_READ',now:observedAt})?.management_status,'PUBLISHED');
});

test('followup distinguishes a submitted listing from an explicit review label',()=>{
 assert.equal(classifyStatusRead({status:'SUBMITTED_PRESENT'}),'SUBMITTED_PRESENT');
 assert.equal(classifyStatusRead({status:'SUBMITTED_UNDER_REVIEW'}),'UNDER_REVIEW');
});
