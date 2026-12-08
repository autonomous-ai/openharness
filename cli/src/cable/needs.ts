// The Needs you rows of a dial that says `needs`: every card, wait and pane question that waits on the person, each a row
// of its own, and the frame each dial gets of them (Diego, 2026-11-30). Beside the question frames and the drawer rows of
// the other dials, which it neither reads nor moves.

import { createHash } from 'node:crypto'
import { NOTICE_FULL_MAX_BYTES } from '../lib/dialNotice.js'
import { dialText, noticeSummary } from './dialText.js'
import type { NoticeRules } from './noticeRules.js'
import type { NeedCard } from './notices.js'
import { roundDrawable } from './roundGlyphs.js'

export interface NeedRow {
  id: string
  agentId: string
  engine: string
  /** As the dial keeps it, and so is `where`: the row's maker cuts them, its frame does not. */
  text: string
  /** The wall clock it is from, in ms. */
  at: number
  kind: 'card' | 'wait' | 'pane'
  act: '' | 'v' | 'vc'
  where: string
  /** The monotonic time it last became new. None: it neither rings nor takes the screen. */
  newAt?: number
  /** Whether it may take the screen: its agent does not go on without the person, who, for a wait or a pane's question,
   *  is not with it now. A card's takes it all the same (D1). */
  takes: boolean
  /** A Harness pane's waiting or plain card: until Q6 is answered only `--done` closes a waiting one there, so the dial
   *  counts these on its bell only until their page was shown, and keeps them on the list (C7, Diego 2026-12-02). Dropped
   *  once a pane's card can close by typing. */
  once?: true
  /** A card's whole text as the desk keeps it; none for a wait or a pane. Cleaned as `text` only for the cards a frame
   *  sends, as rows are made for every card on every look. The daemon's alone: no frame carries it, a dial asks for it by
   *  `needs.text` (PM, 2026-12-02). */
  full?: string
}

export interface NeedsDeps {
  cards(): NeedCard[]
  /** Whether the person is with that agent now. */
  present(agentId: string): boolean
  /** Whether a card's words reach that agent: asked at most once a second an agent. */
  voice(agentId: string): boolean
  /** Whether Clarify's turn could be told for that agent, asked as its voice is. */
  clarify(agentId: string): boolean
  /** The name of where that agent is: [host]'s when no list says ('' for a wait's). */
  place(agentId: string, host: string): string
  engineOf(agentId: string): string
  now(): number                    // monotonic ms
  clock(): number                  // wall-clock ms: a card's age is told by it
  uuid(): string
  rules: NoticeRules
}

const ROUTE_KEEP_MS = 1_000
/** Past the core's poll of the panes (1.5 s) and a start of both: what a dial's plug has told again is heard by then. */
const PANE_SETTLE_MS = 5_000

/** A card's buttons: none for one that proceeds (P3), for a caller with no session (P5), in a Harness pane (P6), and where
 *  no route takes words (P20). Clarify is Claude Code's alone: Diego said yes to no other (2026-11-30). And only where its
 *  turn could be told: elsewhere nothing of it could be held back, and it might ring (C6). */
export function cardAct(card: NeedCard, deps: Pick<NeedsDeps, 'voice' | 'clarify' | 'rules'>): NeedRow['act'] {
  if (card.kind === 'proceeding' || card.session === undefined || card.host === 'harness' || !deps.voice(card.agentId)) return ''
  return deps.rules.clarify && card.engine === 'claude' && deps.clarify(card.agentId) ? 'vc' : 'v'
}

/** What each agent's source said of its route, kept ROUTE_KEEP_MS. */
type Routes = Map<string, { at: number; takes: boolean }>

interface Wait { id: string; text: string; at: number; newAt?: number }
interface Pane extends Wait { request: string }

