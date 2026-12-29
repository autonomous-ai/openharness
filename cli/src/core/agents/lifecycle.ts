/**
 * Stopping, purging and resuming an agent: the archive side of its lifecycle. Stop keeps the
 * conversation on disk to come back to; purge erases it; resume brings a stopped agent back.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 11: docs/design/2026-10-03-harnessd.md).
 */
import type { clearDeleted as clearDeletedFn, markDeleted as markDeletedFn } from '../../lib/deletedSessions.js'
import { PurgeAgentService, type PurgeDeps } from '../../lib/purgeAgentService.js'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import type { SessionStoreEngine } from '../../engines/sessionStoreContracts.js'
import { within } from '../../lib/pathContainment.js'
import type { registry, RegisteredSession } from '../../lib/registry.js'
import { createResumeAgentService, type ResumeAgentServiceDeps } from '../../lib/resumeAgentService.js'
import { moveHeldLine } from '../../lib/hostMove/moveAgent.js'
import { folderNotAnswering } from '../../lib/workspaceCheck.js'
import type { SessionCheckpointStore } from '../../lib/sessionCheckpoint.js'
import type { StoppedAgentStore } from '../../lib/stoppedAgents.js'
import { AgentStopError, createStopAgentService, type StopAgentServiceDeps } from '../../lib/stopAgentService.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'

import { WORKSPACES_OFF, type WorkspacesPort } from '../api.js'
import type { ResumeAgent } from './launches.js'
import { carried } from './restartHome.js'
import { GUEST_HARNESS_REFUSAL } from '../guestPolicy.js'

export interface LifecycleDeps {
  settlePane?: StopAgentServiceDeps['settlePane']
  cancelExternal?: StopAgentServiceDeps['cancelExternal']
  registry: typeof registry
  stoppedAgents: StoppedAgentStore
  restartJobs: StopAgentServiceDeps['restartJobs']
  /** Where a resumed harness's new pane is made. */
  createBackend: ResumeAgentServiceDeps['createBackend']
  /** What a resume answers when [createBackend] is null (terminalBackend.ts `noBackendCode`). */
  noBackendCode?: ResumeAgentServiceDeps['noBackendCode']
  /** The backend that holds a pane (`terminals.backendFor`): stop closes, and resume asks about, each pane on its own. */
  backendFor: (runtime: Parameters<StopAgentServiceDeps['backendFor']>[0]) =>
    (ReturnType<StopAgentServiceDeps['backendFor']> & ReturnType<ResumeAgentServiceDeps['backendFor']>) | undefined
  serverOf: StopAgentServiceDeps['serverOf']
  agentReconciler: StopAgentServiceDeps['agentReconciler']
  forgetSession: StopAgentServiceDeps['forgetSession']
  stopNative: StopAgentServiceDeps['stopNative']
  /** Whether a fresh read of the agent's pane shows a screen its engine draws before any conversation (main.ts reads the
   *  screen, #5640). */
  atFolderTrust?: (session: RegisteredSession) => Promise<boolean>
  /** The same, for an idle pane with an empty composer (a restored agent that never started a conversation). */
  atEmptyComposer?: (session: RegisteredSession) => Promise<boolean>
  markDeleted: typeof markDeletedFn
  clearDeleted: typeof clearDeletedFn
  sessionCheckpoints: SessionCheckpointStore
  /** Where a purged conversation's lines are dropped. Its search entries go as search hears the purge (`purged`). */
  mirror: { deleteHistory(sessionId: string): void }
  /** A purge's other records of the harness. Its told lines in the agent ledger, which the agent cleanup erases in the
   *  edge host (core/api.ts `AgentCleanupPort.forgetTold`), before anything of the harness is deleted here
   *  (purgeAgentService.ts `eraseFirst`): false refuses the purge with nothing deleted. */
  forgetTold: (agentId: string) => Promise<boolean>
  /** And the requests of the creates that made it (lib/agentCreationReceipt.ts), after its conversation
   *  (`eraseRecords`): rejecting refuses the purge. */
  scrubCreated: (agentId: string) => Promise<unknown>
  /** Workspaces, which read and remove a purged harness's worktree: the git is theirs (services/workspaces.ts). Null
   *  while they are off. */
  workspaces: () => WorkspacesPort | null
  /** To every connected window. */
  send: (frame: { type: string; payload: Record<string, unknown> }) => void
  pinnedControls: ResumeAgentServiceDeps['pinnedControls']
  retainExitedSession: ResumeAgentServiceDeps['retainExitedSession']
  announceSession: ResumeAgentServiceDeps['announceSession']
  relaunchOverrides: ResumeAgentServiceDeps['relaunchOverrides']
  prepareSessionResume: ResumeAgentServiceDeps['prepareSessionResume']
  stopBackgroundJob?: ResumeAgentServiceDeps['stopBackgroundJob']
  refreshGridWebSearch: ResumeAgentServiceDeps['refreshGridWebSearch']
  attach: ResumeAgentServiceDeps['attach']
  attachSession: ResumeAgentServiceDeps['attachSession']
  relaunchMarks?: ResumeAgentServiceDeps['relaunchMarks']
  /** An agent was stopped: closed (`agent_close`), Stop Harness, or purged. The services that follow agents hear it
   *  (core/agentLife.ts `stopped`): the harnesses it started close with it (services/agentCleanup.ts). Its browser hears
   *  that it ended from the forget the stop ends with, as for every other way an agent ends. */
  stopped?: (agentId: string) => void
  /** An agent was purged, with [sessionIds], every conversation it had that no other harness has: gone for good, and
   *  the services that follow agents hear it (core/agentLife.ts `purged`): its search entries go, and so do its agent
   *  browser's profile. A stop keeps the profile, so the login survives a resume. */
  purged?: (agentId: string, sessionIds: string[]) => void
  /** An agent a move a dead daemon left may still run beside (main.ts `moveHeld`): no engine of it starts this start. */
  moveHeld?: (agentId: string) => boolean
}

