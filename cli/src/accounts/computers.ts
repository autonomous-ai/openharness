/**
 * The person's computers for the exchange, and which of them are linked here. Both throw when they can't be read: what a
 * computer said is forgotten once it is not linked, so a list or a file that can't be read is never taken for none.
 */
import { whereFor } from '../agentClient/daemon.js'
import type { ListedMachine } from '../device/machineList.js'
import { linkedIn } from '../lib/accountDial.js'
import { MachinePeerStore, machinePeerFiles } from '../lib/e2ee/machinePeers.js'
import { localCredentialHeaders } from '../lib/localCredential.js'
import { daemonFetch } from '../lib/localTransport.js'
import { requireState } from '../lib/secureState.js'
import { fields } from './shared.js'

/** How long the daemon has for its list, which it may have to ask the network for. */
const LIST_MS = 8_000
const STATES = new Map<unknown, ListedMachine['state']>([['running', 'ready'], ['offline', 'offline'], ['stopped', 'offline']])

/** As this computer's daemon lists them to any tool of its owner's: its own copy while the network is away, and this
 *  computer alone signed out. */
export async function accountMachines(where = whereFor(undefined), ask = daemonFetch(where.dataDir, where.port)): Promise<ListedMachine[]> {
  const answer = await ask(`http://127.0.0.1:${where.port}/api/machines`, {
    headers: { 'x-adapter-local': '1', ...localCredentialHeaders(where.dataDir) }, signal: AbortSignal.timeout(LIST_MS),
  })
  const body = answer.ok ? fields(await answer.json()) : {}
  const rows = fields(body.data).machines ?? body.machines
  if (!Array.isArray(rows)) throw Object.assign(new Error('no list of computers'), { code: 'MACHINES_UNREAD' })
  return rows.map(fields).flatMap(({ machineId, name, status, isShared }) => typeof machineId !== 'string' || isShared === true ? [] : [{
    machineId, name: String(name), state: STATES.get(status) ?? 'unknown', authMode: 'self' as const, local: machineId === where.machineId,
  }])
}

const pinned = linkedIn(new MachinePeerStore())

/** Pinned here, and not as another account's share. The peers' own reader takes a file it can't read for none. */
export function isLinked(machineId: string): boolean {
  for (const { file, parse } of machinePeerFiles()) requireState(file, parse)
  return pinned(machineId)
}
