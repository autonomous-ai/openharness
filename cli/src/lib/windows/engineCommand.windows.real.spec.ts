/**
 * An engine's command on real Windows (../engineCommand.ts): there libuv's job ends a process with its starter, the engine
 * has its output files through the hidden Node, and a window can open. ../engineCommand.real.spec.ts runs the same on macOS
 * and Linux, which have none of these. The engine is a fake behind npm's own shim (testing/fakeEngineProgram.ts): the real
 * ones are never run. Windows only; it runs on Windows CI.
 *   cd cli && npx vitest run src/lib/windows/engineCommand.windows.real.spec.ts
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeEngineProgram, type FakeEngineProgram } from '../../testing/fakeEngineProgram.js'
import { removeRoot } from '../../testing/removeRoot.js'
import { alive } from '../../testing/spawnedRuns.js'
import { engineRunner, type EngineAnswer } from '../engineCommand.js'
import { engineRuns, outputFolder, type RunningCommand } from '../engineRuns.js'
import { modulesByPath, runPowershellAsync, type PowershellResult } from './powershell.js'

const SOURCE = new URL('../engineCommand.ts', import.meta.url).href
const RECORD = new URL('../engineRuns.ts', import.meta.url).href
const LOADER = new URL('../../../node_modules/tsx/dist/loader.mjs', import.meta.url).href
const NONE = { code: null, stdout: '', stderr: '' }
const BOUND = 1000
const LIMIT_MS = 300
const MINUTE = 60_000
const MIB = 1024 * 1024
/** Over what an output file of a left command may hold. */
const TOO_MUCH = 16 * MIB + 1
/** What a fake that waits writes to each output once it is let go. */
const MUCH = 512 * 1024
/** In a process of the test's: it ends once the process that started it has gone, or lets it. */
const ENDS_WITH_ITS_INPUT = "process.stdin.once('end', () => process.exit(0)).resume()"

/** Says in the file OPENED each visible window of a console's classes that was not there at its first look. It looks every
 *  40 ms, a dot in the file LOOKS before each look, until there is a file STOP. First of all it says in the file SESSION
 *  whether a person can see its session, and that one's id: a session no person sees (SSH's, a service's) shows no window.
 *  Once there is a file PROCESS, it asks the console of the process named there whether a person sees it, has in OPENED
 *  that one does or that it could not be asked, and makes the file ASKED. Before its first look it asks the same of the
 *  desktop, which a person sees, and of its own hidden console, and has a wrong answer in OPENED. */
const WATCHER = String.raw`
$id = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
$seen = if ([Environment]::UserInteractive -and $id -ne 0) { 'interactive' } else { 'not interactive' }
[System.IO.File]::WriteAllText($env:SESSION, "$seen, session $id.")
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class ConsoleWindows {
  delegate bool EnumProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
  static readonly string[] Classes = { "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow" };
  static string Program(uint pid) {
    try { return Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { return "gone"; }
  }
  static string ClassOf(IntPtr window) {
    StringBuilder name = new StringBuilder(256);
    GetClassName(window, name, name.Capacity);
    return name.ToString();
  }
  static List<string> Shown() {
    List<string> shown = new List<string>();
    EnumWindows(delegate (IntPtr window, IntPtr data) {
      string name = ClassOf(window);
      if (Array.IndexOf(Classes, name) < 0 || !IsWindowVisible(window)) return true;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      shown.Add(name + " " + window.ToInt64() + " of " + pid + " " + Program(pid));
      return true;
    }, IntPtr.Zero);
    return shown;
  }
  // A console started hidden has a window too, which is never visible. One that a terminal shows has a window of the
  // terminal's class, which is not visible itself.
  static bool Seen(IntPtr window) {
    return IsWindowVisible(window) || ClassOf(window) == "PseudoConsoleWindow";
  }
  // A process has one console at most, so this one lets go of its own: from then on it writes to files alone.
  static string ConsoleOf(uint pid) {
    FreeConsole();
    if (!AttachConsole(pid)) return "the console of " + pid + " could not be asked: " + Marshal.GetLastWin32Error();
    IntPtr window = GetConsoleWindow();
    string seen = Seen(window) ? "a person sees the console of " + pid + ": " + ClassOf(window) + " " + window.ToInt64() : null;
    FreeConsole();
    return seen;
  }
  public static void Look(string looks, string process, string asked, string stop, string said) {
    List<string> before = Shown();
    List<string> opened = new List<string>();
    if (!Seen(GetDesktopWindow())) opened.Add("the desktop is said not to be seen");
    if (Seen(GetConsoleWindow())) opened.Add("its own hidden console is said to be seen");
    DateTime giveUp = DateTime.UtcNow.AddSeconds(60);
    while (!File.Exists(stop) && DateTime.UtcNow < giveUp) {
      File.AppendAllText(looks, ".");
      Thread.Sleep(40);
      foreach (string window in Shown()) if (!before.Contains(window) && !opened.Contains(window)) opened.Add(window);
      if (!File.Exists(process) || File.Exists(asked)) continue;
      string ofConsole = ConsoleOf(uint.Parse(File.ReadAllText(process)));
      if (ofConsole != null) opened.Add(ofConsole);
      File.WriteAllText(asked, "");
    }
    File.WriteAllLines(said, opened);
  }
}
'@
[ConsoleWindows]::Look($env:LOOKS, $env:PROCESS, $env:ASKED, $env:STOP, $env:OPENED)
[Environment]::Exit(0)
`

