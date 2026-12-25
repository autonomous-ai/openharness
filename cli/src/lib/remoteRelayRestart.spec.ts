import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import type { AddressInfo, Socket } from 'node:net'
import { RemoteRelayPool } from './remoteRelay.js'
import { E2eeManager } from './e2ee/manager.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'
import { b64e, newIdentity } from './e2ee/core.js'
import { E2eeStore } from './e2ee/store.js'
import type { LocalClientSink } from '../backendSocket.js'
import { VERSION } from '../version.js'

const machineId = 'abcdabcdabcdabcdabcdabcdabcdabcd'
type Frame = { type: string; payload?: Record<string, unknown> }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

/** `opening`: what the machine sends a client as its session opens, right behind the welcome and in one write with it. */
async function fixture(opts: { offline?: boolean; lingerMs?: number; opening?: Frame[] } = {}) {
  const sockets = new Map<string, WebSocket>()
  const urls: string[] = []
  let next = 0
  let hellos = 0
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>(resolve => wss.once('listening', resolve))
  const managerDeps = {
    machineId, isConnected: () => true,
    sendTo: (id: string, frame: unknown) => sockets.get(id)?.send(JSON.stringify(frame)),
    onSessionOpened: (id: string) => { for (const frame of opts.opening ?? []) sockets.get(id)?.send(JSON.stringify(manager.wrapFor(id, frame))) },
  }
  let manager: E2eeManager = new E2eeManager(managerDeps)
  const self = newIdentity()
  manager.trustPeer({ pub: b64e(self.pub), kind: 'machine', machineId: '12341234123412341234123412341234', label: 'test client' })
  const store = new E2eeStore(); store.init()
  const peerPub = b64e(store.getIdentity().pub)
  const peers = new MachinePeerStore(); peers.pin(machineId, peerPub, 'test remote')
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'fixture-token' } as never,
    `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    self, peers, { p2p: false, lingerMs: opts.lingerMs },
  )
  wss.on('connection', (ws, req) => {
    urls.push(req.url ?? '')
    const id = `remote-${++next}`
    sockets.set(id, ws)
    ws.on('close', () => { sockets.delete(id); manager.dropSession(id) })
    ws.on('message', raw => {
      const frame = JSON.parse(raw.toString()) as Frame
      if (frame.type === 'machine_select') {
        ws.send(JSON.stringify({ type: 'connected', payload: { machineId } }))
        if (opts.offline) ws.send(JSON.stringify({ type: 'node_status', payload: { online: false } }))
      } else if (frame.type === 'e2e_hello') {
        hellos++
        const { _socket: socket } = ws as unknown as { _socket: Socket }
        socket.cork()
        if (!opts.offline) manager.handleFrame(id, frame)
        socket.uncork()
      } else if (frame.type === 'agents_list') {
        const clear = manager.unwrapDown(id, frame)
        if (clear) ws.send(JSON.stringify(manager.wrapTarget(id, 'agents_list_result', { ...clear.payload as object, agents: [{ id: 'still-here' }] })))
      }
    })
  })
  cleanups.push(async () => {
    pool.invalidate(machineId); pool.invalidateIsolated(machineId)
    for (const ws of wss.clients) ws.terminate()
    await new Promise<void>(resolve => wss.close(() => resolve()))
  })
  return {
    pool, peers, peerPub, hellos: () => hellos, urls,
    select: { type: 'machine_select', payload: { machineId } },
    restart() { manager = new E2eeManager(managerDeps) },
    status(online: boolean) { for (const ws of sockets.values()) ws.send(JSON.stringify({ type: 'node_status', payload: { online } })) },
  }
}

describe('remote daemon restart recovery', () => {
  // WebSocket roadmap Phase 0: 2,304 of 2,308 web-ws opens in 15 minutes declared nothing (prod, 2026-10-28).
  it('dials as a daemon relay, saying which CLI and that it reads an HTTP 401', async () => {
    const f = await fixture({ offline: true })
    await f.pool.acquire(machineId, 'prod', f.select, { sendFrame: () => true, sendBinary: () => true }, () => {}).catch(() => {})
    expect(f.urls).toEqual([`/api/web-ws?autonomousEnv=prod&client=relay&v=${encodeURIComponent(VERSION)}&auth=http`])
  })

  it('reports an offline peer immediately during the handshake and keeps its trust', async () => {
    const f = await fixture({ offline: true })
    await expect(f.pool.acquire(machineId, 'prod', f.select, { sendFrame: () => true, sendBinary: () => true }, () => {}))
      .rejects.toMatchObject({ message: 'MACHINE_OFFLINE', closeCode: 1013 })
    expect(f.peers.get(machineId)?.pub).toBe(f.peerPub)
  })

  it.each(['desktop', 'background'] as const)('renegotiates after a remote restart for a %s client, without discarding trust', async kind => {
    const f = await fixture()
    const inbox: Frame[] = []
    const closed = vi.fn()
    const sink: LocalClientSink = { sendFrame: frame => { inbox.push(frame as Frame); return true }, sendBinary: () => true }
    const acquire = () => kind === 'desktop'
      ? f.pool.acquire(machineId, 'prod', f.select, sink, closed)
      : f.pool.acquireIsolated(machineId, 'prod', f.select, sink, closed)
    const first = await acquire()
    await first.send({ type: 'agents_list', payload: { requestId: 'before' } })
    await vi.waitFor(() => expect(inbox.some(frame => frame.payload?.requestId === 'before')).toBe(true))
    // The backend WebSocket survives. Only the remote daemon, which owns the session keys, restarts.
    f.status(false)
    f.restart()
    // 1012, try again: the window reads the code; a close's words never pass on, this daemon's own included (#5366).
    await vi.waitFor(() => expect(closed).toHaveBeenCalledWith(1012, 'RELAY_CLOSED'))
    expect(f.peers.get(machineId)?.pub).toBe(f.peerPub)
    first.detach()
    const second = await acquire()
    f.status(true)
    await second.send({ type: 'agents_list', payload: { requestId: 'after' } })
    await vi.waitFor(() => expect(inbox.some(frame => frame.payload?.requestId === 'after')).toBe(true))
    expect(f.hellos()).toBe(2)
    second.detach()
  })

  it('preserves a healthy session when ordinary online presence arrives', async () => {
    const f = await fixture()
    const closed = vi.fn()
    const inbox: Frame[] = []
    const session = await f.pool.acquire(machineId, 'prod', f.select, { sendFrame: frame => { inbox.push(frame as Frame); return true }, sendBinary: () => true }, closed)
    f.status(true)
    await session.send({ type: 'agents_list', payload: { requestId: 'healthy' } })
    await vi.waitFor(() => expect(inbox.some(frame => frame.payload?.requestId === 'healthy')).toBe(true))
    expect(closed).not.toHaveBeenCalled()
    expect(f.hellos()).toBe(1)
    session.detach()
  })

  // A Windows computer sends the questions still open right behind the welcome (e2ee/manager.ts `answerHello`), so they
  // are here before the window that dialled is attached.
  it.each(['desktop', 'background'] as const)('hands a %s client what the machine sent right behind its welcome, after its own connected', async kind => {
    const f = await fixture({ opening: [{ type: 'commander_question', payload: { requestId: 'q1' } }, { type: 'commander_questions_open', payload: { requestIds: ['q1'] } }] })
    const inbox: string[] = []
    const sink: LocalClientSink = { sendFrame: frame => { inbox.push(String(frame.type)); return true }, sendBinary: () => true }
    const session = await (kind === 'desktop' ? f.pool.acquire(machineId, 'prod', f.select, sink, () => {}) : f.pool.acquireIsolated(machineId, 'prod', f.select, sink, () => {}))
    await session.send({ type: 'agents_list', payload: { requestId: 'after' } })
    await vi.waitFor(() => expect(inbox).toContain('agents_list_result'))
    expect(inbox).toEqual(['connected', 'commander_question', 'commander_questions_open', 'agents_list_result'])
    session.detach()
  })

  // Each is told its own `connected` first, whether the other's window is still there or closed while it was dialled.
  it.each([true, false])('hands it to every window that waited on the one dial, the first still there: %s', async there => {
    const f = await fixture({ opening: [{ type: 'commander_question', payload: { requestId: 'q1' } }, { type: 'commander_questions_open', payload: { requestIds: ['q1'] } }] })
    const inboxes: string[][] = [[], []]
    const sessions = await Promise.all(inboxes.map((inbox, i) => f.pool.acquire(machineId, 'prod', f.select,
      { sendFrame: frame => { inbox.push(String(frame.type)); return there || i > 0 }, sendBinary: () => true }, () => {})))
    expect(f.hellos()).toBe(1)
    const told = ['connected', 'commander_question', 'commander_questions_open']
    expect(inboxes).toEqual([there ? told : told.slice(0, 2), told])
    for (const session of sessions) session.detach()
  })

  it('passes it through the viewer proxy, as any later frame: a viewer on the other machine\'s loopback is never opened here', async () => {
    const viewerUrl = 'http://127.0.0.1:4100/view'
    const f = await fixture({ opening: [{ type: 'agent_synced', payload: { agent: { id: 'a1', viewerUrl } } }] })
    const inbox: Frame[] = []
    const session = await f.pool.acquire(machineId, 'prod', f.select, { sendFrame: frame => { inbox.push(frame as Frame); return true }, sendBinary: () => true }, () => {})
    await vi.waitFor(() => expect(inbox.map(frame => frame.type)).toEqual(['connected', 'agent_synced']))
    const agent = inbox[1].payload?.agent as { id: string; viewerUrl: string }
    expect(agent).toMatchObject({ id: 'a1', viewerError: null })
    expect(new URL(agent.viewerUrl).origin).not.toBe(new URL(viewerUrl).origin)
    session.detach()
  })

  // The viewer proxy holds an agents_list_result to rewrite its viewers, and hands it on later through the entry's
  // sink: that reply still reaches only the client that asked (#5299).
  it('the viewer proxy\'s delayed agents_list_result reaches only the client that asked', async () => {
    const f = await fixture()
    const mine: Frame[] = []
    const other: Frame[] = []
    const inbox = (frames: Frame[]): LocalClientSink => ({ sendFrame: frame => { frames.push(frame as Frame); return true }, sendBinary: () => true })
    const asker = await f.pool.acquire(machineId, 'prod', f.select, inbox(mine), () => {})
    const watcher = await f.pool.acquire(machineId, 'prod', f.select, inbox(other), () => {})
    await asker.send({ type: 'agents_list', payload: { requestId: 'mine' } })
    await vi.waitFor(() => expect(mine.some(frame => frame.type === 'agents_list_result' && frame.payload?.requestId === 'mine')).toBe(true))
    // One fan-out hands a frame to every client it goes to at once: the other's inbox is final here.
    expect(other.filter(frame => frame.type === 'agents_list_result')).toEqual([])
    asker.detach(); watcher.detach()
  })

  it('an obsolete view detaching cannot evict the replacement connection later', async () => {
    const f = await fixture({ lingerMs: 10 })
    const sink = { sendFrame: () => true, sendBinary: () => true }
    const first = await f.pool.acquire(machineId, 'prod', f.select, sink, () => {})
    f.pool.invalidate(machineId)
    const second = await f.pool.acquire(machineId, 'prod', f.select, sink, () => {})
    first.detach()
    first.detach()
    await new Promise(resolve => setTimeout(resolve, 40))
    const third = await f.pool.acquire(machineId, 'prod', f.select, sink, () => {})
    expect(f.hellos()).toBe(2)
    second.detach(); third.detach()
  })
})
