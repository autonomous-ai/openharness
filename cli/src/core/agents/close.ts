import type { ScreenReader } from '../../lib/screenReader.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
/**
 * Closing agents that no window shows: the close service (now, once idle, after the task) and the
 * cleanup preview that lists what a close would take, each with what it is doing right now.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 11: docs/design/2026-10-03-harnessd.md).
 */
import { CloseAgentService, inspectCloseActivity, type CloseActivity, type CloseAgentServiceDeps, type CloseMode, type Inspected } from '../../lib/closeAgentService.js'
import type { OpenTabProtection } from '../../lib/openTabProtection.js'
import { sid } from '../../lib/log.js'
import { openclawUserRowSince } from '../../lib/openclawStore.js'
import { projectDisplayName, type RegisteredSession, type registry } from '../../lib/registry.js'
import type { SessionCheckpointStore } from '../../lib/sessionCheckpoint.js'
import type { StoppedAgentStore } from '../../lib/stoppedAgents.js'
import type { TerminalBackendCoordinator } from '../../lib/terminalBackendCoordinator.js'
import type { Watcher } from '../../watcher/watcher.js'
import { paneReadIdentity } from '../transcripts/readIdentity.js'

export interface ClosingDeps {
  readScreen: ScreenReader
  registry: typeof registry
  cleanupTabs: Pick<OpenTabProtection, 'refresh' | 'isHidden' | 'assertHidden'>
  watcher: Pick<Watcher, 'pollSession'>
  captureTerminal: (target: string, historyLines?: number) => Promise<string | null>
  sessionTurnState: (sessionId: string) => boolean | undefined
  /** Synchronous core recovery authority, never a transcript or service answer. */
  nativeRecoveryReady?: (session: RegisteredSession) => boolean
  /** What is still being asked, by session. */
  openQuestions: { has(sessionId: string): boolean }
  terminals: Pick<TerminalBackendCoordinator, 'captureRetained'>
  sessionCheckpoints: Pick<SessionCheckpointStore, 'save'>
  stopAgent: CloseAgentServiceDeps['stop']
  announceSession: CloseAgentServiceDeps['changed']
  /** Once the engine's worker is linked again, or the wait is over (core/engines/engineLinks.ts). */
  engineReady: (engine: string, ms: number) => Promise<unknown>
  /** The agents stopped and kept: a close of one already closed is answered closed. */
  stoppedAgents?: Pick<StoppedAgentStore, 'get' | 'resumeReservedAt'>
  /** How many background commands an idle agent still runs, as core/main.ts hands it in; absent, none is read. */
  backgroundCommands?: CloseAgentServiceDeps['backgroundCommands']
  inputUnderWay?: CloseAgentServiceDeps['inputUnderWay']
  /** Whether a turn is held open only because its engine said it still waits (core/turns/waitBackstop.ts). */
  waits?: (sessionId: string) => boolean
}

/** Close's own idle check, for another caller that stops an engine only while it is idle. */
export interface IdleCheck {
  /** [refusesConversation]: the dialog is one by which the engine refused to open its conversation (#5900). `over`, only
   *  with [asksOver]: the turn is over, or only waits, and this is the reading, off the same capture, that says what
   *  still runs. */
  activity(s: RegisteredSession, asksOver?: true): Promise<{ activity: CloseActivity; dialog: string | null; refusesConversation?: true
    over?: Inspected['over'] }>
  /** Cheap, for each step after the last `activity` read: false once a turn, a question or a hold began. [refusing]: the
   *  read was a refusal of the conversation, whose dialog is the question open (#5900). */
  current(s: RegisteredSession, refusing?: boolean): boolean
  /** `null` when Harness cannot know: none is read, or the read failed. */
  backgroundCommands(s: RegisteredSession): Promise<number | null>
}

/** Whether its pane shows, now, a screen its engine draws before any conversation: the one test for the close and the
 *  delete of an unused chat, read from the reading's flag so no dialog kind is named in the core (#5640). */
export async function showsBeforeConversation(readScreen: ScreenReader, captureTerminal: ClosingDeps['captureTerminal'],
  s: RegisteredSession): Promise<boolean> {
  return (await readScreen(s, await captureTerminal(s.agentId, 80)))?.beforeConversation === true
}

/** How long a close waits for an engine worker that restarted under its read, before reading once more. */
export const CLOSE_READ_RECONNECT_MS = 10_000

