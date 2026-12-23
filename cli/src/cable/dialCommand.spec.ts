import { describe, expect, it } from 'vitest'
import { saysYesInApp } from './dialCommand.js'

// #6063: a dial's yes to a command too long for it is the app's, picked or spoken; its No is the dial's.
describe('saysYesInApp', () => {
  const questions = [{ key: 'k', q: 'Allow: x…', options: ['Yes (in the app)', 'No'], multi: false }]
  it.each<[string, Record<string, string[]>, string[] | undefined, boolean]>([
    ['a picked yes', { k: ['Yes (in the app)'] }, undefined, true],
    ['spoken words', { k: [] }, ['k'], true],
    ['its No', { k: ['No'] }, undefined, false],
  ])('%s', (_, selections, freeTextKeys, refused) => {
    expect(saysYesInApp({ questions, selections, freeTextKeys })).toBe(refused)
  })
  it('spoken words to any other question are its own', () => {
    expect(saysYesInApp({ questions: [{ key: 'k', q: 'Which?', options: ['a', 'b'], multi: false }], selections: { k: [] }, freeTextKeys: ['k'] })).toBe(false)
  })
})
