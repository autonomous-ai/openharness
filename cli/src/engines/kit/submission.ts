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

/** A picture's mark in a message, its number not known yet: the engine gives it. */
export const ANY_PICTURE = '[Image #]'

/** A message of [count] pictures and [words], as the box is to hold it. */
export function withPictures(count: number, words: string): string {
  return ANY_PICTURE.repeat(count) + words
}

/** The marks [text] begins with, numbered or not, and the words after them. */
export function splitPictures(text: string): { marks: string[]; words: string } {
  const begins = /^(?:\s*\[Image #\d*\])+\s*/.exec(text)?.[0] ?? ''
  return { marks: begins.match(/\[Image #\d*\]/g) ?? [], words: text.slice(begins.length) }
}

/** A file Harness kept for an agent, by its whole path: `…/file-<8 hex>-<name>`. */
const KEPT_FILE = /^(?:\/|[A-Za-z]:[\\/]).*[\\/]file-[0-9a-f]{8}-[^\\/]+$/

/** How many of the kept files that [words] end with, one a line, are named as a picture: an agent may make a mark of each. */
export function mayBecomePictures(words: string): number {
  const lines = words.trimEnd().split('\n').map((line) => line.trim())
  const kept = lines.slice(lines.findLastIndex((line) => !KEPT_FILE.test(line)) + 1)
  return kept.filter((line) => /\.(?:png|jpe?g|gif|webp)$/i.test(line)).length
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
 * row: a draft as tall as the pane may begin out of sight.
 */
export function draftShown(capture: string, draft: string): boolean {
  const bare = (text: string): string => text.replace(/\s+/g, '')
  const rows = visibleTerminal(capture).split('\n')
  const first = rows.findLastIndex((row) => MARKED_ROW.test(row))
  return rows.slice(0, Math.max(0, first)).some((row) => /[\p{L}\p{N}]/u.test(row)) && bare(rows.slice(first).join('')).slice(1).startsWith(bare(draft))
}
