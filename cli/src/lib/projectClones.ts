/**
 * The clones a machine runs (#5664, docs/plans/2026-12-18-clone-pane-design.md): in the workspaces service, one per
 * destination, in bounded numbers, followed by the apps' panes (`project_clone_watch`) and stopped from them
 * (`project_clone_cancel`). A large repository's clone took minutes behind a dialog that could not close; it now runs here
 * while its pane shows it, and the create waiting on it (core/agents/launches.ts) goes on when it ends.
 *
 * Keyed by destination (the projects folder and the repository's name), never by the create: two starts of the same
 * repository share one clone, and the core passes nothing new. Only this registry admits, joins, cancels and ends a
 * clone, each in one turn of the event loop, in one process.
 */
import type { CloneNumbers, ClonePhase } from './cloneProgress.js'
import { secondsLeft } from './cloneProgress.js'
import { RepositoryAccessError, RepositoryHostKeyError } from './gitProjectFolder.js'
import { errorKind } from './log.js'
import type { ProductUsageMetric } from './productUsageContract.js'
import { ProjectFolderError } from './projectFolder.js'

/** Clones at once on one machine. They share one connection, so a fourth only splits it, and each runs git's index-pack
 *  on every core with hundreds of MB for a large pack: three keep a laptop usable. */
export const CLONES_RUNNING = 3
/** Clones waiting their turn; past them a start is refused in words. */
export const CLONES_WAITING = 16
/** How long a watch is held with nothing new: under the 30 s the core gives a service's answer (core/api.ts). */
export const WATCH_HOLD_MS = 20_000
/** Watches held at once for one connection: a window holds one per clone pane. */
export const WATCHES_PER_CONNECTION = 16
/** How long an ended clone is still shown to its watchers, so a pane that was away hears how it ended. */
export const ENDED_KEPT_MS = 60_000
/** How long a Cancel waits for git to close after its kill (lib/gitProjectFolder.ts `cloneRun`), and here for its run
 *  to end after that. */
export const CANCEL_CLOSE_MS = 10_000
/** A clone's numbers change at most once a second for its watchers: git redraws its line many times a second. */
const STAMP_GAP_MS = 1000
/** The longest failure detail a watch carries: the create's own words, which a pane may show. */
const DETAIL_MAX = 200

export interface CloneJob {
  destination: string
  /** 'owner/name': what a watch names, never the URL. */
  repository: string
  url: string
  /** The computer owner's own start: other ways in, the owner's SSH aliases among them, are tried
   *  (lib/gitProjectFolder.ts `prepareGitFolder`). */
  cloneFallback?: boolean
}
/** One clone as its runner gives it back (lib/gitProjectFolder.ts `cloneRun`). */
export interface CloneRun {
  done: Promise<{ cwd: string; via: 'https' | 'ssh' | 'alias'; alias?: string }>
  /** Kills git with what it started and waits for it to close (bounded); the run's own end removes its staging. */
  stop(): Promise<void>
  /** Whether git was started and has not closed: after a stop, one its kill did not end. */
  gitRunning(): boolean
}
export interface CloneProgressUpdate { phase: ClonePhase; numbers?: CloneNumbers; bytes?: number }
/** What a watch says of a clone (the contract's `Clone`). */
export interface WatchedClone {
  repository: string
  phase: ClonePhase
  ahead?: number
  percent?: number
  bytes?: number
  secondsLeft?: number
  failure?: { code: string; detail: string }
}
export type WatchAnswer = { revision: number; clone: WatchedClone | null } | { error: 'TOO_MANY_WATCHES' }

type Outcome = { cwd: string; alias?: string }
interface Entry {
  job: CloneJob
  phase: ClonePhase
  revision: number
  stampedAt: number
  stampTimer?: ReturnType<typeof setTimeout>
  dropTimer?: ReturnType<typeof setTimeout>
  percent?: number
  bytes?: number
  secondsLeft?: number
  failure?: { code: string; detail: string }
  run?: CloneRun
  runStartedAt?: number
  cancelling: boolean
  ended: boolean
  result: Promise<Outcome>
  resolve(outcome: Outcome): void
  reject(error: Error): void
  /** Settles when the clone has ended, however. */
  over: Promise<void>
  finished(): void
}
interface Watcher { destination: string; connection: string; answer(): void }