/** What a delete says when the harness's told lines could not be erased: asked first, so nothing of it has gone. The
 *  delete adds what to do (lib/purgeAgentService.ts: the harness is stopped, refresh and try again). */
export const TOLD_NOT_ERASED = 'Harness could not erase what this harness was told, so nothing was deleted.'

export function createAgentLifecycle({
  registry, stoppedAgents, restartJobs, createBackend, noBackendCode, backendFor, serverOf, agentReconciler, forgetSession, markDeleted, clearDeleted, stopNative, settlePane, cancelExternal,
  sessionCheckpoints, mirror, forgetTold, scrubCreated, workspaces, send, pinnedControls, retainExitedSession, announceSession,
  relaunchOverrides, prepareSessionResume, stopBackgroundJob, refreshGridWebSearch, attach, attachSession, relaunchMarks, stopped, purged, atFolderTrust, atEmptyComposer, moveHeld,
}: LifecycleDeps) {
  /**
   * Stop Harness (`agent_delete`) archives its conversation and launch settings, removes the live
   * registry entry, and closes only its exact panes, each on its own backend. Exact PID/start-marker validation guards the engine's
   * SIGTERM/SIGKILL fallback. Engine conversation files, recaps and the Harness name remain on disk.
   */
  const stopJobs = new Map<string, Promise<void>>()
  const stop = createStopAgentService({
    registry, stoppedAgents, restartJobs, stopJobs, backendFor, serverOf, agentReconciler,
    forgetSession, markDeleted, clearDeleted, stopNative, settlePane, cancelExternal,
  })
  /**
   * Every stop goes through here: a window's close and Stop Harness, `harness close`, a purge. Told once the stop is
   * done, never while it can still fail: a harness closed takes the harnesses it started with it, so none of them
   * goes on working, spending the person's tokens, for a starter that will never read it (owner, October 12).
   */
  const stopAgent: typeof stop = (target, options) => {
    const agentId = registry.resolve(target)?.agentId ?? target
    return stop(target, options).then(() => { stopped?.(agentId) })
  }
  const purgeAgentService = new PurgeAgentService({
    live: id => registry.byAgent(id), sessions: () => [...registry.list(), ...stoppedAgents.list()],
    worktrees: () => workspaces() ?? WORKSPACES_OFF,
    stopped: stoppedAgents, checkpoints: sessionCheckpoints, stop: stopAgent,
    restarting: id => restartJobs.busy(id) || stopJobs.has(id),
    atFolderTrust,
    atEmptyComposer,
    // The person reads what was not erased; the cleanup's log has why (services/agentCleanup.ts).
    eraseFirst: async (s) => { if (!await forgetTold(s.agentId)) throw new Error(TOLD_NOT_ERASED) },
    eraseRecords: async (s) => { await scrubCreated(s.agentId) },
    deleted: async (s, conversations) => {
      // Every conversation the harness had that no other harness here has: a run that moved on (`/new`) leaves nothing
      // under its earlier keys, and a harness on the same conversation keeps its recaps, names and search entries (#4901).
      for (const key of conversations) mirror.deleteHistory(key)
      await registry.deleteSavedNames([s.agentId, ...conversations])
      send({ type: 'agent_deleted', payload: { agentId: s.agentId, retained: false } })
      purged?.(s.agentId, conversations)
    },
  })

  const resume = createResumeAgentService({
    registry, stoppedAgents, createBackend, noBackendCode, backendFor, restartJobs, stopJobs, pinnedControls,
    retainExitedSession, announceSession, relaunchOverrides, prepareSessionResume, stopBackgroundJob,
    refreshGridWebSearch, clearDeleted, attach, attachSession, relaunchMarks,
  })
  const resumeAgent: ResumeAgent = (id, permissionMode, launchArgs) => {
    // A pane a stopped move left may still run this conversation's engine, which no record names (its pid was never
    // the row's), so a resume would find the engine gone and start a second one beside it: not this start.
    const heldId = (stoppedAgents.get(id) ?? registry.byAgent(id))?.agentId ?? id
    if (moveHeld?.(heldId)) {
      console.warn(moveHeldLine(heldId))
      return Promise.resolve({ ok: false, error: 'AGENT_BUSY', detail: 'This harness is held until the daemon restarts.' })
    }
    return resumeChecked(id, permissionMode, launchArgs)
  }
  const resumeChecked: ResumeAgent = async (id, permissionMode, launchArgs) => {
    if ((stoppedAgents.get(id) ?? registry.byAgent(id))?.guest) return GUEST_HARNESS_REFUSAL
    if (purgeAgentService.busy(id)) return { ok: false, error: 'AGENT_BUSY' }
    // Before the worktree guard, whose look at the folder would be the first call on a share that does not answer.
    const refused = await folderNotAnswering(stoppedAgents.get(id)?.cwd)
    if (refused) return refused
    // Asked again: resume joins no job until it runs, so a purge that began during the ask passed its own look.
    if (purgeAgentService.busy(id)) return { ok: false, error: 'AGENT_BUSY' }
    if (purgeAgentService.blocksFolder(stoppedAgents.get(id)?.cwd)) return { ok: false, error: 'AGENT_BUSY' }
    return resume(id, permissionMode, launchArgs)
  }
  return { stopJobs, stopAgent, purgeAgentService, resumeAgent }
}

