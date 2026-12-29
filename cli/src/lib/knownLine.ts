import { shownText } from './cleanText.js'
import { codeOrLength, errorKind } from './log.js'

/** One area's fixed lines, by kind: the one place its words are written. A line may name any slot of `Fill`, any
 *  number of times. */
export type KnownLines<K extends string> = Readonly<Record<K, string>>

declare const SHOWN: unique symbol
/** Text a line may show: made only by `shownPart`, so a slot never takes a string no one cleaned and capped (#5378). */
export type Shown = string & { readonly [SHOWN]: true }

/** The most a `{name}` shows: `NAME_MAX` (messages/model.ts), the most a harness's name is wherever it is read, so a
 *  real name is never cut and a longer one is someone's text. */
export const SHOWN_NAME_MAX = 200
/** The most a `{path}`, `{folder}` or `{names}` shows: macOS's PATH_MAX, so a longer one is cut where its start still
 *  names it. */
export const SHOWN_LONG_MAX = 1024

/** [value] as a line may show it: a string without what could redraw a terminal or pass one name for another
 *  (`shownText`), and past [max] characters its first `max - 1` and `…`. Counted by code point, so a cut never leaves
 *  half an emoji. Anything but a string is empty. The one maker of `Shown` (#5378). */
export function shownPart(value: unknown, max: number = SHOWN_NAME_MAX): Shown {
  const text = typeof value === 'string' ? shownText(value) : ''
  const chars = [...text]
  return (chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text) as Shown
}

/** What a line is filled with: numbers, and text only as `Shown`, so no caller can put another program's words or an
 *  uncleaned name into it (#5366, #5378). */
export type Fill = {
  status?: number
  count?: number
  wait?: number
  name?: Shown
  names?: Shown
  path?: Shown
  folder?: Shown
}

/** A number a slot shows: a whole one from 0 up to the largest a double holds exactly. A negative, a fraction or a
 *  number past that is no count, status or wait a line can mean (#5378). */
const isSlotNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

/** The parts another process of ours sent, made again here: a number slot kept only when it is `isSlotNumber`, a name by
 *  `shownPart` at the name's cap, the longer ones at `SHOWN_LONG_MAX`, anything else dropped. Its parts went through
 *  JSON, so nothing about them is taken on trust (#5378). */
export function fillOf(value: unknown): Fill {
  const fill: Fill = {}
  if (typeof value !== 'object' || value === null) return fill
  const said = value as Record<string, unknown>
  for (const slot of ['status', 'count', 'wait'] as const) { const n = said[slot]; if (isSlotNumber(n)) fill[slot] = n }
  if (typeof said.name === 'string') fill.name = shownPart(said.name, SHOWN_NAME_MAX)
  for (const slot of ['names', 'path', 'folder'] as const) if (typeof said[slot] === 'string') fill[slot] = shownPart(said[slot], SHOWN_LONG_MAX)
  return fill
}

const SLOT = /\{(status|count|wait|name|names|path|folder)\}/g

/** [lines][kind], each slot filled from its own field of [fill]: a number when it is `isSlotNumber`, a string when it
 *  is one, else `?`. A string is cleaned again here (`shownText`): the type keeps a caller to `Shown`, already capped,
 *  but a value typed `any` passes the type uncapped, and is cleaned here, not capped, so no control or bidi character
 *  reaches a line through it. One replace, so a part's own text is never read as a slot (#5366, #5378). */
export function lineOf<K extends string>(lines: KnownLines<K>, kind: K, fill: Fill = {}): string {
  return lines[kind].replace(SLOT, (_, slot: keyof Fill) => {
    const value: unknown = fill[slot]
    if (slot === 'status' || slot === 'count' || slot === 'wait') return isSlotNumber(value) ? String(value) : '?'
    return typeof value === 'string' ? shownText(value) : '?'
  })
}

/**
 * A line this daemon's own code wrote: an area's words, filled with numbers and `Shown` parts at most, never text
 * another program sent.
 * Outside text (a backend's, a relay's, a provider's or an engine's message) is data, not a message: it reached the
 * dial, the Pro, the Desktop and the CLI as it came (#5352, #5366). So the only error whose words a catch-all shows is
 * this one. The core never imports it (src/architecture.coreFiles.txt does not list it); an area's subclass sets its
 * own name.
 */
export class KnownLine<K extends string = string> extends Error {
  constructor(lines: KnownLines<K>, readonly kind: K, fill: Fill = {}) {
    super(lineOf(lines, kind, fill))
    // The table's line is the message for good: an assignment, an Object.assign or a subclass's `message` field after
    // super would put other words under a known line, past the known-line check, which reads only the table (#5378).
    Object.defineProperty(this, 'message', { value: this.message, writable: false, configurable: false, enumerable: false })
    this.name = 'KnownLine'
  }
}

/** What a catch-all shows for [error], and the kind its log line names: a KnownLine's own line and kind, else
 *  [fallback] and errorKind(error). Never the error's message, which may hold another program's words. Told by
 *  instanceof, never by a name or a field: any error can say it is a KnownLine (#5352, #5366). */
export function shownLine(error: unknown, fallback: string): { line: string; kind: string } {
  if (error instanceof KnownLine) return { line: error.message, kind: error.kind }
  return { line: fallback, kind: errorKind(error) }
}

/** [value] when [codes] holds it, else [other]: only a code this daemon lists passes, for a code that is shown or sent
 *  on, such as a relay's close reason (#5366). */
export function knownCode(codes: ReadonlySet<string>, value: unknown, other: string): string {
  return typeof value === 'string' && codes.has(value) ? value : other
}

/** [value] when it is a code by the log's own rule (`codeOrLength(value) === value`), else [other]: a code another
 *  program sent passes only when it cannot be words (#5366). */
export function codeOf(value: unknown, other: string): string {
  return typeof value === 'string' && codeOrLength(value) === value ? value : other
}
