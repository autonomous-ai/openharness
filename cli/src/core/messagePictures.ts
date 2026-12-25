/**
 * A message's pictures, put into the agent's box one by one before its words (#6162): each onto the computer's clipboard,
 * Ctrl+V, and a wait until the box shows one `[Image #n]` more. All of them go in, or the message doesn't, and what went in is
 * taken out again where nothing else can be touched by it. A person may be asked something at any moment, and a key would
 * answer it: so every key follows a look at the screen of its own, and where a look leaves a doubt none is pressed.
 */
import type { MessageHold } from '../engines/facets/screen.js'
import type { BoxPictures, SubmissionPolicy } from '../engines/facets/submission.js'
import { clipboardTurn } from '../lib/clipboardTurn.js'
import { passingHold } from '../lib/messageHolds.js'
import type { OsClipboardImageResult } from '../lib/osClipboard.js'
import { terminalActionPossiblyExecuted, type TerminalActionResult } from '../lib/terminalTypes.js'

/** How a message's pictures ended, by a name for the log and the counts. */
export type PictureEnd = 'question_open' | 'not_taken' | 'shown_twice' | 'unknown_mark' | 'not_ours' | 'too_long' | 'clipboard_failed' | 'stopped'
/** One capture, read once: what is open on the screen, and what the box holds. */
export interface PictureLook { hold: MessageHold | null; box: BoxPictures | null }
export interface PictureHands {
  look(): Promise<PictureLook>
  /** Presses [key] if [allowed] still says so right before it goes in: what comes first, the pane's lease, can take seconds. */
  press(key: 'C-v' | 'BSpace', allowed: () => boolean): Promise<TerminalActionResult>
  copy(path: string): Promise<OsClipboardImageResult>
  /** No Stop since, and the daemon does not end. */
  goes(): boolean
  /** Told once, right before the first Ctrl+V. */
  pressing(): void
}
export type PutPictures =
  /** `marks`: every mark there now. `clean`: the box was empty before. */
  | { end: 'taken'; marks: readonly number[]; clean: boolean }
  /** Nothing was pressed: told as a message that meets it today. */
  | { end: 'untouched'; reason: string }
  /** `left`: something of it may still stand in the prompt. `hold`: a question's, as the last look read it. */
  | { end: PictureEnd; left: boolean; hold?: MessageHold }

/** For all of a message's pictures together. Past it no key is pressed any more. */
const MESSAGE_MS = 60_000
/** For one picture: an agent that is starting may take none at first, and a slow one shows its mark late. */
const PICTURE_MS = 15_000
/** How long a key's mark is waited for in the turn, and before a next key; how often an agent that waits for its turn is looked at. */
const TRY_MS = 1_000
/** For an agent that may drop a key, how long after the last one more mark is waited for: where a picture had two keys, and
 *  before anything is taken out. */
const LATE_MS = 2_000
/** For one that drops none, how long after its key it keeps the clipboard for its mark, and a failure waits for that. */
const SLOW_MS = 5_000
/** How long a Backspace may take to show. */
const SHOW_MS = 1_000
const LOOK_MS = 50
/** The oldest look a key goes in on, as the key after a message's Enter has it (core/input.ts). */
const FRESH_MS = 1_000

type PicturePolicy = NonNullable<SubmissionPolicy['pictures']>
type Look = PictureLook & { at: number }
type Untouched = Extract<PutPictures, { end: 'untouched' }>
/** What a look after a key says of the box. `again`: nothing new, so the key may be tried again. */
type Came = 'in' | 'again' | 'shown_twice' | 'unknown_mark'

const EMPTY: BoxPictures = { marks: [], rest: '', cursor: null }
const sleep = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms) })
const fresh = (look: Look): boolean => performance.now() - look.at < FRESH_MS
const refused = (key: TerminalActionResult): key is Extract<TerminalActionResult, { state: 'failed' }> => key.state === 'failed'

/** What is open there and only a person can end, whatever it is: no key of ours belongs in it. */
const open = ({ hold }: PictureLook): MessageHold | null => hold && !passingHold(hold) ? hold : null

/** One look. A screen caught between two frames, or not read at all, shows no box: it says nothing, and no key follows it. */
async function read(hands: PictureHands): Promise<Look> {
  const at = performance.now()
  const { hold, box } = await hands.look().catch((): PictureLook => ({ hold: null, box: null }))
  return { hold, box: hold !== null && passingHold(hold) ? null : box, at }
}

/** One key. What throws on its way may have gone in. */
const press = (hands: PictureHands, key: 'C-v' | 'BSpace', allowed: () => boolean): Promise<TerminalActionResult> =>
  hands.press(key, allowed).catch(() => terminalActionPossiblyExecuted('the key threw'))

function came(before: BoxPictures, box: BoxPictures): Came {
  const more = box.marks.length - before.marks.length
  if (more < 0 || box.rest !== before.rest || !before.marks.every((mark) => box.marks.includes(mark))) return 'unknown_mark'
  return more === 0 ? 'again' : more === 1 ? 'in' : 'shown_twice'
}

