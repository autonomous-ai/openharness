/**
 * One place to construct every `WebSocketServer` in the backend, so the edge limits live together:
 *
 *  - `maxPayload`: `ws` defaults to 100 MiB per message. Everything here parses the message with
 *    `JSON.parse(raw.toString())` on the event loop, so an authenticated client could stall a whole
 *    cluster worker (and allocate ~3× the frame in heap) with one oversized frame. Each endpoint gets
 *    the ceiling its real traffic needs (see WS_LIMITS); `ws` closes 1009 before we ever see the bytes.
 *  - `perMessageDeflate: false`: no zlib context per socket and no inflate amplification.
 *
 * Every server is registered so shutdown can drain them (`drainAllSockets`) — `noServer` sockets are
 * invisible to `http.Server#close`, which is why the old shutdown just let `process.exit` cut them.
 */
import { WebSocket, WebSocketServer } from 'ws'
import type { IncomingMessage, Server } from 'http'
import type { Socket } from 'net'

// A raw upgrade socket carries its pre-auth-slot release fn under this symbol (set in server.ts). Every server made by
// createWss calls it as a handshake completes, before the socket's own handler.
export const RELEASE_UPGRADE_SLOT = Symbol('releaseUpgradeSlot')
export type SlotSocket = Socket & { [RELEASE_UPGRADE_SLOT]?: () => void }

/** First in every 'upgrade' handler: the socket has an error listener for its whole life. Node destroys an errored socket
 *  and still emits 'close', which is what frees whatever the socket held. */
export function keepErrorListener(socket: { on(event: 'error', listener: () => void): unknown }): void {
  socket.on('error', () => { /* 'close' follows */ })
}

/** Every WebSocket accepted here: the same from its construction. `ws` closes it itself, with the error's close code. */
class AcceptedWebSocket extends WebSocket {
  constructor(...args: any[]) { // the server's own call, passed on as it is
    super(...args as ConstructorParameters<typeof WebSocket>)
    keepErrorListener(this)
  }
}

export const WS_LIMITS = {
  /** Terminal envelopes are capped at 512 KiB (terminalRelay); chat/RPC frames are far smaller. */
  web: 1024 * 1024,
  /** PCM chunks are ~640 B (20 ms @ 16 kHz); device JSON RPCs are tiny. */
  device: 256 * 1024,
  /** App-proxy frames ride the manager socket: an 8 MiB WebSocket message → ~11.2 MiB once base64'd into JSON. Its `up`
   *  frames come from the machine-manager, outside this repo, in the adapter's vocabulary. */
  manager: 16 * 1024 * 1024,
  /** No app-proxy frames: the CLI's events and RPC replies (cli/src/gateway). Measured for roadmap 2.8, these are not
   *  bounded below this: a Claude or Codex history page is up to ~5.4 MiB sealed, and history of the engines the core
   *  reads itself and images inline in a user message have no byte cap at all. A frame past this closes the link (1009)
   *  and drops every remote client of that machine, so it stays until the CLI caps those replies. */
  adapter: 16 * 1024 * 1024,
  /** Sealed shared-tab frames between daemons are capped at 128 KiB by the relay; leave room for the envelope. */
  agentMessages: 256 * 1024,
  /** The streaming voice socket's PCM chunks: one cable frame each, 1 KB today and at most 8 KB. */
  voiceStream: 16 * 1024,
} as const

const servers = new Set<WebSocketServer>()

export interface CreateWssOptions {
  /** Echo the first offered subprotocol (the credential) so browsers / the ESP client accept the handshake. */
  echoFirstProtocol?: boolean
}

export function createWss(maxPayload: number, opts: CreateWssOptions = {}): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    WebSocket: AcceptedWebSocket,
    maxPayload,
    perMessageDeflate: false,
    ...(opts.echoFirstProtocol
      ? { handleProtocols: (protocols: Set<string>) => [...protocols][0] ?? false }
      : {}),
  })
  // The callback means the pre-auth phase is over (the 101 was sent) → free its slot now. Sockets not taken
  // through server.ts's upgrade cap (the app proxy's) carry no release fn.
  const handleUpgrade = wss.handleUpgrade.bind(wss)
  wss.handleUpgrade = (req, socket, head, accepted) => handleUpgrade(req, socket, head, (ws, request) => {
    (socket as SlotSocket)[RELEASE_UPGRADE_SLOT]?.()
    accepted(ws, request)
  })
  servers.add(wss)
  return wss
}

/** Number of open sockets across every server — for shutdown logging / diagnostics. */
export function openSocketCount(): number {
  let n = 0
  for (const wss of servers) n += wss.clients.size
  return n
}

/**
 * Politely close every socket (1012 = "service restart": clients reconnect with backoff instead of
 * treating it as an error), give the close handshake `graceMs`, then terminate whatever is left so a
 * half-open peer cannot hold the process past PM2's kill_timeout. Per-socket 'close' handlers run as
 * usual, which is what clears presence / owner keys before exit.
 */
export async function drainAllSockets(graceMs = 4_000): Promise<void> {
  for (const wss of servers) {
    for (const client of wss.clients) {
      try { client.close(1012, 'server restart') } catch { /* ignore */ }
    }
  }
  await new Promise((resolve) => setTimeout(resolve, graceMs))
  for (const wss of servers) {
    for (const client of wss.clients) {
      try { client.terminate() } catch { /* ignore */ }
    }
  }
}

/** How long an idle connection is kept, for a gateway that uses it again: on Node's own 5 s it could pick one just closed
 *  here, and answer 502 by itself (#6300). */
export const KEEP_ALIVE_MS = 72_000

/** Ends what still holds the closing [servers]: the WebSockets, then the connections of requests answered since they began
 *  to close, which would else be kept for the whole keep-alive. */
export async function drainServers(servers: Server[], graceMs?: number): Promise<void> {
  await drainAllSockets(graceMs)
  for (const server of servers) server.closeIdleConnections()
}

const UPGRADE_STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict',
  429: 'Too Many Requests', 503: 'Service Unavailable',
}

/** Reason phrase for a refused upgrade. Clients key off the number; this is for whoever reads a capture. */
export function upgradeStatusText(status: number): string {
  return UPGRADE_STATUS_TEXT[status] ?? 'Service Unavailable'
}

/** A socket signed in with the person's SSO access token alone (the device and voice-stream sockets): precisely the
 *  first WS subprotocol, never x-api-key. */
export function accessTokenFromProtocol(req: IncomingMessage): string | undefined {
  const raw = req.headers['sec-websocket-protocol']
  const first = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim()
  return first || undefined
}
