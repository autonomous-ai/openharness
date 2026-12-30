/**
 * Processes a test starts, and the guarantee that none of them outlives it.
 *
 * Why: src/cliCommand.spec.ts ran `harness start` through tsx and waited for it to exit. When a run
 * did not exit (a start that booted a daemon instead of refusing), the test timed out, nothing killed
 * the run, and the next one did the same: twelve `cli.ts start` processes were found orphaned nine hours
 * later, one spinning a CPU core at 98%. Killing the direct child was never enough either: tsx runs the
 * CLI in a child of its own, and a dev-mode start becomes the daemon, with children of its own.
 *
 * So every run starts as the leader of a process group of its own (`detached`), and teardown ends the
 * whole group: SIGTERM, then SIGKILL for whatever is still there. It also ends what left the group:
 * descendants that were still linked to a run when teardown looked, the daemon a run's pid file names
 * and what descends from it, and a tmux server under the run's throwaway root (tmux daemonizes into a
 * session of its own). What teardown had to end is reported: a run the test expected to finish that
 * left a process behind is a leak, and the caller fails the test with it.
 *
 * Of the machine's processes, each one's pid, parent and group alone are read (processTable): a test's own are
 * found as a tree from its own (processTree), and only they are asked anything more, by pid. The person's own
 * processes run on the same computer (PM, 2026-11-23).
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export interface Run {
  readonly child: ChildProcess
  /** The process group: the run's own pid, since it leads one. */
  readonly pgid: number
  /** The throwaway root it runs under; its pid file and tmux socket are found there. */
  readonly root: string
  readonly label: string
  /** Its pid file as it was just before the run started, null when there was none: a file still as it was is the
   *  test's own, not the run's. */
  readonly pidFileBefore: PidFileSeen | null
  /** When its own process started, ms, as `ps` gives it (NaN when unread): what its daemon's start is measured from. */
  readonly leaderStarted: number
  /** Settles when the run's own process has exited, with its status. */
  readonly exited: Promise<number | null>
  stdout: string
  stderr: string
}

export interface ProcessRow { pid: number; ppid: number; pgid: number }
/** A process of the test's own tree, with its command line. */
export interface NamedRow extends ProcessRow { command: string }

/** Every process on the machine, by its pid, its parent and its group alone (the same columns on macOS and Linux). */
export function processTable(): ProcessRow[] {
  const text = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 10_000 })
  return text.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]) }] : []
  })
}

/**
 * [roots] and what descends from them in [table], in the table's order: each one's children, and every member of a
 * group one of them leads, which stays the test's once its parent is gone and launchd has it. Never pid 1.
 */
export function processTree(table: readonly ProcessRow[], roots: Iterable<number>): ProcessRow[] {
  const tree = new Set([...roots].filter((pid) => pid > 1))
  for (let grew = true; grew;) {
    grew = false
    const leaders = new Set(table.filter((row) => tree.has(row.pid) && row.pid === row.pgid).map((row) => row.pid))
    for (const row of table) {
      if (row.pid > 1 && !tree.has(row.pid) && (tree.has(row.ppid) || leaders.has(row.pgid))) { tree.add(row.pid); grew = true }
    }
  }
  return table.filter((row) => tree.has(row.pid))
}

/** The lines `ps -p` prints of [columns] for each of [pids] still running, never of a process not asked of, and whether
 *  the read itself failed: ps could not start, ran out of time or was killed, or refused it, saying why. */
