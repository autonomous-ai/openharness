/**
 * Whether the light and a line of LIVE wait for who is still speaking, on the real model: each of throughCases.ts read at each silence, as pause.ts does.
 *   npx tsx src/chief/brain/testing/throughScore.ts [--all]
 * On 2026-12-30, held to be through after 0.5, 1.5, 3, 5, 8 and 12 s: of 79 whole ones 76, 79, 79, 79, 79, 79, and of 83 that had stopped in the middle 0, 0, 1, 1, 3, 83.
 * Read in 0.42 s, 0.7 at nine in ten. The bar: at 3 s 77 whole ones, and at most one of those in the middle, at 8 s at most four of them.
 */
import { parseArgs } from 'node:util'
import { SILENCES } from '../pause.js'
import { through } from '../through.js'
import { THROUGH_CASES, type ThroughCase } from './throughCases.js'

/** As likely as not (pause.ts). */
const EVEN = 0.5

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = THROUGH_CASES.flatMap((one) => SILENCES.map((silentMs) => ({ one, silentMs }))), took: number[] = []
  /** The first silence at which each was let go: it is read no more after that. */
  const read = new Map<ThroughCase, Map<number, number>>(THROUGH_CASES.map((one) => [one, new Map()]))
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const { one, silentMs } = next, since = Date.now()
      const chance = await through({ said: one.said, silentMs, talk: { past: [], ...(one.before !== undefined && { before: { text: one.before, ago: 3_000 } }) } }, access, new AbortController().signal).catch(() => undefined)
      if (chance === undefined) continue
      took.push(Date.now() - since)
      read.get(one)!.set(silentMs, chance)
    }
  }))
  const letGo = (one: ThroughCase): number => SILENCES.find((ms) => (read.get(one)!.get(ms) ?? 0) >= EVEN) ?? Infinity
  const by = (isThrough: boolean, ms: number): ThroughCase[] => THROUGH_CASES.filter((one) => one.isThrough === isThrough && letGo(one) <= ms)
  console.log(`${'held to be through after'.padEnd(28)}${SILENCES.map((ms) => `${ms / 1_000} s`.padStart(7)).join('')}`)
  for (const isThrough of [true, false]) console.log(`${`${isThrough ? 'whole' : 'in the middle'}, of ${THROUGH_CASES.filter((one) => one.isThrough === isThrough).length}`.padEnd(28)}${SILENCES.map((ms) => String(by(isThrough, ms).length).padStart(7)).join('')}`)
  const wrong = [...THROUGH_CASES.filter((one) => one.isThrough && letGo(one) > 3_000), ...by(false, 8_000)]
  for (const one of values.all ? THROUGH_CASES : wrong) console.log(`${wrong.includes(one) ? 'WRONG' : 'right'}  ${one.isThrough ? 'whole' : 'in the middle'}, let go after ${letGo(one) / 1_000} s  "${one.said}"${one.before === undefined ? '' : `  after "${one.before}"`}`)
  const isGood = by(true, 3_000).length >= 77 && by(false, 3_000).length <= 1 && by(false, 8_000).length <= 4
  took.sort((a, b) => a - b)
  console.log(`${isGood ? 'GOOD' : 'NOT GOOD'}. ${took.length} readings, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]throughScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
