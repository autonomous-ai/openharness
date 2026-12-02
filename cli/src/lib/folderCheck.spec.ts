import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CANONICAL_KEPT, FOLDER_BOUND_MS, ROOTS_KEPT, after, createFolderCheck, folderRoot, type FolderAnswer, type FolderCheckDeps, type FolderFinding } from './folderCheck.js'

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
function rig(platform: NodeJS.Platform = 'win32', { stat: realStat, known = [], realpath }: { stat?: FolderCheckDeps['stat']; known?: string[]; realpath?: FolderCheckDeps['realpath'] } = {}) {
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
    realpath: realpath ?? (async (path) => {
      realpaths.push(path)
      if (unreadable.has(path)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      return `real ${path}`
    }),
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
  /** What [found] answered so far: undefined while it is pending. */
  const started = async <T extends FolderFinding>(found: () => Promise<T>): Promise<{ readonly answer: T | undefined }> => {
    const seen: { answer: T | undefined } = { answer: undefined }
    void found().then((answer) => { seen.answer = answer })
    await flush()
    return seen
  }
  return {
    calls,
    lines,
    realpaths,
    unreadable,
    /** The stats not settled yet, oldest first. */
    open: () => pending.map((call) => call.path),
    check: (path: string) => folders.check(path),
    checkGone: (path: string) => folders.checkGone(path),
    warm: (paths: Iterable<string | null | undefined>) => folders.warm(paths),
    endWarm: () => folders.endWarm(),
    canonical: (path: string) => folders.canonical(path),
    answered: (path: string) => folders.answered(path),
    /** Starts a check, as a held pass makes one; `answer` is undefined while it is pending. */
    ask: (path: string) => started(() => folders.check(path)),
    /** Starts a check as a person's request makes one: never answered from memory. */
    askAgain: (path: string) => started(() => folders.again(path)),
    /** Starts the cwd repair's check, which tells `gone` from `missing`. */
    askGone: (path: string) => started(() => folders.checkGone(path)),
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
      // The cwd repair's: only a stat that failed with ENOENT is gone (`missing` dangles, `file/under` is ENOTDIR).
      const proved = (path: string): FolderFinding => {
        try { return statSync(path).isDirectory() ? 'folder' : 'missing' } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'missing' }
      }
      for (const platform of ['darwin', 'linux'] as const) {
        const { check, checkGone } = rig(platform, { stat: (path) => stat(path) })
        for (const path of paths) expect(await check(path), `${platform} ${path}`).toBe(today(path))
        for (const path of paths) expect(await checkGone(path), `${platform} ${path}`).toBe(proved(path))
      }
      expect(paths.map(proved)).toEqual(['folder', 'missing', 'gone', 'folder', 'gone', 'missing'])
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

  // The cwd repair moves a row only on proof its folder is not there: UNKNOWN on a local drive, EACCES or a file is none.
  it('the cwd repair\'s check tells a folder that is gone (ENOENT) from any other missing; every other check says missing', async () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const folders = rig(platform)
      const answers: Record<string, FolderFinding | undefined>[] = []
      for (const [code, root] of [['ENOENT', 'C:'], ['ENOENT', '\\\\nas\\s'], ['EACCES', 'C:'], ['EPERM', 'C:'], ['ENOTDIR', 'C:'], ['UNKNOWN', 'C:']] as const) {
        const path = `${root}\\${code}`
        const gone = await folders.askGone(path)
        await folders.reject(path, code)
        const checked = await folders.ask(path)
        await folders.reject(path, code)
        const again = await folders.askAgain(path)
        await folders.reject(path, code)
        answers.push({ [code]: gone.answer, check: checked.answer, again: again.answer })
      }
      const file = await folders.askGone('C:\\file')
      await folders.resolve('C:\\file', 'file')
      const folder = await folders.askGone('C:\\work')
      await folders.resolve('C:\\work', 'dir')
      expect(answers, platform).toEqual([
        { ENOENT: 'gone', check: 'missing', again: 'missing' },
        { ENOENT: 'gone', check: 'missing', again: 'missing' },
        { EACCES: 'missing', check: 'missing', again: 'missing' },
        { EPERM: 'missing', check: 'missing', again: 'missing' },
        { ENOTDIR: 'missing', check: 'missing', again: 'missing' },
        { UNKNOWN: 'missing', check: 'missing', again: 'missing' },
      ])
      expect([file.answer, folder.answer], platform).toEqual(['missing', 'folder'])
    }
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

  it('Windows: past a loop held beyond the bound, a folder whose stat finished answers and one that never answers is a miss', async () => {
    // The core's own bound, on the real event loop (Windows VM, 2026-12-02): workspaces asked every row's folder as the
    // services started, then the start's synchronous work held the loop past the bound, and the bounds' timers ran
    // before the poll phase delivered the stats on `C:` that had finished. Each was logged as not answering, its row held.
    const dir = mkdtempSync(join(tmpdir(), 'harness-folders-'))
    try {
      const lines: string[] = []
      const folders = createFolderCheck({
        platform: 'win32',
        stat: (path) => path === DEAD[0] ? new Promise(() => {}) : stat(path),
        known: () => [],
        realpath: async (path) => path,
        now: () => performance.now(),
        after,
        log: (line) => { lines.push(line) },
      })
      // From an I/O callback, as the start's work runs: the timers come before the next poll.
      await stat(dir)
      const answered = folders.check(dir)
      const dead = folders.check(DEAD[0])
      const until = performance.now() + FOLDER_BOUND_MS + 100
      while (performance.now() < until) { /* the start's synchronous work */ }
      expect(await answered).toBe('folder')
      expect(await dead).toBe('not-answering')
      expect(lines).toEqual([DOES_NOT_ANSWER])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 10_000)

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

  it('Windows: a root that answered within its bound needs no slot; past a missed bound its call holds one until it settles', async () => {
    const folders = rig()
    const nas = '\\\\nas\\s\\p'
    const [d0, d1, d2] = DEAD
    await folders.ask(nas)
    await folders.resolve(nas, 'dir')
    await folders.ask(d0)
    await folders.ask(d1)
    await folders.ask(nas)
    expect(folders.calls).toEqual([nas, d0, d1, nas])
    // The NAS stops answering while two dead calls hold both slots: past its bound its call holds a third pool thread,
    // so a slot is handed over only once two of the three have ended.
    await folders.advance(2_000)
    await folders.ask(d2)
    await folders.reject(d0, 'UNKNOWN')
    expect(folders.calls).toEqual([nas, d0, d1, nas])
    await folders.reject(d1, 'UNKNOWN')
    expect(folders.calls).toEqual([nas, d0, d1, nas, d2])
    // It is no longer known to answer: its next call waits for a slot as any.
    await folders.reject(nas, 'UNKNOWN')
    await folders.advance(60_000)
    await folders.ask(d0)
    const next = await folders.ask(nas)
    await folders.advance(2_000)
    expect(next.answer).toBe('not-answering')
    expect(folders.calls).toEqual([nas, d0, d1, nas, d2, d0])
  })

  it('Windows: a network error makes no root known to answer', async () => {
    const folders = rig()
    // Y: answered before, Z: never did; Windows answers both from its memory of a failure.
    await folders.ask('Y:\\p')
    await folders.resolve('Y:\\p', 'dir')
    for (const path of ['Y:\\p', 'Z:\\p']) {
      const fast = await folders.ask(path)
      await folders.reject(path, 'UNKNOWN')
      expect(fast.answer, path).toBe('missing')
    }
    await folders.ask(DEAD[0])
    await folders.ask(DEAD[1])
    // Windows' memory lapses and the next call may take 43 s: each waits for a slot as any root not known to answer.
    const y = await folders.ask('Y:\\p')
    const z = await folders.ask('Z:\\p')
    expect(folders.calls).toEqual(['Y:\\p', 'Y:\\p', 'Z:\\p', DEAD[0], DEAD[1]])
    await folders.advance(2_000)
    expect([y.answer, z.answer]).toEqual(['not-answering', 'not-answering'])
  })

  it('Windows: on a known drive a folder that does not answer is remembered alone, and the drive needs no slot', async () => {
    const folders = rig('win32', { known: ['c:'] })
    // A folder under c: that is a link to a share whose computer does not answer.
    const linked = 'C:\\work\\nas', app = 'C:\\work\\app'
    const dead = await folders.ask(linked)
    await folders.advance(2_000)
    expect(dead.answer).toBe('not-answering')
    // Until Windows ends it, it holds a pool thread: a slot, as a call on a root not known to answer.
    await folders.ask(DEAD[0])
    await folders.ask(DEAD[1])
    expect(folders.calls).toEqual([linked, DEAD[0]])
    await folders.reject(linked, 'UNKNOWN')
    expect(folders.calls).toEqual([linked, DEAD[0], DEAD[1]])
    // A call on c: passed its bound and none answered within it since: another folder on c: waits for a slot.
    const healthy = await folders.ask(app)
    expect(folders.calls).toEqual([linked, DEAD[0], DEAD[1]])
    await folders.reject(DEAD[0], 'UNKNOWN')
    expect(folders.calls).toEqual([linked, DEAD[0], DEAD[1], app])
    await folders.resolve(app, 'dir')
    expect(healthy.answer).toBe('folder')
    expect((await folders.ask(linked)).answer).toBe('not-answering')
    // It answered within its bound: with both slots held, another folder on c: is asked at once.
    await folders.ask(DEAD[2])
    await folders.ask('C:\\work\\b')
    expect(folders.open()).toEqual([DEAD[1], DEAD[2], 'C:\\work\\b'])
  })

  it('Windows: on a known drive, past a call\'s missed bound, its links to a computer that does not answer hold two slots at most', async () => {
    const folders = rig('win32', { known: ['c:'] })
    // Folders under c: that are links to a share whose computer does not answer: each is a root of its own.
    const first = 'C:\\nas\\p0'
    const links = [1, 2, 3, 4, 5].map((n) => `C:\\nas\\p${n}`)
    await folders.ask(first)
    await folders.advance(2_000)
    // A held pass asks the rest: one takes the free slot, the others find none, and nothing is kept of them.
    const held: { readonly answer: FolderAnswer | undefined }[] = []
    for (const path of links) held.push(await folders.ask(path))
    await folders.advance(2_000)
    expect(held.map((check) => check.answer)).toEqual(links.map(() => 'not-answering'))
    expect(folders.open()).toEqual([first, links[0]])
    // A folder on c: that answers, asked once a slot frees, answers within its bound.
    await folders.reject(first, 'UNKNOWN')
    const app = await folders.ask('C:\\work\\app')
    expect(folders.open()).toEqual([links[0], 'C:\\work\\app'])
    await folders.resolve('C:\\work\\app', 'dir')
    expect(app.answer).toBe('folder')
  })

  it('Windows: a known drive: one call a folder, its folders at once', async () => {
    const folders = rig('win32', { known: ['c:'] })
    const first = await folders.ask('C:\\a')
    const same = await folders.ask('C:\\a')
    const other = await folders.ask('C:\\b')
    expect(folders.calls).toEqual(['C:\\a', 'C:\\b'])
    await folders.resolve('C:\\a', 'dir')
    await folders.resolve('C:\\b', 'file')
    expect([first.answer, same.answer, other.answer]).toEqual(['folder', 'folder', 'missing'])
    expect(folders.calls).toEqual(['C:\\a', 'C:\\b'])
  })

  it('Windows: a network error on a known drive is missing, even on a folder of it that once passed the bound', async () => {
    const folders = rig('win32', { known: ['c:'] })
    // A full pool: a stat on c: waits behind calls on computers that do not answer, then answers.
    const busy = await folders.ask('C:\\work')
    await folders.advance(2_000)
    expect(busy.answer).toBe('not-answering')
    await folders.resolve('C:\\work', 'dir')
    for (const path of ['C:\\work', 'C:\\other']) {
      const seen = await folders.ask(path)
      await folders.reject(path, 'UNKNOWN')
      expect(seen.answer, path).toBe('missing')
    }
  })

  it('Windows: a share that answers in 700 ms is judged by each call\'s own bound, not by what its callers had left', async () => {
    const folders = rig()
    const nas = ['a', 'b', 'c', 'd'].map((name) => `\\\\nas\\s\\${name}`)
    const seen: { readonly answer: FolderAnswer | undefined }[] = []
    for (const path of nas) seen.push(await folders.ask(path))
    // One call a root: each starts when the one before it answers, the third 600 ms before its callers' bound.
    for (const path of nas.slice(0, 3)) {
      await folders.advance(700)
      await folders.resolve(path, 'dir')
    }
    expect(seen.map((check) => check.answer)).toEqual(['folder', 'folder', 'not-answering', 'not-answering'])
    expect(folders.lines).toEqual([])
    // Every call answered within its own bound: known, it needs no slot.
    await folders.ask(DEAD[0])
    await folders.ask(DEAD[1])
    await folders.ask('\\\\nas\\s\\e')
    expect(folders.calls).toEqual([...nas.slice(0, 3), DEAD[0], DEAD[1], '\\\\nas\\s\\e'])
  })

  it('Windows: a slot handed over just before its caller\'s bound: the call is judged on its own', async () => {
    const folders = rig()
    const nas = '\\\\nas\\s\\p'
    await folders.ask(DEAD[0])
    await folders.ask(nas)
    const drive = await folders.ask('E:\\work')
    await folders.advance(1_999)
    await folders.resolve(nas, 'dir')
    await folders.advance(1)
    expect(drive.answer).toBe('not-answering')
    await folders.advance(1)
    await folders.resolve('E:\\work', 'dir')
    expect(folders.lines).toEqual([DOES_NOT_ANSWER])
    // E: answered 2 ms into its call: known, it needs no slot.
    await folders.ask(DEAD[1])
    await folders.ask('E:\\work')
    expect(folders.calls).toEqual([DEAD[0], nas, 'E:\\work', DEAD[1], 'E:\\work'])
  })

  it('Windows: a root that answers only past its bound is said not to answer once, and to answer again within it', async () => {
    const folders = rig()
    const path = '\\\\slow\\s\\p'
    for (let pass = 0; pass < 3; pass++) {
      await folders.ask(path)
      await folders.advance(3_000)
      await folders.resolve(path, 'dir')
    }
    expect(folders.lines).toEqual([DOES_NOT_ANSWER])
    await folders.ask(path)
    await folders.resolve(path, 'dir')
    expect(folders.lines).toEqual([DOES_NOT_ANSWER, ANSWERS_AGAIN])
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

  it('Windows: warm: until endWarm a check that finds no slot answers at once, with no memory', async () => {
    const folders = rig()
    const [d1, d2, d3] = DEAD
    const warmed = folders.warm(['Z:\\p', d1, d2])
    await flush()
    // Windows answers Z: from its memory of a failure: missing, and Z: is not known to answer.
    await folders.reject('Z:\\p', 'UNKNOWN')
    await folders.advance(2_000)
    await warmed
    // The restore asks its rows one after another, so none waits a bound for a slot.
    expect((await folders.ask('Z:\\q')).answer).toBe('not-answering')
    expect(folders.calls).toEqual(['Z:\\p', d1, d2])
    await folders.reject(d1, 'UNKNOWN')
    await folders.ask('Z:\\q')
    expect(folders.calls).toEqual(['Z:\\p', d1, d2, 'Z:\\q'])
    // After the start a check waits for a slot within its bound again.
    folders.endWarm()
    const later = await folders.ask(d3)
    expect(later.answer).toBeUndefined()
    await folders.reject(d2, 'UNKNOWN')
    expect(folders.calls).toEqual(['Z:\\p', d1, d2, 'Z:\\q', d3])
  })

  it('Windows: warm: until endWarm a root the look never saw is not-answering at once, with no call and no memory', async () => {
    const folders = rig('win32', { known: ['c:'] })
    const [d1, d2, d3] = DEAD
    const warmed = folders.warm([d1, d2])
    await flush()
    await folders.advance(2_000)
    await warmed
    await folders.reject(d1, 'UNKNOWN')
    // A row on a root the look never saw (the cwd repair moved it), with a slot free: the start waits one bound in all.
    expect((await folders.ask(d3)).answer).toBe('not-answering')
    // A drive known() names is known to answer from the start.
    const local = await folders.ask('C:\\x')
    await folders.resolve('C:\\x', 'dir')
    expect(local.answer).toBe('folder')
    expect(folders.calls).toEqual([d1, d2, 'C:\\x'])
    folders.endWarm()
    await folders.ask(d3)
    expect(folders.calls).toEqual([d1, d2, 'C:\\x', d3])
  })

  it('Windows: warm: a check while the look runs, on a root outside it, waits for a slot as any and gets its answer', async () => {
    const folders = rig()
    const [d1, d2] = DEAD
    const nas = '\\\\nas\\s\\p'
    const warmed = folders.warm([d1, d2])
    // The cwd repair's, begun with the look: a stopped agent's folder, on a root no saved row is on.
    const repair = await folders.askGone(nas)
    await folders.advance(500)
    await folders.reject(d1, 'UNKNOWN')
    expect(folders.calls).toEqual([d1, d2, nas])
    await folders.resolve(nas, 'dir')
    expect(repair.answer).toBe('folder')
    await folders.advance(1_500)
    await warmed
  })

  it('macOS and Linux: warm asks nothing', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const folders = rig(platform)
      await folders.warm(['/a', '/b'])
      folders.endWarm()
      expect(folders.calls).toEqual([])
    }
  })

  it('Windows: again: a person\'s request makes a call within the bound, never answered from memory', async () => {
    const path = DEAD[0]
    const folders = rig()
    await folders.ask(path)
    await folders.advance(2_000)
    await folders.reject(path, 'UNKNOWN')
    await folders.advance(8_000)
    // A held pass on the root is answered from memory, with no call.
    expect((await folders.ask(path)).answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(1)
    const fresh = await folders.askAgain(path)
    expect(folders.calls).toHaveLength(2)
    await folders.advance(2_000)
    expect(fresh.answer).toBe('not-answering')
    await folders.reject(path, 'UNKNOWN')
    // The passes after it are answered from memory, whose period doubled at its missed bound.
    expect((await folders.ask(path)).answer).toBe('not-answering')
    await folders.advance(119_999)
    expect((await folders.ask(path)).answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(2)
    await folders.advance(1)
    await folders.ask(path)
    expect(folders.calls).toHaveLength(3)

    // Its computer answers again: the person's request is answered by its call, and goes on.
    const back = rig()
    await back.ask(path)
    await back.advance(2_000)
    await back.reject(path, 'UNKNOWN')
    expect((await back.ask(path)).answer).toBe('not-answering')
    const answered = await back.askAgain(path)
    expect(back.calls).toHaveLength(2)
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
    const waiting = await pending.askAgain(path)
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
    const refused = await full.askAgain(path)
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

  it('Windows: again: a missed bound counts once, however many requests waited through it', async () => {
    const folders = rig()
    const path = DEAD[0]
    const first = await folders.askAgain(path)
    const second = await folders.askAgain(path)
    await folders.advance(2_000)
    expect([first.answer, second.answer]).toEqual(['not-answering', 'not-answering'])
    await folders.reject(path, 'UNKNOWN')
    // One minute from the miss, not two.
    await folders.advance(59_999)
    expect((await folders.ask(path)).answer).toBe('not-answering')
    expect(folders.calls).toEqual([path])
    await folders.advance(1)
    await folders.ask(path)
    expect(folders.calls).toEqual([path, path])
  })

  it('Windows: again: a held pass on another row of the same computer is still answered from memory', async () => {
    const folders = rig()
    const [row, other] = ['\\\\192.0.2.1\\x\\a', '\\\\192.0.2.1\\x\\b']
    await folders.ask(row)
    await folders.advance(2_000)
    await folders.reject(row, 'UNKNOWN')
    await folders.advance(8_000)
    await folders.askAgain(row)
    expect((await folders.ask(other)).answer).toBe('not-answering')
    expect(folders.calls).toEqual([row, row])
  })

  it('again: a call as any check makes, on a root never asked and off Windows', async () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const folders = rig(platform)
      const seen = await folders.askAgain('\\\\h\\s\\p')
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
    const fresh = await folders.askAgain(nas)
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

  it('Windows: a real path still being taken holds no answer, and is kept once it settles', async () => {
    // A share that answers within the bound still takes a network round trip per path component to give its real path:
    // the check answers without it, and the Windows Store list reads it once it came.
    let settle!: (real: string) => void
    const folders = rig('win32', { realpath: () => new Promise((resolve) => { settle = resolve }) })
    const found = await folders.ask('\\\\nas\\s\\p')
    await folders.resolve('\\\\nas\\s\\p', 'dir')
    expect(found.answer).toBe('folder')
    expect(folders.canonical('\\\\nas\\s\\p')).toBeUndefined()
    settle('\\\\nas\\s\\real')
    await flush()
    expect(folders.canonical('\\\\nas\\s\\p')).toBe('\\\\nas\\s\\real')
  })

  it('Windows: a folder is answered once its real path is kept, until its root stops answering; elsewhere always, with no call', async () => {
    let settle!: (real: string) => void
    const folders = rig('win32', { realpath: () => new Promise((resolve) => { settle = resolve }) })
    const nas = '\\\\nas\\s\\p'
    expect(folders.answered(nas)).toBe(false)
    await folders.ask(nas)
    await folders.resolve(nas, 'dir')
    expect(folders.answered(nas)).toBe(false)
    settle('\\\\nas\\s\\real')
    await flush()
    expect(folders.answered(nas)).toBe(true)
    await folders.ask(nas)
    await folders.advance(FOLDER_BOUND_MS)
    expect(folders.answered(nas)).toBe(false)
    expect(folders.calls).toEqual([nas, nas])

    const mac = rig('darwin')
    expect(mac.answered('/work')).toBe(true)
    expect(mac.calls).toEqual([])
  })

  it('Windows: the real paths of a share that stops answering once its folders answered hold one pool thread, and C: still answers', async () => {
    // libuv's four pool threads: each stat and real path holds one until it settles, and waits for one when none is free.
    let threads = 4
    const queued: (() => void)[] = []
    const pooled = <T>(work: () => Promise<T>): Promise<T> => {
      const begun = threads > 0 ? (threads--, Promise.resolve()) : new Promise<void>((start) => { queued.push(start) })
      return begun.then(work).finally(() => { const next = queued.shift(); if (next) next(); else threads++ })
    }
    // Its computer stops answering right after its folders answered: a real path taken there never settles.
    const share = '\\\\nas\\s'
    let open = 0, most = 0
    const fs = <T>(path: string, work: () => Promise<T>): Promise<T> => {
      if (folderRoot(path) !== share) return pooled(work)
      most = Math.max(most, ++open)
      return pooled(work).finally(() => { open-- })
    }
    const folders = rig('win32', {
      known: ['c:'],
      stat: (path) => fs(path, async () => ({ isDirectory: () => true })),
      realpath: (path) => fs(path, () => folderRoot(path) === share ? new Promise<string>(() => {}) : Promise.resolve(path)),
    })
    const checks: { readonly answer: FolderAnswer | undefined }[] = []
    for (const name of ['a', 'b', 'c', 'd']) checks.push(await folders.ask(`${share}\\${name}`))
    await folders.advance(FOLDER_BOUND_MS)
    expect(most).toBe(1)
    const local = await folders.ask('C:\\work')
    expect(local.answer).toBe('folder')
    // One call a root: the checks behind the first folder's real path wait for it, and its missed bound quiets the share.
    expect(checks.map((check) => check.answer)).toEqual(['folder', 'not-answering', 'not-answering', 'not-answering'])
  })

  it('Windows: a real path answers no check, and one that misses its bound quiets its root as a stat does', async () => {
    const settles = new Map<string, (real: string) => void>()
    const folders = rig('win32', { realpath: (path) => new Promise((resolve) => { settles.set(path, resolve) }) })
    const a = await folders.ask('\\\\nas\\s\\a')
    const b = await folders.ask('\\\\nas\\s\\b')
    await folders.resolve('\\\\nas\\s\\a', 'dir')
    expect(a.answer).toBe('folder')
    // b waits behind a's real path, then makes its own stat: a's folder is not b's answer.
    expect(folders.calls).toEqual(['\\\\nas\\s\\a'])
    settles.get('\\\\nas\\s\\a')!('\\\\nas\\s\\real')
    await flush()
    expect(b.answer).toBeUndefined()
    await folders.resolve('\\\\nas\\s\\b', 'file')
    expect(b.answer).toBe('missing')
    // A real path that never settles: the root is not answering, logged once, and asked no more for a while.
    const c = await folders.ask('\\\\nas\\s\\c')
    await folders.resolve('\\\\nas\\s\\c', 'dir')
    expect(c.answer).toBe('folder')
    const d = await folders.ask('\\\\nas\\s\\d')
    const e = await folders.ask('\\\\nas\\s\\e')
    await folders.advance(FOLDER_BOUND_MS)
    expect([d.answer, e.answer]).toEqual(['not-answering', 'not-answering'])
    expect(folders.lines).toEqual([DOES_NOT_ANSWER])
    expect((await folders.ask('\\\\nas\\s\\f')).answer).toBe('not-answering')
    expect(folders.calls).toEqual(['\\\\nas\\s\\a', '\\\\nas\\s\\b', '\\\\nas\\s\\c'])
    expect(folders.canonical('\\\\nas\\s\\a')).toBe('\\\\nas\\s\\real')
    expect(folders.canonical('\\\\nas\\s\\c')).toBeUndefined()
  })

  it('Windows: a folder that answers only past its bound keeps no real path, and none is taken', async () => {
    const folders = rig()
    const slow = await folders.ask('C:\\work')
    await folders.advance(2_000)
    await folders.resolve('C:\\work', 'dir')
    expect(slow.answer).toBe('not-answering')
    expect(folders.realpaths).toEqual([])
    expect(folders.canonical('C:\\work')).toBeUndefined()
  })

  it('Windows: past a burst of pending calls the memory returns to its bound', async () => {
    const folders = rig('win32', { known: ['c:'] })
    // More folders on c: than the memory keeps, asked at once: a root with a call pending never leaves. Each then
    // passes its bound and is remembered as not answering.
    const burst = Array.from({ length: ROOTS_KEPT + 2 }, (_, n) => `C:\\f${n}`)
    for (const path of burst) await folders.ask(path)
    await folders.advance(2_000)
    for (const path of burst) await folders.reject(path, 'UNKNOWN')
    // One root more: the oldest leave until the memory is back to its bound, three of them here.
    await folders.ask('\\\\nas\\s\\p')
    await folders.resolve('\\\\nas\\s\\p', 'dir')
    const calls = folders.calls.length
    await folders.ask(burst[2])
    expect(folders.calls).toHaveLength(calls + 1)
    expect((await folders.ask(burst[3])).answer).toBe('not-answering')
    expect(folders.calls).toHaveLength(calls + 1)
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
    const local = 'C:\\x', busy = DEAD[0], quiet = '\\\\h\\s\\p'
    // The three oldest: a folder on c: (known() names its drive, so its memory is its own) remembered as not answering;
    // a root whose call never ends; a root remembered as not answering.
    await roots.ask(local)
    await roots.ask(busy)
    await roots.ask(quiet)
    await roots.reject(quiet, 'UNKNOWN')
    await roots.advance(2_000)
    await roots.reject(local, 'UNKNOWN')
    for (let n = 3; n < ROOTS_KEPT; n++) {
      await roots.ask(`\\\\h${n}\\s\\p`)
      await roots.resolve(`\\\\h${n}\\s\\p`, 'dir')
    }
    for (const path of [local, quiet]) expect((await roots.ask(path)).answer, path).toBe('not-answering')
    const calls = roots.calls.length
    // Two more: the two oldest idle roots not remembered as not answering leave (each folder on c: is a root of its
    // own, so a core with a few hundred of them turns these over); forgotten, a computer that does not answer would be
    // asked again at every held pass. The one with a pending call stays.
    for (const path of ['\\\\new1\\s\\p', '\\\\new2\\s\\p']) {
      await roots.ask(path)
      await roots.resolve(path, 'dir')
    }
    for (const path of [local, quiet]) expect((await roots.ask(path)).answer, path).toBe('not-answering')
    expect(roots.calls).toHaveLength(calls + 2)
    await roots.ask(`${busy}\\q`)
    expect(roots.calls).toHaveLength(calls + 2)
    // Every idle root remembered as not answering: the oldest of them leaves, so the memory stays bounded.
    for (let n = 0; n < ROOTS_KEPT; n++) {
      await roots.ask(`\\\\d${n}\\s\\p`)
      await roots.reject(`\\\\d${n}\\s\\p`, 'UNKNOWN')
    }
    await roots.ask(local)
    expect(roots.calls).toHaveLength(calls + 2 + ROOTS_KEPT + 1)
  })

  it('Windows: a canonical path is taken once, and the one answered least recently leaves first', async () => {
    const folders = rig('win32', { known: ['c:'] })
    for (let n = 0; n < CANONICAL_KEPT; n++) {
      await folders.ask(`C:\\f${n}`)
      await folders.resolve(`C:\\f${n}`, 'dir')
    }
    await folders.ask('C:\\f0')
    await folders.resolve('C:\\f0', 'dir')
    expect(folders.realpaths.filter((path) => path === 'C:\\f0')).toEqual(['C:\\f0'])
    await folders.ask(`C:\\f${CANONICAL_KEPT}`)
    await folders.resolve(`C:\\f${CANONICAL_KEPT}`, 'dir')
    expect(folders.canonical('C:\\f0')).toBe('real C:\\f0')
    expect(folders.canonical('C:\\f1')).toBeUndefined()
  })
})
