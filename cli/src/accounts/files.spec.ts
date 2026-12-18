import { createHash, randomFillSync } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { open, rename, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { notAFile } from '../testing/notAFile.js'
import { copyFile, readSettings, removePart, type FileIo } from './files.js'

const MiB = 1024 * 1024
const posix = process.platform !== 'win32'
let dir = '', from = '', to = '', part = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'accounts-files-'))
  from = join(dir, 'from')
  to = join(dir, 'to')
  part = join(dir, 'to.harness-part')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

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

describe('one file at a time, whoever asks', () => {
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

  it('a settings file is read, and a part removed, after the copy under way', async () => {
    const content = put(3 * MiB)
    const settings = join(dir, 'settings.json')
    writeFileSync(settings, '{}')
    const order: string[] = []
    const asked: Promise<unknown>[] = []
    const { io } = handles({
      // Asked while the part is being written: a removal that did not wait would take it from under the copy.
      part: () => {
        asked.push(readSettings(settings).then(() => order.push('read')), removePart(to).then(() => order.push('removed')))
      },
    })
    await copyFile(from, to, { io }).then(() => order.push('copied'))
    await Promise.all(asked)
    expect(order).toEqual(['copied', 'read', 'removed'])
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
  it.skipIf(!posix)('a source that is no regular file is refused, and nothing waits on it', async () => {
    notAFile(from)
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

  it.skipIf(!posix)('is not followed when it is a link', async () => {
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

  it('is refused by name past 8 MB, and when it is not there', async () => {
    writeFileSync(settings(), 'x'.repeat(8 * MiB + 1))
    await expect(readSettings(settings())).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' })
    await expect(readSettings(from)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(!posix)('is closed again, read or refused', async () => {
    const large = join(dir, 'large.json')
    writeFileSync(settings(), '{}')
    writeFileSync(large, 'x'.repeat(8 * MiB + 1))
    const before = readdirSync('/dev/fd').length
    for (let i = 0; i < 20; i++) await Promise.allSettled([readSettings(settings()), readSettings(large)])
    // Others in this process open files too, never 20 at once.
    expect(readdirSync('/dev/fd').length - before).toBeLessThan(20)
  })

  it.skipIf(!posix)('that is no regular file is refused, and nothing waits on it', async () => {
    notAFile(settings())
    await expect(readSettings(settings())).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
    mkdirSync(join(dir, 'folder'))
    await expect(readSettings(join(dir, 'folder'))).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
  })
})
