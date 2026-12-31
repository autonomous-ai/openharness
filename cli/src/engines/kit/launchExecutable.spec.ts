import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { alive } from '../../testing/spawnedRuns.js'
let root = ''
const execPath = process.execPath
afterEach(() => { process.execPath = execPath; vi.unstubAllEnvs(); vi.resetModules(); if (root) rmSync(root, { recursive: true, force: true }); root = '' })
async function fixture() {
  root = mkdtempSync(join(tmpdir(), 'launch-executable-'))
  const bin = join(root, 'bin'); mkdirSync(bin)
  // The search also looks beside the Node running it (npmRuntimeBins). The suite's own Node is the machine's, and on a
  // Mac with Homebrew's Node that folder is npm's global bin, real Codex and OpenCode in it: every absence read 'ready'.
  process.execPath = join(root, 'runner-node', 'bin', 'node')
  vi.stubEnv('HOME', root); vi.stubEnv('USERPROFILE', root); vi.stubEnv('PATH', bin); vi.stubEnv('OPENCODE_PATH', '')
  vi.resetModules()
  return { bin, ...await import('./launchExecutable.js') }
}
it('captures an absolute executable once and detects its replacement', async () => {
  const { bin, captureLaunchExecutable } = await fixture()
  // A Windows launch runs a program file, never a bare name (`windowsPrograms`).
  const file = join(bin, process.platform === 'win32' ? 'opencode.exe' : 'opencode'); writeFileSync(file, 'fixture', { mode: 0o700 })
  const result = await captureLaunchExecutable('opencode', '')
  expect(result.state).toBe('ready')
  if (result.state !== 'ready') throw new Error('fixture was held')
  expect(result.executable.command).toBe(file)
  expect(result.executable.current()).toBe(true)
  writeFileSync(file, 'upgraded fixture')
  expect(result.executable.current()).toBe(false)
})
it('distinguishes complete absence from inaccessible or ambiguous candidates', async () => {
  const { bin, captureLaunchExecutable } = await fixture()
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'install' })
  const file = join(bin, 'opencode'); writeFileSync(file, 'fixture'); chmodSync(file, 0o600)
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held' })
  rmSync(file); mkdirSync(file)
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held' })
  vi.stubEnv('PATH', 'relative')
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held' })
})
it('looks past a search-path folder this account may not enter, and still never installs with nothing found after it', async () => {
  // A Harness Team account: Homebrew's bin is on every account's PATH (/etc/paths.d/homebrew), its owner's alone (770).
  // The folder beside Harness's Node is left out: it is the machine's own, and could hold a real engine.
  vi.doMock('../../lib/engineLaunch.js', async (actual) => ({ ...await actual<object>(), npmEngineBins: () => [] }))
  const { bin, captureLaunchExecutable } = await fixture()
  vi.doUnmock('../../lib/engineLaunch.js')
  const locked = join(root, 'locked'); mkdirSync(locked); writeFileSync(join(locked, 'opencode'), 'theirs', { mode: 0o700 }); chmodSync(locked, 0o000)
  try {
    vi.stubEnv('PATH', [locked, bin].join(':'))
    // Nothing it can run after it: held, never installed over what the locked folder may hold.
    // Naming the file it could not reach.
    expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held', detail: `Waiting to confirm access to the selected engine executable (${join(locked, 'opencode')}).` })
    const file = join(bin, 'opencode'); writeFileSync(file, 'its own', { mode: 0o700 })
    expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'ready', executable: { command: file } })
  } finally { chmodSync(locked, 0o700) }
})
it('searches the absolute folders of a PATH that also lists what is not one', async () => {
  // The login PATH of a Mac with the .NET SDK: `~/.dotnet/tools`, unexpanded. An empty entry and `.` are as common.
  const { bin, captureLaunchExecutable } = await fixture()
  vi.stubEnv('PATH', ['~/.dotnet/tools', '', '.', 'relative', bin].join(':'))
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'install' })
  const file = join(bin, 'opencode'); writeFileSync(file, 'fixture', { mode: 0o700 })
  const result = await captureLaunchExecutable('opencode', '')
  expect(result).toMatchObject({ state: 'ready', executable: { command: file } })
  // Nothing absolute to search, or more entries than a search is bounded to: still held.
  vi.stubEnv('PATH', '~/.dotnet/tools::.')
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held' })
  vi.stubEnv('PATH', Array(257).fill(bin).join(':'))
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held' })
})
it('never installs over an explicitly configured missing executable', async () => {
  await fixture()
  vi.stubEnv('OPENCODE_PATH', join(root, 'absent'))
  vi.resetModules()
  const { captureLaunchExecutable } = await import('./launchExecutable.js')
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held' })
})

