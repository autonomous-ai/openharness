import { expect, it } from 'vitest'
import { isNo, isYes } from './heard.js'
import { yesOrNoIn } from './other.js'

it('the yes or no it begins with, or that stands by itself in it', () => {
  for (const words of ['yes, Docs can have it', 'sure, and tell Docs', 'yes please, like Docs']) expect(isYes(yesOrNoIn(words) ?? ''), words).toBe(true)
  for (const words of ['no, Docs is fine', 'nope, Docs has one']) expect(isNo(yesOrNoIn(words) ?? ''), words).toBe(true)
  expect(yesOrNoIn('Docs has it')).toBeUndefined()
})
