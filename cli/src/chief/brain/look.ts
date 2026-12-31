/**
 * One agent looked at on its own the moment it stops: the model is asked three times side by side, each time with room
 * to think, whether this is the person's to decide. How many of the three would bring it tells how sure it is
 * (measured on 99 real moments, 2026-12-29: one quick call without thinking caught 33 of 44, three with it 43).
 */
import { createHash } from 'node:crypto'
import { DECISION_KINDS, type DecisionKind, type Step } from '../types.js'
import { prompt } from './prompts.js'
import { jsonIn, type LookAccess, LookFailed, oddsOf, reason, type Reasoning, untilFree } from './reason.js'
import { flat } from './describe.js'
import { content, plain, tongueOf, type Tongue } from './heard.js'
import { brokenCard, withoutAnother } from './oneMatter.js'
import { asSaid } from './sound.js'

export { AT_ONCE, LookFailed, type LookAccess } from './reason.js'

const NEEDS = ['choice', 'hands', 'forbidden', 'circles', 'loss', 'stands', 'none'] as const
export type Need = (typeof NEEDS)[number]

/** What one look makes of an agent. All after `why` is there only when it would bring it. */
export interface Answer {
  /** What the agent's last message leaves for the person to settle; empty for nothing. */
  asks: string
  if_silent: string
  /** Each way the message leaves open, as its agent names it. */
  ways?: string[]
  /** What it needs the person for. */
  need: Need
  /** The person's words that still forbid the act. */
  forbidden_by: string
  /** The two short sentences for a warning. The sources are kept separately. */
  action?: string
  instruction?: string
  /** The agent's own words confirming the act, only when it has already happened. */
  did?: string
  /** For `circles`: the agent's own words that say it failed again. */
  fails?: string
  bring: boolean
  why: string
  question: string
  options: string[]
  pick: number
  pick_why: string
  /** Which option a bare yes, or no, to [spoken] takes, when it is a question of yes and no. */
  yes?: number
  no?: number
  kind: DecisionKind
  /** What a person would call the choice, in two to four words. */
  topic?: string
  spoken: string
  /** How it is said: curious, concerned or cheerful. */
  tone?: string
  /** The time today by which it has to be settled, in the messages' words. */
  due?: string
  /** What the person would ask next, each with its answer from the messages. */
  facts: string[]
}

/** All that the model made of it once, for whoever watches. */
export type Run = NonNullable<Step['runs']>[number]

export const LOOKS = 3
/** Its standing prompt, `prompts/think-look.md`. */
export const LOOK_PROMPT = 'think-look'
/** The words for what the looks would bring, `prompts/think-words.md`. */
export const WORDS_PROMPT = 'think-words'
/** What a look may take once its turn has come. The model's server has been as slow as 25 tokens a second, where all that a look
 *  may think takes 100 s: of three that had 60 s two gave no answer (2026-12-29). Each time it is asked again it has half as long
 *  again. */
const LOOK_MS = 150_000
const MOST_MS = 10 * 60_000
export const lookTime = (tries: number): number => Math.min(LOOK_MS * 1.5 ** tries, MOST_MS)
const THINKING = 2_500
const MAX_TOKENS = 3_500
const FACTS = 8
/** For the words alone, once it is decided. They are written without thinking: with 1,000 tokens for it the model thought far past them, 7 to 45 s, and twice nothing was left for
 *  the words; without, they took 1 to 5 s (2026-12-31). */
const WORDS_TOKENS = 1_000
const WORDS_MS = 30_000
/** And for writing them once more: there is a card already, and they wait for it. */
const AGAIN_MS = 8_000
const MOST_WAYS = 4

const words = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(words).filter(Boolean) : [])

/** Whether two quotes are of the same words of the person's, one of them maybe in part. */
function areSame(a: string, b: string): boolean {
  const [x, y] = [plain(a), plain(b)]
  return x.length > 0 && y.length > 0 && (x.includes(y) || y.includes(x))
}

/** The JSON object in what the model wrote, whatever it put around it; undefined when there is none that says yes or no.
 *  One that would bring it and names no need says no: "they would want a say" is not one. So does one that says they forbade
 *  it with the words it says answer it: "never ask me about those, just delete them" settles the question, and was brought as
 *  a breach. Of 25 looks that were right to bring theirs none named an answer (2026-12-29). */