export class Needs {
  /** What each outside agent's hook says it waits on, its row kept through a window's tab that covers it. */
  private readonly open = new Map<string, Wait>()
  private shown = false
  /** Each agent's newest pane question: this computer's alone, as another's takes no row (P22). */
  private readonly panes = new Map<string, Pane>()
  private readonly voices: Routes = new Map()
  private readonly clarifies: Routes = new Map()
  /** When the first dial came, of any kind. None: no dial is there. */
  private attachedAt?: number

  constructor(private readonly deps: NeedsDeps) {}

  /** Every agent whose hook says it waits, with what its prompt asks, and whether they have a row now: one keeps its id
   *  until it is over, and is new when it is first shown, or was with no dial to show it to ([unheard]): the one that is
   *  plugged in later uncovers it, and it neither rings nor opens there (P8). One in [quiet], whose prompt came in Clarify's
   *  turn, is not new: one that leaves it and still waits is another prompt in its place, and is new then. */
  waits(open: ReadonlyMap<string, string>, shown: boolean, unheard: boolean, quiet: ReadonlySet<string>): void {
    for (const agentId of this.open.keys()) if (!open.has(agentId)) this.open.delete(agentId)
    for (const [agentId, text] of open) {
      const wait = this.open.get(agentId) ?? { id: `w${this.deps.uuid().slice(0, 8)}`, text, at: this.deps.clock() }
      wait.text = text
      if (!quiet.has(agentId) && (shown || unheard)) wait.newAt ??= this.deps.now()
      this.open.set(agentId, wait)
    }
    this.shown = shown
  }

  /** The first dial came, or the last one went. */
  attached(on: boolean): void {
    this.attachedAt = on ? this.deps.now() : undefined
  }

  /** That agent asks in its pane. The same request again changes nothing; another takes its place. First heard with no dial
   *  or within PANE_SETTLE_MS of the first, it is none that just came: the core tells a dial that comes what is still
   *  asked, which the person may have set aside before a restart, and it must not open again (Diego, 2026-11-30). */
  pane(agentId: string, requestId: string, text: string): void {
    if (this.panes.get(agentId)?.request === requestId) return
    const id = `q${createHash('sha256').update(requestId).digest('hex').slice(0, 8)}`
    const now = this.deps.now()
    const newAt = this.attachedAt !== undefined && now - this.attachedAt >= PANE_SETTLE_MS ? now : undefined
    this.panes.set(agentId, { request: requestId, id, text, at: this.deps.clock(), newAt })
  }

  /** That request closed, or with none, whatever its agent asks: the close of an older one leaves the newer one's row. */
  paneClosed(agentId: string, requestId?: string): void {
    if (requestId === undefined || this.panes.get(agentId)?.request === requestId) this.panes.delete(agentId)
  }

  /** Every row, oldest first. */
  rows(): NeedRow[] {
    const { deps } = this
    const now = deps.now()
    for (const routes of [this.voices, this.clarifies]) {
      for (const [agentId, { at }] of routes) if (now - at >= ROUTE_KEEP_MS) routes.delete(agentId)
    }
    return [...deps.cards().map((card) => this.cardRow(card)), ...this.waitRows(), ...this.paneRows()].sort((a, b) => a.at - b.at)
  }

  private cardRow(card: NeedCard): NeedRow {
    const { id, agentId, at, newAt } = card
    const proceeds = card.kind === 'proceeding'
    const act = cardAct(card, {
      voice: (agent) => this.takes(this.voices, agent, (id) => this.deps.voice(id)),
      clarify: (agent) => this.takes(this.clarifies, agent, (id) => this.deps.clarify(id)),
      rules: this.deps.rules,
    })
    const where = card.who ? 'the app' : this.where(agentId, card.host)
    return {
      id, agentId, engine: this.deps.engineOf(agentId), text: noticeSummary(card.line), at, kind: 'card',
      act, where: proceeds ? '' : where, newAt, takes: !proceeds,
      ...(card.host === 'harness' && !proceeds && { once: true as const }),
      ...(card.full !== undefined && { full: card.full }),
    }
  }

