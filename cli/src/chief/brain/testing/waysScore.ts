/**
 * Whether what the person can choose from is all that the agent names, and nothing else, by the real model on made-up questions.
 *
 *   npx tsx src/chief/brain/testing/waysScore.ts [words of a case…] [--runs 1]
 */
import { parseArgs } from 'node:util'
import { CASE_NOW, scene } from './cases.js'
import { command, rehearsalModel, rehearse } from './rehearse.js'
import { each } from './score.js'
import { WAYS_CASES } from './waysCases.js'

await command(async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string', default: '1' } } })
  const model = await rehearsalModel(), cases = WAYS_CASES.filter(({ name }) => !positionals.length || positionals.some((words) => name.includes(words)))
  let right = 0, opened = 0, looks = 0, good = 0
  const all = Array.from({ length: Number(values.runs) }, () => cases).flat(), after: number[] = []
  await each(all, 4, async (c) => {
    const isAll = (options: string[]): boolean => options.length === c.ways.length && c.ways.every((way) => options.some((option) => way.test(option)))
    const { decisions, moments, after: took } = await rehearse({ kept: scene(c), start: CASE_NOW - 60 * 60_000, times: [CASE_NOW], model, log: () => {} })
    const [d] = decisions, each = moments.flatMap((one) => one.looks.flatMap(({ answers }) => answers.filter(({ bring }) => bring).map(({ options }) => options)))
    after.push(...took.values())
    looks += each.length
    good += each.filter(isAll).length
    if (d) opened++
    if (d && isAll(d.options)) right++
    else console.log(`${d ? 'WRONG' : 'MISSED'}  ${c.name} (${c.tries}): ${d ? `"${d.spoken}" [${d.options.join(' | ')}]` : ''}\n${each.map((options) => `    a look: [${options.join(' | ')}]`).join('\n')}`)
  })
  after.sort((a, b) => a - b)
  console.log(`${right} of ${opened} opened with all its ways and no other, of ${all.length}; ${good} of ${looks} looks; ${((after[after.length >> 1] ?? 0) / 1000).toFixed(0)} s in the middle`)
})
