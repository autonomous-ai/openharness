import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { heardClip } from './__fixtures__/heardClip.js'
import { CableFleet as SourceFleet, testDialDiscovery, type CableFleetOptions, type EyeDock } from './cableFleet.js'
import { CableSession, SHOWN_ONLY_PREFIX, type CableHost, type CablePort } from './cableSession.js'
import { CableDecoder, CableType, encodeCableFrame } from './cableFrame.js'
import { DialLog } from './dialLog.js'
import { DialVerdicts } from './dialPortVerdicts.js'
import { createEyeLink } from './eye/eyeLink.js'
import type { NeedRow } from './needs.js'
import type { Transcription } from './voiceSegments.js'
import { completeFlash } from '../lib/flashRecovery.js'
import type { UnreadNotification } from '../lib/notificationRead.js'
import { createDarwinDialFinder, isEyePort, parseDarwinDialPorts, portInUse, type DialPort } from './serial.js'

// Run the same two-device scenarios against the staged helper before deployment.
const CableFleet: typeof SourceFleet = process.env.HARNESS_TEST_USB_FLEET
  ? (await import(pathToFileURL(process.env.HARNESS_TEST_USB_FLEET).href)).CableFleet : SourceFleet
/** The host's answer: the words, and no fallback offered (#5574). */
const transcription = (transcript: string): Transcription => ({ transcript, fallback: false })
const device = (path: string, serialNumber: string): DialPort => ({ path, serialNumber, vendorId: 0x303a, productId: 0x1001 })

class Peer implements CablePort {
  isOpen = true
  sent: Record<string, unknown>[] = []
  private decoder = new CableDecoder()
  constructor(readonly path: string, private onData: (chunk: Buffer) => void, private onClosed: (why: string) => void) {}
  async write(bytes: Uint8Array) { this.decoder.feed(bytes, frame => {
    if (frame.type === CableType.Json) this.sent.push(JSON.parse(Buffer.from(frame.payload).toString()))
  }) }
  async close(why = 'disconnected') { if (this.isOpen) { this.isOpen = false; this.onClosed(why) } }
  say(message: Record<string, unknown>) { this.onData(Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(message))))) }
  raw(bytes: Buffer) { this.onData(bytes) }
  pcm(value: number) { for (const frame of heardClip(value)) this.onData(Buffer.from(encodeCableFrame(CableType.Pcm, frame))) }
}

function fixture(extra: Partial<CableFleetOptions> = {}, Log: typeof DialLog = DialLog, Session: typeof CableSession = CableSession) {
  let present = [device('/dev/tim', 'AA:01'), device('/dev/tux', 'BB:02')]
  const ports: Peer[] = []
  const host: CableHost = {
    localMachine: () => ({ id: 'local', name: 'Fixture' }),
    listMachines: async () => ({ machines: [], source: 'backend' }),
    selectedMachine: () => 'local', selectMachine: async () => ({ ok: true }),
    listSwarms: () => ({ selected: 'tab', swarms: [], tiles: [] }), listUnread: () => [],
    selectSwarm: vi.fn(), appName: () => 'harness', voiceLang: () => 'en',
    listAgents: async () => [{ id: 'a', name: 'A', engine: 'codex' }], agentTotal: () => 1,
    activeSwarm: () => 'tab', describe: () => ({ name: 'A', engine: 'codex', machine: 'local' }),
    sendTurn: vi.fn(), stopTurn: vi.fn(), scrolled: vi.fn(), answer: vi.fn(), focus: vi.fn(),
    openAgent: vi.fn(), forkAgent: async () => ({ ok: true, agentId: 'fork' }), updateAgent: vi.fn(),
    listModels: async () => [], recentSummaries: async () => [],
    transcribe: vi.fn(async pcm => transcription(`audio-${pcm[0]}`)),
    route: async () => ({ agentId: 'a', confidence: 1, reason: 'fixture' }), log: vi.fn(),
    onDialAttached: vi.fn(), onDialGone: vi.fn(), onDialStatus: vi.fn(),
  }
  const logs = mkdtempSync(join(tmpdir(), 'usb-fleet-'))
  const options = {
    canUseUsb: vi.fn((_dialHere: boolean) => true),
    // Nobody else holds these ports. The default asks `lsof`, a process per port per scan, which on a
    // loaded machine outlasts the second a test waits for both dials.
    inUse: vi.fn(async (_path: string) => false),
    discover: vi.fn(async () => present), intervalMs: 60_000,
    open: vi.fn(async (path: string, onData: (chunk: Buffer) => void, onClosed: (why: string) => void) => {
      const port = new Peer(path, onData, onClosed); ports.push(port); return port
    }),
  }
  const fleet = new CableFleet(Session, host, logs, Log, { ...options, ...extra })
  async function start() { fleet.start(); await vi.waitFor(() => expect(ports).toHaveLength(2)); await greet(ports) }
  async function greet(peers: Peer[]) {
    for (const p of peers) p.say({ t: 'hello', product: 'harness', mac: p.path, fw: 'fixture', proto: 3 })
    await vi.waitFor(() => { for (const p of peers) expect(p.sent.some(m => m.t === 'agents.end')).toBe(true) })
  }
  return { fleet, host, ports, options, logs, start, greet, setPorts: (p: DialPort[]) => { present = p } }
}

describe('the end-to-end suite\'s dial', () => {
  it('is found at the pseudo-terminal it names, and nothing is changed without one', async () => {
    expect(testDialDiscovery(undefined)).toEqual({})
    expect(testDialDiscovery('')).toEqual({})
    const { discover } = testDialDiscovery('/dev/ttys042')
    expect(await discover!()).toEqual([{ path: '/dev/ttys042', vendorId: 0x303a, productId: 0x1001, serialNumber: 'E2E-DIAL' }])
  })

  it('are the pseudo-terminals a file lists, read at every scan, so a test can plug and unplug them', async () => {
    let listed = '[{"path":"/dev/ttys001","serial":"E2E-1"},{"path":"/dev/ttys002","serial":"E2E-2"},{"path":7},null]'
    const { discover } = testDialDiscovery('/tmp/dials.json', () => listed)
    expect((await discover!()).map((port) => [port.path, port.serialNumber])).toEqual([['/dev/ttys001', 'E2E-1'], ['/dev/ttys002', 'E2E-2']])
    listed = '{"not": "a list"}'
    expect(await discover!()).toEqual([])
    listed = 'half a file'
    expect(await discover!()).toEqual([])
  })
})

describe('what a dial\'s log and the scan say of a disconnect (#6454)', () => {
  it('tells how long the dial has been up and why it started, each dial apart, and never the line', async () => {
    const f = fixture()
    const heard: unknown[][] = []
    f.host.onDialHeard = (...said) => { heard.push([f.fleet.dialNow(), ...said]) }
    await f.start()
    f.ports[0].raw(Buffer.from(encodeCableFrame(CableType.Log, Buffer.from('W (2321) boot: reset reason: PANIC'))))
    f.ports[1].raw(Buffer.from(encodeCableFrame(CableType.Log, Buffer.from('I (5000) wifi: a private word'))))
    f.ports[1].raw(Buffer.from(encodeCableFrame(CableType.Log, Buffer.from('no time on this line'))))
    expect(heard).toEqual([['AA:01', { up: 2321, reset: 'crash' }], ['BB:02', { up: 5000 }]])
    await f.fleet.stop()
  })

  it('takes a scan over 3 minutes late for the computer\'s sleep, and a slow one for none', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    const f = fixture({ intervalMs: 5 })
    const slept: number[][] = []
    f.host.onSlept = (from, to) => { slept.push([from, to]) }
    f.fleet.start()
    const scans = async () => { const n = f.options.discover.mock.calls.length; await vi.waitFor(() => expect(f.options.discover.mock.calls.length).toBeGreaterThan(n + 1)) }
    await scans()
    const from = Date.now()
    vi.setSystemTime(from + 170_000); await scans()
    expect(slept).toEqual([])
    vi.setSystemTime(from + 170_000 + 3_600_000); await scans()
    expect(slept).toHaveLength(1)
    const [began, ended] = slept[0]!
    expect(began).toBeGreaterThanOrEqual(from + 170_000)
    expect(began).toBeLessThan(from + 171_000)
    expect(ended).toBeGreaterThanOrEqual(from + 170_000 + 3_600_000)
    expect(ended).toBeLessThan(from + 171_000 + 3_600_000)
    await f.fleet.stop()
  })
  // Linux's timers stand still in a sleep: a dial may be back before the scan that is late.
  it('tells the sleep before a line that comes ahead of the late scan', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    const f = fixture(), told: string[] = []
    f.host.onSlept = () => { told.push('slept') }
    f.host.onDialHeard = () => { told.push('heard') }
    await f.start()
    vi.setSystemTime(Date.now() + 3_600_000)
    for (let i = 0; i < 2; i++) f.ports[0].raw(Buffer.from(encodeCableFrame(CableType.Log, Buffer.from('I (5000) max: alive'))))
    expect(told).toEqual(['slept', 'heard', 'heard'])
    await f.fleet.stop()
  })
})

describe('the dial whose input is handled', () => {
  it('is named through what its host call waits on, each dial apart, and none outside a call', async () => {
    const f = fixture()
    const told: Array<[string, string | undefined, string | undefined]> = []
    f.host.stopTurn = async (agentId) => {
      const before = f.fleet.dialNow()
      await new Promise((resolve) => setTimeout(resolve, 5))
      told.push([agentId, before, f.fleet.dialNow()])
      return true
    }
    await f.start()
    expect(f.fleet.dialNow()).toBeUndefined()
    f.ports[0].say({ t: 'turn.stop', agentId: 'a' }); f.ports[1].say({ t: 'turn.stop', agentId: 'b' })
    await vi.waitFor(() => expect(told).toHaveLength(2))
    expect(told.sort()).toEqual([['a', 'AA:01', 'AA:01'], ['b', 'BB:02', 'BB:02']])
    await f.fleet.stop()
  })
})

describe('one dial failing', () => {
  it('is dropped alone after five faults, its port looked at again after a wait, while the other dial goes on', async () => {
    const f = fixture({ faults: new Set(['dial.AA:01']), dropBackoffMs: 300 })
    const scan = () => (f.fleet as unknown as { scan(): Promise<void> }).scan()
    // The wait is stamped with Date.now(): a held clock, set by hand, keeps a loaded machine's
    // stalls from running the wait out before the scan that must find it still on.
    vi.useFakeTimers({ toFake: ['Date'] })
    // The faults land after vi.waitFor has moved the held clock a poll or more, so the wait's start is
    // read where the fleet stamps it: the drop's log line is written in that same call.
    let at = 0
    vi.mocked(f.host.log).mockImplementation((line: string) => { if (line.includes(' dropped ')) at = Date.now() })
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      const [faulty, healthy] = f.ports
      await f.greet([healthy])
      // Every greeting the faulty dial sends fails in its session, as its firmware greets on a cadence.
      for (let i = 0; i < 5; i++) faulty.say({ t: 'hello', product: 'harness', mac: faulty.path, fw: 'fixture', proto: 3 })
      await vi.waitFor(() => expect(faulty.isOpen).toBe(false))
      expect(f.host.log).toHaveBeenCalledWith(expect.stringMatching(/cable: \/dev\/tim dropped \(5 faults in a minute: Error\) — this dial alone; its port is looked at again in 0 s \[usb AA:01\]/))
      // The other dial is untouched: still attached, still told the desk's work.
      expect(healthy.isOpen).toBe(true)
      healthy.sent.length = 0
      await f.fleet.turnStarted('a', 'working')
      await vi.waitFor(() => expect(healthy.sent.some((m) => m.t === 'turn.started')).toBe(true))
      expect(f.fleet.isConnected).toBe(true)
      // Not before its wait is over; then it is opened again. Absolute times: vi.waitFor moves a faked clock per poll.
      vi.setSystemTime(at + 299)
      await scan()
      expect(f.ports).toHaveLength(2)
      vi.setSystemTime(at + 300)
      await scan()
      expect(f.ports).toHaveLength(3)
    } finally { vi.useRealTimers(); await f.fleet.stop() }
  })

  it('is dropped at once when it floods the port with what no dial sends, and waits longer each time it does again', async () => {
    const f = fixture({ dropBackoffMs: 100 })
    const scan = () => (f.fleet as unknown as { scan(): Promise<void> }).scan()
    // Held, as in the test above. A flood is dropped within raw(), so the clock read just before it is the wait's start.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await f.start()
      const [flooding, healthy] = f.ports
      let at = Date.now()
      flooding.raw(Buffer.alloc(70 * 1024, 0x41))
      await vi.waitFor(() => expect(flooding.isOpen).toBe(false))
      expect(f.host.log).toHaveBeenCalledWith(expect.stringMatching(/cable: flooded · 716\d\d B that are no frames in a second, more than a dial sends/))
      expect(f.host.log).toHaveBeenCalledWith(expect.stringMatching(/\/dev\/tim dropped \(flooding the port\) — this dial alone; its port is looked at again in 0 s/))
      expect(healthy.isOpen).toBe(true)
      vi.setSystemTime(at + 99)
      await scan()
      expect(f.ports).toHaveLength(2)
      vi.setSystemTime(at + 100)
      await scan()
      expect(f.ports).toHaveLength(3)
      // Again, soon after: the wait doubles.
      at = Date.now()
      f.ports[2].raw(Buffer.alloc(70 * 1024, 0x41))
      await vi.waitFor(() => expect(f.host.log).toHaveBeenCalledWith(expect.stringMatching(/\/dev\/tim dropped .* looked at again in 0 s/)))
      await vi.waitFor(() => expect(f.ports[2].isOpen).toBe(false))
      vi.setSystemTime(at + 199)
      await scan()
      expect(f.ports).toHaveLength(3)
      vi.setSystemTime(at + 200)
      await scan()
      expect(f.ports).toHaveLength(4)
    } finally { vi.useRealTimers(); await f.fleet.stop() }
  })

  it('is dropped for a flood of frames, or for frames that take the decoder too long', async () => {
    const f = fixture({ dropBackoffMs: 60_000 })
    try {
      await f.start()
      const [chatty, healthy] = f.ports
      const ping = Buffer.from(encodeCableFrame(CableType.Json, Buffer.from('{"t":"pong"}')))
      chatty.raw(Buffer.concat(Array.from({ length: 2_100 }, () => ping)))
      await vi.waitFor(() => expect(chatty.isOpen).toBe(false))
      expect(f.host.log).toHaveBeenCalledWith(expect.stringMatching(/\d{4} frames in a second, more than a dial sends/))
      expect(healthy.isOpen).toBe(true)
      const budget = CableSession.BUDGET.decodeMs
      ;(CableSession.BUDGET as { decodeMs: number }).decodeMs = -1
      try {
        healthy.say({ t: 'pong' })
        await vi.waitFor(() => expect(healthy.isOpen).toBe(false))
        expect(f.host.log).toHaveBeenCalledWith(expect.stringMatching(/ms of decoding in a second/))
      } finally { (CableSession.BUDGET as { decodeMs: number }).decodeMs = budget }
    } finally { await f.fleet.stop() }
  })

  it('keeps its own fault when what it sends throws as it is read, and the process goes on', async () => {
    class ThrowingLog extends DialLog { device(): boolean { throw new Error('the log could not be written') } }
    const f = fixture({ dropBackoffMs: 60_000 }, ThrowingLog)
    try {
      await f.start()
      const [noisy, quiet] = f.ports
      for (let i = 0; i < 5; i++) noisy.raw(Buffer.from(encodeCableFrame(CableType.Log, Buffer.from('I (12) boot: line'))))
      await vi.waitFor(() => expect(noisy.isOpen).toBe(false))
      expect(f.host.log).toHaveBeenCalledWith(expect.stringContaining('cable: fault · Error'))
      expect(quiet.isOpen).toBe(true)
    } finally { await f.fleet.stop() }
  })
})

