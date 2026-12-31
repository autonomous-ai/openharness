/**
 * Whose words they are, decided once and before a line of them is written: what a schedule, a program, a guest or another agent
 * wrote is never the person's, and where that can't be told it is not either. By files alone: the conversation's own line, what
 * is kept of the agent, and what the daemon has on this computer. It is asked for nothing, and its files are read alone.
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { programFilePath } from '../../../agentClient/program.js'
import { beginningOf, timesByItself, wordOf } from '../again.js'
import { SCHEDULED, type Said } from '../history.js'
import { GIVEN_MS, givenDigest, type Given } from '../../shared/outsideFile.js'
import type { Log } from '../../types.js'
import type { Kept, KeptLine } from '../kept.js'
import { BACK_MOST, programWords, shortened } from '../theirs.js'

export type Line = Omit<KeptLine, 'n'>

/** What is known of the times of an agent outside Harness (shared/outsideFile.ts): with no `from` it is in an app. [over]: since then it
 *  isn't known to run. [runs]: a process outside has it. [isShut]: its words may not be read now, and whose they are nobody can tell. [given]:
 *  what Harness put into its engine's queue for the person. */
export interface OutsideTimes { from?: string; until?: string; awaySince?: string; over?: string; runs?: true; isShut?: true; given?: readonly Given[] }
/** The agent of Harness that has a conversation. [bound]: since when, ISO, where that is known: not before its engine first tells of
 *  itself, which may be with its first prompt or never. */
export interface HeldBy { agent: string; bound?: string }
/** A while in a conversation, from the first to the second, ISO: what is typed then is the person's, but for what is marked. Kept of
 *  one that an agent outside Harness had, whoever has it since: what was typed between two of them may be a script's. [by]: the agent of
 *  Harness that had it then, and the `bound` that this is of. */
export interface Stretch { from: string; until?: string; by?: string; bound?: string }
/** What was typed from the first on and after the second may be the person's still: nobody knows yet. */
export interface Doubt { from: string; after: string }
/** Of so many the times are kept of one conversation. */
const STRETCHES_MOST = 20

/** A message that waits to be written, with what only tells whose it is. */
export interface Waiting {
  line: Line
  /** It was typed in: the words as the engine has them. */
  prompt?: string
  /** It answers a question, which was asked at this time, in ms. */
  asked?: number
  /** Its engine marks it as no person's, or a schedule's call had these words. */
  isMarked?: boolean
  /** Harness put it in for the person: theirs, wherever they were. */
  isOurs?: true
  /** It came out of its engine's queue, which does not say who put it there: a program's, unless Harness did for the person. */
  isQueued?: true
  /** Its line tells when it was written. */
  hasTime: boolean
  /** It was waited for once: an answer for its keys, or anything for a file that couldn't be read. */
  isLooked?: boolean
}
/** What is to be written: [lines], and of [others], who had the conversation before, the numbers of lines that are not the
 *  person's either. */
export interface Decided { lines: Line[]; others: Array<{ agent: string; b: number[] }> }

/** So much of a schedule's prompt tells it: the call's own line has 2,000 of it (history.ts `toolLine`). */
const PROMPT_MAX = 1_800
/** How long a `harness reply` may wait to be typed (messages/model.ts `LIMITS.expiry`), and how far two clocks' readings of
 *  one moment are apart at most: the daemon's, and the engine's in its line. */
const REPLY_MS = 7 * 86_400_000
/** Keys are written down once they went in, with when they were asked for: by then their answer may be in the conversation. */
export const PRESSED_MS = 10_000
/** How far off the time of one thing is in two files here: some engines keep whole seconds. So long may a person have typed as
 *  control passed to a guest or back, and may keys seem to come after their own answer. */
const OFF_MS = 2_000
/** How soon a file that couldn't be read is tried again: within the time that a message waits for it. */
const AGAIN_MS = 500

/** What is kept where a call was stopped or refused with no word (history.ts `doneTo`). */
const STOPPED = /^\[(?:stopped it|refused this)\]$/

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? value as Record<string, unknown> : {})

/** What a file has by id; throws where it isn't that. */
function rowsOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new Error('no rows')
  return value as Record<string, unknown>
}

/** Whether Harness's own plugin put it in, for the person: what they say to an agent outside Harness, to Chief or at a dial, goes there that way
 *  (plugins/harness-device/hooks/device.js). Taken for a program's, what came of an order was never told (2026-12-31). */
export function isOurs(engine: string, line: string): boolean {
  if (engine !== 'claude' || !line.includes('"harness-device"')) return false
  const { kind, name, asUser } = record(record(JSON.parse(line)).origin)
  return kind === 'plugin' && name === 'harness-device' && asUser === true
}

