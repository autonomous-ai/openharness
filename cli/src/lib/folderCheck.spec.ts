import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CANONICAL_KEPT, ROOTS_KEPT, createFolderCheck, folderRoot, type FolderAnswer, type FolderCheckDeps } from './folderCheck.js'

const NETWORK_CODES = ['UNKNOWN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'ECONNRESET']
const DOES_NOT_ANSWER = '[folders] a folder root does not answer'
const ANSWERS_AGAIN = '[folders] a folder root answers again'
/** Three computers nobody answers (TEST-NET-1), each its own root. */
const DEAD = ['\\\\192.0.2.1\\x\\p', '\\\\192.0.2.2\\x\\p', '\\\\192.0.2.3\\x\\p'] as const

/** Lets every promise the last step settled run its reactions: nothing here waits on real time. */
const flush = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })

/**
 * The check with a manual clock and a stat each test settles: `resolve`, `reject` or leave pending the oldest call
 * on a path. `ask` starts a check and gives what it answered so far, so a test sees it still pending. `known` are the
 * roots known to answer from the start; `realpath` gives `real <path>` and records each call, and throws for a path in
 * `unreadable`.
 */
function rig(platform: NodeJS.Platform = 'win32', { stat: realStat, known = [] }: { stat?: FolderCheckDeps['stat']; known?: string[] } = {}) {
  let time = 0
  const timers: { at: number; fire(): void }[] = []
  const calls: string[] = []
  const pending: { path: string; resolve(found: { isDirectory(): boolean }): void; reject(error: unknown): void }[] = []
  const lines: string[] = []
  const realpaths: string[] = []
  const unreadable = new Set<string>()
  const folders = createFolderCheck({
    platform,
    stat: realStat ?? ((path) => new Promise((resolve, reject) => { calls.push(path); pending.push({ path, resolve, reject }) })),
    known: () => known,
    realpath: (path) => {
      realpaths.push(path)
      if (unreadable.has(path)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      return `real ${path}`
    },
    now: () => time,
    after: (ms) => {
      const timer = { at: time + ms, fire: () => {} }
      const promise = new Promise<void>((resolve) => { timer.fire = resolve })
      timers.push(timer)
      return { promise, cancel: () => { if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1) } }
    },
    log: (line) => { lines.push(line) },
  })
  const take = (path: string) => {
    const at = pending.findIndex((call) => call.path === path)
    if (at < 0) throw new Error(`no pending stat of ${path}`)
    return pending.splice(at, 1)[0]!
  }
  return {
    calls,
    lines,
    realpaths,
    unreadable,
    /** The stats not settled yet, oldest first. */
    open: () => pending.map((call) => call.path),
    check: (path: string) => folders.check(path),
    warm: (paths: Iterable<string | null | undefined>) => folders.warm(paths),
    endWarm: () => folders.endWarm(),
    again: (path: string) => folders.again(path),
    canonical: (path: string) => folders.canonical(path),
    /** Starts a check; `answer` is undefined while it is pending. */
    async ask(path: string): Promise<{ readonly answer: FolderAnswer | undefined }> {
      const seen: { answer: FolderAnswer | undefined } = { answer: undefined }
      void folders.check(path).then((answer) => { seen.answer = answer })
      await flush()
      return seen
    },
    async resolve(path: string, kind: 'dir' | 'file'): Promise<void> {
      take(path).resolve({ isDirectory: () => kind === 'dir' })
      await flush()
    },
    async reject(path: string, code: string): Promise<void> {
      take(path).reject(Object.assign(new Error(code), { code }))
      await flush()
    },
    /** Moves the clock by [ms], firing each timer due on the way at its own time. */
    async advance(ms: number): Promise<void> {
      const target = time + ms
      for (;;) {
        const due = timers.filter((timer) => timer.at <= target).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        timers.splice(timers.indexOf(due), 1)
        time = due.at
        due.fire()
        await flush()
      }
      time = target
      await flush()
    },
  }
}

