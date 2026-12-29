import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { KeptUploads } from './keptUploads.js'
import { PasteDrops, type DropReservation } from './pasteDropFiles.js'

const LIMIT = 500 * 1024 * 1024
const CHUNK = 256 * 1024
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 3])
const GIF = new TextEncoder().encode('GIF89a')
const CONN = 'phone-1'
const STREAM = '00000000-0000-4000-8000-000000000007'
const IN_PROGRESS = 'an upload is already in progress on this pane'
const BUSY = 'Too many files at once. Try again in a minute.'

type Payload = Record<string, unknown>

let data: string
let drops: PasteDrops
let sent: Array<{ connId: string; type: string; payload: Payload }>
let uploads: KeptUploads

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'kept-uploads-'))
  drops = new PasteDrops(data)
  sent = []
  uploads = new KeptUploads((connId, type, payload) => { sent.push({ connId, type, payload }) })
  uploads.store = drops
})

afterEach(() => {
  uploads.stop()
  drops.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(data, { recursive: true, force: true })
})

const keepBegin = (extra: Payload = {}): Payload => ({ streamId: STREAM, uploadKind: 'image', totalBytes: PNG.byteLength, keep: true, ...extra })
const begin = (payload: Payload, live = true, mayKeep = true, connId = CONN) => uploads.begin(connId, payload, live, () => mayKeep)
const chunk = (bytes: Uint8Array, seq = 0, kind = TerminalBinaryKind.imagePaste, streamId = STREAM): TerminalBinaryClear =>
  ({ kind, streamId, seq, bytes, compressed: false })
const answers = (type: string) => sent.filter((frame) => frame.type === type).map((frame) => frame.payload)
const last = () => sent.at(-1)!.payload

/** The store holds nothing reserved: all its room but the [kept] bytes on disk can be reserved, and not a byte more. */
async function nothingReserved(kept = 0) {
  const all = await drops.reserve(LIMIT - kept) as DropReservation | null
  expect(all).not.toBeNull()
  expect(await drops.reserve(1)).toBeNull()
  all!.release()
}

/** Until the store's write is through and the answer sent. */
const answered = () => vi.waitFor(() => expect(answers('terminal_paste_file_result')).toHaveLength(1))

describe('a keep upload\'s begin', () => {
  it('is taken and accepted for an owner\'s app on a live stream', async () => {
    expect(await begin(keepBegin())).toBe(true)
    expect(sent).toEqual([{ connId: CONN, type: 'terminal_chunked_upload_begin_result', payload: { streamId: STREAM, accepted: true } }])
  })

  it('with put: app is still a keep', async () => {
    expect(await begin(keepBegin({ put: 'app' }))).toBe(true)
    expect(last()).toEqual({ streamId: STREAM, accepted: true })
  })

  it('is refused KEEP_REFUSED for anyone else, and with no store', async () => {
    expect(await begin(keepBegin(), true, false)).toBe(true)
    expect(last()).toMatchObject({ streamId: STREAM, accepted: false, code: 'KEEP_REFUSED' })
    uploads.store = null
    expect(await begin(keepBegin())).toBe(true)
    expect(last()).toMatchObject({ streamId: STREAM, accepted: false, code: 'KEEP_REFUSED' })
    await nothingReserved()
  })

  it('names a stream the client does not have as the core does', async () => {
    expect(await begin(keepBegin(), false)).toBe(true)
    expect(last()).toEqual({
      streamId: STREAM, accepted: false, code: 'TERMINAL_STREAM_NOT_FOUND',
      reason: 'no live terminal stream for this pane (reopen it and try again)',
    })
  })

  it.each([
    ['an unknown kind', { uploadKind: 'video' }],
    ['no bytes', { totalBytes: 0 }],
    ['a file with no name', { uploadKind: 'file', filename: undefined }],
  ])('with %s is malformed, in the core\'s words', async (_, extra) => {
    await begin(keepBegin(extra))
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: 'malformed upload request' })
  })

  it('over the core\'s bounds is refused in its words: 8 MB a picture, 20 MB a file', async () => {
    await begin(keepBegin({ totalBytes: 9 * 1024 * 1024 }))
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: 'exceeds the 8 MB limit' })
    await begin(keepBegin({ uploadKind: 'file', filename: 'a.pdf', totalBytes: 21 * 1024 * 1024 }))
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: 'exceeds the 20 MB limit' })
    await nothingReserved()
  })

  it('with a store that can\'t be used is refused PASTE_DROPS_UNUSABLE in its own words, not as full', async () => {
    const outside = join(data, 'outside')
    mkdirSync(outside)
    const linked = join(data, 'linked')
    symlinkSync(outside, linked, 'dir')
    drops.close()
    drops = uploads.store = new PasteDrops(linked)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: false, code: 'PASTE_DROPS_UNUSABLE', reason: "The computer couldn't keep this picture." })
    await begin(keepBegin({ uploadKind: 'file', filename: 'a.pdf' }))
    expect(last()).toEqual({ streamId: STREAM, accepted: false, code: 'PASTE_DROPS_UNUSABLE', reason: "The computer couldn't keep this file." })
    expect(readdirSync(outside)).toEqual([])
  })

  it('with no room in the store is refused PASTE_DROPS_FULL before any bytes', async () => {
    const all = await drops.reserve(LIMIT) as DropReservation | null
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: false, code: 'PASTE_DROPS_FULL', reason: 'No room on the computer for this picture.' })
    expect(uploads.chunk(CONN, chunk(PNG))).toBe(false)
    await begin(keepBegin({ uploadKind: 'file', filename: 'a.pdf' }))
    expect(last()).toEqual({ streamId: STREAM, accepted: false, code: 'PASTE_DROPS_FULL', reason: 'No room on the computer for this file.' })
    all!.release()
    await nothingReserved()
  })

  it('past 64 keep uploads at once is refused PASTE_DROPS_BUSY: too many, not out of room', async () => {
    for (let i = 0; i < 64; i++) await begin(keepBegin({ streamId: `s-${i}` }))
    expect(answers('terminal_chunked_upload_begin_result').every((answer) => answer.accepted === true)).toBe(true)
    await begin(keepBegin({ streamId: 's-64' }))
    expect(last()).toEqual({ streamId: 's-64', accepted: false, code: 'PASTE_DROPS_BUSY', reason: 'Too many files at once. Try again in a minute.' })
  })
})

