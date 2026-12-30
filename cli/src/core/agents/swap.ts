/**
 * The pane-process swap: kill an agent's engine, respawn it in the pane it was already in, and wait for
 * the new process — what restart and retarget both do, with the restart coordinator that keeps one swap
 * per agent at a time, and the bypass flag the live process was launched with.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 11: docs/design/2026-10-03-harnessd.md).
 */
import { checkPidRuntime, terminateDeletedAgent, TYPED_WAIT_MS, type TerminateOutcome } from '../../lib/deleteAgentFallback.js'
import { engineDescendants, treeSurvivors } from '../../lib/processTree.js'
import { buildEngineCommandArgv, buildEngineLaunchArgv, engineLaunchEnv } from '../../lib/engineLaunch.js'
import { engineBin } from '../../lib/engineBin.js'
import type { ClearBackgroundJob } from '../../engines/facets/backgroundJob.js'
import { windowsLaunchRefusal } from '../../lib/windows/launch.js'
import { isWindowsHeldPane, paneVariables, windowsPaneLaunch } from '../../lib/windows/engineStart.js'
import { mergedLaunchEnv } from './launchEnv.js'
import type { ProcessIdentity, RegisteredSession } from '../../lib/registry.js'
import { AgentRestartCoordinator, engineEnded, type RelaunchArgvOptions, type RestartAgentDeps } from '../../lib/restartAgent.js'
import { processRows } from '../../lib/terminalAgentDiscovery.js'
import type { RestartTarget } from '../../lib/terminalBackend.js'
import { ENGINE_SETTLE_MS, lookupPaneEngineProcess, resolvePaneEngineProcess } from '../../lib/paneEngineProcess.js'
import { bypassPermissionActive } from '../../lib/processTable.js'
import { sameProcessIdentity } from '../../lib/terminalRuntime.js'
import { signalAgentProcess } from '../../lib/processSignals.js'
import type { StopAgentServiceDeps } from '../../lib/stopAgentService.js'
import { paneReadIdentity } from '../transcripts/readIdentity.js'
import { transcriptSize, type RelaunchMarks } from '../transcripts/relaunch.js'
import { isOtherEngine, keepsStore } from '../../engines/otherEngines.js'
import { accountHome } from '../../lib/accountHome.js'
import { keptArgs, type RestartAnswer } from '../../engines/worker/restartProtocol.js'
import type { LaunchOverrides } from '../../lib/launchOverrides.js'
import type { RunningLaunch } from './launch.js'

/** What is typed into an agent's engine around its replacement (#6398): all of it; only the rest of what has begun, while its
 *  end is waited for; or nothing, from the stop to the respawn. */
export type Door = 'open' | 'begun' | 'shut'

export interface PaneSwapDeps {
  restartJobs?: AgentRestartCoordinator
  byAgent: (agentId: string) => RegisteredSession | undefined
  prepareSessionResume: (session: RegisteredSession, current: () => boolean) => Promise<unknown>
  /** Keeps a conversation a swap had to leave for a new one as a stopped harness (lib/keepAbandonedConversation.ts). */
  keepAbandonedConversation: (left: RegisteredSession) => void
  /** The tmux server the agent's pane is on (`terminals.serverOf`): the pane is held, and its engine replaced, on that one only. */
  serverOf: StopAgentServiceDeps['serverOf']
  /** Release the conversation on its engine's server before replacing the terminal client. */
  stopNative: StopAgentServiceDeps['stopNative']
  /** Stops a Claude Code background job holding the session before it is resumed, in its worker (core/engines/backgroundJobs.ts). */
  stopBackgroundJob?: ClearBackgroundJob
  /** Where a new engine's writing begins in its conversation, for the attach that follows (core/transcripts/relaunch.ts). */
  relaunchMarks?: Pick<RelaunchMarks, 'note'>
  /** How long ago something was last typed into the agent's pane, by anyone: 0 while something is. */
  typedAgo: (agentId: string) => number
  /** Its engine is about to be stopped: what is typed into it goes by [now] from here on. */
  door: (agentId: string, now: () => Door) => void
  /** Its engine is being stopped: what was typed into it is told as it stands (#6398). */
  ending: (agentId: string) => void
  /** What the conversation runs now, read from its own file once its old engine has stopped (core/agents/launch.ts). */
  askRunning: (session: RegisteredSession, launch: RunningLaunch) => Promise<RestartAnswer | null>
}

