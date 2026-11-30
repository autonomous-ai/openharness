/**
 * The record of the engines' commands that Harness runs (`codex plugin add`, `claude mcp list`), in the data folder: one
 * entry a running command, from every Harness process. A command can be saving the person's login, so none is ever ended,
 * and two of one engine never run at once, whatever their homes: each takes its turn from this record, and it is the
 * command itself that holds it, for as long as its process lives. One past its time, or whose starter is gone, is left:
 * it goes on.
 *
 * An entry is written before its command is started and completed with its pid after, both under one lock, so what runs
 * is always in it. What cannot be recorded is not started. The file holds no path, argument or output.
 */
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { howLong, type EngineName } from './engineLines.js'
import { FileLockBusy, withFileLock } from './fileLock.js'
import { errorKind } from './log.js'
import { lockOwnerAlive, processExists, processStartMarker } from './processLiveness.js'
import { startedNoLaterThan, startMarkerMs } from './processProof.js'
import { processRows } from './processTable.js'
import { atomicWriteFileAsync, jsonArray, probeState, requireState, StateFileUnreadable } from './secureState.js'

export interface RunningCommand { engine: EngineName; words: string; pid: number | null; began: number; left: boolean }

export type EngineHold = { busy: RunningCommand } | { unrecorded: string }

export interface EngineRunAsk { engine: EngineName; words: string; timeMs: number; waitMs: number }

export interface EngineRuns {
  /** Waits up to waitMs for this engine's turn. [start] runs under the lock, after the entry is written; what it throws
   *  is thrown, the entry gone. */
  start<T extends { pid: number | null }>(ask: EngineRunAsk, start: (id: string) => T): Promise<{ id: string; began: number; run: T } | EngineHold>
  /** The command ended: its entry and output files go; whether its output had been emptied, or nothing can say it was
   *  not. Makes nothing in a folder that is gone. */
  ended(id: string): Promise<{ emptied: boolean }>
  /** Waits for [engine]'s turn as start does, and starts nothing. null: free. */
  hold(engine: EngineName, waitMs: number): Promise<EngineHold | null>
  /** What runs, oldest first; none when the record cannot be read. Writes nothing. */
  running(engine?: EngineName): Promise<RunningCommand[]>
  /** Takes out what ended, empties what a left command wrote past OUTPUT_MAX_BYTES; how many are left. Throws when the
   *  record cannot be read or written. */
  look(): Promise<number>
}

export interface EngineRunsDeps {
  now(): number
  sleep(ms: number): Promise<unknown>
  /** Whether [pid] is still the process that started at [start] (off Windows), or no later than [by] (on Windows). */
  runs(pid: number, start: string, by: number): Promise<boolean>
  /** Linux: what `/proc/<pid>/stat` says. Throws when it cannot be read. */
  stat(pid: number): string
}

/** [by]: its starter's pid. [until]: when its time is up. [emptied]: what it wrote was, at least once. */
interface Entry {
  id: string; kind: 'command'; engine: EngineName; words: string
  pid: number | null; start: string; by: number; byStart: string; began: number; until: number; emptied?: true
}

/** How an entry stands. [ended]: its process is gone, or it has none and its starter is gone. [past]: its time is up. */
interface Standing { entry: Entry; ended: boolean; starter: boolean; past: boolean }

const OUTPUT_MAX_BYTES = 16 * 1024 * 1024
const LOCK_WAIT_MS = 5_000
const LOOK_MS = 250
const ID = /^[0-9a-f-]{36}$/

/** Ended, as this process knows, and not taken out of its record (the disk was full): until then no pid in it says so. */
const over = new Set<string>()

/** An entry this version knows; another's kind is kept as it is. Its id names a folder that is removed. */
function isEntry(value: unknown): value is Entry {
  const { id, kind, engine } = (value ?? {}) as Record<string, unknown>
  return typeof id === 'string' && ID.test(id) && kind === 'command' && (engine === 'claude' || engine === 'codex')
}

