// N3: recovery unlock must release the update admission lock even when an observation
// service vanished while locked, without letting that failed observation wake original runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {installDesktopUpdateTaskControl as typesImpl} from '../../core/apps/desktop-host/lib/types/update-tasks.js';

// The shipped Host entry is a bundle; evaluate its update-tasks region unchanged as a second implementation.
const bundle = fs.readFileSync(new URL('../../core/apps/desktop-host/lib/index.js', import.meta.url), 'utf8');
const region = bundle.slice(bundle.indexOf('//#region lib/types/update-tasks.js'), bundle.indexOf('//#endregion', bundle.indexOf('//#region lib/types/update-tasks.js')));
assert.ok(region.includes('function installDesktopUpdateTaskControl('));
const {installDesktopUpdateTaskControl: bundleImpl} = await import('data:text/javascript,' + encodeURIComponent(region + '\nexport {installDesktopUpdateTaskControl};'));

const turn = () => new Promise(resolve => setImmediate(resolve));
function fixture(install) {
  const services = {
    arkGenerationResume: {hasActiveWork: () => false},
    agents: {list: () => []},
    jobs: {list: () => []},
  };
  const registrations = {arkGenerationResume: {value: services.arkGenerationResume}};
  const dispatched = [];
  services.videoSettingsBindings = {async resumeOriginalRuns(options) { options.assertCurrent(); dispatched.push(options.cause); }};
  registrations.videoSettingsBindings = {value: services.videoSettingsBindings};
  const events = new Map(), cleanups = [];
  const ctx = {
    get: name => services[name],
    reflect: {_getImpl: name => registrations[name]},
    on(name, fn) { events.set(name, fn); return () => events.delete(name); },
    effect(fn) { cleanups.push(fn()); },
    logger: {warn() {}},
  };
  const control = install(ctx);
  const request = async () => {
    let status, ended = false, admitted = false;
    await events.get('connection/request')({}, {writeHead(value) { status = value; }, end() { ended = true; }}, async () => { admitted = true; });
    return {status, ended, admitted};
  };
  return {
    control, events, dispatched, request,
    remove(name) { delete services[name]; delete registrations[name]; },
    async dispose() { await Promise.all(cleanups.map(fn => fn?.())); },
  };
}

for (const [label, install] of [['types', typesImpl], ['bundle', bundleImpl]]) {
  test(`N3 ${label}: unlock releases the API lock when generation activity vanished while locked`, async () => {
    const f = fixture(install);
    assert.equal(await f.control('lock'), false);
    assert.deepEqual(await f.request(), {status: 503, ended: true, admitted: false});
    await f.control.resumeOriginalRuns('wake');
    f.remove('arkGenerationResume');
    await assert.rejects(f.control('unlock'), /generation activity unavailable/);
    assert.deepEqual(await f.request(), {status: undefined, ended: false, admitted: true});
    await turn();
    assert.deepEqual(f.dispatched, [], 'an unproved unlock does not wake original runs');
    await f.dispose();
  });

  test(`N3 ${label}: unlock releases the API lock when agents or jobs vanished while locked`, async () => {
    for (const name of ['agents', 'jobs']) {
      const f = fixture(install);
      await f.control('lock');
      await f.control.resumeOriginalRuns('wake');
      f.remove(name);
      await assert.rejects(f.control('unlock'), /task services are unavailable/);
      assert.equal((await f.request()).admitted, true, name);
      await turn();
      assert.deepEqual(f.dispatched, [], name);
      await f.dispose();
    }
  });

  test(`N3 ${label}: a failed recovery unlock still supersedes an in-flight lock generation`, async () => {
    const f = fixture(install);
    const release = Promise.withResolvers(), entered = Promise.withResolvers();
    const inflight = f.events.get('connection/request')({}, {}, async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const lock = f.control('lock');
    f.remove('arkGenerationResume');
    await assert.rejects(f.control('unlock'), /generation activity unavailable/);
    release.resolve(); await inflight;
    await assert.rejects(lock, /admission lock was superseded/);
    assert.equal((await f.request()).admitted, true);
    await f.dispose();
  });

  test(`N3 ${label}: stopping Host keeps refusing unlock and API requests`, async () => {
    const f = fixture(install);
    await f.control('lock');
    await f.dispose();
    await assert.rejects(f.control('unlock'), /Host is stopping/);
    assert.equal((await f.request()).status, 503);
    assert.deepEqual(f.dispatched, []);
  });

  test(`N3 ${label}: a fully observed unlock still wakes the retained request exactly once`, async () => {
    const f = fixture(install);
    await f.control('lock');
    await f.control.resumeOriginalRuns('wake');
    assert.equal(await f.control('unlock'), false);
    await turn();
    assert.deepEqual(f.dispatched, ['wake']);
    assert.equal((await f.request()).admitted, true);
    await f.dispose();
  });
}
