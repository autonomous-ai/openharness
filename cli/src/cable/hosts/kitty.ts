/**
 * A kitty window (docs/plans/2026-11-19-dial-linux-design.md § 3.3): a tap focuses it by kitty's remote control, then
 * kitty comes forward as every app does, and the dial's words are typed into it by `send-text`, then Enter. The
 * daemon runs outside kitty, so each command names the socket kitty listens on (`--to`), which kitty sets only with
 * remote control on (`allow_remote_control`, `listen_on`). The window and the socket came from a hook, so both are checked
 * against their form before each command, which runs with no shell, and a socket at a path is spoken to only when it is
 * this account's. Linux's abstract socket has no owner to read, so it takes a tap alone. kitty's binary is found as the
 * core finds tmux (kittyFinder): the master's PATH may hold none.
 *
 * kitty's tab of an outer place (docs/plans/2026-11-21-dial-linux-followups-design.md, "The tab"): the kitty window
 * holding a multiplexer's client, focused by its own process on the socket the agent's hints name, after kitty is in
 * front. kitty matches a window by its own process alone (RECORDED_KITTY.focusWindowPid), and its `ls` is never read:
 * it holds the windows' environment.
 *
 * kitty's focused windows (docs/plans/2026-11-23-dial-wezterm-kitty-focus-follow-design.md): for the dial's focus poll
 * (focusPoll.ts), which of the agents' windows is each kitty's focused one, asked by `get-colors --match`.
 *
 * A window by its own process (docs/plans/2026-12-17-startup-dialogs-outside-pane-design.md, #5624): an agent at a startup
 * dialog has had no hook to name its window or socket. Its window is matched by the window's own process, as the tab's
 * is, on the socket the kitty that made its terminal listens on, read from that kitty's own sockets alone
 * (listeningSockets), never its environment or `ls`. That window's screen is read and a tap focuses it; of words
 * it takes those for a Muse Code alone, as one paste (museTerminal.ts).
 */
import { join } from 'node:path'
import { binaryOnPath, resolveBinaryOnPath } from '../../lib/binaryOnPath.js'
import { binaryFinder } from '../../lib/binaryFinder.js'
import { resolveViaLoginShell, tmuxInstallDirectories, type TmuxPathOutcome } from '../../lib/tmuxOnPath.js'
import { type HostAdapter, type Pane, type Place, stillThere } from './adapter.js'
import { FOCUS_READ_MS } from './focusPoll.js'
import type { Shown } from './museBox.js'
import { type BoxTerminal, ENTER_MS } from './museTerminal.js'
import { procSockets } from './herdrOuter.js'
import { APP_BUNDLES } from './hostDetect.js'
import { CONTROL, MAX_TEXT, RUN_TIMEOUT_MS, type OrcaDeps } from './orca.js'
import { parentChain, readPtyMaker, type ProcessName } from './scannedApp.js'
import { cutScreen, SCREEN_BOUNDS, type DialogFound, type DialogMiss } from './screenRead.js'
import { PID } from './tmux.js'
import type { PaneSwitch } from './types.js'

const APP_KITTEN = '/Applications/kitty.app/Contents/MacOS/kitten'
const WINDOW_ID = /^[0-9]{1,9}$/
// kitty's two socket forms: `unix:` and an absolute path, or Linux's abstract socket `unix:@<name>`. Each is kept to
// characters no argument parser reads as anything else, and to the hook's 64 characters.
const PATH_SOCKET = /^unix:(\/[A-Za-z0-9._/-]{1,58})$/
const ABSTRACT_SOCKET = /^unix:@[A-Za-z0-9._-]{1,58}$/
// A window that holds the agent's terminal but is not its own: words typed there land in whatever that window shows.
const HELD = 'held:'
/** `<window>@<socket>`, held or not. A window id holds no `@`, so the first one ends it. */
const PANE = /^(held:)?([0-9]{1,9})@(.+)$/
/** `<client's pid>@<socket>`: a tab of an outer place. */
const TAB = /^([1-9][0-9]{0,9})@(.+)$/
/** `pid:<the window's own process>@<socket>`: a window found by its process (#5624), on a socket at a path alone, as
 *  only a path has an owner to check. */
const BY_PROCESS = /^pid:([1-9][0-9]{0,9})@(.+)$/
/** The socket paths one process is read as listening on at most. */
export const LISTENING_MAX = 16
/** The kittys one dialogPanes call reads the sockets of at most: each read has a screen read's 2 s, and the look that
 *  asks has 20 s for all its hosts. */
