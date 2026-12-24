import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectNativeLaunch } from './nativeLaunch.js'

const fixture = vi.hoisted(() => ({ identity: '', calls: 0, stall: false, expireAtExit: false, expire: null as (() => void) | null, pipes: false, pipeCount: 0, root: '',
  children: [] as import('node:child_process').ChildProcess[], closed: [] as Promise<void>[],
  help: 'stdout' as 'stdout' | 'stderr' | 'broken', held: [] as number[], deadlines: [] as number[] }))
vi.mock('./kit/launchExecutable.js', () => ({
  captureLaunchExecutable: async () => ({ state: 'ready',
    // Each test's engine is an install of its own: its help is kept by the file's identity (nativeLaunch.ts).
    executable: { command: '/fixture/permission-engine', identity: fixture.identity, current: () => true },
    environment: { HOME: '/fixture/home', PATH: '/fixture/bin' },
  }),
  LAUNCH_LOCATION_VARIABLES: ['HOME', 'PATH'],
}))
// The probe's deadline, expired by a test the moment its child exits, before the loop has read its answer.
vi.mock('../lib/patientExec.js', async original => {
  const actual = await original<typeof import('../lib/patientExec.js')>()
  return { ...actual, patientDeadline: (ms: number, expire: () => void) => {
    // A probe macOS holds past its deadline: the deadline passes at once, so the test does not wait the 5 s. Every other
    // ask keeps its real deadline.
    fixture.deadlines.push(ms)
    if (fixture.held.includes(fixture.calls - 1)) { const timer = setTimeout(expire, 50); return () => clearTimeout(timer) }
    if (!fixture.expireAtExit) return actual.patientDeadline(ms, expire)
    fixture.expire = expire
    return () => {}
  } }
})
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, execFile: (file: string, args: string[], options: object, done: (...values: any[]) => void) => {
    expect(file).toBe('/fixture/permission-engine')
    expect([['--help'], ['--version']]).toContainEqual(args)
    const index = fixture.calls++
    if (fixture.pipes) fixture.pipeCount++
    // No engine, shell or owner's files: a private Node child prints its complete help.
    const inheritedPipe = `
      const fs=require('node:fs'), release=${JSON.stringify(join(fixture.root, 'release'))}, ended=${JSON.stringify(join(fixture.root, 'ended-' + index))};
      const exit=()=>{fs.writeFileSync(ended,'done');process.exit(0)};
      setInterval(()=>{if(fs.existsSync(release))exit()},25);setTimeout(exit,15000);
    `
    const script = fixture.pipes ? `
      const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(inheritedPipe)}],{stdio:['ignore',1,2]});
      process.stdout.write('Usage: fixture\\n  --permission-mode\\n');process.exit(0);
    ` : {
      stdout: 'process.stdout.write("Usage: fixture\\n  --permission-mode\\n")',
      // OpenCode 1.19.0: its whole help on standard error, nothing on standard output, exit 0.
      stderr: 'process.stderr.write("Usage: fixture\\n  --permission-mode\\n")',
      // An npm engine with no Node to run it: env's own complaint, exit 127.
      broken: 'process.stderr.write("/usr/bin/env: \\u2018node\\u2019: No such file or directory\\n");process.exit(127)',
    }[fixture.help]
    // macOS checking a program it has not seen before, past the probe's deadline: no answer, until it is killed.
    const child = actual.execFile(process.execPath, ['-e', fixture.held.includes(index) ? 'setTimeout(() => {}, 20000)'
      : args[0] === '--version' ? 'process.stdout.write("1.19.0\\n")' : script], options, done)
    fixture.children.push(child)
    // execFile adds its own close listener before it returns, so this one settles after the probe's slot is back (nativeLaunch.ts).
    fixture.closed.push(new Promise(settle => child.once('close', () => settle())))
    // Same check-phase stall as e2e/stall.e2e.ts. Node's native timeout loses
    // unread output here even though the child already exited successfully.
    if (fixture.expireAtExit) child.once('exit', () => fixture.expire?.())
    if (fixture.stall) setImmediate(() => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5_400) })
    return child
  } }
})
let installs = 0
beforeEach(() => {
  fixture.identity = `install-${++installs}`; fixture.calls = 0; fixture.stall = false; fixture.expireAtExit = false; fixture.expire = null
  fixture.pipes = false; fixture.pipeCount = 0; fixture.children = []; fixture.closed = []; fixture.help = 'stdout'; fixture.held = []; fixture.deadlines = []
  fixture.root = mkdtempSync(join(tmpdir(), 'native-probe-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  writeFileSync(join(fixture.root, 'release'), 'release private descendants')
  for (const child of fixture.children) if (child.exitCode === null) child.kill('SIGKILL')
  if (fixture.pipeCount) await vi.waitFor(() => {
    for (let index = 0; index < fixture.pipeCount; index++) expect(existsSync(join(fixture.root, 'ended-' + index))).toBe(true)
  }, { timeout: 3000 })
  rmSync(fixture.root, { recursive: true, force: true })
})

it('keeps a complete permission answer across a core stall without refusing or repeating the probe', async () => {
  fixture.stall = true
  const prepared = await inspectNativeLaunch('claude', { permissionMode: 'auto' })
  expect(prepared.ok).toBe(true)
  if (!prepared.ok) throw Error(prepared.detail)
  expect(await prepared.launch.permission({ permissionMode: 'auto' })).toBe('supported')
  expect(fixture.calls).toBe(1)
  expect(fixture.children[0]?.killed).toBe(false)
}, 15_000)

// A hold that ends as the probe's deadline passes: the child exited by itself meanwhile, and its exit and help are an
// answer still, as patientExec.ts reads one (an agent_resume held for good, e2e/stall.e2e.ts).
it('keeps the help of an engine that exited by itself as its deadline passed', async () => {
  fixture.expireAtExit = true
  const prepared = await inspectNativeLaunch('claude', { permissionMode: 'auto' })
  expect(prepared).toMatchObject({ ok: true })
  expect(fixture.calls).toBe(1)
}, 15_000)

it('holds inherited output pipes within a bound and recovers probe capacity after closing only its own streams', async () => {
  fixture.pipes = true
  // Eight installs asked at once: one probe each, whose descendants hold its pipes.
  const pending = Array.from({ length: 8 }, (_, index) => { fixture.identity = `held-${index}`; return inspectNativeLaunch('claude') })
  await vi.waitFor(() => expect(fixture.calls).toBe(8))
  fixture.identity = 'held-8'
  const held = { ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native', detail: 'Waiting to confirm the selected executable’s permission flags (/fixture/permission-engine).' }
  expect(await inspectNativeLaunch('claude')).toEqual(held)
  // A core stall restarts every probe's deadline at once (patientExec.ts), so all eight answer in one turn: none of their
  // slots is back yet when the test asks again.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600)
  let timer: ReturnType<typeof setTimeout> | undefined
  const answers = await Promise.race([Promise.all(pending), new Promise<'unsettled'>(done => { timer = setTimeout(() => done('unsettled'), 7000) })])
  clearTimeout(timer)
  expect(answers).toEqual(Array(8).fill(held))
  // Each native wrapper exited 0; the inherited pipes alone held its close.
  for (const child of fixture.children) { expect(child.exitCode).toBe(0); expect(child.killed).toBe(false) }
  // A probe's slot comes back only as its child settles, after the held answer (nativeLaunch.ts): wait for all eight.
  await Promise.all(fixture.closed)
  fixture.pipes = false
  // No answer is kept: the same install is asked again, and answers.
  fixture.identity = 'held-0'
  expect(await inspectNativeLaunch('claude')).toMatchObject({ ok: true })
  expect(fixture.calls).toBe(9)
}, 15_000)

it('reads help an engine prints to standard error, as OpenCode 1.19.0 does', async () => {
  fixture.help = 'stderr'
  const prepared = await inspectNativeLaunch('claude', { permissionMode: 'auto' })
  expect(prepared).toMatchObject({ ok: true })
  if (!prepared.ok) throw Error(prepared.detail)
  expect(await prepared.launch.permission({ permissionMode: 'auto' })).toBe('supported')
}, 15_000)

it('says in the engine\'s own words why an engine that ran and failed cannot run', async () => {
  fixture.help = 'broken'
  expect(await inspectNativeLaunch('codex', { permissionMode: 'auto' })).toEqual({ ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native',
    detail: 'Codex is installed but cannot run: /usr/bin/env: ‘node’: No such file or directory', refusal: 'ENGINE_CANNOT_RUN' })
}, 15_000)

// #3466 sends no permission mode by default: a launch with no flag of its own still asks the engine for its help, as auto
// mode's flag would, since that is what tells an engine that cannot run (or is still being downloaded) from one that can.
it('refuses, with its own reason, an engine that cannot run when the launch names no mode', async () => {
  fixture.help = 'broken'
  expect(await inspectNativeLaunch('codex', {})).toEqual({ ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native',
    detail: 'Codex is installed but cannot run: /usr/bin/env: ‘node’: No such file or directory', refusal: 'ENGINE_CANNOT_RUN' })
}, 15_000)

it('starts an engine that runs when the launch names no mode, with one probe of its help, whatever its help lists', async () => {
  const prepared = await inspectNativeLaunch('codex', {})
  expect(prepared).toMatchObject({ ok: true })
  if (!prepared.ok) throw Error(prepared.detail)
  expect(await prepared.launch.permission({})).toBe('supported')
  expect(fixture.calls).toBe(1)
}, 15_000)

// What an engine's help says, and that it runs, is a fact about the installed file. Asked at every launch, a restore or a
// held pass of many agents met the probes' cap of 8 and held the rest; a relaunch or fork asked twice.
it('asks an engine install for its help once, for launches that ask together and every launch after', async () => {
  const launches = await Promise.all(Array.from({ length: 12 }, () => inspectNativeLaunch('claude', {})))
  for (const launch of launches) expect(launch).toMatchObject({ ok: true })
  const relaunch = await inspectNativeLaunch('claude', { permissionMode: 'auto' })
  if (!relaunch.ok) throw Error(relaunch.detail)
  expect(await relaunch.launch.prepareHooks(0, () => true)).toBe(true)
  expect(await relaunch.launch.permission({ permissionMode: 'auto' })).toBe('supported')
  expect(fixture.calls).toBe(1)
}, 15_000)

it('asks again an install that failed, and one that changed', async () => {
  fixture.help = 'broken'
  expect(await inspectNativeLaunch('codex', {})).toMatchObject({ ok: false, refusal: 'ENGINE_CANNOT_RUN' })
  // Repaired around the same file (its Node installed): asked again, and it runs.
  fixture.help = 'stdout'
  expect(await inspectNativeLaunch('codex', {})).toMatchObject({ ok: true })
  expect(await inspectNativeLaunch('codex', {})).toMatchObject({ ok: true })
  expect(fixture.calls).toBe(2)
  // Upgraded, or its download finished: a new file, asked afresh.
  fixture.identity = 'upgraded'
  expect(await inspectNativeLaunch('codex', {})).toMatchObject({ ok: true })
  expect(fixture.calls).toBe(3)
}, 15_000)

// Right after an engine's update on a busy Mac, macOS checks the new file for 5 to 10 s on its first run, and the first
// agent was refused with NATIVE_LAUNCH_HELD. Killed, that run still lets macOS finish: the next one answers at once
// (measured, 2026-12-24). So a first look with no answer by its deadline is asked once more, under the same bound (#6090).
const askedAgain = () => vi.mocked(console.warn).mock.calls.map(([line]) => String(line)).filter((line) => line.includes('asked again'))

it('asks once more an engine whose first look found no answer by its deadline, and creates the agent', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fixture.held = [0]
  expect(await inspectNativeLaunch('codex', { permissionMode: 'auto' })).toMatchObject({ ok: true })
  expect(fixture.calls).toBe(2)
  expect(fixture.deadlines).toEqual([5_000, 5_000])
  // One line: the engine and both times, no path or arguments.
  expect(askedAgain()).toHaveLength(1)
  expect(askedAgain()[0]).toMatch(/^\[launch\] codex asked again after its deadline · first \d+ ms · second \d+ ms · answered$/)
}, 15_000)

it('switches an agent to another account\'s home with the same one retry', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fixture.held = [0]
  // core/agents/restartHome.ts: the launch in the agent's own home, then in the account's it moves to.
  expect(await inspectNativeLaunch('codex', { codexHome: '/fixture/home/.codex', permissionMode: 'auto' })).toMatchObject({ ok: true })
  expect(await inspectNativeLaunch('codex', { codexHome: '/fixture/home/.codex-b', permissionMode: 'auto' })).toMatchObject({ ok: true })
  expect(fixture.calls).toBe(2)
  expect(askedAgain()).toHaveLength(1)
}, 15_000)

it('refuses, as before, an engine that gave no answer twice, after two bounded asks and no third', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fixture.held = [0, 1]
  expect(await inspectNativeLaunch('codex', { permissionMode: 'auto' })).toMatchObject({ ok: false, error: 'NATIVE_LAUNCH_HELD' })
  expect(fixture.calls).toBe(2)
  // The bound: two asks of 5 s each, so a create waits about 10.5 s at most and never hangs (#5677).
  expect(fixture.deadlines).toEqual([5_000, 5_000])
  expect(askedAgain()[0]).toMatch(/· no answer$/)
}, 15_000)

