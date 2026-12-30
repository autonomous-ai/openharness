/**
 * Stop an agent's live engine process and relaunch it in the SAME tmux pane, preserving the pane/agent
 * identity and (best-effort) resuming the same engine conversation.
 *
 * Factored out of cli.ts's `onRestartAgent` the same way deleteAgentFallback.ts factors out delete's
 * kill sequence: a small, dependency-injected core so the kill → respawn → verify → fallback ordering
 * can be exercised without the daemon's registry, tmux, and reconciler wiring. cli.ts owns everything
 * registry-shaped around a call to this function — resolving the session, `agentReconciler.holdRoute` /
 * `releaseRoute`, `registry.updateProcessIdentity`, the backend's `releaseHold`, and `announceSession`.
 */

import { ResumePreparationError } from '../engines/facets/resumeRepair.js'
import type { AgentEngine } from '../engines/types.js'
import type { RegisteredSession, ProcessIdentity } from './registry.js'
import type { TerminateOutcome } from './deleteAgentFallback.js'
import { permissionModeApproves } from './engineLaunch.js'
import { codeOrLength, errorKind } from './log.js'

/**
 * Whether the relaunch approves on its own — from the ROW first, and the live process only for a row
 * that never learned.
 *
 * The row is what create wrote and what discovery keeps in step with the live argv, so it is the
 * answer even once the process is dead or `ps` has failed. Reading the live argv instead was the
 * original design (there was nothing else to read then), and it is what lost the flag: a `ps` that
 * timed out read as "no", and an agent typed into a terminal with the skip-everything flag came back
 * in the auto mode. The mode outranks the boolean — Plan is not a yes — and `buildArgv` reapplies the
 * mode itself; this only settles the yes/no the engines without a mode table launch with.
 */
export async function bypassPermissionFor(
  session: Pick<RegisteredSession, 'permissionMode' | 'bypassPermission'>,
  probeLive: () => Promise<boolean>,
): Promise<boolean> {
  if (session.permissionMode) return permissionModeApproves(session.permissionMode)
  if (session.bypassPermission !== undefined) return session.bypassPermission
  return probeLive()
}

export type RestartOutcome =
  | { ok: true; processIdentity: ProcessIdentity; resumed: boolean }
  /** [held]: its pane is its own launch's held shell (`heldShell`). [respawned]: its look ran out over a respawn that went
   *  out, so its engine may be coming up yet, in a long conversation: the pane says whether it ended (#6186). */
  | { ok: false; detail: string; error?: 'ENGINE_LAUNCH_REFUSED' | 'AGENT_CHANGED'; held?: true; respawned?: { resumed: boolean } }

export type RestartAgentReply =
  | { ok: true; session: RegisteredSession; resumed: boolean }
  /** [reason]: what keeps the harness from being restarted now, or which home it runs in after a failure (restartHome.ts). */
  | { ok: false; error: string; detail?: string; reason?: string }

/*
 * Agents a restart answered as still coming (#6186): its look ran out over a respawn that went out, and the pane does not
 * say its engine ended. For a while the agent shows as starting and another press is told the same; past it, it reads as
 * any agent whose engine was not seen, as before, and a press is a restart again. In memory only: a core that starts
 * again knows none, and nothing of it is written.
 */

/** How long a restart's engine is told as still coming: a resume of a long conversation is seconds, one that hangs as it
 *  starts never ends, and the person keeps every control of it once this is over. */
export const STILL_COMING_MS = 60_000

const until = new Map<string, { at: number; resumed: boolean }>()

/** [agentId]'s engine is still coming from now, [resumed] in its own conversation or not. */
export function stillComing(agentId: string, resumed: boolean): void {
  until.set(agentId, { at: performance.now() + STILL_COMING_MS, resumed })
}

/** Whether [agentId]'s engine is told as still coming now, and in which conversation; undefined once it is not. */
export function comingNow(agentId: string): { resumed: boolean } | undefined {
  const coming = until.get(agentId)
  if (coming && performance.now() <= coming.at) return { resumed: coming.resumed }
  until.delete(agentId)
  return undefined
}

/** [agentId]'s engine is not told as still coming any more: it is there, or something else became of it. */
export function comingOver(agentId: string): void {
  until.delete(agentId)
}

/** One process replacement per agent, even across clients and different receipt
 * IDs. Stop cancels the work before its next process-changing step. */
export class AgentRestartCoordinator {
  private readonly revisions = new Map<string, number>()
  private sequence = 0
  revision(agentId: string): number {
    let revision = this.revisions.get(agentId)
    if (revision === undefined) { revision = ++this.sequence; this.revisions.set(agentId, revision) }
    return revision
  }
  forget(agentId: string): void { this.revisions.delete(agentId) }
  operation(agentId: string): string | undefined { return this.jobs.get(agentId)?.operation }
  private readonly jobs = new Map<string, { operation: string; variant: string; cancelled: boolean; result: Promise<RestartAgentReply> }>()

