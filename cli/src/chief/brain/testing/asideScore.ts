/**
 * Whether what is heard softer in a pause of theirs is taken for theirs, on the real model: how many of their endings would be lost, and how many of the room's sentences taken.
 *   npx tsx src/chief/brain/testing/asideScore.ts [--all]
 * The bar: at most 1 of theirs lost, at most 4 of the room's taken. It prints both for other bars of the odds too (line/whose.ts ASIDE).
 */
import { parseArgs } from 'node:util'
import { isTheirAside, whose } from '../line/whose.js'
import { type AsideCase, ROOMS, THEIRS } from './asideCases.js'

const BARS = [-4, -3, -2, -1, 0, 1, 2, 3]

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, took: number[] = [], read: Array<{ one: AsideCase; isTheirs: boolean; odds: number }> = []
  const left = [...THEIRS.map((one) => ({ one, isTheirs: true })), ...ROOMS.map((one) => ({ one, isTheirs: false }))], n = left.length
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const since = Date.now(), { one: { said, aside, last } } = next
      const odds = await whose({ heard: aside, behind: said, before: [], ...(last !== undefined && { last }) }, access, new AbortController().signal).catch(() => undefined)
      took.push(Date.now() - since)
      if (odds !== undefined) read.push({ ...next, odds })
    }
  }))
  const lost = (bar: number): number => read.filter(({ isTheirs, odds }) => isTheirs && odds < bar).length, taken = (bar: number): number => read.filter(({ isTheirs, odds }) => !isTheirs && odds >= bar).length
  for (const { one, isTheirs, odds } of read) if (values.all || isTheirAside(odds) !== isTheirs) console.log(`${isTheirAside(odds) === isTheirs ? 'right' : 'WRONG'}  ${isTheirs ? 'theirs' : 'room'}  ${odds.toFixed(1)}  "${one.said}" ... "${one.aside}"`)
  for (const bar of BARS) console.log(`from ${bar}: ${lost(bar)} of ${THEIRS.length} of theirs lost, ${taken(bar)} of ${ROOMS.length} of the room's taken${lost(bar) <= 1 && taken(bar) <= 4 ? '  GOOD' : ''}`)
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${n} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]asideScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
