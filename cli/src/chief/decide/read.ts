/**
 * What one thing that the person typed to an agent decided: the question that the agent's message had left to them, the answers they could have given, and
 * which of these theirs was. Chief's pick goes by it (recall.ts), and their own model learns from it (devices/harness-pro/training).
 *
 * What is wrong here teaches both something wrong, so each step may end it. First two single words, whether it is theirs at all and whether it settles
 * anything: with most it ends there. Then the question is written by one who is not shown the answer: the pick would learn from it what it can never
 * know in time. Then one word says which option their answer takes, and another, asked on its own, whether it really says that. Where they are not sure
 * it is read twice more, with thought and the options in opposite orders, and counts where both say the same. A form of the agent's needs none of this:
 * its question, its options and what they took are written down there.
 *
 * Of 16,125 answers that one person had typed it made 2,439 decisions. Where the last word was sure, a model of theirs had 85 in 100 right of those it had
 * never seen; where it was not, 57: so that is kept with each (`Decision.read`).
 */
import { createHash } from 'node:crypto'
import { DECISION_KINDS, type Decision, type PastAnswer } from '../types.js'
import { quoted } from '../brain/describe.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, jsonIn, reason, untilFree, type LookAccess } from '../brain/reason.js'
import { proposes } from './proposes.js'
import { clip, laid, letterOf } from './recall.js'

/** Which way of reading this is. Raise it when one went wrong: at the next start of Chief all that an older one brought in is taken back, on every
 *  computer of theirs, and it is done anew (past.ts). */
export const PASS = 2
/** From how sure on a word counts. */
const THEIRS = 0.5, SETTLES = 0.5, WHICH = 0.7, SAYS_SO = 0.8
/** Of a hundred, for one that thought about it. */
const THOUGHT_SURE = 60
const WORD_MS = 20_000, WRITTEN_MS = 90_000
const THINKING = 1_500
const OPTIONS = 5, FACTS = 5, OF_A_FORM = 8
const WORDS_CHARS = 300, FACT_CHARS = 200

/** Why there is no decision in it, for the count alone. */
export type None = 'not theirs' | 'nothing of an agent before it' | 'settles nothing' | 'leaves nothing to decide' | 'takes none of the options' | 'not sure what it takes' | 'a form, answered in other words'

/** Text without what does not tell two of them apart. */
export const flat = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** The same answer has the same id on each computer that finds it, and when it is looked at again. A form may ask several things at once. */
export const pastId = ({ agent, at, form }: Pick<PastAnswer, 'agent' | 'at' | 'form'>, pass = PASS): string => `p${pass}-${createHash('sha256').update([agent, at, form?.question].join(' ')).digest('hex').slice(0, 10)}`
/** One that an older pass brought in, by its id. What somebody put into the log by hand has none like it, and stays. */
export const isOlder = ({ id }: Pick<Decision, 'id'>): boolean => /^p(?:\d+-)?[0-9a-f]{10}$/.test(id) && !id.startsWith(`p${PASS}-`)

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean) : [])
/** What an agent marks as its own proposal in a form. */
const RECOMMENDED = /\s*\(recommend(?:ed)?\)\s*/i

/** Until nobody talks with Chief, as the model is theirs then, or this is to stop. */
const free = (signal: AbortSignal): Promise<void> | undefined => { const until = untilFree(); return until && Promise.race([until, new Promise<void>((go) => { signal.addEventListener('abort', () => go(), { once: true }) })]) }

type Found = Pick<Decision, 'question' | 'options' | 'facts' | 'kind' | 'call' | 'read' | 'proposed'>

/** A form of the agent's: all of it is written down. */
function ofForm({ words }: PastAnswer, { question, options }: NonNullable<PastAnswer['form']>): Found | None {
  const labels = options.map(({ label }) => label), call = labels.findIndex((label) => flat(label) === flat(words)), marked = labels.findIndex((label) => RECOMMENDED.test(label))
  const bare = (label: string): string => label.replace(RECOMMENDED, ' ').trim()
  if (call < 0 || labels.length < 2 || labels.length > OF_A_FORM) return 'a form, answered in other words'
  const facts = options.filter(({ description }) => description).map(({ label, description }) => clip(`${bare(label)}: ${description}`, FACT_CHARS))
  return { question, options: labels.map(bare), facts, kind: 'other', call, read: 1, ...(marked >= 0 && { proposed: marked }) }
}

