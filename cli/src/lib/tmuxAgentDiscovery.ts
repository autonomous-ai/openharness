/**
 * The tmux panes this daemon owns, in one bounded read, and the renaming of sessions an older build named.
 * Which engine process owns each pane is decided over this listing, by lib/terminalAgentDiscovery.ts
 * through the tmux backend (lib/tmuxBackend.ts).
 */

import { execFile } from 'node:child_process'
import { patientExec } from './patientExec.js'
import { env } from '../config/env.js'
import {
  buildHarnessSessionLabel, harnessPaneOwner, isLegacyHarnessSession, ownedHere, paneOwnerFormat, paneOwnerOf,
} from './harnessSessionLabel.js'
import { WAITING_PANE_FORMAT } from './nativePaneHold.js'
import { inTmuxRoom } from './tmuxControlGate.js'
import { tmuxFeatures } from './tmuxVersion.js'
import { asksTmux, heardFromTmux, heardTmuxServer, isNoTmuxServerError, noTmuxServerYet } from './tmux.js'

export interface TmuxPaneSnapshot {
  tmuxPane: string
  rootPid: number
  tmuxSessionName: string
  cwd: string
  /** The pane's title as tmux keeps it (`#{pane_title}`), which its engine sets; absent from a listing that has none. */
  title?: string
  /** The daemon that created the pane (`HARNESS_OWNER_OPTION`); empty when no daemon tagged it. */
  owner?: string
  /** The tmux server the pane is on, `<pid>:<start>`: a pid alone is given out again. Absent when the listing did not say. */
  server?: string
  /** Whether the pane is an agent's waiting shell (nativePaneHold.ts). Absent when the listing did not say. */
  waiting?: boolean
}

// A held event loop must not turn a timeout into an empty answer (patientExec.ts).
const run = asksTmux(patientExec(execFile))

function execText(
  command: string,
  args: string[],
  timeout: number,
  env?: NodeJS.ProcessEnv,
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    run(command, args, { timeout, ...(env && { env }) }, (err, stdout) => {
      if (err) { resolve({ ok: false, error: err.message }); return }
      resolve({ ok: true, stdout })
    })
  })
}

/** Characters of a title a listing asks for: the 80 a harness's name keeps (`cleanPaneTitle`), and as many for the marks
 *  and spaces it drops before them. */
const TITLE_CHARACTERS = 160

/** The tmux format for a pane's title, cut. tmux keeps up to 1 MB of one, from any program in any pane on the server, and
 *  Node ends a child that writes over 1 MiB: one such title made every pane unreadable while it stood (#5674).
 *
 *  `#{=N:}` alone does not bound it. It counts cells, so characters with no width go through whole, and so does a
 *  `#[…]` from 3.0 on. From 3.0 (as pane options are) `s` takes a regular expression, which counts characters. Before, a
 *  title is cut by cells, and one that is still long is left out: no name is made of such characters. The guard's `?`
 *  is a byte on some systems, and 256 cells of flags are 1,024. Measured on 2.7, 2.8, 3.0a, 3.1c, 3.3a and 3.7c. */
function paneTitleFormat(paneOptions: boolean): string {
  if (paneOptions) return `#{s/^(${'.'.repeat(TITLE_CHARACTERS)}).*/\\1/:pane_title}`
  const cut = '#{=256:pane_title}'
  return `#{?#{m:${'?'.repeat(1_025)}*,${cut}},,${cut}}`
}

