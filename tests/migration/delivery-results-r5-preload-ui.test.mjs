import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// T6-PRELOAD-01 (r5): the delivery digest cross-check and the completeness of a persisted
// projection are read from the shipped client, so the test always runs the shipped code.
const source = readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js', import.meta.url), 'utf8');
const slice = (from, to) => {
  const a = source.indexOf(from);
  assert.notEqual(a, -1, 'marker not found: ' + from);
  const b = source.indexOf(to, a);
  assert.notEqual(b, -1, 'marker not found: ' + to);
  return source.slice(a, b);
};
const globals = {
  productionSha: v => /^[a-f0-9]{64}$/u.test(v ?? ''),
  productionObject: v => v !== null && typeof v === 'object' && !Array.isArray(v),
  productionText: (v, max = 4096) => typeof v === 'string' && v.length <= max,
  validWorkVersion: v => Number.isSafeInteger(v) && v > 0,
  rejectionCode: value => typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : null,
  DOWNLOAD_ROUTE: '/api/baishang/delivery-results/download',
  console,
};
vm.runInNewContext([
  slice('    const canonical = value =>', '    // T6-PRELOAD-01 (r4): the rows of the first screen'),
  slice('    function validWorkFiles(', '    function coverFile('),
  slice('    function deliveryFileResults(', '    // Name the actual file rejection'),
  slice('    async function verifyWorkFiles(', '    // D1-VC (chat D, FIX-5)'),
  slice('    // T6-PRELOAD-01: the identity of a prepared page:', '    // T6-PRELOAD-01 (r5): the complete projection a member persisted'),
  slice('    // T6-PRELOAD-01 (r5): a persisted projection is complete only when', '    // T6-PRELOAD-01 (r5): a cold open reuses the complete projection'),
  slice('    // T6-PRELOAD-01 (r5): a cold open reuses the complete projection', '    // T6-PRELOAD-01: the pages of the sealed projection are read from the Host'),
  ';globalThis.api={verifyWorkFiles,deliveryFilesByDeclaration,contradictsDeclaredVideo,completePersistedProjection,readPersistedProjection,preparedProjectionPage,persistedProjectionPages,sharedIdentity,reusePersistedProjection};',
].join('\n'), globals);
const api = globals.api;

const sha = (seed) => seed.repeat(64).slice(0, 64);
const VIDEO = sha('a'), REPLACED = sha('b'), COVER = sha('c'), EXTRA = sha('d');
const declared = [{kind: 'video', role: 'video', relativePath: 'media-output/editing/edited-final.mp4', sha256: VIDEO},
  {kind: 'cover', role: 'cover', relativePath: 'media-output/editing/cover.png', sha256: COVER}];
const file = (over = {}) => Object.assign({kind: 'video', role: 'video', mime: 'video/mp4', relativePath: 'media-output/editing/edited-final.mp4',
  token: 'final_video', downloadUrl: '/api/baishang/delivery-results/download/final_video', sha256: VIDEO}, over);
const readWorks = files => async () => ({action: 'files', files});
const signal = new AbortController().signal;

test('a returned final video that contradicts the declared digest is refused instead of verified', async () => {
  await assert.rejects(() => api.verifyWorkFiles(readWorks([file({sha256: REPLACED})]), 'work', 6, signal, {declared}),
    /ARTIFACT_CHANGED/);
  assert.equal(api.contradictsDeclaredVideo(declared, [file({sha256: REPLACED})]), true);
  assert.equal(api.contradictsDeclaredVideo(declared, [file()]), false);
  assert.equal(api.contradictsDeclaredVideo([], [file({sha256: REPLACED})]), false);
});

test('only a file whose digest the version declared is a delivered file', async () => {
  const verified = await api.verifyWorkFiles(readWorks([file(), file({kind: 'cover', role: 'cover', mime: 'image/png', sha256: COVER}),
    file({kind: 'preview', role: 'preview', sha256: EXTRA})]), 'work', 6, signal, {declared});
  assert.equal(verified.state, 'verified');
  assert.equal(JSON.stringify(verified.files.map(entry => entry.sha256)), JSON.stringify([VIDEO, COVER]));
  assert.equal(verified.rejected.length, 0);
  assert.equal(api.deliveryFilesByDeclaration(declared, [file({sha256: EXTRA})]).length, 0);
  assert.equal(api.deliveryFilesByDeclaration([], [file({sha256: EXTRA})]).length, 1);
});

