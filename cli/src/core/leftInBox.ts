/**
 * The words Harness typed into an agent's box without their Enter, or whose Enter was never seen taken (#5716), or a teammate's
 * that a Stop put back there (#6050): kept here, one entry per agent, so they are finished or let go, never joined with the next
 * message. The words are in memory only; the agent's row says that some may be there (`wordsInBox`, #6058), so a daemon restarted
 * since has the next message wait too, for a box it reads empty: whose words it holds nobody can tell by then. Only for an engine
 * whose policy says so: its own code reads what the box holds. Every look that may press a key runs under the pane's write lock, its
 * caller's, and the only key ever pressed is Enter, on a box read to hold exactly those words: a person's draft is never cleared or
 * sent.
 */
import type { RegisteredSession, WordsInBox } from '../lib/registry.js'
import { errorKind, sid } from '../lib/log.js'
import type { ScreenReader } from '../lib/screenReader.js'
import { passingHold, type MessageHold } from '../lib/messageHolds.js'
import type { ScreenReading } from '../engines/facets/screen.js'
import type { SubmissionReading } from '../engines/facets/submission.js'
import { BOX_NOT_EMPTY, fingerprint, LEFT_IN_BOX, LEFT_PART, LEFT_UNKNOWN, LEFT_UNREAD, LEFT_UNSURE, PANE_WAIT_MAX_MS, type LeftEnd } from '../lib/sessionInput.js'
import type { SubmissionReader } from '../lib/submissionReader.js'
import { submitContent } from '../lib/submitTiming.js'
import { sameProcessIdentity } from '../lib/terminalRuntime.js'
import { TERMINAL_LEASE_REFUSED, terminalActionNotStarted, type ProcessIdentity, type TerminalActionResult } from '../lib/terminalTypes.js'
import type { TerminalControl } from './terminals/control.js'
import { launchBound } from './engines/sessionBinding.js'

/** How long after words were typed an empty box may mean that the engine has not drawn them yet: as `/clear` ran (#5757), before
 *  a restart, or as another's turn began ([LeftInBox.glance]). */
const DRAWN_WITHIN_MS = 4_000

/** How long words that Harness cannot send hold up the next message: a day on they are more likely gone than there, and every
 *  message to the agent waits for them (#6058). */
export const MARK_MAX_MS = 24 * 60 * 60 * 1000

/** The oldest look at a box that the Enter of words already in it goes on ([LeftInBox.enterSame]). */
const LOOK_FRESH_MS = 1_000

interface Left {
  /** Null: typed before this daemon started, known by the row's mark alone, so never told from a person's, and sent only when a message asked for reads
   *  the same ([enterSame]). */
  text: string | null
  typedAt: number
  /** The box was read with something in it since. */
  drawn?: boolean
  /** The record it was typed under: another process has another box. */
  session: RegisteredSession
  /** The person stopped the agent since: its Enter is never pressed, and what comes next waits for the box to let it go. */
  stopped: boolean
  /** Part of a message, its pictures' (#6162): never sent either, the person told so; what comes next waits until the box is empty. */
  partial?: boolean
  /** Harness pressed its Enter, never seen taken ([LeftInBox.keep]): only then can a sign from elsewhere say it left the box. */
  entered: boolean
  /** Nobody waits for it any more: given up after its Enter ([LeftInBox.keep]). Not so of words put [back]: the same text sent
   *  again is another message. */
  givenUp: boolean
  /** A turn began with these words: they left the box, which only matters while it cannot be read ([LeftInBox.unread]). */
  taken?: boolean
  /** A teammate's words that a Stop left there ([LeftInBox.back]). */
  back: boolean
  /** Since when every look has failed to read the box. */
  unreadSince?: number
  /** What the last look said, so that a wait is logged once and not each second. */
  said?: string
}

export interface LeftInBoxDeps {
  readScreen: ScreenReader
  submission: SubmissionReader
  resolve: (id: string) => RegisteredSession | undefined
  terminal: Pick<TerminalControl, 'captureTerminal' | 'captureSized' | 'keyTerminalAction'>
  /** Marks the agent's row, or with null takes its mark away (lib/registry.ts `setWordsInBox`). Never throws. */
  mark: (agentId: string, mark: WordsInBox | null) => void
}

/** Whether both rows' engine is one process, or neither has one yet. */
const sameProcess = ({ processIdentity: a }: RegisteredSession, { processIdentity: b }: RegisteredSession): boolean => (!a && !b) || sameProcessIdentity(a, b)

