import type { ScreenReader } from './screenReader.js'
import type { SubmissionReader } from './submissionReader.js'
import { createHash } from 'crypto'
import { composerHolds, composerShown, draftShown, heldBefore, normalizedTerminalText, sentBehind, visibleTerminal } from '../engines/kit/submission.js'
import { openclawBoxExactly, openclawBoxHolds, openclawClearKeys, readOpenclawScreen, type OpenclawBoxHidden, type OpenclawScreen } from '../engines/openclaw/contract.js'
import { launchBound } from '../core/engines/sessionBinding.js'
import { adaptSlashCommand } from './goalCommand.js'
import type { RegisteredSession } from './registry.js'
import type { StopPolicy } from '../engines/facets/submission.js'
import type { ScreenReading } from '../engines/facets/screen.js'
import { engineName } from './agentNames.js'
import { errorKind, sid } from './log.js'
import { boxNotSentText, boxWaitText, isMessageHold, messageBehindText, messageChangedText, messageHoldText, messageStillWaitsText, messageUnreadableText, messageWaitsText, messageWithheldText, partBehindText, passingHold, pictureNotTakenText, picturesLeftText, wordsBehindText, type MessageHold } from './messageHolds.js'
import { HOLD_REFUSAL_TEXT, type HoldRefusal, type MoveGate } from './hostMove/gate.js'
import { sameProcessIdentity } from './terminalRuntime.js'
import { enterWithheldReason, TERMINAL_LEASE_REFUSED, terminalActionNotStarted, terminalEnterWithheld, type ProcessIdentity, type SubmitStep, type TerminalActionResult } from './terminalTypes.js'

const MAX_QUEUE_ITEMS = 8
const MAX_QUEUE_BYTES = 24 * 1024
/** The app's ids kept, past which the oldest one sent goes ([SessionInputController.take]). */
const MAX_IDS = 256
/** The messages typed ahead kept, the oldest going first ([InputState.ahead]). */
const MAX_AHEAD = 16
/** The longest a cancel holds the messages sent while its key is on its way (`interrupting`). */
const CANCEL_HOLD_MS = 5_000
/** The longest the record of a turn is read for, before a message may take the place of its prompt ([backOf]): unread by
 *  then, it holds nothing that says so, and the message waits. */
const RECORD_READ_MS = 1_000
/** The longest a message typed counts as being typed while its engine has yet to say it took it: a restart waits no longer. */
const UNTAKEN_MAX_MS = 3_000
/** The longest a stop waits for the pastes under way and the first tasks going back to their rows, all together ([SessionInputController.answerWaiting]). */
export const ANSWER_WITHIN_MS = 1_000
/** A key the terminal wrote, or may have. */
function keyWentIn(result: boolean | TerminalActionResult): boolean {
  return typeof result === 'boolean' ? result : result.dispatch === 'executed' || result.dispatch === 'possibly_executed'
}

/** A key the terminal says it did not write. */
function keyRefused(result: boolean | TerminalActionResult): boolean {
  return typeof result !== 'boolean' && !keyWentIn(result)
}

/** A declared Stop's screen with its turn going on, or asking what its key ends. By the turn itself where the reader tells it:
 *  `busy` counts sub-agents and commands left running too, and can miss a turn under words in the box (#6216). One the
 *  screen can't tell (null) is not known to: the record says ([stopKey]). */
function stopGoesOn(stop: StopPolicy, screen: ScreenReading): boolean {
  return (screen.turn?.drawn === undefined ? screen.busy : screen.turn.drawn === true) || stopAsked(stop, screen)
}
/** Asking what the Stop's key ends with the turn. Not where the turn reads over: the conversation's words can read as a dialog. */
function stopAsked(stop: StopPolicy, screen: ScreenReading): boolean {
  return !!screen.messageHold && stop.over.includes(screen.messageHold) && screen.turn?.drawn !== false
}
/** A list open over the box, which takes the Stop's key for itself. */
function stopListed(stop: StopPolicy, screen: ScreenReading): boolean {
  return screen.turn?.list === true || (!!screen.messageHold && stop.closes.includes(screen.messageHold))
}

/** Whether a declared Stop's key would lose the words in the box, or lose itself on them, with a message waiting. */
function stopLosesWords(stop: StopPolicy, screen: ScreenReading): boolean {
  return !!stop.unsentText && screen.waiting === true && screen.pane.draft
}

/** What a Stop came to, for the one who asked it to close the turn by (core/turns/cancel.ts). [read]: it read the screen, so
 *  what was asked closed with the turn. [next]: the engine is at its next turn already, a message it had queued: that one is no
 *  Stop's to end. */
export interface StopOver { read: boolean, next?: true }

/** A declared Stop that cannot read the engine's screen, or reads one no key stops: it pressed nothing, and settles nothing
 *  (#6069). */
class StopUnsure extends Error {
  /** [told]: the engine's own words for why, which the person reads in place of the general line. [quiet]: nothing to say,
   *  as the Stop pressing as this one came says it, or nothing is known. [pressed]: its key went in, and the turn went on. */
  constructor(readonly told?: string, readonly quiet = false, readonly pressed = false) {
    super('no key stops this turn as its screen stands'); this.name = 'StopUnsure'
  }
}
/** What a Stop's key did; [next] as [StopOver] says it. */
interface Pressed { result: boolean | TerminalActionResult, next?: true }
/** How often, and how far apart, a declared Stop reads the screen again: after its key closed a list over the box, and
 *  while a turn just sent may not show yet. */
const STOP_REDRAW_READS = 5
const STOP_REDRAW_MS = 100
/** How long a turn being sent, just sent, or open by the record may take to show before a declared Stop believes there is none. */
const STOP_START_MS = 1_500
/** The most keys one Stop presses, the one that closes a list over the box among them. */
const STOP_KEYS = 3
/** The longest a declared Stop reads the screen before its key: well inside [CANCEL_HOLD_MS], whose end lets held messages
 *  be typed under it, with one read's own time (a reader answers within a second) to spare. */
const STOP_READ_MS = 3_000
/** How long after its key a declared Stop reads the screen for the turn ended: Codex draws it within half a second. The
 *  messages held behind the key wait for it too, so with [STOP_READ_MS] it stays inside [CANCEL_HOLD_MS]; the key is pressed
 *  again only where one more such read still fits before [STOP_HOLD_SPARE_MS]. */
const STOP_SHOWN_MS = 1_500
/** How long after a Stop that pressed nothing a message's turn that shows late is stopped once it does (#6069). */
const LATE_STOP_MS = 30_000
/** The part of [CANCEL_HOLD_MS] a declared Stop keeps spare: for the agent's check before its reads, and its key's write. */
const STOP_HOLD_SPARE_MS = 1_000
/** The time a declared Stop keeps for typing the engine's command ([StopPolicy.endsBackground]) before the hold ends. */
const STOP_COMMAND_MS = 500
const ITEM_TTL_MS = 5 * 60_000
// The window for an engine with none here and none in its submission policy (engines/submissionPolicies.ts).
const SUBMIT_VERIFY_MS = 1_500
// OpenCode's accept signal is the reader's DB poll (~1s) surfacing a new user row → turn_started, so
// give it a slightly longer window than the file-based engines before a retry-Enter.
const OPENCODE_SUBMIT_VERIFY_MS = 2_500
// Kilo is opencode's fork and its user row lands on Enter the same way, read by the same 1s DB poll, so
// it gets the same window. Measured on a live pane: the row is written as the turn opens, not when the
// model replies — so this covers the poll, not model latency (which is Command Code's problem, not this).
const KILO_SUBMIT_VERIFY_MS = 2_500
// Pi has no composer glyph either, and its JSONL is written per completed message — give the derived
// turn_started a comparable window before re-pressing Enter.
const PI_SUBMIT_VERIFY_MS = 2_500
// Hermes' composer glyph (`❯`) is user-skinnable, so it is verified from the DB like opencode/pi. Its
// user row lands at turn start, so the window matches theirs.
const HERMES_SUBMIT_VERIFY_MS = 2_500
// Command Code's composer is a bare `>` (and `/`+`@` open autocompletes that swallow Enter), so it is
// verified from the transcript like opencode/pi/hermes. Unlike them it does not write the user record on
// Enter: the file is flushed per model round-trip, so the record only lands once the first response comes
// back (measured 3.2s on its fastest model). A shorter window fires a spurious retry-Enter on every
// injection and can raise a false "did not accept" — so this window covers model TTFT, not terminal echo.
const COMMANDCODE_SUBMIT_VERIFY_MS = 6_000
// Devin's accept signal is its sessions.db poll (~1s) surfacing the new user row. Unlike Command Code it
// writes that row on Enter rather than when the model round-trip commits (measured: turn_started 1.1s
// after paste), so it needs only the same poll-sized window as opencode/pi/hermes.
const DEVIN_SUBMIT_VERIFY_MS = 2_500
// Muse writes the `started` record as soon as it accepts the prompt, so the transcript answers within
// one poll — same window as the other store-verified engines.
const MUSE_SUBMIT_VERIFY_MS = 6_000
// Amp's plugin writes `turn_start` from the agent.start event, which fires the instant the prompt is
// accepted — no model round trip in between, so the same store-verified window fits.
const AMP_SUBMIT_VERIFY_MS = 6_000
// Grok's FIRST prompt creates the session, runs SessionStart + UserPromptSubmit hooks, then writes the
// user_message_chunk. The isolated real run took ~4.4s from paste to watcher-visible turn start; 2.5s
// pressed Enter a second time on every fresh agent even though the first submission was accepted.
const GROK_SUBMIT_VERIFY_MS = 6_000
// Copilot's first hook of a turn is `userPromptSubmitted`, which fires as soon as Enter is accepted, with
// no wait for the model call. 6s is the same headroom grok gets.
const COPILOT_SUBMIT_VERIFY_MS = 6_000
// OpenClaw's TUI draws no composer glyph Harness reads, so only the run's user row confirms a message, and the Gateway
// writes it as the run starts. A Gateway short of memory stalled 18 s at a time before writing it (lamp, 2026-11-11):
// three 10 s windows give the row 30 s in all before the message is given up.
const OPENCLAW_SUBMIT_VERIFY_MS = 10_000
// OpenClaw puts a message it refused back into its input box (Gateway not connected, history not loaded, a run going)
// and sends nothing until its pane can. Two Enters on a pane that could not send gave a first task up with a log line
// only (reproduced on a cold Gateway, 2026-11-19): a message waits for such a pane, untyped, up to this long, and once
// typed, its windows on one are not counted, up to this long from the paste. A delivery waits as long for a person's draft
// to leave its box ([BOX_NOT_EMPTY]), the Device's too (core/deviceInput.ts).
export const PANE_WAIT_MAX_MS = 180_000
/** How often a message waiting for its pane reads it again: one capture a second, typed within a second of the `/session`
 *  that lets an OpenClaw pane send, or of the person sending or clearing their draft. */
const PANE_RETRY_MS = 1_000
/**
 * Why a message was not typed into an OpenClaw pane, nothing written: the pane could not send it (core/input.ts). Typed,
 * it would be refused back into the input box, where nothing sends it: the binding pass types `/session` only into an
 * empty box (core/agents/bind.ts). It waits here instead.
 */
export const OPENCLAW_NOT_READY = 'openclaw_not_ready'
/**
 * Why a delivery was not typed, nothing written: the box holds text, a person's draft it would be typed into and sent with
 * (#4843), or the pane could not be read (core/input.ts). It waits here for an empty box, up to PANE_WAIT_MAX_MS.
 */
export const BOX_NOT_EMPTY = 'box_not_empty'
/**
 * Why a message was not typed, nothing written: the box may still hold words Harness left there (core/leftInBox.ts). It waits
 * until they are sent or gone. [LEFT_UNSURE]: they cannot be proved Harness's own, or the person stopped the agent since, so
 * only the person can send or clear them. [LEFT_UNREAD]: the box cannot be read now; after PANE_WAIT_MAX_MS of that the
 * message is refused instead ([LEFT_UNREADABLE]), since nothing may ever come to say the words are gone. [LEFT_PART]: part of a
 * message with pictures (#6162), never sent. [LEFT_UNKNOWN]: words a daemon before this one left there, whose text nobody has;
 * sent by Harness only as the message that waits, where the box shows it whole. Neither is sent for another, and the message behind them is never told to press Enter on them.
 */
export const LEFT_IN_BOX = 'left_in_box'
export const LEFT_UNSURE = 'left_in_box_unsure'
export const LEFT_UNREAD = 'left_in_box_unread'
export const LEFT_PART = 'left_in_box_part'
export const LEFT_UNKNOWN = 'left_in_box_unknown'
/** Not typed: the person stopped the agent after the message was sent (core/leftInBox.ts `going`). */
export const STOPPED_FIRST = 'stopped_first'
export const LEFT_UNREADABLE = 'left_in_box_unreadable'
const LEFT_WAITS: ReadonlySet<string> = new Set([LEFT_IN_BOX, LEFT_UNSURE, LEFT_UNREAD, LEFT_PART, LEFT_UNKNOWN])
/** One look at words left in a box: `sent`, by an Enter just pressed; `gone`, the box is empty; `theirs`, the person changed
 *  them; `lost`, the process whose box it was is gone; `waits`, looked at again later; `unreadable`, kept, but not waited for any more. */
export type LeftEnd = { end: 'gone' | 'theirs' | 'lost' | 'unreadable' } | { end: 'sent'; result: TerminalActionResult }
  | { end: 'waits'; reason: typeof LEFT_IN_BOX | typeof LEFT_UNSURE | typeof LEFT_UNREAD | typeof LEFT_PART | typeof LEFT_UNKNOWN | MessageHold }
/**
 * Why a delivery is settled `unknown` once typed: into a running turn of an engine that takes typing mid-turn, which holds
 * it as that turn's follow-up, so no turn of its own comes to say `started` (#4836). It is taken (core/deliveries.ts).
 */
export const TYPED_MID_TURN = 'typed_mid_turn'
/**
 * Why a message waiting for its OpenClaw pane was not typed, nothing written: the agent's first task goes first
 * ([InputState.firstTaskAhead]), and its hand-over is typed behind the write this message holds. It waits in the queue
 * behind the task instead. A delivery waiting for a draft to leave the box gives way so to a turn begun meanwhile, on an
 * engine typed into between turns only ([injectWhenLeased]).
 */
const GAVE_WAY = 'gave_way'
const CURSOR_TURN_SETTLE_MS = 750
/** How long the box is looked at for what a turn an answer ended put back there ([SessionInputController.lookBack]): the pane
 *  is held meanwhile, and an answer to what is asked next waits for it (ANSWER_WAIT_MS). */
const BACK_LOOK_MS = 1_500
const SUBMIT_MAX_RETRIES = 2
/** How long a paste the control lease refused, before a byte was written, waits for the lease, and how
 *  often it asks again. */
const LEASE_WAIT_MS = 15_000
const LEASE_RETRY_MS = 250
/**
 * How often, and how long after a Stop's key, a box is looked at for a teammate's message whose Enter never went in
 * ([SessionInputController.letGoAtStop]). By the first look the engine has had time to draw what was typed, before the key, so a box
 * without it let it go, and is believed at once: nothing puts it back. One that holds it may only be drawn late, and is looked at
 * again; taken for left there by mistake, it is read by nobody twice, and its sender is told to look at the pane.
 */
const STOP_LOOK_MS = 250
const STOP_DRAWN_MS = 1_000
/** The same while the box does not say. The next message waits behind this anyway, and is itself refused at an open dialog or an
 *  unread screen. */
const STOP_UNREAD_MS = 3_000
// Re-observe briefly while a submitted prompt awaits a transcript event. Reaching this limit is not
// evidence of rejection: Claude can hold an accepted follow-up while background agents finish.
const SUBMIT_MAX_OBSERVES = 5

export interface SessionInputDelivery {
  deliveryId: string
  sessionId: string
  state: 'queued' | 'delivered' | 'started' | 'rejected' | 'unknown'
  reason?: string
}

/**
 * What became of a person's message, one without a delivery id (the windows' and the phone's composers), said
 * once: to the request's measurement, which had its start and nothing more (2026-10-19: 14 phone messages, no outcome),
 * and to the app that gave it an id (core/input.ts `outcomeReceipt`, #6057). `started`, its turn began; `taken`, the
 * engine took it without a turn being seen yet (it left the composer, or a running turn it follows ended). The person was
 * told why for each of the next nine
 * (`agent_gone`, `runtime_gone`, `held`, `withheld`, `paste_failed`, `not_submitted`, `queue_full`,
 * `queue_expired`, `invalid`, nothing sent for most); `ambiguous`, `prompt_mismatch` and `turn_ended` were typed
 * and never confirmed either way; `cancelled`, the person stopped it.
 */
export type MessageOutcome = 'started' | 'taken' | 'agent_gone' | 'runtime_gone' | 'held' | 'withheld' | 'paste_failed'
  | 'not_submitted' | 'queue_full' | 'queue_expired' | 'invalid' | 'ambiguous' | 'prompt_mismatch' | 'turn_ended' | 'cancelled'
/** The app a message came from, when it marks its own puts (#6217): its key (backendSocket.ts `clientKey`), null for one
 *  whose puts mark nothing. */
export interface PutsFrom { client: string | null }
/** What the record of a pane's marked puts says of a box read with a draft in it, for a message whose app marks its puts
 *  ([SessionInputController.boxVerdict]): `own`, only its app's puts; `other`, another client's too, or a put of no client's;
 *  `typed`, a key typed, or a draft nothing marked; `unknown`, no record since Harness started. */
type BoxVerdict = 'own' | 'other' | 'typed' | 'unknown'
/** Whose marked puts came into a pane's box since it was last known empty (#6217), in memory only. [handTyped]: the count
 *  of the person's keys as it was then ([InputState.handTyped]); [by]: the one client with marked puts; [mixed]: another
 *  client's too, or one of no client's (a `harness` tool's stream, a Share guest's); [mayBeBack]: the count of
 *  [InputState.mayBeBack] as the box was read empty after keys of the person's ([SessionInputController.lookAtBox]): only a
 *  record that read began has it. */
interface Puts { handTyped?: number; by?: string; mixed?: true; mayBeBack?: number }
/**
 * What the write of a person's message from an app that marks its puts asks of the box, in the pane's write lock (core/input.ts
 * `personHold`). [emptied]: the box read empty, and the record starts again. [verdict]: with a draft read, whether the message
 * goes in with it: the box holds exactly the app's own unsent or put-back words ([SessionInputController.ownWords]), as
 * [reads] says of the box read in the lock, or the record lets it. [replace]: the prompt the person's own Stop put back, which
 * the message takes the place of once the box reads exactly it (#6252).
 */
export interface BoxPuts { verdict: (reads: (words: string) => Promise<boolean>) => Promise<boolean>; emptied: () => void; replace?: Replace }
/** Words of the person's own messages from an app that may stand in the box, and those messages' receipts (#6217). */
interface OwnWords { text: string; receipts: readonly MessageReceipt[] }
/** What a message became, as the app that sent it is told ([MessageReceipt.became]). */
type Became = 'sent' | 'refused' | 'in_prompt' | 'unknown' | 'stopped'
export interface MessageReceipt {
  /** What became of it, once, with the words the person is told. [asked]: refused for the permission or question open there. */
  (outcome: MessageOutcome, words?: string, asked?: true): void
  /** Why it waits: before its ending, again only for another reason. */
  waits?(words: string): void
  /** What became of it, for the app alone and at once, where its outcome says less or something else: `sent`, a follow-up of
   *  the turn it was typed into, say; `refused`, nothing of it typed as a Stop came; `in_prompt`, still in the agent's prompt;
   *  `unknown`, typed and not seen taken; `stopped`, its words a Stop put back cleared for the next (#6252), with none. The app
   *  hears the first ending only, a `sent` after `in_prompt` or `unknown`, and `stopped` after it. Its outcome still comes, for the count. */
  became?(state: Became, words?: string): void
  /** The app's own id for it. */
  readonly id?: string
}

/** [say], but not the same again right after. */
function onChange<T>(say: (now: T) => void): (now: T) => void {
  let last: T | undefined
  return (now) => { if (now !== last) { last = now; say(now) } }
}

/** What a message waiting behind words left in the box is told ([whileLeft] `why`): Enter is asked for only on words Harness
 *  knows are a whole message. */
function behindText(engine: string, why: string): string {
  if (why === LEFT_PART) return partBehindText(engine)
  return why === LEFT_UNKNOWN ? wordsBehindText(engine) : messageBehindText(engine, why !== LEFT_UNSURE)
}

/** What is known of a message with an app's id ([SessionInputController.take]): why it waits, not answered yet, or that it was sent. */
interface AppMessage { sent?: true; waits?: string }

export const GONE = 'This harness is no longer available.'
const STOPPED_TEXT = 'Not sent: you pressed Stop while it waited.'
const NOT_ACCEPTED = 'The agent did not accept the message. Please try again.'
export const QUEUE_FULL = 'This agent already has too many queued messages. Try again after the current operation finishes.'
export const NOT_CONFIRMED = 'The message delivery could not be confirmed. Check the agent before trying again.'
/** A slash command: `/` and its name. A message may begin with a path. */
const COMMAND = /^\/[\w:-]+(?!\S)/

interface QueuedInput {
  deliveryId?: string
  receipt?: MessageReceipt
  content: string
  bytes: number
  expiresAt: number
  /** The agent's first task ([submitFirstTask]): it goes before every other message, and never expires here. */
  first?: true
  /** When a message put back here after it was typed ([clearRefused]) was first pasted. */
  firstPaste?: number
  /** When it was sent: a wait for its box counts from then at the earliest (#6217). */
  sentAt: number
  /** The app that sent it, when it marks its own puts (#6217). */
  from?: PutsFrom
  /** The last verdict logged for it ([UnderWay.heard]), as it gave way. */
  heard?: BoxVerdict
  pictures?: MessagePictures
}

/** A message's pictures (#6162): the files its writer pastes, one `[Image #]` each before its [words] in its content. */
export interface MessagePictures { files: readonly string[]; words: string }

/** A pending message retains capacity until its move, cancel or earlier-write callback is consumed. */
interface HeldInput {
  deliveryId?: string
  receipt?: MessageReceipt
  bytes: number
  cancelled: boolean
  /** A write waiting behind another one ([scheduleWrite]), not a move or a cancel: a delivery's is on its way
   *  ([deliveryOnItsWay]). */
  write?: true
  /** The agent's first task ([submitFirstTask]). */
  first?: true
}

/** The message being written ([InputState.underWay]). */
interface UnderWay {
  session: RegisteredSession
  content: string
  /** As it came: the state's own is cleared once the delivery is answered. */
  deliveryId?: string
  receipt?: MessageReceipt
  /** The agent's first task ([submitFirstTask]). */
  first?: true
  /** When it was sent: a wait for its box counts from then at the earliest (#6217). */
  sentAt: number
  /** The app that sent it, when it marks its own puts: only such a message waits for a draft (#6217). */
  from?: PutsFrom
  /** The last [BoxVerdict] logged for it: each is said once a message, a write given way and typed again included. */
  heard?: BoxVerdict
  /** [InputState.putsTold] as its write read the box in the pane's lock, on its last try. */
  putsAt?: number
  /** Its last try read the box empty in the pane's lock, right before the paste ([boxPuts]). */
  alone?: boolean
  /** [InputState.handTyped] as its last try began, or read the box empty. */
  keys?: number
  /** The app's own words its last try read in the box, exactly, and went in with ([OwnWords]). */
  joined?: OwnWords
  pictures?: MessagePictures
  /** Whether no Stop came since its write began: past one it is never typed, nor its Enter pressed (core/leftInBox.ts). */
  going: () => boolean
  /** How far its last try at the pane got. */
  step: SubmitStep
  /** The process it was typed into ([Typing]). */
  typedInto?: ProcessIdentity | null
  /** A stop answered it by that step: it goes no further. */
  over?: true
  /** Its last try at the pane, still running or ended: its paste, or a look that may press the Enter held back
   *  ([finishTyped]). None yet, or one that typed nothing: the message only waits. Null: it left the box, unseen how.
   *  Undefined: the look failed. */
  paste?: Promise<boolean | TerminalActionResult | null | undefined>
}

/** A message on its way into a pane, for whoever asked for it: [goes], asked before its paste and before its Enter, whether it may
 *  go on; [at], told each step as it is taken, and the agent's process its words went [into], or its Enter where they were there
 *  already: the registry changes a row in place, so the row can't say it afterwards (core/input.ts `messageWriter` notes it). */
export interface Typing { goes: () => boolean; at: (step: SubmitStep, into?: ProcessIdentity | null) => void; pictures?: MessagePictures }

/** Whose Stop a Stop is (#6252): a person's in an app or on the dial, or a program's (the orchestrator's, an experiment's).
 *  Only a person's lets their next message take the place of words it put back. */
export type StopSource = 'app' | 'device' | 'program'

/** The prompt of the turn a person's Stop put back, for their next message from an app to take the place of once the box reads
 *  exactly it ([InputState.appBack], core/input.ts): [still] says whether it still may, and [used] that it was looked at, and
 *  whether keys went in for it; [cleared], that the keys left the box empty, which the messages it is of are told (#6252). */
export interface Replace { text: string; still: () => boolean; used: (pressed: boolean) => void; cleared: () => void }

/** Burst profiling found discarded splice results on every consumed ticket. Preserve order without that allocation. */
function removeHeld(held: HeldInput[], item: HeldInput): void {
  const at = held.indexOf(item)
  if (at < 0) return
  for (let i = at; i < held.length - 1; i++) held[i] = held[i + 1]
  held.pop()
}

