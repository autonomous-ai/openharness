import { randomBytes } from 'node:crypto'
import type { QuestionStep } from '../engines/facets/questionControl.js'
import type { QuestionControlFor, QuestionControlSession, QuestionStepFailure } from './questionControl.js'
import type { RegisteredSession } from './registry.js'
import type { ProcessIdentity, SizedCapture } from './terminalTypes.js'
import type { AgentEngine } from '../engines/types.js'
import type { ShapedQuestion, QuestionRow, QuestionView, ReviewView, PaneView, PaneAsk, PersonDialog, QueuedReading } from '../engines/facets/screen.js'
export type { ShapedQuestion, QuestionRow, QuestionView, ReviewView, PaneView, FoundDialog } from '../engines/facets/screen.js'
import { contract as amp } from '../engines/amp/contract.js'
import { contract as kilo } from '../engines/kilo/contract.js'
import { approves, CHAT_ROW, declines, isApprovalDialog, offersApproval, TYPE_ROW, heldCard, parseRow, walkKeys } from '../engines/kit/questionPane.js'
import { stripAnsi } from '../engines/kit/pane.js'
import { lettersMark, requestMark } from '../engines/kit/requestMark.js'
import { errorKind, sid } from './log.js'
import { DIALOG_LINES } from './dialogLines.js'
import { processIdentityKey, sameProcessIdentity } from './terminalRuntime.js'
function multiSubmitKey(engine: AgentEngine): string { return engine === 'devin' ? 'Enter' : 'Tab' }
const STEP_MS = 350          // let the TUI repaint between keystrokes
const TEXT_MS = 250
/** How long an answer waits for a pane that is busy, a message being typed into it say, and how often it asks. An app
 *  gives up on its request after 15 s, and the answer's own keys take some of them. */
const ANSWER_WAIT_MS = 5_000
const ANSWER_RETRY_MS = 100
// A dialog still there this many looks after the key that submits it was not submitted: a slow repaint gets two (#6158).
const SUBMIT_LOOKS = 3
/** How many of the lists of choices a card was told with are kept: a pane goes between a few sizes. */
const CHOICES_KEPT = 8
// A permission's card waits until its pane is drawn anew (#6247): the look this long after the read that found it isn't.
// Claude Code 2.1.358 draws anew in 3 ms, and tmux passes a second change of width on up to 277 ms late.
const REDRAW_LOOK_MS = 300
const MAX_STEPS = 14         // hard bound on the drive loop (questions × keys), never spin on a stuck pane
// The longest answer value a dialog asks for: its longest options joined, with headroom (a reviewed text answer is
// capped at 1200 bytes). Every sender's answer reaches the core's own loop through answer(), so it is bounded there.
const ANSWER_BYTES_MAX = 4096
export const CAPTURE_LINES = 60

function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').replace(/[.…]+$/, '').trim()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Shape a raw AskUserQuestion input into the device form. Port of the hosted runtime’s `commanderQuestions`
 * (websocket.ts): `key` MUST stay the value the CLI matches answers by — prompt/question first — because
 * the device echoes it back as the answers-map key.
 */
export function shapeQuestions(questions: unknown): ShapedQuestion[] {
  return (Array.isArray(questions) ? questions : []).map((raw, i) => {
    const q = (raw ?? {}) as Record<string, unknown>
    const opts = Array.isArray(q.options) ? q.options : []
    return {
      key: (q.prompt as string) || (q.question as string) || (q.id as string) || (q.header as string) || `question_${i}`,
      q: (q.prompt as string) || (q.question as string) || '',
      options: opts
        .map((o) => String((typeof o === 'string' ? o : (o as Record<string, unknown>)?.label) ?? ''))
        .filter(Boolean),
      // Three spellings because three CLIs: `allow_multiple` (the hosted runtime), `multiSelect` (claude),
      // `multi_select` (devin — read from a real `ask_user_question` call in its SQLite store).
      multi: (q.allow_multiple as boolean) ?? (q.multiSelect as boolean) ?? (q.multi_select as boolean) ?? false,
    }
  })
}

/**
 * The engines whose every dialog numbers nothing, by how a row is reached: declared (engines/<name>/contract.ts),
 * so that answering one loads none of their code (docs/design/2026-10-08-other-engines-out-of-core.md).
 */
const WALKS: Partial<Record<AgentEngine, NonNullable<QuestionRow['walk']>>> = { amp: amp.questionWalk, kilo: kilo.questionWalk }

/** The keys that answer `row` of a dialog `engine` drew; exported for the golden that pins them (engines/otherScreens.golden.spec.ts). */
export function rowKeys(engine: AgentEngine, row: QuestionRow): string[] {
  // Amp's rows are stacked and Kilo's sit side by side (engines/{amp,kilo}/askQuestion.ts). For any other engine
  // the ROW says how it is reached: opencode numbers its ask dialog but not its permission prompt, so a
  // per-engine rule would break one of the two.
  const walk = WALKS[engine] ?? row.walk
  return walk === 'right' || walk === 'down' ? walkKeys(walk, row) : [row.number]
}

/**
 * A row as every client is offered it, and as a reviewed answer names it: a row answered on the computer (#5640) says
 * so after its label, so a dial, a window and the phone show it without knowing the mark, and an answer to it is refused
 * by the mark, whatever words it carries.
 */
const ON_COMPUTER_MARK = ' (answer on the computer)'
function offeredLabel(row: QuestionRow): string {
  return row.onComputer ? `${row.label}${ON_COMPUTER_MARK}` : row.label
}

/** A choice whose folder its pane broke inside the name, which stands cut there (engines/kit/questionPane.ts `doubt`,
 *  lib/paneQuestionMask.ts `IN_FOLDER`). */
