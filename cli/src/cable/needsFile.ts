// The first time of each open pane question or dialog, quota stop and account's limit of Needs you, kept on disk so a restart of the
// daemon tells such a row's age from when it was first seen, not from the restart (#5735). A wait and a stopped turn keep
// none, as nothing tells them again after a restart (needs.ts NeedsDeps.times). A card keeps its own in
// dial-notices.json (noticeFile.ts), beside this file in the daemon's data folder. One writer: the devices' process.
// Nothing of what a row says: its kind and owner, a digest, and the time.
import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync } from 'node:fs'
import { errorKind } from '../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../lib/secureState.js'

export const NEEDS_FILE = 'dial-needs.json'
/** NEEDS_KEPT entries at their widest (a key of 49 characters, a time of 13 digits) are 20,561 B: anything larger is not
 *  ours. */
export const NEEDS_FILE_MAX_BYTES = 24 * 1024
/** Past them the oldest by its first time goes: a pane question or dialog, a quota stop and a limit for each of 64 agents. */
const NEEDS_KEPT = 192
/** An entry older at the start is dropped: the file keeps the rows of the last days. So is one of a time still to come
 *  (a clock set back), which would never grow older than this. */
const KEPT_MS = 7 * 24 * 3_600_000
/** How long an entry of the file waits for its row once this computer's agents are known (known). */
const BACK_MS = 2 * 60_000
/** Changes that come close together (a row closed and the next opened) are one write. */
const WRITE_MS = 1_000
/** A row's kind and its owner, its agent: `q` a pane question or dialog, `u` a quota stop, `c` an account's limit (#5661). An owner the dial keeps
 *  (needs.ts AGENT_MAX, 47 bytes), in printable ASCII but a space, a quote and a backslash, which JSON writes byte for
 *  byte, so NEEDS_KEPT entries are within the file's bytes. Agent ids are UUIDs; a row of another owner keeps no time. */