interface InputState {
  /** The writes this agent's messages are making, one after another in the order they arrived. */
  writes?: Promise<void>
  /** The one of them that runs, from its start until it is settled or its message awaits its turn. */
  underWay?: UnderWay
  deliveryId?: string
  deliveryFingerprint?: string
  dispatching?: boolean
  writing?: boolean
  cancelled?: boolean
  /** The prompt of a turn that began while a message was being written: it may be that message's own, and is read once it is. */
  observedStart?: string
  /** The last write asked for, a delivery's checks before its first included. `stopped`: a Stop that began since has asked for its
   *  key, so nothing awaits what it typed; `keyIn`: such a key went in, or may have. A write that began after the Stop did is
   *  another one, however late the key goes in. */
  attempt?: { stopped?: true; keyIn?: true }
  /** The teammates' words typed since a message last found no turn open, that one's included, whose turn was not seen to begin:
   *  a Stop may put them back in the box ([interrupt]). Never a program's reply for the person (`team:reply:`,
   *  messages/mailbox.ts), whose words are theirs. The last MAX_QUEUE_ITEMS. */
  teamUnread: string[]
  /** The agent's record as the last of them was typed: another process has another box. */
  teamSession?: RegisteredSession
  turnOpen: boolean
  awaitingFingerprint: string | null
  awaitingContent: string | null
  /** How many pictures of its own it carries ([MessagePictures]). */
  awaitingPictures?: number
  /** The process it was typed into ([Typing]): the agent may be in a new one since. */
  awaitingIn?: ProcessIdentity | null
  /** The messages typed since a turn last started or ended, each once another was typed behind it or it was taken with its
   *  turn not seen: a turn that starts with the text of one took the later ones as follow-ups ([onTurnStarted]). Let go when a
   *  turn starts or ends, when the person stops the agent, and minutes after the last message ([pasted]): `/cost` starts none. */
  ahead: readonly string[]
  /** When the message awaiting confirmation was pasted. */
  pastedAt: number
  /** The prompt of the turn that started last, which Cursor leaves on its "→" line ([cursorComposerEchoes]): null until a
   *  turn starts or the transcript is read for it ([clearLastPromptEcho]), empty when that read found none. */
  lastPrompt: string | null
  /** The agent's first task is the controller's, from when it is expected until a turn takes it ([firstTaskEnded]): it
   *  is never given up here ([firstTaskWaiting]). */
  firstTask: boolean
  /** A message waits for its OpenClaw pane to be able to send ([OPENCLAW_NOT_READY]), or a delivery for an empty box
   *  ([BOX_NOT_EMPTY]): nothing of it is typed but while the pane is read again ([pasting]). */
  paneWait: boolean
  /** A message is being written, or its late Enter pressed ([finishTyped]), and nothing answered yet: one that waited for its
   *  pane is typed if the pane can send it, and a Stop's key waits for the turn that may begin ([stopKey]). */
  pasting: boolean
  /** The check after a paste reads the pane and may press the message's Enter again ([armSubmitCheck]): an answer waits for
   *  it, as its key would land among the answer's, and so does OpenClaw's clear, which only it presses. A flag of its own, as
   *  a write may begin meanwhile (two messages alike). */
  checking: boolean
  /** What a turn an answer ended may have put back in the box, to be looked at once the pane is free ([lookBack]). */
  backLook?: BackLook
  /** The Stop reading the screen and pressing its key now ([pressStop]): a second waits for it, and presses nothing. */
  stopping?: Promise<Pressed | null>
  /** The turn a Ctrl-C was pressed for ([mayRun]): its end `telling` ([interrupt]), then `unproved` where the engine's record
   *  told none, as the key may have done something else. */
  ctrlC?: 'telling' | 'unproved'
  /** How many turns were told ended: a Stop tells the turn it met from the engine's next one by it ([stopShown]). */
  ends?: number
  /** A Stop that pressed nothing while a message's Enter had gone in: that message's turn, should it show by [until], is
   *  stopped then ([onTurnStarted]). Or, `ended`, one that ended that turn before its start was recorded, whose end is told
   *  then, as the engine may tell none: `fingerprint` null where it was typed in the terminal, its words not known. Anything
   *  the person sends ends it. [source]: whose Stop it follows, which a late one is too (#6252). */
  lateStop?: { fingerprint: string | null, until: number, ended?: true, source: StopSource, content?: string | null, pictures?: number }
  /** How many messages the person sent: one sent after a Stop began is their later work. */
  sends?: number
  /** How often the person typed into the terminal: the box is theirs from then ([lookBack]). */
  handTyped?: number
  /** How often words may have come into the box with nothing typed: an arrow, a Stop's key, a turn ended by one or by a No, whoever
   *  began it, as an engine puts back what it had queued too ([wordsMayBeBack]). */
  mayBeBack?: number
  /** An app that marks its puts is in use here: the box is looked at once the person's keys are over ([lookAtBox]). */
  marks?: true
  /** The record from the look at the box under way on, with the marked puts told since ([lookAtBox]). */
  looking?: Puts
  /** Whose marked puts came into the box since it was last known empty ([Puts]): undefined while that is not known, after a
   *  restart or for an agent with no turn yet. */
  puts?: Puts
  /** How many marked puts were told ([SessionInputController.appPut]), and those told since the last read of a marked
   *  message's write in the pane's lock, at [at] of them ([SessionInputController.boxPuts]): a put takes no lock and is told
   *  before it lands, so one told while that message is written may land after its Enter, and is kept ([typedInto]). */
  putsTold?: number
  putsSince?: Puts & { at: number }
  /** A turn's record being unwrapped by the engine's code ([onTurnStarted]): until it is, [puts] and [begun] may be its say. */
  unwrapping?: Promise<void>
  /** How many turns were seen start: a late reading of one record says nothing once another turn started. */
  starts?: number
  /** Whether the Stop pressing now ([stopping]) tells the person when it stops nothing: the app's does, a
   *  device's waits for its answer. */
  stoppingTells?: boolean
  /** The message typed whose Enter waits ([finishTyped]), until it is finished; another once the person stopped the agent. */
  typedHeld?: object
  /** Has a message waiting on words left in the box look again now ([whileLeft]), once it no longer looks each second. */
  wake?: () => void
  /** The person was told a delivery waited out their draft ([BOX_NOT_EMPTY]): told once, until a turn starts or a delivery is
   *  typed, however many deliveries that draft holds (an agent browser's notice is tried three times). */
  draftTold: boolean
  /** The person's message being written waits for a prompt half typed in the box to be sent or cleared (#6217). */
  boxWait?: boolean
  /** Told as [boxWait] begins, to the one the move gate lets out now. */
  onBoxWait?: () => void
  /** Since when a person's messages have waited for a prompt half typed in the box: from the first refused for it, kept
   *  for the ones behind it, and gone once one is typed or a turn begins (the person sent it). */
  boxSince?: number
  /** Every message typed into a running turn, the engine queueing it, and not yet read as a turn, in the order typed: what a
   *  Stop may put back in the box, as engines join them. Let go as a turn reads them ([unreadRead]) and at a Stop. */
  typedUnread: Array<{ text: string; app: boolean; receipts?: readonly MessageReceipt[] }>
  /** When each message typed went in, oldest first, while its engine has yet to say it took it ([promptTaken]). */
  untaken?: number[]
  /** What became of the last of those, typed into a running turn, told once ([onWord]). */
  word?: { tell: (taken: boolean) => void; timer: NodeJS.Timeout }
  /** What the last Stop put back in the box of the messages the person sent from an app, as it put them, in the process and
   *  conversation it stopped: a box holding exactly them holds no draft of anyone's, and the next message goes in with them,
   *  as before #6217. Let go at a turn, a message typed or another process; but for the turn a Stop ended before its start was
   *  told, [lateStart]: how many turns were seen start as that Stop found its turn not started, the first after which, of
   *  [words] and until [LATE_STOP_MS] after the key, is that turn's start, told late. [replace]: the open turn's prompt the person's own
   *  Stop put back on an engine that can clear its box, which their next message from an app takes the place of (#6252), while
   *  no key went in on the computer since that Stop ([handTyped], as it was then): for this alone, as a box read exactly as
   *  [words] is theirs whatever key came since. [why]: why such a prompt is not cleared, to be said once ([notReplaced]). */
  appBack?: { words: OwnWords[]; session: RegisteredSession; replace?: string; why?: string; handTyped?: number; lateStart?: { starts: number; until: number } }
  /** The open turn's prompt as its record (the engine's transcript) holds it, and whether nothing came after it there: no
   *  answer, no tool call, nothing of the engine's ([onTurnOutput]). Read after a Stop, before a message takes its place. */
  recorded?: { fingerprint: string; quiet: boolean }
  /** The message the open turn began with, or is to: one typed into an idle box, or the queue a Stop left to be run. Claude
   *  Code puts a prompt stopped before its first word back in the box, which is the person's own when an app sent it. Let go
   *  at a turn of other words. */
  begun?: { text: string; app: boolean; receipts?: readonly MessageReceipt[] }
  /** The record [typedUnread] and [begun] were typed under: another process or conversation has another box. */
  typedIn?: Pick<RegisteredSession, 'sessionId' | 'processIdentity'>
  /** The message awaiting confirmation is a first task an earlier daemon typed ([adoptTypedFirstTask]): this one never
   *  pasted it, and the box may hold the person's draft, so it gets an Enter only on a box read to hold it. */
  adopted: boolean
  /** The message awaiting confirmation was cleared from its OpenClaw box ([clearRefused]), which happens once a message:
   *  kept across its paste again, and for a first task until the first task ends, across its hand-over again. */
  cleared: boolean
  /** Ctrl+U is being pressed into the box ([clearRefused]): what it shows is what is left of Harness's message. */
  clearing: boolean
  /** The first task goes before every message and is not typing yet: back on its row ([clearRefused]), handed over
   *  ([expectFirstTask]), or submitted and waiting for its write to start ([submitFirstTask]). A message sent meanwhile is
   *  queued behind it ([heldBehindFirstTask]). */
  firstTaskAhead: boolean
  /** The first task as its row holds it, which the row is asked for it by, and its [turnKey] as typed (the row's text as
   *  the engine takes it, lib/goalCommand.ts), which tells its turn from any other. */
  firstTaskRow: string | null
  firstTaskFingerprint: string | null
  /** The first task is done with while its row says it waits untyped: the person stopped it before it was typed
   *  ([interrupted]), or its turn took it while its row was asked for it back ([keepFirstTaskTyped]). The hand-over to come
   *  lets its row go instead of typing it. */
  firstTaskDropped: boolean
  /** The receipt of the person's message typed last, until it is settled ([settle]). */
  awaitingReceipt?: MessageReceipt
  /** The message typed last is a person's with no delivery id, whether or not a receipt came with it: neither a delivery nor
   *  the agent's first task, which only its turn or the person ends ([firstTaskEnded]). */
  awaitingPersons?: boolean
  /** The pane as read right before that message's paste, when its box held a draft ([sentOver]). Let go with the receipt. */
  awaitingOver?: string
  /** Its box was read empty then, on an engine that takes typing while a turn runs: a turn of other words that begins first is
   *  the person's draft it waited behind, or one queued before it, and the message is in that turn (#6217). */
  awaitingAlone?: boolean
  /** A command typed into a running turn, on an engine that may refuse it there and put it back in its box: no turn of other
   *  words says it was sent, also after that turn ends ([inTurn], #6398). */
  awaitingRefusable?: boolean
  /** A key of the person's came while it was typed: it may have emptied the box before the Enter, and only its own turn says it went ([settle]). */
  awaitingTypedOver?: boolean
  /** The app that sent the person's message typed last, when it marks its own puts: kept for the message cleared and typed
   *  again ([clearRefused]). */
  awaitingFrom?: PutsFrom
  /** That message, typed into the app's own words it read in the box ([UnderWay.joined]), as its turn records them joined
   *  ([turnKey]): that turn is its own. */
  awaitingJoined?: string
  controlLocked: boolean
  /** Cancels still pressing their key: a message sent meanwhile waits for it, in `held` (`interrupting`). */
  cancelling: number
  /** What those cancels hold, to go on once they are done: writes that were already on their way first, then
   *  messages sent since, each in the order it came. Of a forgotten agent too, where each does nothing, but that a write
   *  waiting for the key ([finishTyped]) ends. */
  afterCancel: { writes: Array<() => void>; sent: Array<() => void> }
  settling: boolean
  queue: QueuedInput[]
  /** Messages waiting on a move, cancel or earlier write. Counted against the queue's limits. */
  held: HeldInput[]
  /** The person's messages a Stop came before, told so once the write under way then has ended ([tellDropped]). */
  dropped: Array<MessageReceipt | undefined>
  timer: NodeJS.Timeout | null
  settleTimer: NodeJS.Timeout | null
  retries: number
  observes: number
  ambiguousDispatch: boolean
}

export interface SessionInputDeps {
  readScreen: ScreenReader
  /** The reading of a typed prompt by the engines whose own code reads it (engines/submissionPolicies.ts): the pane after
   *  the paste, and a turn's prompt as recorded. Every verdict and every Enter stays here. */
  submission: SubmissionReader
  /** A team-only preflight at the actual write boundary. A reason proves no paste occurred. */
  beforeTeamWrite?: (session: RegisteredSession, deliveryId?: string) => Promise<string | null>
  onDelivery?: (event: SessionInputDelivery) => void
  getSession: (sessionId: string) => RegisteredSession | undefined
  validateRuntime: (session: RegisteredSession) => Promise<boolean>
  /** Whether the session's terminal is known to be gone (core/terminals/control.ts `terminalGone`): a probe that could not
   *  answer says no. Absent, none is known gone. */
  terminalGone?: (session: RegisteredSession) => Promise<boolean>
  /** Boolean is retained for direct controller tests and legacy embedders. Production returns dispatch evidence. [holds]: a
   *  delivery that is not Agent Messages' and a person's message from an app that marks its puts are typed only into an empty
   *  box, else refused, nothing written ([BOX_NOT_EMPTY]; a person's only on a draft that was read and that the record of
   *  marked puts does not let it join, #6217); an agent's first task and an older app's message into the box as it stands.
   *  [box]: what a person's message asks of the box ([BoxPuts]): the record of the app's marked puts, and what a Stop put back
   *  of the person's own, a box holding exactly one of which holds a person's message no more than an empty one, and one
   *  holding exactly its prompt is cleared first ([BoxPuts.replace], #6252). */
  inject: (terminalTarget: string, content: string, holds?: 'delivery' | 'person', typing?: Typing, box?: BoxPuts) => Promise<boolean | TerminalActionResult>
  /** The name the person knows this computer by, for the words of a message that waits for its box; null when none is known. */
  computerName?: () => string | null
  /** Host serializes the preflight and paste with other terminal writers. */
  injectTeam?: (terminalTarget: string, content: string, deliveryId: string, typing?: Typing) => Promise<boolean | TerminalActionResult>
  /** A command of the engine's own and its Enter, typed as `inject` types a message but into an empty box, whether or not
   *  the pane can send a message yet: the command is what makes it able to ([typeCommand]). [allowed]: asked last, once the
   *  pane is this write's and right before the paste. */
  injectCommand?: (terminalTarget: string, line: string, allowed?: () => boolean) => Promise<boolean | TerminalActionResult>
  /** The app's own Stop of [sessionId], as the person's goes (core/turns/cancel.ts): for a turn that showed after a Stop
   *  pressed nothing ([InputState.lateStop]), as the Stop it follows ([source]). [ended]: a Stop ended it already, and only its
   *  end is told. Absent: neither. */
  restop?: (sessionId: string, source: StopSource, ended?: true) => void
  /** [allowed]: asked last, once the pane is this write's and right before the key. */
  /** [leaveScroll]: the terminal's own scroll mode, which would take the key for itself, is left first (tmux's; the pty host
   *  has none). */
  sendKey: (terminalTarget: string, key: string, allowed?: () => boolean, leaveScroll?: true) => Promise<boolean | TerminalActionResult>
  /** Read what the engine's record has of [sessionId] that is not delivered yet (Watcher.pollSession). */
  drain?: (sessionId: string) => Promise<void>
  /** Whether the engine's record holds a turn of [sessionId] open, one running when Harness came to it too, whose start is not
   *  told here. */
  recordOpen?: (sessionId: string) => boolean
  capture?: (terminalTarget: string) => Promise<string | null>
  /** Whether anything is still on its way into an agent's pane from a terminal, or held while the agent changes host. */
  boxBusy?: (agentId: string) => boolean
  /** The words Harness left in an agent's box (core/leftInBox.ts), by agent id. Absent: none are kept, and a message whose
   *  Enter was held back is the person's to send. */
  left?: {
    look: (agentId: string, enters?: () => boolean) => Promise<LeftEnd>
    /** Something of the computer's goes into the box (core/leftInBox.ts `touch`). */
    touch: (agentId: string) => void
    has: (agentId: string) => boolean
    keep: (agentId: string, text: string, typedInto?: ProcessIdentity | null, entered?: boolean) => void
    stop: (agentId: string) => void
    back: (session: RegisteredSession, texts: readonly string[], unsent?: string) => void
    holds: (agentId: string, texts: readonly string[]) => Promise<readonly string[] | null>
    turnStarted: (agentId: string, prompt: string) => Promise<void>
    stopped: (agentId: string) => boolean
    entered: (agentId: string) => boolean
    going: (agentId: string) => () => boolean
    forget: (agentId: string) => void
  }
  /** The user's prompt of [session]'s last turn, from its transcript (core/transcripts/lastTurn.ts): null when none is read. */
  readLastPrompt?: (session: RegisteredSession) => Promise<string | null>
  onError: (sessionId: string, message: string) => void
  /**
   * A message was accepted by the pane. Not every engine needs this — most announce the turn
   * themselves — but an engine that only writes its transcript once the turn is OVER has no other
   * moment at which a turn is known to have started, and this one is exact: we sent it.
   */
  onSubmitted?: (sessionId: string, content: string) => void
  /** Whether the engine's reader of [session] is starting: null when it is up (or the engine needs none), else whether it came up
   *  within its bounded wait (core/serviceLinks.ts `whenUp`). A message waits for it before the lease's wait begins. */
  engineStarting?: (session: RegisteredSession) => Promise<boolean> | null
  /** A message waits for something before it is typed: said once, as it starts to wait. */
  onWaiting?: (sessionId: string, reason: 'engine_starting') => void
  /** An agent's `waitingFor` changed (its first message began to wait, or its last stopped): its frame is pushed again. */
  onWaitChanged?: (id: string) => void
  /** An OpenClaw first task's move on its row from typed back to waiting untyped (lib/registry.ts), made before its box is
   *  cleared, asked by the row's own text: true once it is saved. False, or absent, and nothing is pressed. */
  untypeFirstTask?: (id: string, text: string) => Promise<boolean>
  /** Its move back, from waiting untyped to typed, when the clear did not end in an empty box ([keepFirstTaskTyped]), asked
   *  by the row's own text: true once it is saved. */
  retypeFirstTask?: (id: string, text: string) => Promise<boolean>
  /** The agent's first task is done with: its turn took it ([onTurnStarted]), or the person stopped it before it was typed
   *  ([interrupted]). Its row lets the typed task go (lib/registry.ts `firstTaskTaken`). Not said for a stop once it is
   *  typed, nor for a forget: OpenClaw's store or the binding pass's bound settles those (core/agents/bind.ts). */
  onFirstTaskTaken?: (id: string) => void
  /** Clock and timer for the lease wait; real ones by default. */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** While an agent changes host, its messages wait here and are typed into the pane it ends on. Absent: none
   *  is ever held. */
  moveGate?: MoveGate
}

/** A message not typed because of what the pane showed (messageHold.ts): nothing was written. */
function heldBack(delivery: boolean | TerminalActionResult): MessageHold | null {
  return typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.dispatch === 'not_started'
    && isMessageHold(delivery.reason) ? delivery.reason : null
}

/** Whether a write typed its message, or perhaps did, its Enter in or not. */
function wasTyped(delivery: boolean | TerminalActionResult): boolean {
  return typeof delivery === 'boolean' ? delivery : delivery.state === 'succeeded' || delivery.dispatch === 'possibly_executed'
}

/**
 * A write refused before a byte of it was written for a reason that passes: the pane's control lease, or
 * a screen with no composer on it yet, an engine starting or redrawing (messageHold.ts `passingHold`).
 */
function leaseRefused(delivery: boolean | TerminalActionResult): boolean {
  return typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.dispatch === 'not_started'
    && (delivery.reason === TERMINAL_LEASE_REFUSED || passingHold(delivery.reason))
}

/** A write its OpenClaw pane held back, nothing written: the pane could not send it yet ([OPENCLAW_NOT_READY]). */
function paneNotReady(delivery: boolean | TerminalActionResult): boolean {
  return typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.dispatch === 'not_started'
    && delivery.reason === OPENCLAW_NOT_READY
}

/** A delivery's write its box held back, nothing written: a person's draft was in it ([BOX_NOT_EMPTY]). */
function boxNotEmpty(delivery: boolean | TerminalActionResult): boolean {
  return typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.dispatch === 'not_started'
    && delivery.reason === BOX_NOT_EMPTY
}

/** A write refused, nothing written, for words Harness left in the box: which wait it is, or null ([LEFT_IN_BOX]). */
export function behindLeft(delivery: boolean | TerminalActionResult): string | null {
  return typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.dispatch === 'not_started'
    && LEFT_WAITS.has(delivery.reason) ? delivery.reason : null
}

/** A write refused, nothing written, for words that may be in a box unread for too long ([LEFT_UNREADABLE]). */
export function leftUnreadable(delivery: boolean | TerminalActionResult): boolean {
  return typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.dispatch === 'not_started'
    && delivery.reason === LEFT_UNREADABLE
}

/** For a look at the box that may press a message's own Enter (core/leftInBox.ts `look`): whether it may, and that it does. */
export function entersOf({ goes, at }: Typing): () => boolean {
  return () => {
    if (!goes()) return false
    at('entering')
    return true
  }
}

/** A message whose try at the pane has not ended when a stop answers it, or failed: it goes no further, and ended as its last step
 *  says. Null: nobody can say. */
function cutShort(writing: UnderWay): TerminalActionResult | null {
  writing.over = true
  if (writing.step === 'waiting') return terminalActionNotStarted('restarting')
  return writing.step === 'pasted' ? terminalEnterWithheld('restarting') : null
}

/** Whether a message being written is a person's with no delivery id. */
function personsOwn({ deliveryId, first }: UnderWay): boolean {
  return deliveryId === undefined && !first
}

/** [before], the record a turn's start replaced, with the puts [since] told since then. */
function joinPuts(before: Puts, since: Puts): Puts {
  const puts = { ...before }
  if (since.mixed) puts.mixed = true
  else if (since.by !== undefined) addPut(puts, since.by)
  return puts
}

/** The receipts of [typed], in order: the app's messages among them. */
function receiptsOf(typed: ReadonlyArray<{ receipts?: readonly MessageReceipt[] }>): MessageReceipt[] {
  return typed.flatMap(({ receipts }) => receipts ?? [])
}

/** A marked put from [client] in [puts] ([SessionInputController.appPut]): a client of none is another's. */
function addPut(puts: Puts, client: string | null): void {
  if (puts.mixed) return
  if (client !== null && (puts.by === undefined || puts.by === client)) puts.by = client
  else puts.mixed = true
}

/** Whether a stop answers a message ([SessionInputController.answerWaiting]). Not a teammate's, whose mailbox takes back one it
 *  hears nothing of, nor an agent's [first] task, which waits on its row. A person's always, by the `error` event where it came
 *  with no receipt. */
function stopAnswers(deliveryId: string | undefined, first?: true): boolean {
  return !first && !deliveryId?.startsWith('team:')
}

/** A write that waited for its pane and gave way to the agent's first task, nothing written ([GAVE_WAY]). */
function gaveWay(delivery: boolean | TerminalActionResult): boolean {
  return typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.reason === GAVE_WAY
}

const stoppedFirst = (): Promise<TerminalActionResult> => Promise.resolve(terminalActionNotStarted(STOPPED_FIRST))
function wasStoppedFirst(delivery: boolean | TerminalActionResult): boolean {
  return typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.reason === STOPPED_FIRST
}

/** A message waits for its OpenClaw pane, nothing of it being typed now ([InputState.paneWait]). */
function waitingUntyped(state: InputState): boolean {
  return state.paneWait && !state.pasting
}

/**
 * Whether the messages queued for a pane wait for its first task, which goes first and is not typing yet
 * ([InputState.firstTaskAhead]), and is not itself the next in the queue. Typed nowhere yet, they do not hold the
 * `/session` its pane needs to send it ([acquireControl]).
 */
function heldBehindFirstTask(state: InputState): boolean {
  return state.firstTaskAhead && !state.queue[0]?.first
}

/**
 * Whether a delivery is on its way into the pane: its write waiting behind another, under way, or typed and awaiting the
 * turn that settles it. The pane follows one delivery at a time ([InputState.deliveryId]): a second typed meanwhile would
 * take the first's place, and the first would never be settled.
 */
function deliveryOnItsWay(state: InputState): boolean {
  return state.deliveryId !== undefined || state.dispatching === true
    || state.held.some(item => item.write && item.deliveryId !== undefined && !item.cancelled)
}

/** A message of ours typed into a turn that the answer to what the agent asked ended, and what is told of it ([lookBack]). */
interface BackLook {
  session: RegisteredSession
  /** The person's message awaiting its turn; null, none. */
  person: string | null
  receipt?: MessageReceipt
  /** [InputState.awaitingTypedOver], of that message. */
  typedOver?: boolean
  /** [InputState.awaitingRefusable], of that message. */
  refusable?: boolean
  typedIn?: ProcessIdentity | null
  /** A teammate's words typed into the turn and not seen read. */
  team: readonly string[]
  handTyped?: number
  /** No Stop since the turn ended ([LeftInBox.going]): words kept past one would lose its mark. */
  going: () => boolean
}

/** The message [back] looked for is in no box: taken, but one the person typed over is not known to be. */
function taken({ receipt, typedOver, refusable }: BackLook): void {
  if (typedOver || refusable) receipt?.became?.('unknown', NOT_CONFIRMED)
  receipt?.('taken')
}

/** Whether a delivery is a teammate's message: a program's reply for the person is typed for them, its words theirs. */
function fromTeammate(deliveryId: string | undefined): boolean {
  return deliveryId !== undefined && deliveryId.startsWith('team:') && !deliveryId.startsWith('team:reply:')
}

export function fingerprint(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n').trim()).digest('hex')
}

/** A message typed, its Enter withheld: told how it was left. Its pictures' writer refused with part of it in (`pictures_<end or
 *  screen>`, lib/messagePictures.ts), where an Enter would send that part alone. */
function withheldText(engine: string, withheld: string): string {
  if (!withheld.startsWith('pictures_')) return messageWithheldText(engine, withheld)
  const hold = withheld.slice('pictures_'.length)
  return picturesLeftText(engine, isMessageHold(hold) ? hold : null)
}

/** Whether a turn's [prompt] is the message [content] with its [pictures] (#6162): its marks, numbered, with the blanks or the marks
 *  around a paste beside them, then its words, and nothing before. Every engine records them its own way. */
const picturesTurn = (prompt: string, content: string, pictures?: number): boolean => !!pictures && heldBefore(prompt, content, pictures) === ''

/**
 * A first task, or a teammate's message, as the turn that takes it records it, which tells that turn from any other:
 * OpenClaw's editor makes each pasted tab four spaces, as others do, and drops every other control character (pi-tui
 * `handlePaste`, engines/openclaw/contract.ts), so it is compared with all of them and every space removed, as its box is
 * (`openclawBoxHolds`).
 */
function turnKey(content: string): string {
  return fingerprint(content.replace(/[\s\x00-\x1f\x7f]+/g, ''))
}

/** Whether [screen] shows its box empty: a prompt row found with nothing in it, and nothing open over it. */
export function boxEmpty(screen: ScreenReading): boolean {
  return screen.messageHold === null && !screen.pane.draft && screen.teamHold === null
}

/** How long after it landed in a pane a person's input is taken to show there: a letter shows at once, a picture once the engine
 *  has read the clipboard. And how long the box is then read for ([SessionInputController.lookAtBox]). */
const DRAWN_MS = 2_000
const LOOK_MS = 1_000

/** Engine-aware prompt injection. Terminal TUIs get a bounded per-session FIFO while a turn is busy. */
export class SessionInputController {
  private states = new Map<string, InputState>()
  /** One timer an agent: its box is looked at once nothing has come into it for [DRAWN_MS] ([lookSoon]). */
  private readonly looks = new Map<string, NodeJS.Timeout>()
  /** The messages waiting for each agent's engine's reader to start (`engineReady`), by session. */
  private readonly waitingEngine = new Map<string, number>()
  /** The app's ids of the messages not answered yet and of the last ones sent, each with its agent's ([take]). */
  private readonly ids = new Map<string, AppMessage>()
  /** The daemon stops: nothing more is taken, and a write whose paste ends now leaves its answer to [answerAll]. */
  private stopping = false
  private answering?: Promise<void>
  /** The states [forget] let go while a message was still being written, until that ends: a stop answers it too. */
  private readonly forgotten = new Map<InputState, string>()
  /** The person's messages told why they wait for their box ([toldWaiting]), each once; gone with the message. */
  private readonly boxTold = new WeakSet<MessageReceipt>()

  constructor(private readonly deps: SessionInputDeps) {}

  /**
   * [receipt], said once and never into the input path (one that throws is lost). Null for a copy, which goes nowhere and counts
   * as nothing: of one not answered yet, told why that one waits, whose ending answers for both; or of one sent, told so. Any
   * other ending lets its id go. The ids are kept here, not on the agent's state: a write under way outlives that ([forget]), and
   * a copy sent meanwhile would be typed too. Only a sent one is let go for room ([MAX_IDS]): the others are messages queued,
   * held, being written or awaited, and those are limited.
   */
  take(agentId: string, receipt: MessageReceipt | undefined): MessageReceipt | undefined | null {
    if (!receipt) return undefined
    const say = (tell: () => void): void => { try { tell() } catch { /* The message goes on. */ } }
    const waits = (words: string): void => say(() => receipt.waits?.(words))
    const became = (state: Became, words?: string): void => say(() => receipt.became?.(state, words))
    const key = receipt.id === undefined ? undefined : `${agentId} ${receipt.id}`
    const message: AppMessage = {}
    if (key !== undefined) {
      const first = this.ids.get(key)
      if (first?.sent) became('sent')
      else if (first?.waits !== undefined) waits(first.waits)
      if (first) return null
      this.keepId(key, message)
    }
    let said = false, told = false, open = false, stopped = false
    /** The app's one ending, the first: whether this is it. Or a `sent` after an [unsettled] one, in the prompt or unknown: its
     *  words went in with a later message's, or its own turn began after all (#6217), told once, and a copy sent again hears it. */
    const ends = (sent: boolean, unsettled = false): boolean => {
      if (told && !(sent && open)) return false
      told = true
      open = unsettled
      if (sent) {
        message.sent = true
        if (key !== undefined && !this.ids.has(key)) this.keepId(key, message)
      } else if (key !== undefined) this.ids.delete(key)
      return true
    }
    return Object.assign((outcome: MessageOutcome, words?: string, asked?: true): void => {
      if (said) return
      said = true
      if (!told) ends(outcome === 'started' || outcome === 'taken', outcome === 'withheld')
      say(() => words === undefined ? receipt(outcome) : asked ? receipt(outcome, words, asked) : receipt(outcome, words))
    }, {
      waits: (words: string): void => {
        if (told || words === message.waits) return
        message.waits = words
        waits(words)
      },
      // `stopped` comes after the message's sending, once ([MessageReceipt.became]).
      became: (state: Became, words?: string): void => {
        if (state !== 'stopped' ? ends(state === 'sent', state === 'in_prompt' || state === 'unknown') : message.sent === true && !stopped && (stopped = true)) became(state, words)
      },
    })
  }

  /** [message] under [key], the oldest sent one let go for room ([take]). */
  private keepId(key: string, message: AppMessage): void {
    this.ids.set(key, message)
    if (this.ids.size > MAX_IDS) for (const [id, { sent }] of this.ids) if (sent) { this.ids.delete(id); break }
  }

  /**
   * An engine whose own TUI queues a message typed while a turn is running, and runs it when the turn ends,
   * says so in its submission policy (`typesWhileBusy`). For those the daemon types
   * immediately — the follow-up appears in the pane the moment it is spoken, and the TUI's queue is the one
   * the user can see and edit. A delivery (`harness send`) goes at once too, waiting only for another delivery
   * on its way ([deliveryOnItsWay]): held for the turn, builders' messages sat queued for many minutes (#4836).
   * Every other engine gets this file's FIFO, pasted only once the pane is idle.
   */
  private typesWhileBusy(engine: string): boolean {
    return this.deps.submission.policy(engine)?.typesWhileBusy === true
  }

  /** Whether a message typed now is sent, whatever becomes of its turn: into a running turn, as that turn's follow-up. Not one
   *  its engine may refuse there and put back in its box (`refusedWhileBusy`, #6398): its box is read, as at rest. */
  private sentAtOnce(session: RegisteredSession, state: InputState, content: string): boolean {
    return state.turnOpen && this.typesWhileBusy(session.engine) && !this.refusedWhileBusy(session.engine, content)
  }

  private refusedWhileBusy(engine: string, content: string): boolean {
    return this.deps.submission.policy(engine)?.refusedWhileBusy?.test(content) === true
  }

  /** A turn runs that the message awaited is not read against: typed into it, it is that turn's follow-up. Not one its engine
   *  may refuse there ([sentAtOnce]): its box is read as at rest. */
  private inTurn(session: RegisteredSession, state: InputState): boolean {
    return state.turnOpen && !this.refusedWhileBusy(session.engine, state.awaitingContent ?? '')
  }

  /** Controller dependencies take the stable agent id, never a backend route. */
  private controlSession(id: string): RegisteredSession | undefined {
    return this.deps.getSession(id)
  }

  /**
   * The record the checks after a paste read the pane under. A message sent while its engine starts is
   * typed before the engine's first hook binds the conversation, and its turn can start after the verify
   * window: read as typed, the fenced readings refuse it and the message is reported unconfirmed. The
   * record as it now stands is taken when it is that launch, bound since (core/engines/sessionBinding.ts
   * `launchBound`); a rebind, a rotation, another pane or another process is read as typed, and fails closed.
   */
  private readingSession(session: RegisteredSession): RegisteredSession {
    return launchBound(session, this.controlSession(session.agentId))
  }

  /** The record a message finished by a look at its box ([finishTyped]) is checked under: the agent's as it now stands, as the
   *  look read it, which may be in another conversation than the one typed in (#5748). */
  private enteredSession(session: RegisteredSession): RegisteredSession {
    return this.controlSession(session.agentId) ?? session
  }

  /** Waits, bounded, for the engine's reader to start (`engineStarting`), saying so once to the person (a team delivery is
   *  automatic: its mailbox hears how it ends); one that does not come in time is logged by name. Whether it waited: the agent may
   *  have gone meanwhile, which its caller checks again. */
  private engineReady(sessionId: string, session: RegisteredSession, team: boolean): Promise<true> | false {
    const starting = this.deps.engineStarting?.(session)
    // Keep ready input synchronous: profiling found a needless Promise and continuation on every message.
    if (!starting) return false
    return this.waitForEngine(sessionId, session, team, starting)
  }

  private async waitForEngine(sessionId: string, session: RegisteredSession, team: boolean, starting: Promise<boolean>): Promise<true> {
    console.warn(`[inject] ${sid(sessionId)} waiting · engine=${session.engine} · its reader is starting`)
    if (!team) this.deps.onWaiting?.(sessionId, 'engine_starting')
    const since = (this.deps.now ?? Date.now)()
    // A person's wait is on the agent's frame too, as message_waiting said it (a team delivery's is not), and every window hears
    // when it starts and ends (`onWaitChanged`).
    if (!team) this.countWait(sessionId, 1)
    let up = false
    try { up = await starting } finally { if (!team) this.countWait(sessionId, -1) }
    console.warn(`[inject] ${sid(sessionId)} ${up ? 'reader up' : 'ENGINE_NOT_STARTED reader did not start'} · engine=${session.engine} · after ${Math.round(((this.deps.now ?? Date.now)() - since) / 1000)} s`)
    return true
  }

