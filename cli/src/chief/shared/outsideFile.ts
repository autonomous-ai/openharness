/**
 * The agents outside Harness, from the devices' process to Listen, each in a process of its own: `outside.json` in Chief's folder.
 * The devices' process writes who they are, where each one's conversation is and how it stands; Listen reads their words there.
 * What they stand at goes the other way in statesFile.ts. A path is in this file and goes no further.
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { uptime } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { PROCESS_ENGINES, type ProcessEngine } from '../../engines/types.js'
import { cutText } from '../../lib/cleanText.js'
import { errorKind } from '../../lib/log.js'
import { watchReplaced } from '../../lib/replacedFile.js'
import { atomicWriteFileAsync, jsonObject, probeState } from '../../lib/secureState.js'
import { redact } from '../listen/redact.js'
import type { ChiefState, Log } from '../types.js'

export const OUTSIDE_FILE = 'outside.json'
/** From one write to the next, for the rows of many agents at work; and after the file is another, for the reader. */
const NEXT_MS = 250
const SOON_MS = 50
/** After a write that failed, and until the writer sees that its file is not the one it wrote: well within GONE_MS. */
const AGAIN_MS = 5_000
/** How long the rows of before serve while the file is broken or gone. */
const GONE_MS = 60_000
/** More agents than are open outside Harness on one computer. */
export const ROWS_MOST = 200
const NAME_MOST = 200
/** Of so many of the last words that Harness gave one it is known, and for so long: an agent at work takes them only once its turn is over. */
const GIVEN_MOST = 20
export const GIVEN_MS = 86_400_000
const PATH_MOST = 4_096

const STATES = ['working', 'idle', 'asking', 'failed', 'stopped'] as const satisfies readonly ChiefState[]
const KINDS = ['leave', 'question'] as const

export interface OutsideRow {
  /** Made of its engine and conversation (cable/hosts/observed.ts `observedAgentId`), so the same after any restart. */
  id: string
  engine: ProcessEngine
  conversation: string
  /** Its conversation's own file, or the store that holds it with others. Neither where its words may not be read. */
  path?: string
  store?: string
  name: string
  /** By its name alone. */
  folder: string
  /** The app it is in, by name. Empty where nobody knows it: it is in a tmux. */
  app: string
  state: (typeof STATES)[number]
  /** Since when it stands so, ISO. */
  since: string
  /** What it waits for. Never its words: for leave to run a command they are the command. */
  question?: { id: string; kind: (typeof KINDS)[number] }
  /** A terminal holds its process, and a person is or was at it (cable/hosts/personsRun.ts, personsTerminal.ts). */
  hasTerminal: boolean
  /** Of one in a terminal, ISO: what is typed there is the person's from the first to the second, or until it is over. Before and after
   *  it is nobody's that is known: another process had the conversation, or they left it to run where a script may type. What the
   *  agent says is its own all the same. */
  from?: string
  until?: string
  /** Since when the person was away before `from`, ISO, where they had it before that too: what was typed between the two is nobody's
   *  that is known. Of the last time alone. */
  awaySince?: string
  /** The process that a person has or had before them, by a digest: after another start of the devices it is known again. */
  process?: string
  /** When the dial last sent it a Clarify, ISO: the prompt at that time is not the person's. */
  clarifiedAt?: string
  /** What Harness put into its engine's queue of late, for the person, and when, ISO, the newest last: the engine tells of none who put
   *  it there. By a digest (`givenDigest`), never the words. */
  given?: Given[]
}
export interface Given { at: string; words: string }

/** What words in an engine's queue are known by when they come: it may keep their spaces otherwise. */
export const givenDigest = (words: string): string => createHash('sha256').update(words.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 32)

/** A UUID of version 5 and nothing else: a file's name on every system, and never the id of an agent of Harness, which is of version 4. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export const isOutsideId = (id: string): boolean => ID.test(id)
/** An engine's own id: no path. */
const PLAIN = /^[\w:.-]{1,200}$/
const DIGEST = /^[0-9a-f]{32}$/
const oneOf = <T extends string>(all: readonly T[], value: unknown): T | undefined => all.find((one) => one === value)
/** Masked before it is cut to its length: of a key that was cut, no pattern would know the rest. */
const nameIn = (value: string): string => cutText(redact(value), NAME_MOST)
const isPlace = (value: unknown): value is string => typeof value === 'string' && value.length <= PATH_MOST && isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value)
/** Undefined for none, and for a year that no order by letters holds for. */
function timeIn(value: unknown): string | undefined {
  const time = typeof value === 'string' && value.length <= 40 ? Date.parse(value) : NaN
  return time >= 0 && time < 253_402_300_800_000 ? new Date(time).toISOString() : undefined
}