/** An engine writes down what was typed a moment after its Enter (Claude Code 63 to 110 ms, 319 on a slow computer), and
 *  stopped before that it lost it (#6398): it is stopped this long after the last of it, and in [TYPED_WAIT_MS] at the latest. */
const WRITTEN_DOWN_MS = 500, TYPED_POLL_MS = 25

export function createPaneSwap({ byAgent, prepareSessionResume, keepAbandonedConversation, serverOf, stopNative, stopBackgroundJob, relaunchMarks, askRunning, typedAgo, door, ending, restartJobs = new AgentRestartCoordinator() }: PaneSwapDeps) {
  /**
   * The dependencies a pane-process swap needs, for both callers that do one.
   *
   * Restart and retarget are the same mechanism pointed at different ends: kill the engine, respawn it
   * in the pane it was already in, wait for the new process. They differ only in what the replacement
   * is launched WITH — retarget adds the grid's environment and the argv that configures it — so that
   * is the only thing this takes. Written once because two copies of a kill sequence drift, and the
   * half that drifts is the half nobody ran today.
   */
  const sameRestartTarget = (session: RegisteredSession): boolean => {
    const current = byAgent(session.agentId)
    return !!current && current.registeredAt === session.registeredAt
      && current.tmuxPane === session.tmuxPane && current.engine === session.engine
  }

  const paneSwapDeps = (
    session: RegisteredSession,
    /** The row's own pane and the backend it is on (`restartTargetOf`): a swap runs where the row is. */
    { backend, runtime }: RestartTarget,
    launch: { native?: import('../../engines/nativeLaunch.js').NativeLaunch; env?: Record<string, string>; extraArgs?: readonly string[]; ownerArgs?: readonly string[]; clearEnv?: readonly string[]
      /** Names the respawn takes out of what the pane was created with, on a backend with no `clearEnv()` of its own
       *  (the pty host): a retarget home's grid variables. */
      clearPaneEnv?: readonly string[] } & Pick<LaunchOverrides, 'gridLaunchRecord'> = {},
    /** The mode this swap may actually ask for — the row's own, unless the engine on disk has since
     *  stopped taking its flag and the caller dropped it (`dropPermissionFlagIfUnsupported`). */
    permissionMode: string | null = session.permissionMode ?? null,
    current?: () => boolean,
    /** A swap into another home of the engine, its record already written. */
    into?: {
      /** The process to stop: the record before the stop leaves none on the row. */
      process: ProcessIdentity | null
      /** The row as it is in the home this launch goes to: its history is prepared and its size marks the new engine. */
      row: RegisteredSession
      /** Told once, right before anything of the old engine ends (its server's hold on the conversation included). */
      stopping: () => void
      /** Told of each signal that went out to the old engine: it can leave at any moment from then on. */
      signalled: () => void
      /** Its background commands may end: what the old engine started ends with it, as at a Close. An engine that is killed,
       *  or that leaves them, would otherwise have them run on beside the new one. */
      endTree?: boolean
    },
    /** The row as its engine reopens it, whose file the new engine is marked in: a Restart can bring it back in another home. */
    reopens: RegisteredSession = into?.row ?? session,
  ): RestartAgentDeps => {
    const target = { ...session, processIdentity: session.processIdentity && { ...session.processIdentity } }
    const stopped = into ? { ...target, processIdentity: into.process && { ...into.process } } : target
    const reopened = into?.row ?? session
    const heldToken = launch.native?.token
    /** What the conversation ran when its engine stopped, in place of the launch's own model and effort words (#6038). */
    let kept: RestartAnswer | null = null
    const extraArgs = () => keptArgs(session.engine, launch.extraArgs ?? [], kept)
    const identity = paneReadIdentity(target)
    let types: Door = 'open'
    const ownsOriginal = () => current?.() !== false && sameRestartTarget(target)
      && paneReadIdentity(byAgent(target.agentId)) === identity
    /** The server the agent's pane is on, `true` where it needs none (`TerminalBackend.server`). Null when the pane of its
     *  number may be someone else's: another server answers, or none is on record. */
    const server = async () => {
      if (!backend.server) return true
      const on = await serverOf(session.agentId, runtime)
      if (!on || (stopped.awaitsEngine && on !== stopped.awaitsEngine)) return null
      const now = await backend.server()
      return now && now !== on ? null : on
    }
    /** Why the pane of a row that waits for its engine is left as it is: that engine has ended, and what the shell it left
     *  runs is the person's (#6146), or it can't be told. */
    const left = async () => {
      const state = stopped.awaitsEngine ? await backend.paneState(runtime, await serverOf(session.agentId, runtime)) : null
      return state === 'unknown' ? 'failed' : state && engineEnded(state) ? 'not-ours' : null
    }
    const relaunchOptions = (opts: RelaunchArgvOptions) => ({
      ...opts,
      // A fresh start of an engine whose sessions Harness names reopens the agent's own (engineLaunch.ts `agentId`).
      agentId: session.agentId,
      ...(launch.native ? { native: launch.native } : {}),
      // The mode picked at create outranks what the live argv said: `bypassPermission` is a yes/no, and
      // Plan or Accept edits would come back as Ask without it.
      ...(permissionMode ? { permissionMode } : {}),
      ...(session.cwd ? { cwd: session.cwd } : {}),
      ...(extraArgs().length ? { extraArgs: extraArgs() } : {}),
      // The owner's own words, which the argv builder puts last (engineLaunch.ts `ownerArgs`).
      ...(launch.ownerArgs?.length ? { ownerArgs: launch.ownerArgs } : {}),
      // A pane swap onto a grid has to clear the same vendor credentials a fresh create does, for the
      // same reason and against the same failure: an engine re-exec'd with the grid's variables still
      // sees whatever else the pane inherited, and picks its provider from all of it. This was the
      // gap — a create cleared them, then moving that agent onto a grid from the pane header put them
      // straight back, so the engine came up on Anthropic with a grid selected above it.
      //
      // Named by the caller (`buildLaunchOverrides` derives it from what the grid launch provides), so
      // a swap that sets no grid — back to the engine's own login, or a Codex profile's CODEX_HOME —
      // clears nothing. There the user's own variables are the point.
      ...(launch.clearEnv?.length ? { clearEnv: launch.clearEnv } : {}),
      ...(launch.env?.HARNESS_DSH ? { harnessNode: true } : {}),
    })
    return {
      ...(current ? { isCurrent: current } : {}),
      // The history is replaced only while the swap holds, as `restartAgent` judges it (`isCurrent`).
      // Then what it runs is read from that file, which no engine writes now: the relaunch passes it, whatever its account
      // saves (#6038). A read that fails or passes its wait passes nothing, and the restart goes on.
      prepareResume: async () => {
        await prepareSessionResume(reopened, () => current?.() !== false)
        kept = await askRunning(reopened, launch)
      },
      // The conversation the swap meant to reopen: the one a fallback to a fresh start leaves behind.
      keepAbandoned: () => keepAbandonedConversation(target),
      engineEnded: async () => engineEnded(await backend.paneState(runtime, await serverOf(session.agentId, runtime))),
      // Only a backend that can refuse is asked (tmux, too old for `-e`); the pty host takes any environment.
      ...(backend.respawnRefusal ? { respawnRefusal: async () => await server() ? backend.respawnRefusal!(launch.env ? { env: launch.env } : {}) : 'Its terminal did not answer.' } : {}),
      server,
      holdOpen: async () => {
        const result = await backend.holdOpen(runtime, current, await serverOf(session.agentId, runtime))
        return result.state === 'succeeded'
          ? { ok: true }
          : { ok: false, reason: 'reason' in result ? result.reason : 'could not re-arm remain-on-exit' }
      },
      terminate: async (checkAfterMs) => {
        const why = stopped.processIdentity ? null : await left()
        if (why) return why
        let outcome: TerminateOutcome | undefined
        // A message that began now would go with this engine: it waits for the next one, as one sent during the stop does.
        types = 'begun'
        door(session.agentId, () => ownsOriginal() ? types : 'open')
        try {
          for (const until = performance.now() + TYPED_WAIT_MS; typedAgo(session.agentId) < WRITTEN_DOWN_MS && performance.now() < until && ownsOriginal();) {
            await new Promise((resolve) => setTimeout(resolve, TYPED_POLL_MS))
          }
          if (!ownsOriginal()) return 'not-ours'
          // An Enter from here would go to an engine on its way out, its message in no file (#6398): none until the respawn, the
          // engine found not stopped, or the row another's.
          types = 'shut'
          ending(session.agentId)
          into?.stopping()
          // A failed native turn can leave the shared app-server holding its writer lock.
          // Release that conversation before stopping its terminal client.
          await stopNative(stopped, ownsOriginal)
          if (!ownsOriginal()) return 'not-ours'
          // The row names none after a restart that did not see its engine (restart.ts `namingNone`): it can be up since.
          if (!stopped.processIdentity) {
            const found = await lookupPaneEngineProcess(backend, runtime, session.engine, await serverOf(session.agentId, runtime))
            const since = await left()
            if (since || !ownsOriginal()) return since ?? 'not-ours'
            if (!found.ok) return found.unknown ? 'failed' : 'gone'
            stopped.processIdentity = found.identity
          }
          return outcome = await terminateDeletedAgent(stopped, {
            checkRuntime: checkPidRuntime,
            kill: (pid, signal) => { signalAgentProcess(pid, signal); into?.signalled() },
            sleep: (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.() }),
            log: (message) => console.log(message),
            current: ownsOriginal,
            ...(into?.endTree ? { descendants: () => engineDescendants(stopped.processIdentity!), survivors: treeSurvivors } : {}),
          }, checkAfterMs)
        } finally {
          if (outcome !== 'terminated' && outcome !== 'killed' && outcome !== 'gone') types = 'open'
        }
      },
      respawn: async (argv) => {
        types = 'open'
        // Windows: the variables the argv's `/usr/bin/env` prefix carries elsewhere, last (engineLaunchEnv).
        const env = mergedLaunchEnv(launch.env, engineLaunchEnv(session.engine, launch.native))
        const pane = windowsPaneLaunch(session.engine, { ...relaunchOptions({ bypassPermission: false }), held: isWindowsHeldPane(argv) })
        const result = await backend.respawn(runtime, {
          command: argv,
          ...(current ? { current } : {}),
          server: await serverOf(session.agentId, runtime),
          cwd: accountHome(),
          // Windows: the workspace to start in, what this launch alone must not inherit from the host (its own
          // `clearEnv`, a grid's keys: none for a swap that sets no grid), and the shell the pane becomes after the
          // engine (lib/windows/engineStart.ts). Never merged with `clearPaneEnv`, which only takes names out of
          // what the pane was created with, as tmux's `set-environment -u` does.
          ...pane,
          ...paneVariables(pane, env),
          ...(launch.clearPaneEnv?.length ? { clearEnv: launch.clearPaneEnv } : {}),
        })
        return result.state === 'succeeded'
          ? { ok: true }
          : { ok: false, ...(result.state === 'failed' ? { untouched: true } : {}), reason: 'reason' in result ? result.reason : 'tmux respawn-pane did not complete' }
      },
      waitForProcess: async () => {
        // Mirrors onCreateAgent's own discovery budget/backoff shape for the same reason: the engine's
        // interactive-login-shell startup, not the tmux call, is the slow half.
        const SWAP_DISCOVERY_BUDGET_MS = 8_000
        let delayMs = 150
        let waited = 0
        while (waited < SWAP_DISCOVERY_BUDGET_MS) {
          await new Promise((resolve) => setTimeout(resolve, delayMs))
          waited += delayMs
          const found = await resolvePaneEngineProcess(backend, runtime, session.engine, await serverOf(session.agentId, runtime))
          if (found) {
            // Up means still up a moment later: a launch the engine refuses (`codex resume` after an update
            // dropped it) runs for an instant, and seen then, the restart said "resumed" and never fell back
            // to a fresh start (e2e/updates.e2e.ts on Linux, whose faster start put it in the first look).
            await new Promise((resolve) => setTimeout(resolve, ENGINE_SETTLE_MS))
            waited += ENGINE_SETTLE_MS
            const still = await resolvePaneEngineProcess(backend, runtime, session.engine, await serverOf(session.agentId, runtime))
            // The later look: a Node engine started as `node` (Claude Code installed with npm) renames itself
            // (process.title) while settling, which on Linux changes its `comm`, the row's executable, and the
            // publication's refresh compares the executable.
            if (sameProcessIdentity(still, found)) return still
          }
          delayMs = Math.min(delayMs * 2, 750)
        }
        return null
      },
      // The held shell this swap's own launch runs under when the guard held it: only a native launch has a token.
      ...(heldToken && backend.isHeld ? { heldShell: () => backend.isHeld!(runtime, heldToken) } : {}),
      buildArgv: (opts) => buildEngineLaunchArgv(session.engine, relaunchOptions(opts)),
      // The same command, built without its launch script (no file is written), before anything is stopped.
      launchRefusal: (opts) => {
        try { buildEngineCommandArgv(session.engine, relaunchOptions(opts)); return null } catch (error) { return windowsLaunchRefusal(error).detail }
      },
      // Claude only. `launch.native` is the captured launch for every ordinary LOCAL Claude run
      // (launchOverrides.ts), not a signal the pane is elsewhere, so it must not gate this off. A DSH
      // agent's pane is the one case that may run on a different host entirely, whose `claude --bg`
      // jobs this process cannot see.
      ...(session.engine === 'claude' && !session.dsh && stopBackgroundJob ? { stopConflictingJob: () =>
        // The exact environment the pane is about to get, the same way `respawn` above builds it: `launch.env`
        // already carries a native launch's own CLAUDE_CONFIG_DIR (launchOverrides.ts merges `native.environment`
        // into it), and `engineLaunchEnv` adds Windows's own-process variables.
        stopBackgroundJob(session.engine, { bin: engineBin(session.engine), sessionId: session.sessionId,
          env: { ...process.env, ...launch.env, ...engineLaunchEnv(session.engine, launch.native) } }, line => console.log(`[resume] ${line}`)) } : {}),
      // A file engine only: a store engine's worker reads no bytes to mark.
      ...(relaunchMarks && !(isOtherEngine(session.engine) && keepsStore(session.engine)) ? { relaunching: () => {
        const offset = reopens.sessionId && reopens.transcriptPath ? transcriptSize(reopens.transcriptPath) : null
        if (offset !== null) relaunchMarks.note(reopens.sessionId, offset, true)
      } } : {}),
      log: (message) => console.log(message),
    }
  }

  /** The bypass-permission flag the LIVE process was launched with. The fallback behind
   *  `bypassPermissionFor` for a row that recorded neither a mode nor the flag (written before either
   *  was persisted, and not yet seen by a discovery scan); read before anything is signalled. */
  const liveBypassPermission = async (session: RegisteredSession): Promise<boolean> => {
    const identity = session.processIdentity
    if (!identity) return false
    const rows = await processRows()
    const row = rows?.find((candidate) => sameProcessIdentity(candidate, identity))
    return row ? bypassPermissionActive(session.engine, row.args) : false
  }
  return { restartJobs, sameRestartTarget, paneSwapDeps, liveBypassPermission }
}

export type PaneSwap = ReturnType<typeof createPaneSwap>
