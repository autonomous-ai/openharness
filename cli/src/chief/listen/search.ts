/**
 * What comes closest to some words, over the files Listen keeps: what has the most of them, the rare ones for more than the common,
 * what is new before what is old, and what has them near to one another. The files are read as they are: no index is kept beside them.
 *
 * It was the newest that has every word. Those were two agents' about something else, or none at all, as whoever answers a question
 * need not repeat its words (2026-12-30).
 */
import { open } from 'node:fs/promises'
import type { ChiefAgent, ChiefMessage } from '../types.js'
import { isCall, messageOf, shared, type Kept } from './kept.js'

const LIMIT = 20
const LIMIT_MAX = 200
/** Of a whole sentence only so many are looked for: each is a way through every file. */
const WORDS = 8
/** A file is read from its end, so much at a time: a word said yesterday is found without the month before it. With 1 MB, forty
 *  searches left Chief 85 MB larger (2027-01-01). */
const BLOCK = 64 * 1024
/** After so much it may stop at a time that is too old, and not sooner: a conversation taken up again is kept behind newer words. */
const STOP = 1024 * 1024
const FILES_AT_ONCE = 4
const NEW_LINE = 10

/** So old, a message counts for half as much as a new one with the same words. */
const HALF_MS = 24 * 60 * 60_000
/** So many letters apart, its words do too: "Scores now: tests 51, docs 68" says it, and a report that has one word at its top and the
 *  other a page below does not. */
const HALF_APART = 800
/** A word that nobody wrote tells as much as one that so many messages have: it may be one that was heard wrong, and beside a rare one
 *  that is found it is not missed. */
const NOWHERE = 30
/** What an agent tells in passing says less than its answer: "the export is ready, but one file is odd, so I read that one again". */
const IN_PASSING = 0.5
/** Of what calls it as an answer would so many come first: of "my printer" forty agents write "printer" in an hour, and one "your printer".
 *  No more, as what was written since may say it in other words: "your printer" stood in six lines of the day before, and hid what was new. */
const CALLED_FIRST = 3
/** Of so many times as many as were asked for it is looked how near the words stand. */
const WEIGHED = 4

export interface SearchOptions {
  /** Only these agents' conversations. */
  agents?: readonly string[]
  since?: string
  limit?: number
  /** Only what these wrote. */
  by?: ReadonlyArray<ChiefMessage['from']>
  /** What an agent would call it: "your printer", where they ask about "my printer". */
  called?: RegExp
}
/** Whoever writes in words: a notice of Harness's may have any of them, and hides what was said. */
export const WRITERS = ['person', 'agent', 'other'] as const
/** [part]: how much of what was asked for it has, 1 for all: a rare word is more of it than a common one. */
export interface Found { agent: ChiefAgent; message: ChiefMessage; part: number }
/** [has]: which of the words, a bit for each. [isCalled]: it has what an answer would call it, too. */
interface Held extends Omit<Found, 'part'> { has: number; isCalled: boolean }

/** A word as a file's bytes hold it, read as latin-1, one character each: that lower-cases its English at once. Of one with other
 *  letters each way it may be written is looked for, as only the whole text tells that "Đ" is "đ". */
function needlesOf(word: string): string[] {
  const ways = /^[\x20-\x7e]+$/.test(word) ? [word] : [word, word[0]!.toUpperCase() + word.slice(1), word.toUpperCase()]
  return [...new Set(ways.map((way) => Buffer.from(JSON.stringify(way).slice(1, -1)).toString('latin1').toLowerCase()))]
}

const LETTER = /[\p{L}\p{N}]/u
/** Where a word of [text] begins with [word]: "mit" is in no "commit". What begins with a mark may stand anywhere. */
function* placesOf(text: string, word: string): Generator<number> {
  const isFree = !LETTER.test(word[0]!)
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) if (isFree || !at || !LETTER.test(text[at - 1]!)) yield at
}
const isIn = (text: string, word: string): boolean => !placesOf(text, word).next().done
/** Which of [words] are in [text], a bit for each. */
export const hasOf = (words: readonly string[], text: string): number => words.reduce((has, word, i) => (isIn(text, word) ? has | (1 << i) : has), 0)

/** The shortest stretch of [text] that has each of [words] it has at all. */
export function nearest(text: string, words: readonly string[]): { from: number; to: number } {
  const its = words.filter((word) => isIn(text, word)), held = its.map(() => 0)
  const places = its.flatMap((word, i) => [...placesOf(text, word)].map((from) => ({ from, to: from + word.length, i }))).sort((a, b) => a.from - b.from)
  let best = { from: 0, to: its.length ? text.length : 0 }, left = 0
  for (const { to, i } of places) {
    held[i]!++
    while (held.every(Boolean)) {
      const first = places[left++]!
      if (to - first.from < best.to - best.from) best = { from: first.from, to }
      held[first.i]!--
    }
  }
  return best
}