describe('the computer unlocked (#5553)', () => {
  // Two apps may each tell it, and tell it again to a new devices process: a repeat would light a glass the person
  // turned off with the button (#6434).
  it('wakes each dial that says wake once, and drops every repeat until the computer locks', async () => {
    const f = fixture()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      const [pro, old] = f.ports
      pro.say({ t: 'hello', product: 'harness', mac: pro.path, fw: 'fixture', proto: 3, board: 'pro', wake: 'v1' })
      old.say({ t: 'hello', product: 'harness', mac: old.path, fw: 'fixture', proto: 3, board: 'pro' })
      await vi.waitFor(() => { for (const p of f.ports) expect(p.sent.some(m => m.t === 'agents.end')).toBe(true) })
      const wakes = () => f.ports.map(p => p.sent.filter(m => m.t === 'wake').length)
      const said = () => vi.mocked(f.host.log).mock.calls.map(([line]) => line).filter(line => line.includes('unlock wake'))
      const at = Date.now()
      await f.fleet.wake()
      await f.fleet.wake()
      vi.setSystemTime(at + 3_600_000)
      await f.fleet.wake()
      expect(wakes()).toEqual([1, 0])
      expect(said()).toEqual(['cable: unlock wake · dials=1'])
      await f.fleet.sleep()
      await f.fleet.wake()
      expect(wakes()).toEqual([2, 0])
    } finally { vi.useRealTimers(); await f.fleet.stop() }
  })

  it('wakes each dial once for two unlocks in flight at once', async () => {
    const f = fixture()
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      for (const p of f.ports) p.say({ t: 'hello', product: 'harness', mac: p.path, fw: 'fixture', proto: 3, board: 'pro', wake: 'v1' })
      await vi.waitFor(() => { for (const p of f.ports) expect(p.sent.some(m => m.t === 'agents.end')).toBe(true) })
      await Promise.all([f.fleet.wake(), f.fleet.wake()])
      expect(f.ports.map(p => p.sent.filter(m => m.t === 'wake').length)).toEqual([1, 1])
      expect(vi.mocked(f.host.log).mock.calls.map(([line]) => line).filter(line => line.includes('unlock wake')))
        .toEqual(['cable: unlock wake · dials=2'])
    } finally { await f.fleet.stop() }
  })

  it('logs none woken with no dial up', async () => {
    const f = fixture()
    await f.fleet.wake()
    expect(f.host.log).toHaveBeenCalledWith('cable: unlock wake · dials=0')
  })
})

describe('the computer locked (#5553)', () => {
  // Two dials up: the first says `says` (wake v1 and glass v1 unless told), the second neither; `before`, if given, is
  // told the fleet with no dial up. Date.now() is a held clock, set by hand, at absolute times, since vi.waitFor moves a
  // faked clock per poll.
  // The setup runs inside the try, so a step of it that fails still puts the clock back and stops the fleet.
  type TwoDials = { f: ReturnType<typeof fixture>, hello: (p: Peer) => void, glass: () => string[][], said: () => string[], at: number }
  type Before = (fleet: InstanceType<typeof CableFleet>) => Promise<void>
  async function twoDials(test: (dials: TwoDials) => Promise<void>,
                          { before, says = { wake: 'v1', glass: 'v1' } }: { before?: Before, says?: Record<string, unknown> } = {}) {
    const f = fixture()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await before?.(f.fleet)
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      const [pro, old] = f.ports
      const hello = (p: Peer) => p.say({ t: 'hello', product: 'harness', mac: p.path, fw: 'fixture', proto: 3, board: 'pro', ...says })
      hello(pro)
      old.say({ t: 'hello', product: 'harness', mac: old.path, fw: 'fixture', proto: 3, board: 'pro' })
      await vi.waitFor(() => { for (const p of f.ports) expect(p.sent.some(m => m.t === 'agents.end')).toBe(true) })
      const glass = () => f.ports.map(p => p.sent.filter(m => m.t === 'wake' || m.t === 'sleep').map(m => m.t as string))
      const said = () => vi.mocked(f.host.log).mock.calls.map(([line]) => line).filter(line => / (lock sleep|unlock wake) /.test(line))
      await test({ f, hello, glass, said, at: Date.now() })
    } finally { vi.useRealTimers(); await f.fleet.stop() }
  }

  it('sleeps each dial that says glass and counts them', async () => {
    await twoDials(async ({ f, glass, said }) => {
      await f.fleet.sleep()
      expect(glass()).toEqual([['sleep'], []])
      expect(said()).toEqual(['cable: lock sleep · dials=1'])
    })
  })

  it('a lock then an unlock a second later sends sleep then wake', async () => {
    await twoDials(async ({ f, glass, at }) => {
      await f.fleet.sleep()
      vi.setSystemTime(at + 1_000)
      await f.fleet.wake()
      expect(glass()).toEqual([['sleep', 'wake'], []])
    })
  })

  it('an unlock, a lock and an unlock in a moment send wake, sleep, wake: the glass is never left dark', async () => {
    await twoDials(async ({ f, glass, said, at }) => {
      await f.fleet.wake()
      vi.setSystemTime(at + 1_000)
      await f.fleet.sleep()
      vi.setSystemTime(at + 2_000)
      await f.fleet.wake()
      expect(glass()).toEqual([['wake', 'sleep', 'wake'], []])
      expect(said()).toEqual(['cable: unlock wake · dials=1', 'cable: lock sleep · dials=1', 'cable: unlock wake · dials=1'])
    })
  })

  it('the same state again is dropped, however long after', async () => {
    await twoDials(async ({ f, glass, said, at }) => {
      await f.fleet.sleep()
      vi.setSystemTime(at + 3_600_000)
      await f.fleet.sleep()
      expect(glass()).toEqual([['sleep'], []])
      expect(said()).toEqual(['cable: lock sleep · dials=1'])
    })
  })

  // The app that told the lock crashed while the computer was locked, and says unlocked as it starts again hours later.
  it('an unlock long after the lock still wakes', async () => {
    await twoDials(async ({ f, glass, at }) => {
      await f.fleet.sleep()
      vi.setSystemTime(at + 8 * 3_600_000)
      await f.fleet.wake()
      expect(glass()).toEqual([['sleep', 'wake'], []])
    })
  })

  it('a dial that joins after dropped repeats still gets the state held', async () => {
    await twoDials(async ({ glass, said }) => {
      expect(glass()).toEqual([['sleep'], []])
      expect(said()).toEqual(['cable: lock sleep · dials=0', 'cable: lock sleep · greeted'])
    }, { before: async fleet => { await fleet.sleep(); await fleet.sleep() } })
  })

  it('a lock and an unlock in flight at once send sleep then wake, in the order called', async () => {
    await twoDials(async ({ f, glass, said }) => {
      await Promise.all([f.fleet.sleep(), f.fleet.wake()])
      expect(glass()).toEqual([['sleep', 'wake'], []])
      expect(said()).toEqual(['cable: lock sleep · dials=1', 'cable: unlock wake · dials=1'])
    })
  })

  // A glass dial has no idle sleep: one that greets after the lock is put to sleep then, or it stays lit all night.
  it('a dial whose link comes back after a lock sleeps again as it greets', async () => {
    await twoDials(async ({ f, hello, glass, said, at }) => {
      await f.fleet.sleep()
      await f.ports[0].close('unplugged')
      // Past the session's reopen pause, stamped with the held clock.
      vi.setSystemTime(at + 60_000)
      await vi.waitFor(() => expect(f.ports).toHaveLength(3), { timeout: 5_000 })
      hello(f.ports[2])
      // The line, said once the frame is written.
      await vi.waitFor(() => expect(said()).toEqual(['cable: lock sleep · dials=1', 'cable: lock sleep · greeted']))
      expect(glass()).toEqual([['sleep'], [], ['sleep']])
    })
  })

  // The Mac sleeps after the lock and its USB drops; the person unlocks before the dial's link is back, so the wake reaches
  // no dial. A glass dial never lights on its own: the wake must come as it greets.
  it('a dial whose link comes back after an unlock it missed wakes as it greets', async () => {
    await twoDials(async ({ f, hello, glass, said, at }) => {
      await f.fleet.sleep()
      await f.ports[0].close('unplugged')
      await f.fleet.wake()
      vi.setSystemTime(at + 60_000)
      await vi.waitFor(() => expect(f.ports).toHaveLength(3), { timeout: 5_000 })
      hello(f.ports[2])
      await vi.waitFor(() => expect(said()).toEqual(['cable: lock sleep · dials=1', 'cable: unlock wake · dials=0', 'cable: unlock wake · greeted']))
      expect(glass()).toEqual([['sleep'], [], ['wake']])
    })
  })

  // What a dial has read off the wire: each frame a turn of the event loop after it is written, as a real port takes it.
  // This port takes it at once, so a dial that answers a frame here would answer before the session has done with it.
  function wire(p: Peer): string[] {
    const read: string[] = []
    const write = p.write.bind(p)
    p.write = async bytes => {
      // Peer.write decodes before it returns: what this write added is read then, not after the await, when a write in
      // flight beside it may have added its own.
      const n = p.sent.length
      const wrote = write(bytes)
      const ts = p.sent.slice(n).map(m => String(m.t))
      await wrote
      setImmediate(() => read.push(...ts))
    }
    return read
  }

  // A Pro whose session starts again with its port open (a reboot, or its link lost and back) greets with the same mac
  // and fw, as a keepalive would: its ask for the machines is what says its session started again. A reboot lit its
  // glass; a link lost and back may have missed a lock or an unlock.
  it('a Pro whose session starts again with its port open (a reboot, or its link lost and back) after a lock sleeps again as it asks for the machines', async () => {
    await twoDials(async ({ f, hello, glass, said }) => {
      await f.fleet.sleep()
      const [pro] = f.ports
      const read = wire(pro)
      hello(pro)
      // It asks once it has read the welcome.
      await vi.waitFor(() => expect(read).toContain('welcome'))
      pro.say({ t: 'machines.list' })
      await vi.waitFor(() => expect(said()).toEqual(['cable: lock sleep · dials=1', 'cable: lock sleep · greeted']))
      expect(glass()).toEqual([['sleep', 'sleep'], []])
    })
  })

  it('a Pro whose session starts again with its port open after an unlock wakes as it asks for the machines', async () => {
    await twoDials(async ({ f, hello, glass, said }) => {
      await f.fleet.sleep()
      await f.fleet.wake()
      const [pro] = f.ports
      const read = wire(pro)
      hello(pro)
      await vi.waitFor(() => expect(read).toContain('welcome'))
      pro.say({ t: 'machines.list' })
      await vi.waitFor(() => expect(said()).toEqual(['cable: lock sleep · dials=1', 'cable: unlock wake · dials=1', 'cable: unlock wake · greeted']))
      expect(glass()).toEqual([['sleep', 'wake', 'wake'], []])
    })
  })

  // The round dial (#6433) names no board and its frames carry no number, and it too greets as a keepalive after a reboot
  // with its port open. One that then heard nothing would go dark after 5 minutes on an unlocked computer.
  it.each([
    { state: 'sleep', word: 'lock sleep' },
    { state: 'wake', word: 'unlock wake' },
  ] as const)('a round dial whose session starts again with its port open hears the last $state again', async ({ state, word }) => {
    await twoDials(async ({ f, hello, glass, said }) => {
      await f.fleet[state]()
      const [round] = f.ports
      const read = wire(round)
      hello(round)
      await vi.waitFor(() => expect(read).toContain('welcome'))
      round.say({ t: 'machines.list' })
      await vi.waitFor(() => expect(said()).toEqual([`cable: ${word} · dials=1`, `cable: ${word} · greeted`]))
      expect(glass()).toEqual([[state, state], []])
    }, { says: { board: undefined, hw: 'round', wake: 'v1', glass: 'v1' } })
  })

  // A keepalive comes every 15 s: a sleep at each would cut short the minute a touch wakes the glass while locked, and a
  // wake at each would light a glass the person turned off with the button.
  it.each([
    { state: 'sleep', before: (fleet: InstanceType<typeof CableFleet>) => fleet.sleep(),
      lines: ['cable: lock sleep · dials=0', 'cable: lock sleep · greeted'] },
    { state: 'wake', before: async (fleet: InstanceType<typeof CableFleet>) => { await fleet.sleep(); await fleet.wake() },
      lines: ['cable: lock sleep · dials=0', 'cable: unlock wake · dials=0', 'cable: unlock wake · greeted'] },
  ])('a keepalive after a greeted $state sends no frame again', async ({ state, before, lines }) => {
    await twoDials(async ({ f, hello, glass, said }) => {
      const [pro] = f.ports
      const read = wire(pro)
      hello(pro)
      // The welcome is the keepalive's last frame here: once the Pro has read it, the session has done with the hello.
      await vi.waitFor(() => expect(read).toContain('welcome'))
      expect(pro.sent.filter(m => m.t === 'welcome')).toHaveLength(2)
      expect(glass()).toEqual([[state], []])
      expect(said()).toEqual(lines)
    }, { before })
  })

  it('a dial that greets after a lock with no dial up sleeps as it greets', async () => {
    await twoDials(async ({ glass, said }) => {
      expect(glass()).toEqual([['sleep'], []])
      expect(said()).toEqual(['cable: lock sleep · dials=0', 'cable: lock sleep · greeted'])
    }, { before: fleet => fleet.sleep() })
  })

  it('a dial that greets after a lock and an unlock with no dial up wakes as it greets, traced in its own log', async () => {
    await twoDials(async ({ f, glass, said }) => {
      expect(glass()).toEqual([['wake'], []])
      expect(said()).toEqual(['cable: lock sleep · dials=0', 'cable: unlock wake · dials=0', 'cable: unlock wake · greeted'])
      // The fleet's line names no dial; the dial's own log is where this one's trace is read.
      const folder = join(f.logs, 'usb-AA-01')
      const dialLog = () => readdirSync(folder).filter(name => /^dial-\d{8}\.log$/.test(name))
        .map(name => readFileSync(join(folder, name), 'utf8')).join('')
      await vi.waitFor(() => expect(dialLog()).toContain('[daemon] unlock wake · greeted'))
    }, { before: async fleet => { await fleet.sleep(); await fleet.wake() } })
  })

  it('a dial that greets before any lock or unlock is sent nothing', async () => {
    await twoDials(async ({ glass, said }) => {
      expect(glass()).toEqual([[], []])
      expect(said()).toEqual([])
    })
  })

  // A dial with `wake` and no `glass` keeps its own idle sleep: the lock's sleep is not its, nor the unlock's wake that
  // follows it, which would light a glass its own timer turned off.
  it.each([
    { before: 'a lock', told: (fleet: InstanceType<typeof CableFleet>) => fleet.sleep(),
      lines: ['cable: lock sleep · dials=0'] },
    { before: 'a lock and an unlock', told: async (fleet: InstanceType<typeof CableFleet>) => { await fleet.sleep(); await fleet.wake() },
      lines: ['cable: lock sleep · dials=0', 'cable: unlock wake · dials=0'] },
  ])('a dial without glass that greets after $before is sent nothing', async ({ told, lines }) => {
    await twoDials(async ({ glass, said }) => {
      expect(glass()).toEqual([[], []])
      expect(said()).toEqual(lines)
    }, { before: told, says: { wake: 'v1' } })
  })

  it('logs none slept with no dial up', async () => {
    const f = fixture()
    await f.fleet.sleep()
    expect(f.host.log).toHaveBeenCalledWith('cable: lock sleep · dials=0')
  })
})

