// A dial host's cards from the account's other computers (docs/plans/2026-12-17-notify-across-machines-design.md §4):
// each one rung once on the dials here as another machine's question, kept in memory only, and closed by the computer
// that posted it, by the person here, or once that computer has been lost a minute. Beside them, each computer's own
// Needs you rows (#5683, docs/plans/2026-12-18-remote-needs-rows-design.md), under limits of their own. Every post
// reaches here parsed and bounded (noticeFrames.ts) from a sender already checked.

import type { NoticeKind } from '../lib/dialNotice.js'
import type { MenuOpt } from './limitMenu.js'
import { QUOTA_ROW_ID } from './needs.js'
import {
  ROW_CARD_ID, type NoticePost, type NoticePostCard, type NoticeRowCard, type NoticeSyncAnswer, type RowKind,
} from './noticeFrames.js'

/** The cards one sending machine may hold here: its own desk keeps forty (notices.ts NOTICES_PENDING_MAX). */
export const REMOTE_CARDS_MAX = 40
/** The rows one sending machine may hold here: it posts its newest forty (noticePosts.ts). Apart from its cards, so a
 *  burst of rows never makes a notify card limited (the design, On A 1). */
export const REMOTE_ROWS_MAX = 40
/** Each sending machine's posts: a burst of five, refilled one a second, so two agents notifying in one second both ring
 *  and a flood rings once a second (the leader, 2026-12-18). Restored posts aside (the leader's Q2): they never ring,
 *  and the forty cards bound them. */
export const REMOTE_POST_BURST = 5
export const REMOTE_POST_MS = 1_000
/** A sending machine lost this long has its cards closed: a lane that drops and comes back sooner keeps them. */
export const REMOTE_LOSS_MS = 60_000
/** The rows remembered as rung here of each sending machine: twice those it may hold. */
const ROWS_RUNG_MAX = 2 * REMOTE_ROWS_MAX
/** A remote card's row id: `r` and 8 hex, apart from the other rows' ids (needs.ts). */
export const REMOTE_ROW_ID = /^r[0-9a-f]{8}$/

/** How long a close of a card not held here is remembered: past a sync's 25 s wait for its answer (noticeSyncs.ts NOTICE_SYNC_WAIT_MS), so
 *  an answer that left its computer before the close still finds it here (Review Focus 2). */
const CLOSED_KEEP_MS = 60_000

/** When a card or row rang on the dials here, monotonic, or 'held' while it is still to ring; none for one that came quiet.
 *  Theirs to say (services/devices.ts), and kept on it, so it goes with it. */
interface Rung { ring?: number | 'held' }

/** Another machine's card as this host shows it. [row]: its row on the dials. [agentId]: the agent it hangs on here.
 *  [at]: the wall-clock ms it was first shown. */
export interface RemoteCard extends Rung {
  row: string; machineId: string; id: string; kind: NoticeKind; line: string; full?: string
  agentId: string; agent: NoticePostCard['agent']; sound: boolean; at: number
}

/** What the dials are told: a card that rings, one shown or refreshed with no ring, and one that went. */
export interface RemoteChange { rang: RemoteCard[]; shown: RemoteCard[]; closed: RemoteCard[] }

/** Another machine's own Needs you row as this host shows it, its fields as RemoteCard's and its card's. */
export interface RemoteRow extends Rung {
  row: string; machineId: string; id: string; kind: RowKind; line: string; where: string
  act: NoticeRowCard['act']; opts?: MenuOpt[]; pick?: boolean; times?: NoticeRowCard['times']
  /** The id here of the row it took the place of, resolved once the whole post is applied, while that row is held. */
  replaces?: string
  agentId: string; agent: NoticePostCard['agent']; sound: boolean; at: number
  /** When its own post first showed or rang it, monotonic. None for one made there any time before, which a sync brought or
   *  a post of every row brought quiet, or once its agent's next turn started. */
  made?: number
}

/** What the dials are told of rows: each new one, one held refreshed in place, those of both that ring, and one that
 *  went. [here]: by this computer's own doing, the person's ✕, its fleet's word or that computer's loss, and not by a word
 *  of the one that posted them. */
