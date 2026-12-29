/**
 * When each thing was said. A history says it of nothing (`session_get`), so a message that is heard as it comes has the
 * time it was heard, and one from before Chief looked has its turn's: the computer's own search index keeps when each
 * turn began and the words that began it (`session_tail`), and reads no transcript to tell.
 */
import type { Daemon } from '../../agentClient/daemon.js'
import { personAsk, searchableText } from '../../lib/sessionSearch/turns.js'
import { authorOf } from './authors.js'
import type { Said } from './history.js'

interface Turn { at: number; ask: string }

/** The most text a page of turns holds (sessionSearch/store.ts `TAIL_CHARS_MAX`). */
const PAGE_CHARS = 64_000
/** How far on a prompt's turn is looked for: one the index has no words of (another session's message) is not there. */
const LOOKED_THROUGH = 40
/** The same words this long, more than once: a schedule's, not a person's. */
export const SAID_ONCE = 40

const wordsOf = (text: string): string => searchableText(personAsk(text.slice(0, 8_000)), 4_000)
const startOf = (text: string): string => wordsOf(text).slice(0, 80).trim()

/** A conversation's turns, newest first, a page at a time as they are asked for. */
export class Turns {
  private readonly read: Turn[] = []
  private before: number | undefined
  private isOver = false

  constructor(private readonly line: Pick<Daemon, 'request'>, private readonly session: string) {}

  /** The turn [index] back from the newest; null past the first, or where the computer keeps no index. */
  async at(index: number): Promise<Turn | null> {
    while (index >= this.read.length && !this.isOver) {
      const page = await this.line.request('session_tail', { sessionId: this.session, maxChars: PAGE_CHARS, ...(this.before === undefined ? {} : { beforeTurn: this.before }) })
      const rows = (Array.isArray(page.rows) ? page.rows : []) as Array<{ turn?: unknown; at?: unknown; ask?: unknown }>
      const first = rows[0]?.turn
      if (page.hasMore !== true || typeof first !== 'number' || first === this.before) this.isOver = true
      else this.before = first
      for (const row of rows.reverse()) if (typeof row.at === 'number') this.read.push({ at: row.at, ask: typeof row.ask === 'string' ? row.ask : '' })
    }
    return this.read[index] ?? null
  }

  /** When each prompt of [said] came, by its place there; nothing for one from before [until], or not found. */
  async datesOf(said: readonly Said[], until: number): Promise<Map<number, number>> {
    const dates = new Map<number, number>()
    let next = 0
    for (let i = said.length - 1; i >= 0; i--) {
      const start = said[i].prompt === undefined ? '' : startOf(said[i].prompt!)
      if (!start) continue
      for (let index = next; index < next + LOOKED_THROUGH; index++) {
        const turn = await this.at(index)
        if (!turn || turn.at < until) break
        if (startOf(turn.ask) !== start) continue
        dates.set(i, turn.at)
        next = index + 1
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
      if (words.length < SAID_ONCE || !(await this.saysAgain(words, index + 1))) return turn.at
      schedules.add(words)
    }
    return null
  }

  private async saysAgain(words: string, from: number): Promise<boolean> {
    for (let index = from; index < from + LOOKED_THROUGH; index++) {
      const turn = await this.at(index)
      if (!turn) return false
      if (turn.ask && wordsOf(turn.ask) === words) return true
    }
    return false
  }
}
