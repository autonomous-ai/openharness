/**
 * Whose words they are, decided once and before a line of them is written: what a schedule, a program, a guest or another agent
 * wrote is never the person's, and where that can't be told it is not either. By files alone: the conversation's own line, what
 * is kept of the agent, and what the daemon has on this computer. It is asked for nothing.
 */
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { ProgramRecords } from '../../../agentClient/program.js'
import { probeState } from '../../../lib/secureState.js'
import { beginningOf, comesByItself, wordOf } from '../again.js'
import { SCHEDULED, type Said } from '../history.js'
import type { Kept, KeptLine } from '../kept.js'
import { programWords, shortened } from '../theirs.js'

export type Line = Omit<KeptLine, 'n'>

/** A message that waits to be written, with what only tells whose it is. */
export interface Waiting {
  line: Line
  /** It was typed in: the words as the engine has them. */
  prompt?: string
  /** It answers a question, which was asked at this time, in ms. */
  asked?: number
  /** Its engine marks it as no person's, or a schedule's call had these words. */
  isMarked?: boolean
  /** Its line tells when it was written. */
  hasTime: boolean
  /** An answer whose keys were waited for. */
  isLooked?: boolean
}
/** One as it is to be written. [asked]: of an answer that is the person's as far as can be told yet. */
export interface Decided { line: Line; asked?: number }

/** So much of a schedule's prompt tells it: the call's own line has 2,000 of it (history.ts `toolLine`). */
const PROMPT_MAX = 1_800
/** How long a `harness reply` may wait to be typed (messages/model.ts `LIMITS.expiry`), and how far two clocks' readings of
 *  one moment are apart at most: the daemon's, and the engine's in its line. */
const REPLY_MS = 7 * 86_400_000
/** Keys are written down once they went in: by then their answer may be in the conversation. */
export const PRESSED_MS = 10_000
/** A person may have typed as control passed to a guest or back. */
const HANDS_CHANGE_MS = 2_000
/** How many lines that began alike are told of: the newest. All but two were put right as they came. */
const ALIKE_MOST = 8

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? value as Record<string, unknown> : {})

/** Whether Claude Code's own [line] marks its prompt as no person's: one it gives itself, a notification's, a script's. By the
 *  line's own fields: its words may say the same. Of the prompts that waited in its box its reader gives the person's alone. */
export function isMarked(engine: string, line: string): boolean {
  if (engine !== 'claude') return false
  const { promptSource, origin, entrypoint } = record(JSON.parse(line)), { kind } = record(origin)
  // Another entrypoint is an app the person types in.
  return promptSource === 'system' || (kind !== undefined && kind !== 'human') || (promptSource === 'sdk' && /^(?:sdk-(?:cli|ts|py)|mcp)$/.test(String(entrypoint)))
}

/** What the calls among [said] have a schedule ask later. */
export const scheduledIn = (said: readonly Said[]): string[] => said.flatMap(({ from, text }) => {
  const at = from === 'tool' ? text.indexOf(SCHEDULED) : -1
  return at < 0 ? [] : [text.slice(at + SCHEDULED.length)]
})
/** What a schedule's prompt is known by when it comes: none of its words are kept. */
export const promptDigest = (prompt: string): string => digest(oneLine(prompt).slice(0, PROMPT_MAX))

/** What one is known by when it comes again, the same of all its words and of what is kept of a program's. */
const known = (text: string): string => beginningOf(text) && beginningOf(programWords(text))
const isPrompt = ({ from, program }: Line): boolean => from === 'person' || program === true

/** What is looked for in the messages' files: keys pressed in an agent, and what a program had typed into it. */
interface Given { at: number; to: string[]; words?: string }
function givenIn(text: string): Given[] {
  // Most of the time there is none: its 2,000 messages are not gone through for that.
  if (!/"replied"|"keys":/.test(text)) return []
  const { history } = record(JSON.parse(text))
  return (Array.isArray(history) ? history : []).flatMap((entry) => {
    const { tabId, keys, at, to, text: words } = record(record(entry).message), isReply = tabId === 'replied'
    if (typeof at !== 'number' || !Array.isArray(to) || !(isReply || Array.isArray(keys))) return []
    return [{ at, to: to.map((one) => String(record(one).agentId)), ...(isReply ? { words: digest(oneLine(String(words))) } : {}) }]
  })
}

interface Span { at: number; until: number }

export class Whose {
  private readonly programs: ProgramRecords
  /** The messages' files as they were last read. */
  private readonly read = new Map<string, { as: string; given: Given[] }>()

  /** [data]: the daemon's folder. */
  constructor(private readonly data: string, private readonly kept: Kept, private readonly machine: string) { this.programs = new ProgramRecords(data) }

