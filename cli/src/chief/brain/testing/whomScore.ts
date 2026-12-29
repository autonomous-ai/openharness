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

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), took: number[] = []
  for (const of of OF) {
    let n = 0, wrong = 0, none = 0
    const answered = UNDER.map(() => 0)
    for (const { heard: earlier, said, ago, [of]: all } of WHOM_CASES) for (const heard of all) {
      const since = Date.now(), odds = await toWhom({ heard, past: [{ heard: earlier, said }], before: { text: said, ago: ago * 1_000 } }, model, new AbortController().signal)
      took.push(Date.now() - since)
      n++
      if (odds === undefined) { none++; continue }
      const isWrong = odds >= 0 !== (of === 'theirs')
      if (isWrong) wrong++
      // Where another Chief stands, what else was heard there speaks for neither (toWhom.ts `lean`).
      UNDER.forEach((under, i) => { if (odds + nearer(-under, [0, 0, 0, 0, 0]) >= 0) answered[i]!++ })
      if (values.all || isWrong) console.log(`${isWrong ? 'WRONG' : 'right'}  ${of}  ${odds < 0 ? '' : '+'}${odds.toFixed(1)}  "${heard}", after "${said}"`)
    }
    console.log(`${of}: ${n - wrong - none} of ${n} told as they are${none ? `, ${none} without an answer` : ''}. Chief would answer ${of === 'theirs' ? answered[0] : answered.map((one, i) => `${one} at ${UNDER[i]} dB under theirs`).join(', ')}.\n`)
  }
  took.sort((a, b) => a - b)
  console.log(`It took ${took[took.length >> 1]} ms in the middle, ${took.at(-1)} ms at most.`)
}

if (process.argv[1] && /[\\/]whomScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
