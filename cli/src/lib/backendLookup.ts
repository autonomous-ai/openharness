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
 * check keep the name. Behind a proxy the backend's name is not looked up here, so nothing changes.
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
  /** [known], while a lookup hands it over: the socket that asked says `lookup` inside that same call. */
  let handedOver: LookupAddress[] | null = null

  const drop = (why: string): void => {
    known = use = null
    console.warn(`[backend] ${why} — its last known address is no longer used`)
  }

  /** What stands in for the lookup that failed with [error]; null when nothing does. */
  const standIn = (error: Error, options: unknown): LookupAddress[] | null => {
    if (!known) return null
    if (use?.until !== undefined && Date.now() >= use.until) {
      drop(`the server's name was not found (${errorKind(error)}) for 2 hours`)
      return null
    }
    const asked = typeof options === 'object' ? (options as { family?: unknown } | null)?.family : options
    const family = Number(String(asked ?? 0).replace('IPv', ''))
    const found = known.filter((one) => !family || one.family === family)
    if (!found.length) return null
    // A refused connection's own error would hide that the name was not found: said once, until it is found.
    if (!use) console.warn(`[backend] the server's name was not found (${errorKind(error)}) — using its last known address`)
    use ??= {}
    return found
  }

  const lookup: Lookup = (name, ...rest) => {
    if (name !== host) return system(name, ...rest)
    const answer = rest.pop() as Answer
    return system(name, ...rest, (error: Error | null, ...found: unknown[]) => {
      if (!error) { use = null; return answer(null, ...found) }
      const instead = standIn(error, rest[0])
      if (!instead) return answer(error, ...found)
      handedOver = known
      try {
        if ((rest[0] as { all?: boolean } | undefined)?.all) answer(null, instead)
        else answer(null, instead[0].address, instead[0].family)
      } finally { handedOver = null }
    })
  }
  // With what `util.promisify` reads on it.
  dns.lookup = Object.defineProperties(lookup, Object.getOwnPropertyDescriptors(system)) as unknown as typeof dns.lookup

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
      const by = handedOver
      const { encrypted } = socket as Partial<TLSSocket>
      socket.once(encrypted ? 'secureConnect' : 'connect', () => {
        if (!by) known = found
        else if (by === known && use) use.until ??= Date.now() + USED_FOR_MS
      })
      if (by) (socket as EventEmitter).once(errorMonitor, () => {
        const refused: unknown = (socket as Partial<TLSSocket>).authorizationError
        if (refused && by === known) drop(`the server's certificate was refused (${codeOrLength(refused)})`)
      })
    })
  }
  subscribe('net.client.socket', watch)
  return () => {
    unsubscribe('net.client.socket', watch)
    dns.lookup = system as unknown as typeof dns.lookup
  }
}
