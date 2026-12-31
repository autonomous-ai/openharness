/**
 * What Chief keeps of every agent's words: `events/<machine>/<agent>.jsonl`, a message a line, its number first
 * (devices/harness-pro/docs/chief.md, "Design: what is stored"). A file is only ever added to, but for what is too old and
 * for whose words they were, which may be known only later: a line a crash cut is taken off before the next is written, and
 * no number is used twice.
 */
import { appendFileSync, closeSync, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { atomicWriteFile, secureStateDirectory } from '../../lib/secureState.js'
import type { ChiefMessage } from '../types.js'
import type { Place } from './own/types.js'
import { takenBack } from './theirs.js'

/** How far a conversation was read as a message of it was written, in the message's own line, so that a crash cannot part the two
 *  (own/own.ts). Letters for names: a search goes through the whole line (search.ts), and a word here would be found there. */
export interface Reached {
  /** Which conversation, by its engine and its id. */
  s: string
  /** The line, or the row, the message is of. */
  w: Place
  /** Which of that line's messages it is, from 1. */
  i: number
  /** Of a row: there are more. */
  m?: true
  /** Where the oldest line started whose call was still open: the answer to come is read with it. */
  k?: number
}

/** A line of a file: a message, and what only Listen needs to know of it. */
export interface KeptLine extends ChiefMessage {
  /** Not in its agent's own history: read off its screen or its row, so its history is never matched against it. */
  aside?: true
  /** Of such a one, a digest of the question or the hold it stands for, and since when that is, where it is known (own/own.ts
   *  `add`): the same words may be asked anew. */
  o?: string
  /** Before `update`, which a search looks for at a line's end (search.ts `IS_PASSING`). */
  p?: Reached
  /** Of an answer of just now that is the person's as far as is known: when its question was asked, in ms. It is looked at once
   *  more, also where this ended before (own/own.ts). */
  q?: number
  /** The numbers of lines before it that were kept as the person's and are not (theirs.ts `takenBack`), `BACK_MOST` at most. */
  b?: number[]
}

export const KEPT_DAYS = 30
export const KEPT_BYTES = 1024 ** 3
const DAY_MS = 86_400_000
const BLOCK = 64 * 1024
const NEW_LINE = 10

/** An id that is a file's name and nothing more: another computer gives its agents' ids. */
export const isFileName = (id: string): boolean => /^[A-Za-z0-9_-]{1,128}$/.test(id)

function readAt(fd: number, position: number, length: number): Buffer {
  const block = Buffer.alloc(length)
  let read = 0
  while (read < length) {
    const count = readSync(fd, block, read, length - read, position + read)
    if (!count) break
    read += count
  }
  return block.subarray(0, read)
}

/** The lines of [path], newest first, read a block at a time from its end. None when it is not there. */
function* newestFirst(path: string): Generator<string> {
  let fd: number
  try { fd = openSync(path, 'r') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  try {
    let start = fstatSync(fd).size
    let rest: Buffer = Buffer.alloc(0)
    while (start > 0) {
      const length = Math.min(BLOCK, start)
      start -= length
      const block = Buffer.concat([readAt(fd, start, length), rest])
      let end = block.length
      while (end > 0) {
        const at = block.lastIndexOf(NEW_LINE, end - 1)
        if (at < 0) break
        if (at + 1 < end) yield block.toString('utf8', at + 1, end)
        end = at
      }
      rest = block.subarray(0, end)
    }
    if (rest.length) yield rest.toString('utf8')
  } finally { closeSync(fd) }
}

/** Null for a line that is no message: one a crash cut, which `last` takes off before anything follows it. */
export function parseLine(line: string): KeptLine | null {
  try {
    const value = JSON.parse(line) as Partial<KeptLine> | null
    return value && typeof value.n === 'number' && typeof value.at === 'string' && typeof value.text === 'string' && typeof value.from === 'string' ? value as KeptLine : null
  } catch { return null }
}

/** Whether [line] is of a command that an agent ran. None is written any more, but the files on people's computers hold such lines
 *  until they are KEPT_DAYS old. They are no message for anybody: only their numbers count. */
export const isCall = ({ from }: { from: string }): boolean => from === 'tool'

/** The message in [line]; null for a command's too. */
export function messageOf(line: string): KeptLine | null {
  const kept = parseLine(line)
  return kept && !isCall(kept) ? kept : null
}

/** A line by where it stands in its file, without its words. */
export interface Mark { n: number; at: string; start: number; length: number }

/** The start of [line] as every line is written, which is all that is read of most; the whole of one written otherwise. */
function headOf(line: Buffer): Pick<Mark, 'n' | 'at'> | null {
  const head = /^\{"n":(\d+),"at":"([^"]+)"/.exec(line.toString('latin1', 0, 80))
  return head ? { n: Number(head[1]), at: head[2]! } : parseLine(line.toString('utf8'))
}

/** The whole lines of [path], newest first. What stands after the last line's end is none yet: another process is writing
 *  it, or a crash cut it, and then its number goes to other words. None when the file is not there. */
function* marksIn(path: string): Generator<Mark> {
  let fd: number
  try { fd = openSync(path, 'r') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  try {
    let start = fstatSync(fd).size, rest: Buffer = Buffer.alloc(0), isWhole = false
    const markOf = (line: Buffer, at: number): Mark | null => { const head = headOf(line); return head && { n: head.n, at: head.at, start: at, length: line.length } }
    while (start > 0) {
      const length = Math.min(BLOCK, start)
      start -= length
      const block = Buffer.concat([readAt(fd, start, length), rest])
      let end: number = isWhole ? block.length : block.lastIndexOf(NEW_LINE) + 1
      isWhole ||= end > 0
      while (end > 1) {
        const before = block.lastIndexOf(NEW_LINE, end - 2)
        if (before < 0) break
        const mark = markOf(block.subarray(before + 1, end - 1), start + before + 1)
        if (mark) yield mark
        end = before + 1
      }
      rest = block.subarray(0, end)
    }
    const mark = rest.length ? markOf(rest.subarray(0, -1), 0) : null
    if (mark) yield mark
  } finally { closeSync(fd) }
}

/** The newest line of a file: its number, 0 for none, and its time. */
export type Newest = Pick<Mark, 'n' | 'at'>
function newestIn(path: string): Newest {
  for (const { n, at } of marksIn(path)) return { n, at }
  return { n: 0, at: '' }
}

/** A message alone, as the parts of Chief share it. */
export const shared = ({ n, at, from, text, cut, update, program, aside }: KeptLine): ChiefMessage => ({ n, at, from, text, ...(cut ? { cut } : {}), ...(update ? { update } : {}), ...(program ? { program } : {}), ...(aside && from === 'agent' ? { onScreen: true } : {}) })

export class Kept {
  readonly folder: string
  private readonly numbers = new Map<string, number>()
  /** What `newest` found, for as long as the file is as it was. */
  private readonly tops = new Map<string, Newest & { size: number; changedAt: number }>()
  /** The computers whose folder is there and nobody else's, as far as is known. */
  private readonly secured = new Set<string>()
  /** Each file as it was when all of it was last known to be on the disk. */
  private readonly onDisk = new Map<string, string>()

  /** [folder] is Chief's own for this account. */
  constructor(folder: string) {
    this.folder = join(folder, 'events')
    secureStateDirectory(folder)
    secureStateDirectory(this.folder)
  }

  path(machine: string, agent: string): string { return join(this.folder, machine, `${agent}.jsonl`) }

  /** The newest number in its file, 0 for none. The first time it is asked, a line a crash cut is taken off. */
  last(machine: string, agent: string): number {
    const path = this.path(machine, agent)
    const known = this.numbers.get(path)
    if (known !== undefined) return known
    let last = 0
    try {
      const fd = openSync(path, 'r+')
      try {
        const { size } = fstatSync(fd)
        let end = size
        while (end > 0) {
          const from = Math.max(0, end - BLOCK), at = readAt(fd, from, end - from).lastIndexOf(NEW_LINE)
          if (at >= 0) { end = from + at + 1; break }
          end = from
        }
        if (end < size) ftruncateSync(fd, end)
      } finally { closeSync(fd) }
      for (const line of newestFirst(path)) { const kept = parseLine(line); if (kept) { last = kept.n; break } }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    this.numbers.set(path, last)
    return last
  }

  /** The highest number there is, of every computer's agents, 0 for none. Nothing is cut off: another process may be adding
   *  to another computer's files. One that cannot be read is told to [failed], and left out. */
  highest(failed: (error: unknown) => void = (error) => { throw error }): number {
    return this.files().reduce((most, { path }) => { try { return Math.max(most, newestIn(path).n) } catch (error) { failed(error); return most } }, 0)
  }

  /** Writes [lines] after the newest, numbered from past [least] at least. On disk once it returns. Throws once Chief's
   *  folder is gone: the person had it forgotten, and nothing of it is made again. */
  append(machine: string, agent: string, lines: ReadonlyArray<Omit<KeptLine, 'n'>>, least = 0): KeptLine[] {
    return this.add(machine, agent, lines, least).lines
  }

  /** The same, and has the lines right that they tell of (`b`), in the one write: whatever happens, both are there or neither.
   *  Tells which of those before them were not. */
  add(machine: string, agent: string, lines: ReadonlyArray<Omit<KeptLine, 'n'>>, least = 0): { lines: KeptLine[]; tookBack: number[] } {
    const path = this.path(machine, agent), last = this.last(machine, agent), by = new Map<number, KeptLine>()
    let n = Math.max(least, last)
    const numbered = lines.map((line): KeptLine => ({ n: ++n, ...line }))
    for (const line of numbered) for (const one of line.b ?? []) by.set(one, line)
    const right = (line: KeptLine): KeptLine => { const its = by.get(line.n); return its ? takenBack(line, its) : line }
    const tookBack = this.wrongOf(machine, agent, [...by.keys()]), all = numbered.map(right)
    try {
      if (tookBack.length) this.amend(machine, agent, right, all)
      else this.appendTo(machine, path, all)
    } catch (error) {
      this.numbers.delete(path)
      throw error
    }
    this.numbers.set(path, all.at(-1)?.n ?? last)
    return { lines: all, tookBack }
  }

  private appendTo(machine: string, path: string, lines: readonly KeptLine[]): void {
    // not a state file: lines are added to it, and a torn last one is taken off at the next start
    const append = (): void => appendFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(''), { mode: 0o600 })
    if (this.secured.has(machine)) try { append(); return } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    // Its folder is looked after once: on Windows that is far more work than the line.
    const folder = join(this.folder, machine)
    try { mkdirSync(folder, { mode: 0o700 }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    secureStateDirectory(folder, false)
    this.secured.add(machine)
    append()
  }

  /** Those of [numbers] whose lines are kept as the person's, the lowest first. */
  private wrongOf(machine: string, agent: string, numbers: readonly number[]): number[] {
    if (!numbers.length) return []
    const asked = new Set(numbers), least = numbers.reduce((a, b) => Math.min(a, b)), marks: Mark[] = []
    for (const mark of this.marks(machine, agent)) {
      if (mark.n < least) break
      if (asked.has(mark.n)) marks.push(mark)
    }
    return marks.length ? this.lines(machine, agent, marks).filter(({ from }) => from === 'person').map(({ n }) => n).reverse() : []
  }

  /** Puts [lines] before the oldest there is, numbered up to it, as many as there are numbers for past [after]. */
  prepend(machine: string, agent: string, lines: ReadonlyArray<Omit<KeptLine, 'n'>>, after = 0): KeptLine[] {
    const there = this.all(machine, agent)
    const first = there[0]?.n ?? this.last(machine, agent) + 1, room = first - 1 - after, put = room > 0 ? lines.slice(-room) : []
    const numbered = put.map((line, i): KeptLine => ({ n: first - put.length + i, ...line }))
    if (there.length) this.write(machine, agent, [...numbered, ...there])
    return there.length ? numbered : []
  }

  /** Writes each line anew as [amend] has it, and [more] after them. */
  amend(machine: string, agent: string, amend: (line: KeptLine) => KeptLine, more: readonly KeptLine[] = []): void {
    this.write(machine, agent, [...this.all(machine, agent).map(amend), ...more])
  }

  /** Every line of its file, the oldest first, for who writes it anew: a command's too, whose number would be given again. */
  private all(machine: string, agent: string): KeptLine[] {
    return [...newestFirst(this.path(machine, agent))].flatMap((line) => parseLine(line) ?? []).reverse()
  }

  private write(machine: string, agent: string, lines: readonly KeptLine[]): void {
    atomicWriteFile(this.path(machine, agent), lines.map((line) => `${JSON.stringify(line)}\n`).join(''), 'cache')
  }

  /** The newest [count] lines that are in its agent's own history, oldest first, with the updates among and after them. */
  tail(machine: string, agent: string, count: number): KeptLine[] {
    this.last(machine, agent)
    const found: KeptLine[] = []
    let left = count
    for (const line of newestFirst(this.path(machine, agent))) {
      const kept = messageOf(line)
      if (!kept || kept.aside) continue
      found.push(kept)
      if (!kept.update && !--left) break
    }
    return found.reverse()
  }

  /** Its messages, oldest first: the newest [limit], those before a number, or the first ones after one. [by]: only what that one wrote. */
  read(machine: string, agent: string, { before, after, limit = 50, by }: { before?: number; after?: number; limit?: number; by?: ChiefMessage['from'] } = {}): ChiefMessage[] {
    const found: ChiefMessage[] = []
    for (const line of newestFirst(this.path(machine, agent))) {
      if (by && !line.includes(`"from":"${by}"`)) continue
      const kept = messageOf(line)
      if (!kept || (by && kept.from !== by) || (before !== undefined && kept.n >= before)) continue
      if (after !== undefined && kept.n <= after) break
      found.push(shared(kept))
      if (after === undefined && found.length >= limit) break
    }
    found.reverse()
    return after === undefined ? found : found.slice(0, limit)
  }

  /** The newest line [test] holds for, among those with [word] in them. */
  find(machine: string, agent: string, test: (line: KeptLine) => boolean, word = ''): KeptLine | null {
    return this.findAll(machine, agent, test, word, 1)[0] ?? null
  }

  /** The newest [most] of those, newest first, as far back as [since]. [passesAsides], for Listen's own reading (own/): one that is in no history was written when
   *  it was heard of, which may be long after, and says nothing of those before it. */
  findAll(machine: string, agent: string, test: (line: KeptLine) => boolean, word: string, most: number, since = '', passesAsides = false): KeptLine[] {
    const needle = JSON.stringify(word).slice(1, -1), found: KeptLine[] = []
    for (const line of newestFirst(this.path(machine, agent))) {
      if (!line.includes(needle)) continue
      const kept = messageOf(line)
      if (!kept) continue
      if (kept.at < since) { if (passesAsides && kept.aside) continue; break }
      if (test(kept) && found.push(kept) >= most) break
    }
    return found
  }

  /** The agent was deleted: so is what it said. */
  forget(machine: string, agent: string): void {
    const path = this.path(machine, agent)
    rmSync(path, { force: true })
    this.numbers.delete(path)
  }

  /** Every file there is. */
  files(): Array<{ machine: string; agent: string; path: string; size: number; changedAt: number }> {
    return readdirSync(this.folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap(({ name: machine }) =>
      readdirSync(join(this.folder, machine)).filter((name) => name.endsWith('.jsonl')).flatMap((name) => {
        const path = join(this.folder, machine, name)
        try { const { size, mtimeMs } = statSync(path); return [{ machine, agent: name.slice(0, -'.jsonl'.length), path, size, changedAt: mtimeMs }] } catch { return [] }
      }))
  }

  /** Takes out what is over 30 days old, and past 1 GB a day more at a time, the oldest first. Counted from the newest there
   *  is where that is before [now]: a computer whose clock is a year ahead for a minute would have all of it deleted. [machine]:
   *  its files alone, where another process has the others'. One that fails is left out, and thrown once the rest is done. */
  async prune(now: number, most = KEPT_BYTES, machine?: string): Promise<void> {
    const files = (): ReturnType<Kept['files']> => this.files().filter((file) => machine === undefined || file.machine === machine)
    let failure: { error: unknown } | undefined
    const tried = (run: () => number): number => { try { return run() } catch (error) { failure ??= { error }; return 0 } }
    now = Math.min(now, files().reduce((newest, { path }) => Math.max(newest, tried(() => Date.parse(newestIn(path).at) || 0)), 0))
    for (let days = KEPT_DAYS, bytes = Infinity; days > 0 && bytes > most; days--) {
      bytes = 0
      for (const { path, size } of files()) {
        bytes += tried(() => this.dropBefore(path, size, new Date(now - days * DAY_MS).toISOString()))
        await nextTurn()
      }
    }
    if (failure) throw failure.error
  }

  /** What is left of [path] once the lines from before [time] are out of it. */
  private dropBefore(path: string, size: number, time: string): number {
    // The agent was deleted while the files before its own were gone through.
    if (!existsSync(path)) return 0
    const timeOf = (bytes: Buffer, at: number): string => /^\{"n":\d+,"at":"([^"]+)"/.exec(bytes.toString('latin1', at, at + 80))?.[1] ?? ''
    const fd = openSync(path, 'r')
    try { if (timeOf(readAt(fd, 0, Math.min(size, 80)), 0) >= time) return size } finally { closeSync(fd) }
    const bytes = readFileSync(path)
    let start = 0
    while (start < bytes.length && timeOf(bytes, start) < time) {
      const end = bytes.indexOf(NEW_LINE, start)
      start = end < 0 ? bytes.length : end + 1
    }
    if (start >= bytes.length) { rmSync(path, { force: true }); return 0 }
    atomicWriteFile(path, bytes.subarray(start), 'cache')
    return bytes.length - start
  }

  // ── Between computers (shared/words.ts) ───────────────────────────────────────────────────────────

  /** Writes another computer's [lines], the oldest first, with the numbers they came with, and tells how many, and which before
   *  them were put right: what is not newer than all there is has come before. */
  take(machine: string, agent: string, lines: readonly KeptLine[]): { fresh: number; tookBack: number[] } {
    const last = this.last(machine, agent), fresh = lines.filter(({ n }) => n > last)
    // A line's own number stands before the one it would be given.
    return { fresh: fresh.length, tookBack: fresh.length ? this.add(machine, agent, fresh).tookBack : [] }
  }

  /** The newest whole line of each of [machine]'s files. Unlike `last` it changes no file, so it is for a process that does
   *  not write them; and it opens only those that changed since. One that cannot be read is told to [failed], and left out. */
  newest(machine: string, failed: (agent: string, error: unknown) => void = (_, error) => { throw error }): Map<string, Newest> {
    const found = new Map<string, Newest>()
    let names: string[]
    try { names = readdirSync(join(this.folder, machine)) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return found
      throw error
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const path = join(this.folder, machine, name), agent = name.slice(0, -'.jsonl'.length)
      try {
        const stat = statSync(path, { throwIfNoEntry: false })
        if (!stat) continue
        let top = this.tops.get(path)
        if (top?.size !== stat.size || top.changedAt !== stat.mtimeMs) this.tops.set(path, top = { size: stat.size, changedAt: stat.mtimeMs, ...newestIn(path) })
        found.set(agent, { n: top.n, at: top.at })
      } catch (error) { failed(agent, error) }
    }
    return found
  }

  /** Its whole lines, newest first, read as far as they are asked for. */
  marks(machine: string, agent: string): Generator<Mark> { return marksIn(this.path(machine, agent)) }

  /** The messages that stand at [marks]. Throws where its file was written anew since. */
  lines(machine: string, agent: string, marks: readonly Mark[]): KeptLine[] {
    const fd = openSync(this.path(machine, agent), 'r')
    try {
      return marks.flatMap(({ n, start, length }) => {
        const bytes = readAt(fd, start, length + 1)
        // By its end too: one that was put right begins where it did, and has another length.
        if (headOf(bytes)?.n !== n || bytes.indexOf(NEW_LINE) !== length) throw Object.assign(new Error('MOVED'), { code: 'MOVED' })
        return messageOf(bytes.toString('utf8')) ?? []
      })
    } finally { closeSync(fd) }
  }

  /** Until all there is of these agents' is on the disk: a power cut takes what is not, and its numbers go to other words. */
  async keep(machine: string, agents: readonly string[]): Promise<void> {
    await Promise.all(agents.map(async (agent) => {
      const path = this.path(machine, agent)
      let handle
      try { handle = await open(path, 'r+') } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      try {
        const { size, mtimeMs } = await handle.stat(), as = `${size} ${mtimeMs}`
        if (this.onDisk.get(path) === as) return
        await handle.datasync()
        this.onDisk.set(path, as)
      } finally { await handle.close() }
    }))
  }

  /** Takes out what was said at [time] or before. */
  dropUntil(machine: string, agent: string, time: string): void {
    const lines = this.all(machine, agent), left = lines.filter(({ at }) => at > time)
    if (left.length === lines.length) return
    if (left.length) this.write(machine, agent, left)
    else this.forget(machine, agent)
  }
}