describe('a keep upload\'s chunks', () => {
  it('are taken in any order, a copy once, with a progress each, and a PNG is kept as .png', async () => {
    const bytes = new Uint8Array(CHUNK + 2)
    bytes.set(PNG.subarray(0, 8))
    await begin(keepBegin({ totalBytes: bytes.byteLength }))
    expect(uploads.chunk(CONN, chunk(bytes.subarray(CHUNK), 1))).toBe(true)
    expect(uploads.chunk(CONN, chunk(bytes.subarray(CHUNK), 1))).toBe(true)
    expect(uploads.chunk(CONN, chunk(bytes.subarray(0, CHUNK), 0))).toBe(true)
    expect(answers('terminal_chunked_upload_progress')).toEqual([
      { streamId: STREAM, bytesWritten: 2, totalBytes: CHUNK + 2 },
      { streamId: STREAM, bytesWritten: 2, totalBytes: CHUNK + 2 },
      { streamId: STREAM, bytesWritten: CHUNK + 2, totalBytes: CHUNK + 2 },
    ])
    await answered()
    const { path } = answers('terminal_paste_file_result')[0] as { path: string }
    expect(dirname(path)).toBe(join(data, 'kept-files'))
    expect(basename(path)).toMatch(/^picture-[0-9a-f-]{36}\.png$/)
    expect(readFileSync(path)).toEqual(Buffer.from(bytes))
    await nothingReserved(bytes.byteLength)
  })

  it('keep a JPEG as .jpg whatever its name, and a file as sent', async () => {
    await begin(keepBegin({ totalBytes: JPEG.byteLength, filename: 'shot.png' }))
    uploads.chunk(CONN, chunk(JPEG))
    await answered()
    expect(basename(answers('terminal_paste_file_result')[0].path as string)).toMatch(/\.jpg$/)
    sent = []
    await begin(keepBegin({ uploadKind: 'file', filename: 'notes.txt', totalBytes: GIF.byteLength }))
    uploads.chunk(CONN, chunk(GIF, 0, TerminalBinaryKind.pasteFile))
    await answered()
    expect(basename(answers('terminal_paste_file_result')[0].path as string)).toMatch(/^file-[0-9a-f]{8}-notes\.txt$/)
  })

  it('of a GIF picture are answered KEEP_KIND with no path, no error frame and no file', async () => {
    await begin(keepBegin({ totalBytes: GIF.byteLength }))
    uploads.chunk(CONN, chunk(GIF))
    await answered()
    expect(answers('terminal_paste_file_result')).toEqual([{ streamId: STREAM, code: 'KEEP_KIND' }])
    expect(answers('terminal_error')).toEqual([])
    expect(readdirSync(data).flatMap((name) => readdirSync(join(data, name)))).toEqual([])
    await nothingReserved()
  })

  it('that the store fails to write are answered DROP_FAILED, said by a fixed name only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await begin(keepBegin({ uploadKind: 'file', filename: 'secret-name.txt', totalBytes: 1 }))
    drops.close()
    uploads.chunk(CONN, chunk(new Uint8Array([7]), 0, TerminalBinaryKind.pasteFile))
    await answered()
    expect(answers('terminal_paste_file_result')).toEqual([{ streamId: STREAM, code: 'DROP_FAILED' }])
    expect(answers('terminal_error')).toEqual([])
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret-name|\//)
  })

  it('out of bounds end the upload with the core\'s error frame, and its room is free', async () => {
    await begin(keepBegin())
    expect(uploads.chunk(CONN, chunk(PNG, 1))).toBe(true)
    expect(last()).toEqual({ protocolVersion: 3, code: 'TERMINAL_CHUNKED_UPLOAD_INVALID', streamId: STREAM, message: 'malformed upload chunk' })
    expect(sent.at(-1)!.type).toBe('terminal_error')
    await nothingReserved()
    // More bytes than it said: the same.
    await begin(keepBegin({ totalBytes: 2 }))
    uploads.chunk(CONN, chunk(PNG))
    expect(last()).toMatchObject({ code: 'TERMINAL_CHUNKED_UPLOAD_INVALID' })
    await nothingReserved()
  })

  it('take memory only once they come: none at the begin, the upload\'s size at the first', async () => {
    const alloc = vi.spyOn(Buffer, 'alloc')
    const total = CHUNK + 2
    const ofUpload = () => alloc.mock.calls.filter(([size]) => size === total)
    await begin(keepBegin({ totalBytes: total }))
    expect(last()).toEqual({ streamId: STREAM, accepted: true })
    expect(ofUpload()).toEqual([])
    uploads.chunk(CONN, chunk(new Uint8Array(CHUNK), 0))
    uploads.chunk(CONN, chunk(new Uint8Array(CHUNK), 0))
    expect(ofUpload()).toHaveLength(1)
  })

  it('not of their place\'s size end the upload with the core\'s error frame', async () => {
    await begin(keepBegin({ totalBytes: CHUNK + 2 }))
    expect(uploads.chunk(CONN, chunk(new Uint8Array(2), 0))).toBe(true)
    expect(last()).toMatchObject({ code: 'TERMINAL_CHUNKED_UPLOAD_INVALID', message: 'malformed upload chunk' })
    await nothingReserved()
    await begin(keepBegin({ totalBytes: CHUNK + 2 }))
    expect(uploads.chunk(CONN, chunk(new Uint8Array(1), 1))).toBe(true)
    expect(last()).toMatchObject({ code: 'TERMINAL_CHUNKED_UPLOAD_INVALID' })
    await nothingReserved()
  })

  it('of another client, another stream or a non-upload kind are not taken', async () => {
    await begin(keepBegin())
    expect(uploads.chunk('phone-2', chunk(PNG))).toBe(false)
    expect(uploads.chunk(CONN, chunk(PNG, 0, TerminalBinaryKind.imagePaste, 'other'))).toBe(false)
    expect(uploads.chunk(CONN, chunk(PNG, 0, TerminalBinaryKind.input))).toBe(false)
    expect(uploads.chunk(CONN, chunk(PNG, 0, TerminalBinaryKind.paste))).toBe(false)
  })
})