/** The agents whose last Stop is kept: many more than have a message being typed at once. */
export const MAX_STOPS = 500
/** How often, and how many times, the box is looked at to see that [LeftInBox.enterSame]'s Enter took its words. */
const TAKEN_LOOK_MS = 100
const TAKEN_LOOKS = 20

/** Whether the box [reading] was taken of may hold the message it was read against, whole or in part: in a hint only beside a
 *  [draft]. */
export const mayHold = (reading: SubmissionReading | null, draft: boolean): boolean =>
  (reading?.box === 'own' || reading?.box === 'maybe') && (draft || reading.unsure !== 'hint')

export class LeftInBox {
  private readonly left = new Map<string, Left>()
  /** Each agent's last Stop, so that a message being typed across one is told from the next ([going]). Of the last MAX_STOPS
   *  agents stopped, a closed one's too: a message may still be being typed for it. */
  private readonly stops = new Map<string, object>()
  /** The agents into whose box something went since this daemon started ([touch]): an id each, past MAX_STOPS of them only those
   *  still here. */
  private readonly touched = new Set<string>()
  /** The agents whose row says that an Enter of [enterSame] was pressed, until the box is seen empty or the next message is typed:
   *  the mark is for the daemon after this one alone. */
  private readonly sentAgain = new Set<string>()
  private over = false
  constructor(private readonly deps: LeftInBoxDeps) {}

  /** [text] was typed into [session]'s box and its Enter not pressed. [stopped]: the person stopped the agent meanwhile. [partial]:
   *  it is part of a message. */
  typed(session: RegisteredSession, text: string, { stopped = false, entered = false, back = false, partial = false } = {}): void {
    if (!this.deps.submission.policy(session.engine)) return
    const entry: Left = { text, typedAt: Date.now(), session: structuredClone(session), stopped, entered, givenUp: entered && !back, back, partial }
    this.left.set(session.agentId, entry)
    this.sentAgain.delete(session.agentId)
    this.mark(session.agentId, entry)
  }

  /** Marks the row with [entry], in the process it was typed into, which the row may have learned since. None: not marked. */
  private mark(agentId: string, entry: Left): void {
    const now = this.deps.resolve(agentId)
    const process = now && launchBound(entry.session, now).processIdentity
    if (process) this.deps.mark(agentId, { process, at: entry.typedAt, ...((entry.entered || this.sentAgain.has(agentId)) && { entered: true }) })
  }

  /** What is kept for [agentId]: in memory, or made from its row's mark, which a daemon before this one left there. */
  private entry(agentId: string): Left | undefined {
    let entry = this.left.get(agentId)
    if (!entry) {
      const session = this.deps.resolve(agentId)
      if (!session?.wordsInBox || this.sentAgain.has(agentId)) return undefined
      entry = { text: null, typedAt: session.wordsInBox.at, session: structuredClone(session), stopped: false, entered: session.wordsInBox.entered === true, givenUp: false, back: false }
      this.left.set(agentId, entry)
    }
    // Typed by a clock moved back since: its day starts now, on the row too, or each restart would start it again.
    const now = Date.now()
    if (entry.typedAt > now) {
      entry.typedAt = now
      this.mark(agentId, entry)
    }
    return entry
  }

  /** [text] was typed and its Enter pressed, but never seen taken: it may still be in the box. One waiting there stays the one kept.
   *  [typedInto]: the process it was typed into, where the agent may have a new one since, whose box holds none of it. [entered]: false
   *  where Harness stopped before that Enter. */
  keep(agentId: string, text: string, typedInto?: ProcessIdentity | null, entered = true): void {
    const session = this.deps.resolve(agentId)
    if (session && (!typedInto || sameProcessIdentity(typedInto, session.processIdentity)) && !this.entry(agentId)) this.typed(session, text, { entered })
  }

  /** A Stop left a teammate's [texts], queued by the engine or typed and not entered, in the box, joined by a newline as engines
   *  join them: nobody took them back, so the next message sends them first. [session]: the record they were typed under. Words
   *  of a person's kept there stay the ones kept. [unsent]: the one typed last, its Enter never in, which gives way to [texts], or to
   *  none, where the box let it go ([holds]). */
  back(session: RegisteredSession, texts: readonly string[], unsent = texts.at(-1)): void {
    const entry = this.entry(session.agentId)
    if (entry && !entry.back && entry.text !== unsent) return
    if (texts.length) this.typed(session, texts.join('\n'), { entered: true, back: true })
    else if (entry) this.ended(session.agentId, entry, { end: 'gone' }, 'gone')
  }