/** Puts [files] in, in order, as the engine's [policy] has it. It never throws: that would have the message written again, and
 *  the same pictures with it. */
export async function putPictures(files: readonly string[], policy: PicturePolicy, hands: PictureHands): Promise<PutPictures> {
  const until = performance.now() + MESSAGE_MS
  const goes = (): boolean => hands.goes() && performance.now() < until
  const over = (): PictureEnd => hands.goes() ? 'too_long' : 'stopped'
  /** The box before the first picture, and before the one going in. */
  let first = EMPTY, before = EMPTY
  let seen: Look = { hold: null, box: null, at: 0 }
  /** How many Ctrl+V of ours may stand in the box as a mark, or still come; and when the last was pressed. */
  let keys = 0, pressedAt = -Infinity
  let told = false
  let clip = null as Extract<OsClipboardImageResult, { state: 'written' }> | null

  const look = async (): Promise<Look> => (seen = await read(hands))
  const pause = async (at: number): Promise<void> => { while (goes() && performance.now() < at) await sleep(LOOK_MS) }
  /** Looks until the box is no longer as it [stood], or [at] has come. A question doesn't end it: a key is on its way, and
   *  whether its mark can be taken out again is seen only once it shows. */
  const watch = async (stood: BoxPictures, at: number): Promise<void> => {
    do { await sleep(LOOK_MS); await look() }
    while (goes() && performance.now() < at && (!seen.box || came(stood, seen.box) === 'again'))
  }

  /**
   * The look right before a key goes in, or for a mark that is late. Null: nothing is open and the box is as it was before this
   * picture, so a key may go in. A mark that came after its try is right only if nobody has copied since that try's own copy:
   * [ours], null before the first.
   */
  const ready = async (ours: (() => Promise<boolean>) | null): Promise<Came | PictureEnd | null> => {
    const { box } = await look()
    if (open(seen)) return 'question_open'
    if (!box) return 'again'
    if (!keys) first = before = box
    const now = came(before, box)
    if (now === 'again') return null
    return !ours ? 'unknown_mark' : await ours() ? now : 'not_ours'
  }

  /** [work] in a turn at the clipboard. The agent is looked at each second it waits for one: a question or a Stop ends that. */
  const inTurn = async <T>(work: (mine: () => boolean) => Promise<T>): Promise<T | PictureEnd> => {
    const wait = new AbortController()
    const lookOn = async (): Promise<void> => {
      while (!wait.signal.aborted) {
        await sleep(TRY_MS)
        const now = await read(hands)
        if (!wait.signal.aborted && (open(now) || !goes())) { seen = now; wait.abort() }
      }
    }
    const turn = clipboardTurn(({ mine }) => { wait.abort(); return work(mine) }, { until, signal: wait.signal })
    void lookOn()
    try {
      return await turn ?? (open(seen) ? 'question_open' : over())
    } catch { return 'clipboard_failed' } finally { wait.abort() } // a look and a key don't throw: the clipboard did
  }

  const putIn = async (file: string): Promise<'in' | PictureEnd | Untouched> => {
    let ours: (() => Promise<boolean>) | null = null, tries = 0
    /** Looks for a mark that is late, until [at]. A question or a Stop ends it at once. */
    const lateMark = async (at: number): Promise<Came | PictureEnd> => {
      while (goes() && performance.now() < at) {
        const now = await ready(ours)
        if (now && now !== 'again') return now
        await sleep(LOOK_MS)
      }
      return 'again'
    }
    const attempt = async (mine: () => boolean): Promise<Came | PictureEnd | Untouched> => {
      const early = await ready(ours)
      if (early) return early
      if (!goes() || !mine()) return 'again'
      const copied = await hands.copy(file)
      clip?.done?.()
      clip = copied.state === 'written' ? copied : null
      const stillOurs = clip?.stillOurs
      if (!stillOurs) return 'clipboard_failed'
      // Asked of the copy before, which this one has ended: a mark that shows only now is that key's, and nobody can say what
      // it found there.
      const late = await ready(ours)
      if (late) return late
      const allowed = (): boolean => goes() && mine() && fresh(seen)
      if (!allowed()) return 'again'
      if (!told) { told = true; hands.pressing() }
      const key = await press(hands, 'C-v', allowed)
      // Held up too long, by us, it is tried again; refused by the pane before anything went in, so is the message.
      if (refused(key)) return keys || !allowed() ? 'again' : { end: 'untouched', reason: key.reason }
      keys++
      tries++
      ours = stillOurs
      pressedAt = performance.now()
      await watch(before, pressedAt + TRY_MS)
      if (!goes()) return 'again'
      if (!await stillOurs()) return 'not_ours'
      if (open(seen)) return 'question_open'
      const shown = seen.box ? came(before, seen.box) : 'again'
      // An agent that drops no key is only slow. It keeps the clipboard a little longer: with another agent's copy on it, nobody
      // could say whose picture came.
      return shown === 'again' && !policy.dropsKeys ? lateMark(pressedAt + SLOW_MS) : shown
    }

    await pause(pressedAt + policy.apartMs)
    for (const began = performance.now(); ;) {
      if (!goes()) return over()
      // No second key into an agent that drops none: it would show the picture twice. The rest of the wait is outside the turn,
      // as other agents have pictures too.
      const late = tries > 0 && !policy.dropsKeys
      const tryAt = performance.now(), since = late ? pressedAt : began
      if (tryAt - since >= PICTURE_MS) return keys ? 'not_taken' : { end: 'untouched', reason: seen.hold ?? 'screen_unreadable' }
      const tried = await (late ? lateMark(pressedAt + PICTURE_MS).catch((): PictureEnd => 'clipboard_failed') : inTurn(attempt))
      if (tried === 'in') break
      if (tried !== 'again') return tried
      await pause(tryAt + TRY_MS)
    }
    let box = seen.box!
    if (tries > 1) {
      // The mark may be an earlier key's, only slow, and the last key's still to come: the same picture twice.
      await watch(box, pressedAt + LATE_MS)
      if (!goes()) return over()
      if (open(seen)) return 'question_open'
      box = seen.box ?? box
      const now = came(before, box)
      if (now !== 'in') return now === 'again' ? 'unknown_mark' : now
    }
    before = box
    keys = box.marks.length - first.marks.length // what an agent that was starting dropped won't come any more
    return 'in'
  }

  const failed = async (end: PictureEnd): Promise<PutPictures> => {
    let left = keys > 0
    // Under a question only where Claude Code's own row says that the keys are the box's; and never with something there that
    // nobody can name.
    if (left && (end === 'question_open' ? seen.hold === 'draft_open' : end !== 'unknown_mark')) {
      const marks = (): number => (seen.box ?? before).marks.length - first.marks.length
      if (marks() < keys) await watch(seen.box ?? before, pressedAt + (policy.dropsKeys ? LATE_MS : SLOW_MS))
      // Still to come from an agent that drops no key, and by now it may be a stranger's picture: told that nothing is left, the
      // person would send it with their next message.
      const owed = !policy.dropsKeys && marks() < keys && performance.now() < pressedAt + PICTURE_MS
      // Past a Stop or the 60 seconds nobody waited for a mark that may still come.
      if (goes() && !owed) {
        const asItWas = seen.box !== null && came(first, seen.box) === 'again'
        // More marks than keys of ours: one is the person's own.
        left = !asItWas && !(marks() <= keys && await takeOut(isEmpty(first), { ...hands, goes, look }))
      }
    }
    const hold = end === 'question_open' ? open(seen) : null
    return { end, left, ...(hold ? { hold } : {}) }
  }

  try {
    for (const file of files) {
      const end = await putIn(file)
      if (end !== 'in') return typeof end === 'string' ? await failed(end) : end
    }
    return { end: 'taken', marks: before.marks, clean: isEmpty(first) }
  } finally { clip?.done?.() }
}

