/**
 * PERF=1 E2E_BUNDLE=1: what a linked computer's devices process costs at idle while the account's dial is on another
 * computer (docs/plans/2026-12-18-remote-needs-rows-plan.md, Task 9). A has the dial, B the agents and no dial. While B
 * holds the send-only lane for A's dial it runs the open scan, the dialog look after it, and herdr's source (#5683).
 * A measure, not a gate: it fails only when a window was not what its name says.
 *
 * The windows, each on a fleet of its own (harness/fleet.ts), one after another:
 * - `no-lane`: no dial on the account. B's devices are started by the Devices tab's request: `harness device notify`
 *   starts none there, it answers `no dial` at once.
 * - `lane`: A's dial plugged in, B holding the lane, no herdr on B.
 * - `lane-herdr`: as `lane`, with a herdr server of the test's own running on B, with one plain shell and no agent.
 * - `agents-no-lane`, `agents-lane`: as the first two, with PERF_OUTSIDE_AGENTS idle fake Claude Codes outside any pane,
 *   one turn each, ended before B's devices start, so no hook lists them and only the lane's open scan can.
 * The scan's cost is `lane` less `no-lane`, herdr's `lane-herdr` less `lane`.
 *
 * Run it alone:
 *   PERF=1 E2E_BUNDLE=1 TMPDIR=/tmp PERF_REPORT=<file> npx vitest run --config vitest.e2e.config.ts e2e/remoteNeedsIdle.e2e.ts
 * PERF_WINDOWS=no-lane,lane,lane-herdr (the default) picks the windows; PERF_SECONDS=300, PERF_SETTLE_SECONDS=90,
 * PERF_OUTSIDE_AGENTS=4. The scan runs as the lane is held and every 60 s from there: a settle of 90 s starts and ends the
 * window half-way between two, so it holds five whole ones, where one of 60 s cut a scan at its edge.
 * `lane-herdr` needs herdr and `cc` (harness/herdrServer.ts): put herdr on PATH. With E2E_BUNDLE unset,
 * E2E_BUNDLE_PATH=<cli.js> measures a bundle built elsewhere, as a base's; PERF_BUNDLE_SOURCE names it in the report.
 *
 * What is read: B's devices process's own CPU time and memory once a second, from `ps`, and on Linux, whose `ps` counts
 * whole seconds, the CPU from /proc. Beside it the CPU of the commands it ran (`ps`, `lsof`), once each has ended:
 * /proc on Linux, `proc_pid_rusage` on macOS. The open scan logs a line only when it lists a session, so the scans are
 * counted by the bursts of those commands' CPU, and only a `scan` line says ms.
 *
 * What stands in for what: the dial is a fake on a pseudo-terminal, and the backend and the engines are fakes, as in every
 * fleet test. On macOS a daemon leaves its dials to the account at the screen (cable/usbConsoleUser.ts). Where another
 * account is, A alone, never B, is told that the account at the screen is its own, by a preload that answers for
 * /dev/console, and so is this process, for its fake dial; the report says `consoleStandIn`. The rest of A is real: its
 * dial's attach, its word to the backend that it has a dial, its sync of B, and its end of the lane.
 */
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, loadavg, tmpdir, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { MIN_CLAUDE } from '../src/devices/claudePlugin.js'
import { psTime } from './harness/appEvalCost.js'
import { LocalClient } from './harness/client.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { fileBundle } from './harness/fileBundle.js'
import { startFleet, type Fleet } from './harness/fleet.js'
import { PrivateHerdr } from './harness/herdrServer.js'
import { Outside } from './harness/outsideAgent.js'

const WINDOWS = {
  'no-lane': { lane: false, herdr: false, agents: false },
  lane: { lane: true, herdr: false, agents: false },
  'lane-herdr': { lane: true, herdr: true, agents: false },
  'agents-no-lane': { lane: false, herdr: false, agents: true },
  'agents-lane': { lane: true, herdr: false, agents: true },
} as const
type WindowName = keyof typeof WINDOWS

