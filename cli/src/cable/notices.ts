// The notice desk: an agent's lines to the dial, as cards every dial pins, up to ten waiting and plain cards an agent
// and one proceeding card, the dial showing its newest. The devices process holds them; the core knows nothing of
// notices.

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
  /** What finds its agent again after a restart (noticeKeys). A caller no list holds keeps its session's alone, which
   *  finds its agent once a list holds that session (Notices.look). */
  keys: readonly string[]
  /** The host its app is named by; '' when nothing says. */
  host: string
  /** Only for a caller no list holds: what its card carries. */
  who?: { name: string; engine: string; machine: string }
}

export interface NoticesDeps {
  connected(): boolean
  resolve(ask: NoticeAsk): NoticeCaller
  /** Whether another question of that agent is open on the dials. A dial, and its cable session, hold one question an
   *  agent: a notice asked over it would hide it and drop its close, so the notice waits until it closes. */
  held(agentId: string): boolean
  /** Whether that agent is in Clarify's turn: it was asked to ask in its own app, so a notice of it is held back. */
  clarifying(agentId: string): boolean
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
   *  fixed opening the CLI writes (noticeKind), never from what the line says. */
  count(engine: 'claude' | 'codex' | 'agent', result: NoticeResult, kind: NoticeKind): void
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
  /** A card found again under that agent's id, its own or a new one, restored or of an agent that left: its wait on the
   *  person is that agent's from now, and dials elsewhere are posted it again (services/devices.ts). [from]: the id it was
   *  filed under, when it moved to the agent that holds its session (look): what that caller did in its turn is its
   *  agent's. */
  moved(agentId: string, card: { id: string; kind: NoticeKind }, from?: string): void
  /** Told once as an agent leaves (ended), with the ids of its cards that leave the dial to wait for it: dials elsewhere
   *  let them go, as this one does (docs/plans/2026-12-17-notify-across-machines-design.md, Q8). One found again is told
   *  by moved. */
  away(ids: readonly string[]): void
}

/** The cards pending at once, every agent's. One more takes the place of the oldest card that waits for its agent, on no
 *  dial, else is refused (`limited`): no card on the dial is dropped to make room, as an open need dropped with no word is
 *  the design's anti-goal (docs/plans/2026-12-08-dial-needs-list-design.md). */
export const NOTICES_PENDING_MAX = 40
/** The waiting and plain cards an agent may hold open at once, none hiding another: one card for each need, a helping
 *  one too. One more is refused (`limited`), so the agent closes one first; none is dropped. */
export const NOTICE_OPEN_MAX = 10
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

/** A card that went. `prompted`: a waiting card's alone, and none of one an older CLI showed. `host`, `keys` and `who`
 *  as it was shown, before it moved to the agent that holds its session (look): it goes as the kind it was shown as
 *  (docs/product-measurement.md). */
export interface GoneCard {
  id: string; kind: NoticeKind; host: string; keys: readonly string[]; who?: NoticeCaller['who']; at: number; prompted?: boolean
}

type KeyedAgent = { engine: string; sessionId?: string; paneKeys?: readonly string[] }

/** The key of an agent's session, the one way a card and a list name it. */
const sessionKey = ({ engine, sessionId }: KeyedAgent): string | undefined => sessionId ? `${engine}:${sessionId}` : undefined

/** A session's key, then panes', as a card keeps them: a few short ones. */
const keysOf = (session: string | undefined, panes: readonly string[]): string[] =>
  [...session ? [session] : [], ...panes].filter((key) => key.length <= NOTICE_KEY_MAX_CHARS).slice(0, NOTICE_KEYS_MAX)

/** An agent's keys as its list entry holds them now: its session first, which names it alone, then its panes. */
export function noticeKeys(agent: KeyedAgent): string[] {
  return keysOf(sessionKey(agent), agent.paneKeys ?? [])
}

/** An agent on a list the devices hold: `session` its `<engine>:<sessionId>`. `host`: an outside list's, where its app
 *  is. */
export interface ListedAgent { agentId: string; session?: string; panes: readonly string[]; host?: string }

export function listedAgent(agentId: string, agent: KeyedAgent): ListedAgent {
  return { agentId, session: sessionKey(agent), panes: agent.paneKeys ?? [] }
}

/** Why a card went. `crowded`: it waited for its agent, and a new card took its place at the forty (notify). `ignored`:
 *  the person cleared it from a dial (needs.ignore). */
export type NoticeEnd = 'done' | 'prompted' | 'said' | 'turned' | 'replied' | 'clarified' | 'replaced' | 'tapped'
  | 'gone' | 'cleared' | 'expired' | 'crowded' | 'ignored'

