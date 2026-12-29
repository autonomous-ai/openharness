/**
 * Restarting an agent in its own pane (`agent_restart`): same agentId, same session, same launch.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 11: docs/design/2026-10-03-harnessd.md).
 */
import { isOtherEngine } from '../../engines/otherEngines.js'
import { isTerminalEngine, type AgentEngine } from '../../engines/types.js'
import { engineBin, enginePathOverride } from '../../lib/engineBin.js'
import { engineInstallRecipe } from '../../lib/engineInstall.js'
import { buildEngineLaunchArgv, commandAvailableInInteractiveShell } from '../../lib/engineLaunch.js'
import { launchedGrid, type GridAssignment } from '../../lib/gridAssignmentWire.js'
import { windowsPaneLaunch } from '../../lib/windows/engineStart.js'
import { errorKind, sid } from '../../lib/log.js'
import { heldFirstLaunch, matchesLaunchReceipt, REGISTRY_HOLDS, type LaunchPublicationInput, type PaneLaunch, type ProcessIdentity, type registry, takePaneLaunch,
  type RegisteredSession } from '../../lib/registry.js'
import { publishEngine, resolvePaneEngineProcess } from '../../lib/paneEngineProcess.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
import { bypassPermissionFor, comingNow, comingOver, engineEnded, restartAgent, STILL_COMING_MS, stillComing, type RestartAgentDeps } from '../../lib/restartAgent.js'
import { DID_NOT_START } from '../../lib/restoreAgents.js'
import type { TerminalAgentReconciler } from '../../lib/terminalAgentReconciler.js'
import { restartTargetOf, type RestartTarget } from '../../lib/terminalBackend.js'
import type { TerminalBackendCoordinator } from '../../lib/terminalBackendCoordinator.js'
import { paneServers, rowPaneServer } from '../../lib/paneServers.js'
import { terminalRouteKey } from '../../lib/terminalRuntime.js'
import { holdsLaunch } from '../../lib/resumeStoppedAgent.js'
import type { HeldRestart } from './heldLaunches.js'
import { folderNotAnswering, workspaceMissing } from '../../lib/workspaceCheck.js'
import type { createLaunchHelpers } from './launch.js'
import type { RestartAgent } from './launches.js'
import { homeRefusal, inItsHome, type createHomeRestart } from './restartHome.js'
import type { PaneSwap } from './swap.js'
import { bounded, moveHeldLine } from '../../lib/hostMove/moveAgent.js'
import { guardHold, legacyNativeHold } from '../../lib/restoreAgents.js'
import type { LaunchOverridesDeps } from '../../lib/launchOverrides.js'
import { GUEST_HARNESS_REFUSAL } from '../guestPolicy.js'
import { accountHome } from '../../lib/accountHome.js'

type LaunchHelpers = ReturnType<typeof createLaunchHelpers>

/**
 * Longer than any shell that answered: `commandAvailableInInteractiveShell` gives up after 5s and then
 * says no. A no that took that long is a slow rc file, not a missing engine, and must not refuse a
 * restart that would work — the same rule `commandSupportsFlagInInteractiveShell` keeps for `unknown`.
 */
const ENGINE_CHECK_GAVE_UP_MS = 4_500

/**
 * Whether the engine's command is on this machine, asked as create asks of a pane that died: the same
 * interactive shell, the same command, the same install recipe. Null when the shell gave up first.
 */
async function engineInstalled(engine: AgentEngine): Promise<boolean | null> {
  const startedAt = Date.now()
  const installed = await commandAvailableInInteractiveShell(engineBin(engine), undefined,
    enginePathOverride(engine) ? undefined : engineInstallRecipe(engine))
  return installed || Date.now() - startedAt < ENGINE_CHECK_GAVE_UP_MS ? installed : null
}

type RestartAgentHandler = RestartAgent

