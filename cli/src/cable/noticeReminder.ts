// Whether an agent's Stop gets the reminder of its open dial cards, and what follows it
// (docs/plans/2026-12-08-dial-needs-list-design.md, section 2). The agent keeps its list; this only decides when to
// remind it, in code, so no model reads its words. Kept in the devices process's memory, like the ask nudge's once rule:
// a restart forgets it, so at worst one reminder more.
import type { NoticeKind } from '../lib/dialNotice.js'
import { REMIND_CARDS_MAX, reminderHead, type ReminderCard } from '../lib/dialReminder.js'

/** At most one reminder an agent in this time: each one costs the agent a model round. */
export const REMIND_EVERY_MS = 1_800_000
/** At most this many agents in each memory, the oldest out first: one id each and a time, no text. */
export const REMIND_AGENTS_MAX = 64
/** How long after a reminder a card closed or rung counts as its outcome, when no stop or turn mark ends it first. */
export const REMIND_WINDOW_MS = 600_000

/** Why a stop got no reminder: the first rule, in this order, that held. */
export type RemindNo = 'no_dial' | 'none_open' | 'looked' | 'again' | 'clarify' | 'recent'

export interface NoticeReminderDeps {
  /** A monotonic clock, in ms. */
  now(): number
  /** A reminder sent, a card closed after one (once a card) or a new card rung after one. */
  counted(what: 'reminded' | 'closed' | 'rang'): void
}

/** What an agent's stop is: whether a dial is attached, whether this is the second look (`stop_hook_active`), whether
 *  it is Clarify's turn, and its cards, oldest first. */
export interface ReminderStop {
  attached: boolean
  again: boolean
  clarify: boolean
  cards: readonly { id: string; line: string; kind: NoticeKind }[]
}

/** [key] kept as the newest of [memory], the oldest out past REMIND_AGENTS_MAX. */
function remember<V>(memory: Map<string, V>, key: string, value: V): void {
  memory.delete(key)
  memory.set(key, value)
  if (memory.size > REMIND_AGENTS_MAX) memory.delete(memory.keys().next().value as string)
}

export class NoticeReminder {
  /** The agents that rang or ran `--done` since their turn's mark: they looked at their list already. */
  private readonly lookedAt = new Map<string, true>()
  /** When each agent was last reminded. */
  private readonly lastAt = new Map<string, number>()
  /** When each agent's window after its reminder opened. */
  private readonly windowAt = new Map<string, number>()

  constructor(private readonly deps: NoticeReminderDeps) {}

  /** It rang, whatever the answer, or ran `--done` this turn. */
  looked(agentId: string): void { remember(this.lookedAt, agentId, true) }

  /** What [from] looked at this turn is [to]'s: a card it rang moved to its agent (cable/notices.ts look). */
  moved(from: string, to: string): void {
    if (this.lookedAt.delete(from)) remember(this.lookedAt, to, true)
  }

  /** Its turn's mark, or it left: what it looked at before is not this turn's, and its window ends. */
  turnMarked(agentId: string): void {
    this.lookedAt.delete(agentId)
    this.windowAt.delete(agentId)
  }

  /** Its stop: the cards to remind it of, or why not. */
  stopped(agentId: string, s: ReminderStop): { cards: ReminderCard[] } | { why: RemindNo } {
    // The turn after a reminder ends here, whatever this stop gets.
    this.windowAt.delete(agentId)
    // A proceeding card asks nothing of the person, so it is never what a reminder is about.
    const open = s.cards.filter(({ kind }) => kind !== 'proceeding')
    const why: RemindNo | undefined = !s.attached ? 'no_dial'
      : open.length === 0 ? 'none_open'
      : this.lookedAt.has(agentId) ? 'looked'
      // The second look and Clarify's turn are never reminded, so a reminder cannot loop.
      : s.again ? 'again'
      : s.clarify ? 'clarify'
      : this.recent(agentId) ? 'recent'
      : undefined
    if (why) return { why }
    const now = this.deps.now()
    remember(this.lastAt, agentId, now)
    remember(this.windowAt, agentId, now)
    this.deps.counted('reminded')
    return { cards: open.slice(0, REMIND_CARDS_MAX).map(({ id, line }) => ({ id, head: reminderHead(line) })) }
  }

  /** It closed [n] cards with `--done`. */
  closed(agentId: string, n: number): void {
    this.looked(agentId)
    if (!this.inWindow(agentId)) return
    for (let i = 0; i < n; i++) this.deps.counted('closed')
  }

  /** It rang; [shown]: the desk made a new card of it. */
  rang(agentId: string, shown: boolean): void {
    this.looked(agentId)
    if (shown && this.inWindow(agentId)) this.deps.counted('rang')
  }

  private recent(agentId: string): boolean {
    const at = this.lastAt.get(agentId)
    return at !== undefined && this.deps.now() - at < REMIND_EVERY_MS
  }

  private inWindow(agentId: string): boolean {
    const at = this.windowAt.get(agentId)
    if (at === undefined) return false
    if (this.deps.now() - at < REMIND_WINDOW_MS) return true
    this.windowAt.delete(agentId)
    return false
  }
}