function psRead(pids: readonly number[], columns: string): { lines: string[]; failed: boolean } {
  if (pids.length === 0) return { lines: [], failed: false }
  // It exits 1 once none of them runs, saying nothing: what it printed is read whatever its status. C's dates, so every
  // read prints a start alike and Date reads it.
  // Asked for two or more, macOS's ps goes through every pid there can be: 0.9 s of a core each time, and on a busy Mac up to these ten
  // seconds, in which nothing else in the test's process went on (26.5.1, 2026-12-30). One takes it 5 ms: each is asked for by itself.
  const all = (process.platform === 'darwin' ? pids.map(String) : [pids.join(',')]).map((some) => spawnSync('ps', ['-ww', '-o', columns, '-p', some],
    { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 64 * 1024 * 1024, timeout: 10_000 }))
  return {
    lines: all.flatMap(({ stdout }) => String(stdout ?? '').split('\n')),
    failed: all.some(({ status, stderr }) => status === null || (status !== 0 && String(stderr ?? '').trim() !== '')),
  }
}

const psLines = (pids: readonly number[], columns: string): string[] => psRead(pids, columns).lines

/** The field after the pid on each of [lines], by pid. */
const fieldsOf = (lines: readonly string[]): Map<number, string> => new Map(lines.flatMap((line) => {
  const match = /^\s*(\d+)\s+(.*?)\s*$/.exec(line)
  return match ? [[Number(match[1]), match[2]!] as const] : []
}))

/** [field] of each of [pids] still running, by pid, as `ps -p` prints it. */
const psOf = (pids: readonly number[], field: 'command' | 'comm' | 'lstart' | 'tpgid'): Map<number, string> =>
  fieldsOf(psLines(pids, `pid=,${field}=`))

/** The command line of each of [pids], processes of the test's own tree. */
export const commandLines = (pids: readonly number[]): Map<number, string> => psOf(pids, 'command')
/** The path each of [pids], processes of the test's own tree, was started from (macOS's `comm`; Linux's is its name). */
export const comms = (pids: readonly number[]): Map<number, string> => psOf(pids, 'comm')
/** When each of [pids] started, to the second: what tells a process the test saw from one given its pid later. */
export const startTimes = (pids: readonly number[]): Map<number, string> => psOf(pids, 'lstart')
/** The process group in the foreground of the terminal of each of [pids], processes of the test's own: 0 or -1 for none. */
export const foregroundGroups = (pids: readonly number[]): Map<number, string> => psOf(pids, 'tpgid')

/** A process as one `ps -p` read gives it: its group, its account, its start to the second, its command line. */
export interface Identity { pid: number; pgid: number; uid: number; started: string; command: string }

/** Each of [pids] still running, as one read gives it, so every field is of the same process: what a pid a Codex pid file
 *  names is judged by (rootProcesses.ts codexDaemons). */
export function identities(pids: readonly number[]): Identity[] {
  return psLines(pids, 'pid=,pgid=,uid=,lstart=,command=').flatMap((line) => {
    // C's start is five words: `Mon Nov 23 10:00:03 2026`.
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*?)\s*$/.exec(line)
    return match ? [{ pid: Number(match[1]), pgid: Number(match[2]), uid: Number(match[3]), started: match[4]!, command: match[5]! }] : []
  })
}

/** [roots]'s tree now (processTree), each process with its command line; one gone meanwhile is left out. */
export function namedTree(roots: Iterable<number>, table: readonly ProcessRow[] = processTable()): NamedRow[] {
  const tree = processTree(table, roots)
  const commands = commandLines(tree.map((row) => row.pid))
  return tree.flatMap((row) => {
    const command = commands.get(row.pid)
    return command === undefined ? [] : [{ ...row, command }]
  })
}

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** One tmux command on a given server, its output trimmed: isolatedTmux's `run`, or a test's own call naming its socket. */
export type TmuxCall = (...args: string[]) => Promise<string>

/** The pid of each pane still running on the server [tmux] reaches; none when no server answers. Read before
 *  kill-server, which takes the list with it. A pane kept after its process exited (remain-on-exit) still has that
 *  process's pid, which may be any process's by now: never waited on. */
export async function panePids(tmux: TmuxCall): Promise<number[]> {
  const listed = await tmux('list-panes', '-a', '-F', '#{pane_dead} #{pane_pid}').catch(() => '')
  return listed.split('\n').flatMap((line) => {
    const [dead, pid] = line.split(' ').map(Number)
    return dead === 0 && Number.isSafeInteger(pid) && pid! > 1 ? [pid!] : []
  })
}

