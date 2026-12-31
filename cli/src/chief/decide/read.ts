/**
 * What one answer that the person typed to an agent decided: each question that the agent's message had left to them, the answers they could have given, and which
 * of these theirs was. Chief's pick goes by it (recall.ts), and their own model learns from it (devices/harness-pro/training).
 *
 * What is wrong here teaches both something wrong, so each step may end it. One word says whether the person wrote it, and one, asked of the agent's message alone,
 * whether that waits for them at all. Then its questions are written, up to four, by one who is not shown the answer: the pick would learn from it what it can never
 * know in time. Of each it is then thought about what their words settle: an option, a way of their own (`OWN_WAY` in recall.ts), or nothing. What settles it counts
 * where three such thoughts come to the same.
 *
 * Until 2026-12-31 one question was written for each message, though it may leave three, and one word said which option their answer took. Held against 161 questions
 * that a stronger model had read one by one, and on which no wording was tried before: such a word settled 43 and had 33 right, one thought 49 and 36, and three that
 * agree 39 and 35. There are more old answers than their model needs, so it learns from the clean ones.
 *
 * A form of the agent's that was answered with one of its options needs none of this, as all of it is written down there; of one that was answered in other words it
 * is thought about what these settle.
 */
import { createHash } from 'node:crypto'
import { DECISION_KINDS, type Decision, type PastAnswer } from '../types.js'
import { quoted } from '../brain/describe.js'
import { prompt } from '../brain/prompts.js'
import { chancesOf, jsonIn, reason, untilFree, type LookAccess } from '../brain/reason.js'
import { proposes } from './proposes.js'
import { clip, laid, letterOf } from './recall.js'

/** Which way of reading this is, and which look back (past.ts). Raise it when one went wrong, or more of what they answered makes a decision than before: everything is
 *  read once more, and what an older one brought in goes as its answer is read anew. */
export const LOOK = '3'
/** From how sure on a word counts. */
const SURE = 0.5
const WORD_MS = 20_000, WRITTEN_MS = 90_000
const QUESTIONS = 4, OPTIONS = 5, FACTS = 5, OF_A_FORM = 8
/** The end of the agent's message, and the beginning of their words. */
const SAID_CHARS = 2_500, TOLD_CHARS = 900
const WORDS_CHARS = 300, FACT_CHARS = 200
const ASKS_TOKENS = 1_100, THINKING = 2_600, TAKES_TOKENS = 3_000
/** So often it is thought about what their words settle before that counts. */
const READINGS = 3
/** A line of theirs with so many letters that stands in the agent's message was pasted out of it. */
const PASTED = 25

/** Why there is no decision in it, for the count alone. */
export type None = 'not theirs' | 'nothing of an agent before it' | 'leaves nothing to decide' | 'settles nothing'

/** Text without what does not tell two of them apart. */
export const flat = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** Which answer it is: the same on each computer that finds it, and when it is looked at again. A form may ask several things at once. */
export const markOf = ({ agent, at, form }: Pick<PastAnswer, 'agent' | 'at' | 'form'>): string => createHash('sha256').update([agent, at, form?.question].join(' ')).digest('hex').slice(0, 10)
/** The decision on the question at [place] of those that its message left, from 0. A Chief of before 2026-12-31 on another computer of theirs takes back whatever has an id like its own, with no
 *  place behind it. */
export const pastId = (answer: Pick<PastAnswer, 'agent' | 'at' | 'form'>, place: number): string => `p${LOOK}-${markOf(answer)}-${place}`
/** The answer that a decision was read out of (`markOf`), and whether an older way of reading did it. Undefined for what somebody put into the log by hand. */
export function readFrom({ id }: Pick<Decision, 'id'>): { mark: string; isOlder: boolean } | undefined {
  const [, look, mark] = /^p(?:(\d+)-)?([0-9a-f]{10})(?:-\d)?$/.exec(id) ?? []
  return mark === undefined ? undefined : { mark, isOlder: look !== LOOK }
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean) : [])
/** What an agent marks as its own proposal in a form. */
const RECOMMENDED = /\s*\(recommend(?:ed)?\)\s*/i

