// The Needs you rows of a dial that says `needs`: every card, wait and pane question that waits on the person, each a row
// of its own, and the frame each dial gets of them (Diego, 2026-11-30). Beside the question frames and the drawer rows of
// the other dials, which it neither reads nor moves.

import { createHash } from 'node:crypto'
import { NOTICE_FULL_MAX_BYTES } from '../lib/dialNotice.js'
import { dialText, noticeSummary } from './dialText.js'
import { isMenuKey, type LimitMenu, MENU_LINES, type MenuOpt } from './limitMenu.js'
import type { NeedsFile } from './needsFile.js'
import type { RowKind } from './noticeFrames.js'
import { clarifies, type NoticeRules } from './noticeRules.js'
import { REPLY_SESSION, type NeedCard, type PinAnswer, type ReplyPin } from './notices.js'
import type { ReviewQuestion } from './questionInbox.js'
import { inClock, type SaidTime } from './quotaStop.js'
import type { RemoteCard, RemoteRow } from './remoteNotices.js'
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
  /** What another computer's own row is there (#5683), as its id here names no kind (rowKindOf). No frame carries it. */
  remote?: RowKind
  /** `m`: Claude Code's usage-limit menu, a row of [opts] to pick, then Send (`needs.pick`, #5326). */
  act: '' | 'v' | 'vc' | 'm'
  /** The menu's choices, on an `m` row alone. */
  opts?: readonly MenuOpt[]
  /** The id of the quota row it took the place of, as the same need: a dial that rang that row does not ring this one
   *  (#5326, one beep a need as #5494). No frame carries it. */
  replaces?: string
  /** For some dials alone (#5326): true, a dial that picks a menu's row (`needsPick: "v1"` in its hello), as the menu's
   *  row; false, one that does not, as the quota row the menu stands for on the others. None: every dial's. No frame
   *  carries it. */
  pick?: boolean
  where: string
  /** Its id on the computer it is from, where that is another. No frame carries it. */
  theirs?: string
  /** The times its text and labels say, which a dial of another computer says in its own clock (#5661). No frame carries
   *  them. */
  times?: readonly SaidTime[]
  /** The monotonic time it last became new. None: it neither rings nor takes the screen. */
  newAt?: number
  /** The wall clock its agent last asked again in this row, its next prompt or queued question: it neither rings nor changes
   *  its age, and is as new as that among the rows the dials are shown (#5826). No frame carries it. */
  again?: number
  /** Whether it may take the screen: false only for a card whose agent proceeds. A card, a wait, a pane question, a
   *  quota stop and a stopped turn take it whoever is with their agent (D1; Ken, 2026-12-15, #5489). */
  takes: boolean
  /** A card's whole text as the desk keeps it; none for a wait or a pane. Cleaned as `text` only for the cards a frame
   *  sends, as rows are made for every card on every look. The daemon's alone: no frame carries it, a dial asks for it by
   *  `needs.text` (PM, 2026-12-02). */
  full?: string
}

/** Another computer's card shown here (cable/remoteNotices.ts, #5597): [machine] is that computer's name on this one's
 *  list, never the card's; [newAt] when it rang here. */
export interface RemoteNeed { card: RemoteCard; machine: string; newAt?: number }
/** Another computer's own Needs you row shown here (#5683): [machine] and [newAt] as a RemoteNeed's. */
export interface RemoteRowNeed { row: RemoteRow; machine: string; newAt?: number }

export interface NeedsDeps {
  cards(): NeedCard[]
  /** The account's other computers' cards shown here, none behind its agent's open question. */
  remote(): RemoteNeed[]
  /** The account's other computers' own rows shown here (#5683). */
  remoteRows(): RemoteRowNeed[]
  /** Whether that card's agent is on a list now and its session has not ended: a card of a session that is gone has no
   *  row until it is listed again, when it is back as it was (#4829). Asked of cards alone. */
  listed(card: NeedCard): boolean
  /** Whether a card's words reach that agent: asked at most once a second an agent. */
  voice(agentId: string): boolean
  /** Whether Clarify's turn could be told for that agent, asked as its voice is. */
  clarify(agentId: string): boolean
  /** The name of where that agent is: [host]'s when no list says ('' for a wait's). */
  place(agentId: string, host: string): string
  engineOf(agentId: string): string
  /** Whether an answer to that row is on its way (Notices.claimed): one send a row at a time, from whichever dial, as a
   *  card's. */
  claimed(id: string): boolean
  now(): number                    // monotonic ms
  clock(): number                  // wall-clock ms: a card's age is told by it
  /** This computer's clock as its dial says a time. */
  zone(): Parameters<typeof inClock>[3]
  uuid(): string
  rules: NoticeRules
  /** The first time of each pane question or dialog and quota stop, kept across a restart of the daemon (needsFile.ts,
   *  #5735): asked as each such row is made, told as its request changes and as it closes. A card keeps its own
   *  (noticeFile.ts). A wait and a stopped turn keep none: a wait's words come from its hook's ask alone
   *  (hosts/observed.ts asked), and a stop from the core's one agent_deleted or the outside agent's exit, each told once,
   *  so after a restart one with the same words is a new one. */
  times: Pick<NeedsFile, 'knows' | 'opened' | 'moved' | 'closed'>
}

/** A quota stop's row id (#5343): `u` and 8 hex, apart from a card's, a wait's (`w`), a pane question's (`q`) and a pane
 *  dialog's (`d`). */
export const QUOTA_ROW_ID = /^u[0-9a-f]{8}$/
/** A dialog's row id (#5479): `d` and its request's 8 hex. Told apart so the dial's read answers its line, as it has no
 *  question to read. */
export const DIALOG_ROW_ID = /^d[0-9a-f]{8}$/

/** An agent stopped on its usage quota, as the devices tell it (#5343). [line]: the row's text (quotaLine), [times] those it
 *  says. [host]: where it is when no list says. [session]: `<engine>:<sessionId>`, when the stop named one: Reply needs it.
 *  [rings]: whether it may sound now (Notices.sounds), which counts it, so it is asked only for a new entry with a dial
 *  attached. */