  /** What a message to [id] (an agent's id or its session's, as it was sent) waits for now: `engine` while one waits for its
   *  engine's reader (the agent's frame says so). */
  waitingFor(id: string): 'engine' | null {
    return this.waitingEngine.has(id) ? 'engine' : null
  }

  /** Whether [id]'s first task is expected, being typed, or typed, and its user row has not confirmed it yet. */
  firstTaskWaiting(id: string): boolean {
    return this.states.get(id)?.firstTask === true
  }

  /**
   * [id]'s first task is about to be taken off its row and submitted (core/agents/bind.ts): from now its frame reads it
   * from here ([firstTaskWaiting]), as the row no longer does once the task leaves it. Said from the paste, the agent
   * read idle with no ask between the two, about 350 ms (e2e/openclawShow.e2e.ts). A message sent from now waits behind
   * it until it is typing ([submitFirstTask]): pasted ahead of it, its turn was read as the task's. One done with before it
   * was typed ([InputState.firstTaskDropped]) is expected no more. False once the daemon stops ([isStopping]): its row keeps it.
   */
  expectFirstTask(id: string): boolean {
    if (this.stopping) return false
    const state = this.state(id)
    if (state.firstTaskDropped) return true
    state.firstTaskAhead = true
    if (state.firstTask) return true
    state.firstTask = true
    this.deps.onWaitChanged?.(id)
    return true
  }

  /** Whether the daemon's stop began ([answerWaiting]): a first task taken off its row now might not be back there in time. */
  isStopping(): boolean {
    return this.stopping
  }

  /**
   * Types [task], [id]'s first task as its row holds it, as its engine takes it (a `/loop` or `/goal` it has not,
   * lib/goalCommand.ts): the binding pass's hand-over (core/agents/bind.ts). It goes before every message queued for [id],
   * once nothing else holds the pane (a caller, a cancel, a turn, a message awaiting its turn, a move), waits as long as
   * the first task does ([firstTaskEnded]), and is neither refused for a full queue nor expired here. One done with before
   * it was typed ([InputState.firstTaskDropped]) is not typed: its row lets it go.
   */
  submitFirstTask(id: string, task: string): void {
    const session = this.controlSession(id)
    if (!session) return
    // Off its row already, which says it is typed: back there, or the next daemon would never type it.
    if (this.stopping) { void this.untypeFirstTask(id, session.agentId, task); return }
    const state = this.state(id)
    if (state.firstTaskDropped) {
      state.firstTaskDropped = false
      this.deps.onFirstTaskTaken?.(id)
      return
    }
    const typed = adaptSlashCommand(task, session.engine)
    state.firstTaskRow = task
    state.firstTaskFingerprint = turnKey(typed)
    state.firstTaskAhead = true
    state.queue.unshift({ content: typed, bytes: Buffer.byteLength(typed, 'utf8'), expiresAt: Infinity, first: true, sentAt: this.now() })
    if (!state.firstTask) {
      state.firstTask = true
      this.deps.onWaitChanged?.(id)
    }
    this.drainOne(id, state)
  }

  /**
   * [text] is [id]'s first task an earlier daemon typed and did not see confirmed (its row's `firstTaskTyped`, found by the
   * binding pass after a restart): it is awaited as if typed now, its window from here, and settles as one typed here
   * does: an Enter only on a box that holds it, a box whose history did not load cleared ([clearRefused]), never a paste.
   * False, and nothing changes, while a first task or a message already awaits for [id] or is being typed, or a turn is
   * open (the task may be that turn, which OpenClaw's store confirms): the caller may ask again on a later pass.
   */
  adoptTypedFirstTask(id: string, text: string): boolean {
    const session = this.controlSession(id)
    if (!session) return false
    const state = this.state(id)
    if (state.firstTask || state.awaitingFingerprint !== null || state.turnOpen || (state.writes && !waitingUntyped(state))) return false
    // In its box as the engine took it from that daemon ([submitFirstTask]).
    const typed = adaptSlashCommand(text, session.engine)
    state.firstTask = true
    state.firstTaskRow = text
    state.firstTaskFingerprint = turnKey(typed)
    state.awaitingFingerprint = fingerprint(typed)
    state.awaitingJoined = undefined
    state.awaitingContent = typed
    state.awaitingPictures = undefined
    state.awaitingIn = undefined
    state.retries = 0
    state.observes = 0
    state.ambiguousDispatch = false
    this.pasted(state, undefined, false)
    state.adopted = true
    this.deps.onWaitChanged?.(id)
    this.armSubmitCheck(id, session, state)
    return true
  }

  /**
   * OpenClaw's store holds the user row of [id]'s first task (core/agents/bind.ts), written with no turn seen here (while
   * the daemon was down, say): the task was taken. Its wait ends as a turn's would, with no error and no key, and what
   * waits behind it goes on.
   */
  firstTaskConfirmed(id: string): void {
    const state = this.states.get(id)
    if (!state?.firstTask) return
    if (state.timer) clearTimeout(state.timer)
    state.timer = null
    this.settle(state, 'taken')
    state.awaitingFingerprint = null
    state.awaitingContent = null
    state.retries = 0
    state.observes = 0
    state.ambiguousDispatch = false
    this.firstTaskEnded(id, state)
    this.drainOne(id, state)
  }

  /**
   * Asks [look] again while words Harness left in the box are still there ([waits] says which wait it is): each second for
   * PANE_WAIT_MAX_MS, then only when something happens to the agent ([wake]), so nothing is read for good; a box that cannot be
   * read, each second until [look] says it is waited for no more ([LEFT_UNREADABLE]). Otherwise it never gives up:
   * the message is the person's, who is told ([tell]) when it has waited that long behind something [open] over the box, or
   * only they can end it. A caller holding the pane, or a cancel's key on its way, is not run into. Answers as soon as
   * [goOn] says it waits no more.
   */
  private async whileLeft<T>(state: InputState, first: T, waits: (answer: T) => string | null, look: () => Promise<T>,
    goOn: () => boolean, tell: (why: string) => void): Promise<T> {
    const now = this.deps.now ?? Date.now
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const since = now()
    let answer = first
    state.paneWait = true
    try {
      for (let reason = waits(answer); reason && goOn(); reason = waits(answer)) {
        const late = reason !== LEFT_UNREAD && now() - since >= PANE_WAIT_MAX_MS
        const atOnce = reason === LEFT_UNSURE || reason === LEFT_PART || reason === LEFT_UNKNOWN
        if (late || atOnce) tell(atOnce ? reason : 'open')
        if (late) await new Promise<void>((resolve) => { state.wake = resolve })
        else await sleep(PANE_RETRY_MS)
        state.wake = undefined
        if (!goOn()) break
        if (state.controlLocked || state.cancelling) continue
        state.pasting = true
        try { answer = await look() } finally { state.pasting = false }
      }
    } finally {
      state.wake = undefined
      state.paneWait = false
    }
    return answer
  }

  /**
   * A message typed whose Enter was held back, on an engine whose box Harness reads: it keeps its place, with what was sent
   * after it behind it, until its Enter is pressed on a box that holds exactly its words, or the box says it is over (#5716).
   * Answers the write to go on with, or null once it is settled here. [looking]: run before each look.
   */
  private async finishTyped(sessionId: string, state: InputState, session: RegisteredSession, delivery: boolean | TerminalActionResult,
    current: () => boolean, deliveryId?: string, receipt?: MessageReceipt, looking?: () => void): Promise<boolean | TerminalActionResult | null> {
    const withheld = enterWithheldReason(delivery)
    const left = this.deps.left
    // Part of a message with pictures is never finished ([withheldText]): its caller tells it at once.
    if (!withheld || withheld.startsWith('pictures_') || !left?.has(session.agentId)) return delivery
    console.warn(`[inject] ${sid(sessionId)} typed, its Enter waits · engine=${session.engine} · ${withheld}`)
    const tell = (text: string): void => { if (!deliveryId?.startsWith('team:')) this.deps.onError(sessionId, text) }
    const waits = (text: string): void => { receipt?.waits?.(text); tell(text) }
    const token = {}
    if (!state.attempt?.stopped && !left.stopped(session.agentId)) {
      state.typedHeld = token
      this.delivery(sessionId, deliveryId, 'queued', 'enter_withheld')
      waits(messageWaitsText(session.engine, withheld))
    }
    const refused = (): boolean => this.deps.moveGate?.refused(session.agentId) === true
    const first: LeftEnd = { end: 'waits', reason: LEFT_IN_BOX }
    const end = await this.whileLeft<LeftEnd>(state, first, (answer) => answer.end === 'waits' ? answer.reason : null,
      () => {
        looking?.()
        // A stop meanwhile is told how it ended, as of a paste, or how far it got: asked for its Enter, the look presses it at once.
        const writing = state.underWay!
        writing.step = 'pasted'
        // It presses that Enter on a box it reads to hold exactly its words: a key from before took nothing out of it.
        writing.keys = state.handTyped
        const look = left.look(session.agentId, entersOf(this.typingOf(writing)))
        writing.paste = look.then((answer) => answer.end === 'sent' ? answer.result : answer.end === 'gone' ? null : delivery, () => undefined)
        return look
      },
      () => current() && !refused() && state.typedHeld === token, onChange((why: string) => waits(messageStillWaitsText(session.engine, why !== LEFT_UNSURE))))
    const stopped = state.typedHeld !== token
    state.typedHeld = undefined
    if (this.stopping) return null
    if (end.end === 'sent') return end.result
    const settle = (outcome: MessageOutcome, as: SessionInputDelivery['state'], reason: string, text?: string): null => {
      receipt?.(outcome, text)
      if (this.states.get(sessionId) !== state) return null
      if (deliveryId) this.finishDelivery(sessionId, state, as, reason)
      if (text) tell(text)
      return null
    }
    if (stopped) {
      // Never sent, and in the box no more: as one never typed, its mailbox tries it again.
      if (fromTeammate(deliveryId) && await this.letGoAtStop(state, session.agentId, current)) return terminalActionNotStarted('team_waiting_control')
      return settle('cancelled', 'unknown', 'cancelled_after_paste')
    }
    if (end.end === 'gone') return settle('ambiguous', 'unknown', 'dispatch_ambiguous')
    // A known limit: the box was not read here, but Harness typed these words and never pressed Enter, so "still waits in
    // the prompt" is the likelier truth. Told `unknown`, the apps would hand the words back for a double send (#6110).
    if (end.end === 'unreadable') return settle('withheld', 'unknown', 'enter_withheld', messageStillWaitsText(session.engine))
    if (end.end === 'theirs') return settle('withheld', 'rejected', 'enter_withheld', messageChangedText(session.engine))
    if (refused()) {
      receipt?.became?.('in_prompt', `${HOLD_REFUSAL_TEXT.held} ${messageStillWaitsText(session.engine, end.end === 'waits' && end.reason !== LEFT_UNSURE)}`)
      return settle('held', 'rejected', 'enter_withheld', HOLD_REFUSAL_TEXT.held)
    }
    // The person may have pressed its Enter in the terminal, as they were told.
    receipt?.became?.('unknown', end.end === 'lost' ? NOT_CONFIRMED : GONE)
    if (end.end === 'lost') return settle('not_submitted', 'rejected', 'enter_withheld', NOT_ACCEPTED)
    return settle('agent_gone', 'unknown', 'agent_gone', GONE)
  }

  /**
   * Whether the box let go of a teammate's message, the last of [InputState.teamUnread], whose Enter a Stop held back. What a Stop does
   * with the box is each engine's own: it may put what it had queued in that one's place, clear it, or leave it there. So once the key is
   * in the box is asked. The others queued before it are then kept as they were; still there, or with nothing to say so, it is kept as
   * the box shows it, for the next message to send first. So it is with no key in, unasked: held back for good, though nothing was
   * stopped, it had every message after it wait for the person's hand.
   */
  private async letGoAtStop(state: InputState, agentId: string, current: () => boolean): Promise<boolean> {
    const left = this.deps.left!
    const now = this.deps.now ?? Date.now
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const text = state.teamUnread.at(-1)
    // Its own turn takes it off the list, begun by the person's Enter there, and so does another conversation.
    const stands = (): boolean => current() && text !== undefined && state.teamUnread.at(-1) === text
    let held: readonly string[] | null
    let since = now()
    do {
      await sleep(STOP_LOOK_MS)
      // Another Stop's key changes the box again.
      while (state.cancelling) {
        await new Promise<void>((resolve) => { state.afterCancel.writes.push(resolve) })
        since = now()
      }
      if (!stands()) return false
      if (!state.attempt?.keyIn) {
        // Nothing moved: it is alone in the box, and those queued before it wait in the engine still, for a later Stop to put back.
        state.teamUnread = state.teamUnread.slice(0, -1)
        left.back(state.teamSession!, [text!], text)
        return false
      }
      held = await left.holds(agentId, state.teamUnread)
      if (!stands()) return false
    } while (held?.length !== 0 && (state.cancelling || now() - since < (held ? STOP_DRAWN_MS : STOP_UNREAD_MS)))
    const gone = held?.length === 0
    state.teamUnread = gone ? state.teamUnread.slice(0, -1) : [...held ?? [text!]]
    left.back(state.teamSession!, state.teamUnread, text)
    return gone
  }

  private countWait(id: string, by: 1 | -1): void {
    const count = (this.waitingEngine.get(id) ?? 0) + by
    if (count > 0) this.waitingEngine.set(id, count)
    else this.waitingEngine.delete(id)
    if (count === (by > 0 ? 1 : 0)) this.deps.onWaitChanged?.(id)
  }

  /**
   * A paste the pane's control lease refused before a byte was written: the agent is there, but its
   * process is not yet the one the registry holds — a resume or restart moments ago, before the new
   * process was confirmed — or another writer holds the pane. Wait for the lease, up to
   * LEASE_WAIT_MS, rather than fail the message; nothing was written, so asking again can never type
   * it twice. Found end to end: a message sent as a resume was confirmed was refused 140 ms later and
   * lost, and a real engine takes seconds to confirm.
   *
   * An OpenClaw pane that cannot send the message yet ([OPENCLAW_NOT_READY]), and a box holding a person's draft a
   * delivery or a person's message from an app would be typed into ([BOX_NOT_EMPTY], said through [forBox]), are waited
   * for the same way, up to PANE_WAIT_MAX_MS, and for a first
   * task as long as it waits ([firstTaskEnded]): the binding pass bounds that. It is not read again while a command of
   * the pane's own is typed (`typeCommand`), which the message would run into in the box, nor while a first task an
   * earlier daemon typed awaits its turn ([adoptTypedFirstTask]), which it would go ahead of once that task's Enter empties
   * the box. A message typed once already and cleared ([clearRefused]) counts that wait from [firstPaste], a person's
   * message its wait for the box from what [forBox] says. While the
   * agent's first task goes first ([InputState.firstTaskAhead]), a message waiting for its pane gives way ([GAVE_WAY]): the
   * task's write is chained behind this one, so waiting here would hold it. So does a delivery waiting for a draft to leave
   * the box of an engine typed into [betweenTurns] only, once a turn begins: the person sent their draft, and the delivery
   * goes back to the queue, typed when that turn ends rather than into it.
   */
  private async injectWhenLeased(
    state: InputState,
    paste: () => Promise<boolean | TerminalActionResult>,
    current: () => boolean,
    held: () => boolean,
    firstPaste?: number,
    betweenTurns = false,
    behind?: (why: string) => void,
    forBox?: () => number,
  ): Promise<boolean | TerminalActionResult> {
    const now = this.deps.now ?? Date.now
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    let deadline = now() + LEASE_WAIT_MS
    const writing = state.underWay!
    const attempt = (): Promise<boolean | TerminalActionResult> => { state.attempt = {}; writing.step = 'waiting'; writing.typedInto = undefined; const tried = paste(); writing.paste = tried; return tried }
    const refused = (): TerminalActionResult => ({ state: 'failed', dispatch: 'not_started', reason: 'held' })
    if (held()) return refused()
    if (!current()) return { state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED }
    if (state.controlLocked || this.underStop(state)) {
      if (!await this.paneFree(state, current)) return { state: 'failed', dispatch: 'not_started', reason: TERMINAL_LEASE_REFUSED }
      if (held()) return refused()
      deadline = now() + LEASE_WAIT_MS
    }
    let delivery: boolean | TerminalActionResult
    state.pasting = true
    try { delivery = await attempt() } finally { state.pasting = false }
    let notReadySince = firstPaste
    const tell = onChange((why: string) => behind?.(why))
    try {
      for (;;) {
        if (behindLeft(delivery)) {
          delivery = await this.whileLeft(state, delivery, behindLeft, attempt,
            () => current() && !held() && !state.firstTaskAhead, tell)
          if (held()) return refused()
          if (!current()) break
          if (state.firstTaskAhead) return { state: 'failed', dispatch: 'not_started', reason: GAVE_WAY }
          // The lease's wait begins now: used up behind those words, one capture that failed refused the message.
          deadline = now() + LEASE_WAIT_MS
          continue
        }
        const notReady = paneNotReady(delivery) || boxNotEmpty(delivery)
        if (notReady) {
          // A person's message counts its wait for the box from when the box began to hold them, never before it was sent
          // nor through a turn it was queued behind (#6217): three over one draft end within three minutes of being sent.
          const box = boxNotEmpty(delivery) ? forBox?.() : undefined
          notReadySince ??= box ?? now()
          if (!state.firstTask && now() - notReadySince >= PANE_WAIT_MAX_MS) break
          // Said from its first not-ready answer until it is typed or given up, each read of the pane included: the binding
          // pass reads it once a pass, and a read caught between two said it no more.
          state.paneWait = true
          // The lease's wait begins after this one, as after words left in the box.
          deadline = now() + LEASE_WAIT_MS
        } else if (!leaseRefused(delivery) || now() >= deadline) break
        const typed = state.handTyped
        await sleep(notReady ? PANE_RETRY_MS : LEASE_RETRY_MS)
        if (held()) return refused()
        if (!current()) break
        if (notReady && (state.firstTaskAhead || (betweenTurns && state.turnOpen && boxNotEmpty(delivery)))) {
          return { state: 'failed', dispatch: 'not_started', reason: GAVE_WAY }
        }
        if (notReady && (state.controlLocked || state.awaitingFingerprint !== null)) continue
        // A key of the person's since: held, the one that empties the box would take the message out of it before its Enter (#6217).
        // Behind a Stop it is typed no more, and told so now.
        if (forBox && boxNotEmpty(delivery) && state.handTyped !== typed && writing.going()) continue
        if (state.controlLocked || this.underStop(state)) {
          // The wait for the pane is no part of the lease's.
          const waiting = now()
          if (!await this.paneFree(state, current)) break
          deadline += now() - waiting
          if (held()) return refused()
        }
        state.pasting = true
        try { delivery = await attempt() } finally { state.pasting = false }
      }
    } finally {
      state.paneWait = false
    }
    return delivery
  }

  /** A Stop's key goes in, which a person's write waits for; a teammate's is refused then, and its mailbox tries it again. */
  private underStop(state: InputState): boolean {
    return state.cancelling > 0 && !state.deliveryId?.startsWith('team:')
  }

  /**
   * Until no answer or other caller holds the pane and no Stop's key goes in, for a write about to type there (#6176): woken
   * as either ends, the agent is forgotten or the daemon stops. Whether the write goes on.
   */
  private async paneFree(state: InputState, current: () => boolean): Promise<boolean> {
    while ((state.controlLocked || this.underStop(state)) && current() && !this.stopping) {
      await new Promise<void>((resolve) => { state.wake = resolve })
      state.wake = undefined
    }
    return current() && !this.stopping
  }

  private state(sessionId: string): InputState {
    let value = this.states.get(sessionId)
    if (!value) {
      value = {
        teamUnread: [],
        typedUnread: [],
        turnOpen: false,
        awaitingFingerprint: null,
        awaitingContent: null,
        ahead: [],
        pastedAt: 0,
        lastPrompt: null,
        firstTask: false,
        paneWait: false,
        pasting: false,
        checking: false,
        draftTold: false,
        adopted: false,
        cleared: false,
        clearing: false,
        firstTaskAhead: false,
        firstTaskRow: null,
        firstTaskFingerprint: null,
        firstTaskDropped: false,
        controlLocked: false,
        cancelling: 0,
        afterCancel: { writes: [], sent: [] },
        settling: false,
        queue: [],
        held: [],
        dropped: [],
        timer: null,
        settleTimer: null,
        retries: 0,
        observes: 0,
        ambiguousDispatch: false,
      }
      this.states.set(sessionId, value)
    }
    return value
  }

  setTurnOpen(sessionId: string, open: boolean): void {
    this.state(sessionId).turnOpen = open
  }

  private delivery(sessionId: string, deliveryId: string | undefined, state: SessionInputDelivery['state'], reason?: string): void {
    if (deliveryId) this.deps.onDelivery?.({ sessionId, deliveryId, state, ...(reason ? { reason } : {}) })
  }

  private finishDelivery(sessionId: string, state: InputState, outcome: SessionInputDelivery['state'], reason?: string): void {
    const id = state.deliveryId
    state.deliveryId = undefined
    state.deliveryFingerprint = undefined
    this.delivery(sessionId, id, outcome, reason)
  }

  /**
   * The awaited person's message is settled as [outcome], told [words]: wherever its wait for a turn ends. It was typed, so
   * the app is never told it was refused, which has the person send it again; nor, while `ambiguousDispatch` stands, that it
   * was taken: its paste may not have gone in. [wentIn]: this ending shows its Enter went in, so a slash command, which starts
   * no turn to say so, was sent (`/clear`, `/model`). It is counted as [outcome] all the same.
   */
  private settle(state: InputState, outcome: MessageOutcome, words?: string, wentIn = false): void {
    const receipt = state.awaitingReceipt
    state.awaitingReceipt = undefined
    state.awaitingOver = undefined
    if (this.commandSent(state, wentIn)) receipt?.became?.('sent')
    // Nor one its engine may have refused at work ([awaitingRefusable]): an end before its box was judged says nothing of it.
    else if (outcome === 'not_submitted' || outcome === 'runtime_gone'
      || (outcome === 'taken' && (state.ambiguousDispatch || state.awaitingTypedOver || state.awaitingRefusable))) receipt?.became?.('unknown', NOT_CONFIRMED)
    receipt?.(outcome, words)
  }

  /** Whether the message awaited is a slash command that was sent ([settle]). */
  private commandSent(state: InputState, wentIn: boolean): boolean {
    return wentIn && !state.ambiguousDispatch && COMMAND.test(state.awaitingContent ?? '')
  }

  /**
   * A first task waits no more: its turn took it, the person stopped it, or the agent is gone. Nothing else ends its
   * wait, a message given up or a turn of other text included: the binding pass's bound fails the launch instead
   * (core/agents/bind.ts), so a task lost after it left its row is never read as idle with no ask. The agent's frame
   * says so (`onWaitChanged`).
   */
  private firstTaskEnded(sessionId: string, state: InputState): void {
    if (!state.firstTask) return
    state.firstTask = false
    state.cleared = false
    state.firstTaskAhead = false
    state.firstTaskRow = null
    state.firstTaskFingerprint = null
    this.deps.onWaitChanged?.(sessionId)
  }

  /** Revoke queued work only, and a write waiting for its pane, typed nowhere ([waitingUntyped]); a paste already in
   *  progress cannot be recalled. */
  cancelDelivery(deliveryId: string): boolean {
    for (const [sessionId, state] of this.states) {
      const held = state.held.findIndex((item) => item.deliveryId === deliveryId && !item.cancelled)
      if (held >= 0) {
        state.held[held].cancelled = true
        // Its callback still retains the content; cancellation must not allow unbounded pending writes.
        this.delivery(sessionId, deliveryId, 'rejected', 'cancelled')
        return true
      }
      const index = state.queue.findIndex((item) => item.deliveryId === deliveryId)
      if (index >= 0) {
        state.queue.splice(index, 1)
        this.delivery(sessionId, deliveryId, 'rejected', 'cancelled')
        return true
      }
      // Waiting for a person's draft to leave the box, or for an OpenClaw pane, it holds the write chain up to minutes:
      // taken back, its wait ends at its next read, which types nothing ([injectWhenLeased] `current`).
      if (state.deliveryId === deliveryId && !state.deliveryFingerprint && !state.typedHeld
        && (waitingUntyped(state) || (!state.writing && !state.awaitingFingerprint))) {
        state.cancelled = true
        this.finishDelivery(sessionId, state, 'rejected', 'cancelled')
        return true
      }
    }
    return false
  }

  /** [receipt]: what became of a person's message (one with no [deliveryId]). A copy of one not answered yet goes nowhere.
   *  [sender]: the app that sent it, when it marks its own puts; null for an app's `message` that marks none
   *  (core/input.ts `createMessageRequest`); absent for words the core sends itself, a turn or a delivery. */
  submit(sessionId: string, content: string, deliveryId?: string, receipt?: MessageReceipt, sender?: PutsFrom | null, pictures?: MessagePictures): void {
    const said = this.take(sessionId, receipt)
    if (said === null) return
    const sentAt = this.now()
    // An older app's message is typed into the box as it stands, as on 0.7.98: counted, once a message (#6217). Only an app's:
    // an experiment's turn is none.
    if (sender === null) console.log(`[inject] ${sid(sessionId)} hold · unsaid`)
    const from = sender ?? undefined
    // Behind a message waiting for the box, it waits too: said now, as it is sent (#6217).
    if (!deliveryId && this.states.get(sessionId)?.boxWait) this.toldWaiting(said)
    // Only now: a copy of one already sent was told so above, and never that it was not.
    if (this.stopping) {
      if (stopAnswers(deliveryId)) this.rejectHeldMessage(sessionId, deliveryId, said, 'restarting')
      return
    }
    // Sent after a Stop, it is work the person began: no Stop of theirs ends it.
    const pending = this.states.get(sessionId)
    if (pending) { pending.lateStop = undefined; pending.sends = (pending.sends ?? 0) + 1 }
    this.states.get(sessionId)?.wake?.()
    if (this.refuseHeldMessage(sessionId, deliveryId, said)) return
    // An agent changing host has no pane to type into until the move ends: the message waits, as itself, and
    // is submitted then, through every check `submitNow` makes, into the pane the row then names.
    const agentId = this.controlSession(sessionId)?.agentId
    const gate = this.deps.moveGate
    if (agentId && gate?.holding(agentId)) {
      const state = this.state(sessionId)
      const bytes = Buffer.byteLength(content, 'utf8')
      if (this.refusedFull(sessionId, state, bytes, deliveryId, said)) return
      console.log(`[inject] ${sid(sessionId)} held · the agent is changing host · depth=${state.held.length + 1}`)
      const item: HeldInput = { deliveryId, receipt: said, bytes, cancelled: false }
      state.held.push(item)
      gate.enqueue(agentId, async () => {
        removeHeld(state.held, item)
        if (item.cancelled || this.states.get(sessionId) !== state) return
        // One that waits for the box lets what was typed after it go on: it may be what empties the box (#6217).
        const waits = new Promise<void>((resolve) => {
          if (state.boxWait) resolve()
          else state.onBoxWait = resolve
        })
        await Promise.race([this.submitNow(sessionId, content, deliveryId, said, sentAt, from, pictures), waits])
        state.onBoxWait = undefined
      }, (why) => {
        removeHeld(state.held, item)
        if (!item.cancelled && this.states.get(sessionId) === state) {
          item.cancelled = true
          this.rejectHeldMessage(sessionId, deliveryId, said, why)
        }
      })
      return
    }
    void this.submitNow(sessionId, content, deliveryId, said, sentAt, from, pictures)
  }

  /**
   * `submit` past the move gate. Resolves once this message's write is done, or at once when it is queued
   * here or refused: the gate delivers what it held one at a time, and a keystroke held behind this message
   * must not land between its paste and its Enter.
   */
  private submitNow(sessionId: string, content: string, deliveryId?: string, said?: MessageReceipt, sentAt = this.now(), from?: PutsFrom, pictures?: MessagePictures): Promise<void> {
    if (this.refuseHeldMessage(sessionId, deliveryId, said)) return Promise.resolve()
    const session = this.controlSession(sessionId)
    if (!session) {
      said?.('agent_gone', GONE)
      this.delivery(sessionId, deliveryId, 'rejected', 'agent_gone')
      if (!deliveryId?.startsWith('team:')) this.deps.onError(sessionId, GONE)
      return Promise.resolve()
    }
    const state = this.state(sessionId)
    if (state.cancelling) {
      this.holdForCancel(sessionId, state, Buffer.byteLength(content, 'utf8'), deliveryId, said, 'sent',
        () => void this.submitNow(sessionId, content, deliveryId, said, sentAt, from, pictures))
      return Promise.resolve()
    }
    this.dropExpired(sessionId, state)
    // A delivery waits for another on its way, whatever the engine: the pane follows one at a time. An engine that takes
    // typing mid-turn takes a delivery then as it takes a person's message (#4836); every other waits for an idle pane.
    if (state.controlLocked || state.firstTaskAhead
      || (deliveryId && deliveryOnItsWay(state))
      || (!this.typesWhileBusy(session.engine) && (state.turnOpen || state.awaitingFingerprint || state.settling))) {
      console.log(`[inject] ${sid(sessionId)} queued · engine=${session.engine} · depth=${state.queue.length + 1}`)
      this.enqueue(sessionId, state, content, sentAt, deliveryId, said, from, pictures)
      return Promise.resolve()
    }
    this.delivery(sessionId, deliveryId, 'queued')
    if (state.writes && this.refusedFull(sessionId, state, Buffer.byteLength(content, 'utf8'), deliveryId, said)) return Promise.resolve()
    // One write at a time per agent, in the order the messages arrived. An engine whose policy says so takes
    // typing while a turn runs, so a message is not held for the turn — but two pastes into one pane at
    // once interleave: one message's text lands between another's paste and its Enter, and the engine
    // receives a single prompt made of both. Found end to end: five messages sent within 30 ms became
    // two turns, "one" and "three" run together and the rest, out of order. Each write starts with the
    // agent as it is by then, which a restart in between may have changed.
    // With nothing in flight the write starts at once, so a cancel or a control request that follows
    // the submit sees it, as before.
    return this.scheduleWrite(sessionId, content, sentAt, deliveryId, said, undefined, undefined, from, undefined, pictures)
  }

