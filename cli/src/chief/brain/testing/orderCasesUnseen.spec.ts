/** The unseen orders are as many and as mixed as they say, and none is one that a reading was tried out on. What is red here names a number, and no order. */
import { expect, it } from 'vitest'
import { ORDER_CASES } from './orderCases.js'
import { UNSEEN_CASES } from './orderCasesUnseen.js'

const names = UNSEEN_CASES.map(({ agents }) => agents.map(({ name }) => name)), of = (means: 'one' | 'several' | 'nobody'): number => UNSEEN_CASES.filter((one) => (one.means === null ? 'nobody' : typeof one.means === 'string' ? 'one' : 'several') === means).length
const numbers = (is: (n: number) => boolean): number[] => UNSEEN_CASES.flatMap((_, n) => (is(n) ? [n] : []))

it('are ninety for one, ten for several and sixty for nobody, a third of them in Vietnamese', () => {
  expect([of('one'), of('several'), of('nobody')]).toEqual([90, 10, 60])
  expect(UNSEEN_CASES.filter(({ tongue }) => tongue === 'vi')).toHaveLength(53)
  expect(numbers((n) => (UNSEEN_CASES[n]!.kind === 'nobody') !== (UNSEEN_CASES[n]!.means === null) || (UNSEEN_CASES[n]!.kind === 'several') !== Array.isArray(UNSEEN_CASES[n]!.means))).toEqual([])
})
it('stand among as many agents as people have: more than sixty in two of the worlds', () => {
  const sizes = [...new Set(UNSEEN_CASES.map(({ agents }) => agents))].map((agents) => agents.length)
  expect([sizes.length, sizes.filter((n) => n >= 60 && n <= 90).length, sizes.every((n) => (n >= 8 && n <= 20) || (n >= 60 && n <= 90))]).toEqual([6, 2, true])
})
it('name only agents that are there, each once, and never one it is for as a wrong one', () => {
  expect(numbers((n) => new Set(names[n]).size !== names[n]!.length)).toEqual([])
  expect(numbers((n) => [UNSEEN_CASES[n]!.means ?? [], UNSEEN_CASES[n]!.wrong, UNSEEN_CASES[n]!.about ?? []].flat().some((name) => !names[n]!.includes(name)))).toEqual([])
  expect(numbers((n) => !UNSEEN_CASES[n]!.wrong.length || [UNSEEN_CASES[n]!.means ?? []].flat().some((name) => UNSEEN_CASES[n]!.wrong.includes(name)))).toEqual([])
})
it('have a talk of two to six lines before them or none, and tell whom Chief spoke of only where it did', () => {
  expect(numbers((n) => { const { length } = UNSEEN_CASES[n]!.talk; return length === 1 || length > 6 })).toEqual([])
  expect(numbers((n) => UNSEEN_CASES[n]!.about !== undefined && !UNSEEN_CASES[n]!.talk.some((line) => 'chief' in line))).toEqual([])
  expect(UNSEEN_CASES.filter(({ talk }) => talk.length).length).toBeGreaterThan(80)
})
it('are there once each, and none of them is among those that a reading was tried out on', () => {
  const said = UNSEEN_CASES.map((one) => one.said), seen = new Set(ORDER_CASES.map((one) => one.said))
  expect(numbers((n) => said.indexOf(said[n]!) !== n || seen.has(said[n]!))).toEqual([])
})
