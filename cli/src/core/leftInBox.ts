/**
 * The words Harness typed into an agent's box without their Enter, or whose Enter was never seen taken (#5716): kept here, one
 * message per agent, so they are finished or let go, never joined with the next message. The words are in memory only; the
 * agent's row says that some may be there (`wordsInBox`, #6058), so a daemon restarted since has the next message wait too, for
 * a box it reads empty: whose words it holds nobody can tell by then. Claude Code's and Codex's alone, whose worker reads what
 * the box holds. Every look runs under the pane's write lock, its caller's, and the only key ever pressed is Enter, on a box read
 * to hold exactly those words: a person's draft is never cleared or sent.
 */
import type { RegisteredSession, WordsInBox } from '../lib/registry.js'
import { sid } from '../lib/log.js'
import type { ScreenReader } from '../lib/screenReader.js'
import { passingHold } from '../lib/messageHolds.js'
import { fingerprint, LEFT_IN_BOX, LEFT_UNREAD, LEFT_UNSURE, PANE_WAIT_MAX_MS, type LeftEnd } from '../lib/sessionInput.js'
import type { SubmissionReader } from '../lib/submissionReader.js'
import type { SubmissionReading } from '../engines/facets/submission.js'
import { sameProcessIdentity } from '../lib/terminalRuntime.js'
import type { TerminalControl } from './terminals/control.js'
import { launchBound } from './engines/sessionBinding.js'

/** How long after words were typed an empty box may mean that the engine has not drawn them yet: as `/clear` ran (#5757), before
 *  a restart, or as another's turn began ([LeftInBox.glance]). */
const DRAWN_WITHIN_MS = 4_000

/** How long words that Harness cannot send hold up the next message: a day on they are more likely gone than there, and every
 *  message to the agent waits for them (#6058). */
export const MARK_MAX_MS = 24 * 60 * 60 * 1000

interface Left {
  /** Null: typed before this daemon started, known by the row's mark alone, so never sent and never told from a person's. */
  text: string | null
  typedAt: number
  /** The box was read with something in it since. */
  drawn?: boolean
  /** The record it was typed under: another process has another box. */
  session: RegisteredSession
  /** The person stopped the agent since: its Enter is never pressed, and what comes next waits for the box to let it go. */
  stopped: boolean
  /** Harness pressed its Enter, never seen taken ([LeftInBox.keep]): only then can a sign from elsewhere say it left the box. */
  entered: boolean
  /** Nobody waits for it any more: given up after its Enter ([LeftInBox.keep]). */
  givenUp: boolean
  /** A turn began with these words: they left the box, which only matters while it cannot be read ([LeftInBox.unread]). */
  taken?: boolean
  /** Since when every look has failed to read the box. */
  unreadSince?: number
  /** What the last look said, so that a wait is logged once and not each second. */
  said?: string
}

export interface LeftInBoxDeps {
  readScreen: ScreenReader
  submission: SubmissionReader
  resolve: (id: string) => RegisteredSession | undefined
  terminal: Pick<TerminalControl, 'captureTerminal' | 'keyTerminalAction'>
  /** Marks the agent's row, or with null takes its mark away (lib/registry.ts `setWordsInBox`). Never throws. */
  mark: (agentId: string, mark: WordsInBox | null) => void
}

/** Whether both rows' engine is one process, or neither has one yet. */
const sameProcess = ({ processIdentity: a }: RegisteredSession, { processIdentity: b }: RegisteredSession): boolean => (!a && !b) || sameProcessIdentity(a, b)

export class LeftInBox {
  private readonly left = new Map<string, Left>()
  /** Each agent's last Stop, so that a message being typed across one is told from the next ([going]). */
  private readonly stops = new Map<string, object>()
  constructor(private readonly deps: LeftInBoxDeps) {}

  /** [text] was typed into [session]'s box and its Enter not pressed. [stopped]: the person stopped the agent meanwhile. */
  typed(session: RegisteredSession, text: string, { stopped = false, entered = false } = {}): void {
    if (!this.deps.submission.policy(session.engine)) return
    const entry: Left = { text, typedAt: Date.now(), session: structuredClone(session), stopped, entered, givenUp: entered }
    this.left.set(session.agentId, entry)
    this.mark(session.agentId, entry)
  }

  /** Marks the row with [entry], in the process it was typed into, which the row may have learned since. None: not marked. */
  private mark(agentId: string, entry: Left): void {
    const now = this.deps.resolve(agentId)
    const process = now && launchBound(entry.session, now).processIdentity
    if (process) this.deps.mark(agentId, { process, at: entry.typedAt })
  }