test('a declared artifact the Host does not return stays visible as a rejection', async () => {
  const verified = await api.verifyWorkFiles(readWorks([file()]), 'work', 6, signal, {declared});
  assert.equal(verified.state, 'verified');
  assert.equal(JSON.stringify(verified.files.map(entry => entry.sha256)), JSON.stringify([VIDEO]));
  assert.equal(JSON.stringify(verified.rejected.map(row => row.sha256)), JSON.stringify([COVER]));
});

const projection = (total, sentences) => {
  const words = Array.from({length: total}, (_, index) => ({wordIndex: index, text: 'w' + index, startSeconds: index, endSeconds: index + 1}));
  const per = Math.ceil(total / sentences);
  const cues = Array.from({length: sentences}, (_, index) => ({index, text: 's' + index,
    wordIndices: Array.from({length: Math.min(per, total - index * per)}, (_, offset) => index * per + offset)}))
    .filter(cue => cue.wordIndices.length);
  return {words, cues, paging: {offset: total - (total % 200 || 200), total, nextOffset: null}};
};
const identity = {ownerEpoch: 'epoch', sourceSha256: sha('1'), transcriptSha256s: [sha('2')], basis: 'AUTHORED_CUES',
  splitEvidence: {available: true}, playbackSha256: sha('3'), subtitleSha256: sha('4'), revisionSha256: sha('5')};
const complete = Object.assign(projection(299, 47), identity);

test('a persisted projection is complete only with every word, every sentence and its last page', () => {
  assert.equal(api.completePersistedProjection(complete), true);
  const firstPage = Object.assign({}, complete, {words: complete.words.slice(0, 200),
    cues: complete.cues.filter(cue => cue.wordIndices[0] < 200), paging: {offset: 0, total: 299, nextOffset: 200}});
  assert.equal(api.completePersistedProjection(firstPage), false);
  const withoutLastCue = Object.assign({}, complete, {cues: complete.cues.slice(0, -1)});
  assert.equal(api.completePersistedProjection(withoutLastCue), false);
  const duplicate = Object.assign({}, complete, {cues: complete.cues.map((cue, index) => index === 20 ? complete.cues[19] : cue)});
  assert.equal(api.completePersistedProjection(duplicate), false);
  const reordered = Object.assign({}, complete, {
    words: complete.words.map((word, index) => index === 198 ? complete.words[199] : index === 199 ? complete.words[198] : word),
    cues: complete.cues.map((cue, index) => index === 19 ? complete.cues[20] : index === 20 ? complete.cues[19] : cue)});
  assert.equal(api.completePersistedProjection(reordered), true);
});

test('the storage reader never returns a projection that is not complete', () => {
  const store = new Map();
  globals.window = {localStorage: {getItem: key => store.get(key) ?? null}};
  const key = 'huizuo.proofread.prepared.v1.' + JSON.stringify(['owner', 'work', 6]);
  store.set(key, JSON.stringify(complete));
  assert.equal(api.readPersistedProjection('owner', 'work', 6).words.length, 299);
  store.set(key, JSON.stringify(Object.assign({}, complete, {cues: complete.cues.slice(0, -1)})));
  assert.equal(api.readPersistedProjection('owner', 'work', 6), null);
  store.set(key, JSON.stringify(Object.assign({}, complete, {words: complete.words.slice(0, 200),
    cues: complete.cues.filter(cue => cue.wordIndices[0] < 200), paging: {offset: 0, total: 299, nextOffset: 200}})));
  assert.equal(api.readPersistedProjection('owner', 'work', 6), null);
  assert.equal(api.readPersistedProjection('other', 'work', 6), null);
  assert.equal(api.readPersistedProjection('owner', 'work', 7), null);
});

test('the pages of a persisted projection are cut by the paging of the Host', () => {
  const pages = api.persistedProjectionPages(complete);
  assert.equal(pages.length, 2);
  assert.equal(JSON.stringify(pages.map(page => page.paging)), JSON.stringify([{offset: 0, total: 299, nextOffset: 200}, {offset: 200, total: 299, nextOffset: null}]));
  assert.equal(pages[0].words.length, 200);
  assert.equal(pages[1].words.length, 99);
  assert.equal(pages[0].words.length + pages[1].words.length, 299);
});

