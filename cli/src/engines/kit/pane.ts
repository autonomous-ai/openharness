import { stripVTControlCharacters } from 'node:util'
import type { AgentEngine } from '../types.js'
import type { PaneInspection, PaneTakeover } from '../facets/screen.js'

type Takeover = (capture: string, currentUi: string) => PaneTakeover | null
const COLOURS = '\\u001b\\[[0-9;:]*[A-Za-z]'
const COLOURS_RE = new RegExp(COLOURS, 'g')
/** A link's code (OSC 8), whole, by either of its endings: one cut short takes nothing after it. */
const LINK = '\\u001b\\]8;[^\\u0007\\u001b\\n]*(?:\\u0007|\\u001b\\\\)'
const LINKS_RE = new RegExp(LINK, 'g'), COLOURS_AND_LINKS_RE = new RegExp(`${COLOURS}|${LINK}`, 'g')

/** [value] as its letters: no colours, no codes of a link. */
export const stripAnsi = (value: string): string => value.replace(COLOURS_AND_LINKS_RE, '')
/** The same with its links' codes kept, for a reader that asks where they lead. */
export const stripColours = (value: string): string => value.replace(COLOURS_RE, '')
/** The same with its colours kept, for a reader that asks how a row is drawn. */
export const stripLinks = (value: string): string => value.replace(LINKS_RE, '')

/**
 * A screen's last [count] rows, up to its last row with words. Codex and Claude Code draw from the pane's top, so a short
 * conversation in a tall window has blank rows under its footer: counted from the pane's bottom row, they took the place
 * of the working line, and a fresh Codex's turn read as over (#6069).
 */
export function lastDrawn(rows: readonly string[], count: number): string[] {
  const end = rows.findLastIndex((row) => stripVTControlCharacters(row).trim() !== '') + 1
  return rows.slice(Math.max(0, end - count), end)
}

/**
 * The SGR attributes an escape sequence actually sets, with extended-colour arguments removed.
 *
 * `38`/`48`/`58` introduce a colour whose ARGUMENTS are numbers, not attributes: `5;<n>` for 256 and
 * `2;<r>;<g>;<b>` for truecolor. Without this skip a truecolor foreground (`38;2;…`) reads as SGR 2
 * — dim — and a line the user had typed would be mistaken for an empty composer, which is the one
 * direction this must never be wrong in: the pane would read idle and be respawned under a draft.
 */
function sgrAttributes(params: readonly string[]): string[] {
  const attributes: string[] = []
  for (let index = 0; index < params.length; index += 1) {
    const code = params[index]
    if (code !== '38' && code !== '48' && code !== '58') {
      attributes.push(code)
      continue
    }
    const kind = params[index + 1]
    index += kind === '5' ? 2 : kind === '2' ? 4 : 1
  }
  return attributes
}

/**
 * The background an SGR sequence sets, as a comparable string — or null if it sets none.
 *
 * Needed because a composer box is identified by the colour it PAINTS, and the parameters that
 * choose one are positional: `48;5;<n>` and `48;2;<r>;<g>;<b>` carry their arguments inline, so the
 * arguments have to be consumed rather than read as further attributes. `38`/`58` are skipped the
 * same way for the same reason — a truecolor FOREGROUND ends in numbers that would otherwise parse
 * as a background code of their own.
 *
 * SGR 0 counts: a reset puts the default background back, which is a change like any other.
 */
function sgrBackground(params: readonly string[]): string | null {
  for (let index = 0; index < params.length; index += 1) {
    const code = params[index]
    if (code === '48') {
      const kind = params[index + 1]
      return params.slice(index, index + (kind === '5' ? 3 : kind === '2' ? 5 : 2)).join(';')
    }
    if (code === '49' || /^(?:4[0-7]|10[0-7])$/.test(code)) return code
    if (code === '0' || code === '') return '49'
    if (code === '38' || code === '58') {
      const kind = params[index + 1]
      index += kind === '5' ? 2 : kind === '2' ? 4 : 1
    }
  }
  return null
}

/**
 * The span of a gutter line the BOX ITSELF paints — everything after the marker was wrong.
 *
 * A TUI draws one row of the terminal at a time, so anything floating OVER the composer lands on the
 * composer's own lines. OpenCode's `Getting started` card is exactly that: a panel on the right-hand
 * side, and its rows are written after the composer's on the same lines. Reading to end-of-line took
 * the card's text as something the user had typed —
 *
 *   ┃ <121 spaces of composer>  <sidebar>  Connect provider        /connect
 *
 * so `draft` was true over an EMPTY composer, the pane never read idle, and every model switch came
 * back AGENT_BUSY. Measured on a live pane (`harness-opencode-*`, 2026-09-15) with nothing typed in.
 * Fourth variant of the family above: the marker is found, the strip is dropped, and then the wrong
 * COLUMNS are read.
 *
 * The boundary is the box's own background. Everything a box paints is painted in it, so the
 * interior runs from the background set right after the marker to the next background change — in
 * the capture above, back to the pane's `48;2;10;10;10` where the box ends and the sidebar begins.
 *
 * Two deliberate conservatisms, both pointing the same way — a real draft must never be read as an
 * empty prompt, because that respawns the engine under text the user typed:
 *   * A background that appears only AFTER visible text is not the interior's. It is a highlight
 *     drawn mid-draft, and treating it as the boundary would cut the draft off at its own styling.
 *   * A line that sets no background at all is not clipped. Plain-text panes (and every engine that
 *     paints no box) keep the whole line, exactly as before.
 */
