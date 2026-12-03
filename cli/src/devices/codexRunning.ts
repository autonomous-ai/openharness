/**
 * Whether a Codex that may run a session runs on this computer, so a Codex home's plugin folder is not swapped under it
 * (docs/plans/2026-12-03-codex-plugin-trust-design.md). Every Codex counts, on every home: which home a process serves
 * is in its environment, and Harness reads no process's environment (cli/AGENTS.md, Protect the core 4); an app server's
 * clients are not in the table either. Only Harness's own commands, and what runs under them, are left out.
 */
import { agentCommandOwnershipSnapshot } from '../lib/engineBin.js'
import { argvTokens, commandOf, engineProcessMatch, programName } from '../lib/processTable.js'
import type { RunningProcess } from '../lib/sessionSearch/externals/types.js'

/** Whether [rows] hold a Codex process that may run a session, leaving out [own] and every process under them (by ppid). */
export function anyCodex(rows: readonly RunningProcess[], own: readonly number[]): boolean {
  const left = new Set(own)
  // A child may be listed before its parent, so the walk repeats until it finds no new one.
  for (let grew = left.size > 0; grew;) {
    grew = false
    for (const row of rows) {
      if (!left.has(row.pid) && left.has(row.ppid)) { left.add(row.pid); grew = true }
    }
  }
  const ownership = agentCommandOwnershipSnapshot()
  return rows.some((row) => !left.has(row.pid) && (engineProcessMatch(row, 'codex', ownership).score > 0 || codexAcp(row)))
}

/** codex-acp is not one of the engines' commands, yet it runs Codex's sessions in its own process. */
function codexAcp(row: RunningProcess): boolean {
  return programName(commandOf(row)) === 'codex-acp' || programName(argvTokens(row.args)[0] ?? '') === 'codex-acp'
}

/** anyCodex over the machine's table. True when the table is empty or rejects: it always holds its reader. [own]
 *  rejecting leaves nothing out. */
export async function codexMayRun(deps: {
  processes(): Promise<readonly RunningProcess[]>
  own(): Promise<readonly number[]>
}): Promise<boolean> {
  const [rows, own] = await Promise.all([deps.processes().catch(() => []), deps.own().catch(() => [])])
  return !rows.length || anyCodex(rows, own)
}