export interface RemoteRowChange { added: RemoteRow[]; rang: RemoteRow[]; changed: RemoteRow[]; closed: RemoteRow[]; here?: true }

export interface RemoteNoticesDeps {
  now(): number                    // monotonic ms
  clock(): number                  // wall-clock ms
  hex8(): string
  setTimer(ms: number, run: () => void): { cancel(): void }
  /** The machine the fleet places an agent on, or '' for none it knows. */
  machineOf(agentId: string): string
  changed(change: RemoteChange): void
  rowsChanged(change: RemoteRowChange): void
  /** That machine was out of reach for the minute: its cards and rows are closed. */
  lost(machineId: string): void
}

/** One kind's held items of each machine and its burst: the cards' and the rows' are apart. */
interface Shelf<T> {
  machines: Map<string, Map<string, T>>
  rate: Rate
}
/** Each machine's posts left of a burst, as of [at]. */
type Rate = Map<string, { posts: number; at: number }>
const shelf = <T>(): Shelf<T> => ({ machines: new Map(), rate: new Map() })

export class RemoteNotices {
  /** Each sending machine's cards by their id, which only that machine makes unique (none for a machine with no card), and
   *  its posts left of its burst, as of [at], restored posts aside. */
  private readonly cardShelf = shelf<RemoteCard>()
  /** Each machine's closes of cards not held here, oldest first, with when they came. */
  private readonly closes = new Map<string, Map<string, number>>()
  private readonly rows = new Map<string, RemoteCard>()
  /** The cards rung here, by their row: one first shown restored (a sync's answer that crossed its post) rings at its own
   *  post, once. */
  private readonly rung = new Set<string>()
  /** The same of each sending machine's own rows, by their id there, until it closes them (`forgetRung`): one gone with its
   *  machine's loss or a ✕ here is posted again with its sound when the answer to its post was lost. Oldest first. */
  private readonly rungRows = new Map<string, Set<string>>()
  /** The same for each sending machine's own rows, by their id there. */
  private readonly rowShelf = shelf<RemoteRow>()
  /** Those rows by their row id here, which no card's row shares, but one over by the fleet's word (`questionsOver`): it is
   *  off the dials, and its shelf alone holds it. */
  private readonly rowIds = new Map<string, RemoteRow>()
  /** When each machine's rows here last changed but by a sync's answer: by its post or close, or a ✕ here. */
  private readonly rowsAt = new Map<string, number>()
  private readonly losses = new Map<string, { cancel(): void }>()
  /** Each machine's restored posts left of their own burst. */
  private readonly restoredRate: Rate = new Map()

  constructor(private readonly deps: RemoteNoticesDeps) {}

  /** A post from [machineId]: each new card or row shown, one held already refreshed on its row; `taken` names every
   *  card and row held now, `limited` each one refused for the forty or the rate. An `all` post closes the sender's
   *  rows it does not name (the leader's answer 3). */
  post(machineId: string, post: NoticePost): { taken: string[]; limited: string[] } {
    this.back(machineId)
    // `restored` is the sender's own word, so such a post has a burst too: the forty cards it may say again at once.
    if (post.restored && !this.allowed(this.restoredRate, machineId, this.deps.now(), REMOTE_CARDS_MAX)) {
      return { taken: [], limited: [...post.cards, ...post.rows].map(({ id }) => id) }
    }
    return this.take(machineId, post)
  }

  /** A post let in, or a sync's answer, which this computer asked for. */
  private take(machineId: string, post: NoticePost): { taken: string[]; limited: string[] } {
    const cards = this.postCards(machineId, post)
    const rows = this.postRows(machineId, post)
    return { taken: [...cards.taken, ...rows.taken], limited: [...cards.limited, ...rows.limited] }
  }

  /** The answer of [machineId] to this host's sync of [asked]. What is gone there goes first, so what took its place finds
   *  room. It takes another way here than that computer's posts and closes, so its rows are left out once one landed since
   *  the sync was asked: that may be the newer, and every row is posted after a sync (RowsOut.synced). */
  synced(machineId: string, { post, gone, goneRows }: NoticeSyncAnswer, asked: number): void {
    const crossed = (this.rowsAt.get(machineId) ?? -Infinity) >= asked
    this.gone(machineId, crossed ? gone : [...gone, ...goneRows])
    this.back(machineId)
    this.take(machineId, crossed ? { ...post, rows: [] } : post)
  }

