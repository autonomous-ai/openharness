import { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive } from '../testing/spawnedRuns.js'
import { askShell, type AskShellOptions, type ShellAnswer } from './askShell.js'

const scratch = mkdtempSync(join(tmpdir(), 'ask-shell-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const DEADLINE_MS = 1_000
const ROOMY = { deadlineMs: 5_000, maxBytes: 1024 }
let made = 0
const started: (() => number[])[] = []
// A failing run must not leave its sleeps on the machine.
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const pid of started.splice(0).flatMap(pids => pids())) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
})

/** A stand-in for the person's shell running `body`, which writes its pid (and a child's, to child.pid) to files. */
function shell(body: (dir: string) => string): { path: string; pids: () => number[] } {
  const dir = join(scratch, String(made++))
  mkdirSync(dir)
  const path = join(dir, 'zsh')
  writeExecutable(path, `#!/bin/sh\necho $$ > '${dir}/shell.pid'\n${body(dir)}\n`)
  // Only a file written whole: a pid of 0, read while `echo` writes, would signal the test's own group.
  const pids = () => ['shell.pid', 'child.pid'].map(name => join(dir, name)).filter(existsSync)
    .map(file => readFileSync(file, 'utf8')).filter(text => text.endsWith('\n')).map(Number).filter(pid => pid > 0)
  started.push(pids)
  return { path, pids }
}
/**
 * Asks on the test's clock: waits, in real time and bounded, until the shell has written its `count` pids, then moves
 * the clock past the deadline. A real 1 s deadline raced the shell's start on a loaded Mac.
 */
async function askPastDeadline(path: string, pids: () => number[], count: number, options: Partial<AskShellOptions> = {}): Promise<ShellAnswer> {
  vi.useFakeTimers()
  try {
    const answer = askShell(path, [], { deadlineMs: DEADLINE_MS, maxBytes: 1024, ...options })
    for (let tries = 0; pids().length < count && tries < 500; tries++) await delay(20)
    expect(pids()).toHaveLength(count)
    await vi.advanceTimersByTimeAsync(DEADLINE_MS)
    return await answer
  } finally {
    vi.useRealTimers()
  }
}
/** The shell's process group is empty: it and all it started have ended and been reaped. */
const groupGone = (pids: number[]) => vi.waitFor(() => {
  expect(pids.filter(alive)).toEqual([])
  expect(() => process.kill(-pids[0]!, 0)).toThrow(/ESRCH/)
}, { timeout: 2_000, interval: 20 })

