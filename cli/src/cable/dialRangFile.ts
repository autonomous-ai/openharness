// Which Harness pane request rang on which dial, kept on disk so a restart of the daemon gives a dial that already rang
// for an open permission or question its card back with no second ring (#6157). Beside dial-needs.json (needsFile.ts)
// in the daemon's data folder. One writer: the devices' process. Nothing of what was asked and no machine or agent
// name: a digest of the dial's mac, a digest of the request's id, and the time.
import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync } from 'node:fs'
import { errorKind } from '../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../lib/secureState.js'

export const DIAL_RANG_FILE = 'dial-rang.json'
/** 256 entries at their widest are 19,473 B: anything larger is not ours. */
export const DIAL_RANG_MAX_BYTES = 24 * 1024
/** Past them a dial's oldest goes: more open requests than a dial shows at once. */
const PER_DIAL = 64
/** Past them the oldest of any dial goes: four dials' worth. */
const KEPT = 256
/** An entry older is dropped: no request stays open longer. So is one of a time still to come (a clock set back),
 *  which would never grow older than this. */
const KEPT_MS = 7 * 24 * 3_600_000
/** How long an entry of the file waits for its request to be asked again once this computer's agents are known. */
const BACK_MS = 2 * 60_000
/** Changes that come close together (a ring on two dials, a close and the next ring) are one write. */
const WRITE_MS = 1_000
const DIGEST = /^[0-9a-f]{16}$/
/** 13 digits: the wall clock's ms until the year 2286. */
const AT_MAX = 10 ** 13

export interface DialRangFileDeps {
  file: string
  /** Runs [run] after [ms]; answers its cancel. */
  after(ms: number, run: () => void): () => void
  /** The wall clock in ms: an entry's age is told by it. */
  clock(): number
  log(line: string): void
}

/** What a dial's session and the fleet use. [mac]: the dial's hello.mac; '' keys nothing. [id]: the request's id. */
export interface DialRang {
  /** Whether [id] rang on that dial and was heard there, in this run or the last. */
  knows(mac: string, id: string): boolean
  /** [id] rang on that dial, and the dial answered after it. */
  rang(mac: string, id: string): void
  /** The core asks [id] (again): an entry of the last run for it stays. */
  open(id: string): void
  /** [id] closed: it goes on every dial. */
  closed(id: string): void
}

interface Entry { dial: string; request: string; at: number }

/** Why a file is dropped: one fixed word, never the path or what the file says. */
type Dropped = 'long' | 'json' | 'version' | 'shape' | 'unreadable'

/** The reader's and the writer's one check, so an entry written is an entry read back. */
const isEntry = (entry: unknown): entry is Entry => {
  if (typeof entry !== 'object' || entry === null) return false
  const { dial, request, at } = entry as Record<string, unknown>
  return typeof dial === 'string' && DIGEST.test(dial) && typeof request === 'string' && DIGEST.test(request)
    && typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 && at < AT_MAX
}

/** What the file keeps of a mac or an id: the first 16 hex of their SHA-256. */
const digestOf = (what: string): string => createHash('sha256').update(what).digest('hex').slice(0, 16)
const keyOf = (dial: string, request: string): string => `${dial}:${request}`

/** The file's entries, as they are written there; none when there is no file; or the word that says why it is dropped
 *  whole. */
