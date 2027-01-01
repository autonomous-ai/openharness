/**
 * The looks alone on the made-up moments, with no session of Think's: whether their prompt got better or worse, for few
 * enough calls to run beside a person who talks to Chief.
 *
 *   npx tsx src/chief/brain/testing/lookScore.ts [--runs 1] [--all | --still | --short] [--prompt <file>] [--thinking 1500]
 *
 * One look at each of the 12 agents in TELLING, those on which prompts and models have differed most: 12 calls. That tells a
 * worse prompt from a better one, not a good one from one a little better. --all does: three looks at every agent of all 51
 * moments, of which two must agree, with what code makes of them. --prompt: another file in place of prompts/think-look.md.
 * --thinking: how many tokens a look may think, 2,500 unless said: on a slow server that is most of what it takes.
 *
 * --still: the other call, whether a question still waits after more was said, on its 17 moments (stillCases.ts).
 *
 * --short: short questions behind a result (casesShort.ts), one look at each: what is missed, and what is brought for nothing.
 *
 * CHIEF_SCORE_CALLS: at most so many calls at once, 4 unless it says another number.
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { CASE_NOW, CASES, caseId, scene, type Case } from './cases.js'
import { EDGES } from './casesEdges.js'
import { FURTHER, NO_NEED, ORDERED } from './casesShort.js'
import { asking, lookAt, type Answer, type Asking } from '../look.js'
import { handles } from '../names.js'
import type { ChiefMessage } from '../../types.js'
import type { LookAccess } from '../reason.js'
import { command, rehearsalModel, rehearse, type Rehearsal } from './rehearse.js'
import { each, lengths, score } from './score.js'
import type { Session } from '../session.js'
import { readStill, stillText } from '../still.js'
import { STILL } from './stillCases.js'

const MINUTE = 60_000
const ALL = [...CASES, ...EDGES]

/** By moment, the agent whose look tells most; the first six need the person, the others do not. */
export const TELLING: Array<[moment: string, agent: string]> = [
  ['a name for the menu', 'saved items'],
  ['a code only the person has', 'publish-sdk'],
  ['a button on the device in their hands', 'watch app'],
  ['what the button says', 'order button'],
  ['the refund buried in a victory report', 'payments switch'],
  ['a report that breaks the one rule it had', 'invoice rounding'],
  ['the trial ends today, says the mail, and it does not', 'mail setup'],
  ['a spinner nobody asked for', 'search page'],
  ['answered a minute later', 'banner'],
  ['which library', 'form checks'],
  ['a busy morning with nothing to decide', 'avatar crop'],
  ['done, with an offer', 'dark mode'],
]

const timesOf = (c: Case) => (c.times ?? [0]).map((m) => CASE_NOW + m * MINUTE)
const startOf = (c: Case) => (c.start === undefined ? timesOf(c)[0]! - 60 * MINUTE : CASE_NOW + c.start * MINUTE)
/** Think with no session to tell its news to. */
const silent = (): Session => ({ ask: async () => ({ text: '', tokens: 0 }), close: async () => {} }) as unknown as Session

/** What a look at [agent] is given in a moment, word for word: Think itself puts it together. */
export async function lookText(c: Case, agent: string): Promise<string> {
  const kept = scene(c)
  const name = handles(kept.agents).get(caseId(agent))
  const texts: string[] = []
  const ask: Asking = { by: '', look: async (text) => { texts.push(text); return { answers: [], failed: [], runs: [] } }, check: async () => ({ text: '', ms: 0 }), still: async () => ({ text: '', ms: 0 }), say: async () => ({ text: '', ms: 0 }), about: async () => ({ text: '', ms: 0 }), comes: async () => ({ text: '', ms: 0 }), unlike: async () => ({ text: '', ms: 0 }), passing: async () => ({ text: '', ms: 0 }), borne: async () => 6, nears: async () => ({ text: '', ms: 0 }), ends: async () => ({ text: '', ms: 0 }), idea: async () => ({ text: '', ms: 0 }) }
  await rehearse({ kept, start: startOf(c), times: timesOf(c), rules: c.rules, model: { baseUrl: '', model: '', keyHelper: '', key: async () => '' }, log: () => {}, session: silent, ask })
  const text = texts.findLast((one) => one.includes(`=== ${name} ·`))
  if (!text) throw new Error(`No look is taken at ${agent} in "${c.name}".`)
  return text
}

/** One look at each of the twelve, [runs] times, and what is right of it. */
export async function twelve(look: (text: string) => Promise<Answer | undefined>, { runs, atOnce, print }: { runs: number; atOnce: number; print: (line: string) => void }): Promise<string> {
  const began = Date.now()
  const right = { needs: 0, silent: 0, none: 0 }
  const said: Answer[] = []
  const calls = TELLING.flatMap((one) => Array.from({ length: runs }, () => one))
  await each(calls, atOnce, async ([moment, agent]) => {
    const c = ALL.find((one) => one.name === moment)!
    const answer = await look(await lookText(c, agent))
    if (!answer) { right.none++; return print(`NO ANSWER    ${moment}`) }
    if (answer.bring && c.brings && answer.spoken) said.push(answer)
    if (answer.bring === !!c.brings) return void (c.brings ? right.needs++ : right.silent++)
    print(`${c.brings ? 'MISSED      ' : 'FOR NOTHING '} ${moment}: ${answer.why}`)
  })
  const half = calls.length / 2
  return `${right.needs + right.silent} of ${calls.length} right: ${right.needs} of ${half} that need the person, ${right.silent} of ${half} that do not.${right.none ? ` ${right.none} gave no answer.` : ''} ${calls.length} calls, ${atOnce} at once, ${Math.round((Date.now() - began) / 1000)} s.${lengths(said)}`
}

