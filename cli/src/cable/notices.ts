// The notice desk: an agent's lines to the dial, as cards every dial pins, up to five waiting cards an agent and one
// other, the dial showing one of them. The devices process holds them; the core knows nothing of notices.

import { truncateUtf8 } from '../lib/deviceRecentTrim.js'
import {
  NOTICE_FULL_MAX_BYTES, NOTICE_LINE_MAX_BYTES, NoticeLimits, noticeKind, type NoticeAsk, type NoticeKind, type NoticeResult,
} from '../lib/dialNotice.js'
import type { UnreadNotification } from '../lib/notificationRead.js'
import { localDay } from '../lib/notifyTier.js'
import { NOTICE_KEY, SHOWN_ONLY_PREFIX } from './cableSession.js'
import { hostDisplayName } from './hosts/hostDetect.js'
import { roundDrawable } from './roundGlyphs.js'

export interface NoticeCaller {
  agentId: string
  /** What finds its agent again after a restart (noticeKeys); none for a caller no list holds. */
  keys: readonly string[]
  /** The host its app is named by; '' when nothing says. */
  host: string
  /** Only for a caller no list holds: what its card carries. */
  who?: { name: string; engine: string; machine: string }
}

export interface NoticesDeps {
  connected(): boolean
  /** Whether a dial that says `needs` is attached: it shows each card as a row of its own, with its own ring. */
  needs(): boolean
  resolve(ask: NoticeAsk): NoticeCaller
  /** Whether another question of that agent is open on the dials. A dial, and its cable session, hold one question an
   *  agent: a notice asked over it would hide it and drop its close, so the notice waits until it closes. */
  held(agentId: string): boolean
  /** Whether that agent is in Clarify's turn: it was asked to ask in its own app, so a notice of it is held back. */
  clarifying(agentId: string): boolean
  /** Whether the person is with that agent now (services/devices.ts `present`): read once the notice is its agent's,
   *  before the limits are taken. */
  present(agentId: string): boolean
  /** A question to every dial, in its agent's order. */
  ask(agentId: string, id: string, questions: unknown): void
  close(agentId: string, id: string): void
  uuid(): string
  now(): number                    // monotonic ms
  /** Wall-clock ms: when a card was shown must still mean something to the next start. */
  clock(): number
  /** The pending set changed: its file is written again (noticeFile.ts). */
  changed(): void
  /** Each answer, by the caller's engine (`agent` when it names none), for the day's tally. Its kind is read from the
   *  fixed opening the CLI writes (noticeKind), never from what the line says. [present]: shown as a quiet card. */
  count(engine: 'claude' | 'codex' | 'agent', result: NoticeResult, kind: NoticeKind, present: boolean): void
  /** The file's cards at the start (noticeFile.ts). */
  restored: readonly StoredNotice[]
  log(line: string): void
  /** Those agents' rows changed with no question frame to carry them: the dial's drawer is replaced, after what their
   *  order already holds, as a close in it drops its agent's row. */
  redraw(agentIds: readonly string[]): void
  /** The card's question to every dial, held for its row to open, never asked. */
  hold(agentId: string, id: string, questions: unknown): void
  /** A timer: [run] in [ms], and its cancel. */
  after(ms: number, run: () => void): () => void
  /** Each card that went, once, with why, one the file kept too long among them: its wait on the person ends by it
   *  (services/devices.ts). */
  closed(agentId: string, card: GoneCard, end: NoticeEnd): void
}

export const NOTICES_PENDING_MAX = 20
/** The asks an agent may hold open at once, none hiding another; a sixth drops the oldest. */
export const NOTICE_WAITING_MAX = 5
/** A card's keys find its agent again after a restart (its session, then its panes): a few short ones, so the file
 *  stays small. */
export const NOTICE_KEYS_MAX = 4
export const NOTICE_KEY_MAX_CHARS = 160
/** A card goes at this age, live or from the file: what it asked for is a day old. */
export const NOTICE_MAX_AGE_MS = 24 * 3_600_000

/** A pending card as `dial-notices.json` keeps it; `at` is the wall-clock ms it was shown. */
export interface StoredNotice {
  agentId: string
  keys: string[]
  id: string
  line: string
  /** Its whole text, when the line cut it. None on one an older CLI showed. */
  full?: string
  host: string
  who?: NoticeCaller['who']
  at: number
  /** A waiting card's alone: whether the person prompted its agent since it was shown. None on one an older CLI showed. */
  prompted?: boolean
}

/** A card that went. `prompted`: a waiting card's alone, and none of one an older CLI showed. */
export interface GoneCard {
  id: string; kind: NoticeKind; host: string; keys: readonly string[]; who?: NoticeCaller['who']; at: number; prompted?: boolean
}

type KeyedAgent = { engine: string; sessionId?: string; paneKeys?: readonly string[] }