/** A notice's answer and, when shown, its card: `id` the agent closes it by. A card shown rings as it comes unless the
 *  limits made it `quiet`, so its answer is no ring answered (dialUsage.ts). `same`: an open card of the caller had the
 *  same line and whole text, and is the card answered, with nothing new shown, rung or counted
 *  (docs/plans/2026-12-08-dial-needs-list-design.md). */
export interface NoticeOutcome { result: NoticeResult; card?: { id: string; kind: NoticeKind; quiet?: true }; same?: true }

/** A notice offered to the account's dials on other computers: [outcome] as notify would answer it. A new card is
 *  [pending] until one of them took it (`take`, counted then) or none did (`withdraw`, the card as if never made). Any
 *  other outcome is final as it comes, and take and withdraw only answer it again; so does a second take or withdraw. */
export interface NoticeOffer {
  outcome: NoticeOutcome
  pending: boolean
  take(): NoticeOutcome
  withdraw(result: 'no dial' | 'limited'): NoticeOutcome
}

/** Every close keeps its reason (Diego, 2026-11-30): what is logged and counted of it, in fixed words, never a line, an
 *  id or a session. */
export type NoticeReason = 'done' | 'typed' | 'voice' | 'clarify' | 'turn' | 'gone' | 'expired' | 'dropped' | 'ignored'
export const NOTICE_REASON: Readonly<Record<NoticeEnd, NoticeReason>> = {
  done: 'done', prompted: 'typed', said: 'voice', replied: 'voice', clarified: 'clarify', turned: 'turn',
  gone: 'gone', tapped: 'gone', cleared: 'gone', expired: 'expired', replaced: 'dropped', crowded: 'dropped',
  ignored: 'ignored',
}

const noCloses = (): Record<NoticeReason, number> =>
  ({ done: 0, typed: 0, voice: 0, clarify: 0, turn: 0, gone: 0, expired: 0, dropped: 0, ignored: 0 })

/** How a prompt's close says who wrote it: the person, or the dial's words; a pane's turn start does not say. */
const PROMPT_END = { person: 'prompted', dial: 'said', turn: 'turned' } as const satisfies Record<string, NoticeEnd>

/** The reasons by which the person answered a card. Clarify is none: it asks the agent back (Diego, 2026-11-30). */
const ANSWERED: ReadonlySet<NoticeReason> = new Set<NoticeReason>(['done', 'typed', 'voice', 'turn'])
export const noticeAnswered = (end: NoticeEnd): boolean => ANSWERED.has(NOTICE_REASON[end])

const CARD_ID_CHARS = 8
/** A card's id: the first characters of the uuid in its question id (`shown:<uuid>`). The desk and its file
 *  (noticeFile.ts) read it the same way. */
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
  /** Covered by a newer card of its agent, or come back as that one went: a drawer row whose question is held, never
   *  asked again, as it rang as it came. */
  silent?: true
  /** Restored, or its agent left (Ken, 2026-12-07): on no dial until its agent is listed again. A restored card no list
   *  holds (`who`) never waits. */
  unfound?: true
  /** Shown past the limits (NoticeLimits): a drawer row whose question is held, never asked, and never new, also when
   *  it is sent again (reask, attached), so a burst of cards sounds once. */
  quiet?: true
  /** Asked once, so it rang: sent again (another question of its agent closed, a dial attached), it is held, as the
   *  person was rung for it and may have answered it already. */
  asked?: true
  /** The monotonic time it became new there (NeedCard). */
  newAt?: number
  /** The id it was filed under before it moved to the agent that holds its session (look): a press or a tap begun under
   *  that id still answers it. */
  filedUnder?: string
  /** Where it was shown, when it moved since (look). */
  shownAs?: Pick<Pending, 'host' | 'keys' | 'who'>
}

/** A card as a dial that says `needs` shows it: a row of its own. `session` is its first key when that names a session of
 *  Claude Code or Codex. `newAt` is the monotonic time it last became new, when it rings and may take the screen: none
 *  while restored, or held back behind another question. `full` is its whole text when the line cut it, for
 *  what answers or quotes the card; every row and frame shows the line. */
export interface NeedCard {
  id: string; agentId: string; line: string; full?: string; kind: NoticeKind; host: string
  engine?: 'claude' | 'codex'; session?: string; who?: NoticeCaller['who']; at: number; newAt?: number
}

export const REPLY_SESSION = /^(claude|codex):./

