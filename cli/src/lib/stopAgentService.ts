/** Stop retains the logical session before retiring its process and terminal. */
import { externalResumePending } from './externalResume.js'
import { captureResumeIdentity } from './captureResumeIdentity.js'
import { isTerminalEngine } from '../engines/types.js'
import { IdentityReadUnavailable, ObservedConversationUnavailable } from '../engines/kit/identityScan.js'
import { controlTranscriptEvidence, engineKeepsTranscriptFile } from '../engines/transcriptBindings.js'
import { withHermesHome, type registry as liveRegistry, type RegisteredSession, type RegistryAuthority } from './registry.js'
import type { StoppedAgentStore } from './stoppedAgents.js'
import type { AgentRestartCoordinator } from './restartAgent.js'
import type { TerminalBackend } from './terminalBackend.js'
import { rowPaneServer } from './paneServers.js'
import { PANE_OUT_OF_REACH, type TerminalRuntimeRef } from './terminalTypes.js'
import { sameProcessIdentity, terminalRouteKey } from './terminalRuntime.js'
import { sid } from './log.js'
import { checkPidRuntime, terminateDeletedAgent } from './deleteAgentFallback.js'
import { signalAgentProcess } from './processSignals.js'
import { engineDescendants, treeSurvivors } from './processTree.js'

export interface StopAgentServiceDeps {
  settlePane?: (agentId: string) => Promise<void>
  cancelExternal?: (entry: RegisteredSession, current: () => boolean) => Promise<boolean>
  registry: Pick<typeof liveRegistry, 'resolve' | 'list'>
  stoppedAgents: StoppedAgentStore
  restartJobs: AgentRestartCoordinator
  stopJobs: Map<string, Promise<void>>
  /** The backend that holds [runtime] (`terminals.backendFor`): each of the row's panes is closed by its own. A pane on
   *  a backend this daemon does not have is left alone, as a tmux pane was with no tmux. */
  backendFor(runtime: TerminalRuntimeRef): Pick<TerminalBackend, 'kill' | 'paneState'> | undefined
  /** The tmux server the agent's pane is on (`terminals.serverOf`): the pane is closed on that one only. */
  serverOf(agentId: string, runtime: TerminalRuntimeRef): Promise<string | undefined>
  agentReconciler: {
    suppress(session: RegisteredSession): void
    holdRoute(route: string): void
    releaseRoute(route: string): void
    nudge(): void
    /** `TerminalAgentReconciler.endedWithServer`: such a pane is closed already, and one of its id is someone else's.
     *  Absent, none is known to have ended. */
    endedWithServer?(session: RegisteredSession): boolean
  }
  forgetSession(agentId: string, options: { force: true; captured?: RegisteredSession; authority?: RegistryAuthority }): Promise<void>
  markDeleted(agentId: string): void
  clearDeleted(agentId: string): void
  /**
   * Unload the conversation from its engine's own server (Codex's shared app-server) before its client is
   * signalled: core/engines/nativeControls.ts, the engine's worker speaking its protocol under a grant.
   */
  stopNative(session: RegisteredSession, current: () => boolean, confirmUnusedConversation?: (session: RegisteredSession) => Promise<boolean>): Promise<void>
  /** The pause between reads of a guest's process while it leaves (tests pass one that returns at once). */
  wait?(ms: number): Promise<void>
  /** Reads the engine's descendants, which the stop ends with it (processTree.ts); the real two by default. */
  processTree?: { descendants: typeof engineDescendants; survivors: typeof treeSurvivors }
}
/** How long a guest's engine has to leave once its pane closed, read every GUEST_EXIT_STEP_MS. */
const GUEST_EXIT_WAIT_MS = 5_000
const GUEST_EXIT_STEP_MS = 250
export class AgentStopError extends Error {
  readonly code = 'STOP_UNCONFIRMED'
}

const unconfirmed = () => new AgentStopError('Could not confirm that the harness stopped. Its saved conversation is safe. Try stopping again.')

export interface StopAgentOptions {
  /** Synchronous cancellation/identity fence at the actual signal boundary. */
  current?(): boolean
  /** A Close must earn its permission again after saving, immediately before signalling. */
  beforeStop?(session: RegisteredSession): Promise<void>
  /** Retain native history before exit, then include anything the engine flushed while exiting. */
  checkpoint?(session: RegisteredSession, phase: 'before' | 'after'): Promise<void>
  /** Fresh proof that an unbound chat has never started and its composer is empty. */
  confirmUnusedConversation?(session: RegisteredSession): Promise<boolean>
  /**
   * A close of a harness still starting that waited for its first conversation in vain (closeAgentService.ts): when its
   * conversation cannot be read, it is stopped without one, and this is called. Never for a conversation once bound.
   */
  withoutConversation?(): void
}

