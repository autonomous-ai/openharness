/** A read-only interpretation of one captured terminal screen. */
import type { QueuedKey } from './questionControl.js'
/** Device-facing question shape — byte-for-byte the hosted runtime’s `commanderQuestions()` output. */
export interface ShapedQuestion {
  key: string
  q: string
  options: string[]
  multi: boolean
  /** Observed free-text editor; never inferred for permission prompts. */
  canText?: boolean
}

export interface QuestionRow {
  /** The digit to press. */
  number: string
  /** Option text with any `[ ]` checkbox prefix removed. */
  label: string
  checked: boolean
  /**
   * Set only when the dialog does NOT number its rows: the row is then reached by walking to it and
   * pressing Enter, and `number` carries its INDEX rather than a key.
   *
   * The direction is a property of the DIALOG, not of the engine. OpenCode draws BOTH a numbered ask
   * dialog and — for permissions — the horizontal prompt kilo inherited from it, so keying by engine
   * would send digits into a dialog that numbers nothing and select nothing at all.
   */
  walk?: 'right' | 'down'
  /**
   * Set only on a row whose answer installs software or changes a lasting setting (#5640): offered on every client with
   * "answer on the computer", and never keyed from one. Only a one-session allow or a decline is answered from a dial;
   * the person answers this row in the agent's terminal.
   */
  onComputer?: true
  /** A mark of all its letters (kit/requestMark.ts), blanks aside, on a row whose [label] is cut before its folder
   *  (#6258). */
  letters?: string
}

export interface QuestionView {
  kind: 'question'
  permission?: boolean
  /**
   * The dialog is on screen but its top — the question and its first rows — is scrolled out of the pane
   * (Codex's request_user_input keeps the footer anchored and lets a short pane cut the top off; measured
   * in a four-pane window: rows 3–5 and the footer visible, "1." and the question gone). Enough to know a
   * dialog is STILL OPEN — the watcher must not close it — and not enough to announce as a question.
   * With its question and rows walked to, Claude Code's own: whole, its cursor off the row a walk starts from (#6250).
   */
  partial?: boolean
  /** An approval the reader doesn't know (kit/questionPane.ts `placeApproval`, and every other engine's at
   *  lib/questionPane.ts, #6251): its yes is the computer's, and the core counts it by engine so we see what people lose (#6063). */
  unplaced?: true
  /**
   * A command's permission card (#6063): the command as the reader has it, never the model's description, and whether
   * the reader is sure that is all of it (both ends of its box on the screen, or the hook's whole command). The question
   * is then `permissionCard`'s line; the dial shows `command` alone.
   */
  command?: string
  whole?: boolean
  /**
   * An approval's mark of its exact words and rows, before any masking (kit/requestMark.ts, lib/paneQuestionMask.ts). Two can
   * read alike masked, or in what `dialog` keeps, and an answer to one must not go into the other: its id rests on this too.
   * A question of an engine whose records say which asking it is carries one of its words, and is named as an approval is (#6153).
   */
  mark?: string
  /** That question's place among its call's, from 1: 0 for its call's only one, null where the screen doesn't say. On an
   *  approval, null where the screen doesn't say it is the lead's own (Claude Code, #6153), and never a number. */
  place?: number | null
  /** How many requests wait, where the screen counts them on the dialog's heading (Claude Code 2.1.358's `1 of 2`, #6172). It
   *  moves while the dialog stays, so it is in none of its words or its mark. */
  waiting?: number
  /** A permission known for the lead's own as it is drawn: how many cells wide, by its frame, or its pane where its engine
   *  draws none (Codex, with no `frame` then), and every row from its top to its last choice (Codex's to its first), but for
   *  what the pane draws of its own accord (kit/questionPane.ts `exactRows`): the same request breaks its words elsewhere at
   *  another width (#6172). Absent on the second of several that wait, which only its count tells from the first, and on
   *  Claude Code's the mask hides a word of. `rows` is null where Codex's pane doesn't say all that is asked (#6255): one
   *  with such a word, and its edits, whose path and diff don't show whether a row broke at a blank. */
  drawn?: { width: number; rows: string | null }
  /** How wide a pane a permission is drawn for, by its frame (Claude Code, #6247). */
  frame?: number
  /** Its pane is not drawn anew for its width yet, by a sign of its engine's own (#6247). For the watcher and the answer
   *  alone (lib/questionController.ts `isDrawn`): no client is sent it. */
  undrawn?: true
  /** Its engine's record doesn't say that it is what it is drawn as, or, to an answer, whether it is still the one its card
   *  was told for at another width: its yes is the computer's. Set by the core, for the watcher and an answer alone. */
  unrecorded?: true
  /** Set where nothing stands in the last column of any row under its frame, so no pane cut one of them, where its terminal
   *  shows what it cut (`PaneDrawn.edge`). For the same reader alone. */
  uncut?: true
  /** How many rows the capture has from its frame on. In a pane of fewer the frame is an earlier dialog's, over one cut at
   *  its top. For the same reader alone. */
  tall?: number
  /** How many of those its pane is to show, by the count its engine gives of the rest (`↑ 14 more lines`): another number
   *  there says that rows are gone from between. For the same reader alone. */
  inPane?: number
  /** A question of Codex's request_user_input form, by its footer (`enter to submit answer`, the last one's `enter to submit
   *  all`). Its number answers as every other dialog's does: no Enter goes after it (#6262). */
  enterSubmits?: boolean
  /** A question with boxes to tick, asked alone, its cursor on its own unnumbered Submit row: Enter there sends the boxes
   *  as they stand (Claude Code 2.1.339 on, #6158). */
  atSubmit?: true
  question: string
  rows: QuestionRow[]
  multi: boolean
  /** The "Type something." row, when the dialog offers free text. */
  typeRow: QuestionRow | null
  /**
   * A permission prompt's WHOLE dialog, every line as painted (ANSI stripped), from its frame to its last
   * row. `question` is one line clipped for a device's screen; a command that wraps — `npm test &&` on one
   * line, `git push` on the next — is only whole here. What the pair brain's floor reads (pair/classify.ts),
   * and part of the dialog's fingerprint, so two prompts that differ below their first line are two ids.
   */
  dialog?: string
}

