/**
 * The words Harness typed into an agent's box without their Enter, or whose Enter was never seen taken (#5716), or a teammate's
 * that a Stop put back there (#6050): kept here, one entry per agent and in memory only, so they are finished or let go, never
 * joined with the next message. Only for an engine whose policy says so: its own code reads what the box holds. Every look runs
 * under the pane's write lock, its caller's, and the only key ever pressed is Enter, on a box read to hold exactly those words: a
 * person's draft is never cleared or sent.
 */
import type { RegisteredSession } from '../lib/registry.js'
import { sid } from '../lib/log.js'
import type { ScreenReader } from '../lib/screenReader.js'
import { passingHold, type MessageHold } from '../lib/messageHolds.js'
import type { SubmissionReading } from '../engines/facets/submission.js'
import { fingerprint, LEFT_IN_BOX, LEFT_UNREAD, LEFT_UNSURE, PANE_WAIT_MAX_MS, type LeftEnd } from '../lib/sessionInput.js'
import type { SubmissionReader } from '../lib/submissionReader.js'
import type { TerminalControl } from './terminals/control.js'
import { launchBound } from './engines/sessionBinding.js'

/** How long after words were typed as `/clear` ran an empty box may mean that the engine has not drawn them yet (#5757). */
const DRAWN_WITHIN_MS = 4_000

interface Left {
  text: string
  typedAt: number
  /** The box was read with something in it since. */
  drawn?: boolean
  /** The record it was typed under: another process has another box. */
  session: RegisteredSession
  /** The person stopped the agent since: its Enter is never pressed, and what comes next waits for the box to let it go. */
  stopped: boolean
  /** Harness pressed its Enter, never seen taken ([LeftInBox.keep]): only then can a sign from elsewhere say it left the box. */
  entered: boolean
  /** Nobody waits for it any more: given up after its Enter ([LeftInBox.keep]). Not so of words put [back]: the same text sent
   *  again is another message. */
  givenUp: boolean
  /** A turn began with these words: they left the box, which only matters while it cannot be read ([LeftInBox.unread]), or
   *  for words a Stop put back there. */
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
  terminal: Pick<TerminalControl, 'captureTerminal' | 'keyTerminalAction'>
}

export class LeftInBox {
  private readonly left = new Map<string, Left>()
  /** Each agent's last Stop, so that a message being typed across one is told from the next ([going]). */
  private readonly stops = new Map<string, object>()
  constructor(private readonly deps: LeftInBoxDeps) {}

  /** [text] was typed into [session]'s box and its Enter not pressed. [stopped]: the person stopped the agent meanwhile. */
  typed(session: RegisteredSession, text: string, { stopped = false, entered = false, back = false } = {}): void {
    if (!this.deps.submission.policy(session.engine)) return
    this.left.set(session.agentId, { text, typedAt: Date.now(), session: structuredClone(session), stopped, entered, givenUp: entered && !back, back })
  }

  /** [text] was typed and its Enter pressed, but never seen taken: it may still be in the box. One waiting there stays the one kept. */
  keep(agentId: string, text: string): void {
    const session = this.deps.resolve(agentId)
    if (session && !this.left.has(agentId)) this.typed(session, text, { entered: true })
  }

  /** A Stop left a teammate's [texts], queued by the engine or typed and not entered, in the box, joined by a newline as engines
   *  join them: nobody took them back, so the next message sends them first. [session]: the record they were typed under. Words
   *  of a person's kept there stay the ones kept. [unsent]: the one typed last, its Enter never in, which gives way to [texts], or to
   *  none, where the box let it go ([holds]). */
  back(session: RegisteredSession, texts: readonly string[], unsent = texts.at(-1)): void {
    const entry = this.left.get(session.agentId)
    if (entry && !entry.back && entry.text !== unsent) return
    if (texts.length) this.typed(session, texts.join('\n'), { entered: true, back: true })
    else this.left.delete(session.agentId)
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
    if (session && this.deps.submission.policy(session.engine)) this.stops.set(agentId, {})
    const entry = this.left.get(agentId)
    if (entry && !entry.back) entry.stopped = true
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
    if (!entry) return
    const is = (text: string) => fingerprint(text) === fingerprint(entry.text)
    if (!is(prompt)) {
      const span = await this.deps.submission.echo(entry.session, prompt).catch(() => null)
      if (!span || !is(prompt.slice(span.start, span.end))) return
    }
    entry.taken = true
  }

  stopped(agentId: string): boolean { return this.left.get(agentId)?.stopped === true }

  /** Whether Harness pressed Enter on the words left there, so that their turn lets them go ([unread]). */
  entered(agentId: string): boolean { return this.left.get(agentId)?.entered === true }