const FOLDER_CUT = /^Yes, (?:.*\u2026 (?:during this session|from this project)|and don't ask again for .* commands in\u2026)$/

/** Whether [answer] is a choice a card left to the computer, whatever its pane shows since: its card may be told anew under
 *  its id, and its words begin with another choice's (matchRow). */
const leftToComputer = (answer: string, rows: QuestionRow[]): boolean =>
  (answer.endsWith(ON_COMPUTER_MARK) || FOLDER_CUT.test(answer)) && !rows.some((row) => !row.onComputer && row.label === answer)

/** Whether [step] would key a row answered on the computer (#5640): the drive refuses such a step whole, before any key.
 *  The only check: the worker's protocol takes no step naming one (`questionControlStep`'s closed field list). */
function keysOnComputer(step: QuestionStep): boolean {
  const rows = step.kind === 'select' || step.kind === 'text' ? [step.row]
    : step.kind === 'multiple' ? [...step.rows, ...step.freeText ? [step.freeText.row] : []] : []
  return rows.some(row => row.onComputer)
}

/** [permission]: words past a choice's own are no choice of it, as `Yes` with more after it may be another's (#6258). */
export function matchRow(rows: QuestionRow[], answer: string, permission = false): QuestionRow | null {
  const a = norm(answer)
  if (!a) return null
  // Words that begin or name a row answered on the computer, up to where its label is cut, are that row's before any
  // other's (#6166): `Yes, and always allow access to /w/a` is the folder's row, refused, never Yes once.
  const held = (r: QuestionRow) => { const words = norm(r.label.split('\u2026')[0]); return words.length >= 3 && (a.startsWith(words) || words.startsWith(a)) }
  return rows.find((r) => norm(r.label) === a)
    ?? (a.length >= 3 ? rows.find((r) => r.onComputer && held(r)) ?? rows.find((r) => norm(r.label).startsWith(a)) ?? (permission ? undefined : rows.find((r) => a.startsWith(norm(r.label)) && norm(r.label).length >= 3)) : undefined)
    ?? null
}

/** One question of a Claude Code AskUserQuestion call, as its PreToolUse hook sent it: masked and bounded there. */
export interface HookQuestion { question: string; options: string[] }

const fold = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * Whether [shown], a label on screen, is [label] or its start: a label that wraps shows its first line only, and one the
 * reader cut at the pane's edge ends in `…` (lib/paneQuestionMask.ts `maskBroken`). No lowercasing: the hook masks with
 * the screen's rules, so a masking that differs is a different label, and nothing is joined.
 */
function startOf(shown: string, label: string): boolean {
  const start = fold(shown).replace(/…$/, '').trimEnd()
  return start !== '' && fold(label).startsWith(start)
}

/**
 * Whether [shown], a whole dialog's question line, ends [question]: the reader takes the line right over row 1, the last
 * of a question that wraps, and marks a run the pane broke with `…` (lib/paneQuestionMask.ts `maskBroken`).
 */
function endOf(shown: string, question: string): boolean {
  const line = fold(shown).replace(/^…/, '').replace(/…$/, '').trim()
  return line !== '' && (shown.endsWith('…') ? fold(question).includes(line) : fold(question).endsWith(line))
}

/**
 * A cut Claude Code dialog (a `partial` view) made whole from the hook question whose options its rows show, by number:
 * the hook's question and every option, so the dial and the apps show it and answer it with key n as a whole dialog,
 * also for an option scrolled off. A dialog taller than its pane loses its title off the top, and Claude Code's
 * fullscreen renderer keeps no history to read it from (#4874). Null, and nothing announced, unless every row on screen
 * fits exactly one question's words.
 *
 * A whole dialog is joined too when its question line ends the hook's question and every option is on screen: whole,
 * the reader has only a wrapped question's last line, and a pane that grows or shrinks past the dialog would otherwise
 * make it another question, announced again under a new id, with an answer to the first refused.
 */
export function joinHookQuestion(view: QuestionView, hooks: readonly HookQuestion[]): QuestionView | null {
  const matches = hookMatches(view, hooks)
  return matches.length === 1 ? matches[0] : null
}

/** Every distinct view [hooks] make of [view] (joinHookQuestion): more than one, and what is drawn is no one's alone. */
function hookMatches(view: QuestionView, hooks: readonly HookQuestion[]): QuestionView[] {
  if (view.permission) return []
  const numbers = view.rows.map((row) => row.number)
  if (new Set(numbers).size !== numbers.length) return []
  const options = view.rows.filter((row) => !TYPE_ROW.test(row.label) && !CHAT_ROW.test(row.label))
  // Claude Code ends every AskUserQuestion dialog with its own `Type something.` row. A cut permission prompt has none,
  // and its `1. Yes` / `2. No` may repeat the labels of a question answered earlier in the turn: joined, `1` would
  // approve a command under that question's words.
  const typeRow = view.typeRow ?? view.rows.find((row) => TYPE_ROW.test(row.label))
  if (options.length < 2 || !typeRow) return []
  // Two questions of one call that the rows fit alike (two Yes/No questions) but whose words differ: the tab bar that
  // says which one is on screen is cut off, so neither is announced. The same question twice is one.
  const matches = hooks.flatMap((hook) => joinOne(view, options, typeRow, hook) ?? [])
  return matches.filter((match, i) => matches.findIndex((other) => JSON.stringify(other) === JSON.stringify(match)) === i)
}

function joinOne(view: QuestionView, options: QuestionRow[], typeRow: QuestionRow, hook: HookQuestion): QuestionView | null {
  const k = hook.options.length
  // Claude Code numbers its own rows right after the options: a row at another number is not this question's dialog.
  if (typeRow.number !== String(k + 1)) return null
  if (!view.partial && (options.length !== k || !endOf(view.question, hook.question))) return null
  for (const row of view.rows) {
    if (TYPE_ROW.test(row.label)) { if (row.number !== String(k + 1)) return null; continue }
    if (CHAT_ROW.test(row.label)) { if (row.number !== String(k + 2)) return null; continue }
    const n = /^[1-9]\d*$/.test(row.number) ? Number(row.number) : 0
    if (n < 1 || n > k || !startOf(row.label, hook.options[n - 1])) return null
  }
  // A row scrolled off shows no checked state, and an answer toggles rows by their state: a multi-select dialog joins
  // only with every option on screen, so a guessed state never toggles the wrong way.
  if (view.multi && options.length !== k) return null
  return {
    kind: 'question',
    ...(view.enterSubmits ? { enterSubmits: true } : {}),
    question: hook.question,
    rows: hook.options.map((label, i) => ({ number: String(i + 1), label, checked: options.find((row) => row.number === String(i + 1))?.checked ?? false })),
    multi: view.multi,
    typeRow,
    // Named by its asking as the screen's view is. The mark is the hook's words', so it stays as the pane cuts or shows them.
    ...(view.mark === undefined ? {} : { mark: requestMark(JSON.stringify([hook.question, hook.options])) }),
    // Where the cursor stands is the screen's, not the hook's: the question's own Submit row is pressed by it (#6158).
    ...(view.atSubmit ? { atSubmit: true as const } : {}),
  }
}

/**
 * Read an answer of texts joined with ", " as the texts that spell it, by index. A text may hold a comma itself, so
 * the answer is split only where every piece, trimmed, is a whole text (`key` of each the same) or blank. Of several
 * readings the fewest pieces wins; on a tie, the longest first piece, then the same rule on the rest. Null when no
 * reading spells the whole answer.
 *
 * The answer is outside text read in the core's own loop, so the work grows with its length times the texts' length:
 * a piece holds as many commas as the text it spells, so only runs of as many pieces as some text has are tried.
 * Trying every run of pieces held the core 12 s on a 3 KB answer; every run up to the text with the most commas,
 * 16 s on a 4 KB answer against a text of 2,000 (2026-11-18).
 */
export function partitionTexts(texts: string[], answer: string, key: (text: string) => string): number[] | null {
  // The first text of each key, as a find takes it; the key keeps every comma.
  const byKey = new Map<string, number>()
  texts.forEach((text, index) => { const k = key(text); if (k && !byKey.has(k)) byKey.set(k, index) })
  // How many pieces each text spans, most first, so a tie keeps the longest piece.
  const spans = [...new Set([...byKey.keys()].map((k) => k.split(',').length))].sort((a, b) => b - a)
  const parts = answer.split(',')
  // count[i]: the fewest texts that spell parts[i..], the first of them first[i], the rest from parts[next[i]].
  const count = Array<number>(parts.length + 1).fill(Infinity)
  const first = Array<number | undefined>(parts.length), next = Array<number>(parts.length)
  count[parts.length] = 0
  for (let i = parts.length - 1; i >= 0; i--) {
    // A blank piece (a stray or trailing comma) spells nothing, as the loose reading drops it: refusing it would
    // send a comma text back to that reading.
    if (!key(parts[i].trim())) { count[i] = count[i + 1]; next[i] = i + 1; continue }
    // Trimmed first, as the loose reading's pieces: norm drops a trailing full stop before it trims, so " No. " would
    // read "no.".
    for (const span of spans) {
      const j = i + span
      if (j > parts.length) continue
      const index = byKey.get(key(parts.slice(i, j).join(',').trim()))
      if (index !== undefined && count[j] + 1 < count[i]) { count[i] = count[j] + 1; first[i] = index; next[i] = j }
    }
  }
  if (count[0] === Infinity) return null
  const spelled: number[] = []
  for (let i = 0; i < parts.length; i = next[i]) if (first[i] !== undefined) spelled.push(first[i]!)
  return spelled
}

/** A multi-choice answer as the rows whose labels spell it (partitionTexts), each label read as matchRow's first test. */
export function partitionLabels(rows: QuestionRow[], answer: string): QuestionRow[] | null {
  return partitionTexts(rows.map((row) => row.label), answer, norm)?.map((index) => rows[index]) ?? null
}

/**
 * Pick the answer for the question the dialog is currently showing: the entry keyed by its own text.
 *
 * `positional` also takes the next unused entry when none names it. Only for a dialog the answer's
 * requestId proves it was written for: without that proof, an answer that names no question on screen
 * belongs to one that is gone, and typing it here would answer — or approve — something nobody saw.
 *
 * The text must be the question's OWN (case, spacing and a trailing `…` aside), never a prefix either way.
 * An approval is titled `Approve <header>: <argument>` and the header is shared by every prompt of its
 * kind: a key left from an earlier prompt — `Approve Bash command` (its argument unread) — was a prefix of
 * `Approve Bash command: rm -rf ~/projects` and pressed Yes on it, and an old full title named a
 * header-only prompt the other way round. A client echoes back the key it was announced, so the whole
 * text is always there to match; one it has cut is answered through its requestId (`positional`).
 *
 * `exact`: for an approval with no such proof. Its text to the letter: `rm -r Docs` is not `rm -r docs`, nor `ls .` `ls ..`.
 */
export function pickAnswer(
  answers: Record<string, string>,
  question: string,
  used: Set<string>,
  opts: { positional?: boolean; exact?: boolean } = {},
): { key: string; value: string } | null {
  const entries = Object.entries(answers)
  const q = norm(question)
  const byText = q ? entries.find(([k]) => opts.exact ? k === question : norm(k) === q) : undefined
  if (byText && !used.has(byText[0])) return { key: byText[0], value: byText[1] }
  if (!opts.positional) return null
  const next = entries.find(([k]) => !used.has(k))
  return next ? { key: next[0], value: next[1] } : null
}

/**
 * The id a dialog is announced under — the SAME function the watcher names it with, so the answer's
 * requestId can be checked against the dialog on screen at the moment of typing rather than against
 * whatever the watcher last saw (it polls every 1.5s, and forgets on a reset).
 *
 * An approval's says which asking it is too ([asking], kit/turnAsking.ts): the same words asked again after an answer
 * are another request, and the one still open is the same one (#6147). Its parts go in as a list, so none runs into the
 * next. With no asking known it is new every time: told once more is better than never told. The id is short, so
 * two requests could in theory share one: what counts is the check of the screen right before the key (drive), never the id.
 *
 * A question that carries a mark is named so too, with its place in its call, as the call's questions share one asking
 * (#6153). [view] is the dialog as the screen has it, never joined to its hook's words: a daemon started again has none.
 * One the engine's records can't be known to speak of (inDoubt) is new over a restart: its watcher holds it (heldRequestId).
 */
export function questionRequestId(sessionId: string, view: QuestionView, asking?: string | null): string {
  if (namedByWords(view)) return `q_${hash(sessionId + fingerprintOf(view))}`
  if (!asking || view.place === null) return `q_${randomBytes(4).toString('hex')}`
  return `q_${requestMark(JSON.stringify([sessionId, asking, ...view.place === undefined ? [] : [view.place], fingerprintOf(view)]))}`
}

/** Whether the asking [before], told while [call] was open, is over by [now] (both `turn|last call settled`,
 *  kit/turnAsking.ts): that call settled, or its turn ended. Another call that settled beside it moves the asking too, and
 *  says neither. */
export function askingOver(before: string, call: string | undefined, now: string): boolean {
  const turn = before.slice(0, before.indexOf('|') + 1)
  return !now.startsWith(turn) || (call !== undefined && now === `${turn}${call}`)
}

/**
 * The id a dialog the person answers in the terminal is announced under (#5479): its session and kind alone, so a
 * repaint never names it anew. No answer is checked against it: nothing is keyed into such a dialog.
 */
export function dialogRequestId(sessionId: string, dialog: PersonDialog): string {
  return `d_${hash(`${sessionId}|${dialog}`)}`
}

const QUEUED_ID = 'qu_'
/** What a dialog the person answers in the terminal is last seen as (QuestionWatcher.last), its kind after it. */
const DIALOG_SHOWN = 'dialog|'
/** The same of a question cut at its top (#6154). */
const CUT_SHOWN = `${DIALOG_SHOWN}cut`
/** The reads in a row a cut question stands through before it is told (#6154): one drawn or closing is not. */
const CUT_READS = 2
/** What a dialog waiting for its transcript is last seen as (QuestionWatcher.last), the reads it waited after it. */
const UNATTACHED = 'unattached|'
/** The reads such a dialog waits at most, just after a start, for the transcript that says which asking it is (#6147). */
const UNATTACHED_READS = 3
/** The same for an answer, in looks STEP_MS apart. */
const UNATTACHED_LOOKS = 6
/** Before what holds the id of a dialog named by its asking (QuestionWatcher.lastWords, heldBy). */
const ASKING_HELD = 'asking|'

/**
 * The id a question queued while the turn goes on is announced under (#5520): its session, the call that asked it and
 * its place in that call. It stays while the question waits, so a device that joins is told it again under it and the
 * dial does not ring again.
 */
export function queuedRequestId(sessionId: string, callId: string, index: number): string {
  return `${QUEUED_ID}${hash(`${sessionId}|${callId}|${index}`)}`
}

/** One question an agent queued while its turn goes on (#5520), as its hook sent it: masked and bounded there. */
export interface QueuedQuestion {
  requestId: string
  callId: string
  index: number
  question: string
  options: string[]
}

/**
 * Whether [shown], a title on the pane, is [asked]: equal once its spacing is folded. Never a start of it, so a title
 * the pane cut with `…` or broke mid-word is another question, and nothing is typed into it (#5520).
 */
export function sameTitle(shown: string, asked: string): boolean {
  return fold(shown) === fold(asked)
}

/**
 * The place among a queued question's own options of the one answer given (#5520), or -1. Exactly one answer, its value
 * one of the options exactly: never the row the engine adds, which is answered on the computer. A reviewed answer
 * carries that question alone, its words and options as announced, and no text answer: none is typed into it.
 */
function queuedOption(asked: QueuedQuestion, answers: Record<string, string>, payload: QuestionAnswerPayload): number {
  const values = Object.values(answers)
  const reviewed = payload.expectedQuestions
  if (values.length !== 1 || payload.freeTextKeys?.length || (reviewed && (reviewed.length !== 1
    || reviewed[0].q !== asked.question || JSON.stringify(reviewed[0].options) !== JSON.stringify(asked.options)))) return -1
  return asked.options.indexOf(values[0])
}

/** The one line an answer to a queued question leaves (#5520): what became of it by its code, and the keys pressed. */
function logQueued(sessionId: string, requestId: string, code: QueuedCode, keys: readonly string[], result: QuestionAnswerResult): QuestionAnswerResult {
  console.log(`[question] ${sid(sessionId)} queued answer · ${code} · keys ${keys.join(',') || 'none'} (req=${requestId})`)
  return result
}

/** Why an answer was not keyed. Sent back to the client as `question_response_result.error`. */
export type QuestionAnswerError = 'STALE_QUESTION' | 'AGENT_NOT_FOUND' | 'ANSWER_BUSY' | 'ANSWER_FAILED'

export type QuestionAnswerResult = { ok: true } | { ok: false; error: QuestionAnswerError; detail: string }

const STALE_CHANGED: QuestionAnswerResult = { ok: false, error: 'STALE_QUESTION', detail: 'That question changed before your answer arrived.' }
const STALE_GONE: QuestionAnswerResult = { ok: false, error: 'STALE_QUESTION', detail: 'That question is no longer open.' }
const typedSaid = (keyed: boolean): string => keyed ? 'after a key went in' : 'nothing typed'
const failed = (detail: string): QuestionAnswerResult => ({ ok: false, error: 'ANSWER_FAILED', detail })
/** A permission or question its own screen holds back from an answer from afar: its view scrolled up over it (#6144), or a
 *  draft in its box, which keys go into (#6173). Its card stays told, and its line says why nothing was typed. */
export type HeldBack = 'scrolled' | 'draft'
const KEYS_FAILED = failed('The answer could not be typed into the agent\'s terminal.')
const STUCK = failed('The question did not take the answer.')
const TICKS_NOT_TAKEN = failed('The ticks did not take, so nothing was sent.')
// Nothing was typed: the engine's worker had no room for the step, or was not there to take it.
const BUSY: QuestionAnswerResult = { ok: false, error: 'ANSWER_BUSY', detail: 'The agent could not take the answer just now. Nothing was typed. Try again.' }
// An answer to a queued question the drive would not type, or stopped typing (#5520), or to a row answered on the computer
// (#5640): the person answers it in the agent's terminal, where its row stays.
const ON_COMPUTER: QuestionAnswerResult = failed('Answer it on the computer.')

/** A question whose rows are walked to, its cursor off the first (engines/claude/screen.ts `walkedRows`, #6250): moved by
 *  hand, or left by our own walk. Its words are whole: any other cut one has none, or no row walked to. */
const cursorMoved = (view: PaneView): boolean =>
  view?.kind === 'question' && !!view.partial && !!view.question && view.rows[0]?.walk === 'down'

/** What became of an answer to a queued question (#5520): the one word its log line says, never the question's. */
type QueuedCode = 'submitted' | 'view_left_open' | 'no_line' | 'queued_message' | 'no_key' | 'view_open' | 'not_opened'
  | 'wrong_title' | 'not_an_option' | 'stuck' | 'keys_failed' | 'busy'

/** A queued question an answer is for, the session the watcher holds it under, and the option's place among its own. */
interface QueuedAnswer { owner: string; asked: QueuedQuestion; option: number }

/** A pane's text, with how it is drawn where its terminal says it. */
type CapturePane = (terminalTarget: string, historyLines?: number) => Promise<string | SizedCapture | null>
/** One read of a pane, and when it was asked for. */
type PaneRead = SizedCapture & { at: number }
async function readSized({ capture }: { capture: CapturePane }, target: string): Promise<PaneRead | null> {
  const at = performance.now(), read = await capture(target, CAPTURE_LINES)
  return typeof read === 'string' ? { text: read, at } : read && { ...read, at }
}

export interface AskQuestionDeps {
  questionControlFor: QuestionControlFor
  /** The question on screen, or what holds it back from a key (HeldBack). [cols]: how wide its pane is, where known. */
  readQuestion(session: RegisteredSession, capture: string, cols?: number): PaneView | HeldBack | Promise<PaneView | HeldBack>
  getSession: (sessionId: string) => RegisteredSession | undefined
  capture: CapturePane
  sendText: (terminalTarget: string, text: string) => Promise<boolean>
  sendKey: (terminalTarget: string, key: string) => Promise<boolean>
  /** Pins one backend locator for the whole multi-step dialog drive. */
  acquireControl?: (sessionId: string, opts?: { forAnswer?: boolean }) => (() => void) | null
  /** Which asking a dialog on this session's pane is now, as the watcher named it by (QuestionWatcherDeps.asking). */
  asking?: (sessionId: string) => string | null | undefined
  /** The id the watcher still holds for this session's question when `view` is that question (QuestionWatcher.heldRequestId). */
  heldRequestId?: (sessionId: string, view: QuestionView) => string | undefined
  /** Whether an id made of the words of `view` may be one let go already (QuestionWatcher.wasLetGo). */
  wasLetGo?: (sessionId: string, view: QuestionView) => boolean
  /** Whether the pane is drawn anew as far as `view` goes (QuestionWatcher.isDrawn). */
  isDrawn?: (sessionId: string, read: PaneRead, view: PaneView) => boolean
  /** The permission in `view` as it was told under `requestId`, whatever its pane's width now (QuestionWatcher.heldQuestion). */
  heldQuestion?: (sessionId: string, requestId: string, view: QuestionView) => QuestionView | undefined
  /** Whether the card open under `requestId` was told with `options`, now or before (QuestionWatcher.toldChoices). */
  toldChoices?: (sessionId: string, requestId: string, options: readonly string[]) => boolean
  /** The call open in that asking (QuestionWatcherDeps.openCall). */
  openCall?: (sessionId: string) => string | undefined
  /** Whether it is a question of the model's own (QuestionWatcherDeps.questionOpen). */
  questionOpen?: (sessionId: string) => boolean
  /** The questions of this session's latest AskUserQuestion hook the watcher keeps (QuestionWatcher.hookQuestions). */
  hookQuestions?: (sessionId: string) => readonly HookQuestion[] | undefined
  /** A key of an answer went into the dialog, whatever came of it, by the same ids as onAnswered (QuestionWatcher.noteKeyed). */
  onKeyed?: (sessionId: string, requestId: string) => void
  /** An answer went in: the question it answered, by each id the watcher could hold it under (QuestionWatcher.noteAnswered). */
  onAnswered?: (sessionId: string, requestId: string) => void
  /** The pane's whole reading, its queued part with it: what an answer to a queued question is typed behind (#5520). */
  readPane?(session: RegisteredSession, capture: string, cols?: number): PaneAsk | Promise<PaneAsk>
  /** The queued question the watcher holds under this id for this session (QuestionWatcher.queuedQuestion, #5520). */
  queuedQuestion?(sessionId: string, requestId: string): QueuedQuestion | undefined
  /** The drive's answer to it went in (QuestionWatcher.queuedAnswered, #5520). */
  queuedAnswered?(sessionId: string, requestId: string): void
  /** Injected for tests. */
  wait?: (ms: number) => Promise<void>
}

export interface QuestionAnswerPayload {
  /** Exact contents reviewed on the device; guarded submissions never use positional fallback. */
  expectedQuestions?: ShapedQuestion[]
  selectedLabels?: Record<string, string[]>
  freeTextKeys?: string[]
  allowPermissions?: boolean
  requestId?: string
  sessionId?: string
  agentId?: string
  answers?: Record<string, string>
}

/**
 * Owns the OUT side's pending map (requestId → session) and the IN side's pane driving. One answer at a
 * time per agent: a second `question_response` for a dialog already being driven is dropped, not queued.
 */
export class AskQuestionController {
  private pending = new Map<string, string>() // requestId → sessionId
  private driving = new Set<string>()         // sessionIds currently keying a dialog

  constructor(private readonly deps: AskQuestionDeps) {}

  /** Remember which session a mirrored question belongs to (the device may answer minutes later). */
  remember(requestId: string, sessionId: string): void {
    if (!requestId) return
    if (this.pending.size > 64) this.pending.delete(this.pending.keys().next().value as string)
    this.pending.set(requestId, sessionId)
  }

  async answer(payload: QuestionAnswerPayload, waited = 0): Promise<QuestionAnswerResult> {
    const requestId = payload.requestId ?? ''
    if (payload.expectedQuestions !== undefined && (!Array.isArray(payload.expectedQuestions) ||
        payload.expectedQuestions.length < 1 || payload.expectedQuestions.length > 4 ||
        payload.expectedQuestions.some(q => !q || typeof q.key !== 'string' || !q.key ||
          typeof q.q !== 'string' || !q.q || !Array.isArray(q.options) || !q.options.length ||
          q.options.some(option => typeof option !== 'string' || !option) ||
          typeof q.multi !== 'boolean' || (q.multi && !Array.isArray(payload.selectedLabels?.[q.key]))))) {
      return failed('The reviewed question metadata is invalid.')
    }
    if (payload.freeTextKeys !== undefined && (!payload.expectedQuestions || !Array.isArray(payload.freeTextKeys) ||
        payload.freeTextKeys.some(key => typeof key !== 'string' || !payload.expectedQuestions!.some(q =>
          q.key === key && q.canText === true && !q.multi)))) {
      return failed('The reviewed text answer metadata is invalid.')
    }
    const remembered = this.pending.get(requestId)
    const sessionId = payload.sessionId || payload.agentId || remembered || ''
    const answers = payload.answers && typeof payload.answers === 'object' ? structuredClone(payload.answers) : null
    // A value that is not text has no option to name, and reading one threw in the core's loop with the terminal held.
    if (!sessionId || !answers || Object.keys(answers).length === 0 ||
        Object.values(answers).some((value) => typeof value !== 'string')) {
      console.warn(`[question] ignoring answer with no session/answers (req=${requestId})`)
      return failed('The answer named no agent or carried no choice.')
    }
    // A dialog asks at most 4 questions in Claude Code and 3 in Codex; opencode and Kilo set no limit, but the drive keys
    // one question a step, so more than MAX_STEPS answers could never all go in.
    const values = Object.values(answers)
    const longest = values.reduce((max, value) => Math.max(max, Buffer.byteLength(value, 'utf8')), 0)
    if (values.length > MAX_STEPS || longest > ANSWER_BYTES_MAX) {
      console.warn(`[question] answer refused · ${values.length} answers, longest ${longest} bytes`)
      return failed('The answer is too long. Answer it in the terminal.')
    }
    const session = this.deps.getSession(sessionId)
    const terminalTarget = session?.agentId || session?.sessionId
    if (!terminalTarget) {
      console.warn(`[question] no terminal target for ${sessionId.slice(0, 8)} — answer dropped`)
      return { ok: false, error: 'AGENT_NOT_FOUND', detail: 'That harness is no longer running.' }
    }
    if (remembered) {
      const owner = this.deps.getSession(remembered)
      if ((owner?.agentId || owner?.sessionId) !== terminalTarget) return STALE_CHANGED
    }
    // The ids the watcher could have announced this dialog under: the session it was remembered for, and
    // the session as the registry knows it now.
    const owners = [...new Set([remembered, session?.sessionId].filter((id): id is string => !!id))]
    // A question queued while the turn goes on (#5520) is answered while the watcher holds it, and only with one of its
    // own options. Read once: nothing awaits from here to the drive's first capture, so the watcher cannot drop it between.
    let queued: QueuedAnswer | undefined
    if (requestId.startsWith(QUEUED_ID)) {
      const held = owners.flatMap((owner) => {
        const asked = this.deps.queuedQuestion?.(owner, requestId)
        return asked ? [{ owner, asked }] : []
      })[0]
      if (!held) {
        console.log(`[question] ${sessionId.slice(0, 8)} answered from device · refused · STALE_QUESTION, nothing typed (req=${requestId})`)
        return STALE_GONE
      }
      queued = { ...held, option: queuedOption(held.asked, answers, payload) }
      if (queued.option < 0) return logQueued(held.owner, requestId, 'not_an_option', [], ON_COMPUTER)
    }
    if (this.driving.has(terminalTarget)) {
      console.warn(`[question] ${sessionId.slice(0, 8)} answer dropped · already driving this dialog`)
      return { ok: false, error: 'ANSWER_BUSY', detail: 'Another answer is already being entered for this harness.' }
    }
    // `forAnswer`: a dialog is the engine waiting for input mid-turn, so the open turn must not block it.
    const release = this.deps.acquireControl?.(terminalTarget, { forAnswer: true })
    // Silence here is the failure mode this whole file exists to prevent: the device sends an answer,
    // nothing keys it in, and the pane sits on the dialog looking like a hung agent.
    if (this.deps.acquireControl && !release) {
      // From the start again after a wait: the agent and its question may be others by then.
      if (waited < ANSWER_WAIT_MS) {
        const kept = structuredClone(payload)
        await (this.deps.wait ?? sleep)(ANSWER_RETRY_MS)
        return this.answer(kept, waited + ANSWER_RETRY_MS)
      }
      console.warn(`[question] ${sessionId.slice(0, 8)} answer dropped · terminal control unavailable`)
      return { ok: false, error: 'ANSWER_BUSY', detail: 'The agent\'s terminal is busy. Try again.' }
    }
    this.driving.add(terminalTarget)
    try {
      // Inside the protected region: the lease is held from here, and a control port or a reviewed snapshot
      // that throws must still release it rather than leave the terminal busy with nothing typed.
      let native: QuestionControlSession | undefined, reviewed: QuestionAnswerPayload | undefined
      try {
        native = session ? this.deps.questionControlFor(session) : undefined
        reviewed = payload.expectedQuestions ? structuredClone(payload) : undefined
      } catch (error) {
        console.warn(`[question] ${sessionId.slice(0, 8)} answer dropped · ${errorKind(error)}`)
        return failed('The answer could not be prepared. Nothing was typed.')
      }
      const asked = { requestId, owners, keyed: false }
      const result = queued
        ? await this.driveQueued(terminalTarget, session!, requestId, queued, native)
        : await this.drive(terminalTarget, answers, this.deps.getSession(sessionId)?.engine ?? 'claude', payload.allowPermissions !== false, asked, reviewed, native)
      // Refused, its question may stand there still, and an agent not bound yet has no other name for it (#6250).
      if (result.ok) {
        this.pending.delete(requestId)
        for (const owner of owners) this.deps.onAnswered?.(owner, requestId)
      }
      // A queued answer's line is the drive's own, by its code (logQueued).
      if (queued) return result
      const outcome = result.ok ? 'submitted' : result.error === 'STALE_QUESTION' ? `refused · STALE_QUESTION, ${typedSaid(asked.keyed)}` : 'FAILED'
      // Counted by these words: an answer refused as its call was over, and one that went in with no record to tell (#6255).
      const standing = native?.standing?.(), record = standing === 'over' ? ', its call over' : standing === 'unknown' ? ', record unknown' : ''
      console.log(`[question] ${sessionId.slice(0, 8)} answered from device · ${outcome}${record} (req=${requestId || 'none'})`)
      return result
    } finally {
      this.driving.delete(terminalTarget)
      release?.()
    }
  }

  /**
   * Key the answers into the pane's dialog, question by question, ending on the review screen.
   *
   * Nothing is typed until the dialog on screen is shown to be the question the answer was written for:
   * its requestId when the answer carries one, else its own text. An answer can arrive late — the agent
   * moved on, another client answered, the next question of the form is up — and positionally matching
   * it to whatever is showing now is how a person's "Yes" lands on a permission prompt they never saw.
   */
  private async drive(
    terminalTarget: string,
    answers: Record<string, string>,
    engine: AgentEngine,
    allowPermissions: boolean,
    asked: { requestId: string; owners: string[]; keyed: boolean },
    reviewed?: QuestionAnswerPayload,
    native?: QuestionControlSession,
  ): Promise<QuestionAnswerResult> {
    const wait = this.deps.wait ?? sleep
    const apply = async (step: QuestionStep) => {
      const outcome = await this.applyStep(terminalTarget, engine, step, wait, native, lastAsked?.call)
      // Refused or over, no key was typed. One that failed may have gone in.
      if (outcome !== 'refused' && outcome !== 'over') {
        asked.keyed = true
        for (const owner of asked.owners) this.deps.onKeyed?.(owner, asked.requestId)
      }
      return outcome
    }
    const notEntered = (outcome: Awaited<ReturnType<typeof apply>>): QuestionAnswerResult | null =>
      outcome === 'refused' ? BUSY : outcome === 'over' ? STALE_CHANGED : outcome === 'failed' ? KEYS_FAILED : null
    // A step that would key a row answered on the computer is refused whole, before any key (#5640).
    const enter = async (step: QuestionStep) => {
      if (!keysOnComputer(step)) return notEntered(await apply(step))
      console.warn(`[question] ${terminalTarget.slice(0, 8)} answer names a row answered on the computer, nothing typed`)
      return ON_COMPUTER
    }
    let submitUncertain = false
    let looks = 0
    // The boxes an answer's ticks leave ticked, for the question's own Submit row to be checked against (#6158).
    let ticks: { question: string; labels: Set<string>; typed?: string } | undefined
    const used = new Set<string>()
    const reviewedComplete = () => !reviewed || used.size === reviewed.expectedQuestions!.length
    let lastQuestion = ''
    let lastAsked: { asking: string | null; call: string | undefined; place: number | null | undefined } | undefined
    let repeats = 0
    let blanks = 0
    let unattached = 0
    let answered = 0
    let gone = 0
    let undrawn = 0
    let unreadable = 0

    const generation = questionCaptureGeneration(this.deps.getSession(terminalTarget))
    for (let step = 0; step < MAX_STEPS; step++) {
      const current = this.deps.getSession(terminalTarget)
      if (!current || generation !== questionCaptureGeneration(current)) return STALE_CHANGED
      const capture = await readSized(this.deps, terminalTarget)
      if (reviewed && capture === null) return failed('The question could not be read.')
      if (generation !== questionCaptureGeneration(this.deps.getSession(terminalTarget))) return STALE_CHANGED
      let read: PaneView | HeldBack
      try { read = await this.deps.readQuestion(current, capture?.text ?? '', capture?.pane?.cols) }
      // Its pane was changing, or its reader was away: looked at again, before a key and after one.
      catch {
        if (++unreadable >= SUBMIT_LOOKS) return failed('The question could not be read.')
        await wait(STEP_MS)
        continue
      }
      unreadable = 0
      if (read === 'scrolled' || read === 'draft') return failed(DIALOG_LINES[read])
      let view = read
      if (generation !== questionCaptureGeneration(this.deps.getSession(terminalTarget))) return STALE_CHANGED
      // A pane not drawn anew yet, or whose session has no name to ask the watcher by, takes no key that approves (#6247):
      // looked at again, then a row that declines alone goes on.
      const anew = !capture || !this.deps.isDrawn || (asked.owners.length
        ? asked.owners.every((owner) => this.deps.isDrawn!(owner, capture, view)) : view?.kind !== 'question' || !approves(view))
      if (answered === 0 && !anew) {
        if (++undrawn < SUBMIT_LOOKS) { await wait(STEP_MS); continue }
        if (view?.kind === 'question') {
          if (!Object.values(answers).some(declines)) return ON_COMPUTER
          view = heldCard(view)
        }
      }
      // A Claude Code dialog is answered as the one the watcher announced from its hook question: the same join, so the
      // same words, and key n for option n, also for one scrolled off. Unjoined, a cut one stays cut (below).
      const onScreen = view?.kind === 'question' ? view : null
      if (engine === 'claude' && view?.kind === 'question') {
        view = joinHookQuestion(view, this.deps.hookQuestions?.(current.sessionId) ?? []) ?? view
      }
      // A permission whose pane has another width since it was told has the words of its card, so the rest of the drive
      // checks them letter for letter (#6172).
      const told = onScreen ? asked.owners.map((owner) => this.deps.heldQuestion?.(owner, asked.requestId, onScreen))
        .find((card) => card !== undefined) : undefined
      if (view?.kind === 'question' && told !== undefined) view = { ...view, question: told.question }
      if (answered === 0 && view?.kind === 'question' && view.unrecorded) {
        if (!Object.values(answers).some(declines)) return ON_COMPUTER
        view = { ...heldCard(view), question: view.question }
      }
      // A choice is sent by its own key, Claude Code's boxes to tick by the Enter or the review after them, its form by its
      // review alone: until that key ours never went in, and another hand ended a dialog that is over or gone (#6158).
      const form = !!lastAsked?.place
      const unsent = engine === 'claude' && !submitUncertain && (!!ticks || form)
      if (cursorMoved(view)) {
        if (answered === 0) return ON_COMPUTER
        // Where our own walk left it: the answer is in, its screen not drawn anew yet.
        view = null
      }
      if (!view) {
        // Nothing on screen: either the dialog was already gone, or the last keystroke submitted it. A screen caught mid-
        // repaint reads as nothing too, so the answer is taken only once nothing is there on two reads in a row (#6158).
        if (answered === 0 || !reviewedComplete()) return STALE_GONE
        if (++gone >= 2) return unsent ? STALE_GONE : { ok: true }
        await wait(STEP_MS)
        continue
      }
      // Gone too once another dialog stands in its place: the answer went in, nothing more is typed, and the watcher tells
      // the one drawn now. Other words are another's after a read with nothing there, every answer used (#6158): without
      // that read they may be the form's own next. The same words are another's only where the asking our key went into is
      // known to be over, or they stand at another place of its call (#6153): in doubt they are ours, not taken yet.
      const now = { asking: this.deps.asking?.(current.sessionId) ?? null, call: this.deps.openCall?.(current.sessionId), place: onScreen?.place }
      const over = !!lastAsked?.asking && !!now.asking && askingOver(lastAsked.asking, lastAsked.call, now.asking)
      // Ours unsent, no key goes to what is drawn now once it is another's: the same words once ours is over, other words
      // where ours was asked alone, a permission always. A form over is looked at again, as in doubt: the records can be a
      // call late, and its review would stand there untold.
      if (view.kind === 'question' && view.question && unsent && (view.question === lastQuestion ? over && !form
        : lastAsked?.place === 0 || (!view.typeRow && !keepsIdByWords(view)))) return STALE_CHANGED
      if (view.kind === 'question' && view.question && (view.question !== lastQuestion
        ? gone > 0 && Object.keys(answers).every((key) => used.has(key))
        : !namedByWords(view) && ((over && !unsent) || (lastAsked?.place && now.place && now.place !== lastAsked.place)))) {
        return reviewedComplete() ? { ok: true } : STALE_CHANGED
      }
      gone = 0
      if (!allowPermissions && view.kind === 'question' && view.permission) return failed('Permission prompts cannot be answered from here.')
      if (view.kind === 'question' && view.partial) {
        // The dialog's top is out of the pane. If we have keyed an answer it has not been taken yet;
        // give the TUI a beat. If we have not, there is nothing to match an answer against.
        if (answered === 0) { console.warn('[question] dialog scrolled out of view — cannot key an answer'); return failed('The question is scrolled out of view.') }
        if (++repeats >= 2) { console.warn('[question] dialog stuck (scrolled)'); return STUCK }
        await wait(STEP_MS)
        continue
      }
      if (view.kind === 'review') {
        // Reached by our own keys, this submits the form. Reached first, it means every question was
        // answered somewhere else — submitting would send answers this person never gave.
        if (answered === 0) return STALE_GONE
        if (!reviewedComplete()) return STALE_CHANGED
        if (view.unanswered) {
          console.warn(`[question] ${terminalTarget.slice(0, 8)} a question of the form is not answered — nothing sent`)
          return failed('A question is not answered, so nothing was sent.')
        }
        if (submitUncertain) {
          if (++looks >= SUBMIT_LOOKS) return failed('The answers could not be submitted.')
          await wait(STEP_MS)
          continue
        }
        const outcome = await apply({ kind: 'review', key: view.submitRow })
        if (outcome === 'refused') return BUSY
        if (outcome === 'over') return STALE_CHANGED
        if (outcome === 'failed') return failed('The answers could not be submitted.')
        // Read the pane again: the review gone is the form submitted, and one still there is an answer not taken.
        submitUncertain = true
        await wait(STEP_MS)
        continue
      }
      // Mid-repaint the question line can read blank for a capture (see parseQuestionPane). Neither its id
      // nor its text can be checked against a blank, so look again rather than judge the dialog by it.
      if (!view.question) {
        if (++blanks > 2) return answered > 0 && reviewedComplete() && !unsent ? { ok: true } : failed('The question could not be read.')
        await wait(STEP_MS)
        continue
      }
      blanks = 0
      // Our ticks keyed, the cursor on the question's own Submit row: Enter sends the boxes as they stand, so they are read
      // first and must be the answer's, each of them and no other (#6158).
      if (view.atSubmit && ticks && ticks.question === view.question && view.question === lastQuestion) {
        // Claude Code draws typed words in the free-text row's place, ticked: that row is the typed answer, not a box.
        const wanted = ticks, typedRow = wanted.typed === undefined ? undefined
          : view.rows.find((row) => row.checked && row.label === wanted.typed!.trim())
        const shown = view.rows.filter((row) => row.checked && row !== typedRow).map(offeredLabel)
        ticks = undefined
        if ((view.typeRow?.checked === true || !!typedRow) !== (wanted.typed !== undefined) || shown.length !== wanted.labels.size || shown.some((label) => !wanted.labels.has(label))) {
          console.warn(`[question] ${terminalTarget.slice(0, 8)} the boxes on screen are not the answer's — nothing sent`)
          return TICKS_NOT_TAKEN
        }
        const sent = notEntered(await apply({ kind: 'review', key: 'Enter' }))
        if (sent) return sent
        submitUncertain = true
        await wait(STEP_MS)
        continue
      }
      // Our question still there after the Enter that sends it: a slow repaint, until it has had its looks.
      if (submitUncertain && view.question === lastQuestion) {
        if (++looks >= SUBMIT_LOOKS) return failed('The answers could not be submitted.')
        await wait(STEP_MS)
        continue
      }
      // The same question still showing after we acted on it: give the TUI one more beat to repaint,
      // then treat it as stuck rather than hammering the pane with more keystrokes. Never consume a
      // second answer for it.
      if (view.question === lastQuestion) {
        if (++repeats >= 2) { console.warn(`[question] ${terminalTarget.slice(0, 8)} dialog stuck on a question of ${view.question.length} chars`); return STUCK }
        await wait(STEP_MS)
        continue
      }
      repeats = 0
      lastQuestion = view.question
      // The lead's call that settles beside a subagent's dialog says nothing of it.
      lastAsked = notTheLeads(onScreen, this.deps.questionOpen?.(current.sessionId)) ? { ...now, asking: null, call: undefined } : now

      // Is this the question the answer was for? Only the FIRST one needs the id: every later screen is
      // one our own keys advanced to, and must be named by its text (below). A question whose dialog moved
      // since it was announced keeps the id the watcher announced; an approval never does (keepsIdByWords), and the
      // same words asked again since are another one (#6147). The id is the screen's, as the watcher made it.
      let positional = false
      if (answered === 0 && asked.requestId) {
        if (told === undefined && !asked.owners.some((owner) => (onScreen && questionRequestId(owner, onScreen, this.deps.asking?.(owner)) === asked.requestId
            && !this.deps.wasLetGo?.(owner, onScreen))
          || this.deps.heldRequestId?.(owner, view) === asked.requestId)) {
          // Just after a start, which asking this is can't be told until its transcript is attached: look again.
          if (!namedByWords(view) && !inDoubt(onScreen) && unattached < UNATTACHED_LOOKS
            && asked.owners.some((owner) => this.deps.asking && this.deps.asking(owner) === undefined)) {
            unattached++
            lastQuestion = ''
            await wait(STEP_MS)
            continue
          }
          console.warn(`[question] ${terminalTarget.slice(0, 8)} answer for req=${asked.requestId} arrived after the dialog changed to a question of ${view.question.length} chars — nothing typed`)
          return STALE_CHANGED
        }
        positional = true
      }

      // Out of answers with the dialog still up = a multi-QUESTION dialog whose next question the device
      // hasn't been shown yet. Leave it open: the watcher pushes that one and the device answers it next.
      const expected = reviewed?.expectedQuestions?.find(q => q.q === view.question)
      const same = !!expected && expected.multi === view.multi && JSON.stringify(expected.options) === JSON.stringify(view.rows.map(offeredLabel))
      // A permission's choices can change under its id as its pane changes size, and a phone may still show those it was told
      // with first: taken too, for a choice that stands now as it did.
      const before = !same && !!expected && positional && isApprovalDialog(view) && !view.multi && !expected.multi
        && asked.owners.some((owner) => this.deps.toldChoices?.(owner, asked.requestId, expected.options))
      if (before && !(expected.options.includes(answers[expected.key]) && view.rows.filter((row) => !row.onComputer && row.label === answers[expected.key]).length === 1)) return ON_COMPUTER
      if (reviewed && !same && !before) {
        // A request id proves the initial dialog; every reviewed screen must also match its full choices.
        return answered > 0 && reviewedComplete() ? { ok: true } : STALE_CHANGED
      }
      const picked = expected
        ? (!used.has(expected.key) && typeof answers[expected.key] === 'string'
          ? { key: expected.key, value: answers[expected.key] } : null)
        : pickAnswer(answers, view.question, used, { positional, exact: !positional && (view.permission === true || !keepsIdByWords(view)) })
      if (!picked) {
        if (answered > 0 && reviewedComplete()) return { ok: true }
        console.warn(`[question] ${terminalTarget.slice(0, 8)} no answer names the question of ${view.question.length} chars — ${typedSaid(asked.keyed)}`)
        return STALE_CHANGED
      }
      if ((!anew && answered > 0) || leftToComputer(picked.value.trim(), view.rows)) return ON_COMPUTER
      used.add(picked.key)
      answered++

      if (reviewed?.freeTextKeys?.includes(picked.key)) {
        // Spoken words are explicitly text, even when they happen to equal an option label.
        // A permission prompt can never acquire consent through this path.
        if (!expected?.canText || view.permission || view.multi || !view.typeRow ||
            !picked.value.trim() || Buffer.byteLength(picked.value, 'utf8') > 1200 ||
            /[\x00-\x09\x0b-\x1f\x7f]/.test(picked.value)) return failed('The text answer cannot be entered into this question.')
        const typed = await enter({ kind: 'text', row: view.typeRow, text: picked.value })
        if (typed) return typed
        continue
      }

      if (view.multi) {
        // A reviewed answer lists its labels. An unreviewed one is one string of labels joined with ", " (the hn TUI,
        // the dial's `answer`, the device `question.answer` API), read by the labels on screen because a label may
        // hold a comma; only an answer they cannot spell is cut on every comma and matched loosely, piece by piece.
        const labels = reviewed?.selectedLabels?.[picked.key] ?? []
        if (reviewed && (!labels.length || labels.some(label => !view.rows.some(row => offeredLabel(row) === label)))) return failed('That answer matches no option.')
        // Core chooses the exact approved set; the engine owns toggling and advancing its UI.
        const rows = reviewed ? view.rows.filter(row => row.checked !== labels.includes(offeredLabel(row)))
          : (partitionLabels(view.rows, picked.value) ?? picked.value.split(',').map(label => matchRow(view.rows, label.trim())))
            .filter((row): row is QuestionRow => !!row && !row.checked)
        const freeText = !reviewed && !rows.length && view.typeRow ? { row: view.typeRow, text: picked.value } : undefined
        ticks = { question: view.question, ...(freeText ? { typed: freeText.text } : {}),
          labels: new Set(reviewed ? labels : [...view.rows.filter((row) => row.checked), ...rows].map(offeredLabel)) }
        const toggled = await enter({ kind: 'multiple', rows, ...(freeText ? { freeText } : {}) })
        if (toggled) return toggled
        continue
      }

      const row = reviewed ? view.rows.find(row => offeredLabel(row) === picked.value) ?? null : matchRow(view.rows, picked.value, view.permission === true || approves(view))
      if (row) {
        // By words alone, the choice as the card was told last, to the letter (#6255).
        const was = told?.rows[view.rows.indexOf(row)]
        if (!reviewed && told && !row.onComputer && (!was || offeredLabel(was) !== row.label)) return STALE_CHANGED
        const selected = await enter({ kind: 'select', row })
        if (selected) return selected
        continue
      }
      if (reviewed) return failed('That answer matches no option.')
      if (!view.typeRow) { console.warn(`[question] ${terminalTarget.slice(0, 8)} no option matched an answer of ${picked.value.length} chars and no free-text row`); return failed('That answer matches no option.') }
      const typed = await enter({ kind: 'text', row: view.typeRow, text: picked.value })
      if (typed) return typed
    }
    return STUCK
  }

  /**
   * Key the answer to a question queued while the turn goes on (#5520), only behind its own queued line: open it with
   * the hint's key, check the view that opened is this question's, press its option's digit, and read that the pane took
   * it. Any mismatch types nothing more, and the answer says to answer it on the computer, where its row stays.
   * - Never Esc: once the view closes, Esc in the composer interrupts the turn.
   * - Never Enter: the digit selects and submits at once, and an Enter after it would land in the composer.
   * - A view to close (not this question's, or one the engine left open on the next) is closed by its footer's own
   *   main-prompt key, read from the pane as the hint's key is: the leader's call on the spec's Decision 5, step 3.
   */
  private async driveQueued(
    target: string,
    session: RegisteredSession,
    requestId: string,
    { owner, asked, option }: QueuedAnswer,
    native?: QuestionControlSession,
  ): Promise<QuestionAnswerResult> {
    const wait = this.deps.wait ?? sleep
    const keys: string[] = []
    const end = (code: QueuedCode, result: QuestionAnswerResult) => logQueued(owner, requestId, code, keys, result)
    // A pane that cannot be read is no reading: nothing is typed on it.
    const look = async (): Promise<PaneAsk | null> => {
      try {
        const capture = await readSized(this.deps, target)
        return capture === null || !this.deps.readPane ? null : await this.deps.readPane(session, capture.text, capture.pane?.cols)
      } catch {
        return null
      }
    }
    // A key the port refused typed nothing (busy). One that failed may have gone in (keys_failed): nothing more is typed,
    // and the pane decides the row from then on.
    const press = async (step: QuestionStep, key: string): Promise<'busy' | 'keys_failed' | null> => {
      const outcome = await this.applyStep(target, session.engine, step, wait, native)
      if (outcome === 'done' || outcome === 'uncertain') keys.push(key)
      return outcome === 'done' ? null : outcome === 'refused' ? 'busy' : 'keys_failed'
    }
    const stopped = (code: 'busy' | 'keys_failed') => end(code, code === 'busy' ? BUSY : KEYS_FAILED)

    // 1. Only from the queued line, with its own hint's key Harness can name: never into a view already open (the
    //    person's, or one left open), never behind a queued message, whose hint the same key would edit, and never under
    //    a question or a dialog. A draft in the composer does not block: the view hides it and gives it back whole.
    const first = await look()
    const reading = first?.queued
    if (reading?.view) return end('view_open', ON_COMPUTER)
    if (reading?.message) return end('queued_message', ON_COMPUTER)
    if (!reading?.line || first?.question || first?.dialog) return end('no_line', ON_COMPUTER)
    const hint = reading.line.key
    if (!hint) return end('no_key', ON_COMPUTER)
    let failure = await press({ kind: 'press', key: hint }, hint)
    if (failure) return stopped(failure)

    // 2. The view it opened, read up to twice more, as after the digit: a read can land before the repaint, and one such
    //    read is no proof the key opened nothing. It must be this question's: its title whole, never a start of it, so
    //    one the pane cut is another (Review Focus 3), and its options this question's own, then the one row the engine
    //    adds.
    let opened = (await look())?.queued
    for (let read = 1; !opened?.view && read < 3; read++) {
      await wait(STEP_MS)
      opened = (await look())?.queued
    }
    if (!opened?.view) return end('not_opened', ON_COMPUTER)
    const view = opened.view
    if (!sameTitle(view.title, asked.question) || view.options.length !== asked.options.length + 1
      || asked.options.some((label, i) => !sameTitle(view.options[i], label))) {
      failure = view.mainPrompt ? await press({ kind: 'press', key: view.mainPrompt }, view.mainPrompt) : null
      return failure ? stopped(failure) : end('wrong_title', ON_COMPUTER)
    }

    // 3. The option's digit, its place among the question's own options: never the row the engine adds.
    const digit = String(option + 1)
    failure = await press({ kind: 'select', row: { number: digit, label: asked.options[option], checked: false } }, digit)
    if (failure) return stopped(failure)

    // 4. Taken only on a sign of it, judged against the view read just before the digit:
    //    (a) its title shows once more among those waiting to be submitted and those the pane shows sent to the model at
    //        once, the two counted together: two calls can ask the same thing, and an earlier answer of that title moving
    //        from waiting to sent is not this one;
    //    (b) the view moved on to another question with its count fallen, as the captures show of one version that sends
    //        at once (moving between the questions keeps the count, and a view left on one reads like a lone one).
    //    A view that closed is no sign: it closes too when the engine drops the answer, as the turn ends or is interrupted,
    //    or the person skips, presses Esc or sends a message (#5520 review, M1). Else, after two more reads, the stopping
    //    drive's STUCK: nothing is claimed, and the row still closes once the block leaves the pane.
    const titled = (reading: QueuedReading | undefined) =>
      [...reading?.submitted ?? [], ...reading?.sent ?? []].filter((title) => sameTitle(title, asked.question)).length
    const before = titled(opened)
    const count = view.of?.n ?? 1
    let after: QueuedReading | undefined
    for (let read = 1; ; read++) {
      after = (await look())?.queued
      const moved = !!after?.view && !sameTitle(after.view.title, asked.question) && (after.view.of?.n ?? 1) < count
      if (titled(after) > before || moved) break
      if (read === 3) return end('stuck', STUCK)
      await wait(STEP_MS)
    }

    // 5. The answer is in. A view left open on another question is closed by its main-prompt key, so the next answer
    //    starts from the queued line again. One that stays is left for the person, and the next answer finds no queued
    //    line and types nothing.
    let code: QueuedCode = 'submitted'
    if (after?.view) {
      const prompt = after.view.mainPrompt
      const back = !!prompt && !await press({ kind: 'press', key: prompt }, prompt) && !!(await look())?.queued?.line
      code = back ? 'submitted' : 'view_left_open'
    }
    this.deps.queuedAnswered?.(owner, requestId)
    return end(code, { ok: true })
  }

  /**
   * One approved step, through the engine's worker when it has a control. 'uncertain': a key had gone to the terminal
   * before the engine's worker failed. The pane decides on the next read (the dialog gone: the answer went in); nothing
   * is typed again, since the port stays bound to that worker.
   */
  private async applyStep(target: string, engine: AgentEngine, step: QuestionStep, wait: (ms: number) => Promise<void>,
    native?: QuestionControlSession, call?: string): Promise<'done' | 'failed' | QuestionStepFailure> {
    if (!native) return await this.applyLegacyStep(target, engine, step, wait) ? 'done' : 'failed'
    if (await native.apply(step, call).catch(() => false)) return 'done'
    return native.failure?.() ?? 'failed'
  }

  /** Other engines keep their existing navigation until their migration batch. */
  private async applyLegacyStep(target: string, engine: AgentEngine, step: QuestionStep, wait: (ms: number) => Promise<void>): Promise<boolean> {
    if (step.kind === 'review') return this.deps.sendKey(target, step.key)
    // A press (#5520) comes only from an engine with a worker control; this branch keeps the union total.
    if (step.kind === 'press') {
      if (!await this.deps.sendKey(target, step.key)) return false
    } else if (step.kind === 'select') {
      for (const key of rowKeys(engine, step.row)) {
        if (!await this.deps.sendKey(target, key)) return false
        await wait(TEXT_MS)
      }
    } else if (step.kind === 'text') {
      if (!await this.typeFreeText(target, step.row, step.text, wait)) return false
    } else {
      for (const row of step.rows) {
        if (!await this.deps.sendKey(target, row.number)) return false
        await wait(TEXT_MS)
      }
      if (step.freeText && !await this.typeFreeText(target, step.freeText.row, step.freeText.text, wait)) return false
      if (!await this.deps.sendKey(target, multiSubmitKey(engine))) return false
    }
    await wait(STEP_MS)
    return true
  }

  /** True while a dialog is being keyed — the watcher pauses so a half-driven dialog isn't re-announced. */
  isDriving(sessionId: string): boolean {
    const session = this.deps.getSession(sessionId)
    return this.driving.has(session?.agentId || session?.sessionId || sessionId)
  }

  /** Free-text answer (a voice answer is always free text): open the "Type something." row, type, Enter. */
  private async typeFreeText(terminalTarget: string, typeRow: QuestionRow, text: string, wait: (ms: number) => Promise<void>): Promise<boolean> {
    if (!await this.deps.sendKey(terminalTarget, typeRow.number)) return false
    await wait(TEXT_MS)
    if (!await this.deps.sendText(terminalTarget, text)) return false
    await wait(TEXT_MS)
    return this.deps.sendKey(terminalTarget, 'Enter')
  }
}

// ── watching a terminal for an open question ─────────────────────────────────────────────────────

export interface QuestionWatcherDeps {
  /** The pane's question, and the dialog the person waits on there (#5479), from one read. [cols]: how wide it is, where known. */
  readPane(session: RegisteredSession, capture: string, cols?: number): PaneAsk | Promise<PaneAsk>
  /** Reads the session's record to its end, or for a second: what a card `unrecorded` waits for before it is told first. */
  readRecord?: (sessionId: string) => Promise<unknown>
  getSession: (sessionId: string) => RegisteredSession | undefined
  capture: CapturePane
  /** Skip the capture entirely when nobody is listening for [sessionId]'s question — nothing would consume it. */
  hasDevice: (sessionId: string) => boolean
  /** Which asking a dialog on this session's pane is now, by its engine's own records (kit/turnAsking.ts, #6147).
   *  Null: not known, as with no reader given. Undefined: its transcript is not attached yet. */
  asking?: (sessionId: string) => string | null | undefined
  /** The call open in that asking, by its id, where one is known (facets/live.ts `call`). */
  openCall?: (sessionId: string) => string | undefined
  /** Whether that call is a question of the model's own (facets/live.ts `question`). */
  questionOpen?: (sessionId: string) => boolean
  /** A dialog is open on screen. Fires ONCE per distinct question (until it changes or closes). `queued`: one asked while
   *  the turn goes on, which holds no message behind it (#5520). */
  onQuestion: (sessionId: string, requestId: string, questions: ShapedQuestion[], detail?: { permission: boolean; dialog: string; queued?: true; command?: string; whole?: boolean }) => void
  /** A dialog only the person can answer, in the terminal, is on screen (#5479): said once while it stays, by its kind,
   *  and closed as a question is (`onQuestionGone`). */
  onDialog?: (sessionId: string, requestId: string, dialog: PersonDialog) => void
  /**
   * An announced dialog LEFT the screen — answered somewhere else, or abandoned.
   *
   * This is the other half of `onQuestion`, and it was missing: a question answered in the app (or in the
   * pane by hand) simply stopped being on screen, the watcher forgot it, and every OTHER client went on
   * showing it. On the dial that is a screen you cannot leave without dismissing a question that no longer
   * exists. The pane is the only source of truth here — there is no server-side question object — so
   * "gone from the pane" is the only signal there is.
   */
  onQuestionGone?: (sessionId: string, requestId: string) => void

  /** True while that session's dialog is being keyed by an answer already in flight. */
  isDriving?: (sessionId: string) => boolean
  /** A hook said this session waits (`awaitDialog`), and two polls in a row since found no dialog: nothing is asked there. */
  onClear?: (sessionId: string) => void
  /** Its conversation bound (#5650): what was held under the launch read's key [from] is the session's, [to], from now. */
  onRekey?: (from: string, to: string) => void
}

const POLL_MS = 1500
/** How long the pane read before a prompt stands for the turn it starts: past this, that turn's own start
 *  is read instead (a prompt that never became a turn). Turns were seen to start 8 s after their prompt
 *  under load. */
const PROMPT_BASELINE_MS = 120_000
// Consecutive empty polls before a question is declared gone.
//
// NOT 1. A capture taken mid-repaint parses as no-dialog, and announcing a close on that would yank a
// live question off the dial's screen — the exact failure this feature exists to prevent, inverted.
// Two ticks costs 1.5s of delay on a real close and makes a flicker unable to cause one.
const GONE_TICKS = 2
// One told over a draft: its box emptied, Claude Code draws a plan 1.5 s later (2.1.358, #6222), so two polls can both fall
// between and the same wait would ring twice. By the reads, as nothing here says that it still waits: a command it let run
// is the same open call.
const DRAFT_GONE_TICKS = 3
// How long a pane is read on after its turn ends, or from an attach that finds no turn open (linger). An engine can
// draw a dialog as its turn ends, after that end is read (#5326); a window, not the rest of the session, so an idle
// agent costs no reads once it has passed. Counted in reads, not on a clock: a poll that reads nothing (no client to
// tell, an answer being typed, a read still in flight) spends none of it, so a client that connects after a restart
// still hears of a dialog drawn as the daemon came up, and a read in flight as the window ends completes.
const AFTER_TURN_MS = 10_000
const AFTER_TURN_READS = Math.ceil(AFTER_TURN_MS / POLL_MS)
// Past its window, a question kept open past its turn (endTurn) is read once every SLOW_READ_MS, for KEPT_READ_MS at
// most, while a client is there to tell: a menu answered by hand, or one that left the pane, is seen to close within
// SLOW_READ_MS, and one left drawn for good costs KEPT_READ_MS / SLOW_READ_MS reads, then none until the next turn.
// Counted in polls of the one shared clock, as the window is: no timer of its own.
const SLOW_READ_MS = 30_000
const SLOW_READ_TICKS = Math.ceil(SLOW_READ_MS / POLL_MS)
const KEPT_READ_MS = 30 * 60_000
const SLOW_READS = Math.ceil(KEPT_READ_MS / SLOW_READ_MS)
// A window that has had no client to tell for this long ends unread: a session no one is watching costs nothing. The
// next client that joins starts it again (reset).
const NO_CLIENT_MS = 10 * 60_000
const NO_CLIENT_TICKS = Math.ceil(NO_CLIENT_MS / POLL_MS)
/** Minutes from each read with no dialog to the next, the last repeated. The one definition, for two readers. The devices'
 *  look outside a pane (#5644, cable/hosts/dialogLook.ts) takes every step while a process runs: 6 reads the first hour,
 *  2 an hour after. A launch read (#5650) takes the first five, then stops at its cap (LAUNCH_READ_MS). */
export const BACK_OFF_MIN: readonly number[] = [1, 2, 4, 8, 16, 30]
/** No launch read begins past this from its launch (#5650): 12 reads with no dialog, then none until the bind. */
export const LAUNCH_READ_MS = 60 * 60_000
/** Launch records kept, one an agent while it runs (LaunchRead.end): past it the oldest goes, and its agent's next look
 *  may read that launch again, within a cap of its own. */
export const LAUNCHES_MAX = 256
// The sessions whose hook questions are kept. A hook can come for a session the watcher never stops (its turn never
// seen to start or end), so the oldest goes past this.
const HOOK_SESSIONS_MAX = 64
/** A pane Harness opened, read from its launch until its conversation binds (#5650, readLaunch). */
interface LaunchRead {
  /** The key it is read under: a resume's session id, else its agent id. */
  key: string
  /** Which launch of its agent this is: another pane, or another process in it (a restart), is another, read again. */
  launch: string
  /** The engine's process, once seen: a launch is looked at before it is, and while a restart swaps it. */
  process: ProcessIdentity | null
  startedAt: number
  /** Its step in BACK_OFF_MIN: back at the first once a read shows a dialog, as #5644's look does. */
  step: number
  /** When its next read is due while it waits; null while it reads, holds a dialog, or ended. */
  dueAt: number | null
  reads: number
  /** Null while it reads. Over, it is kept while its agent runs, so a scan's next look at the same launch starts nothing,
   *  an unbind after the bind included: `cap`, past its cap, and what it holds is still handed over at the bind; `bound`,
   *  handed over. */
  end: null | 'cap' | 'bound'
}

// The queued questions a session holds (#5520): a call asks at most 4 (hookServer.ts HOOK_QUESTION_BOUNDS). Past this
// the newest is dropped, since the oldest is shown first.
const QUEUED_MAX = 16

/** A session's queued questions (#5520), and what the watcher read of them on the pane. */
interface Queued {
  /** Oldest first: in the order the calls came, then in each call's own. */
  questions: QueuedQuestion[]
  /** The turn's latest calls taken: a hook posted twice is posted again at once, and adds its questions once. */
  calls: string[]
  /** The block showed since the questions were kept. Only then does its leaving drop them: the hook can come before
   *  the pane draws it. */
  seen: boolean
  /** Reads in a row without the block. */
  misses: number
  /** Reads in a row of the block with no dialog on the pane. */
  alone: number
  /** The titles dropped as answered since the pane's submitted list last read empty. */
  answered: string[]
  /** The opened view read last: its title and how many questions it counts. */
  view: { title: string; n: number } | null
}

// Amp and codex are here for their PERMISSION prompt, not a question tool — neither has one. That prompt
// is drawn only in the pane and recorded nowhere, so polling the pane is the only way it is ever seen.
// Codex needs no parser of its own: it draws numbered rows under a `Press enter to confirm or esc to
// cancel` footer, which is the shared parser's anchor exactly (`__fixtures__/permission-codex.txt`), and
// the question it lands on is the command itself. Membership in this set is what starts the poll, so an
// engine belongs here only once something can actually read its pane.
const QUESTION_ENGINES = new Set<AgentEngine>(['claude', 'commandcode', 'codex', 'cursor', 'devin', 'hermes', 'opencode', 'muse', 'amp', 'kilo', 'grok', 'agy', 'copilot'])

/** Does this engine ever paint a question dialog? Callers use it to decide whether to watch its pane. */
export function pollsQuestions(engine: AgentEngine): boolean {
  return QUESTION_ENGINES.has(engine)
}

/**
 * The OUT half. The transcript's AskUserQuestion `tool_use` line is not the source: Claude Code writes it about as the
 * dialog is drawn (0.3 s before it on 2.1.337 and 2.1.358, up to 0.1 s after it on 2.1.209), so it says a question was
 * asked, not what an answer's key would go into now. The dialog itself is on screen the whole time it is waiting.
 *
 * So while a turn is open, and for a while after it or an attach (linger), we read the pane. This also means
 * the question survives an adapter restart and re-announces to a device that attaches mid-question — neither
 * of which a one-shot event could do.
 */
export class QuestionWatcher {
  /** The waits a hook said whose screen showed no ask, since the daemon started (noteGone). */
  private unreadWaits = 0
  /** The sessions watched; [read]: a read of its pane came since its watch began (dialogShown's first read, #6144).
   *  [cut]: see Watch (#6154). */
  private readonly watching = new Map<string, Watch>()
  /** sessionId → the question last told, by its id, its rows and whether it was told cut (#6154): what a join, a blank read
   *  and the end of a watch leave, read only while the session holds that id still (toldOf), gone when the id closes. */
  private readonly toldRows = new Map<string, Told>()
  /** sessionId → the reads left in its window (linger). A watched session not here has a turn open, read until it ends. */
  private readonly readsLeft = new Map<string, number>()
  /** sessionId → the dialog of its announced question as the pane last showed it: what a turn's end leaves drawn. */
  private readonly shown = new Map<string, AsRead>()
  /** sessionId → the id of its announced question when an answer to it went in through the daemon (noteAnswered). */
  private readonly answered = new Map<string, string>()
  /** sessionId → the id of its question kept open past its turn's end (endTurn) or its window's: read slowly after (slowRead). */
  private readonly kept = new Map<string, string>()
  /** sessionId → the read its turn's end is taking (readAtTurnEnd), until it decides. */
  private readonly turnEndReads = new Map<string, { cancelled: boolean }>()
  /** sessionId → its kept question's slow reads past the window: polls to the next, and reads left (slowRead). */
  private readonly slow = new Map<string, { wait: number; left: number }>()
  /** sessionId → polls in a row its window has had no client to tell (NO_CLIENT_TICKS). */
  private readonly noClient = new Map<string, number>()
  /** Sessions whose window ended with no client to tell: the next client to join has them read again (reset). */
  private readonly unread = new Set<string>()
  private timer: NodeJS.Timeout | undefined
  private readonly pendingPolls = new Map<string, { cancelled: boolean }>()
  /** sessionId → the read its turn's start is taking (noteTurnStart), and the dialog that start found as the turn before's. */
  private readonly pendingBaselines = new Map<string, { cancelled: boolean; before: AsRead | undefined }>()
  private last = new Map<string, string>() // sessionId → fingerprint of the question last seen
  private lastId = new Map<string, string>()  // sessionId → requestId of the announced question
  /** sessionId → what its id is held by (heldBy), which asking it was told as, what makes the ids of a dialog in doubt this
   *  watch's own (own), how many waited with it at the last read (waiting), how wide it was drawn then (width), whether a
   *  poll since found it gone (missed), whether a key from here went into it (keyed), what it is held by over a change of
   *  height (resized, #6258), its card with the pane's size then (told, #6247), and the choices it was told with, last
   *  the newest (choices). */
  private lastWords = new Map<string, Asked & { by: string; waiting: number; width?: number; missed?: boolean; keyed?: boolean; resized?: Resized; told: { view: QuestionView; size?: string; undrawn?: boolean }; choices: string[] }>()
  /** sessionId → the permission last let go at another width than it was told at, or as another call asks in its words: its id,
   *  and its asking then (#6172, #6255). */
  private readonly letGoMoved = new Map<string, { id: string | undefined; asking: string | null }>()
  /** The dialog of the open card, when its command was known whole. */
  private readonly wholeDialog = new Map<string, string>()
  private misses = new Map<string, number>()  // sessionId → consecutive polls with no dialog
  /** Watched sessions known to wait with nothing told of it since: a hook said so, or, `true`, a read found a dialog
   *  named by its asking that waits for its transcript (askingOf). */
  private readonly told = new Map<string, boolean>()
  private readonly blocked = new Map<string, string>()
  /** sessionId → the dialog that was ALREADY on the pane when this turn began. */
  private readonly preTurn = new Map<string, AsRead>()
  /** sessionId → the pane as the daemon read it right before typing a prompt: its dialog, if any, and when. */
  private readonly beforePrompt = new Map<string, { left: AsRead | null; at: number }>()
  /** sessionId → the questions of its latest AskUserQuestion hook, oldest note first (noteHookQuestions). */
  private readonly hooks = new Map<string, readonly HookQuestion[]>()
  /** sessionId → the cut dialog last left unannounced, and why: said once, not at every poll. */
  private readonly unjoined = new Map<string, string>()
  /** sessionId → what its agent queued while its turn goes on, from its hook (noteQueuedQuestions, #5520). */
  private readonly queued = new Map<string, Queued>()
  /** The sessions whose turn ended in the batch being run, holding queued questions whose block showed (endTurn). */
  private readonly ending = new Set<string>()
  /** agentId → its pane's launch read (#5650). */
  private readonly launches = new Map<string, LaunchRead>()
  /** The one timeout every launch read's next read waits on: no clock runs between them. */
  private launchTimer: NodeJS.Timeout | undefined
  /** sessionId → the launch read's key it was read under before the bind (rekey): a dialog's id stays that key's. */
  private readonly idKey = new Map<string, string>()

  constructor(private readonly deps: QuestionWatcherDeps) {}

  /**
   * A turn just began — remember any dialog already on the pane, so it is not
   * announced as this turn's question.
   *
   * A dialog belonging to a turn cannot have been on screen before that turn's
   * first byte. That invariant is the only way to tell "waiting for an answer"
   * from "answered a moment ago and still drawn", because a pane looks
   * identical either way.
   *
   * MEASURED: the daemon attached to a Codex that had just been asked about an
   * update and answered in the app. Its first capture, 0.8s into the NEXT turn,
   * still held that prompt — so the dial was shown a question nobody was being
   * asked, and it stood there for 25s until the engine's output scrolled it out
   * of the captured window.
   *
   * Deliberately NOT applied on attach: re-announcing a genuinely open dialog to
   * a client that arrives mid-question is a feature, and there is no turn
   * boundary there to reason from.
   */
  noteTurnStart(sessionId: string): void {
    // Two starts can come in one batch: the first one's read, cancelled below, still says what stood before both.
    const before = this.preTurn.get(sessionId) ?? this.pendingBaselines.get(sessionId)?.before
    // The reads that missed it go with it: this start's own read may find it drawn, and a wait said next has its own two.
    if (this.preTurn.delete(sessionId)) this.misses.delete(sessionId)
    this.cancelPending(sessionId)
    // Queued questions live only within their turn (#5520), and its end drops them, but for those whose block showed,
    // held for an answer that restarts the turn (endTurn says why). Ones whose block never showed came from a hook held
    // past that end, and would stand for this turn's (core review L5). A hook of this turn that lands before its start
    // is seen goes too: no row and nothing typed, as with no hook at all.
    if (this.queued.get(sessionId)?.seen === false) this.queued.delete(sessionId)
    // The daemon typed this turn's prompt, and read the pane as it did: what was on it then is the turns
    // before's, and nothing drawn since is (notePrompt says why).
    const typed = this.beforePrompt.get(sessionId)
    this.beforePrompt.delete(sessionId)
    if (typed && Date.now() - typed.at <= PROMPT_BASELINE_MS) {
      if (typed.left) this.preTurn.set(sessionId, typed.left)
      return
    }
    const pending = { cancelled: false, before }
    this.pendingBaselines.set(sessionId, pending)
    void (async () => {
      try {
        const session = this.deps.getSession(sessionId)
        const target = session?.agentId || session?.sessionId
        if (!target || session?.active === false || (session?.engine && !pollsQuestions(session.engine))) return
        const generation = questionCaptureGeneration(session)
        const capture = await readSized(this.deps, target)
        if (pending.cancelled || generation !== questionCaptureGeneration(this.deps.getSession(sessionId))) return
        const read = await this.deps.readPane(session!, capture?.text ?? '', capture?.pane?.cols), view = read.question
        if (pending.cancelled || generation !== questionCaptureGeneration(this.deps.getSession(sessionId))) return
        // Cut by its pane (#6154), or under a draft (#6173), it may be the turn before's still, and is known for it once read
        // whole.
        if (before !== undefined && ((view?.kind === 'question' && view.partial) || read.dialog === 'draft')) {
          this.preTurn.set(sessionId, before)
          return
        }
        if (!view || view.kind !== 'question' || !view.question || view.rows.length === 0 || cursorMoved(view)) return
        const left = isStill(view, before)
        // Only if nothing has been announced for this turn yet: the capture takes
        // a moment, and a dialog that opened inside that window is this turn's.
        // The turn before's is not, though it was told cut since (#6154).
        if (this.lastId.has(sessionId) && !left) return
        // A permission not known for the lead's own is no earlier turn's of it: it waits, unless answered from here (#6172).
        if (notTheLeads(view, true) && !left) return
        this.preTurn.set(sessionId, asRead(view))
      } catch {
        // A failed read supplies no baseline. Keep watching for a fresh dialog.
      } finally {
        if (this.pendingBaselines.get(sessionId) === pending) this.pendingBaselines.delete(sessionId)
      }
    })()
  }

  /**
   * The daemon is typing a prompt, and `capture` is the pane as it read it right before (core/input.ts
   * messageWriter): the honest "before this turn" for the turn that prompt starts.
   *
   * A capture taken when the turn is SEEN to start can be too late for that. The turn is seen to start
   * from the transcript, after the prompt is confirmed typed, and an engine can draw its question before
   * that: measured in the soak run (e2e/endurance.e2e.ts) under load, Codex took the prompt at 20:42:54.9
   * (its prompt hook), drew its question a moment later, and the turn was seen to start at 20:43:02.2, 7 s
   * on. The capture at that start held the turn's own question, recorded it as the turns before's, and it
   * was never announced: the agent waited on a question no window or device was shown.
   *
   * A read that failed supplies nothing: the turn's start reads the pane itself, as before.
   */
  notePrompt(sessionId: string, capture: string | null, view: PaneView): void {
    const session = this.deps.getSession(sessionId)
    if (capture === null || !session || (session.engine && !pollsQuestions(session.engine))) return
    const dialog = view && view.kind === 'question' && view.question && view.rows.length > 0 && !cursorMoved(view) ? asRead(view) : null
    this.beforePrompt.set(sessionId, { left: dialog, at: Date.now() })
  }

  /** Poll this session's pane while its turn is open (called on turn_started): until the turn ends (linger) or stop. */
  start(sessionId: string): void {
    // A turn that starts inside a window is read until it ends, not until the window passes.
    this.readsLeft.delete(sessionId)
    this.slow.delete(sessionId)
    this.noClient.delete(sessionId)
    // The last turn's end read is the last turn's: this turn owns its question now (readAtTurnEnd).
    this.cancelTurnEndRead(sessionId)
    if (!this.watch(sessionId)) return
    // A turn that starts in the batch whose end holds its queued questions takes them on (#5520, endTurn says why)...
    this.ending.delete(sessionId)
    // ...and says the row again now, in the batch, before the recaps tell this start. So does a start told while
    // watching (the open turn's start told again at a re-attach, core/transcripts/attach.ts `resumed`): the devices of
    // the person's other computer are told it too.
    this.sayHeld(sessionId)
  }

  /**
   * Says the queued row held again, at a turn's start, before the recaps tell that start (the funnel starts the watcher
   * first). The phone lets go of a question at its turn's end (mobile/lib/state/app_state.dart `_cancelTurnActivity`),
   * told a moment before in this batch, so one not said again is lost there while the agent still waits (#5687). The
   * devices of the person's other computer keep a queued one's place through a start only when it is said again
   * (services/devices.ts farQueued). This computer's devices need no second word: they ask which question is open.
   * The oldest kept, as a tick would. None when no queued row is held, or its questions went (the session forgotten).
   */
  private sayHeld(sessionId: string): void {
    const next = this.queued.get(sessionId)?.questions[0]
    if (next && this.lastId.get(sessionId)?.startsWith(QUEUED_ID)) this.sayQueued(sessionId, next)
  }

  /**
   * Poll this session's pane for a window of AFTER_TURN_READS reads, and slowly past it while a question is open
   * (slowRead, KEPT_READ_MS at most); then stop reading. After `'turn'`: its turn just ended, so a turn's watch ends with the window too. After
   * `'attach'`: no turn is known to be open, but one may be (an attach that runs again in a long turn), so a turn's
   * watch is left as it is. One count per watched session, spent by the poll the watch already runs: no timer of its own.
   */
  linger(sessionId: string, after: 'turn' | 'attach'): void {
    if (after === 'attach') { this.readAgain(sessionId); return }
    this.openWindow(sessionId)
    this.endTurn(sessionId)
  }

  /**
   * A pane Harness opened, seen before its conversation binds (core/main.ts `agentHere`: a create, a fork, a restart, a
   * resume, a restore, a scan): read from its launch on this path, so a screen the engine waits on the person at before any hook
   * (an update, a sign-in, a trust question) rings as a turn's dialog does (#5650). Nothing reads it otherwise: no turn
   * runs, and the attach comes only with the bind. Under the key a bound row's reads take later: its session id for a
   * resume, else its agent id, which the registry resolves too. A bound row is never read here, so neither is a pane
   * whose engine sent any hook, a wait among them.
   */
  readLaunch(session: RegisteredSession): void {
    if (session.boundAt !== null || session.active === false || !pollsQuestions(session.engine)) return
    // Each look of a scan sees the same launch again: it starts nothing, nor once capped or bound (an unbind after). A
    // restart is a launch of its own, and so is one after a core's restart, whose records went with it.
    const launch = `${session.registeredAt}|${session.primaryRuntimeKey}`
    // A restart keeps its pane (#6250), so its process tells it: left on the old launch's slow reads, a dialog the old engine
    // stood at read as open for up to SLOW_READ_MS more.
    const process = session.processIdentity ?? null
    const before = this.launches.get(session.agentId)
    if (before?.launch === launch && (!process || !before.process || sameProcessIdentity(process, before.process))) {
      before.process ??= process
      return
    }
    if (before) this.endLaunch(session.agentId, before, 'replaced')
    const key = session.sessionId || session.agentId
    this.launches.set(session.agentId, { key, launch, process, startedAt: Date.now(), step: 0, dueAt: null, reads: 0, end: null })
    if (this.launches.size > LAUNCHES_MAX) {
      const [agentId, oldest] = this.launches.entries().next().value as [string, LaunchRead]
      this.endLaunch(agentId, oldest, 'evicted')
    }
    this.readAgain(key)
  }

  /** The launch read [key] is read under for [session]'s agent, while it reads or past its cap, until the bind. */
  private launchOf(key: string, session: RegisteredSession | undefined): LaunchRead | undefined {
    const read = session && this.launches.get(session.agentId)
    return read && read.end !== 'bound' && read.key === key ? read : undefined
  }

  /**
   * A launch read's window passed with nothing open: its next read waits its step of #5644's back-off, 1, 2, 4, 8 and 16
   * minutes, on one timeout for every launch. Counted in polls of the shared clock, as a kept question's slow reads are,
   * it would wake the daemon about 2,400 times an hour for each unbound pane; this way it wakes it once a read.
   */
  private backOff(agentId: string, launch: LaunchRead): void {
    const dueAt = Date.now() + BACK_OFF_MIN[Math.min(launch.step, BACK_OFF_MIN.length - 1)] * 60_000
    launch.step++
    if (dueAt - launch.startedAt >= LAUNCH_READ_MS) { this.endLaunch(agentId, launch, 'cap'); return }
    launch.dueAt = dueAt
    this.armLaunches()
  }

  /**
   * Past its cap, no launch read begins on a clock: a dialog's slow reads (backOff schedules no step past it), or a window
   * a client's coming (clientCame), a device's join (reset) or an answer (noteAnswered) would open. Checked where every
   * read begins, the tick, so no path is left out; such a window costs one tick of the clock, once, as the key is then
   * neither unread nor kept. What it holds stays told until the bind hands it over (bound) or its row goes, and is read
   * once a join (readPastCap), so its close is seen. Whether it is past.
   */
  private capped(agentId: string, launch: LaunchRead): boolean {
    if (Date.now() - launch.startedAt < LAUNCH_READ_MS) return false
    this.unwatch(launch.key)
    this.unread.delete(launch.key)
    this.kept.delete(launch.key)
    this.endLaunch(agentId, launch, 'cap')
    return true
  }

  private armLaunches(): void {
    if (this.launchTimer) clearTimeout(this.launchTimer)
    this.launchTimer = undefined
    let next = Infinity
    for (const launch of this.launches.values()) if (launch.dueAt !== null && launch.dueAt < next) next = launch.dueAt
    if (next === Infinity) return
    // Unref'd: a launch read never holds the daemon's process up.
    this.launchTimer = setTimeout(() => this.launchesDue(), Math.max(0, next - Date.now()))
    this.launchTimer.unref()
  }

  /** Each launch read now due gets one read, on the shared clock; one whose row bound since hands over instead. */
  private launchesDue(): void {
    this.launchTimer = undefined
    const now = Date.now()
    for (const [agentId, launch] of this.launches) {
      if (launch.dueAt === null || launch.dueAt > now) continue
      launch.dueAt = null
      const session = this.deps.getSession(agentId)
      if (!session || session.active === false) this.agentGone(agentId)
      else if (session.boundAt !== null) this.bound(session)
      // No client to tell: no read, and no clock while there is none. The next client to come gets a window (clientCame).
      else if (!this.deps.hasDevice(launch.key)) this.unread.add(launch.key)
      else this.openWindow(launch.key, 1)
    }
    this.armLaunches()
  }

  /**
   * One line a launch read, when it ends: how and after how many reads, never what the screen said. Bound or capped, its
   * record stays (LaunchRead.end); gone, replaced by its agent's next launch, or the oldest past LAUNCHES_MAX, it goes.
   */
  private endLaunch(agentId: string, launch: LaunchRead, why: 'bound' | 'cap' | 'gone' | 'replaced' | 'evicted'): void {
    if (launch.end === null) console.log(`[question] ${sid(launch.key)} launch read ended · ${why} · reads=${launch.reads}`)
    const waiting = launch.dueAt !== null
    launch.dueAt = null
    if (why === 'bound' || why === 'cap') launch.end = why
    else this.launches.delete(agentId)
    if (waiting) this.armLaunches()
  }

  /**
   * Its agent stopped running here (core/main.ts `agentEnded`), or its row is gone: its launch read, reading or over,
   * goes with it, so no record outlives its agent.
   */
  agentGone(agentId: string): void {
    const launch = this.launches.get(agentId)
    if (launch) this.endLaunch(agentId, launch, 'gone')
  }

  /**
   * [session] bound since its launch read began: the read ends, and what it holds under the agent's key moves to the
   * session's (rekey). Told by the first watch of the session (the attach the bind runs, core/transcripts/attach.ts), a
   * read of the launch's own key, or its due read, whichever comes first. Whether it handed over here.
   */
  private bound(session: RegisteredSession): boolean {
    const launch = this.launches.get(session.agentId)
    if (!launch || launch.end === 'bound' || session.boundAt === null) return false
    if (launch.key !== session.sessionId) this.rekey(launch.key, session.sessionId)
    // Capped before it bound: what it held is the session's all the same, with no second line.
    this.endLaunch(session.agentId, launch, 'bound')
    return true
  }

  /**
   * The bind (#5650): what the watcher holds under a launch read's key [from] moves to the session's [to], so a dialog
   * drawn across the bind keeps the request id it rang under and rings once: the next read finds it as it last was, and
   * its close goes out under that id. Read no more under [from]. With no handover, a dialog still drawn at the bind (a
   * Codex screen drawn around its first prompt) took a new id, and the dial and the window rang a second time.
   */
  private rekey(from: string, to: string): void {
    this.unwatch(from)
    this.unread.delete(from)
    for (const held of [this.last, this.lastId, this.lastWords, this.misses, this.shown, this.kept, this.answered, this.wholeDialog, this.toldRows, this.letGoMoved] as Map<string, unknown>[]) {
      const value = held.get(from)
      held.delete(from)
      if (value !== undefined) held.set(to, value)
    }
    if (this.lastId.has(to)) this.idKey.set(to, this.idKey.get(from) ?? from)
    this.idKey.delete(from)
    this.deps.onRekey?.(from, to)
  }

  /**
   * A dialog or question a launch read holds past its cap gets one read, under [only] or under every key (#5650): a
   * client came, a device joined, or an answer went in. Past the cap nothing reads it on a clock, so a screen skipped
   * in the pane before any prompt (Codex's update) left Needs you on until the bind or its row went. One read a join,
   * on the shared clock for two ticks, the read and its window's end (tick): none for a launch that holds nothing.
   */
  private readPastCap(only?: string): void {
    for (const [agentId, launch] of this.launches) {
      if (only !== undefined && launch.key !== only) continue
      if (launch.end === null) this.capped(agentId, launch)
      if (launch.end === 'cap' && this.lastId.has(launch.key)) this.openWindow(launch.key, 1)
    }
  }

  /** A window of reads from now, unless a turn's own watch runs: that reads until its turn ends. */
  private readAgain(sessionId: string): void {
    if (!this.watching.has(sessionId) || this.readsLeft.has(sessionId)) this.openWindow(sessionId)
  }

  private openWindow(sessionId: string, reads = AFTER_TURN_READS): void {
    if (!this.watch(sessionId)) return
    this.readsLeft.set(sessionId, reads)
    this.slow.delete(sessionId)
    this.noClient.delete(sessionId)
  }

  /**
   * A key of an answer from here went into this session's question, taken or not (AskQuestionController `onKeyed`): the
   * next read tells what is drawn by which asking it is (letGo).
   */
  noteKeyed(sessionId: string, requestId: string): void {
    const announced = this.lastId.get(sessionId)
    if (!announced || (requestId && requestId !== announced)) return
    this.letGo(sessionId)
    // A poll that read the pane before the key would take what it read for a new asking.
    const poll = this.pendingPolls.get(sessionId)
    if (poll && poll !== this.turnEndReads.get(sessionId)) poll.cancelled = true
  }

  /**
   * A person typed into [session]'s terminal: an answer by hand, maybe, to the question told there, which its slow reads
   * would show as open for up to SLOW_READ_MS more (#6250). One window of reads from the last key, and its slow reads go on
   * from where they were, or not at all once spent. None with no question told, nor past a launch read's cap.
   */
  typed(session: RegisteredSession): void {
    for (const key of [session.sessionId, session.agentId]) {
      if (!key || !this.lastId.has(key)) continue
      const launch = this.launchOf(key, session)
      if (launch && (launch.end === 'cap' || this.capped(session.agentId, launch))) continue
      // A turn's own watch reads as often already.
      if (this.watching.has(key) && !this.readsLeft.has(key)) continue
      const slow = this.watching.has(key) || this.unread.has(key) ? this.slow.get(key) : { wait: 1, left: 0 }
      this.openWindow(key)
      if (slow && this.watching.has(key)) this.slow.set(key, slow)
    }
  }

  /**
   * An answer to this session's question went in through the daemon (AskQuestionController `onAnswered`): its dialog,
   * if still drawn as the turn ends, is answered, not waiting. Kept only for the question announced now.
   */
  noteAnswered(sessionId: string, requestId: string): void {
    const announced = this.lastId.get(sessionId)
    if (!announced || (requestId && requestId !== announced)) return
    this.answered.set(sessionId, announced)
    this.noteKeyed(sessionId, requestId)
    // One in doubt drawn after that is another: a fork can ask next in the same words, and no record of its lead's says so.
    if (this.lastWords.get(sessionId)?.own) this.lastWords.delete(sessionId)
    // A question kept past its turn is read no more once its window is spent, and an answer to it can start no turn
    // ("Stop and wait"): one window more of reads sees its dialog go, so every client is told it closed. Still drawn
    // at that window's end, it stays announced and unread, as before (endTurn). A turn's own watch is left alone.
    // Past a launch read's cap, its one read instead, the cap taken first (kept goes with it).
    this.readPastCap(sessionId)
    if (this.kept.get(sessionId) === announced) this.readAgain(sessionId)
  }

  /**
   * The turn is over, and so, mostly, is what it asked. Answering a question is what lets a turn end, so its dialog
   * leaves the pane a moment before the end is read, inside the two-poll confirmation (measured on hardware: the
   * answer landed at ~16:50:19 and the turn ended at 16:50:29), and with no client to read the pane a confirmation
   * never comes. But an engine can also end a turn on a dialog that still waits (one drawn as it stopped on a limit,
   * read before the turn's end was): closed, every client would be told it was gone and never told again.
   *
   * So one read of the pane decides, with no client too: a question answered here is closed at once, and its dialog,
   * if still drawn, is the turn before's to the window that follows (preTurn); a question still drawn that nobody
   * answered here stays open (kept). One read is one read: one that fails keeps the question, and one that finds it
   * gone is a poll's miss, confirmed by the window's next read (noteGone), so a capture taken mid-repaint closes
   * nothing; with no client no read follows, and it is closed then. Nothing hides it after: drawn again, it waits.
   *
   * A kept question is read every poll for the window only: one answered by hand and left drawn looks the same as one
   * waiting, and reading it until it left was a read every 1.5 s for as long as it stayed. Past the window it is read
   * slowly (SLOW_READ_MS, for KEPT_READ_MS), then stays announced, unread, until the agent's next turn reads it.
   *
   * Queued questions (#5520) live only within their turn, and go with it: their block leaves the pane as it ends, so a
   * queued row is closed with no read. Those whose block showed are the one exception: the daemon's turn is not their
   * lifetime. An agent can send an answer back at once, between tool calls, as a message, and the daemon reads that as
   * its turn ending and the next starting, in one batch, while the agent still holds the call's other questions.
   * Measured on a real agent running a command: the first was answered, its reply ended and restarted the turn, and the
   * next stood in the pane for over 60 s with no row. So they and their row are held until the batch is done: a turn
   * that starts in it takes them on and the pane decides (start), and with none they close as it ends (endHeld). Not a
   * moment longer: the recaps decide the turn's done notice 1.5 s after its end, and a question still open then holds it
   * back (core review H1). The funnel runs a batch's events in one synchronous loop (core/turns/funnel.ts), and Codex's
   * end and next start come from one rollout line, so in one batch (engines/codex/normalizer.ts, core/turns/turnHooks.ts
   * `atOnce`): a microtask runs past both, and before any hook or read, so nothing of another turn joins what is held.
   */
  private endTurn(sessionId: string): void {
    // The turn's AskUserQuestions are over with it: a dialog of a later turn must not take their words.
    this.hooks.delete(sessionId)
    this.told.delete(sessionId)
    const requestId = this.lastId.get(sessionId)
    // A queued question held as the row: its block showed, and the questions it leads are the session's still
    // (closeQueued closes the row once none is left). A stopping question or a dialog in the slot is read below, as any
    // question is, and the queued questions go.
    if (this.queued.has(sessionId) && requestId?.startsWith(QUEUED_ID)) {
      this.ending.add(sessionId)
      queueMicrotask(() => this.endHeld(sessionId))
      return
    }
    this.ending.delete(sessionId)
    this.queued.delete(sessionId)
    if (!requestId) { this.forget(sessionId); return }
    if (requestId.startsWith(QUEUED_ID)) { this.closeTurnQuestion(sessionId, requestId, false); return }
    const session = this.deps.getSession(sessionId)
    const target = session?.agentId || session?.sessionId
    // A session no longer running has no pane to read, and keeps nothing of its question: no poll would clear it.
    if (!session || !target || session.active === false || !this.watching.has(sessionId)) {
      this.closeTurnQuestion(sessionId, requestId, false)
      return
    }
    if (this.answered.get(sessionId) === requestId) { this.closeTurnQuestion(sessionId, requestId, true); return }
    void this.readAtTurnEnd(sessionId, requestId, session, target)
  }

  private async readAtTurnEnd(sessionId: string, requestId: string, session: RegisteredSession, target: string): Promise<void> {
    // Its own token, which a stop or the next turn's start cancels even when a poll already running holds the poll's
    // place: decided after the next turn began, it would hide that turn's own dialog (preTurn) for the whole turn.
    const pending = { cancelled: false }
    this.cancelTurnEndRead(sessionId)
    this.turnEndReads.set(sessionId, pending)
    // A poll is held off while this read runs, as a poll holds off the next; one already running reads on beside it.
    const own = !this.pendingPolls.has(sessionId)
    if (own) this.pendingPolls.set(sessionId, pending)
    const generation = questionCaptureGeneration(session)
    let capture: PaneRead | null = null
    let view: PaneView = null
    let dialog: PersonDialog | null = null
    try {
      capture = await readSized(this.deps, target)
      if (capture !== null) ({ question: view, dialog } = await this.deps.readPane(session, capture.text, capture.pane?.cols))
    } catch {
      capture = null
    } finally {
      if (own && this.pendingPolls.get(sessionId) === pending) this.pendingPolls.delete(sessionId)
      if (this.turnEndReads.get(sessionId) === pending) this.turnEndReads.delete(sessionId)
    }
    // Stopped, or a turn started: whoever did that owns the question now. Closed or replaced by a poll since: decided.
    if (pending.cancelled || this.lastId.get(sessionId) !== requestId) return
    // A read that failed, of a session that changed under it or of a pane not drawn anew yet says nothing: the question stays.
    if (capture === null || generation !== questionCaptureGeneration(this.deps.getSession(sessionId)) || !this.isDrawn(sessionId, capture, view)) {
      this.kept.set(sessionId, requestId)
      return
    }
    // A dialog the person answers in the terminal (#5479) is drawn while its kind is, as its id is its kind's alone.
    const drawn = dialog !== null ? dialogRequestId(this.idKey.get(sessionId) ?? sessionId, dialog) === requestId
        || ((dialog === 'scrolled' || dialog === 'draft') && scrolledOver(requestId))
      : view?.kind === 'question' && (fingerprintOf(view) === this.shown.get(sessionId)?.fingerprint || this.heldRequestId(sessionId, view) === requestId
        || this.isCutTold(sessionId, view))
    // Its hook's words went with the turn (endTurn), so from here it is held as the screen alone has it (#6153).
    const held = this.lastWords.get(sessionId)
    // Fewer waiting than before is left for the next poll to tell (heldRequestId).
    if (drawn && view?.kind === 'question' && held) {
      Object.assign(held, { ...heldAs(view), waiting: Math.max(held.waiting, waitingWith(view)) })
    }
    const misses = drawn ? 0 : (this.misses.get(sessionId) ?? 0) + 1
    if (drawn || (misses < GONE_TICKS && this.deps.hasDevice(sessionId))) {
      // Drawn, it ends a run of misses as a poll's read does: one flicker after is one miss, not a close.
      if (misses) this.misses.set(sessionId, misses)
      else this.misses.delete(sessionId)
      this.kept.set(sessionId, requestId)
      return
    }
    this.closeTurnQuestion(sessionId, requestId, false)
  }

  private cancelTurnEndRead(sessionId: string): void {
    const read = this.turnEndReads.get(sessionId)
    if (read) read.cancelled = true
  }

  /**
   * Close the turn's question, unless a poll has closed or replaced it since. `keepDrawn`: its dialog, if left drawn, is
   * not announced again until it leaves (noteGone) or the window ends.
   */
  private closeTurnQuestion(sessionId: string, requestId: string, keepDrawn: boolean): void {
    if (this.lastId.get(sessionId) !== requestId) return
    const shown = this.shown.get(sessionId)
    this.forget(sessionId)
    if (keepDrawn && shown && this.watching.has(sessionId)) this.preTurn.set(sessionId, shown)
    this.deps.onQuestionGone?.(sessionId, requestId)
  }

  /** Is this session's pane polled, now or from here on? */
  private watch(sessionId: string): boolean {
    if (this.watching.has(sessionId)) return true
    const session = this.deps.getSession(sessionId)
    // Only the engines that actually paint a question dialog: Claude and Command Code share one shape,
    // devin has its own (parseDevinQuestionPane). Polling any other pane would be pure waste.
    if (!session || session.active === false || !(session.agentId || session.sessionId) || !QUESTION_ENGINES.has(session.engine)) return false
    // The first watch of a session that bound under a launch read takes over what that read holds, before any read.
    if (this.bound(session) && sessionId !== session.sessionId) return false
    this.watching.set(sessionId, { read: false })
    this.unread.delete(sessionId)
    // One clock also starts the reads in one event-loop turn, allowing the tmux
    // backend to batch them without delaying polls or caching terminal content.
    this.timer ??= setInterval(() => {
      for (const id of this.watching.keys()) void this.tick(id)
    }, POLL_MS)
    return true
  }

  /**
   * A hook said a dialog is coming. Reads nothing now: the engine draws its dialog after the hook returns, so
   * a read now finds nothing, and the next poll reads the pane, as every poll does. A session not watched has
   * no poll to tell, so nothing is kept for it.
   */
  awaitDialog(sessionId: string): void {
    if (this.watching.has(sessionId)) this.told.set(sessionId, false)
  }

  /**
   * The questions a Claude Code AskUserQuestion hook sent (hookServer.ts `/api/hook/question`), masked and bounded
   * there. They replace the session's earlier ones, so a newer dialog never takes the words of one answered at once in
   * the terminal; a newer call's wait notes none first, for its own may never come. Kept for a session not watched yet
   * too: the hook can come before its turn is seen to start. Never announced on their own: only a cut dialog on screen
   * whose rows match one is (tick).
   */
  noteHookQuestions(sessionId: string, questions: readonly HookQuestion[]): void {
    // Deleted first, so the map's order is the age of each session's latest note.
    this.hooks.delete(sessionId)
    this.hooks.set(sessionId, questions)
    if (this.hooks.size > HOOK_SESSIONS_MAX) this.hooks.delete(this.hooks.keys().next().value as string)
  }

  /** The session's hook questions, while its turn lasts: what the answer drive joins a cut dialog with. */
  hookQuestions(sessionId: string): readonly HookQuestion[] | undefined {
    return this.hooks.get(sessionId)
  }

  /** The session ended: its hook questions and its queued ones (#5520) go with it. */
  forgetHookQuestions(sessionId: string): void {
    this.hooks.delete(sessionId)
    this.queued.delete(sessionId)
  }

  /**
   * The questions an agent queued in one call while its turn goes on (#5520), from its hook (hookServer.ts
   * `onQueuedQuestion`), masked and bounded there. Appended in order, a call taken already not again. Never announced
   * here: the oldest is, once the pane shows the block (tick). A hook that lands during a drive only
   * appends, since the watcher waits for the drive.
   */
  noteQueuedQuestions(sessionId: string, callId: string, questions: readonly HookQuestion[]): void {
    const state: Queued = this.queued.get(sessionId)
      ?? { questions: [], calls: [], seen: false, misses: 0, alone: 0, answered: [], view: null }
    // Deleted first, so the map's order is the age of each session's latest call.
    this.queued.delete(sessionId)
    this.queued.set(sessionId, state)
    if (this.queued.size > HOOK_SESSIONS_MAX) this.queued.delete(this.queued.keys().next().value as string)
    if (state.calls.includes(callId)) return
    state.calls = [...state.calls, callId].slice(-QUEUED_MAX)
    questions.forEach(({ question, options }, index) => {
      if (state.questions.length >= QUEUED_MAX) {
        console.log(`[question] ${sid(sessionId)} queued question dropped · ${QUEUED_MAX} held`)
        return
      }
      const requestId = queuedRequestId(sessionId, callId, index)
      state.questions.push({ requestId, callId, index, question, options: [...options] })
    })
  }

  /** The session's queued question under [requestId] while it is the one announced: a queued answer's check. */
  queuedQuestion(sessionId: string, requestId: string): QueuedQuestion | undefined {
    const oldest = this.queued.get(sessionId)?.questions[0]
    return oldest?.requestId === requestId && this.lastId.get(sessionId) === requestId ? oldest : undefined
  }

  /**
   * The drive answered the session's queued question [requestId] (#5520). It goes, and its title counts as one the pane
   * lists as submitted. With none left the row closes now, as after any drive (plan Q3); else the next tick shows the
   * next one in its place.
   */
  queuedAnswered(sessionId: string, requestId: string): void {
    const state = this.queued.get(sessionId)
    const index = state?.questions.findIndex((asked) => asked.requestId === requestId) ?? -1
    if (!state || index < 0) return
    const [asked] = state.questions.splice(index, 1)
    state.answered = [...state.answered, asked.question].slice(-QUEUED_MAX)
    state.view = null
    this.closeQueued(sessionId, state)
  }

  /**
   * Stop polling — and CLOSE any question still outstanding on this session.
   *
   * Its callers are a turn a Stop saw end on its screen (core/turns/cancel.ts), and an agent removed: neither can
   * answer, so whatever we announced is definitively not waiting for anybody any more, and no confirmation is wanted.
   * A turn that ends otherwise, a Stop's that read nothing of the screen among them, closes its question once a read
   * finds it gone (linger, endTurn).
   */
  stop(sessionId: string): void {
    // A launch read under this key is over with its row (#5650). A Stop of a pane not bound yet is not its row going: the
    // read goes on at its next step, so the same launch is read once, to its own cap.
    for (const [agentId, launch] of this.launches) {
      if (launch.key !== sessionId || launch.end !== null) continue
      const row = this.deps.getSession(agentId)
      if (!row || row.active === false) this.agentGone(agentId)
      else if (launch.dueAt === null) this.backOff(agentId, launch)
    }
    this.unwatch(sessionId)
    this.unread.delete(sessionId)
    this.preTurn.delete(sessionId)
    this.letGoMoved.delete(sessionId)
    this.told.delete(sessionId)
    // The turn's AskUserQuestions are over with it: a dialog of a later turn must not take their words.
    this.hooks.delete(sessionId)
    // So are its queued questions (#5520), which an interrupted turn drops, and a turn's end held for them (endTurn).
    this.queued.delete(sessionId)
    this.ending.delete(sessionId)
    const requestId = this.lastId.get(sessionId)
    this.forget(sessionId)
    if (requestId) this.deps.onQuestionGone?.(sessionId, requestId)
  }

  /** Read this session's pane no more. What a hook said of it stays: its next turn may come after (linger's end). */
  private unwatch(sessionId: string): void {
    this.readsLeft.delete(sessionId)
    this.slow.delete(sessionId)
    this.noClient.delete(sessionId)
    this.cancelPending(sessionId)
    this.blocked.delete(sessionId)
    clearTimeout(this.watching.get(sessionId)?.look)
    this.watching.delete(sessionId)
    if (!this.watching.size && this.timer) { clearInterval(this.timer); this.timer = undefined }
  }

  /** The batch whose turn's end held its queued questions is done (endTurn): with no turn started in it, they close. */
  private endHeld(sessionId: string): void {
    if (!this.ending.delete(sessionId)) return
    this.queued.delete(sessionId)
    this.endTurn(sessionId)
  }

  stopAll(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    if (this.launchTimer) clearTimeout(this.launchTimer)
    this.launchTimer = undefined
    this.launches.clear()
    for (const watch of this.watching.values()) clearTimeout(watch.look)
    this.watching.clear()
    this.readsLeft.clear()
    this.shown.clear()
    this.answered.clear()
    this.kept.clear()
    this.slow.clear()
    this.noClient.clear()
    this.unread.clear()
    for (const read of this.turnEndReads.values()) read.cancelled = true
    this.turnEndReads.clear()
    for (const pending of this.pendingPolls.values()) pending.cancelled = true
    for (const pending of this.pendingBaselines.values()) pending.cancelled = true
    this.preTurn.clear()
    this.beforePrompt.clear()
    this.blocked.clear()
    this.told.clear()
    this.hooks.clear()
    this.queued.clear()
    this.ending.clear()
    this.last.clear()
    this.unjoined.clear()
    this.lastId.clear()
    this.idKey.clear()
    this.lastWords.clear()
    this.letGoMoved.clear()
    this.toldRows.clear()
    this.wholeDialog.clear()
    this.misses.clear()
  }

  /**
   * A device (re)joined: forget what was last seen so the next poll pushes an open question again, under the
   * id it was announced with. The ids stay: they are what a later stop or confirmed miss closes, and cleared
   * here, a question answered or abandoned after a device joined stayed open on every client.
   *
   * So a question no poll reads to push gets a read: one kept past its slow reads gets one window, and one read slowly
   * is read at the next poll, its 30 minutes left as they are. The device is a client that came, too (clientCame).
   *
   * A dialog a launch read holds past its cap (#5650) is read on no clock (capped), so it is told again from what is
   * held, under the id it rang with: a device that joins through the backend, a Wi-Fi device among them, hears what is
   * open only here. Its one read for this join (readPastCap, through clientCame) then finds it as held, and says nothing
   * more, or finds it gone and closes it. One past its cap that no tick has seen yet (its slow reads spent, unwatched) is
   * capped here, rather than given a window that would cap it at its first tick.
   */
  reset(): void {
    const held: Array<[string, string, string]> = []
    for (const [agentId, launch] of this.launches) {
      if (launch.end === null) this.capped(agentId, launch)
      const shown = launch.end === 'cap' ? this.last.get(launch.key) : undefined
      const requestId = this.lastId.get(launch.key)
      if (shown?.startsWith(DIALOG_SHOWN) && requestId) held.push([launch.key, requestId, shown])
    }
    // One that waits for its transcript, nothing told of it yet, has nothing to say again: its reads count on (askingOf).
    for (const [sessionId, seen] of this.last) if (this.lastId.has(sessionId) || !seen.startsWith(UNATTACHED)) this.last.delete(sessionId)
    this.unjoined.clear()
    this.misses.clear()
    for (const sessionId of this.kept.keys()) {
      const slow = this.slow.get(sessionId)
      if (slow) slow.wait = 1
      else if (!this.watching.has(sessionId)) this.openWindow(sessionId)
    }
    for (const [key, requestId, shown] of held) {
      this.last.set(key, shown)
      this.deps.onDialog?.(key, requestId, shown.slice(DIALOG_SHOWN.length) as PersonDialog)
    }
    this.clientCame()
  }

  /**
   * A client came: a session whose window ended with no client to tell gets one window of reads, so the client is told
   * what it shows. Only those: a session in its window or its slow reads keeps its count, or every client that comes
   * would start KEPT_READ_MS again. Bounded by the sessions, one window each. What was said is not said again here: a
   * window on this computer is sent what is open as it attaches (localWsServer.ts), an app away from it as it connects
   * (core/questions.ts `reannounceRemote`), and a device is pushed it by reset.
   */
  clientCame(): void {
    for (const sessionId of this.unread) this.readAgain(sessionId)
    this.unread.clear()
    this.readPastCap()
  }

  /**
   * The id this session's question was announced under, while it is held, when `view` is that question (heldBy): one
   * named by its words, until a miss is confirmed; one named by its asking, while every poll finds it drawn, and past one
   * that missed it (missed) unless the records say another asking. So another call that settles beside it, its session's
   * bind (#5650) or a device that joins never names it anew, nor a pane resized as a read missed it. Told in doubt it is
   * still in doubt then, so the same one, unless fewer wait now: that total may rise with a request that comes; when it
   * falls, another may be drawn (#6172). One of the lead's at another width is held by its call (sameOverWidth), and let go
   * there it is held no more. Nor is one of the lead's another call asks for (askedByAnother). Undefined for anything else.
   */
  heldRequestId(sessionId: string, view: QuestionView): string | undefined {
    const held = this.lastWords.get(sessionId), id = this.lastId.get(sessionId), told = held?.lead?.told.drawn?.width
    const moved = told !== undefined && view.drawn !== undefined && (view.drawn.width !== told || held?.width !== told)
    if (!held || this.letGoMoved.get(sessionId)?.id === id) return undefined
    const call = this.deps.openCall?.(sessionId), another = this.askedByAnother(sessionId, held, call)
    // Kept over a change of height, it is held no more once the records, a little behind the screen, name another call.
    if (held.resized?.kept && held.resized.call !== (call ?? held.resized.call)) return undefined
    if (!another && (moved ? this.sameOverWidth(held, call, view) : held.by === heldBy(view)) && !this.askedAnew(sessionId)
      && (held.asking !== null || waitingWith(view) >= held.waiting)) return id
    if (moved || another) this.letGoMoved.set(sessionId, { id, asking: held.asking })
    return undefined
  }

  /**
   * What the permission held goes on by where [view] is it at another height (#6258), its card changed in its place: the
   * pane is as wide as it was told in and higher or lower, every read since found it, [drawn] the card the last one found, the records name its call as the one
   * open, now as when it was told, what is drawn over the choices of one is the end of the other's, line for line, and each
   * choice both draw says the same. A yes is offered under the id again only by the dialog that offered it before, by its
   * mark. Undefined in any doubt, as for one whose heading isn't known for the lead's or with more or fewer waiting: a second ring,
   * never one card for two requests. A call let go on stays open while it runs, so the records alone don't tell it from a
   * subagent's drawn next.
   */
  private sameOverHeight(sessionId: string, view: QuestionView, drawn: string | undefined): Resized | undefined {
    const held = this.lastWords.get(sessionId), told = held?.told.view, now = this.deps.openCall?.(sessionId)
    if (!held || !told || held.keyed || held.missed || !drawn || drawn !== this.lastId.get(sessionId) || !otherHeight(held.told.size, this.watching.get(sessionId)?.size)
      || !told.permission || !view.permission || now === undefined
      || [told, view].some((one) => inDoubt(one) && one.frame !== undefined) || waitingWith(view) !== held.waiting
      || this.letGoMoved.get(sessionId)?.id === this.lastId.get(sessionId)) return undefined
    const { call = this.deps.asking?.(sessionId) === held.asking ? now : undefined, offered } = held.resized ?? {}
    const whole = offersYes(view) ? view : undefined
    if (call !== now || [told, offered ?? told].some((was) => !endsAlike(was, view) || !sameChoices(was, view))
      || (whole && offered && !sameOffer(whole, offered))) return undefined
    return { call, offered: offered ?? whole, kept: true }
  }

  /** Whether a permission of this asking was let go so: while that asking lasts, an id made of the words of such a [view] may
   *  be the one let go, as its pane goes back to the width that one was told at (#6172). */
  wasLetGo(sessionId: string, view: QuestionView): boolean {
    const gone = this.letGoMoved.get(sessionId)
    return !!view.drawn && gone !== undefined && gone.asking === (this.deps.asking?.(sessionId) ?? null)
  }

  /**
   * Whether the call the records name open now is another's than the permission held is for: the same words asked again, the
   * first answered between two reads (#6255). Its own is the one named as it was told, once a read after says it again, as
   * the records are read a little behind the screen. Told with none named, it is the first they name while no call settled
   * since; else another's, and its own is not known (null).
   */
  private askedByAnother(sessionId: string, { lead, asking }: Asked, call: string | undefined): boolean {
    if (!lead || call === undefined) return false
    if (lead.call === undefined) lead.call = this.deps.asking?.(sessionId) === asking ? call : null
    if (lead.call === call) lead.sure = true
    return !!lead.sure && lead.call !== call
  }

  /**
   * Whether the card open under [requestId] was told with [options], to the letter and in their order: one of the last
   * CHOICES_KEPT, and none once a key from here went into it. They go with the card.
   */
  toldChoices(sessionId: string, requestId: string, options: readonly string[]): boolean {
    const told = this.lastId.get(sessionId) === requestId ? this.lastWords.get(sessionId) : undefined
    return !!told && !told.keyed && told.choices.includes(JSON.stringify(options))
  }

  /**
   * The permission in [view] as it was told last, while [requestId] is the id it is held under: every client has its words so,
   * wherever its pane breaks them now (#6172), if not its choices, which can change under the id (toldChoices, #6255).
   * Undefined for any other dialog (facets/screen.ts `drawn`).
   */
  heldQuestion(sessionId: string, requestId: string, view: QuestionView): QuestionView | undefined {
    if (!view.drawn || this.heldRequestId(sessionId, view) !== requestId) return undefined
    const words = this.lastWords.get(sessionId)
    return words?.lead && { ...words.told.view, question: words.lead.told.question }
  }

  /** Whether [view] is a permission drawn at another width than the card held was told at. */
  toldWiderOrNarrower(sessionId: string, view: PaneView): boolean {
    const told = this.lastWords.get(sessionId)?.lead?.told.drawn?.width
    return view?.kind === 'question' && told !== undefined && view.drawn !== undefined && view.drawn.width !== told
  }

  /**
   * Whether [view] is the permission of the lead's that is held, drawn at another width than it was told at, or back from
   * one (#6172): the records name its call as the one open, at this read as at each one there, and it says the same but for
   * where its pane breaks it. With none named, Codex's is it with every row the same (#6255). The records are read a little
   * behind the screen, so at the width of the last read, or the one it was told at, a row that breaks elsewhere is another
   * request's.
   */
  private sameOverWidth({ lead, by, width }: Asked & { by: string; width?: number }, call: string | undefined, view: QuestionView): boolean {
    if (!lead || lead.call !== call || (!call && (view.frame !== undefined || by !== heldBy(view)))) return false
    if (view.drawn?.width === width) return by === heldBy(view)
    return view.drawn?.width === lead.told.drawn?.width ? heldBy(lead.told) === heldBy(view) : sameButBreaks(lead.told, view)
  }

  /**
   * Whether the pane is drawn anew as far as [view] goes: a permission's card waits until it is, and an open one stays
   * over a read of nothing (#6247). After a change of size that is known by the open card, every word of it at the same
   * call, or by a read with a row the look REDRAW_LOOK_MS on had none of, never by the time gone by alone: a card told
   * before this watch says the size then. A pane made taller alone cuts no row of what it had: at its look
   * the card told is drawn there, no other (#6258). The watch's first read knows the open card alone: any other permission waits for
   * its look. The normal screen breaks its rows anew itself, but with no frame nothing says its engine drew them anew (Codex
   * takes up to 186 ms, engines/codex/launch.ts): that waits for the look too (#6255).
   * One drawn anew before the first read after the change has no row more to show: it is known by its look, where the pane
   * stands still since that read and no pane cut it, a row's end or its top (`uncut`, `tall`): a wider drawing's rows are cut, and a frame drawn for a
   * narrower pane is narrower than this one. A frame over more rows than its pane has is an earlier dialog's, whatever
   * its size was before. The answer's reads are held to the same.
   * The normal screen's rows over the pane are there too, and a pane made lower leaves some of the drawing before: Claude Code
   * draws a row fewer than the pane has and says how many stand over them, so with another number there, or a frame of
   * another width, its rows are not all its own (`inPane`). Taller than its pane right after a change of size, it may say so in a moment: it waits for the look.
   */
  isDrawn(sessionId: string, { text, pane, at }: PaneRead, view: PaneView, drawn = this.watching.get(sessionId)?.drawn): boolean {
    const watch = this.watching.get(sessionId), size = pane && `${pane.cols}x${pane.rows}`, first = watch && size && !watch.size
    const topOff = !!pane && view?.kind === 'question' && (view.tall ?? 0) > pane.rows
    const told = this.lastWords.get(sessionId)?.told, before = watch?.size ?? told?.size
    const moved = !!size && !!before && (size !== before || (!!told?.undrawn && !watch?.size && !watch?.changed))
    if (watch && size) {
      if (moved) {
        const taller = (watch.changed?.taller ?? !watch.changed) && madeTaller(before, size)
        Object.assign(watch, { changed: { at: performance.now(), text, ...(taller && { taller }) }, undrawn: false })
      }
      else if (watch.changed && at >= watch.changed.at + REDRAW_LOOK_MS) {
        const rows = stripAnsi(text).split('\n').map((row) => row.trimEnd()), { look } = watch.changed
        const still = watch.changed.text === text, whole = view?.kind === 'question' && view.uncut && !topOff && pane.edge
        watch.changed.text = text
        if (still && whole) watch.changed = undefined
        // Just drawn, it has one look more to stand still.
        else if (!look && whole && !watch.changed.settling) watch.changed.settling = true
        else if (!look) watch.changed.look = rows
        // A row the pane lost, or a part of one, is no drawing.
        else if (rows.some((row) => !look.some((was) => was.includes(row)))) watch.changed = undefined
      }
      watch.size = size
    }
    const changed = moved || (!!watch?.changed && !(watch.changed.taller && watch.changed.look && view?.kind === 'question'
      && this.sameOverHeight(sessionId, view, drawn)))
    const approval = view?.kind === 'question' && (view.permission || !(view.typeRow || view.enterSubmits)) && approves(view)
    if ((view ? approval && (!view.frame || topOff) : this.lastId.has(sessionId)) && watch?.changed && at < watch.changed.at + REDRAW_LOOK_MS) return false
    if (pane?.alternate === false) return !approval || view.inPane === undefined || (view.inPane === pane.rows - 1 && view.frame === pane.cols)
    if (!view) return !changed || !this.lastId.has(sessionId)
    if (!approval) return true
    const clean = !changed && !topOff && !view.undrawn && (!pane || !view.frame || view.frame === pane.cols)
    if ((clean && !first) || (!topOff && this.isCard(sessionId, view, drawn))) return true
    if (first && clean) watch.first = { told: { view }, asking: this.cutAsking(sessionId, view).asking }
    return false
  }

  /** Whether [view] is the open card, or what the watch's first read found where that waits for its look, with every
   *  word it had but where its pane breaks them, of the asking it was told as: with none known, only while no key from here
   *  went in and no read missed it. One told not whole, or while its pane wasn't drawn anew, never is: its choices say so
   *  (heldCard, offeredLabel). */
  private isCard(sessionId: string, view: QuestionView, drawn: string | undefined): boolean {
    // Back at a height that draws it whole, as it was told before a low one (#6258).
    const { resized, keyed, missed } = this.lastWords.get(sessionId) ?? {}
    if (!keyed && !missed && drawn && drawn === this.lastId.get(sessionId) && resized?.kept && resized.call === this.deps.openCall?.(sessionId) && resized.offered && sameOffer(view, resized.offered)) return true
    const held = this.watching.get(sessionId)?.first ?? this.lastWords.get(sessionId), letters = (text = '') => text.replace(/[\s❯›\u2500-\u257f]+/g, '')
    if (!held || !sameButBreaks(held.told.view, view) || (held.asking === null && (held.keyed || held.missed))) return false
    if (held.lead?.call) return this.heldRequestId(sessionId, view) !== undefined
    // Its call not named, or no rows of its own to compare: by its whole dialog, its frame and cursor aside.
    return held.asking === this.cutAsking(sessionId, view).asking && letters(view.dialog).endsWith(letters(held.told.view.dialog))
  }

  /** Whether what is drawn in the place of the question held, alike, is another asking: known only past a read that missed
   *  it or a key from here. */
  private askedAnew(sessionId: string): boolean {
    const held = this.lastWords.get(sessionId)
    if (!held?.missed && !held?.keyed) return false
    const asking = this.deps.asking?.(sessionId) ?? null
    const inDoubtNow = asking === null || (held.own !== undefined && held.asking === null)
    // In doubt, what is drawn after a read that missed it is still it, and after a key from here another.
    return inDoubtNow ? held.keyed === true : asking !== held.asking
  }

  /** A key from here went into a dialog named by its asking: the same words drawn after that are it only while the records
   *  say that asking (#6147). One named by its words keeps its id. */
  private letGo(sessionId: string): void {
    const held = this.lastWords.get(sessionId)
    if (held?.by.startsWith(ASKING_HELD)) held.keyed = true
  }

  /**
   * A poll found a dialog named by its asking gone: answered in the terminal, or missed mid-repaint. The same words drawn
   * before its close is told keep its id unless they are known to be another asking (heldRequestId): its row is still
   * open on every client, where another id would ring for it again and an answer to it be refused.
   */
  private missed(sessionId: string): void {
    const held = this.lastWords.get(sessionId)
    if (held?.by.startsWith(ASKING_HELD)) held.missed = true
  }

  /**
   * Which asking the dialog in `view` is, null when that is not known. Undefined: its transcript is not attached yet,
   * so it is left for the next read, UNATTACHED_READS times at most and never at a window's last, then it is not known.
   * `view` is as the screen has it. One in doubt waits for nothing: no transcript will say it is the lead's.
   */
  private askingOf(sessionId: string, view: QuestionView): string | null | undefined {
    if (namedByWords(view) || !this.deps.asking) return null
    const asking = notTheLeads(view, this.deps.questionOpen?.(sessionId)) ? null : this.deps.asking(sessionId)
    if (asking !== undefined || inDoubt(view)) return asking ?? null
    const last = this.last.get(sessionId)
    const waited = last?.startsWith(UNATTACHED) ? Number(last.slice(UNATTACHED.length)) : 0
    if (waited >= UNATTACHED_READS || this.readsLeft.get(sessionId) === 0) return null
    this.last.set(sessionId, `${UNATTACHED}${waited + 1}`)
    return undefined
  }

  private forget(sessionId: string): void {
    this.idKey.delete(sessionId)
    this.last.delete(sessionId)
    this.unjoined.delete(sessionId)
    this.lastId.delete(sessionId)
    this.lastWords.delete(sessionId)
    this.toldRows.delete(sessionId)
    this.wholeDialog.delete(sessionId)
    this.misses.delete(sessionId)
    this.shown.delete(sessionId)
    this.answered.delete(sessionId)
    this.kept.delete(sessionId)
  }

  /**
   * A read that shows a question or a dialog, or a pane that could not be read, breaks a run of misses: the slot's, and
   * the queued block's (#5520), whose misses are reads in a row without it too. Left counting across a dialog, two misses
   * it split dropped the session's queued questions (core review L4).
   */
  private breakMisses(sessionId: string): void {
    this.misses.delete(sessionId)
    const state = this.queued.get(sessionId)
    if (state) state.misses = state.alone = 0
  }

  private cancelPending(sessionId: string): void {
    const poll = this.pendingPolls.get(sessionId)
    if (poll) poll.cancelled = true
    const baseline = this.pendingBaselines.get(sessionId)
    if (baseline) baseline.cancelled = true
    this.cancelTurnEndRead(sessionId)
  }

  /**
   * A poll found no dialog. Announce the close once the miss is CONFIRMED, and only if we announced the
   * question in the first place — a session nobody was told about has nothing to take back. A session a hook
   * said waits, with no question announced, is told clear on the same confirmed miss: a dialog answered
   * before any poll found it (a fast key, the dial's own hook) leaves nothing else to end that wait.
   */
  private noteGone(sessionId: string, confirmed = false): void {
    this.last.delete(sessionId)   // unchanged: a dialog that comes back announces fresh
    this.missed(sessionId)
    this.unjoined.delete(sessionId)
    const requestId = this.lastId.get(sessionId)
    if (!requestId && !this.told.has(sessionId) && !this.preTurn.has(sessionId)) return
    // A join's one read past a launch read's cap (readPastCap) is confirmed by itself: no read follows it, and left at one
    // miss its dialog stayed open until the bind. A capture taken mid-repaint can close it then; the next join's read
    // finds it again, and it rings again under its own id.
    const ticks = this.toldOf(sessionId)?.draft ? DRAFT_GONE_TICKS : GONE_TICKS
    const misses = confirmed ? ticks : (this.misses.get(sessionId) ?? 0) + 1
    this.misses.set(sessionId, misses)
    if (misses < ticks) {
      // A slow read that missed is confirmed by the next poll, not SLOW_READ_MS on.
      const slow = this.slow.get(sessionId)
      if (slow) slow.wait = 1
      return
    }
    this.misses.delete(sessionId)
    // The turn before's dialog left: the same words drawn again are asked again (#6172).
    const left = this.preTurn.delete(sessionId)
    if (requestId) {
      this.lastId.delete(sessionId)
      this.idKey.delete(sessionId)
      this.lastWords.delete(sessionId)
      this.toldRows.delete(sessionId)
      this.wholeDialog.delete(sessionId)
      // What was known of that question goes with its id: the same dialog drawn again is a question asked again.
      this.answered.delete(sessionId)
      this.kept.delete(sessionId)
      this.deps.onQuestionGone?.(sessionId, requestId)
      return
    }
    // A wait a hook said since that dialog's first miss has two reads of its own.
    if (left) return
    const asked = this.told.get(sessionId)
    this.told.delete(sessionId)
    // A wait the engine's hook said, with no ask read on its screen: a wording no reader knows, a view scrolled over its
    // ask in a version that draws another line (#6144). Counted by engine alone, never a word of the screen.
    if (!asked) console.log(`[question] wait said, no ask read · ${this.deps.getSession(sessionId)?.engine ?? 'unknown'} · ${++this.unreadWaits}`)
    this.deps.onClear?.(sessionId)
  }


  /**
   * Whether this poll reads a question kept past its turn, its window spent: one poll in SLOW_READ_TICKS, SLOW_READS
   * times. Spent, it is read no more and stays announced, for the next turn, or a client that joins (reset), to read.
   */
  private slowRead(sessionId: string): boolean {
    const slow = this.slow.get(sessionId)
    if (!slow) {
      // The window just passed. What it kept from the turn before (its dialog left drawn) goes with it.
      this.preTurn.delete(sessionId)
      this.slow.set(sessionId, { wait: SLOW_READ_TICKS, left: SLOW_READS })
      return false
    }
    if (--slow.wait > 0) return false
    // The last read's miss is confirmed all the same (noteGone): one read more, not a close left unsaid.
    if (slow.left <= 0 && !this.misses.has(sessionId)) { this.unwatch(sessionId); return false }
    slow.left = Math.max(0, slow.left - 1)
    slow.wait = SLOW_READ_TICKS
    return true
  }

  private async tick(sessionId: string, look = false): Promise<void> {
    // A capture can take longer than POLL_MS. Keep one outstanding poll per
    // session, including a cancelled capture that has not returned yet.
    if (this.pendingPolls.has(sessionId) || this.watching.get(sessionId)?.look) return
    const session = this.deps.getSession(sessionId)
    const terminalTarget = session?.agentId || session?.sessionId
    if (!terminalTarget || session?.active === false || (session?.engine && !pollsQuestions(session.engine))) { this.stop(sessionId); return }
    // Bound since: a launch read's own key reads nothing more (#5650). Past its cap, none begins but a join's one read.
    const record = this.launchOf(sessionId, session)
    if (session!.boundAt !== null && record && this.bound(session!) && sessionId !== session!.sessionId) return
    const launch = record?.end === null ? record : undefined
    if (launch && this.capped(session!.agentId, launch)) return
    // Past its cap, this window is a join's one read (readPastCap): no read confirms it, and none follows it.
    const pastCap = record?.end === 'cap'
    // Both of these silently do nothing, which is how a live dialog can sit on the terminal with no trace
    // in the log. Say it once per transition rather than every 1.5s tick.
    const blocked = !this.deps.hasDevice(sessionId) ? 'no device' : this.deps.isDriving?.(sessionId) ? 'driving an answer' : ''
    if (blocked !== (this.blocked.get(sessionId) ?? '')) {
      this.blocked.set(sessionId, blocked)
      console.log(`[question] ${sessionId.slice(0, 8)} watcher ${blocked ? `paused · ${blocked}` : 'polling'}`)
    }
    const reading = this.watching.get(sessionId), cardBefore = reading?.drawn
    if (blocked) {
      if (reading) reading.drawn = undefined
      // What its pane does meanwhile is not seen: the next read is as a watch's first.
      if (blocked === 'no device') Object.assign(this.watching.get(sessionId) ?? {}, { size: undefined, first: undefined, undrawn: false })
      // A window with no client to tell ends after NO_CLIENT_MS, unread: the next client to join has it read (reset).
      if (blocked === 'no device' && this.readsLeft.has(sessionId)) {
        // Nor does it wait for a client: the next to come gives it its one read again, never a whole window from unread.
        if (pastCap) { this.unwatch(sessionId); return }
        const idle = (this.noClient.get(sessionId) ?? 0) + 1
        this.noClient.set(sessionId, idle)
        if (idle >= NO_CLIENT_TICKS) { this.unwatch(sessionId); this.unread.add(sessionId) }
      }
      return
    }
    this.noClient.delete(sessionId)
    // A linger's window is spent only by a poll that reads (AFTER_TURN_READS). Spent, it reads no more, unless a
    // question is still open: whether its turn's end kept it or the window or a slow read announced it, it is kept and
    // read slowly (slowRead), so no question costs more than KEPT_READ_MS of slow reads. One answered here since and
    // still drawn is answered, not waiting, and is closed, as a turn's end closes one.
    const left = this.readsLeft.get(sessionId)
    if (left !== undefined) {
      const open = this.lastId.get(sessionId)
      if (left > 0) this.readsLeft.set(sessionId, left - 1)
      else if (!open || this.answered.get(sessionId) === open) {
        this.unwatch(sessionId)
        // What the window kept from the turn before (its dialog left drawn) goes with it, as a turn's end took it.
        this.preTurn.delete(sessionId)
        if (!open) this.forget(sessionId)
        // Unwatched now, so nothing reads it to announce it again.
        else this.closeTurnQuestion(sessionId, open, false)
        if (launch) this.backOff(session!.agentId, launch)
        return
      } else if (pastCap) {
        // Its one read taken, and still drawn: it stays told, read at the next join, and is kept for no slow reads.
        this.unwatch(sessionId)
        return
      } else {
        // Kept as a turn's end keeps one: an answer through the daemon reads it a window more (noteAnswered).
        this.kept.set(sessionId, open)
        if (!this.slowRead(sessionId)) { if (reading) reading.drawn = undefined; return }
      }
    }
    const pending = { cancelled: false }
    this.pendingPolls.set(sessionId, pending)
    const generation = questionCaptureGeneration(session)
    let capture: PaneRead | null
    let view: PaneView = null
    let dialog: PersonDialog | null = null
    let queued: QueuedReading | undefined
    if (launch) launch.reads++
    try {
      for (let waited = false; ; waited = true) {
        capture = await readSized(this.deps, terminalTarget)
        if (capture !== null) ({ question: view, dialog, queued } = await this.deps.readPane(session!, capture.text, capture.pane?.cols))
        // Not told yet, it waits for its record once: a phone keeps the choices a card was told with first.
        if (waited || pending.cancelled || !this.deps.readRecord || view?.kind !== 'question' || !view.unrecorded || this.last.get(sessionId) === fingerprintOf(view)) break
        await this.deps.readRecord(sessionId)
      }
    } catch {
      capture = null
    } finally {
      if (this.pendingPolls.get(sessionId) === pending) this.pendingPolls.delete(sessionId)
    }
    if (pending.cancelled || generation !== questionCaptureGeneration(this.deps.getSession(sessionId))
      || !this.deps.hasDevice(sessionId) || this.deps.isDriving?.(sessionId)) return
    if (reading) reading.drawn = undefined
    if (capture === null) {
      // Unavailable is not an empty pane, and breaks a run of confirmed misses.
      this.breakMisses(sessionId)
      return
    }
    const watch = this.watching.get(sessionId), first = watch?.read === false
    const anew = !watch || this.isDrawn(sessionId, capture, view, cardBefore)
    if (watch) {
      const found = !anew && (!watch.undrawn || (!!watch.changed?.settling && !watch.changed.look))
      Object.assign(watch, { read: true, undrawn: !anew, first: found ? watch.first : undefined })
      if (found || (watch.changed && watch.changed.look === undefined)) {
        // It has its look soon after, and spends nothing of its window.
        if (left !== undefined) this.readsLeft.set(sessionId, left)
        if (this.slow.has(sessionId)) this.slow.get(sessionId)!.wait = 1
        watch.look = setTimeout(() => { watch.look = undefined; void this.tick(sessionId, true) }, REDRAW_LOOK_MS + 1)
      }
      // The first read to find it not drawn anew tells nothing, nor does a look at nothing with a read to come.
      if (found || (look && !view && !pastCap)) { if (view?.kind === 'question') watch.drawn = cardBefore; return }
    }
    // A Claude Code dialog taller than its pane has lost its question off the top (#4874): its AskUserQuestion hook's
    // question, when the rows in view match it, is that dialog whole, and it goes on as a whole one. A whole dialog
    // that is the hook's question takes its words too, so the pane growing or shrinking leaves it the same question.
    // Its cursor moved by hand, the question told stands as it is (#6250). One not told is read once the cursor is back.
    if (view?.kind === 'question' && cursorMoved(view)) {
      const told = this.toldOf(sessionId)
      if (told && !told.cut && couldBe(view.rows, told.rows, true)) { this.breakMisses(sessionId); return }
      view = null
    }
    let onScreen = view
    const joined = view?.kind === 'question' && (session?.engine ?? 'claude') === 'claude' ? this.joinCut(sessionId, view) : null
    if (joined && joined !== 'many') view = joined
    else if (view?.kind === 'question' && (view.partial || joined === 'many')) {
      // Scrolled so its top is out of the pane: still open, so the client showing it keeps showing it —
      // but there is no question text to announce, and the rows in view are whichever the scroll left.
      this.breakMisses(sessionId)
      this.cutShown(sessionId, view, watch)
      return
    }
    // A read of anything else ends a run of cut ones; the one told stays, for its words to come (cutWords).
    if (watch) watch.cut = undefined
    if (!view || view.kind !== 'question' || !view.question || view.rows.length === 0) {
      // No question to answer, but a dialog only the person answers, in the terminal: they are waited on all the same.
      if (dialog) {
        if (launch) launch.step = 0
        this.dialogShown(sessionId, dialog, first)
        return
      }
      // Nor that, but a question queued while the turn goes on (#5520).
      if (this.queuedShown(sessionId, queued)) return
      // Dialog closed, or moved to review. Either way it is no longer waiting on anybody, so the clients
      // showing it are told to stop — see noteGone for why this is not announced on the first miss.
      this.noteGone(sessionId, pastCap)
      return
    }
    this.breakMisses(sessionId)   // a dialog on screen ends any run of misses
    // Already on the pane before this turn started → it belongs to whatever came
    // before, and has been answered. Say nothing until it changes or leaves. Read
    // as the screen has it, as the turn's start read it. But what this turn's own call asks for was never before it: a
    // message that waited in the queue can start a turn and have its first call ask before that start is read (#6153).
    // Nor was it when a question it can't be was told cut in its place since: that one left (#6172).
    if (onScreen?.kind === 'question' && isStill(onScreen, this.preTurn.get(sessionId))
      && (namedByWords(onScreen) || !this.deps.openCall?.(sessionId))
      && (!this.toldOf(sessionId)?.cut || this.isCutTold(sessionId, onScreen))) {
      this.preTurn.set(sessionId, asRead(onScreen))
      return
    }
    this.preTurn.delete(sessionId)
    // As the screen has it, as preTurn is read: a hook's words joined to it are gone with its turn (endTurn).
    if (onScreen?.kind === 'question') this.shown.set(sessionId, asRead(onScreen))
    if (!anew) onScreen = view = heldCard(view)
    const fingerprint = fingerprintOf(view)
    // This turn's dialog is on screen: its close is told as a question's (onQuestionGone), not as clear.
    this.told.delete(sessionId)
    // The cut question told, read whole now (the pane grew, the agent was opened): its words go out on its id, so every
    // client shows them in its place and nothing rings again (#6154).
    if (this.cutWords(sessionId, view)) return
    // The question announced, its dialog moved but not its words: the same question, under the same id. Pushed
    // again only when nothing was seen since a reset or an unconfirmed miss, as a new dialog would be.
    const held = this.heldRequestId(sessionId, view)
    if (held) {
      if (watch) watch.drawn = held
      const words = this.lastWords.get(sessionId)!
      words.waiting = waitingWith(view)
      if (anew) words.told.size = watch?.size
      if (words.width !== view.drawn?.width) Object.assign(words, heldAs(view))
    }
    const same = this.last.get(sessionId) === fingerprint
    if (same && (held || namedByWords(view))) {
      if (view.whole && view.dialog) this.wholeDialog.set(sessionId, view.dialog)
      // Told with a row left to the computer that is no longer (#6258: the engine's record was read since): told again on
      // its id, as a cut question's words are.
      const told = this.toldOf(sessionId), words = this.lastWords.get(sessionId)
      if (told && words && !told.cut
        && told.rows.some((row) => row.onComputer && view.rows.some((now) => now.number === row.number && !now.onComputer))) this.announce(sessionId, told.id, view, words)
      return
    }
    // The same dialog, its command no longer known whole: the engine's record may not have been readable this once, so the
    // card stays for one read (an answer reads both again before a key is typed). The next one that can't say so is announced.
    if (view.whole === false && view.dialog && this.last.has(sessionId) && this.wholeDialog.get(sessionId) === view.dialog) {
      this.wholeDialog.delete(sessionId)
      return
    }
    if (held) {
      // A choice may be the computer's where the pane breaks its folder or its command: told again in the card's place.
      const words = this.lastWords.get(sessionId)!
      const seen = this.last.has(sessionId) && (!words.lead || view.rows.every((row, i) => offeredLabel(row) === offeredLabel(words.told.view.rows[i])))
      this.last.set(sessionId, fingerprint)
      if (!seen) this.announce(sessionId, held, view, this.lastWords.get(sessionId)!)
      return
    }
    const resized = this.sameOverHeight(sessionId, view, cardBefore)
    if (resized) {
      const { asking, own } = this.lastWords.get(sessionId)!
      this.last.set(sessionId, fingerprint)
      this.announce(sessionId, this.lastId.get(sessionId)!, view, { asking, own, resized })
      return
    }
    // By the dialog as the screen has it: a daemon started again has no hook's words, and must name it the same (#6153).
    const drawn = onScreen?.kind === 'question' ? onScreen : view
    const asking = this.askingOf(sessionId, drawn)
    if (asking === undefined) {
      // Not announced yet, it has no close to tell: its wait ends as clear, and scrolled up over meanwhile it is told as
      // that view, as a wait a hook said is (dialogShown).
      this.told.set(sessionId, true)
      return
    }
    this.last.set(sessionId, fingerprint)
    const asked = { asking, own: inDoubt(drawn) ? this.lastWords.get(sessionId)?.own ?? randomBytes(4).toString('hex') : undefined }
    const requestId = this.wasLetGo(sessionId, drawn) ? `q_${randomBytes(4).toString('hex')}` : askedId(sessionId, drawn, asked)

    // A pane-derived question has no tool_use id. The key only has to round-trip through the device and
    // back (the answer is keyed into the pane, not matched to a tool call), so the question's own text
    // serves as both — and the device dedups a repeated push by this id. The answer brings the id back,
    // and AskQuestionController recomputes it off the live pane before typing: a different id there
    // (and none the watcher holds for it) means a different dialog, and the answer is refused
    // (STALE_QUESTION) instead of keyed into it.
    if (joined && onScreen?.kind === 'question' && onScreen.partial) console.log(`[question] ${sid(sessionId)} cut dialog announced from its hook question`)
    this.announce(sessionId, requestId, view, asked)
  }

  /**
   * A question cut at its top that no hook's words made whole (#6154). Told once it stood through a second read, so one
   * being drawn or closing is not, as a dialog to answer on the computer; under a question's id, which its words keep
   * when they come (cutWords). Told cut already, it is told again on its id where a join or a blank read cleared that it
   * was. Over a question told whole, its rows decide: rows that can be that one's are a scroll of it, which never rings,
   * unless the records say another asking since a key of ours or a missed read (askedAnew); rows that can't are the next
   * question, and that one is closed for it (dialogShown).
   */
  private cutShown(sessionId: string, view: QuestionView, watch: Watch | undefined): void {
    if (!watch) return
    const told = this.toldOf(sessionId)
    if (told && this.isCutTold(sessionId, view)) {
      if (this.last.get(sessionId) !== CUT_SHOWN) this.dialogShown(sessionId, 'cut', false, told.id)
      return
    }
    if (told && !told.cut && couldBe(view.rows, told.rows, true, told.typeRow) && !this.askedAnew(sessionId)) return
    const reads = watch.cut && fingerprintOf(watch.cut.view) === fingerprintOf(view) ? watch.cut.reads + 1 : 1
    watch.cut = { view, reads }
    if (reads < CUT_READS) return
    // An id of its own each time it is told, never of its rows: a cut card's rows don't say which request it is. Its words,
    // read whole, keep it (cutWords); a daemon started again over it tells it anew.
    const asked = this.cutAsking(sessionId, view), id = `q_${randomBytes(4).toString('hex')}`
    this.dialogShown(sessionId, 'cut', false, id)
    this.toldRows.set(sessionId, { id, rows: view.rows, cut: true, typeRow: view.rows.find((row) => TYPE_ROW.test(row.label))?.number, asked,
      askingThen: this.deps.asking?.(sessionId) ?? null })
  }

  /** Whether [view], cut or whole, can be the cut question told (cutShown), by its rows then and now. */
  private isCutTold(sessionId: string, view: QuestionView): boolean {
    const told = this.toldOf(sessionId)
    if (!told?.cut) return false
    // One told over a draft (#6173) drew no rows for the reader: what is drawn in its place can be it, its words say (cutWords).
    if (told.draft) return true
    if (view.partial) return couldBe(view.rows, told.rows, false, told.typeRow)
    const own = [...view.rows, ...(view.typeRow ? [view.typeRow] : [])]
    // One row at least in common: a cut one told with none in view (Claude Code 2.1.339 can draw none) is no question's.
    return told.rows.some((row) => own.some((mine) => mine.number === row.number))
      && couldBe(told.rows, own, true, told.typeRow ?? view.typeRow?.number)
  }

  /** Whether [view], whole, is the cut question told, its rows then the same now: announced on its id.
   *  Another question after it is not, and is announced as any new one. */
  private cutWords(sessionId: string, view: QuestionView): boolean {
    const told = this.toldOf(sessionId)
    if (!told || !this.isCutTold(sessionId, view)) return false
    // The one told only while the engine's records say the asking they said then: under another it is the next one, and the
    // card told closes for it. A permission's, where either asking is not known, too.
    const asking = this.deps.asking?.(sessionId) ?? null, then = told.askingThen ?? null
    if (keepsIdByWords(view) ? asking !== null && then !== null && asking !== then : asking === null || asking !== then) {
      this.lastId.delete(sessionId)
      this.lastWords.delete(sessionId)
      this.toldRows.delete(sessionId)
      this.deps.onQuestionGone?.(sessionId, told.id)
      return false
    }
    this.last.set(sessionId, fingerprintOf(view))
    this.announce(sessionId, told.id, view, told.draft ? this.cutAsking(sessionId, view) : told.asked)
    return true
  }

  /** The question last told, while that is the one the session holds still. */
  private toldOf(sessionId: string): Told | undefined {
    const told = this.toldRows.get(sessionId)
    return told && told.id === this.lastId.get(sessionId) ? told : undefined
  }

  /** What a cut question's id and words are held by, as a whole one's (#6153) by [view] as the screen has it: no asking for
   *  one named by its words, or one the lead's records can't speak of (notTheLeads); in doubt, a word of this daemon's own
   *  beside it. A cut question waits for no transcript: it is told after its second read. */
  private cutAsking(sessionId: string, view: QuestionView): Asked {
    const asking = namedByWords(view) || notTheLeads(view, this.deps.questionOpen?.(sessionId)) ? null : this.deps.asking?.(sessionId) ?? null
    return { asking, own: inDoubt(view) ? this.lastWords.get(sessionId)?.own ?? randomBytes(4).toString('hex') : undefined }
  }

  /**
   * A cut Claude Code dialog made whole from this session's hook questions (joinHookQuestion), `many` where more than
   * one fits, or null. Null and `many` are said
   * once per cut dialog and reason, in fixed words: a cut dialog nobody is shown is otherwise silent in the log.
   */
  private joinCut(sessionId: string, view: QuestionView): QuestionView | 'many' | null {
    const hooks = this.hooks.get(sessionId)
    const matches = hookMatches(view, hooks ?? [])
    if (matches.length === 1) return matches[0]
    // A part more than one of its call's questions fits (the same last line and choices, other words), with no tab
    // drawn that says which it is, is no one's: told as cut, answered on the computer (#6166). One whose tab is drawn
    // is told by its own words and that place (#6153). The hook keeps the newest call's questions only, so one of an
    // earlier call is never weighed against them.
    if ((matches.length === 0 || typeof view.place === 'number') && !view.partial) return null
    const why = matches.length > 1 ? 'more than one hook question matches' : hooks?.length ? 'no hook question matches' : 'no hook question'
    const said = `${why}|${fingerprintOf(view)}`
    if (this.unjoined.get(sessionId) !== said) {
      this.unjoined.set(sessionId, said)
      console.log(`[question] ${sid(sessionId)} cut dialog not announced · ${why}`)
    }
    return matches.length > 1 ? 'many' : null
  }

  /**
   * A dialog the person answers in the terminal is on screen (#5479). Said once while its kind stays: its id and
   * fingerprint are the kind's alone, so a repaint is not news. Back after a close, it is said again, once. What it
   * replaces, a question or a dialog of another kind, is closed first, or a client would go on showing it.
   */
  private dialogShown(sessionId: string, dialog: PersonDialog, first = false, id?: string): void {
    this.breakMisses(sessionId)
    // Claude Code's view scrolled up over its ask (#6144). Over the question told, it still waits below the edge: told
    // once, and back at the bottom the same question, in silence. Over one not told, the line alone is no proof: it rings
    // only once its wait is known (awaitDialog, askingOf), and is read again until then. At a watch's first read it
    // is told from the line itself: a wait from before the daemon or the watch began had its hook said to no one here.
    if (dialog === 'scrolled' || (dialog === 'draft' && id === undefined)) {
      const held = this.lastId.get(sessionId)
      if (scrolledOver(held)) return
      if (held === undefined && !this.told.has(sessionId) && !first) return
      // Over a draft (#6173) its words are not drawn for the reader: told on an id of its own, as a cut one is (cutShown),
      // which its words keep once the box is cleared (cutWords).
      if (dialog === 'draft') {
        const draft = `q_${randomBytes(4).toString('hex')}`
        this.dialogShown(sessionId, 'draft', false, draft)
        this.toldRows.set(sessionId, { id: draft, rows: [], cut: true, draft: true, asked: { asking: null }, askingThen: this.deps.asking?.(sessionId) ?? null })
        return
      }
    // In the turn before's dialog's place, so that one left, as another question there says it (#6172). A question cut at
    // its top (#6154), or one over a draft (#6173), may be that one still.
    } else if (dialog !== 'cut' && dialog !== 'draft') this.preTurn.delete(sessionId)
    // The wait a hook said is this dialog's: its close is told as a question's, not as clear.
    this.told.delete(sessionId)
    const fingerprint = `${DIALOG_SHOWN}${dialog}`
    const last = this.last.get(sessionId)
    // The same kind on another id is another wait: a cut question after the one told cut (#6154).
    if (last === fingerprint && (id === undefined || id === this.lastId.get(sessionId))) return
    this.last.set(sessionId, fingerprint)
    // An MCP server's form told over a draft is this one, its box empty now, while its asking is the same (#6222): one
    // wait, one id, as a question's words keep it (cutWords).
    const told = dialog === 'mcp_input' ? this.toldOf(sessionId) : undefined
    const same = told?.draft && told.askingThen && told.askingThen === this.deps.asking?.(sessionId) ? told.id : undefined
    if (same) this.toldRows.delete(sessionId)
    const requestId = id ?? same ?? dialogRequestId(this.idKey.get(sessionId) ?? sessionId, dialog)
    const held = this.lastId.get(sessionId)
    // Told already: its dialog was drawn between, and waited for its transcript, so nothing else was told (askingOf).
    if (held === requestId && last?.startsWith(UNATTACHED)) return
    if (held && held !== requestId) this.deps.onQuestionGone?.(sessionId, held)
    this.lastId.set(sessionId, requestId)
    // Nothing of a question it replaced stays: the turn's end reads this dialog, not that question's drawing (endTurn).
    this.shown.delete(sessionId)
    this.answered.delete(sessionId)
    if (this.kept.get(sessionId) !== requestId) this.kept.delete(sessionId)
    // Not a question: no answer may keep its id by words.
    this.lastWords.delete(sessionId)
    this.wholeDialog.delete(sessionId)
    const baseline = this.pendingBaselines.get(sessionId)
    if (baseline) baseline.cancelled = true
    this.deps.onDialog?.(sessionId, requestId, dialog)
  }

  /**
   * A tick with no question and no dialog on the pane, for a session whose hook queued questions (#5520). It drops
   * what the pane says was answered or skipped, counts the reads without the block (its queued line or its opened
   * view), and while the block shows says the oldest question left: one row per agent (the spec's Q1 (a)), the next in
   * place of the one before, a repaint no news. False leaves the tick to noteGone, which closes a stopping question or
   * a dialog in the slot on its two misses, as today, so a one-tick repaint never closes it; the queued one comes at
   * the tick after.
   */
  private queuedShown(sessionId: string, reading: QueuedReading | undefined): boolean {
    const state = this.queued.get(sessionId)
    if (!state) return false
    const dropped = dropAnswered(state, reading?.submitted ?? [])
    const view = reading?.view ?? null
    const block = !!(reading?.line || view)
    if (view) dropSkipped(state, view, dropped)
    if (block) { state.seen = true; state.misses = 0 }
    else if (state.seen && ++state.misses >= GONE_TICKS) {
      // The block left the pane: the turn ended, a message was sent or the questions were skipped, and they live only
      // within it, so all of the session's go. A miss before the block was seen drops none: the hook can come first.
      state.questions = []
      state.seen = false
      state.misses = 0
      state.view = null
    }
    if (this.closeQueued(sessionId, state)) return true
    const next = state.questions[0]
    const held = this.lastId.get(sessionId)
    if (!block || !next || (held !== undefined && !held.startsWith(QUEUED_ID))) return false
    this.misses.delete(sessionId)
    // The block with no dialog over it, twice in a row: the turn before's dialog left, as noteGone says it (#6172).
    if (++state.alone >= GONE_TICKS) this.preTurn.delete(sessionId)
    if (this.last.get(sessionId) !== `queued|${next.requestId}`) this.sayQueued(sessionId, next)
    return true
  }

  /** Says [next] as the session's row. A queued one held before is replaced with no close between: the row stays, and the
   *  devices keep its ring for the next of the turn. */
  private sayQueued(sessionId: string, next: QueuedQuestion): void {
    this.last.set(sessionId, `queued|${next.requestId}`)
    this.lastId.set(sessionId, next.requestId)
    const asked = { key: next.question, q: next.question, options: [...next.options], multi: false }
    this.deps.onQuestion(sessionId, next.requestId, [asked], { permission: false, dialog: next.question, queued: true })
  }

  /** The queued question held is gone and none is left: its row closes now (plan Q3), not on the block's two misses. */
  private closeQueued(sessionId: string, state: Queued): boolean {
    const held = this.lastId.get(sessionId)
    if (!held?.startsWith(QUEUED_ID) || state.questions.length) return false
    this.forget(sessionId)
    this.deps.onQuestionGone?.(sessionId, held)
    return true
  }

  private announce(sessionId: string, requestId: string, view: QuestionView, { asking, own, lead, resized }: Asked & { resized?: Resized }): void {
    // A question in a dialog's place (#5479): the dialog is closed first, its id never a question's. A question that
    // replaces a question keeps today's way, its new id said over the old.
    const held = this.lastId.get(sessionId), watch = this.watching.get(sessionId)
    if (held?.startsWith('d_')) this.deps.onQuestionGone?.(sessionId, held)
    this.lastId.set(sessionId, requestId)
    if (watch) watch.drawn = requestId
    if (view.whole && view.dialog) this.wholeDialog.set(sessionId, view.dialog)
    else this.wholeDialog.delete(sessionId)
    const last = held === requestId && !this.answered.has(sessionId) ? this.lastWords.get(sessionId) : undefined
    const options = view.rows.map(offeredLabel), choices = JSON.stringify(options)
    // Announced now, it waits: an answer that went in before was to an earlier asking. Told again to a client that
    // joined, a question kept past its turn is still the one kept, and still read for the window only.
    this.answered.delete(sessionId)
    if (this.kept.get(sessionId) !== requestId) this.kept.delete(sessionId)
    // Told again under its id, it keeps the words and the call it was first told with (#6172).
    const leads = view.drawn && (lead ?? { told: view, call: this.deps.openCall?.(sessionId) })
    this.lastWords.set(sessionId, { by: heldBy(view), asking, own, waiting: waitingWith(view), width: view.drawn?.width, lead: leads,
      resized: resized ?? { call: this.deps.openCall?.(sessionId), offered: offersYes(view) ? view : undefined },
      told: { view, size: watch?.size, undrawn: watch?.undrawn },
      choices: [...(last && !last.keyed ? last.choices : []).filter((other) => other !== choices), choices].slice(-CHOICES_KEPT) })
    this.toldRows.set(sessionId, { id: requestId, rows: [...view.rows, ...(view.typeRow ? [view.typeRow] : [])], cut: false,
      typeRow: view.typeRow?.number ?? view.rows.find((row) => TYPE_ROW.test(row.label))?.number, asked: { asking, own } })
    const baseline = this.pendingBaselines.get(sessionId)
    if (baseline) baseline.cancelled = true
    // Counted by engine alone, to see how many approvals lose their yes from afar to a dialog the reader doesn't know.
    if (view.unplaced) console.log(`[question] approval not known · ${this.deps.getSession(sessionId)?.engine ?? 'unknown'}`)
    const question = leads?.told.question ?? view.question
    this.deps.onQuestion(sessionId, requestId, [{
      key: question,
      q: question,
      options,
      multi: view.multi,
      ...(view.typeRow && !view.multi && !view.permission ? { canText: true } : {}),
    }], { permission: isApprovalDialog(view), dialog: view.dialog ?? view.question,
      // A command's card says its command apart, for a client that shows it alone, the dial (#6063).
      ...(view.command !== undefined ? { command: view.command, whole: view.whole === true } : {}) })
  }
}

/**
 * A session's watch (#6144, #6154). [read]: a read of its pane came since it began. [cut]: the question cut at its top the
 * last reads found, and how many in a row.
 */
interface Watch {
  read: boolean
  cut?: { view: QuestionView; reads: number }
  /** The pane's size at the last read; when a read found it changed, what the last read showed and what the look after it did, until the pane is
   *  known drawn anew, and whether it was made [taller] alone; whether the last read found it not drawn anew; the look that read asked for (isDrawn, #6247). */
  size?: string
  /** The permission its first read found, while it waits for its look. */
  first?: Asked & { told: { view: QuestionView }; keyed?: boolean; missed?: boolean }
  changed?: { at: number; text: string; settling?: true; look?: string[]; taller?: true }
  undrawn?: boolean
  look?: NodeJS.Timeout
  /** The card the last read found drawn, by its id: none after a read that found another thing or could not read, or a poll that read nothing (#6258). */
  drawn?: string
}

/** A question told (#6154): its id, the rows it was told with, whether it was told cut, and the number of its row for
 *  one's own words, which holds whatever is typed in it. */
interface Told {
  id: string
  rows: readonly QuestionRow[]
  cut: boolean
  typeRow?: string
  /** What its words, read whole after, are announced with. */
  asked: Asked
  /** A cut one's: the asking the engine's records said as it was told, null where they said none. */
  askingThen?: string | null
  /** Told over a draft (#6173): no rows were drawn for the reader. */
  draft?: true
}

/** Which asking a dialog's id and words are held by, and in doubt a word of this daemon's own beside it, so a daemon
 *  started again names it anew (#6153). */
interface Asked {
  asking: string | null
  own?: string
  /** Of a permission of the lead's (facets/screen.ts `drawn`): as it was told, and its call, once the records named one
   *  (askedByAnother, #6172), and whether that is known for its own. */
  lead?: { told: QuestionView; call?: string | null; sure?: true }
}

/** A permission's call, once the records named one, and its dialog as it offered a yes, by which its card is kept as its pane
 *  changes height (sameOverHeight, #6258); [kept]: it was. */
interface Resized { call?: string; offered?: QuestionView; kept?: true }

/** A dialog's id, of the view as the screen has it and what it is asked by. */
function askedId(sessionId: string, view: QuestionView, { asking, own }: Asked): string {
  return questionRequestId(sessionId, view, own && asking ? `${own}|${asking}` : asking)
}

/**
 * Whether the rows of a cut view [shown] can be [own]'s, by number and words: each number they share says the same. Rows
 * of [own] read whole are all it has, so any other is the engine's own (Claude Code's Type something and Chat about this,
 * which a whole view keeps apart or drops); rows of a cut one are those it showed, and a scroll shows others.
 * [typeRow]'s number, the row for one's own words, says the same whatever is typed in it.
 */
function couldBe(shown: readonly QuestionRow[], own: readonly QuestionRow[], ownWhole: boolean, typeRow?: string): boolean {
  const labels = new Map(own.map((row) => [row.number, row.label]))
  return shown.every((row) => {
    if (row.number === typeRow) return true
    const label = labels.get(row.number)
    return label !== undefined ? startOf(row.label, label) : !ownWhole || TYPE_ROW.test(row.label) || CHAT_ROW.test(row.label)
  })
}

/** Whether [requestId], held, is a question's a scrolled view lies over, not a dialog's (#6144). */
const scrolledOver = (requestId: string | undefined): boolean => requestId !== undefined && !requestId.startsWith('d_')

/** Drops the oldest queued question titled [title]; whether one was (#5520). */
function dropTitled(state: Queued, title: string): boolean {
  const index = state.questions.findIndex((asked) => sameTitle(title, asked.question))
  if (index < 0) return false
  state.questions.splice(index, 1)
  return true
}

/**
 * Each title the pane lists as submitted drops the oldest queued question of that title, but for the titles dropped
 * as answered already: an answer, the drive's or the person's, stays listed for later reads, and two calls can ask the
 * same thing, so each title listed drops one question (#5520). The list read empty, those are done with. The titles
 * dropped now.
 */
function dropAnswered(state: Queued, submitted: readonly string[]): string[] {
  if (!submitted.length) { state.answered = []; return [] }
  const accounted = [...state.answered]
  const dropped: string[] = []
  for (const title of submitted) {
    const index = accounted.findIndex((done) => sameTitle(title, done))
    if (index >= 0) accounted.splice(index, 1)
    else if (dropTitled(state, title)) dropped.push(title)
  }
  state.answered = [...state.answered, ...dropped].slice(-QUEUED_MAX)
  return dropped
}

/**
 * The opened view (#5520): a question left it, skipped or answered there, when its count fell and another title came,
 * and it goes, unless its title was just dropped as submitted. Moving between the questions keeps the count, so the
 * person's own navigation drops nothing (plan Q3).
 */
function dropSkipped(state: Queued, view: NonNullable<QueuedReading['view']>, dropped: readonly string[]): void {
  const last = state.view
  const n = view.of?.n ?? 1
  if (last && n < last.n && !sameTitle(view.title, last.title)
    && !dropped.some((title) => sameTitle(title, last.title))) dropTitled(state, last.title)
  state.view = { title: view.title, n }
}

/** Snapshot scalar values before awaiting I/O: registry records can change in
 * place when an engine exits, moves, or is replaced in the same pane. The process by its key: the start
 * `ps` tells moves by a second with the clock, and an answer under way stopped half given (#6417). */
function questionCaptureGeneration(session: RegisteredSession | undefined): string {
  return session ? JSON.stringify([session.agentId, session.sessionId, session.engine, session.active,
    session.tmuxPane, session.primaryRuntimeKey, session.runtimes, session.processIdentity && processIdentityKey(session.engine, session.processIdentity)]) : ''
}

/**
 * What makes two captures the SAME dialog: its words, its options, its arity — and, when the parser kept
 * the whole dialog, what it says below its first line (a command that differs only on its second line is
 * another prompt).
 *
 * ⚠️ NOT the raw `dialog`. The id is recomputed every 1.5s poll and again at the moment an answer is typed,
 * so it may only change when the QUESTION does. The raw dialog changes on its own: Hermes and Muse paint a
 * live timer inside it (`(01m30s · ↓ 82 tok)`, `(21s · esc to interrupt)`), and every engine moves its
 * `❯`/`›`/`>` cursor and ticks its `[✔]` boxes in place. Hashed raw, a question was re-announced as new on
 * every poll — the needs-you alert, the sound, the dial push, again and again — and every answer from a
 * dial, a device or the cable was refused as STALE_QUESTION. `dialogSignature` is the dialog with all of
 * that taken out; the raw text still goes, unchanged, to the pair's floor (isApprovalDialog, pair/sensor).
 *
 * Something it does not strip can still move it: one question was seen re-announced every minute under a new
 * id, and each answer refused. So a question keeps the id it was announced under while its words stay
 * (QuestionWatcher.heldRequestId), and an approval's id moves with its whole body (keepsIdByWords): an answer
 * meant for one command must never be typed into another.
 */
function fingerprintOf(view: QuestionView): string {
  const base = view.mark === undefined ? questionWords(view) : `${questionWords(view)}|${view.mark}`
  return view.dialog === undefined ? base : `${base}|${dialogSignature(view.dialog)}`
}

/** A question's words, its options and its arity: what it asks, whatever else its dialog paints. */
function questionWords(view: QuestionView): string {
  return `${view.question}|${view.rows.map((r) => r.label).join('|')}|${view.multi}`
}

/** Whether a pane of size [now] (`cols`x`rows`) is one of [before] with rows added, and as wide. */
function madeTaller(before: string, now: string): boolean {
  const [[cols, rows], [wide, high]] = [before, now].map((size) => size.split('x').map(Number))
  return wide === cols && high > rows
}

/** Whether a pane of size [now] is one of [before] made higher or lower alone; false where either isn't known. */
const otherHeight = (before?: string, now?: string): boolean => !!before && !!now && (madeTaller(before, now) || madeTaller(now, before))

/** Whether [view] offers a choice from here that is no refusal. */
const offersYes = (view: QuestionView): boolean => view.rows.some((row) => !row.onComputer && !declines(row.label))

/** What a permission is drawn with over its choices, line for line: a low pane cuts its top, and draws no choice or some. */
function overChoices({ dialog = '' }: QuestionView): string[] {
  const lines = dialog.split('\n'), first = lines.findLastIndex((line) => parseRow(line)?.number === '1')
  return first < 0 ? lines : lines.slice(0, first)
}

/** Whether what one of the two draws over its choices is all, or the end, of what the other does, by more than the question
 *  every command has. */
function endsAlike(a: QuestionView, b: QuestionView): boolean {
  const [short, long] = [overChoices(a), overChoices(b)].sort((one, other) => one.length - other.length)
  const end = long.slice(long.length - short.length)
  // The first line of a dialog is kept without its indent.
  return short.filter((line) => line.trim()).length > 1 && short.every((line, i) => i ? line === end[i] : line.trimStart() === end[i].trimStart())
}

/** Whether each choice both views draw says the same, one cut before its folder by its letters. */
const sameChoices = (a: QuestionView, b: QuestionView): boolean =>
  a.rows.every((row) => b.rows.every((other) => other.number !== row.number || (row.letters ?? other.letters
    ? (row.letters ?? lettersMark(row.label)) === (other.letters ?? lettersMark(other.label)) : other.label === row.label)))

/** Whether two views are one permission but for where its pane breaks it (#6172): its choices, which are read alike at every
 *  width, to the letter, but where a folder's name is cut out of one, and its question and every row it is drawn with, that
 *  name's too, but for their breaks. Codex's pane doesn't say how it broke a row (#6255): at another width its command is
 *  the same one only read whole at both, whatever its record says of it (`unrecorded`), and on one row, to the letter, its
 *  edits never, and any other with every row the same. A choice of it that names its command may then be the computer's at
 *  one width alone. */
function sameButBreaks(a: QuestionView, b: QuestionView): boolean {
  const codex = b.drawn !== undefined && b.frame === undefined
  if (codex && (a.drawn?.width === b.drawn?.width || (b.command === undefined && b.drawn?.rows !== null))) return heldBy(a) === heldBy(b)
  return a.rows.length === b.rows.length
    && a.rows.every((row, i) => codex ? row.label === b.rows[i].label
      : offeredLabel(row) === offeredLabel(b.rows[i]) || FOLDER_CUT.test(row.label) || FOLDER_CUT.test(b.rows[i].label))
    && (codex ? [a, b].every((one) => one.whole || one.unrecorded) && b.drawn?.rows !== null && a.question === b.question && !a.question.includes('\n') : unbroken(a.question, b.question))
    && unbroken(a.drawn?.rows ?? '', b.drawn?.rows ?? '')
}

/** Whether a whole card is the one that offered its yes before: by its mark, or at another width letter for letter, as that
 *  width's own card was known by (#6258). */
const sameOffer = (a: QuestionView, b: QuestionView): boolean => a.mark !== undefined
  && (a.mark === b.mark || (!!a.drawn && !!b.drawn && a.drawn.width !== b.drawn.width && sameButBreaks(a, b)))

/** Whether [a] and [b] are the same letters and blanks but where a row of either breaks: there the other may go on with
 *  blanks or none, as a pane breaks a row at a blank or inside a word. */
function unbroken(a: string, b: string): boolean {
  const [one, other] = [a, b].map((text) => [...text.matchAll(/(\s*)(\S)/g)])
  return one.length === other.length && one.every(([, gap, letter], i) => letter === other[i][2]
    && (gap === other[i][1] || gap.includes('\n') || other[i][1].includes('\n')))
}

/**
 * Whether a dialog may keep the id it was announced under while the rest of its body moves (heldRequestId): a
 * question may, an approval never, so an answer meant for one command is never typed into another. isApprovalDialog
 * reads Hermes's and Copilot's by their title, which a long boxed command pushes out of the dialog, and Hermes titles
 * its prompt by the URL under the command: kept by its words, `curl -s` becoming `rm -rf` was not asked again, and the
 * answer was taken. Rows shaped as an approval's are enough to refuse, so a yes-or-no question moves its id with its
 * body, as before.
 */
function keepsIdByWords(view: QuestionView): boolean {
  return !isApprovalDialog(view) && !offersApproval(view.rows)
}

/**
 * What a dialog's id is held by while it is drawn: a question's words, with its place in its call where the screen shows
 * one of several, so the next that reads alike is not it. A question whose place the pane cut is held by its whole body, as
 * an approval is. One joined to its hook's words has no place: they tell it from the others of its call.
 */
function heldBy(view: QuestionView): string {
  const held = keepsIdByWords(view) && view.place !== null ? questionWords(view) : fingerprintOf(view)
  return namedByWords(view) ? held : `${ASKING_HELD}${view.place || ''}|${held}`
}

/** How the open card in [view] is held from this read on: as before by one of a pane not drawn anew yet (#6247). */
const heldAs = (view: QuestionView): { by?: string; width?: number } => view.undrawn ? {} : { by: heldBy(view), width: view.drawn?.width }

/** How many requests wait where [view] is drawn, itself among them: a screen that counts none draws one. */
const waitingWith = (view: QuestionView): number => view.waiting ?? 1

/** A dialog as a read found it: its words, and how many waited with it. */
interface AsRead { fingerprint: string; waiting: number }
const asRead = (view: QuestionView): AsRead => ({ fingerprint: fingerprintOf(view), waiting: waitingWith(view) })

/** Whether [view] is the dialog [before] still: with fewer waiting than then, one in doubt may be another (#6172). */
const isStill = (view: QuestionView, before: AsRead | undefined): boolean =>
  before?.fingerprint === fingerprintOf(view) && (!inDoubt(view) || waitingWith(view) >= before.waiting)

/** Whether a dialog's id is its words' alone: a question no engine's record says the asking of. One that carries a mark
 *  (questionPane.ts ownQuestion, exactRows) is named by its asking, as an approval is. */
function namedByWords(view: QuestionView): boolean {
  return view.mark === undefined && keepsIdByWords(view)
}

/** Whether nothing says a dialog, as the screen has it, is the lead's own (#6153): Claude Code draws a fork's question word
 *  for word as its lead's, and a permission has a place, null, only where its heading isn't one known for the lead's. */
function inDoubt(view: PaneView | undefined): boolean {
  return view?.kind === 'question' && view.place !== undefined && !view.enterSubmits
}

/** Whether the lead's records say nothing of a dialog in doubt, and are not asked: of such a permission always, of a
 *  question while the lead has none of its own open ([questionOpen]), as Claude Code writes its call about as it draws it. */
function notTheLeads(view: PaneView | undefined, questionOpen = false): boolean {
  if (view?.kind !== 'question' || !inDoubt(view)) return false
  const permission = view.place === null && !view.typeRow && !keepsIdByWords(view)
  return permission || !questionOpen
}

// A live status group: an elapsed time (`21s`, `30.5s`, `01m30s`, `1h02m`), a token counter (`↓ 82 tok`,
// `1.2k tokens`) or `esc to interrupt` inside one pair of parentheses. Units hug their digits, as every
// engine paints them, so `(see 2 files)` or `(tokens.json)` is never mistaken for one.
const TIMER_GROUP = String.raw`\([^()\n]*?(?:\b\d+(?:\.\d+)?(?:ms|s|m|h)\b|\b\d+m\d+s\b|\b\d+h\d+m\b|\d+(?:\.\d+)?k?\s*tok(?:en)?s?\b|esc to interrupt)[^()\n]*\)`
const TIMER_GROUP_RE = new RegExp(TIMER_GROUP, 'i')
const TIMER_GROUPS_RE = new RegExp(TIMER_GROUP, 'gi')
// The same, outside parentheses: `↓ 82 tokens · esc to interrupt`.
const STATUS_BITS_RE = /[↑↓]\s*\d+(?:\.\d+)?k?\s*tok(?:en)?s?\b|\besc to interrupt\b/i
// A bare elapsed time, with no parentheses and no ` · ` to mark it: a status line that is only a word or
// three and a duration — a verb in -ing/-ed (`waiting 3s`, `thinking 4s`, `Churned for 4s`) or anything
// trailing off in an ellipsis (`Waiting… 12s`, `Fetch Bitcoin price… 1m33s`). A command's own number stays:
// `sleep 30s` and `retry after 30s` are neither.
const DURATION = String.raw`(?:\d+h\d+m(?:\d+s)?|\d+m\d+s|\d+(?:\.\d+)?m?s)`
const WORDS = String.raw`(?:\p{L}[\p{L}'’-]*\s+){0,2}\p{L}[\p{L}'’-]*`
const BARE_TIMER_LINE_RE = new RegExp(String.raw`^${WORDS}(?:(?<=ing|ed)(?:\s+for)?\s+|\s*(?:…|\.{3})\s*)${DURATION}$`, 'iu')
// …and one hung off the end of a longer line, after an ellipsis or a column gap: grok's right-aligned
// `Waiting on answers for Which color should I report?             4.2s`. Only the time goes.
const TRAILING_TIMER_RE = new RegExp(String.raw`(?:(?<=…|\.{3})\s*|\s{2,})${DURATION}$`, 'u')
// Codex's cursor readout under its question's rows: `option 2/4 | tab to add notes`.
const CURSOR_READOUT_RE = /^option\s+\d+\s*\/\s*\d+\b/i
// Whatever leads a line and moves on its own: a cursor (`❯ › > ▶`), a spinner frame (braille, `✻`, `◐`,
// Muse's `◇`/`◆`) or a box/tab state (`☐ ☒ ✔ ○ ● ◉`).
const LEAD_MARKS_RE = /^(?:[❯›>▶►▸➤\u2800-\u28ff✻✽✶✳✢✺✹✸✷◐◓◑◒◴◵◶◷◇◆☐☑☒✔✓✗✘○◯●◉◎]\s*)+/u
// A row's own state right after its number, or at the start of an unnumbered row: `[ ]`, `[✔]`, `(•)`, `◉`.
const ROW_STATE_RE = /^(\d+[.)]\s+|)(?:\[[^\]\n]?\]|\([^)\n]?\)|[☐☑☒✔✓○◯●◉◎])\s*/u
// Box drawing: frames and rules redraw to the pane's width.
const BOX_RE = /[\u2500-\u257f]+/g
// Claude Code's safety prompt, unanswered, counts down to its automatic block in a notice of its own: `⚠ Claude Code
// will automatically block this request in 1:55, to avoid holding up an unattended session`. The clock ticks every
// second, and the timer rules above miss it: one dialog was announced as 80 questions in 2 minutes (#5599). The notice
// is a `⚠` line and the lines its sentence wraps onto, which start lowercase or with the clock, never a capital (the
// question line), a row number or a mark. Only its clock goes, and its lines are joined, as the pane's width decides
// where they break (at 60 columns the clock starts the next line): a command's line that starts with `⚠`, in a heredoc
// or a commit message, keeps every other word.
const COUNTDOWN_RE = /(?<=\bin)\s+\d+(?::\d\d){1,2}\b/
const NOTICE_GOES_ON_RE = /^\s*(?:\p{Ll}|\d+(?![\d.)]))/u
// A quoted paragraph (Claude Code's `│ reason`): a bar leads it and none closes it, as a frame's would. Its lines
// are joined, so a pane that wraps it elsewhere gives the same words; a command's own lines stay apart, as a line
// break in a command is meaning.
const QUOTE_RE = /^\s*│(?!.*│\s*$)/

