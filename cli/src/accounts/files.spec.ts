import { createHash, randomFillSync } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { open, rename, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { notAFile } from '../testing/notAFile.js'
import { answers, silentDisk, VOLUME } from '../testing/silentDisk.js'
import { LOOK_MS } from './answered.js'
import { asideOf, copyFile, makeLink, readSettings, removePart, type FileIo } from './files.js'

vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))

const MiB = 1024 * 1024
const posix = process.platform !== 'win32'
let dir = '', from = '', to = '', part = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'accounts-files-'))
  from = join(dir, 'from')
  to = join(dir, 'to')
  part = join(dir, 'to.harness-part')
})
afterEach(async () => {
  await answers()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

/** Bytes that differ from piece to piece, so one left out, read twice or put elsewhere shows. */
const put = (bytes: number, path = from): Buffer => {
  const content = randomFillSync(Buffer.allocUnsafe(bytes))
  writeFileSync(path, content)
  return content
}
const sha256 = (content: Buffer): string => createHash('sha256').update(content).digest('hex')
const failed = (code: string): Error => Object.assign(new Error(code), { code })

type Piece = [buffer: Buffer, offset: number, length: number, position?: number]
type Change = (handle: FileHandle) => void

/** [handle]'s reads or writes go to [by], which is given the real one. */
function through(handle: FileHandle, name: 'read' | 'write', by: (real: (...piece: Piece) => Promise<unknown>, ...piece: Piece) => Promise<unknown>): void {
  const real = (handle[name] as (...piece: Piece) => Promise<unknown>).bind(handle)
  Object.assign(handle, { [name]: (...piece: Piece) => by(real, ...piece) })
}

/** The real files, with each handle kept and [change] made to it as it opens. */
function handles(change: { from?: Change; part?: Change }) {
  const opened: FileHandle[] = []
  const kept = (handle: FileHandle, change?: Change): FileHandle => {
    opened.push(handle)
    change?.(handle)
    return handle
  }
  const io: FileIo = {
    openFrom: async (path) => kept(await openTranscript(path), change.from),
    createPart: async (path) => kept(await open(path, 'wx', 0o600), change.part),
  }
  return { io, opened }
}

/** [then] runs once the first piece was read. */
const afterFirstRead = (then: () => void): Change => (handle) => {
  let reads = 0
  through(handle, 'read', async (read, ...piece) => {
    const answer = await read(...piece)
    if (++reads === 1) then()
    return answer
  })
}

it('a 100 MB file arrives whole, 1 MiB at a time through one buffer, and other work runs between two reads', async () => {
  const content = put(100 * MiB + 12_345)
  const buffers = new Set<ArrayBufferLike>()
  const sizes: number[] = []
  const turns: number[] = []
  let turn = 0
  let other = setImmediate(function again() { turn++; other = setImmediate(again) })
  const { io } = handles({
    from: (handle) => through(handle, 'read', (read, buffer, offset, length, position) => {
      buffers.add(buffer.buffer)
      sizes.push(length)
      turns.push(turn)
      return read(buffer, offset, length, position)
    }),
  })
  try {
    expect(await copyFile(from, to, { io })).toEqual({ bytes: content.length, sha256: sha256(content) })
  } finally { clearImmediate(other) }

  expect(readFileSync(to).equals(content)).toBe(true)
  expect(existsSync(part)).toBe(false)
  expect(Math.max(...sizes)).toBe(MiB)
  expect([...buffers].map((buffer) => buffer.byteLength)).toEqual([MiB])
  expect(turns.length).toBeGreaterThan(100)
  expect(turns.every((at, index) => index === 0 || at > turns[index - 1])).toBe(true)
})

it.each([0, 1, MiB, MiB + 1])('a file of %i bytes arrives whole, over the one that was there', async (bytes) => {
  const content = put(bytes)
  writeFileSync(to, 'the one before, and longer than some')
  expect(await copyFile(from, to)).toEqual({ bytes, sha256: sha256(content) })
  expect(readFileSync(to).equals(content)).toBe(true)
})

it('a piece the system writes in parts is written to its end', async () => {
  const content = put(MiB + 10)
  const { io } = handles({
    part: (handle) => through(handle, 'write', (write, buffer, offset, length) => write(buffer, offset, Math.ceil(length / 2))),
  })
  await copyFile(from, to, { io })
  expect(readFileSync(to).equals(content)).toBe(true)
})

describe('one at a time, whoever asks', () => {
  it('two copies asked at once run one after the other, through the same buffer', async () => {
    const contents = [put(3 * MiB, join(dir, 'a')), put(10, join(dir, 'b'))]
    const order: string[] = []
    const buffers = new Set<ArrayBufferLike>()
    const { io } = handles({
      from: (handle) => through(handle, 'read', (read, buffer, ...piece) => { buffers.add(buffer.buffer); return read(buffer, ...piece) }),
    })
    const copy = (name: string) => copyFile(join(dir, name), join(dir, `${name}2`), {
      io: {
        openFrom: (path) => { order.push(`${name} opens`); return io.openFrom!(path) },
        rename: async (a, b) => { await rename(a, b); order.push(`${name} is there`) },
      },
    })
    await Promise.all([copy('a'), copy('b')])
    expect(order).toEqual(['a opens', 'a is there', 'b opens', 'b is there'])
    expect(buffers.size).toBe(1)
    expect(readFileSync(join(dir, 'a2')).equals(contents[0])).toBe(true)
    expect(readFileSync(join(dir, 'b2')).equals(contents[1])).toBe(true)
  })

  it.each([['large', 3 * MiB], ['small', 10]])('a settings file is read, and a part removed, after the %s copy under way', async (_, size) => {
    const content = put(size)
    const settings = join(dir, 'settings.json')
    writeFileSync(settings, '{}')
    const order: string[] = []
    const asked: Promise<unknown>[] = []
    const { io } = handles({
      // Asked while the part is being written: a removal that did not wait would take it from under the copy.
      part: () => {
        asked.push(removePart(to).then(() => order.push('removed')), readSettings(settings).then(() => order.push('read')))
      },
    })
    await copyFile(from, to, { size, io }).then(() => order.push('copied'))
    await Promise.all(asked)
    expect(order).toEqual(['copied', 'removed', 'read'])
    expect(readFileSync(to).equals(content)).toBe(true)
  })

  it('one that fails leaves the next to go on', async () => {
    const content = put(10)
    const [copied, read, next] = await Promise.allSettled([
      copyFile(join(dir, 'missing'), to), readSettings(join(dir, 'missing')), copyFile(from, to),
    ])
    expect([copied.status, read.status]).toEqual(['rejected', 'rejected'])
    expect(next).toEqual({ status: 'fulfilled', value: { bytes: 10, sha256: sha256(content) } })
  })
})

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

  it('a settings file there is given up after its time, and not asked for again until it has answered; the next is read', async () => {
    const settings = join(dir, 'settings.json'), other = join(dir, 'other.json')
    for (const path of [settings, other]) writeFileSync(path, '{}')
    silentDisk.path = settings
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const first = readSettings(settings), next = readSettings(other)
    expect(await afterItsTime(first, () => silentDisk.asked.length === 1)).toEqual(late)
    expect(await next).toBe('{}')
    await expect(readSettings(settings)).rejects.toEqual(late)
    expect(silentDisk.asked).toHaveLength(1)
    answers()
    await vi.waitFor(async () => expect(await readSettings(settings)).toBe('{}'))
  })

  it.each(['open', 'stat', 'read'])('a copy whose source stops at its %s is given up, and the late answer is not in the next one', async (at) => {
    put(10)
    const content = put(MiB, join(dir, 'next'))
    let go = (): void => {}, over = (): void => {}, waits = false
    const stops = () => { waits = true; return until }
    const until = new Promise<void>((resolve) => { go = resolve }), came = new Promise<void>((resolve) => { over = resolve })
    const slow = handles({ from: (handle) => {
      through(handle, 'read', async (read, ...piece) => {
        if (at === 'read') await stops()
        const answer = await read(...piece)
        over()
        return answer
      })
      const stat = handle.stat.bind(handle)
      if (at === 'stat') handle.stat = (async () => { await stops(); over(); return stat() }) as typeof stat
    } })
    const openFrom = async (path: string) => { if (at === 'open') { await stops(); over() } return slow.io.openFrom!(path) }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect(await afterItsTime(copyFile(from, to, { io: { openFrom } }), () => waits)).toEqual(late)
    expect([existsSync(to), existsSync(part)]).toEqual([false, false])
    vi.useRealTimers()
    const { io } = handles({ from: (handle) => through(handle, 'read', async (read, ...piece) => {
      const answer = await read(...piece)
      go()
      await came
      return answer
    }) })
    await copyFile(join(dir, 'next'), to, { io })
    expect(readFileSync(to).equals(content)).toBe(true)
    // It is closed once it has answered.
    await vi.waitFor(() => expect(slow.opened.map((handle) => handle.fd)).toEqual([-1]))
  })
})

