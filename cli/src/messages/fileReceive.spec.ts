import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReceivedFiles, receivedRoot, type FileFrom, type FileMessage } from './fileReceive.js'
import { CHUNK_BYTES, chunkCount, chunkLength, LIMITS, type FileHeader } from './model.js'

/* The received folder (docs/plans/2026-12-09-send-file-design.md, "Receiver's service"): a file another harness sends
 * is written as `<root>/<message id>/<name>.part`, checked, renamed into place, and only then whole. */

const MiB = 1024 * 1024
const T0 = Date.UTC(2026, 11, 9, 12)
const MINUTE = 60_000
const ID = 'm0000001'
const lead: FileFrom = { machineId: 'm1', agentId: 'lead' }
const stranger: FileFrom = { machineId: 'm2', agentId: 'lead' }
/** Every file's message waits for its pane, or reached it. */
const never = (): FileMessage => 'waiting'
const always = (): FileMessage => 'reached'

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
const header = (data: Buffer, name = 'build.zip'): FileHeader => ({ name, size: data.length, sha256: sha(data) })
const chunks = (data: Buffer): Buffer[] => Array.from({ length: chunkCount(data.length) }, (_, index) =>
  data.subarray(index * CHUNK_BYTES, index * CHUNK_BYTES + chunkLength(data.length, index)))
const id = (n: number): string => `m${String(n).padStart(7, '0')}`
/** A 20 MiB header that is never sent: its transfer only holds room. */
const big = (name = 'big.bin'): FileHeader => ({ name, size: 20 * MiB, sha256: '0'.repeat(64) })
const codeOf = (act: () => unknown): string | undefined => {
  try { act() } catch (error) { return (error as { code?: string }).code }
  return undefined
}

let tmp: string
let root: string
/** The folders `lock` made read-only, given their mode back before the test's folder goes. */
const locked: string[] = []
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'received-')); root = join(tmp, 'received') })
afterEach(() => {
  for (const held of locked.splice(0)) chmodSync(held, 0o700)
  rmSync(tmp, { recursive: true, force: true })
})

/** A folder an earlier run left: a sparse file of `size` bytes, it and its folder last changed `minutes` before T0. */
function left(messageId: string, minutes: number, size = 20 * MiB, name = 'f.bin'): void {
  const dir = join(root, messageId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), '')
  truncateSync(join(dir, name), size)
  const at = (T0 - minutes * MINUTE) / 1000
  utimesSync(join(dir, name), at, at)
  utimesSync(dir, at, at)
}

/** Makes a message's folder one that will not go, as a file an agent or a scanner holds open does on Windows: a
 *  read-only folder in it, with a file. Its times are `minutes` before T0. */
function lock(messageId: string, minutes: number): void {
  const held = join(root, messageId, 'held')
  mkdirSync(held, { recursive: true })
  writeFileSync(join(held, 'x'), 'x')
  chmodSync(held, 0o500)
  locked.push(held)
  const at = (T0 - minutes * MINUTE) / 1000
  utimesSync(held, at, at)
  utimesSync(join(root, messageId), at, at)
}
/** A read-only folder holds nothing back on Windows, nor from root. */
const locks = process.platform !== 'win32' && process.getuid?.() !== 0

/** Sends every chunk of `data` in order. */
function receive(files: ReceivedFiles, messageId: string, data: Buffer, from = lead, now = T0): void {
  chunks(data).forEach((chunk, index) => files.chunk(messageId, from, index, chunk, now))
}

