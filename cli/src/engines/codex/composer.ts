import type { ComposerState } from '../facets/screen.js'
import { rowBackgrounds, screenLines, startsBold } from '../kit/composer.js'
import { typedToken } from '../kit/pane.js'

/** Codex's composer row: `›` (or `»`) at the left edge, never a numbered row of a picker. */
const CODEX_COMPOSER = /^[›»](?:\s|$)/
const CODEX_PICKER_ROW = /^[›»]\s*\d+\.\s/
/** A further row of a draft: Codex draws each two columns in, under the text after its `›`. */
const DRAFT_ROW = /^ {2}/
/** What a dialog or picker draws and a draft does not: a numbered choice, or the key that answers it. */
const ANSWERED = /^\s*(?:[›»]\s*)?\d+\.\s|\b(?:enter|esc)\b.*\b(?:confirm|continue|cancel|close|select)\b/i
/** The rule Codex 0.174+ draws directly above and below its composer, the full width and nothing else; its color varies. */
const RULE = /^─+$/

/**
 * Where an unshaded draft in paragraphs ends: at the blank row (or 0.174+'s rule) above the footer, when every row from the
 * composer down to it is a draft's (blank, or two columns in), the footer is at most three such rows, and nothing there
 * answers a dialog; else null. A draft holding a numbered list, or the words of a dialog's keys, is read as covered and held, as before: a wrong
 * "ready" would press Enter into a dialog. A message in paragraphs (who it is from, the text, the line to answer with), in a
 * Codex in a pane no window shows, has no background to shade its composer from: ended at its first blank row, the rest read as a screen under it, and
 * its Enter was never pressed.
 */
function paragraphsEnd(lines: readonly string[], composer: number): number | null {
  const last = lines.findLastIndex((line) => !line.trim() || RULE.test(line))
  const footer = lines.slice(last + 1)
  const drawn = (line: string) => DRAFT_ROW.test(line) && !ANSWERED.test(line)
  return footer.length <= 3 && footer.every(drawn) && lines.slice(composer + 1, last).every((line) => !line.trim() || drawn(line)) ? last : null
}

/** The composer as drawn: its first row's index, the index past its last, whether 0.174+'s rule is above it and whether it
 *  is shaded; null with none on screen. */
function composerBox(lines: string[], raw: string[]): { composer: number; end: number; ruled: boolean; shaded: boolean } | null {
  const composer = lines.findLastIndex((line) => CODEX_COMPOSER.test(line) && !CODEX_PICKER_ROW.test(line))
  // Bold, on a row of its own under a blank one or Codex's rule: not a line of the conversation, nor a disabled composer.
  const ruled = RULE.test(lines[composer - 1] ?? '')
  if (composer < 0 || !startsBold(raw[composer]) || (composer > 0 && lines[composer - 1].trim() && !ruled)) return null
  // The draft's further lines, then a blank row and the footer: nothing more is drawn under Codex's
  // composer, so more is some other screen under a line of the conversation. Codex shades its composer
  // (0.162 on a dark pane): the shaded rows are the draft, blank ones included. Ending a draft at its first
  // blank row instead read a message in paragraphs, typed into an idle Codex, as a prompt something had
  // covered, and its Enter was held back (a fresh Mac, 2026-10-12). Unshaded, a draft ends at a blank row, or runs on
  // over its paragraphs to the footer (paragraphsEnd). The rule under a 0.174+ composer ends the draft too.
  const shades = rowBackgrounds(raw)
  const shade = shades[composer]
  let end = composer + 1
  while (end < lines.length && !RULE.test(lines[end]) && (shade ? shades[end] === shade : lines[end].trim())) end++
  if (lines.slice(end).filter((line) => line.trim()).length > 3) {
    const paragraphs = shade ? null : paragraphsEnd(lines, composer)
    if (paragraphs === null) return null
    end = paragraphs
  }
  return { composer, end, ruled, shaded: !!shade }
}