  /**
   * A message's write, behind the one under way. Counted against the queue's limits by the caller that took it: one
   * drained from the queue, or held for a cancel, is never refused here, which a queue over its limits by a first task
   * ([submitFirstTask]) or a message put back ([putBack]) would do, losing one already said to be on its way.
   * [firstPaste]: when a message typed again after it was cleared ([clearRefused]) was first pasted. [first]: the agent's
   * first task, which messages wait behind until its write starts. [sentAt]: when it was sent, and [from], the app that sent
   * it when it marks its own puts (#6217).
   */
  private scheduleWrite(sessionId: string, content: string, sentAt: number, deliveryId?: string, receipt?: MessageReceipt, firstPaste?: number, first?: true,
    from?: PutsFrom, heard?: BoxVerdict, pictures?: MessagePictures): Promise<void> {
    const state = this.state(sessionId)
    let pending: HeldInput | undefined
    if (state.writes) {
      pending = { deliveryId, receipt, bytes: Buffer.byteLength(content, 'utf8'), cancelled: false, write: true, first }
      state.held.push(pending)
    }
    const write = (): Promise<void> => {
      if (pending) {
        removeHeld(state.held, pending)
        if (pending.cancelled) return Promise.resolve()
      }
      if (this.states.get(sessionId) !== state) return Promise.resolve()
      if (this.refuseHeldMessage(sessionId, deliveryId, receipt)) return Promise.resolve()
      // On its way before a cancel began, its turn to be typed came while its key is: it goes on after it, on an engine
      // whose box is not read. On any other it was dropped as the cancel began ([dropWaiting]).
      if (state.cancelling) {
        this.holdForCancel(sessionId, state, pending?.bytes ?? Buffer.byteLength(content, 'utf8'), deliveryId, receipt, 'writes',
          () => void this.scheduleWrite(sessionId, content, sentAt, deliveryId, receipt, firstPaste, first, from, heard, pictures), first)
        return Promise.resolve()
      }
      if (first) {
        state.firstTaskAhead = false
        // Done with before its write started (stopped, say): never typed, and its row lets it go.
        if (state.firstTaskDropped) {
          state.firstTaskDropped = false
          this.deps.onFirstTaskTaken?.(sessionId)
          return Promise.resolve()
        }
      }
      const current = this.controlSession(sessionId)
      if (!current) {
        this.delivery(sessionId, deliveryId, 'rejected', 'agent_gone')
        receipt?.('agent_gone', GONE)
        if (!deliveryId?.startsWith('team:')) this.deps.onError(sessionId, GONE)
        return Promise.resolve()
      }
      state.underWay = { session: current, content, deliveryId, receipt, first, sentAt, from, heard, pictures, going: this.going(current.agentId), step: 'waiting' }
      return this.inject(sessionId, current, content, deliveryId, receipt, firstPaste)
    }
    const running = state.writes ? state.writes.then(write, write) : write()
    const clear = (): void => {
      state.underWay = undefined
      this.forgotten.delete(state)
      if (state.writes === settled) state.writes = undefined
    }
    const settled = running.then(clear, clear)
    state.writes = settled
    return settled
  }

  /** Reserve this pane for a short native control interaction such as `/model`. */
  /**
   * Take the terminal for a write that is not a new message.
   *
   * `forAnswer` exists because an engine's ask-the-user dialog opens INSIDE its turn — claude, agy and
   * every other engine with a question tool — so the `turnOpen` guard, which is there to stop an
   * INJECTED message colliding with a running turn, also blocked the one write that is only ever valid
   * during a turn. Measured on both claude and agy: the device's answer arrived, was refused here, and
   * the pane sat on the dialog looking like a hung agent, with nothing logged.
   *
   * Every other guard still applies: another writer holding the lock, a submit awaiting confirmation, a
   * settling turn all still refuse. Queued messages refuse everything but an answer: they wait for the turn, and the turn for
   * it (#6068). Anything else they let by only while the message ahead of them waits for its pane to be able to send
   * (`paneWait`), or a first task not typing yet does ([heldBehindFirstTask]), typed nowhere yet. None once the daemon stops, an
   * answer included: a paste may be under way, and what waited is answered as never typed.
   *
   * `duringTurn`: a Device's message to an engine that takes typing mid-turn. The turn doesn't block it, those before it do.
   */
  acquireControl(sessionId: string, opts?: { forAnswer?: boolean; duringTurn?: boolean }): (() => void) | null {
    if (this.stopping) return null
    const session = this.controlSession(sessionId)
    if (!session) return null
    // Not while the agent changes host: what the holder typed would reach the pane being replaced. Refused
    // as a busy pane is, so the caller asks again (device input every 100 ms) and gets it after the move.
    const gate = this.deps.moveGate
    if (gate?.holding(session.agentId)) {
      gate.touch(session.agentId)
      return null
    }
    const state = this.state(sessionId)
    this.dropExpired(sessionId, state)
    const turnBlocks = state.turnOpen && !opts?.forAnswer && !opts?.duringTurn
    const queued = !opts?.forAnswer && state.queue.length > 0 && !waitingUntyped(state) && !heldBehindFirstTask(state)
    // An answer waits only for what is in the pane now, never for a message typed that waits for a turn of its own: that
    // turn may wait for the answer (#6176).
    const typing = opts?.forAnswer ? state.pasting || state.checking : state.awaitingFingerprint !== null
    if (state.controlLocked || state.cancelling || turnBlocks || typing || state.settling || queued) return null
    state.controlLocked = true
    let released = false
    return () => {
      if (released) return
      released = true
      state.controlLocked = false
      this.lookBackWhenFree(sessionId, state)
      // A write waiting for the pane looks again ([paneFree]), the daemon stopping meanwhile too: [drainOne] wakes it only
      // while the agent is known.
      state.wake?.()
      if (this.states.get(sessionId) !== state) return
      this.drainOne(sessionId, state)
    }
  }

  /**
   * Types [line] and its Enter, a command of the engine's own (OpenClaw's `/session <key>`), into [id]'s pane through
   * `injectCommand`, under the pane's write lock, only while nothing typed is pending for the pane: no message awaiting
   * confirmation or being written, none queued, no caller holding it, no turn open. A message waiting for the pane to
   * be able to send, and those queued behind it or behind a first task not typing yet, are typed nowhere yet: the command
   * is what lets the pane send them.
   * Held as a control is, so a message sent meanwhile waits for it. `refused`: nothing of it was written, so it may be asked
   * for again at once; `unsure`: some of it may have been.
   */
  async typeCommand(id: string, line: string): Promise<'typed' | 'refused' | 'unsure'> {
    const session = this.controlSession(id)
    const state = this.states.get(id)
    const injectCommand = this.deps.injectCommand
    if (!session || !injectCommand || (state?.writes && !waitingUntyped(state))) return 'refused'
    const release = this.acquireControl(id)
    if (!release) return 'refused'
    try {
      const delivery = await injectCommand(session.agentId, line, () => !this.stopping)
      if (typeof delivery === 'boolean') return delivery ? 'typed' : 'unsure'
      return delivery.state === 'succeeded' ? 'typed' : delivery.dispatch === 'not_started' ? 'refused' : 'unsure'
    } catch {
      return 'unsure'
    } finally {
      release()
    }
  }

  /** Whether a caller holds this pane (`acquireControl`): a question being answered, a sequence of keys. */
  controlHeld(sessionId: string): boolean {
    return this.states.get(sessionId)?.controlLocked === true
  }

  /**
   * Whether anything that passed the gate is still on its way into [agentId]'s pane: a message being typed, or typed and not
   * taken yet, whose Enter is pressed again; a cancel's key, or a message one holds; a caller's control. A hold counts only
   * what comes after it, so a restart into another home asks this before it stops the engine under any of them.
   */
  underWay(agentId: string): boolean {
    return this.statesOf(agentId).some(([, state]) => state.writes !== undefined || state.held.length > 0
      || state.cancelling > 0 || state.controlLocked || state.awaitingFingerprint !== null)
  }

  /** Whether something is being typed into [agentId]'s pane: not what waits its turn there, or to be asked for again with
   *  nothing of it typed, nor what was typed and awaits the turn that takes it, as a message does that a busy Claude Code
   *  keeps for the next one (#6398). A message is in once an engine that says so took it ([promptTaken]), 3 s at most. */
  typing(agentId: string): boolean {
    const now = Date.now()
    return this.statesOf(agentId).some(([, state]) => state.pasting
      || (state.writing === true && !state.paneWait && state.underWay?.step !== 'waiting')
      || now - (state.untaken?.at(-1) ?? -Infinity) < UNTAKEN_MAX_MS)
  }

  /** [agentId]'s engine said it took a prompt: the oldest message typed that waits for that word, whoever's the prompt. */
  promptTaken(agentId: string): void {
    const now = Date.now(), alive = (at: number): boolean => now - at < UNTAKEN_MAX_MS
    const state = this.statesOf(agentId).find(([, state]) => state.untaken?.some(alive))?.[1], untaken = state?.untaken
    // Oldest first: those over their 3 s are the first, and the next is the one that was taken.
    while (untaken?.length && !alive(untaken.shift()!));
    if (state && !untaken!.some(alive)) this.wordSaid(state, true)
  }

  /** [agentId]'s engine is being stopped: the message typed into its running turn that it has not said it took is not
   *  confirmed, as one it never started a turn for (#6398). */
  engineEnds(agentId: string): void {
    for (const [, state] of this.statesOf(agentId)) this.wordSaid(state, false)
  }

  /** [tell]s whether the message typed last into a running turn was taken: once its engine says so, false if the engine is
   *  stopped first, and taken as before [UNTAKEN_MAX_MS] after its Enter (its hooks off, or slow); at once for an engine
   *  that says nothing, or said it already. One waiting before it is taken, as the one before this one. Each message comes
   *  here once: one with a delivery id, its receipt too, by its delivery's path, and one without by the person's ([inject]).
   *  Answers whether it is awaited. */
  private onWord(state: InputState, tell: (taken: boolean) => void): boolean {
    const left = UNTAKEN_MAX_MS - (Date.now() - (state.untaken?.at(-1) ?? -Infinity))
    this.wordSaid(state, true)
    if (left > 0) state.word = { tell, timer: setTimeout(() => this.wordSaid(state, true), left) }
    else tell(true)
    return left > 0
  }

  private wordSaid(state: InputState, taken: boolean): void {
    const word = state.word
    state.word = undefined
    if (word) { clearTimeout(word.timer); word.tell(taken) }
  }

  /** Whether a message typed into this pane awaits the turn that confirms it. */
  awaitingConfirmation(id: string): boolean {
    return this.states.get(id)?.awaitingFingerprint != null
  }

  /** Whether a message waits, typed nowhere, for its OpenClaw pane to be able to send ([OPENCLAW_NOT_READY]). */
  waitsForPane(id: string): boolean {
    return this.states.get(id)?.paneWait === true
  }

  onTurnStarted(sessionId: string, userMessage: string): void {
    const state = this.state(sessionId)
    // The person sent what was in the box: a wait for it begins again, no words a Stop put back are in it as they were, and
    // whose marked puts are in it starts again (#6217). Not at a turn of a message typed here, the engine's queue's say: its
    // Enter emptied the box ([typedInto]), and what came in since stays.
    state.boxSince = undefined
    // Nor at the late start of the turn the last Stop ended before its start was told ([lateStart]), of the words it put back:
    // the Stop came before its first word (Claude Code tells a start about 0.2 s after the Enter), and they stand in the box as
    // it put them.
    const kept = state.appBack?.lateStart
    const back = kept && kept.starts === (state.starts ?? 0) && this.now() <= kept.until ? state.appBack : undefined
    const backs = (prompt: string): boolean => back?.words.some(({ text }) => turnKey(text) === turnKey(prompt)) === true
    const backNow = backs(userMessage)
    const session = this.controlSession(sessionId)
    const engineReads = !!session && !!this.deps.submission.policy(session.engine)
    // Unwrapped, it may be theirs still: kept until the engine's code says ([unwrapping]).
    if (!backNow && !(back && engineReads)) state.appBack = undefined
    const here = this.typedHere(state), begun = state.begun, before = state.puts, start = state.starts = (state.starts ?? 0) + 1
    const reset = here(userMessage) || backNow ? undefined : state.puts = { handTyped: state.handTyped }
    const recorded = state.recorded = { fingerprint: fingerprint(userMessage), quiet: true }
    if (begun && turnKey(begun.text) !== turnKey(userMessage)) state.begun = undefined
    // A turn of other words is the person's: the Stop's late key is for the message it found sent and not started.
    const late = state.lateStop
    state.lateStop = undefined
    state.ctrlC = undefined
    if (late && this.now() <= late.until) void this.lateStop(sessionId, state, late, userMessage)
    // An exact echo of the typed prompt needs no reading. Anything else is, for an engine whose own code
    // reads its submissions, that engine's to unwrap (Claude Code 2.1.283 records a bracketed paste inside
    // an envelope of its own), and is settled once it has; every other engine's record is compared whole.
    const observedFingerprint = fingerprint(userMessage)
    // The engine's reading of the record, asked once a turn, by the first that needs it.
    let reading: Promise<string | null> | undefined
    const unwrapped = (): Promise<string | null> => reading ??= session ? this.typedText(session, userMessage) : Promise.resolve(null)
    // Unwrapped, the turn may be of a message typed here after all, as [unreadRead] reads it: the record is kept as it was, with
    // the puts told meanwhile, and so is the open turn's prompt, unless something newer took their place. A marked message's
    // verdict waits for that ([unwrapping]).
    if (engineReads && (reset || state.begun !== begun || (back && !backNow))) {
      const settled = unwrapped().then((typed) => {
        // What the last Stop put back stays for a turn of them, its record holding them as read, and goes at any other. A later
        // turn's start says so itself.
        if (back && !backNow && state.appBack === back && state.starts === start) {
          if (typed === null || !backs(typed)) state.appBack = undefined
          else if (state.recorded === recorded) recorded.fingerprint = fingerprint(typed)
        }
        if (!typed || typed === userMessage) return
        if (reset && state.puts === reset && (here(typed) || backs(typed))) state.puts = before && joinPuts(before, reset)
        if (begun && state.begun === undefined && state.starts === start && turnKey(begun.text) === turnKey(typed)) {
          state.begun = begun
          // Claude Code records a bracketed paste in an envelope of its own: the turn is theirs once its payload reads as them, and
          // its record holds that payload, which a Stop may put back (#6252).
          if (state.recorded === recorded) recorded.fingerprint = fingerprint(typed)
        }
      }).finally(() => { if (state.unwrapping === settled) state.unwrapping = undefined })
      state.unwrapping = settled
    }
    if (state.deliveryId && state.writing) state.observedStart = userMessage
    else if (state.deliveryId && state.deliveryFingerprint) {
      const expected = state.deliveryFingerprint
      if (expected === observedFingerprint || !engineReads) {
        this.finishDelivery(sessionId, state, expected === observedFingerprint ? 'started' : 'unknown',
          expected === observedFingerprint ? undefined : 'prompt_mismatch')
      } else {
        // Taken off the pane's state now, as a settled delivery is, so a write that follows never waits on
        // the reading; only what is said of this delivery waits for it.
        const deliveryId = state.deliveryId
        state.deliveryId = undefined
        state.deliveryFingerprint = undefined
        void unwrapped().then((typed) => typed && fingerprint(typed)).then(typed => this.delivery(sessionId, deliveryId,
          typed === expected ? 'started' : 'unknown', typed === expected ? undefined : 'prompt_mismatch'))
      }
    }
    if (state.settleTimer) clearTimeout(state.settleTimer)
    state.settleTimer = null
    state.settling = false
    state.turnOpen = true
    state.draftTold = false
    state.lastPrompt = userMessage
    // The row keeps a typed first task until a turn takes it (lib/registry.ts `firstTaskTyped`): this is that turn when it is
    // the task's text. Another's, a message ahead of it say, takes nothing.
    if (state.firstTask && state.firstTaskFingerprint === turnKey(userMessage)) {
      this.deps.onFirstTaskTaken?.(sessionId)
      this.firstTaskEnded(sessionId, state)
    }
    // Cursor does not clear its composer when it accepts a prompt: the submitted text stays on the "→"
    // line for the whole turn and long after it, so the terminal reads as if the question is still
    // waiting to be sent. Clearing before the NEXT paste (see inject) stops the two from running
    // together, but leaves that stale copy on screen in the meantime. Drop it as soon as the turn is
    // confirmed started.
    void this.clearCursorEcho(sessionId, userMessage)
    // Words left in the box that this turn may be of: not while a later message awaits its own, which may read the same.
    if (session && !state.awaitingFingerprint) void this.deps.left?.turnStarted(session.agentId, userMessage)
    if (session && state.teamUnread.length) void this.teamRead(state, userMessage, unwrapped)
    if (session && state.typedUnread.length) void this.unreadRead(state, userMessage, unwrapped)
    if (state.awaitingFingerprint) {
      const expected = state.awaitingFingerprint
      const content = state.awaitingContent!, pictures = state.awaitingPictures
      const receipt = state.awaitingReceipt
      // With another typed ahead of it whose turn was not seen, that draft may have gone with that one.
      const refusable = state.awaitingRefusable === true
      const over = state.ahead.length ? undefined : state.awaitingOver, typedOver = state.awaitingTypedOver, alone = state.awaitingAlone && !typedOver && !refusable
      state.awaitingReceipt = undefined
      state.awaitingOver = undefined
      // One whose paste only may have gone in, or typed over, or into an engine that takes none while a turn runs, may be nowhere.
      const ahead = session && this.typesWhileBusy(session.engine) && !state.ambiguousDispatch && !typedOver && !refusable ? state.ahead : []
      const behind = (sent: boolean): void => {
        if (sent) receipt?.became?.('sent')
        receipt?.('prompt_mismatch')
      }
      const began = (typed: string | null): void => {
        if (typed === expected || picturesTurn(userMessage, content, pictures)) { receipt?.('started'); return }
        console.warn(`[inject] ${sessionId.slice(0, 8)} observed a different terminal prompt while awaiting submit`)
        // Typed alone, or into the turn of the one ahead of it, or its box already held a picture or a draft, sent with it.
        if (alone || (typed !== null && ahead.includes(typed)) || sentBehind(userMessage, content, pictures)) behind(true)
        else if (session && over !== undefined) void this.sentOver(session, over, userMessage, content, pictures).then(behind)
        else behind(false)
      }
      // Typed into the app's own words it read in the box: the turn of them joined is its own (#6217).
      const joined = state.awaitingJoined
      const ownTurn = (typed: string | null): boolean => joined !== undefined && typed !== null && turnKey(typed) === joined
      if (ownTurn(userMessage)) began(expected)
      else if (engineReads && expected !== observedFingerprint && !ahead.includes(observedFingerprint)) {
        void unwrapped().then((typed) => began(ownTurn(typed) ? expected : typed && fingerprint(typed)))
      } else began(observedFingerprint)
      state.awaitingFingerprint = null
      state.awaitingContent = null
      state.retries = 0
      state.observes = 0
      state.ambiguousDispatch = false
      if (state.timer) clearTimeout(state.timer)
      state.timer = null
    } else state.observedStart = userMessage
    state.ahead = []
    this.drainOne(sessionId, state)
  }

  /**
   * Whether a turn's [prompt] is the message [sent] behind the draft its box held: [over], the pane as read right before the
   * paste, shows exactly what stands before it (#6124). Proof enough for a short message, or one with no blank before it.
   */
  private async sentOver(session: RegisteredSession, over: string, prompt: string, sent: string, pictures?: number): Promise<boolean> {
    const draft = heldBefore(prompt, sent, pictures)
    if (!draft || !draftShown(over, draft)) return false
    return (await this.deps.submission.read(session, over, draft).catch(() => null))?.box === 'own'
  }

  /** The prompt of the turn seen start while [content] was written ([InputState.observedStart]), as recorded or as the engine
   *  unwraps the record, and that start's [InputState.recorded], when that turn is its own: of its words, or of the app's own it
   *  was typed into, [joined] ([turnKey]), or with its [pictures] ([picturesTurn]). */
  private async startedAs(session: RegisteredSession, state: InputState, content: string, joined: string | undefined,
    pictures?: number): Promise<{ prompt: string; recorded: InputState['recorded'] } | undefined> {
    const own = (typed: string | null): boolean => typed !== null && (fingerprint(typed) === fingerprint(content) || picturesTurn(typed, content, pictures)
      || (joined !== undefined && turnKey(typed) === joined))
    // A turn seen start while the reading is asked replaces the one read: awaitingFingerprint is not set yet, so onTurnStarted
    // only notes it here ([observedStart]), and it is read next. Each pass is a turn that started, so they are few.
    for (let seen = state.observedStart; seen !== undefined; seen = state.observedStart) {
      const { recorded } = state
      if (own(seen)) return { prompt: seen, recorded }
      if (!this.deps.submission.policy(session.engine)) return undefined
      const typed = await this.typedText(session, seen)
      if (state.observedStart === seen) return typed !== null && own(typed) ? { prompt: typed, recorded } : undefined
    }
    return undefined
  }

  /**
   * The [fingerprint] of the prompt typed, from a turn's prompt as the engine recorded it: of the part of the record the
   * engine says is the typed text. Null, which matches none, with no reading.
   */
  private async typedPrint(session: RegisteredSession, recorded: string): Promise<string | null> {
    const typed = await this.typedText(session, recorded)
    return typed && fingerprint(typed)
  }

  /** The part of a turn's prompt as recorded that the engine says is the typed text; null with no reading. */
  private async typedText(session: RegisteredSession, recorded: string): Promise<string | null> {
    const span = await this.deps.submission.echo(session, recorded).catch(() => null)
    return span && recorded.slice(span.start, span.end)
  }

  /** A turn began with [prompt]: a teammate's words it is of were read, and so were those before them. Some engines read all
   *  that waits as one prompt, joined by a newline. Of two that differ in their spaces alone ([turnKey]) it is the first's, as
   *  they are read in order. */
  private async teamRead(state: InputState, prompt: string, unwrapped: () => Promise<string | null>): Promise<void> {
    const read = (text: string): boolean => {
      const is = turnKey(text)
      const last = state.teamUnread.findIndex((own, i) => is === turnKey(own) || is === turnKey(state.teamUnread.slice(0, i + 1).join('\n')))
      state.teamUnread = state.teamUnread.slice(last + 1)
      return last >= 0
    }
    if (read(prompt)) return
    const typed = await unwrapped()
    if (typed !== null) read(typed)
  }

  /** [content] was typed: into a running turn of an engine that queues it, it waits there, after those before it; else it began a turn
   *  of its own, and nothing waits. */
  private typedInto(state: InputState, session: RegisteredSession, text: string, app: boolean, putsAt?: number, receipts: readonly MessageReceipt[] = []): void {
    // One its engine may refuse at work is in no queue of that turn, nor begins one: its box is read for it ([inTurn]).
    const refusable = state.turnOpen && this.refusedWhileBusy(session.engine, text)
    const queued = state.turnOpen && this.typesWhileBusy(session.engine) && !refusable
    // Its Enter took the box's words with it: whose marked puts are in it starts again (#6217), with those told since its
    // write read the box ([putsAt]), which may land after the Enter.
    const since = putsAt !== undefined && state.putsSince?.at === putsAt ? state.putsSince : undefined
    state.puts = { handTyped: state.handTyped, ...since?.by !== undefined && { by: since.by }, ...since?.mixed && { mixed: true } }
    state.putsSince = undefined
    if (!refusable) state.typedUnread = queued ? [...state.typedUnread, { text, app, receipts }].slice(-MAX_QUEUE_ITEMS) : []
    if (!queued && !refusable) state.begun = { text, app, receipts }
    state.typedIn = { sessionId: session.sessionId, processIdentity: structuredClone(session.processIdentity) }
    if (this.deps.submission.policy(session.engine)?.takesByPromptHook && (state.untaken ??= []).push(Date.now()) > MAX_QUEUE_ITEMS) state.untaken.shift()
  }

  /** A turn began with [prompt]: the messages typed it is of were read, and so were those before them ([teamRead]). */
  private async unreadRead(state: InputState, prompt: string, unwrapped: () => Promise<string | null>): Promise<void> {
    let read = this.readUnread(state, prompt)
    if (!read) {
      const typed = await unwrapped()
      read = typed === null ? null : this.readUnread(state, typed)
    }
    // Told so already, but for one the person typed over ([settle]).
    for (const receipt of read ?? []) receipt.became?.('sent')
  }

  /** A turn of [text] began: the messages typed it is of, and those before them, are read; it is begun by them ([begun]). Kept
   *  and answered: the receipts of those it is of, one alone or all, joined; one before it may never have gone in. Null, it is
   *  of none. */
  private readUnread(state: InputState, text: string): MessageReceipt[] | null {
    const is = turnKey(text)
    const last = state.typedUnread.findIndex(({ text: own }, i) => is === turnKey(own)
      || is === turnKey(state.typedUnread.slice(0, i + 1).map((typed) => typed.text).join('\n')))
    const taken = state.typedUnread.slice(0, last + 1)
    state.typedUnread = state.typedUnread.slice(last + 1)
    if (!taken.length) return null
    const receipts = receiptsOf(is === turnKey(taken[last]!.text) ? taken.slice(last) : taken)
    state.begun = { text, app: taken.every((typed) => typed.app), receipts }
    return receipts
  }

  /** The app's own words that may stand in the box, each alone, from the same process and conversation: what the last Stop put
   *  back ([appBack]), the app's messages the engine queued and no turn read, joined as engines join them, and the open turn's
   *  prompt when an app sent it ([begun]). No key typed since makes them anyone else's: a box read exactly as one of them is the
   *  proof, whatever key put them back (#6217). At most 4. */
  private ownWords(state: InputState, session: RegisteredSession): OwnWords[] {
    const here = (at?: Pick<RegisteredSession, 'sessionId' | 'processIdentity'>): boolean => !!at && at.sessionId === session.sessionId
      && ((!at.processIdentity && !session.processIdentity) || sameProcessIdentity(at.processIdentity, session.processIdentity))
    const words = here(state.appBack?.session) ? [...state.appBack!.words] : []
    if (here(state.typedIn)) {
      const queue = state.typedUnread
      if (queue.length && queue.every((typed) => typed.app)) words.push({ text: queue.map((typed) => typed.text).join('\n'), receipts: receiptsOf(queue) })
      if (state.begun?.app) words.push({ text: state.begun.text, receipts: state.begun.receipts ?? [] })
    }
    // The same words twice are one in the box, which tells each of their messages.
    return words.flatMap((own, i) => {
      const first = words.findIndex((other) => other.text === own.text)
      if (first !== i) return []
      const same = words.filter((other) => other.text === own.text)
      return [same.length === 1 ? own : { text: own.text, receipts: [...new Set(same.flatMap((other) => other.receipts))] }]
    })
  }

  /** What the last Stop put back of the person's own, while it may still be in the box as it put it ([appBack]), for their next
   *  message to take the place of its prompt: no key on the computer since (#6252). */
  private appBackFor(state: InputState, session: RegisteredSession): InputState['appBack'] {
    const back = state.appBack
    if (!back || back.handTyped !== state.handTyped || back.session.sessionId !== session.sessionId
      || !((!back.session.processIdentity && !session.processIdentity) || sameProcessIdentity(back.session.processIdentity, session.processIdentity))) return undefined
    return back
  }

  /** The prompt the last Stop put back, which the person's next message may take the place of: on an engine that can clear its
   *  box, only while the turn's record holds exactly it and nothing after it (#6252). Words cleared from the box live on only in
   *  the chat, which shows that record. */
  private replaceable(state: InputState, session: RegisteredSession): string | undefined {
    const replace = this.appBackFor(state, session)?.replace
    const { recorded } = state
    if (!replace || !this.deps.submission.policy(session.engine)?.clearKeys || !recorded?.quiet || recorded.fingerprint !== fingerprint(replace)) return undefined
    return replace
  }

  /** The prompt a Stop put back, for the person's next message to take the place of ([Replace]). At once, but for a prompt it
   *  may take the place of: every message is written through here, and a wait for nothing cost each one its continuations. */
  private backOf(id: string, state: InputState, session: RegisteredSession): Promise<Replace | undefined> | undefined {
    const put = state.appBack, back = this.appBackFor(state, session)
    if (put && !back && (put.replace || put.why)) this.notReplaced(id, put, put.handTyped !== state.handTyped ? 'typed since' : 'another process')
    if (!back) return undefined
    if (back.why) this.notReplaced(id, back, back.why)
    return back.replace && this.deps.submission.policy(session.engine)?.clearKeys ? this.replaceBack(id, state, session) : undefined
  }

  /** Why the prompt a Stop put back is not cleared, said once, with no word of it: it goes with the next message, as #6217 has it. */
  private notReplaced(id: string, back: NonNullable<InputState['appBack']>, why: string, warn = false): void {
    back.replace = undefined
    back.why = undefined
    console[warn ? 'warn' : 'log'](`[inject] ${sid(id)} not replaced · ${why}`)
  }

  /** The prompt a Stop put back, for the next message to take the place of: its record read first, within [RECORD_READ_MS], or
   *  nothing is cleared. */
  private async replaceBack(id: string, state: InputState, session: RegisteredSession): Promise<Replace | undefined> {
    const put = (): NonNullable<InputState['appBack']> | undefined => this.appBackFor(state, session)
    if (this.deps.drain) {
      let timer: NodeJS.Timeout | undefined
      const read = await Promise.race([this.deps.drain(session.sessionId).then(() => true, () => false),
        new Promise<false>((settle) => { timer = setTimeout(settle, RECORD_READ_MS, false) })]).finally(() => clearTimeout(timer))
      const unread = put()
      if (!read && unread) this.notReplaced(id, unread, 'record unread', true)
      if (!read) return undefined
    }
    const { recorded } = state, text = this.replaceable(state, session), was = put()
    if (!text) {
      if (was?.replace) this.notReplaced(id, was, recorded?.fingerprint !== fingerprint(was.replace) ? 'record differs' : 'record answered')
      return undefined
    }
    // Looked at once. Read otherwise, the words are as #6217 has them; after the keys, what is left there is the person's to
    // clear, and nothing is typed on it or pressed again.
    // The messages the words are of, told they are stopped once the keys leave the box empty ([Replace.cleared]).
    const receipts = [...was?.words.find((own) => own.text === text)?.receipts ?? []]
    // A put since, another app's or its own, may be in the box behind the words: no key goes on them then.
    const told = state.putsTold ?? 0
    return { text, still: () => (state.putsTold ?? 0) === told && this.replaceable(state, session) === text, used: (pressed) => {
      if (state.appBack?.replace !== text) return
      if (pressed) state.appBack = undefined
      else state.appBack.replace = undefined
    }, cleared: () => { for (const receipt of receipts.splice(0)) receipt.became?.('stopped') } }
  }

  /** A Stop's key is in: what a teammate typed and was not seen read may be in the box, for the next message to send first. While one
   *  is there whose Enter never went in, its own write asks the box first ([letGoAtStop]). */
  private teamBack(state: InputState): void {
    const { teamSession: session, teamUnread: texts } = state, { left } = this.deps
    if (!left || !session || !texts.length) return
    if (fromTeammate(state.deliveryId) && left.has(session.agentId) && !left.entered(session.agentId)) return
    left.back(session, texts)
  }

  /**
   * Remove Cursor's leftover copy of a just-submitted prompt from its composer.
   *
   * Guarded by a pane read on purpose: it only sends the clear when the composer holds the exact text we
   * submitted and nothing else. A C-u over more would delete a follow-up the user had already started typing
   * in the terminal during the turn, onto the echo or in its place: their keystrokes, not ours (#4850).
   */
  private async clearCursorEcho(sessionId: string, userMessage: string): Promise<void> {
    const session = this.controlSession(sessionId)
    if (session?.engine !== 'cursor' || !this.deps.capture) return
    try {
      const capture = await this.deps.capture(session.agentId)
      if (!capture || !cursorComposerEchoes(capture, userMessage)) return
      await this.key(session.agentId, 'C-u')
      console.log(`[inject] ${sid(sessionId)} cleared the echoed prompt from the Cursor composer`)
    } catch {
      /* best-effort cosmetics — never let this break the turn */
    }
  }

