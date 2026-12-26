import type { AskedCall, AskedStanding } from '../facets/questionControl.js'
import { openTranscript } from './transcriptOpen.js'

/** The record's end that is read: a call's result past it proves nothing, and the answer goes as if it wasn't there. */
const WINDOW_BYTES = 256 * 1024
/** An answer waits no longer for its record. */
const READ_MS = 250

/** The last [WINDOW_BYTES] of a transcript, by its whole lines. */
async function lastLines(path: string): Promise<string[]> {
  const handle = await openTranscript(path)
  try {
    const { size } = await handle.stat()
    const from = Math.max(0, size - WINDOW_BYTES)
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - from), 0, size - from, from)
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n')
    return from > 0 ? lines.slice(1) : lines
  } finally { await handle.close() }
}

/** What a line of an engine's record says of a call: it starts there, it is over there (its result, or its turn's end). */
export type CallRecord = (line: string, call: string) => 'start' | 'end' | undefined

/**
 * Whether the call an answer is for still stands, by the engine's own record (#6255): over by an end after its start. The
 * last start of that id, as an earlier one is another call's. A start past the window: from the first line that names the
 * call. A record that is missing, slow or behind doesn't tell.
 */
export async function askedStanding({ transcriptPath, call }: AskedCall, tells: CallRecord, read = lastLines): Promise<AskedStanding> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const lines = await Promise.race([read(transcriptPath),
      new Promise<string[]>((resolve) => { timer = setTimeout(resolve, READ_MS, []) })])
    const named = JSON.stringify(call), first = lines.findIndex((line) => line.includes(named))
    if (first < 0) return 'unknown'
    const start = lines.findLastIndex((line) => tells(line, call) === 'start')
    return lines.slice(start < 0 ? first : start).some((line) => tells(line, call) === 'end') ? 'over' : 'open'
  } catch { return 'unknown' }
  finally { clearTimeout(timer) }
}
