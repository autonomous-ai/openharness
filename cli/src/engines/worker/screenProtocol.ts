/** Private, stateless screen reads. A worker receives text, never a terminal handle. */
import type { PaneView, PersonDialog, QuestionRow, QueuedReading, ScreenReading } from '../facets/screen.js'
import type { QueuedKey } from '../facets/questionControl.js'
import { record } from './protocol.js'
import { RUNTIME_EFFORTS } from '../kit/runtime.js'
import { QUEUED_KEYS } from './questionControlProtocol.js'
import { BEFORE_CONVERSATION, REFUSES_CONVERSATION } from '../kit/screen.js'

export const SCREEN_VERSION = 1
export const SCREEN_READ = 'engine_screen_read'
export const SCREEN_CAPABILITIES = 'engine_screen_capabilities'
export const SCREEN_WAIT_MS = 1_000
export const SCREEN_IN_FLIGHT = 8
export const SCREEN_QUEUED = 64
export const SCREEN_CAPTURE_BYTES = 256 * 1024
export const SCREEN_REPLY_BYTES = 1024 * 1024
const HOLDS = ['permission_open', 'question_open', 'menu_open', 'rewind_picker_open', 'transcript_open',
  'search_open', 'trust_open', 'update_prompt_open', 'model_prompt_open', 'sign_in_open', 'popup_open',
  'prompt_hidden', 'screen_unreadable', 'account_open', 'bypass_open', 'api_key_open', 'org_settings_open',
  'held_message_open', 'mcp_input_open', 'resume_open', 'credits_open', 'auto_mode_open', 'renderer_open', 'scrolled_open', 'draft_open',
  // Codex's own screens that wait on the person (#5623).
  'daemon_open', 'sandbox_open', 'verify_open',
  // Codex's safety stops (#5653).
  'safety_open',
  // Codex's refusals of the conversation it was asked to open (#5900).
  'open_elsewhere_open', 'other_account_open']
const DIALOGS = ['account', 'trust', 'sign_in', 'update', 'model', 'bypass', 'api_key', 'org_settings', 'held_message',
  'mcp_input', 'resume', 'credits', 'auto_mode', 'renderer', 'scrolled', 'draft',
  // Codex's own screens that wait on the person (#5623).
  'daemon', 'sandbox', 'verify',
  // Codex's safety stops (#5653).
  'safety',
  // Codex's refusals of the conversation it was asked to open (#5900).
  'open_elsewhere', 'other_account']
const TEAM_HOLDS = ['team_waiting_unavailable', 'team_waiting_user', 'team_waiting_draft', 'team_waiting_idle', 'team_waiting_limit']
const fields = (value: Record<string, unknown>, names: string[]) => Object.keys(value).every(key => names.includes(key))
const text = (value: unknown, max = SCREEN_CAPTURE_BYTES): value is string => typeof value === 'string' && value.length <= max
const flag = (value: unknown) => value === undefined || typeof value === 'boolean'

export function screenCapture(value: unknown): value is string {
  return text(value) && Buffer.byteLength(value) <= SCREEN_CAPTURE_BYTES
}

/** How wide a pane is, where its terminal said it: no wider than the longest line a capture can hold. */
export function screenCols(value: unknown): value is number | undefined {
  return value === undefined || (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= SCREEN_CAPTURE_BYTES)
}

// A row walked to carries its index from 0 (facets/screen.ts `walk`), as Claude Code's teammate setup's first row does
// (2.1.351, #5640): row 0 only with a walk. A row answered on the computer is marked `onComputer: true` alone (#5640).
function questionRow(value: unknown): value is QuestionRow {
  return record(value) && fields(value, ['number', 'label', 'checked', 'walk', 'onComputer', 'letters'])
    && typeof value.number === 'string' && (/^[1-9]\d?$/.test(value.number) || (value.number === '0' && value.walk !== undefined))
    && text(value.label) && typeof value.checked === 'boolean'
    && (value.walk === undefined || value.walk === 'right' || value.walk === 'down')
    && (value.onComputer === undefined || value.onComputer === true)
    && (value.letters === undefined || (typeof value.letters === 'string' && /^[0-9a-f]{8}$/.test(value.letters)))
}

