import type { MessageHold } from '../engines/facets/screen.js'
import type { BoxPictures, SubmissionReading } from '../engines/facets/submission.js'
import { ANY_PICTURE, picturesBehind } from '../engines/kit/submission.js'
import type { BOX_NOT_EMPTY as WaitsForBox } from './sessionInput.js'
import { TMUX_KEYS } from './terminalKeys.js'
import { enterWithheldReason, terminalActionNotStarted, terminalEnterWithheld, type SubmitStep, type TerminalActionResult } from './terminalTypes.js'

/** [literal]: the box's text is the quoted path asked about, shown as text, whole or the part a Ctrl+U left of it. [own]: the box
 *  holds exactly what it was looked against. */
export interface PictureLook { hold: MessageHold | null; box: BoxPictures | null; literal?: boolean; own?: boolean }
export interface PictureHands {
  look(quoted?: string): Promise<PictureLook>
  quote(path: string): string
  paste(quoted: string, allowed: () => boolean): Promise<TerminalActionResult>
  press(key: 'C-u', allowed: () => boolean): Promise<TerminalActionResult>
  goes(): boolean
  pressing(): void
  until(ms: number): () => boolean
  pause(): Promise<void>
}

export type PutPictures =
  | { end: 'taken'; marks: readonly number[]; clean: boolean }
  /** Nothing put. [hold]: the dialog that stopped it, which the message waits for as for any. [draft]: a box other than the one
   *  first read, a person's words, which it waits out as any draft. With neither, it may be begun again. */
  | { end: 'untouched'; reason: string; hold?: MessageHold; draft?: true }
  | { end: 'question_open' | 'not_taken' | 'shown_twice' | 'unknown_mark' | 'too_long' | 'stopped'; left: boolean; hold?: MessageHold; error?: string }

/** What a message's pictures came to, short of taken or untouched: its writer may take them out ([takeOut]). */
export type PictureEnd = Exclude<PutPictures['end'], 'taken' | 'untouched'>

/** A refusal of a message's pictures by its end, or by the screen that opened, which the person is told by name. A thrown
 *  error is named by its kind alone, for its writer's log: its message may hold a path. */
function pictureRefusal(end: Exclude<PutPictures, { end: 'taken' }>): string {
  if (end.end === 'untouched') return end.reason
  return end.hold ?? (end.error ? `${end.end}:${end.error}` : end.end)
}

const same = (a: BoxPictures, b: BoxPictures) => a.rest === b.rest && a.marks.join() === b.marks.join()
const EMPTY: BoxPictures = { marks: [], rest: '' }
/** sessionInput's own reason for a person's draft, which a message waits out (#6217); its type keeps the two the same. A value
 *  import would load sessionInput, and with it core/ (architecture.spec.ts). */
const BOX_NOT_EMPTY: typeof WaitsForBox = 'box_not_empty'
/** Claude Code's `Send or clear your message to answer` over a dialog, our marks alone in the box: keys go into the box. */
const ownBox = (look: PictureLook) => look.hold === 'draft_open' && !!look.box && !look.box.rest

/**
 * Takes what a message put out of a box that was empty before it began ([clean]): its marks, and [quoted] shown as text. Anything
 * else, a person's draft too, stops it: false, left. Ctrl+U, never Backspace: Codex empties its box in one press, Claude Code one
 * drawn row a press. A look before each press, the press within 250 ms of it, the next only once the box has changed. Any hold
 * stops it but [ownBox]; after a press under it, a dialog over no box is the one our marks held back, drawn again. Read empty,
 * it waits until the box is seen again or 1.5 s: such a dialog comes back in that gap, and the next message must not go in it.
 */