const isEnd = (phase: ClonePhase): boolean => phase === 'done' || phase === 'failed' || phase === 'cancelled'

/** A failure's kind, as its counter names it. */
function failureKind(error: unknown): string {
  if (error instanceof RepositoryAccessError) return 'access'
  if (error instanceof RepositoryHostKeyError) return 'host_key'
  const code = error instanceof ProjectFolderError ? error.code : ''
  return ({ CLONE_UNREACHABLE: 'unreachable', CLONE_TIMEOUT: 'stalled', GIT_UNAVAILABLE: 'git_missing', PROJECT_EXISTS: 'exists',
    CLONE_DISK_FULL: 'disk_full', CLONE_BUSY: 'busy' } as Record<string, string>)[code] ?? 'other'
}

function took(ms: number): { bucket: string; words: string } {
  const minutes = ms / 60_000
  return {
    bucket: minutes < 1 ? 'under_1m' : minutes < 5 ? '1m_to_5m' : minutes < 15 ? '5m_to_15m' : 'over_15m',
    words: minutes < 1 ? `${Math.round(ms / 1000)}s` : `${Math.round(minutes)}m`,
  }
}

const cancelledError = () => new ProjectFolderError('CLONE_CANCELLED', 'The clone was cancelled.')
/** A Cancel whose kill did not end git, which may go on downloading: never told as cancelled, or its tile closes without a
 *  word. The apps show these words as they are, under the code they know. */
const gitRunningError = () => new ProjectFolderError('CLONE_FAILED', 'Could not stop git on the selected machine. It may still be running.')
/** A clone the service's stop ended: not the person's Cancel, which closes its pane, but a failure to retry (#5664 review
 *  M1). The core reads this code as its own "did not answer" (core/workspacesLink.ts). */
const restartedError = () => new ProjectFolderError('SERVICE_UNAVAILABLE', 'Harness restarted while cloning. Retry.')

