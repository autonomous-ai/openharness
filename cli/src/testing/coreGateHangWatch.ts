import { spawnSync } from 'node:child_process'
import { writeSync } from 'node:fs'
import type { Reporter, TestCase, TestModule } from 'vitest/node'

/**
 * Ends a test:core run that stopped making progress (#5251). A full run hung 9 h with no summary: one spec waited on a
 * child with spawnSync, which blocks its worker, so neither vitest's test timeout nor any other of its timers could end
 * it, and vitest has no deadline for a file. A reporter runs in vitest's own process, which no worker can block.
 */
export const NO_PROGRESS_MS = 10 * 60_000

/** One row of `ps`: its id, its parent's and its group's, and never its command line. */
export type ProcessRow = { pid: number; ppid: number; pgid: number }

/** What the watch does to the world, so its spec can stand in for each. */
export type HangWatchSystem = {
  /** Starts a one-shot timer; the function it returns cancels it. */
  startTimer(ms: number, fire: () => void): () => void
  write(text: string): void
  listProcesses(): ProcessRow[]
  kill(pid: number): void
  exit(code: number): void
  pid: number
  platform: NodeJS.Platform
}

type Module = Pick<TestModule, 'moduleId' | 'relativeModuleId'>
type Case = Pick<TestCase, 'id' | 'fullName'> & { module: Module }
type InFlight = { file: string; running: Map<string, string>; last?: string }

export function parseProcessTable(text: string): ProcessRow[] {
  return text.split('\n').flatMap((line) => {
    const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number)
    return Number.isInteger(pid) && Number.isInteger(ppid) && Number.isInteger(pgid) ? [{ pid: pid!, ppid: ppid!, pgid: pgid! }] : []
  })
}

/** The machine's processes, or none when ps failed: one stopped at its timeout may have written part of the table. */
export function listProcesses(command = 'ps'): ProcessRow[] {
  const ps = spawnSync(command, ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid='], { encoding: 'utf8', timeout: 10_000 })
  if (ps.error || ps.status !== 0) return []
  // The ps itself has exited by now: its pid is no process of the run's.
  return parseProcessTable(ps.stdout ?? '').filter((row) => row.pid !== ps.pid)
}

/** The parent of every orphan: on macOS and Linux, and in a container's own process namespace. */
const INIT = 1

/**
 * What the run left, from a table of the machine's processes: every process under `self` (its workers, the children
 * they run, one in a group of its own too), and every orphan of its group: a process there whose parents lead neither
 * to `self` nor to what is above it. That is a child's child that outlived its parent, as a hook's background child
 * does: it moved to init (or a subreaper) holding the pipe, keeping the group, and a walk down from `self` misses it.
 * Above it are its parents in its group (npm, its shell, local-checks.py's) and the one that started the first of them,
 * but init. None of those is killed, nor anything they started by another branch: a pipeline's other commands, which a
 * terminal's shell puts in the group (`| tail -40` would lose the report), or, where the run was started with no job
 * control, whatever shares its parents' group. Nor an orphan in `before`, the processes there as the run started: in a
 * group the run shares, that is what another command left, or a pipeline's other command under a container's first
 * process, which is init's child as an orphan is.
 */
export function hangKillSet(table: readonly ProcessRow[], self: number, before: ReadonlySet<number> = new Set()): number[] {
  const byPid = new Map(table.map((row) => [row.pid, row]))
  const group = byPid.get(self)?.pgid
  const above = new Set<number>()
  for (let row = byPid.get(byPid.get(self)?.ppid ?? -1); row && row.pid !== INIT && !above.has(row.pid); row = byPid.get(row.ppid)) {
    above.add(row.pid)
    if (row.pgid !== group) break
  }
  const lineage = (row: ProcessRow): 'run' | 'another' | 'orphan' => {
    const seen = new Set<number>()
    for (let parent = byPid.get(row.ppid); parent && !seen.has(parent.pid); parent = byPid.get(parent.ppid)) {
      if (parent.pid === self) return 'run'
      if (above.has(parent.pid)) return 'another'
      seen.add(parent.pid)
    }
    return 'orphan'
  }
  return table.filter((row) => {
    if (row.pid === self || row.pid === INIT || above.has(row.pid)) return false
    const from = lineage(row)
    return from === 'run' || (from === 'orphan' && row.pgid === group && !before.has(row.pid))
  }).map((row) => row.pid)
}

const nodeSystem: HangWatchSystem = {
  startTimer: (ms, fire) => {
    const timer = setTimeout(fire, ms)
    // The run's own handles keep vitest alive; the watch never should.
    timer.unref()
    return () => clearTimeout(timer)
  },
  // Written at once: the exit right after drops what an asynchronous write to a pipe has not sent yet.
  write: (text) => {
    try {
      writeSync(2, text)
    } catch {
      // A full pipe must not keep the kills and the exit from running.
    }
  },
  listProcesses,
  kill: (pid) => {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // It ended since the table was read.
    }
  },
  exit: (code) => process.exit(code),
  pid: process.pid,
  platform: process.platform,
}

