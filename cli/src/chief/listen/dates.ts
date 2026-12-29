/**
 * When each thing was said. A history says it of nothing (`session_get`); the computer's own search index keeps when each
 * turn began and the words that began it, a long turn in several rows each with its own time (`session_tail`), and reads
 * no transcript to tell. So what begins a row has that row's time, and what lies between two is spread over the time
 * between: over a day of 28 agents half of the messages came within 45 s of when they were written and nine of ten within
 * 3 minutes, where the start of their turn was off by 94 s and 17 minutes.
 */
import type { Daemon } from '../../agentClient/daemon.js'
import { personAsk, searchableText } from '../../lib/sessionSearch/turns.js'
import { authorOf } from './authors.js'
import type { Said } from './history.js'
import type { KeptLine } from './kept.js'

/** A turn as the index has it, a long one in several, each with its own time. */
export interface Turn { at: number; ask: string; answer: string; tools: string }
/** `start`: how its ask begins, as a prompt's own start is made. */
interface Row extends Turn { start: string }

/** The most text a page of turns holds (sessionSearch/store.ts `TAIL_CHARS_MAX`). */
const PAGE_CHARS = 64_000
/** How many turns further back the same words are looked for. */
const LOOKED_THROUGH = 40
/** A prompt's row is the next one that has words of its own, or as good as: over 28 agents' day the history had 84 prompts
 *  the index lacks (a Stop hook's line in an open turn), and the index one the history lacks. Looked for further on, the
 *  same line from hours before was taken for it, and all that lay between was lost. */
const PASSED = 2
/** A message takes so long where nothing says how long. */
const EACH_MS = 15_000
/** How much of a message is looked for in a row, and how much of an agent's words it takes to know one by. */
const START = 80
const TELLING = 12
/** How much earlier than it was written a message may be thought to be. */
const SLACK_MS = 60_000
/** Words this long may be a schedule's, when they come again and again. */
export const SAID_AGAIN = 40
/** So many times at least, and as far apart each time but for so much: a person gives a long order again too, when they
 *  want it. */
const TIMES = 3
const APART = 0.1
/** Whether something that happened at [times] comes by the clock. */
export function isRegular(times: readonly number[]): boolean {
  const last = [...new Set(times)].sort((a, b) => a - b).slice(-(TIMES + 1)), gaps = last.slice(1).map((time, i) => time - last[i])
  if (gaps.length < TIMES - 1) return false
  const middle = [...gaps].sort((a, b) => a - b)[gaps.length >> 1]
  return gaps.every((gap) => Math.abs(gap - middle) <= middle * APART)
}

const string = (value: unknown): string => (typeof value === 'string' ? value : '')
const wordsOf = (text: string): string => searchableText(personAsk(text.slice(0, 8_000)), 4_000)
const startOf = (text: string): string => wordsOf(text).slice(0, START).trim()
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** A conversation's turns, newest first, a page at a time as they are asked for. */
export class Turns {
  private readonly read: Row[] = []
  private before: number | undefined
  private isOver = false
  /** The turns from here on are older than every message dated so far. */
  private next = 0

  constructor(private readonly line: Pick<Daemon, 'request'>, private readonly session: string) {}

