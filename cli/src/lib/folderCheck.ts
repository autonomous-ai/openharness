import { realpath } from 'node:fs'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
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
/** The cwd repair's answer: `gone` is a `missing` whose stat failed with ENOENT, the one proof a folder is not there
 *  (lib/cwdRepair.ts moves a row on nothing else). Every other caller is answered `missing` for it, as before. */
export type FolderFinding = FolderAnswer | 'gone'

/** A local drive answers in under a millisecond; a computer that does not answer, in about 43 s. */
export const FOLDER_BOUND_MS = 2_000
/** How long a root that did not answer is answered from memory, doubling each time it is asked and still does not. */
export const QUIET_FIRST_MS = 60_000
export const QUIET_MAX_MS = 900_000
/** Pending calls on roots not known to answer, and calls past their bound: each may hold a pool thread for 43 s, and
 *  libuv has four, so the core's own file work (transcripts, the registry, a stat on `C:`) keeps two. */
export const SLOTS = 2
/** The memory's bounds: a computer has a few drives and shares, and the core a few hundred saved folders (each kept
 *  apart on a root known() names). */
export const ROOTS_KEPT = 256
export const CANONICAL_KEPT = 1024
/** What Windows answers for a computer that does not answer: its second call on a dead host fails in 3 ms with
 *  `UNKNOWN`, from its own memory of the failure, and that is still a computer that does not answer. */
export const NETWORK_ERRORS: ReadonlySet<string> = new Set(['UNKNOWN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'ECONNRESET'])

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | null)?.code ?? ''
/** A stat that failed and is no computer that does not answer: ENOENT is gone, any other error missing, as before. */
const gone = (error: unknown): 'gone' | 'missing' => codeOf(error) === 'ENOENT' ? 'gone' : 'missing'
/** Every caller but the cwd repair: a folder that is gone is `missing`, as every error was before. */
const plain = (found: FolderFinding): FolderAnswer => found === 'gone' ? 'missing' : found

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
  /** The real path of a folder, taken on Windows in the background once it answered `folder`, as a call on its root (one
   *  a root, bounded and in the slots as a stat): on a share it is a network round trip per path component. */
  realpath(path: string): Promise<string>
  /** Monotonic milliseconds. */
  now(): number
  after(ms: number): { promise: Promise<void>; cancel(): void }
  log(line: string): void
}

export interface FolderCheck {
  check(path: string): Promise<FolderAnswer>
  /** check, with `gone` told apart from `missing`: the cwd repair's. */
  checkGone(path: string): Promise<FolderFinding>
  /** The start's one look: the first path of each distinct root, all at once. Resolves within one bound; never rejects.
   *  While it runs a check waits for a slot as any. Once it resolved, a root it got no answer from (past the bound, or
   *  no slot) is not-answering, with no call, until endWarm; so is, at once, a root it never saw that known() does not
   *  name, and a check that finds no slot. Windows only. */
  warm(paths: Iterable<string | null | undefined>): Promise<void>
  endWarm(): void
  /** A person's request: [path] asked with a call, bounded as any (one call a root, the two slots), never answered from
   *  memory (its quiet period or the start's look), as its computer may answer again within them. Off Windows, check. */
  again(path: string): Promise<FolderAnswer>
  /** Windows: the real path taken once [path] answered `folder`; undefined until that settles or when never, and always
   *  off Windows. */
  canonical(path: string): string | undefined
  /** Whether a synchronous call may take [path]'s real path now, from memory and with no call: on Windows once it
   *  answered `folder`, its real path is kept and its root has not stopped answering since; off Windows always, where a
   *  call on a share that does not answer fails fast. */
  answered(path: string): boolean
}

interface Call {
  /** The folder it answers; none for a real path, after which a check waiting on it makes its own call. */
  path?: string
  /** What it answered, for the checks waiting on it. */
  answer: Promise<FolderFinding>
  /** When it began; undefined while it waits for a slot. */
  started?: number
}