  /** A post's cards. A post of rows alone takes nothing of the cards' burst. */
  private postCards(machineId: string, post: NoticePost): { taken: string[]; limited: string[] } {
    if (post.cards.length === 0) return { taken: [], limited: [] }
    const now = this.deps.now()
    if (!post.restored && !this.allowed(this.cardShelf.rate, machineId, now)) return { taken: [], limited: post.cards.map(({ id }) => id) }
    const mine = this.cardShelf.machines.get(machineId) ?? new Map<string, RemoteCard>()
    const rang: RemoteCard[] = []
    const shown: RemoteCard[] = []
    const taken: string[] = []
    const limited: string[] = []
    for (const card of post.cards) {
      const held = mine.get(card.id)
      if (held) {
        // Its row, agent, first showing and ring stay: the dials hold it there already.
        const fresh = remoteCard(machineId, card, held.row, held.agentId, held.at, held.ring)
        mine.set(card.id, fresh)
        this.rows.set(fresh.row, fresh)
        this.show(fresh, card.sound && !post.restored, rang, shown)
        taken.push(card.id)
        continue
      }
      // A new post of a card is shown whatever came before it; only a restored one can be a sync's stale answer.
      if (!post.restored) this.closes.get(machineId)?.delete(card.id)
      else if (closedSince(this.closes, machineId, card.id, now)) continue
      if (mine.size >= REMOTE_CARDS_MAX) {
        limited.push(card.id)
        continue
      }
      const fresh = remoteCard(machineId, card, this.mintRow(), this.agentOf(machineId, card.agent), this.deps.clock())
      mine.set(card.id, fresh)
      // Held from the first, so the post's next card of the same agent hangs on the id this one minted.
      this.cardShelf.machines.set(machineId, mine)
      this.rows.set(fresh.row, fresh)
      this.show(fresh, card.sound && !post.restored, rang, shown)
      taken.push(card.id)
    }
    if (rang.length + shown.length > 0) this.deps.changed({ rang, shown, closed: [] })
    return { taken, limited }
  }

  /** A post's rows: each new one shown, one held refreshed in place, and rung when the post sounds it and is not restored:
   *  once until it is closed, so a post the lane delivers twice rings once (Review Focus 1). An `all` post first closes the
   *  sender's rows it does not name: closing costs nothing, so a post past the burst still closes them. */
  private postRows(machineId: string, post: NoticePost): { taken: string[]; limited: string[] } {
    const now = this.deps.now()
    if (!post.restored && (post.all || post.rows.length > 0)) this.rowsAt.set(machineId, now)
    const closed: RemoteRow[] = []
    const rung = this.rungRows.get(machineId) ?? new Set<string>()
    if (post.all) {
      const named = new Set(post.rows.map(({ id }) => id))
      for (const id of rung) if (!named.has(id)) forgetRung(rung, id)
      for (const row of this.rowsOf(machineId)) {
        if (!named.has(row.id) && this.dropRow(row)) closed.push(row)
      }
    }
    const added: RemoteRow[] = []
    const rang: RemoteRow[] = []
    const changed: RemoteRow[] = []
    const taken: string[] = []
    const limited: string[] = []
    if (post.rows.length > 0 && !post.restored && !this.allowed(this.rowShelf.rate, machineId, now)) {
      limited.push(...post.rows.map(({ id }) => id))
    } else {
      const mine = this.rowShelf.machines.get(machineId) ?? new Map<string, RemoteRow>()
      const replaces: Array<[RemoteRow, string]> = []
      for (const card of post.rows) {
        const was = mine.get(card.id)
        if (!was && mine.size >= REMOTE_ROWS_MAX) {
          limited.push(card.id)
          continue
        }
        // A menu in its quota row's place is the same need.
        const need = card.replaces ?? card.id
        const rings = card.sound && !post.restored && !rung.has(need)
        // A held row keeps its row, agent, first showing and ring: the dials hold it there already.
        const fresh = remoteRow(machineId, card, was?.row ?? this.mintRow(), was?.agentId ?? this.agentOf(machineId, card.agent),
          was?.at ?? this.deps.clock(), was && !rings ? was.made : post.restored || (post.all && !card.sound) ? undefined : now, was?.ring)
        const shown = this.rowIds.has(fresh.row)
        mine.set(card.id, fresh)
        this.rowShelf.machines.set(machineId, mine)
        this.rowIds.set(fresh.row, fresh)
        ;(shown ? changed : added).push(fresh)
        if (rings) {
          rung.add(need)
          if (rung.size > ROWS_RUNG_MAX) rung.delete(rung.values().next().value!)
          this.rungRows.set(machineId, rung)
          rang.push(fresh)
        }
        if (card.replaces !== undefined) replaces.push([fresh, card.replaces])
        taken.push(card.id)
      }
      // The menu and its quota row come in one post, in either order.
      for (const [row, id] of replaces) {
        const quota = mine.get(id)
        if (quota) row.replaces = quota.row
      }
    }
    if (added.length + changed.length + closed.length > 0) this.deps.rowsChanged({ added, rang, changed, closed })
    return { taken, limited }
  }

