/** What the orders say of themselves holds: a case that asks for words nobody said, or for an agent that is not there, would only tell of itself. */
import { expect, it } from 'vitest'
import { ORDER_CASES } from './orderCases.js'

const of = (means: string | readonly string[] | null): readonly string[] => [means ?? []].flat()
const said = (is: (one: typeof ORDER_CASES[number]) => boolean): string[] => ORDER_CASES.filter(is).map((one) => one.said)

it('each names agents that are there, and never one that it is for as a wrong one', () => {
  expect(said(({ agents, means, wrong, gets = {} }) => [...of(means), ...wrong, ...Object.keys(gets)].some((name) => !agents.some((one) => one.name === name)))).toEqual([])
  expect(said(({ means, wrong }) => !wrong.length || of(means).some((name) => wrong.includes(name)))).toEqual([])
  expect(said(({ kind, means }) => (kind === 'several') !== Array.isArray(means) || (kind === 'nobody' && means !== null))).toEqual([])
})
it('each is there once', () => {
  const all = said(({ talk }) => !talk.length)
  expect(all.filter((one, n) => all.indexOf(one) !== n)).toEqual([])
})
it('what a message has to say, and what stands in none, was said', () => {
  const has = (text: string, words: string): boolean => words.split('|').some((one) => text.toLowerCase().includes(one))
  const all = ({ said: text, talk }: typeof ORDER_CASES[number]): string => [text, ...talk.map((line) => ('they' in line ? line.they : line.chief))].join(' ')
  expect(said((one) => [...Object.values(one.gets ?? {}).flat(), ...(one.never ?? []).filter((words) => !/^\d+$/.test(words))].some((words) => !has(all(one), words)))).toEqual([])
  // No agent has to say what is another's.
  expect(said(({ gets = {}, never = [] }) => Object.entries(gets).some(([name, words]) => [...never, ...Object.entries(gets).flatMap(([other, its]) => (other === name || its.join() === words.join() ? [] : its))].some((one) => words.includes(one))))).toEqual([])
})
