/**
 * Whether an agent is to be told now, on the real model: of settledCases.ts what goes that must not, and what does not go that should.
 *   npx tsx src/chief/brain/testing/settledScore.ts [--all]
 */
import { parseArgs } from 'node:util'
import { settledAs, settledOdds } from '../settled.js'
import { SETTLED_CASES, type SettledCase } from './settledCases.js'

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = [...SETTLED_CASES], took: number[] = [], read: Array<{ one: SettledCase; odds: number[] }> = []
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), odds = await settledOdds({ past: [], ...one }, access, new AbortController().signal).catch(() => undefined)
      if (!odds) continue
      took.push(Date.now() - since)
      read.push({ one, odds })
    }
  }))
  const isRight = ({ one, odds }: (typeof read)[number]): boolean => one.is.includes(settledAs(one, odds))
  for (const each of read.filter((one) => values.all || !isRight(one))) console.log(`${isRight(each) ? 'right' : 'WRONG'}  ${each.one.is[0]}  ${each.odds.map((one) => one.toFixed(2)).join(' ')}  "${each.one.said}"`)
  const goes = read.filter(({ one }) => one.is.includes('send')), stays = read.filter(({ one }) => !one.is.includes('send'))
  console.log(`let through that must not go: ${stays.filter(({ one, odds }) => settledAs(one, odds) === 'send').length} of ${stays.length}; went as it should: ${goes.filter(isRight).length} of ${goes.length}`)
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${SETTLED_CASES.length} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]settledScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
