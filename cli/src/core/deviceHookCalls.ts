import { bounded, isRecord, minuteCounts } from './observedHook.js'

/**
 * The mod's inbox call, and the plugin's held question, checked and bounded here and then handed to the devices process,
 * which owns the voice inbox and the held questions; an inbox call with no dial watching is held here until one does, so
 * the mod's next poll reaches the devices at once. The core keeps only the open calls themselves, so a forged or
 * flooding hook costs it a small parse and a bounded map, never state that outlives the call. Nothing here answers a
 * permission prompt: the dial only shows one. A held question is the one answer path, and only an AskUserQuestion's.
 */
export interface InboxPoll {
  pollId: string
  sessionId: string
}

/** `off`: the devices could not hold the poll. */
export type InboxAnswer = { text?: string; off?: true }

/**
 * One question of a Claude Code AskUserQuestion that a linked Harness Max may answer, as the plugin's hook client
 * `harness device claude ask` posts it (docs/superpowers/specs/2026-11-26-harness-max-notify-reply-design.md). Only
 * questions: a permission prompt is never held.
 */
export interface HeldQuestion {
  question: string
  header?: string
  options: { label: string; description?: string }[]
  multiSelect: boolean
}

/** A held `ask`, forwarded to the devices: open until they answer, its client goes, or the devices let it go. */
export interface QuestionHold {
  /** Made by the core, as a poll's id. */
  holdId: string
  engine: 'claude'
  sessionId: string
  cwd?: string
  questions: HeldQuestion[]
}

/** `off`: nothing to print, the terminal's dialog alone (no Max, released, replaced, timed out). `answers`: one per
 *  question, in the order asked: an option's label, the person's own words, or labels joined by ", ". */
export type QuestionHoldAnswer = { off: true } | { answers: string[] }

/** The bounds of a held question, each a count of UTF-16 code units (`.length`), checked by the core and by the client
 *  that posts it (which cuts to them); a body past them is refused whole. */
export const HELD_QUESTION_BOUNDS = {
  questions: 4, options: 4, question: 1024, header: 64, label: 200, description: 400, answer: 2000, sessionId: 128,
  cwd: 1024, bodyBytes: 16 * 1024,
} as const

export interface DeviceHookPort {
  inboxPoll(poll: InboxPoll): Promise<InboxAnswer>
  inboxGone(pollId: string): void
  /** Held until the person answers on a Max, the devices let it go, or its client goes (then `questionGone`). */
  questionHold(hold: QuestionHold): Promise<QuestionHoldAnswer>
  /** The held `ask` went first: Esc in the terminal, or Claude Code quit. The devices close its question, with no toast. */
  questionGone(holdId: string): void
  /** The person answered in the terminal (the plugin's `PostToolUse`, `harness device claude answered`): the devices close
   *  that session's hold, if they hold one, and answer it off themselves. */
  questionAnswered(done: { engine: 'claude'; sessionId: string }): void
}

const MAX_SESSION_ID = 128
/**
 * The same number as cable/hosts/orca.ts's MAX_TEXT, the longest dial text every host path takes. The core imports
 * nothing from cable/, so it keeps its own; over it the poll is answered {} while the devices' inbox counts the words
 * taken, so the two must not differ.
 */
const MAX_TEXT = 20_000
/** One poll per session, so this bounds the sessions whose mod is held at once. */
const MAX_POLLS = 64
/** One hold per session too (Claude Code asks one question at a time in a session), so this bounds the sessions whose
 *  question is held at once. Each forwarded hold keeps its body, at most HELD_QUESTION_BOUNDS.bodyBytes, in the link's
 *  request until the devices answer: 64 of them is a megabyte at the most. */
const MAX_HOLDS = 64
/**
 * With no dial watching, the core holds the poll itself, as long as the devices would (cable/hosts/inbox.ts HOLD_MS):
 * answered at once, the mod would ask again only a minute later, and a dial plugged in meanwhile would find no poll.
 */
const HOLD_MS = 25_000
/** The mod takes {} sooner than 1 s for no hold and asks again a minute later (harness-device's HELD_MS): a dial that
 *  starts watching ends a younger hold only once it is this old, with room for the mod's own clock. */
const MIN_HOLD_MS = 1_500

const filled = (value: unknown, max: number): value is string => bounded(value, max) && value !== ''
/** Absent, or within its bound. */
const optional = (value: unknown, max: number): value is string | undefined => value === undefined || bounded(value, max)
const listOf = (value: unknown, max: number): value is unknown[] => Array.isArray(value) && value.length >= 1 && value.length <= max

export function parseInboxPoll(body: unknown): { sessionId: string } | null {
  if (!isRecord(body)) return null
  const { sessionId } = body
  return filled(sessionId, MAX_SESSION_ID) ? { sessionId } : null
}