/** `pid <n> <its command line>`, for a report, of the test's own [pids]. */
const described = (pids: readonly number[]): string[] => {
  const commands = commandLines(pids)
  return pids.map((pid) => `pid ${pid} ${(commands.get(pid) ?? '').slice(0, 160)}`)
}

/** How long panes get to end after kill-server. A zsh writing its history ends within milliseconds on a quiet Mac; the
 *  removal's own retries (removeRoot.ts, about half a second) were not enough under load (#5028). */
export const PANES_END_MS = 5_000

/** A zombie's state, or Linux's for one its parent is reaping: X, x on older kernels (lib/processEvidence.ts). macOS's
 *  first letter is never an X. */
const ENDED_STATE = /^[ZXx]/

/** Those of [pids] still running: alive by kill -0, then printed by one `ps` read, for the pids kill -0 keeps, with a
 *  state other than a zombie's or a dead one's. A zombie has exited, yet answers kill -0 until its parent reaps it, and in
 *  a container with no init (the Codex hook trust workflow's, whose pid 1 is the npx that runs vitest) nobody ever does
 *  (#5584). A pid ps does not print, or shows dead, has ended, whatever kill -0 said: it was reaped between the two, and
 *  counted as running it failed a teardown that had already seen it end (#5629). Only when the read itself failed does a
 *  pid keep kill -0's answer. */
export function running(pids: readonly number[]): number[] {
  const live = pids.filter(alive)
  const read = psRead(live, 'pid=,stat=')
  const states = fieldsOf(read.lines)
  return live.filter((pid) => {
    const state = states.get(pid)
    return state === undefined ? read.failed : !ENDED_STATE.test(state)
  })
}

/**
 * Returns once every one of [pids] has ended, and fails naming those still running after PANES_END_MS. kill-server
 * returns before its panes' processes have exited, and a zsh among them writes its history into its home as it ends: a
 * removal of that home meanwhile lost with ENOTEMPTY, failing a passing test in its teardown (#5028). A zombie counts as
 * ended: it has exited, so it writes nothing more (#5584). So does a pid reaped while it is checked: once ended, a pane
 * never counts as running again on the check after (#5629).
 */
export async function panesEnded(pids: readonly number[]): Promise<void> {
  const deadline = Date.now() + PANES_END_MS
  while (running(pids).length && Date.now() < deadline) await sleep(50)
  const left = running(pids)
  if (left.length) throw new Error(`tmux panes still running ${PANES_END_MS} ms after kill-server: ${described(left).join('; ')}`)
}

/** kill-server on the server [tmux] reaches, returning once its panes' processes have ended (panesEnded): only then is
 *  a folder they write into safe to remove. */
export async function killServer(tmux: TmuxCall): Promise<void> {
  const pids = await panePids(tmux)
  await tmux('kill-server').catch(() => { /* already gone */ })
  await panesEnded(pids)
}

export class SpawnedRuns {
  private readonly runs: Run[] = []
  /** Runs the test ended or left running on purpose: what teardown finds of them is not a leak. */
  private readonly expected = new Set<Run>()

