import { stat } from 'node:fs/promises'

/**
 * Whether a saved session's working folder is there, asked so that a folder on a computer that does not answer never
 * holds the core (docs/plans/2026-12-02-win-dead-share-design.md).
 *
 * On Windows a call on a share whose computer does not answer takes about 43 s (a Windows 11 VM, Node 24,
 * 2026-12-02). A `statSync` of a saved row's folder held the core's start past the master's 30 s heartbeat bound, and a
 * few starts like that put the core in safe mode. `fs.promises.stat` frees the event loop but holds one of libuv's four
 * pool threads for those 43 s: with six dead computers asked at once, a stat on `C:` waited 43.6 s behind them. So on
 * Windows a caller waits one bound, one call runs on a root, and a root that did not answer is not asked again for a
 * while. On macOS and Linux it is today's stat, awaited.
 */
export type FolderAnswer = 'folder' | 'missing' | 'not-answering'

/** A local drive answers in under a millisecond; a computer that does not answer, in about 43 s. */
export const FOLDER_BOUND_MS = 2_000
/** How long a root that did not answer is answered from memory, doubling each time it is asked and still does not. */
export const QUIET_FIRST_MS = 60_000
export const QUIET_MAX_MS = 900_000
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
  /** Monotonic milliseconds. */
  now(): number
  after(ms: number): { promise: Promise<void>; cancel(): void }
  log(line: string): void
}

export interface FolderCheck { check(path: string): Promise<FolderAnswer> }

interface Root {
  share: boolean
  /** The call pending on this root, resolved with whether the root answered: every other check of it waits for it
   *  instead of holding another pool thread on the same computer. */
  call?: Promise<boolean>
  /** A call on it once passed the bound: a network error on it is a computer that does not answer, not a gone folder. */
  slow: boolean
  /** Logged as not answering, and not answered since. */
  down: boolean
  quietUntil: number
  quietMs: number
}

/** Calls none of its deps before the first check. */
export function createFolderCheck(deps: FolderCheckDeps): FolderCheck {
  const roots = new Map<string, Root>()

  const quiet = (root: Root): void => {
    if (deps.now() < root.quietUntil) return
    root.quietMs = root.quietMs ? Math.min(2 * root.quietMs, QUIET_MAX_MS) : QUIET_FIRST_MS
    root.quietUntil = deps.now() + root.quietMs
    if (!root.down) deps.log('[folders] a folder root does not answer')
    root.down = true
  }
  const clear = (root: Root): void => {
    root.quietUntil = 0
    root.quietMs = 0
    if (root.down) deps.log('[folders] a folder root answers again')
    root.down = false
  }

  /** [promise]'s value, or undefined when it has not settled by [deadline]. */
  async function within<T>(promise: Promise<T>, deadline: number): Promise<T | undefined> {
    const bound = deps.after(deadline - deps.now())
    try { return await Promise.race([promise, bound.promise.then(() => undefined)]) } finally { bound.cancel() }
  }

  /** This check's own stat, the root's one call until it settles. Past the bound it goes on until Windows ends it,
   *  and what it then says is what the root is known by. */
  async function call(root: Root, path: string, deadline: number): Promise<FolderAnswer> {
    let late = false
    const answer = deps.stat(path).then(
      (found) => found.isDirectory() ? 'folder' as const : 'missing' as const,
      (error: unknown) => NETWORK_ERRORS.has((error as NodeJS.ErrnoException | null)?.code ?? '') ? 'network' as const : 'missing' as const,
    ).then((kind): FolderAnswer => {
      root.call = undefined
      if (kind === 'network' && (root.share || root.slow)) {
        if (!late) quiet(root)
        return 'not-answering'
      }
      // On a drive that never passed the bound it is a folder that is not there, as every error was before: a folder
      // that answers keeps today's answer.
      if (kind === 'network') return 'missing'
      clear(root)
      return kind
    })
    const answered = answer.then((found) => found !== 'not-answering')
    root.call = answered
    const found = await within(answer, deadline)
    if (found !== undefined) return found
    late = true
    root.slow = true
    quiet(root)
    return 'not-answering'
  }

  async function onWindows(path: string): Promise<FolderAnswer> {
    const name = folderRoot(path)
    let root = roots.get(name)
    if (!root) roots.set(name, root = { share: SHARE.test(name), slow: false, down: false, quietUntil: 0, quietMs: 0 })
    const deadline = deps.now() + FOLDER_BOUND_MS
    for (;;) {
      if (deps.now() < root.quietUntil) return 'not-answering'
      if (!root.call) return call(root, path, deadline)
      const answered = await within(root.call, deadline)
      if (answered === undefined) {
        quiet(root)
        return 'not-answering'
      }
      if (!answered) return 'not-answering'
    }
  }

  return {
    check: (path) => deps.platform === 'win32'
      ? onWindows(path)
      : deps.stat(path).then((found) => found.isDirectory() ? 'folder' : 'missing', () => 'missing'),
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
  now: () => performance.now(),
  after,
  log: (line) => console.log(line),
})

export function checkFolder(path: string): Promise<FolderAnswer> {
  return folders.check(path)
}
