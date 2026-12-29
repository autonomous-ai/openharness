import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { env } from '../config/env.js'
import { WebSocketServer } from 'ws'
import type { AddressInfo } from 'node:net'
import { RelayConnectError, RemoteRelayPool } from './remoteRelay.js'
import { AuthSessionError } from './authSession.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'
import { b64e, newIdentity } from './e2ee/core.js'
import type { LocalClientSink } from '../backendSocket.js'

/**
 * A machine the backend refuses must not cost a backend socket on every select a local client makes. Prod,
 * 2026-10-28: 2,304 of 2,308 web-ws opens in 15 minutes came from daemon relays, median life 0.4 s — open, sign
 * in, select, refused, closed — because the window's pool dialled again on every select (the app's retry, a
 * TUI, a CLI command), and nothing read the backend's retry-after.
 */
const machineId = 'abcdabcdabcdabcdabcdabcdabcdabcd'
const sink: LocalClientSink = { sendFrame: () => true, sendBinary: () => true }
const select = { type: 'machine_select', payload: { machineId } }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

/** Words another program sent: markup, a stack line, 2,000 characters (#5366). */
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
const MARKER = 'OUTSIDE-WORDS-5366'
/** A rejection as everything that reads it sees it: its message and every field it carries. */
const seen = (error: unknown): string => JSON.stringify({ message: (error as Error).message, ...(error as object) })

