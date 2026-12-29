/**
 * What each agent's browser is doing, and the one place that moves it: setup, start, stop, delete, restarts after an
 * exit, the daemon start that cleans up after whatever happened while the service was down (spec § Lifecycle), and the
 * move of an entry, with the profile its names come from, to the agent that took its pane (decision 19). Work for one
 * agent runs in order; different agents run side by side, and a move holds both agents' queues.
 */
import { randomUUID } from 'node:crypto'
import { errorKind } from '../../lib/log.js'
import { browserLimit, type Containers } from './containers.js'
import { PodmanError, type Podman, type SetupCause } from './podman.js'
import { defaultSettings, settingsHash, type BrowserHost, type BrowserSettings } from './settings.js'
import type { Setup, SetupStep } from './setup.js'
import type { BrowserStateData, SavedBrowser, StateFile } from './stateFile.js'

/**
 * What a browser is doing, as the frame carries it. A failure carries what its fix needs (#5080, decision 15): `cause`,
 * why Podman needs setup, with `needs_setup` only; `machine`, the Podman machine its commands name, when Podman names a
 * plain one; and `platform`, which picks those commands, on macOS and Linux.
 */
export type BrowserState = {
  state: 'setup' | 'starting' | 'ready' | 'failed'
  step?: SetupStep | 'building'
  error?: string
  cause?: SetupCause
  machine?: string
  platform?: 'darwin' | 'linux'
}

/** Every failed state the panel has copy for. */
const FAILED_STATES = new Set([
  'needs_setup', 'podman_install_failed', 'podman_manual', 'podman_old', 'podman_memory', 'state_unreadable',
  'podman_down', 'image_failed', 'browser_stopped', 'profile_unwritable', 'proxy_failed', 'browser_limit',
  'device_failed',
])
const READY_TRIES = 60
const READY_EVERY_MS = 1_000
// Finding an image that exists takes well under this; only a build takes longer, and then the browser says so.
const IMAGE_LOOKUP_MS = 1_000
const MAX_RESTARTS = 3
const FIRST_RESTART_MS = 1_000
// A browser up this long that exits is a person closing its window now and then, not a crash loop.
const STEADY_MS = 10 * 60_000
// The entrypoint's named exits (spec § The container): restarting cannot fix any of them.
const EXIT_PROFILE_UNWRITABLE = 3
const EXIT_PROXY_FAILED = 4
const EXIT_DEVICE_FAILED = 5

const STARTING: BrowserState = { state: 'starting' }
const BUILDING: BrowserState = { state: 'setup', step: 'building' }

/** A failed or timed-out podman call (`podman_failed`), or anything unnamed, is Podman not running. */
function failedState(state: string): string {
  return FAILED_STATES.has(state) ? state : 'podman_down'
}

/** Every field alike: the same failure with another cause or machine is another fix, which the frame is told. */
function sameState(a: BrowserState, b: BrowserState): boolean {
  return (Object.keys({ ...a, ...b }) as Array<keyof BrowserState>).every(key => a[key] === b[key])
}

/**
 * How a start asks Podman: measured again unless the answer it has was ready, or whatever it was (`fresh`). `measured`
 * is told once the outcome shows: with Podman running, once the browser limit has room; with its machine stopped, before
 * the machine's start. Never after the image or the container.
 */
interface Measure { fresh: boolean; measured: () => void }

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms))

/**
 * The proxy as the state file keeps it: beside its password, a random id that a new password replaces. The container's
 * settings label carries the id, never anything made from the password.
 */
type SavedProxy = NonNullable<BrowserSettings['proxy']> & { secretId?: string }

/** The person's settings, without what only the service keeps: the profile and the proxy's id. */
function settingsOf(saved: SavedBrowser): BrowserSettings {
  const { profile: _profile, ...settings } = saved
  if (!settings.proxy) return settings
  const { secretId: _secretId, ...proxy } = settings.proxy as SavedProxy
  return { ...settings, proxy }
}

/** Whether another entry holds [agentId] as its profile: that agent's browser went with its pane. */
function heldByAnother(browsers: Record<string, SavedBrowser>, agentId: string): boolean {
  return Object.values(browsers).some(saved => saved.profile === agentId)
}

