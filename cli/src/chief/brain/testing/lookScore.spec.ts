import { describe, expect, it } from 'vitest'
import { CASES } from './cases.js'
import { EDGES } from './casesEdges.js'
import type { Answer, Looks } from '../look.js'
import { limited, lookText, stillScore, TELLING, twelve } from './lookScore.js'
import { STILL } from './stillCases.js'

const all = [...CASES, ...EDGES]
const needs = (moment: string) => !!all.find((c) => c.name === moment)!.brings

describe('the score of the looks alone', () => {
  it('asks about twelve agents, half of which need the person', () => {
    expect(TELLING).toHaveLength(12)
    expect(TELLING.map(([moment]) => needs(moment))).toEqual([...Array(6).fill(true), ...Array(6).fill(false)])
  })

  it('gives a look what it is given in life, at the last time it is taken', async () => {
    for (const [moment, agent] of TELLING) expect(await lookText(all.find((c) => c.name === moment)!, agent)).toMatch(new RegExp(`^It is Tuesday[^]*=== ${agent.replace('-', ' ')} ·[^]*New`))
    expect(await lookText(CASES.find((c) => c.name === 'half done and waiting for no one')!, 'customer move')).toContain('looked at when it stopped, and left alone')
    await expect(lookText(CASES[0]!, 'nobody')).rejects.toThrow('No look is taken at nobody')
  })

  it('counts what is right on each side, says what is wrong and why, and keeps to its number of calls at once', async () => {
    let now = 0, most = 0
    const printed: string[] = []
    const sum = await twelve(async (text) => {
      most = Math.max(most, ++now)
      await new Promise((next) => setTimeout(next, 1))
      now--
      return text.includes('=== watch app') ? undefined : { bring: true, why: 'they would want a say' } as Answer
    }, { runs: 1, atOnce: 4, print: (line) => printed.push(line) })
    expect(sum).toMatch(/^5 of 12 right: 5 of 6 that need the person, 0 of 6 that do not\. 1 gave no answer\. 12 calls, 4 at once, \d+ s\.$/)
    expect(printed).toHaveLength(7)
    expect(printed).toContain('FOR NOTHING  which library: they would want a say')
    expect(most).toBe(4)
  })

  it('takes one look, which is three calls, beside a check with four at once, and two with seven', async () => {
    for (const [calls, looks] of [[4, 1], [7, 2], [1, 1]] as const) {
      let now = 0, most = 0
      const ask = limited({ by: '', look: async () => { most = Math.max(most, ++now); await new Promise((next) => setTimeout(next, 1)); now--; return {} as Looks }, check: async () => ({ text: '', ms: 0 }), still: async () => ({ text: '', ms: 0 }), say: async () => ({ text: '', ms: 0 }), about: async () => ({ text: '', ms: 0 }), comes: async () => ({ text: '', ms: 0 }), unlike: async () => ({ text: '', ms: 0 }), passing: async () => ({ text: '', ms: 0 }), borne: async () => 6, nears: async () => ({ text: '', ms: 0 }), ends: async () => ({ text: '', ms: 0 }), idea: async () => ({ text: '', ms: 0 }) }, calls)
      await Promise.all(Array.from({ length: 5 }, () => ask.look('', {})))
      expect(most).toBe(looks)
    }
  })

  it('counts a question that is called over and still waits by itself', async () => {
    expect(STILL).toHaveLength(21)
    const printed: string[] = []
    const say = (answers: (text: string) => string) => stillScore(async (text) => answers(text), { runs: 1, atOnce: 4, print: (line) => printed.push(line) })
    // Eleven of the twenty-one are open.
    expect(await say(() => '{"is": "open"}')).toMatch(/^11 of 21 right, 0 questions lost that still wait\. 21 calls, 4 at once, \d+ s\.$/)
    printed.length = 0
    expect(await say(() => '{"is": "answered", "message": 11, "option": 0, "why": "they wrote to it"}')).toMatch(/^\d of 21 right, 7 questions lost that still wait/)
    expect(printed).toContain('LOST  they ask about something else: answered with option 0, not open. they wrote to it')
    expect(printed).toContain('WRONG said in other words: answered with option 0, not answered with option 1. they wrote to it')
  })
})