function gutterBoxInterior(line: string, markerIndex: number): string {
  const after = line.slice(markerIndex + 1)
  const sgr = /\u001b\[([0-9;:]*)m/g
  let interior: string | null = null
  let end = after.length
  let match: RegExpExecArray | null
  while ((match = sgr.exec(after)) !== null) {
    const background = sgrBackground(match[1].split(/[;:]/))
    if (background === null) continue
    if (interior === null) {
      if (stripAnsi(after.slice(0, match.index)).trim().length > 0) break
      interior = background
      continue
    }
    if (background !== interior) { end = match.index; break }
  }
  return after.slice(0, end)
}

/**
 * Is the text after the composer marker the PLACEHOLDER, rather than something the user typed?
 *
 * Read from the STYLING, never the words: the placeholder sentence differs per engine and changes
 * between versions, but every one of these TUIs greys its placeholder out somehow and none of them
 * styles a draft the same way.
 *
 * Two attributes, because two are in use. SGR 2 (dim) is what claude, codex and devin draw; SGR 3
 * (italic) is what hermes draws — its `Ask anything, or type / for commands…` is italic over a
 * 256-colour gold (`ESC[3m ESC[38;5;136m`) and carries no dim at all. Looking only for dim made
 * EVERY hermes pane look like a pane with a draft in it, so `idle` was false for the agent's whole
 * life and every retarget and model switch came back AGENT_BUSY over an engine sitting at an empty
 * prompt. Same failure the comment on `promptMarker` warns about, one step further along: the
 * marker was found, and then the placeholder was not recognised as one.
 */
export function hasPlaceholderSgr(value: string): boolean {
  return placeholderSgrAt(value) >= 0
}

/** Where the first of those attributes is set, or -1. */
function placeholderSgrAt(value: string): number {
  for (const match of value.matchAll(/\u001b\[([0-9;:]*)m/g)) {
    const attributes = sgrAttributes(match[1].split(/[;:]/))
    if (attributes.includes('2') || attributes.includes('3')) return match.index
  }
  return -1
}

/** Whether [value] is a placeholder from its first letter on, but for the one in the cursor's cell, drawn inverse. With words
 *  before it, what is styled so is an ending offered for them. */
function placeholderAlone(value: string): boolean {
  const at = placeholderSgrAt(value)
  if (at < 0) return false
  const before = value.slice(0, at).replace(/(?:\u001b\[[0-9;:]*m|\s)+$/, '')
  if (!stripAnsi(before).trim()) return true
  if (stripAnsi(before).trim().length > 1) return false
  const drawn = [...before.matchAll(/\u001b\[([0-9;:]*)m/g)].flatMap((match) => sgrAttributes(match[1].split(/[;:]/)))
  return drawn.findLast((code) => ['', '0', '7', '27'].includes(code)) === '7'
}

/**
 * Is this SGR foreground a MUTED one — the grey a TUI writes hints and placeholders in?
 *
 * Returns null when the sequence sets no foreground, so a caller can keep the colour already in
 * effect rather than treating "no change" as a change.
 *
 * Grey is judged by the colour itself: equal channels, and dark enough to read as secondary next to
 * the near-white a composer draws real text in. OpenCode 1.18's placeholder is `38;2;128;128;128`,
 * OpenCode 2's `38;2;180;180;180` (measured on 2.0.24: above the old 0xb0 bound, so a new harness read
 * as holding a draft and every model switch was AGENT_BUSY), and its own text `38;2;255;255;255`;
 * up to 0xc0 is still well short of that white. The 256-colour ramp (232–255) and SGR 90 are the
 * same intent spelled differently.
 */
function sgrMutedForeground(params: readonly string[]): boolean | null {
  for (let index = 0; index < params.length; index += 1) {
    const code = params[index]
    if (code === '38') {
      const kind = params[index + 1]
      if (kind === '2') {
        const [r, g, b] = [params[index + 2], params[index + 3], params[index + 4]].map(Number)
        if (![r, g, b].every(Number.isFinite)) return null
        return r === g && g === b && r >= 0x40 && r <= 0xc0
      }
      if (kind === '5') {
        const n = Number(params[index + 2])
        if (!Number.isFinite(n)) return null
        // 8 is bright black; 232–255 is the grey ramp, whose middle is the secondary tone.
        return n === 8 || (n >= 236 && n <= 250)
      }
      return null
    }
    if (code === '90') return true
    if (code === '39' || code === '0' || code === '') return false
    if (/^(?:3[0-7]|9[1-7])$/.test(code)) return false
    if (code === '48' || code === '58') {
      const kind = params[index + 1]
      index += kind === '5' ? 2 : kind === '2' ? 4 : 1
    }
  }
  return null
}

/** Whether the visible character at [at] of [row], counted as stripVTControlCharacters counts, is drawn muted: dim, or in
 *  a grey foreground ([sgrMutedForeground]), as agents draw their own status and hints and never an answer's words. */
export function mutedAt(row: string, at: number): boolean {
  // Past the row's end nothing is drawn, so nothing muted.
  let dim = false, grey = false, seen = 0, muted = false
  for (const [whole, params] of row.matchAll(/\u001b\[([0-9;:]*)m|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|[\s\S]/g)) {
    if (params !== undefined) {
      const codes = params.split(/[;:]/), fg = sgrMutedForeground(codes)
      for (const code of sgrAttributes(codes)) {
        if (code === '' || code === '0' || code === '22') dim = false
        else if (code === '2') dim = true
      }
      if (fg !== null) grey = fg
    } else if (!whole.startsWith('\u001b')) {
      if (seen === at) {
        muted = dim || grey
        break
      }
      seen++
    }
  }
  return muted
}

/**
 * Is EVERY visible character here written in a muted colour — i.e. is this a hint rather than a draft?
 *
 * The third placeholder styling this module has had to learn, after dim (claude, codex, devin) and
 * italic (hermes). OpenCode draws `Ask anything… "What is the tech stack of this project?"` as a plain
 * TRUECOLOR GREY with no dim and no italic attribute at all, so [hasPlaceholderSgr] saw nothing and a
 * brand-new pane read as a pane with a draft in it: never idle, and every model switch on an agent
 * with no messages yet refused as AGENT_BUSY over an empty composer. Measured on 1.18.31.
 *
 * ⚠️ EVERY character, not any — which is what keeps this from swallowing a real draft. A composer
 * writes what the user typed in its normal near-white; one such character anywhere means this is
 * text, whatever grey hint may be sitting beside it. Spaces are not evidence of either and carry no
 * colour worth reading, so they are skipped.
 */
function allVisibleTextIsMuted(value: string): boolean {
  const sgr = /\u001b\[([0-9;:]*)m/g
  let muted: boolean | null = null
  let cursor = 0
  let sawText = false
  let match: RegExpExecArray | null
  const segment = (text: string): boolean => {
    if (!text.trim()) return true
    sawText = true
    return muted === true
  }
  while ((match = sgr.exec(value)) !== null) {
    if (!segment(value.slice(cursor, match.index))) return false
    const next = sgrMutedForeground(match[1].split(/[;:]/))
    if (next !== null) muted = next
    cursor = match.index + match[0].length
  }
  if (!segment(value.slice(cursor))) return false
  return sawText
}

/**
 * The glyph each CLI puts in front of its composer. They do not share one: cursor uses `→`, devin `❭`
 * (U+276D — close to, but not, claude's `❯` U+276F), and pi draws no marker at all. Getting this wrong is
 * not cosmetic — with no prompt found the pane never reads idle, and every switch is refused as BUSY.
 */
function promptMarker(engine: AgentEngine): RegExp {
  if (engine === 'cursor') return /→/u
  if (engine === 'devin') return /[❭›❯]/u
  if (engine === 'opencode') return /┃/u
  return /[›❯]/u
}

/** One `─` may end it: Claude Code's top rule after `/rename` is `───…─── name ─` (claude/composer.ts, task #2428). */
const COMPOSER_RULE = /^[─━]{3,}(?:.*[─━])?\s*$/
/** A row of a rule, cleaned only when it holds a rule's character: rows are read from the edge of the screen many times a
 *  reading, and cleaning each made a reading on Windows a tenth slower (#4820). */
export const ruled = (line: string) => /[─━]/.test(line) && COMPOSER_RULE.test(stripAnsi(line))
/** A row only Claude Code's own footer draws: its shortcut hint, or its permission mode with the key that cycles it. Claude
 *  Code cuts the row at the pane's width, so its start is enough: a mode's `⏵⏵`/`⏸`, or `? for sh…`. A 42-column pane on
 *  DESKTOP-0TFH0OJ (2026-10-26) showed `⏵⏵ bypass permissions on (shift+tab to`, its composer read as absent, and every
 *  message typed into it was held before its Enter as `prompt_hidden`. After a long message is pasted, the footer is
 *  only `paste again to expand` (a real agent there, 2026-11-04). It is also the one sign of the box under a draft taller
 *  than the pane (claudeTallDraftBottom), where a dialog cut at its top looks the same above its rule (#4872): a row is
 *  added here only as a real capture shows it, with the version. At 60 columns 2.1.337 wraps a long mode's row, the
 *  effort it runs at (`◐ medium · /effort`) on a row of its own (engines/claude/__fixtures__/tall-draft-bypass-*). */
const CLAUDE_FOOTER = /^\s+(?:\? for sh|[⏵⏸]+\s|paste again|.*\(shift\+tab to cycle\)|.*· \/effort\s*$)/
/**
 * The line of Claude Code's composer when it draws `>` for its marker, or -1. In the Harness terminal on Windows it draws
 * `>` and a no-break space where it draws `❯` elsewhere, so the pane never read idle and every delivery to it
 * was held (DESKTOP-0TFH0OJ, 2026-10-23). Only the bottom box counts: `>` at the start of the line under its top rule,
 * and under its bottom rule Claude Code's own footer, with nothing but indented rows. A shell prompt (`PS C:\>`), or a
 * `>` quoted or framed in output above more output, indented or not, must never read as an idle Claude Code (review of
 * #1649). A box whose footer is not drawn reads as no composer: held, never typed into. Mac and Linux are unchanged.
 */
export function claudeWindowsComposer(lines: string[]): number {
  if (process.platform !== 'win32') return -1
  // Rows are cleaned from the bottom up, only as far as the box: every screen read calls this several times, the dialog
  // readers' among them (#4820), and cleaning every row of each made a reading slower.
  const bottom = lines.findLastIndex(ruled)
  if (bottom < 2) return -1
  const below = lines.slice(bottom + 1).map(stripAnsi)
  if (below.some((line) => line.trim() && !/^\s/.test(line)) || !below.some((line) => CLAUDE_FOOTER.test(line))) return -1
  const top = lines.findLastIndex((line, index) => index < bottom && ruled(line))
  return top >= 0 && top + 1 < bottom && /^>(?:[\u00a0 ]|$)/.test(stripAnsi(lines[top + 1])) ? top + 1 : -1
}

/** Claude Code's prompt box's top rule over a draft it caps (`─── ↑ 12 more ───`, 2.1.339, #4815), read untrimmed: only
 *  Claude Code's own rule is drawn at the edge, a row the person typed is indented. After `/rename` the rule ends in the
 *  session's name (`──── harness-po ─`), as the uncapped one does (#2428): a pattern without the name read a renamed
 *  agent's long draft as no prompt and held its Enter (#4834). */
const CLAUDE_CAPPED_RULE = /^─{3,} ↑ \d+ more ─+(?:.*─)?$/
/** The line of Claude Code's capped top rule, or -1: where its prompt box starts when the box shows no `❯` row. Read on
 *  every screen, so a row is cleaned only when it holds the `↑`: cleaning each made a reading a quarter slower. */
export function claudeCappedRule(lines: string[]): number {
  return lines.findLastIndex((line) => line.includes('↑') && CLAUDE_CAPPED_RULE.test(stripAnsi(line).replace(/\u00a0/g, ' ').trimEnd()))
}

export function inspectPane(engine: AgentEngine, capture: string, takeover: Takeover = () => null, planPattern = /\bplan mode on\b/i): PaneInspection {
  if (engine === 'opencode') return inspectGutterBoxPane(capture, true)
  if (engine === 'copilot') return inspectGutterBoxPane(capture, false)
  if (engine === 'grok') return inspectGrokPane(capture)
  const rawLines = capture.split('\n')
  const boxed = engine === 'claude' ? claudeWindowsComposer(rawLines) : -1
  const promptIndex = Math.max(latestPromptLine(rawLines, engine), boxed)
  // ANSI before a boxed `>` is not text, so the raw line is searched for the first `>`.
  const [marks, rawMarks] = promptIndex === boxed && boxed >= 0 ? [/^>/, />/] : [promptMarker(engine), promptMarker(engine)]
  const prompt = promptIndex >= 0 ? rawLines[promptIndex] : ''
  const currentUi = currentPaneUi(rawLines, promptIndex)
  const dialog = DIALOG_UI.test(currentUi) || takeover(capture, currentUi) !== null
  const plan = planPattern.test(currentUi)
  const marker = stripAnsi(prompt).search(marks)
  let visible = marker >= 0 ? stripAnsi(prompt).slice(marker + 1).replace(/\u00a0/g, ' ').trim() : ''
  const rawMarker = prompt.search(rawMarks)
  const rawTail = rawMarker >= 0 ? prompt.slice(rawMarker + 1) : ''
  // Devin 3000.11 greys its placeholder in truecolor, with no dim or italic: all of it muted, it is the placeholder.
  const placeholder = hasPlaceholderSgr(rawTail) || (engine === 'devin' && allVisibleTextIsMuted(rawTail))
  if (placeholder) visible = ''
  else visible = (pastLabels(rawLines, promptIndex)?.join(' ') ?? pastIdeLabels(visible)).trim()
  const draft = visible.length > 0
  return { idle: !!prompt && !dialog && !draft, plan, dialog, draft }
}

/** What a connected IDE has open or selected, which Claude Code draws first in its box, `[⧉ In .env]` or `[⧉ 3 lines selected]`,
 *  in a colour of its own (neither dim nor grey). It goes with the next message, and changes as the person opens something else:
 *  nobody typed it. A long name is cut in its middle and its `]` drawn as `)`, so the first `]` ends it (2.1.358, #6246). */
const IDE_LABELS = /^\s*(?:\[⧉[^\]]+\]\s*)+/u
/** One such label, in a row with its colours. */
const IDE_LABEL = /\[⧉[^\]⧉]+\]/gu
/** The [text] of a box without such labels at its start; its rows stay as many. */
export function pastIdeLabels(text: string): string {
  return text.replace(IDE_LABELS, (labels) => labels.replace(/[^\n]/g, ''))
}

/**
 * The rows of Claude Code's box from its prompt row at [at] to its bottom rule, the marker off and the labels of a connected IDE
 * left out ([pastIdeLabels]); null where it begins with none, or no rule ends it. Read as a draft, such a label held every
 * delivery to an idle pane, retried each second (2026-10-21, 266 times). It is read over all its rows: a name takes two of a
 * narrow pane, and words that don't fit beside it stand on the next (#6246). Any word there is a draft and still holds.
 */
export function pastLabels(rawLines: string[], at: number): string[] | null {
  if (at < 0 || !rawLines[at]!.includes('[⧉')) return null
  const clean = (line: string) => stripAnsi(line).replace(/\u00a0/g, ' ')
  const first = clean(rawLines[at]!).replace(/^[❯>] ?/, '')
  const bottom = rawLines.findIndex((line, index) => index > at && ruled(line))
  if (!first.trimStart().startsWith('[⧉') || bottom < 0) return null
  return pastIdeLabels([first, ...rawLines.slice(at + 1, bottom).map(clean)].join('\n')).split('\n')
}

/** The rows drawn as the engine's prompt, in order: its prompt markers, and Claude Code's boxed `>` on Windows. The last is
 *  the prompt; a list row can be drawn as one (Claude Code's agent list under its prompt, a row selected). */
export function promptRows(rawLines: string[], engine: AgentEngine): number[] {
  const marks = promptMarker(engine)
  const rows = rawLines.flatMap((line, index) => isPromptLine(line, engine, marks) ? [index] : [])
  const boxed = engine === 'claude' ? claudeWindowsComposer(rawLines) : -1
  return boxed < 0 || rows.includes(boxed) ? rows : [...rows, boxed].sort((a, b) => a - b)
}

/**
 * The latest composer prompt line; picker rows use the same glyphs, but numbered rows are not prompts. Claude Code draws
 * its prompt's `❯` at the edge, as composer.ts and claudeBoxBottom read it, and its dialogs' `❯` indented: the Rewind
 * list's ` ❯ (current)`, italic as a placeholder is, read as the empty prompt once a short pane cut the conversation's
 * last message above it, and every message was typed into the list (#4872).
 */
function latestPromptLine(rawLines: string[], engine: AgentEngine): number {
  const marks = promptMarker(engine)
  return rawLines.findLastIndex((line) => isPromptLine(line, engine, marks))
}

function isPromptLine(line: string, engine: AgentEngine, marks: RegExp): boolean {
  const visible = stripAnsi(line)
  const marker = visible.search(marks)
  return marker >= 0 && (engine !== 'claude' || marker === 0) && !/^\s*\d+\.\s/.test(visible.slice(marker + 1))
}

/**
 * Old picker/plan text can remain in tmux history. Only UI below the latest prompt belongs to the
 * current interaction; if no prompt is visible, inspect the whole capture as a conservative fallback.
 */
function currentPaneUi(rawLines: string[], promptIndex: number): string {
  return stripAnsi((promptIndex >= 0 ? rawLines.slice(promptIndex) : rawLines).join('\n')).replace(/\u00a0/g, ' ')
}

export function paneModal(engine: AgentEngine, capture: string, readTakeover: Takeover = () => null): PaneTakeover | 'permission' | 'menu' | null {
  const rawLines = capture.split('\n')
  // Claude Code's dialogs are read from its prompt box's bottom rule. With no box, one is drawn in its place: read from the
  // latest prompt line, the person's last message.
  const box = engine === 'claude' ? claudeBoxBottom(rawLines) : -1
  const start = box >= 0 ? box : latestPromptLine(rawLines, engine)
  const currentUi = currentPaneUi(rawLines, start)
  const takeover = readTakeover(capture, currentUi)
  if (takeover) return takeover
  // Below the prompt line: that line is the composer, or the echo of the last message, and either can
  // hold anything a person typed. Claude Code's box's bottom rule holds nothing typed. With neither, the first row is the
  // dialog's own top: a short pane cut the rule over the plan prompt, and its question was dropped as if it were the
  // prompt (#4872).
  if (PERMISSION_UI.test(start >= 0 ? currentUi.slice(currentUi.indexOf('\n') + 1) : currentUi)) return 'permission'
  return DIALOG_UI.test(currentUi.replace(/Starting MCP servers?/gi, '')) ? 'menu' : null
}

/**
 * The line of Claude Code's prompt box's bottom rule, or -1 with no box on screen: its dialogs are read below it, where
 * only the footer and what it draws under the box are (#4815's ruled dialog under a capped box). Read from the `❯` row
 * down, a draft's own rows said "Do you want to proceed?" and held every message to that agent as a permission prompt;
 * on Windows, where the box's marker is `>`, no prompt row was found and a question anywhere in the conversation held
 * them (#4820). The box is the latest `❯` at the edge under a rule, the `>` box on Windows, the capped top rule over a
 * tall draft, which shows no `❯` row, or a draft taller than the pane (claudeTallDraftBottom). Only rows that hold a `❯`
 * are cleaned: cleaning each made a reading slower (claudeCappedRule).
 */
export function claudeBoxBottom(rawLines: string[]): number {
  const top = Math.max(claudePromptRow(rawLines), claudeCappedRule(rawLines))
  return top < 0 ? claudeTallDraftBottom(rawLines) : rawLines.findIndex((line, index) => index > top && ruled(line))
}

/** Claude Code's prompt box: its top rule, and whether it holds words typed there (its placeholder and an IDE's chips are
 *  none, a draft it caps is); null with no box drawn by its `❯` row or capped. Only the box's own rows are cleaned. */
export function claudeBox(rawLines: string[]): { top: number; typed: boolean } | null {
  const prompt = claudePromptRow(rawLines)
  if (prompt >= 1) {
    const row = rawLines[prompt]!, tail = row.slice(row.search(/[❯>]/) + 1)
    const bottom = rawLines.findIndex((line, index) => index > prompt && ruled(line))
    const [first, ...more] = pastLabels(rawLines, prompt) ?? [tail, ...rawLines.slice(prompt + 1, Math.max(bottom, prompt + 1))].map(stripAnsi)
    return { top: prompt - 1, typed: (!placeholderAlone(tail.replace(IDE_LABEL, '')) && !!first!.trim()) || more.some((line) => line.trim()) }
  }
  const capped = claudeCappedRule(rawLines)
  return capped >= 0 ? { top: capped, typed: true } : null
}

/** The first row of Claude Code's prompt box, its `❯` (`>` on Windows) under the box's top rule, or -1. */
export function claudePromptRow(rawLines: string[]): number {
  const boxed = rawLines.findLastIndex((line, index) => index > 0 && line.includes('❯')
    && /^❯(?:\s|$)/.test(stripAnsi(line)) && COMPOSER_RULE.test(stripAnsi(rawLines[index - 1])))
  return Math.max(boxed, claudeWindowsComposer(rawLines))
}

/**
 * The bottom rule of Claude Code's prompt box under a draft taller than the pane, or -1. Before 2.1.339 the box outgrows
 * the pane: its top rule and `❯` row scroll off, and the screen shows the draft's further rows, indented or blank, down
 * to the bottom rule. Read as no box, the whole screen was read, and a draft saying "Do you want to proceed?" held every
 * message as a permission prompt (#4820). The box, here and in composer.ts: the first rule, indented or not (one the
 * person typed is taken for it, and the real one under it then holds the message: cappedDraft.spec.ts), every row above
 * it blank or indented two spaces (a dialog's rows are indented one column, the conversation's start at the edge), and
 * under it only the box's own rows: blank, its footer (CLAUDE_FOOTER) or a `/` or `@` popup. A question taller than the
 * pane in the fullscreen renderer of 2.1.327-2.1.337, which keeps no history, loses its question and `❯` row, and shows
 * its options indented over its inner rule as a draft's rows are, then `Chat about this` and its keys: read as the box,
 * a message was typed into the dialog's free-text row, and the person's next Enter sent it as the answer (#4872). A
 * custom statusLine under the box is not told apart from a dialog's rows, so such a draft reads as no box and is held.
 * Rows are cleaned from the top only until one is not the draft's, which on a screen with no box is its first few, and
 * under the rule only once one is found.
 */
export function claudeTallDraftBottom(lines: string[]): number {
  const clean = (line: string) => stripAnsi(line).replace(/\u00a0/g, ' ')
  let bottom = -1
  for (let index = 0; index < lines.length && bottom < 0; index += 1) {
    const line = clean(lines[index])
    if (COMPOSER_RULE.test(line.trim())) bottom = index
    else if (line.trim() && !line.startsWith('  ')) return -1
  }
  if (bottom < 1) return -1
  const below = lines.slice(bottom + 1).map(clean)
  if (below.every((line) => !line.trim() || CLAUDE_FOOTER.test(line))) return bottom
  return claudePopupOpen(lines.slice(0, bottom).map(clean), below) ? bottom : -1
}

/** The word being typed at the end of a draft, where a `/command` or an `@mention` opens its popup. */
export function typedToken(draft: string): string {
  return draft.split(/\s/).at(-1) ?? ''
}

/** Whether Claude Code's `/` command or `@` suggestion popup is open under its prompt box: [draft] is the box's rows, its
 *  `❯` taken off, and [below] the rows under its bottom rule, both cleaned of escapes. */
export function claudePopupOpen(draft: string[], below: string[]): boolean {
  const token = typedToken(draft.map((line) => line.trim()).join(' ').trim())
  const rows = below.map((line) => line.trim()).filter(Boolean)
  if (token.startsWith('/') && rows.some((row) => /^\/[\w:.-]/.test(row))) return true
  if (!token.startsWith('@')) return false
  const typed = token.slice(1).toLowerCase()
  // A file or agent suggestion, by what is typed after the `@`; with nothing typed yet, any row but the
  // footer's own (its mode and its hints).
  return rows.some((row) => typed ? row.replace(/^@/, '').toLowerCase().startsWith(typed) : !/^(?:\?|⏵|esc\b)/.test(row))
}

const DIALOG_UI = /Select Model(?: and Effort)?|Select Reasoning Level|Advanced Reasoning|(?<!between )Available models|Models matching|Edit Parameters|Type to filter.*Tab to edit|Esc to go back|Press enter to confirm|Do you want to proceed|Allow this action|permission required|Starting MCP servers?/i

/** The approval prompts among them. */
/**
 * An approval prompt's question. Claude Code asks "Do you want to proceed?", "Do you want to make this
 * edit to <file>?", "Do you want to allow Claude to fetch this content?", "Do you want to <verb> <target>?"
 * for the other tools, and "Would you like to proceed?" over a plan (2.1.289); Codex asks "Would you like
 * to run the following command?" and the like. The rows under it are read too (askQuestion.ts), but a
 * row wrapped in a narrow pane breaks that reading, and the question alone must still hold a message:
 * Enter approves the first row. Asked only below the prompt line, so never of what a person typed.
 */
const PERMISSION_UI = /\bDo you want to\b|\bWould you like to (?:proceed|run|make|apply|allow)\b|Allow this action|permission required/i

/** The rule a gutter-box composer is closed with: `╹▀▀▀▀…`. */
const GUTTER_BOX_RULE = /[─▀▁▔]{8,}/u

/**
 * A composer drawn as a BOX with a `┃` gutter — OpenCode's and Copilot's, which are the same shape.
 *
 * The generic reader cannot read either one. OpenCode's `┃` does not stop at the text: the last
 * gutter line is the box's own STATUS strip — `Build · <model> · <account>`, sitting directly on
 * the rule that closes the box — so taking the last line carrying the marker reads what the BOX says
 * about itself as something the user typed. Copilot fails one step earlier: its composer carries no
 * `›`/`❯` at all, while every message the user has ALREADY SENT is echoed into the transcript as
 * `❯ <text>` in full brightness, so the generic reader walks back to the last of those and reads a
 * sent message as a draft. Either way the pane was permanently "holding a draft": never idle, and
 * every retarget and model switch refused as AGENT_BUSY over an empty composer. Third variant of the
 * failure hermes had — there the placeholder was not recognised, here the wrong line is read.
 *
 * [hasStatusStrip] is the one thing that differs between the two, and it is OpenCode's alone. The
 * strip is identified by WHERE it is — the gutter line the closing rule sits under — rather than by
 * what it says, which is three variable fields that change with the model, the mode and the account.
 * When no rule follows, no strip is assumed and every gutter line counts as composer: a layout we do
 * not recognise must not silently swallow a line the user typed in. Copilot's box has no strip, so
 * its single gutter line IS the composer and dropping it would read a real draft as an empty prompt
 * — the one direction this must never be wrong in.
 *
 * Every gutter line is checked, not just the last: a long message wraps down the box, and reading
 * one line of it would call a full composer empty.
 *
 * A dialog needs no special case in either engine: both REPLACE the composer with the picker or the
 * permission prompt, so no gutter is on screen at all and the pane reads not-idle from the empty run
 * below rather than from [DIALOG_UI].
 */
function inspectGutterBoxPane(capture: string, hasStatusStrip: boolean): PaneInspection {
  const rawLines = capture.split('\n')
  const marks = /┃/u
  // The LAST contiguous run of gutter lines. Earlier runs are previous composers still in scrollback
  // — the message the user already sent is not a draft.
  const gutter: number[] = []
  for (let index = rawLines.length - 1; index >= 0; index -= 1) {
    if (marks.test(stripAnsi(rawLines[index]))) { gutter.unshift(index); continue }
    if (gutter.length > 0) break
  }
  if (gutter.length === 0) return { idle: false, plan: false, dialog: false, draft: false }
  const last = gutter[gutter.length - 1]
  const closed = last + 1 < rawLines.length && GUTTER_BOX_RULE.test(stripAnsi(rawLines[last + 1]))
  const composer = hasStatusStrip && closed ? gutter.slice(0, -1) : gutter
  const currentUi = stripAnsi(rawLines.slice(gutter[0]).join('\n')).replace(/\u00a0/g, ' ')
  const dialog = DIALOG_UI.test(currentUi)
  const draft = composer.some((index) => {
    const line = rawLines[index]
    const visibleMarker = stripAnsi(line).search(marks)
    if (visibleMarker < 0) return false
    const rawMarker = line.search(marks)
    // The box's interior, not the rest of the row: a panel floating over the composer writes into
    // these same lines, and its text is not a draft. See [gutterBoxInterior]. With no marker in the
    // RAW line there is no interior to bound — read the whole row, the direction that keeps a draft.
    const interior = rawMarker < 0
      ? stripAnsi(line).slice(visibleMarker + 1)
      : gutterBoxInterior(line, rawMarker)
    if (hasPlaceholderSgr(interior) || allVisibleTextIsMuted(interior)) return false
    return stripAnsi(interior).replace(/\u00a0/g, ' ').trim().length > 0
  })
  return { idle: !dialog && !draft, plan: /\bplan mode on\b/i.test(currentUi), dialog, draft }
}

/**
 * The context readout Pi's footer always carries — `0.0%/500k`, `1.5%/200k`. Present whether or not the
 * model advertises a thinking ladder, and drawn by the normal view alone, which is what makes it the
 * honest "the footer is on screen" signal. No `g` flag, so `test` carries no `lastIndex` between calls.
 */


/**
 * Grok draws its composer as a ROUNDED BOX, and the generic reader counts the box's own right edge
 * as something the user typed.
 *
 * Its empty composer is one line — `│ ❯` … padding … `│` — inside `╭─…─╮` above and
 * `╰─… Grok 4.6 (xhigh) ─╯` below. The shared reader takes everything after `❯`, strips ANSI, trims,
 * and finds `│`: one character, non-empty, so `draft` was true. Measured on a real pane
 * (`harness-grok-*`, 2026-09-09) with nothing typed into it: `visible after marker = "│"`, `draft =
 * true`, `idle = false`. Not a transient — the edge is drawn on every frame, so idle was false for
 * the agent's whole life and EVERY model switch came back AGENT_BUSY over an empty prompt. Same
 * family as the hermes and gutter-box bugs above; here the culprit is the box, not the placeholder.
 *
 * So the composer is the box's INTERIOR: the run of `│` body lines, read between their first and
 * last `│` rather than from the marker to end-of-line. Every body line is checked, not just the one
 * carrying `❯` — a long message wraps down the box and reading one line of it would call a full
 * composer empty.
 *
 * ⚠️ `│` is also Grok's footer separator (`Shift+Tab:mode │ Ctrl+x:shortcuts`), which sits BELOW the
 * box. It is excluded by requiring a body line to both open and close with `│`, which the footer —
 * one separator, no edges — never does.
 */
function inspectGrokPane(capture: string): PaneInspection {
  const rawLines = capture.split('\n')
  const visibleLines = rawLines.map((line) => stripAnsi(line).replace(/ /g, ' '))
  // The LAST box in the capture. Earlier ones are composers already sent, still in scrollback.
  const bottom = visibleLines.findLastIndex((line) => /^\s*╰[─╌]*.*╯\s*$/u.test(line))
  const top = bottom < 0
    ? -1
    : visibleLines.slice(0, bottom).findLastIndex((line) => /^\s*╭[─╌]+╮\s*$/u.test(line))
  // No recognisable box is "we cannot tell", which the caller reads as busy — the safe direction.
  // Respawning a pane whose layout we do not understand could discard a draft.
  if (top < 0 || bottom - top < 2) return { idle: false, plan: false, dialog: false, draft: false }
  const currentUi = visibleLines.slice(top).join('\n')
  const dialog = DIALOG_UI.test(currentUi)
  const draft = rawLines.slice(top + 1, bottom).some((line, offset) => {
    const visible = visibleLines[top + 1 + offset]
    const first = visible.indexOf('│')
    const last = visible.lastIndexOf('│')
    // Both edges, and not the same character: anything else is not a body line of this box.
    if (first < 0 || last <= first) return false
    const rawMarker = line.search(/[›❯]/u)
    if (rawMarker >= 0 && hasPlaceholderSgr(line.slice(rawMarker + 1))) return false
    // The marker is chrome, not content — it is printed whether or not anything was typed.
    return visible.slice(first + 1, last).replace(/[›❯]/u, '').trim().length > 0
  })
  return { idle: !dialog && !draft, plan: /\bplan mode on\b/i.test(currentUi), dialog, draft }
}

/**
 * Pi draws no composer marker, so idleness is read from its layout instead: the composer is the band
 * between the last two `───` rules, and the footer (`minimax/minimax-m3 • high`) is only rendered by the
 * normal view. A non-empty band is a draft the user is still typing — injecting there would splice a
 * slash command into their sentence.
 */
