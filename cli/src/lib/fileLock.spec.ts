/**
 * One lock file, held by one body at a time. Real files in a throwaway folder; two real Node processes where the claim is
 * about two. What cannot be timed (a contender stopped between two of its steps) is done at the step itself: a hook on
 * this process's file calls, or the same in a process of the test's own.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileLockBusy, withFileLock, withFileLockSync } from './fileLock.js'
import { startedNoLaterThan } from './processProof.js'

type Call = 'open' | 'write' | 'read' | 'look' | 'remove'
const disk = vi.hoisted(() => ({ before: null as ((call: 'open' | 'write' | 'read' | 'look' | 'remove', path: string) => void) | null }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { disk.before?.('open', String(args[0])); return actual.openSync(...args) },
    // A lock's line is written to an open file: its path here is the file's number.
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => { disk.before?.('write', String(args[0])); return actual.writeFileSync(...args) },
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => { disk.before?.('read', String(args[0])); return actual.readFileSync(...args) },
    existsSync: (...args: Parameters<typeof actual.existsSync>) => { disk.before?.('look', String(args[0])); return actual.existsSync(...args) },
    rmSync: (...args: Parameters<typeof actual.rmSync>) => { disk.before?.('remove', String(args[0])); return actual.rmSync(...args) },
  }
})

/** Each pause of this process's, which then lasts no time; null: they last. */
const pauses = vi.hoisted(() => ({ none: null as number[] | null }))
vi.mock('node:timers/promises', async (original) => {
  const actual = await original<typeof import('node:timers/promises')>()
  return { ...actual, setTimeout: (ms: number) => { pauses.none?.push(ms); return actual.setTimeout(pauses.none ? 0 : ms) } }
})

const SOURCE = new URL('./fileLock.ts', import.meta.url).href
const LOADER = new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href
/** A pid no system gives. */
const GONE = 2 ** 22 + 7

let dir = ''
let folder = ''
let lock = ''
const children: Array<{ child: ChildProcess; ended: Promise<number | null> }> = []
const at = (name: string): string => join(dir, name)
const soon = <T>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 20_000, interval: 5 })
const pause = (ms = 5): Promise<void> => new Promise((done) => setTimeout(done, ms))
/** A lock line of a process, and what this version adds to it. */
const line = (pid: number, more: object = {}): string => JSON.stringify({ pid, ...more })
/** The lock as its owner left it, with nothing of its taking over beside it. */
const left = (): string[] => readdirSync(folder)

/** Runs [act] once, just before the next [call] on [path]. */
function before(call: Call, path: string, act: () => void): void {
  disk.before = (made, on) => {
    if (made !== call || on !== path) return
    disk.before = null
    act()
  }
}

const log = (): string[] => existsSync(at('log')) ? readFileSync(at('log'), 'utf8').split('\n').filter(Boolean) : []
/** The bodies of a log of `in`/`out` lines that began before the one ahead of them had ended. */
const overlaps = (lines: readonly string[]): string[] => lines.filter((text, i) =>
  i % 2 === 0 ? !text.startsWith('in ') : text !== lines[i - 1]!.replace('in ', 'out '))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'file-lock-'))
  folder = at('held')
  mkdirSync(folder)
  lock = join(folder, 'a.lock')
})
afterEach(async () => {
  disk.before = null
  pauses.none = null
  vi.restoreAllMocks()
  for (const { child, ended } of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await ended
  }
  rmSync(dir, { recursive: true, force: true })
})

/**
 * A process of the test's own that has this module's lock, `fs` with what [hooks] change, and this log. It says it is
 * there (`ready-<name>`), then runs [body] once `go` is. One nothing lets go ends by itself.
 */
