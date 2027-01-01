/**
 * Words that Chief sent and that an agent had not taken yet, followed to their end (devices/harness-pro/docs/chief.md,
 * `sent`). Held is a promise: the person was told that the agent gets them when it finishes. A restart of Harness while
 * they were being typed lost one, and nobody was told (2026-12-29).
 *
 * The core says what becomes of a delivery only while it lives, and a restart ends that. So the agent's conversation is
 * looked at, on whichever computer it is: they stand in it since they were sent, or it rests, went on or ended without them.
 * What waits, and what came of it while Chief was not there, is kept on disk: a digest of the words, never the words.
 *
 * An order for an agent that asks something on its screen waits here too, until that is answered or gone. Its words are in this process alone.
 */
import { createHash } from 'node:crypto'
import type { ChiefLine } from '../chief/types.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteJson, jsonObject, readState } from '../lib/secureState.js'
import type { ChiefWords, Sent } from './chiefSend.js'
import { personAsk, searchableText } from '../lib/sessionSearch/turns.js'
import type { ToastLine } from './toastLine.js'

export const CHIEF_HELD_FILE = 'chief-held.json'
/** Looked at this often in the first minutes, and then this often. */
const SOON_MS = 5_000
const LATER_MS = 30_000
const SOON_FOR_MS = 3 * 60_000
/** An agent that rests this long without them never took them. Less is no sign: held words are typed as it comes to rest,
 *  and on a loaded computer that alone took 16 s. Called lost too soon, they would be sent twice. */
const RESTED_MS = 30_000
/** Prompts reach an agent in the order they were sent, but one or two that were sent before these may still come first. */
const PASSED = 3
/** Two computers' clocks are this close, once one is set by the other's answer. */
const CLOCK_MS = 1_000
/** Past this nobody waits for it any more. */
const KEPT_MS = 24 * 3_600_000
/** More than a person has on the way at once; the oldest goes first. */
const KEPT_MAX = 50
/** One that wants an order no more waits this long to hear whether it still could be stopped on its way. */
const DROP_MS = 1_000
/** So much of the words is compared, and so many lines of a prompt are begun at. */
const COMPARED = 1_000
const LINES = 50

/** What an agent's computer shows of it: `gone` when it has no such agent, `stopped` when it does not run. */
export interface Seen {
  state: 'working' | 'waits' | 'draft' | 'rests' | 'stopped' | 'gone'
  /** Words are on their way to it, wait there until they can be typed (chiefWaits.ts), or were typed and not taken yet: its screen may still read at rest. */
  coming?: true
  /** Its screen could not be read: it is taken for one at work. */
  isUnread?: true
  /** Every prompt in its conversation since the words were sent, by this computer's clock; `at` is missing where its engine
   *  writes no times. None where its computer cannot say. */
  asked?: ReadonlyArray<{ ask: string; at?: number }>
  /** It wasn't read back to before that: it may have begun since, or be longer than is read. What isn't in it may be elsewhere. */
  isPart?: true
}

/** What the person was told as they were sent: the agent gets them later, it has them (they were typed into its running
 *  turn), or nobody knows. */
export type SaidOf = 'held' | 'taken' | 'unknown'

interface Held {
  id: string
  agentId: string
  /** The computer it is on. None: an app outside Harness, whose words wait in this process alone. */
  machine?: string
  /** A digest of so many of their letters. */
  words: string
  size: number
  at: number
  said: SaidOf
  /** This process started after they were sent, and Harness here with it: what it held went. */
  isOlder?: true
  /** An order that has not gone: its agent asks something first. */
  first?: true
  /** It was typed into a turn. */
  isTyped?: true
  /** Since when it has rested without them. */
  rests?: number
  /** What came of it, not told yet. */
  end?: End
}
/** `unknown`: nobody knows whether they arrived. `again`: they surely never did, and may the next time (chiefSend.ts). */
export interface End { ok: boolean; reason?: string; unknown?: true; again?: true }

export interface ChiefHeldDeps {
  file: string
  /** This computer. */
  here(): string
  /** What that agent does, and was asked [since] then. Undefined while its computer cannot be asked. */
  look(machine: string, agentId: string, since: number): Promise<Seen | undefined>
  /** Sends an order that waited, under its [id] (chiefSend.ts). */
  send(words: ChiefWords, id: string): Promise<Sent>
  /** False while Chief is not there. */
  tell(line: ChiefLine): boolean
  log(line: string): void
}

