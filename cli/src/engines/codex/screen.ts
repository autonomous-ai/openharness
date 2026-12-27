import { stoppedGoal } from './stoppedGoal.js'
import { activity, backgroundCommands, commandRunning, messagesWaiting } from './activity.js'
import type { EngineScreen, FoundDialog, PaneTakeover, PaneView, ScreenReading } from '../facets/screen.js'
import { inspectPane, paneModal as readModal, stripAnsi } from '../kit/pane.js'
import { CODEX_ALWAYS, heldCard, locateQuestionPane, readWhole } from '../kit/questionPane.js'
import { assembleScreen, personDialogOf } from '../kit/screen.js'
import { maskPaneView, questionCounter, shownWords } from '../../lib/paneQuestionMask.js'
import { composerState } from './composer.js'
import { isQueuedView, readQueued, withCodexLabels } from './asyncQuestions.js'
import { policy } from './submissionPolicy.js'

// Codex shows a call's questions one a screen, so two that mask alike cannot be told apart by comparing them: each
// gains its place from the `Question 1/2` line Codex paints over it (lib/paneQuestionMask.ts). Its id rests on that place
// too (#6153).
// The view a queued question opens (#5520) ends in the same `enter submit` footer, but it waits on no one: the turn goes
// on under it, and it is read as the queued question it is.
// Codex's usage upsell ends in a footer the kit reads as a question's, but its rows buy credits or upgrade, never a
// dial's to pick: it is no question, and a message is still held under it (#5653).
export function questionPane(capture: string, cols?: number): PaneView {
  const found = locateQuestionPane(capture, 'codex')
  if (!found || isQueuedView(capture) || composerState(capture.split('\n').slice(found.at + 1).join('\n')) !== 'absent') return null
  if (isUpsell(paneLines(capture))) return null
  const masked = ({ view: read, spaced, at }: FoundDialog): { shown: PaneView; hidden: boolean } => {
    const view = withCodexLabels(read)
    if (view?.kind === 'question' && view.enterSubmits && NOTE_OPEN.test(paneLines(capture)[at])) view.partial = true
    const shown = maskPaneView(view, capture, questionCounter(capture, view), spaced, cols)
    return { shown, hidden: view?.kind === 'question' && shown?.kind === 'question' && shownWords(view) !== shownWords(shown) }
  }
  const own = masked(found), view = own.shown
  // A card whole as it is drawn stays so; any other is read on one row, where its rows settle every break, and masked as one (#6253).
  const { shown: once, hidden } = found.once && view?.kind === 'question' && !readWhole(view) ? masked(found.once) : own
  // Held last: how its words are read and masked is the same with a link and without.
  // A permission says how it is drawn, to be known again at another width (#6255).
  const held = (card: PaneView): PaneView => {
    if (card?.kind !== 'question') return card
    const drawn = found.drawn === undefined || !cols ? card : { ...card, drawn: { width: cols, rows: hidden ? null : found.drawn } }
    return found.linked === undefined ? drawn : heldCard(drawn, found.linked)
  }
  if (once === view || once?.kind !== 'question' || !once.whole || !once.command?.includes('\n')) return held(once)
  return held({ ...once, rows: once.rows.map((row) => row.label.startsWith(CODEX_ALWAYS) ? { ...row, onComputer: true } : row) })
}
/** The footer of a form with a note open under its choices: the note takes every key, a number too, so it is a question that
 *  is open and takes none from afar, as one cut at its top, till the note is closed (#6262). */
const NOTE_OPEN = /\bto clear notes\b/

