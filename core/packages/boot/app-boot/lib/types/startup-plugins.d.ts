/** Startup-only observations of configured plugin imports, separate from display metadata. */
import type { Entry, EntryTree } from '@deepseek-ai/cordis-plugin-loader';
import { type PluginPackages } from './profile-resolution/service.ts';
/** Activation states captured by the existing startup audit without re-evaluating expressions. */
export type StartupPluginActivation = 'disabled' | 'active' | 'pending' | 'failed';
/** Observations live only until the initial Loader tree settles; subsequent HMR is not captured. */
export declare class StartupPluginTrace {
    private readonly imports;
    private readonly pending;
    private readonly stop;
    private readonly files;
    private closed;
    constructor(packages: PluginPackages | undefined);
    /**
     * Observe a real Include import without changing its value or rejection.
     * @param tree - the importing Include tree.
     * @param name - its configured plugin name.
     * @param specifier - exact specifier supplied to Node.
     * @param parentURL - exact parent supplied to Node, if the native Loader is available.
     * @param run - original Include import operation.
     * @returns the original imported module.
     */
    import(tree: EntryTree, name: string, specifier: string, parentURL: string | undefined, run: () => unknown): Promise<unknown>;
    private file;
    /**
     * Write configured-entry observations after Loader settlement, including failed and disabled entries.
     * @param entries - activation results from the existing audit, retaining full nested ids.
     * @param write - existing process diagnostic output sink.
     * @returns complete when every write returned; unavailable after a sink failure, without retrying that sink.
     */
    report(entries: ReadonlyMap<Entry, StartupPluginActivation>, write: (line: string) => void): 'complete' | 'unavailable';
    /** End observation even when preparation or boot fails before the startup audit. */
    close(): void;
}
//# sourceMappingURL=startup-plugins.d.ts.map