export const LOST = {
  rested: 'It has finished and never took them.',
  passed: 'It went on with other work and never took them.',
  stopped: 'It was stopped before it took them.',
  gone: 'It was closed before it took them.',
  restart: 'Harness started again before it took them.',
  late: 'It has not taken them in a day.',
  replaced: 'Newer words took their place.',
  busy: 'It stayed busy and never took them.',
  refused: 'It did not take them.',
  dropped: 'They wanted it no more.',
  unknown: 'No answer came from it. They may have arrived: look before sending them again.',
} as const

/** The end of words that an app outside Harness held, as a dial is told of them (outsideHolds.ts). None while they wait. */
export function endOf({ kind }: ToastLine): End | undefined {
  if (kind === 'queued') return undefined
  if (kind === 'sent') return { ok: true }
  if (kind === 'no_answer') return { ok: false, reason: LOST.unknown, unknown: true }
  if (kind === 'stayed_busy') return { ok: false, reason: LOST.busy, again: true }
  return { ok: false, reason: kind === 'replaced' ? LOST.replaced : LOST.refused }
}

/** As a computer keeps a prompt (lib/commander.ts): flat, and cut. */
export const flatWords = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, COMPARED)
const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex')

const digested = (words: string): Pick<Held, 'words' | 'size'> => { const text = flatWords(searchableText(personAsk(words), COMPARED * 2)); return { words: digestOf(text), size: text.length } }

/** Whether [ask], a prompt as the search index keeps it, holds those words from the start of a line on: words sent one after
 *  the other, or left in its box and typed on, are one prompt there. */
function holds({ words, size }: Pick<Held, 'words' | 'size'>, ask: string): boolean {
  const lines = ask.split('\n')
  return lines.slice(0, LINES).some((_line, i) => digestOf(flatWords(lines.slice(i).join('\n')).slice(0, size)) === words)
}

/** Whether [ask], as `Seen` has it, holds [words]. */
export const isAsked = (words: string, ask: string): boolean => holds(digested(words), ask)

const isHeld = (one: unknown): one is Held => {
  const { id, agentId, machine, words, size, at, said } = (one ?? {}) as Record<string, unknown>
  return typeof id === 'string' && typeof agentId === 'string' && (machine === undefined || typeof machine === 'string')
    && typeof words === 'string' && typeof size === 'number' && typeof at === 'number' && typeof said === 'string'
}

export class ChiefHeld {
  private held: Held[]
  private timer: NodeJS.Timeout | undefined
  /** The file is the next process's. */
  private isOver = false
  /** The orders that wait, and those of them that are on their way. */
  private readonly orders = new Map<string, ChiefWords>()
  private readonly going = new Map<string, Promise<Sent>>()
  /** Those of these that they want no more: they go nowhere where they did not get there. [isLate]: who dropped it waits no longer to hear that. */
  private readonly unwanted = new Map<string, { isLate?: true }>()

  constructor(private readonly deps: ChiefHeldDeps) {
    const read = readState(deps.file, 'cache', (text) => { const { held } = jsonObject(text); return Array.isArray(held) ? held.filter(isHeld) : [] })
    this.held = read.state === 'ok' ? read.value : []
    for (const one of this.held) {
      one.isOlder = true
      delete one.rests
      // What waited in this process is gone with the last one.
      if (one.machine === undefined || one.first) one.end ??= { ok: false, reason: LOST.restart, ...(one.first && { again: true }) }
    }
    this.soon()
  }

  /** [words] were sent to that agent [at] then, under [id], which `sent` tells their end by. */
  follow({ words, ...sent }: { id: string; agentId: string; machine?: string; words: string; at: number; said: SaidOf; first?: true }): void {
    this.held.push({ ...sent, ...digested(words) })
    // An order that has yet to go stays: of these there are never more than are kept.
    const oldest = this.held.length > KEPT_MAX ? this.held.find((one) => one.id !== sent.id && !this.orders.has(one.id)) : undefined
    if (oldest) this.held = this.held.filter((one) => one !== oldest)
    this.keep()
    this.soon()
  }

