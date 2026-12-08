// @vitest-environment jsdom
/** Saved-account selection keeps its Host binding inside the shared menu material. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { MemberActions } from '../src/client/membership.ts'
import type { MembershipSessionView } from '../src/client/session-display.ts'
import { MemberLoginWorkspace } from '../src/client/MemberLogin.tsx'
import { SavedLoginFields, useSavedLoginDraft } from '../src/client/SavedLoginFields.tsx'
import { zh } from '../src/client/locales.ts'

const t = makeTranslate(zh)
const account = { id: 'saved-fixture', phone: '13800000000', lastUsedAt: '2026-11-11T00:00:00.000Z', needsPassword: false, current: true }
const session: MembershipSessionView = {
  usageRecoveryPending: false, observedIdentityChange: false,
  display: {
    schemaVersion: 1, revision: 1, status: 'signed_out', operationScope: 'saved-login-test', identity: null, availableCny: null,
    rememberedAccounts: [{ id: account.id, maskedPhone: '138****0000', lastUsedAt: account.lastUsedAt, needsPassword: false, current: true }],
  },
  loginPending: false, cancelBusy: false, cancelStatus: null, busy: null, recovery: null,
  error: null, smsExpiresAt: null, logout: null,
}

afterEach(cleanup)

function Fixture({ actions }: { actions: MemberActions }) {
  const draft = useSavedLoginDraft(session, actions)
  return <SavedLoginFields draft={draft} disabled={false} memberActions={actions} t={t} />
}

it('opens both guest access tabs and submits a saved login after returning from registration', async () => {
  const loginSaved = vi.fn<NonNullable<MemberActions['loginSaved']>>().mockResolvedValue(undefined)
  const actions: MemberActions = { getSavedLoginChoices: vi.fn(async () => [account]), loginSaved }
  render(<MemberLoginWorkspace memberActions={actions} useMembership={select => select(session)} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: '去登录' }))

  const loginTab = screen.getByRole('tab', { name: '登录', selected: true })
  fireEvent.keyDown(loginTab, { key: 'ArrowRight' })
  const registerTab = screen.getByRole('tab', { name: '注册', selected: true })
  expect(document.activeElement).toBe(registerTab)
  expect(screen.getByRole('tabpanel', { name: '注册' }).textContent).toContain(zh['member.entry.registrationUnavailable'])
  expect(screen.queryByRole('combobox')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: zh['member.entry.existingLogin'] }))
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: '登录', selected: true }))
  fireEvent.click(screen.getByRole('button', { name: '显示已保存账号' }))
  fireEvent.click(await screen.findByRole('option', { name: account.phone }))
  expect(screen.getByLabelText('密码').getAttribute('data-saved-credential-ready')).toBe('true')
  expect(screen.getByLabelText('密码')).toHaveProperty('value', '')
  expect(screen.queryByRole('checkbox', { name: '记住账号和密码' })).toBeNull()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '登录' }).disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: '我已阅读并同意' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登录' })) })
  expect(loginSaved).toHaveBeenCalledExactlyOnceWith(account.id, null, undefined)
})

it('selects a saved account through MenuSurface without exposing its credential', async () => {
  const actions: MemberActions = { getSavedLoginChoices: vi.fn(async () => [account]) }
  render(<Fixture actions={actions} />)
  await act(async () => { fireEvent.click(screen.getByRole('combobox')) })
  const option = (await screen.findByText(account.phone)).closest('[role="option"]')!
  expect(option).not.toBeNull()
  const material = option.closest('[data-menu-material="translucent"]')
  expect(material).not.toBeNull()
  expect(actions.getSavedLoginChoices).toHaveBeenCalledTimes(1)
  fireEvent.click(option)
  expect(screen.getByRole('combobox')).toHaveProperty('value', account.phone)
  expect(screen.getByLabelText('密码').getAttribute('data-saved-credential-ready')).toBe('true')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(screen.getByLabelText('密码')).toHaveProperty('value', '')
})

it('places saved-account read failures beside the fields and retries without clearing a manual draft', async () => {
  const read = vi.fn<NonNullable<MemberActions['getSavedLoginChoices']>>()
  read.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([account])
  render(<Fixture actions={{ getSavedLoginChoices: read }} />)
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'inert-draft' } })
  fireEvent.click(screen.getByRole('button', { name: '显示已保存账号' }))
  const notice = await screen.findByText(/已保存账号暂时无法读取/)
  expect(notice.closest('[data-menu-material]')).toBeNull()
  expect(screen.getByLabelText('密码')).toHaveProperty('value', 'inert-draft')
  fireEvent.click(screen.getByRole('button', { name: '重试读取' }))
  expect(await screen.findByRole('option', { name: account.phone })).toBeTruthy()
  expect(screen.getByLabelText('密码')).toHaveProperty('value', 'inert-draft')
  expect(read).toHaveBeenCalledTimes(2)
})