// A Pro's Status and Needs me on a held pet (#5643): each ask a line of the fleet's log with no dial's id, as the glass is
// counted, and never its agent or the agent's name.
describe("a Pro's ask (#5643)", () => {
  it('is counted untagged, by its kind and outcome alone', async () => {
    const f = fixture()
    f.host.listAgents = async () => [{ id: 'agent-7f3c', name: 'Payroll secrets', engine: 'codex' }]
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      const [pro, round] = f.ports
      pro.say({ t: 'hello', product: 'harness', mac: pro.path, fw: 'fixture', proto: 3, board: 'pro', swarms: 'members-v1' })
      round.say({ t: 'hello', product: 'harness', mac: round.path, fw: 'fixture', proto: 3 })
      await vi.waitFor(() => { for (const p of f.ports) expect(p.sent.some(m => m.t === 'agents.end')).toBe(true) })
      expect(pro.sent.filter(m => m.t === 'agent').map(m => m.id)).toEqual(['agent-7f3c'])
      const before = vi.mocked(f.host.log).mock.calls.length
      const answers = () => pro.sent.filter(m => m.t === 'ask.done')
      pro.say({ t: 'ask', agentId: 'agent-7f3c', ask: 'status' })
      await vi.waitFor(() => expect(answers()).toHaveLength(1))
      // Refused for an agent the Pro was not sent: no clock to beat, as a repeat within 5 s would be.
      pro.say({ t: 'ask', agentId: 'gone-1', ask: 'needs' })
      await vi.waitFor(() => expect(answers()).toHaveLength(2))
      expect(vi.mocked(f.host.sendTurn).mock.calls.map(([agent, text]) => [agent, text.split(':')[0]])).toEqual([['agent-7f3c', 'Status update']])
      const lines = vi.mocked(f.host.log).mock.calls.slice(before).map(([line]) => line)
      expect(lines.filter(line => line.startsWith('cable: ask'))).toEqual(['cable: ask status · sent', 'cable: ask needs · refused'])
      for (const line of lines) expect(line).not.toMatch(/agent-7f3c|gone-1|Payroll/)
    } finally { await f.fleet.stop() }
  })

  // The sent lines are the measure: each is written, and the session's four a second bounds them.
  it('two asks typed to two agents within a second write two lines', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    onTestFinished(() => { vi.useRealTimers() })
    const f = fixture()
    f.host.listAgents = async () => [{ id: 'a', name: 'A', engine: 'codex' }, { id: 'b', name: 'B', engine: 'codex' }]
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      const [pro] = f.ports
      pro.say({ t: 'hello', product: 'harness', mac: pro.path, fw: 'fixture', proto: 3, board: 'pro', swarms: 'members-v1' })
      await vi.waitFor(() => expect(pro.sent.some(m => m.t === 'agents.end')).toBe(true))
      const before = vi.mocked(f.host.log).mock.calls.length
      pro.say({ t: 'ask', agentId: 'a', ask: 'status' })
      pro.say({ t: 'ask', agentId: 'b', ask: 'status' })
      // Drained, never waited for: vi.waitFor moves the held clock at each poll.
      for (let i = 0; i < 50 && pro.sent.filter(m => m.t === 'ask.done').length < 2; i++) await new Promise(r => setTimeout(r, 0))
      expect(vi.mocked(f.host.sendTurn).mock.calls.map(([agent]) => agent)).toEqual(['a', 'b'])
      expect(vi.mocked(f.host.log).mock.calls.slice(before).map(([line]) => line).filter(line => line.startsWith('cable: ask')))
        .toEqual(['cable: ask status · sent', 'cable: ask status · sent'])
    } finally { await f.fleet.stop() }
  })
})

describe('USB dial fleet', () => {
  it('releases every dial on a macOS user switch and reconnects only when its account returns', async () => {
    const f = fixture()
    const scan = () => (f.fleet as unknown as { scan(): Promise<void> }).scan()
    try {
      f.options.canUseUsb.mockReturnValue(false)
      f.fleet.start()
      await scan()
      expect(f.options.discover).not.toHaveBeenCalled()
      expect(f.ports).toHaveLength(0)
      f.options.canUseUsb.mockReturnValue(true)
      await scan()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      await f.greet(f.ports)
      expect(f.fleet.isConnected).toBe(true)
      f.options.canUseUsb.mockReturnValue(false)
      await scan()
      expect(f.ports.every(port => !port.isOpen)).toBe(true)
      expect(f.fleet.isConnected).toBe(false)
      const discoveries = f.options.discover.mock.calls.length
      await scan()
      expect(f.options.discover).toHaveBeenCalledTimes(discoveries)
      f.options.canUseUsb.mockReturnValue(true)
      await scan()
      await vi.waitFor(() => expect(f.ports).toHaveLength(4))
      await f.greet(f.ports.slice(2))
      expect(f.fleet.isConnected).toBe(true)
    } finally { await f.fleet.stop() }
  })

  it('says whether a dial is on USB when it asks whose USB it is, so an empty desk starts no process', async () => {
    const f = fixture()
    f.setPorts([])
    const scan = () => (f.fleet as unknown as { scan(): Promise<void> }).scan()
    try {
      f.fleet.start()
      for (let i = 0; i < 3; i++) await scan()
      expect(f.options.discover.mock.calls.length).toBeGreaterThanOrEqual(3)
      expect(f.options.canUseUsb.mock.calls.every(([dialHere]) => dialHere === false)).toBe(true)
      f.setPorts([device('/dev/tim', 'AA:01')])
      await scan()
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      expect(f.options.canUseUsb).toHaveBeenLastCalledWith(true)
      f.options.canUseUsb.mockClear()
      await scan()
      expect(f.options.canUseUsb).toHaveBeenCalledWith(true)
    } finally { await f.fleet.stop() }
  })

  it('closes an opening port if the desktop account changes before open finishes', async () => {
    const f = fixture()
    f.setPorts([device('/dev/tim', 'AA:01')])
    let finish!: () => void
    f.options.open.mockImplementationOnce(async (path, onData, onClosed) => {
      const peer = new Peer(path, onData, onClosed)
      f.ports.push(peer)
      await new Promise<void>(resolve => { finish = resolve })
      return peer
    })
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      f.options.canUseUsb.mockReturnValue(false)
      finish()
      await vi.waitFor(() => expect(f.ports[0].isOpen).toBe(false))
      expect(f.fleet.isConnected).toBe(false)
    } finally { finish?.(); await f.fleet.stop() }
  })

  it('names every device on the desk, and changes the settings of ONE of them', async () => {
    /*
     * Before this the fleet picked a row and threw the rest away, so the app drew one robot however
     * many were plugged in — and a preference had nowhere to be addressed to.
     *
     * Every other command here broadcasts ON PURPOSE: both devices show the same desktop. A setting
     * does not, because it belongs to the glass it was set on.
     */
    const f = fixture()
    try {
      await f.start()
      const settings = {
        brightness: 60, character: 0, face: 466, muted: false, quiet: false, straightTitle: false,
        focusFace: false, scrollReversed: false, round: true, voiceLang: 'vi',
      }
      for (const port of f.ports) {
        port.say({ t: 'hello', product: 'harness', mac: port.path, fw: 'fixture', proto: 3, settings })
      }
      await vi.waitFor(() => expect(f.fleet.devices().filter(d => d.settings)).toHaveLength(2))
      expect(f.fleet.devices().map(d => d.id)).toEqual(['AA:01', 'BB:02'])
      expect(f.fleet.devices().map(d => d.mac)).toEqual(['/dev/tim', '/dev/tux'])
      for (const device of f.fleet.devices()) expect(device.settings).toEqual(settings)
      // The whole desk rides on the status a window receives, with one row repeated flat.
      expect(f.host.onDialStatus).toHaveBeenLastCalledWith(
        expect.objectContaining({ attached: true, devices: expect.arrayContaining([expect.objectContaining({ id: 'BB:02' })]) }))

      for (const port of f.ports) port.sent.length = 0
      expect(await f.fleet.setSettings('BB:02', { brightness: 20 })).toEqual({ ok: true })
      await vi.waitFor(() => expect(f.ports[1].sent).toContainEqual({ t: 'settings.set', brightness: 20 }))
      expect(f.ports[0].sent).toHaveLength(0)   // the other robot was not touched

      expect(await f.fleet.setSettings('ZZ:99', { muted: true }))
        .toEqual({ ok: false, error: 'That device is not plugged into this computer.' })
    } finally { await f.fleet.stop() }
  })

  it('keeps an unplugged device on the desk, with what it last held', async () => {
    // A pane that emptied the moment a cable was pulled would be a pane nobody could read their own
    // settings out of. Read-only is the app's job; keeping the row is this one's.
    const f = fixture()
    try {
      await f.start()
      const settings = {
        brightness: 40, character: 1, face: 466, muted: true, quiet: true, straightTitle: true,
        focusFace: false, scrollReversed: true, round: false, voiceLang: 'en',
      }
      f.ports[0].say({ t: 'hello', product: 'harness', mac: '/dev/tim', fw: 'fixture', proto: 3, settings })
      await vi.waitFor(() => expect(f.fleet.devices()[0]?.settings).toEqual(settings))
      await f.ports[0].close('unplugged')
      await vi.waitFor(() => expect(f.fleet.devices()[0]?.attached).toBe(false))
      expect(f.fleet.devices()[0]).toMatchObject({ id: 'AA:01', attached: false, settings })
      expect(await f.fleet.setSettings('AA:01', { muted: false }))
        .toEqual({ ok: false, error: 'That device is unplugged.' })
    } finally { await f.fleet.stop() }
  })

  it('connects both dials, broadcasts work, and keeps the remaining dial attached', async () => {
    const f = fixture()
    try {
      await f.start(); f.fleet.start(); await f.fleet['scan']()
      expect(f.options.open).toHaveBeenCalledTimes(2)
      expect(f.host.onDialAttached).toHaveBeenCalledTimes(1)
      await f.fleet.turnStarted('a', 'Working')
      for (const port of f.ports) expect(port.sent).toContainEqual({ t: 'turn.started', agentId: 'a', text: 'Working' })
      f.setPorts([device('/dev/tux', 'BB:02')]); await f.fleet['scan']()
      expect(f.ports[0].isOpen).toBe(false)
      expect(f.ports[1].isOpen).toBe(true)
      expect(f.fleet.isConnected).toBe(true)
      expect(f.host.onDialGone).not.toHaveBeenCalled()
      expect(f.host.onDialStatus).toHaveBeenLastCalledWith(expect.objectContaining({ attached: true }))
      await f.fleet.turnDone('a')
      expect(f.ports[1].sent.some(m => m.t === 'turn.done')).toBe(true)
      await vi.waitFor(() => expect(readdirSync(f.logs).sort()).toEqual(['usb-AA-01', 'usb-BB-02']))
      f.setPorts([]); await f.fleet['scan']()
      expect(f.fleet.isConnected).toBe(false)
      expect(f.host.onDialGone).toHaveBeenCalledTimes(1)
      expect(f.host.onDialStatus).toHaveBeenLastCalledWith({ attached: false, devices: [] })
    } finally { await f.fleet.stop() }
  })

  it('followLocal reaches each attached dial', async () => {
    const f = fixture()
    try {
      await f.start()
      const localFollowed = vi.fn()
      f.host.localFollowed = localFollowed
      await f.fleet.followLocal('a', 'tab')
      for (const port of f.ports) expect(port.sent).toContainEqual({ t: 'focus', agentId: 'a' })
      expect(localFollowed.mock.calls).toEqual([['tab', 'moved'], ['tab', 'moved']])
    } finally { await f.fleet.stop() }
  })

  it('a question\'s frame rings a dial that holds no Needs you rows, while one is attached', async () => {
    const f = fixture()
    f.host.needRows = () => []
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      const rows = () => [f.fleet.wantsNeeds(), f.fleet.ringsByFrame()]
      expect(rows()).toEqual([false, false])
      const [rowed, framed] = f.ports
      rowed.say({ t: 'hello', product: 'harness', mac: rowed.path, fw: 'fixture', proto: 3, needs: 'v1' })
      await vi.waitFor(() => expect(rows()).toEqual([true, false]))
      framed.say({ t: 'hello', product: 'harness', mac: framed.path, fw: 'fixture', proto: 3 })
      await vi.waitFor(() => expect(rows()).toEqual([true, true]))
    } finally { await f.fleet.stop() }
  })

  it('viewChanged reaches each attached dial', async () => {
    const f = fixture()
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      for (const p of f.ports) p.say({ t: 'hello', product: 'harness', mac: p.path, fw: 'fixture', proto: 3, appFilter: 'v1' })
      await vi.waitFor(() => { for (const p of f.ports) expect(p.sent.some(m => m.t === 'agents.end')).toBe(true) })
      f.host.listSwarms = () => ({ selected: 'tab', swarms: [{ id: 'tab', name: 'Tab', agents: 1, panes: 1 }], tiles: [] })
      const before = f.ports.map(p => p.sent.length)
      await f.fleet.viewChanged()
      for (const [i, p] of f.ports.entries()) expect(p.sent.slice(before[i]).some(m => m.t === 'swarms')).toBe(true)
    } finally { await f.fleet.stop() }
  })

  it('keeps simultaneous voice uploads separate even with the same upload id', async () => {
    const f = fixture()
    try {
      await f.start()
      for (const p of f.ports) p.say({ t: 'voice.begin', uploadId: 'same', agentId: 'a' })
      f.ports[0].pcm(17); f.ports[1].pcm(34)
      for (const p of f.ports) p.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(f.host.sendTurn).toHaveBeenCalledTimes(2))
      const audio = vi.mocked(f.host.transcribe).mock.calls.map(c => c[0])
      expect(audio.map(b => [b.length, b[0]])).toEqual([[12_800, 17], [12_800, 34]])
      expect(audio.every(b => b.every(v => v === b[0]))).toBe(true)
      for (const [i, p] of f.ports.entries()) {
        expect(p.sent.some(m => m.t === 'voice.transcript' && m.text === `audio-${i ? 34 : 17}`)).toBe(true)
      }
    } finally { await f.fleet.stop() }
  })

  it('does not cancel the other dial while its transcription is pending', async () => {
    const f = fixture(); let finish!: (text: string) => void
    vi.mocked(f.host.transcribe).mockImplementation(() => new Promise(resolve => { finish = (text) => resolve(transcription(text)) }))
    try {
      await f.start()
      f.ports[1].say({ t: 'voice.begin', uploadId: 'pending', agentId: 'a' }); f.ports[1].pcm(42)
      f.ports[1].say({ t: 'voice.end' })
      await vi.waitFor(() => expect(f.host.transcribe).toHaveBeenCalledTimes(1))
      f.setPorts([device('/dev/tux', 'BB:02')]); await f.fleet['scan']()
      finish('keep recording')
      await vi.waitFor(() => expect(f.host.sendTurn).toHaveBeenCalledWith('a', 'keep recording', undefined, expect.objectContaining({ device: expect.any(String) })))
      expect(f.host.onDialGone).not.toHaveBeenCalled()
    } finally { await f.fleet.stop() }
  })

  // Two dials back from one hub greet a moment apart. The second, its sibling attached, pushed at once, before the reads
  // the host's attach started for the first had landed: its list lacked their rows until a tick's push (the dial eval's C11).
  it('a dial that greets beside an attached one waits for the reads the host\'s attach started too, asked once', async () => {
    const f = fixture()
    const listed = [{ id: 'a', name: 'A', engine: 'codex' }]
    f.host.listAgents = async () => listed
    let land!: () => void
    vi.mocked(f.host.onDialAttached!).mockReturnValue(new Promise<void>((resolve) => { land = resolve }))
    /** The agent ids of the first list a dial was pushed. */
    const firstList = (peer: Peer) => {
      const types = peer.sent.map((m) => m.t)
      return peer.sent.slice(types.indexOf('agents.begin'), types.indexOf('agents.end')).filter((m) => m.t === 'agent').map((m) => m.id)
    }
    try {
      f.fleet.start(); await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      // The greeting's wait for the reads is bounded by a timer: held, so only the reads landing ends it.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      for (const p of f.ports) p.say({ t: 'hello', product: 'harness', mac: p.path, fw: 'fixture', proto: 3 })
      // Each dial is attached in the same step that says it greeted.
      await vi.waitFor(() => { for (const p of f.ports) expect(f.host.log).toHaveBeenCalledWith(expect.stringContaining(`cable: dial ${p.path} on fw`)) })
      for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0)
      for (const p of f.ports) expect(p.sent.map((m) => m.t)).not.toContain('agents.begin')
      listed.push({ id: 'app', name: 'App', engine: 'claude' })
      land()
      await vi.waitFor(() => { for (const p of f.ports) expect(p.sent.some((m) => m.t === 'agents.end')).toBe(true) })
      for (const p of f.ports) expect(firstList(p)).toEqual(['a', 'app'])
      expect(f.host.onDialAttached).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      await f.fleet.stop()
    }
  })

  it('preserves healthy sessions when discovery fails and replaces a moved USB path', async () => {
    const f = fixture()
    try {
      await f.start()
      f.options.discover.mockRejectedValueOnce(new Error('inventory unavailable'))
      await f.fleet['scan'](); expect(f.ports.every(p => p.isOpen)).toBe(true)
      f.setPorts([device('/dev/tim-new', 'AA:01'), device('/dev/tux', 'BB:02')])
      await f.fleet['scan'](); await vi.waitFor(() => expect(f.ports).toHaveLength(3))
      await f.greet([f.ports[2]])
      expect(f.ports[0].isOpen).toBe(false); expect(f.ports[1].isOpen).toBe(true)
      expect(f.ports[2].path).toBe('/dev/tim-new')
      expect(f.host.onDialGone).not.toHaveBeenCalled()
      expect(f.host.onDialAttached).toHaveBeenCalledTimes(1)
    } finally { await f.fleet.stop() }
  })

  it('brings a dial back on the agent it was turned to, not the first of the ring: unplugged, USB away and back, or dropped', async () => {
    // Each ends the dial's session, and the fleet opens a new one for it when it is back.
    for (const away of ['unplugged', 'usb', 'flood'] as const) {
      const f = fixture({ dropBackoffMs: 0 })
      f.host.listAgentSnapshot = async () => ({
        agents: [{ id: 'a', name: 'A', engine: 'codex' }, { id: 'b', name: 'B', engine: 'codex' }], tab: '', total: 2, view: 'machine',
      })
      const focuses = (port: Peer) => port.sent.filter((m) => m.t === 'focus')
      const dial = device('/dev/tim', 'AA:01')
      f.setPorts([dial])
      try {
        f.fleet.start()
        await vi.waitFor(() => expect(f.ports).toHaveLength(1))
        await f.greet([f.ports[0]])
        await vi.waitFor(() => expect(focuses(f.ports[0])).toEqual([{ t: 'focus', agentId: 'a' }]))
        // The landing's echo first, so the turn after it is the person's own and not a repaint.
        f.ports[0].say({ t: 'focus', agentId: 'a' })
        f.ports[0].say({ t: 'focus', agentId: 'b' })
        await vi.waitFor(() => expect(f.host.focus).toHaveBeenCalledWith('b'))
        if (away === 'unplugged') { f.setPorts([]); await f.fleet['scan']() }
        if (away === 'usb') { f.options.canUseUsb.mockReturnValue(false); await f.fleet['scan']() }
        if (away === 'flood') f.ports[0].raw(Buffer.alloc(70 * 1024, 0x41))
        await vi.waitFor(() => expect(f.ports[0].isOpen, away).toBe(false))
        f.setPorts([dial]); f.options.canUseUsb.mockReturnValue(true); await f.fleet['scan']()
        await vi.waitFor(() => expect(f.ports).toHaveLength(2))
        await f.greet([f.ports[1]])
        await vi.waitFor(() => expect(focuses(f.ports[1]).length).toBeGreaterThan(0))
        expect(focuses(f.ports[1]), away).toEqual([{ t: 'focus', agentId: 'b' }])
      } finally { await f.fleet.stop() }
    }
  })

  it('lands a dial back on the ring\'s first agent when the agent it was on has left the ring', async () => {
    const f = fixture()
    let agents = [{ id: 'a', name: 'A', engine: 'codex' }, { id: 'b', name: 'B', engine: 'codex' }]
    f.host.listAgentSnapshot = async () => ({ agents, tab: '', total: agents.length, view: 'machine' })
    const focuses = (port: Peer) => port.sent.filter((m) => m.t === 'focus')
    const dial = device('/dev/tim', 'AA:01')
    f.setPorts([dial])
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      await f.greet([f.ports[0]])
      await vi.waitFor(() => expect(focuses(f.ports[0])).toEqual([{ t: 'focus', agentId: 'a' }]))
      f.ports[0].say({ t: 'focus', agentId: 'a' })
      f.ports[0].say({ t: 'focus', agentId: 'b' })
      await vi.waitFor(() => expect(f.host.focus).toHaveBeenCalledWith('b'))
      f.setPorts([]); await f.fleet['scan']()
      agents = [{ id: 'a', name: 'A', engine: 'codex' }, { id: 'c', name: 'C', engine: 'codex' }]
      f.setPorts([dial]); await f.fleet['scan']()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      await f.greet([f.ports[1]])
      await vi.waitFor(() => expect(focuses(f.ports[1]).length).toBeGreaterThan(0))
      expect(focuses(f.ports[1])).toEqual([{ t: 'focus', agentId: 'a' }])
    } finally { await f.fleet.stop() }
  })

  it('logs an ioreg that hung, and the next scan still runs and finds the dial', async () => {
    vi.useFakeTimers()
    const dump = `+-o Tim <class IOUSBHostDevice>
  "idVendor" = 12346
  "idProduct" = 4097
  "USB Serial Number" = "AA:01"
  +-o serial
    "IOCalloutDevice" = "/dev/tim"`
    const runIoreg = vi.fn<() => Promise<string>>().mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(dump)
    const f = fixture({ discover: createDarwinDialFinder({ listDev: () => ['cu.tim:1:1'], runIoreg, now: () => Date.now() }) })
    try {
      f.fleet.start()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(f.host.log).toHaveBeenCalledWith('cable: USB discovery failed: SerialToolTimeoutError')
      expect(f.ports).toHaveLength(0)
      await f.fleet['scan']()
      expect(runIoreg).toHaveBeenCalledTimes(2)
      expect(f.ports.map(p => p.path)).toEqual(['/dev/tim'])
    } finally { vi.useRealTimers(); await f.fleet.stop() }
  })

  it('opens only selected serial numbers', async () => {
    const f = fixture()
    const fleet = new CableFleet(CableSession, f.host, f.logs, DialLog, { ...f.options, serials: ['bb:02'] })
    try {
      fleet.start(); await fleet['scan']()
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      expect(f.ports[0].path).toBe('/dev/tux')
    } finally { await fleet.stop() }
  })

  it('closes a port that finishes opening after shutdown', async () => {
    const f = fixture(); let finish!: (port: Peer) => void; let late!: Peer
    f.setPorts([device('/dev/tim', 'AA:01')])
    f.options.open.mockImplementation((path, onData, onClosed) => {
      late = new Peer(path, onData, onClosed)
      return new Promise(resolve => { finish = resolve })
    })
    try {
      f.fleet.start(); await vi.waitFor(() => expect(late).toBeDefined())
      await f.fleet.stop(); finish(late)
      await vi.waitFor(() => expect(late.isOpen).toBe(false))
      expect(f.fleet.isConnected).toBe(false)
      expect(f.host.onDialAttached).not.toHaveBeenCalled()
    } finally { await f.fleet.stop() }
  })
})

