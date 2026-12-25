/**
 * The other Codex processes on this Mac, while a run holds a login: two that refresh it at once can end it. They are read
 * from the process list and waited for while they are at work, and none is ever signalled. One whose home is none the login
 * is refreshed from cannot refresh it, and is passed by, as is one in the login's own folder, which shares it by the person's
 * choice, and one that is open and idle, which uses none of the login's limits (#6075).
 */
import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { Refused } from './codex.js'
import { seam, type Seam } from './codexSeam.js'

export interface Proc {
  pid: number
  ppid: number
  start: string
  /** The last part of the path ps has for it, which may hold spaces; for one that titled itself, the kernel's name for it. */
  name: string
  /** A codex*'s whole path as ps has it: argv[0] as it was started, a symlink's own. None for any other process. */
  path?: string
  /** A codex*'s whole command line; '' for any other process, whose own is never asked for, and for one ps did not give. */
  command: string
  /** It is Orca's app itself, by the whole path ps has for it. */
  orca?: true
  /** A codex*'s home as its environment names it: its CODEX_HOME, else its HOME's .codex. None where that cannot be told. */
  home?: string
  /** The CPU time it has taken, in ms, to the hundredth of a second ps gives. None on a test's list that does not say. */
  cpu?: number
}

/** Where a run's login is refreshed from: `homes`, by path (the eval's home, and on a stub the account's ~/.codex), and any
 *  home whose auth.json is `auth`, the login's real path (null on a stub). The login's own folder is none of them: a Codex
 *  there is passed by (homeFault). `out` says once of each codex* passed by, by its pid and start in `told`. */
export interface Login { homes: string[]; auth: string | null; out(line: string): void; told: Set<string> }

/** A `codex app-server` the person told the pass to go on beside, as it was when the pass began. */
export interface Ignored { pid: number; start: string; command: string }

export interface Clock { now(): number; sleep(ms: number): Promise<void> }

export const OTHERS_WAIT_MS = 600_000
const LOOK_EVERY_MS = 2_000
/** How long an open Codex is looked at before it is told idle or at work. */
export const WORK_LOOK_MS = 10_000
/** The most CPU an open Codex's processes take in WORK_LOOK_MS while it is idle. Measured by ps on 2026-12-24 on the eval's
 *  Mac, Codex 0.180.0 open and idle (two TUIs with their MCP servers and code-mode host, and a managed daemon's app-server),
 *  every 2 s for 41 minutes: at most 50 ms in any 10 s, and no more in 17 s. This is twice that, as ps gives each process's
 *  to the hundredth of a second. One at work takes more: its TUI draws its status line every 32 ms while a turn runs
 *  (tui/src/status_indicator_widget.rs), and a turn's commands run under it. */
export const IDLE_CPU_MS = 100
/** The Codex subcommands that run one task and end: none of them is open and idle. */
const TASKS = new Set(['exec', 'e', 'review'])
/** What the supervisor of Codex's managed daemon is given after its path. */
const SUPERVISOR = 'app-server daemon pid-update-loop'

const PS_TIMEOUT_MS = 10_000
// A prompt may be in a command line, so what ps prints can pass Node's 1 MiB.
const PS_MAX_BYTES = 64 << 20

const ORCA = '/Applications/Orca.app/Contents/MacOS/Orca'
/** The name of Harness's own daemon on this Mac. */
export const HARNESS = 'harnessd-edge'

/** All a brief codex* is given: it prints and ends, and reads no login. */
const BRIEF = new Set(['--version', '-V', '--help', '-h'])

const LINE = /^ *(\d+) +(\d+) +(\d+):(\d\d)\.(\d\d) +(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}) +(.*)$/
const COMMAND = /^ *(\d+) (.*)$/
const STARTED = /^ *(\d+) +(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}) +(\S+)/

const CLOCK: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
}