/** The countdown notice that starts at `at`, as one line without its clock, and the line after it; or null. */
function countdownNotice(lines: string[], at: number): { line: string; next: number } | null {
  // A status-shaped line is dropped on its own below; joined into the notice, it would take the notice's other words.
  const status = (line: string) => TIMER_GROUP_RE.test(line) || STATUS_BITS_RE.test(line)
  if (!lines[at].trimStart().startsWith('⚠') || status(lines[at])) return null
  let next = at + 1
  while (next < lines.length && NOTICE_GOES_ON_RE.test(lines[next]) && !status(lines[next])) next++
  // Trimmed first, so a join leaves no column gap for the trailing-timer rule to read as one.
  const notice = lines.slice(at, next).map((line) => line.trim()).join(' ')
  return COUNTDOWN_RE.test(notice) ? { line: notice.replace(COUNTDOWN_RE, ''), next } : null
}

/**
 * The dialog as a person reads it, with nothing that changes while it waits: status lines (a live timer,
 * bare or in parentheses, a token counter, `esc to interrupt`), a countdown's clock and Codex's cursor readout dropped;
 * a countdown notice's and a quoted paragraph's wrapped lines joined; cursor marks, spinner frames
 * and checkbox/radio state stripped; frames and whitespace collapsed. Every word of the prompt stays —
 * two commands that differ anywhere are still two signatures.
 */