  /** The turn [index] back from the newest; null past the first, or where the computer keeps no index. */
  async at(index: number): Promise<Row | null> {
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
      for (const { at, ask, answer, tools } of rows.reverse()) if (typeof at === 'number') this.read.push({ at, ask: string(ask), answer: string(answer), tools: string(tools), start: ask ? startOf(string(ask)) : '' })
    })().finally(() => { this.loading = null })
  }
  private loading: Promise<void> | null = null

  /** Those from after [time], oldest first, for a turn too large for its history to be read. */
  async since(time: number): Promise<Turn[]> {
    const turns: Turn[] = []
    for (let turn = await this.at(0); turn && turn.at > time && turns.length < LOOKED_THROUGH; turn = await this.at(turns.length)) turns.push(turn)
    return turns.reverse()
  }

  /** What came after [kept] in a conversation its agent left, oldest first: the rest of the turn that the newest of it is in,
   *  and every turn after. [time] is when that newest one was written, about: of a call or a prompt that was made more than
   *  once it tells which. */
  async after(kept: readonly KeptLine[], time: number): Promise<Turn[]> {
    let older = 0
    while (older < LOOKED_THROUGH) {
      const turn = await this.at(this.next)
      if (!turn) break
      if (turn.at <= time) older++
      this.next++
    }
    const rows = this.read.slice(0, this.next)
    for (const line of [...kept].reverse()) {
      const known = rows.findIndex((turn) => turn.at <= time + SLACK_MS && holds(turn, line))
      // Its clock may have been set since.
      const row = known >= 0 ? known : rows.findIndex((turn) => holds(turn, line))
      if (row >= 0) return [restOf(rows[row], kept), ...rows.slice(0, row).reverse()].filter(({ ask, answer, tools }) => ask || answer || tools)
    }
    return rows.filter(({ at }) => at > time).reverse()
  }

  /** When those of [said] came that the index tells of, by their place there: each prompt, and what begins a row further on
   *  in a long turn. Nothing from before [until]. Asked again for what was said before [said], it goes on from there. */
  async datesOf(said: readonly Said[], until: number): Promise<Map<number, number>> {
    const dates = new Map<number, number>(), starts = said.map(({ prompt }) => (prompt === undefined ? '' : startOf(prompt)))
    let end = said.length
    for (let i = end - 1; i >= 0; i--) {
      const row = starts[i] ? await this.rowOf(starts[i], starts.slice(0, i), until) : null
      if (row === null) continue
      dates.set(i, this.read[row].at)
      follow(said, i + 1, end, this.read.slice(this.next, row + 1).reverse(), dates)
      this.next = row + 1
      end = i
    }
    // What a turn went on to say whose prompt was before [said], or before [until]: then nothing is left of it.
    const rows: Turn[] = []
    for (let row = this.next; ; row++) {
      const turn = await this.at(row)
      if (!turn || turn.at < until) { this.next = row; break }
      if (turn.ask) break
      rows.unshift(turn)
    }
    follow(said, 0, end, [{ at: 0, ask: '', answer: '', tools: '' }, ...rows], dates)
    return dates
  }

  /** What is dated from here on was said before [time]. */
  async startBefore(time: number): Promise<void> {
    for (let turn = await this.at(this.next); turn && turn.at >= time; turn = await this.at(this.next)) this.next++
  }

  /** Whether the index has more from after [time], older than what was dated so far. */
  async hasMore(time: number): Promise<boolean> {
    const turn = await this.at(this.next)
    return !!turn && turn.at >= time
  }

  /** The next row that began with [start]; not past one of [earlier], which came before it. */
  private async rowOf(start: string, earlier: readonly string[], until: number): Promise<number | null> {
    for (let row = this.next, passed = 0; passed <= PASSED; row++) {
      const turn = await this.at(row)
      if (!turn || turn.at < until) return null
      if (!turn.start) continue
      if (turn.start === start) return row
      if (earlier.includes(turn.start)) return null
      passed++
    }
    return null
  }

  /** When the person themselves last wrote, among the newest [most] turns; null for never. */
  async lastFromPerson(most: number): Promise<number | null> {
    const schedules = new Set<string>()
    for (let index = 0; index < most; index++) {
      const turn = await this.at(index)
      if (!turn) return null
      const words = turn.ask && wordsOf(turn.ask)
      if (!words || schedules.has(words) || authorOf(turn.ask)?.from !== 'person') continue
      if (!isRegular([turn.at, ...await this.timesOf(turn.ask, index + 1)])) return turn.at
      schedules.add(words)
    }
    return null
  }

  /** When [ask], which is long, was said word for word among the turns further back than the first [from]. */
  async timesOf(ask: string, from: number): Promise<number[]> {
    const words = wordsOf(ask), times: number[] = []
    if (words.length < SAID_AGAIN) return times
    for (let index = from; index < from + LOOKED_THROUGH; index++) {
      const turn = await this.at(index)
      if (!turn) break
      if (turn.ask && wordsOf(turn.ask) === words) times.push(turn.at)
    }
    return times
  }
}

/** A long message is kept with its end, and in a row its end tells it best. */
const endOf = (text: string): string => searchableText(text, Infinity).slice(-200)
const callsOf = ({ tools }: Turn): string[] => tools.split('\n').map((call) => flat(call).slice(0, START))

