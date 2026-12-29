import { stripVTControlCharacters } from 'node:util'
import type { AgentEngine } from '../types.js'
import type { ComposerState, MessageHold, PaneInspection, PaneModal, PaneView, PersonDialog, ScreenReading } from '../facets/screen.js'
import { claudeWindowsComposer, inspectPane, lastDrawn, mutedAt, pastLabels, promptRows } from './pane.js'
import { isApprovalDialog, parseQuestionPane } from './questionPane.js'
const HOLDS: Record<NonNullable<PaneModal>, MessageHold> = {
  rewind: 'rewind_picker_open', transcript: 'transcript_open', search: 'search_open', trust: 'trust_open',
  update: 'update_prompt_open', model: 'model_prompt_open', sign_in: 'sign_in_open', account: 'account_open', permission: 'permission_open', menu: 'menu_open',
  bypass: 'bypass_open', api_key: 'api_key_open', org_settings: 'org_settings_open', held_message: 'held_message_open',
  mcp_input: 'mcp_input_open', resume: 'resume_open', credits: 'credits_open', auto_mode: 'auto_mode_open', renderer: 'renderer_open',
  scrolled: 'scrolled_open', draft: 'draft_open',
  // Codex's own screens that wait on the person (#5623).
  daemon: 'daemon_open', sandbox: 'sandbox_open', verify: 'verify_open',
  // Codex's safety stops (#5653).
  safety: 'safety_open',
  // Codex's refusals of the conversation it was asked to open (#5900).
  open_elsewhere: 'open_elsewhere_open', other_account: 'other_account_open',
}
/** The takeovers that wait on the person, named on the reading so a client can say Needs you (#5479). Rewind, a
 *  transcript and a search are the person's own doing, and a dialog no reader knows is not named. */
const PERSON_DIALOGS: ReadonlySet<string> = new Set<PersonDialog>(['account', 'trust', 'sign_in', 'update', 'model',
  'bypass', 'api_key', 'org_settings', 'held_message', 'mcp_input', 'resume', 'credits', 'auto_mode', 'renderer', 'scrolled', 'draft',
  // Codex's own screens that wait on the person (#5623).
  'daemon', 'sandbox', 'verify',
  // Codex's safety stops (#5653).
  'safety',
  // Codex's refusals of the conversation it was asked to open (#5900).
  'open_elsewhere', 'other_account'])
/** The dialogs an engine draws before it takes a first prompt, so a chat held at one has no conversation to keep
 *  (#5640). Each is seen at a launch:
 *  - `trust`: the folder's, a `.mcp.json`'s and external imports' captures, each at a fresh folder's launch, and
 *    Codex's trust at its launch;
 *  - `bypass`: `bypass-warning-2.1.351-*`, `--dangerously-skip-permissions` in a home that never accepted it;
 *  - `api_key`: `apikey-approve-2.1.351-*`, at the launch;
 *  - `org_settings`: Claude Code's 2.1.339 CHANGELOG, "the question about your organization's managed settings at
 *    startup";
 *  - `renderer`: `fullscreen-offer-2.1.351-*`, a home's first start past its launch dialogs. */
export const BEFORE_CONVERSATION: ReadonlySet<PersonDialog> = new Set(['trust', 'bypass', 'api_key', 'org_settings', 'renderer'])
/** The dialogs by which an engine refuses to open the conversation it was started on, and waits (#5900): Codex 0.175's
 *  "This conversation is open in another app" (`open_elsewhere`), which another process writing it draws, and "This thread
 *  was created with a different ChatGPT account" (`other_account`). No work runs at either. */
export const REFUSES_CONVERSATION: ReadonlySet<PersonDialog> = new Set(['open_elsewhere', 'other_account'])
/** The one test for a takeover that waits on the person: named on the reading, and, for Claude Code, never read as a
 *  question too, its rows the person's (#5479's account dialog; the fullscreen offer read its bullet as one, #5622). */
export function personDialogOf(modal: PaneModal): PersonDialog | null {
  return modal && PERSON_DIALOGS.has(modal) ? modal as PersonDialog : null
}
/** What a TUI at work shows under its spinner or in its footer. */
const ESC_TO_INTERRUPT = /esc(?:ape)? to (?:interrupt|cancel|stop)/i
/** Claude Code's own wait for a usage limit's reset (2.1.353): `Continuing automatically at 6pm · esc to cancel`. No turn runs,
 *  its agent rests at its limit, so that `esc to cancel` is no work (#5661). */