export type QuestionCall =
  | { kind: 'hold'; engine: 'claude'; sessionId: string; cwd?: string; questions: HeldQuestion[] }
  | { kind: 'answered'; engine: 'claude'; sessionId: string }

/** One option, with only the fields it knows: what is not kept here never reaches the devices or the Max's screen. */
function parseOption(value: unknown): HeldQuestion['options'][number] | null {
  if (!isRecord(value)) return null
  const { label, description } = value
  if (!filled(label, HELD_QUESTION_BOUNDS.label) || !optional(description, HELD_QUESTION_BOUNDS.description)) return null
  return { label, ...(description === undefined ? {} : { description }) }
}

function parseQuestion(value: unknown): HeldQuestion | null {
  if (!isRecord(value)) return null
  const { question, header, options, multiSelect } = value
  if (!filled(question, HELD_QUESTION_BOUNDS.question) || !optional(header, HELD_QUESTION_BOUNDS.header)) return null
  if (typeof multiSelect !== 'boolean' || !listOf(options, HELD_QUESTION_BOUNDS.options)) return null
  const parsed = options.map(parseOption)
  if (parsed.some((option) => option === null)) return null
  return { question, ...(header === undefined ? {} : { header }), options: parsed as HeldQuestion['options'], multiSelect }
}

/**
 * The plugin's `ask` (a held AskUserQuestion) or `answered` (the person answered it in the terminal), checked against
 * HELD_QUESTION_BOUNDS and cut to the fields the core knows. A body past any bound, or with a control character in any
 * string, is refused whole: the client cuts and strips to them before it posts, so such a body was not written by it.
 * Claude Code's alone: no other engine's question is held yet (the design's Codex note), and a permission prompt never is.
 */
export function parseQuestionCall(body: unknown): QuestionCall | null {
  if (!isRecord(body)) return null
  const { engine, sessionId, cwd, questions, answered } = body
  if (engine !== 'claude' || !filled(sessionId, HELD_QUESTION_BOUNDS.sessionId)) return null
  // `answered` decides the shape. A body that both asks and says it was answered is neither, and is refused rather than
  // read as one: read as an answer, a forged hold would close the session's real one.
  if (answered !== undefined) return answered === true && questions === undefined ? { kind: 'answered', engine, sessionId } : null
  if (!optional(cwd, HELD_QUESTION_BOUNDS.cwd) || !listOf(questions, HELD_QUESTION_BOUNDS.questions)) return null
  const parsed = questions.map(parseQuestion)
  if (parsed.some((question) => question === null)) return null
  return { kind: 'hold', engine, sessionId, ...(cwd === undefined ? {} : { cwd }), questions: parsed as HeldQuestion[] }
}

/** The devices' answer to a hold of `count` questions, as the route may send it: one answer a question, each within its
 *  bound and with no control character (it becomes Claude Code's own input), or off. Read as unknown: a throw here would
 *  leave the call open until its client went. */
function heldAnswer(answer: unknown, count: number): 'off' | { answers: string[] } {
  if (!isRecord(answer) || answer.off !== undefined) return 'off'
  const { answers } = answer
  return Array.isArray(answers) && answers.length === count && answers.every((each) => filled(each, HELD_QUESTION_BOUNDS.answer))
    ? { answers: [...answers] as string[] } : 'off'
}

/**
 * One forwarded poll or held question, open until the devices answer or it ends first (its client went, or a newer one
 * for the session took its place). Ending first tells the devices, so they close what they hold, and drops their late
 * answer: a service call cannot be cancelled from the core.
 */
function openCall<T>(answer: Promise<T>, gone: AbortSignal, ended: T, tell: () => void, closed: () => void) {
  let open = true
  let resolve!: (value: T) => void
  const result = new Promise<T>((r) => { resolve = r })
  const close = (value: T, early: boolean): void => {
    if (!open) return
    open = false
    gone.removeEventListener('abort', end)
    closed()
    if (early) tell()
    resolve(value)
  }
  const end = (): void => close(ended, true)
  gone.addEventListener('abort', end)
  void answer.then((value) => close(value, false))
  return { result, end }
}

export interface DeviceHookCallsDeps {
  /** A dial is watching: a call to a devices process that is not running would start it. */
  ready(): boolean
  devices(): DeviceHookPort | undefined
  newId(): string
  log?: (line: string) => void
}

