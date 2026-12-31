/**
 * Whether the terminal a process runs on is one a person has before them: made by an app of terminals, by a login from another
 * computer, or by a multiplexer that is shown in one of those. A script can make a terminal of its own, by `expect` or in a tmux nobody
 * looks at, and type there as a person would, whatever the engine writes of it. What isn't known here is no person's.
 */
import { basename } from 'node:path'
import { accountHome } from '../../lib/accountHome.js'
import { argvTokens, commandOf } from '../../lib/processTable.js'
import { processTtys } from '../../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import type { TmuxPathOutcome } from '../../lib/tmuxOnPath.js'
import { FRONT_NONE, frontAppId, linuxAppId } from './frontApp.js'
import { bundleProduct } from './hostDetect.js'
import { ask, isAgent } from './personsRun.js'
import { appRoots, bundleOf, isItermServer, parentChain, ptyHostOf, ptyMaker, readBundleId } from './scannedApp.js'

type Table = ReadonlyMap<number, RunningProcess>

export interface PersonsTerminalDeps {
  /** Where tmux is, as the core finds it (tmuxFinder). */
  tmux(): Promise<TmuxPathOutcome>
  exec?: typeof ask
  ttys?: typeof processTtys
  bundleId?: (bundle: string) => Promise<string | undefined>
  platform?: NodeJS.Platform
  /** The list of processes read now, for a client that came after the one that is given. Undefined: it was read a moment ago. */
  now?(): Promise<Table | undefined>
  /** Told of the process that made a terminal and isn't known here. */
  unknown?(pid: number): void
}

export interface Before {
  /** From when a person has it before them, epoch ms: 0 from the process's start. */
  from: number
  /** From when the first of their clients there runs: `from` is later as another comes, though nobody left. */
  came: number
  /** They may leave it as it runs, and a script take it over: it is in a multiplexer. */
  canLeave: boolean
  /** In the window that is on their screen, of those they have there. */
  isInFront: boolean
}

/** The terminals of Linux that no table of the dial names, as the system cuts their names to 15 characters. */
const LINUX_TERMINALS = new Set([
  'gnome-terminal-', 'ptyxis-agent', 'kgx', 'konsole', 'yakuake', 'xterm', 'urxvt', 'st', 'foot', 'tilix', 'terminator', 'guake',
  'xfce4-terminal', 'mate-terminal', 'lxterminal', 'qterminal', 'terminology', 'deepin-terminal', 'io.elementary.t', 'rio',
  'zed-editor', 'windsurf', 'codium', 'code-insiders', 'cosmic-term', 'hyper', 'tabby', 'waveterm', 'tilda', 'sakura', 'antigravity',
  'kiro', 'trae', 'positron',
])
/** Those of macOS that no table of the dial names, most by their Homebrew casks. */
const MAC_TERMINALS = new Set([
  'com.microsoft.VSCodeInsiders', 'com.vscodium', 'com.vscodium.VSCodiumInsiders', 'com.google.antigravity', 'dev.kiro.desktop', 'com.trae.app',
  'com.voideditor.Void', 'com.rstudio.positron', 'co.posit.positron', 'org.gnu.Emacs', 'com.conductor.app',
])
/** A login from another computer, whose person is at their own. On macOS it is by the title it gives itself: `sshd-session: made@ttys001`. */
const LOGIN = /(^|\/)(sshd|sshd-session|mosh-server|etterminal|tailscaled)(: [^/]*)?$/
/** Herdr Core makes the terminals that the Herdr app shows, as Orca's does for Orca. */
const APPS_HOSTS = new Set(['herdr-core'])
/** What VS Code and its kin run on the computer they are connected to: Node, by its name. */
const REMOTE_EDITOR = /\/\.[\w-]+-server\/.*\s--type=ptyHost\b/
/** What a person runs in a terminal and makes one of its own in it: what completes their commands there, by a title such as `zsh (figterm)`,
 *  and an editor. That one is before them as the outer is. */
const INNER = /^(n?vim|emacs(-\w+)?|(.* \()?(figterm|qterm|kiro-cli-term)\)?)$/
/** An editor with nobody at it. */
const UNSEEN = /\s(--headless|--(fg-|bg-)?daemon|--batch|-batch|-[eE]s)\b/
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

/** Whether a person has the terminal of each of [pids] before them now, by its process. Null: nobody has. One that isn't here: not
 *  known. */
