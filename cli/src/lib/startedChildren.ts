/**
 * Which live harnesses a parent started on this computer, and which the person typed into: one rule, read by the agent
 * cleanup that closes them and by the messages service that counts them before a close (#5704).
 */
import { join } from 'node:path'
import type { Ledger, Started } from '../agentClient/ledger.js'
import type { RegisteredSession } from './registry.js'
import { jsonObject, readState } from './secureState.js'

/** Where the harnesses the person typed into are kept, in the daemon's data folder; the cleanup writes it. */
export const joinedPath = (dataDir: string): string => join(dataDir, 'agent-cleanup.json')

/** Each joined harness with when. Null when the file cannot be read now (EACCES, EMFILE): read as none, the next join
 *  would forget the others, and a count would name harnesses the person typed into. */
export function readJoined(file: string): Map<string, number> | null {
  const read = readState(file, 'cache', jsonObject)
  if (read.state === 'unreadable') return null
  if (read.state !== 'ok') return new Map()
  const saved = (read.value as { joined?: Record<string, unknown> }).joined ?? {}
  return new Map(Object.entries(saved).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
}

/** Each child's latest line by its agent id, from one `latestLines()`: agent ids are random UUIDs, so one names one
 *  harness across the account, and a pass reads the ledger once rather than once a harness (#5693). */
export function latestByChild(ledger: Ledger): Map<string, Started> {
  return new Map(ledger.latestLines().map((line) => [line.child.agentId, line]))
}

/** Whether [s] is a harness one of [parents] started on this computer: by the core's row, else by its latest line, where
 *  one started in another tab is all the same its starter's (`harness new --tab` gives the core no starter, as a window
 *  would open it beside that one, #5656). Only a starter on the child's own computer, as the core's row names no other. */
export function startedByOneOf(s: Pick<RegisteredSession, 'agentId' | 'startedBy' | 'parentAgentId'>,
  parents: ReadonlySet<string>, latest: ReadonlyMap<string, Started>): boolean {
  if (s.startedBy !== 'agent') return false
  if (s.parentAgentId) return parents.has(s.parentAgentId)
  const line = latest.get(s.agentId)
  return !!line && parents.has(line.by.agentId) && line.by.machineId === line.child.machineId
}