describe('a keep upload ends, its room free again, once', () => {
  it.each([
    ['its cancel', () => uploads.cancel(CONN, { streamId: STREAM })],
    ['its stream closing', () => uploads.answered(CONN, 'terminal_closed', { streamId: STREAM })],
    ['its client gone', () => uploads.gone(CONN)],
    ['the gateway stopping', () => uploads.stop()],
  ])('on %s', async (_, end) => {
    await begin(keepBegin())
    end()
    end()
    await nothingReserved()
    // Taken here, its cancel never reaches the core; once it is over, the next one goes there as today.
    await begin(keepBegin())
    expect(uploads.cancel(CONN, { streamId: STREAM })).toBe(true)
    expect(uploads.cancel(CONN, { streamId: STREAM })).toBe(false)
    expect(uploads.chunk(CONN, chunk(PNG))).toBe(false)
    expect(answers('terminal_paste_file_result')).toEqual([])
  })

  it('after 60 s with no new chunk, and not while new chunks come', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    // 8 MiB, so its deadline (316 s) is not what ends it.
    const piece = new Uint8Array(CHUNK)
    await begin(keepBegin({ totalBytes: 32 * CHUNK }))
    vi.advanceTimersByTime(59_000)
    uploads.chunk(CONN, chunk(piece, 0))
    vi.advanceTimersByTime(59_000)
    expect(uploads.chunk(CONN, chunk(piece, 1))).toBe(true)
    vi.advanceTimersByTime(60_000)
    vi.useRealTimers()
    await nothingReserved()
    expect(uploads.chunk(CONN, chunk(piece, 2))).toBe(false)
  })
})

