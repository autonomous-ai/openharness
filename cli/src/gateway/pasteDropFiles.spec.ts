import {
  chmodSync, constants, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync,
  rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PasteDrops, type DropReservation } from './pasteDropFiles.js'

const HOUR = 60 * 60 * 1000
const LIMIT = 500 * 1024 * 1024
const ONE = new Uint8Array([1])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
const GIF = new TextEncoder().encode('GIF89a')
const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca421'
const PICTURE = 'picture-' + ID + '.png'
/** Every printable ASCII sign but the dot, dash and underscore a name keeps. */
const SIGNS = [...Array(0x7f - 0x21).keys()].map(i => String.fromCharCode(0x21 + i)).filter(c => !/[\w.-]/.test(c))
/** A kept file's path in a message's words, quoted as a picture's path is. */
const q = (path: string) => `'${path}'`

// Drive the real disk up to the point where a write fails or the folder changes under a sweep.
const during = vi.hoisted(() => ({
  write: undefined as (() => void) | undefined,
  list: undefined as (() => void) | undefined,
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args)
      if (during.write && typeof args[1] === 'number' && args[1] & constants.O_WRONLY) {
        const write = handle.writeFile.bind(handle)
        handle.writeFile = async () => {
          await write(ONE)
          during.write?.()
        }
      }
      return handle
    },
    async readdir(path: string) {
      const names = await fs.readdir(path)
      during.list?.()
      return names
    },
  }
})

let data: string
let folder: string
let drops: PasteDrops

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'paste-drops-'))
  folder = join(data, 'kept-files')
  drops = new PasteDrops(data)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})

afterEach(async () => {
  during.list = during.write = undefined
  drops.close()
  await drops.sweep()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(data, { recursive: true, force: true })
  // Two thousand files go slowly on a busy machine too.
}, 60_000)

function age(path: string, hours: number) {
  const date = new Date(Date.now() - hours * HOUR)
  utimesSync(path, date, date)
}

function put(name: string, hours: number, size = 1) {
  const path = join(folder, name)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, ONE, { mode: 0o600 })
  truncateSync(path, size) // Sparse, even for a full folder.
  age(path, hours)
  return path
}

async function reserve(size = 1) {
  const reservation = await drops.reserve(size)
  if (!reservation || reservation === 'unusable') throw new Error('expected room')
  return reservation
}

type Kind = Parameters<DropReservation['write']>[0]

async function keep(kind: Kind, bytes: Uint8Array, name?: string) {
  return (await reserve(bytes.byteLength)).write(kind, bytes, name)
}

async function write(kind: Kind, name?: string) {
  return keep(kind, kind === 'picture' ? PNG : ONE, name)
}

function names() {
  return existsSync(folder) ? readdirSync(folder) : []
}

function take(text: string) {
  const message = drops.takeKept(text)
  if (!message || message === 'gone') throw new Error('expected a kept message')
  return message
}

