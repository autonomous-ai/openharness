/**
 * Whether a message for an agent says more than they did, on the real model: how many of those are found, and how many of the others let through.
 *   npx tsx src/chief/brain/testing/addsScore.ts [--all]
 * On 2026-12-31: 81 of 82 found, 291 of 298 others let through. It prints both for other bars of the odds too.
 */
import { parseArgs } from 'node:util'
import { addsOdds, LEAST } from '../adds.js'
import { ADDS_CASES } from './addsCases.js'

const BARS = [-4, -3, -2, -1, 0, 1, 2]

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = [...ADDS_CASES], took: number[] = [], read: Array<{ one: (typeof ADDS_CASES)[number]; odds: number }> = []
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), odds = await addsOdds({ past: [], ...one }, access, new AbortController().signal).catch(() => undefined)
      if (odds === undefined) continue
      took.push(Date.now() - since)
      read.push({ one, odds })
    }
  }))
  const from = (bar: number, is: boolean): number => read.filter(({ one, odds }) => (one.more === true) === is && odds >= bar).length, of = (is: boolean): number => read.filter(({ one }) => (one.more === true) === is).length
  for (const { one, odds } of read) {
    const isRight = (odds >= LEAST) === (one.more === true)
    if (values.all || !isRight) console.log(`${isRight ? 'right' : 'WRONG'}  ${one.more ? 'more' : 'same'}  ${odds.toFixed(1)}  "${one.said}" -> ${one.to}: "${one.message}"`)
  }
  for (const bar of BARS) console.log(`from ${String(bar).padStart(2)}: ${from(bar, true)} of ${of(true)} that say more found, ${of(false) - from(bar, false)} of ${of(false)} others let through${bar === LEAST ? '  <- the bar' : ''}`)
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${ADDS_CASES.length} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]addsScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
