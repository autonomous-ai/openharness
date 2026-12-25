import { isDeepStrictEqual } from 'node:util'
import { isTerminalEngine, type AgentEngine } from '../engines/types.js'
import { paneServers } from './paneServers.js'
import type { RegisteredSession } from './registry.js'
import { RegistryPersistenceUnavailable } from './registryPersistence.js'
import { AtomicWriteUnconfirmed } from './secureState.js'
import {
  probeTerminalAgents,
  targetForRuntime,
  type DiscoveredTerminalAgent,
  type TerminalAgentProbe,
} from './terminalAgentDiscovery.js'
import type { TerminalBackend } from './terminalBackend.js'
import { mergeTerminalRuntimes, processAmong, processIdentityKey, sameProcessIdentity, terminalInstanceId, terminalPlacementKey, terminalRouteKey } from './terminalRuntime.js'
import type { TerminalRootObservation, TerminalRuntimeRef } from './terminalTypes.js'
import { errorKind } from './log.js'

const MISS_LIMIT = 2

/** The most a pass waits after activity ([TerminalAgentReconciler.activity]): an engine that starts or stops in a pane
 *  someone types in or watches is seen within it. With none, a pass comes at the backstop `start()` is given. */
export const RECONCILE_ACTIVITY_MS = 5_000

/** Every pane the agent had was first missed when its server had ended (none ran, or another answered): they ended
 *  with the server (a tmux crash, `kill-server`), not because anybody closed one (#5407). */
export const TERMINAL_SERVER_GONE = 'terminal server gone'

/** Why the reconciler retires an agent: fixed words, so the core's discovery lines may print it as it is. */
export type AbsenceReason = `${'engine process' | 'terminal runtime'} absent after ${number} confirmed scans` | typeof TERMINAL_SERVER_GONE
  | 'awaited engine ended'

/**
 * How long one reconcile pass may take before the core stops waiting on it.
 *
 * A pass asks tmux and ps (the probe), then applies what they said inside a registry transaction.
 * Nothing bounded the whole: a probe that never answered, or an apply stuck on an engine's files,
 * held the pass forever, and with it every hook waiting for a pass to bind its agent, every later
 * pass (they are serial), and every registry save (a transaction holds them back). Past this, a probe
 * that has not answered is given up — nothing is applied, every agent kept as it is, and the next pass
 * probes again — whoever waits for the pass goes on without it, and the registry stops holding saves
 * back for it. A pass that is merely slow still finishes, and passes stay one at a time.
 */
export const RECONCILE_PASS_DEADLINE_MS = 30_000

const GIVEN_UP = Symbol('given up')
/** [work]'s value, or GIVEN_UP once [ms] have passed without it. A rejection after that is dropped. */
function withinDeadline<T>(work: Promise<T>, ms: number): Promise<T | typeof GIVEN_UP> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<typeof GIVEN_UP>((resolve) => {
    timer = setTimeout(() => resolve(GIVEN_UP), ms)
    timer.unref?.()
  })
  return Promise.race([work, deadline]).then((value) => {
    if (value === GIVEN_UP) work.catch(() => {})
    return value
  }).finally(() => clearTimeout(timer))
}

/** What a callback may answer of a pass: `soon` has the next pass come within [RECONCILE_ACTIVITY_MS], not at the
 *  backstop (a session repair still sweeping, a pane that waits on its own screen). */
export type PassAnswer = 'soon' | void

export interface TerminalAgentReconcilerDeps {
  current: () => RegisteredSession[]
  backends: readonly TerminalBackend[]
  backendOrder: readonly string[]
  onDiscovered: (agent: DiscoveredTerminalAgent) => PassAnswer | Promise<PassAnswer>
  onObserved: (agent: DiscoveredTerminalAgent, current: RegisteredSession) => PassAnswer | Promise<PassAnswer>
  /**
   * Asked instead of [onObserved] when the observation is the one last applied to the row and the row still records it
   * (`rowRecords`): true when nothing is due for it, and the pass leaves it at that; false has [onObserved] apply it.
   */
  onUnchanged?: (agent: DiscoveredTerminalAgent, current: RegisteredSession) => boolean | Promise<boolean>
  onDormant: (current: RegisteredSession, reason: AbsenceReason) => void | Promise<void>
  onRemoved: (current: RegisteredSession, reason: AbsenceReason) => PassAnswer | Promise<PassAnswer>
  onTerminalAvailability?: (current: RegisteredSession, available: boolean) => void | Promise<void>
  onReconciled?: (agents: readonly DiscoveredTerminalAgent[]) => void
  onProbeStatus?: (status: { ready: true; error: string | null }) => void
  transaction?: <T>(apply: () => T | Promise<T>) => Promise<T>
  /** Asked once a pass, inside the transaction that applies it: saves with it what a write that failed left unsaved. */
  saveUnsaved?: () => void
  probe?: (hints: ReadonlyMap<string, AgentEngine>) => Promise<TerminalAgentProbe>
  daemonPid?: number
  /** Hooks may arrive while reboot restoration is still allocating panes. Keep their hints,
   * but do not scan or retire any saved owners until start() opens discovery. */
  deferUntilStart?: boolean
  /** [RECONCILE_PASS_DEADLINE_MS], shorter in tests. */
  passDeadlineMs?: number
  /** True while something steps once a pass (a pty host drain): the next pass then comes within
   *  [RECONCILE_ACTIVITY_MS], not at the backstop. */
  busy?: () => boolean
  /**
   * Told once a pass that looked, after it applied: each listed pane's title by route ([titles], none for a pane without
   * one), and [changed], the listed panes whose title, or whose row (its agent or its session), is not what the last
   * telling said. A title is worth working out again only there. One that throws is told the same panes changed again.
   */
  onTitles?: (titles: ReadonlyMap<string, string>, changed: ReadonlySet<string>) => void | Promise<void>
  /**
   * Hosts whose panes' titles a pass reads and tells with its own, but whose panes it never discovers: a Windows guest's
   * own host, which the coordinator routes (lib/windows/guestHostBackend.ts). One that cannot answer tells none.
   */
  titleHosts?: () => readonly TerminalBackend[]
}