function questionView(value: unknown): value is PaneView {
  if (value === null) return true
  if (!record(value)) return false
  if (value.kind === 'review') return fields(value, ['kind', 'submitRow', 'unanswered'])
    && typeof value.submitRow === 'string' && /^(?:[1-9]\d?|Enter)$/.test(value.submitRow)
    && (value.unanswered === undefined || value.unanswered === true)
  // A command card carries its command and whether it is whole together, or neither (#6063).
  return value.kind === 'question' && fields(value, ['kind', 'permission', 'partial', 'enterSubmits', 'question', 'rows', 'multi', 'typeRow', 'dialog', 'command', 'whole', 'mark', 'place', 'waiting', 'drawn', 'frame', 'undrawn', 'uncut', 'tall', 'inPane', 'unplaced', 'atSubmit'])
    && flag(value.permission) && flag(value.partial) && flag(value.enterSubmits) && text(value.question)
    && (value.unplaced === undefined || value.unplaced === true) && (value.atSubmit === undefined || value.atSubmit === true)
    && (value.mark === undefined || (typeof value.mark === 'string' && /^[0-9a-f]{8}$/.test(value.mark)))
    && (value.place === undefined || value.place === null || (Number.isInteger(value.place) && Number(value.place) >= 0 && Number(value.place) <= 99))
    && (value.waiting === undefined || (Number.isInteger(value.waiting) && Number(value.waiting) >= 2 && Number(value.waiting) <= 99))
    && (value.drawn === undefined || (record(value.drawn) && fields(value.drawn, ['width', 'rows']) && (value.drawn.rows === null || text(value.drawn.rows))
      && Number.isInteger(value.drawn.width) && Number(value.drawn.width) >= 1 && Number(value.drawn.width) <= SCREEN_CAPTURE_BYTES))
    && (value.frame === undefined || (Number.isInteger(value.frame) && Number(value.frame) >= 1 && Number(value.frame) <= SCREEN_CAPTURE_BYTES))
    && (value.undrawn === undefined || value.undrawn === true) && (value.uncut === undefined || value.uncut === true)
    && (value.tall === undefined || (Number.isInteger(value.tall) && Number(value.tall) >= 1 && Number(value.tall) <= SCREEN_CAPTURE_BYTES))
    && (value.inPane === undefined || (Number.isInteger(value.inPane) && Number(value.inPane) >= 0 && Number(value.inPane) <= SCREEN_CAPTURE_BYTES))
    && (value.command === undefined ? value.whole === undefined : text(value.command) && typeof value.whole === 'boolean')
    && Array.isArray(value.rows) && value.rows.length <= 99 && value.rows.every(questionRow)
    && typeof value.multi === 'boolean' && (value.typeRow === null || questionRow(value.typeRow))
    && (value.dialog === undefined || text(value.dialog))
}

// A queued question's words go to every device and its key is pressed in the pane (#5520): short, one line of
// printable text, and only the closed list's keys. An engine's reader takes these bounds too, so one past them reads
// as no block rather than refusing the whole screen.
export const QUEUED_TEXT = 4_096, QUEUED_OPTIONS = 9, QUEUED_SUBMITTED = 16, QUEUED_SENT = 16, QUEUED_OF = 99
export const queuedText = (value: unknown) => typeof value === 'string' && value.length >= 1 && value.length <= QUEUED_TEXT
  && !/[\x00-\x1f\x7f-\x9f]/.test(value)
const queuedTexts = (value: unknown, max: number) => Array.isArray(value) && value.length <= max && value.every(queuedText)
const queuedKey = (value: unknown) => value === null || QUEUED_KEYS.includes(value as QueuedKey)
const count = (value: unknown) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= QUEUED_OF

function queuedOf(value: unknown) {
  return value === null || (record(value) && fields(value, ['k', 'n']) && count(value.k) && count(value.n)
    && (value.k as number) <= (value.n as number))
}

function queuedView(value: unknown) {
  return value === null || (record(value) && fields(value, ['title', 'options', 'of', 'mainPrompt'])
    && queuedText(value.title) && queuedTexts(value.options, QUEUED_OPTIONS) && queuedOf(value.of) && queuedKey(value.mainPrompt))
}

