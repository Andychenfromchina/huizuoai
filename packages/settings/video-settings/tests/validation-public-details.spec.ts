import { expect, it } from 'vitest'
import { safeError } from '../src/validation.ts'

it('returns just the validated word-boundary ranges and literal public stage', () => {
  const details = {
    stage: 'selection',
    requestedRanges: [{ startSeconds: 0, endSeconds: 0.4, privatePath: '/masked/input' }],
    alignedRanges: [[0, 0.5]],
  }
  const project = (data: object) => safeError(Object.assign(new Error(), { code: 'EDIT_WORD_CROSSES_CUT', details: data })).details
  expect(project(details)).toEqual({
    stage: 'selection', requestedRanges: [{ startSeconds: 0, endSeconds: 0.4 }], alignedRanges: [[0, 0.5]],
  })
  expect(project({ ...details, stage: ['selection'], requestedRanges: [...details.requestedRanges, { startSeconds: -1, endSeconds: 2 }],
    alignedRanges: [[1, 1]] })).toBeUndefined()
})

it('keeps malformed plan rejection metadata out of public reason and field', () => {
  const error = Object.assign(new Error(), { code: 'DIALOGUE_PLAN_INVALID', dialogueRejection: true,
    dialogueReason: { privatePath: '/masked/input' }, field: ['/masked/input'] })
  const result = safeError(error)
  expect(result.field).toBe('selectionPlan.dialogue')
  expect(result.message).toContain('计划未通过共享校验')
  expect(JSON.stringify(result)).not.toContain('/masked/input')
})