/**
 * Fires once no module or test event has come for NO_PROGRESS_MS while a module is in flight: it writes each file in
 * flight with the test running in it to stderr, kills what the run left (hangKillSet), and exits 1. It never fires on
 * a run's own pass: with no module in flight (as coverage runs, after the last one) it waits for none, and the run's
 * end stops it.
 */
export class HangWatch implements Reporter {
  private readonly inFlight = new Map<string, InFlight>()
  private cancel: (() => void) | undefined
  // Undefined when the table at the run's start could not be read.
  private before: ReadonlySet<number> | undefined = new Set()

  constructor(private readonly system: HangWatchSystem = nodeSystem) {}

  // The processes there as the run starts, before its first worker: an orphan among them is none of the run's. A table
  // that holds no process is one ps could not give.
  onInit(): void {
    if (this.system.platform === 'win32') return
    const table = this.system.listProcesses()
    this.before = table.length > 0 ? new Set(table.map((row) => row.pid)) : undefined
  }

  // A worker sends a module's queue event as it takes the file, and waits for it to arrive. The start event goes in the
  // worker's batches, at most one each 100 ms, and a worker blocked before its next batch never sends it.
  onTestModuleQueued(module: Module): void {
    this.track(module)
    this.progress()
  }

  onTestModuleCollected(_module: Module): void {
    this.progress()
  }

  onTestModuleStart(module: Module): void {
    this.track(module)
    this.progress()
  }

  onTestModuleEnd(module: Module): void {
    this.inFlight.delete(module.moduleId)
    this.progress()
  }

  onTestCaseReady(test: Case): void {
    this.inFlight.get(test.module.moduleId)?.running.set(test.id, test.fullName)
    this.progress()
  }

  onTestCaseResult(test: Case): void {
    const entry = this.inFlight.get(test.module.moduleId)
    if (entry) {
      entry.running.delete(test.id)
      entry.last = test.fullName
    }
    this.progress()
  }

  onTestRunEnd(): void {
    this.inFlight.clear()
    this.progress()
  }

  private track(module: Module): void {
    if (!this.inFlight.has(module.moduleId)) this.inFlight.set(module.moduleId, { file: module.relativeModuleId, running: new Map() })
  }

  private progress(): void {
    this.cancel?.()
    this.cancel = this.inFlight.size > 0 ? this.system.startTimer(NO_PROGRESS_MS, () => this.fire()) : undefined
  }

  private fire(): void {
    for (const { file, running, last } of this.inFlight.values()) {
      // A test's start goes in those batches too: a test blocked as it starts is the one after the last to finish.
      const where = running.size > 0 ? [...running.values()].map((test) => `${file} > ${test}`) : [last ? `${file}, after ${last}` : file]
      for (const line of where) this.system.write(`test:core: no progress for 10 min; still running: ${line}\n`)
    }
    // Windows has no process groups to sweep: the run only ends.
    if (this.system.platform !== 'win32') {
      const table = this.system.listProcesses()
      // With no table from the run's start, any orphan of the group may be another command's: each is taken as one.
      const before = this.before ?? new Set(table.map((row) => row.pid))
      for (const pid of hangKillSet(table, this.system.pid, before)) this.system.kill(pid)
    }
    this.system.exit(1)
  }
}
