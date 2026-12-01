/**
 * Clarify's turn, the pure part: when a start is its own, and when it is over (Diego, 2026-12-01: the agent asks again in
 * its own app, and nothing rings; docs/plans/2026-11-30-notice-reply-design.md, "Clarify's turn").
 *
 * The devices hold that turn quiet, so a wrong yes here swallows a real Needs you. A hook says nothing of its prompt's
 * words: a start is known to be Clarify's by its place alone, and any doubt is no, which rings.
 */

/** How long a press waits for its agent to rest. Queued behind a turn its start could not be told from a cron's round, a
 *  message of the person's or a turn another plugin's hook goes on with, and one of those would be swallowed. */
export const CLARIFY_REST_MS = 20_000
/** How long after its route answered a start may still be Clarify's. Longer, as when `/compact` or a long Stop hook stood
 *  between, it may be anyone's. */
export const CLARIFY_START_MS = 15_000
/** How long a turn is quiet at most: its stop and an Esc may both be lost. */
export const CLARIFY_TURN_MS = 600_000
export const CLARIFY_TURNS_MAX = 20

/** What the dial says of a Clarify whose agent does not rest. */
export const clarifyBusy = (name: string): string => `${name} is busy. Try again when it is done.`

/** What tells Clarify's start from any other, read as it is sent, its agent at rest. */
export interface ClarifySent {
  /** Its rest is known, its hooks and its plugin are heard, and nothing of the dial's is ahead of it. */
  readonly sure: boolean
  /** What was heard of the session by then, counted (Entry.heard): nothing more until its own start. */
  readonly heard: number
  /** When its route answered; none yet. */
  answeredAt?: number
}

/** Whether the start heard at [now], with that much heard of its session before it, is Clarify's. Any doubt is no; a clock
 *  that went back more than its 15 s tells nothing. */
export function isClarifyStart(sent: ClarifySent, { heard, now }: { heard: number; now: number }): boolean {
  return sent.sure && heard === sent.heard
    && (sent.answeredAt === undefined || Math.abs(now - sent.answeredAt) <= CLARIFY_START_MS)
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