/** What every pane listing asks tmux for. The owner tag goes last: a folder's path can hold `|`, the tag
 *  never does, so the last `|` is always the one before it. How the tag is read depends on the tmux
 *  (`paneOwnerFormat`): before 3.0 it is not a pane option. The server's pid and start ride with the root pid, read in
 *  the same call: a server replaced between two listings is one the panes before ended with (#5407).
 *
 *  The title rides in the same call, which a second `list-panes` every 5 s read before (#5674). Its engine sets it, so
 *  anything can be in it but a control character (tmux keeps none in a title: measured on 3.7c, an OSC title's newline
 *  and tab are dropped and `select-pane -T` refuses one), so it never starts a line of its own. The pane's id goes
 *  again before it: the cwd ends at the first `|<pane id>|`, and the title runs from there to the tag.
 *
 *  Of these fields, only the title can be made long by a program that merely prints (`paneTitleFormat`). The cwd is a
 *  path as the kernel gives it (4 KB at most), and a session's name and its tag are set through tmux's own socket.
 *
 *  [waiting]: also whether the pane is a waiting shell, for a restore alone: a running core lists the panes every 5 s. */
export function paneFormat(paneOptions: boolean, waiting = false): string {
  return `#{pane_id}|#{pane_pid}:#{pid}:#{start_time}${waiting ? `:${WAITING_PANE_FORMAT}` : ''}|#{session_name}|#{pane_current_path}|#{pane_id}|${paneTitleFormat(paneOptions)}|${paneOwnerFormat(paneOptions)}`
}

export function parsePanes(stdout: string): TmuxPaneSnapshot[] {
  const panes: TmuxPaneSnapshot[] = []
  for (const line of stdout.split('\n')) {
    const first = line.indexOf('|')
    const second = first < 0 ? -1 : line.indexOf('|', first + 1)
    const third = second < 0 ? -1 : line.indexOf('|', second + 1)
    if (first < 0 || second < 0 || third < 0) continue
    const tmuxPane = line.slice(0, first)
    // `<root>:<server>:<its start>:<waiting>`; a listing in the format before the server is the root alone.
    const [rootText, ...serverText] = line.slice(first + 1, second).split(':')
    const rootPid = Number(rootText)
    const server = /^[1-9]\d*(:\d+)?/.exec(serverText.join(':'))?.[0]
    if (!/^%\d+$/.test(tmuxPane) || !Number.isSafeInteger(rootPid) || rootPid <= 0) continue
    // A listing without the owner field (an older format) is a pane nobody tagged.
    const rest = line.slice(third + 1)
    const tag = rest.lastIndexOf('|')
    // The title between the pane's id and the tag: what an engine puts in it moves neither the cwd before nor the tag
    // after. A listing without it (an older format) has none.
    const marker = `|${tmuxPane}|`
    const titleAt = rest.indexOf(marker)
    const titled = titleAt >= 0 && titleAt + marker.length <= tag
    panes.push({
      tmuxPane,
      rootPid,
      ...(server ? { server } : {}),
      ...(serverText[2] ? { waiting: serverText[2] === '1' } : {}),
      tmuxSessionName: line.slice(second + 1, third),
      cwd: titled ? rest.slice(0, titleAt) : tag < 0 ? rest : rest.slice(0, tag),
      ...(titled ? { title: rest.slice(titleAt + marker.length, tag) } : {}),
      owner: tag < 0 ? '' : paneOwnerOf(rest.slice(tag + 1)),
    })
  }
  return panes
}

export type TmuxPaneInventory =
  /** `noServer`: none because no server runs, not because the server has none of this daemon's. `server`: the
   *  server that answered, when it said. */
  | { ok: true; panes: TmuxPaneSnapshot[]; noServer?: true; server?: string }
  | { ok: false; error: string }

/**
 * One bounded tmux inventory read, shared by discovery and the neutral backend adapter.
 *
 * Only this daemon's panes are returned (`ownedHere`): the ones it tagged, in whatever session the
 * person has since renamed or moved them into, and untagged ones only in sessions Harness named. A
 * session the user opened by hand, or one an agent spawned itself with a nested `tmux new-session`, is
 * invisible to every discovery path (autonomous-harness-desktop#6); so is a pane another daemon on this
 * tmux server created (`HARNESS_OWNER_OPTION`): a dev daemon beside the release one opened an agent for
 * every one of the release daemon's panes, and could stop them (e2e/twodaemons.e2e.ts).
 */