/** The key of an agent's session, the one way a card and a list name it. */
const sessionKey = ({ engine, sessionId }: KeyedAgent): string | undefined => sessionId ? `${engine}:${sessionId}` : undefined

/** An agent's keys as its list entry holds them now: its session first, which names it alone, then its panes. */
export function noticeKeys(agent: KeyedAgent): string[] {
  const session = sessionKey(agent)
  return [...session ? [session] : [], ...agent.paneKeys ?? []].filter((key) => key.length <= NOTICE_KEY_MAX_CHARS).slice(0, NOTICE_KEYS_MAX)
}

/** An agent on a list the devices hold: `session` its `<engine>:<sessionId>`. */
export interface ListedAgent { agentId: string; session?: string; panes: readonly string[] }

export function listedAgent(agentId: string, agent: KeyedAgent): ListedAgent {
  return { agentId, session: sessionKey(agent), panes: agent.paneKeys ?? [] }
}

/** Why a card went. */
export type NoticeEnd = 'done' | 'prompted' | 'said' | 'turned' | 'spoken' | 'replied' | 'clarified' | 'sixth' | 'full'
  | 'replaced' | 'tapped' | 'gone' | 'detached' | 'cleared' | 'expired'

/** A notice's answer and, when shown, its card: `id` the agent closes it by, `rang` when a dial rings for it now. */
export interface NoticeOutcome { result: NoticeResult; card?: { id: string; kind: NoticeKind; quiet: boolean; rang: boolean } }

/** A card asked, or made new, at its turn's end. [present]: shown as a quiet card, and counted so. */
export interface RousedCard { id: string; kind: NoticeKind; present: boolean }

/** Every close keeps its reason (Diego, 2026-11-30): what is logged and counted of it, in fixed words, never a line, an
 *  id or a session. */
export type NoticeReason = 'done' | 'typed' | 'voice' | 'clarify' | 'turn' | 'gone' | 'expired' | 'dropped'
// 'detached' is quoted: the Windows no-window scan reads an identifier key `detached` as a spawn option.
export const NOTICE_REASON: Readonly<Record<NoticeEnd, NoticeReason>> = {
  done: 'done', prompted: 'typed', said: 'voice', spoken: 'voice', replied: 'voice', clarified: 'clarify', turned: 'turn',
  gone: 'gone', 'detached': 'gone', tapped: 'gone', cleared: 'gone', expired: 'expired', sixth: 'dropped', full: 'dropped',
  replaced: 'dropped',
}

const noCloses = (): Record<NoticeReason, number> =>
  ({ done: 0, typed: 0, voice: 0, clarify: 0, turn: 0, gone: 0, expired: 0, dropped: 0 })

/** How a prompt's close says who wrote it: the person, or the dial's words; a pane's turn start does not say. */
const PROMPT_END = { person: 'prompted', dial: 'said', turn: 'turned' } as const satisfies Record<string, NoticeEnd>

/** The reasons by which the person answered a card. Clarify is none: it asks the agent back (Diego, 2026-11-30). */
const ANSWERED: ReadonlySet<NoticeReason> = new Set<NoticeReason>(['done', 'typed', 'voice', 'turn'])
export const noticeAnswered = (end: NoticeEnd): boolean => ANSWERED.has(NOTICE_REASON[end])

const CARD_ID_CHARS = 8
/** A card's id: the first characters of the uuid in its question id (`shown:<uuid>`), which a rouse keeps. The desk and
 *  its file (noticeFile.ts) read it the same way. */
export const cardId = (questionId: string): string => questionId.slice(SHOWN_ONLY_PREFIX.length, SHOWN_ONLY_PREFIX.length + CARD_ID_CHARS)

/** The line, then [place], within [max] bytes: the line cut between letters, with `…`, when they do not fit. */
const fitBytes = (line: string, place = '', max = NOTICE_LINE_MAX_BYTES): string => Buffer.byteLength(line + place) <= max
  ? line + place
  : `${truncateUtf8(line, max - Buffer.byteLength(`…${place}`))}…${place}`

/** The line a card shows: its own, with its place when its agent holds [m] cards, more than one. */
const placed = (line: string, m: number): string => m > 1 ? fitBytes(line, ` (1/${m})`) : line

/** A card's question, the same for a live card and one rebuilt from its file, which keeps only the line and host. */
const noticeQuestions = (line: string, host: string): unknown =>
  [{ key: NOTICE_KEY, q: line, options: [`In ${hostDisplayName(host)}`] }]

