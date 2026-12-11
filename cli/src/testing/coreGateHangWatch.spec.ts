import { describe, expect, it } from 'vitest'
import { HangWatch, hangKillSet, listProcesses, NO_PROGRESS_MS, parseProcessTable, type HangWatchSystem, type ProcessRow } from './coreGateHangWatch.js'

const posix = it.skipIf(process.platform === 'win32')
const DAY = 24 * 60 * 60_000

/** A system whose clock moves only by `advance`, and which keeps what the watch writes, kills and exits with. */
function fakeSystem(table: ProcessRow[] = [], platform: NodeJS.Platform = 'darwin') {
  let now = 0
  const timers = new Set<{ at: number; fire: () => void }>()
  const log: string[] = []
  const system: HangWatchSystem = {
    startTimer: (ms, fire) => {
      const timer = { at: now + ms, fire }
      timers.add(timer)
      return () => { timers.delete(timer) }
    },
    write: (text) => { log.push(text) },
    listProcesses: () => {
      log.push('ps')
      return table
    },
    kill: (pid) => { log.push(`kill ${pid}`) },
    exit: (code) => { log.push(`exit ${code}`) },
    pid: 100,
    platform,
  }
  const advance = (ms: number): void => {
    now += ms
    for (const timer of [...timers]) {
      if (timer.at > now) continue
      timers.delete(timer)
      timer.fire()
    }
  }
  return { system, advance, log, timers }
}

const file = (relativeModuleId: string) => ({ moduleId: `/repo/cli/${relativeModuleId}`, relativeModuleId })
const testCase = (module: ReturnType<typeof file>, fullName: string) => ({ id: `${module.relativeModuleId} ${fullName}`, module, fullName })

// The gate as `npm run test:core` runs it from a terminal: npm leads the group, its shell runs vitest (pid 100).
const TABLE: ProcessRow[] = [
  { pid: 1, ppid: 0, pgid: 1 }, // init
  { pid: 50, ppid: 1, pgid: 50 }, // the terminal's shell
  { pid: 60, ppid: 50, pgid: 60 }, // npm
  { pid: 61, ppid: 60, pgid: 60 }, // npm's shell
  { pid: 100, ppid: 61, pgid: 60 }, // vitest
  { pid: 101, ppid: 100, pgid: 60 }, // a worker
  { pid: 102, ppid: 101, pgid: 60 }, // a hook the worker runs
  { pid: 103, ppid: 101, pgid: 103 }, // a child the worker started in a group of its own
  { pid: 104, ppid: 1, pgid: 60 }, // a hook's background child, left when the hook exited
  { pid: 105, ppid: 61, pgid: 60 }, // another child of npm's shell: not the run's
  { pid: 106, ppid: 1, pgid: 106 }, // anything else on the machine
  { pid: 107, ppid: 50, pgid: 60 }, // `| tail -40` after npm's command: the terminal's shell runs it in npm's group
]

// The run started where nothing has job control: it shares its group with whatever shares its parent's.
const SHARED: ProcessRow[] = [
  { pid: 1, ppid: 0, pgid: 1 },
  { pid: 40, ppid: 1, pgid: 40 }, // an app launchd started, which starts shells with no group of their own
  { pid: 41, ppid: 40, pgid: 40 }, // another of its children
  { pid: 42, ppid: 41, pgid: 40 }, // and that one's child
  { pid: 43, ppid: 1, pgid: 40 }, // a process of the group whose parent exited before the run started
  { pid: 100, ppid: 40, pgid: 40 }, // vitest
  { pid: 101, ppid: 100, pgid: 40 },
]

