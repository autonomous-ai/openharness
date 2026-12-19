import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ShellAnswer } from './askShell.js'
const fake = vi.hoisted(() => ({ askShell: vi.fn() }))
vi.mock('./askShell.js', () => ({ askShell: fake.askShell }))
import { loginShellAnswers, loginShellEnvironment, resetLoginShellEnvironmentCache, warmLoginShellEnvironment } from './loginShellEnv.js'
/** The shell's answer, given when the test says. */
function shell() {
  let answer!: (value: ShellAnswer) => void
  fake.askShell.mockReturnValue(new Promise<ShellAnswer>(done => { answer = done }))
  return (value: ShellAnswer) => answer(value)
}
let log: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  vi.stubEnv('SHELL', '/test/shell'); vi.stubEnv('PATH', '/first')
  resetLoginShellEnvironmentCache(); fake.askShell.mockReset()
  log = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); resetLoginShellEnvironmentCache() })
// The cut itself, of the shell and all it started, is lib/askShell.ts's: askShell.spec.ts.
it('asks within 5 s and 1 MiB, and uses the daemon environment when the shell is cut at its deadline', async () => {
  const answer = shell(), capture = warmLoginShellEnvironment()
  expect(fake.askShell).toHaveBeenCalledWith('/test/shell', ['-lic', expect.stringContaining('env -0')], { deadlineMs: 5_000, maxBytes: 1_048_576 })
  answer({ ended: 'deadline' })
  expect(await capture).toEqual({})
  expect(log).toHaveBeenCalledWith(expect.stringContaining('LOGIN_SHELL_TIMEOUT'))
})
it('names each way a capture gives nothing', async () => {
  for (const [ended, code] of [['limit', 'LOGIN_SHELL_OUTPUT_LIMIT'], ['failed', 'LOGIN_SHELL_FAILED']] as const) {
    resetLoginShellEnvironmentCache(); shell()({ ended })
    expect(await warmLoginShellEnvironment()).toEqual({})
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining(code))
  }
  resetLoginShellEnvironmentCache(); shell()({ ended: 'answered', stdout: 'rc chatter, no sentinel' })
  expect(await warmLoginShellEnvironment()).toEqual({})
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining('LOGIN_SHELL_FAILED'))
})
it('recaptures a changed PATH once and shares the pending shell', async () => {
  let answer = shell()
  const first = warmLoginShellEnvironment()
  expect(warmLoginShellEnvironment()).toBe(first)
  answer({ ended: 'answered', stdout: '__HARNESS_ENV_BEGIN__PATH=/old\0' })
  expect((await first).PATH).toBe('/old')
  vi.stubEnv('PATH', '/second'); answer = shell()
  const second = warmLoginShellEnvironment()
  expect(fake.askShell).toHaveBeenCalledTimes(2)
  answer({ ended: 'answered', stdout: '__HARNESS_ENV_BEGIN__PATH=/new\0' })
  expect((await second).PATH).toBe('/new')
  expect(loginShellEnvironment().PATH).toBe('/new')
  expect(log).not.toHaveBeenCalled()
})
it.skipIf(process.platform === 'win32')('asks a shell that said nothing again after a minute, and one that answered never', async () => {
  vi.useFakeTimers()
  let answer = shell()
  const first = warmLoginShellEnvironment()
  answer({ ended: 'failed' })
  expect(await first).toEqual({})
  await vi.advanceTimersByTimeAsync(59_000)
  expect(await warmLoginShellEnvironment()).toEqual({})
  expect(fake.askShell).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1_000)
  answer = shell()
  const next = warmLoginShellEnvironment()
  expect(fake.askShell).toHaveBeenCalledTimes(2)
  expect(warmLoginShellEnvironment()).toBe(next)
  answer({ ended: 'answered', stdout: '__HARNESS_ENV_BEGIN__PATH=/now\0' })
  expect((await next).PATH).toBe('/now')
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect((await warmLoginShellEnvironment()).PATH).toBe('/now')
  expect(fake.askShell).toHaveBeenCalledTimes(2)
})
it.skipIf(process.platform === 'win32')('a shell that said nothing is asked again at once for who must know, and an answer it gave is kept', async () => {
  vi.useFakeTimers()
  let answer = shell()
  const first = loginShellAnswers()
  answer({ ended: 'failed' })
  expect(await first).toBe(false)
  expect(fake.askShell).toHaveBeenCalledTimes(1)
  answer = shell()
  const again = loginShellAnswers()
  answer({ ended: 'answered', stdout: '__HARNESS_ENV_BEGIN__PATH=/now\0' })
  expect(await again).toBe(true)
  expect(await loginShellAnswers()).toBe(true)
  expect(fake.askShell).toHaveBeenCalledTimes(2)
})