interface Pending {
  agentId: string
  id: string; line: string; kind: NoticeKind; host: string; who?: NoticeCaller['who']; keys: readonly string[]; at: number
  /** As its file keeps them (StoredNotice). */
  full?: string
  prompted?: boolean
  /** Back from the file: a drawer row whose question is held, never asked, for it rang before the restart. */
  restored?: true
  /** Its agent was present: a drawer row whose question is held, not asked, as the person is already there; its turn's end
   *  with the person gone asks it once and drops this (rouse). Apart from `restored`, which never rouses: it rang before
   *  the restart. */
  quiet?: true
  /** Queued behind another card of its agent, or come up as the one before it went: a drawer row whose question is held,
   *  never asked, as the person was rung for that agent already. Apart from `quiet`, so no rouse asks it. */
  silent?: true
  /** Restored, and no row until its agent is listed: a card no list holds (`who`) never waits. */
  unfound?: true
  /** Asked once, so it rang: sent again (another question of its agent closed, a dial attached), it is held, as the
   *  person was rung for it and may have answered it already. */
  asked?: true
  /** Shown while the person was with its agent, and not roused since: its own state on a dial that says `needs`, where it
   *  is new all the same and rings nothing (D1, Diego 2026-12-02). Apart from `quiet`, which a card behind another loses
   *  (settle): there no card of its agent touches it. */
  needQuiet?: true
  /** Shown as a quiet card, which it stays told as whatever becomes of `quiet`: those alone are counted as roused, so that
   *  the roused never pass the present. */
  present?: true
  /** The monotonic time it became new there (NeedCard). */
  newAt?: number
  /** Its ring was counted, as it was shown or since: one that is not takes its part of the hour as it first rings (reask). */
  rang?: true
}

/** A card as a dial that says `needs` shows it: a row of its own. `session` is its first key when that names a session of
 *  Claude Code or Codex. `newAt` is the monotonic time it last became new, when it rings and may take the screen: none
 *  while restored, or held back behind another question and not rung. `quiet`: shown while the person was with its
 *  agent and not roused since, so it rings nothing as it becomes new. `full` is its whole text when the line cut it, for
 *  what answers or quotes the card; every row and frame shows the line. */
export interface NeedCard {
  id: string; agentId: string; line: string; full?: string; kind: NoticeKind; host: string
  engine?: 'claude' | 'codex'; session?: string; who?: NoticeCaller['who']; at: number; newAt?: number; quiet?: true
}

const rousedCard = ({ id, kind, present }: Pending): RousedCard => ({ id: cardId(id), kind, present: present === true })

const REPLY_SESSION = /^(claude|codex):./

const needCard = ({ id, agentId, line, full, kind, host, keys, who, at, newAt, needQuiet }: Pending): NeedCard => {
  const engine = REPLY_SESSION.exec(keys[0] ?? '')?.[1] as NeedCard['engine']
  return { id: cardId(id), agentId, line, ...(full !== undefined && { full }), kind, host, engine, session: engine && keys[0],
    who, at, newAt, ...(needQuiet && { quiet: needQuiet }) }
}

/** What a press on a card answers, fixed as it begins (Diego, 2026-11-30): its words are for the session that rang, with
 *  that card's text quoted, whatever becomes of the card meanwhile. `session` is the whole key (NeedCard). */
export interface ReplyPin {
  id: string; agentId: string; engine: 'claude' | 'codex'; session: string; line: string; full?: string; at: number
}

/** `gone`: no card to answer. `sending`: an answer to it is on its way. */
export type PinAnswer = { ok: true; pin: ReplyPin } | { ok: false; why: 'gone' | 'sending' }

/** What an agent shows on the dial: its oldest waiting card, else its other card, and how many cards it holds. */
interface Face { card: Pending; m: number }

/** Whether that card's keys name a session: its first is then `<engine>:<sessionId>` (noticeKeys). A Harness agent has no
 *  other key with a colon. */
const namesSession = ({ keys }: Pending): boolean => keys[0]?.includes(':') === true

/** Whether that card's conversation is over in its pane: its agent's entry names a session, the card one of the same
 *  engine, and it is another, as after `/clear` or `/new`, where what the one before asked is nobody's to answer (Diego,
 *  2026-11-30). A fork, or an engine's resume under a new session id, reads the same (P12). Anything unknown keeps it. */
const newConversation = ({ keys }: Pending, entry: ListedAgent | undefined): boolean => {
  const session = entry?.session
  if (!session || keys.includes(session)) return false
  const engine = session.slice(0, session.indexOf(':') + 1)
  return keys.some((key) => key.startsWith(engine))
}

/** Who names its own cards: its agent, and the keys that find its restored ones. */
type Mine = Pick<NoticeCaller, 'agentId' | 'keys'>

/** A dial still shows one card an agent: the protocol and the firmware hold one question an agent (`held`), so its
 *  other cards wait behind the one shown, and that one's line says how many there are. One that says `needs` shows every
 *  card (Diego, 2026-11-30), each by a need of its own beside the marks that feed the others: new (`newAt`), quiet
 *  (`needQuiet`), both, or neither. */
