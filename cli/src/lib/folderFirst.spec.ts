import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fsAsync from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { folderFirst } from './folderFirst.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, stat: vi.fn(real.stat), readlink: vi.fn(real.readlink) }
})

const root = mkdtempSync(join(tmpdir(), 'folder-first-'))
mkdirSync(join(root, 'work'))
writeFileSync(join(root, 'file'), '')
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('the first question to a folder a person chose', () => {
  it('says whether it is one, wherever it is', async () => {
    for (const anywhere of [true, false]) {
      expect(await folderFirst(join(root, 'work'), anywhere)).toBe('folder')
      expect(await folderFirst(join(root, 'file'), anywhere)).toBe('missing')
      expect(await folderFirst(join(root, 'gone'), anywhere)).toBe('missing')
      expect(await folderFirst(homedir(), anywhere)).toBe('folder')
    }
  })

  it.skipIf(process.platform === 'win32')('a volume that does not answer holds one file thread, however often it is asked, and the rest is answered', async () => {
    const { stat: realStat, readlink: realLink } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const calls: string[] = [], ends: (() => void)[] = []
    // As long as the volume is silent, no call on it comes back.
    const hangs = (real: (...args: never[]) => unknown) => ((path: string, ...rest: never[]) => {
      if (!String(path).startsWith('/Volumes/away')) return (real as (...args: unknown[]) => unknown)(path, ...rest)
      calls.push(String(path))
      return new Promise((_, reject) => { ends.push(() => { reject(Object.assign(new Error('gone'), { code: 'ENOENT' })) }) })
    })
    vi.mocked(fsAsync.stat).mockImplementation(hangs(realStat as never) as never)
    vi.mocked(fsAsync.readlink).mockImplementation(hangs(realLink as never) as never)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const asked = ['/Volumes/away/a', '/Volumes/away/b', '/Volumes/away/c/d'].map((path) => folderFirst(path, true))
      let over = false
      void Promise.all(asked).then(() => { over = true })
      for (let i = 0; !over && i < 400; i++) {
        await vi.waitFor(() => { if (!over && vi.getTimerCount() === 0) throw new Error('nothing waits') })
        await vi.advanceTimersByTimeAsync(100)
      }
      expect(await Promise.all(asked)).toEqual(['not-answering', 'not-answering', 'not-answering'])
      expect(calls).toHaveLength(1)
      vi.useRealTimers()
      expect(await folderFirst(join(root, 'work'), true)).toBe('folder')
    } finally {
      vi.useRealTimers()
      for (let i = 0; i < 5; i++) { for (const end of ends.splice(0)) end(); await new Promise((done) => { setImmediate(done) }) }
    }
  })
})
