/**
 * The tools of the dial's checks on Windows (harness/windowsDaemon.ts and scripts/windows-dial-e2e/desk.mts), on every
 * platform: what they decide with nothing started. What they do on Windows is dialWindows.e2e.ts's and the hand
 * checks' (scripts/windows-dial-e2e/README.md).
 */
import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { modulesByPath, runPowershellAsync } from '../src/lib/windows/powershell.js'
import { consoleWindowsDuring } from './harness/consoleWindows.js'
import { CLI_ROOT, until } from './harness/daemon.js'
import { besideEnvironment, endedWithin, ownHomes, sealedPath } from './harness/windowsDaemon.js'

const DESK = join(CLI_ROOT, 'scripts', 'windows-dial-e2e', 'desk.mts')
const CONSOLE = join(CLI_ROOT, 'scripts', 'windows-dial-e2e', 'console.ps1')

// The CI shard sets E2E_ARTIFACTS_DIR and every desk inherits it: with it set, a harness that registered vitest's hooks
// as it was imported ended the desk before it read its arguments (2026-11-21). Set here so every machine runs as CI does.
const ARTIFACTS = mkdtempSync(join(tmpdir(), 'desk-artifacts-'))
afterAll(() => rmSync(ARTIFACTS, { recursive: true, force: true }))

/** The desk run with [args]: its exit code and what it said on stderr. */
function desk(args: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const env = { ...process.env, E2E_ARTIFACTS_DIR: ARTIFACTS }
    execFile(process.execPath, ['--import', 'tsx', DESK, ...args], { cwd: CLI_ROOT, env, timeout: 60_000 }, (error, _stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stderr }))
  })
}

/** [promise], or a failure naming [what] once [ms] have passed. */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: not within ${ms / 1000} s`)), ms) })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/**
 * The desk as bundle.mjs builds it for a machine with no checkout, built into a folder outside this one, so no
 * node_modules is up its tree, and started there with none of the variables that reach the checkout's modules or the
 * run's (NODE_OPTIONS, NODE_PATH, E2E_*, VITEST*). [run] gets the desk, what it says, and its exit; the desk is ended
 * and the folder deleted after it, whatever happens.
 */
async function bundledDesk(run: (desk: {
  child: ChildProcessByStdio<Writable, Readable, Readable>
  said: (test: (line: string) => boolean, ms: number, what: string) => Promise<void>
  exited: Promise<number | null>
  stderr: () => string
}) => Promise<void>): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), 'desk-bundle-'))
  let child: ChildProcessByStdio<Writable, Readable, Readable> | undefined
  let exited: Promise<number | null> | undefined
  let failed = true
  try {
    await promisify(execFile)(process.execPath, [join('scripts', 'windows-dial-e2e', 'bundle.mjs'), out], { cwd: CLI_ROOT, timeout: 240_000 })
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(NODE_OPTIONS|NODE_PATH|E2E_.*|VITEST.*)$/i.test(name)))
    env.E2E_ARTIFACTS_DIR = ARTIFACTS
    const desk = spawn(process.execPath, [join(out, 'cli', 'scripts', 'windows-dial-e2e', 'desk.mjs')], { cwd: out, env, stdio: ['pipe', 'pipe', 'pipe'] })
    child = desk
    // A desk that ended takes no quit: its exit and what it said are the failure, not a write's EPIPE.
    desk.stdin.on('error', () => {})
    let stderr = ''
    desk.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    const ended = new Promise<number | null>((resolve) => desk.once('close', (code) => resolve(code)))
    exited = ended
    const lines: string[] = []
    const heard = new EventEmitter()
    createInterface({ input: desk.stdout }).on('line', (line) => { lines.push(line); heard.emit('line') })
    const said = (test: (line: string) => boolean, ms: number, what: string): Promise<void> => within(new Promise<void>((resolve, reject) => {
      const check = (): void => { if (lines.some(test)) { heard.off('line', check); resolve() } }
      heard.on('line', check)
      void ended.then((code) => { heard.off('line', check); reject(new Error(`the desk ended (${code}) before ${what}`)) })
      check()
    }), ms, what).catch((error: Error) => {
      // What the desk printed is all a run keeps of it: its daemon's log goes with the daemon's root.
      throw new Error(`${error.message}\n${[...lines.slice(-20), stderr].join('\n')}`)
    })
    await run({ child: desk, said, exited: ended, stderr: () => stderr })
    failed = false
  } finally {
    // A quit first, so the desk ends its daemon and the terminal host that outlives it, which a kill leaves running on
    // Windows; a desk that does not end on it is killed, and its end awaited, since on Windows the folder it runs in
    // cannot be deleted while it lives.
    const running = child && child.exitCode === null && child.signalCode === null ? child : undefined
    const end = exited
    if (running && end) {
      running.stdin.end('quit\n')
      await within(end, 60_000, 'the desk\'s end').catch(() => {
        running.kill()
        return within(end, 10_000, 'the killed desk\'s end').catch(() => null)
      })
    }
    // A folder left behind is not the failure of a run that failed: the run's own failure is.
    try {
      rmSync(out, { recursive: true, force: true, maxRetries: 5 })
    } catch (error) {
      if (!failed) throw error
      console.warn(`the bundled desk's folder is left: ${(error as Error).message}`)
    }
  }
}