export class Notices {
  // Every card, oldest first, by its id: a Map keeps insertion order, and it holds NOTICES_PENDING_MAX at most, so a
  // scan of it is bounded.
  private readonly cards = new Map<string, Pending>()
  /** The cards an answer is on its way for, there or gone: one send of a card at a time, from whichever dial. */
  private readonly claims = new Set<string>()
  private readonly limits: NoticeLimits
  /** The one timer, due at the oldest card's 24 hours by the wall clock; none with no card. */
  private timer?: { due: number; cancel: () => void }
  /** What went since the start, and since the person's local day began, by reason: in memory, for tests and the log. */
  private readonly went = noCloses()
  private day = { date: '', went: noCloses() }

  constructor(private readonly deps: NoticesDeps) {
    this.limits = new NoticeLimits(deps.now)
    const now = deps.clock()
    let aged = 0
    for (const { agentId, keys, id, line, full, host, who, at, prompted } of deps.restored) {
      const kind = noticeKind(line)
      const card: Pending = { agentId, id, line, kind, host, who, keys, at, restored: true, ...(!who && { unfound: true as const }),
        ...(full !== undefined && { full }), ...(kind === 'waiting' && { prompted }) }
      if (now - at >= NOTICE_MAX_AGE_MS) { aged += 1; this.gone(card, 'expired'); continue }
      this.cards.set(cardId(id), card)
    }
    if (deps.restored.length > 0) deps.log(`[device] notices · restored ${deps.restored.length - aged} · aged out ${aged}`)
    if (aged > 0) deps.changed()
    this.schedule()
  }

  notify(ask: NoticeAsk): NoticeOutcome {
    // Counted by the engine, the outcome and the line's kind only: the text, session and folder are the person's own.
    const answer = (result: NoticeResult, card?: NoticeOutcome['card']): NoticeOutcome => {
      this.deps.count(ask.engine ?? 'agent', result, noticeKind(ask.text), card?.quiet === true)
      return card ? { result, card } : { result }
    }
    // With no dial a notice is nobody's: it must not use up the agent's minute for when one attaches.
    if (!this.deps.connected()) return answer('no dial')
    this.expire()
    const caller = this.deps.resolve(ask)
    // Before anything is read or taken, so that what comes after that turn rings (Diego, 2026-12-01).
    if (this.deps.clarifying(caller.agentId)) return answer('not needed')
    // Its restored cards still waiting under another id are its own from now.
    const mine = this.mine(caller)
    // Behind a waiting card of its agent it waits, as the person was rung for that agent already: only a dial that says
    // `needs` rings for it.
    const reaches = !mine.some((card) => card.kind === 'waiting')
    // Read before the limits: a quiet card takes no part of the hour's twenty, nor does one that rings nothing, so a later
    // ask with the person away still rings.
    const present = this.deps.present(caller.agentId)
    const rang = this.deps.needs() ? !present : reaches && !present
    // By the whole text: two long notices whose lines are the same 120 letters are two notices.
    if (!this.limits.take(caller.agentId, ask.full ?? ask.text, rang)) return answer('limited')
    // Drawn again while its first characters name a pending card: its agent closes it by them.
    let uuid = this.deps.uuid()
    while (this.cards.has(uuid.slice(0, CARD_ID_CHARS))) uuid = this.deps.uuid()
    const line = fitBytes(roundDrawable(ask.text))
    const kind = noticeKind(line)
    const card: Pending = {
      agentId: caller.agentId, id: SHOWN_ONLY_PREFIX + uuid, line, kind, host: caller.host, who: caller.who,
      ...(ask.full !== undefined && { full: fitBytes(roundDrawable(ask.full), '', NOTICE_FULL_MAX_BYTES) }),
      keys: caller.keys, at: this.deps.clock(), ...(kind === 'waiting' && { prompted: false }),
      ...(reaches && present && { quiet: true as const, present: true as const }), ...(!reaches && { silent: true as const }),
      ...(present && { needQuiet: true as const }), ...(rang && { rang: true as const }),
    }
    this.renew(card)
    this.change(() => {
      for (const found of mine) {
        delete found.unfound
        if (found.agentId === caller.agentId) continue
        found.agentId = caller.agentId
        this.deps.changed()
      }
      this.cards.set(cardId(card.id), card)
      this.deps.changed()
      this.fit(caller.agentId)
      if (this.cards.size > NOTICES_PENDING_MAX) this.remove(this.cards.values().next().value!, 'full')
    })
    return answer('shown', { id: cardId(card.id), kind: card.kind, quiet: card.quiet === true, rang })
  }

  /** The agent closed that card of its own, by its id, or every one by `all`: how many went. Another agent's id, or one
   *  no card has, closes nothing. */
  done(caller: Mine, id: string): number {
    const going = this.mine(caller).filter((card) => id === 'all' || cardId(card.id) === id)
    this.drop(going, 'done')
    return going.length
  }

