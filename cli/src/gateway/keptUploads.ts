/**
 * A phone's `keep: true` uploads (#6162): taken here, kept in the store and answered with their path, so the core never
 * sees their bytes. Every other upload goes on to the core as today; this only watches it, so that a stream has one upload
 * at a time whichever side takes it, and no chunk reaches the wrong side. The frames and words are the core's own
 * (lib/terminalStreamManager.ts `beginChunkedUpload`, `receiveUploadChunk`): an app hears the same answers whoever answers.
 */
import { errorKind } from '../lib/log.js'
import {
  TerminalBinaryKind,
  TERMINAL_LOCAL_IMAGE_PASTE_MAX_PAYLOAD_BYTES,
  TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES,
  type TerminalBinaryClear,
} from '../lib/terminalBinary.js'
import { KeepKindError, type DropReservation, type PasteDrops } from './pasteDropFiles.js'

/** The core's chunk and terminal protocol (terminalStreamManager.ts `UPLOAD_CHUNK_BYTES`, `PROTOCOL_VERSION`), held here
 *  rather than imported: that module would load the core's terminal into the gateway. */
const UPLOAD_CHUNK_BYTES = 256 * 1024
const TERMINAL_PROTOCOL_VERSION = 3
/** Keep uploads at once: an account's phones, each with a few panes, with room. */
const UPLOADS_MAX = 64
/** Ordinary uploads watched for one connection, and in all. Past them a watch is not kept: the core still refuses a
 *  second upload on its side, and that connection keeps nothing while its unwatched upload may still be sending. */
const WATCHED_PER_CONNECTION = 16
const WATCHED_MAX = 256
/** An upload that hears nothing for this long is over: its room goes back, and the stream may take another. */
const IDLE_MS = 60_000
/** And a keep upload is over at 60 s and its size at this pace, however its chunks keep coming: 6 minutes for a picture
 *  of 8 MB, 12 for a file of 20. */
const SLOW_BYTES_PER_SECOND = 32 * 1024
const IN_PROGRESS = 'an upload is already in progress on this pane'
const BEGIN_RESULT = 'terminal_chunked_upload_begin_result'
const PASTE_FILE_RESULT = 'terminal_paste_file_result'
/** The core's failures of an upload; a plain text paste's (`TERMINAL_PASTE_FAILED`) on the same stream is not one. */
const UPLOAD_FAILURES: ReadonlySet<string> = new Set(['TERMINAL_PASTE_IMAGE_FAILED', 'TERMINAL_PASTE_FILE_FAILED', 'TERMINAL_CHUNKED_UPLOAD_INVALID'])

type Payload = Record<string, unknown>
type UploadKind = TerminalBinaryKind.imagePaste | TerminalBinaryKind.pasteFile

interface Kept {
  connId: string
  streamId: string
  kind: UploadKind
  filename?: string
  totalBytes: number
  expectedChunks: number
  /** Which chunks came, by seq. */
  taken: Uint8Array
  /** The reserved room, held once from the first chunk: each chunk is copied into its place, and the store writes it as
   *  it is. */
  bytes: Buffer | null
  received: number
  reservation: DropReservation | null
  deadline: number
  timer?: NodeJS.Timeout
}

/** An upload the core takes: watched from its begin until the core's answer ends it. */
interface Forwarded {
  /** When its begin or a chunk last passed. */
  at: number
  accepted: boolean
}

export class KeptUploads {
  /** Where kept files go; none (a gateway in the core's process, a test) refuses every keep. */
  store: PasteDrops | null = null
  private readonly kept = new Map<string, Kept>()
  /** By connection, then stream. */
  private readonly watched = new Map<string, Map<string, Forwarded>>()
  private watching = 0
  /** Connections with an ordinary upload no watch holds, by when its begin or a chunk last passed: a keep begin from one
   *  could be taking that upload's chunks. As many as watches at most. */
  private readonly unwatched = new Map<string, number>()