const isEmpty = (box: BoxPictures): boolean => !box.marks.length && !box.rest

/**
 * Backspace until no mark is left. False, and no key more: the box was not [clean] before, it holds anything but marks,
 * something is open but Claude Code's permission or question over a box that holds something (`draft_open`), a Stop came, or
 * the last key does not show.
 *
 * Under that row the keys are the box's, and the person can't answer until it is empty. With the last mark gone the same keys
 * would be the answer. So each one waits until the screen shows what the one before it did.
 */
export async function takeOut(clean: boolean, hands: PictureHands): Promise<boolean> {
  if (!clean) return false
  for (let before: Look | null = null; ;) {
    const seen = await shown(before, hands)
    if (!seen) return false
    const { hold, box } = seen, row = before?.hold === 'draft_open'
    // Claude Code draws its dialog in the box's place only over an empty one.
    if (row && (hold === 'permission_open' || hold === 'question_open')) return true
    if (!box || (hold && hold !== 'draft_open')) return false
    if (!hold && isEmpty(box)) return true
    if (box.rest || !box.marks.length || (row && !hold)) return false
    if (refused(await press(hands, 'BSpace', () => hands.goes() && fresh(seen)))) return false
    before = seen
  }
}

/**
 * The first look that shows what our Backspace did, or, before the first, the first that shows a box. A slow computer still draws
 * the mark for a while after it is gone, so a look like the one [before] the key says that the screen is behind, and never that
 * the key did nothing. Null: it did not show within a second, and nobody knows where the next key would go.
 */
async function shown(before: Look | null, hands: PictureHands): Promise<Look | null> {
  for (const until = performance.now() + SHOW_MS; ;) {
    const seen = await read(hands)
    const dialog = open(seen)
    if ((dialog && dialog !== 'draft_open') || (seen.box && (!before?.box || isShorter(before.box, seen.box)))) return seen
    if (!hands.goes() || performance.now() >= until) return null
    await sleep(LOOK_MS)
  }
}

/** A mark fewer, or, where a Backspace took the space between two, the cursor further back. */
const isShorter = (before: BoxPictures, box: BoxPictures): boolean =>
  box.marks.length < before.marks.length || (box.cursor !== null && before.cursor !== null && box.cursor < before.cursor)