describe('the Windows dial tools', () => {
  it('a sealed daemon finds programs only in Windows\' own folders, never the account\'s', () => {
    expect(sealedPath('C:\\Windows').split(';')).toEqual([
      'C:\\Windows\\System32', 'C:\\Windows', 'C:\\Windows\\System32\\Wbem', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
    ])
  })

  // On the Dell a herdr started with the owner's profile put its Codex hook into the owner's ~/.codex (2026-11-20).
  it('what a desk starts beside its sealed daemon has every home in the desk\'s root, and nothing of the account\'s', () => {
    const owner = join('C:', 'Users', 'Owner')
    const account = {
      USERPROFILE: owner, HOME: owner, APPDATA: join(owner, 'AppData', 'Roaming'), LOCALAPPDATA: join(owner, 'AppData', 'Local'),
      TEMP: join(owner, 'AppData', 'Local', 'Temp'), CODEX_HOME: join(owner, '.codex'), CLAUDE_CONFIG_DIR: join(owner, '.claude'),
      HARNESS_DEVICES_DIR: join(owner, '.harness', 'devices'), XDG_CONFIG_HOME: join(owner, '.config'),
      PATH: 'C:\\Windows\\System32;C:\\run\\herdr', SystemRoot: 'C:\\Windows',
    }
    const root = join('C:', 'run', 'harness-dial-win-x')
    const env = besideEnvironment(root, account)
    for (const name of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) {
      expect(env[name], name).toMatch(new RegExp(`^${root.replace(/[\\.]/g, '\\$&')}[\\\\/]`))
    }
    expect(Object.entries(env).filter(([, value]) => value?.includes(owner))).toEqual([])
    // What a program needs to start, and to find herdr and the stand-in engines.
    expect(env).toMatchObject({ PATH: account.PATH, SystemRoot: 'C:\\Windows' })
  })

  // On the VM a desk on the account dropped the caller's CLAUDE_CONFIG_DIR, and its daemon put the dial's plugin and
  // hooks into the test user's real ~/.claude (2026-11-20).
  it('a desk on the account passes on the engine homes its caller named, and names none it did not', () => {
    const owner = join('C:', 'Users', 'Tester')
    const account = { USERPROFILE: owner, CLAUDE_CONFIG_DIR: join('C:', 'run', 'claude'), CODEX_HOME: join('C:', 'run', 'codex') }
    expect(ownHomes(owner, account)).toMatchObject({ CLAUDE_CONFIG_DIR: account.CLAUDE_CONFIG_DIR, CODEX_HOME: account.CODEX_HOME })
    const unnamed = ownHomes(owner, { USERPROFILE: owner })
    expect(Object.keys(unnamed)).not.toContain('CLAUDE_CONFIG_DIR')
    expect(Object.keys(unnamed)).not.toContain('CODEX_HOME')
  })

  it('a close waits a bounded time for a daemon a forced end did not end, and names its pid', async () => {
    await expect(endedWithin(new Promise<void>(() => {}), 50, 4242)).rejects.toThrow('the daemon (pid 4242) did not end in 0.05 s after taskkill')
    await expect(endedWithin(Promise.resolve(), 50, 4242)).resolves.toBeUndefined()
  })

  it('a stand-in desk is sealed unless --own-account names the account, which no other mode takes', async () => {
    expect(await desk(['--sealed'])).toEqual({ code: 2, stderr: expect.stringContaining('--sealed is no argument of the desk') })
    expect(await desk(['--dial-read', 'COM3', '--out', 'read.json', '--serial-bin', 'C:\\h\\harness-serial.exe', '--own-account']))
      .toEqual({ code: 2, stderr: expect.stringContaining('--own-account does not go with this mode') })
  })

  it.runIf(process.platform !== 'win32')('the desk takes --own-account, and then stops where it is not Windows', async () => {
    expect(await desk(['--own-account'])).toEqual({ code: 1, stderr: 'the desk runs on Windows\n' })
  })

  // The bundled desk, built to run where there is no checkout (scripts/windows-dial-e2e/README.md), stopped as it loaded
  // three ways (2026-11-25): a vitest export its stub lacked, tsx resolved as daemon.ts was imported, and the firmware
  // version fakeDial.ts reads from outside the bundle.
  it.runIf(process.platform !== 'win32')('the bundled desk loads all it imports with no checkout, and then stops where it is not Windows', async () => {
    await bundledDesk(async ({ exited, stderr }) => {
      const code = await within(exited, 60_000, 'the desk\'s end')
      expect({ code, stderr: stderr() }).toEqual({ code: 1, stderr: expect.stringContaining('the desk runs on Windows') })
    })
  }, 480_000)

  // Its limit is past the sum of its steps' own, so the step that is late names itself.
  it.runIf(process.platform === 'win32')('the bundled desk runs its stand-in with no checkout, to the dial\'s first list, and quits', async () => {
    await bundledDesk(async ({ child, said, exited, stderr }) => {
      await said((line) => line.startsWith('{"desk":'), 120_000, 'the desk\'s first line')
      await said((line) => line.includes('"t":"agents.end"'), 45_000, 'the first list')
      child.stdin.write('quit\n')
      const code = await within(exited, 90_000, 'the desk\'s end after quit')
      expect(code, stderr()).toBe(0)
    })
  }, 600_000)

  it('a program beside a desk names the desk\'s root by its whole path, and the program to run', async () => {
    expect(await desk(['--beside', 'root', '--run', 'C:\\h\\herdr.exe']))
      .toEqual({ code: 2, stderr: expect.stringContaining('--beside takes the whole path of a sealed desk\'s root') })
    expect(await desk(['--beside', 'C:\\run\\root', 'C:\\h\\herdr.exe']))
      .toEqual({ code: 2, stderr: expect.stringContaining('--beside needs --run <program>') })
    expect(await desk(['--beside', 'C:\\run\\root', '--run']))
      .toEqual({ code: 2, stderr: expect.stringContaining('--beside needs --run <program>') })
  })

  it.runIf(process.platform !== 'win32')('the desk takes a program beside it, its arguments as they are, and then stops where it is not Windows', async () => {
    expect(await desk(['--beside', 'C:\\run\\root', '--run', 'C:\\h\\wezterm.exe', 'start', '--', 'C:\\h\\herdr.exe']))
      .toEqual({ code: 1, stderr: 'the desk runs on Windows\n' })
  })

  // On the VM a program's UTF-8 output came back as `Nguyá»…n` (2026-11-20, the VM notes' Final head §7): in the task's
  // headless conhost the wrapper's PowerShell has no console whose code page it can set, so .NET's encoding for a
  // program's output fell back to the ANSI page. Read as text: no PowerShell runs here.
  it('console.ps1\'s wrapper sets the encoding a program\'s output is read in, with no console, before it runs the script', () => {
    const wrapper = /@'\r?\n([\s\S]*?)\r?\n'@/.exec(readFileSync(CONSOLE, 'utf8'))![1]
    const runs = wrapper.indexOf('& $program')
    const cached = wrapper.indexOf("[Console].GetField('_outputEncoding', [Reflection.BindingFlags]'NonPublic,Static').SetValue($null, $utf8)")
    const input = wrapper.indexOf('$OutputEncoding = $utf8')
    expect(wrapper).toMatch(/^\s*\$utf8 = New-Object Text\.UTF8Encoding \$false$/m)
    expect([cached, input].every((at) => at >= 0 && at < runs)).toBe(true)
    // The setter alone throws with no console, unseen: one way, the one that holds.
    expect(wrapper).not.toContain('[Console]::OutputEncoding =')
  })

  // Whose a window is by what led to it: src/testing/consoleWindows.spec.ts, on every platform.
  it.runIf(process.platform === 'win32')('the watch for console windows tells ours, also once the program that started it has gone, from the computer\'s own, and sees no hidden one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'console windows '))
    const log = vi.spyOn(console, 'log')
    const shows = (name: string): string => `ping -n 3 127.0.0.1 >nul & echo ended> ${name}`
    const ended = (name: string): Promise<boolean> => until(`the end of ${name}`, () => existsSync(join(dir, name)), 60_000)
    /** cmd.exe with no console of its own: what it runs opens one. */
    const cmd = (command: string, options: object = { detached: true }): void => {
      spawn('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { cwd: dir, stdio: 'ignore', windowsVerbatimArguments: true, ...options }).unref()
    }
    // Windows' own service starts this one: no program of this run led to it.
    const create = `${modulesByPath('CimCmdlets')}\n[void](Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:LINE; CurrentDirectory = $env:DIR })`
    // Where Windows Terminal shows the consoles, it stands before the program, and for whom it is started nobody can say.
    const TERMINAL = String.raw`\w+ of (WindowsTerminal|OpenConsole)\.exe < svchost\.exe, for a program it does not name`
    // It starts itself again and ends a second later; only then does the second one open its window.
    writeFileSync(join(dir, 'left.cjs'), `const { spawn } = require('node:child_process')
      const run = (file, args) => spawn(file, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: file === 'cmd.exe' }).unref()
      const gone = (pid) => { try { process.kill(pid, 0) } catch { return true } }
      if (process.argv[2] === 'first') { run(process.execPath, ['left.cjs']); setTimeout(() => {}, 1_000) }
      else {
        const look = setInterval(() => {
          if (!gone(process.ppid)) return
          clearInterval(look)
          run('cmd.exe', ['/d', '/s', '/c', ${JSON.stringify(`"${shows('left')}"`)}])
        }, 50)
      }`)
    /** What [work] showed: the windows of ours, and the lines logged of the others. */
    const watched = async (work: () => Promise<void>): Promise<{ ours: string; logged: string[] }> => {
      log.mockClear()
      const ours = await consoleWindowsDuring(dir, work)
      return { ours, logged: log.mock.calls.flat().map(String) }
    }
    /** Ours, by [programs]; where Windows Terminal shows it, unknown and logged. */
    const oursOr = (programs: string) => new RegExp(`^(\\w+ of ${programs}|\\[windows\\] unknown: ${TERMINAL})$`, 'im')
    try {
      const seen = await watched(async () => { cmd(shows('seen')); await ended('seen') })
      expect(seen.ours || seen.logged.join('\n')).toMatch(oursOr(String.raw`ping\.exe < cmd\.exe < node\.exe`))
      const left = await watched(async () => {
        spawn(process.execPath, ['left.cjs', 'first'], { cwd: dir, detached: true, stdio: 'ignore' }).unref()
        await ended('left')
      })
      expect(left.ours || left.logged.join('\n')).toMatch(oursOr(String.raw`ping\.exe < cmd\.exe < node\.exe < node\.exe < node\.exe`))
      expect((await watched(async () => { cmd(shows('hidden'), { windowsHide: true }); await ended('hidden') })).ours).toBe('')
      const theirs = await watched(async () => {
        expect(await runPowershellAsync(create, { LINE: `cmd.exe /d /c "${shows('theirs')}"`, DIR: dir }, 60_000)).toMatchObject({ status: 0, stderr: '' })
        await ended('theirs')
      })
      expect(theirs.ours).toBe('')
      // It names its starters; or Windows Terminal shows it, which names none: unknown. Not logged at all, it was taken for
      // ours as Windows Terminal showed it (#5779, x64).
      expect(theirs.logged).toContainEqual(expect.stringMatching(
        new RegExp(String.raw`^\[windows\] (not ours: \w+ of cmd\.exe < WmiPrvSE\.exe < svchost\.exe < services\.exe|unknown: ${TERMINAL})$`, 'i')))
    } finally {
      log.mockRestore()
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  })
})
