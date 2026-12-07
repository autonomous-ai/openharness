import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The climb and the audit run on a person's own logins, whose usage windows they share with that person's work. */
export const DAY_CAPS = { claude: 600, codex: 300 } as const

/** Claude Code units (agent runs, probes, judge, proposer and audit calls) and Codex runs. */
export interface Units { claude: number; codex: number }

export const LEDGER_FILE = join(import.meta.dirname, '..', 'climb-ledger.jsonl')
export const LOCK_FILE = join(import.meta.dirname, '..', 'climb.lock')

type Line = ({ kind: 'reserve'; day: string } | { kind: 'settle' }) & { id: string } & Units

/** What a day used: each settled pass as it settled, and each reservation with no settle in full, since a pass that was killed
 *  spent what it spent and never said so. A settle counts on its reservation's day, so a pass that ran past 07:00 counts once. */
export function usedOn(file: string, day: string): Units {
  const reserved = new Map<string, Units & { day: string }>()
  const settled = new Map<string, Units>()
  for (const line of linesOf(file)) {
    if (line.kind === 'reserve') reserved.set(line.id, line)
    else settled.set(line.id, line)
  }
  const used = { claude: 0, codex: 0 }
  for (const [id, reservation] of reserved) {
    if (reservation.day !== day) continue
    const { claude, codex } = settled.get(id) ?? reservation
    used.claude += claude
    used.codex += codex
  }
  return used
}

/** Books a pass's units before it starts. */
export function reserve(file: string, e: { id: string; day: string; who: string } & Units): void {
  append(file, { kind: 'reserve', at: new Date().toISOString(), ...e })
}

/** Books what a reserved pass used, read back from its rows. */
export function settle(file: string, e: { id: string } & Units): void {
  append(file, { kind: 'settle', at: new Date().toISOString(), ...e })
}

function append(file: string, line: object): void {
  const text = readOrEmpty(file)
  // A line torn by a killed writer stays a line of its own, so this one still reads.
  const apart = text === '' || text.endsWith('\n') ? '' : '\n'
  appendFileSync(file, `${apart}${JSON.stringify(line)}\n`)
}

/** The ledger's lines. One that does not read, as a torn last line, is skipped. */
function linesOf(file: string): Line[] {
  return readOrEmpty(file).split('\n').flatMap((text): Line[] => {
    let line: Record<string, unknown>
    try { line = JSON.parse(text) as Record<string, unknown> } catch { return [] }
    const { kind, id, day, claude, codex } = line ?? {}
    const counts = typeof id === 'string' && typeof claude === 'number' && typeof codex === 'number'
    if (counts && kind === 'reserve' && typeof day === 'string') return [{ kind, id, day, claude, codex }]
    if (counts && kind === 'settle') return [{ kind, id, claude, codex }]
    return []
  })
}

function readOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

/** One climb or audit at a time on this computer, as two would spend the same day's units twice over. The returned function
 *  releases the lock. */
export function holdRunLock(file: string): () => void {
  take(file, true)
  return () => {
    // A lock taken over from this process, as from one taken for dead, is its new holder's.
    if (holderOf(file) === process.pid) rmSync(file, { force: true })
  }
}

function take(file: string, again: boolean): void {
  try {
    writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const pid = holderOf(file)
    if (!again || (pid !== null && alive(pid))) throw new Error(`another climb or audit runs here (pid ${pid})`)
    // Its holder died without releasing it, so nothing runs under it.
    rmSync(file, { force: true })
    take(file, false)
  }
}

/** The pid a lock file names; null when there is none, or none that reads. */
function holderOf(file: string): number | null {
  let pid: unknown
  try { pid = (JSON.parse(readOrEmpty(file)) as { pid?: unknown } | null)?.pid } catch { return null }
  // 0 and below would signal a whole process group.
  return Number.isInteger(pid) && (pid as number) > 0 ? pid as number : null
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: it lives, under another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
