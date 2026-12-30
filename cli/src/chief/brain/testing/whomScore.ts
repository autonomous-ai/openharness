/**
 * The ears on the real model: for whom it takes each of whomCases.ts, and what the talk would make of that, by how loud it was.
 *   npx tsx src/chief/brain/testing/whomScore.ts [--all]
 */
import { parseArgs } from 'node:util'
import { nearer, toWhom } from '../toWhom.js'
import { WHOM_CASES } from './whomCases.js'

const OF = ['theirs', 'others', 'chiefs'] as const
/** So many dB under theirs: at the same desk, at the next one, across the office. */
const UNDER = [0, 6, 12]
const AT_ONCE = 12

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, took: number[] = [], read: Array<{ of: (typeof OF)[number]; heard: string; said: string; odds: number | undefined }> = []
  const left = OF.flatMap((of) => WHOM_CASES.flatMap(({ heard: earlier, said, ago, [of]: all }) => all.map((heard) => ({ of, earlier, said, ago, heard }))))
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const { of, earlier, said, ago, heard } = next, since = Date.now()
      const odds = await toWhom({ heard, past: [{ heard: earlier, said }], before: { text: said, ago: ago * 1_000 } }, access, new AbortController().signal)
      took.push(Date.now() - since)
      read.push({ of, heard, said, odds })
    }
  }))
  for (const of of OF) {
    const these = read.filter((one) => one.of === of), none = these.filter(({ odds }) => odds === undefined).length
    const isWrong = (odds: number): boolean => odds >= 0 !== (of === 'theirs')
    for (const { heard, said, odds } of these) if (odds !== undefined && (values.all || isWrong(odds))) console.log(`${isWrong(odds) ? 'WRONG' : 'right'}  ${of}  ${odds < 0 ? '' : '+'}${odds.toFixed(1)}  "${heard}", after "${said}"`)
    // Where another Chief stands, what else was heard there speaks for neither (toWhom.ts `lean`).
    const answered = UNDER.map((under) => these.filter(({ odds }) => odds !== undefined && odds + nearer(-under, [0, 0, 0, 0, 0]) >= 0).length)
    console.log(`${of}: ${these.filter(({ odds }) => odds !== undefined && !isWrong(odds)).length} of ${these.length} told as they are${none ? `, ${none} without an answer` : ''}. Chief would answer ${of === 'theirs' ? answered[0] : answered.map((one, i) => `${one} at ${UNDER[i]} dB under theirs`).join(', ')}.\n`)
  }
  took.sort((a, b) => a - b)
  console.log(`It took ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]whomScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