describe('a place that does not answer', () => {
  let go = (): void => {}
  afterEach(() => go())
  const late = expect.objectContaining({ code: 'ETIMEDOUT' })

  // Windows has no mode, and a copy there sets none.
  it.each(['open', 'write', ...(posix ? ['mode'] : []), 'flush', 'close', 'look', 'rename'])('at the %s: the copy is given up, and the next one goes on', async (at) => {
    put(10)
    const content = put(MiB, join(dir, 'next')), opened: FileHandle[] = []
    const until = new Promise<void>((resolve) => { go = resolve })
    let waits = false
    const stops = async (here: string): Promise<void> => { if (here === at) { waits = true; await until } }
    const io: FileIo = {
      createPart: async (path) => {
        await stops('open')
        const handle = await open(path, 'wx', 0o600)
        opened.push(handle)
        through(handle, 'write', async (write, ...piece) => { await stops('write'); return write(...piece) })
        for (const [name, here] of [['chmod', 'mode'], ['sync', 'flush'], ['close', 'close']] as const) {
          const real = (handle[name] as (...args: unknown[]) => Promise<void>).bind(handle)
          Object.assign(handle, { [name]: async (...args: unknown[]) => { await stops(here); return real(...args) } })
        }
        if (at === 'look') Object.assign(silentDisk, { path: path, asks: ['stat'] })
        return handle
      },
      rename: async (a, b) => { await stops('rename'); return rename(a, b) },
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ends = Promise.allSettled([copyFile(from, to, { io }), copyFile(join(dir, 'next'), join(dir, 'next2'))])
    await vi.waitFor(() => expect(waits || silentDisk.asked.length > 0).toBe(true))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await ends).toEqual([{ status: 'rejected', reason: late }, expect.objectContaining({ status: 'fulfilled' })])
    expect(readFileSync(join(dir, 'next2')).equals(content)).toBe(true)
    expect(existsSync(to)).toBe(false)
    // Once it has answered, what was open is closed, and a copy there goes on.
    go()
    await answers()
    await vi.waitFor(() => expect(opened.map((handle) => handle.fd)).toEqual([-1]))
    await vi.waitFor(async () => expect(await copyFile(from, to)).toMatchObject({ bytes: 10 }))
  })

  it.skipIf(!canLinkFiles).each([
    ['as it is looked at', 'lstat', () => to],
    ['as it stands aside', 'rename', () => to],
    ['as it comes back', 'rename', () => asideOf(to)],
  ])('at a link Windows can\'t rename over, %s: the copy is given up, and the next one goes on', async (_, ask, place) => {
    put(10)
    const content = put(MiB, join(dir, 'next'))
    symlinkSync(join(dir, 'theirs'), to)
    Object.assign(silentDisk, { path: place(), asks: [ask] })
    const io: FileIo = { platform: 'win32', rename: async () => { throw failed('EIO') } }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ends = Promise.allSettled([copyFile(from, to, { io }), copyFile(join(dir, 'next'), join(dir, 'next2'))])
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await ends).toEqual([{ status: 'rejected', reason: late }, expect.objectContaining({ status: 'fulfilled' })])
    expect(readFileSync(join(dir, 'next2')).equals(content)).toBe(true)
  })

  it('as a link is made there: it is given up', async () => {
    Object.assign(silentDisk, { path: part, asks: ['symlink'] })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const making = makeLink(dir, to, true).catch((error) => error)
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await making).toEqual(late)
  })

  it('a half file is not waited for either', async () => {
    Object.assign(silentDisk, { path: part, asks: ['unlink'] })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const both = Promise.allSettled([removePart(to), removePart(join(dir, 'other'))])
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await both).toEqual([{ status: 'rejected', reason: late }, { status: 'fulfilled', value: undefined }])
  })

  // Windows lets only some accounts link to a share.
  it.skipIf(!posix)('is asked once for all that goes there, by whatever link', async () => {
    put(10)
    silentDisk.path = VOLUME
    symlinkSync(join(VOLUME, 'a'), join(dir, 'a'))
    symlinkSync(join(VOLUME, 'b'), join(dir, 'b'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const both = Promise.allSettled([copyFile(from, join(dir, 'a', 'to')), makeLink(dir, join(dir, 'b', 'to'), true)])
    await vi.waitFor(() => expect(silentDisk.asked).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await both).toEqual([{ status: 'rejected', reason: late }, { status: 'rejected', reason: late }])
    expect(silentDisk.asked).toHaveLength(1)
  })
})

