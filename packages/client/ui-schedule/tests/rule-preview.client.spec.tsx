// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ScheduleCatalogEntry, ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { newTaskDraft, taskDraft, TaskEditorFields } from '../src/client/TaskEditorFields.tsx'
import { en } from '../src/client/task-manager-locales.ts'
import { pinSystemZone } from './zone-fixture.ts'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

it.each([
  ['Asia/Shanghai', '11', '19:00', '18:00'],
  ['Asia/Ho_Chi_Minh', '12', '20:00', '19:00'],
])('shows the next three saved-rule occurrences without confirmation in %s', (timeZone, hour, beijing, local) => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-12-01T00:00:00Z'))
  pinSystemZone('Asia/Ho_Chi_Minh')
  const draft = { ...newTaskDraft(), frequency: 'daily' as const, start: '2026-12-01T19:00:00',
    dailyTime: '19:00', timeZone }
  render(<TaskEditorFields draft={draft} onChange={vi.fn()} projects={{ items: [], defaultCwd: '' }}
    disabled={false} t={makeTranslate(en)} />)
  const preview = screen.getByRole('list', { name: 'Next occurrences' })
  expect(preview.textContent).toMatch(timeZone === 'Asia/Shanghai' ? /Asia\/Shanghai/u : /Asia\/(?:Ho_Chi_Minh|Saigon)/u)
  const rows = within(preview).getAllByRole('listitem')
  expect(rows.map(row => row.querySelector('time')?.dateTime)).toEqual([1, 2, 3].map(day =>
    '2026-12-0' + String(day) + 'T' + hour + ':00:00.000Z'))
  for (const row of rows) {
    expect(row.textContent).toContain('Asia/Shanghai')
    expect(row.textContent).toMatch(/Asia\/(?:Ho_Chi_Minh|Saigon)/u)
    expect(row.textContent).toContain(timeZone)
    expect(row.textContent).toContain('UTC+07:00')
    expect(row.textContent).toContain('UTC+08:00')
    expect(row.textContent).toContain(beijing)
    expect(row.textContent).toContain(local)
  }
})

it('previews an ended task again only after its timing changes', () => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-12-01T00:00:00Z'))
  const ended: ScheduleCatalogEntry = {
    kind: 'rrule', id: 'ended-rule' as ScheduleId, title: 'Ended', prompt: 'Review',
    rrule: 'DTSTART;TZID=UTC:20261202T090000\nRRULE:FREQ=DAILY;COUNT=1',
    status: 'ended', scheduledAt: '2026-12-02T09:00:00Z', target: { kind: 'new', create: {} },
    involvedSessionIds: [], createdAt: '2026-11-30T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z',
  }
  const draft = taskDraft(ended)
  const props = { original: ended, onChange: vi.fn(), projects: { items: [], defaultCwd: '' }, disabled: false, t: makeTranslate(en) }
  const { rerender } = render(<TaskEditorFields {...props} draft={draft} />)
  expect(screen.queryByRole('list', { name: 'Next occurrences' })).toBeNull()
  rerender(<TaskEditorFields {...props} draft={{ ...draft, title: 'Renamed' }} />)
  expect(screen.queryByRole('list', { name: 'Next occurrences' })).toBeNull()
  rerender(<TaskEditorFields {...props} draft={{ ...draft, start: '2026-12-03T09:00:00' }} />)
  const preview = screen.getByRole('list', { name: 'Next occurrences' })
  expect(preview.querySelector('time')?.dateTime).toBe('2026-12-03T09:00:00.000Z')
})
