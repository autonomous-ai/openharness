/** Hook preparation owns only a verified file version. Unknown contents are
 * never an empty configuration, and a completed write includes its directory. */
import { randomUUID } from 'node:crypto'
import { accessSync, closeSync, constants, fchmodSync, fstatSync, fsync, linkSync, lstatSync, mkdirSync, openSync, readSync, statSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { NativeEvidenceBudget } from './nativeEvidence.js'
import { NativePaths, verifyNativePathFacts } from './nativePaths.js'
import { directorySyncSupported } from '../../lib/secureState.js'
import { settingsText } from '../../lib/settingsText.js'
import { isRoot, renameReplacing, unchangedFlushFlags } from './windowsFiles.js'
import { HookPreparationHeld } from './hookHeld.js'
// Every importer of the class from here keeps working; windowsFiles.ts imports it from the leaf, with no cycle.
export { HookPreparationHeld }
/** A file's version. Without its change time on Windows, which moves when a file's last handle closes, after the rename that
 *  published it (measured 2026-11-05): a publication that read it first then took its own close for someone else's edit. */
export function hookFileVersion(info: BigIntStats, platform: NodeJS.Platform = process.platform): string {
  const written = `${info.dev}:${info.ino}:${info.uid}:${info.mode}:${info.size}:${info.mtimeNs}`
  return platform === 'win32' ? written : `${written}:${info.ctimeNs}`
}
const version = (info: BigIntStats) => hookFileVersion(info)
const fileIdentity = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.uid}:${info.mode}`
export interface HookFilePublication { verify(): void }
export interface HookPreparationProof {
  files: readonly { file: string; target: string; stamp: string | null; facts: ReturnType<NativePaths['snapshot']> }[]
  current(): boolean
}
const MAX_BYTES = 1024 * 1024
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

/**
 * The directories each attempt has flushed. On macOS every fsync is F_FULLFSYNC, a full drive flush (25-35 ms on an
 * Intel Mac, several times that loaded), and every write flushed its folder's whole chain to the root: the four grid
 * config publications of gridConfigCompatibility.golden.spec.ts made 202 flushes, 4.5 s of its 6.6 s. A flush makes
 * durable the names a directory holds when it runs, so one per directory state is what crash safety needs: a directory
 * is flushed again only once the attempt has changed its names since (`directoryChanged`). An attempt starts with
 * none, so names an earlier, failed attempt left are confirmed by its first flush, as before.
 */
const directoryFlushes = new WeakMap<HookPreparationAttempt, { flushed: Set<string>; changes: number }>()

/** [attempt] created, renamed, linked or removed a name in [directory]: its next sync flushes it again. */
export function directoryChanged(attempt: HookPreparationAttempt, directory: string): void {
  const state = directoryFlushes.get(attempt)
  if (!state) return
  state.changes++
  // Followed, as the flush opened it resolved: an alias names the directory it leads to. One no longer there to name
  // forgets every flush, as nothing else says which one it was.
  try { state.flushed.delete(fileIdentity(statSync(directory, { bigint: true }))) } catch { state.flushed.clear() }
}

/** Flush the directory open as [fd], unless [attempt] flushed it and has changed none of its names since. */
export async function flushDirectory(attempt: HookPreparationAttempt, fd: number): Promise<void> {
  // Windows cannot flush a directory handle (secureState.ts `syncStateDirectory`); NTFS journals the names. What waits for
  // the thread runs here all the same, as it does during a flush: typing waited for a whole preparation's file calls.
  if (!directorySyncSupported()) return new Promise(resolve => { setImmediate(resolve) })
  const state = directoryFlushes.get(attempt), identity = fileIdentity(fstatSync(fd, { bigint: true }))
  if (state?.flushed.has(identity)) return
  const changes = state?.changes
  await attempt.flush(fd)
  // A change made while the flush was in flight may have missed it.
  if (state && state.changes === changes) state.flushed.add(identity)
}

async function syncDirectory(path: string, attempt: HookPreparationAttempt): Promise<void> {
  attempt.check()
  const expected = fileIdentity(lstatSync(path, { bigint: true }))
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    if (fileIdentity(fstatSync(fd, { bigint: true })) !== expected) throw new HookPreparationHeld('the directory changed before sync')
    await flushDirectory(attempt, fd)
    if (fileIdentity(lstatSync(path, { bigint: true })) !== expected) throw new HookPreparationHeld('the directory changed during sync')
  } finally { closeSync(fd) }
}

/** Retry must also confirm names created before an earlier parent sync failed.
 * Seeing an existing ancestor cannot prove that its publication was durable. */
async function syncDirectoryChain(path: string, attempt: HookPreparationAttempt): Promise<void> {
  for (let depth = 0; depth < 256; depth++) {
    attempt.check(); await syncDirectory(path, attempt)
    // The root (`/`, or a drive's `C:\`) is its own parent. Compared with `/` alone, Windows never ended (F9).
    if (isRoot(path)) return
    path = dirname(path)
  }
  throw new HookPreparationHeld('the directory sync exceeds its path limit')
}

/** Create only absent directories. The final leaf-to-root flush confirms every name. Existing
 * aliases are resolved before use; no directory is chmodded or replaced. */
function ensureDirectory(path: string, attempt: HookPreparationAttempt): void {
  attempt.check()
  try {
    if (!lstatSync(path).isDirectory()) throw new HookPreparationHeld('the configuration directory changed type')
  } catch (error) {
    if (!missing(error)) throw error
    ensureDirectory(dirname(path), attempt)
    attempt.verify(); attempt.check()
    try { mkdirSync(path) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    directoryChanged(attempt, dirname(path))
  }
}

/** Resolve a missing descendant through a bounded, verified existing ancestor. */
function directoryPath(path: string): string {
  const suffix: string[] = []
  for (let depth = 0; depth < 256; depth++) {
    const route = new NativePaths(new NativeEvidenceBudget()).resolveSync(path, true)
    if (route) {
      if (!route.info.isDirectory()) throw new HookPreparationHeld('the configuration parent is not a directory')
      return join(route.path, ...suffix)
    }
    if (isRoot(path)) throw new HookPreparationHeld('the configuration root does not exist')
    suffix.unshift(basename(path)); path = dirname(path)
  }
  throw new HookPreparationHeld('the configuration directory exceeds its path limit')
}

/** The result is local to one preparation attempt, not a settings cache.
 * A changed alias, owner, file or contents invalidates the whole observation. */
export function inspectHookFile(file: string, defaultMode = 0o666) {
  const paths = new NativePaths(new NativeEvidenceBudget())
  const located = paths.resolveSync(file, true)
  const facts = paths.snapshot()
  const directory = directoryPath(dirname(file))
  const target = located?.path ?? join(directory, basename(file))
  let before: string | null = null, content: string | null = null, mode = defaultMode, bom = false
  if (located) {
    const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = fstatSync(fd, { bigint: true })
      if (!info.isFile() || info.size > MAX_BYTES || info.dev !== located.info.dev || info.ino !== located.info.ino
        || (typeof process.getuid === 'function' && info.uid !== BigInt(process.getuid()))) {
        throw new HookPreparationHeld('the settings file is not a bounded file owned by this account')
      }
      before = version(info); mode = Number(info.mode & 0o777n)
      const bytes = Buffer.alloc(Number(info.size))
      let offset = 0
      for (let reads = 0; offset < bytes.length; reads++) {
        if (reads >= 128) throw new HookPreparationHeld('the settings read exceeded its operation limit')
        const read = readSync(fd, bytes, offset, bytes.length - offset, offset)
        if (!read) throw new HookPreparationHeld('the settings file changed while being read')
        offset += read
      }
      if (version(fstatSync(fd, { bigint: true })) !== before) throw new HookPreparationHeld('the settings file changed while being read')
      content = settingsText(bytes)
      bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    } finally { closeSync(fd) }
  }
  const verify = () => {
    verifyNativePathFacts(facts.filter(fact => fact.identity !== null))
    // Another destination in the same preparation may have created a shared
    // absent directory. New ordinary directories are fine; a newly inserted
    // alias is not authority to write at a different location.
    const fresh = new NativePaths(new NativeEvidenceBudget())
    fresh.resolveSync(file, true)
    const knownAliases = new Set(facts.filter(fact => fact.alias).map(fact => fact.path))
    if (fresh.snapshot().some(fact => fact.alias && !knownAliases.has(fact.path))) {
      throw new HookPreparationHeld('the settings route gained an unconfirmed alias')
    }
    let now: BigIntStats | null
    try { now = lstatSync(target, { bigint: true }) } catch (error) { if (!missing(error)) throw error; now = null }
    if ((now ? version(now) : null) !== before) throw new HookPreparationHeld('the settings file changed before publication')
  }
  // Codex reads its hooks.json with serde_json, which refuses a BOM: the same text after one is a change, written without it.
  const unchanged = (next: string | null) => content === next && !bom
  const prepare = (next: string | null) => {
    verify()
    if (next !== null && Buffer.byteLength(next) > MAX_BYTES) throw new HookPreparationHeld('the prepared settings exceed their size limit')
    if (next === null && content !== null && lstatSync(file).isSymbolicLink()) throw new HookPreparationHeld('the plugin entry is an alias')
    if (unchanged(next)) return
    if (content !== null && next !== null && (mode & 0o200) === 0) throw new HookPreparationHeld('the settings file is read-only')
    let parent = dirname(target)
    for (let depth = 0; depth < 256; depth++) {
      const route = new NativePaths(new NativeEvidenceBudget()).resolveSync(parent, true)
      if (route) { accessSync(route.path, constants.W_OK | constants.X_OK); return }
      if (isRoot(parent)) throw new HookPreparationHeld('the configuration root does not exist')
      parent = dirname(parent)
    }
    throw new HookPreparationHeld('the configuration parent exceeds its path limit')
  }
  verify()
  return {
    content, directory, stamp: before,
    verify, prepare,
    async replace(next: string, attempt: HookPreparationAttempt, exclusive = false): Promise<HookFilePublication> {
      attempt.verify(); prepare(next)
      if (exclusive && content !== null) throw new HookPreparationHeld('another owner already published this claim')
      if (unchanged(next)) {
        // A previous rename may have succeeded before directory sync failed.
        // Equality alone cannot turn that uncertainty into a durable success.
        const flags = unchangedFlushFlags(mode)
        if (flags !== null) {
          let fd: number
          try { fd = openSync(target, flags) } catch (error) {
            // A holder without write sharing refuses a writable handle on Windows.
            if (process.platform === 'win32' && ['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
              throw new HookPreparationHeld('another process holds the settings file')
            }
            throw error
          }
          try {
            if (version(fstatSync(fd, { bigint: true })) !== before) throw new HookPreparationHeld('the settings changed before sync')
            await attempt.flush(fd)
            if (version(fstatSync(fd, { bigint: true })) !== before) throw new HookPreparationHeld('the settings changed during sync')
          } finally { closeSync(fd) }
        }
        await syncDirectoryChain(dirname(target), attempt)
        verify()
        return { verify }
      }
      // Resolve an existing ancestor before creating descendants; this preserves
      // relocated config homes without following a replaced alias at publish.
      const parent = directoryPath(dirname(target))
      ensureDirectory(parent, attempt)
      const actual = join(parent, target.slice(dirname(target).length + 1))
      // Creation invalidates absent-ancestor facts; capture the new route and
      // still require the exact old leaf (or its observed absence).
      const fresh = inspectHookFile(actual)
      if (fresh.content !== content) throw new HookPreparationHeld('the settings changed while their directory was prepared')
      const temporary = join(parent, `.harness-hook-${randomUUID()}.tmp`)
      let fd: number | undefined
      let stagedIdentity: string | undefined
      try {
        fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode)
        stagedIdentity = fileIdentity(fstatSync(fd, { bigint: true }))
        if (content !== null) { fchmodSync(fd, mode); stagedIdentity = fileIdentity(fstatSync(fd, { bigint: true })) }
        writeFileSync(fd, next)
        const stagedVersion = version(fstatSync(fd, { bigint: true }))
        await attempt.flush(fd)
        const stagedFd = fd
        // The whole pre-rename proof; a retried rename repeats it (attempt.verify() includes attempt.check()).
        const beforeRename = () => {
          if (version(fstatSync(stagedFd, { bigint: true })) !== stagedVersion || version(lstatSync(temporary, { bigint: true })) !== stagedVersion) {
            throw new HookPreparationHeld('the staging file changed before publication')
          }
          fresh.verify()
          // Retained existing ancestors/aliases must still name the original
          // route; only directories created above can replace an absent fact.
          verifyNativePathFacts(facts.filter(fact => fact.identity !== null))
          attempt.verify()
        }
        beforeRename()
        if (exclusive) { linkSync(temporary, actual); unlinkSync(temporary) }
        else await renameReplacing(temporary, actual, { check: beforeRename })
        const committed = inspectHookFile(file)
        if (committed.content !== next || committed.stamp !== version(fstatSync(fd, { bigint: true }))) {
          throw new HookPreparationHeld('the published settings changed before sync')
        }
        attempt.observe(file, committed.verify)
        directoryChanged(attempt, parent)
        await syncDirectoryChain(parent, attempt)
        attempt.verify()
        verifyNativePathFacts(facts.filter(fact => fact.identity !== null && fact.path !== target))
        const published = inspectHookFile(file)
        if (published.content !== next || published.stamp !== version(fstatSync(fd, { bigint: true }))) {
          throw new HookPreparationHeld('the published settings changed before confirmation')
        }
        return { verify: published.verify }
      } finally {
        try { if (fd !== undefined) closeSync(fd) } finally {
          try {
            if (fileIdentity(lstatSync(temporary, { bigint: true })) !== stagedIdentity) throw new HookPreparationHeld('the staging file changed before cleanup')
            unlinkSync(temporary)
          } catch (error) { if (!missing(error)) throw error }
        }
      }
    },
    async remove(attempt: HookPreparationAttempt): Promise<HookFilePublication> {
      attempt.verify(); prepare(null)
      // Removing a discovered entry never authorizes deleting another profile's
      // shared target. A leaf alias requires the owner to resolve that conflict.
      if (content !== null && lstatSync(file).isSymbolicLink()) throw new HookPreparationHeld('the plugin entry is an alias')
      attempt.check()
      if (content !== null) { unlinkSync(target); directoryChanged(attempt, dirname(target)) }
      attempt.observe(file, inspectHookFile(file).verify)
      let parent = dirname(target)
      for (let depth = 0; depth < 256; depth++) {
        const route = new NativePaths(new NativeEvidenceBudget()).resolveSync(parent, true)
        if (route) { await syncDirectoryChain(route.path, attempt); break }
        if (isRoot(parent)) break
        parent = dirname(parent)
      }
      verifyNativePathFacts(facts.filter(fact => fact.identity !== null && fact.path !== target))
      const removed = inspectHookFile(file)
      if (removed.content !== null) throw new HookPreparationHeld('the removed plugin was recreated before confirmation')
      return { verify: removed.verify }
    },
  }
}


export interface HookPreparationAttempt {
  /** The original caller and deadline still authorize another effect. */
  check(): void
  /** All unfinished destinations and already-published outputs still match. */
  verify(): void
  observe(file: string, verify: () => void): void
  /** Own the descriptor until the actual syscall settles, even after a reply timeout. */
  flush(fd: number): Promise<void>
}
export interface HookPreparationOptions {
  /** Join only the same port, executable, command and complete destination set. */
  identity?: string
  current?(): boolean
  /** How long the preparation may wait on the disk; the work between its flushes is not counted. */
  timeoutMs?: number
  /** Immutable effect claims must let a competing publisher finish. */
  retainConflicts?: boolean
  /** Evidence retained by this launch; never a global success cache. */
  confirmed?(proof: HookPreparationProof): void
}
interface PendingPreparation { identity?: string; keys: string[]; revoke(): void; reply: Promise<unknown>; waiters: number; proof?: HookPreparationProof
  /** The file that is no longer as this preparation last read or wrote it. */
  changed(): string | undefined }

const fails = (check: () => void): boolean => { try { check(); return false } catch { return true } }
/** A file's version through its links, null where none can be read: only to tell a change, never a proof. */
function versionNow(file: string): string | null {
  try { return version(statSync(file, { bigint: true })) } catch { return null }
}
/** [error], as a hold that names [file], where another program changed that file under the preparation. The change shows as
 *  whichever check met it first: a version, or a path's identity (nativePaths.ts), as a new file renamed onto it is. */
function withChanged(error: unknown, file: string | undefined): unknown {
  if (file === undefined) return error
  const held = error instanceof HookPreparationHeld ? error : new HookPreparationHeld('the settings file changed before publication')
  held.changed = basename(file)
  return held
}
function preparationProof(files: readonly string[], verifyRoutes: () => void): HookPreparationProof {
  verifyRoutes()
  const confirmed = files.map(file => {
    const paths = new NativePaths(new NativeEvidenceBudget()), located = paths.resolveSync(file, true)
    const observed = inspectHookFile(file)
    return { file, target: located?.path ?? join(directoryPath(dirname(file)), basename(file)), stamp: observed.stamp, facts: paths.snapshot(), verify: observed.verify }
  })
  const proof = { files: confirmed.map(({ verify: _verify, ...file }) => file), current: () => {
    try { verifyRoutes(); for (const file of confirmed) file.verify(); return true } catch { return false }
  } }
  if (!proof.current()) throw new HookPreparationHeld('the prepared settings changed before acknowledgement')
  return proof
}
async function joinPreparation<T>(pending: PendingPreparation, options: HookPreparationOptions, verifyRoutes: () => void, files: readonly string[]): Promise<T> {
  verifyRoutes()
  if (options.current?.() === false) throw new HookPreparationHeld('the joining owner changed')
  if (pending.waiters >= 16) throw new HookPreparationHeld('the preparation waiters are occupied')
  pending.waiters++
  try {
    // The first caller's reply is bounded by its own disk budget; a clock here would count that caller's parse.
    const result = await pending.reply
    let proof: HookPreparationProof
    try {
      verifyRoutes()
      if (pending.proof && !pending.proof.current()) throw new HookPreparationHeld('the prepared settings changed before acknowledgement')
      // Joining shares the publication, not the caller's aliases. Retain this
      // caller's route all the way through the final pane guard.
      proof = preparationProof(files, verifyRoutes)
      if (!pending.proof?.current() || proof.files.some(file => !pending.proof!.files.some(expected => expected.target === file.target && expected.stamp === file.stamp))) {
        throw new HookPreparationHeld('the prepared settings changed while their proof was captured')
      }
    } catch (error) { throw withChanged(error, pending.changed()) }
    if (options.current?.() === false) throw new HookPreparationHeld('the joining owner changed')
    options.confirmed?.(proof)
    return result as T
  } finally { pending.waiters-- }
}
const pendingPreparations = new Set<PendingPreparation>()
const MAX_PREPARATIONS = 16
// fsync shares libuv's pool with native transcript reads. Leave capacity for
// those reads even when a disk confirmation never completes. Core starts with
// a fixed process environment; a one-thread pool cannot spare a disk writer.
const configuredThreads = Number.parseInt(process.env.UV_THREADPOOL_SIZE ?? '4', 10)
const MAX_FLUSHES = Math.max(0, Math.min(2, (Number.isFinite(configuredThreads) ? configuredThreads : 1) - 1))
let activeFlushes = 0
const flushQueue = new Set<() => void>()
function dispatchFlushes(): void {
  while (activeFlushes < MAX_FLUSHES && flushQueue.size) {
    const next = flushQueue.values().next().value!
    flushQueue.delete(next); next()
  }
}

/** A caller keeps its own aliases even when it later follows a newer publisher. */
export function hookPreparationRoutes(files: readonly string[]): { verify(): void; keys: string[]; facts: ReturnType<NativePaths['snapshot']> } {
  if (!files.length || files.length > 32) throw new HookPreparationHeld('the destination set exceeds its limit')
  const reservations = files.map(file => {
    const paths = new NativePaths(new NativeEvidenceBudget())
    const located = paths.resolveSync(file, true), facts = paths.snapshot()
    const key = located?.path ?? join(directoryPath(dirname(file)), basename(file))
    return { file, key, facts: facts.filter(fact => fact.identity !== null && fact.path !== located?.path),
      aliases: new Set(facts.filter(fact => fact.alias).map(fact => fact.path)) }
  })
  const verifyRoutes = () => {
    for (const { file, key, facts, aliases } of reservations) {
      if (facts.length) verifyNativePathFacts(facts)
      const fresh = new NativePaths(new NativeEvidenceBudget()), located = fresh.resolveSync(file, true)
      const target = located?.path ?? join(directoryPath(dirname(file)), basename(file))
      if (target !== key || fresh.snapshot().some(fact => fact.alias && !aliases.has(fact.path))) {
        throw new HookPreparationHeld('the reserved destination route changed')
      }
    }
  }
  const keys = [...new Set(reservations.map(reservation => reservation.key))].sort()
  return { verify: verifyRoutes, keys, facts: [...new Map(reservations.flatMap(item => item.facts).map(fact => [fact.path, fact])).values()] }
}

/** Disk waits remain in eager core code. Reservations survive a timeout until
 * actual I/O settles: a late fsync must never use a closed, recycled descriptor. */
export async function runHookPreparation<T>(files: readonly string[], work: (attempt: HookPreparationAttempt) => Promise<T>, options: HookPreparationOptions = {}): Promise<T> {
  const before = new Map(files.map(file => [file, versionNow(file)]))
  const observations = new Map<string, () => void>()
  let routes: ReturnType<typeof hookPreparationRoutes> | undefined
  // Another program's write, never Harness's own, which is observed as it is published. A route that moved is no changed file.
  const changed = (): string | undefined => routes && fails(routes.verify) ? undefined : files.find(file => {
    const inspect = observations.get(file)
    return inspect ? fails(inspect) : versionNow(file) !== before.get(file)
  })
  try { routes = hookPreparationRoutes(files) } catch (error) { throw withChanged(error, changed()) }
  const { verify: verifyRoutes, keys } = routes
  const conflicts = [...pendingPreparations].filter(pending => pending.keys.some(key => keys.includes(key)))
  if (conflicts.length) {
    const same = conflicts.length === 1 && options.identity !== undefined && conflicts[0].identity === options.identity
      && JSON.stringify(conflicts[0].keys) === JSON.stringify(keys)
    if (same) return await joinPreparation<T>(conflicts[0], options, verifyRoutes, files)
    if (!options.retainConflicts) for (const pending of conflicts) pending.revoke()
    throw new HookPreparationHeld('another preparation still owns these destinations')
  }
  if (pendingPreparations.size >= MAX_PREPARATIONS) throw new HookPreparationHeld('the disk preparation slots are occupied')
  // The deadline is the disk's: it counts only the time spent waiting on a flush. The read and parse between flushes
  // are bounded by the settings' own size and token limits; counted here, they failed a healthy install on a slow or
  // busy machine (a Hermes config near the token limit takes 1.2 s to read on an M-series Mac, #4896).
  const budget = options.timeoutMs ?? 5_000
  let waited = 0
  let expire!: (error: Error) => void
  let revoked = false
  const cancellations = new Set<() => void>()
  const revoke = () => { revoked = true; for (const cancel of [...cancellations]) cancel() }
  const over = () => revoked || waited >= budget || options.current?.() === false
  const check = () => { if (over()) throw new HookPreparationHeld('the preparation expired or its owner changed') }
  const verify = () => { check(); verifyRoutes(); for (const inspect of observations.values()) inspect(); check() }
  const attempt: HookPreparationAttempt = {
    check, verify,
    observe: (file, inspect) => { observations.set(file, inspect) },
    async flush(fd) {
      check()
      if (!MAX_FLUSHES) throw new HookPreparationHeld('filesystem capacity cannot spare a disk confirmation')
      // A disk that never answers ends the caller's wait when the budget left runs out; the reservation stays until it does.
      const started = performance.now()
      const timer = setTimeout(() => { revoke(); expire(new HookPreparationHeld('disk confirmation exceeded its deadline')) }, budget - waited)
      try { await new Promise<void>((done, reject) => {
        const cancel = () => {
          flushQueue.delete(start); cancellations.delete(cancel)
          reject(new HookPreparationHeld('the queued disk confirmation was revoked'))
        }
        const start = () => {
          cancellations.delete(cancel)
          try { check() } catch (error) { reject(error); return }
          activeFlushes++
          const settled = (error: Error | null) => {
            activeFlushes--; dispatchFlushes()
            if (error) reject(error); else done()
          }
          try { fsync(fd, settled) } catch (error) { settled(error as Error) }
        }
        cancellations.add(cancel); flushQueue.add(start); dispatchFlushes()
      }) } finally { clearTimeout(timer); waited += performance.now() - started }
      check()
    },
  }
  directoryFlushes.set(attempt, { flushed: new Set(), changes: 0 })
  const pending: PendingPreparation = { identity: options.identity, keys, revoke, reply: Promise.resolve(), waiters: 0, changed }
  pendingPreparations.add(pending)
  // Dispatch only after the reservation is visible. A timeout ends the caller's
  // wait; the finally below runs only when the actual work (and its FDs) finishes.
  const actual = Promise.resolve().then(() => {
    verify()
    for (const file of files) observations.set(file, inspectHookFile(file).verify)
    return work(attempt)
  }).then(result => {
    verify()
    pending.proof = preparationProof(files, verifyRoutes)
    // The proof may describe only the outputs just published, never peer bytes
    // that arrived between the last verification and its filesystem reads.
    verify()
    options.confirmed?.(pending.proof)
    return result
  }).catch((error: unknown) => {
    throw over() ? error : withChanged(error, changed())
  }).finally(() => {
    pendingPreparations.delete(pending)
  })
  pending.reply = Promise.race([actual, new Promise<never>((_, reject) => { expire = reject })])
  return await pending.reply as T
}