export interface QuotaAsk { line: string; times?: readonly SaidTime[]; host: string; session?: string; rings(): boolean }

/** How far apart a Claude Code quota stop's two reports are one stop's (#5343): Harness's own hook (its turn's failure, or a
 *  Harness pane's ordinary end) and the harness-device plugin's StopFailure report run side by side at that stop, the
 *  plugin's within its 300 ms (NUDGE_ANSWER_MS), and a pane's summary follows its done within the turn's token read (2 s)
 *  and its recap. 30 s is many times that, and shorter than any turn a person could start, run and end meanwhile; a turn
 *  start parts them sooner, as it ends the row and the card's mark. */
export const QUOTA_TURN_MS = 30_000

/** Claude Code's usage-limit menu in a pane (#5326): the question as the core asked it, which a pick answers in those words,
 *  its first two rows' labels as read, the card's choices, and the reset its wait row names, when it names one. */
export interface PaneMenu { question: ReviewQuestion; labels: LimitMenu['labels']; opts: MenuOpt[]; resets?: number; times?: readonly SaidTime[] }
/** What a pick on a menu row of [agentId] does: upgrade, the card's last choice, sends nothing (#6018); stop or wait answers
 *  that question with that label. */
export type MenuPick = { key: 'upgrade'; agentId: string }
  | { key: 'stop' | 'wait'; agentId: string; requestId: string; question: ReviewQuestion; label: string }

/** Where `Switch to` or `Go back to` on an agent's row goes (#5661): [to] is the account its label names, and [mayEnd] how
 *  many background commands its line says will stop. */
export interface ChoiceGo { action: 'switch' | 'back'; to: string; mayEnd: number }
/** An agent at its account's limit, as the devices tell it (#5661). [stop]: that limit's id. [go]: none where there is
 *  nowhere to go. [words]: the line and its choices as they are now, with Claude Code's own menu when it is open in the pane.
 *  [host] and [rings]: as a QuotaAsk's. */
export interface ChoiceAsk { stop: string; go?: ChoiceGo; host: string; words(menu?: PaneMenu): { line: string; opts: MenuOpt[]; times?: readonly SaidTime[] }; rings(): boolean }
/** What a pick on that row does: goes there, or leaves the limit as it is. [menu]: the rows of Claude Code's own menu, which
 *  the button said it would answer. */
export type ChoicePick = { key: 'stop'; agentId: string; stop: string; go: ChoiceGo }
  | { key: 'wait'; agentId: string; stop: string; menu?: string[] }

/** A quota stop's row just made (Needs.quotaNew): its id, when it rang if it did, and its line, which a dial whose firmware
 *  is older than `needs` is told as its failed turn's words. */
export interface QuotaNew { id: string; newAt?: number; line: string }

/** A pane question's row id, the usage-limit menu's among them: `q` and 8 hex, apart from the other rows' ids. */
export const QUESTION_ROW_ID = /^q[0-9a-f]{8}$/
const requestHex = (requestId: string): string => createHash('sha256').update(requestId).digest('hex').slice(0, 8)
/** That id, by the question's request alone: the account's other computers, told both, know its row by it (#5683). */
export const questionRowId = (requestId: string): string => `q${requestHex(requestId)}`
/** A dialog's, by its request alone too: its words, read later, keep that row (Needs.pane). */
export const dialogRowId = (requestId: string): string => `d${requestHex(requestId)}`
/** A stopped turn's row id (#5545): `s` and 8 hex, apart from the other rows' ids. */
export const STOPPED_ROW_ID = /^s[0-9a-f]{8}$/
/** An outside agent's wait's row (Needs.waits). */
export const WAIT_ROW_ID = /^w[0-9a-f]{8}$/
/** A stopped turn's row text, and the older dials' `turn.error` words for it. */
export const STOPPED_LINE = 'Stopped mid-turn'
/** The stopped rows kept, as the devices keep failed turns (FAILED_KEPT): a row outlives its agent, so this bounds them. */
export const STOPPED_KEPT = 64

/** A turn whose engine died with no end (#5545). [where]: the name of the place it ran in, as the row shows it, since
 *  its agent is gone from every list. [rings]: whether it may sound now (Notices.sounds), which counts it, so it is asked
 *  only for a new row with a dial attached. [dropped]: the oldest row went to make room for it (STOPPED_KEPT). [agent]:
 *  the agent that stopped, by which a dial older than `needs` knows it. */
export interface StoppedAsk { engine: string; where: string; rings(): boolean; dropped(): void; agent: string }

const ROUTE_KEEP_MS = 1_000
/** Past the core's poll of the panes (1.5 s) and a start of both: what a dial's plug has told again is heard by then. */
const PANE_SETTLE_MS = 5_000

/** A card's buttons: none for one that proceeds (P3), for a caller with no session (P5), and where no route takes words
 *  (P20). A Harness pane's card has them too: its words go by the core's delivery, which tells whether they reached it
 *  (#4829). Clarify is Claude Code's and Codex's (clarifies), and only where its turn could be told: elsewhere nothing of it
 *  could be held back, and it might ring (C6). */
export function cardAct(card: NeedCard, deps: Pick<NeedsDeps, 'voice' | 'clarify' | 'rules'>): NeedRow['act'] {
  if (card.kind === 'proceeding' || card.session === undefined || !deps.voice(card.agentId)) return ''
  return deps.rules.clarify && clarifies(card.engine) && deps.clarify(card.agentId) ? 'vc' : 'v'
}

/** What each agent's source said of its route, kept ROUTE_KEEP_MS. */
type Routes = Map<string, { at: number; takes: boolean }>

/** [hidden]: the person cleared its row from a dial (needs.ignore), until its prompt is over. */
interface Asked { id: string; text: string; times?: readonly SaidTime[]; at: number; newAt?: number; again?: number; hidden?: true }
/** [prompt]: how many prompts its hook asked. The entry lives while its agent waits, through prompts with the same words
 *  too, so this tells the next prompt, which ends the mark. [came]: its [newAt] on the account's dials elsewhere, which no
 *  window here covers. */