/** Whether Claude Code's own [line] marks its prompt as no person's: one it gives itself, a notification's, a script's. By the
 *  line's own fields: its words may say the same. Of the prompts that waited in its box its reader gives the person's alone. */
export function isMarked(engine: string, line: string): boolean {
  if (engine !== 'claude' || isOurs(engine, line)) return false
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
interface Sent { at: number; to: string[]; words?: string }
function givenIn(text: string): Sent[] {
  // Most of the time there is none: its 2,000 messages are not gone through for that, where it is there to its end.
  if (!/"replied"|"keys":/.test(text) && /\}\s*$/.test(text)) return []
  const { history } = record(JSON.parse(text))
  return (Array.isArray(history) ? history : []).flatMap((entry) => {
    const { tabId, keys, at, to, text: words } = record(record(entry).message), isReply = tabId === 'replied'
    if (typeof at !== 'number' || !Array.isArray(to) || !(isReply || Array.isArray(keys))) return []
    return [{ at, to: to.map((one) => String(record(one).agentId)), ...(isReply ? { words: digest(oneLine(String(words))) } : {}) }]
  })
}

/** The agents whose turn an account's switch, which goes on, stopped by Esc or was about to (accounts/store.ts). */
function switchedIn(text: string): string[] {
  const { switches } = record(JSON.parse(text))
  return (Array.isArray(switches) ? switches : []).map(record).flatMap(({ agentId, interrupted }) => (interrupted === true ? [String(agentId)] : []))
}

interface Span { at: number; until: number }

/** What the daemon has of the agents that had a conversation: null for what can't be told, as its file can't be read. */
export interface About {
  /** A program owns the harness of one. */
  isProgram: boolean | null
  given: Sent[] | null
  /** When guests had control. */
  spans: Span[] | null
  /** The turn of one was stopped by the switch of its account. */
  isSwitched: boolean
  /** Which of the files can't be read, as a line of the log names them. */
  unread: string[]
}

/** Whether another agent pressed keys, of those [given], while a question stood from [asked] until [answered]: keys that were
 *  asked for later were for the next one. */
export const isPressed = (given: readonly Sent[], asked: number, answered: number): boolean =>
  given.some(({ at, words }) => words === undefined && at >= asked - PRESSED_MS && at <= answered + OFF_MS)

/** Whether a program's `harness reply` typed it: its words were given before, and not longer than they can wait. */
function isReply({ prompt, line }: Waiting, given: readonly Sent[]): boolean {
  if (prompt === undefined) return false
  const words = digest(oneLine(prompt)), said = Date.parse(line.at)
  return given.some(({ at, words: its }) => its === words && at <= said + PRESSED_MS && at >= said - REPLY_MS)
}

/** The history of control, by invitation. Not at all where one entry isn't as the daemon writes them, as it reads it too. */
function spansIn(text: string): Map<string, Span[]> {
  return new Map(Object.entries(rowsOf(record(JSON.parse(text)).invitations)).map(([id, its]) => {
    const { spans } = record(its)
    if (!Array.isArray(spans)) throw new Error('no spans')
    return [id, spans.map(record).map(({ at, until }) => {
      if (typeof at !== 'number') throw new Error('no time')
      return { at, until: typeof until === 'number' ? until : Infinity }
    })]
  }))
}

/** [had], by what is known now: [row], of the agent outside, and [held], of the one of Harness that has it. [read]: until when it was
 *  read, for one that is over and nobody saw when. [isFirst]: nobody looked until now, and what is not read yet was typed meanwhile. */
export function stretchesOf(had: readonly Stretch[], row: OutsideTimes | undefined, held: HeldBy | undefined, { read, now, isFirst }: { read(): string; now: string; isFirst: boolean }): Stretch[] {
  const all = had.map((one) => ({ ...one })), at = (from: string): Stretch | undefined => all.find((one) => one.from === from)
  // Seen only later, and by whoever has it since. Of several times that nobody saw the row has the last alone: then none of them counts.
  for (const time of [row?.awaySince, row?.until]) if (time !== undefined) for (const one of all) {
    const until = isFirst && one.from !== row?.from && time > read() ? read() : time
    if (one.from <= time && (one.until ?? '~') > until) one.until = until
  }
  const its: Stretch | undefined = row && !row.isShut ? { from: row.from ?? row.until ?? '', until: row.until ?? row.over } : undefined
  let last = its && at(its.from)
  if (held) {
    const { agent, bound } = held
    // Harness had it before this one was known here.
    if (its && !last) all.push(its)
    last = all.find((one) => one.by === agent && one.until === undefined)
    // It may have let go of it and have it again.
    if (isFirst && last && last.bound !== bound) { last.until = read(); last = undefined }
    // In its pane the person types from the first. While a process outside has it too, only from when it is known to be Harness's.
    if (!last && (bound !== undefined || !row?.runs)) { last = bound === undefined ? undefined : at(bound); if (!last) all.push(last = { from: bound ?? now }) }
    if (last) Object.assign(last, { until: undefined, by: agent, bound })
  } else if (last) last.until = its!.until
  else if (its) all.push(last = its)
  // In an app its marks alone tell, as they do in Harness: there nothing is to be told apart.
  for (const one of all) if (one.until === undefined && one !== last && !(held && one.from === '')) one.until = held?.bound ?? read()
  return all.slice(-STRETCHES_MOST)
}

