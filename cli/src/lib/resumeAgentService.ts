/** Exact-resume lifecycle shared by the daemon and its isolated acceptance tests. */
import { homeRefusal, inItsHome } from '../core/agents/restartHome.js'
import { transcriptSize, type RelaunchMarks } from '../core/transcripts/relaunch.js'
import { isTerminalEngine } from '../engines/types.js'
import { installedDsh } from '../dsh/installed.js'
import { engineKeepsTranscriptFile, matchesLaunchReceipt, registry as liveRegistry, type LaunchPublication, type ProcessIdentity, type RegisteredSession, type RegistryAuthority } from './registry.js'
import { controlTranscriptEvidence } from '../engines/transcriptBindings.js'
import { materializeResumeTranscript } from '../engines/resumeTranscript.js'
import { IdentityReadUnavailable } from '../engines/kit/identityScan.js'
import { ResumePreparationError } from '../engines/facets/resumeRepair.js'
import type { StoppedAgentStore } from './stoppedAgents.js'
import { holdsResumedConversation, reconfirmed, resumeStoppedAgent, waitForResumedAgent, resumeChanged, resumeUnconfirmed, RESUME_READINESS_BUDGET_MS } from './resumeStoppedAgent.js'
import { checkPidRuntime } from './deleteAgentFallback.js'
import { checkSessionRuntime, publishEngine, resolvePaneEngineProcess } from './paneEngineProcess.js'
import { engineBin, enginePathOverride } from './engineBin.js'
import { engineInstallRecipe } from './engineInstall.js'
import type { ClearBackgroundJob } from '../engines/facets/backgroundJob.js'
import { buildEngineLaunchArgv, dropPermissionFlagIfUnsupported, engineLaunchEnv, permissionModeApproves, permissionModeFlags, refusePermissionFlagIfUnsupported } from './engineLaunch.js'
import { folderNotAnswering, workspaceMissing } from './workspaceCheck.js'
import { buildHarnessSessionLabel } from './harnessSessionLabel.js'
import { createAndRegisterPane, type CreateAgentPaneDeps } from './createAgentPane.js'
import type { LaunchOverrides, LaunchOverridesResult } from './launchOverrides.js'
import { launchedGrid, type GridAssignment } from './gridAssignmentWire.js'
import type { AgentRestartCoordinator } from './restartAgent.js'
import { missingBackendCode, terminalTargetOf, type TerminalBackend } from './terminalBackend.js'
import { windowsLaunchRefusal } from './windows/launch.js'
import { isWindowsHeldPane, windowsPaneLaunch } from './windows/engineStart.js'
import { paneServers } from './paneServers.js'
import { sameProcessIdentity, sameTerminalPlacement } from './terminalRuntime.js'
import type { TerminalRuntimeRef } from './terminalTypes.js'
import { harnessPermissionEnvironment } from './harnessDefaults.js'
import { codeOrLength, errorKind } from './log.js'