/** A reader names only what it saw: the queued line and an opened view never show together, and an empty part is none. */
function queuedReading(value: unknown): value is QueuedReading | undefined {
  if (value === undefined) return true
  return record(value) && fields(value, ['line', 'message', 'view', 'submitted', 'sent'])
    && (value.line === null || (record(value.line) && fields(value.line, ['key']) && queuedKey(value.line.key)))
    && typeof value.message === 'boolean' && queuedView(value.view) && queuedTexts(value.submitted, QUEUED_SUBMITTED)
    && queuedTexts(value.sent, QUEUED_SENT) && !(value.line && value.view)
    && Boolean(value.line || value.message || value.view || (value.submitted as string[]).length || (value.sent as string[]).length)
}

/** Malformed or oversized evidence cannot make a screen writable. */
export function screenReading(value: unknown): value is ScreenReading {
  return record(value) && fields(value, ['pane', 'question', 'messageHold', 'teamHold', 'limitWait', 'activity', 'busy', 'stoppedGoal', 'dialog', 'beforeConversation', 'refusesConversation', 'queued', 'waiting', 'background', 'commandRunning', 'turn', 'chose']) && record(value.pane)
    && fields(value.pane, ['idle', 'plan', 'dialog', 'draft'])
    && ['idle', 'plan', 'dialog', 'draft'].every(key => typeof (value.pane as Record<string, unknown>)[key] === 'boolean')
    && typeof value.busy === 'boolean' && typeof value.stoppedGoal === 'boolean'
    && (value.activity === null || (record(value.activity) && fields(value.activity, ['label', 'indicator']) && text(value.activity.label, 100) && text(value.activity.indicator)))
    && questionView(value.question) && (value.messageHold === null || HOLDS.includes(value.messageHold as string))
    && (value.teamHold === null || TEAM_HOLDS.includes(value.teamHold as string))
    && (value.limitWait === undefined || (value.limitWait === true && value.teamHold === 'team_waiting_draft'))
    && !(value.pane.idle && (value.pane.dialog || value.pane.draft))
    && !(value.question && value.messageHold === null)
    // A dialog is named only as the pane draws one and holds a message, and never beside a question (#5479).
    && (value.dialog === null || DIALOGS.includes(value.dialog as string))
    && !(value.dialog !== null && (!value.pane.dialog || value.messageHold === null || value.question))
    // Drawn before any conversation only beside a dialog of that set, so no question sits beside it: the core closes or
    // deletes an unused chat on this flag alone (#5640).
    && (value.beforeConversation === undefined
      || (value.beforeConversation === true && BEFORE_CONVERSATION.has(value.dialog as PersonDialog)))
    // A refusal of the conversation only beside a dialog of that set: a restart into another home stops an engine that
    // waits on the person on this flag alone (#5900).
    && (value.refusesConversation === undefined
      || (value.refusesConversation === true && REFUSES_CONVERSATION.has(value.dialog as PersonDialog)))
    && queuedReading(value.queued)
    && (value.chose === undefined || value.chose === null || RUNTIME_EFFORTS.has(value.chose as string))
    && (value.waiting === undefined || value.waiting === true)
    && (value.background === undefined || (Number.isInteger(value.background) && (value.background as number) > 0 && (value.background as number) < 1000))
    && (value.commandRunning === undefined || value.commandRunning === true)
    // A Stop presses a key on this alone: sub-agents only beside a turn that is over.
    && (value.turn === undefined || (record(value.turn) && fields(value.turn, ['drawn', 'gone', 'again', 'asks', 'list', 'agents', 'empty'])
      && (typeof value.turn.drawn === 'boolean' || value.turn.drawn === null || (value.turn.drawn === undefined && value.turn.gone === true))
      && (value.turn.gone === undefined || (value.turn.gone === true && typeof value.turn.drawn !== 'boolean')) && (value.turn.again === undefined || (value.turn.again === true && value.turn.drawn === true))
      && (value.turn.asks === undefined || (value.turn.asks === true && value.turn.drawn === true))
      && (value.turn.list === undefined || value.turn.list === true)
      && (value.turn.agents === undefined || (value.turn.agents === true && value.turn.drawn === false))
      && (value.turn.empty === undefined || (value.turn.empty === true && value.turn.drawn === false))))
    // The queued question's opened view waits on no one: never a stopping question beside it (#5520).
    && !(value.question && (value.queued as QueuedReading | undefined)?.view)
}
