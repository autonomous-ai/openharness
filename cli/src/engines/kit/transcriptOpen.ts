/**
 * A transcript is read through the same checks each time it is opened, in whichever process reads it. What was opened is
 * checked, never its length: an engine has just created an empty one. The open's own errors (a missing file) pass as they are.
 */
import { closeSync, constants, fstatSync, openSync, statSync, type BigIntStats, type Stats } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'

export class TranscriptRefused extends Error {
  readonly code = 'ENGINE_TRANSCRIPT_REFUSED'
  constructor(readonly why: 'not-a-file') { super('ENGINE_TRANSCRIPT_REFUSED') } // the workers match messages
}

// What is not a regular file is not read. Windows has only the first flag; an absent one is 0.
const FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY

/** A Windows path that is no plain path on a drive; null for one that is, spelled in full too, and everywhere else.
 *  In full, a step up can leave the drive: one that has any is no path on it. */
export function windowsShape(path: string, platform: NodeJS.Platform): 'device' | 'stream' | 'share' | null {
  if (platform !== 'win32') return null
  path = path.replace(/^[\\/]{2}\?[\\/](?=[a-z]:[\\/])(?![^]*[\\/]\.\.([\\/]|$))/i, '')
  if (/^[\\/]{2}([.?][\\/]|[\\/]*;|[\\/]*[^\\/]+[\\/]+(pipe|ipc\$|mailslot)([\\/]|$))/i.test(path)) return 'device'
  if (path.replace(/^[a-z]:/i, '').includes(':')) return 'stream'
  return /^[\\/]{2}/.test(path) ? 'share' : null
}

/** Asked before the file system is: on Windows a stat opens what it names too. */
function refuseShape(path: string, platform: NodeJS.Platform, share?: true): void {
  const shape = windowsShape(path, platform)
  if (shape && !(share && shape === 'share')) throw new TranscriptRefused('not-a-file')
}

function regular<T extends Stats | BigIntStats>(info: T): T {
  if (!info.isFile()) throw new TranscriptRefused('not-a-file')
  return info
}

const missing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code!)

/** What an open that failed throws: some of what is not a regular file is rejected by open() itself, with an error that
 *  differs by system, so what is there by name is asked. A regular file's error, and that of one not to be looked up, pass. */
function refusedOr(error: unknown, named: Stats | undefined): unknown {
  return named && !named.isFile() ? new TranscriptRefused('not-a-file') : error
}

/** On Windows a share is opened: a home there is read by search and adoption. */
export async function openTranscript(path: string, platform: NodeJS.Platform = process.platform): Promise<FileHandle> {
  refuseShape(path, platform, true)
  let handle: FileHandle
  try {
    handle = await open(path, FLAGS)
  } catch (error) {
    throw missing(error) ? error : refusedOr(error, await stat(path).catch(() => undefined))
  }
  try {
    // Synchronous: what the open filled answers it, and handle.stat() is a thread hop more on every live read.
    regular(fstatSync(handle.fd))
  } catch (error) {
    await handle.close().catch(() => {}) // The refusal is the answer, closed or not.
    throw error
  }
  return handle
}

function namedSync(path: string): Stats | undefined {
  try { return statSync(path) } catch { return undefined }
}

/** On Windows a share is refused too: the transcripts read synchronously are a session's own, and none is bound on a share.
 *  `share` lets one through, for what is found by its home rather than by a session's binding. */
export function openTranscriptSync(path: string, { share, platform = process.platform }:
  { share?: true; platform?: NodeJS.Platform } = {}): number {
  refuseShape(path, platform, share)
  let fd: number
  try {
    fd = openSync(path, FLAGS)
  } catch (error) {
    throw missing(error) ? error : refusedOr(error, namedSync(path))
  }
  try {
    regular(fstatSync(fd))
  } catch (error) {
    try { closeSync(fd) } catch { /* The refusal is the answer, closed or not. */ }
    throw error
  }
  return fd
}

/** Its stat by name, refused when it is not a regular file: a length of 0 would pass for an empty transcript. On Windows
 *  it takes what openTranscript does. `{ bigint: true }` reads its file id exactly: an NTFS id passes 2^53. */
export function transcriptStat(path: string, platform?: NodeJS.Platform): Promise<Stats>
export function transcriptStat(path: string, platform: NodeJS.Platform, options: { bigint: true }): Promise<BigIntStats>
export async function transcriptStat(path: string, platform: NodeJS.Platform = process.platform,
  options?: { bigint: true }): Promise<Stats | BigIntStats> {
  refuseShape(path, platform, true)
  return regular(await stat(path, options))
}

/** Its real path. On Windows it takes what openTranscript does. */
export async function transcriptRealpath(path: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  refuseShape(path, platform, true)
  return realpath(path)
}

/** For a catch that answers a failed open: a refusal goes on to whoever asked. */
export function rethrowRefused(error: unknown): void {
  if (error instanceof TranscriptRefused) throw error
}
