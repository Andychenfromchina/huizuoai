#!/usr/bin/env node
/**
 * Command-line entry for dsh.
 * @module @deepseek-ai/dsh/bin
 */
import type { PrepareHost } from './profile-boot.ts';
/**
 * Run the public dsh command-line interface.
 * @param options - trusted application Host setup, applied only to profile mode.
 * @returns a promise that settles when the selected command mode finishes.
 */
export declare function runCli(options?: {
    prepareHost?: PrepareHost;
}): Promise<void>;
//# sourceMappingURL=bin.d.ts.map