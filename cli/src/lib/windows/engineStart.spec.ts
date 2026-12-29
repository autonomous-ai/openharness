import { spawn } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { isHeldStartCommand } from '../nativePaneHold.js'
import {
  ENGINE_EXIT_CLEAR_CMD, ENGINE_EXIT_NOTICE_PS, isWindowsHeldPane, nativeLaunchConfirmed, windowsAfterExit, windowsHeldPaneArgv, windowsPaneLaunch, windowsStartupArgs,
  WindowsStartupUnverified,
} from './engineStart.js'
import { WindowsLaunchRefused, windowsLaunchRefusal } from './launch.js'

describe('the startup a Windows launch makes without a script', () => {
  it('puts the flags its native launch read from the help first, and refuses a launch nobody probed', () => {
    expect(windowsStartupArgs('codex', { startupArgs: ['--no-daemon'] })).toEqual(['--no-daemon'])
    expect(windowsStartupArgs('codex', { startupArgs: [] })).toEqual([])
    expect(windowsStartupArgs('claude', undefined)).toEqual([])
    expect(windowsStartupArgs('opencode', undefined)).toEqual([])
    const refused = (() => { try { windowsStartupArgs('codex', undefined) } catch (error) { return error } })()
    expect(refused).toBeInstanceOf(WindowsStartupUnverified)
    expect(refused).toBeInstanceOf(WindowsLaunchRefused)
    // Every launch path maps a Windows refusal to its row's answer (create, fork, restore, resume, restart, swap).
    expect(windowsLaunchRefusal(refused)).toEqual({ ok: false, error: 'ENGINE_LAUNCH_REFUSED',
      detail: 'Could not verify Codex startup options. Please try opening this session again.' })
    expect(() => windowsLaunchRefusal(new Error('other'))).toThrow('other')
  })

  it('confirms a native launch as its script guard would', () => {
    const proof = (current: boolean) => ({ files: [], current: () => current }) as unknown as NativeLaunch['proofs'][number]
    const executable = (current: boolean) => ({ command: 'codex.exe', identity: 'x', current: () => current })
    expect(nativeLaunchConfirmed({ proofs: [] })).toBe(true)
    expect(nativeLaunchConfirmed({ executable: executable(true), proofs: [proof(true)] })).toBe(true)
    expect(nativeLaunchConfirmed({ executable: executable(true), ready: () => true, proofs: [] })).toBe(true)
    expect(nativeLaunchConfirmed({ executable: executable(true), ready: () => false, proofs: [] })).toBe(false)
    expect(nativeLaunchConfirmed({ executable: executable(false), proofs: [] })).toBe(false)
    expect(nativeLaunchConfirmed({ executable: executable(true), proofs: [proof(true), proof(false)] })).toBe(false)
  })
})

