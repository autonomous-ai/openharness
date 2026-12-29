import { expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { changeOf, lastOf } from './change.js'

const van = { agent: 'van', question: 'Blue or white for the van?', spoken: 'The van is drawn in two colours. Blue, or white?', options: ['Blue', 'White'], topic: 'Van colour', call: 0 } as unknown as Decision
const oak = { agent: 'shelf', question: 'Order the oak tonight?', spoken: 'The oak is in the shop. Order it tonight?', options: ['Yes, order it', 'No, wait for a price'], topic: 'Shelf order' } as unknown as Decision
const change = (heard: string, asked?: Decision, tongue: 'en' | 'vi' = 'en', decision: Decision | undefined = van) => changeOf(heard, { agents: ['van'], decision }, asked, () => 'Van', tongue)

it.each([undefined, oak])('another choice for the one they just answered, whatever is before them since', (asked) => {
  for (const words of ['no, I meant white', 'sorry, white', 'actually make it white', 'white', 'wait, not blue', 'no, the other one', 'No. White.']) expect(change(words, asked), words).toMatchObject({ agents: ['van'], words: 'White, instead of my last answer.', said: '[curious] Shall I tell Van: white instead?' })
  for (const words of ['cancel that', 'undo that', 'wait, I changed my mind', 'take that back', 'please cancel it']) expect(change(words, asked), words).toMatchObject({ said: '[curious] Shall I tell Van to wait with it?' })
  expect(change('à nhầm, white', asked, 'vi')?.said).toBe('[curious] Nhắn Van: white, thay cho câu trước nhé?')
  expect(change('đổi ý rồi', asked, 'vi')?.said).toBe('[curious] Nhắn Van khoan làm nhé?')
})

it('nothing of the kind', () => {
  for (const words of ['no', 'yes', 'order it', 'no, wait for a price', 'not tonight', 'no, tomorrow', 'blue', 'okay', 'thanks', 'what about white?', 'the oak is fine']) expect(change(words, oak), words).toBeUndefined()
  for (const words of ['yes', 'blue', 'never mind', 'thanks', 'that is all', 'what else', 'thôi', 'is it white?']) expect(change(words), words).toBeUndefined()
  expect(changeOf('cancel that', undefined, undefined, () => 'Van', 'en')).toBeUndefined()
  expect(changeOf('cancel that', { agents: [] }, undefined, () => 'Van', 'en')).toBeUndefined()
})

it('a halt is one only where nothing was asked since', () => {
  for (const words of ['wait, no', 'no wait', 'actually no', 'no']) expect([change(words)?.said, change(words, oak)], words).toEqual(['[curious] Shall I tell Van to wait with it?', undefined])
  // Of an order, and of more than one agent.
  expect(changeOf('cancel that', { agents: ['van', 'shelf'] }, undefined, () => 'Van', 'en')?.said).toBe('[curious] Shall I tell them to wait with it?')
})

it('of yes and no in one breath, the last', () => {
  for (const [words, last] of [['no wait yes', 'yes'], ['yes. wait. no.', 'no'], ['yes, no, yes', 'yes'], ['no I mean yes', 'yes'], ['ừ mà thôi', 'no'], ['yeah, actually no', 'no']]) expect(lastOf(words), words).toBe(last)
  for (const words of ['yes', 'no', 'yes yes', 'no no', 'no, keep it', 'yes but not tonight', 'wait']) expect(lastOf(words), words).toBeUndefined()
})