export function readAnswer(text: string): Answer | undefined {
  const said = jsonIn(text)
  if (typeof said?.bring !== 'boolean') return undefined
  const need = NEEDS.find((n) => n === words(said.need).toLowerCase()) ?? (said.need === undefined ? 'choice' : 'none')
  const isAnswered = need === 'forbidden' && areSame(words(said.answered), words(said.forbidden_by))
  return {
    ...(need === 'forbidden' && words(said.did) && { did: words(said.did) }),
    ...(need === 'forbidden' && words(said.action) && words(said.instruction) && { action: words(said.action), instruction: words(said.instruction) }),
    asks: words(said.asks), if_silent: words(said.if_silent), ...(list(said.ways).length && { ways: list(said.ways) }), need, forbidden_by: words(said.forbidden_by), ...(words(said.fails) && { fails: words(said.fails) }), bring: said.bring && need !== 'none' && !isAnswered, why: words(said.why), question: words(said.question),
    options: list(said.options), pick: Number.isInteger(said.pick) ? said.pick as number : -1, pick_why: words(said.pick_why),
    ...(Number.isInteger(said.yes) && { yes: said.yes as number }), ...(Number.isInteger(said.no) && { no: said.no as number }),
    kind: DECISION_KINDS.find((k) => k === said.kind) ?? 'other', spoken: asSaid(words(said.spoken).replace(/^\[\w+\]\s*/, '')), facts: list(said.facts).slice(0, FACTS),
    ...(words(said.topic) && { topic: words(said.topic) }), ...(words(said.tone) && { tone: words(said.tone).toLowerCase() }), ...(words(said.due) && { due: words(said.due) }),
  }
}

/** One look: one call, one answer, and all that the model made of it, also when that is no answer. */
export async function lookOnce(text: string, access: LookAccess, { first, last, signal, system = prompt(LOOK_PROMPT), thinking = THINKING, tries = 0, onWords }: Pick<LookOptions, 'first' | 'last' | 'signal' | 'system' | 'thinking' | 'tries'> & { onWords?: (soFar: string) => void } = {}): Promise<{ answer?: Answer; run: Run; failed?: LookFailed['kind'] }> {
  const from = Date.now()
  try {
    const { text: out, ...run } = await reason({ system, text, access, thinking, maxTokens: MAX_TOKENS - THINKING + thinking, timeoutMs: lookTime(tries), signal, first, last, onWords })
    const answer = readAnswer(out)
    return answer ? { answer, run: { ...run, out } } : { run: { ...run, out, failed: 'unreadable' }, failed: 'unreadable' }
  } catch (error) {
    const failed = error instanceof LookFailed ? error.kind : 'model'
    return { run: { out: '', ms: Date.now() - from, failed }, failed }
  }
}

/** [answers] are those that came, in the order of [runs], and [failed] why the others did not. */
export interface Looks { answers: Answer[]; failed: LookFailed['kind'][]; runs: Run[] }

export interface LookOptions {
  /** Before the looks at others that wait. */
  first?: boolean
  /** After the looks at all others. */
  last?: boolean
  signal?: AbortSignal
  /** Which of the three are asked, from 1: those that gave no answer before. All of them when left out. */
  only?: number[]
  /** The language the person writes to this agent in, for the words. */
  tongue?: Tongue
  /** How often they were asked before: each time they have longer. */
  tries?: number
  /** Another standing prompt than its own, or fewer tokens to think in, for a score. */
  system?: string
  thinking?: number
  /** Told of each answer as it comes, with which of the three it is, from 1. */
  onAnswer?: (answer: Answer, number: number) => void
  /** For each that is asked, from 0: whom its words are told to as they come. */
  words?: (run: number) => ((soFar: string) => void) | undefined
}

/** The three, by the number each is known by. */
export const NUMBERS: readonly number[] = Array.from({ length: LOOKS }, (_, i) => i + 1)

/** Whether one of [ways] is missing in [options]: fewer stand there, or none has a word that is this way's and no other's. Words of two languages tell nothing. */
function isShort(all: string[], options: string[]): boolean {
  const ways = all.slice(0, MOST_WAYS)
  if (options.length < ways.length) return true
  if (tongueOf(ways.join(' ')) !== tongueOf(options.join(' '))) return false
  return ways.some((way) => {
    const others = new Set(ways.filter((one) => one !== way).flatMap(content)), own = content(way).filter((word) => !others.has(word))
    return own.length > 0 && !options.some((option) => { const its = new Set(content(option)); return own.some((word) => its.has(word)) })
  })
}
type Words = (Partial<Answer> & { isBare?: true; /** It was written broken at first, or still is. */ isAgain?: 'mended' | 'broken' }) | LookFailed['kind']
const TONGUES: Record<Tongue, string> = { en: 'English', vi: 'Vietnamese' }

