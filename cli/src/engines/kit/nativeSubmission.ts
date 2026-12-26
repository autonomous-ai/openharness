/**
 * Claude Code's and Codex's reading of a prompt typed into their composer, in their engine worker. The core's
 * session input judged the composer from its last prompt marker down and the Device's route from Claude Code's
 * `❯` or Codex's `›` alone; both readings moved here (sessionInput.ts, deviceInput.ts), and where the engine's own
 * reader finds its box both read the box's rows instead (#6110, [nativeSubmission]).
 */
import type { SubmissionReading } from '../facets/submission.js'
import type { AgentEngine } from '../types.js'
import { claudeCappedRule, inspectPane, pastIdeLabels } from './pane.js'
import { composerHolds, composerShown, visibleTerminal } from './submission.js'

/** The Device's reading: only `❯` and `›` start a composer, a pane with neither is unreadable rather than read
 *  whole, and the prompt is compared as typed. */
function nativeDraft(capture: string, content: string): SubmissionReading['nativeDraft'] {
  const lines = visibleTerminal(capture).split('\n')
  const index = lines.findLastIndex(line => /[›❯]/u.test(line) && !/[›❯]\s*\d+\.\s/u.test(line))
  if (index < 0) return 'unreadable'
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()
  return normalize(lines.slice(index).join('\n')).includes(normalize(content)) ? 'pending' : 'clear'
}

/** Claude Code's label for a paste past 800 characters or two lines, and for the folded middle of a very long one (2.1.353);
 *  Codex's for one past 1000 characters. Read with every space out, as rows wrap anywhere. */
const CLAUDE_LABEL = /^\[Pastedtext#\d+(?:\+(\d+)lines?)?\]$/
const CLAUDE_CUT = /^(.*)\[\.\.\.Truncatedtext#\d+\+\d+lines\.\.\.\](.*)$/
const CODEX_LABEL = /^\[PastedContent\d+chars\]$/
/** Codex's label for [prompt], every space out. */
const codexLabel = (prompt: string): string => `[PastedContent${[...prompt].length}chars]`

/** Text compared without spaces: a row wraps inside a word too. */
const bare = (text: string): string => visibleTerminal(text).replace(/\s+/g, '')

/** What [rows] of a box hold, every space out: an IDE's label is a part of it only where the [prompt] begins with one too. */
function heldIn(engine: AgentEngine, rows: string[], prompt: string): string {
  const drawn = bare(rows.join('')), typed = bare(prompt)
  return engine === 'claude' && pastIdeLabels(typed) === typed ? pastIdeLabels(drawn) : drawn
}
/** The end of such a label, its first row out of sight in a capped box: on the first row there, as it takes two at most, with
 *  words behind it. A guess, so never the prompt's own for sure. */
const LABEL_END = /^[^[\]]*\](?=.)/

/**
 * The box's rows against the prompt, compared without spaces. Codex's label counts the characters, which is its own;
 * Claude Code's counts lines only, and a person's paste of as many draws the same one.
 */
function readBox(engine: AgentEngine, capture: string, rows: string[] | null, prompt: string): SubmissionReading['box'] {
  if (!rows) return 'unreadable'
  const shown = heldIn(engine, rows, prompt), typed = bare(prompt)
  if (!shown || (rows.slice(1).every((row) => !row.trim()) && !inspectPane(engine, capture).draft)) return 'empty'
  if (!typed) return 'other'
  if (shown === typed) return 'own'
  if (engine === 'codex' && CODEX_LABEL.test(shown)) return shown === codexLabel(prompt) ? 'own' : 'other'
  const label = engine === 'claude' ? CLAUDE_LABEL.exec(shown) : null
  if (label) return Number(label[1] ?? 0) === prompt.split('\n').length - 1 ? 'maybe' : 'other'
  const cut = engine === 'claude' ? CLAUDE_CUT.exec(shown) : null
  if (cut) return typed.startsWith(cut[1]) && typed.endsWith(cut[2]) ? 'maybe' : 'other'
  const cutLabel = engine === 'claude' && rows[0]!.includes(']') && claudeCappedRule(capture.split('\n')) >= 0
  const rest = cutLabel ? shown.replace(LABEL_END, '') : shown
  return typed.includes(shown) || typed.includes(rest) ? 'maybe' : 'other'
}

/** A box as its engine's reader finds it: its rows, and the screen's rows under them where nothing drawn ends it. */
interface Box { rows: string[]; under: string[] }

/**
 * [engine]'s reading, the rows of its box found by its own composer reader. Where it finds them, the prompt is still a draft
 * only when the box holds it, as typed or, in Codex, as its label: in its rows, and in the rows under them where nothing drawn
 * ends the box ([Box]), as its reader may end it above the rest of the message, after the person's words too. Read from the
 * last prompt marker down, Codex's footer counted, and it shows the thread's title, which in a new thread is the prompt itself
 * (Codex 0.175+, the Dell's 0.177.4), so an empty box held a message Codex had taken, which got Enters and was told refused
 * (#6110). Rows that are the prompt's end alone may be the rest of it in a box capped above them (Claude Code 2.1.339): no
 * draft, so no Enter on them, nor `clear` on the Device's route, which read none there before. With none found, the pane is
 * read as before.
 */
export function nativeSubmission(engine: AgentEngine, composerRows: (capture: string) => Box | null) {
  return (capture: string, prompt: string): SubmissionReading => {
    const found = composerRows(capture), box = readBox(engine, capture, found?.rows ?? null, prompt), composer = composerShown(capture)
    if (!found) return { draft: composerHolds(capture, prompt), composer, nativeDraft: nativeDraft(capture, prompt), box }
    const shown = heldIn(engine, found.rows, prompt), typed = bare(prompt), held = heldIn(engine, [...found.rows, ...found.under], prompt)
    const holds = !!typed && box !== 'empty' && (held.includes(typed) || (engine === 'codex' && held.includes(codexLabel(prompt))))
    const end = !holds && box === 'maybe' && typed.endsWith(shown)
    return { draft: holds, composer, nativeDraft: holds ? 'pending' : end ? 'unreadable' : 'clear', box }
  }
}
