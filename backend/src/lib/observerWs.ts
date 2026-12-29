import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, type RawData } from 'ws'
import { createWss, WS_LIMITS } from './wsServer.js'
import { authenticateAccessToken, type AuthUser } from './ssoAuth.js'
import { parseAutonomousEnvironment } from './autonomousEnvironment.js'
import { extractKey } from '../utils/crypto.js'
import { recipientShare } from '../routes/harnessShares.js'
import { recipientLink } from '../routes/harnessLinks.js'
import type { AutonomousEnvironment } from './autonomousEnvironment.js'
import { prisma } from './prisma.js'
import { publishDown, subscribeUp, subscribeShareChanged } from './bus.js'
import { guardedSendJson } from './wsSend.js'
import { trackSocketLiveness } from './hub.js'
import { createOrderedInbox } from './orderedInbox.js'
import { declaredKind, trackSocket } from './wsAttribution.js'
import { markCpuKind } from './selfProfile.js'
import { parseFrame } from './wsFrame.js'

const wss = createWss(WS_LIMITS.web, { echoFirstProtocol: true })
const RECHECK_MS = 60_000

export function handleObserverUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
  void (async () => {
    const token = extractKey(req)
    const url = new URL(req.url ?? '/', 'http://localhost')
    const linkMode = url.searchParams.has('link')
    const id = url.searchParams.get(linkMode ? 'link' : 'share') ?? ''
    if ((!token && !linkMode) || !/^[a-f0-9-]{36}$/.test(id)) { socket.destroy(); return }
    const autonomousEnv = parseAutonomousEnvironment(url.searchParams.get('autonomousEnv'))
    const user = token ? await authenticateAccessToken(token, autonomousEnv) : null
    const share = linkMode ? await recipientLink(id, user, autonomousEnv) : await recipientShare(id, user!)
    if (socket.destroyed) return
    const declared = declaredKind(url.searchParams)
    wss.handleUpgrade(req, socket, head, ws => {
      if (!share) { ws.close(4403, 'Sharing ended or invitation expired'); return }
      void attachObserver(ws, user, share, linkMode ? autonomousEnv : undefined, declared)
        .catch(() => ws.close(1013, 'Sharing temporarily unavailable'))
    })
  })().catch(() => { if (!socket.destroyed) socket.destroy() })
}