describe('a held pane on Windows', () => {
  it('is the daemon\'s Node with the detail and token as arguments, told by its start command', () => {
    const token = '0f0e0d0c-0b0a-4908-8706-050403020100'
    const argv = windowsHeldPaneArgv('Waiting for "Codex" & co.', token, 'C:\\node\\node.exe')
    expect(argv[0]).toBe('C:\\node\\node.exe')
    expect(argv.slice(3)).toEqual(['harness-held', 'Waiting for "Codex" & co.', token])
    // The detail is an argument, never script text.
    expect(argv[2]).not.toContain('Codex')
    expect(isHeldStartCommand(argv.join(' '), token)).toBe(true)
    expect(windowsHeldPaneArgv('why').slice(3)).toEqual(['harness-held', 'why'])
    expect(windowsHeldPaneArgv('why')[0]).toMatch(/node/)
  })

  // A signal here; on Windows, Node's kill is TerminateProcess, and Ctrl-C in a pane is a console event
  // (engineStart.real.spec.ts sends it there). Nothing a held pane does says it took the interrupt, so this copy's
  // handler says so: once it has, the pane lives on. A second signal sent behind it is no order: a Node of several
  // threads that does not listen for SIGINT ended by SIGTERM 8 times in 300 when sent SIGINT and SIGTERM (macOS).
  it.skipIf(process.platform === 'win32')('says why and keeps waiting through an interrupt', async () => {
    const [node, flag, script, ...rest] = windowsHeldPaneArgv('Waiting for the Store.', undefined, process.execPath)
    const telling = script!.replace('process.on(s,()=>{})', 'process.on(s,()=>process.stdout.write(s+"\\r\\n"))')
    expect(telling).not.toBe(script)
    const child = spawn(node!, [flag!, telling, ...rest], { stdio: ['ignore', 'pipe', 'ignore'] })
    const ended = new Promise<string>((resolve) => child.once('exit', (_code, signal) => resolve(`ended by ${signal}`)))
    let output = ''
    const waiting: Array<() => void> = []
    child.stdout.on('data', (chunk: Buffer) => { output += chunk; for (const wake of waiting.splice(0)) wake() })
    const said = async (text: string) => {
      while (!output.includes(text)) await new Promise<void>((resolve) => waiting.push(resolve))
      return output
    }
    try {
      expect(await Promise.race([said('\n'), ended])).toBe('Waiting for the Store.\r\n')
      child.kill('SIGINT')
      expect(await Promise.race([said('SIGINT'), ended])).toBe('Waiting for the Store.\r\nSIGINT\r\n')
      expect(child.exitCode).toBeNull()
      expect(child.signalCode).toBeNull()
    } finally { child.kill('SIGKILL') }
  })

  // Node on Windows hears the console's close as SIGHUP (libuv src/win/signal.c), the close a respawn over the pane sends.
  it.skipIf(process.platform === 'win32')('ends on a hangup, as the held pane elsewhere does', async () => {
    const [node, ...args] = windowsHeldPaneArgv('Waiting for the Store.', undefined, process.execPath)
    const child = spawn(node!, args, { stdio: ['ignore', 'pipe', 'ignore'] })
    let bound: NodeJS.Timeout | undefined
    try {
      // Its line follows its listeners: a hangup sent before it would end Node before the script ran.
      let output = ''
      await new Promise<void>((resolve) => child.stdout.on('data', (chunk: Buffer) => { output += chunk; if (output.includes('\n')) resolve() }))
      const exited = new Promise<NodeJS.Signals | null>((resolve) => child.once('exit', (_code, signal) => resolve(signal)))
      child.kill('SIGHUP')
      const stillRunning = new Promise<string>((resolve) => { bound = setTimeout(resolve, 5_000, 'still running after 5 s') })
      expect(await Promise.race([exited, stillRunning])).toBe('SIGHUP')
    } finally {
      clearTimeout(bound)
      child.kill('SIGKILL')
    }
  })
})