  /** Which of [texts] [agentId]'s box holds, the last of them typed there and not entered: that one alone, all of them joined, or none.
   *  Null when it does not say: not read, or holding that one past proof, or among the person's own words. Nothing is pressed or let go. */
  async holds(agentId: string, texts: readonly string[]): Promise<readonly string[] | null> {
    const now = this.deps.resolve(agentId)
    const box = now ? await this.box(now) : null
    if (!box || box.hold) return null
    let none = true
    for (const held of [texts.slice(-1), texts]) {
      const reading = await box.read(held.join('\n'))
      if (reading?.box === 'own') return held
      none &&= reading?.box === 'empty' || (reading?.box === 'other' && !reading.draft)
    }
    // The others alone read as a part of them all.
    return none || (await box.read(texts.slice(0, -1).join('\n')))?.box === 'own' ? [] : null
  }

  /** The person stopped the agent: what is in its box, or being typed there, is never sent by Harness. A teammate's words already
   *  put [back] go only before a message sent after the Stop, so they stay as they are, whether or not its key goes in. */
  stop(agentId: string): void {
    const session = this.deps.resolve(agentId)
    if (session && this.deps.submission.policy(session.engine)) {
      this.touch(agentId)
      this.stops.delete(agentId)
      this.stops.set(agentId, {})
      if (this.stops.size > MAX_STOPS) this.stops.delete([...this.stops.keys()][0])
    }
    const entry = this.entry(agentId)
    if (entry && !entry.back) entry.stopped = true
  }

  /** Something goes into [agentId]'s box, or a Stop's key: a key, a put or an arrow from the computer, a message's paste. What it holds from
   *  then on may not be what an earlier daemon left there ([enterSame]). */
  touch(agentId: string): void {
    if (this.touched.has(agentId)) return
    this.touched.add(agentId)
    if (this.touched.size > MAX_STOPS) for (const id of this.touched) if (!this.deps.resolve(id)) this.touched.delete(id)
  }

  /** A message is pasted into [agentId]'s box, read by then: what was sent from there before is gone. */
  pasting(agentId: string): void {
    this.touch(agentId)
    this.taken(agentId)
  }

  /** The words of [enterSame]'s Enter are in the box no more: the row says nothing more of them. */
  private taken(agentId: string): void { if (this.sentAgain.delete(agentId)) this.deps.mark(agentId, null) }

  /** The daemon stops, and everyone was told what became of their message: nothing more goes in, on any engine (#6058). */
  end(): void { this.over = true }

  /** Whether no Stop came since this was asked: read last, right before each paste and Enter. No Stop is kept for an engine
   *  whose box is not read; [end] holds for all. */
  going(agentId: string): () => boolean {
    const last = this.stops.get(agentId)
    return () => !this.over && this.stops.get(agentId) === last
  }

  /** A turn began with [prompt]: when that is the text left in [agentId]'s box, as it is or inside the engine's own envelope,
   *  it was taken. Another's says nothing: it may have been queued before. Words put [back] are over with that, unread: an engine
   *  that runs its queue itself has them in a turn, whose own Stop may put them in the box again, the person's by then. */
  async turnStarted(agentId: string, prompt: string): Promise<void> {
    const entry = this.left.get(agentId)
    if (!entry || entry.text === null) return
    const left = fingerprint(entry.text)
    const is = (text: string) => fingerprint(text) === left
    if (!is(prompt)) {
      const span = await this.deps.submission.echo(entry.session, prompt).catch(() => null)
      if (!span || !is(prompt.slice(span.start, span.end))) return
    }
    if (entry.back) this.ended(agentId, entry, { end: 'gone' }, 'its turn began')
    else entry.taken = true
  }

  stopped(agentId: string): boolean { return this.left.get(agentId)?.stopped === true }

  /** Whether Harness pressed Enter on the words left there, so that their turn lets them go ([unread]). */
  entered(agentId: string): boolean { return this.left.get(agentId)?.entered === true }

  /** The row keeps its mark: the engine may run on, its box as it was, and the mark goes with the process or the row. */
  forget(agentId: string): void { this.left.delete(agentId) }

