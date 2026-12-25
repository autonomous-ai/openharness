/**
 * Whether a prompt core typed into a pane was taken: the engine's reading of its own composer and of the
 * prompt as it recorded it. Core keeps the writer, the lease, every Enter and every verdict; an engine
 * only reads text core passes it and reports what it sees.
 */
import type { MessageHold } from './screen.js'

/** The key an engine may name after a message's Enter: a closed list, of one, so no screen can make core press another. */
export type NextKey = 'alt-m'

/**
 * The declared facts that time core's own decisions on the input path. Data, not code: core reads them
 * synchronously as a message arrives, without loading an interpreter or waiting on a worker.
 */
export interface SubmissionPolicy {
  /** The engine's own TUI takes a message typed while a turn runs and queues it itself. */
  readonly typesWhileBusy: boolean
  /** How long after Enter core waits for the turn to start before it reads the pane. */
  readonly verifyMs: number
  /**
   * How a message typed mid-turn is taken, as the Device is told: `native_queue` or `native_input`, or
   * `steering` from the release `steeringSince` ([major, minor]) on.
   */
  readonly busyInput: { readonly mode: 'native_queue' | 'native_input'; readonly steeringSince?: readonly [number, number] }
  /** Its code is asked, right after a message's Enter, which key comes next (`nextKey`). Absent: never asked, no wait. */
  readonly keyAfterEnter?: true
  /**
   * What the end of a message looks like when it opens the engine's list of suggestions, whose first row the message's Enter
   * would take instead of sending. Such a message is typed with one space after it, which keeps the list shut.
   */
  readonly opensList?: RegExp
  /** How the app's Stop ends a turn, where Ctrl-C does not; absent, Ctrl-C, whatever the screen shows. */
  readonly stop?: StopPolicy
  /** Without [stop], the key that ends a turn whose permission or question is open, its view scrolled over it or not
   *  (#6144), where Ctrl-C leaves it asking: the screen is read once for it first. Only an engine measured so declares
   *  it; absent, Ctrl-C there too. */
  readonly askedKey?: 'Escape'
  /** A turn that a No or an Esc to what it asked ends puts a message typed into it, and not yet read, back in its box, unsent. */
  readonly abortGivesBack?: true
  /**
   * It takes pictures from the clipboard into its box, as marks, each [apartMs] after the last or later. [dropsKeys]: it takes
   * none while it starts, so a Ctrl+V that shows nothing is pressed again. Absent: none from us.
   */
  readonly pictures?: { readonly apartMs: number; readonly dropsKeys: boolean }
}

/**
 * The app's Stop as a key pressed only while the screen reads a turn going on (`busy`), or one of [over] open, which the
 * key ends with the turn. A hold in [closes] takes the key for itself: pressed once for it, then the screen is read again.
 * While messages wait for the turn's next step (`waiting`), [waitingKey] in its place, which gives them back to the box;
 * with words in the box as well, where it would only clear them, nothing, and the person reads [unsentText].
 * After the key the screen is read until it shows the turn ended; where it doesn't, the person reads [notStoppedText].
 * Where only the command the turn waited on is left running, with an empty box and nothing asked, [endsBackground] ends
 * it; any other left running, the person reads [leftRunning].
 */
export interface StopPolicy {
  readonly key: 'Escape'
  readonly waitingKey: 'C-c'
  readonly unsentText: string
  readonly over: readonly MessageHold[]
  readonly closes: readonly MessageHold[]
  /** What the person reads when the screen still shows the turn going on after the key. */
  readonly notStoppedText: string
  /** The engine's command that ends what it runs in the background, typed into its empty box. */
  readonly endsBackground: string
  /** What the person reads of a command left running that the app does not end: one from before the turn runs too
   *  ([others]), the box holds their words ([unsent]), or both. */
  readonly leftRunning: { readonly others: string, readonly unsent: string, readonly both: string }
}

/** The pictures in a box, and no word of what else it holds. */
export interface BoxPictures {
  /** The numbers of its `[Image #n]`, in order, at most 64. */
  marks: readonly number[]
  /** What else it holds: the first 16 hex letters of its SHA-256, every space out; '' for nothing. */
  rest: string
  /** The cell its cursor is drawn at, counted from the box's first; null where none is drawn. */
  cursor: number | null
}

/** What a pane shows of a prompt core typed. Facts only: core decides whether Enter is pressed again. */
export interface SubmissionReading {
  /** The prompt's text is still in the composer: the box's rows hold it, unsent, where the engine's reader finds
   *  them; else the rows from the last prompt marker down (the whole pane when none is drawn). Not with another picture
   *  behind a prompt that begins with pictures: its Enter would send that too. */
  draft: boolean
  /** A row starts with a prompt marker: a composer is on screen. */
  composer: boolean
  /** The Device's stricter reading of the same: only the engine's own prompt rows count, and a pane
   *  with none drawn is unreadable rather than read whole. So is a box that shows what may be the prompt's end alone, and,
   *  its `box` then `other`, one with the prompt and another picture behind it: no draft, and not gone. */
  nativeDraft: 'pending' | 'clear' | 'unreadable'
  /** What the engine's input box holds, against the prompt: `own`, exactly it; `maybe`, what it would look like folded into
   *  the engine's label or shown in part, which a person's text could too; `empty`; `other`, text that is not the prompt;
   *  `unreadable`, no box on screen. */
  box: 'empty' | 'own' | 'maybe' | 'other' | 'unreadable'
  /** The pictures in it. Null with no box, with one that shows only part of what it holds, and for an engine that takes none. */
  pictures: BoxPictures | null
}

/** Where, in a prompt as the engine recorded it, the text that was typed lies: its own wrapping left out. */
export interface PromptSpan { start: number; end: number }

export interface EngineSubmission {
  readonly policy: SubmissionPolicy
  /** The pane after a paste, against the prompt typed into it. */
  read(capture: string, prompt: string): SubmissionReading
  /** A turn's prompt as the engine recorded it. */
  echo(recorded: string): PromptSpan
  /** The key to press now that [text] was typed and its Enter pressed, as [capture] shows the pane; null, none: unsure is none. */
  nextKey?(capture: string, text: string): NextKey | null
}
