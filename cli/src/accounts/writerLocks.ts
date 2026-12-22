/**
 * The writer locks of a Codex folder (codex-rs/rollout/src/writer_lock.rs at rust-v0.175.0): a Codex that writes a thread's
 * rollout holds `thread-writer-locks/<thread>.lock` locked, and takes `.coordination.lock` beside it before it opens one.
 * Holding them is what keeps every Codex of that folder from writing a rollout while the history step moves them
 * (codexHistory.ts).
 *
 * Codex locks a file with `flock` on a Mac and Linux, and with `LockFileEx` on Windows. Node has neither, but libuv opens a
 * file locked (`UV_FS_O_EXLOCK`): on a Mac that is the same `flock`, so Codex and Harness see each other's; on Windows it
 * is a file no other process may open, so a Codex that is in it keeps it, and one that is not can't come in. Linux has no
 * such open: there a lock is looked up in `/proc/locks`, which sees one held now and holds none itself.
 */
import type { Stats } from 'node:fs'
import { constants } from 'node:fs'
import { open, readdir, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { answered } from './answered.js'

const FOLDER = 'thread-writer-locks'
const COORDINATION = '.coordination.lock'
/** libuv's `UV_FS_O_EXLOCK`, which Node doesn't name. */
const LOCKED_OPEN: Partial<Record<NodeJS.Platform, number>> = { darwin: 0x20, win32: 0x1000_0000 }
/** What an open of a file another process holds locked answers. */
const HELD = new Set(['EAGAIN', 'EWOULDBLOCK', 'EBUSY', 'EPERM', 'EACCES'])
/** More than Codex keeps: one a thread, swept by Codex itself. Past it the folder waits for the next call. */
export const LOCKS_MAX = 10_000
/** A thread's id as Codex gives one (a UUID): a lock's path is made of nothing else, so none leads out of its folder. */
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface WriterLocks {
  /** Lets each go, for Codex to take again. */
  release(): Promise<void>
}

export interface LockDeps {
  platform?: NodeJS.Platform
  /** The text of `/proc/locks`, for a test. */
  procLocks?: () => Promise<string>
}

/**
 * Holds the writer locks of the Codex folder [home]: all of them with [threads] undefined, else the lock of each of those
 * threads alone, and no coordination (System default's, whose Codex is the person's own: it would stop it from starting a
 * conversation meanwhile). Null: a Codex writes there now, the locks can't be counted, or a thread's id is not one, and
 * nothing is held.
 */
export async function holdWriterLocks(home: string, threads?: readonly string[], { platform = process.platform, procLocks = readProcLocks }: LockDeps = {}):
  Promise<WriterLocks | null> {
  const folder = join(home, FOLDER)
  if (threads?.some((thread) => !THREAD_ID.test(thread))) return null
  const names = threads ? threads.map((thread) => `${thread}.lock`) : await lockNames(folder)
  if (names === null) return null
  const flag = LOCKED_OPEN[platform]
  if (flag === undefined) return await isAnyHeld(names.map((name) => join(folder, name)), procLocks) ? null : { release: async () => {} }
  const held: FileHandle[] = []
  const release = async (): Promise<void> => { await Promise.all(held.splice(0).map((handle) => handle.close().catch(() => {}))) }
  try {
    // The coordination first, as Codex takes it before a thread's: one that starts meanwhile waits for it.
    for (const name of threads ? names : [COORDINATION, ...names]) {
      const handle = await lockedOpen(join(folder, name), flag)
      if (handle === null) {
        await release()
        return null
      }
      if (handle !== 'none') held.push(handle)
    }
  } catch (error) {
    await release()
    throw error
  }
  return { release }
}

/** The lock files in [folder], none when it isn't there. Null: more than Codex keeps. */
async function lockNames(folder: string): Promise<string[] | null> {
  const names = await answered(folder, () => readdir(folder)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const locks = names.filter((name) => name.endsWith('.lock') && name !== COORDINATION)
  return locks.length > LOCKS_MAX ? null : locks
}

/** [path] open and locked by this process. Null: another holds it. `none`: there is no such lock, so no Codex writes by it
 *  now; one that starts makes it, and waits for the coordination before. */
async function lockedOpen(path: string, flag: number): Promise<FileHandle | null | 'none'> {
  try {
    return await answered(path, () => open(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | flag))
  } catch (error) {
    const { code = '' } = error as NodeJS.ErrnoException
    if (code === 'ENOENT') return 'none'
    if (HELD.has(code)) return null
    throw error
  }
}

/** Whether a process holds a lock on one of [paths] now, by the file each is: `/proc/locks` names it by its device and number. */
async function isAnyHeld(paths: readonly string[], procLocks: () => Promise<string>): Promise<boolean> {
  const files = (await Promise.all(paths.map((path) => stat(path).catch((error: NodeJS.ErrnoException): Stats | null => {
    if (error.code === 'ENOENT') return null
    throw error
  })))).filter((file): file is Stats => file !== null)
  if (!files.length) return false
  const locked = lockedFiles(await procLocks())
  return files.some(({ ino }) => locked.has(ino))
}

/** The numbers of the files `/proc/locks` lists as locked, by any process and of any kind: `1: FLOCK ADVISORY WRITE 4242
 *  08:01:131074 0 EOF`. The device is left aside: one more file taken for locked only waits for the next call. */
export function lockedFiles(text: string): Set<number> {
  const numbers = new Set<number>()
  for (const line of text.split('\n')) {
    const file = /^\d+:\s+(?:->\s+)?\S+\s+\S+\s+\S+\s+\d+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s/.exec(line)?.[1]
    if (file) numbers.add(Number(file))
  }
  return numbers
}

/** A file of the system's, which says it has no size: read in pieces to its end. */
async function readProcLocks(): Promise<string> {
  const handle = await open('/proc/locks', 'r')
  try {
    const pieces: Buffer[] = []
    for (let piece = Buffer.alloc(64 * 1024), read; (read = (await handle.read(piece, 0, piece.length, null)).bytesRead);) {
      pieces.push(Buffer.from(piece.subarray(0, read)))
    }
    return Buffer.concat(pieces).toString('utf8')
  } finally { await handle.close() }
}
