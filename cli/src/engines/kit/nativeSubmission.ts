/**
 * Claude Code's and Codex's reading of a prompt typed into their composer, in their engine worker. The core's
 * session input judged the composer from its last prompt marker down and the Device's route from Claude Code's
 * `❯` or Codex's `›` alone; both readings moved here (sessionInput.ts, deviceInput.ts), and where the engine's own
 * reader finds its box both read the box's rows instead (#6110, [nativeSubmission]).
 */
import type { SubmissionReading } from '../facets/submission.js'
import type { AgentEngine } from '../types.js'
import { inspectPane } from './pane.js'
import { composerHolds, composerShown, normalizedTerminalText, visibleTerminal } from './submission.js'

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
const CODEX_LABEL = /^\[PastedContent(\d+)chars\]$/

/** Text compared without spaces: a row wraps inside a word too. */
const bare = (text: string): string => visibleTerminal(text).replace(/\s+/g, '')

/**
 * The box's rows against the prompt, compared without spaces. Codex's label counts the characters, which is its own;
 * Claude Code's counts lines only, and a person's paste of as many draws the same one.
 */
function readBox(engine: AgentEngine, capture: string, rows: string[] | null, prompt: string): SubmissionReading['box'] {
  if (!rows) return 'unreadable'
  const shown = bare(rows.join('')), typed = bare(prompt)
  if (!shown || (rows.slice(1).every((row) => !row.trim()) && !inspectPane(engine, capture).draft)) return 'empty'
  if (!typed) return 'other'
  if (shown === typed) return 'own'
  const codex = engine === 'codex' ? CODEX_LABEL.exec(shown) : null
  if (codex) return Number(codex[1]) === [...prompt].length ? 'own' : 'other'
  const label = engine === 'claude' ? CLAUDE_LABEL.exec(shown) : null
  if (label) return Number(label[1] ?? 0) === prompt.split('\n').length - 1 ? 'maybe' : 'other'
  const cut = engine === 'claude' ? CLAUDE_CUT.exec(shown) : null
  if (cut) return typed.startsWith(cut[1]) && typed.endsWith(cut[2]) ? 'maybe' : 'other'
  return typed.includes(shown) ? 'maybe' : 'other'
}

/**
 * [engine]'s reading, the rows of its box found by its own composer reader. Where it finds them, the prompt is still a draft
 * only when they hold it: read from the last prompt marker down, Codex's footer counted, and it shows the thread's title,
 * which in a new thread is the prompt itself (Codex 0.175+, the Dell's 0.177.4), so an empty box held a message Codex had
 * taken, which got Enters and was told refused (#6110). With none found, the pane is read as before; so too when the rows
 * show the prompt's start alone, as the reader may have ended the box above the rest of it (Codex's unruled box at its first
 * blank row over a numbered list, a box whose rule is off screen): read from those rows alone, that message got no Enter and
 * was told sent.
 */
export function nativeSubmission(engine: AgentEngine, composerRows: (capture: string) => string[] | null) {
  return (capture: string, prompt: string): SubmissionReading => {
    const rows = composerRows(capture), box = readBox(engine, capture, rows, prompt), composer = composerShown(capture)
    if (!rows || (box === 'maybe' && bare(prompt).startsWith(bare(rows.join(''))))) return { draft: composerHolds(capture, prompt), composer, nativeDraft: nativeDraft(capture, prompt), box }
    const expected = normalizedTerminalText(prompt)
    const holds = !!expected && box !== 'empty' && normalizedTerminalText(rows.join('\n')).includes(expected)
    return { draft: holds, composer, nativeDraft: holds ? 'pending' : 'clear', box }
  }
}