export async function takeOut(clean: boolean, hands: PictureHands, quoted?: string): Promise<boolean> {
  if (!clean) return false
  const within = hands.until(15_000)
  const allowed = () => hands.goes() && within()
  let pressed: PictureLook | null = null, redrawn = hands.until(1000)
  for (;;) {
    if (!allowed()) return false
    const seen = await hands.look(quoted), fresh = hands.until(250)
    if (seen.hold && !seen.box) return !!pressed && ownBox(pressed)
    if (seen.box && !seen.box.rest && !seen.box.marks.length) break
    if ((seen.hold && !ownBox(seen)) || (seen.box?.rest && !seen.literal)) return false
    if (!seen.box || (pressed && same(seen.box, pressed.box!))) {
      if (!redrawn()) return false
      await hands.pause()
      continue
    }
    if ((await hands.press('C-u', () => allowed() && fresh())).state !== 'succeeded') return false
    pressed = seen
    redrawn = hands.until(1000)
  }
  const back = hands.until(1500)
  while (back()) {
    await hands.pause()
    if ((await hands.look()).box) break
  }
  return true
}

/** One message under its writer's lock. Only an observed literal in a clean box may be cleared and retried.
 *  Silence may be a slow draw, so a second paste there could attach the same picture twice. Each paste goes within 250 ms of
 *  its look, or not at all: a box read unreadable or changed before the first paste is untouched, as its writer may begin
 *  again (Codex redraws it as a picture comes); after it, the box may hold our mark, an unknown one. Begun again, it starts only
 *  from [from], the box first read, or an empty one where none was: the message's own read of the box is not asked again, so
 *  other words there are a person's, typed since, and would go out with the message. */
export async function putPictures(paths: readonly string[], hands: PictureHands, from?: BoxPictures): Promise<PutPictures> {
  const within = hands.until(60_000)
  let left = false
  const end = () => ({ end: hands.goes() ? 'too_long' as const : 'stopped' as const, left })
  const allowed = () => hands.goes() && within()
  const unknown = () => ({ end: 'unknown_mark' as const, left })
  try {
    const first = await hands.look()
    if (!allowed()) return end()
    if (first.hold) return { end: 'untouched', reason: first.hold, hold: first.hold }
    if (!first.box) return { end: 'untouched', reason: 'screen_unreadable' }
    if (from && !same(first.box, from)) return { end: 'untouched', reason: BOX_NOT_EMPTY, draft: true }
    let before = first.box
    const clean = !before.rest && !before.marks.length
    for (const path of paths) {
      const quoted = hands.quote(path)
      const timely = hands.until(15_000)
      const ready = () => allowed() && timely()
      let retried = false
      for (;;) {
        const current = await hands.look(), fresh = hands.until(250)
        if (current.hold) return left ? { end: 'question_open', left, hold: current.hold } : { end: 'untouched', reason: current.hold, hold: current.hold }
        if (!current.box || !same(current.box, before)) return left ? unknown() : { end: 'untouched', reason: 'screen_unreadable' }
        if (!left) hands.pressing()
        left = true
        const result = await hands.paste(quoted, () => ready() && fresh())
        if (result.state === 'failed' && before === first.box) return { end: 'untouched', reason: result.reason }
        // A later picture's paste refused before it went in (a slow computer misses its 250 ms): nothing of it is in the box, so
        // it goes again after a fresh look, within its 15 s.
        const refused = result.state === 'failed'
        if (refused) await hands.pause()
        else if (enterWithheldReason(result) !== 'picture') return unknown()
        while (!refused && ready()) {
          const { box, hold, literal } = await hands.look(quoted)
          if (hold) return { end: 'question_open', left, hold }
          if (box && literal && clean && before === first.box && !box.marks.length) {
            if (retried) return { end: 'not_taken', left: !(await takeOut(clean, hands, quoted)) }
            if ((retried = await takeOut(clean, hands, quoted))) break
            const after = await hands.look()
            return after.hold ? { end: 'question_open', left, hold: after.hold } : unknown()
          }
          if (box && !same(box, before)) {
            if (box.rest !== before.rest || !before.marks.every((mark, i) => box.marks[i] === mark)) return unknown()
            if (box.marks.length > before.marks.length + 1) return { end: 'shown_twice', left }
            before = box
            break
          }
          await hands.pause()
        }
        if (!allowed()) return end()
        if (!timely()) return { end: 'not_taken', left }
        // Still the first box: its path was taken out, to be pasted again.
        if (!refused && before !== first.box) break
      }
    }
    return { end: 'taken', marks: before.marks, clean }
  } catch (error) {
    return { ...unknown(), error: error instanceof Error ? error.name : typeof error }
  }
}

