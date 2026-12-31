/**
 * Whose a note was that nobody ended, on the real model: how many of the person's would be lost, and how many of the room's would go to an agent.
 *   npx tsx src/chief/brain/testing/lineWhomScore.ts [--all]
 */
import { parseArgs } from 'node:util'
import { isTheirs, whose } from '../line/whose.js'
import { LINE_WHOM_CASES, type LineWhomCase } from './lineWhomCases.js'

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, took: number[] = []
  const left = LINE_WHOM_CASES.flatMap((one) => (['theirs', 'room'] as const).flatMap((of) => one[of].map((heard) => ({ one, of, heard })))), read: Array<{ one: LineWhomCase; of: 'theirs' | 'room'; heard: string; odds?: number }> = []
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const since = Date.now(), { one, heard } = next, odds = await whose({ heard, before: one.before, last: one.last }, access, new AbortController().signal).catch(() => undefined)
      took.push(Date.now() - since)
      read.push({ ...next, ...(odds !== undefined && { odds }) })
    }
  }))
  for (const of of ['theirs', 'room'] as const) {
    const these = read.filter((each) => each.of === of), goes = ({ odds }: (typeof read)[number]): boolean => odds === undefined || isTheirs(odds)
    for (const each of these) {
      const isWrong = goes(each) !== (of === 'theirs')
      if (values.all || isWrong) console.log(`${isWrong ? 'WRONG' : 'right'}  ${of}  ${each.odds === undefined ? 'no answer' : each.odds.toFixed(1)}  "${each.heard}"${each.one.last ? `, after "${each.one.last}"` : ''}`)
    }
    console.log(of === 'theirs' ? `Theirs: ${these.filter((each) => !goes(each)).length} of ${these.length} lost.` : `The room's: ${these.filter(goes).length} of ${these.length} go.`)
  }
  took.sort((a, b) => a - b)
  console.log(`It took ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten. ${read.filter(({ odds }) => odds === undefined).length} without an answer.`)
}

if (process.argv[1] && /[\\/]lineWhomScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
