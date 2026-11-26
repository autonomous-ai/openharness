import type { HeldQuestion, QuestionHold, QuestionHoldAnswer } from '../core/api.js'

/**
 * How long a question is held: the hook's own timeout (plugins/harness-device/hooks/hooks.json, 600 s, the Max's
 * recording cap). Past it Claude Code has stopped waiting for the hook, so an answer would reach nobody; the hold closes
 * here rather than leave the question up on the Max.
 */
export const HELD_QUESTION_MS = 600_000

/**
 * The longest answer, in UTF-16 code units: core/deviceHookCalls.ts HELD_QUESTION_BOUNDS.answer, which the hook client
 * cuts to as well. Kept here because the devices take only types from the core, never a value; the spec pins the two
 * equal, so a Max answer the core would refuse is refused here, while the question is still open to answer again.
 */
const MAX_ANSWER = 2_000
/** The gone ids kept for a hold still to come; past this many the oldest goes. */
const MAX_EARLY_GONE = 16

/**
 * Why a hold closed: answered on the Max, answered in the app first (Claude Code's `PostToolUse`), its client went (Esc,
 * Claude Code quit), its 600 s ran out, the Max unlinked, or a newer question of the same session took its place.
 */
export type HeldCloseReason = 'answeredOnDevice' | 'answeredInApp' | 'gone' | 'timedOut' | 'released' | 'replaced'

export interface HeldEntry {
  /** 'held:' + a uuid: the request id the Max's cable session asks the question with, so it never meets an agent's own. */
  id: string
  /** The core's id for the HTTP hold, which its `gone` names. */
  holdId: string
  engine: 'claude'
  sessionId: string
  cwd?: string
  questions: HeldQuestion[]
  /** On the devices' monotonic clock. */
  openedAt: number
}

export type HeldEvent = { kind: 'open'; entry: HeldEntry } | { kind: 'close'; entry: HeldEntry; reason: HeldCloseReason }

export interface HeldQuestionsDeps {
  now(): number
  /** Runs `run` after `ms`; the result cancels it (services/devices.ts `timerIn`). */
  after(ms: number, run: () => void): () => void
  uuid(): string
  /** A cable session whose hello said board 'max' is linked: only a Max answers a question for another app. */
  maxLinked(): boolean
}

type Held = { entry: HeldEntry; resolve: (answer: QuestionHoldAnswer) => void; cancel: () => void }

/**
 * Claude Code's AskUserQuestion held open for a linked Harness Max to answer, one per session
 * (docs/superpowers/specs/2026-11-26-harness-max-notify-reply-design.md, § 2). The terminal's own dialog stays up the
 * whole time and wins if answered there, so a hold is only ever a second way to answer: whatever ends it other than the
 * Max's answer lets its `ask` go with `{off: true}`, and the hook client then prints nothing.
 *
 * Each hold's promise settles once. Listeners (the Max's cable session) hear each open and each close once, in that
 * order, and a close only once the store no longer holds it, so a listener that reads the store sees it gone. A
 * listener that closes a hold as it hears it open is told the close after every listener has heard the open: one later
 * in line may then hear an open whose hold is already gone, its close following.
 */
export class HeldQuestions {
  /** The open holds, by the Max's id; the core admits a bounded number of hooks at once, which bounds them here. */
  private readonly held = new Map<string, Held>()
  /** The same holds by session: Claude Code asks one question at a time in a session. */
  private readonly sessions = new Map<string, Held>()
  /** Core hold ids `gone` found no open hold for, oldest first. Its notice can come before its own hold: the devices
   *  process handles a notice at once and a call a microtask later (services/process.ts), and the socket hands it several
   *  in one tick. Without these the hold would open for a client already gone, and stay up on the Max for 600 s. */
  private readonly early = new Set<string>()
  private readonly listeners = new Set<(event: HeldEvent) => void>()
  /** Events still to tell, so one a listener causes waits until every listener has heard the one before it. */
  private readonly untold: HeldEvent[] = []
  private telling = false

  constructor(private readonly deps: HeldQuestionsDeps) {}