const read = (file: string): unknown[] | Dropped => {
  let text: string
  try {
    const fd = openSync(file, 'r')
    try {
      // One byte past the limit tells a file at the limit from a longer one.
      const buffer = Buffer.alloc(DIAL_RANG_MAX_BYTES + 1)
      const length = readSync(fd, buffer, 0, buffer.length, 0)
      if (length > DIAL_RANG_MAX_BYTES) return 'long'
      text = buffer.toString('utf8', 0, length)
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : 'unreadable'
  }
  let parsed: Record<string, unknown>
  try {
    parsed = jsonObject(text)
  } catch {
    return 'json'
  }
  if (parsed.v !== 1) return 'version'
  return Array.isArray(parsed.rows) ? parsed.rows : 'shape'
}

const textOf = (rows: readonly Entry[]): string => `${JSON.stringify({ v: 1, rows })}\n`

export class DialRangFile implements DialRang {
  /** Every entry, oldest first: a ring again moves one to the end. */
  private readonly entries = new Map<string, Entry>()
  /** The keys of the file's entries whose request the core has not asked again since the start. */
  private readonly waiting = new Set<string>()
  private cancel: (() => void) | undefined
  /** The wait of the entries not asked again, once the agents are known. */
  private expiry: (() => void) | undefined
  /** The agents were known once (known). */
  private agentsKnown = false
  private stopped = false
  /** The file could not be read (EACCES, EMFILE): it may hold good entries, so this run writes nothing over it. */
  private unread = false

  constructor(private readonly deps: DialRangFileDeps) {}

  /** Reads the file once, at the start. A file that cannot be trusted is dropped whole, and an entry alone, each in one
   *  line: in doubt the dial rings. One that cannot be read is kept, and not written over: nothing in it may stop the
   *  devices' process from starting, so this never throws. */
  load(): void {
    let rows = read(this.deps.file)
    // One that cannot be read or parsed goes to the shared reader, which tries again and sets aside one it cannot
    // parse, so the next write cannot replace it unseen. The bounded read stays first: it keeps a large file from
    // being read whole.
    // One set aside is still said, as a file dropped: the dial rings for what it held.
    if (rows === 'json' || rows === 'unreadable') {
      const again = readState(this.deps.file, 'cache', jsonObject)
      rows = again.state === 'ok' ? read(this.deps.file) : again.state === 'unreadable' ? 'unreadable' : rows === 'json' ? 'json' : []
    }
    if (rows === 'unreadable') {
      this.unread = true
      return
    }
    if (!Array.isArray(rows)) {
      this.deps.log(`[device] rang · file dropped · ${rows}`)
      return
    }
    const now = this.deps.clock()
    const kept: Entry[] = []
    const seen = new Set<string>()
    let bad = false
    for (const row of rows) {
      const key = isEntry(row) ? keyOf(row.dial, row.request) : undefined
      if (key === undefined || seen.has(key)) {
        bad = true
        continue
      }
      seen.add(key)
      const entry = row as Entry
      if (entry.at <= now && now - entry.at <= KEPT_MS) kept.push({ dial: entry.dial, request: entry.request, at: entry.at })
    }
    if (bad) this.deps.log('[device] rang · entry dropped · shape')
    // Stable: entries of one time keep the file's order.
    for (const entry of kept.sort((a, b) => a.at - b.at)) {
      const key = keyOf(entry.dial, entry.request)
      this.entries.set(key, entry)
      this.waiting.add(key)
    }
    this.trim()
  }

  knows(mac: string, id: string): boolean {
    return mac !== '' && this.entries.has(keyOf(digestOf(mac), digestOf(id)))
  }

  rang(mac: string, id: string): void {
    if (mac === '') return
    const key = keyOf(digestOf(mac), digestOf(id))
    const entry = { dial: digestOf(mac), request: digestOf(id), at: this.deps.clock() }
    this.entries.delete(key)
    this.waiting.delete(key)
    this.entries.set(key, entry)
    this.trim()
    this.changed()
  }

  open(id: string): void {
    if (this.waiting.size === 0) return
    const request = digestOf(id)
    for (const key of this.waiting) if (this.entries.get(key)?.request === request) this.waiting.delete(key)
  }

  closed(id: string): void {
    const request = digestOf(id)
    let changed = false
    for (const [key, entry] of this.entries) {
      if (entry.request !== request) continue
      this.entries.delete(key)
      this.waiting.delete(key)
      changed = true
    }
    if (changed) this.changed()
  }

  /** This computer's agents are known: an entry whose request is not asked again BACK_MS later goes. Once, from the
   *  first: a later one would keep an entry no request came back for. Not from the start: before it nothing could have
   *  been asked again. */
  known(): void {
    if (this.agentsKnown || this.stopped) return
    this.agentsKnown = true
    this.expiry = this.deps.after(BACK_MS, () => {
      this.expiry = undefined
      if (this.waiting.size === 0) return
      for (const key of this.waiting) this.entries.delete(key)
      this.waiting.clear()
      this.changed()
    })
  }

  /** The devices' process stops: what waits is written now, and nothing after, so the stop's own endings leave the
   *  file as it was. */
  close(): void {
    this.expiry?.()
    this.expiry = undefined
    const waiting = this.cancel
    this.cancel = undefined
    this.stopped = true
    if (!waiting) return
    waiting()
    this.write()
  }

  /** PER_DIAL a dial and KEPT in all, the newest. */
  private trim(): void {
    const perDial = new Map<string, number>()
    let total = 0
    for (const [key, entry] of [...this.entries].reverse()) {
      const count = (perDial.get(entry.dial) ?? 0) + 1
      perDial.set(entry.dial, count)
      if (count > PER_DIAL || total >= KEPT) {
        this.entries.delete(key)
        this.waiting.delete(key)
      } else {
        total++
      }
    }
  }

  /** The entries changed: they are written once WRITE_MS has passed, as they are then. */
  private changed(): void {
    if (this.cancel || this.stopped) return
    this.cancel = this.deps.after(WRITE_MS, () => {
      this.cancel = undefined
      this.write()
    })
  }

  private write(): void {
    if (this.unread) return
    const now = this.deps.clock()
    for (const [key, { at }] of this.entries) {
      if (at > now || now - at > KEPT_MS) {
        this.entries.delete(key)
        this.waiting.delete(key)
      }
    }
    try {
      atomicWriteFile(this.deps.file, textOf([...this.entries.values()]), 'cache')
    } catch (error) {
      // Its kind, never the message, which names the path. Memory stays the truth; the next change tries again.
      this.deps.log(`[device] rang · not saved · ${errorKind(error)}`)
    }
  }
}
