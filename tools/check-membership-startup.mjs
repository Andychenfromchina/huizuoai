/** Link the real entry modules without creating a Host, profile, session or request. */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const entry = resolve(process.argv[2] ?? '.');
const modules = [
  ['app/membership-runtime.mjs', ['createDesktopDeepSeekEntry']],
  ['app/membership-session.mjs', ['createNativeSessionOwner']],
  ['core/packages/dsh-horizon-membership-rc2/dist/index.js', ['createMembershipHost', 'createMembershipDeepSeekAdapter']],
];
for (const [path, exports] of modules) {
  const linked = await import(pathToFileURL(resolve(entry, path)).href);
  for (const name of exports) assert.equal(typeof linked[name], 'function', `${path}: ${name}`);
}
console.log(JSON.stringify({ entry, linked: modules.map(([path]) => path),
  status: 'MEMBERSHIP_MODULE_LINK_PASS', appStartupAccepted: false, businessAccepted: false }));