  hold(hold: QuestionHold): Promise<QuestionHoldAnswer> {
    if (this.early.delete(hold.holdId)) return Promise.resolve({ off: true })
    // No Max: the terminal's dialog alone, exactly as on main. A hold with no question has nothing to show it.
    if (!this.deps.maxLinked() || hold.questions.length === 0) return Promise.resolve({ off: true })
    // The newer one is what the session's dialog shows now: the older dialog ended, whatever ended it.
    const older = this.sessions.get(hold.sessionId)
    if (older) this.close(older, 'replaced', { off: true })
    return new Promise((resolve) => {
      const entry: HeldEntry = {
        id: `held:${this.deps.uuid()}`, holdId: hold.holdId, engine: hold.engine, sessionId: hold.sessionId,
        ...(hold.cwd !== undefined ? { cwd: hold.cwd } : {}), questions: hold.questions, openedAt: this.deps.now(),
      }
      const held: Held = { entry, resolve, cancel: this.deps.after(HELD_QUESTION_MS, () => this.close(held, 'timedOut', { off: true })) }
      this.held.set(entry.id, held)
      this.sessions.set(entry.sessionId, held)
      this.tell({ kind: 'open', entry })
    })
  }

  /**
   * The Max's answer: one per question, in the order asked, an option's label or the person's own words (the store does
   * not hold them to the options: words that match none are a free-text answer). Refused, the hold staying open to be
   * answered again, for an id not open, a count that is not the questions', or an answer empty or past the bound.
   */
  answer(id: string, answers: string[]): boolean {
    const held = this.held.get(id)
    if (!held || !Array.isArray(answers) || answers.length !== held.entry.questions.length) return false
    // Spaces alone are refused as an empty answer is: Claude would be told the person said nothing.
    const fit = (answer: unknown): boolean => typeof answer === 'string' && answer.trim() !== '' && answer.length <= MAX_ANSWER
    if (!answers.every(fit)) return false
    this.close(held, 'answeredOnDevice', { answers: [...answers] })
    return true
  }

  /** Claude Code's `PostToolUse` for AskUserQuestion: the session's question was answered, in the app or by the Max. It
   *  fires after the Max's answer too, which has already closed the hold: then there is nothing to close. */
  answered(sessionId: string): void {
    const held = this.sessions.get(sessionId)
    if (held) this.close(held, 'answeredInApp', { off: true })
  }

  /** The hold's HTTP client went (Esc in the terminal, Claude Code quit): nobody waits for its answer. */
  gone(holdId: string): void {
    for (const held of this.held.values()) {
      if (held.entry.holdId === holdId) {
        this.close(held, 'gone', { off: true })
        return
      }
    }
    this.early.add(holdId)
    if (this.early.size > MAX_EARLY_GONE) this.early.delete(this.early.values().next().value!)
  }

  /** The Max unlinked (unplugged, or a new hello without board 'max'): nothing is left to answer, so every dialog is the
   *  terminal's alone. */
  release(): void {
    for (const held of [...this.held.values()]) this.close(held, 'released', { off: true })
  }

  get(id: string): HeldEntry | undefined {
    return this.held.get(id)?.entry
  }

  bySession(sessionId: string): HeldEntry | undefined {
    return this.sessions.get(sessionId)?.entry
  }

  /** In the order they opened. */
  open(): HeldEntry[] {
    return [...this.held.values()].map((held) => held.entry)
  }

  /** Hears each open and each close; the result stops it. */
  listen(listener: (event: HeldEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Closes `held` once: a hold already closed, or one a newer hold of its session replaced, is left as it is. */
  private close(held: Held, reason: HeldCloseReason, answer: QuestionHoldAnswer): void {
    const { entry } = held
    if (this.held.get(entry.id) !== held) return
    this.held.delete(entry.id)
    if (this.sessions.get(entry.sessionId) === held) this.sessions.delete(entry.sessionId)
    held.cancel()
    held.resolve(answer)
    this.tell({ kind: 'close', entry, reason })
  }

  private tell(event: HeldEvent): void {
    this.untold.push(event)
    if (this.telling) return
    this.telling = true
    try {
      for (let next = this.untold.shift(); next; next = this.untold.shift()) {
        for (const listener of [...this.listeners]) {
          try { listener(next) } catch { /* the listener's fault is its own to say: the hold's state is already final */ }
        }
      }
    } finally {
      this.telling = false
    }
  }
}
