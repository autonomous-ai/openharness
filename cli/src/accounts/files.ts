/**
 * The files the accounts service copies, compares and reads, one at a time, whoever asks. It shares its process's heap and
 * event loop with fifteen other services, and a file here can be 100 MB, so each goes in pieces of 1 MiB through one buffer,
 * and every call is asynchronous (files.guard.spec.ts). Small files, of which a person's setup has hundreds, are copied four
 * at once, each through its own quarter of that buffer: nearly all of such a copy is the wait for the disk, 34 ms a file on a
 * busy Mac (2026-12-19). Two of the four wait for it at once: a disk that doesn't answer may hold no more (answered.ts).
 */
import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, open, rename, stat, symlink, unlink, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { RENAME_TRIES, RENAME_WAIT_MS } from '../lib/secureState.js'
import { settingsText } from '../lib/settingsText.js'
import { answered, answeredAt, close, isNoAnswer, leadsTo } from './answered.js'

const PIECE_BYTES = 1024 * 1024
export const COPIES_AT_ONCE = 4
const SMALL_BYTES = PIECE_BYTES / COPIES_AT_ONCE
const SETTINGS_BYTES = 8 * 1024 * 1024
/** Written at most before it is flushed, so that a flush is over in the time a disk has to answer, on one of 4 MB a second
 *  too. On a busy Mac none of 460 took over a quarter of a second (2026-12-19). */
const FLUSH_BYTES = 8 * 1024 * 1024
/** The most that is read of a conversation for its last turn, from the file's end. */
export const TAIL_BYTES = 256 * 1024
const BREAK = 0x0a
// Windows refuses to replace or remove a file another process holds open (a scanner, a reader), for a moment.
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** What a copy asks of the system, for a test to stand in. */
export interface FileIo {
  openFrom?: (path: string) => Promise<FileHandle>
  createPart?: (path: string) => Promise<FileHandle>
  rename?: (from: string, to: string) => Promise<void>
  platform?: NodeJS.Platform
}

/** Where what is at [to] waits while something is put in its place, and is found again when that was cut short. */
export const asideOf = (to: string): string => `${to}.harness-aside`
const partOf = (to: string): string => `${to}.harness-part`
const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ''
const failure = (code: string): Error => Object.assign(new Error(code), { code })
/** Where [to] is, by every link on its way. One of that name itself is replaced, not followed. */
const placeOf = async (to: string): Promise<string> => join(await leadsTo(dirname(to)), basename(to))

let whole = Buffer.allocUnsafe(PIECE_BYTES)
const partsOf = (buffer: Buffer): Buffer[] =>
  Array.from({ length: COPIES_AT_ONCE }, (_, i) => buffer.subarray(i * SMALL_BYTES, (i + 1) * SMALL_BYTES))
/** The parts of the buffer nobody uses now. */
const free = partsOf(whole)
/** `start` answers whether the work may write to its piece yet. */
const asked: { alone: boolean; start: (piece: Buffer) => Promise<boolean> }[] = []

/** Runs [work] once what was asked before it has started and there is room: [alone] needs the whole buffer, so it waits for
 *  what runs to end, well or not, and the rest wait for it. */
function inTurn<T>(alone: boolean, work: (piece: Buffer) => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    asked.push({ alone, start: async (piece) => {
      try { resolve(await work(piece)) } catch (error) {
        reject(error)
        return isNoAnswer(error)
      }
      return false
    } })
    startNext()
  })
}

function startNext(): void {
  while (asked.length && free.length >= (asked[0].alone ? COPIES_AT_ONCE : 1)) {
    const { alone, start } = asked.shift()!
    const taken = free.splice(0, alone ? COPIES_AT_ONCE : 1)
    void start(alone ? whole : taken[0]).then((used) => {
      // A read that came to no answer may come to one later, and is not to write into another's.
      if (used) whole = Buffer.allocUnsafe(PIECE_BYTES)
      free.push(...used ? partsOf(whole).slice(0, taken.length) : taken)
      startNext()
    })
  }
}

/** [work], tried again on Windows while another process holds what it touches. [also]: codes that say so of this [work]
 *  alone, as a folder's ENOTEMPTY while a file deleted in it is still open elsewhere. */
export async function onceFree(platform: NodeJS.Platform, work: () => Promise<void>, also: readonly string[] = []): Promise<void> {
  for (let tried = 1; ; tried++) {
    try { return await work() } catch (error) {
      const code = codeOf(error)
      if (platform !== 'win32' || tried >= RENAME_TRIES || !(HELD.has(code) || also.includes(code))) throw error
    }
    await sleep(RENAME_WAIT_MS)
  }
}

/** Removes [part], a file or a link itself, which has no link on its way. One that is not there is no failure. */
export async function drop(part: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  try { await onceFree(platform, () => answeredAt(part, () => unlink(part))) } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error
  }
}

