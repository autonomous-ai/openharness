/**
 * What one thing that the person typed to an agent decided: the question that the agent's message had left to them, the answers they could have given, and
 * which of these theirs was. Chief's pick goes by it (recall.ts), and their own model learns from it (devices/harness-pro/training). Old sessions and what they
 * type while Chief is there are read the same way.
 *
 * What is wrong here teaches both something wrong, so each step may end it. They write while the agent goes on, so its latest line is mostly not the one that they
 * answer. One word says whether it is theirs at all. One thought sees the end of their talk, both sides, and says which of the agent's messages their words decide
 * something of, if any, and copies the part that they speak to (`speaksTo`). The question is written about that part by one who is not shown the answer: the pick would
 * learn from it what it can never know in time. A second thought says which option they took, that they want it in a way of their own (no option, `OWN_WAY` in
 * recall.ts), or that they answer something beside it, and then there is no decision (`answerTo`).
 *
 * Of 505 messages that one person typed 118 became a decision, 92 of them right, 10 wrong and 16 that nobody could tell; before the second thought 91, 67, 12 and 12. Single words in
 * the place of both, which is how old sessions were read, were wrong about half of the time: of 100 answers that they had made a decision of, 54 settle nothing by this reading, and where
 * they do, one in three said something else (2027-01-01).
 *
 * A form of the agent's that was answered with one of its options needs none of this, as all of it is written down there; of one that was answered in other words
 * only the second thought is asked.
 */
import { createHash } from 'node:crypto'
import { DECISION_KINDS, type Decision, type PastAnswer } from '../types.js'
import { quoted } from '../brain/describe.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, jsonIn, reason, untilFree, type LookAccess } from '../brain/reason.js'
import { proposes } from './proposes.js'
import { clip, flat } from './recall.js'

/** Which way of reading this is. Raise it when one went wrong: at the next start of Chief all that an older one brought in is taken back, on every
 *  computer of theirs, and it is done anew (past.ts). */
export const PASS = 3
/** From how sure on a word counts. */
const THEIRS = 0.5
const WORD_MS = 20_000, WRITTEN_MS = 90_000
const OPTIONS = 5, FACTS = 5, OF_A_FORM = 8
/** Of their talk: so many letters of the end of what the agent told, and of the beginning of what they wrote. */
const TOLD_CHARS = 1_200, WROTE_CHARS = 400
const THINKING = 1_800, THOUGHT_TOKENS = 2_200
const WORDS_CHARS = 300, SETTLES_CHARS = 300, FACT_CHARS = 200

/** Why there is no decision in it, for the count alone. */
export type None = 'not theirs' | 'nothing of an agent before it' | 'settles nothing' | 'leaves nothing to decide' | 'answers something else'

/** The same answer has the same id on each computer that finds it, and when it is looked at again. A form may ask several things at once. It is no `p…`, as an older Chief on another computer of
 *  theirs takes back each of these that is not its own. */
export const pastId = ({ agent, at, form }: Pick<PastAnswer, 'agent' | 'at' | 'form'>): string => `t${PASS}-${createHash('sha256').update([agent, at, form?.question].join(' ')).digest('hex').slice(0, 10)}`
/** One that an older pass brought in, by its id. What somebody put into the log by hand has none like it, and stays. */
export const isOlder = ({ id }: Pick<Decision, 'id'>): boolean => /^(?:p(?:\d+-)?|t\d+-)[0-9a-f]{10}$/.test(id) && !id.startsWith(`t${PASS}-`)

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(textOf).filter(Boolean) : [])
/** What an agent marks as its own proposal in a form. */
const RECOMMENDED = /\s*\(recommend(?:ed)?\)\s*/i

/** Until nobody talks with Chief, as the model is theirs then, or this is to stop. */
const free = (signal: AbortSignal): Promise<void> | undefined => { const until = untilFree(); return until && Promise.race([until, new Promise<void>((go) => { signal.addEventListener('abort', () => go(), { once: true }) })]) }

type Found = Pick<Decision, 'question' | 'options' | 'facts' | 'kind' | 'call' | 'proposed' | 'settles'>

type Call = Pick<Found, 'call' | 'proposed' | 'settles'>
interface Asks { access: LookAccess; signal: AbortSignal; /** For what is ours whatever they chose. */ checks: LookAccess }

