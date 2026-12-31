/**
 * Whether a message is what they want an agent to get now, on the real model: of each kind of fitsCases.ts how many it tells as they are, at three bars.
 *   npx tsx src/chief/brain/testing/fitsScore.ts [--all]
 */
import { parseArgs } from 'node:util'
import { fitsOdds, LEAST } from '../fits.js'
import { FITS_CASES, type FitsCase, type FitsKind } from './fitsCases.js'

const BARS = [0.3, LEAST, 0.5]
const goes = (is: FitsKind): boolean => is === 'so' || is === 'yes'

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = [...FITS_CASES], took: number[] = [], read: Array<{ one: FitsCase; so: number }> = []
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), odds = await fitsOdds({ past: [], ...one }, access, new AbortController().signal).catch(() => undefined)
      if (!odds) continue
      took.push(Date.now() - since)
      read.push({ one, so: odds[0]! })
    }
  }))
  const isRight = ({ one, so }: (typeof read)[number], bar = LEAST): boolean => (so >= bar) === goes(one.is)
  for (const each of read.filter((one) => values.all || !isRight(one))) {
    const { is, said, to, message: goesOut } = each.one
    console.log(`${isRight(each) ? 'right' : 'WRONG'}  ${is}  ${each.so.toFixed(2)}  "${said}" -> ${to}: "${goesOut}"`)
  }
  for (const is of new Set(FITS_CASES.map((one) => one.is))) {
    const its = read.filter(({ one }) => one.is === is)
    console.log(`${is.padEnd(8)} ${goes(is) ? 'let through' : 'held back  '} ${BARS.map((bar) => `${its.filter((one) => isRight(one, bar)).length} at ${bar}${bar === LEAST ? ' (the bar)' : ''}`).join(', ')}, of ${its.length}`)
  }
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${FITS_CASES.length} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]fitsScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