export const KITTYS_ASKED_MAX = 4
/** One `ss -xlnH` row of a listening unix stream socket at a path: its path, with no space as kitty's socket form has
 *  none, and its inode. An abstract socket's address starts with `@`. */
const SS_LISTENING = /^u_str\s+LISTEN\s+[0-9]+\s+[0-9]+\s+(\/\S*)\s+([0-9]{1,20})\s+\*\s+[0-9]+\s*$/
/** The calls one focus read makes at most. Also the refused sockets kept: one read asks of 16 sockets at most. */
export const FOCUS_CALLS_MAX = 16
/** The least time a focus call is started with: ~20x the recorded call (RECORDED_KITTY.focusedMatch.callMs), so one
 *  that times out is kitty's failure, not the read's sliver, which would mark a healthy kitty refused. */
const FOCUS_CALL_MIN_MS = 250
/** kitty's answer to a `--match` no window meets (RECORDED_KITTY.focusedMatch.notFocused); a refusal exits 1 too. */
const NO_MATCH = 'Error: No matching windows'

export interface KittyDeps {
  run: OrcaDeps['run']
  /** Where kitty's remote control is (kittyFinder); it never rejects. */
  kitty(): Promise<TmuxPathOutcome>
  platform: NodeJS.Platform
  log(line: string): void
  /** This process's uid: a socket at a path is spoken to only when it is this account's. */
  uid: number
  /** The uid owning the socket at [path]; null when none is there, it is no socket, or on any error. */
  socketOwner(path: string): number | null
  /** The devices' monotonic clock. */
  now(): number
  /** The identity (`<dev>:<ino>`) of the socket at [path]; null when none is there, it is no socket, or on any error. */
  socketId(path: string): string | null
  /** The unix socket paths a process listens on (listeningSockets); none when they cannot be read. This machine's,
   *  by one listeningSockets reader a dialogPanes call, when not given. */
  listening?(pid: number): Promise<readonly string[] | undefined>
}

/** What listeningSockets reads with. */
export interface ListeningDeps {
  run: OrcaDeps['run']
  platform: NodeJS.Platform
  /** Where Linux's `ss` is: NixOS has no /bin/ss. */
  onPath: OrcaDeps['onPath']
  /** The socket inodes among a process's descriptors (herdrOuter.ts procSockets); none when they cannot be read. */
  sockets(pid: number): Promise<readonly string[] | undefined>
}

/** A reader of the unix socket paths a process listens on, at most LISTENING_MAX, from that process's own sockets alone:
 *  never its environment, its arguments or kitty's `ls`, which holds every window's environment (#4227). macOS: lsof's
 *  `n` rows that name a path, its listening socket's and each connection accepted on it; a connection the process made
 *  names only its peer's address, `->0x…` (RECORDED_KITTY.byProcess.lsof). Linux: ss's listening rows whose inode is
 *  among the process's descriptors, as ss names a socket's process only by reading every process of the account
 *  (`-p`); ss lists the whole machine's, so it runs once a reader. Each command has a screen read's time, as the look
 *  that asks has 20 s for all. None when they cannot be read: lsof or ss not run, ss failing, or the descriptors another
 *  account's. */
export function listeningSockets(deps: ListeningDeps): (pid: number) => Promise<readonly string[] | undefined> {
  let listed: ReturnType<ListeningDeps['run']> | undefined
  return async (pid) => {
    let paths: string[]
    if (deps.platform === 'darwin') {
      const { code, stdout } = await deps.run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-U', '-F', 'n'], SCREEN_BOUNDS.timeoutMs)
      // lsof exits 1 having printed nothing for a process with no unix socket, or with none at all.
      if (code === null) return undefined
      paths = stdout.split('\n').filter((line) => line.startsWith('n/')).map((line) => line.slice(1))
    } else {
      const ss = deps.platform === 'linux' ? deps.onPath('ss') : null
      const held = ss ? await deps.sockets(pid) : undefined
      if (!ss || held === undefined) return undefined
      if (held.length === 0) return []
      listed ??= deps.run(ss, ['-xlnH'], SCREEN_BOUNDS.timeoutMs)
      const { code, stdout } = await listed
      if (code !== 0) return undefined
      const inodes = new Set(held)
      paths = stdout.split('\n').flatMap((line) => {
        const row = SS_LISTENING.exec(line)
        return row && inodes.has(row[2]) ? [row[1]] : []
      })
    }
    return [...new Set(paths)].slice(0, LISTENING_MAX)
  }
}

