import { execFile, spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { END_WAIT_MS, HELD_MS, MAX_WINDOWS, endChild, endHeldOutput, knownCommand, patientDeadline, patientExec, type EndingChild, type ExecDone } from './patientExec.js'
import { enableOffThreadExec, resetOffThreadExec } from './offThreadExec.js'

const hold = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
const run = patientExec(execFile)
const answer = (file: string, args: string[], timeout: number) =>
  new Promise<{ error: (Error & { killed?: boolean; code?: unknown; signal?: unknown }) | null; stdout: string }>((resolve) => {
    run(file, args, { timeout }, (error, stdout) => resolve({ error, stdout }))
  })

// A child that answers and then exits with [code], or hangs, while a process it started holds its output pipes open, as a
// program spawned beside it at the same moment can inherit them on Windows (#5749). The holder lives 10 s, then ends by
// itself. Its pid goes to a file, since what the child printed is never read.
const holder = (then: 'exits' | 'hangs', code = 0) => {
  const pidFile = join(mkdtempSync(join(tmpdir(), 'held-')), 'holder')
  const script = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: ['ignore', 'inherit', 'inherit'] }); require('node:fs').writeFileSync(process.argv[1], String(c.pid)); c.unref(); console.log('answer')${then === 'hangs' ? '; setInterval(() => {}, 1000)' : `; process.exitCode = ${code}`}`
  const endHolder = (): void => {
    let pid = 0
    try { pid = Number.parseInt(readFileSync(pidFile, 'utf8'), 10) } catch {}
    if (pid > 0) try { process.kill(pid) } catch {}
  }
  return { args: ['-e', script, pidFile], endHolder }
}
const heldPipe = (run: ReturnType<typeof patientExec>, then: 'exits' | 'hangs', code = 0) => {
  const { args, endHolder } = holder(then, code)
  const answered = new Promise<{ error: (Error & { code?: unknown }) | null; stdout: string; stderr: string }>((resolve) => {
    run(process.execPath, args, { timeout: 1_000 }, (error, stdout, stderr) => resolve({ error, stdout, stderr }))
  })
  return { answered, endHolder }
}
// Settles with the call's answer, or rejects once the bound has passed with the call still waiting.
const within = <T>(ms: number, answered: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  const waiting = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms) })
  return Promise.race([answered, waiting]).finally(() => clearTimeout(timer))
}
// Fails the call as a timeout with nothing read, since what the child printed may not all have arrived, and logs one line
// of a fixed kind: the command's name in fixed words, nothing it was given or printed.
const endsHeld = async (run: ReturnType<typeof patientExec>, then: 'exits' | 'hangs'): Promise<void> => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { answered, endHolder } = heldPipe(run, then)
  try {
    expect(await within(3_000, answered)).toEqual({
      error: expect.objectContaining({ code: 'ETIMEDOUT', killed: true, signal: 'SIGTERM', outputHeld: true }), stdout: '', stderr: '',
    })
    expect(warn.mock.calls).toEqual([['[probe] node: output held open by another process']])
  } finally {
    endHolder()
    warn.mockRestore()
  }
}

// What was read goes with the failure, beside how the child exited, for a read whose answer proves it is whole (a marker,
// then JSON that parses) and an act that goes by its exit code (#5749). The call's own output stays empty.
const carriesHeld = async (run: ReturnType<typeof patientExec>): Promise<void> => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    for (const code of [0, 3]) {
      const { answered, endHolder } = heldPipe(run, 'exits', code)
      try {
        expect(await within(3_000, answered)).toEqual({
          error: expect.objectContaining({ code: 'ETIMEDOUT', outputHeld: true, held: { exitCode: code, stdout: 'answer\n', stderr: '' } }),
          stdout: '', stderr: '',
        })
      } finally {
        endHolder()
      }
    }
  } finally {
    warn.mockRestore()
  }
}

describe('execFile whose timeout a held event loop cannot fool', () => {
  afterEach(() => { vi.useRealTimers() })

  it('reads the answer a child gave while the loop was held, where Node\'s own timeout loses it', async () => {
    // Node's own: held in the check phase past the deadline, the answer is thrown away and the exit
    // reported as a success with nothing in it.
    const lost = new Promise<{ error: Error | null; stdout: string }>((resolve) => {
      execFile('echo', ['still here'], { timeout: 100 }, (error, stdout) => resolve({ error, stdout }))
    })
    setImmediate(() => hold(400))
    expect(await lost).toEqual({ error: null, stdout: '' })

    const kept = answer('echo', ['still here'], 100)
    setImmediate(() => hold(400))
    expect(await kept).toEqual({ error: null, stdout: 'still here\n' })
  })

  it('still times out a child that does not answer, and says so the way Node does', async () => {
    const { error } = await answer('sleep', ['5'], 100)
    expect(error).toMatchObject({ killed: true, code: 'ETIMEDOUT', signal: 'SIGTERM' })
    expect(error!.message).toBe('sleep did not answer within 100 ms')
  })

  it.each(['on this thread', 'on the probe worker'] as const)('fails a tmux that did not answer, though it exits 0 when it is told to end, %s', async (where) => {
    const folder = mkdtempSync(join(tmpdir(), 'tmux-'))
    const ready = join(folder, 'ready')
    writeFileSync(join(folder, 'tmux'), `#!${process.execPath}\nprocess.on('SIGTERM', () => process.exit(0)); require('node:fs').writeFileSync(${JSON.stringify(ready)}, ''); setInterval(() => {}, 1000)\n`, { mode: 0o755 })
    if (where === 'on the probe worker') enableOffThreadExec()
    try {
      const { error } = await new Promise<{ error: Error | null }>((resolve) => {
        run('tmux', ['kill-pane'], { timeout: 2_000, env: { PATH: folder } }, (failure) => resolve({ error: failure }))
      })
      expect(existsSync(ready)).toBe(true)
      expect(error).toMatchObject({ killed: true, code: 'ETIMEDOUT' })
    } finally {
      resetOffThreadExec()
    }
  })

  it.each(['on this thread', 'on the probe worker'] as const)('ends a child that hears no SIGTERM, still as the timeout it is, %s (#6185)', async (where) => {
    const pidFile = join(mkdtempSync(join(tmpdir(), 'deaf-')), 'pid')
    if (where === 'on the probe worker') enableOffThreadExec()
    let pid = 0
    try {
      const deaf = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`
      const ended = new Promise((resolve) => { run(process.execPath, ['-e', deaf], { timeout: 1_500 }, (...given) => resolve(given)) })
      await vi.waitFor(() => { pid = Number(readFileSync(pidFile, 'utf8')); expect(pid).toBeGreaterThan(0) }, 1_400)
      expect(await within(5_000, ended)).toEqual([expect.objectContaining({ killed: true, code: 'ETIMEDOUT', signal: 'SIGTERM' }), '', ''])
      expect(() => process.kill(pid, 0)).toThrow()
    } finally {
      if (pid) try { process.kill(pid, 'SIGKILL') } catch {}
      resetOffThreadExec()
    }
  })

  it('ends within its bound, as a failure, while another process holds its output pipe (#5749)', async () => {
    await endsHeld(run, 'exits')
  })

  it('ends a child it killed as soon as it exits, while another process holds its output pipe (#5749)', async () => {
    await endsHeld(run, 'hangs')
  })

  it('carries what it read of a child whose output another process holds, and its exit code, on the failure (#5749)', async () => {
    await carriesHeld(run)
  })

  it('reads an answer whose output had ended when the deadline came, though Node had not called back yet (#5749)', async () => {
    // Exit 0 racing the kill: the exit and the output's end are read in the poll phase, and Node calls back once the pipes
    // have closed, after the check phase the deadline expires in. Nothing is cut short.
    const stdout = new PassThrough(), stderr = new PassThrough()
    for (const output of [stdout, stderr]) { output.resume(); output.end() }
    await Promise.all([once(stdout, 'end'), once(stderr, 'end')])
    const child = Object.assign(new EventEmitter(), { stdout, stderr, exitCode: 0, signalCode: null, kill: () => false })
    const answered = new Promise<{ error: Error | null; stdout: string }>((resolve) => {
      patientExec((_file: string, _args: string[], _options: object, callback: ExecDone) => {
        setTimeout(() => callback(null, 'answer\n', ''), 100)
        return child
      })('x', [], { timeout: 20 }, (error, out) => resolve({ error, stdout: out }))
    })
    expect(await answered).toEqual({ error: null, stdout: 'answer\n' })
  })

  it('passes a failure through as it is', async () => {
    const { error } = await answer('false', [], 1_000)
    expect(error).toMatchObject({ code: 1 })
    expect(error).not.toMatchObject({ code: 'ETIMEDOUT' })
  })

  it('arms nothing for a call that answered before it returned, or with no timeout', () => {
    vi.useFakeTimers()
    const done = vi.fn()
    // A test's stand-in that answers at once, and returns no child.
    patientExec((_file: string, _args: string[], _options: object, callback: (...a: unknown[]) => void) => callback(null, 'at once', ''))('x', [], { timeout: 50 }, done)
    expect(done).toHaveBeenCalledWith(null, 'at once', '')
    expect(vi.getTimerCount()).toBe(0)
    patientExec(() => undefined)('x', [], {}, done)
    expect(vi.getTimerCount()).toBe(0)
    // One that calls back with nothing but its error, as some stand-ins do.
    patientExec((_file: string, _args: string[], _options: object, callback: (...a: unknown[]) => void) => callback(null))('x', [], {}, done)
    expect(done).toHaveBeenLastCalledWith(null, '', '')
  })

  it('a stand-in with no child to kill times out without throwing', async () => {
    let callback: ((error: Error | null, stdout: string, stderr: string) => void) | null = null
    const done = vi.fn()
    patientExec((_file: string, _args: string[], _options: object, given: typeof callback) => { callback = given })('x', [], { timeout: 10 }, done)
    await new Promise((resolve) => setTimeout(resolve, 50))
    callback!(new Error('killed'), undefined as never, undefined as never)
    expect(done.mock.calls[0][0]).toMatchObject({ code: 'ETIMEDOUT' })
    expect(done.mock.calls[0].slice(1)).toEqual(['', ''])
  })
})

// The step every wait on a short child takes past its deadline, whether it reads the child's output or acts (#5749).
describe('the end of a wait whose output another process holds', () => {
  const said = '[probe] node: output held open by another process'
  const spawned = (then: 'exits' | 'hangs', code = 0) => {
    const { args, endHolder } = holder(then, code)
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    return { child, closed, endHolder }
  }

  it('closes the output of a child that exited, so its close comes with its exit code, and says so once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { child, closed, endHolder } = spawned('exits', 3)
    try {
      await once(child, 'exit')
      const held = vi.fn()
      endHeldOutput(process.execPath, child, held)
      expect(await within(3_000, closed)).toEqual({ code: 3, signal: null })
      expect(held).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls).toEqual([[said]])
    } finally {
      endHolder()
      warn.mockRestore()
    }
  })

  it('waits for a child told to end to exit, then closes what is still held', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { child, closed, endHolder } = spawned('hangs')
    try {
      // Its answer comes once the holder has started.
      await once(child.stdout, 'data')
      const held = vi.fn()
      child.kill()
      endHeldOutput(process.execPath, child, held)
      expect(await within(3_000, closed)).toEqual({ code: null, signal: 'SIGTERM' })
      expect(held).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls).toEqual([[said]])
    } finally {
      endHolder()
      warn.mockRestore()
    }
  })

  it('leaves an output that ended alone: nothing held, nothing said', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stdout = new PassThrough(), stderr = new PassThrough()
    for (const output of [stdout, stderr]) { output.resume(); output.end() }
    await Promise.all([once(stdout, 'end'), once(stderr, 'end')])
    const held = vi.fn()
    try {
      endHeldOutput('x', { stdout, stderr, exitCode: 0, signalCode: null }, held)
      await new Promise((resolve) => setImmediate(resolve))
      expect(held).not.toHaveBeenCalled()
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

// A daemon log line names no path, nor a path's last part, which can name the person's files (architecture.failureLogs.spec.ts).
describe('the end of a child past its time (#6185)', () => {
  /** A child as Node has one: what it was sent, and its exit, which comes when it is told to. */
  const child = () => {
    const sent: Array<NodeJS.Signals | undefined> = []
    const one = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
      kill: (signal?: NodeJS.Signals) => { sent.push(signal); return true } })
    return { one: one as unknown as EndingChild, sent, exits: () => { one.exitCode = 0; one.emit('exit', 0, null) } }
  }
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('is SIGKILL once it has had its moment and has not exited, once', () => {
    const { one, sent } = child()
    endChild(one, 'SIGTERM')
    vi.advanceTimersByTime(END_WAIT_MS - 1)
    expect(sent).toEqual(['SIGTERM'])
    vi.advanceTimersByTime(60_000)
    expect(sent).toEqual(['SIGTERM', 'SIGKILL'])
  })

  it('is the one signal for a child that exits on it, and no timer is left', () => {
    const { one, sent, exits } = child()
    endChild(one, 'SIGTERM')
    exits()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(sent).toEqual(['SIGTERM'])
  })

  it('is SIGKILL alone where that was asked for, and nothing more for a child that has exited', () => {
    const killed = child(), gone = child()
    endChild(killed.one, 'SIGKILL')
    gone.exits()
    endChild(gone.one, 'SIGTERM')
    expect([killed.sent, gone.sent, vi.getTimerCount()]).toEqual([['SIGKILL'], ['SIGTERM'], 0])
  })

  it('is Node\'s one signal on Windows, which nothing there can miss', () => {
    const { one, sent } = child()
    endChild(one, 'SIGTERM', 'win32')
    expect([sent, vi.getTimerCount()]).toEqual([['SIGTERM'], 0])
  })
})

describe('the command a held output is logged under', () => {
  it('is a program the core runs, by its name, and any other is "a command"', () => {
    expect(knownCommand('C:\\Program Files\\Harness\\harness-pty.exe')).toBe('harness-pty')
    expect(knownCommand('/usr/bin/git')).toBe('git')
    expect(knownCommand('ps')).toBe('ps')
    expect(knownCommand('/Users/ada/bin/ada-taxes-2026')).toBe('a command')
  })
})

describe('a deadline that counts only running time', () => {
  afterEach(() => { vi.useRealTimers() })

  it('expires after its time, in the check phase that follows, unless cancelled first', async () => {
    vi.useFakeTimers()
    const expire = vi.fn()
    patientDeadline(100, expire, () => 0)
    vi.advanceTimersByTime(100)
    expect(expire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(expire).toHaveBeenCalledTimes(1)

    const cancelled = vi.fn()
    const cancel = patientDeadline(100, cancelled, () => 0)
    vi.advanceTimersByTime(100)
    cancel()
    vi.advanceTimersByTime(1)
    expect(cancelled).not.toHaveBeenCalled()
  })

  it('gives the window again from now when the loop was held past it, a few times at most', () => {
    vi.useFakeTimers()
    const expire = vi.fn()
    // Every timer fires a full hold late by this clock.
    let now = 0
    const clock = () => now
    patientDeadline(100, expire, clock)
    for (let window = 1; window < MAX_WINDOWS; window++) {
      now += 100 + HELD_MS + 1
      vi.advanceTimersByTime(100)
      vi.advanceTimersByTime(1)
      expect(expire).not.toHaveBeenCalled()
    }
    now += 100 + HELD_MS + 1
    vi.advanceTimersByTime(100)
    vi.advanceTimersByTime(1)
    expect(expire).toHaveBeenCalledTimes(1)
  })

  // A hold that began as the child started and ended just past the deadline: its one timer fired barely late, and the
  // child's answer, sitting unread, was thrown away (an `agent_resume` held for good, e2e/stall.e2e.ts: 5181 ms on 5000).
  it('sees a hold that ends just past the deadline, and gives the window again from then', () => {
    vi.useFakeTimers()
    const expire = vi.fn()
    let now = 0
    patientDeadline(1_000, expire, () => now)
    now = 1_000 + HELD_MS - 1
    vi.advanceTimersByTime(1_000)
    vi.advanceTimersByTime(1)
    expect(expire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(248)
    expect(expire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(expire).toHaveBeenCalledTimes(1)
  })

  it('reads the monotonic clock by default', () => {
    vi.useFakeTimers()
    const expire = vi.fn()
    patientDeadline(10, expire)
    vi.advanceTimersByTime(11)
    vi.advanceTimersByTime(1)
    expect(expire).toHaveBeenCalledTimes(1)
  })
})

describe('the same contract, with the core\'s probes in their worker', () => {
  afterEach(() => { resetOffThreadExec() })

  it('reads an answer that arrived while this loop was held, and never runs the in-thread execFile', async () => {
    enableOffThreadExec()
    const inThread = vi.fn()
    const kept = new Promise<{ error: Error | null; stdout: string }>((resolve) => {
      patientExec(inThread)('echo', ['still here'], { timeout: 100 }, (error, stdout) => resolve({ error, stdout }))
    })
    setImmediate(() => hold(400))
    expect(await kept).toEqual({ error: null, stdout: 'still here\n' })
    expect(inThread).not.toHaveBeenCalled()
  })

  it('reports a timeout exactly as the in-thread path does', async () => {
    enableOffThreadExec()
    const error = await new Promise<Error | null>((resolve) => {
      patientExec(execFile)('sleep', ['5'], { timeout: 100 }, (e) => resolve(e))
    })
    expect(error).toMatchObject({ killed: true, code: 'ETIMEDOUT', signal: 'SIGTERM' })
    expect(error!.message).toBe('sleep did not answer within 100 ms')
  })

  it('never turns an answer into an empty success while the worker is busy spawning', async () => {
    // Found in review: with Node's own timeout in the worker, a burst of probes held the worker spawning
    // past a short probe's deadline; the timer then ran before the exit was read, and Node reported the
    // answered child as success with nothing in it: "no panes", the failure stall.e2e.ts exists for.
    enableOffThreadExec()
    await new Promise((resolve) => { patientExec(execFile)('true', [], {}, resolve) })
    for (let round = 0; round < 3; round++) {
      const answer = new Promise<{ error: (Error & { code?: unknown }) | null; stdout: string }>((resolve) => {
        patientExec(execFile)('sh', ['-c', 'echo answer'], { timeout: 100 }, (error, stdout) => resolve({ error, stdout }))
      })
      const burst = Array.from({ length: 150 }, () => new Promise((resolve) => { patientExec(execFile)('true', [], { timeout: 10_000 }, resolve) }))
      const { error, stdout } = await answer
      await Promise.all(burst)
      if (error) expect(error).toMatchObject({ code: 'ETIMEDOUT' })
      else expect(stdout).toBe('answer\n')
    }
  }, 30_000)

  it('ends within its bound, as a failure, while another process holds its output pipe (#5749)', async () => {
    enableOffThreadExec()
    await endsHeld(patientExec(execFile), 'exits')
  })

  it('ends a child it killed as soon as it exits, while another process holds its output pipe (#5749)', async () => {
    enableOffThreadExec()
    await endsHeld(patientExec(execFile), 'hangs')
  })

  it('carries what it read of a child whose output another process holds, and its exit code, on the failure (#5749)', async () => {
    enableOffThreadExec()
    await carriesHeld(patientExec(execFile))
  })

  it('passes a failure through as it is', async () => {
    enableOffThreadExec()
    const error = await new Promise<Error | null>((resolve) => { patientExec(execFile)('false', [], { timeout: 1_000 }, (e) => resolve(e)) })
    expect(error).toMatchObject({ code: 1 })
  })
})
