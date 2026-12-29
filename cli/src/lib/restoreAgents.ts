/**
 * Bring registered agents back after their tmux panes died with the daemon down — a reboot, a
 * `tmux kill-server`, a pane closed by hand.
 *
 * The registry outlives the tmux server: it still knows each agent's id, engine, cwd, session and
 * launch shape. This recreates a pane for every agent whose pane is gone, launches the same engine
 * there — resuming its engine session when it has one — and keeps the SAME agentId, so a desktop
 * tile that remembered the agent attaches to it again without anyone recreating anything.
 *
 * Dependency-injected like restartAgent.ts: cli.ts owns the tmux, registry and reconciler wiring,
 * and this owns the ordering, which is the part worth testing without a daemon:
 *
 *   1. Missing panes are allocated as waiting shells, then their routes commit synchronously together.
 *      A new tmux server hands out
 *      pane ids from `%0` again, so a restored pane's id can equal another stale row's dead pane —
 *      and `registry.save()` evicts whichever row loses that collision. Deferring the save until
 *      safe route assignments have been checked is what keeps the second row alive. Failed allocations
 *      never make another row surrender its route; all such conversations remain held.
 *   2. The new route is HELD in the reconciler until the engine process is bound here. Otherwise the
 *      reconciler's discovery half sees an unclaimed engine process and mints a fresh agentId for it.
 *   3. The settled process and ready state are published durably before the terminal hold releases.
 *      Discovery can then attach and announce the verified owner.
 *
 * A grid agent comes back onto its grid: the registry kept the launch it was created or retargeted
 * with (`gridLaunch`, credential included), and `buildLaunch` turns that back into the same env and
 * argv `agent_create` used. A row that only knows WHERE it pointed (`grid` without `gridLaunch`,
 * written before the credential was persisted) is not relaunched — on the engine's own login it would
 * spend the wrong account while looking identical — and is marked so the app can say why.
 *
 * A launch that asks a service for its part (`needs`: a grid's or a saved API's, from models) is never waited
 * on at boot (`defer`): the agent is HELD, in a pane of its own that says what it waits for, and a later pass
 * (`only`, core/agents/heldLaunches.ts) launches it there once the core is up and the service can be asked. A
 * service that cannot be asked holds the agent the same way, and every agent after it in that pass that
 * needs the same service, unasked: one pass waits on a service at most once. Held is never failed: the next
 * restore tries again, and discovery keeps the agent, whose pane is alive.
 */

import { isTerminalEngine, type AgentEngine } from '../engines/types.js'
import { launchedGrid, type GridAssignment } from './gridAssignmentWire.js'
import type { LaunchOverrides } from './launchOverrides.js'
import { guardHeld, heldFirstLaunch, matchesLaunchReceipt, pendingHome, RegistryOwnershipChanged, type AgentLaunch, type LaunchPublication, type PaneLaunch, type ProcessIdentity, type RegisteredSession, type RegistryAuthority, type registry } from './registry.js'
import { IdentityReadUnavailable } from '../engines/kit/identityScan.js'
import { PANE_CHANGED, type TerminalDispatchControl, type TerminalRuntimeRef } from './terminalTypes.js'
import { windowsHeldPaneArgv, type WindowsPaneLaunch } from './windows/engineStart.js'
import type { NativeLaunch } from '../engines/nativeLaunch.js'
import { processAmong, sameProcessIdentity, sameTerminalPlacement, terminalInstanceId, terminalRouteKey } from './terminalRuntime.js'
import { resumesConversation } from './resumeCapability.js'
import { holdsLaunch } from './resumeStoppedAgent.js'
import { codeOrLength, errorKind, sid } from './log.js'
import { publishEngine } from './paneEngineProcess.js'
import { engineEnded } from './restartAgent.js'
import { STARTING_AGAIN, supportsNativeFork } from './engineLaunch.js'
import { externalResumePending } from './externalResume.js'

export interface RestoreLaunch {
  nativeToken?: string
  current?(): boolean
  argv: string[]
  env?: Record<string, string>
  /** Windows: the folder the engine starts in and the shell its pane becomes after it (lib/windows/engineStart.ts
   *  `windowsPaneLaunch`); elsewhere the launch script enters the folder and hands the pane on itself. */
  paneLaunch?: WindowsPaneLaunch
  /** Built with `prepare: false` (a move, hostMove/moveAgent.ts): what the build left out, and what it was built with,
   *  so the caller prepares and relaunches with the same overrides once the engine has stopped, without asking the
   *  grid or the Store again. */
  deferred?: DeferredLaunch
  /** The first task an engine takes typed, not in argv (engineLaunch.ts `typedFirstPrompt`): committed to the row with
   *  the dispatch (registry.ts `beginExternalDispatch`), so the bind pass types it once the pane is ready. */
  firstTask?: string
  /** The grid this launch puts its engine on (`launchedGrid`), written on the row with the process it starts: null
   *  on the engine's own login. Absent from a pane that only waits, which starts no engine. */
  grid?: GridAssignment | null
  /** The home this launch puts its engine in, where it is not the row's: written with that process too. Left as it was, the
   *  row named a folder no list has, and the agent was on no account (#6416). */
  home?: PaneLaunch['home']
}

export interface DeferredLaunch {
  /** The conversation's resume preparation, when it resumes one, and the row's grid web search. Rejects when the
   *  conversation could not be prepared. [waiting]: whether its caller still waits for it; once not, the history is left
   *  as it is (a move's step is bounded, hostMove/moveAgent.ts). */
  prepare(waiting?: () => boolean): Promise<void>
  /** The overrides (`relaunchOverrides`) and the permission (`downgradedPermission`) the launch was built with. */
  overrides: LaunchOverrides
  permission: { permissionMode?: string | null; bypassPermission?: boolean }
}

/** The launch, why there is none, or the service its launch asks that could not be asked (`held`). */
export type RestoreLaunchResult = RestoreLaunch | { cancelled: true } | { error: string; detail: string } | { held: string; detail?: string; holdScope?: 'workspace' }

/** What a held agent's row says: the service it waits for, and why, in the words its pane shows. */
export function heldLaunch(service: string, label = service === 'models' ? 'the models service' : service === 'store' ? 'the Store' : service): AgentLaunch {
  return { state: 'held', service, detail: `Waiting for ${label}. This harness starts by itself once ${label} is running.` }
}

/** The row knows it was on a grid but not how to get back there. */
export const GRID_CREDENTIAL_REQUIRED = 'GRID_CREDENTIAL_REQUIRED'

/** A launch the guard held that cannot start again: the person's way out, the one they would take anyway. */
export const DID_NOT_START = { error: 'ENGINE_DID_NOT_START', detail: 'This harness did not start. Close it and open a new one.' } as const

/** Whether a first launch's request can be rebuilt from what its row names: the receipt that made it (`creationId`),
 *  and for a fork an engine with a native fork and the session it forked. */
export function firstLaunchRebuildable<T extends Pick<RegisteredSession, 'creationId' | 'forkedFrom' | 'engine'>>(row: T): row is T & { creationId: string } {
  const fork = row.forkedFrom
  // A handoff fork's first prompt was composed from its source at fork time and kept nowhere.
  return !!row.creationId && (!fork || (supportsNativeFork(row.engine) && !!fork.sessionId))
}

/** What a first launch's pane is opened with, and whether its dispatch asks only whose it is ([guarded]): the guard in the
 *  pane compares the same evidence right before the engine, and a launch it holds starts again from its request, where a
 *  dispatch refused once its receipt was claimed never did (#6146). Windows has no guard in the pane: a launch whose
 *  evidence changed since [argv] was built opens the held pane, and nothing is built here, which could be refused. */
export function firstDispatch(row: Pick<RegisteredSession, 'creationId' | 'forkedFrom' | 'engine'>, native: Pick<NativeLaunch, 'executable' | 'current' | 'token'> | undefined, argv: string[]): { argv: string[]; guarded: boolean } {
  if (!native?.executable) return { argv, guarded: false }
  const held = process.platform === 'win32' && !native.current()
  return { argv: held ? windowsHeldPaneArgv(STARTING_AGAIN, native.token) : argv, guarded: firstLaunchRebuildable(row) && (process.platform !== 'win32' || held) }
}

/** The folders the start's one look asks (Windows): not of a row the restore leaves (a guest's, a failed one) or holds
 *  without checking its folder (a pending adoption, held for search): two on computers that do not answer took both
 *  slots at every start (2026-12-02). */
export function restoredFolders(rows: readonly RegisteredSession[]): Array<string | null> {
  return rows.filter(row => !row.guest && row.launch?.state !== 'failed' && !externalResumePending(row.externalResume)).map(row => row.cwd)
}

/** The launch a row gets once its pane is seen to be the guard's held shell under [nativeToken]: held, to start again,
 *  for a conversation (it resumes) and for a first launch whose request can be rebuilt; else the failed state. The held
 *  shell proves no engine ran under that token (2026-11-25). */
export function guardHold(row: RegisteredSession, nativeToken: string): Extract<AgentLaunch, { state: 'held' }> | { state: 'failed' } & typeof DID_NOT_START {
  return row.sessionId || firstLaunchRebuildable(row)
    ? { state: 'held', service: 'native', nativeToken, startsAgain: true, detail: STARTING_AGAIN } : { state: 'failed', ...DID_NOT_START }
}

