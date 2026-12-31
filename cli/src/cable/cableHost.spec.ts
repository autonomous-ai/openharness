import { AsyncLocalStorage } from 'node:async_hooks'
// How the wheel's rows are composed: the local row, and the fleet's rows around it.
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { CIRCLE_OTA_KEY, PRO_OTA_KEY } from './fwPush.js'
import { hour24, localOffsetMin } from './dialClock.js'
import { DaemonCableHost, HARNESS_OPEN_WAIT_MS, OUTSIDE_MAX, cableEventFor, cableQuestionFor, cableStepFor, type CableHostWiring, type RingScope } from './cableHost.js'
import { FleetError, type FleetMachine, type MachineFleet } from './machineFleet.js'
import type { FleetRouting } from '../services/fleet.js'
import { ServiceUnavailableError } from '../core/serviceHost.js'
import type { RegisteredSession } from '../lib/registry.js'
import { WebSocketServer, type WebSocket } from 'ws'
import { DeviceFleet } from '../device/deviceFleet.js'
import { DeviceLink } from '../device/deviceLink.js'
import { HostRegistry, type HostEntry } from './hosts/registry.js'
import { FRONT_SETTLE_MS } from './hosts/appFilter.js'
import { APP_IDS } from './hosts/hostDetect.js'
import { toastText, type ToastLine } from './toastLine.js'
import { observedAgentId } from './hosts/observed.js'
import type { HostAgent, HostSource, PaneSwitch, SendKind, SendResult } from './hosts/types.js'
import type { CableAgent, ClarifyOutcome, SendOutcome } from './cableSession.js'
import type { ChiefRow } from '../chief/types.js'
import { CHIEF, type ChiefDesk } from './chiefPro.js'
import type { NeedRow } from './needs.js'
import type { PinAnswer, ReplyPin } from './notices.js'

// The voice router as it runs, watched: what it weighs, and the ranking it asks of the backend, leave this computer.
const router = vi.hoisted(() => ({ routed: [] as unknown[], ranked: [] as unknown[] }))
vi.mock('../lib/voiceRouter.js', async (original) => {
  const actual = await original<typeof import('../lib/voiceRouter.js')>()
  return { ...actual, routeVoiceTask: (...args: Parameters<typeof actual.routeVoiceTask>) => {
    router.routed.push(args)
    return actual.routeVoiceTask(...args)
  } }
})
vi.mock('../lib/routeApi.js', () => ({ rankAgents: async (options: unknown) => {
  router.ranked.push(options)
  return [{ agentId: 'h2', score: 0.9, reason: 'matched' }]
} }))

const AGENTS: Array<{ agentId: string; registeredAt: number; active: boolean; terminalAvailable: boolean; engine: string; lastHookAt?: number }> = []

function wiring(over: Partial<CableHostWiring> = {}): CableHostWiring {
  return {
    // The core's advertised agents and their names: what the router this host keeps for itself reads.
    sessions: () => AGENTS.filter((a) => a.terminalAvailable) as unknown as RegisteredSession[],
    displayName: (s) => s.agentId,
    machineName: () => 'MacbookPro.local',
    machineId: () => 'mine',
    computerId: () => 'abc-123',
    sendTurn: vi.fn(),
    stopTurn: vi.fn(async () => true),
    answer: vi.fn(),
    recent: () => [],
    recentAsks: () => [],
    log: vi.fn(),
    ...over,
  }
}

function fleetOf(machines: FleetMachine[]): MachineFleet {
  return {
    list: async () => ({ machines, source: 'backend' as const }),
    recentAsks: async () => [],
    online: async () => {},
    select: async () => {},
    release: vi.fn(),
    listAgents: async () => [],
    sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), updateAgent: vi.fn(),
    listModels: async () => [],
    recentSummaries: async () => [],
    onEvent: () => () => {},
  }
}

const REMOTE: FleetMachine = { machineId: 'other', name: 'office-imac', state: 'ready', authMode: 'remote' }

// Every unit spec that greets a dial runs this host's firmware lookup. It fetched the production manifest on GCS and a
// 2.7 MB image, and the offer that came back late outlived its spec (devices.spec.ts, ENOTEMPTY on CI, 2026-12-05).
// vitest.setup.ts points the manifest at a loopback port that refuses at once.
it('looks for firmware on this computer alone in a unit run, never on the release server', async () => {
  const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in a unit spec'))
  onTestFinished(() => fetched.mockRestore())
  expect(await new DaemonCableHost(wiring()).firmwareFor('0.0.1', CIRCLE_OTA_KEY)).toBeNull()
  expect(fetched).toHaveBeenCalled()
  expect(fetched.mock.calls.map(([url]) => new URL(String(url)).host)).toEqual(['127.0.0.1:9'])
})

// Until a harness-max image is published the manifest has no entry for a Max, and a linked Max greets every 15 s:
// with no answer kept, each greeting read the manifest again (#5116).
describe('firmwareFor with no entry for the key', () => {
  const noMax = () => new Response(JSON.stringify({ 'harness-pro': { version: '0.1.25', url: 'https://x.test/p.bin', sha256: 'a'.repeat(64), size: 10 } }))
  const MISSING_KEEP_MS = 30 * 60_000

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('answers a keepalive from the miss it read, with no request', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => noMax())
    const host = new DaemonCableHost(wiring())
    expect(await host.firmwareFor('0.1.0', 'harness-max', true)).toBeNull()
    vi.setSystemTime(Date.now() + 15_000)
    expect(await host.firmwareFor('0.1.0', 'harness-max', true)).toBeNull()
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('keeps the miss for its whole keep and reads again once it is that old', async () => {
    // Both sides of the bound: two reads an hour per linked Max, and a first image reaches it within the keep.
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => noMax())
    const host = new DaemonCableHost(wiring())
    const readAt = Date.now()
    await host.firmwareFor('0.1.0', 'harness-max', true)
    vi.setSystemTime(readAt + MISSING_KEEP_MS - 1)
    await host.firmwareFor('0.1.0', 'harness-max', true)
    expect(fetched).toHaveBeenCalledTimes(1)
    vi.setSystemTime(readAt + MISSING_KEEP_MS)
    await host.firmwareFor('0.1.0', 'harness-max', true)
    expect(fetched).toHaveBeenCalledTimes(2)
  })

  it('reads again at a keepalive when the clock went back past the read', async () => {
    // A kept answer stamped ahead of the clock would hold until the clock caught up: a day back, a day kept.
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => noMax())
    const host = new DaemonCableHost(wiring())
    await host.firmwareFor('0.1.0', 'harness-max', true)
    vi.setSystemTime(Date.now() - 24 * 60 * 60_000)
    await host.firmwareFor('0.1.0', 'harness-max', true)
    expect(fetched).toHaveBeenCalledTimes(2)
  })

  it('keeps no unreachable read, so the next keepalive reads again', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response('nope', { status: 503 }))
      .mockImplementation(async () => noMax())
    const host = new DaemonCableHost(wiring())
    await host.firmwareFor('0.1.0', 'harness-max', true)
    await host.firmwareFor('0.1.0', 'harness-max', true)
    await host.firmwareFor('0.1.0', 'harness-max', true)
    expect(fetched).toHaveBeenCalledTimes(3)
  })

  it('reads at once for a new connection after a kept miss', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => noMax())
    const host = new DaemonCableHost(wiring())
    await host.firmwareFor('0.1.0', 'harness-max', true)
    await host.firmwareFor('0.1.0', 'harness-max')
    expect(fetched).toHaveBeenCalledTimes(2)
    // That read refreshed the kept miss: the keepalive after it asks nothing.
    await host.firmwareFor('0.1.0', 'harness-max', true)
    expect(fetched).toHaveBeenCalledTimes(2)
  })
})

// #5171: a kept release whose image could not be used (a 404, a hash that does not match) was downloaded again at
// every keepalive, about 2.7 MB every 15 s per linked device.
describe('firmwareFor after an image that cannot be used', () => {
  const HOLD_MS = 15 * 60_000
  const IMAGE = Buffer.alloc(64, 5)
  const SHA = createHash('sha256').update(IMAGE).digest('hex')
  const lines: string[] = []
  const fwLines = () => lines.filter((l) => l.startsWith('cable: firmware'))

  /** The manifest answers `entry()` for the dial's key; every other URL is an image, answered by `image` and counted. */
  function serve(entry: () => unknown, image: () => Response) {
    const images: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (!url.startsWith('https://img.test/')) return new Response(JSON.stringify({ [CIRCLE_OTA_KEY]: entry() }))
      images.push(url)
      return image()
    })
    return images
  }
  const host = () => new DaemonCableHost(wiring({ log: (line: string) => lines.push(line) }))

  beforeEach(() => {
    lines.length = 0
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const failing: Array<[string, string, () => Response]> = [
    ['a 404', '7.1.0', () => new Response('missing', { status: 404 })],
    ['a sha256 mismatch', '7.1.1', () => new Response(Buffer.alloc(64, 6))],
  ]
  for (const [name, version, image] of failing) {
    it(`downloads an image that fails with ${name} 4 times in an hour of keepalives, not at each`, async () => {
      // The number for the PR: one linked device, a greeting every 15 s for one hour.
      const images = serve(() => ({ version, url: 'https://img.test/a.bin', sha256: SHA, size: IMAGE.length }), image)
      const h = host()
      const start = Date.now()
      for (let s = 0; s < 3600; s += 15) {
        vi.setSystemTime(start + s * 1000)
        expect(await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)).toBeNull()
      }
      expect(images.length).toBe(4)
    })
  }

  it('tries a changed release at once, and the same one again once the hold is over', async () => {
    const first = { version: '7.2.0', url: 'https://img.test/b.bin', sha256: SHA, size: IMAGE.length }
    let entry = first
    const images = serve(() => entry, () => new Response('gone', { status: 404 }))
    const h = host()
    const t0 = Date.now()
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
    vi.setSystemTime(t0 + 15_000)
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
    // A fresh read of the unchanged manifest (a new connection) leaves the hold alone.
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)
    expect(images).toHaveLength(1)
    // The same image at a new URL: the read that sees it tries it at once.
    entry = { ...first, url: 'https://img.test/b2.bin' }
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)
    expect(images).toHaveLength(2)
    // A new image.
    entry = { ...first, sha256: 'e'.repeat(64) }
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)
    expect(images).toHaveLength(3)
    // Back to the first: its hold ended when the manifest moved off it.
    entry = first
    const failedAt = t0 + 30_000
    vi.setSystemTime(failedAt)
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)
    expect(images).toHaveLength(4)
    // Held now, at keepalives, until the hold is over.
    vi.setSystemTime(failedAt + HOLD_MS - 1)
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
    expect(images).toHaveLength(4)
    vi.setSystemTime(failedAt + HOLD_MS)
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
    expect(images).toHaveLength(5)
  })

  it('tries again at a keepalive when the clock went back past the failure', async () => {
    const images = serve(() => ({ version: '7.2.5', url: 'https://img.test/c.bin', sha256: SHA, size: IMAGE.length }),
      () => new Response('gone', { status: 404 }))
    const h = host()
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
    vi.setSystemTime(Date.now() - 24 * 60 * 60_000)
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
    expect(images).toHaveLength(2)
  })

  it('holds the same failing image under two keys apart, so neither ends the other\'s hold', async () => {
    // Two linked dials of different keys whose entries name one image: each greeting used to find the other key's
    // hold, drop it and download again, every 15 s for each.
    const entry = { version: '7.2.8', url: 'https://img.test/shared.bin', sha256: SHA, size: IMAGE.length }
    const images: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (!url.startsWith('https://img.test/')) return new Response(JSON.stringify({ [CIRCLE_OTA_KEY]: entry, [PRO_OTA_KEY]: entry }))
      images.push(url)
      return new Response('gone', { status: 404 })
    })
    const h = host()
    const start = Date.now()
    for (let s = 0; s < 3600; s += 15) {
      vi.setSystemTime(start + s * 1000)
      await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
      await h.firmwareFor('0.1.0', PRO_OTA_KEY, true)
    }
    expect(images).toHaveLength(8)
  })

  it('logs each failure once, naming the key, version and reason, with no URL', async () => {
    let image = () => new Response('missing', { status: 404 })
    const images = serve(() => ({ version: '7.3.0', url: 'https://img.test/d.bin?X-Goog-Signature=secret', sha256: SHA, size: IMAGE.length }),
      () => image())
    const h = host()
    const t0 = Date.now()
    for (let s = 0; s < 120; s += 15) {
      vi.setSystemTime(t0 + s * 1000)
      await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
    }
    expect(fwLines()).toEqual(['cable: firmware commander 7.3.0 image unusable (HTTP 404); next try in 15 min'])
    image = () => new Response(Buffer.alloc(64, 6))
    vi.setSystemTime(t0 + HOLD_MS)
    await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)
    expect(images).toHaveLength(2)
    expect(fwLines()).toEqual([
      'cable: firmware commander 7.3.0 image unusable (HTTP 404); next try in 15 min',
      'cable: firmware commander 7.3.0 image unusable (sha256 mismatch); next try in 15 min',
    ])
    expect(fwLines().join('\n')).not.toMatch(/img\.test|Signature|https?:|\?/)
  })

  it('offers an image that loads after a failed one, from the cache after that', async () => {
    let image = () => new Response('missing', { status: 404 })
    const images = serve(() => ({ version: '7.3.5', url: 'https://img.test/e.bin', sha256: SHA, size: IMAGE.length }), () => image())
    const h = host()
    const t0 = Date.now()
    expect(await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)).toBeNull()
    image = () => new Response(IMAGE)
    vi.setSystemTime(t0 + HOLD_MS)
    expect(await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)).toEqual({ version: '7.3.5', image: IMAGE, sha256: SHA })
    vi.setSystemTime(t0 + HOLD_MS + 15_000)
    expect(await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true)).toEqual({ version: '7.3.5', image: IMAGE, sha256: SHA })
    expect(images).toHaveLength(2)
    expect(fwLines()).toHaveLength(1)
  })
})

// #5171: with reads from several dials at once, an older manifest read that finished last overwrote a newer answer.
it('keeps the manifest read that started last when two finish in reverse order', async () => {
  const image = Buffer.alloc(48, 8)
  const sha256 = createHash('sha256').update(image).digest('hex')
  const older = { version: '7.4.1', url: 'https://img.test/older.bin', sha256, size: image.length }
  const newer = { version: '7.4.2', url: 'https://img.test/newer.bin', sha256, size: image.length }
  const answer: Array<(entry: unknown) => void> = []
  const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    if (String(input).startsWith('https://img.test/')) return Promise.resolve(new Response(image))
    return new Promise((resolve) => answer.push((entry) => resolve(new Response(JSON.stringify({ [CIRCLE_OTA_KEY]: entry })))))
  })
  onTestFinished(() => fetched.mockRestore())
  const h = new DaemonCableHost(wiring())
  const first = h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)
  const second = h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)
  await vi.waitFor(() => expect(answer).toHaveLength(2))
  answer[1](newer)
  expect((await second)?.version).toBe('7.4.2')
  answer[0](older)
  // Each greeting offers from its own read.
  expect((await first)?.version).toBe('7.4.1')
  // A keepalive answers from the read that started last.
  expect((await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true))?.version).toBe('7.4.2')
})

it('keeps the newer read when an older one fails after it', async () => {
  const image = Buffer.alloc(48, 9)
  const entry = { version: '7.4.3', url: 'https://img.test/kept.bin', sha256: createHash('sha256').update(image).digest('hex'), size: image.length }
  const answer: Array<(ok: boolean) => void> = []
  const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    if (String(input).startsWith('https://img.test/')) return Promise.resolve(new Response(image))
    if (answer.length >= 2) return Promise.resolve(new Response(JSON.stringify({ [CIRCLE_OTA_KEY]: entry })))
    return new Promise((resolve, reject) => answer.push((ok) => ok
      ? resolve(new Response(JSON.stringify({ [CIRCLE_OTA_KEY]: entry })))
      : reject(new Error('offline'))))
  })
  onTestFinished(() => fetched.mockRestore())
  const h = new DaemonCableHost(wiring())
  const first = h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)
  const second = h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)
  await vi.waitFor(() => expect(answer).toHaveLength(2))
  answer[1](true)
  expect((await second)?.version).toBe('7.4.3')
  answer[0](false)
  expect(await first).toBeNull()
  // The older read's failure drops nothing: a keepalive answers from the newer read, with no read of its own.
  expect((await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, true))?.version).toBe('7.4.3')
  expect(fetched.mock.calls.filter(([u]) => !String(u).startsWith('https://img.test/'))).toHaveLength(2)
})

// #5171: an entry whose `version` was no string made shouldOffer throw, and the session offered nothing, silently.
it('refuses a bad manifest entry with no throw, and logs it once per distinct entry', async () => {
  const lines: string[] = []
  const refused = () => lines.filter((l) => l.includes('entry refused'))
  let entry: unknown = { version: 5, url: 'https://img.test/f.bin', sha256: 'a'.repeat(64), size: 10 }
  const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ [CIRCLE_OTA_KEY]: entry })))
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
    fetched.mockRestore()
  })
  const h = new DaemonCableHost(wiring({ log: (line: string) => lines.push(line) }))
  const start = Date.now()
  // An hour of keepalives re-reads the manifest each time its answer is too old, and a new connection reads at once.
  for (let s = 0; s < 3600; s += 15) {
    vi.setSystemTime(start + s * 1000)
    expect(await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY, s % 600 !== 0)).toBeNull()
  }
  expect(fetched.mock.calls.length).toBeGreaterThan(2)
  expect(refused()).toEqual(['cable: firmware commander entry refused (version: number)'])
  // Another entry, though refused for the same reason, is logged once more; and so is the next.
  entry = { version: 6, url: 'https://img.test/f.bin', sha256: 'a'.repeat(64), size: 10 }
  expect(await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)).toBeNull()
  expect(await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)).toBeNull()
  entry = ['0.1.1']
  expect(await h.firmwareFor('0.1.0', CIRCLE_OTA_KEY)).toBeNull()
  expect(refused()).toEqual([
    'cable: firmware commander entry refused (version: number)',
    'cable: firmware commander entry refused (version: number)',
    'cable: firmware commander entry refused (entry: array)',
  ])
})

it('reads the current window selection for each recording instead of caching it with the roster', () => {
  let focused: { machineId: string; agentId: string } | undefined
  const host = new DaemonCableHost(wiring({ appFocus: () => focused }))
  expect(host.appFocus()).toBeUndefined()
  focused = { machineId: 'other', agentId: 'a2' }
  expect(host.appFocus()).toEqual(focused)
  focused = { machineId: 'mine', agentId: 'a1' }
  expect(host.appFocus()).toEqual(focused)
  expect(new DaemonCableHost(wiring()).appFocus()).toBeUndefined()
})

it('transcribes with the wiring\'s transcriber when given, and posts nothing', async () => {
  // Refused, so no run of this spec ever reaches the backend.
  const posted = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no backend in this spec'))
  onTestFinished(() => { posted.mockRestore() })
  const heard: unknown[][] = []
  const host = new DaemonCableHost(wiring({ transcribe: async (...args) => { heard.push(args); return 'Eval words' } }))
  const pcm = Buffer.alloc(2)
  expect(await host.transcribe(pcm, 16000, 'en')).toEqual({ transcript: 'Eval words', fallback: false })
  expect(heard).toEqual([[pcm, 16000, 'en', undefined]])
  expect(posted).not.toHaveBeenCalled()
})

describe('notification read receipts', () => {
  it('routes the exact occurrence to its machine without focusing or answering', () => {
    const w = wiring({ notificationRead: vi.fn(), opened: vi.fn(), focused: vi.fn() })
    const host = new DaemonCableHost(w)
    const item = { agentId: 'a', machineId: 'other', text: 'Same words.', question: true, readToken: 'turn-2' }
    host.setUnread([item])
    for (const [agent, token] of [['a', 'turn-1'], ['b', 'turn-2'], ['a', 'x'.repeat(64)], ['a', '']]) host.readNotification(agent, token)
    expect(w.notificationRead).not.toHaveBeenCalled()
    host.readNotification('a', 'turn-2'); host.readNotification('a', 'turn-2')
    expect(w.notificationRead).toHaveBeenCalledTimes(2)
    expect(w.notificationRead).toHaveBeenLastCalledWith('other', 'a', 'turn-2')
    expect(w.opened).not.toHaveBeenCalled(); expect(w.focused).not.toHaveBeenCalled(); expect(w.answer).not.toHaveBeenCalled()
    expect(host.listUnread()).toEqual([item]) // only the window confirms the clear
    host.setUnread([]); host.readNotification('a', 'turn-2')
    expect(w.notificationRead).toHaveBeenCalledTimes(2)
  })

  // The dial's drawer is replaced whole by what is unread: the questions only the devices ask (a notice, a wait) are rows
  // of it too, and a drawer carries one row an agent.
  it('the rows the devices ask lead what the window has unread, one row an agent', () => {
    const notice = { agentId: 'o1', machineId: 'mine', question: true, text: 'Connect the VPN' }
    const host = new DaemonCableHost(wiring({ noticeRows: () => [notice] }))
    expect(host.listUnread()).toEqual([notice])
    const done = { agentId: 'a2', machineId: 'other', question: false, text: 'Built.' }
    host.setUnread([{ agentId: 'o1', machineId: 'mine', question: false, text: 'Done.', readToken: 'turn-1' }, done])
    expect(host.listUnread()).toEqual([notice, done])
  })

  // Needs you (docs/plans/2026-11-16-dial-agent-notify-design.md): the window's finished turns stay out of the drawer
  // unless the devices keep one; its questions and the devices' own rows always stay.
  it('a window\'s finished turn is a row only when the devices keep it', () => {
    const notice = { agentId: 'o1', machineId: 'mine', question: true, text: 'Connect the VPN' }
    const done = { agentId: 'a2', machineId: 'other', question: false, text: 'Built.' }
    const broke = { agentId: 'a3', machineId: 'other', question: false, text: 'The build broke.' }
    const asks = { agentId: 'a4', machineId: 'other', question: true, text: 'Ship it?' }
    const host = new DaemonCableHost(wiring({ noticeRows: () => [notice], newsKept: (agentId) => agentId === 'a3' }))
    host.setUnread([done, broke, asks])
    expect(host.listUnread()).toEqual([notice, broke, asks])
    const all = new DaemonCableHost(wiring())
    all.setUnread([done, broke, asks])
    expect(all.listUnread()).toEqual([done, broke, asks])
  })

  // The window's row of a pane question carries that question's own words (desktop app_unread), and it is the row the
  // dial's drawer shows for it. The devices' own rows were masked before their cut, and stay in their words.
  it('a window\'s row holding a key is masked as the question is, and the devices\' own rows are kept as they are', () => {
    // Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
    const fake = (...parts: string[]) => parts.join('')
    const KEY = fake('sk-', 'F4keKey0'.repeat(4))
    // As random as a token of its length gets: in a pane question it is masked.
    const notice = { agentId: 'o1', machineId: 'mine', question: true, text: 'Zq8vR2xK9mP4tL7wB3nY6cF1hJ5gD0sA' }
    const asks = { agentId: 'h1', machineId: 'other', question: true, text: `Use ${KEY}?`, readToken: 'turn-1' }
    const host = new DaemonCableHost(wiring({ noticeRows: () => [notice] }))
    host.setUnread([asks])
    expect(host.listUnread()).toEqual([notice, { ...asks, text: 'Use [secret]?' }])
    expect(host.listUnread({ needs: true })).toEqual([{ ...asks, text: 'Use [secret]?' }])
  })

  // Cards and waits are Needs you rows on a dial that says `needs` (Diego, 2026-11-30), and its drawer holds none of them.
  // The other dials' drawers do not move.
  describe('a dial that says needs', () => {
    const asked = (agentId: string) => ({ agentId, machineId: 'mine', question: true, text: 'Connect the VPN' })
    const turn = (agentId: string) => ({ agentId, machineId: 'mine', question: false, text: 'Built.', readToken: `turn-${agentId}` })

    it('keeps the news that a card or a wait displaces on the other dials', () => {
      const host = new DaemonCableHost(wiring({ noticeRows: () => [asked('o1'), asked('o2')] }))
      const news = [turn('o1'), turn('a2'), turn('o2')]
      host.setUnread(news)
      expect(host.listUnread({ needs: true })).toEqual(news)
      const others = [asked('o1'), asked('o2'), turn('a2')]
      expect(host.listUnread()).toEqual(others)
      expect(host.listUnread({ needs: false })).toEqual(others)
    })

    it('eight news and one card: its drawer is the eight, the other dials\' the card and seven', () => {
      const host = new DaemonCableHost(wiring({ noticeRows: () => [asked('o1')] }))
      const news = Array.from({ length: 8 }, (_, i) => turn(`a${i}`))
      host.setUnread(news)
      expect(host.listUnread({ needs: true }).slice(0, 8)).toEqual(news)
      expect(host.listUnread().slice(0, 8)).toEqual([asked('o1'), ...news.slice(0, 7)])
    })

    it('a pane question\'s row stays on both, a finished turn\'s only as the devices keep it', () => {
      const pane = { ...asked('h1'), text: 'Ship it?' }
      const host = new DaemonCableHost(wiring({ noticeRows: () => [asked('o1')], newsKept: (agentId) => agentId === 'a3' }))
      host.setUnread([pane, turn('a2'), turn('a3')])
      expect(host.listUnread({ needs: true })).toEqual([pane, turn('a3')])
      expect(host.listUnread()).toEqual([asked('o1'), pane, turn('a3')])
    })

    it('its rows are the devices\' at each read, and none where the devices give none', () => {
      const row: NeedRow = { id: '1a2b3c4d', agentId: 'o1', engine: 'claude', text: 'Connect the VPN', at: 5, kind: 'card', act: 'v',
        where: 'Orca', takes: true }
      let rows: NeedRow[] = []
      const host = new DaemonCableHost(wiring({ needRows: () => rows }))
      expect(host.needRows()).toEqual([])
      rows = [row]
      expect(host.needRows()).toEqual([row])
      expect(new DaemonCableHost(wiring()).needRows()).toEqual([])
    })
  })
})

/** The window, open on one tab that holds these panes in this order. */
function onTab(host: DaemonCableHost, agentIds: string[], id = 't1'): void {
  host.setSwarms({ active: id, swarms: [{ id, name: 'Tab', agentIds, panes: agentIds.length }], tiles: [] })
  host.setDesk(agentIds)
}

// The recognizer was told none of the person's own words, and what it made of an answer went to an agent as one (2026-12-29).
describe('DaemonCableHost.voiceTerms', () => {
  const names: Record<string, string> = { h1: 'feat/shop-checkout: fix the total', h2: 'Desk plants', h3: 'src/api/login.ts', h4: 'Garden image', h5: 'export KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123' }
  const hostWith = (chief?: Partial<ChiefDesk>) => {
    const listed = Object.keys(names).map((agentId) => ({ agentId, engine: 'claude', active: true, terminalAvailable: true, registeredAt: 1 }))
    const host = new DaemonCableHost(wiring({ sessions: () => listed as unknown as RegisteredSession[], displayName: ({ agentId }) => names[agentId]!, ...(chief && { chief: chief as ChiefDesk }) }))
    host.setSwarms({ active: 't1', swarms: [{ id: 't1', name: 'Shop', agentIds: ['h1', 'h3', 'h5'], panes: 3 }, { id: 't2', name: 'Plants', agentIds: ['h2', 'gone'], panes: 2 }], tiles: [] })
    return host
  }

  it('to Chief: what is said for many, the question they talk about with its options, whom they wrote to last, what else waits, the tab in front, the computers, and the other options last', () => {
    const waits: ChiefRow[] = [{ id: 'd2', topic: 'The label', agent: 'Porch', options: ['Keep the label', 'Drop it'] }, { id: 'd1', topic: 'Phone prices', agent: 'desk plants', options: ['Take them', 'The small one'] }, { id: 'd3', topic: 'A key', agent: 'Porch' }]
    expect(hostWith({ waits, order: ['h4', 'h2'] }).voiceTerms(CHIEF)).toEqual(
      ['Shop', 'Plants', 'The label', 'Porch', 'Keep the label', 'Garden image', 'Desk plants', 'shop checkout fix', 'login', 'Phone prices', 'A key', 'MacbookPro', 'The small one'])
    expect(hostWith({ waits: [], order: [] }).voiceTerms(CHIEF)).toEqual(['Shop', 'Plants', 'shop checkout fix', 'login', 'MacbookPro'])
  })

  // Somebody's first hour: thirty agents, and twenty of them have asked something.
  it('to Chief with twenty that wait, those they talk with are among them all the same', () => {
    const waits: ChiefRow[] = Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, topic: `Topic ${'abcdefghijklmnopqrst'[i]}a`, agent: `Agent ${'abcdefghijklmnopqrst'[i]}b`, options: ['Yes', `Way ${'abcdefghijklmnopqrst'[i]}c`] }))
    const terms = hostWith({ waits, order: ['h4', 'h2'] }).voiceTerms(CHIEF)
    expect(terms.slice(0, 9)).toEqual(['Shop', 'Plants', 'Topic aa', 'Agent ab', 'Way ac', 'Garden image', 'Desk plants', 'shop checkout fix', 'login'])
    expect(terms.slice(21, 26)).toEqual(['Topic ha', 'Agent hb', 'MacbookPro', 'Topic ia', 'Agent ib'])
    expect(terms).toHaveLength(50)
  })

  // They were asked about one agent, turned to another by its project's name, and seven times nobody understood whom they meant (2026-12-30).
  it('to Chief with a question before them, the name of a project that ten agents have in theirs stands before it, and whom they wrote to today right behind', () => {
    const parts = ['Night Shift // PM', 'Night Shift // Builder 1', 'Night Shift // Builder 2', 'Day // PM', 'Day // Reviewer'], ids = Array.from({ length: 125 }, (_, i) => `a${i}`)
    const nameOf = (i: number): string => i < 5 ? `gateUS // ${parts[i]}` : i < 25 ? `Harbor ${'abcdefghijklmnopqrst'[i - 5]}q map` : `Agent ${'bcdfghjklm'[i % 10]}${'aeiou'[Math.floor(i / 10) % 5]}${'nprst'[Math.floor(i / 50)]}`
    const listed = ids.map((agentId, i) => ({ agentId, engine: 'claude', active: true, terminalAvailable: true, registeredAt: 1, cwd: `/Users/kim/work/${i < 5 ? 'gateUS' : agentId}` }))
    const waits: ChiefRow[] = Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, topic: `Topic ${'abcdefghijklmnopqrst'[i]}a`, agent: `Harbor ${'abcdefghijklmnopqrst'[i]}q map`, options: ['Yes', `Way ${'abcdefghijklmnopqrst'[i]}c`] }))
    const host = new DaemonCableHost(wiring({ sessions: () => listed as unknown as RegisteredSession[], displayName: ({ agentId }) => nameOf(Number(agentId.slice(1))), chief: { waits, order: ['a0', 'a3', 'a30', 'a1'] } as unknown as ChiefDesk }))
    host.setSwarms({ active: 't2', swarms: [{ id: 't1', name: 'gateUS', agentIds: ids.slice(0, 5), panes: 5 }, { id: 't2', name: 'Harbor maps', agentIds: ids.slice(5, 25), panes: 20 }], tiles: [] })
    const terms = host.voiceTerms(CHIEF)
    expect(terms.slice(0, 6)).toEqual(['Harbor maps', 'gateUS', 'Night Shift', 'PM', 'Day', 'Builder'])
    const at = terms.indexOf('Topic aa')
    expect(terms.slice(at, at + 7)).toEqual(['Topic aa', 'Harbor aq map', 'Way ac', 'gateUS Night Shift PM', 'gateUS Day PM', 'Agent bon', 'Shift Builder 1'])
    expect([at < 20, terms.length]).toEqual([true, 50])
  })

  it('to an agent its own name and its tab\'s, and to whomever the words turn out to be for, the tab in front', () => {
    const host = hostWith()
    expect(host.voiceTerms('h2')).toEqual(['Plants', 'Shop', 'Desk plants'])
    expect(host.voiceTerms('h3')).toEqual(['Shop', 'Plants', 'login', 'shop checkout fix'])
    expect(host.voiceTerms('h4')).toEqual(['Shop', 'Plants', 'Garden image'])
    expect(host.voiceTerms()).toEqual(['Shop', 'Plants', 'shop checkout fix', 'login'])
    host.setSwarms(null)
    expect(host.voiceTerms()).toEqual([])
    expect(host.voiceTerms('h2')).toEqual(['Desk plants'])
  })
})

describe('DaemonCableHost.listMachines', () => {
  it('names the local row after the machine, and marks it local', async () => {
    // The row carries the machine's name; what identifies it as the cabled one is the `local` flag, which
    // the dial turns into the second line. Two facts, one field each.
    const host = new DaemonCableHost(wiring(), fleetOf([REMOTE]))
    const { machines } = await host.listMachines()
    expect(machines[0]).toMatchObject({ id: 'mine', name: 'MacbookPro.local', local: true, state: 'ready' })
  })

  it('puts the local row first and keeps the fleet’s rows after it', async () => {
    const host = new DaemonCableHost(wiring(), fleetOf([REMOTE]))
    const { machines } = await host.listMachines()
    expect(machines.map((m) => m.id)).toEqual(['mine', 'other'])
    expect(machines[1]).toMatchObject({ name: 'office-imac', local: false })
  })

  it('never lists this computer twice, and a rename on the account does not touch its label', async () => {
    // `GET /api/machines` contains this computer too. Letting that row through would put the same machine
    // on the wheel under two names, and the ✓ could only ever mark one of them.
    const dupe: FleetMachine = { machineId: 'mine', name: 'renamed-in-the-web-ui', state: 'offline', authMode: 'remote' }
    const host = new DaemonCableHost(wiring(), fleetOf([dupe, REMOTE]))
    const { machines } = await host.listMachines()
    expect(machines.map((m) => m.id)).toEqual(['mine', 'other'])
    expect(machines[0]).toMatchObject({ name: 'MacbookPro.local', state: 'ready' })
  })

  it('shows one row and says why when there is no fleet at all', async () => {
    const host = new DaemonCableHost(wiring())
    const { machines, source } = await host.listMachines()
    expect(source).toBe('signed-out')
    expect(machines).toHaveLength(1)
    expect(machines[0].local).toBe(true)
  })

  it('falls back to a placeholder id rather than an empty one', async () => {
    // A belt, not a mode: `harness start` refuses to run signed out and resolves the machineId before the
    // daemon spawns, so this should never happen. It is guarded because the alternative is silent — an
    // empty id renders a row that is tappable and can never be selected.
    const host = new DaemonCableHost(wiring({ machineId: () => '' }))
    const { machines } = await host.listMachines()
    expect(machines[0].id).toBe('cable:abc-123')
    expect(host.isLocalSelected()).toBe(true)
  })
})

describe('DaemonCableHost.listAgentsFlat', () => {
  const set = (rows: Array<{ agentId: string; registeredAt: number; active?: boolean; terminalAvailable?: boolean }>): void => {
    AGENTS.length = 0
    for (const r of rows) AGENTS.push({ engine: 'claude', active: true, terminalAvailable: true, ...r })
  }

  it('lists only terminal-available agents — including a dormant engine with a live pane', async () => {
    // Two surfaces reading one registry must not disagree about what is on it. A dead agent holding a tile
    // on the dial and nowhere else is a tile that cannot be driven and cannot be explained.
    set([
      { agentId: 'a', registeredAt: 1 },
      { agentId: 'b', registeredAt: 2, active: false },
      { agentId: 'stale', registeredAt: 3, terminalAvailable: false },
    ])
    const host = new DaemonCableHost(wiring())
    expect((await host.listAgentsFlat()).map((a) => a.id)).toEqual(['a', 'b'])
  })

  it('orders oldest first', async () => {
    set([{ agentId: 'new', registeredAt: 30 }, { agentId: 'old', registeredAt: 10 }, { agentId: 'mid', registeredAt: 20 }])
    const host = new DaemonCableHost(wiring())
    expect((await host.listAgentsFlat()).map((a) => a.id)).toEqual(['old', 'mid', 'new'])
  })

  it('breaks a tie by id, so the order never falls through to insertion order', async () => {
    // Without the tie-break the winner is whichever the Map happens to hold first — which differs between
    // daemon runs, so the web, the app and the dial would each show a different order for one registry.
    set([{ agentId: 'zz', registeredAt: 5 }, { agentId: 'aa', registeredAt: 5 }])
    const host = new DaemonCableHost(wiring())
    expect((await host.listAgentsFlat()).map((a) => a.id)).toEqual(['aa', 'zz'])

    set([{ agentId: 'aa', registeredAt: 5 }, { agentId: 'zz', registeredAt: 5 }])
    expect((await new DaemonCableHost(wiring()).listAgentsFlat()).map((a) => a.id)).toEqual(['aa', 'zz'])
  })
})

describe('the cloud lane follows the CABLE, not the selection', () => {
  const remoteFleet = () => {
    const f = fleetOf([REMOTE])
    f.online = vi.fn(async () => {})
    f.select = vi.fn(async () => {})
    f.release = vi.fn()
    return f
  }

  it('drops the lane the moment the dial goes away', async () => {
    // Held on the dial's behalf and used by nothing else here. Keeping it open leaves the account showing
    // a device attached to a machine while the dial sits unplugged in a drawer, with that machine's cards
    // relayed to a screen that is not there.
    const fleet = remoteFleet()
    const host = new DaemonCableHost(wiring(), fleet)
    await host.selectMachine('other')

    host.onDialGone()
    expect(fleet.release).toHaveBeenCalledWith(true)   // true = now, not after the linger
  })

  it('drops it even when the dial was on the local machine — cancelling a linger', () => {
    const fleet = remoteFleet()
    const host = new DaemonCableHost(wiring(), fleet)
    host.onDialGone()
    expect(fleet.release).toHaveBeenCalledWith(true)
  })

  it('opens the socket the moment the dial appears, whatever is selected', async () => {
    // The whole point: plugged in means online. The wheel's dots are live from that moment, instead of
    // waiting for the user to pick a machine that is not this computer.
    const fleet = remoteFleet()
    const host = new DaemonCableHost(wiring(), fleet)
    host.onDialAttached()
    await new Promise((r) => setTimeout(r, 0))
    expect(fleet.online).toHaveBeenCalled()
  })

  it('announces the selected machine on attach — including the local one', async () => {
    // `DeviceBinding.activeMachineId` is what the web and the mobile app read to say where a dial is.
    // Skipping the local machine leaves it naming whatever was selected last, forever.
    const fleet = remoteFleet()
    const host = new DaemonCableHost(wiring(), fleet)
    host.onDialAttached()
    await new Promise((r) => setTimeout(r, 0))
    expect(fleet.select).toHaveBeenCalledWith('mine')
  })

  it('announces a remote selection after a replug', async () => {
    const fleet = remoteFleet()
    const host = new DaemonCableHost(wiring(), fleet)
    await host.selectMachine('other')
    ;(fleet.select as ReturnType<typeof vi.fn>).mockClear()

    host.onDialAttached()
    await new Promise((r) => setTimeout(r, 0))
    expect(fleet.select).toHaveBeenCalledWith('other')
  })

  it('announces nothing for the placeholder id — it is not a machineId', async () => {
    const fleet = remoteFleet()
    const host = new DaemonCableHost(wiring({ machineId: () => '' }), fleet)
    host.onDialAttached()
    await new Promise((r) => setTimeout(r, 0))
    expect(fleet.online).toHaveBeenCalled()
    expect(fleet.select).not.toHaveBeenCalled()
  })

  it('hands the greeting what the attach started, for its first push to wait on', () => {
    const started = Promise.resolve()
    const host = new DaemonCableHost(wiring({ watching: () => started }), remoteFleet())
    expect(host.onDialAttached()).toBe(started)
  })

  it('survives a lane that will not reopen, instead of rejecting into the greeting', async () => {
    const fleet = remoteFleet()
    const host = new DaemonCableHost(wiring(), fleet)
    await host.selectMachine('other')
    ;(fleet.select as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('unreachable'))

    expect(() => host.onDialAttached()).not.toThrow()
    await new Promise((r) => setTimeout(r, 0))   // let the rejection land on its catch
  })
})

describe('DaemonCableHost.listAgentsFlat across machines, and the tab the dial gets', () => {
  /** A fleet whose remote agent lists are scripted per machine. */
  function crossFleet(byMachine: Record<string, Array<{ id: string; name: string }>>, machines = [REMOTE]): MachineFleet {
    const fleet = fleetOf(machines)
    fleet.listAgents = vi.fn(async (machineId: string) => (byMachine[machineId] ?? []) as never)
    fleet.sendTurn = vi.fn()
    fleet.stopTurn = vi.fn()
    fleet.recentSummaries = vi.fn(async () => [])
    return fleet
  }

  /** Two ticks: the first kicks the background refresh off, the second reads what it wrote. */
  async function settled(host: DaemonCableHost): Promise<Awaited<ReturnType<DaemonCableHost['listAgentsFlat']>>> {
    await host.listAgentsFlat()
    await new Promise((r) => setTimeout(r, 0))
    return host.listAgentsFlat()
  }

  it('puts this computer first and every other machine after it, in wheel order', async () => {
    // The order IS the contract: the dial swipes through it and the desktop app's rail reads top to
    // bottom in the same order, so the two surfaces can be compared by eye.
    AGENTS.length = 0
    AGENTS.push({ agentId: 'local-1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const second: FleetMachine = { machineId: 'third', name: 'studio', state: 'ready', authMode: 'remote' }
    const host = new DaemonCableHost(
      wiring(),
      crossFleet({ other: [{ id: 'r1', name: 'api' }], third: [{ id: 'r2', name: 'ui' }] }, [REMOTE, second]),
    )
    const agents = await settled(host)
    expect(agents.map((a) => a.id)).toEqual(['local-1', 'r1', 'r2'])
    expect(agents.map((a) => a.machine)).toEqual(['MacbookPro.local', 'office-imac', 'studio'])
    expect(agents.map((a) => a.machineId)).toEqual(['mine', 'other', 'third'])
  })

  it('lists a terminal beside the agents, and says it is one', async () => {
    // It used to be left out, on the reading that the dial drives agents and a shell has no turn to
    // drive. But the window draws a shell as a tile like any other, so leaving it out gave the dial
    // a desk with a hole in it — a pane the carousel could not walk to and could not explain. It is
    // listed now, and `engine` is how the tile knows to wear a prompt instead of a product mark and
    // to offer no Voice; the same row is reported as `claude` the moment one is typed into it.
    AGENTS.length = 0
    AGENTS.push({ agentId: 'term-1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'terminal' })
    AGENTS.push({ agentId: 'local-1', registeredAt: 2, active: true, terminalAvailable: true, engine: 'claude' })
    const host = new DaemonCableHost(wiring(), crossFleet({}, []))
    const agents = await settled(host)
    expect(agents.map((a) => a.id)).toEqual(['term-1', 'local-1'])
    expect(agents.map((a) => a.engine)).toEqual(['terminal', 'claude'])
    // …and the overview's number is not the list's length. The carousel carries the shell because it
    // is a tile; "N agents · all idle" counts work in flight, which a shell has none of.
    expect(host.agentTotal()).toBe(1)
  })

  it('keeps a machine\'s agents when the backend cannot be asked', async () => {
    // The failure this exists for, measured on the real dial: `unknown` means the backend could not be
    // reached — MachineListCache.degrade() marks EVERY machine with it in one go — and reading it as
    // "the machine is gone" emptied a remote machine off the carousel mid-session, silently, while the
    // window went on showing those agents.
    AGENTS.length = 0
    const machines: FleetMachine[] = [{ ...REMOTE }]
    const host = new DaemonCableHost(wiring(), crossFleet({ other: [{ id: 'r1', name: 'api' }] }, machines))
    expect((await settled(host)).map((a) => a.id)).toEqual(['r1'])

    machines[0].state = 'unknown'
    // Well past REMOTE_GRACE_MS: this is not a grace period, it is a different question.
    vi.setSystemTime(Date.now() + 10 * 60_000)
    expect((await settled(host)).map((a) => a.id)).toEqual(['r1'])
    vi.useRealTimers()
  })

  it('drops them when the machine itself says it is offline, and says so', async () => {
    AGENTS.length = 0
    const log = vi.fn()
    const machines: FleetMachine[] = [{ ...REMOTE }]
    const host = new DaemonCableHost(wiring({ log }), crossFleet({ other: [{ id: 'r1', name: 'api' }] }, machines))
    expect((await settled(host)).map((a) => a.id)).toEqual(['r1'])

    machines[0].state = 'offline'
    expect((await settled(host)).map((a) => a.id)).toEqual([])
    // An agent leaving the carousel is the one event that cannot be diagnosed from its absence. The machine is said by
    // its id: its name is a person's, or the computer's.
    expect(log).toHaveBeenCalledWith('cable: other is offline — its 1 agents left the carousel')
  })

  it('holds a tile the window has open even when its machine goes offline', async () => {
    // The desk is the contract between the two screens. A hole in it makes a swipe skip a tile and an
    // agent chosen in the window have nowhere to land.
    AGENTS.length = 0
    const machines: FleetMachine[] = [{ ...REMOTE }]
    const host = new DaemonCableHost(wiring(), crossFleet({ other: [{ id: 'r1', name: 'api' }] }, machines))
    await settled(host)
    onTab(host, ['r1'])

    machines[0].state = 'offline'
    const agents = await settled(host)
    expect(agents.map((a) => a.id)).toEqual(['r1'])
    // Under the name and machine it was last seen with, not a placeholder — and still on the dial's tab.
    expect(agents[0]).toMatchObject({ name: 'api', machineId: 'other', machine: 'office-imac' })
    expect((await host.listAgents()).map((a) => a.id)).toEqual(['r1'])
    expect(host.knows('r1')).toBe(true)
  })

  it('answers the RAIL\'s order flat, and the dial\'s tab separately, from one snapshot', async () => {
    // Two questions, two right answers, and they must not be confused for each other. The dial holds the
    // window's open tab, in tile order; ⌘K weighs "the first fifteen agents" against a list the person is
    // reading top to bottom in their rail. Serving the tab to ⌘K makes the fifteen it picks impossible to
    // predict from the screen — the tile someone happened to open last silently reorders what a typed
    // task is even compared against.
    AGENTS.length = 0
    AGENTS.push({ agentId: 'local-1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    AGENTS.push({ agentId: 'local-2', registeredAt: 2, active: true, terminalAvailable: true, engine: 'claude' })
    const host = new DaemonCableHost(wiring(), crossFleet({ other: [{ id: 'r1', name: 'api' }] }))
    await settled(host)
    // Two tiles, in an order the rail does not have: the remote agent first.
    onTab(host, ['r1', 'local-1'])

    // The rail: this computer's agents in their own order, then the other machine's.
    expect((await host.listAgentsFlat()).map((a) => a.id)).toEqual(['local-1', 'local-2', 'r1'])
    // The dial: the tab's two tiles in tile order, and local-2 — open nowhere — not at all.
    expect((await host.listAgents()).map((a) => a.id)).toEqual(['r1', 'local-1'])
    expect(host.agentTotal()).toBe(3)
  })

  it('sends the dial nothing with no window, and says so in the tab id', async () => {
    // A shut app is not an empty tab. Both send zero rows; the dial draws "Run OpenHarness" for one and
    // "Nothing on this tab" for the other, and `activeSwarm` is the only thing that tells them apart.
    AGENTS.length = 0
    for (const agentId of ['a1', 'a2']) {
      AGENTS.push({ agentId, registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    }
    const host = new DaemonCableHost(wiring())
    await settled(host)

    expect(await host.listAgents()).toEqual([])
    expect(host.activeSwarm()).toBe('')
    // The count still travels: the overview prints it without holding a row per agent.
    expect(host.agentTotal()).toBe(2)

    onTab(host, [], 'fresh')
    expect(await host.listAgents()).toEqual([])
    expect(host.activeSwarm()).toBe('fresh')

    host.setSwarms(null)
    host.setDesk([])
    expect(host.activeSwarm()).toBe('')
  })

  it('takes workspace identity and pane membership from one desktop announcement', async () => {
    AGENTS.length = 0
    for (const agentId of ['old-pane', 'new-pane'])
      AGENTS.push({ agentId, registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const host = new DaemonCableHost(wiring())
    onTab(host, ['old-pane'], 'old-tab')
    host.setDesk(['new-pane']) // app_panes arrives before its matching app_swarms.
    expect((await host.listAgents()).map(a => a.id)).toEqual(['old-pane'])
    host.setSwarms({ active: 'new-tab', tiles: [], swarms: [{ id: 'new-tab', name: 'New', agentIds: ['new-pane'], panes: 1 }] })
    const snapshot = await host.listAgentSnapshot()
    expect(snapshot.tab).toBe('new-tab')
    expect(snapshot.agents.map(a => a.id)).toEqual(['new-pane'])
    expect(snapshot.total).toBe(2)
    onTab(host, [], 'empty-tab')
    expect(snapshot.tab).toBe('new-tab')
    expect(snapshot.agents.map(a => a.id)).toEqual(['new-pane'])
    expect(await host.listAgentSnapshot()).toMatchObject({ tab: 'empty-tab', agents: [] })
  })

  it('names the machine, and routes an open, for an agent heard from before it was listed', async () => {
    // A remote machine's question can arrive before its agent list has ever been read. The card still has
    // to say where it came from, and a tap on it has to open — "ignored open for unknown agent" was a
    // question screen nobody could act on.
    AGENTS.length = 0
    const opened = vi.fn()
    const host = new DaemonCableHost(wiring({ opened }), crossFleet({ other: [] }))
    await settled(host)

    expect(host.describe('r9')).toBeUndefined()
    host.noteAgent('other', 'r9')
    expect(host.describe('r9')).toEqual({ name: '', engine: '', machine: 'office-imac' })
    host.openAgent('r9')
    expect(opened).toHaveBeenCalledWith('other', 'r9', undefined)
    // A question screen's own open says so, and the window hears it.
    host.openAgent('r9', 'question')
    expect(opened).toHaveBeenLastCalledWith('other', 'r9', 'question')
  })

  it('a tap on another machine\'s agent with no window starts no Desktop', async () => {
    AGENTS.length = 0
    const opened = vi.fn()
    const launchDesktop = vi.fn(async () => true)
    const host = new DaemonCableHost(wiring({ opened, launchDesktop }), crossFleet({ other: [] }))
    await settled(host)
    host.noteAgent('other', 'r9')
    host.openAgent('r9')
    expect(opened).toHaveBeenCalledWith('other', 'r9', undefined)
    expect(launchDesktop).not.toHaveBeenCalled()
  })

  // The last tap wins, whatever machine it is on: Desktop's window must not open the first agent after the second tap.
  it('a tap on another machine\'s agent ends a tap still waiting for Desktop\'s window', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'a1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const opened = vi.fn()
    const launchDesktop = vi.fn(async () => true)
    const host = new DaemonCableHost(wiring({ opened, launchDesktop }), crossFleet({ other: [] }))
    await settled(host)
    host.noteAgent('other', 'r9')
    await host.openAgent('a1')
    expect(launchDesktop).toHaveBeenCalledTimes(1)
    host.openAgent('r9')
    onTab(host, [])
    expect(opened.mock.calls).toEqual([['other', 'r9', undefined]])
  })

  it('forks a local agent through the daemon and opens the fork in the window', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'a1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const opened = vi.fn()
    const forkAgent = vi.fn(async () => ({ ok: true as const, agentId: 'a1-fork' }))
    const host = new DaemonCableHost(wiring({ opened, forkAgent }))
    await settled(host)

    expect(await host.forkAgent('a1')).toEqual({ ok: true, agentId: 'a1-fork' })
    expect(forkAgent).toHaveBeenCalledWith('a1')
    // The new agent lands in the window on its machine — before any list has named it. Through
    // `forked` when the wiring has it (beside its source), else the plain `opened`.
    expect(opened).toHaveBeenCalledWith('mine', 'a1-fork')
    const forked = vi.fn()
    const host2 = new DaemonCableHost(wiring({ opened, forked, forkAgent }))
    await settled(host2)
    await host2.forkAgent('a1')
    expect(forked).toHaveBeenCalledWith('mine', 'a1-fork', 'a1')
    expect(host.describe('a1-fork')).toMatchObject({ machine: 'MacbookPro.local' })
  })

  it('forks a remote agent on its own machine, and reports the far end\'s refusal', async () => {
    AGENTS.length = 0
    const opened = vi.fn()
    const fleet = crossFleet({ other: [{ id: 'r1', name: 'api' }] })
    fleet.forkAgent = vi.fn(async (_m: string, id: string) => { if (id === 'r1') return 'r1-fork'; throw new Error('r1 is in the middle of a turn') })
    const host = new DaemonCableHost(wiring({ opened }), fleet)
    await settled(host)

    expect(await host.forkAgent('r1')).toEqual({ ok: true, agentId: 'r1-fork' })
    expect(fleet.forkAgent).toHaveBeenCalledWith('other', 'r1')
    expect(opened).toHaveBeenCalledWith('other', 'r1-fork')
    expect(await host.forkAgent('ghost')).toMatchObject({ ok: false, error: 'AGENT_NOT_FOUND' })
  })

  it('describes an agent it has listed, for a card about one the dial does not hold', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'a1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'codex' })
    const host = new DaemonCableHost(wiring(), crossFleet({ other: [{ id: 'r1', name: 'api' }] }))
    await settled(host)
    onTab(host, ['a1'])

    // r1 is off the tab — the dial has no row for it — and the frame has to carry who it is.
    expect(host.describe('r1')).toEqual({ name: 'api', engine: '', machine: 'office-imac' })
    expect(host.describe('a1')).toMatchObject({ name: 'a1', engine: 'codex', machine: 'MacbookPro.local' })
    expect(host.describe('ghost')).toBeUndefined()
  })

  it('describes an agent known only by name', async () => {
    AGENTS.length = 0
    const noticeFrom = vi.fn((id: string) => id === 'n1' ? { name: 'api', engine: 'codex', machine: 'Mac' } : undefined)
    const host = new DaemonCableHost(wiring({ noticeFrom }), crossFleet({ other: [{ id: 'r1', name: 'api' }] }))
    await settled(host)
    host.noteAgent('other', 'r9')
    // Another machine's, listed or only heard from, and one that ended, known by its notice.
    expect(['r1', 'r9', 'n1'].map((id) => host.describe(id))).toStrictEqual([
      { name: 'api', engine: '', machine: 'office-imac' },
      { name: '', engine: '', machine: 'office-imac' },
      { name: 'api', engine: 'codex', machine: 'Mac' },
    ])
  })

  it('does not resurrect an agent that has no tile', async () => {
    // The memory is only a warrant for what the window is showing. An agent that was deleted must stay
    // deleted.
    AGENTS.length = 0
    const machines: FleetMachine[] = [{ ...REMOTE }]
    const host = new DaemonCableHost(wiring(), crossFleet({ other: [{ id: 'r1', name: 'api' }] }, machines))
    await settled(host)

    machines[0].state = 'offline'
    expect((await settled(host)).map((a) => a.id)).toEqual([])
    expect(host.knows('r1')).toBe(false)
  })

  it('sends a turn to the agent’s OWN machine, not to the selected one', async () => {
    // The single worst outcome this feature can produce is a turn delivered to a different computer, so
    // the routing is asserted with the wheel deliberately pointed somewhere else.
    AGENTS.length = 0
    const fleet = crossFleet({ other: [{ id: 'r1', name: 'api' }] })
    const host = new DaemonCableHost(wiring(), fleet)
    await settled(host)
    expect(host.isLocalSelected()).toBe(true)   // the wheel never moved

    host.sendTurn('r1', 'ship it')
    expect(fleet.sendTurn).toHaveBeenCalledWith('other', 'r1', 'ship it')
  })

  it('reports a dial focus with the machine that owns the agent', async () => {
    AGENTS.length = 0
    const focused = vi.fn()
    const host = new DaemonCableHost(
      wiring({ focused }),
      crossFleet({ other: [{ id: 'r1', name: 'api' }] }),
    )
    await settled(host)

    host.focus('r1')

    expect(focused).toHaveBeenCalledWith('other', 'r1')
  })

  it('steps focus along the tab, wrapping at both ends, with the same forward the dial uses', async () => {
    AGENTS.length = 0
    for (const agentId of ['a1', 'a2', 'a3']) {
      AGENTS.push({ agentId, registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    }
    const focused = vi.fn()
    const host = new DaemonCableHost(wiring({ focused }))
    await settled(host)
    // Tiles in the window's order, not registration order; a3 has no tile and is never stepped onto.
    onTab(host, ['a2', 'a1'])

    expect(await host.stepFocus('next', 'a2')).toEqual({ machineId: 'mine', agentId: 'a1' })
    expect(await host.stepFocus('next', 'a1')).toEqual({ machineId: 'mine', agentId: 'a2' })
    expect(await host.stepFocus('previous', 'a2')).toEqual({ machineId: 'mine', agentId: 'a1' })
    // Off the tab, or nothing focused: the walk starts at the first (next) or last (previous) tile.
    expect(await host.stepFocus('next', 'a3')).toMatchObject({ agentId: 'a2' })
    expect(await host.stepFocus('previous', undefined)).toMatchObject({ agentId: 'a1' })
    expect(focused.mock.calls.map((c) => c[1])).toEqual(['a1', 'a2', 'a1', 'a2', 'a1'])
  })

  it('steps onto a remote tile with that machine’s id, and reports an empty desk', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'a1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const focused = vi.fn()
    const host = new DaemonCableHost(wiring({ focused }), crossFleet({ other: [{ id: 'r1', name: 'api' }] }))
    await settled(host)
    onTab(host, ['a1', 'r1'])
    expect(await host.stepFocus('next', 'a1')).toEqual({ machineId: 'other', agentId: 'r1' })
    expect(focused).toHaveBeenLastCalledWith('other', 'r1')

    AGENTS.length = 0
    const empty = new DaemonCableHost(wiring({ focused }))
    await settled(empty)
    expect(await empty.stepFocus('next', undefined)).toBe('no_agents')
  })

  it('reports a focus with no edge, on or off the desk', async () => {
    // `edge` is gone with the arcs. It answered "which tile does this replace" for an agent the window
    // had none for, which the carousel could reach by walking past the end of the desk; it walks only
    // the desk now, so every focus it can raise is about a tile that already exists.
    AGENTS.length = 0
    for (const agentId of ['a1', 'a2', 'a3']) {
      AGENTS.push({ agentId, registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    }
    const focused = vi.fn()
    const host = new DaemonCableHost(wiring({ focused }))
    await settled(host)

    onTab(host, ['a2'])
    await host.listAgents()

    host.focus('a2')
    expect(focused).toHaveBeenLastCalledWith(expect.any(String), 'a2')
    // Even for one the dial does not hold — a notification can still name it, and the window opening it
    // is what puts it on the tab.
    host.focus('a3')
    expect(focused).toHaveBeenLastCalledWith(expect.any(String), 'a3')
  })

  it('holds the tab in tile order and nothing else', async () => {
    AGENTS.length = 0
    for (const agentId of ['a1', 'a2', 'a3', 'a4']) {
      AGENTS.push({ agentId, registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    }
    const host = new DaemonCableHost(wiring())
    await settled(host)

    onTab(host, ['a3', 'a1'])
    const listed = await host.listAgents()

    // Tile order — that is what the dial walks — and the two agents with no tile are not sent at all.
    // They used to ride along as "off-ring" for the overview's count and the switcher; the count is a
    // number now and the switcher is gone.
    expect(listed.map((a) => a.id)).toEqual(['a3', 'a1'])
    expect(host.agentTotal()).toBe(4)

    // A tile naming an id this daemon has never listed is skipped, not invented.
    onTab(host, ['a3', 'ghost'])
    expect((await host.listAgents()).map((a) => a.id)).toEqual(['a3'])
  })

  it('does not guess a machine for an unknown dial focus', async () => {
    AGENTS.length = 0
    const focused = vi.fn()
    const host = new DaemonCableHost(wiring({ focused }), crossFleet({ other: [] }))
    await settled(host)

    host.focus('missing-agent')

    expect(focused).not.toHaveBeenCalled()
  })

  it('keeps a local agent local even while another machine is selected', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'local-1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const sendTurn = vi.fn()
    const fleet = crossFleet({ other: [] })
    const host = new DaemonCableHost(wiring({ sendTurn }), fleet)
    await settled(host)
    await host.selectMachine('other')

    host.sendTurn('local-1', 'hello')
    expect(sendTurn).toHaveBeenCalledWith('local-1', 'hello')
    expect(fleet.sendTurn).not.toHaveBeenCalled()
  })

  it('refuses a turn for an agent it has never listed rather than guessing a machine', async () => {
    // Falling back to the selected machine here is how a turn lands on the wrong computer, and to this computer how it is
    // dropped by a core that has no such agent while the dial is told it was sent (#5598): it is refused, by name.
    AGENTS.length = 0
    const sendTurn = vi.fn()
    const fleet = crossFleet({ other: [{ id: 'r1', name: 'api' }] })
    const host = new DaemonCableHost(wiring({ sendTurn }), fleet)
    await settled(host)
    await host.selectMachine('other')

    expect(host.sendTurn('ghost', 'where does this go?')).toMatchObject({ ok: false })
    expect(fleet.sendTurn).not.toHaveBeenCalled()
    expect(sendTurn).not.toHaveBeenCalled()
  })

  it('holds a machine’s last good list through a failure instead of blanking its tiles', async () => {
    AGENTS.length = 0
    const fleet = crossFleet({ other: [{ id: 'r1', name: 'api' }] })
    const host = new DaemonCableHost(wiring(), fleet)
    expect((await settled(host)).map((a) => a.id)).toEqual(['r1'])

    ;(fleet.listAgents as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('cloud blip'))
    // Date.now rather than fake timers: the refresh is paced by wall-clock comparisons, and faking the
    // whole timer wheel would also freeze the `setTimeout(0)` this test uses to let the refresh land.
    const real = Date.now
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => real() + 6_000)
    try {
      const agents = await settled(host)   // past the refresh cadence, well inside the grace period
      expect(agents.map((a) => a.id)).toEqual(['r1'])
    } finally {
      nowSpy.mockRestore()
    }
  })


  it('asks nothing of a machine that is not ready, and shows none of its agents', async () => {
    // An offline or unlinked machine costs a 15-second RPC timeout per round to learn nothing.
    AGENTS.length = 0
    const unlinked: FleetMachine = { machineId: 'other', name: 'office-imac', state: 'needs-link', authMode: 'remote' }
    const fleet = crossFleet({ other: [{ id: 'r1', name: 'api' }] }, [unlinked])
    const host = new DaemonCableHost(wiring(), fleet)
    expect(await settled(host)).toEqual([])
    expect(fleet.listAgents).not.toHaveBeenCalled()
  })
})

describe('DaemonCableHost.listSwarms', () => {
  // The bug this pair exists for: a tab holding only a shell drives no agent, so it named none, and
  // the dial's switcher — which had nothing else to go on — dropped it. You could see that tab while
  // standing on it and never reach it again once you left (openharness#160).
  it('reports a tab that holds only a terminal as having a tile, not as empty', () => {
    const host = new DaemonCableHost(wiring(), fleetOf([]))
    host.setSwarms({
      active: 'work',
      swarms: [
        { id: 'work', name: 'harness-1', agentIds: ['a1'], panes: 1 },
        { id: 'shell', name: 'harness-2', agentIds: [], panes: 1 },
        { id: 'fresh', name: 'New Harness', agentIds: [], panes: 0 },
      ],
      tiles: [],
    })
    expect(host.listSwarms()).toEqual({
      selected: 'work',
      swarms: [
        { id: 'work', name: 'harness-1', agents: 1, agentIds: ['a1'], panes: 1 },
        // No agents and still a place to go: this is the row that used to disappear.
        { id: 'shell', name: 'harness-2', agents: 0, agentIds: [], panes: 1 },
        // Nothing on it at all — still nothing the dial can offer, which was always the intent.
        { id: 'fresh', name: 'New Harness', agents: 0, agentIds: [], panes: 0 },
      ],
      tiles: [],
    })
  })

  it('says nothing at all while no window is connected', () => {
    const host = new DaemonCableHost(wiring(), fleetOf([]))
    host.setSwarms(null)
    expect(host.listSwarms()).toEqual({ selected: '', swarms: [], tiles: [] })
  })
})

describe('the dial with no window: this computer\'s agents', () => {
  const sessions = () => [
    { agentId: 'h1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude', sessionId: 's-h1' },
    { agentId: 'h2', registeredAt: 2, active: true, terminalAvailable: true, engine: 'codex', sessionId: 's-h2' },
  ] as unknown as RegisteredSession[]
  const observedAgent = (over: Partial<HostAgent>): HostAgent => ({
    id: 'o', engine: 'claude', name: 'scratch', host: 'ghostty', app: 'ghostty', state: 'idle', lastActivityAt: 0, unseenDone: false, ...over,
  })
  const observed = (agents: HostAgent[]): HostSource => ({
    id: 'observed', list: () => agents,
    capabilities: () => ({ status: true, voice: false, focus: false, answer: false }),
  })

  it('no window and a registry: the rows of the ring with host and caps, and view machine', async () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, observed([
      observedAgent({ id: 'o1', state: 'needs-you', lastActivityAt: 10 }),
      // The same Claude Code session as h1, heard before it moved into a Harness pane: shown once, as h1.
      observedAgent({ id: 'o2', sessionId: 's-h1', state: 'working' }),
    ])]))
    host.harness.noteCard('h2', 'processing')
    host.setSwarms(null)
    const local = { machineId: 'mine', machine: 'MacbookPro.local' }
    // In the registry's order: o1 waits on the person and h2 is mid-turn, and neither moves ahead.
    expect(await host.listAgentSnapshot()).toEqual({ tab: '', total: 3, view: 'machine', agents: [
      { id: 'h1', name: 'h1', engine: 'claude', ...local, host: 'harness', caps: 'sva' },
      { id: 'h2', name: 'h2', engine: 'codex', ...local, host: 'harness', caps: 'sva' },
      { id: 'o1', name: 'scratch', engine: 'claude', ...local, host: 'ghostty', caps: 's' },
    ] })
  })

  it('no window: a state change moves no agent, so the list the dial holds is not sent again', async () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    const o1 = observedAgent({ id: 'o1', lastActivityAt: 10 })
    host.setRegistry(new HostRegistry([host.harness, observed([o1])]))
    host.setSwarms(null)
    const before = await host.listAgentSnapshot()
    expect(before.agents.map((a) => a.id)).toEqual(['h1', 'h2', 'o1'])
    // Each of these moved its agent under the old order: a question, a turn, an answer not yet seen.
    Object.assign(o1, { state: 'needs-you', lastActivityAt: 99 })
    host.harness.noteCard('h2', 'processing')
    // The session sends a list only when these rows differ from the last it sent (CableSession.agentsKey).
    expect(await host.listAgentSnapshot()).toEqual(before)
    host.harness.noteCard('h2', 'done')
    Object.assign(o1, { state: 'working' })
    expect(await host.listAgentSnapshot()).toEqual(before)
  })

  it('no window: seventeen agents: sixteen rows, and total says seventeen', async () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, observed(
      Array.from({ length: 15 }, (_, i) => observedAgent({ id: `o${i + 1}`, lastActivityAt: i + 1 })))]))
    host.setSwarms(null)
    const first = await host.listAgentSnapshot()
    expect(first.agents).toHaveLength(16)
    expect(first.total).toBe(17)
  })

  it('a window opened and shut leaves the ring as it was: what started meanwhile comes last', async () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    const outside = [observedAgent({ id: 'o1' })]
    host.setRegistry(new HostRegistry([host.harness, observed(outside)]))
    host.setSwarms(null)
    const listed = async () => (await host.listAgentSnapshot()).agents.map((a) => a.id)
    expect(await listed()).toEqual(['h1', 'h2', 'o1'])
    onTab(host, ['h2'])
    // Started while the tab was held, and already waiting on the person: the registry lists it before o1.
    outside.unshift(observedAgent({ id: 'o0', state: 'needs-you', lastActivityAt: 99 }))
    expect(await listed()).toEqual(['h2'])
    host.setSwarms(null)
    expect(await listed()).toEqual(['h1', 'h2', 'o1', 'o0'])
  })

  it('with a window and a registry: the tab, as today', async () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, observed([observedAgent({ id: 'o1' })])]))
    onTab(host, ['h2'])
    expect(await host.listAgentSnapshot()).toStrictEqual({ tab: 't1', total: 2, agents: [
      { id: 'h2', name: 'h2', engine: 'codex', machineId: 'mine', machine: 'MacbookPro.local' },
    ] })
  })

  it('caps, host and seen come from the registry only with no window', async () => {
    const markSeen = vi.fn()
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    expect(host.capsOf('h1')).toBeUndefined()
    host.setRegistry(new HostRegistry([host.harness, { ...observed([observedAgent({ id: 'o1', host: 'orca' })]), markSeen }]))
    await host.listAgentSnapshot()
    expect([host.capsOf('h1'), host.hostOf('h1')]).toEqual(['sva', 'harness'])
    expect([host.capsOf('o1'), host.hostOf('o1')]).toEqual(['s', 'orca'])
    expect([host.capsOf('nobody'), host.hostOf('nobody')]).toEqual([undefined, undefined])
    host.markSeen('o1')
    expect(markSeen).toHaveBeenCalledWith('o1')
    host.harness.noteCard('h1', 'done')
    host.markSeen('h1')
    expect(host.harness.list().find((a) => a.id === 'h1')).toMatchObject({ state: 'done', unseenDone: false })
    // With a window the dial holds the tab, whose agents it may do everything with, as today.
    onTab(host, ['h1'])
    expect([host.capsOf('h1'), host.hostOf('h1')]).toEqual([undefined, undefined])
  })

  // On a window's tab a card's press asks it too, of the agent's own entry as its send does: only a sentence no later route
  // lifts (Harness's plugin off), so a mod that may still poll keeps its wait after the transcription (#4829).
  it('voice refusal comes from the agent\'s source with no window, and on a window\'s tab only its lasting one; none for an agent no source lists', async () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    expect(host.voiceRefusal('o1')).toBeUndefined()
    const voiceRefusal = vi.fn((agent: HostAgent) => (agent.id === 'o1' || agent.id === 'o2' ? 'Its own sentence.' : undefined))
    const lastingRefusal = vi.fn((agent: HostAgent) => (agent.id === 'o1' ? 'Its own sentence.' : undefined))
    host.setRegistry(new HostRegistry([host.harness,
      { ...observed([observedAgent({ id: 'o1' }), observedAgent({ id: 'o2' })]), voiceRefusal, lastingRefusal }]))
    await host.listAgentSnapshot()
    expect([host.voiceRefusal('o1'), host.voiceRefusal('o2'), host.voiceRefusal('h1'), host.voiceRefusal('nobody')])
      .toEqual(['Its own sentence.', 'Its own sentence.', undefined, undefined])
    expect(voiceRefusal.mock.calls.map(([agent]) => agent.id)).toEqual(['o1', 'o2'])
    expect(lastingRefusal).not.toHaveBeenCalled()
    voiceRefusal.mockClear()
    onTab(host, ['h1'])
    expect([host.voiceRefusal('o1'), host.voiceRefusal('o2'), host.voiceRefusal('h1'), host.voiceRefusal('nobody')])
      .toEqual(['Its own sentence.', undefined, undefined, undefined])
    expect(lastingRefusal.mock.calls.map(([agent]) => agent.id)).toEqual(['o1', 'o2'])
    expect(voiceRefusal).not.toHaveBeenCalled()
  })

  it('describes an agent the fleet never listed from the registry, so its summary and question carry a name', () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, observed([observedAgent({ id: 'o1', engine: 'codex' })])]))
    expect(host.describe('o1')).toEqual({ name: 'scratch', engine: 'codex', machine: 'MacbookPro.local' })
    expect(host.describe('nobody')).toBeUndefined()
  })

  it('an agent outside Harness that takes voice is never one of the router\'s candidates', async () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    const outside = observedAgent({ id: 'outside-7f3c', name: 'secret-folder', host: 'orca', lastAnswer: 'the secret last answer' })
    host.setRegistry(new HostRegistry([host.harness, { ...observed([outside]),
      capabilities: () => ({ status: true, voice: true, focus: true, answer: false }) }]))
    host.setSwarms(null)
    const agents = (await host.listAgentSnapshot()).agents
    expect(agents.find((a) => a.id === outside.id)).toMatchObject({ caps: 'svf' })
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line) => { lines.push(String(line)) })
    router.routed.length = 0
    router.ranked.length = 0
    try {
      expect(await host.route('fix the login screen', agents)).toMatchObject({ agentId: 'h2' })
    } finally { vi.restoreAllMocks() }
    expect(router.ranked).toHaveLength(1)
    // Everything the router weighed, the backend's request and the router's own log lines.
    const left = JSON.stringify([router.routed, router.ranked, lines.filter((line) => line.startsWith('[voice-route]'))])
    expect(left).toContain('h1')
    for (const secret of [outside.id, outside.name, outside.lastAnswer!]) expect(left).not.toContain(secret)
  })

  it('no window and no registry: [] as today', async () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    expect(await host.listAgentSnapshot()).toStrictEqual({ agents: [], tab: '', total: 2 })
    host.setRegistry(new HostRegistry([host.harness]))
    host.setRegistry(null)
    expect(await host.listAgentSnapshot()).toStrictEqual({ agents: [], tab: '', total: 2 })
  })

  // A question screen that came up by itself brings a Harness agent forward and never switches another app: a tap does both.
  // A tap on an agent no list holds opens nothing, and is told so the notice desk can end its card. Every tap is told before
  // its open, for the dial's counts; a question screen is not.
  it('a tap opens an agent of any app, a question screen only a Harness one, and an agent no list holds is told', async () => {
    const told: string[] = []
    const host = new DaemonCableHost(wiring({ sessions, opened: (_machine, id) => told.push(`opened ${id}`),
      tapped: (id) => told.push(`tapped ${id}`), tappedUnlisted: (id) => told.push(`unlisted ${id}`) > 0 }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, { ...observed([observedAgent({ id: 'o1', host: 'orca' })]),
      focus: async (agent) => { told.push(`focus ${agent.id}`); return true } }]))
    onTab(host, ['h1'])
    await host.listAgentSnapshot()
    for (const id of ['o1', 'h1', 'ghost']) {
      await host.openAgent(id, 'question')
      await host.openAgent(id)
    }
    expect(told).toEqual(['tapped o1', 'focus o1', 'opened h1', 'tapped h1', 'opened h1', 'tapped ghost', 'unlisted ghost'])
  })

  // A dial that says `needs` names the row tapped: that card alone is the one the person went to, never another of its agent.
  it('a tap\'s row reaches both tells, and a question screen\'s open tells neither', async () => {
    const told: unknown[][] = []
    const host = new DaemonCableHost(wiring({ sessions, opened: vi.fn(), tapped: (...tap) => told.push(['tapped', ...tap]),
      tappedUnlisted: (id, row) => told.push(['unlisted', id, row]) > 0 }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, { ...observed([observedAgent({ id: 'o1' })]), focus: async () => true }]))
    onTab(host, ['h1'])
    await host.listAgentSnapshot()
    for (const id of ['o1', 'h1', 'ghost']) {
      await host.openAgent(id, 'question', '1a2b3c4d')
      await host.openAgent(id, undefined, '1a2b3c4d')
    }
    await host.openAgent('ghost')
    expect(told).toEqual([
      ['tapped', 'o1', '1a2b3c4d'], ['tapped', 'h1', '1a2b3c4d'], ['tapped', 'ghost', '1a2b3c4d'], ['unlisted', 'ghost', '1a2b3c4d'],
      ['tapped', 'ghost', undefined], ['unlisted', 'ghost', undefined],
    ])
  })

  // A Pro's sideways swipe (docs/plans/2026-12-04-pro-swipe-not-answer-design.md) opens a Harness agent as a tap does, and
  // is no tap for the dial's counts: swiping past an agent that waits must not read as answering it on the dial. Another
  // app's it never opens, as `focus` never does: a swipe rests there as the round dial's (CableSession), and only a tap
  // brings that app (Diego's Pro eval PR4, 2026-12-07).
  it('a swipe is no tap: neither tell, and no open end; it opens no agent of another app', async () => {
    const opened = vi.fn()
    const tapped = vi.fn()
    const tappedUnlisted = vi.fn()
    const openEnded = vi.fn()
    const focus = vi.fn(async (_agent: HostAgent) => true)
    const w = wiring({ sessions, opened, tapped, tappedUnlisted, openEnded })
    const host = new DaemonCableHost(w, fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, { ...observed([observedAgent({ id: 'o1', host: 'orca' })]), focus }]))
    onTab(host, ['h1'])
    await host.listAgentSnapshot()
    for (const id of ['o1', 'h1', 'ghost']) await host.openAgent(id, undefined, undefined, true)
    expect(focus).not.toHaveBeenCalled()
    expect(opened.mock.calls).toEqual([['mine', 'h1', undefined]])
    // The log names it a swipe, as the no-window line does: read as a tap's, it would hide what was counted.
    expect(w.log).toHaveBeenCalledWith('cable: open mine/h1 (swipe)')
    expect(tapped).not.toHaveBeenCalled()
    expect(tappedUnlisted).not.toHaveBeenCalled()
    expect(openEnded).not.toHaveBeenCalled()
  })

  // A Needs you row of an outside agent that stopped mid-turn outlives its listing (#5545): a tap on that row still
  // reaches its place, through the source that keeps it. Nothing else reaches a kept agent.
  const keeping = (focus: HostSource['focus']): HostSource => ({ ...observed([]), focus,
    kept: (id) => id === 'k1' ? observedAgent({ id: 'k1', engine: 'codex', host: 'warp', app: 'warp' }) : undefined })

  it("a tap on a row of an agent a source keeps unlisted opens it through that source's focus, counted as a tap", async () => {
    const tapped = vi.fn()
    const tappedUnlisted = vi.fn()
    const openEnded = vi.fn()
    const focus = vi.fn(async (_agent: HostAgent, _latest: () => boolean) => true)
    const host = new DaemonCableHost(wiring({ sessions, opened: vi.fn(), tapped, tappedUnlisted, openEnded }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, keeping(focus)]))
    onTab(host, ['h1'])
    expect(await host.openAgent('k1', undefined, 's1a2b3c4d')).toBeUndefined()
    expect(focus.mock.calls.map(([agent]) => agent.id)).toEqual(['k1'])
    expect(tapped.mock.calls).toEqual([['k1', 's1a2b3c4d']])
    expect(tappedUnlisted).not.toHaveBeenCalled()
    expect(openEnded.mock.calls).toEqual([['k1', { outcome: 'ok' }]])
  })

  it('a swipe, a question and a tap with no row on it open nothing', async () => {
    const tappedUnlisted = vi.fn()
    const focus = vi.fn(async (_agent: HostAgent, _latest: () => boolean) => true)
    const w = wiring({ sessions, opened: vi.fn(), tappedUnlisted })
    const host = new DaemonCableHost(w, fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, keeping(focus)]))
    onTab(host, ['h1'])
    await host.openAgent('k1', undefined, 's1a2b3c4d', true)
    await host.openAgent('k1', 'question', 's1a2b3c4d')
    await host.openAgent('k1')
    expect(focus).not.toHaveBeenCalled()
    expect(tappedUnlisted.mock.calls).toEqual([['k1', undefined, undefined]])
    expect(w.log).toHaveBeenCalledWith('cable: ignored open for unknown agent k1')
  })

  // A dial older than `needs` knows a pane's stop mid-turn by the agent that died (#5545): a tap on it opens the shell it
  // left, and is told as that shell's. A question screen is not redirected.
  it('a tap on an agent whose stop a shell keeps opens that shell, told as its tap', async () => {
    const told: string[] = []
    const w = wiring({ sessions, opened: (_machine, id) => told.push(`opened ${id}`), tapped: (id) => told.push(`tapped ${id}`),
      tappedUnlisted: (id) => told.push(`unlisted ${id}`) > 0, tapOpens: (id) => id === 'gone' ? 'h1' : undefined })
    const host = new DaemonCableHost(w, fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness]))
    onTab(host, ['h1'])
    await host.listAgentSnapshot()
    await host.openAgent('gone')
    await host.openAgent('gone', 'question')
    expect(told).toEqual(['tapped h1', 'opened h1'])
    expect(w.log).toHaveBeenCalledWith('cable: ignored open for unknown agent gone')
  })

  // #5597: another computer's card on a dial host. Its agent is that computer's, which nothing here opens.
  it('says where another computer\'s card is, tapped, and opens nothing', async () => {
    const told: string[] = []
    const elsewhere = vi.fn((id: string, _row?: string) => id === 'n1' ? 'Studio' : undefined)
    const openEnded = vi.fn()
    const w = wiring({ sessions, opened: (_machine, id) => told.push(`opened ${id}`), tapped: (id) => told.push(`tapped ${id}`),
      tappedUnlisted: (id) => told.push(`unlisted ${id}`) > 0, elsewhere, openEnded })
    const host = new DaemonCableHost(w, fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness]))
    const ON = { ok: false, line: { kind: 'on_machine', name: 'Studio' } }
    // Its row, and its question.
    expect(await host.openAgent('n1', undefined, 'r0a1b2c3d')).toEqual(ON)
    expect(await host.openAgent('n1', 'question')).toEqual(ON)
    expect(elsewhere.mock.calls).toEqual([['n1', 'r0a1b2c3d'], ['n1', undefined]])
    // The person's tap is told; nothing opened, and no failed open counted: saying where it is is its answer.
    expect(told).toEqual(['tapped n1'])
    expect(openEnded).not.toHaveBeenCalled()
    // A swipe past it is only a look, and asks nothing.
    await host.openAgent('n1', undefined, undefined, true)
    expect(elsewhere).toHaveBeenCalledTimes(2)
  })

  it('describe names a kept agent with this computer', () => {
    const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, keeping(undefined)]))
    expect(host.describe('k1')).toEqual({ name: 'scratch', engine: 'codex', machine: 'MacbookPro.local' })
  })

  it('an agent no list holds is described by its notice', async () => {
    const noticeFrom = vi.fn((id: string) => id === 'n1' ? { name: 'api', engine: 'codex', machine: 'Mac' } : undefined)
    const host = new DaemonCableHost(wiring({ sessions, noticeFrom }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, observed([observedAgent({ id: 'o1', engine: 'codex' })])]))
    onTab(host, ['h1'])
    await host.listAgentSnapshot()
    expect(host.describe('n1')).toEqual({ name: 'api', engine: 'codex', machine: 'Mac' })
    noticeFrom.mockClear()
    expect(host.describe('h1')).toMatchObject({ name: 'h1', engine: 'claude', machine: 'MacbookPro.local' })
    expect(host.describe('o1')).toEqual({ name: 'scratch', engine: 'codex', machine: 'MacbookPro.local' })
    expect(noticeFrom).not.toHaveBeenCalled()
    expect(new DaemonCableHost(wiring({ sessions }), fleetOf([])).describe('n1')).toBeUndefined()
  })

  describe('a tap on a Harness agent with no window', () => {
    // The dial lists the agents before it can tap one: the router knows an agent's machine from that read.
    const setup = async (over: Partial<CableHostWiring> = {}) => {
      const timers: Array<{ ms: number; run: () => void; cancelled: boolean }> = []
      const w = wiring({
        sessions, opened: vi.fn(), launchDesktop: vi.fn(async () => true), desktopTimedOut: vi.fn(),
        appTimer: (ms, run) => { const timer = { ms, run, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true } },
        ...over,
      })
      const host = new DaemonCableHost(w, fleetOf([]))
      host.setRegistry(new HostRegistry([host.harness]))
      host.setSwarms(null)
      await host.listAgentSnapshot()
      return { host, w, timers }
    }

    it('with no window a tap starts Desktop, and the open waits for the window', async () => {
      const { host, w, timers } = await setup()
      expect((await host.listAgentSnapshot()).agents.map((a) => a.caps)).toEqual(['svfa', 'svfa'])
      expect(await host.openAgent('h1')).toBeUndefined()
      expect(w.launchDesktop).toHaveBeenCalledTimes(1)
      expect(w.opened).not.toHaveBeenCalled()
      expect(timers.map((timer) => timer.ms)).toEqual([HARNESS_OPEN_WAIT_MS])
      onTab(host, [])
      expect(vi.mocked(w.opened!).mock.calls).toEqual([['mine', 'h1']])
      expect(w.log).toHaveBeenCalledWith('cable: open mine/h1 (notification)')
      expect(timers[0].cancelled).toBe(true)
    })

    it('a second word from the window opens nothing more', async () => {
      const { host, w } = await setup()
      await host.openAgent('h1')
      onTab(host, [])
      onTab(host, ['h1'])
      expect(w.opened).toHaveBeenCalledTimes(1)
    })

    it('a window that comes while Desktop is still being started is handed the open, once', async () => {
      let started!: (ok: boolean) => void
      const { host, w } = await setup({ launchDesktop: () => new Promise<boolean>((resolve) => { started = resolve }) })
      const tap = host.openAgent('h1')
      onTab(host, [])
      started(true)
      expect(await tap).toBeUndefined()
      expect(vi.mocked(w.opened!).mock.calls).toEqual([['mine', 'h1']])
    })

    // The window's word comes from the core, and a later tap from another dial: the end is still that of the tap's own dial.
    it('a waiting tap\'s end is told in its own dial\'s call', async () => {
      const dial = new AsyncLocalStorage<string>()
      const ends: Array<[string | undefined, string]> = []
      const { host } = await setup({ openEnded: (_agentId, { outcome }) => { ends.push([dial.getStore(), outcome]) } })
      await dial.run('one', () => host.openAgent('h1'))
      await dial.run('two', () => host.openAgent('h2'))
      onTab(host, [])
      expect(ends).toEqual([['one', 'failed'], ['two', 'ok']])
    })

    // `open -b` that fails or runs out its time after the window came: the window has the open, and a later tap's own
    // answer is its own.
    it('a tap no longer waiting is answered nothing when Desktop\'s start fails', async () => {
      const starts: Array<(ok: boolean) => void> = []
      const { host, w } = await setup({ launchDesktop: () => new Promise<boolean>((resolve) => { starts.push(resolve) }) })
      const taken = host.openAgent('h1')
      onTab(host, [])
      starts[0](false)
      expect(await taken).toBeUndefined()
      expect(vi.mocked(w.opened!).mock.calls).toEqual([['mine', 'h1']])
      host.setSwarms(null)
      const first = host.openAgent('h1')
      const last = host.openAgent('h2')
      starts[1](false)
      expect(await first).toBeUndefined()
      starts[2](false)
      expect(await last).toEqual({ ok: false, line: { kind: 'not_opened', app: 'harness' } })
    })

    it('no window in HARNESS_OPEN_WAIT_MS: the open ends, and is said once', async () => {
      const { host, w, timers } = await setup()
      await host.openAgent('h1')
      timers[0].run()
      expect(w.desktopTimedOut).toHaveBeenCalledTimes(1)
      onTab(host, [])
      expect(w.opened).not.toHaveBeenCalled()
    })

    it('the last tap wins', async () => {
      const { host, w, timers } = await setup()
      await host.openAgent('h1')
      await host.openAgent('h2')
      expect(w.launchDesktop).toHaveBeenCalledTimes(2)
      expect(timers.map((timer) => timer.cancelled)).toEqual([true, false])
      onTab(host, [])
      expect(vi.mocked(w.opened!).mock.calls).toEqual([['mine', 'h2']])
    })

    // The app a later tap brought forward must not be covered by Desktop's window opening the first agent. A question
    // screen that came up by itself is no tap.
    it('a later tap on an agent outside Harness ends the wait; a question screen does not', async () => {
      const focus = vi.fn(async (_agent: HostAgent) => true)
      const { host, w, timers } = await setup()
      host.setRegistry(new HostRegistry([host.harness, { ...observed([observedAgent({ id: 'o1' })]), focus,
        capabilities: () => ({ status: true, voice: false, focus: true, answer: false }) }]))
      await host.listAgentSnapshot()
      await host.openAgent('h1')
      host.openAgent('h2', 'question')
      expect(timers[0].cancelled).toBe(false)
      expect(await host.openAgent('o1')).toBeUndefined()
      expect(focus).toHaveBeenCalledTimes(1)
      expect(timers[0].cancelled).toBe(true)
      onTab(host, [])
      expect(vi.mocked(w.opened!).mock.calls).toEqual([['mine', 'h2', 'question']])
    })

    it('an agent that leaves the list is not opened', async () => {
      let listed = sessions()
      const { host, w, timers } = await setup({ sessions: () => listed })
      await host.openAgent('h1')
      listed = listed.filter((s) => s.agentId !== 'h1')
      await host.listAgentSnapshot()
      expect(timers[0].cancelled).toBe(true)
      onTab(host, [])
      expect(w.opened).not.toHaveBeenCalled()
    })

    it('Desktop that does not start answers the dial, and nothing waits', async () => {
      const { host, w } = await setup({ launchDesktop: async () => false })
      expect(await host.openAgent('h1')).toEqual({ ok: false, line: { kind: 'not_opened', app: 'harness' } })
      onTab(host, [])
      expect(w.opened).not.toHaveBeenCalled()
    })

    it('a question screen, an open window and a host with no launcher start nothing', async () => {
      const asked = await setup()
      expect(asked.host.openAgent('h1', 'question')).toBeUndefined()
      expect(asked.w.launchDesktop).not.toHaveBeenCalled()
      expect(asked.w.opened).toHaveBeenCalledWith('mine', 'h1', 'question')
      const open = await setup()
      onTab(open.host, ['h1'])
      open.host.openAgent('h1')
      expect(open.w.launchDesktop).not.toHaveBeenCalled()
      expect(open.w.opened).toHaveBeenCalledWith('mine', 'h1', undefined)
      const none = await setup({ launchDesktop: undefined })
      expect((await none.host.listAgentSnapshot()).agents.map((a) => a.caps)).toEqual(['sva', 'sva'])
      none.host.openAgent('h1')
      expect(none.w.opened).toHaveBeenCalledWith('mine', 'h1', undefined)
    })

    // The dial's usage counts (docs/plans/2026-11-23-dial-usage-counts-design.md): each tap says how its open ended.
    const outsideApp = (opened: boolean) => ({ ...observed([observedAgent({ id: 'o1' })]), focus: async () => opened,
      capabilities: () => ({ status: true, voice: false, focus: true, answer: false }) })

    it.each([true, false])('a tap reports its open: the other app opened it (%s)', async (opened) => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      host.setRegistry(new HostRegistry([host.harness, outsideApp(opened)]))
      await host.listAgentSnapshot()
      await host.openAgent('o1')
      expect(openEnded.mock.calls).toEqual([['o1', opened ? { outcome: 'ok' } : { outcome: 'failed', code: 'not_opened' }]])
    })

    it('a tap reports its open: the other app failed to open it, and the failure still reaches the dial', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      host.setRegistry(new HostRegistry([host.harness, { ...outsideApp(true), focus: async () => { throw new Error('gone') } }]))
      await host.listAgentSnapshot()
      await expect(host.openAgent('o1')).rejects.toThrow('gone')
      expect(openEnded.mock.calls).toEqual([['o1', { outcome: 'failed', code: 'not_opened' }]])
    })

    // A later tap replaced this one during its wait (eval I13, PM 2026-11-24, answer C): the later tap's end is counted.
    it('a tap its source answers superseded counts no open end and answers superseded', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      host.setRegistry(new HostRegistry([host.harness, { ...outsideApp(true), focus: async () => 'superseded' as const }]))
      await host.listAgentSnapshot()
      expect(await host.openAgent('o1')).toBe('superseded')
      expect(openEnded).not.toHaveBeenCalled()
    })

    // The last tap wins whatever agent it is on: a tap still waiting in its source would bring its app forward over the
    // one a later tap on another source's agent brought (PM, 2026-11-24).
    it('a tap waiting in its source is superseded by a later tap on another source\'s agent', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      let land!: () => void
      const landed = new Promise<void>((resolve) => { land = resolve })
      const opened: string[] = []
      const waits: HostSource = { ...outsideApp(true), focus: async (agent, latest) => {
        await landed
        if (!latest()) return 'superseded'
        opened.push(agent.id)
        return true
      } }
      const other: HostSource = { id: 'claude-app', list: () => [observedAgent({ id: 'c1' })],
        capabilities: () => ({ status: true, voice: false, focus: true, answer: false }),
        focus: async (agent) => { opened.push(agent.id); return true } }
      host.setRegistry(new HostRegistry([host.harness, waits, other]))
      await host.listAgentSnapshot()
      const tappingA = host.openAgent('o1')
      expect(await host.openAgent('c1')).toBeUndefined()
      land()
      expect(await tappingA).toBe('superseded')
      expect(opened).toEqual(['c1'])
      expect(openEnded.mock.calls).toEqual([['c1', { outcome: 'ok' }]])
    })

    // PM 2026-12-07: a tap opening slowly brought its app forward after the person swiped the Pro to another app's agent.
    it("a Pro's swipe onto another app's agent supersedes a tap waiting in its source", async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      let land!: () => void
      const landed = new Promise<void>((resolve) => { land = resolve })
      host.setRegistry(new HostRegistry([host.harness, { ...outsideApp(true), focus: async (_agent, latest) => {
        await landed
        return latest() ? true : 'superseded'
      } }]))
      await host.listAgentSnapshot()
      const tapping = host.openAgent('o1')
      host.supersedeTap()
      land()
      expect(await tapping).toBe('superseded')
      expect(openEnded).not.toHaveBeenCalled()
    })

    // PM 2026-12-07 (a): it is the round dial's swipe there, which ends no Desktop start.
    it("a Pro's swipe onto another app's agent leaves a tap's Desktop start waiting for its window", async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      await host.openAgent('h1')
      host.supersedeTap()
      onTab(host, [])
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'ok' }]])
    })

    it('a tap reports its open: handed to the window', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      onTab(host, ['h1'])
      await host.openAgent('h1')
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'ok' }]])
    })

    it('a tap reports its open: an agent no list holds', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      await host.openAgent('ghost')
      expect(openEnded.mock.calls).toEqual([['ghost', { outcome: 'failed', code: 'unknown_agent' }]])
    })

    // #6459: what the notice desk knows as its own card is no failed open. The dial that named the card is told where to go.
    it('a tap on a card of a caller no list holds is no failed open, and a dial that named the card is told so', async () => {
      const openEnded = vi.fn()
      const tappedUnlisted = vi.fn((_id: string, _row?: string, _clears?: boolean) => true)
      const { host } = await setup({ openEnded, tappedUnlisted })
      const line = { ok: false, line: { kind: 'open_in_its_app' } }
      expect(await host.openAgent('ghost', undefined, '0a1b2c3d', false, true)).toEqual(line)
      expect(await host.openAgent('ghost', undefined, '0a1b2c3d')).toEqual(line)
      expect(await host.openAgent('ghost')).toBeUndefined()
      expect(tappedUnlisted.mock.calls).toEqual([['ghost', '0a1b2c3d', true], ['ghost', '0a1b2c3d', undefined], ['ghost', undefined, undefined]])
      expect(openEnded).not.toHaveBeenCalled()
    })

    it('a tap reports its open: the window Desktop started takes it', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      await host.openAgent('h1')
      expect(openEnded).not.toHaveBeenCalled()
      onTab(host, [])
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'ok' }]])
    })

    it('a tap reports its open: Desktop did not start', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded, launchDesktop: async () => false })
      await host.openAgent('h1')
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'failed', code: 'desktop_not_started' }]])
    })

    it('a tap reports its open: no window in HARNESS_OPEN_WAIT_MS', async () => {
      const openEnded = vi.fn()
      const { host, timers } = await setup({ openEnded })
      await host.openAgent('h1')
      timers[0].run()
      onTab(host, [])
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'failed', code: 'desktop_no_window' }]])
    })

    it('a tap reports its open: a later tap took its place', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      await host.openAgent('h1')
      await host.openAgent('h2')
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'failed', code: 'desktop_no_window' }]])
      onTab(host, [])
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'failed', code: 'desktop_no_window' }], ['h2', { outcome: 'ok' }]])
    })

    it('a tap reports its open: its agent left the list', async () => {
      let listed = sessions()
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded, sessions: () => listed })
      await host.openAgent('h1')
      listed = listed.filter((s) => s.agentId !== 'h1')
      await host.listAgentSnapshot()
      onTab(host, [])
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'failed', code: 'unknown_agent' }]])
    })

    it('a tap reports its open: no window, and none to start', async () => {
      const openEnded = vi.fn()
      const { host, w } = await setup({ openEnded, launchDesktop: undefined })
      await host.openAgent('h1')
      expect(w.opened).toHaveBeenCalledWith('mine', 'h1', undefined)
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'failed', code: 'desktop_no_window' }]])
    })

    it('a question screen reports no open', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      host.setRegistry(new HostRegistry([host.harness, outsideApp(true)]))
      await host.listAgentSnapshot()
      for (const id of ['o1', 'h1', 'ghost']) await host.openAgent(id, 'question')
      onTab(host, ['h1'])
      await host.openAgent('h1', 'question')
      expect(openEnded).not.toHaveBeenCalled()
    })

    it('a count that throws changes no open', async () => {
      const { host, w } = await setup({ openEnded: () => { throw new Error('count failed') } })
      onTab(host, ['h1'])
      await expect(Promise.resolve(host.openAgent('h1'))).resolves.toBeUndefined()
      expect(w.opened).toHaveBeenCalledWith('mine', 'h1', undefined)
    })

    // Swiping past an agent is only looking, as on the round dial: it starts no app.
    it('a swipe with no window starts no Desktop and counts nothing', async () => {
      const openEnded = vi.fn()
      const { host, w, timers } = await setup({ openEnded })
      expect(await host.openAgent('h1', undefined, undefined, true)).toBeUndefined()
      expect(w.launchDesktop).not.toHaveBeenCalled()
      expect(timers).toEqual([])
      expect(w.log).toHaveBeenCalledWith('cable: open mine/h1 (swipe · no window)')
      onTab(host, [])
      expect(w.opened).not.toHaveBeenCalled()
      expect(w.desktopTimedOut).not.toHaveBeenCalled()
      expect(openEnded).not.toHaveBeenCalled()
    })

    // The last open wins, and the Pro and Desktop show the same agent: a swipe takes over the Desktop start a tap made.
    // A swipe counts no end, and the tap it replaced none either.
    it('a swipe takes over a tap waiting for Desktop: its window opens the swiped agent, and nothing counts', async () => {
      const openEnded = vi.fn()
      const { host, w, timers } = await setup({ openEnded })
      await host.openAgent('h1')
      expect(await host.openAgent('h2', undefined, undefined, true)).toBeUndefined()
      expect(w.launchDesktop).toHaveBeenCalledTimes(1)
      expect(timers.map((timer) => timer.cancelled)).toEqual([false])
      onTab(host, [])
      expect(vi.mocked(w.opened!).mock.calls).toEqual([['mine', 'h2']])
      // The window's open is logged as the swipe's, as a swipe with a window is: read as a tap's, it would hide what was
      // counted.
      expect(w.log).toHaveBeenCalledWith('cable: open mine/h2 (swipe)')
      expect(w.log).not.toHaveBeenCalledWith('cable: open mine/h2 (notification)')
      expect(openEnded).not.toHaveBeenCalled()
    })

    it('a wait a swipe took over counts no end however it ends; a later tap counts its own', async () => {
      const openEnded = vi.fn()
      const swipe = (host: DaemonCableHost) => host.openAgent('h2', undefined, undefined, true)
      const timedOut = await setup({ openEnded })
      await timedOut.host.openAgent('h1')
      await swipe(timedOut.host)
      timedOut.timers[0].run()
      expect(timedOut.w.desktopTimedOut).toHaveBeenCalledTimes(1)
      let start!: (ok: boolean) => void
      const failed = await setup({ openEnded, launchDesktop: () => new Promise<boolean>((resolve) => { start = resolve }) })
      const tap = failed.host.openAgent('h1')
      await swipe(failed.host)
      start(false)
      expect(await tap).toEqual({ ok: false, line: { kind: 'not_opened', app: 'harness' } })
      let listed = sessions()
      const left = await setup({ openEnded, sessions: () => listed })
      await left.host.openAgent('h1')
      await swipe(left.host)
      listed = listed.filter((s) => s.agentId !== 'h2')
      await left.host.listAgentSnapshot()
      expect(left.timers[0].cancelled).toBe(true)
      expect(openEnded).not.toHaveBeenCalled()
      const tapped = await setup({ openEnded })
      await tapped.host.openAgent('h1')
      await swipe(tapped.host)
      await tapped.host.openAgent('h1')
      onTab(tapped.host, [])
      expect(vi.mocked(tapped.w.opened!).mock.calls).toEqual([['mine', 'h1']])
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'ok' }]])
    })

    // The window a tap's Desktop start waits for is never handed another app's agent: a swipe of one ends the wait, as an
    // open the window cannot take over, and the tap counts its end.
    it('a swipe of another app\'s agent ends a tap waiting for Desktop, which counts its end', async () => {
      const openEnded = vi.fn()
      const { host, w } = await setup({ openEnded })
      host.setRegistry(new HostRegistry([host.harness, outsideApp(true)]))
      await host.listAgentSnapshot()
      await host.openAgent('h1')
      await host.openAgent('o1', undefined, undefined, true)
      expect(openEnded.mock.calls).toEqual([['h1', { outcome: 'failed', code: 'desktop_no_window' }]])
      onTab(host, [])
      expect(w.opened).not.toHaveBeenCalled()
    })

    // A known limit of the spec: the swipe onto a Harness agent is the last open, so the tap it supersedes counts no end,
    // and the swipe none.
    it('a tap waiting in its source is superseded by a later swipe: neither counts an open end', async () => {
      const openEnded = vi.fn()
      const { host } = await setup({ openEnded })
      let land!: () => void
      const landed = new Promise<void>((resolve) => { land = resolve })
      const opened: string[] = []
      const waits: HostSource = { ...outsideApp(true), focus: async (agent, latest) => {
        await landed
        if (!latest()) return 'superseded'
        opened.push(agent.id)
        return true
      } }
      host.setRegistry(new HostRegistry([host.harness, waits]))
      await host.listAgentSnapshot()
      const tappingA = host.openAgent('o1')
      expect(await host.openAgent('h1', undefined, undefined, true)).toBeUndefined()
      land()
      expect(await tappingA).toBe('superseded')
      expect(opened).toEqual([])
      expect(openEnded).not.toHaveBeenCalled()
    })
  })
})

describe('the dial that shows one app at a time', () => {
  const sessions = () => [
    { agentId: 'h1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude', sessionId: 's-h1' },
    { agentId: 'h2', registeredAt: 2, active: true, terminalAvailable: true, engine: 'codex', sessionId: 's-h2' },
  ] as unknown as RegisteredSession[]
  const agent = (id: string, app: string, over: Partial<HostAgent> = {}): HostAgent => ({
    id, engine: 'claude', name: id, host: app, app, state: 'idle', lastActivityAt: 0, unseenDone: false, ...over,
  })
  /** Ghostty 3, VS Code 2, listed mixed. */
  const five = (): HostAgent[] => [agent('g1', 'ghostty'), agent('g2', 'ghostty'), agent('v1', 'vscode'), agent('g3', 'ghostty'), agent('v2', 'vscode')]
  /** No window; these agents outside Harness, and no Harness agent unless `over` gives sessions. */
  function setup(agents: HostAgent[], over: Partial<CableHostWiring> = {}): DaemonCableHost {
    const host = new DaemonCableHost(wiring({ sessions: () => [], ...over }), fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => agents,
      capabilities: () => ({ status: true, voice: false, focus: false, answer: false }) }]))
    return host
  }
  const ids = (snapshot: { agents: CableAgent[] }): string[] => snapshot.agents.map((a) => a.id)
  const shown = async (host: DaemonCableHost): Promise<string | undefined> => (await host.listAgentSnapshot({ apps: true })).apps?.shown

  it('asked without apps it is the single ring; asked with, the shown app\'s', async () => {
    const host = setup(five())
    // Two dials on one computer, one that says appFilter and one that does not: each is answered its own list.
    const one = await host.listAgentSnapshot({ apps: true })
    expect(one).toMatchObject({ tab: '', total: 3, view: 'machine', apps: { shown: 'ghostty' } })
    expect(one.agents).toEqual(['g1', 'g2', 'g3'].map((id) =>
      ({ id, name: id, engine: 'claude', machineId: 'mine', machine: 'MacbookPro.local', host: 'ghostty', caps: 's' })))
    const all = await host.listAgentSnapshot()
    expect(ids(all)).toEqual(['g1', 'g2', 'v1', 'g3', 'v2'])
    expect(all.total).toBe(5)
    expect(all).not.toHaveProperty('apps')
  })

  it('the app list: fixed order, display names, count, waiting and working', async () => {
    const agents = [agent('g1', 'ghostty', { state: 'working' }), agent('v1', 'vscode', { state: 'needs-you' }), agent('g2', 'ghostty'), agent('v2', 'vscode'), agent('g3', 'ghostty')]
    const host = setup(agents)
    expect((await host.listAgentSnapshot({ apps: true })).apps?.apps).toEqual([
      { id: 'ghostty', name: 'Ghostty', count: 3, waiting: 0, working: 1 },
      { id: 'vscode', name: 'VS Code', count: 2, waiting: 1, working: 0 },
    ])
    // Listed first now, and still after the apps the dial already holds: the picker never reorders under the finger.
    agents.unshift(agent('c1', 'cursor'), agent('v3', 'vscode', { state: 'needs-you' }))
    expect((await host.listAgentSnapshot({ apps: true })).apps?.apps).toEqual([
      { id: 'ghostty', name: 'Ghostty', count: 3, waiting: 0, working: 1 },
      { id: 'vscode', name: 'VS Code', count: 3, waiting: 2, working: 0 },
      { id: 'cursor', name: 'Cursor', count: 1, waiting: 0, working: 0 },
    ])
  })

  it('the unknown app is named Other and Apple\'s Terminal is named Terminal', async () => {
    const host = setup([agent('t1', 'terminal'), agent('a1', 'terminal-app'), agent('a2', 'terminal-app')])
    expect((await host.listAgentSnapshot({ apps: true })).apps).toEqual({ shown: 'terminal-app', apps: [
      { id: 'terminal', name: 'Other', count: 1, waiting: 0, working: 0 },
      { id: 'terminal-app', name: 'Terminal', count: 2, waiting: 0, working: 0 },
    ] })
  })

  it('19 apps with agents send 16 rows, the shown one kept', async () => {
    const appIds = (snapshot: { apps?: { apps: Array<{ id: string }> } }): string[] | undefined => snapshot.apps?.apps.map((a) => a.id)
    // The last three ids, codex, opencode and the unknown app, are past the 16 rows: the last is picked.
    const last = APP_IDS[APP_IDS.length - 1]
    // A second agent in Ghostty, so Ghostty is shown with no draw.
    const host = setup([...APP_IDS.map((app) => agent(`a-${app}`, app)), agent('g2', 'ghostty')])
    const first = await host.listAgentSnapshot({ apps: true })
    expect(appIds(first)).toEqual(APP_IDS.slice(0, 16))
    expect(first.apps?.shown).toBe('ghostty')
    expect(host.pickApp(last)).toBe('switched')
    const next = await host.listAgentSnapshot({ apps: true })
    // The 16th row gave the shown app its place, and the first 15 did not move.
    expect(appIds(next)).toEqual([...APP_IDS.slice(0, 15), last])
    expect(next.apps?.shown).toBe(last)
    expect(next.apps?.apps.at(-1)).toEqual({ id: 'terminal', name: 'Other', count: 1, waiting: 0, working: 0 })
    // The bound is the frame's, not the ring's.
    expect(ids(next)).toEqual(['a-terminal'])
    expect(next.total).toBe(1)
  })

  it('16 apps send every row', async () => {
    const host = setup(APP_IDS.slice(0, 16).map((app) => agent(`a-${app}`, app)))
    expect((await host.listAgentSnapshot({ apps: true })).apps?.apps.map((a) => a.id)).toEqual(APP_IDS.slice(0, 16))
  })

  /** Orca 3 listed between Ghostty 2: Orca is shown, having the most. */
  const mixed = (): HostAgent[] => [agent('o1', 'orca'), agent('g1', 'ghostty'), agent('o2', 'orca'), agent('o3', 'orca'), agent('g2', 'ghostty')]

  it('a rank for Orca orders Orca\'s ring at the next read; the single ring and another app\'s ring keep first-entry order', async () => {
    const host = setup(mixed())
    host.setRank('orca', new Map([['o3', 0], ['o1', 1], ['o2', 2]]))
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['o3', 'o1', 'o2'])
    expect(ids(await host.listAgentSnapshot())).toEqual(['o1', 'g1', 'o2', 'o3', 'g2'])
    expect(host.pickApp('ghostty')).toBe('switched')
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['g1', 'g2'])
  })

  it('the same rank read again moves nobody, and a new rank reorders', async () => {
    const agents = mixed()
    const host = setup(agents)
    const rank = new Map([['o3', 0], ['o1', 1], ['o2', 2]])
    host.setRank('orca', rank)
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['o3', 'o1', 'o2'])
    // The same object, changed in place, and the registry listing Orca's agents in another order: the ring holds still.
    rank.set('o2', -1)
    agents.reverse()
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['o3', 'o1', 'o2'])
    host.setRank('orca', new Map([['o2', 0], ['o3', 1], ['o1', 2]]))
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['o2', 'o3', 'o1'])
  })

  it('a rank set to undefined is dropped: an agent that enters next takes no place from it', async () => {
    const agents = mixed()
    const host = setup(agents)
    host.setRank('orca', new Map([['o4', 0], ['o3', 1], ['o1', 2], ['o2', 3]]))
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['o3', 'o1', 'o2'])
    host.setRank('orca', undefined)
    agents.push(agent('o4', 'orca'))
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['o3', 'o1', 'o2', 'o4'])
  })

  it('a dial that does not say appFilter swipes no resting row; the app\'s page still lists them', async () => {
    const host = setup([
      agent('g1', 'ghostty', { state: 'working', lastActivityAt: 1 }),
      ...['c1', 'c2', 'c3'].map((id, i) => agent(id, 'codex', { engine: 'codex', resting: true, lastActivityAt: 10 + i })),
    ])
    const all = await host.listAgentSnapshot()
    expect(ids(all)).toEqual(['g1'])
    expect(all.total).toBe(1)
    host.pickApp('codex')
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['c1', 'c2', 'c3'])
  })

  describe('the front app\'s ring scoped (docs/plans/2026-11-18-dial-orca-tab-scope-design.md)', () => {
    const without = (...out: string[]): RingScope => ({ inScope: (id) => !out.includes(id) })
    /** A host over these agents whose settles run when `settle` says. */
    function settling(agents: HostAgent[], over: Partial<CableHostWiring> = {}): { host: DaemonCableHost; settle: (app: string) => void } {
      const settles: Array<() => void> = []
      const host = setup(agents, { ...over, appTimer: (_ms, run) => { settles.push(run); return () => {} } })
      return { host, settle: (app) => { host.front(app); settles.at(-1)!() } }
    }
    const orcas = (n: number): HostAgent[] => Array.from({ length: n }, (_, i) => agent(`o${i + 1}`, 'orca'))

    it('with Orca settled in front and a scope, the list is the in-scope agents in rank order, total is their count, and Orca\'s card counts the scope', async () => {
      const { host, settle } = settling(mixed())
      settle('orca')
      host.setRank('orca', new Map([['o3', 0], ['o1', 1], ['o2', 2]]))
      const before = (await host.listAgentSnapshot({ apps: true })).apps?.apps
      expect(before).toContainEqual({ id: 'orca', name: 'Orca', count: 3, waiting: 0, working: 0 })
      host.setScope('orca', without('o2'))
      const scoped = await host.listAgentSnapshot({ apps: true })
      expect(ids(scoped)).toEqual(['o3', 'o1'])
      expect(scoped.total).toBe(2)
      // The card says what a swipe moves through; the other apps' rows are as they were.
      expect(scoped.apps?.apps).toEqual(before?.map((a) => a.id === 'orca' ? { ...a, count: 2 } : a))
    })

    it('Orca\'s card counts waiting and working over the scope', async () => {
      const { host, settle } = settling([
        agent('o1', 'orca', { state: 'working' }), agent('g1', 'ghostty'), agent('o2', 'orca', { state: 'needs-you' }),
        agent('o3', 'orca'), agent('g2', 'ghostty'),
      ])
      settle('orca')
      host.setScope('orca', without('o2'))
      expect((await host.listAgentSnapshot({ apps: true })).apps?.apps)
        .toContainEqual({ id: 'orca', name: 'Orca', count: 2, waiting: 0, working: 1 })
    })

    it('the card counts every Orca agent while the scope does not apply', async () => {
      const { host, settle } = settling(mixed())
      host.setScope('orca', without('o2'))
      const orcaRow = async (): Promise<unknown> =>
        (await host.listAgentSnapshot({ apps: true })).apps?.apps.find((a) => a.id === 'orca')
      // Not settled yet.
      expect(await orcaRow()).toEqual({ id: 'orca', name: 'Orca', count: 3, waiting: 0, working: 0 })
      settle('ghostty')
      expect(await orcaRow()).toEqual({ id: 'orca', name: 'Orca', count: 3, waiting: 0, working: 0 })
    })

    it('on the window\'s tab, the other apps\' cards count Orca\'s scope', async () => {
      const { host, settle } = settling(mixed(), { sessions })
      await host.listAgentSnapshot({ apps: true })
      onTab(host, ['h1'])
      settle('orca')
      host.setScope('orca', without('o2'))
      expect(host.pickApp('harness')).toBe('tabs')
      expect((await host.listAgentSnapshot({ apps: true })).apps?.apps)
        .toContainEqual({ id: 'orca', name: 'Orca', count: 2, waiting: 0, working: 0 })
    })

    it('a scope that holds nobody gives an empty list, total 0 and a card of 0, and Orca stays shown', async () => {
      const { host, settle } = settling(mixed())
      settle('orca')
      host.setScope('orca', without('o1', 'o2', 'o3'))
      const scoped = await host.listAgentSnapshot({ apps: true })
      expect(ids(scoped)).toEqual([])
      expect(scoped.total).toBe(0)
      expect(scoped.apps?.shown).toBe('orca')
      expect(scoped.apps?.apps).toContainEqual({ id: 'orca', name: 'Orca', count: 0, waiting: 0, working: 0 })
    })

    it('the scope waits for Orca to settle in front: nothing settled, another app settled and none settled give today\'s list', async () => {
      const { host, settle } = settling(mixed())
      host.setScope('orca', without('o2'))
      const today = async (): Promise<void> => {
        const list = await host.listAgentSnapshot({ apps: true })
        expect(list.apps?.shown).toBe('orca')
        expect(ids(list)).toEqual(['o1', 'o2', 'o3'])
        expect(list.total).toBe(3)
      }
      await today()
      // In front, not settled yet.
      host.front('orca')
      await today()
      // VS Code has no agents, so Orca stays shown.
      settle('vscode')
      await today()
      settle('none')
      await today()
    })

    it('another app shown is not scoped: with Orca in front, a pick of Ghostty lists Ghostty\'s two, and a pick back lists Orca\'s scope', async () => {
      const { host, settle } = settling(mixed())
      settle('orca')
      host.setScope('orca', without('o2'))
      expect(host.pickApp('ghostty')).toBe('switched')
      const ghostty = await host.listAgentSnapshot({ apps: true })
      expect(ids(ghostty)).toEqual(['g1', 'g2'])
      expect(ghostty.total).toBe(2)
      expect(host.pickApp('orca')).toBe('switched')
      const orca = await host.listAgentSnapshot({ apps: true })
      expect(ids(orca)).toEqual(['o1', 'o3'])
      expect(orca.total).toBe(2)
    })

    it('a dial that does not say appFilter gets the single ring, scope or not', async () => {
      const { host, settle } = settling(mixed())
      settle('orca')
      host.setScope('orca', without('o2'))
      const all = await host.listAgentSnapshot()
      expect(ids(all)).toEqual(['o1', 'g1', 'o2', 'o3', 'g2'])
      expect(all.total).toBe(5)
    })

    it('setScope with undefined gives today\'s list again', async () => {
      const { host, settle } = settling(mixed())
      settle('orca')
      host.setScope('orca', without('o2'))
      expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['o1', 'o3'])
      host.setScope('orca', undefined)
      const today = await host.listAgentSnapshot({ apps: true })
      expect(ids(today)).toEqual(['o1', 'o2', 'o3'])
      expect(today.total).toBe(3)
    })

    it('more than 16 in scope: 16 rows, and total is all in scope', async () => {
      // 19 Orca agents, 18 of them in scope: the total tells the scope's count from the app's.
      const { host, settle } = settling(orcas(19))
      settle('orca')
      host.setScope('orca', without('o1'))
      const scoped = await host.listAgentSnapshot({ apps: true })
      expect(ids(scoped)).toEqual(orcas(17).slice(1).map((a) => a.id))
      expect(scoped.total).toBe(18)
    })

    it('the same scope object keeps its ring, and a new one starts a new ring', async () => {
      const agents = orcas(17)
      const { host, settle } = settling(agents)
      settle('orca')
      const scope = without()
      host.setScope('orca', scope)
      expect(ids(await host.listAgentSnapshot({ apps: true }))).not.toContain('o17')
      agents[16] = agent('o17', 'orca', { lastActivityAt: 100 })
      host.setScope('orca', scope)
      expect(ids(await host.listAgentSnapshot({ apps: true }))).not.toContain('o17')
      host.setScope('orca', without())
      expect(ids(await host.listAgentSnapshot({ apps: true }))).toContain('o17')
    })

    describe("a Pro's pick lists the scope as a round dial's does (O19, #4862)", () => {
      const whole = ['o1', 'o2', 'o3']
      const narrowed = ['o1', 'o3']
      /** The read of every dial that says appFilter, the Pro's as the round's. */
      const list = async (host: DaemonCableHost): Promise<string[]> => ids(await host.listAgentSnapshot({ apps: true }))
      /** Orca picked over Ghostty in front, then in front itself as the pick brings it; o2 is in another worktree. */
      function picked(): ReturnType<typeof settling> {
        const on = settling(mixed())
        on.settle('ghostty')
        on.host.setScope('orca', without('o2'))
        expect(on.host.pickApp('orca')).toBe('switched')
        on.settle('orca')
        return on
      }

      it('a pick of Orca lists its whole ring until Orca\'s own settle, then the scope', async () => {
        const { host, settle } = settling(mixed())
        settle('ghostty')
        host.setScope('orca', without('o2'))
        expect(host.pickApp('orca')).toBe('switched')
        const before = await host.listAgentSnapshot({ apps: true })
        expect(ids(before)).toEqual(whole)
        expect(before.total).toBe(3)
        settle('orca')
        const after = await host.listAgentSnapshot({ apps: true })
        expect(ids(after)).toEqual(narrowed)
        expect(after.total).toBe(2)
        // The card and the ring agree.
        expect(after.agents.length).toBe(after.apps!.apps.find((a) => a.id === 'orca')!.count)
      })

      it('a pick answered same lists the scope', async () => {
        const { host, settle } = settling(mixed())
        settle('orca')
        host.setScope('orca', without('o2'))
        expect(await list(host)).toEqual(narrowed)
        expect(host.pickApp('orca')).toBe('same')
        expect(await list(host)).toEqual(narrowed)
      })

      it('another worktree on screen after the pick lists the new scope, no pick needed', async () => {
        const { host } = picked()
        host.setScope('orca', without('o1'))
        expect(await list(host)).toEqual(['o2', 'o3'])
      })

      it('a round dial\'s pick of Orca, switched, narrows as Orca settles', async () => {
        const { host, settle } = settling(mixed())
        settle('ghostty')
        host.setScope('orca', without('o2'))
        expect(host.pickApp('orca')).toBe('switched')
        expect(await list(host)).toEqual(whole)
        settle('orca')
        expect(await list(host)).toEqual(narrowed)
      })

      it('a round dial\'s pick of Orca, same, leaves it narrowed', async () => {
        const { host, settle } = settling(mixed())
        settle('orca')
        host.setScope('orca', without('o2'))
        expect(await list(host)).toEqual(narrowed)
        expect(host.pickApp('orca')).toBe('same')
        expect(await list(host)).toEqual(narrowed)
      })

      it('a notice of an Orca agent holds nothing', async () => {
        const { host, settle } = settling(mixed())
        settle('orca')
        host.setScope('orca', without('o2'))
        expect(await list(host)).toEqual(narrowed)
        expect(host.pickApp('orca', 'notice')).toBe('same')
        expect(await list(host)).toEqual(narrowed)
      })

      describe('with a window open', () => {
        /** Orca in front and narrowed, Harness picked over it, then Orca picked off the tab. */
        async function pickedOffTab(): Promise<ReturnType<typeof settling>> {
          const on = settling(mixed(), { sessions })
          await list(on.host)
          onTab(on.host, ['h1'])
          on.settle('orca')
          on.host.setScope('orca', without('o2'))
          expect(await list(on.host)).toEqual(narrowed)
          expect(on.host.pickApp('harness')).toBe('tabs')
          expect(on.host.pickApp('orca')).toBe('switched')
          return on
        }

        it('picked off the window\'s tab: narrowed', async () => {
          const { host } = await pickedOffTab()
          expect(await list(host)).toEqual(narrowed)
        })

        it('Harness picked after it, then Orca by hand: narrowed', async () => {
          const { host, settle } = await pickedOffTab()
          expect(await list(host)).toEqual(narrowed)
          expect(host.pickApp('harness')).toBe('tabs')
          settle('harness')
          settle('orca')
          expect(await list(host)).toEqual(narrowed)
        })

        it.each([
          ['Harness picked after it', (host: DaemonCableHost) => host.pickApp('harness')],
          ["a Harness agent's notice opened after it", (host: DaemonCableHost) => host.pickApp('harness', 'notice')],
        ])('%s, then the window closed: narrowed', async (_what, turn) => {
          const { host } = await pickedOffTab()
          expect(await list(host)).toEqual(narrowed)
          expect(turn(host)).toBe('tabs')
          host.setSwarms(null)
          expect(await list(host)).toEqual(narrowed)
        })
      })
    })
  })

  describe('with the window closed, the Harness ring keeps the last tab (#4860, decision 3)', () => {
    /** h1 and h2 live; one read before the window opens feeds Harness's agents. `drop` ends one. */
    async function harnessHost(): Promise<{ host: DaemonCableHost; drop: (id: string) => void }> {
      let live = sessions()
      const host = setup(five(), { sessions: () => live })
      await host.listAgentSnapshot({ apps: true })
      return { host, drop: (id) => { live = live.filter((s) => s.agentId !== id) } }
    }
    /** The last window goes as localWsServer's cleanup tells it: its panes, then its swarms. */
    function close(host: DaemonCableHost): void {
      host.setDesk([])
      host.setSwarms(null)
    }
    /** The window closes on a tab that holds these panes, and Harness is picked on the dial. */
    function closedOn(host: DaemonCableHost, agentIds: string[]): void {
      onTab(host, agentIds)
      close(host)
      expect(host.pickApp('harness')).toBe('switched')
    }

    it('the last tab\'s live agents, and its card counts them', async () => {
      const { host } = await harnessHost()
      closedOn(host, ['h2'])
      const read = await host.listAgentSnapshot({ apps: true })
      expect(ids(read)).toEqual(['h2'])
      expect(read.total).toBe(1)
      // Decision 7: the card counts what a swipe moves through.
      expect(read.apps?.apps.find((a) => a.id === 'harness')?.count).toBe(1)
    })

    it('none of the last tab live: every Harness agent, as before', async () => {
      const { host, drop } = await harnessHost()
      closedOn(host, ['h2'])
      drop('h2')
      const read = await host.listAgentSnapshot({ apps: true })
      expect(ids(read)).toEqual(['h1'])
      expect(read.total).toBe(1)
    })

    it('no tab ever shown: every Harness agent, as before', async () => {
      const { host } = await harnessHost()
      expect(host.pickApp('harness')).toBe('switched')
      expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['h1', 'h2'])
    })

    it('the tab active when the window closed', async () => {
      const { host } = await harnessHost()
      host.setSwarms({ active: 't2', tiles: [], swarms: [
        { id: 't1', name: 'One', agentIds: ['h1'], panes: 1 },
        { id: 't2', name: 'Two', agentIds: ['h2'], panes: 1 },
      ] })
      close(host)
      expect(host.pickApp('harness')).toBe('switched')
      expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['h2'])
    })

    it('a window that opens again lists its own tab; closed, its last tab replaces the first', async () => {
      const { host } = await harnessHost()
      closedOn(host, ['h2'])
      expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['h2'])
      // While a window is open the last tab is never read.
      onTab(host, ['h1'], 't2')
      const open = await host.listAgentSnapshot({ apps: true })
      expect(open.tab).toBe('t2')
      expect(ids(open)).toEqual(['h1'])
      close(host)
      const closed = await host.listAgentSnapshot({ apps: true })
      expect(closed.apps?.shown).toBe('harness')
      expect(ids(closed)).toEqual(['h1'])
    })

    it('the single ring of a dial that does not say appFilter is as before', async () => {
      const { host } = await harnessHost()
      const before = ids(await host.listAgentSnapshot())
      onTab(host, ['h2'])
      close(host)
      expect(ids(await host.listAgentSnapshot())).toEqual(before)
    })
  })

  it('a pick switches the list and holds through a count change', async () => {
    const agents = five()
    const appSwitched = vi.fn()
    const host = setup(agents, { appSwitched })
    expect(await shown(host)).toBe('ghostty')
    expect(host.pickApp('vscode')).toBe('switched')
    const picked = await host.listAgentSnapshot({ apps: true })
    expect(picked).toMatchObject({ total: 2, apps: { shown: 'vscode' } })
    expect(ids(picked)).toEqual(['v1', 'v2'])
    agents.push(agent('g4', 'ghostty'), agent('g5', 'ghostty'))
    expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['v1', 'v2'])
    expect(appSwitched.mock.calls).toEqual([['pick']])
  })

  it('a pick of an app with no agents is ignored', async () => {
    const appSwitched = vi.fn()
    const host = setup(five(), { appSwitched })
    expect(await shown(host)).toBe('ghostty')
    expect(host.pickApp('cursor')).toBe('ignored')
    expect(await shown(host)).toBe('ghostty')
    expect(appSwitched).not.toHaveBeenCalled()
  })

  it('the app in front is shown 1 s later; appSwitched hears front once', async () => {
    const settles: Array<{ ms: number; run: () => void }> = []
    const appSwitched = vi.fn()
    const host = setup(five(), { appSwitched, appTimer: (ms, run) => { settles.push({ ms, run }); return () => {} } })
    expect(await shown(host)).toBe('ghostty')
    host.front('vscode')
    expect(settles.map((s) => s.ms)).toEqual([FRONT_SETTLE_MS])
    expect(await shown(host)).toBe('ghostty')
    settles[0].run()
    const after = await host.listAgentSnapshot({ apps: true })
    expect(after).toMatchObject({ total: 2, apps: { shown: 'vscode' } })
    expect(ids(after)).toEqual(['v1', 'v2'])
    expect(appSwitched.mock.calls).toEqual([['front']])
  })

  it('an app that settled in front with no agents is shown once its first agent starts there', async () => {
    const agents = [agent('g1', 'ghostty'), agent('g2', 'ghostty'), agent('g3', 'ghostty')]
    const settles: Array<() => void> = []
    const appSwitched = vi.fn()
    const host = setup(agents, { appSwitched, appTimer: (_ms, run) => { settles.push(run); return () => {} } })
    expect(await shown(host)).toBe('ghostty')
    host.front('vscode')
    settles[0]()
    expect(await shown(host)).toBe('ghostty')
    agents.push(agent('v1', 'vscode'))
    const after = await host.listAgentSnapshot({ apps: true })
    expect(after).toMatchObject({ total: 1, apps: { shown: 'vscode' } })
    expect(ids(after)).toEqual(['v1'])
    expect(appSwitched.mock.calls).toEqual([['front']])
  })

  it('settledApp is undefined until an app settles in front, then that app', () => {
    const settles: Array<() => void> = []
    const host = setup(five(), { appTimer: (_ms, run) => { settles.push(run); return () => {} } })
    expect(host.settledApp()).toBeUndefined()
    host.front('orca')
    expect(host.settledApp()).toBeUndefined()
    settles[0]()
    expect(host.settledApp()).toBe('orca')
  })

  it('a pick on the dial changes the shown app and not the settled one', async () => {
    const settles: Array<() => void> = []
    const host = setup([...five(), agent('o1', 'orca')], { appTimer: (_ms, run) => { settles.push(run); return () => {} } })
    expect(await shown(host)).toBe('ghostty')
    host.front('orca')
    settles[0]()
    expect(await shown(host)).toBe('orca')
    expect(host.pickApp('vscode')).toBe('switched')
    expect(host.settledApp()).toBe('orca')
    expect(await shown(host)).toBe('vscode')
  })

  it('settledApp follows the app in front with a window open too', () => {
    const settles: Array<() => void> = []
    const host = setup(five(), { sessions, appTimer: (_ms, run) => { settles.push(run); return () => {} } })
    onTab(host, ['h1'])
    host.front('vscode')
    settles[0]()
    expect(host.settledApp()).toBe('vscode')
  })

  it('appSettled reaches the wiring each time an app settles, after appSwitched, with a window open too', async () => {
    const settles: Array<() => void> = []
    const told: string[] = []
    const host = setup(five(), {
      sessions,
      appSwitched: (cause) => { told.push(cause) },
      appSettled: (app) => { told.push(`settled ${app}`) },
      appTimer: (_ms, run) => { settles.push(run); return () => {} },
    })
    expect(await shown(host)).toBe('ghostty')
    host.front('vscode')
    settles[0]()
    host.front('none')
    settles[1]()
    expect(told).toEqual(['front', 'settled vscode', 'settled none'])
    onTab(host, ['h1'])
    host.front('cursor')
    expect(told).toHaveLength(3)
    settles[2]()
    expect(told.slice(3)).toEqual(['settled cursor'])
  })

  it('latestFront is the app last reported, with a window open too', () => {
    const settles: Array<() => void> = []
    const host = setup(five(), { sessions, appTimer: (_ms, run) => { settles.push(run); return () => {} } })
    expect(host.latestFront()).toBeUndefined()
    host.front('claude')
    expect(host.latestFront()).toBe('claude')
    expect(host.settledApp()).toBeUndefined()
    onTab(host, ['h1'])
    host.front('orca')
    expect(host.latestFront()).toBe('orca')
  })

  it('spoke reaches the wiring', () => {
    const spoke = vi.fn()
    const host = setup(five(), { spoke })
    host.spoke('h1')
    expect(spoke.mock.calls).toEqual([['h1']])
  })

  it('localFollowed reaches the wiring', () => {
    const localFollowed = vi.fn()
    const host = setup(five(), { localFollowed })
    host.localFollowed('prompt', 'moved')
    host.localFollowed('tab', 'no-tile')
    expect(localFollowed.mock.calls).toEqual([['prompt', 'moved'], ['tab', 'no-tile']])
  })

  describe('an agent in tmux or herdr on its terminal app\'s page and the multiplexer\'s (docs/plans/2026-11-26-dial-mux-host-pages-design.md)', () => {
    /** iTerm2 holding a plain agent, one in tmux and one in herdr; tmux's page holds b1 alone. */
    const iterm = (): HostAgent[] => [
      agent('a1', 'iterm'), agent('b1', 'iterm', { nest: 'tmux', host: 'tmux' }), agent('c1', 'iterm', { nest: 'herdr', host: 'herdr' }),
    ]
    /** A host over these agents whose settles run when `settle` says. */
    function settling(agents: HostAgent[]): { host: DaemonCableHost; settle: (app: string) => void } {
      const settles: Array<() => void> = []
      const host = setup(agents, { appTimer: (_ms, run) => { settles.push(run); return () => {} } })
      return { host, settle: (app) => { host.front(app); settles.at(-1)!() } }
    }
    const hosts = (snapshot: { agents: CableAgent[] }): Array<[string, string | undefined]> => snapshot.agents.map((a) => [a.id, a.host])

    it('rows carry the page shown as their host: b1 on iTerm2\'s page host iterm, on tmux\'s host tmux', async () => {
      const host = setup(iterm())
      const onIterm = await host.listAgentSnapshot({ apps: true })
      expect(onIterm.apps?.shown).toBe('iterm')
      expect(hosts(onIterm)).toEqual([['a1', 'iterm'], ['b1', 'iterm'], ['c1', 'iterm']])
      expect(host.pickApp('tmux')).toBe('switched')
      expect(hosts(await host.listAgentSnapshot({ apps: true }))).toEqual([['b1', 'tmux']])
      expect(host.pickApp('herdr')).toBe('switched')
      expect(hosts(await host.listAgentSnapshot({ apps: true }))).toEqual([['c1', 'herdr']])
    })

    it('the single ring and hostOf keep the agent\'s own host', async () => {
      const host = setup(iterm())
      expect(hosts(await host.listAgentSnapshot())).toEqual([['a1', 'iterm'], ['b1', 'tmux'], ['c1', 'herdr']])
      await host.listAgentSnapshot({ apps: true })
      expect(['b1', 'c1'].map((id) => host.hostOf(id))).toEqual(['tmux', 'herdr'])
    })

    it('an app in front holding only tmux clients shows its page', async () => {
      const { host, settle } = settling([agent('b1', 'iterm', { nest: 'tmux', host: 'tmux' }), agent('g1', 'ghostty'), agent('g2', 'ghostty')])
      expect(await shown(host)).toBe('ghostty')
      settle('iterm')
      const read = await host.listAgentSnapshot({ apps: true })
      expect(read.apps?.shown).toBe('iterm')
      expect(hosts(read)).toEqual([['b1', 'iterm']])
    })

    // The app the opener brings for the dial settles a second later (spec §6).
    it('dialBrings tells the filter: the settle of the app the dial brought keeps tmux\'s page and tells appDialFront; the person\'s next settle turns it', async () => {
      const settles: Array<() => void> = []
      const appDialFront = vi.fn()
      const host = setup([...iterm(), agent('g1', 'ghostty')], { appDialFront, appTimer: (_ms, run) => { settles.push(run); return () => {} } })
      const settle = (app: string) => { host.front(app); settles.at(-1)!() }
      expect(host.pickApp('tmux')).toBe('switched')
      host.dialBrings()
      settle('iterm')
      expect(appDialFront).toHaveBeenCalledTimes(1)
      expect(await shown(host)).toBe('tmux')
      settle('ghostty')
      expect(appDialFront).toHaveBeenCalledTimes(1)
      expect(await shown(host)).toBe('ghostty')
    })

    // On the window's tab the dial shows no page to keep: the app it brought is the person's front there.
    it('dialBrings on the window\'s tab keeps no page: the settle of the app it brought turns the view to that app\'s ring', async () => {
      const settles: Array<() => void> = []
      const appDialFront = vi.fn()
      const host = setup([...iterm(), agent('g1', 'ghostty')], { appDialFront, appTimer: (_ms, run) => { settles.push(run); return () => {} } })
      expect(host.pickApp('tmux')).toBe('switched')
      onTab(host, [])
      host.dialBrings()
      host.front('iterm')
      settles.at(-1)!()
      expect(appDialFront).not.toHaveBeenCalled()
      expect(await shown(host)).toBe('iterm')
    })

    describe('the page a tap keeps, and a row\'s host (docs/plans/2026-11-30-pro-app-swipe-design.md §1, §3)', () => {
      /** iTerm2's three and, with no app of their own, herdr's row and a detached tmux agent. */
      const nested = (): HostAgent[] => [...iterm(), agent('r1', 'herdr'), agent('d1', 'terminal', { nest: 'tmux', host: 'tmux' })]
      const KEPT: Array<[string, Record<string, string>]> = [
        ['tmux', { a1: 'iterm', b1: 'tmux', c1: 'iterm', r1: 'herdr', d1: 'tmux' }],
        ['herdr', { a1: 'iterm', b1: 'iterm', c1: 'herdr', r1: 'herdr', d1: 'tmux' }],
        ['iterm', { a1: 'iterm', b1: 'iterm', c1: 'iterm', r1: 'herdr', d1: 'tmux' }],
      ]

      it.each(KEPT)('a tap keeps the page shown when it lists the agent: %s', async (page, pages) => {
        const appSwitched = vi.fn()
        const host = setup(nested(), { appSwitched })
        host.pickApp(page)
        expect(await shown(host)).toBe(page)
        expect(Object.fromEntries(Object.keys(pages).map((id) => [id, host.appOf(id)]))).toEqual(pages)
        appSwitched.mockClear()
        for (const [id, at] of Object.entries(pages)) {
          if (at !== page) continue
          expect(host.pickApp(host.appOf(id)!, 'notice')).toBe('same')
          expect(await shown(host)).toBe(page)
        }
        expect(appSwitched).not.toHaveBeenCalled()
      })

      it('with a window open on an app\'s ring the same, and undefined on its tab', async () => {
        const [, pages] = KEPT[0]
        const host = setup(nested(), { sessions })
        await host.listAgentSnapshot({ apps: true })
        onTab(host, ['h1'])
        const asked = () => Object.fromEntries(Object.keys(pages).map((id) => [id, host.appOf(id, { apps: true })]))
        const none = Object.fromEntries(Object.keys(pages).map((id) => [id, undefined]))
        expect(asked()).toEqual(none)
        expect(host.pickApp('tmux')).toBe('switched')
        expect(asked()).toEqual(pages)
        expect(host.pickApp(host.appOf('b1', { apps: true })!, 'notice')).toBe('same')
        expect(await shown(host)).toBe('tmux')
        expect(host.pickApp('harness')).toBe('tabs')
        expect(asked()).toEqual(none)
      })

      it('a tap on tmux\'s page holds it through the settle of the app the tap brings', async () => {
        const settles: Array<() => void> = []
        const appDialFront = vi.fn()
        const host = setup([...iterm(), agent('g1', 'ghostty')], { appDialFront, appTimer: (_ms, run) => { settles.push(run); return () => {} } })
        const settle = (app: string) => { host.front(app); settles.at(-1)!() }
        host.pickApp('tmux')
        expect(host.appOf('b1')).toBe('tmux')
        expect(host.pickApp(host.appOf('b1')!, 'notice')).toBe('same')
        host.dialBrings()
        settle('iterm')
        expect(await shown(host)).toBe('tmux')
        expect(appDialFront).toHaveBeenCalledTimes(1)
        settle('ghostty')
        expect(await shown(host)).toBe('ghostty')
      })

      it('an agent that left the page shown since the last list: its first page, and a tap turns to it', async () => {
        const agents = nested()
        const host = setup(agents)
        host.pickApp('tmux')
        expect(await shown(host)).toBe('tmux')
        agents[1] = agent('b1', 'ghostty')
        expect(host.appOf('b1')).toBe('ghostty')
        expect(host.pickApp('ghostty', 'notice')).toBe('switched')
      })

      it('before any list was read, with no page shown: its first page', () => {
        expect(setup(nested()).appOf('b1')).toBe('iterm')
      })

      it('every row of an app\'s ring names the page shown; the single ring keeps each agent\'s own host', async () => {
        const host = setup([...nested(), agent('z1', 'iterm', { host: 'zellij' }), agent('u1', 'vscode', { host: 'terminal' })])
        const rows = async (page: string) => {
          host.pickApp(page)
          return Object.fromEntries(hosts(await host.listAgentSnapshot({ apps: true })))
        }
        expect(await rows('iterm')).toEqual({ a1: 'iterm', b1: 'iterm', c1: 'iterm', z1: 'iterm' })
        expect(await rows('vscode')).toEqual({ u1: 'vscode' })
        expect(await rows('tmux')).toEqual({ b1: 'tmux', d1: 'tmux' })
        expect(await rows('herdr')).toEqual({ c1: 'herdr', r1: 'herdr' })
        expect(Object.fromEntries(hosts(await host.listAgentSnapshot())))
          .toEqual({ a1: 'iterm', b1: 'tmux', c1: 'herdr', r1: 'herdr', d1: 'tmux', z1: 'zellij', u1: 'terminal' })
        expect(['z1', 'u1'].map((id) => host.hostOf(id))).toEqual(['zellij', 'terminal'])
      })
    })

    it('Orca\'s scope ring keeps tmux in Orca, its row on Orca\'s page', async () => {
      const { host, settle } = settling([agent('o1', 'orca'), agent('o2', 'orca', { nest: 'tmux', host: 'tmux' }), agent('g1', 'ghostty')])
      settle('orca')
      host.setScope('orca', { inScope: () => true })
      const read = await host.listAgentSnapshot({ apps: true })
      expect(read.apps?.shown).toBe('orca')
      expect(hosts(read)).toEqual([['o1', 'orca'], ['o2', 'orca']])
    })

    describe('a rest on tmux\'s or herdr\'s page brings the agent\'s app (spec §4)', () => {
      const CAN_OPEN = { status: true, voice: false, focus: true, answer: false }
      /** iTerm2 holding a1 and, in tmux, b1 and b2. */
      const tmuxed = (): HostAgent[] => [
        agent('a1', 'iterm'), agent('b1', 'iterm', { nest: 'tmux', host: 'tmux' }), agent('b2', 'iterm', { nest: 'tmux', host: 'tmux' }),
      ]
      /** A source whose agents' app is behind (no pane to show) and which can open them; its opens record their `latest`. */
      function paged(agents: HostAgent[], more: HostSource[] = []) {
        const swiped = vi.fn()
        const tapped = vi.fn()
        const appBrought = vi.fn()
        const appPickBrought = vi.fn()
        const host = new DaemonCableHost(wiring({ sessions: () => [], swiped, tapped, appBrought, appPickBrought }), fleetOf([]))
        const latests: Array<() => boolean> = []
        const focus = vi.fn(async (_agent: HostAgent, latest: () => boolean): Promise<boolean | 'superseded'> => { latests.push(latest); return true })
        const hasPane = vi.fn((_agent: HostAgent) => false)
        const showPane = vi.fn(async (_agent: HostAgent): Promise<PaneSwitch | 'superseded'> => 'ok')
        const capabilities = vi.fn((_agent: HostAgent) => CAN_OPEN)
        host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => agents, capabilities, focus, hasPane, showPane }, ...more]))
        return { host, swiped, tapped, appBrought, appPickBrought, latests, focus, hasPane, showPane, capabilities }
      }

      it('swipeSwitches on tmux\'s page: true for an agent there whose app is behind and can be opened; false for one off the page, one no source opens, a dial without appFilter; on iTerm2\'s page as today', () => {
        const { host, hasPane, capabilities } = paged(tmuxed())
        host.pickApp('tmux')
        expect(host.swipeSwitches('b1', { apps: true })).toBe(true)
        expect(host.swipeSwitches('a1', { apps: true })).toBe(false)
        expect(host.swipeSwitches('b1')).toBe(false)
        expect(host.swipeSwitches('b1', { apps: false })).toBe(false)
        capabilities.mockReturnValue({ ...CAN_OPEN, focus: false })
        expect(host.swipeSwitches('b1', { apps: true })).toBe(false)
        capabilities.mockReturnValue(CAN_OPEN)
        host.pickApp('iterm')
        expect(host.swipeSwitches('b1', { apps: true })).toBe(false)
        hasPane.mockReturnValue(true)
        expect(host.swipeSwitches('b1', { apps: true })).toBe(true)
      })

      it('swipeSwitches on the window\'s tab answers as today; on tmux\'s page picked off the tab, as on tmux\'s page', () => {
        const { host } = paged(tmuxed())
        host.pickApp('tmux')
        onTab(host, ['r1'])
        expect(host.swipeSwitches('b1', { apps: true })).toBe(false)
        expect(host.pickApp('tmux')).toBe('switched')
        expect(host.swipeSwitches('b1', { apps: true })).toBe(true)
      })

      it('a rest on tmux\'s page with its app behind opens the agent through its source\'s focus, counts no tap, and tells opened', async () => {
        const { host, swiped, tapped, latests, focus, showPane } = paged(tmuxed())
        // A tap still opening a1: a rest's open is no tap (never openAgent), so that tap stays the latest.
        void host.openAgent('a1')
        host.pickApp('tmux')
        host.swipeEnded('b1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('opened'))
        expect(focus.mock.calls.map(([a]) => a.id)).toEqual(['a1', 'b1'])
        expect(latests.map((latest) => latest())).toEqual([true, true])
        expect(tapped.mock.calls).toEqual([['a1', undefined]])
        expect(showPane).not.toHaveBeenCalled()
      })

      it('a rest on tmux\'s page with its app in front shows its pane, as today', async () => {
        const { host, swiped, focus, hasPane, showPane } = paged(tmuxed())
        hasPane.mockReturnValue(true)
        host.front('iterm')
        host.pickApp('tmux')
        host.swipeEnded('b1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('ok'))
        expect(showPane.mock.calls.map(([a]) => a.id)).toEqual(['b1'])
        expect(focus).not.toHaveBeenCalled()
      })

      // A tab app's watch selects a tab behind too, so a pane its source can show says nothing of the app in front.
      it('a rest on tmux\'s page with another app in front opens the agent, even with a pane its source could show', async () => {
        const { host, swiped, focus, hasPane, showPane } = paged(tmuxed())
        hasPane.mockReturnValue(true)
        host.front('ghostty')
        host.pickApp('tmux')
        host.swipeEnded('b1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('opened'))
        expect(focus.mock.calls.map(([a]) => a.id)).toEqual(['b1'])
        expect(showPane).not.toHaveBeenCalled()
      })

      it('a later rest supersedes an open still reading: the first open\'s latest turns false and it tells superseded', async () => {
        const { host, swiped, latests, focus } = paged(tmuxed())
        let read!: () => void
        const reading = new Promise<void>((resolve) => { read = resolve })
        // The source reads the client afresh before it acts, and asks then whether its open is still the latest.
        focus.mockImplementation(async (_agent, latest) => { latests.push(latest); await reading; return latest() ? true : 'superseded' })
        host.pickApp('tmux')
        host.swipeEnded('b1', 'rest', { apps: true })
        expect(latests.map((latest) => latest())).toEqual([true])
        host.swipeEnded('b2', 'rest', { apps: true })
        expect(latests.map((latest) => latest())).toEqual([false, true])
        read()
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledTimes(2))
        expect(swiped.mock.calls).toEqual([['superseded'], ['opened']])
      })

      // A later rest or pick wins (spec §4): a rest that shows a pane, its app in front, and a tap are later too.
      it('a later rest that shows a pane supersedes a rest\'s open still reading', async () => {
        const { host, swiped, latests, focus, hasPane, showPane } = paged(tmuxed())
        let read!: () => void
        const reading = new Promise<void>((resolve) => { read = resolve })
        focus.mockImplementation(async (_agent, latest) => { latests.push(latest); await reading; return latest() ? true : 'superseded' })
        host.front('iterm')
        host.pickApp('tmux')
        host.swipeEnded('b1', 'rest', { apps: true })
        hasPane.mockReturnValue(true)
        host.swipeEnded('b2', 'rest', { apps: true })
        expect(showPane.mock.calls.map(([a]) => a.id)).toEqual(['b2'])
        expect(latests.map((latest) => latest())).toEqual([false])
        read()
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledTimes(2))
        expect(swiped.mock.calls).toEqual([['ok'], ['superseded']])
      })

      it('a tap supersedes a rest\'s open still reading', async () => {
        const { host, swiped, latests, focus } = paged(tmuxed())
        let read!: () => void
        const reading = new Promise<void>((resolve) => { read = resolve })
        focus.mockImplementation(async (_agent, latest) => { latests.push(latest); await reading; return latest() ? true : 'superseded' })
        host.pickApp('tmux')
        host.swipeEnded('b1', 'rest', { apps: true })
        const tapping = host.openAgent('b2')
        expect(latests.map((latest) => latest())).toEqual([false, true])
        read()
        await tapping
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('superseded'))
      })

      // PM decision 5 (docs/plans/2026-11-26-dial-mux-host-pages-plan.md): a tap, a rest or a pick on an agent whose open
      // still runs joins it and answers its outcome, running nothing more (the source's fresh read, placed tab and raise).
      describe('an open of an agent still running is joined', () => {
        /** paged() over tmuxed(), each open of the source reading until `read`, then still the open asked for if any of
         *  those who asked for it is still the latest. */
        function reading() {
          const p = paged(tmuxed())
          let read!: () => void
          const held = new Promise<void>((resolve) => { read = resolve })
          p.focus.mockImplementation(async (_agent, latest) => { p.latests.push(latest); await held; return latest() ? true : 'superseded' })
          return { ...p, read }
        }

        it('a tap while a rest\'s open of the same agent is reading joins it: one open, and both answer its outcome', async () => {
          const { host, swiped, focus, read } = reading()
          host.pickApp('tmux')
          host.swipeEnded('b1', 'rest', { apps: true })
          const tapping = host.openAgent('b1')
          expect(focus).toHaveBeenCalledTimes(1)
          read()
          expect(await tapping).toBeUndefined()
          await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('opened'))
          expect(focus).toHaveBeenCalledTimes(1)
        })

        it('a rest or a pick while a tap\'s open of the same agent is reading joins it: one open, and each answers its outcome', async () => {
          const { host, swiped, appPickBrought, focus, read } = reading()
          host.pickApp('tmux')
          const tapping = host.openAgent('b1')
          host.swipeEnded('b1', 'rest', { apps: true })
          host.pickLanded('tmux', 'b1')
          expect(focus).toHaveBeenCalledTimes(1)
          read()
          expect(await tapping).toBeUndefined()
          await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('opened'))
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledWith('ok'))
          expect(focus).toHaveBeenCalledTimes(1)
        })

        it('two taps in a row run one open and both answer its outcome; once it ended, the next tap runs its own', async () => {
          const { host, focus, read } = reading()
          const taps = [host.openAgent('b1'), host.openAgent('b1')]
          expect(focus).toHaveBeenCalledTimes(1)
          read()
          expect(await Promise.all(taps)).toEqual([undefined, undefined])
          expect(await host.openAgent('b1')).toBeUndefined()
          expect(focus).toHaveBeenCalledTimes(2)
        })
      })

      it('an open that did not bring the agent, or failed, tells failed', async () => {
        const { host, swiped, focus } = paged(tmuxed())
        host.pickApp('tmux')
        focus.mockResolvedValueOnce(false)
        host.swipeEnded('b1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledTimes(1))
        focus.mockRejectedValueOnce(new Error('osascript failed'))
        host.swipeEnded('b1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledTimes(2))
        expect(swiped.mock.calls).toEqual([['failed'], ['failed']])
        expect(focus).toHaveBeenCalledTimes(2)
      })

      it('a rest with its app behind on iTerm2\'s page, on the window\'s tab, or of a dial without appFilter opens nothing, as today', async () => {
        const { host, swiped, focus } = paged(tmuxed())
        host.pickApp('tmux')
        host.swipeEnded('b1', 'rest')
        host.pickApp('iterm')
        host.swipeEnded('b1', 'rest', { apps: true })
        const tab = paged(tmuxed())
        tab.host.pickApp('tmux')
        onTab(tab.host, ['r1'])
        tab.host.swipeEnded('b1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledTimes(2))
        await vi.waitFor(() => expect(tab.swiped).toHaveBeenCalledTimes(1))
        expect([...swiped.mock.calls, ...tab.swiped.mock.calls]).toEqual([['failed'], ['failed'], ['failed']])
        expect(focus).not.toHaveBeenCalled()
        expect(tab.focus).not.toHaveBeenCalled()
      })

      it('an agent gone before the rest tells failed, and nothing is opened', async () => {
        const agents = tmuxed()
        const { host, swiped, focus } = paged(agents)
        host.pickApp('tmux')
        expect(host.swipeSwitches('b1', { apps: true })).toBe(true)
        agents.splice(1, 1)
        host.swipeEnded('b1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('failed'))
        expect(focus).not.toHaveBeenCalled()
      })

      // No app came forward: `opened` counts only a rest that brought one.
      it('a rest on a detached tmux agent, or on herdr\'s own row, runs its source\'s focus, which focuses its pane alone, and tells ok', async () => {
        const detached = agent('t1', 'tmux', { nest: 'tmux' })
        const herdrFocus = vi.fn(async () => true)
        const own: HostSource = { id: 'herdr', list: () => [agent('r1', 'herdr')], capabilities: () => CAN_OPEN, focus: herdrFocus }
        const { host, swiped, focus, showPane } = paged([detached], [own])
        host.pickApp('tmux')
        expect(host.swipeSwitches('t1', { apps: true })).toBe(true)
        host.swipeEnded('t1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledTimes(1))
        host.pickApp('herdr')
        host.swipeEnded('r1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledTimes(2))
        expect(swiped.mock.calls).toEqual([['ok'], ['ok']])
        expect(focus).toHaveBeenCalledWith(detached, expect.any(Function))
        expect(herdrFocus).toHaveBeenCalledTimes(1)
        expect(showPane).not.toHaveBeenCalled()
      })

      it('a Herdr.app terminal on herdr\'s page: with Herdr in front a rest switches its terminal, behind it opens it', async () => {
        const terminal = agent('h1', 'herdr')
        const { host, swiped, focus, hasPane, showPane } = paged([terminal, agent('c1', 'iterm', { nest: 'herdr', host: 'herdr' })])
        host.pickApp('herdr')
        hasPane.mockReturnValue(true)
        host.front('herdr')
        host.swipeEnded('h1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('ok'))
        expect(showPane).toHaveBeenCalledWith(terminal, undefined)
        expect(focus).not.toHaveBeenCalled()
        hasPane.mockReturnValue(false)
        host.front('ghostty')
        host.swipeEnded('h1', 'rest', { apps: true })
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('opened'))
        expect(focus).toHaveBeenCalledWith(terminal, expect.any(Function))
      })

      describe('a pick of tmux\'s or herdr\'s page brings the landed agent\'s app (spec §5)', () => {
        const opened = (focus: ReturnType<typeof paged>['focus']) => focus.mock.calls.map(([a]) => a.id)
        const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
        /** herdr's own rows that no hook or scan placed: they have no client app. */
        const herdrOwn = (agents: HostAgent[]): HostSource => ({ id: 'herdr', list: () => agents,
          capabilities: () => CAN_OPEN, focus: async () => true })

        it('a pick of tmux or herdr tells no appBrought; a pick of iTerm2 still does', () => {
          const { host, appBrought } = paged([...tmuxed(), agent('c1', 'iterm', { nest: 'herdr', host: 'herdr' })])
          expect([host.pickApp('tmux'), host.pickApp('herdr'), host.pickApp('iterm')]).toEqual(['switched', 'switched', 'switched'])
          expect(appBrought.mock.calls).toEqual([['iterm']])
        })

        it('pickLanded opens the landed agent through its source\'s focus, also with its app in front, and tells appPickBrought ok', async () => {
          const { host, appPickBrought, focus, hasPane, showPane, tapped } = paged(tmuxed())
          hasPane.mockReturnValue(true)
          host.pickApp('tmux')
          host.pickLanded('tmux', 'b2')
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledWith('ok'))
          expect(opened(focus)).toEqual(['b2'])
          expect(showPane).not.toHaveBeenCalled()
          expect(tapped).not.toHaveBeenCalled()
        })

        it('an open that did not bring the landed agent, or failed, tells appPickBrought failed', async () => {
          const { host, appPickBrought, focus } = paged(tmuxed())
          host.pickApp('tmux')
          focus.mockResolvedValueOnce(false)
          host.pickLanded('tmux', 'b1')
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledTimes(1))
          focus.mockRejectedValueOnce(new Error('osascript failed'))
          host.pickLanded('tmux', 'b1')
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledTimes(2))
          expect(appPickBrought.mock.calls).toEqual([['failed'], ['failed']])
        })

        it('a landed agent with no client app, off the page, or none: the page\'s agent heard from last with one is opened', async () => {
          const { host, appPickBrought, focus } = paged([
            agent('a1', 'iterm', { lastActivityAt: 30 }),
            agent('b1', 'iterm', { nest: 'tmux', host: 'tmux', lastActivityAt: 5 }),
            agent('b2', 'iterm', { nest: 'tmux', host: 'tmux', lastActivityAt: 9 }),
            agent('t1', 'tmux', { nest: 'tmux', lastActivityAt: 20 }),
          ])
          host.pickApp('tmux')
          // Each once the one before ended: a pick while the agent's open runs joins it.
          for (const [n, landed] of ['t1', 'a1', 'gone', undefined].entries()) {
            host.pickLanded('tmux', landed)
            await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledTimes(n + 1))
          }
          expect(opened(focus)).toEqual(['b2', 'b2', 'b2', 'b2'])
        })

        // An ended agent stays listed 10 s after its end, heard from last: no source opens it.
        it('an agent its source cannot open is never the one opened, landed on or heard from last', async () => {
          const { host, appPickBrought, focus, capabilities } = paged([
            agent('b1', 'iterm', { nest: 'tmux', host: 'tmux', lastActivityAt: 5 }),
            agent('b2', 'iterm', { nest: 'tmux', host: 'tmux', lastActivityAt: 9 }),
          ])
          capabilities.mockImplementation((a) => a.id === 'b2' ? { ...CAN_OPEN, focus: false } : CAN_OPEN)
          host.pickApp('tmux')
          host.pickLanded('tmux', 'b2')
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledTimes(1))
          host.pickLanded('tmux', undefined)
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledTimes(2))
          expect(opened(focus)).toEqual(['b1', 'b1'])
        })

        it('herdr\'s own row landed on: the page\'s agent heard from last with a client app is opened', async () => {
          const { host, appPickBrought, focus } = paged([
            agent('c1', 'iterm', { nest: 'herdr', host: 'herdr', lastActivityAt: 3 }),
          ], [herdrOwn([agent('r1', 'herdr', { lastActivityAt: 50 })])])
          host.pickApp('herdr')
          host.pickLanded('herdr', 'r1')
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledWith('ok'))
          expect(opened(focus)).toEqual(['c1'])
        })

        it('no agent there with a client app: nothing is opened, and appPickBrought tells none', async () => {
          const { host, appPickBrought, focus } = paged([agent('t1', 'tmux', { nest: 'tmux' }), agent('a1', 'iterm')],
            [herdrOwn([agent('r1', 'herdr')])])
          host.pickApp('tmux')
          host.pickLanded('tmux', 't1')
          host.pickApp('herdr')
          host.pickLanded('herdr', 'r1')
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledTimes(2))
          expect(appPickBrought.mock.calls).toEqual([['none'], ['none']])
          expect(focus).not.toHaveBeenCalled()
        })

        it('a later pick or rest supersedes a pick\'s open still reading, and nothing is told for it', async () => {
          const { host, appPickBrought, swiped, latests, focus } = paged([...tmuxed(), agent('b3', 'iterm', { nest: 'tmux', host: 'tmux' })])
          let read!: () => void
          const reading = new Promise<void>((resolve) => { read = resolve })
          focus.mockImplementation(async (_agent, latest) => { latests.push(latest); await reading; return latest() ? true : 'superseded' })
          host.pickApp('tmux')
          host.pickLanded('tmux', 'b1')
          host.pickLanded('tmux', 'b2')
          host.swipeEnded('b3', 'rest', { apps: true })
          expect(latests.map((latest) => latest())).toEqual([false, false, true])
          read()
          await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('opened'))
          await settle()
          expect(appPickBrought).not.toHaveBeenCalled()
        })

        it('a pick of iTerm2\'s page supersedes a pick of tmux\'s open still reading', async () => {
          const { host, appPickBrought, latests, focus } = paged(tmuxed())
          let read!: () => void
          const reading = new Promise<void>((resolve) => { read = resolve })
          focus.mockImplementation(async (_agent, latest) => { latests.push(latest); await reading; return latest() ? true : 'superseded' })
          host.pickApp('tmux')
          host.pickLanded('tmux', 'b1')
          host.pickApp('iterm')
          expect(latests.map((latest) => latest())).toEqual([false])
          read()
          await settle()
          expect(appPickBrought).not.toHaveBeenCalled()
        })

        it('a pick supersedes a rest\'s open still reading: the rest tells superseded', async () => {
          const { host, appPickBrought, swiped, latests, focus } = paged(tmuxed())
          let read!: () => void
          const reading = new Promise<void>((resolve) => { read = resolve })
          focus.mockImplementation(async (_agent, latest) => { latests.push(latest); await reading; return latest() ? true : 'superseded' })
          host.pickApp('tmux')
          host.swipeEnded('b1', 'rest', { apps: true })
          host.pickLanded('tmux', 'b2')
          expect(latests.map((latest) => latest())).toEqual([false, true])
          read()
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledWith('ok'))
          await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('superseded'))
        })

        it('pickLanded of iTerm2\'s page does nothing', async () => {
          const { host, appPickBrought, focus } = paged(tmuxed())
          host.pickApp('tmux')
          host.pickApp('iterm')
          host.pickLanded('iterm', 'a1')
          await settle()
          expect(focus).not.toHaveBeenCalled()
          expect(appPickBrought).not.toHaveBeenCalled()
        })

        it('a pick of herdr landing on a Herdr.app terminal opens it; landing on c, iTerm2\'s', async () => {
          const terminal = agent('h1', 'herdr')
          const { host, appPickBrought, focus } = paged([terminal, agent('c1', 'iterm', { nest: 'herdr', host: 'herdr', lastActivityAt: 9 })])
          host.pickApp('herdr')
          host.pickLanded('herdr', 'h1')
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledTimes(1))
          host.pickLanded('herdr', 'c1')
          await vi.waitFor(() => expect(appPickBrought).toHaveBeenCalledTimes(2))
          expect(opened(focus)).toEqual(['h1', 'c1'])
          expect(appPickBrought.mock.calls).toEqual([['ok'], ['ok']])
        })
      })
    })
  })

  describe('the agent the dial shows (docs/specs/2026-11-16-orca-device-plugin.md)', () => {
    const A = {}
    const B = {}
    const x = { name: 'api', app: 'Orca' }
    const y = { name: 'web', app: 'Harness' }
    const z = { name: 'docs', app: 'Terminal' }

    it('the dial that reported last is the one shown', () => {
      const dialShows = vi.fn()
      const host = setup(five(), { dialShows })
      host.dialShows(A, x, 'x')
      host.dialShows(B, y, 'y')
      expect(dialShows.mock.calls).toEqual([[x], [y]])
    })

    it('a none from another dial is dropped: unplugging one of two does not blank the other\'s agent', () => {
      const dialShows = vi.fn()
      const host = setup(five(), { dialShows })
      host.dialShows(A, x, 'x')
      host.dialShows(B, y, 'y')
      host.dialShows(A, null, null)
      expect(dialShows.mock.calls).toEqual([[x], [y]])
    })

    it('a none from the dial that reported last reaches the wiring, and the other dial\'s next move fills it again', () => {
      const dialShows = vi.fn()
      const host = setup(five(), { dialShows })
      host.dialShows(A, x, 'x')
      host.dialShows(B, y, 'y')
      host.dialShows(B, null, null)
      host.dialShows(A, z, 'z')
      expect(dialShows.mock.calls).toEqual([[x], [y], [null], [z]])
    })

    it('a none with no report kept is not told', () => {
      const dialShows = vi.fn()
      const host = setup(five(), { dialShows })
      host.dialShows(A, null, null)
      expect(dialShows).not.toHaveBeenCalled()
      host.dialShows(B, y, 'y')
      host.dialShows(B, null, null)
      host.dialShows(B, null, null)
      expect(dialShows.mock.calls).toEqual([[y], [null]])
    })

    it('shownAgentId is the agent the dial that moved last shows; none once it shows none; another dial\'s none changes nothing', () => {
      const host = setup(five())
      expect(host.shownAgentId()).toBeUndefined()
      host.dialShows(A, x, 'a1')
      expect(host.shownAgentId()).toBe('a1')
      host.dialShows(B, y, 'b1')
      expect(host.shownAgentId()).toBe('b1')
      host.dialShows(A, null, null)
      expect(host.shownAgentId()).toBe('b1')
      host.dialShows(B, null, null)
      expect(host.shownAgentId()).toBeUndefined()
    })

    it('the wiring still hears a name and an app, and no id', () => {
      const dialShows = vi.fn()
      const host = setup(five(), { dialShows })
      host.dialShows(A, x, 'a1')
      host.dialShows(A, x, 'a2')
      expect(dialShows.mock.calls).toEqual([[x], [x]])
    })
  })

  it('knows an agent outside Harness', () => {
    const host = setup(five())
    expect(host.knows('g1')).toBe(true)
    expect(host.knows('nobody')).toBe(false)
  })

  it('two reads in a row give the same shown app and the same order', async () => {
    const appRandom = vi.fn(() => 0.75)
    const host = setup([agent('g1', 'ghostty'), agent('v1', 'vscode'), agent('g2', 'ghostty'), agent('v2', 'vscode')], { appRandom })
    // A tie, drawn once: the second of the two.
    const first = await host.listAgentSnapshot({ apps: true })
    expect(first.apps?.shown).toBe('vscode')
    expect(await host.listAgentSnapshot({ apps: true })).toEqual(first)
    expect(appRandom).toHaveBeenCalledOnce()
  })

  it('with a window: the tab\'s list as before with the other apps, shown harness; a dial without appFilter gets none', async () => {
    const appSwitched = vi.fn()
    const host = setup(five(), { sessions, appSwitched })
    expect(await shown(host)).toBe('ghostty')
    onTab(host, ['h2'])
    const h2 = { id: 'h2', name: 'h2', engine: 'codex', machineId: 'mine', machine: 'MacbookPro.local' }
    expect(await host.listAgentSnapshot({ apps: true })).toStrictEqual({ tab: 't1', total: 2, agents: [h2], apps: { shown: 'harness', apps: [
      { id: 'ghostty', name: 'Ghostty', count: 3, waiting: 0, working: 0 },
      { id: 'vscode', name: 'VS Code', count: 2, waiting: 0, working: 0 },
    ] } })
    expect(await host.listAgentSnapshot()).toStrictEqual({ tab: 't1', total: 2, agents: [h2] })
    expect(host.pickApp('harness')).toBe('ignored')
    expect(host.pickApp('cursor')).toBe('ignored')
    host.setSwarms(null)
    expect(await shown(host)).toBe('ghostty')
    expect(appSwitched).not.toHaveBeenCalled()
  })

  it('with a window, a dial that lists Harness among its apps (the Pro, #5087) gets its row too, first', async () => {
    const host = setup(five(), { sessions })
    onTab(host, ['h2'])
    const tab = (await host.listAgentSnapshot({ apps: true, withHarness: true })).apps
    expect(tab).toStrictEqual({ shown: 'harness', apps: [
      { id: 'harness', name: 'Tim', count: 1, waiting: 0, working: 0 },
      { id: 'ghostty', name: 'Ghostty', count: 3, waiting: 0, working: 0 },
      { id: 'vscode', name: 'VS Code', count: 2, waiting: 0, working: 0 },
    ] })
    // The round dial's list is unchanged: its firmware draws every row, and on the tab it is in Harness already.
    expect((await host.listAgentSnapshot({ apps: true })).apps?.apps.map((a) => a.id)).toEqual(['ghostty', 'vscode'])
  })

  it('on the tab, Harness\'s row counts the window\'s agents: every tab\'s, once each, another machine\'s too, by their cards', async () => {
    const host = setup(five(), { sessions })
    const remote: CableAgent = { id: 'r1', name: 'r1', engine: 'claude', machineId: 'other', machine: 'Studio' }
    vi.spyOn(host, 'listAgentsFlat').mockResolvedValue([...await host.listAgentsFlat(), remote])
    const harness = async () => (await host.listAgentSnapshot({ apps: true, withHarness: true })).apps?.apps.find((a) => a.id === 'harness')
    // A window of another machine's agent alone: the row is there, for Tabs, which it opens, lists it.
    onTab(host, ['r1'])
    expect(await harness()).toStrictEqual({ id: 'harness', name: 'Tim', count: 1, waiting: 0, working: 0 })
    // Two tabs sharing an agent, and a tile no machine lists: each listed agent once, as the Pets card counts them.
    host.setSwarms({ active: 't1', swarms: [
      { id: 't1', name: 'A', agentIds: ['h2', 'r1'], panes: 2 },
      { id: 't2', name: 'B', agentIds: ['r1', 'gone'], panes: 2 },
    ], tiles: [] })
    host.harness.noteCard('r1', 'question')
    host.harness.noteCard('h2', 'processing')
    expect(await harness()).toStrictEqual({ id: 'harness', name: 'Tim', count: 2, waiting: 1, working: 1 })
  })

  it('on the tab, a window that lists no agent gives the Pro no Harness row, as no app with none is listed', async () => {
    const host = setup(five(), { sessions })
    const ids = async () => (await host.listAgentSnapshot({ apps: true, withHarness: true })).apps?.apps.map((a) => a.id)
    onTab(host, [])
    expect(await ids()).toEqual(['ghostty', 'vscode'])
    onTab(host, ['gone'])
    expect(await ids()).toEqual(['ghostty', 'vscode'])
  })

  it('nineteen other apps and a window agent: the Pro\'s tab apps are Harness and the first fifteen', async () => {
    const others = APP_IDS.filter((app) => app !== 'harness')
    const host = setup(others.map((app) => agent(`a-${app}`, app)), { sessions })
    onTab(host, ['h1'])
    expect((await host.listAgentSnapshot({ apps: true, withHarness: true })).apps?.apps.map((a) => a.id)).toEqual(['harness', ...others.slice(0, 15)])
  })

  // The line at the top of LIVE: All, then a word for each app they have agents in, and a tap there asks the computer nothing.
  describe('for a Pro that holds every agent of every app (`everyApp`)', () => {
    const line = async (host: DaemonCableHost) => (await host.listAgentSnapshot({ everyApp: true })).apps!.apps.map(({ name, count }) => `${name} ${count}`)

    it('the line is Tim and then each app as it came, by its name, each agent counted once: one in tmux in Ghostty is Ghostty\'s', async () => {
      const agents = [...five(), agent('t1', 'ghostty', { nest: 'tmux' }), agent('t2', 'terminal', { nest: 'tmux' }), agent('c1', 'codex', { resting: true })]
      const host = setup(agents, { sessions })
      const all = ['Tim 2', 'Ghostty 4', 'VS Code 2', 'tmux 1', 'Codex 1']
      expect(await line(host)).toEqual(all)
      // The same with a window, whatever its tab holds, and whatever app is in front: nothing of the round dial's page is asked or turned.
      onTab(host, ['h2'])
      expect(await line(host)).toEqual(all)
      expect((await host.listAgentSnapshot({ everyApp: true })).agents.map(({ id }) => id)).toEqual(['h2'])
      // Another gets its first agent: it comes in at its place, and no other moves.
      agents.unshift(agent('o1', 'orca'))
      expect(await line(host)).toEqual([...all, 'Orca 1'])
      // One whose last agent goes is out of it.
      agents.splice(agents.findIndex(({ id }) => id === 'c1'), 1)
      expect(await line(host)).toEqual(['Tim 2', 'Ghostty 4', 'VS Code 2', 'tmux 1', 'Orca 1'])
    })

    it('with one app alone there is nothing to filter, and none is named', async () => {
      expect(await line(setup([], { sessions }))).toEqual([])
      expect(await line(setup([agent('g1', 'ghostty')]))).toEqual([])
      expect(await line(setup([agent('g1', 'ghostty')], { sessions }))).toEqual(['Tim 2', 'Ghostty 1'])
      expect(await line(setup([]))).toEqual([])
    })

    it('it is told again as somebody comes or goes, also one for another, and not as they work', async () => {
      const agents = five(), host = setup(agents, { sessions })
      const said = async () => JSON.stringify((await host.listAgentSnapshot({ everyApp: true })).apps)
      const before = await said()
      agents[0] = agent('g1', 'ghostty', { state: 'working', lastActivityAt: 9 })
      expect(await said()).toBe(before)
      agents[0] = agent('g9', 'ghostty')
      expect(await said()).not.toBe(before)
    })

    it('without a window a row says the same app as the library does, and not the terminal it is nested in', async () => {
      const host = setup([agent('t1', 'ghostty', { nest: 'tmux', host: 'tmux' }), agent('v1', 'vscode')], { sessions })
      const { agents, view } = await host.listAgentSnapshot({ everyApp: true })
      expect([view, agents.map(({ id, host: app }) => [id, app])]).toEqual(['machine', [['h1', 'harness'], ['h2', 'harness'], ['t1', 'ghostty'], ['v1', 'vscode']]])
    })

    it('no more than the Pro keeps, Tim among them', async () => {
      const others = APP_IDS.filter((app) => app !== 'harness')
      const host = setup(others.map((app) => agent(`a-${app}`, app)), { sessions })
      expect((await host.listAgentSnapshot({ everyApp: true })).apps!.apps.map(({ id }) => id)).toEqual(['harness', ...others.slice(0, 15)])
    })

    it('the library has all of them behind everybody of Tim\'s, each with its app, what it may be asked and how it stands', async () => {
      const agents = [agent('g1', 'ghostty', { state: 'working', lastActivityAt: 7_000 }), agent('t1', 'ghostty', { nest: 'tmux', state: 'needs-you' }), agent('c1', 'claude', { name: 'A\u0007 long '.repeat(20), engine: 'claude', state: 'error', resting: true })]
      const host = setup(agents, { sessions })
      const tims = await host.playerLibrary()
      expect(tims.map(({ id }) => id)).toEqual(['h1', 'h2'])
      expect(await host.playerLibrary({ everyApp: true })).toEqual([...tims,
        { id: 'g1', machineId: 'mine', name: 'g1', engine: 'claude', status: 'working', lastActivityAt: 7_000, app: 'ghostty', caps: 's' },
        { id: 't1', machineId: 'mine', name: 't1', engine: 'claude', status: 'question', lastActivityAt: null, app: 'ghostty', caps: 's' },
        { id: 'c1', machineId: 'mine', name: expect.stringMatching(/^A  long A  long .{40,}$/), engine: 'claude', status: 'failed', lastActivityAt: null, app: 'claude', caps: 's' }])
      // As long as the Pro takes one: a longer one had cost the page that it is on.
      expect((await host.playerLibrary({ everyApp: true })).every(({ name }) => Buffer.byteLength(name) <= 95)).toBe(true)
    })

    it('one that has moved into a pane of Tim\'s since, or runs in a shell of his, is Tim\'s and listed once', async () => {
      const host = setup([agent('g1', 'ghostty', { sessionId: 's-h1' }), agent('g2', 'ghostty', { sessionId: 's-g2' }), agent('x1', 'harness')], { sessions })
      expect(await line(host)).toEqual(['Tim 3', 'Ghostty 1'])
      expect((await host.playerLibrary({ everyApp: true })).map(({ id, app }) => [id, app])).toEqual([['h1', undefined], ['h2', undefined], ['g2', 'ghostty'], ['x1', undefined]])
    })

    it('of very many the library has those that were at work last, in the order in which they are listed', async () => {
      const host = setup(Array.from({ length: OUTSIDE_MAX + 6 }, (_, i) => agent(`o${i}`, 'orca', { lastActivityAt: i === 2 ? 0 : 1_000 + (i * 7) % 97 })))
      const rows = await host.playerLibrary({ everyApp: true })
      expect(rows).toHaveLength(OUTSIDE_MAX)
      const at = rows.map(({ id }) => Number(id.slice(1)))
      expect(at).toEqual([...at].sort((a, b) => a - b))
      expect(at).not.toContain(2)
      const least = Math.min(...rows.map(({ lastActivityAt }) => lastActivityAt!))
      expect(Array.from({ length: OUTSIDE_MAX + 6 }, (_, i) => i).filter((i) => !at.includes(i) && i !== 2).every((i) => 1_000 + (i * 7) % 97 <= least)).toBe(true)
    })
  })

  it('on the tab the list of apps switches no filter', async () => {
    const agents = five()
    const appSwitched = vi.fn()
    const host = setup(agents, { sessions, appSwitched })
    expect(await shown(host)).toBe('ghostty')
    onTab(host, ['h1'])
    // The agents of the app the filter shows end: asking the filter would switch it.
    agents.splice(0, agents.length, ...agents.filter((a) => a.app !== 'ghostty'))
    expect((await host.listAgentSnapshot({ apps: true })).apps).toStrictEqual({ shown: 'harness', apps: [
      { id: 'vscode', name: 'VS Code', count: 2, waiting: 0, working: 0 },
    ] })
    expect(appSwitched).not.toHaveBeenCalled()
    expect(host.holdsTab()).toBe(true)
  })

  it('the tab\'s apps count the agents that need the person and those mid-turn', async () => {
    const agents = five()
    agents[1] = agent('g2', 'ghostty', { state: 'working' })
    agents[4] = agent('v2', 'vscode', { state: 'needs-you' })
    const host = setup(agents, { sessions })
    onTab(host, ['h1'])
    const rows = (await host.listAgentSnapshot({ apps: true })).apps?.apps
    expect(rows).toContainEqual({ id: 'ghostty', name: 'Ghostty', count: 3, waiting: 0, working: 1 })
    expect(rows).toContainEqual({ id: 'vscode', name: 'VS Code', count: 2, waiting: 1, working: 0 })
  })

  it('no other app, or no registry: an empty list, shown harness', async () => {
    const host = setup([], { sessions })
    // A read with no window feeds Harness's agents, which the tab's list leaves out.
    await host.listAgentSnapshot({ apps: true })
    onTab(host, ['h1'])
    expect((await host.listAgentSnapshot({ apps: true })).apps).toStrictEqual({ shown: 'harness', apps: [] })
    const bare = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
    onTab(bare, ['h1'])
    expect((await bare.listAgentSnapshot({ apps: true })).apps).toStrictEqual({ shown: 'harness', apps: [] })
  })

  it('nineteen other apps: the tab\'s apps are the first sixteen', async () => {
    const others = APP_IDS.filter((app) => app !== 'harness')
    expect(others).toHaveLength(19)
    const host = setup(others.map((app) => agent(`a-${app}`, app)), { sessions })
    onTab(host, ['h1'])
    expect((await host.listAgentSnapshot({ apps: true })).apps?.apps.map((a) => a.id)).toEqual(others.slice(0, 16))
  })

  it('appOf is the agent\'s page in the machine view, undefined on the window\'s tab', async () => {
    const host = setup([agent('g1', 'ghostty'), agent('z1', 'ghostty', { host: 'zellij' })], { sessions })
    await host.listAgentSnapshot({ apps: true })
    expect(['h1', 'g1', 'z1', 'nobody'].map((id) => host.appOf(id))).toEqual(['harness', 'ghostty', 'ghostty', undefined])
    onTab(host, ['h1'])
    expect(['h1', 'g1'].map((id) => host.appOf(id))).toEqual([undefined, undefined])
  })

  it('a notice of a nested agent picks its terminal app\'s page; a detached one\'s, its multiplexer\'s', async () => {
    const host = setup([
      agent('a1', 'iterm'), agent('b1', 'iterm', { nest: 'tmux', host: 'tmux' }), agent('c1', 'ghostty', { nest: 'herdr', host: 'herdr' }),
      agent('o1', 'orca', { nest: 'tmux' }), agent('g1', 'ghostty'), agent('d1', 'tmux', { nest: 'tmux' }),
    ], { sessions })
    await host.listAgentSnapshot({ apps: true })
    expect(host.pickApp('ghostty')).toBe('switched')
    expect(['a1', 'b1', 'c1', 'o1', 'd1'].map((id) => host.appOf(id))).toEqual(['iterm', 'iterm', 'ghostty', 'orca', 'tmux'])
    expect(host.pickApp(host.appOf('b1')!, 'notice')).toBe('switched')
    expect((await host.listAgentSnapshot({ apps: true })).apps?.shown).toBe('iterm')
  })

  // Windows: the scan learns no agent's app (scannedApp.ts) and nothing reports the app in front, so an agent it found is
  // not known yet until its first hook, which can be hours away. Counting for nothing, the one agent that hooked decided
  // the dial's default over the agents the person runs in WezTerm or herdr.
  it('where the scan learns no app (Windows), the agents it found count in the default; where it learns them they do not', async () => {
    const found = (id: string) => agent(id, 'terminal', { appPending: true })
    const agents = () => [agent('v1', 'vscode'), found('f1'), found('f2'), found('f3'), agent('c1', 'claude', { resting: true }),
      agent('c2', 'claude', { resting: true }), agent('c3', 'claude', { resting: true }), agent('c4', 'claude', { resting: true })]
    expect(await shown(setup(agents(), { scanLearnsApps: false }))).toBe('terminal')
    // On a Mac or Linux the scan places most, and one it could not wait for its first hook, or the front.
    expect(await shown(setup(agents()))).toBe('vscode')
    // Only agents not known yet, or only herdr's: that app, never none.
    expect(await shown(setup([found('f1'), found('f2')], { scanLearnsApps: false }))).toBe('terminal')
    expect(await shown(setup([agent('h1', 'herdr'), agent('h2', 'herdr')], { scanLearnsApps: false }))).toBe('herdr')
  })

  it('no agents: shown is empty and nothing is listed', async () => {
    const agents = [agent('g1', 'ghostty')]
    const host = setup(agents)
    expect(await shown(host)).toBe('ghostty')
    agents.length = 0
    expect(await host.listAgentSnapshot({ apps: true })).toStrictEqual({ agents: [], tab: '', total: 0, view: 'machine', apps: { shown: '', apps: [] } })
  })

  it('appPicked is told once for each pick, and not for a notice', async () => {
    const appPicked = vi.fn()
    const appSwitched = vi.fn()
    const host = setup(five(), { appPicked, appSwitched })
    expect(await shown(host)).toBe('ghostty')
    expect([host.pickApp('vscode'), host.pickApp('vscode'), host.pickApp('cursor')]).toEqual(['switched', 'same', 'ignored'])
    expect(host.pickApp('ghostty', 'notice')).toBe('switched')
    expect(appPicked).toHaveBeenCalledTimes(3)
    expect(appSwitched.mock.calls).toEqual([['pick'], ['notice']])
  })

  it('appPickKept is told same or ignored for a pick that switches nothing, and nothing for a switch, tabs or a notice', async () => {
    const told: string[] = []
    const over: Partial<CableHostWiring> = { appPicked: () => { told.push('picker') }, appPickKept: (answer) => { told.push(answer) } }
    const host = setup(five(), over)
    expect(await shown(host)).toBe('ghostty')
    expect([host.pickApp('vscode'), host.pickApp('vscode'), host.pickApp('cursor')]).toEqual(['switched', 'same', 'ignored'])
    expect(host.pickApp('ghostty', 'notice')).toBe('switched')
    expect(told).toEqual(['picker', 'picker', 'same', 'picker', 'ignored'])
    // With a window: Harness picked on the tab switches nothing; picked on an app's ring it turns the view to the tab.
    told.length = 0
    const windowed = setup(five(), { sessions, ...over })
    onTab(windowed, ['h1'])
    expect([windowed.pickApp('harness'), windowed.pickApp('ghostty'), windowed.pickApp('harness')]).toEqual(['ignored', 'switched', 'tabs'])
    expect(told).toEqual(['picker', 'ignored', 'picker', 'picker'])
  })

  /** The switches, views and brings a host is told, in the order told. */
  function telling(): { told: string[]; over: Partial<CableHostWiring> } {
    const told: string[] = []
    return { told, over: {
      appSwitched: (cause) => { told.push(`switched ${cause}`) },
      appView: (view, cause) => { told.push(`view ${view} ${cause}`) },
      appBrought: (app) => { told.push(`brought ${app}`) },
    } }
  }

  it('a pick that switches tells appBrought the app once, after appSwitched; same, ignored and a notice tell it nothing', async () => {
    const { told, over } = telling()
    const host = setup(five(), over)
    expect(await shown(host)).toBe('ghostty')
    expect([host.pickApp('vscode'), host.pickApp('vscode'), host.pickApp('cursor'), host.pickApp('ghostty', 'notice')])
      .toEqual(['switched', 'same', 'ignored', 'switched'])
    expect(told).toEqual(['switched pick', 'brought vscode', 'switched notice'])
  })

  it('with no window a pick of Harness that switches brings nothing', async () => {
    const { told, over } = telling()
    const host = setup(five(), { sessions, ...over })
    expect(await shown(host)).toBe('ghostty')
    expect(host.pickApp('harness')).toBe('switched')
    expect(told).toEqual(['switched pick'])
  })

  /** Agents the open scan found, which nothing has told the app of yet: on the unknown app's page. */
  const pending = (n: number): HostAgent[] =>
    Array.from({ length: n }, (_, i) => agent(`t${i + 1}`, 'terminal', { appPending: true }))

  it('agents not known yet are counted on Other\'s page and never win the default', async () => {
    const host = setup([...pending(5), agent('g1', 'ghostty'), agent('g2', 'ghostty')])
    const snapshot = await host.listAgentSnapshot({ apps: true })
    expect(snapshot).toMatchObject({ total: 2, apps: { shown: 'ghostty' } })
    expect(ids(snapshot)).toEqual(['g1', 'g2'])
    expect(snapshot.apps?.apps).toEqual([
      { id: 'terminal', name: 'Other', count: 5, waiting: 0, working: 0 },
      { id: 'ghostty', name: 'Ghostty', count: 2, waiting: 0, working: 0 },
    ])
  })

  it('only agents not known yet: Other is shown, and gives way when one of them is known to be in Ghostty', async () => {
    const agents = pending(3)
    const appSwitched = vi.fn()
    const host = setup(agents, { appSwitched })
    expect(await shown(host)).toBe('terminal')
    // Its first hook says it runs in Ghostty.
    agents[0] = agent('t1', 'ghostty')
    const after = await host.listAgentSnapshot({ apps: true })
    expect(after).toMatchObject({ total: 1, apps: { shown: 'ghostty' } })
    expect(ids(after)).toEqual(['t1'])
    expect(await shown(host)).toBe('ghostty')
    expect(appSwitched.mock.calls).toEqual([['empty']])
  })

  it('a notice for an agent not known yet turns the dial to Other', async () => {
    const host = setup([...pending(3), agent('g1', 'ghostty'), agent('g2', 'ghostty')])
    expect(await shown(host)).toBe('ghostty')
    expect(host.appOf('t2')).toBe('terminal')
    expect(host.pickApp('terminal', 'notice')).toBe('switched')
    const next = await host.listAgentSnapshot({ apps: true })
    expect(next).toMatchObject({ total: 3, apps: { shown: 'terminal' } })
    expect(ids(next)).toEqual(['t1', 't2', 't3'])
  })

  it('a notice of an agent on the page shown changes nothing: Other still gives way once agents are known', async () => {
    const agents = pending(3)
    const appSwitched = vi.fn()
    const host = setup(agents, { appSwitched })
    expect(await shown(host)).toBe('terminal')
    expect(host.pickApp('terminal', 'notice')).toBe('same')
    agents.push(agent('g1', 'ghostty'), agent('g2', 'ghostty'), agent('g3', 'ghostty'))
    expect(await shown(host)).toBe('ghostty')
    expect(appSwitched.mock.calls).toEqual([['empty']])
  })

  // Only a list read with no window updates the rings, so a settle or a pick between reads counts the agents there now.
  describe('decided on the agents there now, not those of the last read', () => {
    const ghostty3 = (): HostAgent[] => [agent('g1', 'ghostty'), agent('g2', 'ghostty'), agent('g3', 'ghostty')]
    const settle = (): void => {
      vi.advanceTimersByTime(FRONT_SETTLE_MS)
    }
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('an app whose first agents start in front while a window is open is shown when it closes', async () => {
      const agents = ghostty3()
      const appSwitched = vi.fn()
      const host = setup(agents, { appSwitched })
      expect(await shown(host)).toBe('ghostty')
      onTab(host, [])
      agents.push(agent('v1', 'vscode'), agent('v2', 'vscode'))
      host.front('vscode')
      settle()
      host.setSwarms(null)
      expect(await shown(host)).toBe('vscode')
      expect(appSwitched.mock.calls).toEqual([['front']])
    })

    it('the same across an unplug and a replug', async () => {
      const agents = ghostty3()
      const appSwitched = vi.fn()
      const host = setup(agents, { appSwitched })
      host.onDialAttached()
      expect(await shown(host)).toBe('ghostty')
      host.onDialGone()
      agents.push(agent('v1', 'vscode'), agent('v2', 'vscode'))
      host.front('vscode')
      settle()
      host.onDialAttached()
      expect(await shown(host)).toBe('vscode')
      expect(appSwitched.mock.calls).toEqual([['front']])
    })

    it('an app in front whose agents ended since the last read is not shown, and nothing switches twice', async () => {
      const agents = five()
      const appSwitched = vi.fn()
      const host = setup(agents, { appSwitched })
      expect(await shown(host)).toBe('ghostty')
      agents.splice(0, agents.length, ...agents.filter((a) => a.app !== 'vscode'))
      host.front('vscode')
      settle()
      expect(await shown(host)).toBe('ghostty')
      expect(appSwitched).not.toHaveBeenCalled()
    })

    it('a pick of an app whose last agent ended since the last read is ignored, and the ring stays', async () => {
      const agents = five()
      const appSwitched = vi.fn()
      const host = setup(agents, { appSwitched })
      expect(await shown(host)).toBe('ghostty')
      agents.splice(0, agents.length, ...agents.filter((a) => a.app !== 'vscode'))
      expect(host.pickApp('vscode')).toBe('ignored')
      expect(ids(await host.listAgentSnapshot({ apps: true }))).toEqual(['g1', 'g2', 'g3'])
      expect(appSwitched).not.toHaveBeenCalled()
    })
  })

  describe('the view while a window is open', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })
    const settle = (host: DaemonCableHost, app: string): void => {
      host.front(app)
      vi.advanceTimersByTime(FRONT_SETTLE_MS)
    }
    /** A host whose view changes are kept as `'<view> <cause>'`. */
    function viewed(agents: HostAgent[], over: Partial<CableHostWiring> = {}): { host: DaemonCableHost; views: string[] } {
      const views: string[] = []
      const host = setup(agents, { appView: (view, cause) => { views.push(`${view} ${cause}`) }, ...over })
      return { host, views }
    }
    /** A read with no window, which feeds Harness's agents; Ghostty settled in front, then the window opened: the dials
     *  that say appFilter are on Ghostty's ring. */
    async function onGhosttyRing(host: DaemonCableHost): Promise<void> {
      await host.listAgentSnapshot({ apps: true })
      settle(host, 'ghostty')
      expect(await shown(host)).toBe('ghostty')
      onTab(host, ['h1'])
    }

    it.each([
      ['nothing', undefined, 'tabs'],
      ['harness', 'harness', 'tabs'],
      ['cursor (no agents)', 'cursor', 'tabs'],
      ['none', 'none', 'tabs'],
      ['ghostty', 'ghostty', 'apps'],
    ])('a window opening sets the view by the app settled in front: %s', async (_name, front, view) => {
      const { host, views } = viewed(five(), { sessions })
      await host.listAgentSnapshot({ apps: true })
      if (front) settle(host, front)
      expect(views).toEqual([])
      onTab(host, ['h1'])
      expect(views).toEqual([`${view} window`])
      expect(host.holdsTab()).toBe(view === 'tabs')
    })

    it('Harness settling in front turns the view to tabs and ends a pick', async () => {
      const appSwitched = vi.fn()
      const { host, views } = viewed(five(), { appSwitched })
      await onGhosttyRing(host)
      expect(host.pickApp('vscode')).toBe('switched')
      settle(host, 'harness')
      expect(views).toEqual(['apps window', 'tabs front'])
      settle(host, 'ghostty')
      expect(views).toEqual(['apps window', 'tabs front', 'apps front'])
      expect(appSwitched.mock.calls).toEqual([['pick'], ['front']])
    })

    it('another app with agents settling in front turns the view to apps', () => {
      const { host, views } = viewed(five())
      onTab(host, ['h1'])
      settle(host, 'ghostty')
      expect(views).toEqual(['tabs window', 'apps front'])
      expect(host.holdsTab()).toBe(false)
    })

    it('an app with no agents, and none, settling in front change nothing in either view', () => {
      const { host, views } = viewed(five())
      onTab(host, ['h1'])
      settle(host, 'cursor')
      settle(host, 'none')
      expect(views).toEqual(['tabs window'])
      settle(host, 'ghostty')
      settle(host, 'cursor')
      settle(host, 'none')
      expect(views).toEqual(['tabs window', 'apps front'])
    })

    it('the app settled in front getting known agents turns tabs to apps at the next list a dial that says appFilter reads', async () => {
      const agents = five()
      const { host, views } = viewed(agents)
      onTab(host, ['h1'])
      settle(host, 'cursor')
      agents.push(agent('c1', 'cursor', { appPending: true }))
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['tabs window'])
      agents.push(agent('c2', 'cursor'))
      await host.listAgentSnapshot()
      expect(views).toEqual(['tabs window'])
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['tabs window', 'apps front'])
    })

    it('the app settled in front getting only resting agents turns tabs to apps at the next list a dial that says appFilter reads', async () => {
      const agents = five()
      const { host, views } = viewed(agents)
      onTab(host, ['h1'])
      settle(host, 'claude')
      agents.push(agent('c1', 'claude', { resting: true }))
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['tabs window', 'apps front'])
    })

    it('a pick of Harness on an app\'s ring answers tabs and holds as a pick does', async () => {
      const appPicked = vi.fn()
      const { host, views } = viewed(five(), { appPicked })
      await onGhosttyRing(host)
      expect(host.pickApp('harness')).toBe('tabs')
      expect(views).toEqual(['apps window', 'tabs pick'])
      expect(appPicked).toHaveBeenCalledOnce()
      // Ghostty settles again: the pick holds.
      host.front('cursor')
      host.front('ghostty')
      vi.advanceTimersByTime(FRONT_SETTLE_MS)
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs pick'])
      expect(host.holdsTab()).toBe(true)
      settle(host, 'vscode')
      expect(views).toEqual(['apps window', 'tabs pick', 'apps front'])
    })

    it('with a window, a pick of Harness on an app\'s ring tells appBrought harness once, after the view; Harness then settling in front tells nothing more', async () => {
      const { told, over } = telling()
      const host = setup(five(), over)
      await onGhosttyRing(host)
      told.length = 0
      expect(host.pickApp('harness')).toBe('tabs')
      expect(told).toEqual(['view tabs pick', 'brought harness'])
      // Desktop comes forward and settles: the view is already the tab, so no loop.
      settle(host, 'harness')
      await host.listAgentSnapshot({ apps: true })
      expect(told).toEqual(['view tabs pick', 'brought harness'])
    })

    it('a pick of another app brings it, on the tab and on an app\'s ring', () => {
      const { told, over } = telling()
      const host = setup(five(), over)
      onTab(host, ['h1'])
      expect(host.pickApp('ghostty')).toBe('switched')
      expect(told).toEqual(['view tabs window', 'view apps pick', 'brought ghostty'])
      settle(host, 'ghostty')
      told.length = 0
      expect(host.pickApp('vscode')).toBe('switched')
      expect(told).toEqual(['switched pick', 'brought vscode'])
    })

    it('a notice of a Harness agent turns the view as a pick does, and is no use of the picker', async () => {
      const appPicked = vi.fn()
      const { host, views } = viewed(five(), { appPicked })
      await onGhosttyRing(host)
      expect(host.pickApp('harness', 'notice')).toBe('tabs')
      expect(views).toEqual(['apps window', 'tabs pick'])
      expect(appPicked).not.toHaveBeenCalled()
    })

    it('a pick of another app works on an app\'s ring and on the tab', async () => {
      const appSwitched = vi.fn()
      const { host } = viewed(five(), { appSwitched })
      await onGhosttyRing(host)
      expect(host.pickApp('vscode')).toBe('switched')
      expect(appSwitched.mock.calls).toEqual([['pick']])
      settle(host, 'harness')
      expect(host.pickApp('ghostty')).toBe('switched')
      expect(appSwitched.mock.calls).toEqual([['pick'], ['pick']])
    })

    it('a tab pick holds the app, turns the view to apps and brings it; Harness in front with known agents does not turn it back', async () => {
      const { told, over } = telling()
      const host = setup(five(), { sessions, ...over })
      await host.listAgentSnapshot({ apps: true })
      settle(host, 'harness')
      onTab(host, ['h1'])
      told.length = 0
      expect(host.pickApp('vscode')).toBe('switched')
      expect(told).toEqual(['switched pick', 'view apps pick', 'brought vscode'])
      for (let i = 0; i < 2; i++) {
        const read = await host.listAgentSnapshot({ apps: true })
        expect(read).toMatchObject({ tab: '', view: 'machine', apps: { shown: 'vscode' } })
        expect(read.apps?.apps.map((a) => a.id)).toEqual(['harness', 'ghostty', 'vscode'])
        expect(ids(read)).toEqual(['v1', 'v2'])
      }
      expect(told).toEqual(['switched pick', 'view apps pick', 'brought vscode'])
      expect(host.holdsTab()).toBe(false)
    })

    it('a tab pick of the app the filter already shows holds it too', async () => {
      const { told, over } = telling()
      let live: RegisteredSession[] = []
      const host = setup(five(), { sessions: () => live, ...over })
      await host.listAgentSnapshot({ apps: true })
      settle(host, 'harness')
      live = sessions()
      onTab(host, ['h1'])
      told.length = 0
      expect(host.pickApp('ghostty')).toBe('switched')
      expect(told).toEqual(['view apps pick', 'brought ghostty'])
      // With a pick that holds nothing, the first read would feed Harness's agents and its D1 turn the view back.
      for (let i = 0; i < 2; i++) expect(await host.listAgentSnapshot({ apps: true })).toMatchObject({ view: 'machine', apps: { shown: 'ghostty' } })
      expect(told).toEqual(['view apps pick', 'brought ghostty'])
    })

    it('Harness, an app with no agents and a notice\'s pick stay ignored on the tab', () => {
      const { told, over } = telling()
      const appPicked = vi.fn()
      const host = setup(five(), { sessions, appPicked, ...over })
      onTab(host, ['h1'])
      told.length = 0
      expect([host.pickApp('harness'), host.pickApp('cursor'), host.pickApp('vscode', 'notice')]).toEqual(['ignored', 'ignored', 'ignored'])
      expect(told).toEqual([])
      expect(appPicked).toHaveBeenCalledTimes(2)
      expect(host.holdsTab()).toBe(true)
    })

    it('a tab pick of the app Harness was picked over ends that hold', async () => {
      const agents = [agent('g1', 'ghostty')]
      const { host, views } = viewed(agents)
      await onGhosttyRing(host)
      expect(host.pickApp('harness')).toBe('tabs')
      expect(host.pickApp('ghostty')).toBe('switched')
      agents.length = 0
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs pick', 'apps pick', 'tabs empty'])
      agents.push(agent('g2', 'ghostty'))
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs pick', 'apps pick', 'tabs empty', 'apps front'])
    })

    it('the window closing drops the view and a pick of Harness', async () => {
      const { host, views } = viewed(five())
      await onGhosttyRing(host)
      expect(host.pickApp('harness')).toBe('tabs')
      host.setSwarms(null)
      expect(host.holdsTab()).toBe(false)
      expect(views).toEqual(['apps window', 'tabs pick'])
      onTab(host, ['h1'])
      expect(views).toEqual(['apps window', 'tabs pick', 'apps window'])
    })

    it('with no window no view is ever told', async () => {
      const { host, views } = viewed(five(), { sessions })
      await host.listAgentSnapshot({ apps: true })
      settle(host, 'harness')
      settle(host, 'ghostty')
      settle(host, 'none')
      expect(host.pickApp('harness')).toBe('switched')
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual([])
      expect(host.holdsTab()).toBe(false)
    })

    it('the window changing its tab tells no view', async () => {
      const { host, views } = viewed(five())
      await onGhosttyRing(host)
      onTab(host, ['h2'], 't2')
      expect(views).toEqual(['apps window'])
      expect(host.holdsTab()).toBe(false)
    })

    it('a burst of fronts tells one view', () => {
      const { host, views } = viewed(five())
      onTab(host, ['h1'])
      for (const app of ['ghostty', 'harness', 'vscode', 'harness', 'ghostty']) {
        host.front(app)
        vi.advanceTimersByTime(FRONT_SETTLE_MS / 10)
      }
      vi.advanceTimersByTime(FRONT_SETTLE_MS)
      expect(views).toEqual(['tabs window', 'apps front'])
    })

    it('the view is told after the switch its settle caused and before appSettled', async () => {
      const told: string[] = []
      const host = setup(five(), {
        appSwitched: (cause) => { told.push(cause) },
        appView: (view, cause) => { told.push(`${view} ${cause}`) },
        appSettled: (app) => { told.push(`settled ${app}`) },
      })
      expect(await shown(host)).toBe('ghostty')
      onTab(host, ['h1'])
      told.length = 0
      settle(host, 'vscode')
      expect(told).toEqual(['front', 'apps front', 'settled vscode'])
    })

    it('iTerm2 holding only a tmux agent turns the view to apps as it settles, on its page', async () => {
      // The tmux agent is on iTerm2's page too (pagesOf): iTerm2 settling has agents in front.
      const { host, views } = viewed([agent('b1', 'iterm', { nest: 'tmux', host: 'tmux' }), ...five()])
      onTab(host, ['h1'])
      settle(host, 'iterm')
      expect(views).toEqual(['tabs window', 'apps front'])
      expect(host.holdsTab()).toBe(false)
      expect(await shown(host)).toBe('iterm')
    })

    it.each([['nothing', undefined], ['harness', 'harness'], ['none', 'none'], ['cursor (another app, no agents)', 'cursor']])(
      'with %s settled in front, a tab read reads the registry once', async (_name, front) => {
        const list = vi.fn(five)
        const host = new DaemonCableHost(wiring({ sessions }), fleetOf([]))
        host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list,
          capabilities: () => ({ status: true, voice: false, focus: false, answer: false }) }]))
        await host.listAgentSnapshot({ apps: true })
        if (front) settle(host, front)
        onTab(host, ['h1'])
        const before = list.mock.calls.length
        for (let i = 0; i < 3; i++) await host.listAgentSnapshot({ apps: true })
        expect(list).toHaveBeenCalledTimes(before + 3)
      })

    it.each([
      ['Harness', true, [agent('g1', 'ghostty')]],
      ['no app', false, [agent('g1', 'ghostty')]],
    ])('the shown app running out of agents turns the view to tabs when %s is left', async (_name, harness, start) => {
      const agents = [...start]
      const { host, views } = viewed(agents, harness ? { sessions } : {})
      await onGhosttyRing(host)
      expect(views).toEqual(['apps window'])
      agents.length = 0
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs empty'])
      expect(host.holdsTab()).toBe(true)
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs empty'])
    })

    it('the shown app running out of agents keeps the view when another app is left', async () => {
      const agents = five()
      const appSwitched = vi.fn()
      const { host, views } = viewed(agents, { appSwitched })
      await onGhosttyRing(host)
      agents.splice(0, agents.length, ...agents.filter((a) => a.app !== 'ghostty'))
      await host.listAgentSnapshot({ apps: true })
      expect(appSwitched.mock.calls).toEqual([['empty']])
      expect(views).toEqual(['apps window'])
      expect(host.holdsTab()).toBe(false)
    })

    it('a read without apps decides nothing on an app\'s ring', async () => {
      const agents = five()
      const { host, views } = viewed(agents)
      await onGhosttyRing(host)
      agents.splice(0, agents.length, ...agents.filter((a) => a.app !== 'ghostty'))
      await host.listAgentSnapshot()
      expect(views).toEqual(['apps window'])
    })

    it('the app in front getting agents again after it emptied turns the view back to apps', async () => {
      const agents = [agent('g1', 'ghostty')]
      const { host, views } = viewed(agents)
      await onGhosttyRing(host)
      agents.length = 0
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs empty'])
      agents.push(agent('g2', 'ghostty'))
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs empty', 'apps front'])
    })

    it('a pick of Harness made before the window opened turns the view to tabs once and holds', async () => {
      const { host, views } = viewed(five(), { sessions })
      await host.listAgentSnapshot({ apps: true })
      settle(host, 'ghostty')
      expect(host.pickApp('harness')).toBe('switched')
      onTab(host, ['h1'])
      expect(views).toEqual(['apps window'])
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs empty'])
      for (let i = 0; i < 3; i++) await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs empty'])
      settle(host, 'vscode')
      expect(views).toEqual(['apps window', 'tabs empty', 'apps front'])
    })

    it('a pick of Harness made before the window opened holds with the app in front holding only resting agents', async () => {
      const { host, views } = viewed([...five(), agent('c1', 'claude', { resting: true }), agent('c2', 'claude', { resting: true })], { sessions })
      await host.listAgentSnapshot({ apps: true })
      settle(host, 'claude')
      expect(host.pickApp('harness')).toBe('switched')
      onTab(host, ['h1'])
      expect(views).toEqual(['apps window'])
      await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs empty'])
      for (let i = 0; i < 3; i++) await host.listAgentSnapshot({ apps: true })
      expect(views).toEqual(['apps window', 'tabs empty'])
    })

    const H1 = { id: 'h1', name: 'h1', engine: 'claude', machineId: 'mine', machine: 'MacbookPro.local' }

    it('on an app\'s ring a dial that says appFilter is answered as with no window', async () => {
      const { host } = viewed(five(), { sessions })
      settle(host, 'ghostty')
      const machine = await host.listAgentSnapshot({ apps: true })
      expect(machine).toMatchObject({ tab: '', view: 'machine', apps: { shown: 'ghostty' } })
      onTab(host, ['h1'])
      const answers = async () => [await host.listAgentSnapshot({ apps: true }), host.listSwarms({ apps: true }), host.activeSwarm({ apps: true })]
      expect(await answers()).toStrictEqual([machine, { selected: '', swarms: [], tiles: [] }, ''])
      onTab(host, ['h2'], 't2')
      expect(await answers()).toStrictEqual([machine, { selected: '', swarms: [], tiles: [] }, ''])
    })

    it('a dial without appFilter is answered as before in either view', async () => {
      const { host } = viewed(five(), { sessions })
      await onGhosttyRing(host)
      for (const front of ['ghostty', 'harness']) {
        settle(host, front)
        expect(host.holdsTab()).toBe(front === 'harness')
        expect(await host.listAgentSnapshot()).toStrictEqual({ tab: 't1', total: 2, agents: [H1] })
        expect(host.listSwarms()).toMatchObject({ selected: 't1', swarms: [{ id: 't1', agentIds: ['h1'] }] })
        expect(host.activeSwarm()).toBe('t1')
        expect([host.capsOf('h1'), host.hostOf('h1'), host.appOf('g1')]).toEqual([undefined, undefined, undefined])
      }
    })

    it('caps, host and app answer a dial on an app\'s ring as with no window', async () => {
      const { host } = viewed(five(), { sessions })
      await onGhosttyRing(host)
      const asked = () => [host.capsOf('g1', { apps: true }), host.capsOf('h1', { apps: true }), host.hostOf('g1', { apps: true }), host.appOf('h1', { apps: true })]
      expect(asked()).toEqual(['s', 'sva', 'ghostty', 'harness'])
      settle(host, 'harness')
      expect(asked()).toEqual([undefined, undefined, undefined, undefined])
    })

    it('markSeen reaches an agent of another app for a dial on an app\'s ring, and not on the tab', async () => {
      const markSeen = vi.fn()
      const host = new DaemonCableHost(wiring({ sessions: () => [] }), fleetOf([]))
      host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: five, markSeen,
        capabilities: () => ({ status: true, voice: false, focus: false, answer: false }) }]))
      await onGhosttyRing(host)
      host.markSeen('g1', { apps: true })
      // A dial without appFilter holds the tab.
      host.markSeen('g2')
      settle(host, 'harness')
      host.markSeen('g3', { apps: true })
      expect(markSeen.mock.calls).toEqual([['g1']])
    })

    it('the window\'s focus is answered to a dial on the tab and to an older dial, and to no dial on an app\'s ring', async () => {
      const focus = { machineId: 'mine', agentId: 'h1' }
      const { host } = viewed(five(), { appFocus: () => focus })
      const answered = () => [host.appFocus({ apps: true }), host.appFocus()]
      expect(answered()).toEqual([focus, focus])
      await onGhosttyRing(host)
      expect(answered()).toEqual([undefined, focus])
      settle(host, 'harness')
      expect(answered()).toEqual([focus, focus])
    })

    it('a read that finds the shown app left as Harness answers the tab', async () => {
      const agents = [agent('g1', 'ghostty')]
      const { host } = viewed(agents, { sessions })
      await onGhosttyRing(host)
      agents.length = 0
      expect(await host.listAgentSnapshot({ apps: true })).toStrictEqual({ tab: 't1', total: 2, agents: [H1], apps: { shown: 'harness', apps: [] } })
      expect(host.listSwarms({ apps: true })).toMatchObject({ selected: 't1' })
    })
  })
})

describe('cableEventFor', () => {
  it('carries whether the card is a sub-agent\'s turn end, and nothing else about it', () => {
    const base = { type: 'commander_event', agentId: 'a1', payload: { kind: 'summary', text: 'body', recap: 'recap' } }
    expect(cableEventFor(base)).toEqual({ kind: 'summary', agentId: 'a1', text: 'body', recap: 'recap', subagent: false })
    expect(cableEventFor({ ...base, payload: { ...base.payload, subagent: true } })?.subagent).toBe(true)
    expect(cableEventFor({ ...base, payload: { ...base.payload, subagent: 'yes' } })?.subagent).toBe(false)
    // A turn recapped after it ended unseen is history: drawn as quietly as a sub-agent's.
    expect(cableEventFor({ ...base, payload: { ...base.payload, restored: true } })?.subagent).toBe(true)
    expect(cableEventFor({ ...base, payload: { kind: 'tool', text: 'Bash' } })).toBeNull()
  })

  it('carries why a silent summary is not news, and no word that is not a reason', () => {
    const base = { type: 'commander_event', agentId: 'a1', payload: { kind: 'summary', text: 'body', recap: 'recap', subagent: true } }
    expect(cableEventFor({ ...base, payload: { ...base.payload, notNews: 'question' } })).toMatchObject({ subagent: true, notNews: 'question' })
    expect(cableEventFor({ ...base, payload: { ...base.payload, notNews: 'loud' } })).not.toHaveProperty('notNews')
    expect(cableEventFor(base)).not.toHaveProperty('notNews')
    // A turn recapped after it ended unseen says so.
    expect(cableEventFor({ ...base, payload: { kind: 'summary', text: 'body', restored: true } })).toMatchObject({ subagent: true, notNews: 'restored' })
  })

  it('carries a summary\'s tier, decided by the recaps, and no word that is not one', () => {
    const base = { type: 'commander_event', agentId: 'a1', payload: { kind: 'summary', text: 'body', recap: 'recap' } }
    for (const tier of ['alert', 'list', 'silent'] as const) {
      expect(cableEventFor({ ...base, payload: { ...base.payload, tier } })?.tier).toBe(tier)
    }
    expect(cableEventFor({ ...base, payload: { ...base.payload, tier: 'loud' } })).not.toHaveProperty('tier')
    expect(cableEventFor({ ...base, payload: { kind: 'done', text: 'done', tier: 'alert' } })).not.toHaveProperty('tier')
  })

  // An engine's error text is its own words, raw: the in-app card keeps them, the dial gets them masked. The other kinds
  // come masked from the recaps, so they pass as sent.
  it('an error card\'s text with a key reaches the dial masked', () => {
    const fake = (...parts: string[]) => parts.join('')
    const KEY = fake('sk-', 'F4keKey0'.repeat(4))
    const card = (kind: string) => ({ type: 'commander_event', agentId: 'a1', payload: { kind, text: `401 for ${KEY}` } })
    expect(cableEventFor(card('error'))?.text).toBe('401 for [secret]')
    expect(cableEventFor(card('summary'))?.text).toBe(`401 for ${KEY}`)
  })
})


// A dialog the engine waits on (#5479) comes as a question with none asked and the dialog's code: the devices make its row.
describe('cableQuestionFor a dialog (#5479)', () => {
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'commander_question', agentId: 'a1', payload: { requestId: 'd_1', questions: [], ...payload } })

  it('carries a dialog the devices know', () => {
    expect(cableQuestionFor(frame({ dialog: 'account' }))).toEqual({ agentId: 'a1', requestId: 'd_1', questions: [], dialog: 'account' })
  })

  it.each(['rewind', 'toString', 7, null])('takes nothing for a dialog they do not, %s', (dialog) => {
    expect(cableQuestionFor(frame({ dialog }))).toBeNull()
  })

  it('takes nothing for Codex\'s update prompt, which the apps alone say (#6016)', () => {
    expect(cableQuestionFor(frame({ dialog: 'update' }))).toBeNull()
  })

  it('a question has no dialog key', () => {
    expect(cableQuestionFor(frame({}))).not.toHaveProperty('dialog')
  })
})

// A question Codex queued while it works (#5520): the core flags it, and only a flag of true is carried.
describe('cableQuestionFor a queued question (#5520)', () => {
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'commander_question', agentId: 'a1', payload: { requestId: 'qu_1', questions: [], ...payload } })

  it('carries queued: true beside its questions', () => {
    expect(cableQuestionFor(frame({ queued: true }))).toEqual({ agentId: 'a1', requestId: 'qu_1', questions: [], queued: true })
  })

  it.each([['yes'], [1], [false], [undefined]])('leaves it out for %s', (queued) => {
    expect(cableQuestionFor(frame({ queued }))).not.toHaveProperty('queued')
  })
})

describe('reviewed device answer receipts', () => {
  const answer = { agentId: 'review-local', requestId: 'question-1',
    questions: [{ key: 'scope', q: 'Which scope?', options: ['File', 'Project'], multi: false }],
    answers: { scope: 'File' }, selections: { scope: ['File'] } }
  it('reports the local terminal driver result without invoking the legacy answer path', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: answer.agentId, registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const reviewed = vi.fn(async () => true), legacy = vi.fn()
    const host = new DaemonCableHost(wiring({ answerReviewed: reviewed, answer: legacy }))
    expect(await host.answerReviewed(answer)).toEqual({ ok: true })
    reviewed.mockResolvedValue(false)
    expect((await host.answerReviewed(answer)).ok).toBe(false)
    expect(legacy).not.toHaveBeenCalled()
  })
  it('distinguishes remote handoff from completion and refuses unreachable or ambiguous answers', async () => {
    AGENTS.length = 0
    const fleet = fleetOf([REMOTE]); fleet.answerReviewed = vi.fn()
    const host = new DaemonCableHost(wiring(), fleet); host.noteAgent('other','review-remote')
    const remote = { ...answer, agentId: 'review-remote' }
    expect(await host.answerReviewed(remote)).toEqual({ ok: true, pending: true })
    expect(fleet.answerReviewed).toHaveBeenCalledTimes(1)
    fleet.reachable = () => ({ ok: false, at: Date.now() })
    expect((await host.answerReviewed(remote)).ok).toBe(false)
    fleet.reachable = () => ({ ok: true, at: Date.now() })
    expect((await host.answerReviewed({ ...remote, questions: [{ ...remote.questions[0], multi: true }],
      selections: { scope: ['CSV, UTF-8'] } })).ok).toBe(false)
    expect(fleet.answerReviewed).toHaveBeenCalledTimes(1)
  })
})

describe('spoken question capability', () => {
  it('offers speech only for a known local receiver and never forwards text to an older remote driver', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'spoken-local', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const answerReviewed = vi.fn(async () => true), fleet = fleetOf([REMOTE])
    fleet.answerReviewed = vi.fn()
    const host = new DaemonCableHost(wiring({ answerReviewed }), fleet)
    host.noteAgent('mine','spoken-local'); host.noteAgent('other','spoken-remote')
    await host.listAgentsFlat()
    expect(host.canSpeakQuestion('spoken-local')).toBe(true)
    expect(host.canSpeakQuestion('spoken-remote')).toBe(false)
    expect(host.canSpeakQuestion('unknown')).toBe(false)
    const answer = { requestId: 'q', agentId: 'spoken-local',
      questions: [{ key: 'scope', q: 'Which scope?', options: ['File'], multi: false, canText: true }],
      answers: { scope: 'Just the parser' }, selections: { scope: [] }, freeTextKeys: ['scope'] }
    expect(await host.answerReviewed(answer)).toEqual({ ok: true })
    expect((await host.answerReviewed({ ...answer, agentId: 'spoken-remote' })).ok).toBe(false)
    expect(fleet.answer).not.toHaveBeenCalled(); expect(fleet.answerReviewed).not.toHaveBeenCalled()
    expect(answerReviewed).toHaveBeenCalledTimes(1)
  })
})

describe('the dial reaches the fleet through the core\'s port', () => {
  /** The fleet service's routing as the port carries it, every answer scripted. */
  function port(over: Partial<FleetRouting> = {}): FleetRouting {
    return {
      listMachines: vi.fn(async () => ({ machines: [{ id: 'mine', name: 'MacbookPro.local', state: 'ready' as const, local: true }, { id: 'other', name: 'office-imac', state: 'ready' as const, local: false }], source: 'backend' as const })),
      listAgentsFlat: vi.fn(async () => [{ id: 'r1', name: 'api', machineId: 'other', machine: 'office-imac' }]),
      activityTimes: vi.fn(async () => new Map()),
      agentTotal: vi.fn(() => 7),
      describe: vi.fn(() => ({ name: 'api', engine: 'claude', machine: 'office-imac' })),
      noteAgent: vi.fn(),
      machineOf: vi.fn(() => 'other'),
      knows: vi.fn(() => true),
      isLocalAgent: vi.fn(() => false),
      sendTurn: vi.fn(() => ({ ok: true as const })),
      lastRouted: vi.fn(() => ({ agentId: 'r1', agoMs: 5 })),
      spokeTo: vi.fn(),
      stopTurn: vi.fn(),
      canSpeakQuestion: vi.fn(() => false),
      answerReviewed: vi.fn(async () => ({ ok: true as const, pending: true })),
      answer: vi.fn(),
      updateAgent: vi.fn(),
      recentSummaries: vi.fn(async () => [{ recap: 'Shipped', text: 'Shipped', ask: 'ship it' }]),
      recentAsks: vi.fn(async () => ['ship it']),
      listModels: vi.fn(async () => ['opus']),
      forkAgent: vi.fn(async () => ({ result: { ok: true as const, agentId: 'r1-fork' }, machineId: 'other', asked: true })),
      hasLane: vi.fn(() => true),
      online: vi.fn(async () => ({ ok: true as const })),
      select: vi.fn(async () => ({ ok: true as const })),
      release: vi.fn(),
      ...over,
    }
  }
  const unavailable = () => new ServiceUnavailableError('fleet')

  it('asks the fleet\'s router for every route, and holds no answer of its own', async () => {
    AGENTS.length = 0
    const fleet = port()
    const w = wiring({ fleet: () => fleet, focused: vi.fn(), opened: vi.fn() })
    const host = new DaemonCableHost(w)
    expect((await host.listMachines()).machines.map((m) => m.id)).toEqual(['mine', 'other'])
    expect((await host.listAgentsFlat()).map((a) => a.id)).toEqual(['r1'])
    expect(host.agentTotal()).toBe(7)
    expect(host.describe('r1')).toEqual({ name: 'api', engine: 'claude', machine: 'office-imac' })
    host.noteAgent('other', 'r9')
    expect(fleet.noteAgent).toHaveBeenCalledWith('other', 'r9')
    expect(host.knows('r1')).toBe(true)
    expect(host.sendTurn('r1', 'ship it')).toEqual({ ok: true })
    expect(fleet.sendTurn).toHaveBeenCalledWith('r1', 'ship it')
    expect(w.sendTurn).not.toHaveBeenCalled()
    expect(host.lastRouted()).toEqual({ agentId: 'r1', agoMs: 5 })
    host.stopTurn('r1'); host.answer('r1', 'q', { k: 'v' }); host.updateAgent('r1', 'opus')
    expect(fleet.stopTurn).toHaveBeenCalledWith('r1')
    expect(fleet.answer).toHaveBeenCalledWith('r1', 'q', { k: 'v' })
    expect(fleet.updateAgent).toHaveBeenCalledWith('r1', 'opus', undefined)
    expect(host.canSpeakQuestion('r1')).toBe(false)
    expect(await host.answerReviewed({ agentId: 'r1', requestId: 'q', questions: [], answers: {}, selections: {} })).toEqual({ ok: true, pending: true })
    expect(await host.recentSummaries('r1')).toEqual([{ recap: 'Shipped', text: 'Shipped', ask: 'ship it' }])
    expect(await host.recentAsks('r1')).toEqual(['ship it'])
    expect(await host.listModels('r1')).toEqual(['opus'])
    // An agent the router places on another machine has no terminal footer here.
    expect(await host.activityText('r1')).toBeNull()
    host.focus('r1')
    expect(w.focused).toHaveBeenCalledWith('other', 'r1')
    expect(await host.forkAgent('r1')).toEqual({ ok: true, agentId: 'r1-fork' })
    expect(w.opened).toHaveBeenCalledWith('other', 'r1-fork')
    expect(w.log).toHaveBeenCalledWith('cable: fork other/r1 → r1-fork')
  })

  it('routes this computer by itself while the fleet is off, or when a call comes back unavailable', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'local-1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    let fleet: FleetRouting | null = null
    const w = wiring({ fleet: () => fleet })
    const host = new DaemonCableHost(w)
    // Off: this computer alone, as before the fleet was a service.
    expect(await host.listMachines()).toEqual({ machines: [{ id: 'mine', name: 'MacbookPro.local', state: 'ready', local: true }], source: 'signed-out' })
    expect((await host.listAgentsFlat()).map((a) => a.id)).toEqual(['local-1'])
    host.sendTurn('local-1', 'hello')
    expect(w.sendTurn).toHaveBeenCalledWith('local-1', 'hello')
    // On, but failing: a sync call that throws unavailable, an async one that rejects unavailable.
    fleet = port({
      sendTurn: vi.fn(() => { throw unavailable() }),
      listAgentsFlat: vi.fn(async () => { throw unavailable() }),
    })
    expect(host.sendTurn('local-1', 'again')).toEqual({ ok: true })
    expect(w.sendTurn).toHaveBeenLastCalledWith('local-1', 'again')
    expect((await host.listAgentsFlat()).map((a) => a.id)).toEqual(['local-1'])
  })

  // #5598: this host's own router has no lane. Another machine's agent, never placed by it (r1) or placed only by a
  // card that came while the fleet failed too (r9), went to this computer's core, which dropped it, and the dial heard
  // ok.
  it('refuses another machine\'s agent while the fleet is unavailable, never touching this computer', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'local-1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const thrown = () => { throw unavailable() }
    const fleet = port({ sendTurn: vi.fn(thrown), stopTurn: vi.fn(thrown), answer: vi.fn(thrown),
      noteAgent: vi.fn(thrown), isLocalAgent: vi.fn(thrown), answerReviewed: vi.fn(async () => thrown()) })
    const w = wiring({ fleet: () => fleet })
    const host = new DaemonCableHost(w)
    host.noteAgent('other', 'r9')
    for (const id of ['r1', 'r9']) {
      expect(host.sendTurn(id, 'hi')).toMatchObject({ ok: false })
      expect(host.stopTurn(id)).toBe(false)
      expect(host.answer(id, 'q', { k: 'v' })).toBe(false)
      expect(await host.answerReviewed({ agentId: id, requestId: 'q', questions: [], answers: {}, selections: {} }))
        .toMatchObject({ ok: false, error: 'That machine is unavailable. Check its connection.' })
      expect(await host.activityText(id)).toBeNull()
    }
    expect(w.sendTurn).not.toHaveBeenCalled()
    expect(w.stopTurn).not.toHaveBeenCalled()
    expect(w.answer).not.toHaveBeenCalled()
    // This computer's own agent still goes to its door, and says so.
    expect(await host.stopTurn('local-1')).toBe(true)
    expect(host.answer('local-1', 'q', { k: 'v' })).toBe(true)
    expect(w.stopTurn).toHaveBeenCalledWith('local-1')
    expect(w.answer).toHaveBeenCalledWith('local-1', 'q', { k: 'v' })
  })

  it('lets any other failure through, as before: only an unavailable fleet is routed around', async () => {
    const host = new DaemonCableHost(wiring({ fleet: () => port({
      knows: vi.fn(() => { throw new TypeError('a bug') }),
      recentAsks: vi.fn(async () => { throw new Error('a far-end bug') }),
    }) }))
    expect(() => host.knows('r1')).toThrow('a bug')
    await expect(host.recentAsks('r1')).rejects.toThrow('a far-end bug')
  })

  it('holds the lane through the port: opens it, announces where the dial is, says when it will not, and lets go', async () => {
    const fleet = port()
    const log = vi.fn()
    const host = new DaemonCableHost(wiring({ fleet: () => fleet, log }))
    host.onDialAttached()
    await new Promise((r) => setTimeout(r, 0))
    expect(fleet.online).toHaveBeenCalled()
    expect(fleet.select).toHaveBeenCalledWith('mine')
    expect(await host.selectMachine('other')).toEqual({ ok: true })
    expect(host.selectedMachine()).toBe('other')
    fleet.select = vi.fn(async () => ({ ok: false as const, code: 'NEEDS_LINK', message: 'Link office-imac to this computer first' }))
    expect(await host.selectMachine('third')).toEqual({ ok: false, code: 'NEEDS_LINK', message: 'Link office-imac to this computer first' })
    expect(host.selectedMachine()).toBe('other')
    expect(await host.selectMachine('mine')).toEqual({ ok: true })
    expect(fleet.release).toHaveBeenCalledWith()
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toHaveBeenCalledWith('cable: could not announce mine (NEEDS_LINK)')
    // The router carries a failure by its kind, and a code the lane gave; a code that is not one is said by its length.
    fleet.online = vi.fn(async () => ({ ok: false as const, kind: 'TypeError' }))
    host.onDialAttached()
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toHaveBeenCalledWith('cable: could not open the lane (TypeError)')
    fleet.online = vi.fn(async () => ({ ok: false as const, kind: 'Error', code: '/Users/sentinel' }))
    host.onDialAttached()
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toHaveBeenCalledWith('cable: could not open the lane (text(15))')
    expect(log.mock.calls.flat().join('\n')).not.toContain('sentinel')
    host.onDialGone()
    expect(fleet.release).toHaveBeenLastCalledWith(true)
    // No lane to hold: nothing is opened, and a remote machine cannot be chosen.
    fleet.hasLane = vi.fn(() => false)
    fleet.online = vi.fn(async () => ({ ok: true as const }))
    host.onDialAttached()
    expect(fleet.online).not.toHaveBeenCalled()
    expect(await host.selectMachine('other')).toMatchObject({ ok: false, code: 'UNAVAILABLE' })
  })

  // With the fleet on, an answer goes through the fleet's router to the core, never through the wiring's own `answer`:
  // the devices hear of it here, for the count of a wait answered on the dial.
  it('an answer on the dial is told as the fleet\'s router hands it on, never for an agent outside Harness', async () => {
    const told: string[] = []
    const fleet = port({
      answer: vi.fn(() => { told.push('fleet answer'); return true }),
      answerReviewed: vi.fn(async (_answer: unknown, handing?: () => void) => {
        handing?.()
        told.push('fleet reviewed')
        return { ok: true as const, pending: true }
      }),
    })
    const answered = vi.fn((agentId: string, requestId: string) => { told.push(`answered ${agentId} ${requestId}`) })
    const host = new DaemonCableHost(wiring({ fleet: () => fleet, answered }))
    const outside: HostAgent = { id: 'outside-1', engine: 'claude', name: 'scratch', host: 'orca', app: 'orca', state: 'done',
      lastActivityAt: 0, unseenDone: false }
    host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => [outside],
      capabilities: () => ({ status: true, voice: false, focus: false, answer: false }) }]))
    const reviewed = (agentId: string, requestId: string) =>
      host.answerReviewed({ agentId, requestId, questions: [], answers: {}, selections: {} })
    host.answer('r1', 'q1', { k: 'v' })
    expect(await reviewed('r1', 'q2')).toEqual({ ok: true, pending: true })
    host.answer('outside-1', 'q3', { k: 'v' })
    await reviewed('outside-1', 'q4')
    expect(told).toEqual(['fleet answer', 'answered r1 q1', 'answered r1 q2', 'fleet reviewed'])
  })

  // #5598 review: a refused send is not an answer, and with the dial answering again it would count one answer twice.
  it('an answer refused before it was sent counts nothing; one sent counts once', async () => {
    const fleet = port({
      answer: vi.fn(() => false),
      answerReviewed: vi.fn(async () => ({ ok: false as const, error: 'That machine is unavailable.', unsent: true as const })),
    })
    const answered = vi.fn()
    const host = new DaemonCableHost(wiring({ fleet: () => fleet, answered }))
    const reviewed = () => host.answerReviewed({ agentId: 'r1', requestId: 'q2', questions: [], answers: {}, selections: {} })
    expect(host.answer('r1', 'q1', { k: 'v' })).toBe(false)
    expect(await reviewed()).toMatchObject({ ok: false, unsent: true })
    expect(answered).not.toHaveBeenCalled()
    vi.mocked(fleet.answer).mockReturnValue(true)
    vi.mocked(fleet.answerReviewed).mockImplementation(async (_answer, handing) => { handing?.(); return { ok: true, pending: true } })
    expect(host.answer('r1', 'q1', { k: 'v' })).toBe(true)
    expect(await reviewed()).toEqual({ ok: true, pending: true })
    expect(answered.mock.calls).toEqual([['r1', 'q1', ['v']], ['r1', 'q2', []]])
  })

  // An answer the router placed only after asking the core again is counted as it comes back, as one placed at once.
  it('an answer the fleet\'s router refuses later counts nothing; one it sends later counts once', async () => {
    const fleet = port({ answer: vi.fn(async () => false) })
    const answered = vi.fn()
    const host = new DaemonCableHost(wiring({ fleet: () => fleet, answered }))
    expect(await host.answer('r1', 'q1', { k: 'v' })).toBe(false)
    expect(answered).not.toHaveBeenCalled()
    vi.mocked(fleet.answer).mockResolvedValue(true)
    expect(await host.answer('r1', 'q1', { k: 'v' })).toBe(true)
    expect(answered.mock.calls).toEqual([['r1', 'q1', ['v']]])
  })

  // #5598 review: the fleet's router told it was handing the answer on, then failed, and this host's own router handed it
  // on again: one answer counted twice.
  it('an answer the fleet failed after telling it, then this host\'s router handed on, counts once', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'local-1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    const fleet = port({ answerReviewed: vi.fn(async (_answer: unknown, handing?: () => void) => {
      handing?.()
      throw unavailable()
    }) })
    const answered = vi.fn()
    const w = wiring({ fleet: () => fleet, answered, answerReviewed: vi.fn(async () => true) })
    const host = new DaemonCableHost(w)
    expect(await host.answerReviewed({ agentId: 'local-1', requestId: 'q', questions: [], answers: {}, selections: {} }))
      .toEqual({ ok: true })
    expect(w.answerReviewed).toHaveBeenCalledTimes(1)
    expect(answered.mock.calls).toEqual([['local-1', 'q', []]])
  })

  it('an answer told that throws changes nothing the dial does', async () => {
    const fleet = port()
    const host = new DaemonCableHost(wiring({ fleet: () => fleet, answered: () => { throw new Error('count failed') } }))
    host.answer('r1', 'q1', { k: 'v' })
    expect(fleet.answer).toHaveBeenCalledWith('r1', 'q1', { k: 'v' })
    expect(await host.answerReviewed({ agentId: 'r1', requestId: 'q2', questions: [], answers: {}, selections: {} }))
      .toEqual({ ok: true, pending: true })
  })

  it('an agent outside Harness never reaches the core: the fleet\'s router takes an id it does not know for a local agent', async () => {
    const fleet = port()
    const w = wiring({ fleet: () => fleet, recent: vi.fn(() => []), recentAsks: vi.fn(() => []), updateAgent: vi.fn(),
      listModels: vi.fn(async () => []), answerReviewed: vi.fn(async () => true),
      // The devices' own reading of it, which never asks the core (services/devices.ts).
      activityText: async () => 'Waiting for you · Orca', activitySnapshot: async () => ({ text: 'Waiting for you · Orca' }) })
    const host = new DaemonCableHost(w)
    const outside: HostAgent = { id: 'outside-1', engine: 'claude', name: 'scratch', host: 'orca', app: 'orca', state: 'done',
      lastActivityAt: 0, lastAnswer: 'Fixed the login.', unseenDone: true }
    host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => [outside],
      capabilities: () => ({ status: true, voice: false, focus: false, answer: false }) }]))
    expect(host.sendTurn('outside-1', 'ship it')).toMatchObject({ ok: false })
    host.stopTurn('outside-1'); host.answer('outside-1', 'q', { k: 'v' }); host.updateAgent('outside-1', 'opus')
    expect(host.canSpeakQuestion('outside-1')).toBe(false)
    expect(await host.answerReviewed({ agentId: 'outside-1', requestId: 'q', questions: [], answers: {}, selections: {} }))
      .toEqual({ ok: false, error: 'Use the terminal to answer this question.' })
    expect(await host.recentAsks('outside-1')).toEqual([])
    expect(await host.listModels('outside-1')).toEqual([])
    // Its answer, as heard: one entry, which an attach restores without a beep.
    expect(await host.recentSummaries('outside-1')).toEqual([{ recap: 'Fixed the login.', text: 'Fixed the login.', ask: '', fullText: 'Fixed the login.' }])
    // What rides on each of its cards, and its line while it waits, every refresh: read here too.
    expect(host.describe('outside-1')).toEqual({ name: 'scratch', engine: 'claude', machine: 'MacbookPro.local' })
    expect(await host.activityText('outside-1')).toBe('Waiting for you · Orca')
    expect(await host.activitySnapshot('outside-1')).toEqual({ text: 'Waiting for you · Orca' })
    // Not one call to the fleet's router, or to the core's doors this host holds, names it.
    const calls = [...Object.values(fleet), ...Object.values(w)].filter((fn) => vi.isMockFunction(fn)).flatMap((fn) => fn.mock.calls)
    expect(JSON.stringify(calls)).not.toContain('outside-1')
    // A Harness agent's routes are the router's, as before.
    expect(host.sendTurn('r1', 'ship it')).toEqual({ ok: true })
    expect(fleet.sendTurn).toHaveBeenCalledWith('r1', 'ship it')
  })

  it('an agent outside Harness that the machine list folds into a Harness agent of the same session never reaches the core', async () => {
    const fleet = port()
    const w = wiring({ fleet: () => fleet, recentAsks: vi.fn(() => []) })
    const host = new DaemonCableHost(w)
    // The session moved into a Harness pane: the list shows the Harness copy, and the dial may still hold the old id.
    const harness: HostSource = { id: 'harness', list: () => [{ id: 'r1', engine: 'claude', name: 'web', host: 'harness', app: 'harness', state: 'idle',
      sessionId: 's1', lastActivityAt: 0, unseenDone: false }], capabilities: () => ({ status: true, voice: true, focus: false, answer: true }) }
    host.setRegistry(new HostRegistry([harness, { id: 'observed', list: () => [{ id: 'outside-2', engine: 'claude', name: 'web',
      host: 'orca', app: 'orca', state: 'idle', sessionId: 's1', lastActivityAt: 0, unseenDone: false }],
    capabilities: () => ({ status: true, voice: false, focus: false, answer: false }) }]))
    expect(host.sendTurn('outside-2', 'ship it')).toMatchObject({ ok: false })
    host.stopTurn('outside-2')
    expect(await host.recentAsks('outside-2')).toEqual([])
    const calls = [...Object.values(fleet), ...Object.values(w)].filter((fn) => vi.isMockFunction(fn)).flatMap((fn) => fn.mock.calls)
    expect(JSON.stringify(calls)).not.toContain('outside-2')
  })

  // A Harness pane's card words go by the core's delivery, which answers whether they reached the pane
  // (cable/paneDelivery.ts), never by the router, which answers nothing of the kind.
  describe('paneSend', () => {
    function setup(paneSend: CableHostWiring['paneSend']) {
      const fleet = port()
      const w = wiring({ fleet: () => fleet, paneSend })
      const host = new DaemonCableHost(w)
      const outside: HostAgent = { id: 'o1', engine: 'claude', sessionId: 's-o1', name: 'scratch', host: 'orca', app: 'orca',
        state: 'idle', lastActivityAt: 0, unseenDone: false }
      host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => [outside],
        capabilities: () => ({ status: true, voice: true, focus: false, answer: false }),
        send: async () => ({ ok: true }) }]))
      return { host, fleet, w }
    }

    it('a Harness agent\'s words go to paneSend when it takes them, and the router never hears them', async () => {
      const paneSend = vi.fn((_agentId: string, _text: string, _what: SendKind): Promise<SendOutcome> | undefined =>
        Promise.resolve({ ok: true }))
      const { host, fleet, w } = setup(paneSend)
      expect(await host.sendTurn('r1', 'ship it', 'card')).toEqual({ ok: true })
      expect(await host.sendTurn('r1', 'and test it')).toEqual({ ok: true })
      expect(paneSend.mock.calls).toStrictEqual([['r1', 'ship it', 'card', undefined], ['r1', 'and test it', 'plain', undefined]])
      expect(fleet.sendTurn).not.toHaveBeenCalled()
      expect(w.sendTurn).not.toHaveBeenCalled()
    })

    it('paneSend that takes none leaves the words to the router', () => {
      const paneSend = vi.fn((): Promise<SendOutcome> | undefined => undefined)
      const { host, fleet } = setup(paneSend)
      expect(host.sendTurn('r1', 'ship it')).toEqual({ ok: true })
      expect(paneSend).toHaveBeenCalledWith('r1', 'ship it', 'plain', undefined)
      expect(fleet.sendTurn).toHaveBeenCalledWith('r1', 'ship it')
    })

    // Plain words to an agent with no card are answered at once and told later (#5497): paneSend has the device to tell,
    // and its answer, not a Promise, is the dial's, so the reply is no slower than the router's.
    it('gives paneSend the device to tell later, and its answer at once is the dial\'s', () => {
      const tell = { device: 'dial-1', say: vi.fn() }
      const paneSend = vi.fn((): SendOutcome | Promise<SendOutcome> | undefined => ({ ok: true }))
      const { host, fleet } = setup(paneSend)
      expect(host.sendTurn('r1', 'ship it', undefined, tell)).toStrictEqual({ ok: true })
      expect(paneSend).toHaveBeenCalledWith('r1', 'ship it', 'plain', tell)
      expect(fleet.sendTurn).not.toHaveBeenCalled()
    })

    // Who the person was just talking to leans the next voice task their way (routeVoiceTask): plain words the delivery
    // takes are told to the router as its own send tells it. A card's words answer a question, and are not.
    it('plain words paneSend takes are told to the router as spoken to; a card\'s words are not', async () => {
      const paneSend = vi.fn((): SendOutcome | Promise<SendOutcome> | undefined => ({ ok: true }))
      const { host, fleet } = setup(paneSend)
      await host.sendTurn('r1', 'yes', 'card')
      expect(fleet.spokeTo).not.toHaveBeenCalled()
      host.sendTurn('r1', 'ship it')
      expect(vi.mocked(fleet.spokeTo).mock.calls).toStrictEqual([['r1']])
    })

    it('an outside agent\'s words never ask paneSend', async () => {
      const paneSend = vi.fn((): Promise<SendOutcome> | undefined => Promise.resolve({ ok: true }))
      const { host } = setup(paneSend)
      expect(await host.sendTurn('o1', 'ship it', 'card')).toEqual({ ok: true })
      expect(paneSend).not.toHaveBeenCalled()
    })
  })

  // The session logs every refusal once, asked or not (cableSession.ts `cable: fork refused code=`, #5364).
  it('answers a refused fork, asked or not, with no log line of its own and nothing opened', async () => {
    const fleet = port({ forkAgent: vi.fn(async () => ({ result: { ok: false as const, error: 'AGENT_NOT_FOUND' }, machineId: '', asked: false })) })
    const w = wiring({ fleet: () => fleet, opened: vi.fn() })
    const host = new DaemonCableHost(w)
    expect(await host.forkAgent('ghost')).toEqual({ ok: false, error: 'AGENT_NOT_FOUND' })
    fleet.forkAgent = vi.fn(async () => ({ result: { ok: false as const, error: 'FORK_FAILED' }, machineId: 'other', asked: true }))
    expect(await host.forkAgent('r1')).toEqual({ ok: false, error: 'FORK_FAILED' })
    expect(w.log).not.toHaveBeenCalled()
    expect(w.opened).not.toHaveBeenCalled()
  })

  describe('an agent outside Harness takes its voice, its answer and its tap from its own source', () => {
    const scratch: HostAgent = { id: 'o1', engine: 'claude', sessionId: 's-o1', name: 'scratch', host: 'orca', app: 'orca', state: 'idle',
      lastActivityAt: 0, unseenDone: false }
    function setup(source: Partial<HostSource> = {}) {
      const fleet = port()
      const w = wiring({ fleet: () => fleet, focused: vi.fn(), opened: vi.fn(), answerReviewed: vi.fn(async () => true), swiped: vi.fn() })
      const host = new DaemonCableHost(w)
      const observed = { send: vi.fn(async (_agent: HostAgent, _text: string, _what?: SendKind): Promise<SendResult> => ({ ok: true })),
        focus: vi.fn(async (_agent: HostAgent) => true), markSeen: vi.fn() }
      host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => [scratch],
        capabilities: () => ({ status: true, voice: true, focus: true, answer: true }), ...observed, ...source }]))
      // Every call that reached the fleet's router or the core's doors this host holds.
      const heard = () => [...Object.values(fleet), ...Object.values(w)].filter((fn) => vi.isMockFunction(fn) && fn !== (w.log as unknown))
        .flatMap((fn) => (fn as ReturnType<typeof vi.fn>).mock.calls)
      return { host, fleet, w, observed, heard }
    }

    it('sendTurn reaches source.send for an agent outside Harness and answers its result', async () => {
      const { host, observed, heard } = setup()
      expect(await host.sendTurn('o1', 'ship it')).toEqual({ ok: true })
      expect(observed.send).toHaveBeenCalledWith(scratch, 'ship it', undefined)
      await host.sendTurn('o1', 'ship it', undefined, { device: 'dial-1', say: () => {}, message: '0a1b' })
      expect(observed.send).toHaveBeenLastCalledWith(scratch, 'ship it', undefined, '0a1b')
      observed.send.mockResolvedValueOnce({ ok: false, reason: 'scratch did not answer.' })
      expect(await host.sendTurn('o1', 'ship it')).toEqual({ ok: false, machine: '',
        reason: 'scratch did not answer.', message: 'scratch did not answer.' })
      expect(JSON.stringify(heard())).not.toContain('o1')
    })

    // Its source keeps that a card's words are on their way (ObservedSource.cardWordsOut); the fleet's path takes none.
    it('what the words are reaches source.send, and never the fleet', async () => {
      const { host, fleet, observed } = setup()
      expect(await host.sendTurn('o1', 'ship it', 'card')).toEqual({ ok: true })
      expect(observed.send.mock.calls).toEqual([[scratch, 'ship it', 'card']])
      expect(host.sendTurn('r1', 'ship it', 'card')).toEqual({ ok: true })
      expect(fleet.sendTurn).toHaveBeenCalledWith('r1', 'ship it')
    })

    // Their start's hook reads as the person's, and what closes a card asks first whether a card's words are on their way
    // (ObservedSource.cardWordsOut), by the session's id there.
    describe('are on their way to its session, marked by the host where its source marks none', () => {
      /** The host with that source, and in order each mark, each send and each mark's end. */
      function marking(id: string, send: HostSource['send'] = async () => ({ ok: true }), agent: HostAgent = scratch) {
        const told: unknown[][] = []
        const { host, w } = setup({ id, list: () => [agent], send: (...args) => { told.push(['send', args[2]]); return send!(...args) } })
        w.wordsOut = (agentId, what) => {
          told.push(['out', agentId, what])
          return (refused) => { told.push(['answered', refused]) }
        }
        return { host, told }
      }
      const OUT = observedAgentId('claude', 's-o1')

      it.each(['herdr', 'herdr-app', 'cmux', 'opencode'])('%s: from before its send until it answered', async (id) => {
        const { host, told } = marking(id)
        expect(await host.sendTurn('o1', 'ship it', 'card')).toEqual({ ok: true })
        expect(told).toEqual([['out', OUT, 'card'], ['send', 'card'], ['answered', false]])
      })

      it('plain words as plain', async () => {
        const { host, told } = marking('herdr')
        await host.sendTurn('o1', 'ship it')
        expect(told).toEqual([['out', OUT, 'plain'], ['send', undefined], ['answered', false]])
      })

      it('for as long as it does not answer', async () => {
        let answer!: (sent: SendResult) => void
        const { host, told } = marking('cmux', () => new Promise((resolve) => { answer = resolve }))
        const sent = host.sendTurn('o1', 'ship it', 'card')
        expect(told).toEqual([['out', OUT, 'card'], ['send', 'card']])
        answer({ ok: true })
        await sent
        expect(told.at(-1)).toEqual(['answered', false])
      })

      // Such a source says in one sentence that it refused before it typed and that what it typed was not answered: nothing
      // closes a card on a guess.
      it('also when it says they did not reach, or throws: they may have', async () => {
        const refused = marking('herdr', async () => ({ ok: false, reason: 'scratch did not answer.' }))
        expect(await refused.host.sendTurn('o1', 'ship it', 'card')).toMatchObject({ ok: false, message: 'scratch did not answer.' })
        expect(refused.told.at(-1)).toEqual(['answered', false])
        const thrown = marking('cmux', async () => { throw new Error('gone') })
        await expect(thrown.host.sendTurn('o1', 'ship it', 'card')).rejects.toThrow('gone')
        expect(thrown.told.at(-1)).toEqual(['answered', false])
      })

      // Twice marked, a refusal would take back one mark alone.
      it.each(['observed', 'claude-app', 'codex-app'])('not %s, which marks its own', async (id) => {
        const { host, told } = marking(id)
        expect(await host.sendTurn('o1', 'ship it', 'card')).toEqual({ ok: true })
        expect(told).toEqual([['send', 'card']])
      })

      it('not for an agent with no session, which rang no card that has a Voice', async () => {
        const { host, told } = marking('herdr', undefined, { ...scratch, sessionId: undefined })
        expect(await host.sendTurn('o1', 'ship it')).toEqual({ ok: true })
        expect(told).toEqual([['send', undefined]])
      })
    })

    it('a harness agent keeps the fleet\'s path', () => {
      const { host, fleet, observed } = setup()
      expect(host.sendTurn('r1', 'ship it')).toEqual({ ok: true })
      expect(fleet.sendTurn).toHaveBeenCalledWith('r1', 'ship it')
      expect(observed.send).not.toHaveBeenCalled()
    })

    it('with a window open on the tab, its words still reach source.send, and nothing of it the core', async () => {
      const { host, observed, heard } = setup()
      onTab(host, ['r1'])
      expect(await host.sendTurn('o1', 'ship it')).toEqual({ ok: true })
      expect(observed.send).toHaveBeenCalledWith(scratch, 'ship it', undefined)
      expect(JSON.stringify(heard())).not.toContain('o1')
    })

    it('with a window, words spoken on an app\'s ring are delivered though Harness settles in front before they are sent', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const { host, observed, heard } = setup()
        host.front('orca')
        vi.advanceTimersByTime(FRONT_SETTLE_MS)
        onTab(host, ['r1'])
        expect(host.holdsTab()).toBe(false)
        expect(await host.sendTurn('o1', 'ship it')).toEqual({ ok: true })
        host.front('harness')
        vi.advanceTimersByTime(FRONT_SETTLE_MS)
        expect(host.holdsTab()).toBe(true)
        expect(await host.sendTurn('o1', 'and test it')).toEqual({ ok: true })
        expect(observed.send).toHaveBeenLastCalledWith(scratch, 'and test it', undefined)
        expect(JSON.stringify(heard())).not.toContain('o1')
      } finally { vi.useRealTimers() }
    })

    it('on the tab, where no machine list is read, a session that moved into a Harness pane takes no words as outside', async () => {
      const { host, w, observed, heard } = setup()
      onTab(host, ['r1'])
      // The dial may still hold the old id; the Harness agent r1 runs the session now.
      const advertised = w.sessions
      w.sessions = () => [...advertised(), { agentId: 'r1', sessionId: 's-o1' } as unknown as RegisteredSession]
      expect(await host.sendTurn('o1', 'ship it')).toMatchObject({ ok: false })
      expect(observed.send).not.toHaveBeenCalled()
      expect(JSON.stringify(heard())).not.toContain('o1')
    })

    it('isOutside: an agent of another source is, a Harness agent, an unknown id and a session moved into a Harness pane are not', () => {
      const { host, w } = setup()
      expect(host.isOutside('o1')).toBe(true)
      expect(host.isOutside('h-unknown')).toBe(false)
      const advertised = w.sessions
      w.sessions = () => [...advertised(), { agentId: 'r1', sessionId: 's-o1' } as unknown as RegisteredSession]
      expect(host.isOutside('o1')).toBe(false)
      expect(host.isOutside('r1')).toBe(false)
    })

    // #5598 review: sendTurn answers both copies with a reason of their own, on a window's tab too, where hostOf names
    // no app: the dial must not tell either as the router's refusal.
    it('runsOutside: the machine list\'s copy and one only heard here are, on a window\'s tab too', () => {
      const { host, w } = setup()
      onTab(host, ['r1'])
      expect(host.hostOf('o1')).toBeUndefined()
      expect(host.runsOutside('o1')).toBe(true)
      const advertised = w.sessions
      w.sessions = () => [...advertised(), { agentId: 'r1', sessionId: 's-o1' } as unknown as RegisteredSession]
      expect(host.isOutside('o1')).toBe(false)
      expect(host.runsOutside('o1')).toBe(true)
      expect(host.runsOutside('r1')).toBe(false)
      expect(host.runsOutside('h-unknown')).toBe(false)
    })

    it('asksOutside: one that waits for the person in its app is named with it, and no other is', () => {
      const { host } = setup()
      onTab(host, ['r1'])
      for (const id of ['o1', 'r1', 'nobody']) expect(host.asksOutside(id)).toBeUndefined()
      scratch.state = 'needs-you'
      try {
        expect(host.asksOutside('o1')).toBe('scratch in Orca needs you. Open it to answer.')
        Object.assign(scratch, { host: 'tmux', app: 'ghostty' })
        expect(host.asksOutside('o1')).toBe('scratch in Ghostty needs you. Open it to answer.')
        scratch.app = 'terminal'
        expect(host.asksOutside('o1')).toBe('scratch needs you. Open it to answer.')
      } finally {
        Object.assign(scratch, { host: 'orca', app: 'orca', state: 'idle' })
      }
    })

    describe('sendChiefs', () => {
      const UNREACHED = { ok: false, reason: "I can't reach scratch in Orca, so tell it there.", message: "I can't reach scratch in Orca, so tell it there." }
      it('goes as any words where nothing speaks against it', async () => {
        for (const source of [{}, { way: async () => undefined }]) {
          const { host, observed } = setup(source)
          expect(await host.sendChiefs('o1', 'ship it')).toEqual({ ok: true })
          expect(observed.send).toHaveBeenCalledOnce()
        }
      })
      it('says at once that nothing gets there, and holds nothing, where no way leads there or nobody tells that it rests', async () => {
        for (const way of ['none', 'unsure'] as const) {
          const { host, observed } = setup({ way: async () => way })
          expect(await host.sendChiefs('o1', 'ship it')).toMatchObject(UNREACHED)
          expect(observed.send).not.toHaveBeenCalled()
        }
      })
      it('goes by another list of the same agent, whose way sees that it rests', async () => {
        const { host, observed } = setup()
        const first: HostSource = { id: 'observed', list: () => [scratch], way: async () => 'unsure',
          capabilities: () => ({ status: true, voice: true, focus: true, answer: true }), ...observed }
        const copy = { ...scratch, id: 'p1' }, send = vi.fn(async (): Promise<SendResult> => ({ ok: true }))
        const pane: HostSource = { id: 'herdr', tellsRest: true, list: () => [copy], capabilities: () => ({ status: true, voice: true, focus: false, answer: false }), send }
        host.setRegistry(new HostRegistry([host.harness, first, pane]))
        expect(await host.sendChiefs('o1', 'ship it')).toEqual({ ok: true })
        expect(send).toHaveBeenCalledWith(copy, 'ship it')
        expect(observed.send).not.toHaveBeenCalled()
        // At work there, it gets them when it is done, and none after them goes ahead.
        send.mockResolvedValueOnce({ ok: false, reason: 'scratch is busy.', busy: true })
        for (const text of ['test it', 'push it']) expect(await host.sendChiefs('o1', text)).toEqual({ ok: true, queued: true })
        expect(send).toHaveBeenCalledTimes(2)
        // One that does not see it either is no way.
        Object.assign(pane, { way: async () => 'unsure' })
        expect(await host.sendChiefs('o1', 'ship it')).toMatchObject(UNREACHED)
        expect(send).toHaveBeenCalledTimes(2)
      })
    })

    // A card's Voice: whether its words would reach the agent it names, whatever the dial holds.
    describe('takesVoice', () => {
      /** The merged list, as the rows read it once for all of them, with that source's agents beside Harness's. */
      const entries = (host: DaemonCableHost, source: Partial<HostSource>): Map<string, HostEntry> =>
        new Map(new HostRegistry([host.harness, { id: 'observed', list: () => [scratch],
          capabilities: () => ({ status: true, voice: true, focus: true, answer: true }), ...source }])
          .entries().map((entry) => [entry.agent.id, entry]))

      it('what its source says of its own route, off the ring with a window on its tab too, and no sentence is chosen', () => {
        for (const takes of [true, false]) {
          const source = { takesCard: vi.fn((_agent: HostAgent) => takes), voiceRefusal: vi.fn(() => 'Restart Claude Code for voice.') }
          const { host } = setup(source)
          const entry = entries(host, source).get('o1')
          expect(host.takesVoice(entry)).toBe(takes)
          onTab(host, ['r1'])
          expect(host.capsOf('o1')).toBeUndefined()
          expect(host.takesVoice(entry)).toBe(takes)
          expect(source.takesCard.mock.calls).toEqual([[scratch], [scratch]])
          expect(source.voiceRefusal).not.toHaveBeenCalled()
        }
      })

      it('false of a source that does not say, whatever its caps', () => {
        const { host } = setup()
        expect(host.takesVoice(entries(host, {}).get('o1'))).toBe(false)
      })

      // Each row of every dial, every second: the merge reads every source's whole list.
      it('merges no list of its own', () => {
        const list = vi.fn(() => [scratch])
        const source = { list, takesCard: () => true }
        const { host } = setup(source)
        const entry = entries(host, source).get('o1')
        list.mockClear()
        expect(host.takesVoice(entry)).toBe(true)
        expect(list).not.toHaveBeenCalled()
      })

      // A Harness pane takes words by the core's door, which does not say whether they reached it.
      it('false for no agent of the list, a Harness agent and a session that moved into a Harness pane', () => {
        const source = { takesCard: () => true }
        const { host, w } = setup(source)
        host.harness.update([{ id: 'r1', name: 'api', engine: 'claude', machineId: 'mine' }], 'mine', new Map())
        expect(host.capsOf('r1')).toBe('sva')
        const rows = entries(host, source)
        expect([host.takesVoice(rows.get('r1')), host.takesVoice(rows.get('nobody')), host.takesVoice(rows.get('o1'))])
          .toEqual([false, false, true])
        const advertised = w.sessions
        w.sessions = () => [...advertised(), { agentId: 'r1', sessionId: 's-o1' } as unknown as RegisteredSession]
        expect(host.takesVoice(rows.get('o1'))).toBe(false)
      })
    })

    // Clarify on a card: whether the turn its words start could be told from any other.
    describe('takesClarify', () => {
      const entries = (host: DaemonCableHost, source: Partial<HostSource>): Map<string, HostEntry> =>
        new Map(new HostRegistry([host.harness, { id: 'observed', list: () => [scratch],
          capabilities: () => ({ status: true, voice: true, focus: true, answer: true }), ...source }])
          .entries().map((entry) => [entry.agent.id, entry]))

      it.each(['observed', 'herdr', 'herdr-app', 'cmux', 'opencode', 'claude-app', 'codex-app'])(
        'what %s says, whatever it says of a card, off the ring with a window on its tab too', (id) => {
          for (const takes of [true, false]) {
            const source = { id, takesClarify: vi.fn((_agent: HostAgent) => takes), takesCard: vi.fn((_agent: HostAgent) => !takes) }
            const { host } = setup(source)
            const entry = entries(host, source).get('o1')
            expect(host.takesClarify(entry)).toBe(takes)
            onTab(host, ['r1'])
            expect(host.takesClarify(entry)).toBe(takes)
            expect(source.takesClarify.mock.calls).toEqual([[scratch], [scratch]])
            expect(source.takesCard).not.toHaveBeenCalled()
          }
        })

      it('false of a source that does not say, whatever its caps and whatever it says of a card', () => {
        const { host } = setup()
        expect(host.takesClarify(entries(host, { takesCard: () => true }).get('o1'))).toBe(false)
      })

      // Each row of every dial, every second: the merge reads every source's whole list.
      it('merges no list of its own', () => {
        const list = vi.fn(() => [scratch])
        const source = { list, takesClarify: () => true }
        const { host } = setup(source)
        const entry = entries(host, source).get('o1')
        list.mockClear()
        expect(host.takesClarify(entry)).toBe(true)
        expect(list).not.toHaveBeenCalled()
      })

      it('false for no agent of the list, a Harness agent and a session that moved into a Harness pane', () => {
        const source = { takesClarify: () => true }
        const { host, w } = setup(source)
        host.harness.update([{ id: 'r1', name: 'api', engine: 'claude', machineId: 'mine' }], 'mine', new Map())
        const rows = entries(host, source)
        expect([host.takesClarify(rows.get('r1')), host.takesClarify(rows.get('nobody')), host.takesClarify(rows.get('o1'))])
          .toEqual([false, false, true])
        const advertised = w.sessions
        w.sessions = () => [...advertised(), { agentId: 'r1', sessionId: 's-o1' } as unknown as RegisteredSession]
        expect(host.takesClarify(rows.get('o1'))).toBe(false)
      })
    })

    // A card's Voice: the desk pins the card and sends its words, and no agent's own door hears of either.
    describe('a voice that answers a card', () => {
      const PIN: ReplyPin = { id: '0a1b2c3d', agentId: 'o1', engine: 'claude', session: 'claude:s-o1', line: 'Merge it?', at: 5 }

      it('is pinned by the desk, with its agent\'s name, off the ring too', () => {
        const { host, w, observed, heard } = setup()
        const pin = vi.fn((_id: string, _agentId: string): PinAnswer => ({ ok: true, pin: PIN }))
        w.replyPin = pin
        expect(host.replyPin('0a1b2c3d', 'o1')).toEqual({ ok: true, pin: PIN, name: 'scratch' })
        onTab(host, ['r1'])
        expect(host.replyPin('0a1b2c3d', 'o1')).toEqual({ ok: true, pin: PIN, name: 'scratch' })
        expect(pin.mock.calls).toEqual([['0a1b2c3d', 'o1'], ['0a1b2c3d', 'o1']])
        pin.mockClear()
        expect(JSON.stringify(heard())).not.toContain('o1')
        expect(observed.send).not.toHaveBeenCalled()
      })

      it('has no name for an agent no list names', () => {
        const { host, w, fleet } = setup()
        vi.mocked(fleet.describe).mockReturnValue(undefined)
        w.replyPin = () => ({ ok: true, pin: { ...PIN, agentId: 'o7' } })
        expect(host.replyPin('0a1b2c3d', 'o7')).toEqual({ ok: true, pin: { ...PIN, agentId: 'o7' }, name: '' })
      })

      it.each<[string, PinAnswer, string]>([
        ['gone', { ok: false, why: 'gone' }, 'Answered elsewhere.'],
        ['answered by another press now', { ok: false, why: 'sending' }, 'Still sending.'],
      ])('is refused for a card %s', (_, answer, message) => {
        const { host, w } = setup()
        w.replyPin = () => answer
        expect(host.replyPin('0a1b2c3d', 'o1')).toEqual({ ok: false, message })
      })

      it('finds no card, and sends nothing, where no desk is wired', async () => {
        const { host, observed } = setup()
        expect(host.replyPin('0a1b2c3d', 'o1')).toEqual({ ok: false, message: 'Answered elsewhere.' })
        expect(await host.sendReply(PIN, 'ship it')).toEqual({ ok: false })
        expect(observed.send).not.toHaveBeenCalled()
      })

      it.each<SendOutcome>([{ ok: true }, { ok: false, message: 'scratch is busy. Say it when it is done.' }])(
        'sends by the desk alone, and answers as it does: %j', async (outcome) => {
          const { host, w, observed, fleet } = setup()
          w.sendReply = vi.fn(async () => outcome)
          expect(await host.sendReply(PIN, 'ship it')).toEqual(outcome)
          expect(w.sendReply).toHaveBeenCalledExactlyOnceWith(PIN, 'ship it', undefined)
          expect(observed.send).not.toHaveBeenCalled()
          for (const call of Object.values(fleet)) expect(call).not.toHaveBeenCalled()
        })
    })

    // Clarify on a card: the dial names the card, and the desk alone says whose it is and what is sent.
    describe('a Clarify on a card', () => {
      it.each<ClarifyOutcome>([{ ok: true, agentId: 'o1' }, { ok: false, message: 'scratch is busy. Say it when it is done.' }])(
        'goes to the desk by the card\'s id alone, and is answered as it answers: %j', async (outcome) => {
          const { host, w, observed, fleet } = setup()
          w.clarify = vi.fn(async () => outcome)
          expect(await host.clarify('0a1b2c3d')).toEqual(outcome)
          expect(w.clarify).toHaveBeenCalledExactlyOnceWith('0a1b2c3d', undefined)
          expect(observed.send).not.toHaveBeenCalled()
          for (const call of Object.values(fleet)) expect(call).not.toHaveBeenCalled()
        })

      it('is not sent where no desk is wired', async () => {
        const { host, observed } = setup()
        expect(await host.clarify('0a1b2c3d')).toEqual({ ok: false })
        expect(observed.send).not.toHaveBeenCalled()
      })
    })

    // Once Clarify was sent its agent's app comes forward: the open a tap runs, and nothing else a tap does (O15).
    describe('bringAgent', () => {
      /** Every door a tap, a pick, a rest, a turn or a voice tells. */
      const DOORS = ['tapped', 'tappedUnlisted', 'openEnded', 'opened', 'focused', 'swiped', 'turned', 'appPicked', 'appBrought',
        'appPickBrought', 'appSwitched', 'appView', 'launchDesktop', 'dialShows', 'spoke', 'answered', 'voiceEnded', 'voiceOpen'] as const
      /** The host with its source's agents o1 and o2, whose open reads till `read`, then acts if it is still the latest. */
      function bringing(source: Partial<HostSource> = {}) {
        const opened: string[] = []
        let read!: () => void
        const reading = new Promise<void>((resolve) => { read = resolve })
        const focus = vi.fn(async (agent: HostAgent, latest: () => boolean): Promise<boolean | 'superseded'> => {
          await reading
          if (!latest()) return 'superseded'
          opened.push(agent.id)
          return true
        })
        const s = setup({ list: () => [scratch, { ...scratch, id: 'o2', sessionId: 's-o2' }], focus, ...source })
        const doors = Object.fromEntries(DOORS.map((name) => [name, vi.fn()])) as Record<(typeof DOORS)[number], ReturnType<typeof vi.fn>>
        Object.assign(s.w, doors)
        return { ...s, focus, opened, read, doors }
      }
      const untold = (doors: Record<string, ReturnType<typeof vi.fn>>) => {
        for (const [name, door] of Object.entries(doors)) expect(door, name).not.toHaveBeenCalled()
      }

      it.each<[boolean | 'superseded']>([[true], [false], ['superseded']])(
        'runs its source\'s open once, as the latest, and answers what came of it: %s', async (outcome) => {
          const focus = vi.fn(async (_agent: HostAgent, latest: () => boolean) => latest() && outcome)
          const { host } = bringing({ focus })
          expect(await host.bringAgent('o1')).toBe(outcome)
          expect(focus.mock.calls.map(([agent]) => agent)).toEqual([scratch])
        })

      it.each<[string, NonNullable<HostSource['focus']>]>([
        ['rejects', async () => { throw new Error('gone') }], ['throws', () => { throw new Error('gone') }],
      ])('rejects when its source\'s open %s, and the next one runs its own', async (_, broken) => {
        const focus = vi.fn<NonNullable<HostSource['focus']>>(async () => true).mockImplementationOnce(broken)
        const { host } = bringing({ focus })
        await expect(host.bringAgent('o1')).rejects.toThrow('gone')
        expect(await host.bringAgent('o1')).toBe(true)
        expect(focus).toHaveBeenCalledTimes(2)
      })

      it('with a window open on its tab too, where its agent is on no ring', async () => {
        const { host, focus, read } = bringing()
        onTab(host, ['r1'])
        read()
        expect(await host.bringAgent('o1')).toBe(true)
        expect(focus).toHaveBeenCalledTimes(1)
      })

      it('joins an open of that agent under way, and a tap after it joins too', async () => {
        const { host, focus, read } = bringing()
        const opens = [host.openAgent('o1'), host.bringAgent('o1'), host.bringAgent('o1'), host.openAgent('o1')]
        read()
        expect(await Promise.all(opens)).toEqual([undefined, true, true, undefined])
        expect(focus).toHaveBeenCalledTimes(1)
      })

      it.each<[string, (host: DaemonCableHost) => unknown]>([
        ['rest', (host) => host.swipeEnded('o2', 'rest')], ['tap', (host) => host.openAgent('o2')],
        ['pick', (host) => host.pickApp('ghostty')], ['Clarify', (host) => host.bringAgent('o2')],
      ])('still reading is superseded by a later %s', async (_, later) => {
        const { host, opened, read } = bringing()
        const brought = host.bringAgent('o1')
        void later(host)
        read()
        expect(await brought).toBe('superseded')
        expect(opened).not.toContain('o1')
      })

      it('stops no tap still reading', async () => {
        const { host, opened, read } = bringing()
        const tapped = host.openAgent('o2')
        const brought = host.bringAgent('o1')
        read()
        expect([await tapped, await brought]).toEqual([undefined, true])
        expect(opened).toEqual(['o2', 'o1'])
      })

      it('false for an agent no list holds, a Harness agent and a session that moved into a Harness pane, opening nothing', async () => {
        const { host, w, focus, doors, heard } = bringing()
        host.harness.update([{ id: 'r1', name: 'api', engine: 'claude', machineId: 'mine' }], 'mine', new Map())
        expect([await host.bringAgent('nobody'), await host.bringAgent('r1')]).toEqual([false, false])
        const advertised = w.sessions
        w.sessions = () => [...advertised(), { agentId: 'r1', sessionId: 's-o1' } as unknown as RegisteredSession]
        expect(await host.bringAgent('o1')).toBe(false)
        expect(focus).not.toHaveBeenCalled()
        untold(doors)
        expect(JSON.stringify(heard())).not.toMatch(/nobody|o1/)
      })

      it('false of a source with no open', async () => {
        expect(await bringing({ focus: undefined }).host.bringAgent('o1')).toBe(false)
      })

      it.each<[boolean | 'superseded' | Error]>([[true], [false], ['superseded'], [new Error('gone')]])(
        'counts no tap and no open, ends no card, marks nothing seen, picks no app and turns no page: %s', async (outcome) => {
          const focus = vi.fn(async () => {
            if (outcome instanceof Error) throw outcome
            return outcome
          })
          const { host, observed, doors, heard } = bringing({ focus })
          host.front('orca')
          const where = () => [host.latestFront(), host.settledApp(), host.holdsTab()]
          const before = where()
          await host.bringAgent('o1').catch(() => undefined)
          expect(focus).toHaveBeenCalledTimes(1)
          untold(doors)
          expect(observed.markSeen).not.toHaveBeenCalled()
          expect(where()).toEqual(before)
          expect(JSON.stringify(heard())).not.toContain('o1')
        })
    })

    // The dial only shows a waiting prompt (docs/specs/2026-11-13-device-claude-orca.md): an answer for an agent outside
    // Harness, whatever its id, approves nothing, and the fleet never hears of it. Nor is it a refusal the dial is told
    // (#5598 review): the dial shows the in-app line for it, and "did not answer" would be wrong.
    it('an answer or a reviewed answer for an agent outside Harness, an approval\'s id or not, reaches nothing', async () => {
      const { host, fleet, heard } = setup()
      expect(host.answer('o1', 'approval:7', { approval: 'Allow' })).toBe(true)
      expect(await host.answerReviewed({ agentId: 'o1', requestId: 'approval:8', questions: [], answers: { approval: 'Allow' }, selections: {} }))
        .toEqual({ ok: false, error: 'Use the terminal to answer this question.' })
      expect(fleet.answer).not.toHaveBeenCalled()
      expect(fleet.answerReviewed).not.toHaveBeenCalled()
      expect(JSON.stringify(heard())).not.toContain('approval:')
    })

    // #5598 review: a Stop for an agent outside Harness reaches nothing, and is no refusal the dial is told: on a window's
    // tab the dial does not know it is another app's, and "Not sent: it did not answer." would be wrong.
    it('a Stop for an agent outside Harness reaches nothing and is not told as refused', async () => {
      const { host, fleet, heard } = setup()
      expect(host.stopTurn('o1')).toBe(true)
      expect(fleet.stopTurn).not.toHaveBeenCalled()
      expect(JSON.stringify(heard())).not.toContain('o1')
    })

    it('an answer for a Harness agent goes to the fleet as before, whatever its id', async () => {
      const { host, fleet } = setup()
      host.answer('r1', 'approval:1', { k: 'v' })
      expect(fleet.answer).toHaveBeenCalledWith('r1', 'approval:1', { k: 'v' })
      expect(await host.answerReviewed({ agentId: 'r1', requestId: 'q2', questions: [], answers: {}, selections: {} })).toEqual({ ok: true, pending: true })
      expect(fleet.answerReviewed).toHaveBeenCalledTimes(1)
    })

    it('a tap on an agent with f runs source.focus', async () => {
      const { host, observed, heard } = setup()
      expect(await host.openAgent('o1')).toBeUndefined()
      expect(observed.focus).toHaveBeenCalledWith(scratch, expect.any(Function))
      expect(JSON.stringify(heard())).not.toContain('o1')
    })

    it('a failed focus answers that its own app did not open it', async () => {
      const failed = setup({ focus: vi.fn(async () => false) })
      expect(await failed.host.openAgent('o1')).toEqual({ ok: false, line: { kind: 'not_opened', app: 'orca' } })
      // A source with no open of its own cannot bring it forward either.
      const none = setup({ focus: undefined, list: () => [{ ...scratch, host: 'ghostty' }] })
      expect(await none.host.openAgent('o1')).toEqual({ ok: false, line: { kind: 'not_opened', app: 'ghostty' } })
      expect(JSON.stringify([...failed.heard(), ...none.heard()])).not.toContain('o1')
    })

    // On Linux no bundle names the Claude app or VS Code: its agent's host is the unknown terminal, its app the scan's.
    it('a failed focus on an agent in an unknown terminal names the app it runs in', async () => {
      for (const [app, name] of [['claude', 'Claude'], ['vscode', 'VS Code'], ['terminal', 'Terminal']]) {
        const { host } = setup({ focus: vi.fn(async () => false), list: () => [{ ...scratch, host: 'terminal', app }] })
        const refused = await host.openAgent('o1')
        expect(refused, app).toEqual({ ok: false, line: { kind: 'not_opened', app } })
        expect(toastText((refused as { line: ToastLine }).line)).toBe(`${name} did not open it.`)
      }
    })

    it('an open with reason question never calls source.focus', async () => {
      const { host, observed, heard } = setup()
      expect(await host.openAgent('o1', 'question')).toBeUndefined()
      expect(observed.focus).not.toHaveBeenCalled()
      expect(JSON.stringify(heard())).not.toContain('o1')
    })

    /** A source whose agent has a pane, which it shows as `shown` says. */
    function withPane(shown: () => Promise<PaneSwitch | 'superseded'> = async () => 'ok', source: Partial<HostSource> = {}) {
      const showPane = vi.fn((_agent: HostAgent) => shown())
      const s = setup({ hasPane: vi.fn((_agent: HostAgent) => true), showPane, ...source })
      return { ...s, showPane, swiped: s.w.swiped as ReturnType<typeof vi.fn> }
    }

    it('a swipe to an Orca agent marks it seen at once and brings nothing forward', () => {
      const { host, observed, showPane, heard } = withPane()
      host.focus('o1')
      expect(observed.markSeen).toHaveBeenCalledWith('o1')
      expect(observed.focus).not.toHaveBeenCalled()
      expect(showPane).not.toHaveBeenCalled()
      expect(JSON.stringify(heard())).not.toContain('o1')
    })

    it('swipeSwitches is true only for an outside agent whose source has a pane for it', () => {
      expect(withPane().host.swipeSwitches('o1')).toBe(true)
      expect(setup({ hasPane: () => false }).host.swipeSwitches('o1')).toBe(false)
      expect(setup().host.swipeSwitches('o1')).toBe(false)
      AGENTS.push({ agentId: 'h1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
      try {
        expect(withPane().host.swipeSwitches('h1')).toBe(false)
      } finally {
        AGENTS.length = 0
      }
      expect(withPane().host.swipeSwitches('nobody')).toBe(false)
    })

    it('a rest shows the pane through source.showPane, never source.focus, and tells what came of it', async () => {
      for (const outcome of ['ok', 'failed', 'busy'] as const) {
        const { host, observed, showPane, swiped } = withPane(async () => outcome)
        host.swipeEnded('o1', 'rest')
        await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith(outcome))
        expect(showPane).toHaveBeenCalledWith(scratch, undefined)
        expect(observed.focus).not.toHaveBeenCalled()
      }
    })

    it('superseded tells superseded and runs nothing', () => {
      const { host, observed, showPane, swiped } = withPane()
      host.swipeEnded('o1', 'superseded')
      expect(swiped).toHaveBeenCalledWith('superseded')
      expect(showPane).not.toHaveBeenCalled()
      expect(observed.focus).not.toHaveBeenCalled()
    })

    it('a rest its source answers superseded is told as superseded', async () => {
      const { host, showPane, swiped } = withPane(async () => 'superseded')
      host.swipeEnded('o1', 'rest')
      await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('superseded'))
      expect(showPane).toHaveBeenCalledWith(scratch, undefined)
    })

    it('a rest on an agent that has gone, and a showPane that rejects, tell failed', async () => {
      const gone = withPane(async () => 'ok', { list: () => [] })
      gone.host.swipeEnded('o1', 'rest')
      await vi.waitFor(() => expect(gone.swiped).toHaveBeenCalledWith('failed'))
      expect(gone.showPane).not.toHaveBeenCalled()
      const rejects = withPane(async () => { throw new Error('orca crashed') })
      rejects.host.swipeEnded('o1', 'rest')
      await vi.waitFor(() => expect(rejects.swiped).toHaveBeenCalledWith('failed'))
      // A source that cannot show a pane runs nothing.
      const none = withPane(async () => 'ok', { showPane: undefined })
      none.host.swipeEnded('o1', 'rest')
      await vi.waitFor(() => expect(none.swiped).toHaveBeenCalledWith('failed'))
    })

    it('a rest on an agent that has left its pane since the turn shows nothing and tells failed', async () => {
      let inPane = true
      const { host, showPane, swiped } = withPane(async () => 'ok', { hasPane: vi.fn((_agent: HostAgent) => inPane) })
      expect(host.swipeSwitches('o1')).toBe(true)
      inPane = false
      host.swipeEnded('o1', 'rest')
      await vi.waitFor(() => expect(swiped).toHaveBeenCalledWith('failed'))
      expect(showPane).not.toHaveBeenCalled()
    })

    it('nothing of a swipe reaches the fleet or the core\'s doors', async () => {
      const { host, swiped, heard } = withPane()
      host.focus('o1')
      host.swipeEnded('o1', 'superseded')
      host.swipeEnded('o1', 'rest')
      await vi.waitFor(() => expect(swiped).toHaveBeenCalledTimes(2))
      expect(JSON.stringify(heard())).not.toContain('o1')
    })
  })
})

describe('cableStepFor', () => {
  const tool = (text: string, recap = '') => ({ type: 'commander_event', agentId: 'a1', payload: { kind: 'tool', text, recap } })
  it('turns a tool card into one step line, a path into its last segment', () => {
    expect(cableStepFor(tool('Read', '/work/cli/src/cable/cableSession.ts'))).toEqual({ agentId: 'a1', step: 'Read · cableSession.ts' })
    expect(cableStepFor(tool('Bash', 'npm test -- --run'))).toEqual({ agentId: 'a1', step: 'Bash · npm test -- --run' })
    expect(cableStepFor(tool('TodoWrite'))).toEqual({ agentId: 'a1', step: 'TodoWrite' })
  })
  it('ignores every other card, and clips long arguments', () => {
    expect(cableStepFor({ type: 'commander_event', agentId: 'a1', payload: { kind: 'processing', text: 'Processing' } })).toBeNull()
    expect(cableStepFor(tool(''))).toBeNull()
    expect(cableStepFor(tool('Bash', 'x'.repeat(400)))!.step.length).toBe(120)
  })
})

describe('cableEventFor fullText', () => {
  it('carries the whole answer of a summary card, and only a summary\'s', () => {
    const card = (kind: string) => ({ type: 'commander_event', agentId: 'a1', payload: { kind, text: 'b', recap: 'r', fullText: 'the whole answer' } })
    expect(cableEventFor(card('summary'))).toMatchObject({ kind: 'summary', fullText: 'the whole answer' })
    expect(cableEventFor(card('done'))).not.toHaveProperty('fullText')
    expect(cableEventFor({ ...card('summary'), payload: { kind: 'summary', text: 'b' } })).not.toHaveProperty('fullText')
  })
})

describe('cableEventFor update', () => {
  it('carries the latest assistant paragraph of a processing card, and only then', () => {
    const card = (payload: Record<string, unknown>) => ({ type: 'commander_event', agentId: 'a1', payload })
    expect(cableEventFor(card({ kind: 'processing', text: 'Working', update: 'Checking the tests' })))
      .toEqual({ kind: 'processing', agentId: 'a1', text: 'Working', recap: '', subagent: false, update: 'Checking the tests' })
    expect(cableEventFor(card({ kind: 'processing', text: 'Working' }))).not.toHaveProperty('update')
  })
})

describe('DaemonCableHost player library and member ids', () => {
  it('keeps each tab\'s agent ids in the window\'s order', () => {
    const host = new DaemonCableHost(wiring(), fleetOf([]))
    host.setSwarms({ active: 'w', swarms: [{ id: 'w', name: 'Work', agentIds: ['b', 'a'], panes: 2 }], tiles: [] })
    expect(host.listSwarms().swarms).toEqual([{ id: 'w', name: 'Work', agents: 2, agentIds: ['b', 'a'], panes: 2 }])
  })
  it('lists every agent the router knows, idle with no card, aged by its last activity and never by its creation', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'a1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' },
      { agentId: 'a2', registeredAt: 2, active: true, terminalAvailable: true, engine: 'claude', lastHookAt: 5000 })
    const host = new DaemonCableHost(wiring(), fleetOf([]))
    const rows = await host.playerLibrary()
    expect(rows).toMatchObject([{ id: 'a1', machineId: 'mine', status: 'idle', lastActivityAt: null },
      { id: 'a2', machineId: 'mine', status: 'idle', lastActivityAt: 5000 }])
    AGENTS.length = 0
  })
  it('gives each agent the state its last card left, so a library page never turns a finished turn back to idle', async () => {
    AGENTS.length = 0
    for (const [i, agentId] of ['a1', 'a2', 'a3', 'a4', 'a5'].entries()) {
      AGENTS.push({ agentId, registeredAt: i, active: true, terminalAvailable: true, engine: 'claude' })
    }
    const host = new DaemonCableHost(wiring(), fleetOf([]))
    host.harness.noteCard('a1', 'done')
    host.harness.noteCard('a2', 'error')
    host.harness.noteCard('a3', 'processing')
    host.harness.noteCard('a4', 'question')
    const rows = await host.playerLibrary()
    expect(rows.map((r) => [r.id, r.status])).toEqual([['a1', 'finished'], ['a2', 'failed'], ['a3', 'working'],
      ['a4', 'question'], ['a5', 'idle']])
    AGENTS.length = 0
  })
  it('forgets the state of an agent the list no longer holds, with a window open too', async () => {
    AGENTS.length = 0
    AGENTS.push({ agentId: 'a1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    // Before the host: its harness source keeps the Date.now it is built with.
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    const host = new DaemonCableHost(wiring(), fleetOf([]))
    host.setSwarms({ active: 'w', swarms: [{ id: 'w', name: 'Work', agentIds: ['a1'], panes: 1 }], tiles: [] })
    host.harness.noteCard('a1', 'done')
    host.harness.noteCard('gone', 'done')
    vi.setSystemTime(Date.now() + 30_001)
    await host.listAgentSnapshot()
    expect([host.harness.stateOf('a1'), host.harness.stateOf('gone')]).toEqual(['done', undefined])
    AGENTS.length = 0
  })
  it('keeps a Done the list read before its agent came, as another machine\'s list is asked every 5 s', async () => {
    AGENTS.length = 0
    const host = new DaemonCableHost(wiring(), fleetOf([]))
    host.harness.noteCard('new', 'done')
    await host.listAgentSnapshot()
    AGENTS.push({ agentId: 'new', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude' })
    expect((await host.playerLibrary()).map((r) => [r.id, r.status])).toEqual([['new', 'finished']])
    AGENTS.length = 0
  })
})

describe('announcing over the real lane', () => {
  const CLOUD_ROW = { machineId: 'cloud-1', name: 'cloud-box', state: 'ready', authMode: 'managed', local: false }
  const stops: Array<() => Promise<void> | void> = []
  afterEach(async () => {
    vi.useRealTimers()
    for (const stop of stops.splice(0)) await stop()
  })

  /** Wait on the lane without a timer (they are faked): it reads each frame through promises alone. */
  const soon = async (what: string, check: () => boolean): Promise<void> => {
    for (let turn = 0; turn < 50_000; turn++) {
      if (check()) return
      await new Promise((resolve) => setImmediate(resolve))
    }
    throw new Error(`never: ${what}`)
  }

  async function plugged(over: { linked?: string } = {}) {
    const selects: string[] = []
    let socket: WebSocket | null = null
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (protocols) => [...protocols][0] ?? false })
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
    let connections = 0
    wss.on('connection', (ws) => {
      connections++
      socket = ws
      ws.on('message', (raw) => {
        const frame = JSON.parse(raw.toString()) as { type?: string; payload?: { machineId?: string } }
        if (frame.type === 'machine_select') selects.push(String(frame.payload?.machineId))
      })
    })
    stops.push(() => new Promise<void>((resolve) => { for (const client of wss.clients) client.terminate(); wss.close(() => resolve()) }))
    /** The backend has read every select so far: only the newest is answered. */
    const answerNewest = () => socket?.send(JSON.stringify({ type: 'machine_selected', payload: { machineId: selects.at(-1) } }))
    const lines: string[] = []
    const seal = { hello: vi.fn(async () => ({ type: 'e2e_hello', payload: {} })), welcome: vi.fn(async () => true), rekey: vi.fn(), seal: vi.fn(), open: vi.fn(), drop: vi.fn() }
    const link = new DeviceLink({
      auth: { accessToken: async () => 'token' }, backendWsBase: `ws://127.0.0.1:${(wss.address() as { port: number }).port}`,
      computerId: 'this-computer', autonomousEnv: 'test', seal: seal as never,
      peer: (machineId) => (machineId === over.linked ? { machineId, pub: 'PUB', label: 'linked', linkedAt: 1 } as never : null),
      localMachineId: () => 'mine', log: (line) => { lines.push(line) },
    })
    stops.push(() => link.stop())
    const rows = [{ machineId: 'mine', name: 'MacbookPro.local', state: 'ready', authMode: 'remote', local: true }, CLOUD_ROW,
      { machineId: 'unlinked', name: 'not-linked', state: 'ready', authMode: 'remote', local: false }]
    const fleet = new DeviceFleet({ list: { list: () => ({ machines: rows, source: 'backend' as const }), find: (id: string) => rows.find((r) => r.machineId === id) } as never,
      link, hasPeerLink: () => false, log: (line) => { lines.push(line) } })
    // The lane is up from before (the dial was plugged in already): what overlaps is the announces.
    await link.online()
    const host = new DaemonCableHost(wiring({ log: (line: string) => { lines.push(line) } }), fleet)
    const announced = () => lines.filter((line) => line.includes('could not announce'))
    const welcome = (machineId: string) => socket?.send(JSON.stringify({ type: 'e2e_welcome', machineId, payload: {} }))
    const revoke = () => socket?.send(JSON.stringify({ type: 'device_revoked' }))
    const closeWith = (code: number) => socket?.close(code)
    return { host, selects, answerNewest, lines, announced, seal, welcome, revoke, closeWith, connections: () => connections }
  }

  it('logs no "could not announce" for a plug-in that announces through both paths when the backend answers', async () => {
    const { host, selects, answerNewest, announced, lines } = await plugged()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    host.onDialAttached()                       // announces where the dial is, once the lane is up
    const picked = host.selectMachine('mine')   // the dial's own pick on hello, announced too
    expect(await picked).toEqual({ ok: true })
    await soon('the announce', () => selects.length >= 1)
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
    answerNewest()
    await soon('its answer', () => lines.includes('device: machine_selected mine'))
    await vi.advanceTimersByTimeAsync(15_000)
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
    expect(announced()).toEqual([])
    expect(selects).toEqual(['mine'])
  })

  it('announces the machine a select is on its way to, instead of replacing it with the one before', async () => {
    const { host, selects, answerNewest, announced, lines } = await plugged()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const picked = host.selectMachine('cloud-1')
    await soon('the pick', () => selects.length === 1)
    host.onDialAttached()
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
    answerNewest()
    await soon('its answer', () => lines.some((line) => line.startsWith('device: machine_selected')))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await picked).toEqual({ ok: true })
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
    expect(host.selectedMachine()).toBe('cloud-1')
    expect(announced()).toEqual([])
    expect(selects).toEqual(['cloud-1'])
  })

  it('refuses a pick whose session was still being made when the person picked this computer, end to end over the lane', async () => {
    const { host, selects, answerNewest, lines, seal, welcome, announced } = await plugged({ linked: 'cloud-1' })
    const late = host.selectMachine('cloud-1')
    await soon('the pick', () => selects.length === 1)
    answerNewest()
    await soon('its hello', () => seal.hello.mock.calls.length === 1)
    expect(await host.selectMachine('mine')).toEqual({ ok: true })
    await soon('the announce', () => selects.length === 2)
    answerNewest()
    await soon('its answer', () => lines.includes('device: machine_selected mine'))
    welcome('cloud-1')
    expect(await late).toMatchObject({ ok: false, code: 'SUPERSEDED' })
    expect(host.selectedMachine()).toBe('mine')
    expect(announced()).toEqual([])
  })

  it('puts the lane back where the dial is when a refused pick replaced a slow one', async () => {
    // Refused before the lane is asked, so the lane would stay on the machine the person left, and a reconnect return there.
    const { host, selects, answerNewest, lines, seal, welcome, announced } = await plugged({ linked: 'cloud-1' })
    const late = host.selectMachine('cloud-1')
    await soon('the pick', () => selects.length === 1)
    answerNewest()
    await soon('its hello', () => seal.hello.mock.calls.length === 1)
    expect(await host.selectMachine('unlinked')).toMatchObject({ ok: false, code: 'NEEDS_LINK' })
    await soon('the lane told again', () => selects.length === 2)
    answerNewest()
    await soon('its answer', () => lines.includes('device: machine_selected mine'))
    welcome('cloud-1')
    expect(await late).toMatchObject({ ok: false, code: 'SUPERSEDED' })
    expect(selects).toEqual(['cloud-1', 'mine'])
    expect(host.selectedMachine()).toBe('mine')
    expect(announced()).toEqual([])
  })

  describe('a lane that ends during a pick stays ended (review of #2504)', () => {
    /** A pick in its handshake, on a lane about to end. */
    const inHandshake = async () => {
      const up = await plugged({ linked: 'cloud-1' })
      const first = up.host.selectMachine('cloud-1')
      await soon('the pick', () => up.selects.length === 1)
      up.answerNewest()
      await soon('its hello', () => up.seal.hello.mock.calls.length === 1)
      return { ...up, first }
    }

    it('sends no select on the way out of a revoke', async () => {
      const { host, selects, revoke, first } = await inHandshake()
      revoke()
      expect(await first).toMatchObject({ ok: false, code: 'UNREACHABLE' })
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(selects).toEqual(['cloud-1'])
      expect(host.selectedMachine()).toBe('mine')
    })

    it('dials nothing after the backend refuses the lane with 4403, whatever is picked next', async () => {
      const { host, selects, closeWith, connections, lines, first } = await inHandshake()
      closeWith(4403)
      expect(await first).toMatchObject({ ok: false })
      await soon('the refusal', () => lines.some((line) => line.includes('not authorized')))
      expect(await host.selectMachine('unlinked')).toMatchObject({ code: 'NEEDS_LINK' })
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(connections()).toBe(1)
      expect(selects).toEqual(['cloud-1'])
    })
  })

  it('says nothing of an announce a newer pick replaced, and the pick lands', async () => {
    const { host, selects, answerNewest, announced, lines } = await plugged()
    const first = host.selectMachine('cloud-1')
    await soon('the first pick', () => selects.length === 1)
    answerNewest()
    expect(await first).toEqual({ ok: true })
    host.onDialGone()                            // unplugged: the lane goes with it, and comes back at once
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    host.onDialAttached()                        // and back: announces cloud-1, where the dial was
    await soon('the announce', () => selects.length === 2)
    expect(await host.selectMachine('mine')).toEqual({ ok: true })   // and the person picks this computer
    await soon('the pick', () => selects.length === 3)
    answerNewest()
    await soon('its answer', () => lines.includes('device: machine_selected mine'))
    await vi.advanceTimersByTimeAsync(15_000)
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
    expect(announced()).toEqual([])
    expect(selects).toEqual(['cloud-1', 'cloud-1', 'mine'])
    expect(host.selectedMachine()).toBe('mine')
  })
})

/**
 * Diego, 11-02: a pick waiting on a slow machine lands after the person left it. The late answer used to set
 * `selected`, so the check mark moved to a machine nobody had asked for any more. The newest pick decides.
 */
describe('a pick a newer pick replaced', () => {
  const SECOND: FleetMachine = { machineId: 'second', name: 'second-mac', state: 'ready', authMode: 'remote' }
  /** A fleet whose selects wait until the test settles them, in the order they were asked. */
  const slow = () => {
    const asked: Array<{ machineId: string; ok: () => void; fail: (error: Error) => void }> = []
    const fleet = fleetOf([REMOTE, SECOND])
    fleet.select = vi.fn((machineId: string) => new Promise<void>((ok, fail) => { asked.push({ machineId, ok, fail }) }))
    return { fleet, asked }
  }
  const SUPERSEDED = { ok: false, code: 'SUPERSEDED', message: 'Another machine was chosen' }

  it('keeps this computer selected when a pick of another machine lands after a pick of this one', async () => {
    const { fleet, asked } = slow()
    // No machine id yet: nothing is announced, so the lane never hears of the newer pick. The host alone knows of it.
    const host = new DaemonCableHost(wiring({ machineId: () => '' }), fleet)
    const here = host.localMachine().id
    const late = host.selectMachine('other')
    expect(host.pendingPick()).toBe('other')
    expect(await host.selectMachine(here)).toEqual({ ok: true })
    expect(host.pendingPick()).toBe('')
    asked[0]!.ok()
    expect(await late).toEqual(SUPERSEDED)
    expect(host.selectedMachine()).toBe(here)
  })

  it('reports a late failure of a replaced pick as replaced, not as the machine failing', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring({ machineId: () => '' }), fleet)
    const late = host.selectMachine('other')
    await host.selectMachine(host.localMachine().id)
    asked[0]!.fail(new Error('the machine did not answer'))
    expect(await late).toEqual(SUPERSEDED)
  })

  it('lets only the newest of two remote picks move the selection, whichever lands first', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring(), fleet)
    const older = host.selectMachine('other')
    const newer = host.selectMachine('second')
    expect(host.pendingPick()).toBe('second')
    asked[0]!.ok()
    expect(await older).toEqual(SUPERSEDED)
    // Still on its way: the older one's end does not clear it, or a plug-in now would announce the machine before.
    expect(host.pendingPick()).toBe('second')
    expect(host.selectedMachine()).toBe('mine')
    asked[1]!.ok()
    expect(await newer).toEqual({ ok: true })
    expect(host.selectedMachine()).toBe('second')
    expect(host.pendingPick()).toBe('')
  })

  it('answers a person going away and back with the last pick\'s outcome: the first one landing proves nothing', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring({ machineId: () => '' }), fleet)
    const first = host.selectMachine('other')
    await host.selectMachine(host.localMachine().id)
    const third = host.selectMachine('other')
    asked[0]!.ok()
    await new Promise((resolve) => setImmediate(resolve))
    expect(host.selectedMachine()).toBe(host.localMachine().id)
    expect(host.pendingPick()).toBe('other')
    asked[1]!.fail(new Error('the machine did not answer'))
    expect(await third).toMatchObject({ ok: false, code: 'UNREACHABLE' })
    expect(await first).toMatchObject({ ok: false, code: 'UNREACHABLE' })
    expect(host.selectedMachine()).toBe(host.localMachine().id)
  })

  it('answers a first pick ok when the same machine\'s last pick landed before it', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring({ machineId: () => '' }), fleet)
    const first = host.selectMachine('other')
    await host.selectMachine(host.localMachine().id)
    const third = host.selectMachine('other')
    asked[1]!.ok()
    expect(await third).toEqual({ ok: true })
    asked[0]!.ok()
    expect(await first).toEqual({ ok: true })
    expect(host.selectedMachine()).toBe('other')
  })

  it('asks once for two picks of one machine, and gives both its answer', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring(), fleet)
    const first = host.selectMachine('other')
    const second = host.selectMachine('other')
    expect(asked).toHaveLength(1)
    asked[0]!.ok()
    expect([await first, await second]).toEqual([{ ok: true }, { ok: true }])
    expect(host.selectedMachine()).toBe('other')
  })

  it('says where the dial is when a machine refuses a pick that replaced another, and not for a replaced pick failing', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring(), fleet)
    const older = host.selectMachine('other')
    const newest = host.selectMachine('second')
    asked[0]!.fail(new Error('the machine did not answer'))
    await older
    expect(asked.map((a) => a.machineId)).toEqual(['other', 'second'])
    asked[1]!.fail(new FleetError('BILLING', 'second-mac needs a subscription'))
    expect(await newest).toMatchObject({ ok: false, code: 'BILLING' })
    expect(asked.map((a) => a.machineId)).toEqual(['other', 'second', 'mine'])
    asked[2]!.ok()
  })

  it('tells the lane nothing after a refusal with no pick replaced: it never moved', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring(), fleet)
    const pick = host.selectMachine('other')
    asked[0]!.fail(new FleetError('NEEDS_LINK', 'Link it first'))
    expect(await pick).toMatchObject({ code: 'NEEDS_LINK' })
    expect(asked).toHaveLength(1)
  })

  it('tells the lane nothing after a failure that is not a refusal: it may be the lane\'s end', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring(), fleet)
    const older = host.selectMachine('other')
    const newest = host.selectMachine('second')
    asked[1]!.fail(new Error('socket closed (4403)'))
    expect(await newest).toMatchObject({ code: 'UNREACHABLE' })
    asked[0]!.ok()
    await older
    expect(asked).toHaveLength(2)
  })

  it('opens nothing again when a pick fails because the dial was unplugged', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring(), fleet)
    const older = host.selectMachine('other')
    const pick = host.selectMachine('second')
    host.onDialGone()
    asked[1]!.fail(new Error('released'))
    await pick
    asked[0]!.fail(new Error('released'))
    await older
    expect(asked).toHaveLength(2)
    expect(fleet.release).toHaveBeenCalledWith(true)
  })

  it('leaves the lane alone when it says a newer select replaced the pick', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring(), fleet)
    const older = host.selectMachine('other')
    const pick = host.selectMachine('second')
    asked[1]!.fail(new FleetError('SUPERSEDED', 'Another machine was chosen'))
    expect(await pick).toMatchObject({ ok: false, code: 'SUPERSEDED' })
    asked[0]!.ok()
    await older
    expect(asked).toHaveLength(2)
  })

  it('leaves nothing pending when the fleet call fails at once', async () => {
    const { fleet } = slow()
    fleet.select = vi.fn(() => { throw new Error('broken fleet') })
    const host = new DaemonCableHost(wiring(), fleet)
    expect(await host.selectMachine('other')).toMatchObject({ ok: false, code: 'UNREACHABLE' })
    expect(host.pendingPick()).toBe('')
  })

  it('still reports the newest pick\'s own refusal', async () => {
    const { fleet, asked } = slow()
    const host = new DaemonCableHost(wiring(), fleet)
    const pick = host.selectMachine('other')
    asked[0]!.fail(new Error('the machine did not answer'))
    expect(await pick).toMatchObject({ ok: false, code: 'UNREACHABLE' })
    expect(host.pendingPick()).toBe('')
  })
})

/**
 * A plug-in whose first lane open fails — Diego, 11-01: the sign-in refresh failed in a network blip, nothing tried
 * again, and the wheel lost every other Mac until the dial was replugged.
 */
describe('a plug-in whose first lane open fails', () => {
  const stops: Array<() => Promise<void> | void> = []
  afterEach(async () => {
    vi.useRealTimers()
    for (const stop of stops.splice(0)) await stop()
  })
  /** A bare fleet whose online() throws `fails` times, as a token read lost to a blip does, then opens. */
  const failing = (fails: number) => {
    let left = fails
    const fleet = fleetOf([REMOTE])
    fleet.online = vi.fn(async () => { if (left-- > 0) throw Object.assign(new Error('UNAVAILABLE: the sign-in could not be refreshed'), { code: 'TOKEN_UNAVAILABLE' }) })
    fleet.select = vi.fn(async () => {})
    fleet.release = vi.fn()
    return fleet
  }
  const turns = async () => { for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve)) }

  it('opens the lane later, and then announces where the dial is', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fleet = failing(2)
    const log = vi.fn()
    const host = new DaemonCableHost(wiring({ log }), fleet)
    host.onDialAttached()
    await turns()
    expect(fleet.online).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('cable: could not open the lane (TOKEN_UNAVAILABLE)')
    expect(fleet.select).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    await turns()
    expect(fleet.online).toHaveBeenCalledTimes(2)   // failed again: the next try waits longer
    await vi.advanceTimersByTimeAsync(1_999)
    await turns()
    expect(fleet.online).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    await turns()
    expect(fleet.online).toHaveBeenCalledTimes(3)
    expect(fleet.select).toHaveBeenCalledWith('mine')
    // Open now: nothing more is scheduled.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fleet.online).toHaveBeenCalledTimes(3)
  })

  it('stops trying once the dial is unplugged', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fleet = failing(Infinity)
    const host = new DaemonCableHost(wiring(), fleet)
    host.onDialAttached()
    await turns()
    host.onDialGone()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fleet.online).toHaveBeenCalledTimes(1)
  })

  it('stops trying once this computer is signed out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fleet = failing(Infinity)
    let signedIn = true
    const host = new DaemonCableHost(wiring({ signedIn: () => signedIn }), fleet)
    host.onDialAttached()
    await turns()
    signedIn = false
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fleet.online).toHaveBeenCalledTimes(1)
  })

  it('announces nothing for an open that lands after the dial was unplugged', async () => {
    let finish: () => void = () => {}
    const fleet = failing(0)
    fleet.online = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const host = new DaemonCableHost(wiring(), fleet)
    host.onDialAttached()
    await turns()
    host.onDialGone()
    finish()
    await turns()
    expect(fleet.select).not.toHaveBeenCalled()
  })

  it('keeps one retry for a replug while one is waiting, not two', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fleet = failing(Infinity)
    const host = new DaemonCableHost(wiring(), fleet)
    host.onDialAttached()
    await turns()
    host.onDialAttached()   // the session re-reports the dial without an unplug in between
    await turns()
    expect(fleet.online).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    await turns()
    expect(fleet.online).toHaveBeenCalledTimes(3)
  })

  it('stops at once when the session is over, and says why', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fleet = failing(0)
    fleet.online = vi.fn(async () => { throw Object.assign(new Error('sign in again'), { code: 'SESSION_OVER' }) })
    const log = vi.fn()
    const host = new DaemonCableHost(wiring({ log }), fleet)
    host.onDialAttached()
    await turns()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fleet.online).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('cable: could not open the lane (SESSION_OVER) — other machines are unavailable until the next sign-in')
    expect(log).not.toHaveBeenCalledWith('cable: trying the cloud lane again')
  })

  it('leaves a socket that failed to the lane\'s own reconnect: one backoff, not two', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fleet = failing(0)
    fleet.online = vi.fn(async () => { throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }) })
    const log = vi.fn()
    const host = new DaemonCableHost(wiring({ log }), fleet)
    host.onDialAttached()
    await turns()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fleet.online).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('cable: could not open the lane (ECONNREFUSED)')
  })

  it('runs one backoff over the real lane when the backend is down at the first plug-in', async () => {
    // Port 1: every dial is refused at once, as with the backend down. An unprivileged process cannot listen there,
    // where a port freed a moment ago could be taken by another listener before the dial.
    const lines: string[] = []
    const link = new DeviceLink({
      auth: { accessToken: async () => 'token' }, backendWsBase: 'ws://127.0.0.1:1',
      computerId: 'this-computer', autonomousEnv: 'test',
      seal: { hello: vi.fn(), welcome: vi.fn(), rekey: vi.fn(), seal: vi.fn(), open: vi.fn(), drop: vi.fn() } as never,
      peer: () => null, localMachineId: () => 'mine', log: (line) => { lines.push(line) },
    })
    stops.push(() => link.stop())
    const rows = [{ machineId: 'mine', name: 'MacbookPro.local', state: 'ready', authMode: 'remote', local: true }]
    const fleet = new DeviceFleet({ list: { list: () => ({ machines: rows, source: 'backend' as const }), find: (id: string) => rows.find((r) => r.machineId === id) } as never,
      link, hasPeerLink: () => false, log: (line) => { lines.push(line) } })
    const host = new DaemonCableHost(wiring({ log: (line: string) => { lines.push(line) } }), fleet)
    host.onDialAttached()
    await new Promise((resolve) => setTimeout(resolve, 3_500))   // the first dial, then the lane's own at 1 s and 3 s
    const dials = lines.filter((line) => line.startsWith('device: connecting'))
    expect(dials.length).toBeGreaterThanOrEqual(2)   // the lane did try again by itself
    expect(dials.length).toBeLessThanOrEqual(3)
    expect(lines).not.toContain('cable: trying the cloud lane again')
  }, 10_000)

  it('opens the real lane later when its first token read throws', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (protocols) => [...protocols][0] ?? false })
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
    const frames: Array<{ type?: string; payload?: { machineId?: string } }> = []
    wss.on('connection', (ws) => { ws.on('message', (raw) => { frames.push(JSON.parse(raw.toString())) }) })
    stops.push(() => new Promise<void>((resolve) => { for (const client of wss.clients) client.terminate(); wss.close(() => resolve()) }))
    let fails = 1
    const lines: string[] = []
    const link = new DeviceLink({
      auth: { accessToken: async () => { if (fails-- > 0) throw new Error('UNAVAILABLE'); return 'token' } },
      backendWsBase: `ws://127.0.0.1:${(wss.address() as { port: number }).port}`,
      computerId: 'this-computer', autonomousEnv: 'test',
      seal: { hello: vi.fn(), welcome: vi.fn(), rekey: vi.fn(), seal: vi.fn(), open: vi.fn(), drop: vi.fn() } as never,
      peer: () => null, localMachineId: () => 'mine', log: (line) => { lines.push(line) },
    })
    stops.push(() => link.stop())
    const rows = [{ machineId: 'mine', name: 'MacbookPro.local', state: 'ready', authMode: 'remote', local: true }]
    const fleet = new DeviceFleet({ list: { list: () => ({ machines: rows, source: 'backend' as const }), find: (id: string) => rows.find((r) => r.machineId === id) } as never,
      link, hasPeerLink: () => false, log: (line) => { lines.push(line) } })
    const host = new DaemonCableHost(wiring({ log: (line: string) => { lines.push(line) } }), fleet)
    host.onDialAttached()
    const deadline = Date.now() + 4_000
    while (!frames.some((frame) => frame.type === 'machine_select')) {
      if (Date.now() > deadline) throw new Error(`the lane never opened: ${lines.join(' | ')}`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(lines).toContain('cable: could not open the lane (TOKEN_UNAVAILABLE)')
    expect(frames.filter((frame) => frame.type === 'machines_watch')).toHaveLength(1)
    expect(frames.find((frame) => frame.type === 'machine_select')?.payload?.machineId).toBe('mine')
    expect(link.status()).toBe('ready')
  }, 10_000)
})

describe('the local clock', () => {
  it("is this computer's offset and hour cycle", () => {
    expect(new DaemonCableHost(wiring()).localClock()).toEqual({ offsetMin: localOffsetMin(Date.now()), h24: hour24() })
  })
})

// Words to a busy agent outside a Harness pane are held and typed once at its prompt (#5177), for each family of sources
// that refuses a busy one: pushed by the source's own change, never polled.
describe('sendTurn to a busy agent outside Harness', () => {
  const FAMILIES = ['observed', 'herdr-app', 'herdr', 'cmux', 'opencode'] as const
  const BUSY = 'api is busy. Say it when it is done.'

  function setup(family: string) {
    const listeners = new Set<() => void>()
    let agent: HostAgent | undefined = { id: 'o1', engine: 'claude', sessionId: 's-o1', name: 'api', host: family, app: family,
      state: 'working', lastActivityAt: 0, unseenDone: false }
    const typed: string[] = []
    let gate: Promise<void> | undefined
    const send = vi.fn(async (to: HostAgent, text: string, _what?: SendKind): Promise<SendResult> => {
      if (gate) await gate
      if (!agent || agent.sessionId !== to.sessionId) return { ok: false, reason: 'api did not answer.' }
      if (agent.state === 'needs-you') return { ok: false, reason: `api is waiting for your answer in ${family}.` }
      if (agent.state === 'working') return { ok: false, reason: BUSY, busy: true }
      typed.push(text)
      return { ok: true }
    })
    const source: HostSource = { id: family, list: () => agent ? [{ ...agent }] : [],
      capabilities: () => ({ status: true, voice: true, focus: false, answer: false }), send,
      onChange: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } } }
    const timers: Array<{ ms: number; run: () => void; cancelled: boolean }> = []
    const w = wiring({ appTimer: (ms, run) => {
      const timer = { ms, run: () => { timer.cancelled = true; run() }, cancelled: false }
      timers.push(timer)
      return () => { timer.cancelled = true }
    } })
    const host = new DaemonCableHost(w, fleetOf([]))
    host.setRegistry(new HostRegistry([host.harness, source]))
    const said: string[] = []
    const tell = { device: 'dial-1', say: (line: ToastLine) => { said.push(toastText(line)) } }
    const change = (over: Partial<HostAgent> | null) => {
      agent = over === null ? undefined : agent && { ...agent, ...over }
      for (const listener of [...listeners]) listener()
    }
    const hold = () => {
      let open!: () => void
      gate = new Promise((resolve) => { open = resolve })
      return () => { gate = undefined; open() }
    }
    return { host, w, send, typed, said, tell, change, hold, listeners, live: () => timers.filter((t) => !t.cancelled) }
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  // #6367: held in memory alone, so a restart would lose them.
  it('tells how long its words may still wait, and 0 once they went', async () => {
    const s = setup('herdr'), told: Array<[object, number]> = []
    s.w.voiceOpen = (who, forMs) => { told.push([who, forMs]) }
    await s.host.sendTurn('o1', 'run the tests', undefined, s.tell)
    expect(told).toHaveLength(1)
    expect(told[0][0]).toBe(s.host)
    expect(told[0][1]).toBeGreaterThan(9 * 60_000)
    expect(told[0][1]).toBeLessThanOrEqual(10 * 60_000)
    const open = s.hold()
    s.change({ state: 'idle' })
    await settle()
    expect(told, 'still being typed').toHaveLength(1)
    open()
    await settle()
    expect(s.typed).toEqual(['run the tests'])
    expect(told.at(-1)).toEqual([s.host, 0])
  })

  describe.each(FAMILIES)('%s', (family) => {
    it('is queued at once, types nothing while it works, and sends once when its prompt shows', async () => {
      const s = setup(family)
      expect(await s.host.sendTurn('o1', 'run the tests', undefined, s.tell)).toEqual({ ok: true, queued: true })
      expect(s.said).toEqual(['Queued for api.'])
      s.change({ lastActivityAt: 3 })
      await settle()
      expect(s.send).toHaveBeenCalledTimes(1)
      s.change({ state: 'idle' })
      await settle()
      expect(s.typed).toEqual(['run the tests'])
      expect(s.said.at(-1)).toBe('Sent to api.')
      s.change({ state: 'done' })
      await settle()
      expect(s.send).toHaveBeenCalledTimes(2)
      expect(s.listeners.size).toBe(0)
    })

    it('a second change while the held send is under way sends nothing more', async () => {
      const s = setup(family)
      await s.host.sendTurn('o1', 'run the tests', undefined, s.tell)
      const open = s.hold()
      s.change({ state: 'idle' })
      s.change({ lastActivityAt: 9 })
      open()
      await settle()
      expect(s.typed).toEqual(['run the tests'])
      expect(s.send).toHaveBeenCalledTimes(2)
    })

    it('another session in its place, or none: dropped, the device told, nothing typed', async () => {
      const s = setup(family)
      await s.host.sendTurn('o1', 'run the tests', undefined, s.tell)
      s.change({ sessionId: 's-other', state: 'idle' })
      await settle()
      expect(s.send).toHaveBeenCalledTimes(1)
      expect(s.said.at(-1)).toBe('Not sent: api is gone.')
      const t = setup(family)
      await t.host.sendTurn('o1', 'run the tests', undefined, t.tell)
      t.change(null)
      await settle()
      expect(t.said.at(-1)).toBe('Not sent: api is gone.')
      expect([s.typed, t.typed]).toEqual([[], []])
    })

    it('expires by the injected timer', async () => {
      const s = setup(family)
      await s.host.sendTurn('o1', 'run the tests', undefined, s.tell)
      expect(s.live()).toHaveLength(1)
      s.live()[0].run()
      expect(s.said.at(-1)).toBe('Not sent: api stayed busy.')
      s.change({ state: 'idle' })
      await settle()
      expect(s.typed).toEqual([])
    })

    it('newer words replace the held ones, without asking the source again', async () => {
      const s = setup(family)
      await s.host.sendTurn('o1', 'run the tests', undefined, s.tell)
      expect(await s.host.sendTurn('o1', 'run the linter', undefined, s.tell)).toEqual({ ok: true, queued: true })
      expect(s.send).toHaveBeenCalledTimes(1)
      expect(s.said).toContain('Replaced by your newer words.')
      s.change({ state: 'idle' })
      await settle()
      expect(s.typed).toEqual(['run the linter'])
    })

    it('a retry of the same words is sent once', async () => {
      const s = setup(family)
      await s.host.sendTurn('o1', 'run the tests', 'card', s.tell)
      expect(await s.host.sendTurn('o1', 'run the tests', 'card', s.tell)).toEqual({ ok: true, queued: true })
      s.change({ state: 'idle' })
      await settle()
      expect(s.typed).toEqual(['run the tests'])
      expect(s.send.mock.calls.map(([, , what]) => what)).toEqual(['card', 'card'])
    })

    it('a waiting prompt is refused as before, and nothing is held', async () => {
      const s = setup(family)
      s.change({ state: 'needs-you' })
      expect(await s.host.sendTurn('o1', 'yes', undefined, s.tell)).toEqual({ ok: false, machine: '',
        reason: `api is waiting for your answer in ${family}.`, message: `api is waiting for your answer in ${family}.` })
      expect(s.listeners.size).toBe(0)
    })

    // Words wait for its prompt, and a prompt opens in the terminal: newer words are refused as they were with none
    // waiting, never held in place of them, and the held go once at its prompt.
    it('a prompt that opens while words wait refuses newer words as before, and the held go once at its prompt', async () => {
      const s = setup(family)
      await s.host.sendTurn('o1', 'run the tests', undefined, s.tell)
      s.change({ state: 'needs-you' })
      const waiting = `api is waiting for your answer in ${family}.`
      expect(await s.host.sendTurn('o1', 'yes', undefined, s.tell)).toEqual({ ok: false, machine: '', reason: waiting, message: waiting })
      expect(s.said).toEqual(['Queued for api.'])
      s.change({ state: 'idle' })
      await settle()
      expect(s.typed).toEqual(['run the tests'])
      expect(s.said.at(-1)).toBe('Sent to api.')
    })
  })

  it('a device holding its share is refused', async () => {
    const s = setup('herdr')
    const tell = { device: 'dial-1', say: () => {} }
    const sources: HostSource[] = [1, 2, 3, 4].map((n) => ({ id: 'herdr', capabilities: () => ({ status: true, voice: true, focus: false, answer: false }),
      list: () => [{ id: `x${n}`, engine: 'claude', sessionId: `s-x${n}`, name: `x${n}`, host: 'herdr', app: 'herdr', state: 'working' as const,
        lastActivityAt: 0, unseenDone: false }],
      send: async () => ({ ok: false as const, reason: BUSY, busy: true as const }), onChange: () => () => {} }))
    s.host.setRegistry(new HostRegistry([s.host.harness, ...sources]))
    for (const n of [1, 2, 3]) expect(await s.host.sendTurn(`x${n}`, 'go', undefined, tell)).toEqual({ ok: true, queued: true })
    expect(await s.host.sendTurn('x4', 'go', undefined, tell))
      .toEqual({ ok: false, machine: '', reason: '3 answers are waiting already.', message: '3 answers are waiting already.' })
  })

  it('a held send is marked on its way, as the first was', async () => {
    const s = setup('herdr')
    const told: unknown[] = []
    s.w.wordsOut = (agentId, what) => {
      told.push(['out', agentId, what])
      return (refused) => { told.push(['answered', refused]) }
    }
    await s.host.sendTurn('o1', 'run the tests', undefined, s.tell)
    s.change({ state: 'idle' })
    await settle()
    const OUT = observedAgentId('claude', 's-o1')
    expect(told).toEqual([['out', OUT, 'plain'], ['answered', false], ['out', OUT, 'plain'], ['answered', false]])
  })

  it('the log gives the id, the length and the outcome, never the words', async () => {
    const s = setup('cmux')
    await s.host.sendTurn('o1', 'the secret plan', undefined, s.tell)
    s.change({ state: 'idle' })
    await settle()
    const lines = vi.mocked(s.w.log).mock.calls.map(([line]) => line)
    expect(lines).toEqual(['cable: outside hold · held o1 · 15 chars · queued', 'cable: outside hold · sent o1 · 15 chars · ok'])
  })

  it('a reply and a Clarify carry the device\'s tell to the desk', async () => {
    const s = setup('herdr')
    const pin = { id: '0a1b2c3d', agentId: 'o1', session: 's-o1', engine: 'claude' } as unknown as ReplyPin
    s.w.sendReply = vi.fn(async () => ({ ok: true as const, queued: true as const }))
    s.w.clarify = vi.fn(async () => ({ ok: true as const, agentId: 'o1' }))
    expect(await s.host.sendReply(pin, 'ship it', s.tell)).toEqual({ ok: true, queued: true })
    expect(await s.host.clarify('0a1b2c3d', s.tell)).toEqual({ ok: true, agentId: 'o1' })
    expect(s.w.sendReply).toHaveBeenCalledExactlyOnceWith(pin, 'ship it', s.tell)
    expect(s.w.clarify).toHaveBeenCalledExactlyOnceWith('0a1b2c3d', s.tell)
  })
})

// #6063: a command's card on the dial is `Allow: ` and the command (the PO), in the 255 bytes the round dial's question
// screen keeps (ui_habitat.c `prompt[256]`). Past them it is sent cut, and its yes is the apps'.
describe('cableQuestionFor a command\'s card', () => {
  const shaped = (q: string, options: string[]) => [{ key: q, q, options, multi: false, canText: false }]
  const frame = (command: string, whole = true, options = ['Yes', 'Yes, and always allow access to /work from this project', 'No']) =>
    ({ type: 'commander_question', agentId: 'a1', payload: { requestId: 'q_1', questions: shaped(`Approve Bash command: ${command}`, options),
      permission: { dialog: 'Bash command', resolution: 'desktop', command, whole } } })
  const asked = (f: Parameters<typeof cableQuestionFor>[0]) => (cableQuestionFor(f)!.questions as ReturnType<typeof shaped>)[0]

  it('reads `Allow: ` and the command alone, its key and rows as the core asked', () => {
    expect(asked(frame('touch ordinary.txt'))).toEqual({ key: 'Approve Bash command: touch ordinary.txt', q: 'Allow: touch ordinary.txt',
      options: ['Yes', 'Yes, and always allow access to /work from this project', 'No'], multi: false, canText: false })
  })

  it('255 bytes fit as they are; one more is cut on a whole letter, and every yes is the apps\'', () => {
    const fits = `echo ${'é'.repeat(122)}` // 7 + 5 + 244 = 256 bytes with `Allow: `: one over
    expect(Buffer.byteLength(`Allow: ${fits.slice(0, -1)}`)).toBe(254)
    expect(asked(frame(fits.slice(0, -1) + 'x')).q).toBe(`Allow: ${fits.slice(0, -1)}x`)
    const long = asked(frame(fits))
    expect(Buffer.byteLength(long.q)).toBeLessThanOrEqual(255)
    expect(long.q.endsWith('…')).toBe(true)
    expect(long.q).not.toMatch(/\uFFFD/)
    expect(long.options).toEqual(['Yes (in the app)', 'Yes, and always allow access to /work from this project (in the app)', 'No'])
  })

  it('a row already answered on the computer stays so, and a question that is no command\'s is as the core asked', () => {
    const f = frame('x'.repeat(300), false, ['Yes (answer on the computer)', 'No'])
    expect(asked(f).options).toEqual(['Yes (answer on the computer)', 'No'])
    const plain = { ...frame('ls'), payload: { ...frame('ls').payload, permission: { dialog: 'Edit file', resolution: 'desktop' } } }
    expect(asked(plain).q).toBe('Approve Bash command: ls')
  })
})