/** A caller no list holds names no session a row answers by: nothing routes words to it, and its session's key is kept
 *  only to find its agent (look). */
const needCard = ({ id, agentId, line, full, kind, host, keys, who, at, newAt }: Pending): NeedCard => {
  const engine = who ? undefined : REPLY_SESSION.exec(keys[0] ?? '')?.[1] as NeedCard['engine']
  return { id: cardId(id), agentId, line, ...(full !== undefined && { full }), kind, host, engine, session: engine && keys[0],
    who, at, newAt }
}

/** What a press on a card answers, fixed as it begins (Diego, 2026-11-30): its words are for the session that rang, with
 *  that card's text quoted, whatever becomes of the card meanwhile. `session` is the whole key (NeedCard). [quota]: a
 *  quota stop's row (Needs.quotaPin, #5343), whose words go as they are, as nothing was asked to quote. */
export interface ReplyPin {
  id: string; agentId: string; engine: 'claude' | 'codex'; session: string; line: string; full?: string; at: number
  quota?: true
}

/** `gone`: no card to answer. `sending`: an answer to it is on its way. */
export type PinAnswer = { ok: true; pin: ReplyPin } | { ok: false; why: 'gone' | 'sending' }

/** The new card place made, and the sound it took, as the limits counted it. */
interface Made { card: Pending; sounded?: { agent: string; text: string } }

/** What an agent shows on the dial: its newest card, and how many cards it holds. */
interface Face { card: Pending; m: number }

/** Whether that card's keys name a session: its first is then `<engine>:<sessionId>` (noticeKeys). A Harness agent has no
 *  other key with a colon. */
const namesSession = ({ keys }: Pending): boolean => keys[0]?.includes(':') === true

/** Whether that card looks for its agent on that kind of list (look), by the session it names: one no list held on
 *  either, as the devices' copy of the core's agents may not hold a session the core bound moments before (#6175); one
 *  shown under an outside entry on the core's, as an outside source lists a session that moved into a Harness pane until
 *  its list is read again: a session the core's list holds is its Harness agent's. One an outside entry held before a
 *  restart looks among the outside lists alone, as a copy of the core's agents from before then may still give its
 *  session to a Harness agent that left it. */
const seeks = (card: Pending, harness: boolean): boolean => namesSession(card)
  && (harness ? card.host !== 'harness' && (card.who !== undefined || !card.restored) : card.who !== undefined && !card.unfound)