  forget(agentId: string): void { this.left.delete(agentId); this.stops.delete(agentId) }

  /** Whether words of Harness's may be in [agentId]'s box. */
  has(agentId: string): boolean { return this.left.has(agentId) }

  /** Whether they are a teammate's that a Stop left there: a draft to no one, as the next message sends them. */
  hasBack(agentId: string): boolean { return this.left.get(agentId)?.back === true }

  /** Whether [text] is the very message given up in [agentId]'s box: sent again, the one Enter sends it. */
  again(agentId: string, text: string): boolean {
    const entry = this.left.get(agentId)
    return !!entry && entry.givenUp && !entry.stopped && entry.text === text
  }

  /** One look at [agentId]'s box, and what came of the words left there. */
  async look(agentId: string): Promise<LeftEnd> {
    const entry = this.left.get(agentId), going = this.going(agentId)
    if (!entry) return { end: 'gone' }
    const now = this.deps.resolve(agentId)
    if (!now) return this.ended(agentId, { end: 'lost' }, 'agent gone')
    const session = launchBound(entry.session, now)
    if (JSON.stringify(session.processIdentity) !== JSON.stringify(now.processIdentity) || session.engine !== now.engine) {
      return this.ended(agentId, { end: 'lost' }, 'another process')
    }
    // Typed before its first conversation: known by that one from now on ([unread]).
    if (!entry.session.sessionId) entry.session = structuredClone(now)
    // An engine that runs its queue itself has these words in a turn, whose own Stop may put them in the box again: the person's.
    if (entry.back && entry.taken) return this.ended(agentId, { end: 'gone' }, 'its turn began')
    if (entry.back && entry.session.sessionId !== now.sessionId) return this.ended(agentId, { end: 'gone' }, 'another conversation')
    const { hold, read } = await this.box(now)
    if (hold) {
      // Nobody waits for a teammate's: the message that would follow them is told what holds it, as with nothing left there.
      if (entry.back) return this.waits(agentId, entry, hold, hold)
      return passingHold(hold) ? this.unread(agentId, entry, now) : this.waits(agentId, entry, LEFT_IN_BOX, hold)
    }
    const box = (await read(entry.text))?.box ?? 'unreadable'
    if (this.left.get(agentId) !== entry) return { end: 'gone' }
    if (box === 'empty') {
      const undrawn = !entry.entered && !entry.drawn && entry.session.sessionId !== now.sessionId && Date.now() - entry.typedAt < DRAWN_WITHIN_MS
      return undrawn ? this.waits(agentId, entry, LEFT_IN_BOX, 'not drawn yet') : this.ended(agentId, { end: 'gone' }, 'gone')
    }
    if (box !== 'unreadable') entry.drawn = true
    if (box === 'other') return this.ended(agentId, { end: 'theirs' }, 'the person\'s')
    if (box === 'unreadable') return this.unread(agentId, entry, now)
    if (entry.stopped) return this.waits(agentId, entry, LEFT_UNSURE, 'stopped')
    if (box === 'maybe') return this.waits(agentId, entry, LEFT_UNSURE, 'not provably its own')
    const result = await this.deps.terminal.keyTerminalAction(agentId, 'Enter', () => this.left.get(agentId) === entry && going())
    if (result.dispatch === 'not_started') return this.waits(agentId, entry, LEFT_IN_BOX, 'terminal_lease')
    return this.ended(agentId, { end: 'sent', result }, 'sent')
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
    if (entry.entered && entry.taken) return this.ended(agentId, { end: 'gone' }, 'its turn began')
    if (entry.entered && entry.session.sessionId !== now.sessionId) return this.ended(agentId, { end: 'gone' }, 'another conversation')
    const since = entry.unreadSince ??= Date.now()
    const waits = this.waits(agentId, entry, LEFT_UNREAD, 'screen_unreadable')
    if (Date.now() - since < PANE_WAIT_MAX_MS) return waits
    if (!entry.givenUp) console.warn(`[inject] ${sid(agentId)} left in box · not waited for any more`)
    entry.givenUp = true
    return { end: 'unreadable' }
  }

  private ended(agentId: string, end: LeftEnd, what: string): LeftEnd {
    this.left.delete(agentId)
    console.log(`[inject] ${sid(agentId)} left in box · ${what}`)
    return end
  }

  private waits(agentId: string, entry: Left, reason: (LeftEnd & { end: 'waits' })['reason'], why: string): LeftEnd {
    if (reason !== LEFT_UNREAD) entry.unreadSince = undefined
    if (entry.said !== why) console.warn(`[inject] ${sid(agentId)} left in box · waits · ${why}`)
    entry.said = why
    return { end: 'waits', reason }
  }
}