function contender(name: string, body: string, hooks = ''): Promise<number | null> {
  const script = `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    import { join } from 'node:path'
    const [name, dir, lock] = ${JSON.stringify([name, dir, lock])}
    const at = (file) => join(dir, file)
    const cell = new Int32Array(new SharedArrayBuffer(4))
    const sleepSync = (ms) => Atomics.wait(cell, 0, 0, ms)
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
    const giveUp = Date.now() + 60000
    const untilSync = (file) => { while (!fs.existsSync(at(file))) { if (Date.now() > giveUp) process.exit(9); sleepSync(5) } }
    const say = (text) => fs.appendFileSync(at('log'), text + ' ' + name + '\\n')
    ${hooks}
    syncBuiltinESMExports()
    const { withFileLock, withFileLockSync } = await import(${JSON.stringify(SOURCE)})
    fs.writeFileSync(at('ready-' + name), '')
    untilSync('go')
    ${body}
  `
  const child = spawn(process.execPath, ['--import', LOADER, '--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
  const ended = new Promise<number | null>((resolve, reject) => { child.once('error', reject).once('close', resolve) })
  children.push({ child, ended })
  return ended
}

/** A contender's hook: stopped just before it removes [path], the first time it would, until `resume-<name>` is there. */
const stopsBeforeRemoving = (path: string): string => `
  const remove = fs.rmSync
  fs.rmSync = (path, options) => {
    if (String(path) === ${JSON.stringify(path)} && !fs.existsSync(at('stopped-' + name))) {
      fs.writeFileSync(at('stopped-' + name), '')
      untilSync('resume-' + name)
    }
    return remove(path, options)
  }`
/** A contender's hook: it says so (`refused-<name>`) once it has found the lock made by another three times. */
const SAYS_REFUSED = `
  const open = fs.openSync
  let refused = 0
  fs.openSync = (path, ...rest) => {
    try { return open(path, ...rest) } catch (error) {
      if (String(path) === lock && ++refused === 3) fs.writeFileSync(at('refused-' + name), '')
      throw error
    }
  }`
const LONG_BODY = 'await withFileLock(lock, async () => { say("in"); await sleep(200); say("out") }, { waitMs: 20000, stepMs: 5 })'
const resume = (name: string): void => writeFileSync(at(`resume-${name}`), '')
const is = (name: string): boolean => existsSync(at(name))

describe('one body at a time', () => {
  it('in one process', async () => {
    const lines: string[] = []
    const body = (name: number) => async (): Promise<void> => { lines.push(`in ${name}`); await pause(1); lines.push(`out ${name}`) }
    await Promise.all(Array.from({ length: 20 }, (_, name) => withFileLock(lock, body(name), { waitMs: 20_000, stepMs: 1 })))
    expect(lines).toHaveLength(40)
    expect(overlaps(lines)).toEqual([])
    expect(left()).toEqual([])
  })

  it('across two processes, one of them the synchronous way', async () => {
    const twenty = (run: string): string => `for (let i = 0; i < 20; i++) { ${run} }`
    const both = [
      contender('a', twenty('await withFileLock(lock, async () => { say("in"); await sleep(1); say("out") }, { waitMs: 20000, stepMs: 1 })')),
      contender('b', twenty('withFileLockSync(lock, () => { say("in"); sleepSync(1); say("out") }, { waitMs: 20000, stepMs: 1 })')),
    ]
    await soon(() => expect([is('ready-a'), is('ready-b')]).toEqual([true, true]))
    writeFileSync(at('go'), '')
    expect(await Promise.all(both)).toEqual([0, 0])
    expect(log()).toHaveLength(80)
    expect(overlaps(log())).toEqual([])
    expect(left()).toEqual([])
  })

  it('answers what the body does, and the owner line is this process\'s, its file nobody else\'s to read', async () => {
    const seen = await withFileLock(lock, () => ({ line: JSON.parse(readFileSync(lock, 'utf8')) as object, mode: statSync(lock).mode & 0o777 }), { waitMs: 0 })
    expect(seen.line).toMatchObject({ pid: process.pid, since: expect.any(Number), token: expect.any(String) })
    if (process.platform !== 'win32') expect(seen.mode).toBe(0o600)
    expect(withFileLockSync(lock, () => 'ran', { waitMs: 0 })).toBe('ran')
    expect(left()).toEqual([])
  })
})

describe('a lock whose process is gone', () => {
  it('is taken over', async () => {
    writeFileSync(lock, line(GONE))
    expect(await withFileLock(lock, () => 'ran', { waitMs: 0 })).toBe('ran')
    writeFileSync(lock, line(GONE))
    expect(withFileLockSync(lock, () => 'ran', { waitMs: 0 })).toBe('ran')
    expect(left()).toEqual([])
  })

  it('is taken over by one of two processes that find it', async () => {
    writeFileSync(lock, line(GONE))
    writeFileSync(at('go'), '')
    // The first has read the lock again, found it unchanged, and is about to remove it.
    const first = contender('a', LONG_BODY, stopsBeforeRemoving(lock))
    await soon(() => expect(is('stopped-a')).toBe(true))
    // The second finds it, and has either taken it over or been turned away from it.
    const second = contender('b', LONG_BODY, SAYS_REFUSED)
    await soon(() => expect(is('refused-b') || log().includes('in b')).toBe(true))
    resume('a')
    expect(await Promise.all([first, second])).toEqual([0, 0])
    expect(log()).toHaveLength(4)
    expect(overlaps(log())).toEqual([])
    expect(left()).toEqual([])
  })

  it.each(['withFileLock', 'withFileLockSync'])('is not taken from the one that took it over meanwhile (%s)', async (way) => {
    writeFileSync(lock, line(GONE))
    const lines: string[] = []
    let second: Promise<void> | null = null
    before('remove', lock, () => {
      second = withFileLock(lock, async () => { lines.push('in b'); await pause(20); lines.push('out b') }, { waitMs: 20_000 })
    })
    if (way === 'withFileLock') await withFileLock(lock, async () => { lines.push('in a'); await pause(20); lines.push('out a') }, { waitMs: 20_000 })
    else withFileLockSync(lock, () => { lines.push('in a'); lines.push('out a') }, { waitMs: 20_000 })
    await second
    expect(lines).toHaveLength(4)
    expect(overlaps(lines)).toEqual([])
    expect(left()).toEqual([])
  })

  it('is left alone once its owner has changed', async () => {
    writeFileSync(lock, line(GONE))
    // Between judging it and looking again, another let go and a live one took it: the guard is made, then the lock read.
    before('open', `${lock}.reap`, () => { writeFileSync(lock, line(process.pid, { token: 'other' })) })
    await expect(withFileLock(lock, () => 'ran', { waitMs: 0 })).rejects.toThrow(FileLockBusy)
    expect(readFileSync(lock, 'utf8')).toBe(line(process.pid, { token: 'other' }))
    expect(left()).toEqual(['a.lock'])
  })
})

describe('a process that died as it took a dead lock over', () => {
  it.each([
    ['with the lock still there', ['a.lock', 'a.lock.reap']],
    ['the lock gone', ['a.lock.reap']],
    ['and another that died as it cleared that up', ['a.lock', 'a.lock.reap', 'a.lock.reap.reap']],
    ['and another, the lock gone', ['a.lock.reap', 'a.lock.reap.reap']],
    ['and another, the lock and its guard gone', ['a.lock.reap.reap']],
  ])('keeps no one out, and its guard goes (%s)', async (_, names) => {
    for (const name of names) writeFileSync(join(folder, name), line(GONE))
    expect(await withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })).toBe('ran')
    // What no one was in the way of goes with the next dead lock.
    writeFileSync(lock, line(GONE))
    expect(await withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })).toBe('ran')
    expect(left()).toEqual([])
  })

  it('has its guard cleared by one of two processes that find it', async () => {
    writeFileSync(lock, line(GONE))
    writeFileSync(`${lock}.reap`, line(GONE))
    writeFileSync(at('go'), '')
    // The first is about to remove the guard it found. The second is either turned away meanwhile, or has cleared that
    // guard, made its own and is about to remove the lock: then the first must not have removed that new guard.
    const first = contender('a', LONG_BODY, stopsBeforeRemoving(`${lock}.reap`))
    await soon(() => expect(is('stopped-a')).toBe(true))
    const second = contender('b', LONG_BODY, stopsBeforeRemoving(lock) + SAYS_REFUSED)
    await soon(() => expect(is('refused-b') || is('stopped-b')).toBe(true))
    const inside = is('stopped-b')
    resume('a')
    await soon(() => expect(log().includes('in a') || (!inside && is('stopped-b'))).toBe(true))
    resume('b')
    expect(await Promise.all([first, second])).toEqual([0, 0])
    expect(log()).toHaveLength(4)
    expect(overlaps(log())).toEqual([])
    expect(left()).toEqual([])
  })

  it('a living one\'s guard is waited for, then FileLockBusy', async () => {
    writeFileSync(lock, line(GONE))
    writeFileSync(`${lock}.reap`, line(process.pid))
    await expect(withFileLock(lock, () => 'ran', { waitMs: 30 })).rejects.toThrow(FileLockBusy)
    expect(left()).toEqual(['a.lock', 'a.lock.reap'])
  })
})

