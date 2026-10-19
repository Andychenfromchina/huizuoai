import { createHash, randomUUID } from 'node:crypto';

// Coordinator supplies these PUBLIC exports from the same loaded, SHA-bound RC1
// modules as ctx: standingMountFor (agent-presets), childSessionMeta,
// applyChildComposition, resolveChildDepth, resolveChildAgentOptions (subagent).
// No imports from a second installation, HTTP/RPC, filesystem, or model driver.
export const ROLE_NAMES = Object.freeze([
  'research_agent', 'fact_check_agent', 'platform_copy_agent',
  'reference_analysis_agent', 'prompt_director_agent', 'av_qc_agent',
]);
const errors = new WeakMap();
export const scopeErrorCode = error => errors.get(error);
const need = (ok, code) => {
  if (!ok) { const error = new Error(code); errors.set(error, code); throw error; }
};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const unavailable = () => ({ status: 'UNVERIFIED', reason: 'SCOPE_COLLECTORS_DISABLED' });

/** No ctx/helper access at construction or while disabled. This is Host-only wiring. */
export function createScopeCollectors({ enabled = false, ctx, runtime, candidateSha256, checkpoint, signal } = {}) {
  let probeAttempted = false;
  function check() {
    need(!signal?.aborted, 'POSTSTART_ABORTED');
    checkpoint?.();
  }

  function live(id) {
    const agent = ctx.get('agents').get(id);
    need(agent && agent.id === id && agent.session?.id === id
      && agent.session.header.id === id && agent.ctx?.agent === agent, 'LIVE_AGENT_IDENTITY_MISMATCH');
    return agent;
  }

  function mounted(agent) {
    const presets = ctx.get('agentPresets');
    const mount = runtime.standingMountFor(agent.ctx);
    need(presets && mount && mount.fiber?.uid != null && mount.fiber?.state === 2
      && presets.composedPreset(agent.ctx) === 'new-media' && mount.presetId === 'new-media', 'LIVE_PRESET_REQUIRED');
    return { presets, mount };
  }

  function toolsFor(agent, presets) {
    const tools = presets.serviceFor(agent, 'tools') ?? agent.ctx.get('tools');
    need(tools && typeof tools.view === 'function' && typeof tools.wireSchemas === 'function'
      && typeof tools.modeFor === 'function', 'LIVE_TOOLS_REQUIRED');
    return tools;
  }

  function snapshot(agent) {
    // Equivalent scoped service lookup/view to captureSessionScope in acceptance
    // SHA 28b3210e0fc9b59a2625d8baca72458d0608f2dd643436b29056a52d609b3936.
    need(live(agent.id) === agent, 'AGENT_REPLACED');
    const { presets, mount } = mounted(agent);
    const tools = toolsFor(agent, presets), mode = tools.modeFor(agent);
    need(mode === 'native', 'NATIVE_SCOPE_REQUIRED');
    const visibleNames = [...tools.view(agent).visible.keys()].sort();
    const wireNames = tools.wireSchemas(agent).schemas.map(schema => schema.name).sort();
    need([...visibleNames, ...wireNames].every(name => typeof name === 'string')
      && new Set(wireNames).size === wireNames.length, 'TOOL_VIEW_INVALID');
    need(live(agent.id) === agent && runtime.standingMountFor(agent.ctx) === mount, 'SCOPE_CHANGED_DURING_CAPTURE');
    return { source: 'LIVE_HOST_SCOPED_SERVICES', hostPid: process.pid,
      observedAt: new Date().toISOString(), sessionId: agent.id, presetId: mount.presetId,
      mode, visibleNames, wireNames };
  }

  function collectSessionScope(sessionId) {
    if (enabled !== true) return unavailable();
    check();
    const observed = snapshot(live(sessionId));
    check();
    return observed;
  }

  // Only safe fields of already-loaded software config, never raw settings or
  // options.config/!!js. Hash persona, but do not put its text in the receipt.
  function policy(config) {
    need(config && ROLE_NAMES.includes(config.toolName) && config.provider === 'spawn'
      && config.maxDepth === 1 && config.enableRunInBackground === false
      && config.backgroundMode === 'one-shot' && config.modelSelectionSettings !== true,
    'ROLE_POLICY_NOT_FIXED_FOREGROUND');
    need(typeof config.persona === 'string' && config.toolFilter
      && Array.isArray(config.toolFilter.allow) && config.toolFilter.allow.every(x => typeof x === 'string')
      && new Set(config.toolFilter.allow).size === config.toolFilter.allow.length
      && (config.toolFilter.deny === undefined || (Array.isArray(config.toolFilter.deny)
        && config.toolFilter.deny.every(x => typeof x === 'string'))), 'ROLE_COMPOSITION_INVALID');
    let agentOptions;
    if (config.agentOptions !== undefined) {
      agentOptions = {};
      need(config.agentOptions && typeof config.agentOptions === 'object'
        && !Array.isArray(config.agentOptions), 'ROLE_AGENT_OPTIONS_INVALID');
      for (const key of Object.keys(config.agentOptions)) {
        need(['provider', 'model', 'reasoningEffort', 'maxTokens'].includes(key), 'ROLE_AGENT_OPTIONS_UNKNOWN');
        const value = config.agentOptions[key];
        if (value === undefined) continue;
        need(key === 'maxTokens' ? Number.isSafeInteger(value) && value > 0 : typeof value === 'string', 'ROLE_AGENT_OPTIONS_INVALID');
        agentOptions[key] = value;
      }
    }
    return { toolName: config.toolName, provider: config.provider, maxDepth: config.maxDepth,
      enableRunInBackground: config.enableRunInBackground, backgroundMode: config.backgroundMode,
      persona: config.persona, toolFilter: { allow: [...config.toolFilter.allow],
        ...(config.toolFilter.deny === undefined ? {} : { deny: [...config.toolFilter.deny] }) },
      ...(agentOptions === undefined ? {} : { agentOptions }) };
  }

  function noTurn(agent) {
    const boundary = ctx.get('sessionProjections')?.stateOf(agent.session, 'turnBoundary');
    need(agent.status === 'idle' && boundary?.lastTurn === 0
      && boundary.openTurnStartSeq === null && boundary.lastStepStartSeq === null
      && boundary.lastStepBoundary === null, 'COMPOSITION_PROBE_STARTED_WORK');
  }

  /**
   * Opt-in future Host operation: six fresh factory-created, unprompted scopes.
   * Reuses official creation/setup, not spawn.start/startInProcessRun/followup.
   * This creates session objects and emits startup hooks; it is NOT read-only,
   * NOT permission-policy equivalence, NOT a spawn/model invocation acceptance.
   * Coordinator owns authorization, startup-hook review, and durable run claim.
   */
  async function collectChildScopes(parentSessionId) {
    if (enabled !== true) return unavailable();
    need(!probeAttempted, 'COMPOSITION_PROBE_ALREADY_ATTEMPTED');
    probeAttempted = true; // No automatic retry after uncertain/partial creation.
    check();
    need(/^[0-9a-f]{64}$/.test(candidateSha256), 'CANDIDATE_BINDING_REQUIRED');
    for (const name of ['standingMountFor', 'childSessionMeta', 'applyChildComposition',
      'resolveChildDepth', 'resolveChildAgentOptions']) need(typeof runtime?.[name] === 'function', 'RC1_HELPER_REQUIRED');
    const parent = live(parentSessionId), { presets, mount } = mounted(parent);
    const parentTools = toolsFor(parent, presets);
    const entries = [...mount.tree.entries()].filter(entry => entry.options.name === '@deepseek-ai/dsh-tool-subagent');
    need(entries.length === ROLE_NAMES.length, 'SIX_LIVE_ROLE_ENTRIES_REQUIRED');
    const roles = entries.map(entry => {
      need(entry.fiber?.uid != null && entry.fiber.state === 2, 'ROLE_FIBER_NOT_ACTIVE');
      const value = policy(entry.fiber.config), definition = parentTools.get(value.toolName, parent);
      need(definition?.name === value.toolName, 'ROLE_TOOL_NOT_REGISTERED');
      return { entry, fiber: entry.fiber, config: entry.fiber.config, value,
        policySha256: hash(value), definition };
    });
    need(new Set(roles.map(role => role.value.toolName)).size === ROLE_NAMES.length, 'DUPLICATE_ROLE_ENTRY');
    function unchanged(role) {
      need(live(parentSessionId) === parent && runtime.standingMountFor(parent.ctx) === mount
        && mount.fiber.state === 2 && mount.fiber.uid != null
        && [...mount.tree.entries()].includes(role.entry) && role.entry.fiber === role.fiber
        && role.fiber.state === 2 && role.fiber.uid != null && role.fiber.config === role.config
        && hash(policy(role.config)) === role.policySha256
        && parentTools.get(role.value.toolName, parent) === role.definition, 'ROLE_COMPOSITION_CHANGED');
    }
    const observations = [];
    for (const role of roles) {
      check();
      unchanged(role);
      const depth = runtime.resolveChildDepth(parent, role.value.maxDepth);
      need(depth === 1, 'TOP_LEVEL_PARENT_REQUIRED');
      const id = randomUUID();
      need(ctx.get('agents').get(id) === undefined, 'CHILD_ID_ALREADY_PRESENT');
      let handle, setupAgent;
      try {
        handle = await parent.ctx.get('agents').create({
          sessionId: id, meta: runtime.childSessionMeta(parent, depth, false),
          ...(signal === undefined ? {} : { signal }),
          agentOptions: runtime.resolveChildAgentOptions(parent, role.value.agentOptions, depth),
          setup(childCtx) {
            check();
            unchanged(role);
            setupAgent = childCtx.agent;
            need(setupAgent?.id === id && setupAgent.ctx === childCtx, 'CHILD_SETUP_IDENTITY_MISMATCH');
            runtime.applyChildComposition(childCtx, parent, {
              persona: role.value.persona, toolFilter: role.value.toolFilter,
            });
          },
        });
        check();
        need(typeof handle?.dispose === 'function', 'CHILD_HANDLE_INVALID');
        const child = live(id), header = child.session.header;
        need(child === setupAgent && child === handle.agent && ctx.get('agents').isOwnedBy(id, parent)
          && header.parentSession === parentSessionId && header.origin === 'subagent'
          && header.delegationDepth === depth && header.isSeeded === false
          && runtime.standingMountFor(child.ctx) === mount, 'CHILD_OWNERSHIP_MISMATCH');
        unchanged(role); noTurn(child);
        const observed = snapshot(child);
        noTurn(child);
        observations.push({ ...observed, candidateSha256, role: role.value.toolName,
          candidateShaMeaning: 'COORDINATOR_CORRELATION_ONLY_NOT_HOST_ADOPTION',
          parentSessionId, evidenceLevel: 'COMPOSITION_SCOPE_ONLY',
          policySource: 'LIVE_STANDING_ENTRY_FIBER_CONFIG', policySha256: role.policySha256,
          entryId: role.entry.id, personaSha256: hash(role.value.persona),
          provider: role.value.provider, maxDepth: depth, toolFilter: role.value.toolFilter,
          modelPromptsIssuedByCollector: 0, spawnInvocationAcceptance: 'NOT_RUN',
          modelInvocationAcceptance: 'NOT_RUN', permissionPolicyAcceptance: 'NOT_RUN' });
      } finally {
        if (handle) {
          await handle.dispose();
          need(ctx.get('agents').get(id) === undefined, 'CHILD_DISPOSAL_NOT_CONFIRMED');
          check();
        }
      }
    }
    for (const role of roles) unchanged(role);
    check();
    return observations;
  }
  return { collectSessionScope, collectChildScopes };
}
