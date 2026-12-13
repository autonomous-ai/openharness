import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FileSpool } from './fileSpool.js'
import type { FileHeader } from './model.js'

/* The sender's spool (docs/plans/2026-12-09-send-file-design.md, call 2): the CLI's chunks become a checked copy the
 * service pushes to each machine, bounded at 500 MB, swept when idle or no longer needed. */

const MiB = 1024 * 1024
const CHUNK = 65_536
const NOW = 1_800_000_000_000
const OWNER = 'tmux\u0000%3 lead'

let root: string
let dir: string
let spool: FileSpool
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'spool-')); dir = join(root, 'outgoing'); spool = new FileSpool(dir) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

const headerOf = (bytes: Buffer): FileHeader => ({ name: 'build.zip', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
const chunkOf = (bytes: Buffer, index: number): Buffer => bytes.subarray(index * CHUNK, (index + 1) * CHUNK)

/** Opens a transfer of `bytes` and writes its first `count` chunks (all of them by default). */
function transfer(bytes: Buffer, count = Math.ceil(bytes.length / CHUNK), now = NOW, into = spool): string {
  const id = into.open(OWNER, headerOf(bytes), now)
  for (let index = 0; index < count; index++) into.write(id, OWNER, index, chunkOf(bytes, index), now)
  return id
}

describe('the sender\'s spool', () => {
  it('seals a 1 MiB + 1 file written as 17 chunks to a byte-identical copy, named only by a message id, and gives its header', () => {
    const bytes = randomBytes(MiB + 1)
    const id = spool.open(OWNER, headerOf(bytes), NOW)
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    for (let index = 0; index < 17; index++) spool.write(id, OWNER, index, chunkOf(bytes, index), NOW)
    expect(() => spool.seal(id, OWNER, '../m0000001')).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }))
    expect(spool.seal(id, OWNER, 'm0000001')).toEqual(headerOf(bytes))
    expect(spool.path('m0000001')).toBe(join(dir, 'm0000001'))
    expect(readFileSync(join(dir, 'm0000001')).equals(bytes)).toBe(true)
    expect(readdirSync(dir)).toEqual(['m0000001'])
    expect(spool.bytes()).toBe(MiB + 1)
  })

  it('ignores a repeated chunk', () => {
    const bytes = randomBytes(2 * CHUNK + 100)
    const id = transfer(bytes, 2)
    spool.write(id, OWNER, 1, Buffer.alloc(CHUNK), NOW)
    spool.write(id, OWNER, 2, chunkOf(bytes, 2), NOW)
    spool.seal(id, OWNER, 'm0000001')
    expect(readFileSync(join(dir, 'm0000001')).equals(bytes)).toBe(true)
  })

  it('refuses FILE_CHUNK for a chunk not next, of the wrong length or past the end, and for another owner, and changes nothing', () => {
    const bytes = randomBytes(5 * CHUNK)
    const id = transfer(bytes, 4)
    const chunkRefused = expect.objectContaining({ code: 'FILE_CHUNK' })
    expect(() => spool.write(id, OWNER, 5, chunkOf(bytes, 4), NOW)).toThrow(chunkRefused)
    expect(() => spool.write(id, OWNER, -1, chunkOf(bytes, 0), NOW)).toThrow(chunkRefused)
    expect(() => spool.write(id, OWNER, 4, chunkOf(bytes, 4).subarray(1), NOW)).toThrow(chunkRefused)
    expect(() => spool.write(id, 'tmux\u0000%4 api', 4, chunkOf(bytes, 4), NOW)).toThrow(chunkRefused)
    expect(() => spool.write('0'.repeat(32), OWNER, 4, chunkOf(bytes, 4), NOW)).toThrow(chunkRefused)
    expect(() => spool.seal(id, OWNER, 'm0000001')).toThrow(chunkRefused)
    spool.write(id, OWNER, 4, chunkOf(bytes, 4), NOW)
    expect(() => spool.write(id, OWNER, 5, Buffer.alloc(0), NOW)).toThrow(chunkRefused)
    expect(() => spool.seal(id, 'tmux\u0000%4 api', 'm0000001')).toThrow(chunkRefused)
    spool.seal(id, OWNER, 'm0000001')
    expect(readFileSync(join(dir, 'm0000001')).equals(bytes)).toBe(true)
  })

  it('refuses FILE_CORRUPT at seal when the digest is not the header\'s, and leaves no file', () => {
    const bytes = randomBytes(CHUNK + 10)
    const id = spool.open(OWNER, { ...headerOf(bytes), sha256: createHash('sha256').update('other').digest('hex') }, NOW)
    spool.write(id, OWNER, 0, chunkOf(bytes, 0), NOW)
    spool.write(id, OWNER, 1, chunkOf(bytes, 1), NOW)
    expect(() => spool.seal(id, OWNER, 'm0000001')).toThrow(expect.objectContaining({ code: 'FILE_CORRUPT', message: 'The file changed while it was sent. Nothing was sent.' }))
    expect(readdirSync(dir)).toEqual([])
    expect(spool.bytes()).toBe(0)
    expect(() => spool.seal(id, OWNER, 'm0000001')).toThrow(expect.objectContaining({ code: 'FILE_CHUNK' }))
  })

  it('holds 25 open 20 MiB transfers and refuses the 26th FILE_BUDGET, until one is dropped', () => {
    const header = { name: 'big.bin', size: 20 * MiB, sha256: 'a'.repeat(64) }
    const ids = Array.from({ length: 25 }, () => spool.open(OWNER, header, NOW))
    expect(spool.bytes()).toBe(500 * MiB)
    expect(() => spool.open(OWNER, header, NOW)).toThrow(expect.objectContaining({
      code: 'FILE_BUDGET', message: expect.stringContaining('Too many files are still on their way') }))
    spool.drop(ids[0])
    expect(readdirSync(dir)).not.toContain(`${ids[0]}.part`)
    expect(spool.bytes()).toBe(480 * MiB)
    spool.open(OWNER, header, NOW)
  })

  it('gives the room of a transfer idle over a minute, one its CLI gave up on, to the next file', () => {
    const header = { name: 'big.bin', size: 20 * MiB, sha256: 'a'.repeat(64) }
    const ids = Array.from({ length: 25 }, () => spool.open(OWNER, header, NOW))
    // `harness send --file` waits 30 s for each answer, then sends its next request at once.
    spool.write(ids[0], OWNER, 0, randomBytes(CHUNK), NOW + 50_000)
    const budget = expect.objectContaining({ code: 'FILE_BUDGET' })
    expect(() => spool.open(OWNER, header, NOW + 60_000)).toThrow(budget)
    const next = spool.open(OWNER, header, NOW + 60_001)
    expect(readdirSync(dir).sort()).toEqual([`${ids[0]}.part`, `${next}.part`].sort())
    expect(spool.bytes()).toBe(40 * MiB)
    expect(() => spool.write(ids[1], OWNER, 0, randomBytes(CHUNK), NOW + 60_001)).toThrow(expect.objectContaining({ code: 'FILE_CHUNK' }))
    spool.write(ids[0], OWNER, 1, randomBytes(CHUNK), NOW + 60_001)
  })

  it('reserves one chunk for an empty file while it is open, and counts its copy as nothing', () => {
    const id = spool.open(OWNER, headerOf(Buffer.alloc(0)), NOW)
    expect(spool.bytes()).toBe(CHUNK)
    expect(spool.seal(id, OWNER, 'm0000001')).toEqual(headerOf(Buffer.alloc(0)))
    expect(spool.bytes()).toBe(0)
    expect(readFileSync(join(dir, 'm0000001')).length).toBe(0)
  })

  it('gives a sealed copy back chunk by chunk, and FILE_LOST for a chunk it no longer holds', () => {
    const bytes = randomBytes(CHUNK + 10)
    spool.seal(transfer(bytes), OWNER, 'm0000001')
    expect(spool.chunk('m0000001', 0).equals(chunkOf(bytes, 0))).toBe(true)
    expect(spool.chunk('m0000001', 1).equals(bytes.subarray(CHUNK))).toBe(true)
    const lost = expect.objectContaining({ code: 'FILE_LOST' })
    expect(() => spool.chunk('m0000001', 2)).toThrow(lost)
    expect(() => spool.chunk('m0000002', 0)).toThrow(lost)
    expect(() => spool.chunk('../outgoing/m0000001', 0)).toThrow(lost)
    // Cut short from outside: no longer the file sealed.
    truncateSync(join(dir, 'm0000001'), 10)
    expect(() => spool.chunk('m0000001', 0)).toThrow(lost)
    rmSync(join(dir, 'm0000001'))
    expect(spool.path('m0000001')).toBeNull()
    expect(() => spool.chunk('m0000001', 1)).toThrow(lost)
  })

  it('counts the copies an earlier spool left on disk, and forgets one dropped', () => {
    spool.seal(transfer(randomBytes(100)), OWNER, 'm0000001')
    spool.seal(transfer(randomBytes(30)), OWNER, 'm0000002')
    const again = new FileSpool(dir)
    expect(again.bytes()).toBe(130)
    again.drop('m0000001')
    expect(again.bytes()).toBe(30)
    expect(again.path('m0000001')).toBeNull()
    expect(readdirSync(dir)).toEqual(['m0000002'])
  })

  it('sweeps a transfer idle over an hour and a copy keep refuses, and keeps the rest', () => {
    const idle = transfer(randomBytes(CHUNK + 1), 1)
    const fresh = spool.open(OWNER, headerOf(randomBytes(3 * CHUNK)), NOW)
    spool.write(fresh, OWNER, 0, randomBytes(CHUNK), NOW + 10 * 60_000)
    spool.seal(transfer(randomBytes(100)), OWNER, 'm0000001')
    spool.seal(transfer(randomBytes(40)), OWNER, 'm0000002')
    expect(spool.sweep(() => true, NOW + 3_600_000)).toEqual({ count: 0, bytes: 0 })
    expect(spool.sweep((id) => id === 'm0000001', NOW + 3_600_001)).toEqual({ count: 2, bytes: CHUNK + 40 })
    expect(readdirSync(dir).sort()).toEqual([`${fresh}.part`, 'm0000001'])
    expect(() => spool.write(idle, OWNER, 1, Buffer.alloc(1), NOW + 3_600_001)).toThrow(expect.objectContaining({ code: 'FILE_CHUNK' }))
    expect(spool.bytes()).toBe(3 * CHUNK + 100)
  })

  it('sweeps a .part no transfer owns (an earlier spool\'s) once its file is idle over an hour', () => {
    transfer(randomBytes(2 * CHUNK), 1)
    const again = new FileSpool(dir)
    const written = statSync(join(dir, readdirSync(dir)[0])).mtimeMs
    expect(again.bytes()).toBe(0)
    expect(again.sweep(() => true, written + 60_000)).toEqual({ count: 0, bytes: 0 })
    expect(again.sweep(() => true, written + 3_600_001)).toEqual({ count: 1, bytes: CHUNK })
    expect(readdirSync(dir)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('keeps its folder 0700 and its files 0600', () => {
    mkdirSync(dir, { mode: 0o755 })
    const bytes = randomBytes(10)
    const id = transfer(bytes)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(join(dir, `${id}.part`)).mode & 0o777).toBe(0o600)
    spool.seal(id, OWNER, 'm0000001')
    expect(statSync(join(dir, 'm0000001')).mode & 0o777).toBe(0o600)
  })
})