describe('a lock that is held', () => {
  it('is waited for, then FileLockBusy', async () => {
    writeFileSync(lock, line(process.pid))
    const body = vi.fn()
    await expect(withFileLock(lock, body, { waitMs: 30 })).rejects.toThrow(FileLockBusy)
    expect(() => withFileLockSync(lock, body, { waitMs: 30 })).toThrow(FileLockBusy)
    expect(body).not.toHaveBeenCalled()
    const waits = withFileLock(lock, body, { waitMs: 20_000, stepMs: 1 })
    await pause()
    expect(body).not.toHaveBeenCalled()
    rmSync(lock)
    await waits
    expect(body).toHaveBeenCalledOnce()
  })

  it('is taken over when its process ends while it is waited for', async () => {
    writeFileSync(at('go'), '')
    const ended = contender('a', 'await withFileLock(lock, async () => { say("in"); await sleep(60000) }, { waitMs: 0 })')
    await soon(() => expect(log()).toEqual(['in a']))
    let looks = 0
    disk.before = (call, path) => { if (call === 'look' && path === `${lock}.reap`) looks++ }
    const waits = withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })
    await soon(() => expect(looks).toBeGreaterThan(2))
    children[0]!.child.kill('SIGKILL')
    await ended
    expect(await waits).toBe('ran')
    expect(left()).toEqual([])
  })

  it.each([
    ['old', 500, 1_100],
    ['ahead of the clock (it was set back)', -500, -60_000],
  ])('an owner line cut short counts as no one once 1 s %s', async (_, filling, cut) => {
    const aged = (ms: number): void => {
      writeFileSync(lock, '{"pid":12')
      utimesSync(lock, new Date(Date.now() - ms), new Date(Date.now() - ms))
    }
    aged(filling)
    await expect(withFileLock(lock, () => 'ran', { waitMs: 0 })).rejects.toThrow(FileLockBusy)
    aged(cut)
    expect(await withFileLock(lock, () => 'ran', { waitMs: 0 })).toBe('ran')
    aged(cut)
    expect(withFileLockSync(lock, () => 'ran', { waitMs: 0 })).toBe('ran')
  })

  it('one that took longer than that to write its line does not hold what another took meanwhile', async () => {
    const other = line(process.pid, { token: 'other' })
    const body = vi.fn()
    // Stopped between making the file and filling it (the computer slept): another has the lock by then.
    disk.before = (call, path) => {
      if (call !== 'write' || path === lock) return
      disk.before = null
      rmSync(lock)
      writeFileSync(lock, other)
    }
    await expect(withFileLock(lock, body, { waitMs: 30 })).rejects.toThrow(FileLockBusy)
    expect(body).not.toHaveBeenCalled()
    expect(readFileSync(lock, 'utf8')).toBe(other)
  })

  it('one whose file another had taken and replaced before it looked does not hold the lock', async () => {
    const other = line(process.pid, { token: 'other' })
    const body = vi.fn()
    before('look', `${lock}.reap`, () => { writeFileSync(lock, other) })
    await expect(withFileLock(lock, body, { waitMs: 30 })).rejects.toThrow(FileLockBusy)
    expect(body).not.toHaveBeenCalled()
    expect(readFileSync(lock, 'utf8')).toBe(other)
  })

  it('a lock just made is not held while another may still be taking its line for no one\'s', async () => {
    const body = vi.fn()
    writeFileSync(`${lock}.reap`, line(process.pid))
    await expect(withFileLock(lock, body, { waitMs: 30 })).rejects.toThrow(FileLockBusy)
    expect(left()).toEqual(['a.lock.reap'])
    const waits = withFileLock(lock, body, { waitMs: 20_000, stepMs: 1 })
    await pause()
    expect(body).not.toHaveBeenCalled()
    rmSync(`${lock}.reap`)
    await waits
    expect(body).toHaveBeenCalledOnce()
  })
})

