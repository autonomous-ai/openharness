// A dial host's cards from the account's other computers (docs/plans/2026-12-17-notify-across-machines-design.md §4):
// each one rung once on the dials here as another machine's question, kept in memory only, and closed by the computer
// that posted it, by the person here, or once that computer has been lost a minute. Every post reaches here parsed and
// bounded (noticeFrames.ts) from a sender already checked.

import type { NoticeKind } from '../lib/dialNotice.js'
import type { NoticePost, NoticePostCard } from './noticeFrames.js'

/** The cards one sending machine may hold here: its own desk keeps forty (notices.ts NOTICES_PENDING_MAX). */
export const REMOTE_CARDS_MAX = 40
/** One post a second for each sending machine, so a burst rings once. Restored posts aside (the leader's Q2): they
 *  never ring, and the forty cards bound them. */
export const REMOTE_POST_MS = 1_000
/** A sending machine lost this long has its cards closed: a lane that drops and comes back sooner keeps them. */
export const REMOTE_LOSS_MS = 60_000
/** A remote card's row id: `r` and 8 hex, apart from the other rows' ids (needs.ts). */
export const REMOTE_ROW_ID = /^r[0-9a-f]{8}$/

/** How long a close of a card not held here is remembered: past a sync's 25 s wait for its answer (noticeSyncs.ts NOTICE_SYNC_WAIT_MS), so
 *  an answer that left its computer before the close still finds it here (Review Focus 2). */
const CLOSED_KEEP_MS = 60_000

/** Another machine's card as this host shows it. [row]: its row on the dials. [agentId]: the agent it hangs on here.
 *  [at]: the wall-clock ms it was first shown. */
export interface RemoteCard {
  row: string; machineId: string; id: string; kind: NoticeKind; line: string; full?: string
  agentId: string; agent: NoticePostCard['agent']; sound: boolean; at: number
}

/** What the dials are told: a card that rings, one shown or refreshed with no ring, and one that went. */
export interface RemoteChange { rang: RemoteCard[]; shown: RemoteCard[]; closed: RemoteCard[] }

export interface RemoteNoticesDeps {
  now(): number                    // monotonic ms
  clock(): number                  // wall-clock ms
  hex8(): string
  setTimer(ms: number, run: () => void): { cancel(): void }
  changed(change: RemoteChange): void
}

export class RemoteNotices {
  /** Each sending machine's cards by their id, which only that machine makes unique. None for a machine with no card. */
  private readonly machines = new Map<string, Map<string, RemoteCard>>()
  private readonly rows = new Map<string, RemoteCard>()
  /** The last post of each sending machine that the rate let through, restored posts aside. */
  private readonly posted = new Map<string, number>()
  /** Each sending machine's closes of cards not held here, oldest first, with when they came. */
  private readonly closes = new Map<string, Map<string, number>>()
  private readonly losses = new Map<string, { cancel(): void }>()

  constructor(private readonly deps: RemoteNoticesDeps) {}

  /** A post from [machineId]: each new card shown, one held already refreshed on its row; `taken` names every card held
   *  now, `limited` each one refused for the forty or the rate. */
  post(machineId: string, post: NoticePost): { taken: string[]; limited: string[] } {
    this.back(machineId)
    const now = this.deps.now()
    if (!post.restored) {
      const last = this.posted.get(machineId)
      if (last !== undefined && now - last < REMOTE_POST_MS) return { taken: [], limited: post.cards.map(({ id }) => id) }
      this.posted.set(machineId, now)
    }
    const mine = this.machines.get(machineId) ?? new Map<string, RemoteCard>()
    const rang: RemoteCard[] = []
    const shown: RemoteCard[] = []
    const taken: string[] = []
    const limited: string[] = []
    for (const card of post.cards) {
      const held = mine.get(card.id)
      if (held) {
        // Its row, agent and first showing stay: the dials hold it there already.
        const fresh = remoteCard(machineId, card, held.row, held.agentId, held.at)
        mine.set(card.id, fresh)
        this.rows.set(fresh.row, fresh)
        shown.push(fresh)
        taken.push(card.id)
        continue
      }
      // A new post of a card is shown whatever came before it; only a restored one can be a sync's stale answer.
      if (!post.restored) this.closes.get(machineId)?.delete(card.id)
      else if (this.closedSince(machineId, card.id, now)) continue
      if (mine.size >= REMOTE_CARDS_MAX) {
        limited.push(card.id)
        continue
      }
      const fresh = remoteCard(machineId, card, this.mint('r', (row) => this.rows.has(row)), this.agentOf(card.agent, mine),
        this.deps.clock())
      mine.set(card.id, fresh)
      this.rows.set(fresh.row, fresh)
      if (card.sound && !post.restored) rang.push(fresh)
      else shown.push(fresh)
      taken.push(card.id)
    }
    if (mine.size > 0) this.machines.set(machineId, mine)
    if (rang.length + shown.length > 0) this.deps.changed({ rang, shown, closed: [] })
    return { taken, limited }
  }

