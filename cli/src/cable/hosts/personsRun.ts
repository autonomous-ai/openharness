/**
 * Whether a person is at an agent's process, for the engines that mark a script's run in nothing they write, or not always
 * (conversation.ts `either`). A program with a person at its screen reads each key itself: its input is its terminal, that is raw,
 * and it is in front there. Another at the same terminal may have made it raw, a shell or a pager, so its command line and who started
 * it are looked at as well, in a list of processes that is read already. In doubt it is no person's. Whose terminal it is:
 * personsTerminal.ts.
 */
import { execFile } from 'node:child_process'
import { readlink } from 'node:fs/promises'
import type { ProcessEngine } from '../../engines/types.js'
import { PROCESS_ENGINES } from '../../engines/types.js'
import { psEnv } from '../../lib/childLocale.js'
import { patientExec } from '../../lib/patientExec.js'
import { ambiguousAgentProcess, commandOf, engineProcessMatch } from '../../lib/processTable.js'
import { SERVER_FLAGS as COPILOT_SERVES } from '../../lib/sessionSearch/externals/copilot.js'
import { SERVERS as DEVIN_SERVES, VALUE_FLAGS as DEVIN_VALUES } from '../../lib/sessionSearch/externals/devin.js'
import { SERVERS as HERMES_SERVES, SUBCOMMAND_FLAGS as HERMES_VALUES } from '../../lib/sessionSearch/externals/hermes.js'
import { argvSubcommand, SERVERS as OPENCODE_SERVES, VALUE_FLAGS as OPENCODE_VALUES } from '../../lib/sessionSearch/externals/opencode.js'
import { parseLsof } from '../../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { atScreen, NO_FILE_OWNERS } from './museOpen.js'
import { parentChain } from './scannedApp.js'

type IsScripts = (line: string) => boolean
/** With one of these flags. `ps` quotes nothing, so a word of its prompt may look like one: then it is in doubt. */
const flag = (...flags: string[]): IsScripts => (line) => line.split(/\s+/).slice(1).some((word) => flags.some((one) =>
  // `-fp` is `-f -p`, and `--print=…` is `--print`.
  one.length === 2 ? /^-\w/.test(word) && word.includes(one[1]) : word.split('=')[0] === one))
/** Run as one of these commands. */
const command = (commands: Iterable<string>, valued: ReadonlySet<string> = new Set()): IsScripts => {
  const all = new Set(commands)
  return (line) => all.has(argvSubcommand(line, valued))
}

/** What makes a run a script's or another program's, by each engine's own help. Hermes' `-p` is a profile, and its `chat -q` stays
 *  open for a person. OpenClaw has none that is known. */
const OPENCODE = [command([...OPENCODE_SERVES, 'run'], OPENCODE_VALUES)]
const SCRIPTS: Partial<Record<ProcessEngine, readonly IsScripts[]>> = {
  pi: [flag('-p', '--print', '--mode')],
  cursor: [flag('-p', '--print'), command(['acp'])],
  muse: [(line) => !atScreen({ args: line })],
  copilot: [flag('-p', '--prompt', ...COPILOT_SERVES)],
  devin: [flag('-p', '--print'), command(DEVIN_SERVES, DEVIN_VALUES)],
  opencode: OPENCODE,
  kilo: OPENCODE,
  openclaw: [],
  hermes: [flag('-z', '--oneshot', '-Q', '--quiet', '--format'), command(HERMES_SERVES, HERMES_VALUES)],
  agy: [flag('-p', '--print', '--prompt')],
}

/** Whether [engine] is one of these. */
export const isToldByProcess = (engine: ProcessEngine): boolean => Object.hasOwn(SCRIPTS, engine)

const isA = (engine: ProcessEngine, row: RunningProcess): boolean => engineProcessMatch(row, engine, NO_FILE_OWNERS).score > 0
/** Whether [row] is a process of [engine]'s whose command line can be read. */
export const isProcessOf = (engine: ProcessEngine, row: RunningProcess | undefined): row is RunningProcess => !!row && !row.other && isA(engine, row)
/** An app's own program, by its name's capital: a person's terminal may be in it. Claude Code in its app is `claude.app/…/claude`. */
const isApp = (row: RunningProcess): boolean => /\.app\/Contents\/MacOS\/[A-Z][^/]*$/.test(commandOf(row))
export const isAgent = (row: RunningProcess): boolean => !isApp(row) && (PROCESS_ENGINES.some((one) => isA(one, row)) || ambiguousAgentProcess(row, NO_FILE_OWNERS))