/** Its id may be made of the question's words: it only has to be the same each time. */
function questionIn(value: unknown): OutsideRow['question'] {
  const { id, kind } = (value ?? {}) as Record<string, unknown>, known = oneOf(KINDS, kind)
  if (typeof id !== 'string' || !id || !known) return undefined
  return { id: DIGEST.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 32), kind: known }
}

/** Undefined where it is no such list. */
function givenIn(value: unknown): Given[] | undefined {
  if (!Array.isArray(value)) return undefined
  const all = value.slice(-GIVEN_MOST).map((one): Given | undefined => {
    const { at, words } = (one ?? {}) as Record<string, unknown>, time = timeIn(at)
    return time && typeof words === 'string' && DIGEST.test(words) ? { at: time, words } : undefined
  })
  return all.every((one) => one !== undefined) ? all : undefined
}

/** [value] with what a row may hold and nothing else, as it is written and as it is read. Null where any of it is wrong. */
function rowIn(value: unknown): OutsideRow | null {
  const { id, engine, conversation, path, store, name, folder, app, state, since, question, hasTerminal, from, until, awaySince, process: run, clarifiedAt, given } = (value ?? {}) as Record<string, unknown>
  const ours = oneOf(PROCESS_ENGINES, engine), stands = oneOf(STATES, state), at = timeIn(since), asked = questionIn(question), begun = timeIn(from), left = timeIn(until), away = timeIn(awaySince), clarified = timeIn(clarifiedAt), gave = givenIn(given)
  if (typeof id !== 'string' || !ID.test(id) || !ours || typeof conversation !== 'string' || !PLAIN.test(conversation)) return null
  if (typeof name !== 'string' || typeof folder !== 'string' || typeof app !== 'string' || !stands || !at || typeof hasTerminal !== 'boolean') return null
  if ((path !== undefined && !isPlace(path)) || (store !== undefined && !isPlace(store)) || (path !== undefined && store !== undefined)) return null
  if ((question !== undefined && !asked) || (from !== undefined && !begun) || (until !== undefined && !left) || (awaySince !== undefined && !away) || (run !== undefined && !(typeof run === 'string' && DIGEST.test(run))) || (clarifiedAt !== undefined && !clarified) || (given !== undefined && !gave)) return null
  return {
    id, engine: ours, conversation, ...(path !== undefined && { path }), ...(store !== undefined && { store }),
    name: nameIn(name), folder: nameIn(folder.split(/[\\/]/).filter(Boolean).at(-1) ?? ''), app: nameIn(app),
    state: stands, since: at, ...(asked && { question: asked }), hasTerminal, ...(begun && { from: begun }), ...(left && { until: left }), ...(away && { awaySince: away }), ...(run !== undefined && { process: run as string }), ...(clarified && { clarifiedAt: clarified }), ...(gave?.length && { given: gave }),
  }
}

/** The first of [values] that are whole, each agent once. */
function rowsIn(values: readonly unknown[]): OutsideRow[] {
  const rows = new Map<string, OutsideRow>()
  for (const value of values) {
    if (rows.size === ROWS_MOST) break
    const row = rowIn(value)
    if (row && !rows.has(row.id)) rows.set(row.id, row)
  }
  return [...rows.values()]
}

/** Null: there is none, or none that is whole. [isOfBefore]: written before this computer started. */
function savedIn(path: string): { rows: OutsideRow[]; at: number; isOfBefore: boolean } | null {
  const read = probeState(path, jsonObject)
  if (read.state !== 'ok' || !Array.isArray(read.value.rows)) return null
  try {
    const { mtimeMs } = statSync(path), at = timeIn(read.value.at)
    return { rows: rowsIn(read.value.rows), at: at ? Date.parse(at) : mtimeMs, isOfBefore: mtimeMs < Date.now() - uptime() * 1_000 }
  } catch { return null }
}

/** Until when the devices knew how those rows stand: a start of theirs writes the file anew, and knows nothing more. 0 for no file. */
export const outsideKnownAt = (folder: string): number => savedIn(join(folder, OUTSIDE_FILE))?.at ?? 0

/** As one of which nobody knows yet whether it runs. */
const stopped = ({ question: _, ...row }: OutsideRow): OutsideRow => ({ ...row, state: 'stopped', hasTerminal: false })

/** [tell]: all there are now, the first ones kept where there are too many. [close] resolves once the last of it is written. */
export interface OutsideKeeper { tell(rows: readonly OutsideRow[]): void; close(): Promise<void> }

