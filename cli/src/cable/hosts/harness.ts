import type { Caps, HostAgent, HostAgentState, HostSource } from './types.js'

/** The device cards that move a Harness agent's state: `cableEventFor`'s kinds, a question, and its close. */
export type HarnessCard = 'processing' | 'done' | 'summary' | 'error' | 'question' | 'question.close'

/** A row of the fleet's flat list, with the engine session bound to it when this computer knows it. */
export interface HarnessRow {
  id: string
  name: string
  engine?: string
  machineId?: string
  sessionId?: string
}

interface Noted {
  state: HostAgentState
  since: number
  unseenDone: boolean
  /** When its last card came, whatever state it left. */
  at: number
}

/**
 * How long a state is kept for an agent the fleet's list does not hold. Another machine's list is asked every 5 s and
 * waited for up to 15 s (services/fleetRouter.ts), and its new agent's cards come at once: the read before its list did
 * dropped them, and a first turn's Done showed idle on the Pro's library.
 */
const UNLISTED_KEEP_MS = 30_000

/** States noted at most: only a list read (a dial attached) prunes them, and with none the cards keep coming. */
const NOTED_MAX = 256

/**
 * This computer's Harness agents, for the dial with no window.
 *
 * It reads nothing itself: the cable host hands it the fleet's list as it reads it, and the device cards tell it each
 * agent's state, so the dial's list and its turn cards cannot disagree. Focus only where the devices can start Harness
 * Desktop for a tap (`opens`): with no window there is nothing else to bring an agent forward in. The states are kept for
 * the fleet's agents on every machine, window or not: the Pro's library reads each one's (`stateOf`).
 */
export class HarnessSource implements HostSource {
  readonly id = 'harness'
  private rows: HarnessRow[] = []
  private times = new Map<string, number>()
  private readonly noted = new Map<string, Noted>()

  constructor(private readonly now: () => number = Date.now, private readonly opens = false) {}

  /** The fleet's list and each agent's last activity. Only rows on `localId` are listed; a shell is a tile, not an agent. */
  update(rows: HarnessRow[], localId: string, times: Map<string, number>): void {
    this.rows = rows.filter((r) => r.machineId === localId && r.engine !== 'terminal')
    this.times = times
  }

  /**
   * The fleet's whole list, at each read of it, with a window open or not. A state is kept for every agent it lists, on
   * any machine, as the Pro's library shows each one's, and goes once its agent is out of the list and its last card is
   * `UNLISTED_KEEP_MS` old, so agents and machines coming and going leave nothing behind. Not in `update`, which a read
   * with a window open skips: there every agent carded stayed for good.
   */
  keepListed(rows: ReadonlyArray<{ id: string }>): void {
    const ids = new Set(rows.map((r) => r.id))
    const now = this.now()
    for (const [id, noted] of this.noted) if (!ids.has(id) && now - noted.at > UNLISTED_KEEP_MS) this.noted.delete(id)
  }

  /** A card the devices were sent for an agent of the fleet, on this computer or another. A silent one (a sub-agent's, a
   *  restored recap) is not news. */
  noteCard(agentId: string, kind: HarnessCard): void {
    const was = this.noted.get(agentId)
    let state: HostAgentState
    if (kind === 'processing') state = 'working'
    else if (kind === 'done' || kind === 'summary') state = 'done'
    else if (kind === 'error') state = 'error'
    else if (kind === 'question') state = 'needs-you'
    else if (was?.state === 'needs-you') state = 'working'
    else return
    const at = this.now()
    const since = was?.state === state ? was.since : at
    const unseenDone = state === 'done' ? true : state === 'working' ? false : was?.unseenDone ?? false
    if (!was && this.noted.size >= NOTED_MAX) this.noted.delete(this.noted.keys().next().value!)
    this.noted.set(agentId, { state, since, unseenDone, at })
  }

  /** The person turned the dial to it: a done agent's answer has been seen, rather than staying unseen until its next turn. */
  markSeen(agentId: string): void {
    const noted = this.noted.get(agentId)
    if (!noted?.unseenDone) return
    this.noted.set(agentId, { ...noted, unseenDone: false })
  }

  /** The state an agent's last card left, read from the cards alone: `list()`'s rows are only kept up with no window. */
  stateOf(agentId: string): HostAgentState | undefined {
    return this.noted.get(agentId)?.state
  }

  list(): HostAgent[] {
    return this.rows.map((r) => {
      const noted = this.noted.get(r.id)
      const lastActivityAt = Math.max(this.times.get(r.id) ?? 0, noted?.since ?? 0)
      return {
        id: r.id, name: r.name, engine: r.engine ?? '',
        ...(r.sessionId ? { sessionId: r.sessionId } : {}),
        host: 'harness',
        app: 'harness',
        state: this.stateOf(r.id) ?? 'idle',
        lastActivityAt,
        unseenDone: noted?.unseenDone ?? false,
      }
    })
  }

  capabilities(): Caps {
    return { status: true, voice: true, focus: this.opens, answer: true }
  }
}
