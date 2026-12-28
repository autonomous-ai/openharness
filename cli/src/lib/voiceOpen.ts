/**
 * Whether a dial's voice message is open on this computer: what an update waits for (#6367). A restart closes the dial's
 * port, and with it the message. The devices' process says so in a small file in the daemon's data folder, and the
 * updater's process reads it just before it puts a build in place: neither asks the core or the master.
 *
 * The file holds a process id and a time, never whose dial, which agent or a word. Every doubt (no file, one that cannot
 * be read, a process that is gone, a time that is over or too far off) means no message is open: an update never waits
 * for longer than one says, and in all never longer than UPDATE_WAIT_MAX_MS.
 */
import { readFileSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { isAlive } from './daemonState.js'
import { errorKind } from './log.js'
import { atomicWriteFileAsync } from './secureState.js'

/** In the daemon's data folder. One writer: the devices' process. */
export const VOICE_OPEN_FILE = 'voice-open.json'
/** Ours is under 60 bytes: anything longer is not. */
const FILE_MAX_BYTES = 1_024
/** A voice turn longer than this is a stuck dial, not a person talking. Both dials stop at 600 s on a tick after the
 *  600 s have passed, so a recording run to that stop passes 600 s by up to a tick; 15 s leaves room for it and still
 *  bounds a stuck dial. No other wait of a message is longer, so a time further off than this is not one of ours. */
export const VOICE_MAX_MS = (10 * 60 + 15) * 1_000
/** How long one update waits in all: a message of the full length and the draft made of it fit, and message after message
 *  cannot keep it out for good. */
export const UPDATE_WAIT_MAX_MS = 30 * 60_000

/** The writer. A change is noted at once and written behind the caller's back: a slow or a full disk never holds a voice. */
export class VoiceOpenFile {
  /** Until when each dial's message may be open, by the wall clock. */
  private readonly dials = new Map<object, number>()
  private changed = false
  private writing: Promise<void> | undefined

  /** Clears a file an earlier process left behind. */
  constructor(private readonly deps: { file: string; pid: number; clock(): number; log(line: string): void }) {
    this.save()
  }

  /** [dial]'s message may still be open for [forMs]; 0: it has none. */
  set(dial: object, forMs: number): void {
    if (forMs > 0) this.dials.set(dial, this.deps.clock() + Math.ceil(forMs))
    else this.dials.delete(dial)
    this.save()
  }

  /** Resolves once the last change is on disk, or was given up on. */
  async written(): Promise<void> {
    await this.writing
  }

  private save(): void {
    this.changed = true
    this.writing ??= this.write().finally(() => { this.writing = undefined })
  }

  /** One write at a time, each of what is true as it starts. */
  private async write(): Promise<void> {
    // After whoever made the change.
    await Promise.resolve()
    while (this.changed) {
      this.changed = false
      const { file, pid, log } = this.deps
      const until = Math.max(0, ...this.dials.values())
      try {
        if (until > 0) await atomicWriteFileAsync(file, `${JSON.stringify({ pid, until })}\n`, 'cache')
        else await rm(file, { force: true })
      } catch (error) {
        log(until > 0 ? `cable: an update will not wait for this voice message · ${errorKind(error)}`
          : `cable: an update may wait for a voice message that ended · ${errorKind(error)}`)
      }
    }
  }
}

/** Whether [file] says that a message is open now. */
export function voiceMessageOpen(file: string, deps: { clock?(): number; alive?(pid: number): boolean } = {}): boolean {
  let said: { pid?: unknown; until?: unknown } | null
  try {
    if (statSync(file).size > FILE_MAX_BYTES) return false
    said = JSON.parse(readFileSync(file, 'utf8')) as typeof said
  } catch {
    return false
  }
  const pid = said?.pid, until = said?.until
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || typeof until !== 'number') return false
  const left = until - (deps.clock ?? Date.now)()
  return left > 0 && left <= VOICE_MAX_MS && (deps.alive ?? isAlive)(pid)
}

/** The updater's wait: asked at each of its checks, once a build or a terminal host is ready to go in. */
export class VoiceWait {
  /** When the wait under way began, by the wall clock. */
  private since: number | undefined
  /** What was said to wait in it. */
  private readonly told = new Set<string>()
  private overdue = false

  constructor(private readonly deps: { open(): boolean; clock(): number; log(line: string): void }) {}

  /** Whether [what] (a version) waits now. */
  holds(what: string): boolean {
    const { open, clock, log } = this.deps
    if (!open()) {
      if (this.told.size > 0 && !this.overdue) log('[update] the voice message ended — going on')
      this.since = undefined
      this.told.clear()
      this.overdue = false
      return false
    }
    const now = clock()
    // A clock set back starts the wait again rather than keeping the update out for as long as it was set back.
    if (this.since === undefined || now < this.since) this.since = now
    if (now - this.since >= UPDATE_WAIT_MAX_MS) {
      if (!this.overdue) log(`[update] a voice message is still open after ${UPDATE_WAIT_MAX_MS / 60_000} min — going on`)
      this.overdue = true
      return false
    }
    if (!this.told.has(what)) log(`[update] ${what} is ready — waiting for a voice message to end`)
    this.told.add(what)
    return true
  }
}
