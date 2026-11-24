import type { Plugin } from '@deepseek-ai/cordis'
import type {
  MembershipClient,
  MembershipSession,
  MembershipNativeCallContext,
  MembershipProxyClient,
} from '@horizon/harness-membership'

/** Provider admission for one auxiliary search; the disposer revalidates its reservation. */
export interface MembershipSearchProviderAdmission {
  reserve(nativeContext: MembershipNativeCallContext, signal: AbortSignal): Promise<() => void>
}

/** Host-owned membership session and transports used by native web search. */
export interface MembershipWebSearchOptions {
  client: MembershipClient
  proxyClient?: MembershipProxyClient
  getSession: () => MembershipSession
  getSessionGeneration: () => number
  requirePlatformProxy?: boolean
  providerFetch?: typeof fetch
  providerAdmission?: MembershipSearchProviderAdmission
}

/** Register native web search with original-request authentication and usage settlement. */
export function createMembershipWebSearchPlugin(options: MembershipWebSearchOptions): Plugin
