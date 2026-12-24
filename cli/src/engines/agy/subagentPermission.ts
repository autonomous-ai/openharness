import type { FoundDialog } from '../facets/screen.js'
import { maskSecrets } from '../../lib/secretMask.js'
import { screenLines } from '../kit/composer.js'
import { liveBox } from './pane.js'

/**
 * A sub-agent's permission on agy's main screen (1.6.3, `__fixtures__/subagent-*`): a card right above the box, whose main
 * agent is idle and takes messages. No hook says it, and no typed text answers it.
 *
 *      ┃ self: Reader needs approval for Bash
 *      ┃ ───────────────
 *      ┃
 *      ┃ echo hi
 *      ┃
 *      ┃ ctrl+k approve · alt+j manage
 *     ───────────────
 *     >
 *     ───────────────
 *       ● Agent(self: Reader) · Gemini 4 Neon  Blocked · Bash · 1s
 *     ───────────────
 *     ? for shortcuts      Gemini 4 Neon · high · 1 subagent · /agents · ⚑ 1 needs you · alt+[ agents
 *
 * That one waits is read under the box alone, which only agy draws: its own row, or the tray when a status line of the
 * person's stands in that row's place. The card says what for. With two waiting agy still counts one and shows one card,
 * the next once that is answered.
 */
const NEEDS_YOU = /(?:^|\s)⚑ \d+ needs? you(?: · |$)/
/** A sub-agent's tray row in its waiting state: the last column, so a role worded alike is not read as one. */
const BLOCKED = /^● Agent\(.*\).*\s{2}Blocked ·[^()]*$/
const CARD_ROW = /^ ┃(?: |$)/
const CARD_HEAD = /^\S.* needs approval for \S/
const CARD_KEYS = /^ctrl\+k approve\b/
const CARD_RULE = /^─+$/
/** The keys of a sub-agent's own screen (Alt+J), where the person answers. A dialog of the main agent's says `Navigate`. */
const OPENED_KEYS = /^ {2}↑\/↓ (?:navigate · \/ select|scroll · )/
/** How far up those keys are looked for: they can take two rows, over agy's row and the person's own. */
const OPENED_ROWS = 6
const APPROVAL = /^ {2}⚠ Approval Required$/

export function locateAgySubagentPermission(capture: string): FoundDialog | null {
  const { lines, raw } = screenLines(capture)
  const box = liveBox(lines, raw)
  if (!box) {
    // Opened by the person: open still, and the same request, so it is not asked anew by that screen's words.
    const opened = lines.slice(-OPENED_ROWS).some((line) => OPENED_KEYS.test(line))
      && (NEEDS_YOU.test(lines.at(-1)!) || lines.some((line) => APPROVAL.test(line)))
    return opened ? waiting('', lines.length - 1, true) : null
  }
  if (!NEEDS_YOU.test(box.footer) && !box.tray.some((row) => BLOCKED.test(row))) return null
  return waiting(cardWords(lines, box.top) ?? 'A sub-agent needs your approval', box.top)
}

/** Answered in agy alone (`onComputer`): its key approves whichever card is up, which can be another by the time it lands. */
function waiting(question: string, at: number, partial = false): FoundDialog {
  return { at, view: { kind: 'question', permission: true, question, multi: false, typeRow: null, ...partial && { partial },
    rows: [{ number: '1', label: 'Approve or deny', checked: false, onComputer: true }] } }
}

/** Who asks and for what, off the card right above the box: its head, over the card's rule, and all it holds, on one line. */
function cardWords(lines: string[], top: number): string | null {
  let end = top
  while (end > 0 && lines[end - 1] === '') end--
  let start = end
  while (start > 0 && CARD_ROW.test(lines[start - 1])) start--
  const rows = lines.slice(start, end).map((line) => line.slice(2).trim())
  const rule = rows.findIndex((row) => CARD_RULE.test(row))
  const head = rows.slice(0, Math.max(rule, 0)).join(' ')
  if (!CARD_HEAD.test(head)) return null
  const keys = rows.findLastIndex((row) => CARD_KEYS.test(row))
  const held = rows.slice(rule + 1, keys < 0 ? undefined : keys).filter((row) => row)
  return held.length ? `${head}: ${joined(held)}` : head
}

/** The most of one run looked at, which no command's words reach, and the rows looked at around a break: the core reads
 *  this while agy works, so a long card must cost little. */
const RUN_MAX = 2_048, ROWS_BEFORE = 3, ROWS_AFTER = 5

/** [rows] as one line, up to a key agy broke over two of them. */
export function joined(rows: string[]): string {
  const at = brokenKeyAt(rows)
  return at < 0 ? rows.join(' ') : beforeKey(rows.slice(0, at + 1).join(' '))
}

/** [text] without its last run, where a broken key starts. */
export const beforeKey = (text: string): string => `${text.replace(/\S+$/, '')}…`

/**
 * The first of [rows], none empty, that ends inside a key agy broke over it and the next, or -1: past that is a part of
 * the key that no shape matches (lib/secretMask.ts), so what is shown ends before the key.
 */
export function brokenKeyAt(rows: string[]): number {
  for (let k = 0; k + 1 < rows.length; k++) {
    // With the rows before it: what makes a run a key (`Bearer`) can be the row above.
    const before = rows.slice(Math.max(0, k + 1 - ROWS_BEFORE), k + 1).join(' ')
    const own = maskSecrets(before).text
    const hides = (rest: string) => maskSecrets(before + rest).text !== own + maskSecrets(rest).text
    // Looked at after each row the run may go on in, not only the last: the word after a key that ends at its row's end
    // would hide it.
    let rest = ''
    for (const row of rows.slice(k + 1)) {
      rest += /^\S+/.exec(row)![0]
      if (rest.length > RUN_MAX || hides(rest)) return k
      if (/\s/.test(row)) break
    }
    // agy breaks after a hyphen too: a private key's first line, whose words are spaced.
    if (rows[k].endsWith('-') && hides(rows.slice(k + 1, k + 1 + ROWS_AFTER).join(' '))) return k
  }
  return -1
}