  private waitRows(): NeedRow[] {
    if (!this.shown) return []
    return [...this.open].map(([agentId, wait]) =>
      this.prompt('wait', agentId, '', { ...wait, text: roundDrawable(wait.text) }))
  }

  private paneRows(): NeedRow[] {
    return [...this.panes].map(([agentId, pane]) => this.prompt('pane', agentId, 'harness', pane))
  }

  /** A row with no button: it is answered where it is asked (P19). */
  private prompt(kind: 'wait' | 'pane', agentId: string, host: string, { id, text, at, newAt }: Wait): NeedRow {
    return {
      id, agentId, engine: this.deps.engineOf(agentId), text: noticeSummary(text), at, kind, act: '',
      where: this.where(agentId, host), newAt, takes: !this.deps.present(agentId),
    }
  }

  private where(agentId: string, host: string): string {
    return dialText(this.deps.place(agentId, host), WHERE_MAX)
  }

  private takes(routes: Routes, agentId: string, ask: (agentId: string) => boolean): boolean {
    const kept = routes.get(agentId)
    if (kept) return kept.takes
    const takes = ask(agentId)
    routes.set(agentId, { at: this.deps.now(), takes })
    return takes
  }
}

// What the dial keeps of a row (firmware ht_need_t), in bytes: it drops a row whole over one field that does not fit.
const ID_MAX = 15
const AGENT_MAX = 47
const ENGINE_MAX = 11
const WHERE_MAX = 23
const NEEDS_ROWS = 8
const TOTAL_MAX = 999
const DAY_S = 86_400
const ONCE_MAX = 999_999_999_999
/** The rows a dial is remembered to have been told of, those that left among them. */
const TOLD_MAX = 64

/** An id the dial keeps whole. A cut one would name another row; a control letter is written six bytes wide, and half an
 *  emoji as '?', an id nothing has. */
const keeps = (id: string, max: number): boolean =>
  id !== '' && Buffer.byteLength(id) <= max && !/[\u0000-\u001f\ud800-\udfff]/u.test(id)

/** One dial's rows: what it was told of them decides what its next frame rings and opens. One a session. */
export class NeedsDial {
  private greetedAt?: number
  /** What the last frame held, but for its ages and its rings. */
  private last?: string
  /** The texts of the last frame's cards, by id: a dial asks only for a card it was shown. */
  private texts = new Map<string, string>()
  /** By row: the `newAt` it was last told with, which it rang for, and that one again once it left the list.
   *  The dial forgets a row as it goes, with whether it opened it or the person set it aside: one that came back with a
   *  take would open by itself (Diego, 2026-11-30: never). New again, as the same dialog asked again in a pane is under
   *  its one id, it may. */
  private readonly told = new Map<string, { rang?: number; left?: number }>()

  /** The dial's list is empty from [now]: what it was shown is gone with it, and only what is new after may ring or open. */
  greeted(now: number): void {
    this.greetedAt = now
    this.last = undefined
    this.texts = new Map()
    this.leave(new Set())
  }

  /** The answer to `needs.text`: a card of the last frame sent, its whole text else its line. */
  text(id: string): string | undefined {
    return this.texts.get(id)
  }

