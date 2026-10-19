import { createHash, randomUUID } from 'node:crypto';
import { parseLockProof, assertLockProof, lockErrorCode } from './poststart-lock.js';
import { createScopeCollectors, ROLE_NAMES, scopeErrorCode } from './poststart-scopes.js';

export const POSTSTART_COMMANDS = Object.freeze([
  'baishang-poststart-main-scope',
  'baishang-poststart-child-scopes',
  'baishang-poststart-browser-tabs',
]);
const errors = new WeakMap();
const need = (ok, code) => {
  if (!ok) { const error = new Error(code); errors.set(error, code); throw error; }
};
const sha = text => createHash('sha256').update(text).digest('hex');
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function fixedConfig(value) {
  if (!exactKeys(value, ['enabled', 'transactionId', 'exactSessionId']) || value.enabled !== true) return;
  if (typeof value.transactionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{7,127}$/.test(value.transactionId)
    || typeof value.exactSessionId !== 'string'
    || !/^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.exactSessionId)) return;
  return Object.freeze({ ...value });
}

function tabObservation(result) {
  need(result?.isError === false && typeof result.value?.text === 'string', 'BROWSER_ROUNDTRIP_FAILED');
  const text = result.value.text;
  need(Buffer.byteLength(text) <= 1048576, 'BROWSER_RESPONSE_TOO_LARGE');
  let data;
  try { data = JSON.parse(text); } catch { need(false, 'BROWSER_RESPONSE_NOT_JSON'); }
  need(exactKeys(data, ['tabs']) && Array.isArray(data.tabs), 'BROWSER_RESPONSE_INVALID');
  const ids = new Set();
  for (const tab of data.tabs) {
    need(exactKeys(tab, ['tabId', 'windowId', 'index', 'active', 'controlled', 'title', 'url'])
      && [tab.tabId, tab.windowId, tab.index].every(x => Number.isSafeInteger(x) && x >= 0)
      && typeof tab.active === 'boolean' && typeof tab.controlled === 'boolean'
      && typeof tab.title === 'string' && typeof tab.url === 'string'
      && !ids.has(tab.tabId), 'BROWSER_TAB_ROW_INVALID');
    ids.add(tab.tabId);
  }
  // Existing extension can silently trim rows to maxChars. This proves a fixed
  // roundtrip, not exhaustive inventory or acceptance of the other 14 tools.
  return { status: 'ROUNDTRIP_OBSERVED', tool: 'browser_list_tabs',
    returnedTabCount: data.tabs.length, responseSha256: sha(text), inventoryCompleteness: 'UNVERIFIED',
    executionPath: 'OFFICIAL_TOOLS_EXECUTE', otherBrowserToolsAcceptance: 'NOT_RUN' };
}

