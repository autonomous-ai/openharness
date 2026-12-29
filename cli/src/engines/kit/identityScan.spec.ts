import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listingHeld, listingHeldSync, mtimeMsUp, outsideRacyWindow, RACY_WINDOW_MS } from './identityScan.js'

vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, opendirSync: vi.fn(actual.opendirSync) }
})
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, opendir: vi.fn(actual.opendir) }
})

const actual = await vi.importActual<typeof fs>('node:fs')
const actualPromises = await vi.importActual<typeof fsp>('node:fs/promises')
let root: string
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'identity-scan-')))
  for (const name of ['a', 'b', 'c']) fs.writeFileSync(join(root, name), '')
})
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }) })

/** A folder that never stops filling: each read gives one more name, counted in `reads`. */
type Endless = { reads: number; closed?: ReturnType<typeof vi.spyOn> }
const denied = () => Object.assign(new Error('fixture: permission denied'), { code: 'EACCES' })

describe.each([
  {
    name: 'listingHeld, a folder changed just now',
    // A folder time equal to the stamp's is inside the racy window, so the folder is listed again.
    same: (path: string, names: readonly string[]) => listingHeld(path, names, Date.now(), Date.now()),
    endless(state: Endless): void {
      vi.mocked(fsp.opendir).mockImplementationOnce(async (...args) => {
        const handle = await actualPromises.opendir(...args)
        state.closed = vi.spyOn(handle, 'close')
        // A Dir's own iterator reads through private fields, so the endless folder replaces the iterator itself.
        Object.assign(handle, {
          async *[Symbol.asyncIterator]() {
            try { for (;;) yield { name: String(state.reads++) } as fs.Dirent }
            finally { await handle.close() }
          },
        })
        return handle
      })
    },
    deny(): void { vi.mocked(fsp.opendir).mockRejectedValueOnce(denied()) },
    fail(step: 'read' | 'close'): void {
      vi.mocked(fsp.opendir).mockImplementationOnce(async (...args) => {
        const handle = await actualPromises.opendir(...args)
        Object.assign(handle, {
          async *[Symbol.asyncIterator]() {
            try { if (step === 'read') throw denied(); yield* [] }
            finally { await handle.close(); if (step === 'close') throw new Error('fixture: close failed') }
          },
        })
        return handle
      })
    },
  },
  {
    name: 'listingHeldSync, a folder changed just now',
    same: async (path: string, names: readonly string[]) => listingHeldSync(path, names, Date.now(), Date.now()),
    endless(state: Endless): void {
      vi.mocked(fs.opendirSync).mockImplementationOnce((...args) => {
        const dir = actual.opendirSync(...args)
        vi.spyOn(dir, 'readSync').mockImplementation(() => ({ name: String(state.reads++) }) as fs.Dirent)
        state.closed = vi.spyOn(dir, 'closeSync')
        return dir
      })
    },
    deny(): void { vi.mocked(fs.opendirSync).mockImplementationOnce(() => { throw denied() }) },
    fail(step: 'read' | 'close'): void {
      vi.mocked(fs.opendirSync).mockImplementationOnce((...args) => {
        const dir = actual.opendirSync(...args)
        const close = dir.closeSync.bind(dir)
        if (step === 'read') vi.spyOn(dir, 'readSync').mockImplementation(() => { throw denied() })
        else vi.spyOn(dir, 'closeSync').mockImplementation(() => { close(); throw new Error('fixture: close failed') })
        return dir
      })
    },
  },
])('$name', ({ same, endless, deny, fail }) => {
  it('is true for the same names in another order', async () => {
    expect(await same(root, ['c', 'a', 'b'])).toBe(true)
  })

  it('is false for one more, one fewer or a renamed entry', async () => {
    expect(await same(root, ['a', 'b'])).toBe(false)
    expect(await same(root, ['a', 'b', 'c', 'd'])).toBe(false)
    expect(await same(root, ['a', 'b', 'x'])).toBe(false)
  })

  it('reads at most one entry past the listing it checks, and closes the folder', async () => {
    const state: Endless = { reads: 0 }
    endless(state)
    expect(await same(root, ['0', '1', '2'])).toBe(false)
    expect(state.reads).toBe(4)
    expect(state.closed).toHaveBeenCalledTimes(1)
  })

  it('takes a missing folder as empty and an unreadable one as changed', async () => {
    const missing = join(root, 'missing')
    expect(await same(missing, [])).toBe(true)
    expect(await same(missing, ['a'])).toBe(false)
    deny()
    expect(await same(root, ['a', 'b', 'c'])).toBe(false)
    fail('read')
    expect(await same(root, ['a', 'b', 'c'])).toBe(false)
    fail('close')
    expect(await same(root, ['a', 'b', 'c'])).toBe(false)
  })
})

it('keeps only a folder time at least RACY_WINDOW_MS before its listing, never one ahead of the clock', () => {
  expect(RACY_WINDOW_MS).toBe(2000)
  expect(outsideRacyWindow(1000, 3000)).toBe(true)
  expect(outsideRacyWindow(1001, 3000)).toBe(false)
  expect(outsideRacyWindow(5000, 3000)).toBe(false)
})

it('rounds a bigint mtime up to the millisecond, so a folder never leaves the racy window early (#5007)', () => {
  expect(mtimeMsUp({ mtimeNs: 1_000_000_000n })).toBe(1000)
  expect(mtimeMsUp({ mtimeNs: 1_000_000_001n })).toBe(1001)
  expect(mtimeMsUp({ mtimeNs: 999_999n })).toBe(1)
  expect(mtimeMsUp({ mtimeNs: 0n })).toBe(0)
  expect(mtimeMsUp({ mtimeNs: -1n })).toBe(0)
  expect(mtimeMsUp({ mtimeNs: -1_000_001n })).toBe(-1)
  // 1999.5 ms before the stamp is inside the window; the truncated millisecond would be outside it.
  expect(outsideRacyWindow(mtimeMsUp({ mtimeNs: 1_000_500_000n }), 3000)).toBe(false)
})

describe.each([
  {
    name: 'listingHeld',
    held: listingHeld,
    opened: () => vi.mocked(fsp.opendir).mock.calls.filter(([path]) => path === root).length,
  },
  {
    name: 'listingHeldSync',
    held: async (...args: Parameters<typeof listingHeldSync>) => listingHeldSync(...args),
    opened: () => vi.mocked(fs.opendirSync).mock.calls.filter(([path]) => path === root).length,
  },
])('$name', ({ held, opened }) => {
  it('holds a listing without opening a folder whose time is outside the racy window', async () => {
    const now = Date.now()
    // Wrong names, so a true answer means no listing was read.
    expect(await held(root, ['x'], now - RACY_WINDOW_MS, now)).toBe(true)
    expect(opened()).toBe(0)
  })

  it('lists again a folder whose time is inside the window, ahead of the clock or unknown', async () => {
    const now = Date.now()
    for (const mtime of [now - RACY_WINDOW_MS + 1, now + 60_000, null]) {
      expect(await held(root, ['x'], mtime, now)).toBe(false)
      expect(await held(root, ['a', 'b', 'c'], mtime, now)).toBe(true)
    }
    expect(opened()).toBe(6)
  })
})