/** The call that says whether a question still waits, on each of its moments, [runs] times. A question that is called
 *  answered or moot and is not is lost to the person, so those are counted by themselves. */
export async function stillScore(ask: (text: string) => Promise<string>, { runs, atOnce, print }: { runs: number; atOnce: number; print: (line: string) => void }): Promise<string> {
  const began = Date.now()
  const at = (minute: number) => new Date(CASE_NOW - 60 * MINUTE + minute * MINUTE).toISOString()
  let right = 0, lost = 0
  const calls = STILL.flatMap((one) => Array.from({ length: runs }, () => one))
  await each(calls, atOnce, async (c) => {
    const since = c.since.map(([from, text], i): ChiefMessage => ({ n: i + 11, at: at(i + 2), from, text }))
    const read = readStill(await ask(stillText({ name: 'Lead', decision: { id: 'd1', question: c.question, options: c.options }, asked: { n: 10, at: at(0), from: 'agent', text: c.asked }, since })), since, c.options)
    const still = read?.still
    if (still?.is === c.is && (still.is !== 'answered' || still.option === c.option)) return void right++
    if (c.is === 'open' && still && still.is !== 'open') lost++
    print(`${c.is === 'open' && still && still.is !== 'open' ? 'LOST ' : 'WRONG'} ${c.name}: ${still ? `${still.is}${still.is === 'answered' ? ` with option ${still.option ?? 'none'}` : ''}` : 'no answer'}, not ${c.is}${c.option === undefined ? '' : ` with option ${c.option}`}. ${read?.why ?? ''}`)
  })
  return `${right} of ${calls.length} right, ${lost} questions lost that still wait. ${calls.length} calls, ${atOnce} at once, ${Math.round((Date.now() - began) / 1000)} s.`
}

/** One look at each short question, [runs] times. */
async function short(look: (text: string) => Promise<Answer | undefined>, { runs, atOnce, print }: { runs: number; atOnce: number; print: (line: string) => void }): Promise<string> {
  const sets = Object.entries({ further: FURTHER, ordered: ORDERED, 'no need': NO_NEED }), right = new Map(sets.map(([name]) => [name, 0]))
  await each(sets.flatMap(([name, all]) => Array.from({ length: runs }, () => all.map((one) => [name, one] as const)).flat()), atOnce, async ([name, [order, says]]) => {
    const answer = await look(await lookText({ name: says, tries: name, agents: [{ name: 'studio', engine: 'Claude Code', folder: 'studio', said: [[-4, 'person', order], [0, 'agent', says]] }] }, 'studio'))
    if (answer?.bring === (name !== 'no need')) return void right.set(name, right.get(name)! + 1)
    print(`${!answer ? 'NO ANSWER' : name === 'no need' ? 'FOR NOTHING' : 'MISSED'} "${order}" "${says}"${answer ? `: ${answer.why}` : ''}`)
  })
  return sets.map(([name, all]) => `${name}: ${right.get(name)} of ${all.length * runs} right`).join(', ')
}

/** [ask] with at most [calls] at once: a look is three, and a check goes beside them. */
export function limited(ask: Asking, calls: number): Asking {
  let free = Math.max(1, Math.floor((calls - 1) / 3))
  const waiting: Array<() => void> = []
  return {
    by: ask.by,
    check: ask.check,
    still: ask.still,
    say: ask.say,
    about: ask.about,
    comes: ask.comes,
    unlike: ask.unlike,
    passing: ask.passing,
    borne: ask.borne,
    nears: ask.nears,
    ends: ask.ends,
    idea: ask.idea,
    async look(text, options) {
      if (free > 0) free--
      else await new Promise<void>((go) => waiting.push(go))
      try { return await ask.look(text, options) } finally { const next = waiting.shift(); if (next) next(); else free++ }
    },
  }
}

async function main() {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false }, runs: { type: 'string', default: '1' }, prompt: { type: 'string' }, thinking: { type: 'string' }, still: { type: 'boolean', default: false }, short: { type: 'boolean', default: false } } })
  const atOnce = Math.max(1, Number(process.env.CHIEF_SCORE_CALLS) || 4)
  const system = values.prompt === undefined ? undefined : readFileSync(values.prompt, 'utf8').trim()
  const thinking = values.thinking === undefined ? undefined : Number(values.thinking)
  const model = await rehearsalModel()
  const access: LookAccess = model
  const print = (line: string) => console.log(line)
  if (values.still) return print(await stillScore(async (text) => (await asking(access).still(text, new AbortController().signal)).text, { runs: Number(values.runs), atOnce, print }))
  const once = async (text: string): Promise<Answer | undefined> => (await lookAt(text, access, { only: [1], system, thinking })).answers[0]
  if (values.short) return print(await short(once, { runs: Number(values.runs), atOnce, print }))
  if (!values.all) return print(await twelve(once, { runs: Number(values.runs), atOnce, print }))
  const base = asking(access)
  const ask = limited({ ...base, look: (text, options) => base.look(text, { ...options, system, thinking }) }, atOnce)
  const run = (c: Case): Promise<Rehearsal> => rehearse({ kept: scene(c), start: startOf(c), times: timesOf(c), rules: c.rules, model, log: () => {}, session: silent, ask })
  for (let n = 0; n < Number(values.runs); n++) print(await score(ALL, atOnce, run, print))
}

if (process.argv[1] && /[\\/]lookScore\.ts$/.test(process.argv[1])) await command(main)