describe('a keep upload\'s time', () => {
  it('runs 60 s from its last new chunk: a copy of one already taken does not keep it on', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const bytes = new Uint8Array(CHUNK + 1)
    await begin(keepBegin({ totalBytes: bytes.byteLength }))
    uploads.chunk(CONN, chunk(bytes.subarray(0, CHUNK)))
    vi.advanceTimersByTime(30_000)
    uploads.chunk(CONN, chunk(bytes.subarray(0, CHUNK)))
    vi.advanceTimersByTime(29_000)
    uploads.chunk(CONN, chunk(bytes.subarray(0, CHUNK)))
    vi.advanceTimersByTime(1_000)
    vi.useRealTimers()
    await nothingReserved()
    expect(uploads.chunk(CONN, chunk(bytes.subarray(CHUNK), 1))).toBe(false)
  })

  it('ends at 60 s and its size at 32 KiB a second, however its chunks keep coming', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const piece = new Uint8Array(CHUNK)
    // 8 MiB: 60 s + 256 s.
    await begin(keepBegin({ totalBytes: 32 * CHUNK }))
    for (let seq = 0; seq < 6; seq++) {
      expect(uploads.chunk(CONN, chunk(piece, seq))).toBe(true)
      vi.advanceTimersByTime(seq < 5 ? 59_000 : 20_000)
    }
    // 315 s on: still under way.
    expect(uploads.chunk(CONN, chunk(piece, 6))).toBe(true)
    vi.advanceTimersByTime(1_000)
    vi.useRealTimers()
    await nothingReserved()
    expect(uploads.chunk(CONN, chunk(piece, 7))).toBe(false)
  })
})