/**
 * The reply to `agent_delete`: Stop Harness, for the agent the frame names. Its validated engine process
 * is signalled and it leaves the list; its recap and name stay for a later resume. Idempotent: a target
 * already gone is still acknowledged, and `agent_deleted` sent again, so the windows and the device
 * converge. A frame that says which conversation it reviewed (`expectedSessionId`) is refused once that
 * conversation has changed, so a stop never lands on a conversation the person did not see. A stop that
 * could not confirm its process ended says so: never a false success.
 *
 * Moved verbatim out of the socket's request switch (docs/design/2026-10-03-harnessd.md).
 */
export function createStopRequest({ byAgent, stop }: {
  byAgent: (agentId: string) => RegisteredSession | undefined
  stop: (agentId: string) => void | Promise<void>
}) {
  return async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const target = (payload.agentId as string | undefined) || (payload.sessionId as string | undefined)
    if (!target) return { error: 'MISSING_AGENT_ID' }
    if (Object.hasOwn(payload, 'expectedSessionId')) {
      const current = byAgent(target)
      if (!current || (current.sessionId || null) !== payload.expectedSessionId) {
        return { error: 'SESSION_CHANGED', detail: 'This conversation changed. Refresh and review it before stopping.' }
      }
    }
    try { await stop(target) }
    catch (error) {
      if (error instanceof IdentityReadUnavailable) return { error: error.code, detail: error.message, held: true, retryable: true }
      if (!(error instanceof AgentStopError)) throw error
      return { error: error.code, detail: error.message }
    }
    return { deleted: true }
  }
}

