/**
 * The dial's words put into a Muse Code's box in a terminal that shows us its screen and takes a paste: kitty and WezTerm,
 * on macOS and Linux. (On Windows harness-pty does it, museConsole.ts.) They go as one bracketed paste, never as keys: what
 * may open over the box passes a paste by (1.5.5, measured). Then Enter goes, alone, once the box shows those very words.
 * Before the paste and again before Enter the box is read, then that the same process has its terminal and its log stands
 * as it was: the log last, as a timed job of Muse's is in it before it is on the screen. What opens over the box and is in
 * no log is seen by a look that is still fresh as Enter goes. What cannot be told is not typed.
 */
import type { Pane } from './adapter.js'
import { type Shown, boxHolds, museBox, roomFor } from './museBox.js'
import type { DialogFound, DialogMiss } from './screenRead.js'

/** The one pane a Muse's terminal made for it. */
export interface BoxPane {
  /** Its screen now; null when it was not read. */
  screen(): Promise<Shown | null>
  /** [words] as one bracketed paste, unless [still] says no as the command is to run; whether the command ran well. */
  paste(words: string, still: () => boolean): Promise<boolean>
  enter(still: () => boolean): Promise<boolean>
}

/** A terminal that can do that for a pane of its own, found by the process in it. */
export interface BoxTerminal {
  dialogPanes(found: readonly DialogFound[]): Promise<ReadonlyMap<number, Pane | DialogMiss>>
  boxScreen(pane: Pane): Promise<Shown | null>
  paste(pane: Pane, words: string, still: () => boolean): Promise<boolean>
  enter(pane: Pane, still: () => boolean): Promise<boolean>
}

/** Why the words are not known to be in, in harness-pty's own words for it (pty/src/typing.rs Refused). */
export type NotTyped = 'gone' | 'busy' | 'unread' | 'again' | 'failed' | 'mixed' | 'working' | 'unconfirmed' | 'left' | 'long'

export interface MuseTyping {
  pane: BoxPane
  /** Whether that very process still has its terminal, and then whether its log is as it was when its turn was over. */
  holds(): Promise<'ok' | 'gone' | 'working'>
  /** Whether no turn has begun and no question is open, by its hooks. */
  atPrompt(): boolean
  /** Takes the message; false for one taken before. */
  claim(): boolean
  now(): number
  after(ms: number, then: () => void): void
}

/** Between two looks at the box while Muse draws. */
const REDRAW_MS = 50
/** How long the box is waited for to show the words, and to empty after Enter. */
const SHOWS_MS = 2_000
/** Muse takes an Enter within about 100 ms of the letters before it as a line break. */
const SETTLE_MS = 200

/** How old the last look may be as Enter is to go, and how long its command may run then: what opens over the box and is
 *  in no log takes no key for a little longer than both. What a timed job opens may take one at once: the log tells of it
 *  first, and is asked last. A command ended by it may have pressed Enter, or not. */
const FRESH_MS = 200
export const ENTER_MS = 100
/** How often the box is looked at again for that. */
const LAST_LOOKS = 3

/** Muse shows a paste of more letters than this as its count alone (1.5.5, measured in kitty and WezTerm). */
const FOLDS_OVER = 1_000
/** What Muse says at its status row's right beside such a paste. */
const UNFOLD = / +Paste again to expand for editing\s*$/

const spaceless = (text: string): string => text.replace(/\s/gu, '')

export async function typeInBox(words: string, { pane, holds, atPrompt, claim, now, after }: MuseTyping): Promise<true | NotTyped> {
  const nap = (ms: number): Promise<void> => new Promise((then) => { after(ms, then) })
  // The box wraps the words over its rows, so blanks are not told apart; any other letter is.
  const ours = spaceless(words)
  const letters = [...words].length
  const folded = letters > FOLDS_OVER ? spaceless(`[Pasted Content ${letters} chars]`) : ours
  /** The screen once the words were pasted: beside a paste it folds, without Muse's word for it on its status row alone,
   *  the last under the box. */
  const screenNow = async () => {
    const shown = await pane.screen()
    if (!shown || folded === ours) return shown
    const status = shown.rows.findLastIndex((row) => row.trim() !== '')
    return { ...shown, rows: shown.rows.map((row, at) => at === status && at > shown.cursor.row + 1 ? row.replace(UNFOLD, '') : row) }
  }
  let pasted = false
  /** What stands in the box, without blanks, our words folded as our words; null while it is not known. */
  const look = async (): Promise<string | null> => {
    const shown = await screenNow()
    const box = shown && museBox(shown)
    if (!box || !('text' in box)) return null
    const text = spaceless(box.text)
    return text === folded && pasted ? ours : text
  }

  const shown = await pane.screen()
  if (!shown) return 'unread'
  const box = museBox(shown)
  if ('refused' in box) return box.refused
  if (box.text !== '') return 'busy'
  const room = roomFor(shown, words)
  if (room !== 'ok') return room
  const before = await holds()
  if (before !== 'ok') return before
  if (!atPrompt()) return 'working'
  if (!claim()) return 'again'

  pasted = await pane.paste(words, atPrompt)
  let most = 0
  for (const by = now() + SHOWS_MS; ;) {
    const seen = await look()
    if (seen === ours) break
    // A count says nothing of the letters: the person's own, or ours after all.
    if (seen === folded) return 'unconfirmed'
    // Fewer of ours: Muse still draws. Anything else, the person typed at that very moment: no Enter.
    if (seen !== null && !ours.startsWith(seen)) return 'mixed'
    most = Math.max(most, seen?.length ?? 0)
    if (now() >= by) return most > 0 ? 'left' : 'failed'
    await nap(REDRAW_MS)
  }
  await nap(SETTLE_MS)
  let at: number
  for (let looks = 1; ; looks++) {
    at = now()
    const last = await look()
    if (last !== ours) return last === null || ours.startsWith(last) ? 'left' : 'mixed'
    const still = await holds()
    if (still !== 'ok') return still === 'gone' ? 'gone' : 'left'
    if (now() - at <= FRESH_MS) break
    if (looks === LAST_LOOKS) return 'left'
  }
  if (!atPrompt()) return 'left'
  const entered = await pane.enter(() => atPrompt() && now() - at <= FRESH_MS)
  for (const by = now() + SHOWS_MS; ;) {
    const shown = await screenNow()
    const box = shown && museBox(shown)
    // On a screen of a turn too.
    const held = spaceless(shown && boxHolds(shown) || '')
    const there = held.startsWith(ours) || held.startsWith(folded)
    // Sent, the box empties or a turn begins. Where no Enter is known to have gone, another hand did either.
    if (entered && box && ('text' in box ? box.text === '' : box.refused === 'working' && !there)) return true
    if (now() >= by) return !there ? 'unconfirmed' : held === ours || held === folded ? 'left' : 'mixed'
    await nap(REDRAW_MS)
  }
}