export function createDeviceHookCalls(deps: DeviceHookCallsDeps) {
  /** Open polls, session → ends it early. */
  const polls = new Map<string, () => void>()
  /** Open held questions, session → ends it early. */
  const holds = new Map<string, () => void>()
  /** The polls held here while no dial watches, session → ends it soon. */
  const held = new Map<string, () => void>()

  const port = (): DeviceHookPort | undefined => (deps.ready() ? deps.devices() : undefined)
  const tally = minuteCounts(['refused', 'over'] as const, {
    now: (kind) => `[devices] a dial hook call was ${kind === 'refused' ? 'refused' : 'over the bound'}; more are counted once a minute`,
    minute: (lost) => `[devices] dial hook calls in the last minute: ${lost.refused} refused, ${lost.over} over the bound`,
  }, deps.log ?? console.warn)

  /** A poll the devices hold, its text checked here. */
  function forward(devices: DeviceHookPort, sessionId: string, gone: AbortSignal, closed: () => void) {
    const pollId = deps.newId()
    const answer = devices.inboxPoll({ pollId, sessionId }).then(
      ({ text, off }): 'off' | { text?: string } =>
        off ? 'off' : typeof text === 'string' && text !== '' && text.length <= MAX_TEXT ? { text } : {},
      (): 'off' => 'off',
    )
    return openCall(answer, gone, 'off', () => devices.inboxGone(pollId), closed)
  }

  /** A poll held here: {} after HOLD_MS, or soon once a dial starts watching. One timer, cleared if it ends first. */
  function hold(sessionId: string, gone: AbortSignal, closed: () => void) {
    const since = performance.now()
    let answer!: (value: { text?: string }) => void
    const answered = new Promise<'off' | { text?: string }>((resolve) => { answer = resolve })
    let timer = setTimeout(() => answer({}), HOLD_MS)
    held.set(sessionId, () => {
      clearTimeout(timer)
      timer = setTimeout(() => answer({}), Math.max(0, since + MIN_HOLD_MS - performance.now()))
    })
    return openCall(answered, gone, 'off', () => clearTimeout(timer), closed)
  }

  return {
    async onInbox(body: unknown, gone: AbortSignal): Promise<'invalid' | 'off' | { text?: string }> {
      const poll = parseInboxPoll(body)
      if (!poll) { tally('refused'); return 'invalid' }
      // A client gone before its poll is held would never abort again, and its poll would wait for nobody.
      if (gone.aborted) return 'off'
      const { sessionId } = poll
      // The mod keeps one poll open, so an older one for the session is a client that went quiet: it gives up its place.
      polls.get(sessionId)?.()
      if (polls.size >= MAX_POLLS) { tally('over'); return 'off' }
      const closed = (): void => { polls.delete(sessionId); held.delete(sessionId) }
      const devices = port()
      const call = devices ? forward(devices, sessionId, gone, closed) : hold(sessionId, gone, closed)
      polls.set(sessionId, call.end)
      return call.result
    },

    /**
     * The plugin's held AskUserQuestion, or word that the person answered it in the terminal
     * (docs/superpowers/specs/2026-11-26-harness-max-notify-reply-design.md). Off is the route's 204: the `ask` prints
     * nothing and the terminal's dialog is all there is, as with no Max. An answer is one a question, in the order asked;
     * the client keys them by its own questions, never by anything the devices said.
     */
    async onQuestion(body: unknown, gone: AbortSignal): Promise<'invalid' | 'off' | { ok: true } | { answers: string[] }> {
      const call = parseQuestionCall(body)
      if (!call) { tally('refused'); return 'invalid' }
      const devices = port()
      if (!devices) return 'off'
      if (call.kind === 'answered') {
        // The devices hold the session's hold and answer it off themselves, as answered in the app (a toast on the Max).
        // Ending it here would tell them questionGone, which closes it as Esc does, with no toast.
        devices.questionAnswered({ engine: call.engine, sessionId: call.sessionId })
        return { ok: true }
      }
      // As a poll: a client gone before its hold is forwarded would never abort again.
      if (gone.aborted) return 'off'
      const { engine, sessionId, questions } = call
      // An older hold for the session is a dialog that ended with no word (an old plugin sends no PostToolUse): Claude
      // Code asks one question at a time in a session, so it gives up its place.
      holds.get(sessionId)?.()
      if (holds.size >= MAX_HOLDS) { tally('over'); return 'off' }
      const holdId = deps.newId()
      const answer = devices.questionHold({ holdId, engine, sessionId, ...(call.cwd === undefined ? {} : { cwd: call.cwd }), questions }).then(
        (held) => heldAnswer(held, questions.length),
        (): 'off' => 'off',
      )
      const open = openCall<'off' | { answers: string[] }>(answer, gone, 'off', () => devices.questionGone(holdId), () => holds.delete(sessionId))
      holds.set(sessionId, open.end)
      return open.result
    },

    /** A dial started watching: each poll held here ends with {}, so its mod asks again at once and reaches the devices. */
    watching(): void {
      for (const end of held.values()) end()
    },

    open(): { polls: number; holds: number } {
      return { polls: polls.size, holds: holds.size }
    },
  }
}
