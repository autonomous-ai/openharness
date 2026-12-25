/**
 * The drop folder and its cleaning, on a real folder: each test has a data folder of its own, made for it and checked to
 * be the one the module took before anything runs, as what is tested deletes files. Only the clock and the timers are
 * faked; `utimes` makes a file old.
 */
import {
  chmodSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync,
  rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HOUR = 60 * 60 * 1000
const MB = 1024 * 1024

/** What happens on the disk while a sweep is at work: right after its [look]th look at a path, and before it lists. */
const meanwhile = vi.hoisted(() => ({
  looked: null as ((path: string, look: number) => void) | null,
  listing: null as (() => Promise<void>) | null,
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  const looks = new Map<string, number>()
  return {
    ...fs,
    lstat: async (path: string) => {
      const info = await fs.lstat(path)
      looks.set(path, (looks.get(path) ?? 0) + 1)
      meanwhile.looked?.(path, looks.get(path)!)
      return info
    },
    readdir: async (path: string) => {
      await meanwhile.listing?.()
      return fs.readdir(path)
    },
  }
})

let data: string
let folder: string
let drops: typeof import('./pasteDropFiles.js')

beforeEach(async () => {
  data = mkdtempSync(join(tmpdir(), 'paste-drops-'))
  folder = join(data, 'paste-drops')
  vi.stubEnv('ADAPTER_DATA_DIR', data)
  vi.resetModules()
  if ((await import('../config/env.js')).env.ADAPTER_DATA_DIR !== data) throw new Error('not this test\'s own data folder')
  drops = await import('./pasteDropFiles.js')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})

afterEach(async () => {
  meanwhile.looked = null
  meanwhile.listing = null
  // One runs at a time, so this waits for the sweep a paste left under way: it would log into the next test.
  await drops.sweepPasteDrops()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(data, { recursive: true, force: true })
})

const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR)

/** A file in the drop folder, or at [name] from it, [hours] old. */
function put(name: string, hours: number, bytes = 5): string {
  const path = join(folder, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '')
  truncateSync(path, bytes) // sparse: no disk is filled
  utimesSync(path, hoursAgo(hours), hoursAgo(hours))
  return path
}

const mode = (path: string) => lstatSync(path).mode & 0o777
const gone = (path: string) => vi.waitFor(() => expect(existsSync(path)).toBe(false))
const timerSet = () => vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))

