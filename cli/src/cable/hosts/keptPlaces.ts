// The hints an outside agent's last hook gave of where it runs, kept on disk so a tap and a rest show its tab after a
// restart of the daemon, before its next hook (#6332). Beside dial-rang.json (cable/dialRangFile.ts) in the daemon's data
// folder. One writer: the devices' process. The engine, its process and the hints alone: the ids the apps give a terminal or
// a session of theirs, and kitty's socket, whose path may name the account. No folder, title or prompt.
//
// The hints are the process's environment, set as it started: they hold for as long as that very process runs, whatever
// conversation it is in. So a row is its process's: the pid, when it started and, where that start counts from the boot,
// the boot. The file is outside text as any other: each row is held to its form here, and each id in a hint to its own by
// the adapter that reads it (adapter.ts rule 1).
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'

export const KEPT_PLACES_FILE = 'dial-places.json'
/** Past them the oldest goes: as many as the outside agents listed (observed.ts MAX_SESSIONS). */
export const KEPT_PLACES_MAX = 50
/** 50 rows at their widest are under 90 KB: anything larger is not ours. */
export const KEPT_PLACES_MAX_BYTES = 128 * 1024
/** Changes that come close together are one write. */
export const KEPT_PLACES_WRITE_MS = 1_000

/** The hook's names (hook/notify.mjs HOST_HINTS, which the spec holds this to) but the multiplexers': an agent in one is
 *  placed by its own lookup, and a Zellij session's name is the person's words. */