export function inspectRuntimePane(capture: string) {
  const pane = inspectPane('codex', capture, takeover, /\bplan mode\b/i)
  return pane.idle && startingUp(paneLines(capture)) ? { ...pane, idle: false } : pane
}
export const paneModal = (capture: string) => readModal('codex', capture, takeover)
// What a Stop reads of the commands left running (#6069).
function background(capture: string): Pick<ScreenReading, 'background' | 'commandRunning'> {
  const count = backgroundCommands(capture)
  return { ...(count > 0 && { background: count }), ...(commandRunning(capture) && { commandRunning: true as const }) }
}
export const screen: EngineScreen = {
  inspect(capture, cols) {
    const pane = inspectRuntimePane(capture)
    const queued = readQueued(capture)
    const modal = paneModal(capture)
    // A screen that waits on the person is never a question to offer a dial, a window or the phone: the nudge's
    // `Switch to …` / `Keep current model` and the daemon mismatch's `Run without daemon` … `Cancel` are the person's
    // rows, which a Reply or an Allow would pick, and user verification's `Verify and approve` starts a Touch ID check
    // only the computer can give (#5623). The safety recourse's rows are the server's own words, a `Yes, …` among
    // them, each forking the chat (#5653).
    return {
      ...assembleScreen('codex', capture, pane, personDialogOf(modal) ? null : questionPane(capture, cols), modal,
        composerState(capture), activity(capture), stoppedGoal(capture, pane), policy.typesWhileBusy),
      ...(queued && { queued }),
      ...(messagesWaiting(capture) && { waiting: true as const }),
      ...background(capture),
    }
  },
}

function takeover(capture: string, currentUi: string): PaneTakeover | null {
  const lines = paneLines(capture)
  const bottom = lines.filter(line => line.trim()).slice(-3)
  if (CODEX_TRANSCRIPT_BROWSING.test(currentUi)) return 'rewind'
  if (CODEX_PAGER_HEADER.test(lines.find((line) => line.trim()) ?? '')) return 'transcript'
  if (bottom.some((line) => CODEX_SEARCH_FOOTER.test(line))) return 'search'
  // An approval or a question, by its own footer: the command or question over it is the agent's, and an `echo` of a
  // waiting screen's lines read as that screen, its rows dropped (#5623). Of the screens below only user verification
  // draws that footer, and it is read by its rows.
  const asked = bottom.some((line) => CODEX_ASKED_FOOTER.test(line))
  const kind = waitingScreen(belowComposer(lines), asked)
  // A live composer under them is a draft quoting them, its further rows two columns in under its `›`.
  return kind && composerState(capture) === 'absent' ? kind : null
}

/** A capture's lines, plain. */
const paneLines = (capture: string) => stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n')
/** Codex 0.175's startup draft while its server resumes or forks a conversation (tui/src/startup_draft.rs): its header,
 *  `Resuming session…` or `Forking session…`, and its composer, which takes a draft already. Neither the conversation
 *  nor its refusal is drawn yet, so it is not idle: a switch that read it so called the agent landed a second before
 *  Codex refused the conversation there (a real run, 2026-12-22, #5900). Only as the whole screen, on the alternate
 *  screen Codex draws: its header the first row drawn and its composer right under the loading line, as a reply may end in
 *  those words or in the screen itself, quoted, and an agent read as starting holds every message and is refused as busy
 *  (#5982's review). */
function startingUp(lines: string[]): boolean {
  const drawn = lines.filter(line => line.trim())
  return STARTUP_HEADER.test(drawn[0] ?? '') && STARTUP_LOADING.test(drawn[2] ?? '')
    && drawn.findLastIndex(line => /^\s*›/.test(line)) === 3
}
const STARTUP_HEADER = /^\s*>_ OpenAI Codex\b/
const STARTUP_LOADING = /^\s*(?:Resuming|Forking) session…\s*$/
/** The lines below the last composer row, none blank: Codex draws each screen that waits in its composer's place, or
 *  under the composer it draws while it starts (0.178.0's update prompt, sign-in and daemon mismatch), so a screen's
 *  words above it are the conversation's. Its blank rows dropped once: a pane under a short screen is mostly blank
 *  rows, each tried against every line of every screen otherwise (screen.inspect of a 100x30 draft 61 → 38 µs, of
 *  the update prompt 256 → 110 µs). */
