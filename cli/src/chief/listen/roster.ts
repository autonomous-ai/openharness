/** What of this computer's agents only its own files say, read as they change: an agent that is new, one a guest of this
 *  computer started, one a program owns, one a guest may control. Read only, and nothing is asked of the daemon. */
import { readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { ProgramRecords } from '../../agentClient/program.js'

/** The registry is written at every hook of every agent: it is read again once so long at most. */
const AGAIN_MS = 1_000
/** How soon it is tried again where it cannot be watched: no registry yet, or no watches left. */
const UNWATCHED_MS = 10_000

export interface Roster {
  /** The registry has it, as it was last read: whose it is, is known. Every agent that runs here is in it. */
  knows(agentId: string): boolean
  isGuest(agentId: string): boolean
  isProgram(agentId: string): boolean
  /** Whether a guest has, or had, a Can control invitation to it: by Share's own invitations file, read as it is asked, which
   *  is only when what was typed there would close a decision (computer.ts `settleGuests`). Null: that file cannot be read. */
  controlled(agentId: string): boolean | null
  close(): void
}

/** Share's invitations (sharing/grants.ts), one an invitation a row, a removed one too. */
const SHARES = 'harness-shares.json'

/** Whether one of [path]'s invitations lets its guest control [agentId], as sharing/grants.ts `writable` says: one a person
 *  made as write, never a shared tab's. No file: nothing was ever shared from here. */
function controlledIn(path: string, agentId: string): boolean | null {
  let rows: unknown
  try { rows = JSON.parse(readFileSync(path, 'utf8')) } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null }
  if (!Array.isArray(rows)) return null
  return rows.some((row: Record<string, unknown> | null) => row?.agentId === agentId && row.permission === 'write' && (row.tab ?? null) === null)
}

/** [changed]: an agent came or went, or began a conversation, which the daemon tells a tool only of agents it named. */
export function watchRoster(dataDir: string, changed: () => void): Roster {
  const path = join(dataDir, 'registry.json'), programs = new ProgramRecords(dataDir)
  let guests = new Set<string>(), all = new Set<string>(), seen: string | null = null
  let watcher: FSWatcher | null = null, timer: NodeJS.Timeout | null = null, isOver = false

  const read = (): void => {
    let rows: Array<Record<string, unknown> | null>
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
      if (!Array.isArray(value)) return
      rows = value as typeof rows
    } catch { return }
    guests = new Set(rows.flatMap((row) => (typeof row?.guest === 'string' && row.guest ? [String(row.agentId)] : [])))
    all = new Set(rows.map((row) => String(row?.agentId)))
    const now = rows.map((row) => `${String(row?.agentId)} ${String(row?.sessionId)}`).join('\n')
    const isNew = seen !== null && now !== seen
    seen = now
    if (isNew) changed()
  }
  const fileNow = (): bigint => { try { return statSync(path, { bigint: true }).ino } catch { return 0n } }
  const lookIn = (ms: number): void => { if (!isOver) timer ??= setTimeout(() => { timer = null; arm(); read() }, ms) }
  /** Every write puts another file in its place, which ends a watch; so each is followed by a new one, and only then
   *  read. A watch takes hold at the loop's next turn, and one whose file was replaced before that hears nothing ever
   *  again: it is looked at then. */
  const arm = (): void => {
    watcher?.close()
    watcher = null
    const file = fileNow()
    try {
      const armed = watch(path, { persistent: false }, () => lookIn(AGAIN_MS))
      armed.on('error', () => lookIn(UNWATCHED_MS))
      watcher = armed
    } catch { lookIn(UNWATCHED_MS); return }
    setImmediate(() => { if (fileNow() !== file) lookIn(AGAIN_MS) })
  }
  arm()
  read()
  // One that comes later is news.
  seen ??= ''
  return {
    knows: (agentId) => all.has(agentId),
    isGuest: (agentId) => guests.has(agentId),
    isProgram: (agentId) => programs.get(agentId) !== null,
    controlled: (agentId) => controlledIn(join(dataDir, SHARES), agentId),
    close: () => { isOver = true; watcher?.close(); if (timer) clearTimeout(timer) },
  }
}
