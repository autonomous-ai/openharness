/**
 * An account's setup record (setup.ts) is kept with the account, by its id, so an id that changes takes it along
 * (store.ts), as Windows' ids did when they lost the core's machine id (#5962). Without it Harness no longer brings System
 * default's setup into that account: every file there reads as the account's own.
 */
import { join } from 'node:path'
import { AtomicWriteUnconfirmed, atomicWriteFileAsync } from '../lib/secureState.js'
import { drop, onceFree, readSettings } from './files.js'

export const setupRecordFile = (dataDir: string, id: string): string => join(dataDir, 'accounts-setup', `${id}.json`)

/** [from]'s record as [to]'s, whole or not at all. One [to] has is kept: another process copied it first, with the same
 *  bytes, or an older Harness wrote it under that id. With none for [from] there is nothing to do. */
export async function copySetupRecord(dataDir: string, from: string, to: string, platform = process.platform): Promise<void> {
  let text = ''
  try {
    // A record is JSON, which the accounts read whole through readSettings alone (files.guard.spec.ts). Windows refuses
    // the open for a moment while a scanner holds the file, or another process dropped it while one did.
    await onceFree(platform, async () => { text = await readSettings(setupRecordFile(dataDir, from)) })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  try {
    await atomicWriteFileAsync(setupRecordFile(dataDir, to), text, 'cache', { exclusive: true, durable: true })
  } catch (error) {
    // It is in place, and only its folder didn't confirm the flush.
    if (!(error instanceof AtomicWriteUnconfirmed)) throw error
  }
}

/** One that is gone already is no failure, and one Windows holds busy is tried again (files.ts). */
export const dropSetupRecord = (dataDir: string, id: string): Promise<void> => drop(setupRecordFile(dataDir, id))