const STILL_STARTING = { ok: false, error: 'AGENT_BUSY', detail: 'This harness is still starting.' } as const

const NO_ENGINE = 'the relaunched engine is not in its pane'
const ANOTHER_PROCESS = 'the replacement process changed before publication'
const NO_SHELL = 'the replacement shell could not be confirmed'
/** Which check held a relaunch's publication, told by comparing its error with each check's fixed words: the log
 *  names the check, never the words. */
const HELD_BY = ([
  [NO_ENGINE, 'refresh found no engine'],
  [ANOTHER_PROCESS, 'refresh found another process'],
  [NO_SHELL, 'refresh found no shell'],
  ...REGISTRY_HOLDS,
] as const).map(([reason, label]) => ({ message: new IdentityReadUnavailable(reason).message, label }))

export interface RelaunchCommitDeps {
  registry: Pick<typeof registry, 'confirmLaunch' | 'byAgent'>
  announceSession: (session: RegisteredSession) => void
  refreshGridAssignment: (session: RegisteredSession) => void
}

/**
 * A swap's [respawn], the row naming no process from it on. The one it names is confirmed stopped by then, and a row that
 * names none has the next engine in its pane for its own, however the swap ends: on the dead one's name, that engine took
 * the pane as a new agent (#6146). In the same write the row takes what [launch] is started with, as what stands in its pane
 * from then on: an engine that comes after the swap's look is then taken as it was launched (#6186). A respawn that never
 * reached the pane leaves the row as it was, and there is none in a pane that may be someone else's (`server`). [moved]: the
 * caller's receipt of the row is to be taken again.
 */
export const namingNone = (rows: Pick<typeof registry, 'byAgent' | 'clearProcessIdentity' | 'updateProcessIdentity' | 'putBackPaneLaunch'>, agentId: string,
  { respawn, server }: Pick<RestartAgentDeps, 'respawn' | 'server'>, owned: () => boolean, moved: () => void, launch?: PaneLaunch): RestartAgentDeps['respawn'] => async (argv) => {
  const on = server ? await server() : true
  if (!on || !owned()) return { ok: false, untouched: true, reason: 'the pane may be on another terminal server' }
  const before = structuredClone(rows.byAgent(agentId))
  rows.clearProcessIdentity(agentId, on, launch); moved()
  const result = await respawn(argv)
  if (result.untouched && before && (launch || before.processIdentity) && owned()) {
    if (launch) rows.putBackPaneLaunch(agentId, before)
    if (before.processIdentity) rows.updateProcessIdentity(agentId, before.processIdentity)
    moved()
  }
  return result
}

/** After [namingNone], once no engine is on its way: the row names [stopped] again, the one that ended, if it named one, and
 *  is again as [before] in what the launch that never ran would have stood for. */
export const namingEnded = (rows: Pick<typeof registry, 'clearProcessIdentity' | 'updateProcessIdentity' | 'putBackPaneLaunch'>, agentId: string,
  stopped: ProcessIdentity | null, before?: RegisteredSession): void => {
  if (before) rows.putBackPaneLaunch(agentId, before)
  if (stopped) rows.updateProcessIdentity(agentId, stopped)
  else rows.clearProcessIdentity(agentId)
}

/** Reads the conversation of [row]'s new engine before its restart is over, 5 s at most (#6398): a turn the restart cut ends by that. */
const follow = (attachSession: (row: RegisteredSession) => Promise<unknown>, row: RegisteredSession): Promise<unknown> =>
  bounded(() => attachSession(row).catch((error) => console.error(`[restart] ${sid(row.agentId)} attach failed · ${errorKind(error)}`)), 5_000, 'attach')