describe('the shell a Windows engine\'s pane becomes', () => {
  it('is the default shell; PowerShell first says what happened, from its environment alone', () => {
    for (const shell of [['pwsh.exe', '-NoLogo'], ['powershell.exe', '-NoLogo'], ['C:\\Program Files\\PowerShell\\7\\PWSH.EXE']]) {
      expect(windowsAfterExit('codex', shell)).toEqual({ command: [...shell, '-NoExit', '-Command', ENGINE_EXIT_NOTICE_PS], env: { HARNESS_ENGINE_COMMAND: 'codex' } })
    }
    // cmd.exe, where there is no PowerShell, takes both variables out again with fixed text and says nothing.
    expect(windowsAfterExit('claude', ['C:\\Windows\\system32\\cmd.exe'])).toEqual({
      command: ['C:\\Windows\\system32\\cmd.exe', '/k', 'set HARNESS_ENGINE_COMMAND=& set HARNESS_ENGINE_EXIT='], env: { HARNESS_ENGINE_COMMAND: 'claude' } })
    expect(ENGINE_EXIT_CLEAR_CMD).toBe('set HARNESS_ENGINE_COMMAND=& set HARNESS_ENGINE_EXIT=')
    expect(windowsAfterExit('claude').command[0]).toMatch(/pwsh|powershell|cmd/i)
    // Fixed text: the name and the status are read from the environment the host gives the shell.
    expect(ENGINE_EXIT_NOTICE_PS).toContain('$env:HARNESS_ENGINE_COMMAND')
    expect(ENGINE_EXIT_NOTICE_PS).toContain('$env:HARNESS_ENGINE_EXIT')
    expect(ENGINE_EXIT_NOTICE_PS).not.toContain('"')
  })

  it('is given, with the workspace and the names to clear, to an engine\'s pane on Windows only', () => {
    const native = { clearEnvironment: ['CODEX_HOME', 'ANTHROPIC_API_KEY'] }
    const environment = { PATH: 'C:\\Windows;C:\\Tools' }
    const env = { PATH: 'C:\\grid;C:\\Windows;C:\\Tools;C:\\node', GRID_NO_UPDATE_CHECK: '1' }
    const where = { environment, gridBinary: 'C:\\grid\\grid.exe', nodeRuntime: 'C:\\node\\node.exe' }
    expect(windowsPaneLaunch('claude', { cwd: '/work', clearEnv: ['A'] }, 'darwin')).toEqual({})
    expect(windowsPaneLaunch('pi', { cwd: '/work', ...where }, 'win32'))
      .toEqual({ cwd: '/work', env, afterExit: windowsAfterExit('pi') })
    // A grid launch's provider keys and the native launch's cleared locations, once each.
    expect(windowsPaneLaunch('codex', { cwd: null, clearEnv: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'], native, ...where }, 'win32'))
      .toEqual({ clearInherited: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_HOME'], env, afterExit: windowsAfterExit('codex') })
    expect(windowsPaneLaunch('codex', { clearEnv: [], native: { clearEnvironment: [] }, ...where }, 'win32'))
      .toEqual({ env, afterExit: windowsAfterExit('codex') })
    // A grid already on PATH is left to PATH; a Node already there is not added twice.
    expect(windowsPaneLaunch('claude', { environment: { PATH: 'C:\\node;C:\\Tools' }, gridBinary: 'grid', nodeRuntime: 'C:\\node\\node.exe' }, 'win32').env)
      .toEqual({ PATH: 'C:\\node;C:\\Tools', GRID_NO_UPDATE_CHECK: '1' })
    // Windows often spells it `Path`; the pane must replace that entry, not add a second `PATH`
    // (measured on DESKTOP-0TFH0OJ: the duplicate was ignored and the agent saw no Harness Node).
    expect(windowsPaneLaunch('claude', { environment: { Path: 'C:\\Tools' }, gridBinary: 'C:\\grid\\grid.exe', nodeRuntime: 'C:\\node\\node.exe' }, 'win32').env)
      .toEqual({ Path: 'C:\\grid;C:\\Tools;C:\\node', GRID_NO_UPDATE_CHECK: '1' })
    // The command a person would type names it. On Windows Command Code's is `command-code`: `cmd` is the command
    // processor there (F7, B4.13).
    expect(windowsPaneLaunch('commandcode', { ...where }, 'win32').afterExit?.env).toEqual({ HARNESS_ENGINE_COMMAND: 'command-code' })
    vi.stubEnv('CODEX_PATH', 'C:\\tools\\codex.exe')
    try {
      expect(windowsPaneLaunch('codex', { ...where }, 'win32').afterExit?.env).toEqual({ HARNESS_ENGINE_COMMAND: 'codex.exe' })
    } finally { vi.unstubAllEnvs() }
    // A terminal's shell, or a held pane, ending is the pane's end; a held pane is told by its flag, never its argv.
    expect(windowsPaneLaunch('terminal', { cwd: '/work', ...where }, 'win32')).toEqual({ cwd: '/work', clearInherited: ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'] })
    // The host can have an account's folder from the daemon that started it (#6416); a home this daemon has is the person's.
    expect(windowsPaneLaunch('terminal', { ...where, environment: { ...where.environment, CODEX_HOME: 'D:\\codex' } }, 'win32')).toEqual({ clearInherited: ['CLAUDE_CONFIG_DIR'], env: { CODEX_HOME: 'D:\\codex' } })
    expect(windowsPaneLaunch('codex', { cwd: '/work', held: true, ...where }, 'win32')).toEqual({ cwd: '/work' })
    expect(windowsPaneLaunch('codex', { cwd: '/work' }, 'win32')).toMatchObject({ cwd: '/work', afterExit: windowsAfterExit('codex') })
    expect(windowsPaneLaunch('codex', { cwd: '/work' })).toEqual(process.platform === 'win32' ? expect.objectContaining({ cwd: '/work', afterExit: windowsAfterExit('codex') }) : {})
  })

  // The engine's pane has its run's variables in its environment there, which the shell after it starts from.
  it('gives the shell after an engine the person\'s own values of the variables its run has, or empty ones', () => {
    const shellEnv = (engine: 'claude' | 'codex', environment: NodeJS.ProcessEnv) =>
      windowsPaneLaunch(engine, { environment, gridBinary: 'grid', nodeRuntime: '' }, 'win32').afterExit?.env
    expect(shellEnv('claude', {})).toEqual({ HARNESS_ENGINE_COMMAND: 'claude', CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '' })
    expect(shellEnv('claude', { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '0' })).toEqual({ HARNESS_ENGINE_COMMAND: 'claude', CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '0' })
    expect(shellEnv('codex', { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '0' })).toEqual({ HARNESS_ENGINE_COMMAND: 'codex' })
  })

  it('tells a held pane by the argv it made, not by what an argv says', () => {
    expect(isWindowsHeldPane(windowsHeldPaneArgv('why', 't'))).toBe(true)
    // A first message that names it, or a copy of the held argv, is no held pane.
    expect(isWindowsHeldPane(['claude.exe', 'harness-held', 'why'])).toBe(false)
    expect(isWindowsHeldPane([...windowsHeldPaneArgv('why', 't')])).toBe(false)
  })
})