export interface ReviewView {
  kind: 'review'
  submitRow: string
  /** Its tab bar draws a question not answered: pressed, the form would go in with a gap (#6158). */
  unanswered?: true
}

export type PaneView = QuestionView | ReviewView | null

export interface PaneInspection {
  idle: boolean
  plan: boolean
  dialog: boolean
  draft: boolean
}


export type ComposerState = 'ready' | 'popup' | 'absent'
export type PaneTakeover = 'rewind' | 'transcript' | 'search' | 'trust' | 'update' | 'model' | 'sign_in' | 'account'
  | 'bypass' | 'api_key' | 'org_settings' | 'held_message' | 'mcp_input' | 'resume' | 'credits' | 'auto_mode' | 'renderer'
  // Claude Code's own view scrolled up over its permission or question (#6144).
  | 'scrolled'
  // Its permission or question over a draft in its box, which keys go into (#6173).
  | 'draft'
  // Codex's own screens that wait on the person (#5623).
  | 'daemon' | 'sandbox' | 'verify'
  // Codex's safety stops (#5653).
  | 'safety'
  // Codex's refusals of the conversation it was asked to open (#5900).
  | 'open_elsewhere' | 'other_account'
/** A dialog the engine waits on the person to answer in its terminal (#5479, Claude Code's own screens #5622): a code,
 *  never its words. */
export type PersonDialog = 'account' | 'trust' | 'sign_in' | 'update' | 'model'
  | 'bypass' | 'api_key' | 'org_settings' | 'held_message' | 'mcp_input' | 'resume' | 'credits' | 'auto_mode' | 'renderer'
  // Claude Code's own view scrolled up over its permission or question (#6144).
  | 'scrolled'
  // Its permission or question over a draft in its box, which keys go into (#6173).
  | 'draft'
  // A question cut at its top by a short pane, its words known to nobody (#6154). No screen reads as it: the watcher
  // tells it (lib/questionController.ts).
  | 'cut'
  // Codex's own screens that wait on the person (#5623).
  | 'daemon' | 'sandbox' | 'verify'
  // Codex's safety stops (#5653).
  | 'safety'
  // Codex's refusals of the conversation it was asked to open (#5900).
  | 'open_elsewhere' | 'other_account'
export type PaneModal = PaneTakeover | 'permission' | 'menu' | null
export type MessageHold = 'permission_open' | 'question_open' | 'menu_open' | 'rewind_picker_open' | 'transcript_open'
  | 'search_open' | 'trust_open' | 'update_prompt_open' | 'model_prompt_open' | 'sign_in_open' | 'popup_open'
  | 'prompt_hidden' | 'screen_unreadable' | 'account_open'
  | 'bypass_open' | 'api_key_open' | 'org_settings_open' | 'held_message_open' | 'mcp_input_open' | 'resume_open' | 'credits_open'
  | 'auto_mode_open' | 'renderer_open' | 'scrolled_open' | 'draft_open'
  // Codex's own screens that wait on the person (#5623).
  | 'daemon_open' | 'sandbox_open' | 'verify_open'
  // Codex's safety stops (#5653).
  | 'safety_open'
  // Codex's refusals of the conversation it was asked to open (#5900).
  | 'open_elsewhere_open' | 'other_account_open'