  /** Whether words of Harness's may be in [agentId]'s box. */
  has(agentId: string): boolean { return this.entry(agentId) !== undefined }

  /** Whether a teammate's message may come to its write past them: its own a Stop left there, a draft to no one, as that write sends
   *  them first; or what a daemon before this one may have left, where that write looks ([enterSame]). Never past a person's. */
  opensToTeam(agentId: string): boolean {
    const entry = this.entry(agentId)
    return entry ? entry.back || entry.text === null : !this.touched.has(agentId)
  }

  /** Whether [text] is the very message given up in [agentId]'s box: sent again, the one Enter sends it. */
  again(agentId: string, text: string): boolean {
    const entry = this.left.get(agentId)
    return !!entry && entry.givenUp && !entry.stopped && entry.text === text
  }

  /** The box was read with words in it. A row that lost its mark while they stayed (a home restart taken back) gets it again;
   *  the mark it has is written no second time. */
  private found(agentId: string, entry: Left): void {
    entry.drawn = true
    this.mark(agentId, entry)
  }

  /**
   * One read of [agentId]'s box as a turn begins, only while words may be in it: a person's Enter there begins one, and empties
   * it. Empty, they are gone; anything else is the next [look]'s to judge. No key is pressed, and nothing is thrown: nobody
   * waits for it.
   */
  async glance(agentId: string): Promise<void> {
    const entry = this.entry(agentId)
    const now = this.deps.resolve(agentId)
    if (!entry || !now || !sameProcess(launchBound(entry.session, now), now)) return
    // Another's turn can begin before the engine drew the words just typed: that box says nothing yet.
    const shown = entry.drawn || Date.now() - entry.typedAt >= DRAWN_WITHIN_MS
    const read = await this.box(now).catch(() => null)
    const box = read && !read.hold ? (await read.read(entry.text ?? ''))?.box ?? 'unreadable' : 'unreadable'
    if (box === 'unreadable' || this.left.get(agentId) !== entry) return
    if (box !== 'empty') this.found(agentId, entry)
    else if (shown) this.ended(agentId, entry, { end: 'gone' }, 'gone')
  }

  /** One look at [agentId]'s box, and what came of the words left there. [enters]: asked last, right before its Enter; false, none is
   *  pressed. */
  async look(agentId: string, enters?: () => boolean): Promise<LeftEnd> {
    const entry = this.entry(agentId), going = this.going(agentId)
    if (!entry) return { end: 'gone' }
    const now = this.deps.resolve(agentId)
    if (!now) return this.ended(agentId, entry, { end: 'lost' }, 'agent gone')
    const session = launchBound(entry.session, now)
    if (!sameProcess(session, now) || session.engine !== now.engine) {
      return this.ended(agentId, entry, { end: 'lost' }, 'another process')
    }
    // Typed before its first conversation: known by that one from now on ([unread]).
    if (!entry.session.sessionId) entry.session = structuredClone(now)
    if (entry.back && entry.session.sessionId !== now.sessionId) return this.ended(agentId, entry, { end: 'gone' }, 'another conversation')
    // Asked before the box is read: one captured before the words were drawn says nothing, however late its answer comes.
    const undrawn = !entry.entered && !entry.drawn && (entry.text === null || entry.session.sessionId !== now.sessionId)
      && Date.now() - entry.typedAt < DRAWN_WITHIN_MS
    const { hold, read } = await this.box(now)
    // A dialog opened over the box, which says keys go into the box (#6173), holds back no Enter of exactly these words.
    const over = hold === 'draft_open' && entry.text !== null && (await read(entry.text))?.box === 'own'
    if (hold && !over) {
      // Nobody waits for a teammate's: the message that would follow them is told what holds it, as with nothing left there.
      if (entry.back) return this.waits(agentId, entry, hold, hold)
      const words = entry.partial ? LEFT_PART : entry.text === null ? LEFT_UNKNOWN : LEFT_IN_BOX
      return passingHold(hold) ? this.unread(agentId, entry, now) : this.waits(agentId, entry, words, hold)
    }
    const box = (await read(entry.text ?? ''))?.box ?? 'unreadable'
    if (this.left.get(agentId) !== entry) return { end: 'gone' }
    if (box === 'empty') {
      return undrawn ? this.waits(agentId, entry, LEFT_IN_BOX, 'not drawn yet') : this.ended(agentId, entry, { end: 'gone' }, 'gone')
    }
    if (box === 'unreadable') return this.unread(agentId, entry, now)
    // Part of a message, the person told so: changed or not, it is never "theirs" to press Enter on, and nothing is typed behind it.
    if (box === 'other' && entry.text !== null && !entry.partial) return this.ended(agentId, entry, { end: 'theirs' }, 'the person\'s')
    this.found(agentId, entry)
    if (entry.partial) return this.waits(agentId, entry, LEFT_PART, 'part of a message')
    if (entry.text === null) return this.waits(agentId, entry, LEFT_UNKNOWN, 'typed before a restart')
    if (entry.stopped) return this.waits(agentId, entry, LEFT_UNSURE, 'stopped')
    if (box === 'maybe') return this.waits(agentId, entry, LEFT_UNSURE, 'not provably its own')
    const result = await this.deps.terminal.keyTerminalAction(agentId, 'Enter', () => this.left.get(agentId) === entry && going() && enters?.() !== false)
    if (result.dispatch === 'not_started') return this.waits(agentId, entry, LEFT_IN_BOX, 'terminal_lease')
    return this.ended(agentId, entry, { end: 'sent', result }, 'sent')
  }