describe('when a file goes', () => {
  it('at the start a file of 25 hours goes, one of 23 stays', async () => {
    const old = put('11111111-old.pdf', 25), young = put('22222222-young.pdf', 23)
    await drops.sweepPasteDrops()
    expect([existsSync(old), existsSync(young)]).toEqual([false, true])
    await vi.advanceTimersByTimeAsync(HOUR)
    await gone(young)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a file put down goes after its 24 hours with nobody pasting again', async () => {
    const dropped = await drops.writePasteDropFile('report.pdf', new Uint8Array([1, 2]))
    const image = await drops.writePasteImageFile(new Uint8Array([3]))
    await timerSet()
    await vi.advanceTimersByTimeAsync(23 * HOUR)
    expect([existsSync(dropped), existsSync(image)]).toEqual([true, true])
    await vi.advanceTimersByTimeAsync(HOUR)
    await gone(dropped)
    await gone(image)
  })

  it('past 500 MB the oldest go first until it fits', async () => {
    const files = [5, 3, 1, 4, 2].map((hours) => put(`${hours}0000000-${hours}h.bin`, hours, 150 * MB))
    await drops.sweepPasteDrops()
    expect(files.filter(existsSync).map((path) => basename(path).slice(9))).toEqual(['3h.bin', '1h.bin', '2h.bin'])
  })

  it('a held file stays, whatever its age or the size, and goes at the next sweep once let go', async () => {
    const held = put('11111111-held.bin', 25, 600 * MB)
    const letGo = drops.holdDrops([held]), other = drops.holdDrops([held])
    await drops.sweepPasteDrops()
    expect(existsSync(held)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    letGo()
    letGo() // twice is once: the other message still names it
    await drops.sweepPasteDrops()
    expect(existsSync(held)).toBe(true)
    other() // with nobody pasting again
    await gone(held)
  })

  it('a file dated ahead stays, and no timer is longer than a day', async () => {
    const ahead = put('11111111-ahead.pdf', -365 * 24)
    const set = vi.spyOn(globalThis, 'setTimeout')
    await drops.sweepPasteDrops()
    expect(existsSync(ahead)).toBe(true)
    expect(set.mock.calls.map(([, ms]) => ms)).toEqual([24 * HOUR])
  })

  it('an empty or missing folder: no timer is set and nothing is made', async () => {
    await drops.sweepPasteDrops()
    expect(readdirSync(data)).not.toContain('paste-drops')
    expect(vi.getTimerCount()).toBe(0)
    mkdirSync(folder)
    await drops.sweepPasteDrops()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the timer keeps no process alive', async () => {
    put('11111111-a.pdf', 1)
    const set = vi.spyOn(globalThis, 'setTimeout')
    await drops.sweepPasteDrops()
    expect(set.mock.results.map(({ value }) => (value as NodeJS.Timeout).hasRef())).toEqual([false])
  })
})

describe('what is never touched', () => {
  it('a folder or a link in there is not followed: the link itself goes by its own age, a folder stays', async () => {
    const outside = join(data, 'outside')
    mkdirSync(outside)
    const mine = put('../outside/mine.pdf', 48), fresh = put('../outside/fresh.pdf', 0)
    const inside = put('11111111-folder/22222222-inside.pdf', 48)
    utimesSync(dirname(inside), hoursAgo(48), hoursAgo(48))
    const link = (name: string, to: string, hours: number) => {
      symlinkSync(to, join(folder, name))
      lutimesSync(join(folder, name), hoursAgo(hours), hoursAgo(hours))
      return name
    }
    const young = link('33333333-young.pdf', mine, 1)
    link('44444444-old.pdf', fresh, 25)
    link('55555555-old-folder', outside, 25)
    await drops.sweepPasteDrops()
    expect(readdirSync(folder).sort()).toEqual(['11111111-folder', young])
    expect([mine, fresh, inside].map(existsSync)).toEqual([true, true, true])
  })

  it('a file by a name the folder never gave stays', async () => {
    const others = ['notes.txt', '.DS_Store', '1234567-short.pdf', 'x11111111-a.pdf'].map((name) => put(name, 48, 600 * MB))
    await drops.sweepPasteDrops()
    expect(others.map(existsSync)).toEqual([true, true, true, true])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a link in the place of the folder: nothing behind it goes or changes', async () => {
    const mine = put('../elsewhere/20261224-mine.pdf', 48)
    const before = mode(dirname(mine))
    symlinkSync(dirname(mine), folder)
    await drops.sweepPasteDrops()
    expect(existsSync(mine)).toBe(true)
    expect(mode(dirname(mine))).toBe(before)
  })

  // The sweep lists the folder with a look at each file, then looks once more right before it deletes one.
  describe('between the look and the delete', () => {
    let file: string
    const after = (look: number, act: () => void) => {
      meanwhile.looked = (path, at) => { if (path === file && at === look) act() }
    }
    beforeEach(() => { file = put('11111111-report.pdf', 25) })

    it('a message takes hold of the file: it stays', async () => {
      after(2, () => { drops.holdDrops([file]) })
      await drops.sweepPasteDrops()
      expect(existsSync(file)).toBe(true)
    })

    it('the file is written again: it stays for its new day', async () => {
      after(1, () => { writeFileSync(file, 'new') })
      await drops.sweepPasteDrops()
      expect(readFileSync(file, 'utf8')).toBe('new')
    })

    it('a link takes its place: the link goes, never what it leads to', async () => {
      const mine = put('../mine.pdf', 0)
      after(2, () => { rmSync(file); symlinkSync(mine, file) })
      await drops.sweepPasteDrops()
      expect(existsSync(mine)).toBe(true)
      expect(readdirSync(folder)).toEqual([])
    })

    it('a folder takes its place: it stays, the log names a kind and no file, and an hour later it is tried again', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const aside = join(data, 'aside.pdf')
      after(2, () => { renameSync(file, aside); mkdirSync(file); writeFileSync(join(file, 'in-it'), 'x') })
      await drops.sweepPasteDrops()
      expect(readdirSync(file)).toEqual(['in-it'])
      expect(warn.mock.calls).toEqual([[expect.stringMatching(/^\[paste-drops\] 1 not removed · E[A-Z]+$/)]])
      rmSync(join(file, 'in-it'))
      rmdirSync(file)
      renameSync(aside, file)
      await vi.advanceTimersByTimeAsync(HOUR)
      await gone(file)
    })

    it('their own pastes take two back, one looked at and one only listed: nothing is wrong', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const both = [file, put('22222222-image.png', 25)]
      meanwhile.looked = (path) => { if (both.includes(path)) for (const each of both) rmSync(each, { force: true }) }
      await drops.sweepPasteDrops()
      expect(warn).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})

describe('a paste', () => {
  it('does not wait for the cleaning', async () => {
    let list = () => {}
    const listing = new Promise<void>((resolve) => { list = resolve })
    meanwhile.listing = () => listing
    const path = await drops.writePasteDropFile('report.pdf', new Uint8Array([1, 2]))
    expect([...readFileSync(path)]).toEqual([1, 2])
    list()
  })

  it('goes in when the folder cannot be cleaned: the log names no path, and an hour later it is tried again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const old = put('11111111-old.pdf', 25)
    meanwhile.listing = async () => { throw Object.assign(new Error(`EMFILE: too many open files, scandir '${folder}'`), { code: 'EMFILE' }) }
    const path = await drops.writePasteImageFile(new Uint8Array([1]))
    await timerSet()
    expect([existsSync(path), existsSync(old)]).toEqual([true, true])
    expect(warn.mock.calls).toEqual([['[paste-drops] not cleaned · EMFILE']])
    meanwhile.listing = null
    await vi.advanceTimersByTimeAsync(HOUR)
    await gone(old)
    expect(existsSync(path)).toBe(true)
  })

  it('a name with a line break or a control character loses it', async () => {
    const named = async (name: string) => basename(await drops.writePasteDropFile(name, new Uint8Array([1])))
    expect(await named('a\nb\u0007.pdf')).toMatch(/^[0-9a-f]{8}-a_b_\.pdf$/)
    expect(await named('a\u2028b\u009b.pdf')).toMatch(/^[0-9a-f]{8}-a_b_\.pdf$/)
    expect(await named(' report.pdf\n')).toMatch(/^[0-9a-f]{8}-report\.pdf$/)
    expect(await named('../..\\x\0.pdf')).toMatch(/^[0-9a-f]{8}-\.\._\.\._x_\.pdf$/)
    expect(await named(' ')).toMatch(/^[0-9a-f]{8}-file$/)
    expect(readdirSync(folder)).toHaveLength(5)
  })

})

describe.runIf(process.platform !== 'win32')('who may read them', () => {
  it('the folder is 0700 and a file in it 0600, one made before this too', async () => {
    const made = await drops.writePasteDropFile('new.pdf', new Uint8Array([1]))
    expect([mode(folder), mode(made)]).toEqual([0o700, 0o600])
    const before = put('11111111-before.pdf', 1)
    chmodSync(folder, 0o755)
    chmodSync(before, 0o644)
    await drops.sweepPasteDrops()
    expect([mode(folder), mode(before)]).toEqual([0o700, 0o600])
  })

  it('what a link there leads to keeps its mode, a link that takes a file\'s place right then too', async () => {
    const mine = put('../mine.pdf', 0), swapped = put('11111111-a.pdf', 1)
    symlinkSync(mine, join(folder, '22222222-link.pdf'))
    for (const path of [mine, swapped]) chmodSync(path, 0o644)
    meanwhile.looked = (path) => { if (path === swapped) { rmSync(swapped); symlinkSync(mine, swapped) } }
    await drops.sweepPasteDrops()
    expect(mode(mine)).toBe(0o644)
  })

  it('a file whose mode cannot be changed goes by its day all the same', async () => {
    const file = put('11111111-a.pdf', 25)
    chmodSync(file, 0o044) // not even its owner may open it
    await drops.sweepPasteDrops()
    expect(existsSync(file)).toBe(false)
  })
})