const KEY = /^[cqu]:[!#-[\]-~]{1,47}$/
const DIGEST = /^[0-9a-f]{16}$/
/** 13 digits: the wall clock's ms until the year 2286. */
const AT_MAX = 10 ** 13

export interface NeedsFileDeps {
  file: string
  /** Runs [run] after [ms]; answers its cancel. */
  after(ms: number, run: () => void): () => void
  /** The wall clock in ms: an entry's age at the start is told by it. */
  clock(): number
  log(line: string): void
}

interface Entry { key: string; digest: string; at: number }

/** Why a file is dropped: one fixed word, never the path or what the file says. */
type Dropped = 'long' | 'json' | 'version' | 'shape' | 'unreadable'

/** The reader's and the writer's one check, so an entry written is an entry read back. */
const isEntry = (entry: unknown): entry is Entry => {
  if (typeof entry !== 'object' || entry === null) return false
  const { key, digest, at } = entry as Record<string, unknown>
  return typeof key === 'string' && KEY.test(key) && typeof digest === 'string' && DIGEST.test(digest)
    && typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 && at < AT_MAX
}

/** What the file keeps of a row's words, or of its request's id: the first 16 hex of their SHA-256. */
const digestOf = (what: string): string => createHash('sha256').update(what).digest('hex').slice(0, 16)

/** The newest NEEDS_KEPT, oldest first, as the file holds them. */
const newest = (entries: Iterable<Entry>): Entry[] => [...entries].sort((a, b) => a.at - b.at).slice(-NEEDS_KEPT)

/** The file's entries, as they are written there; none when there is no file; or the word that says why it is dropped
 *  whole. */
const read = (file: string): unknown[] | Dropped => {
  let text: string
  try {
    const fd = openSync(file, 'r')
    try {
      // One byte past the limit tells a file at the limit from a longer one.
      const buffer = Buffer.alloc(NEEDS_FILE_MAX_BYTES + 1)
      const length = readSync(fd, buffer, 0, buffer.length, 0)
      if (length > NEEDS_FILE_MAX_BYTES) return 'long'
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

export class NeedsFile {
  /** The file's entries whose row has not come back since the start, by key. */
  private readonly loaded = new Map<string, Entry>()
  /** The open rows' entries, by key. */
  private readonly open = new Map<string, Entry>()
  private cancel: (() => void) | undefined
  /** The wait of the entries not back, once the agents are known. */
  private expiry: (() => void) | undefined
  /** The agents were known once (known). */
  private agentsKnown = false
  private stopped = false
  /** The file could not be read (EACCES, EMFILE): it may hold good times, so this run writes nothing over it. */
  private unread = false

  constructor(private readonly deps: NeedsFileDeps) {}

  /** Reads the file once, at the start. A file that cannot be trusted is dropped whole, and an entry alone, each in one
   *  line, and the next write replaces them; one that cannot be read is kept, and not written over: nothing in it may
   *  stop the devices' process from starting, so this never throws. */
  load(): void {
    let rows = read(this.deps.file)
    // One that cannot be read or parsed goes to the shared reader, which tries again and sets aside one it cannot
    // parse, so the next write cannot replace it unseen. The bounded read stays first: it keeps a large file from
    // being read whole.
    if (rows === 'json' || rows === 'unreadable') {
      const again = readState(this.deps.file, 'cache', jsonObject)
      rows = again.state === 'ok' ? read(this.deps.file) : again.state === 'unreadable' ? 'unreadable' : []
    }
    if (rows === 'unreadable') {
      this.unread = true
      return
    }
    if (!Array.isArray(rows)) {
      this.deps.log(`[device] needs · file dropped · ${rows}`)
      return
    }
    const kept = new Map<string, Entry>()
    let bad = false
    const now = this.deps.clock()
    for (const row of rows) {
      if (!isEntry(row) || kept.has(row.key)) bad = true
      else if (row.at <= now && now - row.at <= KEPT_MS) kept.set(row.key, { key: row.key, digest: row.digest, at: row.at })
    }
    if (bad) this.deps.log('[device] needs · entry dropped · shape')
    for (const entry of newest(kept.values())) this.loaded.set(entry.key, entry)
  }

  /** Whether a row of [key] with these words, or this request's id, was open when the daemon last ended, and has not come back. */
  knows(key: string, what: string): boolean {
    return this.loaded.get(key)?.digest === digestOf(what)
  }

  /** A row of [key] was made, its words or its request's id [what]: its first time, the file's for that key while its
   *  digest is the same, else [now]. The known misses, each raised while the daemon was down and shown with the older
   *  time: a Harness pane's question asked again with the same content (its id is its session and content), a later
   *  dialog of the same kind in that session (its id is its session and kind), and a quota stop with the same line. */
  opened(key: string, what: string, now: number): number {
    const digest = digestOf(what)
    const kept = this.loaded.get(key)
    this.loaded.delete(key)
    const at = kept?.digest === digest ? kept.at : now
    this.open.set(key, { key, digest, at })
    this.changed()
    return at
  }

  /** That row's request changed while it stayed open: its time stays, and a restart knows it by the new one. */
  moved(key: string, what: string): void {
    const entry = this.open.get(key)
    if (!entry) return
    entry.digest = digestOf(what)
    this.changed()
  }

  /** That row closed: its time goes with it. */
  closed(key: string): void {
    if (this.open.delete(key)) this.changed()
  }

  /** This computer's agents are known: an entry whose row has not come back BACK_MS later goes. Once, from the first: a
   *  later one would keep a time no row came back for. Not from the start: before it no row could have come back. */
  known(): void {
    if (this.agentsKnown || this.stopped) return
    this.agentsKnown = true
    this.expiry = this.deps.after(BACK_MS, () => {
      this.expiry = undefined
      if (this.loaded.size === 0) return
      this.loaded.clear()
      this.changed()
    })
  }

  /** The devices' process stops: what waits is written now, and nothing after, so the stop's own endings (its detach,
   *  a listing source's emptied list) leave the file as it was. */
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

  /** The rows changed: they are written once WRITE_MS has passed, as they are then. */
  private changed(): void {
    if (this.cancel || this.stopped) return
    this.cancel = this.deps.after(WRITE_MS, () => {
      this.cancel = undefined
      this.write()
    })
  }

  private write(): void {
    if (this.unread) return
    const rows = newest([...this.loaded.values(), ...this.open.values()].filter(isEntry))
    try {
      atomicWriteFile(this.deps.file, textOf(rows), 'cache')
    } catch (error) {
      // Its kind, never the message, which names the path. Memory stays the truth; the next change tries again.
      this.deps.log(`[device] needs · not saved · ${errorKind(error)}`)
    }
  }
}
