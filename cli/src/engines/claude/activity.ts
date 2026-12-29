import type { ScreenReading } from '../facets/screen.js'
import { screenLines } from '../kit/composer.js'
import { claudeBox, claudeBoxBottom, stripAnsi, typedToken } from '../kit/pane.js'
import { cells } from '../kit/questionPane.js'

/** Claude Code's own row under its box: its permission mode, or its shortcut hint. */
const FOOTER = /^ {2}(?:[⏵⏸]+ |\? for shortcuts)/
/** What it says still runs, one part of that row. With a timer or a sub-agent among them it is `2 background tasks`. */
const RUNNING = /^\d+ (?:shell|monitor)s?(?:, \d+ (?:shell|monitor)s?)*$/
/** Its hint in that row while a turn is at work, also cut at the pane's edge. */
const INTERRUPT = /^(?:es?|esc(?: to?(?: i[a-z]*)?)?) ?…?$/
/** A row at the screen's edge with its spinner's glyph: a turn or sub-agents at work (`✻ Waiting for 1 background agent to
 *  finish`), or how its last turn ended. An answer's rows start with `●`, or two columns in. */
const SPINNER = /^[✢✳✶✻✽·*] /u
/** The one that says a turn is over: `✻ Brewed for 1m 9s · done 8:41 AM`. */
const DONE = /^\S \p{L}+ for \d+[dhms](?: \d+[dhms])*(?: ·|$)/u

/** Its count once a timer or a sub-agent is among what runs, also cut at the pane's edge. */
const TASKS = /^\d+ b[a-z]*(?: t[a-z]*)?…?$/
/** Its footer while a row of the list under it is picked, which has no count. */
const LIST_PICKED = /^ {2}(?:↑\/↓ to select|enter to view · x to stop)/
/** The agent itself in that list. */
const LEAD = /^[ ❯] ● main$/u
/** A sub-agent there that ended its own turn to wait for its command: no work, as a command alone is none. */
const WAITING = /^[ ❯] ◯ \S+ +waiting on \d+ (?:(?:s[hel]*|m[onitr]*)…|(?:shell|monitor)s?(?:, \d+ (?:shell|monitor)s?)*(?:…| · .*(?:…| since \d.*))$)/u
/** How long one at work has run, last in its row: what it is for stands before it and may read as a wait. */
const RUN_TIME = /\d[smhd](?: · [↓↑].*)?$/u
/** A row under the footer that starts with a sign and not a word: the list's, its `↓ 2 more`, or one not known here. */
const LISTED = /^ {0,2}[^\s\p{L}]/u
/** What the row that ends a turn says it left running. */
const LEFT = / · (\d+ (?:shell|monitor)s?(?:, \d+ (?:shell|monitor)s?)*) still running/

/** Whether a list for the `/` or `@` typed in the box is open over it, which may cover what was said last. */
function listOpen(lines: string[], top: number, bottom: number): boolean {
  const over = lines.slice(0, top)
  return /^[/@]/.test(typedToken(lines.slice(top + 1, bottom).join(' ').trim())) && over.slice(over.lastIndexOf('') + 1).some((line) => PICKED.test(line))
}

/** The row its last turn ended with, with those a narrow pane wraps it onto; none where anything came after it that is no
 *  end: a sub-agent it waits for, an answer, the person's next message. A command of its own that has said something under it
 *  began no turn, and leaves the end over it. Empty in a new conversation. In a view scrolled up the last row isn't the last
 *  one said, nor may it be under an open list. */
function endRow({ lines, raw }: ReturnType<typeof screenLines>): string | undefined {
  const top = claudeBox(raw)?.top ?? 0, over = lines.slice(0, top)
  if (over.some((line) => SCROLLED.test(line)) || listOpen(lines, top, claudeBoxBottom(lines))) return undefined
  for (let at = over.length - 1, end = over.length; at >= 0; at--) {
    if (BANNER.test(over[at]!)) return ''
    if (/^(?: |$)/.test(over[at]!)) continue
    // Any other row at the edge can be work it doesn't know, and so is a message that waits.
    if (!AT_EDGE.test(over[at]!) || over.slice(at + 1, end).some((line) => QUEUED.test(line))) return undefined
    const own = (sign: RegExp) => over.slice(at + 1, end).some((line, index) => UNDER.test(line) && sign.test(raw[at + 1 + index]!))
    if (!DONE.test(over[at]!) && !STOPPED.test(over[at]!) && !LIMITED.test(over[at]!) && !own(STOPPED_UNDER) && !(DECLINED.test(over[at]!) && own(OWN_UNDER))) {
      if (!COMMAND.test(over[at]!) || !own(OWN_UNDER)) return undefined
      end = at
      continue
    }
    const rows = over.slice(at, end), blank = rows.indexOf('')
    return (blank < 0 ? rows : rows.slice(0, blank)).join(' ').replace(/ {2,}/g, ' ')
  }
  return undefined
}