/** Until nobody talks with Chief, as the model is theirs then, or this is to stop. */
const free = (signal: AbortSignal): Promise<void> | undefined => { const until = untilFree(); return until && Promise.race([until, new Promise<void>((go) => { signal.addEventListener('abort', () => go(), { once: true }) })]) }

interface Asks { access: LookAccess; signal: AbortSignal; /** For what is ours whatever they chose. */ checks: LookAccess }

/** A question that the message left to them. */
interface Left extends Pick<Decision, 'question' | 'options' | 'facts' | 'kind'> { /** The option that the agent leans to, by who wrote these down. */ agent?: number }
/** What their words say about one: an option, a way of their own, that they want to know more first, or nothing. */
type Takes = number | 'own' | 'back' | 'none'
/** [place]: of the question among those that the message left. */
interface Answered extends Left { place: number; takes: Takes }

/** Its one word, how sure of the first of [among]. It takes no place in the line, so it waits by itself while they talk. */
async function word(name: string, told: string, among: string[], { access, signal }: Asks): Promise<number> {
  await free(signal)
  return (await chancesOf({ system: prompt(name), text: told, access, words: among, timeoutMs: WORD_MS, signal }))[0]!
}

/** Their words, with what they pasted out of the agent's message marked: they write their answer behind it. */
function marked(words: string, said: string): string {
  const its = flat(said)
  return words.split(/\r?\n| \/\/ /).map((line) => { const plain = flat(line); return plain.length >= PASTED && its.includes(plain) ? `(the agent's words) ${line}` : line }).join('\n')
}

/** What [words] say about one question of [said]. An answer that settles it is thought about three times and counts where the same comes out each time: what one reading
 *  settled was wrong for one in four, what three agree on for one in ten. Undefined: another thing came out, or it could not be read, twice. */
async function takesOf(said: string, words: string, { question, options, agent }: Left, { access, signal }: Asks): Promise<Takes | undefined> {
  const told = `The end of the agent's message:\n${quoted(said.slice(-SAID_CHARS))}\n\nThe question it left: ${question}\nOptions:\n${laid(options)}\nThe agent leans to ${agent === undefined ? 'none' : letterOf(agent)}.\n\nThe person wrote:\n${quoted(words.slice(0, TOLD_CHARS))}`
  const think = async (): Promise<Takes | undefined> => {
    const its = jsonIn((await reason({ system: prompt('past-takes'), text: told, access, thinking: THINKING, maxTokens: TAKES_TOKENS, timeoutMs: WRITTEN_MS, signal, last: true })).text)
    const takes = text(its?.takes).toLowerCase(), option = options.findIndex((_, i) => letterOf(i).toLowerCase() === takes)
    return option >= 0 ? option : takes === 'own' || takes === 'back' || takes === 'none' ? takes : undefined
  }
  const first = await think() ?? await think()
  if (first === undefined || first === 'back' || first === 'none') return first
  for (let n = 1; n < READINGS; n++) if ((await think() ?? await think()) !== first) return undefined
  return first
}

/** A form of the agent's: what it asked and offered is written down, and what they took where they chose one of its options. */
async function ofForm({ said, words }: PastAnswer, { question, options: offered }: NonNullable<PastAnswer['form']>, asks: Asks): Promise<Answered[] | None> {
  const labels = offered.map(({ label }) => label), chosen = labels.findIndex((label) => flat(label) === flat(words)), leans = labels.findIndex((label) => RECOMMENDED.test(label))
  if (labels.length < 2 || labels.length > OF_A_FORM) return 'leaves nothing to decide'
  const options = labels.map((label) => label.replace(RECOMMENDED, ' ').trim()), lines = offered.map(({ description }, i) => (description ? `${options[i]}: ${description}` : options[i]!))
  const left: Left = { question, options, facts: lines.filter((_, i) => offered[i]!.description).map((line) => clip(line, FACT_CHARS)), kind: 'other', ...(leans >= 0 && { agent: leans }) }
  // A line of the form in their words is what they take, and is not marked.
  const takes = chosen >= 0 ? chosen : await takesOf([...(said ? [said, ''] : []), `It asked: ${question}`, ...lines.map((line) => `- ${line}`)].join('\n'), marked(words, said), left, asks)
  return takes === undefined ? [] : [{ ...left, place: 0, takes }]
}

