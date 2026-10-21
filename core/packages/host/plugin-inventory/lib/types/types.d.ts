import type { Branded } from '@deepseek-ai/dsh-brand';
import type { PluginLocalizedMeta } from '@deepseek-ai/dsh-package-manifest';
import type { McpConnectionStatus } from '@deepseek-ai/dsh-mcp-resources/status';
/** Stable Loader-tree identity of one configured plugin entry. */
export type PluginEntryId = Branded<'PluginEntryId'>;
/** Lifecycle state of an entry's root Fiber, or null when it has no live root Fiber. */
export type PluginFiberPhase = 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null;
/** One non-group Loader entry exposed to trusted clients. */
export interface PluginInventoryEntry {
    readonly entryId: PluginEntryId;
    /** Exact module specifier imported by the Loader entry. */
    readonly moduleName: string;
    /** Local package display metadata, independent of whether the entry is enabled. */
    readonly meta?: PluginLocalizedMeta;
    /** Effective Loader enablement, including disabled ancestor groups. */
    readonly enabled: boolean;
    readonly fiberPhase: PluginFiberPhase;
}
/** Effective enablement of one preset composition row. */
export type PresetPluginEnablement = boolean | 'conditional';
/** One plugin row an agent preset's composition names. */
export interface AgentPresetPluginRow {
    /** Composition row id, or null when the row declares none. */
    readonly entryId: string | null;
    /** Module specifier the row names. */
    readonly moduleName: string;
    /** Local package display metadata, independent of whether the preset is mounted. */
    readonly meta?: PluginLocalizedMeta;
    /**
     * Effective enablement, including disabled ancestor groups. `'conditional'`
     * marks a `!!js` disabled expression on a composition no session has
     * mounted, which only a Loader context can decide.
     */
    readonly enabled: PresetPluginEnablement;
    /** The row's own `!!js` disabled expression, when it carries one. */
    readonly condition?: string;
    /** Root-fiber phase when the composition is live; null otherwise. */
    readonly fiberPhase: PluginFiberPhase;
}
/** One agent preset's identity and flattened composition in the inventory. */
export interface AgentPresetPluginGroup {
    /** Stable preset id. */
    readonly id: string;
    /** Display name the preset published; a reader falls back to the id. */
    readonly name?: string;
    /** Whether a session naming no preset composes this one. */
    readonly isDefault: boolean;
    /** Why this preset's composition cannot be read; absent when rows answer. */
    readonly broken?: string;
    /** Plugin rows in composition order; empty when the preset is broken. */
    readonly rows: readonly AgentPresetPluginRow[];
}
/** One official MCP client entry configured in the current Host Loader. */
export interface McpServerInventoryEntry {
    readonly entryId: PluginEntryId;
    /** Null when the raw configuration does not contain a valid literal name. */
    readonly serverName: string | null;
    /** Null when the raw configuration does not select a known literal transport. */
    readonly transport: 'stdio' | 'streamable-http' | null;
    readonly enabled: boolean;
    readonly fiberPhase: PluginFiberPhase;
    /** Null unless active with a status provider in this entry's exact scope. */
    readonly status: McpConnectionStatus | null;
}
/** Read-time MCP observations; an empty server list is an observed empty Host Loader. */
export interface McpInventorySnapshot {
    readonly supported: true;
    /** Uninstantiated agent-preset compositions are outside this enumeration. */
    readonly scope: 'host-loader';
    /** Epoch milliseconds when this inventory read began, not a configuration timestamp. */
    readonly observedAt: number;
    /** Service presence alone does not establish a connection to any server. */
    readonly resourceServiceAvailable: boolean;
    readonly servers: readonly McpServerInventoryEntry[];
}
/** Point-in-time inventory returned by the plugin inventory Remote. */
export interface PluginInventorySnapshot {
    /** Whether this Host exposes persistent current-profile management. */
    readonly managementAvailable?: boolean;
    readonly entries: readonly PluginInventoryEntry[];
    /** Absent on Hosts that do not provide MCP observations, rather than an empty list. */
    readonly mcp?: McpInventorySnapshot;
    /**
     * Per-preset compositions, present only when an agent-preset roster is
     * composed in this deployment.
     */
    readonly agentPresets?: readonly AgentPresetPluginGroup[];
}
//# sourceMappingURL=types.d.ts.map