/** [part], whole, as [to]. Windows renames nothing over a link to a folder, so there a link stands aside first, and is back
 *  when its place can't be taken. */
async function intoPlace(part: string, to: string, platform: NodeJS.Platform, move: NonNullable<FileIo['rename']> = rename): Promise<void> {
  const put = (): Promise<void> => onceFree(platform, () => answeredAt(part, () => move(part, to)))
  if (platform !== 'win32' || !(await answeredAt(part, () => lstat(to)).catch(() => null))?.isSymbolicLink()) return put()
  const aside = asideOf(to)
  await drop(aside, platform)
  await onceFree(platform, () => answeredAt(part, () => rename(to, aside)))
  try { await put() } catch (error) {
    await onceFree(platform, () => answeredAt(part, () => rename(aside, to)))
    throw error
  }
  await drop(aside, platform).catch(() => {}) // The other is in place, whether this one goes or not.
}

// `wx`: a link put at the part's name is never written through. Its own mode comes once it is whole.
const createNew = (part: string): Promise<FileHandle> => open(part, 'wx', 0o600)

async function writePart(from: string, part: string, piece: Buffer, mode: number | undefined,
  { openFrom = openTranscript, createPart = createNew, platform = process.platform }: FileIo): Promise<{ bytes: number; sha256: string }> {
  return reading(from, openFrom, async (there, read) => {
    await drop(part, platform)
    const target = await answeredAt(part, () => createPart(part), (late) => { void close(part, late) })
    const flush = (): Promise<void> => answeredAt(part, () => target.sync())
    let copied: { bytes: number; sha256: string }
    let unflushed = 0
    try {
      copied = await wholeOf(there.size, read, piece, async (length) => {
        for (let done = 0; done < length;) done += (await answeredAt(part, () => target.write(piece, done, length - done))).bytesWritten
        unflushed += length
        if (unflushed < FLUSH_BYTES) return
        await flush()
        unflushed = 0
      })
      // Windows has no mode but read-only, and a read-only copy would refuse the next one renamed over it.
      if (platform !== 'win32') await answeredAt(part, () => target.chmod(mode ?? (there.mode & 0o777)))
      await flush()
    } finally { await close(part, target) }
    if ((await answeredAt(part, () => stat(part))).size !== copied.bytes) throw failure('EIO')
    return copied
  })
}

/** Fills as much of [piece] as the system gives at once, from byte [at] on. Answers how much: 0 at the file's end. */
type Read = (piece: Buffer, at: number) => Promise<number>

/** [work] with [from] open, each question to its disk given its time. */
async function reading<T>(from: string, openFrom: (path: string) => Promise<FileHandle>, work: (there: Stats, read: Read) => Promise<T>): Promise<T> {
  const source = await answeredAt(from, () => openFrom(from), (late) => { void close(from, late) })
  try {
    const there = await answeredAt(from, () => source.stat())
    return await work(there, async (piece, at) => (await answeredAt(from, () => source.read(piece, 0, piece.length, at))).bytesRead)
  } finally { await close(from, source) }
}

/** Reads a file in pieces, [take] given how much of [piece] each filled. */
async function wholeOf(size: number, read: Read, piece: Buffer, take?: (length: number) => Promise<void>): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash('sha256')
  let bytes = 0
  // To its size as it was opened: one that is written meanwhile is never chased.
  while (bytes < size) {
    const length = await read(piece.subarray(0, size - bytes), bytes)
    if (!length) break
    hash.update(piece.subarray(0, length))
    await take?.(length)
    bytes += length
  }
  return { bytes, sha256: hash.digest('hex') }
}

/** The hash of what [path] holds, as a copy of it answers it. No link is on its way either. */
export function hashOf(path: string): Promise<string> {
  return inTurn(false, (piece) => reading(path, openTranscript, async ({ size }, read) => (await wholeOf(size, read, piece)).sha256))
}

/** How many bytes [a] and [b] have in common from the start. Neither has a link on its way. */
export function sameFor(a: string, b: string): Promise<number> {
  return inTurn(true, (piece) => reading(a, openTranscript, (_, readA) => reading(b, openTranscript, async (_, readB) => {
    const [ours, theirs] = [piece.subarray(0, PIECE_BYTES / 2), piece.subarray(PIECE_BYTES / 2)]
    for (let at = 0; ;) {
      const both = Math.min(await readA(ours, at), await readB(theirs, at))
      if (!ours.subarray(0, both).equals(theirs.subarray(0, both))) return at + ours.findIndex((byte, i) => byte !== theirs[i])
      if (!both) return at
      at += both
    }
  })))
}

/** Each line of [path], which has no link on its way, from the one that holds byte [from] to its end; none when it ends
 *  before that. Null stands for one over 1 MiB. Nothing is held between two pieces, so whoever asks may stop, or take
 *  their time. */