/**
 * Answers `agent_purge` and `agent_worktree_delete`: permanent deletion, reviewed first. It deletes what
 * the owner chose, so only the owner may ask: the loopback window, or a sealed `web` session. Every
 * request names the identity it reviewed, and a deletion the review it acts on. Detached: a deletion can
 * take seconds, and terminal input and other agents keep flowing meanwhile.
 *
 * Moved verbatim out of the socket's request switch (docs/design/2026-10-03-harnessd.md).
 */
export function createPurgeRequest({ purgeAgentService, invalidateStorage }: {
  /** The purge service, once it exists. */
  purgeAgentService: () => Pick<PurgeAgentService, 'request' | 'worktreeRequest'> | null
  /** Forgets the monitor's storage readings, once something was deleted. */
  invalidateStorage: () => void
}) {
  return (type: string, payload: Record<string, unknown>, asker: { owner: boolean }, reply: (result: Record<string, unknown>) => void): void => {
    if (!asker.owner) { reply({ error: 'OWNER_REQUIRED' }); return }
    const service = purgeAgentService()
    if (!service) { reply({ error: 'UNSUPPORTED' }); return }
    const { agentId, sessionId, createdAt, mode, reviewId, path, discardChanges, choices, includeWorktree } = payload
    const selected = choices && typeof choices === 'object' ? choices as Record<string, unknown> : null
    if (typeof agentId !== 'string' || !(sessionId === null || typeof sessionId === 'string')
      || typeof createdAt !== 'number' || !Number.isFinite(createdAt)
      || (mode !== 'inspect' && mode !== 'delete' && !(type === 'agent_worktree_delete' && mode === 'describe'))
      || (mode === 'delete' && typeof reviewId !== 'string')
      || (choices !== undefined && (!selected
        || typeof selected.sessionData !== 'boolean' || typeof selected.worktreeData !== 'boolean'))) {
      reply({ error: 'INVALID_DELETE_REQUEST' }); return
    }
    const deletion = { agentId, sessionId, createdAt, mode: mode as 'inspect' | 'delete',
      ...(typeof reviewId === 'string' ? { reviewId } : {}),
      ...(typeof path === 'string' ? { path } : {}), discardChanges: discardChanges === true,
      includeWorktree: includeWorktree === true,
      ...(selected ? { choices: { sessionData: selected.sessionData as boolean, worktreeData: selected.worktreeData as boolean } } : {}) }
    const operation = type === 'agent_worktree_delete'
      ? service.worktreeRequest({ ...deletion, mode: mode as 'describe' | 'inspect' | 'delete' })
      : service.request(deletion)
    void operation
      .then(result => {
        if (result.deleted === true || result.worktreeDeleted === true) invalidateStorage()
        reply(result)
      }, () => reply({ error: 'DELETE_FAILED' }))
  }
}