/**
 * Every field of an observation, as one string: two looks that saw the same thing give the same key. Keys are sorted, so
 * the order a probe filled them in says nothing; the runtimes come sorted by placement (`mergeTerminalRuntimes`).
 */
function observationKey(observed: DiscoveredTerminalAgent): string {
  return JSON.stringify(observed, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) // an object's keys are never equal
    : value)
}

/**
 * Whether the row records what the observation saw, as applying it leaves the row: the same engine and process in the
 * same panes, the same primary one, active, and its launch ready. Read inside the pass's transaction, so a row another
 * door changed since the observation was last applied (a restart's rebind, a launch, a dormancy) is applied again.
 */
function rowRecords(current: RegisteredSession, observed: DiscoveredTerminalAgent): boolean {
  return current.engine === observed.engine && current.active && (!current.launch || current.launch.state === 'ready')
    && current.primaryRuntimeKey === observed.primaryRuntimeKey
    && isDeepStrictEqual(current.processIdentity, observed.processIdentity)
    && isDeepStrictEqual(current.runtimes, observed.runtimes)
}

function currentProcessKey(session: RegisteredSession): string | null {
  return session.processIdentity ? processIdentityKey(session.engine, session.processIdentity) : null
}

function sharesPlacement(
  current: Pick<RegisteredSession, 'runtimes'>,
  observed: Pick<DiscoveredTerminalAgent, 'runtimes'>,
): boolean {
  const placements = new Set(current.runtimes.map(terminalPlacementKey))
  return observed.runtimes.some((runtime) => placements.has(terminalPlacementKey(runtime)))
}

/**
 * A process-backed agent exists before an engine session does. During that interval the terminal route
 * is its stable identity: launchers are allowed to exec/fork into the real native binary while painting
 * a first-run prompt (Claude folder trust is the common case). Once a session binds, process identity is
 * authoritative again so a different process in the same pane cannot inherit an existing transcript.
 */
/**
 * Whether a row may own an observed engine process at its own route. The same engine, or a
 * terminal — a shell somebody typed `claude` into: the process is what the terminal is running now,
 * and the row adopts the engine (cli.ts `onObserved` → `registry.adoptEngine`) rather than a second
 * agent being minted for the same pane.
 */
function routeEngineMatches(current: Pick<RegisteredSession, 'engine'>, observed: Pick<DiscoveredTerminalAgent, 'engine'>): boolean {
  return current.engine === observed.engine || isTerminalEngine(current.engine)
}

/**
 * The observation for a row that cannot be matched by process identity, because it does not have one
 * yet. Its terminal route is the only identity it has.
 *
 * ⚠️ `!sessionId` is NOT the test, and that was a real bug. A RESUMED row keeps the archived session
 * id while `resumePendingAgent` clears its `processIdentity` — so it has an id and no process, and
 * the old test made exactly the row that is waiting to be confirmed invisible to every scan. Nothing
 * else looks at it either: `bindObservedAgent` keys on `byProcess`, and the dormancy branch below
 * skips it because a failed launch already cleared `active`. A resume whose engine never sent a
 * startup hook therefore sat at "Starting" — measured at 19 hours over a pane its owner could type
 * in (openharness#189) — with the heal in cli.ts's `onObserved` (`if (wasLaunching) setLaunch(ready)`)
 * never reached.
 *
 * A row with BOTH an id and a process keeps the stricter rule: process identity is authoritative
 * again, so a different process in the same pane cannot inherit its transcript.
 */
