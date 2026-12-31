/** Devices writes a complete snapshot after Words has committed the peer's messages.
 *  Listen opens it at startup and at the stream notification, never on a clock. */
import { join } from 'node:path'
import { fields } from '../../accounts/shared.js'
import { atomicWriteJson, jsonObject, probeState } from '../../lib/secureState.js'
import type { AccountThere } from '../listen/accounts.js'
import { isFileName } from '../listen/kept.js'
import type { Log } from '../types.js'
import { accountsInWords, ROWS_MOST, rowIn, type AgentRow } from './words.js'

const FILE = 'others.json'
const COMPUTERS_MOST = 16

export interface OtherComputer {
  id: string
  name: string
  isOn: boolean
  isHeard: boolean
  isOld: boolean
  rows: AgentRow[]
  accounts?: AccountThere[]
}

export function keepOthers(folder: string, computers: OtherComputer[], name = 'This computer'): void {
  atomicWriteJson(join(folder, FILE), { name, computers }, 'cache')
}

export function openOthersFile({ folder, log }: { folder: string; log: Log }) {
  const current = () => {
    const read = probeState(join(folder, FILE), jsonObject)
    if (read.state !== 'ok') {
      if (read.state === 'unreadable') log('[chief] listen: the other computers could not be read')
      return {}
    }
    return read.value
  }
  const computers = (): OtherComputer[] => {
    const all = current().computers
    if (!Array.isArray(all)) return []
    const now = Date.now()
    return all.slice(0, COMPUTERS_MOST).flatMap((entry): OtherComputer[] => {
      const { id, name, isOn, isHeard, isOld, rows, accounts } = fields(entry)
      if (typeof id !== 'string' || !isFileName(id) || typeof name !== 'string' || !Array.isArray(rows)) return []
      const agents = rows.slice(0, ROWS_MOST).flatMap((row) => rowIn(row, now) ?? [])
      return [{ id, name, isOn: isOn === true, isHeard: isHeard === true, isOld: isOld === true, rows: agents,
        ...(Array.isArray(accounts) && { accounts: accountsInWords(accounts) }) }]
    })
  }
  return { computers, name: () => { const { name } = current(); return typeof name === 'string' ? name : 'This computer' } }
}
