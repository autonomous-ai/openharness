/**
 * Whether what they said beside an order is left out of what its agent reads, on the real model.
 *   npx tsx src/chief/brain/testing/neededScore.ts [--all]
 * The bar: none that the agent has to know is lost, and at least 34 of 40 others are cut.
 */
import { parseArgs } from 'node:util'
import { type LeftOver, needsBy, NEEDED as BAR, shownOf } from '../needed.js'
import { BESIDE, NEEDED } from './neededCases.js'

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), needs = needsBy({ ...model, ...model.minds?.word }, console.error), took: number[] = [], read: Array<{ one: LeftOver; isNeeded: boolean; odds: number }> = []
  let whole = 0
  const left = [...NEEDED.map((one) => ({ one, isNeeded: true })), ...BESIDE.map((one) => ({ one, isNeeded: false }))], n = left.length
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const since = Date.now(), { heard, left: rest, message, to } = next.one, words = heard.replace(rest, '')
      let odds: number | undefined
      // As the product asks it: with the signs that are left over as well.
      await shownOf({ heard, words, message, to: [to] }, async (asked, signal) => { odds = await needs(asked, signal); took.push(Date.now() - since); return odds }, new AbortController().signal)
      if (odds !== undefined) read.push({ ...next, odds })
      else whole++
    }
  }))
  for (const { one, isNeeded, odds } of read) if (values.all || (odds >= BAR) !== isNeeded) console.log(`${(odds >= BAR) === isNeeded ? 'right' : 'WRONG'}  ${isNeeded ? 'needed' : 'beside'}  ${odds.toFixed(1)}  "${one.heard}"  left: "${one.left}"`)
  const lost = read.filter(({ isNeeded, odds }) => isNeeded && odds < BAR).length, cut = read.filter(({ isNeeded, odds }) => !isNeeded && odds < BAR).length
  took.sort((a, b) => a - b)
  console.log(`${lost} of ${NEEDED.length} needed lost, ${cut} of ${BESIDE.length} others cut${lost === 0 && cut >= 34 ? '  GOOD' : ''}. ${read.length} of ${n} read, ${whole} stayed whole unasked, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]neededScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
