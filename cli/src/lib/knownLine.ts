import { codeOrLength, errorKind } from './log.js'

/** One area's fixed lines, by kind: the one place its words are written. A line may name `{status}` once. */
export type KnownLines<K extends string> = Readonly<Record<K, string>>

/** [lines][kind], its `{status}` filled with [status] when that is an integer, else with `?`: a number is all a line
 *  takes in, so no caller can put another program's words into it (#5366). */
export function lineOf<K extends string>(lines: KnownLines<K>, kind: K, status?: number): string {
  return lines[kind].replace('{status}', Number.isInteger(status) ? String(status) : '?')
}

/**
 * A line this daemon's own code wrote: an area's words, a status number at most, never text another program sent.
 * Outside text (a backend's, a relay's, a provider's or an engine's message) is data, not a message: it reached the
 * dial, the Pro, the Desktop and the CLI as it came (#5352, #5366). So the only error whose words a catch-all shows is
 * this one. The core never imports it (src/architecture.coreFiles.txt does not list it); an area's subclass sets its
 * own name.
 */
export class KnownLine<K extends string = string> extends Error {
  constructor(lines: KnownLines<K>, readonly kind: K, status?: number) {
    super(lineOf(lines, kind, status))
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
