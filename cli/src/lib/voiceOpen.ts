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
/** A clock set back this little while a message is open leaves it open. */
export const CLOCK_SLACK_MS = 10_000
/** How long one update waits in all: a message of the full length and the draft made of it fit, and message after message
 *  cannot keep it out for good. */
export const UPDATE_WAIT_MAX_MS = 30 * 60_000
/** A wait not asked about for this long, or for three of the updater's checks if that is longer, is over: no build was
 *  ready meanwhile (no network, a withdrawn build). */
const WAIT_LAPSE_MS = 5 * 60_000
/** How long the devices' stop waits for the note's write under way: it takes a few milliseconds, and the stop has about 300 ms
 *  to spare of the 1.5 s a service gets (cable/cableSession.ts LAST_WRITE_MS). */
const CLOSE_WITHIN_MS = 100

/** The writer. A change is noted at once and written behind the caller's back: a slow or a full disk never holds a voice. */
export class VoiceOpenFile {
  /** Until when each may be open, by the wall clock: a dial's message, and the words held for busy agents. */
  private readonly open = new Map<object, number>()
  private changed = false
  private writing: Promise<void> | undefined
  private closed = false

  /** Clears a file an earlier process left behind. */
  constructor(private readonly deps: { file: string; pid: number; clock(): number; log(line: string): void }) {
    this.save()
  }

  /** What [who] (a dial's session, or its host for held words) has open may be so for [forMs] more; 0: nothing is. */
  set(who: object, forMs: number): void {
    if (forMs > 0) this.open.set(who, this.deps.clock() + Math.ceil(forMs))
    else this.open.delete(who)
    this.save()
  }

  /** The devices stop: what is told from here on is not written, and what was is waited for, CLOSE_WITHIN_MS at most, so that
   *  nothing is written after them. */
  async close(): Promise<void> {
    this.closed = true
    if (!this.writing) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<true>((resolve) => { timer = setTimeout(() => resolve(true), CLOSE_WITHIN_MS) })
    if (await Promise.race([this.writing, late])) {
      this.changed = false
      this.deps.log(`cable: the voice message note was not written within ${CLOSE_WITHIN_MS} ms · stopping without it`)
    }
    clearTimeout(timer)
  }

  /** Resolves once the last change is on disk, or was given up on. */
  async written(): Promise<void> {
    await this.writing
  }

  private save(): void {
    if (this.closed) return
    this.changed = true
    this.writing ??= this.write()
  }

  /** One write at a time, each of what is true as it starts. */
  private async write(): Promise<void> {
    // After whoever made the change.
    await Promise.resolve()
    while (this.changed) {
      this.changed = false
      const { file, pid, log } = this.deps
      const until = Math.max(0, ...this.open.values())
      try {
        if (until > 0) await atomicWriteFileAsync(file, `${JSON.stringify({ pid, until })}\n`, 'cache')
        else await rm(file, { force: true })
      } catch (error) {
        log(until > 0 ? `cable: an update will not wait for this voice message · ${errorKind(error)}`
          : `cable: an update may wait for a voice message that ended · ${errorKind(error)}`)
      }
    }
    // In the same turn as the look above: a change told from here on starts a write of its own.
    this.writing = undefined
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
  return left > 0 && left <= VOICE_MAX_MS + CLOCK_SLACK_MS && (deps.alive ?? isAlive)(pid)
}

/** The updater's wait: asked at each of its checks, once a build or a terminal host is ready to go in. */
export class VoiceWait {
  /** When the wait under way began, by the wall clock. */
  private since: number | undefined
  /** What was said to wait in it. */
  private readonly told = new Set<string>()
  private overdue = false
  private askedAt = 0

  /** [everyMs]: how often the updater checks. */
  constructor(private readonly deps: { open(): boolean; clock(): number; log(line: string): void; everyMs: number }) {}

  /** Whether [what] (a version) waits now. */
  holds(what: string): boolean {
    const { open, clock, log, everyMs } = this.deps
    if (!open()) {
      if (this.told.size > 0 && !this.overdue) log('[update] the voice message ended — going on')
      this.over()
      return false
    }
    const now = clock()
    // A clock set back starts the wait again rather than keeping the update out for as long as it was set back.
    if (now < this.askedAt || now - this.askedAt > Math.max(WAIT_LAPSE_MS, 3 * everyMs)) this.over()
    this.askedAt = now
    this.since ??= now
    if (now - this.since >= UPDATE_WAIT_MAX_MS) {
      if (!this.overdue) log(`[update] a voice message is still open after ${UPDATE_WAIT_MAX_MS / 60_000} min — going on`)
      this.overdue = true
      return false
    }
    if (!this.told.has(what)) log(`[update] ${what} is ready — waiting for a voice message to end`)
    this.told.add(what)
    return true
  }
  private over(): void {
    this.since = undefined
    this.told.clear()
    this.overdue = false
  }
}