  /** [waiting] as it is to be written. Throws when what is kept of [agent] can't be read. */
  decide(agent: string, waiting: readonly Waiting[]): Decided[] {
    const all = waiting.map((one) => ({ ...one, line: { ...one.line } })), theirs = all.filter(({ line }) => line.from === 'person')
    const isTheirs = ({ line }: Waiting): boolean => line.from === 'person', notTheirs = ({ line }: Waiting): void => { line.from = 'other'; line.program = true }
    if (theirs.length) {
      const isProgram = this.programs.get(agent) !== null
      for (const one of theirs) if (one.isMarked || isProgram || this.isReply(agent, one)) notTheirs(one)
      this.settleAgain(agent, all.filter(({ prompt }) => prompt !== undefined), isTheirs, notTheirs)
      const spans = theirs.some(isTheirs) ? this.guestSpans(agent) : []
      for (const one of theirs) if (isTheirs(one) && isGuests(one, spans)) notTheirs(one)
    }
    return all.map(({ line, asked }) => {
      if (line.from !== 'person' || asked === undefined) return { line: line.from === 'other' ? shortened(line) : line }
      return this.isPressed(agent, asked, Date.parse(line.at)) ? { line: { ...line, from: 'other' } } : { line, asked }
    })
  }

  /** Whether another agent pressed keys in [agent] while a question stood there from [asked] until [answered]. */
  isPressed(agent: string, asked: number, answered: number): boolean {
    return this.given().some(({ at, to, words }) => words === undefined && to.includes(agent) && at >= asked - PRESSED_MS && at <= answered + PRESSED_MS)
  }

  /** Of [prompts], those that come again and again are a program's; the first of them tells of those that were kept before. */
  private settleAgain(agent: string, prompts: readonly Waiting[], isTheirs: (one: Waiting) => boolean, notTheirs: (one: Waiting) => void): void {
    const alike = new Map<string, Waiting[]>()
    for (const one of prompts) {
      const beginning = known(one.line.text)
      if (beginning) alike.set(beginning, [...alike.get(beginning) ?? [], one])
    }
    for (const [beginning, its] of alike) {
      if (!its.some(isTheirs)) continue
      const before = this.kept.findAll(this.machine, agent, (line) => isPrompt(line) && known(line.text) === beginning, wordOf(beginning), ALIKE_MOST)
      const isAgain = comesByItself(its[0]!.line.text, [...before, ...its.map(({ line }) => line)].map(({ at }) => Date.parse(at)))
      const found = its.filter((one, i) => isTheirs(one) && (isAgain || [...before, ...its.slice(0, i).map(({ line }) => line)].some(({ program }) => program)))
      if (!found.length) continue
      for (const one of found) notTheirs(one)
      if (before.length) found[0]!.line.b = before.map(({ n }) => n).reverse()
    }
  }

  /** Whether a program's `harness reply` typed it: its words were given to [agent] before, and not longer than they can wait. */
  private isReply(agent: string, { prompt, line }: Waiting): boolean {
    if (prompt === undefined) return false
    const words = digest(oneLine(prompt)), said = Date.parse(line.at)
    return this.given().some(({ at, to, words: its }) => its === words && to.includes(agent) && at <= said + PRESSED_MS && at >= said - REPLY_MS)
  }

  /** From the messages' files, each read again only when it is another. None from one that is broken or not there. */
  private given(): Given[] {
    return ['state.json', 'file-messages.json'].flatMap((name) => {
      const path = join(this.data, 'agent-messages', name), stat = statSync(path, { bigint: true, throwIfNoEntry: false }), as = stat && `${stat.ino} ${stat.size} ${stat.mtimeNs}`
      if (!as) return []
      const had = this.read.get(name)
      if (had?.as === as) return had.given
      const found = probeState(path, givenIn)
      if (found.state !== 'ok') return []
      this.read.set(name, { as, given: found.value })
      return found.value
    })
  }

  /** When guests had control of [agent]; null when that can't be told. Of an invitation that only lets its guest look now too:
   *  it may have let them type then. */
  private guestSpans(agent: string): Span[] | null {
    const shares = probeState(join(this.data, 'harness-shares.json'), (text) => JSON.parse(text) as unknown)
    if (shares.state === 'missing') return []
    if (shares.state !== 'ok' || !Array.isArray(shares.value)) return null
    const invitations = shares.value.map(record).filter(({ agentId, tab }) => agentId === agent && (tab ?? null) === null)
    if (!invitations.length) return []
    const history = probeState(join(this.data, 'harness-share-control.json'), (text) => JSON.parse(text) as unknown)
    if (history.state === 'missing') return []
    if (history.state !== 'ok') return null
    const held = record(record(history.value).invitations), spans: Span[] = []
    for (const { id } of invitations) {
      const its = held[String(id)]
      if (its === undefined) continue
      const { spans: all } = record(its)
      if (!Array.isArray(all)) return null
      for (const { at, until } of all.map(record)) {
        if (typeof at !== 'number') return null
        spans.push({ at, until: typeof until === 'number' ? until : Infinity })
      }
    }
    return spans
  }
}

/** Whether a guest may have written it. */
function isGuests({ line, hasTime }: Waiting, spans: Span[] | null): boolean {
  if (!spans) return true
  const said = Date.parse(line.at)
  return spans.length > 0 && (!hasTime || spans.some(({ at, until }) => said >= at - HANDS_CHANGE_MS && said <= until + HANDS_CHANGE_MS))
}
