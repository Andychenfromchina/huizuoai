// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { MemberAccount } from '../src/client/MemberAccount.tsx'
import { createMembershipViewStore, type MemberAccountProps, type MemberActions } from '../src/client/membership.ts'
import type { MembershipSessionView } from '../src/client/session-display.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)
const phone = '138****0000'
const t = makeTranslate(zh)
function setup(observedIdentityChange = false, { logout = vi.fn(async () => {}), withoutLogout = false, signedIn = true }: { logout?: NonNullable<MemberActions['logout']>; withoutLogout?: boolean; signedIn?: boolean } = {}) {
  const session: MembershipSessionView = {
    display: signedIn
      ? { schemaVersion: 1, revision: 1, status: 'authenticated', identity: { memberId: 'fixture', maskedPhone: phone }, availableCny: null }
      : { schemaVersion: 1, revision: 1, status: 'signed_out', identity: null, availableCny: null },
    usageRecoveryPending: false, observedIdentityChange, loginPending: false, cancelBusy: false,
    cancelStatus: null, busy: null, recovery: null, error: null, smsExpiresAt: null, logout: null,
  }
  const view = createMembershipViewStore().create()
  const openAccountSwitch = vi.fn((_expectedOwner: string) => true)
  view.actions.open('overview', signedIn ? 'fixture' : null)
  const props = { wide: true, renderNativeActions: () => null, memberActions: withoutLogout ? {} : { logout },
    useStore: selector => selector(view.getSnapshot()), actions: view.actions,
    useMembership: selector => selector(session), t, openAccountSwitch, openPanel: vi.fn(), openBusinessPanel: vi.fn(),
  } satisfies Pick<MemberAccountProps, 'wide' | 'renderNativeActions' | 'memberActions' | 'useStore' | 'actions' | 'useMembership' | 't' | 'openPanel' | 'openBusinessPanel' | 'openAccountSwitch'>
  render(<MemberAccount {...props as MemberAccountProps} />)
  const trigger = screen.getByRole('button', { name: t('member.accountMenu') })
  fireEvent.click(trigger)
  return { trigger, logout, openAccountSwitch, view }
}

it('offers switching only under the top masked phone row, without signing the member out', () => {
  const { logout, openAccountSwitch } = setup()
  const menu = within(screen.getByRole('group', { name: t('member.menuTitle') }))
  const phoneRow = menu.getByRole('button', { name: phone })
  expect(menu.getAllByRole('button')[0]).toBe(phoneRow)
  expect(phoneRow.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('menuitem', { name: t('member.saved.switch') })).toBeNull()
  vi.spyOn(phoneRow, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 320, 200, 40))
  fireEvent.click(phoneRow)
  expect(phoneRow.getAttribute('aria-expanded')).toBe('true')
  const flyout = screen.getByRole('menu', { name: phone })
  expect(menu.queryByRole('menu')).toBeNull()
  expect(flyout.style.left).toBe('224px')
  expect(flyout.style.top).toBe('320px')
  const switchAccount = within(flyout).getByRole('menuitem', { name: t('member.saved.switch') })
  expect(document.activeElement).toBe(switchAccount)
  fireEvent.pointerDown(switchAccount)
  for (const key of ['member.connection.check', 'member.usageRecovery.action'] as const) {
    expect(menu.queryByRole('button', { name: t(key) })).toBeNull()
  }
  // Owner's scope (2026-11-23): the popup keeps its own 退出登录 row; the hidden controls are the account page's
  // (member-status-copy.client.spec.tsx) and the two manual actions above. The flyout holds the switching action alone.
  expect(menu.getAllByRole('button').at(-1)).toBe(menu.getByRole('button', { name: t('member.logout') }))
  expect(within(flyout).getAllByRole('menuitem')).toEqual([switchAccount])
  expect(within(flyout).queryByText(t('member.logout'))).toBeNull()
  expect(openAccountSwitch).not.toHaveBeenCalled()
  fireEvent.click(switchAccount)
  expect(openAccountSwitch).toHaveBeenCalledExactlyOnceWith('fixture')
  expect(logout).not.toHaveBeenCalled()
  expect(screen.queryByRole('group', { name: t('member.menuTitle') })).toBeNull()
})