  constructor(private readonly send: (connId: string, type: string, payload: Payload) => void) {}

  /** A client's begin. True when it was answered here; false when it goes on to the core untouched. */
  async begin(connId: string, payload: Payload, live: boolean, mayKeep: () => boolean): Promise<boolean> {
    const streamId = typeof payload.streamId === 'string' ? payload.streamId : undefined
    const key = keyOf(connId, streamId ?? '')
    const kept = this.kept.get(key)
    const current = kept ?? this.watch(connId, streamId ?? '')
    const refuse = (reason: string, code?: string): true => {
      this.send(connId, BEGIN_RESULT, { streamId, accepted: false, ...(code ? { code } : {}), reason })
      return true
    }
    if (payload.keep !== true) {
      if (kept) return refuse(IN_PROGRESS)
      if (live && streamId && !current) this.forwarded(connId, streamId)
      return false
    }
    if (!this.store || !mayKeep()) return refuse('this app may not keep files on this computer', 'KEEP_REFUSED')
    if (!live || !streamId) return refuse('no live terminal stream for this pane (reopen it and try again)', 'TERMINAL_STREAM_NOT_FOUND')
    const kind = payload.uploadKind === 'image' ? TerminalBinaryKind.imagePaste : payload.uploadKind === 'file' ? TerminalBinaryKind.pasteFile : null
    const totalBytes = Number(payload.totalBytes)
    const filename = typeof payload.filename === 'string' ? payload.filename : undefined
    if (!kind || !Number.isSafeInteger(totalBytes) || totalBytes <= 0 || (kind === TerminalBinaryKind.pasteFile && !filename)) {
      return refuse('malformed upload request')
    }
    if (current) return refuse(IN_PROGRESS)
    const ceiling = kind === TerminalBinaryKind.imagePaste ? TERMINAL_LOCAL_IMAGE_PASTE_MAX_PAYLOAD_BYTES : TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES
    if (totalBytes > ceiling) return refuse(`exceeds the ${Math.floor(ceiling / (1024 * 1024))} MB limit`)
    const full = (): true => refuse(`No room on the computer for this ${kind === TerminalBinaryKind.imagePaste ? 'picture' : 'file'}.`, 'PASTE_DROPS_FULL')
    if (this.kept.size >= UPLOADS_MAX || this.unwatchedSince(connId)) return refuse('Too many files at once. Try again in a minute.', 'PASTE_DROPS_BUSY')
    // Held before the store is asked, so a second begin meanwhile finds the stream busy.
    const expectedChunks = Math.ceil(totalBytes / UPLOAD_CHUNK_BYTES)
    const upload: Kept = {
      connId, streamId, kind, filename, totalBytes, expectedChunks, taken: new Uint8Array(expectedChunks), bytes: null, received: 0,
      reservation: null, deadline: Date.now() + IDLE_MS + Math.ceil(totalBytes / SLOW_BYTES_PER_SECOND * 1000),
    }
    this.arm(key, upload)
    this.kept.set(key, upload)
    const reservation = await this.store.reserve(totalBytes)
    // Cancelled, closed or gone while the store made room: nobody waits for an answer.
    if (this.kept.get(key) !== upload) { if (reservation !== 'unusable') reservation?.release(); return true }
    if (reservation === 'unusable') {
      this.end(key, upload)
      return refuse(`The computer couldn't keep this ${kind === TerminalBinaryKind.imagePaste ? 'picture' : 'file'}.`, 'PASTE_DROPS_UNUSABLE')
    }
    if (!reservation) { this.end(key, upload); return full() }
    upload.reservation = reservation
    this.send(connId, BEGIN_RESULT, { streamId, accepted: true })
    return true
  }

