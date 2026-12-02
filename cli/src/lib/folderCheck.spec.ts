import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFolderCheck, folderRoot, type FolderAnswer, type FolderCheckDeps } from './folderCheck.js'

const NETWORK_CODES = ['UNKNOWN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'ECONNRESET']
const DOES_NOT_ANSWER = '[folders] a folder root does not answer'
const ANSWERS_AGAIN = '[folders] a folder root answers again'

/** Lets every promise the last step settled run its reactions: nothing here waits on real time. */
const flush = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })

/**
 * The check with a manual clock and a stat each test settles: `resolve`, `reject` or leave pending the oldest call
 * on a path. `ask` starts a check and gives what it answered so far, so a test sees it still pending.
 */
function rig(platform: NodeJS.Platform = 'win32', realStat?: FolderCheckDeps['stat']) {
  let time = 0
  const timers: { at: number; fire(): void }[] = []
  const calls: string[] = []
  const pending: { path: string; resolve(found: { isDirectory(): boolean }): void; reject(error: unknown): void }[] = []
  const lines: string[] = []
  const folders = createFolderCheck({
    platform,
    stat: realStat ?? ((path) => new Promise((resolve, reject) => { calls.push(path); pending.push({ path, resolve, reject }) })),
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
    check: (path: string) => folders.check(path),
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
        const { check } = rig(platform, (path) => stat(path))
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
})
