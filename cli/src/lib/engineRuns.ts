/**
 * The record of the engines' commands that Harness runs (`codex plugin add`, `claude mcp list`), in the data folder: one
 * entry a running command, from every Harness process. A command can be saving the person's login, so none is ever ended,
 * and two of one engine never run at once, whatever their homes: each takes its turn from this record, and it is the
 * command itself that holds it, for as long as its process lives. One past its time, or whose starter is gone, is left:
 * it goes on.
 *
 * An entry is written before its command is started and completed with its pid after, both under one lock, so what runs
 * is always in it. What cannot be recorded is not started. The file holds no path, argument or output.
 *
 * Whether a process is still the one an entry names is told by its exact start and by the boot it was in, never by the
 * time: a clock that is set must not end a command that runs. What cannot be told runs.
 */
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs'
import { rm, rmdir } from 'node:fs/promises'
import { uptime as systemUptime } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { currentBootId } from './bootId.js'
import { howLong, type EngineName } from './engineLines.js'
import { FileLockBusy, withFileLock } from './fileLock.js'
import { errorKind } from './log.js'
import { lockOwnerAlive, processExists, processStartMarker } from './processLiveness.js'
import { START_SLACK_MS, startMarkerMs } from './processProof.js'
import { processRows } from './processTable.js'
import { atomicWriteFileAsync, jsonArray, probeState, requireState, StateFileUnreadable } from './secureState.js'

export interface RunningCommand { engine: EngineName; words: string; pid: number | null; began: number; left: boolean }

export type EngineHold = { busy: RunningCommand } | { unrecorded: string }

export interface EngineRunAsk { engine: EngineName; words: string; timeMs: number; waitMs: number }

export interface EngineRuns {
  /** Waits up to waitMs for this engine's turn. [start] runs under the lock, after the entry is written; what it throws
   *  is thrown, the entry gone. */
  start<T extends { pid: number | null }>(ask: EngineRunAsk, start: (id: string) => T): Promise<{ id: string; began: number; run: T } | EngineHold>
  /** The command ended, or none was started: its entry and output files go. [emptied]: its output had been, or nothing can
   *  say it was not. [owed]: its entry could not be taken out, and a later look is to. Makes nothing in a folder that is gone. */
  ended(id: string): Promise<{ emptied: boolean; owed?: true }>
  /** Waits for [engine]'s turn as start does, and starts nothing. null: free. */
  hold(engine: EngineName, waitMs: number): Promise<EngineHold | null>
  /** What runs, oldest first. Writes nothing. Throws when the record cannot be read. */
  running(engine?: EngineName): Promise<RunningCommand[]>
  /** Takes out what ended, empties what a left command wrote past OUTPUT_MAX_BYTES; how many are left, or still to be taken
   *  out. Throws when the record cannot be read or written. */
  look(): Promise<number>
}

export interface EngineRunsDeps {
  now(): number
  sleep(ms: number): Promise<unknown>
  /** Whether [pid] is still the process that started at [start]; with no start, whether it is one. */
  runs(pid: number, start: string): Promise<boolean>
  /** Whether [pid] is a process that has not ended: asked again of one that [runs] a moment ago. */
  exists(pid: number): boolean
  /** Linux: what `/proc/<pid>/stat` says. Throws when it cannot be read. */
  stat(pid: number): string
  /** This boot's id; null where nothing says one. */
  boot(): string | null
  /** For how many seconds this boot has run; null when nothing says. */
  uptime(): number | null
}

/** [by]: its starter's pid. [until]: when its time is up. [boot], or [uptime] where there is none: the boot it runs in.
 *  [emptied]: what it wrote was, at least once. */
interface Entry {
  id: string; kind: 'command'; engine: EngineName; words: string
  pid: number | null; start: string; by: number; byStart: string; boot?: string; uptime?: number
  began: number; until: number; emptied?: true
}

/** How an entry stands. [ended]: its process is gone, or it has none and its starter is gone. [past]: its time is up, or
 *  the clock was set back and nothing says when it is. */