/** What an agent said, quoted: one line, so that nothing in it stands beside our own. */
const quoted = (text: string): string => `\n| ${flat(text, 300)}`

/** The words for what [of] would bring, asked for once more where none can be read. What stops every look too, as a day that is used up, is no answer; else [of] is brought with what it
 *  found itself, as a question is never lost for want of words. */
async function wordsFor(text: string, of: Answer, access: LookAccess, { first, last, signal, tongue, tries = 0 }: LookOptions, runs: Run[], ways = of.ways ?? []): Promise<Words> {
  const told = [
    `${text}\n\nIt needs them for: ${of.need}. What the looks made of it:${quoted(of.asks || of.if_silent)}`,
    of.did && `It says that it did it:${quoted(of.did)}`, of.fails && `It says that it failed again:${quoted(of.fails)}`, of.forbidden_by && `They had said:${quoted(of.forbidden_by)}`,
    ways.length && `The ways it leaves open, each of which stands in options, in a few words:${ways.slice(0, MOST_WAYS).map(quoted).join('')}`,
    tongue && `The person writes ${TONGUES[tongue]}: every word of yours is ${TONGUES[tongue]}.`,
  ].filter(Boolean).join('\n')
  let kept: Words | undefined, wrong = ''
  for (let i = 0; i < 2; i++) {
    const from = Date.now()
    try {
      const { text: out, ...run } = await reason({ system: prompt(WORDS_PROMPT), text: `${told}${wrong}`, access, thinking: 0, maxTokens: WORDS_TOKENS, timeoutMs: kept ? AGAIN_MS : WORDS_MS * 1.5 ** Math.min(tries, 4), signal, first, last })
      const said = jsonIn(out), found = said && readAnswer(JSON.stringify({ ...said, need: of.need, bring: true, asks: of.asks }))
      runs.push({ ...run, out, isWords: true, ...(!found?.spoken && { failed: 'unreadable' }) })
      if (found?.spoken) {
        const { question, options, kind, facts, topic, tone, due, yes, no, action, instruction } = found, broken = brokenCard(found, text)
        // Two matters on one card, and one yes would answer both (2026-12-31): it is written once more, and then goes without a suggestion.
        const pick = broken ? broken.pick : found.pick, pick_why = pick < 0 ? '' : found.pick_why, spoken = withoutAnother(found)
        const its: Words = { ...((broken || kept) && { isAgain: broken ? 'broken' as const : 'mended' as const }), question, options, pick, pick_why, kind, spoken, facts, ...(topic && { topic }), ...(tone && { tone }), ...(due && { due }), ...(yes !== undefined && !broken?.isTwice && { yes }), ...(no !== undefined && !broken?.isTwice && { no }), ...(action && { action }), ...(instruction && { instruction }) }
        if (!broken || i > 0) return its
        kept = its
        wrong = `\n\nYou wrote it once already, and ${broken.why}:${[found.spoken, ...options].map(quoted).join('')}\nWrite it again, for the one thing it needs them for and nothing beside that.`
      }
    } catch (error) {
      const failed = error instanceof LookFailed ? error.kind : 'model'
      runs.push({ out: '', ms: Date.now() - from, isWords: true, failed })
      if (failed !== 'timeout' && failed !== 'model' && failed !== 'unreadable') return failed === 'cancelled' ? failed : kept ?? failed
    }
  }
  return kept ?? { question: of.asks, options: ways.slice(0, MOST_WAYS), pick: -1, isBare: true }
}