  /** A client's upload bytes. True when they were a keep upload's, taken here; false when they go on to the core. */
  chunk(connId: string, clear: TerminalBinaryClear): boolean {
    if (clear.kind !== TerminalBinaryKind.imagePaste && clear.kind !== TerminalBinaryKind.pasteFile) return false
    const key = keyOf(connId, clear.streamId)
    const upload = this.kept.get(key)
    if (!upload) {
      const watched = this.watched.get(connId)?.get(clear.streamId)
      if (watched) watched.at = Date.now()
      else if (this.unwatched.has(connId)) this.unwatched.set(connId, Date.now())
      return false
    }
    // Before its acceptance, or of the other kind: a stray, as the core treats one, but never the core's.
    if (!upload.reservation || upload.kind !== clear.kind) return true
    const { seq, bytes } = clear
    // Every chunk but the last is a whole one, as the apps cut them: so the places fill the room exactly.
    const last = seq === upload.expectedChunks - 1
    const size = last ? upload.totalBytes - seq * UPLOAD_CHUNK_BYTES : UPLOAD_CHUNK_BYTES
    if (!Number.isSafeInteger(seq) || seq < 0 || seq >= upload.expectedChunks || bytes.length !== size) {
      this.end(key, upload)
      this.send(connId, 'terminal_error', {
        protocolVersion: TERMINAL_PROTOCOL_VERSION, code: 'TERMINAL_CHUNKED_UPLOAD_INVALID', streamId: upload.streamId, message: 'malformed upload chunk',
      })
      return true
    }
    // A copy of a chunk already taken is answered, as the core answers it, but does not keep the upload on.
    if (!upload.taken[seq]) {
      upload.taken[seq] = 1
      upload.bytes ??= Buffer.alloc(upload.totalBytes)
      upload.bytes.set(bytes, seq * UPLOAD_CHUNK_BYTES)
      upload.received += size
      this.arm(key, upload)
    }
    this.send(connId, 'terminal_chunked_upload_progress', { streamId: upload.streamId, bytesWritten: upload.received, totalBytes: upload.totalBytes })
    if (upload.received < upload.totalBytes) return true
    // Whole: the stream is free for the next while the store writes this one.
    const reservation = upload.reservation
    upload.reservation = null
    this.end(key, upload)
    void this.keep(upload, reservation)
    return true
  }

  /** A client's cancel. True when it ended a keep upload; false when it goes on to the core. */
  cancel(connId: string, payload: Payload): boolean {
    const streamId = typeof payload.streamId === 'string' ? payload.streamId : ''
    const key = keyOf(connId, streamId)
    const upload = this.kept.get(key)
    if (upload) this.end(key, upload)
    else this.unwatch(connId, streamId)
    return !!upload
  }

  /** A frame the core sends a client: the answers that end its upload, and a stream that closed. */
  answered(connId: string, type: string, payload: Payload): void {
    const over = type === 'terminal_closed' || type === 'terminal_paste_image_result' || type === PASTE_FILE_RESULT
    const begin = type === BEGIN_RESULT
    const failed = type === 'terminal_error' && typeof payload.code === 'string' && UPLOAD_FAILURES.has(payload.code)
    if (!over && !begin && !failed) return
    const streamId = typeof payload.streamId === 'string' ? payload.streamId : ''
    const key = keyOf(connId, streamId)
    const upload = this.kept.get(key)
    if (upload) {
      if (type === 'terminal_closed') this.end(key, upload)
      return
    }
    const watched = this.watch(connId, streamId)
    if (!watched) return
    // A refusal of a second begin leaves the upload the core already took.
    if (begin && payload.accepted === true) watched.accepted = true
    else if (!begin || !watched.accepted) this.unwatch(connId, streamId)
  }

  /** A client gone: its uploads with it. */
  gone(connId: string): void {
    for (const [key, upload] of this.kept) if (upload.connId === connId) this.end(key, upload)
    this.watching -= this.watched.get(connId)?.size ?? 0
    this.watched.delete(connId)
    this.unwatched.delete(connId)
  }

