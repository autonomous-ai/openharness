import { realpathSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { env } from '../config/env.js'
import { systemRoot } from './windows/powershell.js'

/**
 * Whether a saved session's working folder is there, asked so that a folder on a computer that does not answer never
 * holds the core (docs/plans/2026-12-02-win-dead-share-design.md).
 *
 * On Windows a call on a share whose computer does not answer takes about 43 s (a Windows 11 VM, Node 24,
 * 2026-12-02). A `statSync` of a saved row's folder held the core's start past the master's 30 s heartbeat bound, and a
 * few starts like that put the core in safe mode. `fs.promises.stat` frees the event loop but holds one of libuv's four
 * pool threads for those 43 s: with six dead computers asked at once, a stat on `C:` waited 43.6 s behind them. So on
 * Windows a caller waits one bound, one call runs on a root, at most two run on roots not known to answer, and a root
 * that did not answer is not asked again for a while. On macOS and Linux it is today's stat, awaited.
 */
export type FolderAnswer = 'folder' | 'missing' | 'not-answering'

/** A local drive answers in under a millisecond; a computer that does not answer, in about 43 s. */
export const FOLDER_BOUND_MS = 2_000
/** How long a root that did not answer is answered from memory, doubling each time it is asked and still does not. */
export const QUIET_FIRST_MS = 60_000
export const QUIET_MAX_MS = 900_000
/** Pending calls on roots not known to answer: each may hold a pool thread for 43 s, and libuv has four, so the core's
 *  own file work (transcripts, the registry, a stat on `C:`) keeps two. */
export const SLOTS = 2
/** The memory's bounds: a computer has a few drives and shares, and the core a few hundred saved folders. */
export const ROOTS_KEPT = 256
export const CANONICAL_KEPT = 1024
/** What Windows answers for a computer that does not answer: its second call on a dead host fails in 3 ms with
 *  `UNKNOWN`, from its own memory of the failure, and that is still a computer that does not answer. */
export const NETWORK_ERRORS: ReadonlySet<string> = new Set(['UNKNOWN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'ECONNRESET'])

const SHARE = /^\\\\(?:\?\\unc\\)?(?![.?]\\)([^\\]+\\[^\\]+)/
const DRIVE = /^(?:\\\\\?\\)?([a-z]:)/

/** Windows' grouping of a path: `\\host\share` (also `\\?\UNC\host\share`), a drive `c:` (also `\\?\c:\`), or a device
 *  path as itself; `/` read as `\`, without case, as Windows names one share or drive many ways. */
export function folderRoot(path: string): string {
  const written = path.replaceAll('/', '\\').toLowerCase()
  const share = SHARE.exec(written)
  if (share) return `\\\\${share[1]}`
  return DRIVE.exec(written)?.[1] ?? written
}

export interface FolderCheckDeps {
  platform: NodeJS.Platform
  stat(path: string): Promise<{ isDirectory(): boolean }>
  /** Roots known to answer from the start, read at the first Windows check. */
  known(): readonly string[]
  /** The real path of a folder, taken on Windows right after it answered `folder`. */
  realpath(path: string): string
  /** Monotonic milliseconds. */
  now(): number
  after(ms: number): { promise: Promise<void>; cancel(): void }
  log(line: string): void
}

export interface FolderCheck {
  check(path: string): Promise<FolderAnswer>
  /** The start's one look: the first path of each distinct root, all at once. Resolves within one bound; never rejects.
   *  A root it got no answer from (past the bound, or no slot) is not-answering, with no call, until endWarm. Windows
   *  only. */
  warm(paths: Iterable<string | null | undefined>): Promise<void>
  endWarm(): void
  /** A person asked again: the next check on [path]'s root is not answered from its memory (its quiet period or the
   *  start's look) but makes a call, bounded as any. Windows only. */
  again(path: string): void
  /** Windows: the real path taken when [path] last answered `folder`; undefined when never, and always off Windows. */
  canonical(path: string): string | undefined
}

interface Root {
  share: boolean
  /** Its calls take no slot: known() names it, or its last call settled within the bound and answered. A missed bound
   *  ends it, so a NAS that answered at start and then stopped holds a pool thread without a slot for one call only. */
  known: boolean
  /** The call pending on this root, resolved with whether the root answered: every other check of it waits for it
   *  instead of holding another pool thread on the same computer. */
  call?: Promise<boolean>
  /** A call on it once passed the bound: a network error on it is a computer that does not answer, not a gone folder. */
  slow: boolean
  /** Logged as not answering, and not answered since. */
  down: boolean
  quietUntil: number
  quietMs: number
  /** The start's look got no answer from it: the restore pass asks it no more. */
  missedLook: boolean
  /** A person asked again: its next check is not answered from memory. */
  again: boolean
}

/** Calls none of its deps before the first check. */
export function createFolderCheck(deps: FolderCheckDeps): FolderCheck {
  const roots = new Map<string, Root>()
  const canonicals = new Map<string, string>()
  let known: ReadonlySet<string> | undefined
  let free = SLOTS
  /** In the order they began to wait. */
  const waiting = new Set<() => void>()

  const rootOf = (path: string): Root => {
    const name = folderRoot(path)
    let root = roots.get(name)
    if (root) return root
    known ??= new Set(deps.known())
    if (roots.size >= ROOTS_KEPT) {
      for (const [old, kept] of roots) if (!kept.call && !known.has(old)) { roots.delete(old); break }
    }
    roots.set(name, root = { share: SHARE.test(name), known: known.has(name), slow: false, down: false, quietUntil: 0, quietMs: 0, missedLook: false, again: false })
    return root
  }

  /** [fresh]: a person asked again, and its missed bound counts even while the root is remembered. */
  const quiet = (root: Root, fresh: boolean): void => {
    if (!fresh && deps.now() < root.quietUntil) return
    root.quietMs = root.quietMs ? Math.min(2 * root.quietMs, QUIET_MAX_MS) : QUIET_FIRST_MS
    root.quietUntil = deps.now() + root.quietMs
    if (!root.down) deps.log('[folders] a folder root does not answer')
    root.down = true
  }
  const clear = (root: Root): void => {
    root.quietUntil = 0
    root.quietMs = 0
    root.missedLook = false
    if (root.down) deps.log('[folders] a folder root answers again')
    root.down = false
  }

  /** [promise]'s value, or undefined when it has not settled by [deadline]. */
  async function within<T>(promise: Promise<T>, deadline: number): Promise<T | undefined> {
    const bound = deps.after(deadline - deps.now())
    try { return await Promise.race([promise, bound.promise.then(() => undefined)]) } finally { bound.cancel() }
  }

  /** With every slot taken: one by [deadline], the oldest waiting first; false when none frees. */
  function freed(deadline: number): Promise<boolean> {
    return new Promise((resolve) => {
      const bound = deps.after(deadline - deps.now())
      const give = (): void => { bound.cancel(); resolve(true) }
      waiting.add(give)
      void bound.promise.then(() => {
        waiting.delete(give)
        resolve(false)
      })
    })
  }
  /** Given back when the stat settles, not at the bound: until Windows ends the call it holds its pool thread. */
  const release = (): void => {
    const [next] = waiting
    if (!next) {
      free++
      return
    }
    waiting.delete(next)
    next()
  }

  const keep = (path: string): void => {
    let real: string
    // Not readable now: the path taken when it last was stays.
    try { real = deps.realpath(path) } catch { return }
    canonicals.set(path, real)
    if (canonicals.size > CANONICAL_KEPT) canonicals.delete(canonicals.keys().next().value!)
  }

  /** This check's own stat, the root's one call until it settles. Past the bound it goes on until Windows ends it,
   *  and what it then says is what the root is known by. */
  async function call(root: Root, path: string, deadline: number, fresh: boolean): Promise<FolderAnswer> {
    let answered!: (yes: boolean) => void
    root.call = new Promise((resolve) => { answered = resolve })
    const slotted = !root.known
    if (slotted) {
      if (free > 0) free--
      else if (!await freed(deadline)) {
        // Not asked: nothing was learnt of the root, so nothing is remembered.
        root.call = undefined
        answered(false)
        return 'not-answering'
      }
    }
    let late = false
    const answer = deps.stat(path).then(
      (found) => found.isDirectory() ? 'folder' as const : 'missing' as const,
      (error: unknown) => NETWORK_ERRORS.has((error as NodeJS.ErrnoException | null)?.code ?? '') ? 'network' as const : 'missing' as const,
    ).then((kind): FolderAnswer => {
      root.call = undefined
      if (slotted) release()
      if (kind === 'network' && (root.share || root.slow)) {
        if (!late) quiet(root, fresh)
        return 'not-answering'
      }
      // On a drive that never passed the bound it is a folder that is not there, as every error was before: a folder
      // that answers keeps today's answer.
      if (kind === 'network') return 'missing'
      clear(root)
      return kind
    })
    void answer.then((found) => { answered(found !== 'not-answering') })
    const found = await within(answer, deadline)
    if (found === undefined) {
      late = true
      root.slow = true
      root.known = false
      quiet(root, fresh)
      return 'not-answering'
    }
    root.known = found !== 'not-answering'
    if (found === 'folder') keep(path)
    return found
  }

  async function onWindows(root: Root, path: string, fresh: boolean): Promise<FolderAnswer> {
    const deadline = deps.now() + FOLDER_BOUND_MS
    for (;;) {
      if (!fresh && (root.missedLook || deps.now() < root.quietUntil)) return 'not-answering'
      if (!root.call) return call(root, path, deadline, fresh)
      const answered = await within(root.call, deadline)
      if (answered === undefined) {
        quiet(root, fresh)
        return 'not-answering'
      }
      if (!answered) return 'not-answering'
    }
  }

  const ask = (root: Root, path: string): Promise<FolderAnswer> => {
    const fresh = root.again
    root.again = false
    return onWindows(root, path, fresh)
  }

  return {
    check: (path) => deps.platform === 'win32'
      ? ask(rootOf(path), path)
      : deps.stat(path).then((found) => found.isDirectory() ? 'folder' : 'missing', () => 'missing'),
    async warm(paths) {
      if (deps.platform !== 'win32') return
      const firsts = new Map<string, string>()
      for (const path of paths) if (path && !firsts.has(folderRoot(path))) firsts.set(folderRoot(path), path)
      await Promise.all([...firsts.values()].map(async (path) => {
        const root = rootOf(path)
        if (await ask(root, path) === 'not-answering') root.missedLook = true
      }))
    },
    endWarm() {
      for (const root of roots.values()) root.missedLook = false
    },
    again(path) {
      const root = roots.get(folderRoot(path))
      if (root) root.again = true
    },
    canonical: (path) => canonicals.get(path),
  }
}

function after(ms: number): { promise: Promise<void>; cancel(): void } {
  let timer: NodeJS.Timeout | undefined
  // Unref'd: a caller's bound alone never keeps a process from exiting.
  const promise = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms).unref() })
  return { promise, cancel: () => clearTimeout(timer) }
}

/** The core's own: one memory for the whole process. */
export const folders: FolderCheck = createFolderCheck({
  platform: process.platform,
  stat: (path) => stat(path),
  // The core has just read its registry on its data folder's drive, and Windows runs from its own.
  known: () => [folderRoot(env.ADAPTER_DATA_DIR), folderRoot(systemRoot())],
  realpath: (path) => realpathSync(path),
  now: () => performance.now(),
  after,
  log: (line) => console.log(line),
})

export function checkFolder(path: string): Promise<FolderAnswer> {
  return folders.check(path)
}
