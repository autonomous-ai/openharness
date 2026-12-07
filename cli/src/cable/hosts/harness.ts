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
}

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
   * any machine, as the Pro's library shows each one's, and goes once its agent leaves the list, so agents and machines
   * coming and going leave nothing behind. Not in `update`, which a read with a window open skips: there every agent
   * carded stayed for good.
   */
  keepListed(rows: ReadonlyArray<{ id: string }>): void {
    const ids = new Set(rows.map((r) => r.id))
    for (const id of this.noted.keys()) if (!ids.has(id)) this.noted.delete(id)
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
    const since = was?.state === state ? was.since : this.now()
    const unseenDone = state === 'done' ? true : state === 'working' ? false : was?.unseenDone ?? false
    this.noted.set(agentId, { state, since, unseenDone })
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
