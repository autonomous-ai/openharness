/**
 * The words Harness typed into an agent's box without their Enter, or whose Enter was never seen taken (#5716): kept here, one
 * message per agent and in memory only, so they are finished or let go, never joined with the next message. Claude Code's and
 * Codex's alone, whose worker reads what the box holds. Every look runs under the pane's write lock, its caller's, and the only
 * key ever pressed is Enter, on a box read to hold exactly those words: a person's draft is never cleared or sent.
 */
import type { RegisteredSession } from '../lib/registry.js'
import { sid } from '../lib/log.js'
import type { ScreenReader } from '../lib/screenReader.js'
import { LEFT_IN_BOX, LEFT_UNSURE, type LeftEnd } from '../lib/sessionInput.js'
import type { SubmissionReader } from '../lib/submissionReader.js'
import type { TerminalControl } from './terminals/control.js'
import { launchBound } from './engines/sessionBinding.js'

interface Left {
  text: string
  /** The record it was typed under: another process has another box. */
  session: RegisteredSession
  /** The person stopped the agent since: its Enter is never pressed, and what comes next waits for the box to let it go. */
  stopped: boolean
  /** Nobody waits for it any more: given up after its Enter ([LeftInBox.keep]). */
  givenUp: boolean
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
  typed(session: RegisteredSession, text: string, { stopped = false, givenUp = false } = {}): void {
    if (!this.deps.submission.policy(session.engine)) return
    this.left.set(session.agentId, { text, session: structuredClone(session), stopped, givenUp })
  }

  /** [text] was typed and its Enter pressed, but never seen taken: it may still be in the box. One waiting there stays the one kept. */
  keep(agentId: string, text: string): void {
    const session = this.deps.resolve(agentId)
    if (session && !this.left.has(agentId)) this.typed(session, text, { givenUp: true })
  }

  /** The person stopped the agent: what is in its box, or being typed there, is never sent by Harness. */
  stop(agentId: string): void {
    const session = this.deps.resolve(agentId)
    if (session && this.deps.submission.policy(session.engine)) this.stops.set(agentId, {})
    const entry = this.left.get(agentId)
    if (entry) entry.stopped = true
  }

  /** Whether no Stop came since this was asked: read last, right before each Enter. Always, for an engine not kept here. */
  going(agentId: string): () => boolean {
    const last = this.stops.get(agentId)
    return () => this.stops.get(agentId) === last
  }

  stopped(agentId: string): boolean { return this.left.get(agentId)?.stopped === true }

  forget(agentId: string): void { this.left.delete(agentId); this.stops.delete(agentId) }

  /** Whether words of Harness's may be in [agentId]'s box. */
  has(agentId: string): boolean { return this.left.has(agentId) }

  /** Whether [text] is the very message given up in [agentId]'s box: sent again, the one Enter sends it. */
  again(agentId: string, text: string): boolean {
    const entry = this.left.get(agentId)
    return !!entry && entry.givenUp && !entry.stopped && entry.text === text
  }

  /** One look at [agentId]'s box, and what came of the words left there. */
  async look(agentId: string): Promise<LeftEnd> {
    const entry = this.left.get(agentId)
    if (!entry) return { end: 'gone' }
    const now = this.deps.resolve(agentId)
    if (!now) return this.ended(agentId, { end: 'lost' }, 'agent gone')
    const session = launchBound(entry.session, now)
    if (JSON.stringify(session.processIdentity) !== JSON.stringify(now.processIdentity) || session.engine !== now.engine) {
      return this.ended(agentId, { end: 'lost' }, 'another process')
    }
    const capture = await this.deps.terminal.captureTerminal(agentId)
    const screen = capture === null ? null : await this.deps.readScreen(now, capture)
    const hold = screen ? screen.messageHold : 'screen_unreadable'
    // A list of suggestions the words opened themselves is no reason, as before their first Enter (input.ts).
    if (hold && hold !== 'popup_open') return this.waits(agentId, entry, LEFT_IN_BOX, hold)
    const box = (await this.deps.submission.read(now, capture!, entry.text).catch(() => null))?.box ?? 'unreadable'
    if (this.left.get(agentId) !== entry) return { end: 'gone' }
    if (box === 'empty') return this.ended(agentId, { end: 'gone' }, 'gone')
    if (box === 'other') return this.ended(agentId, { end: 'theirs' }, 'the person\'s')
    if (box === 'unreadable') return this.waits(agentId, entry, LEFT_IN_BOX, 'screen_unreadable')
    if (entry.stopped) return this.waits(agentId, entry, LEFT_UNSURE, 'stopped')
    if (box === 'maybe') return this.waits(agentId, entry, LEFT_UNSURE, 'not provably its own')
    const result = await this.deps.terminal.keyTerminalAction(agentId, 'Enter', () => this.left.get(agentId) === entry && !entry.stopped)
    if (result.dispatch === 'not_started') return this.waits(agentId, entry, LEFT_IN_BOX, 'terminal_lease')
    return this.ended(agentId, { end: 'sent', result }, 'sent')
  }

  private ended(agentId: string, end: LeftEnd, what: string): LeftEnd {
    this.left.delete(agentId)
    console.log(`[inject] ${sid(agentId)} left in box · ${what}`)
    return end
  }

  private waits(agentId: string, entry: Left, reason: typeof LEFT_IN_BOX | typeof LEFT_UNSURE, why: string): LeftEnd {
    if (entry.said !== why) console.warn(`[inject] ${sid(agentId)} left in box · waits · ${why}`)
    entry.said = why
    return { end: 'waits', reason }
  }
}