/** Separate from the machine hub: no group key, machine inventory, P2P, or generic RPC route. */
export async function attachObserver(ws: WebSocket, user: AuthUser | null,
  share: { id: string; machineId: string; ownerId: string }, linkEnv?: AutonomousEnvironment,
  declared: ReturnType<typeof declaredKind> = { client: 'unknown', version: null }): Promise<void> {
  // Its connect and disconnect lines (lib/wsAttribution.ts). Never the share or link id: a link's is its address.
  const track = trackSocket('observer', 'observer', ws, { ...declared, userId: user?.sub, machineId: share.machineId })
  ws.once('close', (code: number, reason?: Buffer) => track.closed(code, reason?.toString()))
  const connId = `observer:${randomUUID()}`
  const send = (frame: unknown) => guardedSendJson(ws, frame, 'must')
  const disposers: Array<() => void> = [trackSocketLiveness(ws, 'observer')]
  let closed = false
  let opened = false
  const down = (type: string, payload: unknown) => publishDown(share.machineId, { connId, frame: { type, payload } })
  const close = () => {
    closed = true
    for (const dispose of disposers.splice(0)) dispose()
    void down('observer_close', {}).catch(() => {})
  }
  ws.once('close', close)
  // Each change to the share or link is told; the minute's re-check covers the rest, and an invitation is read again the moment
  // it ends.
  let expiry: NodeJS.Timeout | undefined
  disposers.push(() => clearTimeout(expiry))
  // `refused`: the guest was told its input is refused since the share last let it type.
  let writable = false, asked = 0, refused = false
  const check = async () => {
    const ask = ++asked
    try {
      const allowed = linkEnv ? await recipientLink(share.id, user, linkEnv) : await recipientShare(share.id, user!)
      if (!allowed) { writable = false; ws.close(4403, 'Sharing ended or invitation expired'); return }
      // Input passes only while the newest answer is an email invitation that says write: a switch to read stops it at
      // once, an older answer landing late changes nothing, and a link never passes it.
      if (ask === asked) {
        writable = !linkEnv && 'permission' in allowed && allowed.permission === 'write'
        if (writable) refused = false
      }
      if (closed || !('expiresAt' in allowed)) return
      clearTimeout(expiry)
      // Later ends are armed by a later minute's check (a timer past 24.8 days would fire at once).
      const left = allowed.expiresAt.getTime() - Date.now()
      if (left < RECHECK_MS) expiry = setTimeout(() => { void check() }, left)
    } catch { writable = false; ws.close(1013, 'Sharing temporarily unavailable') }
  }
  const timer = setInterval(() => { void check() }, RECHECK_MS)
  timer.unref()
  disposers.push(() => clearInterval(timer))
  const keep = (dispose: () => void) => { if (closed) dispose(); else disposers.push(dispose) }
  keep(await subscribeShareChanged(share.id, () => { void check() }))
  keep(await subscribeUp(share.machineId, message => {
    if (closed) return
    const frame = message.frame
    if (frame.type === 'node_status' && (frame.payload as { online?: boolean })?.online === false) {
      ws.close(1012, 'Owner is offline'); return
    }
    if (message.targetConnId !== connId) return
    if (['observer_welcome', 'observer_frame', 'observer_closed'].includes(String(frame.type))) send(frame)
  }))
  if (closed) return
  await check()
  if (ws.readyState !== WebSocket.OPEN) return
  const profile = user ? await prisma.user.findUnique({ where: { id: user.sub }, select: { name: true } }) : null
  if (closed) return
  send({ type: 'observer_connected' })
  // Each message is bounded before decoding; encrypted content is interpreted only on the owner daemon.
  let windowStart = Date.now(), count = 0
  const inbox = createOrderedInbox<{ raw: RawData; binary: boolean }>(async ({ raw, binary }) => {
    // The ws library keeps emitting what the guest sends while the close handshake waits on its reply, up to 30 s:
    // once the server closed the guest, for whatever reason, nothing more it sends is looked at.
    if (closed || ws.readyState !== WebSocket.OPEN) return
    if (Date.now() - windowStart >= 1000) { windowStart = Date.now(); count = 0 }
    if (binary || (Array.isArray(raw) ? raw.reduce((n, b) => n + b.length, 0) : raw.byteLength) > 64 * 1024 || ++count > 120) { ws.close(1008, 'Invalid observer message'); return }
    const frame = parseFrame<{ type?: string; payload?: Record<string, unknown> }>(raw, 'observer')
    if (!frame) { ws.close(1008, 'Invalid observer message'); return }
    if (!opened && frame.type === 'observer_hello' && typeof frame.payload?.ephemeral === 'string'
      && /^[A-Za-z0-9+/]{43}=$/.test(frame.payload.ephemeral)) {
      opened = true
      await down('observer_open', { ...(linkEnv ? { linkId: share.id } : { shareId: share.id }),
        email: user?.email.trim().toLowerCase() ?? '',
        ...(user ? { authorId: user.sub, authorName: profile?.name || user.email.trim().split('@')[0], owner: user.sub === share.ownerId } : {}),
        ephemeral: frame.payload.ephemeral }).catch(() => ws.close(1013, 'Owner unavailable'))
    } else if (opened && (frame.type === 'observer_frame' || frame.type === 'observer_input') && frame.payload?.__e2e) {
      // Input the share does not allow is dropped, not closed: the guest keeps watching, and the owner's daemon, which
      // checks the share again, tells it control ended.
      if (frame.type === 'observer_frame' || writable) {
        await down(frame.type, frame.payload).catch(() => ws.close(1013, 'Owner unavailable'))
      } else if (!refused) {
        // The owner never sees dropped input, so nothing would answer it: the guest's relay is told, once until the
        // share lets it type again, and reads from then on. The frame carries nothing of the share or the input.
        refused = true
        send({ type: 'observer_input_refused' })
      }
    } else ws.close(1008, 'Observer connections are view only')
  }, () => ws.close(1013, 'Sharing temporarily unavailable'), () => ws.close(1008, 'Too many observer messages'))
  ws.on('message', (raw, binary) => { markCpuKind('observer-ws'); inbox.enqueue({ raw, binary }) })
}