export async function inPersonsTerminal(pids: readonly number[], listed: Table, deps: PersonsTerminalDeps): Promise<Map<number, Before | null>> {
  let table = listed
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
    if (ptyHostOf(name) || APPS_HOSTS.has(basename(name)) || isItermServer(name, accountHome()) || LOGIN.test(name) || REMOTE_EDITOR.test(maker.args)) return true
    if (platform !== 'darwin') return LINUX_TERMINALS.has(basename(name)) || linuxAppId(basename(name)) !== FRONT_NONE
    const bundle = bundleOf(name, appRoots(accountHome()))
    const id = bundle && await once(bundle, () => bundleId(bundle).catch(() => undefined))
    return !!id && (frontAppId(id) !== FRONT_NONE || bundleProduct(id) !== 'unlisted' || MAC_TERMINALS.has(id))
  }

  /** Every pane of [server]'s and every client, each with its session. */
  const tmuxOf = (server: RunningProcess): Promise<string[][]> => once(`tmux ${server.pid}`, async () => {
    const found = await deps.tmux()
    if (found.state === 'absent') return []
    const said = await exec(found.state === 'adopted' ? found.path : 'tmux', [
      ...serverFlags(server.args), 'list-panes', '-a', '-F', 'pane|#{session_id}|#{pane_tty}|#{session_last_attached}|#{window_active}',
      ';', 'list-clients', '-F', 'client|#{session_id}|#{client_tty}|#{client_pid}|#{client_created}',
    ])
    return said.split('\n').map((line) => line.split('|'))
  })

  /** The one of [clients], by when each came, that a person had before them first. */
  async function shown(clients: ReadonlyArray<{ pid: number; at: number; came: number; isInFront: boolean }>, depth: number): Promise<Before | null | undefined> {
    // One that came after the list was read.
    if (clients.some(({ pid }) => !table.has(pid))) table = await once('now', async () => await deps.now?.()) ?? table
    const all = await Promise.all(clients.map(async ({ pid, at, came, isInFront }) => {
      if (!table.has(pid) || !(at > 0) || !(came > 0)) return undefined
      // Another agent may look at it, or keep it there.
      if (parentChain(pid, table).some(isAgent)) return null
      const before = await beforeOf(pid, depth + 1)
      return before && { from: Math.max(at, before.from), came: Math.max(came, before.came), canLeave: true, isInFront: isInFront && before.isInFront }
    }))
    const theirs = all.filter((one) => !!one).sort((a, b) => Number(b.isInFront) - Number(a.isInFront) || a.from - b.from)
    const came = Math.min(...theirs.map((one) => one.came))
    return theirs[0] ? { ...theirs[0], came } : (all.includes(undefined) ? undefined : null)
  }

  /** The others name no client's process: it is known only where the computer has one such server. */
  async function onlyOnes(server: RunningProcess, host: string, depth: number): Promise<Before | null | undefined> {
    const rows = [...table.values()].filter((row) => hostOf(row) === host), on = await ttysOf(rows)
    if (rows.some(({ pid }) => pid !== server.pid && !on.get(pid))) return undefined
    const clients = rows.filter(({ pid }) => pid !== server.pid && !parentChain(pid, table).some((row) => row.pid === server.pid))
    return shown(clients.map(({ pid, started = NaN }) => ({ pid, at: started + SECOND_MS, came: started + SECOND_MS, isInFront: true })), depth)
  }

  async function beforeOf(pid: number, depth = 0): Promise<Before | null | undefined> {
    if (depth > NESTED_MOST) return null
    const chain = parentChain(pid, table), on = await ttysOf(chain), own = on.get(pid)
    if (!own || chain.some((row) => !on.has(row.pid))) return undefined
    const maker = ptyMaker(pid, chain.map(({ pid: at, ppid, executable }) => ({ pid: at, ppid, executable, tty: on.get(at) ?? undefined })))
    const from0 = { from: 0, came: 0, canLeave: false, isInFront: true }
    // The computer's own console, which nobody makes.
    if (!maker) return /^\/dev\/tty\d+$/.test(own) ? from0 : null
    const row = table.get(maker.pid)!, host = hostOf(row)
    if (!host || !MULTIPLEXERS.has(host)) {
      // The editor's own server has no terminal: the one that started it does.
      const outer = INNER.test(basename(commandOf(row))) && !UNSEEN.test(row.args) ? parentChain(row.pid, table).find((parent) => on.get(parent.pid)) : undefined
      if (outer) return beforeOf(outer.pid, depth + 1)
      if (await isTerminals(row)) return from0
      deps.unknown?.(row.pid)
      return null
    }
    if (host !== 'tmux') return onlyOnes(row, host, depth)
    const lines = await tmuxOf(row), panes = lines.filter(([kind, , tty]) => kind === 'pane' && tty === own)
    // It didn't answer, or another server did.
    if (!panes.length) return undefined
    // A client with no terminal of its own, as a script's by a pipe, shows nobody anything.
    return shown(panes.flatMap(([, session, , last, isActive]) => lines.filter(([kind, of, tty]) => kind === 'client' && of === session && tty)
      .map(([, , , client, created]) => ({ pid: Number(client), at: Number(last) * 1_000 + SECOND_MS, came: Number(created) * 1_000 + SECOND_MS, isInFront: isActive === '1' }))), depth)
  }

  // In one ask for all of them: each is a run of `ps` where the list doesn't say it.
  await ttysOf([...new Set(pids.flatMap((pid) => parentChain(pid, table)))])
  const before = await Promise.all(pids.map(async (pid) => [pid, await beforeOf(pid).catch(() => undefined)] as const))
  return new Map(before.flatMap(([pid, one]) => one === undefined ? [] : [[pid, one] as const]))
}