describe('a live pid, with a say on whether it is another process by now', () => {
  const owner = { pid: process.pid, since: 5 }
  const held = line(process.pid, { since: 5, token: 'theirs' })

  it('is taken over when it is', async () => {
    writeFileSync(lock, held)
    const reused = vi.fn(async () => true)
    expect(await withFileLock(lock, () => 'ran', { waitMs: 0, reused })).toBe('ran')
    expect(reused.mock.calls).toEqual([[owner]])
    expect(left()).toEqual([])
  })

  it('holds when it is not, or nobody can say, and is asked about once a wait', async () => {
    writeFileSync(lock, held)
    for (const answer of [async () => false, async () => { throw new Error('no table') }]) {
      const reused = vi.fn<(of: { pid: number; since: number }) => Promise<boolean>>(answer)
      await expect(withFileLock(lock, () => 'ran', { waitMs: 50, stepMs: 1, reused })).rejects.toThrow(FileLockBusy)
      expect(reused.mock.calls).toEqual([[owner]])
    }
    expect(readFileSync(lock, 'utf8')).toBe(held)
  })

  it('holds unasked when its line has no time to judge it by', async () => {
    writeFileSync(lock, line(process.pid))
    const reused = vi.fn(async () => true)
    await expect(withFileLock(lock, () => 'ran', { waitMs: 0, reused })).rejects.toThrow(FileLockBusy)
    expect(reused).not.toHaveBeenCalled()
  })

  it('a dead one is not asked about', async () => {
    writeFileSync(lock, line(GONE, { since: 5 }))
    const reused = vi.fn(async () => false)
    expect(await withFileLock(lock, () => 'ran', { waitMs: 0, reused })).toBe('ran')
    expect(reused).not.toHaveBeenCalled()
  })

  it('holds when the clock was set back after its process started (Windows\' own rule)', async () => {
    const startMarker = `w:${BigInt(Math.round(performance.timeOrigin) + 11_644_473_600_000) * 10_000n}`
    const reused = async ({ since }: { since: number }): Promise<boolean> => !startedNoLaterThan({ startMarker }, since)
    const now = Date.now
    vi.spyOn(Date, 'now').mockImplementation(() => now() - 3_600_000)
    await withFileLock(lock, () => expect(withFileLock(lock, () => 'ran', { waitMs: 0, reused })).rejects.toThrow(FileLockBusy), { waitMs: 0 })
    expect(left()).toEqual([])
  })

  it('a guard whose pid is another process by now goes too', async () => {
    writeFileSync(lock, line(GONE))
    writeFileSync(`${lock}.reap`, held)
    expect(await withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1, reused: async () => true })).toBe('ran')
    expect(left()).toEqual([])
  })
})