  /** [variant] tells apart two asks of the same operation that must not share one launch: the launch words a restart
   *  was given. Only the same variant joins a running one; any other is refused, never answered by a launch that did
   *  not carry its words. */
  run(agentId: string, restart: (current: () => boolean) => Promise<RestartAgentReply>, operation = 'restart', variant = ''): Promise<RestartAgentReply> {
    const existing = this.jobs.get(agentId)
    if (existing) return existing.operation === operation && existing.variant === variant ? existing.result
      : Promise.resolve({ ok: false, error: 'AGENT_BUSY', detail: 'Another lifecycle operation is changing this harness.' })
    if (this.revisions.has(agentId)) this.revisions.set(agentId, ++this.sequence)
    const job = { operation, variant, cancelled: false, result: null! as Promise<RestartAgentReply> }
    const current = () => !job.cancelled && this.jobs.get(agentId) === job
    job.result = Promise.resolve().then(async () => {
      if (!current()) return { ok: false, error: 'AGENT_CHANGED' } as const
      const result = await restart(current)
      return current() ? result : { ok: false, error: 'AGENT_CHANGED' } as const
    }).finally(() => {
      if (this.jobs.get(agentId) === job) this.jobs.delete(agentId)
    })
    this.jobs.set(agentId, job)
    return job.result
  }

  busy(agentId: string): boolean { return this.jobs.has(agentId) }

  cancel(agentId: string): void {
    if (this.revisions.has(agentId)) this.revisions.set(agentId, ++this.sequence)
    const job = this.jobs.get(agentId)
    if (job) job.cancelled = true
  }
}

/** How the relaunch reopens the conversation: resumed, continued in a fork of it, or neither (a fresh one). */
export interface RelaunchArgvOptions { bypassPermission: boolean; resumeSessionId?: string; forkSessionId?: string }

export interface RestartAgentDeps {
  /** False after Stop, replacement, or removal. Checked across every await. */
  isCurrent?: () => boolean
  /** [isCurrent] without the launch's own evidence (`NativeLaunch.current`, its executable and hooks). The guard in the
   *  new shell judges that evidence last, right before the engine: an engine that runs is this swap's while this holds,
   *  and so is the held shell ([heldShell]) of one the guard held. Left out: [isCurrent]. */
  isOwned?: () => boolean
  /** Re-arm `remain-on-exit` before anything is killed — see `tmuxBackend.ts`'s `holdOpen` (the pty host's
   *  `holdOpen` is the same keep). Without this, tmux tears the pane (and, being its only pane, the whole
   *  session) down the instant the old process exits. */
  holdOpen: () => Promise<{ ok: boolean; reason?: string }>
  /** Validate + SIGTERM/SIGKILL the saved process. Same contract as `terminateDeletedAgent`. */
  terminate: (checkAfterMs?: number) => Promise<TerminateOutcome>
  /** `tmux respawn-pane -k` (or the pty host's `respawn`, the same in place) with a fully-built argv. */
  respawn: (argv: string[]) => Promise<{ ok: boolean; reason?: string; /** Refused before it reached the pane. */ untouched?: boolean }>
  /** Why `respawn` would be refused here (a tmux too old for what the relaunch needs), asked before
   *  anything is stopped; null when it would try. Left out, never refused. */
  respawnRefusal?: () => Promise<string | null>
  /** The terminal server the pane is on now (swap.ts), null when the pane may be someone else's. */
  server?: () => Promise<string | true | null>
  /** Poll the pane for a recognizable engine process, up to an internal budget. Null on timeout. */
  waitForProcess: () => Promise<ProcessIdentity | null>
  /** Whether the pane says the engine started in it ended (`engineEnded`): the fresh fallback is started only then, as an
   *  engine still coming up is writing in the conversation. */
  engineEnded: () => Promise<boolean>
  /** Whether the pane is the native guard's held shell under this swap's own launch token. Left out: never asked. */
  heldShell?: () => Promise<boolean | 'unknown'>
  /** Prepare persisted history only once the old writer is confirmed stopped. A failure must
   * preserve the conversation, not enter the fresh-session fallback. */
  prepareResume?: () => void | Promise<void>
  /**
   * Claude only: stop a `claude --bg` job still holding the session this is about to `--resume`
   * (`lib/claudeBackgroundJob.ts`). Run once, after history preparation and before the resume
   * argv is built, so a job that held the jobs store's lock is gone before Claude Code is asked to
   * reopen it. A failure here must not block the restart it exists to unblock, so it is awaited for
   * ordering only, never allowed to fail the restart; implementations swallow their own errors.
   */
  stopConflictingJob?: () => Promise<void>
  /** A [continueInFork] move, once the old writer is stopped: makes the fork ready for its destination and returns its
   *  id, which the relaunch then resumes. A failure falls back to the plain fork: the conversation still continues. */
  prepareFork?: () => Promise<string>
  /** Told once, right before the first respawn, when the old engine is confirmed stopped and its conversation is
   *  prepared: a new engine is about to write on in it. Not told again before the fresh fallback. */
  relaunching?: () => void
  buildArgv: (opts: RelaunchArgvOptions) => string[]
  /** Why the relaunch [buildArgv] would build is refused on this platform (a Windows batch-file engine whose arguments
   *  cmd.exe would read, lib/windows/launch.ts), asked before anything is stopped; null when it is not. */
  launchRefusal?: (opts: RelaunchArgvOptions) => string | null
  log: (message: string) => void
  /** Keeps the conversation the fresh fallback left as a stopped harness (keepAbandonedConversation.ts). Told also of one
   *  whose engine was not seen, unless that ended too: it can come up later, in its new conversation. */
  keepAbandoned?: () => void
}