// A disk gets the same time for a flush as for any question, and a slow one is not one that doesn't answer.
it('a large file is flushed as it is written, after 8 MB at most', async () => {
  const content = put(20 * MiB)
  const flushed: number[] = []
  let written = 0
  const { io } = handles({ part: (handle) => {
    through(handle, 'write', (write, buffer, offset, length) => { written += length; return write(buffer, offset, length) })
    const sync = handle.sync.bind(handle)
    handle.sync = () => { flushed.push(written / MiB); return sync() }
  } })
  await copyFile(from, to, { io })
  expect(flushed).toEqual([8, 16, 20])
  expect(readFileSync(to).equals(content)).toBe(true)
})

describe('a source whose close', () => {
  let go = (): void => {}
  afterEach(() => go())
  it.each<[string, () => Promise<void>]>([
    ['fails', () => Promise.reject(failed('EIO'))],
    ['does not answer', () => new Promise((resolve) => { go = resolve })],
  ])('%s is copied all the same, and the next one after it', async (how, close) => {
    const content = put(10)
    const { io } = handles({ from: (handle) => {
      const real = handle.close.bind(handle)
      handle.close = async () => { await real(); if (!closing) { closing = true; await close() } }
    } })
    let closing = false
    put(10, join(dir, 'other'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const both = Promise.allSettled([copyFile(from, to, { io }), copyFile(join(dir, 'other'), join(dir, 'next'))])
    await vi.waitFor(() => expect(closing).toBe(true))
    // Else the next one is under way by now, and its time would be over.
    if (how === 'does not answer') await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await both).toEqual([{ status: 'fulfilled', value: { bytes: 10, sha256: sha256(content) } }, expect.objectContaining({ status: 'fulfilled' })])
  })
})

describe('small files, four at once', () => {
  const small = (name: string, bytes = 1000) => ({ name, content: put(bytes, join(dir, name)) })
  const arrived = (name: string): Buffer => readFileSync(join(dir, `${name}2`))
  let open = (): void => {}
  // A test that failed as a read waited would hold every copy after it.
  afterEach(() => open())
  /** Ends once [times] have come to it. */
  const meeting = (times: number) => {
    let come = 0
    const all = new Promise<void>((resolve) => { open = resolve })
    return () => { if (++come === times) open(); return all }
  }

  it('each go through their own part of the one buffer: what one read is not written by another', async () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => small(name))
    // Two are written at once (answered.ts), as the other two wait with what they read.
    const met = meeting(2)
    const pieces = new Set<string>()
    let [under, most] = [0, 0]
    const { io } = handles({
      part: (handle) => through(handle, 'write', async (write, buffer, ...piece) => {
        pieces.add(`${buffer.byteOffset} of ${buffer.buffer.byteLength}`)
        await met()
        return write(buffer, ...piece)
      }),
    })
    await Promise.all(files.map(({ name }) => copyFile(join(dir, name), join(dir, `${name}2`), {
      size: 1000,
      io: {
        ...io,
        openFrom: (path) => { most = Math.max(most, ++under); return io.openFrom!(path) },
        rename: async (a, b) => { await rename(a, b); under-- },
      },
    })))
    for (const { name, content } of files) expect(arrived(name).equals(content), name).toBe(true)
    expect(most).toBe(4)
    expect([...pieces].sort()).toEqual([0, 262144, 524288, 786432].map((at) => `${at} of ${MiB}`).sort())
  })

  // Its part of the buffer is given up with it. With room for more than four since, some were copied with another's bytes.
  it('are still four at most, and none beside a larger one, once one came to no answer', async () => {
    const silent = small('silent')
    const never = meeting(2)
    let waits = false
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const given = copyFile(join(dir, silent.name), to, { size: 1000, io: handles({ from: (handle) => through(handle, 'read', async () => {
      waits = true
      await never()
      return { bytesRead: 0 }
    }) }).io }).catch((error) => error)
    await vi.waitFor(() => expect(waits).toBe(true))
    await vi.advanceTimersByTimeAsync(LOOK_MS)
    expect(await given).toMatchObject({ code: 'ETIMEDOUT' })
    open()
    vi.useRealTimers()

    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'large', 'g', 'h'].map((name) => small(name, name === 'large' ? MiB : 1000))
    let [under, most, beside] = [0, 0, 0]
    await Promise.all(files.map(({ name, content }) => copyFile(join(dir, name), join(dir, `${name}2`), {
      size: content.length,
      io: {
        openFrom: (path) => {
          if (name === 'large') beside = under
          most = Math.max(most, ++under)
          return openTranscript(path)
        },
        rename: async (a, b) => { await rename(a, b); under-- },
      },
    })))
    for (const { name, content } of files) expect(arrived(name).equals(content), name).toBe(true)
    expect(most).toBeLessThanOrEqual(4)
    expect(beside).toBe(0)
  })

  it('a slow one holds none of the others', async () => {
    const files = ['slow', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((name) => small(name))
    const never = meeting(2)
    const copy = ({ name }: { name: string }) => copyFile(join(dir, name), join(dir, `${name}2`), {
      size: 1000, io: name === 'slow' ? { openFrom: async (path) => { await never(); return openTranscript(path) } } : {},
    })
    const slow = copy(files[0])
    for (const some of [files.slice(1, 4), files.slice(4)]) await Promise.all(some.map(copy))
    for (const { name, content } of files.slice(1)) expect(arrived(name).equals(content), name).toBe(true)
    expect(existsSync(join(dir, 'slow2'))).toBe(false)
    open()
    await slow
    expect(arrived('slow').equals(files[0].content)).toBe(true)
  })

  it('wait for a larger one, and it for them', async () => {
    const files = [small('a'), small('b'), small('large', MiB), small('c'), small('d')]
    const order: string[] = []
    const asked = files.map(({ name, content }) => copyFile(join(dir, name), join(dir, `${name}2`), {
      size: content.length,
      io: {
        openFrom: (path) => { order.push(`${name} opens`); return openTranscript(path) },
        rename: async (a, b) => { await rename(a, b); order.push(`${name} is there`) },
      },
    }))
    writeFileSync(join(dir, 'settings.json'), '{}')
    const read = readSettings(join(dir, 'settings.json')).then(() => order.push('read'))
    await Promise.all([...asked, read])
    expect(order.slice(4, 6)).toEqual(['large opens', 'large is there'])
    expect(order.slice(0, 4).sort()).toEqual(['a is there', 'a opens', 'b is there', 'b opens'])
    expect(order.at(-1)).toBe('read')
    for (const { name, content } of files) expect(arrived(name).equals(content), name).toBe(true)
  })

  it('one that grew since its size was asked is whole all the same, in small pieces', async () => {
    const content = put(MiB + 10)
    const sizes: number[] = []
    const { io } = handles({ from: (handle) => through(handle, 'read', (read, buffer, offset, length, position) => { sizes.push(length); return read(buffer, offset, length, position) }) })
    await copyFile(from, to, { size: 10, io })
    expect(readFileSync(to).equals(content)).toBe(true)
    expect(Math.max(...sizes)).toBe(MiB / 4)
  })

  it('one that fails ends for itself alone', async () => {
    const { content } = small('b')
    const [gone, there] = await Promise.allSettled([copyFile(join(dir, 'a'), join(dir, 'a2'), { size: 10 }), copyFile(join(dir, 'b'), join(dir, 'b2'), { size: 1000 })])
    expect([gone.status, there.status]).toEqual(['rejected', 'fulfilled'])
    expect(arrived('b').equals(content)).toBe(true)
  })
})

