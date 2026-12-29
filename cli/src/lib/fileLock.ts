/**
 * One lock file: one body at a time, in this process and across every other on this computer. The file holds its
 * owner's line (pid, start, when, a token of its own) and is told stale by its process; by its age only when it names
 * none. Two contenders must not remove a dead one at once: the second would remove what the first had made by then. So
 * one makes `<lock>.reap` beside it, reads the lock again, and removes it only as it was read. A guard whose process is
 * gone is removed the same way, under a guard of its own, down to the last (`GUARDS`).
 */
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fstatSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { lockOwnerAlive, lockStartMarker, processExists, processLockIdentity, type LockGeneration } from './processLiveness.js'
import { pauseSync } from './secureState.js'

export class FileLockBusy extends Error {
  constructor() {
    super('The lock was not free in time.')
    this.name = 'FileLockBusy'
  }
}

export interface FileLockOptions {
  waitMs: number
  stepMs?: number
  /** Windows: whether the owner's live pid is another process by now; none: a live pid holds. */
  reused?(owner: { pid: number; since: number }): Promise<boolean>
}

const STEP_MS = 10
/** A file that names no one is being filled, or was cut short by a crash: the latter once this old, or this far ahead of
 *  the clock (it was set back). */
const OWNERLESS_STALE_MS = 1_000
/** How deep guards go: each takes one more process that died as it took over. With no end, files that cannot be removed
 *  would grow the name until it is too long, for good. The last is removed under none, so two can hold it at once. That
 *  alone lets no two bodies run: at it, at each guard before it and at the lock, one process has to stop between its
 *  second read and its removal, and the other to pass it there. */
const GUARDS = 3
const RELEASE_TRIES = 10
const RELEASE_STEP_MS = 50
/** Windows refuses a file for a moment while another program (a scanner) has it. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** What a lock's steps ask of whoever runs them: a pause of so many ms, or whether a live pid is another process by now.
 *  The steps are written once, and run on timers or by blocking (`withFileLockSync`). */
type Step = number | { pid: number; since: number }
type Steps<T> = Generator<Step, T, boolean>

/** One call's part in the lock: its owner line, the lines it knows to be a live process's, its own among them, and the
 *  files it made and has not released. */
interface Contender { line: string; live: Set<string>; made: Set<string> }

function contender(): Contender {
  // Never before this process began, or a clock set back since would make it another process's (`reused`).
  const since = Math.max(Date.now(), performance.timeOrigin)
  const line = JSON.stringify({ pid: process.pid, ...processLockIdentity(process.pid), since, token: randomUUID() })
  return { line, live: new Set([line]), made: new Set() }
}

/** What this process let go of and could not remove (path and line: a guard and its lock have one line): its own live pid
 *  there holds nothing. */
const letGo = new Set<string>()

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ''
/** The guard [path] is removed under; null: the last one, which has none. */
const guardOf = (path: string): string | null => path.endsWith('.reap'.repeat(GUARDS)) ? null : `${path}.reap`

function textOf(path: string): string | null {
  try { return readFileSync(path, 'utf8') } catch (error) {
    if (codeOf(error) === 'ENOENT') return null
    throw error
  }
}

function remove(path: string, line: string): void {
  rmSync(path, { force: true })
  letGo.delete(path + line)
}

/** Whether nobody holds [path], which reads [text], any more. A line is judged once a wait (a process's start can cost a
 *  `ps`, or Windows' process table), and from then on by its pid alone. */
function* abandoned(path: string, text: string, me: Contender): Steps<boolean> {
  if (letGo.has(path + text)) return true
  let owner: (LockGeneration & { pid?: unknown; since?: unknown }) | null = null
  try { owner = JSON.parse(text) } catch { /* names no one */ }
  const pid = Number(owner?.pid)
  if (!(pid > 0)) {
    const dated = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()
    return Math.abs(Date.now() - dated) > OWNERLESS_STALE_MS
  }
  if (me.live.has(text)) return !processExists(pid)
  if (!lockOwnerAlive(pid, lockStartMarker(owner))) return true
  if (typeof owner?.since === 'number' && (yield { pid, since: owner.since })) return true
  me.live.add(text)
  return false
}