/** Which of [given] the queued one is: the same words, sent before it came and not long before. */
export const givenAs = ({ line, prompt, hasTime }: Waiting, given: readonly Given[]): Given | undefined => {
  if (prompt === undefined || !hasTime) return undefined
  const words = givenDigest(prompt), said = Date.parse(line.at)
  return given.find(({ at, words: its }) => its === words && Date.parse(at) <= said + OFF_MS && Date.parse(at) >= said - GIVEN_MS)
}

export const isUnsure = ({ line, isOurs }: Waiting, doubt: Doubt | undefined): boolean => doubt !== undefined && !isOurs && line.at >= doubt.from && line.at > doubt.after

/** Whether it was typed in one of [stretches]. One whose line tells no time may have been typed at any. */
const isIn = ({ line, hasTime }: Waiting, stretches: readonly Stretch[]): boolean =>
  stretches.some(({ from, until }) => (hasTime ? line.at : '') >= from && (until === undefined || (hasTime && line.at <= until)))

export class Whose {
  /** The daemon's files as they were last read; null for one that couldn't be, at that time. */
  private readonly read = new Map<string, { as: string; value: unknown; at: number }>()
  /** Those that were told of as ones that can't be read. */
  private readonly told = new Set<string>()

  /** [data]: the daemon's folder. */
  constructor(private readonly data: string, private readonly kept: Kept, private readonly machine: string, private readonly log: Log, private readonly now: () => number) {}

  /** [waiting] of [agent] as it is to be written, in a conversation that [agents] had, it among them. [stretches]: of one
   *  that was had outside Harness. Throws when what is kept of one can't be read. */
  decide(agent: string, agents: ReadonlySet<string>, waiting: readonly Waiting[], stretches?: readonly Stretch[]): Decided {
    const all = waiting.map((one) => ({ ...one, line: { ...one.line } })), theirs = all.filter(({ line }) => line.from === 'person'), others = new Map<string, number[]>()
    const isTheirs = ({ line }: Waiting): boolean => line.from === 'person', notTheirs = ({ line }: Waiting): void => { line.from = 'other'; line.program = true }
    // It is told now and for good: by the files as they are, not by a failure of just before.
    if (theirs.length) for (const [file, { value }] of this.read) if (value === null) this.read.delete(file)
    const { isProgram, given, spans, isSwitched, unread } = theirs.length ? this.about(agents) : { isProgram: false, given: [], spans: [], isSwitched: false, unread: [] }
    for (const what of unread) if (!this.told.has(what)) {
      this.told.add(what)
      this.log(`[chief] listen: ${what} can't be read · prompts are not taken for the person's`)
    }
    for (const one of theirs) if (one.isMarked || isProgram !== false || (given ? isReply(one, given) : one.prompt !== undefined) || (isSwitched && one.asked !== undefined && STOPPED.test(one.line.text))) notTheirs(one)
    if (theirs.some(isTheirs)) this.settleAgain(agent, agents, all.filter(({ prompt }) => prompt !== undefined), isTheirs, notTheirs, others)
    for (const one of theirs) if (isTheirs(one) && isGuests(one, spans)) notTheirs(one)
    for (const one of theirs) if (stretches && !one.isOurs && isTheirs(one) && !isIn(one, stretches)) { notTheirs(one); one.line.d = true }
    const lines = all.map(({ line, asked }): Line => {
      if (line.from !== 'person' || asked === undefined) return line.from === 'other' ? shortened(line) : line
      const answered = Date.parse(line.at)
      if (!given || isPressed(given, asked, answered)) return { ...line, from: 'other' }
      return this.now() - answered < PRESSED_MS ? { ...line, q: asked } : line
    })
    return { lines, others: [...others].map(([other, b]) => ({ agent: other, b })) }
  }