  /** [wentIn] as [settle] takes it: a turn's end alone shows nothing of what was typed since. [aborted]: the turn was ended, by
   *  a Stop, a No or an Esc. */
  onTurnEnded(sessionId: string, wentIn = false, aborted = false): void {
    const state = this.state(sessionId), session = this.controlSession(sessionId)
    // A command its engine may have refused at work was never that turn's: its box is still read for it, as at rest ([inTurn]).
    // Not where its Enter is known to have gone in ([wentIn]: another conversation since).
    const boxRead = !aborted && !wentIn && state.turnOpen && !!state.awaitingFingerprint && !!session && !this.inTurn(session, state)
    if (!state.dispatching && !boxRead) this.finishDelivery(sessionId, state, 'unknown', 'turn_ended_without_start')
    // Typed while a turn ran, the engine holds it as that turn's follow-up; otherwise no turn was seen for it. One an engine
    // puts back in its box as the turn is ended is told so once it shows there ([lookBack]).
    const back = aborted ? this.typedBack(sessionId, state) : undefined
    if (back) { state.awaitingReceipt = undefined; state.awaitingOver = undefined }
    else if (!boxRead) this.settle(state, state.turnOpen ? 'taken' : 'turn_ended', undefined, wentIn)
    state.turnOpen = false
    state.ends = (state.ends ?? 0) + 1
    if (state.ctrlC === 'unproved') state.ctrlC = undefined
    state.ahead = []
    if (aborted) { this.wordsMayBeBack(state); this.lookSoon(session?.agentId ?? sessionId) }
    if (!boxRead) {
      state.awaitingFingerprint = null
      state.awaitingContent = null
      state.retries = 0
      state.observes = 0
      state.ambiguousDispatch = false
      if (state.timer) clearTimeout(state.timer)
      state.timer = null
    }
    if (back) {
      state.backLook = back
      this.lookBackWhenFree(sessionId, state)
      if (state.backLook) return
    }
    if (session?.engine === 'cursor') {
      // Cursor's stop hook can arrive just before its TUI has returned to the idle composer. A prompt
      // injected in that short window becomes a follow-up; Enter retries then enqueue it repeatedly.
      state.settling = true
      if (state.settleTimer) clearTimeout(state.settleTimer)
      state.settleTimer = setTimeout(() => {
        state.settleTimer = null
        state.settling = false
        this.drainOne(sessionId, state)
      }, CURSOR_TURN_SETTLE_MS)
      return
    }
    this.drainOne(sessionId, state)
  }

  /** What [state]'s turn, ended by an answer, may have put back in the box: only on an engine whose policy says so, for a message
   *  of ours typed into it and not seen as a turn of its own, and not while a Stop settles it or the next message is pasted. */
  private typedBack(sessionId: string, state: InputState): BackLook | undefined {
    const session = this.controlSession(sessionId)
    if (!session || !state.turnOpen || state.cancelling || state.pasting || !this.deps.submission.policy(session.engine)?.abortGivesBack) return undefined
    const person = state.awaitingContent !== null && !fromTeammate(state.deliveryId) ? state.awaitingContent : null
    if (person === null && !state.teamUnread.length) return undefined
    return { session, person, receipt: state.awaitingReceipt, typedOver: state.awaitingTypedOver, refusable: state.awaitingRefusable, typedIn: state.awaitingIn, team: [...state.teamUnread], handTyped: state.handTyped,
      going: this.going(session.agentId) }
  }

  /** The look at what a turn put back ([lookBack]) starts once nothing holds the pane, an answer's write first: the pane is held
   *  for it until it ends, as an answer holds it, so that nothing is typed behind those words meanwhile. */
  private lookBackWhenFree(sessionId: string, state: InputState): void {
    const back = state.backLook
    if (!back || state.controlLocked || this.states.get(sessionId) !== state) return
    state.backLook = undefined
    if (this.stopping) { taken(back); return }
    state.controlLocked = true
    void this.lookBack(sessionId, state, back).finally(() => {
      state.controlLocked = false
      state.wake?.()
      if (this.states.get(sessionId) === state) this.drainOne(sessionId, state)
    })
  }

  /**
   * Codex puts what was typed into a turn that a No or an Esc ended back in its box, unsent (engines/codex/__fixtures__/
   * aborted-message-back-*): read as [wordsBack] reads after a Stop, until the words show, for [BACK_LOOK_MS]. Pressed nothing.
   * The person's, exactly so: they are told it waits there, and it is kept, so the next message sends it first, alone; a
   * teammate's are kept as after a Stop ([LeftInBox.back]). Anything else, or a turn, a Stop or the person's own typing meanwhile:
   * taken, as before; a message sent meanwhile waits for the look, which holds the pane. A dialog or a working line still drawn
   * is read again: the engine may draw the turn's end after saying so.
   */
  private async lookBack(sessionId: string, state: InputState, back: BackLook): Promise<void> {
    const { session } = back, end = this.now() + BACK_LOOK_MS
    const over = () => this.states.get(sessionId) !== state || this.stopping || state.turnOpen || state.cancelling > 0
      || state.handTyped !== back.handTyped || !back.going()
    let kept = false
    try {
      for (;;) {
        const capture = await this.by(end, this.deps.capture?.(session.agentId) ?? Promise.resolve(null))
        const screen = capture === null || over() ? null : await this.by(end, this.deps.readScreen(this.readingSession(session), capture))
        if (over()) return
        if (screen && !screen.busy && !screen.messageHold && screen.pane.draft) {
          if (back.person === null) {
            const held = this.deps.left ? await this.by(end, this.deps.left.holds(session.agentId, back.team)) : null
            if (held?.length && !over()) this.deps.left!.back(session, held)
            return
          }
          // Words it may hold, not provably, are kept too: the next message then presses nothing on them, and waits.
          const reading = await this.by(end, this.deps.submission.read(this.readingSession(session), capture!, back.person))
          if ((reading?.box !== 'own' && reading?.box !== 'maybe') || over()) return
          this.deps.left?.keep(session.agentId, back.person, back.typedIn)
          // The app heard it sent already, its one ending: told as after a Stop ([pressStop]).
          const words = messageStillWaitsText(session.engine)
          back.receipt?.('withheld', words)
          this.deps.onError(sessionId, words)
          kept = true
          return
        }
        if (this.now() + STOP_REDRAW_MS >= end) return
        await this.pause(STOP_REDRAW_MS)
      }
    } finally {
      if (!kept) taken(back)
    }
  }

  /** The open turn's record holds more than its prompt: an answer, a tool call, anything of the engine's (core/turns/funnel.ts).
   *  On every such event: the agent's state by key, never a pass over all of them, and none made for it. */
  onTurnOutput(sessionId: string): void {
    const recorded = this.states.get(sessionId)?.recorded
    if (recorded) recorded.quiet = false
  }

  /** A Stop that tells the person when it stops nothing: an app's, a USB or routed dial's, a program's ([source]). False when it
   *  is not known to have stopped what went on, which the person is told, by a dial too; never where nothing went on. [over] is
   *  waited for once it came to an end, before the messages held meanwhile go on: the turn is closed there. */
  cancel(sessionId: string, over?: (stop: StopOver) => Promise<boolean | void>, source: StopSource = 'app'): Promise<boolean> {
    return this.interrupt(sessionId, source, true, over).then(() => true, (error) => {
      console.warn(`[inject] ${sid(sessionId)} cancel failed · ${errorKind(error)}`)
      if (!(error instanceof StopUnsure && error.quiet)) this.deps.onError(sessionId, (error instanceof StopUnsure && error.told) || 'Stop did not reach this agent.')
      return false
    })
  }

  /** The person typed into [agentId]'s terminal: what they do from now is theirs, which no Stop of the app's ends. Typing
   *  from outside Harness's windows is not seen. */
  personTyped(agentId: string): void {
    this.deps.left?.touch(agentId)
    // On every typed chunk: its agent's states by key, never a pass over all of them.
    const sessionId = this.controlSession(agentId)?.sessionId
    for (const id of sessionId && sessionId !== agentId ? [agentId, sessionId] : [agentId]) {
      const state = this.states.get(id)
      if (state) { state.lateStop = undefined; state.ctrlC = undefined; state.sends = (state.sends ?? 0) + 1; state.handTyped = (state.handTyped ?? 0) + 1 }
    }
    this.lookSoon(agentId)
  }

  /**
   * A marked put from [client] is on its way into [agentId]'s box, told as it is handed over to be pasted (core/main.ts
   * `onPut`): an app's picture, file, path or keys (#6217). Kept only while the record is known; a put of no client's (a
   * `harness` tool's stream, a Share guest's) counts as another client's, never as nothing. On a put: its agent's states by
   * key, as [personTyped].
   */
  appPut(agentId: string, client: string | null): void {
    this.deps.left?.touch(agentId)
    const sessionId = this.controlSession(agentId)?.sessionId
    for (const id of sessionId && sessionId !== agentId ? [agentId, sessionId] : [agentId]) {
      const state = this.states.get(id)
      if (!state) continue
      state.putsTold = (state.putsTold ?? 0) + 1
      if (state.puts) addPut(state.puts, client)
      if (state.putsSince) addPut(state.putsSince, client)
      if (state.looking) addPut(state.looking, client)
      if (client !== null) state.marks = true
    }
  }

  /** An arrow in [agentId]'s terminal, which may have brought words into the box. It is no typed key: it ends no late Stop, nor
   *  the guard against a second Ctrl-C. */
  arrowPressed(agentId: string): void {
    this.deps.left?.touch(agentId)
    for (const state of this.agentStates(agentId)) this.wordsMayBeBack(state)
    this.lookSoon(agentId)
  }

  /** What a terminal wrote into [agentId]'s pane is in it, and drawn soon: the look at its box waits for that. */
  landed(agentId: string): void {
    this.lookSoon(agentId)
  }

  /** Words of the person's may be back in the box: a record that a look at the box began ([lookAtBox]) is theirs again, as it was
   *  before it. One begun by a message or a turn stays: there an arrow, or a scroll sent as one, says nothing. */
  private wordsMayBeBack(state: InputState): void {
    state.mayBeBack = (state.mayBeBack ?? 0) + 1
  }

  /** Whether the person typed since the record [puts] began or, where a look at the box began it, words may be back in it. */
  private touchedSince(state: InputState, puts: Puts): boolean {
    return puts.handTyped !== state.handTyped || (puts.mayBeBack !== undefined && puts.mayBeBack !== (state.mayBeBack ?? 0))
  }

  /** [agentId]'s states, by key, as on every typed chunk: never a pass over all of them ([statesOf]). */
  private agentStates(agentId: string): InputState[] {
    const sessionId = this.controlSession(agentId)?.sessionId, states = []
    for (const id of sessionId && sessionId !== agentId ? [agentId, sessionId] : [agentId]) {
      const state = this.states.get(id)
      if (state) states.push(state)
    }
    return states
  }

  /** [agentId]'s box is looked at ([lookAtBox]) once nothing has come into it for [DRAWN_MS], begun anew by each key; only where
   *  an app that marks its puts is in use and the box may hold the person's words. No put and no message waits for it. */
  private lookSoon(agentId: string): void {
    const timer = this.looks.get(agentId)
    if (timer) { timer.refresh(); return }
    if (!this.agentStates(agentId).some((state) => state.marks && state.puts && this.touchedSince(state, state.puts))) return
    this.looks.set(agentId, setTimeout(() => { this.looks.delete(agentId); this.lookAtBox(agentId) }, DRAWN_MS).unref())
  }

  /**
   * The box read once the person's keys are over: read empty, they have left it (an Enter on a permission, a letter taken back),
   * and the record starts again from this read. Any other box, one not read within [LOOK_MS], and a key, or words that may be
   * back, since the read began leave the record as it is. With a terminal's write still on its way into the pane it isn't read:
   * that landing begins the wait anew ([landed]).
   */
  private lookAtBox(agentId: string): void {
    const session = this.controlSession(agentId)
    if (!session || this.deps.boxBusy?.(agentId)) return
    const looks = this.agentStates(agentId).flatMap((state) => {
      const { puts } = state
      return puts && this.touchedSince(state, puts) ? [{ state, puts, since: state.looking = { handTyped: state.handTyped, mayBeBack: state.mayBeBack ?? 0 } as Puts }] : []
    })
    if (!looks.length) return
    void this.screenBy(session, this.now() + LOOK_MS).then((screen) => {
      for (const { state, puts, since } of looks) {
        if (state.looking === since) state.looking = undefined
        if (screen && boxEmpty(screen) && state.puts === puts && !this.touchedSince(state, since)) state.puts = since
      }
    })
  }

  /** Whether a turn's prompt is a message typed here, as [state] holds them now: the one that began it, or one the engine queued,
   *  alone or joined to those before it, as [unreadRead] and [teamRead] read them. At most [MAX_QUEUE_ITEMS] of each. */
  private typedHere(state: InputState): (prompt: string) => boolean {
    // Both lists are replaced, never changed in place: kept as they stand, with no copy on a turn's start.
    const begun = state.begun?.text, typed = state.typedUnread, team = state.teamUnread
    return (prompt) => {
      const is = turnKey(prompt)
      const among = (texts: readonly string[]): boolean => texts.some((text, i) => is === turnKey(text) || (i > 0 && is === turnKey(texts.slice(0, i + 1).join('\n'))))
      return (begun !== undefined && turnKey(begun) === is) || among(typed.map(({ text }) => text)) || among(team)
    }
  }

  /** What [state]'s record of marked puts says of a draft read in the box, for a message [from] an app that marks its puts. A
   *  null client never matches its own. */
  private boxVerdict(state: InputState, from: PutsFrom): BoxVerdict {
    const { puts } = state
    if (!puts) return 'unknown'
    if (this.touchedSince(state, puts)) return 'typed'
    if (puts.mixed || (puts.by !== undefined && puts.by !== from.client)) return 'other'
    // Nothing marked, and nothing typed in a Harness window: a hand outside Harness.
    return puts.by === undefined ? 'typed' : 'own'
  }

  /** What the write of [writing], a person's message from an app that marks its puts, asks of the box in the pane's lock
   *  ([BoxPuts]). Each verdict is logged once a message, with no words and no client: `own` too for the app's own words read
   *  exactly. [replace]: the prompt a person's Stop put back, which the message takes the place of ([backOf]). */
  private boxPuts(sessionId: string, state: InputState, session: RegisteredSession, writing: UnderWay, replace?: Replace): BoxPuts {
    /** The box was read in the lock: the puts told from now are kept past this message's Enter ([typedInto]). */
    const read = (): void => {
      writing.putsAt = state.putsTold ?? 0
      state.putsSince = { at: writing.putsAt }
    }
    state.marks = true
    return {
      replace,
      emptied: () => {
        state.puts = { handTyped: state.handTyped }
        writing.alone = true
        writing.keys = state.handTyped
        read()
      },
      verdict: async (reads) => {
        await state.unwrapping
        read()
        let verdict: BoxVerdict | undefined
        for (const own of this.ownWords(state, session)) {
          if (await reads(own.text)) { verdict = 'own'; writing.joined = own; break }
        }
        verdict ??= this.boxVerdict(state, writing.from!)
        if (writing.heard !== verdict) {
          writing.heard = verdict
          console.log(`[inject] ${sid(sessionId)} hold · ${verdict}`)
        }
        return verdict === 'own' || verdict === 'unknown'
      },
    }
  }

  /** The dial's Stop, for one who answers for it: the person is told nothing here, and it throws where [cancel] answers false. */
  cancelConfirmed(sessionId: string, over?: (stop: StopOver) => Promise<boolean | void>): Promise<boolean> {
    return this.interrupt(sessionId, 'device', false, over).then(() => true)
  }

  /**
   * A cancel's key and what it settles. A message sent while the key is on its way (or a write whose turn
   * to be typed comes then, or a device's control) waits, and goes on after it, once the cancel has settled
   * what it interrupted: typed before, the cancel took it for its own and settled it as cancelled, with its
   * submit check dropped, and the key could take it out of the composer (seen once in seven Codex Stop runs by Ctrl-C,
   * 2026-11-10: received, never typed). It waits for the turn's end to be told too ([over]), or that end would settle it.
   * Held at most CANCEL_HOLD_MS: a key stuck behind another writer does not hold them for good.
   */
  private async interrupt(sessionId: string, source: StopSource, reportGone: boolean, over?: (stop: StopOver) => Promise<boolean | void>): Promise<void> {
    const session = this.controlSession(sessionId)
    if (!session) { await over?.({ read: false }); return }
    const state = this.state(sessionId)
    const { attempt } = state
    state.cancelling++
    // A declared Stop's reads and command end before the held messages go on, and what the person sends from now is theirs.
    const begun = { holdEnd: this.now() + CANCEL_HOLD_MS - STOP_HOLD_SPARE_MS, sends: state.sends, tells: reportGone, source }
    // Words typed and not sent are never sent behind a Stop, so before its key goes in: a look under way would press their
    // Enter after it. They may still be in the box, and what comes next waits for that.
    const going = this.going(session.agentId)
    this.deps.left?.stop(session.agentId)
    // The one whose Enter waits is over with that, key or no key: waiting on, it held up all that was sent after it. Typed still,
    // so not to be taken back as one that was not ([cancelDelivery]).
    if (state.typedHeld) state.typedHeld = {}
    // What waits to be typed was sent before the Stop too. On an engine whose box is not read it goes on after the key.
    if (!going()) for (const [key, waiting] of this.statesOf(session.agentId)) this.dropWaiting(key, waiting)
    let held = true
    const release = (): void => {
      if (!held) return
      held = false
      clearTimeout(timer)
      state.cancelling--
      if (state.cancelling) return
      const { writes, sent } = state.afterCancel
      state.afterCancel = { writes: [], sent: [] }
      // A moment for the engine to take the key, as before; a forgotten agent's held messages are told so there.
      setTimeout(() => {
        for (const next of [...writes, ...sent]) next()
        if (this.states.get(sessionId) === state) this.drainOne(sessionId, state)
      }, 250)
    }
    const timer = setTimeout(() => {
      console.warn(`[inject] ${sid(sessionId)} cancel still pressing after ${CANCEL_HOLD_MS} ms · held messages go on`)
      release()
    }, CANCEL_HOLD_MS)
    try {
      if (!await this.deps.validateRuntime(session)) {
        // A terminal that doesn't answer may have its engine at work: nothing is told as over.
        const { terminalGone } = this.deps
        if (terminalGone && !await this.by(this.now() + STOP_HOLD_SPARE_MS, terminalGone(session))) throw new StopUnsure()
        if (reportGone) this.deps.onError(sessionId, 'This agent process is no longer running.')
        await over?.({ read: false })
        return
      }
      // Its message's turn, where none was open: its start may be recorded only once the Stop is over.
      const unrecorded = !state.turnOpen, typed = state.awaitingFingerprint, { ends } = state
      let pressed: Pressed | null
      try { pressed = await this.pressStop(sessionId, session, state, begun) } catch (error) {
        // Its key went in and the turn went on: the box holds what the key left there, though nothing was stopped.
        if (error instanceof StopUnsure && error.pressed) this.keyPressed(sessionId, state, attempt, true)
        throw error
      }
      // One that throws stopped nothing: a key of it closed a list over the box at most. Nor did a second beside another, or
      // one that met background commands alone.
      if (pressed === null) return
      const { result, next } = pressed
      const key = typeof result !== 'boolean' ? result.dispatch : result ? 'executed' : 'possibly_executed'
      // Refused, it moved nothing: what waits in the box stays kept as it was.
      this.keyPressed(sessionId, state, attempt, key !== 'not_started' && key !== 'rejected')
      const read = !!this.deps.submission.stop(session.engine)
      if (read && !next && key !== 'not_started' && unrecorded && !state.turnOpen && state.ends === ends && state.awaitingFingerprint === typed && state.sends === begun.sends) {
        state.lateStop = { fingerprint: typed, until: this.now() + LATE_STOP_MS, ended: true, source, content: state.awaitingContent, pictures: state.awaitingPictures }
      }
      if (!next) this.interrupted(sessionId, state)
      if (!read && key !== 'not_started') state.ctrlC = 'telling'
      const ended = await over?.({ read, ...(next && { next }) })
      if (state.ctrlC === 'telling') state.ctrlC = ended ? undefined : 'unproved'
    } finally { release() }
  }

  /** Whether a message of the person's, not a teammate's, was typed since the turn began and no turn of it is recorded: the
   *  one awaiting its turn, or one taken from the box ([InputState.ahead]) whose words are none of [InputState.teamUnread]. */
  private personsAhead(state: InputState): boolean {
    const team = new Set(state.teamUnread.map((text) => fingerprint(text)))
    return (state.awaitingFingerprint !== null && !fromTeammate(state.deliveryId)) || state.ahead.some((typed) => !team.has(typed))
  }

  /** What a Stop's key, pressed or not ([keyIn]), did to the attempt under way and to a teammate's words it may have moved. */
  private keyPressed(sessionId: string, state: InputState, attempt: InputState['attempt'], keyIn: boolean): void {
    if (attempt) attempt.stopped = true
    if (attempt && keyIn) attempt.keyIn = true
    if (keyIn && this.states.get(sessionId) === state) this.teamBack(state)
  }

  /**
   * The Stop's key: the engine's declared one, read from its screen first (#6069), else Ctrl-C ([mayRun]). Nothing is pressed
   * where nothing goes on, as the turn ended meanwhile and a key would reach the engine's box: that reads as not
   * pressed. Where no key is known to be right (the screen unreadable, or read too late, or one no key stops) it throws, and
   * nothing is settled, as nothing was stopped. One Stop at a time: a second, pressed meanwhile, presses nothing,
   * as a second key could clear the message the first put back in the box, or quit the engine: not stopped by the first, it
   * ends in the first's words, said once; else null, as what the first did is the first's to settle. After the key the screen is
   * read until it shows the turn ended, and what the key left running is ended or said ([leftRunning]). Every read and
   * what it types end before the messages held behind the key go on ([CANCEL_HOLD_MS]). Nor is a key pressed or a command
   * typed once the daemon stops: the messages it would move have had their answer.
   */
  private async pressStop(id: string, session: RegisteredSession, state: InputState,
    { holdEnd, sends, tells, source }: { holdEnd: number, sends: number | undefined, tells: boolean, source: StopSource }): Promise<Pressed | null> {
    if (this.stopping) throw new StopUnsure()
    if (state.stopping) {
      // Not stopped by the first, so not by this one, in its words: said once, by the first where it tells the person.
      const firstTells = state.stoppingTells === true
      await state.stopping.catch((error: unknown) => { throw new StopUnsure(error instanceof StopUnsure ? error.told : undefined, firstTells) })
      return null
    }
    const stop = this.deps.submission.stop(session.engine)
    state.stoppingTells = tells
    // Taken before the key, as personsAhead is.
    const kept = this.stopKept(state, session, source)
    const press = async (key: string): Promise<boolean | TerminalActionResult> => {
      const result = await this.stopPress(session, key)
      if (keyWentIn(result)) kept()
      return result
    }
    const pressing = (async (): Promise<Pressed | null> => {
      if (!stop) return { result: await this.mayRun(session, state, holdEnd) ? await press('C-c') : terminalActionNotStarted('nothing goes on') }
      const chosen = await this.stopKey(session, stop, state, holdEnd)
      if (!chosen) return null
      const { key, before, keys } = chosen
      if (key === null) {
        // A message whose Enter went in may draw its turn after the start time: that turn, and only it, is stopped once it
        // shows, for a short while ([onTurnStarted]). One sent while this Stop read is the person's later work: none then.
        if (state.awaitingFingerprint !== null && state.sends === sends) {
          state.lateStop = { fingerprint: state.awaitingFingerprint, until: this.now() + LATE_STOP_MS, source, content: state.awaitingContent, pictures: state.awaitingPictures }
        }
        return { result: terminalActionNotStarted('nothing goes on') }
      }
      // Whose words the key may put back, taken before it: Codex's own hook tells its turn ended once the key is in, often
      // before the first read after it, and that end forgets what was typed ([onTurnEnded]).
      const personsAhead = tells && this.personsAhead(state), ends = state.ends
      // Nothing waits between the last read and the key: what it read is what the key meets.
      const result = await press(key)
      const { after, next } = await this.stopShown(session, stop, state, { key, keys, before, ends, released: holdEnd + STOP_HOLD_SPARE_MS })
      if (next) return { result, next }
      // Gone with it, it left nothing running and no words in a box.
      if (after === null) return { result }
      // The key put the waiting message back in the box: the person's, which no command is typed behind.
      if (!before.waiting) await this.leftRunning(id, session, stop, before, after, holdEnd)
      // The person's own among them, typed since the turn began, its Enter in and no turn of it recorded, is theirs: they are
      // told it waits there (#6057), once its words show ([wordsBack]), as the Stop's result is not held for them. One a tool
      // call took may have left a teammate's alone there: not known whose, nothing is said here, and the person's next
      // message is told what holds it.
      else if (personsAhead) {
        void this.wordsBack(id, session, stop, state, after, sends, holdEnd)
          .then((back) => { if (back && !this.stopping) this.deps.onError(id, messageStillWaitsText(session.engine)) })
      }
      return { result }
    })()
    state.stopping = pressing
    try { return await pressing } finally { if (state.stopping === pressing) state.stopping = undefined }
  }

  /** What a Stop's key keeps known of the words it may put back, taken before the key; kept once the key went in. [source]: whose
   *  Stop it is (#6252). */
  private stopKept(state: InputState, session: RegisteredSession, source: StopSource): () => void {
    // What the engine's queue holds as the key goes in, which it puts back in the box as it stood: the person's own among it
    // lets their next message in with it (#6217), whoever stopped it.
    const queue = state.typedUnread, ownAhead = queue.some((typed) => typed.app), queued = queue.map((typed) => typed.text).join('\n')
    // And the open turn's own words, when the person's message from an app began it: the box read decides whose they are now.
    // The next goes in with them (#6217), or, on an engine that can clear its box, put back by the person's own Stop with
    // nothing queued behind them, takes their place (#6252).
    const begun = state.begun?.app ? state.begun : undefined
    const clears = this.deps.submission.policy(session.engine)?.clearKeys && begun && !queued
    const replace = clears && source !== 'program' ? begun.text : undefined, why = clears && !replace ? 'not a person\'s Stop' : undefined
    const allApp = queue.every((typed) => typed.app)
    // No start told yet of the turn it stops ([interrupt]'s `unrecorded`): the next may be that turn's, told late ([lateStart]).
    const starts = state.turnOpen ? undefined : state.starts ?? 0
    return () => {
      const lateStart = starts === undefined ? undefined : { starts, until: this.now() + LATE_STOP_MS }
      state.typedUnread = []
      this.wordsMayBeBack(state)
      // A second Stop with nothing queued or begun since puts nothing back: what the first did stays known, read exactly as ever.
      const words = [...(ownAhead && queued ? [{ text: queued, receipts: receiptsOf(queue) }] : []), ...(begun ? [{ text: begun.text, receipts: begun.receipts ?? [] }] : [])]
      if (queued || state.begun) {
        state.appBack = words.length ? { words, session: structuredClone(session), replace, why, handTyped: state.handTyped, lateStart } : undefined
      }
      // Claude Code runs the queue as a turn of its own at this key.
      state.begun = queued ? { text: queued, app: allApp, receipts: receiptsOf(queue) } : undefined
    }
  }

  /** Presses [key]. It throws when the pane refused it: nothing was pressed, and what goes on goes on. */
  private async stopPress(session: RegisteredSession, key: string): Promise<boolean | TerminalActionResult> {
    const result = await this.key(session.agentId, key, undefined, true)
    if (keyRefused(result) || (this.stopping && !keyWentIn(result))) throw new StopUnsure()
    return result
  }

  /** Whether a turn of an engine with no Stop policy may run: a second Ctrl-C at an idle one can quit it (#6216). Its record is
   *  read once more before none is believed. Where the core doesn't surely see its turns, or has no conversation of it, one may. */
  private async mayRun(session: RegisteredSession, state: InputState, holdEnd: number): Promise<boolean> {
    const open = () => state.turnOpen || state.awaitingFingerprint !== null || state.pasting
      || (!state.ctrlC && this.deps.recordOpen?.(session.sessionId) === true)
    if (open() || !session.sessionId || !this.deps.submission.seesTurns(session.engine)) return true
    await this.by(Math.min(this.now() + STOP_START_MS, holdEnd), this.deps.drain?.(session.sessionId) ?? Promise.resolve())
    if (open()) return true
    // The Ctrl-C before may not have ended its turn, and a second can quit an idle agent: none is pressed, and the person is
    // told. What its record tells since is no proof of work: a stopped turn's last rows come late too.
    if (state.ctrlC !== 'unproved') return false
    throw new StopUnsure(`${engineName(session.engine)} didn't stop. Stop it in its terminal.`)
  }