interface Wait extends Asked { prompt: number; came?: number }
/** The mark goes with the entry: another request is another entry. [picked]: a pick of stop or wait is on its way, or came
 *  back: the pane types once, so the row takes none after it. */
/** [dialog]: it came as a dialog to answer on the computer, and its question's words have not come since. */
interface Pane extends Asked { request: string; menu?: PaneMenu; picked?: 'sending' | 'done'; replaces?: string; dialog?: true }
/** A dial's ✕ removes it rather than hiding it: nothing waits where it was asked, so the agent's next stop is a row again. */
/** [made]: when it was made (deps.now), which bounds the card of its turn it stands for (QUOTA_TURN_MS). [menu]: its agent's
 *  usage-limit menu came while it was open, and stands for it on a dial that picks, until it goes (#5326). */
interface Quota extends Asked { host: string; session?: string; made: number; menu?: true }
/** Its engine and place as told at its stop: its agent is deleted or unlisted, so no list names them later. [agent]: as
 *  StoppedAsk's. */
interface Stopped { id: string; at: number; newAt?: number; engine: string; where: string; agent: string }

/** One a limit, kept once it closed, so that the same limit told again neither rings nor is new (#5661). It has two rows: on
 *  a dial that picks, one whose id is of what its choices do ([choiceRow]), so a press on an older one does nothing; on the
 *  others its line alone, as [id]. [newAt] is the first's and [plainAt] the second's: either kind of dial may have rung for
 *  the quota row or the menu before it. [base]: the row a dial that picks may have rung for already. [picked]: the row a pick
 *  was taken on. */
interface Choice extends ChoiceAsk { id: string; base: string; at: number; made: number; newAt?: number; plainAt?: number; closed?: true; hidden?: true; picked?: string }

export class Needs {
  /** What each outside agent's hook says it waits on, its row kept through a window's tab that covers it. */
  private readonly open = new Map<string, Wait>()
  private shown = false
  /** Each agent's newest pane question: this computer's alone, as another's row is the one it posts (remoteRows). */
  private readonly panes = new Map<string, Pane>()
  /** Each agent's quota stop, by the devices' agent id. Not in [panes]: a pane question's close and its agent's next
   *  question replace that map's entry, and a quota stop stays beside them until its agent's next turn (#5343). */
  private readonly quotas = new Map<string, Quota>()
  /** Each agent's last limit with a choice (#5661). While it is open it stands for its quota row and its menu. */
  private readonly choices = new Map<string, Choice>()
  /** Each stopped turn's row, by its key: the shell its pane left, or the outside agent's id. It outlives its agent until
   *  it is opened, cleared or its place goes (#5545), so it is kept apart from the rows its agent's list ends. */
  private readonly stops = new Map<string, Stopped>()
  private readonly voices: Routes = new Map()
  private readonly clarifies: Routes = new Map()
  /** When the first dial came, of any kind. None: no dial is there. */
  private attachedAt?: number
  /** By a remote row's id here: the newAt it took from the quota row whose place it took, kept while it is held. A menu
   *  here keeps its quota row's after that row goes (pane), so a dial that rang that row never rings the menu for it. */
  private readonly took = new Map<string, number | undefined>()

  /** The rows dropped from the dials ([shownRows]), by id, each as it was asked then. */
  private readonly dropped = new Map<string, string>()

  constructor(private readonly deps: NeedsDeps) {}

