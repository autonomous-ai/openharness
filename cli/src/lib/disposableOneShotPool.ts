import { errorKind } from './log.js'

export type OneShotEngine = 'claude' | 'codex' | 'cursor' | 'opencode' | 'pi' | 'commandcode' | 'kilo'

const ONE_SHOT_ENGINES: readonly OneShotEngine[] = ['claude', 'codex', 'cursor', 'opencode', 'pi', 'commandcode', 'kilo']

export interface DisposableWorker<Options, Result> {
  readonly engine: OneShotEngine
  readonly createdAt: number
  isAlive(): boolean
  run(options: Options): Promise<Result>
  dispose(): void
  onExit(listener: () => void): void
}

export type ActiveEngineCounts = Record<OneShotEngine, number>

export function poolTargetForActiveSessions(active: number): number {
  if (!Number.isFinite(active) || active <= 0) return 0
  return Math.max(1, Math.ceil(active / 3))
}

interface EngineState<Options, Result> {
  active: number
  target: number
  starting: number
  /** Each with its timer, when it was started in a streak of failures and has yet to live MIN_LIFE_MS. */
  ready: Map<DisposableWorker<Options, Result>, NodeJS.Timeout | undefined>
  retryTimer: NodeJS.Timeout | null
  /** Consecutive warm-spawn failures, a worker that exited at once among them. Drives the backoff and silences the log. */
  failures: number
}

/**
 * Warm-spawn retry backoff.
 *
 * A flat one-second retry is fine for a worker that crashed and will come back.
 * It is a disaster for a condition that never changes on its own — a missing or
 * unresolvable binary — because nothing in the loop ever notices it is losing.
 * MEASURED before this existed: one engine whose CLI could not be spawned
 * produced 69,341 log lines in ten hours, one process fork per second, forever.
 */
const RETRY_BASE_MS = 1_000
const RETRY_CAP_MS = 60_000
/** The attempt whose delay first reaches the cap — the last one that logs. */
const CAP_ANNOUNCE_AT = 7
/**
 * A warm worker that exits younger than this failed, like one that could not be spawned: a CLI that does not know a flag
 * starts, and exits each time, so a start proves nothing. Far above the second or two a CLI takes to load and refuse, and
 * far below the minutes that a worker waits. Before this existed each exit was followed by a start 1 s later and a log
 * line, forever: up to 60 of each a minute.
 */
const MIN_LIFE_MS = 10_000

export interface PoolSnapshot {
  enabled: boolean
  connected: boolean
  claude: { active: number; target: number; starting: number; ready: number }
  codex: { active: number; target: number; starting: number; ready: number }
  cursor: { active: number; target: number; starting: number; ready: number }
  opencode: { active: number; target: number; starting: number; ready: number }
  pi: { active: number; target: number; starting: number; ready: number }
  commandcode: { active: number; target: number; starting: number; ready: number }
  kilo: { active: number; target: number; starting: number; ready: number }
}