  /**
   * The key an engine's declared Stop presses now, by its screen, or null when nothing on it goes on, with the screen it
   * chose by and how many keys it pressed with it; null alone when only its commands in the background go on. It throws when
   * no key is known to be right: the screen unreadable, read past [STOP_READ_MS], a list over the box that stays, a turn this
   * record holds open that the screen may hide, or one no key stops as the screen stands, with the engine's words for it.
   * A turn being sent, just sent, or open by this record is given [STOP_START_MS] to show, which the screen is read again for
   * before nothing going on is believed.
   */
  private async stopKey(session: RegisteredSession, stop: StopPolicy, state: InputState, holdEnd: number): Promise<{ key: string | null, before: ScreenReading, keys: number } | null> {
    const deadline = Math.min(this.now() + STOP_READ_MS, holdEnd)
    // One frame that can't be read is no answer: a few more are, and no longer, as the person is told then and may press again.
    const read = async () => {
      for (let reads = 1; ; reads++) {
        const screen = await this.screenBy(session, deadline)
        if (this.stopping || (!screen && (reads === STOP_REDRAW_READS || this.now() >= deadline))) throw new StopUnsure()
        if (screen) return screen
        await this.pause(STOP_REDRAW_MS)
      }
    }
    let sending = state.pasting, keys = 1
    const goesOn = (screen: ScreenReading) => stopGoesOn(stop, screen)
    let screen = await read()
    // Open with no turn running, it is the person's.
    if (stopListed(stop, screen) && (goesOn(screen) || state.turnOpen)) {
      const closed = await this.stopPress(session, stop.key)
      if (closed === false || (typeof closed !== 'boolean' && closed.dispatch !== 'executed')) throw new StopUnsure()
      keys++
      for (let reads = 1; ; reads++) {
        screen = await read()
        if (!stopListed(stop, screen)) break
        if (reads === STOP_REDRAW_READS) throw new StopUnsure()
        await this.pause(STOP_REDRAW_MS)
      }
    }
    // Being sent or just sent, a turn may not show yet: idle then means not started, not over. Of a message being written as the
    // Stop came, only an Enter already on its way begins one: until its write answers, that is not known. Once it answered
    // that nothing was sent there is none to wait for, and such a write may itself wait for this Stop's key ([letGoAtStop]).
    // One that only its sub-agents hold open is over, and waited for no more.
    const until = this.now() + STOP_START_MS
    // Where the screen can't tell the turn, the record alone does: open there, one key goes in, which does nothing at idle.
    const untold = () => state.turnOpen && screen.turn?.drawn === null && !screen.messageHold && !screen.question && !screen.dialog
    while (!goesOn(screen) && !untold() && (sending || state.awaitingFingerprint !== null || (state.turnOpen && !screen.turn?.agents)) && this.now() < until) {
      // Answered while the screen was read, it is read once more.
      sending = state.pasting
      await this.pause(STOP_REDRAW_MS)
      screen = await read()
    }
    if (untold()) return { key: stop.key, before: screen, keys }
    if (!goesOn(screen)) {
      if (stop.agents && screen.turn?.agents) {
        if (!stop.agents.key || !screen.turn.empty) throw new StopUnsure(stop.agents.text)
        return { key: stop.agents.key, before: screen, keys: STOP_KEYS }
      }
      // One that waits on its commands in the background alone has no turn to end: no failure, and nothing to settle.
      if (state.turnOpen && screen.waits) return null
      // Open by this record all that time, its turn may be drawn out of the screen read (a long draft under it): pressing
      // nothing would leave it running, unsaid. Where the reader says it is over, with nothing at work, in the box
      // or asked that could hide it, its end is told.
      const shownOver = screen.turn?.drawn === false && screen.turn.empty && !screen.busy && !screen.messageHold && !screen.question && !screen.dialog
      if (state.turnOpen && !shownOver) throw new StopUnsure()
      return { key: null, before: screen, keys }
    }
    if (stopLosesWords(stop, screen) && !await this.heldBackThere(session, stop, state, deadline)) throw new StopUnsure(stop.unsentText)
    if (screen.turn?.asks && stop.asksKey) return { key: stop.asksKey, before: screen, keys: STOP_KEYS }
    if (!screen.waiting || !stop.waitingKey) return { key: stop.key, before: screen, keys }
    return { key: stop.waitingKey, before: screen, keys: STOP_KEYS }
  }

  /** Whether the words in the box are a teammate's message Harness typed there, its Enter held back, and no others: its sender has
   *  it again once they are gone ([letGoAtStop]), so a key that puts others in their place loses none. */
  private async heldBackThere(session: RegisteredSession, stop: StopPolicy, state: InputState, deadline: number): Promise<boolean> {
    const { left } = this.deps, { underWay } = state
    if (stop.waitingKey || !left || !fromTeammate(underWay?.deliveryId ?? state.deliveryId)) return false
    // Its write not answered yet, this Stop holds its Enter back; answered, it is kept as one never entered.
    const kept = left.has(session.agentId) && !left.entered(session.agentId)
    const text = underWay ? (underWay.step === 'pasting' || underWay.step === 'pasted' ? underWay.content : undefined) : kept ? state.teamUnread.at(-1) : undefined
    if (text === undefined) return false
    return (await this.by(deadline, left.holds(session.agentId, [text])))?.length === 1
  }

  /** The screen as a declared Stop reads it by [deadline]; null when it can't be, captured or read, by then. */
  private async screenBy(session: RegisteredSession, deadline: number): Promise<ScreenReading | null> {
    const capture = await this.by(deadline, this.deps.capture?.(session.agentId) ?? Promise.resolve(null))
    return capture === null ? null : this.by(deadline, this.deps.readScreen(this.readingSession(session), capture))
  }