it('asks an engine that answers at once only once: no launch is slower', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await inspectNativeLaunch('codex', { permissionMode: 'auto' })).toMatchObject({ ok: true })
  expect(fixture.calls).toBe(1)
  expect(askedAgain()).toEqual([])
}, 15_000)

it('does not ask again an engine that failed before its deadline', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fixture.help = 'broken'
  expect(await inspectNativeLaunch('codex', {})).toMatchObject({ ok: false, refusal: 'ENGINE_CANNOT_RUN' })
  expect(fixture.calls).toBe(1)
  expect(askedAgain()).toEqual([])
}, 15_000)

// A child that exited 0 by itself while a process it started holds its pipes was not running at its deadline: it is not
// asked again (final review, #6090).
it('does not ask again an engine that exited by itself while its pipes are held', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fixture.pipes = true
  fixture.expireAtExit = true
  await inspectNativeLaunch('codex', { permissionMode: 'auto' })
  expect(fixture.calls).toBe(1)
  expect(askedAgain()).toEqual([])
}, 15_000)

// One retry for each file: macOS checks a file once, so its later asks are not slow for that reason, and an engine that
// never answers waits about 16 s, not 21 (Windows' --version then --help, OpenCode's the same).
it('asks again only the first look of a file: OpenCode\'s version, then its help asked once', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fixture.held = [0]
  expect(await inspectNativeLaunch('opencode', {})).toMatchObject({ ok: true })
  expect(fixture.calls).toBe(3)
  expect(askedAgain()).toHaveLength(1)
}, 15_000)

it('holds, with no second retry, a file whose later ask has no answer either', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fixture.held = [0, 2]
  expect(await inspectNativeLaunch('opencode', {})).toMatchObject({ ok: false, error: 'NATIVE_LAUNCH_HELD' })
  expect(fixture.calls).toBe(3)
  expect(askedAgain()).toHaveLength(1)
}, 15_000)