/** Optional root-Host diagnostics. Bad/missing binding never blocks normal UI. */
export function applyPoststartCommands(ctx, input) {
  let active = true;
  try {
    const config = fixedConfig(input);
    if (!config || ctx.agent != null) return;
    let captured, startupSeen = false, invalidated = false, busy = false, lockBinding;
    const attempted = new Set();
    ctx.on('agent/session-start', ({ agent, source }) => {
      if (agent?.id !== config.exactSessionId) return;
      if (startupSeen) { invalidated = true; return; }
      startupSeen = true;
      if (source === 'startup' && ctx.get('agents').get(config.exactSessionId) === agent) captured = agent;
      else invalidated = true;
    });
    ctx.on('agent/disposed', ({ agent }) => {
      if (agent === captured) { invalidated = true; captured = undefined; }
    });
    ctx.effect(() => () => { active = false; captured = undefined; }, 'baishang poststart lifetime');

    function identity(inv, checkAbort = true) {
      need(active && !invalidated && captured && inv?.agent === captured
        && ctx.get('agents').get(config.exactSessionId) === captured, 'POSTSTART_FRESH_AGENT_REQUIRED');
      const header = captured.session?.header;
      need(captured.id === config.exactSessionId && captured.session?.id === config.exactSessionId
        && captured.ctx?.agent === captured && header?.id === config.exactSessionId
        && header.isSeeded === false && captured.session.inheritedEventCount === 0
        && header.origin === undefined && header.parentSession === undefined
        && (header.delegationDepth === undefined || header.delegationDepth === 0), 'POSTSTART_TOP_LEVEL_REQUIRED');
      if (checkAbort) need(inv.signal && typeof inv.signal.aborted === 'boolean' && !inv.signal.aborted, 'POSTSTART_ABORTED');
    }

    async function run(name, inv) {
      let ownsBusy = false, browserDispatched = false, compositionMayHaveStarted = false;
      try {
        // A foreign global-command caller cannot spend the exact session's
        // attempt. The exact captured caller still consumes malformed/aborted attempts.
        identity(inv, false);
        need(!attempted.has(name), 'POSTSTART_COMMAND_ALREADY_ATTEMPTED');
        attempted.add(name); // Even failed/aborted attempts cannot silently rearm.
        need(!busy, 'POSTSTART_COMMAND_BUSY');
        busy = ownsBusy = true;
        identity(inv);
        need(Array.isArray(inv.attachments) && inv.attachments.length === 0, 'POSTSTART_ATTACHMENTS_FORBIDDEN');
        const proof = parseLockProof(inv.rawInput, config);
        const fingerprint = sha(JSON.stringify(proof.lock));
        if (lockBinding) need(lockBinding.fingerprint === fingerprint
          && lockBinding.candidateSha256 === proof.candidateSha256, 'POSTSTART_LOCK_BINDING_CHANGED');
        function checkpoint() {
          identity(inv);
          assertLockProof(proof); // Actual fixed file CAS, NOT root closure/handle proof.
          identity(inv);
        }
        checkpoint();
        lockBinding ??= { fingerprint, candidateSha256: proof.candidateSha256 };
        // Optional RC1 helpers load only inside enabled diagnostics. A missing or
        // second module instance fails observation, never ordinary UI startup.
        const presetsRuntime = await import('@deepseek-ai/dsh-agent-presets');
        checkpoint();
        let runtime = presetsRuntime;
        if (name === POSTSTART_COMMANDS[1]) {
          const subagentRuntime = await import('@deepseek-ai/dsh-subagent');
          checkpoint();
          runtime = { ...presetsRuntime, ...subagentRuntime };
        }
        const collectors = createScopeCollectors({ enabled: true, ctx, runtime,
          candidateSha256: proof.candidateSha256, checkpoint, signal: inv.signal });
        const main = collectors.collectSessionScope(config.exactSessionId);
        need(main?.source === 'LIVE_HOST_SCOPED_SERVICES' && main.sessionId === config.exactSessionId
          && main.presetId === 'new-media' && main.mode === 'native'
          && Array.isArray(main.visibleNames) && Array.isArray(main.wireNames), 'POSTSTART_SCOPE_INCOMPLETE');
        let observation;
        if (name === POSTSTART_COMMANDS[0]) observation = main;
        else if (name === POSTSTART_COMMANDS[1]) {
          checkpoint();
          compositionMayHaveStarted = true;
          observation = await collectors.collectChildScopes(config.exactSessionId);
          checkpoint();
          need(Array.isArray(observation) && observation.length === ROLE_NAMES.length
            && new Set(observation.map(row => row.role)).size === ROLE_NAMES.length
            && observation.every(row => ROLE_NAMES.includes(row.role) && row.parentSessionId === config.exactSessionId
              && row.evidenceLevel === 'COMPOSITION_SCOPE_ONLY'), 'POSTSTART_CHILD_SCOPES_INCOMPLETE');
        } else {
          need(main.visibleNames.includes('browser_list_tabs') && main.wireNames.includes('browser_list_tabs'),
            'POSTSTART_BROWSER_TOOL_NOT_VISIBLE');
          const presets = ctx.get('agentPresets');
          const tools = presets.serviceFor(captured, 'tools') ?? captured.ctx.get('tools');
          need(typeof tools?.execute === 'function', 'POSTSTART_TOOLS_EXECUTE_REQUIRED');
          const callId = randomUUID();
          checkpoint();
          browserDispatched = true;
          const result = await tools.execute({ name: 'browser_list_tabs', arguments: {},
            agent: captured, signal: inv.signal, callId });
          checkpoint();
          observation = { ...tabObservation(result), callId };
        }
        checkpoint();
        const text = JSON.stringify({ schema: 'baishang-poststart-observation.v1',
          command: name, transactionId: config.transactionId, sessionId: config.exactSessionId,
          hostPid: process.pid, observedAt: new Date().toISOString(),
          candidateSha256: proof.candidateSha256, candidateShaMeaning: 'COORDINATOR_CORRELATION_ONLY_NOT_HOST_ADOPTION',
          lockEvidence: 'FILE_CAS_ONLY_NOT_SHARED_HANDLE', observation });
        need(Buffer.byteLength(text) <= 131072, 'POSTSTART_RESPONSE_TOO_LARGE');
        return { kind: 'success', text };
      } catch (error) {
        // Only module-owned codes: arbitrary uppercase upstream messages can
        // contain private data too, and command/done persists this result.
        const code = errors.get(error) ?? lockErrorCode(error) ?? scopeErrorCode(error)
          ?? 'POSTSTART_OBSERVATION_FAILED';
        return { kind: 'error', text: JSON.stringify({ schema: 'baishang-poststart-refusal.v1',
          command: name, code, browserDispatched, compositionMayHaveStarted,
          retry: 'DISABLED', observationAccepted: false }) };
      } finally { if (ownsBusy) busy = false; }
    }

    ctx.inject(['commands'], commandCtx => {
      const disposers = [];
      try {
        if (!active) return;
        for (const name of POSTSTART_COMMANDS) disposers.push(commandCtx.commands.register({
          name, description: '固定生产验收观测；仅本次新会话与持锁证明，不经过模型。',
          input: { hint: '总技术提供的严格 JSON lock-proof' }, recordInput: false,
          handler: inv => run(name, inv),
        }));
        commandCtx.effect(() => () => {
          active = false;
          for (const dispose of disposers.reverse()) dispose();
        }, 'baishang poststart commands');
      } catch {
        active = false;
        for (const dispose of disposers.reverse()) { try { dispose(); } catch { /* diagnostic only */ } }
      }
    });
  } catch {
    // Never propagate diagnostic setup/binding failures to normal Host startup.
    active = false;
  }
}