/** What they typed. */
async function ofWords({ said, words, began, project }: PastAnswer, access: LookAccess, signal: AbortSignal): Promise<Found | None> {
  if (!said || /^[!/<]/.test(words)) return 'nothing of an agent before it'
  /** Its one word, how sure of each. It takes no place in the line, so it waits by itself while they talk. */
  const word = async (name: string, told: string, among: string[]): Promise<number[]> => { await free(signal); return chancesOf({ system: prompt(name), text: told, access, words: among, timeoutMs: WORD_MS, signal }) }
  const writes = async (name: string, told: string, thinking: number, room: number): Promise<Record<string, unknown> | undefined> =>
    jsonIn((await reason({ system: prompt(name), text: told, access, thinking, maxTokens: thinking + room, timeoutMs: WRITTEN_MS, signal, last: true })).text)
  /** So much of the end of the agent's message, and of the beginning of theirs. */
  const both = (ofSaid: number, ofWords: number, between = ''): string => `The agent wrote:\n${quoted(said.slice(-ofSaid))}\n\n${between}The owner answered:\n${quoted(words.slice(0, ofWords))}`
  const before = began ? `Before, they had written:\n${quoted(began.slice(-300))}\n\n` : ''

  if ((await word('past-who', `The message:\n${quoted(words)}`, ['person', 'program']))[0]! < THEIRS) return 'not theirs'
  if ((await word('past-settles', both(1_800, 600), ['decides', 'other']))[0]! < SETTLES) return 'settles nothing'

  const asked = await writes('past-ask', `${project ? `Project: ${project}\n\n` : ''}${before}The agent wrote:\n${quoted(said.slice(-2_500))}`, 0, 600)
  const question = text(asked?.question), options = texts(asked?.options)
  if (!question || options.length < 2 || options.length > OPTIONS || new Set(options).size < options.length) return 'leaves nothing to decide'
  const put = (among: string[]): string => `The question: ${question}\nOptions:\n${laid(among)}\n\n`

  const isSo = async (option: number): Promise<number> =>
    (await word('past-so', `${both(2_000, 900)}\n\nPut down as\nthe question: ${question}\ndecided: ${options[option]}\nand not: ${options.filter((_, i) => i !== option).join(' / ')}`, ['yes', 'no']))[0]!
  /** With thought: the option it says, by its place in [options]. */
  const again = async (order: number[]): Promise<number | undefined> => {
    const told = await writes('past-again', before + both(2_300, 1_200, put(order.map((option) => options[option]!))), THINKING, 500), named = text(told?.option).toUpperCase()
    return named !== 'NONE' && typeof told?.sure === 'number' && told.sure >= THOUGHT_SURE ? order[named.charCodeAt(0) - 65] : undefined
  }

  const each = await word('past-which', both(900, words.length, put(options)), [...options.map((_, i) => letterOf(i).toLowerCase()), '0'])
  let call: number | undefined = each.indexOf(Math.max(...each))
  if (call === options.length) return 'takes none of the options'
  let read = each[call]! >= WHICH ? await isSo(call) : 0
  if (read < SAYS_SO) {
    const order = options.map((_, option) => option), first = await again(order)
    call = first !== undefined && first === await again([...order].reverse()) ? first : undefined
    read = call === undefined ? 0 : await isSo(call)
    if (call === undefined || read < SAYS_SO) return 'not sure what it takes'
  }
  const mark = typeof asked?.agent === 'number' && options[asked.agent] !== undefined ? asked.agent : undefined
  await free(signal)
  const proposed = await proposes({ said, question, options, mark }, access, signal)
  return {
    question, options, facts: texts(asked?.facts).slice(0, FACTS).map((fact) => clip(fact, FACT_CHARS)), kind: DECISION_KINDS.find((kind) => kind === asked?.kind) ?? 'other',
    call, read: Math.floor(read * 1_000) / 1_000, ...(proposed !== undefined && { proposed }),
  }
}

/** One answer of theirs as a decision, or why it is none. Rejects with LookFailed where the model gives no answer now. */
export async function read(answer: PastAnswer, access: LookAccess, signal: AbortSignal): Promise<Decision | None> {
  const found = answer.form ? ofForm(answer, answer.form) : await ofWords(answer, access, signal)
  if (typeof found === 'string') return found
  return {
    id: pastId(answer), t: answer.at, agent: answer.agent, machine: answer.machine, message: 0, ...found, spoken: '',
    // No pick was made before they answered, so there is none.
    pick: -1, why: '', by: access.model, words: clip(answer.words, WORDS_CHARS), how: 'typed', called: answer.at, imported: true,
  }
}