/**
 * The row learns the engine a restart relaunched in [place] (restart, and a move's fallback to the old pane:
 * core/agents/hostMove.ts): its process and [grid], the one its launch put it on, active again, the pane handed back to
 * its backend's default disposal, then announced. The row keeps its gateway: no process is read for it, and the
 * relaunched engine says it again (its hook, or a Codex's argv on the next discovery pass). A Codex's or Pi's grid is
 * read off its argv in the background after, so an unavailable models service cannot hold this route. An engine that
 * started as `node` and named itself before the publication's refresh is published under its new name
 * (`publishEngine`), not held on a dead pid. 'changed' when [current] went false before the row learned the engine,
 * 'changed after commit' once it had, 'vanished' when the row is gone.
 */
export async function commitRelaunchedEngine(
  deps: RelaunchCommitDeps, agentId: string, identity: ProcessIdentity | null, grid: GridAssignment | null | undefined, place: RestartTarget,
  current: () => boolean, input: Pick<LaunchPublicationInput, 'launchArgs' | 'gridLaunchRecord' | 'home'> = {},
  operationCurrent: () => boolean = current,
): Promise<RegisteredSession | 'changed' | 'changed after commit' | 'vanished'> {
  if (!current()) return 'changed'
  const selected = deps.registry.byAgent(agentId)
  if (!selected) return 'vanished'
  const engine = selected.engine
  // `resolvePaneEngineProcess` answers null also when the probe could not answer: the refresh holds that as NO_ENGINE.
  const publishing = identity
    ? publishEngine(identity, () => resolvePaneEngineProcess(place.backend, place.runtime, engine, paneServers.of(agentId, place.runtime)), { gone: NO_ENGINE, changed: ANOTHER_PROCESS },
      (process, refresh, expires) => {
        if (process !== identity) console.log(`[restart] publication · engine renamed · ${sid(agentId)}`)
        return deps.registry.confirmLaunch(agentId, { ...input, processIdentity: process, grid }, { current, refresh, expires })
      })
    : deps.registry.confirmLaunch(agentId, { ...input, processIdentity: identity, grid }, {
      current,
      refresh: async () => {
        const pane = await place.backend.paneState(place.runtime, paneServers.of(agentId, place.runtime))
        if (pane === 'gone' || pane === 'unknown' || pane.dead) throw new IdentityReadUnavailable(NO_SHELL)
      },
    })
  const publication = await publishing.catch((error: unknown) => {
    // The dispatch's line names only the error's kind; this one names the check that held it (nightly run 45237523183).
    if (error instanceof IdentityReadUnavailable) {
      console.warn(`[restart] publication held · ${HELD_BY.find(held => held.message === error.message)?.label ?? 'other'}`)
    }
    throw error
  })
  if (publication.state !== 'confirmed') return 'changed'
  const published = publication.entry
  if (!published) return 'changed after commit'
  // The relaunched engine's own hook may bind its new conversation before this is done: the launch is still this one (#5716).
  const owns = () => operationCurrent() && holdsLaunch(deps.registry.byAgent(agentId), published)
  if (!owns()) return 'changed after commit'
  await place.backend.releaseHold(place.runtime, owns, paneServers.of(agentId, place.runtime))
  // The row has its new engine: cancelled from here on, the engine is still relaunched.
  if (!owns()) return 'changed after commit'
  const refreshed = structuredClone(deps.registry.byAgent(agentId)!)
  deps.announceSession(refreshed)
  deps.refreshGridAssignment(refreshed)
  return refreshed
}

