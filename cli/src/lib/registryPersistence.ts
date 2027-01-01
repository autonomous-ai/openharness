/** Registry preparation may wait; its final authority check and publication may not yield. */
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, renameSync, rmdirSync, unlinkSync, type BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { AtomicWriteUnconfirmed, RENAME_TRIES, RENAME_WAIT_MS, insideWindowsRoots, renameHeld, requireWindowsStateFile, syncStateDirectory, windowsStateRoots } from './secureState.js'
import { lockStartMarker, processExists, processStartMarker } from './processLiveness.js'
import { psEnv } from './childLocale.js'
import { ownProcessGroup } from './windows/noWindow.js'
import { errorKind } from './log.js'
import { removeQuietly } from './removePath.js'
import { mtimeMsUp } from '../engines/kit/identityScan.js'

// Every registry write's bound: the queue's and confirmLaunch's (registry.ts). Specs read it too (testing/registryDeadline.ts).
export const REGISTRY_WRITE_DEADLINE_MS = 5_000
const LOCK_MS = 2_000
const WAIT_MS = 20
const OWNERLESS_MS = 5_000
const CAPACITY = 64
const OWNER_BYTES = 4_096
// A lock is there (a folder renamed over a folder; Windows refuses one over any folder), or Windows holds the
// new folder for a moment (an antivirus or indexer): either way the turn waits like any busy one. A release's move of the
// lock aside is refused while Windows holds a file in it, and is tried again.
const PUBLISH_REFUSED = ['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY']
const refused = (error: unknown) => PUBLISH_REFUSED.includes((error as NodeJS.ErrnoException).code ?? '')

type PersistencePhase = 'queue' | 'lock' | 'prepare' | 'publish'
const reported = new Map<PersistencePhase, number>()
function measure(phase: PersistencePhase, started: number, depth = 0): void {
  const now = performance.now(), elapsed = now - started
  if (elapsed < (phase === 'publish' ? 25 : 250) || now - (reported.get(phase) ?? -Infinity) < 60_000) return
  reported.set(phase, now)
  // Fixed phase names and numeric bounds only; never include rows, paths or tokens.
  console.warn(`[registry] slow persistence phase=${phase} elapsedMs=${Math.round(elapsed)} queueDepth=${depth}`)
}

export class RegistryPersistenceUnavailable extends Error {
  // The disk's code rides on `cause` for the log line (errorKind), not as `code`: readers of `code` answer clients.
  constructor(reason: string, disk?: string) {
    super(`Registry persistence unavailable: ${reason}`, disk === undefined ? undefined : { cause: { code: disk } })
    this.name = 'RegistryPersistenceUnavailable'
  }
}

export interface RegistryWriteDeadline {
  readonly expires: number
  check(): void
  /** Result delivery may finish first; this one cleanup keeps the writer occupied until actual settlement. */
  retain?: (cleanup: Promise<void>) => void
}

/** One active OS operation retains its place after reply expiry, until it really settles. */
export class RegistryWriteQueue {
  private active = false
  private closed = false
  private settlement: Promise<void> = Promise.resolve()
  private closing: Promise<void> | undefined
  private readonly waiting: Array<() => Promise<void>> = []

  assertOpen(): void {
    if (this.closed) throw new RegistryPersistenceUnavailable('registry is closing')
  }

  run<T>(apply: (deadline: RegistryWriteDeadline) => Promise<T>, expires = Infinity): Promise<T> {
    try { this.assertOpen() } catch (error) { return Promise.reject(error) }
    return this.enqueue(apply, Math.min(expires, performance.now() + REGISTRY_WRITE_DEADLINE_MS))
  }