function belowComposer(lines: string[]): string[] {
  const composer = lines.findLastIndex(line => /^\s*›/.test(line) && !/^\s*›\s*\d+\.\s/.test(line))
  return lines.slice(composer + 1).filter(line => line.trim())
}
/** Whether these lines hold any two of a screen's own lines. */
const holdsTwo = (lines: string[], own: RegExp[]) => own.filter(line => lines.some(text => line.test(text))).length >= 2
/** Whether these lines (none blank) hold any two of a screen's own lines, one of them among the last four. */
const hasTwo = (below: string[], own: RegExp[]) => holdsTwo(below, own)
  && own.some(line => below.slice(-4).some(text => line.test(text)))

/** Whether the view at the bottom is the usage upsell, by two of its lines in its own three blocks between blank rows
 *  (its title and description, its rows, its footer): a narrow pane wraps them and the server may send more rows, so
 *  its own lines need not be among the last four, while a plan or reply quoting it is above them. An approval's or a
 *  question's footer is never the upsell's, whatever its question quotes. Each footer is read whole, its last block
 *  joined: a pane under 53 columns wraps the upsell's after `to` or `continue`, and one under 43 an approval's after
 *  `esc to`, the start of the two alike, so a command quoting one line of the upsell hid an approval (#5653). */
function isUpsell(lines: string[]): boolean {
  // Counted from the bottom, each block by its last line: the fourth's is the line over the view.
  let blocks = 0
  const top = lines.findLastIndex((line, at) => line.trim() !== '' && !lines[at + 1]?.trim() && ++blocks > 3)
  const view = lines.slice(top + 1).filter(line => line.trim())
  const end = lines.findLastIndex(line => line.trim())
  const footer = lines.slice(lines.findLastIndex((line, at) => at < end && !line.trim()) + 1, end + 1)
    .map(line => line.trim()).join(' ')
  return !CODEX_ASKED_FOOTER.test(footer) && holdsTwo([...view, footer], UPSELL_LINES)
}

/** Which screen that waits on the person these lines (none blank) are, each by any two of its own lines: a pane under
 *  70 columns wraps a title, a short one cuts it off, and one line alone may be a line of the conversation (#5623).
 *  The safety recourse's title counts only whole, so one cut off in a pane under 37 columns and 9 rows is no line of
 *  its own (#5653).
 *  One of them is among the last four lines, its rows or footer: with no live composer the last `›` row is the
 *  person's message in the history, so the agent's reply under it, quoting a screen, comes before the view Codex
 *  draws at the bottom. */
function waitingScreen(below: string[], asked: boolean): PaneTakeover | null {
  const anyTwo = (own: RegExp[]) => hasTwo(below, own)
  // Two rows that two other views share one each (an MCP approval's `Cancel this request`, the usage-reset popup's
  // `Try again`), or that a message or reply over a view may hold loose, name a screen only as its own list: the
  // first directly over the second, and under them no more than the footer, which wraps at 40 columns.
  const rows = ([first, second]: RegExp[]) => below.some((text, at) =>
    at >= below.length - 4 && first.test(text) && second.test(below[at + 1] ?? ''))
  if (rows(USER_VERIFICATION_ROWS)) return 'verify'
  if (asked) return null
  if (anyTwo(USER_VERIFICATION_WAITING)) return 'verify'
  if (anyTwo(TRUST_LINES)) return 'trust'
  if (anyTwo(UPDATE_LINES)) return 'update'
  if (anyTwo(MIGRATION_LINES) || anyTwo(REQUIRED_MIGRATION_LINES) || anyTwo(RATE_LIMIT_NUDGE_LINES)) return 'model'
  if (anyTwo(ACCOUNT_CHECK_LINES)) return 'other_account'
  if (anyTwo(SIGN_IN_LINES)) return 'sign_in'
  if (anyTwo(EXTERNAL_WRITER_LINES)) return 'open_elsewhere'
  if (anyTwo(DAEMON_LINES) || rows(RECONNECT_ROWS)) return 'daemon'
  if (anyTwo(SANDBOX_LINES) || anyTwo(SANDBOX_FALLBACK_LINES)) return 'sandbox'
  const recourse = below.some((_, at) => recourseTitleEnd(below, at) > 0)
    ? [SAFETY_RECOURSE_START, ...SAFETY_RECOURSE_ROWS] : SAFETY_RECOURSE_ROWS
  if (anyTwo(recourse) || recourseShape(below)) return 'safety'
  if (anyTwo(MISALIGNMENT_STOPPED_LINES) || anyTwo(MISALIGNMENT_PAUSED_LINES)) return 'safety'
  if (rows(MISALIGNMENT_ROWS)) return 'safety'
  return null
}
/** Where the recourse's title ends when it starts at this line: this line and the lines under it, joined, are the
 *  whole title, as a sentence starting so may wrap after any word of it (#5653); -1 when they are not. */