interface Standing { entry: Entry; ended: boolean; starter: boolean; past: boolean }

/** Whether [pid] is still the process that started at [start]. */
type Judge = (pid: number, start: string) => Promise<boolean>

const OUTPUT_MAX_BYTES = 16 * 1024 * 1024
const LOCK_WAIT_MS = 5_000
const LOOK_MS = 250
/** The clocks of two processes are some ms apart (Windows). */
const CLOCK_SLACK_MS = 2_000
/** Where a boot has no id its seconds can be the time less when it began, each rounded. */
const UPTIME_SLACK_S = 2
const ID = /^[0-9a-f-]{36}$/
/** The disk, or the account's part of it, is full. */
const FULL = ['ENOSPC', 'EDQUOT']

// What this process alone knows of entries, by id, until the record says it or they have gone.
/** Ended, and not taken out (the disk was full): until then no pid in the record says so. */
const over = new Set<string>()
/** Emptied, and not saved as that. */
const cut = new Set<string>()
/** What could not be written of an entry of this process's, or not yet. */
const unsaved = new Map<string, Partial<Entry>>()

/** The records that could not be read at the last read here, by path. */
const unread = new Set<string>()
/** Windows: this process's exact start, once the process table was read. */
let ownStart = ''
/** This boot's id, asked once: null where nothing says one. */
let bootId: string | null | undefined

const isPid = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) > 0

/** An entry this version knows, whole: any other is kept as it is. Its id names a folder that is removed. */
function isEntry(value: unknown): value is Entry {
  const { id, kind, engine, words, pid, start, by, byStart, boot = '', uptime = 0, began, until } = (value ?? {}) as Record<string, unknown>
  return typeof id === 'string' && ID.test(id) && kind === 'command' && (engine === 'claude' || engine === 'codex')
    && (pid === null || isPid(pid)) && isPid(by)
    && [words, start, byStart, boot].every((each) => typeof each === 'string')
    && [uptime, began, until].every(Number.isFinite)
}

const find = (all: readonly unknown[], id: string): Entry | undefined => all.filter(isEntry).find((each) => each.id === id)

const outputFolders = (dataDir: string): string => join(dataDir, 'engine-output')

/** Where [id]'s output files are: in the data folder, which is this account's alone and the same for every process. */
export function outputFolder(dataDir: string, id: string): string {
  return join(outputFolders(dataDir), id)
}

/** [id]'s output files past OUTPUT_MAX_BYTES, none by a link. */
function tooMuch(dataDir: string, id: string): string[] {
  const folder = outputFolder(dataDir, id)
  try {
    if (!lstatSync(folder).isDirectory()) return []
    return readdirSync(folder).map((name) => join(folder, name)).filter((path) => {
      const stat = lstatSync(path)
      return stat.isFile() && stat.size > OUTPUT_MAX_BYTES
    })
  } catch {
    return [] // gone, or not this account's to look at
  }
}

/** The command appends to it, so it writes on at the new end. One that cannot be emptied now is looked at again. */
function empty(path: string): void {
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try { if (fstatSync(fd).isFile()) ftruncateSync(fd, 0) } finally { closeSync(fd) }
  } catch { /* the next look */ }
}

/** The folder of them all goes with the last. Windows refuses a file for a moment while a scanner has it. */
async function removeOutput(dataDir: string, id: string): Promise<void> {
  await rm(outputFolder(dataDir, id), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => { /* the next start */ })
  await rmdir(outputFolders(dataDir)).catch(() => { /* another's is in it */ })
}

/** The output folders that have no entry in [all], of any kind: each could not be removed when its own went. */
function strays(dataDir: string, all: readonly unknown[]): string[] {
  const ids = all.map((each) => (each as { id?: unknown } | null)?.id)
  try {
    if (!lstatSync(outputFolders(dataDir)).isDirectory()) return []
    return readdirSync(outputFolders(dataDir)).filter((name) => ID.test(name) && !ids.includes(name))
  } catch {
    return [] // there is none
  }
}