  /** The gateway stopping, or every client gone with its link. */
  stop(): void {
    for (const [key, upload] of this.kept) this.end(key, upload)
    this.watched.clear()
    this.watching = 0
    this.unwatched.clear()
  }

  /** A stream's watch, unless 60 s passed with nothing from it: then it is over, and dropped. */
  private watch(connId: string, streamId: string): Forwarded | undefined {
    const watched = this.watched.get(connId)?.get(streamId)
    if (watched && Date.now() - watched.at >= IDLE_MS) {
      this.unwatch(connId, streamId)
      return undefined
    }
    return watched
  }

  private unwatch(connId: string, streamId: string): void {
    const streams = this.watched.get(connId)
    if (!streams?.delete(streamId)) return
    this.watching--
    if (streams.size === 0) this.watched.delete(connId)
  }

  /** Stale watches go before the bounds are read: the connection's oldest past its 16; none past 256 in all. */
  private forwarded(connId: string, streamId: string): void {
    const stale = (id: string) => { for (const stream of [...this.watched.get(id)?.keys() ?? []]) this.watch(id, stream) }
    stale(connId)
    const own = this.watched.get(connId)
    if (own && own.size >= WATCHED_PER_CONNECTION) {
      this.unwatch(connId, own.keys().next().value!)
      this.markUnwatched(connId)
    }
    if (this.watching >= WATCHED_MAX) for (const id of [...this.watched.keys()]) stale(id)
    if (this.watching >= WATCHED_MAX) { this.markUnwatched(connId); return }
    let streams = this.watched.get(connId)
    if (!streams) { streams = new Map(); this.watched.set(connId, streams) }
    streams.set(streamId, { at: Date.now(), accepted: false })
    this.watching++
  }

  /** Whether [connId] had an ordinary upload no watch holds pass within 60 s; an older mark is dropped. */
  private unwatchedSince(connId: string): boolean {
    const at = this.unwatched.get(connId)
    if (at === undefined) return false
    if (Date.now() - at < IDLE_MS) return true
    this.unwatched.delete(connId)
    return false
  }

  private markUnwatched(connId: string): void {
    this.unwatched.delete(connId)
    if (this.unwatched.size >= WATCHED_MAX) for (const id of [...this.unwatched.keys()]) this.unwatchedSince(id)
    // Still full of live marks: the oldest goes, which leaves the core's own check standing for it.
    if (this.unwatched.size >= WATCHED_MAX) this.unwatched.delete(this.unwatched.keys().next().value!)
    this.unwatched.set(connId, Date.now())
  }

  /** 60 s from now, or the upload's deadline if that comes first. */
  private arm(key: string, upload: Kept): void {
    clearTimeout(upload.timer)
    upload.timer = setTimeout(() => this.end(key, upload), Math.min(IDLE_MS, upload.deadline - Date.now()))
    upload.timer.unref()
  }

  private end(key: string, upload: Kept): void {
    if (this.kept.get(key) !== upload) return
    this.kept.delete(key)
    clearTimeout(upload.timer)
    upload.reservation?.release()
  }

  /** After the last byte the answer is always the file's result, a path or a code, never an error frame. */
  private async keep(upload: Kept, reservation: DropReservation): Promise<void> {
    const bytes = upload.bytes!
    upload.bytes = null
    try {
      const path = await reservation.write(upload.kind === TerminalBinaryKind.imagePaste ? 'picture' : 'file', bytes, upload.filename)
      this.send(upload.connId, PASTE_FILE_RESULT, { streamId: upload.streamId, path })
    } catch (error) {
      const kind = error instanceof KeepKindError
      if (!kind) console.warn('[kept-files] keep failed', errorKind(error))
      this.send(upload.connId, PASTE_FILE_RESULT, { streamId: upload.streamId, code: kind ? 'KEEP_KIND' : 'DROP_FAILED' })
    }
  }
}

const keyOf = (connId: string, streamId: string): string => connId + '\0' + streamId
