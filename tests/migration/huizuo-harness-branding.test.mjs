// Visible application branding: "Huizuo Harness" replaces the upstream application name and its bare shorthand in
// human-facing copy; product, provider, model, command and technical identities stay.
// Run from the repository root: node --experimental-strip-types --no-warnings --test tests/migration/huizuo-harness-branding.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const OLD = 'DeepSeek ' + 'Harness', NEW = 'Huizuo Harness';
const code = text => text.split('\n').filter(line => !/^\s*(\*|\/\/|\/\*)/u.test(line)).join('\n');
const installer = readdirSync(new URL('apps/desktop/installer/locales/', root)).filter(name => name.endsWith('.json')).map(name => 'apps/desktop/installer/locales/' + name);
const phrase = ['apps/desktop/src/locale.ts', 'packages/client/ui-settings-account/src/client/locales.ts',
  'packages/client/ui-settings-account/src/client/locales/onboarding.ts', 'packages/client/ui-plugin-manager/src/client/locales.ts',
  'packages/client/ui-sidebar-documentpreview/src/client/office/locales.ts', 'apps/web/public/manifest.webmanifest',
  'apps/desktop/src/product-release.ts', 'apps/desktop/src/main.ts', 'packages/llm/llm-deepseek/src/listed-catalog.ts', 'packages/llm/llm-deepseek/src/listing.ts',
  'packages/core/system-prompt/src/index.ts', 'apps/cli/src/args.ts', 'apps/cli/src/plugin.ts', 'apps/cli/tests/expected/launcher-help.txt',
  'packages/bundle/web-app/src/startup.ts', 'packages/bundle/web-app/src/index.ts', 'packages/bundle/sdk-app/src/index.ts', 'scripts/client-build-environment.ts',
  'packages/sdk/client/src/api.ts', 'packages/sdk/client/src/client.ts', 'packages/sdk/server/src/server.ts',
  'packages/experimental/inspector/src/worker/bridge/endpoint.ts', 'packages/subagent/subagent-codex/src/wire.ts',
  'packages/context/harness-dev-context/src/index.ts', ...installer];
const shorthand = ['packages/client/ui-plugin-manager/src/client/locales.ts', 'packages/client/ui-plugin-market/src/client/locales.ts',
  'packages/client/ui-agent-preset/src/client/locales.ts', 'packages/client/ui-agent-preset/src/client/guide-locales.ts'];
const standalone = /(?<![A-Za-z0-9_.\-\/])DSH(?![A-Za-z0-9_])/u;