/** Codex's status row, the footer's first: what it shows (the model, the folder and, from 0.175, the thread's title) joined
 *  by ` · `, its last one cut at the row's end when it wraps. */
const STATUS_ROW = /^ {2}\S.*\s·(?:\s|$)/

/**
 * The rows of the composer, its `›` off the first, as many as it shows, and the screen's rows under them where nothing drawn
 * ends it, the box's own as its reader may end it above the rest of the message (at its first blank row over a numbered list,
 * or with its end off the capture). A shaded box ends with its shade, and a ruled one at its rule, under which the footer
 * is: none under them, or all to the capture's end with that rule off it. An unruled, unshaded one (0.172, and 0.174 and
 * 0.175 on Windows) has only the footer under it, which shows the thread's title, a new thread's first message (#6110): its
 * rows go on to the blank row over a status row, or with none to the capture's end, its paragraphs not taken for the footer.
 * A box taller than the pane has its `›` on the first row still in sight, and only its footer missing says so (0.180, #6162): with
 * nothing but a rule drawn under it, it is [cut]. [whole]: false where more than a
 * footer's row stands under a box nothing drawn ends, which may be more of its words, or another `›` row, a draft that
 * starts with a number, whose box this is not. Null with none on screen.
 */
export function composerRows(capture: string): { rows: string[]; under: string[]; whole: boolean; cut: boolean } | null {
  const { lines, raw } = screenLines(capture)
  const box = composerBox(lines, raw)
  if (!box) return null
  const { composer, ruled, shaded } = box
  // A draft in paragraphs goes on past its first blank row: to the rule under it, or with none to the footer.
  const drawn = ruled ? lines.findIndex((line, index) => index > composer && RULE.test(line)) : paragraphsEnd(lines, composer) ?? -1
  const end = Math.max(box.end, drawn)
  const footer = lines.findLastIndex((line, index) => index >= end && !line.trim() && STATUS_ROW.test(lines[index + 1] ?? ''))
  const under = shaded || (ruled && drawn >= 0) ? [] : lines.slice(end, ruled || footer < 0 ? lines.length : footer)
  const cut = lines.slice(end).every((line) => !line.trim() || RULE.test(line))
  // The last row of its shade is no row of the words: Codex keeps one blank under them.
  const words = shaded && end > composer + 1 && !lines[end - 1].trim() ? end - 1 : end
  return { rows: [lines[composer].replace(/^[›»]\s?/, ''), ...lines.slice(composer + 1, words)], under, whole: !lines.slice(end).some((line) => CODEX_COMPOSER.test(line)) && (shaded || ruled || lines.slice(end).filter((line) => line.trim()).length <= 1), cut }
}

export function composerState(capture: string): ComposerState {
  const { lines, raw } = screenLines(capture)
  const box = composerBox(lines, raw)
  if (!box) return 'absent'
  const { composer, end, ruled } = box
  const draft = [lines[composer].replace(/^[›»]\s?/, ''), ...lines.slice(composer + 1, end).map((line) => line.trim()).filter(Boolean)].join(' ').trim()
  const token = typedToken(draft)
  // A voice send was refused as popup_open even though the recording had transcribed. Looking through
  // twenty conversation rows also matched command examples and old menu hints. A popup is the block
  // immediately above the composer, over 0.174+'s rule; a slash menu has a selected row and edits the initial /command.
  let popupEnd = ruled ? composer - 2 : composer - 1
  while (popupEnd >= 0 && !lines[popupEnd].trim()) popupEnd--
  let popupStart = popupEnd
  while (popupStart >= Math.max(0, composer - 20) && lines[popupStart].trim()) popupStart--
  const above = lines.slice(popupStart + 1, popupEnd + 1)
  if (draft.startsWith('/') && token.startsWith('/') && above.some((line) => /^›\s+\/[\w-]+(?:\s{2,}\S|$)/.test(line))) return 'popup'
  if (token.startsWith('@') && above.some((line) => /\benter\/tab insert · esc close\b/.test(line))) return 'popup'
  return 'ready'
}
