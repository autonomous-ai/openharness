import { expect, it } from 'vitest'
import { isNo, isYes } from './heard.js'
import { holdsFor, yesOrNoIn } from './other.js'

it('a yes that something after it takes back does not hold for all they said', () => {
  const said = (words: string): [string, boolean] => { const word = yesOrNoIn(words)!; return [isYes(word) ? 'yes' : isNo(word) ? 'no' : word, holdsFor(words, word)] }
  for (const words of ['Yeah no, not needed, Docs has one', 'Yes, but it is not needed, Docs has one', 'Sure, Docs said it is fixed, so no', 'yes, but not on Friday, Docs is away']) expect(said(words), words).toEqual(['yes', false])
  for (const words of ['yes, Docs can have it', 'sure, and tell Docs', 'yes please, like Docs']) expect(said(words), words).toEqual(['yes', true])
  for (const words of ['no, Docs is fine', 'nope, Docs has one', 'no, we do not need it']) expect(said(words), words).toEqual(['no', true])
  expect(yesOrNoIn('Docs has it')).toBeUndefined()
})