describe('a dial plugged in while the daemon runs', () => {
  /** The OS's device-arrival signal, held by the test. */
  function osArrivals() {
    const os = { signal: undefined as (() => void) | undefined, off: vi.fn() }
    return { os, arrivals: (signal: () => void) => { os.signal = signal; return os.off } }
  }

  it('is opened as soon as the OS says a device arrived, well before the next scan', async () => {
    const { os, arrivals } = osArrivals()
    const f = fixture({ arrivals })
    f.setPorts([])
    try {
      f.fleet.start(); await f.fleet['scan']()
      f.setPorts([device('/dev/tim', 'AA:01')])
      const at = Date.now()
      os.signal?.()
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      // The scan timer (60 s here, 2 s in the daemon) would have found it much later.
      expect(Date.now() - at).toBeLessThan(1_000)
    } finally { await f.fleet.stop() }
    expect(os.off).toHaveBeenCalledTimes(1)
  })

  it('scans once for a burst of arrivals, and opens the dial once', async () => {
    const { os, arrivals } = osArrivals()
    const f = fixture({ arrivals })
    f.setPorts([])
    try {
      f.fleet.start(); await f.fleet['scan']()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      f.setPorts([device('/dev/tim', 'AA:01')])
      for (let i = 0; i < 5; i++) { os.signal?.(); await vi.advanceTimersByTimeAsync(50) }
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(f.options.discover).toHaveBeenCalledTimes(2)
      expect(f.options.open).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers(); await f.fleet.stop() }
  })

  it('is still found by the scan timer when the OS cannot say a device arrived, which is said once', async () => {
    const f = fixture({ arrivals: () => { throw new Error('no watch') }, intervalMs: 20 })
    f.setPorts([])
    try {
      f.fleet.start()
      f.setPorts([device('/dev/tim', 'AA:01')])
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      expect(vi.mocked(f.host.log).mock.calls.filter(([line]) => line.includes('arrivals'))).toEqual([
        ['cable: device arrivals cannot be watched (Error) — a new dial is found by the next scan'],
      ])
    } finally { await f.fleet.stop() }
  })

  it('scans once more after the scan an arrival landed in, which looked before the dial was there', async () => {
    const { os, arrivals } = osArrivals()
    const f = fixture({ arrivals })
    f.setPorts([])
    try {
      f.fleet.start(); await f.fleet['scan']()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let answer!: (ports: DialPort[]) => void
      f.options.discover.mockImplementationOnce(() => new Promise<DialPort[]>((resolve) => { answer = resolve }))
      const scanning = f.fleet['scan']()
      os.signal?.()
      await vi.advanceTimersByTimeAsync(1_000)
      f.setPorts([device('/dev/tim', 'AA:01')])
      answer([])
      await scanning
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      expect(f.options.discover).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers(); await f.fleet.stop() }
  })
})

describe('a dial plugged in beside one already attached', () => {
  const asked = [{ key: 'k', q: 'Run it?', options: ['Yes', 'No'], multi: false }]
  const notice = [{ key: 'n', q: 'Done', options: ['In harness'], multi: false }]
  const noticeId = `${SHOWN_ONLY_PREFIX}n1`
  const questions = (peer: Peer) => peer.sent.filter(m => m.t === 'question').map(m => `${m.agentId} ${m.id}`)
  // Lets whatever the frames above set off reach the ports before counting what each got.
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }
  async function firstAlone() {
    const f = fixture()
    f.setPorts([device('/dev/tim', 'AA:01')])
    f.fleet.start()
    await vi.waitFor(() => expect(f.ports).toHaveLength(1))
    await f.greet([f.ports[0]])
    return f
  }
  async function plugSecond(f: ReturnType<typeof fixture>) {
    f.setPorts([device('/dev/tim', 'AA:01'), device('/dev/tux', 'BB:02')])
    await f.fleet['scan']()
    await vi.waitFor(() => expect(f.ports).toHaveLength(2))
    await f.greet([f.ports[1]])
  }

  it('is asked the open questions and notices, each once, and the first dial is not asked again', async () => {
    const f = await firstAlone()
    try {
      await f.fleet.question('a', 'q1', asked)
      await f.fleet.question('b', noticeId, notice)
      expect(questions(f.ports[0])).toEqual(['a q1', `b ${noticeId}`])
      await plugSecond(f)
      await vi.waitFor(() => expect(questions(f.ports[1])).toHaveLength(2))
      await flush()
      expect(questions(f.ports[1]).sort()).toEqual(['a q1', `b ${noticeId}`])
      expect(questions(f.ports[0])).toEqual(['a q1', `b ${noticeId}`])
      expect(f.host.onDialAttached).toHaveBeenCalledTimes(1)
    } finally { await f.fleet.stop() }
  })

  it('is shown a notice whose turn has ended', async () => {
    const f = await firstAlone()
    try {
      await f.fleet.question('a', noticeId, notice)
      await f.fleet.summary('a', 'Done', 'Done')
      await plugSecond(f)
      await vi.waitFor(() => expect(questions(f.ports[1])).toHaveLength(1))
      await flush()
      expect(questions(f.ports[1])).toEqual([`a ${noticeId}`])
    } finally { await f.fleet.stop() }
  })

  it('is not asked a question whose turn ended without a close, as the first dial greeting again is not', async () => {
    const f = await firstAlone()
    try {
      await f.fleet.question('a', 'q1', asked)
      await f.fleet.turnDone('a')
      await f.fleet.question('b', noticeId, notice)
      await plugSecond(f)
      // Asked in the order they came: by the notice, the question would be there too.
      await vi.waitFor(() => expect(questions(f.ports[1])).toContain(`b ${noticeId}`))
      expect(questions(f.ports[1])).toEqual([`b ${noticeId}`])
    } finally { await f.fleet.stop() }
  })

  it('holds a held question on every dial, one plugged in later too, and asks it of none', async () => {
    const f = await firstAlone()
    const reads = (peer: Peer) => peer.sent.filter(m => m.t === 'question.state')
    const readOn = async (peer: Peer, agentId: string) => {
      const before = reads(peer).length
      peer.say({ t: 'question.read', agentId, requestId: 'r' })
      await vi.waitFor(() => expect(reads(peer)).toHaveLength(before + 1))
      return reads(peer)[before]
    }
    try {
      await f.fleet.hold('b', noticeId, notice)
      await f.fleet.question('a', 'q1', asked)
      await plugSecond(f)
      await vi.waitFor(() => expect(questions(f.ports[1])).toEqual(['a q1']))
      await flush()
      expect(questions(f.ports[1])).toEqual(['a q1'])
      expect(questions(f.ports[0])).toEqual(['a q1'])
      for (const port of f.ports) expect(await readOn(port, 'b')).toMatchObject({ ok: true, id: noticeId })
      await f.fleet.hold('c', `${SHOWN_ONLY_PREFIX}n2`, notice)
      for (const port of f.ports) expect(await readOn(port, 'c')).toMatchObject({ ok: true })
      for (const port of f.ports) expect(questions(port)).toEqual(['a q1'])
    } finally { await f.fleet.stop() }
  })

  it('is given a question the dial cannot answer, once, and the first dial is not asked again', async () => {
    const f = await firstAlone()
    try {
      await f.fleet.question('a', 'q1', [{ key: 'plan', q: `Approve? ${'x'.repeat(9000)}`, options: ['Approve', 'Keep planning'] }])
      expect(questions(f.ports[0])).toEqual(['a q1'])
      await plugSecond(f)
      await vi.waitFor(() => expect(questions(f.ports[1])).toEqual(['a q1']))
      await flush()
      expect(questions(f.ports[1])).toEqual(['a q1'])
      expect(questions(f.ports[0])).toEqual(['a q1'])
    } finally { await f.fleet.stop() }
  })

  it('is handed a pane question holding a key: no frame to it holds the key, and its answer goes back in the original words', async () => {
    // Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
    const fake = (...parts: string[]) => parts.join('')
    const KEY = fake('sk-', 'F4keKey0'.repeat(4))
    const Q = [{ key: `k ${KEY}`, q: `Use ${KEY}?`, options: [`use ${KEY}`, 'skip'], multi: false }]
    const f = await firstAlone()
    // The fleet's host proxy reads it at each call.
    const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true as const }))
    f.host.answerReviewed = answerReviewed
    try {
      await f.fleet.question('a', 'q1', Q)
      await plugSecond(f)
      const second = f.ports[1]
      await vi.waitFor(() => expect(questions(second)).toEqual(['a q1']))
      second.say({ t: 'question.read', agentId: 'a', requestId: 'read-1' })
      await vi.waitFor(() => expect(second.sent.some(m => m.t === 'question.state')).toBe(true))
      const { token } = second.sent.find(m => m.t === 'question.state')!
      second.say({ t: 'answer.reviewed', agentId: 'a', requestId: 'send-1', token, choices: [1] })
      await vi.waitFor(() => expect(second.sent.some(m => m.t === 'answer.receipt')).toBe(true))
      expect(second.sent.find(m => m.t === 'answer.receipt')).toMatchObject({ ok: true })
      expect(answerReviewed).toHaveBeenCalledWith(expect.objectContaining({
        questions: Q, selections: { [`k ${KEY}`]: [`use ${KEY}`] } }))
      expect(JSON.stringify(second.sent)).not.toContain(KEY)
    } finally { await f.fleet.stop() }
  })
})

