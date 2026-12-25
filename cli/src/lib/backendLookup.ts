/**
 * The backend's last known address, for as long as its name is not found.
 *
 * A computer back on the network can go on getting "no such name" for the backend: macOS keeps a failed answer for every
 * process and renews it for up to 75 minutes (3,600 s × 1.25), and each renewal of the sign-in failed at once until then
 * (#6192). So where the system's lookup of that one name fails, the addresses a connection last worked by are given
 * instead. The system is asked first every time, and its answer always wins. They are kept in this process's memory only,
 * and no log line has them.
 *
 * Put over `dns.lookup`, which Node reads at each connection: it is the one place `fetch` and `ws` share, and `fetch`
 * takes no lookup of its own without another dependency. Only the address changes: the TLS hello and the certificate's
 * check keep the name, so a backend reached without TLS (a developer's own) has none kept. Behind a proxy the backend's
 * name is not looked up here, so nothing changes.
 */
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import dns, { type LookupAddress } from 'node:dns'
import { errorMonitor, type EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import type { TLSSocket } from 'node:tls'
import { codeOrLength, errorKind } from './log.js'

/** How long the addresses are used, from the first connection that worked by them while the name was not found. Not from
 *  the first failed lookup: hours without a network would use it up. */
const USED_FOR_MS = 2 * 60 * 60_000
/** How long a connection by them may take to prove itself; then the name's own failure is the answer. With the line away a
 *  request would else wait 10 s where it failed at once, the Desktop's first list of computers twice that, and a socket
 *  with no limit of its own for good. Node gives each address 2 s (lib/connectWait.ts), so a second one is reached. */
const WORKS_WITHIN_MS = 3_000
/** And after one that did not, no other is made for this long: what the person asks for meanwhile fails at once, as with
 *  no address kept, and the link is still back within a minute (its longest wait is 30 s). */
const LEFT_ALONE_MS = 10_000
/** A name found one time and not the next is said once in this long. */
const SAID_AGAIN_MS = 10 * 60_000

type Lookup = (name: string, ...rest: unknown[]) => void
type Answer = (error: Error | null, ...found: unknown[]) => void

/** From now on, in this process, the host of [backendUrl] is reached so: called once, as the process starts. What it
 *  returns ends it. */
export function keepBackendAddress(backendUrl: string): () => void {
  if (!URL.canParse(backendUrl)) return () => {}
  const host = new URL(backendUrl).hostname
  const system = dns.lookup as unknown as Lookup
  /** Where a connection last worked. */
  let known: LookupAddress[] | null = null
  /** Set while [known] is used in place of a failed lookup; `until`, once a connection by it has worked. */
  let use: { until?: number } | null = null
  /** Until when [known] is left alone, by the clock no one sets. */
  let leftAloneUntil = 0
  /** When a connection by [known] last worked, by the same clock. */
  let workedAt = -Infinity
  /** When it was last said that [known] is used. */
  let saidAt = -Infinity
  /** [known] and the lookup's failure, while it is handed over: the socket that asked says `lookup` in that same call. */
  let handedOver: { addresses: LookupAddress[]; error: Error } | null = null

  const drop = (why: string): void => {
    known = use = null
    console.warn(`[backend] ${why} — its last known address is no longer used`)
  }

  /** What stands in for the lookup that failed with [error]; null when nothing does. */
  const standIn = (error: Error, options: unknown): LookupAddress[] | null => {
    if (!known) return null
    const now = Date.now()
    if (use?.until !== undefined) {
      use.until = Math.min(use.until, now + USED_FOR_MS) // the clock was set back
      if (now >= use.until) {
        drop(`the server's name was not found (${errorKind(error)}) for 2 hours`)
        return null
      }
    }
    if (performance.now() < leftAloneUntil) return null
    const asked = typeof options === 'object' ? (options as { family?: unknown } | null)?.family : options
    const family = Number(String(asked ?? 0).replace('IPv', ''))
    const found = known.filter((one) => !family || one.family === family)
    if (!found.length) return null
    // A refused connection's own error would hide that the name was not found: said once, until it is found.
    if (!use && Math.abs(now - saidAt) >= SAID_AGAIN_MS) {
      saidAt = now
      console.warn(`[backend] the server's name was not found (${errorKind(error)}) — using its last known address`)
    }
    use ??= {}
    return found
  }

  const lookup: Lookup = (name, ...rest) => {
    if (name !== host || typeof rest.at(-1) !== 'function') return system(name, ...rest)
    const answer = rest.pop() as Answer
    return system(name, ...rest, (error: Error | null, ...found: unknown[]) => {
      if (!error) { use = null; return answer(null, ...found) }
      const instead = standIn(error, rest[0])
      if (!instead) return answer(error, ...found)
      handedOver = { addresses: known!, error }
      try {
        if ((rest[0] as { all?: boolean } | undefined)?.all) answer(null, instead)
        else answer(null, instead[0].address, instead[0].family)
      } finally { handedOver = null }
    })
  }
  // With what `util.promisify` reads on it.
  dns.lookup = Object.defineProperties(lookup, Object.getOwnPropertyDescriptors(system)) as unknown as typeof dns.lookup

  /** A connection by [addresses], in place of the lookup that failed with [error]. */
  const follow = (socket: TLSSocket, { addresses, error }: { addresses: LookupAddress[]; error: Error }): void => {
    const began = performance.now()
    const limit = AbortSignal.timeout(WORKS_WITHIN_MS)
    const late = (): void => {
      if (socket.destroyed) return
      // Not once another has worked since: the line is back, and this one was lost while it was away.
      if (workedAt < began) leftAloneUntil = performance.now() + LEFT_ALONE_MS
      socket.destroy(error)
    }
    const failed = (): void => {
      const refused: unknown = socket.authorizationError
      if (refused && addresses === known) drop(`the server's certificate was refused (${codeOrLength(refused)})`)
    }
    limit.addEventListener('abort', late)
    ;(socket as EventEmitter).once(errorMonitor, failed)
    socket.once('secureConnect', () => {
      limit.removeEventListener('abort', late)
      ;(socket as EventEmitter).off(errorMonitor, failed)
      workedAt = performance.now()
      if (addresses === known && use) use.until ??= Date.now() + USED_FOR_MS
    })
  }

  // How each connection to the backend went, `fetch`'s and `ws`'s alike: Node names every client socket here before it
  // connects (a TLS one since 22.19 and 24.11 at the latest; with an older Node no address is learned, and nothing changes).
  const watch = (message: unknown): void => {
    const { socket } = message as { socket: Socket }
    const found: LookupAddress[] = []
    // Once for each address of the one lookup.
    socket.on('lookup', (error, address, family, name) => {
      if (error || name !== host) return
      found.push({ address, family: Number(family) })
      if (found.length > 1) return
      if (handedOver) follow(socket as TLSSocket, handedOver)
      // Its certificate has proved the name by now. A socket without TLS never says so, and teaches nothing.
      // The one that worked first: a dead one before it would take 2 of the 3 seconds each time (WORKS_WITHIN_MS).
      else socket.once('secureConnect', () => {
        const worked = found.filter((one) => one.address === socket.remoteAddress)
        known = [...worked, ...found.filter((one) => !worked.includes(one))]
      })
    })
  }
  subscribe('net.client.socket', watch)
  return () => {
    unsubscribe('net.client.socket', watch)
    dns.lookup = system as unknown as typeof dns.lookup
  }
}