export function createProjectClones(deps: {
  run: (job: CloneJob, progress: (update: CloneProgressUpdate) => void) => CloneRun
  count?: (metric: ProductUsageMetric) => void
  log?: (line: string) => void
  now?: () => number
  /** Startup cleanup (lib/cloneStaging.ts): nothing is admitted before it settles, or it would remove a new staging. */
  ready?: Promise<void>
}) {
  const now = deps.now ?? Date.now
  const count = (metric: string) => deps.count?.(metric as ProductUsageMetric)
  const log = deps.log ?? ((line: string) => console.info(line))
  const clones = new Map<string, Entry>()
  const queue: Entry[] = []
  const watchers = new Set<Watcher>()
  let running = 0
  let counter = 0
  let requests = 0
  let stopped = false
  // A cleanup that failed has done what it could: clones are admitted after it either way.
  const ready = deps.ready?.catch(() => {})

  const view = (entry: Entry | undefined): { revision: number; clone: WatchedClone | null } => {
    if (!entry) return { revision: 0, clone: null }
    const { phase } = entry
    const clone: WatchedClone = { repository: entry.job.repository, phase }
    if (phase === 'waiting') clone.ahead = Math.max(0, queue.indexOf(entry))
    if ((phase === 'receiving' || phase === 'resolving') && entry.percent !== undefined) clone.percent = entry.percent
    if ((phase === 'receiving' || phase === 'resolving' || phase === 'checking_out') && entry.bytes !== undefined) clone.bytes = entry.bytes
    if (phase === 'receiving' && entry.secondsLeft !== undefined) clone.secondsLeft = entry.secondsLeft
    if (phase === 'failed' && entry.failure) clone.failure = entry.failure
    return { revision: entry.revision, clone }
  }

  /** The watchers of [destination] hear what is there now. */
  const tell = (destination: string): void => {
    for (const watcher of [...watchers]) if (watcher.destination === destination) watcher.answer()
  }

  /** [entry] changed: a new revision for its watchers, at once for an end, else at most once a second. */
  const stamp = (entry: Entry, atOnce = false): void => {
    const wait = entry.stampedAt + STAMP_GAP_MS - now()
    if (!atOnce && wait > 0) {
      entry.stampTimer ??= setTimeout(() => { entry.stampTimer = undefined; stamp(entry) }, wait)
      return
    }
    if (entry.stampTimer) { clearTimeout(entry.stampTimer); entry.stampTimer = undefined }
    entry.revision = ++counter
    entry.stampedAt = now()
    if (clones.get(entry.job.destination) === entry) tell(entry.job.destination)
  }

  const progress = (entry: Entry, update: CloneProgressUpdate): void => {
    if (entry.ended || isEnd(update.phase) || update.phase === 'waiting') return
    entry.phase = update.phase
    const numbers = update.numbers
    if (numbers) {
      entry.percent = numbers.percent
      if (numbers.bytes !== undefined) entry.bytes = numbers.bytes
      entry.secondsLeft = numbers.phase === 'receiving' && numbers.bytes !== undefined && numbers.bytesPerSecond !== undefined
        ? secondsLeft(numbers.bytes, numbers.percent, numbers.bytesPerSecond) : undefined
    }
    if (update.bytes !== undefined) entry.bytes = update.bytes
    stamp(entry)
  }

  const end = (entry: Entry, outcome: { ok: { cwd: string; via: 'https' | 'ssh' | 'alias'; alias?: string } } | { error: unknown }): void => {
    if (entry.ended) return
    entry.ended = true
    if (entry.run) running--
    const queued = queue.indexOf(entry)
    if (queued >= 0) queue.splice(queued, 1)
    if ('ok' in outcome) {
      entry.phase = 'done'
      const duration = took(now() - (entry.runStartedAt ?? now()))
      count('clone_ok'); count(`clone_ok_${duration.bucket}`); count(`clone_via_${outcome.ok.via}`)
      log(`[project] clone ok over ${outcome.ok.via === 'alias' ? 'ssh alias' : outcome.ok.via} in ${duration.words}`)
      entry.resolve({ cwd: outcome.ok.cwd, ...(outcome.ok.alias ? { alias: outcome.ok.alias } : {}) })
    } else if (entry.cancelling && !stopped && !entry.run?.gitRunning()) {
      entry.phase = 'cancelled'
      count('clone_cancelled')
      log('[project] clone cancelled')
      entry.reject(cancelledError())
    } else {
      const error = stopped ? restartedError() : entry.cancelling ? gitRunningError() : outcome.error instanceof ProjectFolderError ? outcome.error
        : new ProjectFolderError('CLONE_FAILED', 'Could not clone the repository. Check the URL and connection, then retry.')
      entry.phase = 'failed'
      entry.failure = { code: error.code, detail: error.message.slice(0, DETAIL_MAX) }
      count('clone_failed'); count(`clone_failed_${failureKind(error)}`)
      log(`[project] clone failed: ${errorKind(error)}`)
      entry.reject(error)
    }
    stamp(entry, true)
    entry.finished()
    // Kept for its watchers a while, then gone: an idle registry holds nothing and no timer.
    entry.dropTimer = setTimeout(() => {
      if (clones.get(entry.job.destination) !== entry) return
      clones.delete(entry.job.destination)
      tell(entry.job.destination)
    }, ENDED_KEPT_MS)
    if (queued >= 0) for (const waiting of queue.slice(queued)) stamp(waiting)
    startWaiting()
  }

  const start = (entry: Entry): void => {
    running++
    entry.phase = 'connecting'
    entry.runStartedAt = now()
    stamp(entry)
    try {
      entry.run = deps.run(entry.job, update => progress(entry, update))
    } catch (error) {
      entry.run = { done: Promise.reject(error), stop: async () => {}, gitRunning: () => false }
    }
    entry.run.done.then(ok => end(entry, { ok }), (error: unknown) => end(entry, { error }))
  }

  const startWaiting = (): void => {
    while (running < CLONES_RUNNING && queue.length) {
      const next = queue.shift()!
      start(next)
      for (const waiting of queue) stamp(waiting)
    }
  }

  const admit = (job: CloneJob): Promise<Outcome> => {
    const current = clones.get(job.destination)
    if (current && !current.ended) {
      // One repository however it was spelled: the destination is its name, and owner/name says which (GitHub's names
      // are case-insensitive). An alias was checked to be GitHub's before this (lib/gitProjectFolder.ts).
      if (current.job.repository.toLowerCase() !== job.repository.toLowerCase()) {
        return Promise.reject(new ProjectFolderError('PROJECT_EXISTS', `“${job.repository.split('/')[1]}” is being cloned from another repository. Select another folder.`))
      }
      count('clone_joined')
      return current.result
    }
    if (running >= CLONES_RUNNING && queue.length >= CLONES_WAITING) {
      const error = new ProjectFolderError('CLONE_BUSY',
        `${CLONES_RUNNING + CLONES_WAITING} repositories are cloning on this computer. Retry when one ends.`)
      count('clone_failed'); count('clone_failed_busy')
      log(`[project] clone failed: ${errorKind(error)}`)
      return Promise.reject(error)
    }
    count('clone_started')
    if (current?.dropTimer) clearTimeout(current.dropTimer)
    let resolve!: (outcome: Outcome) => void, reject!: (error: Error) => void, finished!: () => void
    const result = new Promise<Outcome>((ok, no) => { resolve = ok; reject = no })
    // A waiter may come and go; the clone's own end is never an unhandled rejection.
    result.catch(() => {})
    const entry: Entry = { job, phase: 'waiting', revision: 0, stampedAt: 0, cancelling: false, ended: false, result, resolve, reject,
      over: new Promise(done => { finished = done }), finished }
    clones.set(job.destination, entry)
    if (running < CLONES_RUNNING) start(entry)
    else {
      queue.push(entry)
      count('clone_waited')
      stamp(entry)
    }
    return result
  }

  /** Stops what clones into [destination]: a waiting clone leaves its line, a running one's git is killed. Every create
   *  waiting on it is answered CLONE_CANCELLED. False when nothing was cloning there, the clone ended first (its folder
   *  then in place), or git did not stop (the clone then failed, in words: [gitRunningError]). */
  async function cancel(destination: string): Promise<{ cancelled: boolean }> {
    const entry = clones.get(destination)
    if (!entry || entry.ended || entry.cancelling) return { cancelled: false }
    entry.cancelling = true
    if (!entry.run) {
      end(entry, { error: cancelledError() })
      return { cancelled: true }
    }
    await entry.run.stop().catch(() => {})
    // The run ends with its kill, or with its folder moved in place when the move was already under way. One that
    // does neither (its git still running, or its staging slow to go) is ended here, so a Cancel always answers.
    let late: ReturnType<typeof setTimeout> | undefined
    await Promise.race([entry.over, new Promise<void>(done => { late = setTimeout(done, CANCEL_CLOSE_MS) })])
    clearTimeout(late)
    end(entry, { error: cancelledError() })
    return { cancelled: entry.phase === 'cancelled' }
  }

  return {
    /** The folder [job] clones into, once its clone ends: this start's clone, or the one already running there. */
    async prepare(job: CloneJob): Promise<Outcome> {
      await ready
      if (stopped) throw restartedError()
      return admit(job)
    },

    /** What is cloning into [destination]: at once when [after] is not its revision, else when that changes, else after
     *  [WATCH_HOLD_MS] as it is. A held watch ends with its connection ([closed]). */
    watch(destination: string, after: number | undefined, asker: { connection?: string }, closed?: AbortSignal): Promise<WatchAnswer> {
      const now = view(clones.get(destination))
      if (after === undefined || after !== now.revision || closed?.aborted || stopped) return Promise.resolve(now)
      // A request with no connection is its own (core/api.ts): it shares no count with another.
      const connection = asker.connection ?? `request ${++requests}`
      let held = 0
      for (const watcher of watchers) if (watcher.connection === connection) held++
      if (held >= WATCHES_PER_CONNECTION) return Promise.resolve({ error: 'TOO_MANY_WATCHES' })
      return new Promise(resolve => {
        const watcher: Watcher = { destination, connection, answer: () => {
          watchers.delete(watcher)
          clearTimeout(timer)
          closed?.removeEventListener('abort', watcher.answer)
          resolve(view(clones.get(destination)))
        } }
        const timer = setTimeout(watcher.answer, WATCH_HOLD_MS)
        watchers.add(watcher)
        closed?.addEventListener('abort', watcher.answer, { once: true })
      })
    },

    cancel,

    /** The service stopping: every clone stopped and failed SERVICE_UNAVAILABLE, every watch answered. */
    async stop(): Promise<void> {
      stopped = true
      await Promise.all([...clones.keys()].map(cancel))
      for (const entry of clones.values()) { if (entry.dropTimer) clearTimeout(entry.dropTimer); if (entry.stampTimer) clearTimeout(entry.stampTimer) }
      clones.clear()
      for (const watcher of [...watchers]) watcher.answer()
    },
  }
}

export type ProjectClones = ReturnType<typeof createProjectClones>