describe('a board that is not a dial', () => {
  it('reopens only the successfully flashed board after a stopped daemon missed the flash and USB attachment stayed the same', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fleet-flash-recovery-'))
    const file = join(directory, 'dial-ports.json')
    const a = { ...device('COM3', 'FLASH-A'), session: 'unchanged-a' }
    const b = { ...device('COM4', 'OTHER-B'), session: 'unchanged-b' }
    const previous = new DialVerdicts(file)
    previous.markForeign(a); previous.markForeign(b)
    // No fleet runs during the write, so it cannot observe a busy -> free edge.
    await completeFlash('COM3', { verdictFile: file, findPorts: async () => [a, b], stopDiscovery: () => {} })
    const f = fixture({ verdicts: new DialVerdicts(file) })
    f.setPorts([a, b])
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports.map(port => port.path)).toEqual(['COM3']))
      await f.greet(f.ports)
      expect(f.fleet.isConnected).toBe(true)
      expect(new DialVerdicts(file).isForeign(b)).toBe(true)
    } finally { await f.fleet.stop(); rmSync(directory, { recursive: true, force: true }) }
  })

  /**
   * Found on a desk with a second ESP32-S3 plugged in for its own work: it shares the dial's USB ids, so
   * the daemon opened it, heard nothing it understood, waited a minute and opened it again, for as long
   * as it ran. That corrupted an esptool flash read twice. A board is looked at once per attachment.
   */
  const scenario = (opts: { inUse?: (path: string) => Promise<boolean>; file?: string } = {}) => {
    const f = fixture()
    const foreign = { ...device('/dev/other', 'CC:03'), session: '100' }
    const dial = { ...device('/dev/tim', 'AA:01'), session: '200' }
    f.setPorts([foreign, dial])
    const options = { ...f.options, verdicts: new DialVerdicts(opts.file), watchEveryMs: 0, ...(opts.inUse ? { inUse: opts.inUse } : { inUse: async () => false }) }
    const fleet = new CableFleet(CableSession, f.host, f.logs, DialLog, options)
    const opens = () => f.options.open.mock.calls.map(c => c[0])
    const scan = async () => { await (fleet as unknown as { scan(): Promise<void> }).scan(); await new Promise(r => setTimeout(r, 5)) }
    return { f, fleet, foreign, dial, options, opens, scan }
  }

  it('is probed once, then left alone, while the dial beside it carries on', async () => {
    const s = scenario()
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(s.f.ports).toHaveLength(2))
      const other = s.f.ports.find(p => p.path === '/dev/other')!
      const tim = s.f.ports.find(p => p.path === '/dev/tim')!
      other.say({ t: 'hello', product: 'grid', mac: 'other', fw: '1', proto: 1 })
      await s.f.greet([tim])
      await vi.waitFor(() => expect(other.isOpen).toBe(false))
      const after = s.opens().filter(p => p === '/dev/other').length
      for (let i = 0; i < 4; i++) await s.scan()
      expect(s.opens().filter(p => p === '/dev/other').length).toBe(after)
      expect(tim.isOpen).toBe(true)
      expect(s.f.host.log).toHaveBeenCalledWith(expect.stringContaining('leaving it alone until it is unplugged or reset'))
    } finally { await s.fleet.stop() }
  })

  it('is looked at again once it has been unplugged and plugged back in', async () => {
    const s = scenario()
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(s.f.ports).toHaveLength(2))
      s.f.ports.find(p => p.path === '/dev/other')!.say({ t: 'hello', product: 'grid', mac: 'other', fw: '1', proto: 1 })
      await vi.waitFor(() => expect(s.f.ports.find(p => p.path === '/dev/other')!.isOpen).toBe(false))
      const before = s.opens().filter(p => p === '/dev/other').length
      // Unplugged and plugged back in: same board, new attachment.
      s.f.setPorts([{ ...s.foreign, session: '101' }, s.dial])
      // Scanning as the interval would: the old entry leaves on a timer of its own, so the first scan
      // may still find it there and the next one starts the new attachment.
      await vi.waitFor(async () => {
        await s.scan()
        expect(s.opens().filter(p => p === '/dev/other').length).toBeGreaterThan(before)
      }, { timeout: 5000 })
    } finally { await s.fleet.stop() }
  })

  it('is looked at again once a program has worked on it and let go, which is what a flash looks like', async () => {
    // A reset or a reflash over USB-Serial/JTAG leaves the attachment as it was (measured with esptool on
    // the desk), so the USB view cannot say a board became a dial. Somebody holding its port for a while,
    // and then not, can: that is esptool or idf.py. The board is looked at once more when they let go.
    let busy = false
    const s = scenario({ inUse: async path => path === '/dev/other' && busy })
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(s.f.ports).toHaveLength(2))
      s.f.ports.find(p => p.path === '/dev/other')!.say({ t: 'hello', product: 'grid', mac: 'other', fw: '1', proto: 1 })
      await vi.waitFor(() => expect(s.f.ports.find(p => p.path === '/dev/other')!.isOpen).toBe(false))
      const before = s.opens().filter(p => p === '/dev/other').length

      // Still ruled out while nothing has touched it, and while it is being worked on.
      for (let i = 0; i < 3; i++) await s.scan()
      busy = true
      for (let i = 0; i < 3; i++) await s.scan()
      expect(s.opens().filter(p => p === '/dev/other').length).toBe(before)

      // They let go: it may be a different board now.
      busy = false
      await vi.waitFor(async () => {
        await s.scan()
        expect(s.opens().filter(p => p === '/dev/other').length).toBeGreaterThan(before)
      }, { timeout: 5000 })
      expect(s.f.host.log).toHaveBeenCalledWith(expect.stringContaining('was in use and is free again'))
    } finally { await s.fleet.stop() }
  })

  it('is not probed again by the next daemon either', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'fleet-verdicts-')), 'dial-ports.json')
    const first = scenario({ file })
    try {
      first.fleet.start()
      await vi.waitFor(() => expect(first.f.ports).toHaveLength(2))
      first.f.ports.find(p => p.path === '/dev/other')!.say({ t: 'hello', product: 'grid', mac: 'other', fw: '1', proto: 1 })
      await vi.waitFor(() => expect(first.f.ports.find(p => p.path === '/dev/other')!.isOpen).toBe(false))
    } finally { await first.fleet.stop() }

    const second = scenario({ file })
    try {
      second.fleet.start()
      await vi.waitFor(() => expect(second.opens()).toContain('/dev/tim'))
      for (let i = 0; i < 3; i++) await second.scan()
      expect(second.opens()).not.toContain('/dev/other')
    } finally { await second.fleet.stop() }
  })

  it('remembers a board that greeted as a dial, so a later silent probe never marks it foreign', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'fleet-verdicts-')), 'dial-ports.json')
    const s = scenario({ file })
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(s.f.ports.map(p => p.path)).toContain('/dev/tim'))
      await s.f.greet(s.f.ports.filter(p => p.path === '/dev/tim'))
      await vi.waitFor(() => expect(s.fleet.isConnected).toBe(true))
    } finally { await s.fleet.stop() }
    const dial = { ...device('/dev/tim', 'AA:01'), session: '201' }
    const verdicts = new DialVerdicts(file)
    verdicts.markForeign(dial)
    expect(verdicts.isForeign(dial)).toBe(false)
  })

  it('is never opened while another program has it, and only then once that program is done', async () => {
    let busy = true
    const s = scenario({ inUse: async path => path === '/dev/other' && busy })
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(s.opens()).toContain('/dev/tim'))
      for (let i = 0; i < 3; i++) await s.scan()
      expect(s.opens()).not.toContain('/dev/other')
      expect(s.f.host.log).toHaveBeenCalledWith(expect.stringContaining('/dev/other is in use by another program'))
      busy = false
      await s.scan()
      await vi.waitFor(() => expect(s.opens()).toContain('/dev/other'))
    } finally { await s.fleet.stop() }
  })

  it('reads a port as held when a process other than this one has it open', async () => {
    // Skipped without lsof; the fleet treats "cannot tell" as free, so there is nothing to prove there.
    const file = join(mkdtempSync(join(tmpdir(), 'held-')), 'tty')
    writeFileSync(file, '')
    const lsofExists = await new Promise<boolean>(r => spawn('lsof', ['-v'], { stdio: 'ignore' }).on('error', () => r(false)).on('exit', () => r(true)))
    const holder = spawn('tail', ['-f', file], { stdio: 'ignore' })
    try {
      // Held once tail has opened the file, a moment after it starts.
      if (lsofExists) await vi.waitFor(async () => expect(await portInUse(file)).toBe(true), { timeout: 10_000, interval: 50 })
    } finally {
      holder.kill()
      await new Promise(r => holder.on('exit', r))
    }
    expect(await portInUse(file)).toBe(false)
  })
})

