/**
 * Which subagents run for a lead, by id, as its hooks say: the core keeps one for a pane's session
 * (core/turns/turnHooks.ts), the devices one for an agent outside a pane (cable/hosts/observed.ts). A number of them went
 * wrong at every prompt, and Claude Code hands its lead each subagent's answer as one: a lead was told finished while its
 * others worked on (#6054). At each Stop Claude Code lists what runs, and that list is the last word.
 *
 * Each hook is a process of its own, and a slow daemon can take two out of order: the one its engine ran later wins, not
 * the one that arrived later.
 */
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import type { SubagentFiles } from '../facets/hooks.js'
import { transcriptStat, windowsShape } from './transcriptOpen.js'

/** Subagents of a lead kept at most: a start past it is not counted. hook/notify.mjs keeps a copy, and one of the id's
 *  shape, which its spec holds equal. */
export const SUBAGENTS_MAX = 64
/** Subagents running with no hook and no progress for this long, and no write of their own, lost their end: none runs. */
export const SUBAGENT_TIMEOUT_MS = 600_000
/** The read of their writes is waited on this long: a stat can hang on a stalled network share. */
export const WRITES_WAIT_MS = 5_000
/** A session's workflow runs looked through for a workflow's agents, at most. */
const RUNS_READ = 64
/** An id names a file of the subagent's (`subagentFile`): a short name, never a path. */
export const SUBAGENT_ID = /^[\w.@-]{1,64}$/

export const isSubagentId = (value: unknown): value is string => typeof value === 'string' && SUBAGENT_ID.test(value)

/** What a Stop says runs. */
export interface RunningList {
  ids: string[]
  /** Something else runs whose agents the list does not name (a workflow, a teammate, a type the hook does not know). */
  unnamed?: true
}

/** A list as a hook sent it, checked; none when any of it is not one. */
export function runningList(value: unknown): RunningList | undefined {
  const { ids, unnamed } = (value ?? {}) as { ids?: unknown; unnamed?: unknown }
  if (!Array.isArray(ids) || ids.length > SUBAGENTS_MAX || !ids.every(isSubagentId)) return undefined
  if (unnamed !== undefined && unnamed !== true) return undefined
  return { ids, ...(unnamed ? { unnamed } : {}) }
}

export class RunningSubagents {
  /** Each one that runs, and when the hook that said so last ran; `listed` when that was a Stop's list. */
  private running = new Map<string, { at: number; listed?: true }>()
  /** When each stop ran, for a start or a list run before it that arrives after: the last SUBAGENTS_MAX. */
  private readonly stopped = new Map<string, number>()
  /** When the latest list ran, and the latest that named all there was. */
  private listedAt?: number
  private wholeAt?: number
  /** Those their lead launched in the background, the last SUBAGENTS_MAX: they outlive its turn. */
  private readonly background = new Set<string>()
  /** When the latest Esc stopped their lead. */
  private interruptedAt?: number
  /** Those of an older hook script, which says no id: a number, up at a start and down at a stop. */
  private count = 0
  /** When a stop taken with none counted ran: a start its engine ran before, taken after, is its. */
  private countStopAt?: number
  /** The read of their writes that has not ended: `waited` on, or `hung` past WRITES_WAIT_MS. */
  private reading?: 'waited' | 'hung'

  constructor(private readonly now: () => number = () => Date.now()) {}

  get size(): number { return this.running.size + this.count }

  /** Whether [said] is later than a hook run at [at]. A time later than now, taken before the wall clock was set back (an
   *  NTP correction), orders nothing. */
  private after(said: number | undefined, at: number): boolean { return said !== undefined && said > at && said <= this.now() }

  /** False when it is not counted: SUBAGENTS_MAX run. */
  start(id: string | undefined, at: number | undefined): boolean {
    if (id === undefined || at === undefined) {
      if ((at ?? Infinity) < (this.countStopAt ?? 0)) this.countStopAt = undefined
      else if (this.size < SUBAGENTS_MAX) this.count++
      else return false
      return true
    }
    const said = this.running.get(id)
    // Over already: its stop, a list of all that ran, or the Esc that ended it with its lead, came first.
    if (this.after(this.stopped.get(id), at) || (!said && this.after(this.wholeAt, at))
      || (!said && !this.inBackground(id) && this.after(this.interruptedAt, at))) return true
    if (!said && this.size >= SUBAGENTS_MAX) return false
    if (!this.after(said?.at, at)) this.running.set(id, { at })
    return true
  }

  /** One started before this run of the daemon can stop in it. */
  stop(id: string | undefined, at: number | undefined): void {
    if (id === undefined || at === undefined) {
      if (this.count) this.count--
      else this.countStopAt = at
      return
    }
    if (this.after(this.running.get(id)?.at, at) || this.after(this.stopped.get(id), at)) return
    this.running.delete(id)
    this.stopped.delete(id)
    this.stopped.set(id, at)
    if (this.stopped.size > SUBAGENTS_MAX) this.stopped.delete(this.stopped.keys().next().value!)
  }