  /** [machineId] closed those of its cards; any it is not holding here is remembered, so a restored post that crossed
   *  the close does not show it. How many it closed. */
  close(machineId: string, ids: readonly string[]): number {
    const mine = this.machines.get(machineId)
    const closed: RemoteCard[] = []
    for (const id of ids) {
      const card = mine?.get(id)
      if (card) {
        this.drop(card)
        closed.push(card)
      } else this.remember(machineId, id)
    }
    if (closed.length > 0) this.deps.changed({ rang: [], shown: [], closed })
    return closed.length
  }

  /** The ids of [machineId]'s cards held here, at most forty: a sync names them. */
  held(machineId: string): string[] {
    return [...this.machines.get(machineId)?.keys() ?? []]
  }

  /** The person cleared that row on a dial: its card goes at once, and is given back for its ✕ to reach its computer.
   *  Remembered as a close, so a sync's answer that crossed the ✕ does not bring it back. */
  done(row: string): RemoteCard | undefined {
    const card = this.rows.get(row)
    if (!card) return undefined
    this.drop(card)
    this.remember(card.machineId, card.id)
    this.deps.changed({ rang: [], shown: [], closed: [card] })
    return card
  }

  /** [machineId] is out of reach: its cards close, with no ring, unless it is back within the minute. The minute counts
   *  from the first word of it; the lane and the list may both say so. Not remembered as closes: back, its computer posts
   *  them again restored, and they show. */
  lost(machineId: string): void {
    if (this.losses.has(machineId) || !this.machines.has(machineId)) return
    this.losses.set(machineId, this.deps.setTimer(REMOTE_LOSS_MS, () => {
      this.losses.delete(machineId)
      const closed = this.cardsOf(machineId)
      for (const card of closed) this.drop(card)
      if (closed.length > 0) this.deps.changed({ rang: [], shown: [], closed })
    }))
  }

  /** [machineId] is reachable again: a lane alive, the list's online, or a post from it. */
  back(machineId: string): void {
    this.losses.get(machineId)?.cancel()
    this.losses.delete(machineId)
  }

  card(row: string): RemoteCard | undefined {
    return this.rows.get(row)
  }

  cards(): RemoteCard[] {
    return [...this.rows.values()]
  }

  stop(): void {
    for (const loss of this.losses.values()) loss.cancel()
    this.losses.clear()
  }

  private cardsOf(machineId: string): RemoteCard[] {
    return [...this.machines.get(machineId)?.values() ?? []]
  }

  private drop(card: RemoteCard): void {
    this.rows.delete(card.row)
    const mine = this.machines.get(card.machineId)
    mine?.delete(card.id)
    if (mine?.size === 0) this.machines.delete(card.machineId)
  }

  /** The newest forty closes of each machine, as many as its cards. */
  private remember(machineId: string, id: string): void {
    const now = this.deps.now()
    const closes = this.closes.get(machineId) ?? new Map<string, number>()
    for (const [each, at] of closes) if (now - at >= CLOSED_KEEP_MS) closes.delete(each)
    closes.delete(id)
    closes.set(id, now)
    const oldest = closes.keys().next().value
    if (closes.size > REMOTE_CARDS_MAX && oldest !== undefined) closes.delete(oldest)
    this.closes.set(machineId, closes)
  }

  private closedSince(machineId: string, id: string, now: number): boolean {
    const at = this.closes.get(machineId)?.get(id)
    return at !== undefined && now - at < CLOSED_KEEP_MS
  }

  /** A pane agent of the sending machine is a fleet agent here too, so its card hangs on it and waits behind its open
   *  question. An agent outside a pane has no row here: an id of its own on this machine, shared by its cards, while it
   *  has any. */
  private agentOf(agent: NoticePostCard['agent'], mine: ReadonlyMap<string, RemoteCard>): string {
    if (agent.pane) return agent.id
    for (const card of mine.values()) if (!card.agent.pane && card.agent.id === agent.id) return card.agentId
    return this.mint('n', (id) => this.cards().some(({ agentId }) => agentId === id))
  }

  private mint(prefix: string, taken: (id: string) => boolean): string {
    let id: string
    do id = `${prefix}${this.deps.hex8()}`
    while (taken(id))
    return id
  }
}

function remoteCard(machineId: string, { id, kind, line, full, sound, agent }: NoticePostCard, row: string, agentId: string, at: number): RemoteCard {
  return { row, machineId, id, kind, line, ...(full !== undefined && { full }), agentId, agent, sound, at }
}