// T6-PRELOAD-01 (r5): the split source of a projection is the source its cut points came from. Two
// reads describe one source only when they report the same state and the same witness, so a single
// available flag never proves that two rounds read one source.
const splitAvailable = {state: 'available', reason: null, chain: [3, 2, 1], witness: sha('a')};
const splitUnavailable = {state: 'unavailable', reason: 'ENOENT', chain: [3, 2, 1], witness: null};
const splittable = Object.assign({}, complete, {splitSource: splitAvailable,
  cues: complete.cues.map(cue => Object.assign({}, cue, {split: {available: true, wordIndex: cue.wordIndices[0]}}))});

test('the split source belongs to the identity of a projection', () => {
  const current = Object.assign({}, identity, {splitSource: splitAvailable});
  assert.equal(api.sharedIdentity(splittable, current), true);
  // Another witness is another source: the cut points of another source are never taken over.
  assert.equal(api.sharedIdentity(Object.assign({}, complete, {splitSource: Object.assign({}, splitAvailable, {witness: sha('b')})}),
    current), false);
  // An available source without a witness is not a source at all.
  assert.equal(api.sharedIdentity(Object.assign({}, complete, {splitSource: {state: 'available', reason: null, chain: [3, 2, 1], witness: null}}),
    current), false);
  // One round that reports no source and one that reports one do not describe the same source.
  assert.equal(api.sharedIdentity(complete, current), false);
  assert.equal(api.sharedIdentity(current, current), true);
});

test('a cold open serves the cut points only when this round confirms the same split source', async () => {
  const run = async (record, confirmed) => {
    const store = new Map();
    store.set('huizuo.proofread.prepared.v1.' + JSON.stringify(['owner', 'work', 6]), JSON.stringify(record));
    globals.window = {localStorage: {getItem: key => store.get(key) ?? null}};
    const entry = {workId: 'work', version: 6, pages: []};
    const readWorks = async () => ({action: 'detail', ownerEpoch: 'epoch', localMediaOwnerEpoch: 'epoch',
      ownerKey: 'owner', work: {workId: 'work', selectedVersion: 6, proofread: confirmed}});
    const served = await api.reusePersistedProjection(readWorks, {ownerKey: 'owner'}, entry, signal);
    return {served, pages: entry.pages};
  };
  const confirmed = Object.assign({}, identity, {state: 'available', splitSource: splitAvailable});
  // The same source: the sentences keep their cut points and stay splittable.
  const healthy = await run(splittable, confirmed);
  assert.equal(healthy.served, true);
  assert.equal(healthy.pages.length, 2);
  assert.ok(healthy.pages.every(page => page.cues.every(cue => cue.split?.available === true)));
  // Another witness: the record is not a page of this round and the round reads the Host again.
  const other = await run(splittable, Object.assign({}, confirmed,
    {splitSource: Object.assign({}, splitAvailable, {witness: sha('b')})}));
  assert.equal(other.served, false);
  assert.equal(other.pages.length, 0);
  // A source that is gone: the cached cut points are not served at all.
  const gone = await run(splittable, Object.assign({}, confirmed, {splitSource: splitUnavailable}));
  assert.equal(gone.served, false);
  assert.equal(gone.pages.length, 0);
  // A record that was written while the source was gone stays readable, but none of its sentences is
  // splittable.
  const degraded = await run(Object.assign({}, complete, {splitSource: splitUnavailable}),
    Object.assign({}, confirmed, {splitSource: splitUnavailable}));
  assert.equal(degraded.served, true);
  assert.equal(degraded.pages.length, 2);
  assert.ok(degraded.pages.every(page => page.splitEvidence?.available === false));
  assert.ok(degraded.pages.every(page => page.cues.every(cue => cue.split?.available !== true)));
});

test('a media error of the segment preview is presented and the play entry stops being an action', () => {
  const preview = source.slice(source.indexOf("className:'bsdr-segment-preview','aria-label':t('segmentPreview')}"),
    source.indexOf("h('section',{id:id+'-music'"));
  assert.ok(preview.length > 0, 'the segment preview of the shipped client was not found');
  // The media error reaches the state of this preview through the existing WorkVideo error path.
  assert.ok(preview.includes('onError:()=>{setMediaFailed(true);}'));
  // The failure is presented with the copy this preview already used for a failed playback.
  assert.ok(preview.includes("playFailed||mediaFailed ? h('p',{role:'status'},t('previewUnavailable'))"));
  assert.ok(source.includes('previewUnavailable: "本版本暂无可播放成片"'));
  // A play attempt on a media that already failed is refused and the entry stops being an action.
  assert.ok(preview.includes('disabled:!masterFile||mediaWithdrawn'));
  assert.ok(preview.includes('if(player.error||mediaFailed){setMediaFailed(true);setMediaWithdrawn(true);return;}'));
  // A media that is healthy stays playable: a later canplay clears the failure.
  assert.ok(preview.includes('onCanPlay:()=>{takeOverVisibleMedia(masterFile.downloadUrl);setMediaFailed(false);setMediaWithdrawn(false);seekPreviewToSelection();}'));
});