/** What 0.6.86 and older saved on a launch the guard held, each once its pane was seen to be the held shell, before
 *  `startsAgain` marked such a hold. No current code writes them. */
const LEGACY_HELD_DETAILS: ReadonlySet<string> = new Set([
  'Waiting to confirm the engine executable and native hooks.',
  'The engine did not start because its executable or native hooks changed. The original launch is held for recovery.',
])

/** A first launch 0.6.86 or older held for the guard. By its words, not its shape: current code still holds a first
 *  launch with a native token and no mark on purpose (newPane.ts), and that one stays held. */
export function legacyNativeHold(row: RegisteredSession): boolean {
  const launch = row.launch
  return launch?.state === 'held' && launch.service === 'native' && !!launch.nativeToken && !launch.startsAgain
    && !row.sessionId && LEGACY_HELD_DETAILS.has(launch.detail)
}

export interface RestoreAgentsDeps {
  /** Whether restore can rebuild and relaunch a pane on [runtime]'s backend: one that respawns in place
   *  (`canRestart`). Left out: tmux's alone, as before any other backend could. */
  restorable?: (runtime: TerminalRuntimeRef) => boolean
  /** Fresh inventory for each boot/held pass; no tmux snapshot survives a restore. */
  survey?: () => Pick<RestoreAgentsDeps, 'livePane' | 'liveProcess'>
  /** Stop/restart own the agent from the moment their job begins, before the registry changes. */
  cancelled?: (agentId: string) => boolean
  revision?: (agentId: string) => number
  /** Stop joins only this short dispatch/commit phase. Never wrap service preparation in it. */
  paneOperation?: <T>(agentId: string, operation: () => Promise<T>) => Promise<T>
  /** A missing-pane group reserves every possible stale route owner until its synchronous commit. */
  paneBusy?: (agentId: string) => boolean
  paneAllocations?: <T>(agentIds: readonly string[], operation: () => Promise<T>) => Promise<T>
  retainStopped?: (entry: RegisteredSession, paneAlive: boolean, authority?: RegistryAuthority) => Promise<LaunchPublication>
  /** Keeps a conversation the restore had to leave for a new one as a stopped harness (keepAbandonedConversation.ts). */
  keepAbandoned?: (left: RegisteredSession) => void

  registry: {
    confirmLaunch: typeof registry.confirmLaunch
    confirmEngineExit: typeof registry.confirmEngineExit
    beginNativeDispatch: typeof registry.beginNativeDispatch
    list(): RegisteredSession[]
    byAgent(agentId: string): RegisteredSession | undefined
    transaction<T>(apply: () => T | Promise<T>): Promise<T>
    clearProcessIdentity(agentId: string): boolean
    setActive(agentId: string, active: boolean): boolean
    updateRuntimes(agentId: string, runtimes: readonly TerminalRuntimeRef[], primaryRuntimeKey?: string): boolean
    setLaunch(agentId: string, launch: AgentLaunch): RegisteredSession | null
    beginExternalDispatch?(agentId: string, firstTask?: string, authority?: { current?: () => boolean }): Promise<RegisteredSession | null>
    /** A relaunch never says the gateway (the engine's hook or argv does); its grid is its launch's. */
    updateProcessIdentity(agentId: string, processIdentity: ProcessIdentity, gateway?: undefined, grid?: GridAssignment | null): boolean
    confirmSessionUnbound: typeof registry.confirmSessionUnbound
    inheritName(fromSessionId: string, toSessionId: string): void
  }
  /**
   * Whether the row's PANE is still there — a live pane in a session this daemon created. Every
   * pane is a shell with the engine inside it, so a pane can outlive its engine: that is a terminal
   * (a bare one has no engine process to find at all), not a pane to rebuild. Optional so a caller
   * without tmux inventory (tests) treats a pane with no engine process as gone. `'unknown'` when the
   * inventory could not be read.
   */
  waitingPane?: (runtime: TerminalRuntimeRef, token: string) => Promise<boolean | 'unknown'>
  /** [waiting]: the agent that waits there. Only while it is a waiting shell on that agent's server, where these are known. */
  livePane?: (runtime: TerminalRuntimeRef, waiting?: string) => Promise<boolean | 'unknown'>
  /** The engine process still running in this row's pane, or the process the row recorded when it still runs there
   *  under another name (`terminalSurvey`); null when tmux does not know the pane at all — including when no tmux
   *  server is running — or the pane has become something else. `'unknown'` when tmux or `ps` could not be asked. */
  liveProcess: (entry: RegisteredSession, runtime: TerminalRuntimeRef) => Promise<ProcessIdentity | null | 'unknown'>
  /** The pane's launch — engine argv plus whatever puts it back on its grid / profile. A grid the
   *  machine cannot honour (unsupported engine, tmux too old, config dir unwritable) is a refusal. */
  /** [opts.prepare] false builds the launch without the writes it makes for it (the conversation's resume preparation,
   *  the row's grid web search): a caller that builds it while the engine still runs does them itself once it has
   *  stopped (hostMove/moveAgent.ts). */
  buildLaunch: (entry: RegisteredSession, opts: { resumeSessionId?: string; current(): boolean; prepare?: false }) => Promise<RestoreLaunchResult>
  createPane: (entry: RegisteredSession, launch: RestoreLaunch, control?: TerminalDispatchControl) => Promise<
    | { ok: true; runtime: TerminalRuntimeRef }
    | { ok: false; reason: string }
  >
  /** `tmux respawn-pane` over the restored pane — the resume → fresh fallback. Only on the server the agent's pane is on,
   *  where that is known, and only in one started as [control] `expects`. Its `reason` is PANE_CHANGED where the pane is not that one. */
  respawn: (runtime: TerminalRuntimeRef, launch: RestoreLaunch, control: TerminalDispatchControl, agentId: string) => Promise<{ ok: boolean; reason?: string }>
  /** A pane was rebuilt on this conversation: its engine is a new one (core/transcripts/relaunch.ts). */
  engineStarted?: (sessionId: string) => void
  /** One probe of the pane for a recognizable engine process. */
  probeProcess: (runtime: TerminalRuntimeRef, engine: AgentEngine, agentId: string) => Promise<ProcessIdentity | null>
  /** `'gone'` when tmux no longer knows the pane, `'unknown'` when it could not be asked (`tmuxPaneState`).
   *  `engineExit` set: the engine left and the pane is a shell now (`ENGINE_EXIT_PANE_OPTION`), which for
   *  a restore is the same news as `dead`. */
  paneState: (runtime: TerminalRuntimeRef, agentId: string) => Promise<{ dead: boolean; engineExit?: number | null } | 'gone' | 'unknown'>
  clearRemainOnExit: (runtime: TerminalRuntimeRef, agentId: string, current?: () => boolean) => Promise<void>
  holdRoute: (routeKey: string, autoReleaseMs: number) => void | (() => void)
  releaseRoute: (routeKey: string) => void
  triggerHint: (runtime: TerminalRuntimeRef, engine: AgentEngine) => Promise<void>
  log: (message: string) => void
  /** The service a launch of this row asks for its part (a grid's or a saved API's: `models`), or null. */
  needs?: (entry: RegisteredSession) => string | readonly string[] | null
  /** Boot: hold every row whose launch asks a service rather than ask it now (`heldLaunch`). */
  defer?: boolean
  /** Restore only these agents, every other row as it is: a pass over the held ones. */
  only?: ReadonlySet<string>
  /** What a held agent's pane runs while it waits: the reason, and nothing else. */
  waitingLaunch?: (entry: RegisteredSession, launch: Extract<AgentLaunch, { state: 'held' }>) => RestoreLaunch
  /** Close a held agent's pane, its waiting shell under [token] where it has one, whose launch then failed: it would
   *  otherwise go on saying it waits. While [current]: the row is that failed one still. */
  killPane?: (runtime: TerminalRuntimeRef, agentId: string, current: () => boolean, token?: string) => Promise<void>
  /** The held passes, asked to try that agent again: the guard held its launch (`guardHold`), and nothing else wakes
   *  a hold seen outside a pass (core/agents/heldLaunches.ts). */
  startAgain?: (agentId: string) => void
  /** How long a restored pane may take to show an engine process. Default matches `agent_create`. */
  budgetMs?: number
  /** How long the engine must stay up after appearing before the pane is handed over. */
  settleMs?: number
  /** The waits between asking a survey probe again (`SURVEY_RETRY_MS`). */
  surveyRetryMs?: readonly number[]
  sleep?: (ms: number) => Promise<void>
}

export interface RestoreSummary {
  /** Core contention, not a service outage: retry after a short delay without another ready notice. */
  retry?: true
  /** Agents whose pane was recreated; their engine process is bound in the background. */
  restored: string[]
  skipped: Array<{ agentId: string; reason: string }>
  /** [code] is what a log says of the failure (a fixed code, or the launch's own error code), [reason] what a person is
   *  shown: a pane's refusal or a launch's detail, which can name the person's folders. */
  failed: Array<{ agentId: string; code: string; reason: string }>
  /** Agents held for a service their launch asks (`heldLaunch`), each in a pane that says so. */
  held: string[]
  /** Agents left as they were because tmux or `ps` could not say whether their pane or engine lives.
   *  Discovery must not retire them this boot: a pane restore never looked at is not one that closed. */
  unsurveyed: string[]
}