export interface ResumeAgentServiceDeps {
  registry: Pick<typeof liveRegistry, 'byAgent' | 'bySession' | 'resumePendingAgent' | 'setLaunch' | 'confirmLaunch'>
  stoppedAgents: StoppedAgentStore
  /** Where a resumed harness's new pane is made (main.ts `createBackend`); null with no backend ready. */
  createBackend: (CreateAgentPaneDeps['tmuxBackend'] & Pick<TerminalBackend, 'releaseHold'>) | null
  /** What a resume answers when [createBackend] is null: the configured backend's own code (terminalBackend.ts
   *  `noBackendCode`); `TMUX_UNAVAILABLE`, as before, by default. */
  noBackendCode?: string
  /** The backend that holds [runtime] (`terminals.backendFor`): a pane is asked about on its own backend, tmux's
   *  first on a row that has one (`terminalTargetOf`). */
  backendFor(runtime: TerminalRuntimeRef): Pick<TerminalBackend, 'paneState' | 'rootProcess' | 'inventory' | 'releaseHold'> | undefined
  restartJobs: AgentRestartCoordinator
  stopJobs: ReadonlyMap<string, Promise<void>>
  pinnedControls: { has(agentId: string): boolean }
  retainExitedSession(session: RegisteredSession, paneAlive: boolean, authority?: RegistryAuthority): Promise<LaunchPublication>
  announceSession(session: RegisteredSession): void
  relaunchOverrides(session: RegisteredSession, source: RegisteredSession, current: () => boolean): Promise<LaunchOverridesResult>
  /** Its history made resumable, replaced only while [current] holds; true when it was (core/agents/launch.ts). */
  prepareSessionResume(session: RegisteredSession, current: () => boolean): Promise<boolean>
  /** Stops a Claude Code background job holding the session before `--resume`, in its worker (core/engines/backgroundJobs.ts). */
  stopBackgroundJob?: ClearBackgroundJob
  refreshGridWebSearch(agentId: string, overrides: LaunchOverrides): void
  clearDeleted(agentId: string): void
  /** A look at the resumed agent, for the services that follow agents (core/agentLife.ts `running`): its harness's viewer
   *  and its browser come back with it. */
  attach(session: RegisteredSession): void
  /** Follows a session: its history read, then its tail (core/transcripts/attach.ts). */
  attachSession(session: RegisteredSession): Promise<boolean>
  /** Where the relaunched engine's own writing begins, for the attach that follows (core/transcripts/relaunch.ts). */
  relaunchMarks?: Pick<RelaunchMarks, 'note'>
}

/** A history that could not be prepared, and which check refused it: on 2026-10-26, 10 of 17 failed resumes were
 *  this and nothing said why. The check goes in the reply for its counter and in the log, beside the error's kind:
 *  never its message, which can carry a profile path, a token or a line of the conversation (review of #1777). */
function preparationFailed(agent: string, error: unknown) {
  const reason = error instanceof ResumePreparationError ? error.kind : 'other'
  console.warn(`[resume] ${agent} · resume preparation failed: ${reason}: ${errorKind(error)}`)
  return { ok: false as const, error: 'RESUME_PREPARATION_FAILED', reason,
    detail: reason === 'changed_during' ? 'Codex is still writing this conversation. Try again once it stops.'
      : 'Could not prepare the saved conversation. Its history has been retained.' }
}

