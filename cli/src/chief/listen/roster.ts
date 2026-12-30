/** What of this computer's agents only its own files say, read as they change: an agent that is new, one a guest of this
 *  computer started, one a program owns, one a guest may control. Read only, and nothing is asked of the daemon. */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ProgramRecords } from '../../agentClient/program.js'
import { watchReplaced } from '../../lib/replacedFile.js'
import { KEPT_DAYS } from './kept.js'

/** The registry is written at every hook of every agent: it is read again once so long at most. */
const AGAIN_MS = 1_000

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

/** The daemon's folder of the agents that stopped, and in it that of those set aside, as another has their conversation now
 *  (lib/stoppedAgents.ts): a file each, by its id. */
const STOPPED = 'stopped-agents', ASIDE = 'superseded'

/** A registry that the daemon could not load, set aside under this name before it starts an empty one (lib/registry.ts). */
const BROKEN = 'registry.json.corrupt-'

const namesIn = (path: string): string[] => readdirSync(path).map((name) => name.split('.')[0]!)

/** Every agent the daemon in [dataDir] still has, running or stopped: by its file's name alone, as one that can't be read is lost
 *  and not deleted. So is one of a registry set aside, which may still run. Null where that is not known for all of them. */
export function remainsIn(dataDir: string): Set<string> | null {
  const folder = join(dataDir, STOPPED)
  const idsIn = (name: string): string[] => {
    const rows = JSON.parse(readFileSync(join(dataDir, name), 'utf8')) as unknown
    if (!Array.isArray(rows)) throw new Error('no list')
    return rows.map((row: { agentId?: unknown } | null) => String(row?.agentId))
  }
  try {
    const running = idsIn('registry.json')
    // One set aside before any word that is kept was said says nothing of them.
    const broken = readdirSync(dataDir).filter((name) => name.startsWith(BROKEN) && Date.now() - statSync(join(dataDir, name)).mtimeMs < KEPT_DAYS * 86_400_000).flatMap(idsIn)
    // After the registry: one that stops is kept there before it leaves that. With no folder nothing is known: one that is deleted
    // for good is stopped first, and so was kept there.
    const stopped = namesIn(folder), aside = stopped.includes(ASIDE) ? namesIn(join(folder, ASIDE)) : []
    return new Set([...running, ...broken, ...stopped, ...aside])
  } catch { return null }
}

/** A folder's own watch may take so long to take hold, and hears nothing of before (lib/replacedFile.ts). */
const HOLDS_MS = 1_000

/** Tells [gone] of each agent whose record leaves the folder of the stopped, until the returned function is called: it was deleted
 *  for good, set aside or started again. Of a folder that is moved away, or is another, nothing is told. */
export function watchStopped(dataDir: string, gone: (agent: string) => void): () => void {
  const folder = join(dataDir, STOPPED)
  let before = new Set<string>(), itself: bigint | undefined, again: NodeJS.Timeout | undefined
  const look = (): void => {
    const was = { names: before, itself }
    before = new Set()
    itself = undefined
    try {
      itself = statSync(folder, { bigint: true }).ino
      before = new Set(namesIn(folder))
    } catch { return }
    if (itself === was.itself) for (const id of was.names) if (!before.has(id)) gone(id)
  }
  look()
  const stop = watchReplaced(folder, 200, () => { look(); clearTimeout(again); again = setTimeout(look, HOLDS_MS) })
  return () => { stop(); clearTimeout(again) }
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
  const stop = watchReplaced(path, AGAIN_MS, read)
  read()
  // One that comes later is news.
  seen ??= ''
  return {
    knows: (agentId) => all.has(agentId),
    isGuest: (agentId) => guests.has(agentId),
    isProgram: (agentId) => programs.get(agentId) !== null,
    controlled: (agentId) => controlledIn(join(dataDir, SHARES), agentId),
    close: stop,
  }
}