describe('a copy that fails', () => {
  const fullAt: Record<string, Change> = {
    'the second write': (handle) => {
      let writes = 0
      through(handle, 'write', (write, ...piece) => ++writes === 2 ? Promise.reject(failed('ENOSPC')) : write(...piece))
    },
    'the sync': (handle) => { handle.sync = () => Promise.reject(failed('ENOSPC')) },
  }

  it.each(Object.keys(fullAt))('a disk full at %s leaves neither name, no open file, and says so', async (at) => {
    put(2 * MiB)
    const { io, opened } = handles({ part: fullAt[at] })
    await expect(copyFile(from, to, { io })).rejects.toMatchObject({ code: 'ENOSPC' })
    expect([existsSync(to), existsSync(part)]).toEqual([false, false])
    expect(opened.map((handle) => handle.fd)).toEqual([-1, -1])
  })

  it.each(Object.keys(fullAt))('a disk full at %s leaves the file that was there as it was', async (at) => {
    put(2 * MiB)
    writeFileSync(to, 'the one before')
    await expect(copyFile(from, to, { io: handles({ part: fullAt[at] }).io })).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(readFileSync(to, 'utf8')).toBe('the one before')
    expect(existsSync(part)).toBe(false)
  })

  it('a part shorter than what was written to it never takes the name', async () => {
    put(2 * MiB)
    const { io } = handles({
      part: (handle) => through(handle, 'write', async (_write, _buffer, _offset, length) => ({ bytesWritten: length })),
    })
    await expect(copyFile(from, to, { io })).rejects.toMatchObject({ code: 'EIO' })
    expect([existsSync(to), existsSync(part)]).toEqual([false, false])
  })

  it('a source that is gone leaves what is there, and no part of an earlier copy', async () => {
    writeFileSync(to, 'the one before')
    writeFileSync(part, 'half')
    await expect(copyFile(from, to)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(readFileSync(to, 'utf8')).toBe('the one before')
    expect(existsSync(part)).toBe(false)
  })

  // An open of a named pipe nobody writes to never ends, and every other copy would wait behind it.
  it('a source that is no regular file is refused, and nothing waits on it', async () => {
    // No folder of Windows holds a pipe: a folder is no file there either.
    if (posix) notAFile(from)
    else mkdirSync(from)
    await expect(copyFile(from, to)).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
    expect(existsSync(to)).toBe(false)
  })
})

describe('a source that changes while it is read', () => {
  it('is the bytes that were there when it shrinks', async () => {
    const content = put(3 * MiB)
    const { io } = handles({ from: afterFirstRead(() => truncateSync(from, MiB + 10)) })
    const there = content.subarray(0, MiB + 10)
    expect(await copyFile(from, to, { io })).toEqual({ bytes: MiB + 10, sha256: sha256(there) })
    expect(readFileSync(to).equals(there)).toBe(true)
  })

  it('is the bytes that were there when it grows: one written without end is never chased', async () => {
    const content = put(MiB + 10)
    const { io } = handles({ from: afterFirstRead(() => appendFileSync(from, Buffer.alloc(2 * MiB))) })
    expect(await copyFile(from, to, { io })).toEqual({ bytes: MiB + 10, sha256: sha256(content) })
    expect(readFileSync(to).equals(content)).toBe(true)
  })
})

describe('a part a process that died left', () => {
  it('is written over, also when it is the longer', async () => {
    const content = put(10)
    writeFileSync(part, 'x'.repeat(100))
    await copyFile(from, to)
    expect(readFileSync(to).equals(content)).toBe(true)
    expect(existsSync(part)).toBe(false)
  })

  it.skipIf(!canLinkFiles)('is not followed when it is a link', async () => {
    const content = put(10)
    const elsewhere = join(dir, 'elsewhere')
    writeFileSync(elsewhere, 'untouched')
    symlinkSync(elsewhere, part)
    await copyFile(from, to)
    expect(readFileSync(elsewhere, 'utf8')).toBe('untouched')
    expect(readFileSync(to).equals(content)).toBe(true)
  })

  it('is removed by its file\'s name, which stays, and one that is not there is no failure', async () => {
    writeFileSync(to, 'whole')
    writeFileSync(part, 'half')
    await removePart(to)
    expect(existsSync(part)).toBe(false)
    await removePart(to)
    expect(readFileSync(to, 'utf8')).toBe('whole')
  })
})

// Windows keeps none but read-only, which is not brought (`on Windows`, below).
describe.skipIf(!posix)('the mode', () => {
  const modeOf = (path: string): number => statSync(path).mode & 0o7777

  it('an executable file keeps its own, and not what it would run as', async () => {
    put(10)
    chmodSync(from, 0o4755)
    await copyFile(from, to)
    expect(modeOf(to)).toBe(0o755)
  })

  it('one that is asked for is exactly that, whatever the umask', async () => {
    put(10)
    const before = process.umask(0o077)
    try { await copyFile(from, to, { mode: 0o644 }) } finally { process.umask(before) }
    expect(modeOf(to)).toBe(0o644)
  })

  it('no other account reads it while it is written', async () => {
    put(10)
    chmodSync(from, 0o644)
    const modes: number[] = []
    const { openFrom } = handles({ from: afterFirstRead(() => modes.push(modeOf(part))) }).io
    await copyFile(from, to, { io: { openFrom } })
    expect(modes).toEqual([0o600])
    expect(modeOf(to)).toBe(0o644)
  })
})

describe('on Windows', () => {
  /** A rename that another program's open file refuses [times] times. */
  const refusing = (times: number, code: string) => {
    const asked = { times: 0 }
    const io: FileIo = {
      platform: 'win32',
      rename: (a, b) => ++asked.times <= times ? Promise.reject(failed(code)) : rename(a, b),
    }
    return { asked, io }
  }

  it.each(['EPERM', 'EACCES', 'EBUSY'])('a file another program holds for a moment (%s) is replaced once it lets go', async (code) => {
    const content = put(10)
    writeFileSync(to, 'the one before')
    const { asked, io } = refusing(2, code)
    await copyFile(from, to, { io })
    expect(asked.times).toBe(3)
    expect(readFileSync(to).equals(content)).toBe(true)
  })

  it('one that is never let go stays as it was, with no part, and the next copy goes on', async () => {
    const content = put(10)
    writeFileSync(to, 'the one before')
    const other = join(dir, 'other')
    const held = copyFile(from, to, { io: refusing(Infinity, 'EBUSY').io })
    const next = copyFile(from, other)
    await expect(held).rejects.toMatchObject({ code: 'EBUSY' })
    await next
    expect(readFileSync(to, 'utf8')).toBe('the one before')
    expect(existsSync(part)).toBe(false)
    expect(readFileSync(other).equals(content)).toBe(true)
  })

  it('a link it can\'t take the place of is there again, and leads where it led', async () => {
    put(10)
    mkdirSync(join(dir, 'theirs'))
    symlinkSync(join(dir, 'theirs'), to, 'junction')
    const before = readlinkSync(to)
    await expect(copyFile(from, to, { io: refusing(Infinity, 'EPERM').io })).rejects.toMatchObject({ code: 'EPERM' })
    expect([readlinkSync(to), readdirSync(dir).sort()]).toEqual([before, ['from', 'theirs', 'to']])
    const content = put(20)
    await copyFile(from, to, { io: { platform: 'win32' } })
    expect([readFileSync(to).equals(content), readdirSync(dir).sort()]).toEqual([true, ['from', 'theirs', 'to']])
  })

  it('any other failure, and any elsewhere, is said at once', async () => {
    put(10)
    const full = refusing(1, 'ENOSPC')
    await expect(copyFile(from, to, { io: full.io })).rejects.toMatchObject({ code: 'ENOSPC' })
    const mac = refusing(1, 'EPERM')
    await expect(copyFile(from, to, { io: { ...mac.io, platform: 'darwin' } })).rejects.toMatchObject({ code: 'EPERM' })
    expect([full.asked.times, mac.asked.times]).toEqual([1, 1])
  })

  it('the copy of a read-only file can be written over: a read-only one would refuse the next rename', async () => {
    put(10)
    chmodSync(from, 0o444)
    await copyFile(from, to, { io: { platform: 'win32' } })
    expect(statSync(to).mode & 0o200).toBe(0o200)
    chmodSync(from, 0o666)
    const changed = put(20)
    await copyFile(from, to, { io: { platform: 'win32' } })
    expect(readFileSync(to).equals(changed)).toBe(true)
  })
})

describe('a settings file', () => {
  const settings = () => join(dir, 'settings.json')

  it('is read whole, in any language, up to 8 MB', async () => {
    const text = `"${'đ'.repeat(4 * MiB - 1)}"`
    writeFileSync(settings(), text)
    expect(statSync(settings()).size).toBe(8 * MiB)
    expect(await readSettings(settings()) === text).toBe(true)
  })

  it('is its text without the mark some Windows editors put before it', async () => {
    writeFileSync(settings(), '\uFEFF{"a":1}')
    expect(await readSettings(settings())).toBe('{"a":1}')
  })

  it('is refused when it is not UTF-8, rather than read as other characters', async () => {
    writeFileSync(settings(), Buffer.from('{"a":"caf\u00e9"}', 'latin1'))
    await expect(readSettings(settings())).rejects.toMatchObject({ code: 'ERR_ENCODING_INVALID_ENCODED_DATA' })
    writeFileSync(settings(), Buffer.from('\uFEFF{"a":1}', 'utf16le'))
    await expect(readSettings(settings())).rejects.toMatchObject({ code: 'ERR_ENCODING_INVALID_ENCODED_DATA' })
  })

  it('is refused by name past 8 MB, and when it is not there', async () => {
    writeFileSync(settings(), 'x'.repeat(8 * MiB + 1))
    await expect(readSettings(settings())).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' })
    await expect(readSettings(from)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  // Windows has no folder that lists a process's open files.
  it.skipIf(!posix)('is closed again, read or refused', async () => {
    const large = join(dir, 'large.json')
    writeFileSync(settings(), '{}')
    writeFileSync(large, 'x'.repeat(8 * MiB + 1))
    const before = readdirSync('/dev/fd').length
    for (let i = 0; i < 20; i++) await Promise.allSettled([readSettings(settings()), readSettings(large)])
    // Others in this process open files too, never 20 at once.
    expect(readdirSync('/dev/fd').length - before).toBeLessThan(20)
  })

  it('that is no regular file is refused, and nothing waits on it', async () => {
    // No folder of Windows holds a pipe.
    if (posix) {
      notAFile(settings())
      await expect(readSettings(settings())).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
    }
    mkdirSync(join(dir, 'folder'))
    await expect(readSettings(join(dir, 'folder'))).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
  })
})