/** The devices' half. Until it is first told, the rows of before stay, as ones that don't run: those who knew are gone. On Windows
 *  it is in the core's process, so no write holds that up. */
export function keepOutside({ folder, log }: { folder: string; log: Log }): OutsideKeeper {
  const path = join(folder, OUTSIDE_FILE), before = savedIn(path)
  /** Which file is there: another after every write, by whomever. */
  const placeNow = (): string => { try { const { ino, mtimeNs, size } = statSync(path, { bigint: true }); return `${ino} ${mtimeNs} ${size}` } catch { return '' } }
  const isThere = (content: string): boolean => { try { return readFileSync(path, 'utf8') === content } catch { return false } }
  let at = before?.at ?? 0, rows: readonly OutsideRow[] | undefined, written: string | undefined, place = '', writtenAt = -Infinity
  let stop: (() => void) | undefined, timer: NodeJS.Timeout | undefined, running: Promise<void> | undefined, isDue = false, isOver = false, hasFailed = false
  /** How many rows it could not hold, each number told of once. */
  const leftOut = new Set([0])
  /** False: it is to be tried again. */
  const write = async (): Promise<boolean> => {
    if (!rows) return true
    const whole = rowsIn(rows), left = rows.length - whole.length
    if (!leftOut.has(left)) log(`[chief] agents outside Harness that can't be written down: ${left}`)
    leftOut.add(left)
    const text = JSON.stringify(whole)
    if (text === written) return true
    writtenAt = performance.now()
    const content = JSON.stringify({ at: new Date(at).toISOString(), rows: whole })
    try {
      await atomicWriteFileAsync(path, content, 'cache')
      hasFailed = false
      // From here on, not before: a folder without the file takes a second to be watched, and what went in that time nobody would see.
      if (!isOver) stop ??= watchReplaced(path, AGAIN_MS, look)
      place = placeNow()
      // Another may be there already, before this one was looked at: that was taken for ours, and stayed for good.
      const isOurs = isThere(content)
      written = isOurs ? text : undefined
      return isOurs
    } catch (error) {
      if (!hasFailed) log(`[chief] the agents outside Harness were not written down, and are tried again · ${errorKind(error)}`)
      hasFailed = true
      return false
    }
  }
  const writeIn = (ms: number): void => {
    if (isOver) return
    if (running) { isDue = true; return }
    timer ??= setTimeout(() => {
      timer = undefined
      running = write().then((isWritten) => {
        running = undefined
        if (isDue || !isWritten) { isDue = false; writeIn(isWritten ? NEXT_MS : AGAIN_MS) }
      })
    }, Math.max(0, writtenAt + ms - performance.now()))
  }
  /** Broken, or gone with Chief's folder: nobody else writes it, and the agents may stand as they do for hours. */
  const look = (): void => {
    if (written === undefined || placeNow() === place) return
    written = undefined
    writeIn(NEXT_MS)
  }
  const tell = (next: readonly OutsideRow[]): void => { rows = next; writeIn(NEXT_MS) }
  // Of before this computer started it stays as old as it is, for the reader to tell.
  if (before && !before.isOfBefore) tell(before.rows.map(stopped))
  return { tell(next) { at = Date.now(); tell(next) }, async close() { isOver = true; stop?.(); clearTimeout(timer); await running; written = undefined; await write() } }
}

/** [rows]: null until there was a list, whatever is in it. [look] reads it now: that it is another is seen a moment later. */
export interface OutsideFile { rows(): OutsideRow[] | null; look(): void; close(): void }

/** Listen's half. [changed]: the rows are others. */
export function openOutsideFile({ folder, changed }: { folder: string; changed(): void }): OutsideFile {
  const path = join(folder, OUTSIDE_FILE)
  let rows: OutsideRow[] | null = null, missing: NodeJS.Timeout | undefined
  const set = (next: OutsideRow[]): void => {
    if (JSON.stringify(next) === JSON.stringify(rows)) return
    rows = next
    changed()
  }
  const look = (): void => {
    const now = savedIn(path)
    if (now && !now.isOfBefore) { clearTimeout(missing); missing = undefined; set(now.rows); return }
    // One minute for them all: it does not begin again with each look.
    if (missing || !(now ?? rows)) return
    missing = setTimeout(() => set([]), GONE_MS)
    if (now) set(now.rows.map(stopped))
  }
  const stop = watchReplaced(path, SOON_MS, look)
  look()
  return { rows: () => rows, look, close() { stop(); clearTimeout(missing) } }
}