/**
 * [saved] as [agentId]'s entry: with its entry's profile, or, made new for an agent whose id another entry holds, a
 * profile of its own, so the volume that went with its pane is never its (call 27). Any other new entry has none.
 */
function entryOf(browsers: Record<string, SavedBrowser>, agentId: string, saved: SavedBrowser): SavedBrowser {
  const own = browsers[agentId]
  const profile = own ? own.profile : heldByAnother(browsers, agentId) ? randomUUID() : undefined
  return profile === undefined ? saved : { ...saved, profile }
}

export class Browsers {
  private readonly states = new Map<string, BrowserState>()
  private readonly queues = new Map<string, Promise<void>>()
  /** Bumped by stop and delete, so work already asked for the agent ends without starting anything. */
  private readonly generations = new Map<string, number>()
  /** Agents whose browser waits for Podman to be set up. */
  private readonly waiting = new Set<string>()
  /**
   * Agents setup took from the wait, until the start it queued for each begins, or until their own start ahead of it
   * finds Podman here, which makes setup's do nothing.
   */
  private readonly setupStarts = new Set<string>()
  /** Agents an exit was heard for, checked against Podman before anything acts on it. */
  private readonly died = new Set<string>()
  private readonly restarts = new Map<string, { count: number; readyAt: number | null; timer?: NodeJS.Timeout }>()
  /**
   * Agents between passing the browser limit and being ready, counted with what Podman lists as running. Claimed in
   * the same turn as the check: three browsers attached at daemon start each saw none running, and all started on a
   * machine with room for one (review, 2026-11-10).
   */
  private readonly starting = new Set<string>()
  /** Each agent's starts that have not measured Podman yet, in the order asked: `measured` reads the newest. */
  private readonly measures = new Map<string, Set<{ done: Promise<void>; settle: () => void }>>()
  /** Whether the last look at what runs failed, so a Podman that stays down is logged once. */
  private listingFailed = false
  /**
   * What a browser waiting on setup shows while setup runs: its current step. How setup failed is shown on the browsers
   * that waited for it alone: a start after it measures what Podman needs then (#5080).
   */
  private setupShown: BrowserState | null = null
  /**
   * Whether setup's steps run: a start meanwhile waits for them, and an Install joins their run (`setupRun`). False from
   * the turn setup takes the browsers that waited, or fails them. Kept until those had started, it held a browser asked
   * for during their first image build in a wait setup had already taken: it showed `starting` until a Retry (#5080).
   */
  private setupRunning = false
  private setupRun = Promise.resolve()
  private readonly now: () => number

  constructor(private readonly deps: {
    podman: Podman
    containers: Containers
    setup: Setup
    /** [byPerson]: the person's Start or Retry, which alone builds again an image whose build failed (image.ts). */
    image: (byPerson: boolean) => Promise<string>
    state: StateFile
    host: BrowserHost
    exitZone: (proxy: NonNullable<BrowserSettings['proxy']>) => Promise<string | null>
    changed: (agentId: string) => void
    closeViewers: (agentId: string) => void
    measure: (name: string) => void
    log: (line: string) => void
    /** Podman listed what runs for a start: the event stream, if it gave up, connects again. */
    podmanAnswered: () => void
    now?: () => number
  }) {
    this.now = deps.now ?? Date.now
    // Before anything asks Podman: a browser on Harness's own machine must never start on the person's.
    let connection: string | null | undefined
    try {
      connection = deps.state.read().connection
    } catch {
      // resume names the unreadable file, and starts nothing until it is fixed.
    }
    if (connection) deps.podman.useConnection(connection)
  }

  /**
   * `fresh`: Podman is measured again whatever the answer it has, as after a failure the person or agent may have fixed.
   * `byPerson`: the person's Start, which may build again an image whose build failed.
   */
  start(agentId: string, options: { fresh?: true; byPerson?: boolean } = {}): Promise<void> {
    const generation = this.generation(agentId)
    const settle = this.newestStart(agentId)
    const measure = { fresh: options.fresh === true, measured: settle }
    return this.queue(agentId, () => this.launch(agentId, generation, options.byPerson === true, measure).finally(settle))
  }