export async function* linesFrom(path: string, from: number): AsyncGenerator<string | null> {
  const pieceAt = <T>(at: number, cut: (piece: Buffer) => T): Promise<T> =>
    inTurn(true, (piece) => reading(path, openTranscript, async (_, read) => {
      let got = 0
      for (let more = -1; more && got < PIECE_BYTES; got += more) more = await read(piece.subarray(got), at + got)
      return cut(piece.subarray(0, got))
    }))
  if (!await pieceAt(from, (piece) => piece.length)) return
  const before = Math.max(0, from - PIECE_BYTES)
  // With no break in the 1 MiB before it, the line is over that from [before] on too.
  let at = before + 1 + await pieceAt(before, (piece) => piece.subarray(0, from - before).lastIndexOf(BREAK))
  let [more, over] = [true, false]
  while (more) {
    const lines: (string | null)[] = []
    await pieceAt(at, (piece) => {
      more = piece.length === PIECE_BYTES
      let begin = 0
      for (let end; (end = piece.indexOf(BREAK, begin)) >= 0; begin = end + 1) {
        if (!over) lines.push(piece.toString('utf8', begin, end))
        over = false
      }
      // What is after the last break is the last line, or is read again with the rest of its own.
      if (!more && !over && begin < piece.length) lines.push(piece.toString('utf8', begin))
      if (more && !begin) {
        if (!over) lines.push(null)
        over = true
        begin = piece.length
      }
      at += begin
    })
    yield* lines
  }
}

/** The last lines of the conversation at [path]: what its last turn came to is in them. */
export async function tailOf(path: string): Promise<string[]> {
  const place = await leadsTo(path), { size } = await answered(place, () => stat(place))
  const lines: string[] = []
  for await (const line of linesFrom(place, Math.max(0, size - TAIL_BYTES))) if (line !== null) lines.push(line)
  return lines
}

/**
 * [from], which has no link on its way, as [to], whole or not at all: written beside its place as `<to>.harness-part`,
 * flushed and its size checked, then renamed. A failure leaves no part, and what was at [to] as it was. [to]'s folder is
 * there already. `mode`: the source's unless given. `size`: the source's where it is known, so that a small one is copied
 * beside others; no two of those to one name. `ready` is asked last, with how many bytes the part has: it rejects to leave
 * what is at [to]. Rejects with the system's own code (`ENOSPC`), and with `ETIMEDOUT` for a disk that stops answering, which
 * then keeps the part until the next copy to [to].
 */
export function copyFile(from: string, to: string, { mode, size = Infinity, ready, io = {} }:
  { mode?: number; size?: number; ready?: (bytes: number) => Promise<void>; io?: FileIo } = {}): Promise<{ bytes: number; sha256: string }> {
  const { rename: move, platform = process.platform } = io
  // One that has grown since goes through the small piece, only slower.
  return inTurn(size > SMALL_BYTES, async (piece) => {
    const place = await placeOf(to), part = partOf(place)
    try {
      const written = await writePart(from, part, piece, mode, io)
      await ready?.(written.bytes)
      await intoPlace(part, place, platform, move)
      return written
    } catch (error) {
      await drop(part, platform).catch(() => {}) // The copy's own failure is the answer, removed or not.
      throw error
    }
  })
}

/** A link to [target] as [to], in the place of what is there. [folder]: it leads to one. On Windows that is a junction, which
 *  anybody may make; a file's link needs a right there, and rejects with `EPERM` without it. [ready] is given the link beside
 *  its place before what is there goes: a rejection leaves that as it is. */
export async function makeLink(target: string, to: string, folder: boolean,
  { platform = process.platform, ready }: { platform?: NodeJS.Platform; ready?: (part: string) => Promise<void> } = {}): Promise<void> {
  const place = await placeOf(to), part = partOf(place)
  await drop(part, platform)
  try {
    await answeredAt(part, () => symlink(target, part, folder ? 'junction' : 'file'))
    await ready?.(part)
    await intoPlace(part, place, platform)
  } catch (error) {
    await drop(part, platform).catch(() => {}) // The link's own failure is the answer, removed or not.
    throw error
  }
}

/** What a process that died in a copy to [to] left half written. */
export function removePart(to: string): Promise<void> {
  return inTurn(true, async () => drop(partOf(await placeOf(to)), process.platform))
}

/** A JSON or TOML file, the only kind read whole, as its text (lib/settingsText.ts). Rejects with `FILE_TOO_LARGE` past
 *  8 MB, for bytes that are not UTF-8, with `ETIMEDOUT` for a disk that doesn't answer, and with the open's own code
 *  (`ENOENT`). */
export function readSettings(path: string): Promise<string> {
  return inTurn(true, () => answered(path, async () => {
    const file = await openTranscript(path)
    try {
      if ((await file.stat()).size > SETTINGS_BYTES) throw failure('FILE_TOO_LARGE')
      return settingsText(await file.readFile())
    } finally { await file.close() }
  }))
}