/** The waits between asking again when the survey's probes could not answer: about 8 s in all, the
 *  longest a held event loop is expected to keep their answers unread (e2e/stall.e2e.ts). */
export const SURVEY_RETRY_MS: readonly number[] = [250, 500, 1_000, 2_000, 4_000]

class Unsurveyed extends Error {}

/** A probe asked again while it answers `'unknown'`; still unknown after the last wait, the row is left
 *  alone. Restore is the one place a wrong "gone" is paid for at once: it archives a running agent,
 *  or opens a second pane resuming the conversation the first is still in. The waits are spent once
 *  per restore: tmux or `ps` still failing after them is broken, not held, and every row asked after
 *  that is left alone at once rather than holding the app's "starting" screen for 8 s a row. */
async function surveyed<T>(deps: RestoreAgentsDeps, patience: { left: boolean }, probe: () => Promise<T | 'unknown'>): Promise<T> {
  const sleep = deps.sleep ?? defaultSleep
  let answer = await probe()
  for (const ms of patience.left ? deps.surveyRetryMs ?? SURVEY_RETRY_MS : []) {
    if (answer !== 'unknown') return answer
    await sleep(ms)
    answer = await probe()
  }
  if (answer !== 'unknown') return answer
  patience.left = false
  throw new Unsurveyed('tmux or ps could not say whether its pane or engine is alive')
}

/** One backend's harness panes, for a survey: tmux's whitelist (`listTmuxPanes`), the pty host's own panes. */
export type SurveyListing = { ok: true; panes: ReadonlyArray<TerminalRuntimeRef & { server?: string; waiting?: boolean }> } | { ok: false }

/**
 * The survey's two questions, each asked of the runtime's own backend: one pane listing per backend for the whole
 * survey, read again only after a read that failed, and the engine in a pane as `lookupPaneEngineProcess` finds it.
 * A pane counts only on its own backend: `%3` on tmux is not `%3` on the pty host.
 * A pane with no engine in it but the process the agent was bound to still counts as running: a wrapper that `exec`s
 * keeps its pid and start under another name, and a daemon that restarted while the pane held only `unshare` would
 * archive a running agent, as two passes of the reconciler did on lamp-9adf (2026-11-13, #4259).
 */
export function terminalSurvey(
  listPanes: (runtime: TerminalRuntimeRef) => Promise<SurveyListing>,
  lookup: (runtime: TerminalRuntimeRef, engine: AgentEngine) => Promise<
    { ok: true; identity: ProcessIdentity } | { ok: false; unknown: boolean; paneProcesses?: readonly ProcessIdentity[] }
  >,
  serverOf: (agentId: string, runtime: TerminalRuntimeRef) => string | undefined = () => undefined,
): Pick<RestoreAgentsDeps, 'livePane' | 'liveProcess'> {
  const inventories = new Map<string, Promise<SurveyListing>>()
  return {
    livePane: async (runtime, waiting) => {
      // One inventory per backend for the whole restore, not one `tmux list-panes` per row: this runs between
      // the control port binding and the first reconcile pass, i.e. on the app's "starting" screen.
      const backend = terminalInstanceId(runtime)
      let inventory = inventories.get(backend)
      if (!inventory) { inventory = listPanes(runtime); inventories.set(backend, inventory) }
      const read = await inventory
      if (!read.ok) { inventories.delete(backend); return 'unknown' }
      // Only a harness pane counts (the inventory is already that whitelist): a new tmux server hands
      // out `%N` from zero again, and a stale id can name somebody's own shell. An
      // agent that waits counts only in a waiting shell, on its own server.
      const pane = read.panes.find((pane) => sameTerminalPlacement(pane, runtime))
      if (!pane || waiting === undefined) return !!pane
      const own = serverOf(waiting, runtime)
      return pane.waiting !== false && (!own || !pane.server || pane.server === own)
    },
    liveProcess: async (entry, runtime) => {
      const found = await lookup(runtime, entry.engine)
      if (found.ok) return found.identity
      if (found.unknown) return 'unknown'
      return processAmong(entry.processIdentity, found.paneProcesses) ? entry.processIdentity : null
    },
  }
}

const DEFAULT_BUDGET_MS = 10 * 60_000
const DEFAULT_SETTLE_MS = 10_000
const SETTLE_POLL_MS = 500
const HOLD_SLACK_MS = 30_000

const tmuxOnly = (runtime: TerminalRuntimeRef): boolean => runtime.backend === 'tmux'

/** The runtime restore rebuilds [entry] on: its tmux pane first, as before any other backend could restore, then
 *  its others in row order; only one on a backend restore can drive (`restorable`). */
export function restoreRuntimeOf(entry: { readonly runtimes: readonly TerminalRuntimeRef[] }, restorable: (runtime: TerminalRuntimeRef) => boolean = tmuxOnly): TerminalRuntimeRef | null {
  const ordered = [...entry.runtimes].sort((a, b) => Number(b.backend === 'tmux') - Number(a.backend === 'tmux'))
  return ordered.find(restorable) ?? null
}

/** The token of the shell [entry] waits in (`waitingLaunch`), if it has one. */
const waitingToken = (entry: RegisteredSession): string | undefined =>
  entry.externalResume?.token ?? (entry.launch?.state === 'held' ? entry.launch.nativeToken : undefined)

/** A service or tmux answer cannot act on a newer binding, launch, route or in-progress Stop. */
function restoreOwner(deps: RestoreAgentsDeps, entry: RegisteredSession, committing = false): () => boolean {
  // `ready` reads as no launch, as in the registry's `launchIdentity`.
  const identity = (row: RegisteredSession | undefined) => row && JSON.stringify([
    row.registeredAt, row.boundAt, row.sessionId, row.engine, row.cwd, row.dsh, row.dshRuntime,
    row.runtimes.map(terminalRouteKey).sort(), row.launch?.state === 'ready' ? undefined : row.launch, row.externalResume,
  ])
  const owned = identity(entry)
  const revision = deps.revision?.(entry.agentId)
  return () => identity(deps.registry.byAgent(entry.agentId)) === owned
    && (committing || (!deps.cancelled?.(entry.agentId) && deps.revision?.(entry.agentId) === revision))
}

