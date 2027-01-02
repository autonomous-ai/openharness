/**
 * What their later words make of an order, on the real model: of changedCases.ts what it reads wrongly.
 *   npx tsx src/chief/brain/testing/changedScore.ts [--all] [--cases FILE]
 */
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { BECOMES, becomesChances, SURE } from '../changed.js'
import { CHANGED_CASES, type ChangedCase } from './changedCases.js'

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false }, cases: { type: 'string' } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, cases = values.cases ? JSON.parse(await readFile(values.cases, 'utf8')) as ChangedCase[] : CHANGED_CASES
  const left = cases.flatMap((one) => one.orders.map((_, at) => ({ one, at }))), all = left.length, took: number[] = [], read: Array<{ one: ChangedCase; at: number; chances: number[] }> = []
  let isOver = false
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = left.shift(); next && !isOver; next = left.shift()) {
      const since = Date.now(), chances = await becomesChances(next.one, next.at, access, new AbortController().signal).catch((error: unknown) => { if (/429|limit/i.test(String(error))) isOver = true; return undefined })
      if (!chances) continue
      took.push(Date.now() - since)
      read.push({ ...next, chances })
    }
  }))
  const asked = ({ chances }: (typeof read)[number]): string => BECOMES[chances.indexOf(Math.max(...chances))]!, wrong = read.filter((each) => asked(each) !== each.one.is[each.at]), unsure = read.filter(({ chances }) => Math.max(...chances) < SURE)
  for (const each of read.filter((one) => values.all || wrong.includes(one))) console.log(`${wrong.includes(each) ? 'WRONG' : 'right'}  is ${each.one.is[each.at]}  ${each.chances.map((one) => one.toFixed(2)).join(' ')}  "${each.one.said}" of ${each.at + 1}/${each.one.orders.length} "${each.one.orders[each.at]}"`)
  for (const kind of BECOMES) { const its = read.filter(({ one, at }) => one.is[at] === kind); console.log(`${kind}: ${its.filter((each) => !wrong.includes(each)).length} of ${its.length}`) }
  console.log(`left to the lists, as it is unsure: ${unsure.length}, and ${wrong.filter((each) => unsure.includes(each)).length} of the ${wrong.length} wrong ones are among them.`)
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${all} read${isOver ? ', stopped at a limit' : ''}, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]changedScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