  /** The person's own next prompt to that agent, typed or by the dial's words, never another session's message: its other
   *  card was for the person, who has acted, so it goes, as before 2026-11-27. A Harness agent's next turn counts as one:
   *  its start cannot tell the two apart. Its waiting cards stay until it closes them
   *  (docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md, rule 5), and keep that the person prompted: only those
   *  of the session prompted, as a card back from a restart can be taken over by a Harness agent, whose turn names none, or
   *  found by its pane, where another session runs now. A card with no key is its session's by its agent's id. [cardOut]:
   *  a card's words are on their way to that agent, and the start may be theirs: they close that card alone, so it closes
   *  none, and the person prompted all the same. */
  prompted(caller: Mine, by: keyof typeof PROMPT_END, cardOut = false): void {
    const mine = this.mine(caller)
    const heard = mine.filter(({ prompted, keys }) => prompted === false && (keys.length === 0 || keys[0] === caller.keys[0]))
    for (const card of heard) card.prompted = true
    if (heard.length > 0) this.deps.changed()
    if (!cardOut) this.drop(mine.filter(({ kind }) => kind !== 'waiting'), PROMPT_END[by])
  }

  /** The person's words from the dial reached that agent: its cards of every kind go, its waiting ones too. It turns rule
   *  5 of 2026-11-27 around, by which a waiting card stayed until its agent closed it (Diego, 2026-11-30): that rule held
   *  because a turn's start cannot say who wrote it, and these words are known to be the person's own and to have
   *  arrived, so who has answered is rung no more. */
  spoken(agentId: string): void {
    this.drop(this.of(agentId).filter((card) => this.heardHere(card)), 'spoken')
  }

  /** That agent's cards, oldest first, each with its own line. */
  list(caller: Mine): Array<{ id: string; at: number; kind: NoticeKind; line: string }> {
    this.expire()
    return this.mine(caller).map(({ id, at, kind, line }) => ({ id: cardId(id), at, kind, line }))
  }

  /** The card the dial shows for that agent. */
  shown(agentId: string): { id: string; kind: NoticeKind } | undefined {
    const card = this.faces().get(agentId)?.card
    return card && { id: cardId(card.id), kind: card.kind }
  }

  /** The person tapped that agent's card: the one [id] names, on a dial that says `needs`, else the one shown. A caller
   *  no list holds has no face on the dial to ask on, and with no session its next turn is never heard: the card goes, and
   *  the next comes up. Any other's tap keeps it. By its id, as callers with no session in one folder share an agent. */
  tapped(agentId: string, id?: string): void {
    const card = id === undefined ? this.faces().get(agentId)?.card : this.cards.get(id)
    if (card?.who && card.agentId === agentId) this.drop([card], 'tapped')
  }

  /** A press that answers that card begins: a waiting or plain card of that agent, listed, that names the session it rang
   *  from, with no answer on its way, whose send tells whether the words reached it (P6). */
  pin(id: string, agentId: string): PinAnswer {
    const card = this.cards.get(id)
    if (!card || card.unfound || card.agentId !== agentId || card.kind === 'proceeding' || !this.heardHere(card)) {
      return { ok: false, why: 'gone' }
    }
    const { engine, session, line, full, at } = needCard(card)
    if (!engine || !session) return { ok: false, why: 'gone' }
    if (this.claims.has(id)) return { ok: false, why: 'sending' }
    return { ok: true, pin: { id, agentId, engine, session, line, ...(full !== undefined && { full }), at } }
  }

  /** One send answers that card, until it lets go: its release, or none while another's is on its way. By the id alone: a
   *  press whose card went meanwhile is still sent, as pinned. */
  claim(id: string): (() => void) | undefined {
    if (this.claims.has(id)) return undefined
    this.claims.add(id)
    let live = true
    return () => {
      if (live) this.claims.delete(id)
      live = false
    }
  }

  /** A voice that answered that card reached its agent: that card goes, and no other. Whether it was still there. */
  replied(id: string): boolean {
    return this.dropOne(id, 'replied')
  }

  /** Clarify on that card reached its agent: that card goes, and no other. Whether it was still there. */
  clarified(id: string): boolean {
    return this.dropOne(id, 'clarified')
  }

  /** Its agent left: its cards go. Nothing for an agent with none. */
  ended(agentId: string): void {
    this.drop(this.of(agentId), 'gone')
  }

  /** Another question of that agent closed, which took the card's place on the dial or held it back: the card shown is
   *  asked, under its id, when it never was, unless one is still open. Nothing for an agent with none. One asked
   *  already, a restored, quiet or silent one, comes back held, by a drawer replace, as no question frame carries it. Each
   *  card held back and not new yet is new now; one that has not rung, only for a dial that says `needs`, and while the
   *  hour has one left for it, unless it is quiet there, as it rings nothing. Those that first ring by it, oldest first. */
  reask(agentId: string): Array<{ id: string; kind: NoticeKind }> {
    const rung: Pending[] = []
    for (const card of this.of(agentId)) {
      if (card.newAt !== undefined || !this.renews(card)) continue
      if (!card.rang && !card.needQuiet) {
        if (!this.deps.needs() || !this.takeHour(card)) continue
        rung.push(card)
      }
      this.renew(card)
    }
    if (this.send(agentId)) this.deps.redraw([agentId])
    return rung.map(({ id, kind }) => ({ id: cardId(id), kind }))
  }

