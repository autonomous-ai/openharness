/**
 * Where the steps of Chief's brain are kept (devices/harness-pro/docs/chief.md, "Watching it"): `steps/<day>.jsonl`, by
 * the UTC day, a line a step. A step added to later is a second line with its id: read as laid over the first. A day past
 * PART_BYTES goes on in `<day>.1.jsonl`, so that also the oldest of one very busy day can go.
 *
 * They are kept only for who looks at them: `steps/` being there is what turns them on. `harness chief watch` says so, and `off` the
 * opposite, in a line of `settings.jsonl` ([sayKept]), which goes to every computer of the person's as Chief's other lines do, to one that
 * is off once it is back; there `steps/` is made or deleted by the newest of them (shared/share.ts).
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { appendFile, chmod, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { openTeller } from './live.js'
import { openPace } from './pace.js'
import { processExists } from '../../lib/processLiveness.js'
import { atomicWriteJson } from '../../lib/secureState.js'
import { Book } from '../shared/book.js'
import type { Log, Step, Trace } from '../types.js'

export const KEEP_DAYS = 7
export const KEEP_BYTES = 500 * 1024 * 1024
export const PART_BYTES = 50 * 1024 * 1024
/** What may wait for a slow disk. Past it a step is lost: Chief's own memory is worth more. */
export const WAITING_BYTES = 32 * 1024 * 1024

export const stepsFolder = (folder: string): string => join(folder, 'steps')

/** From now on Chief keeps its steps in [folder]: somebody watches it. */
export function keepSteps(folder: string): void { mkdirSync(stepsFolder(folder), { recursive: true, mode: 0o700 }) }
/** It keeps none any more, and those there are go. */
export function dropSteps(folder: string): void { rmSync(stepsFolder(folder), { recursive: true, force: true, maxRetries: 3 }) }

/** Whether Chief keeps its steps from now on, at every computer of theirs: done here, and written down for the others. */
export function sayKept(folder: string, is: boolean): void {
  const book = new Book(folder)
  let last: string | undefined
  // After whatever was said before, by whichever clock.
  book.news('settings', ({ steps, w }) => { if (typeof steps === 'boolean' && !(last !== undefined && last > w)) last = w })
  book.write('settings', { steps: is }, last)
  if (is) keepSteps(folder)
  else dropSteps(folder)
}

/** The day and part a file of steps is, or null for another file. */
export function stepsFile(name: string): { day: string; part: number } | null {
  const m = /^(\d{4}-\d\d-\d\d)(?:\.(\d{1,4}))?\.jsonl$/.exec(name)
  return m ? { day: m[1], part: Number(m[2] ?? 0) } : null
}

const nameOf = (day: string, part: number): string => part ? `${day}.${part}.jsonl` : `${day}.jsonl`

/** The files of steps in [dir], oldest first. */
export async function stepsFiles(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => [] as string[])
  return names.flatMap((name) => { const file = stepsFile(name); return file ? [{ name, ...file }] : [] })
    .sort((a, b) => a.day.localeCompare(b.day) || a.part - b.part).map((file) => file.name)
}

export interface StoreLimits { days: number; bytes: number; part: number; waiting: number; now: () => number }

/**
 * Writes Chief's steps in [folder], in the order they are told. The caller pays for one JSON.stringify: the disk is
 * another turn's work, and whatever goes wrong there costs the step alone, said once in the log until it works again.
 * Where nobody has ever watched, none is written.
 */