  /**
   * Settles once the agent's newest start has measured Podman and shows what follows (`starting`, or the failure): with
   * Podman running, once the browser limit has room; with its machine stopped, before the machine's start. Or once that
   * start has ended without measuring (stopped, or joined setup); at once when no start waits. An agent's command waits
   * for this, never for the machine's start, the image or the container.
   */
  measured(agentId: string): Promise<void> {
    const starts = this.measures.get(agentId)
    return starts ? [...starts].at(-1)!.done : Promise.resolve()
  }

  /** A new core lease must recheck the live browser; work from the old lease cannot publish into it. */
  refresh(agentId: string): Promise<void> {
    this.forget(agentId)
    return this.start(agentId)
  }

  /**
   * Runs setup from its recorded step, then starts every browser waiting on it. One run of its steps at a time: an
   * Install once they ended runs setup again, for the browsers that wait now.
   */
  setUp(): Promise<void> {
    if (!this.setupRunning) this.setupRun = this.runSetup()
    return this.setupRun
  }

  /** Setup's `step`: recorded first, so a daemon restart resumes where it stopped. */
  setupStep(step: SetupStep | null): void {
    this.deps.state.update(s => { s.setup = step ? { step } : null })
    if (step) this.showSetup({ state: 'setup', step })
  }

  /** A move or Start may be queued before it has a visible browser state. */
  pending(agentId: string): boolean { return this.queues.has(agentId) }

  stop(agentId: string): Promise<void> {
    this.forget(agentId)
    this.deps.closeViewers(agentId)
    return this.queue(agentId, async () => {
      const profile = this.profile(agentId)
      if (profile !== null) await this.deps.containers.stop(profile)
    })
  }

  /**
   * The id [agentId]'s browser is named by: its entry's `profile`, else its own id. Null for an agent with no entry
   * whose id another entry holds as its profile: its browser went with its pane, and nothing of that name is its.
   */
  profile(agentId: string): string | null {
    const { browsers } = this.deps.state.read()
    const own = browsers[agentId]
    if (own) return own.profile ?? agentId
    return heldByAnother(browsers, agentId) ? null : agentId
  }

  /**
   * [from]'s entry, its profile with it, becomes [to]'s (decision 19), and so do its Browser being on and its person's
   * hold: [from]'s browser is stopped first, in both agents' queues. False, changing nothing, when [from] has no entry
   * or is being deleted, or [to] has an entry of its own. Rejects when the state file cannot be written: both entries
   * are as they were.
   */
  move(from: string, to: string, prepare?: () => Promise<void>): Promise<boolean> {
    const destinationGeneration = this.generation(to)
    return this.inQueues([from, to], async () => {
      await prepare?.()
      const movable = (s: BrowserStateData) => s.browsers[from] !== undefined && !s.deleting.includes(from) && s.browsers[to] === undefined
      const saved = this.deps.state.read()
      if (!movable(saved)) return false
      const running = this.states.has(from)
      // A preceding move may have queued this agent's Start behind us without publishing state yet. Cancel it too:
      // once its profile moves on, that queued Start must not recreate a fresh browser for the previous agent.
      this.forget(from)
      if (running) {
        this.deps.closeViewers(from)
        // The volume stays: it is what moves.
        await this.deps.containers.stop(saved.browsers[from]!.profile ?? from).catch((error: unknown) => {
          this.deps.log(`agent browser ${from}: the browser that moved was not stopped · ${errorKind(error)}`)
        })
      }
      let moved = false
      this.deps.state.update(s => {
        // A save for [to] or a delete of [from] while the browser stopped: nothing moves.
        if (!movable(s)) return
        const entry = s.browsers[from]!
        s.browsers[to] = { ...entry, profile: entry.profile ?? from }
        delete s.browsers[from]
        // [from]'s mark goes with its entry, and [to] gets none: a new conversation, owed its ready line once its
        // browser is ready.
        delete s.told?.[from]
        if (s.on?.[from]) {
          // A later Stop of the destination keeps its choice while receiving the profile.
          if (this.generation(to) === destinationGeneration) s.on[to] = true
          delete s.on[from]
        }
        // The person stopped this profile: [to]'s first command must not start it again (#5080). A Stop of [to] during
        // the move needs no generation check here: it holds [to] itself.
        if (s.held?.[from]) {
          s.held[to] = true
          delete s.held[from]
        }
        // Both ends now have Browser's decision: [from] gave it away and [to] received it. A later row or consecutive
        // move must not replace it with a legacy flag. Delete on or after 2026-12-18, with `adopt`.
        s.adopted = { ...s.adopted, [from]: true, [to]: true }
        moved = true
      })
      if (moved) this.deps.log(`agent browser ${to}: took the browser of ${from}`)
      return moved
    })
  }

