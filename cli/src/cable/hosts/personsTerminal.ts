/**
 * Whether the terminal a process runs on is one a person has before them: made by an app of terminals, by a login from another
 * computer, or by a multiplexer that is shown in one of those. A script can make a terminal of its own, by `expect` or in a tmux nobody
 * looks at, and type there as a person would (personsRun.ts sees no difference). What isn't known here is no person's.
 */
import { homedir } from 'node:os'
import { basename } from 'node:path'
import { argvTokens, commandOf } from '../../lib/processTable.js'
import { processTtys } from '../../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import type { TmuxPathOutcome } from '../../lib/tmuxOnPath.js'
import { FRONT_NONE, frontAppId } from './frontApp.js'
import { bundleProduct } from './hostDetect.js'
import { ask, isAgent } from './personsRun.js'
import { appRoots, bundleOf, isItermServer, parentChain, ptyHostOf, ptyMaker, readBundleId } from './scannedApp.js'

export interface PersonsTerminalDeps {
  /** Where tmux is, as the core finds it (tmuxFinder). */
  tmux(): Promise<TmuxPathOutcome>
  exec?: typeof ask
  ttys?: typeof processTtys
  bundleId?: (bundle: string) => Promise<string | undefined>
  platform?: NodeJS.Platform
}

type Table = ReadonlyMap<number, RunningProcess>

/** The terminals of Linux that no table of the dial names, as the system cuts their names to 15 characters. */
const LINUX_TERMINALS = new Set([
  'gnome-terminal-', 'ptyxis-agent', 'kgx', 'konsole', 'yakuake', 'xterm', 'urxvt', 'st', 'foot', 'tilix', 'terminator', 'guake',
  'xfce4-terminal', 'mate-terminal', 'lxterminal', 'qterminal', 'terminology', 'deepin-terminal',
])
/** A login from another computer, whose person is at their own. */
const LOGINS = new Set(['sshd', 'sshd-session', 'mosh-server'])
/** What VS Code and its kin run on the computer they are connected to: Node, by its name. */
const REMOTE_EDITOR = /\/\.[\w-]+-server\/.*\s--type=ptyHost\b/
const MULTIPLEXERS = new Set(['tmux', 'zellij', 'herdr', 'screen'])
/** A client in a pane of another multiplexer, and that in one more. */
const NESTED_MOST = 3
/** What tells time in whole seconds may be this much older than it says. */
const SECOND_MS = 999

const hostOf = (row: RunningProcess): string | undefined => {
  const name = commandOf(row)
  return /^screen$/i.test(basename(name)) ? 'screen' : ptyHostOf(name)
}

/** The server its tmux command names, from its own flags alone: none names the one that everybody's does. */
function serverFlags(args: string): string[] {
  const words = argvTokens(args)
  for (let at = 1; words[at]?.startsWith('-'); at++) {
    const [, flag, joined] = /^-([LScfT])(.*)$/.exec(words[at]) ?? []
    if (!flag) continue
    const value = joined || words[++at]
    if ((flag === 'L' || flag === 'S') && value) return [`-${flag}`, value]
  }
  return []
}

/** From when a person had the terminal of each of [pids] before them, by its process: 0 is from its start. One that isn't here has
 *  none, or it isn't known. */
