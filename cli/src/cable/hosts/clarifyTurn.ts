/**
 * Clarify's turn, the pure part: when a start is its own, and when it is over (Diego, 2026-12-01: the agent asks again in
 * its own app, and nothing rings; docs/plans/2026-11-30-notice-reply-design.md, "Clarify's turn").
 *
 * The devices hold that turn quiet, so a wrong yes here swallows a real Needs you. A hook says nothing of its prompt's
 * words: a start is known to be Clarify's by its place alone, and any doubt is no, which rings.
 */

/** How long after its route answered, or after the stop it waited for, a start may still be Clarify's. Longer, as when
 *  `/compact` or a long Stop hook stood between, it may be anyone's. */
export const CLARIFY_START_MS = 15_000
/** How long a turn is quiet at most: its stop and an Esc may both be lost. */
export const CLARIFY_TURN_MS = 600_000
export const CLARIFY_TURNS_MAX = 20

/** What tells Clarify's start from any other, read as it is sent. */
export interface ClarifySent {
  /** Its hooks are heard, nothing of the dial's is ahead of it, and every start of its turn was heard. */
  readonly sure: boolean
  /** The agent was at its prompt. */
  readonly rest: boolean
  /** The session's last start then (Entry.begun). */
  readonly begun: number
  /** The stops heard then. */
  readonly stops: number
  /** When its route answered; none yet. */
  answeredAt?: number
}

/** Whether [now] is within Clarify's 15 s of [at], either way: a clock that went back further tells nothing. */
function near(now: number, at: number): boolean {
  return Math.abs(now - at) <= CLARIFY_START_MS
}

/** Whether the start heard at [now] is Clarify's. Any doubt is no. */
export function isClarifyStart(
  sent: ClarifySent, { begun, stops, stoppedAt, now }: { begun: number; stops: number; stoppedAt: number; now: number },
): boolean {
  if (!sent.sure || begun !== sent.begun) return false
  if (sent.rest) return stops === sent.stops && (sent.answeredAt === undefined || near(now, sent.answeredAt))
  return stops > sent.stops && near(now, stoppedAt)
}

/** Each agent's Clarify turn: quiet from its start, its end told silent, and nothing after. In memory alone: a restart of
 *  the devices ends every one. */
export class ClarifyTurns {
  /** By agent, the one begun longest ago first. */
  private readonly turns = new Map<string, { readonly begunAt: number; ended?: true }>()

  /** Only differences of [now] are read. */
  constructor(private readonly now: () => number) {}

  begin(agentId: string): void {
    this.turns.delete(agentId)
    this.turns.set(agentId, { begunAt: this.now() })
    if (this.turns.size <= CLARIFY_TURNS_MAX) return
    const [oldest] = this.turns.keys()
    this.turns.delete(oldest!)
  }

  /** Its turn's end is told: nothing for one that is not quiet. */
  ended(agentId: string): void {
    const turn = this.standing(agentId)
    if (turn) turn.ended = true
  }

  /** A start, a prompt over, Esc, its leaving: forgotten. */
  over(agentId: string): void {
    this.turns.delete(agentId)
  }

  /** Quiet now. */
  turn(agentId: string): boolean {
    const turn = this.standing(agentId)
    return turn !== undefined && !turn.ended
  }

  /** The last end told was its turn's. */
  end(agentId: string): boolean {
    return this.standing(agentId)?.ended === true
  }

  /** Either. */
  look(agentId: string): boolean {
    return this.standing(agentId) !== undefined
  }

  /** Its turn, in its 10 minutes. Past them, or by a clock that went back behind its start, it is forgotten and not only
   *  unread: a clock that comes to the same time again would make it quiet again. */
  private standing(agentId: string): { ended?: true } | undefined {
    const turn = this.turns.get(agentId)
    if (!turn) return undefined
    const age = this.now() - turn.begunAt
    if (age >= 0 && age < CLARIFY_TURN_MS) return turn
    this.turns.delete(agentId)
    return undefined
  }
}