export const wantedOf = (words: string): string[] => [...new Set(words.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean))].slice(0, WORDS)

/** The newest of what has the same of the words. What was told in passing is kept by itself: an agent tells sixty things an hour so, and its
 *  answer of an hour ago was behind all of them. And so is what calls it as an answer would. */
class Newest {
  private readonly groups = new Map<number, Held[]>()
  /** How many messages have each word: the fewer, the more it tells. */
  private readonly counts: number[]
  private readonly pool: number
  constructor(private readonly words: readonly string[], private readonly most: number) {
    this.counts = words.map(() => 0)
    this.pool = most * WEIGHED
  }

  private group(has: number, isCalled: boolean, inPassing: boolean | undefined): number { return has | (isCalled ? 1 << this.words.length : 0) | (inPassing ? 2 << this.words.length : 0) }
  count(has: number): void { for (let i = 0; i < this.counts.length; i++) if (has & (1 << i)) this.counts[i]!++ }
  /** Whether one from [at] would come before one that is kept. */
  wants(has: number, at: string, isCalled = false, inPassing = false): boolean { const kept = this.groups.get(this.group(has, isCalled, inPassing)); return !kept || kept.length < this.pool || kept.at(-1)!.message.at < at }
  add(one: Held): void {
    const key = this.group(one.has, one.isCalled, one.message.update), kept = this.groups.get(key) ?? [], place = kept.findIndex((other) => other.message.at < one.message.at)
    this.groups.set(key, kept)
    kept.splice(place < 0 ? kept.length : place, 0, one)
    if (kept.length > this.pool) kept.length = this.pool
  }

  /** The best first, after what calls it so. Its age is counted from the newest there is. */
  best(): Found[] {
    const all = [...this.groups.values()].flat(), now = all.reduce((newest, { message }) => Math.max(newest, Date.parse(message.at) || 0), 0)
    const tells = this.counts.map((n) => 1 / Math.log2(2 + (n || NOWHERE))), whole = tells.reduce((sum, one) => sum + one, 0)
    const closest = (some: Held[], most: number): Array<Found & { one: Held }> => some.map((one) => {
      const { agent, message, has } = one, part = tells.reduce((sum, tell, i) => (has & (1 << i) ? sum + tell : sum), 0) / whole
      return { agent, message, part, one, worth: part * part * (message.update ? IN_PASSING : 1) / (1 + (now - Date.parse(message.at)) / HALF_MS) }
    }).sort((a, b) => b.worth - a.worth).slice(0, this.pool).map((held) => {
      const { from, to } = nearest(held.message.text.toLowerCase(), this.words)
      return { ...held, worth: held.worth / (1 + (to - from) / HALF_APART) }
    }).sort((a, b) => b.worth - a.worth).slice(0, most)
    const called = closest(all.filter(({ isCalled }) => isCalled), Math.min(CALLED_FIRST, this.most)), first = new Set(called.map(({ one }) => one))
    return [...called, ...closest(all.filter((one) => !first.has(one)), this.most - called.length)].map(({ agent, message, part }) => ({ agent, message, part }))
  }
}

/** The same over messages that are at hand: for what stands in for Listen in a rehearsal or a spec. */
export function searchIn(all: Iterable<Omit<Found, 'part'>>, words: string, { agents, since = '', limit = LIMIT, by, called }: SearchOptions = {}): Found[] {
  const wanted = wantedOf(words), newest = new Newest(wanted, Math.min(LIMIT_MAX, Math.max(1, limit)))
  for (const { agent, message } of all) {
    if ((agents && !agents.includes(agent.id)) || message.at < since || (by && !by.includes(message.from))) continue
    const has = hasOf(wanted, `${agent.name}\n${message.text}`.toLowerCase())
    if (!has) continue
    newest.count(has)
    newest.add({ agent, message, has, isCalled: message.from === 'agent' && (called?.test(message.text) ?? false) })
  }
  return newest.best()
}

