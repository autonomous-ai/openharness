/**
 * What one thing that the person typed to an agent decided: the question that the agent's message had left to them, the answers they could have given, and
 * which of these theirs was. Chief's pick goes by it (recall.ts), and their own model learns from it (devices/harness-pro/training).
 *
 * What is wrong here teaches both something wrong, so each step may end it. First two single words, whether it is theirs at all and whether it settles
 * anything: with most it ends there. Then the question is written by one who is not shown the answer: the pick would learn from it what it can never
 * know in time. Then one word says which option their answer takes, and another, asked on its own, whether it really says that. Two thoughts about each of
 * these took more than half of the model's time, and found one decision in four, the less sure ones (2026-12-30).
 *
 * Where they took none of the options for sure it is written down what they want in place of them, and whether the agent could have gone ahead with what it
 * proposed: then that is their call, and else it is one with no option, a way of their own (`OWN_WAY` in recall.ts). The same last word says whether they really
 * said that. Of 40 that it called fine a person found 27 that had gone along with the proposal, 8 that said nothing of it and 5 against it; of 38 that it called
 * wrong 26 were against it, 10 said nothing and 2 had gone along (2026-12-31).
 *
 * What they type while Chief is there is read with the end of their talk in view, both sides (`speaksTo`). They write while the agent goes on, so its latest line is mostly not the one that they
 * answer: read as an answer to that, 32 of 84 were right. One thought says first which of its last eight messages their words decide something of, if any, and copies the part that they speak to: the
 * question is written about that part, and it holds no word of theirs. Of 80 messages of one person that had no part in making this, 16 became a decision, 15 of them right; of 204 that had, 56
 * and 51, nearly half of them missed before (2027-01-01). Old sessions are read without it: there an answer mostly follows the end of a turn, and 38 of 48 were right.
 *
 * A form of the agent's that was answered with one of its options needs none of this, as all of it is written down there; one that was answered in other words is
 * read like what they typed.
 *
 * Of 16,125 answers that one person had typed 6,493 settle something, and 2,439 of these took an option. Where the last word was sure, a model of theirs had
 * 85 in 100 right of those it had never seen; where it was not, 57: so that is kept with each (`Decision.read`).
 */
import { createHash } from 'node:crypto'
import { DECISION_KINDS, type Decision, type PastAnswer } from '../types.js'
import { quoted } from '../brain/describe.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, jsonIn, reason, untilFree, type LookAccess } from '../brain/reason.js'
import { proposes } from './proposes.js'
import { clip, flat, laid, letterOf } from './recall.js'

/** Which way of reading this is. Raise it when one went wrong: at the next start of Chief all that an older one brought in is taken back, on every
 *  computer of theirs, and it is done anew (past.ts). */
export const PASS = 2
/** Which look back this is. Raise what stands behind the dot when more of what they answered makes a decision than before: everything is looked at again, and
 *  what is there stays. A new pass would take it all back, also where an older Chief is on another computer of theirs. */
export const LOOK = `${PASS}.1`
/** From how sure on a word counts. */
const THEIRS = 0.5, SETTLES = 0.5, WHICH = 0.7, SAYS_SO = 0.8
const WORD_MS = 20_000, WRITTEN_MS = 90_000
const OPTIONS = 5, FACTS = 5, OF_A_FORM = 8
/** Of their talk: so many letters of the end of what the agent told, and of the beginning of what they wrote. */
const TOLD_CHARS = 1_200, WROTE_CHARS = 400
const THINKING = 1_800, SPEAKS_TOKENS = 2_200
const WORDS_CHARS = 300, FACT_CHARS = 200
const OWN_TOKENS = 200

/** Why there is no decision in it, for the count alone. */
export type None = 'not theirs' | 'nothing of an agent before it' | 'settles nothing' | 'leaves nothing to decide' | 'takes none of the options' | 'not sure what it takes'

