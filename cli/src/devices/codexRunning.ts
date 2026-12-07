/**
 * Which Codex may run a session on this computer, so a Codex home's plugin folder is not swapped under it
 * (docs/plans/2026-12-03-codex-plugin-trust-design.md, docs/plans/2026-12-07-codex-plugin-daemon-design.md). Every Codex
 * counts, on every home: which home a process serves is in its environment, and Harness reads no process's environment
 * (cli/AGENTS.md, Protect the core 4); an app server's clients are not in the table either. Only Harness's own commands,
 * and what runs under them, are left out.
 *
 * The TUIs' managed daemon is told apart: it outlives its last client with no idle exit (#4728: over 120 s, adopted by
 * pid 1; 30 days on the reporting Mac), and with no client and no turn nothing in it fingerprints the plugin's folder,
 * so it holds no swap by itself. A turn it runs with no client is held through the devices' agents (codexTurnAges, read
 * by the Codex plugin's setup). It is told by its own arguments alone: not by codexServed.ts's daemonArgs, which also
 * takes an app server on `--listen unix://` because it reads the server's parents too, while an app's or editor's server
 * on a unix socket must hold the swap here; and not by processTable.ts's codexSharedServerProcess, which reads only
 * `codex` and `codex.js`, not Linux's `codex-<triple>` binary.
 */
import { agentCommandOwnershipSnapshot } from '../lib/engineBin.js'
import { argvTokens, commandOf, engineProcessMatch, programName } from '../lib/processTable.js'
import type { RunningProcess } from '../lib/sessionSearch/externals/types.js'

/** What may run a Codex session on this computer: a Codex process ('live'); of Codex, only the TUIs' managed daemon,
 *  its app server and its supervisor ('daemon'); or no Codex ('none'). Harness's own commands and what runs under them
 *  are left out, as before. */
export type CodexRun = 'live' | 'daemon' | 'none'

/** Which Codex [rows] hold, leaving out [own] and every process under them (by ppid). */
export function codexRun(rows: readonly RunningProcess[], own: readonly number[]): CodexRun {
  const left = new Set(own)
  // A child may be listed before its parent, so the walk repeats until it finds no new one.
  for (let grew = left.size > 0; grew;) {
    grew = false
    for (const row of rows) {
      if (!left.has(row.pid) && left.has(row.ppid)) { left.add(row.pid); grew = true }
    }
  }
  const ownership = agentCommandOwnershipSnapshot()
  const codex = rows.filter((row) => !left.has(row.pid) && (engineProcessMatch(row, 'codex', ownership).score > 0 || codexAcp(row)))
  if (!codex.length) return 'none'
  return codex.every(managedDaemon) ? 'daemon' : 'live'
}

/** codex-acp is not one of the engines' commands, yet it runs Codex's sessions in its own process. */
function codexAcp(row: RunningProcess): boolean {
  return programName(commandOf(row)) === 'codex-acp' || programName(argvTokens(row.args)[0] ?? '') === 'codex-acp'
}

/** The daemon's app server (`app-server … --managed-daemon`) or its supervisor (`app-server daemon pid-update-loop`),
 *  read right after Codex's program and its `-c` settings, so a prompt or another subcommand that names them is not it.
 *  A Windows row whose command line could not be read has no arguments, so it is never the daemon. */
function managedDaemon(row: RunningProcess): boolean {
  const tokens = argvTokens(row.args)
  let at = tokens.findIndex((token) => programName(token).startsWith('codex')) + 1
  if (at === 0) return false
  while (tokens[at] === '-c' || tokens[at] === '--config') at += 2
  if (tokens[at] !== 'app-server') return false
  if (tokens[at + 1] === 'daemon' && tokens[at + 2] === 'pid-update-loop') return true
  // Its own options only, a few at most: nothing after them is read.
  return tokens.slice(at + 1, at + 9).includes('--managed-daemon')
}

/** codexRun over the machine's table: 'live' when the table is empty or rejects, as it always holds its reader; [own]
 *  rejecting leaves nothing out. */
export async function readCodexRun(deps: {
  processes(): Promise<readonly RunningProcess[]>
  own(): Promise<readonly number[]>
}): Promise<CodexRun> {
  const [rows, own] = await Promise.all([deps.processes().catch(() => []), deps.own().catch(() => [])])
  return rows.length ? codexRun(rows, own) : 'live'
}

/** A row of the devices' agent list, as far as the turn hold reads it (cable/hosts/types.ts HostAgent). */
export interface TurnRow { id: string; engine: string; state: string; lastActivityAt: number }

/** The devices' agents as the turn hold reads them (cable/hosts/observed.ts ObservedSource). */
export interface TurnSource { list(): readonly TurnRow[]; transcriptMtime(agentId: string): Promise<number | null> }

/** At most this many transcripts are read a turn check (the spec's bound). */
export const TURN_STATS_MAX = 64

/**
 * How long ago, in ms, each Codex agent [source] lists in state `working` was last active: the newer of its
 * lastActivityAt and its transcript's modification time (the wall clock, as [now]). The first TURN_STATS_MAX such rows
 * read their transcript, the rest go by lastActivityAt alone; a transcript none, missing, unreadable or rejecting goes
 * by lastActivityAt. Nothing is kept. None for no source.
 *
 * The transcript is read because Codex sends the devices no hook per tool call: a clientless turn's last hook can be its
 * prompt, while its transcript grows with every step. Each read is bounded by the source and kept nowhere.
 */
export async function codexTurnAges(source: TurnSource | null, now: number): Promise<number[]> {
  if (!source) return []
  const working = source.list().filter((row) => row.engine === 'codex' && row.state === 'working')
  return Promise.all(working.map(async (row, i) => {
    const written = i < TURN_STATS_MAX ? await source.transcriptMtime(row.id).catch(() => null) : null
    return now - Math.max(row.lastActivityAt, written ?? 0)
  }))
}
