/**
 * Words that Chief sent and that an agent had not taken yet, followed to their end (devices/harness-pro/docs/chief.md,
 * `sent`). Held is a promise: the person was told that the agent gets them when it finishes. A restart of Harness while
 * they were being typed lost one, and nobody was told (2026-12-29).
 *
 * The core says what becomes of a delivery only while it lives, and a restart ends that. So the agent's conversation is
 * looked at, on whichever computer it is: they stand in it since they were sent, or it rests, went on or ended without them.
 * What waits, and what came of it while Chief was not there, is kept on disk: a digest of the words, never the words.
 */
import { createHash, randomUUID } from 'node:crypto'
import type { ChiefLine } from '../chief/types.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteJson, jsonObject, readState } from '../lib/secureState.js'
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
/** So much of the words is compared, and so many lines of a prompt are begun at. */
const COMPARED = 1_000
const LINES = 50

/** What an agent's computer shows of it: `gone` when it has no such agent, `stopped` when it does not run. */
export interface Seen {
  state: 'working' | 'waits' | 'draft' | 'rests' | 'stopped' | 'gone'
  /** Every prompt in its conversation since the words were sent, by this computer's clock; `at` is missing where its engine
   *  writes no times. None where its computer cannot say. */
  asked?: ReadonlyArray<{ ask: string; at?: number }>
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
  /** Since when it has rested without them. */
  rests?: number
  /** What came of it, not told yet. */
  end?: End
}
interface End { ok: boolean; reason?: string }

export interface ChiefHeldDeps {
  file: string
  /** This computer. */
  here(): string
  /** What that agent does, and was asked [since] then. Undefined while its computer cannot be asked. */
  look(machine: string, agentId: string, since: number): Promise<Seen | undefined>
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
  unknown: 'No answer came from it. They may have arrived: look before sending them again.',
} as const

/** The end of words that an app outside Harness held, as a dial is told of them (outsideHolds.ts). None while they wait. */
export function endOf({ kind }: ToastLine): { ok: boolean; reason?: string } | undefined {
  if (kind === 'queued') return undefined
  if (kind === 'sent') return { ok: true }
  return { ok: false, reason: kind === 'replaced' ? LOST.replaced : kind === 'stayed_busy' ? LOST.busy : kind === 'no_answer' ? LOST.unknown : LOST.refused }
}

/** As a computer keeps a prompt (lib/commander.ts): flat, and cut. */
export const flatWords = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, COMPARED)
const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Whether [ask], a prompt as the search index keeps it, holds those words from the start of a line on: words sent one after
 *  the other, or left in its box and typed on, are one prompt there. */
function holds({ words, size }: Held, ask: string): boolean {
  const lines = ask.split('\n')
  return lines.slice(0, LINES).some((_line, i) => digestOf(flatWords(lines.slice(i).join('\n')).slice(0, size)) === words)
}

const isHeld = (one: unknown): one is Held => {
  const { id, agentId, machine, words, size, at, said } = (one ?? {}) as Record<string, unknown>
  return typeof id === 'string' && typeof agentId === 'string' && (machine === undefined || typeof machine === 'string')
    && typeof words === 'string' && typeof size === 'number' && typeof at === 'number' && typeof said === 'string'
}

export class ChiefHeld {
  private held: Held[]
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly deps: ChiefHeldDeps) {
    const read = readState(deps.file, 'cache', (text) => { const { held } = jsonObject(text); return Array.isArray(held) ? held.filter(isHeld) : [] })
    this.held = read.state === 'ok' ? read.value : []
    for (const one of this.held) {
      one.isOlder = true
      delete one.rests
      // What waited in this process is gone with the last one.
      if (one.machine === undefined) one.end ??= { ok: false, reason: LOST.restart }
    }
    this.soon()
  }

  /** [words] were sent to that agent [at] then. Their id, which `sent` tells their end by. */
  follow({ words, ...sent }: { agentId: string; machine?: string; words: string; at: number; said: SaidOf }): string {
    const id = randomUUID(), text = flatWords(searchableText(personAsk(words), COMPARED * 2))
    this.held.push({ id, ...sent, words: digestOf(text), size: text.length })
    if (this.held.length > KEPT_MAX) this.held.shift()
    this.keep()
    this.soon()
    return id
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
    this.keep()
  }

  /** What waits is followed on by the next process. */
  stop(): void {
    clearTimeout(this.timer)
    this.held = []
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
    // Told of, or forgotten, meanwhile.
    if (one.end || !this.held.includes(one)) return
    const end = seen && this.endBy(one, seen)
    if (end) this.over(one, end)
    else if (Date.now() - one.at > KEPT_MS) this.over(one, { ok: false, reason: LOST.late })
  }

  /** What [seen] says came of them: undefined while they may still come. */
  private endBy(one: Held, { state, asked }: Seen): End | undefined {
    const now = Date.now(), mine = asked?.filter(({ ask }) => holds(one, ask))
    if (mine?.some(({ at }) => at !== undefined)) return { ok: true }
    const lost = (reason: string): End => ({ ok: false, reason })
    if (state === 'gone') return lost(LOST.gone)
    // With no time to it, it may be from before; and a conversation that cannot be read says nothing of what is in it.
    const isSure = mine?.length === 0
    if (state === 'stopped') return lost(isSure ? LOST.stopped : LOST.unknown)
    // Harness here holds nothing from before it started: what it had typed is in the agent's box at most, where nobody sends it.
    const isDropped = one.isOlder && one.machine === this.deps.here()
    if (state === 'rests' || (isDropped && state === 'draft')) one.rests ??= now
    else delete one.rests
    const later = asked?.filter(({ at }) => at !== undefined && now - at >= RESTED_MS).length ?? 0
    const isPassed = later >= (isDropped ? 1 : PASSED), hasRested = one.rests !== undefined && now - one.rests >= RESTED_MS
    if (!isPassed && !hasRested) return undefined
    return lost(!isSure ? LOST.unknown : isDropped ? LOST.restart : isPassed ? LOST.passed : LOST.rested)
  }

  private over(one: Held, end: End): void {
    // Said already: that it has them, or that nobody knows.
    const isNews = end.ok ? one.said !== 'taken' : end.reason !== LOST.unknown || one.said === 'held'
    const isTold = !isNews || this.deps.tell({ sent: { id: one.id, agentId: one.agentId, ...end } })
    if (!one.end) this.deps.log(`[chief] held · ${end.ok ? 'taken' : 'lost'} after ${Math.round((Date.now() - one.at) / 1_000)}s${isTold ? '' : ' · to be told'}`)
    one.end = end
    if (isTold) this.held = this.held.filter((other) => other !== one)
    this.keep()
  }

  private keep(): void {
    try {
      atomicWriteJson(this.deps.file, { held: this.held }, 'cache')
    } catch (error) {
      // They are followed until this process ends.
      this.deps.log(`[chief] held not kept · ${errorKind(error)}`)
    }
  }
}