/** A kitten in a folder the core looks in for tmux without a shell, else on macOS kitty.app's own. */
const installed = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined =>
  [...tmuxInstallDirectories(env, platform).map((dir) => join(dir, 'kitten')), ...(platform === 'darwin' ? [APP_KITTEN] : [])]
    .find((path) => binaryOnPath(path, env))

/** kitty's remote control as the core finds tmux (binaryFinder.ts): kitten on this process's PATH, else where the
 *  person's login shell finds it, else in a folder the core looks in, else on macOS kitty.app's own; else kitty on the
 *  PATH, as `kitty @` (an older kitty ships no kitten; `kitty +kitten @` fails on 0.32.2, RECORDED_KITTY.kittyAt). Under
 *  launchd or systemd the master's PATH holds no Homebrew folder and none of the person's own. None found is asked again
 *  once one is in one of those places. */
export function kittyFinder(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): () => Promise<TmuxPathOutcome> {
  return binaryFinder(async () => {
    if (binaryOnPath('kitten', env)) return { state: 'present' }
    const viaShell = await resolveViaLoginShell('kitten')
    if (viaShell) return { state: 'adopted', path: viaShell, from: 'login shell' }
    const atInstall = installed(env, platform)
    if (atInstall) return { state: 'adopted', path: atInstall, from: 'standard install location' }
    const kitty = resolveBinaryOnPath('kitty', env)
    return kitty ? { state: 'adopted', path: kitty, from: 'PATH' } : { state: 'absent', reason: 'kitty was not found' }
  }, () => binaryOnPath('kitten', env) || installed(env, platform) !== undefined || binaryOnPath('kitty', env))
}

/** The socket in its form, and its path when it has one; nothing out of form. Abstract sockets are Linux's alone. */
function socketOf(platform: NodeJS.Platform, listenOn: string): { listenOn: string; path?: string } | undefined {
  const path = PATH_SOCKET.exec(listenOn)?.[1]
  if (path) return { listenOn, path }
  return platform === 'linux' && ABSTRACT_SOCKET.test(listenOn) ? { listenOn } : undefined
}

/** A window found by its own process: its `--match`, and its socket, which has a path; none out of form. */
function byProcess(pane: Pane): { match: string; listenOn: string; path: string } | undefined {
  const parts = BY_PROCESS.exec(pane.id)
  const path = parts ? PATH_SOCKET.exec(parts[2])?.[1] : undefined
  return parts && path ? { match: `pid:${parts[1]}`, listenOn: parts[2], path } : undefined
}

// Another account's socket would take the dial's words to that account's kitty. An abstract socket has no owner to read,
// and once kitty is gone any account may take its name: a tap there costs a look, words would run at that account's
// prompt. So only a socket at a path that is this account's takes words.
const ours = (deps: KittyDeps, path: string | undefined): boolean => path === undefined || deps.socketOwner(path) === deps.uid

/** Words as send-text's Python escapes land them: as they are, on one line. */
const escaped = (words: string): string => words.replace(CONTROL, ' ').replaceAll('\\', '\\\\')

