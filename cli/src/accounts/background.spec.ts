import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessRow } from '../lib/processTable.js'
import { backgroundOf, startedBy } from './background.js'

/** A process of the table: [pid], started at [start], below [parentPid]. */
const proc = (pid: number, parentPid: number, args: string, start = `start ${pid}`): ProcessRow =>
  ({ pid, parentPid, args, executable: args.split(' ')[0]!, startMarker: start })
const SHELL = "/bin/zsh -c source '/made-up/.claude/shell-snapshots/snapshot-zsh-1794472199641-2xja85.sh' 2>/dev/null || true && eval 'npm test' < /dev/null && pwd -P >| /tmp/claude-9e33-cwd"
const ENGINE = proc(10, 1, 'claude')
const ROW = { engine: 'claude' as const, processIdentity: { pid: 10, executable: 'claude', startMarker: 'start 10' } }
/** The engine with two commands, one of them with a child, and its MCP server, which is none. */
const TABLE = [ENGINE, proc(11, 10, SHELL), proc(12, 11, 'node test.js'), proc(13, 10, SHELL), proc(14, 10, 'node mcp-server.js')]

describe("an agent's background commands, as the accounts service reads them", () => {
  it('counts the shells its engine runs them in, and later which of them run still, with anything below them', async () => {
    let table = TABLE
    const read = await backgroundOf(ROW, { platform: 'darwin', rows: async () => table })
    expect(read?.count).toBe(2)
    expect(await read!.left()).toEqual([true, true])
    // The shell went, the command below it is left: that command didn't stop.
    table = [proc(12, 1, 'node test.js'), proc(13, 1, SHELL, 'start 99')]
    expect(await read!.left()).toEqual([true, false])
    table = []
    expect(await read!.left()).toEqual([false, false])
  })

  // What the switch tells that agent it stopped (#5926): each command as it wrote it, on one short line.
  it.each([
    ['npm test', 'npm test'],
    // Its own quotes, as the Bash tool escapes them for eval.
    [`echo '\\''hi'\\'' > out`, "echo 'hi' > out"],
    [`echo '"'"'hi'"'"'`, "echo 'hi'"],
    ['while true; do\n  make; sleep 5\ndone', 'while true; do …'],
    ['npx   vitest    --watch', 'npx vitest --watch'],
    ['a'.repeat(80), `${'a'.repeat(60)}…`],
  ])('names a command run as %j', async (command, line) => {
    const shell = SHELL.replace("eval 'npm test'", `eval '${command.replaceAll('\\n', '\n')}'`)
    const read = await backgroundOf(ROW, { platform: 'darwin', rows: async () => [ENGINE, proc(11, 10, shell)] })
    expect(read?.lines).toEqual([line])
  })

  it('counts one whose command it cannot find, and names it as none', async () => {
    const bare = "/bin/zsh -c source '/made-up/.claude/shell-snapshots/snapshot-zsh-1.sh' && npm test"
    const read = await backgroundOf(ROW, { platform: 'darwin', rows: async () => [ENGINE, proc(11, 10, bare), proc(13, 10, SHELL)] })
    expect([read?.count, read?.lines]).toEqual([2, [null, 'npm test']])
  })

  it('is none it can tell of on Windows, for another engine, for an engine that is gone, or with no table', async () => {
    const rows = async () => TABLE
    expect(await backgroundOf(ROW, { platform: 'win32', rows })).toBeNull()
    expect(await backgroundOf({ ...ROW, engine: 'codex' as const }, { platform: 'darwin', rows })).toBeNull()
    expect(await backgroundOf({ ...ROW, processIdentity: null }, { platform: 'darwin', rows })).toBeNull()
    expect(await backgroundOf({ ...ROW, processIdentity: { ...ROW.processIdentity, startMarker: 'later' } }, { platform: 'darwin', rows })).toBeNull()
    expect(await backgroundOf(ROW, { platform: 'darwin', rows: async () => { throw new Error('ps') } })).toBeNull()
  })

  it('rejects when the table after the restart can\'t be read: it is not taken for none', async () => {
    let table: ProcessRow[] | null = TABLE
    const read = await backgroundOf(ROW, { platform: 'darwin', rows: async () => table })
    table = null
    await expect(read!.left()).rejects.toThrow()
  })
})