  /** [work]'s answer, or null when it fails or has not answered by [deadline]. */
  private by<T>(deadline: number, work: Promise<T | null>): Promise<T | null> {
    const left = deadline - this.now()
    if (left <= 0) { work.catch(() => {}); return Promise.resolve(null) }
    return new Promise<T | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), left)
      work.then((value) => { clearTimeout(timer); resolve(value) }, () => { clearTimeout(timer); resolve(null) })
    })
  }

  /**
   * The screen once it shows the turn ended, read for [STOP_SHOWN_MS] after the key. Still going on then, the key may have gone
   * to a mode of the box's: it is pressed again, [STOP_KEYS] in all, where [key] is the Stop's own, on a screen read right
   * before it that still shows the turn the Stop met; at once where the screen asks for it, unless it did so [before] the
   * first (OpenCode, Kilo). One whose end the record told since ([ends]) is over, and what the screen shows is the engine's
   * next, a message it had queued, which no key of this Stop ends: [next]. With no key left the person is told the engine
   * didn't stop, and nothing is settled. Read past [released], when the held messages go on, a turn going on
   * may be theirs: nothing is known then, and nothing said or settled. Null when the engine ended after the key, before
   * its screen could say so: the Stop ended it, as its end after the person's Stop is no stop of its own (#6135). Only a
   * terminal known gone, and known so a read's spare before [released], says that: a probe that times out on a busy
   * computer is no end, and its wait leaves the person told the engine didn't stop.
   */
  private async stopShown(session: RegisteredSession, stop: StopPolicy, state: InputState,
    { key, keys, before, ends, released }: { key: string, keys: number, before: ScreenReading, ends: number | undefined, released: number }): Promise<{ after: ScreenReading | null, next?: true }> {
    // The sub-agents' key ends them, not a turn, which their end can begin.
    const agents = key !== stop.key && key === stop.agents?.key
    let asked = before.turn?.again === true, seen = before
    // No sign of the turn is its end only where the reader says so, or where the one the last key met is gone from its place
    // with nothing asked: the turn drawn, or its own dialog, over words too. Not a form in the box's place, which its key closes
    // alone; over words the turn is back on the screen within 0.13 s (2.1.358). Anything else that hides it is read on, and only
    // the record can tell its end.
    const signGone = ({ turn, busy, messageHold, question, dialog }: ScreenReading) => turn?.gone === true && !messageHold && !question && !dialog
      && (agents ? seen.turn?.agents === true : !busy && (seen.turn?.drawn === true || ['permission_open', 'question_open', 'scrolled_open', 'draft_open'].includes(seen.messageHold!)))
    const shownOver = (screen: ScreenReading) => agents ? (screen.turn?.drawn === false && !screen.turn.agents) || signGone(screen)
      : !stopGoesOn(stop, screen) && (stop.byBusy === true || screen.turn?.drawn === false || state.ends !== ends || signGone(screen))
    // Where a key may go in again: a turn that shows, or what the key ends with it.
    const meets = (screen: ScreenReading) => stop.byBusy === true || (screen.messageHold ? stopAsked(stop, screen)
      : screen.turn?.drawn === true && !screen.turn.asks && !screen.question && !screen.dialog)
    const nextRuns = () => state.ends !== ends && state.turnOpen
    const fail = (): never => { throw new StopUnsure(this.now() < released ? stop.notStoppedText : undefined, this.now() >= released, true) }
    const told = () => state.ends === ends ? null : { after: null, ...(nextRuns() && { next: true as const }) }
    let deadline = this.now() + STOP_SHOWN_MS
    const pressed = async (): Promise<boolean> => {
      if (keyRefused(await this.key(session.agentId, key, () => state.ends === ends, true))) return false
      keys++
      deadline = this.now() + STOP_SHOWN_MS
      return true
    }
    for (;;) {
      const screen = await this.screenBy(session, deadline)
      if (nextRuns()) return { after: screen, next: true }
      if (screen && shownOver(screen)) return { after: screen }
      if (!screen && await this.by(released - STOP_HOLD_SPARE_MS, this.deps.terminalGone?.(session) ?? Promise.resolve(null))) return { after: null }
      // It asks for the key again for a moment only, so that goes in at once. Asking still, a frame late, it has had its answer.
      const asks = screen?.turn?.again === true && !asked && keys < STOP_KEYS
      if (screen) asked = screen.turn?.again === true
      if (asks) {
        if (!await pressed()) return told() ?? fail()
        continue
      }
      if (this.now() < deadline) { await this.pause(STOP_REDRAW_MS); continue }
      await this.by(this.now() + STOP_REDRAW_MS, this.deps.drain?.(session.sessionId) ?? Promise.resolve())
      const over = told()
      if (over) return over
      if (keys >= STOP_KEYS || this.now() + STOP_SHOWN_MS > released - STOP_HOLD_SPARE_MS) return fail()
      const again = await this.screenBy(session, this.now() + STOP_REDRAW_MS)
      if (again && shownOver(again)) return { after: again }
      // A message that waits for the turn's next step would be sent by it, where another key puts it back.
      if (!again || !meets(again) || (again.waiting && stop.waitingKey)
        || (stopLosesWords(stop, again) && !await this.heldBackThere(session, stop, state, this.now() + STOP_REDRAW_MS))) return fail()
      seen = again
      // Refused as the turn ended meanwhile, or by the pane.
      if (!await pressed()) return told() ?? fail()
    }
  }

  /** Whether the words the Stop's key put back show in the box. Codex may draw its turn ended a moment before them, so a first
   *  read without them is read again until they show, up to the Stop's own bound ([holdEnd]). That outlasts the Stop:
   *  its held and new messages go on 250 ms after it ends, so the watch ends once Harness writes into the box (a new
   *  attempt, or one typing or pasting), as words then may be another's; and once a turn shows, the person sends another
   *  message, or the agent goes. */
  private async wordsBack(id: string, session: RegisteredSession, stop: StopPolicy, state: InputState, after: ScreenReading, sends: number | undefined,
    holdEnd: number): Promise<boolean> {
    const attempt = state.attempt
    const moved = () => this.states.get(id) !== state || state.sends !== sends || state.attempt !== attempt || state.writing === true
      || state.pasting
    for (let screen: ScreenReading | null = after; ;) {
      if (!screen || stopGoesOn(stop, screen)) return false
      if (screen.pane.draft) return true
      if (this.now() + STOP_REDRAW_MS >= holdEnd) return false
      await this.pause(STOP_REDRAW_MS)
      if (moved()) return false
      screen = await this.screenBy(session, holdEnd)
      // Written into while it was read: what it shows may be that.
      if (moved()) return false
    }
  }

  /**
   * What the key left running in the background ([ScreenReading.background]). Only the command the turn waited on, with
   * nothing in the box and nothing asked, read so again right before it and in time: the engine's own command ends it.
   * Anything else, from before the turn or behind the person's words, is theirs to end, and they are told how.
   */
  private async leftRunning(id: string, session: RegisteredSession, stop: StopPolicy, before: ScreenReading, after: ScreenReading, holdEnd: number): Promise<void> {
    // A turn that waited on no command left nothing of its own running: what runs from before runs on as it did, unsaid.
    const { endsBackground, leftRunning } = stop
    if (!endsBackground || !leftRunning || !after.background || before.commandRunning !== true) return
    // One running after the key, and the turn's own command live before it (its count may be cut off on a narrow pane).
    const own = (screen: ScreenReading) => (before.background ?? 1) === 1 && screen.background === 1
    const clear = (screen: ScreenReading) => !screen.busy && !screen.pane.draft && !screen.messageHold
    let seen = after, unsent = false
    if (own(after) && clear(after) && this.deps.injectCommand) {
      const again = await this.screenBy(session, holdEnd - STOP_COMMAND_MS)
      if (again && own(again) && clear(again) && !this.stopping) {
        const typed = await this.deps.injectCommand(session.agentId, endsBackground, () => !this.stopping).catch(() => false)
        // Maybe typed: told nothing, as it may have ended them all.
        if (typed === true || (typeof typed !== 'boolean' && typed.dispatch !== 'not_started' && typed.dispatch !== 'rejected')) return
        unsent = typeof typed !== 'boolean' && typed.reason === BOX_NOT_EMPTY
      }
      if (again) seen = again
      if (!seen.background) return
    }
    this.deps.onError(id, !(unsent || seen.pane.draft) ? leftRunning.others : own(seen) ? leftRunning.unsent : leftRunning.both)
  }

  /**
   * The app's own Stop for the turn of a message a Stop found sent and not started ([InputState.lateStop]), once it shows:
   * only while it shows going on, with nothing of the person's in the box and nothing sent since. Their work goes on.
   */
  private async lateStop(sessionId: string, state: InputState, { fingerprint: typed, ended, source, content, pictures }: NonNullable<InputState['lateStop']>, started: string): Promise<void> {
    const session = this.controlSession(sessionId)
    const stop = session && this.deps.submission.stop(session.engine)
    if (!session || !stop || !this.deps.restop) return
    const { sends, ends } = state
    if (typed !== null && fingerprint(started) !== typed && !(content && picturesTurn(started, content, pictures))
      && (!this.deps.submission.policy(session.engine) || await this.typedPrint(session, started) !== typed)) return
    for (let reads = 1; ; reads++) {
      const screen = await this.screenBy(session, this.now() + STOP_READ_MS)
      // Its own end may come with its start: it is told already.
      if (state.sends !== sends || state.ends !== ends || this.states.get(sessionId) !== state) return
      const goesOn = !!screen && stopGoesOn(stop, screen)
      if (!ended) {
        if (goesOn && !screen.pane.draft && !this.deps.left?.has(session.agentId)) this.deps.restop(sessionId, source)
        return
      }
      // Ended by the Stop, it is told so once the screen says it. One of the same words that runs is a later one.
      if (goesOn) return
      if (screen && (stop.byBusy || screen.turn?.drawn === false || screen.turn?.gone)) {
        // Of words not known, it is the one stopped where the engine put those very words back in its box.
        if (typed === null && !await this.inBox(session, started)) return
        if (state.sends === sends && state.ends === ends && this.states.get(sessionId) === state) this.deps.restop(sessionId, source, true)
        return
      }
      if (reads === STOP_REDRAW_READS) return
      await this.pause(STOP_REDRAW_MS)
    }
  }

  /** Whether [session]'s box holds [text] and nothing else, as its engine reads it now. */
  private async inBox(session: RegisteredSession, text: string): Promise<boolean> {
    const until = this.now() + STOP_READ_MS
    const capture = await this.by(until, this.deps.capture?.(session.agentId) ?? Promise.resolve(null))
    return capture !== null && (await this.by(until, this.deps.submission.read(this.readingSession(session), capture, text)))?.box === 'own'
  }

  /** Presses [key] in [agentId]'s pane, unless [allowed] says no more by the time the pane takes it. It may wait seconds for
   *  that, and past the answers of a stop ([answerWaiting]) none goes in. */
  private key(agentId: string, key: string, allowed?: () => boolean, leaveScroll?: true): Promise<boolean | TerminalActionResult> {
    const may = () => !this.stopping && allowed?.() !== false
    return leaveScroll ? this.deps.sendKey(agentId, key, may, leaveScroll) : this.deps.sendKey(agentId, key, may)
  }

  private now(): number { return (this.deps.now ?? Date.now)() }

  /** A person's message waits for a prompt half typed in its box to be sent or cleared (#6217): logged once, and said once
   *  to the app that sent it. Returns since when it has waited for the box ([InputState.boxSince], not before [sentAt]). */
  private waitsForBox(sessionId: string, state: InputState, session: RegisteredSession, receipt: MessageReceipt | undefined, sentAt: number): number {
    if (!state.boxWait) console.log(`[inject] ${sid(sessionId)} held · a prompt in its box · engine=${session.engine}`)
    state.boxWait = true
    state.onBoxWait?.()
    this.toldWaiting(receipt)
    const now = this.now()
    state.boxSince ??= now
    return Math.max(state.boxSince, sentAt)
  }

  /** Why a person's message waits, said once a message however often its write is tried ([boxTold]). */
  private toldWaiting(receipt: MessageReceipt | undefined): void {
    if (!receipt || this.boxTold.has(receipt)) return
    this.boxTold.add(receipt)
    receipt.waits?.(boxWaitText(this.deps.computerName?.() ?? null))
  }
  private pause(ms: number): Promise<void> {
    return this.deps.sleep ? this.deps.sleep(ms) : new Promise<void>((resolve) => setTimeout(resolve, ms))
  }

  /** Whether no Stop came to [agentId] since this was asked; always, for an engine whose box is not read (core/leftInBox.ts). */
  private going(agentId: string): () => boolean {
    return this.deps.left?.going(agentId) ?? (() => true)
  }

  /** The messages waiting their turn as the person stops the agent are never typed, whatever becomes of the Stop's key. A person's
   *  are told so once the write under way, sent before them, has ended: each in the order it was sent. */
  private dropWaiting(sessionId: string, state: InputState): void {
    const waiting = [...state.held.filter((item) => !item.cancelled), ...state.queue.splice(0)]
    for (const item of state.held) item.cancelled = true
    for (const { deliveryId, receipt } of waiting) {
      if (deliveryId || !state.writes) { this.neverTyped(sessionId, deliveryId, receipt); continue }
      state.dropped.push(receipt)
      void state.writes.then(() => this.tellDropped(sessionId, state))
    }
  }

  private tellDropped(sessionId: string, state: InputState): void {
    for (const receipt of state.dropped.splice(0)) this.neverTyped(sessionId, undefined, receipt)
  }

  /** A message typed nowhere yet as a Stop came: a teammate's goes back to its mailbox, and a person's to the box of the app that
   *  sent it, with a line. It is counted as cancelled. */
  private neverTyped(sessionId: string, deliveryId: string | undefined, receipt: MessageReceipt | undefined): void {
    console.warn(`[inject] ${sid(sessionId)} not typed · a Stop came first`)
    this.delivery(sessionId, deliveryId, 'rejected', deliveryId?.startsWith('team:') ? 'team_waiting_control' : 'cancelled')
    if (!deliveryId) {
      receipt?.became?.('refused', STOPPED_TEXT)
      this.deps.onError(sessionId, STOPPED_TEXT)
    }
    receipt?.('cancelled')
  }

  /** Hold one message for the cancel pressing now, cancellable as queued ones are: one sent now counted against the
   *  queue's limits, and a write whose turn came ([scheduleWrite]) not again. */
  private holdForCancel(sessionId: string, state: InputState, bytes: number, deliveryId: string | undefined,
    receipt: MessageReceipt | undefined, kind: 'writes' | 'sent', go: () => void, first?: true): void {
    if (kind === 'sent' && this.refusedFull(sessionId, state, bytes, deliveryId, receipt)) return
    const item: HeldInput = { deliveryId, receipt, bytes, cancelled: false, first }
    state.held.push(item)
    console.log(`[inject] ${sid(sessionId)} held · a Stop is pressing its key · depth=${state.held.length}`)
    state.afterCancel[kind].push(() => {
      removeHeld(state.held, item)
      if (!item.cancelled && this.states.get(sessionId) === state) go()
    })
  }

  /** What a Stop the person asked for ends: the message typed last, the turn, and a first task not typed yet. A teammate's
   *  still being written is settled by what its write did ([inject]): told here that it was typed, its mailbox refused the write
   *  of one that was not yet, and it was lost. */
  private interrupted(sessionId: string, state: InputState): void {
    const writing = state.dispatching && state.deliveryId?.startsWith('team:')
    if (!writing) this.finishDelivery(sessionId, state, 'unknown', 'cancelled_after_paste')
    // One whose engine's word is awaited went into the turn that ends: its engine runs on, and has it (#6398).
    this.wordSaid(state, true)
    this.settle(state, 'cancelled')
    if (state.firstTaskAhead) state.firstTaskDropped = true
    this.firstTaskEnded(sessionId, state)
    state.turnOpen = false
    state.awaitingFingerprint = null
    state.awaitingContent = null
    state.ahead = []
    state.ambiguousDispatch = false
    if (state.timer) clearTimeout(state.timer)
    state.timer = null
  }

  /**
   * The agent is in another conversation in the same pane (`/clear`). The old one's turn is over, and so is the wait for one
   * to confirm what was typed last: its words, if its Enter never took, go before the next message's. What is being typed
   * and what waits behind it goes on: forgotten with the conversation, the next message was typed beside it (#5748). A first
   * task is the binding pass's to hand over again, so its agent's input is forgotten.
   */
  rebound(sessionId: string): void {
    const state = this.states.get(sessionId)
    if (!state) return
    if (state.firstTask) { this.forget(sessionId); return }
    this.keepGivenUp(sessionId, state)
    state.teamUnread = []
    state.typedUnread = []
    state.appBack = undefined
    state.begun = undefined
    this.onTurnEnded(sessionId, true)
  }

  forget(sessionId: string): void {
    const state = this.states.get(sessionId)
    const agentId = this.controlSession(sessionId)?.agentId ?? sessionId
    this.deps.left?.forget(agentId)
    clearTimeout(this.looks.get(agentId))
    this.looks.delete(agentId)
    if (state?.timer) clearTimeout(state.timer)
    if (state?.settleTimer) clearTimeout(state.settleTimer)
    if (state) this.wordSaid(state, false)
    if (state) {
      this.finishDelivery(sessionId, state, state.writing || state.awaitingFingerprint || state.deliveryFingerprint ? 'unknown' : 'rejected', 'agent_gone')
      this.settle(state, 'ambiguous')
      state.backLook?.receipt?.('ambiguous')
      state.backLook = undefined
      this.firstTaskEnded(sessionId, state)
      for (const item of state.queue) {
        this.delivery(sessionId, item.deliveryId, 'rejected', 'agent_gone')
        item.receipt?.('agent_gone', GONE)
      }
      state.queue = []
      for (const item of state.held) {
        if (item.cancelled) continue
        item.cancelled = true
        this.delivery(sessionId, item.deliveryId, 'rejected', 'agent_gone')
        item.receipt?.('agent_gone', GONE)
      }
      state.held = []
      state.cancelled = true
      if (state.underWay) this.forgotten.set(state, sessionId)
    }
    this.states.delete(sessionId)
    state?.wake?.()
  }

  /**
   * The daemon stops, or restarts for an update: whoever sent a message not yet taken hears what became of it, once, before
   * anything is closed (#6058). Resolves within ANSWER_WITHIN_MS, and at once with nothing to wait for.
   */
  answerWaiting(): Promise<void> {
    return this.answering ??= this.answerAll()
  }

  /**
   * Every agent's state goes first, so that no loop still waiting types, presses or says anything more. Then each message:
   * refused, only while nothing of it was typed; in the prompt, its Enter held back; else unknown, and kept as words left in
   * the box. What is being pasted is waited for: until it ends, it is none of the three. A teammate's mailbox hears of one that
   * was typed, or may have been, as it does of any: told nothing, it hands the message to the next daemon, typed twice. A first
   * task of which nothing was typed goes back to its row, for the next daemon to type. A message the person's Stop came before
   * hears of that, as with no daemon stopping; and what a Stop's key on its way may put back in the box is kept as left there.
   * One still being written for an agent closed meanwhile is answered here too: nobody else would.
   */
  private async answerAll(): Promise<void> {
    this.stopping = true
    // A message whose engine's word is awaited: that engine runs on past this stop, and is taken to have it, as before (#6398).
    for (const state of this.states.values()) this.wordSaid(state, true)
    // Of an agent closed meanwhile only the message still being written is left to answer: it heard of all the others then.
    for (const state of this.forgotten.keys()) state.awaitingFingerprint = null
    const states = [...this.states, ...[...this.forgotten].map(([state, id]) => [id, state] as const)]
    this.states.clear()
    let refused = 0, inPrompt = 0, unknown = 0
    const refuse = (sessionId: string, { deliveryId, receipt, first }: Pick<HeldInput, 'deliveryId' | 'receipt' | 'first'>): void => {
      if (!stopAnswers(deliveryId, first)) return
      refused++
      this.rejectHeldMessage(sessionId, deliveryId, receipt, 'restarting')
    }
    const waits: Array<(late: Promise<undefined>) => Promise<unknown>> = []
    for (const [sessionId, state] of states) {
      const { underWay } = state
      if (state.cancelling) this.teamBack(state)
      this.tellDropped(sessionId, state)
      // The delivery being written is not the message that awaits its turn.
      const deliveryId = underWay && state.deliveryId
      if (underWay) state.deliveryId = undefined
      if (this.answerTyped(sessionId, state)) unknown++
      // Null once the person stopped it: it is typed nowhere then.
      const row = state.firstTaskRow
      const giveBack = (late: Promise<undefined>): Promise<unknown> =>
        Promise.race([this.untypeFirstTask(sessionId, this.controlSession(sessionId)?.agentId ?? sessionId, row!), late])
      if (row !== null && (state.firstTaskAhead || (underWay?.first && !underWay.paste))) waits.push(giveBack)
      // A delivery answered already, as one taken back, is told nothing more.
      const answers = !!underWay && (deliveryId !== undefined || personsOwn(underWay)) && stopAnswers(deliveryId)
      const notTyped = ({ going, receipt }: UnderWay): void => {
        if (!answers) return
        if (going()) refuse(sessionId, { deliveryId, receipt })
        else this.neverTyped(sessionId, deliveryId, receipt)
      }
      if (underWay && !underWay.paste) notTyped(underWay)
      for (const item of state.held) if (!item.cancelled) refuse(sessionId, item)
      for (const item of state.queue) refuse(sessionId, item)
      if (underWay?.paste) waits.push(async (late) => {
        const { session, content, receipt, first, going, paste } = underWay
        const team = deliveryId?.startsWith('team:') === true
        const ended = await Promise.race([paste!.catch(() => undefined), late])
        const result = ended === undefined ? cutShort(underWay) : ended
        const stopped = !going() || state.attempt?.stopped === true
        if (result === null) this.deps.left?.stop(session.agentId)
        // Cut short with its words in the box, nobody has kept them yet: whatever its sender is told.
        else if (ended === undefined && enterWithheldReason(result)) this.deps.left?.keep(session.agentId, content, underWay.typedInto, false)
        if (result !== null && wasTyped(result) && stopped && !team) {
          this.delivery(sessionId, deliveryId, 'unknown', 'cancelled_after_paste')
          receipt?.('cancelled')
        } else if (result !== null && enterWithheldReason(result)) {
          this.deps.left?.stop(session.agentId)
          if (team) this.delivery(sessionId, deliveryId, 'queued', 'enter_withheld')
          if (!answers) return
          inPrompt++
          // Of a message with pictures the box may hold only part, which an Enter would send alone ([withheldText]).
          const withheld = enterWithheldReason(result)!
          const words = withheld.startsWith('pictures_') ? withheldText(session.engine, withheld)
            : underWay.pictures ? picturesLeftText(session.engine, null) : messageStillWaitsText(session.engine)
          this.delivery(sessionId, deliveryId, 'unknown', 'enter_withheld')
          receipt?.('withheld', words)
          this.deps.onError(sessionId, words)
        } else if (result !== null && !wasTyped(result)) {
          notTyped(underWay)
          if (first && row !== null) await giveBack(late)
        } else {
          if (result !== null && stopped) this.delivery(sessionId, deliveryId, 'unknown', 'cancelled_after_paste')
          else if (result !== null) this.delivery(sessionId, deliveryId, 'delivered')
          else if (team) this.delivery(sessionId, deliveryId, 'unknown', 'dispatch_ambiguous')
          state.deliveryId = deliveryId
          state.awaitingFingerprint = fingerprint(content)
          state.awaitingJoined = undefined
          state.awaitingContent = content
          state.awaitingPictures = undefined
          state.awaitingIn = underWay.typedInto
          // Not a person's command typed at work: a mark of one before says nothing of it.
          state.awaitingRefusable = false
          state.awaitingReceipt = receipt
          state.awaitingPersons = personsOwn(underWay)
          state.ambiguousDispatch = result === null || (typeof result !== 'boolean' && result.state !== 'succeeded')
          if (this.answerTyped(sessionId, state)) unknown++
        }
      })
    }
    if (waits.length) {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<undefined>((resolve) => { timer = setTimeout(resolve, ANSWER_WITHIN_MS, undefined) })
      await Promise.all(waits.map((wait) => wait(late)))
      clearTimeout(timer)
    }
    if (refused + inPrompt + unknown) console.log(`[inject] stopping · refused=${refused} · in_prompt=${inPrompt} · unknown=${unknown}`)
  }

  /** A stop's answer to the message typed last, if its turn was not seen: whether it is unknown what became of it. One sent
   *  at once ([sentAtOnce]) was said so, and is counted; one nobody here is told of is only kept. One sent at once is kept too
   *  where a Stop's key on its way may put it back in the box. */
  private answerTyped(sessionId: string, state: InputState): boolean {
    const session = this.controlSession(sessionId)
    const tell = state.deliveryId !== undefined ? stopAnswers(state.deliveryId)
      : state.awaitingReceipt !== undefined || (state.awaitingPersons === true && state.awaitingFingerprint !== null)
    const sent = !!session && !state.ambiguousDispatch && this.sentAtOnce(session, state, state.awaitingContent ?? '')
    if (tell && !sent) this.failAmbiguousSubmission(sessionId, state)
    else if (tell) {
      if (state.cancelling) this.keepGivenUp(sessionId, state)
      this.finishDelivery(sessionId, state, 'unknown', TYPED_MID_TURN)
      this.settle(state, 'taken')
    } else if (!sent || state.cancelling) this.keepGivenUp(sessionId, state)
    // The check armed for it ends there ([armSubmitCheck]), and a Stop's key that lands after this has nothing more to say of it.
    state.awaitingFingerprint = null
    state.deliveryId = undefined
    return tell && !sent
  }

  /** Cursor leaves the previous prompt on its "→" line after the turn, and a message typed onto it went as one run-on
   *  prompt with it (the adapter logged a turn starting with the previous message's text). Only that echo is cleared:
   *  never a person's draft, which a blind C-u wiped with it (#4843, #4850). After a restart no turn has started here, and
   *  the echo left on the line was typed onto, or held a delivery as a draft until it was refused (#4857): the prompt is
   *  the transcript's last, read once. With none read, nothing on the line can be told from a draft, so nothing is cleared.
   *  [current]: whether the write still stands, as its caller checks it after this. */
  private async clearLastPromptEcho(session: RegisteredSession, state: InputState, current: () => boolean): Promise<void> {
    if (state.lastPrompt === null && this.deps.readLastPrompt) {
      const read = await this.deps.readLastPrompt(session).catch(() => null)
      // A turn that started during the read has the newer prompt.
      if (state.lastPrompt === null) state.lastPrompt = read ?? ''
    }
    const capture = state.lastPrompt && current() ? await this.deps.capture?.(session.agentId) : null
    // The read can take seconds (core/engines/readers.ts), the capture a moment: no key goes to an agent closed or refused
    // by a move meanwhile.
    if (!capture || !current() || this.deps.moveGate?.refused(session.agentId)) return
    if (cursorComposerEchoes(capture, state.lastPrompt ?? '')) await this.key(session.agentId, 'C-u')
  }

  /** What the pane asks of the message being [writing], and tells it. */
  private typingOf(writing: UnderWay): Typing {
    return { goes: () => !writing.over, at: (step, into) => {
      writing.step = step
      if (into) writing.typedInto = into
    }, ...(writing.pictures && { pictures: writing.pictures }) }
  }

  /** Preserve the established injection path for every caller that opts out of receipts. */
  private async injectLegacy(sessionId: string, session: RegisteredSession, content: string, receipt?: MessageReceipt, firstPaste?: number): Promise<void> {
    const state = this.state(sessionId), writing = state.underWay!, { going } = writing
    const current = (): boolean => this.states.get(sessionId) === state && this.controlSession(sessionId) !== undefined
    const gone = (outcome: MessageOutcome = 'agent_gone'): void => {
      receipt?.(outcome, GONE)
      if (this.states.get(sessionId) !== state) return
      console.warn(`[inject] ${sid(sessionId)} abort · agent no longer available`)
      this.deps.onError(sessionId, GONE)
    }
    const refuse = (outcome: MessageOutcome, words: string, asked?: true): void => {
      receipt?.(outcome, words, asked)
      this.deps.onError(sessionId, words)
    }
    const valid = await this.deps.validateRuntime(session)
    if (!current()) { gone(); return }
    if (!valid) {
      console.warn(`[inject] ${sid(sessionId)} abort · engine=${session.engine} · process not running`)
      refuse('runtime_gone', 'This agent process is no longer running.')
      return
    }
    if (this.refuseHeldMessage(sessionId, undefined, receipt)) return
    if (session.engine === 'cursor') {
      // A person's message from the app clears only the last prompt's echo, as a delivery does: a blind C-u wiped a draft
      // typed in the terminal (#4850). From an app that sends marksPuts, with a draft there, the message waits for it to leave
      // the box (#6217).
      await this.clearLastPromptEcho(session, state, current)
      if (!current()) { gone(); return }
    }
    const waitingForEngine = this.engineReady(sessionId, session, false)
    if (waitingForEngine) {
      await waitingForEngine
      // Seconds may have passed: the agent may have been closed, or its process ended.
      if (!current()) { gone(); return }
      const stillValid = await this.deps.validateRuntime(session)
      if (!current()) { gone(); return }
      if (!stillValid) {
        console.warn(`[inject] ${sid(sessionId)} abort · engine=${session.engine} · process not running`)
        refuse('runtime_gone', 'This agent process is no longer running.')
        return
      }
    }
    if (!current()) { gone(); return }
    // A person's message from an app that marks its puts waits for a box read empty, as a delivery does, unless the record of
    // those puts lets it in (#6217); the agent's first task does not, nor an older app's message, typed as on 0.7.98.
    const holds = writing.first || !writing.from ? undefined : 'person'
    // On an engine typed into between turns only, a turn begun meanwhile (its draft sent) takes it back to the queue.
    let written: boolean | TerminalActionResult
    try {
      written = await this.injectWhenLeased(state, () => {
        const typed = (replace?: Replace): Promise<boolean | TerminalActionResult> => {
          state.observedStart = undefined
          // What an earlier try read of the box is no more: a try that reads none keeps nothing of it ([typedInto]).
          writing.putsAt = undefined
          writing.joined = undefined
          writing.alone = undefined
          writing.keys = state.handTyped
          return going() ? this.deps.inject(session.agentId, content, holds, this.typingOf(writing), holds && this.boxPuts(sessionId, state, session, writing, replace)) : stoppedFirst()
        }
        // Only a person's app's message takes the place of what a Stop put back: a local tool's has no client (#6252).
        const replace = holds && typeof writing.from?.client === 'string' && this.backOf(sessionId, state, session)
        return replace instanceof Promise ? replace.then(typed) : typed()
      },
        current, () => this.deps.moveGate?.refused(session.agentId) === true, firstPaste, holds === 'person' && !this.typesWhileBusy(session.engine),
        (why) => {
          receipt?.waits?.(behindText(session.engine, why))
          this.deps.onError(sessionId, behindText(session.engine, why))
        }, () => this.waitsForBox(sessionId, state, session, receipt, writing.sentAt))
    } finally {
      state.boxWait = false
    }
    if (wasTyped(written)) state.boxSince = undefined
    if (this.stopping) return
    // A turn of the same words before its Enter goes in is another message's, queued before it say.
    const delivery = !enterWithheldReason(written) ? written : await this.finishTyped(sessionId, state, session, written, current, undefined, receipt,
      () => { state.observedStart = undefined })
    if (delivery === null) return
    const accepted = wasTyped(delivery)
    if (!current()) { gone(accepted ? 'ambiguous' : 'agent_gone'); return }
    if (gaveWay(delivery)) { this.putBack(state, { content, receipt, firstPaste, sentAt: writing.sentAt, from: writing.from, heard: writing.heard, pictures: writing.pictures }); return }
    if (wasStoppedFirst(delivery)) { this.neverTyped(sessionId, undefined, receipt); return }
    if (typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.dispatch === 'not_started' && delivery.reason === 'held') {
      this.rejectHeldMessage(sessionId, undefined, receipt); return
    }
    const withheld = enterWithheldReason(delivery)
    if (withheld) {
      // Typed, its Enter not pressed: never pressed later either, which would send it into whatever is open.
      console.warn(`[inject] ${sid(sessionId)} typed, not sent · engine=${session.engine} · ${withheld} opened before Enter`)
      refuse('withheld', withheldText(session.engine, withheld))
      return
    }
    if (paneNotReady(delivery)) {
      receipt?.('not_submitted', NOT_ACCEPTED)
      this.paneNeverReady(sessionId, session)
      return
    }
    if (boxNotEmpty(delivery)) {
      console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · a prompt stayed in its box for ${PANE_WAIT_MAX_MS / 1000} s`)
      refuse('held', boxNotSentText(this.deps.computerName?.() ?? null))
      return
    }
    if (!accepted) {
      // Its writer's end of pictures not put (`pictures_<end>`, core/input.ts): nothing of it is left in the box.
      if (typeof delivery !== 'boolean' && delivery.state === 'failed' && delivery.reason.startsWith('pictures_')) {
        console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · ${delivery.reason}`)
        refuse('paste_failed', pictureNotTakenText(session.engine))
        return
      }
      const held = heldBack(delivery)
      if (held) {
        console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · ${held}`)
        refuse('held', messageHoldText(session.engine, held), held === 'permission_open' || held === 'question_open' || held === 'resume_open' || undefined)
        return
      }
      if (leftUnreadable(delivery)) {
        console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · its box, with words left in it, could not be read`)
        refuse('held', messageUnreadableText(session.engine, this.deps.left?.entered(session.agentId) === true))
        return
      }
      console.warn(`[inject] ${sid(sessionId)} paste failed · engine=${session.engine} · target=${session.agentId}`)
      refuse('paste_failed', 'The message could not be delivered to the agent.')
      return
    }
    console.log(`[inject] ${sid(sessionId)} paste ok · engine=${session.engine} · target=${session.agentId} · len=${content.length}`)
    // Nothing typed before it waits in the engine's queue.
    if (!state.turnOpen) state.teamUnread = []
    // Typed into the app's own words it read in the box exactly: they went with it, and each of their messages is sent, said
    // once. Its turn records them joined (#6217), and so they are kept, for a Stop that puts them back. Only its own receipt
    // goes with them: the earlier ones are told sent here, and a copy of one sent again hears so by its id ([take]), so a
    // Stop and a join again never tell them twice, nor pile them up.
    const own = writing.joined
    if (own && state.typedUnread.length && own.text === state.typedUnread.map((typed) => typed.text).join('\n')) state.typedUnread = []
    const typedText = own ? own.text + content : content
    this.typedInto(state, session, typedText, true, writing.putsAt, receipt ? [receipt] : [])
    state.appBack = undefined
    for (const earlier of own?.receipts ?? []) earlier.became?.('sent')
    const joined = own && turnKey(own.text + content)
    // A Stop since its Enter: it is over, and the check below would press Enter again on words the engine put back in its box.
    if (state.attempt?.stopped) { receipt?.('cancelled'); return }
    // The one typed before it, never refused, was taken as the message before this one.
    this.settle(state, 'taken')
    const started = state.observedStart === undefined ? undefined : await this.startedAs(session, state, content, joined, writing.pictures?.files.length)
    // The engine's reader may answer after the daemon began to stop, the agent was closed, or a Stop came: each ends it as
    // before the wait, and no check of its Enter is armed on words a Stop put back.
    if (this.stopping) return
    if (!current()) { gone('ambiguous'); return }
    if (state.attempt?.stopped) { receipt?.('cancelled'); return }
    if (started !== undefined) {
      // Its start, told before its write returned, found it not typed yet, and so it was filed as typed into that very turn
      // ([typedInto]): it began the turn, and the record holds it as the engine reads it, as a start told after its Enter has it.
      this.readUnread(state, typedText)
      const { prompt, recorded } = started
      if (recorded && state.recorded === recorded && turnKey(prompt) === turnKey(typedText)) recorded.fingerprint = fingerprint(prompt)
      // Its own turn runs already. Awaited, it would hold the pane from an answer to that turn's question until it ends.
      receipt?.('started')
      this.deps.onSubmitted?.(sessionId, content)
      return
    }
    this.keepAhead(state)
    state.awaitingReceipt = receipt
    state.awaitingOver = receipt && typeof delivery !== 'boolean' && delivery.state === 'succeeded' ? delivery.over : undefined
    state.awaitingAlone = writing.alone === true && (typeof delivery === 'boolean' || delivery.state === 'succeeded') && this.typesWhileBusy(session.engine)
    state.awaitingRefusable = state.turnOpen && this.refusedWhileBusy(session.engine, content)
    // A slash command starts no turn to say so later, and what it opened, or did not, is on the screen.
    state.awaitingTypedOver = writing.keys !== state.handTyped && !COMMAND.test(content)
    // Sent, whatever becomes of that turn. Its count still comes with its end ([settle]).
    if ((typeof delivery === 'boolean' || delivery.state === 'succeeded') && !state.awaitingTypedOver && this.sentAtOnce(session, state, content)) {
      this.onWord(state, (taken) => taken ? receipt?.became?.('sent') : receipt?.became?.('unknown', NOT_CONFIRMED))
    }
    state.awaitingFingerprint = fingerprint(content)
    state.awaitingJoined = joined
    state.awaitingContent = content
    state.awaitingPictures = writing.pictures?.files.length
    state.awaitingIn = writing.typedInto
    state.retries = 0
    state.observes = 0
    state.ambiguousDispatch = typeof delivery !== 'boolean' && delivery.dispatch === 'possibly_executed'
    this.pasted(state, firstPaste, personsOwn(writing))
    state.awaitingFrom = writing.from
    this.deps.onSubmitted?.(sessionId, content)
    this.armSubmitCheck(sessionId, delivery === written ? session : this.enteredSession(session), state)
  }

  /** The message awaited, if any, is one typed ahead of the next ([InputState.ahead]). */
  private keepAhead(state: InputState): void {
    const { ahead, awaitingFingerprint } = state
    if (awaitingFingerprint) state.ahead = [...(ahead.length < MAX_AHEAD ? ahead : ahead.slice(1)), awaitingFingerprint]
  }

  /**
   * The message awaiting confirmation was pasted: its bound runs from now, or from [firstPaste] for one typed again after
   * it was cleared, which stays cleared. Any other message may be cleared once of its own, but a first task, which is
   * one message until it ends, its hand-over again included. [persons]: [InputState.awaitingPersons], of the message pasted,
   * which need not be the one being written.
   */
  private pasted(state: InputState, firstPaste: number | undefined, persons: boolean): void {
    const now = (this.deps.now ?? Date.now)()
    if (now - state.pastedAt >= ITEM_TTL_MS) state.ahead = []
    state.pastedAt = firstPaste ?? now
    state.adopted = false
    state.awaitingPersons = persons
    if (firstPaste === undefined && !state.firstTask) state.cleared = false
  }

  private async inject(sessionId: string, session: RegisteredSession, content: string, deliveryId?: string, receipt?: MessageReceipt, firstPaste?: number): Promise<void> {
    if (this.refuseHeldMessage(sessionId, deliveryId, receipt)) return
    const state = this.state(sessionId)
    if (!deliveryId) {
      // A local submission keeps its original scheduling. Overlap removes our ability
      // to attribute a later terminal turn to the lamp; it must not block local input.
      this.finishDelivery(sessionId, state, 'unknown', 'prompt_mismatch')
      if (!receipt) return this.injectLegacy(sessionId, session, content, undefined, firstPaste)
      // A write that threw may have typed something: unknown, and thrown on as before.
      return this.injectLegacy(sessionId, session, content, receipt, firstPaste).catch((error: unknown) => {
        receipt('ambiguous')
        throw error
      })
    }
    const writing = state.underWay!, { going } = writing, typing = this.typingOf(writing)
    state.deliveryId = deliveryId
    state.deliveryFingerprint = undefined
    state.dispatching = true
    state.cancelled = false
    state.attempt = {}
    try {
      const valid = await this.deps.validateRuntime(session)
      if (state.cancelled || this.states.get(sessionId) !== state) return
      if (!valid) {
        console.warn(`[inject] ${sid(sessionId)} abort · engine=${session.engine} · process not running`)
        this.finishDelivery(sessionId, state, 'rejected', 'runtime_gone_pre_paste')
        if (!deliveryId.startsWith('team:')) this.deps.onError(sessionId, 'This agent process is no longer running.')
        return
      }
      if (this.deps.moveGate?.refused(session.agentId)) { this.finishDelivery(sessionId, state, 'rejected', 'held'); receipt?.('held'); return }
      // Before the team's own check of the pane, which a reader not yet up cannot read either.
      const waitingForEngine = this.engineReady(sessionId, session, deliveryId.startsWith('team:'))
      if (waitingForEngine) {
        await waitingForEngine
        if (state.cancelled || this.states.get(sessionId) !== state) return
        const stillValid = await this.deps.validateRuntime(session)
        if (state.cancelled || this.states.get(sessionId) !== state) return
        if (!stillValid) {
          console.warn(`[inject] ${sid(sessionId)} abort · engine=${session.engine} · process not running`)
          this.finishDelivery(sessionId, state, 'rejected', 'runtime_gone_pre_paste')
          if (!deliveryId.startsWith('team:')) this.deps.onError(sessionId, 'This agent process is no longer running.')
          return
        }
      }
      if (deliveryId.startsWith('team:')) {
        const held = this.deps.beforeTeamWrite ? await this.deps.beforeTeamWrite(session, deliveryId) : 'team_waiting_unavailable'
        if (state.cancelled || this.states.get(sessionId) !== state) return
        if (held) { this.notTyped(sessionId, session, state, held); return }
      }
      if (session.engine === 'cursor' && !deliveryId.startsWith('team:')) {
        if (this.deps.moveGate?.refused(session.agentId)) { this.finishDelivery(sessionId, state, 'rejected', 'held'); receipt?.('held'); return }
        // A delivery waits for an empty box, so the last prompt's echo alone is cleared (#4843).
        await this.clearLastPromptEcho(session, state, () => !state.cancelled && this.states.get(sessionId) === state)
      }
      if (state.cancelled || this.states.get(sessionId) !== state) return
      // Typed into a turn already running, an engine that takes typing mid-turn holds it as that turn's follow-up (#4836).
      // A turn that ends during the paste leaves it typed into an idle pane, and one that starts during it is read from
      // [observedStart]: either way its own turn settles it. A start seen during an earlier write belongs to no delivery.
      let intoRunningTurn = this.typesWhileBusy(session.engine) && state.turnOpen
      state.observedStart = undefined
      state.writing = true
      const written = await this.injectWhenLeased(state, !deliveryId.startsWith('team:')
        ? () => going() ? this.deps.inject(session.agentId, content, 'delivery', typing) : stoppedFirst()
        // Never ahead of a Stop's key on its way, which could clear it from the box unread.
        : async () => !going() ? stoppedFirst() : state.cancelling ? terminalActionNotStarted('team_waiting_control')
          : this.deps.injectTeam ? this.deps.injectTeam(session.agentId, content, deliveryId, typing) : this.deps.inject(session.agentId, content, undefined, typing),
      () => !state.cancelled && this.states.get(sessionId) === state, () => this.deps.moveGate?.refused(session.agentId) === true, firstPaste,
      !this.typesWhileBusy(session.engine), (why) => { if (!deliveryId.startsWith('team:')) this.deps.onError(sessionId, behindText(session.engine, why)) })
      if (this.stopping) return
      if (wasTyped(written) && this.states.get(sessionId) === state) {
        if (!intoRunningTurn && !state.turnOpen) state.teamUnread = []
        this.typedInto(state, session, content, false)
        if (fromTeammate(deliveryId) && this.typesWhileBusy(session.engine)) {
          state.teamUnread = [...state.teamUnread, content].slice(-MAX_QUEUE_ITEMS)
          state.teamSession = { ...structuredClone(session), processIdentity: writing.typedInto ?? session.processIdentity }
          // Its key went in first, with this one not among those told of then.
          if (state.attempt?.keyIn) this.teamBack(state)
        }
      }
      // One that waited for its Enter is typed into the turn running by then, not the one it was pasted in.
      const delivery = !enterWithheldReason(written) ? written : await this.finishTyped(sessionId, state, session, written,
        () => !state.cancelled && this.states.get(sessionId) === state, deliveryId, receipt,
        () => { intoRunningTurn = state.turnOpen; state.observedStart = undefined })
      state.writing = false
      if (delivery === null) return
      if (state.cancelled || this.states.get(sessionId) !== state) return
      if (gaveWay(delivery)) {
        // Still on its way, said so already: it is no longer the delivery the pane is typing.
        state.deliveryId = undefined
        this.putBack(state, { content, deliveryId, receipt, firstPaste, sentAt: writing.sentAt })
        return
      }
      if (wasStoppedFirst(delivery)) {
        // Any but a teammate's was over at the Stop itself, once its key was in ([interrupted]).
        const id = state.deliveryId
        state.deliveryId = undefined
        if (id) this.neverTyped(sessionId, id, receipt)
        return
      }
      const refused = typeof delivery !== 'boolean' && delivery.dispatch === 'not_started' ? delivery.reason : null
      // Typed, or perhaps, as a Stop's key went in: over, as any other's is at the Stop itself ([interrupted]).
      if (refused === null && state.attempt?.stopped) this.finishDelivery(sessionId, state, 'unknown', 'cancelled_after_paste')
      if (refused === 'held') { this.finishDelivery(sessionId, state, 'rejected', 'held'); receipt?.('held'); return }
      if (refused?.startsWith('team_waiting_') || (refused === TERMINAL_LEASE_REFUSED && deliveryId.startsWith('team:'))) {
        this.notTyped(sessionId, session, state, refused)
        return
      }
      const withheld = enterWithheldReason(delivery)
      if (withheld) {
        // Typed, its Enter not pressed: never pressed later either, which would send it into whatever is open.
        console.warn(`[inject] ${sid(sessionId)} typed, not sent · engine=${session.engine} · ${withheld} opened before Enter`)
        this.finishDelivery(sessionId, state, 'rejected', 'enter_withheld')
        if (!deliveryId.startsWith('team:')) this.deps.onError(sessionId, withheldText(session.engine, withheld))
        return
      }
      const held = heldBack(delivery)
      if (held) {
        console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · ${held}`)
        this.finishDelivery(sessionId, state, 'rejected', held)
        // An Agent Messages turn is automatic, and its mailbox hears of the refusal; anyone else's is a person's to see.
        if (!deliveryId.startsWith('team:')) this.deps.onError(sessionId, messageHoldText(session.engine, held))
        return
      }
      if (leftUnreadable(delivery)) {
        console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · its box, with words left in it, could not be read`)
        this.finishDelivery(sessionId, state, 'rejected', LEFT_UNREADABLE)
        if (!deliveryId.startsWith('team:')) this.deps.onError(sessionId, messageUnreadableText(session.engine, this.deps.left?.entered(session.agentId) === true))
        return
      }
      if (boxNotEmpty(delivery)) {
        console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · a draft stayed in its box for ${PANE_WAIT_MAX_MS / 1000} s`)
        this.finishDelivery(sessionId, state, 'rejected', 'draft_open')
        if (!state.draftTold) this.deps.onError(sessionId, 'A message was not typed: your draft stayed in the prompt.')
        state.draftTold = true
        return
      }
      if (paneNotReady(delivery)) {
        this.finishDelivery(sessionId, state, 'rejected', 'not_submitted')
        this.paneNeverReady(sessionId, session)
        return
      }
      if (!wasTyped(delivery)) {
        console.warn(`[inject] ${sid(sessionId)} paste failed · engine=${session.engine} · target=${session.agentId}`)
        this.finishDelivery(sessionId, state, 'rejected', 'paste_failed')
        this.deps.onError(sessionId, 'The message could not be delivered to the agent.')
        return
      }
      console.log(`[inject] ${sid(sessionId)} paste ok · engine=${session.engine} · target=${session.agentId} · len=${content.length}`)
      state.draftTold = false
      // A Stop settled it meanwhile. Awaited now, it would be taken for the person's own message, its Enter pressed again.
      if (state.deliveryId !== deliveryId) return
      if (intoRunningTurn && state.turnOpen && state.observedStart === undefined && (typeof delivery === 'boolean' || delivery.state === 'succeeded')
        && !this.refusedWhileBusy(session.engine, content)) {
        // The same turn ran from before the paste to after it: the engine holds the message as its follow-up, as a person's
        // typed mid-turn is settled `taken`. No turn of its own may come to say so (Codex steers the running turn), so it
        // is settled now, nothing awaits it, no Enter is pressed again, and the next delivery goes at once. Written, and
        // `unknown`, never `started`, which says the turn running is its own: a quiet line (an agent browser's ready or
        // stopped) said so made that turn, the person's, end with no recap and no notification (core/deliveries.ts).
        state.dispatching = false
        const id = state.deliveryId
        state.deliveryId = undefined
        state.deliveryFingerprint = undefined
        // Said delivered no sooner: a sender hears no more after it (messages/mailbox.ts), nor that it was not confirmed.
        const waits = this.onWord(state, (taken) => {
          if (taken) this.delivery(sessionId, id, 'delivered')
          this.delivery(sessionId, id, 'unknown', taken ? TYPED_MID_TURN : 'dispatch_ambiguous')
        })
        // Until then its mailbox gives it no other way: the agent would read it twice.
        if (waits && id?.startsWith('team:')) this.delivery(sessionId, id, 'queued', 'entered')
        this.deps.onSubmitted?.(sessionId, content)
        return
      }
      // A person's message typed before it, into an engine that takes typing mid-turn, was taken as the message before this
      // one, as [injectLegacy] settles it: the turn that starts next is read against this one's text.
      this.settle(state, 'taken')
      this.keepAhead(state)
      state.awaitingFingerprint = fingerprint(content)
      state.awaitingJoined = undefined
      state.deliveryFingerprint = state.awaitingFingerprint
      state.awaitingContent = content
      state.awaitingPictures = undefined
      state.awaitingIn = writing.typedInto
      // Not a person's command typed at work: a mark of one before says nothing of it.
      state.awaitingRefusable = false
      state.retries = 0
      state.observes = 0
      state.ambiguousDispatch = typeof delivery !== 'boolean' && delivery.dispatch === 'possibly_executed'
      this.pasted(state, firstPaste, false)
      state.dispatching = false
      this.delivery(sessionId, state.deliveryId, 'delivered')
      if (state.observedStart !== undefined) {
        const observed = state.observedStart
        state.observedStart = undefined
        this.onTurnStarted(sessionId, observed)
      }
      this.deps.onSubmitted?.(sessionId, content)
      this.armSubmitCheck(sessionId, delivery === written ? session : this.enteredSession(session), state)
    } catch {
      if (this.stopping) return
      this.finishDelivery(sessionId, state, state.writing || state.awaitingFingerprint ? 'unknown' : 'rejected', state.writing || state.awaitingFingerprint ? 'dispatch_ambiguous' : 'runtime_gone_pre_paste')
      this.deps.onError(sessionId, NOT_CONFIRMED)
    } finally {
      state.writing = false
      state.dispatching = false
      // What waits goes as [drainNow] allows: for an engine that takes typing mid-turn, a delivery behind this one goes
      // while the turn runs, whether this one was typed, refused or given up.
      this.drainOne(sessionId, state)
    }
  }

  /** A teammate's message was refused, nothing of it typed: its mailbox tries it again. The mailbox logs what the pane holds it
   *  for, not that a Stop came first. */
  private notTyped(sessionId: string, session: RegisteredSession, state: InputState, reason: string): void {
    if (state.cancelling || state.attempt?.stopped) console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · a Stop came first · ${reason}`)
    this.finishDelivery(sessionId, state, 'rejected', reason)
  }

  private armSubmitCheck(sessionId: string, session: RegisteredSession, state: InputState): void {
    if (state.timer) clearTimeout(state.timer)
    state.timer = setTimeout(() => {
      state.timer = null
      if (!state.awaitingFingerprint || this.inTurn(session, state)) return
      // Nothing is read or pressed while an answer holds the pane, a write is in it or another check reads it (the message
      // typed after this one): looked at again after, uncounted.
      if (state.controlLocked || state.pasting || state.checking) { this.armSubmitCheck(sessionId, session, state); return }
      // Taken in the same tick: an answer waits for the check until it returns, as for a write ([acquireControl]).
      state.checking = true
      const retry = this.retrySubmit(sessionId, session, state).finally(() => { state.checking = false })
      const { deliveryId, awaitingReceipt, pastedAt } = state
      void retry.catch((error: unknown) => {
        if (this.stopping) return
        console.warn(`[inject] ${sid(sessionId)} check after the paste failed · engine=${session.engine} · ${errorKind(error)}`)
        // A person's message only while it is the one awaited: its turn may have opened, or the next one been typed, meanwhile.
        // A first task is never given up here ([firstTaskEnded]).
        const awaited = state.awaitingPersons && state.awaitingFingerprint !== null && awaitingReceipt === state.awaitingReceipt && pastedAt === state.pastedAt
        if (deliveryId || (awaited && !this.inTurn(session, state))) this.failAmbiguousSubmission(sessionId, state)
      })
    }, this.deps.submission.policy(session.engine)?.verifyMs ?? (session.engine === 'opencode'
        ? OPENCODE_SUBMIT_VERIFY_MS
        : session.engine === 'pi'
          ? PI_SUBMIT_VERIFY_MS
          : session.engine === 'hermes'
            ? HERMES_SUBMIT_VERIFY_MS
            : session.engine === 'commandcode'
              ? COMMANDCODE_SUBMIT_VERIFY_MS
              : session.engine === 'devin'
                ? DEVIN_SUBMIT_VERIFY_MS
                : session.engine === 'muse'
                  ? MUSE_SUBMIT_VERIFY_MS
                  : session.engine === 'amp'
                    ? AMP_SUBMIT_VERIFY_MS
                    : session.engine === 'kilo'
                      ? KILO_SUBMIT_VERIFY_MS
                      : session.engine === 'grok'
                        ? GROK_SUBMIT_VERIFY_MS
                        : session.engine === 'copilot'
                          ? COPILOT_SUBMIT_VERIFY_MS
                          : session.engine === 'openclaw'
                            ? OPENCLAW_SUBMIT_VERIFY_MS
                      : SUBMIT_VERIFY_MS))
  }

  private async retrySubmit(sessionId: string, session: RegisteredSession, state: InputState): Promise<void> {
    if (this.inTurn(session, state) && !state.deliveryId) return
    if (state.deliveryId?.startsWith('team:')) {
      // Team traffic is automatic. A missing transcript start is not permission to press Enter
      // again: the message may already be in the engine's queue. Inbox/reply correlation can
      // still finish the exchange even when the terminal receipt remains uncertain.
      if (++state.observes <= SUBMIT_MAX_OBSERVES) this.armSubmitCheck(sessionId, session, state)
      else this.failAmbiguousSubmission(sessionId, state)
      return
    }
    /** Its box was read just now, and still holds the message. */
    let inBox = false
    if (session.engine === 'cursor') {
      const capture = await this.deps.capture?.(session.agentId)
      if (!state.awaitingFingerprint || this.inTurn(session, state)) return
      if (await this.dialogOverComposer(sessionId, session, state, capture)) return
      const draftPending = !!capture && cursorComposerContains(capture, state.awaitingContent ?? '')
      if (state.ambiguousDispatch && !draftPending) {
        this.failAmbiguousSubmission(sessionId, state)
        return
      }
      if (capture && cursorSubmissionAccepted(capture, state.awaitingContent ?? '')) {
        if (state.deliveryId && ++state.observes > SUBMIT_MAX_OBSERVES) {
          this.failAmbiguousSubmission(sessionId, state)
          return
        }
        // The transcript hook can trail the TUI by a moment. Observe again without pressing Enter:
        // another Enter here would duplicate a running/queued follow-up.
        this.armSubmitCheck(sessionId, session, state)
        return
      }
      if (!draftPending) {
        console.warn(`[inject] ${sid(sessionId)} not accepted · engine=cursor · composer clear of draft`)
        state.awaitingFingerprint = null
        state.awaitingContent = null
        this.settle(state, 'not_submitted', NOT_ACCEPTED)
        this.finishDelivery(sessionId, state, 'unknown', 'not_submitted')
        this.deps.onError(sessionId, NOT_ACCEPTED)
        return
      }
      // Nothing here sends or clears it later: the next message is typed behind it.
      inBox = true
    } else if (session.engine === 'openclaw') {
      await this.retryOpenclaw(sessionId, session, state)
      return
    } else if (session.engine === 'opencode' || session.engine === 'kilo' || session.engine === 'pi' || session.engine === 'hermes' || session.engine === 'muse'
      || session.engine === 'amp' || session.engine === 'grok' || session.engine === 'copilot') {
      // OpenCode has no composer glyph, and the submitted text stays visible in the message area, so a
      // pane scrape can't tell "still in the composer" from "already sent". Rely purely on the reader-
      // derived turn_started (a new user row in opencode.db) to clear awaitingFingerprint; if it hasn't
      // arrived yet, fall through to a bounded retry-Enter, then error.
      if (!state.awaitingFingerprint || this.inTurn(session, state)) return
      if (state.ambiguousDispatch) {
        this.failAmbiguousSubmission(sessionId, state)
        return
      }
    } else {
      // An engine whose policy says its own code reads the pane, and Command Code: verify against the terminal
      // before pressing Enter again or declaring failure.
      const capture = await this.deps.capture?.(session.agentId)
      if (!state.awaitingFingerprint || this.inTurn(session, state)) return
      if (await this.dialogOverComposer(sessionId, session, state, capture)) return
      // Command Code writes the user line to its transcript only once the model has finished THINKING, so
      // the turn_started this used to wait for can be half a minute late on a real task — and the user
      // watched the terminal accept the message and start working while the device claimed it had been
      // refused. The pane says so immediately: a running turn shows "esc to interrupt". Treat that as the
      // acceptance it is, rather than timing out into an error the user can see is false.
      if (capture && session.engine === 'commandcode' && /esc to interrupt/i.test(visibleTerminal(capture))) {
        console.log(`[inject] ${sid(sessionId)} accepted (agent working) · engine=commandcode`)
        this.settle(state, 'taken')
        // Keep the optional delivery fingerprint for the real transcript start.
        // Visible work confirms acceptance; it must not be timed out as a failed submit.
        state.awaitingFingerprint = null
        state.awaitingContent = null
        state.observes = 0
        state.ambiguousDispatch = false
        return
      }
      if (capture) {
        // The engine's own reading for one with a policy; the core's for the others.
        const prompt = state.awaitingContent ?? ''
        const reading = this.deps.submission.policy(session.engine)
          ? await this.deps.submission.read(this.readingSession(session), capture, prompt).catch(() => null)
          : { draft: composerHolds(capture, prompt), composer: composerShown(capture) }
        if (this.states.get(sessionId) !== state || !state.awaitingFingerprint || this.inTurn(session, state)) return
        // No reading is no evidence (the engine's reader unavailable, or the agent rebound while it read): never
        // an Enter on it, and never a claim the message was or was not taken, as for an unreadable screen.
        if (!reading) {
          this.failAmbiguousSubmission(sessionId, state)
          return
        }
        if (!reading.draft) {
          this.leftComposer(sessionId, session, state, reading.composer)
          return
        }
        // There still, it is in no turn yet: one of other words that begins now says nothing of it.
        state.awaitingAlone = false
        // With no composer drawn, the whole pane was read, and a message taken is on it too. An engine's own reader says
        // whether it found its box: only a box read to hold the words says they still wait there (#6057's line was told of
        // Codex's footer, #6110).
        inBox = 'box' in reading ? reading.box !== 'unreadable' : reading.composer
      }
      // capture === null (dep missing / unreadable) → fall through to today's blind retry/error so a
      // real delivery failure is never hidden.
      if (!capture && state.ambiguousDispatch) {
        this.failAmbiguousSubmission(sessionId, state)
        return
      }
    }
    if (state.retries >= SUBMIT_MAX_RETRIES) {
      this.notAccepted(sessionId, session, state, `gave up after ${state.retries} retries`, inBox)
      return
    }
    await this.resubmit(sessionId, session, state)
  }

  /**
   * OpenClaw's pane says what became of a message before any Enter: one it refused (Gateway not connected, history not
   * loaded, a run going) is back in its input box, and its status line says when it can send. Only the user row
   * confirms one, so a window ends here: on a pane that cannot send, waiting without counting it; on a ready one, an
   * Enter only when its box holds the message (never a second paste). One its history did not load refused is cleared
   * from the box ([clearRefused]).
   */
  private async retryOpenclaw(sessionId: string, session: RegisteredSession, state: InputState): Promise<void> {
    // A write that may have gone through is given up, but a first task's, which is never given up here: its box says
    // whether OpenClaw refused it, and an unread pane gets no Enter.
    if (state.ambiguousDispatch && !state.firstTask) {
      this.failAmbiguousSubmission(sessionId, state)
      return
    }
    const capture = await this.deps.capture?.(session.agentId)
    if (this.states.get(sessionId) !== state || !state.awaitingFingerprint || state.turnOpen) return
    const screen = capture ? readOpenclawScreen(capture) : null
    if (screen?.state === 'no-history' && !state.cleared && openclawBoxExactly(screen.box, screen.boxHidden, state.awaitingContent ?? '')
      && await this.clearRefused(sessionId, session, state)) return
    const inBox = !!screen && openclawBoxHolds(screen.box, state.awaitingContent ?? '', screen.boxHidden)
    if (screen && screen.state !== 'ready') {
      if (state.firstTask || (this.deps.now ?? Date.now)() - state.pastedAt < PANE_WAIT_MAX_MS) this.armSubmitCheck(sessionId, session, state)
      else this.notAccepted(sessionId, session, state, `its pane could not send for ${PANE_WAIT_MAX_MS / 1000} s`, inBox)
      return
    }
    // A first task is never given up here: the binding pass bounds it from the agent's launch (core/agents/bind.ts).
    if (state.retries >= SUBMIT_MAX_RETRIES && !state.firstTask) {
      this.notAccepted(sessionId, session, state, `gave up after ${state.retries} retries`, inBox)
      return
    }
    // An empty box sent the message, and other text in it is the person's, which an Enter would send. With no reading,
    // the blind Enters every engine gets, and no more; none for a task an earlier daemon typed, which may not be in the box.
    if (screen ? inBox
      : !state.adopted && state.retries < SUBMIT_MAX_RETRIES && !state.ambiguousDispatch) {
      await this.resubmit(sessionId, session, state, !screen)
      return
    }
    state.retries++
    this.armSubmitCheck(sessionId, session, state)
  }

  /**
   * A message OpenClaw refused into its box while its history did not load was never sent: OpenClaw sends nothing until
   * a load works, and the binding pass types `/session`, which loads it again, only into an empty box. So a box that
   * shows exactly the message, whole, is cleared, once a message: Ctrl+U `openclawClearKeys` times (never Ctrl+C, on which
   * OpenClaw exits while disconnected), then the box is read again, and anything left there (the person typed meanwhile)
   * stops it. Emptied, a message waits untyped as any message does while the pane cannot send, its bound still from its
   * first paste, and is typed again from the empty box: its one send. A first task is cleared its own way
   * ([clearFirstTask]). Whether the paste is awaited no more; false only while it still is.
   */
  private async clearRefused(sessionId: string, session: RegisteredSession, state: InputState): Promise<boolean> {
    const content = state.awaitingContent ?? ''
    const keys = openclawClearKeys(content)
    if (keys === null) return false
    if (state.firstTask) return this.clearFirstTask(sessionId, session, state, content, keys)
    state.cleared = true
    const left = await this.pressClear(sessionId, session, state, keys)
    if (!this.awaited(sessionId, state)) return true
    if (left !== '') return false
    const { awaitingReceipt, deliveryId, pastedAt, awaitingPersons, awaitingFrom } = state
    state.awaitingFingerprint = null
    state.awaitingContent = null
    state.ambiguousDispatch = false
    state.awaitingReceipt = undefined
    state.deliveryId = undefined
    state.deliveryFingerprint = undefined
    // Typed again as a drained message is: through the move gate, so never into a pane being replaced.
    this.putBack(state, { content, deliveryId, receipt: awaitingReceipt, firstPaste: pastedAt, sentAt: pastedAt, from: awaitingPersons ? awaitingFrom : undefined })
    this.drainOne(sessionId, state)
    return true
  }

  /**
   * [clearRefused] for the first task (decision 7). Its row says waiting untyped before the first key, so a daemon that
   * stops meanwhile types it again only into an empty box; a row that did not take it back is asked again at the next
   * window. Then the box is read again, and pressed only while it still shows exactly the task: the person may have typed
   * while the row was written. Emptied, its wait here ends, and the binding pass types it from its row, ahead of the
   * messages sent after it ([heldBehindFirstTask]). Anything else (the box changed, a key refused, a box not read, a turn
   * meanwhile) and the row says typed again, as the box does ([keepFirstTaskTyped]).
   */
  private async clearFirstTask(sessionId: string, session: RegisteredSession, state: InputState, content: string, keys: number): Promise<boolean> {
    const row = state.firstTaskRow ?? content
    if (!await this.untypeFirstTask(sessionId, session.agentId, row)) return !this.awaited(sessionId, state)
    const capture = this.awaited(sessionId, state) ? await this.deps.capture?.(session.agentId).catch(() => null) : null
    const screen = capture ? readOpenclawScreen(capture) : null
    if (this.awaited(sessionId, state) && screen?.state === 'no-history' && openclawBoxExactly(screen.box, screen.boxHidden, content)) {
      state.cleared = true
      if (await this.pressClear(sessionId, session, state, keys) === '' && this.awaited(sessionId, state)) {
        state.awaitingFingerprint = null
        state.awaitingContent = null
        state.ambiguousDispatch = false
        state.firstTaskAhead = true
        return true
      }
    }
    return this.keepFirstTaskTyped(sessionId, session.agentId, state, row, content)
  }

  /** The first task's row moved back from typed to waiting untyped (`untypeFirstTask`): whether that is saved. */
  private async untypeFirstTask(sessionId: string, agentId: string, row: string): Promise<boolean> {
    const untype = this.deps.untypeFirstTask
    if (!untype) return false
    const untyped = await untype(agentId, row).catch((error: unknown) => {
      console.warn(`[inject] ${sid(sessionId)} openclaw · first task not taken back · ${errorKind(error)}`)
      return null
    })
    if (untyped === false) console.warn(`[inject] ${sid(sessionId)} openclaw · first task not taken back · its row does not hold it typed`)
    return untyped === true
  }

  /**
   * A first task's clear that did not end in an empty box: its row, which says waiting untyped, says typed again, as the
   * box does, so nothing types it a second time from there. Still the first task, it is awaited as before (an Enter only
   * on a box that holds it); taken by its turn or stopped meanwhile, its row lets it go. A row that cannot say typed again
   * is left as it says: the task is typed from there only into an empty box, and gets no key from here; one taken or
   * stopped is then let go at its hand-over. Whether the paste is awaited no more.
   */
  private async keepFirstTaskTyped(sessionId: string, agentId: string, state: InputState, row: string, content: string): Promise<boolean> {
    if (this.states.get(sessionId) !== state) return true
    const retyped = await this.deps.retypeFirstTask?.(agentId, row).catch((error: unknown) => {
      console.warn(`[inject] ${sid(sessionId)} openclaw · first task not typed again on its row · ${errorKind(error)}`)
      return false
    }) === true
    if (this.states.get(sessionId) !== state) return true
    if (!state.firstTask) {
      if (retyped) this.deps.onFirstTaskTaken?.(sessionId)
      else state.firstTaskDropped = true
      return true
    }
    if (!retyped) {
      state.awaitingFingerprint = null
      state.awaitingContent = null
      state.ambiguousDispatch = false
      state.firstTaskAhead = true
      return true
    }
    state.awaitingFingerprint = fingerprint(content)
    state.awaitingJoined = undefined
    state.awaitingContent = content
    state.awaitingPictures = undefined
    return false
  }

  /** Presses Ctrl+U [keys] times into the box, then reads what is left there: null when it is not read, or the message is
   *  no longer awaited. A key refused presses no more. */
  private async pressClear(sessionId: string, session: RegisteredSession, state: InputState, keys: number): Promise<string | null> {
    let pressed = 0
    state.clearing = true
    try {
      for (; pressed < keys; pressed++) {
        const key = await this.key(session.agentId, 'C-u').catch(() => false)
        if (!this.awaited(sessionId, state)) return null
        if (typeof key === 'boolean' ? !key : key.state !== 'succeeded') break
      }
      const capture = await this.deps.capture?.(session.agentId).catch(() => null)
      if (!this.awaited(sessionId, state)) return null
      const left = capture ? readOpenclawScreen(capture).box : null
      if (left === '') console.log(`[inject] ${sid(sessionId)} openclaw · refused message cleared · ${pressed} keys`)
      else console.warn(`[inject] ${sid(sessionId)} openclaw · refused message not cleared · ${pressed} keys, its box ${left === null ? 'not read' : 'not empty'}`)
      return left
    } finally {
      state.clearing = false
    }
  }

  /** Whether the message pasted into [sessionId]'s pane is still awaited: no turn has settled it, and the agent is there. */
  private awaited(sessionId: string, state: InputState): boolean {
    const session = this.controlSession(sessionId)
    return this.states.get(sessionId) === state && !!state.awaitingFingerprint && !(session ? this.inTurn(session, state) : state.turnOpen)
  }

  /**
   * Whether what [id]'s OpenClaw box shows is Harness's: a write or a command of its own is being typed into the pane (a
   * message waiting untyped for the pane to be able to send is not), the box is being cleared, or it shows the message
   * awaiting confirmation. On a pane that can send ([pane] `ready`), that is what the message's Enter would send
   * ([retryOpenclaw]), a long one scrolled in its box included; on any other, the message exactly, whole, as only that
   * is ever cleared (decision 1). Any other text is the person's, which Harness never clears.
   */
  ownsBox(id: string, box: string | null, hidden: OpenclawBoxHidden, pane?: OpenclawScreen['state']): boolean {
    const state = this.states.get(id)
    if (!state) return false
    if (state.controlLocked || state.clearing || (state.writes !== undefined && !waitingUntyped(state))) return true
    if (state.awaitingContent === null) return false
    return pane === 'ready' ? openclawBoxHolds(box, state.awaitingContent, hidden) : openclawBoxExactly(box, hidden, state.awaitingContent)
  }

  /** The message awaiting confirmation is given up, [why]: the person is told the agent did not accept it, and the app that sent
   *  it that it waits in the prompt when it does ([inBox]), where Harness ([keepGivenUp]) or the next Enter there sends it. */
  private notAccepted(sessionId: string, session: RegisteredSession, state: InputState, why: string, inBox: boolean): void {
    this.keepGivenUp(sessionId, state)
    console.warn(`[inject] ${sid(sessionId)} not accepted · engine=${session.engine} · ${why}`)
    state.awaitingFingerprint = null
    state.awaitingContent = null
    state.ambiguousDispatch = false
    if (inBox) state.awaitingReceipt?.became?.('in_prompt', messageStillWaitsText(session.engine))
    this.settle(state, 'not_submitted', NOT_ACCEPTED)
    this.finishDelivery(sessionId, state, 'unknown', 'not_submitted')
    this.deps.onError(sessionId, NOT_ACCEPTED)
  }

  /** A message its OpenClaw pane could not send for PANE_WAIT_MAX_MS, typed nowhere: the person is told the
   *  agent did not take it. */
  private paneNeverReady(sessionId: string, session: RegisteredSession): void {
    console.warn(`[inject] ${sid(sessionId)} not typed · engine=${session.engine} · its pane could not send for ${PANE_WAIT_MAX_MS / 1000} s`)
    this.deps.onError(sessionId, NOT_ACCEPTED)
  }

  /** One retry of the message awaiting confirmation: its submit key, pressed again. [unreadPresses]: on a screen not read too. */
  private async resubmit(sessionId: string, session: RegisteredSession, state: InputState, unreadPresses = false): Promise<void> {
    const valid = await this.deps.validateRuntime(session)
    // Each wait may outlast the message: the agent forgotten, or its turn started, meanwhile. A key pressed then would
    // land in a pane no message of this agent awaits.
    if (this.states.get(sessionId) !== state || !state.awaitingFingerprint || this.inTurn(session, state)) return
    if (!valid) {
      const words = 'This agent process is no longer running.'
      this.finishDelivery(sessionId, state, 'unknown', 'runtime_gone_post_paste')
      this.settle(state, 'runtime_gone', words)
      state.awaitingFingerprint = null
      state.awaitingContent = null
      state.ambiguousDispatch = false
      this.deps.onError(sessionId, words)
      return
    }
    // Read right before the key, every engine: a question asked there took the message, and the key would answer it, as any
    // other screen of the engine's own there would take it. A screen not read, captured or not, gets no key: looked at again,
    // bounded, then not confirmed; but OpenClaw's, whose own read chose the blind Enters on a pane it could not read
    // ([retryOpenclaw]) (#6176).
    const capture = await this.deps.capture?.(session.agentId)
    if (!this.awaited(sessionId, state)) return
    if (capture !== undefined) {
      const screen = capture === null ? null : await this.deps.readScreen(this.readingSession(session), capture)
      if (!this.awaited(sessionId, state)) return
      if (!screen && !unreadPresses) {
        if (!state.ambiguousDispatch && state.observes < SUBMIT_MAX_OBSERVES) {
          state.observes++
          this.armSubmitCheck(sessionId, session, state)
        } else this.failAmbiguousSubmission(sessionId, state)
        return
      }
      // Whatever it holds takes the box's place there, and the key would go to it: settled as over a composer, no key.
      if (screen?.messageHold) {
        await this.overComposer(sessionId, session, state, capture, screen.messageHold)
        return
      }
    }
    state.retries++
    // While its turn runs, only looked at again: an Enter there may answer what the turn asks meanwhile, and its engine
    // refuses the command again. One pressed once the turn is over sends it.
    if (state.turnOpen) {
      this.armSubmitCheck(sessionId, session, state)
      return
    }
    // Said once the engine is known to be there: an engine that exited gets no Enter, and the log used
    // to claim one anyway.
    console.log(`[inject] ${sid(sessionId)} resubmit Enter · engine=${session.engine} · retry=${state.retries}/${SUBMIT_MAX_RETRIES}`)
    // Only the submit key is retried. The prompt body is never pasted twice.
    const { awaitingFingerprint } = state
    // Whether a turn ran as the key was written, not as its write is answered: a turn's end may come in between.
    let atRest = false
    const delivery = await this.key(session.agentId, 'Enter', () => {
      atRest = !state.turnOpen
      return this.states.get(sessionId) === state && state.awaitingFingerprint === awaitingFingerprint && !this.inTurn(session, state)
        && !state.cancelling && !state.pasting
    })
    if (this.states.get(sessionId) !== state || !state.awaitingFingerprint || this.inTurn(session, state)) return
    // Pressed with no turn running, its Enter is one at rest: the box says what became of it, as of one typed then.
    if (atRest) state.awaitingRefusable = false
    state.ambiguousDispatch = typeof delivery === 'boolean'
      ? !delivery
      : delivery.dispatch === 'possibly_executed'
    this.armSubmitCheck(sessionId, session, state)
  }

  /**
   * Our text left the composer: submitted, or queued by the TUI as a follow-up while busy. A real
   * turn_started will confirm and clear this; keep observing (bounded) WITHOUT pressing Enter — a second
   * Enter could double-submit a queued follow-up — and WITHOUT a spurious error.
   */
  private leftComposer(sessionId: string, session: RegisteredSession, state: InputState, composer: boolean): void {
    if (state.observes < SUBMIT_MAX_OBSERVES) {
      state.observes++
      console.log(`[inject] ${sid(sessionId)} accepted (queued/submitted) · engine=${session.engine} · observe=${state.observes}/${SUBMIT_MAX_OBSERVES}`)
      this.armSubmitCheck(sessionId, session, state)
      return
    }
    // An ambiguous dispatch with no visible draft still may have run. It can never justify Enter.
    if (state.ambiguousDispatch) {
      this.failAmbiguousSubmission(sessionId, state)
      return
    }
    // One its engine may have refused at work ([awaitingRefusable]) may have been dropped from the box there.
    if (state.deliveryId || !composer || state.awaitingRefusable) {
      // A receipt promises a correlated turn, which the pane alone cannot prove. Report unknown,
      // also when no composer is visible. Never retry Enter into a dialog or a new human draft.
      // Not where a turn runs, whose own screen may hide the box, nor for a refusable one: nothing says a command went in.
      this.failAmbiguousSubmission(sessionId, state, !state.turnOpen && !state.awaitingRefusable)
      return
    }
    // The paste succeeded and our text left the composer. Stop polling without claiming that the
    // agent started or failed. Its real turn event can arrive much later; pressing Enter again can
    // submit somebody else's draft. This was the false "Claude didn't start" on a queued voice turn.
    console.log(`[inject] ${sid(sessionId)} submit left composer; awaiting agent turn · engine=${session.engine}`)
    this.keepAhead(state)
    state.awaitingFingerprint = null
    state.awaitingContent = null
    state.observes = 0
    this.settle(state, 'taken')
  }

  /**
   * A dialog, a menu or a view over the composer, settled without an Enter. The prompt line the retry
   * reads is then the transcript's echo of this very message, not a draft, and an Enter answers the
   * dialog: on a permission prompt, "1. Yes", a command nobody approved. A prompt or a question the
   * agent asks means the message was taken and its turn has reached a tool; anything else leaves it
   * unknown, as does any delivery with a receipt, which the pane alone cannot settle. A menu or a view in
   * the box's place says a slash command went in; its own suggestions do not, and a box that holds it under them is said so.
   */
  private async dialogOverComposer(sessionId: string, session: RegisteredSession, state: InputState, capture: string | null | undefined): Promise<boolean> {
    if (capture === undefined) return false
    const screen = await this.deps.readScreen(this.readingSession(session), capture)
    if (this.states.get(sessionId) !== state || this.inTurn(session, state) || !state.awaitingFingerprint) return true
    return this.overComposer(sessionId, session, state, capture, screen ? screen.messageHold : 'screen_unreadable')
  }

  /** [dialogOverComposer] for the [hold] read off [capture]. */
  private async overComposer(sessionId: string, session: RegisteredSession, state: InputState, capture: string | null,
    hold: MessageHold | null): Promise<boolean> {
    if (!hold) return false
    // A capture that failed says nothing yet: looked at again, bounded, with no Enter. Not so once a write may have gone through.
    if (capture === null && !state.ambiguousDispatch && state.observes < SUBMIT_MAX_OBSERVES) {
      state.observes++
      this.armSubmitCheck(sessionId, session, state)
      return true
    }
    const receipt = state.awaitingReceipt
    if (hold === 'popup_open' && receipt && !state.ambiguousDispatch) {
      // The whole box: the list drawn by it can name the command too.
      const reading = await this.deps.submission.read(this.readingSession(session), capture!, state.awaitingContent!).catch(() => null)
      if (!this.awaited(sessionId, state) || state.awaitingReceipt !== receipt) return true
      if (reading?.box === 'own') receipt.became?.('in_prompt', messageStillWaitsText(session.engine))
    }
    // A turn's own approval or question says nothing of a command its engine may have refused there ([awaitingRefusable]).
    if (state.deliveryId || (hold !== 'permission_open' && hold !== 'question_open') || (state.turnOpen && state.awaitingRefusable)) {
      // A view in the box's place says a command went in; not where a turn runs, whose own screen may hide the box.
      this.failAmbiguousSubmission(sessionId, state, !!capture?.trim() && hold !== 'popup_open' && hold !== 'screen_unreadable' && !state.turnOpen)
      return true
    }
    console.log(`[inject] ${sid(sessionId)} accepted (${hold} on screen) · engine=${session.engine}`)
    this.settle(state, 'taken')
    this.keepAhead(state)
    state.awaitingFingerprint = null
    state.awaitingContent = null
    state.observes = 0
    state.ambiguousDispatch = false
    return true
  }

  /** A message given up after its Enter may still be in the box: the next write there finishes it first (core/leftInBox.ts). */
  private keepGivenUp(sessionId: string, state: InputState): void {
    const agentId = this.controlSession(sessionId)?.agentId
    if (agentId && state.awaitingContent !== null) this.deps.left?.keep(agentId, state.awaitingContent, state.awaitingIn)
  }

  /** [wentIn] as [settle] takes it. A slash command that was sent is in no box, and what it opened is what the person asked
   *  for: called unsure, they would send it again, into that. */
  private failAmbiguousSubmission(sessionId: string, state: InputState, wentIn = false): void {
    const sent = this.commandSent(state, wentIn)
    if (!sent) this.keepGivenUp(sessionId, state)
    this.finishDelivery(sessionId, state, 'unknown', 'dispatch_ambiguous')
    this.settle(state, 'ambiguous', NOT_CONFIRMED, wentIn)
    state.awaitingFingerprint = null
    state.awaitingContent = null
    state.ambiguousDispatch = false
    if (!sent) this.deps.onError(sessionId, NOT_CONFIRMED)
  }

  private drainOne(sessionId: string, state: InputState): void {
    if (this.states.get(sessionId) !== state) return
    state.wake?.()
    // A queued message whose turn is due while the agent changes host goes behind what the gate holds.
    const agentId = this.controlSession(sessionId)?.agentId
    const gate = this.deps.moveGate
    if (agentId && gate?.holding(agentId)) {
      gate.enqueue(agentId, () => this.drainNow(sessionId, state),
        (why) => { if (this.states.get(sessionId) === state) this.rejectHeldQueue(sessionId, state, why) })
      return
    }
    void this.drainNow(sessionId, state)
  }

  private async drainNow(sessionId: string, state: InputState): Promise<void> {
    if (this.states.get(sessionId) !== state) return
    const agentId = this.controlSession(sessionId)?.agentId
    if (agentId && this.deps.moveGate?.refused(agentId)) { this.rejectHeldQueue(sessionId, state); return }
    this.dropExpired(sessionId, state)
    if (state.controlLocked || state.cancelling || heldBehindFirstTask(state)) return
    const session = this.controlSession(sessionId)
    const head = state.queue[0]
    // A delivery to an engine that takes typing mid-turn goes as one sent now would ([submitNow], #4836).
    const busyTyping = !!head?.deliveryId && !!session && this.typesWhileBusy(session.engine)
    if (!busyTyping && (state.turnOpen || state.settling || state.awaitingFingerprint)) return
    if (head?.deliveryId && deliveryOnItsWay(state)) return
    const next = state.queue.shift()
    if (!next) return
    if (!session) {
      this.delivery(sessionId, next.deliveryId, 'rejected', 'agent_gone')
      next.receipt?.('agent_gone', GONE)
      if (!next.deliveryId?.startsWith('team:')) this.deps.onError(sessionId, GONE)
      return
    }
    // A drained delivery must own the same write chain as a new person's message, through paste and Enter.
    await this.scheduleWrite(sessionId, next.content, next.sentAt, next.deliveryId, next.receipt, next.firstPaste, next.first, next.from, next.heard, next.pictures)
  }

  /**
   * A message that was on its way goes back to the head of the queue, behind only a first task waiting there: it was
   * cleared from its box ([clearRefused]) or gave way to the first task ([GAVE_WAY]). It was said to be on its way
   * already, and its bound runs from [item.firstPaste] when it was typed before.
   */
  private putBack(state: InputState, item: { content: string; deliveryId?: string; receipt?: MessageReceipt; firstPaste?: number; sentAt: number; from?: PutsFrom;
    heard?: BoxVerdict; pictures?: MessagePictures }): void {
    const queued: QueuedInput = { ...item, bytes: Buffer.byteLength(item.content, 'utf8'), expiresAt: Date.now() + ITEM_TTL_MS }
    state.queue.splice(state.queue[0]?.first ? 1 : 0, 0, queued)
  }

  private enqueue(sessionId: string, state: InputState, content: string, sentAt: number, deliveryId?: string, receipt?: MessageReceipt, from?: PutsFrom,
    pictures?: MessagePictures): void {
    const bytes = Buffer.byteLength(content, 'utf8')
    if (this.refusedFull(sessionId, state, bytes, deliveryId, receipt)) return
    state.queue.push({ content, bytes, expiresAt: Date.now() + ITEM_TTL_MS, deliveryId, ...(receipt ? { receipt } : {}), sentAt, ...(from ? { from } : {}), ...(pictures && { pictures }) })
    this.delivery(sessionId, deliveryId, 'queued')
  }

  /** A failed move refuses pending messages without deleting an in-flight turn or issuing Ctrl-C. */
  refuse(agentId: string): void {
    for (const [key, state] of this.statesOf(agentId)) { this.rejectHeldQueue(key, state); state.wake?.() }
  }

  /** [agentId]'s states, by what its input was addressed to: its id, its session's, or both. */
  private statesOf(agentId: string): Array<[string, InputState]> {
    const sessionId = this.controlSession(agentId)?.sessionId
    return [...this.states].filter(([id]) => id === agentId || id === sessionId)
  }

  private rejectHeldQueue(sessionId: string, state: InputState, why: HoldRefusal = 'held'): void {
    for (const item of state.queue.splice(0)) this.rejectHeldMessage(sessionId, item.deliveryId, item.receipt, why)
  }

  private rejectHeldMessage(sessionId: string, deliveryId?: string, receipt?: MessageReceipt, why: HoldRefusal = 'held'): void {
    this.delivery(sessionId, deliveryId, 'rejected', why)
    receipt?.(why === 'stopped' ? 'runtime_gone' : 'held', HOLD_REFUSAL_TEXT[why])
    if (!deliveryId?.startsWith('team:')) this.deps.onError(sessionId, HOLD_REFUSAL_TEXT[why])
  }

  private refuseHeldMessage(sessionId: string, deliveryId?: string, receipt?: MessageReceipt): boolean {
    const agentId = this.controlSession(sessionId)?.agentId
    if (!agentId || !this.deps.moveGate?.refused(agentId)) return false
    this.rejectHeldMessage(sessionId, deliveryId, receipt)
    return true
  }

  /** Refuse a message of [bytes] when the agent's queued and held messages are at their limits. */
  private refusedFull(sessionId: string, state: InputState, bytes: number, deliveryId?: string, receipt?: MessageReceipt): boolean {
    let waitingBytes = bytes
    for (const item of state.queue) waitingBytes += item.bytes
    for (const item of state.held) waitingBytes += item.bytes
    if (state.queue.length + state.held.length < MAX_QUEUE_ITEMS && waitingBytes <= MAX_QUEUE_BYTES) return false
    this.delivery(sessionId, deliveryId, 'rejected', 'queue_full')
    receipt?.('queue_full', QUEUE_FULL)
    if (!deliveryId?.startsWith('team:')) this.deps.onError(sessionId, QUEUE_FULL)
    return true
  }

  private dropExpired(sessionId: string, state: InputState): void {
    const now = Date.now()
    const words = 'A queued message expired before the agent became available.'
    const expiredLocalInput = state.queue.some(item => item.expiresAt <= now && !item.deliveryId?.startsWith('team:'))
    for (const item of state.queue) {
      if (item.expiresAt > now) continue
      this.delivery(sessionId, item.deliveryId, 'rejected', 'queue_expired')
      item.receipt?.('queue_expired', words)
    }
    state.queue = state.queue.filter((item) => item.expiresAt > now)
    if (expiredLocalInput) this.deps.onError(sessionId, words)
  }
}

