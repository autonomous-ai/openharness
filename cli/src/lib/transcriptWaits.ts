/**
 * Waits for a transcript that is not a regular file yet (not there at attach, or deleted) to be one. chokidar would
 * watch its folder instead, and on macOS closing a folder watch (FSEvents) blocks the event loop 0.5-6 s, measured
 * (#4890): the transcript watchers hand chokidar only files and wait here. One timer serves every waiting path and is
 * armed only while one waits, so an idle daemon polls nothing; each path backs off on its own.
 */
import { transcriptStat } from '../engines/kit/transcriptOpen.js'

export const WAIT_FIRST_MS = 250, WAIT_MAX_MS = 2_000, WAITS_MAX = 256

export interface TranscriptWaits {
  /** Waits for `path` to be a regular file, then calls `onPresent` once. False when 256 paths already wait (not
   *  waited, one line says so). A path already waiting keeps its schedule; its `onPresent` is the last one given. */
  wait(path: string, onPresent: () => void): boolean
  cancel(path: string): void
  /** How many paths wait now. */
  readonly waiting: number
}

export interface TranscriptWaitsDeps { isFile(path: string): Promise<boolean>; log(line: string): void }

/** Whether `path` is a regular file now, as a transcript read sees it: `transcriptStat` resolves. Any error, a refusal
 *  included, is false. */
export function isTranscriptFile(path: string): Promise<boolean> {
  return transcriptStat(path).then(() => true, () => false)
}

interface Wait { onPresent: () => void; delay: number; due: number; checking: boolean }

export function createTranscriptWaits(deps: TranscriptWaitsDeps = { isFile: isTranscriptFile, log: (line) => console.log(line) }): TranscriptWaits {
  const waits = new Map<string, Wait>()
  let timer: ReturnType<typeof setTimeout> | undefined
  // Said once a time the waits fill: a path past the bound is still read by the reconciliation's pollAll.
  let saidFull = false

  const arm = (): void => {
    if (timer) clearTimeout(timer)
    timer = undefined
    let due = Infinity
    for (const wait of waits.values()) if (!wait.checking) due = Math.min(due, wait.due)
    if (due === Infinity) return
    timer = setTimeout(fire, Math.max(0, due - Date.now()))
    timer.unref() // A wait never keeps a process alive.
  }

  const fire = (): void => {
    timer = undefined
    const now = Date.now()
    for (const [path, wait] of waits) if (!wait.checking && wait.due <= now) check(path, wait)
    arm()
  }

  const check = (path: string, wait: Wait): void => {
    wait.checking = true
    void deps.isFile(path).catch(() => false).then((file) => {
      if (waits.get(path) !== wait) return // Cancelled while the stat ran.
      if (file) {
        waits.delete(path)
        arm()
        wait.onPresent()
        return
      }
      wait.delay = Math.min(wait.delay * 2, WAIT_MAX_MS)
      wait.due = Date.now() + wait.delay
      wait.checking = false
      arm()
    })
  }

  return {
    wait(path, onPresent) {
      const known = waits.get(path)
      if (known) { known.onPresent = onPresent; return true }
      if (waits.size >= WAITS_MAX) {
        if (!saidFull) deps.log('[watch] transcript waits full · not waited')
        saidFull = true
        return false
      }
      saidFull = false
      waits.set(path, { onPresent, delay: WAIT_FIRST_MS, due: Date.now() + WAIT_FIRST_MS, checking: false })
      arm()
      return true
    },
    cancel(path) {
      if (waits.delete(path)) arm()
    },
    get waiting() { return waits.size },
  }
}

/** The process's one waiter: one timer for every transcript watcher in it. A wait is keyed by its path alone, as each path
 *  is one watcher's: the core's own engines go to its live tails or its local Watcher, never both
 *  (core/engines/liveWatcher.ts), and the other engines to their worker's Watcher (core/transcripts/attach.ts). */
export const transcriptWaits: TranscriptWaits = createTranscriptWaits()