/** Outcomes that mean the old process is confirmed gone — safe to respawn over the pane (or, for a move, to start
 *  the engine in another one: hostMove/moveAgent.ts). `not-ours` and `failed` are NOT here on purpose: never
 *  respawn over a target the kill sequence could not confirm. */
export const KILL_CONFIRMED: ReadonlySet<TerminateOutcome> = new Set(['gone', 'terminated', 'killed'])

/** Whether [state], a pane's, says the engine started in it ended: a pane that could not be asked says nothing. */
export function engineEnded(state: { dead: boolean; engineExit?: number | null } | 'gone' | 'unknown'): boolean {
  if (state === 'unknown') return false
  return state === 'gone' || state.dead || state.engineExit != null
}

/**
 * [session.continueInFork]: the conversation goes on in a fork of it (`codex fork <id>`) instead of being resumed — the
 * relaunch moves it to a provider it cannot be resumed on (`EngineLaunch.providerBoundConversations`). The fork is the
 * whole conversation, so nothing is kept for the one it came from; the agent follows the fork's id when it binds
 * (bind.ts, as a rebound).
 */
export async function restartAgent(
  session: { engine: AgentEngine; sessionId: string; resumeOnly?: true; continueInFork?: true },
  bypassPermission: boolean,
  deps: RestartAgentDeps,
): Promise<RestartOutcome> {
  const changed = { ok: false, detail: 'the harness changed or stopped during restart' } as const
  const current = () => deps.isCurrent?.() !== false
  const owned = () => deps.isOwned ? deps.isOwned() : current()
  if (!current()) return changed
  // Before anything is stopped: refused after the kill, the agent was left with no engine at all.
  const refused = await deps.respawnRefusal?.()
  if (refused) return { ok: false, detail: `${refused} Nothing was stopped.` }
  const reopen = (id: string | undefined) => !id ? {} : session.continueInFork ? { forkSessionId: id } : { resumeSessionId: id }
  // The resume relaunch has every argument the fresh fallback has, and more: refused, neither would start.
  const launchRefused = deps.launchRefusal?.({ bypassPermission, ...reopen(session.sessionId) })
  if (launchRefused) return { ok: false, error: 'ENGINE_LAUNCH_REFUSED', detail: `${launchRefused} Nothing was stopped.` }
  if (!current()) return changed
  const armed = await deps.holdOpen()
  if (!current()) return changed
  if (!armed.ok) {
    return { ok: false, detail: armed.reason ?? 'could not re-arm the pane before restart' }
  }

  let outcome: TerminateOutcome
  try { outcome = await deps.terminate() }
  catch (error) {
    return { ok: false, detail: `could not stop the running ${session.engine} session: ${error instanceof Error ? error.message : error}` }
  }
  if (!current()) return changed
  // Nothing was started, so it is said as it is, not as a restart that may still come.
  if (outcome === 'not-ours') return { ok: false, error: 'AGENT_CHANGED', detail: 'The harness changed or stopped during restart.' }
  if (!KILL_CONFIRMED.has(outcome)) {
    return { ok: false, detail: `could not confirm the running ${session.engine} process was stopped (${outcome})` }
  }

  const resumeSessionId = session.sessionId || undefined
  if (resumeSessionId && deps.prepareResume) {
    try { await deps.prepareResume() } catch (error) {
      // Its kind alone: the message can hold a path, and a restart into another home answers without the detail.
      deps.log(`[restart] ${session.engine} could not prepare its conversation: ${error instanceof ResumePreparationError ? error.kind : errorKind(error)}`)
      return { ok: false, detail: `could not prepare ${session.engine} session for resume: ${error instanceof Error ? error.message : error}` }
    }
  }
  if (!current()) return changed
  if (resumeSessionId && deps.stopConflictingJob) await deps.stopConflictingJob()
  if (!current()) return changed
  let preparedFork: string | null = null
  if (resumeSessionId && session.continueInFork && deps.prepareFork) {
    try { preparedFork = await deps.prepareFork() } catch (error) {
      deps.log(`[restart] ${session.engine} could not prepare the move, continuing in a plain fork: ${errorKind(error)}`)
    }
    if (!current()) return changed
  }
  // Told here: everything the transcript holds from now on is the new engine's, and the history, which preparing it can
  // rewrite, is prepared, as where a resume marks it (resumeAgentService.ts).
  if (resumeSessionId) deps.relaunching?.()
  // Whether the last respawn went out: one refused before it reached the pane started nothing, whatever the pane says. And
  // whether it is known to have run: only then does a pane that ended speak of the engine it was to start.
  let sent = false, ran = false
  const spawnAndWait = async (withResume: boolean): Promise<ProcessIdentity | 'held' | null> => {
    sent = ran = false
    if (!current()) return null
    const argv = deps.buildArgv({ bypassPermission, ...(!withResume ? {} : preparedFork ? { resumeSessionId: preparedFork } : reopen(resumeSessionId)) })
    const spawned = await deps.respawn(argv)
    sent = spawned.ok || !spawned.untouched
    ran = spawned.ok
    // Dispatched: from here the guard in the new shell judges the evidence, so only the owner is asked.
    if (!owned()) return null
    if (!spawned.ok) {
      deps.log(`[restart] ${session.engine} respawn-pane failed: ${codeOrLength(spawned.reason ?? 'UNKNOWN')}`)
      return null
    }
    const identity = await deps.waitForProcess()
    if (identity || !deps.heldShell) return identity
    // The guard held this launch: the fresh fallback respawned over its held shell on the same stale evidence and was
    // held again (2026-11-25). 'held' is never respawned over, by the fallback below either; the caller starts it
    // again from the hold.
    return await deps.heldShell() === true ? 'held' : null
  }

  // Attempt a resume relaunch whenever we have a session id to resume, for every engine — an
  // unconfirmed/wrong flag is not fatal because of the fallback below. Engines with no known launch
  // resume flag never spawn a resume argv in the first place (buildArgv's `resumeSessionId` is a no-op
  // when LAUNCH_RESUME_FLAG has no entry for the engine), so `resumed` still degrades correctly.
  let resumed = !!resumeSessionId
  let identity = await spawnAndWait(resumed)
  // The engine never got its resume (a tmux silent for some seconds): sent once more, and no reason to leave the conversation.
  // Where it may have run, only once the pane says that nothing does: that is the old engine's end, or this one's.
  if (!identity && resumed && !ran && current() && (!sent || await deps.engineEnded()) && current()) {
    deps.log(`[restart] ${session.engine} was not sent its resume — sending it once more`)
    identity = await spawnAndWait(true)
  }
  // An engine that starts writes to its own settings: asked for the evidence, a restart that had worked answered "changed",
  // and discovery opened the engine as another agent (#6146).
  if (!owned()) return changed
  // Only over an engine that ended: one that refused its resume. One still coming up in a long conversation is waited
  // for by its row. And a second launch, so its evidence is asked again: stale, nothing more is started either.
  if (!identity && resumed && ran && !session.resumeOnly && current() && await deps.engineEnded() && current()) {
    // Safe degradation: a working agent with a FRESH session under the same agentId/pane beats a dead
    // pane. Retry once with no resume attempt before giving up entirely.
    deps.log(`[restart] ${session.engine} did not come back up resuming its session — retrying fresh`)
    resumed = false
    identity = await spawnAndWait(false)
    // The agent works on in a new conversation; the one it was in, which the engine could not reopen, is kept as a
    // stopped harness to read and to resume once it can (round 24). A /clear keeps nothing.
    if (identity ? identity !== 'held' : sent && !await deps.engineEnded()) deps.keepAbandoned?.()
  }
  const failed = `${session.engine} did not come back up after restart`
  if (!owned()) return changed
  // Only the owner was asked: the guard holds a launch whose evidence went stale after its respawn (the executable replaced
  // as the shell started), and asked `isCurrent`, the hold was never marked (e2e/heldLaunchRecovery.e2e.ts, 2026-11-25).
  if (identity === 'held') return { ok: false, held: true, detail: failed }
  if (!identity) return { ok: false, detail: failed, ...(sent ? { respawned: { resumed } } : {}) }
  return { ok: true, processIdentity: identity, resumed }
}
