/** Trusted normal Host builtin; mirrors the existing membership bootstrap. */
import { name, inject, applyWithGenerationEntry } from './input/packages/dsh-ark-generation/lib/index.js';
import { canonicalDigest, ArkBridgeError } from './input/packages/dsh-ark-generation/lib/executor.js';

const fail = code => { throw new ArkBridgeError(code, '原生成 Host 配置或服务已变化', 409); };

export function installGenerationBootEntry(hostCtx, { resourcesRoot, dshHome, workspaceRoot }) {
  const builtins = hostCtx.loader.builtins, key = 'baishang-ark-generation';
  if (Object.hasOwn(builtins, key)) fail('GENERATION_BOOTSTRAP_ALREADY_SELECTED');
  let used = false, ready = false, closed = false, mounted;
  function assertProfile() {
    if(closed||!used)fail('GENERATION_BOOTSTRAP_NOT_READY');
  }
  function captureService(serviceName,method) {
    assertProfile();
    const bindings=mounted.get('videoSettingsBindings');
    const owner=(bindings?.captureGenerationOwner??bindings?.captureOwner)?.call(bindings);
    const check=()=>{
      assertProfile();
      if(typeof owner?.assertCurrent!=='function'||typeof mounted.get(serviceName)?.[method]!=='function')fail('GENERATION_BOOTSTRAP_SERVICE_CHANGED');
      owner.assertCurrent();
    };
    check();return {get service(){check();return mounted.get(serviceName);},owner,check};
  }
  const durableHost = Object.freeze({
    assertProfile,
    async captureQueuePolicy(scope, control) {
      const captured = captureService('videoSettings', 'captureGenerationQueuePolicy');
      const current = () => {
        captured.check(); control?.signal?.throwIfAborted();
        if (scope?.ownerKey !== canonicalDigest(captured.owner.accountOwner) ||
            typeof scope?.assertCurrent !== 'function' || typeof control?.assertCurrent !== 'function') fail('MEMBER_CHANGED');
        for (const fn of [scope.assertCurrent, control.assertCurrent]) {
          const result = fn();
          if (result !== undefined) { if (result?.then) Promise.resolve(result).catch(() => {}); fail('MEMBER_CHANGED'); }
        }
      };
      current();
      const policy = await captured.service.captureGenerationQueuePolicy(scope, { signal: control.signal, assertCurrent: current });
      current();
      if (!Number.isSafeInteger(policy?.configured) || policy.configured < 1 ||
          policy.verifiedLimit !== null || typeof policy.check !== 'function' ||
          typeof policy.assertCurrent !== 'function') fail('GENERATION_BOOTSTRAP_SERVICE_CHANGED');
      const check = () => { current(); policy.check(); current(); };
      check();
      return Object.freeze({ configured: policy.configured, verifiedLimit: null, check,
        async assertCurrent() { check(); await policy.assertCurrent(); check(); } });
    },
    async notify(event, scope) {
      const captured = captureService('videoWorks', 'observeGenerationProgress');
      const check = () => {
        captured.check();
        if (scope?.ownerKey !== canonicalDigest(captured.owner.accountOwner) ||
            typeof scope?.assertCurrent !== 'function') fail('MEMBER_CHANGED');
        const result = scope.assertCurrent();
        if (result !== undefined) { if (result?.then) Promise.resolve(result).catch(() => {}); fail('MEMBER_CHANGED'); }
      };
      check();
      await captured.service.observeGenerationProgress(event, { ...scope, assertCurrent: check });
      check();
    }
  });
  const builtin = Object.freeze({ name, inject, async apply(ctx, config) {
    if (used || closed) fail('GENERATION_BOOTSTRAP_ALREADY_SELECTED');
    used = true; mounted = ctx; assertProfile();
    await applyWithGenerationEntry(ctx, config, durableHost);
    assertProfile(); ready = true;
  } });
  builtins[key] = builtin;
  return Object.freeze({
    assertReady() { assertProfile(); if (!ready) fail('GENERATION_BOOTSTRAP_NOT_READY'); },
    close() { closed = true; if (builtins[key] === builtin) delete builtins[key]; }
  });
}