function recourseTitleEnd(below: string[], at: number): number {
  if (!SAFETY_RECOURSE_START.test(below[at] ?? '')) return -1
  let joined = ''
  for (let end = at; end < below.length && joined.length < SAFETY_RECOURSE_TITLE.length; end++) {
    joined = joined ? `${joined} ${below[end].trim()}` : below[end].trim()
    if (joined === SAFETY_RECOURSE_TITLE) return end + 1
  }
  return -1
}
/** The safety recourse by its shape, as feedback off leaves it with only its title of its own: the title whole, then
 *  only numbered rows and their wraps, then its footer, the last line. A reply quoting the title over another picker
 *  has that picker's header between. */
function recourseShape(below: string[]): boolean {
  if (!PICKER_FOOTER.test(below.at(-1) ?? '')) return false
  const first = recourseTitleEnd(below, below.findLastIndex(line => SAFETY_RECOURSE_START.test(line)))
  return first > 0 && NUMBERED_ROW.test(below[first] ?? '')
    && below.slice(first, -1).every(line => NUMBERED_ROW.test(line) || ROW_WRAP.test(line))
}
/** The header of Codex's pager over the whole pane, its top row: its transcript (ctrl+t) when it is not
 *  on the composer's screen (pager_overlay/transcript.rs). Closed with q or ctrl+t; Esc browses prompts. */
const CODEX_PAGER_HEADER = /^\/ T R A N S C R I P T(?: \/)*\s*$/

/** Codex's search footers: through its prompt history (`reverse-i-search: … enter accept · esc cancel`,
 *  chat_composer/history_search.rs) and through its transcript (`Find: …`, transcript_view/search.rs). */
const CODEX_SEARCH_FOOTER = /^\s*(?:reverse-i-search:|Find: )/

/** An approval's footer (bottom_pane/approval_overlay.rs) and a question's, request_user_input's and an MCP server's
 *  (`enter to submit answer`, `enter to submit | esc to cancel`), at rust-v0.178.0. */
const CODEX_ASKED_FOOTER = /^\s*Press enter to confirm or esc to cancel\b|\benter to submit\b/

/** A row of a Codex list, whole: its `›` (`>` in onboarding) and number, or neither when it is disabled, then its
 *  label, and its description two spaces or more after it. */
const row = (label: string) => new RegExp(`^\\s*(?:[›>]\\s*)?(?:\\d+\\.\\s*)?${label}(?:\\s{2,}\\S.*)?\\s*$`)
/** A row whose label a narrow pane wraps, by its start. */
const rowStart = (label: string) => new RegExp(`^\\s*(?:[›>]\\s*)?(?:\\d+\\.\\s*)?${label}`)