export async function listTmuxPanes(owner: string = harnessPaneOwner(env.ADAPTER_DATA_DIR), waiting = false): Promise<TmuxPaneInventory> {
  // No server, as tmux said under a minute ago, and still no socket: no panes, without starting tmux (lib/tmux.ts).
  if (noTmuxServerYet()) return { ok: true, panes: [], noServer: true }
  // Printable delimiters survive tmux's POSIX-locale output sanitiser (see paneFormat).
  const format = paneFormat((await tmuxFeatures()).paneOptions, waiting)
  const result = await execText('tmux', ['list-panes', '-a', '-F', format], 2_000)
  heardFromTmux(result.ok ? null : result.error)
  if (!result.ok) {
    // A server does not exist until the first Harness agent (or a user) opens
    // a tmux session. Treating this as unavailable made a clean WSL install
    // look broken even though create() can start that server normally.
    if (isNoTmuxServerError(result.error)) return { ok: true, panes: [], noServer: true }
    return result
  }
  // A running server has a pane at the least (it exits with its last session): a listing with no bytes
  // in it is one that was lost, and read as an answer it says every agent's pane is gone.
  if (!result.stdout) return { ok: false, error: 'tmux listed no panes' }
  const panes = parsePanes(result.stdout)
  // Read off every pane the server has, this daemon's or not: one server answers for all of them.
  const server = panes.find((pane) => pane.server !== undefined)?.server
  heardTmuxServer(server)
  return {
    ok: true,
    panes: panes.filter((pane) => ownedHere(pane.owner ?? '', pane.tmuxSessionName, owner)),
    ...(server !== undefined ? { server } : {}),
  }
}

export interface AdoptedLegacySession { from: string; to: string; paneId: string }

/**
 * Bring the sessions an older build created — `<engine>-<ts>`, from before the `harness-` prefix —
 * under the current convention, so the whitelist above sees them again. Only for panes the registry
 * owns (`ownedPanes`: pane id → the row's engine): a stray session that merely looks legacy is left
 * alone. One rename per session, whichever of its panes is met first.
 *
 * Measured on machine-remote-1: six agents from before the prefix sat dormant for ten days after the
 * whitelist landed — never re-observed, so their process identity was never refreshed and every hook
 * bind that followed was released on the spot ("process changed under tmux pane"). Each was on screen,
 * answering, and had no session to fork.
 */
export async function adoptLegacyHarnessSessions(
  ownedPanes: ReadonlyMap<string, string>,
  now: number = Date.now(),
): Promise<AdoptedLegacySession[]> {
  if (!ownedPanes.size) return []
  const result = await execText('tmux', ['list-panes', '-a', '-F', paneFormat((await tmuxFeatures()).paneOptions)], 2_000)
  if (!result.ok) return []
  const adopted: AdoptedLegacySession[] = []
  const seen = new Set<string>()
  for (const pane of parsePanes(result.stdout)) {
    const engine = ownedPanes.get(pane.tmuxPane)
    if (!engine || seen.has(pane.tmuxSessionName) || !isLegacyHarnessSession(pane.tmuxSessionName)) continue
    seen.add(pane.tmuxSessionName)
    // `now + n`: two sessions of one engine renamed in the same millisecond would otherwise collide.
    // Counted by session met, not by rename that succeeded, so a failed rename never hands its label
    // to the next one.
    const to = buildHarnessSessionLabel(engine, now + seen.size - 1)
    // `=name` is tmux's exact match; a bare name may also be read as a prefix or a pane target.
    // A session renamed is a notification to every control client: on a tmux before 3.7, not while one
    // attaches (tmuxControlGate.ts).
    const renamed = await inTmuxRoom('notify', () => execText('tmux', ['rename-session', '-t', `=${pane.tmuxSessionName}`, to], 2_000))
    if (renamed.ok) adopted.push({ from: pane.tmuxSessionName, to, paneId: pane.tmuxPane })
  }
  return adopted
}