export interface RestartDeps {
  native?: LaunchOverridesDeps['native']
  restartJobs: PaneSwap['restartJobs']
  registry: typeof registry
  /** Whether a purge holds this agent (PurgeAgentService.busy). */
  purgeBusy: (agentId: string) => boolean | undefined
  /** Stops in flight, by agent (the stop service's own map). */
  stopJobs: Map<string, Promise<void>>
  /** Panes held for a multi-step answer (terminal control). */
  pinnedControls: Set<string>
  /** Each runtime's own backend: a row restarts on the one its pane is in (`restartTargetOf`). */
  terminals: Pick<TerminalBackendCoordinator, 'backendFor' | 'serverOf'>
  sameRestartTarget: PaneSwap['sameRestartTarget']
  /** Its `endedWithServer` absent, no pane is known to have ended with its server. */
  agentReconciler: Pick<TerminalAgentReconciler, 'holdRoute' | 'releaseRoute'> & Partial<Pick<TerminalAgentReconciler, 'endedWithServer'>>
  terminalHintMachineName: () => string
  announceSession: (session: RegisteredSession) => void
  /** A look at the relaunched agent, as a create's: what its new engine draws is read as a launch's (#6250). */
  attach: (session: RegisteredSession) => void
  attachSession: (session: RegisteredSession) => Promise<unknown>
  refreshGridAssignment: (session: RegisteredSession) => void
  relaunchOverrides: LaunchHelpers['relaunchOverrides']
  downgradedPermission: LaunchHelpers['downgradedPermission']
  liveBypassPermission: PaneSwap['liveBypassPermission']
  paneSwapDeps: PaneSwap['paneSwapDeps']
  /** A held agent runs no engine to swap: its restart is its launch, now (core/agents/heldLaunches.ts). Null for
   *  any other agent. */
  restartHeld: (agentId: string) => Promise<HeldRestart> | null
  /** An agent a move a dead daemon left may still run beside (main.ts `moveHeld`): no engine of it starts this start. */
  moveHeld?: (agentId: string) => boolean
  /** The held passes, asked to try that agent again (core/agents/heldLaunches.ts `startAgain`). */
  startAgain?: (agentId: string) => void
  /** A restart that names a home, from where this one would look at the engine (core/agents/restartHome.ts). */
  homeRestart: Pick<ReturnType<typeof createHomeRestart>, 'run'>
}

