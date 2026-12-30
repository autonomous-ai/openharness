/**
 * An engine that is no longer running, retained rather than lost.
 *
 * Reached from every place the daemon learns an engine process ended without anybody asking it to —
 * the reconciler finding its pane empty, a restore or a create watcher meeting a pane whose engine
 * exited, a resume that never came up — and it always does the same three things: save the
 * conversation so it can be opened again, END THE IDENTITY THAT WAS RUNNING IT, and, when the tmux
 * pane outlived the engine, keep that shell alive under an identity of its own.
 *
 * Extracted from cli.ts for the same reason as stopAgentService and restoreAgents: the ORDER of those
 * steps is the part worth testing — the archive must exist before a client is told to look for it,
 * and the ending must reach the client before the frame that is behind a filesystem await.
 */
import { errorKind } from './log.js'
import type { LaunchPublication, RegisteredSession, RegistryAuthority, registry } from './registry.js'

export interface RetainExitedSessionDeps {
  stoppedAgents: {
    save(session: RegisteredSession): void
    get(agentId: string): RegisteredSession | null
  }
  registry: Pick<typeof registry, 'confirmEngineExit'>
  /** Web and desktop: `agent_deleted` closes this identity's views, `agent_synced` carries frames. */
  send(frame: { type: string; payload: Record<string, unknown> }): void
  /** The archive, announced to every client that lists saved harnesses (and removed from the dial). `stoppedIn` names
   *  the shell an engine left mid-turn, to the devices alone. */
  publishStoppedAgent(saved: RegisteredSession, stoppedIn?: string): Promise<void>
  /** Whether the core is stopping. The computer may be going down, its engines with it: nobody is retained for that, and
   *  the next core opens or retains the agent (#6415). */
  stopping(): boolean
  /** The core's own turn record holds the session's turn open (core/main.ts `turnStartedAt`). */
  turnOpen(sessionId: string): boolean
  /** The turn's end is read and held for its Stop, and its lead has not worked on since (core/turns/turnHooks.ts `held`). */
  turnHeld(sessionId: string): boolean
  /** The conversation's turn record ends, and what its hooks said of that turn, as core/agents/forget.ts ends them. */
  endTurn(sessionId: string): void
  announceSession(session: RegisteredSession): void
  invalidateTerminalControl(agentId: string): void
  forgetInput(agentId: string): void
  forgetRelaunch?(sessionId: string): void
  /** The agent no longer runs here: its DSH viewer and its browser let go (core/main.ts `agentEnded`). */
  ended(agentId: string): void
  syncRecapPool(): void
  warn(message: string): void
}

export interface RetainExit {
  /** Discovery saw the engine leave a pane it watched (onDormant): the one caller a stop mid-turn is told from (#5545). */
  dormant?: true
}

export function createRetainExitedSession(deps: RetainExitedSessionDeps) {
  /** Retain the conversation's identity; a surviving shell gets its own live identity. */
  return async (entry: RegisteredSession, paneAlive: boolean, authority: RegistryAuthority = {}, exit: RetainExit = {}): Promise<LaunchPublication> => {
    if (deps.stopping()) return { state: 'not-published' }
    try {
      deps.stoppedAgents.save(entry)
      const saved = deps.stoppedAgents.get(entry.agentId)!
      const publication = await deps.registry.confirmEngineExit(entry.agentId, paneAlive ? 'successor' : 'remove',
        { ...authority, current: () => !deps.stopping() && authority.current?.() !== false })
      if (publication.state !== 'confirmed' || (paneAlive && !publication.entry)) return publication
      // AN ENGINE THAT LEFT ITS PANE MID-TURN names the shell that keeps the pane, for the devices to tell a person
      // (#5545). The core states a fact it owns and decides nothing: its own turn record, not the devices' `began`,
      // which every attach and relink sets again and only a `done` clears, held back for minutes after the turn's end.
      // An end already read and held is the turn's end: the record stays open past it while a lead's background
      // subagents run (R5), or up to 2 min for a Stop that was lost (R6), and a quit at the prompt then is no stop.
      // Read once the exit is confirmed, so an interrupt the transcript watcher read meanwhile (a Ctrl-C twice) counts.
      const stoppedIn = exit.dormant && paneAlive && publication.entry && entry.sessionId
        && deps.turnOpen(entry.sessionId) && !deps.turnHeld(entry.sessionId) ? publication.entry.agentId : undefined
      // Its engine is gone, so the core no longer follows its turn: read above, the record ends here, for every caller.
      // Left open, it outlived the conversation's archive. Opened again, the same conversation resumes and its attach
      // closes the old turn in its parser alone (core/transcripts/attach.ts), so a quit before a new prompt was read as
      // a second stop mid-turn (#5545).
      deps.endTurn(entry.sessionId)
      deps.invalidateTerminalControl(entry.agentId)
      deps.forgetInput(entry.agentId)
      deps.forgetRelaunch?.(entry.sessionId)
      deps.ended(entry.agentId)
      // END THE VIEWS OF THE AGENT THAT JUST ENDED: moved to the shell that keeps its pane, or closed,
      // the way a stop closes them, when there is none.
      //
      // This identity has no runtime left: a surviving shell continues under a new one, and the
      // conversation is now an archive to be opened. The `agent_synced` below says so, but a client
      // treats that as a snapshot rather than a deletion — it cannot tell a real ending from the brief
      // gap a process replacement leaves — so a tile left on this id sat on "terminal unavailable" with
      // nothing to press, the shell it had been watching alive and typeable one identity away (#262).
      // `retained` means here what it means in `forgetSession`: the row is archived, not gone, so the
      // client re-reads its inventory and finds it among the saved harnesses. Sent BEFORE the archive
      // frame, which is behind an await, so the view closes at once rather than a filesystem turn later.
      //
      // An engine whose pane outlived it names the shell that keeps that pane as `successor`, so a
      // window moves its tiles there instead of closing them. The pane says so ("This pane is a shell
      // now — run codex again, or stop the pane"), and the person decides: run the engine again, run
      // anything else, or close it. Closing the views of a later exit took the pane away 10–15 s
      // after a Ctrl-C that only meant to stop Codex, the shell still running out of sight (#600).
      // A failed start keeps its last screen, the only place that says why it stopped, the same way
      // (fresh macOS VM, 2026-10-08). A pane that died with its engine has no successor, and its
      // views close as above. The ownership group is durable before this frame goes out.
      const terminal = publication.entry
      deps.send({ type: 'agent_deleted', payload: { agentId: entry.agentId, retained: true, ...(terminal ? { successor: terminal.agentId } : {}) } })
      deps.syncRecapPool()
      void deps.publishStoppedAgent(saved, stoppedIn).catch((error) => deps.warn(`[resume] could not announce saved harness: archive announcement unavailable · ${errorKind(error)}`))
      if (terminal) deps.announceSession(terminal)
      return publication
    } catch (error) {
      deps.warn(`[resume] engine exit publication failed; the terminal remains held: registry publication unavailable · ${errorKind(error)}`)
      return { state: 'not-published' }
    }
  }
}