function cursorComposerContains(capture: string, content: string): boolean {
  const visible = visibleTerminal(capture)
  const marker = visible.lastIndexOf('→')
  if (marker < 0) return false
  const expected = normalizedTerminalText(content)
  return !!expected && normalizedTerminalText(visible.slice(marker + 1)).includes(expected)
}

/** Cursor's composer holds [content] and nothing else, as its "→" line echoes a prompt it took: a draft beside the echo,
 *  on its line or wrapped onto the next, is not the echo. Whatever follows on later lines is its footer. Compared without
 *  whitespace: a prompt wraps at the row's end, inside a word too, and the pane read drops the row's trailing spaces. */
function cursorComposerEchoes(capture: string, content: string): boolean {
  const bare = (text: string): string => visibleTerminal(text).replace(/\s+/g, '')
  const lines = visibleTerminal(capture).split('\n')
  const marker = lines.findLastIndex((line) => line.includes('→'))
  const expected = bare(content)
  if (marker < 0 || !expected) return false
  let composer = bare(lines[marker].slice(lines[marker].lastIndexOf('→') + 1))
  for (const line of lines.slice(marker + 1)) {
    if (composer === expected) return true
    if (!expected.startsWith(composer)) return false
    composer += bare(line)
  }
  return composer === expected
}

function cursorSubmissionAccepted(capture: string, content: string): boolean {
  const visible = visibleTerminal(capture)
  if (/\bfollow-ups\b/i.test(visible)) return true
  if (/\b(?:Working|Running subagent|Thinking)\b/i.test(visible)) return true
  return !cursorComposerContains(visible, content)
}
