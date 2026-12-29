/** What of this computer's agents only its own files say, read as they change: an agent that is new, one a guest of this
 *  computer started, one a program owns. Read only, and nothing is asked of the daemon. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ProgramRecords } from '../../agentClient/program.js'
import { watchSettingFile } from '../../messages/settingWatch.js'

/** The registry is written at every hook of every agent: it is read again this long after at most once. */
const AGAIN_MS = 1_000

export interface Roster {
  isGuest(agentId: string): boolean
  isProgram(agentId: string): boolean
  close(): void
}

/** [changed]: an agent came or went, or began a conversation, which the daemon tells a tool only of agents it named. */
export function watchRoster(dataDir: string, changed: () => void): Roster {
  const path = join(dataDir, 'registry.json'), programs = new ProgramRecords(dataDir)
  let guests = new Set<string>(), seen: string | null = null
  const read = (): void => {
    let rows: Array<Record<string, unknown> | null>
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
      if (!Array.isArray(value)) return
      rows = value as typeof rows
    } catch { return }
    guests = new Set(rows.flatMap((row) => (typeof row?.guest === 'string' && row.guest ? [String(row.agentId)] : [])))
    const now = rows.map((row) => `${String(row?.agentId)} ${String(row?.sessionId)}`).join('\n')
    const isNew = seen !== null && now !== seen
    seen = now
    if (isNew) changed()
  }
  read()
  let timer: NodeJS.Timeout | null = null
  const stop = watchSettingFile(path, () => { timer ??= setTimeout(() => { timer = null; read() }, AGAIN_MS) })
  return {
    isGuest: (agentId) => guests.has(agentId),
    isProgram: (agentId) => programs.get(agentId) !== null,
    close: () => { stop(); if (timer) clearTimeout(timer) },
  }
}