it('holds dangling command aliases instead of authorizing an installation over them', async () => {
  const { bin, captureLaunchExecutable } = await fixture()
  symlinkSync(join(root, 'unavailable-engine'), join(bin, 'opencode'))
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held' })
})
// Nix (Determinate installer) puts ~/.nix-profile/bin on every login PATH, and ~/.nix-profile names a profile that
// is not there until `nix profile install` makes one. Holding at that link, every Claude Code start on such a Mac
// waited for good, its own claude in ~/.local/bin, later on the PATH, never reached (desktop 1.3.42, 2026-10-30).
it('looks past a dangling link on the search path, and still never installs with nothing found after it', async () => {
  vi.doMock('../../lib/engineLaunch.js', async (actual) => ({ ...await actual<object>(), npmEngineBins: () => [] }))
  const { bin, captureLaunchExecutable } = await fixture()
  vi.doUnmock('../../lib/engineLaunch.js')
  const profile = join(root, '.nix-profile'); symlinkSync(join(root, 'state', 'nix', 'profiles', 'profile'), profile)
  vi.stubEnv('PATH', [join(profile, 'bin'), bin].join(':'))
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held', detail: expect.stringContaining('aliases') })
  const file = join(bin, 'opencode'); writeFileSync(file, 'its own', { mode: 0o700 })
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'ready', executable: { command: file } })
})
it('looks past a dangling command link to the engine after it, as a shell does', async () => {
  vi.doMock('../../lib/engineLaunch.js', async (actual) => ({ ...await actual<object>(), npmEngineBins: () => [] }))
  const { bin, captureLaunchExecutable } = await fixture()
  vi.doUnmock('../../lib/engineLaunch.js')
  const first = join(root, 'first'); mkdirSync(first)
  symlinkSync(join(root, 'removed-engine'), join(first, 'opencode'))
  vi.stubEnv('PATH', [first, bin].join(':'))
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held' })
  const file = join(bin, 'opencode'); writeFileSync(file, 'its own', { mode: 0o700 })
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'ready', executable: { command: file } })
})
it('never looks past a configured engine path that is a dangling link', async () => {
  // The person named this file: there is nothing after it to look for.
  await fixture()
  const link = join(root, 'configured-opencode'); symlinkSync(join(root, 'removed-engine'), link)
  vi.stubEnv('OPENCODE_PATH', link)
  vi.resetModules()
  const { captureLaunchExecutable } = await import('./launchExecutable.js')
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'held', detail: expect.stringContaining('aliases') })
})
it('permits complete absence through a valid search-directory alias', async () => {
  const { bin, captureLaunchExecutable } = await fixture()
  const alias = join(root, 'path-alias'); symlinkSync(bin, alias); vi.stubEnv('PATH', alias)
  expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'install' })
})

