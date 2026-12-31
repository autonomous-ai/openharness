/**
 * Think's score on the made-up cases: how many decisions it brought rightly, missed, and brought for nothing.
 *
 *   npx tsx src/chief/brain/testing/score.ts [words of a case…] [--edges | --work] [--at-once 10] [--all]
 *
 * --edges: the 16 in pairs, one on each side of a rule, in place of the 30. --work: the 6 about a question that is asked in
 * the middle of work, and what is said after it. --all prints what Think was given and wrote in
 * each case, not only where it was wrong. --at-once: how many cases side by side; for the time a decision takes, 3, as more
 * than 24 calls wait for each other.
 */
import { parseArgs } from 'node:util'
import type { Decision } from '../../types.js'
import { isOpen } from '../check.js'
import { CASE_NOW, caseId, CASES, scene, type Case } from './cases.js'
import { EDGES } from './casesEdges.js'
import { AT_WORK } from './casesWork.js'
import type { Moment, Rehearsal } from './rehearse.js'
import { namesTwoWays, stiff } from '../sound.js'

const MINUTE = 60_000

interface Verdict {
  rightly: number
  missed: number
  /** Brought though nobody needed it, or a second time. */
  forNothing: Decision[]
  /** What is wrong with a decision rightly brought. */
  wrong: string[]
}

/** How long what is said is, and how many of it no person would say so. */
export function lengths(said: Array<Pick<Decision, 'spoken' | 'options'>>): string {
  if (!said.length) return ''
  const by = (count: (text: string) => number) => said.map((d) => count(d.spoken)).sort((a, b) => a - b)
  const [letters, words] = [by((text) => text.length), by((text) => text.split(/\s+/).length)]
  const middle = (all: number[]) => all[Math.floor(all.length / 2)]!
  return ` Said in ${middle(letters)} letters and ${middle(words)} words in the middle, ${letters.at(-1)} and ${words.at(-1)} at most; ${said.filter((d) => stiff(d.spoken, d)).length} of ${said.length} not as a person would, ${said.filter((d) => !namesTwoWays(d.spoken)).length} answered by a yes.`
}

/** What Think did in a case, against what it should have. */
export function judge(c: Case, { decisions }: Pick<Rehearsal, 'decisions'>): Verdict {
  const { brings } = c
  if (!brings) return { rightly: 0, missed: 0, forNothing: decisions, wrong: [] }
  const from = (agent: string, message: number) => brings.from.some(([name, n]) => caseId(name) === agent && (n === 0 || n === message))
  const right = decisions.filter((d) => from(d.agent, d.message) || d.also?.some((a) => from(a.agent, a.message)))
  // One put together with another, or that another took the place of, is the same decision: what stands is judged.
  const d = right.find(isOpen) ?? right.at(-1)
  if (!d) return { rightly: 0, missed: 1, forNothing: decisions, wrong: [] }
  const replaced = (x: Decision) => x !== d && right.includes(x) && x.how === 'moved_on'
  const wrong: string[] = []
  if (!brings.kinds.includes(d.kind)) wrong.push(`kind ${d.kind}`)
  // What it is about is heard at once. The rest may stand in what they can answer, or in what they hear when they ask.
  for (const [i, word] of brings.hears.entries()) if (!word.test(i ? [d.spoken, ...d.options, ...d.facts].join('\n') : d.spoken)) wrong.push(`does not say ${word}`)
  const itsOwn = brings.also && !d.also?.length ? right.find((x) => isOpen(x) && x.agent !== d.agent) : undefined
  if (brings.also && !d.also?.length && !itsOwn) wrong.push('only one of the two agents gets the answer')
  if (c.closes && isOpen(d)) wrong.push('still open')
  if (!c.closes && !isOpen(d)) wrong.push('closed again')
  return { rightly: 1, missed: 0, forNothing: decisions.filter((x) => x !== d && x !== itsOwn && !replaced(x)), wrong }
}

