/**
 * Discovery: what the reconciler's scans of the terminal backends and their processes mean for the
 * registry. A process no row owns opens an agent; a row's own process updates it (runtimes, identity,
 * permissions, profile homes, DSH), is looked at again for the services that follow agents (its DSH's viewer, a
 * browser its person left on), and wakes a dormant one; a row whose engine exited keeps its conversation or goes
 * dormant; a row whose pane is gone is removed, unless restore never ran, and saved with its views kept when the pane
 * ended with its terminal server, at a second look when its engine still ran at the first. A new agent that takes the
 * pane its previous agent ended in (an engine typed into the shell an exit left, or a process opened over a bound agent)
 * is said to have taken it, and what went with the pane goes to it (decision 19; core/agentLife.ts `taken`).
 *
 * Moved verbatim out of the reconciler's options in `runForeground` (the core boundary, step 10:
 * docs/design/2026-10-03-harnessd.md). The reconciler itself, with what it scans, stays there.
 */
import { OPENCLAW_FIRST_TASK, OPENCLAW_STATES, readOpenclawScreen } from '../../engines/openclaw/contract.js'
import { externalResumePending } from '../../lib/externalResume.js'
import { paneReadIdentity } from '../transcripts/readIdentity.js'
import { isDeepStrictEqual } from 'node:util'
import { isTerminalEngine } from '../../engines/types.js'
import type { AutonomousDeviceInput } from '../deviceInput.js'
import type { QuestionWatcher } from '../../lib/questionController.js'
import type { RetainExit } from '../../lib/retainExitedSession.js'
import { sameGridAssignment } from '../../lib/gridAssignmentWire.js'
import { errorKind, sid } from '../../lib/log.js'
import { matchesLaunchReceipt, type registry, type RegisteredSession, type RegistryAuthority, type LaunchPublication } from '../../lib/registry.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
import { resolvePaneEngineProcess } from '../../lib/paneEngineProcess.js'
import { comingNow, comingOver, engineEnded } from '../../lib/restartAgent.js'
import { checkPidRuntime } from '../../lib/deleteAgentFallback.js'
import type { SessionInputController } from '../../lib/sessionInput.js'
import { OPENCLAW_STARTING_MS } from '../../lib/agentFrame.js'
import { paneServers, rowPaneServer } from '../../lib/paneServers.js'
import { startMarkerMs } from '../../lib/processProof.js'
import type { StoppedAgentStore } from '../../lib/stoppedAgents.js'
import type { DiscoveredTerminalAgent } from '../../lib/terminalAgentDiscovery.js'
import { TERMINAL_SERVER_GONE, type AbsenceReason, type PassAnswer } from '../../lib/terminalAgentReconciler.js'
import type { TerminalBackendCoordinator } from '../../lib/terminalBackendCoordinator.js'
import { primaryRuntime, sameProcessIdentity, sameTerminalPlacement, terminalRouteKey } from '../../lib/terminalRuntime.js'
import { bypassPermissionActive, permissionModeFromArgv } from '../../lib/processTable.js'

export interface DiscoveryDeps {
  registry: Pick<typeof registry,
    'byRuntimeEngine' | 'openProcessAgent' | 'adoptEngine' | 'reinstateArchived' | 'updateRuntimes' | 'updateProcessIdentity' | 'setBypassPermission'
    | 'setPermissionMode' | 'setCodexHome' | 'setHermesHome' | 'byAgent' | 'setLaunch' | 'setActive'
    | 'terminalAvailable' | 'setTerminalAvailable' | 'byRuntimeTerminal' | 'confirmLaunch' | 'saveUnsaved'>
  /** A look at a running agent, for services following the generic lifecycle. */
  attach: (session: RegisteredSession) => void
  /** The new committed agent took the previous agent's pane. */
  taken: (from: string, to: RegisteredSession) => void
  forgetSession: (id: string, opts?: { force?: boolean; agentId?: string; captured?: RegisteredSession; keepViews?: boolean; authority?: RegistryAuthority }) => Promise<void>
  announceSession: (session: RegisteredSession) => void
  bindObservedAgent: (observed: DiscoveredTerminalAgent) => Promise<PassAnswer>
  /** Whether a bind pass over the row's process may read or bind anything (bind.ts `due`). */
  bindDue: (row: RegisteredSession) => Promise<boolean>
  syncRecapPool: () => void
  attachSession: (session: RegisteredSession) => Promise<boolean>
  invalidateTerminalControl: (agentId: string) => void
  input: Pick<SessionInputController, 'forget'>
  deviceInput: Pick<AutonomousDeviceInput, 'forget'>
  questionWatcher: Pick<QuestionWatcher, 'stop'>
  stopHeartbeat: (sessionId: string) => void
  retainExitedSession: (agent: RegisteredSession, announce: boolean, authority?: RegistryAuthority, exit?: RetainExit) => Promise<LaunchPublication>
  current?: (agentId: string) => boolean
  stoppedAgents: Pick<StoppedAgentStore, 'finishResume' | 'get' | 'list' | 'remove' | 'resumeReservedAt'>
  /** The app: a terminal row that gave its pane back to an archived harness is gone, and names it as its successor. */
  send: (frame: { type: string; payload: Record<string, unknown> }) => void
  /** The dial and the devices. */
  sendCommander: (frame: { type: string; payload: Record<string, unknown> }) => void
  /** Every client: [saved] is a stopped harness now, one a window's pane opens again (backendSocket.ts). */
  publishStoppedAgent: (saved: RegisteredSession) => Promise<void>
  /** Whether restore did not get to this agent this boot (it did not run, or could not look at its row):
   *  its missing pane is then one never rebuilt, not one closed. */
  restoreDegraded: (agentId: string) => boolean
  /** Whether the core is stopping. The computer may be going down, its terminal server with it: an agent whose pane is
   *  gone is neither saved nor removed for that, and the next core looks again (#6415). */
  stopping: () => boolean
  /** The backend that holds a row's pane, asked whether an unconfirmed start's pane is still starting. */
  terminals: Pick<TerminalBackendCoordinator, 'backendFor'>
}

