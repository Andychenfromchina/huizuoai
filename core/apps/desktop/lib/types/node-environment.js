/** Child runtime environment, with private shell launchers scoped to the bundled Node. */
import { delimiter } from 'node:path';
/**
 * Remove code-injection environment and select the bundled shell launcher used by package scripts.
 * @param executable - Trusted bundled Node, or Electron executable for the upstream development launcher.
 * @param bin - Directory containing the node shell launcher.
 * @param environment - Caller environment; unrelated plugin values are preserved.
 * @returns Environment for a Node-mode child process.
 */
export function desktopNodeEnvironment(executable, bin, environment) {
    const child = { ...environment };
    for (const name of Object.keys(child)) {
        if (['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH'].includes(name) || name.startsWith('DYLD_'))
            delete child[name];
    }
    return {
        ...child,
        ELECTRON_RUN_AS_NODE: '1',
        ...(bin === undefined ? {} : { DSH_DESKTOP_NODE_EXECUTABLE: executable, PATH: `${bin}${delimiter}${environment.PATH ?? ''}` }),
    };
}
//# sourceMappingURL=node-environment.js.map