/** A change that moved no card to its agent (look): an agent's card shown is held again only as its place changes. */
const NONE: ReadonlySet<string> = new Set()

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
 *  newest card takes that place, asked under its own id, and the older ones wait behind it, held, as each rang as it came;
 *  the one shown says how many there are. One that says `needs` shows every card (Diego, 2026-11-30), each by a need of
 *  its own: new (`newAt`) or not. Every card rings, whoever is with its agent
 *  (docs/plans/2026-12-07-dial-notice-always-rings-design.md), but one the limits made quiet: they gate the sound, never
 *  the card (docs/plans/2026-12-08-dial-needs-list-design.md). */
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
  /** Each kind of list's sessions at its last look while a card looked for its agent there (seeks): read again with the
   *  same sessions, it holds none it did not, so no card is looked for in it again. Forgotten while no card looks, and as
   *  one begins to, whose session the devices' copy may hold already. */
  private readonly seen = new Map<boolean, ReadonlySet<string>>()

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

  /** Whether [agentId]'s [text] may sound now, by the cards' own limits, and is then counted: a quota stop's row
   *  (Needs.quota, #5343) shares them, so a burst of the same stop and a card beside it ring once. */
  sounds(agentId: string, text: string): boolean {
    return this.limits.take(agentId, text)
  }

  notify(ask: NoticeAsk): NoticeOutcome {
    // With no dial a notice is nobody's: it must not use up the agent's minute for when one attaches.
    if (!this.deps.connected()) return this.counted(ask, { result: 'no dial' })
    return this.counted(ask, this.place(ask).outcome)
  }

  /** notify for a computer with no dial while the account has dials on others, which its caller checked: the card is made
   *  as notify makes it, and counted once one of them took it. One none took goes as if never made: no close is told or
   *  counted, nothing is stored, and its sound is untaken, so the agent's next notice may ring. */
  offer(ask: NoticeAsk): NoticeOffer {
    const { outcome, made } = this.place(ask)
    if (!made) {
      this.counted(ask, outcome)
      return { outcome, pending: false, take: () => outcome, withdraw: () => outcome }
    }
    let settled: NoticeOutcome | undefined
    return {
      outcome,
      pending: true,
      take: () => settled ??= this.counted(ask, outcome),
      withdraw: (result) => settled ??= this.counted(ask, this.unmake(made, result)),
    }
  }

  /** Counted by the engine, the outcome and the line's kind only: the text, session and folder are the person's own. The
   *  same need rung again (`same`) is no new notice, and is not counted. */
  private counted(ask: NoticeAsk, outcome: NoticeOutcome): NoticeOutcome {
    if (!outcome.same) this.deps.count(ask.engine ?? 'agent', outcome.result, noticeKind(ask.text))
    return outcome
  }

  /** A card offered that no dial took goes as if never made (offer), and [result] is its answer. Nothing more for one
   *  gone meanwhile: its close was told then. */
  private unmake({ card, sounded }: Made, result: NoticeResult): NoticeOutcome {
    if (this.cards.get(cardId(card.id)) === card) {
      this.change(() => {
        this.cards.delete(cardId(card.id))
        this.deps.changed()
        this.deps.close(card.agentId, card.id)
      })
    }
    if (sounded) this.limits.untake(sounded.agent, sounded.text)
    return { result }
  }

  /** notify's work, its count and its dial check aside: the outcome, and the card when a new one was made. */
  private place(ask: NoticeAsk): { outcome: NoticeOutcome; made?: Made } {
    const answer = (result: NoticeResult): { outcome: NoticeOutcome } => ({ outcome: { result } })
    this.expire()
    const caller = this.deps.resolve(ask)
    // Before anything is read or taken, so that what comes after that turn rings (Diego, 2026-12-01).
    if (this.deps.clarifying(caller.agentId)) return answer('not needed')
    // Its restored cards still waiting under another id are its own from now.
    const mine = this.mine(caller)
    const line = fitBytes(roundDrawable(ask.text))
    const full = ask.full === undefined ? undefined : fitBytes(roundDrawable(ask.full), '', NOTICE_FULL_MAX_BYTES)
    const kind = noticeKind(line)
    // The same need rung again is the card already open for it: its id is answered, and nothing is shown, rung or
    // counted, so an agent that rings each need it still has at every turn end makes no second card (PO and PM,
    // 2026-12-08). Before the limits, so the card is found at them too.
    const same = mine.find((card) => card.line === line && card.full === full)
    if (same) {
      // Cards found under another id may hold a proceeding card beside its own: it keeps one, the one said again when
      // it proceeds, whose id it is answered.
      if (mine.some((card) => card.unfound || card.agentId !== caller.agentId)) {
        this.change(() => {
          this.adopt(mine, caller.agentId)
          this.fit(caller.agentId, same)
        })
      }
      return { outcome: { result: 'shown', card: { id: cardId(same.id), kind: same.kind }, same: true } }
    }
    // Refused at its agent's ten, with nothing dropped: an open need dropped with no word is the design's anti-goal, and
    // `limited` tells the agent to close one first.
    if (this.atLimit(kind, mine)) return answer('limited')
    // At the forty, it takes the place of a card no dial shows, else it is refused as at the ten.
    const crowded = this.room(kind, mine)
    if (!crowded) return answer('limited')
    // The limits gate the sound alone: a card past them is shown quiet, so a burst of cards sounds once and no need is
    // lost to it. By the whole text: two long notices whose lines are the same 120 letters are two notices.
    const text = ask.full ?? ask.text
    const sounds = this.limits.take(caller.agentId, text)
    // Drawn again while its first characters name a pending card: its agent closes it by them.
    let uuid = this.deps.uuid()
    while (this.cards.has(uuid.slice(0, CARD_ID_CHARS))) uuid = this.deps.uuid()
    const card: Pending = {
      agentId: caller.agentId, id: SHOWN_ONLY_PREFIX + uuid, line, kind, host: caller.host, who: caller.who,
      ...(full !== undefined && { full }), keys: caller.keys, at: this.deps.clock(), ...(kind === 'waiting' && { prompted: false }),
      ...(!sounds && { quiet: true as const }),
    }
    if (seeks(card, true) || seeks(card, false)) this.seen.clear()
    this.renew(card)
    this.change(() => {
      for (const out of crowded) {
        // Apart from the close's own `dropped`, which a proceeding card replaced is too: this says the forty were full.
        this.deps.log('[device] notices · full · dropped a card waiting for its agent')
        this.remove(out, 'crowded')
      }
      this.adopt(mine, caller.agentId)
      this.cards.set(cardId(card.id), card)
      this.deps.changed()
      this.fit(caller.agentId)
    })
    return {
      outcome: { result: 'shown', card: { id: cardId(card.id), kind: card.kind, ...(card.quiet && { quiet: true as const }) } },
      made: { card, ...(sounds && { sounded: { agent: caller.agentId, text } }) },
    }
  }

  /** The agent closed that card of its own, by its id, or every one by `all`: how many went. Another agent's id, or one
   *  no card has, closes nothing. */
  done(caller: Mine, id: string): number {
    const going = this.mine(caller).filter((card) => id === 'all' || cardId(card.id) === id)
    this.drop(going, 'done')
    return going.length
  }

  /** The person's own next prompt to that agent, typed or by the dial's words, never another session's message: its
   *  proceeding card said what it went on with, and the person has acted, so it goes, as before 2026-11-27. The dial's
   *  words that reached an agent outside a pane are one as they arrive: their close of its every card, waiting ones too
   *  (Diego, 2026-11-30), was undone (Ken, 2026-12-07). A Harness agent's next turn counts as one: its start cannot tell
   *  the two apart. Its waiting and plain cards stay until it closes them, as a prompt does not tell which need it met
   *  (docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md, rule 5; a plain card since
   *  docs/plans/2026-12-08-dial-needs-list-design.md), and its waiting ones keep that the person prompted: only those
   *  of the session prompted, as a card back from a restart can be taken over by a Harness agent, whose turn names none, or
   *  found by its pane, where another session runs now. A card with no key is its session's by its agent's id. [cardOut]:
   *  a card's words are on their way to that agent, and the start may be theirs: they close that card alone, so it closes
   *  none, and the person prompted all the same. */
  prompted(caller: Mine, by: keyof typeof PROMPT_END, cardOut = false): void {
    const mine = this.mine(caller)
    const heard = mine.filter(({ prompted, keys }) => prompted === false && (keys.length === 0 || keys[0] === caller.keys[0]))
    for (const card of heard) card.prompted = true
    if (heard.length > 0) this.deps.changed()
    if (!cardOut) this.drop(mine.filter(({ kind }) => kind === 'proceeding'), PROMPT_END[by])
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
   *  the next comes up, but on a dial that [clears] a row with a ✕, where it stays for that (#6459). Any other's tap keeps
   *  it. By its id, as callers with no session in one folder share an agent. Whether the card is such a caller's. */
  tapped(agentId: string, id?: string, clears = false): boolean {
    const card = id === undefined ? this.faces().get(agentId)?.card : this.found(id)
    if (!card?.who || card.agentId !== agentId) return false
    if (!clears) this.drop([card], 'tapped')
    return true
  }

  /** A press that answers that card begins: a waiting or plain card of that agent, listed, that names the session it rang
   *  from, with no answer on its way. A Harness pane's too: its words go by the core's delivery, which tells whether they
   *  reached it (#4829). One that moved to its agent is pinned under the id it was filed under too (ownedBy), and answers
   *  to its agent. */
  pin(id: string, agentId: string): PinAnswer {
    const card = this.found(id)
    if (!card || !this.ownedBy(id, agentId) || card.kind === 'proceeding') {
      return { ok: false, why: 'gone' }
    }
    const { engine, session, line, full, at } = needCard(card)
    if (!engine || !session) return { ok: false, why: 'gone' }
    if (this.claimed(id)) return { ok: false, why: 'sending' }
    return { ok: true, pin: { id, agentId: card.agentId, engine, session, line, ...(full !== undefined && { full }), at } }
  }

  /** Whether the card of that id is that agent's: its own, or filed under that id before it moved to its agent (look), as
   *  a dial's list may still name that one. */
  ownedBy(id: string, agentId: string): boolean {
    const card = this.cards.get(id)
    return card !== undefined && (card.agentId === agentId || card.filedUnder === agentId)
  }

  /** Whether an answer to that card, or to a quota stop's row (Needs.quotaPin, #5343), is on its way. */
  claimed(id: string): boolean {
    return this.claims.has(id)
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

  /** The person cleared that card from a dial (needs.ignore): it goes as a `--done` one goes, and its agent is told
   *  nothing. Whether it was there. */
  ignored(id: string): boolean {
    return this.dropOne(id, 'ignored')
  }

  /** Its agent left, by an exit or a crash, which answers none of its asks (Ken, 2026-12-07): its proceeding card goes,
   *  and its waiting and plain cards, needs still open, leave the dial and wait for it as a restored card does (look), so
   *  that the same session back, resumed or reopened, finds them, held, as they rang as they came. One it never finds goes
   *  at its 24 hours, or before, for a new card at the forty (notify). Nothing for an agent with none. */
  ended(agentId: string): void {
    const mine = this.of(agentId)
    if (mine.length === 0) return
    // One kept since it left before is off the dial already.
    const away = mine.filter((card) => card.kind !== 'proceeding' && !card.unfound)
    this.change(() => {
      for (const card of mine) {
        if (card.kind === 'proceeding') this.remove(card, 'gone')
        else card.unfound = true
      }
    })
    if (away.length > 0) this.deps.away(away.map(({ id }) => cardId(id)))
  }

  /** That caller's conversation is over in its process, which runs on: Claude Code's `/clear` or `/resume`, no exit
   *  (2026-12-07). What it asked is nobody's to answer, as after a new conversation in a Harness pane (newConversation):
   *  its cards go, those kept since it left too. */
  cleared(caller: Mine): void {
    this.drop(this.mine(caller), 'cleared')
  }

  /** Another question of that agent closed, which took the card's place on the dial or held it back: the card shown is
   *  asked, under its id, when it never was, unless one is still open. Nothing for an agent with none. One asked
   *  already, a restored or covered one, comes back held, by a drawer replace, as no question frame carries it. Each card
   *  held back and not new yet is new now. */
  reask(agentId: string): void {
    for (const card of this.of(agentId)) if (card.newAt === undefined) this.renew(card)
    if (this.send(agentId)) this.deps.redraw([agentId])
  }

  /** A dial attached: each agent's card shown is sent again, under its id, asked when it never was, else held. No
   *  redraw: the attach's greeting replaces the drawer after its carousel push, and a close still in an agent's order
   *  came with its own reask, whose redraw waits behind it. */
  attached(): void {
    this.expire()
    for (const agentId of this.faces().keys()) this.send(agentId)
  }

  /** One kind of list as it is now: the core's Harness agents (`harness`), or the outside sources'. Each card of that kind
   *  still waiting for its agent, restored or of one that left, looks for it there: by its id; else by its session, for an
   *  agent that names one; else by a pane, for one that names none, so a card never moves to another session in the same
   *  pane. Found, in a turn or not, it is that agent's, under the agent's id, among its other cards: a turn is no answer
   *  (2026-11-27). Its waiting and plain cards are all kept, past ten too, as each is a need still open, and its next is
   *  then refused until it is under ten (notify); its newest proceeding card alone is kept. Its rows are shown by one
   *  drawer replace however many were found. A card found is not looked for again. Among the core's agents, each card
   *  whose pane has a new conversation ends (newConversation), a waiting one before it shows. A card that looks for its
   *  agent by its session (seeks) moves in place to the agent that list holds it under, whenever it does: its agent's
   *  from now, its name, place and keys, in the same row, held again on every dial, as it rang. While a list's sessions
   *  are those of its last look, no card is looked for in it again (seen). With none waiting, no Harness card that names
   *  a session, and none that looks, the list is not read. */
  look(harness: boolean, listed: () => readonly ListedAgent[]): void {
    const cards = [...this.cards.values()].filter(({ host }) => (host === 'harness') === harness)
    const named = harness ? cards.filter(namesSession) : []
    const seeking = [...this.cards.values()].filter((card) => seeks(card, harness))
    if (seeking.length === 0) this.seen.delete(harness)
    if (named.length === 0 && seeking.length === 0 && !cards.some(({ unfound }) => unfound)) return
    const agents = listed()
    const cleared = named.filter((card) => newConversation(card, agents.find(({ agentId }) => agentId === card.agentId)))
    this.drop(cleared, 'cleared')
    const unfound = cards.filter((card) => card.unfound && !cleared.includes(card))
    const held = this.holders(harness, seeking, agents)
    if (unfound.length === 0 && held.length === 0) return
    const reheld = new Set<string>()
    this.change(() => {
      for (const card of unfound) {
        const agent = agents.find((other) => other.agentId === card.agentId)
          ?? agents.find(({ session, panes }) => session ? card.keys.includes(session) : panes.some((pane) => card.keys.includes(pane)))
        if (!agent) continue
        this.refound(card, agent.agentId)
        this.fit(agent.agentId)
      }
      for (const { card, agent } of held) {
        card.shownAs ??= { host: card.host, keys: card.keys, who: card.who }
        card.filedUnder = card.agentId
        card.host = harness ? 'harness' : agent.host ?? ''
        card.keys = keysOf(agent.session, agent.panes)
        delete card.who
        // Told whatever its id: the observed source lists a session under the id its card was filed under.
        this.deps.changed()
        this.refound(card, agent.agentId, card.filedUnder)
        this.fit(agent.agentId)
        reheld.add(agent.agentId)
      }
    }, reheld)
  }

  /** The cards [seeking] whose session that list holds, each with its agent there: none while its sessions are those of
   *  its last look (seen). */
  private holders(harness: boolean, seeking: readonly Pending[], agents: readonly ListedAgent[]): Array<{ card: Pending; agent: ListedAgent }> {
    if (seeking.length === 0) return []
    const sessions = new Set(agents.flatMap(({ session }) => session === undefined ? [] : [session]))
    const last = this.seen.get(harness)
    this.seen.set(harness, sessions)
    if (last?.size === sessions.size && [...sessions].every((session) => last.has(session))) return []
    return seeking.flatMap((card) => {
      const agent = agents.find(({ session }) => session === card.keys[0])
      return agent ? [{ card, agent }] : []
    })
  }

  /** The card each agent shows as a row of its drawer, with its place, newest first: a drawer replaced whole must keep
   *  them. */
  rows(machineId: string): UnreadNotification[] {
    const faces = this.faces()
    return [...this.cards.values()].reverse().flatMap((card) => {
      const face = faces.get(card.agentId)
      return face?.card === card && !this.deps.held(card.agentId)
        ? [{ agentId: card.agentId, machineId, question: true, text: placed(card.line, face.m) }]
        : []
    })
  }

  /** Every card a dial that says `needs` shows, oldest first: none that waits for its agent, or behind another question
   *  of it. */
  needCards(): NeedCard[] {
    return [...this.cards.values()].filter((card) => !card.unfound && !this.deps.held(card.agentId)).map(needCard)
  }

  /** Every card on the dials, oldest first, those behind another question of their agent too: none that waits for its
   *  agent. What dials elsewhere hold of this computer's (offer). */
  open(): NeedCard[] {
    return [...this.cards.values()].filter((card) => !card.unfound).map(needCard)
  }

  /** The card of that id, a row or not, while it is on the dials. */
  card(id: string): NeedCard | undefined {
    const card = this.found(id)
    return card && needCard(card)
  }

  /** How many cards went since the start, for each reason. */
  closes(): Readonly<Record<NoticeReason, number>> {
    return { ...this.went }
  }

  /** Whether that agent has a card still pending, asked, held back or kept since it left. */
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

  /** A caller's cards, oldest first: its own, and those still waiting for it under another id, restored or of an agent
   *  that left, found as a look would find them (a list, a done or a notify may come first): by its first key, its
   *  session's, or its pane's for one that names none (noticeKeys), so that another session in the same pane takes none. */
  private mine({ agentId, keys }: Mine): Pending[] {
    return [...this.cards.values()].filter((card) => card.agentId === agentId || (card.unfound && card.keys.includes(keys[0])))
  }

  /** The card of that id while it is on the dials: one waiting for its agent is not, and nothing answers or taps it. */
  private found(id: string): Pending | undefined {
    const card = this.cards.get(id)
    return card?.unfound ? undefined : card
  }

  /** A caller's cards, as mine() found them, are on its dial from now, under its id: those waiting for it are found. */
  private adopt(mine: readonly Pending[], agentId: string): void {
    for (const card of mine) if (card.unfound) this.refound(card, agentId)
  }

  /** That card, waiting for its agent, is found under that agent's id, its own or a new one: on the dial again, that
   *  agent's from now in its file and in its wait on the person, and told found (moved). */
  private refound(card: Pending, agentId: string, from?: string): void {
    delete card.unfound
    if (card.agentId !== agentId) {
      card.agentId = agentId
      this.deps.changed()
    }
    this.deps.moved(agentId, { id: cardId(card.id), kind: card.kind }, from)
  }

  /** That agent's cards, oldest first. */
  private of(agentId: string): Pending[] {
    return [...this.cards.values()].filter((card) => card.agentId === agentId)
  }

  /** Whether that card may be new: not one that rang before a restart, or the limits made quiet, or is behind another
   *  question of its agent, whose close makes it so (reask). */
  private renews(card: Pending): boolean {
    return !card.restored && !card.quiet && !this.deps.held(card.agentId)
  }

  /** That card is new from now, if it may be; else it is not new until it may be (reask). */
  private renew(card: Pending): void {
    card.newAt = this.renews(card) ? this.deps.now() : undefined
  }

  /** What each agent shows: its newest card, the last of its cards in their order. A card waiting for its agent is on no
   *  dial. */
  private faces(): Map<string, Face> {
    const faces = new Map<string, Face>()
    for (const card of this.cards.values()) {
      if (!card.unfound) faces.set(card.agentId, { card, m: (faces.get(card.agentId)?.m ?? 0) + 1 })
    }
    return faces
  }

  /** An agent's newest proceeding card is kept, the one that says what it goes on with now: [said] when its agent just
   *  said that one again (notify), else its last. Its waiting and plain cards are never dropped here: a new one past a
   *  limit is refused instead (notify). */
  private fit(agentId: string, said?: Pending): void {
    const proceeding = this.of(agentId).filter(({ kind }) => kind === 'proceeding')
    const kept = said?.kind === 'proceeding' ? said : proceeding.at(-1)
    for (const card of proceeding) if (card !== kept) this.remove(card, 'replaced')
  }

  /** Whether a card of that kind would pass its agent's limit: its waiting and plain cards ([mine], as notify finds them,
   *  those found by its keys too) at NOTICE_OPEN_MAX. */
  private atLimit(kind: NoticeKind, mine: readonly Pending[]): boolean {
    return kind !== 'proceeding' && mine.filter((card) => card.kind !== 'proceeding').length >= NOTICE_OPEN_MAX
  }

  /** The card a new card of that kind takes the place of: none below NOTICES_PENDING_MAX, or for a proceeding card that
   *  replaces its agent's own, which is no new card. At it, the oldest card that waits for its agent: a card of an agent
   *  that left lives 24 hours, so such cards could fill the forty and refuse every live agent's card for a day, while the
   *  person sees none of them to clear (the design's final review, 2026-12-08). Never the caller's own ([mine]), which
   *  its notify finds, nor a card on the dial. Undefined when none can go: the card is refused. */
  private room(kind: NoticeKind, mine: readonly Pending[]): Pending[] | undefined {
    if (this.cards.size < NOTICES_PENDING_MAX || (kind === 'proceeding' && mine.some((card) => card.kind === 'proceeding'))) return []
    const hidden = [...this.cards.values()].find((card) => card.unfound && !mine.includes(card))
    return hidden && [hidden]
  }

  /** Those cards go, and what their agents show is settled; nothing at all for none, as a close by an id no card has
   *  names none. */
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

  private gone(card: Pending, end: NoticeEnd): void {
    const { agentId, id, kind, at, prompted } = card
    const { host, keys, who } = card.shownAs ?? card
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

  /** A change to the cards, then each agent's card shown settled, and one drawer replace for every one held by it.
   *  [reheld]: the agents a card moved to (look), whose card shown is held again. */
  private change(run: () => void, reheld = NONE): void {
    const before = this.faces()
    run()
    const after = this.faces()
    const held = [...new Set([...before.keys(), ...after.keys()])]
      .filter((agentId) => this.settle(agentId, before.get(agentId), after.get(agentId), reheld.has(agentId)))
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
   *  forty at most. */
  private expire(): void {
    const now = this.deps.clock()
    this.drop([...this.cards.values()].filter(({ at }) => now - at >= NOTICE_MAX_AGE_MS), 'expired')
    this.schedule()
  }

  /** That agent's cards after a change: one shown before that a newer card took the dial from closes, still pending;
   *  every card not shown is silent; the card shown is sent when it is new there, or held again when its place changed,
   *  or [again], as a card moved to it in place under the same id names its app now. Whether its drawer row changed with
   *  no question frame to carry it: one held, or its last card gone or off the dial. */
  private settle(agentId: string, was: Face | undefined, now: Face | undefined, again: boolean): boolean {
    if (was && was.card !== now?.card && this.cards.get(cardId(was.card.id)) === was.card
      && this.ownedBy(cardId(was.card.id), agentId)) {
      this.deps.close(agentId, was.card.id)
    }
    for (const card of this.of(agentId)) {
      if (card === now?.card) continue
      card.silent = true
    }
    // A close frame takes only an asked question off a Harness Pro: a held card's row, or one held again after its
    // agent's turn moved on (cableSession.ts), stays there until the drawer is replaced.
    if (!now) return was !== undefined
    if (now.card !== was?.card) return this.send(agentId)
    return (now.m !== was.m || again) && this.send(agentId, true)
  }

  /** The card that agent shows, with its place, to every dial: a live one asked, once; one asked already, a restored,
   *  quiet or covered one held, as is one whose place alone changed, whose new line the drawer's replace carries with no
   *  second ring. Nothing for one waiting for its agent or covered by another question of it. Whether one was held. */
  private send(agentId: string, placeChanged = false): boolean {
    const face = this.faces().get(agentId)
    if (!face || this.deps.held(agentId)) return false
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
