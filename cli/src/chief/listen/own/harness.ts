/** Harness's own agents of this computer, and where each one's conversation is, by the registry's file and the cloud service's alone:
 *  nothing is asked of the daemon. An agent that a guest of this computer started is another person's, and is left out. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from '../../../config/env.js'
import { hermesDbPath } from '../../../engines/hermes/contract.js'
import { STORE_ENGINES } from '../../../engines/otherEngines.js'
import { watchReplaced } from '../../../lib/replacedFile.js'
import { isFileName } from '../kept.js'
import type { Conversation, Held, Source } from './own.js'

/** The registry is written at every hook of every agent: it is read again once so long at most (listen/roster.ts). */
const AGAIN_MS = 1_000

export interface HarnessAgents extends Source {
  /** The conversations that Harness has now, a guest's too and one that has no file yet. */
  held(): Held[]
}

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

/** Not one of a year that no order by letters holds for. */
const heldIn = ({ agentId, engine, sessionId, boundAt }: Row): Held[] => (string(sessionId)
  ? [{ agent: string(agentId), engine: string(engine), session: string(sessionId), ...(typeof boundAt === 'number' && boundAt >= 0 && boundAt < 253_402_300_800_000 && { bound: new Date(boundAt).toISOString() }) }] : [])

/** [dataDir]: the daemon's. */
export function harnessAgents(dataDir: string): HarnessAgents {
  const path = join(dataDir, 'registry.json'), cloud = join(dataDir, 'cloud'), cloudPath = join(cloud, 'harnesses.json')
  let known: Row[] = [], knownClouds: Conversation[] = []
  /** The rows as they are; those of the last time while the file cannot be read, or every agent would be left. */
  const rows = (): Row[] => {
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
      if (Array.isArray(value)) known = value.filter((row): row is Row => !!row && typeof row === 'object')
    } catch { /* none yet, or not whole */ }
    return known
  }
  /** The cloud agents, each with what its service writes of it (cloud/service.ts). */
  const clouds = (): Conversation[] => {
    try {
      const { harnesses } = JSON.parse(readFileSync(cloudPath, 'utf8')) as { harnesses: Array<{ harness?: Row } | null> }
      knownClouds = harnesses.map((one) => string(one?.harness?.agentId)).filter(isFileName).map((agent) => ({ agent, engine: 'cloud', session: agent, path: join(cloud, `${agent}.jsonl`) }))
    } catch { /* none, or not whole */ }
    return knownClouds
  }
  return {
    list: async () => [...(await Promise.all(rows().map(conversationOf))).flat(), ...clouds()],
    held: () => rows().flatMap(heldIn),
    follow(changed) {
      const now = (): string => JSON.stringify([clouds(), rows().map((row) => [row.agentId, row.engine, row.sessionId, row.transcriptPath, row.guest, row.hermesHome, row.openclawStateDir, row.boundAt])])
      let seen = now()
      const look = (): void => { const is = now(); if (is !== seen) { seen = is; changed() } }
      const stops = [path, cloudPath].map((one) => watchReplaced(one, AGAIN_MS, look))
      return () => { for (const stop of stops) stop() }
    },
  }
}