/** The same answer has the same id on each computer that finds it, and when it is looked at again. A form may ask several things at once. */
export const pastId = ({ agent, at, form }: Pick<PastAnswer, 'agent' | 'at' | 'form'>, pass = PASS): string => `p${pass}-${createHash('sha256').update([agent, at, form?.question].join(' ')).digest('hex').slice(0, 10)}`
/** The same of what they typed to an agent that Chief followed (past.ts). Until 2027-01-01 those had an id of a look back's, and were read as an answer to what the agent had told last:
 *  32 in 84 were right. Its form is none that an older Chief on another computer takes back. */
export const typedId = (answer: Pick<PastAnswer, 'agent' | 'at'>): string => `t2-${pastId(answer).split('-')[1]!}`
/** One that an older pass brought in, by its id. What somebody put into the log by hand has none like it, and stays. */
export const isOlder = ({ id, message }: Pick<Decision, 'id' | 'message'>): boolean => /^p(?:\d+-)?[0-9a-f]{10}$/.test(id) && (message > 0 || !id.startsWith(`p${PASS}-`))

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(textOf).filter(Boolean) : [])
/** What an agent marks as its own proposal in a form. */
const RECOMMENDED = /\s*\(recommend(?:ed)?\)\s*/i

/** Until nobody talks with Chief, as the model is theirs then, or this is to stop. */
const free = (signal: AbortSignal): Promise<void> | undefined => { const until = untilFree(); return until && Promise.race([until, new Promise<void>((go) => { signal.addEventListener('abort', () => go(), { once: true }) })]) }

type Found = Pick<Decision, 'question' | 'options' | 'facts' | 'kind' | 'call' | 'read' | 'proposed'>

type Call = Pick<Found, 'call' | 'read' | 'proposed'>
interface Asks { access: LookAccess; signal: AbortSignal; /** For what is ours whatever they chose. */ checks: LookAccess }

/** Its one word, how sure of each. It takes no place in the line, so it waits by itself while they talk. */
async function word(name: string, told: string, among: string[], { access, signal }: Asks): Promise<number[]> {
  await free(signal)
  return chancesOf({ system: prompt(name), text: told, access, words: among, timeoutMs: WORD_MS, signal })
}
/** So much of the end of the agent's message, and of the beginning of theirs. */
const both = (said: string, words: string, ofSaid: number, ofWords: number, between = ''): string => `The agent wrote:\n${quoted(said.slice(-ofSaid))}\n\n${between}The owner answered:\n${quoted(words.slice(0, ofWords))}`

/** How long before it was, in words. */
function ago(ms: number): string {
  const seconds = Math.round(ms / 1_000)
  return seconds < 90 ? `${seconds} seconds before` : seconds < 5_400 ? `${Math.round(seconds / 60)} minutes before` : `${Math.round(seconds / 3_600)} hours before`
}
/** Which of what the agent told in their [talk] these words decide something of, and the [part] of it that they speak to, in the agent's own words: who writes the question is shown that, and it tells
 *  nothing of theirs. Undefined: of none, or they only ask. */
async function speaksTo({ talk, words, at }: Pick<PastAnswer, 'words' | 'at'> & { talk: NonNullable<PastAnswer['talk']> }, { access, signal }: Asks): Promise<{ message: number; said: string; began: string; part: string; changes: boolean } | undefined> {
  const told = talk.filter(({ from }) => from === 'agent')
  const lines = talk.map((its) => `${its.from === 'agent' ? `The agent, ${told.indexOf(its) + 1}` : 'The person'} (${ago(Date.parse(at) - Date.parse(its.at))}):\n${quoted(its.from === 'agent' ? its.text.slice(-TOLD_CHARS) : its.text.slice(0, WROTE_CHARS))}`)
  const text = `${lines.join('\n\n')}\n\nThe person now wrote:\n${quoted(words.slice(0, 900))}`
  // Once more where that cannot be read.
  for (let left = 2; left > 0; left--) {
    const its = jsonIn((await reason({ system: prompt('past-speaks'), text, access, thinking: THINKING, maxTokens: SPEAKS_TOKENS, timeoutMs: WRITTEN_MS, signal, last: true })).text), does = textOf(its?.does).toLowerCase(), part = textOf(its?.part)
    if (!does) continue
    const one = told[Number(its?.message) - 1]
    if (!one || (does !== 'agrees' && does !== 'changes')) return undefined
    return { message: one.message, said: one.text, began: talk.slice(0, talk.indexOf(one)).findLast(({ from }) => from === 'person')?.text ?? '', part: flat(one.text).includes(flat(part)) ? part : '', changes: does === 'changes' }
  }
  return undefined
}