/**
 * What a message's writer lends its pictures, under the pane's lock it holds (core/input.ts `messageWriter`). Nothing here knows the
 * pane, the agent or the lease: they stay behind these.
 */
export interface PictureWriter {
  /** The message as its box is to hold it, its marks first or behind a command's words (engines/kit/submission.ts `withPictures`). */
  text: string
  /** Its words as they are typed, a space after one that opens the engine's list of suggestions. */
  typed: string
  /** The writer's one call that types into the pane: [beforeEnter] says why its Enter waits, or null; [step] is told how far it got. */
  submit(text: string, beforeEnter: () => Promise<string | null>, allowed: () => boolean, step?: (step: SubmitStep) => void): Promise<TerminalActionResult>
  key(key: string, allowed: () => boolean): Promise<TerminalActionResult>
  /** One capture: what is open over the box, and the box read against [prompt]; null where it was not read. */
  look(prompt: string): Promise<{ hold: MessageHold | null; reading: Pick<SubmissionReading, 'box' | 'pictures'> | null }>
  /** The last look before the Enter, the box read against [expected]: why the Enter waits, a Stop since included, or null. */
  settled(expected: string): Promise<string | null>
  /** No Stop since, and whoever asked for the message still wants it. */
  goes(): boolean
  /** Told each step the message takes. */
  at(step: SubmitStep): void
  /** The engine's quoting of a picture's path, to paste on its own. */
  quote(path: string): string
}

/**
 * The hands [putPictures] and [takeOut] use, on [writer]'s, under one clock that ends at [ends] (`performance.now()`). A look is one
 * capture. A list the message opened is no dialog (core/input.ts `settled`). Only a look against a quoted path can find it as text:
 * whole, or what one Ctrl+U leaves of a path Claude Code wrapped over two rows, which reads `maybe` against it.
 */
export function pictureHands(writer: PictureWriter, ends: number): PictureHands {
  const hands: PictureHands = { quote: (path) => writer.quote(path), goes: () => writer.goes(), pressing: () => writer.at('pasting'),
    pause: () => new Promise((settle) => setTimeout(settle, 100)),
    until: (ms) => { const by = Math.min(performance.now() + ms, ends); return () => performance.now() < by },
    paste: (quoted, ok) => writer.submit(quoted, async () => 'picture', () => ok() && hands.goes()),
    press: (key, ok) => writer.key(key, () => ok() && hands.goes()),
    look: async (quoted) => {
      const { hold, reading } = await writer.look(quoted ?? '')
      const literal = quoted !== undefined && (reading?.box === 'own' || reading?.box === 'maybe')
      return { hold: hold === 'popup_open' ? null : hold, box: reading?.pictures ?? null, literal, own: quoted !== undefined && reading?.box === 'own' }
    },
  }
  return hands
}

/**
 * A message's [files] and [words] (#6162), each picture pasted alone with its Enter withheld, under one 60 s clock for the whole
 * message: before its words, or behind a command's, which an engine reads only at the start of its box. Its last look expects their
 * marks as the box numbered them; pictures alone type nothing after their marks, and only an Enter goes. Nothing put, it begins
 * again: on a slow computer a paste misses its 250 ms, or Codex is still redrawing its box. A dialog gets one more try, as
 * one may flicker between the message's look and its pictures'; anything else is tried a pause apart for 15 s, the text path's
 * wait for the pane's lease, then waits as for any dialog (`not_started` with its last reason). A dialog in that wait ends it at
 * once, a Stop as `pictures_stopped`, and a box other than the one first read with nothing over it (none read: not empty) as
 * `box_not_empty`, a person's draft the message waits out; behind a command's words, an Enter withheld. A refusal with something put, or one that may have, is never begun again: that could
 * paste a picture twice; with nothing put it is `pictures_<end>`, not started.
 * With something put in the box, a refusal, or words or an Enter that do not go behind marks already there, is an Enter withheld
 * `pictures_<end, screen or reason>`, with [part]: what the box holds of the message, which an Enter there would send alone, so
 * its writer never presses one (core/leftInBox.ts). The whole message in the box, its Enter withheld, has no [part].
 */