  /**
   * A Stop's list, run at [at]: those it names run, and no other but one whose own start ran after it. With `unnamed`
   * one known by its start alone stays too, until its stop or a later list: the list cannot name it. One a list named
   * before, it can.
   */
  list({ ids, unnamed }: RunningList, at: number | undefined): void {
    if (at === undefined || this.after(this.listedAt, at)) return
    const next = new Map<string, { at: number; listed?: true }>()
    for (const id of ids) if (!this.after(this.stopped.get(id), at)) next.set(id, { at, listed: true })
    for (const [id, said] of this.running) {
      const later = this.after(said.at, at)
      if (next.has(id) ? later : (later || (unnamed && !said.listed)) && next.size < SUBAGENTS_MAX) next.set(id, said)
    }
    this.running = next
    this.listedAt = at
    if (unnamed) { this.count = Math.min(this.count, SUBAGENTS_MAX - next.size); return }
    this.count = 0
    this.wholeAt = at
    // A start run before this list is over by the list itself.
    for (const [id, stop] of this.stopped) if (!this.after(stop, at)) this.stopped.delete(id)
  }

  /** A new prompt, its hook run at [at]. A session that sends lists says at its next Stop what runs; in any other a stop
   *  that was lost keeps the number no longer, but one whose own hook ran after the prompt is the new turn's and stays. */
  prompt(at = Infinity): void {
    if (this.listedAt !== undefined) return
    this.count = 0
    for (const [id, said] of this.running) if (!this.after(said.at, at)) this.running.delete(id)
  }

  /** The lead's call of it was answered. While it runs that is a launch in the background; its hook can land after. */
  launched(id: string): void {
    this.background.add(id)
    if (this.background.size > SUBAGENTS_MAX) this.background.delete(this.background.keys().next().value!)
  }

  /** It outlives its lead's turn: launched so, or named by a Stop. */
  inBackground(id: string): boolean { return this.background.has(id) || !!this.running.get(id)?.listed }

  /** An Esc stopped the lead, at [at]. Claude Code (2.1.358) ends the subagents it waited on with it, and sends no stop for
   *  them; those in the background run on and send their own, and one whose start ran after the Esc is not of the turn it
   *  ended. A number tells none apart. */
  interrupted(at = Infinity): void {
    this.count = 0
    this.interruptedAt = at
    for (const [id, said] of this.running) if (!this.inBackground(id) && !this.after(said.at, at)) this.running.delete(id)
  }

  /** All of them, or with [until] those whose hook ran by then. A number tells none apart. */
  clear(until = Infinity): void {
    this.count = 0
    for (const [id, said] of this.running) if (!this.after(said.at, until)) this.running.delete(id)
  }

  /**
   * Nothing was heard of them for SUBAGENT_TIMEOUT_MS. A subagent sends no hook while it works, but its transcript grows:
   * [settle] is given when the running ones last wrote, when that is within the limit, and nothing when none runs any
   * more. With none to read it is called at once; else after the read, which the caller does not wait on, one at a time.
   * While one hangs past its wait no other starts, as each would hold one more of the process's few file threads: a
   * later limit is told nothing, at once, or its turn would stay open for good.
   */
  atLimit(read: ((ids: string[]) => Promise<number | undefined>) | undefined, settle: (wroteAt?: number) => void): void {
    if (this.reading === 'waited') return
    if (this.reading || !read || !this.running.size) return settle()
    const ended = read([...this.running.keys()]).catch(() => undefined).finally(() => { this.reading = undefined })
    this.reading = 'waited'
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => { this.reading = 'hung'; resolve(undefined) }, WRITES_WAIT_MS)
      timer.unref()
    })
    void Promise.race([ended, late]).then((wroteAt) => {
      clearTimeout(timer)
      settle(wroteAt !== undefined && this.now() - wroteAt < SUBAGENT_TIMEOUT_MS ? wroteAt : undefined)
    }).catch((error) => { console.error('[turn] subagent limit failed:', errorKind(error)) })
  }
}

/** A subagent's own transcript, beside its session's. */
export function subagentFile({ folder, prefix }: SubagentFiles, transcriptPath: string, id: string): string {
  return join(transcriptPath.replace(/\.jsonl$/, ''), folder, `${prefix}${id}.jsonl`)
}

/** When any of [ids] last wrote to its transcript (epoch ms); none when none can be read. One file at a time, so a
 *  stalled disk holds one of the process's file threads, not all. */
export async function newestWrite(files: SubagentFiles, transcriptPath: string, ids: string[],
  platform: NodeJS.Platform = process.platform): Promise<number | undefined> {
  const shape = windowsShape(transcriptPath, platform)
  if (shape && shape !== 'share') return undefined
  let newest: number | undefined
  const read = async (path: string): Promise<boolean> => {
    try { newest = Math.max(newest ?? 0, Math.floor((await transcriptStat(path)).mtimeMs)); return true } catch { return false }
  }
  const left = new Set<string>()
  for (const id of ids) {
    const path = subagentFile(files, transcriptPath, id)
    if (!await read(path)) left.add(basename(path))
  }
  if (!left.size) return newest
  // Not there: a workflow's agents write in their run's folder.
  const names = (path: string): Promise<string[]> => readdir(path).catch(() => [])
  const runs = join(dirname(subagentFile(files, transcriptPath, '')), files.runs)
  for (const run of (await names(runs)).slice(0, RUNS_READ)) {
    for (const name of await names(join(runs, run))) if (left.delete(name)) await read(join(runs, run, name))
  }
  return newest
}