/** What they want in place of the options, and whether the agent could have gone ahead with what it [offers]. Undefined: their words do not say. */
async function ownWay(said: string, words: string, question: string, offers: string | undefined, { access, signal }: Asks): Promise<{ decided: string; isFine: boolean } | undefined> {
  const told = `The end of the agent's message:\n${quoted(said.slice(-1_800))}\n\nThe question it left: ${question}\nIt would answer: ${offers ?? 'nothing, it leaves this open'}\n\nThe owner wrote back:\n${quoted(words.slice(0, 900))}`
  // Once more where that cannot be read.
  for (let left = 2; left > 0; left--) {
    const its = jsonIn((await reason({ system: prompt('past-own'), text: told, access, thinking: 0, maxTokens: OWN_TOKENS, timeoutMs: WRITTEN_MS, signal, last: true })).text)
    const decided = textOf(its?.decided), says = textOf(its?.word).toLowerCase()
    if (its && (!decided || says === 'unknown')) return undefined
    if (says === 'fine' || says === 'wrong') return { decided, isFine: says === 'fine' }
  }
  return undefined
}

/** Which of [options] their words take, or none of them. [proposes]: which one the agent proposes, asked once. */
async function callOf(said: string, words: string, { question, options }: Pick<Decision, 'question' | 'options'>, proposes: () => Promise<number | undefined>, asks: Asks): Promise<Call | None> {
  /** How sure it is that their words say this. */
  const soFor = async (decided: string, not: string[]): Promise<number> => (await word('past-so', `${both(said, words, 2_000, 900)}\n\nPut down as\nthe question: ${question}\ndecided: ${decided}\nand not: ${not.join(' / ')}`, ['yes', 'no'], asks))[0] ?? 0
  const found = (call: number | null, read: number, proposed: number | undefined): Call => ({ call, read: Math.floor(read * 1_000) / 1_000, ...(proposed !== undefined && { proposed }) })
  const without = (call: number): string[] => options.filter((_, i) => i !== call)

  const each = await word('past-which', both(said, words, 900, words.length, `The question: ${question}\nOptions:\n${laid(options)}\n\n`), [...options.map((_, i) => letterOf(i).toLowerCase()), '0'], asks)
  const call = each.indexOf(Math.max(...each))
  if (call < options.length && each[call]! >= WHICH) {
    const read = await soFor(options[call]!, without(call))
    if (read >= SAYS_SO) return found(call, read, await proposes())
  }
  const proposed = await proposes(), offers = proposed === undefined ? undefined : options[proposed], own = await ownWay(said, words, question, offers, asks)
  if (!own) return 'takes none of the options'
  const taken = own.isFine && offers !== undefined ? proposed! : null, read = await soFor(own.decided, taken === null ? options : without(taken))
  return read < SAYS_SO ? 'not sure what it takes' : found(taken, read, proposed)
}

