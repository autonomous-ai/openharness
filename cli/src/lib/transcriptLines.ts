/**
 * A transcript read line by line from a byte offset, never more than one line in memory, the lines a caller
 * names by their first bytes dropped before they are decoded. Engine-neutral: moved out of lib/transcriptReader.ts,
 * which re-exports it, so the adoption readers that only stream lines load none of the engines' normalizers that
 * file holds for search.
 */
import { openTranscript } from '../engines/kit/transcriptOpen.js'

/** How much of a line is read before deciding whether to skip it. */
const HEAD_BYTES = 1024
/** A longer line is not a prompt or an answer anyone wrote; it is dropped unread. */
const MAX_LINE_BYTES = 16 * 1024 * 1024
const CHUNK_BYTES = 1024 * 1024

export interface LineVisit {
  text: string
  /** Byte offset of the line's first byte. */
  offset: number
}

/** Where the bytes come from in place of the file itself: the caller's own, which paces or unpacks them, and closes it. */
export interface LineSource {
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
}

/**
 * Calls `visit` for every complete line from `start`, and resolves with the offset just past the last
 * complete line. A final line without its newline is left for the next pass: the engine may still be
 * writing it. `visit` may return a promise to pace the reader.
 */
export async function forEachLine(
  path: string,
  start: number,
  visit: (line: LineVisit) => void | Promise<void>,
  options: { skip?: ((head: string) => boolean) | null; shouldStop?: () => boolean; handle?: LineSource; end?: number } = {},
): Promise<{ end: number }> {
  const own = options.handle ? null : await openTranscript(path), handle = options.handle ?? own!
  try {
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
    let position = start
    let lineStart = start
    let parts: Buffer[] = []
    let length = 0
    let decided = false
    let dropping = false
    for (;;) {
      if (options.shouldStop?.()) return { end: lineStart }
      const count = Math.min(CHUNK_BYTES, Math.max(0, (options.end ?? Infinity) - position))
      if (!count) return { end: lineStart }
      const { bytesRead } = await handle.read(buffer, 0, count, position)
      if (bytesRead === 0) return { end: lineStart }
      let cursor = 0
      while (cursor < bytesRead) {
        const newline = buffer.indexOf(10, cursor)
        const stop = newline === -1 || newline >= bytesRead ? bytesRead : newline
        if (!dropping) {
          const piece = buffer.subarray(cursor, stop)
          if (length + piece.length > MAX_LINE_BYTES) {
            dropping = true
            parts = []
            length = 0
          } else {
            // Before the line is copied: most of a transcript's bytes are in long ones that are dropped.
            if (!decided && options.skip && (length + piece.length >= HEAD_BYTES || stop < bytesRead)) {
              decided = true
              dropping = options.skip(Buffer.concat([...parts, piece.subarray(0, HEAD_BYTES)]).toString('utf8', 0, HEAD_BYTES))
            }
            if (dropping) {
              parts = []
              length = 0
            } else {
              parts.push(Buffer.from(piece))
              length += piece.length
            }
          }
        }
        if (stop === bytesRead) break
        // A complete line.
        if (!dropping && length > 0) {
          const text = Buffer.concat(parts, length).toString('utf8')
          await visit({ text, offset: lineStart })
        }
        lineStart = position + stop + 1
        parts = []
        length = 0
        decided = false
        dropping = false
        cursor = stop + 1
      }
      position += bytesRead
    }
  } finally {
    await own?.close()
  }
}