describe('paths in a message', () => {
  it('separates only the trailing pictures, in order', async () => {
    const first = await write('picture')
    const file = await write('file', 'report.pdf')
    const last = await write('picture')
    expect(basename(first)).toMatch(/^picture-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/)
    expect(basename(file)).toMatch(/^file-[0-9a-f]{8}-report\.pdf$/)
    const message = take('Fix it\n\n' + first + '\n' + file + '\n' + last)
    expect(message.words).toBe('Fix it\n\n' + q(file))
    expect(message.pictures).toEqual([first, last])
    message.ended()
    expect([first, file, last].map(existsSync)).toEqual([true, true, true])
    expect(take(first).words).toBe('')
    expect(take(first + '\nwords\n' + last).words).toBe(first + '\nwords')
  })

  it.each([
    ['../..\\x\0\n\u2028.pdf', '.._.._x___.pdf'],
    ['   ', 'file'],
    ['😀'.repeat(60) + '.jpeg', '_'.repeat(60) + '.jpeg'],
    ['報'.repeat(80) + '.pdf', '報'.repeat(65) + '.pdf'],
    ['Báo cáo Ba\u0301o (1).pdf', 'Báo cáo Ba\u0301o _1_.pdf'],
    ...SIGNS.map(sign => [`a${sign}b.pdf`, 'a_b.pdf']),
    ['x\u202Ey\uFE0F\u200B\u{E0041}.pdf', 'x_y___.pdf'],
    ['_'.repeat(190) + '😀'.repeat(30) + '.pdf', '_'.repeat(196) + '.pdf'],
  ])('keeps letters, digits, spaces, dots, dashes and underscores of a name, the usable end in one segment (%#)', async (name, expected) => {
    const path = await write('file', name)
    expect(dirname(path)).toBe(folder)
    expect(basename(path).slice('file-11111111-'.length)).toEqual(expected)
    expect(take(path).words).toEqual(q(path))
    expect(readFileSync(path)).toEqual(Buffer.from(ONE))
  })

  it('leaves malformed paths, nested names and non-final paths as text', () => {
    const pic = put(PICTURE, 0)
    const file = put('file-12345678-report.pdf', 0)
    for (const text of [
      '', 'just words', pic + '\nmore', pic + '\n', pic + ' ', file + '\r', ' ' + pic,
      'file://' + pic, basename(pic), join(data, 'PASTE-DROPS', PICTURE),
      folder + '/./' + PICTURE, folder + '/../kept-files/' + PICTURE, folder + '//' + PICTURE,
      file + '/../' + PICTURE, join(folder, 'file-12345678- report.pdf'), join(folder, 'file-12345678-' + 'x'.repeat(201)),
    ]) expect(drops.takeKept(text)).toBeNull()
  })

  it('rejects a whole message for one missing, renamed, linked or non-file path', () => {
    const pic = put(PICTURE, 0)
    const file = put('file-12345678-report.pdf', 0)
    const hard = join(folder, 'file-12345678-hard.pdf')
    const soft = join(folder, 'file-12345678-soft.pdf')
    linkSync(file, hard)
    symlinkSync(pic, soft)
    mkdirSync(join(folder, 'file-12345678-directory'))
    for (const bad of [file, hard, soft, join(folder, 'file-12345678-directory'),
      join(folder, 'file-12345678-missing'), join(folder, 'file-12345678-Report.pdf')]) {
      expect(drops.takeKept(pic + '\n' + bad)).toBe('gone')
      expect(drops.takeKept(bad + '\n' + pic)).toBe('gone')
    }
  })

  it('accepts ten paths and rejects eleven without holding any', async () => {
    const paths = Array.from({ length: 11 }, (_, i) => put('file-12345678-' + i, 23))
    expect(drops.takeKept(paths.join('\n'))).toBe('gone')
    const message = take(paths.slice(1).join('\n'))
    expect(message.words).toBe(paths.slice(1).map(q).join('\n'))
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    await drops.sweep()
    expect(paths.filter(existsSync)).toEqual(paths.slice(1))
    message.ended()
  })
})

describe('picture kinds', () => {
  it('names a picture by its first bytes, never by its sent name', async () => {
    const png = await keep('picture', PNG, 'x.jpg')
    const jpeg = await keep('picture', JPEG, 'x.png')
    expect(basename(png)).toMatch(/\.png$/)
    expect(basename(jpeg)).toMatch(/^picture-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jpg$/)
    expect(readFileSync(jpeg)).toEqual(Buffer.from(JPEG))
  })

  it('keeps files as sent', async () => {
    expect(basename(await keep('file', GIF, 'x.png'))).toMatch(/^file-[0-9a-f]{8}-x\.png$/)
  })

  it.each([
    ['picture', 'GIF', GIF], ['picture', 'empty', new Uint8Array()],
  ] as const)('refuses kind %s with %s bytes, leaving no file and its room free', async (kind, _, bytes) => {
    const slot = await reserve(LIMIT)
    await expect(slot.write(kind, bytes, 'x.png')).rejects.toMatchObject({ name: 'KeepKindError' })
    expect(names()).toEqual([])
    expect(await drops.reserve(LIMIT)).not.toBeNull()
  })

  it('reads a jpg picture and leaves other endings as text', () => {
    const jpg = put('picture-' + ID + '.jpg', 0)
    expect(take(jpg)).toMatchObject({ words: '', pictures: [jpg] })
    for (const ending of ['.jpeg', '.gif', '.PNG', '.jpg.png.gif']) {
      expect(drops.takeKept(put('picture-' + ID + ending, 0))).toBeNull()
    }
  })
})