export async function search(kept: Kept, words: string, { agents, since = '', limit = LIMIT, by, called, agentOf }: SearchOptions & {
  /** None for one that is no longer known: its words are not shown. */
  agentOf(machine: string, agent: string): ChiefAgent | undefined
}): Promise<Found[]> {
  const wanted = wantedOf(words)
  if (!wanted.length) return []
  const newest = new Newest(wanted, Math.min(LIMIT_MAX, Math.max(1, limit))), needles = wanted.map(needlesOf), all = (1 << wanted.length) - 1
  // The newest files first: once enough is found that has every word, what is older than all of it is not looked at.
  const files = kept.files().filter((file) => !agents || agents.includes(file.agent)).sort((a, b) => b.changedAt - a.changedAt)
  const isPast = (at: string): boolean => at < since || (!newest.wants(all, at) && (!called || !newest.wants(all, at, true)))
  const one = async (): Promise<void> => {
    for (let file = files.shift(); file; file = files.shift()) {
      const whose = agentOf(file.machine, file.agent)
      if (!whose || isPast(new Date(file.changedAt).toISOString())) continue
      const handle = await open(file.path, 'r').catch(() => null)
      if (!handle) continue
      // What an agent is called is said of all it writes: "the MIT projects" are what the agent of that name wrote.
      const named = hasOf(wanted, (whose.name ?? '').toLowerCase())
      try {
        let end = file.size, rest: Buffer = Buffer.alloc(0)
        while (end > 0) {
          const from = Math.max(0, end - BLOCK), block = Buffer.alloc(end - from)
          await handle.read(block, 0, block.length, from)
          const bytes: Buffer = Buffer.concat([block, rest])
          // The first line of a block may begin in the one before it.
          const start = from === 0 ? 0 : bytes.indexOf(NEW_LINE) + 1
          rest = bytes.subarray(0, start)
          end = from
          const whole = bytes.subarray(start)
          for (const { at, author, has, isCalled, inPassing, line } of linesWith(whole, needles, named, called)) {
            if (at < since || isCall({ from: author }) || (by && !by.includes(author as ChiefMessage['from']))) continue
            newest.count(has)
            if (!newest.wants(has, at, isCalled, inPassing)) continue
            const message = messageOf(line())
            // Its author, its time and its number are in the line as well, and are none of its words.
            const its = message && (named | hasOf(wanted, message.text.toLowerCase()))
            if (!message || !its || (by && !by.includes(message.from))) continue
            newest.add({ agent: whose, message: shared(message), has: its, isCalled })
          }
          const first = (file.size - from) % STOP === 0 && firstTime(whole)
          if (first && isPast(first)) break
        }
      } finally { await handle.close() }
    }
  }
  await Promise.all(Array.from({ length: FILES_AT_ONCE }, one))
  return newest.best()
}

const HEAD = /"at":"([^"]+)"(?:,"from":"([a-z]+)")?/i
const IS_PASSING = '"update":true}'
const firstTime = (bytes: Buffer): string => HEAD.exec(bytes.toString('latin1', 0, 80))?.[1] ?? ''

/** Whether [needle] stands inside a longer word there, as far as the bytes tell: the `n` before it may be of a line's end, `\\n`. */
const isInside = (text: string, at: number, needle: string): boolean => /[a-z\d]/.test(text[at - 1] ?? '') && /[a-z\d\x80-\xff]/.test(needle[0]!) && !(/[nrt]/.test(text[at - 1]!) && text[at - 2] === '\\')

/** The lines of [bytes] that hold one of [words] at least, or all of them where the agent's name holds one already, newest first. */
function* linesWith(bytes: Buffer, words: ReadonlyArray<readonly string[]>, named: number, called: RegExp | undefined): Generator<{ at: string; author: string; has: number; isCalled: boolean; inPassing: boolean; line(): string }> {
  const text = bytes.toString('latin1').toLowerCase(), found = new Map<number, number>()
  const mark = (needle: string, bit: number): void => {
    for (let at = text.indexOf(needle); at >= 0;) {
      if (isInside(text, at, needle)) { at = text.indexOf(needle, at + 1); continue }
      const start = text.lastIndexOf('\n', at) + 1, next = text.indexOf('\n', at)
      found.set(start, (found.get(start) ?? named) | bit)
      if (next < 0) break
      at = text.indexOf(needle, next + 1)
    }
  }
  words.forEach((needles, i) => { for (const needle of needles) mark(needle, 1 << i) })
  if (named) mark('{"n":', 0)
  for (const start of [...found.keys()].sort((a, b) => b - a)) {
    const [, at = '', author = ''] = HEAD.exec(text.slice(start, start + 90)) ?? [], next = text.indexOf('\n', start), end = next < 0 ? bytes.length : next
    yield { at: at.toUpperCase(), author, has: found.get(start)!, isCalled: author === 'agent' && (called?.test(text.slice(start, end)) ?? false), inPassing: text.endsWith(IS_PASSING, end), line: () => bytes.toString('utf8', start, end) }
  }
}