/** The parts of its footer when it counts tasks, or has no count as its list is picked; and the rows under it. */
function tasksFooter(lines: string[], bottom: number): { parts: string[]; list: string[] } | undefined {
  const under = lines.slice(bottom + 1), at = under.findLastIndex((line) => FOOTER.test(line) || LIST_PICKED.test(line))
  const parts = under[at]?.trim().split(' · ') ?? []
  return at >= 0 && (LIST_PICKED.test(under[at]!) || parts.some((part) => TASKS.test(part))) ? { parts, list: under.slice(at + 1) } : undefined
}

/**
 * What Claude Code's `N background tasks` is (#6397), which alone says neither that it works nor that it has finished: a
 * timer beside a command is counted so, and so is a sub-agent at work. `over`: the end of its last turn is the last thing it
 * said, and no sub-agent in the list under its footer is at work. The end alone isn't enough: a sub-agent that waited for its
 * own command goes on when that ends, with the row still there. `work`: anything else, as where it can't be told. Undefined:
 * no such count.
 */
export function backgroundTasks(capture: string): 'over' | 'work' | undefined {
  // Most screens have neither, and are not taken apart for it.
  if (!/\d b|to select|to view/.test(stripAnsi(capture))) return undefined
  const drawn = screenLines(capture), bottom = claudeBoxBottom(drawn.lines), footer = bottom < 0 ? undefined : tasksFooter(drawn.lines, bottom)
  if (!footer) return undefined
  const works = footer.parts.some((part) => INTERRUPT.test(part))
    || footer.list.some((line) => LISTED.test(line) && !LEAD.test(line) && (!WAITING.test(line) || RUN_TIME.test(line)))
  return !works && endRow(drawn) !== undefined ? 'over' : 'work'
}

/**
 * How many commands Claude Code's footer says run on after its turn (`⏵⏵ auto mode on · 1 shell, 1 monitor · ↓ to manage`,
 * 2.1.357), or, where a timer is counted there too, the row that ended the turn (#6397). Read on Windows, where the process
 * table can't tell (#6127). 0 while a turn or a sub-agent is at work: the last row over the box with the spinner's glyph
 * says so, unless it is one that ends a turn. Not by [activity], which misses a name with a path in it and a row that
 * wraps, and takes an answer's list for a spinner.
 */
export function backgroundCommands(capture: string): number {
  // Most idle screens name neither, and are not taken apart for it. Colours may stand between a count and its word.
  if (!/\d (?:(?:shell|monitor)s?(?:,| ·| *$)|b)|to select|to view/m.test(stripAnsi(capture))) return 0
  const drawn = screenLines(capture), { lines } = drawn
  const bottom = claudeBoxBottom(lines)
  if (bottom < 0) return 0
  const sum = (counts: string): number => (counts.match(/\d+/g) ?? []).reduce((all, count) => all + Number(count), 0)
  const tasks = tasksFooter(lines, bottom)
  if (tasks) {
    if (backgroundTasks(capture) !== 'over') return 0
    // A turn that was stopped ends without that row: then all it counts, a timer too, so that none ends unasked.
    const end = endRow(drawn)!
    return sum((DONE.test(end) ? LEFT.exec(end)?.[1] : undefined) ?? tasks.parts.find((part) => TASKS.test(part)) ?? '1')
  }
  const last = lines.slice(0, bottom).findLast((line) => SPINNER.test(line))
  if (last !== undefined && !DONE.test(last)) return 0
  // The last such row: a status line of the person's is drawn over it.
  const parts = lines.slice(bottom + 1).findLast((line) => FOOTER.test(line))?.trim().split(' · ') ?? []
  if (parts.some((part) => INTERRUPT.test(part))) return 0
  return sum(parts.find((part) => RUNNING.test(part)) ?? '')
}

/** A row Claude Code itself or the person's message starts at the screen's edge, what a Stop ended among them (`∷ Background
 *  agents stopped`). */
const AT_EDGE = /^[⏺●•❯✢✳✶✻✽·*∷]/u
/** Its spinner in reduced motion: `●` in the glyph's place, as an answer's bullet is, but glyph and words in one colour. An
 *  answer's words come after its bullet in the text's own colour, or a code span's. */