export async function writePictured({ files, words }: { files: readonly string[]; words: string }, writer: PictureWriter):
  Promise<{ result: TerminalActionResult; part?: string }> {
  const hands = pictureHands(writer, performance.now() + 60_000), first = !picturesBehind(writer.text)
  // The box as first read with nothing over it, before the first picture, and the marks at the last look that read it: the
  // difference is ours. What a dialog's rows read as is no box.
  let start: BoxPictures | null = null, shown = 0
  const look = hands.look
  hands.look = async (quoted) => {
    const seen = await look(quoted)
    if (seen.box && !seen.hold) start ??= seen.box
    if (seen.box) shown = seen.box.marks.length
    return seen
  }
  // 15 s bounds when a new try may begin; the last one begun may run on to the message's 60 s.
  const put = async (): Promise<PutPictures> => {
    const wait = hands.until(15_000)
    let end = await putPictures(files, hands)
    for (let tries = 1; end.end === 'untouched' && !end.draft && (!end.hold || tries === 1) && wait(); tries++) {
      await hands.pause()
      if (!hands.goes()) return { end: 'stopped', left: false }
      // Behind a command, none read yet: the box holding exactly its words, nothing over it, is the one it began from. Any
      // other is a person's, one letter more, or its engine's after a restart, empty, its words gone: the pictures never go
      // alone. A dialog over it is one as at any try's first look; no box read is tried again after a pause, as Codex may
      // still be redrawing it.
      if (!start && !first) {
        const seen = await look(words)
        if (seen.hold || !seen.box) {
          end = seen.hold ? { end: 'untouched', reason: seen.hold, hold: seen.hold } : { end: 'untouched', reason: 'screen_unreadable' }
          continue
        }
        if (!seen.own || seen.box.marks.length) { end = { end: 'untouched', reason: BOX_NOT_EMPTY, draft: true }; continue }
        start = seen.box
      }
      end = await putPictures(files, hands, start ?? EMPTY)
    }
    return end
  }
  const end = first ? await put() : null
  const ours = () => ANY_PICTURE.repeat(Math.max(0, shown - (start?.marks.length ?? shown)))
  // Pictures first, their words never typed: the marks alone. Behind a command, its words and the marks put so far.
  const left = (reason: string, typed: boolean) => ({ result: terminalEnterWithheld(`pictures_${reason}`),
    part: first ? ours() + (typed ? words : '') : words + ours() })
  if (end && end.end !== 'taken') {
    return 'left' in end && end.left ? left(pictureRefusal(end), false)
      : { result: terminalActionNotStarted('reason' in end ? end.reason : `pictures_${pictureRefusal(end)}`) }
  }
  let refused: string | null = null
  const last = async () => {
    const after = end ?? await put()
    if (after.end !== 'taken') return (refused = pictureRefusal(after))
    const marks = after.marks.map((n) => `[Image #${n}]`).join('')
    return writer.settled(first ? marks + words : words + marks)
  }
  const sent = writer.typed ? await writer.submit(writer.typed, last, hands.goes, (step) => writer.at(step))
    : await last().then((held) => held ? terminalEnterWithheld(held) : (writer.at('entering'), writer.key(TMUX_KEYS.enter, hands.goes)))
  // Behind marks already in the box, nothing is "never typed": a Stop, a lease or control lost before the words or the Enter.
  // Words whose paste may have gone in are counted as in.
  return refused !== null ? left(refused, true)
    : end && sent.state === 'failed' ? left(sent.reason, sent.dispatch !== 'not_started') : { result: sent }
}