  /** Recorded before anything is removed, so a delete cut off by a crash is finished at the next service start. */
  async delete(agentId: string): Promise<void> {
    this.forget(agentId)
    this.deps.closeViewers(agentId)
    try {
      this.deps.state.update(s => { if (!s.deleting.includes(agentId)) s.deleting.push(agentId) })
    } catch (error) {
      this.deps.log(`agent browser ${agentId}: not deleted · ${errorKind(error)}`)
      return
    }
    await this.queue(agentId, () => this.remove(agentId))
  }

  /** The person's Retry: the agent's own retry is a fresh start, which builds no image whose build failed. */
  retry(agentId: string): Promise<void> {
    clearTimeout(this.restarts.get(agentId)?.timer)
    this.restarts.delete(agentId)
    // A failed install goes again from its step; only Install asks for a password the first time.
    if (this.waiting.has(agentId) && this.states.get(agentId)?.error !== 'needs_setup') return this.setUp()
    // Podman as it is now: its answer from before the failure may be the very thing fixed since.
    return this.start(agentId, { fresh: true, byPerson: true })
  }

  state(agentId: string): BrowserState | undefined {
    return this.states.get(agentId)
  }

  settings(agentId: string): BrowserSettings {
    const saved = this.deps.state.read().browsers[agentId]
    return saved ? settingsOf(saved) : defaultSettings(this.deps.host)
  }

  /**
   * Human input applies to the next tool call; anything else creates the container again, and the volume stays. A new
   * password drops the proxy's id, so the next start makes another and the label changes. The entry's profile stays.
   */
  async saveSettings(agentId: string, next: BrowserSettings): Promise<void> {
    const before = this.settings(agentId)
    this.deps.state.update(s => {
      const kept = (s.browsers[agentId]?.proxy as SavedProxy | null | undefined)?.secretId
      const saved = !kept || !next.proxy || next.proxy.password !== before.proxy?.password
        ? next
        : { ...next, proxy: { ...next.proxy, secretId: kept } satisfies SavedProxy }
      s.browsers[agentId] = entryOf(s.browsers, agentId, saved)
    })
    const shown = this.states.get(agentId)
    if (shown && shown.state !== 'setup' && settingsHash(before) !== settingsHash(next)) void this.start(agentId)
  }

  /** From the event stream. An exit the service asked for finds the container gone or running again, and is let be. */
  exited(agentId: string): void {
    const shown = this.states.get(agentId)?.state
    if (shown !== 'ready' && shown !== 'starting') return
    this.died.add(agentId)
    // A starting browser's own start looks at it while it waits for the browser to be ready.
    if (shown === 'ready') void this.queue(agentId, async () => { await this.exitSeen(agentId) })
  }

  /**
   * One look at what runs, as the service starts: a browser running for an agent [wanted] does not want (not here, not on)
   * is stopped, and its profile kept. Its agent ended while the service could not hear it.
   */
  async stopAllBut(wanted: (agentId: string) => boolean): Promise<void> {
    let running: string[]
    try {
      running = await this.deps.containers.running()
    } catch (error) {
      this.deps.log(`agent browser: could not list running browsers · ${errorKind(error)}`)
      return
    }
    for (const agentId of running) {
      if (wanted(agentId)) continue
      this.deps.log(`agent browser ${agentId}: stopped, its agent is not here or its Browser is off`)
      await this.stop(agentId)
    }
  }