  /** [machineId] closed those of its cards and rows; any card it is not holding here is remembered, so a restored post that
   *  crossed the close does not show it (a row: `synced`). How many it closed. */
  close(machineId: string, ids: readonly string[]): number {
    const rows = ids.filter((id) => ROW_CARD_ID.test(id))
    for (const id of rows) forgetRung(this.rungRows.get(machineId), id)
    if (rows.length > 0) this.rowsAt.set(machineId, this.deps.now())
    return this.gone(machineId, ids)
  }

  /** Those went there, as that computer's close or a sync's answer says. An answer forgets no ring: a post sent before it
   *  may land after it, so its row rings no second time until a close, or the post of every row that follows a sync. */
  private gone(machineId: string, ids: readonly string[]): number {
    const now = this.deps.now()
    const cards = this.cardShelf.machines.get(machineId)
    const rows = this.rowShelf.machines.get(machineId)
    const closed: RemoteCard[] = []
    const closedRows: RemoteRow[] = []
    for (const id of ids) {
      if (ROW_CARD_ID.test(id)) {
        const row = rows?.get(id)
        if (row && this.dropRow(row)) closedRows.push(row)
        continue
      }
      const card = cards?.get(id)
      if (card) {
        this.drop(card)
        closed.push(card)
      } else remember(this.closes, machineId, id, now)
    }
    if (closed.length > 0) this.deps.changed({ rang: [], shown: [], closed })
    if (closedRows.length > 0) this.deps.rowsChanged({ added: [], rang: [], changed: [], closed: closedRows })
    return closed.length + closedRows.length
  }

  /** The ids of [machineId]'s cards held here, at most forty: a sync names them. */
  held(machineId: string): string[] {
    return [...this.cardShelf.machines.get(machineId)?.keys() ?? []]
  }

  /** The ids of [machineId]'s rows held here, at most forty: a sync names them apart from its cards'. */
  heldRows(machineId: string): string[] {
    return [...this.rowShelf.machines.get(machineId)?.keys() ?? []]
  }

  remoteRows(): RemoteRow[] {
    return [...this.rowIds.values()]
  }

  remoteRow(id: string): RemoteRow | undefined {
    return this.rowIds.get(id)
  }

  /** That agent's next turn started: a row of its last one still here, as its computer's close may be lost on the way,
   *  stands for no card of this one. */
  turnStarted(agentId: string): void {
    for (const row of this.rowIds.values()) if (row.agentId === agentId) delete row.made
  }

  /** The fleet heard of [agentId] on [machineId]: its cards and rows that came before the fleet placed it hang on it from
   *  now, where its turns and questions are told. The id of their own they leave (`agentOf`), if any did. */
  placed(machineId: string, agentId: string): string | undefined {
    const moved = [...this.cardsOf(machineId), ...this.rowsOf(machineId)]
      .filter(({ agent, agentId: on }) => agent.id === agentId && agent.pane && on !== agentId)
    if (moved.length === 0 || this.deps.machineOf(agentId) !== machineId) return undefined
    const from = moved[0].agentId
    for (const each of moved) each.agentId = agentId
    return from
  }