  /** The exit caller retains process ownership until every accepted OS request has settled. */
  finish(apply: (deadline: RegistryWriteDeadline) => Promise<void>): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    const expires = performance.now() + REGISTRY_WRITE_DEADLINE_MS
    return this.closing = (async () => {
      await this.settlement
      try { await this.enqueue(apply, expires) }
      finally { await this.settlement }
    })()
  }

  private enqueue<T>(apply: (deadline: RegistryWriteDeadline) => Promise<T>, expires: number): Promise<T> {
    if (this.waiting.length >= CAPACITY) return Promise.reject(new RegistryPersistenceUnavailable('write queue is full'))
    return new Promise<T>((resolve, reject) => {
      let expired = false, running = false
      let cleanup: Promise<void> | undefined
      const retain = (pending: Promise<void>) => {
        if (cleanup) throw new RegistryPersistenceUnavailable('duplicate write cleanup')
        cleanup = pending
      }
      const check = () => {
        if (expired || performance.now() >= expires) throw new RegistryPersistenceUnavailable('write deadline exceeded')
      }
      const timer = setTimeout(() => {
        expired = true
        if (!running) {
          const index = this.waiting.indexOf(run)
          if (index !== -1) this.waiting.splice(index, 1)
        }
        reject(new RegistryPersistenceUnavailable('write deadline exceeded'))
      }, Math.max(0, expires - performance.now()))
      const run = async () => {
        running = true
        measure('queue', expires - REGISTRY_WRITE_DEADLINE_MS, this.waiting.length)
        try { check(); resolve(await apply({ expires, check, retain })) }
        catch (error) { reject(error) }
        finally {
          clearTimeout(timer)
          // The durable result is already known. Cleanup still owns admission,
          // and its rejection is observed without replacing that result.
          await cleanup?.catch((error) => console.warn(`[registry] write cleanup failed · ${errorKind(error)}`))
        }
      }
      this.waiting.push(run)
      if (!this.active) this.settlement = this.drain()
    })
  }

  private async drain(): Promise<void> {
    if (this.active) return
    this.active = true
    try { while (this.waiting.length) await this.waiting.shift()!() }
    finally { this.active = false }
  }
}

const uid = () => typeof process.getuid === 'function' ? process.getuid() : null
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

async function windowsRoot(path: string): Promise<void> {
  const roots = (await Promise.all(windowsStateRoots().map(root => fs.realpath(root).catch(() => null))))
    .filter((root): root is string => root !== null)
  if (!insideWindowsRoots(await fs.realpath(path), roots)) throw new Error('state path is outside the configured private roots')
}

async function privateDescriptor(handle: FileHandle, directory: boolean, maxBytes = Number.MAX_SAFE_INTEGER): Promise<number> {
  const stat = await handle.stat()
  const owner = uid()
  if (!(directory ? stat.isDirectory() : stat.isFile()) || (owner !== null && stat.uid !== owner)) {
    throw new Error('state file has unsafe owner or type')
  }
  if (!directory && stat.size > maxBytes) throw new Error('state file exceeds its size limit')
  if (process.platform === 'win32') return stat.size
  const mode = directory ? 0o700 : 0o600
  if ((stat.mode & 0o022) !== 0) throw new Error('state file is group/world writable')
  if ((stat.mode & 0o777) !== mode) {
    await handle.chmod(mode)
    if (((await handle.stat()).mode & 0o777) !== mode) throw new Error('state permissions could not be tightened')
  }
  return stat.size
}

export async function privateRegistryDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (process.platform === 'win32') {
    if (!(await fs.stat(directory)).isDirectory()) throw new Error('state directory has unsafe owner or type')
    await windowsRoot(directory)
    return
  }
  const handle = await fs.open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { await privateDescriptor(handle, true) } finally { await handle.close() }
}