export function createAgentClosing({
  readScreen, registry, cleanupTabs, watcher, captureTerminal, sessionTurnState, openQuestions, terminals, sessionCheckpoints,
  stopAgent, announceSession, engineReady, stoppedAgents, nativeRecoveryReady = () => true, backgroundCommands, inputUnderWay,
  waits = () => false,
}: ClosingDeps): {
  closeAgentService: CloseAgentService
  cleanupPreview: () => Promise<Record<string, unknown>>
  idle: IdleCheck
} {
  const ready = (s: RegisteredSession): boolean =>
    !s.identityHold && !s.admissionHold && !s.interpretationHold && nativeRecoveryReady(s)
  /**
   * Read what the transcript has that the tail has not delivered yet. A close sent just as the engine's worker
   * restarted found its live read refused as stale (seen end to end: ENGINE_STALE_REPLY, the close failed).
   * A read is idempotent: wait for the worker's new link, within the close's own bound, and read once more.
   */
  const drain = async (s: { sessionId: string; engine: string }): Promise<void> => {
    try { await watcher.pollSession(s.sessionId) }
    catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (code === 'ENGINE_TRANSCRIPT_CHANGED' || code === 'ENGINE_TRANSCRIPT_REFUSED') throw new IdentityReadUnavailable('the transcript changed while checking activity')
      if (code !== 'ENGINE_STALE_REPLY' && code !== 'ENGINE_UNAVAILABLE') throw error
      console.log(`[close] ${sid(s.sessionId)} its ${s.engine} worker was replaced under the read (${code}); reading again once it is back`)
      await engineReady(s.engine, CLOSE_READ_RECONNECT_MS)
      try { await watcher.pollSession(s.sessionId) } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        if (code === 'ENGINE_STALE_REPLY' || code === 'ENGINE_UNAVAILABLE'
          || code === 'ENGINE_TRANSCRIPT_CHANGED' || code === 'ENGINE_TRANSCRIPT_REFUSED') {
          throw new IdentityReadUnavailable('the current conversation could not be read completely')
        }
        throw error
      }
    }
  }
  const idle: IdleCheck & Pick<CloseAgentServiceDeps, 'activity'> = {
    activity: async (s, asksOver) => {
      // Automatic cleanup can see an old idle parser while native admission or
      // recovery deliberately holds its reader. Keep that work through every
      // await; a fresh empty composer alone does not make it safe to close.
      const identity = paneReadIdentity(s)
      const current = () => {
        const latest = registry.byAgent(s.agentId)
        return !!latest && paneReadIdentity(latest) === identity && ready(latest)
      }
      const unknown = { activity: 'unknown' as const, dialog: null }
      if (!current()) return unknown
      if (s.sessionId) await drain(s)
      if (!current()) return unknown
      const screen = await captureTerminal(s.agentId, 80)
      if (!current()) return unknown
      const reading = await readScreen(s, screen)
      if (!current()) return unknown
      const turnOpen = sessionTurnState(s.sessionId)
      const activity = inspectCloseActivity(s, reading, turnOpen, openQuestions.has(s.sessionId))
      // The dialog's kind, a code and never its words, for `harness show` and `ps` to say needs you (#5479).
      const dialog = activity === 'needs_input' ? reading?.dialog ?? null : null
      const waiting = activity === 'working' && waits(s.sessionId)
      // With no turn held open the screen alone tells a turn at work, which its count is not said for (backgroundCount).
      const over = activity === 'idle' || waiting || (turnOpen === false && (activity === 'working' || activity === 'draft'))
      return { activity, dialog, ...dialog && reading?.refusesConversation ? { refusesConversation: true } : {},
        ...asksOver && over ? { over: { screen: reading, ...waiting && { waits: true } } } : {} }
    },
    current: (s, refusing) => ready(s) && (!s.sessionId || sessionTurnState(s.sessionId) === false)
      && (refusing === true || !openQuestions.has(s.sessionId)),
    backgroundCommands: async s => {
      try { return await backgroundCommands?.(s) ?? null } catch { return null }
    },
  }
  const closeAgentService = new CloseAgentService({
    registry,
    openTabs: cleanupTabs,
    activity: idle.activity,
    idleCurrent: idle.current,
    // A screen the engine draws before any conversation, as its pane shows it now (lib/closeAgentService.ts, #5640).
    atStartupQuestion: s => showsBeforeConversation(readScreen, captureTerminal, s),
    checkpoint: async (s, phase) => {
      const captured = phase === 'before' ? await terminals.captureRetained(s, { historyLines: 2000 }) : null
      await sessionCheckpoints.save(s, { screen: captured?.state === 'succeeded' ? captured.value : null })
    },
    stop: stopAgent,
    changed: announceSession,
    backgroundCommands,
    inputUnderWay,
    // OpenClaw binds its key at launch, before any task: a key whose store has no user row has nothing to resume. A
    // record already closed is read by its folder alone: its TUI exited, and its pid may now be another OpenClaw's.
    conversationEmpty: async s => s.engine === 'openclaw' && !!s.sessionId
      && await openclawUserRowSince(s.sessionId, {
        pid: registry.byAgent(s.agentId) ? s.processIdentity?.pid ?? 0 : 0,
        stateDir: s.openclawStateDir,
      }, 0) === false,
    // Not live, not being resumed, and kept as stopped with the conversation the close names: it was closed, and that
    // record says whether a conversation was kept. A record that cannot be read says nothing, and the close is answered
    // as changed, as before.
    closedAlready: request => {
      if (!stoppedAgents || registry.byAgent(request.agentId)) return null
      try {
        if (stoppedAgents.resumeReservedAt(request.agentId) !== null) return null
        const stopped = stoppedAgents.get(request.agentId)
        return stopped && new Date(stopped.registeredAt).toISOString() === request.createdAt
          && (!request.sessionId || stopped.sessionId === request.sessionId) ? stopped : null
      } catch { return null }
    },
  })
  const cleanupPreview = async (): Promise<Record<string, unknown>> => {
    await cleanupTabs.refresh()
    const sessions = registry.advertised()
    const agents = []
    for (const s of sessions) {
      if (!cleanupTabs.isHidden(s)) continue
      const target = { agentId: s.agentId, sessionId: s.sessionId, createdAt: new Date(s.registeredAt).toISOString() }
      const inspected = await closeAgentService.request({ ...target, mode: 'inspect' })
      // A changing session is never added to a reviewed batch, nor one that stopped while the others were read: it
      // has nothing left to close.
      if (inspected.error || inspected.closed) continue
      agents.push({ ...target, name: projectDisplayName(s), engine: s.engine, activity: inspected.activity ?? 'unknown' })
    }
    return { version: 1, agents, kept: sessions.length - agents.length }
  }
  return { closeAgentService, cleanupPreview, idle }
}

