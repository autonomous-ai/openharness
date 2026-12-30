/**
 * Lines that stay on this computer: `<name>/<UTC day>.jsonl` in Chief's folder, for this person alone and 30 days, as the agents'
 * words are. No other computer is given them (book.ts shares only its own files), and "forget" takes them with the folder.
 */
import { appendFileSync, chmodSync, constants, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import type { Log } from '../types.js'

const DAYS = 30
const FILE = /^\d{4}-\d\d-\d\d\.jsonl$/
/** No day of a person's is near it. */
const MOST_BYTES = 64 * 1024 * 1024

/** Written at once, as what is to happen next may be the end of this process. A disk that fails stops nothing, and is said once, with no word
 *  of the line. */
export function dayLines(folder: string, name: string, log: Log, now: () => number = Date.now): (row: object) => void {
  const dir = join(folder, name)
  let isBroken = false, last = ''
  const keep = (row: object): void => {
    const day = new Date(now()).toISOString().slice(0, 10), path = join(dir, `${day}.jsonl`)
    // "Forget" may have taken the folder meanwhile.
    if (day !== last || !existsSync(path)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const first = new Date(now() - (DAYS - 1) * 86_400_000).toISOString().slice(0, 10)
      for (const file of readdirSync(dir)) if (FILE.test(file) && file.slice(0, 10) < first) rmSync(join(dir, file), { force: true })
      // What a crash cut off ends here, not in the next line.
      appendFileSync(path, '\n', { mode: 0o600 })
      chmodSync(path, 0o600)
      last = day
    }
    appendFileSync(path, `${JSON.stringify(row)}\n`, { mode: 0o600 })
  }
  return (row) => {
    try {
      keep(row)
      isBroken = false
    } catch (error) {
      if (!isBroken) log(`${name}: a line was not kept (${errorKind(error)})`)
      isBroken = true
    }
  }
}

/** All that is kept, the oldest first. A line that a crash cut off is none. */
export async function readDayLines(folder: string, name: string): Promise<Array<Record<string, unknown>>> {
  const dir = join(folder, name), rows: Array<Record<string, unknown>> = []
  const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return [] as string[]; throw error })
  for (const file of files.filter((one) => FILE.test(one)).sort()) {
    const from = await open(join(dir, file), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      if ((await from.stat()).size > MOST_BYTES) throw new Error('too large')
      for (const line of (await from.readFile('utf8')).split('\n')) {
        if (!line) continue
        try { rows.push(JSON.parse(line) as Record<string, unknown>) } catch { /* cut off */ }
      }
    } finally { await from.close() }
  }
  return rows
}