  /** After the event stream reconnects: one look at what runs, for an exit it missed. */
  async reconcile(): Promise<void> {
    let running: Set<string>
    try {
      running = new Set(await this.deps.containers.running())
    } catch (error) {
      if (!this.listingFailed) this.deps.log(`agent browser: could not list running browsers · ${errorKind(error)}`)
      this.listingFailed = true
      return
    }
    this.listingFailed = false
    for (const [agentId, shown] of this.states) if (shown.state === 'ready' && !running.has(agentId)) this.exited(agentId)
  }

  /**
   * At service start, finish only recorded purges. A readable agent list may omit an unreadable archive, so absence
   * from it is never authority to erase an otherwise intact profile. Unlisted containers can be stopped safely.
   */
  async resume(): Promise<void> {
    let saved
    try {
      saved = this.deps.state.read()
    } catch (error) {
      // Every browser shows state_unreadable as it starts, until a person fixes or removes the file.
      this.deps.log(`agent browser: the state file cannot be read; nothing is removed or started · ${errorKind(error)}`)
      return
    }
    for (const agentId of saved.deleting) await this.queue(agentId, () => this.remove(agentId))
    try {
      const swept = await this.deps.containers.sweep(agentId => Object.hasOwn(this.deps.state.read().browsers, agentId))
      if (swept > 0) this.deps.log(`agent browser: removed ${swept} containers this daemon no longer lists`)
    } catch (error) {
      this.deps.log(`agent browser: could not sweep containers · ${errorKind(error)}`)
    }
    // An install cut off is never run again by itself: it would raise the password dialog nobody asked for. A start
    // shows what Podman needs then, and the person's Install goes on from the recorded step.
    if (saved.setup && saved.setup.step !== 'installing') {
      this.setupShown = { state: 'setup', step: saved.setup.step }
      void this.setUp()
    }
  }

  private async runSetup(): Promise<void> {
    this.setupRunning = true
    try {
      await this.deps.setup.run(this.deps.state.read().setup ?? { step: null })
    } catch (error) {
      const failure = error instanceof PodmanError ? error : undefined
      const state = failedState(failure?.state ?? '')
      this.deps.measure('agent_browser_setup_failed')
      this.deps.log(`agent browser: setup failed · ${errorKind(error)}`)
      // Kept, it showed over a later start's own measure: the agent that fixed Podman since was told setup's stale
      // line, not its next fix (#5080).
      this.setupShown = null
      for (const agentId of this.waiting) this.fail(agentId, state, undefined, failure?.setupCause)
      return
    } finally {
      // Ended in the turn that fails the browsers that waited, or takes them below: a start after is its own.
      this.setupRunning = false
    }
    this.deps.measure('agent_browser_setup_ok')
    this.deps.state.update(s => { s.connection = this.deps.podman.connection() })
    this.setupShown = null
    const waiting = [...this.waiting]
    this.waiting.clear()
    await Promise.all(waiting.map(agentId => {
      this.set(agentId, BUILDING)
      this.setupStarts.add(agentId)
      const generation = this.generation(agentId)
      return this.queue(agentId, async () => {
        // Its own start, ahead of this one, found Podman here: that one was its start (launch).
        if (!this.setupStarts.delete(agentId)) return
        // Setup runs at the person's Install or Retry, or goes on with one a restart cut off: its starts are theirs.
        return this.launch(agentId, generation, true)
      })
    }))
  }