// A narrow pane can break that line anywhere, `esc to cancel` itself too: so any space between its words (#5661).
const LIMIT_WAIT = /continuing\s+automatically\s+at\b[^·]{0,40}·\s*esc\s+to\s+cancel/i
const LIMIT_WAITS = new RegExp(LIMIT_WAIT.source, 'gi')
/** Whether [rows] say `esc to interrupt` as an agent draws it at work. Codex's, in a capture with its styles, only where
 *  the words are drawn muted, as Codex draws its status: an answer saying the same is drawn plain, and read as work it kept
 *  an idle Codex busy (#6069). Claude Code's colours come from the person's theme, so its words alone count, as with no
 *  styles. */
function atWork(engine: AgentEngine, rows: readonly string[]): boolean {
  const text = rows.map((row) => stripVTControlCharacters(row)).join('\n').replace(LIMIT_WAITS, (wait) => wait.replace(/[^\n]/g, ' '))
  const styled = engine === 'codex' && rows.some((row) => /\u001b\[[0-9;:]*m/.test(row))
  for (const match of text.matchAll(new RegExp(ESC_TO_INTERRUPT.source, 'gi'))) {
    const end = match.index + match[0].length - 1, before = text.lastIndexOf('\n', end)
    if (!styled || mutedAt(rows[text.slice(0, end).split('\n').length - 1], end - before - 1)) return true
  }
  return false
}
/** The words for work that goes on while no turn runs: Claude Code's background tasks and agents and its `/goal active`,
 *  Codex's `Pursuing goal` (0.160) and older `goal active`. */
const WORK_GOES_ON = /\bgoal\s+active\b|\bpursuing goal\b|\b[1-9]\d*\s+background\s+(?:tasks?|agents?)\b/i
/** The count of an engine whose own reader says what it is (`tasks` below, #6397). */
const TASKS_COUNT = /\b\d+\s+background\s+tasks?\b/gi
/** A row the agent itself starts at the screen's edge: an answer's or a tool's bullet, its spinner, or the line a turn
 *  ends with. A person's line is not one: a `/model` typed while a background agent runs (Harness types it for a model
 *  change) leaves the wait going on above it. Nor is an indented row (a list in an answer, a notice drawn at the right). */
const SAID = /^[⏺●•✢✳✶✻✽·*]/u
const SPINNER = /^[✢✳✶✻✽·*]/u
/**
 * Whether the agent shows work that goes on while no turn runs, read where it draws its own state now (#6045): everything
 * under the last row it said above its prompt, and that row too when it is a wait line (Claude Code's `✻ Waiting for 1
 * background agent to finish`). Words said above that no longer count: a wait line left above a later answer kept a
 * finished agent busy, and its account switch waited out its 30 minutes. Read from that row, not from the prompt: a row
 * selected in Claude Code's agent list under the prompt has its `❯` at the edge too, and read from there, a count in the
 * footer between them was missed. Where the screen can't be told, the words count anywhere in its last rows, as before: a
 * wrong idle could close or move someone's work. It can't be told with no prompt found, or with no row of the agent's
 * above it and more than one row drawn as a prompt, as one of them may be a list's. A draft in the composer, a dialog in
 * its place, or an answer's own rows under its first can still read busy: that errs the safe way.
 */
function workGoesOn(engine: AgentEngine, rows: string[], tasksOver: boolean): boolean {
  const text = (from: number) => {
    const words = stripVTControlCharacters(rows.slice(from).join('\n'))
    return tasksOver ? words.replace(TASKS_COUNT, '') : words
  }
  const prompts = promptRows(rows, engine), prompt = prompts.at(-1) ?? -1
  const said = rows.findLastIndex((row, index) => index < prompt && SAID.test(stripVTControlCharacters(row)))
  if (prompt < 0 || (said < 0 && prompts.length > 1)) return WORK_GOES_ON.test(text(0))
  return WORK_GOES_ON.test(text(said < 0 ? prompt : SPINNER.test(stripVTControlCharacters(rows[said])) ? said : said + 1))
}
export function assembleScreen(engine: AgentEngine, capture: string, pane: PaneInspection, question: PaneView,
  modal: PaneModal = null, composer?: ComposerState, activity: ScreenReading['activity'] = null, stoppedGoal = false,
  typesWhileBusy = false, tasks?: 'over' | 'work'): ScreenReading {
  const messageHold = question ? question.kind === 'question' && isApprovalDialog(question) ? 'permission_open' : 'question_open'
    : modal ? HOLDS[modal] : composer === undefined || composer === 'ready' ? null : composer === 'popup' ? 'popup_open' : 'prompt_hidden'
  const rows = lastDrawn(capture.split('\n'), 16)
  // An engine whose submission policy says it takes typing while its turn runs (Claude Code, Codex; agy by its box,
  // lib/legacyScreen.ts) is typed into at work, as a person types (#4836): a delivery waited for the turn's end, or the
  // hook's next tool call, up to the mailbox's 30 s retry. Its dialog, draft and missing composer still hold one. Its
  // `esc to interrupt` over an empty prompt, which the team hold no longer reads, is read as work here: the close and
  // purge checks read `busy`, and a spinner the engine's reader does not know (pushed up by a long todo list, say) left a
  // working pane idle to them. A dialog's `Esc to cancel` stays the person's to answer.
  const busy = !!activity || tasks === 'work' || workGoesOn(engine, rows, tasks === 'over')
    || (typesWhileBusy && pane.idle && !question && atWork(engine, rows))
  const dialog = question ? null : personDialogOf(modal)
  const hold = teamHold(engine, capture, pane, question, typesWhileBusy)
  return { pane, question, messageHold, teamHold: hold, activity, busy, stoppedGoal, dialog,
    ...hold === 'team_waiting_draft' && LIMIT_WAIT.test(tailOf(capture.split('\n').map(stripVTControlCharacters))) ? { limitWait: true as const } : {},
    ...dialog && BEFORE_CONVERSATION.has(dialog) ? { beforeConversation: true } : {},
    ...dialog && REFUSES_CONVERSATION.has(dialog) ? { refusesConversation: true } : {} }
}
/** The rows drawn last, not the pane's last: in a tall window they are blank, and Claude Code's limit wait was missed (#6069). */
const tailOf = (lines: string[]): string => lastDrawn(lines, 15).join('\n')
export function teamHold(engine: AgentEngine, capture: string, pane: PaneInspection, question: PaneView, allowBusy = false): string | null {
  if (!capture) return 'team_waiting_unavailable'
  if (pane.dialog || question) return 'team_waiting_user'
  if (pane.draft) return 'team_waiting_draft'
  // Past a dialog and a draft, a pane not idle shows no prompt to type into.
  if (!pane.idle) return 'team_waiting_idle'
  const lines = capture.split('\n').map(stripVTControlCharacters)
  const tail = tailOf(lines)
  if (!allowBusy && ESC_TO_INTERRUPT.test(tail)) return 'team_waiting_idle'
  // Claude Code's wait for a limit's reset holds a teammate's message, though its engine takes typing at work: typed there,
  // the message would end that wait and run on the limited account. A hold of its own, as no turn runs: read as
  // `team_waiting_idle`, the close's inspection called the agent `unknown`, and a real run's account switch at the limit
  // was refused `busy` (#5661).
  if (LIMIT_WAIT.test(tail)) return 'team_waiting_limit'
  // These composers permit an empty first line followed by a multiline human draft.
  // The general profile inspector only needs the first line; team delivery needs every line.
  if (['claude', 'codex', 'cursor', 'hermes'].includes(engine)) {
    const index = Math.max(lines.findLastIndex(line => /^\s*[›❯→]/u.test(line)), engine === 'claude' ? claudeWindowsComposer(lines) : -1)
    if (index < 0) return 'team_waiting_idle'
    const labelled = engine === 'claude' ? pastLabels(lines, index) : null
    if (labelled) return labelled.slice(1).some(line => line.trim()) ? 'team_waiting_draft' : null
    // Codex shows its styled placeholder only when the whole composer is empty.
    // Its configurable model/cwd/task footer below that placeholder is not draft
    // text. The profile inspector has already proved this visible prompt text is
    // a placeholder; a bare first line still needs the multiline-draft check.
    if (engine === 'codex' && lines[index].replace(/^\s*[›❯→]\s*/u, '').trim()) return null
    for (const line of lines.slice(index + 1)) {
      if (/[─━―]{8,}/u.test(line)) break
      const text = line.trim()
      if (!text || /^(?:\? for shortcuts|\d+% context|context:|ctrl\+|shift\+|tab to|plan mode|accept edits|bypass permissions)/i.test(text)) continue
      if (allowBusy && /^esc(?:ape)? to (?:interrupt|cancel|stop)\b/i.test(text)) continue
      return 'team_waiting_draft'
    }
  }
  return null
}
/** A pane with no capture, as the core reads it for a session whose screen it reads in its own process. */
export function uncapturedScreen(): ScreenReading {
  return { pane: { idle: false, plan: false, dialog: false, draft: false }, question: null, messageHold: null,
    teamHold: 'team_waiting_unavailable', activity: null, busy: false, stoppedGoal: false, dialog: null }
}
/**
 * The terminal's screen: a shell no engine draws, read with the kit alone. It is the reading the other engines'
 * readers give a terminal (lib/legacyScreen.ts: the kit's pane and dialog readers, no engine's own), kept apart
 * from them so that a terminal tile neither loads their code nor goes unread when it cannot load
 * (engines/inProcess.ts). engines/otherScreens.golden.spec.ts holds the two to the same reading.
 */
export function terminalScreen(capture: string | null): ScreenReading {
  return capture === null ? uncapturedScreen() : assembleScreen('terminal', capture, inspectPane('terminal', capture), parseQuestionPane(capture))
}
