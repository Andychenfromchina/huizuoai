/** Child runtime environment, with private shell launchers scoped to the bundled Node. */
/**
 * Remove code-injection environment and select the bundled shell launcher used by package scripts.
 * @param executable - Trusted bundled Node, or Electron executable for the upstream development launcher.
 * @param bin - Directory containing the node shell launcher.
 * @param environment - Caller environment; unrelated plugin values are preserved.
 * @returns Environment for a Node-mode child process.
 */
export declare function desktopNodeEnvironment(executable: string, bin: string | undefined, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
//# sourceMappingURL=node-environment.d.ts.map