  /** The fleet's word of [agentId]'s question on [machineId]: which of that agent's question rows there are over by it, by
   *  their ids, as that computer's own close of one may be lost on the way; none said stays as it is. That word takes
   *  another way here than the rows, so one over is kept, off the dials: said not to be, or posted again, it is back on them
   *  with no ring. */
  questionsOver(machineId: string, agentId: string, over: (id: string) => boolean | undefined): void {
    const added: RemoteRow[] = []
    const closed: RemoteRow[] = []
    for (const row of this.rowsOf(machineId)) {
      if ((row.kind !== 'question' && row.kind !== 'menu') || row.agent.id !== agentId) continue
      const gone = over(row.id)
      if (gone === true && this.rowIds.delete(row.row)) closed.push(row)
      if (gone === false && !this.rowIds.has(row.row)) {
        this.rowIds.set(row.row, row)
        added.push(row)
      }
    }
    if (added.length + closed.length === 0) return
    this.rowsAt.set(machineId, this.deps.now())
    this.deps.rowsChanged({ added, rang: [], changed: [], closed, here: true })
  }

  /** The person cleared that row on a dial, as `done` for a card: it goes at once and is given back for its ✕ to reach
   *  its computer. */
  remoteRowDone(id: string): RemoteRow | undefined {
    const row = this.rowIds.get(id)
    if (!row) return undefined
    this.dropRow(row)
    this.rowsAt.set(row.machineId, this.deps.now())
    this.deps.rowsChanged({ added: [], rang: [], changed: [], closed: [row], here: true })
    return row
  }

  /** The person cleared that row on a dial: its card goes at once, and is given back for its ✕ to reach its computer.
   *  Remembered as a close, so a sync's answer that crossed the ✕ does not bring it back. */
  done(row: string): RemoteCard | undefined {
    const card = this.rows.get(row)
    if (!card) return undefined
    this.drop(card)
    remember(this.closes, card.machineId, card.id, this.deps.now())
    this.deps.changed({ rang: [], shown: [], closed: [card] })
    return card
  }

  /** [machineId] is out of reach: its cards and rows close, with no ring, unless it is back within the minute. The
   *  minute counts from the first word of it; the lane and the list may both say so. Not remembered as closes: back, its
   *  computer posts them again restored, and they show. */
  lost(machineId: string): void {
    if (this.losses.has(machineId)) return
    if (!this.cardShelf.machines.has(machineId) && !this.rowShelf.machines.has(machineId)) return
    this.losses.set(machineId, this.deps.setTimer(REMOTE_LOSS_MS, () => this.closeAll(machineId)))
  }

  /** The account's computers are those [listed] now: one that left it has no card or row here from that moment, whatever
   *  its lane says, as its own closes are refused from then on. */
  keep(listed: (machineId: string) => boolean): void {
    for (const machineId of new Set([...this.cardShelf.machines.keys(), ...this.rowShelf.machines.keys()])) {
      if (!listed(machineId)) this.closeAll(machineId)
    }
  }

