/**
 * What an agent asks, in the language that they talk to Chief in. A question is written in the one that they write to its agent in, so who spoke English was asked "Got a minute? It's about
 * the ticket prices.", and then heard the question in Vietnamese (2026-12-31). It is written anew behind the question, held to the first by code and by a second reading, and nobody waits
 * for it: until it is there they hear the agent's own. What goes to the agent is its own option, by its number, and never these words.
 */
import { redact } from '../listen/redact.js'
import type { Decision } from '../types.js'
import { isIdea, isOpen, unsayable } from './check.js'
import type { Decisions } from './decisions.js'
import { isOtherPart, plain, wrongTongue, type Tongue } from './heard.js'
import { prompt } from './prompts.js'
import { chancesOf, reason, type LookAccess } from './reason.js'
import { asSaid, IN } from './sound.js'
import { bareOption, sentences } from './speech.js'

/** What of a decision is said aloud, and is written anew. */
export type Said = Pick<Decision, 'spoken' | 'options' | 'why'> & Partial<Pick<Decision, 'because'>>
const WRITE_MS = 20_000, SAME_MS = 10_000, SAME = 0.8, TOKENS = 500
/** So much longer than the first it is at most: more is something added. */
const LONGER = 2.2, SOME = 40

const linesOf = ({ spoken, options, why, because }: Said): string[] => [spoken, ...options, why, ...(because === undefined ? [] : [because])].map((line) => line.replace(/\s+/gu, ' ').trim())
const numbered = (lines: readonly string[]): string => lines.map((line, at) => `${at + 1}. ${line}`).join('\n')
/** Whether it is a yes or a no that it begins with. */
const leadOf = (line: string): string | undefined => { const [, yes, no] = /^(?:(yes|có|ừ|vâng|dạ)|(no|không|thôi))(?=[\s,.:;!–-]|$)/iu.exec(line.trim()) ?? []; return yes ? 'yes' : no ? 'no' : undefined }

/** Its figures: "8h30" is "8:30" and "20.000" is "20,000". A number in words is the second reading's to tell. */
const figuresOf = (line: string): string => (line.replace(/(\d)\s?h\s?(\d)/giu, '$1:$2').match(/\d+(?:[.,:]\d+)*/gu) ?? []).map((one) => one.replace(/[.,](?=\d{3}(?!\d))/gu, '')).sort().join(' ')

/** The lines the model wrote, as what is said of the decision, or undefined where they are not surely the same. */
export function readTheirs(text: string, of: Said, tongue: Tongue): Said | undefined {
  const lines = linesOf(of), wrote = text.trim().split('\n').map((line) => /^\s*(\d+)[.)]\s*(.+)$/u.exec(line)), count = of.options.length
  if (wrote.length !== lines.length || wrote.some((one, at) => Number(one?.[1]) !== at + 1)) return undefined
  const said = wrote.map((one) => asSaid(one![2]!.replace(/^["“]|["”]$/gu, '').trim()))
  const isBad = said.some((line, at) => {
    const from = lines[at]!
    return !line || line.length > from.length * LONGER + SOME || unsayable(line) !== undefined || figuresOf(line) !== figuresOf(from) || redact(line) !== line
      || line.includes('?') !== from.includes('?') || (at > 0 && at <= count && leadOf(line) !== leadOf(from))
  })
  if (isBad || wrongTongue(said[0]!, tongue) || wrongTongue(said.join(' '), tongue) || new Set(said.slice(1, count + 1).map((one) => plain(bareOption(one)))).size !== count) return undefined
  const [spoken, ...rest] = said
  return { spoken: spoken!, options: rest.slice(0, count), why: rest[count]!, ...(of.because !== undefined && { because: rest[count + 1]! }) }
}

/** Undefined: it gave nothing that is surely the same, or not in time. */
export async function writeTheirs(of: Said, tongue: Tongue, access: LookAccess, signal: AbortSignal): Promise<Said | undefined> {
  const lines = numbered(linesOf(of))
  // What is masked for the model would come back masked.
  if (redact(lines) !== lines) return undefined
  try {
    const said = readTheirs((await reason({ system: prompt('in-theirs'), text: `${lines}\n\nWrite them in ${IN[tongue]}.`, access, thinking: 0, maxTokens: TOKENS, timeoutMs: WRITE_MS, signal, last: true })).text, of, tongue)
    if (!said) return undefined
    const [same] = await chancesOf({ system: prompt('in-theirs-same'), text: `First:\n${lines}\n\nSecond:\n${numbered(linesOf(said))}`, access, words: ['same', 'other'], timeoutMs: SAME_MS, signal })
    return same! >= SAME ? said : undefined
  } catch { return undefined }
}

/** One that came to nothing is asked for once more, and no more than that. Of so many it is kept. */
const TRIES = 2, MOST_KEPT = 200
export interface InTheirs {
  /** The decisions as they are said to them: for the talk, and for what an answer of theirs is held to. */
  decisions: Decisions
  /** The same one as its agent wrote it: for what goes to that agent. */
  asWritten(d: Decision): Decision
  close(): void
}
export function openInTheirs(decisions: Decisions, { ask, tongue }: { ask: (of: Said, tongue: Tongue, signal: AbortSignal) => Promise<Said | undefined>; /** None before there is a talk: nothing is asked for until then. */ tongue: () => Tongue | undefined }): InTheirs {
  const all = new Map<string, { said?: Said; tries: number; isAsked: boolean }>(), over = new AbortController()
  /** Put to them in its own words, and theirs came later: what they answer is what they heard, until that talk is over. */
  const heard = new Set<string>()
  const of = (d: Decision): Decision => {
    if (heard.has(d.id) || isIdea(d) || d.warning || d.isAtKeyboard) return d
    const to = tongue()
    if (!to || (![d.spoken, d.options.join(' ')].some((words) => wrongTongue(words, to)) && ![...sentences(d.spoken), ...d.options].some((words) => isOtherPart(words, to)))) return d
    const key = [to, ...linesOf(d)].join('\n'), one = all.get(key) ?? { tries: 0, isAsked: false }
    if (one.said) return { ...d, question: one.said.spoken, ...one.said }
    if (isOpen(d) && !one.isAsked && one.tries < TRIES && !over.signal.aborted) {
      one.isAsked = true; one.tries++
      all.set(key, one)
      if (all.size > MOST_KEPT) all.delete(all.keys().next().value!)
      const { spoken, options, why, because } = d
      void ask({ spoken, options, why, ...(because !== undefined && { because }) }, to, over.signal).catch(() => undefined).then((said) => { one.isAsked = false; if (said) one.said = said })
    }
    return d
  }
  const maybe = (d: Decision | undefined): Decision | undefined => d && of(d)
  return {
    decisions: {
      ...decisions,
      open: () => decisions.open().map(of), rows: () => decisions.rows().map(of), all: () => decisions.all().map(of), get: (id) => maybe(decisions.get(id)),
      put(id) {
        const d = id === undefined ? undefined : decisions.get(id)
        if (id === undefined) heard.clear()
        else if (d && of(d) === d) heard.add(id)
        decisions.put(id)
      },
    },
    asWritten: (d) => decisions.get(d.id) ?? d,
    close: () => over.abort(),
  }
}