/** Maintains disposable, pre-spawned workers. A checked-out worker is never returned to the pool. */
export class DisposableOneShotPool<Options, Result> {
  private readonly states: Record<OneShotEngine, EngineState<Options, Result>> = {
    claude: { active: 0, target: 0, starting: 0, ready: new Map(), retryTimer: null, failures: 0 },
    codex: { active: 0, target: 0, starting: 0, ready: new Map(), retryTimer: null, failures: 0 },
    cursor: { active: 0, target: 0, starting: 0, ready: new Map(), retryTimer: null, failures: 0 },
    opencode: { active: 0, target: 0, starting: 0, ready: new Map(), retryTimer: null, failures: 0 },
    pi: { active: 0, target: 0, starting: 0, ready: new Map(), retryTimer: null, failures: 0 },
    commandcode: { active: 0, target: 0, starting: 0, ready: new Map(), retryTimer: null, failures: 0 },
    kilo: { active: 0, target: 0, starting: 0, ready: new Map(), retryTimer: null, failures: 0 },
  }
  private readonly all = new Set<DisposableWorker<Options, Result>>()
  private connected = false
  private enabled = false
  private closed = false
  private generation = 0
  private unwarmTimer: NodeJS.Timeout | null = null
  private sweepTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly factory: (engine: OneShotEngine) => Promise<DisposableWorker<Options, Result>>,
    private readonly graceMs = 5 * 60_000,
    private readonly log: (line: string) => void = (line) => console.log(line),
    /** How long a warm worker may sit unused before it is replaced. A pooled worker is a real
     *  process parked on its stdin: with no ceiling it survives for as long as the adapter does.
     *  One was observed being handed out after 84 minutes, and another idling for 94 — a leak, and
     *  a stale model session for whoever eventually got it. `run()`'s timeout cannot help here; it
     *  only arms once a worker is assigned work. */
    private readonly maxIdleMs = 10 * 60_000,
  ) {}

  setActiveCounts(counts: ActiveEngineCounts): void {
    for (const engine of ONE_SHOT_ENGINES) {
      this.states[engine].active = Math.max(0, Math.floor(counts[engine] || 0))
    }
    this.reconcileAll()
  }

  setDeviceConnected(connected: boolean): void {
    if (this.closed) return
    this.connected = connected
    if (this.unwarmTimer) {
      clearTimeout(this.unwarmTimer)
      this.unwarmTimer = null
    }
    if (connected) {
      this.enabled = true
      this.startSweep()
      this.reconcileAll()
      return
    }
    if (!this.enabled) return
    this.unwarmTimer = setTimeout(() => {
      this.unwarmTimer = null
      if (this.connected || this.closed) return
      this.enabled = false
      this.reconcileAll()
      this.log('[one-shot-pool] device grace expired · unwarmed')
    }, this.graceMs)
  }

  async run(engine: OneShotEngine, options: Options): Promise<Result> {
    const state = this.states[engine]
    let worker: DisposableWorker<Options, Result> | undefined
    for (const candidate of state.ready.keys()) {
      this.unready(state, candidate)
      if (candidate.isAlive() && !this.expired(candidate)) { worker = candidate; break }
      if (candidate.isAlive()) this.log(`[one-shot-pool] ${engine} dropped a stale warm worker · age=${Date.now() - candidate.createdAt}ms`)
      candidate.dispose()
      this.all.delete(candidate)
    }

    const hit = !!worker
    // The direct worker used by a miss is busy, not pool capacity. Refill the ready target now so a
    // concurrent recap can still hit a warm worker instead of waiting for this one to finish.
    this.reconcile(engine)
    const selected = worker ?? await this.createWorker(engine)

    const age = Date.now() - selected.createdAt
    this.log(`[one-shot-pool] ${engine} ${hit ? 'hit' : 'miss'} · workerAge=${age}ms · ready=${state.ready.size}/${state.target}`)
    try {
      const result = await selected.run(options)
      // A cold one's answer ends no streak: a CLI that exits while it waits can still answer when it is asked at once.
      if (hit) state.failures = 0
      return result
    } finally {
      selected.dispose()
      this.all.delete(selected)
      this.reconcile(engine)
    }
  }

  /** Drop idle workers after a runtime config/model change; in-flight work remains isolated. */
  recycleReady(): void {
    this.generation++
    for (const engine of ONE_SHOT_ENGINES) {
      const state = this.states[engine]
      for (const worker of state.ready.keys()) {
        this.unready(state, worker)
        worker.dispose()
      }
    }
    this.reconcileAll()
  }

  shutdown(): void {
    if (this.closed) return
    this.closed = true
    this.enabled = false
    if (this.unwarmTimer) clearTimeout(this.unwarmTimer)
    this.unwarmTimer = null
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = null
    for (const worker of this.all) worker.dispose()
    this.all.clear()
    for (const engine of ONE_SHOT_ENGINES) {
      if (this.states[engine].retryTimer) clearTimeout(this.states[engine].retryTimer)
      this.states[engine].retryTimer = null
      for (const worker of this.states[engine].ready.keys()) this.unready(this.states[engine], worker)
      this.states[engine].target = 0
    }
  }

  snapshot(): PoolSnapshot {
    const item = (engine: OneShotEngine) => {
      const s = this.states[engine]
      return { active: s.active, target: s.target, starting: s.starting, ready: s.ready.size }
    }
    return {
      enabled: this.enabled,
      connected: this.connected,
      claude: item('claude'),
      codex: item('codex'),
      cursor: item('cursor'),
      opencode: item('opencode'),
      pi: item('pi'),
      commandcode: item('commandcode'),
      kilo: item('kilo'),
    }
  }

  private expired(worker: DisposableWorker<Options, Result>): boolean {
    return this.maxIdleMs > 0 && Date.now() - worker.createdAt >= this.maxIdleMs
  }

  /** Retire warm workers that have aged out. Runs on its own timer, because a pool nobody asks for
   *  a recap from is exactly the case where they would otherwise sit forever. */
  private sweepExpired(): void {
    for (const engine of ONE_SHOT_ENGINES) {
      const state = this.states[engine]
      for (const worker of state.ready.keys()) {
        if (!this.expired(worker)) continue
        this.unready(state, worker)
        worker.dispose()
        this.all.delete(worker)
        this.log(`[one-shot-pool] ${engine} retired an idle warm worker · age=${Date.now() - worker.createdAt}ms`)
      }
    }
    this.reconcileAll()
  }

  private startSweep(): void {
    if (this.sweepTimer || this.closed || this.maxIdleMs <= 0) return
    this.sweepTimer = setInterval(() => this.sweepExpired(), Math.max(1_000, Math.floor(this.maxIdleMs / 4)))
    // Never a reason to hold the process open for this.
    this.sweepTimer.unref?.()
  }

  private reconcileAll(): void {
    for (const engine of ONE_SHOT_ENGINES) this.reconcile(engine)
  }

  private reconcile(engine: OneShotEngine): void {
    if (this.closed) return
    const state = this.states[engine]
    const previousTarget = state.target
    state.target = this.enabled ? poolTargetForActiveSessions(state.active) : 0
    if (state.target !== previousTarget) {
      this.log(`[one-shot-pool] ${engine} target ${previousTarget}→${state.target} · active=${state.active}`)
    }

    if (state.target === 0 && state.retryTimer) {
      clearTimeout(state.retryTimer)
      state.retryTimer = null
    }
    // Going idle ends the streak. The next session of this engine deserves a
    // fast first attempt — the thing that was broken may well have been fixed
    // in between, and it is the only moment we get to find out cheaply.
    // Cleared on the way back: a start under way as it went idle can fail after.
    if (previousTarget === 0) state.failures = 0

    while (state.ready.size > state.target) {
      const worker = state.ready.keys().next().value as DisposableWorker<Options, Result> | undefined
      if (!worker) break
      this.unready(state, worker)
      worker.dispose()
      this.all.delete(worker)
    }
    while (!state.retryTimer && state.ready.size + state.starting < state.target) this.spawnPooled(engine)
  }

  private spawnPooled(engine: OneShotEngine): void {
    const state = this.states[engine]
    const generation = this.generation
    state.starting++
    void this.createWorker(engine)
      .then((worker) => {
        state.starting--
        const wanted = !this.closed && this.enabled && state.ready.size < state.target
        if (generation !== this.generation || !wanted || !worker.isAlive()) {
          worker.dispose()
          this.all.delete(worker)
          if (!wanted) return
          if (generation === this.generation) this.exited(engine, worker)
          else this.scheduleRetry(engine)
        } else {
          state.ready.set(worker, state.failures === 0 ? undefined : this.untilItLived(engine, worker))
          if (state.failures === 0) this.logReady(engine)
          this.reconcile(engine)
        }
      })
      .catch((err) => {
        state.starting--
        this.failed(engine, errorKind(err))
      })
  }

  private logReady(engine: OneShotEngine): void {
    const state = this.states[engine]
    this.log(`[one-shot-pool] ${engine} warm ready=${state.ready.size}/${state.target}`)
  }

  private failed(engine: OneShotEngine, kind: string): void {
    const state = this.states[engine]
    state.failures++
    const delay = this.retryDelay(state)
    // Every attempt while the backoff is still growing, then ONCE at the
    // ceiling. A failure that cannot fix itself should say so and go quiet,
    // not narrate the same sentence every second until the log is 9MB.
    if (delay < RETRY_CAP_MS || state.failures === CAP_ANNOUNCE_AT) {
      this.log(
        `[one-shot-pool] ${engine} warm spawn failed (${state.failures}): ${kind}`
        + (delay >= RETRY_CAP_MS ? ` · backing off to ${RETRY_CAP_MS / 1000}s and staying quiet` : ` · retry in ${delay}ms`),
      )
    }
    this.scheduleRetry(engine)
  }

  /** For a worker that was warm, or about to be, and that the pool did not drop. The exit of one that was handed out does
   *  not come here: its ask can have ended it, and the worker that takes its place tells of the CLI. */
  private exited(engine: OneShotEngine, worker: DisposableWorker<Options, Result>): void {
    if (Date.now() - worker.createdAt < MIN_LIFE_MS) return this.failed(engine, 'exited at once')
    this.states[engine].failures = 0
    this.scheduleRetry(engine)
  }

  /** The end of a streak: it is said to be ready only now, so a CLI that exits at once has no such line each time. */
  private untilItLived(engine: OneShotEngine, worker: DisposableWorker<Options, Result>): NodeJS.Timeout {
    const timer = setTimeout(() => {
      if (!worker.isAlive()) return
      this.states[engine].failures = 0
      this.logReady(engine)
    }, MIN_LIFE_MS)
    timer.unref()
    return timer
  }

  /** Whether it was ready. */
  private unready({ ready }: EngineState<Options, Result>, worker: DisposableWorker<Options, Result>): boolean {
    clearTimeout(ready.get(worker))
    return ready.delete(worker)
  }

  private async createWorker(engine: OneShotEngine): Promise<DisposableWorker<Options, Result>> {
    const worker = await this.factory(engine)
    this.all.add(worker)
    worker.onExit(() => {
      this.all.delete(worker)
      if (this.unready(this.states[engine], worker)) this.exited(engine, worker)
    })
    if (this.closed) {
      worker.dispose()
      this.all.delete(worker)
      throw new Error('one-shot pool shut down while worker was starting')
    }
    return worker
  }

  private scheduleRetry(engine: OneShotEngine): void {
    const state = this.states[engine]
    if (this.closed || !this.enabled || state.target === 0 || state.retryTimer) return
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null
      this.reconcile(engine)
    }, this.retryDelay(state))
  }

  /** 1s, 2s, 4s … capped at a minute. Doubling is what makes a permanent failure cost nothing. */
  private retryDelay(state: EngineState<Options, Result>): number {
    const shift = Math.min(Math.max(state.failures - 1, 0), 6)
    return Math.min(RETRY_BASE_MS * 2 ** shift, RETRY_CAP_MS)
  }
}
