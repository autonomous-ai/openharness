import { isTerminalEngine } from '../engines/types.js'
import type { AgentFrame } from './agentFrame.js'
import { errorKind } from './log.js'
import type { RegisteredSession } from './registry.js'

export interface SessionSyncDeps {
  terminalAvailable(agentId: string): boolean
  project(session: RegisteredSession): Promise<AgentFrame>
  send(frame: { type: string; payload: Record<string, unknown> }): void
  sendCommander(frame: { type: string; payload: Record<string, unknown> }): void
  onUnavailable?(agentId: string): void
  onFailed?(agentId: string, detail: string): void
  warn(kind: string): void
}

/** Publish registry updates to the app and the dial without treating a liveness hint as an ending. */
export function createSessionSync(deps: SessionSyncDeps) {
  return async (session: RegisteredSession, opts: { device?: boolean } = {}): Promise<void> => {
    // Plain terminals never appear on the dial. When an engine exits into a shell, the caller
    // removes the old dial row explicitly while keeping the shell available to the app.
    const device = opts.device !== false && !isTerminalEngine(session.engine)
    if (!deps.terminalAvailable(session.agentId)) {
      deps.onUnavailable?.(session.agentId)
      // load() clears terminal verification at every daemon start. Metadata can sync before
      // discovery restores it, so an app deletion here would permanently remove a live pane
      // from the shared desk. Only confirmed removal/retirement may send that deletion.
      // The dial still lists only usable agents; discovery will upsert this one when verified.
      if (device) deps.sendCommander({ type: 'agent_deleted', payload: { agentId: session.agentId } })
      return
    }
    if (session.launch?.state === 'failed') deps.onFailed?.(session.agentId, session.launch.detail ?? session.launch.error)
    try {
      const agent = await deps.project(session)
      const frame = { type: 'agent_synced', payload: { agent } }
      deps.send(frame)
      if (device) deps.sendCommander(frame)
    } catch (error) {
      deps.warn(errorKind(error))
    }
  }
}

export interface ReconcilePassDeps {
  /** The sessions the apps are told of (registry.advertised), read before and after the pass reads. */
  sessions(): readonly RegisteredSession[]
  /** An agent's frame, as its sync sends it. */
  project(session: RegisteredSession): Promise<AgentFrame>
  /** What the pass drains that no push carried: config files, transcripts to EOF, pane footers. */
  read(): Promise<void>
  /** Asks for a discovery pass, which reads the titles and sends each name it changes. Nobody waits on it: it can fail,
   *  or take as long as a tmux that hangs (#5674). */
  look(): void
  /** Read once the reads are done: whether a (re)connect asked, while or before this pass ran, for every agent. */
  announceAll(): boolean
  /** Every agent, with its name, to the app and the dial (a client that reconnected needs them all). */
  announce(session: RegisteredSession): void
  sync(session: RegisteredSession): void
}

/**
 * The daemon's safety pass (core/main.ts `fullReconcile`): read what no push carried, then send each agent whose
 * frame those reads changed, or that arrived while they ran. A frame is compared with the one this pass projected
 * before its reads, never with one kept: the core holds no record of what it sent (#5300). One that cannot be
 * projected counts as changed, so its sync says why. After a (re)connect, every agent is announced.
 */
export async function reconcilePass(deps: ReconcilePassDeps): Promise<void> {
  // A projection that throws before it returns a promise counts as one that failed: it costs its agent, not the pass.
  const frameOf = (session: RegisteredSession): Promise<string | null> =>
    Promise.resolve().then(() => deps.project(session)).then((frame) => JSON.stringify(frame), () => null)
  const before = new Map(await Promise.all(deps.sessions().map(async (session) => [session.agentId, await frameOf(session)] as const)))
  await deps.read()
  deps.look()
  const sessions = deps.sessions()
  const after = await Promise.all(sessions.map(frameOf))
  // Asked once nothing is awaited any more: a (re)connect while this pass projected finds it running, and is
  // answered by it.
  if (deps.announceAll()) {
    for (const session of sessions) deps.announce(session)
    return
  }
  sessions.forEach((session, i) => {
    const was = before.get(session.agentId)
    if (was == null || after[i] == null || was !== after[i]) deps.sync(session)
  })
}