export function openTrace(folder: string, log: Log, limits: Partial<StoreLimits> = {}): Trace & { close(): Promise<void> } {
  const { days, bytes, part, waiting: most, now } = { days: KEEP_DAYS, bytes: KEEP_BYTES, part: PART_BYTES, waiting: WAITING_BYTES, now: Date.now, ...limits }
  const dir = stepsFolder(folder)
  // Letters of this start, so no two starts give one id.
  const start = now().toString(36) + randomBytes(2).toString('hex')
  let count = 0
  let waiting: string[] = []
  let waitingBytes = 0
  let writing: Promise<void> | null = null
  let closed = false
  let broken = false
  let open: { day: string; part: number; size: number } | null = null

  const fault = (error: unknown): void => {
    if (!broken) log(`steps are not written: ${(error as NodeJS.ErrnoException)?.code ?? 'error'}`)
    broken = true
  }

  async function tidy(): Promise<void> {
    const first = new Date(now() - (days - 1) * 86_400_000).toISOString().slice(0, 10)
    const files = await Promise.all((await stepsFiles(dir)).map(async (name) => ({ name, size: (await stat(join(dir, name))).size })))
    let total = files.reduce((sum, file) => sum + file.size, 0)
    // Never the one being written.
    for (const file of files.slice(0, -1)) {
      if (stepsFile(file.name)!.day >= first && total <= bytes) break
      await unlink(join(dir, file.name))
      total -= file.size
    }
  }

  /** The file to write in now. No folder is made here: Chief's own is the process's (chief/main.ts), and `steps/` is for who watches. */
  async function file(): Promise<{ path: string; size: number }> {
    const day = new Date(now()).toISOString().slice(0, 10)
    if (!open || open.day !== day || open.size >= part) {
      const last = (await stepsFiles(dir)).map((name) => stepsFile(name)!).filter((one) => one.day === day).at(-1)
      const size = last ? (await stat(join(dir, nameOf(day, last.part)))).size : 0
      open = last && size < part ? { day, part: last.part, size } : { day, part: last ? last.part + 1 : 0, size: 0 }
      const path = join(dir, nameOf(day, open.part))
      // A line cut off by a crash ends here, not in the next step.
      await appendFile(path, size && open.size ? '\n' : '', { mode: 0o600 })
      await chmod(path, 0o600)
      await tidy().catch(() => {})
    }
    return { path: join(dir, nameOf(open.day, open.part)), size: open.size }
  }

  async function drain(): Promise<void> {
    while (waiting.length) {
      const lines = waiting
      waiting = []
      waitingBytes = 0
      const text = lines.join('')
      try {
        await appendFile((await file()).path, text, { mode: 0o600, flag: 'a' })
        open!.size += Buffer.byteLength(text)
        if (broken) { log('steps are written again'); broken = false }
      } catch (error) {
        open = null
        // No `steps/`: nobody watches, and none are kept.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') fault(error)
      }
    }
    writing = null
  }

  const trace = (step: { id?: string; at?: string } & Partial<Omit<Step, 'id' | 'at'>>): string => {
    const id = step.id ?? `${start}-${(++count).toString(36)}`
    try {
      if (closed) return id
      // The first line says when. One that adds says it only when it is told to.
      const at = step.at ?? (step.id ? undefined : new Date(now()).toISOString())
      const line = `${JSON.stringify({ ...step, id, at })}\n`
      if (waitingBytes + line.length > most) { fault({ code: 'the disk is behind' }); return id }
      waiting.push(line)
      pace.step(id, step)
      waitingBytes += line.length
      writing ??= new Promise<void>((done) => setImmediate(done)).then(drain)
    } catch (error) { fault(error) }
    return id
  }
  const teller = openTeller(folder), pace = openPace(folder, log, now)
  return Object.assign(trace as Trace, {
    words: teller.words, pace: pace.is,
    async close() { closed = true; teller.close(); pace.close(); while (writing) await writing },
  })
}

/** What Chief's process says of itself, for whoever watches: `running.json`. */
export interface Running { pid: number; since: string; doing: 'no-model' | 'starting' | 'ready' }

const runningFile = (folder: string): string => join(folder, 'running.json')

/** Null as it ends. It costs Chief nothing when it cannot be written. */
export function tellRunning(folder: string, running: Omit<Running, 'pid'> | null): void {
  try {
    if (running) atomicWriteJson(runningFile(folder), { pid: process.pid, ...running }, 'cache', { mode: 0o600 })
    else rmSync(runningFile(folder), { force: true })
  } catch { /* the page then says that Chief is off */ }
}

/** Null when no Chief runs: also when it ended without a word. */
export function readRunning(folder: string): Running | null {
  try {
    const running = JSON.parse(readFileSync(runningFile(folder), 'utf8')) as Running
    return processExists(running.pid) ? running : null
  } catch { return null }
}