  /**
   * Whether [text], asked to be sent, is what [session]'s box holds already, to the letter and all of it in sight, with nothing
   * gone into that box since this daemon started: one that went between its paste and its Enter left it there (#6394). Then its one
   * Enter is pressed and nothing typed, so what goes is the message asked for, once; the row says so first, and no daemon after
   * this one presses another. The caller has the pane alone. Else no key: null, the box is read to hold something else, or
   * a draft that the caller types behind as ever, or nobody asks here; `waits`, it may hold this message, folded or cut or with other
   * blanks; `unseen`, it was not seen for sure, with something open over it too, so the caller types behind no draft before this is
   * asked again. [held]: why the sender is refused.
   */
  async enterSame(session: RegisteredSession, text: string, { held, pressing, enters }: {
    held: (screen: ScreenReading, capture: string) => Promise<string | null>; pressing: (screen: ScreenReading, capture: string) => void; enters: () => boolean
  }): Promise<{ result: TerminalActionResult; idle?: boolean } | 'waits' | 'unseen' | null> {
    const { agentId } = session, entry = this.entry(agentId), seen = structuredClone(session), process = seen.processIdentity
    // A row changes in place: another process, or another conversation, in the pane has another box.
    const sure = (): boolean => {
      const now = this.deps.resolve(agentId)
      return !!now && now.sessionId === seen.sessionId && sameProcess(seen, now) && this.left.get(agentId) === entry && !this.touched.has(agentId)
    }
    // Words this daemon typed itself are [look]'s, and an Enter that no row can tell of is not pressed.
    if ((entry && (entry.text !== null || entry.entered)) || !process || !sure() || !this.deps.submission.policy(session.engine)) return null
    const lookedAt = performance.now()
    const shown = await this.deps.terminal.captureSized(agentId)
    const screen = shown && await this.deps.readScreen(session, shown.text)
    if (!screen || screen.messageHold) return 'unseen'
    const reading = await this.deps.submission.read(session, shown.text, submitContent(text), shown.pane?.cols).catch(() => null)
    if (reading?.box === 'other' || reading?.unsure === 'draft') return null
    if (!mayHold(reading, screen.pane.draft)) return 'unseen'
    if (!reading!.exact || reading!.unsure || reading!.pictures?.marks.length) return 'waits'
    const why = await held(screen, shown.text)
    // Refused but for what the box holds, which is this very message; where that hides the wait for a limit's reset, for that.
    const limited = screen.limitWait || screen.teamHold === 'team_waiting_limit'
    if (why && (limited || (why !== BOX_NOT_EMPTY && why !== 'team_waiting_draft'))) return { result: terminalActionNotStarted(why) }
    if (!sure()) return 'unseen'
    this.sentAgain.add(agentId)
    this.deps.mark(agentId, { process, at: Date.now(), entered: true })
    pressing(screen, shown.text)
    const result = await this.deps.terminal.keyTerminalAction(agentId, 'Enter', () => sure() && performance.now() - lookedAt < LOOK_FRESH_MS && enters())
    if (result.dispatch === 'not_started' || result.dispatch === 'rejected') {
      if (this.sentAgain.delete(agentId)) entry ? this.mark(agentId, entry) : this.deps.mark(agentId, null)
      // Asked again in a moment, as a paste refused its lease is, and for no longer.
      return { result: result.dispatch === 'rejected' ? result : terminalActionNotStarted(TERMINAL_LEASE_REFUSED) }
    }
    this.touch(agentId)
    // From here on it is a message this daemon sent, as one it typed.
    if (this.left.get(agentId) === entry) this.left.delete(agentId)
    console.log(`[inject] ${sid(agentId)} left in box · sent again`)
    void this.seeTaken(session)
    return { result, idle: screen.pane.idle }
  }