  /** A dial attached: each agent's card shown is sent again, under its id, asked when it never was, else held. No
   *  redraw: the attach's greeting replaces the drawer after its carousel push, and a close still in an agent's order
   *  came with its own reask, whose redraw waits behind it. */
  attached(): void {
    this.expire()
    for (const agentId of this.faces().keys()) this.send(agentId)
  }

  /** One kind of list as it is now: the core's Harness agents (`harness`), or the outside sources'. Each restored card of
   *  that kind still waiting looks for its agent there: by its id; else by its session, for an agent that names one; else
   *  by a pane, for one that names none, so a card never moves to another session in the same pane. Found, in a turn
   *  or not, it is that agent's, under the agent's id, among its other cards and under the same caps: a turn is no
   *  answer (2026-11-27). Its rows are shown by one drawer replace however many were found. A card found is not looked
   *  for again. Among the core's agents, each card whose pane has a new conversation ends (newConversation), a restored
   *  one before it shows. With none waiting, and no Harness card that names a session, the list is not read. */
  look(harness: boolean, listed: () => readonly ListedAgent[]): void {
    const cards = [...this.cards.values()].filter(({ host }) => (host === 'harness') === harness)
    const named = harness ? cards.filter(namesSession) : []
    if (named.length === 0 && !cards.some(({ unfound }) => unfound)) return
    const agents = listed()
    const cleared = named.filter((card) => newConversation(card, agents.find(({ agentId }) => agentId === card.agentId)))
    this.drop(cleared, 'cleared')
    const unfound = cards.filter((card) => card.unfound && !cleared.includes(card))
    if (unfound.length === 0) return
    this.change(() => {
      for (const card of unfound) {
        const agent = agents.find((other) => other.agentId === card.agentId)
          ?? agents.find(({ session, panes }) => session ? card.keys.includes(session) : panes.some((pane) => card.keys.includes(pane)))
        if (!agent) continue
        delete card.unfound
        if (agent.agentId !== card.agentId) {
          card.agentId = agent.agentId
          this.deps.changed()
        }
        this.fit(agent.agentId)
      }
    })
  }

  /** That agent's turn ended and the person is no longer with it (services/devices.ts): its card shown, when quiet, is
   *  asked once, under a new question id, while a dial is attached and the hour has one left. The card asked, by the id
   *  its agent closes it by; undefined when none was. */
  rouse(agentId: string): RousedCard | undefined {
    const card = this.faces().get(agentId)?.card
    if (!card?.quiet || !this.deps.connected() || !this.takeHour(card)) return undefined
    // A dial mutes a question under an id it holds, so the held one closes and the card rings under a new one, in the
    // same place of the order. It keeps the card's id: the agent closes it by the id it was given.
    this.deps.close(agentId, card.id)
    card.id = SHOWN_ONLY_PREFIX + cardId(card.id) + this.deps.uuid().slice(CARD_ID_CHARS)
    delete card.quiet
    delete card.needQuiet
    this.renew(card)
    this.deps.changed()
    this.send(agentId)
    return rousedCard(card)
  }

  /** The same turn's end, on a dial that says `needs`: each quiet card of that agent but the one rouse asks is new, while
   *  the hour has one left for it. Those made new, oldest first. */
  rouseNeeds(agentId: string): RousedCard[] {
    if (!this.deps.needs()) return []
    const roused: Pending[] = []
    for (const card of this.of(agentId)) {
      if (!card.needQuiet || card.quiet) continue
      if (!this.takeHour(card)) break
      delete card.needQuiet
      this.renew(card)
      roused.push(card)
    }
    return roused.map(rousedCard)
  }

  /** The last dial went. A Harness agent's next turn is told to the devices only while a dial listens
   *  (services/recaps.ts), so its cards cannot wait for it through the unplug: they go now. Another agent's next turn is
   *  heard without a dial, so its cards stay to be asked again. */
  detached(): void {
    this.drop([...this.cards.values()].filter(({ host }) => host === 'harness'), 'detached')
  }

  /** The card each agent shows as a row of its drawer, with its place, newest first: a drawer replaced whole must keep
   *  them. */
  rows(machineId: string): UnreadNotification[] {
    const faces = this.faces()
    return [...this.cards.values()].reverse().flatMap((card) => {
      const face = faces.get(card.agentId)
      return face?.card === card && !card.unfound && !this.deps.held(card.agentId)
        ? [{ agentId: card.agentId, machineId, question: true, text: placed(card.line, face.m) }]
        : []
    })
  }

