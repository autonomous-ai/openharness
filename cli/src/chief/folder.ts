import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { env } from '../config/env.js'
import { readAuthSession } from '../lib/authSession.js'

/** Chief's own folder for the account signed in here, or null with nobody signed in. A hash: a folder's name is no place
 *  for an id. */
export function chiefFolder(machineId = readAuthSession()?.machineId, dataDir = env.ADAPTER_DATA_DIR): string | null {
  return machineId ? join(dataDir, 'chief', createHash('sha256').update(machineId).digest('hex').slice(0, 16)) : null
}