describe('macOS USB inventory', () => {
  it('reads multiple USB-rooted subtrees without leaking IDs into their siblings', () => {
    const dump = `+-o Tim <class IOUSBHostDevice>
  "idVendor" = 12346
  "idProduct" = 4097
  "USB Serial Number" = "AA:01"
  +-o CDC
    +-o serial
      "IOCalloutDevice" = "/dev/tim"
+-o unrelated <class IOUSBHostDevice>
  "idVendor" = 12346
  "idProduct" = 12
  +-o serial
    "IOCalloutDevice" = "/dev/unrelated"
+-o Tux <class IOUSBHostDevice>
  "USB Serial Number" = "BB:02"
  "idProduct" = 4097
  "idVendor" = 12346
  +-o serial
    "IOCalloutDevice" = "/dev/tux"`
    expect(parseDarwinDialPorts(dump)).toEqual([device('/dev/tim', 'AA:01'), device('/dev/tux', 'BB:02')])
    expect(parseDarwinDialPorts('')).toEqual([])
  })

  it('associates each tty with its own matching USB parent and serial in either property order', () => {
    const dump = `+-o root
  +-o Tim
    "USB Serial Number" = "AA:01"
    "idProduct" = 4097
    "idVendor" = 12346
    +-o driver
      +-o serial
        "IOCalloutDevice" = "/dev/tim"
        "IOCalloutDevice" = "/dev/tim"
  +-o unrelated
    "idVendor" = 12346
    "idProduct" = 12
    +-o serial
      "IOCalloutDevice" = "/dev/unrelated"
  +-o Tux
    "idVendor" = 12346
    "idProduct" = 4097
    "sessionID" = 14351572441873
    "USB Serial Number" = "BB:02"
    +-o serial
      "sessionID" = 99
      "IOCalloutDevice" = "/dev/tux"
  +-o Tam
    "sessionID" = 26004684572539
    "idProduct" = 4097
    "idVendor" = 12346
    "USB Serial Number" = "CC:03"
    +-o interface
      "idProduct" = 4097
      "sessionID" = 98
      "idVendor" = 12346
      "USB Serial Number" = "CC:03"
      +-o serial
        "IOCalloutDevice" = "/dev/tam"
  +-o console
    "IOCalloutDevice" = "/dev/debug-console"`
    // The attachment identity is the USB device's own sessionID, wherever it stands among the ids (a real dump
    // lists it first), not one from a node below it.
    expect(parseDarwinDialPorts(dump)).toEqual([
      device('/dev/tim', 'AA:01'),
      { ...device('/dev/tux', 'BB:02'), session: '14351572441873' },
      { ...device('/dev/tam', 'CC:03'), session: '26004684572539' },
    ])
  })

  it('reads one chain per serial port, as ioreg -t prints them: two dials behind one hub keep their own serial and session', () => {
    const dump = `+-o Root
  +-o hub
    "idVendor" = 8457
    "idProduct" = 10261
    "sessionID" = 100
    +-o Tim
      "sessionID" = 101
      "idProduct" = 4097
      "idVendor" = 12346
      "USB Serial Number" = "AA:01"
      +-o serial
          "IOCalloutDevice" = "/dev/cu.usbmodem1101"
+-o Root
  +-o hub
    "idVendor" = 8457
    "idProduct" = 10261
    "sessionID" = 100
    +-o Tux
      "idProduct" = 4097
      "idVendor" = 12346
      "USB Serial Number" = "BB:02"
      +-o serial
          "IOCalloutDevice" = "/dev/cu.usbmodem1201"
+-o Root
  +-o bluetooth
    +-o serial
        "IOCalloutDevice" = "/dev/cu.Bluetooth-Incoming-Port"`
    // Tux lists no sessionID: the hub's above it is not its attachment.
    expect(parseDarwinDialPorts(dump)).toEqual([{ ...device('/dev/cu.usbmodem1101', 'AA:01'), session: '101' }, device('/dev/cu.usbmodem1201', 'BB:02')])
  })

  it('finds exactly the dial in a real dump of the serial-port query, with its device node\'s own session', () => {
    // `ioreg -r -c IOSerialBSDClient -t -w0 -l` on the Mac of the 2026-11-14 report: the chains of debug-console, a
    // dial behind a USB hub, and the Bluetooth port. Trimmed: only the USB nodes and the serial ports keep their
    // properties (the others name the console user, the Mac's serial numbers and its addresses), and the dial's
    // serial number is made up.
    const dump = readFileSync(fileURLToPath(new URL('./__fixtures__/ioregSerialClients.txt', import.meta.url)), 'utf8')
    // 26004684572539 is the dial's own sessionID, listed before its ids; the hub above it has 26004667014204.
    expect(parseDarwinDialPorts(dump)).toEqual([{ ...device('/dev/cu.usbmodem21101', 'AA:BB:CC:DD:EE:01'), session: '26004684572539' }])
  })

  describe('dial scan gate', () => {
    const dump = `+-o Tim <class IOUSBHostDevice>
  "idVendor" = 12346
  "idProduct" = 4097
  "USB Serial Number" = "AA:01"
  +-o CDC
    +-o serial
      "IOCalloutDevice" = "/dev/cu.usbmodem1101"`
    const base = ['cu.debug-console:623:1', 'cu.usbmodem1101:900:7']
    function rig(entries = base) {
      const state = { entries, now: 0, listDev: () => state.entries }
      const runIoreg = vi.fn(async () => dump)
      const find = createDarwinDialFinder({ listDev: () => state.listDev(), runIoreg, now: () => state.now })
      return { state, runIoreg, find }
    }

    it('runs ioreg once for an unchanged /dev set and serves copies', async () => {
      const { runIoreg, find } = rig()
      for (let i = 0; i < 3; i++) expect(await find()).toEqual([device('/dev/cu.usbmodem1101', 'AA:01')])
      expect(runIoreg).toHaveBeenCalledTimes(1)
      const first = await find()
      first[0].path = 'x'
      expect(await find()).toEqual([device('/dev/cu.usbmodem1101', 'AA:01')])
    })

    it('ignores the order of /dev entries', async () => {
      const { state, runIoreg, find } = rig()
      await find()
      state.entries = [...base].reverse()
      await find()
      expect(runIoreg).toHaveBeenCalledTimes(1)
    })

    it('rescans on an added or removed entry, a new inode, or a new rdev', async () => {
      const { state, runIoreg, find } = rig()
      await find()
      state.entries = [...base, 'cu.usbmodem2:950:8']; await find()
      expect(runIoreg).toHaveBeenCalledTimes(2)
      state.entries = base; await find()
      expect(runIoreg).toHaveBeenCalledTimes(3)
      state.entries = ['cu.debug-console:623:1', 'cu.usbmodem1101:901:7']; await find()
      expect(runIoreg).toHaveBeenCalledTimes(4)
      state.entries = ['cu.debug-console:623:1', 'cu.usbmodem1101:901:8']; await find()
      expect(runIoreg).toHaveBeenCalledTimes(5)
      await find() // the confirm scan after the last change
      expect(runIoreg).toHaveBeenCalledTimes(6)
      await find()
      expect(runIoreg).toHaveBeenCalledTimes(6)
    })

    it('confirms a change with one more scan, so a plug edge cannot cache a half-seen port', async () => {
      const { state, runIoreg, find } = rig()
      await find()
      state.entries = [...base, 'cu.usbmodem2:950:8']
      runIoreg.mockResolvedValueOnce('') // devfs has the node, the IORegistry does not yet
      expect(await find()).toEqual([])
      expect(await find()).toEqual([device('/dev/cu.usbmodem1101', 'AA:01')])
      expect(runIoreg).toHaveBeenCalledTimes(3)
      await find()
      expect(runIoreg).toHaveBeenCalledTimes(3)
    })

    it('rescans after 5 minutes, not before', async () => {
      const { state, runIoreg, find } = rig()
      await find()
      state.now = 299_999; await find()
      expect(runIoreg).toHaveBeenCalledTimes(1)
      state.now = 300_000; await find()
      expect(runIoreg).toHaveBeenCalledTimes(2)
      state.now = 300_001; await find()
      expect(runIoreg).toHaveBeenCalledTimes(2)
    })

    it('rescans when the clock steps back below the last scan', async () => {
      const { state, runIoreg, find } = rig()
      state.now = 1_000_000; await find()
      state.now = 500_000; await find()
      expect(runIoreg).toHaveBeenCalledTimes(2)
    })

    it('treats an empty /dev/cu.* set as a valid fingerprint', async () => {
      const { runIoreg, find } = rig([])
      runIoreg.mockResolvedValue('') // no cu.* nodes, so no dial in the IORegistry either
      for (let i = 0; i < 3; i++) await find()
      expect(runIoreg).toHaveBeenCalledTimes(1)
    })

    it('keeps rescanning while ioreg lists a port whose /dev node is gone, then caches again', async () => {
      const { state, runIoreg, find } = rig()
      await find()
      state.entries = ['cu.debug-console:623:1'] // unplugged: the node left /dev, the IORegistry still lists the dial
      for (let i = 0; i < 3; i++) expect(await find()).toEqual([device('/dev/cu.usbmodem1101', 'AA:01')])
      expect(runIoreg).toHaveBeenCalledTimes(4)
      runIoreg.mockResolvedValue('') // the IORegistry caught up
      expect(await find()).toEqual([])
      expect(runIoreg).toHaveBeenCalledTimes(5)
      await find()
      await find()
      expect(runIoreg).toHaveBeenCalledTimes(5) // nothing left to doubt, so cached
    })

    it('retries after an ioreg failure and never serves stale ports for changed entries', async () => {
      const { state, runIoreg, find } = rig()
      runIoreg.mockRejectedValueOnce(new Error('Could not enumerate USB dials'))
      await expect(find()).rejects.toThrow('Could not enumerate USB dials')
      expect(await find()).toEqual([device('/dev/cu.usbmodem1101', 'AA:01')])
      expect(runIoreg).toHaveBeenCalledTimes(2)
      state.entries = [...base, 'cu.usbmodem2:950:8']
      runIoreg.mockRejectedValueOnce(new Error('Could not enumerate USB dials'))
      await expect(find()).rejects.toThrow('Could not enumerate USB dials')
      await find()
      expect(runIoreg).toHaveBeenCalledTimes(4)
      await find() // confirm scan for the change that the failure interrupted
      expect(runIoreg).toHaveBeenCalledTimes(5)
      await find()
      expect(runIoreg).toHaveBeenCalledTimes(5)
    })

    it('falls back to ioreg every call while /dev cannot be read', async () => {
      const { state, runIoreg, find } = rig()
      state.listDev = () => { throw new Error('EACCES') }
      for (let i = 0; i < 3; i++) await find()
      expect(runIoreg).toHaveBeenCalledTimes(3)
      state.listDev = () => state.entries
      await find()
      expect(runIoreg).toHaveBeenCalledTimes(4)
      await find() // recovery counts as a change, so it is confirmed once
      expect(runIoreg).toHaveBeenCalledTimes(5)
      await find()
      expect(runIoreg).toHaveBeenCalledTimes(5)
    })
  })
})

describe('a Harness Pro that is silent from the moment its port opens', () => {
  // A user's Pro, started beside a booting Mac, sent nothing at all on 20-26 Oct: the daemon wrote it off as
  // "not a Harness dial" and the Pro sat on its Home screen until it was replugged. This session stands in for
  // CableSession's 20 s silence (tested there) so each step is one call.
  class Quiet {
    static made: Quiet[] = []
    isConnected = false
    wantsStats = false
    /** The agent its dial was on, as CableSession's record. */
    place = ''
    constructor(readonly host: CableHost) { Quiet.made.push(this) }
    start() {}
    async stop() {}
    focusRecorded() { return this.place }
    recordFocus(agentId: string) { this.place = agentId }
    petDial() { return { supported: false, held: [], sending: null, errors: {} } }
    silent() { this.host.onForeignPort?.('/dev/pro', 'silent') }
  }
  const PRO = 'E8:F6:0A:E7:63:7D'
  const NOTICE = 'Not answering — unplug and replug'
  function setup(opts: { verdicts?: DialVerdicts; session?: string; serial?: string } = {}) {
    Quiet.made = []
    const f = fixture()
    const port = { ...device('/dev/pro', opts.serial ?? PRO), session: opts.session ?? '7' }
    f.setPorts([port])
    const reset = vi.fn(async () => true)
    const verdicts = opts.verdicts ?? new DialVerdicts()
    const fleet = new CableFleet(Quiet as unknown as typeof CableSession, f.host, f.logs, DialLog, { ...f.options, verdicts, watchEveryMs: 0, reset })
    const scan = async () => { await (fleet as unknown as { scan(): Promise<void> }).scan(); await new Promise(r => setTimeout(r, 5)) }
    const rows = () => (vi.mocked(f.host.onDialStatus!).mock.calls.at(-1)?.[0].devices ?? [])
    return { f, fleet, port, reset, verdicts, scan, rows }
  }

  it('is reset over the cable once, watched again, and only then is the person told', async () => {
    const s = setup()
    s.verdicts.markDial(s.port, 'pro')
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
      Quiet.made[0].silent()
      await vi.waitFor(() => expect(s.reset).toHaveBeenCalledWith('/dev/pro'))
      // Looked at again, by a fresh session, after the reset.
      await vi.waitFor(async () => { await s.scan(); expect(Quiet.made).toHaveLength(2) })
      expect(s.rows()).toEqual([])
      Quiet.made[1].silent()
      await vi.waitFor(() => expect(s.rows()).toEqual([{ id: PRO, attached: false, board: 'pro', problem: NOTICE }]))
      // Exactly one reset, and the port is then left alone for this attachment.
      for (let i = 0; i < 3; i++) await s.scan()
      expect(s.reset).toHaveBeenCalledTimes(1)
      expect(Quiet.made).toHaveLength(2)
      expect(s.verdicts.isForeign(s.port)).toBe(false)
      // Replugged: a new attachment is looked at again, and the notice goes.
      s.f.setPorts([{ ...s.port, session: '8' }])
      await vi.waitFor(async () => { await s.scan(); expect(Quiet.made).toHaveLength(3) })
      expect(s.rows()).toEqual([])
    } finally { await s.fleet.stop() }
  })

  it('hands the agent its dial was on to the session that looks at it again after the reset', async () => {
    const s = setup()
    s.verdicts.markDial(s.port, 'pro')
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
      // A silent session holds a place only when it was handed one: where its dial was in an earlier session.
      Quiet.made[0].place = 'b'
      Quiet.made[0].silent()
      await vi.waitFor(async () => { await s.scan(); expect(Quiet.made).toHaveLength(2) })
      expect(Quiet.made[1].place).toBe('b')
    } finally { await s.fleet.stop() }
  })

  it('is told to the person at once where the board cannot be reset', async () => {
    const s = setup()
    s.verdicts.markDial(s.port, 'pro')
    s.reset.mockResolvedValue(false)
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
      Quiet.made[0].silent()
      await vi.waitFor(() => expect(s.rows()).toEqual([{ id: PRO, attached: false, board: 'pro', problem: NOTICE }]))
      for (let i = 0; i < 3; i++) await s.scan()
      expect(Quiet.made).toHaveLength(1)
    } finally { await s.fleet.stop() }
  })

  it('is never reset when its port has no USB serial, since only a serial says which board it is: notice only', async () => {
    const s = setup()
    const nameless = { path: '/dev/pro', vendorId: 0x303a, productId: 0x1001, session: '7' }
    s.f.setPorts([nameless])
    s.verdicts.markDial(nameless, 'pro')
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
      Quiet.made[0].silent()
      await vi.waitFor(() => expect(s.rows()).toEqual([{ id: '/dev/pro', attached: false, board: 'pro', problem: NOTICE }]))
      expect(s.reset).not.toHaveBeenCalled()
    } finally { await s.fleet.stop() }
  })

  it('is not reset when the daemon stops or USB passes to another account just before the reset', async () => {
    for (const change of ['usb', 'stop'] as const) {
      const s = setup()
      s.verdicts.markDial(s.port, 'pro')
      try {
        s.fleet.start()
        await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
        // The change lands while the silent session is being stopped, after the decision to reset.
        Quiet.made[0].stop = async () => {
          if (change === 'usb') s.f.options.canUseUsb.mockReturnValue(false)
          else void s.fleet.stop()
        }
        Quiet.made[0].silent()
        await new Promise(r => setTimeout(r, 50))
        expect(s.reset).not.toHaveBeenCalled()
      } finally { await s.fleet.stop() }
    }
  })

  it('withdraws a notice it has shown when the second silent round is given up, and says so to the window', async () => {
    const s = setup()
    s.verdicts.markDial(s.port, 'pro')
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
      Quiet.made[0].silent()
      await vi.waitFor(async () => { await s.scan(); expect(Quiet.made).toHaveLength(2) })
      // Stopping the second, still silent, session reports it gone, which publishes the notice; then USB passes
      // to another account before the notice is settled.
      Quiet.made[1].stop = async () => {
        Quiet.made[1].host.onDialStatus?.({ attached: false })
        s.f.options.canUseUsb.mockReturnValue(false)
      }
      Quiet.made[1].silent()
      await vi.waitFor(() => expect(vi.mocked(s.f.host.onDialStatus!).mock.calls.some(([st]) => st.devices?.some(d => d.problem))).toBe(true))
      await new Promise(r => setTimeout(r, 50))
      expect(s.rows()).toEqual([])
    } finally { await s.fleet.stop() }
  })

  it('withdraws its notice when USB passes to another account at this computer', async () => {
    const s = setup()
    s.verdicts.markDial(s.port, 'pro')
    s.reset.mockResolvedValue(false)
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
      Quiet.made[0].silent()
      await vi.waitFor(() => expect(s.rows()).toEqual([{ id: PRO, attached: false, board: 'pro', problem: NOTICE }]))
      s.f.options.canUseUsb.mockReturnValue(false)
      await s.scan()
      expect(s.rows()).toEqual([])
    } finally { await s.fleet.stop() }
  })

  it('never resets a silent board this computer has not seen greet as a Harness Pro', async () => {
    for (const known of ['nothing', 'round dial'] as const) {
      const s = setup({ serial: 'CC:03' })
      if (known === 'round dial') s.verdicts.markDial(s.port)
      try {
        s.fleet.start()
        await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
        Quiet.made[0].silent()
        await vi.waitFor(() => expect(s.f.host.log).toHaveBeenCalledWith(expect.stringContaining('is not a Harness dial (silent)')))
        await s.scan()
        expect(s.reset).not.toHaveBeenCalled()
        expect(s.rows().some(r => r.problem)).toBe(false)
      } finally { await s.fleet.stop() }
    }
  })

  it('is known from its own dial log when it greeted before the record kept the board, so a verdict does not pin it', async () => {
    // This user's Pro: last greeted a daemon older than the board record, then judged foreign on this very
    // attachment, which held for 6 h and across every restart.
    const file = join(mkdtempSync(join(tmpdir(), 'fleet-verdicts-')), 'dial-ports.json')
    const pinned = new DialVerdicts(file)
    const s = setup({ verdicts: pinned })
    pinned.markForeign(s.port)
    const folder = join(s.f.logs, 'usb-E8-F6-0A-E7-63-7D')
    mkdirSync(folder)
    writeFileSync(join(folder, 'dial-20261022.log'), '2026-10-22T09:49:09.860Z [daemon] dial E8:F6:0A:E7:63:7D on fw 0.1.13 proto 3 hw harness-pro board pro caps swarms\n')
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(Quiet.made).toHaveLength(1))
      expect(new DialVerdicts(file).isP4(s.port)).toBe('pro')
      // Its session may ask it to greet.
      expect(Quiet.made[0].host.isKnownPro!()).toBe(true)
      Quiet.made[0].silent()
      await vi.waitFor(() => expect(s.reset).toHaveBeenCalledTimes(1))
    } finally { await s.fleet.stop() }
  })

  /** Retries `check` every 10 ms until it passes, or throws its last failure after `timeout` ms. */
  const eventually = async <T>(check: () => T | Promise<T>, timeout = 1_000): Promise<T> => {
    const until = Date.now() + timeout
    for (;;) {
      try {
        return await check()
      } catch (error) {
        if (Date.now() >= until) throw error
      }
      await new Promise(r => setTimeout(r, 10))
    }
  }
  const greeting = (board: string) => `2026-12-07T09:49:09.860Z [daemon] dial E8:F6:0A:E7:63:7D on fw 0.0.1 proto 3 hw harness-${board} board ${board} caps swarms\n`

  it('a silent Harness Max is reset over the cable once, watched again, then told, and its row says board max', async () => {
    const s = setup()
    s.verdicts.markDial(s.port, 'max')
    try {
      s.fleet.start()
      await eventually(() => expect(Quiet.made).toHaveLength(1))
      Quiet.made[0].silent()
      await eventually(() => expect(s.reset).toHaveBeenCalledWith('/dev/pro'))
      expect(s.f.host.log).toHaveBeenCalledWith(expect.stringContaining('cable: Harness Max on /dev/pro is silent — reset it over the cable'))
      await eventually(async () => { await s.scan(); expect(Quiet.made).toHaveLength(2) })
      expect(s.rows()).toEqual([])
      Quiet.made[1].silent()
      await eventually(() => expect(s.rows()).toEqual([{ id: PRO, attached: false, board: 'max', problem: NOTICE }]))
      expect(s.f.host.log).toHaveBeenCalledWith(expect.stringContaining('cable: Harness Max on /dev/pro is still silent after a reset'))
      expect(vi.mocked(s.f.host.log).mock.calls.some(([line]) => line.includes('Harness Pro'))).toBe(false)
      for (let i = 0; i < 3; i++) await s.scan()
      expect(s.reset).toHaveBeenCalledTimes(1)
      expect(Quiet.made).toHaveLength(2)
      expect(s.verdicts.isForeign(s.port)).toBe(false)
    } finally { await s.fleet.stop() }
  })

  it('is known as a Max from its own dial log', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'fleet-verdicts-')), 'dial-ports.json')
    const pinned = new DialVerdicts(file)
    const s = setup({ verdicts: pinned })
    pinned.markForeign(s.port)
    const folder = join(s.f.logs, 'usb-E8-F6-0A-E7-63-7D')
    mkdirSync(folder)
    writeFileSync(join(folder, 'dial-20261207.log'), greeting('max'))
    try {
      s.fleet.start()
      await eventually(() => expect(Quiet.made).toHaveLength(1))
      expect(new DialVerdicts(file).isP4(s.port)).toBe('max')
      expect(Quiet.made[0].host.isKnownPro!()).toBe(false)
      Quiet.made[0].silent()
      await eventually(() => expect(s.reset).toHaveBeenCalledTimes(1))
    } finally { await s.fleet.stop() }
  })

  it('takes the board of its newest greeting when its logs hold both', async () => {
    // A board reflashed between Pro and Max keeps its USB serial, so one folder holds both greetings.
    for (const [older, newer] of [['pro', 'max'], ['max', 'pro']]) {
      const s = setup()
      s.reset.mockResolvedValue(false)
      const folder = join(s.f.logs, 'usb-E8-F6-0A-E7-63-7D')
      mkdirSync(folder)
      writeFileSync(join(folder, 'dial-20261207.log'), greeting(older) + greeting(newer))
      writeFileSync(join(folder, 'dial-20261206.log'), greeting(older))
      try {
        s.fleet.start()
        await eventually(() => expect(Quiet.made).toHaveLength(1))
        Quiet.made[0].silent()
        await eventually(() => expect(s.rows()).toEqual([{ id: PRO, attached: false, board: newer, problem: NOTICE }]))
        expect(s.verdicts.isP4(s.port)).toBe(newer)
      } finally { await s.fleet.stop() }
    }
  })
})

