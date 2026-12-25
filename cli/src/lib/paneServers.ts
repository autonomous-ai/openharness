/**
 * The tmux server each agent's pane is on, `<pid>:<start>`. A tmux server that ends takes its panes with it, and the
 * next one numbers its own from %0 again: a pane's number alone can name another agent's pane. So a terminal window
 * opens on the server its agent's pane was made on, or was last seen on with that agent, and on no other
 * (tmuxStream.ts `open`).
 *
 * In memory: the opening pass of discovery sees every kept pane again before any request is taken.
 */
import type { TerminalRuntimeRef } from './terminalTypes.js'
import { terminalPlacementKey } from './terminalRuntime.js'

/** What tmux is asked for its server: its pid, given out again once it ended, and its start. */
export const TMUX_SERVER_FORMAT = '#{pid}:#{start_time}'

/** The server in tmux's answer to [TMUX_SERVER_FORMAT]; its pid alone from a tmux that has no `start_time` (before 2.2). */
export const tmuxServerIn = (said: string): string | undefined => /^([1-9]\d*(?::\d+)?):?$/.exec(said.trim())?.[1]

/** [proved]: the daemon made the pane for the agent, or its own process was seen running there; else its row alone named the
 *  number. [taken]: its row has named the pane, so one it no longer names it has left. */
interface Known { server: string; proved: boolean; taken: boolean }
const servers = new Map<string, Known>()
const keyOf = (agentId: string, runtime: TerminalRuntimeRef): string => `${agentId}\u0000${terminalPlacementKey(runtime)}`

/** Records [known] for the agent, unless another agent has that pane on that server and does not give it up ([from]). */
function give(agentId: string, runtime: TerminalRuntimeRef, known: Known, from: (other: Known) => boolean): void {
  const key = keyOf(agentId, runtime), pane = key.slice(agentId.length)
  const others = [...servers].filter(([other, had]) => had.server === known.server && other.endsWith(pane))
  if (!others.every(([, had]) => from(had))) return
  for (const [other] of others) servers.delete(other)
  servers.set(key, known)
  for (const [other] of others) paneServers.onMoved?.(other.slice(0, -pane.length), runtime)
}

/** A pane on one server is one agent's. */
export const paneServers = {
  /** Told of the agent whose [runtime] turned out to be another's: its open windows there must end (core/main.ts). */
  onMoved: null as ((agentId: string, runtime: TerminalRuntimeRef) => void) | null,
  of: (agentId: string, runtime: TerminalRuntimeRef): string | undefined => servers.get(keyOf(agentId, runtime))?.server,
  /** The daemon made [runtime] for the agent, on [server]: whoever else a pass gave it to meanwhile had its number alone. */
  made(agentId: string, runtime: TerminalRuntimeRef, server: string | undefined): void {
    servers.delete(keyOf(agentId, runtime))
    if (server) give(agentId, runtime, { server, proved: true, taken: false }, () => true)
  },
  /** A pass saw the agent's [runtime] on [server], [proved] by its own process there. Another server's pane of that number
   *  never replaces the one known. */
  seen(agentId: string, runtime: TerminalRuntimeRef, server: string, proved: boolean): void {
    const known = servers.get(keyOf(agentId, runtime))
    if (!known) give(agentId, runtime, { server, proved, taken: true }, (other) => proved && !other.proved)
    else if (known.server === server) known.proved ||= proved
  },
  /** Forgets the panes that are no row's any more. One made for a row that has yet to take it stays its maker's: restore
   *  makes a pane before the row names it, and may not get to give it. */
  keep(rows: ReadonlyArray<{ agentId: string; runtimes: readonly TerminalRuntimeRef[] }>): void {
    const named = new Map(rows.map((row) => [row.agentId, row.runtimes.map((runtime) => keyOf(row.agentId, runtime))]))
    for (const [key, known] of servers) {
      const keys = named.get(key.slice(0, key.indexOf('\u0000')))
      if (keys?.includes(key)) known.taken = true
      else if (!keys || known.taken) servers.delete(key)
    }
  },
}