export async function readPrivateRegistryFile(file: string, maxBytes = Number.MAX_SAFE_INTEGER): Promise<string> {
  if (process.platform === 'win32') await windowsRoot(file)
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const size = await privateDescriptor(handle, false, maxBytes)
    if (maxBytes === Number.MAX_SAFE_INTEGER) return await handle.readFile('utf8')
    const limit = maxBytes + 1
    let bytes = Buffer.alloc(Math.min(size + 1, limit))
    let offset = 0
    while (offset < limit) {
      // Stat sizes the first allocation, but a growing file must still be read through EOF or the cap.
      if (offset === bytes.length) {
        const grown = Buffer.alloc(Math.min(limit, bytes.length * 2))
        bytes.copy(grown)
        bytes = grown
      }
      const read = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!read.bytesRead) break
      offset += read.bytesRead
    }
    if (offset > maxBytes) throw new Error('state file exceeds its size limit')
    return bytes.toString('utf8', 0, offset)
  }
  finally { await handle.close() }
}

async function harden(file: string): Promise<void> {
  try {
    if (process.platform === 'win32') await windowsRoot(file)
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try { await privateDescriptor(handle, false) } finally { await handle.close() }
  } catch (error) { if (!missing(error)) throw error }
}

/** Which file is at [file] now: another one, or other contents, answers otherwise. Looked at just before a read, a change
 *  since then, one during that read too, is told by asking again, with no second read. */
export function registryFileNow(file: string): string {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':') : 'missing'
}

export async function prepareRegistryImage(file: string, contents: string, deadline: RegistryWriteDeadline) {
  deadline.check()
  await harden(file)
  let temporary = '', written = '', renamed = false, tries = 0
  const write = async (next: string) => {
    deadline.check()
    const started = performance.now()
    // A name of its own each time: Windows can still hold the one before, whose removal it then refuses.
    temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
    try {
      const handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
      try {
        deadline.check()
        await handle.writeFile(next)
        deadline.check()
        await handle.chmod(0o600)
        deadline.check()
        await handle.sync()
        deadline.check()
      } finally { await handle.close() }
      deadline.check()
    } catch (error) { removeQuietly(temporary); throw error }
    finally { measure('prepare', started) }
    written = next
  }
  await write(contents)
  return {
    /** False when Windows refused the rename for a moment and a try is left. It never waits itself: a wait leaves the
     *  caller's authority checks stale, so the caller waits (`pause`), makes them again, then publishes again. */
    publish(): boolean {
      deadline.check()
      const started = performance.now()
      tries++
      try { renameSync(temporary, file); renamed = true; syncStateDirectory(dirname(file)); return true }
      catch (error) {
        if (renamed) throw new AtomicWriteUnconfirmed(error)
        if (renameHeld(error) && tryLeft(tries, deadline.expires)) return false
        throw error
      }
      finally { measure('publish', started) }
    },
    pause,
    /** Puts [next] in the image's place where it differs. The tries already made still count. */
    async rewrite(next: string): Promise<void> {
      if (next === written) return
      removeQuietly(temporary)
      await write(next)
    },
    async discard(): Promise<void> { if (!renamed) removeQuietly(temporary) },
  }
}

async function startMarker(pid: number, budget: number): Promise<string | null> {
  if (process.platform === 'linux') {
    try {
      const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8')
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19])
      if (Number.isSafeInteger(ticks) && ticks >= 0) return `linux:${ticks}`
    } catch { /* PID liveness remains authoritative when generation cannot be read. */ }
  }
  if (process.platform === 'win32' || budget <= 0) return null
  return new Promise(resolve => execFile('ps', ['-p', String(pid), '-o', 'lstart='], {
    ...ownProcessGroup(), encoding: 'utf8', timeout: Math.max(1, Math.min(1_000, Math.floor(budget))), env: { ...psEnv(), TZ: 'UTC' },
  }, (error, stdout) => resolve(!error && stdout.trim() ? `ps-c:${stdout.trim()}` : null)))
}

let ownGeneration: string | null = null
async function alive(pid: number, marker: string, budget: number): Promise<boolean> {
  if (!processExists(pid)) return false
  if (!marker) return true
  const current = await startMarker(pid, budget)
  return current === null || !['linux:', 'ps-c:'].some(prefix => current.startsWith(prefix) && marker.startsWith(prefix)) || current === marker
}

