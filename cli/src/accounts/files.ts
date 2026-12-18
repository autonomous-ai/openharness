/**
 * The files the accounts service copies and reads, one at a time, whoever asks. It shares its process's heap and event loop
 * with fifteen other services, and a file here can be 100 MB, so a copy goes in pieces of 1 MiB through one buffer, and
 * every call is asynchronous (files.guard.spec.ts).
 */
import { createHash } from 'node:crypto'
import { open, rename, stat, unlink, type FileHandle } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { RENAME_TRIES, RENAME_WAIT_MS } from '../lib/secureState.js'

const PIECE = Buffer.allocUnsafe(1024 * 1024)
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

const partOf = (to: string): string => `${to}.harness-part`
const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ''
const failure = (code: string): Error => Object.assign(new Error(code), { code })

let last: Promise<void> = Promise.resolve()

/** Runs [work] once what was asked before it has ended, well or not. What it answers is not kept for the next. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = last.then(work)
  last = turn.then(() => {}, () => {})
  return turn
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

// `wx`: a link put at the part's name is never written through. Its own mode comes once it is whole.
const createNew = (part: string): Promise<FileHandle> => open(part, 'wx', 0o600)

async function writePart(from: string, part: string, mode: number | undefined,
  { openFrom = openTranscript, createPart = createNew, platform = process.platform }: FileIo): Promise<{ bytes: number; sha256: string }> {
  const source = await openFrom(from)
  try {
    const there = await source.stat()
    await drop(part, platform)
    const target = await createPart(part)
    const hash = createHash('sha256')
    let bytes = 0
    try {
      // To its size as it was opened: one that is written meanwhile is never chased.
      while (bytes < there.size) {
        const { bytesRead } = await source.read(PIECE, 0, Math.min(PIECE.length, there.size - bytes), bytes)
        if (!bytesRead) break
        hash.update(PIECE.subarray(0, bytesRead))
        for (let done = 0; done < bytesRead;) done += (await target.write(PIECE, done, bytesRead - done)).bytesWritten
        bytes += bytesRead
      }
      // Windows has no mode but read-only, and a read-only copy would refuse the next one renamed over it.
      if (platform !== 'win32') await target.chmod(mode ?? (there.mode & 0o777))
      await target.sync()
    } finally { await target.close() }
    if ((await stat(part)).size !== bytes) throw failure('EIO')
    return { bytes, sha256: hash.digest('hex') }
  } finally { await source.close() }
}

/**
 * [from] as [to], whole or not at all: written beside its place as `<to>.harness-part`, flushed and its size checked, then
 * renamed. A failure leaves no part, and what was at [to] as it was. [to]'s folder is there already. `mode`: the source's
 * unless given. Rejects with the system's own code (`ENOSPC`).
 */
export function copyFile(from: string, to: string, { mode, io = {} }: { mode?: number; io?: FileIo } = {}):
  Promise<{ bytes: number; sha256: string }> {
  const { rename: move = rename, platform = process.platform } = io
  const part = partOf(to)
  return inTurn(async () => {
    try {
      const written = await writePart(from, part, mode, io)
      await onceFree(platform, () => move(part, to))
      return written
    } catch (error) {
      await drop(part, platform).catch(() => {}) // The copy's own failure is the answer, removed or not.
      throw error
    }
  })
}

/** What a process that died in a copy to [to] left half written. */
export function removePart(to: string): Promise<void> {
  return inTurn(() => drop(partOf(to), process.platform))
}

/** A JSON or TOML file, the only kind read whole. Rejects with `FILE_TOO_LARGE` past 8 MB, and with the open's own code
 *  (`ENOENT`). */
export function readSettings(path: string): Promise<string> {
  return inTurn(async () => {
    const file = await openTranscript(path)
    try {
      if ((await file.stat()).size > SETTINGS_BYTES) throw failure('FILE_TOO_LARGE')
      return await file.readFile('utf8')
    } finally { await file.close() }
  })
}