/** Makes [path] with this contender's line in it. One that cannot be filled (a full disk) goes again, unless another has
 *  judged it nobody's and made its own by then: an inode is nobody else's while it is open. */
function make(path: string, me: Contender): void {
  const fd = openSync(path, 'wx', 0o600)
  me.made.add(path)
  try { writeFileSync(fd, me.line) } catch (error) {
    try {
      if (statSync(path, { bigint: true }).ino === fstatSync(fd, { bigint: true }).ino) rmSync(path)
    } catch { /* it names no one, and is judged by its age */ }
    throw error
  } finally { closeSync(fd) }
}

/** Makes [path] this contender's when it is nobody's, and says whether it is this contender's now. */
function* take(path: string, me: Contender): Steps<boolean> {
  try { make(path, me) } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error
  }
  // Another may have read the file before its line was in it, and judged it nobody's. That one makes its guard, then
  // reads the file again; this one looks for the guard, then reads the file: one of the two sees the other.
  const guard = guardOf(path)
  if (guard && existsSync(guard)) {
    yield* reap(guard, me)
    return false
  }
  return textOf(path) === me.line
}

/** Removes [path], a lock or a guard, when nobody holds it any more, and says whether it did. */
function* reap(path: string, me: Contender): Steps<boolean> {
  const seen = textOf(path)
  if (seen === null || !(yield* abandoned(path, seen, me))) return false
  const guard = guardOf(path)
  try {
    if (guard && !(yield* take(guard, me))) {
      yield* reap(guard, me)
      return false
    }
    if (textOf(path) !== seen) return false
    remove(path, seen)
    return true
  } finally { if (guard) yield* release(guard, me) }
}

/** Removes [path], which this contender made, while it is its own. One that cannot be removed is let go of as it is: an
 *  error here would replace what the body answered. */
function* release(path: string, me: Contender): Steps<void> {
  if (!me.made.delete(path)) return
  for (let tries = 1; ; tries++) {
    try {
      if (textOf(path) === me.line) remove(path, me.line)
      return
    } catch (error) {
      if (!HELD.has(codeOf(error)) || tries >= RELEASE_TRIES) break
      yield RELEASE_STEP_MS
    }
  }
  letGo.add(path + me.line)
}

function* acquire(lock: string, me: Contender, { waitMs, stepMs = STEP_MS }: FileLockOptions): Steps<void> {
  const deadline = performance.now() + waitMs
  for (;;) {
    try {
      if (yield* take(lock, me)) return
      if (yield* reap(lock, me)) continue
      if (performance.now() >= deadline) throw new FileLockBusy()
    } catch (error) {
      const forNow = process.platform === 'win32' && HELD.has(codeOf(error)) && performance.now() < deadline
      if (!forNow) {
        yield* release(lock, me)
        throw error
      }
    }
    yield stepMs
  }
}

async function run(steps: Steps<void>, reused?: FileLockOptions['reused']): Promise<void> {
  for (let next = steps.next(), answer = false; !next.done; next = steps.next(answer)) {
    answer = false
    if (typeof next.value === 'number') await sleep(next.value)
    // A say that cannot be had proves nothing: a live pid holds.
    else answer = await reused?.(next.value).catch(() => false) ?? false
  }
}

function runSync(steps: Steps<void>): void {
  for (let next = steps.next(); !next.done; next = steps.next(false)) {
    if (typeof next.value === 'number') pauseSync(next.value)
  }
}

/**
 * Runs [body] while this call holds [lock], and answers what it does. One that a live process holds is waited for up to
 * `waitMs`, then FileLockBusy; one that cannot be made, read or removed throws what the file system said.
 */
export async function withFileLock<T>(lock: string, body: () => Promise<T> | T, options: FileLockOptions): Promise<T> {
  const me = contender()
  await run(acquire(lock, me, options), options.reused)
  try { return await body() } finally { await run(release(lock, me)) }
}

/** `withFileLock` for a caller with no event loop to wait on: it blocks while it waits. */
export function withFileLockSync<T>(lock: string, body: () => T, options: { waitMs: number; stepMs?: number }): T {
  const me = contender()
  runSync(acquire(lock, me, options))
  try { return body() } finally { runSync(release(lock, me)) }
}