/** Throws what a read of [file] is refused with, tried once; one that is not there is none. */
function tryRead(file: string): void {
  try { readFileSync(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function systemBoot(): string | null {
  if (bootId === undefined) {
    const id = currentBootId()
    // Its other form is a time: a clock that is set would end what runs.
    bootId = id.startsWith('time:') ? null : id
  }
  return bootId
}

function uptime(): number | null {
  try { return systemUptime() } catch { return null } // a sandbox refuses it
}

const procStat = (pid: number): string => readFileSync(`/proc/${pid}/stat`, 'utf8')

/** Whether [pid] ended and waits to be reaped: where nothing does that (a container's pid 1), it keeps its pid and start. */
function unreaped(pid: number, stat: EngineRunsDeps['stat']): boolean {
  try {
    const line = stat(pid)
    // `pid (comm) S ...`: comm may hold spaces and parentheses, so fields count from the LAST `)`.
    const fields = line.slice(line.lastIndexOf(')') + 2).trim().split(/\s+/)
    // Z is its first thread's state: the others may still run, and are counted (num_threads).
    return fields[0] === 'X' || (fields[0] === 'Z' && /^[01]$/.test(fields[17] ?? ''))
  } catch {
    return false // that proves nothing: it runs
  }
}

/** Windows' process table; none when it cannot be read. A process this one may not open has no row. */
const table = async (): Promise<Array<{ pid: number; startMarker: string }>> => await processRows().catch(() => null) ?? []

const startIn = (rows: Array<{ pid: number; startMarker: string }>, pid: number): string => rows.find((row) => row.pid === pid)?.startMarker ?? ''

async function processRuns(pid: number, start: string, exists: EngineRunsDeps['exists']): Promise<boolean> {
  if (!exists(pid)) return false
  if (process.platform !== 'win32') return lockOwnerAlive(pid, start)
  if (!start.startsWith('w:')) return true
  const started = startIn(await table(), pid)
  return !started.startsWith('w:') || started === start
}

/** Whether the live [pid] is another process than the one that made the lock, which says only when it did. On Windows it
 *  is when it started after that and before [now]: a start later than now says only that the clock was set back. */
export async function lockOwnerReused({ pid, since }: { pid: number; since: number }, now: number): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const started = startMarkerMs(startIn(await table(), pid))
  return started !== null && started > since + START_SLACK_MS && started <= now
}

/** Why the record could not be read or written, as an error's code. */
export function failureCode(error: unknown): string {
  if (error instanceof FileLockBusy) return 'EBUSY'
  if (error instanceof StateFileUnreadable) return error.failure
  return (error as NodeJS.ErrnoException).code ?? errorKind(error)
}

const isLeft = ({ ended, starter, past }: Standing): boolean => !ended && (past || !starter)

/** Whether an entry goes. One whose output was emptied is kept for its starter, which is not to take a part for the whole. */
const goes = ({ entry, ended, starter }: Standing): boolean => ended && (over.has(entry.id) || !(starter && (entry.emptied || cut.has(entry.id))))

const commandOf = (standing: Standing): RunningCommand => {
  const { engine, words, pid, began } = standing.entry
  return { engine, words, pid, began, left: isLeft(standing) }
}

/** The command that has [engine]'s turn. */
const holderOf = (engine: EngineName, seen: readonly Standing[]): Standing | undefined =>
  seen.find(({ ended, entry }) => !ended && entry.engine === engine)

/** A log line of [entry]'s. */
const lineOf = ({ engine, words, pid }: Entry, what: string): string => `[engine] ${engine} ${words} ${what}${pid === null ? '' : ` · pid ${pid}`}`

/** [all] with what this process knows of its own entries and the record does not say. */
const known = (all: readonly unknown[]): unknown[] => all.map((each) => isEntry(each) ? { ...each, ...unsaved.get(each.id) } : each)

export function engineRuns(dataDir: string, log: (line: string) => void = () => {}, deps: Partial<EngineRunsDeps> = {}): EngineRuns {
  const { stat = procStat } = deps
  const { exists = (pid: number) => processExists(pid) && !(process.platform === 'linux' && unreaped(pid, stat)) } = deps
  const { now, runs, sleep: pause, boot, uptime: seconds } = {
    now: () => Date.now(), sleep, runs: (pid: number, start: string) => processRuns(pid, start, exists), boot: systemBoot, uptime, ...deps,
  }
  const file = join(dataDir, 'engine-runs.json')
  const lock = join(dataDir, 'engine-runs.lock')

  // A cache: a power cut that empties it ended every command in it too.
  function read(): unknown[] | null {
    // A read that fails is tried again, and blocks this process meanwhile: once, and not at each read after.
    if (unread.has(file)) tryRead(file)
    unread.add(file)
    const all = requireState(file, jsonArray, 'cache')
    unread.delete(file)
    return all && known(all)
  }

  async function write(all: readonly unknown[]): Promise<void> {
    await atomicWriteFileAsync(file, JSON.stringify(all), 'cache')
    for (const entry of all.filter(isEntry)) {
      const mine = Object.entries(unsaved.get(entry.id) ?? {})
      // What has become known since [all] was read is not in it.
      if (mine.every(([name, value]) => entry[name as keyof Entry] === value)) unsaved.delete(entry.id)
    }
  }

  const locked = <T>(body: () => Promise<T>): Promise<T> =>
    withFileLock(lock, body, { waitMs: LOCK_WAIT_MS, reused: (owner) => lockOwnerReused(owner, now()) })

  const past = ({ began, until }: Entry): boolean => now() >= until || now() < began - CLOCK_SLACK_MS

  /** What an entry of this boot says of it. */
  function thisBoot(): Pick<Entry, 'boot' | 'uptime'> {
    const [id, ran] = [boot(), seconds()]
    return id !== null ? { boot: id } : ran !== null ? { uptime: ran } : {}
  }

  function anotherBoot(entry: Entry): boolean {
    const [id, ran] = [boot(), seconds()]
    if (entry.boot !== undefined) return id !== null && id !== entry.boot
    return entry.uptime !== undefined && ran !== null && ran + UPTIME_SLACK_S < entry.uptime
  }

  /** Judges each process once, which costs a `ps`, or Windows' whole table, and from then on asks whether it is there. */
  function judging(): Judge {
    const judged = new Map<string, Promise<boolean>>()
    return async (pid, start) => {
      const before = judged.get(`${pid} ${start}`)
      if (before) return await before && exists(pid)
      const first = runs(pid, start)
      judged.set(`${pid} ${start}`, first)
      return first
    }
  }

  async function standing(entry: Entry, judge: Judge): Promise<Standing> {
    const here = !anotherBoot(entry)
    const [alive, starter] = await Promise.all([
      here && entry.pid !== null && judge(entry.pid, entry.start),
      here && judge(entry.by, entry.byStart),
    ])
    return { entry, ended: over.has(entry.id) || !(entry.pid === null ? starter : alive), starter, past: past(entry) }
  }

  /** How each entry of [all] stands, oldest first. */
  const standings = async (all: readonly unknown[], judge = judging()): Promise<Standing[]> =>
    (await Promise.all(all.filter(isEntry).map((entry) => standing(entry, judge)))).sort((a, b) => a.entry.began - b.entry.began)

  /** [seen] as [all], read again under the lock, has them. One [seen] does not have was just written: it runs. */
  const again = (all: readonly unknown[], seen: readonly Standing[]): Standing[] => all.filter(isEntry).map((entry) => {
    const before = seen.find((each) => each.entry.id === entry.id && each.entry.pid === entry.pid)
    return { entry, ended: before?.ended ?? false, starter: before?.starter ?? true, past: past(entry) }
  })

  const sayEnded = (entry: Entry): void => log(lineOf(entry, `ended after ${howLong(now() - entry.began)}`))

  /** What a left command wrote past OUTPUT_MAX_BYTES. */
  const flood = (each: Standing): string[] => isLeft(each) ? tooMuch(dataDir, each.entry.id) : []

  /** Under the lock: takes out what ended and writes what is known; what is emptied is saved as that before. */
  async function settle(seen: readonly Standing[]): Promise<void> {
    const all = read() ?? []
    const there = again(all, seen)
    const gone = there.filter(goes)
    const floods = there.map((each) => ({ entry: each.entry, first: !each.entry.emptied, files: flood(each) }))
      .filter(({ entry, files }) => files.length > 0 || cut.has(entry.id))
    if (gone.length + floods.length === 0 && !there.some(({ entry }) => unsaved.has(entry.id))) return
    const ids = new Set(gone.map(({ entry }) => entry.id))
    for (const { entry } of floods) entry.emptied = true
    await write(all.filter((each) => !(isEntry(each) && ids.has(each.id))))
    for (const { entry, first, files } of floods) {
      cut.delete(entry.id)
      files.forEach(empty)
      if (first) log(lineOf(entry, 'wrote over 16 MiB, its output was emptied'))
    }
    for (const { entry, starter, past } of gone) {
      over.delete(entry.id)
      await removeOutput(dataDir, entry.id)
      if (entry.pid !== null && (past || !starter)) sayEnded(entry)
    }
  }

  async function tidy(seen: readonly Standing[]): Promise<void> {
    const due = (each: Standing): boolean => goes(each) || unsaved.has(each.entry.id) || cut.has(each.entry.id) || flood(each).length > 0
    if (!seen.some(due)) return
    try {
      await locked(() => settle(seen))
    } catch (error) {
      if (!FULL.includes(failureCode(error))) throw error
      // To be saved first, it needs the room it takes. Another process hears from the record alone that its own was emptied.
      const flooded = seen.filter((each) => (!each.starter || each.entry.by === process.pid) && flood(each).length > 0)
      for (const each of flooded) {
        cut.add(each.entry.id)
        flood(each).forEach(empty)
      }
      // So does what ended, and nobody is to read. Read again: one whose pid was written since [seen] runs.
      const spent = again(read() ?? [], seen).filter(({ entry, ended, starter }) => ended && (!starter || over.has(entry.id)))
      for (const { entry } of spent) await removeOutput(dataDir, entry.id)
      if (flooded.length + spent.length === 0) throw error
      await locked(() => settle(seen))
    }
  }

  async function looked(judge?: Judge): Promise<Standing[]> {
    const seen = await standings(read() ?? [], judge)
    await tidy(seen)
    return seen
  }

  /** Looks until it is [engine]'s turn, for as long as [wait] lasts: what was seen then, or what has the turn. */
  async function turn(engine: EngineName, wait: { ms: number }): Promise<{ seen: Standing[] } | { busy: RunningCommand }> {
    const judge = judging()
    for (;;) {
      const since = now()
      const seen = await looked(judge)
      const holder = holderOf(engine, seen)
      if (!holder) return { seen }
      if (holder.past || wait.ms <= 0) return { busy: commandOf(holder) }
      const step = Math.min(LOOK_MS, wait.ms)
      await pause(step)
      // A look takes time too, and a clock set back takes none away.
      wait.ms -= Math.max(step, now() - since)
    }
  }

  /** Under the lock: writes the entry, starts, completes it. null: another took the turn since [seen]. */
  async function begin<T extends { pid: number | null }>(
    { engine, words, timeMs }: EngineRunAsk, seen: readonly Standing[], start: (id: string) => T,
  ): Promise<{ id: string; began: number; run: T } | { thrown: unknown } | null> {
    const all = read() ?? []
    if (holderOf(engine, again(all, seen))) return null
    for (const id of strays(dataDir, all)) await removeOutput(dataDir, id)
    const entry: Entry = {
      id: randomUUID(), kind: 'command', engine, words,
      pid: null, start: '', by: process.pid, byStart: processStartMarker(process.pid) ?? ownStart, ...thisBoot(), began: now(), until: now() + timeMs,
    }
    await write([...all, entry])
    const nothingRuns = async (): Promise<void> => {
      // Its output first: taking the entry out needs the room.
      await removeOutput(dataDir, entry.id)
      await write(all).catch(() => { over.add(entry.id) })
    }
    let run: T
    try { run = start(entry.id) } catch (thrown) {
      await nothingRuns()
      return { thrown }
    }
    const began = now()
    if (run.pid === null) await nothingRuns()
    else {
      // It runs, whatever becomes of the write: for another process its entry, with no pid, counts while this one lives.
      unsaved.set(entry.id, { pid: run.pid, start: processStartMarker(run.pid) ?? '', began, until: began + timeMs })
      await write(known([...all, entry])).catch(() => { /* the next step that writes */ })
    }
    return { id: entry.id, began, run }
  }

  /** Windows: an exact start is in the process table alone, which takes a while to read: it is saved after the pid, and
   *  nothing waits for it. */
  async function saveStarts(id: string, pid: number): Promise<void> {
    const rows = await table()
    ownStart ||= startIn(rows, process.pid)
    if (rows.length === 0) return
    unsaved.set(id, { ...unsaved.get(id), start: startIn(rows, pid), byStart: ownStart })
    try {
      // As at its end: nothing is made once the entry, or the folder, is gone.
      if (!find(read() ?? [], id)) unsaved.delete(id)
      else {
        await locked(async () => {
          const all = read() ?? []
          if (find(all, id)) await write(all)
        })
      }
    } catch { /* the next step that writes */ }
  }

  return {
    async start(ask, start) {
      let made
      try {
        mkdirSync(dataDir, { recursive: true, mode: 0o700 })
        const wait = { ms: ask.waitMs }
        do {
          const free = await turn(ask.engine, wait)
          if ('busy' in free) return free
          made = await locked(() => begin(ask, free.seen, start))
        } while (!made)
      } catch (error) {
        return { unrecorded: failureCode(error) }
      }
      if ('thrown' in made) throw made.thrown
      if (process.platform === 'win32' && made.run.pid !== null) void saveStarts(made.id, made.run.pid)
      return made
    },

    async ended(id) {
      let [emptied, owed] = [true, false]
      const entryIn = (all: readonly unknown[] | null): Entry | undefined => {
        const entry = all ? find(all, id) : undefined
        emptied = all === null || entry?.emptied === true || cut.has(id)
        return entry
      }
      // Its output first: taking the entry out needs the room.
      await removeOutput(dataDir, id)
      try {
        // Read before the lock is made: the uninstall may have taken the record, or the folder with it.
        if (entryIn(read())) {
          await locked(async () => {
            const all = read()
            const entry = entryIn(all)
            if (!all || !entry) return
            await write(all.filter((each) => each !== entry))
            if (past(entry)) sayEnded(entry)
          })
        }
        over.delete(id)
      } catch {
        over.add(id)
        owed = true
      }
      cut.delete(id)
      unsaved.delete(id)
      return owed ? { emptied, owed } : { emptied }
    },

    async hold(engine, waitMs) {
      try {
        const free = await turn(engine, { ms: waitMs })
        return 'busy' in free ? free : null
      } catch (error) {
        return { unrecorded: failureCode(error) }
      }
    },

    async running(engine) {
      const record = probeState(file, jsonArray)
      if (record.state === 'unreadable' && record.readFailed) throw new StateFileUnreadable(basename(file), record.failure, true)
      const seen = await standings(record.state === 'ok' ? known(record.value) : [])
      return seen.filter(({ ended, entry }) => !ended && (!engine || entry.engine === engine)).map(commandOf)
    },

    async look() {
      const left = (await looked()).filter(isLeft)
      const owed = over.size === 0 ? [] : (read() ?? []).filter((each) => isEntry(each) && over.has(each.id))
      return left.length + owed.length
    },
  }
}
