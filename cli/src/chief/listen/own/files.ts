/**
 * The conversation files of this computer's agents, followed as they grow by the core's own follower (watcher/watcher.ts),
 * here in Chief's process. That one goes by a place in the file alone: one that another took the place of, or that was
 * written anew, larger, it read on from the old place, half a line first and all before it lost (trial, 2026-12-30). So a
 * file is looked at each time it is opened, before a byte of it is told: is it still the one that was read to there?
 */
import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { openTranscript, transcriptStat } from '../../../engines/kit/transcriptOpen.js'
import type { AgentEngine } from '../../../engines/types.js'
import { errorKind } from '../../../lib/log.js'
import { HISTORY_MAX_BYTES, Watcher, type HistoryEvent, type LineEvent } from '../../../watcher/watcher.js'
import { timeOf } from './lines.js'
import type { Place } from './types.js'

/** A file's place: `at` is the byte a line starts at. */
export type FilePlace = Extract<Place, { at: number }>
export interface FileConversation { key: string; engine: AgentEngine; path: string; place?: FilePlace }
/** `changedAt`: when the file was last written, in ms, for a line that tells no time. `isOld`: only to be read with, as
 *  Cursor's before the place its reading goes on from. */
export interface FileNews { key: string; line: string; place: FilePlace; changedAt: number; isOld?: true }

/** How often a file is looked at that nobody told of: one that cannot be watched, or a watch that went silent. */
export const LOOK_MS = 10_000
/** How soon after it was read a file is looked at once more. The follower reads 40 ms after it hears of a write, and what is
 *  written within 50 ms of that write it does not hear of (chokidar tells of one change in that time): 87 of 90 such lines
 *  were told only with the next (macOS, 2026-12-30). Past both, and a look opens nothing when nothing is new. */
const SOON_MS = 100
/** A write older than this and not read was not heard: the follower reads one within 0.05 s, and the size of a quiet file
 *  on Windows is asked once a second. */
const HEARD_MS = 2_000
/** What a conversation's first reading goes back: a day, and so many bytes at most, as the follower replays at most. */
const DAY_MS = 86_400_000
export const BACK_MAX = HISTORY_MAX_BYTES
const BLOCK = 1024 * 1024
/** By how much of its start a file is known, as the follower's own stamp has it. */
const HEAD = 512
const NEW_LINE = 10

export interface FilesDeps {
  /** A line, each once, in the file's order. Cursor's come again from the first on that is another. */
  told(news: FileNews): void
  /** What is told of it from here on is from the start of another file, or of this one written anew. [size]: how much there
   *  is of it now. */
  anew(key: string, size: number): void
  log(line: string): void
  now(): number
  /** Swapped in tests: for one that hears nothing. */
  watcher?(options: { readChunkBytes: number; followBySize: boolean; openFile(path: string): Promise<FileHandle> }): Watcher
  /** Whether the follower goes by the files' size, as on Windows. Swapped in tests. */
  followBySize?: boolean
  every?(ms: number, act: () => void): () => void
}

interface Followed extends FileConversation {
  /** Its name for the follower, which logs its first letters: a count of ours, never the conversation's id. */
  id: string
  /** Up to where it was told: the byte after the last line, and the bytes before that one, which another file has not. */
  known?: { f: string; at: number; last?: Buffer }
  isOpen: boolean
  /** The bytes before the end of the line the follower reads now. */
  last?: Buffer
  /** The file as it was last opened. */
  seen?: BigIntStats
  /** What the follower reads from now. Its place in the file is only set as it begins: moved under a read, the rest of a
   *  line would pass for a line. */
  reading?: FileHandle
  /** The follower has it. Not one that is no regular file. */
  isTailed: boolean
  isLooked: boolean
  soon?: NodeJS.Timeout
  /** Cursor's lines up to here are from before its reading: its file is read whole each time. */
  told: number
}

const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** What a file is known by: its number in its folder's file system, and what it begins with. Of a file shorter than [HEAD]
 *  that is all of it up to the line's end; how much it was is in the name, so the file is still known once it has grown: in
 *  letters too, as a search would find a plain number.
 *  Not the device: its number may be another after the computer starts again, and every file would be taken for a new one.
 *  Cursor writes a new file at every step, so its number tells nothing. */
const nameOf = (engine: string, inode: string, bytes: number, hash: string): string => `${engine === 'cursor' ? '' : inode}-${bytes.toString(36)}-${hash.slice(0, 16)}`

async function bytesAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length)
  let read = 0
  while (read < length) {
    const { bytesRead } = await handle.read(bytes, read, length - read, position + read)
    if (!bytesRead) break
    read += bytesRead
  }
  return bytes.subarray(0, read)
}