// A Codex's commands outlive its engine on a Mac (#6398): the service ends what that engine had started, and nothing else.
describe('what an engine started, once it has ended', () => {
  /** A process of the table with groups: [pid] in the group [pgid], below [parentPid]. */
  const member = (pid: number, parentPid = 10, pgid = pid, start = `start ${pid}`): ProcessRow => ({ pid, parentPid, args: `made-up ${pid}`, executable: `${pgid}`, startMarker: start })
  const PANE = member(1, 0), OTHERS = member(90, 1), HIS = member(10, 1)
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  /** A computer with [its] running, whose engine ends once it was read, and what `end` says and sends. [dies]: whom a signal ends;
   *  [then]: what happens after each read. */
  async function ended(its: ProcessRow[], { dies = () => true, then = () => {}, fails = () => false }:
    { dies?: (pid: number, signal: string) => boolean; then?: (run: Map<number, ProcessRow>, reads: number) => void; fails?: (reads: number) => boolean } = {}) {
    const run = new Map([PANE, OTHERS, HIS, ...its].map((each) => [each.pid, each])), sent: string[] = []
    let reads = 0
    const read = await startedBy(ROW, {
      platform: 'darwin', table: async () => { if (fails(reads++)) return null; const now = [...run.values()]; then(run, reads); return now },
      kill: (pid, signal) => { sent.push(`${signal} ${pid}`); if (dies(pid, signal)) run.delete(pid) },
    })
    run.delete(HIS.pid)
    // Nobody's children now: the pane's own first process has them.
    for (const [pid, each] of run) if (each.parentPid === HIS.pid) run.set(pid, { ...each, parentPid: 1 })
    const end = read.end().then((left) => left, (error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(10_000)
    return { left: await end, sent, run: [...run.keys()].filter((pid) => pid !== PANE.pid && pid !== OTHERS.pid) }
  }

  it('is signalled only where it runs on by itself, each by its pid, and then killed', async () => {
    const its = [member(11), member(12, 11, 11), member(13)]
    expect(await ended(its, { then: (run) => { for (const { pid } of its) run.delete(pid) } })).toEqual({ left: 0, sent: [], run: [] })
    expect(await ended(its, { then: (run) => { run.delete(11); run.delete(13) } })).toEqual({ left: 0, sent: ['SIGTERM 12'], run: [] })
    expect(await ended([member(12)], { dies: (_, signal) => signal === 'SIGKILL' })).toEqual({ left: 0, sent: ['SIGTERM 12', 'SIGKILL 12'], run: [] })
  })

  it('that no signal ends is counted by its commands, not its processes', async () => {
    expect(await ended([member(11), member(12, 11, 11), member(13)], { dies: () => false })).toMatchObject({ left: 2, run: [11, 12, 13] })
  })

  it('is none for an engine that is not known, on Windows, or had started nothing, and signals nobody', async () => {
    const kill = () => { throw new Error('signalled') }
    for (const [row, platform, rows] of [[ROW, 'darwin', [HIS, OTHERS]], [ROW, 'win32', [HIS, member(11)]], [{ processIdentity: null }, 'darwin', [HIS, member(11)]]] as const) {
      const read = await startedBy(row, { table: async () => [...rows], kill, platform }), end = read.end()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await end).toBe(0)
    }
  })

  it('rejects where the processes could not be read before it: none is not what that says', async () => {
    for (const table of [async () => null, async () => { throw new Error('EMFILE') }]) {
      const end = (await startedBy(ROW, { table, platform: 'darwin' })).end().then(() => 'ended', (error: Error) => error.message)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await end).toBe('process table not read')
    }
  })

  // `cargo build && cargo test`: the shell goes on to the next once its engine is gone.
  it('is what its commands start since, too, however many they are', async () => {
    const shells = Array.from({ length: 40 }, (_, i) => member(100 + i)), next = shells.map(({ pid }) => member(pid + 100, pid, pid))
    const { left, sent, run } = await ended(shells, { then: (run, reads) => { if (reads === 2) for (const each of next) run.set(each.pid, each) } })
    expect([left, sent.length, run]).toEqual([0, 80, []])
  })

  // `sleep 3; sleep 305 &`: the shell is gone by then.
  it('is what one of its commands left behind in its own group, and nobody of a group that was empty meanwhile', async () => {
    const left = member(12, 1, 11), another = member(21, 1, 13)
    expect(await ended([member(11), member(13)], { then: (run, reads) => {
      if (reads === 1) { run.delete(11); run.set(12, left); run.delete(13) }
      if (reads === 2) run.set(21, another)
    } })).toEqual({ left: 0, sent: ['SIGTERM 12'], run: [21] })
  })

  it('is not another process that has its number by now, nor a server that all of its engine share', async () => {
    const shared = { ...member(14), args: '/usr/local/bin/codex app-server --managed-daemon' }
    expect(await ended([member(11), shared], { then: (run) => { run.set(11, member(11, 1, 11, 'later')) } })).toEqual({ left: 0, sent: [], run: [11, 14] })
    // Started by a shell of its own, in that shell's group, and noted before it said what it is.
    expect(await ended([member(12), member(14, 12, 12), member(15, 14, 12)], { then: (run, reads) => { if (reads === 1) run.set(14, { ...shared, parentPid: 1, executable: '12' }) } }))
      .toEqual({ left: 0, sent: ['SIGTERM 12'], run: [14, 15] })
    // Or below one that works on.
    expect(await ended([member(12), { ...shared, parentPid: 12 }, member(15, 14)])).toEqual({ left: 0, sent: ['SIGTERM 12'], run: [14, 15] })
  })

  it("can't say whether an engine that no row names is over", async () => {
    await expect((await startedBy({ processIdentity: null }, { rows: async () => [HIS] })).isOver()).rejects.toThrow('process table not read')
  })

  it.each<[string, ProcessRow[] | null, boolean | string]>([['runs', [HIS], false], ['is gone', [OTHERS], true], ["can't be read", null, 'process table not read']])(
    'says of the engine itself that it %s', async (_, stands, over) => {
      const read = await startedBy(ROW, { table: async () => [], rows: async () => stands })
      read.leave()
      expect(await read.isOver().catch((error: Error) => error.message)).toBe(over)
    })

  // A read under way is shared (lib/processTable.ts): one begun before the engine ended still names it.
  it('looks once more before it says that the engine runs', async () => {
    const reads = [[HIS], [OTHERS]]
    expect(await (await startedBy(ROW, { table: async () => [], rows: async () => reads.shift()! })).isOver()).toBe(true)
  })

  // The engine is stopped only once what is being typed is in, 3 s at most: what it starts by then is its own too.
  it('is what it started until it ended, and is read no more once it is left alone, nor without end', async () => {
    let its = [HIS, member(11)], reads = 0
    const sent: string[] = [], options = { platform: 'darwin' as const, table: async () => { reads++; return its }, kill: (pid: number, signal: string) => { sent.push(`${signal} ${pid}`); its = its.filter((each) => each.pid !== pid) } }
    const read = await startedBy(ROW, options)
    its = [HIS, member(11), member(12)]
    await vi.advanceTimersByTimeAsync(600)
    // The engine is gone, and so is what the table says of it.
    its = [member(11, 1), member(12, 1)]
    const end = read.end()
    await vi.advanceTimersByTimeAsync(5_000)
    expect([await end, sent]).toEqual([0, ['SIGTERM 11', 'SIGTERM 12']])
    const left = await startedBy(ROW, options)
    left.leave()
    reads = 0
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reads).toBe(0)
    await startedBy(ROW, options)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).toBe(21)
  })

  it('goes on past one read that fails, and rejects where none can be read after it: nobody is signalled unseen', async () => {
    expect(await ended([member(11)], { fails: (reads) => reads > 1 && reads % 2 === 1 })).toEqual({ left: 0, sent: ['SIGTERM 11'], run: [] })
    expect(await ended([member(11)], { fails: (reads) => reads > 0 })).toEqual({ left: 'process table not read', sent: [], run: [11] })
  })

  // Each read of a slow computer's table takes a second: what a signal ended just now isn't said to run.
  it('has a second after each signal, however long a read takes and whatever becomes of the clock', async () => {
    const sent: [string, number][] = [], began = performance.now()
    let its = [HIS, member(11)], gone = Infinity
    const read = await startedBy(ROW, {
      platform: 'darwin', kill: (_, signal) => { sent.push([signal, performance.now() - began]); if (signal === 'SIGKILL') gone = performance.now() + 20 },
      table: async () => { const now = performance.now() >= gone ? [] : its; if (sent.length) { await new Promise((resolve) => { setTimeout(resolve, 1_100) }); vi.setSystemTime(Date.now() - 3_600_000) } return now },
    })
    its = [member(11, 1)]
    const end = read.end()
    await vi.advanceTimersByTimeAsync(20_000)
    expect([await end, sent.map(([signal]) => signal)]).toEqual([0, ['SIGTERM', 'SIGKILL']])
    expect(sent[1]![1] - sent[0]![1]).toBeGreaterThanOrEqual(1_000)
  })

  it('goes on past one that went as it was signalled', async () => {
    expect(await ended([member(11)], { dies: () => { throw new Error('ESRCH') } })).toMatchObject({ left: 1, sent: ['SIGTERM 11', 'SIGKILL 11'] })
  })
})