/** What `get-text --add-cursor` ends with: whether the cursor shows, its row and column from 1, its shape. */
const CURSOR = /\u001b\[\?25([hl])\u001b\[([0-9]{1,5});([0-9]{1,5})H(?:\u001b\[[?0-9 ]*[a-z])*\n?$/
/** A window's screen from `get-text --add-cursor --add-wrap-markers`' [text]: every row of it, the blank ones too. Without
 *  the marks a line that wraps is one long row, and each row below it is off from the cursor's: with them each row of the
 *  window ends in `\r`, the last one too, and a line's last in `\r\n`. kitty names no width without
 *  `ls`, which holds every window's environment (#4227): it is that of the widest rule, as Muse's are as wide as the
 *  window. An answer's letters say nothing of it: marks that join the letter before them take no cell. */
function shownOf(text: string): Shown | null {
  const cursor = CURSOR.exec(text)
  if (!cursor) return null
  const rows = text.slice(0, cursor.index).replace(/\r$/, '').split(/\r\n?|\n/)
  const rules = rows.map((row) => row.trimEnd()).filter((row) => /^─+$/.test(row))
  return { columns: Math.max(0, ...rules.map((rule) => rule.length)), rows,
    cursor: { row: Number(cursor[2]) - 1, column: Number(cursor[3]) - 1, shown: cursor[1] === 'h' } }
}

/** kitty's remote control where it was found; none when it was not. */
async function kittenOf(deps: KittyDeps): Promise<string | undefined> {
  const found = await deps.kitty()
  return found.state === 'absent' ? undefined : found.state === 'adopted' ? found.path : 'kitten'
}

/** One `@` command to the window's kitty where kitty was found; false when none was, [still] said no once it was found, or
 *  it did not exit 0. */
async function remote(deps: KittyDeps, listenOn: string, args: string[], still: () => boolean = () => true, within = RUN_TIMEOUT_MS): Promise<boolean> {
  const file = await kittenOf(deps)
  return file !== undefined && still() && (await deps.run(file, ['@', '--to', listenOn, ...args], within)).code === 0
}

export function createKittyAdapter(deps: KittyDeps): HostAdapter & BoxTerminal & Required<Pick<HostAdapter, 'type' | 'canType' | 'readScreen'>> & {
  /** Per socket (`listenOn`), which of [panes] on it is that kitty's focused window (its Pane.id), or null for none of
   *  them; undefined when any call failed or [signal] was aborted, after which no call starts. A refused socket has no
   *  entry and is not asked. */
  focusedWindows(panes: readonly Pane[], signal?: AbortSignal): Promise<Map<string, string | null> | undefined>
  /** Per process found, by its pid, its window by the window's own process, on the socket of the first of its makers
   *  that listens on one in form that is this account's; `no socket` when none does, `not read` when one of its makers
   *  was past KITTYS_ASKED_MAX. Each maker is asked once a call. */
  dialogPanes(found: readonly DialogFound[]): Promise<ReadonlyMap<number, Pane | DialogMiss>>
} {
  // Per window, the words being typed: two sends at once would mix in its prompt. Busy queues nothing.
  const sending = new Set<string>()
  let toldOff = false
  // The sockets whose focus read or screen read was refused or timed out, oldest first, each with its socket's identity then (null for
  // an abstract one). kitty 0.32.2 in password mode refused at once without asking the person
  // (RECORDED_KITTY.focusedMatch.password); a socket is still asked once a kitty start, so a refusing kitty is not asked
  // twice a second, and a prompt an unrecorded kitty version may show comes at most once a kitty start: until a new
  // socket is at its path, or, as an abstract socket has no file to tell, until a read has no pane on it. The poll's
  // FOCUS_FAILS_MAX so counts only the refused read: the later ones, with only refused sockets, answer an empty map, a
  // good read.
  const refused = new Map<string, string | null>()

  const windowOf = (pane: Pane): { own: boolean; id: string; listenOn: string; path?: string } | undefined => {
    const parts = PANE.exec(pane.id)
    const socket = parts && socketOf(deps.platform, parts[3])
    return socket ? { own: !parts[1], id: parts[2], ...socket } : undefined
  }
  const typable = (pane: Pane) => {
    const at = windowOf(pane)
    return at?.own && at.path !== undefined ? at : undefined
  }
  /** The window a tap names to kitty: by its id for a window a hook named, by its own process for one found so. */
  const matchOf = (pane: Pane): { match: string; listenOn: string; path?: string } | undefined => {
    const at = windowOf(pane)
    return at ? { match: `id:${at.id}`, listenOn: at.listenOn, path: at.path } : byProcess(pane)
  }
  // This machine's sockets when the caller gives none: lsof on macOS, ss on the PATH and /proc on Linux.
  const machine = (): ((pid: number) => Promise<readonly string[] | undefined>) => listeningSockets({
    run: (file, args, timeoutMs) => deps.run(file, args, timeoutMs), platform: deps.platform,
    onPath: (name) => resolveBinaryOnPath(name, process.env), sockets: procSockets,
  })

  const refuse = (listenOn: string, path: string | undefined, what: 'focus' | 'read') => {
    if (refused.size === FOCUS_CALLS_MAX) refused.delete(refused.keys().next().value!)
    refused.set(listenOn, path === undefined ? null : deps.socketId(path))
    deps.log(`[device] kitty · ${what} refused`)
  }
  /** Whether a socket at [path] is refused still: a new socket there is a new kitty, asked again. */
  const refusing = (listenOn: string, path: string): boolean => {
    if (!refused.has(listenOn)) return false
    if (deps.socketId(path) === refused.get(listenOn)) return true
    refused.delete(listenOn)
    return false
  }
  // `get-colors`, as its output is kitty's colour table, discarded: `ls` holds the windows' environment (#4227). Only
  // its exit code and, on exit 1, whether kitty found no such window are read. `state:focused` is each kitty's focused
  // window; `state:active` is each tab's active one and `state:focused_os_window` matched in no kitty of two
  // (RECORDED_KITTY.focusedMatch activeOfEveryTab, twoKittys). A call that ran and failed is a refusal; one with less
  // than FOCUS_CALL_MIN_MS left, or after the read's signal was aborted (its poll stopped), is not started and marks
  // nothing.
  type Read = { deadline: number; signal?: AbortSignal }
  const ask = async (file: string, socket: { listenOn: string; path?: string }, expr: string, read: Read):
  Promise<'match' | 'none' | 'failed'> => {
    const left = read.deadline - deps.now()
    if (left < FOCUS_CALL_MIN_MS || read.signal?.aborted) return 'failed'
    const { code, stderr } = await deps.run(file, ['@', '--to', socket.listenOn, 'get-colors', '--match', expr], left)
    if (code === 0) return 'match'
    if (code === 1 && stderr?.startsWith(NO_MATCH)) return 'none'
    refuse(socket.listenOn, socket.path, 'focus')
    return 'failed'
  }
  /** The first of [ids] asked alone that is the socket's kitty's focused window, in order; null when none is. */
  const firstFocused = async (file: string, socket: { listenOn: string; path?: string }, ids: readonly string[], read: Read):
  Promise<string | null | undefined> => {
    for (const id of ids) {
      const one = await ask(file, socket, `id:${id} and state:focused`, read)
      if (one !== 'none') return one === 'match' ? id : undefined
    }
    return null
  }
  /** Which of [ids] is the socket's kitty's focused window: the first alone, as focus mostly stays where it was, then
   *  from a third the rest in one `or` (kitty 0.32.2 takes parentheses, focusedMatch.orFocused), and on a match each
   *  alone, the last too: focus may have moved since. So a socket's n windows take n calls at most, and one more from
   *  the third. */
  const focusedOn = async (file: string, socket: { listenOn: string; path?: string }, ids: readonly string[], read: Read):
  Promise<string | null | undefined> => {
    const [first, ...rest] = ids
    const firstAsked = await firstFocused(file, socket, [first], read)
    if (firstAsked !== null) return firstAsked
    if (rest.length > 1) {
      const any = await ask(file, socket, `state:focused and (${rest.map((id) => `id:${id}`).join(' or ')})`, read)
      if (any !== 'match') return any === 'none' ? null : undefined
    }
    return firstFocused(file, socket, rest, read)
  }

  return {
    id: 'kitty',
    tap: 'before',
    bundle: APP_BUNDLES.kitty,
    paneOf(place: Place): Pane | undefined {
      if (deps.platform === 'win32') return undefined
      const id = place.hints.KITTY_WINDOW_ID
      if (!id || !WINDOW_ID.test(id)) return undefined
      const listenOn = place.hints.KITTY_LISTEN_ON
      if (listenOn === undefined) {
        // kitty sets no socket with remote control off, its default: the person turns it on in kitty.conf (docs/cli.md).
        if (!toldOff) deps.log('[device] kitty · remote control off')
        toldOff = true
        return undefined
      }
      if (!socketOf(deps.platform, listenOn)) return undefined
      // A multiplexer, a terminal or an editor started in a kitty window keeps its variables, and that window shows
      // whichever of their panes is in front, or a shell that runs what is typed: only a window kitty made the agent's
      // terminal for takes words. Any other only focuses.
      const windowId = `${id}@${listenOn}`
      return place.ptyOwner === 'kitty' ? { adapter: 'kitty', id: windowId } : { adapter: 'kitty', id: `${HELD}${windowId}`, held: true }
    },
    // Whether kitty is found is asked at the verb, and a tap that finds none brings its app forward.
    canFocus: (pane) => matchOf(pane) !== undefined,
    async focus(pane) {
      const at = matchOf(pane)
      return !!at && ours(deps, at.path) && await remote(deps, at.listenOn, ['focus-window', '--match', at.match])
    },
    // Only a window found by its own process is read: a window a hook named is a listed agent's, which is never read
    // (#5624). `get-text`'s default extent is the screen, and `--ansi` keeps the colours the screen readers read. A
    // refused or timed-out read marks its socket as a focus read does, so the look's back-off asks a kitty in password
    // mode once a kitty start; no window for the pid is kitty's answer, not a refusal.
    async readScreen(pane, bounds) {
      const at = byProcess(pane)
      const file = at && !refusing(at.listenOn, at.path) && ours(deps, at.path) ? await kittenOf(deps) : undefined
      if (!at || file === undefined) return null
      const { code, stdout, stderr } = await deps.run(file, ['@', '--to', at.listenOn, 'get-text', '--match', at.match, '--ansi'], bounds.timeoutMs)
      if (code === 0) return cutScreen(stdout, bounds)
      if (code !== 1 || !stderr?.startsWith(NO_MATCH)) refuse(at.listenOn, at.path, 'read')
      return null
    },
    async boxScreen(pane) {
      const at = byProcess(pane)
      const file = at && ours(deps, at.path) ? await kittenOf(deps) : undefined
      if (!at || file === undefined) return null
      const { code, stdout } = await deps.run(file, ['@', '--to', at.listenOn, 'get-text', '--match', at.match, '--add-cursor', '--add-wrap-markers'], SCREEN_BOUNDS.timeoutMs)
      return code === 0 ? shownOf(stdout) : null
    },
    async paste(pane, words, still) {
      const at = byProcess(pane)
      return !!at && ours(deps, at.path) && await remote(deps, at.listenOn,
        ['send-text', '--match', at.match, '--', `\\x1b[200~${escaped(words)}\\x1b[201~`], still)
    },
    async enter(pane, still) {
      const at = byProcess(pane)
      return !!at && ours(deps, at.path) && await remote(deps, at.listenOn, ['send-text', '--match', at.match, '--', '\\r'], still, ENTER_MS)
    },
    async dialogPanes(found) {
      // The windows of one kitty share its socket. A maker's paths come from its sockets, not a hook: each is held to the
      // form a hook's socket is, then to this account.
      const listening = deps.listening ?? machine()
      const sockets = new Map<number, string | undefined>()
      // Its socket; null past KITTYS_ASKED_MAX kittys this call.
      const listenedAt = async (maker: number): Promise<string | undefined | null> => {
        if (!sockets.has(maker)) {
          if (sockets.size === KITTYS_ASKED_MAX) return null
          const paths = await listening(maker)
          sockets.set(maker, paths?.find((path) => PATH_SOCKET.test(`unix:${path}`) && ours(deps, path)))
        }
        return sockets.get(maker)
      }
      const panes = new Map<number, Pane | DialogMiss>()
      for (const { pid, window, makers } of found) {
        // A maker not asked stops the walk: a kitty above it would be taken before the maker's own socket.
        let path: string | undefined | null
        for (const maker of makers) {
          path = await listenedAt(maker)
          if (path !== undefined) break
        }
        panes.set(pid, path === null ? 'not read' : path === undefined ? 'no socket' : { adapter: 'kitty', id: `pid:${window}@unix:${path}` })
      }
      return panes
    },
    canType: (pane) => typable(pane) !== undefined,
    async type(pane, text, _engine, atPrompt, session) {
      const at = typable(pane)
      if (text === '' || text.length > MAX_TEXT || !at || sending.has(pane.id) || !ours(deps, at.path)) return false
      sending.add(pane.id)
      try {
        // kitty reads Python escapes in send-text (RECORDED_KITTY.sendTextBackslash): each backslash doubled lands as
        // typed. `--` keeps words that start with a dash from being read as flags; Enter, sent on its own, submits them.
        // Enter is send-text's `\r` escape, not send-key, which goes to the active window whatever --match names
        // (RECORDED_KITTY.sendKeyOtherActive).
        const words = escaped(text)
        const send = (typed: string) =>
          remote(deps, at.listenOn, ['send-text', '--match', `id:${at.id}`, '--', typed], stillThere(session, atPrompt))
        return await send(words) && await send('\\r')
      } finally {
        sending.delete(pane.id)
      }
    },
    // kitty names no session: the source's hooks do.
    pins: true,
    async focusedWindows(panes, signal) {
      for (const [listenOn, id] of refused) {
        const path = PATH_SOCKET.exec(listenOn)?.[1]
        const restarted = path === undefined ? !panes.some((pane) => windowOf(pane)?.listenOn === listenOn) : deps.socketId(path) !== id
        if (restarted) refused.delete(listenOn)
      }
      // Only the agent's own windows: a held one shows whatever is in front of it. Per socket, in the caller's order.
      const sockets = new Map<string, { socket: { listenOn: string; path?: string }; ids: string[] }>()
      // The calls the panes taken can take (focusedOn): one each, and a socket's third brings its `or`.
      let calls = 0
      for (const pane of panes) {
        const at = windowOf(pane)
        if (!at?.own || refused.has(at.listenOn) || !ours(deps, at.path)) continue
        const cost = sockets.get(at.listenOn)?.ids.length === 2 ? 2 : 1
        if (calls + cost > FOCUS_CALLS_MAX) break
        const on = sockets.get(at.listenOn) ?? sockets.set(at.listenOn, { socket: at, ids: [] }).get(at.listenOn)!
        on.ids.push(at.id)
        calls += cost
      }
      const focused = new Map<string, string | null>()
      if (sockets.size === 0) return focused
      const file = await kittenOf(deps)
      if (file === undefined) return undefined
      const read = { deadline: deps.now() + FOCUS_READ_MS, signal }
      let failed = false
      // Each socket is asked, a refused one too, so one read finds every kitty that refuses.
      for (const [listenOn, { socket, ids }] of sockets) {
        const id = await focusedOn(file, socket, ids, read)
        if (id === undefined) failed = true
        else focused.set(listenOn, id === null ? null : `${id}@${listenOn}`)
      }
      return failed ? undefined : focused
    },
  }
}

/** The kitty window holding a multiplexer's client, by the client's process: a rest focuses it while kitty is in front,
 *  and a tap once kitty came forward. Windows' kitty has no remote control the hints name. */
export function createKittyTabAdapter(deps: KittyDeps & {
  front(): string | undefined; processes(): Promise<readonly ProcessName[]>
  /** The terminal a process runs on (readTtyName); none on none. */
  tty(pid: number): Promise<string | undefined> }):
HostAdapter & Required<Pick<HostAdapter, 'canShow' | 'show'>> {
  const tabOf = (pane: Pane): { pid: number; listenOn: string; path?: string } | undefined => {
    const parts = deps.platform === 'win32' ? null : TAB.exec(pane.id)
    const socket = parts && socketOf(deps.platform, parts[2])
    return socket ? { pid: Number(parts[1]), ...socket } : undefined
  }
  // kitty matches a window by its own process, kitty's child, never by one below it (RECORDED_KITTY
  // focusWindowPidDescendant): of the client and its parents, the one started by the kitty that made the client's
  // terminal. A kitty further up holds a terminal started from its window (an xterm, an Alacritty), whose window the
  // agent is not in. One table read a verb.
  const focus = async (pane: Pane): Promise<boolean> => {
    const at = tabOf(pane)
    if (!at || !ours(deps, at.path)) return false
    const rows = await deps.processes().catch(() => undefined)
    if (!rows) return false
    const maker = await readPtyMaker(at.pid, rows, deps.tty).catch(() => undefined)
    if (maker?.host !== 'kitty') return false
    const own = parentChain(at.pid, new Map(rows.map((p) => [p.pid, p]))).find((p) => p.ppid === maker.pid)
    return own !== undefined && await remote(deps, at.listenOn, ['focus-window', '--match', `pid:${own.pid}`])
  }
  return {
    id: 'kitty-tab',
    tap: 'after',
    paneOf(place: Place): Pane | undefined {
      const pid = place.outer?.app === 'kitty' ? place.outer.pid : undefined
      const listenOn = place.hints.KITTY_LISTEN_ON
      if (deps.platform === 'win32' || pid === undefined || !PID.test(String(pid)) || listenOn === undefined) return undefined
      return socketOf(deps.platform, listenOn) ? { adapter: 'kitty-tab', id: `${pid}@${listenOn}` } : undefined
    },
    canFocus: (pane) => tabOf(pane) !== undefined,
    canShow: (pane) => tabOf(pane) !== undefined && deps.front() === 'kitty',
    focus,
    show: async (pane): Promise<PaneSwitch> => (await focus(pane) ? 'ok' : 'failed'),
  }
}