/** A form of the agent's: what it asked and offered is written down, and what they took where they chose one of its options. */
async function ofForm({ said, words }: PastAnswer, { question, options: offered }: NonNullable<PastAnswer['form']>, asks: Asks): Promise<Found | None> {
  const labels = offered.map(({ label }) => label), chosen = labels.findIndex((label) => flat(label) === flat(words)), marked = labels.findIndex((label) => RECOMMENDED.test(label))
  if (labels.length < 2 || labels.length > OF_A_FORM) return 'leaves nothing to decide'
  const options = labels.map((label) => label.replace(RECOMMENDED, ' ').trim()), proposed = marked < 0 ? undefined : marked
  const lines = offered.map(({ description }, i) => (description ? `${options[i]}: ${description}` : options[i]!))
  const its: Call | None = chosen >= 0 ? { call: chosen, read: 1, ...(proposed !== undefined && { proposed }) }
    : await callOf([...(said ? [said, ''] : []), `It asked: ${question}`, ...lines.map((line) => `- ${line}`)].join('\n'), words, { question, options }, async () => proposed, asks)
  return typeof its === 'string' ? its : { question, options, facts: lines.filter((_, i) => offered[i]!.description).map((line) => clip(line, FACT_CHARS)), kind: 'other', ...its }
}

/** What they typed. */
async function ofWords({ words, project, at, talk, ...last }: PastAnswer, asks: Asks): Promise<Found & { message?: number } | None> {
  if (!last.said || /^[!/<]/.test(words)) return 'nothing of an agent before it'
  if ((await word('past-who', `The message:\n${quoted(words)}`, ['person', 'program'], asks))[0]! < THEIRS) return 'not theirs'
  const to = talk && await speaksTo({ talk, words, at }, asks), { said, began } = to ?? last
  if (talk ? !to : (await word('past-settles', both(said, words, 1_800, 600), ['decides', 'other'], asks))[0]! < SETTLES) return 'settles nothing'

  const { access, signal, checks } = asks
  const wrote = `${project ? `Project: ${project}\n\n` : ''}${began ? `Before, they had written:\n${quoted(began.slice(-300))}\n\n` : ''}The agent wrote:\n${quoted(said.slice(-2_500))}${to?.part ? `\n\nThe decision is the one about this part of it:\n${quoted(to.part)}` : ''}`
  const asked = jsonIn((await reason({ system: prompt('past-ask'), text: wrote, access, thinking: 0, maxTokens: 600, timeoutMs: WRITTEN_MS, signal, last: true })).text)
  const question = textOf(asked?.question), options = texts(asked?.options)
  if (!question || options.length < 2 || options.length > OPTIONS || new Set(options).size < options.length) return 'leaves nothing to decide'

  const mark = typeof asked?.agent === 'number' && options[asked.agent] !== undefined ? asked.agent : undefined
  const its = await callOf(said, words, { question, options }, async () => { await free(signal); return proposes({ said, question, options, mark }, checks, signal, { last: true }) }, asks)
  if (typeof its === 'string') return its
  // They want it otherwise and this is just what the agent had proposed, or they go along and this is a way of their own: the question is of something else.
  if (to && (to.changes ? its.call === its.proposed : its.call === null)) return 'not sure what it takes'
  return { ...(to && { message: to.message }), question, options, facts: texts(asked?.facts).slice(0, FACTS).map((fact) => clip(fact, FACT_CHARS)), kind: DECISION_KINDS.find((kind) => kind === asked?.kind) ?? 'other', ...its }
}

/** One answer of theirs as a decision, or why it is none. Rejects with LookFailed where the model gives no answer now. [checks]: where which option the agent's words
 *  propose is asked, which is ours whatever they chose. */
export async function read(answer: PastAnswer, access: LookAccess, signal: AbortSignal, checks: LookAccess = access): Promise<Decision | None> {
  const asks = { access, signal, checks }, found = await (answer.form ? ofForm(answer, answer.form, asks) : ofWords(answer, asks))
  if (typeof found === 'string') return found
  return {
    id: answer.talk ? typedId(answer) : pastId(answer), t: answer.at, agent: answer.agent, machine: answer.machine, message: 0, ...found, spoken: '',
    // No pick was made before they answered, so there is none.
    pick: -1, why: '', by: access.model, words: clip(answer.words, WORDS_CHARS), how: 'typed', called: answer.at, imported: true,
  }
}
