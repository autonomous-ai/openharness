/**
 * Whether what is heard softer in a pause of theirs is taken for theirs, on the real model: how many of their endings would be lost, and how many of the room's sentences taken.
 *   npx tsx src/chief/brain/testing/asideScore.ts [--all]
 * And the same of what is heard before they begin.
 * The bar: at most 1 of theirs lost, at most 4 of the room's taken (30 of each; of what comes before 20). It prints both for other bars of the odds too (line/whose.ts ASIDE).
 */
import { parseArgs } from 'node:util'
import { isTheirs as areTheirs, whose } from '../line/whose.js'
import { type AsideCase, OWN_BEGINNINGS, ROOMS, ROOMS_BEFORE, THEIRS } from './asideCases.js'

const BARS = [-4, -3, -2, -1, 0, 1, 2, 3]

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  await score('Behind what they said', 'behind', THEIRS, ROOMS, values.all)
  await score('Before they began', 'ahead', OWN_BEGINNINGS, ROOMS_BEFORE, values.all)
}

async function score(what: string, place: 'behind' | 'ahead', theirs: AsideCase[], rooms: AsideCase[], isAll: boolean): Promise<void> {
  console.log(`\n${what}`)
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, took: number[] = [], read: Array<{ one: AsideCase; isTheirs: boolean; odds: number }> = []
  const left = [...theirs.map((one) => ({ one, isTheirs: true })), ...rooms.map((one) => ({ one, isTheirs: false }))], n = left.length
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const since = Date.now(), { one: { said, aside, last } } = next
      const odds = await whose({ heard: aside, [place]: said, before: [], ...(last !== undefined && { last }) }, access, new AbortController().signal).catch(() => undefined)
      took.push(Date.now() - since)
      if (odds !== undefined) read.push({ ...next, odds })
    }
  }))
  const lost = (bar: number): number => read.filter(({ isTheirs, odds }) => isTheirs && odds < bar).length, taken = (bar: number): number => read.filter(({ isTheirs, odds }) => !isTheirs && odds >= bar).length
  for (const { one, isTheirs, odds } of read) if (isAll || areTheirs(odds) !== isTheirs) console.log(`${areTheirs(odds) === isTheirs ? 'right' : 'WRONG'}  ${isTheirs ? 'theirs' : 'room'}  ${odds.toFixed(1)}  ${place === 'ahead' ? `"${one.aside}" ... "${one.said}"` : `"${one.said}" ... "${one.aside}"`}`)
  for (const bar of BARS) console.log(`from ${bar}: ${lost(bar)} of ${theirs.length} of theirs lost, ${taken(bar)} of ${rooms.length} of the room's taken${lost(bar) <= 1 && taken(bar) <= 4 ? '  GOOD' : ''}`)
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${n} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]asideScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