/** A backend that answers every select the way webWs.ts answers a relay's: `refusal` for this machine. */
async function refusingBackend(refusal: Record<string, unknown>) {
  let dials = 0
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>(resolve => wss.once('listening', resolve))
  wss.on('connection', ws => {
    dials++
    ws.send(JSON.stringify({ type: 'connected', payload: { userId: 'user-1' } }))
    ws.on('message', raw => {
      const frame = JSON.parse(raw.toString()) as { type: string }
      if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'machine_select_error', payload: { machineId, ...refusal } }))
    })
  })
  let now = 1_000_000
  const peers = new MachinePeerStore(); peers.pin(machineId, b64e(newIdentity().pub), 'test remote')
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'fixture-token' } as never,
    `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    newIdentity(), peers, { p2p: false, now: () => now },
  )
  cleanups.push(async () => {
    peers.unlink(machineId); peers.restore([machineId])
    pool.close()
    for (const ws of wss.clients) ws.terminate()
    await new Promise<void>(resolve => wss.close(() => resolve()))
  })
  return {
    pool,
    peers,
    dials: () => dials,
    advance(ms: number) { now += ms },
    window: () => pool.acquire(machineId, 'prod', select, sink, () => {}),
    redial: () => pool.acquire(machineId, 'prod', { ...select, payload: { ...select.payload, forceReconnect: true } }, sink, () => {}),
    background: () => pool.acquireIsolated(machineId, 'prod', select, sink, () => {}),
  }
}

describe('a machine the backend refuses', () => {
  it('is not dialled again, by the window or a background client, until the retry-after has passed', async () => {
    const b = await refusingBackend({ error: 'MACHINE_OFFLINE', retryAfterMs: 30_000 })
    const offline = { message: 'MACHINE_OFFLINE', closeCode: 1013 }
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(1)

    // The app's retry a second later, a CLI command, a monitor pane: answered here, from the refusal.
    b.advance(1_000)
    await expect(b.window()).rejects.toMatchObject(offline)
    await expect(b.background()).rejects.toMatchObject(offline)
    b.advance(28_000)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(1)

    // Once the backend's 30 s are up, the machine is asked again.
    b.advance(1_000)
    await expect(b.window()).rejects.toMatchObject(offline)
    expect(b.dials()).toBe(2)
  })

  it('makes even an explicit redial wait out the retry-after', async () => {
    const b = await refusingBackend({ error: 'MACHINE_OFFLINE', retryAfterMs: 30_000 })
    await expect(b.window()).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    b.advance(5_000)
    await expect(b.redial()).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    expect(b.dials()).toBe(1)
  })

  // Prod, 2026-11-04: ~3,600 refused opens an hour, mostly CLI 0.5.33, whose offline machines were asked every 30 s.
  it('refused as offline is asked again after 30 s, then 1, 2, 4 minutes, at most every 5', async () => {
    const b = await refusingBackend({ error: 'MACHINE_OFFLINE', retryAfterMs: 30_000 })
    const offline = { message: 'MACHINE_OFFLINE' }
    const expected: number[] = []
    for (const wait of [30, 60, 120, 240, 300, 300]) {
      await expect(b.window()).rejects.toMatchObject(offline)
      expected.push(b.dials())
      b.advance(wait * 1_000 - 1)
      await expect(b.window()).rejects.toMatchObject(offline)
      await expect(b.background()).rejects.toMatchObject(offline)
      expect(b.dials(), `${wait} s`).toBe(expected.length)
      b.advance(1)
    }
    expect(expected).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('without a retry-after is asked again after 1, 2, 4 … seconds, at most every 30', async () => {
    const b = await refusingBackend({ error: 'NOT_YOUR_MACHINE' })
    const refused = { message: 'NOT_YOUR_MACHINE' }
    const expected: number[] = []
    for (const wait of [1, 2, 4, 8, 16, 30, 30]) {
      await expect(b.window()).rejects.toMatchObject(refused)
      expected.push(b.dials())
      // A select just before the wait is up is answered from the refusal.
      b.advance(wait * 1_000 - 1)
      await expect(b.window()).rejects.toMatchObject(refused)
      expect(b.dials(), `${wait} s`).toBe(expected.length)
      b.advance(1)
    }
    expect(expected).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  // Roadmap Phase 1.1: one person's daemon selected a machine deleted on 2026-09-03 every few seconds for weeks. The backend
  // now says when the person's own machine was deleted; that pin is dropped and remembered, so nothing dials it again.
  it('drops the pin of a machine the backend says was deleted, and never dials it again', async () => {
    const b = await refusingBackend({ error: 'NOT_YOUR_MACHINE', reason: 'deleted' })
    await expect(b.window()).rejects.toMatchObject({ message: 'NOT_YOUR_MACHINE' })
    expect(b.peers.get(machineId)).toBeNull()
    expect(b.peers.gone().has(machineId)).toBe(true)
    b.advance(10 * 60_000)
    await expect(b.window()).rejects.toMatchObject({ message: 'NO_PEER_LINK' })
    await expect(b.redial()).rejects.toMatchObject({ message: 'NO_PEER_LINK' })
    await expect(b.background()).rejects.toMatchObject({ message: 'NO_PEER_LINK' })
    expect(b.dials()).toBe(1)
  })

  // A share check that failed for a moment, an unshared machine and an older backend all say only NOT_YOUR_MACHINE.
  it('keeps the pin of a machine refused without the deleted reason', async () => {
    const b = await refusingBackend({ error: 'NOT_YOUR_MACHINE' })
    await expect(b.window()).rejects.toMatchObject({ message: 'NOT_YOUR_MACHINE' })
    expect(b.peers.get(machineId)).not.toBeNull()
    expect(b.peers.gone().has(machineId)).toBe(false)
  })
})

// What a relay's refusal says reaches the window's close reason (localWsServer.ts) and the Desktop, which reads it by code:
// only a code this daemon lists passes, never the backend's words (#5366).
describe('a refusal in outside words', () => {
  it('a select refused in words is refused by a known code or its token (#5366)', async () => {
    for (const refusal of [{ error: OUTSIDE, reason: OUTSIDE }, { error: 'machine_offline' }]) {
      const b = await refusingBackend(refusal)
      const error = await b.window().catch((e: unknown) => e)
      expect(error).toBeInstanceOf(RelayConnectError)
      expect(error).toMatchObject({ message: 'machine_select_error', reason: undefined, closeCode: undefined })
      expect(seen(error)).not.toContain(MARKER)
    }
    const offline = await (await refusingBackend({ error: 'MACHINE_OFFLINE', retryAfterMs: 30_000 })).window().catch((e: unknown) => e)
    expect(offline).toMatchObject({ message: 'MACHINE_OFFLINE', closeCode: 1013, retryAfterMs: 30_000 })
    // Last: a deleted machine's pin goes, for every pool here, until the cleanup restores it.
    const deleted = await (await refusingBackend({ error: 'NOT_YOUR_MACHINE', reason: 'deleted' })).window().catch((e: unknown) => e)
    expect(deleted).toMatchObject({ message: 'NOT_YOUR_MACHINE', reason: 'deleted' })
  })

  // An unlisted code (MACHINE_START_FAILED, MACHINE_START_TIMEOUT) reaches the window as the token: the log keeps it.
  it('a select refusal is logged by its code, never its words (#5366)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    cleanups.push(async () => { log.mockRestore() })
    for (const error of ['MACHINE_START_FAILED', 'MACHINE_START_TIMEOUT', OUTSIDE]) {
      expect(await (await refusingBackend({ error })).window().catch((e: unknown) => e)).toMatchObject({ message: 'machine_select_error' })
    }
    const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[relay] select refused'))
    expect(lines).toEqual(['[relay] select refused: MACHINE_START_FAILED', '[relay] select refused: MACHINE_START_TIMEOUT', '[relay] select refused: text(2000)'])
    expect(JSON.stringify(log.mock.calls)).not.toContain(MARKER)
  })

  it('a close before the session is ready, or a token that fails, says no outside words (#5366)', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>(resolve => wss.once('listening', resolve))
    wss.on('connection', ws => ws.on('message', raw => {
      if ((JSON.parse(raw.toString()) as { type: string }).type === 'machine_select') ws.close(4403, OUTSIDE.slice(0, 120))
    }))
    const peers = new MachinePeerStore(); peers.pin(machineId, b64e(newIdentity().pub), 'test remote')
    const base = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`
    const closing = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never, base, newIdentity(), peers, { p2p: false })
    const signedOut = new RemoteRelayPool({ accessToken: async () => { throw new AuthSessionError(OUTSIDE, 'UNAVAILABLE') } } as never,
      base, newIdentity(), peers, { p2p: false })
    cleanups.push(async () => {
      peers.unlink(machineId); closing.close(); signedOut.close()
      await new Promise<void>(resolve => wss.close(() => resolve()))
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanups.push(async () => { log.mockRestore(); warn.mockRestore() })

    const closed = await closing.acquire(machineId, 'prod', select, sink, () => {}).catch((e: unknown) => e)
    expect(closed).toMatchObject({ message: 'relay closed before session ready', closeCode: 4403 })
    expect(seen(closed)).not.toContain(MARKER)

    const token = await signedOut.acquire(machineId, 'prod', select, sink, () => {}).catch((e: unknown) => e)
    expect(token).toBeInstanceOf(RelayConnectError)
    expect(token).toMatchObject({ message: 'SIGN_IN_UNAVAILABLE' })
    expect(seen(token)).not.toContain(MARKER)
    expect(log).toHaveBeenCalledWith('[relay] token failed: AuthSessionError UNAVAILABLE')
    expect(JSON.stringify([log.mock.calls, warn.mock.calls])).not.toContain(MARKER)
  })
})