// Hooks rebuild registry objects. Compare stable values, never JavaScript object
// identity or property ordering, while retaining the exact PID-reuse guard.
const runtimeIdentity = (entry: RegisteredSession | undefined, withProcess = true) => entry ? JSON.stringify([
  entry.engine, entry.registeredAt, entry.cwd,
  entry.codexHome ?? null, entry.hermesHome ?? null,
  ...(withProcess ? [entry.processIdentity?.pid, entry.processIdentity?.executable, entry.processIdentity?.startMarker, entry.processIdentity?.startTicks] : []),
  entry.runtimes.map(terminalRouteKey).sort(),
]) : null
const bindingIdentity = (entry: RegisteredSession) => JSON.stringify([
  entry.sessionId, entry.transcriptPath, entry.boundAt, entry.evidenceRevision,
])

export function createStopAgentService(deps: StopAgentServiceDeps) {
  const { registry, stoppedAgents, restartJobs, stopJobs, backendFor, serverOf, agentReconciler,
    forgetSession, markDeleted, clearDeleted, stopNative } = deps
  const wait = deps.wait ?? (ms => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.() }))
  const processTree = deps.processTree ?? { descendants: engineDescendants, survivors: treeSurvivors }
  /** A guest's engine, its pane closed, has left: read from the process table, which shows every user's processes. An
   *  unreadable table is not proof that it left. The process is the row's latest: one still starting gains it while its
   *  screen is saved, and an older copy without one would read as gone at once. */
  const guestLeft = async (agentId: string, s: RegisteredSession): Promise<boolean> => {
    const processIdentity = registry.resolve(agentId)?.processIdentity ?? s.processIdentity
    for (let waited = 0; ; waited += GUEST_EXIT_STEP_MS) {
      if ((await checkPidRuntime({ engine: s.engine, processIdentity })).state === 'gone') return true
      if (waited >= GUEST_EXIT_WAIT_MS) return false
      await wait(GUEST_EXIT_STEP_MS)
    }
  }
  return (target: string, options: StopAgentOptions = {}) => {
    const sessionId = registry.resolve(target)?.agentId ?? target
    const existing = stopJobs.get(sessionId)
    if (existing) return existing
    restartJobs.cancel(sessionId)
    const job = Promise.resolve().then(async () => {
      await deps.settlePane?.(sessionId)
      // Before the row is read: the pass a pane with no server on record needs may change it.
      const servers = new Map<string, string | undefined>()
      for (const runtime of registry.resolve(sessionId)?.runtimes ?? []) servers.set(terminalRouteKey(runtime), await serverOf(sessionId, runtime))
      const live = registry.resolve(sessionId)
      if (!live) return
      if (externalResumePending(live.externalResume)) {
        try {
          if (!deps.cancelExternal || !await deps.cancelExternal(live, () => options.current?.() !== false)) throw new Error('Adoption cancellation is unavailable.')
        } catch (error) { throw new AgentStopError(error instanceof Error ? error.message : 'Adoption could not be cancelled.') }
        return
      }
      // A row still starting has no process yet, and the one it gains while this stop runs is the engine
      // it launched, not a replacement. Comparing it refused every Stop pressed on a starting agent with
      // "Harness changed… Try stopping again" (e2e/races.e2e.ts). The process is still checked exactly
      // before it is signalled; a row with no process at all is retired with its pane.
      const starting = !live.processIdentity
      const identity = runtimeIdentity(live, !starting)
      const conversation = live.sessionId
      let binding = conversation ? bindingIdentity(live) : undefined
      const sameTarget = () => {
        const current = registry.resolve(sessionId)
        return runtimeIdentity(current, !starting) === identity && (!conversation || current!.sessionId === conversation)
          && (binding === undefined || bindingIdentity(current!) === binding)
      }
      // A guest's harness runs as the guest's own OS user (docs/plans/2026-10-19-guest-machine-sharing-plan.md). This
      // daemon can neither read that process's descriptors (the native control probe exits 75: macOS refuses
      // proc_pidinfo for another user's process) nor signal it (EPERM), so every Stop of one was refused, "Conversation
      // identity is held", and the guest could not close it (measured on a Mac sharing with a guest, 2026-10-22). It is
      // never relaunched (GUEST_HARNESS_REFUSAL), so no native resume identity is kept for it: its screen is saved, and its
      // pane, which is this daemon's, is closed. sudo hands the hangup to the guest's engine, as closing any terminal
      // does, and the stop is confirmed only once that process has left.
      const guest = !!live.guest
      const captured = guest ? { ...live } : await captureResumeIdentity({ ...live }).catch((error: unknown) => {
        if (!options.withoutConversation || conversation || live.transcriptPath || live.boundAt != null
          || !(error instanceof IdentityReadUnavailable) || error instanceof ObservedConversationUnavailable) throw error
        options.withoutConversation()
        return { ...live }
      })
      // Discovery or a hook may have updated this row while reading the native store.
      // A replacement process must never be stopped using an older snapshot.
      if (!sameTarget() || options.current?.() === false) {
        throw new AgentStopError('Harness changed while saving its conversation. Try stopping again.')
      }
      const current = registry.resolve(sessionId)!
      const s = current.sessionId && current.sessionId !== captured.sessionId ? { ...current } : withHermesHome({ ...current, sessionId: captured.sessionId,
        transcriptPath: captured.transcriptPath, boundAt: captured.boundAt, source: captured.source }, captured)
      binding = bindingIdentity(current)
      const transcript = !guest && s.sessionId && s.transcriptPath && engineKeepsTranscriptFile(s.engine)
        ? controlTranscriptEvidence(s.engine, s.sessionId, s.transcriptPath, s.codexHome ?? undefined, s.cwd) : undefined
      let nativeIdentityError: IdentityReadUnavailable | undefined
      const verifyTranscript = () => {
        try { transcript?.verify() } catch (error) {
          if (error instanceof IdentityReadUnavailable) nativeIdentityError = error
          throw error
        }
      }
      // Saving precedes every mutation. A storage failure leaves the live agent alone.
      stoppedAgents.save(s)
      await options.checkpoint?.(s, 'before')
      verifyTranscript()
      // None of a row whose pane ended with its server, kept for the core's second look (#5708): that pane is closed
      // already, and a new server numbers its panes from %0 again, so one of its id is someone else's.
      const ended = agentReconciler.endedWithServer?.(s)
      const panes = (ended ? [] : s.runtimes).flatMap(runtime => {
        const terminal = backendFor(runtime)
        return terminal ? [{ runtime, terminal, server: servers.get(terminalRouteKey(runtime)) ?? rowPaneServer(s, runtime) }] : []
      })
      // No process of it to end or to prove: closing its pane is what ends it.
      const byPane = isTerminalEngine(s.engine) || guest || !s.processIdentity
      // A tmux pane with no server on record may be anyone's: it is left open, and what may be ended without closing it is
      // decided here, before any signal.
      const left = new Set<TerminalRuntimeRef>()
      for (const { runtime, terminal, server } of panes) {
        if (runtime.backend !== 'tmux' || server || await terminal.paneState(runtime) === 'gone') continue
        if (byPane) throw unconfirmed()
        left.add(runtime)
      }
      await options.beforeStop?.(s)
      verifyTranscript()
      if (!sameTarget() || options.current?.() === false) {
        throw new AgentStopError('Harness changed while saving its conversation. Try stopping again.')
      }
      const routes = s.runtimes.map(terminalRouteKey)
      for (const route of routes) agentReconciler.holdRoute(route)
      try {
        markDeleted(sessionId)
        if (s.sessionId) markDeleted(s.sessionId)
        // (A guest's engine is its own, not this daemon's shared server's.)
        if (!guest) {
          await stopNative(s, () => {
            verifyTranscript()
            return sameTarget() && options.current?.() !== false
          }, options.confirmUnusedConversation).catch(error => { throw nativeIdentityError ?? error })
        }
        if (nativeIdentityError) throw nativeIdentityError
        verifyTranscript()
        // Keep the terminal alive while the engine handles SIGTERM and flushes
        // its native store. Killing tmux in parallel can deliver SIGHUP first.
        const termination = await (isTerminalEngine(s.engine) || guest ? Promise.resolve('gone' as const)
          : terminateDeletedAgent(s, {
            checkRuntime: checkPidRuntime,
            kill: (pid, signal) => {
              verifyTranscript()
              if (!sameTarget() || options.current?.() === false) throw new AgentStopError('The close request was cancelled or changed.')
              // A process another agent names too is not ended here.
              if (registry.list().some(row => row.agentId !== sessionId && sameProcessIdentity(row.processIdentity, s.processIdentity))) throw unconfirmed()
              signalAgentProcess(pid, signal)
            },
            sleep: ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.() }),
            log: message => console.log(message),
            // A tool spawned detached is in neither the engine's group nor the pane's: only its own signal ends it.
            descendants: () => processTree.descendants(s.processIdentity!),
            survivors: processTree.survivors,
          }, 0)).catch(() => 'failed' as const)
        // The process helper catches signal failures. Preserve native evidence holds
        // so a queued Close retries instead of becoming a permanently failed plan.
        if (nativeIdentityError) throw nativeIdentityError
        if (termination === 'failed' || termination === 'not-ours') {
          throw unconfirmed()
        }
        // Never close a replacement's pane, even when our old process exited.
        if (!sameTarget() || options.current?.() === false) {
          throw new AgentStopError('The harness changed while pausing. Check its current state before trying again.')
        }
        verifyTranscript()
        await options.checkpoint?.(s, 'after')
        verifyTranscript()
        if (!sameTarget() || options.current?.() === false) {
          throw new AgentStopError('The harness changed while pausing. Check its current state before trying again.')
        }
        // Every pane on its own backend: tmux's as before, a pty host's through the host, whose kill ends the pane's
        // whole process group (a Job object on Windows), so nothing the stopped harness started keeps running there.
        if (left.size) console.log(`[stop] ${sid(sessionId)} · pane left open · no server on record`)
        const closed = await Promise.allSettled(panes.filter(({ runtime }) => !left.has(runtime)).map(({ runtime, terminal, server }) =>
          terminal.kill(runtime, () => {
            // tmux's notification gate can wait after the preceding check.
            // Carry the original Close permission to the actual kill command.
            verifyTranscript()
            return sameTarget() && options.current?.() !== false
          }, server)))
        if (nativeIdentityError) throw nativeIdentityError
        // Out of reach, the pane has nothing of the agent's left in it once its process has ended.
        if (closed.some(result => result.status !== 'fulfilled' || (result.value.state !== 'succeeded'
          && (byPane || result.value.reason !== PANE_OUT_OF_REACH)))
          || (!ended && (isTerminalEngine(s.engine) || guest) && !panes.length)) {
          throw unconfirmed()
        }
        if (guest && !await guestLeft(sessionId, s)) {
          throw unconfirmed()
        }
        verifyTranscript()
        if (!sameTarget() || options.current?.() === false) {
          throw new AgentStopError('The harness changed while pausing. Check its current state before trying again.')
        }
        if (s.processIdentity) agentReconciler.suppress(s)
        // This publishes agent_deleted. It must follow confirmed termination, or a
        // desktop can display Paused and allow Resume while the old process runs.
        try {
          await forgetSession(sessionId, { force: true, captured: s, authority: {
            current: () => { verifyTranscript(); return sameTarget() && options.current?.() !== false },
            refresh: async () => {
              verifyTranscript()
              const selected = registry.resolve(sessionId)
              if (selected?.processIdentity && !isTerminalEngine(selected.engine) && (await checkPidRuntime(selected)).state !== 'gone') {
                throw new AgentStopError('The stopped process could not be confirmed before publication.')
              }
              verifyTranscript()
            },
          } })
          if (registry.resolve(sessionId)) throw new AgentStopError('The harness changed while its stop was being published.')
        } catch {
          // This verifier refuses before publication; storage uncertainty still keeps the generic Stop failure.
          if (nativeIdentityError) throw nativeIdentityError
          throw new AgentStopError('The stopped harness could not be durably retired. Its saved conversation is safe. Try stopping again.')
        }
        stoppedAgents.finishResume(sessionId)
      } finally {
        clearDeleted(sessionId)
        if (s.sessionId) clearDeleted(s.sessionId)
        for (const route of routes) agentReconciler.releaseRoute(route)
        agentReconciler.nudge()
      }
    }).finally(() => {
      if (stopJobs.get(sessionId) === job) stopJobs.delete(sessionId)
    })
    stopJobs.set(sessionId, job)
    return job
  }
}