/** Reads what a growth asks for, each thing once: from [HEAD] before [at] to the end, a block at most, and what the file
 *  begins with. `check` and then the follower are answered from it, and by the file for all else: so what is told is of the
 *  file that was looked at. Written anew between the two, it was told from the middle of a line (macOS, 2026-12-30). */
async function readGrowth(handle: FileHandle, info: BigIntStats, at: number): Promise<void> {
  const size = Number(info.size), from = Math.max(0, at - HEAD)
  const parts = [{ from, bytes: await bytesAt(handle, from, Math.min(size, at + BLOCK) - from) }]
  if (from) parts.push({ from: 0, bytes: await bytesAt(handle, 0, Math.min(HEAD, size)) })
  const read = handle.read.bind(handle) as (...all: unknown[]) => Promise<unknown>
  handle.stat = (async () => info) as unknown as FileHandle['stat']
  handle.read = (async (buffer: Buffer, offset: number, length: number, position: number) => {
    const part = parts.find((one) => position >= one.from && position + length <= one.from + one.bytes.length)
    if (!part) return read(buffer, offset, length, position)
    return { buffer, bytesRead: part.bytes.copy(buffer, offset, position - part.from, position - part.from + length) }
  }) as unknown as FileHandle['read']
}

/** The start of the first line at or after [from]; [size] when none starts there. */
async function lineFrom(handle: FileHandle, from: number, size: number): Promise<number> {
  if (from <= 0) return 0
  for (let at = from - 1; at < size; at += BLOCK) {
    const found = (await bytesAt(handle, at, Math.min(BLOCK, size - at))).indexOf(NEW_LINE)
    if (found >= 0) return at + found + 1
  }
  return size
}

/** The start of the first line since [since], looked for from the end. A file whose lines tell no time (Cursor's) is read
 *  whole when it was written since, and not at all when it was not. */
async function dayFrom(engine: string, handle: FileHandle, { size: bytes, mtimeMs }: BigIntStats, since: number): Promise<number> {
  const size = Number(bytes), least = Math.max(0, size - BACK_MAX)
  let isDated = false, rest: Buffer = Buffer.alloc(0)
  for (let end = size; end > least;) {
    const start = Math.max(least, end - BLOCK), block = Buffer.concat([await bytesAt(handle, start, end - start), rest])
    const first = start === 0 ? 0 : block.indexOf(NEW_LINE) + 1
    const ends: number[] = []
    for (let at = block.indexOf(NEW_LINE, first); at >= 0; at = block.indexOf(NEW_LINE, at + 1)) ends.push(at + 1)
    const timeAt = (i: number): number | null => timeOf(engine, block.toString('utf8', i ? ends[i - 1] : first, ends[i]))
    let oldest: number | null = null
    for (let i = 0; i < ends.length && oldest === null; i++) oldest = timeAt(i)
    isDated ||= oldest !== null
    if (oldest !== null && oldest < since) for (let i = ends.length - 1; i >= 0; i--) if ((timeAt(i) ?? since) < since) return start + ends[i]
    rest = start === 0 || !first ? block : block.subarray(0, first)
    end = start
  }
  return isDated || Number(mtimeMs) >= since ? lineFrom(handle, least, size) : size
}

const everyMs = (ms: number, act: () => void): (() => void) => {
  const timer = setInterval(act, ms)
  timer.unref()
  return () => clearInterval(timer)
}

export class Files {
  private readonly watcher: Watcher
  private readonly byKey = new Map<string, Followed>()
  private readonly byId = new Map<string, Followed>()
  private readonly byPath = new Map<string, Followed>()
  private readonly said = new Set<string>()
  private readonly stopLooking: () => void
  private readonly followBySize: boolean
  private count = 0

  constructor(private readonly deps: FilesDeps) {
    this.followBySize = deps.followBySize ?? process.platform === 'win32'
    const options = { readChunkBytes: BLOCK, followBySize: this.followBySize, openFile: (path: string) => this.openToRead(path) }
    this.watcher = deps.watcher?.(options) ?? new Watcher(options)
    this.watcher.on('line', (line: LineEvent) => this.take(line))
    // What was there when the file was cut short: told as any line is, from where `check` had it begin.
    this.watcher.on('history', ({ lines }: HistoryEvent) => { for (const line of lines) this.take(line) })
    this.watcher.on('rewritten', ({ sessionId }: { sessionId: string }) => { const one = this.byId.get(sessionId); if (one) void this.lookAt(one, 'rewritten') })
    this.watcher.on('refused', ({ sessionId }: { sessionId: string }) => this.refused(this.byId.get(sessionId)))
    this.watcher.start()
    this.stopLooking = (deps.every ?? everyMs)(LOOK_MS, () => { for (const one of this.byKey.values()) void this.lookAt(one, 'due') })
  }