describe('folderCheck', () => {
  it('macOS and Linux: the same answer as statSync for every kind of path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-folders-'))
    try {
      const folder = join(dir, 'folder'), file = join(dir, 'file')
      mkdirSync(folder)
      writeFileSync(file, '')
      symlinkSync(folder, join(dir, 'link'))
      symlinkSync(join(dir, 'gone'), join(dir, 'dangling'))
      const paths = [folder, file, join(dir, 'missing'), join(dir, 'link'), join(dir, 'dangling'), join(file, 'under')]
      const today = (path: string): FolderAnswer => { try { return statSync(path).isDirectory() ? 'folder' : 'missing' } catch { return 'missing' } }
      for (const platform of ['darwin', 'linux'] as const) {
        const { check } = rig(platform, { stat: (path) => stat(path) })
        for (const path of paths) expect(await check(path), `${platform} ${path}`).toBe(today(path))
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('macOS and Linux: no bound and no memory', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const folders = rig(platform)
      const slow = await folders.ask('/net/slow')
      await folders.advance(600_000)
      expect(slow.answer).toBeUndefined()
      for (const code of ['UNKNOWN', 'ETIMEDOUT']) {
        const seen = await folders.ask(`/net/${code}`)
        await folders.reject(`/net/${code}`, code)
        expect(seen.answer).toBe('missing')
      }
      const first = await folders.ask('/p')
      await folders.resolve('/p', 'dir')
      const second = await folders.ask('/p')
      await folders.resolve('/p', 'dir')
      expect([first.answer, second.answer]).toEqual(['folder', 'folder'])
      expect(folders.calls.filter((path) => path === '/p')).toHaveLength(2)
    }
  })

  it('Windows: a folder, a file and a path that is not there on a drive answer as today', async () => {
    const folders = rig()
    const folder = await folders.ask('C:\\work')
    await folders.resolve('C:\\work', 'dir')
    const file = await folders.ask('C:\\work\\file')
    await folders.resolve('C:\\work\\file', 'file')
    const gone = await folders.ask('C:\\gone')
    await folders.reject('C:\\gone', 'ENOENT')
    expect([folder.answer, file.answer, gone.answer]).toEqual(['folder', 'missing', 'missing'])
  })

  it('Windows: a network error on a local drive is missing, as today', async () => {
    const folders = rig()
    for (const code of NETWORK_CODES) {
      const seen = await folders.ask('C:\\p')
      await folders.reject('C:\\p', code)
      expect(seen.answer, code).toBe('missing')
    }
    expect(folders.calls).toHaveLength(NETWORK_CODES.length)
    expect(folders.lines).toEqual([])
  })

  it('Windows: a share that does not answer is not-answering at the bound', async () => {
    const folders = rig()
    const seen = await folders.ask('\\\\192.0.2.1\\x\\proj')
    await folders.advance(1_999)
    expect(seen.answer).toBeUndefined()
    await folders.advance(1)
    expect(seen.answer).toBe('not-answering')
    expect(folders.calls).toEqual(['\\\\192.0.2.1\\x\\proj'])
  })

  it('Windows: remembered 1 minute, doubling to 15', async () => {
    const folders = rig()
    const path = '\\\\192.0.2.1\\x\\proj'
    await folders.ask(path)
    await folders.advance(2_000)
    // Windows ends the dead call after some 43 s; the memory decides when the next one is made.
    await folders.reject(path, 'UNKNOWN')
    for (const period of [60_000, 120_000, 240_000, 480_000, 900_000, 900_000]) {
      const calls = folders.calls.length
      await folders.advance(period - 1)
      const early = await folders.ask(path)
      expect(early.answer, `${period}`).toBe('not-answering')
      expect(folders.calls, `${period}`).toHaveLength(calls)
      await folders.advance(1)
      const due = await folders.ask(path)
      expect(folders.calls, `${period}`).toHaveLength(calls + 1)
      await folders.advance(2_000)
      expect(due.answer).toBe('not-answering')
      await folders.reject(path, 'UNKNOWN')
    }
  })

  it('Windows: a pending call outlives its memory: the next check waits for it and makes none', async () => {
    const folders = rig()
    const path = '\\\\192.0.2.1\\x\\proj'
    await folders.ask(path)
    await folders.advance(2_000)
    await folders.advance(60_000)
    const waiting = await folders.ask(path)
    await folders.advance(1_999)
    expect(waiting.answer).toBeUndefined()
    await folders.advance(1)
    expect(waiting.answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(1)
    await folders.advance(119_999)
    expect((await folders.ask(path)).answer).toBe('not-answering')
    await folders.advance(1)
    expect((await folders.ask(path)).answer).toBeUndefined()
    expect(folders.calls).toHaveLength(1)
  })

  it('Windows: a network error that ends a call past its memory answers the check waiting on it and adds no memory', async () => {
    // Windows ended some calls on a dead computer only after 85-87 s, past the first minute of memory.
    const folders = rig()
    const path = '\\\\192.0.2.1\\x\\proj'
    await folders.ask(path)
    await folders.advance(2_000)
    await folders.advance(60_000)
    const waiting = await folders.ask(path)
    await folders.advance(1_000)
    await folders.reject(path, 'UNKNOWN')
    expect(waiting.answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(1)
    await folders.ask(path)
    expect(folders.calls).toHaveLength(2)
  })

  it('Windows: a network error on a share is not-answering however fast', async () => {
    const folders = rig()
    for (const [at, code] of NETWORK_CODES.entries()) {
      const path = `\\\\h${at}\\s\\p`
      const seen = await folders.ask(path)
      await folders.reject(path, code)
      expect(seen.answer, code).toBe('not-answering')
    }
    await folders.advance(59_999)
    for (const at of NETWORK_CODES.keys()) expect((await folders.ask(`\\\\h${at}\\s\\p`)).answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(NETWORK_CODES.length)
    await folders.advance(1)
    await folders.ask('\\\\h0\\s\\p')
    expect(folders.calls).toHaveLength(NETWORK_CODES.length + 1)
  })

  it('Windows: a network error on a drive that passed the bound before is not-answering', async () => {
    const folders = rig()
    await folders.ask('Z:\\p')
    await folders.advance(2_000)
    await folders.reject('Z:\\p', 'UNKNOWN')
    await folders.advance(60_000)
    const fast = await folders.ask('Z:\\p')
    await folders.reject('Z:\\p', 'UNKNOWN')
    expect(fast.answer).toBe('not-answering')
    await folders.advance(119_999)
    expect((await folders.ask('Z:\\p')).answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(2)
    await folders.advance(1)
    await folders.ask('Z:\\p')
    expect(folders.calls).toHaveLength(3)
  })

  it('Windows: an answer after the bound clears the memory', async () => {
    const folders = rig()
    const path = '\\\\h\\s\\p'
    await folders.ask(path)
    await folders.advance(2_000)
    await folders.advance(3_000)
    await folders.reject(path, 'ENOENT')
    await folders.advance(1_000)
    const after = await folders.ask(path)
    expect(folders.calls).toHaveLength(2)
    await folders.advance(2_000)
    expect(after.answer).toBe('not-answering')
    await folders.reject(path, 'UNKNOWN')
    await folders.advance(59_999)
    expect((await folders.ask(path)).answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(2)
    await folders.advance(1)
    await folders.ask(path)
    expect(folders.calls).toHaveLength(3)
  })

  it('Windows: one call per root', async () => {
    const answered = rig()
    const first = await answered.ask('\\\\h\\s\\a')
    const second = await answered.ask('\\\\H\\S\\b')
    expect(answered.calls).toEqual(['\\\\h\\s\\a'])
    await answered.advance(100)
    await answered.resolve('\\\\h\\s\\a', 'dir')
    expect(first.answer).toBe('folder')
    expect(answered.calls).toEqual(['\\\\h\\s\\a', '\\\\H\\S\\b'])
    await answered.resolve('\\\\H\\S\\b', 'file')
    expect(second.answer).toBe('missing')

    const silent = rig()
    const dead = await silent.ask('\\\\h\\s\\a')
    await silent.advance(500)
    const behind = await silent.ask('\\\\h\\s\\b')
    await silent.advance(1_500)
    expect(dead.answer).toBe('not-answering')
    await silent.advance(499)
    expect(behind.answer).toBeUndefined()
    await silent.advance(1)
    expect(behind.answer).toBe('not-answering')
    expect(silent.calls).toEqual(['\\\\h\\s\\a'])

    const failed = rig()
    const failing = await failed.ask('\\\\h\\s\\a')
    const after = await failed.ask('\\\\h\\s\\b')
    await failed.reject('\\\\h\\s\\a', 'UNKNOWN')
    expect([failing.answer, after.answer]).toEqual(['not-answering', 'not-answering'])
    expect(failed.calls).toEqual(['\\\\h\\s\\a'])
  })

  it('Windows: the roots of a path', () => {
    for (const path of ['\\\\?\\UNC\\Host\\Share\\x', '\\\\host\\share\\y', '//HOST/share/z']) expect(folderRoot(path), path).toBe('\\\\host\\share')
    for (const path of ['C:\\a', 'c:/b', '\\\\?\\C:\\c']) expect(folderRoot(path), path).toBe('c:')
    expect(folderRoot('\\\\.\\PIPE\\x')).toBe('\\\\.\\pipe\\x')
  })

  it('Windows: the log says a root stopped and started answering, once each, with no path or host', async () => {
    const folders = rig()
    const path = '\\\\192.0.2.1\\x\\proj'
    await folders.ask(path)
    for (const period of [60_000, 120_000, 240_000]) {
      await folders.advance(2_000)
      await folders.reject(path, 'UNKNOWN')
      await folders.advance(period)
      await folders.ask(path)
    }
    await folders.resolve(path, 'dir')
    expect(folders.lines).toEqual([DOES_NOT_ANSWER, ANSWERS_AGAIN])
    for (const line of folders.lines) expect(line).not.toMatch(/192\.0\.2|proj/)
  })

  it('Windows: at most two calls on roots not known to answer', async () => {
    const folders = rig()
    const [a, b, c] = DEAD
    await folders.ask(a)
    await folders.ask(b)
    await folders.advance(1_000)
    const third = await folders.ask(c)
    // The two dead calls pass their bound at 2_000 and go on: their slots stay taken until Windows ends them.
    await folders.advance(1_999)
    expect(third.answer).toBeUndefined()
    await folders.advance(1)
    expect(third.answer).toBe('not-answering')
    expect(folders.calls).toEqual([a, b])
    expect(folders.lines).toEqual([DOES_NOT_ANSWER, DOES_NOT_ANSWER])
    await folders.reject(a, 'UNKNOWN')
    await folders.ask(c)
    expect(folders.calls).toEqual([a, b, c])
  })

  it('Windows: the checks waiting on a root that waits for a slot get not-answering, and it keeps no memory', async () => {
    const folders = rig()
    const [a, b, c] = DEAD
    await folders.ask(a)
    await folders.ask(b)
    const first = await folders.ask(c)
    const behind = await folders.ask(`${c}\\q`)
    await folders.advance(2_000)
    expect([first.answer, behind.answer]).toEqual(['not-answering', 'not-answering'])
    await folders.reject(a, 'UNKNOWN')
    await folders.ask(`${c}\\q`)
    expect(folders.calls).toEqual([a, b, `${c}\\q`])
    expect(folders.lines).toEqual([DOES_NOT_ANSWER, DOES_NOT_ANSWER])
  })

  it('Windows: a check waits for a slot within its bound, the oldest first', async () => {
    const folders = rig()
    const [a, b, c, d] = ['\\\\h1\\s\\p', '\\\\h2\\s\\p', '\\\\h3\\s\\p', '\\\\h4\\s\\p']
    await folders.ask(a)
    await folders.ask(b)
    const third = await folders.ask(c)
    const fourth = await folders.ask(d)
    await folders.advance(1_000)
    await folders.resolve(a, 'dir')
    expect(folders.calls).toEqual([a, b, c])
    await folders.resolve(c, 'dir')
    expect(third.answer).toBe('folder')
    expect(folders.calls).toEqual([a, b, c, d])
    await folders.resolve(d, 'file')
    expect(fourth.answer).toBe('missing')
  })

  it('Windows: the data drive and the system drive need no slot', async () => {
    const folders = rig('win32', { known: ['c:', 'd:'] })
    await folders.ask(DEAD[0])
    await folders.ask(DEAD[1])
    await folders.ask(DEAD[2])
    const system = await folders.ask('C:\\x')
    const data = await folders.ask('D:\\data\\x')
    expect(folders.calls).toEqual([DEAD[0], DEAD[1], 'C:\\x', 'D:\\data\\x'])
    await folders.resolve('C:\\x', 'dir')
    await folders.resolve('D:\\data\\x', 'dir')
    expect([system.answer, data.answer]).toEqual(['folder', 'folder'])
  })

  it('Windows: a root that answered within its bound needs no slot after; one that missed a bound needs one again', async () => {
    const folders = rig()
    const nas = '\\\\nas\\s\\p'
    await folders.ask(nas)
    await folders.resolve(nas, 'dir')
    await folders.ask(DEAD[0])
    await folders.ask(DEAD[1])
    await folders.ask(nas)
    expect(folders.calls).toEqual([nas, DEAD[0], DEAD[1], nas])
    // The NAS stops answering while the two dead calls hold both slots.
    await folders.advance(2_000)
    await folders.reject(nas, 'UNKNOWN')
    await folders.advance(60_000)
    const next = await folders.ask(nas)
    await folders.advance(2_000)
    expect(next.answer).toBe('not-answering')
    expect(folders.calls).toEqual([nas, DEAD[0], DEAD[1], nas])
  })

  it('Windows: warm: the start waits one bound, one call a root', async () => {
    const folders = rig('win32', { known: ['c:'] })
    const [d1, d2, d3] = DEAD
    const nas = '\\\\nas\\s\\p'
    let warmed = false
    void folders.warm(['C:\\a', 'C:\\b', d1, d2, nas, d3, null, undefined]).then(() => { warmed = true })
    await flush()
    expect(folders.open()).toEqual(['C:\\a', d1, d2])
    await folders.resolve('C:\\a', 'dir')
    await folders.advance(500)
    await folders.reject(d1, 'UNKNOWN')
    expect(folders.open()).toEqual([d2, nas])
    await folders.resolve(nas, 'dir')
    expect(folders.open()).toEqual([d2, d3])
    await folders.advance(1_499)
    expect(warmed).toBe(false)
    await folders.advance(1)
    expect(warmed).toBe(true)
    expect(folders.calls).toEqual(['C:\\a', d1, d2, nas, d3])
  })

  it('Windows: warm: a root with no answer is not-answering for the pass, with no call, until endWarm', async () => {
    const folders = rig('win32', { known: ['c:'] })
    const [d1, d2, d3] = DEAD
    const warmed = folders.warm([d1, d2, d3, 'C:\\a'])
    await flush()
    await folders.resolve('C:\\a', 'dir')
    await folders.advance(2_000)
    await warmed
    // Windows ends the two dead calls and their minute passes; the pass still asks none of the three.
    await folders.reject(d1, 'UNKNOWN')
    await folders.reject(d2, 'UNKNOWN')
    await folders.advance(60_000)
    for (const path of DEAD) expect((await folders.ask(path)).answer, path).toBe('not-answering')
    await folders.ask('C:\\b')
    expect(folders.calls).toEqual([d1, d2, 'C:\\a', 'C:\\b'])
    folders.endWarm()
    await folders.ask(d3)
    expect(folders.calls).toEqual([d1, d2, 'C:\\a', 'C:\\b', d3])
  })

  it('macOS and Linux: warm asks nothing', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const folders = rig(platform)
      await folders.warm(['/a', '/b'])
      folders.endWarm()
      expect(folders.calls).toEqual([])
    }
  })

  it('Windows: again: a person\'s restart makes a fresh call within the bound', async () => {
    const path = DEAD[0]
    const folders = rig()
    await folders.ask(path)
    await folders.advance(2_000)
    await folders.reject(path, 'UNKNOWN')
    await folders.advance(8_000)
    folders.again(path)
    const fresh = await folders.ask(path)
    expect(folders.calls).toHaveLength(2)
    await folders.advance(2_000)
    expect(fresh.answer).toBe('not-answering')
    await folders.reject(path, 'UNKNOWN')
    // Only that check: the next ones are answered from memory, whose period doubled at its missed bound.
    expect((await folders.ask(path)).answer).toBe('not-answering')
    await folders.advance(119_999)
    expect((await folders.ask(path)).answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(2)
    await folders.advance(1)
    await folders.ask(path)
    expect(folders.calls).toHaveLength(3)

    const back = rig()
    await back.ask(path)
    await back.advance(2_000)
    await back.reject(path, 'UNKNOWN')
    back.again(path)
    const answered = await back.ask(path)
    await back.advance(500)
    await back.resolve(path, 'dir')
    expect(answered.answer).toBe('folder')
    expect(back.lines).toEqual([DOES_NOT_ANSWER, ANSWERS_AGAIN])
    await back.ask(path)
    expect(back.calls).toHaveLength(3)
  })

  it('Windows: again: one call per root and the slots still hold', async () => {
    const path = DEAD[0]
    const pending = rig()
    await pending.ask(path)
    await pending.advance(2_000)
    pending.again(path)
    const waiting = await pending.ask(path)
    await pending.advance(2_000)
    expect(waiting.answer).toBe('not-answering')
    expect(pending.calls).toEqual([path])
    // Its missed bound counts as any: the period doubles from it.
    await pending.reject(path, 'UNKNOWN')
    await pending.advance(119_999)
    expect((await pending.ask(path)).answer).toBe('not-answering')
    expect(pending.calls).toEqual([path])
    await pending.advance(1)
    await pending.ask(path)
    expect(pending.calls).toEqual([path, path])

    const full = rig()
    await full.ask(path)
    await full.advance(2_000)
    await full.reject(path, 'UNKNOWN')
    await full.ask(DEAD[1])
    await full.ask(DEAD[2])
    full.again(path)
    const refused = await full.ask(path)
    await full.advance(2_000)
    expect(refused.answer).toBe('not-answering')
    expect(full.calls).toEqual([path, DEAD[1], DEAD[2]])
    // With no slot it set no memory: its minute from the first miss still ends at 62_000.
    await full.reject(DEAD[1], 'UNKNOWN')
    await full.advance(57_999)
    expect((await full.ask(path)).answer).toBe('not-answering')
    expect(full.calls).toEqual([path, DEAD[1], DEAD[2]])
    await full.advance(1)
    await full.ask(path)
    expect(full.calls).toEqual([path, DEAD[1], DEAD[2], path])
  })

  it('again on a root never asked keeps nothing, on every platform', async () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const folders = rig(platform)
      folders.again('\\\\h\\s\\p')
      const seen = await folders.ask('\\\\h\\s\\p')
      await folders.resolve('\\\\h\\s\\p', 'dir')
      expect(seen.answer, platform).toBe('folder')
      expect(folders.calls, platform).toEqual(['\\\\h\\s\\p'])
    }
  })

  it('Windows: again: a root the start\'s look got no answer from makes its call before endWarm', async () => {
    const [d1, d2] = DEAD
    const nas = '\\\\nas\\s\\p'
    const folders = rig()
    const warmed = folders.warm([d1, d2, nas])
    await flush()
    await folders.advance(2_000)
    await warmed
    await folders.reject(d1, 'UNKNOWN')
    expect((await folders.ask(nas)).answer).toBe('not-answering')
    expect(folders.calls).toEqual([d1, d2])
    folders.again(nas)
    const fresh = await folders.ask(nas)
    expect(folders.calls).toEqual([d1, d2, nas])
    await folders.resolve(nas, 'dir')
    expect(fresh.answer).toBe('folder')
    // It answered: the start's look no longer holds it.
    await folders.ask(nas)
    expect(folders.calls).toEqual([d1, d2, nas, nas])
  })

  it('Windows: canonical paths, kept on Windows only', async () => {
    const folders = rig()
    await folders.ask('C:\\work')
    await folders.resolve('C:\\work', 'dir')
    expect(folders.canonical('C:\\work')).toBe('real C:\\work')
    await folders.ask('C:\\work')
    await folders.reject('C:\\work', 'ENOENT')
    await folders.ask('C:\\file')
    await folders.resolve('C:\\file', 'file')
    expect(folders.realpaths).toEqual(['C:\\work'])
    expect(folders.canonical('C:\\work')).toBe('real C:\\work')
    expect(folders.canonical('C:\\file')).toBeUndefined()
    folders.unreadable.add('C:\\locked')
    const locked = await folders.ask('C:\\locked')
    await folders.resolve('C:\\locked', 'dir')
    expect(locked.answer).toBe('folder')
    expect(folders.canonical('C:\\locked')).toBeUndefined()

    const mac = rig('darwin')
    await mac.ask('/work')
    await mac.resolve('/work', 'dir')
    expect(mac.realpaths).toEqual([])
    expect(mac.canonical('/work')).toBeUndefined()
  })

  it('Windows: memory stays bounded', async () => {
    const folders = rig('win32', { known: ['c:'] })
    for (let n = 0; n <= CANONICAL_KEPT; n++) {
      await folders.ask(`C:\\f${n}`)
      await folders.resolve(`C:\\f${n}`, 'dir')
    }
    expect(folders.canonical('C:\\f0')).toBeUndefined()
    expect(folders.canonical('C:\\f1')).toBe('real C:\\f1')
    expect(folders.canonical(`C:\\f${CANONICAL_KEPT}`)).toBe(`real C:\\f${CANONICAL_KEPT}`)

    const roots = rig('win32', { known: ['c:'] })
    const busy = DEAD[0], quiet = '\\\\h\\s\\p'
    // The three oldest roots: c:, which known() names and which then stops answering; one whose call never ends; one
    // remembered as not answering.
    await roots.ask('C:\\x')
    await roots.ask(busy)
    await roots.ask(quiet)
    await roots.reject(quiet, 'UNKNOWN')
    await roots.advance(2_000)
    await roots.reject('C:\\x', 'UNKNOWN')
    for (let n = 3; n < ROOTS_KEPT; n++) {
      await roots.ask(`\\\\h${n}\\s\\p`)
      await roots.resolve(`\\\\h${n}\\s\\p`, 'dir')
    }
    expect((await roots.ask(quiet)).answer).toBe('not-answering')
    const calls = roots.calls.length
    await roots.ask('\\\\new\\s\\p')
    await roots.resolve('\\\\new\\s\\p', 'dir')
    // The 257th root: the oldest idle one known() does not name leaves, and its memory with it.
    await roots.ask(quiet)
    expect(roots.calls).toHaveLength(calls + 2)
    await roots.reject(quiet, 'UNKNOWN')
    expect((await roots.ask('C:\\y')).answer).toBe('not-answering')
    await roots.ask(`${busy}\\q`)
    expect(roots.calls).toHaveLength(calls + 2)
  })
})