describe('the release', () => {
  let paused: number[] = []
  beforeEach(() => {
    pauses.none = paused = []
    vi.spyOn(Atomics, 'wait').mockImplementation((...[, , , ms]) => { paused.push(Number(ms)); return 'timed-out' })
  })

  it('a body that throws releases the lock', async () => {
    const failed = new Error('the body failed')
    await expect(withFileLock(lock, async () => { throw failed }, { waitMs: 0 })).rejects.toBe(failed)
    await expect(withFileLock(lock, () => { throw failed }, { waitMs: 0 })).rejects.toBe(failed)
    expect(() => withFileLockSync(lock, () => { throw failed }, { waitMs: 0 })).toThrow(failed)
    expect(left()).toEqual([])
  })

  it('never removes another owner\'s lock', async () => {
    const other = line(process.pid, { token: 'other' })
    await withFileLock(lock, () => { writeFileSync(lock, other) }, { waitMs: 0 })
    expect(readFileSync(lock, 'utf8')).toBe(other)
    rmSync(lock)
    withFileLockSync(lock, () => { writeFileSync(lock, other) }, { waitMs: 0 })
    expect(readFileSync(lock, 'utf8')).toBe(other)
  })

  it('is tried again when the file is refused, and never replaces what the body answered', async () => {
    let refusals = 0
    const refuse = (times: number): void => {
      refusals = times
      disk.before = (call, path) => {
        if (call === 'remove' && path === lock && refusals-- > 0) throw Object.assign(new Error('refused'), { code: 'EBUSY' })
      }
    }
    refuse(2)
    expect(await withFileLock(lock, () => 'ran', { waitMs: 0, stepMs: 1 })).toBe('ran')
    expect(left()).toEqual([])
    refuse(2)
    expect(withFileLockSync(lock, () => 'ran', { waitMs: 0, stepMs: 1 })).toBe('ran')
    expect(left()).toEqual([])
    expect(paused.splice(0)).toEqual(Array(4).fill(50))
    refuse(Infinity)
    expect(await withFileLock(lock, () => 'ran', { waitMs: 0, stepMs: 1 })).toBe('ran')
    expect(left()).toEqual(['a.lock'])
    expect(paused).toEqual(Array(9).fill(50))
  })

  /** [path] is refused to whoever would remove it, for as many times as a release tries; [after] follows. */
  const keptIn = (path: string, after: () => void = () => {}): void => {
    let refusals = 10
    disk.before = (call, on) => {
      if (call !== 'remove' || on !== path) return
      if (--refusals === 0) { disk.before = null; after() }
      throw Object.assign(new Error('refused'), { code: 'EBUSY' })
    }
  }

  it.each([
    ['withFileLock', (): unknown => withFileLock(lock, () => 'ran', { waitMs: 0 })],
    ['withFileLockSync', (): unknown => withFileLockSync(lock, () => 'ran', { waitMs: 0 })],
  ])('a lock it could not remove in time is nobody\'s to this process (%s)', async (_, take) => {
    keptIn(lock)
    expect(await take()).toBe('ran')
    expect(left()).toEqual(['a.lock'])
    expect(await take()).toBe('ran')
    expect(left()).toEqual([])
  })

  it('nor to one that has waited for it since before', async () => {
    let waits: Promise<string> | null = null
    await withFileLock(lock, async () => {
      waits = withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })
      keptIn(lock)
    }, { waitMs: 0 })
    expect(await waits).toBe('ran')
    expect(left()).toEqual([])
  })

  it('a guard it could not remove in time goes, and says nothing of the lock its line is in too', async () => {
    writeFileSync(lock, line(GONE))
    keptIn(`${lock}.reap`)
    expect(await withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })).toBe('ran')
    expect(left()).toEqual([])
    writeFileSync(lock, line(GONE))
    keptIn(`${lock}.reap`, () => { before('open', lock, () => { rmSync(`${lock}.reap`) }) })
    await withFileLock(lock, () => expect(withFileLock(lock, () => 'ran', { waitMs: 0 })).rejects.toThrow(FileLockBusy), { waitMs: 20_000, stepMs: 1 })
    expect(left()).toEqual([])
  })
})