/** Codex's trust question, as 0.160 words it (onboarding/trust_directory.rs) and as 0.147 did, and 0.165's screen for a
 *  folder its config names untrusted ("Open restricted"), which waited for a person as unseen as the question did (task
 *  #3009): the question and its first row. */
const TRUST_LINES = [
  new RegExp(['Trust this folder\\? Codex can read, edit, and run files here',
    'Do you trust the contents of this directory\\?',
    'Config, hooks, and exec policies from untrusted folders'].join('|')),
  /^\s*[›>]?\s*1\. (?:Trust and continue|Yes, continue|Open restricted|Open existing task)\s*$/,
]
/** The update prompt (update_prompt.rs, rust-v0.178.0): `Update available · <from> → <to>`, its release notes, the row
 *  that runs the update, its last row and its footer. */
const UPDATE_LINES = [
  /^\s*Update available\b/,
  /^\s*Release notes:/,
  rowStart('Update now \\(runs '),
  row('Skip until next version'),
  /^\s*enter continue · esc skip\s*$/,
]
/** The model migration's footer: `⌃c` on a Mac, `^c` on Linux, `ctrl+c` on Windows (key_hint.rs), and `confirm` with
 *  rows, `continue` when the switch is required (model_migration.rs, rust-v0.178.0). */
const MIGRATION_FOOTER = /^\s*enter\/esc (?:confirm|continue) · (?:⌃|\^|ctrl ?\+ ?)c quit\s*$/
/** The migration a newer model offers (model_migration.rs): its heading and body when the server sends no markdown of
 *  its own, its two rows and its footer. */
const MIGRATION_LINES = [
  /^\s*Codex just got an upgrade\. Introducing\b/,
  /^\s*We recommend switching from \S+ to \S+\.\s*$/,
  /^\s*You can continue using \S+ if you prefer\.\s*$/,
  row('Try new model'),
  row('Use existing model'),
  MIGRATION_FOOTER,
]
/** The switch a retired model requires (app/startup_prompts.rs, drawn by model_migration.rs with no rows):
 *  `GPT-5.4 is no longer available`, `Codex now uses GPT-6 Sol in place of GPT-5.4. Switch to …`, and its footer. */
const REQUIRED_MIGRATION_LINES = [
  /^\s*\S.* is no longer (?:available|offered in Codex)\s*$/,
  /^\s*Codex now uses \S.* in place of\b/,
  MIGRATION_FOOTER,
]
/** The nudge near a rate limit, after a turn (chatwidget/rate_limits.rs, rust-v0.178.0): its title, its question, its
 *  two rows that keep the model, and a description a pane under 80 columns drops. `Switch to …` alone is any
 *  reply's. */
const RATE_LIMIT_NUDGE_LINES = [
  /^\s*Approaching rate limits\s*$/,
  /^\s*Switch to \S+ for lower credit usage\?\s*$/,
  row('Keep current model'),
  rowStart('Keep current model \\(never show again\\)'),
  /\bHide future rate limit reminders\b/,
]
/** Codex's usage upsell (chatwidget/backend_banners.rs, drawn as a picker by bottom_pane/actionable_banner.rs, its
 *  footer's words from bottom_pane/popup_consts.rs, rust-v0.178.0): its Luna Reserve form's last row and its footer,
 *  read whole as a pane under 53 columns wraps it (isUpsell), and its usage-limit form's title and the start
 *  of its description; the server writes its other rows. They buy credits, upgrade or reset usage, a purchase no dial
 *  makes for a computer no one watches, and the usage-limit stop the upsell comes with rings as a quota stop. */
const UPSELL_LINES = [
  row('Continue with Luna Reserve'),
  /^\s*Press \S+ to confirm or \S+ to continue working\s*$/,
  /^\s*Usage limit reached\s*$/,
  /^\s*Your included usage is exhausted\./,
]
/** Sign-in (onboarding/auth.rs, rust-v0.178.0): its heading, `Choose how you want to use Codex.` while the Bedrock,
 *  Google Cloud and gateway wizards are on (0.178.0's default), else the paid-plan one; its rows and their
 *  descriptions. */
