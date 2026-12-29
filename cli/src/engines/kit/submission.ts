/**
 * Reading a typed prompt in a composer: the mechanics Claude Code's and Codex's submission readers
 * (nativeSubmission.ts) share with the core's reading for the engines not yet behind a facet
 * (lib/sessionInput.ts). Moved verbatim from sessionInput.ts, so a prompt is judged as it was before.
 */
import { pastIdeLabels } from './pane.js'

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

/** What an engine draws in its box for what it holds: a fold's label, or the name of a file open in an editor. In a message they are
 *  letters alone, and nothing on the screen says which. */
export const DRAWN_LABEL = /\[(?:pasted|\.\.\.|⧉)/i

/** Words an engine runs as a command, `/review` or `$skill`, only at the start of its box (#6162). A path is no command. */
const COMMAND = /^[/$][\w:-]+(?!\S)/

/** A message of [count] pictures and [words], as the box is to hold it: the marks first, or behind a command's words. */
export function withPictures(count: number, words: string): string {
  return COMMAND.test(words) ? words + ANY_PICTURE.repeat(count) : ANY_PICTURE.repeat(count) + words
}

/** A command's words and how many marks of its own stand behind them ([withPictures]); null for any other prompt. */
export function picturesBehind(prompt: string): { words: string; count: number } | null {
  // From the end: a pattern for the last of many marks starts again at each of them.
  let end = prompt.length
  while (prompt.endsWith(ANY_PICTURE, end)) end -= ANY_PICTURE.length
  const words = prompt.slice(0, end)
  return end < prompt.length && COMMAND.test(words) ? { words, count: (prompt.length - end) / ANY_PICTURE.length } : null
}

/** The marks [text] begins with, numbered or not, and the words after them. */
export function splitPictures(text: string): { marks: string[]; words: string } {
  const begins = /^(?:\s*\[Image #\d*\])+\s*/.exec(text)?.[0] ?? ''
  return { marks: begins.match(/\[Image #\d*\]/g) ?? [], words: text.slice(begins.length) }
}

/** A file Harness kept for an agent, by its whole path: `…/file-<8 hex>-<name>`. */
const KEPT_FILE = /^(?:\/|[A-Za-z]:[\\/]).*[\\/]file-[0-9a-f]{8}-[^\\/]+$/

/** How many marks an agent may make of [words] that are kept files named as a picture, one a line, and nothing else: Claude Code
 *  2.1.358 and Codex 0.180.0 leave such a path under words as text. */
function mayBecomePictures(words: string): number {
  const lines = words.trim().split('\n').map((line) => line.trim())
  return lines.every((line) => KEPT_FILE.test(line) && /\.(?:png|jpe?g|gif|webp)$/i.test(line)) ? lines.length : 0
}

/** Pictures in the box, as Claude Code and Codex record them. */
const PICTURES = /^(?:\[Image #\d+\]\s*)+$/
/** Claude Code's marks around a paste, which a message typed by Harness is (engines/claude/submission.ts). */
const PASTE_MARKS = /<\/?pasted_content id="[a-f0-9]+">/g
/** Fewer letters may end a prompt of the person's own: "does this look ok". */
const PROOF_LETTERS = 12

const plain = (text: string): string => text.replace(PASTE_MARKS, ' ').replace(/\r\n/g, '\n').trim()
/** The words of a message of [pictures] of its own ([withPictures]), and whether their marks stand behind them. */
const ownWords = (sent: string, pictures: number) => {
  const last = pictures > 0 && !sent.startsWith(ANY_PICTURE), marks = pictures * ANY_PICTURE.length
  return { last, words: plain(last ? sent.slice(0, -marks) : sent.slice(marks)) }
}

/** What a turn's [prompt] holds before the message [sent], which it ends with; null when it does not. A message of [pictures] of its
 *  own ([withPictures]), which only its caller knows, has their marks right before its words, whatever blanks the engine puts between. */
export function heldBefore(prompt: string, sent: string, pictures = 0): string | null {
  const all = plain(prompt), { last, words } = ownWords(sent, pictures)
  if (last) {
    const tail = new RegExp(`(?:\\s*\\[Image #\\d+\\]){${pictures}}$`).exec(all), head = tail ? all.slice(0, tail.index) : ''
    return tail && head.endsWith(words) ? head.slice(0, head.length - words.length) : null
  }
  if (!all.endsWith(words)) return null
  let at = all.length - words.length
  const found = pictures ? [...all.slice(0, at).matchAll(/\[Image #\d+\]\s*/g)].slice(-pictures) : []
  if (found.length < pictures) return null
  for (const { index, 0: text } of found.reverse()) {
    if (index + text.length !== at) return null
    at = index
  }
  return all.slice(0, at)
}

/**
 * Whether a turn's [prompt] is the message [sent] with what its box already held before it: pictures, or a draft. A short one
 * behind a draft is not said to be: taken for sent when it was not, its words would be lost unseen. Its own [pictures] right
 * before its words are proof; their marks alone are not. Kept files an agent made pictures of behind them are looked for as the
 * marks they became.
 */
export function sentBehind(prompt: string, sent: string, pictures = 0): boolean {
  const before = heldBefore(prompt, sent, pictures), { words } = ownWords(sent, pictures)
  if (before !== null && (PICTURES.test(before) || (pictures ? !!words : words.length >= PROOF_LETTERS && /\s$/.test(before)))) return true
  const made = pictures && mayBecomePictures(words)
  const held = made ? heldBefore(prompt, withPictures(pictures + made, ''), pictures + made) : null
  return held === '' || (held !== null && PICTURES.test(held))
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