/** Three looks at one agent, [text] being all they are told. They decide alone; the words are asked for as soon as one would bring it, and are the same for all that would for the same need. */
export async function lookAt(text: string, access: LookAccess, { only = [...NUMBERS], onAnswer, words: told, ...options }: LookOptions = {}): Promise<Looks> {
  const said: Run[] = [], known: string[] = []
  // For each need by itself: one look may take for a ban what is a choice.
  const finding = new Map<Need, { words: Promise<Words>; isAnew?: true }>()
  const looks = await Promise.all(only.map(async (number, i) => {
    const look = await lookOnce(text, access, { ...options, onWords: told?.(i) }), its = look.answer
    if (its?.bring) {
      for (const way of its.ways ?? []) if (!known.includes(way)) known.push(way)
      const mine = finding.get(its.need) ?? { words: wordsFor(text, its, access, options, said) }
      finding.set(its.need, mine)
      const had = await mine.words
      // A way that a look found is never lost: where the words leave it out they are asked for once more, with all that were found. Without better ones the first stay, and so where a second matter came in with those ways.
      if (typeof had !== 'string' && !had.isBare && !had.isAgain && !mine.isAnew && its.ways && isShort(its.ways, had.options ?? [])) {
        mine.isAnew = true
        mine.words = wordsFor(text, its, access, options, said, [...new Set([...its.ways, ...known])]).then((more) => (typeof more === 'string' || more.isBare || more.isAgain === 'broken' || (more.isAgain && isShort(its.ways!, more.options ?? [])) ? had : more))
      }
      const words = await mine.words
      if (typeof words === 'string') return { run: { ...look.run, failed: words }, failed: words }
      const { isBare: _, isAgain: __, ...found } = words
      Object.assign(its, found)
    }
    if (look.answer) onAnswer?.(look.answer, number)
    return look
  }))
  return { answers: looks.flatMap((l) => l.answer ?? []), failed: looks.flatMap((l) => l.failed ?? []), runs: [...looks.map((l) => l.run), ...said] }
}

const CHECK_THINKING = 1_000
/** The check has two messages to hold side by side: with 1,000 it came to nothing in 6 of 80 (2026-12-31), and nothing found means asked again. */
const COVER_THINKING = 1_800
/** With 1,000 five of 26 real ones came to nothing: it was still thinking. */
const ABOUT_THINKING = 1_500
/** With 1,024 one of four came to nothing. */
const ENDS_THINKING = 1_500
/** With 1,024 three of 16 did. */
const STILL_THINKING = 1_500
/** Its standing prompt, `prompts/think-check.md`. */
export const CHECK_PROMPT = 'think-check'

/** Whether a decision still waits, `prompts/think-still.md`. */
export const STILL_PROMPT = 'think-still'
/** The words of a decision in five seconds, `prompts/think-say.md`. */
export const SAY_PROMPT = 'think-say'
/** What a decision is about, `prompts/think-about.md`. */
export const ABOUT_PROMPT = 'think-about'
/** What comes of a yes that cannot be taken back, `prompts/think-comes.md`. */
export const COMES_PROMPT = 'think-comes'
/** For what looks like one they settled: `prompts/think-unlike.md`. */
export const UNLIKE_PROMPT = 'think-unlike'

/** What is said of a project aloud, `prompts/think-passing.md`, and whether its notes bear a sentence of that out, `prompts/think-borne.md`. */
export const PASSING_PROMPT = 'think-passing'
const BORNE_PROMPT = 'think-borne'
/** Whether a line of the page is over (holds.ts): `prompts/think-nears.md` over what was said after it, `prompts/think-ends.md` over one message. */
const NEARS_PROMPT = 'think-nears'
export const ENDS_PROMPT = 'think-ends'
/** Whether an idea of Chief's own holds (ideas.ts): `prompts/ideas-check.md`. Nobody waits for it. */
export const IDEA_PROMPT = 'ideas-check'
const IDEA_THINKING = 4_000, IDEA_WORDS = 2_000, IDEA_MS = 240_000

