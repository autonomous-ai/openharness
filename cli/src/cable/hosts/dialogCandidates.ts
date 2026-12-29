// Which Claude Code and Codex processes the dialog look may read: those no listed agent holds, so a listed agent,
// working or idle, costs no read at all (docs/plans/2026-12-17-startup-dialogs-outside-pane-design.md, "Who is read").
// Pure: it reads nothing but the rows the open scan already listed, and keeps nothing of a process but its pid and
// start.
import { adoption } from '../../engines/codex/adoption.js'
import { servesOthers } from '../../engines/kit/adoption.js'
import { type AgentCommandOwnershipSnapshot, agentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { engineProcessMatch } from '../../lib/processTable.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { parentChain, type ProcessName } from './scannedApp.js'

export interface DialogCandidate {
  pid: number
  /** Its start: with the pid, the process itself, so a reused pid is another one. */
  generation: string
  engine: 'claude' | 'codex'
}

const codexServers = 'open' in adoption.owners ? adoption.owners.open.servers : null

/** The engine a row runs, by its identity (`engineProcessMatch`), never by a name in its arguments; none when both
 *  match alike. A Codex server serves other clients, never a person's terminal: no dialog of its own to read. */
function engineOf(row: RunningProcess, ownership: AgentCommandOwnershipSnapshot): DialogCandidate['engine'] | null {
  const claude = engineProcessMatch(row, 'claude', ownership).score
  const codex = engineProcessMatch(row, 'codex', ownership).score
  if (claude > codex) return 'claude'
  return codex > claude && !(codexServers && servesOthers(row, codexServers)) ? 'codex' : null
}

/**
 * Whether a listed agent holds a process, over one read of the process table: a listed process is it, one of its parents,
 * or below it, whatever its program. Codex from npm runs its native child below its `node` launcher, an engine a turn
 * starts runs below the one that started it, Codex 0.167+'s daemon runs below the first TUI until that TUI exits, and a
 * hook may name a shell. A listed process the table does not hold holds nothing yet: the next table may.
 */
export function listedHold(
  table: ReadonlyMap<number, Pick<ProcessName, 'pid' | 'ppid'>>, listed: ReadonlySet<number>,
): (pid: number) => boolean {
  // Each listed process and its parents: each has a listed one at or below it.
  const holding = new Set<number>()
  for (const pid of listed) for (const parent of parentChain(pid, table)) holding.add(parent.pid)
  return (pid) => holding.has(pid) || parentChain(pid, table).some((parent) => listed.has(parent.pid))
}

/**
 * The outermost engine process of each terminal that no listed agent holds (listedHold). Codex from npm is a `node`
 * launcher with its native binary below it, and an engine a turn starts runs below the one that started it: one
 * candidate each, the outermost, so a listed one among them keeps the whole terminal unread. An engine under a listed
 * process (Codex's daemon running a listed TUI's turn) is that agent's, and no candidate either.
 */
export function dialogCandidates(rows: readonly RunningProcess[], listed: ReadonlySet<number>,
  ownership = agentCommandOwnershipSnapshot()): DialogCandidate[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const engines = new Map<number, DialogCandidate['engine']>()
  for (const row of rows) {
    const engine = row.generation !== undefined ? engineOf(row, ownership) : null
    if (engine) engines.set(row.pid, engine)
  }
  const held = listedHold(byPid, listed)
  return rows.flatMap((row): DialogCandidate[] => {
    const engine = engines.get(row.pid)
    if (!engine || held(row.pid) || parentChain(row.pid, byPid).slice(1).some((parent) => engines.has(parent.pid))) return []
    return [{ pid: row.pid, generation: row.generation!, engine }]
  })
}
