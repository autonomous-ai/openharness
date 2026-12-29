/**
 * The socket and its gateway in one process, as the daemon builds them (core/main.ts), for the specs that
 * drive the relay through the socket. It takes the arguments the socket took when it held the backend link
 * itself, so a spec written against that reads as it did; `gatewayOf` is the gateway it was built with.
 */
import { BackendSocket } from '../backendSocket.js'
import type { RemoteClient, RemoteRole } from '../core/api.js'
import { RelayGateway } from '../gateway/gateway.js'
import type { AuthSessionManager } from '../lib/authRefresh.js'
import * as C from '../lib/e2ee/core.js'
import { deriveTerminalBinaryKey, openTerminalBinary, sealTerminalBinary } from '../lib/e2ee/terminalSeal.js'
import type { TerminalBinaryClear } from '../lib/terminalBinary.js'

export function relaySocket(
  machineId: string,
  auth?: AuthSessionManager,
  onStatus?: (connected: boolean) => void,
  computerId = '',
  autonomousEnv = 'prod',
): BackendSocket {
  const socket = new BackendSocket(machineId, onStatus)
  socket.useGateway(new RelayGateway({ machineId, auth, computerId, autonomousEnv, core: socket.fromGateway }))
  return socket
}

/** The gateway a socket from `relaySocket` was built with. */
export function gatewayOf(socket: BackendSocket): RelayGateway {
  return socket.gateway as RelayGateway
}

/**
 * One frame into the socket as it arrives: a window's on this computer (`local`) straight to the socket's
 * dispatch, anything else (the relay's, a P2P channel's) through the gateway first, which applies the
 * relay's rules and hands on what it admits. Resolves once the frame is handled.
 *
 * A spec that stands in for the seal (`unwrapDown`) says no hello, so its client is told to the core here first, as
 * the gateway tells one whose hello it answered: the core hears nobody else. A client with a session keeps its own.
 */
export function dispatchDown(socket: BackendSocket, frame: Record<string, unknown>, connId: string, transport?: 'relay' | 'local' | 'p2p'): Promise<void> {
  const internals = socket as unknown as { dispatchDown: (f: unknown, c: string, sender: unknown) => Promise<void>; senderOf: (c: string, t: string) => unknown; localClients: Map<string, unknown> }
  // Unsaid, a frame on a window's live connection is that window's, as the socket reads one.
  const from = transport ?? (internals.localClients.has(connId) ? 'local' : 'relay')
  if (from === 'local') return internals.dispatchDown(frame, connId, internals.senderOf(connId, 'local'))
  if (connId && C.isWrapped(frame.payload)) announce(socket, connId)
  return gatewayOf(socket).dispatchDown(frame, connId, from)
}

/** Tells the core of the client a spec speaks for on [connId], unless it was told already. */
export function announce(socket: BackendSocket, connId: string, client: Partial<RemoteClient> = {}): void {
  if (socket.remoteClient(connId)) return
  const { e2ee } = gatewayOf(socket)
  ;(socket as unknown as { remoteClients: Map<string, RemoteClient> }).remoteClients.set(connId, {
    role: e2ee.sessionRole(connId) as RemoteRole, label: null, identity: e2ee.sessionIdentity(connId) ?? connId, direct: false, ...client })
}

/** The upstream link of a socket's gateway, for a spec that reads what it queued or dialed. */
export function upstreamOf(socket: BackendSocket): { queue: Array<{ msg: unknown }>; url: string } {
  return (gatewayOf(socket) as unknown as { link: { queue: Array<{ msg: unknown }>; url: string } }).link
}

/** A paired client with a live session on `connId`: it proves its identity with a hello and reads the
 *  welcome, as the phone app does, so what it seals opens under the gateway's real session. */
export async function pairedClient(socket: BackendSocket, connId: string, opts: { role?: 'web' | 'device'; label?: string; shared?: boolean; sharedWith?: string; machineId?: string; kind?: 'viewer'; identity?: C.Identity } = {}) {
  const gateway = gatewayOf(socket)
  // A key given again is the same device on a new connection.
  const identity = opts.identity ?? C.newIdentity()
  const pub = C.b64e(identity.pub)
  const store = (gateway.e2ee as unknown as { store: { addPaired(pub: string, label: string, at: number, role: string, peer?: { shared?: boolean; sharedWith?: string; kind?: 'machine' | 'viewer'; machineId?: string }): void } }).store
  const kind = opts.machineId ? { kind: 'machine' as const, machineId: opts.machineId } : opts.kind ? { kind: opts.kind } : {}
  store.addPaired(pub, opts.label ?? 'Dee’s phone', Date.now(), opts.role ?? 'web', { shared: opts.shared, sharedWith: opts.sharedWith, ...kind })
  const eph = C.newEphemeral()
  await dispatchDown(socket, { type: 'e2e_hello', payload: { identityPub: pub, ephPub: C.b64e(eph.pub), sig: C.b64e(C.helloSig(identity.priv, gateway.machineId, eph.pub)) } }, connId)
  // The latest: a second hello on a connection replaces its session.
  const welcome = upstreamOf(socket).queue.map((item) => item.msg as { targetConnId?: string; frame?: Record<string, unknown> })
    .filter((msg) => msg.targetConnId === connId && msg.frame?.type === 'e2e_welcome').at(-1)!.frame!
  const p = welcome.payload as Record<string, string>
  const keys = C.sessionKeys(eph.priv, C.b64d(p.ephPub), gateway.machineId, eph.pub, C.b64d(p.ephPub))
  let sent = 0
  let sentBinary = 0
  return {
    pub,
    identity,
    seal: (type: string, payload: Record<string, unknown>): Record<string, unknown> => ({ type, payload: C.wrapPayload(keys.c2s, 'p', sent++, type, undefined, payload) }),
    /** Terminal bytes, sealed as the app seals a keystroke. */
    sealBinary: (frame: TerminalBinaryClear): Uint8Array => sealTerminalBinary(deriveTerminalBinaryKey(keys.c2s), sentBinary++, frame)!,
    open: (frame: Record<string, unknown>): unknown => C.unwrapPayload(keys.s2c, (frame.payload as C.WrappedPayload).__e2e, String(frame.type), frame.dbSessionId as string | undefined),
    /** Terminal bytes the gateway sealed for this client, opened as the app opens them; null if they do not open. */
    openBinary: (sealed: Uint8Array): TerminalBinaryClear | null => openTerminalBinary(deriveTerminalBinaryKey(keys.s2c), sealed)?.frame ?? null,
  }
}