/** Its one word, how sure of each. It takes no place in the line, so it waits by itself while they talk. */
async function word(name: string, told: string, among: string[], { access, signal }: Asks): Promise<number[]> {
  await free(signal)
  return chancesOf({ system: prompt(name), text: told, access, words: among, timeoutMs: WORD_MS, signal })
}
/** How long before it was, in words. */
function ago(ms: number): string {
  const seconds = Math.round(ms / 1_000)
  return seconds < 90 ? `${seconds} seconds before` : seconds < 5_400 ? `${Math.round(seconds / 60)} minutes before` : `${Math.round(seconds / 3_600)} hours before`
}
type Talk = NonNullable<PastAnswer['talk']>
/** The talk as a model is shown it, what the agent [told] in it numbered, and their words behind it. */
function laidOut(talk: Talk, { words, at }: Pick<PastAnswer, 'words' | 'at'>): { told: Talk; shown: string } {
  const told = talk.filter(({ from }) => from === 'agent')
  const lines = talk.map((its) => `${its.from === 'agent' ? `The agent, ${told.indexOf(its) + 1}` : 'The person'} (${ago(Date.parse(at) - Date.parse(its.at))}):\n${quoted(its.from === 'agent' ? its.text.slice(-TOLD_CHARS) : its.text.slice(0, WROTE_CHARS))}`)
  return { told, shown: `${lines.join('\n\n')}\n\nThe person now wrote:\n${quoted(words.slice(0, 900))}` }
}
/** The end of their talk. A computer whose Harness is older gives the last of each alone. */
const talkOf = ({ talk, said, began, at }: PastAnswer): Talk => talk ?? [...(began ? [{ from: 'person' as const, message: 0, at, text: began }] : []), { from: 'agent', message: 0, at, text: said }]

/** What their words speak to: the [nth] of what the agent told in the talk, which a model was [shown] with their words behind it. */
interface Spoken { shown: string; nth: number; message: number; said: string; began: string; part: string }
/** Which of what the agent told in their talk these words decide something of, and the [part] of it that they speak to, in the agent's own words: who writes the question is shown that, and it tells
 *  nothing of theirs. Undefined: of none, or they only ask. */
async function speaksTo(answer: PastAnswer, { access, signal }: Asks): Promise<Spoken | undefined> {
  const talk = talkOf(answer), { told, shown } = laidOut(talk, answer)
  // Once more where that cannot be read.
  for (let left = 2; left > 0; left--) {
    const its = jsonIn((await reason({ system: prompt('past-speaks'), text: shown, access, thinking: THINKING, maxTokens: THOUGHT_TOKENS, timeoutMs: WRITTEN_MS, signal, last: true })).text), does = textOf(its?.does).toLowerCase(), part = textOf(its?.part)
    if (!does) continue
    const one = told[Number(its?.message) - 1]
    if (!one || (does !== 'agrees' && does !== 'changes')) return undefined
    return { shown, nth: told.indexOf(one) + 1, message: one.message, said: one.text, began: talk.slice(0, talk.indexOf(one)).findLast(({ from }) => from === 'person')?.text ?? '', part: flat(one.text).includes(flat(part)) ? part : '' }
  }
  return undefined
}

/** Which of [options] these words take, thought over with the same talk before them. [proposes]: which one the agent proposes. */
async function answerTo({ shown, nth }: Pick<Spoken, 'shown' | 'nth'>, { question, options }: Pick<Decision, 'question' | 'options'>, proposes: () => Promise<number | undefined>, { access, signal }: Asks): Promise<Call | None> {
  const text = `${shown}\n\nThe question, written down from what the agent told in ${nth}:\n${question}\n${options.map((option, i) => `${i + 1}. ${option}`).join('\n')}`
  // Once more where that cannot be read.
  for (let left = 2; left > 0; left--) {
    const its = jsonIn((await reason({ system: prompt('past-answers'), text, access, thinking: THINKING, maxTokens: THOUGHT_TOKENS, timeoutMs: WRITTEN_MS, signal, last: true })).text), answer = String(its?.answer ?? '').trim().toLowerCase()
    if (answer === 'other') return 'answers something else'
    const call = answer === 'own' ? null : /^\d+$/.test(answer) ? Number(answer) - 1 : undefined
    if (call === undefined || (call !== null && options[call] === undefined)) continue
    const proposed = await proposes(), settles = clip(textOf(its?.settles), SETTLES_CHARS)
    return { call, ...(settles && { settles }), ...(proposed !== undefined && { proposed }) }
  }
  return 'answers something else'
}