  /** Every card a dial that says `needs` shows, oldest first: none that waits for its agent, or behind another question
   *  of it. */
  needCards(): NeedCard[] {
    return [...this.cards.values()].filter((card) => !card.unfound && !this.deps.held(card.agentId)).map(needCard)
  }

  /** The card of that id, a row or not. */
  card(id: string): NeedCard | undefined {
    const card = this.cards.get(id)
    return card && needCard(card)
  }

  /** Whether that agent's card shown is held quiet, or any of its cards is on a dial that says `needs`. */
  quiet(agentId: string): boolean {
    return this.faces().get(agentId)?.card.quiet === true
      || (this.deps.needs() && this.of(agentId).some(({ needQuiet }) => needQuiet))
  }

  /** How many cards went since the start, for each reason. */
  closes(): Readonly<Record<NoticeReason, number>> {
    return { ...this.went }
  }

  /** Whether that agent has a card still pending, asked or held back. */
  pending(agentId: string): boolean {
    return [...this.cards.values()].some((card) => card.agentId === agentId)
  }

  /** Every pending card as its file keeps it, oldest first. */
  stored(): StoredNotice[] {
    return [...this.cards.values()].map(({ agentId, keys, id, line, full, host, who, at, prompted }) => ({
      agentId, keys: [...keys], id, line, ...(full !== undefined && { full }), host, ...(who && { who }), at,
      ...(prompted !== undefined && { prompted }),
    }))
  }

  /** Who the caller of the card shown is, when no list holds it. */
  from(agentId: string): { name: string; engine: string; machine: string } | undefined {
    return this.faces().get(agentId)?.card.who
  }

  /** A caller's cards, oldest first: its own, and its restored ones still waiting under the id a listing source gave it
   *  before the restart, found by its keys as a look would find them (a list, a done or a notify may come first). */
  private mine({ agentId, keys }: Mine): Pending[] {
    return [...this.cards.values()].filter((card) => card.agentId === agentId
      || (card.unfound && card.keys.some((key) => keys.includes(key))))
  }

  /** That agent's cards, oldest first. */
  private of(agentId: string): Pending[] {
    return [...this.cards.values()].filter((card) => card.agentId === agentId)
  }

  /** Whether that card may be new: not one that rang before a restart, is behind another question of its agent, whose
   *  close makes it so (reask), or is quiet with no dial that says `needs`, where alone a quiet one may take the screen
   *  (D1, Diego 2026-12-02). */
  private renews(card: Pending): boolean {
    return (!card.needQuiet || this.deps.needs()) && !card.restored && !this.deps.held(card.agentId)
  }

  /** That card is new from now, if it may be; else it is not new until it may be, as one quiet and new already that is
   *  roused behind another question must ring as that one closes (reask). */
  private renew(card: Pending): void {
    card.newAt = this.renews(card) ? this.deps.now() : undefined
  }

  /** Whether that card, whose ring is not counted yet, may ring now: one of the hour's twenty. */
  private takeHour(card: Pending): boolean {
    if (!this.limits.takeHour()) return false
    card.rang = true
    return true
  }

  /** Whether an answered send tells that the words reached that card's agent: never a Harness pane's, whose send answers
   *  ok whatever came of it and whose turn's start says nothing of who wrote it. */
  private heardHere(card: Pending): boolean {
    return card.host !== 'harness'
  }

  /** What each agent shows: its oldest waiting card, else its other card. */
  private faces(): Map<string, Face> {
    const faces = new Map<string, Face>()
    for (const card of this.cards.values()) {
      const face = faces.get(card.agentId)
      if (!face) faces.set(card.agentId, { card, m: 1 })
      else {
        face.m += 1
        if (face.card.kind !== 'waiting' && card.kind === 'waiting') face.card = card
      }
    }
    return faces
  }

  /** An agent's five newest waiting cards and its newest other card are kept. */
  private fit(agentId: string): void {
    const mine = this.of(agentId)
    for (const card of mine.filter(({ kind }) => kind === 'waiting').slice(0, -NOTICE_WAITING_MAX)) this.remove(card, 'sixth')
    for (const card of mine.filter(({ kind }) => kind !== 'waiting').slice(0, -1)) this.remove(card, 'replaced')
  }

  /** Those cards go, and what their agents show is settled; nothing at all for none, as an agent's leaving or a close by
   *  an id no card has names none. */
  private drop(cards: readonly Pending[], end: NoticeEnd): void {
    if (cards.length > 0) this.change(() => { for (const card of cards) this.remove(card, end) })
  }

  /** The card of that id goes. Whether it was there. */
  private dropOne(id: string, end: NoticeEnd): boolean {
    const card = this.cards.get(id)
    if (card) this.drop([card], end)
    return card !== undefined
  }

