import test from 'node:test';
import assert from 'node:assert/strict';
import {platform} from './one-sentence-prd-t6-r1-modules.mjs';
const {matchesContinuationPlatform, isExplicitPublishContinuation} = await platform('publish-consent.js');
const cancellation = await platform('chat-cancellation.js');

// The field sentence: the user states that the Kuaishou draft already exists and asks to continue.
// That clause is a fact about the original draft, never a publish request for another platform.
test('continuation: a reported existing draft binds only that platform original-draft continuation', () => {
  const text = '快手发布草稿已有，继续发布';
  assert.equal(isExplicitPublishContinuation(text), true);
  assert.equal(matchesContinuationPlatform(text, 'kuaishou'), true);
  assert.equal(matchesContinuationPlatform(text, 'douyin'), false);
  assert.equal(matchesContinuationPlatform(text, 'wechat_channels'), false);
});

test('continuation: the other reported-draft wordings bind the same single platform', () => {
  for (const text of ['快手草稿已存在，继续发布', '快手发布草稿已保存，继续发布']) {
    assert.equal(matchesContinuationPlatform(text, 'kuaishou'), true, text);
    assert.equal(matchesContinuationPlatform(text, 'douyin'), false, text);
    assert.equal(matchesContinuationPlatform(text, 'wechat_channels'), false, text);
  }
});

test('continuation: a reported draft alone authorizes nothing', () => {
  for (const text of ['快手发布草稿已有', '快手草稿已存在', '快手发布草稿已保存']) {
    assert.equal(isExplicitPublishContinuation(text), false, text);
    for (const platform of ['kuaishou', 'douyin', 'wechat_channels']) {
      assert.equal(matchesContinuationPlatform(text, platform), false, text + ' / ' + platform);
    }
  }
});

test('continuation: a reported draft plus another named destination authorizes neither', () => {
  for (const text of ['快手发布草稿已有，继续发布抖音', '快手发布草稿已有，继续发布视频号']) {
    for (const platform of ['kuaishou', 'douyin', 'wechat_channels']) {
      assert.equal(matchesContinuationPlatform(text, platform), false, text + ' / ' + platform);
    }
  }
});

test('continuation: an unknown destination beside a reported draft is still refused', () => {
  for (const platform of ['kuaishou', 'douyin', 'wechat_channels']) {
    assert.equal(matchesContinuationPlatform('快手发布草稿已有，继续发布到别的平台', platform), false, platform);
  }
});

test('continuation: a hold or a cancellation beside a reported draft keeps its own refusal', () => {
  const {chatCancellationScope} = cancellation;
  for (const text of ['快手发布草稿已有，先别发布', '快手发布草稿已有，取消发布', '快手发布草稿已有，暂停']) {
    assert.equal(isExplicitPublishContinuation(text), false, text);
    assert.notEqual(chatCancellationScope(text), null, text);
  }
});

test('continuation: an already submitted or published platform never becomes a re-send', () => {
  for (const text of ['快手已经提交，继续发布', '快手已发布草稿，继续发布']) {
    assert.equal(matchesContinuationPlatform(text, 'kuaishou'), false, text);
  }
});

test('continuation: the existing continuation and cross-platform readings are unchanged', () => {
  assert.equal(matchesContinuationPlatform('继续发布快手', 'kuaishou'), true);
  assert.equal(matchesContinuationPlatform('继续发布快手', 'douyin'), false);
  for (const platform of ['kuaishou', 'douyin', 'wechat_channels']) {
    assert.equal(matchesContinuationPlatform('继续发布', platform), true, platform);
  }
  assert.equal(matchesContinuationPlatform('抖音已经提交，继续发布快手', 'kuaishou'), true);
  assert.equal(matchesContinuationPlatform('抖音已经提交，继续发布快手', 'douyin'), false);
});