describe('HangWatch', () => {
  it('fires once a module in flight has made no progress for 10 minutes', () => {
    const { system, advance, log } = fakeSystem()
    const watch = new HangWatch(system)
    const spec = file('src/x.spec.ts')
    watch.onTestModuleQueued(spec)
    watch.onTestModuleStart(spec)
    watch.onTestCaseReady(testCase(spec, 'a > b'))
    advance(NO_PROGRESS_MS - 1)
    expect(log).toEqual([])
    advance(1)
    expect(log.at(-1)).toBe('exit 1')
  })

  // The worker sends a test's start at most every 100 ms: one blocked right after it starts may not have sent it.
  it('names each file in flight with the test running in it, else the last test to finish there', () => {
    const { system, advance, log } = fakeSystem()
    const watch = new HangWatch(system)
    const running = file('src/running.spec.ts')
    const between = file('src/between.spec.ts')
    const loading = file('src/loading.spec.ts')
    for (const spec of [running, between, loading]) watch.onTestModuleQueued(spec)
    watch.onTestCaseReady(testCase(running, 'the plugin > hooks/asked runs'))
    watch.onTestCaseReady(testCase(between, 'a > first'))
    watch.onTestCaseResult(testCase(between, 'a > first'))
    advance(NO_PROGRESS_MS)
    expect(log.filter((line) => line.startsWith('test:core'))).toEqual([
      'test:core: no progress for 10 min; still running: src/running.spec.ts > the plugin > hooks/asked runs\n',
      'test:core: no progress for 10 min; still running: src/between.spec.ts, after a > first\n',
      'test:core: no progress for 10 min; still running: src/loading.spec.ts\n',
    ])
  })

  it('kills every process under it and every process its group lost, then exits with 1', () => {
    const { system, advance, log } = fakeSystem(TABLE)
    const watch = new HangWatch(system)
    watch.onTestModuleQueued(file('src/x.spec.ts'))
    advance(NO_PROGRESS_MS)
    expect(log.slice(1)).toEqual(['ps', 'kill 101', 'kill 102', 'kill 103', 'kill 104', 'exit 1'])
  })

  it('never fires while tests keep reporting, however long the run', () => {
    const { system, advance, log } = fakeSystem()
    const watch = new HangWatch(system)
    const spec = file('src/slow.spec.ts')
    const other = file('src/other.spec.ts')
    watch.onTestModuleQueued(spec)
    const events = [
      () => watch.onTestCaseReady(testCase(spec, 'a')),
      () => watch.onTestCaseResult(testCase(spec, 'a')),
      () => watch.onTestModuleQueued(other),
      () => watch.onTestModuleCollected(other),
      () => watch.onTestModuleStart(other),
      () => watch.onTestModuleEnd(other),
    ]
    for (let i = 0; i < 24; i++) {
      advance(NO_PROGRESS_MS - 1)
      events[i % events.length]!()
    }
    expect(log).toEqual([])
  })

  // Coverage runs after the last module ends, and may take minutes on a loaded machine.
  it('stops once no module is in flight', () => {
    const { system, advance, log, timers } = fakeSystem()
    const watch = new HangWatch(system)
    const spec = file('src/x.spec.ts')
    watch.onTestModuleQueued(spec)
    watch.onTestModuleStart(spec)
    watch.onTestModuleEnd(spec)
    expect(timers.size).toBe(0)
    advance(DAY)
    expect(log).toEqual([])
  })

  // A module whose worker died has no end: the run's end stops the watch all the same.
  it('stops at the run\'s end, with a module still in flight', () => {
    const { system, advance, log, timers } = fakeSystem()
    const watch = new HangWatch(system)
    watch.onTestModuleQueued(file('src/lost.spec.ts'))
    watch.onTestRunEnd()
    expect(timers.size).toBe(0)
    advance(DAY)
    expect(log).toEqual([])
  })

  it('on Windows only reports and exits with 1', () => {
    const { system, advance, log } = fakeSystem(TABLE, 'win32')
    const watch = new HangWatch(system)
    watch.onInit()
    watch.onTestModuleQueued(file('src/x.spec.ts'))
    advance(NO_PROGRESS_MS)
    expect(log).toEqual(['test:core: no progress for 10 min; still running: src/x.spec.ts\n', 'exit 1'])
  })

  // A group the run shares holds what its parents' other commands left before it: none of that is the run's.
  it('kills no orphan of its group that was there as the run started', () => {
    const table = [...SHARED]
    const { system, advance, log } = fakeSystem(table)
    const watch = new HangWatch(system)
    watch.onInit()
    table.push({ pid: 104, ppid: 1, pgid: 40 }) // a hook's background child, left during the run
    watch.onTestModuleQueued(file('src/x.spec.ts'))
    advance(NO_PROGRESS_MS)
    expect(log.filter((line) => line.startsWith('kill'))).toEqual(['kill 101', 'kill 104'])
  })

  // With no table from the run's start, any orphan of the group may be another command's: only what is under it dies.
  it('kills no orphan of its group when the table at the run\'s start could not be read', () => {
    const table: ProcessRow[] = []
    const { system, advance, log } = fakeSystem(table)
    const watch = new HangWatch(system)
    watch.onInit()
    table.push(...SHARED, { pid: 104, ppid: 1, pgid: 40 })
    watch.onTestModuleQueued(file('src/x.spec.ts'))
    advance(NO_PROGRESS_MS)
    expect(log.filter((line) => line.startsWith('kill'))).toEqual(['kill 101'])
  })

  it('watches test:core', async () => {
    type CoreConfig = { test: { reporters: unknown[] } }
    const config = (await import('../../vitest.core.config.js' as string) as { default: CoreConfig }).default
    expect(config.test.reporters.filter((reporter) => reporter instanceof HangWatch)).toHaveLength(1)
  })
})

