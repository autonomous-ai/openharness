/**
 * What is said of a project aloud (passing.ts), by the real model on 24 made-up projects, in English and Vietnamese: what was kept,
 * what was refused of it and why, and what "how is everything going" is answered with them.
 *
 *   npx tsx src/chief/brain/testing/passingScore.ts [--runs 1]
 *
 * Some 80 calls a run and no thinking, and one word each for some 150 sentences. CHIEF_SCORE_CALLS: at most so many projects at once,
 * 4 unless it says another number.
 */
import { parseArgs } from 'node:util'
import type { Trace } from '../../types.js'
import { PASSING, type PassingCase } from './casesPassing.js'
import { everything } from '../going.js'
import { asking, type Asking } from '../look.js'
import type { Notes } from '../notes.js'
import { sectionsOf, stamp, writeSection } from '../page.js'
import { aloudOf, openPassing, passingOf } from '../passing.js'
import { command, rehearsalModel } from './rehearse.js'
import { each } from './score.js'

const TONGUES = ['en', 'vi'] as const

export async function passingScore(cases: PassingCase[], ask: Pick<Asking, 'passing' | 'borne'>, { atOnce, print, now = Date.now() }: { atOnce: number; print: (line: string) => void; now?: number }): Promise<string> {
  const pages: string[] = [], words: number[] = []
  let calls = 0, first = 0
  await each(cases, atOnce, async ({ project, points }) => {
    const done = writeSection('', project, points.map(([text, ago]) => `${text} (${stamp(now - ago * 60_000)})`), now)
    if (!done.ok) throw new Error(done.why)
    let { page } = done, turns = 0
    const code: string[] = []
    const trace: Trace = (step) => { code.push(...step.code ?? []); return 'step' }
    const it = openPassing({
      notes: { page: () => page, writePage: (next: string) => { page = next } } as Notes, ask: { ...ask, passing: (...asked) => { turns++; return ask.passing(...asked) } },
      tongues: () => [...TONGUES], trace, log: print, signal: new AbortController().signal, now: () => now,
    })
    it.look()
    await it.done()
    const its = sectionsOf(page, now)[0]!
    calls += turns
    if (its.passing.en && its.passing.vi && turns <= 3) first++
    pages.push(page)
    print([
      project, ...TONGUES.map((tongue) => { const said = aloudOf(its, tongue, now).join(' '); if (said) words.push(said.split(' ').length); return `  ${tongue}  ${said || `(by code) ${passingOf(its, tongue, now) ?? 'nothing'}`}` }),
      ...code.filter((line) => line.startsWith('Not kept')).map((line) => `      ${line}`),
    ].join('\n'))
  })
  for (const tongue of TONGUES) print(`How is everything going, ${tongue}: ${everything({ page: pages.join('\n'), open: [], agentOf: () => undefined, behind: { agents: 0, starting: false }, before: [], tongue, now })?.text ?? '(the model answers)'}`)
  return `${words.length} of ${cases.length * TONGUES.length} kept, ${first} of ${cases.length} projects at once, ${calls} calls, ${words.sort((a, b) => a - b)[words.length >> 1] ?? 0} words in the middle.`
}

async function main() {
  const { values } = parseArgs({ options: { runs: { type: 'string', default: '1' } } })
  const ask = asking(await rehearsalModel()), atOnce = Math.max(1, Number(process.env.CHIEF_SCORE_CALLS) || 4)
  for (let n = 0; n < Number(values.runs); n++) console.log(await passingScore(PASSING, ask, { atOnce, print: (line) => console.log(line) }))
}

if (process.argv[1] && /[\\/]passingScore\.ts$/.test(process.argv[1])) await command(main)
