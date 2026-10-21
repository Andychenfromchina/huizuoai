/** Read-only projection of the current Cordis Loader plugin entries. */

import type { Context, FiberState } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
// Type-only: the optional agent-preset roster resolved through `ctx.get`.
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-app-boot'
import type { McpConnectionStatus } from '@deepseek-ai/dsh-mcp-resources'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
// Typert-generated ./typert and ./remote artifacts import Zod at runtime.
import type {} from 'zod'
import type {
  AgentPresetPluginGroup,
  PluginEntryId,
  PluginFiberPhase,
  PluginInventoryEntry,
  PluginInventorySnapshot,
  McpInventorySnapshot,
  McpServerInventoryEntry,
} from './types.ts'

export type * from './types.ts'

/**
 * Brand an existing Loader-tree entry id at the owning boundary.
 * @param value - the entry id as the Loader tree spells it.
 * @returns the same id as the inventory's branded entry id.
 */
export function pluginEntryId(value: string): PluginEntryId {
  return value as PluginEntryId
}

/** Runtime mirror: FiberState is a cross-package const enum. */
const FIBER_STATE = {
  PENDING: 0 as FiberState.PENDING,
  LOADING: 1 as FiberState.LOADING,
  ACTIVE: 2 as FiberState.ACTIVE,
  FAILED: 3 as FiberState.FAILED,
  DISPOSED: 4 as FiberState.DISPOSED,
  UNLOADING: 5 as FiberState.UNLOADING,
} as const

/** Complete public projection of Cordis Fiber states. */
const FIBER_PHASE = {
  [FIBER_STATE.PENDING]: 'pending',
  [FIBER_STATE.LOADING]: 'loading',
  [FIBER_STATE.ACTIVE]: 'active',
  [FIBER_STATE.FAILED]: 'failed',
  [FIBER_STATE.DISPOSED]: null,
  [FIBER_STATE.UNLOADING]: 'unloading',
} as const satisfies Record<FiberState, PluginFiberPhase>

/** Remote-only service exposing the Loader's current non-group entry state. */
export class PluginInventoryGateway extends TypertRemoteService {
  static inject = ['loader']

  constructor(ctx: Context) {
    super(ctx, 'pluginInventory')
  }

  /**
   * Read the Loader directly on every call. Cordis's internal plugin/status
   * events already maintain Entry.fiber and Fiber.state, so a second cache
   * would only add another lifecycle truth to keep synchronized.
   *
   * When an agent-preset roster is composed, the snapshot also carries each
   * preset's composition rows, because those rows — not the Loader's own
   * entries — are where a deployment that mounts the roster runs its
   * model-facing plugins.
   * @returns Current non-group Loader entries in Loader order, with optional display metadata
   * and MCP observations, plus per-preset compositions when a roster is composed.
   */
  @Remote('list')
  async list(): Promise<PluginInventorySnapshot> {
    return readPluginInventory(this.ctx)
  }
}

export default PluginInventoryGateway

/** Retain only literal public connection identifiers; never evaluate configuration expressions. */
function mcpIdentifiers(config: unknown): Pick<McpServerInventoryEntry, 'serverName' | 'transport'> {
  const object = config !== null && typeof config === 'object' && !Array.isArray(config) ? config : undefined
  const name: unknown = object !== undefined && Object.hasOwn(object, 'serverName') ? Reflect.get(object, 'serverName') : undefined
  const transport: unknown = object !== undefined && Object.hasOwn(object, 'transport') ? Reflect.get(object, 'transport') : undefined
  return {
    serverName: typeof name === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(name) ? name : null,
    transport: transport === 'stdio' || transport === 'streamable-http' ? transport : null,
  }
}

/** Project the connection owner's public fields without carrying provider-added properties. */
function statusView(status: McpConnectionStatus | undefined): McpConnectionStatus | null {
  if (status === undefined) return null
  return {
    ownerId: status.ownerId,
    state: status.state,
    generation: status.generation,
    toolCount: status.toolCount,
    resourcesSupported: status.resourcesSupported,
    connectedAt: status.connectedAt,
    disconnectedAt: status.disconnectedAt,
    lastErrorCode: status.lastErrorCode,
    lastCall: status.lastCall === null ? null : {
      generation: status.lastCall.generation,
      outcome: status.lastCall.outcome,
      startedAt: status.lastCall.startedAt,
      completedAt: status.lastCall.completedAt,
      errorCode: status.lastCall.errorCode,
    },
  }
}

/** Read current Loader entries, exact-scope MCP observations, and optional preset compositions.
 * @param ctx Context with the Loader service.
 * @returns Current inventory with optional display metadata and no separate runtime cache.
 */
export async function readPluginInventory(ctx: Context): Promise<PluginInventorySnapshot> {
  const observedAt = Date.now()
  const entries: PluginInventoryEntry[] = []
  const servers: McpServerInventoryEntry[] = []
  const resources = ctx.get('mcpResources')
  const packages = ctx.get('pluginPackages')
  for (const entry of ctx.loader.entries()) {
    if (entry.options.group) continue
    const base = entry.parent.tree.ctx.baseUrl
    const meta = base === undefined ? undefined : packages?.metaOf(entry.options.name, base)
    const row: PluginInventoryEntry = {
      entryId: pluginEntryId(entry.id),
      moduleName: entry.options.name,
      enabled: !entry.disabled,
      fiberPhase: entry.fiber === undefined ? null : FIBER_PHASE[entry.fiber.state],
      ...meta === undefined ? {} : { meta },
    }
    entries.push(row)
    if (entry.options.name === '@deepseek-ai/dsh-mcp-client') {
      const identifiers = mcpIdentifiers(entry.options.config)
      // A pending or failed duplicate name must not borrow the active entry's provider.
      const status = row.enabled && row.fiberPhase === 'active' && entry.fiber !== undefined && identifiers.serverName !== null
        ? resources?.readStatus(identifiers.serverName, scopeOf(entry.fiber.ctx))
        : undefined
      servers.push({
        entryId: row.entryId, ...identifiers, enabled: row.enabled, fiberPhase: row.fiberPhase,
        status: statusView(status),
      })
    }
  }
  const mcp: McpInventorySnapshot = {
    supported: true, scope: 'host-loader', observedAt,
    resourceServiceAvailable: resources !== undefined, servers,
  }
  const presets = ctx.get('agentPresets')
  const management = ctx.get('pluginManager') === undefined ? {} : { managementAvailable: true }
  if (presets === undefined) return { entries, mcp, ...management }
  const agentPresets: AgentPresetPluginGroup[] = (await presets.compositionInventory()).map(
    composition => ({
      ...composition,
      rows: composition.rows.map(({ fiberState, ...row }) => {
        const meta = ctx.baseUrl === undefined ? undefined : packages?.metaOf(row.moduleName, ctx.baseUrl)
        return {
          ...row,
          fiberPhase: fiberState === undefined ? null : FIBER_PHASE[fiberState],
          ...meta === undefined ? {} : { meta },
        }
      }),
    }),
  )
  return { entries, agentPresets, mcp, ...management }
}