type Owner = { pid?: unknown; startMarker?: unknown; generationMarker?: unknown; token?: unknown }
const sameOwner = (a: Owner, b: Owner) => a.pid === b.pid && a.token === b.token && lockStartMarker(a) === lockStartMarker(b)

function parseOwner(contents: string): Owner | null {
  try {
    const value: unknown = JSON.parse(contents)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Owner : null
  } catch { return null }
}

async function readOwner(file: string): Promise<Owner | null> {
  try { return parseOwner(await readPrivateRegistryFile(file, OWNER_BYTES)) }
  catch (error) {
    if (missing(error)) return null
    throw new RegistryPersistenceUnavailable('registry lock owner could not be read safely')
  }
}

/** This bounded read and the following removal/publication are one no-yield ownership fence. */
function readOwnerNow(file: string): { owner: Owner | null; modified: number } {
  try {
    if (process.platform === 'win32') requireWindowsStateFile(file)
    const handle = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = fstatSync(handle), owner = uid()
      if (!stat.isFile() || (owner !== null && stat.uid !== owner)
        || (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600)
        || stat.size > OWNER_BYTES) throw new Error('unsafe owner file')
      const bytes = Buffer.alloc(OWNER_BYTES + 1)
      let offset = 0
      while (offset < bytes.length) {
        const size = readSync(handle, bytes, offset, bytes.length - offset, offset)
        if (!size) break
        offset += size
      }
      if (offset > OWNER_BYTES) throw new Error('oversized owner file')
      return { owner: parseOwner(bytes.toString('utf8', 0, offset)), modified: stat.mtimeMs }
    } finally { closeSync(handle) }
  } catch (error) {
    if (missing(error)) return { owner: null, modified: 0 }
    throw new RegistryPersistenceUnavailable('registry lock owner could not be read safely')
  }
}

// The lock's identity is read exactly: NTFS ids above 2^53 round in a Number stat, so another folder put in the lock's
// place could read as the one looked at (#5007).
function lockNow(lock: string, identity: Pick<BigIntStats, 'dev' | 'ino'>) {
  let stat: BigIntStats
  try { stat = lstatSync(lock, { bigint: true }) } catch (error) { if (missing(error)) return null; throw error }
  const owner = uid()
  if (!stat.isDirectory() || stat.isSymbolicLink() || (owner !== null && stat.uid !== BigInt(owner))
    || (process.platform !== 'win32' && (stat.mode & 0o777n) !== 0o700n)) {
    throw new RegistryPersistenceUnavailable('registry lock has unsafe owner, mode, or type')
  }
  return stat.ino === identity.ino && stat.dev === identity.dev ? stat : null
}

/** A lock folder's owner lets it go: the one expected or, with none expected, none for OWNERLESS_MS. */
function ownerLets(stat: BigIntStats, found: { owner: Owner | null; modified: number }, expected?: Owner): boolean {
  return expected ? !!found.owner && sameOwner(found.owner, expected)
    : !(Number(found.owner?.pid) > 0 && found.owner?.token) && Date.now() - Math.max(mtimeMsUp(stat), found.modified) > OWNERLESS_MS
}

/** The lock looked at is still there and may go: its owner lets it, and nothing in it but that owner's file. */
function lockReleasable(lock: string, identity: Pick<BigIntStats, 'dev' | 'ino'>, expected?: Owner): boolean {
  const stat = lockNow(lock, identity)
  if (!stat || !ownerLets(stat, readOwnerNow(join(lock, 'owner.json')), expected)) return false
  // A protocol lock contains at most one file. Read at most two entries;
  // unexpected state must never turn core cleanup into a recursive walk.
  const directory = opendirSync(lock, { bufferSize: 1 })
  try {
    const first = directory.readSync()
    if (first && (first.name !== 'owner.json' || !first.isFile() || directory.readSync())) {
      console.warn('[registry] lock cleanup refused unexpected contents')
      return false
    }
  } finally { directory.closeSync() }
  return !!lockNow(lock, identity) && ownerLets(stat, readOwnerNow(join(lock, 'owner.json')), expected)
}