it('gives an npm engine Harness\'s Node, after the PATH, when the launch PATH has none', async () => {
  // Codex installed by the daemon with Harness's Node on a computer without one (fresh Ubuntu VM, 2026-10-11):
  // `#!/usr/bin/env node` found no node, so its probe and its pane both failed.
  const { bin, captureLaunchExecutable } = await fixture()
  const { managedNodePath } = await import('../../lib/nodeRuntime.js')
  writeFileSync(join(bin, 'opencode'), '#!/usr/bin/env node\nrequire("./opencode.js")\n', { mode: 0o700 })
  const result = await captureLaunchExecutable('opencode', '')
  expect(result).toMatchObject({ state: 'ready', environment: { PATH: `${bin}:${dirname(managedNodePath())}` } })
})
it('finds an npm engine beside Harness\'s Node, where its installer finds it', async () => {
  // A Codex there was "missing" to the daemon only: each launch dispatched an installer that exited 0 (2026-10-19).
  await fixture()
  const runtime = join(root, 'runtime'), nodeBin = join(runtime, 'node-fixture', 'bin'); mkdirSync(nodeBin, { recursive: true })
  writeFileSync(join(nodeBin, 'node'), '', { mode: 0o700 })
  writeFileSync(join(runtime, 'current-node'), join(nodeBin, 'node'))
  vi.stubEnv('ADAPTER_RUNTIME_DIR', runtime); vi.stubEnv('CODEX_PATH', '')
  vi.resetModules()
  const { captureLaunchExecutable } = await import('./launchExecutable.js')
  expect(await captureLaunchExecutable('codex', '')).toMatchObject({ state: 'install' })
  writeFileSync(join(nodeBin, 'codex'), '#!/usr/bin/env node\n', { mode: 0o700 })
  expect(await captureLaunchExecutable('codex', '')).toMatchObject({ state: 'ready', executable: { command: join(nodeBin, 'codex') } })
})
for (const win of [false, true]) {
  it(`finds an engine installed under the previous Node${win ? ' (Windows)' : ''}`, async () => {
    // Node 22 -> 24: `current-node` names the new folder, the engine was installed under the old one and is still there.
    await fixture()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    if (win) Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try {
      const runtime = join(root, 'runtime-prev'), key = win ? 'win32-x64' : 'linux-x64'
      const old = join(runtime, `node-v22.23.2-${key}`, ...(win ? [] : ['bin'])), current = join(runtime, `node-v24.22.2-${key}`, ...(win ? [] : ['bin']))
      mkdirSync(old, { recursive: true }); mkdirSync(current, { recursive: true })
      writeFileSync(join(current, win ? 'node.exe' : 'node'), '', { mode: 0o700 })
      writeFileSync(join(runtime, 'current-node'), join(current, win ? 'node.exe' : 'node'))
      vi.stubEnv('ADAPTER_RUNTIME_DIR', runtime); vi.stubEnv('CODEX_PATH', '')
      vi.resetModules()
      const { captureLaunchExecutable } = await import('./launchExecutable.js')
      expect(await captureLaunchExecutable('codex', '')).toMatchObject({ state: 'install' })
      const engine = join(old, win ? 'codex.cmd' : 'codex')
      writeFileSync(engine, win ? '@echo off\r\n' : '#!/usr/bin/env node\n', { mode: 0o700 })
      expect(await captureLaunchExecutable('codex', '')).toMatchObject({ state: 'ready', executable: { command: engine } })
    } finally { Object.defineProperty(process, 'platform', platform) }
  })
}
it('leaves the launch PATH alone for a Node the person has, and for an engine that is not a Node script', async () => {
  const { bin, withNodeForScript } = await fixture()
  const script = join(bin, 'codex'), node = join(root, 'harness-node', 'bin', 'node')
  const environment = { HOME: root, PATH: bin }
  writeFileSync(script, '#!/usr/bin/env -S node --no-warnings\n', { mode: 0o700 })
  expect(withNodeForScript(script, environment, node).PATH).toBe(`${bin}:${dirname(node)}`)
  expect(withNodeForScript(script, environment, 'node')).toBe(environment)
  expect(withNodeForScript(script, { ...environment, PATH: Array(256).fill(bin).join(':') }, node).PATH).toBe(Array(256).fill(bin).join(':'))
  writeFileSync(join(bin, 'node'), '', { mode: 0o700 })
  expect(withNodeForScript(script, environment, node)).toBe(environment)
  rmSync(join(bin, 'node'))
  for (const head of ['#!/bin/sh\nexec node "$0"\n', '#!/usr/bin/env nodejs\n', '\x7fELF']) {
    writeFileSync(script, head)
    expect(withNodeForScript(script, environment, node), head).toBe(environment)
  }
  expect(withNodeForScript(join(root, 'absent'), environment, node)).toBe(environment)
})

// Claude Code's native install on Windows is `claude.exe` alone; npm writes `codex.cmd` beside an extensionless sh
// script nothing on Windows runs. Looked for by the bare name, Claude Code read as not installed (VM, 2026-10-15).
it('finds a Windows engine by its program file, never the sh script npm writes beside it', async () => {
  const { bin, captureLaunchExecutable } = await fixture()
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  try {
    writeFileSync(join(bin, 'opencode'), '#!/bin/sh\n', { mode: 0o700 })
    expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'install' })
    writeFileSync(join(bin, 'opencode.cmd'), '@echo off\r\n', { mode: 0o700 })
    expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'ready', executable: { command: join(bin, 'opencode.cmd') } })
    writeFileSync(join(bin, 'opencode.exe'), 'MZ', { mode: 0o700 })
    expect(await captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'ready', executable: { command: join(bin, 'opencode.exe') } })
    // A configured path that names its program, absolute without a slash on Windows (`C:\…\opencode.exe`), is itself.
    vi.stubEnv('OPENCODE_PATH', join(bin, 'opencode.exe'))
    vi.resetModules()
    const again = await import('./launchExecutable.js')
    expect(await again.captureLaunchExecutable('opencode', '')).toMatchObject({ state: 'ready', executable: { command: join(bin, 'opencode.exe') } })
  } finally { Object.defineProperty(process, 'platform', platform) }
})
it('takes the profile as the home on Windows, which sets no HOME of its own', async () => {
  const { launchEnvironment } = await fixture()
  vi.stubEnv('HOME', undefined)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    const { homedir } = await import('node:os')
    expect((await launchEnvironment())?.HOME).toBe(homedir())
    vi.stubEnv('HOME', root)
    expect((await launchEnvironment())?.HOME).toBe(root)
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
})

