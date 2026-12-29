import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import type { AddressInfo } from 'node:net'
import { RemoteRelayPool } from './remoteRelay.js'
import { MachineListCache } from '../device/machineList.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'
import { b64e, newIdentity } from './e2ee/core.js'
import type { LocalClientSink } from '../backendSocket.js'

/**
 * A machine the account's machine list already shows offline is not dialled. Prod, 2026-11-04: about 3,600 web-ws
 * opens an hour from 76 users, mostly CLI 0.5.33, each signed in, refused MACHINE_OFFLINE and closed in ~120 ms. The
 * 2026-10-28 backoff is per machine and capped at 30 s, so a person with many offline machines kept the loop going,
 * and every open cost the backend a session sign-in.
 */
const machineId = 'abcdabcdabcdabcdabcdabcdabcdabcd'
const other = 'efefefefefefefefefefefefefefefef'
const sink: LocalClientSink = { sendFrame: () => true, sendBinary: () => true }
const select = (id: string, extra: Record<string, unknown> = {}) => ({ type: 'machine_select', payload: { machineId: id, ...extra } })
const offline = { message: 'MACHINE_OFFLINE', closeCode: 1013 }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0)) await cleanup() })

/** A backend that refuses every select as webWs.ts refuses a relay's select of an offline machine. */
async function offlineBackend(onRecheck?: (maxAgeMs: number) => void | Promise<void>, onDial?: () => void) {
  const dials: string[] = []
  let otherKey = false
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>(resolve => wss.once('listening', resolve))
  wss.on('connection', ws => {
    ws.send(JSON.stringify({ type: 'connected', payload: { userId: 'user-1' } }))
    ws.on('message', raw => {
      const frame = JSON.parse(raw.toString()) as { type: string; payload: { machineId: string } }
      if (frame.type === 'e2e_hello') ws.send(JSON.stringify({ type: 'e2e_welcome', payload: {} }))
      if (frame.type !== 'machine_select') return
      dials.push(frame.payload.machineId)
      onDial?.()
      if (otherKey) return void ws.send(JSON.stringify({ type: 'connected', payload: { machineId: frame.payload.machineId } }))
      ws.send(JSON.stringify({ type: 'machine_select_error', payload: { machineId: frame.payload.machineId, error: 'MACHINE_OFFLINE', retryAfterMs: 30_000 } }))
    })
  })
  let now = 1_000_000
  let why: string | null = null
  let rechecks = 0
  const asked: number[] = []
  const peers = new MachinePeerStore()
  peers.pin(machineId, b64e(newIdentity().pub), 'test remote')
  peers.pin(other, b64e(newIdentity().pub), 'test remote 2')
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'fixture-token' } as never,
    `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    newIdentity(), peers, { p2p: false, unlinkedWhy: () => why, now: () => now, recheckList: async (maxAgeMs) => { rechecks++; asked.push(maxAgeMs); await onRecheck?.(maxAgeMs) } },
  )
  cleanups.push(async () => {
    peers.unlink(machineId); peers.unlink(other)
    pool.close()
    for (const ws of wss.clients) ws.terminate()
    await new Promise<void>(resolve => wss.close(() => resolve()))
  })
  return {
    pool, peers,
    because(reason: string | null) { why = reason },
    /** On, and answering with another key than the one linked here; or refused as off again. */
    answersWithAnotherKey(yes: boolean) { otherKey = yes },
    dials: (id = machineId) => dials.filter(d => d === id).length,
    rechecks: () => rechecks,
    asked: () => asked,
    now: () => now,
    advance(ms: number) { now += ms },
    window: (id = machineId) => pool.acquire(id, 'prod', select(id), sink, () => {}),
    redial: () => pool.acquire(machineId, 'prod', select(machineId, { forceReconnect: true }), sink, () => {}),
    background: () => pool.acquireIsolated(machineId, 'prod', select(machineId), sink, () => {}),
  }
}

/** The same behind the gateway's own list cache, on one clock, each read of the backend's list taking 200 ms. */
async function behindTheCache(ids: string[]) {
  let list = ids
  let reads = 0
  const b = await offlineBackend(async (maxAgeMs) => { await cache.refresh({ maxAgeMs }) })
  vi.spyOn(Date, 'now').mockImplementation(b.now)
  const cache = new MachineListCache(async () => {
    reads++
    b.advance(200)
    return { status: 200, body: { machines: ids.map(id => ({ machineId: id, status: list.includes(id) ? 'stopped' : 'running' })) } }
  }, () => 'this-computer', () => {}, '/nonexistent', () => null, false)
  cache.listen(() => b.pool.listed(cache.list().machines.filter(m => m.state === 'offline').map(m => m.machineId)))
  await cache.refresh()
  reads = 0
  const start = b.now()
  return {
    ...b, reads: () => reads,
    seconds: () => (b.now() - start) / 1000,
    /** Until [second], unless a read has run past it. */
    until(second: number) { b.advance(Math.max(0, start + second * 1000 - b.now())) },
    back() { list = [] },
  }
}

describe('a machine the machine list shows offline', () => {
  it('is not dialled by the window, a background client or an explicit redial', async () => {
    const b = await offlineBackend()
    b.pool.listed([machineId])
    for (let minute = 0; minute < 10; minute++) {
      await expect(b.window()).rejects.toMatchObject(offline)
      await expect(b.background()).rejects.toMatchObject(offline)
      await expect(b.redial()).rejects.toMatchObject(offline)
      b.advance(60_000)
    }
    expect(b.dials()).toBe(0)
  })

  it.each(['the list', 'its last refusal'])('off by %s and not linked: says why it is not linked first; off when nothing says why', async (by) => {
    const b = await offlineBackend()
    if (by === 'the list') b.pool.listed([machineId])
    else await expect(b.window()).rejects.toMatchObject(offline)
    const dials = b.dials()
    b.peers.unlink(machineId)
    for (const why of ['MACHINE_REMOVED', 'MACHINE_SET_UP_AGAIN', 'TOO_MANY']) {
      b.because(why)
      const said = { message: why, closeCode: 4404 }
      await expect(b.window()).rejects.toMatchObject(said)
      await expect(b.background()).rejects.toMatchObject(said)
    }
    b.because(null)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(dials)
  })

  it('off, after it answered with another key than the one linked here: still says it was set up again, until its new link', async () => {
    const b = await offlineBackend()
    b.because('MACHINE_SET_UP_AGAIN')
    const again = { message: 'MACHINE_SET_UP_AGAIN', closeCode: 4404 }
    b.answersWithAnotherKey(true)
    await expect(b.window()).rejects.toMatchObject(again)
    b.answersWithAnotherKey(false)
    b.pool.listed([machineId])
    await expect(b.window()).rejects.toMatchObject(again)
    await expect(b.background()).rejects.toMatchObject(again)
    // Linked with its new key, which the account's list may not name yet.
    b.peers.pin(machineId, b64e(newIdentity().pub), 'test remote')
    await expect(b.window()).rejects.toMatchObject(offline)
    await expect(b.background()).rejects.toMatchObject(offline)
  })

  it.each(['MACHINE_REMOVED', 'MACHINE_SET_UP_AGAIN', 'TOO_MANY'])('off and linked: off, whatever the list says of another key (%s)', async (why) => {
    const b = await offlineBackend()
    b.because(why)
    await expect(b.window()).rejects.toMatchObject(offline)
    b.pool.listed([machineId])
    await expect(b.window()).rejects.toMatchObject(offline)
  })

  it('taken out while it is asked for: says so at once', async () => {
    const taken = () => { b.peers.unlink(machineId); b.because('MACHINE_REMOVED') }
    const b = await offlineBackend(undefined, () => taken())
    await expect(b.window()).rejects.toMatchObject({ message: 'MACHINE_REMOVED', closeCode: 4404 })
    expect(b.dials()).toBe(1)
  })

  it('is dialled again as soon as the list shows it online', async () => {
    const b = await offlineBackend()
    b.pool.listed([machineId])
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(0)
    b.pool.listed([])
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(1)
  })

  it('coming online lifts the backoff of an earlier refusal, so the next select dials at once', async () => {
    const b = await offlineBackend()
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(1)
    b.pool.listed([machineId])
    b.advance(5_000)
    b.pool.listed([])
    await expect(b.window()).rejects.toMatchObject(offline)
    await expect(b.background()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(2)
  })

  it('asks the list again at most every 5 minutes once a machine has been held for 5 minutes', async () => {
    const b = await offlineBackend()
    b.pool.listed([machineId])
    b.advance(5 * 60_000)
    await expect(b.window()).rejects.toMatchObject(offline)
    await expect(b.background()).rejects.toMatchObject(offline)
    expect(b.rechecks()).toBe(1)
    b.advance(5 * 60_000 - 1)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.rechecks()).toBe(1)
    b.advance(1)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.rechecks()).toBe(2)
    expect(b.asked()).toEqual([5 * 60_000, 5 * 60_000])
  })

  // #6094: two computers took an update together, each read the list exactly while the other was away, and one called the
  // other offline for minutes though it was back in 13 s.
  it.each([[15, 40], [35, 70]])('reaches a machine back at %i s by %i s, asked every 2 s', async (backAt, by) => {
    const b = await behindTheCache([machineId])
    for (let second = 0; second < 300 && !b.dials(); second += 2) {
      b.until(second)
      if (second >= backAt) b.back()
      await expect(b.window()).rejects.toMatchObject(offline)
    }
    expect(b.dials()).toBe(1)
    expect(b.seconds()).toBeLessThanOrEqual(by)
  })

  it('refuses at once, with no read, an ask on a list younger than 30 s', async () => {
    const b = await offlineBackend()
    b.pool.listed([machineId])
    b.advance(29_999)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.rechecks()).toBe(0)
    b.advance(1)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.rechecks()).toBe(1)
  })

  it('asks at 30 s though a redial just before was answered from the same list', async () => {
    const b = await behindTheCache([machineId])
    b.until(29)
    await expect(b.redial()).rejects.toMatchObject(offline)
    expect(b.reads()).toBe(0)
    b.until(30)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.reads()).toBe(1)
  })

  it('asks again once the clock was set back, and no more often after it', async () => {
    const b = await behindTheCache([machineId])
    b.until(30)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.reads()).toBe(1)
    b.advance(-600_000)
    for (let second = 0; second < 20; second += 2) {
      await expect(b.window()).rejects.toMatchObject(offline)
      b.advance(2_000)
    }
    expect(b.reads()).toBe(2)
    expect(b.dials()).toBe(0)
  })

  it('answers every other ask at once while one waits for the list, and joins them on one dial once it is back', async () => {
    let read = () => {}
    const b = await offlineBackend(() => new Promise<void>(resolve => { read = resolve }))
    b.pool.listed([machineId])
    b.advance(30_000)
    const waiting = expect(b.window()).rejects.toMatchObject(offline)
    await expect(b.window()).rejects.toMatchObject(offline)
    await expect(b.background()).rejects.toMatchObject(offline)
    expect(b.rechecks()).toBe(1)
    b.pool.listed([])
    const other = expect(b.window()).rejects.toMatchObject(offline)
    read()
    await Promise.all([waiting, other])
    expect(b.dials()).toBe(1)
  })

  it('refuses an ask whose read of the list failed', async () => {
    const b = await offlineBackend(() => Promise.reject(new Error('unreachable')))
    b.pool.listed([machineId])
    b.advance(30_000)
    await expect(b.window()).rejects.toMatchObject(offline)
    await expect(b.redial()).rejects.toMatchObject(offline)
    expect(b.rechecks()).toBe(2)
    expect(b.dials()).toBe(0)
  })

  // The second hour is what it cost before #6094.
  it.each([1, 20])('costs, for %i machines offline throughout and asked every 10 s, 12 reads of the backend\'s list in the first hour and 6 in the next', async (count) => {
    const ids = Array.from({ length: count }, (_, i) => i.toString(16).padStart(32, 'a'))
    const b = await behindTheCache(ids)
    const reads: number[] = []
    for (let hour = 0; hour < 2; hour++) {
      const before = b.reads()
      for (let second = 0; second < 3600; second += 10) {
        b.until(hour * 3600 + second)
        await Promise.all(ids.map(id => expect(b.window(id)).rejects.toMatchObject(offline)))
      }
      reads.push(b.reads() - before)
    }
    expect(reads).toEqual([12, 6])
  })

  it('reads nothing while nobody asks', async () => {
    const b = await offlineBackend(() => b.pool.listed([machineId]))
    vi.useFakeTimers()
    b.pool.listed([machineId])
    b.advance(3_600_000)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(b.rechecks()).toBe(0)
  })

  it('keeps to 5 minutes for a machine offline for hours, though another went offline just now', async () => {
    let list = [machineId]
    const b = await offlineBackend(() => b.pool.listed(list))
    b.pool.listed(list)
    for (let hour = 0; hour < 2; hour++) { b.advance(3_600_000); b.pool.listed(list) }
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.rechecks()).toBe(1)
    list = [machineId, other]
    b.pool.listed(list)
    for (let second = 10; second < 300; second += 10) {
      b.advance(10_000)
      await expect(b.window()).rejects.toMatchObject(offline)
    }
    expect(b.rechecks()).toBe(1)
    await expect(b.window(other)).rejects.toMatchObject(offline)
    expect(b.asked()).toEqual([5 * 60_000, 30_000])
  })

  // Review of #2891: a person pressing Retry on a machine back for a minute would have waited for the 5-minute recheck.
  it('asks the list again on an explicit redial, at most 30 s old, and dials if it shows the machine back', async () => {
    let back = false
    let pool: RemoteRelayPool | null = null
    const b = await offlineBackend(() => { if (back) pool?.listed([]) })
    pool = b.pool
    b.pool.listed([machineId])
    await expect(b.window()).rejects.toMatchObject(offline)
    await expect(b.redial()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(0)
    expect(b.asked()).toEqual([30_000])

    back = true
    b.advance(60_000)
    await expect(b.redial()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(1)
    expect(b.asked()).toEqual([30_000, 30_000])
  })

  it('holds nothing on a list that is not the backend\'s, or one read more than 15 minutes ago', async () => {
    const b = await offlineBackend()
    b.pool.listed([machineId])
    b.pool.listed(null)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(1)

    b.pool.listed([other])
    b.advance(15 * 60_000)
    await expect(b.window(other)).rejects.toMatchObject(offline)
    expect(b.dials(other)).toBe(1)
  })

  it('does not hold a machine the list does not show offline', async () => {
    const b = await offlineBackend()
    b.pool.listed([other])
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(1)
  })
})