/** Its owner file, then its folder: only for a lock Windows will not let be moved, as a kill between the two leaves a
 *  folder with no owner, which the next writer waits OWNERLESS_MS for. */
function removeLockInPlace(lock: string, identity: Pick<BigIntStats, 'dev' | 'ino'>): boolean {
  try { unlinkSync(join(lock, 'owner.json')) } catch (error) { if (!missing(error)) throw error }
  if (!lockNow(lock, identity)) return false
  try { rmdirSync(lock) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
    console.warn('[registry] lock cleanup refused unexpected contents')
    return false
  }
  return true
}

/** Whether a try is left whose wait ends before [until]: Windows holds a file only for a moment. Asked with no await, so
 *  a release with none left goes on in the same synchronous section as its last look. */
const tryLeft = (tries: number, until: number) => tries < RENAME_TRIES && performance.now() + RENAME_WAIT_MS < until
const pause = () => new Promise(resolve => setTimeout(resolve, RENAME_WAIT_MS))

/**
 * Releases the lock looked at by moving it aside whole, the one step that frees its name, then removes it there; true
 * when this call released it. Deleted in place, owner file first, a core killed between the two left a folder with no
 * owner, which the next core waited 5 s for, past its 2 s busy bound, and so went to safe mode (#5835).
 */
async function removeLock(lock: string, identity: Pick<BigIntStats, 'dev' | 'ino'>, until: number, expected?: Owner): Promise<boolean> {
  for (let tries = 1; ; tries++) {
    if (!lockReleasable(lock, identity, expected)) return false
    // No yield from the look to the rename: a kill before it leaves the whole lock (a dead owner, taken at once), a kill
    // after it leaves a folder nobody waits for.
    const moved = `${lock}.${process.pid}.${randomUUID()}.tmp`
    try { renameSync(lock, moved) } catch (error) {
      // Another writer released it first.
      if (missing(error)) return false
      if (!refused(error)) throw error
      if (tryLeft(tries, until)) { await pause(); continue }
      // Released in place, the old order, rather than left held by a writer done with it.
      console.warn(`[registry] lock move refused; released in place · ${errorKind(error)}`)
      return removeLockInPlace(lock, identity)
    }
    // Another writer can free the lock and publish its own between the look and the move (two writers taking over one
    // dead lock, or an older build's folder, made empty and filled after): the folder moved then fails the look's owner
    // test, by another owner or by being new, and goes back, so a live writer's lock is never taken. Its owner and its
    // time tell, which a rename keeps, not its file id: Windows on FAT can give a folder renamed to a longer name another
    // id. The move back fails onto a lock published meanwhile; onto an empty folder, which only an older build makes, it
    // succeeds on macOS and Linux, as the publish below can.
    if (!ownerLets(lstatSync(moved, { bigint: true }), readOwnerNow(join(moved, 'owner.json')), expected)) {
      try { renameSync(moved, lock) } catch (error) { console.warn(`[registry] another writer's lock left aside · ${errorKind(error)}`) }
      return false
    }
    await removeLockFolder(moved, until)
    return true
  }
}

/** A folder of the lock's shape that no longer is one: a lock moved aside, or one never published. Never recursive, as a
 *  lock holds at most its owner file; a folder left there blocks nobody, so one still held after every try is only
 *  named in the log. */
