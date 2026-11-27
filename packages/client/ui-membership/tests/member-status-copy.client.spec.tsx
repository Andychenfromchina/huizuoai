// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { MemberSurface } from '../src/client/MemberSurface.tsx'
import { emptyMemberReads } from '../src/client/member-reads.ts'
import { createMembershipViewStore, type MemberPage, type MemberSurfaceProps } from '../src/client/membership.ts'
import type { MembershipSessionView } from '../src/client/session-display.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

function openPage(page: MemberPage | 'switchAccount', restricted = false, requestedOwner = 'fixture') {
  const session: MembershipSessionView = {
    display: {
      schemaVersion: 1, revision: 1, status: 'authenticated', identity: { memberId: 'fixture', maskedPhone: '138****0000' },
      availableCny: null, passwordStorageStatus: restricted ? 'not_saved' : 'saved',
      account: { effectiveStatus: restricted ? 'manual_frozen' : 'active', canLogin: !restricted,
        canTopup: false, reservedCny: '0', accessCode: '', nextAction: '', topupReason: null },
    },
    usageRecoveryPending: false, observedIdentityChange: false, loginPending: false, cancelBusy: false,
    cancelStatus: null, busy: null, recovery: null, error: null, smsExpiresAt: null, logout: null,
  }
  const view = createMembershipViewStore().create()
  view.actions.open(page, requestedOwner)
  const props: Pick<MemberSurfaceProps, 'useMembership' | 'useMemberReads' | 'useStore' | 'actions' | 'memberActions' | 'readActions' | 'closePanel' | 't'> = {
    useMembership: select => select(session),
    useMemberReads: select => select(emptyMemberReads('idle')),
    useStore: select => select(view.getSnapshot()), actions: view.actions,
    memberActions: { recoverUsage: vi.fn(), checkConnection: vi.fn(), logout: vi.fn(), loginSaved: vi.fn() },
    readActions: {
      loadManualCredits: vi.fn(), enter: vi.fn(), loadLedger: vi.fn(), nextPage: vi.fn(), selectDetail: vi.fn(), closeDetail: vi.fn(),
      loadNotifications: vi.fn(), refreshTurn: vi.fn(), loadTurnRequest: vi.fn(), nextTurnPage: vi.fn(), closeTurn: vi.fn(),
    }, closePanel: vi.fn(), t: makeTranslate(zh),
  }
  return { ...render(<MemberSurface {...props as MemberSurfaceProps}/>), ...props }
}

it.each(['overview', 'ledger', 'topup', 'account', 'help'] as const)('%s omits routine account explanations and the manual controls', page => {
  openPage(page)
  for (const key of ['member.remember.saved', 'member.session.authenticated',
    'member.connection.hint', 'member.usageRecovery.hint'] as const) {
    expect(screen.queryByText(zh[key]), key).toBeNull()
  }
  // The overview retains the account card's own status badge.
  expect(screen.queryAllByText(zh['member.state.active'])).toHaveLength(page === 'overview' ? 1 : 0)
  for (const key of ['member.connection.check', 'member.usageRecovery.action', 'member.saved.switch', 'member.logout'] as const) {
    expect(screen.queryByRole('button', { name: zh[key] }), key).toBeNull()
  }
  expect(document.querySelector('input[autocomplete="username"]')).toBeNull()
})

it('opens the saved-login form only for the member who requested the switch', () => {
  const page = openPage('switchAccount')
  expect(page.container.querySelector('input[autocomplete="username"]')).toBeTruthy()
  page.unmount()
  expect(openPage('switchAccount', false, 'another-member').container.querySelector('input[autocomplete="username"]')).toBeNull()
})

it('still reports an unsaved password and a restricted account', () => {
  openPage('account', true)
  for (const key of ['member.remember.not_saved', 'member.state.manual_frozen', 'member.memberAccessRestricted'] as const) {
    expect(screen.getByText(zh[key])).toBeTruthy()
  }
})

it('opens manual credit history and enables a read-only refresh when payment is disabled', () => {
  const props = openPage('topup')
  expect(screen.getAllByText(zh['member.orderUnavailable'])).toHaveLength(1)
  const refresh = screen.getByRole('button', { name: '刷新入账记录' })
  fireEvent.click(refresh)
  expect(props.readActions.loadManualCredits).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: /去支付/ }).hasAttribute('disabled')).toBe(true)
})
