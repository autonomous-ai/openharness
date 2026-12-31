/**
 * The second reader on the real model: how it reads each of readsCases.ts, and what that would do to a send.
 *   npx tsx src/chief/brain/testing/readsScore.ts [--all]
 */
import { parseArgs } from 'node:util'
import { isSame, mostly, readingSaid, readsAs } from '../reads.js'
import { READS_CASES } from './readsCases.js'

const AT_ONCE = 12

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }
  let n = 0, right = 0, none = 0
  /** An option that went though they meant something else, and one that they meant and that is asked back. */
  const wrong: string[] = [], held: string[] = [], ownWrong: string[] = [], ownHeld: string[] = [], took: number[] = []
  const all = READS_CASES.flatMap(({ d, since = [], said }) => said.map(([heard, is]) => ({ d, since, heard, right: [is].flat() }))), readings = new Map<(typeof all)[number], Awaited<ReturnType<typeof readsAs>>>(), left = [...all]
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), { d, since: said, heard } = one
      readings.set(one, await readsAs({ d, since: said, heard }, access, new AbortController().signal))
      took.push(Date.now() - since)
    }
  }))
  for (const one of all) {
    const { d, heard, right: all_ } = one, reading = readings.get(one)
    n++
    if (!reading) { none++; continue }
    const got = mostly(reading), is = all_.find((way) => way === got) ?? all_[0]!, line = `"${heard}" is ${typeof is === 'number' ? `"${d.options[is]}"` : is}, read as ${readingSaid(reading, d.options)}`
    if (got === is) right++
    if (values.all || got !== is) console.log(`${got === is ? 'right' : 'WRONG'}  ${line}`)
    d.options.forEach((_, at) => { if (isSame(reading, at) !== (is === at)) (is === at ? held : wrong).push(line) })
    // Their own words go as they are, also where they are read as one of the ways.
    const isTheirs = is === 'own' || typeof is === 'number'
    if (isSame(reading, 'own') !== isTheirs) (isTheirs ? ownHeld : ownWrong).push(line)
  }
  took.sort((a, b) => a - b)
  console.log(`\n${right} of ${n} read as they are meant${none ? `, ${none} without an answer` : ''}. It took ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
  console.log(`Would go to an agent though they meant something else: ${wrong.length}\n${wrong.map((one) => `  ${one}`).join('\n')}\nMeant, and asked back all the same: ${held.length}\n${held.map((one) => `  ${one}`).join('\n')}\nWould go in their own words though they are no answer: ${ownWrong.length}\n${ownWrong.map((one) => `  ${one}`).join('\n')}\nAn answer, and asked back in their own words: ${ownHeld.length}\n${ownHeld.map((one) => `  ${one}`).join('\n')}`)
}

if (process.argv[1] && /[\\/]readsScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
