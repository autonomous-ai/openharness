// Which Claude Code and Codex processes the dialog look may read: those no listed agent holds, so a listed agent,
// working or idle, costs no read at all (docs/plans/2026-12-17-startup-dialogs-outside-pane-design.md, "Who is read").
// Pure: it reads nothing but the rows the open scan already listed, and keeps nothing of a process but its pid and
// start.
import { adoption } from '../../engines/codex/adoption.js'
import { servesOthers } from '../../engines/kit/adoption.js'
import { type AgentCommandOwnershipSnapshot, agentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { engineProcessMatch } from '../../lib/processTable.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { parentChain } from './scannedApp.js'

export interface DialogCandidate {
  pid: number
  /** Its start: with the pid, the process itself, so a reused pid is another one. */
  generation: string
  engine: 'claude' | 'codex'
  /** It and every engine process below it: one terminal's, any of which a listed agent may hold. */
  group: readonly number[]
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
 * The outermost engine process of each terminal that no listed agent holds. Codex from npm is a `node` launcher with
 * its native binary below it, and an engine a turn starts runs below the one that started it: one candidate each, with
 * the engine processes below it as its group, so a listed one among them keeps the whole terminal unread. An engine
 * under a listed process (Codex's daemon running a listed TUI's turn) is that agent's, and no candidate either.
 */
export function dialogCandidates(rows: readonly RunningProcess[], listed: ReadonlySet<number>,
  ownership = agentCommandOwnershipSnapshot()): DialogCandidate[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const engines = new Map<number, DialogCandidate['engine']>()
  for (const row of rows) {
    const engine = row.generation !== undefined ? engineOf(row, ownership) : null
    if (engine) engines.set(row.pid, engine)
  }
  const groups = new Map<number, number[]>()
  const outer: RunningProcess[] = []
  for (const row of rows) {
    if (!engines.has(row.pid)) continue
    const top = parentChain(row.pid, byPid).findLast((parent) => engines.has(parent.pid))!
    if (top.pid === row.pid) outer.push(row)
    if (!groups.has(top.pid)) groups.set(top.pid, [])
    groups.get(top.pid)!.push(row.pid)
  }
  return outer.flatMap((row): DialogCandidate[] => {
    const group = groups.get(row.pid)!
    const held = group.some((pid) => listed.has(pid))
      || parentChain(row.pid, byPid).some((parent) => listed.has(parent.pid))
    if (held) return []
    return [{ pid: row.pid, generation: row.generation!, engine: engines.get(row.pid)!, group }]
  })
}
