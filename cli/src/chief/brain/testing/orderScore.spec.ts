/** The orders are what they say they are, and the measure counts them right. */
import { describe, expect, it } from 'vitest'
import { KINDS, ORDER_CASES } from './orderCases.js'
import { at, BARS, byNames, type Reads, readAll, told } from './orderScore.js'

describe('the orders', () => {
  it('are some two hundred, of every kind and in both languages, and none is there twice', () => {
    expect(ORDER_CASES.length).toBeGreaterThan(200)
    expect(new Set(ORDER_CASES.map(({ kind }) => kind))).toEqual(new Set(KINDS))
    expect(ORDER_CASES.filter(({ tongue }) => tongue === 'vi').length).toBeGreaterThan(50)
    expect(ORDER_CASES.filter(({ means }) => means === null).length).toBeGreaterThan(35)
    expect(new Set(ORDER_CASES.map(({ said, talk, agents }) => JSON.stringify([said, talk, agents.map(({ name }) => name)]))).size).toBe(ORDER_CASES.length)
  })
  it('name only agents that are there, and never the right one as a wrong one', () => {
    for (const { said, agents, means, wrong } of ORDER_CASES) {
      const names = agents.map(({ name }) => name)
      expect([said, wrong.length > 0, wrong.includes(means ?? ''), [...wrong, ...(means === null ? [] : [means])].filter((name) => !names.includes(name))]).toEqual([said, true, false, []])
    }
  })
})

describe('the measure', () => {
  const always = (chance: number | undefined): Reads => async () => chance
  it('counts a wrong one that goes, and a right one that is asked about', async () => {
    const right = ORDER_CASES.filter(({ means }) => means !== null).length, wrong = ORDER_CASES.reduce((n, one) => n + one.wrong.length, 0)
    const sure = await readAll(always(1)), silent = await readAll(always(undefined)), knows = await readAll(async ({ said, talk, agents, picked }) => (ORDER_CASES.some((one) => one.said === said && one.means === picked.name && one.agents === agents && one.talk === talk) ? 0.97 : 0.02))
    for (const bar of BARS) {
      expect([at(sure.all, bar).wrong.length, at(sure.all, bar).right.length]).toEqual([wrong, 0])
      expect([at(silent.all, bar).wrong.length, at(silent.all, bar).right.length]).toEqual([0, right])
    }
    expect([at(knows.all, 0.95).wrong, at(knows.all, 0.95).right]).toEqual([[], []])
    expect(told(silent)).toContain(`${right + wrong} without an answer`)
  })
  it('gives a reading what Chief knows of each, and one that breaks off counts as none', async () => {
    const given: unknown[] = [], found = await readAll(async (order) => { given.push(order); throw new Error('gone') }, ORDER_CASES.slice(0, 1))
    expect(given[0]).toMatchObject({ said: 'Tell Menu photos to do the salad as well.', talk: [], picked: { name: 'Menu photos', wrote: { ago: 4, words: 'Make the soup photo brighter.' } } })
    expect(found.all.every(({ isSilent }) => isSilent)).toBe(true)
  })
  it('knows what the rules by names make of the same', async () => {
    const { all } = await readAll(byNames, ORDER_CASES.filter(({ said }) => said === 'Tell Docs to add a picture of the switch.'))
    expect(all.map(({ picked, chance }) => [picked, chance])).toEqual([['Docs', 1], ['Menu photos', 0]])
  })
})