// Roadmap Phase 1.3: the backend refuses a bad token with HTTP 401 before the upgrade, to the
// sockets that say they read it. The relay says so, and reads that 401 as it reads a 4401: one refresh, then the backoff.
describe('a bad token refused before the upgrade', () => {
  it('is refreshed once and dialled again', async () => {
    const urls: string[] = []
    const good = 'fresh-token'
    const wss = new WebSocketServer({
      port: 0, host: '127.0.0.1',
      verifyClient: (info, done) => {
        urls.push(info.req.url ?? '')
        done(info.req.headers['sec-websocket-protocol'] === good, 401)
      },
    })
    await new Promise<void>(resolve => wss.once('listening', resolve))
    wss.on('connection', ws => {
      ws.send(JSON.stringify({ type: 'connected', payload: { userId: 'user-1' } }))
      ws.on('message', () => ws.send(JSON.stringify({ type: 'machine_select_error', payload: { machineId, error: 'MACHINE_OFFLINE' } })))
    })
    const forced: boolean[] = []
    let token = 'stale-token'
    const peers = new MachinePeerStore(); peers.pin(machineId, b64e(newIdentity().pub), 'test remote')
    const pool = new RemoteRelayPool(
      { accessToken: async (o?: { force?: boolean }) => { forced.push(o?.force === true); return o?.force ? token : 'stale-token' } } as never,
      `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, newIdentity(), peers, { p2p: false },
    )
    cleanups.push(async () => {
      peers.unlink(machineId); pool.close()
      await new Promise<void>(resolve => wss.close(() => resolve()))
    })

    token = good
    await expect(pool.acquire(machineId, 'prod', select, sink, () => {})).rejects.toMatchObject({ message: 'MACHINE_OFFLINE' })
    expect(forced).toEqual([false, true])
    expect(urls.every(url => new URL(url, 'http://x').searchParams.get('auth') === 'http')).toBe(true)
  })

  it('stops after the refreshed token is refused too', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', verifyClient: (_info, done) => done(false, 401) })
    await new Promise<void>(resolve => wss.once('listening', resolve))
    let asked = 0
    const peers = new MachinePeerStore(); peers.pin(machineId, b64e(newIdentity().pub), 'test remote')
    const pool = new RemoteRelayPool(
      { accessToken: async () => { asked++; return 'refused-token' } } as never,
      `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, newIdentity(), peers, { p2p: false },
    )
    cleanups.push(async () => {
      peers.unlink(machineId); pool.close()
      await new Promise<void>(resolve => wss.close(() => resolve()))
    })
    await expect(pool.acquire(machineId, 'prod', select, sink, () => {})).rejects.toMatchObject({ closeCode: 4401 })
    expect(asked).toBe(2)
    // Held by the backoff: the next select is answered from the refusal, without a dial or a refresh.
    await expect(pool.acquire(machineId, 'prod', select, sink, () => {})).rejects.toMatchObject({ closeCode: 4401 })
    expect(asked).toBe(2)
  })
})