const LINUX = process.platform === 'linux'
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const round = (n: number, places = 3) => Number(n.toFixed(places))
function knob(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name] ?? fallback)
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer from ${min} to ${max}`)
  return n
}

/** [pid]'s CPU time and that of the commands it ran and that ended, in ms, from /proc (Linux): utime, stime, cutime and
 *  cstime, read after the process's name, which may hold a space. */
let tickMs = 0
function procCpu(pid: number): { own: number; children: number } {
  tickMs ||= 1_000 / Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }))
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ').map(Number)
  return { own: (fields[11] + fields[12]) * tickMs, children: (fields[13] + fields[14]) * tickMs }
}

const ps = (pid: number) => new Promise<{ cpuMs: number; rss: number }>((done, fail) => {
  execFile('ps', ['-o', 'time=,rss=', '-p', String(pid)], { timeout: 5_000 }, (error, stdout) => {
    if (error) { fail(error); return }
    const [time, rss] = stdout.trim().split(/\s+/)
    done({ cpuMs: psTime(time), rss: Number(rss) * 1024 })
  })
})

/** Prints, at each line it is sent, the CPU ms of the commands a process ran and that ended (macOS): rusage_info_v1's
 *  ri_child_user_time and ri_child_system_time, in the clock's ticks. `ps` has no such column. */
const CHILD_CPU = `
import ctypes, subprocess, sys
proc = ctypes.CDLL('/usr/lib/libproc.dylib')
hz = int(subprocess.check_output(['/usr/sbin/sysctl', '-n', 'hw.tbfrequency']))
info = (ctypes.c_uint64 * 64)()
for _ in sys.stdin:
    if proc.proc_pid_rusage(int(sys.argv[1]), 1, ctypes.byref(info)) != 0:
        sys.exit('the process is gone')
    print((info[12] + info[13]) * 1000.0 / hz, flush=True)