let dir = ''
let dataDir = ''
let fake: FakeEngineProgram
let lines: string[] = []
let toEnd: Array<() => unknown> = []
const at = (name: string): string => join(dir, name)
const folder = (name: string): string => { mkdirSync(at(name)); return at(name) }
const record = (): unknown[] => JSON.parse(readFileSync(join(dataDir, 'engine-runs.json'), 'utf8')) as unknown[]
/** The commands' output folders. */
const folders = (): string[] => {
  const outputs = join(dataDir, 'engine-output')
  return existsSync(outputs) ? readdirSync(outputs) : []
}
const log = (line: string): void => { lines.push(line) }
const runs = () => engineRuns(dataDir, log)
/** What [look] says, once it says something. */
async function soon<T>(look: () => T | null | Promise<T | null>, waitMs = 20_000): Promise<T> {
  for (const giveUp = Date.now() + waitMs; ;) {
    const seen = await look()
    if (seen) return seen
    if (Date.now() > giveUp) throw new Error(`not in time: ${look}`)
    await sleep(20)
  }
}
const gone = (...pids: number[]): Promise<boolean> => soon(() => !pids.some(alive))

/** A fake in a folder of its own, gone by the test's end. */
function engine(name: string): FakeEngineProgram {
  const made = fakeEngineProgram(folder(name))
  toEnd.push(() => made.cleanup())
  return made
}

interface Harness {
  pid: number
  kill(): void
  closeInput(): void
  /** The first line it said. */
  said(): Promise<unknown>
  /** Its exit code, or the signal that ended it; null while it runs. */
  status(): number | string | null
}

const args = (script: string): string[] => ['--import', LOADER, '--input-type=module', '-e', `
  import { writeSync } from 'node:fs'
  const { engineRunner, notOver } = await import(${JSON.stringify(SOURCE)})
  const { engineRuns } = await import(${JSON.stringify(RECORD)})
  const say = (what) => writeSync(1, JSON.stringify(what) + '\\n')
  ${script}
`]