  /** An order for an agent that asks something on its screen: it goes by itself once that is answered or gone. False where too many wait. */
  wait({ id, machine, ...words }: ChiefWords & { id: string; machine: string }): boolean {
    if (this.orders.size >= KEPT_MAX) return false
    const isBehind = this.waits(words.agentId)
    this.orders.set(id, { ...words, machine })
    this.follow({ id, agentId: words.agentId, machine, words: words.text, at: Date.now(), said: 'held', first: true })
    // What the one before it waits for may be over by now.
    if (isBehind) this.closed(words.agentId)
    return true
  }

  /** Whether an order for that agent has yet to go. One that is said now goes behind it: "Stop." had come after "Go on." */
  waits(agentId: string): boolean { return this.waiting.some((one) => one.agentId === agentId && (one.first || this.going.has(one.id))) }

  /** They want it no more. False: it went. Undefined: nobody knows, it is typed later, or it is none of these, but of another computer. */
  async drop(id: string): Promise<boolean | undefined> {
    const one = this.held.find((held) => held.id === id), sending = this.going.get(id)
    if (!one || one.end) return undefined
    if (sending) {
      const unwanted = this.unwanted.get(id) ?? {}
      this.unwanted.set(id, unwanted)
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => { unwanted.isLate = true; resolve(undefined) }, DROP_MS) })
      const sent = await Promise.race([sending, late]).catch(() => undefined).finally(() => clearTimeout(timer))
      return !sent ? undefined : !sent.ok ? (sent.unknown ? undefined : true) : sent.asks ? true : sent.held ? undefined : false
    }
    if (!one.first) return undefined
    this.forgo(id)
    return true
  }

  private forgo(id: string): void {
    this.orders.delete(id)
    this.held = this.held.filter((one) => one.id !== id)
    this.keep()
  }

  /** A question of that agent is over. */
  closed(agentId: string): void {
    for (const one of this.waiting) if (one.first && one.agentId === agentId) void this.look(one).catch((error: unknown) => this.deps.log(`[chief] held · ${errorKind(error)}`))
  }

  /** What an app outside Harness made of words that waited for it: it is asked nothing. */
  ended(id: string, end: End): void {
    const one = this.held.find((held) => held.id === id)
    if (one) this.over(one, end)
  }

  /** Chief is there: it hears what came of them meanwhile. */
  came(): void {
    for (const one of [...this.held]) if (one.end) this.over(one, one.end)
  }

  /** The person had everything deleted that Chief keeps from [until] and before. */
  forget(until: number): void {
    this.held = this.held.filter(({ at }) => at > until)
    for (const id of this.orders.keys()) if (!this.held.some((one) => one.id === id)) this.orders.delete(id)
    this.keep()
  }

  /** What waits is followed on by the next process. */
  stop(): void {
    clearTimeout(this.timer)
    this.isOver = true
    this.held = []
    this.orders.clear()
  }

  private get waiting(): Held[] { return this.held.filter((one) => !one.end && one.machine !== undefined) }

  private soon(): void {
    clearTimeout(this.timer)
    const { waiting } = this
    if (waiting.length === 0) return
    const isNew = waiting.some((one) => Date.now() - one.at < SOON_FOR_MS)
    this.timer = setTimeout(() => {
      void Promise.all(waiting.map((one) => this.look(one).catch((error: unknown) => this.deps.log(`[chief] held · ${errorKind(error)}`)))).then(() => this.soon())
    }, isNew ? SOON_MS : LATER_MS).unref()
  }

  private async look(one: Held): Promise<void> {
    const seen = await this.deps.look(one.machine!, one.agentId, one.at - CLOCK_MS)
    // Told of, or forgotten, meanwhile; or on its way.
    if (one.end || !this.held.includes(one) || this.going.has(one.id)) return
    const end = !seen ? undefined : one.first ? await this.goes(one, seen) : this.endBy(one, seen)
    if (one.end || !this.held.includes(one)) return
    if (end) this.over(one, end)
    else if (Date.now() - one.at > KEPT_MS) this.over(one, { ok: false, reason: LOST.late, unknown: true })
  }

  /** Sends an order that waited, where its agent asks nothing any more. What came of it: undefined while it waits, or is followed on as any words are. */
  private async goes(one: Held, { state }: Seen): Promise<End | undefined> {
    const words = this.orders.get(one.id)
    // Those said before it go first.
    if (!words || this.held.find((other) => (other.first || this.going.has(other.id)) && !other.end && other.agentId === one.agentId) !== one) return undefined
    if (state === 'gone' || state === 'stopped') return { ok: false, reason: LOST[state] }
    if (state === 'waits') return undefined
    const { at } = one
    // Harness may end before it hears whether they got there: the next one looks for them in the conversation, as for any words.
    delete one.first
    Object.assign(one, { at: Date.now(), ...digested(words.text) })
    this.keep()
    try {
      const sending = this.deps.send(words, one.id)
      this.going.set(one.id, sending)
      const sent = await sending
      if (sent.ok ? !sent.asks : true) this.orders.delete(one.id)
      if (sent.ok && sent.held && !sent.asks) {
        if (sent.isTyped) { one.isTyped = true; this.keep() }
        return undefined
      }
      if (!sent.ok && sent.unknown) return undefined
      if (sent.ok && !sent.asks) return { ok: true }
      // It did not get there. Whoever still waits in [drop] hears it from that.
      const unwanted = this.unwanted.get(one.id)
      if (unwanted?.isLate) return { ok: false, reason: LOST.dropped }
      if (unwanted) { this.forgo(one.id); return undefined }
      if (!sent.ok) return { ok: false, reason: sent.reason, ...(sent.again && { again: true }) }
      Object.assign(one, { at, first: true })
      this.keep()
      return undefined
    } finally {
      this.going.delete(one.id)
      this.unwanted.delete(one.id)
      // The next one goes at once, and none does while this waits on.
      if (!one.first) this.closed(one.agentId)
    }
  }

  /** What [seen] says came of them: undefined while they may still come. */
  private endBy(one: Held, { state, coming, asked, isPart }: Seen): End | undefined {
    const now = Date.now(), mine = asked?.filter(({ ask }) => holds(one, ask))
    if (mine?.some(({ at }) => at !== undefined)) return { ok: true }
    // One that was typed, and that nobody can look for, is called lost by nobody: it had gone a second time.
    const lost = (reason: string): End => (reason !== LOST.unknown ? { ok: false, reason } : one.isTyped ? { ok: true } : { ok: false, reason, unknown: true })
    if (state === 'gone') return lost(LOST.gone)
    // With no time to it, it may be from before; and a conversation that cannot be read says nothing of what is in it.
    const isSure = mine?.length === 0 && !isPart
    if (state === 'stopped') return lost(isSure ? LOST.stopped : LOST.unknown)
    // Its computer has words for it that it types as soon as it can, and these may be among them.
    if (coming) { delete one.rests; return undefined }
    // Harness here holds nothing from before it started: what it had typed is in the agent's box at most, where nobody sends it.
    const isDropped = one.isOlder && one.machine === this.deps.here()
    if (state === 'rests' || (isDropped && state === 'draft')) one.rests ??= now
    else delete one.rests
    const later = asked?.filter(({ at }) => at !== undefined && now - at >= RESTED_MS).length ?? 0
    const isPassed = later >= (isDropped ? 1 : PASSED), hasRested = one.rests !== undefined && now - one.rests >= RESTED_MS
    if (!isPassed && !hasRested) return undefined
    // Its conversation was read, and they are not in it.
    return isSure ? { ok: false, reason: isDropped ? LOST.restart : isPassed ? LOST.passed : LOST.rested, again: true } : lost(LOST.unknown)
  }

  private over(one: Held, end: End): void {
    // Said already: that it has them, or that nobody knows.
    const isNews = end.ok ? one.said !== 'taken' : !end.unknown || one.said === 'held'
    const isTold = !isNews || this.deps.tell({ sent: { id: one.id, agentId: one.agentId, ...end } })
    if (!one.end) this.deps.log(`[chief] held · ${end.ok ? 'taken' : 'lost'} after ${Math.round((Date.now() - one.at) / 1_000)}s${isTold ? '' : ' · to be told'}`)
    one.end = end
    this.orders.delete(one.id)
    if (isTold) this.held = this.held.filter((other) => other !== one)
    this.keep()
  }

  private keep(): void {
    if (this.isOver) return
    try {
      atomicWriteJson(this.deps.file, { held: this.held }, 'cache')
    } catch (error) {
      // They are followed until this process ends.
      this.deps.log(`[chief] held not kept · ${errorKind(error)}`)
    }
  }
}