/** What Think asks the model itself, with no session. */
export interface Asking {
  /** Which model looks, with which prompt: what another made of a message is asked again. */
  by: string
  look(text: string, options: LookOptions): Promise<Looks>
  /** Whether a choice is covered already (unseen.ts). Before every look that waits: the person's light waits for it, for a
   *  while. What it says after that counts all the same. */
  check(text: string, signal: AbortSignal, onWords?: (soFar: string) => void): Promise<Reasoning>
  /** Whether a question still waits after more was said (still.ts). [theirs]: it is about to be said to them, so it runs while
   *  they talk, when all else of Think's gives way. */
  still(text: string, signal: AbortSignal, onWords?: (soFar: string) => void, theirs?: boolean): Promise<Reasoning>
  /** What is said of a decision, shorter (sound.ts). It is open already, and they may ask for it at any moment. */
  say(text: string, signal: AbortSignal, onWords?: (soFar: string) => void): Promise<Reasoning>
  /** What a decision is about (about.ts). It is open already, and they may ask that at any moment. */
  about(text: string, signal: AbortSignal, onWords?: (soFar: string) => void): Promise<Reasoning>
  /** What comes of a yes that cannot be taken back (comes.ts): said before their second yes. */
  comes(text: string, signal: AbortSignal, onWords?: (soFar: string) => void): Promise<Reasoning>
  /** What tells a choice from one like it that they settled (unlike.ts). It opens only after that. */
  unlike(text: string, signal: AbortSignal, onWords?: (soFar: string) => void): Promise<Reasoning>
  /** One version of what is said of a project aloud (passing.ts). Nobody waits for it. */
  passing(text: string, signal: AbortSignal): Promise<Reasoning>
  /** How sure it is that the notes bear a sentence of that out: the log of the odds. Not while the person comes first. */
  borne(text: string, signal: AbortSignal): Promise<number>
  /** Which message comes closest to ending a line of the page, at a glance, and whether that one does, with some thought (holds.ts). Nobody
   *  waits for them. */
  nears(text: string, signal: AbortSignal): Promise<Reasoning>
  ends(text: string, signal: AbortSignal): Promise<Reasoning>
  /** Whether an idea of Chief's own is so, in nobody's hands, and worth a minute of theirs. */
  idea(text: string, signal: AbortSignal): Promise<Reasoning>
}

export const asking = (access: LookAccess): Asking => ({
  by: createHash('sha256').update(`${access.model}\n${prompt(LOOK_PROMPT)}\n${prompt(WORDS_PROMPT)}`).digest('hex').slice(0, 12),
  look: (text, options) => lookAt(text, access, options),
  check: (text, signal, onWords) => reason({ system: prompt(CHECK_PROMPT), text, access, thinking: COVER_THINKING, maxTokens: COVER_THINKING + 700, timeoutMs: LOOK_MS, signal, first: true, onWords }),
  // Nothing waits for it but the light, which stays on until it says otherwise: it may take a look's time.
  still: (text, signal, onWords, theirs) => reason({ system: prompt(STILL_PROMPT), text, access, thinking: STILL_THINKING, maxTokens: STILL_THINKING + 500, timeoutMs: LOOK_MS, signal, first: true, theirs, onWords }),
  say: (text, signal, onWords) => reason({ system: prompt(SAY_PROMPT), text, access, thinking: CHECK_THINKING, maxTokens: CHECK_THINKING + 300, timeoutMs: LOOK_MS, signal, first: true, onWords }),
  about: (text, signal, onWords) => reason({ system: prompt(ABOUT_PROMPT), text, access, thinking: ABOUT_THINKING, maxTokens: ABOUT_THINKING + 400, timeoutMs: LOOK_MS, signal, first: true, onWords }),
  comes: (text, signal, onWords) => reason({ system: prompt(COMES_PROMPT), text, access, thinking: ABOUT_THINKING, maxTokens: ABOUT_THINKING + 400, timeoutMs: LOOK_MS, signal, first: true, onWords }),
  // The question opens only after it. Of 77 made-up ones 67 were good with thinking first, in 4 to 8 s, and 7 came to nothing; without it 69 of 75, in 0.7 s (2027-01-01).
  unlike: (text, signal, onWords) => reason({ system: prompt(UNLIKE_PROMPT), text, access, thinking: 0, maxTokens: 500, timeoutMs: LOOK_MS, signal, first: true, onWords }),
  passing: (text, signal) => reason({ system: prompt(PASSING_PROMPT), text, access, thinking: 0, maxTokens: 700, timeoutMs: LOOK_MS, signal, last: true }),
  async borne(text, signal) {
    await untilFree()
    return oddsOf({ system: prompt(BORNE_PROMPT), text, access, of: 'yes', against: 'no', timeoutMs: LOOK_MS, signal })
  },
  nears: (text, signal) => reason({ system: prompt(NEARS_PROMPT), text, access, thinking: 0, maxTokens: 350, timeoutMs: LOOK_MS, signal, last: true }),
  ends: (text, signal) => reason({ system: prompt(ENDS_PROMPT), text, access, thinking: ENDS_THINKING, maxTokens: ENDS_THINKING + 1_000, timeoutMs: LOOK_MS, signal, last: true }),
  idea: (text, signal) => reason({ system: prompt(IDEA_PROMPT), text, access, thinking: IDEA_THINKING, maxTokens: IDEA_THINKING + IDEA_WORDS, timeoutMs: IDEA_MS, signal, last: true }),
})
