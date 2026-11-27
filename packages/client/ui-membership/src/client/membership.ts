import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
/** Safe presentation inputs only; no Host/session/token object crosses into React. */
import type { MembershipSessionDisplay, MembershipSessionView } from './session-display.ts'
import type { MembershipDisplay, MemberTurnQuery, MemberReadIdentity, SavedLoginChoice } from '../types.ts'
import type { SavedLoginChoiceRead } from './session-display.ts'
import type { MemberReads, MemberReadView } from './member-reads.ts'
import { defineStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export type MemberPage = 'overview' | 'ledger' | 'topup' | 'account' | 'help'
type MemberDestination = MemberPage | 'switchAccount'
export type MemberIdentity = { memberId: string; maskedPhone: string }
export type MemberDisplay = { identity: MemberIdentity | null; availableCny: string | null; account?: MembershipDisplay['account'] }
export type MemberActions = {
  getSavedLoginChoices?: (read?: SavedLoginChoiceRead) => Promise<SavedLoginChoice[]>
  /** User-triggered usage reporting; feedback is not settlement evidence. */
  recoverUsage?: MembershipSessionDisplay['recoverUsage']
  /** Strict read-only Host check, distinct from display read and identity refresh. */
  checkConnection?: Context['remote']['membership']['checkConnection']
  /** Read original operation evidence when referenced, otherwise the current display; never repeat a mutation. */
  recheck?: () => Promise<void>
  cancelLogin?: () => Promise<void>
  loginPassword?: (phone: string, password: string, expectedMemberId: string | null, acknowledgedLogoutScope?: string, rememberPassword?: boolean) => Promise<void>
  loginSaved?: (accountId: string, expectedMemberId: string | null, acknowledgedLogoutScope?: string) => Promise<void>
  forgetSavedAccount?: (accountId: string, expectedMemberId: string | null) => Promise<void>
  requestSms?: (phone: string, expectedMemberId: string | null) => Promise<void>
  login?: (phone: string, code: string, expectedMemberId: string | null) => Promise<void>
  refresh?: (expectedMemberId: string | null) => Promise<void>
  logout?: (expectedMemberId: string) => Promise<void>
}
/** Viewing state only. Authoritative identity and ledger data are not retained here. */
export function createMembershipViewStore() {
  return defineStore({
    init: () => ({ page: null as MemberDestination | null, eventId: null as string | null, owner: null as string | null }),
    actions: {
      open: (draft, page: MemberDestination, owner: string | null, eventId: string | null = null) => {
        draft.page = page; draft.owner = owner; draft.eventId = eventId
      },
      close: draft => { draft.page = null; draft.owner = null; draft.eventId = null },
    },
  })
}
export type MemberViewProps = PropsStore<ReturnType<typeof createMembershipViewStore>> & PropsLocale<'membership'>
/** Account entry callbacks supplied by the membership registration. */
export type MemberAccountInjected = {
  hooks: { membership: HostObservable<MembershipSessionView> }
  memberActions: MemberActions
  openPanel: (page: MemberPage) => boolean
  openAccountSwitch: (expectedOwner: string) => boolean
  openBusinessPanel: (id: 'video' | 'characters' | 'video-cards') => boolean
}
export type MemberAccountProps = PropsRuntime<'sidebar.account'>
  & MemberViewProps & InjectFace<MemberAccountInjected>
export type MemberFeeProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'membership'>
  & InjectFace<{ hooks: { membership: HostObservable<MembershipSessionView> }; openTurn: (query: MemberTurnQuery, identity: MemberReadIdentity) => void }>

export type MemberSurfaceProps = PropsRuntime<'main'> & MemberViewProps & InjectFace<{ hooks: { membership: HostObservable<MembershipSessionView> }; memberActions: MemberActions; closePanel: () => void }>
  & InjectFace<{ hooks: { memberReads: HostObservable<MemberReadView> }; readActions: Pick<MemberReads,'loadManualCredits'|'enter'|'loadLedger'|'nextPage'|'selectDetail'|'closeDetail'|'loadNotifications'|'refreshTurn'|'loadTurnRequest'|'nextTurnPage'|'closeTurn'> }>
