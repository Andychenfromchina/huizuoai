import { type ReactNode } from 'react';
import type { PluginInventorySnapshot } from '@deepseek-ai/dsh-api-remotes/client';
import type { PluginInventorySettingsTabProps } from './PluginInventorySettingsTab.tsx';
type McpInventory = NonNullable<PluginInventorySnapshot['mcp']>;
type Translate = PluginInventorySettingsTabProps['t'];
/** Read-only observations from one inventory response, never a connection probe. */
export declare function McpReadiness({ mcp, t, loading, failed, onRefresh }: {
    readonly mcp: McpInventory | undefined;
    readonly t: Translate;
    readonly loading: boolean;
    readonly failed: boolean;
    readonly onRefresh: () => void;
}): ReactNode;
export {};
//# sourceMappingURL=McpReadiness.d.ts.map