describe('hangKillSet', () => {
  it('is every process under this one and every orphan of its group, never what its parents or their shell started', () => {
    expect(hangKillSet(TABLE, 100)).toEqual([101, 102, 103, 104])
  })

  // With no table from the run's start, an orphan of the group is taken for one the run left.
  it('spares what an ancestor in the group started, and what came from it, but not an orphan of the group', () => {
    expect(hangKillSet(SHARED, 100)).toEqual([43, 101])
  })

  it('spares an orphan of its group that was there before the run started', () => {
    expect(hangKillSet(SHARED, 100, new Set([1, 40, 41, 42, 43, 100]))).toEqual([101])
  })

  // A container whose first process is the shell of `npm run test:core | tail -40`: with no job control there, tail is
  // init's child in the run's group, as an orphan is, but it started before the run.
  it('spares a pipeline\'s other command under a container\'s first process', () => {
    const container = [
      { pid: 1, ppid: 0, pgid: 1 }, // the shell
      { pid: 2, ppid: 1, pgid: 1 }, // npm
      { pid: 3, ppid: 1, pgid: 1 }, // tail
      { pid: 4, ppid: 2, pgid: 1 }, // npm's shell
      { pid: 100, ppid: 4, pgid: 1 }, // vitest
      { pid: 101, ppid: 100, pgid: 1 },
    ]
    expect(hangKillSet(container, 100, new Set([1, 2, 3, 4, 100]))).toEqual([101])
  })

  // A container whose first process is npm: init is the run's parent and in its group.
  it('never holds init', () => {
    const container = [{ pid: 1, ppid: 0, pgid: 1 }, { pid: 100, ppid: 1, pgid: 1 }, { pid: 101, ppid: 100, pgid: 1 }]
    expect(hangKillSet(container, 100)).toEqual([101])
  })

  it('is empty when the table does not hold this process', () => {
    expect(hangKillSet(TABLE, 999)).toEqual([])
  })
})

describe('parseProcessTable', () => {
  it('reads ps\'s pid, parent and group columns, padded as ps pads them', () => {
    expect(parseProcessTable('    1     0     1\n  501     1   501\n\n')).toEqual([
      { pid: 1, ppid: 0, pgid: 1 },
      { pid: 501, ppid: 1, pgid: 501 },
    ])
  })
})

describe('listProcesses', () => {
  posix('lists this process with its parent and its group', () => {
    const self = listProcesses().find((row) => row.pid === process.pid)
    expect(self?.ppid).toBe(process.ppid)
    expect(self?.pgid).toBeGreaterThan(0)
  })

  // A ps that failed, or was stopped at its timeout, may have written only part of the table.
  posix('is empty when ps fails or cannot start', () => {
    expect(listProcesses('false')).toEqual([])
    expect(listProcesses('/nonexistent/ps')).toEqual([])
  })
})