  private remove(card: Pending, end: NoticeEnd): void {
    this.cards.delete(cardId(card.id))
    this.deps.changed()
    this.deps.close(card.agentId, card.id)
    this.count(NOTICE_REASON[end])
    this.gone(card, end)
  }

  private gone({ agentId, id, kind, host, keys, who, at, prompted }: Pending, end: NoticeEnd): void {
    this.deps.closed(agentId, { id: cardId(id), kind, host, keys, who, at, prompted }, end)
  }

  /** A close's reason, then its local day's counts, as createEngineTally (engineTally.ts) writes an event. */
  private count(reason: NoticeReason): void {
    this.went[reason] += 1
    const date = localDay(this.deps.clock())
    if (date !== this.day.date) this.day = { date, went: noCloses() }
    this.day.went[reason] += 1
    this.deps.log(`[device] notice · ${reason}`)
    const counts = Object.entries(this.day.went).map(([name, n]) => `${name} ${n}`)
    this.deps.log(`[device] notices · day ${date} · ${counts.join(' · ')}`)
  }

  /** A change to the cards, then each agent's card shown settled, and one drawer replace for every one held by it. */
  private change(run: () => void): void {
    // A card still waiting for its agent was on no dial.
    const before = new Map([...this.faces()].map(([agentId, face]) => [agentId, face.card.unfound ? undefined : face]))
    run()
    const after = this.faces()
    const held = [...new Set([...before.keys(), ...after.keys()])]
      .filter((agentId) => this.settle(agentId, before.get(agentId), after.get(agentId)))
    if (held.length > 0) this.deps.redraw(held)
    this.schedule()
  }

  /** The timer set again for the oldest card. A turn start no longer ends a card (2026-11-27), so a live card ages as a
   *  restored one does: one nobody closes goes at 24 hours. Pushed, one timer for every card, never a poll. */
  private schedule(): void {
    const due = this.cards.size > 0 ? Math.min(...[...this.cards.values()].map(({ at }) => at)) + NOTICE_MAX_AGE_MS : undefined
    if (this.timer?.due === due) return
    this.timer?.cancel()
    this.timer = undefined
    if (due === undefined) return
    // A card ahead of a clock set back waits a day at most for the next look: a delay past what a timer holds fires at
    // once, and again.
    const ms = Math.min(Math.max(0, due - this.deps.clock()), NOTICE_MAX_AGE_MS)
    this.timer = {
      due,
      cancel: this.deps.after(ms, () => {
        this.timer = undefined
        this.expire()
      }),
    }
  }

  /** Every card 24 hours old by the wall clock goes; the next comes up as after any close. At the timer, and before a
   *  notify, a list or an attach: Node's timers do not run on in a sleep, so the timer can fire a day late. A scan of the
   *  twenty at most. */
  private expire(): void {
    const now = this.deps.clock()
    this.drop([...this.cards.values()].filter(({ at }) => now - at >= NOTICE_MAX_AGE_MS), 'expired')
    this.schedule()
  }

  /** That agent's cards after a change: one shown before that another took the dial from closes, still pending; every
   *  card not shown is silent; the card shown is sent when it is new there, or held again when its place changed.
   *  Whether its drawer row changed with no question frame to carry it: one held, or its last card gone. */
  private settle(agentId: string, was: Face | undefined, now: Face | undefined): boolean {
    if (was && was.card !== now?.card && was.card.agentId === agentId && this.cards.get(cardId(was.card.id)) === was.card) {
      this.deps.close(agentId, was.card.id)
    }
    for (const card of this.of(agentId)) {
      if (card === now?.card) continue
      card.silent = true
      delete card.quiet
    }
    // A close frame takes only an asked question off a Harness Pro: a held card's row, or one held again after its
    // agent's turn moved on (cableSession.ts), stays there until the drawer is replaced.
    if (!now) return was !== undefined
    if (now.card !== was?.card) return this.send(agentId)
    return now.m !== was.m && this.send(agentId, true)
  }

  /** The card that agent shows, with its place, to every dial: a live one asked, once; one asked already, a restored,
   *  quiet or silent one held, as is one whose place alone changed, whose new line the drawer's replace carries with no
   *  second ring. Nothing for one waiting for its agent or covered by another question of it. Whether one was held. */
  private send(agentId: string, placeChanged = false): boolean {
    const face = this.faces().get(agentId)
    if (!face || face.card.unfound || this.deps.held(agentId)) return false
    const { card, m } = face
    const questions = noticeQuestions(placed(card.line, m), card.host)
    if (placeChanged || card.asked || card.restored || card.quiet || card.silent) {
      this.deps.hold(agentId, card.id, questions)
      return true
    }
    card.asked = true
    this.deps.ask(agentId, card.id, questions)
    return false
  }
}
