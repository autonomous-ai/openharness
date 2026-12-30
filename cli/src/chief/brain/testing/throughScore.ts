/**
 * Whether the light waits for who is still speaking, on the real model: how long its microphone would stay open after each of throughCases.ts.
 *   npx tsx src/chief/brain/testing/throughScore.ts [--all]
 * On 2026-12-30: 1.1 s after the 79 that were through, two to four of them more than 1.6 s, and 4.0 s after the 83 that had stopped in the middle, none
 * to two of them less than 2.5 s, read in 0.34 s, 0.52 at nine in ten. Of 18 real ones that had stopped in the middle none was under 2.5 s.
 */
import { parseArgs } from 'node:util'
import { through } from '../through.js'
import { THROUGH_CASES, type ThroughCase } from './throughCases.js'

/** As the microphone waits (cable/chiefPro.ts): a second at least, and up to three more. */
const waits = (chance: number): number => 1.05 + 3 * (1 - chance)
const mean = (all: number[]): string => (all.reduce((sum, one) => sum + one, 0) / all.length).toFixed(2)

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = [...THROUGH_CASES], took: number[] = [], read: Array<{ one: ThroughCase; chance: number }> = []
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), chance = await through({ said: one.said, talk: { past: [], ...(one.before !== undefined && { before: { text: one.before, ago: 3_000 } }) } }, access, new AbortController().signal).catch(() => undefined)
      if (chance === undefined) continue
      took.push(Date.now() - since)
      read.push({ one, chance })
    }
  }))
  for (const isThrough of [true, false]) {
    const these = read.filter(({ one }) => one.isThrough === isThrough), isWrong = ({ chance }: { chance: number }): boolean => isThrough ? waits(chance) > 1.6 : waits(chance) < 2.5
    for (const each of these) if (values.all || isWrong(each)) console.log(`${isWrong(each) ? 'WRONG' : 'right'}  ${waits(each.chance).toFixed(1)} s  "${each.one.said}"${each.one.before === undefined ? '' : `, after "${each.one.before}"`}`)
    console.log(`${isThrough ? 'Through' : 'In the middle'}: ${mean(these.map(({ chance }) => waits(chance)))} s, ${these.filter(isWrong).length} of ${these.length} ${isThrough ? 'more than 1.6' : 'less than 2.5'}.`)
  }
  took.sort((a, b) => a - b)
  console.log(`${took.length} of ${THROUGH_CASES.length} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]throughScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
