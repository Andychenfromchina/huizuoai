/** Trusted pre-Include caller; the injected native producer owns identity. */
import { installDeepSeekBootEntry } from './model-settings-only.mjs';

export function createMembershipStartup(selection, createSessionOwner, { localAcceptanceMode, controlledAcceptance, apiFetch } = {}) {
  if (controlledAcceptance !== undefined) throw new Error('MEMBERSHIP_ONE_QUESTION_LATE_ACTIVATION_REQUIRED');
  if (localAcceptanceMode !== undefined && localAcceptanceMode !== 'strict-local') {
    throw new Error('MEMBERSHIP_LOCAL_ACCEPTANCE_MODE_INVALID');
  }
  const selected = { ...selection }, mode = selected.mode;
  if (mode === 'native' || mode === 'byok') return undefined;
  if (!['direct_key', 'platform_proxy'].includes(mode)) throw new Error('MEMBERSHIP_CALL_MODE_REQUIRED');
  if (typeof createSessionOwner !== 'function') throw new Error('MEMBERSHIP_SESSION_PRODUCER_NOT_WIRED');
  return async hostCtx => {
    const owner = await createSessionOwner(hostCtx, {
      platformBaseUrl: selected.platformBaseUrl, dshHome: selected.dshHome, callMode: mode,
      localAcceptanceMode, apiFetch,
    });
    let entry, released = false;
    try {
      if (!owner || typeof owner.getSession !== 'function' || typeof owner.dispose !== 'function') {
        throw new Error('MEMBERSHIP_SESSION_OWNER_INVALID');
      }
      if (typeof owner.getSessionGeneration !== 'function') throw new Error('MEMBERSHIP_SESSION_GENERATION_NOT_WIRED');
      if (typeof owner.captureBusinessSession !== 'function') throw new Error('MEMBERSHIP_BUSINESS_SESSION_NOT_WIRED');
      if (typeof owner.bindMembershipRequests !== 'function') throw new Error('MEMBERSHIP_REQUEST_READER_INVALID');
      if (typeof owner.bindUsageReceipts !== 'function') throw new Error('MEMBERSHIP_USAGE_RECEIPT_UNAVAILABLE');
      if (typeof owner.bindUsageRecovery !== 'function') throw new Error('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE');
      if (typeof owner.billingStateChanged !== 'function') throw new Error('MEMBERSHIP_BILLING_REFRESH_UNAVAILABLE');
      entry = installDeepSeekBootEntry(hostCtx, { ...selected,
        localAcceptanceMode, apiFetch,
        sessionOwner: owner,
        captureBusinessSession() { assertReady(); return owner.captureBusinessSession(); },
        getSession: () => owner.getSession(), getSessionGeneration: () => owner.getSessionGeneration(),
        onBillingStateChanged: event => owner.billingStateChanged(event),
      });
      await entry.ready;
      if (typeof entry.listMembershipRequests !== 'function') throw new Error('MEMBERSHIP_REQUEST_READER_INVALID');
      owner.bindMembershipRequests(entry.listMembershipRequests);
      owner.bindUsageReceipts({ read: entry.readUsageReceipt, replay: entry.replayFinalizedUsage });
      owner.bindUsageRecovery(entry.recoverUsage);
    } catch (error) {
      const failures = [error];
      try { entry?.close(); } catch (cleanupError) { failures.push(cleanupError); }
      try { await owner?.dispose?.(); } catch (cleanupError) { failures.push(cleanupError); }
      if (failures.length > 1) throw new AggregateError(failures, 'MEMBERSHIP_STARTUP_AND_CLEANUP_FAILED');
      throw error;
    }
    function assertReady() {
        entry.assertControlledReady(hostCtx);
        if (released || hostCtx.reflect._getImpl('membershipSession')?.value !== owner) {
          throw new Error('MEMBERSHIP_SESSION_OWNER_NOT_INSTALLED');
        }
        if (hostCtx.get('sessionPersistence')?.hasAdmissionPolicy !== true) {
          throw new Error('MEMBERSHIP_PERSISTENCE_POLICY_NOT_INSTALLED');
        }
        const gateway = hostCtx.get('typertGateway');
        if (gateway?.hasInvocationGuard !== true) throw new Error('MEMBERSHIP_INVOCATION_POLICY_NOT_INSTALLED');
        if (gateway?.hasRemoteEventGuard !== true) throw new Error('MEMBERSHIP_EVENT_POLICY_NOT_INSTALLED');
        if (hostCtx.get('web')?.hasSearchAdmission !== true) throw new Error('MEMBERSHIP_SEARCH_POLICY_NOT_INSTALLED');
    }
    return {
      assertReady,
      activateRootAcceptanceOnce: fixedIntent => entry.activateRootAcceptanceOnce(fixedIntent),
      async dispose() {
        if (released) return;
        released = true;
        const failures = [];
        try { entry.close(); } catch (error) { failures.push(error); }
        try { await owner.dispose(); } catch (error) { failures.push(error); }
        if (failures.length) throw new AggregateError(failures, 'MEMBERSHIP_STARTUP_CLEANUP_FAILED');
      },
    };
  };
}