/** A question queued under the working line while the turn goes on (#5520), as an engine's reader sees the pane. */
export interface QueuedReading {
  /** `? N question(s)` with its own `<key> to answer` hint; key null when Harness cannot name it. */
  line: { key: QueuedKey | null } | null
  /** A queued message's `edit last queued message` hint: the same key would edit the message. */
  message: boolean
  /** The opened question view: its title, its numbered rows (the engine's added row included), `k of N` when drawn,
   *  and the footer's `main prompt` key (null when the footer has none, or one Harness cannot name). */
  view: { title: string; options: string[]; of: { k: number; n: number } | null; mainPrompt: QueuedKey | null } | null
  /** The question titles waiting under `Messages to be submitted…`, oldest first. */
  submitted: string[]
  /** The question titles whose answers the pane shows sent to the model at once this turn, oldest first, as many of
   *  the newest as the core takes: what tells an answer that went in at once from one that went nowhere. */
  sent: string[]
}
/** `at`: the line it is anchored on, its footer mostly; `start`: its first row's, where the reader has one. `spaced`: the
 *  rows its reader joined for certain, at a space or in a word, so no part of a key stands alone (lib/paneQuestionMask.ts,
 *  #6166, #6253). `drawn`: an approval's rows, to compare with those of a pane of another width (QuestionView `drawn`).
 *  `once`: the same dialog with its command on one row, where Codex's rows settle every break of it, or as it was drawn (#6253).
 *  `linked`: an approval's own rows that hold a link, so its yes is the computer's (engines/kit/questionPane.ts `heldCard`). */
export interface FoundDialog { view: QuestionView | ReviewView; at: number; start?: number; spaced?: ReadonlySet<string>; drawn?: string | null; once?: FoundDialog; linked?: string }
export interface ScreenReading {
  /** The level the engine says the person just chose, in its own notice, which stands some seconds; null, one whose words
   *  the reader doesn't know. Absent with no such notice. For an engine with no record of it (Claude Code in a turn, #6412). */
  chose?: string | null
  activity: { label: string; indicator: string } | null
  busy: boolean
  stoppedGoal: boolean
  pane: PaneInspection
  question: PaneView
  messageHold: MessageHold | null
  teamHold: string | null
  /** Present, and `true`, only where [teamHold] names a draft over Claude Code's wait for a limit's reset, which an Enter would end
   *  (#5661, #6394). */
  limitWait?: true
  /** The dialog on screen that waits on the person; null under a question, which is answered as one. */
  dialog: PersonDialog | null
  /** Present, and `true`, only beside a dialog of a kind the engine draws before it takes a first prompt (#5640): the
   *  core closes or deletes an unused chat held there by this flag alone, and names no kind. Absent otherwise. */
  beforeConversation?: boolean
  /** Present, and `true`, only beside a dialog by which the engine refused to open its conversation here (#5900): no work
   *  runs there, so a restart into another home may stop it, by this flag alone, naming no kind. Absent otherwise. */
  refusesConversation?: boolean
  /** A queued question's part of the pane; absent when none of it shows, and for an engine that queues none (#5520). */
  queued?: QueuedReading
  /** Present, and `true`, while messages wait beside a turn at work for its next step or its end (Codex's `Messages to be
   *  submitted after next tool call`, Antigravity's queue), which the engine's Stop puts back in the box: with its
   *  [StopPolicy.waitingKey], where it has one (#6069), else with its own key (#6216). Absent otherwise. */
  waiting?: true
  /** How many commands the engine runs in the background, as it counts them, the command the turn waits on among them
   *  (Codex's `1 background terminal running`): what a Stop leaves running (#6069). Claude Code's and Antigravity's is
   *  what a turn left running, never given while a turn or a sub-agent is at work (#6127). Absent when it shows none. */
  background?: number
  /** Present, and `true`, only where the pane is [busy] because commands run in the background and nothing else is at
   *  work (Antigravity's tray): with it, [background] is what the ended turn left running (#6127). Absent otherwise. */
  waits?: true
  /** Present, and `true`, while the turn waits on a command it runs, drawn as the engine draws a command's cell: with
   *  [background] 1, the one a Stop leaves running is this turn's (#6069). Absent otherwise. */
  commandRunning?: true
  /** What a Stop reads of the agent's own turn, and nothing else reads (#6216); absent, the reader doesn't tell, never that no
   *  turn runs, and the Stop goes by [busy]. `drawn`: its own turn is drawn at work, with words in the box too;
   *  false, the screen shows it over; null where the screen as it stands shows neither (Claude Code's view scrolled up), absent with
   *  `gone` alone: no sign of a turn is where one seen a moment before would show still, too little to say it is over: not
   *  its sub-agents nor commands left running, which are [busy] as well. `list`: a list over the box that [messageHold] does not
   *  name takes the next key, and may hide the turn. `agents`: its turn is over, and sub-agents of it are drawn at work;
   *  `empty`, beside one that is over, that the box surely holds no words. `again`: drawn, and it says the key just pressed ends it only
   *  once pressed again at once (OpenCode, Kilo). `asks`: drawn, at a dialog of its own that key doesn't end (Kilo). */
  turn?: { drawn?: boolean | null; gone?: true; again?: true; asks?: true; list?: true; agents?: true; empty?: true }
}
/** What the question watcher reads of a pane: a question to answer, a dialog the person answers in the terminal, or
 *  a question queued while the turn goes on (#5520). */
export type PaneAsk = Pick<ScreenReading, 'question' | 'dialog' | 'queued' | 'chose'>
export interface EngineScreen {
  /** [cols]: how wide the pane is, where its terminal said it with the text: a question's reader alone is told, and the one of a chosen level. */
  inspect(capture: string, cols?: number): ScreenReading
}
