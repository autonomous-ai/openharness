// Claude Code's wait lines from its binary (#5640): the CHANGELOG names some screens that wait on the person, and the
// binary's strings name the rest. A wait line is the short text Claude Code raises when a screen waits (`Teammate setup
// needs your input`, `choose: …`). Claude Code ships no source, and its bundle keeps its strings glued end to end, so
// this is a heuristic, the one claudeWaitLines.spec.ts describes, fixed on the 2.1.351 binary: where a string starts,
// a few shapes a wait line takes, and 80 characters at most. Pure: the lister reads the bytes.
import { createHash } from 'node:crypto'
import type { Source } from './ledger.js'

const MIN_RUN = 12
const MAX_LINE = 80

const ascii = (b: number) => b >= 0x20 && b <= 0x7e

// The bundle keeps UTF-16LE strings beside its one-byte ones, and an ASCII unit of one (`f\0i\0`) reads as printable,
// so a run took a neighbour's first byte (2.1.351, 81375091: `… this artifact.f`). #5640.
const opensUtf16 = (bytes: Uint8Array, i: number) => bytes[i + 1] === 0 && ascii(bytes[i + 2]) && bytes[i + 3] === 0

/**
 * The bytes at the start of a run at `i` that are the last unit of a UTF-16LE string just before it, or 0. Only units
 * of U+2000-U+20FF reach a run, `…` and `•` whole (0x26 0x20) and `’`, `“` or `—` by their high byte, a space
 * (2.1.351, 86758073: `start…` glued `& ` to ` yourself, …`). #5640.
 */
function utf16Tail(bytes: Uint8Array, i: number): number {
  if (bytes[i - 1] === 0 && ascii(bytes[i - 2]) && bytes[i + 1] === 0x20) return 2
  if (bytes[i] === 0x20 && bytes[i - 1] > 0 && bytes[i - 1] < 0x20 && bytes[i - 2] === 0 && ascii(bytes[i - 3])) return 1
  return 0
}

// A UTF-8 continuation byte's six bits, or -1.
const continuation = (b: number) => ((b & 0xc0) === 0x80 ? b & 0x3f : -1)

/**
 * The bytes of the printable character at `i`, or 0: ASCII `0x20-0x7E` that opens no UTF-16LE string, or a whole
 * UTF-8 sequence for a code point from U+00A0 up (no C1 control, no overlong form, no surrogate).
 */
function printableWidth(bytes: Uint8Array, i: number): number {
  const b = bytes[i]
  if (b >= 0x20 && b <= 0x7e) return bytes[i + 1] === 0 && opensUtf16(bytes, i) ? 0 : 1
  if (b < 0xc2 || b > 0xf4) return 0
  const b1 = continuation(bytes[i + 1])
  if (b1 < 0) return 0
  if (b <= 0xdf) return (((b & 0x1f) << 6) | b1) >= 0xa0 ? 2 : 0
  const b2 = continuation(bytes[i + 2])
  if (b2 < 0) return 0
  if (b <= 0xef) {
    const cp = ((b & 0x0f) << 12) | (b1 << 6) | b2
    return cp >= 0x800 && (cp < 0xd800 || cp > 0xdfff) ? 3 : 0
  }
  const b3 = continuation(bytes[i + 3])
  if (b3 < 0) return 0
  const cp = ((b & 0x07) << 18) | (b1 << 12) | (b2 << 6) | b3
  return cp >= 0x10000 && cp <= 0x10ffff ? 4 : 0
}

/** The maximal runs of at least 12 printable characters, in byte order. Anything else ends a run. */
export function printableRuns(bytes: Uint8Array): string[] {
  const decoder = new TextDecoder()
  const runs: string[] = []
  let start = -1
  let chars = 0
  let i = 0
  while (i < bytes.length) {
    const width = printableWidth(bytes, i)
    if (width === 0) {
      if (chars >= MIN_RUN) runs.push(decoder.decode(bytes.subarray(start, i)))
      start = -1
      chars = 0
      i++
      continue
    }
    if (start < 0) {
      const tail = utf16Tail(bytes, i)
      if (tail > 0) {
        i += tail
        continue
      }
      start = i
    }
    chars++
    i += width
  }
  if (chars >= MIN_RUN) runs.push(decoder.decode(bytes.subarray(start, i)))
  return runs
}

// A run that holds none of these holds no wait line, so it is never split: most of the binary is code.
const SHAPE_WORDS = /needs (?:your|an answer)|for review|to acknowledge|requires confirmation|Claude (?:wants to|proposed) |Waiting for |choose: |confirm: /

// Where a glued string starts: a capital right after a lowercase letter, a digit or a closing mark, unless it goes on a
// word (`capitalInWord`); a `/` or `(` between a letter and a lowercase one (`plan/ship`, `now(file`); the words
// Claude Code opens a wait's line with; a flag's name.
const STRING_START =
  /(?<=[a-z0-9.?!:)\]}"'’”])[A-Z]|(?<=[A-Za-z])[/(](?=[a-z])|(?:choose|confirm|answer): |(?:bot_protected_)?tengu_/g

// A fixed tail ends the line. Only the run's end or a glued neighbour (a letter, a digit, `/` or `:`) may follow it: a
// space or punctuation means the tail is inside prose.
const FIXED_TAIL =
  /needs (?:your (?:input|answer|approval|review)|an answer before it can start)|is ready for review|for review|to acknowledge|requires confirmation/g
const GLUED_AFTER = /[A-Za-z0-9/:]/

// An open line runs from its head to the next string start.
const OPEN_HEAD = /Claude wants to |Claude proposed |Waiting for [^ ]+ to approve |choose: |confirm: /g
// `Waiting for … to approve …` is a template whose value follows its last word: it ends at that gap.
const WAITING_GAP = / (?:to|for)(?= [A-Z])/