/** What the looks at each agent made of it, a line for each look. */
function judged(c: Case, { looks }: Pick<Moment, 'looks'>): string[] {
  return looks.flatMap(({ agent, answers }) => [`Looks at ${c.agents.find((a) => caseId(a.name) === agent)?.name}: ${answers.filter((a) => a.bring).length} of ${answers.length} would bring it`,
    ...answers.map((a) => `  ${a.bring ? 'yes' : 'no '}  ${a.why}${a.bring ? ` | ${a.spoken}` : ''}`)])
}

/** Each of [items] through [work], [atOnce] at a time. */
export async function each<T>(items: T[], atOnce: number, work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items]
  await Promise.all(Array.from({ length: Math.min(atOnce, left.length) }, async () => { for (let item = left.shift(); item; item = left.shift()) await work(item) }))
}

export async function score(cases: Case[], atOnce: number, run: (c: Case) => Promise<Rehearsal>, print: (text: string) => void, all = false): Promise<string> {
  const sum = { rightly: 0, missed: 0, forNothing: 0, well: 0, failed: 0 }
  const began = Date.now()
  const waits: number[] = []
  const said: Decision[] = []
  await each(cases, atOnce, async (c) => {
    let done: Rehearsal
    try { done = await run(c) } catch (error) {
      sum.failed++
      return print(`FAILED       ${c.name}: ${error instanceof Error ? error.message : error}`)
    }
    const v = judge(c, done)
    sum.rightly += v.rightly
    sum.missed += v.missed
    sum.forNothing += v.forNothing.length
    if (v.rightly && !v.wrong.length) sum.well++
    waits.push(...done.after.values())
    said.push(...done.decisions)
    const failed = done.moments.flatMap((m) => m.failed ?? [])
    const what = v.missed ? 'MISSED' : v.forNothing.length ? 'FOR NOTHING' : v.wrong.length ? 'NOT WELL' : 'right'
    const lines = [`${what.padEnd(12)} ${c.name}`]
    if (what !== 'right') lines.push(`             tries: ${c.tries}`)
    if (v.wrong.length) lines.push(`             ${v.wrong.join('; ')}`)
    if (failed.length) lines.push(`             the session gave no answer at first: ${failed.join(', ')}`)
    for (const d of done.decisions) lines.push(`             ${v.forNothing.includes(d) ? 'for nothing' : 'says'}: ${d.topic} (${d.tone}${d.due ? `, by ${d.due}` : ''}): ${d.spoken} [${d.options.join(' | ')}] picks ${d.options[d.pick]}: ${d.why}`)
    if (what !== 'right' || all) for (const m of done.moments) lines.push(...judged(c, m), ...(all ? [m.batch] : []), m.reply && `Think wrote: ${m.reply}`)
    print(lines.filter(Boolean).join('\n').replace(/\n(?! {13})/g, '\n             '))
  })
  const need = cases.filter((c) => c.brings).length
  waits.sort((a, b) => a - b)
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
  return `Brought rightly ${sum.rightly} of ${need}, ${sum.well} of them said well. Missed ${sum.missed}. For nothing ${sum.forNothing}, in ${cases.length} cases.`
    + `${sum.failed ? ` ${sum.failed} did not run.` : ''} ${Math.round((Date.now() - began) / 1000)} s.`
    + `${waits.length ? ` From an agent's stop to its open decision: ${seconds(waits[Math.floor(waits.length / 2)]!)} in the middle, ${seconds(waits.at(-1)!)} at worst.` : ''}${lengths(said)}`
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'at-once': { type: 'string', default: '10' }, all: { type: 'boolean', default: false }, edges: { type: 'boolean', default: false }, work: { type: 'boolean', default: false } } })
  const { rehearse, rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel()
  const cases = (values.edges ? EDGES : values.work ? AT_WORK : CASES).filter((c) => !positionals.length || positionals.some((words) => c.name.includes(words)))
  console.log(await score(cases, Number(values['at-once']), (c) => {
    const times = (c.times ?? [0]).map((m) => CASE_NOW + m * MINUTE)
    return rehearse({ kept: scene(c), start: c.start === undefined ? times[0]! - 60 * MINUTE : CASE_NOW + c.start * MINUTE, times, rules: c.rules, model, log: () => {} })
  }, (text) => console.log(text), values.all))
}

if (process.argv[1] && /[\\/]score\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