export function createResumeAgentService(deps: ResumeAgentServiceDeps) {
  const { registry, stoppedAgents, createBackend, noBackendCode = 'TMUX_UNAVAILABLE', backendFor, restartJobs, stopJobs, pinnedControls,
    retainExitedSession, announceSession, relaunchOverrides, prepareSessionResume,
    refreshGridWebSearch, clearDeleted, attach, attachSession, relaunchMarks, stopBackgroundJob } = deps
  const resumeConversations = new Set<string>()
  /** Same short form every other `[…]` line in the daemon logs uses. */
  const sid = (id: string) => id.slice(0, 8)

  /**
   * A reservation nothing can still be using, taken over.
   *
   * `beginResume` reserves an agent before tmux allocation so that a crash in the window between
   * allocating a pane and persisting its row cannot be followed by a second process for the same
   * conversation. It is deliberately NOT released on an unverified outcome — which is right, and
   * which also means a reservation whose owner died leaves the harness unresumable for good: every
   * later Enter is refused before it looks at anything, with "the saved conversation has not been
   * confirmed yet" over a harness nobody is confirming.
   *
   * Age settles it. The readiness wait is the longest a resume can legitimately hold this, so an
   * older reservation belongs to an operation that is over. By then the crash window it guards is
   * closed too: a pane that outlived it has had many reconcile passes to be discovered, given a row
   * and bound to its conversation, and `canLaunch` — which has already returned true to get here —
   * checks both the registry and the saved process before any of this runs.
   */
  const retakeStaleReservation = (agentId: string): string | null => {
    const heldSince = stoppedAgents.resumeReservedAt(agentId)
    if (heldSince === null || Date.now() - heldSince <= RESUME_READINESS_BUDGET_MS) return null
    console.log(`[resume] ${sid(agentId)} taking over a reservation held since ${new Date(heldSince).toISOString()} · its owner is gone`)
    stoppedAgents.finishResume(agentId)
    return stoppedAgents.beginResume(agentId)
  }
  const confirmedResume = (saved: RegisteredSession) => {
    const row = registry.byAgent(saved.agentId)
    // Its own process moving it onto another conversation since leaves it the same resume.
    return !!row && row.engine === saved.engine && (row.sessionId === saved.sessionId
      ? row.transcriptPath === saved.transcriptPath : holdsResumedConversation(row, saved.sessionId, saved.processIdentity))
      && row.registeredAt === saved.registeredAt
      && row.codexHome === saved.codexHome && row.claudeHome === saved.claudeHome && row.hermesHome === saved.hermesHome
      && (saved.processIdentity ? sameProcessIdentity(saved.processIdentity, row.processIdentity)
        && saved.processIdentity.executable === row.processIdentity?.executable : !row.processIdentity)
      && JSON.stringify([row.runtimes, row.primaryRuntimeKey, row.launchArgs, row.grid, row.launch])
        === JSON.stringify([saved.runtimes, saved.primaryRuntimeKey, saved.launchArgs, saved.grid, saved.launch])
  }
  /** [grid]: the one the resume's launch put its engine on, written with its process. */
  const waitForResume = async (entry: RegisteredSession, current: () => boolean, grid: GridAssignment | null, launchArgs?: string[]) => {
    // Registry observations may update the same object; pin the route being verified.
    const saved = structuredClone(entry)
    // The engine the pane last showed: a row it moved onto another conversation is still this resume's.
    let seen: ProcessIdentity | null = null
    const ownsRoute = () => {
      const row = registry.byAgent(saved.agentId)
      const latest = row && terminalTargetOf(row, backendFor)
      return current() && row?.engine === saved.engine && holdsResumedConversation(row, saved.sessionId, seen)
        && row.tmuxPane === saved.tmuxPane && latest?.backend === target?.backend
        && !!latest && !!target && sameTerminalPlacement(latest.runtime, target.runtime)
    }
    // A resume to confirm runs in one of the row's panes, asked of the backend it is on (tmux's first). One with no
    // pane on a backend here is not confirmed here: the code names the backend missing (TMUX_UNAVAILABLE for tmux).
    const target = terminalTargetOf(saved, backendFor)
    if (!target) return { ok: false as const, error: missingBackendCode(saved) }
    const { backend: terminal, runtime } = target
    const paneState = () => terminal.paneState(runtime, paneServers.of(saved.agentId, runtime))
    // A second look at an unconfirmed resume: the verdict is withdrawn before the check, or the
    // readiness probe would return it straight back. The desk sees the tile leave "Start failed".
    const unconfirmed = ownsRoute() ? registry.byAgent(saved.agentId) : undefined
    if (unconfirmed?.launch?.state === 'failed' && reconfirmed(unconfirmed.launch.error)) {
      // No await separates the verified row above from this synchronous update.
      announceSession(registry.setLaunch(saved.agentId, { state: 'starting' })!)
    }
    const shell = isTerminalEngine(saved.engine)
    const result = shell ? { ok: true as const, session: saved, resumed: true } : await waitForResumedAgent(saved, {
      current: ownsRoute,
      session: () => registry.byAgent(saved.agentId),
      process: async () => {
        const found = await resolvePaneEngineProcess(terminal, runtime, saved.engine, paneServers.of(saved.agentId, runtime))
        if (found) seen = found
        return found
      },
      pane: paneState,
      sleep: ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.() }),
    })
    if (!ownsRoute()) return resumeChanged
    if (result.ok) {
      const process = shell ? null : result.session.processIdentity
      if (!process && !shell) return resumeChanged
      let ready: RegisteredSession | null
      try {
        const changed = 'the resumed process changed before readiness was saved'
        const published = shell
          ? await registry.confirmLaunch(saved.agentId, { processIdentity: null, grid, launchArgs }, {
            current: ownsRoute,
            refresh: async () => {
              const pane = await paneState()
              if (pane === 'gone' || pane === 'unknown' || pane.dead || pane.engineExit != null) {
                throw new IdentityReadUnavailable('the resumed terminal could not be confirmed')
              }
            },
          })
          : await publishEngine(process!, () => resolvePaneEngineProcess(terminal, runtime, saved.engine, paneServers.of(saved.agentId, runtime)),
            { gone: changed, changed }, (identity, refresh, expires) => {
              if (identity !== process) console.log(`[resume] publication · engine renamed · ${sid(saved.agentId)}`)
              return registry.confirmLaunch(saved.agentId, { processIdentity: identity, grid, launchArgs }, { current: ownsRoute, refresh, expires })
            })
        ready = published.state === 'confirmed' ? published.entry : null
      } catch (error) {
        if (!ownsRoute()) return resumeChanged
        if (error instanceof IdentityReadUnavailable) return resumeUnconfirmed
        throw error
      }
      if (!ready || !ownsRoute() || !confirmedResume(ready)) return resumeChanged
      await terminal.releaseHold(runtime, () => ownsRoute() && confirmedResume(ready!), paneServers.of(saved.agentId, runtime))
      if (!ownsRoute() || !confirmedResume(ready)) return resumeChanged
      stoppedAgents.finishResume(saved.agentId)
      // The row as it is now: one its own process moved onto another conversation is announced on that one.
      const confirmed = registry.byAgent(saved.agentId)!
      const hooked = confirmed.lastHookAt > 0
      console.log(`[resume] ${sid(saved.agentId)} confirmed · engine=${saved.engine}`
        + ` · hook=${hooked ? 'yes' : 'no'} · ${result.resumed ? 'same conversation' : 'fresh'}`)
      announceSession(confirmed)
      // Confirmed by its own process, the conversation is followed whether or not a hook ever comes.
      // Only the hook's registration attached it: discovery attaches a row it finds still launching,
      // and this one is ready already. With its SessionStart refused (round 23: the hook beat the
      // process being recorded) or never sent, nothing attached it, and the resumed agent never showed
      // a turn. A hook that registers later attaches it again, as one does a created agent. Only the
      // conversation it reopened: a resume that started a new one has nothing to follow until the engine
      // names it, and the row's old conversation is not being written any more.
      if (!shell && !hooked && result.resumed) {
        void attachSession(confirmed).catch((error) => {
          console.error(`[resume] ${sid(saved.agentId)} attach failed:`, errorKind(error))
        })
      }
      return { ...result, session: confirmed }
    } else if (result.error !== 'AGENT_CHANGED') {
      const row = registry.byAgent(saved.agentId)!
      const failed = registry.setLaunch(row.agentId, { state: 'failed', error: result.error, detail: result.detail })
      // Logged like the confirmation above, and for the same reason: this verdict clears `active`,
      // makes the desk refuse to open the harness, and is the one a person comes asking about —
      // openharness#189 was hard to place precisely because the resume path said nothing either way.
      console.log(`[resume] ${sid(saved.agentId)} ${codeOrLength(result.error)} · engine=${saved.engine}`)
      announceSession(failed!)
      // A verified exit releases the reservation and keeps the shell/output. Unknown startup
      // keeps both runtime and reservation; another Enter cannot launch a duplicate process.
      if (result.error === 'RESUME_FAILED' && (await checkPidRuntime(row)).state === 'gone') {
        if (!ownsRoute()) return resumeChanged
        const pane = await paneState()
        if (!ownsRoute()) return resumeChanged
        // Only a pane known to be gone or dead loses its row. One tmux could not read keeps it, as a
        // terminal: the reconciler removes it once its scans agree the pane is gone.
        const retained = await retainExitedSession(row, pane === 'unknown' || (pane !== 'gone' && !pane.dead), {
          current: ownsRoute,
          refresh: async () => { if ((await checkPidRuntime(row)).state !== 'gone') throw new IdentityReadUnavailable('the previous engine is not confirmed stopped') },
        })
        if (retained.state === 'confirmed' && current()) stoppedAgents.finishResume(saved.agentId)
      }
    }
    return result
  }

  /** [launchArgs]: the owner's new launch words (an empty list clears them). They build this launch, and become the record's
   *  only once the engine is confirmed back, so a resume that fails anywhere keeps the words that last worked. */
  const resumeStopped = (agentId: string, current: () => boolean, permissionMode?: string, launchArgs?: string[]) => {
  return resumeStoppedAgent({
    live: () => registry.byAgent(agentId),
    saved: () => stoppedAgents.get(agentId),
    current,
    checkLive: async entry => {
      // Its own pane on the backend it is on, tmux's first. A row with none on a backend here cannot be checked.
      const target = terminalTargetOf(entry, backendFor)
      if (!target) return { state: 'unknown', reason: 'Terminal inventory is unavailable.' }
      const { backend: terminal, runtime } = target
      const inventory = await terminal.inventory()
      if (inventory.state !== 'available') return { state: 'unknown', reason: 'Terminal inventory is unavailable.' }
      const paneAlive = inventory.roots.some(root => sameTerminalPlacement(root.runtime, runtime))
      if (isTerminalEngine(entry.engine)) return paneAlive ? { state: 'alive' } : { state: 'gone', reason: 'Shell pane is gone.' }
      const process = await checkPidRuntime(entry)
      if (process.state !== 'gone') {
        if (!paneAlive || process.state === 'unknown') return { state: 'unknown', reason: 'The previous process is not available through its saved terminal.' }
        return checkSessionRuntime(terminal, entry, runtime)
      }
      if (!entry.processIdentity && paneAlive) return { state: 'unknown', reason: 'The engine has not been identified yet.' }
      return process
    },
    retain: async entry => {
      // Its own pane, on the backend it is on: a row with none on a backend here cannot be verified, as with no tmux.
      const selected = structuredClone(entry)
      const target = terminalTargetOf(selected, backendFor)
      const inventory = target && await target.backend.inventory()
      if (inventory?.state !== 'available') throw new Error('Could not verify the previous terminal. Try again.')
      if (!current()) return
      const { runtime } = target!
      const owns = () => current() && backendFor(runtime) === target!.backend && matchesLaunchReceipt(registry.byAgent(selected.agentId), selected)
      if (!owns()) return
      const retained = await retainExitedSession(selected, inventory.roots.some(root => sameTerminalPlacement(root.runtime, runtime)), {
        current: owns,
        refresh: async () => { if (!isTerminalEngine(selected.engine) && (await checkPidRuntime(selected)).state !== 'gone') throw new IdentityReadUnavailable('the previous engine is not confirmed stopped') },
      })
      // Refused because the row was retired ahead of this one (the reconciler removing the row of a pane that died): nothing
      // is left to retain, and the resume checks the harness again, as when the row changed before this began (above).
      if (retained.state !== 'confirmed' && owns()) throw new IdentityReadUnavailable('the previous engine exit is not durably confirmed')
    },
    // A launch already made: its record is the row's, written when its pane was registered (`refreshGridWebSearch`).
    waitForReady: saved => waitForResume(saved, current, launchedGrid(saved.gridLaunch), launchArgs),
    canLaunch: async saved => {
      await stopJobs.get(agentId)
      return !registry.bySession(saved.sessionId) && (await checkPidRuntime(saved)).state === 'gone'
    },
    launch: async (saved, resumeSessionId) => {
      // As a create with no backend ready answers (core/agents/create.ts).
      if (!createBackend) return { ok: false, error: noBackendCode }
      // An explicit change is checked before allocating anything, and is persisted with the
      // resumed row. Ordinary Open keeps the saved mode, including the older-engine fallback.
      if (permissionMode !== undefined) {
        if (!permissionModeFlags(saved.engine, permissionMode)) return { ok: false, error: 'INVALID_PERMISSION_MODE' }
        const choice = { permissionMode, bypassPermission: permissionModeApproves(permissionMode) }
        saved = { ...saved, ...choice }
      }
      if (saved.grid && !saved.gridLaunch) return { ok: false, error: 'GRID_CREDENTIAL_REQUIRED', detail: 'The saved provider configuration is unavailable.' }
      if (saved.dsh && !installedDsh(saved.dsh)) return { ok: false, error: 'INVALID_DSH', detail: 'Install this harness from the Harness Store before resuming it.' }
      if (!saved.cwd) return { ok: false, error: 'CWD_NOT_FOUND', detail: 'The saved project folder is no longer available.' }
      const cwd = saved.cwd
      // Opened in the home its conversation is in, which a Claude Code started by hand has no word of in its row (#5751).
      // Asked before the folder's own look: the one check after both says whether this resume is still current.
      const own = await inItsHome(saved, 'resume')
      const refused = await folderNotAnswering(cwd)
      if (!current()) return resumeChanged
      if (refused) return refused
      const missing = workspaceMissing(cwd)
      if (missing) return missing
      if (typeof own === 'string') return homeRefusal(own, 'resume')
      saved = own
      // Only for an engine whose conversation IS a file. opencode, kilo, hermes and devin keep
      // theirs in a database, so they have no transcript to point at and demanding one here refused
      // a resume that works — after the harness had already been paused.
      if (resumeSessionId && engineKeepsTranscriptFile(saved.engine) && !saved.transcriptPath) {
        return { ok: false, error: 'RESUME_UNAVAILABLE', detail: 'The saved conversation file is unavailable. Start a new conversation separately.' }
      }
      const sourceEvidence = () => resumeSessionId && engineKeepsTranscriptFile(saved.engine)
        ? controlTranscriptEvidence(saved.engine, resumeSessionId, saved.transcriptPath!, saved.codexHome ?? undefined, saved.cwd) : undefined
      // Match the registry's globally unique conversation index, including aliases/profiles.
      const key = saved.sessionId || saved.agentId
      if (resumeConversations.has(key)) return { ok: false, error: 'AGENT_BUSY' }
      resumeConversations.add(key)
      let token: string | null = null
      let allocationAttempted = false
      try {
        // Reserve before materializing cold history too: two Open requests must not rewrite a
        // conversation an earlier, unconfirmed allocation might still be using.
        token = stoppedAgents.beginResume(agentId)
        if (!token) token = retakeStaleReservation(agentId)
        if (!token) return resumeUnconfirmed
        if (resumeSessionId && saved.transcriptPath) {
          saved = { ...saved, transcriptPath: await materializeResumeTranscript(saved.engine, resumeSessionId,
            saved.transcriptPath, saved.codexHome ?? undefined, () => current() && !registry.bySession(saved.sessionId)) }
          if (!current()) return resumeChanged
        }
        let transcript = sourceEvidence()
        if (transcript) saved = { ...saved, transcriptPath: transcript.path }
        let sourceError: unknown
        const sourceCurrent = () => {
          if (!current() || sourceError) return false
          if (saved.sessionId && registry.bySession(saved.sessionId)) {
            sourceError = new IdentityReadUnavailable('another live harness owns this conversation')
            return false
          }
          try { transcript?.verify(); return true }
          catch (error) { sourceError = error; return false }
        }
        const built = await relaunchOverrides(saved, launchArgs ? { ...saved, launchArgs } : saved, sourceCurrent)
        if (sourceError) throw sourceError
        transcript?.verify()
        if (!built.ok) return built
        if (!current()) return resumeChanged
        if (permissionMode !== undefined) {
          const refusal = await refusePermissionFlagIfUnsupported(saved.engine,
            { permissionMode, bypassPermission: permissionModeApproves(permissionMode) }, undefined, built.overrides.native)
          if (!sourceCurrent()) return resumeChanged
          if (refusal) return { ok: false, ...refusal }
        }
        if (resumeSessionId) {
          // Replaced only while this resume holds, and no other live harness has taken the conversation since.
          let replaced: boolean
          try { replaced = await prepareSessionResume(saved, () => current() && !(saved.sessionId && registry.bySession(saved.sessionId))) } catch (error) {
            if (error instanceof IdentityReadUnavailable) throw error
            return preparationFailed(sid(saved.agentId), error)
          }
          if (!current()) return resumeChanged
          // A history the repair replaced, checked byte for byte against the one proven, earns a new proof of the same
          // conversation before the next await; any other must still be the file proven before it.
          if (replaced) transcript = sourceEvidence()
          else transcript?.verify()
        }
        if (saved.sessionId && registry.bySession(saved.sessionId)) return { ok: false, error: 'AGENT_BUSY' }
        // Everything the engine writes from here on is its own, and live: the attach after it folds the
        // conversation only up to this byte. Taken after the history is prepared, which can rewrite it.
        if (resumeSessionId && saved.sessionId && saved.transcriptPath) {
          const offset = transcriptSize(saved.transcriptPath)
          // A resume always starts a new engine: a turn left open before it is over.
          if (offset !== null) relaunchMarks?.note(saved.sessionId, offset, true)
        }
        const { extraArgs, ownerArgs, clearEnv } = built.overrides
        const launchEnv = permissionMode === undefined ? built.overrides.env
          : harnessPermissionEnvironment(saved.engine, built.overrides.env, permissionMode)
        // The engine may have been downgraded since this harness was paused. Nobody is waiting on
        // the mode the way they are waiting on the harness, so the flag goes and the launch stays
        // (openharness#285). The row keeps its recorded mode; discovery re-derives the live one.
        const savedPermission = {
          permissionMode: saved.permissionMode ?? null,
          bypassPermission: saved.bypassPermission === true,
        }
        const { choice: permission, droppedFlag, nativeHold } = permissionMode === undefined
          ? await dropPermissionFlagIfUnsupported(saved.engine, savedPermission, undefined, built.overrides.native)
          : { choice: savedPermission, droppedFlag: null }
        transcript?.verify()
        if (!current()) return resumeChanged
        if (nativeHold || built.overrides.native?.current() === false) return { ok: false, error: 'NATIVE_LAUNCH_HELD', detail: nativeHold ?? 'Waiting for fresh executable and hook evidence.' }
        if (droppedFlag) {
          console.warn(`[resume] ${sid(saved.agentId)} · ${saved.engine} does not take ${droppedFlag}`
            + ` · resuming in Ask · update ${saved.engine} to get ${saved.permissionMode ?? 'Auto'} back`)
        }
        // Claude Code refuses `--resume` on a session a `claude --bg` job still has open ("that session
        // is running in the background … run `claude attach …` or `claude stop …` first"). Claude only.
        // `native` is the captured launch for every ordinary local Claude run (launchOverrides.ts), not
        // just grid — it is NOT a signal the pane is elsewhere, so it must not gate this off. A DSH
        // agent's pane is the one case that may run on a different host entirely, whose jobs store this
        // process cannot see (and must not touch).
        if (resumeSessionId && saved.engine === 'claude' && !saved.dsh) {
          // The exact environment the pane is about to get (built below as `paneEnv`): `launchEnv`
          // already carries a native launch's own CLAUDE_CONFIG_DIR (launchOverrides.ts merges
          // `native.environment` into it), and `engineLaunchEnv` adds Windows's own-process variables.
          await stopBackgroundJob?.(saved.engine, {
            bin: engineBin(saved.engine), sessionId: resumeSessionId,
            env: { ...process.env, ...launchEnv, ...engineLaunchEnv(saved.engine, built.overrides.native) },
          }, line => console.log(`[resume] ${sid(saved.agentId)} ${line}`))
          transcript?.verify()
          if (!current()) return resumeChanged
        }
        const options = {
          ...(built.overrides.native ? { native: built.overrides.native } : {}),
          resumeSessionId,
          agentId: saved.agentId,
          bypassPermission: permission.bypassPermission === true,
          ...(permission.permissionMode ? { permissionMode: permission.permissionMode } : {}),
          cwd,
          ...(extraArgs.length ? { extraArgs } : {}),
          ...(ownerArgs?.length ? { ownerArgs } : {}),
          ...(clearEnv.length ? { clearEnv } : {}),
          ...(launchEnv.HARNESS_DSH ? { harnessNode: true } : {}),
          installIfMissing: enginePathOverride(saved.engine) ? undefined : engineInstallRecipe(saved.engine),
        }
        // Windows refuses a batch-file engine whose arguments cmd.exe would read (windows/launch.ts): this row alone.
        let argv: string[]
        try { argv = buildEngineLaunchArgv(saved.engine, options) } catch (error) { return windowsLaunchRefusal(error) }
        // Windows: the variables the argv's `/usr/bin/env` prefix carries elsewhere, last (engineLaunchEnv).
        const paneEnv = { ...launchEnv, ...engineLaunchEnv(saved.engine, built.overrides.native) }
        transcript?.verify()
        if (!current()) return resumeChanged
        clearDeleted(agentId)
        if (saved.sessionId) clearDeleted(saved.sessionId)
        // Only actual dispatch can leave an unknown allocation. A held backend
        // gate releases the reservation so recovery may retry without spawning twice.
        const result = await createAndRegisterPane({
          current: () => sourceCurrent() && built.overrides.native?.current() !== false,
          ...(built.overrides.native ? { nativeToken: built.overrides.native.token } : {}),
          onDispatch: () => { allocationAttempted = true },
          tmuxBackend: { ...createBackend, create: async request => {
            const result = await createBackend.create(request)
            if (result.dispatch !== 'not_started') allocationAttempted = true
            return result
          }, kill: (...args) => createBackend.kill(...args) },
          registry: { openPendingAgent: async input => sourceCurrent()
            ? registry.resumePendingAgent(saved, input.runtimes, input.nativeToken, { current: sourceCurrent }) : null },
          maxAttempts: 1,
          engine: saved.engine,
          sessionLabel: buildHarnessSessionLabel(saved.engine),
          argv: () => argv,
          // Windows: the workspace to start in and the shell the pane becomes after the engine (windows/engineStart.ts).
          paneLaunch: windowsPaneLaunch(saved.engine, { ...options, held: isWindowsHeldPane(argv) }),
          ...(Object.keys(paneEnv).length ? { env: paneEnv } : {}),
        })
        if (sourceError) throw sourceError
        if (!result.ok) {
          if (result.error === 'TMUX_UNAVAILABLE') {
            stoppedAgents.finishResume(agentId, token)
            return { ok: false, error: result.error, detail: result.detail }
          }
          return resumeUnconfirmed
        }
        const { pending, spawned } = result
        if (!current()) {
          // Stop may have completed while allocation was awaiting its tmux reply.
          // The newly claimed runtime still belongs to this cancelled operation.
          const killed = await createBackend.kill(spawned.runtime, undefined, spawned.server)
          if (killed.state === 'succeeded') {
            const selected = structuredClone(pending)
            const retained = await retainExitedSession(pending, false, { current: () => matchesLaunchReceipt(registry.byAgent(agentId), selected) })
            if (retained.state === 'confirmed') stoppedAgents.finishResume(agentId, token)
          }
          return resumeChanged
        }
        if (!matchesLaunchReceipt(registry.byAgent(pending.agentId), pending)) return resumeChanged
        refreshGridWebSearch(pending.agentId, built.overrides)
        const refreshed = registry.byAgent(pending.agentId)
        // Admission replies are detached. Only the two launch metadata fields above may have changed.
        if (!current() || !refreshed || !matchesLaunchReceipt(refreshed, { ...pending,
          gridLaunch: refreshed.gridLaunch, gridWebSearch: refreshed.gridWebSearch })) return resumeChanged
        const resumed = structuredClone(refreshed)
        announceSession(resumed)
        if (isTerminalEngine(saved.engine)) return await waitForResume(resumed, current, resumed.grid ?? null, launchArgs)
        attach(resumed)
        return await waitForResume(resumed, current, launchedGrid(built.overrides.gridLaunchRecord?.override), launchArgs)
      } catch (error) {
        if (error instanceof IdentityReadUnavailable) return { ok: false,
          error: allocationAttempted ? 'RESUME_UNCONFIRMED' : error.code, detail: error.message }
        throw error
      } finally {
        if (token && !allocationAttempted) stoppedAgents.finishResume(agentId, token)
        resumeConversations.delete(key)
      }
    },
  })
  }

  return (agentId: string, permissionMode?: string, launchArgs?: string[]) => restartJobs.run(agentId, async current => {
    await stopJobs.get(agentId)
    if (!current()) return resumeChanged
    if (pinnedControls.has(agentId)) return { ok: false, error: 'AGENT_BUSY' }
    const result = await resumeStopped(agentId, current, permissionMode, launchArgs)
    // Open may attach to an already running session. It must never claim to have changed that
    // process's permissions, including when another client started it during this request.
    if (result.ok && permissionMode !== undefined && result.session.permissionMode !== permissionMode) {
      return { ok: false, error: 'PERMISSION_CHANGE_REQUIRES_STOP', detail: 'Stop this harness before changing its permission mode.' }
    }
    return result
  }, permissionMode === undefined ? 'resume' : `resume:${permissionMode}`, launchArgs && JSON.stringify(launchArgs))

}