function dialogSignature(dialog: string): string {
  const out: string[] = []
  const lines = dialog.replace(/\u00a0/g, ' ').split('\n')
  let quoted = false
  for (let i = 0; i < lines.length; i++) {
    const notice = countdownNotice(lines, i)
    const raw = notice?.line ?? lines[i]
    if (notice) i = notice.next - 1
    let line = raw.replace(BOX_RE, ' ').trim()
    if (CURSOR_READOUT_RE.test(line)) continue
    line = line.replace(LEAD_MARKS_RE, '')
    const row = /^\d+[.)]\s/.test(line)
    // A line that carries a live timer is the engine's status line (Hermes' `💻 curl … (01m30s · ↓ 82 tok)`
    // under its frame, Muse's `◇ Calling tools (21s · esc to interrupt)` above its rule, a bare `waiting 3s`),
    // not the prompt: the prompt is always painted on lines of its own. A ROW keeps its words; only the
    // group goes.
    if (!row && (TIMER_GROUP_RE.test(line) || STATUS_BITS_RE.test(line) || BARE_TIMER_LINE_RE.test(line))) continue
    if (!row) line = line.replace(TRAILING_TIMER_RE, '')
    line = line.replace(TIMER_GROUPS_RE, ' ').replace(ROW_STATE_RE, '$1').replace(/\s+/g, ' ').trim()
    if (!line) continue
    const quote = QUOTE_RE.test(raw)
    if (quoted && quote) out[out.length - 1] += ` ${line}`
    else out.push(line)
    quoted = quote
  }
  return out.join('\n')
}

function hash(value: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0')
}
