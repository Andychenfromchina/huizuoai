/** Host-start observations contain hashes and layer locations, never configuration values. */
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
/**
 * Observe the executed Host entry and selected layer files once after boot.
 * @param entry - Process argv entry selected by the shell.
 * @param layers - Actual ordered bundle/profile/home/overlay paths supplied to the launcher.
 * @param startedAt - Start time retained by this process instance.
 * @returns Post-boot file observations, not an attestation of previously parsed configuration bytes.
 */
export function hostRuntimeIdentity(entry, layers, startedAt) {
    const observe = (path) => {
        try {
            const actualPath = realpathSync(path);
            const bytes = readFileSync(actualPath);
            return { path: actualPath, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
        }
        catch (error) {
            return { path, unavailable: error instanceof Error && 'code' in error ? String(error.code) : 'READ_FAILED' };
        }
    };
    return { schemaVersion: 1, kind: 'desktop/host-runtime', pid: process.pid, parentPid: process.ppid,
        configurationBinding: 'post-boot-file-observation', additionalRuntimeLayers: 'NOT_CAPTURED',
        startedAt, observedAt: new Date().toISOString(), entry: entry === undefined ? { unavailable: 'ENTRY_NOT_SPECIFIED' } : observe(entry),
        layers: layers.map((layer, order) => ({ kind: layer.kind, order, ...observe(layer.path) })),
    };
}
//# sourceMappingURL=runtime-identity.js.map