describe('the received folder', () => {
  it('writes a file sent in three chunks as a .part, and renames it into place once whole and checked', () => {
    const data = randomBytes(2 * CHUNK_BYTES + 100)
    const [first, second, last] = chunks(data)
    const files = new ReceivedFiles(root)
    expect(files.begin(ID, lead, header(data), never, T0)).toEqual({ have: -1 })
    expect(readdirSync(join(root, ID))).toEqual(['build.zip.part'])
    expect(files.chunk(ID, lead, 0, first!, T0)).toEqual({ have: 0 })
    expect(files.chunk(ID, lead, 1, second!, T0)).toEqual({ have: 1 })
    expect(files.whole(ID, lead)).toBe(false)
    expect(files.chunk(ID, lead, 2, last!, T0)).toEqual({ whole: true })
    expect(files.whole(ID, lead)).toBe(true)
    expect(files.whole(ID, stranger)).toBe(false)
    expect(readdirSync(join(root, ID))).toEqual(['build.zip'])
    expect(readFileSync(join(root, ID, 'build.zip')).equals(data)).toBe(true)
    expect(files.path(ID, header(data))).toBe(join(root, ID, 'build.zip'))
    expect(files.bytes()).toBe(data.length)
    // Begun again by its sender (a lost answer), it is whole: nothing is sent again.
    expect(files.begin(ID, lead, header(data), never, T0)).toEqual({ whole: true })
    expect(files.chunk(ID, lead, 2, last!, T0)).toEqual({ whole: true })
  })

  it('answers a repeated or an early chunk with its highest contiguous chunk, writing nothing', () => {
    const data = randomBytes(2 * CHUNK_BYTES + 100)
    const [first, second, last] = chunks(data)
    const files = new ReceivedFiles(root)
    files.begin(ID, lead, header(data), never, T0)
    files.chunk(ID, lead, 0, first!, T0)
    const part = join(root, ID, 'build.zip.part')
    expect(files.chunk(ID, lead, 0, first!, T0)).toEqual({ have: 0 })
    expect(files.chunk(ID, lead, 2, last!, T0)).toEqual({ have: 0 })
    expect(readFileSync(part).equals(first!)).toBe(true)
    // A lost link: its sender begins again and goes on from there.
    expect(files.begin(ID, lead, header(data), never, T0)).toEqual({ have: 0 })
    files.chunk(ID, lead, 1, second!, T0)
    expect(files.chunk(ID, lead, 2, last!, T0)).toEqual({ whole: true })
    expect(readFileSync(join(root, ID, 'build.zip')).equals(data)).toBe(true)
  })

  it('refuses a damaged file, FILE_CORRUPT, and leaves no .part', () => {
    const data = randomBytes(2 * CHUNK_BYTES + 100)
    const [first, second, last] = chunks(data)
    const files = new ReceivedFiles(root)
    files.begin(ID, lead, header(data), never, T0)
    files.chunk(ID, lead, 0, first!, T0)
    files.chunk(ID, lead, 1, second!, T0)
    const flipped = Buffer.from(last!)
    flipped[0]! ^= 1
    expect(codeOf(() => files.chunk(ID, lead, 2, flipped, T0))).toBe('FILE_CORRUPT')
    expect(existsSync(join(root, ID))).toBe(false)
    expect(files.bytes()).toBe(0)
    // The sender resends from chunk 0, as a new transfer.
    expect(codeOf(() => files.chunk(ID, lead, 2, last!, T0))).toBe('FILE_NOT_BEGUN')
    expect(files.begin(ID, lead, header(data), never, T0)).toEqual({ have: -1 })
    receive(files, ID, data)
    expect(readFileSync(join(root, ID, 'build.zip')).equals(data)).toBe(true)
  })

  it('refuses a chunk of the wrong length, FILE_CORRUPT, and leaves no .part', () => {
    const data = randomBytes(2 * CHUNK_BYTES + 100)
    const files = new ReceivedFiles(root)
    files.begin(ID, lead, header(data), never, T0)
    expect(codeOf(() => files.chunk(ID, lead, 0, data.subarray(0, CHUNK_BYTES - 1), T0))).toBe('FILE_CORRUPT')
    expect(existsSync(join(root, ID))).toBe(false)
  })

  it('refuses another sender\'s begin or chunk on a message id, REFUSED, and its transfer goes on', () => {
    const data = randomBytes(CHUNK_BYTES + 1)
    const [first, last] = chunks(data)
    const files = new ReceivedFiles(root)
    files.begin(ID, lead, header(data), never, T0)
    expect(codeOf(() => files.begin(ID, stranger, header(data), never, T0))).toBe('REFUSED')
    expect(codeOf(() => files.chunk(ID, stranger, 0, first!, T0))).toBe('REFUSED')
    expect(codeOf(() => files.chunk(ID, { machineId: 'm1', agentId: 'api' }, 0, first!, T0))).toBe('REFUSED')
    files.chunk(ID, lead, 0, first!, T0)
    expect(files.chunk(ID, lead, 1, last!, T0)).toEqual({ whole: true })
    expect(codeOf(() => files.begin(ID, stranger, header(data), never, T0))).toBe('REFUSED')
  })

  it('refuses a chunk of a file never begun, FILE_NOT_BEGUN', () => {
    expect(codeOf(() => new ReceivedFiles(root).chunk(ID, lead, 0, Buffer.from('x'), T0))).toBe('FILE_NOT_BEGUN')
  })

  it('cleans the name again: a path or a reserved name lands inside the message\'s folder', () => {
    const data = Buffer.from('hello')
    const files = new ReceivedFiles(root)
    files.begin(id(1), lead, header(data, '../../x'), never, T0)
    receive(files, id(1), data)
    files.begin(id(2), lead, header(data, 'CON'), never, T0)
    receive(files, id(2), data)
    expect(readdirSync(join(root, id(1)))).toEqual(['x'])
    expect(readdirSync(join(root, id(2)))).toEqual(['_CON'])
    expect(files.path(id(1), header(data, '../../x'))).toBe(join(root, id(1), 'x'))
    expect(readdirSync(tmp)).toEqual(['received'])
  })

  it('refuses a message id that is not one, and a header that is not one', () => {
    const files = new ReceivedFiles(root)
    expect(codeOf(() => files.begin('../m0000001', lead, header(Buffer.from('x')), never, T0))).toBe('INVALID_MESSAGE')
    expect(codeOf(() => files.begin(ID, lead, { ...big(), size: LIMITS.fileBytes + 1 }, never, T0))).toBe('INVALID_FILE')
    expect(existsSync(root)).toBe(false)
  })

  it('makes an empty file whole at begin', () => {
    const files = new ReceivedFiles(root)
    expect(files.begin(ID, lead, header(Buffer.alloc(0), 'empty.txt'), never, T0)).toEqual({ whole: true })
    expect(files.whole(ID, lead)).toBe(true)
    expect(statSync(join(root, ID, 'empty.txt')).size).toBe(0)
    expect(readdirSync(join(root, ID))).toEqual(['empty.txt'])
  })

  it('refuses an empty file whose digest is not the empty one, FILE_CORRUPT', () => {
    const files = new ReceivedFiles(root)
    expect(codeOf(() => files.begin(ID, lead, { name: 'empty.txt', size: 0, sha256: '0'.repeat(64) }, never, T0))).toBe('FILE_CORRUPT')
    expect(existsSync(join(root, ID))).toBe(false)
  })

  it('fills its 500 MB with 25 waiting 20 MB transfers, and refuses the 26th, RECEIVED_FULL', () => {
    const files = new ReceivedFiles(root)
    for (let n = 1; n <= 25; n++) expect(files.begin(id(n), lead, big(), always, T0)).toEqual({ have: -1 })
    expect(files.bytes()).toBe(LIMITS.receivedBytes)
    expect(codeOf(() => files.begin(id(26), lead, big(), always, T0))).toBe('RECEIVED_FULL')
    expect(readdirSync(root)).toHaveLength(25)
    expect(existsSync(join(root, id(26)))).toBe(false)
  })

  it('the received folder\'s limit is told from LIMITS (#5378)', () => {
    const files = new ReceivedFiles(root)
    for (let n = 1; n <= 25; n++) files.begin(id(n), lead, big(), always, T0)
    let refusal: unknown
    try { files.begin(id(26), lead, big(), always, T0) } catch (error) { refusal = error }
    expect(refusal).toMatchObject({
      code: 'RECEIVED_FULL',
      kind: 'received_full',
      message: `This computer holds ${LIMITS.receivedBytes / (1024 * 1024)} MB of received files still waiting to be read.`,
    })
  })

  it('makes room by deleting the oldest files whose messages reached their panes, never one that waits', () => {
    for (let n = 1; n <= 25; n++) left(id(n), 100 - n)
    const waiting = new Set([id(1), id(3)])
    const evictable = (messageId: string): FileMessage => (waiting.has(messageId) ? 'waiting' : 'reached')
    const files = new ReceivedFiles(root)
    expect(files.bytes()).toBe(500 * MiB)
    expect(files.begin(id(26), lead, big(), evictable, T0)).toEqual({ have: -1 })
    expect(existsSync(join(root, id(1)))).toBe(true)
    expect(existsSync(join(root, id(2)))).toBe(false)
    expect(existsSync(join(root, id(3)))).toBe(true)
    expect(files.begin(id(27), lead, big(), evictable, T0)).toEqual({ have: -1 })
    expect(existsSync(join(root, id(3)))).toBe(true)
    expect(existsSync(join(root, id(4)))).toBe(false)
    expect(existsSync(join(root, id(5)))).toBe(true)
    expect(files.bytes()).toBe(500 * MiB)
  })

  it('refuses RECEIVED_FULL, deleting nothing, when every file it may delete would not make room', () => {
    for (let n = 1; n <= 24; n++) left(id(n), 100 - n)
    left(id(25), 50, 15 * MiB)
    left(id(26), 200, 5 * MiB)
    const files = new ReceivedFiles(root)
    expect(codeOf(() => files.begin(id(27), lead, big(), (messageId) => (messageId === id(26) ? 'reached' : 'waiting'), T0))).toBe('RECEIVED_FULL')
    expect(existsSync(join(root, id(26)))).toBe(true)
    expect(files.bytes()).toBe(500 * MiB)
  })

  it('after a restart deletes a folder no transfer owns and takes the file again from chunk 0', () => {
    const data = randomBytes(2 * CHUNK_BYTES + 100)
    const before = new ReceivedFiles(root)
    before.begin(ID, lead, header(data), never, T0)
    receive(before, ID, data.subarray(0, CHUNK_BYTES))
    const files = new ReceivedFiles(root)
    expect(files.bytes()).toBe(CHUNK_BYTES)
    expect(files.whole(ID, lead)).toBe(false)
    expect(codeOf(() => files.chunk(ID, lead, 1, chunks(data)[1]!, T0))).toBe('FILE_NOT_BEGUN')
    expect(files.begin(ID, lead, header(data), never, T0)).toEqual({ have: -1 })
    expect(statSync(join(root, ID, 'build.zip.part')).size).toBe(0)
    receive(files, ID, data)
    expect(readFileSync(join(root, ID, 'build.zip')).equals(data)).toBe(true)
  })

  it('drops a transfer whose .part went from under it, so its next begin starts again', () => {
    const data = randomBytes(2 * CHUNK_BYTES)
    const [first, last] = chunks(data)
    const files = new ReceivedFiles(root)
    files.begin(ID, lead, header(data), never, T0)
    files.chunk(ID, lead, 0, first!, T0)
    rmSync(join(root, ID), { recursive: true })
    expect(codeOf(() => files.chunk(ID, lead, 1, last!, T0))).toBe('ENOENT')
    expect(files.begin(ID, lead, header(data), never, T0)).toEqual({ have: -1 })
  })

  it('forgets a whole transfer and keeps its file; a transfer not whole loses its .part', () => {
    const data = Buffer.from('hello')
    const files = new ReceivedFiles(root)
    files.begin(id(1), lead, header(data), never, T0)
    receive(files, id(1), data)
    files.forget(id(1))
    expect(files.whole(id(1), lead)).toBe(false)
    expect(readFileSync(join(root, id(1), 'build.zip')).equals(data)).toBe(true)
    files.begin(id(2), lead, big(), never, T0)
    files.forget(id(2))
    expect(existsSync(join(root, id(2)))).toBe(false)
    expect(files.bytes()).toBe(data.length)
  })

  it('copies a file of this machine in, checked, and refuses a copy that is not the header\'s', () => {
    const source = join(tmp, 'spool')
    const data = randomBytes(MiB + 1)
    writeFileSync(source, data)
    const files = new ReceivedFiles(root)
    expect(files.copyIn(id(1), header(data), source, never, T0)).toBe(join(root, id(1), 'build.zip'))
    expect(readFileSync(join(root, id(1), 'build.zip')).equals(data)).toBe(true)
    expect(readdirSync(join(root, id(1)))).toEqual(['build.zip'])
    expect(files.whole(id(1), lead)).toBe(false)
    expect(files.bytes()).toBe(data.length)
    expect(codeOf(() => files.copyIn(id(2), { ...header(data), sha256: '0'.repeat(64) }, source, never, T0))).toBe('FILE_CORRUPT')
    expect(codeOf(() => files.copyIn(id(3), { ...header(data), size: MiB + 2 }, source, never, T0))).toBe('FILE_CORRUPT')
    expect(codeOf(() => files.copyIn(id(4), header(data), join(tmp, 'gone'), never, T0))).toBe('ENOENT')
    expect(readdirSync(root)).toEqual([id(1)])
    expect(files.bytes()).toBe(data.length)
  })

  it('never copies over another sender\'s transfer', () => {
    const source = join(tmp, 'spool')
    writeFileSync(source, 'hello')
    const files = new ReceivedFiles(root)
    files.begin(ID, lead, header(Buffer.from('hello')), never, T0)
    expect(codeOf(() => files.copyIn(ID, header(Buffer.from('hello')), source, never, T0))).toBe('REFUSED')
    expect(files.chunk(ID, lead, 0, Buffer.from('hello'), T0)).toEqual({ whole: true })
  })

  it('sweeps folders 7 days old, .part files idle an hour, then the oldest delivered files over 500 MB', () => {
    left(id(1), 7 * 24 * 60 + 1, 3 * MiB)
    left(id(2), 61, 5, 'x.part')
    left(id(3), 10, 7, 'y.part')
    // A whole file whose message still waits is no .part: only its age or its delivery lets it go.
    left(id(4), 120, MiB)
    for (let n = 10; n <= 35; n++) left(id(n), 100 - n)
    const waiting = new Set([id(1), id(2), id(3), id(4), id(10)])
    const files = new ReceivedFiles(root)
    expect(files.sweep((messageId) => (waiting.has(messageId) ? 'waiting' : 'reached'), T0)).toEqual([
      { rule: 'age', count: 1, bytes: 3 * MiB },
      { rule: 'part', count: 1, bytes: 5 },
      { rule: 'room', count: 2, bytes: 40 * MiB },
    ])
    expect(readdirSync(root).sort()).toEqual([id(3), id(4), id(10), ...Array.from({ length: 23 }, (_, n) => id(n + 13))])
    expect(files.bytes()).toBe(7 + MiB + 25 * 20 * MiB - 20 * MiB)
    expect(files.sweep(always, T0)).toEqual([])
  })

  it('keeps a whole file its sender named `.part`, whose message waits, past the hour a .part is kept, a restart too', () => {
    const data = Buffer.from('a partial download, sent whole')
    const files = new ReceivedFiles(root)
    files.begin(ID, lead, header(data, 'video.mp4.part'), never, T0)
    receive(files, ID, data)
    const path = files.path(ID, header(data, 'video.mp4.part'))
    expect(files.sweep(never, T0 + 61 * MINUTE)).toEqual([])
    expect(readFileSync(path).equals(data)).toBe(true)
    const again = new ReceivedFiles(root)
    expect(again.sweep(never, T0 + 2 * 60 * MINUTE)).toEqual([])
    expect(readFileSync(path).equals(data)).toBe(true)
    expect(again.bytes()).toBe(data.length)
  })

  it('sweeps a transfer idle an hour and keeps one still going', () => {
    const data = randomBytes(2 * CHUNK_BYTES)
    const [first, last] = chunks(data)
    const files = new ReceivedFiles(root)
    files.begin(id(1), lead, header(data), never, T0 - 2 * 60 * MINUTE)
    files.chunk(id(1), lead, 0, first!, T0 - 2 * 60 * MINUTE)
    files.begin(id(2), lead, header(data), never, T0 - 2 * 60 * MINUTE)
    files.chunk(id(2), lead, 0, first!, T0 - 10 * MINUTE)
    expect(files.sweep(never, T0)).toEqual([{ rule: 'part', count: 1, bytes: CHUNK_BYTES }])
    expect(codeOf(() => files.chunk(id(1), lead, 1, last!, T0))).toBe('FILE_NOT_BEGUN')
    expect(files.chunk(id(2), lead, 1, last!, T0)).toEqual({ whole: true })
  })

  /* A whole file whose message never came (phase 3's security finding): another account's harness can send whole files
   * and never their messages, which no pane is waiting on. */
  it('makes room by taking first the whole files whose message never came, idle 10 minutes, oldest first, then the oldest delivered', () => {
    // 500 MB: files delivered 2 to 3 hours ago; files whose message never came, idle 12, 11 and 9 minutes; and the
    // oldest of all, whose message still waits for its pane.
    for (let n = 1; n <= 21; n++) left(id(n), 200 - n)
    left(id(22), 12)
    left(id(23), 11)
    left(id(24), 9)
    left(id(25), 300)
    const message = (messageId: string): FileMessage =>
      messageId === id(25) ? 'waiting' : [id(22), id(23), id(24)].includes(messageId) ? 'none' : 'reached'
    const files = new ReceivedFiles(root)
    expect(files.begin(id(26), lead, big(), message, T0)).toEqual({ have: -1 })
    expect(existsSync(join(root, id(22)))).toBe(false)
    expect(existsSync(join(root, id(1)))).toBe(true)
    expect(files.begin(id(27), lead, big(), message, T0)).toEqual({ have: -1 })
    expect(existsSync(join(root, id(23)))).toBe(false)
    // One idle under 10 minutes may still get its message: the oldest delivered goes in its place.
    expect(files.begin(id(28), lead, big(), message, T0)).toEqual({ have: -1 })
    expect(existsSync(join(root, id(1)))).toBe(false)
    expect(existsSync(join(root, id(2)))).toBe(true)
    expect(existsSync(join(root, id(24)))).toBe(true)
    expect(existsSync(join(root, id(25)))).toBe(true)
    expect(files.bytes()).toBe(500 * MiB)
  })

  it('takes a file its transfer made whole 10 minutes ago whose message never came, before older delivered ones, and says so', () => {
    const data = Buffer.from('hello')
    const taken: string[] = []
    for (let n = 1; n <= 24; n++) left(id(n), 120 + n)
    const files = new ReceivedFiles(root, (messageId) => { taken.push(messageId) })
    const message = (messageId: string): FileMessage => (messageId === id(30) ? 'none' : 'reached')
    files.begin(id(30), lead, header(data), message, T0 - 11 * MINUTE)
    receive(files, id(30), data, lead, T0 - 11 * MINUTE)
    expect(files.begin(id(25), lead, big(), message, T0)).toEqual({ have: -1 })
    expect(taken).toEqual([id(30)])
    expect(existsSync(join(root, id(30)))).toBe(false)
    expect(readdirSync(root)).toHaveLength(25)
    // Its transfer went with it: its sender begins it again.
    expect(files.whole(id(30), lead)).toBe(false)
    expect(codeOf(() => files.chunk(id(30), lead, 0, data, T0))).toBe('FILE_NOT_BEGUN')
  })

  it('sweeps the whole files whose message never came once idle 10 minutes, and keeps the younger, the waiting and the delivered', () => {
    const data = Buffer.from('hello')
    const taken: string[] = []
    left(id(1), 11, 3)
    left(id(2), 9, 5)
    left(id(3), 120, 7)
    left(id(4), 120, 11)
    const files = new ReceivedFiles(root, (messageId) => { taken.push(messageId) })
    const message = (messageId: string): FileMessage => (messageId === id(3) ? 'waiting' : messageId === id(4) ? 'reached' : 'none')
    files.begin(id(5), lead, header(data), message, T0 - 11 * MINUTE)
    receive(files, id(5), data, lead, T0 - 11 * MINUTE)
    // Counted with the idle .part files: each is a transfer its sender never ended.
    expect(files.sweep(message, T0)).toEqual([{ rule: 'part', count: 2, bytes: 3 + data.length }])
    expect(readdirSync(root).sort()).toEqual([id(2), id(3), id(4)])
    expect(taken.sort()).toEqual([id(1), id(5)])
    expect(files.whole(id(5), lead)).toBe(false)
  })

  /* A folder that will not go (a file held open on Windows, a read-only folder in it): the sweep and the room for
   * another file go on to the next, and a transfer it held still ends with its own error. */
  it.runIf(locks)('sweeps the other old folders past one that will not go, and keeps that one for the next sweep', () => {
    for (const n of [1, 2, 3]) left(id(n), 8 * 24 * 60, MiB)
    lock(id(2), 8 * 24 * 60)
    const files = new ReceivedFiles(root)
    expect(files.sweep(always, T0)).toEqual([{ rule: 'age', count: 2, bytes: 2 * MiB }])
    expect(readdirSync(root)).toEqual([id(2)])
  })

  it.runIf(locks)('makes room from the next folder when the oldest it may take will not go', () => {
    for (let n = 1; n <= 25; n++) left(id(n), 100 - n)
    lock(id(1), 99)
    const files = new ReceivedFiles(root)
    expect(files.begin(id(26), lead, big(), always, T0)).toEqual({ have: -1 })
    expect(existsSync(join(root, id(1)))).toBe(true)
    expect(existsSync(join(root, id(2)))).toBe(false)
    expect(existsSync(join(root, id(3)))).toBe(true)
  })

  it.runIf(locks)('refuses RECEIVED_FULL when the only folder it may take will not go', () => {
    for (let n = 1; n <= 25; n++) left(id(n), 100 - n)
    lock(id(1), 99)
    const files = new ReceivedFiles(root)
    expect(codeOf(() => files.begin(id(26), lead, big(), (messageId) => (messageId === id(1) ? 'reached' : 'waiting'), T0))).toBe('RECEIVED_FULL')
    expect(existsSync(join(root, id(26)))).toBe(false)
  })

  it.runIf(locks)('ends a transfer whose folder will not go: FILE_CORRUPT for a damaged chunk, and a forget throws nothing', () => {
    const data = randomBytes(2 * CHUNK_BYTES)
    const files = new ReceivedFiles(root)
    files.begin(id(1), lead, header(data), never, T0)
    lock(id(1), 0)
    expect(codeOf(() => files.chunk(id(1), lead, 0, data.subarray(0, CHUNK_BYTES - 1), T0))).toBe('FILE_CORRUPT')
    expect(codeOf(() => files.chunk(id(1), lead, 0, chunks(data)[0]!, T0))).toBe('FILE_NOT_BEGUN')
    // Begun again over it, the begin fails on the folder, and takes nothing.
    expect(codeOf(() => files.begin(id(1), lead, header(data), never, T0))).toBeDefined()
    expect(codeOf(() => files.chunk(id(1), lead, 0, chunks(data)[0]!, T0))).toBe('FILE_NOT_BEGUN')
    files.begin(id(2), lead, header(data), never, T0)
    lock(id(2), 0)
    expect(() => files.forget(id(2))).not.toThrow()
    expect(codeOf(() => files.chunk(id(2), lead, 0, chunks(data)[0]!, T0))).toBe('FILE_NOT_BEGUN')
  })

  it.skipIf(process.platform === 'win32')('keeps each folder 0700 and each file 0600, never executable', () => {
    const data = randomBytes(CHUNK_BYTES + 1)
    const [first, last] = chunks(data)
    const files = new ReceivedFiles(root)
    files.begin(ID, lead, header(data), never, T0)
    files.chunk(ID, lead, 0, first!, T0)
    expect(statSync(root).mode & 0o777).toBe(0o700)
    expect(statSync(join(root, ID)).mode & 0o777).toBe(0o700)
    expect(statSync(join(root, ID, 'build.zip.part')).mode & 0o777).toBe(0o600)
    files.chunk(ID, lead, 1, last!, T0)
    expect(statSync(join(root, ID, 'build.zip')).mode & 0o777).toBe(0o600)
    const source = join(tmp, 'spool')
    writeFileSync(source, data, { mode: 0o755 })
    files.copyIn(id(2), header(data), source, never, T0)
    expect(statSync(join(root, id(2), 'build.zip')).mode & 0o777).toBe(0o600)
  })
})

describe('where received files go', () => {
  it('is `received` in the daemon\'s own data folder', () => {
    expect(receivedRoot('/data/dev')).toBe(join('/data/dev', 'received'))
  })
})
