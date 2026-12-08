import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyAutoEditorPlan as verifyEngine } from '../../packages/settings/video-settings/src/audio-tail-clock.ts';
import { verifyAutoEditorPlan as verifyDelivery } from '../../app/input/packages/dsh-delivery-results/lib/audio-tail-clock.js';

// 只读证据：素材1 原操作 produce-a9f9bd6f5d2d 的真实回执、请求与 planner 命令。
const dir = new URL('./fixtures/frame-rate-red-r1/', import.meta.url);
const receipt = JSON.parse(readFileSync(new URL('editing-receipt.json', dir), 'utf8'));
const request = JSON.parse(readFileSync(new URL('render-request.json', dir), 'utf8'));
const planner = JSON.parse(readFileSync(new URL('planner-command.json', dir), 'utf8'));
const origin = JSON.parse(readFileSync(new URL('origin.json', dir), 'utf8'));

const clone = value => JSON.parse(JSON.stringify(value));
const build = (mutate = () => {}) => {
  const data = clone(receipt), req = clone(request), command = clone(planner);
  mutate({ data, request: req, command });
  return { data, request: req, commands: [command] };
};
// 两个实现必须给出同一结论；任一实现单独通过都不算。
const outcome = mutate => {
  const input = build(mutate);
  const run = verify => { try { verify(input.data, input.request, input.commands); return 'accepted'; } catch { return 'rejected'; } };
  return { engine: run(verifyEngine), delivery: run(verifyDelivery) };
};
const expectBoth = (label, mutate, expected) => {
  const got = outcome(mutate);
  assert.equal(got.engine, expected, label + ' engine=' + got.engine);
  assert.equal(got.delivery, expected, label + ' delivery=' + got.delivery);
};
const withArgv = edit => ({ command }) => { command.argv = edit(command.argv.slice()); };

test('原例：真实 argv（source.path 后 --frame-rate 30000/1001）必须通过，两处一致', () => {
  assert.deepEqual(origin.argv.slice(2, 4), ['--frame-rate', '30000/1001']);
  assert.equal(origin.timebase, '30000/1001');
  expectBoth('original', () => {}, 'accepted');
});

test('历史命令：去掉 --frame-rate 两项后仍然通过（原合同不被放宽也不被收紧）', () => {
  expectBoth('legacy', withArgv(argv => { argv.splice(2, 2); return argv; }), 'accepted');
});

test('错帧率：声明的帧率与回执/时钟不同源必须拒绝', () => {
  expectBoth('wrong-rate', withArgv(argv => { argv[3] = '25/1'; return argv; }), 'rejected');
  expectBoth('equivalent-but-different-text', withArgv(argv => { argv[3] = '60000/2002'; return argv; }), 'accepted');
});

test('重复、错位置、缺失值与多余参数一律拒绝', () => {
  expectBoth('duplicate', withArgv(argv => { argv.splice(4, 0, '--frame-rate', '30000/1001'); return argv; }), 'rejected');
  expectBoth('wrong-position', withArgv(argv => {
    const rate = argv.splice(2, 2);
    argv.splice(argv.indexOf('--edit') + 1, 0, ...rate);
    return argv;
  }), 'rejected');
  expectBoth('missing-value', withArgv(argv => { argv.splice(3, 1); return argv; }), 'rejected');
  expectBoth('extra-argument', withArgv(argv => { argv.push('--no-cache'); return argv; }), 'rejected');
  expectBoth('malformed-rate', withArgv(argv => { argv[3] = '30000/0'; return argv; }), 'rejected');
});

test('篡改任一同源时钟证据都拒绝：planner timebase、ingest clock、comparison、最终视频轨', () => {
  expectBoth('tampered-timebase', ({ command }) => {
    const plan = JSON.parse(command.stdout);
    plan.timebase = '25/1';
    command.stdout = JSON.stringify(plan);
  }, 'rejected');
  expectBoth('tampered-ingest-clock', ({ request }) => {
    request.snapshot.ingest.clock.frameRate = { numerator: 24000, denominator: 1001 };
  }, 'rejected');
  expectBoth('tampered-comparison', ({ data }) => { data.comparison.frameRate = '25/1'; }, 'rejected');
  expectBoth('tampered-video-track', ({ data }) => { data.qc.technical.frameRate = '25/1'; }, 'rejected');
});

test('历史命令不受新同源门禁影响：旧形状仍按原合同判定', () => {
  const legacy = withArgv(argv => { argv.splice(2, 2); return argv; });
  expectBoth('legacy-with-tampered-clock', mutate => {
    legacy(mutate);
    mutate.request.snapshot.ingest.clock.frameRate = { numerator: 24000, denominator: 1001 };
  }, 'accepted');
});
