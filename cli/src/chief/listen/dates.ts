/**
 * When each thing was said. A history says it of nothing (`session_get`), so a message that is heard as it comes has the
 * time it was heard, and one from before Chief looked has its turn's: the computer's own search index keeps when each
 * turn began and the words that began it (`session_tail`), and reads no transcript to tell.
 */
import type { Daemon } from '../../agentClient/daemon.js'
import { personAsk, searchableText } from '../../lib/sessionSearch/turns.js'
import { authorOf } from './authors.js'
import type { Said } from './history.js'

/** A turn as the index has it, a long one in several, each with its own time. */
export interface Turn { at: number; ask: string; answer: string; tools: string }

/** The most text a page of turns holds (sessionSearch/store.ts `TAIL_CHARS_MAX`). */
const PAGE_CHARS = 64_000
/** How far on a prompt's turn is looked for: one the index has no words of (another session's message) is not there. */
const LOOKED_THROUGH = 40
/** The same words this long, more than once: a schedule's, not a person's. */
export const SAID_ONCE = 40

const string = (value: unknown): string => (typeof value === 'string' ? value : '')
const wordsOf = (text: string): string => searchableText(personAsk(text.slice(0, 8_000)), 4_000)
const startOf = (text: string): string => wordsOf(text).slice(0, 80).trim()

/** A conversation's turns, newest first, a page at a time as they are asked for. */
export class Turns {
  private readonly read: Turn[] = []
  private before: number | undefined
  private isOver = false
  /** The turns from here on are older than every message dated so far. */
  private next = 0

  constructor(private readonly line: Pick<Daemon, 'request'>, private readonly session: string) {}

  /** The turn [index] back from the newest; null past the first, or where the computer keeps no index. */
  async at(index: number): Promise<Turn | null> {
    while (index >= this.read.length && !this.isOver) await this.more()
    return this.read[index] ?? null
  }

  /** Reads back to [time], ahead of being asked for: beside the pages of the history, not after each. */
  async reach(time: number): Promise<void> {
    while (!this.isOver && !(this.read.length && this.read.at(-1)!.at < time)) await this.more()
  }

  private more(): Promise<void> {
    return this.loading ??= (async () => {
      const page = await this.line.request('session_tail', { sessionId: this.session, maxChars: PAGE_CHARS, ...(this.before === undefined ? {} : { beforeTurn: this.before }) })
      const rows = (Array.isArray(page.rows) ? page.rows : []) as Array<{ turn?: unknown } & { [part in keyof Turn]?: unknown }>
      const first = rows[0]?.turn
      if (page.hasMore !== true || typeof first !== 'number' || first === this.before) this.isOver = true
      else this.before = first
      for (const { at, ask, answer, tools } of rows.reverse()) if (typeof at === 'number') this.read.push({ at, ask: string(ask), answer: string(answer), tools: string(tools) })
    })().finally(() => { this.loading = null })
  }
  private loading: Promise<void> | null = null

  /** Those from after [time], oldest first, for a turn too large for its history to be read. */
  async since(time: number): Promise<Turn[]> {
    const turns: Turn[] = []
    for (let turn = await this.at(0); turn && turn.at > time && turns.length < LOOKED_THROUGH; turn = await this.at(turns.length)) turns.push(turn)
    return turns.reverse()
  }

  /** When each prompt of [said] came, by its place there; nothing for one from before [until], or not found. Asked again
   *  for what was said before [said], it goes on from there. */
  async datesOf(said: readonly Said[], until: number): Promise<Map<number, number>> {
    const dates = new Map<number, number>()
    for (let i = said.length - 1; i >= 0; i--) {
      const start = said[i].prompt === undefined ? '' : startOf(said[i].prompt!)
      if (!start) continue
      for (let index = this.next; index < this.next + LOOKED_THROUGH; index++) {
        const turn = await this.at(index)
        if (!turn || turn.at < until) break
        if (startOf(turn.ask) !== start) continue
        dates.set(i, turn.at)
        this.next = index + 1
        break
      }
    }
    return dates
  }

  /** When the person themselves last wrote, among the newest [most] turns; null for never. */
  async lastFromPerson(most: number): Promise<number | null> {
    const schedules = new Set<string>()
    for (let index = 0; index < most; index++) {
      const turn = await this.at(index)
      if (!turn) return null
      const words = turn.ask && wordsOf(turn.ask)
      if (!words || schedules.has(words) || authorOf(turn.ask)?.from !== 'person') continue
      if (!(await this.saysAgain(turn.ask, index + 1))) return turn.at
      schedules.add(words)
    }
    return null
  }

  /** Whether [ask] is said word for word again further back than the first [from] turns, and is too long to be so by
   *  chance: a schedule says it. */
  async saysAgain(ask: string, from: number): Promise<boolean> {
    const words = wordsOf(ask)
    if (words.length < SAID_ONCE) return false
    for (let index = from; index < from + LOOKED_THROUGH; index++) {
      const turn = await this.at(index)
      if (!turn) return false
      if (turn.ask && wordsOf(turn.ask) === words) return true
    }
    return false
  }
}
