/**
 * An agent nested in a multiplexer (the person's tmux, herdr or Zellij) runs on that multiplexer's pty, which is no
 * tab: the person sees it in the app that holds the multiplexer's client. Each multiplexer has its own lookup, and
 * none knows another; the caller (`devices.ts`: herdr's, then tmux's, then Zellij's) picks the order, so herdr inside
 * the person's tmux keeps tmux's answer whenever herdr's finds no app.
 */
import type { Pane } from './adapter.js'
import type { ProcessName } from './scannedApp.js'
import type { Nest } from './types.js'

/** A tap's or a rest's ask: it reads where the client is now, not a held answer, so the person's tab switch since
 *  the agent's last hook counts (eval I13, PM 2026-11-24). A hook's own ask passes none. */
export interface Fresh { fresh?: true }

/** How long an answer still counts as fresh: a burst of taps and rests runs one lookup an agent. */
export const FRESH_WITHIN_MS = 1_000

/**
 * Where the person sees an agent nested in a multiplexer whose own pty is no tab: `undefined` at once when the agent
 * is not nested in it, else a promise that never rejects, `{}` when no app was found. The client's process comes with
 * its app when known: the agent's own is under the multiplexer's server, which owns no window (observed.ts windowOf).
 * `nest`: this lookup's multiplexer made the caller's terminal, whether or not a client was found, so the agent is on
 * that multiplexer's page even with no app known. [made] is told that multiplexer as soon as the maker's read confirms
 * it, before the client's steps (lsof, ps, the app walk, up to 10 s each) end: the agent is on its page meanwhile (Mac
 * eval IH4, 2026-11-24). An ask that shares a held answer is told too. Never told before the lookup returns: askOuter
 * keeps its ask only once it has asked, and drops a word for any other.
 * `unread`: the maker's read could not be done (tmux not answering, the process table or a tty not read), so the answer
 * cannot say the multiplexer made no terminal of the caller's: an agent it confirmed before stays on its page (observed.ts
 * landOuter; backlog 2026-11-30, pro-app-swipe point 5).
 */
export type OuterLookup = (
  hints: Readonly<Record<string, string>>,
  pid: number,
  made?: (nest: Nest) => void,
  opts?: Fresh,
) => Promise<{ app?: string; tty?: string; pid?: number; nest?: Nest; unread?: true }> | undefined

/** A lookup's answer with its maker's read (`made`: its multiplexer made the caller's terminal), which settles before
 *  the client's steps: held whole (tmux.ts heldAnswers), so each ask that shares the answer is told from it. */
export type MadeAnswer = NonNullable<ReturnType<OuterLookup>> & { made: Promise<boolean> }

/**
 * The first lookup's answer when it names an app; else the second's when that names one, asked only once the first
 * has settled; else the first's, whose client's process alone still tells which process to raise. Its `nest` is the
 * first answer's that has one: the app may come from the other lookup, the pane is still the confirming one's. So the
 * second tells its multiplexer only when the first's answer has none. It is `unread` when it has no `nest` and either
 * lookup was: herdr's no beside a tmux not read is no answer that tmux made no terminal of the caller's.
 */
export function firstOuter(first: OuterLookup, second: OuterLookup): OuterLookup {
  return (hints, pid, made, opts) => {
    const found = first(hints, pid, made, opts)
    if (!found) return second(hints, pid, made, opts)
    return found.then(async (place) => {
      if (place.app) return place
      const next = await second(hints, pid, place.nest ? undefined : made, opts)
      const { unread: _unread, ...answer } = next?.app ? next : place
      const nest = place.nest ?? next?.nest
      if (nest) return { ...answer, nest }
      return place.unread || next?.unread ? { ...answer, unread: true as const } : answer
    })
  }
}

/** A process the open scan found on a terminal a multiplexer made, which no hook has told of: no hint names its pane.
 *  The multiplexer's host as the maker's read names it (scannedApp.ts readMadeBy), the process, its own tty, the
 *  multiplexer's process that made that terminal, and the look's process table, which its lookup walks instead of
 *  reading its own. */
export interface Nested { host: string; pid: number; tty: string; maker: number; rows: readonly ProcessName[] }

/** Where the person sees it, as an OuterLookup answers, and its pane in the multiplexer: a rest and a tap show that
 *  pane, and no words reach it before the agent's first hook. */
export interface NestedPlace { app?: string; tty?: string; pid?: number; pane?: Pane }

/** Where the person sees a process the scan found nested (Nested): `undefined` at once for a host with no lookup by
 *  process, else a promise that never rejects, `{}` when no app was found. A fresh ask reads past every hold. */
export type NestedLookup = (found: Nested, opts?: Fresh) => Promise<NestedPlace> | undefined