export function outputFolder(id: string): string {
  return join(tmpdir(), `harness-engine-${id}`)
}

/** [id]'s output files past OUTPUT_MAX_BYTES, none by a link. */
function tooMuch(id: string): string[] {
  const folder = outputFolder(id)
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

/** Windows refuses a file for a moment while a scanner has it. */
async function removeOutput(id: string): Promise<void> {
  await rm(outputFolder(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => { /* the OS clears temporary folders */ })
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

async function processRuns(pid: number, start: string, by: number, stat: EngineRunsDeps['stat']): Promise<boolean> {
  if (process.platform !== 'win32') return lockOwnerAlive(pid, start) && !(process.platform === 'linux' && unreaped(pid, stat))
  if (!processExists(pid)) return false
  const row = (await processRows().catch(() => null))?.find((each) => each.pid === pid)
  // No table, no row (a process this one may not open has none) and no start prove nothing: it runs.
  return !row || startMarkerMs(row.startMarker) === null || startedNoLaterThan(row, by)
}

function failureCode(error: unknown): string {
  if (error instanceof FileLockBusy) return 'EBUSY'
  if (error instanceof StateFileUnreadable) return error.failure
  return (error as NodeJS.ErrnoException).code ?? errorKind(error)
}

const isLeft = ({ ended, starter, past }: Standing): boolean => !ended && (past || !starter)

/** Whether an entry goes. One whose output was emptied is kept for its starter, which is not to take a part for the whole. */
const goes = ({ entry, ended, starter }: Standing): boolean => ended && (over.has(entry.id) || !(entry.emptied && starter))

const commandOf = (standing: Standing): RunningCommand => {
  const { engine, words, pid, began } = standing.entry
  return { engine, words, pid, began, left: isLeft(standing) }
}

/** The command that has [engine]'s turn. */
const holderOf = (engine: EngineName, seen: readonly Standing[]): Standing | undefined =>
  seen.find(({ ended, entry }) => !ended && entry.engine === engine)

export function engineRuns(dataDir: string, log: (line: string) => void = () => {}, deps: Partial<EngineRunsDeps> = {}): EngineRuns {
  const { stat = procStat } = deps
  const { now, runs, sleep: pause } = {
    now: () => Date.now(), sleep, runs: (pid: number, start: string, by: number) => processRuns(pid, start, by, stat), ...deps,
  }
  const file = join(dataDir, 'engine-runs.json')
  const lock = join(dataDir, 'engine-runs.lock')

  // A cache: a power cut that empties it ended every command in it too.
  const read = (): unknown[] | null => requireState(file, jsonArray, 'cache')
  const write = (all: readonly unknown[]): Promise<boolean> => atomicWriteFileAsync(file, JSON.stringify(all), 'cache')
  const locked = <T>(body: () => Promise<T>): Promise<T> =>
    withFileLock(lock, body, { waitMs: LOCK_WAIT_MS, reused: async ({ pid, since }) => !(await runs(pid, '', since)) })

  async function standing(entry: Entry): Promise<Standing> {
    const [alive, starter] = await Promise.all([
      entry.pid !== null && runs(entry.pid, entry.start, entry.began),
      runs(entry.by, entry.byStart, entry.began),
    ])
    return { entry, ended: over.has(entry.id) || !(entry.pid === null ? starter : alive), starter, past: now() >= entry.until }
  }

  /** How each entry of [all] stands, oldest first. */
  const standings = async (all: readonly unknown[]): Promise<Standing[]> =>
    (await Promise.all(all.filter(isEntry).map(standing))).sort((a, b) => a.entry.began - b.entry.began)

  /** [seen] as [all], read again under the lock, has them. One [seen] does not have was just written: it runs. */
  const again = (all: readonly unknown[], seen: readonly Standing[]): Standing[] => all.filter(isEntry).map((entry) => {
    const known = seen.find((each) => each.entry.id === entry.id && each.entry.pid === entry.pid)
    return { entry, ended: known?.ended ?? false, starter: known?.starter ?? true, past: now() >= entry.until }
  })

  const sayEnded = ({ engine, words, began, pid }: Entry): void => log(`[engine] ${engine} ${words} ended after ${howLong(now() - began)} · pid ${pid}`)

  async function tidy(seen: readonly Standing[]): Promise<void> {
    const tooMuchOf = (each: Standing): string[] => isLeft(each) ? tooMuch(each.entry.id) : []
    if (!seen.some((each) => goes(each) || tooMuchOf(each).length > 0)) return
    await locked(async () => {
      const all = read() ?? []
      const there = again(all, seen)
      const gone = there.filter(goes)
      const floods = there.map((each) => ({ entry: each.entry, first: !each.entry.emptied, files: tooMuchOf(each) }))
        .filter(({ files }) => files.length > 0)
      if (gone.length + floods.length === 0) return
      const ids = new Set(gone.map(({ entry }) => entry.id))
      for (const { entry } of floods) entry.emptied = true
      await write(all.filter((each) => !(isEntry(each) && ids.has(each.id))))
      for (const { entry, starter, past } of gone) {
        over.delete(entry.id)
        await removeOutput(entry.id)
        if (entry.pid !== null && (past || !starter)) sayEnded(entry)
      }
      for (const { entry, first, files } of floods) {
        files.forEach(empty)
        if (first) log(`[engine] ${entry.engine} ${entry.words} wrote over 16 MiB, its output was emptied · pid ${entry.pid}`)
      }
    })
  }

  async function looked(): Promise<Standing[]> {
    const seen = await standings(read() ?? [])
    await tidy(seen)
    return seen
  }

  /** Looks until it is [engine]'s turn, for as long as [wait] lasts: what was seen then, or what has the turn. */
  async function turn(engine: EngineName, wait: { ms: number }): Promise<{ seen: Standing[] } | { busy: RunningCommand }> {
    for (;;) {
      const since = now()
      const seen = await looked()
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
    const entry: Entry = {
      id: randomUUID(), kind: 'command', engine, words,
      pid: null, start: '', by: process.pid, byStart: processStartMarker(process.pid) ?? '', began: now(), until: now() + timeMs,
    }
    await write([...all, entry])
    const nothingRuns = async (): Promise<void> => {
      await write(all).catch(() => { over.add(entry.id) })
      await removeOutput(entry.id)
    }
    let run: T
    try { run = start(entry.id) } catch (thrown) {
      await nothingRuns()
      return { thrown }
    }
    const began = now()
    if (run.pid === null) await nothingRuns()
    else {
      const complete: Entry = { ...entry, pid: run.pid, start: processStartMarker(run.pid) ?? '', began, until: began + timeMs }
      // It runs, whatever becomes of this: with no pid its entry counts while this process lives.
      await write([...all, complete]).catch(() => {})
    }
    return { id: entry.id, began, run }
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
      return made
    },

    async ended(id) {
      let emptied = true
      try {
        // Read before the lock is made: the uninstall may have taken the record, or the folder with it.
        if (read() !== null) {
          await locked(async () => {
            const all = read()
            if (all === null) return
            const entry = all.filter(isEntry).find((each) => each.id === id)
            emptied = entry?.emptied === true
            if (!entry) return
            await write(all.filter((each) => each !== entry))
            if (now() >= entry.until) sayEnded(entry)
          })
        }
      } catch {
        over.add(id)
      }
      await removeOutput(id)
      return { emptied }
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
      const seen = await standings(record.state === 'ok' ? record.value : [])
      return seen.filter(({ ended, entry }) => !ended && (!engine || entry.engine === engine)).map(commandOf)
    },

    async look() {
      return (await looked()).filter(isLeft).length
    },
  }
}