describe.skipIf(process.platform === 'win32')('askShell', () => {
  it('answers with what a healthy shell printed', async () => {
    const { path } = shell(() => 'printf "%s" "$1"')
    expect(await askShell(path, ['café'], ROOMY)).toEqual({ ended: 'exited', code: 0, stdout: 'café' })
  })

  it('waits for a slow shell that answers inside the bound', async () => {
    // A loaded Mac starts a shell in seconds: 5 s is the bound so that one is still heard.
    const { path } = shell(() => 'sleep 0.3\nprintf found')
    expect(await askShell(path, [], ROOMY)).toEqual({ ended: 'exited', code: 0, stdout: 'found' })
  })

  it('gives a non-zero exit its code: a probe answers with it', async () => {
    const { path } = shell(() => 'printf partial\nexit 42')
    expect(await askShell(path, [], ROOMY)).toEqual({ ended: 'exited', code: 42, stdout: 'partial' })
  })

  it('fails a shell that cannot start, or that a signal from elsewhere ends, and says why', async () => {
    expect(await askShell(join(scratch, 'no-such-shell'), [], ROOMY)).toEqual({ ended: 'failed', why: 'ENOENT' })
    const { path } = shell(() => 'kill -9 $$')
    expect(await askShell(path, [], ROOMY)).toEqual({ ended: 'failed', why: 'SIGKILL' })
    expect(await askShell(path, ['nul\0byte'], ROOMY)).toEqual({ ended: 'failed', why: expect.stringContaining('ERR_INVALID_ARG_VALUE') })
  })

  // An interactive bash ignores SIGTERM: execFile's timeout sent only that, and waited on (#5677).
  it('cuts a shell that ignores SIGTERM at the deadline, with its group', { timeout: 15_000 }, async () => {
    const { path, pids } = shell(() => "trap '' TERM\nexec sleep 600")
    expect(await askPastDeadline(path, pids, 1)).toEqual({ ended: 'deadline' })
    await groupGone(pids())
  })

  it('cuts a shell whose child holds its output open, and the child with it', { timeout: 15_000 }, async () => {
    const { path, pids } = shell(dir => `sleep 600 &\necho $! > '${dir}/child.pid'\nprintf partial\nexec sleep 600`)
    expect(await askPastDeadline(path, pids, 2)).toEqual({ ended: 'deadline' })
    await groupGone(pids())
  })

  describe('told what a whole answer is', () => {
    const whole = (stdout: string): boolean => stdout.endsWith('END')
    const held = (after: string) => shell(dir => `sleep 600 &\necho $! > '${dir}/child.pid'\n${after}`)

    it('answers once the shell exited with it, and ends what holds the output at the deadline, as without it', { timeout: 15_000 }, async () => {
      const { path, pids } = held('printf "rc chatter answer END"')
      const began = performance.now()
      expect(await askShell(path, [], { deadlineMs: 3_000, maxBytes: 1024, whole })).toEqual({ ended: 'exited', code: 0, stdout: 'rc chatter answer END' })
      expect(performance.now() - began).toBeLessThan(2_500)
      expect(alive(pids()[1]!)).toBe(true)
      await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]), { timeout: 6_000, interval: 50 })
    })

    it('leaves alone what a shell started that holds nothing', { timeout: 15_000 }, async () => {
      const { path, pids } = shell(dir => `sleep 600 >/dev/null 2>&1 &\necho $! > '${dir}/child.pid'\nprintf END`)
      vi.useFakeTimers()
      expect(await askShell(path, [], { deadlineMs: DEADLINE_MS, maxBytes: 1024, whole })).toEqual({ ended: 'exited', code: 0, stdout: 'END' })
      // No deadline is left that would end it.
      for (let tries = 0; vi.getTimerCount() > 0 && tries < 500; tries++) await delay(20)
      expect(vi.getTimerCount()).toBe(0)
      expect(alive(pids()[1]!)).toBe(true)
    })

    it.each([['cut short', 'printf "answer EN"'], ['whole, of a shell that failed', 'printf END\nexit 3']])('never takes one %s', { timeout: 15_000 }, async (_, after) => {
      const { path, pids } = held(after)
      expect(await askPastDeadline(path, pids, 2, { whole })).toEqual({ ended: 'deadline' })
      await groupGone(pids())
    })
  })

  it('cuts a shell past the byte cap, with its group', { timeout: 15_000 }, async () => {
    const { path, pids } = shell(dir => `sleep 600 &\necho $! > '${dir}/child.pid'\nwhile :; do echo 0123456789; done`)
    // A deadline past the test's own: only the cap can cut it, however slow the shell is to start.
    expect(await askShell(path, [], { deadlineMs: 60_000, maxBytes: 4096 })).toEqual({ ended: 'limit' })
    expect(pids()).toHaveLength(2)
    await groupGone(pids())
  })

  it('kills the shell alone where there is no group to signal: on Windows, or a group already gone', { timeout: 30_000 }, async () => {
    const windows = shell(() => 'exec sleep 600')
    expect(await askPastDeadline(windows.path, windows.pids, 1, { platform: 'win32' })).toEqual({ ended: 'deadline' })
    await vi.waitFor(() => expect(windows.pids().filter(alive)).toEqual([]), { timeout: 2_000, interval: 20 })

    const kill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid < 0) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
      return kill(pid, signal)
    })
    const gone = shell(() => 'exec sleep 600')
    expect(await askPastDeadline(gone.path, gone.pids, 1)).toEqual({ ended: 'deadline' })
    await vi.waitFor(() => expect(gone.pids().filter(alive)).toEqual([]), { timeout: 2_000, interval: 20 })
  })

  // Node's kill emits `error` before it returns, or throws: either one, or a second error, turned the cut into `failed`
  // or went unhandled.
  it('keeps the cut as its answer when the kill itself fails', { timeout: 15_000 }, async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }) })
    vi.spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (this: ChildProcess) {
      this.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }))
      this.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }))
      throw Object.assign(new Error('kill EINVAL'), { code: 'EINVAL' })
    })
    const { path, pids } = shell(() => 'exec sleep 600')
    expect(await askPastDeadline(path, pids, 1)).toEqual({ ended: 'deadline' })
  })
})