/**
 * Answers `agents_cleanup_preview`, which agents no window shows and what each is doing, for the person
 * to review before closing them; and `agent_close`, a close now, once idle or after the task. Both are
 * detached: the preview reads every hidden agent's screen, and saving and exiting take seconds.
 *
 * Moved verbatim out of the socket's request switch (docs/design/2026-10-03-harnessd.md).
 */
export function createCloseRequests({ cleanupPreview, closeAgentService }: {
  cleanupPreview: () => Promise<Record<string, unknown>>
  /** The close service, once it exists: the socket disposes of it when it stops. */
  closeAgentService: () => Pick<CloseAgentService, 'request'> | null
}) {
  const preview = (reply: (result: Record<string, unknown>) => void): void => {
    void cleanupPreview().then(result => reply(result), error => reply({
      error: error?.code ?? 'TABS_UNAVAILABLE', detail: error instanceof Error ? error.message : 'Could not check open tabs.',
    }))
  }
  const close = (payload: Record<string, unknown>, reply: (result: Record<string, unknown>) => void): void => {
    const service = closeAgentService()
    if (!service) { reply({ error: 'UNSUPPORTED' }); return }
    const { agentId, sessionId, createdAt, mode } = payload
    if (typeof agentId !== 'string' || typeof sessionId !== 'string' || typeof createdAt !== 'string'
      || typeof mode !== 'string' || !['inspect', 'idle', 'now', 'after_task', 'cancel'].includes(mode)) {
      reply({ error: 'INVALID_CLOSE_REQUEST' }); return
    }
    // Saving/exit may take seconds; terminal input and unrelated agents keep flowing.
    void service.request({ agentId, sessionId, createdAt, mode: mode as CloseMode,
      ...(payload.onlyIfHidden === true ? { onlyIfHidden: true } : {}) })
      .then(result => reply(result), () => reply({ error: 'CLOSE_FAILED' }))
  }
  return { preview, close }
}