// A full /tmp, or a TMPDIR whose folder is gone, held every launch: a launch needs no more than Harness's data folder.
it.skipIf(process.platform === 'win32')('reads the launch environment with no temporary folder to write in, and leaves nothing of it', async () => {
  const { launchEnvironment } = await fixture()
  process.execPath = execPath // the shell runs a real Node
  vi.stubEnv('TMPDIR', join(root, 'gone'))
  const { env } = await import('../../config/env.js')
  const folder = join(env.ADAPTER_DATA_DIR, 'launch'), files = () => existsSync(folder) ? readdirSync(folder) : []
  const before = files()
  expect(await launchEnvironment('/bin/sh')).toMatchObject({ HOME: root })
  expect(files()).toEqual(before)
})

// The file has a person's PATH and folders in it, so it is gone however the launch's read ends. [rest]: what the shell does once it answered.
describe.skipIf(process.platform === 'win32')('the file of a launch environment is gone', () => {
  it.each([
    ['after an answer', '', true],
    ['after one cut short', "printf '%s' \"$(head -c 40 \"$file\")\" > \"$file\"", false],
    ['after one that is larger than 64 KB, which is none', "head -c 70000 /dev/zero | tr '\\0' ' ' >> \"$file\"", false],
    ['after a shell that failed', 'exit 3', false],
    ['at the time limit', 'exec sleep 30', false],
  ])('%s', async (_, rest, isRead) => {
    await fixture()
    process.execPath = execPath
    vi.stubEnv('ADAPTER_DATA_DIR', join(root, 'data'))
    vi.resetModules()
    const { launchEnvironment } = await import('./launchExecutable.js')
    const shell = join(root, 'bash'), seen = join(root, 'seen')
    writeFileSync(shell, `#!/bin/sh\n/bin/sh -c "$2"\nPATH=/usr/bin:/bin\nfile=$(echo '${join(root, 'data', 'launch')}'/*)\nwc -c < "$file" > '${seen}'\n${rest}\n`, { mode: 0o700 })
    expect(await launchEnvironment(shell)).toEqual(isRead ? expect.objectContaining({ HOME: root }) : null)
    expect(Number(readFileSync(seen, 'utf8')), 'it was there').toBeGreaterThan(40)
    expect(readdirSync(join(root, 'data', 'launch'))).toEqual([])
  }, 15_000)
})