  /** Looks until [enterSame]'s words have left the box, beside the message's own way on, which waits for none of it. Never seen,
   *  their mark stays until the next message is typed. */
  private async seeTaken(session: RegisteredSession): Promise<void> {
    const { agentId } = session
    try {
      for (let look = 0; look < TAKEN_LOOKS && this.sentAgain.has(agentId) && !this.over; look++) {
        const { hold, read } = await this.box(session)
        if (!hold && (await read(''))?.box === 'empty') return this.taken(agentId)
        await new Promise((settle) => setTimeout(settle, TAKEN_LOOK_MS))
      }
    } catch (error) { console.warn(`[inject] ${sid(agentId)} left in box · not looked at again · ${errorKind(error)}`) }
  }

  /** One capture of [now]'s pane: what holds its box from being read, and the box as its engine's code reads it against a text. */
  private async box(now: RegisteredSession): Promise<{ hold: MessageHold | null; read: (text: string) => Promise<SubmissionReading | null> }> {
    const capture = await this.deps.terminal.captureTerminal(now.agentId)
    const screen = capture === null ? null : await this.deps.readScreen(now, capture)
    const hold = screen ? screen.messageHold : 'screen_unreadable'
    // A list of suggestions the words opened themselves is no reason, as before their first Enter (input.ts).
    return { hold: hold === 'popup_open' ? null : hold, read: (text) => this.deps.submission.read(now, capture!, text).catch(() => null) }
  }

  /**
   * The box cannot be read. What else shows that words whose Enter was pressed have left it: their own turn, or another
   * conversation in the same process, since `/clear` is typed into an emptied box. Neither says so of words whose Enter was
   * held back: the turn may be of the same words queued before, the conversation one bound as they were typed. Otherwise they
   * may still be there, so nothing is typed behind them; but nothing may ever say so, so after PANE_WAIT_MAX_MS nobody waits
   * for them any more.
   */
  private unread(agentId: string, entry: Left, now: RegisteredSession): LeftEnd {
    if (entry.entered && entry.taken) return this.ended(agentId, entry, { end: 'gone' }, 'its turn began')
    if (entry.entered && entry.session.sessionId !== now.sessionId) return this.ended(agentId, entry, { end: 'gone' }, 'another conversation')
    const since = entry.unreadSince ??= Date.now()
    const waits = this.waits(agentId, entry, LEFT_UNREAD, 'screen_unreadable')
    if (waits.end !== 'waits' || Date.now() - since < PANE_WAIT_MAX_MS) return waits
    if (!entry.givenUp) console.warn(`[inject] ${sid(agentId)} left in box · not waited for any more`)
    entry.givenUp = true
    return { end: 'unreadable' }
  }

  /** [entry] is over, and its mark with it. Words typed since this look began are another's, and keep theirs. */
  private ended(agentId: string, entry: Left, end: LeftEnd, what: string): LeftEnd {
    if (this.left.get(agentId) === entry) {
      this.left.delete(agentId)
      this.deps.mark(agentId, null)
    }
    console.log(`[inject] ${sid(agentId)} left in box · ${what}`)
    return end
  }

  private waits(agentId: string, entry: Left, reason: (LeftEnd & { end: 'waits' })['reason'], why: string): LeftEnd {
    // Words Harness knows and may send are sent once what is in their way is gone, however long that takes.
    const unsure = entry.text === null || reason === LEFT_UNSURE || reason === LEFT_PART
    if (unsure && Date.now() - entry.typedAt >= MARK_MAX_MS) return this.ended(agentId, entry, { end: 'gone' }, 'a day old')
    if (reason !== LEFT_UNREAD) entry.unreadSince = undefined
    if (entry.said !== why) console.warn(`[inject] ${sid(agentId)} left in box · waits · ${why}`)
    entry.said = why
    return { end: 'waits', reason }
  }
}
