import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Read only deployment selection, never tokens or user-provided module paths. */
export function readMembershipSelection(resources, dshHome, workspaceRoot) {
  const release = JSON.parse(readFileSync(join(resources, 'release-info.json'), 'utf8'));
  const selected = release.membership;
  if (selected === undefined) return { mode: 'native' };
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) throw new Error('MEMBERSHIP_SELECTION_INVALID');
  const fields = Object.keys(selected).sort().join(',');
  if ((selected.mode === 'native' || selected.mode === 'byok') && fields === 'mode') return { mode: selected.mode };
  // Only the trusted release chooses a supported mapping; omission stays closed in the SDK.
  const hasAttributionVersion = Object.hasOwn(selected, 'messagesAttributionContractVersion');
  if (!['platform_proxy', 'direct_key'].includes(selected.mode)
    || fields !== (hasAttributionVersion ? 'messagesAttributionContractVersion,mode,platformBaseUrl' : 'mode,platformBaseUrl')
    || (hasAttributionVersion && (selected.mode !== 'direct_key' || typeof selected.messagesAttributionContractVersion !== 'string'
      || !selected.messagesAttributionContractVersion))) throw new Error('MEMBERSHIP_SELECTION_INVALID');
  const url = new URL(selected.platformBaseUrl);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('MEMBERSHIP_PLATFORM_ORIGIN_INVALID');
  // This application's direct membership contract has one fixed billing origin.
  // Provider traffic is bound separately by the adapter, never by release input.
  if (selected.mode === 'direct_key' && url.origin !== 'https://bot8.ssslemon.com') throw new Error('MEMBERSHIP_DIRECT_ORIGIN_INVALID');
  return { mode: selected.mode, platformBaseUrl: url.origin, dshHome, workspaceRoot,
    ...(hasAttributionVersion ? { messagesAttributionContractVersion: selected.messagesAttributionContractVersion } : {}),
  };
}