  private closeAll(machineId: string): void {
    this.losses.get(machineId)?.cancel()
    this.losses.delete(machineId)
    const closed = this.cardsOf(machineId)
    for (const card of closed) this.drop(card)
    if (closed.length > 0) this.deps.changed({ rang: [], shown: [], closed })
    const closedRows = this.rowsOf(machineId).filter((row) => this.dropRow(row))
    if (closedRows.length > 0) this.deps.rowsChanged({ added: [], rang: [], changed: [], closed: closedRows, here: true })
    this.deps.lost(machineId)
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

  /** A post [rate] lets through: one of [machineId]'s [burst], refilled one a second. */
  private allowed(rate: Rate, machineId: string, now: number, burst = REMOTE_POST_BURST): boolean {
    const last = rate.get(machineId)
    const posts = last ? Math.min(burst, last.posts + (now - last.at) / REMOTE_POST_MS) : burst
    if (posts < 1) return false
    rate.set(machineId, { posts: posts - 1, at: now })
    return true
  }

  /** [card] to the dials: rung when [rings] and its row has not rung here yet, else shown. */
  private show(card: RemoteCard, rings: boolean, rang: RemoteCard[], shown: RemoteCard[]): void {
    if (rings && !this.rung.has(card.row)) {
      this.rung.add(card.row)
      rang.push(card)
    } else shown.push(card)
  }

  private cardsOf(machineId: string): RemoteCard[] {
    return [...this.cardShelf.machines.get(machineId)?.values() ?? []]
  }

  private rowsOf(machineId: string): RemoteRow[] {
    return [...this.rowShelf.machines.get(machineId)?.values() ?? []]
  }

  private drop(card: RemoteCard): void {
    this.rows.delete(card.row)
    this.rung.delete(card.row)
    const mine = this.cardShelf.machines.get(card.machineId)
    mine?.delete(card.id)
    if (mine?.size === 0) this.cardShelf.machines.delete(card.machineId)
  }

  /** Whether it was on the dials: one over left them before. */
  private dropRow(row: RemoteRow): boolean {
    const mine = this.rowShelf.machines.get(row.machineId)
    mine?.delete(row.id)
    if (mine?.size === 0) this.rowShelf.machines.delete(row.machineId)
    return this.rowIds.delete(row.row)
  }

  /** A pane agent of the sending machine is a fleet agent here too, so its card or row hangs on it and waits behind its
   *  open question: only one the fleet places on that machine, as the post's word alone could name any agent here. Any
   *  other has no row here: an id of its own on this machine, shared by its cards and rows, while it has any. */
  private agentOf(machineId: string, agent: NoticePostCard['agent']): string {
    if (agent.pane && this.deps.machineOf(agent.id) === machineId) return agent.id
    for (const each of [...this.cardsOf(machineId), ...this.rowsOf(machineId)]) {
      if (each.agent.id === agent.id && each.agentId !== agent.id) return each.agentId
    }
    return this.mint('n', (id) => [...this.cards(), ...this.remoteRows()].some(({ agentId }) => agentId === id))
  }

  /** A card's or a row's id here: Reply, ✕ and the tap toast take the same routes for both (`r`, REMOTE_ROW_ID). */
  private mintRow(): string {
    return this.mint('r', (row) => this.rows.has(row) || this.rowIds.has(row))
  }

  private mint(prefix: string, taken: (id: string) => boolean): string {
    let id: string
    do id = `${prefix}${this.deps.hex8()}`
    while (taken(id))
    return id
  }
}

/** That row closed, so it rings again as it is asked again under its id. A quota row's is a stop's alone: kept, as the menu
 *  in its place may come after its close. */
function forgetRung(rung: Set<string> | undefined, id: string): void {
  if (!QUOTA_ROW_ID.test(id)) rung?.delete(id)
}

/** The newest forty closes of each machine, as many as it holds cards. */
function remember(kept: Map<string, Map<string, number>>, machineId: string, id: string, now: number): void {
  const closes = kept.get(machineId) ?? new Map<string, number>()
  for (const [each, at] of closes) if (now - at >= CLOSED_KEEP_MS) closes.delete(each)
  closes.delete(id)
  closes.set(id, now)
  const oldest = closes.keys().next().value
  if (closes.size > REMOTE_CARDS_MAX && oldest !== undefined) closes.delete(oldest)
  kept.set(machineId, closes)
}

function closedSince(kept: Map<string, Map<string, number>>, machineId: string, id: string, now: number): boolean {
  const at = kept.get(machineId)?.get(id)
  return at !== undefined && now - at < CLOSED_KEEP_MS
}

function remoteRow(machineId: string, { id, kind, line, where, act, opts, pick, times, sound, agent }: NoticeRowCard, row: string,
  agentId: string, at: number, made: number | undefined, ring: Rung['ring']): RemoteRow {
  return {
    row, machineId, id, kind, line, where, act, ...(opts !== undefined && { opts }), ...(pick !== undefined && { pick }), ...(times && { times }),
    agentId, agent, sound, at, ...(made !== undefined && { made }), ...(ring !== undefined && { ring }),
  }
}

function remoteCard(machineId: string, { id, kind, line, full, sound, agent }: NoticePostCard, row: string, agentId: string, at: number,
  ring?: Rung['ring']): RemoteCard {
  return { row, machineId, id, kind, line, ...(full !== undefined && { full }), agentId, agent, sound, at, ...(ring !== undefined && { ring }) }
}