  /**
   * [byPerson]: the person's Start or Retry, which alone builds again an image whose build failed. [measure]: how this
   * start asks Podman. None after setup: setup has just put Podman here and started it, so its availability, cached from
   * before, is not asked.
   */
  private async launch(agentId: string, generation: number, byPerson: boolean, measure?: Measure): Promise<void> {
    const current = () => this.generation(agentId) === generation
    if (!current()) return
    if (this.states.get(agentId)?.state !== 'setup') this.set(agentId, STARTING)
    let claimed = false
    try {
      let settings = defaultSettings(this.deps.host)
      let secretId = ''
      // Resolved once for the whole start: its every name, and its every look at whether it is ready.
      let profile = agentId
      this.deps.state.update(s => {
        const saved = s.browsers[agentId] ??= entryOf(s.browsers, agentId, settings)
        // Made here, the one place a proxy is applied, after a save with a new password dropped the last one.
        if (saved.proxy) secretId = (saved.proxy as SavedProxy).secretId ??= randomUUID()
        profile = saved.profile ?? agentId
        settings = settingsOf(saved)
      })
      if (measure) {
        if (this.setupRunning) return this.needsSetup(agentId)
        await this.podmanUp(agentId, measure)
        // Podman is here, so this start is the browser's: the one setup queued, if it took the browser from the wait
        // before this measure ended, does nothing. Both ran, and the second took the browser the first had just started
        // down and started it again (review, #5080).
        this.setupStarts.delete(agentId)
      }
      const running = await this.listRunning(agentId, measure)
      this.deps.podmanAnswered()
      const limit = browserLimit(await this.deps.podman.memoryBytes())
      // No await between the count and the claim.
      const taken = new Set([...running, ...this.starting])
      if (!running.includes(agentId) && taken.size >= limit) {
        throw new PodmanError('browser_limit', `${taken.size} browsers already run on this machine`)
      }
      this.starting.add(agentId)
      claimed = true
      // Told once the limit has room, not at the measure: told there, the agent's command answered `starting` over the
      // limit, and each of its retries `starting` again, never the fix (e2e, #5080). A failure before here is told by the
      // start's end; a stopped machine's start was told before it began.
      measure?.measured()
      const slow = setTimeout(() => { if (current()) this.set(agentId, BUILDING) }, IMAGE_LOOKUP_MS)
      const image = await this.deps.image(byPerson).finally(() => clearTimeout(slow))
      if (!current()) return
      this.set(agentId, STARTING)
      const timeZone = await this.timeZone(agentId, settings)
      this.died.delete(agentId)
      const { limitsDropped } = await this.deps.containers.start(agentId, profile, image, settings, timeZone, secretId)
      if (limitsDropped.length > 0) this.deps.measure('agent_browser_limit_dropped')
      for (let tries = 0; tries < READY_TRIES; tries++) {
        if (tries > 0) await sleep(READY_EVERY_MS)
        if (!current() || (await this.exitSeen(agentId))) return
        if (await this.deps.containers.ready(profile)) {
          // A stop while Podman answered: the browser is off, and its queued removal follows.
          if (!current()) return
          const restart = this.restarts.get(agentId)
          if (restart) restart.readyAt = this.now()
          this.set(agentId, { state: 'ready' })
          this.deps.measure('agent_browser_start_ok')
          return
        }
      }
      // Left up, it would run unseen and count against the limit.
      await this.deps.containers.stop(profile).catch((error: unknown) => {
        this.deps.log(`agent browser ${agentId}: the browser that was not ready was not removed · ${errorKind(error)}`)
      })
      throw new PodmanError('browser_stopped', `the browser was not ready within ${READY_TRIES} s`)
    } catch (error) {
      if (!current()) return
      this.deps.measure('agent_browser_start_failed')
      const state = failedState(error instanceof PodmanError ? error.state : '')
      // Only a PodmanError names needs_setup.
      if (state === 'needs_setup') return this.needsSetup(agentId, (error as PodmanError).setupCause)
      this.fail(agentId, state, errorKind(error))
    } finally {
      // Ready, it runs and Podman lists it; anything else, it holds no slot.
      if (claimed) this.starting.delete(agentId)
    }
  }

  /**
   * A failure is thrown. A stopped machine is started after [measure] is told; with one that runs, `launch` tells it once
   * the browser limit has room.
   */
  private async podmanUp(agentId: string, measure: Measure): Promise<void> {
    // Once measured, it waits for setup only if Podman still needs it (needsSetup). Left waiting, the person's Install
    // started its running browser a second time, a failed setup showed over it, and Retry of a failure setup cannot fix
    // ran setup. Not before: a setup that ends during the measure still starts it.
    const availability = await this.deps.podman.available(measure.fresh ? 'always' : 'unlessReady')
      .finally(() => this.waiting.delete(agentId))
    if (availability.state === 'needs_setup') throw new PodmanError('needs_setup', 'Podman needs setup', undefined, availability.cause)
    if (availability.state !== 'ready' && availability.state !== 'stopped') throw new PodmanError(availability.state, `Podman is ${availability.state}`)
    if (availability.state === 'ready') return
    // The browser shows starting from here on: a machine's start can take minutes, and an agent's command never waits
    // for it.
    measure.measured()
    await this.deps.podman.startMachine()
  }