/** A form of the agent's: what it asked and offered is written down, and what they took where they chose one of its options. */
async function ofForm({ said, words, at }: PastAnswer, { question, options: offered }: NonNullable<PastAnswer['form']>, asks: Asks): Promise<Found | None> {
  const labels = offered.map(({ label }) => label), chosen = labels.findIndex((label) => flat(label) === flat(words)), marked = labels.findIndex((label) => RECOMMENDED.test(label))
  if (labels.length < 2 || labels.length > OF_A_FORM) return 'leaves nothing to decide'
  const options = labels.map((label) => label.replace(RECOMMENDED, ' ').trim()), proposed = marked < 0 ? undefined : marked
  const lines = offered.map(({ description }, i) => (description ? `${options[i]}: ${description}` : options[i]!))
  const told = [...(said ? [said, ''] : []), `It asked: ${question}`, ...lines.map((line) => `- ${line}`)].join('\n')
  const its: Call | None = chosen >= 0 ? { call: chosen, ...(proposed !== undefined && { proposed }) }
    : await answerTo({ ...laidOut([{ from: 'agent', message: 0, at, text: told }], { words, at }), nth: 1 }, { question, options }, async () => proposed, asks)
  return typeof its === 'string' ? its : { question, options, facts: lines.filter((_, i) => offered[i]!.description).map((line) => clip(line, FACT_CHARS)), kind: 'other', ...its }
}

/** What they typed. */
async function ofWords(answer: PastAnswer, asks: Asks): Promise<Found & { message: number } | None> {
  const { words, project } = answer, { access, signal, checks } = asks
  if (!answer.said || /^[!/<]/.test(words)) return 'nothing of an agent before it'
  if ((await word('past-who', `The message:\n${quoted(words)}`, ['person', 'program'], asks))[0]! < THEIRS) return 'not theirs'
  const to = await speaksTo(answer, asks)
  if (!to) return 'settles nothing'

  const { said, began, part, message } = to
  const wrote = `${project ? `Project: ${project}\n\n` : ''}${began ? `Before, they had written:\n${quoted(began.slice(-300))}\n\n` : ''}The agent wrote:\n${quoted(said.slice(-2_500))}${part ? `\n\nThe decision is the one about this part of it:\n${quoted(part)}` : ''}`
  const asked = jsonIn((await reason({ system: prompt('past-ask'), text: wrote, access, thinking: 0, maxTokens: 600, timeoutMs: WRITTEN_MS, signal, last: true })).text)
  const question = textOf(asked?.question), options = texts(asked?.options)
  if (!question || options.length < 2 || options.length > OPTIONS || new Set(options).size < options.length) return 'leaves nothing to decide'

  const mark = typeof asked?.agent === 'number' && options[asked.agent] !== undefined ? asked.agent : undefined
  const proposed = async (): Promise<number | undefined> => { await free(signal); return proposes({ said, question, options, mark }, checks, signal, { last: true }) }
  const its = await answerTo(to, { question, options }, proposed, asks)
  if (typeof its === 'string') return its
  return { message, question, options, facts: texts(asked?.facts).slice(0, FACTS).map((fact) => clip(fact, FACT_CHARS)), kind: DECISION_KINDS.find((kind) => kind === asked?.kind) ?? 'other', ...its }
}

/** One answer of theirs as a decision, or why it is none. Rejects with LookFailed where the model gives no answer now. [checks]: where which option the agent's words
 *  propose is asked, which is ours whatever they chose. */
export async function read(answer: PastAnswer, access: LookAccess, signal: AbortSignal, checks: LookAccess = access): Promise<Decision | None> {
  const asks = { access, signal, checks }, found = await (answer.form ? ofForm(answer, answer.form, asks) : ofWords(answer, asks))
  if (typeof found === 'string') return found
  return {
    id: pastId(answer), t: answer.at, agent: answer.agent, machine: answer.machine, message: 0, ...found, spoken: '',
    // No pick was made before they answered, so there is none.
    pick: -1, why: '', by: access.model, words: clip(answer.words, WORDS_CHARS), how: 'typed', called: answer.at, imported: true,
  }
}
