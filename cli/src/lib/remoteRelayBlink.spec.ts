import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import type { AddressInfo } from 'node:net'
import { BLINK_HOLD_MAX_MS, RemoteRelayPool } from './remoteRelay.js'
import { E2eeManager } from './e2ee/manager.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'
import { b64e, newIdentity } from './e2ee/core.js'
import { E2eeStore } from './e2ee/store.js'
import type { LocalClientSink } from '../backendSocket.js'

/**
 * #6196. Another computer's link is gone for a few seconds (a backend deploy, its own update, a blink of its network).
 * The window's select in that gap was answered MACHINE_OFFLINE, and the machine held for 30 s, though it was back in 3.
 * A machine with a session in the last minute is asked again soon instead, and the select waits for it.
 *
 * The backend here is a stand-in that answers selects as webWs.ts does; the machine behind it is a real E2eeManager, so
 * a select that is answered is a whole session. The hold's steps are the test's own, a tenth of the product's.
 */
const machineId = 'abcdabcdabcdabcdabcdabcdabcdabcd'
const select = { type: 'machine_select', payload: { machineId } }
const STEPS = [100, 200, 200, 200, 200, 200]
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.restoreAllMocks() })

async function world() {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let off = false
  let busy = false
  let going = 0
  let dials = 0
  const sockets = new Set<WebSocket>()
  const self = newIdentity()
  const managers = new Map<string, E2eeManager>()
  const store = new E2eeStore(); store.init()
  const peers = new MachinePeerStore(); peers.pin(machineId, b64e(store.getIdentity().pub), 'test remote')
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>(resolve => wss.once('listening', resolve))
  wss.on('connection', (ws) => {
    dials++
    sockets.add(ws)
    const connId = `conn-${dials}`
    // The machine's side of this session: its own manager, as the gateway keeps one session per client connection.
    const manager = new E2eeManager({ machineId, isConnected: () => true, sendTo: (_id, frame) => ws.send(JSON.stringify(frame)) })
    manager.trustPeer({ pub: b64e(self.pub), kind: 'machine', machineId: '12341234123412341234123412341234', label: 'test client' })
    managers.set(connId, manager)
    ws.on('close', () => { sockets.delete(ws); manager.dropSession(connId) })
    // The server itself is going, as in a deploy: it closes the socket as restarting before it answers anything.
    if (going > 0) { going--; ws.close(1012); return }
    ws.send(JSON.stringify({ type: 'connected', payload: { userId: 'user-1' } }))
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return
      const frame = JSON.parse(raw.toString()) as { type: string }
      if (frame.type === 'machine_select') {
        ws.send(JSON.stringify(busy
          ? { type: 'machine_select_error', payload: { machineId, error: 'RATE_LIMITED', retryAfterMs: 30_000 } }
          : off
          ? { type: 'machine_select_error', payload: { machineId, error: 'MACHINE_OFFLINE', retryAfterMs: 30_000 } }
          : { type: 'connected', payload: { machineId, p2p: null } }))
      } else if (frame.type === 'e2e_hello') manager.handleFrame(connId, frame)
    })
  })
  let now = 1_000_000
  const pool = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never,
    `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, self, peers,
    { p2p: false, now: () => now, blinkStepsMs: STEPS, random: () => 0.5 })
  cleanups.push(async () => {
    pool.close()
    for (const ws of wss.clients) ws.terminate()
    await new Promise<void>(resolve => wss.close(() => resolve()))
  })
  const sink: LocalClientSink = { sendFrame: () => true, sendBinary: () => true }
  let closed = 0
  const window = () => pool.acquire(machineId, 'prod', select, sink, () => { closed++ })
  return {
    pool, window,
    background: () => pool.acquireIsolated(machineId, 'prod', select, sink, () => {}),
    dials: () => dials,
    closed: () => closed,
    advance(ms: number) { now += ms },
    /** The machine's link goes: every socket to it ends, and selects are answered offline until [back]. */
    async goAway() {
      off = true
      for (const ws of sockets) ws.terminate()
      await vi.waitFor(() => expect(closed).toBeGreaterThan(0))
    },
    back() { off = false },
    /** The next [n] dials meet the server itself going (a deploy), not the machine's word. */
    serverGoing(n: number) { going = n },
    /** Selects are refused for another reason than offline, with the backend's word to wait 30 s. */
    busy(on: boolean) { busy = on },
  }
}

describe('a computer gone for a few seconds (#6196)', () => {
  // The machine is back between the hold's first and second ask, its second and third, and its fifth and sixth.
  it.each([150, 400, 1_000])('is selected again under 3 s (here 0.3 s) from its return, back after %i ms', async (awayMs) => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    const goneAt = Date.now()
    // The Desktop selects again the moment its window closes.
    const again = w.window()
    setTimeout(() => w.back(), awayMs)
    await again
    const backAfter = Date.now() - goneAt - awayMs
    expect(backAfter).toBeLessThan(300)
  })

  it('a deploy: the server refuses once, then the machine is offline twice, then back: selected under 3 s (here 0.3 s)', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    const before = w.dials()
    w.serverGoing(1)
    const goneAt = Date.now()
    const again = w.window()
    // Asks at 0 (the server going), 100 and 300 ms (offline), then back before the fourth at 500 ms.
    setTimeout(() => w.back(), 400)
    await again
    expect(Date.now() - goneAt - 400).toBeLessThan(300)
    expect(w.dials() - before).toBe(4)
  })

  it('the server going through the whole hold forgets nothing: the next select is held again', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    w.serverGoing(1 + STEPS.length)
    await expect(w.window()).rejects.toBeTruthy()
    // A second later the server is up and says the machine is offline: it is asked again, not refused for 30 s.
    w.advance(1_000)
    const before = w.dials()
    const again = w.window()
    // Offline at once, back before the next ask at 100 ms: two dials, where a refusal would have been none.
    setTimeout(() => w.back(), 50)
    await again
    expect(w.dials() - before).toBe(2)
  })

  it('stays refused after the hold, and the next ask is the backend\'s 30 s, as before', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    const before = w.dials()
    const startedAt = Date.now()
    await expect(w.window()).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    // One ask at once, then one after each step.
    expect(w.dials() - before).toBe(1 + STEPS.length)
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(STEPS.reduce((a, b) => a + b, 0))
    // The app's retries in the next 30 s are answered from the refusal, without a dial; after them, one dial.
    w.advance(29_000)
    await expect(w.window()).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    expect(w.dials() - before).toBe(1 + STEPS.length)
    w.advance(1_001)
    await expect(w.window()).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    expect(w.dials() - before).toBe(2 + STEPS.length)
  })

  it('a pool closed during a hold dials no more: the held select is refused', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    const held = w.window()
    held.catch(() => {})
    await new Promise(done => setTimeout(done, 50))
    w.back()
    const before = w.dials()
    w.pool.close()
    await expect(held).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    expect(w.dials()).toBe(before)
  })

  it('ends at once when the account\'s machine list says it is back', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    const held = w.window()
    await new Promise(done => setTimeout(done, 150))
    w.back()
    const toldAt = Date.now()
    w.pool.listed([])
    await held
    // Not at the next step (here 200 ms after the last ask): at once.
    expect(Date.now() - toldAt).toBeLessThan(150)
  })

  it('ends at once when another session with it comes up', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    const held = w.window()
    await new Promise(done => setTimeout(done, 150))
    w.back()
    const at = Date.now()
    const other = await w.background()
    await held
    expect(Date.now() - at).toBeLessThan(150)
    other.detach()
  })

  it('a refusal for another reason than offline is answered from memory, as before: six selects, one dial', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    w.busy(true)
    const before = w.dials()
    await expect(w.window()).rejects.toBeTruthy()
    for (let i = 0; i < 5; i++) { w.advance(2_000); await expect(w.window()).rejects.toBeTruthy() }
    expect(w.dials() - before).toBe(1)
  })

  it('a computer not seen in the last minute is refused at once, as before', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    w.advance(61_000)
    const before = w.dials()
    await expect(w.window()).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    expect(w.dials() - before).toBe(1)
  })

  it('off for an hour: the hold\'s asks once, and the rest as before', async () => {
    const w = await world()
    const first = await w.window()
    await w.goAway()
    first.detach()
    const before = w.dials()
    // The Desktop asks again as it does when parked: 30 s, 1, 2, 4, 8, 15 min, then every 15 min.
    let at = 0
    for (const wait of [0, 30, 60, 120, 240, 480, 900, 900, 900].map(s => s * 1_000)) {
      at += wait
      if (at > 3_600_000) break
      w.advance(wait)
      await expect(w.window()).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    }
    const asks = w.dials() - before
    // Today's schedule for these selects is one dial each but those inside a backoff: 30 s, 1, 2, 4, 5 min.
    expect(asks).toBe(STEPS.length + 8)
  })

  it('the product\'s last ask starts before the window\'s 15 s wait', () => {
    expect(BLINK_HOLD_MAX_MS).toBeLessThan(15_000)
  })
})