  /**
   * What runs, for the browser limit. A listing that fails after a start that may have read Podman's kept answer (not
   * `fresh`) may be Podman changed since: shown as Podman not answering, the agent was told to start a machine that had
   * been removed (e2e, #5080). Measured again, once, the failure names the fix Podman needs now.
   */
  private async listRunning(agentId: string, measure: Measure | undefined): Promise<string[]> {
    try {
      return await this.deps.containers.running()
    } catch (error) {
      if (!measure || measure.fresh) throw error
      await this.podmanUp(agentId, { ...measure, fresh: true })
      return await this.deps.containers.running()
    }
  }

  private needsSetup(agentId: string, cause?: SetupCause): void {
    // Setup took it, and the start it queued comes next: what a start ahead of that one found (a measure begun before
    // setup ended, say) is not shown. Put back in the wait, it was ready and still waiting: a later failed setup showed
    // over its running browser, and a later setup started it a second time (review, #5080).
    if (this.setupStarts.has(agentId)) return
    this.waiting.add(agentId)
    if (this.setupShown) this.set(agentId, this.setupShown)
    else if (!this.setupRunning) this.fail(agentId, 'needs_setup', undefined, cause)
  }

  private showSetup(shown: BrowserState): void {
    this.setupShown = shown
    for (const agentId of this.waiting) this.set(agentId, shown)
  }

  /** Auto is the proxy's exit zone, or the machine's. */
  private async timeZone(agentId: string, settings: BrowserSettings): Promise<string> {
    if (settings.timeZone) return settings.timeZone
    if (!settings.proxy) return this.deps.host.timeZone
    const exit = await this.deps.exitZone(settings.proxy)
    if (exit) return exit
    this.deps.log(`agent browser ${agentId}: the proxy's exit zone could not be looked up; using this machine's zone`)
    return this.deps.host.timeZone
  }

  /**
   * True when an exit was heard and Podman confirms the container stopped; then it is handled here. An exit a stop or a
   * delete came during is theirs: restarted, it started the browser again after the stop removed it, with `starting`
   * shown on the panel the person had just pressed Stop on (CLI 0.6.40, 2026-11-12).
   */
  private async exitSeen(agentId: string): Promise<boolean> {
    if (!this.died.delete(agentId)) return false
    const generation = this.generation(agentId)
    const code = await this.deps.containers.exitCode(agentId)
    if (this.generation(agentId) !== generation) return true
    if (code === null) return false
    // Nothing starts it while it is looked at, so an exit heard meanwhile is this one: handled again, it armed a second
    // restart whose lost first timer started the browser after a stop (review, 2026-11-12).
    this.died.delete(agentId)
    if (code === EXIT_PROFILE_UNWRITABLE) this.fail(agentId, 'profile_unwritable')
    else if (code === EXIT_PROXY_FAILED) this.fail(agentId, 'proxy_failed')
    else if (code === EXIT_DEVICE_FAILED) this.fail(agentId, 'device_failed')
    else this.restartLater(agentId, code)
    return true
  }

  private restartLater(agentId: string, code: number): void {
    const restart = this.restarts.get(agentId) ?? { count: 0, readyAt: null }
    if (restart.readyAt !== null && this.now() - restart.readyAt >= STEADY_MS) restart.count = 0
    if (restart.count >= MAX_RESTARTS) {
      this.deps.log(`agent browser ${agentId}: the browser exited (${code}) ${MAX_RESTARTS + 1} times in a row`)
      return this.fail(agentId, 'browser_stopped')
    }
    const delay = FIRST_RESTART_MS * 2 ** restart.count
    restart.count += 1
    restart.readyAt = null
    this.deps.log(`agent browser ${agentId}: the browser exited (${code}); starting it again in ${delay / 1000} s`)
    this.set(agentId, STARTING)
    // stop and delete clear it.
    restart.timer = setTimeout(() => void this.start(agentId), delay)
    this.restarts.set(agentId, restart)
  }