// Review of #2101: the deletion mark could not be written (a full or read-only disk), and the error escaped the refusal's
// backoff as an unhandled rejection, which can take the relay down, with the pin gone and no mark kept. The machine is held
// as gone in memory instead, said in the log, and nothing dials it again in this process.
describe('a deleted machine whose mark cannot be written', () => {
  it('is held as gone in memory, without an unhandled rejection', async () => {
    const markFile = join(env.ADAPTER_DATA_DIR, 'e2e', 'machinePeers-gone.json')
    rmSync(markFile, { recursive: true, force: true })
    mkdirSync(markFile, { recursive: true }) // a folder where the file goes: every write of it fails
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanups.push(async () => { process.off('unhandledRejection', onUnhandled); warn.mockRestore(); rmSync(markFile, { recursive: true, force: true }) })

    const b = await refusingBackend({ error: 'NOT_YOUR_MACHINE', reason: 'deleted' })
    await expect(b.window()).rejects.toMatchObject({ message: 'NOT_YOUR_MACHINE' })
    await new Promise(resolve => setImmediate(resolve))
    expect(unhandled).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not keep'))
    expect(b.peers.gone().has(machineId)).toBe(true)
    b.advance(10 * 60_000)
    await expect(b.window()).rejects.toMatchObject({ message: 'NO_PEER_LINK' })
    await expect(b.background()).rejects.toMatchObject({ message: 'NO_PEER_LINK' })
    expect(b.dials()).toBe(1)
  })
})
