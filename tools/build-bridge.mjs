import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// The bridge lives outside the core workspace. Bind its existing local packages
// explicitly; do not install another dependency tree or reuse stale lib outputs.
export const dependencyTargets = Object.freeze({
  "@deepseek-ai/cordis": "core/vendor/cordis",
  "@deepseek-ai/cordis-plugin-include": "core/vendor/include",
  "@deepseek-ai/cordis-plugin-loader": "core/vendor/loader",
  "@deepseek-ai/dsh-agent": "core/packages/core/agent",
  "@deepseek-ai/dsh-agent-loop": "core/packages/core/agent-loop",
  "@deepseek-ai/dsh-api-gateway": "core/packages/api/gateway",
  "@deepseek-ai/dsh-api-remotes": "core/packages/api/remotes",
  "@deepseek-ai/dsh-attachment": "core/packages/attachment/attachment",
  "@deepseek-ai/dsh-browser-use": "core/packages/browser-use/browser-use",
  "@deepseek-ai/dsh-client-connection": "core/packages/client/connection",
  "@deepseek-ai/dsh-client-locale": "core/packages/client/locale",
  "@deepseek-ai/dsh-client-ui-settings": "core/packages/client/ui-settings",
  "@deepseek-ai/dsh-client-ui-slots": "core/packages/client/ui-slots",
  "@deepseek-ai/dsh-home-paths": "core/packages/util/home-paths",
  "@deepseek-ai/dsh-host-webserver": "core/packages/host/webserver",
  "@deepseek-ai/dsh-invariants": "core/packages/runtime-diagnostics/invariants",
  "@deepseek-ai/dsh-llm": "core/packages/llm/llm",
  "@deepseek-ai/dsh-session": "core/packages/core/session",
  "@deepseek-ai/dsh-storage": "core/packages/storage/storage",
  "@deepseek-ai/dsh-storage-domain": "core/packages/storage/storage-domain",
  "@deepseek-ai/dsh-storage-json": "core/packages/storage/storage-json",
  "@deepseek-ai/dsh-system-prompt": "core/packages/core/system-prompt",
  "@deepseek-ai/dsh-tools": "core/packages/core/tools",
  "@deepseek-ai/dsh-user-questions": "core/packages/interaction/user-questions",
  "@deepseek-ai/dsh-workspace": "core/packages/workspace/workspace",
  "@deepseek-ai/schemastery": "core/vendor/schemastery",
  "@types/node": "core/node_modules/.pnpm/@types+node@22.20.0/node_modules/@types/node",
  "@types/ws": "core/node_modules/.pnpm/@types+ws@8.18.1/node_modules/@types/ws",
  "playwright-core": "core/node_modules/.pnpm/playwright-core@1.61.1/node_modules/playwright-core",
  "react": "core/node_modules/.pnpm/react@18.3.1/node_modules/react",
  "tsdown": "core/node_modules/.pnpm/tsdown@0.22.2_oxc-resolver@11.20.0_publint@0.3.21_tsx@4.22.4_typescript@6.0.3/node_modules/tsdown",
  "typescript": "core/node_modules/.pnpm/typescript@6.0.3/node_modules/typescript",
  "vitest": "core/node_modules/.pnpm/vitest@4.1.8_@opentelemetry+api@1.9.1_@types+node@22.20.0_@vitest+coverage-v8@4.1.8_hap_c353b8f649d25fdfb1de02f01ebaca2b/node_modules/vitest",
  "ws": "core/node_modules/.pnpm/ws@8.21.0/node_modules/ws"
});

function directoryOrAbsent(path) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw new Error(`Unexpected directory binding: ${path}`);
}

function checkOutputTree(path) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return;
  if (entry.isSymbolicLink()) throw new Error(`Unexpected generated output link: ${path}`);
  if (entry.isDirectory()) for (const name of readdirSync(path)) checkOutputTree(join(path, name));
  else if (!entry.isFile()) throw new Error(`Unexpected generated output: ${path}`);
}

export function buildBridge(root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), run = spawnSync) {
  root = realpathSync(root);
  const bridge = join(root, 'app/input/packages/dsh-bridge-browser');
  if (realpathSync(bridge) !== bridge) throw new Error('Unexpected bridge directory binding');
  const modules = join(bridge, 'node_modules');
  const core = realpathSync(join(root, 'core'));
  const links = Object.entries(dependencyTargets).map(([name, target]) => {
    const destination = join(root, target);
    if (!realpathSync(destination).startsWith(core + sep)) throw new Error(`Dependency escapes core: ${name}`);
    if (JSON.parse(readFileSync(join(destination, 'package.json'), 'utf8')).name !== name) throw new Error(`Wrong local dependency: ${name}`);
    const link = join(modules, name);
    const text = relative(dirname(link), destination);
    directoryOrAbsent(modules);
    directoryOrAbsent(dirname(link));
    const existing = lstatSync(link, { throwIfNoEntry: false });
    if (existing && (!existing.isSymbolicLink() || readlinkSync(link) !== text)) throw new Error(`Dependency link conflict: ${link}`);
    return { link, text, existing };
  });
  const output = join(bridge, 'lib');
  directoryOrAbsent(output);
  checkOutputTree(output);
  // Validate every binding and the entire owned output tree before any mutation.
  for (const { link, text, existing } of links) {
    if (!existing) { mkdirSync(dirname(link), { recursive: true }); symlinkSync(text, link, 'dir'); }
  }
  rmSync(output, { recursive: true, force: true });
  const steps = [
    [join(modules, 'typescript/bin/tsc'), '-b', '--pretty', 'false'],
    [join(modules, 'tsdown/dist/run.mjs')],
    ['-e', "require('node:fs').copyFileSync('src/client.js', 'lib/client.js')"],
  ];
  for (const args of steps) {
    const result = run(process.execPath, args, { cwd: bridge, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Object.assign(new Error(`Bridge build failed: ${args[0]} (${result.signal || result.status})`), { exitCode: result.status || 1 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { buildBridge(); } catch (error) { console.error(error.message); process.exitCode = error.exitCode || 1; }
}
