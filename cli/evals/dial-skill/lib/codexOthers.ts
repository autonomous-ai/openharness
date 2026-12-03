/**
 * The other Codex processes on this Mac, while a run holds a login: two that refresh it at once can end it. They are read
 * from the process list and waited for, and none is ever signalled.
 */
import { spawnSync } from 'node:child_process'
import { basename } from 'node:path'
import { Refused } from './codex.js'
import { seam, type Seam } from './codexSeam.js'

export interface Proc {
  pid: number
  ppid: number
  start: string
  /** The last part of the path ps has for it, which may hold spaces. */
  name: string
  /** A codex*'s whole path as ps has it: argv[0] as it was started, a symlink's own. None for any other process. */
  path?: string
  /** A codex*'s whole command line; '' for any other process, whose own is never asked for, and for one ps did not give. */
  command: string
  /** It is Orca's app itself, by the whole path ps has for it. */
  orca?: true
}

/** A `codex app-server` the person told the pass to go on beside, as it was when the pass began. */
export interface Ignored { pid: number; start: string; command: string }

export interface Clock { now(): number; sleep(ms: number): Promise<void> }

export const OTHERS_WAIT_MS = 600_000
const LOOK_EVERY_MS = 2_000

const PS_TIMEOUT_MS = 10_000
// A prompt may be in a command line, so what ps prints can pass Node's 1 MiB.
const PS_MAX_BYTES = 64 << 20

const ORCA = '/Applications/Orca.app/Contents/MacOS/Orca'

/** All a brief codex* is given: it prints and ends, and reads no login. */
const BRIEF = new Set(['--version', '-V', '--help', '-h'])

const LINE = /^ *(\d+) +(\d+) +(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}) +(.*)$/
const COMMAND = /^ *(\d+) (.*)$/
const STARTED = /^ *(\d+) +(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}) +(\S+)/

const CLOCK: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
}

/** Every process on this Mac, or a test's list. Throws rather than give a list a Codex could be missing from. */
export function readTable(from: Seam = seam): Proc[] {
  if (from.table) return from.table()
  const table = whole(LINE, ps('-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'comm=')).flatMap(([, pid, ppid, start, comm]): Proc[] => {
    // It has ended, and its parent has not asked how: it does nothing, and no signal reaches it.
    if (comm === '<defunct>') return []
    // ps puts the name in brackets where it cannot read how a process was started.
    const name = basename(comm!.replace(/^\((.*)\)$/, '$1'))
    const p: Proc = { pid: Number(pid), ppid: Number(ppid), start: start!, name, command: '', ...(comm === ORCA && { orca: true }) }
    return [isCodex(p) ? { ...p, path: comm! } : p]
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
  return table.flatMap((p) => !isCodex(p) ? [p] : ended(p) ? [] : [{ ...p, command: commands.get(p.pid) ?? '' }])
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
 *  codex* that its parents lead to it is another Codex. It runs some itself, its patches too, in its shell and sandbox. */
export function blocking(table: Proc[], ignored: Ignored[], own: Pick<Proc, 'pid' | 'start'> | null = null): Proc[] {
  const passed = new Set(table.filter((p) => ignored.some((i) => same(i, p) && i.command === p.command && p.name === 'codex')))
  const run = own && table.find((p) => same(own, p))
  return table.filter((p) => {
    // A child not ignored itself: someone works through it.
    if (passed.has(p)) return table.some((child) => child.ppid === p.pid && !passed.has(child))
    if (run && (p === run || (isCodex(p) && descends(table, p, run)))) return false
    // An ignored pid that is now another process blocks whatever its name is.
    return isCodex(p) || ignored.some((i) => i.pid === p.pid)
  })
}

/** Whether `p` is a codex* that Orca's app itself started: it starts one for a second or two now and then. One whose parent
 *  is anything under Orca is none, nor is one the person named, which has rules of its own. */
export function ofOrca(table: Proc[], p: Proc, ignored: Ignored[]): boolean {
  const [parent, ...more] = table.filter(({ pid }) => pid === p.ppid)
  if (!isCodex(p) || ignored.some((i) => i.pid === p.pid)) return false
  // A pid used again is no parent: it is on the list twice, or is younger than its child.
  return parent?.orca === true && more.length === 0 && startOf(parent) <= startOf(p)
}

/** Whether `p` is a codex* that only prints its version or help: Multica's daemon runs `codex --version` every 6 to 10 minutes,
 *  and each stopped a pass. Its command line is the path ps has for it, which may hold spaces, then those flags alone. A path
 *  is matched whole, not found in the line: `codex exec -- /x/codex --version` ends as a brief one does. */
export function isBrief({ path, command }: Proc): boolean {
  if (path === undefined || !basename(path).startsWith('codex') || !command.startsWith(`${path} `)) return false
  return command.slice(path.length + 1).split(' ').every((flag) => BRIEF.has(flag))
}

/** Waits until no other Codex runs, or throws. The list, and each ignored process with it, is read again at every look. */
export async function waitForOthers(
  ignored: Ignored[], out: (line: string) => void, clock: Clock = CLOCK, from: Seam = seam,
): Promise<void> {
  const until = clock.now() + (from.waitMs ?? OTHERS_WAIT_MS)
  const said = new Set<string>()
  for (;;) {
    const others = blocking(readTable(from), ignored)
    if (others.length === 0) return
    for (const { pid, start } of others) {
      if (said.has(`${pid} ${start}`)) continue
      said.add(`${pid} ${start}`)
      out(`waiting for Codex · pid ${pid} · up to 10 min`)
    }
    const left = until - clock.now()
    if (left <= 0) throw new Refused(6, `Codex still runs · pid ${others[0]!.pid}: pass stopped`)
    await clock.sleep(Math.min(LOOK_EVERY_MS, left))
  }
}

/** The commands a Codex runs, deepest first: what a person may end to stop it. Only what has no child, and never a codex*:
 *  a signal there can end a login. */
export function commandPids(table: Proc[], codex: number): number[] {
  const under = ({ pid }: Pick<Proc, 'pid'>): Proc[] => table.filter((p) => p.ppid === pid)
  const found: Proc[] = []
  // None is walked again: a pid used again can make a loop of parents.
  const next = (p: Pick<Proc, 'pid'>): Proc[] => under(p).filter((child) => !found.includes(child))
  for (let level = next({ pid: codex }); level.length > 0; level = level.flatMap(next)) found.unshift(...level)
  return found.filter((p) => !isCodex(p) && under(p).length === 0).map(({ pid }) => pid)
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