const SIGN_IN_LINES = [
  /^\s*Choose how you want to use Codex\.\s*$/,
  /^\s*Sign in with ChatGPT to use Codex as part of your paid plan\b/,
  row('Sign in with ChatGPT'),
  row('Sign in with Device Code'),
  row('Sign in another way'),
  /^\s*Usage included with Plus, Pro\b/,
  /^\s*Sign in from another device with a one-time code\s*$/,
  /^\s*Use an API key or another provider\s*$/,
]
/** A resume another ChatGPT account's conversation refused, with `cli_resume_account_check` on (off by default at
 *  rust-v0.175.0): app-server's request_processors/thread_resume_account.rs, by its start and its end, as a pane wraps its
 *  two sentences anywhere between. Read as sign-in, which is what it asks: the original account's (#5900). */
const ACCOUNT_CHECK_LINES = [
  /\bThis thread was created with a different\b/,
  /\bto resume it\.\s*$/,
]
/** The conversation another process writes, in the composer's place (chatwidget/read_only.rs at rust-v0.175.0): its title
 *  and `r to retry`, which a pane under 60 columns keeps on one line, its message and its footer. Codex holds it there until R:
 *  a switch reads it as a resume to make, and goes back, never pressing R (#5900). */
const EXTERNAL_WRITER_LINES = [
  /^\s*(?:🔒\s*)?This conversation is open in another app\b/,
  /^\s*Close it there and press R to continue here\.\s*$/,
  /^\s*r retry\s+f fork\b/,
]
/** User verification, a plugin's request (bottom_pane/user_verification.rs, rust-v0.178.0), its title and body the
 *  plugin's: its two rows, numbered, their keys as the keymap names them; and once Verify starts the computer's Touch
 *  ID check, the view that waits on it, with no rows. */
const USER_VERIFICATION_ROWS = [
  /^\s*(?:›\s*)?1\.\s*Verify and approve(?: \(\S+\))?\s*$/,
  /^\s*(?:›\s*)?2\.\s*Cancel this request(?: \(\S+\))?\s*$/,
]
const USER_VERIFICATION_WAITING = [/^\s*Waiting for verification…\s*$/, /^\s*Press \S+ to cancel this request\s*$/]
/** The background server's mismatch (daemon_recovery.rs, rust-v0.178.0), which draws no footer: its two titles, its
 *  body, and its rows, the restart row unnumbered and `(disabled)` when Codex does not manage the server or a restart
 *  cannot mend it. */
const DAEMON_LINES = [
  /^\s*(?:Background server has incompatible feature settings|Cannot use the background server)\s*$/,
  /^\s*These settings persist and can disable functionality\b/,
  /^\s*Restart will use these shared feature settings:\s*$/,
  row('Run without daemon this time'),
  row('Restart with these settings(?: \\((?:recommended|disabled)\\))?'),
]
/** The failed reconnect to the background server, mid-session (chatwidget/reconnect.rs, rust-v0.178.0), by its two
 *  rows, numbered and with no description, as a pane that cuts its title and subtitle still draws them. `Try again`
 *  alone is the usage-reset popup's too (chatwidget/usage.rs), `Exit` with a description is the quit confirm's
 *  (app/input.rs). */
const RECONNECT_ROWS = [/^\s*(?:›\s*)?1\.\s*Try again\s*$/, /^\s*(?:›\s*)?2\.\s*Exit\s*$/]
/** Codex's page on its Windows sandbox, which both sandbox prompts link: alone on its line, or after `Learn more`. */
const SANDBOX_LINK = /^\s*(?:Learn more )?<https:\/\/developers\.openai\.com\/codex\/windows>\s*$/
/** The Windows sandbox's setup (chatwidget/windows_sandbox_prompts.rs, rust-v0.178.0): its title, or its organization's
 *  when the default sandbox is required, its link and its two setup rows, one dropped by a policy. */