test('no visible string keeps the upstream application name; the new name is spelled exactly', () => {
  assert.equal(installer.length, 8);
  for (const path of phrase) {
    // The developer context keeps two frozen matchers for paragraphs that earlier releases logged; see the last test.
    const text = path === 'packages/context/harness-dev-context/src/index.ts' ? code(read(path).replace(/const LEGACY_SOURCE = \{[\s\S]*?jscpd:ignore-end/u, '')) : code(read(path));
    assert.equal(text.includes(OLD), false, path);
    assert.ok(text.includes(NEW), path);
    assert.equal(/Huizuo harness|HuiZuo Harness|Huizuo {2,}Harness|HuizuoHarness|Huizuo Huizuo/u.test(text), false, path);
  }
  for (const path of installer) {
    const strings = JSON.stringify(JSON.parse(read(path)));
    for (const key of ['INSTALLER_LAUNCH_FAILED', 'INSTALLER_RUNNING', 'INSTALLER_PATH_OWNERSHIP']) assert.match(strings, new RegExp(`"${key}":"[^"]*${NEW}`, 'u'), path + ' ' + key);
  }
});

test('bare shorthand for the application is replaced where it is human-facing, by key', () => {
  for (const path of shorthand) assert.equal(standalone.test(code(read(path))), false, path);
  const shell = read('apps/desktop/src/locale.ts').split('\n');
  const busy = shell.filter(line => /^\s*startupAddressInUse:/u.test(line)), welcome = shell.filter(line => /^\s*welcomeKeyDescription:/u.test(line));
  assert.equal(busy.length, 8); assert.equal(welcome.length, 8);
  for (const line of busy) { assert.equal(standalone.test(line), false, line); assert.ok(line.includes(NEW), line); assert.match(line, /dsh/u, 'the dsh web command stays'); }
  for (const line of welcome) { assert.equal(/(?<!Huizuo )Harness/u.test(line), false, line); assert.match(line, /DeepSeek/u, 'the model provider stays'); }
  for (const path of ['packages/client/ui-model-selection/src/client/locales.ts', 'packages/client/ui-conversation/src/client/locales.ts']) {
    const inUse = read(path).split('\n').filter(line => line.includes("'error.sessionInUse'"));
    assert.ok(inUse.length >= 7, path);
    for (const line of inUse) { assert.equal(standalone.test(line), false, line); assert.ok(line.includes(NEW), line); assert.match(line, /dsh/u); }
  }
});

test('web manifest names the app in name and short_name', () => {
  const manifest = JSON.parse(read('apps/web/public/manifest.webmanifest'));
  assert.deepEqual([manifest.name, manifest.short_name], [NEW, NEW]);
});

test('window title: the official client profile embeds the new name; an explicit DSH_CLIENT_TITLE is not kept by that profile', async () => {
  const build = await import(new URL('scripts/client-build-environment.ts', root));
  const base = { DSH_CLIENT_COMMIT_HASH: 'abcdef1', DSH_CLIENT_VERSION: '0.2.2.1.107' };
  assert.equal(build.resolveClientBuildEnvironment(base, 'official').DSH_CLIENT_TITLE, NEW);
  assert.equal(build.resolveClientBuildEnvironment({ ...base, DSH_CLIENT_TITLE: OLD }, 'official').DSH_CLIENT_TITLE, NEW);
  assert.equal(Object.hasOwn(build.resolveClientBuildEnvironment(base, 'local'), 'DSH_CLIENT_TITLE'), false);
  // Without a profile the inherited value is embedded as given: a driver exporting the old title still wins there.
  assert.equal(build.resolveClientBuildEnvironment({ ...base, DSH_CLIENT_TITLE: OLD }).DSH_CLIENT_TITLE, OLD);
  // HUIZUO_PRODUCT_NAME reaches a profile-less repository build and the expected official record, with the product name.
  const product = { DSH_CLIENT_COMMIT_HASH: 'abcdef1234567', HUIZUO_PRODUCT_NAME: '汇作AI', HUIZUO_PRODUCT_CONFIG: 'x', HUIZUO_DISPLAY_VERSION: '0.2.2.1.107' };
  assert.equal(build.officialClientBuildEnvironment('/unused', product).DSH_CLIENT_TITLE, '汇作AI');
  // The renderer and the cold-start document read that one value; the conversation title itself is passed through.
  assert.match(read('packages/client/ui-layout/src/client/AppFrame.tsx'), /const productTitle = process\.env\.DSH_CLIENT_TITLE \?\? t\('brand\.localBuild'\)/u);
  assert.match(read('packages/client/ui-layout/src/client/DocumentTitle.tsx'), /document\.title = title === undefined \? productTitle : `\$\{title\} — \$\{productTitle\}`/u);
  assert.match(read('apps/web/vite.config.ts'), /process\.env\.DSH_CLIENT_TITLE \?\? DEFAULT_CLIENT_TITLE/u);
});

test('About keeps the Chinese product name when a product release is present', () => {
  const source = read('apps/desktop/src/product-release.ts');
  const at = source.indexOf('const productName = release?.productName');
  const about = new Function('messages', 'release', source.slice(at, source.indexOf('\n}\n', at)));
  const upstream = { aboutMenu: 'About Huizuo Harness', aboutProduct: NEW, other: 'kept' };
  assert.deepEqual(about(upstream, { productName: '汇作AI' }), { aboutMenu: 'About 汇作AI', aboutProduct: '汇作AI', other: 'kept' });
  assert.deepEqual(about(upstream, undefined), upstream);
  assert.deepEqual(about({ aboutMenu: '关于汇作AI', aboutProduct: '汇作AI' }, { productName: '汇作AI' }), { aboutMenu: '关于汇作AI', aboutProduct: '汇作AI' });
});

test('product, provider, model, command and technical identities are unchanged', () => {
  assert.ok(read('apps/desktop/src/product-release.ts').includes("value.productName !== '汇作AI'"));
  assert.ok(read('packages/llm/llm-deepseek/src/listed-catalog.ts').includes('`DeepSeek model "${model}" requires Huizuo Harness'));
  assert.match(read('scripts/client-build-environment.ts'), /const CLIENT_BUILD_ENV_PREFIX = 'DSH_CLIENT_'/u);
  assert.match(read('apps/cli/src/args.ts'), /dsh: boot a Huizuo Harness profile/u);
  assert.match(read('packages/subagent/subagent-codex/src/wire.ts'), /name: 'deepseek-harness',\n\s*title: 'Huizuo Harness',/u);
  assert.match(read('packages/bundle/web-app/src/index.ts'), /\[DSH_WEB_URL\]: \{ description: 'Advertised URL of the Huizuo Harness Web GUI/u);
  assert.match(read('packages/context/harness-dev-context/src/index.ts'), /Current Huizuo Harness Web GUI URL: /u);
  assert.match(read('apps/web/tests/smoke-real.e2e.ts'), /Current Huizuo Harness Web GUI URL: /u);
});

test('developer context: current text is renamed, the frozen matchers for earlier logged paragraphs are byte-identical', () => {
  const source = read('packages/context/harness-dev-context/src/index.ts');
  const legacy = /const LEGACY_SOURCE = \{[\s\S]*?jscpd:ignore-end/u.exec(source)[0];
  assert.ok(legacy.includes("prefix: 'The " + OLD + " implementation checkout is at ',"));
  assert.ok(legacy.includes("+ 'Use this checkout only to inspect or extend DSH itself.',"));
  assert.ok(legacy.includes("prefix: 'You are interacting with the user through the " + OLD + " Web GUI at ',"));
  assert.equal(legacy.includes(NEW), false);
  const current = source.replace(legacy, '');
  assert.match(current, /\+ 'Use this checkout only to inspect or extend Huizuo Harness itself\.'/u);
  assert.match(current, /const WEB_SURFACE_PROMPT = `You are interacting with the user through the Huizuo Harness Web GUI whose URL/u);
  // The unchanged spec inputs are the historical paragraphs; its expectations of current output carry the new name.
  const spec = read('packages/context/harness-dev-context/tests/harness-dev-context.spec.ts');
  assert.match(spec, /const LEGACY_SOURCE = 'The DeepSeek\sHarness implementation checkout is at \/old\/checkout\//u);
  assert.match(spec, /const LEGACY_WEB = 'You are interacting with the user through the DeepSeek\sHarness Web GUI at http:/u);
  assert.match(spec, /'Current Huizuo Harness Web GUI URL: "http:\/\/127\.0\.0\.1:4567"\.'/u);
});