describe('the agents of dials that went away', () => {
  // Stands in for a session holding the record of the agent its dial was on.
  class Placed {
    static made: Placed[] = []
    isConnected = false
    wantsStats = false
    place = ''
    constructor(readonly host: CableHost) { Placed.made.push(this) }
    start() {}
    async stop() {}
    focusRecorded() { return this.place }
    recordFocus(agentId: string) { this.place = agentId }
    petDial() { return { supported: false, held: [], sending: null, errors: {} } }
  }

  it('are kept for 16 dials, each its own, the one away longest forgotten', async () => {
    Placed.made = []
    const f = fixture()
    const dials = Array.from({ length: 17 }, (_, i) => device(`/dev/d${i}`, `D${i}`))
    f.setPorts(dials)
    const fleet = new CableFleet(Placed as unknown as typeof CableSession, f.host, f.logs, DialLog, f.options)
    const scan = () => (fleet as unknown as { scan(): Promise<void> }).scan()
    try {
      fleet.start(); await scan()
      expect(Placed.made).toHaveLength(17)
      Placed.made.forEach((session, i) => { session.place = `agent-${i}` })
      f.setPorts([]); await scan()
      f.setPorts(dials); await scan()
      expect(Placed.made.slice(17).map((session) => session.place)).toEqual(['', ...dials.slice(1).map((_, i) => `agent-${i + 1}`)])
    } finally { await fleet.stop() }
  })
})

describe('a port that never opened', () => {
  // Stands in for a session whose every open fails (no access to the tty): it only reports its problem.
  class Closed {
    static made: Closed[] = []
    isConnected = false
    wantsStats = false
    constructor(readonly host: CableHost) { Closed.made.push(this) }
    start() {}
    async stop() {}
    focusRecorded() { return '' }
    petDial() { return { supported: false, held: [], sending: null, errors: {} } }
  }
  function setup() {
    Closed.made = []
    const f = fixture()
    f.setPorts([device('/dev/ttyACM0', 'CC:03')])
    const fleet = new CableFleet(Closed as unknown as typeof CableSession, f.host, f.logs, DialLog, f.options)
    const scan = () => (fleet as unknown as { scan(): Promise<void> }).scan()
    const rows = () => (vi.mocked(f.host.onDialStatus!).mock.calls.at(-1)?.[0].devices ?? [])
    return { f, fleet, scan, rows }
  }

  it('has a row carrying only its problem', async () => {
    const s = setup()
    try {
      s.fleet.start()
      await vi.waitFor(() => expect(Closed.made).toHaveLength(1))
      Closed.made[0].host.onDialStatus?.({ attached: false, problem: 'P' })
      expect(s.rows()).toEqual([{ id: 'CC:03', attached: false, problem: 'P' }])
    } finally { await s.fleet.stop() }
  })

  it('the row goes with the problem, with the port, and when USB passes to another account', async () => {
    for (const change of ['problem', 'port', 'usb'] as const) {
      const s = setup()
      try {
        s.fleet.start()
        await vi.waitFor(() => expect(Closed.made).toHaveLength(1))
        Closed.made[0].host.onDialStatus?.({ attached: false, problem: 'P' })
        expect(s.rows()).toHaveLength(1)
        if (change === 'problem') Closed.made[0].host.onDialStatus?.({ attached: false })
        if (change === 'port') { s.f.setPorts([]); await s.scan() }
        if (change === 'usb') { s.f.options.canUseUsb.mockReturnValue(false); await s.scan() }
        expect(s.rows()).toEqual([])
      } finally { await s.fleet.stop() }
    }
  })
})

describe('which apps the dials want', () => {
  it('wants apps while any connected dial says appFilter', async () => {
    const f = fixture()
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      expect(f.fleet.wantsApps()).toBe(false)
      f.ports[0].say({ t: 'hello', product: 'harness', mac: f.ports[0].path, fw: 'fixture', proto: 3, appFilter: 'v1' })
      f.ports[1].say({ t: 'hello', product: 'harness', mac: f.ports[1].path, fw: 'fixture', proto: 3 })
      await vi.waitFor(() => { for (const p of f.ports) expect(p.sent.some(m => m.t === 'agents.end')).toBe(true) })
      expect(f.fleet.wantsApps()).toBe(true)
      await f.ports[0].close()
      await vi.waitFor(() => expect(f.fleet.wantsApps()).toBe(false))
    } finally { await f.fleet.stop() }
  })
})

describe('dials that say needs, beside those that do not', () => {
  const CARD = `${SHOWN_ONLY_PREFIX}0a1b2c3d`
  const WAIT = `${SHOWN_ONLY_PREFIX}w1`
  const notice = [{ key: 'notice', q: 'Waiting · Merge it?', options: ['In Orca'] }]
  const prompt = [{ key: 'prompt', q: 'Run the tests?', options: ['In Ghostty'] }]
  const pane = [{ key: 'k', q: 'Which scope?', options: ['All', 'This file'] }]
  type Kind = 'round' | 'needs' | 'pro'
  const SAYS: Record<Kind, Record<string, unknown>> = {
    round: { appFilter: 'v1', questionTier: 'v1' },
    needs: { appFilter: 'v1', questionTier: 'v1', needs: 'v1' },
    pro: { board: 'pro', swarms: 'members-v1', appFilter: 'v1', questionTier: 'v1' },
  }
  const PORT: Record<Kind, DialPort> = {
    round: device('/dev/round', 'AA:01'), needs: device('/dev/needs', 'BB:02'), pro: device('/dev/pro', 'CC:03'),
  }
  const row = (over: Partial<NeedRow> = {}): NeedRow => ({
    id: '0a1b2c3d', agentId: 'a', engine: 'claude', text: 'Waiting · Merge it?', at: Date.now(), kind: 'card', act: '', where: 'Orca',
    newAt: performance.now(), takes: true, ...over,
  })
  const asked = (peer: Peer) => peer.sent.filter((m) => m.t === 'question').map((m) => `${m.agentId} ${m.id}`).sort()
  const lists = (peer: Peer) => peer.sent.filter((m) => m.t === 'needs').map((m) =>
    (m.items as Array<{ id: string; ring?: true; take?: true }>).map(({ id, ring, take }) => `${id}${ring ? ' r' : ''}${take ? ' t' : ''}`))
  /** The agents of the question rows of its last drawer. */
  const filed = (peer: Peer) => (peer.sent.findLast((m) => m.t === 'notif.replace')?.items as Array<{ agentId: string; question: boolean }>)
    .filter(({ question }) => question).map(({ agentId }) => agentId).sort()
  // Lets whatever was set off reach the ports before counting what each got.
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)) }

  /** A desk of no dial, each of them plugged in by its kind. The host's drawer holds the cards and the waits of [unread]. */
  async function desk() {
    const f = fixture()
    const state = { rows: [] as NeedRow[], unread: [] as UnreadNotification[] }
    f.host.needRows = vi.fn(() => state.rows)
    f.host.listUnread = vi.fn((opts?: { needs?: boolean }) => opts?.needs ? [] : state.unread)
    f.setPorts([])
    f.fleet.start()
    await f.fleet['scan']()
    const present: DialPort[] = []
    const peers: Partial<Record<Kind, Peer>> = {}
    async function plug(kind: Kind): Promise<Peer> {
      present.push(PORT[kind])
      f.setPorts([...present])
      await f.fleet['scan']()
      const peer = await vi.waitFor(() => {
        const found = f.ports.find(({ path, isOpen }) => path === PORT[kind].path && isOpen)
        expect(found).toBeDefined()
        return found!
      })
      peer.say({ t: 'hello', product: 'harness', mac: peer.path, fw: 'fixture', proto: 3, ...SAYS[kind] })
      await vi.waitFor(() => expect(peer.sent.some((m) => m.t === (kind === 'needs' ? 'needs' : 'notif.replace'))).toBe(true))
      await flush()
      return peers[kind] = peer
    }
    async function unplug(kind: Kind): Promise<void> {
      present.splice(present.indexOf(PORT[kind]), 1)
      f.setPorts([...present])
      await f.fleet['scan']()
    }
    return { ...f, state, peers, plug, unplug }
  }

  it('wants needs while any connected dial says it', async () => {
    const d = await desk()
    try {
      expect(d.fleet.wantsNeeds()).toBe(false)
      await d.plug('round')
      await d.plug('pro')
      expect(d.fleet.wantsNeeds()).toBe(false)
      await d.plug('needs')
      expect(d.fleet.wantsNeeds()).toBe(true)
      await d.unplug('needs')
      expect(d.fleet.wantsNeeds()).toBe(false)
    } finally { await d.fleet.stop() }
  })

  it('syncNeeds reaches every dial that says needs, each by what it was told, and no other', async () => {
    const d = await desk()
    try {
      const round = await d.plug('round')
      const pro = await d.plug('pro')
      const needs = await d.plug('needs')
      for (const peer of [round, pro, needs]) peer.sent.length = 0
      d.state.rows = [row()]
      await d.fleet.syncNeeds()
      await d.fleet.syncNeeds()
      expect(lists(needs)).toEqual([['0a1b2c3d r t']])
      expect(round.sent).toEqual([])
      expect(pro.sent).toEqual([])
    } finally { await d.fleet.stop() }
  })

  it('told of a new drawer with no list, each dial asks for its own', async () => {
    const d = await desk()
    try {
      const round = await d.plug('round')
      const pro = await d.plug('pro')
      const needs = await d.plug('needs')
      vi.mocked(d.host.listUnread).mockClear()
      d.state.unread = [{ agentId: 'a', machineId: 'local', question: true, text: 'Waiting · Merge it?' }]
      await d.fleet.replaceNotifications()
      expect(vi.mocked(d.host.listUnread).mock.calls).toEqual([[{ needs: false }], [{ needs: false }], [{ needs: true }]])
      expect([round, pro, needs].map(filed)).toEqual([['a'], ['a'], []])
    } finally { await d.fleet.stop() }
  })

  it('a list that throws costs its dial alone', async () => {
    const f = fixture()
    try {
      f.host.needRows = vi.fn((): NeedRow[] => [])
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports).toHaveLength(2))
      for (const p of f.ports) p.say({ t: 'hello', product: 'harness', mac: p.path, fw: 'fixture', proto: 3, ...SAYS.needs })
      await vi.waitFor(() => { for (const p of f.ports) expect(lists(p)).toEqual([[]]) })
      await flush()
      const rows = [row()]
      vi.mocked(f.host.needRows).mockImplementationOnce(() => { throw new Error('no rows') }).mockImplementation(() => rows)
      await f.fleet.syncNeeds()
      expect(f.host.log).toHaveBeenCalledWith(expect.stringMatching(/^cable: \/dev\/tim syncNeeds: Error/))
      expect(f.ports.every(({ isOpen }) => isOpen)).toBe(true)
      expect(lists(f.ports[1])).toEqual([[], ['0a1b2c3d r t']])
      await f.fleet.syncNeeds()
      expect(lists(f.ports[0])).toEqual([[], ['0a1b2c3d r t']])
    } finally { await f.fleet.stop() }
  })

  it.each<[Kind, Kind, Kind]>([
    ['round', 'needs', 'pro'], ['round', 'pro', 'needs'], ['needs', 'round', 'pro'],
    ['needs', 'pro', 'round'], ['pro', 'round', 'needs'], ['pro', 'needs', 'round'],
  ])('%s, %s and %s, plugged in in that order: each filled from the one beside it, and nothing rung twice', async (...order) => {
    const d = await desk()
    try {
      const hold = async () => {
        await d.fleet.question('a', CARD, notice)
        await d.fleet.question('b', WAIT, prompt)
        await d.fleet.question('c', 'req-1', pane)
      }
      const [first, ...others] = order
      await d.plug(first)
      d.state.rows = [row(), row({ id: 'w0000001', agentId: 'b', kind: 'wait' }), row({ id: 'q0000001', agentId: 'c', kind: 'pane' })]
      await hold()
      await d.fleet.syncNeeds()
      for (const kind of others) await d.plug(kind)
      // The host asks as the first of them arrives alone: what the others have, the one beside them gave.
      expect(d.host.onDialAttached).toHaveBeenCalledTimes(1)
      const { round, needs, pro } = d.peers as Record<Kind, Peer>
      const check = () => {
        expect(asked(round)).toEqual([`a ${CARD}`, `b ${WAIT}`, 'c req-1'])
        expect(asked(pro)).toEqual([`a ${CARD}`, `b ${WAIT}`, 'c req-1'])
        expect(asked(needs)).toEqual(['c req-1'])
        expect(lists(needs).flat().filter((item) => item.includes(' r'))).toEqual(
          first === 'needs' ? ['q0000001 r t', 'w0000001 r t', '0a1b2c3d r t'] : [])
        expect(lists(needs).flat().filter((item) => item.includes(' t'))).toEqual(
          first === 'needs' ? ['q0000001 r t', 'w0000001 r t', '0a1b2c3d r t'] : [])
      }
      check()
      expect(lists(needs).at(-1)!.map((item) => item.split(' ')[0])).toEqual(['q0000001', 'w0000001', '0a1b2c3d'])
      await hold()
      d.state.unread = ['a', 'b'].map((agentId) => ({ agentId, machineId: 'local', question: true, text: 'Waiting · Merge it?' }))
      await d.fleet.replaceNotifications()
      await d.fleet.syncNeeds()
      await flush()
      check()
      expect(filed(round)).toEqual(['a', 'b', 'c'])
      expect(filed(pro)).toEqual(['a', 'b', 'c'])
      expect(filed(needs)).toEqual(['c'])
    } finally { await d.fleet.stop() }
  })

  it('a needs dial unplugged and plugged in again beside another has its rows, with no ring and no take', async () => {
    const d = await desk()
    try {
      await d.plug('round')
      await d.plug('needs')
      d.state.rows = [row()]
      await d.fleet.question('a', CARD, notice)
      await d.fleet.syncNeeds()
      expect(lists(d.peers.needs!).at(-1)).toEqual(['0a1b2c3d r t'])
      await d.unplug('needs')
      const back = await d.plug('needs')
      expect(lists(back)).toEqual([['0a1b2c3d']])
      expect(asked(back)).toEqual([])
      expect(asked(d.peers.round!)).toEqual([`a ${CARD}`])
    } finally { await d.fleet.stop() }
  })
})

