/**
 * Whether they left it open which agent they mean, on the real model: of each set of whichCases.ts how many it tells as they are, at four bars.
 *   npx tsx src/chief/brain/testing/whichScore.ts [--all]
 */
import { parseArgs } from 'node:util'
import { OPEN, openOdds, OTHERS } from '../which.js'
import { WHICH_AGENTS, WHICH_CASES, type WhichCase } from './whichCases.js'

const BARS = [0.7, 0.75, OPEN, 0.9]
/** Always the same others for an agent, from all over the list. */
const othersOf = (to: string): string[] => { const names = Object.keys(WHICH_AGENTS), at = names.indexOf(to); return [...new Set(Array.from({ length: OTHERS }, (_, i) => names[(at + 1 + i * 3) % names.length]!))].filter((name) => name !== to) }

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = [...WHICH_CASES], took: number[] = [], read: Array<{ one: WhichCase; odds: number }> = []
  await Promise.all(Array.from({ length: 24 }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), odds = await openOdds({ past: [], ...one, ...WHICH_AGENTS[one.to], others: othersOf(one.to) }, access, new AbortController().signal).catch(() => undefined)
      if (odds === undefined) continue
      took.push(Date.now() - since)
      read.push({ one, odds })
    }
  }))
  const isRight = ({ one, odds }: (typeof read)[number], bar = OPEN): boolean => (odds >= bar) === (one.isOpen === true)
  for (const each of read) if (values.all || !isRight(each)) console.log(`${isRight(each) ? 'right' : 'WRONG'}  ${each.one.isOpen ? 'open ' : 'shown'}  ${each.odds.toFixed(2)}  "${each.one.said}" -> ${each.one.to}`)
  for (const set of new Set(WHICH_CASES.map((one) => one.set))) {
    const its = read.filter(({ one }) => one.set === set)
    console.log(`${set.padEnd(28)} ${BARS.map((bar) => `${its.filter((one) => isRight(one, bar)).length} at ${bar}${bar === OPEN ? ' (the bar)' : ''}`).join(', ')}, of ${its.length}`)
  }
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${WHICH_CASES.length} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]whichScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