/** A successful dispatch commits before a joining Stop captures its target. Other ownership changes still win. */
async function inPane<T>(deps: RestoreAgentsDeps, entry: RegisteredSession, current: () => boolean,
  work: (owns: () => boolean) => Promise<T>, cancelled: T): Promise<T> {
  const run = async () => {
    if (!current()) return cancelled
    return work(restoreOwner(deps, deps.registry.byAgent(entry.agentId)!, !!deps.paneOperation))
  }
  return deps.paneOperation ? deps.paneOperation(entry.agentId, run) : run()
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/** Watch a pane whose engine just appeared: 'settled' once it has stayed up for `settleMs`, 'gone' the
 *  moment tmux reports it dead or forgotten. A read that could not answer is no news: the relaunch it
 *  used to set off killed a resumed engine that was working, and started its conversation over. */
async function waitForSettle(deps: RestoreAgentsDeps, runtime: TerminalRuntimeRef, agentId: string, settleMs: number): Promise<'settled' | 'gone'> {
  const sleep = deps.sleep ?? defaultSleep
  const until = Date.now() + settleMs
  while (Date.now() < until) {
    await sleep(Math.min(SETTLE_POLL_MS, until - Date.now()))
    if (engineEnded(await deps.paneState(runtime, agentId))) return 'gone'
  }
  return 'settled'
}

interface MissingPane {
  entry: RegisteredSession
  runtime: TerminalRuntimeRef
  alive?: true
  current: () => boolean
}

/** Allocate waiting shells before a held pass asks services. Recycled pane IDs are committed as one
 * synchronous set, never by saving a partial permutation over another row's stale route. */
async function allocateWaitingPanes(deps: RestoreAgentsDeps, missing: MissingPane[], summary: RestoreSummary): Promise<void> {
  const needed = missing.filter(item => !item.alive)
  if (!needed.length) return
  // An outside-selection row can still own a recycled ID. Stop and hook admission join the same
  // group for all these rows; unrelated durable registry writes are never held back while tmux runs.
  const ids: string[] = []
  for (const row of deps.registry.list()) {
    const runtime = restoreRuntimeOf(row, deps.restorable)
    if (runtime && (!deps.livePane || await deps.livePane(runtime) !== true)) ids.push(row.agentId)
  }
  for (const item of needed) if (!ids.includes(item.entry.agentId)) ids.push(item.entry.agentId)
  if (ids.some(id => deps.paneBusy?.(id))) {
    summary.retry = true
    for (const item of needed) missing.splice(missing.indexOf(item), 1)
    return
  }
  const waiting = (entry: RegisteredSession): Extract<AgentLaunch, { state: 'held' }> => {
    if (entry.launch?.state === 'held') return entry.launch
    const needs = deps.needs?.(entry)
    const service = deps.defer ? typeof needs === 'string' ? needs : needs?.[0] : null
    return service ? heldLaunch(service) as Extract<AgentLaunch, { state: 'held' }>
      : { state: 'held', service: 'core', detail: 'Restoring this harness.' }
  }
  const work = async () => {
    const created = new Map<MissingPane, { runtime: TerminalRuntimeRef; owns: () => boolean }>()
    let next = 0
    const worker = async () => {
      while (next < needed.length) {
        // Stop bounds its join to commands already in flight, not N serial tmux timeouts.
        if (ids.some(id => deps.cancelled?.(id))) { summary.retry = true; return }
        const item = needed[next++]
        if (!item.current()) continue
        const owns = restoreOwner(deps, item.entry, true)
        const launch = waiting(item.entry)
        const allocated = await deps.createPane(item.entry, deps.waitingLaunch?.(item.entry, launch) ?? { argv: [] }, { current: item.current })
          .catch(error => ({ ok: false as const, reason: error instanceof Error ? error.message : String(error) }))
        if (!allocated.ok) {
          if (owns()) summary.failed.push({ agentId: item.entry.agentId, code: 'WAITING_PANE_FAILED', reason: allocated.reason })
          continue
        }
        created.set(item, { runtime: allocated.runtime, owns })
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, needed.length) }, worker))
    const safe = new Map([...created].filter(([, result]) => result.owns()))
    // Fixed point: A cannot take B's old route when B cannot move because C's allocation failed.
    // Include outside-selection rows and duplicate replies; no asynchronous work follows this read.
    const rows = deps.registry.list()
    const proposed = [...safe.values()].map(value => terminalRouteKey(value.runtime))
    let changed = true
    while (changed) {
      changed = false
      for (const [item, result] of safe) {
        const key = terminalRouteKey(result.runtime)
        const duplicate = proposed.filter(route => route === key).length > 1
        const blocked = rows.some(row => row.agentId !== item.entry.agentId && row.runtimes.some(route => terminalRouteKey(route) === key)
          && ![...safe.keys()].some(other => other.entry.agentId === row.agentId))
        if (duplicate || blocked) { safe.delete(item); changed = true }
      }
    }
    await deps.registry.transaction(() => {
      for (const [item, result] of safe) {
        deps.registry.updateRuntimes(item.entry.agentId, [result.runtime], terminalRouteKey(result.runtime))
        deps.registry.setLaunch(item.entry.agentId, waiting(item.entry))
      }
    })
    for (const item of needed) {
      const accepted = safe.get(item)
      const row = deps.registry.byAgent(item.entry.agentId)
      if (accepted && row) {
        item.entry = { ...row }
        item.runtime = accepted.runtime
        item.alive = true
        item.current = restoreOwner(deps, item.entry)
      } else {
        const allocated = created.get(item)
        if (allocated) deps.log(`[restore] agent ${item.entry.agentId} · waiting pane ${allocated.runtime.paneId} could not be committed without changing another owner; left intact for review`)
        missing.splice(missing.indexOf(item), 1)
        if (item.current()) {
          const reason = allocated ? `Waiting for safe pane recovery. Pane ${allocated.runtime.paneId} could not be assigned without changing another harness; it was left intact for review.`
            : 'Waiting for pane recovery. The pane could not be allocated yet.'
          // A launch the guard held keeps its words: it still starts again by itself.
          deps.registry.setLaunch(item.entry.agentId, guardHeld(item.entry) ? waiting(item.entry) : { ...waiting(item.entry), detail: reason })
          summary.held.push(item.entry.agentId)
        }
      }
    }
  }
  if (deps.paneAllocations) await deps.paneAllocations(ids, work)
  else await work()
}

/**
 * Recreate every missing pane, then return. Binding each pane's engine process continues in the
 * background; the summary says which agents that is happening for.
 */