  /** The volume of the agent's own profile, and no other: none when its id names a browser that went with its pane. */
  private async remove(agentId: string): Promise<void> {
    const profile = this.profile(agentId)
    if (profile !== null) await this.deps.containers.remove(profile)
    this.deps.state.update(s => {
      delete s.browsers[agentId]
      // The agent is gone: nobody is left owing or owed its ready line (notices.ts), and nothing of it is on or held.
      delete s.told?.[agentId]
      delete s.on?.[agentId]
      delete s.held?.[agentId]
      delete s.adopted?.[agentId]
      s.deleting = s.deleting.filter(id => id !== agentId)
    })
  }

  private forget(agentId: string): void {
    this.generations.set(agentId, this.generation(agentId) + 1)
    clearTimeout(this.restarts.get(agentId)?.timer)
    this.restarts.delete(agentId)
    this.waiting.delete(agentId)
    this.died.delete(agentId)
    // Its starts end without measuring: what waits for any of them reads the browser off now, not once the queue reaches
    // it. When only the newest settled, a command that waited for an older one, queued behind an image build, waited for
    // the build (review, #5080).
    for (const start of this.measures.get(agentId) ?? []) start.settle()
    if (this.states.delete(agentId)) this.deps.changed(agentId)
  }

  private generation(agentId: string): number {
    return this.generations.get(agentId) ?? 0
  }

  /** The newest start's own settle: `measured` reads it from now on, and a start before it settles its own. */
  private newestStart(agentId: string): () => void {
    let resolve!: () => void
    const done = new Promise<void>(settled => { resolve = settled })
    const start = {
      done,
      settle: () => {
        resolve()
        const starts = this.measures.get(agentId)
        if (starts?.delete(start) && starts.size === 0) this.measures.delete(agentId)
      },
    }
    const starts = this.measures.get(agentId) ?? new Set()
    this.measures.set(agentId, starts.add(start))
    return start.settle
  }

  /**
   * `kind`, a caught error's, is said in place of the state: a PodmanError's kind already names its state. `cause`, with
   * `needs_setup`: why Podman needs it.
   */
  private fail(agentId: string, error: string, kind?: string, cause?: SetupCause): void {
    const { platform } = this.deps.podman
    const machine = this.deps.podman.machineName()
    this.set(agentId, {
      state: 'failed',
      error,
      ...(cause ? { cause } : {}),
      ...(machine === null ? {} : { machine }),
      ...(platform === 'darwin' || platform === 'linux' ? { platform } : {}),
    })
    this.deps.measure(`agent_browser_failed_${error}`)
    this.deps.log(`agent browser ${agentId}: failed ${kind ? `· ${kind}` : `(${error})`}`)
  }

  private set(agentId: string, next: BrowserState): void {
    const shown = this.states.get(agentId)
    if (shown && sameState(shown, next)) return
    this.states.set(agentId, next)
    this.deps.changed(agentId)
  }

  private queue(agentId: string, work: () => Promise<void>): Promise<void> {
    return this.inQueues([agentId], work).catch((error: unknown) => {
      this.deps.log(`agent browser ${agentId}: its queued work failed · ${errorKind(error)}`)
    })
  }

  /**
   * [work] runs once everything already asked for each of [agentIds] has ended, and each one's later work waits for
   * it; its own outcome is returned. Taken in every queue at once, so two works over the same agents never wait for
   * each other.
   */
  private inQueues<T>(agentIds: string[], work: () => Promise<T>): Promise<T> {
    const result = Promise.all(agentIds.map(agentId => this.queues.get(agentId))).then(work)
    const ended = result.then(() => {}, () => {})
    for (const agentId of agentIds) this.queues.set(agentId, ended)
    void ended.then(() => {
      for (const agentId of agentIds) if (this.queues.get(agentId) === ended) this.queues.delete(agentId)
    })
    return result
  }
}
