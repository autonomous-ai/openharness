/**
 * The files the accounts service copies and reads, one at a time, whoever asks. It shares its process's heap and event loop
 * with fifteen other services, and a file here can be 100 MB, so a copy goes in pieces of 1 MiB through one buffer, and
 * every call is asynchronous (files.guard.spec.ts). Small files, of which a person's setup has hundreds, go four at once,
 * each through its own quarter of that buffer: nearly all of such a copy is the wait for the disk, 34 ms a file on a busy
 * Mac (2026-12-19), and four wait together.
 */
import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, open, rename, stat, symlink, unlink, type FileHandle } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { RENAME_TRIES, RENAME_WAIT_MS } from '../lib/secureState.js'
import { settingsText } from '../lib/settingsText.js'
import { answered, answeredAt, close, isNoAnswer } from './answered.js'

const PIECE_BYTES = 1024 * 1024
export const COPIES_AT_ONCE = 4
const SMALL_BYTES = PIECE_BYTES / COPIES_AT_ONCE
const SETTINGS_BYTES = 8 * 1024 * 1024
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

async function onceFree(platform: NodeJS.Platform, work: () => Promise<void>): Promise<void> {
  for (let tried = 1; ; tried++) {
    try { return await work() } catch (error) {
      if (platform !== 'win32' || tried >= RENAME_TRIES || !HELD.has(codeOf(error))) throw error
    }
    await sleep(RENAME_WAIT_MS)
  }
}

async function drop(part: string, platform: NodeJS.Platform): Promise<void> {
  try { await onceFree(platform, () => unlink(part)) } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error
  }
}

/** [part], whole, as [to]. Windows renames nothing over a link to a folder, so there a link stands aside first, and is back
 *  when its place can't be taken. */
async function intoPlace(part: string, to: string, platform: NodeJS.Platform, move: NonNullable<FileIo['rename']> = rename): Promise<void> {
  const put = (): Promise<void> => onceFree(platform, () => move(part, to))
  if (platform !== 'win32' || !(await lstat(to).catch(() => null))?.isSymbolicLink()) return put()
  const aside = asideOf(to)
  await drop(aside, platform)
  await onceFree(platform, () => rename(to, aside))
  try { await put() } catch (error) {
    await onceFree(platform, () => rename(aside, to))
    throw error
  }
  await drop(aside, platform).catch(() => {}) // The other is in place, whether this one goes or not.
}

// `wx`: a link put at the part's name is never written through. Its own mode comes once it is whole.
const createNew = (part: string): Promise<FileHandle> => open(part, 'wx', 0o600)

async function writePart(from: string, part: string, piece: Buffer, mode: number | undefined,
  { openFrom = openTranscript, createPart = createNew, platform = process.platform }: FileIo): Promise<{ bytes: number; sha256: string }> {
  return reading(from, openFrom, async (there, each) => {
    await drop(part, platform)
    const target = await createPart(part)
    let read: { bytes: number; sha256: string }
    try {
      read = await each(piece, async (length) => {
        for (let done = 0; done < length;) done += (await target.write(piece, done, length - done)).bytesWritten
      })
      // Windows has no mode but read-only, and a read-only copy would refuse the next one renamed over it.
      if (platform !== 'win32') await target.chmod(mode ?? (there.mode & 0o777))
      await target.sync()
    } finally { await target.close() }
    if ((await stat(part)).size !== read.bytes) throw failure('EIO')
    return read
  })
}

/** Reads a file in pieces, [take] given how much of the buffer each filled. */
type Pieces = (piece: Buffer, take?: (length: number) => Promise<void>) => Promise<{ bytes: number; sha256: string }>

/** [work] with [from] open, each question to its disk given its time. */
async function reading<T>(from: string, openFrom: (path: string) => Promise<FileHandle>, work: (there: Stats, each: Pieces) => Promise<T>): Promise<T> {
  const source = await answeredAt(from, () => openFrom(from), (late) => { void close(from, late) })
  try {
    const there = await answeredAt(from, () => source.stat())
    return await work(there, async (piece, take) => {
      const hash = createHash('sha256')
      let bytes = 0
      // To its size as it was opened: one that is written meanwhile is never chased.
      while (bytes < there.size) {
        const { bytesRead } = await answeredAt(from, () => source.read(piece, 0, Math.min(piece.length, there.size - bytes), bytes))
        if (!bytesRead) break
        hash.update(piece.subarray(0, bytesRead))
        await take?.(bytesRead)
        bytes += bytesRead
      }
      return { bytes, sha256: hash.digest('hex') }
    })
  } finally { await close(from, source) }
}

/** The hash of what [path] holds, as a copy of it answers it. No link is on its way either. */
export function hashOf(path: string): Promise<string> {
  return inTurn(false, (piece) => reading(path, openTranscript, async (_, each) => (await each(piece)).sha256))
}

/**
 * [from], which has no link on its way, as [to], whole or not at all: written beside its place as `<to>.harness-part`,
 * flushed and its size checked, then renamed. A failure leaves no part, and what was at [to] as it was. [to]'s folder is there already. `mode`: the source's
 * unless given. `size`: the source's where it is known, so that a small one is copied beside others; no two of those to one
 * name. Rejects with the system's own code (`ENOSPC`), and with `ETIMEDOUT` for a source that stops answering.
 */
export function copyFile(from: string, to: string, { mode, size = Infinity, io = {} }: { mode?: number; size?: number; io?: FileIo } = {}):
  Promise<{ bytes: number; sha256: string }> {
  const { rename: move, platform = process.platform } = io
  const part = partOf(to)
  // One that has grown since goes through the small piece, only slower.
  return inTurn(size > SMALL_BYTES, async (piece) => {
    try {
      const written = await writePart(from, part, piece, mode, io)
      await intoPlace(part, to, platform, move)
      return written
    } catch (error) {
      await drop(part, platform).catch(() => {}) // The copy's own failure is the answer, removed or not.
      throw error
    }
  })
}

/** A link to [target] as [to], in the place of what is there. [folder]: it leads to one. On Windows that is a junction, which
 *  anybody may make; a file's link needs a right there, and rejects with `EPERM` without it. */
export async function makeLink(target: string, to: string, folder: boolean): Promise<void> {
  const part = partOf(to)
  await drop(part, process.platform)
  try {
    await symlink(target, part, folder ? 'junction' : 'file')
    await intoPlace(part, to, process.platform)
  } catch (error) {
    await drop(part, process.platform).catch(() => {}) // The link's own failure is the answer, removed or not.
    throw error
  }
}

/** What a process that died in a copy to [to] left half written. */
export function removePart(to: string): Promise<void> {
  return inTurn(true, () => drop(partOf(to), process.platform))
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