export async function restoreAgents(input: RestoreAgentsDeps): Promise<RestoreSummary> {
  const deps = { ...input, ...input.survey?.() }
  const summary: RestoreSummary = { restored: [], skipped: [], failed: [], held: [], unsurveyed: [] }
  const patience = { left: true }
  /** `alive`: a held agent's waiting pane, which its launch goes into rather than a new one. */
  const missing: MissingPane[] = []
  /** The guard's hold on [entry] under [nativeToken], and the held passes asked to try it again; or the failed state,
   *  whose words say what to do, and null. */
  const markGuarded = (entry: RegisteredSession, nativeToken: string): RegisteredSession | null => {
    const launch = guardHold(entry, nativeToken)
    const row = deps.registry.setLaunch(entry.agentId, launch)!
    if (launch.state === 'failed') {
      summary.failed.push({ agentId: entry.agentId, code: launch.error, reason: launch.detail })
      deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · failed · ${launch.error}`)
      return null
    }
    deps.startAgain?.(entry.agentId)
    return row
  }
  /** [entry]'s pane is seen to be the guard's held shell under [nativeToken]: it starts again there, or fails. */
  const heldByGuard = (entry: RegisteredSession, runtime: TerminalRuntimeRef, nativeToken: string): void => {
    const row = markGuarded(entry, nativeToken)
    if (!row) return
    const copy = { ...row }
    missing.push({ entry: copy, runtime, alive: true, current: restoreOwner(deps, copy) })
  }
  /** [entry], still this pass's, whose pane could not be read. A row 0.6.86 or older held for the guard gets the guard's
   *  hold all the same: no pass would try it again otherwise (`legacyNativeHold`), and its held passes never relaunch
   *  into a pane they cannot read. */
  const unread = (entry: RegisteredSession): void => {
    const launch = entry.launch
    if (legacyNativeHold(entry) && launch?.state === 'held' && !markGuarded(entry, launch.nativeToken!)) return
    summary.unsurveyed.push(entry.agentId)
  }

  // Per row, because a survey that gives up on the first bad one gives up on every row behind it —
  // one pane whose `tmux list-panes` timed out, or one archive that could not be written, and the
  // whole desk comes back empty. A row that cannot be surveyed is reported and the rest go on.
  for (const saved of deps.registry.list()) {
   const entry = { ...saved }
   if (deps.only && !deps.only.has(entry.agentId)) continue
   const current = restoreOwner(deps, entry)
   if (!current()) {
     if (entry.launch?.state === 'held') summary.retry = true
     continue
   }
   try {
    const runtime = restoreRuntimeOf(entry, deps.restorable)
    if (entry.externalResume?.phase === 'cancelled') { summary.skipped.push({ agentId: entry.agentId, reason: 'external adoption cancelled' }); continue }
    // A guest's harness ran as the guest's own OS user (core/agents/guestCreate.ts). Rebuilt here it would run
    // as the owner, with the owner's keys: it is left stopped, and the guest starts a new one.
    if (entry.guest) { summary.skipped.push({ agentId: entry.agentId, reason: 'a guest\'s harness' }); continue }
    if (!runtime) { summary.skipped.push({ agentId: entry.agentId, reason: 'no tmux pane' }); continue }
    if (entry.launch?.state === 'failed') { summary.skipped.push({ agentId: entry.agentId, reason: 'last launch failed' }); continue }
    // Held: its pane, alive, runs no engine on purpose, so it is neither a stopped engine nor a terminal. Its
    // launch goes into that pane, or a new one if the pane went (a reboot).
    if (entry.launch?.state === 'held') {
      // A first launch/fork has no conversation to resume yet. Without the guard's proof (`startsAgain`) nothing says
      // its original prompt or fork argv never reached an engine: keep the explicit hold; a fresh launch is different work.
      // One 0.6.86 or older held for the guard has that proof in its words (`legacyNativeHold`), but no `startsAgain`:
      // every pass skipped it, and it stayed held for good. It gets the guard's hold on its first pass, its pane read
      // or not, and from then on #4604's bounds (core/agents/heldLaunches.ts: 10 holds or 15 minutes, then
      // DID_NOT_START).
      const legacy = legacyNativeHold(entry)
      const first = heldFirstLaunch(entry) || legacy
      const launchToken = entry.launch.nativeToken
      if (launchToken && !entry.sessionId && !first) {
        summary.skipped.push({ agentId: entry.agentId, reason: 'original native launch awaits recovery' })
        continue
      }
      // The guard's token is asked for below: a pane that is not its waiting shell may run its launch.
      const alive = deps.livePane ? await surveyed(deps, patience, () => deps.livePane!(runtime, launchToken ? undefined : entry.agentId)) : false
      const waiting = alive && launchToken ? await deps.waitingPane?.(runtime, launchToken) : undefined
      if (first && (!alive || waiting === false)) {
        // Its own held shell is the one pane it may start in, and the proof that its task reached no engine: gone, or
        // surely something else now, it did not start. Never a pane of the restore's: that would prove nothing.
        if (!current()) continue
        deps.registry.setLaunch(entry.agentId, { state: 'failed', ...DID_NOT_START })
        summary.failed.push({ agentId: entry.agentId, code: DID_NOT_START.error, reason: DID_NOT_START.detail })
        deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · failed · ${DID_NOT_START.error}`)
        continue
      }
      if (alive && launchToken && waiting !== true) {
        if (current()) unread(entry)
        continue
      }
      if (!current()) continue
      if (legacy) heldByGuard(entry, runtime, launchToken!)
      else missing.push({ entry, runtime, current, ...(alive ? { alive: true as const } : {}) })
      continue
    }
    // A pane is alive as long as tmux has it, whatever runs in it: every pane is a shell with the
    // engine inside, so an engine that exited while the daemon was down left a shell at its prompt
    // — exactly the exit the reconciler would have caught — and the row is put back to a terminal
    // here rather than a second pane being opened beside the first. A bare terminal has no engine
    // process to look for at all.
    const paneAlive = deps.livePane ? await surveyed(deps, patience, () => deps.livePane!(runtime)) : false
    if (!current()) continue
    // Of a restart the last core did not finish: discovery finds its engine, or its exit, as of any active row.
    if (paneAlive && entry.awaitsEngine) { deps.registry.setActive(entry.agentId, true); continue }
    if (paneAlive) {
      const engineLive = isTerminalEngine(entry.engine) ? null : await surveyed(deps, patience, () => deps.liveProcess(entry, runtime))
      if (!current()) continue
      if (engineLive) {
        // Still running. A row that lost its identity without losing its pane (a reboot the boot
        // clock misread; a tmux server that outlived the daemon) is re-identified right here, so the
        // reconciler adopts it by process instead of treating it as an unbound route.
        if (!entry.processIdentity) deps.registry.updateProcessIdentity(entry.agentId, engineLive)
      } else if (entry.launch?.state === 'starting' && entry.launch.nativeToken) {
        const waiting = await deps.waitingPane?.(runtime, entry.launch.nativeToken)
        if (!current()) continue
        // The guard held it before this core saw its pane.
        if (waiting === true) heldByGuard(entry, runtime, entry.launch.nativeToken)
        else {
          const route = terminalRouteKey(runtime)
          const release = deps.holdRoute(route, (deps.budgetMs ?? DEFAULT_BUDGET_MS) + HOLD_SLACK_MS) ?? (() => deps.releaseRoute(route))
          void watchRestoredPane(deps, entry, runtime, !!entry.sessionId, deps.budgetMs ?? DEFAULT_BUDGET_MS, current, release,
            { grid: launchedGrid(entry.gridLaunch) }, entry.launch.nativeToken)
        }
      } else if (entry.externalResume?.phase === 'admitted' && entry.launch?.state === 'starting') {
        // The dispatch journal precedes tmux. If its exact waiting shell remains, no engine ran;
        // otherwise an installer/engine may still be starting: observe it, never respawn over it.
        const waiting = await deps.waitingPane?.(runtime, entry.externalResume.token)
        if (!current()) continue
        if (waiting === true) {
          const row = deps.registry.setLaunch(entry.agentId, { state: 'held', service: 'search', detail: 'Restoring this conversation.' })!
          const copy = { ...row }
          missing.push({ entry: copy, runtime, alive: true, current: restoreOwner(deps, copy) })
        } else {
          const route = terminalRouteKey(runtime)
          const release = deps.holdRoute(route, (deps.budgetMs ?? DEFAULT_BUDGET_MS) + HOLD_SLACK_MS) ?? (() => deps.releaseRoute(route))
          void watchRestoredPane(deps, entry, runtime, true, deps.budgetMs ?? DEFAULT_BUDGET_MS, current, release,
            { grid: launchedGrid(entry.gridLaunch) })
        }
      } else if (!isTerminalEngine(entry.engine)) {
        if (deps.retainStopped) {
          const retained = await deps.retainStopped(entry, true, { current, refresh: async () => {
            if (await deps.liveProcess(entry, runtime)) throw new IdentityReadUnavailable('the previous engine is not confirmed stopped')
          } })
          if (retained.state !== 'confirmed') { summary.skipped.push({ agentId: entry.agentId, reason: 'engine exit publication is held' }); continue }
        }
        else {
          const publication = await deps.registry.confirmEngineExit(entry.agentId, 'shell', { current, refresh: async () => {
            if (await deps.liveProcess(entry, runtime)) throw new IdentityReadUnavailable('the previous engine is not confirmed stopped')
          } })
          if (publication.state !== 'confirmed' || !publication.entry) { summary.skipped.push({ agentId: entry.agentId, reason: 'engine exit publication is held' }); continue }
        }
        deps.log(`[restore] ${entry.engine} → terminal · agent ${entry.agentId} · its engine exited while the daemon was down`)
      }
      continue
    }
    if (entry.launch?.state === 'starting' && entry.launch.nativeToken && !entry.sessionId) {
      deps.registry.setLaunch(entry.agentId, { state: 'held', service: 'native', nativeToken: entry.launch.nativeToken,
        detail: 'The first launch was interrupted before its conversation was confirmed. The original request is held for recovery.' })
      summary.skipped.push({ agentId: entry.agentId, reason: 'original native launch awaits recovery' })
      continue
    }
    // A strict-resume row that was never CONFIRMED (its launch still `starting` when the daemon
    // died) goes back to the archive for an explicit Open: nothing proved the engine ever loaded
    // that conversation, and this pass has no way to ask. One that was confirmed — hook received,
    // engine bound, `launch: ready` — was a live agent like any other on the desk, and its tile
    // comes back the same way the others do: the exact resume below, never the fresh fallback
    // (`relaunchFresh` refuses it for a resume-only row). Measured: a harness opened from the
    // catalog, then `harness stop` + `tmux kill-server` + app relaunch — every other tile came
    // back, this one sat on "no verified terminal pane" with nothing to press.
    if (entry.resumeOnly && !entry.externalResume && entry.launch?.state !== 'ready' && deps.retainStopped) {
      const retained = await deps.retainStopped(entry, false, { current })
      if (retained.state !== 'confirmed') { summary.skipped.push({ agentId: entry.agentId, reason: 'engine exit publication is held' }); continue }
      summary.skipped.push({ agentId: entry.agentId, reason: 'saved conversation awaits explicit Open' })
      continue
    }
    // A terminal whose pane is gone comes back as a terminal — unless the engine typed into it keeps
    // its conversation on disk under a recorded id. Then the session did NOT go with the pane, and
    // the engine comes back resuming it, in a shell pane as before (it drops to that shell on exit).
    // Measured on Harness OS: OpenCode, which its welcome flow types into a terminal, came back from
    // every reboot as a bare prompt with the conversation unbound, while Claude came back. A resume
    // the engine refuses falls back to the shell, never a fresh engine (`relaunchFresh`).
    if (entry.terminalHost && !resumesConversation(entry.engine, entry.sessionId)) {
      if (!isTerminalEngine(entry.engine)) {
        const publication = await deps.registry.confirmEngineExit(entry.agentId, 'shell', { current, refresh: async () => {
          if (await deps.liveProcess(entry, runtime)) throw new IdentityReadUnavailable('the previous engine is not confirmed stopped')
        } })
        if (publication.state !== 'confirmed' || !publication.entry) { summary.skipped.push({ agentId: entry.agentId, reason: 'engine exit publication is held' }); continue }
      }
      const shell = deps.registry.byAgent(entry.agentId) ?? entry
      missing.push({ entry: { ...shell }, runtime, current: restoreOwner(deps, shell) })
      continue
    }
    const live = await surveyed(deps, patience, () => deps.liveProcess(entry, runtime))
    if (!current()) continue
    if (live) {
      // Still running. A row that lost its identity without losing its pane (a reboot the boot
      // clock misread; a tmux server that outlived the daemon) is re-identified right here, so the
      // reconciler adopts it by process instead of treating it as an unbound route.
      if (!entry.processIdentity) deps.registry.updateProcessIdentity(entry.agentId, live)
      continue
    }
    // A grid row without its launch: written before the credential was persisted, or a grid agent
    // discovery adopted from a pane the daemon never launched (it saw the endpoint, never the key).
    // Launching it on the engine's own login instead would spend the wrong account while looking
    // identical — refusing is the rule gridLaunch.ts already sets. Marked, not just skipped: the row
    // has no pane to come back to, and the app should be able to say why before discovery lets it go.
    if (entry.grid && !entry.gridLaunch) {
      const reason = 'grid agent; credential not persisted'
      summary.skipped.push({ agentId: entry.agentId, reason })
      deps.registry.setLaunch(entry.agentId, {
        state: 'failed',
        error: GRID_CREDENTIAL_REQUIRED,
        detail: `${entry.engine} was on a grid, but this machine no longer holds the credential to put it back there. Create it again from the app.`,
      })
      deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · skipped · ${reason}`)
      continue
    }
    missing.push({ entry, runtime, current })
   } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    if (error instanceof Unsurveyed) {
      if (current()) unread(entry)
      else summary.unsurveyed.push(entry.agentId)
    } else summary.failed.push({ agentId: entry.agentId, code: 'SURVEY_FAILED', reason })
    deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · could not be surveyed · ${errorKind(error)}`)
   }
  }
  if (!missing.length) return summary
  await allocateWaitingPanes(deps, missing, summary)

  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS
  const watches: Array<() => Promise<void>> = []
  /** The services this pass could not ask: every later agent that needs one is held without asking. */
  const unavailable = new Map<string, string | undefined>()
  /** Held in its waiting pane: the one it has, or a new one. False when no pane could be opened for it. */
  const hold = async (entry: RegisteredSession, runtime: TerminalRuntimeRef, alive: boolean, current: () => boolean, service: string, detail?: string): Promise<boolean> => inPane(deps, entry, current, async owns => {
    // A launch the guard held keeps its pane, which already says "Starting again.", whatever holds it now: the held
    // passes log why, once per change (core/agents/heldLaunches.ts). Held for another service, its wait is that
    // service's, and its row says so as any row held for it does.
    const guard = guardHeld(entry)
    const launch = { ...heldLaunch(service), ...((entry.launch?.state === 'held' || entry.launch?.state === 'starting') && entry.launch.nativeToken ? { nativeToken: entry.launch.nativeToken } : {}),
      ...(guard ? { startsAgain: true } : {}), ...(guard && service === 'native' ? { detail: STARTING_AGAIN } : detail ? { detail } : {}) } as Extract<AgentLaunch, { state: 'held' }>
    let pane = runtime
    if (!alive) {
      const created = await deps.createPane(entry, deps.waitingLaunch?.(entry, launch) ?? { argv: [] }, { current })
      if (!owns()) {
        if (created.ok) deps.log(`[restore] agent ${entry.agentId} · waiting pane ${created.runtime.paneId} allocated after ownership changed; left intact for review`)
        return false
      }
      if (!created.ok) {
        summary.failed.push({ agentId: entry.agentId, code: 'WAITING_PANE_FAILED', reason: created.reason })
        deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · could not open a pane to wait in · ${codeOrLength(created.reason)}`)
        return false
      }
      pane = created.runtime
      deps.registry.updateRuntimes(entry.agentId, [pane], terminalRouteKey(pane))
    } else if (!guard && entry.launch?.state === 'held' && entry.launch.detail !== launch.detail && deps.waitingLaunch) {
      // A grid harness can finish waiting for models and then wait for Store preparation. Its pane
      // must show the current reason as well as its row, including an unconfirmed workspace write.
      await deps.respawn(pane, deps.waitingLaunch(entry, launch), { current, expects: { is: 'waiting', token: waitingToken(entry) } }, entry.agentId)
      if (!owns()) return false
    }
    // A held pass every 30 s would print a row held for days on every pass, and rewrite registry.json while a share is
    // down: it logs a row only when its reason changed, and writes it only when its launch did.
    const held = entry.launch?.state === 'held' ? entry.launch : undefined
    const same = held?.service === service && held.detail === launch.detail
    if (!same || held.nativeToken !== launch.nativeToken || held.startsAgain !== launch.startsAgain) deps.registry.setLaunch(entry.agentId, launch)
    summary.held.push(entry.agentId)
    const again = deps.only && same
    if (!guard && !again) deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · held in pane ${pane.paneId} · waiting for ${service}`)
    return true
  }, false)
  /** Closes the pane the agent waited in, its row as its failure has just left it. */
  const closeFailed = async (entry: RegisteredSession, runtime: TerminalRuntimeRef): Promise<void> => {
    const { agentId } = entry
    const failed = { ...deps.registry.byAgent(agentId)! }
    const owns = restoreOwner(deps, failed)
    await deps.killPane?.(runtime, agentId, () => owns() && matchesLaunchReceipt(deps.registry.byAgent(agentId), failed), waitingToken(entry))
  }
  // Waiting panes already own their committed routes. No service or engine preparation holds saves.
  {
    for (const { entry, runtime: dead, alive, current } of missing) {
      if (!current() || (deps.only && entry.launch?.state !== 'held')) continue
      // No process survives its pane; clear it now or discovery would refuse to adopt the new one
      // into this agent (route adoption requires either no identity or a matching pid).
      deps.registry.clearProcessIdentity(entry.agentId)
      const resumeSessionId = entry.sessionId || undefined
      if (entry.resumeOnly && !resumeSessionId && !isTerminalEngine(entry.engine)) {
        const reason = 'The saved conversation is no longer available. Start a new conversation separately.'
        summary.failed.push({ agentId: entry.agentId, code: 'RESUME_UNAVAILABLE', reason })
        deps.registry.setLaunch(entry.agentId, { state: 'failed', error: 'RESUME_UNAVAILABLE', detail: reason })
        if (alive) await closeFailed(entry, dead)
        continue
      }
      // Never asked at boot, and asked at most once a pass: the core's readiness never waits on a service.
      const needed = deps.needs?.(entry) ?? []
      const services = typeof needed === 'string' ? [needed] : needed
      const waitingFor = deps.defer ? services[0] : services.find(service => unavailable.has(service))
      if (waitingFor) {
        await hold(entry, dead, !!alive, current, waitingFor, unavailable.get(waitingFor))
        continue
      }
      const launch = await deps.buildLaunch(entry, { ...(resumeSessionId ? { resumeSessionId } : {}), current })
      // Stop/close and a newer binding win over a preparation that was already in flight.
      if (!current() || 'cancelled' in launch) continue
      if ('held' in launch) {
        if (launch.holdScope !== 'workspace') unavailable.set(launch.held, launch.detail)
        await hold(entry, dead, !!alive, current, launch.held, launch.detail)
        continue
      }
      if ('error' in launch) {
        summary.failed.push({ agentId: entry.agentId, code: launch.error, reason: launch.detail })
        deps.registry.setLaunch(entry.agentId, { state: 'failed', error: launch.error, detail: launch.detail })
        deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · could not build its launch · ${codeOrLength(launch.error)}`)
        // A first launch's held shell stays: closed, its tile would read Unavailable and discovery would remove the
        // row, and the words that say what to do with it.
        if (alive && !heldFirstLaunch(entry)) await closeFailed(entry, dead)
        continue
      }
      await inPane(deps, entry, current, async initialOwner => {
        let owns = initialOwner
        const pane = dead
        const existing = !!alive
        const dispatchCurrent = () => owns() && !deps.cancelled?.(entry.agentId) && launch.current?.() !== false
        if (!dispatchCurrent()) return
        let release: (() => void) | undefined
        if (existing && !isTerminalEngine(entry.engine)) {
          const route = terminalRouteKey(pane)
          release = deps.holdRoute(route, budgetMs + HOLD_SLACK_MS) ?? (() => deps.releaseRoute(route))
        }
        let watching = false
        let journaled = false
        try {
          const control = { current: dispatchCurrent, onDispatch: async () => {
            if (entry.externalResume?.phase === 'admitted') {
              const committed = await deps.registry.beginExternalDispatch?.(entry.agentId, launch.firstTask, { current: dispatchCurrent })
              if (!committed) throw new Error('External resume dispatch could not be committed')
              owns = restoreOwner(deps, committed, !!deps.paneOperation)
            }
            if (launch.nativeToken) {
              const committed = await deps.registry.beginNativeDispatch(entry.agentId, launch.nativeToken, { current: dispatchCurrent })
              if (!committed) throw new Error('Native launch dispatch could not be committed')
              owns = restoreOwner(deps, committed, !!deps.paneOperation)
              journaled = true
            }
            // Before the engine can hook/attach, not after tmux's asynchronous reply.
            if (resumeSessionId) deps.engineStarted?.(resumeSessionId)
          } }
          const created = await (existing
            ? deps.respawn(pane, launch, { ...control, expects: { is: 'waiting', token: waitingToken(entry) } }, entry.agentId).then(spawned => spawned.ok
              ? { ok: true as const, runtime: pane } : { ok: false as const, reason: spawned.reason ?? 'the pane could not be reused' })
            : deps.createPane(entry, launch, control)).catch(error => ({ ok: false as const, reason: String(error) }))
          if (!owns()) return
          if (!created.ok) {
            // A native dispatch the terminal turned away after its journal: the row is starting under its new token.
            // Its pane still the held shell under the token it waited under (its evidence changed between the journal
            // and the respawn), or with no such token, that pane not its shell, no engine ran and no pane has the new token:
            // the row goes back to that hold, for the next attempt, which looks at the pane again. Otherwise tmux may have
            // run it: it is watched as boot watches one, never respawned over, and never left starting with nothing watching it.
            const journal = journaled && !entry.externalResume && !deps.cancelled?.(entry.agentId) ? release : undefined
            if (!journal && !dispatchCurrent()) return
            const waited = journal && entry.launch?.state === 'held' ? entry.launch : undefined
            if (waited && (waited.nativeToken ? await deps.waitingPane?.(pane, waited.nativeToken) === true : created.reason === PANE_CHANGED)) {
              if (!owns()) return
              deps.registry.setLaunch(entry.agentId, waited)
              summary.held.push(entry.agentId)
              if (created.reason === PANE_CHANGED) deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · its waiting pane is gone or another's · WAITING_PANE_CHANGED`)
              return
            }
            if (journal) {
              const currentWatch = restoreOwner(deps, deps.registry.byAgent(entry.agentId)!)
              watching = true
              watches.push(() => watchRestoredPane(deps, entry, pane, !!resumeSessionId, budgetMs, currentWatch, journal, launch, launch.nativeToken))
            } else if (entry.externalResume) {
              const row = deps.registry.byAgent(entry.agentId)!
              if (row.launch?.state === 'held') summary.retry = true
              else {
                // A journaled dispatch can fail before or after tmux received it. Retry only while
                // its exact inert shell proves that no engine ran; otherwise observe the launch.
                const waiting = await deps.waitingPane?.(pane, entry.externalResume.token)
                if (!dispatchCurrent()) return
                if (waiting === true) {
                  deps.registry.setLaunch(entry.agentId, { state: 'held', service: 'search', detail: 'Waiting to restore this conversation’s terminal.' })
                  summary.retry = true
                } else {
                  const currentWatch = restoreOwner(deps, deps.registry.byAgent(entry.agentId)!)
                  const releaseWatch = release!
                  watching = true
                  watches.push(() => watchRestoredPane(deps, entry, pane, true, budgetMs, currentWatch, releaseWatch, launch, launch.nativeToken))
                }
              }
            }
            summary.failed.push({ agentId: entry.agentId, code: 'PANE_FAILED', reason: created.reason })
            deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · could not open a pane · ${codeOrLength(created.reason)}`)
            return
          }
          const key = terminalRouteKey(created.runtime)
          if (!isTerminalEngine(entry.engine)) release ??= deps.holdRoute(key, budgetMs + HOLD_SLACK_MS) ?? (() => deps.releaseRoute(key))
          if (isTerminalEngine(entry.engine)) {
            const revision = deps.revision?.(entry.agentId)
            const publication = await deps.registry.confirmLaunch(entry.agentId, { processIdentity: null }, {
              current: owns, refresh: async () => {
                const pane = await deps.paneState(created.runtime, entry.agentId)
                if (pane === 'gone' || pane === 'unknown' || pane.dead) throw new IdentityReadUnavailable('the restored shell could not be confirmed')
              },
            })
            const ready = publication.state === 'confirmed' ? publication.entry : null
            const committed = () => !!ready && !deps.cancelled?.(entry.agentId) && deps.revision?.(entry.agentId) === revision
              && matchesLaunchReceipt(deps.registry.byAgent(entry.agentId), ready)
            if (!committed()) return
            await deps.clearRemainOnExit(created.runtime, entry.agentId, committed)
            if (!committed()) return
            summary.restored.push(entry.agentId)
            deps.log(`[restore] terminal · agent ${entry.agentId} · pane ${dead.paneId} → ${created.runtime.paneId}`)
            return
          }
          deps.registry.setLaunch(entry.agentId, { state: 'starting', ...(launch.nativeToken ? { nativeToken: launch.nativeToken } : {}) })
          summary.restored.push(entry.agentId)
          deps.log(`[restore] ${entry.engine} · agent ${entry.agentId} · pane ${dead.paneId} → ${created.runtime.paneId}`
            + (resumeSessionId ? ` · resuming ${resumeSessionId.slice(0, 8)}` : ' · fresh session')
            // A grid's name is one the person can choose, short enough to be guessed from a hash.
            + (entry.gridLaunch ? ' · on a grid' : ''))
          const currentWatch = restoreOwner(deps, deps.registry.byAgent(entry.agentId)!)
          const releaseWatch = release!
          watching = true
          watches.push(() => watchRestoredPane(deps, entry, created.runtime, !!resumeSessionId, budgetMs, currentWatch, releaseWatch, launch, launch.nativeToken))
        } finally { if (!watching) release?.() }
      }, undefined)
    }
  }
  for (const watch of watches) void watch()
  return summary
}

/** [grid] and [home]: of the launch in [runtime]. For one an earlier daemon dispatched, the grid's record is the row's: that
 *  launch wrote it before it dispatched (`refreshGridWebSearch`). [token]: that launch's, which its pane was started with. */
async function watchRestoredPane(
  deps: RestoreAgentsDeps,
  entry: RegisteredSession,
  runtime: TerminalRuntimeRef,
  resuming: boolean,
  budgetMs: number,
  current: () => boolean,
  release: () => void,
  { grid, home }: Pick<RestoreLaunch, 'grid' | 'home'>,
  token?: string,
): Promise<void> {
  const { agentId, engine } = entry
  const generation = deps.revision?.(agentId)
  const lifecycle = () => !deps.cancelled?.(agentId) && deps.revision?.(agentId) === generation
  let initial = structuredClone(deps.registry.byAgent(agentId) ?? entry)
  const origin = (row: RegisteredSession) => JSON.stringify([row.registeredAt, row.engine, row.cwd, row.runtimes,
    row.primaryRuntimeKey, row.codexHome, row.claudeHome, row.hermesHome, row.dsh, row.dshRuntime, row.gridLaunch])
  const original = origin(initial)
  let selectedFirstHook = false
  const maySelectFirstHook = () => {
    const row = deps.registry.byAgent(agentId)
    return !initial.sessionId && !selectedFirstHook && lifecycle() && !!row && origin(row) === original
      && (!row.launch || row.launch.state === 'ready' || (row.launch.state === 'starting'
        && initial.launch?.state === 'starting' && row.launch.nativeToken === initial.launch.nativeToken))
  }
  const selectFirstHook = (identity: ProcessIdentity | null): boolean => {
    const row = deps.registry.byAgent(agentId)
    if (!maySelectFirstHook() || !row?.sessionId || !identity || !sameProcessIdentity(identity, row.processIdentity)
      || identity.executable !== row.processIdentity?.executable) return false
    selectedFirstHook = true
    const owner = restoreOwner(deps, row)
    current = () => lifecycle() && owner()
    return current()
  }
  // The one relaunch this watch makes, into whatever it starts there, is over the launch it follows.
  const expects = token ? { expects: { is: 'launch' as const, token } } : {}
  const key = terminalRouteKey(runtime)
  const sleep = deps.sleep ?? defaultSleep
  const fail = (error: string, detail: string): void => {
    if (!current()) return
    deps.registry.setLaunch(agentId, { state: 'failed', error, detail })
    deps.log(`[restore] ${engine} · agent ${agentId} · failed · ${codeOrLength(error)}`)
  }
  /** Its fresh launch asks a service that could not be asked: held in this pane, never failed. */
  const holdHere = async ({ held: service, detail }: Extract<RestoreLaunchResult, { held: string }>): Promise<false> => inPane(deps, entry, current, async owns => {
    if (!current()) return false
    const launch = { ...heldLaunch(service), ...(detail ? { detail } : {}) } as Extract<AgentLaunch, { state: 'held' }>
    const spawned = await deps.respawn(runtime, deps.waitingLaunch?.(entry, launch) ?? { argv: [] }, { current, ...expects }, agentId)
      .catch(error => ({ ok: false, reason: error instanceof Error ? error.message : String(error) }))
    if (!owns()) return false
    if (!spawned.ok) {
      const detail = `${launch.detail} Its waiting pane could not be shown: ${spawned.reason ?? 'unknown reason'}. Pane recovery is still pending.`
      deps.registry.setLaunch(agentId, { ...launch, detail })
      deps.log(`[restore] ${engine} · agent ${agentId} · held · waiting for ${service} · its waiting pane could not be shown`)
      return false
    }
    deps.registry.setLaunch(agentId, launch)
    deps.log(`[restore] ${engine} · agent ${agentId} · held · waiting for ${service}`)
    return false as const
  }, false as const)
  const settleMs = deps.settleMs ?? DEFAULT_SETTLE_MS
  let mayRetryFresh = resuming
  /** The pane's engine is gone. True when a fresh relaunch is now under way, false when this is the end. */
  const relaunchFresh = async (): Promise<boolean> => {
    if (!current()) return false
    if (entry.resumeOnly) {
      fail('RESUME_FAILED', `${engine} could not resume the saved conversation. See the terminal output, or start a new conversation separately.`)
      // A restart into another home, cut short once its old engine was stopped: its record took the process off the row, and
      // a failed row with none can be neither restarted nor resumed. It ends as a stopped harness, in the home it was in.
      const row = deps.registry.byAgent(agentId)
      if (pendingHome(entry) && row && deps.retainStopped) {
        const pane = await deps.paneState(runtime, agentId)
        await deps.retainStopped({ ...row }, pane !== 'gone' && (pane === 'unknown' || !pane.dead), { current: restoreOwner(deps, row), refresh: async () => {
          if (await deps.probeProcess(runtime, engine, agentId)) throw new IdentityReadUnavailable('the previous engine is not confirmed stopped')
        } })
      }
      return false
    }
    if (!mayRetryFresh) {
      fail('ENGINE_DID_NOT_START', `${engine} exited before its engine process became ready. See the terminal output for details.`)
      return false
    }
    // A terminal that was resuming an engine typed into it goes back to being that terminal: nobody
    // asked this pane for a new conversation. The one it held is kept as a stopped harness.
    if (entry.terminalHost) {
      mayRetryFresh = false
      deps.log(`[restore] ${engine} · agent ${agentId} · did not come back up resuming its session — back to the terminal`)
      // A shell, not a first launch: with no conversation and the guard's hold its resume carried, the copy would read
      // as a held first launch, whose build fails it "did not start".
      const shell = { ...entry, engine: 'terminal' as const, sessionId: '', subscriptionModel: null, launch: undefined }
      const launch = await deps.buildLaunch(shell, { current })
      if (!current() || 'cancelled' in launch) return false
      if ('held' in launch) return holdHere(launch)
      if ('error' in launch) {
        fail(launch.error, launch.detail)
        return false
      }
      const dispatchCurrent = () => current() && launch.current?.() !== false
      return inPane(deps, entry, dispatchCurrent, async () => {
        deps.keepAbandoned?.({ ...entry })
        const owns = restoreOwner(deps, deps.registry.byAgent(agentId)!, !!deps.paneOperation)
        const spawned = await deps.respawn(runtime, launch, { current: dispatchCurrent, ...expects }, agentId)
        if (!owns()) return false
        if (!spawned.ok) {
          fail('ENGINE_DID_NOT_START', `The terminal could not be reopened: ${spawned.reason ?? 'unknown reason'}`)
          return false
        }
        const publication = await deps.registry.confirmEngineExit(agentId, 'shell', {
          current: owns, refresh: async () => {
            const pane = await deps.paneState(runtime, agentId)
            if (pane === 'gone' || pane === 'unknown' || pane.dead || await deps.probeProcess(runtime, engine, agentId)) {
              throw new IdentityReadUnavailable('the fallback shell changed before publication')
            }
          },
        })
        const shell = publication.state === 'confirmed' ? publication.entry : null
        const committed = () => lifecycle() && !!shell && matchesLaunchReceipt(deps.registry.byAgent(agentId), shell)
        if (!committed()) return false
        await deps.clearRemainOnExit(runtime, agentId, committed)
        return false
      }, false)
    }
    // A resume id the engine no longer honours is not worth a dead agent: the row's name comes
    // along to the agent itself, the stale binding goes, and the engine gets one fresh start.
    mayRetryFresh = false
    deps.log(`[restore] ${engine} · agent ${agentId} · did not come back up resuming its session — retrying fresh`)
    const launch = await deps.buildLaunch(entry, { current })
    if (!current() || 'cancelled' in launch) return false
    if ('held' in launch) return holdHere(launch)
    if ('error' in launch) {
      fail(launch.error, launch.detail)
      return false
    }
    const dispatchCurrent = () => current() && launch.current?.() !== false
    return inPane(deps, entry, dispatchCurrent, async () => {
      // Preparation is confirmed before archiving or unbinding. A service outage preserves the
      // conversation held here, including when a refused resume falls back to a fresh launch.
      deps.keepAbandoned?.({ ...entry })
      deps.registry.inheritName(entry.sessionId, agentId)
      const publication = await deps.registry.confirmSessionUnbound(agentId, entry.sessionId, {
        current: dispatchCurrent, refresh: async () => {
          if (await deps.probeProcess(runtime, engine, agentId)) throw new IdentityReadUnavailable('the previous engine is not confirmed stopped')
        },
      })
      if (publication.state !== 'confirmed' || !publication.entry || !lifecycle()
        || !matchesLaunchReceipt(deps.registry.byAgent(agentId), publication.entry)) return false
      // Only this confirmed unbind opens a new first-hook selection for the fresh launch.
      initial = structuredClone(publication.entry)
      selectedFirstHook = false
      current = restoreOwner(deps, publication.entry)
      let owns = restoreOwner(deps, deps.registry.byAgent(agentId)!, !!deps.paneOperation)
      // Renew before dispatch, so discovery cannot bind the new engine before its tmux reply.
      release = deps.holdRoute(key, budgetMs + HOLD_SLACK_MS) ?? (() => deps.releaseRoute(key))
      const spawned = await deps.respawn(runtime, launch, { current: dispatchCurrent, ...expects, onDispatch: async () => {
        if (launch.nativeToken) {
          const committed = await deps.registry.beginNativeDispatch(agentId, launch.nativeToken, { current: dispatchCurrent })
          if (!committed) throw new Error('Native fallback dispatch could not be committed')
          if (!lifecycle() || !matchesLaunchReceipt(deps.registry.byAgent(agentId), committed)) throw new RegistryOwnershipChanged('the native fallback owner changed before dispatch')
          initial = structuredClone(committed)
          current = restoreOwner(deps, committed)
          owns = restoreOwner(deps, committed, !!deps.paneOperation)
        }
      } }, agentId)
      if (!owns() && !selectFirstHook(await deps.probeProcess(runtime, engine, agentId))) return false
      if (!spawned.ok) {
        fail('ENGINE_DID_NOT_START', `${engine} could not be relaunched fresh: ${spawned.reason ?? 'unknown reason'}`)
        return false
      }
      ;({ grid, home } = launch)
      return true
    }, false)
  }
  try {
    const startedAt = Date.now()
    let delayMs = 50
    while (Date.now() - startedAt < budgetMs) {
      if (!current() && !maySelectFirstHook()) return
      const identity = await deps.probeProcess(runtime, engine, agentId)
      if (!current() && !selectFirstHook(identity)) return
      if (identity) {
        const selected = deps.registry.byAgent(agentId)?.processIdentity
        if ((initial.processIdentity && (!sameProcessIdentity(initial.processIdentity, identity) || initial.processIdentity.executable !== identity.executable))
          || (selected && (!sameProcessIdentity(selected, identity) || selected.executable !== identity.executable))) return
        const expires = performance.now() + Math.min(5_000, Math.max(0, budgetMs - (Date.now() - startedAt)))
        const changed = 'the restored process changed before publication'
        let published = identity
        // Recorded at first sight, before the settle window: the engine's hooks wait for a recorded process
        // (core/engines/hooks.ts), and recorded only after the window, a turn sent in it was folded as history
        // and no live turn_ended reached the person (e2e/adopt.e2e.ts, 2026-11-17).
        const publication = await publishEngine(identity, () => deps.probeProcess(runtime, engine, agentId), { gone: changed, changed }, async (process, refresh, expires) => {
          if (process !== identity) deps.log(`[restore] publication · engine renamed · ${sid(agentId)}`)
          published = process
          try { return await deps.registry.confirmLaunch(agentId, { processIdentity: process, grid, ...(home ? { home } : {}) }, { current, refresh, expires }) }
          catch (error) {
            if (!(error instanceof RegistryOwnershipChanged) || !selectFirstHook(process)) throw error
            await refresh()
            return deps.registry.confirmLaunch(agentId, { processIdentity: process, grid, ...(home ? { home } : {}) }, { current, refresh, expires })
          }
        }, expires)
        const ready = publication.state === 'confirmed' ? publication.entry : null
        if (!lifecycle() || !ready || !matchesLaunchReceipt(deps.registry.byAgent(agentId), ready)) return
        // From here the watch follows the row it published by its receipt, not `restoreOwner`: a reopened
        // conversation's own hook stamps `boundAt` in the window, and the watch then ended with the pane held. So did
        // its engine moving it onto another conversation (a `/clear`, Codex's first prompt naming a new thread): the
        // receipt is followed there, its conversation and the evidence of it being all that moved. Either hook also
        // settles a home the launch left pending.
        current = () => lifecycle() && holdsLaunch(deps.registry.byAgent(agentId), ready)
        // A resume the engine rejects does not fail to start — it starts, prints why, and exits a
        // few seconds later. Keep the pane (and the fallback) for a settling window before handing
        // it over; a pane let go at first sight of the process vanished with the engine and took
        // the agent with it (measured: claude resuming a conversation another client still held).
        // The pane's and the route's holds keep it through the window, not the record.
        const settled = await waitForSettle(deps, runtime, agentId, settleMs)
        if (!current() && !selectFirstHook(published)) return
        if (settled === 'gone') {
          // The row goes back to how it read before this engine was seen. Its process left on it, the guard above
          // took the fresh engine for a stranger's: the row kept a dead process, no conversation and its pane held.
          // Its `ready` left on it, the desk read the fresh launch as up before any engine was.
          deps.registry.clearProcessIdentity(agentId)
          deps.registry.setLaunch(agentId, { state: 'starting' })
          current = restoreOwner(deps, deps.registry.byAgent(agentId)!)
          if (!await relaunchFresh()) return
          delayMs = 50
          continue
        }
        await deps.clearRemainOnExit(runtime, agentId, current)
        if (!current()) return
        // Release BEFORE the hint: the pass it triggers is the one that must see this route again.
        release()
        await deps.triggerHint(runtime, engine)
        deps.log(`[restore] ${engine} · agent ${agentId} · engine up · ${Date.now() - startedAt}ms`)
        return
      }
      const state = await deps.paneState(runtime, agentId)
      if (!current()) return
      if (state === 'gone') {
        fail('ENGINE_DID_NOT_START', `${engine}'s restored pane disappeared before its engine process became ready.`)
        return
      }
      const row = deps.registry.byAgent(agentId)
      const nativeToken = row?.launch?.state === 'starting' ? row.launch.nativeToken : undefined
      if (nativeToken && await deps.waitingPane?.(runtime, nativeToken) === true) {
        // The guard held this launch: no engine ran under its token.
        const launch = guardHold(row!, nativeToken)
        if (launch.state === 'failed') fail(launch.error, launch.detail)
        else if (current()) {
          deps.registry.setLaunch(agentId, launch)
          deps.startAgain?.(agentId)
        }
        return
      }
      // A pane tmux could not read is asked again, like one still starting.
      if (engineEnded(state)) {
        if (!await relaunchFresh()) return
        delayMs = 50
        continue
      }
      await sleep(delayMs)
      delayMs = Math.min(delayMs * 2, 750)
    }
    if (!current()) return
    const latest = deps.registry.byAgent(agentId)
    const nativeToken = latest?.launch?.state === 'starting' ? latest.launch.nativeToken : undefined
    if (nativeToken) {
      // A core crash can lose the new-pane watcher while the guard's tmux
      // publication is unavailable. No process observation is proof of failure.
      deps.registry.setLaunch(agentId, { state: 'held', service: 'native', nativeToken,
        detail: 'Waiting to confirm the native engine process. The original launch and terminal are preserved.' })
      return
    }
    fail('START_TIMEOUT', `${engine} did not expose an engine process within ${Math.round(budgetMs / 60_000)} minutes. The terminal remains available.`)
  } catch (error) {
    deps.log(`[restore] ${engine} · agent ${agentId} · watch failed · registry publication unavailable · ${errorKind(error)}`)
  } finally {
    release()
  }
}