async function removeLockFolder(folder: string, until: number): Promise<void> {
  // Gone is done: the folder had no owner file yet, or someone removed it.
  const remove = (call: () => void) => { try { call() } catch (error) { if (!missing(error)) throw error } }
  for (let tries = 1; ; tries++) {
    try {
      remove(() => unlinkSync(join(folder, 'owner.json')))
      remove(() => rmdirSync(folder))
      return
    } catch (error) {
      if (tryLeft(tries, until)) { await pause(); continue }
      // Fixed words and the error's kind, never the folder's path.
      console.warn(`[registry] lock folder left behind · ${errorKind(error)}`)
      return
    }
  }
}

/** Kept byte/protocol compatible with the last thirty days' synchronous writers. */
export async function registryFileLock<T>(directory: string, deadline: RegistryWriteDeadline,
  apply: (checkOwner: () => void) => Promise<T>): Promise<T> {
  const started = performance.now()
  // Busy is 2 s of busy turns, counted from the first; building this writer's own owner is bounded by its deadline
  // alone. Counted from the call, a loaded Linux runner's owner fsync spent the 2 s and a lock nobody held was reported
  // busy with 2 to 3 s of the deadline left (run 45396848621, its test failed 2,994 ms in). The 2 s once kept
  // Atomics.wait from holding the core's loop; that wait is a timer since #4356.
  let expires = deadline.expires, busy = false
  const check = () => {
    deadline.check()
    if (!busy || performance.now() < expires) return
    // The clock moved since the deadline's read: a window ending with the deadline is the deadline's (run 46889845591).
    deadline.check()
    throw new RegistryPersistenceUnavailable('registry lock is busy')
  }
  await privateRegistryDirectory(directory)
  check()
  // Read synchronously, once per process: an async `ps` is a child process inside the write's deadline, and a loop held
  // while it runs (the e2e stall fault holds it at the next child) turned the core's first write into a missed deadline
  // and safe mode. macOS only: Linux reads /proc, Windows has no marker.
  ownGeneration ||= processStartMarker(process.pid)
  check()
  const lock = join(directory, 'registry.json.lock')
  const ownerFile = join(lock, 'owner.json')
  const token = randomUUID()
  let created = false, entered = false
  let identity: Pick<BigIntStats, 'dev' | 'ino'> | undefined
  const checkOwner = () => {
    deadline.check()
    const stat = identity && lockNow(lock, identity)
    const saved = readOwnerNow(ownerFile).owner
    if (!stat || saved?.token !== token || saved.pid !== process.pid) {
      throw new RegistryPersistenceUnavailable('registry lock ownership changed')
    }
  }
  const removeOwned = async () => {
    if (!identity) return
    try {
      const stat = await fs.lstat(lock, { bigint: true })
      if (stat.ino !== identity.ino || stat.dev !== identity.dev) return
      const owner = await readOwner(ownerFile)
      if (owner?.token === token && owner.pid === process.pid) await removeLock(lock, identity, deadline.expires, owner)
    } catch (error) { console.warn(`[registry] lock cleanup refused an unsafe owner · ${errorKind(error)}`) }
  }
  // Built aside with its owner in it, then renamed into place. Made with mkdir and filled after, a core killed in
  // between left a lock with no owner, which the next core waited 5 s for, past its 2 s budget: master.e2e.ts on
  // Linux CI (run 44406838335, shard 7). Built once and kept through every busy turn, as each build is an fsync (a full
  // drive flush on macOS); its owner names no time, so it is as true on the last turn as on the first.
  const temporary = `${lock}.${process.pid}.${randomUUID()}.tmp`
  let built = false
  try {
    await fs.mkdir(temporary, { mode: 0o700 })
    built = true
    check()
    const handle = await fs.open(join(temporary, 'owner.json'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
    try {
      check()
      await handle.writeFile(JSON.stringify({ pid: process.pid, startMarker: ownGeneration?.startsWith('ps-c:') ? '' : ownGeneration ?? '',
        generationMarker: ownGeneration ?? '', token }))
      check()
      await handle.sync()
      check()
    } finally { await handle.close() }
    for (;;) {
      check()
      // A rename replaces an empty folder on macOS and Linux, so look first, and rename at once, with no wait between:
      // only an older build's folder made in that gap can be replaced. Its O_EXCL create of its owner then fails; a
      // build before #4356 removes the lock on that EEXIST and takes it on its next turn, and this build's checkOwner
      // then fails its own write, so neither writes the registry over the other.
      if (!lstatSync(lock, { throwIfNoEntry: false })) {
        try { renameSync(temporary, lock); built = false; created = true }
        catch (error) { if (!refused(error)) throw error }
      }
      if (created) {
        // Known before anything can end this turn, so a lock it holds is always removed, never left to a live owner.
        identity = lstatSync(lock, { bigint: true })
        check()
        checkOwner()
        entered = true
        measure('lock', started)
        try { return await apply(checkOwner) }
        finally {
          const cleanup = removeOwned()
          if (deadline.retain) deadline.retain(cleanup)
          else await cleanup
          created = false
        }
      }
      // Busy: the lock is there, or the publish was refused for a moment. The ownerless rule below stays for the empty
      // folders older builds can still leave; this one never leaves its lock without its owner.
      if (!busy) { busy = true; expires = Math.min(deadline.expires, performance.now() + LOCK_MS) }
      check()
      let owner: Owner | undefined
      let since = Date.now()
      let lockIdentity: Pick<BigIntStats, 'dev' | 'ino'> | undefined
      try {
        const stat = await fs.lstat(lock, { bigint: true })
        lockIdentity = stat
        // Rounded up, the lock never looks older than it is, so an ownerless one is never reclaimed early.
        since = mtimeMsUp(stat)
        const ownerUid = uid()
        if (!stat.isDirectory() || stat.isSymbolicLink() || (ownerUid !== null && stat.uid !== BigInt(ownerUid))
          || (process.platform !== 'win32' && (stat.mode & 0o777n) !== 0o700n)) throw new RegistryPersistenceUnavailable('registry lock has unsafe owner, mode, or type')
        const ownerStat = await fs.lstat(ownerFile)
        since = Math.max(since, ownerStat.mtimeMs)
        if (!ownerStat.isFile() || ownerStat.isSymbolicLink() || (ownerUid !== null && ownerStat.uid !== ownerUid)
          || (process.platform !== 'win32' && (ownerStat.mode & 0o777) !== 0o600)) throw new RegistryPersistenceUnavailable('registry lock owner has unsafe owner, mode, or type')
        owner = await readOwner(ownerFile) ?? undefined
      } catch (error) { if (error instanceof RegistryPersistenceUnavailable) throw error }
      check()
      if (!(Number(owner?.pid) > 0 && owner?.token)) {
        if (Date.now() - since > OWNERLESS_MS && lockIdentity) {
          const current = await fs.lstat(lock, { bigint: true }).catch(() => null)
          if (current?.ino === lockIdentity.ino && current.dev === lockIdentity.dev
            && await removeLock(lock, lockIdentity, expires)) continue
        }
      } else if (!await alive(Number(owner!.pid), lockStartMarker(owner), expires - performance.now())) {
        check()
        try {
          const current = await readOwner(ownerFile)
          if (current && sameOwner(current, owner!) && !await alive(Number(current.pid), lockStartMarker(current), expires - performance.now())) {
            check()
            if (lockIdentity && await removeLock(lock, lockIdentity, expires, current)) continue
          }
        } catch (error) { if (error instanceof RegistryPersistenceUnavailable) throw error }
      }
      check()
      await new Promise(resolve => setTimeout(resolve, Math.min(WAIT_MS, Math.max(1, expires - performance.now()))))
    }
  } catch (error) {
    if (!entered && created) await removeOwned()
    throw error
  } finally { if (built) await removeLockFolder(temporary, deadline.expires) }
}
