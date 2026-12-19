import { randomFillSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notAFile } from '../testing/notAFile.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import { LOOK_MS } from './answered.js'
import { copyFile, linesFrom, sameFor } from './files.js'

type Read = (buffer: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>

/** Each file opened, by the one way there is, what its reads go through, and the one whose close fails. */
const seen = vi.hoisted(() => ({
  opened: [] as { path: string; handle: FileHandle }[],
  through: (read: Read, _path: string): Read => read,
  closeFails: '',
}))
vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))
vi.mock('../engines/kit/transcriptOpen.js', async (real) => {
  const actual = await real<typeof import('../engines/kit/transcriptOpen.js')>()
  return {
    ...actual,
    openTranscript: async (path: string) => {
      const handle = await actual.openTranscript(path)
      seen.opened.push({ path, handle })
      const close = handle.close.bind(handle)
      return Object.assign(handle, {
        read: seen.through((handle.read as Read).bind(handle), path),
        close: async () => {
          await close()
          if (path === seen.closeFails) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        },
      })
    },
  }
})

const MiB = 1024 * 1024
let dir = '', a = '', b = ''
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-compare-')))
  a = join(dir, 'a')
  b = join(dir, 'b')
  Object.assign(seen, { opened: [], through: (read: Read) => read, closeFails: '' })
})
afterEach(async () => {
  await answers()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

/** Bytes that differ from piece to piece, so one left out, read twice or taken from elsewhere shows. */
const random = (bytes: number): Buffer => randomFillSync(Buffer.allocUnsafe(bytes))
const open = (): number[] => seen.opened.map(({ handle }) => handle.fd).filter((fd) => fd !== -1)

async function linesOf(path: string, from: number): Promise<(string | null)[]> {
  const lines: (string | null)[] = []
  for await (const line of linesFrom(path, from)) lines.push(line)
  return lines
}

describe('how far two files are the same', () => {
  // A piece of each is half of the buffer.
  it.each([0, 1, MiB / 2 - 1, MiB / 2, MiB / 2 + 1, MiB, 3 * MiB + 5])('is the first byte that differs, at %i', async (at) => {
    const content = random(3 * MiB + 10)
    writeFileSync(a, content)
    content[at] ^= 1
    writeFileSync(b, content)
    expect(await sameFor(a, b)).toBe(at)
  })

  it.each([0, 1, MiB / 2, MiB, MiB + 1])('is all of the shorter one when the other goes on from it, %i bytes long', async (bytes) => {
    const content = random(2 * MiB)
    writeFileSync(a, content)
    writeFileSync(b, content.subarray(0, bytes))
    expect([await sameFor(a, b), await sameFor(b, a)]).toEqual([bytes, bytes])
  })

  it('is all of both when they are equal, also when the system gives less than was asked for', async () => {
    const content = random(MiB + 10)
    for (const path of [a, b]) writeFileSync(path, content)
    seen.through = (read, path) => (buffer, offset, length, position) => read(buffer, offset, path === a ? Math.ceil(length / 3) : length, position)
    expect(await sameFor(a, b)).toBe(content.length)
  })

  it('is found through the one buffer of 1 MiB, one at a time with the copies, and with other work between two reads', async () => {
    for (const path of [a, b]) writeFileSync(path, Buffer.alloc(4 * MiB))
    const buffers = new Set<ArrayBufferLike>(), turns: number[] = [], order: string[] = []
    let turn = 0
    let other = setImmediate(function again() { turn++; other = setImmediate(again) })
    let [under, most] = [0, 0]
    seen.through = (read, path) => async (buffer, offset, length, position) => {
      buffers.add(buffer.buffer)
      turns.push(turn)
      order.push(path)
      most = Math.max(most, ++under)
      const answer = await read(buffer, offset, length, position)
      under--
      return answer
    }
    const c = join(dir, 'c')
    writeFileSync(c, Buffer.alloc(4 * MiB))
    try {
      expect(await Promise.all([sameFor(a, b), copyFile(b, join(dir, 'd')), sameFor(c, b), linesOf(c, 4 * MiB - 1)]))
        .toEqual([4 * MiB, expect.objectContaining({ bytes: 4 * MiB }), 4 * MiB, [null]])
    } finally { clearImmediate(other) }
    expect([...buffers].map((buffer) => buffer.byteLength)).toEqual([MiB])
    expect(most).toBe(1)
    expect(order.lastIndexOf(a)).toBeLessThan(order.indexOf(c))
    expect(turns.every((at, index) => index === 0 || at > turns[index - 1])).toBe(true)
  })
})

describe('the lines of a file from a place on', () => {
  it('begin with the whole line that holds it, wherever in it that is', async () => {
    writeFileSync(a, 'first\nsecond\n\nlast\n')
    const all = ['first', 'second', '', 'last']
    expect([await linesOf(a, 0), await linesOf(a, 4)]).toEqual([all, all])
    // Its own break is the line's, and the byte after it the next one's.
    expect([await linesOf(a, 5), await linesOf(a, 6), await linesOf(a, 12)]).toEqual([all, all.slice(1), all.slice(1)])
    expect([await linesOf(a, 13), await linesOf(a, 14), await linesOf(a, 18)]).toEqual([all.slice(2), all.slice(3), all.slice(3)])
  })

  it('are none past its end: a last line that is all there leaves nothing, with a break or without', async () => {
    writeFileSync(a, 'first\nlast\n')
    writeFileSync(b, 'first\nlast')
    const c = join(dir, 'c')
    writeFileSync(c, '')
    expect([await linesOf(a, 11), await linesOf(b, 10), await linesOf(b, 99), await linesOf(c, 0)]).toEqual([[], [], [], []])
    expect(await linesOf(b, 9)).toEqual(['last'])
  })

  it('are whole across the edge of a piece, in any language', async () => {
    const before = 'x'.repeat(MiB - 6)
    // The edge is in the middle of a letter of three bytes.
    const lines = [before, 'đường', 'ế'.repeat(MiB / 4), 'last']
    writeFileSync(a, `${lines.join('\n')}\n`)
    expect(await linesOf(a, 0)).toEqual(lines)
    expect(await linesOf(a, MiB + 3)).toEqual(lines.slice(1))
  })

  it('are whole when the system gives less than was asked for', async () => {
    const lines = Array.from({ length: 50 }, (_, i) => `${i} `.repeat(10_000))
    writeFileSync(a, lines.join('\n'))
    seen.through = (read) => (buffer, offset, length, position) => read(buffer, offset, Math.ceil(length / 3), position)
    expect(await linesOf(a, 0)).toEqual(lines)
  })

  describe('over 1 MiB', () => {
    const long = 'x'.repeat(3 * MiB + 7)

    it('are none, once each, and the next ones are whole', async () => {
      writeFileSync(a, `first\n${long}\nnext\n${long}`)
      expect(await linesOf(a, 0)).toEqual(['first', null, 'next', null])
    })

    it('are none from any place in one, also with its start more than 1 MiB back', async () => {
      writeFileSync(a, `first\n${long}\nnext`)
      const start = 'first\n'.length
      for (const at of [start, start + 10, start + MiB - 1, start + MiB, start + 2 * MiB + 1, start + long.length]) {
        expect(await linesOf(a, at), `${at}`).toEqual([null, 'next'])
      }
      expect(await linesOf(a, start + long.length + 1)).toEqual(['next'])
    })

    it('leave nothing when one that is the last is all there', async () => {
      writeFileSync(a, `first\n${long}`)
      expect(await linesOf(a, 'first\n'.length + long.length)).toEqual([])
    })
  })

  it('hold nothing for one who takes their time, or stops: what else is asked goes on', async () => {
    writeFileSync(a, 'one\ntwo\nthree\n')
    writeFileSync(b, 'one\nto\n')
    for await (const line of linesFrom(a, 0)) {
      expect(await sameFor(a, b)).toBe(5)
      if (line === 'two') break
    }
    expect(await sameFor(a, b)).toBe(5)
    expect(open()).toEqual([])
  })
})

it('each file is closed again, also when the other is no file, and that is refused', async () => {
  writeFileSync(a, 'one')
  // No folder of Windows holds a pipe: a folder is no file there either. An open of a pipe nobody writes to never ends.
  if (process.platform === 'win32') mkdirSync(b)
  else notAFile(b)
  await expect(sameFor(a, b)).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
  await expect(linesOf(b, 0)).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
  await expect(sameFor(join(dir, 'missing'), a)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await sameFor(a, a)).toBe(3)
  expect(open()).toEqual([])
})

// A failure nobody waits for would end the whole process: vitest fails a run that has one.
describe('a disk that does not answer', () => {
  /** How [asked] ended once its time was over, from when it [waits]. */
  async function afterItsTime(asked: Promise<unknown>, waits: () => boolean): Promise<unknown> {
    let end: unknown
    asked.then((value) => { end = value }, (error) => { end = error })
    await vi.waitFor(() => expect(waits()).toBe(true))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    await vi.waitFor(() => expect(end).toBeDefined())
    return end
  }
  const late = expect.objectContaining({ code: 'ETIMEDOUT' })

  it('is given up after its time, and the next comparison goes on', async () => {
    const c = join(dir, 'c')
    for (const path of [a, b, c]) writeFileSync(path, 'one\n')
    silentDisk.path = seen.closeFails = b
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const first = sameFor(a, b), next = sameFor(a, c)
    expect(await afterItsTime(first, () => silentDisk.asked.length === 1)).toEqual(late)
    expect(await next).toBe(4)
    answers()
    // The open that answers late is closed again.
    await vi.waitFor(() => expect(seen.opened.map(({ path }) => path)).toContain(b))
    await vi.waitFor(() => expect(open()).toEqual([]))
  })

  it('at a read: the late answer is not in the next comparison', async () => {
    const content = random(MiB / 2)
    const slow = join(dir, 'slow')
    writeFileSync(slow, random(MiB / 2))
    for (const path of [a, b]) writeFileSync(path, content)
    seen.closeFails = slow
    let go = (): void => {}, over = (): void => {}, waits = false
    const until = new Promise<void>((resolve) => { go = resolve }), came = new Promise<void>((resolve) => { over = resolve })
    seen.through = (read, path) => async (buffer, offset, length, position) => {
      if (path === slow) {
        const late = Buffer.alloc(length)
        const answer = await read(late, 0, length, position)
        waits = true
        await until
        late.copy(buffer, offset)
        over()
        return answer
      }
      const answer = await read(buffer, offset, length, position)
      // [a] is in the buffer: the late answer comes before [b] is compared with it.
      if (path === a) { go(); await came }
      return answer
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect(await afterItsTime(sameFor(slow, a), () => waits)).toEqual(late)
    vi.useRealTimers()
    expect(await sameFor(a, b)).toBe(content.length)
    await vi.waitFor(() => expect(open()).toEqual([]))
  })
})