const STILL_SPINNER = /^(?:\u001b\[[\d;]*m)*?(\u001b\[(?:38;[\d;]+|3[0-7]|9[0-7])m)(?:\u001b\[[\d;]*m)*●(?:\u001b\[[\d;]*m)* \1/u
/** What else a spinner's row says at work, on older versions: `...` for `…`, or the key that ends the turn. */
const WORKING = /\.{3}|\besc to interrupt\b/
/** Its turn over, with nothing but sub-agents of it at work: that row whole, as a step can be named like its start. */
const AGENTS = /^\S Waiting for [1-9]\d* background agents? to finish$/u
/** A wait for that or anything else it left at work. */
const WAITS = /^\S Waiting for \d/u
/** The row picked in a list over the box, as 2.1.358 draws the `/` list; indented, as no message of the person's is. */
const PICKED = /^ +❯ \S/
/** Drawn over the row above its notices', or above a mod's band there, in its middle, while its view is scrolled up (`Jump to
 *  bottom (ctrl+end) ↓`). */
const SCROLLED = / (?:Jump to bottom|\d+ new messages?) \([^)]+\) ↓(?: |$)/

/** What it says at the edge once a Stop, or its key, ended a turn or its sub-agents. */
const STOPPED = /^∷ (?:Interrupted\b|Background agents stopped)/u
/** A turn its account's limit ended, which goes on by itself once that resets. */
const LIMITED = /^∷ Usage limit reached(?: again)? · /u
/** A row under one at the edge, drawn as any of the next two. */
const UNDER = /^ {2}⎿ /
/** The same as [STOPPED] said under the last row there, its words in the colour of its `⎿`: a tool's output has another. */
const STOPPED_UNDER = /^(?:\u001b\[[\d;]*m)*?(\u001b\[(?:38;[\d;]+|3[0-7]|9[0-7])m)(?:(?:\u001b\[[\d;]*m)* ){2}(?:\u001b\[[\d;]*m)*⎿(?:(?:\u001b\[[\d;]*m|\s)*\1)?\s*Interrupted(?:\u001b\[[\d;]*m|\s)*·/
/** The question declined, with the same under it. */
const DECLINED = /^● Declined to answer Claude's questions/u
/** A row of its own under one at the edge, in its colour from the first column on, which it may set again for each word
 *  (2.1.358): an answer's are two plain columns in. */
const OWN_UNDER = /^(?:\u001b\[[\d;]*m)*?\u001b\[(?:38;[\d;]+|3[0-7]|9[0-7])m(?:(?:\u001b\[[\d;]*m)* ){2}(?:\u001b\[[\d;]*m)*⎿(?:\u001b\[[\d;]*m)* /
/** Under a message that waits, whose own rows are in that colour too: none of them says a turn ended. */
const QUEUED = /^ {2}⎿ {2}Queued · /
/** A command of its own as it was typed: it begins no turn once it has said something under it. A path is none. */
const COMMAND = /^❯ \/[\w:-]+(?: |$)/u
/** Its banner's picture, which a new conversation has over its first prompt. */
const BANNER = /^ ?[▐▝][▛▜▝]/u

/** Under a dialog drawn over words in the box, which keeps them. */
const OVER_WORDS = /\bctrl\+s to stash\b/
/** The columns ` · es` takes, the least of the hint that shows: with that much room left after it, a footer is whole. */
const HINT_ROOM = 5

/**
 * Claude Code's own turn as a Stop reads it (ScreenReading.turn, #6216): its spinner is the last row at the edge over its box,
 * or its footer has the hint, which words in the box, vim's insert mode or sub-agents may take from it. An answer has no
 * spinner once its first paragraph is out, its view scrolled up shows the hint alone, and a list may cover the spinner: null
 * then, without the hint. Over is said only where the hint would show, or by the row that ends a turn; `gone` where a sign of
 * it seen before would show still, but for a footer with no room or that view. Not by [activity], which misses a name with a
 * path in it and a row that wraps. None at a wait it doesn't know, or where its box isn't found, a dialog in its place.
 */
export function ownTurn(capture: string): ScreenReading['turn'] {
  const { lines, raw } = screenLines(capture)
  // Its placeholder is told from typed words by its colours alone.
  const box = claudeBox(raw), bottom = claudeBoxBottom(lines)
  if (!box || bottom < 0) return undefined
  const { top } = box
  // The row right over the box is Claude Code's for its notices, the effort level or a hint it may cut with `…`: none of its
  // turn's. [near]: the rows over that one up to a blank, a mod's band among them.
  const over = lines.slice(0, top), near = over.slice(over.lastIndexOf('', -2) + 1, -1)
  const list = listOpen(lines, top, bottom)
  const last = over.findLastIndex((line) => AT_EDGE.test(line))
  // With the rows a narrow pane wraps it onto, and none of what is drawn under it. Its `…` is looked for in all of them: a
  // step's name can wrap onto a row that starts as those do, or read as a finished turn's, which has none.
  const rows = last < 0 ? [] : over.slice(last, -1), blank = rows.indexOf('')
  const whole = blank < 0 ? rows : rows.slice(0, blank), under = whole.findIndex((line) => /^ +[⎿◻◼✔☐☒]/u.test(line))
  const said = whole.slice(0, under < 0 ? whole.length : under).join(' ').replace(/ {2,}/g, ' ')
  const footer = lines.slice(bottom + 1).findLast((line) => FOOTER.test(line))
  const spins = SPINNER.test(said) || STILL_SPINNER.test(raw[last] ?? ''), agents = spins && AGENTS.test(said)
  if (footer?.trim().split(' · ').some((part) => INTERRUPT.test(part))
    || (spins && !agents && (whole.join('').includes('…') || (!DONE.test(said) && WORKING.test(said))))) return { drawn: true, ...(list && { list }) }
  const waits = spins && WAITS.test(said)
  const room = !!footer && !footer.endsWith('…') && footer.length + HINT_ROOM <= lines[bottom]!.length - 2
  // Where a turn at work would have the hint.
  const hinted = room && !box.typed && !footer.includes('↓ to manage')
  if (list || near.some((line) => SCROLLED.test(line))) {
    const gone = !list && last >= 0 && !waits && hinted
    return { drawn: null, ...(list && { list }), ...(gone && { gone }) }
  }
  const empty = !box.typed && { empty: true as const }
  if (agents) return { drawn: false, agents, ...empty }
  if (waits || near.some((line) => OVER_WORDS.test(line))) return undefined
  const queued = over.some((line, index) => index > last && QUEUED.test(line))
  const own = (index: number) => !queued && UNDER.test(over[index] ?? '') && OWN_UNDER.test(raw[index]!)
  const ended = last < 0 ? over.some((line) => BANNER.test(line)) : (spins && DONE.test(said)) || STOPPED.test(over[last]!)
    || (DECLINED.test(said) && own(last + 1)) || (COMMAND.test(said) && under > 0 && own(last + under))
    || (!queued && over.some((line, index) => index > last && UNDER.test(line) && STOPPED_UNDER.test(raw[index]!)))
  if (!footer || !(hinted || ended)) return { drawn: null }
  return room ? { drawn: false, ...empty } : { gone: true }
}

const NOTICE = /^ {2,}(?=Set effort|Effort level|Ultracode )/
const CHOSE = /^(?:Set effort level to (low|medium|high|xhigh|max)|Effort level set to (auto)|(Ultracode) on|Ultracode off\. Effort stays (low|medium|high|xhigh|max)\.)(?= |$)/
/**
 * The level Claude Code says was just chosen, on the row right over its box, which is its own for its notices (2.1.358): a
 * change made in a turn is said there for some 8 s, cut with `…`, and in no record. No answer, streamed or whole, no tool's
 * output, prompt or paste reaches that row, at 42, 80 or 200 columns (#6412). An open `/` or `@` list does, with whatever a
 * skill's author wrote, and a file in an editor can draw a box: only over an empty box, and only drawn to the edge of a pane
 * [cols] wide, as its terminal says. Null for such a notice in other words.
 */
export function chosenLevel(capture: string, cols?: number): string | null | undefined {
  const lines = capture.split('\n'), box = claudeBox(lines)
  if (!box || box.top < 1 || box.typed || cols === undefined) return undefined
  const row = stripAnsi(lines[box.top - 1]!).trimEnd()
  if (!NOTICE.test(row) || cells(row) !== cols - 2) return undefined
  return CHOSE.exec(row.trimStart())?.slice(1).find(Boolean)?.toLowerCase() ?? null
}

/** Native live indicator, read only from the current footer. */
export function activity(screen: string): { label: string; indicator: string } | null {
  const lines = stripAnsi(screen).split(/\r?\n/)
  let end = lines.length
  // The expanded agent tree sits BELOW the prompt and can push the live
  // spinner out of the last 16 rows. Anchor to the actual input/footer pair,
  // retaining a short search above it instead of scanning old output.
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 64); i--) {
    if (/^\s*[❯›>](?:\s|$)/u.test(lines[i]) &&
        lines.slice(i + 1, i + 9).some(line => /shift\+tab to cycle|esc to interrupt/i.test(line))) {
      end = i
      break
    }
  }
  for (let i = end - 1; i >= Math.max(0, end - 16); i--) {
    const line = lines[i].trim()
    const match = /^[✢✳✶✻✽·*]\s+([\p{L}][\p{L}\p{N} '\u2019-]{0,55}(?:…|\.{3}))(?:\s+\([^\n]*\))?\s*$/u.exec(line)
    if (match) return { label: match[1].trim().replace(/…/g, '...'), indicator: line }
  }
  return null
}