export function createAgentRestarter({
  native: inspectNative,
  restartJobs, registry, purgeBusy, stopJobs, pinnedControls, terminals, sameRestartTarget, agentReconciler,
  terminalHintMachineName, announceSession, attach, refreshGridAssignment, relaunchOverrides, downgradedPermission,
  liveBypassPermission, paneSwapDeps, attachSession, restartHeld, moveHeld, startAgain, homeRestart,
}: RestartDeps) {
  /**
   * Web or device restarted an agent (`agent_restart`): exit the live engine process and relaunch it in
   * the SAME pane, keeping the SAME agentId/session — restart must never look like delete+create to
   * the registry or the UI. Two things guard that identity:
   *
   *  - `remain-on-exit` is re-armed on the pane before the old process is killed (mirrors what
   *    `create()` does at spawn time), or tmux would tear the pane — and with it the whole one-pane
   *    session — down the instant that process exits. The pty host's `holdOpen` is the same keep.
   *  - the periodic reconciler is told to ignore this pane's ROUTE for the duration of the swap
   *    (`agentReconciler.holdRoute`/`releaseRoute`), or it would either flicker the agent dormant
   *    mid-kill, or — worse — mint a brand-new agent for the relaunched process the instant it appears,
   *    before this handler gets to rebind it.
   *
   * The permission mode comes from the registry row (`bypassPermissionFor`): what create recorded, or
   * what discovery read off the live argv since — the live process is probed only for a row that has
   * neither, and before anything is signalled. The sessionId to resume comes from the registry's
   * live-synced field, not from the original launch argv (the user may have resumed/switched sessions
   * from inside the engine's own terminal since launch).
   *
   * [launchArgs] are the owner's new launch words: the relaunch is built with them as its source, and the row takes them as
   * it is respawned (`namingNone`), as what stands in its pane from then on. A refusal before that, or a launch that never
   * ran, leaves the flags that last worked; an engine that comes late, or ends later, leaves the new ones. Another ask
   * with other words is refused while this one runs (`restartJobs.run`'s variant), so the row is never left with words
   * a different launch used. [ask], a home to come back in, is told apart the same way.
   */
  const restartAgentHandler: RestartAgentHandler = (agentId, launchArgs, ask) => restartJobs.run(registry.resolve(agentId)?.agentId ?? agentId, async (operationCurrent) => {
    if (purgeBusy(agentId) || stopJobs.has(agentId) || pinnedControls.has(agentId)) return { ok: false, error: 'AGENT_BUSY' }
    // A pane a stopped move left may still run this conversation's engine: neither a swap nor a held launch starts
    // another beside it (core/main.ts, `removeOrphanMovePanes`).
    const heldId = registry.resolve(agentId)?.agentId ?? agentId
    if (moveHeld?.(heldId)) {
      console.warn(moveHeldLine(heldId))
      return { ok: false, error: 'AGENT_BUSY', detail: 'This harness is held until the daemon restarts.' }
    }
    let session = registry.resolve(agentId)
    if (!session) return { ok: false, error: 'AGENT_NOT_FOUND' }
    if (session.guest) return GUEST_HARNESS_REFUSAL
    // Below, a held harness's restart is its launch, in its old home, and a terminal's is a fresh shell: neither is what was asked.
    if (ask && (session.launch?.state === 'held' || isTerminalEngine(session.engine))) {
      return { ok: false, error: 'HOME_UNSUPPORTED', detail: 'Only a running Claude Code or Codex restarts into another home.' }
    }
    // A fresh launch would drop a native first launch's first prompt or fork. One the guard held starts again from
    // its receipt, so its restart is that recovery, now (`restartHeld`); one without that proof keeps today's refusal.
    // One 0.6.86 or older held has that proof in its words: its restore re-reads the held shell and marks it (or fails
    // it) as a pass would; refused here, a row no pass could read stayed held until the core restarted.
    if (!session.sessionId && session.launch?.state === 'starting' && session.launch.nativeToken) {
      return { ok: false, error: 'NATIVE_LAUNCH_HELD', detail: 'This harness is still starting.' }
    }
    if (!session.sessionId && session.launch?.state === 'held' && session.launch.nativeToken && !heldFirstLaunch(session) && !legacyNativeHold(session)) {
      return { ok: false, error: 'NATIVE_LAUNCH_HELD', detail: 'The original launch is held for recovery. Its first prompt or fork cannot be replaced by a fresh launch.' }
    }
    const held = restartHeld(session.agentId)
    if (held) return held
    // Its pane ended with its server, and the core looks at it once more (core/agents/discovery.ts): a new server numbers
    // its panes from %0 again, so one of its id is someone else's, never respawned. Busy until that look, seconds (#5708).
    if (agentReconciler.endedWithServer?.(session)) return { ok: false, error: 'AGENT_BUSY' }
    // Restart respawns in place: a row with no runtime on a backend that can (holdOpen and respawn) cannot be
    // restarted here. Its tmux runtime first, never the bare `tmuxPane` (a ptyhost pane's id, on a ptyhost row).
    const place = restartTargetOf(session, (candidate) => terminals.backendFor(candidate))
    if (!place) return { ok: false, error: 'RESTART_UNSUPPORTED_BACKEND' }
    const { backend, runtime } = place
    // Its engine still coming from a restart answered so: another press says the same and starts nothing, other words or a
    // home are refused. Only for a while, in memory: an engine that hangs as it starts is then replaced, as before (#6186).
    const waits = comingNow(session.agentId)
    if (waits && (session.processIdentity || !session.awaitsEngine)) comingOver(session.agentId)
    else if (waits) {
      if (ask || (launchArgs !== undefined && JSON.stringify(launchArgs) !== JSON.stringify(session.launchArgs ?? []))) return STILL_STARTING
      if (!engineEnded(await backend.paneState(runtime, rowPaneServer(session, runtime)))) {
        // Taken by discovery meanwhile, it is up: that row is the answer.
        const row = registry.byAgent(session.agentId)
        if (!row || (!row.processIdentity && !row.awaitsEngine)) return { ok: false, error: 'AGENT_CHANGED', detail: 'The harness changed or stopped during restart.' }
        return { ok: true, session: structuredClone(row), resumed: waits.resumed }
      }
      comingOver(session.agentId)
    }
    const target = structuredClone(session), stopped = target.processIdentity
    const operation = () => operationCurrent() && terminals.backendFor(runtime) === backend
    // Its pane ending with its server meanwhile changes no receipt of an agent already inactive: only the mark says so.
    const current = () => operation() && sameRestartTarget(target) && matchesLaunchReceipt(registry.byAgent(target.agentId), target)
      && !agentReconciler.endedWithServer?.(target)
    const changed = { ok: false, error: 'AGENT_CHANGED', detail: 'The harness changed or stopped during restart.' } as const
    if (!current()) return changed
    // A folder on a computer that does not answer would hold the core in the synchronous check below: asked first, bounded.
    const refused = await folderNotAnswering(session.cwd)
    if (!current()) return changed
    if (refused) return refused
    // Both branches below `cd` into the row's folder before they exec, and both have already killed
    // (or respawned over) the old process by the time that `cd` fails. Ask first, over a live agent.
    const missing = workspaceMissing(session.cwd)
    if (missing) return missing
    const engine = session.engine
    const routeKey = terminalRouteKey(runtime)
    // Restarting a terminal is a fresh shell in the same pane — `respawn-pane -k` over whatever the
    // old one was doing. There is no engine to wait for and no session to resume, so none of the
    // process-swap choreography below applies. A terminal that ADOPTED an engine restarts the
    // engine, like any agent: the tile said Restart about the engine it shows.
    if (isTerminalEngine(engine)) {
      const releaseRoute = agentReconciler.holdRoute(routeKey, null)
      try {
        // The same opening a fresh terminal tile prints (`onCreateAgent`'s `terminalHint`): a
        // restarted tile is a fresh shell too, and should look like one.
        const command = buildEngineLaunchArgv(engine, {
          ...(session.cwd ? { cwd: session.cwd } : {}),
          terminalHint: { machineName: terminalHintMachineName() },
        })
        // Windows: the shell starts in the folder itself, which the launch enters elsewhere (lib/windows/engineStart.ts).
        const respawned = await backend.respawn(runtime, { command, server: await terminals.serverOf(session.agentId, runtime), cwd: accountHome(), ...windowsPaneLaunch(engine, { cwd: session.cwd }) })
        if (!current()) return changed
        if (respawned.state !== 'succeeded') return { ok: false, error: 'RESTART_FAILED', detail: respawned.reason }
        const refreshed = await commitRelaunchedEngine({ registry, announceSession, refreshGridAssignment },
          session.agentId, null, null, place, current, {}, operation)
        if (typeof refreshed === 'string') return changed
        console.log(`[restart] ${sid(session.agentId)} terminal · fresh shell`)
        return { ok: true, session: refreshed, resumed: false }
      } finally {
        releaseRoute()
      }
    }
    // A start that failed for good says on its row what to do (lib/restoreAgents.ts); no restart brings it back.
    if (!session.processIdentity && session.launch?.state === 'failed' && session.launch.error === DID_NOT_START.error) {
      return { ok: false, error: session.launch.error, detail: session.launch.detail }
    }
    // With none seen since the last restart, this one looks in the pane itself before it starts another (swap.ts
    // `terminate`). A move to another home needs an engine that reads as idle.
    if (!session.processIdentity && (ask || !session.awaitsEngine)) return { ok: false, error: 'NO_ACTIVE_PROCESS' }
    if (ask) return homeRestart.run(session, place, ask, operation)
    // Launched in the home its conversation is in, which a Claude Code started by hand has no word of in its row (#5751).
    // Nothing is done on it before the inspection below, which asks whether this restart is still current.
    const source = await inItsHome(session, 'restart')
    if (typeof source === 'string') return homeRefusal(source, 'restart')

    // The relaunch runs the engine's command again, so an engine uninstalled since the agent started
    // cannot come back. Asked anyway, the swap killed the working agent and gave up twenty seconds
    // later with "did not come back up" (updates.e2e.ts, round 24). Asked here, before anything is
    // touched, the agent goes on running and the person is told why.
    const inspected = await inspectNative?.(engine, source, { id: session.agentId, current })
    if (!current()) return changed
    if (inspected && !inspected.ok) return inspected
    const native = inspected?.ok ? inspected.launch : undefined
    const installed = native ? true : await engineInstalled(engine)
    if (!current()) return changed
    if (installed === false) {
      console.warn(`[restart] ${sid(session.agentId)} refused · ${engine} is not installed`)
      return { ok: false, error: 'ENGINE_NOT_INSTALLED', detail: `${engine} is not installed. Install it, then restart again. Nothing was stopped.` }
    }

    // The replacement is launched WITH what the original was: its grid's env and argv (a bare
    // respawn would inherit the tmux session's variables but never the codex `-c …` / pi `--model`
    // half, and an agent moved here by a retarget has nothing in the session env at all), or its
    // Codex profile. Refused before anything is killed, so a restart that cannot honour the grid
    // leaves the running process alone.
    const built = await relaunchOverrides(session, launchArgs ? { ...source, launchArgs } : source, current, native, session.agentId, { learnsMode: true })
    if (!current()) return changed
    if (!built.ok) return built

    // Shell startup and native checks can outlast the reconciler's default 30-second hold.
    // Keep this route through publication, and release only this operation's own reservation.
    const releaseRoute = agentReconciler.holdRoute(routeKey, null)
    try {
      // The row as it is now: its mode may have been read off its process while the launch was prepared (launchAuthority.ts).
      const row = registry.byAgent(session.agentId)!
      const restartPermission = await downgradedPermission(row,
        await bypassPermissionFor(row, () => liveBypassPermission(session)), 'restart', built.overrides.native)
      if (restartPermission.nativeHold || built.overrides.native?.current() === false) return { ok: false, error: 'NATIVE_LAUNCH_HELD', detail: restartPermission.nativeHold ?? 'Waiting for fresh executable and hook evidence.' }
      const dispatchCurrent = () => current() && built.overrides.native?.current() !== false
      const swap = paneSwapDeps(session, place, built.overrides, restartPermission.permissionMode ?? null, dispatchCurrent)
      // What the row is to stand for once its engine is back, written beside its wait at the respawn.
      const relaunched: PaneLaunch = { launchArgs, grid: launchedGrid(built.overrides.gridLaunchRecord?.override),
        ...(built.overrides.gridLaunchRecord ? { gridLaunchRecord: built.overrides.gridLaunchRecord } : {}),
        // And the home it comes back in.
        ...(source !== session ? { home: { home: source.claudeHome!, transcriptPath: source.transcriptPath!, resumeOnly: session.resumeOnly === true } } : {}) }
      const before = structuredClone(target)
      const outcome = await restartAgent(
        { engine, sessionId: session.sessionId, ...(session.resumeOnly ? { resumeOnly: true as const } : {}) },
        restartPermission.bypassPermission === true,
        { ...swap, isCurrent: dispatchCurrent, isOwned: current,
          respawn: namingNone(registry, target.agentId, swap, current, () => takePaneLaunch(target, registry.byAgent(target.agentId)), relaunched) },
      )

      if (!current()) return changed
      // The guard held the relaunch: the pane is the held shell under its launch's token, kept so (no publication, no
      // release of the pane). A conversation starts again from it as any launch the guard held, and its restart is
      // answered now. Not a running row with no conversation: its first launch was confirmed, so it names no receipt
      // (registry.ts `creationId`) and, marked, would be failed. Nor one with new launch words: held, that launch never ran,
      // so the row takes back the words that last did, below.
      const heldToken = built.overrides.native?.token
      if (!outcome.ok && outcome.held && session.sessionId && heldToken && launchArgs === undefined) {
        const row = registry.setLaunch(session.agentId, guardHold(session, heldToken))!
        announceSession(row)
        startAgain?.(session.agentId)
        console.log(`[restart] ${sid(session.agentId)} ${engine} · held by the native guard · starting again`)
        return { ok: true, session: row, resumed: true }
      }
      // Held and not started again above, no engine is on its way: discovery retires the row, by the one that ended.
      if (!outcome.ok && outcome.held) namingEnded(registry, session.agentId, stopped, before)
      // Its engine still coming, as far as its pane says, or cannot: told as no failure, its row as it waits for it, which
      // every app shows as starting (#6186).
      const respawned = !outcome.ok && !outcome.held ? outcome.respawned : undefined
      if (respawned) {
        const ended = engineEnded(await backend.paneState(runtime, rowPaneServer(registry.byAgent(session.agentId)!, runtime)))
        if (!current()) return changed
        if (!ended) {
          stillComing(session.agentId, respawned.resumed)
          const row = structuredClone(registry.byAgent(session.agentId)!)
          announceSession(row)
          // Past that while it reads as any agent whose engine was not seen: the apps are told, and give back every control.
          setTimeout(() => {
            const waiting = registry.byAgent(session.agentId)
            if (waiting && !waiting.processIdentity && waiting.awaitsEngine && !comingNow(session.agentId)) announceSession(structuredClone(waiting))
          }, STILL_COMING_MS + 1).unref?.()
          console.log(`[restart] ${sid(session.agentId)} ${engine} · still coming`)
          return { ok: true, session: row, resumed: respawned.resumed }
        }
      }
      // Nothing of the new launch runs: the row stands again for what last did.
      if (!outcome.ok && !outcome.held) registry.putBackPaneLaunch(session.agentId, before)
      // A refused relaunch (Windows: a batch-file engine cmd.exe would misread) stopped nothing: its own code.
      if (!outcome.ok) return { ok: false, error: outcome.error ?? 'RESTART_FAILED', detail: outcome.detail }

      // Address the CANONICAL agentId from the resolved session, not the raw RPC input — `resolve()`
      // accepts either an agentId or a bare sessionId, but `setActive`/`byAgent` only ever key on the
      // real agentId.
      const refreshed = await commitRelaunchedEngine({ registry, announceSession, refreshGridAssignment }, session.agentId, outcome.processIdentity,
        launchedGrid(built.overrides.gridLaunchRecord?.override), place, current,
        { launchArgs, ...(built.overrides.gridLaunchRecord ? { gridLaunchRecord: built.overrides.gridLaunchRecord } : {}),
          // And the row learns the home it came back in.
          ...(source !== session ? { home: { home: source.claudeHome!, transcriptPath: source.transcriptPath!, resumeOnly: session.resumeOnly === true } } : {}) }, operation)
      if (typeof refreshed === 'string') return changed
      attach(refreshed)
      // The other engines' is read as they say which conversation they are in.
      if (!isOtherEngine(engine) && refreshed.sessionId) await follow(attachSession, refreshed)
      // A grid's name is one the person can choose, short enough to be guessed from a hash: the log says only that it is one.
      console.log(`[restart] ${sid(session.agentId)} ${engine} · ${outcome.resumed ? 'resumed' : 'fresh session'}`
        + (session.gridLaunch ? ' · on a grid' : ''))
      return { ok: true, session: refreshed, resumed: outcome.resumed }
    } finally {
      releaseRoute()
    }
  }, 'restart', ask ? JSON.stringify(ask) : launchArgs && JSON.stringify(launchArgs))
  return restartAgentHandler
}
