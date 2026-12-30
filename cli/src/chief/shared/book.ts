/**
 * What Chief remembers, in files that every computer of the person's has a copy of (devices/harness-pro/docs/chief.md,
 * "One Chief, every computer"): `decisions.jsonl`, `talk.jsonl`, `rules.jsonl`, `settings.jsonl` (how loud each Pro
 * speaks) and `quiet.jsonl` (whether Chief is to be quiet), a record a line, and `page.md`.
 *
 * A line is known by where and when it was written, which is how it begins: `on`, letters made with the folder; `n`, its
 * number there; `w`. So two copies join by adding what is missing, and a line that comes twice is one.
 *
 * Two processes have a Book on the same files. Chief's writes this computer's own lines; the devices' writes those of the
 * other computers, whether Chief runs or not. Files only grow, and each reads on from where it was to find what the other
 * wrote. A file is written anew only for talk past its month and when the person says forget, so every write holds a lock.
 *
 * Whoever keeps anything in the folder holds `run.lock` for as long as it does (`holding`): Chief's process while it runs,
 * and whoever deletes it all. So what is forgotten is in no memory, and nothing late is written after it.
 */
import { randomBytes } from 'node:crypto'
import { appendFileSync, closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, utimesSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { isLevel } from '../../cable/chiefVolume.js'
import { lockOwnerReused } from '../../lib/engineRuns.js'
import { FileLockBusy, withFileLock, withFileLockSync } from '../../lib/fileLock.js'
import { atomicWriteFile, jsonObject, readState, secureStateDirectory } from '../../lib/secureState.js'

export const KINDS = ['decisions', 'talk', 'rules', 'settings', 'quiet'] as const
export type Kind = (typeof KINDS)[number]
export interface Stamp { on: string; n: number; w: string }
export type Line = Stamp & Record<string, unknown>
/** How far a file is had: of each `on`, the last `n`. */
export type Have = Record<Kind, Record<string, number>>
export type Lines = Record<Kind, string[]>

/** Ten minutes of speech in any script, with room. */
export const LINE_BYTES = 64 * 1024
export const TALK_DAYS = 30
const DAY_MS = 86_400_000
const BLOCK = 1024 * 1024
const NEW_LINE = 10
const LOCK_MS = 5_000
/** What stays of the folder when the person says forget. */
const STAYS = /^(?:book\.json|(?:book|run)\.lock(?:\.reap)*)$/
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const STAMP = /^\{"on":"([a-z0-9]{8})","n":([1-9]\d{0,14}),"w":"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)"[,}]/

/** Everything until then is forgotten: the first [have] lines of each computer, which is exact where a clock is not, and
 *  whatever else was written until [w]. [told]: where it was said, the other computers that have forgotten it too, by id. */
export interface Forgot { w: string; have: Have; told?: string[] }
/** `book.json`. [isHalf]: what is forgotten is not all deleted yet. */
interface Identity { me: string; forgot?: Forgot; isHalf?: true }

const letters = (): string => Array.from(randomBytes(8), (byte) => 'abcdefghijkmnpqrstuvwxyz23456789'[byte % 32]).join('')
/** Something of each kind. */
const each = <T>(make: () => T): Record<Kind, T> => ({ decisions: make(), talk: make(), rules: make(), settings: make(), quiet: make() })
export const none = (): Have => each(() => ({}))
export const empty = (): Lines => each(() => [])

/** The `w` of a line written now that changes one written at [after]: never before it, whatever the clocks say. */
export const writtenAt = (now: number, after?: string): string => new Date(Math.max(now, after === undefined ? 0 : Date.parse(after) + 1)).toISOString()

function stampOf(line: string): Stamp | null {
  const found = STAMP.exec(line)
  // Month 13 looks like a time, and none can be written after it.
  return found && Number.isFinite(Date.parse(found[3]!)) ? { on: found[1]!, n: Number(found[2]), w: found[3]! } : null
}

/** A line as a record, or null for one that is not whole. */
export function parsed(line: string): Line | null {
  const stamp = stampOf(line)
  if (!stamp) return null
  try { return Object.assign(JSON.parse(line) as Line, stamp) } catch { return null }
}

/** What stays of a line of talk past its month: a talk that is over, as Talk writes one, so a Harness of before takes it too. */
const wordless = ({ on, n, w }: Stamp): string => JSON.stringify({ on, n, w, t: w, heard: '', said: '', over: true })

/** The whole lines of [fd] from [at] until [to], a megabyte of them or one longer line at a time, and where those end. */
function* blocks(fd: number, at: number, to: number): Generator<{ lines: string[]; end: number }> {
  for (let length = BLOCK; at < to;) {
    const block = Buffer.alloc(Math.min(length, to - at)), isLast = at + block.length >= to
    readSync(fd, block, 0, block.length, at)
    const end = block.lastIndexOf(NEW_LINE)
    // A line longer than the block, or the start of one that was never finished.
    if (end < 0) { if (isLast) return; length *= 2; continue }
    length = BLOCK
    yield { lines: block.toString('utf8', 0, end).split('\n'), end: at += end + 1 }
  }
}

/** One of the files, read on from where it was. */
class Log {
  have: Record<string, number> = {}
  /** Where each megabyte starts, and how far everything was had before it. */
  private marks: Array<{ at: number; have: Record<string, number> }> = []
  private at = 0
  private file = 0n
  /** How far it is known to be on the disk. */
  private kept = 0
  /** It ends in a line that a crash cut. */
  isCut = false
  /** Lines that are none: left out, and counted for the log. */
  broken = 0

  constructor(readonly path: string) {}

  /** Reads what was written since, a block at each step, and gives each whole line that is new. A file written anew is read
   *  from its start, and only what comes after what was had is new. */
  * read(each: (line: Line) => void): Generator<void> {
    let fd: number
    try { fd = openSync(this.path, 'r') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.at = 0
      this.file = 0n
      return
    }
    try {
      const { ino, size: bytes } = fstatSync(fd, { bigint: true }), size = Number(bytes)
      const before = this.file === ino && size >= this.at ? null : this.have
      if (before) { this.have = {}; this.marks = []; this.at = this.kept = 0; this.file = ino }
      for (const { lines, end } of blocks(fd, this.at, size)) {
        this.marks.push({ at: this.at, have: { ...this.have } })
        for (const text of lines) {
          const line = parsed(text)
          // One that was cut after its stamp has no number: the next line written, or given again, has that.
          if (!line) { if (text) this.broken++; continue }
          const had = this.have[line.on] ?? 0
          if (line.n > had) this.have[line.on] = line.n
          if (line.n > Math.max(had, before?.[line.on] ?? 0)) each(line)
        }
        this.at = end
        yield
      }
      this.isCut = this.at < size
    } finally { closeSync(fd) }
  }

  /** Until all that was read of it is on the disk, whoever wrote it. */
  async keep(): Promise<void> {
    const { at, file } = this
    if (at <= this.kept) return
    const handle = await open(this.path, 'r+')
    try { await handle.datasync() } finally { await handle.close() }
    if (file === this.file) this.kept = at
  }

  /** The lines that come after [have], oldest first, until they are [most] bytes. `more`: there are others. */
  after(have: Record<string, number>, most: number): { lines: string[]; more: boolean } {
    const lines: string[] = []
    if (!Object.entries(this.have).some(([on, n]) => n > (have[on] ?? 0))) return { lines, more: false }
    // From the last megabyte before which nothing is missing.
    const from = this.marks.findLast((mark) => Object.entries(mark.have).every(([on, n]) => n <= (have[on] ?? 0)))?.at ?? 0
    const fd = openSync(this.path, 'r')
    try {
      let bytes = 0
      for (const block of blocks(fd, from, this.at)) for (const line of block.lines) {
        const stamp = stampOf(line), size = Buffer.byteLength(line)
        if (!stamp || stamp.n <= (have[stamp.on] ?? 0) || size > LINE_BYTES) continue
        if (lines.length && bytes + size > most) return { lines, more: true }
        lines.push(line)
        bytes += size
      }
      return { lines, more: false }
    } finally { closeSync(fd) }
  }
}

/** Whether a line of another computer's, read as [record], is one of these files': the words in it are for whoever reads the file. */
function isOne(kind: Kind, line: string, record: Line): boolean {
  if (Buffer.byteLength(line) > LINE_BYTES || line.includes('\n')) return false
  if (kind === 'decisions') return typeof record.id === 'string' && /^[\w-]{1,40}$/.test(record.id) && ['t', 'agent', 'question', 'spoken', 'why'].every((key) => typeof record[key] === 'string') && Array.isArray(record.options) && Array.isArray(record.facts)
  if (kind === 'talk') return typeof record.t === 'string' && typeof record.heard === 'string' && typeof record.said === 'string'
  if (kind === 'rules') return typeof record.rule === 'string'
  if (kind === 'quiet') return Number.isSafeInteger(record.q) && (record.q as number) > 0 && typeof record.is === 'boolean' && (record.by === 'hold' || record.by === 'said')
    && (record.until === undefined || (typeof record.until === 'string' && ISO.test(record.until)))
  return typeof record.pro === 'string' && /^[0-9a-f]{16}$/.test(record.pro) && isLevel(record.volume)
}

export interface Page { w: string; text: string }

// A book.json written before a kind was added names none of it: nothing of that kind was forgotten.
const isForgotten = (forgot: Forgot | undefined, kind: Kind, { on, n, w }: Stamp): boolean => forgot !== undefined && (n <= (forgot.have[kind]?.[on] ?? 0) || w <= forgot.w)
/** What Chief looked back at and wrote down only later (brain/past.ts): from before the forgetting, by when they had said it. */
const isFromBefore = (forgot: Forgot | undefined, line: Line): boolean => forgot !== undefined && line.imported === true && typeof line.t === 'string' && line.t <= forgot.w
/** What a later line of [kind] goes on about: a decision they answered, a rule they dropped. With what it was about forgotten, so is that line.
 *  A rule they said again stays: they said it. */
const aboutOf = (kind: Kind, { id, rule, kept }: Line): string | undefined =>
  kind === 'decisions' ? id as string : kind === 'rules' && kept === false && typeof rule === 'string' ? rule.toLowerCase() : undefined

/** Runs [body] with [folder] to itself, waiting [waitMs] for the one that has it: rejects with FileLockBusy past that. Windows
 *  ends Chief with the process that started it, so it leaves its lock there, and soon gives its pid to another program. */
export function holding<T>(folder: string, body: () => Promise<T> | T, waitMs: number): Promise<T> {
  secureStateDirectory(folder)
  return withFileLock(join(folder, 'run.lock'), body, { waitMs, reused: (owner) => lockOwnerReused(owner, Date.now()) })
}

export class Book {
  /** This folder's letters. */
  readonly me: string
  /** Run once something of this computer's own was written. */
  wrote?: () => void
  private readonly logs: Record<Kind, Log>
  /** Other computers' lines, read and not asked for yet. */
  private readonly pending = each((): Line[] => [])
  private readonly mine = each(() => new Set<number>())

  /** Makes the folder where there is none. [eachLine]: told every line as it is read, in place of `news` keeping them. */
  constructor(readonly folder: string, private readonly now: () => number = Date.now, private readonly eachLine?: (kind: Kind, line: Line) => void) {
    secureStateDirectory(folder)
    const { me, forgot, isHalf } = this.identity()
    this.me = me
    this.logs = Object.fromEntries(KINDS.map((kind) => [kind, new Log(this.path(kind))])) as Record<Kind, Log>
    if (isHalf && forgot) this.locked(() => this.clear(me, forgot))
  }

  private path(kind: Kind): string { return join(this.folder, `${kind}.jsonl`) }

  /** This folder's letters, and until when everything is forgotten. The first process to need them makes them. */
  private identity(): Identity {
    const file = join(this.folder, 'book.json')
    for (;;) {
      const read = readState(file, 'cache', jsonObject)
      if (read.state === 'unreadable') throw new Error('book.json cannot be read')
      if (read.state === 'ok' && typeof read.value.me === 'string') return read.value as unknown as Identity
      if (read.state === 'ok') rmSync(file, { force: true })
      atomicWriteFile(file, JSON.stringify({ me: letters() }), 'cache', { exclusive: true })
    }
  }
  private identify(is: Identity): void { atomicWriteFile(join(this.folder, 'book.json'), JSON.stringify(is), 'cache', { durable: true }) }

  get forgot(): Forgot | undefined { return this.identity().forgot }

  private locked<T>(body: () => T): T { return withFileLockSync(join(this.folder, 'book.lock'), body, { waitMs: LOCK_MS }) }
  /** A line of the person's is never lost to a lock that is not let go: then it is written beside it. */
  private lockedOrNot<T>(body: () => T): T {
    try { return this.locked(body) } catch (error) {
      if (error instanceof FileLockBusy) return body()
      throw error
    }
  }

  // ── Reading ───────────────────────────────────────────────────────────────────────────────────────

  private * steps(kinds: readonly Kind[] = KINDS, give: (kind: Kind, line: Line) => void = (kind, line) => { this.pending[kind].push(line) }): Generator<void> {
    for (const kind of kinds) yield* this.logs[kind].read((line) => {
      if (this.eachLine) this.eachLine(kind, line)
      else if (line.on !== this.me || !this.mine[kind].has(line.n)) give(kind, line)
    })
  }

  /** Reads on in every file. */
  readOn(): void { for (const _ of this.steps()) { /* a block at a time */ } }
  /** The same, and lets the rest of the process run between two blocks. */
  async readOnSoon(): Promise<void> { for (const _ of this.steps()) await nextTurn() }

  /** Gives each line of [kind] that this process did not write, since it was last asked, in the file's order. The first time
   *  that is all there is: a year of them is never held at once. */
  news(kind: Kind, each: (line: Line) => void): void {
    for (const line of this.pending[kind].splice(0)) each(line)
    for (const _ of this.steps([kind], (_kind, line) => each(line))) { /* a block at a time */ }
  }

  /** How many lines of [kind] could not be read. */
  broken(kind: Kind): number { return this.logs[kind].broken }

  have(): Have {
    return Object.fromEntries(KINDS.map((kind) => [kind, { ...this.logs[kind].have }])) as Have
  }

  /** Until every line that was read is on this disk. After a power cut one that is not is gone here, and its number is the next
   *  line's: a computer that was given it never takes that one. */
  async kept(): Promise<void> { for (const kind of KINDS) await this.logs[kind].keep() }

  /** What comes after [have] in each file, oldest first, [most] bytes in all. */
  after(have: Have, most: number): { lines: Lines; more: boolean } {
    const lines = empty()
    let room = most, more = false
    for (const kind of KINDS) {
      if (room <= 0) { more ||= this.logs[kind].after(have[kind], 1).lines.length > 0; continue }
      const found = this.logs[kind].after(have[kind], room)
      lines[kind] = found.lines
      more ||= found.more
      room -= found.lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0)
    }
    return { lines, more }
  }

  // ── Writing ───────────────────────────────────────────────────────────────────────────────────────

  /** Writes a line of this computer's own: Chief's process all but the settings, which are the devices'. [after]: when the
   *  line it changes was written. Never before what was forgotten either, or no other computer takes it. */
  write<T extends object>(kind: Kind, record: T, after?: string): T & Stamp {
    const log = this.logs[kind]
    const { on: _on, n: _n, w: _w, ...rest } = record as T & Partial<Stamp>
    const written = this.lockedOrNot(() => {
      this.readOn()
      const stamp: Stamp = { on: this.me, n: (log.have[this.me] ?? 0) + 1, w: writtenAt(this.now(), [after ?? '', this.forgot?.w ?? ''].sort()[1] || undefined) }
      this.mine[kind].add(stamp.n)
      // A line cut by a crash must not take the next one with it.
      appendFileSync(log.path, `${log.isCut ? '\n' : ''}${JSON.stringify({ ...stamp, ...rest })}\n`, { mode: 0o600 })
      this.readOn()
      return { ...rest, ...stamp } as unknown as T & Stamp
    })
    this.wrote?.()
    return written
  }

  /**
   * Writes the lines of another computer that are not here yet, and tells how many those were. [base]: how far this
   * computer was thought to have everything when they were picked. Where it has less than that, lines before these are
   * missing, so none of that `on` is taken: asked again with what it really has, it is given all.
   */
  take(given: Lines, base: Have): number {
    return this.locked(() => {
      this.readOn()
      const { forgot } = this, oldest = this.oldestTalk()
      let count = 0
      for (const kind of KINDS) {
        const log = this.logs[kind], had = { ...log.have }, kept: string[] = []
        for (const line of given[kind]) {
          const stamp = stampOf(line)
          if (!stamp || (base[kind][stamp.on] ?? 0) > (log.have[stamp.on] ?? 0) || stamp.n <= (had[stamp.on] ?? 0) || isForgotten(forgot, kind, stamp)) continue
          const record = parsed(line)
          if (!record || !isOne(kind, line, record) || isFromBefore(forgot, record)) continue
          had[stamp.on] = stamp.n
          // A computer that was off for weeks still has what is past its month here.
          kept.push(kind === 'talk' && stamp.w < oldest ? wordless(stamp) : line)
        }
        if (!kept.length) continue
        appendFileSync(log.path, `${log.isCut ? '\n' : ''}${kept.join('\n')}\n`, { mode: 0o600 })
        count += kept.length
      }
      this.readOn()
      return count
    })
  }

  /** Takes out talk and quiet that is over a month old, and what a crash cut. The last line of each computer stays, with the words of talk taken out:
   *  it says how far that was had. */
  prune(): void {
    for (const kind of ['talk', 'quiet'] as const) this.locked(() => {
      this.readOn()
      const { have, path } = this.logs[kind], read = readState(path, 'trust', (text) => text)
      if (read.state !== 'ok') return
      const oldest = this.oldestTalk(), kept = read.value.split('\n').flatMap((line) => {
        const its = parsed(line)
        if (!its) return []
        return its.w >= oldest ? [line] : have[its.on] === its.n ? [kind === 'quiet' ? line : wordless(its)] : []
      }).map((line) => `${line}\n`).join('')
      if (kept === read.value) return
      atomicWriteFile(path, kept, 'trust')
      this.readOn()
    })
  }
  private oldestTalk(): string { return new Date(this.now() - TALK_DAYS * DAY_MS).toISOString() }

  // ── The page ──────────────────────────────────────────────────────────────────────────────────────

  /** When it was written is its file's own time. */
  page(): Page | null {
    const file = join(this.folder, 'page.md')
    const read = readState(file, 'cache', (text) => text)
    if (read.state !== 'ok') return null
    try { return { w: new Date(statSync(file).mtimeMs).toISOString(), text: read.value } } catch { return null }
  }

  writePage(text: string): void {
    atomicWriteFile(join(this.folder, 'page.md'), text, 'cache')
    this.wrote?.()
  }

  /** Another computer's page, where it is newer. */
  takePage({ w, text }: Page): boolean {
    const here = this.page(), { forgot } = this
    if ((here && here.w >= w) || (forgot && w <= forgot.w)) return false
    this.writePage(text)
    const at = new Date(w)
    utimesSync(join(this.folder, 'page.md'), at, at)
    return true
  }

  // ── Forgetting ────────────────────────────────────────────────────────────────────────────────────

  /**
   * Deletes everything there is in the folder, and takes none of it again; with another computer's word that it was said
   * there, only lines written after that stay, but for those about something from before: a decision they answered since. Only while the folder is held (`holding`), and this Book is over with it:
   * the folder has new letters. False when it was forgotten already.
   */
  forget(said?: Pick<Forgot, 'w' | 'have'>): boolean {
    return this.locked(() => {
      const { forgot: before } = this.identity()
      if (said && before && before.w >= said.w) return false
      this.readOn()
      const have = none()
      for (const known of [before?.have, said?.have ?? this.have()]) for (const kind of KINDS) for (const [on, n] of Object.entries(known?.[kind] ?? {})) have[kind][on] = Math.max(n, have[kind][on] ?? 0)
      const forgot: Forgot = said ? { w: said.w, have } : { w: writtenAt(this.now(), before?.w), have, told: [] }, me = letters()
      // Written down first: one that breaks off here is gone on with as the folder is next opened, before anything reads it.
      this.identify({ me, forgot, isHalf: true })
      this.clear(me, forgot)
      return true
    })
  }

  private clear(me: string, forgot: Forgot): void {
    const written = new Map(KINDS.map((kind): [string, Kind] => [`${kind}.jsonl`, kind]))
    for (const [name, kind] of written) {
      const read = readState(join(this.folder, name), 'cache', (text) => {
        const lines = text.split('\n').flatMap((line) => { const its = parsed(line); return its ? [{ line, its }] : [] })
        const isOld = (its: Line): boolean => isForgotten(forgot, kind, its) || isFromBefore(forgot, its)
        const gone = new Set(lines.filter(({ its }) => isOld(its)).map(({ its }) => (kind === 'rules' ? aboutOf(kind, { ...its, kept: false }) : aboutOf(kind, its))))
        return lines.filter(({ its }) => { const about = aboutOf(kind, its); return !isOld(its) && (about === undefined || !gone.has(about)) }).map(({ line }) => line)
      })
      if (read.state === 'ok' && read.value.length) atomicWriteFile(join(this.folder, name), read.value.map((line) => `${line}\n`).join(''), 'cache')
      else written.delete(name)
    }
    for (const name of readdirSync(this.folder)) {
      // A scanner on Windows holds a file for a moment.
      if (!STAYS.test(name) && !written.has(name)) rmSync(join(this.folder, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
    this.identify({ me, forgot })
  }

  /** Another computer has forgotten it too. */
  told(machineId: string): void {
    const is = this.identity(), { forgot } = is
    if (forgot?.told && !forgot.told.includes(machineId)) this.identify({ ...is, forgot: { ...forgot, told: [...forgot.told, machineId] } })
  }
}