// The Watcher's CH342 carries two channels under one USB serial number: MI_02, the Eye, which the fleet hands to its eye
// dock, and MI_00, a channel the Eye never speaks on, which nothing here opens. Neither is ever a dial.
describe('the Eye', () => {
  const eye: DialPort = { path: '/dev/eye2', vendorId: 0x1a86, productId: 0x55d2, serialNumber: 'EYE01', iface: 2 }
  const sibling: DialPort = { path: '/dev/eye0', vendorId: 0x1a86, productId: 0x55d2, serialNumber: 'EYE01', iface: 0 }
  const scan = (fleet: SourceFleet) => (fleet as unknown as { scan(): Promise<void> }).scan()
  const dock = () => ({ seen: vi.fn<EyeDock['seen']>(), judged: vi.fn<EyeDock['judged']>(() => false), forget: vi.fn<EyeDock['forget']>() })

  // A dev firmware that missed its hello was stored as not an Eye; flashed again on the same attachment, it stayed
  // unopened for 6 h, across restarts.
  it.skipIf(process.platform === 'win32')('a board stored as not an Eye goes to the Eye again once a program held its port and let go: a flash', async () => {
    const board: DialPort = { ...eye, session: '7' }
    const verdicts = new DialVerdicts()
    verdicts.markNotEye(board)
    const link = createEyeLink({ log: vi.fn(), heard: vi.fn(), data: vi.fn(), up: vi.fn(), verdicts })
    let busy = false
    const f = fixture({ eye: link, verdicts, watchEveryMs: 0, inUse: vi.fn(async (path: string) => path === board.path && busy) })
    f.setPorts([board])
    const opened = () => f.options.open.mock.calls.filter(([path]) => path === board.path)
    try {
      f.fleet.start()
      await scan(f.fleet)
      await scan(f.fleet)
      expect(opened()).toEqual([])
      busy = true
      await scan(f.fleet)
      expect(opened()).toEqual([])
      busy = false
      await scan(f.fleet)
      await vi.waitFor(() => expect(opened()).toHaveLength(1))
      expect(verdicts.isNotEye(board)).toBe(false)
      // Fixed words: the Eye's macOS callout name carries its USB serial number.
      expect(vi.mocked(f.host.log).mock.calls.flat().join('\n')).not.toContain(board.path)
    } finally {
      await link.stop()
      await f.fleet.stop()
    }
  })

  // A marked Eye that stalls (download mode, a dev firmware hung before its hello) or a bad hello is judged in the link's
  // memory alone: flashed fixed firmware, it stayed unopened until it was unplugged.
  it.skipIf(process.platform === 'win32').each([
    ['a board marked as an Eye that does not greet as one', { t: 'hello', product: 'harness', fw: 'fixture', proto: 3, boot: 1 }, true],
    ['a bad hello', { t: 'hello', product: 'eye', fw: '0'.repeat(33), proto: 1, boot: 7 }, false],
  ] as const)('%s, judged in memory, goes to the Eye again once a program held its port and let go: a flash', async (_, hello, marked) => {
    const board: DialPort = { ...eye, session: '7' }
    const verdicts = new DialVerdicts()
    if (marked) verdicts.markEye(board)
    const logs: string[] = []
    const link = createEyeLink({ log: (line) => logs.push(line), heard: vi.fn(), data: vi.fn(), up: vi.fn(), verdicts })
    let busy = false
    const f = fixture({ eye: link, verdicts, watchEveryMs: 0, inUse: vi.fn(async (path: string) => path === board.path && busy) })
    f.setPorts([board])
    const opened = () => f.options.open.mock.calls.filter(([path]) => path === board.path)
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(f.ports.filter((p) => p.path === board.path && p.isOpen)).toHaveLength(1))
      f.ports.find((p) => p.path === board.path)!.say(hello)
      await vi.waitFor(() => expect(logs).toContain(marked ? '[eye] link · not an eye' : '[eye] link · bad hello'))
      expect(verdicts.isNotEye(board)).toBe(false)
      await scan(f.fleet)
      await scan(f.fleet)
      expect(opened()).toHaveLength(1)
      busy = true
      await scan(f.fleet)
      expect(opened()).toHaveLength(1)
      busy = false
      await scan(f.fleet)
      await vi.waitFor(() => expect(opened()).toHaveLength(2))
    } finally {
      await link.stop()
      await f.fleet.stop()
    }
  })

  it('a 1a86:55d2 MI_02 port goes to the eye dock and never becomes a dial', async () => {
    const made: CableSession[] = []
    class Counted extends CableSession {
      constructor(...args: ConstructorParameters<typeof CableSession>) { super(...args); made.push(this) }
    }
    const eyeDock = dock()
    const f = fixture({ eye: eyeDock }, DialLog, Counted)
    f.setPorts([device('/dev/tim', 'AA:01'), eye])
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(eyeDock.seen).toHaveBeenCalledWith([eye], expect.any(Function)))
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      expect(made).toHaveLength(1)
      expect(f.options.open.mock.calls.map(([path]) => path)).toEqual(['/dev/tim'])
    } finally { await f.fleet.stop() }
  })

  it('its silent sibling channel is never opened or written', async () => {
    const eyeDock = dock()
    const f = fixture({ eye: eyeDock })
    f.setPorts([device('/dev/tim', 'AA:01'), sibling])
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(eyeDock.seen).toHaveBeenCalledWith([], expect.any(Function)))
      await vi.waitFor(() => expect(f.ports).toHaveLength(1))
      f.setPorts([device('/dev/tim', 'AA:01'), sibling, eye])
      await scan(f.fleet)
      expect(eyeDock.seen).toHaveBeenLastCalledWith([eye], expect.any(Function))
      await eyeDock.seen.mock.lastCall![1](eye, vi.fn(), vi.fn())
      const paths = [
        ...f.options.open.mock.calls.map(([path]) => path),
        ...f.options.inUse.mock.calls.map(([path]) => path),
        ...eyeDock.seen.mock.calls.flatMap(([ports]) => ports.map((port) => port.path)),
      ]
      expect(paths).not.toContain('/dev/eye0')
      expect(f.ports.map((port) => port.path)).toEqual(['/dev/tim', '/dev/eye2'])
    } finally { await f.fleet.stop() }
  })

  it('the dock\'s opener opens at 921600, and gives null once stopped, while USB is another account\'s or while another program holds the port', async () => {
    const eyeDock = dock()
    const f = fixture({ eye: eyeDock })
    f.setPorts([eye])
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(eyeDock.seen).toHaveBeenCalledWith([eye], expect.any(Function)))
      const open = eyeDock.seen.mock.calls[0]![1]
      const onData = vi.fn(), onClosed = vi.fn()
      const opened = await open(eye, onData, onClosed)
      expect(f.options.open).toHaveBeenCalledWith('/dev/eye2', onData, onClosed, { baud: 921_600 })
      expect(opened).toBe(f.ports[0])

      // A held Eye is logged in fixed words: its macOS callout name carries its USB serial number.
      f.options.open.mockClear()
      const held: DialPort = { ...eye, path: '/dev/cu.usbmodemEYE010103' }
      f.options.inUse.mockResolvedValueOnce(true)
      expect(await open(held, vi.fn(), vi.fn())).toBeNull()
      expect(f.host.log).toHaveBeenCalledWith('[eye] link · port held by another program')
      const lines = vi.mocked(f.host.log).mock.calls.map(([line]) => line)
      expect(lines.filter((line) => line.includes(held.path) || line.includes('EYE01'))).toEqual([])
      f.options.canUseUsb.mockReturnValue(false)
      expect(await open(eye, vi.fn(), vi.fn())).toBeNull()
      expect(f.options.open).not.toHaveBeenCalled()

      // USB passes to another account while the port is opening: it is closed, never handed over.
      f.options.canUseUsb.mockReturnValue(true)
      let finish: (() => void) | undefined
      f.options.open.mockImplementationOnce(async (path, onData, onClosed) => {
        const peer = new Peer(path, onData, onClosed)
        f.ports.push(peer)
        await new Promise<void>((resolve) => { finish = resolve })
        return peer
      })
      const opening = open(eye, vi.fn(), vi.fn())
      await vi.waitFor(() => expect(finish).toBeDefined())
      f.options.canUseUsb.mockReturnValue(false)
      finish!()
      expect(await opening).toBeNull()
      expect(f.ports.at(-1)!.isOpen).toBe(false)

      f.options.canUseUsb.mockReturnValue(true)
      await f.fleet.stop()
      f.options.open.mockClear()
      expect(await open(eye, vi.fn(), vi.fn())).toBeNull()
      expect(f.options.open).not.toHaveBeenCalled()
    } finally { await f.fleet.stop() }
  })

  it('on Windows the dock\'s opener opens once, with no probe, and a port another program holds gives null', async () => {
    // harness-serial's probe is an open of its own, and each open reboots the Eye's ESP32.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const eyeDock = dock()
    const f = fixture({ eye: eyeDock })
    f.setPorts([eye])
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(eyeDock.seen).toHaveBeenCalledWith([eye], expect.any(Function)))
      const open = eyeDock.seen.mock.calls[0]![1]
      expect(await open(eye, vi.fn(), vi.fn())).toBe(f.ports[0])

      const busy = Object.assign(new Error('busy: another program has the port'), { code: 'EBUSY' })
      f.options.open.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy)
      expect(await open(eye, vi.fn(), vi.fn())).toBeNull()
      expect(await open(eye, vi.fn(), vi.fn())).toBeNull()
      const held = vi.mocked(f.host.log).mock.calls.filter(([line]) => line === '[eye] link · port held by another program')
      expect(held).toHaveLength(1)
      expect(f.options.open).toHaveBeenCalledTimes(3)
      expect(f.options.inUse).not.toHaveBeenCalledWith(eye.path)
    } finally {
      await f.fleet.stop()
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('the dock hears [] when USB passes to another account and when the fleet stops', async () => {
    const eyeDock = dock()
    const f = fixture({ eye: eyeDock })
    f.setPorts([eye])
    try {
      f.fleet.start()
      await vi.waitFor(() => expect(eyeDock.seen).toHaveBeenCalledWith([eye], expect.any(Function)))
      f.options.canUseUsb.mockReturnValue(false)
      await scan(f.fleet)
      expect(eyeDock.seen).toHaveBeenLastCalledWith([], expect.any(Function))
      f.options.canUseUsb.mockReturnValue(true)
      await scan(f.fleet)
      expect(eyeDock.seen).toHaveBeenLastCalledWith([eye], expect.any(Function))
      await f.fleet.stop()
      expect(eyeDock.seen).toHaveBeenLastCalledWith([], expect.any(Function))
    } finally { await f.fleet.stop() }
  })

  it('the end-to-end discovery reads {path, serial, eye: true} rows as Eye ports', async () => {
    const listed = '[{"path":"/dev/ttys001","serial":"E2E-1"},{"path":"/dev/ttys003","serial":"EYE-1","eye":true},{"path":"/dev/ttys004","serial":"E2E-2","eye":"yes"}]'
    const { discover } = testDialDiscovery('/tmp/dials.json', () => listed)
    const ports = await discover!()
    expect(ports).toEqual([
      device('/dev/ttys001', 'E2E-1'),
      { path: '/dev/ttys003', vendorId: 0x1a86, productId: 0x55d2, serialNumber: 'EYE-1', iface: 2 },
      device('/dev/ttys004', 'E2E-2'),
    ])
    expect(ports.map(isEyePort)).toEqual([false, true, false])
  })
})

// dial-rang.json (#6157): the fleet tells it what the core asks and closes, whether or not a dial is plugged in, so a
// request closed while no dial was there leaves nothing to keep silent after a restart.
describe('which request rang on which dial', () => {
  it('a question and a hold open their request in the file, a close drops it, with no dial plugged in', async () => {
    const f = fixture()
    const rang = { knows: vi.fn(() => false), rang: vi.fn(), open: vi.fn(), closed: vi.fn() }
    Object.assign(f.host, { rang })
    const questions = [{ key: 'k', q: 'Run printf hi?', options: ['Yes', 'No'] }]
    await f.fleet.question('a', 'req-1', questions)
    await f.fleet.hold('a', 'req-1', questions)
    await f.fleet.questionClose('a', 'req-1')
    expect(f.ports).toEqual([])
    expect(rang.open.mock.calls).toEqual([['req-1'], ['req-1']])
    expect(rang.closed.mock.calls).toEqual([['req-1']])
  })
})