/** The longest path `agent_saved_home` takes: a longer one is no folder of this computer's. */
const PATH_MAX = 4096
const isPath = (value: unknown): value is string => typeof value === 'string' && value.length <= PATH_MAX && isAbsolute(value) && !value.includes('\0')

/**
 * Answers `agent_saved_home`: a stopped agent's record goes to System default, as the account it was on is taken off
 * (services/accounts.ts `remove`, #5895). Its engine's home becomes none, so a resume or a restart comes back on System
 * default, in its conversation there: at the same place under System default's home as under the account's, where a switch
 * puts it (accounts/switcher.ts `carry`). That place is the core's to say, never the asker's: a path asked with is refused.
 * The conversation has to be there already, but for one never written, which goes where it would be. Only a record on
 * `home` now moves: by its own home, or, where it names none, by where its conversation is. One that runs, or is being
 * resumed, is refused. Asked again, it is done once: a record there already is answered done, and nothing is written.
 * Its refusals are codes the usage contract names already (lib/productUsageContract.ts `LAUNCH_ERROR_CODES`).
 */
export function createSavedHomeRequest({ live, stopped, standard }: {
  live: (agentId: string) => RegisteredSession | undefined
  stopped: Pick<StoppedAgentStore, 'get' | 'patch' | 'resumeReservedAt'>
  /** [engine]'s System default home (restartHome.ts `defaultHome`); null while it can't be read. */
  standard: (engine: SessionStoreEngine) => Promise<string | null>
}) {
  const runs = (agentId: string) => live(agentId) !== undefined || stopped.resumeReservedAt(agentId) !== null
  return async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const { agentId, home } = payload
    if (typeof agentId !== 'string' || !isPath(home) || 'transcriptPath' in payload) return { error: 'INVALID_REQUEST' }
    if (runs(agentId)) return { error: 'AGENT_BUSY' }
    try {
      const saved = stopped.get(agentId)
      if (saved?.engine !== 'claude' && saved?.engine !== 'codex') return { error: 'AGENT_NOT_FOUND' }
      const { engine } = saved, field = engine === 'codex' ? 'codexHome' : 'claudeHome', own = saved[field] ?? null
      const path = saved.transcriptPath ?? null, to = await standard(engine)
      if (to === null) return notOnDefault(engine, 'no home')
      if (own === null && (path === null || within(to, path))) return { ok: true }
      if (own !== home && !(own === null && path !== null && within(home, path))) return { error: 'INVALID_HOME' }
      const place = path === null ? null : await placeOnDefault(engine, path, home, to)
      if (place === undefined) return notOnDefault(engine, 'no conversation')
      // It may have been resumed meanwhile.
      if (runs(agentId)) return { error: 'AGENT_BUSY' }
      stopped.patch(agentId, { [field]: null, transcriptPath: place })
      console.log(`[agents] stopped ${engine} · to System default`)
      return { ok: true }
    // The store could not be read or written now: another ask may be.
    } catch { return { error: 'UNAVAILABLE' } }
  }
}

function notOnDefault(engine: SessionStoreEngine, why: string): Record<string, unknown> {
  console.log(`[agents] stopped ${engine} · not to System default · ${why}`)
  return { error: 'CONVERSATION_NOT_COPIED' }
}

/** [path], a conversation of the home [from], at its place under System default's home [to]; undefined where it has none, or
 *  is not there while [path] is. One never written is in neither, and goes where it would be. */
async function placeOnDefault(engine: SessionStoreEngine, path: string, from: string, to: string): Promise<string | undefined> {
  if (await folderNotAnswering(to) || await folderNotAnswering(dirname(path))) return undefined
  const place = carried(engine, path, from, to)
  if (place === null || !within(to, place)) return undefined
  return existsSync(path) && !existsSync(place) ? undefined : place
}
