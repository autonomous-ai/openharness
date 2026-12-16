import { win32 } from 'node:path'
import type { AgentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { argvTokens, commandOf, engineProcessMatch } from '../../lib/processTable.js'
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

/** The shells a person types an engine into, each with its options that take a value: that value is no script. An
 *  option this does not know reads its value as a script, which gives no place. A map, not an object: a process may be
 *  named `constructor`. */
const SHELL_VALUES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['sh', new Set(['-o', '+o'])], ['dash', new Set(['-o', '+o'])], ['ksh', new Set(['-o', '+o'])], ['mksh', new Set(['-o', '+o'])],
  ['zsh', new Set(['-o', '+o'])], ['bash', new Set(['-o', '+o', '-O', '+O', '--init-file', '--rcfile'])], ['csh', new Set()],
  ['tcsh', new Set()], ['fish', new Set(['-C', '--init-command'])], ['nu', new Set(['-e', '--execute', '--config', '--env-config'])],
])
/** PowerShell's parameters that run a command or a script, by any prefix of their names, as PowerShell takes them. */
const PWSH_RUNS = ['command', 'file', 'encodedcommand', 'commandwithargs', 'ec', 'cwa']
const PWSH_VALUES = new Set(['executionpolicy', 'ep', 'ex', 'exec', 'workingdirectory', 'wd', 'windowstyle', 'w',
  'configurationname', 'settingsfile'])

/** A command line's words after its program, which Windows may name unquoted with a space in it (`C:\Program Files\…`)
 *  and its table by its image alone (`pwsh.exe`): the line is read past the first word that ends in that file name. */
function wordsAfterProgram(row: PlaceRow): string[] {
  const line = row.args.trim(), name = win32.basename(commandOf(row)).toLowerCase(), lower = line.toLowerCase()
  let end = -1
  // An empty name would be found at every index, the line's end again and again.
  for (let at = name ? lower.indexOf(name) : -1; at >= 0 && end < 0; at = lower.indexOf(name, at + 1)) {
    const after = at + name.length
    if ((at === 0 || /[\\/-]/.test(line[at - 1]!)) && (after === line.length || /\s/.test(line[after]!))) end = after
  }
  const rest = line.startsWith('"') ? line.slice(line.indexOf('"', 1) + 1)
    : end >= 0 ? line.slice(end) : line.replace(/^\S+/, '')
  return argvTokens(rest)
}

/**
 * Whether [row] is a shell at its prompt, which outlives an engine it ran: a shell SHELL_VALUES knows with no script or
 * command to run (`-c`, an operand), or one told to stay (`-i`); PowerShell with none, or `-NoExit`; a `cmd` with no
 * `/c` (`/k` stays). A shell that runs a script exits with it, and anything else (a terminal, the tmux server, an
 * editor's or an app's own process, init) outlives a pane closed under it or was never a person's (#5545).
 */
function interactiveShell(row: PlaceRow): boolean {
  const name = windowsName(commandOf(row)).replace(/^-/, '')
  const words = wordsAfterProgram(row)
  if (name === 'cmd') return !/^\/[cr]/i.test(words.find((word) => /^\/[ckr]/i.test(word)) ?? '')
  if (name === 'pwsh' || name === 'powershell') {
    let stays = false
    for (let i = 0; i < words.length; i++) {
      // A parameter is a name alone: a path is a script, `/home/u/run.ps1` too.
      const parameter = /^(?:--?|\/)([a-z]+)$/i.exec(words[i]!)?.[1]?.toLowerCase()
      // A script or a command takes the rest of the line: past it, nothing is PowerShell's.
      if (!parameter || PWSH_RUNS.some((runs) => runs.startsWith(parameter))) return stays
      if (parameter.length >= 3 && 'noexit'.startsWith(parameter)) stays = true
      else if (PWSH_VALUES.has(parameter)) i++
    }
    return true
  }
  const values = SHELL_VALUES.get(name)
  if (!values) return false
  let stays = false, runs = false
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (values.has(word)) i++
    else if (word === '--interactive') stays = true
    else if (/^--commands?(?:=|$)/.test(word)) runs = true
    else if (/^-[A-Za-z]+$/.test(word)) {
      stays ||= word.includes('i')
      runs ||= word.includes('c')
    } else if (!/^[-+]/.test(word)) {
      // The first operand is a script, or the command `-c` runs, and ends the options.
      runs = true
      break
    }
  }
  return stays || !runs
}

/**
 * The place an outside engine ran in: of [pid]'s parents (parentChain), the first that is no launcher of [engine] when it
 * is an interactive shell (interactiveShell); none for any other, or when the walk ends first (launchd and init end it).
 * Not the direct parent: a killed native Codex's npm launcher (`node …/bin/codex`, on Windows also its `cmd /c
 * codex.cmd`) exits with it, so only the shell above tells whether the place outlived the engine (#5545). No place
 * fails toward silence: a stop is told only where a person's shell outlived its engine. [ownership] is the engines on
 * PATH (agentCommandOwnershipSnapshot), which a caller reads once for all its walks: each read is a walk of PATH.
 */
export function enginePlace(
  pid: number, table: ReadonlyMap<number, PlaceRow>, engine: Engine, ownership: AgentCommandOwnershipSnapshot,
): Place | undefined {
  const place = parentChain(pid, table).slice(1).find((row) => !launches(row, engine, ownership))
  if (!place || !interactiveShell(place)) return undefined
  return place.generation === undefined ? { pid: place.pid } : { pid: place.pid, generation: place.generation }
}

/** Whether one of [pid]'s parents is [place]'s process with the generation it had: [place] itself is not under it. */
export function underPlace(pid: number, table: ReadonlyMap<number, PlaceRow>, place: Place): boolean {
  return parentChain(pid, table).slice(1).some((row) => row.pid === place.pid && row.generation === place.generation)
}