/** False: a script or another agent started it. True: its terminal is to tell. Undefined: not known, as while [table] has it as the
 *  shell it was before, or not at all, and where not all that is above it can be seen. */
export function mayBePersons(engine: ProcessEngine, pid: number, table: ReadonlyMap<number, RunningProcess>): boolean | undefined {
  const [row, ...parents] = parentChain(pid, table)
  if (!isProcessOf(engine, row)) return undefined
  if (SCRIPTS[engine]?.some((isScripts) => isScripts(row.args.trim()))) return false
  // What is right above it and of its kind is its own launcher; past a shell it is an agent that ran it.
  const above = parents.findIndex((parent) => !isA(engine, parent))
  if (above >= 0 && parents.slice(above).some(isAgent)) return false
  // Under the first process of all it may be anybody's whose own parent went.
  return row.ppid > 1 && parents.length > 0 && parents[parents.length - 1].ppid <= 1 ? true : undefined
}

/** Whether an app itself runs [pid]: nothing above it but an app's programs, so no shell, no script and not Python, whose own is an app
 *  too, in a framework of its own. Told by a Mac's paths; elsewhere it isn't known, and counts as so. */
export function isUnderApp(pid: number, table: ReadonlyMap<number, RunningProcess>): boolean {
  if (process.platform !== 'darwin') return true
  const parents = parentChain(pid, table).slice(1).map(commandOf)
  return parents.length > 0 && parents.every((one) => /\.app\/Contents\//.test(one) && !/\/Python\w*\.framework\//.test(one))
}

const ASK_MS = 2_000
const ASKS_MOST = 4
/** What it said until it ended, or until it was ended: of each line it is certain. */
export const ask = (program: string, args: readonly string[]): Promise<string> => new Promise((resolve) => {
  patientExec(execFile)(program, [...args], { timeout: ASK_MS, env: psEnv() }, (_error, stdout) => resolve(stdout))
})

/** What each of [pids] reads from, and where it writes: one that writes into a pager shows its person nothing. */
async function ends(pids: readonly number[], exec: typeof ask, platform: NodeJS.Platform, link: (path: string) => Promise<string>): Promise<Map<number, readonly (string | undefined)[]>> {
  if (platform === 'linux') return new Map(await Promise.all(pids.map(async (pid) =>
    [pid, await Promise.all([0, 1].map((fd) => link(`/proc/${pid}/fd/${fd}`).catch(() => undefined)))] as const)))
  return parseLsof(await exec('lsof', ['-n', '-P', '-w', '-a', '-p', pids.join(','), '-d', '0,1', '-F', 'pn']))
}

/** Which of [terminals], by process, read from theirs and write to it, in front there, while it is raw. One that isn't known to is not. */
export async function atTheirScreen(
  terminals: ReadonlyMap<number, string>, exec = ask, platform = process.platform, link: (path: string) => Promise<string> = readlink,
): Promise<Set<number>> {
  const ttys = [...new Set(terminals.values())].filter((tty) => /^\/dev\/(tty\w+|pts\/\d+)$/.test(tty)), raw = new Set<string>()
  for (let at = 0; at < ttys.length; at += ASKS_MOST) {
    await Promise.all(ttys.slice(at, at + ASKS_MOST).map(async (tty) => {
      if (/(^|\s)-icanon\b/.test(await exec('stty', [platform === 'darwin' ? '-f' : '-F', tty, '-a']))) raw.add(tty)
    }))
  }
  const pids = [...terminals].filter(([, tty]) => raw.has(tty)).map(([pid]) => pid)
  if (!pids.length) return new Set()
  // After its terminal: one that ended in between is not here, while the shell it left would have made its terminal raw.
  const lines = (await exec('ps', ['-o', 'pid=,stat=', '-p', pids.join(',')])).split('\n').map((line) => line.trim().split(/\s+/))
  const front = lines.filter(([, stat]) => stat?.includes('+')).map(([pid]) => Number(pid))
  if (!front.length) return new Set()
  const files = await ends(front, exec, platform, link)
  return new Set(front.filter((pid) => [0, 1].every((fd) => files.get(pid)?.[fd] === terminals.get(pid))))
}