function unboundRouteObservation(
  current: RegisteredSession,
  observed: readonly DiscoveredTerminalAgent[],
): DiscoveredTerminalAgent | undefined {
  if (current.sessionId && current.processIdentity) return undefined
  const matches = observed.filter((candidate) => (
    routeEngineMatches(current, candidate) && sharesPlacement(current, candidate)
  ))
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * Whether the process the agent was bound to still runs in one of its panes, whatever its name now. A wrapper that
 * `exec`s keeps its pid and start: the wrapper's pid lived on as `unshare` while Hermes loaded, and two passes with no
 * engine in the pane archived a running agent (lamp-9adf, 2026-11-13, #4259).
 */
function boundProcessRuns(
  current: Pick<RegisteredSession, 'processIdentity' | 'runtimes'>,
  probe: Pick<TerminalAgentProbe, 'paneProcesses'>,
): boolean {
  return current.runtimes.some((runtime) => processAmong(
    current.processIdentity,
    probe.paneProcesses?.get(terminalPlacementKey(runtime)),
  ))
}

/** A failed pass, said by its kind only: its message may quote a path (a probe's command, a state file). */
function passFailed(error: unknown): void {
  console.warn(`[discovery] a pass failed, the next one tries again · ${errorKind(error)}`)
}

/** Serialized, failure-isolated reconciliation across every enabled backend instance. */
export class TerminalAgentReconciler {
  /** Consecutive scans that missed an agent's pane, and whether the first of them found its server ended: a pane does
   *  not outlive its server, so one missed then ended with it, whatever a new server says by the next scan (#5407).
   *  One first missed while its server ran was closed, whatever happens to the server after. [kept]: the misses were
   *  confirmed and `onRemoved` kept the row, asking for no pass soon; they are counted again from none, until the pane
   *  is seen or the row goes. */
  private readonly misses = new Map<string, { count: number; serverGone: boolean; kept: boolean }>()
  /**
   * The panes of the agents `onRemoved` kept for a second look, as it answered 'soon' (#5708, core/agents/discovery.ts),
   * by agent and placement as `misses`, with the process the agent had then. A new server hands its pane id out again,
   * from %0: a pane of that id is the new server's, never this agent's, whose own ended with its server whatever that new
   * server says. Only while the agent holds it with that process: started again, it runs in a pane of its own, whatever
   * its id. A held launch, or a row restore did not reach, is kept with no second look: it waits on its old pane id for
   * days if need be, and is opened again in a pane that may get that id.
   * A row that waits for its engine (`awaitsEngine`) names no process: it is marked once another server answers, and
   * only for as long as it waits (#6146).
   */
  private ended = new Map<string, string | null>()
  /** The server each backend instance last answered from, where it says (`TerminalInventoryResult.server`). */
  private readonly servers = new Map<string, string>()
  /** Consecutive scans that found no engine for an agent, counted against the process identity they
   *  missed: an engine identified since is a different engine, and its count starts again. A scan in
   *  which the agent's recorded process still runs in its pane is no miss (`boundProcessRuns`). */
  private readonly engineMisses = new Map<string, { processKey: string | null; count: number }>()
  private readonly suppressed = new Set<string>()
  private readonly hints = new Map<string, AgentEngine>()
  /** Terminal routes currently mid an in-place process swap (restart). Held by ROUTE, not by process
   *  identity like `suppressed` — the replacement process's identity is not known until the swap
   *  finishes, so there is nothing to key a process-identity suppression on yet. */
  private readonly heldRoutes = new Set<string>()
  private readonly heldRouteOwners = new Map<string, { timer?: NodeJS.Timeout }>()
  /** When each route was last held or released, as a sequence number, so a probe can tell a route
   *  that changed hands while it ran (see `reconcileOnce`). */
  private routeSeq = 0
  private readonly routeTouched = new Map<string, number>()
  private pending = false
  private inFlight: Promise<void> | null = null
  /** The pass that comes with no activity, re-armed by each pass. */
  private backstop: NodeJS.Timeout | null = null
  /** The pass activity asked for, armed once per [RECONCILE_ACTIVITY_MS]. */
  private activityTimer: NodeJS.Timeout | null = null
  private started = false
  private waitingForStart: boolean
  /**
   * The observation last applied to each agent, by its key (`observationKey`): the agents the last pass that applied and
   * was kept observed, and no other. A pass that throws or whose storage refused it leaves none, so the next applies
   * every observation again. A pass every 5 s that wrote every row it saw cost the core 111 ms a minute in registry
   * writes alone at 128 idle harnesses (#5674).
   */
  private applied = new Map<string, string>()
  /**
   * What the last telling of the titles (`onTitles`) said of each listed pane, by route: its title and its row. Only the
   * panes the last pass listed: one gone and back is told again. Read every 5 s and worked out for every agent, the
   * titles cost the core 64 ms a minute at 128 idle harnesses (#5674).
   */
  private toldTitles = new Map<string, string>()

  constructor(private readonly deps: TerminalAgentReconcilerDeps) {
    this.waitingForStart = deps.deferUntilStart === true
  }

  /**
   * Arm the backstop FIRST, then run the opening pass. A pass comes [RECONCILE_ACTIVITY_MS] after activity and
   * otherwise [backstopMs] after the last pass: a pass every 5 s was most of the core's idle CPU at 128 harnesses
   * (#5674).
   *
   * The other way round — await, then schedule — meant a first pass that threw left discovery
   * unscheduled for the life of the daemon: no new agents, no liveness, `discoveryReady` never true,
   * and the caller's own start-up rejected on top of it. Neither is worth one bad probe. The opening
   * pass is reported and dropped; a pass that did not look is followed by one within [RECONCILE_ACTIVITY_MS].
   */
  async start(backstopMs: number): Promise<void> {
    this.waitingForStart = false
    this.started = true
    this.backstop = setTimeout(() => this.nudge(), backstopMs)
    this.backstop.unref?.()
    await this.trigger().catch(passFailed)
    this.opened()
  }

  /** No timer is left, and none is armed after: a pass in flight still ends. */
  stop(): void {
    this.started = false
    if (this.backstop) clearTimeout(this.backstop)
    if (this.activityTimer) clearTimeout(this.activityTimer)
    this.backstop = null
    this.activityTimer = null
  }

  /**
   * Something that can change what a pane runs happened: a pass within [RECONCILE_ACTIVITY_MS]. Called for each chunk
   * of terminal output, so with a pass already armed it is one field check and allocates nothing.
   */
  activity(): void {
    if (this.activityTimer || !this.started) return
    this.activityTimer = setTimeout(this.activityDue, RECONCILE_ACTIVITY_MS)
    this.activityTimer.unref?.()
  }
  private readonly activityDue = (): void => {
    this.activityTimer = null
    this.nudge()
  }

  private opened!: () => void
  private readonly opening = new Promise<void>((resolve) => { this.opened = resolve })
  /** A pass, and its end, for a window that needs what it sees: before `start()`, the opening pass, which [trigger] does
   *  not wait for. */
  look(): Promise<unknown> { return this.waitingForStart ? this.opening : this.trigger() }

  /** Asks for a pass that knows `engine` is starting in `runtime`'s pane. As [trigger]. */
  triggerHint(runtime: TerminalRuntimeRef, engine: AgentEngine): Promise<boolean> {
    this.hints.set(terminalRouteKey(runtime), engine)
    return this.trigger()
  }

  /**
   * Whether [row]'s pane is known to have ended with its server (`ended`): the core kept it for a second look, and it has
   * the process it had then. A pane of its id is a new server's, someone else's, so nothing closes or respawns it for
   * [row] (#5708).
   */
  endedWithServer(row: RegisteredSession): boolean {
    const processKey = currentProcessKey(row)
    return row.runtimes.some((runtime) => this.ended.get(`${row.agentId}\u0000${terminalPlacementKey(runtime)}`) === processKey)
      // Whether it waits is asked of the row as it is now: a restart asks with the one it began with.
      && (processKey !== null || this.deps.current().some((live) => live.agentId === row.agentId && !!live.awaitsEngine))
  }

  /** The server [backend]'s panes are on now, `true` where they need none (`TerminalBackend.server`). Null when a pane there
   *  may be someone else's: it is another server than the last pass saw, or neither says which. */
  async serverOf(backend: Pick<TerminalBackend, 'instanceId' | 'server'>): Promise<string | true | null> {
    if (!backend.server) return true
    const now = await backend.server(), seen = this.servers.get(backend.instanceId) ?? null
    return now && seen && now !== seen ? null : now ?? seen
  }

  /** Hide an explicitly deleted process until an authoritative scan proves that process exited. */
  suppress(session: Pick<RegisteredSession, 'engine' | 'processIdentity'>): void {
    if (session.processIdentity) this.suppressed.add(processIdentityKey(session.engine, session.processIdentity))
  }

  /**
   * Hide one terminal route from BOTH halves of reconciliation — the existing-agent liveness/dormant
   * loop and new-process discovery — for the duration of an in-place process swap (restart). Without
   * this, the old process going away can flicker the agent dormant mid-kill, and the replacement
   * process appearing in the same pane before the restart handler rebinds it would otherwise be opened
   * as a brand-new agent (`onDiscovered` mints a fresh `agentId`).
   *
   * A timed hold is useful when there is no operation to await. Pass null for a bounded operation
   * that owns the route through publication and releases it in finally: a timer expiring while its
   * replacement is still being confirmed would let discovery create a second agent for that process.
   */
  holdRoute(routeKey: string, autoReleaseMs: number | null = 30_000): () => void {
    this.heldRoutes.add(routeKey)
    this.routeTouched.set(routeKey, ++this.routeSeq)
    const existing = this.heldRouteOwners.get(routeKey)
    if (existing?.timer) clearTimeout(existing.timer)
    const owner: { timer?: NodeJS.Timeout } = {}
    this.heldRouteOwners.set(routeKey, owner)
    // A cancelled restore cannot release the newer Stop/restart that took this route over.
    const release = () => { if (this.heldRouteOwners.get(routeKey) === owner) this.releaseRoute(routeKey) }
    if (autoReleaseMs !== null) {
      owner.timer = setTimeout(release, autoReleaseMs)
      owner.timer.unref?.()
    }
    return release
  }

  /** Resume normal reconciliation for a route held by `holdRoute`. Idempotent. A released route is looked at within
   *  [RECONCILE_ACTIVITY_MS]: a restart or retarget that rebound it may have left an engine to find. */
  releaseRoute(routeKey: string): void {
    if (this.heldRoutes.delete(routeKey)) {
      this.routeTouched.set(routeKey, ++this.routeSeq)
      this.activity()
    }
    const owner = this.heldRouteOwners.get(routeKey)
    if (owner?.timer) clearTimeout(owner.timer)
    this.heldRouteOwners.delete(routeKey)
  }

  /** Held now, or held or released since the probe numbered `probeSeq` began: that probe cannot speak
   *  for the route. A stop holds its agent's route while it retires the pane, and a probe taken before
   *  the stop, landing after it, otherwise opened a second agent for the engine it saw starting there
   *  (e2e/races.e2e.ts). */
  private routeHeld(runtimes: readonly TerminalRuntimeRef[], probeSeq = this.routeSeq): boolean {
    return runtimes.some((runtime) => {
      const key = terminalRouteKey(runtime)
      return this.heldRoutes.has(key) || (this.routeTouched.get(key) ?? 0) > probeSeq
    })
  }

  /** Asks for a pass, and resolves once it is done: true, or false when the pass outran its deadline
   *  ([RECONCILE_PASS_DEADLINE_MS]) and the caller goes on without what it would have found. */
  trigger(): Promise<boolean> {
    this.pending = true
    // Return promptly to startup hooks: waiting for start() here can hold up the very engines
    // restore is trying to launch. The opening pass consumes every retained hint after restore.
    if (this.waitingForStart) return Promise.resolve(true)
    if (!this.inFlight) this.inFlight = this.drain().finally(() => { this.inFlight = null })
    return this.waitFor(this.inFlight)
  }

  /**
   * Asks for a pass nobody waits on. Callers that dropped such a pass left its rejection — an owner that
   * changed, an identity read that could not be made — unhandled for the fatal guard (e2e/diskfull.e2e.ts).
   * Logged by its kind only, as its message may quote a path; the next pass tries again.
   */
  nudge(): void {
    this.trigger().catch(passFailed)
  }

  /** A pass, waited for until the pass deadline and no longer: see [RECONCILE_PASS_DEADLINE_MS]. */
  private async waitFor(pass: Promise<void>): Promise<boolean> {
    // Done in time, but on a probe it gave up: it found nothing either.
    if (await withinDeadline(pass, this.passDeadlineMs) !== GIVEN_UP) return !this.probeGivenUp
    if (this.overdue !== pass) {
      this.overdue = pass
      console.warn(`[discovery] a pass has run for ${this.passDeadlineMs} ms; whoever waits for it goes on without it`)
    }
    return false
  }
  private overdue: Promise<void> | null = null
  /** Whether the last pass gave up on its probe. */
  private probeGivenUp = false
  private get passDeadlineMs(): number { return this.deps.passDeadlineMs ?? RECONCILE_PASS_DEADLINE_MS }

  /** Passes that looked at the agents: their probe answered with the process table, and what it saw was applied and
   *  saved. A given-up probe or one with no process table looked at none, and one whose batch storage refused kept
   *  nothing of its look. A check that something did not happen waits for two more than it read after its change: at
   *  least one whole pass then began after the change and looked. */
  get passes(): number { return this.completedPasses }
  private completedPasses = 0

  private async drain(): Promise<void> {
    while (this.pending) {
      this.pending = false
      this.refused = false
      const looked = this.completedPasses
      let soon = false
      try {
        soon = await this.reconcileOnce()
        if (!this.refused) this.outageSaid = false
      } finally {
        this.backstop?.refresh()
        // The next pass within the activity period, not at the backstop: this one did not look (it threw, gave up
        // its probe, had no process table, or storage refused it), it counted a miss it has yet to confirm, an agent
        // asked for one soon, or something steps once a pass.
        if (soon || this.completedPasses === looked || this.deps.busy?.()) this.activity()
      }
    }
  }

  /** A batch of this pass was refused by storage. */
  private refused = false
  /** The outage has been said: one line until a pass is refused nothing. Per pass, not per batch: a pass's
   *  first batch has usually nothing of its own to save, and reset there the line came every 5 s. */
  private outageSaid = false

  /**
   * One batch of a pass. Storage that refuses it ends neither the pass nor the hook waiting on it.
   *
   * A pass that rejected was an HTTP 500 for the hook that asked for it, before its admission could show its
   * hold, and an unhandled rejection every 5 s from the timer for as long as the outage lasted
   * (e2e/hookclient.e2e.ts, e2e/diskfull.e2e.ts, 2026-11-17). What the pass applied stays in the registry's rows
   * and is saved by a later pass (`saveUnsaved`); a callback whose own write was refused ends the batch there, and the next pass
   * observes the rest again. No "saved again" line: a batch that resolves may have written nothing.
   * Any other failure, an owner that changed among them, still fails the pass.
   */
  private async batch(saved: Promise<void>): Promise<void> {
    try {
      await saved
    } catch (error) {
      if (!(error instanceof RegistryPersistenceUnavailable || error instanceof AtomicWriteUnconfirmed)) throw error
      this.refused = true
      if (!this.outageSaid) console.warn(`[discovery] observations not saved, kept for the next pass · ${errorKind(error)}`)
      this.outageSaid = true
    }
  }

  /** Tells `onTitles` the titles of the panes this pass listed ([listed]) and the `titleHosts`' panes, and which changed
   *  since the last telling (`toldTitles`). */
  private async tellTitles(listed: readonly TerminalRootObservation[]): Promise<void> {
    if (!this.deps.onTitles) return
    const roots = [...listed, ...await this.titleHostRoots()]
    const owners = new Map<string, RegisteredSession>()
    for (const row of this.deps.current()) for (const runtime of row.runtimes) owners.set(terminalRouteKey(runtime), row)
    const titles = new Map<string, string>()
    const told = new Map<string, string>()
    const changed = new Set<string>()
    for (const root of roots) {
      const route = terminalRouteKey(root.runtime)
      const owner = owners.get(route)
      const said = JSON.stringify([root.title ?? '', owner?.agentId ?? '', owner?.sessionId ?? ''])
      if (root.title) titles.set(route, root.title)
      told.set(route, said)
      if (this.toldTitles.get(route) !== said) changed.add(route)
    }
    try {
      await this.deps.onTitles(titles, changed)
      this.toldTitles = told
    } catch (error) {
      // By its kind: its words may quote a path or a title.
      console.error(`[terminal-title] sync failed · ${errorKind(error)}`)
    }
  }

  /** The panes of the `titleHosts`, read for their titles alone: a host that did not answer lists none. */
  private async titleHostRoots(): Promise<TerminalRootObservation[]> {
    const listings = await Promise.all((this.deps.titleHosts?.() ?? []).map((host) =>
      host.inventory().catch(() => ({ state: 'unavailable' as const, reason: 'inventory failed' }))))
    return listings.flatMap((listing) => listing.state === 'available' ? listing.roots : [])
  }

  /** One pass. True when the next should come soon: it counted a miss short of [MISS_LIMIT], which the next confirms
   *  (but of an agent `onRemoved` kept), or an agent's callback answered `soon`. */
  private async reconcileOnce(): Promise<boolean> {
    let soon = false
    const hints = new Map(this.hints)
    // What every agent was when the probe began. A probe is evidence only about what it could have
    // seen: an agent created, a pane given to it, or an engine identified while the probe ran (the
    // new-pane watcher binds one between two scans) is judged by the next probe, not this one. Four
    // agents created at once proved it: a probe that began before one engine started counted that
    // engine's second "miss", and the agent was retired 22ms after its engine was found
    // (e2e/soak.e2e.ts, 2026-10-04).
    const probedAs = new Map(this.deps.current().map((agent) => [agent.agentId, {
      processKey: currentProcessKey(agent),
      starting: agent.launch?.state === 'starting',
      placements: new Set(agent.runtimes.map(terminalPlacementKey)),
    }]))
    // Routes that change hands from here on are this probe's blind spot. Reconciliation is serial, so
    // anything older matters to no probe still to come.
    const probeSeq = this.routeSeq
    for (const [key, seq] of this.routeTouched) if (seq <= probeSeq) this.routeTouched.delete(key)
    const probe = await withinDeadline(this.deps.probe
      ? this.deps.probe(hints)
      : probeTerminalAgents(
        this.deps.backends,
        this.deps.backendOrder,
        this.deps.daemonPid ?? process.pid,
        hints,
      ), this.passDeadlineMs)
    this.probeGivenUp = probe === GIVEN_UP
    if (probe === GIVEN_UP) {
      console.warn(`[discovery] the terminal probe has not answered in ${this.passDeadlineMs} ms; this pass is given up, every agent kept as it is`)
      return false
    }
    // Rebuilt only while one is kept: an idle pass builds no key for it (#5674).
    if (this.ended.size) this.ended = new Map(this.deps.current().flatMap((agent) => {
      const processKey = currentProcessKey(agent)
      if (processKey === null && !agent.awaitsEngine) return []
      return agent.runtimes.map((runtime) => `${agent.agentId}\u0000${terminalPlacementKey(runtime)}`)
        .filter((key) => this.ended.get(key) === processKey).map((key) => [key, processKey] as const)
    }))
    // A row that waits for its engine ended with its server too, also for the next core, which never saw that one (#6146).
    // Only another server's answer says so: tmux says "no server" when its socket refuses once, and the same one is back
    // at the next pass. One really gone is counted by the misses below.
    for (const row of this.deps.current()) for (const runtime of row.awaitsEngine ? row.runtimes : []) {
      const on = targetForRuntime(probe, runtime)?.result
      if (on?.state !== 'available' || !on.server || on.server === row.awaitsEngine) continue
      this.ended.set(`${row.agentId}\u0000${terminalPlacementKey(runtime)}`, currentProcessKey(row))
    }
    const endedPlacements = new Set([...this.ended.keys()].map((key) => key.slice(key.indexOf('\u0000') + 1)))
    const availableTargets = probe.targets.filter((target) => target.result.state === 'available')
    // A pane of a kept agent's id is another server's: this pass sees neither it nor what runs in it (below), which is
    // found once that agent is decided, never opened over it.
    const liveRoots = availableTargets.flatMap((target) => target.result.state === 'available' ? target.result.roots : [])
      .filter((root) => !endedPlacements.has(terminalPlacementKey(root.runtime)))
    const livePlacements = new Set(liveRoots.map((root) => terminalPlacementKey(root.runtime)))
    // Why the probe confirmed nothing, in kinds only (`ownershipFailure` is an `errorKind`): it reaches the log.
    const probeReason = probe.ownershipFailure
      ? `engine executables could not be resolved (${probe.ownershipFailure})`
      : !probe.processTableAvailable
        ? 'process table unavailable'
        : probe.targets.length > 0 && availableTargets.length === 0
          ? probe.targets.map((target) => `${target.instanceId}: ${target.result.state === 'available' ? 'available' : target.result.reason}`).join('; ')
          : null
    /** Whether the row had the pane when the probe began: a listing says nothing of one it got since. */
    const hadPane = (row: RegisteredSession, placement: string): boolean => !!probedAs.get(row.agentId)?.placements.has(placement)
    /** Whose each listed pane is, on the server this pass read (paneServers.ts): the one row's that names it; of several,
     *  the one's whose own process runs there, by the pass's own look, and nobody's while that cannot be seen. */
    const recordServers = (): void => {
      const rows = this.deps.current()
      paneServers.keep(rows)
      const named = new Map<string, number>()
      for (const row of rows) for (const runtime of row.runtimes) {
        const placement = terminalPlacementKey(runtime)
        named.set(placement, (named.get(placement) ?? 0) + 1)
      }
      for (const row of rows) for (const runtime of row.runtimes) {
        const placement = terminalPlacementKey(runtime), result = targetForRuntime(probe, runtime)?.result
        if (!livePlacements.has(placement) || result?.state !== 'available' || !result.server) continue
        const own = processAmong(row.processIdentity, probe.paneProcesses?.get(placement))
        if (own || (named.get(placement) === 1 && hadPane(row, placement))) paneServers.seen(row.agentId, runtime, result.server, own)
      }
    }
    recordServers()
    // Terminal placement liveness does not depend on finding an engine process. This is what keeps a
    // retained trust/setup/shell pane visible after restart, including when `ps` itself is unavailable.
    const markVerifiedPlacements = async (): Promise<void> => {
      for (const current of this.deps.current()) {
        if (current.runtimes.some((runtime) => livePlacements.has(terminalPlacementKey(runtime)))) {
          await this.deps.onTerminalAvailability?.(current, true)
        }
      }
    }
    if (this.deps.transaction) await this.batch(this.deps.transaction(markVerifiedPlacements))
    else await markVerifiedPlacements()
    if (!probe.processTableAvailable) {
      console.warn(`[discovery] ${probeReason}; keeping existing terminal agents`)
      this.deps.onProbeStatus?.({ ready: true, error: probeReason })
      return false
    }
    this.hints.clear()
    // The backends whose server ended since the last pass that looked: none runs, or another answers. Noted only by
    // a pass that applies what it saw, so a pass that kept every agent cannot hide a replacement from the next.
    const serverEnded = new Set<string>()
    for (const target of probe.targets) {
      if (target.result.state !== 'available') continue
      const { server, serverGone } = target.result
      const before = this.servers.get(target.instanceId)
      if (serverGone || (server !== undefined && before !== undefined && before !== server)) serverEnded.add(target.instanceId)
      if (server !== undefined) this.servers.set(target.instanceId, server)
      else if (serverGone) this.servers.delete(target.instanceId)
    }

    const observedKeys = new Set(probe.agents.map((agent) => processIdentityKey(agent.engine, agent.processIdentity)))
    for (const key of [...this.suppressed]) if (!observedKeys.has(key)) this.suppressed.delete(key)
    probe.agents = probe.agents.filter((agent) => !this.suppressed.has(processIdentityKey(agent.engine, agent.processIdentity))
      && !agent.runtimes.some((runtime) => endedPlacements.has(terminalPlacementKey(runtime))))

    // What this pass applies, or leaves as it was, by agent: remembered once its batch is kept.
    const memo = this.applied
    this.applied = new Map()
    const seen = new Map<string, { key: string; runtimes: readonly TerminalRuntimeRef[] }>()
    const apply = async (): Promise<void> => {
      // One attempt a pass: storage that refused this pass's first batch is asked again by the next.
      if (!this.refused) this.deps.saveUnsaved?.()
      const before = this.deps.current()
      if (this.misses.size) {
        const rows = new Set(before.map((row) => row.agentId))
        for (const key of this.misses.keys()) if (!rows.has(key.slice(0, key.indexOf('\u0000')))) this.misses.delete(key)
      }
      const observedByProcess = new Map(probe.agents.map((agent) => [
        processIdentityKey(agent.engine, agent.processIdentity),
        agent,
      ]))
      const matchedProcesses = new Set<string>()

      // Refresh existing process identities first. New route owners are opened afterwards so split/merge
      // conflict handling never depends on backend probe completion order.
      for (const current of before) {
        // A restart in progress on this route: leave it untouched. The old process going dormant here
        // and the new one being adopted by the discovery loop below are both races restart's `holdRoute`
        // exists to prevent — see the class-level comment on `heldRoutes`.
        if (this.routeHeld(current.runtimes, probeSeq)) continue
        const processKey = currentProcessKey(current)
        const sameProcess = (processKey ? observedByProcess.get(processKey) : undefined)
          // A row saved before start ticks is keyed by its marker, the same process observed with them
          // by its ticks: match it here, or the pass takes it for a new process (ProcessIdentity.startTicks).
          ?? probe.agents.find((agent) => agent.engine === current.engine
            && sameProcessIdentity(agent.processIdentity, current.processIdentity))
        // A row recorded on a process the engine has since left — an older build's Hermes gateway, or a
        // wrapper that exec'd into the engine — is the engine's: re-recorded, not replaced.
        const movedTo = sameProcess ? undefined : probe.agents.find((agent) => agent.engine === current.engine
          && !!agent.formerProcesses?.some((former) => sameProcessIdentity(former, current.processIdentity)))
        // Logged so the next report of an agent stopping after a wrapper exec shows whether it was
        // followed. Once per move: the row now records the new process, so later passes match it above.
        if (movedTo && current.processIdentity) {
          console.log(`[discovery] ${current.engine} moved from pid ${current.processIdentity.pid} to pid ${movedTo.processIdentity.pid}; re-recorded`)
        }
        const observed = sameProcess ?? movedTo ?? unboundRouteObservation(current, probe.agents)
        if (observed) matchedProcesses.add(processIdentityKey(observed.engine, observed.processIdentity))

        let nextRuntimes = current.runtimes
        // Every runtime this pass removes ended with its server: the agent is then retired as one nobody closed.
        let removedWithServer = true
        let terminalVerified = current.runtimes.some((runtime) => livePlacements.has(terminalPlacementKey(runtime)))
        for (const runtime of current.runtimes) {
          const target = targetForRuntime(probe, runtime)
          if (!target || target.result.state !== 'available') continue
          const placement = terminalPlacementKey(runtime)
          const replacement = observed?.runtimes.find((candidate) => terminalPlacementKey(candidate) === placement)
          const missKey = `${current.agentId}\u0000${placement}`
          const ended = this.ended.has(missKey)
          // Inventory is the authority for terminal existence. A live pane without a recognized engine
          // is a dormant but still viewable agent, not a missing runtime.
          if (livePlacements.has(placement)) {
            this.misses.delete(missKey)
            terminalVerified = true
            if (replacement) nextRuntimes = mergeTerminalRuntimes(nextRuntimes, [replacement])
            continue
          }
          if (!ended && probe.ambiguousPlacements.has(placement)) continue
          if (replacement) {
            this.misses.delete(missKey)
            nextRuntimes = mergeTerminalRuntimes(nextRuntimes, [replacement])
            terminalVerified = true
            continue
          }
          // The aggregate inventory/process snapshot is deliberately cheap, but it is not stronger
          // than a backend-specific check of this exact runtime and saved process identity. New-agent
          // creation already proved the pane this way; without the same fallback here, one snapshot
          // miss hid that freshly adopted agent on the very next reconciliation cycle even while its
          // Claude trust prompt remained alive in tmux.
          const backend = this.deps.backends.find((candidate) => candidate.instanceId === target.instanceId)
          if (backend && current.processIdentity && !ended) {
            const validation = await backend.validate(runtime, {
              engine: current.engine,
              // This check answers only whether the terminal placement still exists. Engine/process
              // identity is reconciled independently from the aggregate process snapshot below.
              processIdentity: undefined,
            }).catch((error: unknown) => ({
              state: 'unknown' as const,
              reason: error instanceof Error ? error.message : 'terminal validation failed',
            }))
            if (validation.state === 'alive') {
              this.misses.delete(missKey)
              terminalVerified = true
              // Not listed as this daemon's: the number alone may be another agent's, so its own process must run there.
              const { server } = target.result
              if (server && hadPane(current, placement) && !paneServers.of(current.agentId, runtime)
                && (await backend.validate(runtime, { engine: current.engine, processIdentity: current.processIdentity })
                  .catch(() => null))?.state === 'alive') paneServers.seen(current.agentId, runtime, server, true)
              continue
            }
            // A timeout/unreadable backend is not evidence that the process exited. Preserve both the
            // route and its active UI entry, just as a failed whole-process-table read does above.
            if (validation.state === 'unknown') continue
          }
          if (!hadPane(current, placement)) continue
          const prior = this.misses.get(missKey)
          const miss = { count: (prior?.count ?? 0) + 1, kept: !!prior?.kept,
            serverGone: prior?.count ? prior.serverGone : ended || serverEnded.has(target.instanceId) }
          if (miss.count < MISS_LIMIT) {
            this.misses.set(missKey, miss)
            // A kept agent's pane is known to be gone, and stays so: two whose panes went one pass apart had a pass come
            // every 5 s for good (#5674).
            if (!miss.kept) soon = true
            continue
          }
          this.misses.delete(missKey)
          if (!miss.serverGone) removedWithServer = false
          nextRuntimes = nextRuntimes.filter((candidate) => terminalPlacementKey(candidate) !== placement)
        }

        if (terminalVerified) await this.deps.onTerminalAvailability?.(current, true)
        const probed = probedAs.get(current.agentId)
        if (observed || boundProcessRuns(current, probe)
          || (processKey === null && (current.launch?.state === 'starting' || probed?.starting))) {
          // Before the first engine exists, two quick scans prove no exit. The
          // startup watcher owns that decision; discovery still checks the pane.
          // A pre-start snapshot cannot count after readiness changes mid-probe.
          // Nor does a pane whose bound process runs on under a name no engine
          // has: two fresh misses are needed once it is gone.
          this.engineMisses.delete(current.agentId)
        } else if (probed && probed.processKey === processKey
          && current.active && terminalVerified && !isTerminalEngine(current.engine) && !current.runtimes.some((runtime) =>
          probe.ambiguousPlacements.has(terminalPlacementKey(runtime)))) {
          // A live pane with no engine process in it. For an agent that is a dormant engine; for a
          // terminal (`engine === 'terminal'`) it is simply a shell at its prompt, which is why the
          // branch is skipped for one. A terminal that ADOPTED an engine (`terminalHost`, engine no
          // longer `terminal`) does come through here when that engine exits — the handler turns it
          // back into a terminal rather than marking it dormant (cli.ts `onDormant`).
          const prior = this.engineMisses.get(current.agentId)
          const misses = (prior?.processKey === processKey ? prior.count : 0) + 1
          if (misses >= MISS_LIMIT) {
            this.engineMisses.delete(current.agentId)
            await this.deps.onDormant(current, `engine process absent after ${MISS_LIMIT} confirmed scans`)
          } else {
            this.engineMisses.set(current.agentId, { processKey, count: misses })
            soon = true
          }
        }

        if (observed) {
          const availableInstances = new Set(probe.targets
            .filter((target) => target.result.state === 'available')
            .map((target) => target.instanceId))
          const unknownRuntimes = current.runtimes.filter((runtime) => !availableInstances.has(
            terminalInstanceId(runtime),
          ))
          const merged: DiscoveredTerminalAgent = {
            ...observed,
            runtimes: mergeTerminalRuntimes(unknownRuntimes, [...nextRuntimes, ...observed.runtimes]),
          }
          // Skipped only when this is the observation last applied to the agent, the row still records it, and the
          // handler finds nothing due for the row (Review Focus 1, docs/plans/2026-12-18-idle-cpu-plan.md).
          const key = observationKey(merged)
          const settled = memo.get(current.agentId) === key && rowRecords(current, merged)
            && !this.routeHeld(merged.runtimes, probeSeq) && await this.deps.onUnchanged?.(merged, current) === true
          if (!settled && await this.deps.onObserved(merged, current) === 'soon') soon = true
          seen.set(current.agentId, { key, runtimes: merged.runtimes })
        } else if (nextRuntimes.length < current.runtimes.length) {
          if (nextRuntimes.length === 0) {
            await this.deps.onTerminalAvailability?.(current, false)
            if (await this.deps.onRemoved(current, removedWithServer
              ? TERMINAL_SERVER_GONE
              : `terminal runtime absent after ${MISS_LIMIT} confirmed scans`) === 'soon') {
              // Kept for a second look, once: its misses ask for passes soon as any do, so that look comes within the same
              // two scans, not the backstop's.
              soon = true
              for (const runtime of current.runtimes) this.ended.set(`${current.agentId}\u0000${terminalPlacementKey(runtime)}`, processKey)
            } else if (this.deps.current().some((row) => row.agentId === current.agentId)) {
              // A held launch's row, or one restore never got to, is kept: told of again, at the pace of the passes that come.
              for (const runtime of current.runtimes) {
                this.misses.set(`${current.agentId}\u0000${terminalPlacementKey(runtime)}`, { count: 0, serverGone: false, kept: true })
              }
            }
          } else {
            const answer = await this.deps.onObserved({
              engine: current.engine,
              cwd: current.cwd ?? '',
              processIdentity: current.processIdentity!,
              args: current.processIdentity?.executable ?? '',
              resumeSessionId: null,
              runtimes: nextRuntimes,
              primaryRuntimeKey: nextRuntimes.some((runtime) => terminalRouteKey(runtime) === current.primaryRuntimeKey)
                ? current.primaryRuntimeKey
                : terminalRouteKey(nextRuntimes[0]),
            }, current)
            if (answer === 'soon') soon = true
          }
        }
      }

      for (const observed of probe.agents) {
        const key = processIdentityKey(observed.engine, observed.processIdentity)
        if (matchedProcesses.has(key)) continue
        // The replacement process for a restart in progress: the restart handler will bind it via
        // `updateProcessIdentity` itself once confirmed, not through ordinary discovery.
        if (this.routeHeld(observed.runtimes, probeSeq)) continue
        if (await this.deps.onDiscovered(observed) === 'soon') soon = true
      }
    }

    if (this.deps.transaction) await this.batch(this.deps.transaction(apply))
    else await apply()
    // Kept: what it applied is what the next pass compares with. A route held or released since the probe began is not
    // remembered, as the probe cannot speak for it.
    if (!this.refused) {
      for (const [agentId, { key, runtimes }] of seen) if (!this.routeHeld(runtimes, probeSeq)) this.applied.set(agentId, key)
    }
    // An agent the pass found is in its pane already: its window waits for no other pass.
    recordServers()
    // After the apply, so an agent this pass found or bound is the owner its pane is told with.
    await this.tellTitles(liveRoots)
    // Readiness is published last: clients must never observe ready=true between the inventory read and
    // the authoritative availability/registry update.
    this.deps.onProbeStatus?.({ ready: true, error: probeReason })
    this.deps.onReconciled?.(probe.agents.filter(agent => !this.routeHeld(agent.runtimes, probeSeq)))
    if (!this.refused) this.completedPasses++
    return soon
  }
}