/** A process of Harness's that runs [script]. */
function harness(script: string): Harness {
  const child = spawn(process.execPath, args(script), { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  // TerminateProcess, as any signal is on Windows.
  const kill = (): void => { child.kill('SIGKILL') }
  toEnd.push(kill)
  let [text, closed] = ['', false]
  child.stdout.setEncoding('utf8').on('data', (data: string) => { text += data })
  child.once('close', () => { closed = true })
  return {
    pid: child.pid!,
    kill,
    closeInput: () => { child.stdin.end() },
    said: () => soon(() => {
      if (text.includes('\n')) return JSON.parse(text.split('\n')[0]!) as unknown
      if (closed) throw new Error('it ended, and said nothing')
      return null
    }),
    status: () => child.exitCode ?? child.signalCode,
  }
}

/** A script's call that runs the fake. */
const call = (words: string[], timeMs: number): string =>
  `await engineRunner(${JSON.stringify({ engine: 'codex', bin: fake.bin, maxBytes: BOUND })})(${JSON.stringify(words)}, ${timeMs})`
/** The same from this process. */
const run = (words: string[], timeMs: number, waitMs?: number): Promise<EngineAnswer> =>
  engineRunner({ engine: 'codex', bin: fake.bin, maxBytes: MIB, dataDir, log })(words, timeMs, waitMs)

/** The command [starter] started, once it runs and is whole in the record. */
async function started(starter: Harness): Promise<RunningCommand> {
  const running = await soon(async () => {
    if (starter.status() !== null) throw new Error(`its starter has ended: ${starter.status()}`)
    const [command] = await runs().running()
    return command?.pid ? command : null
  })
  await fake.pid()
  return running
}

/** Its starter gone, [command] ends by itself, all it had written, and the hidden Node with it; the next call finds it gone,
 *  and runs. */
async function endsByItself(command: RunningCommand): Promise<void> {
  const pid = await fake.pid()
  expect(command.pid).not.toBe(pid)
  expect([command.pid!, pid].filter(alive)).toEqual([command.pid, pid])
  fake.go()
  expect(await fake.ended()).toBe('wrote it all')
  await gone(command.pid!, pid)
  expect(record()).toHaveLength(1)
  expect(await run(['plugin', 'list'], 20_000)).toMatchObject({ code: 3 })
  expect(lines).toEqual([`[engine] codex ${command.words} ended after 1 minute · pid ${command.pid}`])
  nothingLeft()
}

/** No entry, no file, and no signal reached a fake. */
function nothingLeft(): void {
  expect(record()).toEqual([])
  expect(folders()).toEqual([])
  expect(fake.signals()).toBeNull()
}

describe.runIf(process.platform === 'win32')('an engine\'s command on real Windows', { timeout: 60_000 }, () => {
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-command-')))
    dataDir = folder('data')
    vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
    // The shim runs the fake on the node it finds there.
    vi.stubEnv('PATH', [dirname(process.execPath), join(process.env.SystemRoot ?? '', 'System32')].join(';'))
    lines = []
    toEnd = []
    fake = engine('engine')
  })
  afterEach(async () => {
    // What starts a fake first.
    for (const end of toEnd.reverse()) await end()
    vi.unstubAllEnvs()
    await removeRoot(dir)
  }, 30_000)

  it.each<[string, (starter: Harness) => void, number | string]>([
    ['the end of its starter by another process', (starter) => starter.kill(), 'SIGKILL'],
    ['its starter\'s exit', (starter) => starter.closeInput(), 0],
  ])('goes on past %s', async (_, end, as) => {
    const starter = harness(`${ENDS_WITH_ITS_INPUT}\n${call(['plugin', 'add', 'wait'], MINUTE)}`)
    const running = await started(starter)
    expect(running).toMatchObject({ engine: 'codex', words: 'plugin add', left: false })
    end(starter)
    await soon(() => starter.status() !== null)
    expect(starter.status()).toBe(as)
    expect(await run(['plugin', 'list'], 20_000, 0)).toEqual({ ...NONE, busy: true, running: { ...running, left: true } })
    await endsByItself(running)
  })

  it('goes on past its time, and its starter ends by itself', async () => {
    const starter = harness(`say(${call(['plugin', 'add', 'wait'], LIMIT_MS)})\nprocess.exitCode = 7`)
    const { running, ...answer } = await starter.said() as EngineAnswer
    expect(answer).toEqual({ ...NONE, timedOut: true })
    await soon(() => starter.status() !== null)
    expect(starter.status()).toBe(7)
    expect(await runs().running()).toEqual([running])
    await endsByItself(running!)
  })

  it('goes on past too much output', async () => {
    const starter = harness(`say(${call(['plugin', 'add', 'flood'], 20_000)})`)
    expect(await starter.said()).toEqual({ ...NONE, stdout: 'x'.repeat(BOUND) })
    expect(await fake.ended()).toBe('wrote it all')
    await soon(() => starter.status() !== null)
    nothingLeft()
    expect(await run(['plugin', 'list'], 20_000)).toMatchObject({ code: 3 })
    nothingLeft()
  })

  it('hung, goes on past its daemon: a restarted one lists it, says its line, and starts none of its engine in any home', async () => {
    const other = engine('other')
    // What ends the daemon is the end of the process above it, as it would the one that supervises it.
    const daemon = args(`${ENDS_WITH_ITS_INPUT}\nsay(${call(['plugin', 'add', 'wait'], LIMIT_MS)})`)
    const above = harness(`
      const { spawn } = await import('node:child_process')
      spawn(process.execPath, ${JSON.stringify(daemon)}, { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true }).once('exit', () => process.exit(1))
    `)
    const { running } = await above.said() as EngineAnswer
    const [{ by }] = record() as [{ by: number }]
    expect(by).not.toBe(above.pid)
    expect(alive(by)).toBe(true)
    above.kill()
    await gone(above.pid, by)
    const pid = await fake.pid()

    const restarted = harness(`
      const run = (options, env) => engineRunner({ maxBytes: ${BOUND}, env: { ...process.env, ...env }, ...options })(['plugin', 'list'], 20000)
      const codex = { engine: 'codex', bin: ${JSON.stringify(fake.bin)} }
      const listed = await engineRuns(process.env.ADAPTER_DATA_DIR).running()
      const answers = [await run(codex), await run(codex, { CODEX_HOME: ${JSON.stringify(folder('home'))} })]
      const claude = await run({ engine: 'claude', bin: ${JSON.stringify(other.bin)} })
      say({ listed, answers, lines: answers.map((answer) => notOver('codex', answer)), claude })
    `)
    const busy = { ...NONE, busy: true, running }
    const line = { reason: 'busy', line: 'Codex has been working (plugin add) for 1 minute. Try again in a minute.' }
    expect(await restarted.said()).toEqual({
      listed: [running], answers: [busy, busy], lines: [line, line], claude: { code: 3, stdout: expect.any(String), stderr: 'warned\n' },
    })
    expect(readFileSync(join(at('engine'), 'started'), 'utf8')).toBe(`${pid}\n`)
    expect(other.signals()).toBeNull()
    await endsByItself(running!)
  })

  it('has a hidden Node that lives as long as it does, and an output folder that goes once it has ended', async () => {
    const { running, ...answer } = await run(['plugin', 'add', 'wait'], LIMIT_MS)
    expect(answer).toEqual({ ...NONE, timedOut: true })
    const pid = await fake.pid()
    const both = [running!.pid!, pid]
    expect(new Set(both).size).toBe(2)
    expect(both.filter(alive)).toEqual(both)
    expect(folders()).toHaveLength(1)
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    await gone(...both)
    // Said last, once its folder and its entry have gone.
    await soon(() => lines.at(-1) === `[engine] codex plugin add ended after 1 minute · pid ${running!.pid}`)
    nothingLeft()
  })

  it('has an output file it holds open emptied past 16 MiB, and writes on at its new end', async () => {
    const starter = harness(call(['plugin', 'add', 'wait', String(TOO_MUCH)], MINUTE))
    const { pid } = await started(starter)
    const stdout = join(outputFolder(dataDir, folders()[0]!), 'stdout')
    await soon(() => statSync(stdout).size === TOO_MUCH)
    starter.kill()
    await gone(starter.pid)
    expect(await runs().look()).toBe(1)
    expect(lines).toEqual([`[engine] codex plugin add wrote over 16 MiB, its output was emptied · pid ${pid}`])
    expect(statSync(stdout).size).toBe(0)
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    await gone(pid!, await fake.pid())
    const written = readFileSync(stdout, 'utf8')
    expect([written.length, ...new Set(written)]).toEqual([MUCH, 'x'])
    expect(await run(['plugin', 'list'], 20_000)).toMatchObject({ code: 3 })
    nothingLeft()
  })

  it('opens no window', async (context) => {
    let over: PowershellResult | null = null
    const files = { SESSION: at('session'), LOOKS: at('looks'), PROCESS: at('process'), ASKED: at('asked'), STOP: at('stop'), OPENED: at('opened') }
    const watcher = runPowershellAsync(`${modulesByPath()}\n${WATCHER}`, files, 100_000).then((result) => over = result)
    const stopped = async (): Promise<PowershellResult> => {
      writeFileSync(files.STOP, '')
      return await watcher
    }
    toEnd.push(stopped)
    const text = (file: string): string => existsSync(file) ? readFileSync(file, 'utf8') : ''
    const until = (said: () => boolean, waitMs?: number): Promise<boolean> => soon(() => {
      if (over) throw new Error(`no one looks: ${JSON.stringify(over)}`)
      return said()
    }, waitMs)
    /** A whole look from now on: the next may have begun before. */
    const look = async (waitMs?: number): Promise<void> => {
      const from = text(files.LOOKS).length
      await until(() => text(files.LOOKS).length > from + 1, waitMs)
    }
    await until(() => text(files.SESSION).endsWith('.'), 60_000)
    const session = text(files.SESSION)
    if (!session.startsWith('interactive')) {
      await stopped()
      context.skip(`Nothing is proven of its windows: no person can see this session (${session})`)
    }
    // PowerShell starts, and compiles what looks.
    await look(60_000)
    const answer = run(['plugin', 'add', 'wait'], MINUTE)
    // Whole at once, as it is read once.
    writeFileSync(at('pid'), String(await fake.pid()))
    renameSync(at('pid'), files.PROCESS)
    await until(() => existsSync(files.ASKED))
    await look()
    fake.go()
    expect(await answer).toMatchObject({ code: 0 })
    await look()
    expect(await stopped()).toEqual({ status: 0, stdout: '', stderr: '' })
    expect(text(files.OPENED)).toBe('')
    nothingLeft()
  }, 120_000)
})
