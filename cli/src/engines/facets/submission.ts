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
  /** It writes a message down only once its prompt hook ran, which the core hears: a restart waits for that word, as for a
   *  write into its pane, and stopped before it the message was in no file (#6398). Absent: it says nothing as it takes one. */
  readonly takesByPromptHook?: true
  /** Its code is asked, right after a message's Enter, which key comes next (`nextKey`). Absent: never asked, no wait. */
  readonly keyAfterEnter?: true
  /**
   * What the end of a message looks like when it opens the engine's list of suggestions, whose first row the message's Enter
   * would take instead of sending. Such a message is typed with one space after it, which keeps the list shut.
   */
  readonly opensList?: RegExp
  /** What a message typed while a turn runs looks like where the engine may refuse it there and put it back in its box, unsent:
   *  never taken as that turn's follow-up, its box is read as for one typed at rest (#6398). */
  readonly refusedWhileBusy?: RegExp
  /** A turn that a No or an Esc to what it asked ends puts a message typed into it, and not yet read, back in its box, unsent. */
  readonly abortGivesBack?: true
  /** The keys that clear its box whole, pressed in turn [clearKeyGapMs] apart, and only right after a read of exactly the words
   *  they clear: on an empty box they do something else. Absent: Harness never clears its box (#6252). */
  readonly clearKeys?: readonly string[]
  /** How long between two of [clearKeys], for the engine to take them as one clear. */
  readonly clearKeyGapMs?: number
  /** Quote the path of a picture to paste on its own. Absent where the engine cannot read its marks. */
  readonly pictures?: { readonly quote: (path: string) => string }
}

/**
 * The app's Stop as a key pressed only while the screen shows the turn going on (ScreenReading.turn, else `busy`), or one of
 * [over] open, which the key ends with the turn. A list open over the box takes the key for itself, a hold in [closes] or one
 * the reader names: pressed once for it, then the screen is read again. After the key the screen is read until it shows the
 * turn ended; still going on, the key is pressed again, as one can go to a mode of the box's (Vim's), three times in all;
 * then the person reads [notStoppedText]. What only some engines need is optional, as measured on each.
 */
export interface StopPolicy {
  readonly key: 'Escape'
  readonly over: readonly MessageHold[]
  readonly closes: readonly MessageHold[]
  /** Its reader tells no turn of its own (ScreenReading.turn): it goes by `busy`, not working being over. */
  readonly byBusy?: true
  /** What the person reads when the screen still shows the turn going on after the key. */
  readonly notStoppedText: string
  /** While messages wait for the turn's next step (`waiting`), this key in [key]'s place, which gives them back to the box. */
  readonly waitingKey?: 'C-c'
  /** What the person reads with messages waiting and words in the box as well, where no key is pressed: it would only clear
   *  the words, or put the messages over them. */
  readonly unsentText?: string
  /** At a dialog of its own that [key] doesn't end (ScreenReading.turn, `asks`), this key in its place, once a Stop. */
  readonly asksKey?: 'C-c'
  /** Its turn over and sub-agents of it at work (ScreenReading.turn): [key] ends them all, pressed once a Stop and only into
   *  a box that is surely empty. Where it is not, or no key ends them, none is pressed and the person reads [text]. */
  readonly agents?: { readonly key?: 'C-c', readonly text: string }
  /** The engine's command that ends what it runs in the background, typed into its empty box where only the command the turn
   *  waited on is left running, with nothing asked; any other left running, the person reads [leftRunning]. */
  readonly endsBackground?: string
  /** What the person reads of a command left running that the app does not end: one from before the turn runs too
   *  ([others]), the box holds their words ([unsent]), or both. */
  readonly leftRunning?: { readonly others: string, readonly unsent: string, readonly both: string }
}

/** The pictures in a box, and no word of what else it holds. */
export interface BoxPictures {
  /** The numbers of its `[Image #n]`, in order, at most 64. */
  marks: readonly number[]
  /** What else it holds: the first 16 hex letters of its SHA-256, every space out; '' for nothing. */
  rest: string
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
  /** The box's rows are the prompt to the letter, every space and line break where it was typed: what a box is cleared on
   *  (#6252), and words left there are sent again on (#6394). [box] leaves spaces out, as rows wrap anywhere; a wrap is read so where
   *  the box's width is known. Absent: not read so. */
  exact?: true
  /** Why rows that read as the prompt, whole or in part, may not hold it: `hint`, some of them are drawn as a suggestion,
   *  which stands in an empty box or behind words typed; `label`, the prompt has the letters an engine draws for what it folds;
   *  `draft`, all of the box is in sight and is a part of the prompt alone, or a label that the same paste opens, so the prompt is
   *  typed there as behind any draft (#6394). */
  unsure?: 'hint' | 'label' | 'draft'
  /** The pictures in it. Null with no box, with one that shows only part of what it holds, and for an engine that takes none. */
  pictures?: BoxPictures | null
}

/** Where, in a prompt as the engine recorded it, the text that was typed lies: its own wrapping left out. */
export interface PromptSpan { start: number; end: number }

export interface EngineSubmission {
  readonly policy: SubmissionPolicy
  /** The pane after a paste, against the prompt typed into it. [columns]: how wide the pane is, where whoever asks knows it: a
   *  box that shows no width of its own is read to the letter over more than one row by that alone. */
  read(capture: string, prompt: string, columns?: number): SubmissionReading
  /** A turn's prompt as the engine recorded it. */
  echo(recorded: string): PromptSpan
  /** The key to press now that [text] was typed and its Enter pressed, as [capture] shows the pane; null, none: unsure is none. */
  nextKey?(capture: string, text: string): NextKey | null
}
