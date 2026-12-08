import { expect, it } from 'vitest'
import { classicGeneration, validateGeneration } from '../src/editing.js'

const flash = 'doubao-seedance-2-5-flash-261115'
const standard = 'doubao-seedance-2-5-260628'

function plan(model: string, count: number) {
  return { ...classicGeneration(), provider: { configId: 'video', revision: 'v1', model }, count }
}

it('keeps Flash batch sizes when validating a saved generation plan', () => {
  for (const count of [1, 2, 8]) expect(validateGeneration(plan(flash, count))).toEqual(plan(flash, count))
  for (const count of [0, 1.5, 9]) expect(() => validateGeneration(plan(flash, count))).toThrow()
})

it('preserves single-output legacy and unbound generation plans', () => {
  expect(validateGeneration(classicGeneration())).toEqual(classicGeneration())
  expect(validateGeneration(plan(standard, 1))).toEqual(plan(standard, 1))
  expect(() => validateGeneration(plan(standard, 2))).toThrow()
  expect(() => validateGeneration({ ...classicGeneration(), count: 8 })).toThrow()
})