// A full disk held every launch, a restart and a resume too, which had needed no file for this: the answer goes through the
// shell's output then. `ulimit -f 0` lets a shell and what it runs make a file and write nothing to it, as a full disk does.
describe.skipIf(process.platform === 'win32')('a launch environment with no file to write it to', () => {
  const read = async (data: string, limit: string, worker = false, end = '') => {
    await fixture()
    process.execPath = execPath
    vi.stubEnv('ADAPTER_DATA_DIR', join(root, data))
    vi.resetModules()
    const { enableOffThreadExec, resetOffThreadExec } = await import('../../lib/offThreadExec.js')
    const { launchEnvironment } = await import('./launchExecutable.js')
    const shell = join(root, 'bash'), starts = join(root, 'starts')
    writeFileSync(shell, `#!/bin/sh\necho start >> '${starts}'\n${limit}\n${end}\nexec /bin/sh -c "$2"\n`, { mode: 0o700 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      if (worker) enableOffThreadExec()
      const environment = await launchEnvironment(shell)
      return { environment, said: warn.mock.calls.flat(), starts: readFileSync(starts, 'utf8').split('\n').length - 1 }
    } finally { warn.mockRestore(); resetOffThreadExec() }
  }

  it.each([true, false])('is read from the shell\'s output on a full disk, and says so, the probe worker on: %s', async (worker) => {
    const { environment, said, starts } = await read('data', 'ulimit -f 0', worker)
    expect(environment).toMatchObject({ HOME: root })
    expect(said).toEqual([expect.stringMatching(/^\[launch\] /), 'the write failed'])
    expect(starts).toBe(2)
    expect(readdirSync(join(root, 'data', 'launch'))).toEqual([])
  })

  it('is read from it where the folder cannot be made', async () => {
    const { environment, said } = await read('bash/data', '')
    expect(environment).toMatchObject({ HOME: root })
    expect(said).toEqual([expect.stringMatching(/^\[launch\] /), 'ENOTDIR'])
  })

  it('asks a shell that failed no second time', async () => {
    expect(await read('data', '', false, 'exit 3')).toEqual({ environment: null, said: [], starts: 1 })
  })
})

it.skipIf(!existsSync('/bin/tcsh'))('reads the launch environment of a shell that is not POSIX, as its startup file left it', async () => {
  const { launchEnvironment } = await fixture()
  process.execPath = execPath
  writeFileSync(join(root, '.tcshrc'), 'echo chatter\nsetenv CODEX_HOME "/it\'s here"\n')
  expect(await launchEnvironment('/bin/tcsh')).toMatchObject({ HOME: root, CODEX_HOME: "/it's here" })
})

// A login shell whose startup file leaves a program running with no redirect: the shell answers in a moment and exits 0,
// and the program holds its output pipe as long as it lives. Before #5749 every launch waited for that program to end;
// with the pipe closed at the capture's deadline, the answer was thrown away at every launch (the core review of #5763).
// The answer goes past that output now, so the launch has it as the shell exits, with the probe worker on and off, and the
// program goes on as after any launch. Its pid goes to a file, to end it after.
describe.skipIf(process.platform === 'win32')('a launch environment whose output a program the shell left running holds', () => {
  const HOLDER_S = 30
  const captureHeld = async (shell: string, pidFile: string, worker: boolean): Promise<void> => {
    vi.stubEnv('HOME', root)
    const { enableOffThreadExec, resetOffThreadExec } = await import('../../lib/offThreadExec.js')
    const { launchEnvironment } = await import('./launchExecutable.js')
    if (worker) enableOffThreadExec()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let bound: NodeJS.Timeout | undefined
    try {
      const began = performance.now()
      const environment = await Promise.race([launchEnvironment(shell),
        new Promise<never>((_, reject) => { bound = setTimeout(() => reject(new Error('still waiting after 10 s')), 10_000) })])
      expect(environment).toMatchObject({ HOME: root })
      expect(performance.now() - began).toBeLessThan(4_000)
      // No output of it is held, and nothing of the capture is left that could end the program.
      expect(warn.mock.calls).toEqual([])
      expect(alive(Number.parseInt(readFileSync(pidFile, 'utf8'), 10))).toBe(true)
    } finally {
      clearTimeout(bound)
      warn.mockRestore()
      resetOffThreadExec()
      let pid = 0
      try { pid = Number.parseInt(readFileSync(pidFile, 'utf8'), 10) } catch { /* never started */ }
      if (pid > 0) try { process.kill(pid) } catch { /* gone */ }
    }
  }

  it.skipIf(!existsSync('/bin/zsh')).each([true, false])('takes a real zsh\'s answer whole, the probe worker on: %s', async (worker) => {
    root = mkdtempSync(join(tmpdir(), 'launch-held-'))
    const pidFile = join(root, 'holder')
    writeFileSync(join(root, '.zshrc'), `sleep ${HOLDER_S} &\necho $! > '${pidFile}'\n`)
    vi.stubEnv('ZDOTDIR', root)
    await captureHeld('/bin/zsh', pidFile, worker)
  })

  // The same on a computer with no zsh: a shell of Node's that starts the program, then runs the capture's script.
  it.each([true, false])('takes a shell\'s answer whole, the probe worker on: %s', async (worker) => {
    root = mkdtempSync(join(tmpdir(), 'launch-held-'))
    const pidFile = join(root, 'holder'), shell = join(root, 'bash')
    writeFileSync(shell, `#!${process.execPath}
const { spawn, spawnSync } = require('node:child_process')
const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${HOLDER_S * 1000})'], { stdio: ['ignore', 'inherit', 'inherit'] })
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(holder.pid))
holder.unref()
process.exitCode = spawnSync('/bin/sh', ['-c', process.argv[3]], { stdio: 'inherit' }).status ?? 1
`, { mode: 0o700 })
    await captureHeld(shell, pidFile, worker)
  })
})