const NAMES: ReadonlySet<string> = new Set(['TERM_PROGRAM', '__CFBundleIdentifier', 'REX_BLOCK', 'REX_SESSION',
  'HC_TERMINAL_ID', 'CMUX_SURFACE_ID', 'CMUX_WORKSPACE_ID', 'CTERM_SESSION', 'KITTY_WINDOW_ID', 'KITTY_LISTEN_ON',
  'WEZTERM_PANE', 'ORCA_TERMINAL_HANDLE', 'ORCA_AGENT_SESSION_ID', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT'])
/** As the core bounds them (core/observedHook.ts MAX_HINTS, MAX_HINT_VALUE), and plain ASCII, so the file has a size. */
const HINTS_MAX = 10
const VALUE = /^[\x20-\x7e]{0,64}$/
const ENGINE = /^[a-z0-9-]{1,32}$/
/** A start as the process list says it (externals/support.ts listProcesses): `ps:<ms>`, or `linux:<ticks since boot>`. */
const START = /^(ps|linux):[0-9]{1,16}$/
const BOOT = /^[0-9A-Za-z-]{1,64}$/

export type Hints = Readonly<Record<string, string>>
/** Each process of one list and when it started; none for a start the list could not give. */
export type Starts = ReadonlyMap<number, string | undefined>

interface Row { engine: string; pid: number; start: string; boot?: string; hints: Hints }

export interface KeptPlacesDeps {
  file: string
  /** This boot's id, asked only for a start that counts from the boot; null when it cannot be read. */
  boot(): string | null
  /** Runs [run] after [ms]; answers its cancel. */
  after(ms: number, run: () => void): () => void
  log(line: string): void
}

/** What the observed source keeps and asks (observed.ts). */
export interface KeptPlaces {
  /** That process's last hook gave [hints]. */
  keep(engine: string, pid: number, start: string, hints: Hints): void
  /** The hints kept of that very process. */
  hintsOf(engine: string, pid: number, start: string): Hints | undefined
  /** Whether a row names one of [pids]: with none, no start need be read. */
  names(pids: readonly number[]): boolean
  /** Each row whose process is not in that list, or is another now, goes. */
  prune(starts: Starts): void
}

/** Why a file is dropped: one fixed word, never the path or what the file says. */
type Dropped = 'long' | 'json' | 'version' | 'shape' | 'unreadable'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Hints a row may hold. One out of form refuses them all: a hint left out could say another app is the nearer. */
const isHints = (value: unknown): value is Hints => {
  if (!isObject(value)) return false
  const entries = Object.entries(value)
  return entries.length > 0 && entries.length <= HINTS_MAX
    && entries.every(([name, text]) => NAMES.has(name) && typeof text === 'string' && VALUE.test(text))
}

/** The reader's and the writer's one check, so a row written is a row read back. */
const isRow = (row: unknown): row is Row => isObject(row)
  && typeof row.engine === 'string' && ENGINE.test(row.engine)
  && typeof row.pid === 'number' && Number.isSafeInteger(row.pid) && row.pid > 0
  && typeof row.start === 'string' && START.test(row.start)
  && (row.start.startsWith('linux:') ? typeof row.boot === 'string' && BOOT.test(row.boot) : row.boot === undefined)
  && isHints(row.hints)

/** The file's rows, as they are written there; none when there is no file; or the word that says why it is dropped whole,
 *  or that it is no file. */
const read = (file: string): unknown[] | Dropped | 'other' => {
  let text: string
  try {
    // A plain open of a pipe waits for its writer, and the devices would never start. Windows has neither.
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    try {
      if (!fstatSync(fd).isFile()) return 'other'
      // One byte past the limit tells a file at the limit from a longer one.
      const buffer = Buffer.alloc(KEPT_PLACES_MAX_BYTES + 1)
      const length = readSync(fd, buffer, 0, buffer.length, 0)
      if (length > KEPT_PLACES_MAX_BYTES) return 'long'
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

const sameHints = (a: Hints, b: Hints): boolean => {
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name])
}

export class KeptPlacesFile implements KeptPlaces {
  /** By pid, oldest first. */
  private readonly rows = new Map<number, Row>()
  private cancel: (() => void) | undefined
  private stopped = false
  /** The file could not be read (EACCES, EMFILE): it may hold good rows, so this run writes nothing over it. */
  private unread = false

  constructor(private readonly deps: KeptPlacesDeps) {}

  /** Reads the file once, at the start. A file that cannot be trusted is dropped whole, and a row alone, each in one line:
   *  its agent waits for its next hook, as with no file. Never throws. */
  load(): void {
    let rows = read(this.deps.file)
    // The shared reader tries again and sets aside a file it cannot parse, over the last one set aside, as dialRangFile.ts
    // does: the bounded read first, so a large file is never read whole.
    if (rows === 'json' || rows === 'unreadable') {
      const again = readState(this.deps.file, 'cache', jsonObject)
      rows = again.state === 'ok' ? read(this.deps.file) : again.state === 'unreadable' ? 'unreadable' : rows === 'json' ? 'json' : []
    }
    if (rows === 'unreadable' || rows === 'other') {
      this.unread = true
      if (rows === 'other') this.deps.log('[device] places · not a file')
      return
    }
    if (!Array.isArray(rows)) {
      this.deps.log(`[device] places · file dropped · ${rows}`)
      return
    }
    let bad = false
    for (const row of rows) {
      if (!isRow(row) || this.rows.has(row.pid)) {
        bad = true
        continue
      }
      // Its own fields alone, so what is written back keeps the file's bound.
      const { engine, pid, start, boot, hints } = row
      this.rows.set(pid, { engine, pid, start, ...(boot === undefined ? {} : { boot }), hints })
    }
    if (bad) this.deps.log('[device] places · row dropped · shape')
    this.trim()
  }

  keep(engine: string, pid: number, start: string, hints: Hints): void {
    const was = this.rows.get(pid)
    if (was?.engine === engine && was.start === start && sameHints(was.hints, hints)) return
    const boot = start.startsWith('linux:') ? this.deps.boot() : null
    const row = { engine, pid, start, ...(boot === null ? {} : { boot }), hints: { ...hints } }
    if (!isRow(row)) {
      // What its last hook said is not kept, so what an earlier one said is not its place.
      if (this.rows.delete(pid)) this.changed()
      return
    }
    this.rows.delete(pid)
    this.rows.set(pid, row)
    this.trim()
    this.changed()
  }

  hintsOf(engine: string, pid: number, start: string): Hints | undefined {
    const row = this.rows.get(pid)
    if (row?.engine !== engine || row.start !== start) return undefined
    return row.boot === undefined || row.boot === this.deps.boot() ? row.hints : undefined
  }

  names(pids: readonly number[]): boolean {
    return pids.some((pid) => this.rows.has(pid))
  }

  prune(starts: Starts): void {
    let changed = false
    for (const [pid, { start }] of this.rows) {
      const now = starts.get(pid)
      if (starts.has(pid) && (now === undefined || now === start)) continue
      this.rows.delete(pid)
      changed = true
    }
    if (changed) this.changed()
  }

  /** The devices' process stops: what waits is written now, and nothing after. */
  close(): void {
    const waiting = this.cancel
    this.cancel = undefined
    this.stopped = true
    if (!waiting) return
    waiting()
    this.write()
  }

  private trim(): void {
    for (const pid of this.rows.keys()) {
      if (this.rows.size <= KEPT_PLACES_MAX) return
      this.rows.delete(pid)
    }
  }

  private changed(): void {
    if (this.cancel || this.stopped) return
    this.cancel = this.deps.after(KEPT_PLACES_WRITE_MS, () => {
      this.cancel = undefined
      this.write()
    })
  }

  private write(): void {
    if (this.unread) return
    try {
      atomicWriteFile(this.deps.file, `${JSON.stringify({ v: 1, rows: [...this.rows.values()] })}\n`, 'cache')
    } catch (error) {
      // Its kind, never the message, which names the path. Memory stays the truth; the next change tries again.
      this.deps.log(`[device] places · not saved · ${errorKind(error)}`)
    }
  }
}