`
function childCpu(pid: number): { read(): Promise<number>; end(): void } {
  if (LINUX) return { read: async () => procCpu(pid).children, end: () => {} }
  const helper = spawn('python3', ['-c', CHILD_CPU, String(pid)], { stdio: ['pipe', 'pipe', 'inherit'] })
  return {
    read: () => new Promise((done, fail) => {
      const gone = () => fail(new Error('the child CPU reader ended'))
      helper.once('exit', gone)
      helper.stdout.once('data', (chunk: Buffer) => { helper.removeListener('exit', gone); done(Number(String(chunk))) })
      helper.stdin.write('\n')
    }),
    end: () => { helper.kill() },
  }
}

interface Sample { at: number; own: number; children: number; rss: number }
/** One reading a second of [pid] over [seconds]; a process that ended fails the window. */
async function sampled(pid: number, seconds: number): Promise<Sample[]> {
  const children = childCpu(pid)
  const read = async (): Promise<Sample> => {
    const [{ cpuMs, rss }, ran] = await Promise.all([ps(pid), children.read()])
    return { at: performance.now(), own: LINUX ? procCpu(pid).own : cpuMs, children: ran, rss }
  }
  try {
    const samples = [await read()]
    const began = samples[0].at
    for (let second = 1; second <= seconds; second++) {
      await sleep(Math.max(0, began + second * 1_000 - performance.now()))
      samples.push(await read())
    }
    return samples
  } finally {
    children.end()
  }
}

/** Where the commands' CPU grew, seconds into the window: a scan runs several, so growth within 10 s is one burst. Each
 *  with the process's own CPU and theirs over it. */
const BURST_GAP_MS = 10_000
function bursts(samples: readonly Sample[]): Array<{ atSecond: number; ownMs: number; childrenMs: number }> {
  const found: Array<{ from: number; to: number }> = []
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].children <= samples[i - 1].children) continue
    const last = found.at(-1)
    if (last && samples[i].at - samples[last.to].at < BURST_GAP_MS) last.to = i
    else found.push({ from: i - 1, to: i })
  }
  return found.map(({ from, to }) => ({ atSecond: round((samples[to].at - samples[0].at) / 1_000, 0),
    ownMs: round(samples[to].own - samples[from].own, 0), childrenMs: round(samples[to].children - samples[from].children, 0) }))
}

/** How many processes this computer runs, and how many are Claude Code or Codex: the open scan reads them all. Counts
 *  alone. */
function processCounts(): { all: number; engines: number } {
  const names = execFileSync('ps', ['-axo', 'comm='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim().split('\n')
  return { all: names.length, engines: names.filter((name) => /(^|\/)(claude|codex)\s*$/.test(name)).length }
}

/** Whether a daemon here would leave its dials to another account at the screen (usbConsoleUser.ts). */
const screenIsAnothers = (): boolean => process.platform === 'darwin' && statSync('/dev/console').uid !== process.getuid!()
const CONSOLE_IS_MINE = `
const fs = require('node:fs')
const { statSync } = fs
fs.statSync = (path, ...rest) => (path === '/dev/console' ? { uid: process.getuid() } : statSync(path, ...rest))
require('node:module').syncBuiltinESMExports()
`

const bundle = fileBundle()

describe.runIf(process.env.PERF === '1')('a linked computer\'s devices at idle, with and without the account\'s dial elsewhere', () => {
  const seconds = knob('PERF_SECONDS', 300, 10, 1_800)
  const settle = knob('PERF_SETTLE_SECONDS', 90, 0, 600)
  const outsideAgents = knob('PERF_OUTSIDE_AGENTS', 4, 1, 16)
  const names = (process.env.PERF_WINDOWS ?? 'no-lane,lane,lane-herdr').split(',') as WindowName[]
  for (const name of names) if (!Object.hasOwn(WINDOWS, name)) throw new Error(`PERF_WINDOWS: no window is called ${name}`)

  const standIn = screenIsAnothers()
  const windows: Array<Record<string, unknown> & { window: WindowName; cpuPercent: number; childrenCpuPercent: number }> = []
  const closing: Array<() => unknown> = []
  afterEach(async () => {
    // What ran last goes first; every step runs whatever an earlier one threw, and the first fault is thrown.
    const faults: unknown[] = []
    for (const step of closing.splice(0).reverse()) {
      try { await step() } catch (fault) { faults.push(fault) }
    }
    if (faults.length) throw faults[0]
  })

  afterAll(() => {
    if (!windows.length) return
    const of = (name: WindowName) => windows.find((each) => each.window === name)
    const less = (more: WindowName, base: WindowName) => {
      const [a, b] = [of(more), of(base)]
      return a && b ? { cpuPercent: round(a.cpuPercent - b.cpuPercent),
        withChildrenPercent: round(a.cpuPercent + a.childrenCpuPercent - b.cpuPercent - b.childrenCpuPercent) } : null
    }
    const report = {
      bundle: { source: process.env.PERF_BUNDLE_SOURCE ?? null, sha256: createHash('sha256').update(readFileSync(bundle.path)).digest('hex') },
      platform: process.platform, arch: process.arch, node: process.version, cpus: cpus().length, memoryGiB: round(totalmem() / 1024 ** 3, 1),
      consoleStandIn: standIn, seconds, settleSeconds: settle, windows,
      scanCost: less('lane', 'no-lane'), herdrCost: less('lane-herdr', 'lane'), scanCostWithAgents: less('agents-lane', 'agents-no-lane'),
    }
    const text = JSON.stringify(report, null, 2)
    if (process.env.PERF_REPORT) {
      const file = resolve(process.env.PERF_REPORT)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${text}\n`)
    }
    console.log(text)
  })

  it.each(names)('%s', async (window) => {
    const { lane, herdr, agents } = WINDOWS[window]
    const preload = mkdtempSync(join(tmpdir(), 'harness-console-'))
    closing.push(() => rmSync(preload, { recursive: true, force: true }))
    const mine = join(preload, 'consoleIsMine.cjs')
    writeFileSync(mine, CONSOLE_IS_MINE)
    // This process too, whose fake dial asks whose the screen is before it opens (harness/fakeDial.ts).
    if (standIn) createRequire(import.meta.url)(mine)
    const f: Fleet = await startFleet({
      dialOnA: lane, plugLater: true, mutual: true, scriptPath: bundle.path, claudeVersionB: MIN_CLAUDE,
      ...(standIn ? { envA: { NODE_OPTIONS: `--require=${JSON.stringify(mine)}` } } : {}),
    })
    closing.push(() => f.close())
    const b: IsolatedDaemon = f.b.daemon
    onTestFailed(() => {
      for (const [name, machine] of [['A', f.a], ['B', f.b]] as const) {
        console.log(`---- daemon ${name} log\n${machine.daemon.log().split('\n').slice(-120).join('\n')}`)
      }
    })
    await until('both computers connected to the backend', () => f.backend.nodeUp(f.a.machineId) && f.backend.nodeUp(f.b.machineId), 30_000)
    // Each computer's Desktop lists the account's machines as it opens (notifyAcrossMachines.e2e.ts).
    for (const { daemon } of [f.a, f.b]) {
      const answer = await fetch(`http://127.0.0.1:${daemon.port}/api/machines`, { headers: daemon.localHeaders(), signal: AbortSignal.timeout(30_000) })
      expect(answer.status).toBe(200)
      await until('machines.json written', () => existsSync(join(daemon.dataDir, 'machines.json')) || null, 30_000, 100)
    }
    if (agents) {
      await b.hooksInstalled(['claude'])
      for (let i = 0; i < outsideAgents; i++) {
        const agent = await Outside.start(b, `outside-${i}`, {})
        closing.push(() => agent.close())
        // One turn, so its conversation is on disk: the scan lists no session without one.
        agent.type('before the devices')
        await until('its Stop hook to run', () => agent.ran(b, 'Stop'), 30_000, 100)
        await agent.idle(b)
      }
    }
    if (herdr) {
      const server = await PrivateHerdr.start(b)
      closing.push(() => server.stop())
    }
    expect(b.servicePids('devices'), 'B\'s devices before anything asked for them').toEqual([])

    const holds = () => f.backend.lanes(f.b.machineId).some((each) => each.sendOnly)
    if (lane) {
      await f.plug()
      await f.dial!.greet()
      await until('B to hold its send-only lane to A', () => holds() || null, 90_000, 200)
    } else {
      const client = await LocalClient.connect(b, { machineId: f.b.machineId })
      try { await client.request('harness_devices_list', {}, 60_000) } finally { client.close() }
    }
    const [pid] = await until('B\'s devices to start', () => { const pids = b.servicePids('devices'); return pids.length ? pids : null }, 60_000, 200)
    if (herdr) await until('B\'s herdr source to list', () => b.log().includes('[herdr] listed · 0 agents') || null, 30_000, 200)
    await sleep(settle * 1_000)

    const logged = b.log().length
    const load = { start: loadavg().map((n) => round(n, 1)), end: [] as number[] }
    const counts = processCounts()
    const samples = await sampled(pid, seconds)
    load.end = loadavg().map((n) => round(n, 1))
    const log = b.log()
    const lines = (text: string) => [...text.matchAll(/\[observed\] scan · (\d+) found · .* · (\d+) ms/g)].map(([, found, ms]) => ({ found: Number(found), ms: Number(ms) }))
    const [first, last] = [samples[0], samples.at(-1)!]
    const wall = last.at - first.at
    const scans = bursts(samples)
    windows.push({
      window,
      cpuPercent: round(100 * (last.own - first.own) / wall),
      childrenCpuPercent: round(100 * (last.children - first.children) / wall),
      rssMeanMiB: round(samples.reduce((sum, each) => sum + each.rss, 0) / samples.length / 1024 ** 2, 1),
      rssMaxMiB: round(Math.max(...samples.map((each) => each.rss)) / 1024 ** 2, 1),
      durationSeconds: round(wall / 1_000, 1),
      commandBursts: scans.length, bursts: scans,
      scanLinesInWindow: lines(log.slice(logged)), scanLinesSinceStart: lines(log),
      outsideAgents: agents ? outsideAgents : 0,
      loadAverage: load, processes: counts,
    })

    // The window was what its name says, from its start to its end.
    expect(b.servicePids('devices'), 'one devices process throughout').toEqual([pid])
    expect(holds()).toBe(lane)
    expect(/\[herdr\]/.test(log), 'herdr\'s source ran').toBe(herdr)
    expect(lines(log).reduce((sum, each) => sum + each.found, 0), 'the agents the scan listed').toBe(agents && lane ? outsideAgents : 0)
  }, (settle + seconds + 420) * 1_000)
})
