import { existsSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { clearLaunchEnvironmentCache, launchEnvironment } from './launchExecutable.js'

vi.mock('../../lib/engineLaunch.js', () => ({
  interactiveEngineShell: () => ({ path: '/fixture/login-shell', args: ['-ic'], label: 'fixture shell' }),
  engineShellArgv: (shell: { path: string; args: string[] }, args: string[]) => [shell.path, ...shell.args, ...args],
}))
vi.mock('../../lib/nodeRuntime.js', () => ({ managedNodePath: () => '/fixture/node' }))
/** What the shell's script leaves in the file it was given for its answer. */
const answer = vi.hoisted(() => ({ text: '', at: '' }))
const WHOLE = '__HARNESS_LAUNCH_ENV__' + JSON.stringify({ HOME: '/fixture/home', PATH: '/fixture/bin', CODEX_HOME: '/fixture/moved-codex' })
vi.mock('node:child_process', () => ({ execFile: vi.fn((_file, args: string[], _options, done) => {
  answer.at = /writeFileSync\("([^"]+)"/.exec(args.join(' '))![1]!
  writeFileSync(answer.at, answer.text)
  queueMicrotask(() => done(null, ''))
  return { stdin: { end: vi.fn() } }
}) }))
beforeEach(() => { answer.text = WHOLE })
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); vi.useRealTimers(); clearLaunchEnvironmentCache() })

it('captures the actual launch shell for an isolated daemon running with NODE_ENV=test', async () => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('CODEX_HOME', '/fixture/daemon-codex')
  expect(await launchEnvironment()).toEqual({ HOME: '/fixture/home', PATH: '/fixture/bin', CODEX_HOME: '/fixture/moved-codex' })
  expect(execFile).toHaveBeenCalledWith('/bin/sh', expect.arrayContaining(['/fixture/login-shell', '-ic']),
    expect.objectContaining({ timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 }), expect.any(Function))
  // Read, and gone with its folder.
  expect(existsSync(dirname(answer.at))).toBe(false)
})

it('answers a capture again for a few seconds, and joins one still running, instead of starting another login shell', async () => {
  vi.useFakeTimers()
  const [first, joined] = await Promise.all([launchEnvironment(), launchEnvironment()])
  expect(joined).toEqual(first)
  expect(execFile).toHaveBeenCalledOnce()
  // A caller's copy is its own: changing it never changes what the next caller is told.
  first!.PATH = '/changed'
  expect((await launchEnvironment())!.PATH).toBe('/fixture/bin')
  expect(execFile).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(10_000)
  await launchEnvironment()
  expect(execFile).toHaveBeenCalledTimes(2)
})

it.each([['cut short', WHOLE.slice(0, -1)], ['of nothing', ''], ['with no mark', WHOLE.slice(22)]])('refuses an answer %s, of a shell that ended well', async (_, text) => {
  answer.text = text
  expect(await launchEnvironment()).toBeNull()
  expect(existsSync(dirname(answer.at))).toBe(false)
})

it('never answers a failed capture again: the next ask runs the shell', async () => {
  vi.mocked(execFile).mockImplementationOnce(((_file: string, _args: string[], _options: unknown, done: (error: Error | null, output: string) => void) => {
    queueMicrotask(() => done(new Error('rc file failed'), ''))
    return { stdin: { end: vi.fn() } }
  }) as never)
  expect(await launchEnvironment()).toBeNull()
  expect(await launchEnvironment()).toMatchObject({ HOME: '/fixture/home' })
  expect(execFile).toHaveBeenCalledTimes(2)
})