  /** Follows a conversation's file, from [place] on, or from where its last day begins. Resolves once what is there is told. */
  async follow(conversation: FileConversation): Promise<void> {
    this.leave(conversation.key)
    // The follower has one tail a file: the one that comes later takes it over.
    const before = this.byPath.get(conversation.path)
    if (before) this.leave(before.key)
    const one: Followed = { ...conversation, id: String(++this.count), known: conversation.place, isOpen: false, isTailed: false, isLooked: false, told: 0 }
    this.byKey.set(one.key, one)
    this.byId.set(one.id, one)
    this.byPath.set(one.path, one)
    await this.tail(one)
  }

  /** Resolves once all that is in its file by now is told. */
  async caughtUp(key: string): Promise<void> {
    const one = this.byKey.get(key)
    if (one) await this.watcher.pollSession(one.id)
  }

  leave(key: string): void {
    const one = this.byKey.get(key)
    if (!one) return
    clearTimeout(one.soon)
    this.byKey.delete(key)
    this.byId.delete(one.id)
    this.byPath.delete(one.path)
    void this.watcher.removeSession(one.id)
  }

  async close(): Promise<void> {
    this.stopLooking()
    for (const one of this.byKey.values()) clearTimeout(one.soon)
    this.byKey.clear()
    this.byId.clear()
    this.byPath.clear()
    await this.watcher.stop()
  }

  private async tail(one: Followed): Promise<void> {
    // From 0 for the follower: where it begins is said as the file is first opened (`check`), then or once it is there.
    one.isTailed = await this.watcher.addSession({ sessionId: one.id, engine: one.engine, transcriptPath: one.path }, {
      fromOffset: 0,
      cursorLines: [],
      current: () => this.byId.get(one.id) === one,
      stamp: (device, inode, first, last) => {
        one.last = last
        return { device: String(device), inode: String(inode), bytes: first.length, digest: digest(first) }
      },
    }) !== false
    if (one.isTailed) await this.watcher.pollSession(one.id)
  }

  private async tailAnew(one: Followed): Promise<void> {
    this.byId.delete(one.id)
    void this.watcher.removeSession(one.id)
    one.id = String(++this.count)
    one.isOpen = false
    this.byId.set(one.id, one)
    await this.tail(one)
  }

  private take({ sessionId, text, next, stamp }: LineEvent): void {
    const one = this.byId.get(sessionId)
    if (!one || !stamp || next === undefined) return
    const f = nameOf(one.engine, stamp.inode, stamp.bytes, stamp.digest)
    // A line starts where the one before it ended. Cursor's may be another from any line on.
    const at = one.engine === 'cursor' ? next - Buffer.byteLength(text) - 1 : one.known?.at ?? 0
    one.known = { f, at: next, last: one.last }
    this.deps.told({ key: one.key, line: text, place: { f, at }, changedAt: Number(one.seen?.mtimeMs ?? 0), ...(next <= one.told ? { isOld: true } : {}) })
  }

  /** Every open of the follower's comes through here. */
  private async openToRead(path: string): Promise<FileHandle> {
    const handle = await openTranscript(path), one = this.byPath.get(path)
    if (!one) return handle
    const close = handle.close.bind(handle)
    handle.close = () => { if (one.reading === handle) one.reading = undefined; return close() }
    one.reading = handle
    try { await this.check(one, handle) } catch (error) {
      await handle.close().catch(() => {})
      throw error
    }
    // One that goes by the size looks again by itself, 250 ms after its last look.
    if (!this.followBySize) this.lookSoon(one)
    return handle
  }

  private lookSoon(one: Followed): void {
    clearTimeout(one.soon)
    if (this.byKey.get(one.key) !== one) return
    one.soon = setTimeout(() => void this.lookAt(one, 'soon'), SOON_MS)
    one.soon.unref()
  }