export async function inPersonsTerminal(pids: readonly number[], table: Table, deps: PersonsTerminalDeps): Promise<Map<number, number>> {
  const { exec = ask, ttys = processTtys, bundleId = readBundleId, platform = process.platform } = deps
  const read = new Map<number, string | null>()
  const answers = new Map<string, Promise<unknown>>()
  /** Asked once, whoever of [pids] it is for. */
  const once = <T>(key: string, get: () => Promise<T>): Promise<T> => {
    if (!answers.has(key)) answers.set(key, get())
    return answers.get(key) as Promise<T>
  }

  /** The terminal of each, null for none; one that isn't known is left out. */
  async function ttysOf(rows: readonly RunningProcess[]): Promise<Map<number, string | null>> {
    const missing = rows.filter(({ pid, tty }) => tty === undefined && !read.has(pid)).map(({ pid }) => pid)
    if (missing.length) for (const [pid, tty] of await ttys(missing)) read.set(pid, tty)
    return new Map(rows.flatMap(({ pid, tty }) => {
      const on = tty === undefined ? read.get(pid) : tty && `/dev/${tty}`
      return on === undefined ? [] : [[pid, on] as const]
    }))
  }

  async function isTerminals(maker: RunningProcess): Promise<boolean> {
    const name = commandOf(maker)
    if (ptyHostOf(name) || isItermServer(name, homedir()) || LOGINS.has(basename(name)) || REMOTE_EDITOR.test(maker.args)) return true
    if (platform !== 'darwin') return LINUX_TERMINALS.has(basename(name)) || frontAppId(basename(name)) !== FRONT_NONE
    const bundle = bundleOf(name, appRoots(homedir()))
    const id = bundle && await once(bundle, () => bundleId(bundle).catch(() => undefined))
    return !!id && (frontAppId(id) !== FRONT_NONE || bundleProduct(id) !== 'unlisted')
  }

  /** Every pane of [server]'s and every client, each with its session. */
  const tmuxOf = (server: RunningProcess): Promise<string[][]> => once(`tmux ${server.pid}`, async () => {
    const found = await deps.tmux()
    if (found.state === 'absent') return []
    const said = await exec(found.state === 'adopted' ? found.path : 'tmux', [
      ...serverFlags(server.args), 'list-panes', '-a', '-F', 'pane|#{session_id}|#{pane_tty}|#{session_last_attached}', ';', 'list-clients', '-F', 'client|#{session_id}|#{client_pid}',
    ])
    return said.split('\n').map((line) => line.split('|'))
  })

  /** From when one of [clients], by when each came, is before a person. */
  async function shown(clients: ReadonlyArray<{ pid: number; at: number }>, depth: number): Promise<number | undefined> {
    const since = await Promise.all(clients.map(async ({ pid, at }) => {
      // Another agent may look at it, or keep it there.
      if (!(at > 0) || parentChain(pid, table).some(isAgent)) return Infinity
      return Math.max(at, await sinceOf(pid, depth + 1) ?? Infinity)
    }))
    const first = Math.min(...since)
    return Number.isFinite(first) ? first : undefined
  }

  /** The others name no client's process: it is known only where the computer has one such server. */
  async function onlyOnes(server: RunningProcess, host: string, depth: number): Promise<number | undefined> {
    const rows = [...table.values()].filter((row) => hostOf(row) === host), on = await ttysOf(rows)
    if (rows.some(({ pid }) => pid !== server.pid && !on.get(pid))) return undefined
    const clients = rows.filter(({ pid }) => pid !== server.pid && !parentChain(pid, table).some((row) => row.pid === server.pid))
    return shown(clients.map(({ pid, started = NaN }) => ({ pid, at: started + SECOND_MS })), depth)
  }

  async function sinceOf(pid: number, depth = 0): Promise<number | undefined> {
    if (depth > NESTED_MOST) return undefined
    const chain = parentChain(pid, table), on = await ttysOf(chain), own = on.get(pid)
    if (!own || chain.some((row) => !on.has(row.pid))) return undefined
    const maker = ptyMaker(pid, chain.map(({ pid: at, ppid, executable }) => ({ pid: at, ppid, executable, tty: on.get(at) ?? undefined })))
    // The computer's own console, which nobody makes.
    if (!maker) return /^\/dev\/tty\d+$/.test(own) ? 0 : undefined
    const row = table.get(maker.pid)!, host = hostOf(row)
    if (!host || !MULTIPLEXERS.has(host)) return await isTerminals(row) ? 0 : undefined
    if (host !== 'tmux') return onlyOnes(row, host, depth)
    const lines = await tmuxOf(row)
    return shown(lines.filter(([kind, , tty]) => kind === 'pane' && tty === own).flatMap(([, session, , last]) =>
      lines.filter(([kind, of]) => kind === 'client' && of === session).map(([, , client]) => ({ pid: Number(client), at: Number(last) * 1_000 + SECOND_MS }))), depth)
  }

  // In one ask for all of them: each is a run of `ps` where the list doesn't say it.
  await ttysOf([...new Set(pids.flatMap((pid) => parentChain(pid, table)))])
  const since = await Promise.all(pids.map(async (pid) => [pid, await sinceOf(pid).catch(() => undefined)] as const))
  return new Map(since.flatMap(([pid, at]) => at === undefined ? [] : [[pid, at] as const]))
}