it('collapses the identity controls after dismissing and reopening the popup', () => {
  const { trigger, openAccountSwitch, logout } = setup()
  const phoneRow = screen.getByRole('button', { name: phone })
  fireEvent.keyDown(phoneRow, { key: 'ArrowRight' })
  const action = screen.getByRole('menuitem', { name: t('member.saved.switch') })
  fireEvent.keyDown(action, { key: 'Escape' })
  expect(document.activeElement).toBe(phoneRow)
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.keyDown(phoneRow, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  fireEvent.click(trigger)
  expect(screen.getByRole('button', { name: phone }).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('menuitem', { name: t('member.saved.switch') })).toBeNull()
  expect(openAccountSwitch).not.toHaveBeenCalled()
  expect(logout).not.toHaveBeenCalled()
})


it('keeps the switching action disabled during an unresolved identity change', () => {
  const { openAccountSwitch, logout } = setup(true)
  fireEvent.click(screen.getByRole('button', { name: phone }))
  const action = screen.getByRole('menuitem', { name: t('member.saved.switch') })
  expect(action.hasAttribute('disabled')).toBe(true)
  fireEvent.click(action)
  expect(openAccountSwitch).not.toHaveBeenCalled()
  expect(logout).not.toHaveBeenCalled()
})

it('keeps an edge-anchored flyout in the viewport and dismisses it on an outside pointer press', () => {
  const { trigger, openAccountSwitch, logout } = setup()
  const phoneRow = screen.getByRole('button', { name: phone })
  vi.spyOn(phoneRow, 'getBoundingClientRect').mockReturnValue(new DOMRect(window.innerWidth - 65, 200, 64, 30))
  const size = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(120)
  try {
    fireEvent.click(phoneRow)
    const flyout = screen.getByRole('menu', { name: phone })
    expect(flyout.style.left).toBe(`${window.innerWidth - 12 - 120}px`)
    expect(flyout.style.top).toBe('200px')
    fireEvent.pointerDown(document.body)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(openAccountSwitch).not.toHaveBeenCalled()
    expect(logout).not.toHaveBeenCalled()
  } finally { size.mockRestore() }
})

const mainMenu = () => within(screen.getByRole('group', { name: t('member.menuTitle') }))
const signOut = () => mainMenu().getByRole<HTMLButtonElement>('button', { name: t('member.logout') })

it('signs the current member out once from the last row of the main popup and closes the member view', async () => {
  const pending = Promise.withResolvers<undefined>()
  const logout = vi.fn(() => pending.promise)
  const { openAccountSwitch, view } = setup(false, { logout })
  const row = signOut()
  expect(row.type).toBe('button')
  expect(row.disabled).toBe(false)
  expect(row.tabIndex).toBe(0)
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.click(row)
  fireEvent.click(row)
  expect(logout).toHaveBeenCalledExactlyOnceWith('fixture')
  expect(signOut().disabled).toBe(true)
  expect(signOut().getAttribute('aria-busy')).toBe('true')
  expect(view.getSnapshot().page).toBe('overview')
  pending.resolve(undefined)
  await waitFor(() => {
    expect(screen.queryByRole('group', { name: t('member.menuTitle') })).toBeNull()
  })
  expect(view.getSnapshot()).toMatchObject({ page: null, owner: null })
  expect(logout).toHaveBeenCalledTimes(1)
  expect(openAccountSwitch).not.toHaveBeenCalled()
})

it('keeps the popup open with the failure notice when signing out fails, and allows another attempt', async () => {
  const logout = vi.fn<(expectedMemberId: string) => Promise<void>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  const { view } = setup(false, { logout })
  fireEvent.click(signOut())
  expect((await screen.findByRole('alert')).textContent).toBe(t('member.failed'))
  expect(signOut().disabled).toBe(false)
  expect(signOut().getAttribute('aria-busy')).toBe('false')
  expect(view.getSnapshot().page).toBe('overview')
  fireEvent.click(signOut())
  await waitFor(() => {
    expect(screen.queryByRole('group', { name: t('member.menuTitle') })).toBeNull()
  })
  expect(logout.mock.calls).toEqual([['fixture'], ['fixture']])
})

it('disables the row without a sign-out action and omits it without a signed-in member', () => {
  setup(false, { withoutLogout: true })
  expect(signOut().disabled).toBe(true)
  fireEvent.click(signOut())
  expect(screen.queryByRole('alert')).toBeNull()
  cleanup()
  const logout = vi.fn(async () => {})
  setup(false, { logout, signedIn: false })
  expect(mainMenu().queryByRole('button', { name: t('member.logout') })).toBeNull()
  expect(logout).not.toHaveBeenCalled()
})
