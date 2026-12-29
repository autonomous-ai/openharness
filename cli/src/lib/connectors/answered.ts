/**
 * One log line for each error answer the connectors' servers give (#5437): the page, the bridge and the sign-in
 * callback. It names the server, the status and the reason: a fixed tag, or a thrown error's kind (reasonOf), never
 * its words, an address, a path, a connection's name or a token. Each server keeps its own: one line per status and
 * reason a minute, so an agent retrying a refused call cannot flood the log, and the next line after the minute says
 * how many it stood for.
 */
import { shownLine } from '../knownLine.js'

const QUIET_MS = 60_000
/** The reasons remembered: fixed tags and error kinds, a short list, still bounded. */
export const MAX_REASONS = 64

export type Answered = (status: number, reason: string) => void

// console.warn is read at each line, not when the log is made: a spec watches it after the server starts.
// The clock is the monotonic one: a wall clock set back would hold a reason silent until it caught up.
export function answerLog(where: 'page' | 'bridge' | 'callback', log: (line: string) => void = line => console.warn(line),
  now: () => number = () => performance.now()): Answered {
  const last = new Map<string, { at: number; held: number }>()
  return (status, reason) => {
    const key = `${status} ${reason}`
    const seen = last.get(key)
    const at = now()
    if (seen && at - seen.at < QUIET_MS) { seen.held++; return }
    // A Map keeps the order of first insertion: deleted and set again, a reason moves to the end, so the one let go
    // when the list is full is the one logged longest ago.
    last.delete(key)
    if (last.size >= MAX_REASONS) last.delete(last.keys().next().value!)
    last.set(key, { at, held: 0 })
    log(`[connections] ${where} answered ${status}: ${reason}${seen?.held ? ` (+${seen.held} since)` : ''}`)
  }
}

/** A thrown error's reason: a known line's kind, else its type and code (errorKind). */
export function reasonOf(error: unknown): string {
  return shownLine(error, '').kind
}
