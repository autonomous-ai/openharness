/**
 * Reading a typed prompt in a composer: the mechanics Claude Code's and Codex's submission readers
 * (nativeSubmission.ts) share with the core's reading for the engines not yet behind a facet
 * (lib/sessionInput.ts). Moved verbatim from sessionInput.ts, so a prompt is judged as it was before.
 */

export function visibleTerminal(value: string): string {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
}

export function normalizedTerminalText(value: string): string {
  return visibleTerminal(value).replace(/\s+/g, ' ').trim()
}

// Composer region = from the last prompt-marker line to the end (mirrors runtimeProfile.currentPaneUi).
// Marker set covers claude ❯, codex ›, cursor →. A numbered row after the marker is a dialog's, not a prompt.
function composerRegion(capture: string): string {
  const lines = visibleTerminal(capture).split('\n')
  const idx = lines.findLastIndex((line) => {
    const marker = line.search(/[›❯→]/u)
    return marker >= 0 && !/^\s*\d+\.\s/.test(line.slice(marker + 1))
  })
  return (idx >= 0 ? lines.slice(idx) : lines).join('\n') // no marker → whole pane (safe fallback)
}

/** True while the injected prompt is still sitting un-submitted in the terminal composer. */
export function composerHolds(capture: string, content: string): boolean {
  const expected = normalizedTerminalText(content)
  return !!expected && normalizedTerminalText(composerRegion(capture)).includes(expected)
}

/** A row begins with a prompt marker: some composer is drawn, whatever it holds. */
export function composerShown(capture: string): boolean {
  return /^\s*[›❯→]/mu.test(visibleTerminal(capture))
}

/** What a connected IDE has open or selected, which Claude Code draws first in its box, `[⧉ In .env]` or `[⧉ 3 lines selected]`,
 *  in a colour of its own (neither dim nor grey). It goes with the next message, and changes as the person opens something else:
 *  nobody typed it. A long name is cut in its middle and its `]` drawn as `)`, so the first `]` ends it (2.1.358, #6246). */
const IDE_LABELS = /^\s*(?:\[⧉[^\]]+\]\s*)+/u
/** The [text] of a box without such labels at its start; its rows stay as many. */
export function pastIdeLabels(text: string): string {
  return text.replace(IDE_LABELS, (labels) => labels.replace(/[^\n]/g, ''))
}

/** Pictures in the box, as Claude Code and Codex record them. */
const PICTURES = /^(?:\[Image #\d+\]\s*)+$/
/** Claude Code's marks around a paste, which a message typed by Harness is (engines/claude/submission.ts). */
const PASTE_MARKS = /<\/?pasted_content id="[a-f0-9]+">/g
/** Fewer letters may end a prompt of the person's own: "does this look ok". */
const PROOF_LETTERS = 12

const plain = (text: string): string => text.replace(PASTE_MARKS, ' ').replace(/\r\n/g, '\n').trim()

/** What a turn's [prompt] holds before the message [sent], which it ends with; null when it does not. */
export function heldBefore(prompt: string, sent: string): string | null {
  const all = plain(prompt), message = plain(sent)
  return all.endsWith(message) ? all.slice(0, all.length - message.length) : null
}

/**
 * Whether a turn's [prompt] is the message [sent] with what its box already held before it: pictures, or a draft. A short one
 * behind a draft is not said to be: taken for sent when it was not, its words would be lost unseen.
 */
export function sentBehind(prompt: string, sent: string): boolean {
  const before = heldBefore(prompt, sent)
  return before !== null && (PICTURES.test(before) || (plain(sent).length >= PROOF_LETTERS && /\s$/.test(before)))
}

/** A row at the pane's edge that begins an input box, by any engine's marker, or a prompt sent before. */
const MARKED_ROW = /^[›»❯>](?:\s|$)/

/**
 * Whether [capture] shows [draft] word for word from the last marked row on, spaces aside: beside an engine's reading that its
 * box holds exactly that, which a label counting as many characters is taken for too. Not where nothing is drawn over that
 * row: a draft as tall as the pane may begin out of sight. An IDE's label before it is no word of it.
 */
export function draftShown(capture: string, draft: string): boolean {
  const bare = (text: string): string => text.replace(/\s+/g, '')
  const rows = visibleTerminal(capture).split('\n')
  const first = rows.findLastIndex((row) => MARKED_ROW.test(row))
  const held = bare(rows.slice(first).join('')).slice(1), words = bare(draft)
  return rows.slice(0, Math.max(0, first)).some((row) => /[\p{L}\p{N}]/u.test(row)) && (held.startsWith(words) || pastIdeLabels(held).startsWith(words))
}
