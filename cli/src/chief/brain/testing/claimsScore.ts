/**
 * Whether a sentence of Chief's has them think that something went, where nothing did, on the real model: how many of those are found, and how many of the others let through.
 *   npx tsx src/chief/brain/testing/claimsScore.ts [--all]
 * On 2026-12-31: 70 of 73 found, 367 of 369 others let through. It prints both for other bars of the odds too.
 */
import { parseArgs } from 'node:util'
import { CLAIMS_FROM, claimOdds } from '../claims.js'
import { CLAIM_CASES } from './claimsCases.js'

const BARS = [-3, -2, -1, 0, 1, 2, 3]

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = [...CLAIM_CASES], took: number[] = [], read: Array<{ one: (typeof CLAIM_CASES)[number]; odds: number }> = []
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), odds = await claimOdds(one.said, one.one, access, new AbortController().signal).catch(() => undefined)
      if (odds === undefined) continue
      took.push(Date.now() - since)
      read.push({ one, odds })
    }
  }))
  const from = (bar: number, is: boolean): number => read.filter(({ one, odds }) => (one.sent === true) === is && odds >= bar).length, of = (is: boolean): number => read.filter(({ one }) => (one.sent === true) === is).length
  for (const { one, odds } of read) {
    const isRight = (odds >= CLAIMS_FROM) === (one.sent === true)
    if (values.all || !isRight) console.log(`${isRight ? 'right' : 'WRONG'}  ${one.sent ? 'sent' : 'open'}  ${odds.toFixed(1)}  "${one.said}" -> "${one.one}"`)
  }
  for (const bar of BARS) console.log(`from ${String(bar).padStart(2)}: ${from(bar, true)} of ${of(true)} that claim it found, ${of(false) - from(bar, false)} of ${of(false)} others let through${bar === CLAIMS_FROM ? '  <- the bar' : ''}`)
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${CLAIM_CASES.length} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]claimsScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