/** Every process on this Mac, or a test's list. Throws rather than give a list a Codex could be missing from. */
export function readTable(from: Seam = seam): Proc[] {
  if (from.table) return from.table()
  const all = ps('-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'cputime=', '-o', 'lstart=', '-o', 'comm=')
  const rows = whole(LINE, all).flatMap(([, pid, ppid, minutes, seconds, hundredths, start, comm]): [Proc, string][] => {
    // It has ended, and its parent has not asked how: it does nothing, and no signal reaches it.
    if (comm === '<defunct>') return []
    // ps puts the name in brackets where it cannot read how a process was started.
    const name = basename(comm!.replace(/^\((.*)\)$/, '$1'))
    const cpu = (Number(minutes) * 60 + Number(seconds)) * 1000 + Number(hundredths) * 10
    return [[{ pid: Number(pid), ppid: Number(ppid), start: start!, name, command: '', cpu, ...(comm === ORCA && { orca: true }) }, comm!]]
  })
  // ps gives a process's title for its path: npm's is its command line, and one that ended in a spec named codex* stopped a
  // pass as another Codex (pid 71336). A title holds spaces, so where a codex*'s path does, the kernel's name for it says.
  const kernel = kernelNames(rows.flatMap(([p, comm]) => isCodex(p) && comm.includes(' ') ? [p.pid] : []))
  const table = rows.map(([p, comm]): Proc => {
    const named = kernel.get(p.pid)
    const q = named === undefined || named.startsWith('codex') ? p : { ...p, name: named }
    return isCodex(q) ? { ...q, path: comm } : q
  })
  const codex = table.filter(isCodex)
  if (codex.length === 0) return table
  // Asked of these alone: any other's command line may hold a secret. This process is asked too, so a whole answer is known.
  let lines: RegExpExecArray[] = []
  try {
    lines = whole(COMMAND, ps('-p', `${codex.map(({ pid }) => pid).join()},${process.pid}`, '-o', 'pid=', '-o', 'args='))
  } catch {
    // Each Codex is kept with no command line, and blocks.
  }
  const commands = new Map(lines.map(([, pid, command]) => [Number(pid), command!]))
  // One that a whole answer has not, or has ended, ended between the two reads: a brief one often does.
  const ended = (p: Proc): boolean => lines.length > 0 && (commands.get(p.pid) ?? '<defunct>') === '<defunct>'
  const read = table.flatMap((p) => !isCodex(p) ? [p] : ended(p) ? [] : [{ ...p, command: commands.get(p.pid) ?? '' }])
  const homes = homesOf(read.filter((p) => isCodex(p) && p.command !== ''))
  return read.map((p) => homes.has(p.pid) ? { ...p, home: homes.get(p.pid)! } : p)
}

/** The kernel's name for each of these, by its pid: the start of the name of the file it runs, which no title changes. None
 *  where it cannot be read, and each stays as ps named it. */
function kernelNames(pids: number[]): Map<number, string> {
  if (pids.length === 0) return new Map()
  try {
    const lines = whole(COMMAND, ps('-p', `${pids.join()},${process.pid}`, '-o', 'pid=', '-o', 'ucomm='))
    return new Map(lines.flatMap(([, pid, name]) => pids.includes(Number(pid)) ? [[Number(pid), name!.trimEnd()] as const] : []))
  } catch {
    return new Map()
  }
}

/** The home each of these Codex has, by its pid, from its environment, which ps -E prints after its command line. Asked of
 *  these alone, as their command lines are: another's environment may hold a secret. Nothing of it is kept but the home. */
function homesOf(codex: Proc[]): Map<number, string> {
  if (codex.length === 0) return new Map()
  let lines: RegExpExecArray[] = []
  try {
    lines = whole(COMMAND, ps('-E', '-p', `${codex.map(({ pid }) => pid).join()},${process.pid}`, '-o', 'pid=', '-o', 'args='))
  } catch {
    // Each is kept with no home, and blocks.
  }
  const printed = new Map(lines.map(([, pid, line]) => [Number(pid), line!]))
  return new Map(codex.flatMap(({ pid, command }) => {
    const home = homeIn(printed.get(pid), command)
    return home === undefined ? [] : [[pid, home] as const]
  }))
}

/** CODEX_HOME, else HOME's .codex, as Codex takes its home, from an environment as ps prints it after `command`: each name=
 *  begins a variable, whose value runs to the next, spaces and all. A name is any but a space and =: one with a dash, or a
 *  function bash exported, was read into the value before it, a folder that is not there. None where it is not after that
 *  command line, where a name is there twice (a value may hold another), or where ps wrote a character as an escape: that
 *  path is not the folder's. */
function homeIn(printed: string | undefined, command: string): string | undefined {
  if (printed === undefined || !printed.startsWith(`${command} `)) return undefined
  const values = (name: string): string[] => printed.slice(command.length + 1).split(/ (?=[^ =]+=)/)
    .flatMap((one) => one.startsWith(`${name}=`) ? [one.slice(name.length + 1)] : [])
  const [codexHome, home] = [values('CODEX_HOME'), values('HOME')]
  const at = codexHome.length > 1 ? undefined : codexHome[0] || (home.length === 1 && home[0] ? join(home[0], '.codex') : undefined)
  return at?.includes('\\') ? undefined : at
}

/** When the process that has this pid was started, or null: nobody has it, or it has ended. Asked of it alone. Throws where that
 *  cannot be told: one that may run has not ended. */
export function startedAt(pid: number): string | null {
  const lines = whole(STARTED, ps('-p', `${process.pid},${pid}`, '-o', 'pid=', '-o', 'lstart=', '-o', 'stat='))
  const [, , start, stat] = lines.find(([, one]) => Number(one) === pid) ?? []
  return start !== undefined && !stat!.startsWith('Z') ? start : null
}

/** What ps printed, each line by its columns. This process is on any whole answer. */
function whole(columns: RegExp, printed: string[]): RegExpExecArray[] {
  const lines = printed.map((line) => columns.exec(line))
  if (!lines.every((line) => line !== null) || !lines.some(([, pid]) => Number(pid) === process.pid)) {
    throw new Refused(6, 'the process list cannot be read')
  }
  return lines
}

/** What ps prints, line by line: nothing when it fails. A start is compared across passes, so it is asked for in one
 *  language and one zone. */
function ps(...args: string[]): string[] {
  const { status, stdout } = spawnSync('/bin/ps', ['-ww', ...args], {
    encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: PS_TIMEOUT_MS, maxBuffer: PS_MAX_BYTES,
  })
  return status === 0 ? stdout.split('\n').filter(Boolean) : []
}

/** Pins what --codex-ignore-pid names. No command line is shown: it may hold a secret. */
export function pinIgnored(pids: number[], table: Proc[]): Ignored[] {
  return pids.map((pid) => {
    const server = table.find((p) => p.pid === pid)
    if (server?.name !== 'codex' || !server.command.split(' ').includes('app-server')) {
      throw new Refused(2, `pid ${pid} is no codex app-server`)
    }
    return { pid, start: server.start, command: server.command }
  })
}

/** The processes no run that holds a login may start beside. `own` is the run's Codex, while one runs: neither it nor a
 *  codex* that its parents lead to it is another Codex. It runs some itself, its patches too, in its shell and sandbox. With
 *  the `login`, a codex* blocks where its home is one of `homes`, links the login though it is none of them, or cannot be
 *  told; any other is passed by, and said so of, the login's own folder too though it holds the login. */
export function blocking(table: Proc[], ignored: Ignored[], own: Pick<Proc, 'pid' | 'start'> | null = null, login: Login | null = null): Proc[] {
  const passed = new Set(table.filter((p) => ignored.some((i) => same(i, p) && i.command === p.command && p.name === 'codex')))
  const run = own && table.find((p) => same(own, p))
  return table.filter((p) => {
    // A child not ignored itself: someone works through it.
    if (passed.has(p)) return table.some((child) => child.ppid === p.pid && !passed.has(child))
    if (run && (p === run || (isCodex(p) && descends(table, p, run)))) return false
    // An ignored pid that is now another process blocks whatever its name is, and whatever its home.
    if (ignored.some((i) => i.pid === p.pid)) return true
    const elsewhere = login && isCodex(p) ? homeFault(p, login) : null
    if (elsewhere !== null) tell(login!, p, `Codex passed by · pid ${p.pid} · ${p.path ?? p.name} · ${elsewhere}`)
    return isCodex(p) && elsewhere === null
  })
}

/** Why a codex* is passed by, or null: its home is one of the login's, holds the login, or is not known. A spec's stand-in for
 *  Codex, its home a temp folder, stopped a pass (pid 46310). One whose home is the login's own folder shares the login by the
 *  person's choice: the climb runs on the account's own, which its Codex app, the daemon's usage read and the person's
 *  sessions use too (#5468). */
function homeFault({ home }: Proc, { homes, auth }: Login): string | null {
  if (home === undefined || !isAbsolute(home) || homes.some((one) => sameFolder(home, one))) return null
  if (auth !== null && sameFolder(home, dirname(auth))) return `its home is the login's folder, ${home}`
  return holds(home, auth) ? null : `its home is ${home}`
}

/** Whether the home's auth.json is the login: each pass, probe and check has a home of its own that links it. Where that
 *  cannot be told, it is. */
function holds(home: string, auth: string | null): boolean {
  if (auth === null) return false
  try {
    const [x, y] = [join(home, 'auth.json'), auth].map((path) => statSync(path, { throwIfNoEntry: false }))
    return x !== undefined && (y === undefined || (x.dev === y.dev && x.ino === y.ino))
  } catch {
    return true
  }
}

/** Whether two paths are one folder, through links and second names. Where one is not there they are told by their paths:
 *  Codex makes its home. Where one cannot be looked at they are the same. */
function sameFolder(a: string, b: string): boolean {
  let stats
  try {
    stats = [a, b].map((path) => statSync(path, { throwIfNoEntry: false }))
  } catch {
    return true
  }
  const [x, y] = stats
  return x && y ? x.dev === y.dev && x.ino === y.ino : resolve(a) === resolve(b)
}

/** Says this line of a codex* passed by, once: by its pid and start in `told`. */
export function tell(login: Login, p: Proc, line: string): void {
  if (login.told.has(`${p.pid} ${p.start}`)) return
  login.told.add(`${p.pid} ${p.start}`)
  login.out(line)
}

/** Whether `p` is a codex* that Orca's app itself started: it starts one for a second or two now and then. One whose parent
 *  is anything under Orca is none, nor is one the person named, which has rules of its own. */
export function ofOrca(table: Proc[], p: Proc, ignored: Ignored[]): boolean {
  return startedBy(table, p, ignored, (parent) => parent.orca === true)
}

/** Whether `p` is a codex* that Harness's own daemon on this Mac started, by the daemon's name alone: its usage read runs one
 *  for a moment in the account's own login, which it shares by the person's choice, as the terminal app does (#5468). It is
 *  passed by only within the daemon's own bound on it (codexExec.ts HARNESS_MS): one that lives on is another Codex. */
export function ofHarness(table: Proc[], p: Proc, ignored: Ignored[]): boolean {
  return startedBy(table, p, ignored, ({ name }) => name === HARNESS)
}

/** Whether `p` is a codex* whose parent is the one `is` says, and not one the person named. */
function startedBy(table: Proc[], p: Proc, ignored: Ignored[], is: (parent: Proc) => boolean): boolean {
  const [parent, ...more] = table.filter(({ pid }) => pid === p.ppid)
  if (!isCodex(p) || ignored.some((i) => i.pid === p.pid)) return false
  // A pid used again is no parent: it is on the list twice, or is younger than its child.
  return parent !== undefined && is(parent) && more.length === 0 && startOf(parent) <= startOf(p)
}

/** Whether `p` is a codex* that only prints its version or help: Multica's daemon runs `codex --version` every 6 to 10 minutes,
 *  and each stopped a pass. Its command line is the path ps has for it, which may hold spaces, then those flags alone. A path
 *  is matched whole, not found in the line: `codex exec -- /x/codex --version` ends as a brief one does. */
export function isBrief({ path, command }: Proc): boolean {
  if (path === undefined || !basename(path).startsWith('codex') || !command.startsWith(`${path} `)) return false
  return command.slice(path.length + 1).split(' ').every((flag) => BRIEF.has(flag))
}

/** Waits until no other Codex is at work, or throws. One that is open and idle is passed by, and said so of once: the wait is
 *  for one login's limits, and an idle Codex uses none of them. The list, and each ignored process with it, is read again at
 *  every look, and kept in `looks`, which a runner keeps across its runs. */
export async function waitForOthers(
  ignored: Ignored[], out: (line: string) => void, login: Login | null = null, looks: Looks = new Looks(), from: Seam = seam,
): Promise<void> {
  const { clock } = looks
  const until = clock.now() + (from.waitMs ?? OTHERS_WAIT_MS)
  const said = new Set<string>()
  for (;;) {
    const table = readTable(from)
    const before = looks.since(table)
    const others = blocking(table, ignored, null, login).map((p) => ({ p, work: atWork(p, before, table, ignored) }))
    if (others.every(({ work }) => work === false)) {
      const told = login ?? { homes: [], auth: null, out, told: new Set<string>() }
      for (const { p } of others) tell(told, p, `Codex passed by · pid ${p.pid} · ${p.path ?? p.name} · open and idle`)
      return
    }
    // One whose work cannot be told yet is waited for with no word: it is told in WORK_LOOK_MS.
    for (const { p: { pid, start }, work } of others) {
      if (work !== true || said.has(`${pid} ${start}`)) continue
      said.add(`${pid} ${start}`)
      out(`waiting for Codex · pid ${pid} · up to 10 min`)
    }
    const left = until - clock.now()
    if (left <= 0) {
      const { p } = others.find(({ work }) => work === true) ?? others.find(({ work }) => work === null)!
      throw new Refused(6, `Codex still runs · pid ${p.pid}: pass stopped`)
    }
    await clock.sleep(Math.min(LOOK_EVERY_MS, left))
  }
}

/** The lists read lately, each with when it was read: what a Codex took since one WORK_LOOK_MS old tells whether it is at
 *  work. A runner keeps them across its runs, so the wait before a run goes on at once beside one the looks of the run before
 *  saw idle. */
export class Looks {
  readonly clock: Clock
  #lists: { at: number; table: Proc[] }[] = []

  constructor(clock: Clock = CLOCK) {
    this.clock = clock
  }

  /** Keeps `table`, read now, and gives the newest list that is WORK_LOOK_MS old, or null: none older than twice that is kept,
   *  as what a Codex did before then says nothing of now. */
  since(table: Proc[]): Proc[] | null {
    const now = this.clock.now()
    this.#lists = this.#lists.filter(({ at }) => now - at < 2 * WORK_LOOK_MS)
    const before = this.#lists.filter(({ at }) => now - at >= WORK_LOOK_MS).at(-1)?.table ?? null
    this.#lists.push({ at: now, table })
    return before
  }
}

/** Whether a codex* that blocks is at work, or null where that cannot be told yet: it and every process under it took more
 *  than IDLE_CPU_MS since `before`, the list Looks gives, one that came under it since counting whole. One that `before` has
 *  not came since: a Codex reads its login as it starts. One that runs a single task is at work whatever its CPU, as is an
 *  ignored one that blocks, which is in use or another process by now, and one whose CPU or command line ps did not give. */
export function atWork(p: Proc, before: Proc[] | null, table: Proc[], ignored: Ignored[]): boolean | null {
  const tree = [p, ...below(table, p.pid).filter((q) => q !== p)]
  if (ignored.some(({ pid }) => pid === p.pid) || p.command === '' || isTask(p) || tree.some(({ cpu }) => cpu === undefined)) return true
  // It reads no login, and checks for an update of Codex every hour, with a shell of its own: 390 ms in 2 s, seen at 04:20 UTC
  // on 2026-12-24 (app-server-daemon/src/update_loop.rs). Its app-server, which runs the TUIs' sessions, is told by its own.
  if (argsOf(p)?.startsWith(SUPERVISOR) === true) return false
  if (before === null) return null
  if (!before.some((q) => same(q, p))) return true
  const took = tree.reduce((sum, q) => sum + q.cpu! - (before.find((b) => same(b, q))?.cpu ?? 0), 0)
  return took > IDLE_CPU_MS
}

/** Whether `p` is a codex* that runs one task and ends, by the word after its path. */
function isTask(p: Proc): boolean {
  return TASKS.has(argsOf(p)?.split(' ')[0] ?? '')
}

/** What a codex* was given, after the path ps has for it, which may hold spaces; undefined where its line does not start so. */
function argsOf({ path, command }: Proc): string | undefined {
  return path !== undefined && command.startsWith(`${path} `) ? command.slice(path.length + 1) : undefined
}

/** The commands a Codex runs, deepest first: what a person may end to stop it. Only what has no child, and never a codex*:
 *  a signal there can end a login. */
export function commandPids(table: Proc[], codex: number): number[] {
  return below(table, codex).filter((p) => !isCodex(p) && !table.some(({ ppid }) => ppid === p.pid)).map(({ pid }) => pid)
}

/** Every process under `pid`, deepest first. */
function below(table: Proc[], pid: number): Proc[] {
  const found: Proc[] = []
  // None is walked again: a pid used again can make a loop of parents.
  const next = (p: Pick<Proc, 'pid'>): Proc[] => table.filter((child) => child.ppid === p.pid && !found.includes(child))
  for (let level = next({ pid }); level.length > 0; level = level.flatMap(next)) found.unshift(...level)
  return found
}

/** Whether the parents of `p` lead to `to`. One that is not on the list, or that was passed before, leads nowhere. */
function descends(table: Proc[], p: Proc, to: Proc): boolean {
  const parents = new Map(table.map(({ pid, ppid }) => [pid, ppid]))
  let at: number | undefined = p.ppid
  while (at !== undefined && at !== to.pid) {
    const next = parents.get(at)
    parents.delete(at)
    at = next
  }
  return at !== undefined
}

/** NaN, which is neither before nor after, where it cannot be read. */
export function startOf({ start }: Pick<Proc, 'start'>): number {
  return Date.parse(`${start} UTC`)
}

function isCodex(p: Proc): boolean {
  return p.name.startsWith('codex')
}

/** The same process: a pid alone may be another's by now. */
function same(a: Pick<Proc, 'pid' | 'start'>, b: Pick<Proc, 'pid' | 'start'>): boolean {
  return a.pid === b.pid && a.start === b.start
}