const SANDBOX_LINES = [
  /^\s*Set up the Codex agent sandbox to protect your files\b/,
  /^\s*Your organization requires the default Codex agent sandbox to continue\./,
  SANDBOX_LINK,
  rowStart('Set up default sandbox\\b'),
  rowStart('Use non-admin sandbox\\b'),
]
/** The same file's prompt once the admin setup failed. */
const SANDBOX_FALLBACK_LINES = [
  /^\s*Couldn't set up your sandbox with Administrator\b/,
  /^\s*You can still use Codex in a non-admin sandbox\./,
  /^\s*Your organization requires the default sandbox before Codex can continue\./,
  SANDBOX_LINK,
  row('Try setting up admin sandbox again'),
  row('Use Codex with non-admin sandbox'),
]
/** A picker's footer (bottom_pane/popup_consts.rs, rust-v0.178.0), its keys as the keymap names them. */
const PICKER_FOOTER = /^\s*\S+ select · \S+ back\s*$/
/** A numbered row of a picker, and the line a long label wraps onto: five columns in, under the label
 *  (bottom_pane/list_selection_view.rs, rust-v0.178.0). */
const NUMBERED_ROW = /^\s*(?:›\s*)?\d+\.\s/
const ROW_WRAP = /^ {5}\S/

/** Codex's safety stops, after a turn the server failed on a safety policy (#5653, rust-v0.178.0):
 *  chatwidget/safety_recourse.rs and chatwidget/misalignment_policy.rs draw them in the composer's place, with no
 *  composer row; app/safety_recourse.rs draws nothing, and app/misalignment_policy.rs opens only what the person opens
 *  from the stop, its confirmation and the `What we detected` pager, no wait. They are answered on the computer: no
 *  row is a one-session allow or a decline, as a rewrite forks the chat into one Harness does not follow, Daybreak is
 *  a lasting setting, and the findings' override acknowledges a safety finding.
 *  The recourse: its title, which wraps under 76 columns, its first line from the start a 30-column pane fits to the
 *  whole title, each word only after the one before it (under 37 columns `start` wraps), and it counts only whole, its
 *  first line and the lines under it, as any other sentence starting so is a reply's or a question's; and its two rows
 *  of its own; the server writes its other rows, any words at all. */
const SAFETY_RECOURSE_TITLE = 'You can choose a rewrite to start a new chat with your earlier context:'
const SAFETY_RECOURSE_START = new RegExp('^\\s*You can choose a rewrite'
  + '(?: to(?: start(?: a(?: new(?: chat(?: with(?: your(?: earlier(?: context:)?)?)?)?)?)?)?)?)?\\s*$')
const SAFETY_RECOURSE_ROWS = [row('Enable Daybreak'), row('Give feedback')]
/** The misalignment stop, which draws no footer: its title, its body's start (an apostrophe as drawn), and its rows.
 *  Its form with findings is a list of its own, so the titles of the two are no screen. */
const MISALIGNMENT_BODY = /^\s*We couldn(?:’|')t confirm the agent was\b/
const MISALIGNMENT_STOPPED_LINES = [
  /^\s*Chat stopped as a precaution\s*$/,
  MISALIGNMENT_BODY,
  row('Agent command center'),
  row('Resume another chat'),
]
const MISALIGNMENT_PAUSED_LINES = [
  /^\s*Chat paused as a precaution\s*$/,
  MISALIGNMENT_BODY,
  row('Review findings'),
  row('Agent command center'),
  row('Resume another chat'),
]
/** `New chat` is any reply's words, so it counts only directly over `Agent command center`, as the stop draws them. */
const MISALIGNMENT_ROWS = [row('New chat'), row('Agent command center')]

const CODEX_TRANSCRIPT_BROWSING = /^\s*Browsing(?: transcript)?(?:\s+·|\s*$)/m