  /** Every agent whose hook says it waits, with what its prompt asks, and whether they have a row now: one keeps its id
   *  until it is over, and is new when it is first shown, or was with no dial to show it to ([unheard]): the one that is
   *  plugged in later uncovers it, and it neither rings nor opens there (P8). One in [quiet], whose prompt came in Clarify's
   *  turn, is not new: one that leaves it and still waits is another prompt in its place, and is new then. A row the
   *  person cleared comes back with its agent's next prompt ([prompt], the count of its hook's), as it was: neither
   *  ringing nor opening, as any new prompt of a wait still open. */
  waits(open: ReadonlyMap<string, { text: string; prompt: number }>, shown: boolean, unheard: boolean, quiet: ReadonlySet<string>): void {
    for (const agentId of this.open.keys()) if (!open.has(agentId)) this.open.delete(agentId)
    for (const [agentId, { text, prompt }] of open) {
      const wait = this.open.get(agentId) ?? { id: `w${this.deps.uuid().slice(0, 8)}`, text, prompt, at: this.deps.clock() }
      if (wait.prompt !== prompt) {
        delete wait.hidden
        wait.again = this.deps.clock()
      }
      wait.text = text
      wait.prompt = prompt
      if (!quiet.has(agentId)) {
        wait.came ??= this.deps.now()
        if (shown || unheard) wait.newAt ??= this.deps.now()
      }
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
   *  asked, which the person may have set aside before a restart, and it must not open again (Diego, 2026-11-30). A
   *  [kind] 'dialog' is a dialog the engine waits on (#5479): [text] is its fixed line. Whether it rang, came quiet, or
   *  was held already: the devices count a dialog's ring by it. With [menu], it is Claude Code's usage-limit menu, and
   *  [text] its card's line (#5326): a row for a dial that picks alone. A menu that comes while its agent's quota row is
   *  open is that stop's need, drawn as Claude Code asks it: on a dial that picks it takes that row's place, new when that
   *  row was, rung or quiet, and names it, so a dial that rang it rings no more (one beep a need, #5494). A dial that does
   *  not pick keeps that row as it is. That need was told already: 'same'. [follows]: a queued question that follows its
   *  agent's open queued question in the same turn (#5520). It takes that entry in place ('kept'): the row's id, time and
   *  ring stay, so a dial's record of the first ring holds and nothing rings again, and a row the person cleared comes
   *  back, quiet. A menu that comes while its agent's limit has a choice open is that row's: 'same' (#5661). */
  pane(agentId: string, requestId: string, text: string, kind: 'question' | 'dialog' = 'question',
    { menu, follows = false }: { menu?: PaneMenu; follows?: boolean } = {}): 'rang' | 'quiet' | 'same' | 'kept' {
    const held = this.panes.get(agentId)
    if (held?.request === requestId) {
      // A cut question, told as a dialog, read whole now (#6154): its row says its words, under the same id, time and ring.
      // So does a form told over a draft, a dialog of its own kind once the box is empty (#6222).
      if (held.dialog) held.text = text
      if (kind === 'question') delete held.dialog
      return 'same'
    }
    if (follows && held) {
      Object.assign(held, { request: requestId, text, again: this.deps.clock() })
      delete held.hidden
      this.deps.times.moved(`q:${agentId}`, requestId)
      return 'kept'
    }
    const id = kind === 'dialog' ? dialogRowId(requestId) : questionRowId(requestId)
    const now = this.deps.now()
    const quota = menu && this.quotas.get(agentId)
    if (quota) quota.menu = true
    const chosen = menu !== undefined && this.choiceOpen(agentId)
    const newAt = chosen ? undefined : quota ? quota.newAt : this.attachedAt !== undefined && now - this.attachedAt >= PANE_SETTLE_MS ? now : undefined
    // Known after a restart by its request's id, not by its text: a dialog's line is fixed, so two dialogs of one agent
    // read the same. A Harness pane's id the core makes of the session and what the pane asks (lib/questionController.ts
    // questionRequestId, dialogRequestId). A startup dialog outside a pane (#5624) is `<agent>:<kind>:<n>`, n a count
    // of that run (hosts/dialogLook.ts seen) that starts again with the process: only the first dialog of a run keeps
    // its id across a restart, and a later one still open reads as new.
    const at = this.deps.times.opened(`q:${agentId}`, requestId, this.deps.clock())
    this.panes.set(agentId, { request: requestId, id, text, at, newAt, ...(menu && { menu, times: menu.times }), ...(quota && { replaces: quota.id }),
      ...(kind === 'dialog' && { dialog: true as const }) })
    if (quota || chosen) return 'same'
    return newAt === undefined ? 'quiet' : 'rang'
  }

  /** A pick on that menu row, or on that of an agent's limit (needs.pick): none for another row, a key it does not have, or
   *  while a pick of stop or wait is on its way or came back, so a second Send, from any dial, types nothing. Upgrade sends
   *  nothing: the row says where it is done, and stop or wait may still be picked. */
  pick(id: string, key: string): MenuPick | ChoicePick | undefined {
    for (const [agentId, choice] of this.choices) {
      const { stop, go } = choice
      if (choice.closed || choice.picked === id || this.choiceRow(agentId, choice) !== id) continue
      if (key === 'stop' ? !go : key !== 'wait') return undefined
      choice.picked = id
      const menu = this.menuOf(agentId)?.menu?.question.options
      return key === 'stop' ? { key, agentId, stop, go: go! } : { key: 'wait', agentId, stop, ...(menu && { menu: [...menu] }) }
    }
    for (const [agentId, pane] of this.panes) {
      if (pane.id !== id) continue
      // A choice the card does not offer is none: a menu of two rows has no last choice.
      if (!pane.menu || pane.picked || !isMenuKey(key) || !pane.menu.opts.some((opt) => opt.key === key)) return undefined
      if (key === 'upgrade') {
        pane.text = MENU_LINES.upgrade
        return { key, agentId }
      }
      pane.picked = 'sending'
      return { key, agentId, requestId: pane.request, question: pane.menu.question, label: pane.menu.labels[key] }
    }
    return undefined
  }

  /** What came of that row's pick: typed, the row waits for the menu's close; refused, the menu closed or changed in the
   *  pane, and the row says so. A limit's choice that was not taken may be picked again. */
  picked(id: string, sent: boolean): void {
    for (const choice of this.choices.values()) if (choice.picked === id && !sent) delete choice.picked
    for (const pane of this.panes.values()) {
      if (pane.id !== id || pane.picked !== 'sending') continue
      pane.picked = 'done'
      if (!sent) pane.text = MENU_LINES.closed
    }
  }

  /** That request closed, or with none, whatever its agent asks: the close of an older one leaves the newer one's row. */
  paneClosed(agentId: string, requestId?: string): void {
    if (requestId !== undefined && this.panes.get(agentId)?.request !== requestId) return
    if (this.panes.delete(agentId)) this.deps.times.closed(`q:${agentId}`)
  }

  /** That agent stopped on its usage quota. The same line again is the row already open: no ring, as Claude Code fires
   *  its StopFailure many times a minute for one limit (anthropics/claude-code#91419). Another line is a new entry under a
   *  new id in its place, as a new card for an agent replaces its old one. It rings only with a dial attached and within
   *  the notify limits ([rings]); past them it is shown quiet. Made while Claude Code's usage-limit menu is up in its pane,
   *  it is for a dial that does not pick alone: on one that picks, the menu's row stands for the stop (#5326). Made while its
   *  limit has a choice open, it is that row's on every dial: 'same' (#5661). */
  quota(agentId: string, ask: QuotaAsk): 'rang' | 'quiet' | 'same' {
    if (this.quotas.get(agentId)?.text === ask.line) return 'same'
    const now = this.deps.now(), chosen = this.choiceOpen(agentId)
    const newAt = !chosen && this.attachedAt !== undefined && ask.rings() ? now : undefined
    this.quotas.set(agentId, {
      id: `u${this.deps.uuid().slice(0, 8)}`, text: ask.line, at: this.deps.times.opened(`u:${agentId}`, ask.line, this.deps.clock()),
      newAt, times: ask.times, host: ask.host, made: now,
      ...(ask.session !== undefined && { session: ask.session }),
      ...(this.panes.get(agentId)?.menu && { menu: true as const }),
    })
    if (chosen) return 'same'
    return newAt === undefined ? 'quiet' : 'rang'
  }

  /** That agent's quota row, or its limit's, made within QUOTA_TURN_MS: its id, when it rang if it did, and its line. */
  quotaNew(agentId: string): QuotaNew | undefined {
    const choice = this.choices.get(agentId)
    if (choice && !choice.closed) {
      return this.deps.now() - choice.made <= QUOTA_TURN_MS ? { id: choice.id, newAt: choice.plainAt, line: choice.words().line } : undefined
    }
    const quota = this.quotas.get(agentId)
    return quota && this.deps.now() - quota.made <= QUOTA_TURN_MS ? { id: quota.id, newAt: quota.newAt, line: quota.text } : undefined
  }

  /** That agent's quota row goes, or with [id], only while it is that row: a stale close leaves a newer stop's. Whether a
   *  row went. */
  quotaClosed(agentId: string, id?: string): boolean {
    const quota = this.quotas.get(agentId)
    if (!quota || (id !== undefined && quota.id !== id)) return false
    this.quotas.delete(agentId)
    this.deps.times.closed(`u:${agentId}`)
    return true
  }

  /** That agent is at its account's limit, with what may be done (#5661): one row for the limit, in the place of its quota row
   *  and of Claude Code's menu, whichever came first. It rings once a limit, also across a restart of the daemon, and where
   *  one of those two rang for it already, it doesn't: a limit told before is 'same'. What it says may change while it is
   *  open. */
  choice(agentId: string, ask: ChoiceAsk): 'rang' | 'quiet' | 'same' {
    const held = this.choices.get(agentId), key = `c:${agentId}`
    if (held?.stop === ask.stop) {
      if (held.closed) held.newAt = held.plainAt = undefined
      Object.assign(held, ask, { go: ask.go, closed: undefined, picked: undefined })
      return 'same'
    }
    // The rows of the limit before, still open, are none of this one's.
    const before = held !== undefined && !held.closed
    const quota = before ? undefined : this.quotas.get(agentId), menu = before ? undefined : this.menuOf(agentId)
    const told = this.deps.times.knows(key, ask.stop)
    const now = !told && !(quota && (menu || !this.menuOf(agentId))) && this.attachedAt !== undefined && ask.rings() ? this.deps.now() : undefined
    const first = menu ?? quota, id = quota?.id ?? `u${this.deps.uuid().slice(0, 8)}`
    this.choices.set(agentId, {
      ...ask, id, base: first?.id ?? id, made: this.deps.now(), at: this.deps.times.opened(key, ask.stop, this.deps.clock()),
      newAt: told ? undefined : first ? first.newAt : now, plainAt: told ? undefined : quota ? quota.newAt : now,
    })
    return now !== undefined ? 'rang' : first || told ? 'same' : 'quiet'
  }

  /** That agent's limit asks nothing now, or with [stop], only while it is that limit: it was answered or is over, and its
   *  quota row and its menu with it. With no [stop] the agent is gone, and its last limit with it. */
  choiceClosed(agentId: string, stop?: string): void {
    const choice = this.choices.get(agentId)
    if (!choice || stop !== undefined && choice.stop !== stop) return
    this.settled(agentId)
    choice.closed = true
    if (stop !== undefined) return
    this.choices.delete(agentId)
    this.deps.times.closed(`c:${agentId}`)
  }

  private choiceOpen(agentId: string): boolean {
    const choice = this.choices.get(agentId)
    return choice !== undefined && !choice.closed
  }

  private menuOf(agentId: string): Pane | undefined {
    const pane = this.panes.get(agentId)
    return pane?.menu && pane
  }

  private choiceRow(agentId: string, { stop, go }: Choice): string {
    return questionRowId([stop, go?.action, go?.to, go?.mayEnd, this.menuOf(agentId)?.request].join(' '))
  }

  /** Neither its quota row nor its menu's comes back for this limit. */
  private settled(agentId: string): void {
    this.quotaClosed(agentId)
    const menu = this.menuOf(agentId)
    if (menu) menu.hidden = true
  }

  /** A turn stopped with no end at [key]. While that key's row is open it is the same stop: no second ring. It rings only
   *  with a dial attached and within the notify limits ([rings]); past them it is shown quiet. The oldest goes past
   *  STOPPED_KEPT. */
  stopped(key: string, ask: StoppedAsk): 'rang' | 'quiet' | 'same' {
    if (this.stops.has(key)) return 'same'
    const newAt = this.attachedAt !== undefined && ask.rings() ? this.deps.now() : undefined
    this.stops.set(key, {
      id: `s${this.deps.uuid().slice(0, 8)}`, at: this.deps.clock(), newAt, engine: ask.engine,
      where: dialText(ask.where, WHERE_MAX), agent: ask.agent,
    })
    for (const old of this.stops.keys()) {
      if (this.stops.size <= STOPPED_KEPT) break
      this.stops.delete(old)
      ask.dropped()
    }
    return newAt === undefined ? 'quiet' : 'rang'
  }

  /** That key's stopped row goes, or with [id], only while it is that row. Whether a row went. */
  stoppedClosed(key: string, id?: string): boolean {
    const stop = this.stops.get(key)
    if (!stop || (id !== undefined && stop.id !== id)) return false
    return this.stops.delete(key)
  }

  /** The key of the stopped row [id], if it is one. */
  stoppedKey(id: string): string | undefined {
    for (const [key, stop] of this.stops) if (stop.id === id) return key
    return undefined
  }

  /** The key of the open stopped row its stopped agent [agentId] is told by: the shell a pane's engine left, or the
   *  outside agent itself. */
  stoppedOf(agentId: string): string | undefined {
    for (const [key, stop] of this.stops) if (stop.agent === agentId) return key
    return undefined
  }

  /** The keys of every stopped row, oldest first. */
  stoppedKeys(): string[] {
    return [...this.stops.keys()]
  }

  /** What a press on that quota row answers, fixed as it begins, as a card's (Notices.pin): gone for another row, or one
   *  whose stop named no session, and sending while an answer to it is on its way, so a second press is told so before
   *  its words are taken down. */
  quotaPin(id: string, agentId: string): PinAnswer {
    const quota = this.quotas.get(agentId)
    const engine = quota?.id === id && quota.session !== undefined
      ? REPLY_SESSION.exec(quota.session)?.[1] as ReplyPin['engine'] | undefined : undefined
    if (!quota?.session || !engine) return { ok: false, why: 'gone' }
    if (this.deps.claimed(id)) return { ok: false, why: 'sending' }
    return { ok: true, pin: { id, agentId, engine, session: quota.session, line: quota.text, at: quota.at, quota: true } }
  }

  /** The person cleared that wait's or pane question's row from a dial: it is hidden from every dial until its prompt
   *  is over, and its prompt stays live where it is asked. Looked for among [kind]'s alone, the kind of the row the dial
   *  was sent. Whether it was hidden now: not when no such entry is open or it is hidden already, so once only. */
  ignore(id: string, kind: 'wait' | 'pane'): boolean {
    // A quota row goes for good: nothing is left open where it was asked, and the agent's next stop is a row again.
    if (kind === 'pane') {
      for (const [agentId, choice] of this.choices) {
        if (choice.closed || choice.id !== id && this.choiceRow(agentId, choice) !== id) continue
        if (choice.hidden) return false
        this.settled(agentId)
        return choice.hidden = true
      }
      for (const [agentId, quota] of this.quotas) if (quota.id === id) return this.quotaClosed(agentId)
    }
    for (const entry of (kind === 'wait' ? this.open : this.panes).values()) {
      if (entry.id !== id || entry.hidden) continue
      entry.hidden = true
      return true
    }
    return false
  }

  /** Every row, oldest first. [elsewhere]: as the account's dials on other computers are told this computer's own (#5683):
   *  each wait, though a window's tab covers it here. */
  rows(elsewhere = false): NeedRow[] {
    const { deps } = this
    const now = deps.now()
    for (const routes of [this.voices, this.clarifies]) {
      for (const [agentId, { at }] of routes) if (now - at >= ROUTE_KEEP_MS) routes.delete(agentId)
    }
    const cards = deps.cards().filter((card) => deps.listed(card)).map((card) => this.cardRow(card))
    const remote = deps.remote().map((need) => remoteRow(need))
    return [...cards, ...remote, ...this.remoteRows(), ...this.waitRows(elsewhere), ...this.paneRows()].sort((a, b) => a.at - b.at)
  }

  /** The rows this computer's dials are shown, oldest first: the NEEDS_SHOWN newest (Diego, 2026-12-21, #5826). One past
   *  them is dropped from the dials alone, and stays dropped as others go, until it is new again or asks again in its place:
   *  its agent still waits, its card is still open, and the account's other computers are still told it ([rows]). What was
   *  dropped is not kept across a restart: an old row may come back then, quiet, where there is room. A need that is one row to a dial
   *  that picks and another to one that does not (NeedRow.pick) counts once, as each dial is shown one of the two. */
  shownRows(): NeedRow[] {
    const now = this.deps.now(), clock = this.deps.clock()
    const said = ({ newAt, again, text }: NeedRow): string => `${newAt} ${again} ${text}`
    const rows = this.rows().filter((row) => this.dropped.get(row.id) !== said(row))
    const byNewest = [...rows].reverse().sort((a, b) => newest(b, now, clock) - newest(a, now, clock))
    const shown = new Set([true, false].flatMap((picks) =>
      byNewest.filter(({ pick }) => pick === undefined || pick === picks).slice(0, NEEDS_SHOWN)))
    for (const row of rows) {
      this.dropped.delete(row.id)
      if (!shown.has(row)) this.dropped.set(row.id, said(row))
    }
    for (const id of this.dropped.keys()) {
      if (this.dropped.size <= DROPPED_MAX) break
      this.dropped.delete(id)
    }
    return rows.filter((row) => shown.has(row))
  }

  /** Another computer's own rows (#5683), each the row it is there, with the buttons it has there: only where it is
   *  names that computer. Its line is drawn as that computer holds it, already as a dial keeps it. A window's tab here
   *  covers a wait of its as one of this computer's. */
  private remoteRows(): NeedRow[] {
    const needs = this.deps.remoteRows()
    const held = new Map(needs.map((need) => [need.row.row, need]))
    for (const id of this.took.keys()) if (!held.has(id)) this.took.delete(id)
    return needs.filter(({ row }) => this.shown || row.kind !== 'wait').map(({ row, machine, newAt }): NeedRow => {
      // The row it took the place of is named until it goes, and held only until then (remoteNotices.ts).
      const replaced = row.replaces === undefined ? undefined : held.get(row.replaces)
      if (replaced) this.took.set(row.row, replaced.newAt)
      const here = (text: string): string => row.times ? inClock(text, row.times, this.deps.clock(), this.deps.zone()) : text
      return {
        id: row.row, theirs: row.id, agentId: row.agentId, engine: row.agent.engine ?? '', text: here(row.line), at: row.at,
        kind: row.kind === 'wait' ? 'wait' : 'pane', remote: row.kind, act: row.act,
        ...(row.opts && { opts: row.opts.map(({ key, label }) => ({ key, label: here(label) })) }),
        ...(row.pick !== undefined && { pick: row.pick }), ...(row.replaces !== undefined && { replaces: row.replaces }),
        where: dialText(row.where ? `${row.where} · ${machine}` : machine, WHERE_MAX),
        newAt: this.took.has(row.row) ? this.took.get(row.row) : newAt, takes: true,
      }
    })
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
      ...(card.full !== undefined && { full: card.full }),
    }
  }

  private waitRows(elsewhere: boolean): NeedRow[] {
    if (!this.shown && !elsewhere) return []
    return [...this.open].filter(([, { hidden }]) => !hidden).map(([agentId, wait]) =>
      this.prompt('wait', agentId, '', { ...wait, text: roundDrawable(wait.text), newAt: elsewhere ? wait.came : wait.newAt }))
  }

  private paneRows(): NeedRow[] {
    const panes = [...this.panes].filter(([agentId, { hidden, menu }]) => !hidden && !(menu && this.choiceOpen(agentId))).map(([agentId, pane]) => {
      const row = this.prompt('pane', agentId, 'harness', pane, pane.menu ? 'm' : '')
      return pane.menu
        ? { ...row, opts: pane.menu.opts, pick: true, ...(pane.replaces !== undefined && { replaces: pane.replaces }) } : row
    })
    // A quota row has Reply where a card's words reach its agent, by the same route (#5343): never Clarify, as nothing
    // was asked.
    const quotas = [...this.quotas].filter(([agentId]) => !this.choiceOpen(agentId)).map(([agentId, quota]) => {
      const row = this.prompt('pane', agentId, quota.host, quota,
        quota.session !== undefined && this.takes(this.voices, agentId, (id) => this.deps.voice(id)) ? 'v' : '')
      return quota.menu ? { ...row, pick: false } : row
    })
    // A stopped row is answered where it ran, by opening it (#5545): no button.
    const stops = [...this.stops].map(([key, { id, at, newAt, engine, where }]): NeedRow => ({
      id, agentId: key, engine, text: STOPPED_LINE, at, kind: 'pane', act: '', where, newAt, takes: true,
    }))
    const choices = [...this.choices].filter(([, { closed, hidden }]) => !closed && !hidden).flatMap(([agentId, choice]): NeedRow[] => {
      const { line: text, opts, times } = choice.words(this.menuOf(agentId)?.menu), { at, host } = choice
      return [
        { ...this.prompt('pane', agentId, host, { id: choice.id, text, times, at, newAt: choice.plainAt }), pick: false },
        { ...this.prompt('pane', agentId, host, { id: this.choiceRow(agentId, choice), text, times, at, newAt: choice.newAt }, 'm'),
          opts, pick: true, replaces: choice.base },
      ]
    })
    return [...panes, ...quotas, ...choices, ...stops]
  }

  /** A row with no button but a quota row's and the usage-limit menu's: it is answered where it is asked (P19). */
  private prompt(kind: 'wait' | 'pane', agentId: string, host: string, { id, text, times, at, newAt, again }: Asked, act: NeedRow['act'] = ''): NeedRow {
    return {
      id, agentId, engine: this.deps.engineOf(agentId), text: noticeSummary(text), at, kind, act,
      where: this.where(agentId, host), newAt, takes: true, ...(times?.length && { times }), ...(again !== undefined && { again }),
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

/** Another computer's card: Reply alone, whose words its own computer sends (Clarify needs the agent's own app, there),
 *  and none for one that proceeds. Where it is names its agent and that computer. */
function remoteRow({ card, machine, newAt }: RemoteNeed): NeedRow {
  const proceeds = card.kind === 'proceeding'
  return {
    id: card.row, agentId: card.agentId, engine: card.agent.engine ?? '', text: noticeSummary(card.line), at: card.at,
    kind: 'card', act: proceeds ? '' : 'v', where: proceeds ? '' : dialText(`${card.agent.name} · ${machine}`, WHERE_MAX), newAt,
    takes: !proceeds, ...(card.full !== undefined && { full: card.full }),
  }
}

// What the dial keeps of a row (firmware ht_need_t), in bytes: it drops a row whole over one field that does not fit.
const ID_MAX = 15
const AGENT_MAX = 47
const ENGINE_MAX = 11
export const WHERE_MAX = 23
/** The rows a frame holds within its bytes, and all that a dial that does not say `needsRows` keeps. */
const NEEDS_ROWS = 8
/** The rows the dials are shown at most, and those a dial that says `needsRows` keeps (#5826). */
const NEEDS_SHOWN = 20
/** The dropped rows remembered: more than the cards and rows this computer and one other hold. */
const DROPPED_MAX = 256
const DAY_S = 86_400
/** The oldest age told to a dial that says `needsAge` (#5735): 99 days, seven digits, which keep eight rows within the
 *  frame's bytes as a day's five did. */
const AGE_MAX_S = 99 * DAY_S
/** The rows a dial is remembered to have been told of, those that left among them. */
const TOLD_MAX = 64

/** An id the dial keeps whole. A cut one would name another row; a control letter is written six bytes wide, and half an
 *  emoji as '?', an id nothing has. */
const keeps = (id: string, max: number): boolean =>
  id !== '' && Buffer.byteLength(id) <= max && !/[\u0000-\u001f\ud800-\udfff]/u.test(id)

/** When a row last became new or asked again, by the wall clock: one made new just now is as of now, however old. */
const newest = ({ at, newAt, again = at }: NeedRow, now: number, clock: number): number =>
  Math.max(at, again, newAt === undefined ? at : clock - (now - newAt))

export type NeedsList = { t: 'needs'; total: number; items: object[] }
/** A list as its frames: whole in one while NEEDS_ROWS hold it, as every dial reads it; else NEEDS_ROWS at a time, each
 *  with the list's number and its first row's place, and `more` on all but the last (#5826). The dial takes the list as
 *  the last lands. */
export function needsFrames(frame: NeedsList, list: number): Array<NeedsList & { list?: number; offset?: number; more?: true }> {
  const { items } = frame
  if (items.length <= NEEDS_ROWS) return [frame]
  return Array.from({ length: Math.ceil(items.length / NEEDS_ROWS) }, (_, n) => n * NEEDS_ROWS).map((offset) => ({
    ...frame, list, offset, ...(offset + NEEDS_ROWS < items.length && { more: true as const }), items: items.slice(offset, offset + NEEDS_ROWS),
  }))
}

/** An agent's name and where it runs, as the Pro's header holds them beside Dismiss and the count of its rows, about
 *  HEADER_CHARS letters: the agent's is cut first, down to a few, as the name is what says which computer it is on. */
const HEADER_CHARS = 23, HEADER_NAME_LEAST = 6, HEADER_MAX_BYTES = 39
function nameOn(name: string, machine: string): string {
  if (!name || !machine) return name
  const letters = [...name], room = Math.max(HEADER_NAME_LEAST, HEADER_CHARS - [...machine].length - ' · '.length)
  const agent = letters.length <= room ? name : `${letters.slice(0, room - 1).join('').trimEnd()}…`
  return dialText(`${agent} · ${machine}`, HEADER_MAX_BYTES)
}

/** One dial's rows: what it was told of them decides what its next frame rings and opens. One a session. */
export class NeedsDial {
  private greetedAt?: number
  /** What the last frame held, but for its ages and its rings. */
  private last?: string
  /** The texts of the last frame's cards, by id: a dial asks only for a card it was shown. */
  private texts = new Map<string, string>()
  /** The kinds of the last frame's rows, by id: a dial clears only a row it was shown. */
  private kinds = new Map<string, NeedRow['kind']>()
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
    this.kinds = new Map()
    this.leave(new Set())
  }

  /** The answer to `needs.text`: a card of the last frame sent, its whole text else its line. */
  text(id: string): string | undefined {
    return this.texts.get(id)
  }

  /** That row became new at [newAt] standing for a card this dial rang already (#5343): it is told as rung, so no frame
   *  rings it again, and may still take the screen. */
  rang(id: string, newAt: number): void {
    this.told.delete(id)
    this.told.set(id, { rang: newAt })
    this.trim()
  }

  /** That row became new at [newAt] for a request this dial rang before the devices restarted (dial-rang.json, #6157): it
   *  is told as rung and as left, as a row the dial forgot as it went, so it neither rings nor takes the screen. */
  rangBefore(id: string, newAt: number): void {
    this.told.delete(id)
    this.told.set(id, { rang: newAt, left: newAt })
    this.trim()
  }

  /** The kind of a row of the last frame sent, for `needs.ignore`. */
  kind(id: string): NeedRow['kind'] | undefined {
    return this.kinds.get(id)
  }

  /** The whole list as this dial shows it, those it holds (`hold`), newest first: the bell opens the first
   *  (Diego, 2026-12-03); nothing when only ages changed, unless [always]. [rows] come oldest first, as `rows()` gives
   *  them. A row just made new counts as of now, or it would leave again with the frame after its ring. The fields'
   *  bounds keep NEEDS_ROWS rows within the 7,936 bytes a frame has for them, so none is left out for its bytes. [who] answers
   *  names as the dial keeps them. [picks]: the dial picks a usage-limit menu's row (#5326): it is shown the rows for such
   *  a dial, and one that does not those for it (NeedRow.pick). [ages]: the dial draws an age past a day (`needsAge`,
   *  #5735): it is told each row's own, up to AGE_MAX_S, and one that does not a day at most, as before. [rows20]: the dial
   *  keeps NEEDS_SHOWN rows (`needsRows`, #5826); `total` is the rows it is sent, which is all a swipe there reaches. */
  frame(rows: readonly NeedRow[], who: (id: string) => { name: string; machine: string }, now: number, clock: number,
    always = false, picks = false, ages = false, rows20 = false): NeedsList | undefined {
    const kept = rows.filter(({ id, agentId, text, pick }) =>
      (pick === undefined || pick === picks) && keeps(id, ID_MAX) && keeps(agentId, AGENT_MAX) && text)
    // A row that took another's place as the same need (a usage-limit menu, a quota row's, #5326) was told as that one
    // was: rung there, it rings no more here.
    for (const { id, replaces } of kept) {
      const was = replaces === undefined || this.told.has(id) ? undefined : this.told.get(replaces)
      if (was) this.told.set(id, { rang: was.rang })
    }
    const held = this.hold(kept, (row) => newest(row, now, clock), rows20 ? NEEDS_SHOWN : NEEDS_ROWS)
    const shown = kept.filter((row) => held.has(row)).reverse()
    const items = shown.map((row) => {
      const { name, machine } = who(row.agentId)
      return {
        // The Pro draws where a row is only on one with no button.
        id: row.id, agentId: row.agentId, name: row.remote && row.opts ? nameOn(name, machine) : name, machine, engine: dialText(row.engine, ENGINE_MAX), text: row.text,
        ageS: Math.min(ages ? AGE_MAX_S : DAY_S, Math.max(0, Math.floor((clock - row.at) / 1000))), kind: row.kind, act: row.act,
        ...(row.opts && { opts: row.opts }),
        where: row.where, ...(this.rings(row) && { ring: true }), ...(this.takes(row) && { take: true }),
      }
    })
    const total = items.length
    const list = JSON.stringify([total, items.map(({ ageS: _age, ring: _ring, ...rest }) => rest)])
    if (!always && list === this.last && !shown.some((row) => this.rings(row))) return undefined
    this.last = list
    this.texts = new Map(shown.filter(({ kind }) => kind === 'card')
      .map((row) => [row.id, row.full === undefined ? row.text : dialText(row.full, NOTICE_FULL_MAX_BYTES)]))
    this.kinds = new Map(shown.map(({ id, kind }) => [id, kind]))
    this.leave(new Set(shown.map(({ id }) => id)))
    for (const row of shown) this.tell(row)
    return { t: 'needs', total, items }
  }

  /** The [most] rows a dial holds: those that ring, then each agent's newest, then the newest left. One agent's ten
   *  cards would otherwise hide another agent's only one (#4830). */
  private hold(rows: readonly NeedRow[], newest: (row: NeedRow) => number, most: number): Set<NeedRow> {
    // Rows come oldest first: reversed before a stable sort, of two as new the later one is held first, as before.
    const byNewest = [...rows].reverse().sort((a, b) => newest(b) - newest(a))
    const held = new Set(byNewest.filter((row) => this.rings(row)).slice(0, most))
    const agents = new Set([...held].map(({ agentId }) => agentId))
    for (const row of byNewest) {
      if (held.size >= most) break
      if (agents.has(row.agentId)) continue
      agents.add(row.agentId)
      held.add(row)
    }
    for (const row of byNewest) {
      if (held.size >= most) break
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
    // An agent's limit is another row as its choices change (#5661), each in the place of the same first one.
    if (row.replaces !== undefined && told.rang !== undefined) this.told.set(row.replaces, { ...this.told.get(row.replaces), rang: told.rang })
    this.told.delete(row.id)
    this.told.set(row.id, told)
    this.trim()
  }

  /** The oldest told of go past TOLD_MAX. */
  private trim(): void {
    for (const id of this.told.keys()) {
      if (this.told.size <= TOLD_MAX) break
      this.told.delete(id)
    }
  }
}