describe('one upload a stream, whichever side takes it', () => {
  const forwarded = { streamId: STREAM, uploadKind: 'image', totalBytes: 10 }

  it('a non-keep begin goes on to the core untouched, and its chunks too', async () => {
    expect(await begin(forwarded)).toBe(false)
    expect(uploads.chunk(CONN, chunk(PNG))).toBe(false)
    expect(sent).toEqual([])
  })

  it('a keep begin while the core\'s upload runs is refused in the core\'s words', async () => {
    await begin(forwarded)
    uploads.answered(CONN, 'terminal_chunked_upload_begin_result', { streamId: STREAM, accepted: true })
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: IN_PROGRESS })
    // A second begin the core refuses does not free the upload it has.
    await begin(forwarded)
    uploads.answered(CONN, 'terminal_chunked_upload_begin_result', { streamId: STREAM, accepted: false, reason: IN_PROGRESS })
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: IN_PROGRESS })
  })

  it('a non-keep begin while a keep upload runs is answered here in the same words, not forwarded', async () => {
    await begin(keepBegin())
    expect(await begin(forwarded)).toBe(true)
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: IN_PROGRESS })
    expect(uploads.chunk(CONN, chunk(PNG))).toBe(true)
    await answered()
  })

  it.each([
    ['refused', 'terminal_chunked_upload_begin_result', { accepted: false, reason: 'exceeds the 8 MB limit' }],
    ['pasted as a picture', 'terminal_paste_image_result', { pasted: true }],
    ['pasted as a file', 'terminal_paste_file_result', { path: '/x' }],
    ['failed to paste as a file', 'terminal_error', { code: 'TERMINAL_PASTE_FILE_FAILED' }],
    ['failed to paste as a picture', 'terminal_error', { code: 'TERMINAL_PASTE_IMAGE_FAILED' }],
    ['malformed', 'terminal_error', { code: 'TERMINAL_CHUNKED_UPLOAD_INVALID' }],
    ['closed', 'terminal_closed', {}],
  ])('the core\'s upload is over once %s', async (_, type, payload) => {
    await begin(forwarded)
    uploads.answered(CONN, type, { streamId: STREAM, ...payload })
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: true })
  })

  it('the core\'s upload is over once cancelled, which still goes on to the core', async () => {
    await begin(forwarded)
    expect(uploads.cancel(CONN, { streamId: STREAM })).toBe(false)
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: true })
  })

  it('the core\'s upload is over after 60 s with no chunk passing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    await begin(forwarded)
    vi.advanceTimersByTime(59_000)
    uploads.chunk(CONN, chunk(PNG))
    vi.advanceTimersByTime(59_000)
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: IN_PROGRESS })
    vi.advanceTimersByTime(1_000)
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: true })
  })

  it('ordinary uploads, however many and however old, never refuse a keep begin', async () => {
    for (let i = 0; i < 100; i++) await begin({ ...forwarded, streamId: `g-${i}` }, true, false, 'guest-1')
    expect(sent).toEqual([])
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: true })
  })

  it('a connection has 16 uploads watched at most: past them it keeps nothing until 60 s pass with no upload unwatched', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    for (let i = 0; i <= 16; i++) await begin({ ...forwarded, streamId: `s-${i}` })
    await begin(keepBegin({ streamId: 's-16' }))
    expect(last()).toEqual({ streamId: 's-16', accepted: false, reason: IN_PROGRESS })
    // s-0's upload is no longer watched: a keep on it would take its chunks.
    await begin(keepBegin({ streamId: 's-0' }))
    expect(last()).toEqual({ streamId: 's-0', accepted: false, code: 'PASTE_DROPS_BUSY', reason: BUSY })
    await begin(keepBegin({ streamId: 'new' }))
    expect(last()).toEqual({ streamId: 'new', accepted: false, code: 'PASTE_DROPS_BUSY', reason: BUSY })
    // Its chunks still passing keep the connection's keeps off.
    vi.advanceTimersByTime(59_000)
    expect(uploads.chunk(CONN, chunk(PNG, 0, TerminalBinaryKind.imagePaste, 's-0'))).toBe(false)
    vi.advanceTimersByTime(59_000)
    await begin(keepBegin({ streamId: 's-0' }))
    expect(last()).toMatchObject({ streamId: 's-0', accepted: false, code: 'PASTE_DROPS_BUSY' })
    vi.advanceTimersByTime(1_000)
    await begin(keepBegin({ streamId: 's-0' }))
    expect(last()).toEqual({ streamId: 's-0', accepted: true })
  })

  it('a connection that leaves takes its unwatched uploads with it', async () => {
    for (let i = 0; i <= 16; i++) await begin({ ...forwarded, streamId: `s-${i}` })
    uploads.gone(CONN)
    await begin(keepBegin({ streamId: 's-0' }))
    expect(last()).toEqual({ streamId: 's-0', accepted: true })
  })

  it('watches 256 uploads in all, a stale one dropped before a new one is turned away', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    for (let c = 0; c < 16; c++) for (let i = 0; i < 16; i++) await begin({ ...forwarded, streamId: `s-${i}` }, true, false, `c-${c}`)
    vi.advanceTimersByTime(60_000)
    await begin(forwarded)
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: IN_PROGRESS })
  })

  it('past 256 watched in all, the connection whose upload was turned away keeps nothing, and others keep', async () => {
    for (let c = 0; c < 16; c++) for (let i = 0; i < 16; i++) await begin({ ...forwarded, streamId: `s-${i}` }, true, false, `c-${c}`)
    await begin(forwarded)
    await begin(keepBegin({ streamId: 'other' }))
    expect(last()).toEqual({ streamId: 'other', accepted: false, code: 'PASTE_DROPS_BUSY', reason: BUSY })
    await begin(keepBegin({ streamId: 'other' }), true, true, 'c-0')
    expect(last()).toEqual({ streamId: 'other', accepted: true })
  })

  it('another frame to the client leaves the core\'s upload on', async () => {
    await begin(forwarded)
    uploads.answered(CONN, 'terminal_error', { streamId: STREAM, code: 'TERMINAL_SCROLL_INVALID' })
    // A plain text paste's failure on the same stream is not the upload's.
    uploads.answered(CONN, 'terminal_error', { streamId: STREAM, code: 'TERMINAL_PASTE_FAILED' })
    uploads.answered(CONN, 'terminal_error', { streamId: STREAM, code: 'TERMINAL_PASTE_INVALID' })
    uploads.answered(CONN, 'terminal_chunked_upload_progress', { streamId: STREAM, bytesWritten: 1, totalBytes: 10 })
    await begin(keepBegin())
    expect(last()).toEqual({ streamId: STREAM, accepted: false, reason: IN_PROGRESS })
  })
})
