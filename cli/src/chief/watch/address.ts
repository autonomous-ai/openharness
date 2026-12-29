/**
 * Where the page is served: the same port and secret each time, kept in `watch.json` (0600) in Chief's folder on this
 * computer, so that a tab left open goes on by itself once the command runs again.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { atomicWriteJson, jsonObject, readState } from '../../lib/secureState.js'
import { isServed, urlOf, type Address, type Served } from './serve.js'

/** How long a taken port is waited for: the command that had it may still be ending. */
const WAIT_MS = 5_000
const AGAIN_MS = 200

const file = (folder: string): string => join(folder, 'watch.json')

export function keptAddress(folder: string): Address | null {
  const read = readState(file(folder), 'cache', (text) => {
    const { port, secret } = jsonObject(text)
    return Number.isInteger(port) && (port as number) > 0 && (port as number) < 65_536 && typeof secret === 'string' && /^[\w-]{32}$/.test(secret) ? { port: port as number, secret } : null
  })
  return read.state === 'ok' ? read.value : null
}

/**
 * Serves where it was served before, or gives the address of the one that began meanwhile. A port that stays another
 * program's is given up with its secret: the open tab has told that program both.
 */
export async function openAt(folder: string, serve: (at?: Address) => Promise<Served>, { waitMs = WAIT_MS, signal }: { waitMs?: number; signal?: AbortSignal } = {}): Promise<Served | { url: string }> {
  const until = Date.now() + waitMs
  for (;;) {
    const at = keptAddress(folder)
    try {
      const served = await serve(at ?? undefined)
      if (!at) keep(folder, served)
      return served
    } catch (error) {
      if (!at) throw error
      if (await isServed(at)) return { url: urlOf(at) }
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE' && Date.now() < until && !signal?.aborted) { await pause(AGAIN_MS); continue }
      const served = await serve()
      keep(folder, served)
      return served
    }
  }
}

function keep(folder: string, { port, secret }: Address): void {
  // On a computer Chief never ran on there is no folder yet.
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  atomicWriteJson(file(folder), { port, secret }, 'cache', { mode: 0o600 })
}