  /** What the daemon has of [agents]. */
  about(agents: ReadonlySet<string>): About {
    const unread: string[] = [], messages = join(this.data, 'agent-messages')
    const programs = this.in(programFilePath(this.data), 'the programs\' harnesses', unread, (text) => rowsOf(record(JSON.parse(text)).harnesses))
    const given = [this.in(join(messages, 'state.json'), 'the messages', unread, givenIn), this.in(join(messages, 'file-messages.json'), 'the messages with a file', unread, givenIn)]
    return {
      unread,
      isProgram: programs === null ? null : [...agents].some((agent) => programs?.[agent] !== undefined),
      given: given.includes(null) ? null : given.flatMap((its) => its ?? []).filter(({ to }) => to.some((agent) => agents.has(agent))),
      spans: this.guestSpans(agents, unread),
      // Where it can't be read nothing waits for it: a switch seldom stops a turn.
      isSwitched: this.in(join(this.data, 'accounts-state.json'), 'the switches of accounts', [], switchedIn)?.some((agent) => agents.has(agent)) ?? false,
    }
  }

  /** Of [prompts], those that come again and again are a program's, and so are the ones before by which that is known: the
   *  first tells of those, and [others] of the ones that are kept of another agent. One that begins as a program's did is a
   *  program's too, and tells of nothing: what the person wrote may begin so. */
  private settleAgain(agent: string, agents: ReadonlySet<string>, prompts: readonly Waiting[], isTheirs: (one: Waiting) => boolean, notTheirs: (one: Waiting) => void, others: Map<string, number[]>): void {
    const alike = new Map<string, Waiting[]>()
    for (const one of prompts) {
      const beginning = known(one.line.text)
      if (beginning) alike.set(beginning, [...alike.get(beginning) ?? [], one])
    }
    for (const [beginning, its] of alike) {
      if (!its.some(isTheirs)) continue
      const before = [...agents].flatMap((of) => this.kept.findAll(this.machine, of, (line) => isPrompt(line) && known(line.text) === beginning, wordOf(beginning), BACK_MOST).map((line) => ({ of, line })))
      const times = new Set(timesByItself(its[0]!.line.text, [...before, ...its].map(({ line }) => Date.parse(line.at))))
      const found = its.filter((one, i) => isTheirs(one) && (times.size > 0 || [...before, ...its.slice(0, i)].some(({ line }) => line.program && !line.d)))
      for (const one of found) notTheirs(one)
      for (const of of agents) {
        const b = before.filter((one) => one.of === of && one.line.from === 'person' && times.has(Date.parse(one.line.at))).map(({ line }) => line.n).reverse()
        if (!b.length) continue
        if (of === agent) found[0]!.line.b = b
        else others.set(of, [...others.get(of) ?? [], ...b])
      }
    }
  }

  /** What [parse] makes of [file], the daemon's, which is [what]: undefined where there is none, null where it can't be read
   *  now, and then it is added to [unread]. */
  private in<T>(file: string, what: string, unread: string[], parse: (text: string) => T): T | null | undefined {
    const value = this.valueOf(file, parse)
    if (value === null) unread.push(what)
    else if (this.told.delete(what)) this.log(`[chief] listen: ${what} can be read again`)
    return value
  }

  /** Read again only when it is another, or some time after that failed; and only once, as a wait here would hold up every agent. */
  private valueOf<T>(file: string, parse: (text: string) => T): T | null | undefined {
    let as: string, value: T | null = null
    try {
      const stat = statSync(file, { bigint: true, throwIfNoEntry: false })
      if (!stat) return undefined
      as = `${stat.ino} ${stat.size} ${stat.mtimeNs}`
    } catch { return null }
    const had = this.read.get(file)
    if (had?.as === as && (had.value !== null || Math.abs(this.now() - had.at) < AGAIN_MS)) return had.value as T | null
    try { value = parse(readFileSync(file, 'utf8')) } catch { /* it can't be told: whoever asks has that */ }
    this.read.set(file, { as, value, at: this.now() })
    return value
  }

  /** When guests had control of one of [agents]; null when that can't be told. By the control's own history, whatever became of
   *  the invitation since. */
  private guestSpans(agents: ReadonlySet<string>, unread: string[]): Span[] | null {
    const shares = this.in(join(this.data, 'harness-shares.json'), 'the list of guests', unread, (text) => { const all = JSON.parse(text) as unknown; if (!Array.isArray(all)) throw new Error('no list'); return all.map(record) })
    if (!shares) return shares === null ? null : []
    const invitations = shares.filter(({ agentId }) => agents.has(String(agentId)))
    if (!invitations.length) return []
    const held = this.in(join(this.data, 'harness-share-control.json'), 'the guests\' control', unread, spansIn)
    return held === null ? null : invitations.flatMap(({ id }) => held?.get(String(id)) ?? [])
  }
}

/** Whether a guest may have written it. */
function isGuests({ line, hasTime }: Waiting, spans: Span[] | null): boolean {
  if (!spans) return true
  const said = Date.parse(line.at)
  return spans.length > 0 && (!hasTime || spans.some(({ at, until }) => said >= at - OFF_MS && said <= until + OFF_MS))
}