  /** What is kept for [agentId]: in memory, or made from its row's mark, which a daemon before this one left there. */
  private entry(agentId: string): Left | undefined {
    let entry = this.left.get(agentId)
    if (!entry) {
      const session = this.deps.resolve(agentId)
      if (!session?.wordsInBox) return undefined
      entry = { text: null, typedAt: session.wordsInBox.at, session: structuredClone(session), stopped: false, entered: false, givenUp: false }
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

  /** [text] was typed and its Enter pressed, but never seen taken: it may still be in the box. One waiting there stays the one kept. */
  keep(agentId: string, text: string): void {
    const session = this.deps.resolve(agentId)
    if (session && !this.entry(agentId)) this.typed(session, text, { entered: true })
  }

  /** The person stopped the agent: what is in its box, or being typed there, is never sent by Harness. */
  stop(agentId: string): void {
    const session = this.deps.resolve(agentId)
    if (session && this.deps.submission.policy(session.engine)) this.stops.set(agentId, {})
    const entry = this.entry(agentId)
    if (entry) entry.stopped = true
  }

  /** Whether no Stop came since this was asked: read last, right before each Enter. Always, for an engine not kept here. */
  going(agentId: string): () => boolean {
    const last = this.stops.get(agentId)
    return () => this.stops.get(agentId) === last
  }

  /** A turn began with [prompt]: when that is the text left in [agentId]'s box, as it is or inside the engine's own envelope,
   *  it was taken. Another's says nothing: it may have been queued before. */
  async turnStarted(agentId: string, prompt: string): Promise<void> {
    const entry = this.left.get(agentId)
    if (!entry || entry.text === null) return
    const left = fingerprint(entry.text)
    const is = (text: string) => fingerprint(text) === left
    if (!is(prompt)) {
      const span = await this.deps.submission.echo(entry.session, prompt).catch(() => null)
      if (!span || !is(prompt.slice(span.start, span.end))) return
    }
    entry.taken = true
  }

  stopped(agentId: string): boolean { return this.left.get(agentId)?.stopped === true }

  /** Whether Harness pressed Enter on the words left there, so that their turn lets them go ([unread]). */
  entered(agentId: string): boolean { return this.left.get(agentId)?.entered === true }

  /** The row keeps its mark: the engine may run on, its box as it was, and the mark goes with the process or the row. */
  forget(agentId: string): void { this.left.delete(agentId); this.stops.delete(agentId) }

  /** Whether words of Harness's may be in [agentId]'s box. */
  has(agentId: string): boolean { return this.entry(agentId) !== undefined }

  /** Whether [text] is the very message given up in [agentId]'s box: sent again, the one Enter sends it. */
  again(agentId: string, text: string): boolean {
    const entry = this.left.get(agentId)
    return !!entry && entry.givenUp && !entry.stopped && entry.text === text
  }

  /** What [now]'s box holds against [entry]'s words, or what its screen holds a message for instead. */
  private async read(agentId: string, entry: Left, now: RegisteredSession): Promise<{ hold: string } | { box: SubmissionReading['box'] }> {
    const capture = await this.deps.terminal.captureTerminal(agentId)
    const screen = capture === null ? null : await this.deps.readScreen(now, capture)
    const hold = screen ? screen.messageHold : 'screen_unreadable'
    // A list of suggestions the words opened themselves is no reason, as before their first Enter (input.ts).
    if (hold && hold !== 'popup_open') return { hold }
    return { box: (await this.deps.submission.read(now, capture!, entry.text ?? '').catch(() => null))?.box ?? 'unreadable' }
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
    const read = await this.read(agentId, entry, now).catch(() => null)
    if (!read || 'hold' in read || read.box === 'unreadable' || this.left.get(agentId) !== entry) return
    if (read.box !== 'empty') this.found(agentId, entry)
    else if (shown) this.ended(agentId, entry, { end: 'gone' }, 'gone')
  }

  /** One look at [agentId]'s box, and what came of the words left there. */
  async look(agentId: string): Promise<LeftEnd> {
    const entry = this.entry(agentId)
    if (!entry) return { end: 'gone' }
    const now = this.deps.resolve(agentId)
    if (!now) return this.ended(agentId, entry, { end: 'lost' }, 'agent gone')
    const session = launchBound(entry.session, now)
    if (!sameProcess(session, now) || session.engine !== now.engine) {
      return this.ended(agentId, entry, { end: 'lost' }, 'another process')
    }
    // Typed before its first conversation: known by that one from now on ([unread]).
    if (!entry.session.sessionId) entry.session = structuredClone(now)
    // Asked before the box is read: one captured before the words were drawn says nothing, however late its answer comes.
    const undrawn = !entry.entered && !entry.drawn && (entry.text === null || entry.session.sessionId !== now.sessionId)
      && Date.now() - entry.typedAt < DRAWN_WITHIN_MS
    const read = await this.read(agentId, entry, now)
    if ('hold' in read) return passingHold(read.hold) ? this.unread(agentId, entry, now) : this.waits(agentId, entry, LEFT_IN_BOX, read.hold)
    const { box } = read
    if (this.left.get(agentId) !== entry) return { end: 'gone' }
    if (box === 'empty') {
      return undrawn ? this.waits(agentId, entry, LEFT_IN_BOX, 'not drawn yet') : this.ended(agentId, entry, { end: 'gone' }, 'gone')
    }
    if (box === 'unreadable') return this.unread(agentId, entry, now)
    if (box === 'other' && entry.text !== null) return this.ended(agentId, entry, { end: 'theirs' }, 'the person\'s')
    this.found(agentId, entry)
    if (entry.text === null) return this.waits(agentId, entry, LEFT_UNSURE, 'typed before a restart')
    if (entry.stopped) return this.waits(agentId, entry, LEFT_UNSURE, 'stopped')
    if (box === 'maybe') return this.waits(agentId, entry, LEFT_UNSURE, 'not provably its own')
    const result = await this.deps.terminal.keyTerminalAction(agentId, 'Enter', () => this.left.get(agentId) === entry && !entry.stopped)
    if (result.dispatch === 'not_started') return this.waits(agentId, entry, LEFT_IN_BOX, 'terminal_lease')
    return this.ended(agentId, entry, { end: 'sent', result }, 'sent')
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
    if ((entry.text === null || reason === LEFT_UNSURE) && Date.now() - entry.typedAt >= MARK_MAX_MS) return this.ended(agentId, entry, { end: 'gone' }, 'a day old')
    if (reason !== LEFT_UNREAD) entry.unreadSince = undefined
    if (entry.said !== why) console.warn(`[inject] ${sid(agentId)} left in box · waits · ${why}`)
    entry.said = why
    return { end: 'waits', reason }
  }
}
