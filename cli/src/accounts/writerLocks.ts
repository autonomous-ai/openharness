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
import type { BigIntStats } from 'node:fs'
import { constants } from 'node:fs'
import { open, readdir, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { run } from '../lib/sessionSearch/externals/support.js'
import { answered, isNoAnswer, noAnswer } from './answered.js'

const FOLDER = 'thread-writer-locks'
/** Codex takes it before a thread's lock: while it is held, no Codex of the folder takes one. */
export const COORDINATION = '.coordination.lock'
/** libuv's `UV_FS_O_EXLOCK`, which Node doesn't name. */
const LOCKED_OPEN: Partial<Record<NodeJS.Platform, number>> = { darwin: 0x20, win32: 0x1000_0000 }
/** What an open of a file another process holds locked answers. */
const HELD = new Set(['EAGAIN', 'EWOULDBLOCK', 'EBUSY', 'EPERM', 'EACCES'])
/** More than Codex keeps: one a thread, swept by Codex itself. Past it the folder waits for the next call. */
export const LOCKS_MAX = 10_000
/** A thread's id as Codex gives one (a UUID): a lock's path is made of nothing else, so none leads out of its folder. */
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** How long `lsof` is waited for: it reads every process's files. */
const LSOF_MS = 5_000
const LSOF = '/usr/sbin/lsof'

export interface WriterLocks {
  /** Lets each go, for Codex to take again. */
  release(): Promise<void>
  /** Whether the lock file [path] is this process's now: held already, taken now, or not there. False: another holds it. */
  take(path: string): Promise<boolean>
  /** Lets [path]'s go alone, as before it moves: Windows moves no file a process holds open. */
  letGo(path: string): Promise<void>
}

export interface LockDeps {
  platform?: NodeJS.Platform
  /** The text of `/proc/locks`, for a test. */
  procLocks?: () => Promise<string>
  /** Who has those files open, for a test. */
  lsof?: (paths: readonly string[]) => Promise<number[] | null>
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
  if (flag === undefined) {
    if (await isAnyHeld(names.map((name) => join(folder, name)), procLocks)) return null
    return { release: async () => {}, take: async (path) => !await isAnyHeld([path], procLocks), letGo: async () => {} }
  }
  const held = new Map<string, FileHandle>()
  const close = async (path: string): Promise<void> => {
    const handle = held.get(path)
    held.delete(path)
    await handle?.close().catch(() => {})
  }
  const release = async (): Promise<void> => { await Promise.all([...held.keys()].map(close)) }
  /** False: another holds it. */
  const take = async (path: string): Promise<boolean> => {
    if (held.has(path)) return true
    const handle = await lockedOpen(path, flag)
    if (handle === null) return false
    if (handle !== 'none') held.set(path, handle)
    return true
  }
  try {
    // The coordination first, as Codex takes it before a thread's: one that starts meanwhile waits for it.
    for (const name of threads ? names : [COORDINATION, ...names]) {
      if (await take(join(folder, name))) continue
      await release()
      return null
    }
  } catch (error) {
    await release()
    throw error
  }
  return { release, take, letGo: close }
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

/** Whether a process holds a lock on one of [paths] now, by the number of the file each is, as `/proc/locks` names it. */
async function isAnyHeld(paths: readonly string[], procLocks: () => Promise<string>): Promise<boolean> {
  const files = (await Promise.all(paths.map((path) => stat(path, { bigint: true }).catch((error: NodeJS.ErrnoException): BigIntStats | null => {
    if (error.code === 'ENOENT') return null
    throw error
  })))).filter((file): file is BigIntStats => file !== null)
  if (!files.length) return false
  const locked = lockedFiles(await procLocks())
  return files.some(({ ino }) => locked.has(ino))
}

/** The files `/proc/locks` lists as locked, by any process and of any kind, by their numbers, and who holds each: `1: FLOCK
 *  ADVISORY WRITE 4242 08:01:131074 0 EOF` is the file 131074, held by 4242. An open file description's lock names no
 *  process (`-1`). Numbers read whole, as bigints: a Number past 2^53 is its neighbour's too (#5007). The device is left
 *  aside, so this is no `nativeFileKey`: on btrfs the line names a subvolume's file by the file system's device, and a
 *  stat by the subvolume's, so the two never meet. A file of another device taken for locked only waits for the next call;
 *  a lock missed could let a move take a rollout from under its writer. */
export function lockedFiles(text: string): Map<bigint, number[]> {
  const files = new Map<bigint, number[]>()
  for (const line of text.split('\n')) {
    const [, pid, file] = /^\d+:\s+(?:->\s+)?\S+\s+\S+\s+\S+\s+(-?\d+)\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s/.exec(line) ?? []
    if (!file) continue
    const ino = BigInt(file)
    files.set(ino, [...files.get(ino) ?? [], Number(pid)])
  }
  return files
}

/** The processes that hold the writer lock of [thread] in one of [homes]: by `lsof` on a Mac, where Codex's `flock` is an open
 *  file, and by `/proc/locks` on Linux. Null: that can't be told, as on Windows, where a holder can't be named, or as a read
 *  failed. None when there is no such lock. Each home is asked as every folder of the accounts is (answered.ts): one on a volume
 *  that doesn't answer held the switch's look, and lsof would wait on it too (#5982's review). It is left out; with no holder
 *  seen in the others, this rejects as no answer, which the switch takes for busy. */
export async function lockHolders(homes: readonly string[], thread: string,
  { platform = process.platform, procLocks = readProcLocks, lsof = readLsof }: LockDeps = {}): Promise<number[] | null> {
  if (!THREAD_ID.test(thread) || platform === 'win32') return null
  let silent = false
  const files = (await Promise.all(homes.map(async (home) => {
    const path = join(home, FOLDER, `${thread}.lock`)
    const file = await answered(path, () => stat(path, { bigint: true })).catch((error: NodeJS.ErrnoException): BigIntStats | null => {
      if (error.code === 'ENOENT') return null
      if (!isNoAnswer(error)) throw error
      silent = true
      return null
    })
    return file && { path, file }
  }))).filter((each): each is { path: string; file: BigIntStats } => each !== null)
  const holders = !files.length ? [] : platform === 'linux' ? onLinux(files, await procLocks())
    : await lsof([...new Set(files.map(({ path }) => path))])
  if (silent && !holders?.length) throw noAnswer()
  return holders
}

/** Who holds [files], as `/proc/locks` says: a pid as `lsof`'s are read, none for an open file description's (`-1`). */
const onLinux = (files: readonly { file: BigIntStats }[], text: string): number[] => {
  const locked = lockedFiles(text)
  return [...new Set(files.flatMap(({ file }) => locked.get(file.ino) ?? []).filter((pid) => Number.isSafeInteger(pid) && pid > 0))]
}

/** The pids that have one of [paths] open: `lsof -t` prints nothing and exits 1 for none. The system's own, never one first on
 *  the PATH, as every caller that names a process by it. */
async function readLsof(paths: readonly string[]): Promise<number[] | null> {
  const out = await run(LSOF, ['-t', '--', ...paths], LSOF_MS)
  return out === null ? null : [...new Set(out.split('\n').map(Number).filter((pid) => Number.isSafeInteger(pid) && pid > 0))]
}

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