describe('what cannot be locked', () => {
  const refused = (code: string): Error => Object.assign(new Error(code), { code })
  const asWindows = async (act: () => Promise<void>): Promise<void> => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try { await act() } finally { Object.defineProperty(process, 'platform', platform) }
  }

  it('a folder that is not there says so, and none is made', async () => {
    const body = vi.fn()
    await expect(withFileLock(join(folder, 'none', 'a.lock'), body, { waitMs: 20_000 })).rejects.toMatchObject({ code: 'ENOENT' })
    expect(() => withFileLockSync(join(folder, 'none', 'a.lock'), body, { waitMs: 20_000 })).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    expect(body).not.toHaveBeenCalled()
    expect(left()).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('one that cannot be read, or made, says so at once', async () => {
    mkdirSync(lock)
    await expect(withFileLock(lock, () => 'ran', { waitMs: 20_000 })).rejects.toMatchObject({ code: 'EISDIR' })
    rmSync(lock, { recursive: true })
    for (const [call, code] of [['open', 'ENOSPC'], ['write', 'ENOSPC'], ['open', 'EACCES']] as const) {
      disk.before = (made) => { if (made === call) throw refused(code) }
      await expect(withFileLock(lock, () => 'ran', { waitMs: 20_000 })).rejects.toMatchObject({ code })
      disk.before = null
      rmSync(lock, { force: true })
    }
  })

  it('an error that is no wait is thrown with none, and one of a release is not waited out', () => {
    const waits = vi.spyOn(Atomics, 'wait')
    const take = (): string => withFileLockSync(lock, () => 'ran', { waitMs: 0 })
    disk.before = (call, path) => { if (path === lock && (call === 'open' || call === 'read')) throw refused('EMFILE') }
    expect(take).toThrow(expect.objectContaining({ code: 'EMFILE' }))
    writeFileSync(lock, line(GONE))
    disk.before = (call, path) => { if (path === lock && call === 'read') throw refused('EACCES') }
    expect(take).toThrow(expect.objectContaining({ code: 'EACCES' }))
    disk.before = null
    rmSync(lock)
    disk.before = (call) => { if (call === 'remove') throw refused('EIO') }
    expect(take()).toBe('ran')
    expect(waits).not.toHaveBeenCalled()
  })

  describe('a full disk', () => {
    /** Whether a lock's or a guard's line is what is written. */
    const filling = (call: Call, path: string): boolean => call === 'write' && /^\d+$/.test(path)
    const full = (): void => { disk.before = (call, path) => { if (filling(call, path)) throw refused('ENOSPC') } }
    const ways: Array<[string, () => Promise<unknown>]> = [
      ['withFileLock', () => withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })],
      ['withFileLockSync', async () => withFileLockSync(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })],
    ]
    /** The lock and what is beside it are older than a file being filled. */
    const age = (): void => {
      const then = new Date(Date.now() - 5_000)
      for (const name of left()) utimesSync(join(folder, name), then, then)
    }

    it.each(ways)('says so, and no file that could not be filled is left (%s)', async (_, take) => {
      full()
      await expect(take()).rejects.toMatchObject({ code: 'ENOSPC' })
      expect(left()).toEqual([])
      disk.before = null
      writeFileSync(lock, line(GONE))
      full()
      await expect(take()).rejects.toMatchObject({ code: 'ENOSPC' })
      expect(left()).toEqual(['a.lock'])
      disk.before = null
      expect(await take()).toBe('ran')
      expect(left()).toEqual([])
    })

    it('what another made in its place meanwhile stays', async () => {
      const other = line(process.pid, { token: 'other' })
      disk.before = (call, path) => {
        if (!filling(call, path)) return
        disk.before = null
        rmSync(lock)
        writeFileSync(lock, other)
        throw refused('ENOSPC')
      }
      await expect(withFileLock(lock, () => 'ran', { waitMs: 0 })).rejects.toMatchObject({ code: 'ENOSPC' })
      expect(readFileSync(lock, 'utf8')).toBe(other)
    })

    it('one that nothing can be removed from either is left a few files, and they go once there is space', async () => {
      for (let i = 0; i < 12; i++) {
        disk.before = (call, path) => {
          if (call === 'remove') throw refused('EBUSY')
          if (filling(call, path)) throw refused('ENOSPC')
        }
        // What it says first is why it could not be made, not why that could not be taken back.
        await expect(withFileLock(lock, () => 'ran', { waitMs: 0 })).rejects.toThrow(i === 0 ? /^ENOSPC$/ : /^/)
        disk.before = null
        age()
      }
      expect(left().length).toBeLessThanOrEqual(4)
      expect(await withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })).toBe('ran')
      expect(left()).toEqual([])
    })

    it.each(ways)('guards left as deep as a name can be keep no one out (%s)', async (_, take) => {
      for (let name = 'a.lock'; name.length <= 255; name += '.reap') writeFileSync(join(folder, name), '')
      age()
      expect(await take()).toBe('ran')
      expect(await take()).toBe('ran')
      expect(existsSync(lock)).toBe(false)
    })
  })

  it('a dead one whose taking over fails says so, and leaves no guard', async () => {
    writeFileSync(lock, line(GONE))
    before('remove', lock, () => { throw refused('EIO') })
    await expect(withFileLock(lock, () => 'ran', { waitMs: 20_000 })).rejects.toMatchObject({ code: 'EIO' })
    expect(left()).toEqual(['a.lock'])
  })

  it('one Windows refuses for a moment is tried again, until the wait is over', async () => {
    await asWindows(async () => {
      let refusals = 2
      disk.before = (call, path) => { if (call === 'open' && path === lock && refusals-- > 0) throw refused('EPERM') }
      expect(await withFileLock(lock, () => 'ran', { waitMs: 20_000, stepMs: 1 })).toBe('ran')
      refusals = Infinity
      await expect(withFileLock(lock, () => 'ran', { waitMs: 20, stepMs: 1 })).rejects.toMatchObject({ code: 'EPERM' })
      pauses.none = []
      disk.before = (call) => { if (call === 'open') throw refused('ENOSPC') }
      await expect(withFileLock(lock, () => 'ran', { waitMs: 20_000 })).rejects.toMatchObject({ code: 'ENOSPC' })
      expect(pauses.none).toEqual([])
    })
  })
})
