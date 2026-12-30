/** Harness's own agents of this computer, and where each one's conversation is, by the registry's file alone: nothing is asked
 *  of the daemon. An agent that a guest of this computer started is another person's, and is left out. */
import { readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { env } from '../../../config/env.js'
import { hermesDbPath } from '../../../engines/hermes/contract.js'
import { STORE_ENGINES } from '../../../engines/otherEngines.js'
import type { Conversation, Source } from './own.js'

/** The registry is written at every hook of every agent: it is read again once so long at most (listen/roster.ts). */
const AGAIN_MS = 1_000
/** How soon it is tried again where it cannot be watched: no registry yet, or no watches left. */
const UNWATCHED_MS = 10_000

type Row = Record<string, unknown>
const string = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The store that holds [row]'s conversation, as the core finds it (core/main.ts `storeOf`). */
async function storeOf(row: Row): Promise<string | null> {
  switch (row.engine) {
    case 'opencode': return join(env.OPENCODE_DATA_DIR, 'opencode.db')
    case 'kilo': return join(env.KILO_DATA_DIR, 'kilo.db')
    case 'devin': return join(env.DEVIN_HOME, 'sessions.db')
    case 'hermes': return hermesDbPath(string(row.hermesHome) || env.HERMES_HOME)
    default: return (await import('../../../lib/openclawStore.js')).openclawSessionDb(string(row.sessionId), { pid: 0, stateDir: string(row.openclawStateDir) || null })
  }
}

async function conversationOf(row: Row): Promise<Conversation[]> {
  const agent = string(row.agentId), engine = string(row.engine), session = string(row.sessionId), path = string(row.transcriptPath)
  if (!agent || !session || row.guest) return []
  if (!(STORE_ENGINES as readonly string[]).includes(engine)) return path ? [{ agent, engine, session, path }] : []
  const store = await storeOf(row)
  return store ? [{ agent, engine, session, store }] : []
}

/** [dataDir]: the daemon's. */
export function harnessAgents(dataDir: string): Source {
  const path = join(dataDir, 'registry.json')
  let known: Row[] = []
  /** The rows as they are; those of the last time while the file cannot be read, or every agent would be left. */
  const rows = (): Row[] => {
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
      if (Array.isArray(value)) known = value.filter((row): row is Row => !!row && typeof row === 'object')
    } catch { /* none yet, or not whole */ }
    return known
  }
  return {
    list: async () => (await Promise.all(rows().map(conversationOf))).flat(),
    follow(changed) {
      const now = (): string => JSON.stringify(rows().map((row) => [row.agentId, row.engine, row.sessionId, row.transcriptPath, row.guest, row.hermesHome, row.openclawStateDir]))
      let seen = now(), watcher: FSWatcher | null = null, timer: NodeJS.Timeout | null = null, isOver = false
      const read = (): void => { const is = now(); if (is !== seen) { seen = is; changed() } }
      const fileNow = (): bigint => { try { return statSync(path, { bigint: true }).ino } catch { return 0n } }
      const lookIn = (ms: number): void => { if (!isOver) timer ??= setTimeout(() => { timer = null; arm(); read() }, ms) }
      /** Every write puts another file in its place, which ends a watch: so each is followed by a new one. One takes hold at the
       *  loop's next turn, and hears nothing ever again when its file was replaced before that: it is looked at then. */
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
      return () => { isOver = true; watcher?.close(); if (timer) clearTimeout(timer) }
    },
  }
}