  /** Has the follower read on from the last line told if this is still the file that was read to there, else from its start. */
  private async check(one: Followed, handle: FileHandle): Promise<void> {
    const info = await handle.stat({ bigint: true }), size = Number(info.size), isCursor = one.engine === 'cursor'
    // The one that reads looks for itself.
    const isLeft = (): boolean => this.byId.get(one.id) !== one || (one.reading !== undefined && one.reading !== handle)
    if (isCursor && one.isOpen) {
      if (isLeft()) return
      // Written anew in place, it is empty for a moment, then short: read then, its lines would all be told again. One that
      // stays short is read at the next look.
      if (size < Number(one.seen?.size ?? 0) && !one.isLooked) throw new Error('CONVERSATION_BEING_WRITTEN')
      one.seen = info
      // The follower knows its lines, and tells what comes after the first that is another.
      one.told = 0
      return
    }
    const known = one.known
    if (known && known.at <= size) await readGrowth(handle, info, known.at)
    const head = await bytesAt(handle, 0, Math.min(HEAD, size))
    const isSame = known !== undefined && await this.isStill(one.engine, handle, known, info, head)
    if (!isSame || !one.isOpen) {
      const at = isSame ? known.at : known ? await lineFrom(handle, size - BACK_MAX, size) : await dayFrom(one.engine, handle, info, this.deps.now() - DAY_MS)
      const last = await bytesAt(handle, Math.max(0, at - HEAD), Math.min(HEAD, at))
      // One that read meanwhile found the same, and more.
      if (isLeft() || one.known !== known) return
      one.known = { f: nameOf(one.engine, String(info.ino), head.length, digest(head)), at, last }
      one.isOpen = true
      if (isCursor) one.told = at
      if (known && !isSame) this.deps.anew(one.key, size)
    }
    if (isLeft()) return
    one.seen = info
    if (isCursor) return
    // Said each time: a file that was empty for a moment has the follower at its start again, and it is there no matter
    // what it holds now. This ends a read that was asked for meanwhile: the next look finds what that one would have.
    this.watcher.setTail(one.id, one.known!.at)
  }

  private async isStill(engine: string, handle: FileHandle, { f, at, last }: NonNullable<Followed['known']>, info: BigIntStats, head: Buffer): Promise<boolean> {
    const bytes = parseInt(f.split('-')[1], 36)
    if (at > Number(info.size) || !(bytes <= head.length) || nameOf(engine, String(info.ino), bytes, digest(head.subarray(0, bytes))) !== f) return false
    // Of one from before a restart only this is known: a line ended there.
    const before = last ?? Buffer.from([NEW_LINE]), length = Math.min(at, before.length)
    return (await bytesAt(handle, at - length, length)).equals(before.subarray(before.length - length))
  }

  private refused(one: Followed | undefined): void {
    if (one) this.sayOnce(`[chief] listen: a conversation of ${one.engine} is no regular file · looked at every ${LOOK_MS / 1000} s`)
  }

  private sayOnce(line: string): void {
    if (this.said.has(line)) return
    this.said.add(line)
    this.deps.log(line)
  }

  /** Reads [one] if it is another than when it was last opened. Nothing is opened for one that is not. */
  private async lookAt(one: Followed, why: 'due' | 'soon' | 'rewritten'): Promise<void> {
    // What this one would find may have come after the other one looked.
    if (one.isLooked || one.reading) { this.lookSoon(one); return }
    one.isLooked = true
    try {
      const before = one.seen, info = await transcriptStat(one.path, process.platform, { bigint: true }).catch(() => null), { seen } = one
      if (!info || this.byKey.get(one.key) !== one) return
      // It was read since it was asked for, and may be longer by now than this says.
      if (seen !== before && why !== 'rewritten') { this.lookSoon(one); return }
      if (!one.isTailed) { await this.tail(one); return }
      // Cursor may be writing it anew: `check` has it wait for the next look that is due.
      if (why === 'soon' && one.engine === 'cursor' && info.size < (seen?.size ?? 0n)) return
      if (why !== 'rewritten' && seen && info.size === seen.size && info.mtimeNs === seen.mtimeNs && info.ino === seen.ino) {
        // Written between the follower's look at its size and its opening. With nothing more than was read, nothing is opened.
        if (one.engine !== 'cursor' && Number(info.size) > (one.known?.at ?? 0)) await this.watcher.pollSession(one.id)
        return
      }
      const isUnheard = why !== 'rewritten' && info.size > (seen?.size ?? 0n) && Date.now() - Number(info.mtimeMs) > HEARD_MS
      if (isUnheard) {
        this.sayOnce(`[chief] listen: a conversation of ${one.engine} is not heard as it is written · looked at every ${LOOK_MS / 1000} s`)
        // Watched anew: a watch stays with a file that another took the place of when that came at once after a write (macOS,
        // 4 times of 6), and hears nothing ever again.
        await this.tailAnew(one)
        return
      }
      // One that grew is looked at as the follower opens it (`openToRead`). It opens none that is no longer than it was, and
      // that may be another all the same.
      if (why === 'rewritten' || one.engine === 'cursor' || info.size <= (seen?.size ?? 0n)) {
        const handle = await openTranscript(one.path)
        try { await this.check(one, handle) } finally { await handle.close() }
      }
      this.lookSoon(one)
      await this.watcher.pollSession(one.id)
    } catch (error) {
      this.sayOnce(`[chief] listen: a conversation of ${one.engine} could not be read · ${errorKind(error)}`)
    } finally { one.isLooked = false }
  }
}