// The characters of an identifier, so a word is whole only where none touches it.
const IDENTIFIER_CHAR = /[A-Za-z0-9_:-]/

/**
 * Whether the capital at `i` goes on the word before it rather than starting a glued string: after a lone `i` or `e`
 * that begins a word (`iTerm2`), after at most four lowercase letters since a capital (`GitHub`, `PowerShell`), or after
 * at most three since the word's start when a second capital follows (`macOS`). A split there cut 2.1.351's
 * `… such as a GitHub event, …` (80097371) to a line (#5640). `toAuto`, two strings glued, still splits.
 */
function capitalInWord(run: string, i: number): boolean {
  let from = i
  while (from > 0 && run[from - 1] >= 'a' && run[from - 1] <= 'z') from--
  const lower = i - from
  if (lower === 0) return false
  const before = from > 0 ? run[from - 1] : ' '
  if (before >= 'A' && before <= 'Z') return lower <= 4
  if (/[A-Za-z0-9]/.test(before)) return false
  if (lower === 1 && (run[from] === 'i' || run[from] === 'e')) return true
  const after = run[i + 1] ?? ''
  return lower <= 3 && after >= 'A' && after <= 'Z'
}

function stringStarts(run: string): number[] {
  const starts = [0]
  for (const match of run.matchAll(STRING_START)) {
    if (match.index === 0) continue
    if (match[0].length === 1 && match[0] >= 'A' && match[0] <= 'Z' && capitalInWord(run, match.index)) continue
    starts.push(match.index)
  }
  return starts
}

/** Whether `word` stands whole in any run, with no identifier character on either side. */
function wholeWordIn(runs: readonly string[], word: string): boolean {
  for (const run of runs) {
    for (let i = run.indexOf(word); i >= 0; i = run.indexOf(word, i + 1)) {
      const before = i > 0 ? run[i - 1] : ' '
      const after = i + word.length < run.length ? run[i + word.length] : ' '
      if (!IDENTIFIER_CHAR.test(before) && !IDENTIFIER_CHAR.test(after)) return true
    }
  }
  return false
}

// `lead`: the characters from the start of the string a head stands in to the head, which count toward its 80.
type Found = { at: number; text: string; lead?: number; glued?: { head: string; word: string } }

function linesOfRun(run: string): Found[] {
  const starts = stringStarts(run)
  const found: Found[] = []
  for (const match of run.matchAll(FIXED_TAIL)) {
    const end = match.index + match[0].length
    if (end < run.length && !GLUED_AFTER.test(run[end])) continue
    const start = starts.findLast((at) => at <= match.index)!
    if (end - start <= MAX_LINE) found.push({ at: start, text: run.slice(start, end) })
  }
  const startSet = new Set(starts)
  for (const match of run.matchAll(OPEN_HEAD)) {
    const at = match.index
    if (!startSet.has(at) && run[at - 1] !== ' ') continue
    // A head inside a sentence is measured from the sentence's start, so prose that only holds a head is no line
    // (2.1.351, 89041578: `… Compare the file with what Claude proposed yourself, or discard it.`). #5640.
    const lead = at - starts.findLast((start) => start <= at)!
    let end = starts.find((start) => start > at) ?? run.length
    if (match[0].startsWith('Waiting for ')) {
      const from = at + match[0].length
      const gap = WAITING_GAP.exec(run.slice(from, end))
      if (gap) end = from + gap.index + gap[0].length
    }
    const text = run.slice(at, end).trimEnd()
    if (text.length <= match[0].length) continue
    const space = text.lastIndexOf(' ')
    const word = text.slice(space + 1)
    // A key glued on the last word (`modepeer_inbound_approval`): the word is cut where the runs show it ends.
    if (/[_:-]/.test(word)) found.push({ at, text, lead, glued: { head: text.slice(0, space + 1), word } })
    else if (lead + text.length <= MAX_LINE) found.push({ at, text })
  }
  return found.sort((a, b) => a.at - b.at)
}

/**
 * The wait lines in the binary's printable runs, each once, in first-seen order. A line whose last word carries a glued
 * identifier keeps the longest prefix of that word the runs hold whole elsewhere, and is dropped when none is.
 */
export function claudeWaitLines(runs: readonly string[]): string[] {
  const whole = new Map<string, boolean>()
  const isWhole = (word: string) => {
    if (!whole.has(word)) whole.set(word, wholeWordIn(runs, word))
    return whole.get(word)!
  }
  const lines = new Set<string>()
  for (const run of runs) {
    if (!SHAPE_WORDS.test(run)) continue
    for (const { text, lead = 0, glued } of linesOfRun(run)) {
      if (!glued) {
        lines.add(text)
        continue
      }
      const letters = /^[^_:-]*/.exec(glued.word)![0]
      for (let length = letters.length; length > 0; length--) {
        if (!isWhole(letters.slice(0, length))) continue
        const cut = glued.head + letters.slice(0, length)
        if (lead + cut.length <= MAX_LINE) lines.add(cut)
        break
      }
    }
  }
  return [...lines]
}

/**
 * One source per wait line of Claude Code's binary at `version`, its id the line's hash. It carries no version: the
 * check reads a source's version from the snapshots, as for Codex.
 */
export function claudeBinarySources(bytes: Uint8Array, version: string): Source[] {
  return claudeWaitLines(printableRuns(bytes)).map((text) => ({
    id: `need:${createHash('sha256').update(text).digest('hex').slice(0, 8)}`,
    where: `claude-code-linux-x64@${version} binary`,
    text,
  }))
}