  /** Start `node [argv]` as the leader of a new process group, under [root]. */
  start(root: string, argv: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string; label?: string } = {}): Run {
    const pidFileBefore = pidFileOf(root)
    const child = spawn(process.execPath, argv, { cwd: options.cwd, env: options.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    // Read before returning to the event loop: Node cannot have reaped the child yet, so `ps` still lists it.
    const leaderStarted = child.pid === undefined ? Number.NaN : Date.parse(startTimes([child.pid]).get(child.pid) ?? '')
    const run: Run = {
      child, pgid: child.pid ?? -1, root, label: options.label ?? argv.join(' ').slice(0, 120), pidFileBefore, leaderStarted,
      exited: new Promise((resolve) => child.once('exit', (code) => resolve(code))),
      stdout: '', stderr: '',
    }
    child.stdout?.on('data', (chunk: Buffer) => { run.stdout += chunk.toString() })
    child.stderr?.on('data', (chunk: Buffer) => { run.stderr += chunk.toString() })
    child.once('error', () => { /* reported through `exited` never settling: teardown still ends the group */ })
    this.runs.push(run)
    return run
  }

  /**
   * Start a run and wait for it to finish and close its output, at most [ms]. One that has not by then
   * is ended, group and all, and reported as `timedOut`: a hang is a failing assertion here, never a
   * process left for the machine.
   */
  async complete(root: string, argv: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string; label?: string; ms?: number } = {}) {
    const run = this.start(root, argv, options)
    const closed = new Promise<number | null>((resolve) => run.child.once('close', (code) => resolve(code)))
    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), options.ms ?? 15_000) })
    const outcome = await Promise.race([closed, deadline])
    clearTimeout(timer)
    if (outcome === 'timeout') {
      await this.end(run)
      return { status: null, stdout: run.stdout, stderr: run.stderr, timedOut: true, run }
    }
    return { status: outcome, stdout: run.stdout, stderr: run.stderr, timedOut: false, run }
  }

  /** The processes that belong to [run] now: its group, the daemon its pid file names, and what descends from them. */
  belonging(run: Run, table: ProcessRow[] = processTable()): ProcessRow[] {
    const roots = groupIsOurs(run, table) ? table.filter((row) => row.pgid === run.pgid).map((row) => row.pid) : []
    const daemon = daemonOf(run, table)
    if (daemon !== undefined) roots.push(daemon)
    const spared = new Set([process.pid, process.ppid, 1])
    return processTree(table, roots).filter((row) => !spared.has(row.pid))
  }

  /** End [run] now, everything that belongs to it, and count nothing of it as a leak. */
  async end(run: Run): Promise<void> {
    this.expected.add(run)
    await this.terminate([run])
  }

  /**
   * Teardown: end every run and what belongs to it. Returns what was found alive of runs the test did
   * not end itself (`leftBehind`), and anything that would not die (`survivors`).
   */
  async endAll(): Promise<{ leftBehind: string[]; survivors: string[] }> {
    const runs = this.runs.splice(0)
    const table = processTable()
    const leftBehind = runs.filter((run) => !this.expected.has(run)).flatMap((run) => [
      ...described(this.belonging(run, table).map((row) => row.pid)).map((row) => `${run.label}: ${row}`),
      ...(tmuxServerRunning(run.root) ? [`${run.label}: a tmux server under ${run.root}`] : []),
    ])
    const survivors = await this.terminate(runs, table)
    for (const run of runs) this.expected.delete(run)
    return { leftBehind, survivors }
  }

  /** SIGKILL every group, at once and synchronously: for a worker on its way out. */
  killAllSync(): void {
    for (const run of this.runs) if (!exited(run)) { try { process.kill(-run.pgid, 'SIGKILL') } catch { /* gone */ } }
  }

  private async terminate(runs: Run[], table: ProcessRow[] = processTable()): Promise<string[]> {
    const rows = runs.flatMap((run) => this.belonging(run, table))
    // Read before anything is signalled, while each is the run's: what tells it from a process given its pid later.
    const started = startTimes(rows.map((row) => row.pid))
    const signal = (name: NodeJS.Signals, groups: readonly Run[], pids: readonly number[]) => {
      for (const run of groups) { try { process.kill(-run.pgid, name) } catch { /* group empty */ } }
      for (const pid of pids) { try { process.kill(pid, name) } catch { /* gone */ } }
    }
    signal('SIGTERM', runs.filter((run) => groupIsOurs(run, table)), rows.map((row) => row.pid))
    const gone = async (ms: number) => {
      const deadline = Date.now() + ms
      while (Date.now() < deadline && rows.some((row) => alive(row.pid))) await sleep(50)
    }
    await gone(3_000)
    // Up to 3 s on, a pid that ended at its SIGTERM can be another process's, and a group whose leader's pid is: each
    // asked again, and only what still runs as itself is killed.
    const now = processTable()
    const still = startTimes(rows.map((row) => row.pid))
    signal('SIGKILL', runs.filter((run) => groupIsOurs(run, now)),
      rows.filter((row) => started.has(row.pid) && still.get(row.pid) === started.get(row.pid)).map((row) => row.pid))
    await gone(3_000)
    // A tmux server daemonizes into a session of its own; it is found by the socket under the root. Its panes are
    // waited for, as the caller removes the root next and a zsh among them writes its history there (#5028).
    const panes = await Promise.all(runs.map((run) => killTmuxServer(run.root).then(() => [], (error: Error) => [`${run.label}: ${error.message}`])))
    return [...described(rows.filter((row) => alive(row.pid)).map((row) => row.pid)), ...panes.flat()]
  }
}