describe('retention', () => {
  it('sweeps at startup and when idle, leaving no timer on an empty folder', async () => {
    await drops.sweep()
    expect(existsSync(folder)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    const old = put('file-11111111-old.pdf', 25)
    const young = put('file-22222222-young.pdf', 23)
    const other = put('notes.txt', 25)
    await drops.sweep()
    expect([old, young, other].map(existsSync)).toEqual([false, true, true])
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(HOUR)
    await vi.waitFor(() => expect(existsSync(young)).toBe(false))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never counts, sweeps or makes room from a name it never gives', async () => {
    const bare = put('12345678-old.pdf', 25)
    const guest = put('guest-12345678-old.pdf', 25, LIMIT)
    await drops.sweep()
    expect([bare, guest].map(existsSync)).toEqual([true, true])
    const all = await drops.reserve(LIMIT) as DropReservation | null
    expect(all).not.toBeNull()
    all!.release()
    expect([bare, guest].map(existsSync)).toEqual([true, true])
  })

  it('starts a timer for a new write and cancels it on close', async () => {
    const path = await write('picture')
    expect(vi.getTimerCount()).toBe(1)
    drops.close()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(25 * HOUR)
    expect(existsSync(path)).toBe(true)
  })

  it('keeps a sent picture for its day even when nobody pastes again', async () => {
    const path = await write('picture')
    age(path, 0)
    take(path).ended()
    await drops.sweep()
    await vi.advanceTimersByTimeAsync(23 * HOUR)
    expect(existsSync(path)).toBe(true)
    await vi.advanceTimersByTimeAsync(HOUR)
    await vi.waitFor(() => expect(existsSync(path)).toBe(false))
  })

  it('holds both kinds past their day until the last duplicate ends', async () => {
    const paths = [put(PICTURE, 23), put('file-12345678-report.pdf', 23)]
    const first = take(paths.join('\n'))
    const copy = take(paths.join('\n'))
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    first.ended()
    first.ended()
    await drops.sweep()
    expect(paths.filter(existsSync)).toEqual(paths)
    expect(vi.getTimerCount()).toBe(0)
    copy.ended()
    await vi.waitFor(() => expect(paths.filter(existsSync)).toEqual([]))
  })

  it('preserves both kinds across a restart and treats them as sent', async () => {
    const picture = await write('picture')
    const file = await write('file', 'report.pdf')
    age(picture, 2)
    age(file, 3)
    drops.close()
    drops = new PasteDrops(data)
    await drops.sweep()
    expect(await drops.reserve(LIMIT)).toBeNull()
    expect(take(picture + '\n' + file)).toMatchObject({ words: q(file), pictures: [picture] })
  })
})

describe('room for an upload', () => {
  it('counts concurrent reservations, releasing each only once', async () => {
    const requests = await Promise.all([drops.reserve(LIMIT), drops.reserve(1), drops.reserve(1)]) as Array<DropReservation | null>
    expect(requests.map(Boolean)).toEqual([true, false, false])
    requests[0]!.release()
    requests[0]!.release()
    const last = await reserve(LIMIT)
    expect(await drops.reserve(1)).toBeNull()
    last.release()
  })

  it('refuses invalid sizes and prevents an oversized or repeated write', async () => {
    for (const size of [-1, NaN, Infinity, 0.5, LIMIT + 1]) expect(await drops.reserve(size)).toBeNull()
    const small = await reserve()
    await expect(small.write('file', new Uint8Array(2))).rejects.toThrow()
    const next = await reserve(PNG.byteLength)
    const path = await next.write('picture', PNG)
    await expect(next.write('picture', PNG)).rejects.toThrow()
    expect(await drops.reserve(LIMIT)).toBeNull()
    expect(readdirSync(folder)).toEqual([basename(path)])
  })

  it('takes the oldest unsent kept files first, only as needed', async () => {
    const first = await write('picture')
    const second = await write('file', 'next.pdf')
    const fresh = await write('picture')
    age(first, 3)
    age(second, 2)
    // Within its first hour by more than a stat's rounding: a { bigint: true } mtime is floored to the millisecond.
    age(fresh, 0.5)
    const mine = put('file-12345678-ordinary.pdf', 22, LIMIT - 10)
    const paths = [first, second, fresh, mine]
    for (let n = 1; n <= 2; n++) {
      const slot = await reserve(n)
      expect(paths.filter(existsSync)).toEqual(paths.slice(n))
      slot.release()
    }
    expect(await drops.reserve(3)).toBeNull()
    expect(paths.filter(existsSync)).toEqual(paths.slice(2))
  })

  it('protects a claimed path even after the message ends and a file still in its first hour', async () => {
    const sent = await write('picture')
    const fresh = await write('file', 'next.pdf')
    age(sent, 2)
    age(fresh, 0.5)
    const message = take(sent)
    expect(await drops.reserve(LIMIT - 1)).toBeNull()
    message.ended()
    expect(await drops.reserve(LIMIT - 1)).toBeNull()
    expect([sent, fresh].filter(existsSync)).toEqual([sent, fresh])
  })

  it('does not delete eligible files for a request that still could not fit', async () => {
    const kept = await write('picture')
    age(kept, 2)
    const owner = put('file-12345678-report.pdf', 23, LIMIT - 2)
    expect(await drops.reserve(3)).toBeNull()
    expect([kept, owner].map(existsSync)).toEqual([true, true])
  })

  /** Two thousand files take seconds to make on a busy machine (9 to 12 s at a load of 28). */
  const MANY_MS = 90_000
  /** [count] of the owner's files, fresh: one write each. */
  function many(count: number) {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    for (let i = 0; i < count; i++) writeFileSync(join(folder, `file-12345678-${i}`), ONE, { mode: 0o600 })
  }

  it('holds 2,000 kept files at most, counting the reservations under way', async () => {
    many(1999)
    const slot = await reserve(1)
    expect(await drops.reserve(1)).toBeNull()
    slot.release()
    put('file-12345678-last', 0)
    expect(await drops.reserve(1)).toBeNull()
    expect(names()).toHaveLength(2000)
  }, MANY_MS)

  it('makes room for one more file from the oldest unsent kept file, only as needed', async () => {
    const unsent = await write('picture')
    age(unsent, 2)
    many(1999)
    const slot = await reserve(1)
    expect(existsSync(unsent)).toBe(false)
    expect(names()).toHaveLength(1999)
    slot.release()
  }, MANY_MS)

  it('rechecks a claim made while the folder is being listed', async () => {
    const path = await write('picture')
    age(path, 3)
    during.list = () => take(path).ended()
    expect(await drops.reserve(LIMIT)).toBeNull()
    expect(existsSync(path)).toBe(true)
  })
})

describe('containment', () => {
  it.runIf(process.platform !== 'win32')('narrows permissions on old files and the folder, never on links', async () => {
    const before = put('file-11111111-old.pdf', 1)
    const mine = put('../mine.pdf', 1)
    const hard = join(folder, 'file-11111111-hard.pdf')
    chmodSync(folder, 0o755)
    chmodSync(before, 0o644)
    chmodSync(mine, 0o644)
    linkSync(mine, hard)
    symlinkSync(mine, join(folder, 'file-22222222-link.pdf'))
    await drops.sweep()
    const path = await write('file', 'new.pdf')
    expect([folder, before, path, mine].map(p => lstatSync(p).mode & 0o777)).toEqual([0o700, 0o600, 0o600, 0o644])
  })

  it('does not read, clean or write through a replacement folder link', async () => {
    const slot = await reserve(PNG.byteLength)
    const path = put(PICTURE, 25)
    const outside = join(data, 'outside')
    mkdirSync(outside)
    renameSync(folder, join(data, 'old'))
    writeFileSync(join(outside, PICTURE), ONE)
    symlinkSync(outside, folder, 'dir')
    expect(drops.takeKept(path)).toBe('gone')
    await drops.sweep()
    expect(await drops.reserve(1)).toBe('unusable')
    await expect(slot.write('picture', PNG)).rejects.toThrow()
    expect(readdirSync(outside)).toEqual([PICTURE])
  })

  it('does not follow a replacement folder during a sweep', async () => {
    const path = put(PICTURE, 25)
    const outside = join(data, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, PICTURE), ONE)
    age(join(outside, PICTURE), 25)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    during.list = () => {
      renameSync(folder, join(data, 'old'))
      symlinkSync(outside, folder, 'dir')
    }
    await drops.sweep()
    expect(readFileSync(path)).toEqual(Buffer.from(ONE))
    expect(JSON.stringify(warn.mock.calls)).not.toContain(data)
    expect(JSON.stringify(warn.mock.calls)).not.toContain(PICTURE)
  })

  it('refuses a linked data directory even when the drop folder does not exist yet', async () => {
    const outside = join(data, 'outside')
    mkdirSync(outside)
    const linked = join(data, 'linked')
    symlinkSync(outside, linked, 'dir')
    drops.close()
    drops = new PasteDrops(linked)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await drops.reserve(1)).toBe('unusable')
    expect(readdirSync(outside)).toEqual([])
  })

  it('does not claim a file before its write completes', async () => {
    const slot = await reserve(PNG.byteLength)
    let claimed: ReturnType<PasteDrops['takeKept']>
    during.write = () => {
      claimed = drops.takeKept(join(folder, readdirSync(folder)[0]))
      throw new Error('partial')
    }
    await expect(slot.write('picture', PNG)).rejects.toThrow()
    expect(claimed!).toBe('gone')
    expect(readdirSync(folder)).toEqual([])
  })

  it('removes a partial write, frees its room and hides the disk error', async () => {
    const slot = await reserve(2)
    during.write = () => { throw new Error('disk full at ' + folder) }
    const error = await slot.write('file', new Uint8Array(2), 'secret.pdf').catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect(String(error)).not.toContain(folder)
    expect(readdirSync(folder)).toEqual([])
    expect(await drops.reserve(LIMIT)).not.toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('discards a write in progress on close and does not rearm the timer', async () => {
    const slot = await reserve(PNG.byteLength)
    during.write = () => drops.close()
    await expect(slot.write('picture', PNG)).rejects.toThrow()
    expect(readdirSync(folder)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    expect(await drops.reserve(1)).toBeNull()
  })
})

describe('names on Windows', () => {
  it('end in no dot or space, and come back from a message as they were given', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.resetModules()
    const { PasteDrops: WindowsDrops } = await import('./pasteDropFiles.js')
    const store = new WindowsDrops(data)
    try {
      for (const [sent, kept] of [['report .', 'report'], ['report. . ', 'report'], ['a?.', 'a_'], ['notes.txt .', 'notes.txt'], ['. .', 'file']]) {
        const path = await (await store.reserve(1) as DropReservation).write('file', ONE, sent)
        expect(basename(path).replace(/^file-[0-9a-f]{8}-/, '')).toBe(kept)
        expect(store.takeKept(path)).toMatchObject({ words: q(path), pictures: [] })
      }
    } finally {
      store.close()
      Object.defineProperty(process, 'platform', platform)
      vi.resetModules()
    }
  })
})