/** What they typed. */
async function ofWords({ said, words, began, project }: PastAnswer, asks: Asks): Promise<Answered[] | None> {
  if (!said || /^[!/<]/.test(words)) return 'nothing of an agent before it'
  if (await word('past-who', `The message:\n${quoted(words)}`, ['person', 'program'], asks) < SURE) return 'not theirs'
  const wrote = `The agent wrote:\n${quoted(said.slice(-SAID_CHARS))}`
  if (await word('past-waits', wrote, ['waits', 'goes'], asks) < SURE) return 'leaves nothing to decide'

  const { access, signal } = asks
  const before = `${project ? `Project: ${project}\n\n` : ''}${began ? `Before, they had written:\n${quoted(began.slice(-300))}\n\n` : ''}`
  const asked = jsonIn((await reason({ system: prompt('past-asks'), text: before + wrote, access, thinking: 0, maxTokens: ASKS_TOKENS, timeoutMs: WRITTEN_MS, signal, last: true })).text)
  const lefts = (Array.isArray(asked?.questions) ? asked.questions as Array<Record<string, unknown> | null> : []).flatMap((one): Left[] => {
    const question = text(one?.question), options = texts(one?.options), agent = one?.agent
    if (!question || options.length < 2 || options.length > OPTIONS || new Set(options).size < options.length) return []
    return [{ question, options, facts: texts(one?.facts).slice(0, FACTS).map((fact) => clip(fact, FACT_CHARS)), kind: DECISION_KINDS.find((kind) => kind === one?.kind) ?? 'other', ...(typeof agent === 'number' && options[agent] !== undefined && { agent }) }]
  }).slice(0, QUESTIONS)
  if (!lefts.length) return 'leaves nothing to decide'

  const theirs = marked(words, said), found: Answered[] = []
  for (const [place, left] of lefts.entries()) {
    const takes = await takesOf(said, theirs, left, asks)
    if (takes !== undefined) found.push({ ...left, place, takes })
  }
  return found
}

/** What they settled, as decisions. Which option the agent proposes is asked of these alone, as most answers settle none of the questions. */
async function decisionsOf(answer: PastAnswer, all: Answered[], { access, checks, signal }: Asks): Promise<Decision[]> {
  const found: Decision[] = []
  for (const { place, takes, agent, ...left } of all) {
    if (takes === 'back' || takes === 'none') continue
    if (!answer.form) await free(signal)
    // A form says itself which one that is.
    const proposed = answer.form ? agent : await proposes({ ...left, said: answer.said, mark: agent }, checks, signal)
    found.push({
      id: pastId(answer, place), t: answer.at, agent: answer.agent, machine: answer.machine, message: 0, ...left, call: takes === 'own' ? null : takes, ...(proposed !== undefined && { proposed }), spoken: '',
      // No pick was made before they answered, so there is none.
      pick: -1, why: '', by: access.model, words: clip(answer.words, WORDS_CHARS), how: 'typed', called: answer.at, imported: true,
    })
  }
  return found
}

/** One answer of theirs as the decisions in it, or why there are none. Rejects with LookFailed where the model gives no answer now. [checks]: where which option the agent's
 *  words propose is asked, which is ours whatever they chose. */
export async function read(answer: PastAnswer, access: LookAccess, signal: AbortSignal, checks: LookAccess = access): Promise<Decision[] | None> {
  const asks = { access, signal, checks }, answered = await (answer.form ? ofForm(answer, answer.form, asks) : ofWords(answer, asks))
  if (typeof answered === 'string') return answered
  const found = await decisionsOf(answer, answered, asks)
  return found.length ? found : 'settles nothing'
}
