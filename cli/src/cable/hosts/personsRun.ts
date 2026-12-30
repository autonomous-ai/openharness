/**
 * Whether a person started an agent's run at its screen, for the engines that mark a script's run in nothing they write
 * (conversation.ts `either`): `pi -p` from a script in a terminal window has that terminal too. Told by its command line and by who
 * started it, in a list of processes that is read already. In doubt it is no person's.
 */
import type { ProcessEngine } from '../../engines/types.js'
import { PROCESS_ENGINES } from '../../engines/types.js'
import { engineProcessMatch } from '../../lib/processTable.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { NO_FILE_OWNERS } from './museOpen.js'
import { parentChain } from './scannedApp.js'

/** The words of a command line that make it a run for a script or another program, by each engine's own help. Hermes' `-p` is a
 *  profile, and `chat -q` stays open for a person. OpenClaw has none that is known. */
const SCRIPTS: Partial<Record<ProcessEngine, readonly string[]>> = {
  pi: ['-p', '--print', '--mode'],
  cursor: ['-p', '--print'],
  muse: ['exec', 'serve', 'acp'],
  copilot: ['-p', '--prompt', '--headless', '--server', '--stdio', '--acp'],
  devin: ['-p', '--print', 'acp'],
  opencode: ['run', 'serve', 'web', 'acp'],
  openclaw: [],
  hermes: ['-z', '--oneshot', '-Q', '--quiet', '--format', 'acp'],
  agy: ['-p', '--print', '--prompt'],
}
/** These write a name of their own over their command line, on macOS and Linux: nothing it was started with is left there. */
const RENAMED: readonly ProcessEngine[] = ['pi', 'openclaw']

const isA = (engine: ProcessEngine, row: RunningProcess): boolean => engineProcessMatch(row, engine, NO_FILE_OWNERS).score > 0

/** Undefined while [table] doesn't have its process. */
export function isPersonsRun(engine: ProcessEngine, pid: number, table: ReadonlyMap<number, RunningProcess>): boolean | undefined {
  const scripts = SCRIPTS[engine]
  if (!scripts) return true
  const [row, ...parents] = parentChain(pid, table)
  if (!row) return undefined
  // `ps` quotes nothing, so a word of its prompt may look like one of these too: then it is in doubt.
  const words = row.args.trim().split(/\s+/)
  if (row.other || !row.args.trim() || !isA(engine, row) || (words.length === 1 && RENAMED.includes(engine))) return false
  // `-fp` is `-f -p`, and `--print=…` is `--print`.
  const isOf = (word: string) => (script: string): boolean =>
    /^-\w$/.test(script) ? /^-\w/.test(word) && word.includes(script[1]) : word.split('=')[0] === script
  if (words.slice(1).some((word) => scripts.some(isOf(word)))) return false
  // What is right above it and of its kind is its own launcher; past a shell it is an agent that ran it.
  const above = parents.findIndex((parent) => !isA(engine, parent))
  return above < 0 || !parents.slice(above).some((parent) => PROCESS_ENGINES.some((one) => isA(one, parent)))
}
