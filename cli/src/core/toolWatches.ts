/**
 * A tool's watch on the harnesses it named (`agents_watch`): an agent's `harness wait` and `watch`
 * (agentClient/commands.ts) are told when one of them changes, instead of asking for the whole list every 3 s
 * (push, not poll). The windows here get every event already; a tool connection
 * gets nothing else of this computer's, and of these only names and states: never what a harness wrote, its
 * question's words included, which a tool reads with `harness show` when it needs them. A watch of turns only is also told
 * that a prompt came, and never its words: one typed into an open turn starts none.
 */
type Frame = { type?: unknown; agentId?: unknown; payload?: unknown; replay?: unknown }

/** The events a watch is told: a harness's activity changing, its turn ending, a question opening or closing, its
 *  start, failed launch or hold changing (`agent_synced`), and the harness going. `turn_heartbeat` is how the daemon
 *  says a harness works (core/turns/heartbeats.ts), and is told as the `agent_activity` it would be for any other state. So
 *  is `turn_started`: the first heartbeat is 5 s after it, and what was written until then counted as a turn that is over.
 *  `user_message` is told to a watch of turns only, each time, but for one read again from a transcript. */
const TOLD = new Set(['user_message', 'agent_activity', 'turn_started', 'turn_heartbeat', 'turn_ended', 'commander_question', 'commander_question_close', 'agent_synced', 'agent_deleted'])

/** As many harnesses as a full tab holds (agentClient/deskTab.ts `DESK_MAX_PANES`), so one `harness wait` follows all a
 *  tab has (#5656). A number of the core's own: agentClient/deskTab.spec.ts holds the two equal. */
export const TOOL_WATCH_MAX_AGENTS = 128
/** Watches on this computer, one a connection: above the 128 harnesses of a full tab, each of which may be waiting on
 *  its own (#5656). One more is refused, and its verb looks every 3 s as it did before. */
export const TOOL_WATCHES_MAX = 160
const AGENT_ID_MAX = 128

/** What one watch last told of each harness it names, so a fact sent down several paths is told once. */
interface Told { state?: string; question?: string; standing?: string; deleted?: boolean }

/** The part of a synced agent's frame (lib/agentFrame.ts) a watch reads. */
interface Synced { id?: unknown; starting?: unknown; launch?: { state?: unknown; error?: unknown }; identityHold?: unknown }

/** One key of what a sync says `wait` and `watch` settle or sleep on (agentClient/model.ts): starting, its launch failed
 *  and why, held and why (the hold carries `namedState`). Its name, title or usage changing is no news to them. */
const standingOf = ({ starting, launch, identityHold }: Synced): string =>
  JSON.stringify([starting === true, launch?.state === 'failed' && launch.error, identityHold])

export interface ToolWatchesDeps {
  /** One frame to one connection here; false when it is gone. */
  sendTo(connId: string, frame: Record<string, unknown>): boolean
}

export function createToolWatches(deps: ToolWatchesDeps) {
  const watches = new Map<string, { named: Map<string, Told>; turnsOnly: boolean }>()

  /** The frame [watch] is told of [frame] about [agentId], or null when it is nothing new. */
  const toldOf = (type: string, agentId: string, payload: Record<string, unknown>, told: Told): Record<string, unknown> | null => {
    if (type === 'user_message') return { type, agentId, payload: { agentId } }
    if (type === 'commander_question' || type === 'commander_question_close') {
      // Every question has its id (core/questions.ts, core/agents/cloud.ts).
      const requestId = payload.requestId
      const key = `${type}:${String(requestId)}`
      if (told.question === key) return null
      told.question = key
      return { type, agentId, payload: { agentId, requestId } }
    }
    if (type === 'agent_synced') {
      // The first sync a watch sees is told whatever it says: it cannot know what its client last read, and a hold that
      // ended before any sync must still wake it. The frame is the agent's whole, so only its id goes on.
      const standing = standingOf(payload.agent as Synced)
      if (told.standing === standing) return null
      told.standing = standing
      return { type, agentId, payload: { agentId } }
    }
    if (type === 'agent_deleted') {
      if (told.deleted) return null
      told.deleted = true
      return { type, agentId, payload: { agentId } }
    }
    const activity = payload.activity as { state?: unknown } | undefined
    const state = typeof activity?.state === 'string' ? activity.state : type === 'turn_ended' ? 'idle' : null
    // Every turn's end is told, though the state is idle as before: the turn after a short one may not have beaten once.
    if (type === 'turn_ended') { told.state = state!; return { type, agentId, payload: { agentId, state } } }
    if (!state || told.state === state) return null
    told.state = state
    return { type: 'agent_activity', agentId, payload: { agentId, state } }
  }

  return {
    /** [connId] watches [agentIds] from now on, in place of what it watched; none ends its watch. [turnsOnly] true: it wants
     *  their turns, and no question is looked for on its account; it is still told one that is found for another. */
    watch(connId: string, tool: boolean, agentIds: unknown, turnsOnly?: unknown): Record<string, unknown> {
      if (!tool) return { error: 'UNSUPPORTED', message: 'A window is sent every event already.' }
      if (!Array.isArray(agentIds) || agentIds.some((id) => typeof id !== 'string' || !id || id.length > AGENT_ID_MAX)) {
        return { error: 'BAD_REQUEST', message: 'agentIds is a list of harness ids.' }
      }
      const named = new Set(agentIds as string[])
      if (named.size > TOOL_WATCH_MAX_AGENTS) return { error: 'TOO_MANY', message: `A watch names at most ${TOOL_WATCH_MAX_AGENTS} harnesses.` }
      if (!named.size) { watches.delete(connId); return { ok: true } }
      if (!watches.has(connId) && watches.size >= TOOL_WATCHES_MAX) return { error: 'TOO_MANY', message: `At most ${TOOL_WATCHES_MAX} watches at once.` }
      watches.set(connId, { named: new Map([...named].map((id) => [id, {}])), turnsOnly: turnsOnly === true })
      return { ok: true }
    },
    /** Whether a tool follows [agentId] for more than its turns: the daemon then looks for its question as for a window's
     *  (core/questions.ts). */
    follows(agentId: string): boolean {
      for (const { named, turnsOnly } of watches.values()) if (!turnsOnly && named.has(agentId)) return true
      return false
    },
    /** The connection went: its watch with it. */
    closed(connId: string): void { watches.delete(connId) },
    /** A frame the daemon sends its windows or devices: told to each watch naming its harness. */
    tell(frame: Frame): void {
      if (!watches.size || typeof frame.type !== 'string' || !TOLD.has(frame.type)) return
      const payload = (frame.payload ?? {}) as Record<string, unknown>
      // A sync names its harness in the agent's frame alone (lib/sessionSync.ts).
      const id = frame.type === 'agent_synced' ? (payload.agent as Synced | undefined)?.id : typeof frame.agentId === 'string' ? frame.agentId : payload.agentId
      const agentId = typeof id === 'string' ? id : ''
      if (!agentId) return
      const prompt = frame.type === 'user_message'
      if (prompt && (frame.replay || payload.replay)) return
      for (const [connId, { named, turnsOnly }] of watches) {
        if (prompt && !turnsOnly) continue
        const told = named.get(agentId)
        const sent = told && toldOf(frame.type, agentId, payload, told)
        if (sent && !deps.sendTo(connId, sent)) watches.delete(connId)
      }
    },
  }
}

export type ToolWatches = ReturnType<typeof createToolWatches>