// T6-PRELOAD-01 (r5): the embedded final-video preview of the subtitle area is shown only when the
// subtitle identity of this open is confirmed. The four states of that identity are read from the
// shipped client, so the test always runs the shipped code.
test('the embedded final-video preview of the subtitle area belongs to the confirmed subtitle identity only', () => {
  const marker = "h('section',{className:'bsdr-segment-preview','aria-label':t('finalVideoFile')},";
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, 'marker not found: ' + marker);
  const condition = source.slice(at + marker.length, source.indexOf('? h(WorkVideoPreview,{video,fallbackSrc', at + marker.length));
  assert.ok(condition.length > 0, 'the final-video preview of the shipped client was not found');
  const embeds = new Function('firstScreen', 'return !!(' + condition + ');');
  const landing = state => ({workId: 'work', selectedVersion: 6,
    work: {workId: 'work', selectedVersion: 6, proofread: {state, reason: null, words: []}}});
  // Not ready: the identity of this round has not answered yet, so no media belongs to the area.
  assert.equal(embeds({current: {fromPreparation: false, landing: null, subtitleState: null}}), false);
  // Refused: this round answered that the identity cannot be verified.
  assert.equal(embeds({current: {fromPreparation: false, landing: null, subtitleState: 'unavailable'}}), false);
  // Verified and valid, zero words: the identity passed, so the media of that identity is shown.
  assert.equal(embeds({current: {fromPreparation: false, landing: landing('available')}}), true);
  // Reported as unverifiable with a reason: the identity did not pass.
  assert.equal(embeds({current: {fromPreparation: false, landing: landing('unavailable')}}), false);
  // A prepared open is confirmed by the identity read that built its landing, and by nothing else.
  assert.equal(embeds({current: {fromPreparation: true, landing: landing('available')}}), true);
  assert.equal(embeds({current: {fromPreparation: true, landing: null, subtitleState: 'available'}}), false);
});

// T6-PRELOAD-01 (r5): the user's explicit same-version final-video entry is a separate action. It is
// not part of the gated expression, so it stays available while the embedded preview is withheld.
test('the explicit final-video file entry stays available while the embedded preview is withheld', () => {
  const button = slice("              finalFile ? h('button',", ' : null),\n            activeSegment');
  assert.ok(button.includes('openFileMenu(event,finalFile)'), 'the final-video entry lost its menu');
  assert.ok(!button.includes('firstScreen'), 'the final-video entry must not depend on the subtitle identity');
  // The entry is offered from the verified delivery of this version, not from the preview branch.
  assert.ok(source.includes("finalFile ? h('button',{type:'button','aria-haspopup':'menu'"));
  assert.ok(source.includes("deliveryFileActions(videos[0], delivery, deliveryKey).length"));
});

// T6-PRELOAD-01 (r5): a player that is left behind closes its own request. Removing the element from
// the page does not close the connection of a media that is still loading: the old bytes would keep
// their share of the connections of the app and the next open would wait for them.
test('a player that is left behind closes its own request', () => {
  // The hidden warm-up cancels its request when it is recycled.
  assert.ok(source.includes('try{element.pause?.();}catch(error){}'));
  assert.ok(source.includes("try{element.removeAttribute('src');element.load?.();}catch(error){}"));
  // The visible player cancels its request when it is unmounted.
  const workVideo = source.slice(source.indexOf('function WorkVideo('), source.indexOf('function postprocessView('));
  assert.ok(workVideo.length > 0, 'the player of the shipped client was not found');
  assert.ok(workVideo.includes('React.useLayoutEffect(()=>()=>{'));
  assert.ok(workVideo.includes('try{element.pause?.();}catch(error){}'));
  assert.ok(workVideo.includes("try{element.removeAttribute('src');}catch(error){}"));
  assert.ok(workVideo.includes('try{element.load?.();}catch(error){}'));
});