const exited = (run: Run): boolean => run.child.exitCode !== null || run.child.signalCode !== null

/**
 * Whether the run's process group number still names its group. While any process is in a group, no
 * new process can be given that number; once the run's own process has exited, a process with its pid
 * is a stranger leading a group of its own, and the run's group is empty.
 */
function groupIsOurs(run: Run, table: ProcessRow[]): boolean {
  return run.pgid > 1 && !(exited(run) && table.some((row) => row.pid === run.pgid))
}

function pidIn(text: string): number | null {
  const pid = Number.parseInt(text.trim(), 10)
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null
}

/** A pid file as seen: when it was last written, ms, and what it says. */
export interface PidFileSeen { written: number; text: string }

/** The pid file under [root], as it is now; null when there is none. */
export function pidFileOf(root: string): PidFileSeen | null {
  const file = join(root, 'data', 'adapter.pid')
  try { return { written: statSync(file).mtimeMs, text: readFileSync(file, 'utf8') } } catch { return null }
}

/**
 * The daemon [run]'s pid file names, when the run wrote the file, while that pid is still the process it was written
 * for: started no sooner than the run's own process, and no later than the file was written.
 * A file a test wrote before the run names a process of its own: told by the file itself, never by a clock, as a
 * file's mtime and `Date.now()` disagree within a millisecond (#5527).
 * Both start times come from `ps`, like with like: Linux's lstart is the boot time truncated to the second plus the
 * process's age, truncated again, so it can name the second before the one the wall clock was in.
 * A pid file can outlive its process, the number somebody else's by then: of that process its start time alone is read.
 */
function daemonOf(run: Run, table: readonly ProcessRow[]): number | undefined {
  const now = pidFileOf(run.root)
  if (now === null || (now.written === run.pidFileBefore?.written && now.text === run.pidFileBefore.text)) return undefined
  const pid = pidIn(now.text)
  if (pid === null || !table.some((row) => row.pid === pid)) return undefined
  const started = Date.parse(startTimes([pid]).get(pid) ?? '')
  return started >= run.leaderStarted && started <= now.written ? pid : undefined
}

/** The socket a tmux server started by a run would listen on: the run's TMUX_TMPDIR is its root. */
const tmuxSocket = (root: string) => join(root, `tmux-${process.getuid?.() ?? 0}`, 'default')

function tmuxServerRunning(root: string): boolean {
  if (!existsSync(tmuxSocket(root))) return false
  try { execFileSync('tmux', ['-S', tmuxSocket(root), 'list-sessions'], { stdio: 'ignore', timeout: 5_000 }); return true } catch { return false }
}

/** Stop a tmux server whose socket is under [root], if a run started one, and wait for its panes (killServer). */
async function killTmuxServer(root: string): Promise<void> {
  if (!existsSync(tmuxSocket(root))) return
  await killServer(async (...args) =>
    execFileSync('tmux', ['-S', tmuxSocket(root), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 }).trim())
}
