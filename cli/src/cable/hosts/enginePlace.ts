import { agentCommandOwnershipSnapshot, type AgentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { engineProcessMatch } from '../../lib/processTable.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { parentChain, windowsName } from './scannedApp.js'

export type PlaceRow = Pick<RunningProcess, 'pid' | 'ppid' | 'executable' | 'args' | 'generation'> & { commandPath?: string; startMarker?: string }

/** The process an outside engine ran in (its shell, most often), with the generation it had: a pid alone may be reused. */
export interface Place { pid: number; generation?: string }

type Engine = 'claude' | 'codex'

/** What a `cmd /c` runs: the rest of its line after `/c` (any case; `/d /s` may come first). */
const CMD_RUNS = /(?:^|\s)\/c\s+(.+)$/i
/** The program at the line's start, up to its extension: a folder may hold a space (`C:\Program Files\nodejs`). */
const CMD_PROGRAM = /^.*?\.(?:cmd|bat|exe|com)(?=\s|$)/i

/** Whether [row] is a `cmd.exe /c` running the engine's npm shim (`codex.cmd`), which exits with the engine. */
function cmdLaunches(row: PlaceRow, engine: Engine, ownership: AgentCommandOwnershipSnapshot): boolean {
  if (windowsName(row.executable) !== 'cmd') return false
  // Quotes and carets are cmd's quoting and escapes (`/s /c ""…\codex.cmd" resume …"`): the words are what is left.
  const line = CMD_RUNS.exec(row.args)?.[1]!.replace(/["^]/g, '').trim()
  if (!line) return false
  const program = CMD_PROGRAM.exec(line)?.[0] ?? line.split(/\s/)[0]!
  // Engine matching strips `.exe` and `.com` alone (programName): a batch file's name is read without its extension here.
  return engineProcessMatch({ executable: program.replace(/\.(?:cmd|bat)$/i, ''), args: line }, engine, ownership).score > 0
}

const launches = (row: PlaceRow, engine: Engine, ownership: AgentCommandOwnershipSnapshot): boolean =>
  engineProcessMatch(row, engine, ownership).score > 0 || cmdLaunches(row, engine, ownership)

/**
 * The place an outside engine ran in: of [pid]'s parents (parentChain), the first that is no launcher of [engine], none
 * when the walk ends first (launchd and init end it, so a daemon they hold has none). Not the direct parent: a killed
 * native Codex's npm launcher (`node …/bin/codex`, on Windows also its `cmd /c codex.cmd`) exits with it, so only the
 * shell above tells whether the place outlived the engine (#5545). An interactive shell is a place, one that ran the
 * engine with `-c` included, as is a `cmd` with no `/c`.
 */
export function enginePlace(pid: number, table: ReadonlyMap<number, PlaceRow>, engine: Engine): Place | undefined {
  const ownership = agentCommandOwnershipSnapshot()
  const place = parentChain(pid, table).slice(1).find((row) => !launches(row, engine, ownership))
  if (!place) return undefined
  return place.generation === undefined ? { pid: place.pid } : { pid: place.pid, generation: place.generation }
}

/** Whether one of [pid]'s parents is [place]'s process with the generation it had: [place] itself is not under it. */
export function underPlace(pid: number, table: ReadonlyMap<number, PlaceRow>, place: Place): boolean {
  return parentChain(pid, table).slice(1).some((row) => row.pid === place.pid && row.generation === place.generation)
}
