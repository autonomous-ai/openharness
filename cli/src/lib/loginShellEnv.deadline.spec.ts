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
  expect(fake.askShell).toHaveBeenCalledWith('/test/shell', ['-lic', expect.stringContaining('env -0')], { deadlineMs: 5_000, maxBytes: 1_048_576, whole: expect.any(Function) })
  answer({ ended: 'deadline' })
  expect(await capture).toEqual({})
  expect(log).toHaveBeenCalledWith(expect.stringContaining('LOGIN_SHELL_TIMEOUT'))
})
it('names each way a capture gives nothing', async () => {
  const ways: [ShellAnswer, string][] = [
    [{ ended: 'limit' }, 'LOGIN_SHELL_OUTPUT_LIMIT'],
    [{ ended: 'failed', why: 'ENOENT' }, 'LOGIN_SHELL_FAILED'],
    [{ ended: 'exited', code: 1, stdout: '__HARNESS_ENV_BEGIN__PATH=/partial\0' }, 'LOGIN_SHELL_FAILED'],
    [{ ended: 'exited', code: 0, stdout: 'rc chatter, no sentinel' }, 'LOGIN_SHELL_FAILED'],
    [{ ended: 'exited', code: 0, stdout: '__HARNESS_ENV_BEGIN__PATH=/partial\0HO' }, 'LOGIN_SHELL_FAILED'],
    [{ ended: 'exited', code: 0, stdout: '__HARNESS_ENV_BEGIN__PATH=/partial__HARNESS_ENV_END__=\0' }, 'LOGIN_SHELL_FAILED'],
  ]
  for (const [answer, code] of ways) {
    resetLoginShellEnvironmentCache(); shell()(answer)
    expect(await warmLoginShellEnvironment()).toEqual({})
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining(code))
  }
})
it('recaptures a changed PATH once and shares the pending shell', async () => {
  let answer = shell()
  const first = warmLoginShellEnvironment()
  expect(warmLoginShellEnvironment()).toBe(first)
  answer({ ended: 'exited', code: 0, stdout: '__HARNESS_ENV_BEGIN__PATH=/old\0__HARNESS_ENV_END__=\0' })
  expect((await first).PATH).toBe('/old')
  vi.stubEnv('PATH', '/second'); answer = shell()
  const second = warmLoginShellEnvironment()
  expect(fake.askShell).toHaveBeenCalledTimes(2)
  answer({ ended: 'exited', code: 0, stdout: '__HARNESS_ENV_BEGIN__PATH=/new\0__HARNESS_ENV_END__=\0' })
  expect((await second).PATH).toBe('/new')
  expect(loginShellEnvironment().PATH).toBe('/new')
  expect(log).not.toHaveBeenCalled()
})
it.skipIf(process.platform === 'win32')('asks a shell that said nothing again after a minute, and one that answered never', async () => {
  vi.useFakeTimers()
  let answer = shell()
  const first = warmLoginShellEnvironment()
  answer({ ended: 'exited', code: 1, stdout: '' })
  expect(await first).toEqual({})
  await vi.advanceTimersByTimeAsync(59_000)
  expect(await warmLoginShellEnvironment()).toEqual({})
  expect(fake.askShell).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1_000)
  answer = shell()
  const next = warmLoginShellEnvironment()
  expect(fake.askShell).toHaveBeenCalledTimes(2)
  expect(warmLoginShellEnvironment()).toBe(next)
  answer({ ended: 'exited', code: 0, stdout: '__HARNESS_ENV_BEGIN__PATH=/now\0__HARNESS_ENV_END__=\0' })
  expect((await next).PATH).toBe('/now')
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect((await warmLoginShellEnvironment()).PATH).toBe('/now')
  expect(fake.askShell).toHaveBeenCalledTimes(2)
})
it.skipIf(process.platform === 'win32')('a shell that said nothing is asked again at once for who must know, and an answer it gave is kept', async () => {
  vi.useFakeTimers()
  let answer = shell()
  const first = loginShellAnswers()
  answer({ ended: 'exited', code: 1, stdout: '' })
  expect(await first).toBe(false)
  expect(fake.askShell).toHaveBeenCalledTimes(1)
  answer = shell()
  const again = loginShellAnswers()
  answer({ ended: 'exited', code: 0, stdout: '__HARNESS_ENV_BEGIN__PATH=/now\0__HARNESS_ENV_END__=\0' })
  expect(await again).toBe(true)
  expect(await loginShellAnswers()).toBe(true)
  expect(fake.askShell).toHaveBeenCalledTimes(2)
})