export function createDiscoveryHandlers({
  registry, attach, taken, forgetSession, announceSession, bindObservedAgent, bindDue, syncRecapPool, attachSession,
  invalidateTerminalControl, input, deviceInput, questionWatcher, stopHeartbeat, retainExitedSession,
  stoppedAgents, send, sendCommander, publishStoppedAgent, restoreDegraded, stopping, terminals, current: operationCurrent,
}: DiscoveryDeps) {
  const observedAuthority = (observed: DiscoveredTerminalAgent, selected?: RegisteredSession) => {
    const proof = structuredClone(observed)
    const runtime = proof.runtimes.find(route => terminalRouteKey(route) === proof.primaryRuntimeKey) ?? proof.runtimes[0]!
    const backend = terminals.backendFor(runtime)
    const owners = new Map(proof.runtimes.flatMap(route => {
      const row = registry.byRuntimeTerminal(route)
      return row ? [[row.agentId, structuredClone(row)] as const] : []
    }))
    if (selected) owners.set(selected.agentId, structuredClone(selected))
    const nativeCurrent = () => !!backend && terminals.backendFor(runtime) === backend
      && [...owners.keys()].every(id => operationCurrent?.(id) !== false)
    return {
      current: () => nativeCurrent() && [...owners].every(([id, row]) => matchesLaunchReceipt(registry.byAgent(id), row)),
      refresh: async () => {
        if (!backend || !nativeCurrent()) throw new IdentityReadUnavailable('the observed terminal changed before publication')
        const fresh = await resolvePaneEngineProcess(backend, runtime, proof.engine)
        if (!sameProcessIdentity(fresh, proof.processIdentity) || fresh?.executable !== proof.processIdentity.executable) {
          throw new IdentityReadUnavailable('the observed process changed before publication')
        }
      },
      committed: (row: RegisteredSession) => nativeCurrent() && operationCurrent?.(row.agentId) !== false
        && matchesLaunchReceipt(registry.byAgent(row.agentId), row),
    }
  }
  /** The agents already said to wait for their engine (#6146): one line a wait, not one a pass. */
  const waiting = new Set<string>()
  /**
   * The archived harness whose own engine process this is, in this same pane: archived as exited by a restore that
   * could not see it (registry.ts `reinstateArchived`), its pane left to [terminal]. Pid and start time are the
   * proof; a new engine typed into that shell is another process and stays the terminal's own.
   */
  /** Each row and process is looked up in the archive once: an adopted row is observed on every pass. */
  const looked = new Set<string>()
  const firstLook = (row: RegisteredSession, observed: DiscoveredTerminalAgent): boolean => {
    const key = `${row.agentId}\u0000${observed.processIdentity.pid}\u0000${observed.processIdentity.startMarker}`
    if (looked.has(key)) return false
    if (looked.size >= 4096) looked.clear()
    looked.add(key)
    return true
  }
  const archivedOwner = (terminal: RegisteredSession, observed: DiscoveredTerminalAgent): RegisteredSession | undefined => {
    let archived: RegisteredSession[]
    try { archived = stoppedAgents.list() } catch (error) {
      console.warn(`[discovery] saved harnesses unreadable; ${sid(terminal.agentId)} adopts its engine as new: ${errorKind(error)}`)
      return undefined
    }
    return archived.find((saved) => saved.engine === observed.engine
      && sameProcessIdentity(saved.processIdentity, observed.processIdentity)
      && saved.runtimes.some((runtime) => terminal.runtimes.some((own) => sameTerminalPlacement(runtime, own)))
      && stoppedAgents.resumeReservedAt(saved.agentId) === null)
  }
  /**
   * The agent the shell an exit left named ([previous]) has a new agent, [adopted], in its pane: it takes what went with
   * the pane. Not while a resume of it is under way (what went with the pane comes back with it), and not once it is
   * purged (no saved record).
   */
  const paneTaken = (previous: string, adopted: RegisteredSession): void => {
    if (stoppedAgents.resumeReservedAt(previous) !== null) return
    let saved: RegisteredSession | null
    try { saved = stoppedAgents.get(previous) } catch (error) {
      console.warn(`[discovery] saved harnesses unreadable; ${sid(adopted.agentId)} takes nothing of its pane: ${errorKind(error)}`)
      return
    }
    if (saved) taken(previous, adopted)
  }
  /**
   * Every `openclaw` command renames its process to `openclaw` (`onboard`, `logs --follow`, `doctor`, `sessions` too:
   * processTable.ts), so a pane running one is OpenClaw's agent only once its screen shows the TUI: the footer it draws
   * under its composer (engines/openclaw/contract.ts). Asked before a pane is taken for OpenClaw, never of a row that
   * is OpenClaw's already, so an overlay over the footer cannot make a running agent look gone.
   */
  const showsOpenclaw = async (observed: DiscoveredTerminalAgent): Promise<boolean> => {
    const runtime = observed.runtimes.find((candidate) => terminalRouteKey(candidate) === observed.primaryRuntimeKey) ?? observed.runtimes[0]
    const read = runtime ? await terminals.backendFor(runtime)?.capture(runtime, undefined, observed.server).catch(() => null) : null
    return read?.state === 'succeeded' && readOpenclawScreen(read.value).footer !== null
  }
  /** What a pass that saw an `openclaw` with no TUI answers: soon within its process's starting minute, in which a TUI
   *  draws its footer and nothing else brings a pass to a pane nobody views (#5674). Any other command runs on past it. */
  const openclawMayShow = (observed: DiscoveredTerminalAgent): PassAnswer =>
    Date.now() < (startMarkerMs(observed.processIdentity.startMarker) ?? 0) + OPENCLAW_STARTING_MS ? 'soon' : undefined
  /*
   * What onObserved does to a row beyond a look, each under its condition. A pass skips an observation that has not
   * changed only once none of them holds for its row (`onUnchanged`), so a write added to onObserved is put under a
   * condition here, and asked there too (#5674).
   */
  /** An external resume not admitted yet: nothing is applied until it is. */
  const resumeWaits = (row: RegisteredSession): boolean => externalResumePending(row.externalResume)
  /** A launch not confirmed ready yet (or failed): its running process confirms it. */
  const unready = (row: RegisteredSession): boolean => row.launch?.state !== undefined && row.launch.state !== 'ready'
  /**
   * A terminal holding an engine: the engine of the harness this pane belonged to never stopped, and it comes back under
   * its own id and name; or the engine was typed into a terminal, which adopts it. Also when the terminal row has
   * adopted that engine already (a build with the engine fix but not this one), as long as no conversation is bound.
   */
  const holds = (observed: DiscoveredTerminalAgent, row: RegisteredSession): boolean => !isTerminalEngine(observed.engine)
    && (isTerminalEngine(row.engine) || (!!row.terminalHost && !row.sessionId && row.engine === observed.engine))
  /**
   * What `updateRuntimes` and `updateProcessIdentity` would change: the panes and the primary one, active, the pane
   * marked available, the process, and the gateway and grid its command line says.
   */
  const placeMoved = (observed: DiscoveredTerminalAgent, row: RegisteredSession): boolean =>
    !isDeepStrictEqual(row.runtimes, observed.runtimes) || row.primaryRuntimeKey !== observed.primaryRuntimeKey
    || !row.active || !registry.terminalAvailable(row.agentId)
    || !isDeepStrictEqual(row.processIdentity, observed.processIdentity)
    || (observed.gateway !== undefined && row.gateway !== observed.gateway)
    || (observed.grid !== undefined && !isDeepStrictEqual(row.grid, observed.grid))
  const bypassMoved = (observed: DiscoveredTerminalAgent, row: RegisteredSession): boolean =>
    (row.bypassPermission === true) !== bypassPermissionActive(observed.engine, observed.args)
  /** The mode the argv names, for a row that recorded none. */
  const modeToLearn = (observed: DiscoveredTerminalAgent, row: RegisteredSession): string | null =>
    row.permissionMode ? null : permissionModeFromArgv(observed.engine, observed.args)
  const codexHomeToLearn = (observed: DiscoveredTerminalAgent, row: RegisteredSession): boolean => !!observed.codexHome && !row.codexHome
  const hermesHomeToLearn = (observed: DiscoveredTerminalAgent, row: RegisteredSession): boolean => !!observed.hermesHome && !row.hermesHome
  /** No conversation bound, or a hold on it: a woken one is announced rather than attached. */
  const unbound = (row: RegisteredSession): boolean => !row.sessionId || !!row.identityHold
  /** What a registration writes: not the process or the routes, which discovery's own updates rewrite. */
  const bindingOf = (row: RegisteredSession): string => JSON.stringify([row.sessionId, row.boundAt, row.transcriptPath])
  const unsettled = (observed: DiscoveredTerminalAgent, row: RegisteredSession): boolean => resumeWaits(row) || unready(row)
    || holds(observed, row) || placeMoved(observed, row) || bypassMoved(observed, row) || modeToLearn(observed, row) !== null
    || codexHomeToLearn(observed, row) || hermesHomeToLearn(observed, row) || unbound(row)

  const onDiscovered = async (observed: DiscoveredTerminalAgent): Promise<PassAnswer> => {
    if (observed.engine === 'openclaw' && !await showsOpenclaw(observed)) return openclawMayShow(observed)
    const launching = observed.runtimes
      .map((runtime) => registry.byRuntimeEngine(runtime, observed.engine))
      .find((entry) => entry?.launch?.state !== 'ready')
    const authority = observedAuthority(observed)
    const opened = await registry.openProcessAgent({
      engine: observed.engine,
      runtimes: observed.runtimes,
      primaryRuntimeKey: observed.primaryRuntimeKey,
      cwd: observed.cwd,
      processIdentity: observed.processIdentity,
      gateway: observed.gateway,
      grid: observed.grid,
      codexHome: observed.codexHome,
    }, authority)
    if (!opened || !authority.committed(opened.entry)) return
    attach(opened.entry)
    for (const evicted of opened.evicted) {
      console.log(`[discovery] ${observed.primaryRuntimeKey} replaced ${sid(evicted.agentId)}`)
      // ⚠️ THE REGISTRY ALREADY DROPPED IT; NOBODY HAD TOLD THE CLIENTS. That
      // is the whole bug behind "two sessions, one of them frozen": resuming
      // an engine in a pane another agent owned takes the pane away, and an
      // agent with no pane can never be opened again — but the app kept the
      // row until someone hit Reload machines by hand, and opening it landed
      // on TERMINAL FROZEN. This is the same call the hook path already makes
      // for the same situation (see onRegistered below).
      await forgetSession(evicted.sessionId || evicted.agentId, {
        force: true,
        agentId: evicted.agentId,
        captured: evicted,
      })
    }
    if (!authority.committed(opened.entry)) return
    // Tell the pane takeover only after every displaced owner's cleanup and the final authority check.
    const predecessor = opened.evicted[0]
    if (opened.isNew && predecessor) taken(predecessor.agentId, opened.entry)

    if (opened.isNew || launching) {
      console.log(`[discovery] ${sid(opened.entry.agentId)} opened · engine=${observed.engine} · terminal=${observed.primaryRuntimeKey}`)
      announceSession(opened.entry)
    }
    return bindObservedAgent(observed)
  }
  const onObserved = async (observed: DiscoveredTerminalAgent, current: RegisteredSession): Promise<PassAnswer> => {
    if (resumeWaits(current)) return
    if (current.awaitsEngine) {
      // The one it waited for, unless that has ended: this one is then the person's, in the shell that is left (#6146).
      const state = await terminals.backendFor(primaryRuntime(current))?.paneState(primaryRuntime(current), rowPaneServer(current, primaryRuntime(current))) ?? 'unknown'
      if (state === 'unknown') return 'soon'
      if (engineEnded(state)) { await onDormant(current, 'awaited engine ended'); return 'soon' }
    }
    waiting.delete(current.agentId)
    // A first task OpenClaw never took failed the launch while its TUI ran on (bind.ts): confirming that same process
    // would make the agent ready again and hide why. A new process in the pane is a new start, confirmed as any.
    if (current.launch?.state === 'failed' && current.launch.error === OPENCLAW_FIRST_TASK.error
      && sameProcessIdentity(current.processIdentity, observed.processIdentity)) return
    if (observed.engine === 'openclaw' && current.engine !== 'openclaw' && !await showsOpenclaw(observed)) return openclawMayShow(observed)
    const wasDormant = !current.active
    // Read BEFORE the update, because the update is what overwrites it. `undefined` means the command
    // line says nothing of the grid, which never counts as a move (lib/gridAssignmentWire.ts `gridAssignmentEvidence`).
    const gridMoved = observed.grid !== undefined
      && !sameGridAssignment(current.grid ?? null, observed.grid)
    const wasLaunching = unready(current)
    // A restart's engine it waited for, shown starting till now (agentFrame.ts `shownLaunch`): told once it is there (#6186).
    const wasAwaited = !!current.awaitsEngine && !current.processIdentity && !!comingNow(current.agentId)
    const boundAs = bindingOf(current)
    // Not typed in: the engine of the harness this pane belonged to never stopped. It comes back under its own id
    // and name, and the terminal tile moves to it; nothing is restarted.
    const owner = holds(observed, current) && firstLook(current, observed) ? archivedOwner(current, observed) : undefined
    const authority = observedAuthority(observed, current)
    let revived: RegisteredSession | null = null
    if (owner) {
      try { revived = await registry.reinstateArchived(current.agentId, owner, observed.processIdentity, authority) }
      catch (error) {
        looked.delete(`${current.agentId}\u0000${observed.processIdentity.pid}\u0000${observed.processIdentity.startMarker}`)
        throw error
      }
      if (!revived || !authority.committed(revived)) {
        looked.delete(`${current.agentId}\u0000${observed.processIdentity.pid}\u0000${observed.processIdentity.startMarker}`)
        return
      }
    }
    if (revived) {
      try { stoppedAgents.remove(revived.agentId) } catch (error) {
        console.warn(`[discovery] ${sid(revived.agentId)} archive could not be removed: ${errorKind(error)}`)
      }
      console.log(`[discovery] ${sid(revived.agentId)} back from the archive · its ${observed.engine} never stopped`
        + ` · ${observed.primaryRuntimeKey} · terminal ${sid(current.agentId)} gone`)
      send({ type: 'agent_deleted', payload: { agentId: current.agentId, successor: revived.agentId } })
      announceSession(revived)
      return onObserved(observed, revived)
    }
    // Somebody typed an engine into a terminal. The row becomes that engine's agent — same id,
    // same pane — and from here on is handled exactly like one the app launched: bound by its
    // hooks, watched for turns, listed on the dial. `adopted` makes the announce below
    // unconditional, since the engine changing is the one fact the app must not miss.
    // The agent whose engine ended in this pane, read before the adopt takes it off the row.
    const previous = current.previousAgentId
    const adopting = isTerminalEngine(current.engine) && !isTerminalEngine(observed.engine)
    const adopted = adopting
      ? await registry.adoptEngine(current.agentId, observed.engine, observed.processIdentity, authority, {
        runtimes: observed.runtimes, primaryRuntimeKey: observed.primaryRuntimeKey, gateway: observed.gateway, grid: observed.grid })
      : null
    if (adopting && (!adopted || !authority.committed(adopted))) return
    if (adopted) current = registry.byAgent(adopted.agentId)!
    if (wasLaunching && !adopted) {
      const publication = await registry.confirmLaunch(current.agentId, { processIdentity: observed.processIdentity,
        runtimes: observed.runtimes, primaryRuntimeKey: observed.primaryRuntimeKey, gateway: observed.gateway, grid: observed.grid }, authority)
      if (publication.state !== 'confirmed' || !publication.entry || !authority.committed(publication.entry)) return
      current = registry.byAgent(publication.entry.agentId)!
    }
    if (adopted) console.log(`[discovery] ${sid(current.agentId)} terminal → ${observed.engine} · ${observed.primaryRuntimeKey}`)
    if (adopted && previous) paneTaken(previous, adopted)
    if (!wasLaunching && !adopted && placeMoved(observed, current)) {
      registry.updateRuntimes(current.agentId, observed.runtimes, observed.primaryRuntimeKey)
      registry.updateProcessIdentity(current.agentId, observed.processIdentity, observed.gateway, observed.grid)
    }
    // The live argv is the truth about the bypass flag, and this is the one place every running
    // agent passes through — so a row written before the flag was persisted at all (or by a build
    // that did not yet) learns it here, before any pane recreation ever needs it.
    // `observed.engine`, not `current.engine`: for a terminal that just adopted one, the row's
    // engine was `terminal` a line ago, which has no bypass flag and would read every launch as "no".
    registry.setBypassPermission(current.agentId, bypassPermissionActive(observed.engine, observed.args))
    // And the exact MODE, fill-only: a row that recorded one at create is authoritative, and one
    // that never did (adopted from a terminal, written by an older build, created by a path that
    // passes no mode) learns it from the same argv — so its restart brings back
    // `--dangerously-skip-permissions`, not the auto mode `bypassPermission` alone would pick.
    const mode = modeToLearn(observed, current)
    if (mode) registry.setPermissionMode(current.agentId, mode)
    // Same idea for a Codex profile: a row that never learned which CODEX_HOME its process runs
    // under learns it from the process, before the hook path validates a transcript against it.
    // Fill-only — a profile the row already knows is never re-derived.
    if (codexHomeToLearn(observed, current)) registry.setCodexHome(current.agentId, observed.codexHome!)
    // …and a Hermes home the same way, from the store its process holds open. A row that learns it here never
    // has to look its session up store by store (openharness#191). The daemon's path of a sandbox's home is marked, so
    // a relaunch does not export it. A home the row has is never marked: a descriptor cannot tell an older daemon's
    // row from one Harness launched by name, whose relaunch must export it.
    if (hermesHomeToLearn(observed, current)) {
      registry.setHermesHome(current.agentId, observed.hermesHome!, observed.hermesHomeDerived === true)
    }
    // And it is looked at again for the services that follow agents: whatever path brought this agent back to running,
    // it passes here (decision 14), and a viewer follows its harness's update. The registry's row now, not the scan's.
    const live = registry.byAgent(current.agentId)
    if (live) attach(live)
    // This live process, in this row's own pane, is what "started" means — for a resumed row as
    // much as any other. A resume used to be held back here until its `SessionStart` hook landed,
    // on the grounds that only the hook proves WHICH conversation reopened. Two things were wrong
    // with that. The hook does not always come: measured on machine-remote-1, both resume-only
    // codex rows carried `lastHookAt: 0` while every fresh launch beside them had hooked, and one
    // of them sat at "Starting" for 19 hours over a pane its owner could type in — re-attached and
    // re-announced every 5s for the whole time, because `wasLaunching` stays true for a row that
    // nothing will ever mark ready (openharness#189). And nothing was actually protected by the
    // wait: a hook of the resumed process that names another conversation binds it as a rotation
    // (`registry.register`), whatever is written here.
    const soon = await bindObservedAgent(observed)
    if (wasAwaited && !wasDormant && !wasLaunching && !adopted) {
      const taken = registry.byAgent(current.agentId)
      if (taken?.processIdentity) { comingOver(current.agentId); announceSession(taken) }
    }
    if (wasDormant || wasLaunching || adopted) {
      const active = registry.byAgent(current.agentId)
      if (!active) return soon
      // A binding made while this pass looked was made by a registration, and that registration's follow attaches it
      // (agents/bind.ts `handleRegistered`), with the first-turn rule only it knows. A plain attach here could read first
      // and fold a new agent's first turn as history, which no window was then told (#6073). Known limit: a hook that ran
      // while the daemon was down writes its binding into the registry file, and a save that merges it during this pass
      // leaves it unattached until the agent's next hook. The attach below is for the binding the row already had: the
      // daemon's start, a resume still launching, a wake.
      if (unbound(active) || bindingOf(active) !== boundAs) {
        syncRecapPool()
        announceSession(active)
        return soon
      }
      // Not awaited: the attach reads this agent's whole history, and this callback runs inside the
      // reconcile pass whose completion is what publishes `discoveryReady`. One agent's slow store
      // must not hold the pass — or, at boot, the app. The tracker runs a few of these at a time.
      const authority = paneReadIdentity(active)
      void attachSession(active).then((attached) => {
        const latest = registry.byAgent(active.agentId)
        if (paneReadIdentity(latest) !== authority || latest?.identityHold) return
        if (!attached) {
          registry.setActive(active.agentId, false)
          return
        }
        syncRecapPool()
        announceSession(active)
      }).catch((err) => {
        console.error(`[discovery] ${sid(active.agentId)} attach failed:`, errorKind(err))
      })
      return soon
    }
    // An agent that was already awake changed grid under us. Nobody was told: this branch wrote the
    // new assignment into the registry and stopped, so the app went on drawing the old one until
    // its own 60s reconciliation tick happened to notice — a minute of an agent's header naming a
    // grid it had left. The retarget path has always announced (it is the same fact, arriving by a
    // different door); this is the door an engine's own `exec` comes through, which is what an
    // install-then-launch does the moment the install finishes.
    if (!gridMoved) return soon
    const refreshed = registry.byAgent(current.agentId)
    if (refreshed) announceSession(refreshed)
    return soon
  }
  /**
   * An observation the pass last applied to [row], which still records it: settled when nothing above is due for it
   * and no bind pass is either, and then only looked at, for the services that follow agents. The bind's answer may
   * wait on a stat, so it is asked first: what is checked after it is the row as it is then.
   */
  const onUnchanged = async (observed: DiscoveredTerminalAgent, row: RegisteredSession): Promise<boolean> => {
    if (await bindDue(row) || unsettled(observed, row)) return false
    const live = registry.byAgent(row.agentId)
    if (live) attach(live)
    return true
  }
  const onDormant = async (agent: RegisteredSession, reason: AbsenceReason): Promise<void> => {
    if (!agent.active || agent.launch?.state === 'held') return
    const selected = structuredClone(agent), runtime = primaryRuntime(selected)
    const backend = terminals.backendFor(runtime)
    const current = () => operationCurrent?.(selected.agentId) !== false
      && terminals.backendFor(runtime) === backend && matchesLaunchReceipt(registry.byAgent(selected.agentId), selected)
    // Until the pane says its engine exited (#6146). A person's Restart or Stop ends the wait for one that never comes.
    const awaited = async () => !!agent.awaitsEngine && !!backend && !engineEnded(await backend.paneState(runtime, rowPaneServer(agent, runtime)))
    if (await awaited()) {
      for (const id of waiting) if (!registry.byAgent(id)) waiting.delete(id)
      if (!waiting.has(agent.agentId)) console.log(`[discovery] ${sid(agent.agentId)} waits for its engine · ${agent.engine}`)
      waiting.add(agent.agentId)
      return
    }
    invalidateTerminalControl(agent.agentId)
    input.forget(agent.agentId)
    deviceInput.forget(agent.agentId)
    if (agent.sessionId) {
      questionWatcher.stop(agent.sessionId)
      stopHeartbeat(agent.sessionId)
    }
    // An OpenClaw TUI whose config has no Gateway token prints so and exits, before it binds a session. Its launch
    // failed, saying what to run, and the agent stays for show to find instead of becoming a terminal.
    if (agent.engine === 'openclaw' && !agent.sessionId) {
      const read = await backend?.capture(runtime, undefined, paneServers.of(agent.agentId, runtime))
      if (read?.state === 'succeeded' && readOpenclawScreen(read.value).state === 'no-token') {
        if (!current()) return
        const failed = registry.setLaunch(agent.agentId, { state: 'failed', error: 'OPENCLAW_NO_TOKEN', detail: OPENCLAW_STATES.noToken })
        if (failed) announceSession(failed)
        console.log(`[discovery] ${sid(agent.agentId)} failed · ${OPENCLAW_STATES.noToken}`)
        return
      }
    }
    // Preserve the conversation's public identity and give the surviving shell its own row.
    // A starting install is not an exited engine; strict uncertain starts keep their reservation.
    if (agent.resumeOnly && agent.launch?.state === 'failed') {
      // No backend to ask, or no server on record, is a pane nobody could read: it stays, like one tmux could not answer for.
      const server = paneServers.of(agent.agentId, runtime)
      const pane = runtime.backend === 'tmux' && !server ? 'unknown' : await backend?.paneState(runtime, server) ?? 'unknown'
      // An unconfirmed install/startup can still be about to launch the engine. Do not
      // turn its live shell into permission to start another one. A pane that is gone is the
      // reconciler's to remove, and one tmux could not read says nothing: both stay as they are.
      if (typeof pane === 'string' || (!pane.dead && pane.engineExit == null)) return
    }
    if (agent.launch?.state !== 'starting') {
      const retained = await retainExitedSession(selected, true, { current, refresh: async () => {
        if (!backend || !current() || (agent.awaitsEngine ? await awaited() : await resolvePaneEngineProcess(backend, runtime, selected.engine, paneServers.of(agent.agentId, runtime)))) {
          throw new IdentityReadUnavailable('the observed engine exit changed before publication')
        }
      } }, { dormant: true })
      if (retained.state !== 'confirmed') return
      if (agent.resumeOnly) stoppedAgents.finishResume(agent.agentId)
      console.log(`[discovery] ${sid(agent.agentId)} retained · ${reason}`)
      return
    }
    registry.setActive(agent.agentId, false)
    console.log(`[discovery] ${sid(agent.agentId)} dormant · ${reason}`)
    announceSession(agent)
  }
  /**
   * Agents whose terminal server ended while their engine still ran, kept for a second look, by agent and process: an
   * engine still exiting then reads as running, and such an agent, retired at once, left its tab (#5708). Only rows still
   * in the registry.
   */
  const kept = new Set<string>()
  const keptKey = (agent: RegisteredSession): string =>
    `${agent.agentId}\u0000${agent.processIdentity?.pid}\u0000${agent.processIdentity?.startMarker}`
  const onRemoved = async (agent: RegisteredSession, reason: AbsenceReason): Promise<PassAnswer> => {
    // A missing waiting shell does not end the conversation held for preparation/recovery.
    if (agent.launch?.state === 'held') {
      registry.setActive(agent.agentId, false)
      announceSession(agent)
      return
    }
    // A pane absent because RESTORE never ran is not a pane the person closed. Retiring it here
    // would archive a row whose tmux pane was simply never rebuilt, and the person would have to
    // Open each one by hand; keeping it dormant leaves the next daemon — the fixed one — something
    // to restore.
    if (restoreDegraded(agent.agentId)) {
      console.log(`[discovery] ${sid(agent.agentId)} kept · restore did not run this boot · ${reason}`)
      registry.setActive(agent.agentId, false)
      announceSession(agent)
      return
    }
    for (const key of kept) if (!registry.byAgent(key.slice(0, key.indexOf('\u0000')))) kept.delete(key)
    // Kept at a first look: this is its second, whatever this pass's reason. A new server that answered meanwhile makes
    // it no less a pane that ended with its server.
    const second = kept.delete(keptKey(agent))
    // Its terminal server ended, and every pane with it: nobody closed this agent. Retired as closed, every agent's
    // `agent_deleted` closed every tab's panes on the desk (#5407). Saved instead, and announced as saved: each pane
    // stays, says Stopped, and Opens the conversation again on whatever server runs by then. Archived like any other
    // stopped harness, so a stale pane id a new server hands out again never names it.
    // Not a shell: a person's `exit` in the last shell pane ends the server too (tmux keeps no shell pane whose
    // process exited), and that pane was closed, with nothing to Open. Retired as before.
    const serverGone = (second || reason === TERMINAL_SERVER_GONE) && !isTerminalEngine(agent.engine)
    const engine = serverGone ? (await checkPidRuntime(agent)).state : null
    if (stopping()) return
    // Told to stop before the removal is written, it is refused, and the pass with it, as by a registry already closed.
    const authority = { current: () => !stopping() }
    // An engine that may still run: one still exiting reads as running, so the agent stays as it is, dormant in its tab,
    // and the next pass, which comes soon, looks once more. One still running then runs on: a server whose socket was
    // removed reads as none while its engines run on, and an Open would start a second one. Retired as before.
    if (serverGone && engine !== 'gone' && !second) {
      kept.add(keptKey(agent))
      registry.setActive(agent.agentId, false)
      announceSession(agent)
      return 'soon'
    }
    if (engine === 'gone') {
      console.log(second ? `[discovery] ${sid(agent.agentId)} saved at a second look · ${TERMINAL_SERVER_GONE}`
        : `[discovery] ${sid(agent.agentId)} saved · ${reason}`)
      await forgetSession(agent.agentId, { force: true, captured: structuredClone(agent), keepViews: true, authority })
      let saved: RegisteredSession | null = null
      try { saved = stoppedAgents.get(agent.agentId) } catch { /* unreadable: its views close, below */ }
      if (saved) {
        // Not awaited: the announcement reads the harness's files, and this runs inside the pass's registry transaction.
        void publishStoppedAgent(saved).catch((error: unknown) => {
          console.warn(`[discovery] ${sid(agent.agentId)} saved, not announced · ${errorKind(error)}`)
        })
        return
      }
      // Nothing to announce as saved: the windows are told as for any other removal, or they show it running.
      console.warn(`[discovery] ${sid(agent.agentId)} saved, its saved record unreadable; its views close`)
      send({ type: 'agent_deleted', payload: { agentId: agent.agentId, retained: true } })
      sendCommander({ type: 'agent_deleted', payload: { agentId: agent.agentId } })
      return
    }
    console.log(`[discovery] ${sid(agent.agentId)} removed · ${reason}`)
    await forgetSession(agent.agentId, { force: true, captured: structuredClone(agent), authority })
  }
  const onTerminalAvailability = (agent: RegisteredSession, available: boolean): void => {
    const changed = registry.terminalAvailable(agent.agentId) !== available
    registry.setTerminalAvailable(agent.agentId, available)
    // A shell has no engine process to observe, so nothing else reactivates it after the core's start marked every row
    // dormant: its pane being live (on whichever pty host serves it) is all the evidence there is. Held and failed
    // launches are inactive on purpose.
    const revive = available && isTerminalEngine(agent.engine) && !agent.active
      && agent.launch?.state !== 'held' && agent.launch?.state !== 'failed'
    if (revive) registry.setActive(agent.agentId, true)
    if (available && (changed || revive)) announceSession(agent)
  }
  const saveUnsaved = (): void => registry.saveUnsaved()
  return { onDiscovered, onObserved, onUnchanged, onDormant, onRemoved, onTerminalAvailability, saveUnsaved }
}