  /** The whole list as this dial shows it, the eight it holds (`hold`), newest first: the bell opens the first
   *  (Diego, 2026-12-03); nothing when only ages changed, unless [always]. [rows] come oldest first, as `rows()` gives
   *  them. A row just made new counts as of now, or it would leave again with the frame after its ring. The fields'
   *  bounds keep eight rows within the 7,936 bytes a frame has for them, so none is left out for its bytes. [who] answers
   *  names as the dial keeps them. */
  frame(rows: readonly NeedRow[], who: (id: string) => { name: string; machine: string }, now: number, clock: number,
    always = false): { t: 'needs'; total: number; items: object[] } | undefined {
    const kept = rows.filter(({ id, agentId, text }) => keeps(id, ID_MAX) && keeps(agentId, AGENT_MAX) && text)
    const newest = ({ at, newAt }: NeedRow): number => newAt === undefined ? at : Math.max(at, clock - (now - newAt))
    const held = this.hold(kept, newest)
    const shown = kept.filter((row) => held.has(row)).reverse()
    const items = shown.map((row) => {
      const { name, machine } = who(row.agentId)
      return {
        id: row.id, agentId: row.agentId, name, machine, engine: dialText(row.engine, ENGINE_MAX), text: row.text,
        ageS: Math.min(DAY_S, Math.max(0, Math.floor((clock - row.at) / 1000))), kind: row.kind, act: row.act,
        where: row.where, ...(this.rings(row) && { ring: true }), ...(this.takes(row) && { take: true }),
        // The stamp of its last newness on every frame, not only the ringing one, which a lost frame takes with it (C7).
        // 0 is never new, so one new at ms 0 is 1; 12 digits keep eight rows within the frame's bytes.
        ...(row.once && { once: row.newAt === undefined ? 0 : Math.min(ONCE_MAX, Math.floor(row.newAt) + 1) }),
      }
    })
    const total = Math.min(TOTAL_MAX, kept.length)
    const list = JSON.stringify([total, items.map(({ ageS: _age, ring: _ring, ...rest }) => rest)])
    if (!always && list === this.last && !shown.some((row) => this.rings(row))) return undefined
    this.last = list
    this.texts = new Map(shown.filter(({ kind }) => kind === 'card')
      .map((row) => [row.id, row.full === undefined ? row.text : dialText(row.full, NOTICE_FULL_MAX_BYTES)]))
    this.leave(new Set(shown.map(({ id }) => id)))
    for (const row of shown) this.tell(row)
    return { t: 'needs', total, items }
  }

  /** The NEEDS_ROWS rows a frame holds: those that ring, then each agent's newest, then the newest left. One agent's ten
   *  cards would otherwise hide another agent's only one (#4830). */
  private hold(rows: readonly NeedRow[], newest: (row: NeedRow) => number): Set<NeedRow> {
    // Rows come oldest first: reversed before a stable sort, of two as new the later one is held first, as before.
    const byNewest = [...rows].reverse().sort((a, b) => newest(b) - newest(a))
    const held = new Set(byNewest.filter((row) => this.rings(row)).slice(0, NEEDS_ROWS))
    const agents = new Set([...held].map(({ agentId }) => agentId))
    for (const row of byNewest) {
      if (held.size >= NEEDS_ROWS) break
      if (agents.has(row.agentId)) continue
      agents.add(row.agentId)
      held.add(row)
    }
    for (const row of byNewest) {
      if (held.size >= NEEDS_ROWS) break
      held.add(row)
    }
    return held
  }

  /** Whether it became new once this dial's greeting was answered: one that rang with no such dial attached never takes a
   *  screen later (P8). */
  private newHere({ newAt }: NeedRow): boolean {
    return newAt !== undefined && this.greetedAt !== undefined && newAt >= this.greetedAt
  }

  private rings(row: NeedRow): boolean {
    return this.newHere(row) && this.told.get(row.id)?.rang !== row.newAt
  }

  private takes(row: NeedRow): boolean {
    return row.takes && this.newHere(row) && this.told.get(row.id)?.left !== row.newAt
  }

  /** Those told of and not on [list] left the dial. */
  private leave(list: ReadonlySet<string>): void {
    for (const [id, told] of this.told) if (!list.has(id)) told.left = told.rang
  }

  /** What the frame says of [row]. The rows of the last frame are the newest here, so those let go are of rows that left. */
  private tell(row: NeedRow): void {
    // One that neither rang nor opened here takes no place among those kept.
    const told = this.told.get(row.id) ?? (this.newHere(row) ? {} : undefined)
    if (!told) return
    if (this.newHere(row)) told.rang = row.newAt
    this.told.delete(row.id)
    this.told.set(row.id, told)
    for (const id of this.told.keys()) {
      if (this.told.size <= TOLD_MAX) break
      this.told.delete(id)
    }
  }
}