/** A root, or a folder on a root known() names. */
interface Root {
  share: boolean
  /** The drive known() names, for a folder on it: the drive the core runs from. Its memory is per folder (one folder
   *  under `C:` that is a link to a share whose computer does not answer quiets that folder, not the drive); whether
   *  its calls take a slot is the drive's (`slowDrives`). */
  drive: string | undefined
  /** Its calls take no slot: its last call settled within its bound with an answer that is not a network error. Not
   *  read for a folder on a drive known() names. */
  known: boolean
  /** The call pending on it: every other check of it waits for it instead of holding another pool thread on the same
   *  computer. */
  call?: Call
  /** A call on it passed its bound and it has not answered since: a network error on it is a computer that does not
   *  answer, not a gone folder. */
  slow: boolean
  /** Logged as not answering, and not answered within the bound since. */
  down: boolean
  quietUntil: number
  quietMs: number
  /** The start's look got no answer from it: the restore pass asks it no more. */
  missedLook: boolean
}

/** Calls none of its deps before the first check. */
export function createFolderCheck(deps: FolderCheckDeps): FolderCheck {
  const roots = new Map<string, Root>()
  const canonicals = new Map<string, string>()
  let known: ReadonlySet<string> | undefined
  /** Below zero while calls past their bound that took no slot still hold their pool threads. */
  let free = SLOTS
  /** In the order they began to wait. */
  const waiting = new Set<() => void>()
  /** Drives known() names with a call on one of their folders past its bound, and none answered within it since: each
   *  folder there is a root of its own, so each link under `C:` to a computer that does not answer would hold a pool
   *  thread. Until then their calls take a slot, as on a root not known to answer. */
  const slowDrives = new Set<string>()
  /** The roots of the start's look and those known() names, from when the look resolved to endWarm. */
  let looked: ReadonlySet<string> | undefined

  const knownRoots = (): ReadonlySet<string> => known ??= new Set(deps.known())

  const keyOf = (path: string): string => {
    const name = folderRoot(path)
    return knownRoots().has(name) ? path : name
  }

  const rootOf = (path: string): Root => {
    const key = keyOf(path)
    let root = roots.get(key)
    if (root) return root
    // The oldest idle ones not remembered as not answering leave first, until the memory is back to its bound (it grows
    // past it while every root kept has a call pending): each folder on a known drive is a root of its own, and a
    // computer that does not answer, once forgotten, is asked again at every held pass.
    while (roots.size >= ROOTS_KEPT) {
      let leaves: string | undefined
      for (const [old, kept] of roots) {
        if (kept.call) continue
        leaves ??= old
        if (!kept.quietMs && !kept.down && !kept.missedLook) { leaves = old; break }
      }
      if (leaves === undefined) break
      roots.delete(leaves)
    }
    const name = folderRoot(path)
    const drive = knownRoots().has(name) ? name : undefined
    roots.set(key, root = { share: SHARE.test(name), drive, known: false, slow: false, down: false, quietUntil: 0, quietMs: 0, missedLook: false })
    return root
  }

  /** [since]: when the check that missed began. A miss counts once: a quiet period begun since (the call it waited on
   *  missed, or another check waiting on that call did) is this miss; one begun before it doubles, as a person's
   *  request asks within the period and a held pass once it ended. */
  const quiet = (root: Root, since: number): void => {
    if (root.quietUntil - root.quietMs > since) return
    root.quietMs = root.quietMs ? Math.min(2 * root.quietMs, QUIET_MAX_MS) : QUIET_FIRST_MS
    root.quietUntil = deps.now() + root.quietMs
    if (!root.down) deps.log('[folders] a folder root does not answer')
    root.down = true
  }
  /** It answered; [inBound]: within its call's own bound. */
  const clear = (root: Root, inBound: boolean): void => {
    root.quietUntil = 0
    root.quietMs = 0
    root.missedLook = false
    root.slow = false
    // One that answers only past the bound misses it again at its next call: it is not said to answer until it does.
    if (!inBound) return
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
  /** Given back when the call settles, not at the bound: until Windows ends the call it holds its pool thread. */
  const release = (): void => {
    free++
    // A call past its bound took a slot without waiting for one: handed over only once one is free.
    if (free <= 0) return
    const [next] = waiting
    if (!next) return
    waiting.delete(next)
    free--
    next()
  }

  const store = (path: string, real: string): void => {
    // Moved to the end: the one that leaves is the one that answered least recently.
    canonicals.delete(path)
    canonicals.set(path, real)
    if (canonicals.size > CANONICAL_KEPT) canonicals.delete(canonicals.keys().next().value!)
  }
  /** [root]'s call has just settled with [path] a folder. */
  const keep = (root: Root, path: string): void => {
    // Taken once: a folder that answers is checked again and again, and each realpath is a round trip on a share.
    const real = canonicals.get(path)
    if (real !== undefined) return store(path, real)
    // Its root's next call, bounded as a stat: on a computer that stops answering right after its folder answered, a
    // realpath holds a pool thread for 43 s. Its root just answered within its bound, so it takes a slot only once it
    // misses its own. Not readable now: nothing is kept, and its next answer tries again.
    void call(root, path, deps.now(), false, 'realpath')
  }

  /** This check's own stat, or a folder's realpath, the root's one call until it settles. Past its bound it goes on
   *  until Windows ends it, and what it then says is what the root is known by. [since]: when its check began, a bound
   *  before its deadline. [wait]: for a slot, within that deadline. */
  async function call(root: Root, path: string, since: number, wait: boolean, take: 'stat' | 'realpath'): Promise<FolderFinding> {
    const deadline = since + FOLDER_BOUND_MS
    let answered!: (found: FolderFinding) => void
    const pending: Call = { path: take === 'stat' ? path : undefined, answer: new Promise((resolve) => { answered = resolve }) }
    root.call = pending
    let slotted = root.drive === undefined ? !root.known : slowDrives.has(root.drive)
    if (slotted) {
      if (free > 0) free--
      else if (!wait || !await freed(deadline)) {
        // Not asked: nothing was learnt of the root, so nothing is remembered.
        root.call = undefined
        answered('not-answering')
        return 'not-answering'
      }
    }
    const started = pending.started = deps.now()
    let late = false
    const taken = take === 'stat'
      ? deps.stat(path).then((found) => found.isDirectory() ? 'folder' as const : 'missing' as const)
      : deps.realpath(path).then((real) => { store(path, real); return 'folder' as const })
    const answer = taken.catch(
      (error: unknown) => NETWORK_ERRORS.has(codeOf(error)) ? 'network' as const : gone(error),
    ).then((kind): FolderFinding => {
      root.call = undefined
      if (slotted) release()
      // A network error is no answer, however fast: Windows' memory of a failure lapses, and its next call may take 43 s.
      const inBound = !late && kind !== 'network'
      if (root.drive === undefined) root.known = inBound
      else if (inBound) slowDrives.delete(root.drive)
      if (kind === 'network' && (root.share || root.slow)) {
        if (!late) quiet(root, since)
        return 'not-answering'
      }
      // On a drive with no call past its bound since it last answered it is a folder that is not there, as every error
      // was before: a folder that answers keeps today's answer.
      if (kind === 'network') return 'missing'
      clear(root, !late)
      if (kind === 'folder' && !late && take === 'stat') keep(root, path)
      return kind
    })
    void answer.then(answered)
    // The root is judged on the call's own bound, from its start: one that began late in its caller's bound
    // (after a slot, or behind another call) and answers in time is a root that answers.
    void within(answer, started + FOLDER_BOUND_MS).then((found) => {
      if (found !== undefined) return
      late = true
      root.slow = true
      if (root.drive !== undefined) slowDrives.add(root.drive)
      quiet(root, since)
      // Until Windows ends it, it holds a pool thread as a call on a root not known to answer does.
      if (!slotted) {
        slotted = true
        free--
      }
    })
    return await within(answer, deadline) ?? 'not-answering'
  }

  async function onWindows(root: Root, path: string, fresh: boolean, wait: boolean): Promise<FolderFinding> {
    const since = deps.now()
    const deadline = since + FOLDER_BOUND_MS
    for (;;) {
      if (!fresh && (root.missedLook || deps.now() < root.quietUntil)) return 'not-answering'
      const pending = root.call
      if (!pending) return call(root, path, since, wait, 'stat')
      const found = await within(pending.answer, deadline)
      if (found === undefined) {
        // A call is judged on its own bound: a check waiting on it counts a miss only once the call has run it.
        if (pending.started !== undefined && deps.now() - pending.started >= FOLDER_BOUND_MS) quiet(root, since)
        return 'not-answering'
      }
      // The same folder's answer is this check's own; any other answer means the root answers, and its own stat follows.
      if (found === 'not-answering' || pending.path === path) return found
    }
  }

  /** [fresh]: a person's request. A check waits for a slot, but not from when the start's look resolved to endWarm: the
   *  start asks its rows one after another, and each would wait a bound. One on a root the look never saw, or that
   *  finds no slot, is answered as the look would be, at once, with nothing kept. */
  const ask = (path: string, fresh: boolean): Promise<FolderFinding> => {
    if (deps.platform !== 'win32') return deps.stat(path).then((found) => found.isDirectory() ? 'folder' : 'missing', gone)
    if (!fresh && looked && !looked.has(folderRoot(path))) return Promise.resolve('not-answering')
    return onWindows(rootOf(path), path, fresh, !looked)
  }

  return {
    check: (path) => ask(path, false).then(plain),
    checkGone: (path) => ask(path, false),
    async warm(paths) {
      if (deps.platform !== 'win32') return
      const firsts = new Map<string, string>()
      for (const path of paths) if (path && !firsts.has(folderRoot(path))) firsts.set(folderRoot(path), path)
      await Promise.all([...firsts.values()].map(async (path) => {
        const root = rootOf(path)
        if (await onWindows(root, path, false, true) === 'not-answering') root.missedLook = true
      }))
      // Not before: a check begun with the look (the cwd repair's, of a stopped agent's folder) waits for a slot as any.
      looked = new Set([...firsts.keys(), ...knownRoots()])
    },
    endWarm() {
      looked = undefined
      for (const root of roots.values()) root.missedLook = false
    },
    again: (path) => ask(path, true).then(plain),
    canonical: (path) => canonicals.get(path),
    answered: (path) => deps.platform !== 'win32' || (canonicals.has(path) && !roots.get(keyOf(path))?.down),
  }
}

/** The core's bound: [ms] on the real event loop, ended only after the poll that follows it. A loop held past the bound
 *  (the start's synchronous work) runs its timers before it polls, and a stat the pool finished meanwhile would read
 *  as a miss: on the VM each such folder on `C:` was logged as not answering and its row held (2026-12-02). */
export function after(ms: number): { promise: Promise<void>; cancel(): void } {
  let timer: NodeJS.Timeout | undefined
  let polled: NodeJS.Immediate | undefined
  // Unref'd: a caller's bound alone never keeps a process from exiting.
  const promise = new Promise<void>((resolve) => { timer = setTimeout(() => { polled = setImmediate(resolve).unref() }, ms).unref() })
  return { promise, cancel: () => { clearTimeout(timer); clearImmediate(polled) } }
}

/** The core's own: one memory for the whole process. */
export const folders: FolderCheck = createFolderCheck({
  platform: process.platform,
  stat: (path) => stat(path),
  // The core has just read its registry on its data folder's drive, and Windows runs from its own.
  known: () => [folderRoot(env.ADAPTER_DATA_DIR), folderRoot(systemRoot())],
  // Not fs.promises.realpath: its answers differ from realpathSync's, which the off-Windows readers use.
  realpath: promisify(realpath),
  now: () => performance.now(),
  after,
  log: (line) => console.log(line),
})

export function checkFolder(path: string): Promise<FolderAnswer> {
  return folders.check(path)
}

/** A person's request: asked with a call, never from memory (`again`). */
export function checkFolderAgain(path: string): Promise<FolderAnswer> {
  return folders.again(path)
}