/** Whether [row] has [line]. A short word of the agent's may be part of any other. */
function holds(row: Row, { from, text }: KeptLine): boolean {
  if (from === 'tool') return callsOf(row).includes(flat(text).slice(0, START))
  if (from === 'agent') return text.length >= TELLING && row.answer.includes(endOf(text))
  return !!row.start && row.start === startOf(text)
}

/** What [row] has after the newest of [kept] that is in it. */
function restOf(row: Row, kept: readonly KeptLine[]): Turn {
  const calls = callsOf(row)
  /** Where the newest of those from [who] that are in it ends. */
  const taken = (who: KeptLine['from'], end: (text: string) => number): number => kept.filter(({ from }) => from === who).map(({ text }) => end(text)).findLast((at) => at > 0) ?? 0
  const call = taken('tool', (text) => calls.lastIndexOf(flat(text).slice(0, START)) + 1)
  const word = taken('agent', (text) => {
    const end = endOf(text), at = row.answer.lastIndexOf(end)
    return at < 0 ? 0 : at + end.length
  })
  return { at: row.at, ask: '', answer: row.answer.slice(word).trim(), tools: row.tools.split('\n').slice(call).join('\n') }
}

/** Dates in [dates] what begins each of [rows] but the first, which [said] from [from] to [to] goes on in: rows hold a
 *  turn's words and calls in their order, and split none. */
function follow(said: readonly Said[], from: number, to: number, rows: readonly Turn[], dates: Map<number, number>): void {
  if (rows.length < 2) return
  const held = rows.map((row) => ({ at: row.at, words: flat(row.answer), calls: callsOf(row) }))
  /** Where message [i] ends in row [on] past what was found there: its place among the calls, or in the words. -1: nowhere. */
  const endIn = (i: number, on: number, calls = 0, words = 0): number => {
    if (i >= to || on >= held.length) return -1
    const start = flat(said[i].text).slice(0, START), isCall = said[i].from === 'tool'
    const at = isCall ? held[on].calls.indexOf(start, calls) : held[on].words.indexOf(start, words)
    return at < 0 ? -1 : at + (isCall ? 1 : start.length)
  }
  let row = 0, calls = 0, words = 0
  for (let i = from; i < to; i++) {
    let end = endIn(i, row, calls, words)
    if (end < 0) {
      // A further row only where the next message goes on from there: a call is made again hours later, and a short word is
      // part of many others.
      const next = held.findIndex((_, on) => on > row && endIn(i, on) >= 0 && (endIn(i + 1, on) >= 0 || endIn(i + 1, on + 1) >= 0))
      if (next < 0) continue
      dates.set(i, held[next].at)
      row = next
      calls = words = 0
      end = endIn(i, row)
    }
    if (said[i].from === 'tool') calls = end
    else words = end
  }
}

/**
 * When each of [said] was written, oldest first: those in [known] at their time, and those between two spread evenly over
 * the time between. What follows a turn's last known one follows at the pace of the rest, up to the next turn, as nothing
 * says when a turn ended. [from]: all came after it. [to]: when the last came. [before]: all came before it.
 */
export function spread(said: ReadonlyArray<Pick<Said, 'prompt'>>, known: ReadonlyMap<number, number>, { from, to, before }: { from?: number; to?: number; before: number }): number[] {
  const times: number[] = [], last = said.length - 1
  const marks = [...known].sort(([a], [b]) => a - b)
  if (to !== undefined && last >= 0 && !known.has(last)) marks.push([last, to])
  // A prompt begins a turn, and how long the one before it had been over is not known.
  const isOneTurn = (i: number): boolean => said[i].prompt === undefined || !known.has(i)
  const paces = marks.flatMap(([i, at], k) => (k && isOneTurn(i) ? [(at - marks[k - 1][1]) / (i - marks[k - 1][0])] : [])).sort((a, b) => a - b)
  const each = paces.length ? paces[paces.length >> 1] : EACH_MS
  let i = -1, at = from ?? marks[0]?.[1] ?? before
  for (const [next, time] of [...marks, [said.length, before] as const]) {
    const end = Math.max(at, time), isSpread = next < said.length && isOneTurn(next)
    for (let k = i + 1; k < next; k++) times.push(isSpread ? at + (end - at) * (k - i) / (next - i) : Math.min(end, at + each * (k - i)))
    if (next < said.length) times.push(end)
    i = next
    at = end
  }
  return times
}
