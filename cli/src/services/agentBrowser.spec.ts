import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentLife } from '../core/agentLife.js'
import { emptyPorts, type AgentBrowserPort, type Asker, type CoreApi, type CorePorts, type ServiceRequests, type TurnDelivery } from '../core/api.js'
import type { AgentBrowserFrame } from '../lib/agentFrame.js'
import type { RegisteredSession } from '../lib/registry.js'
import { decodeTerminalLocal } from '../lib/terminalBinary.js'
import { fakeCore } from '../testing/fakeCore.js'
import { browserAssetsHash } from './agentBrowser/assets.js'
import { fakePodman, type FakePodman } from './agentBrowser/fakePodman.js'
import { imageTag } from './agentBrowser/image.js'
import { READY_LINE, STOPPED_LINE } from './agentBrowser/notices.js'
import { createPodman, type Availability } from './agentBrowser/podman.js'
import { runAgentBrowserService } from './agentBrowserProcess.js'
import type { ServiceProcessOptions } from './process.js'
import { defaultSettings, settingsHash, type BrowserSettings } from './agentBrowser/settings.js'
import { Setup } from './agentBrowser/setup.js'
import { StateFile } from './agentBrowser/stateFile.js'
import { ToolServers, WINDOW_MS } from './agentBrowser/toolServers.js'
import { resetAgentTmpSweep } from '../lib/agentTmp.js'
import { Browsers } from './agentBrowser/browsers.js'
import { Containers } from './agentBrowser/containers.js'
import { AGENT_BROWSER_REQUESTS, daemonIdOf, startAgentBrowser, type AgentBrowserOptions } from './agentBrowser.js'

vi.mock('node:child_process', async (importOriginal) =>
  (await import('./agentBrowser/fakePodman.js')).trackingFakes(await importOriginal<typeof import('node:child_process')>()))
// Pass-through. `refuse`: every rename onto agent-browser.json fails with this code, as a disk that refuses the save.
const disk = vi.hoisted(() => ({ refuse: undefined as string | undefined }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      if (disk.refuse && String(args[1]).endsWith('agent-browser.json')) throw Object.assign(new Error(`${disk.refuse}: refused, rename`), { code: disk.refuse })
      return actual.renameSync(...args)
    },
  }
})
// A case's time is real child processes (each fake podman call is a fresh sh + Node) and scales with load: on a 10-core Mac
// (2026-11-21) the slowest took 2.9 s alone and 20.8 s beside 9 copies under coverage; #4520's test:core timed out 1-3 a run.
// Every deadline a case checks runs on fake timers, so this wall-clock bound only cuts off a hung case.
vi.setConfig({ testTimeout: 120_000 })

const GiB = 1024 ** 3
const NOW = new Date('2026-11-10T12:00:00Z')
const HOST = { timeZone: 'Asia/Ho_Chi_Minh', languages: 'vi-VN' }
const LOCAL: Asker = { local: true, owner: true }
const OTHER_DESKTOP: Asker = { local: false, owner: true, accountOwner: true }
const SHARE_GUEST: Asker = { local: false, owner: true, accountOwner: true, guest: 'kim@acme.io' }
const PLAIN_OWNER: Asker = { local: false, owner: true }

const session = (agentId: string, over: Partial<RegisteredSession> = {}) => ({ agentId, sessionId: `s-${agentId}`, browser: true, ...over }) as RegisteredSession

let fake: FakePodman
let dataDir: string
const started: CorePorts[] = []
const servers: Server[] = []

beforeEach(() => {
  fake = fakePodman()
  dataDir = mkdtempSync(join(tmpdir(), 'agent-browser-'))
  fake.reply('info --format json', { stdout: JSON.stringify({ version: { Version: '5.8.1' }, host: { memTotal: 8 * GiB } }) })
  fake.reply('ps', { stdout: '[]' })
  fake.reply('images --format json --filter reference=localhost/harness-browser', {
    stdout: JSON.stringify([{ Names: [`localhost/${imageTag(browserAssetsHash(), NOW)}`], Created: 1, Containers: 0 }]),
  })
})
afterEach(async () => {
  vi.useRealTimers()
  await stopAll()
  for (const server of servers.splice(0)) server.close()
  rmSync(dataDir, { recursive: true, force: true })
  disk.refuse = undefined
  vi.restoreAllMocks()
})

/** Every service stopped and the fake removed once its calls have ended: a save's restart goes on after the request. */
async function stopAll() {
  for (const ports of started.splice(0)) ports.agentBrowser?.stop()
  await fake.remove()
}

/** The port, and what the core tells the service of agents as it follows them (core/agentLife.ts): a look at a live
 *  agent, its end, its purge and a new agent in the pane one ended in. */
type Port = AgentBrowserPort & {
  published(agentId: string): AgentBrowserFrame | undefined
  running(session: RegisteredSession): void
  ended(agentId: string): void
  purged(agentId: string): void
  taken(from: string, to: RegisteredSession): void
}

function start(core: CoreApi = fakeCore({ dataDir }), options: AgentBrowserOptions = {}, hub = createAgentLife({ live: () => [], notify: () => true, hears: {} })) {
  const published = new Map<string, AgentBrowserFrame>()
  core.agents.publishFrame = vi.fn((session, fields) => {
    if (fields.browser) published.set(session.agentId, fields.browser as AgentBrowserFrame)
    else published.delete(session.agentId)
  })
  hub.follow(event => { if (event.kind === 'ended' || event.kind === 'purged') published.delete(event.agentId) })
  // A core the spec lends no following follows through [hub].
  core.agents.follow ??= hub.follow
  const ports = emptyPorts()
  started.push(ports)
  const requests = startAgentBrowser(core, ports, {
    podman: createPodman({ resolve: async () => fake.path, platform: 'linux' }),
    platform: 'linux',
    host: HOST,
    now: () => NOW,
    // Which agents are here, unless the spec says: no answer, which deletes no browser.
    everyAgent: async () => null,
    // A measure is real fake calls, which a loaded machine slows past the service's 10 s: no case's answer rests on that
    // bound but the one that checks it, on fake timers.
    measureWaitMs: 60_000,
    ...options,
  }) as ServiceRequests
  const port: Port = { ...ports.agentBrowser!, published: id => published.get(id), running: hub.running, ended: id => { published.delete(id); hub.ended(id) }, purged: id => { published.delete(id); hub.purged(id, []) }, taken: hub.taken }
  return { port, requests, core, hub }
}

/** What podman was asked, as argv lines, without the event stream's reconnects. */
const asked = () => fake.calls().map(call => call.args.join(' ')).filter(line => !line.startsWith('events '))

/** Each fake podman call starts a Node process: a few of them in a row take longer than waitFor's default second, and with
 * every call 400 ms slower (a loaded machine) the slowest case took 13.9 s. 60 s checks nothing tighter: no case times a wait. */
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 60_000 })

/** The default screen, portrait: the frame's `browser` carries it until another is saved. */
const PORTRAIT = { width: 1080, height: 1920 }

async function ready(port: Port, agentId: string, screen = PORTRAIT) {
  await eventually(() => expect(port!.published(agentId)).toEqual({ state: 'ready', screen }))
}

/** The fake podman, with its event stream watched: that child reads stdin to its end, so the fake never logs it. */
function podmanHere() {
  const podman = createPodman({ resolve: async () => fake.path, platform: 'linux' })
  return { podman, spawn: vi.spyOn(podman, 'spawn') }
}

/**
 * A browser's viewers, as the core stands for them (core/browserStreams.ts): what a stream answers and the screen's
 * bytes it sends, and each exec the service started to pipe a screen, which the spec drives in place of `socat`.
 */
function viewing(clients = true) {
  const podman = createPodman({ resolve: async () => fake.path, platform: 'linux' })
  const real = podman.spawn
  const pipes: Array<EventEmitter & { args: string[]; stdin: PassThrough; stdout: PassThrough; kill: ReturnType<typeof vi.fn> }> = []
  vi.spyOn(podman, 'spawn').mockImplementation((args) => {
    if (args[0] !== 'exec') return real(args)
    // Running, as a child Node started: no exit code and no signal yet.
    const pipe = Object.assign(new EventEmitter(), { args, stdin: new PassThrough(), stdout: new PassThrough(), stderr: null, exitCode: null, signalCode: null, kill: vi.fn(() => true) })
    pipes.push(pipe)
    return pipe as unknown as ChildProcess
  })
  const frames: Array<[connId: string, type: string, payload: Record<string, unknown>]> = []
  const screen: Array<[streamId: string, seq: number, bytes: string]> = []
  const core = fakeCore({ dataDir, ...(clients ? { clients: {
    browserFrame: (connId, type, payload) => { frames.push([connId, type, payload]); return true },
    // The service frames them as a window is sent them, and the core sends that frame on as it is.
    browserBytes: (frame) => {
      const { streamId, seq, bytes } = decodeTerminalLocal(frame)!
      screen.push([streamId, seq, Buffer.from(bytes).toString()])
      return true
    },
  } } : {}) })
  let opens = 0
  /** A viewer's open through the port: the stream it was given, or why none. */
  const open = (port: AgentBrowserPort, agentId: string, asker: Asker = LOCAL, connId = 'local:w'): string => {
    const requestId = `r-${++opens}`
    expect(port.stream(connId, 'agent_browser_open', { requestId, agentId }, asker)).toBe(true)
    const answer = frames.find(([, type, payload]) => type === 'agent_browser_open_result' && payload.requestId === requestId)![2]
    return (answer.streamId ?? answer.error) as string
  }
  const closes = () => frames.filter(([, type]) => type === 'agent_browser_close').map(([connId, , payload]) => [connId, payload.streamId, payload.reason])
  return { podman, pipes, core, frames, screen, open, closes }
}
const VNC_PIPE_ARGS = (profile: string) => ['exec', '-i', `harness-browser-${profile}`, 'socat', 'STDIO', 'TCP:127.0.0.1:5900']

function saveState(browsers: Record<string, BrowserSettings>, deleting: string[] = []) {
  writeFileSync(join(dataDir, 'agent-browser.json'), JSON.stringify({ browsers, deleting, setup: null }), { mode: 0o600 })
}

const savedState = () => JSON.parse(readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')) as { browsers: Record<string, unknown>; deleting: string[]; told?: Record<string, true>; held?: Record<string, true> }

/**
 * The service on a core whose agents it follows as every service does (core/agentLife.ts): [rows] are the agents that run
 * here, told to it as it starts, then each run (`attach`), end (`end`), purge (`purge`) and pane taken (`move`). Whose
 * Browser is on is the service's own, in its state file. The lines it types are recorded, and the spec says what became
 * of them.
 */
function startSwitching(rows: RegisteredSession[] = [session('a1', { browser: undefined })], over: {
  count?: (name: string) => void
  options?: AgentBrowserOptions
  agents?: Partial<CoreApi['agents']>
  core?: Parameters<typeof fakeCore>[0]
} = {}) {
  const byId = new Map(rows.map(row => [row.agentId, { ...row }]))
  const live = new Set(byId.keys())
  const typed: Array<{ agentId: string; text: string; deliveryId: string }> = []
  const listeners = new Set<(event: TurnDelivery) => void>()
  const hub = createAgentLife({ live: () => [...byId.values()].filter(row => live.has(row.agentId)), notify: () => true, hears: {} })
  const core = fakeCore({
    dataDir,
    ...over.core,
    ...(over.count ? { count: over.count } : {}),
    agents: { byAgent: (agentId: string) => byId.get(agentId), follow: hub.follow, ...over.agents },
    turns: {
      // Only what a line is: its agent, its text and its id. A delivery's options are the core's to read.
      deliver: vi.fn((agentId: string, text: string, deliveryId: string) => { typed.push({ agentId, text, deliveryId }) }),
      cancelDelivery: vi.fn(() => false),
      onDelivery: vi.fn((listener: (event: TurnDelivery) => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }),
    },
  })
  const started = start(core, over.options, hub)
  return {
    ...started,
    rows: byId,
    typed,
    /** The agent runs again (a resume, a restart): the core looks at it. */
    attach: (agentId: string) => {
      live.add(agentId)
      hub.running(byId.get(agentId)!)
    },
    /** The agent's own end, or any stop of it. */
    end: (agentId: string) => {
      live.delete(agentId)
      hub.ended(agentId)
    },
    /** Deleted for good. */
    purge: (agentId: string) => {
      live.delete(agentId)
      hub.purged(agentId, [`s-${agentId}`])
    },
    /** [to] took the pane [from] ended in (core/agents/discovery.ts). */
    move: (from: string, to: string) => hub.taken(from, byId.get(to)!),
    hear: (deliveryId: string, state: TurnDelivery['state']) => {
      for (const listener of [...listeners]) listener({ deliveryId, sessionId: deliveryId.split(':')[1]!, state })
    },
  }
}

/** Whose Browser is on, as the service keeps it. */
const turnedOn = () => (savedState() as { on?: Record<string, true> }).on ?? {}

/** A line typed into [agentId]: its text and its id's prefix, never the whole delivery. */
const lineTo = (agentId: string, text: string, kind: 'ready' | 'stopped') =>
  ({ agentId, text, deliveryId: expect.stringMatching(new RegExp(`^agent-browser:${agentId}:${kind}:`)) })

/** The stop's removal has finished: the proxy secret is removed once at each start and once at each stop. */
const secretsRemoved = (agentId: string) => asked().filter(call => call === `secret rm harness-proxy-${agentId}`).length

/** An HTTP proxy on loopback that answers the exit lookup. */
async function lookupProxy(answer: Record<string, unknown> = { status: 'success', timezone: 'Europe/Paris', query: '203.0.113.7' }): Promise<number> {
  const server = createServer(socket => socket.once('data', () => socket.end(`HTTP/1.1 200 OK\r\n\r\n${JSON.stringify(answer)}`)))
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  return (server.address() as AddressInfo).port
}

describe('the daemon\'s label on its containers', () => {
  const labelOf = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 16)
  const moved = { env: {}, exists: (path: string) => path === '/h/.local/share/harness', isFile: (path: string) => path === '/h/.local/share/harness/.harness-root' }
  const notMoved = { env: {}, exists: (path: string) => path === '/h/.harness', isFile: () => false }

  it('the label is the folder\'s old spelling when the data folder is the default one under the XDG roots', () => {
    expect(daemonIdOf('/h/.local/share/harness/cli/data', '/h', 'linux', moved)).toBe(labelOf('/h/.harness/cli/data'))
  })

  it('a data folder set by ADAPTER_DATA_DIR labels as given', () => {
    expect(daemonIdOf('/srv/harness-data', '/h', 'linux', moved)).toBe(labelOf('/srv/harness-data'))
  })

  it('macOS and a legacy home label as before', () => {
    expect(daemonIdOf('/h/.harness/cli/data', '/h', 'darwin', moved)).toBe(labelOf('/h/.harness/cli/data'))
    expect(daemonIdOf('/h/.harness/cli/data', '/h', 'linux', notMoved)).toBe(labelOf('/h/.harness/cli/data'))
  })
})

describe('the agent browser service', () => {
  it('declares its requests and answers each', () => {
    const { requests } = start()
    expect(Object.keys(requests).sort()).toEqual([...AGENT_BROWSER_REQUESTS].sort())
    expect(daemonIdOf('/data')).toMatch(/^[0-9a-f]{16}$/)
    expect(daemonIdOf('/data')).toBe(daemonIdOf('/data/'))
    expect(daemonIdOf('/data')).not.toBe(daemonIdOf('/other'))
  })

  it('attached starts a browser only for browser:true sessions, and counts agent_browser_enabled once per agent', async () => {
    const count = vi.fn()
    const { port } = start(fakeCore({ dataDir, count }))
    port.running(session('a1'))
    port.running(session('a1'))
    port.running(session('a2', { browser: undefined }))
    await ready(port, 'a1')
    expect(port.published('a2')).toBeUndefined()
    expect(asked().filter(line => line.includes('harness-browser-a2'))).toEqual([])
    expect(asked().filter(line => line.startsWith('create '))).toHaveLength(1)
    expect(count.mock.calls.filter(([name]) => name === 'agent_browser_enabled')).toEqual([['agent_browser_enabled']])
    expect(count).toHaveBeenCalledWith('agent_browser_start_ok')
    // The next daemon finds it in the state file: the same agent is not counted again.
    port.stop()
    const again = start(fakeCore({ dataDir, count }))
    again.port.running(session('a1'))
    await ready(again.port, 'a1')
    expect(count.mock.calls.filter(([name]) => name === 'agent_browser_enabled')).toHaveLength(1)
  })

  it('labels its containers with a stable hash of its data folder', async () => {
    const { podman, spawn } = podmanHere()
    const { port } = start(undefined, { podman })
    port.running(session('a1'))
    await ready(port, 'a1')
    expect(asked().find(line => line.startsWith('create '))).toContain(`--label harness.daemon=${daemonIdOf(dataDir)}`)
    // One event stream, for this daemon's exits alone.
    expect(spawn.mock.calls).toEqual([[['events', '--format', 'json', '--filter', 'event=died', '--filter', `label=harness.daemon=${daemonIdOf(dataDir)}`]]])
  })

  it('stopped stops, deleted deletes', async () => {
    const { port } = start()
    port.running(session('a1'))
    await ready(port, 'a1')
    port.ended('a1')
    await eventually(() => expect(asked()).toContain('network rm harness-browser-a1'))
    expect(asked()).toContain('rm --force --time 10 harness-browser-a1')
    expect(asked()).not.toContain('volume rm harness-browser-a1')
    expect(port.published('a1')).toBeUndefined()
    // The proxy secret lives only while its container does.
    const secretRemoves = () => asked().filter(line => line === 'secret rm harness-proxy-a1').length
    await eventually(() => expect(secretRemoves()).toBe(2))
    // A stopped agent is still listed: its purge deletes its browser and its profile.
    port.purged('a1')
    await eventually(() => expect(asked()).toContain('volume rm harness-browser-a1'))
    await eventually(() => expect(secretRemoves()).toBe(3))
    // An agent without a browser costs Podman nothing: none is asked for its stop or its delete.
    const before = asked().length
    port.ended('plain')
    port.purged('plain')
    expect(asked()).toHaveLength(before)
  })

  // A viewer's stream is this service's own exec into the browser's container (agentBrowser/streams.ts). Until the audit
  // of 2026-11-12 the core was handed the command line and started it, in the process that types into every terminal.
  it('a viewer\'s open is NO_BROWSER, NOT_READY, then a stream piped from the ready browser\'s screen', async () => {
    const v = viewing()
    const { port } = start(v.core, { podman: v.podman })
    expect(v.open(port, 'a1')).toBe('NO_BROWSER')
    port.running(session('a1'))
    await ready(port, 'a1')
    const stream = v.open(port, 'a1')
    expect(stream).toMatch(/^[0-9a-f-]{36}$/)
    expect(v.pipes.map(pipe => pipe.args)).toEqual([VNC_PIPE_ARGS('a1')])
    // The screen's bytes go to the core under their stream, and its viewer's to the pipe.
    v.pipes[0]!.stdout.write('RFB 003.008\n')
    await eventually(() => expect(v.screen).toEqual([[stream, 0, 'RFB 003.008\n']]))
    port.streamInput(stream, new TextEncoder().encode('RFB 003.008\n'))
    expect(v.pipes[0]!.stdin.read()?.toString()).toBe('RFB 003.008\n')
    // An ack is the stream's; a frame of no stream's kind is nobody's.
    expect(port.stream('local:w', 'agent_browser_ack', { streamId: stream, bytes: 12 }, LOCAL)).toBe(true)
    expect(port.stream('local:w', 'viewer_data', { streamId: stream }, LOCAL)).toBe(false)
    expect(v.closes()).toEqual([])
    expect(port.stream('local:w', 'agent_browser_close', { streamId: stream }, LOCAL)).toBe(true)
    expect(v.closes()).toEqual([['local:w', stream, 'closed']])

    // Who may open is `mayOpenBrowser`, here as in the core: never a share's guest or a plain owner.
    expect(v.open(port, 'a1', SHARE_GUEST, 'share')).toBe('NOT_OWNER')
    expect(v.open(port, 'a1', PLAIN_OWNER, 'web')).toBe('NOT_OWNER')
    expect(v.pipes).toHaveLength(1)

    fake.reply('info --format json', { stdout: JSON.stringify({ version: { Version: '4.3.0' }, host: { memTotal: 8 * GiB } }) })
    const old = start(fakeCore({ dataDir: mkdtempSync(join(dataDir, 'old-')), clients: v.core.clients }))
    old.port.running(session('a2'))
    await eventually(() => expect(old.port.published('a2')).toEqual({ state: 'failed', error: 'podman_old', platform: 'linux', screen: PORTRAIT }))
    expect(v.open(old.port, 'a2')).toBe('NOT_READY')
  })

  it('a stream ends with its connection, its route, a relay that refused a frame, and a viewer whose transport refused one', async () => {
    const v = viewing()
    const { port } = start(v.core, { podman: v.podman })
    port.running(session('a1'))
    await ready(port, 'a1')
    const gone = v.open(port, 'a1', OTHER_DESKTOP, 'mac-2')
    port.streamClosed('mac-2')
    const moved = v.open(port, 'a1', OTHER_DESKTOP, 'mac-3')
    // The gateway's word on its route, which it keeps; then that the route went away.
    port.streamRoute(moved, 'direct')
    expect(v.closes()).toEqual([['mac-2', gone, 'closed']])
    port.streamRoute(moved, null)
    const relayed = v.open(port, 'a1', OTHER_DESKTOP, 'mac-4')
    port.streamTransportError()
    const refused = v.open(port, 'a1')
    port.streamRefused(refused)
    expect(v.closes()).toEqual([['mac-2', gone, 'closed'], ['mac-3', moved, 'route'], ['mac-4', relayed, 'rate'], ['local:w', refused, 'backlog']])
  })

  it('a stop and a delete close the browser\'s viewers at once', async () => {
    const v = viewing()
    const { port } = start(v.core, { podman: v.podman })
    port.running(session('a1'))
    port.running(session('a2'))
    await ready(port, 'a1')
    await ready(port, 'a2')
    const first = v.open(port, 'a1')
    const second = v.open(port, 'a2', OTHER_DESKTOP, 'mac-2')
    port.ended('a1')
    port.purged('a2')
    // In the same turn, before any Podman call has ended.
    expect(v.closes()).toEqual([['local:w', first, 'agent'], ['mac-2', second, 'agent']])
  })

  // Switched off in the core's process, nothing else would end a viewer's exec: it went on piping a screen nobody
  // could use (review, 2026-11-13).
  it('every viewer\'s stream ends as the service stops, and an open with nobody asking is no open', async () => {
    const v = viewing()
    const { port } = start(v.core, { podman: v.podman })
    port.running(session('a1'))
    await ready(port, 'a1')
    expect(port.stream('local:w', 'agent_browser_open', { requestId: 'r-0', agentId: 'a1' })).toBe(false)
    expect(v.pipes).toEqual([])
    const stream = v.open(port, 'a1')
    expect(port.streamInput(stream, Uint8Array.of(1))).toBe(true)
    port.stop()
    expect(v.closes()).toEqual([['local:w', stream, 'agent']])
    expect(v.pipes[0]!.kill).toHaveBeenCalled()
  })

  it('a stream whose exec does not start is NOT_READY', async () => {
    const v = viewing()
    const { port } = start(v.core, { podman: v.podman })
    port.running(session('a1'))
    await ready(port, 'a1')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      vi.mocked(v.podman.spawn).mockImplementationOnce(() => { throw new Error('Podman is not installed') })
      expect(v.open(port, 'a1')).toBe('NOT_READY')
    } finally {
      warn.mockRestore()
    }
  })

  // A core that offers a service no browser streams (one from before 2026-11-13, were it to run this service): the
  // stream has nowhere to send, and ends at its first byte instead of piping a screen to nobody.
  it('a stream on a core that takes none of its answers or bytes ends at its first byte', async () => {
    const v = viewing(false)
    const { port } = start(v.core, { podman: v.podman })
    port.running(session('a1'))
    await ready(port, 'a1')
    expect(port.stream('local:w', 'agent_browser_open', { requestId: 'r-1', agentId: 'a1' }, LOCAL)).toBe(true)
    expect(v.pipes).toHaveLength(1)
    v.pipes[0]!.stdout.write('RFB 003.008\n')
    await eventually(() => expect(v.pipes[0]!.stdin.writableEnded).toBe(true))
  })

  it('publishes Browser state, with its screen, through the shared service API', async () => {
    const row = session('a1')
    const { port, core } = start(fakeCore({ dataDir }))
    port.running(row)
    await ready(port, 'a1')
    expect(core.agents.publishFrame).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', frameEpoch: expect.any(String) }), { browser: { state: 'starting', screen: PORTRAIT } })
    expect(core.agents.publishFrame).toHaveBeenLastCalledWith(expect.objectContaining({ agentId: 'a1' }), { browser: { state: 'ready', screen: PORTRAIT } })
    expect(core.agents.sync).not.toHaveBeenCalled()
  })

  // The frame's screen is read from the state file: one that cannot be read must not stop the frame, which goes out
  // without it, and the Desktop draws the default.
  it('a state file that cannot be read publishes the browser without its screen', async () => {
    const rejections: unknown[] = []
    const rejected = (reason: unknown) => { rejections.push(reason) }
    process.on('unhandledRejection', rejected)
    try {
      // Podman's event stream, which the case writes: a1's container exited.
      const podman = createPodman({ resolve: async () => fake.path, platform: 'linux' })
      const events = new PassThrough()
      vi.spyOn(podman, 'spawn').mockImplementation(() => Object.assign(new EventEmitter(), { stdout: events, stderr: null, kill: vi.fn() }) as unknown as ChildProcess)
      const { port } = start(fakeCore({ dataDir }), { podman })
      port.running(session('a1'))
      await ready(port, 'a1')
      writeFileSync(join(dataDir, 'agent-browser.json'), '{ not json')
      const labels = { 'harness.agent': 'a1', 'harness.daemon': daemonIdOf(dataDir) }
      fake.reply('ps -a --filter label=harness.agent=a1', { stdout: JSON.stringify([{ Names: ['harness-browser-a1'], Image: 'x', State: 'exited', ExitCode: 1, Labels: labels }]) })
      events.write(`${JSON.stringify({ Status: 'died', Type: 'container', Attributes: labels })}\n`)
      await eventually(() => expect(port.published('a1')).toEqual({ state: 'failed', error: 'state_unreadable', platform: 'linux' }))
      // Every chain of promises not waiting on a call has run.
      await new Promise(done => setImmediate(done))
      expect(rejections).toEqual([])
    } finally {
      process.off('unhandledRejection', rejected)
    }
  })

  it('setup refuses a non-local asker', async () => {
    const count = vi.fn()
    const { requests } = start(fakeCore({ dataDir, count }))
    for (const asker of [OTHER_DESKTOP, PLAIN_OWNER]) {
      expect(await requests.agent_browser_setup!({}, asker)).toEqual({ error: 'LOCAL_ONLY' })
      expect(await requests.agent_browser_state!({ pane: '%1' }, asker)).toEqual({ error: 'LOCAL_ONLY' })
    }
    // Podman is here already, and Linux runs it in no machine: setup has nothing to install, and says it is done.
    expect(await requests.agent_browser_setup!({}, LOCAL)).toEqual({ ok: true })
    await eventually(() => expect(count).toHaveBeenCalledWith('agent_browser_setup_ok'))
  })

  // Retry after a failed install runs the install again: the password dialog shows on that computer, so only it may ask.
  it('retry that would run setup again refuses a non-local asker', async () => {
    const missing = createPodman({ resolve: async () => null, exists: () => false, platform: 'linux' })
    const which = async (cmd: string) => (cmd === 'pkexec' || cmd === 'apt-get' ? `/usr/bin/${cmd}` : null)
    for (const [interactive, error] of [[true, 'podman_install_failed'], [false, 'podman_manual']] as const) {
      const run = vi.fn(async () => ({ code: 126, stdout: '', stderr: 'cancelled' }))
      const { port, requests } = start(fakeCore({ dataDir: mkdtempSync(join(dataDir, 'setup-')) }), {
        podman: missing, setup: { which, run, interactive: () => interactive },
      })
      port.running(session('a1'))
      await eventually(() => expect(port.published('a1')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'no_podman', platform: 'linux', screen: PORTRAIT }))
      expect(await requests.agent_browser_setup!({}, LOCAL)).toEqual({ ok: true })
      await eventually(() => expect(port.published('a1')).toEqual({ state: 'failed', error, platform: 'linux', screen: PORTRAIT }))
      const installs = run.mock.calls.length
      // Start of a failed browser is its Retry, with the same rule.
      for (const type of ['agent_browser_retry', 'agent_browser_start']) {
        for (const asker of [OTHER_DESKTOP, SHARE_GUEST]) {
          expect(await requests[type]!({ agentId: 'a1' }, asker), type).toEqual(asker === OTHER_DESKTOP ? { error: 'LOCAL_ONLY' } : { error: 'NOT_OWNER' })
        }
      }
      // The refusal is decided before anything runs: setup was not asked again.
      expect(port.published('a1')).toEqual({ state: 'failed', error, platform: 'linux', screen: PORTRAIT })
      expect(run).toHaveBeenCalledTimes(installs)
      expect(await requests.agent_browser_retry!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
      if (interactive) await eventually(() => expect(run).toHaveBeenCalledTimes(installs + 1))
    }
  })

  it('on win32 availability is unsupported and no process starts', async () => {
    // A state file starts the service's look at Podman at once anywhere else.
    saveState({ a1: defaultSettings(HOST) })
    const run = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }))
    const { podman, spawn } = podmanHere()
    const { port, requests } = start(undefined, { platform: 'win32', podman, setup: { run } })
    expect(await requests.agent_browser_available!({}, PLAIN_OWNER)).toEqual({ state: 'unsupported' })
    port.running(session('a1'))
    port.ended('a1')
    port.purged('a1')
    expect(port.published('a1')).toBeUndefined()
    // No stream is taken: the core refuses the open at once (core/browserStreams.ts), and the rest is told to nothing.
    expect(port.stream('local:w', 'agent_browser_open', { requestId: 'r-1', agentId: 'a1' }, LOCAL)).toBe(false)
    port.streamInput('s', Uint8Array.of(1))
    port.streamClosed('local:w')
    port.streamRoute('s', 'direct')
    port.streamTransportError()
    port.streamRefused('s')
    expect(fake.calls()).toEqual([])
    expect(spawn).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it('on win32 every other request answers UNSUPPORTED', async () => {
    const { requests } = start(undefined, { platform: 'win32' })
    expect(Object.keys(requests).sort()).toEqual([...AGENT_BROWSER_REQUESTS].sort())
    const named = ['agent_browser_available', 'agent_browser_start', 'agent_browser_stop', 'agent_browser_run', 'agent_browser_window']
    for (const type of AGENT_BROWSER_REQUESTS.filter(type => !named.includes(type))) {
      expect(await requests[type]!({ agentId: 'a1', pane: '%1' }, LOCAL), type).toEqual({ error: 'UNSUPPORTED' })
    }
    expect(fake.calls()).toEqual([])
  })

  // Desktop says Windows, not "update Harness", for the person's Start and Stop (spec § Desktop); `harness browser`
  // exits before it asks, and an older one is told the same.
  it('on win32 run and window answer NOT_ON_WINDOWS', async () => {
    const { podman, spawn } = podmanHere()
    const ofPane = vi.fn(async () => ({ agentId: 'a1', guest: false }))
    const { requests } = start(fakeCore({ dataDir, agents: { ofPane } }), { platform: 'win32', podman })
    expect(await requests.agent_browser_run!({ pane: '%7', ancestors: [4242], command: 'snapshot', args: {} }, LOCAL)).toEqual({ error: 'NOT_ON_WINDOWS' })
    expect(await requests.agent_browser_window!({ agentId: 'a1', width: 1200, height: 800 }, LOCAL)).toEqual({ error: 'NOT_ON_WINDOWS' })
    expect(ofPane).not.toHaveBeenCalled()
    expect(fake.calls()).toEqual([])
    expect(spawn).not.toHaveBeenCalled()
  })

  it('on win32 start and stop answer NOT_ON_WINDOWS and no process starts', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }))
    const { podman, spawn } = podmanHere()
    const { requests } = start(fakeCore({ dataDir }), { platform: 'win32', podman, setup: { run } })
    for (const type of ['agent_browser_start', 'agent_browser_stop']) {
      expect(await requests[type]!({ agentId: 'a1' }, LOCAL), type).toEqual({ error: 'NOT_ON_WINDOWS' })
    }
    expect(existsSync(join(dataDir, 'agent-browser.json'))).toBe(false)
    expect(fake.calls()).toEqual([])
    expect(spawn).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it('available answers what Podman is, to any asker', async () => {
    const { requests } = start()
    expect(await requests.agent_browser_available!({}, PLAIN_OWNER)).toEqual({ state: 'ready' })
    // Podman that will not answer is named, never a failed request.
    fake.reply('info --format json', { code: 125, stderr: 'cannot connect' })
    const down = start(undefined, { podman: createPodman({ resolve: async () => fake.path, platform: 'linux' }) })
    expect(await down.requests.agent_browser_available!({}, PLAIN_OWNER)).toEqual({ state: 'podman_down' })
  })

  it('retry, settings, settings_save and proxy_test refuse a share guest and a plain owner without accountOwner', async () => {
    const { port, requests } = start(undefined, { everyAgent: async () => [] })
    port.running(session('a1'))
    await ready(port, 'a1')
    for (const type of ['agent_browser_retry', 'agent_browser_settings', 'agent_browser_settings_save', 'agent_browser_proxy_test']) {
      for (const asker of [SHARE_GUEST, PLAIN_OWNER, { ...LOCAL, guest: 'kim@acme.io' }]) {
        expect(await requests[type]!({ agentId: 'a1', settings: {}, proxy: null }, asker), type).toEqual({ error: 'NOT_OWNER' })
      }
      // An agent with no browser here has none to retry or change.
      expect(await requests[type]!({ agentId: 'nobody' }, OTHER_DESKTOP), type).toEqual({ error: 'NO_BROWSER' })
      expect(await requests[type]!({}, LOCAL), type).toEqual({ error: 'NO_BROWSER' })
    }
    expect(await requests.agent_browser_retry!({ agentId: 'a1' }, OTHER_DESKTOP)).toEqual({ ok: true })
  })

  it('settings never returns the password, and the agent frame carries no setting but its screen', async () => {
    const proxy = { scheme: 'socks5' as const, host: 'proxy.example', port: 1080, username: 'kim', password: 'pw-secret' }
    saveState({ a1: { ...defaultSettings(HOST), proxy } })
    // Its exit zone cannot be looked up here: the machine's zone is used.
    const { port, requests } = start()
    port.running(session('a1'))
    await ready(port, 'a1')
    const read = await requests.agent_browser_settings!({ agentId: 'a1' }, LOCAL)
    expect(read).toEqual({ ...defaultSettings(HOST), proxy: { scheme: 'socks5', host: 'proxy.example', port: 1080, username: 'kim', passwordSet: true } })
    expect(JSON.stringify(read)).not.toContain('pw-secret')
    expect(JSON.stringify(port.published('a1'))).not.toContain('proxy')
    expect(port.published('a1')).toEqual({ state: 'ready', screen: PORTRAIT })
    // The password goes to Podman on stdin only, never in an argument.
    expect(fake.calls().find(call => call.args[0] === 'secret' && call.args[1] === 'create')!.stdin).toContain('pw-secret')
    expect(fake.calls().some(call => call.args.join(' ').includes('pw-secret'))).toBe(false)
  })

  it('a screen saved in the settings is in the frame once the browser is back', async () => {
    const { port, requests } = start()
    port.running(session('a1'))
    await ready(port, 'a1')
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), screen: '1366x768' } }, LOCAL)
    await eventually(() => expect(port.published('a1')).toEqual({ state: 'ready', screen: { width: 1366, height: 768 } }))
  })

  // A save while setup runs restarts nothing and changes no state: the frame takes the new screen at once all the same.
  it('a screen saved while setup runs is in the frame at once', async () => {
    const missing = createPodman({ resolve: async () => null, exists: () => false, platform: 'linux' })
    const which = async (cmd: string) => (cmd === 'pkexec' || cmd === 'apt-get' ? `/usr/bin/${cmd}` : null)
    const { port, requests } = start(fakeCore({ dataDir }), { podman: missing, setup: { which, run: () => new Promise(() => {}), interactive: () => true } })
    port.running(session('a1'))
    await eventually(() => expect(port.published('a1')).toMatchObject({ state: 'failed', error: 'needs_setup' }))
    await requests.agent_browser_setup!({}, LOCAL)
    await eventually(() => expect(port.published('a1')).toEqual({ state: 'setup', step: 'installing', screen: PORTRAIT }))
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), screen: '1366x768' } }, LOCAL)
    expect(port.published('a1')).toEqual({ state: 'setup', step: 'installing', screen: { width: 1366, height: 768 } })
  })

  // A screen the state file holds that is no screen of the settings: the frame goes out without it, as the core refuses
  // a part that is not a size, and the Desktop draws the default.
  it('a saved screen that is no screen publishes the browser without one', async () => {
    saveState({ a1: { ...defaultSettings(HOST), screen: 'bogus' as BrowserSettings['screen'] } })
    const { port } = start()
    port.running(session('a1'))
    await eventually(() => expect(port.published('a1')).toEqual({ state: 'ready' }))
  })

  // Only a state file that cannot be read is let pass, as `state_unreadable` already says it: any other failure is a
  // bug, and reaches whoever told the service (the core's followers say it in the log, core/agentLife.ts).
  it('a frame part that fails for anything but its state file is not swallowed', async () => {
    let heard!: (event: import('../core/api.js').AgentLife) => void
    const row = { ...session('a1'), frameEpoch: 'core:1' }
    const core = fakeCore({ dataDir, agents: { follow: listener => { heard = listener; listener({ kind: 'running', session: row }); return () => {} } } })
    const { port } = start(core)
    await ready(port, 'a1')
    vi.spyOn(StateFile.prototype, 'read').mockImplementationOnce(() => { throw new TypeError('a bug') })
    expect(() => heard({ kind: 'running', session: row })).toThrow(TypeError)
  })

  it('settings_save stores what it was given, keeps a password it was not sent, and answers it as read', async () => {
    const { port, requests } = start()
    port.running(session('a1'))
    await ready(port, 'a1')
    const proxy = { scheme: 'http', host: 'proxy.example', port: 3128, username: 'kim', password: 'pw-secret' }
    const settings = { ...defaultSettings(HOST), languages: 'vi-VN, en-US', proxy }
    expect(await requests.agent_browser_settings_save!({ agentId: 'a1', settings }, OTHER_DESKTOP)).toMatchObject({
      languages: 'vi-VN, en-US', proxy: { host: 'proxy.example', passwordSet: true },
    })
    const { password: _password, ...withoutPassword } = proxy
    expect(await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...settings, proxy: withoutPassword } }, OTHER_DESKTOP))
      .toMatchObject({ proxy: { passwordSet: true } })
    // Desktop reads this detail to tell the person to update Harness for a screen the machine does not know.
    expect(await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...settings, screen: '800x600' } }, OTHER_DESKTOP))
      .toEqual({ error: 'INVALID_SETTINGS', detail: 'invalid browser setting: screen' })
  })

  it('saving or removing a proxy, and a proxy test, count agent_browser_proxy_set, _removed, _test_ok or _test_failed', async () => {
    const count = vi.fn()
    const { port, requests } = start(fakeCore({ dataDir, count }))
    port.running(session('a1'))
    await ready(port, 'a1')
    const counted = () => count.mock.calls.map(([name]) => name as string).filter(name => name.startsWith('agent_browser_proxy'))
    const proxyPort = await lookupProxy()
    const proxy = { scheme: 'http', host: '127.0.0.1', port: proxyPort, username: 'kim', password: 'pw-secret' }
    const settings = { ...defaultSettings(HOST), proxy }
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings }, LOCAL)
    // The same proxy saved again is no new one.
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings }, LOCAL)
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...settings, proxy: null } }, LOCAL)
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...settings, proxy: null } }, LOCAL)
    expect(counted()).toEqual(['agent_browser_proxy_set', 'agent_browser_proxy_removed'])
    expect(await requests.agent_browser_proxy_test!({ agentId: 'a1', proxy }, LOCAL)).toEqual({ ok: true, address: '203.0.113.7', timeZone: 'Europe/Paris' })
    const closed = await lookupProxy()
    servers.pop()!.close()
    expect(await requests.agent_browser_proxy_test!({ agentId: 'a1', proxy: { ...proxy, port: closed } }, LOCAL)).toEqual({ ok: false })
    expect(counted().slice(2)).toEqual(['agent_browser_proxy_test_ok', 'agent_browser_proxy_test_failed'])
    expect(await requests.agent_browser_proxy_test!({ agentId: 'a1', proxy: null }, LOCAL)).toEqual({ error: 'INVALID_SETTINGS', detail: 'invalid browser setting: proxy' })
  })

  it('a proxy test without a password uses the stored one', async () => {
    const heard: string[] = []
    const server = createServer(socket => socket.once('data', (chunk) => {
      heard.push(chunk.toString())
      socket.end(`HTTP/1.1 200 OK\r\n\r\n${JSON.stringify({ status: 'success', timezone: 'Europe/Paris', query: '203.0.113.7' })}`)
    }))
    servers.push(server)
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const proxy = { scheme: 'http' as const, host: '127.0.0.1', port: (server.address() as AddressInfo).port, username: 'kim', password: 'stored' }
    saveState({ a1: { ...defaultSettings(HOST), proxy } })
    const { port, requests } = start()
    port.running(session('a1'))
    await eventually(() => expect(port.published('a1')).toBeDefined())
    const { password: _password, ...sent } = proxy
    expect(await requests.agent_browser_proxy_test!({ agentId: 'a1', proxy: sent }, LOCAL)).toMatchObject({ ok: true })
    expect(heard.at(-1)).toContain(`Basic ${Buffer.from('kim:stored').toString('base64')}`)
  })

  it('a proxy test or a save to another proxy never carries the stored password', async () => {
    const heard: string[] = []
    const server = createServer(socket => socket.once('data', (chunk) => {
      heard.push(chunk.toString())
      socket.end(`HTTP/1.1 200 OK\r\n\r\n${JSON.stringify({ status: 'success', timezone: 'Europe/Paris', query: '203.0.113.7' })}`)
    }))
    servers.push(server)
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const stored = { scheme: 'http' as const, host: 'proxy.example', port: 3128, username: 'kim', password: 'stored' }
    saveState({ a1: { ...defaultSettings(HOST), proxy: stored } })
    const { port, requests } = start()
    port.running(session('a1'))
    await eventually(() => expect(port.published('a1')).toBeDefined())
    const other = { scheme: 'http', host: '127.0.0.1', port: (server.address() as AddressInfo).port, username: 'kim' }
    expect(await requests.agent_browser_proxy_test!({ agentId: 'a1', proxy: other }, LOCAL)).toMatchObject({ ok: true })
    expect(heard).toHaveLength(1)
    expect(heard[0]).not.toContain(Buffer.from('kim:stored').toString('base64'))
    expect(await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), proxy: other } }, LOCAL))
      .toMatchObject({ proxy: { host: '127.0.0.1', passwordSet: false } })
  })

  it('state finds the agent by pane and carries the human mode', async () => {
    const ofPane = vi.fn(async (pane: string) => (pane === '%7' ? { agentId: 'a1', guest: false } : pane === '%8' ? { agentId: 'plain', guest: false } : null))
    const { port, requests } = start(fakeCore({ dataDir, agents: { ofPane } }))
    port.running(session('a1'))
    await ready(port, 'a1')
    expect(await requests.agent_browser_state!({ pane: '%7' }, LOCAL)).toEqual({ agentId: 'a1', state: 'ready', podman: fake.path, human: 'normal' })
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), humanSpeed: 'fast' } }, LOCAL)
    expect(await requests.agent_browser_state!({ pane: '%7' }, LOCAL)).toMatchObject({ human: 'fast' })
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), humanInput: false } }, LOCAL)
    expect(await requests.agent_browser_state!({ pane: '%7' }, LOCAL)).toMatchObject({ human: 'off' })
    // Outside a pane, in an agent without a browser, or with a core that cannot say: none.
    for (const pane of ['%8', '%9', undefined]) expect(await requests.agent_browser_state!({ pane }, LOCAL)).toEqual({ error: 'NO_BROWSER' })
    ofPane.mockRejectedValueOnce(new Error('no core'))
    expect(await requests.agent_browser_state!({ pane: '%7' }, LOCAL)).toEqual({ error: 'NO_BROWSER' })
    const bare = start(fakeCore({ dataDir }))
    expect(await bare.requests.agent_browser_state!({ pane: '%7' }, LOCAL)).toEqual({ error: 'NO_BROWSER' })
  })

  it('state carries Harness\'s own connection, so the relay\'s exec reaches the machine the browser runs on', async () => {
    writeFileSync(join(dataDir, 'agent-browser.json'), JSON.stringify({ browsers: {}, deleting: [], setup: null, connection: 'harness' }), { mode: 0o600 })
    fake.reply('--connection harness info --format json', { stdout: JSON.stringify({ version: { Version: '5.8.1' }, host: { memTotal: 8 * GiB } }) })
    fake.reply('--connection harness ps', { stdout: '[]' })
    fake.reply('--connection harness images --format json --filter reference=localhost/harness-browser', {
      stdout: JSON.stringify([{ Names: [`localhost/${imageTag(browserAssetsHash(), NOW)}`], Created: 1, Containers: 0 }]),
    })
    const { port, requests } = start(fakeCore({ dataDir, agents: { ofPane: async () => ({ agentId: 'a1', guest: false }) } }))
    port.running(session('a1'))
    await ready(port, 'a1')
    expect(await requests.agent_browser_state!({ pane: '%7' }, LOCAL)).toEqual({ agentId: 'a1', state: 'ready', podman: fake.path, connection: 'harness', human: 'normal' })
  })

  it('a failed browser\'s state names its failure', async () => {
    fake.reply('info --format json', { stdout: JSON.stringify({ version: { Version: '4.3.0' }, host: { memTotal: 8 * GiB } }) })
    const { port, requests } = start(fakeCore({ dataDir, agents: { ofPane: async () => ({ agentId: 'a1', guest: false }) } }))
    port.running(session('a1'))
    await eventually(() => expect(port.published('a1')).toEqual({ state: 'failed', error: 'podman_old', platform: 'linux', screen: PORTRAIT }))
    expect(await requests.agent_browser_state!({ pane: '%7' }, LOCAL)).toMatchObject({ agentId: 'a1', state: 'failed', error: 'podman_old' })
  })

  // Whose Browser is on is in that file: none is, and no browser starts, until the person's Start says why.
  it('an unreadable state file is named to the person\'s Start and to the settings, starts nothing, and nothing is removed', async () => {
    writeFileSync(join(dataDir, 'agent-browser.json'), '{ not json')
    const { port, requests } = start(fakeCore({ dataDir }), { everyAgent: async () => [session('a1')] })
    port.running(session('a1'))
    expect(await requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ error: 'STATE_UNREADABLE' })
    expect(port.published('a1')).toBeUndefined()
    expect(await requests.agent_browser_settings!({ agentId: 'a1' }, LOCAL)).toEqual({ error: 'STATE_UNREADABLE' })
    const log = vi.spyOn(console, 'log')
    port.purged('a1')
    // The delete ends at the state file it cannot record in, and says so.
    await eventually(() => expect(log).toHaveBeenCalledWith('agent browser a1: not deleted · PodmanError STATE_UNREADABLE'))
    expect(asked().filter(line => / rm |^rm /.test(line))).toEqual([])
  })

  it('service start finishes recorded purges without treating the readable agent list as complete', async () => {
    const listed = { a1: defaultSettings(HOST), a2: defaultSettings(HOST), a3: defaultSettings(HOST) }
    for (const everyAgent of [async () => [session('a1')], async () => { throw new Error('timed out') }, async () => null]) {
      await stopAll()
      fake = fakePodman()
      fake.reply('ps', { stdout: '[]' })
      saveState(listed, ['a9'])
      start(fakeCore({ dataDir }), { everyAgent })
      await eventually(() => expect(savedState().deleting).toEqual([]))
      expect(Object.keys(savedState().browsers).sort()).toEqual(['a1', 'a2', 'a3'])
      expect(asked()).toContain('volume rm harness-browser-a9')
      const listing = `ps --filter label=harness.daemon=${daemonIdOf(dataDir)} --format json`
      const sweeping = `ps -a --filter label=harness.daemon=${daemonIdOf(dataDir)} --format json`
      await eventually(() => expect(asked()).toContain(listing))
      expect(asked().filter(line => line !== listing && line !== sweeping && !line.includes('harness-browser-a9') && !line.includes('harness-proxy-a9'))).toEqual([])
    }
  })

  // `harness browser`'s screenshots and long output where nothing sets a TMPDIR (agentClient/browserOutput.ts): the core
  // swept them at each launch until 2026-11-15.
  it('keeps a profile omitted by an unreadable saved-agent record while finishing a recorded purge', async () => {
    saveState({ archived: defaultSettings(HOST) }, ['purged'])
    start(fakeCore({ dataDir }), { everyAgent: async () => [] })
    await eventually(() => expect(savedState().deleting).toEqual([]))
    const listing = `ps --filter label=harness.daemon=${daemonIdOf(dataDir)} --format json`
    await eventually(() => expect(asked()).toContain(listing))
    expect(asked().filter(line => line.startsWith('volume rm '))).toEqual(['volume rm harness-browser-purged'])
    expect(Object.keys(savedState().browsers)).toEqual(['archived'])
  })

  it('sweeps the agents\' folder of what nothing changed in for a week, as it begins', async () => {
    resetAgentTmpSweep()
    const shot = join(dataDir, 'agent-tmp', 'browser', 'shot.png')
    mkdirSync(join(dataDir, 'agent-tmp', 'browser'), { recursive: true })
    writeFileSync(shot, 'png')
    saveState({})
    const log = vi.spyOn(console, 'log')
    // A clock past the file's own change time by more than a week: what it holds is a week old.
    start(fakeCore({ dataDir }), { now: () => new Date(Date.now() + 8 * 24 * 60 * 60_000) })
    await eventually(() => expect(log).toHaveBeenCalledWith('[agent-tmp] removed 1 entries nothing had changed in for 7 days'))
    expect(existsSync(shot)).toBe(false)
  })

  it('inline migration reads the legacy flag from the core list without using omissions to delete profiles', async () => {
    saveState({ a1: defaultSettings(HOST), unreadable: defaultSettings(HOST) })
    const all = vi.fn(() => [session('a1')])
    const sw = startSwitching([session('b1', { browser: undefined })], { agents: { all }, options: { everyAgent: undefined } })
    sw.move('a1', 'b1')
    await ready(sw.port, 'b1')
    expect(all).toHaveBeenCalledOnce()
    expect(Object.keys(savedState().browsers).sort()).toEqual(['b1', 'unreadable'])
    expect(asked().filter(call => call.startsWith('volume rm'))).toEqual([])
  })

  // In its own process, before the core has answered what it follows: it cannot tell an agent that ended from one it
  // has not heard of yet, and stops nothing on a guess.
  it('stops no browser as it starts until it has caught up with the core\'s agents', async () => {
    saveState({ a1: defaultSettings(HOST) })
    fake.reply('ps', { stdout: JSON.stringify([{ Names: ['harness-browser-a1'], Labels: { 'harness.agent': 'a1', 'harness.daemon': daemonIdOf(dataDir) }, State: 'running' }]) })
    const followed = vi.fn(async () => false)
    start(fakeCore({ dataDir }), { followed, everyAgent: async () => [session('a1')] })
    await eventually(() => expect(followed).toHaveBeenCalled())
    await new Promise(done => setImmediate(done))
    expect(asked()).not.toContain('rm --force --time 10 harness-browser-a1')
  })

  // A stop of an agent's harness is the agent cleanup's to hear (core/agentLife.ts): an ended agent's browser stops on
  // its end, never on its stop.
  it('hears nothing in a stop of an agent: its end stops the browser', async () => {
    const { port, hub } = start()
    port.running(session('a1'))
    await ready(port, 'a1')
    hub.stopped('a1')
    expect(port.published('a1')).toEqual({ state: 'ready', screen: PORTRAIT })
  })

  it('a Stop when nothing was ever turned on answers ok', async () => {
    saveState({ a1: defaultSettings(HOST) })
    const { requests } = start()
    expect(await requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(turnedOn()).toEqual({})
  })

  it('a failure that is not Podman\'s is the service\'s own, and counts against it', async () => {
    const podman = createPodman({ resolve: async () => fake.path, platform: 'linux' })
    const broken = { ...podman, available: async () => { throw new Error('a bug') }, path: async () => { throw new Error('a bug') } }
    const { port, requests } = start(fakeCore({ dataDir, agents: { ofPane: async () => ({ agentId: 'a1', guest: false }) } }), { podman: broken })
    await expect(requests.agent_browser_available!({}, LOCAL)).rejects.toThrow('a bug')
    port.running(session('a1'))
    await eventually(() => expect(port.published('a1')).toEqual({ state: 'failed', error: 'podman_down', platform: 'linux', screen: PORTRAIT }))
    await expect(requests.agent_browser_state!({ pane: '%7' }, LOCAL)).rejects.toThrow('a bug')
  })

  it('an exit on the event stream is looked at, and a stream that reconnects looks once at what runs', async () => {
    const children: Array<{ stdout: PassThrough; emit(event: string): void }> = []
    const podman = createPodman({ resolve: async () => fake.path, platform: 'linux' })
    vi.spyOn(podman, 'spawn').mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: null, kill: vi.fn() })
      children.push(child)
      return child as unknown as ChildProcess
    })
    const { port } = start(undefined, { podman })
    port.running(session('a1'))
    await ready(port, 'a1')
    await eventually(() => expect(children).toHaveLength(1))
    const exitLookups = () => asked().filter(line => line === `ps -a --filter label=harness.agent=a1 --filter label=harness.daemon=${daemonIdOf(dataDir)} --format json`).length
    const before = exitLookups()
    children[0]!.stdout.write(`${JSON.stringify({ Status: 'died', Type: 'container', Attributes: { 'harness.daemon': daemonIdOf(dataDir), 'harness.agent': 'a1' } })}\n`)
    await eventually(() => expect(exitLookups()).toBe(before + 1))
    const listings = () => asked().filter(line => line === `ps --filter label=harness.daemon=${daemonIdOf(dataDir)} --format json`).length
    const listed = listings()
    children[0]!.emit('close')
    await eventually(() => expect(children).toHaveLength(2))
    await eventually(() => expect(listings()).toBe(listed + 1))
  })

  it('without a state file it waits for its first use to look at Podman', async () => {
    const everyAgent = vi.fn(async () => [])
    const { podman } = podmanHere()
    const path = vi.spyOn(podman, 'path')
    // The first use asks for Podman's path and the core's agents at once, before any await: none of them yet.
    const { requests } = start(fakeCore({ dataDir }), { podman, everyAgent })
    expect(path).not.toHaveBeenCalled()
    expect(everyAgent).not.toHaveBeenCalled()
    expect(fake.calls()).toEqual([])
    await requests.agent_browser_available!({}, LOCAL)
    expect(everyAgent).not.toHaveBeenCalled()
    expect(asked()).toContain('info --format json')
  })

  it('a browser with no Podman here waits for setup, and its tools are told no path', async () => {
    const missing = createPodman({ resolve: async () => null, exists: () => false, platform: 'linux' })
    const { port, requests } = start(fakeCore({ dataDir, agents: { ofPane: async () => ({ agentId: 'a1', guest: false }) } }), { podman: missing })
    port.running(session('a1'))
    await eventually(() => expect(port.published('a1')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'no_podman', platform: 'linux', screen: PORTRAIT }))
    expect(await requests.agent_browser_state!({ pane: '%7' }, LOCAL)).toEqual({ agentId: 'a1', state: 'failed', error: 'needs_setup', podman: '', human: 'normal' })
  })

  it('stopped before Podman was looked for, it starts no event stream', async () => {
    saveState({})
    const { podman, spawn } = podmanHere()
    const path = vi.spyOn(podman, 'path')
    start(undefined, { podman }).port.stop()
    // The stream starts, or not, in the callbacks on that first look; setImmediate runs after every one of them.
    await path.mock.results[0]!.value
    await new Promise(done => setImmediate(done))
    expect(spawn).not.toHaveBeenCalled()
  })

  it('with no clock handed in, runs the image of this week', async () => {
    fake.reply('images --format json --filter reference=localhost/harness-browser', {
      stdout: JSON.stringify([{ Names: [`localhost/${imageTag(browserAssetsHash(), new Date())}`], Created: 1, Containers: 0 }]),
    })
    const { port } = start(undefined, { now: undefined })
    port.running(session('a1'))
    await ready(port, 'a1')
    expect(asked().some(line => line.startsWith('build '))).toBe(false)
  })

  it('with nothing handed in, reads the machine\'s zone and language and runs the real Podman finder', () => {
    const { requests } = start(fakeCore({ dataDir }), { podman: undefined, platform: undefined, host: undefined, now: undefined })
    expect(Object.keys(requests)).toHaveLength(AGENT_BROWSER_REQUESTS.length)
  })
})

describe('the person\'s Start and Stop', () => {
  it('start and stop are refused NOT_OWNER for a guest and a machine share, and allowed for the person\'s other Desktop', async () => {
    const sw = startSwitching()
    for (const type of ['agent_browser_start', 'agent_browser_stop']) {
      for (const asker of [SHARE_GUEST, PLAIN_OWNER, { ...LOCAL, guest: 'kim@acme.io' }]) {
        expect(await sw.requests[type]!({ agentId: 'a1' }, asker), type).toEqual({ error: 'NOT_OWNER' })
      }
    }
    expect(existsSync(join(dataDir, 'agent-browser.json'))).toBe(false)
    expect(await sw.requests.agent_browser_start!({ agentId: 'a1' }, OTHER_DESKTOP)).toEqual({ ok: true })
    expect(turnedOn()).toEqual({ a1: true })
    await ready(sw.port, 'a1')
    expect(await sw.requests.agent_browser_stop!({ agentId: 'a1' }, OTHER_DESKTOP)).toEqual({ ok: true })
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('a1')).toBeUndefined()
  })

  it('a Stop supersedes a Start waiting for catch-up, and a later Start can still turn it on', async () => {
    let caughtUp!: (ready: boolean) => void
    const pending = new Promise<boolean>(resolve => { caughtUp = resolve })
    const sw = startSwitching(undefined, { options: { followed: () => pending } })
    const first = sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    caughtUp(true)
    await first
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('a1')).toBeUndefined()
    expect(asked().some(call => call.startsWith('create '))).toBe(false)
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
  })

  it('two Starts awaiting catch-up keep the newer intent until its own answer arrives', async () => {
    const replies: Array<(ready: boolean) => void> = []
    const sw = startSwitching(undefined, { options: { followed: () => new Promise(resolve => { replies.push(resolve) }) } })
    const first = sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    const second = sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    replies[0]!(true)
    await first
    expect(existsSync(join(dataDir, 'agent-browser.json'))).toBe(false)
    replies[1]!(true)
    await second
    await ready(sw.port, 'a1')
  })

  it.each(['ended', 'purged', 'taken', 'service stopped'] as const)('a Start waiting for catch-up is cancelled when %s', async kind => {
    let answer!: (ready: boolean) => void
    const pending = new Promise<boolean>(resolve => { answer = resolve })
    const sw = startSwitching(undefined, { options: { followed: () => pending } })
    const started = sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    if (kind === 'ended') sw.end('a1')
    else if (kind === 'purged') sw.purge('a1')
    else if (kind === 'taken') sw.port.taken('a1', session('b1', { browser: undefined }))
    else sw.port.stop()
    answer(true)
    await started
    expect(sw.port.published('a1')).toBeUndefined()
    expect(asked().some(call => call.startsWith('create '))).toBe(false)
  })

  // Its browser has an entry from before the update: the state file holds it, so its person's Stop is kept.
  it('a Stop before the legacy row arrives is not undone by its Browser flag', async () => {
    saveState({ a1: defaultSettings(HOST) })
    const sw = startSwitching([])
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    sw.rows.set('a1', session('a1'))
    sw.attach('a1')
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('a1')).toBeUndefined()
    expect(savedState()).toMatchObject({ adopted: { a1: true } })
  })

  it('start turns it on in the service\'s own state file, starts the browser and counts agent_browser_started; a second start does nothing', async () => {
    const count = vi.fn()
    const sw = startSwitching(undefined, { count })
    expect(await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(turnedOn()).toEqual({ a1: true })
    // The core keeps no flag of it.
    expect(sw.rows.get('a1')?.browser).toBeUndefined()
    await ready(sw.port, 'a1')
    expect(await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(asked().filter(call => call.startsWith('create '))).toHaveLength(1)
    const counted = (name: string) => count.mock.calls.filter(([metric]) => metric === name).length
    expect(counted('agent_browser_started')).toBe(1)
    expect(counted('agent_browser_enabled')).toBe(1)
  })

  // The service's process started after the core attached the agent, and has not heard it again yet.
  it('start of a browser that is on and not yet heard of starts it and counts no Start', async () => {
    const count = vi.fn()
    const sw = startSwitching([session('a1')], { count })
    expect(await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    await ready(sw.port, 'a1')
    expect(count).not.toHaveBeenCalledWith('agent_browser_started')
  })

  it('start of a failed browser tries again as Retry does', async () => {
    // Another browser of this daemon runs, on a machine with room for one.
    fake.reply('info --format json', { stdout: JSON.stringify({ version: { Version: '5.8.1' }, host: { memTotal: 3 * GiB } }) })
    fake.reply('ps', { stdout: JSON.stringify([{ Names: ['harness-browser-other'], Labels: { 'harness.agent': 'other', 'harness.daemon': daemonIdOf(dataDir) }, State: 'running' }]) })
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await eventually(() => expect(sw.port.published('a1')).toEqual({ state: 'failed', error: 'browser_limit', platform: 'linux', screen: PORTRAIT }))
    fake.reply('ps', { stdout: '[]' })
    expect(await sw.requests.agent_browser_start!({ agentId: 'a1' }, OTHER_DESKTOP)).toEqual({ ok: true })
    await ready(sw.port, 'a1')
    expect(turnedOn()).toEqual({ a1: true })
  })

  it('start for an agent that does not run is NOT_RUNNING, and for a guest\'s agent NOT_ALLOWED', async () => {
    const count = vi.fn()
    const sw = startSwitching([session('kim', { browser: undefined, guest: 'kim@acme.io' })], { count })
    expect(await sw.requests.agent_browser_start!({ agentId: 'gone' }, LOCAL)).toEqual({ error: 'NOT_RUNNING' })
    expect(await sw.requests.agent_browser_start!({}, LOCAL)).toEqual({ error: 'NOT_RUNNING' })
    expect(await sw.requests.agent_browser_start!({ agentId: 'kim' }, LOCAL)).toEqual({ error: 'NOT_ALLOWED' })
    expect(existsSync(join(dataDir, 'agent-browser.json'))).toBe(false)
    expect(sw.port.published('kim')).toBeUndefined()
    expect(count).not.toHaveBeenCalled()
    expect(fake.calls()).toEqual([])
  })

  it('stop clears the flag, removes the container, its network and its proxy secret, keeps the volume and the settings, and counts agent_browser_stopped; a stop of one that is off answers ok and does nothing', async () => {
    const count = vi.fn()
    const sw = startSwitching(undefined, { count })
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    expect(await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('a1')).toBeUndefined()
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    expect(asked()).toContain('rm --force --time 10 harness-browser-a1')
    expect(asked()).toContain('network rm harness-browser-a1')
    expect(asked()).not.toContain('volume rm harness-browser-a1')
    expect(Object.keys(savedState().browsers)).toEqual(['a1'])
    const before = asked().length
    for (const agentId of ['a1', 'nobody']) expect(await sw.requests.agent_browser_stop!({ agentId }, LOCAL)).toEqual({ ok: true })
    expect(asked()).toHaveLength(before)
    expect(count.mock.calls.filter(([metric]) => metric === 'agent_browser_stopped')).toHaveLength(1)
  })

  it('a fresh lease for an agent with Browser off starts no browser work', () => {
    let heard!: (event: import('../core/api.js').AgentLife) => void
    const row = { ...session('a1', { browser: undefined }), frameEpoch: 'first:1' }
    const core = fakeCore({ dataDir, agents: { follow: listener => { heard = listener; listener({ kind: 'running', session: row }); return () => {} } } })
    start(core)
    heard({ kind: 'running', session: { ...row, frameEpoch: 'second:1' } })
    expect(core.agents.publishFrame).toHaveBeenLastCalledWith({ ...row, frameEpoch: 'second:1' }, {})
    expect(asked()).toEqual([])
  })

  it('a core restart regenerates a pending Browser result without lending it the new lease', async () => {
    let heard!: (event: import('../core/api.js').AgentLife) => void
    const old = { ...session('a1'), frameEpoch: 'old-core:1' }
    const next = { ...old, frameEpoch: 'new-core:1' }
    let oldReady!: (ready: boolean) => void, nextReady!: (ready: boolean) => void
    const checked = vi.spyOn(Containers.prototype, 'ready')
      .mockImplementationOnce(() => new Promise(resolve => { oldReady = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { nextReady = resolve }))
    const core = fakeCore({ dataDir, agents: { follow: listener => { heard = listener; listener({ kind: 'running', session: old }); return () => {} } } })
    const sw = start(core)
    await eventually(() => expect(oldReady).toEqual(expect.any(Function)))
    heard({ kind: 'running', session: next })
    vi.mocked(core.agents.publishFrame!).mockClear()
    oldReady(true)
    await eventually(() => expect(checked).toHaveBeenCalledTimes(2))
    expect(core.agents.publishFrame).not.toHaveBeenCalledWith(next, { browser: { state: 'ready', screen: PORTRAIT } })
    nextReady(true)
    await ready(sw.port, 'a1')
    expect(core.agents.publishFrame).toHaveBeenLastCalledWith(next, { browser: { state: 'ready', screen: PORTRAIT } })
    heard({ kind: 'running', session: next })
    expect(core.agents.publishFrame).toHaveBeenLastCalledWith(next, { browser: { state: 'ready', screen: PORTRAIT } })
  })

  it('stop while it starts ends the start without a container; start right after stop waits for it', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    // The stop runs after the start in the agent's queue: once it has, the start has ended.
    await eventually(() => expect(asked()).toContain('network rm harness-browser-a1'))
    expect(asked().filter(call => call.startsWith('create '))).toEqual([])
    expect(sw.port.published('a1')).toBeUndefined()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    const calls = asked()
    expect(calls.filter(call => call.startsWith('create '))).toHaveLength(1)
    expect(calls.lastIndexOf('rm --force --time 10 harness-browser-a1')).toBeLessThan(calls.findIndex(call => call.startsWith('create ')))
    // Only the start that became ready told the agent.
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready')])
  })

  it('the ready line is typed once when the person\'s Start is ready, and the stop line at the person\'s Stop', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    expect(sw.typed).toEqual([])
    await ready(sw.port, 'a1')
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready')])
    sw.hear(sw.typed[0]!.deliveryId, 'delivered')
    expect(savedState().told).toEqual({ a1: true })
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    expect(sw.typed).toHaveLength(1)
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready'), lineTo('a1', STOPPED_LINE, 'stopped')])
    expect(savedState().told).toEqual({})
    // Started again, it is told again.
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    expect(sw.typed.slice(2)).toEqual([lineTo('a1', READY_LINE, 'ready')])
  })

  it('a Start right after a Stop starts it again once the stop is done', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    const [stopping, starting] = [sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL), sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)]
    expect(await stopping).toEqual({ ok: true })
    expect(await starting).toEqual({ ok: true })
    expect(turnedOn()).toEqual({ a1: true })
    await ready(sw.port, 'a1')
    expect(asked().filter(call => call.startsWith('create '))).toHaveLength(2)
  })

  // In its own process, a Start before the core has answered what it follows does not know whether its agent runs.
  it('start before the service has caught up with the core\'s agents asks to be asked again, and turns nothing on', async () => {
    const followed = vi.fn(async () => false)
    const sw = startSwitching(undefined, { options: { followed } })
    expect(await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser', retryable: true })
    expect(existsSync(join(dataDir, 'agent-browser.json'))).toBe(false)
    followed.mockResolvedValue(true)
    expect(await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
  })

  // As a settings save that cannot be written: the service's own failure, which counts against it.
  it('a Start whose state file cannot be written fails, and starts nothing', async () => {
    const sw = startSwitching()
    disk.refuse = 'EISDIR'
    await expect(sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).rejects.toThrow('EISDIR')
    expect(sw.port.published('a1')).toBeUndefined()
    expect(asked().filter(call => call.startsWith('create '))).toEqual([])
  })

  // The file is written beside itself and renamed over it (agentBrowser/stateFile.ts): the rename is refused.
  it('a Stop whose state file cannot be written still stops the browser, and says so', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    const log = vi.spyOn(console, 'log')
    disk.refuse = 'EACCES'
    expect(await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(sw.port.published('a1')).toBeUndefined()
    expect(log).toHaveBeenCalledWith('agent browser a1: its Stop was not kept · EACCES')
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    // An agent that does not run here is not named, and an id of none is never logged.
    sw.end('a1')
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    expect(log).toHaveBeenCalledWith('agent browser: its Stop was not kept · EACCES')
    await sw.requests.agent_browser_stop!({ agentId: 'x\ny' }, LOCAL)
    expect(log.mock.calls.flat().join('\n')).not.toContain('x\ny')
  })

  // The map is bounded by the agents of this computer (spec § Data): it holds an agent that runs here, or an id the state
  // file already holds, and is decided without the core. Waiting for the core's answer, a Stop that had none held
  // nothing, and the agent's next command started the browser its person had stopped (review, #5080).
  it('the person\'s Stop holds an agent not running here that the state file holds, with no answer from the core', async () => {
    const hasAgent = vi.fn(async () => null)
    const sw = startSwitching(undefined, { agents: { ofPane: async () => ({ agentId: 'a1', guest: false }) }, options: { hasAgent } })
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    sw.end('a1')
    expect(await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(savedState().held).toEqual({ a1: true })
    expect(turnedOn()).toEqual({})
    sw.attach('a1')
    expect(sw.port.published('a1')).toBeUndefined()
    expect(await sw.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'snapshot', args: {} }, LOCAL)).toEqual({ error: 'HELD' })
    expect(hasAgent).not.toHaveBeenCalled()
  })

  // Its work waited for the core's answer: a Start sent after it was overtaken, and the browser ended off and held.
  it('the person\'s Stop then Start of an agent not running here end on, in the order they were sent', async () => {
    let answer: ((here: boolean | null) => void) | undefined
    const sw = startSwitching(undefined, { options: { hasAgent: () => new Promise(resolve => { answer = resolve }) } })
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    sw.end('a1')
    const stopping = sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    sw.attach('a1')
    const starting = sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    answer?.(true)
    expect(await stopping).toEqual({ ok: true })
    expect(await starting).toEqual({ ok: true })
    expect(turnedOn()).toEqual({ a1: true })
    expect(savedState().held ?? {}).toEqual({})
    await ready(sw.port, 'a1')
  })

  // A state file wakes this service, and Podman, at every start of the core (core/agentBrowserLink.ts
  // `wakeAgentBrowser`); and an id a request makes up is never kept, even one the core would vouch for.
  it('a Stop of an id the state file does not hold writes nothing, and makes no state file', async () => {
    const sw = startSwitching(undefined, { options: { hasAgent: async () => true } })
    expect(await sw.requests.agent_browser_stop!({ agentId: 'nobody' }, LOCAL)).toEqual({ ok: true })
    expect(existsSync(join(dataDir, 'agent-browser.json'))).toBe(false)
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    const before = readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')
    for (const agentId of ['nobody', 'x\ny']) expect(await sw.requests.agent_browser_stop!({ agentId }, LOCAL)).toEqual({ ok: true })
    expect(readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')).toBe(before)
    expect(sw.port.published('a1')).toEqual({ state: 'ready', screen: PORTRAIT })
  })

  // It may hold the agent: its Stop is tried, and that it was not kept is said, never taken for an id it does not hold.
  it('a Stop of an agent not running here, on a state file that cannot be read, says it was not kept', async () => {
    writeFileSync(join(dataDir, 'agent-browser.json'), '{ not json')
    const sw = startSwitching([])
    const log = vi.spyOn(console, 'log')
    expect(await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(log).toHaveBeenCalledWith('agent browser: its Stop was not kept · PodmanError STATE_UNREADABLE')
  })

  it('the person\'s Stop holds the browser; their Start lifts the hold', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    expect(savedState().held).toBeUndefined()
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    expect(savedState().held).toEqual({ a1: true })
    expect(turnedOn()).toEqual({})
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    expect(savedState().held).toEqual({})
    expect(turnedOn()).toEqual({ a1: true })
    await ready(sw.port, 'a1')
  })

  it('a purge of an agent with no entry drops its hold', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    expect(savedState().held).toEqual({ a1: true })
    sw.purge('a1')
    expect(savedState().held).toEqual({})
  })

  it('the person\'s Start, Stop and refusals are logged by kind, with the id of a live agent only', async () => {
    const followed = vi.fn(async () => true)
    const sw = startSwitching([session('a1', { browser: undefined }), session('a2', { browser: undefined }), session('kim', { browser: undefined, guest: 'kim@acme.io' })], { options: { followed } })
    const log = vi.spyOn(console, 'log')
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    await sw.requests.agent_browser_start!({ agentId: 'x\ny' }, SHARE_GUEST)
    await sw.requests.agent_browser_start!({ agentId: 'x\ny' }, LOCAL)
    await sw.requests.agent_browser_stop!({ agentId: 'x\ny' }, LOCAL)
    await sw.requests.agent_browser_start!({ agentId: 'kim' }, LOCAL)
    // Its catch-up answer too: asked again, it is answered.
    followed.mockResolvedValue(false)
    await sw.requests.agent_browser_start!({ agentId: 'a2' }, LOCAL)
    const lines = log.mock.calls.map(([line]) => String(line)).filter(line => /: (start by|stop by|start refused) /.test(line))
    expect(lines).toEqual([
      'agent browser a1: start by person',
      'agent browser a1: stop by person',
      'agent browser: start refused NOT_OWNER',
      'agent browser: start refused NOT_RUNNING',
      'agent browser: stop by person',
      'agent browser kim: start refused NOT_ALLOWED',
      'agent browser a2: start refused SERVICE_UNAVAILABLE',
    ])
    expect(log.mock.calls.flat().join('\n')).not.toContain('x\ny')
  })

  it('the agent\'s own stop types nothing and keeps the mark; its resume types nothing', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    sw.hear(sw.typed[0]!.deliveryId, 'started')
    sw.end('a1')
    expect(sw.port.published('a1')).toBeUndefined()
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    expect(turnedOn()).toEqual({ a1: true })
    expect(savedState().told).toEqual({ a1: true })
    sw.attach('a1')
    await ready(sw.port, 'a1')
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready')])
  })

  it('the agent\'s end and its purge take back the line that waits for it, and its next ready is told', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    sw.end('a1')
    expect(sw.core.turns.cancelDelivery).toHaveBeenLastCalledWith(sw.typed[0]!.deliveryId)
    sw.attach('a1')
    await ready(sw.port, 'a1')
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready'), lineTo('a1', READY_LINE, 'ready')])
    sw.purge('a1')
    expect(sw.core.turns.cancelDelivery).toHaveBeenLastCalledWith(sw.typed[1]!.deliveryId)
  })

  it('the agent\'s own end after its person\'s Stop takes back the stop line that waits for it', async () => {
    const sw = startSwitching()
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    sw.hear(sw.typed[0]!.deliveryId, 'delivered')
    expect(await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(sw.typed.at(-1)).toEqual(lineTo('a1', STOPPED_LINE, 'stopped'))
    sw.end('a1')
    expect(sw.core.turns.cancelDelivery).toHaveBeenLastCalledWith(sw.typed.at(-1)!.deliveryId)
  })

  it('an agent created with browser:true by an older Desktop is started when it runs and told once', async () => {
    const sw = startSwitching([session('a1')])
    sw.attach('a1')
    await ready(sw.port, 'a1')
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready')])
    sw.hear(sw.typed[0]!.deliveryId, 'delivered')
    // The daemon restarts: the same state file, and the agent attached again.
    sw.port.stop()
    const again = startSwitching([session('a1')])
    again.attach('a1')
    await ready(again.port, 'a1')
    expect(again.typed).toEqual([])
    expect(sw.typed).toHaveLength(1)
  })

  // The core kept whose Browser was on until 2026-11-15, as a flag on each agent's row: each is taken in once, and the
  // row keeps its flag for a rollback. Delete on or after 2026-12-18, with the row's field.
  it('a row\'s flag from before is taken in once: a Stop after it is not undone by the flag the row still carries', async () => {
    const sw = startSwitching([session('a1')])
    await ready(sw.port, 'a1')
    expect(savedState()).toMatchObject({ on: { a1: true }, adopted: { a1: true } })
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    sw.end('a1')
    sw.attach('a1')
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('a1')).toBeUndefined()
    // A purge takes it out of the file, browser or not.
    sw.purge('a1')
    await eventually(() => expect(savedState()).toMatchObject({ adopted: {} }))
  })

  it('a flag that cannot be taken in is said, and taken in when its agent next runs', async () => {
    writeFileSync(join(dataDir, 'agent-browser.json'), '{ not json')
    const log = vi.spyOn(console, 'log')
    const sw = startSwitching([session('a1')])
    expect(log).toHaveBeenCalledWith('agent browser a1: its Browser flag was not taken in · PodmanError STATE_UNREADABLE')
    rmSync(join(dataDir, 'agent-browser.json'))
    sw.end('a1')
    sw.attach('a1')
    await ready(sw.port, 'a1')
    expect(turnedOn()).toEqual({ a1: true })
  })

  // An agent whose Browser is on that ended while the service could not hear it (its process and the core both
  // restarted): its browser is stopped as the service starts, once what it follows is caught up.
  it('stops a browser left running for an agent that is not here, or whose Browser is off, as it starts', async () => {
    saveState({ gone: defaultSettings(HOST), off: defaultSettings(HOST), kept: defaultSettings(HOST) })
    new StateFile(join(dataDir, 'agent-browser.json')).update(state => { state.on = { kept: true, gone: true } })
    // Each as this daemon started it, on this week's image with its settings now: kept's own start finds its browser
    // running and replaces nothing, so an `rm` of it is only ever the sweep's.
    const applied = settingsHash({ ...defaultSettings(HOST), timeZone: HOST.timeZone })
    const label = (agentId: string) => ({
      Names: [`harness-browser-${agentId}`], Image: `localhost/${imageTag(browserAssetsHash(), NOW)}`, State: 'running',
      Labels: { 'harness.agent': agentId, 'harness.daemon': daemonIdOf(dataDir), 'harness.settings': applied },
    })
    // Listed first: the look at what runs has judged it before it stops the others, so a stop of it would be asked by then.
    fake.reply('ps', { stdout: JSON.stringify([label('kept'), label('gone'), label('off')]) })
    const { port } = startSwitching([session('kept', { browser: undefined }), session('off', { browser: undefined })], { options: { everyAgent: async () => [session('kept'), session('off'), session('gone')] } })
    await eventually(() => expect(asked()).toContain('rm --force --time 10 harness-browser-off'))
    await eventually(() => expect(asked()).toContain('rm --force --time 10 harness-browser-gone'))
    // Its own start, which runs beside that look, is done too: whatever it removed is asked by then (CI, 2026-11-17).
    await ready(port, 'kept')
    expect(asked()).not.toContain('rm --force --time 10 harness-browser-kept')
  })

  it('settings are read and saved for an agent whose browser is off, a save starts nothing, and an id of no agent here is NO_BROWSER', async () => {
    const everyAgent = vi.fn(async (): Promise<RegisteredSession[] | null> => [session('a1'), session('a2')])
    const { requests } = start(fakeCore({ dataDir }), { everyAgent })
    expect(await requests.agent_browser_settings!({ agentId: 'a1' }, LOCAL)).toEqual(defaultSettings(HOST))
    const settings = { ...defaultSettings(HOST), languages: 'vi-VN, en-US' }
    expect(await requests.agent_browser_settings_save!({ agentId: 'a2', settings }, OTHER_DESKTOP)).toMatchObject({ languages: 'vi-VN, en-US' })
    expect(savedState().browsers.a2).toMatchObject({ languages: 'vi-VN, en-US' })
    expect(await requests.agent_browser_settings!({ agentId: 'a2' }, OTHER_DESKTOP)).toMatchObject({ languages: 'vi-VN, en-US' })
    const proxy = { scheme: 'http', host: '127.0.0.1', port: await lookupProxy(), username: 'kim', password: 'pw-secret' }
    expect(await requests.agent_browser_proxy_test!({ agentId: 'a1', proxy }, LOCAL)).toEqual({ ok: true, address: '203.0.113.7', timeZone: 'Europe/Paris' })
    for (const type of ['agent_browser_settings', 'agent_browser_settings_save', 'agent_browser_proxy_test']) {
      expect(await requests[type]!({ agentId: 'nobody', settings, proxy }, LOCAL), type).toEqual({ error: 'NO_BROWSER' })
    }
    // Retry has no browser to try again.
    expect(await requests.agent_browser_retry!({ agentId: 'a1' }, LOCAL)).toEqual({ error: 'NO_BROWSER' })
    // A core that cannot say which agents are here has not proved absence.
    everyAgent.mockRejectedValueOnce(new Error('no core'))
    expect(await requests.agent_browser_settings!({ agentId: 'a1' }, LOCAL)).toEqual({ error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser', retryable: true })
    expect(asked().filter(call => call.startsWith('create ') || call.startsWith('network create'))).toEqual([])
  })

  it('a settings entry made while off goes with its agent', async () => {
    const { port, requests } = start(fakeCore({ dataDir }), { everyAgent: async () => [session('a1')] })
    await requests.agent_browser_settings_save!({ agentId: 'a1', settings: defaultSettings(HOST) }, LOCAL)
    expect(Object.keys(savedState().browsers)).toEqual(['a1'])
    port.purged('a1')
    await eventually(() => expect(savedState().browsers).toEqual({}))
    expect(asked()).toContain('volume rm harness-browser-a1')
  })

  it.each(['unknown', 'rejected'] as const)('%s presence leaves all settings requests unavailable without changing saved data', async failure => {
    saveState({ a1: defaultSettings(HOST) })
    const hasAgent = async () => { if (failure === 'rejected') throw new Error('lost'); return null }
    const { requests } = start(undefined, { hasAgent })
    const before = readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')
    for (const type of ['agent_browser_settings', 'agent_browser_settings_save', 'agent_browser_proxy_test']) {
      expect(await requests[type]!({ agentId: 'a1', settings: { ...defaultSettings(HOST), languages: 'vi-VN' }, proxy: null }, LOCAL), type)
        .toEqual({ error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser', retryable: true })
    }
    expect(readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')).toBe(before)
  })

  it('an older core keeps settings and proxy tests available for off and stopped agents', async () => {
    vi.useFakeTimers()
    let processOptions!: ServiceProcessOptions
    let requests!: ServiceRequests
    const service = runAgentBrowserService({
      dataDir, socketPath: '/unused', machineId: 'test', token: 'test',
      run: options => { processOptions = options; return { stop: () => {} } },
      start: (core, ports, options) => {
        const started = start(core, options)
        ports.agentBrowser = started.port
        return requests = started.requests
      },
    })
    const query = vi.fn(async (name: string) => name === 'agent_ids'
      ? { live: ['off'], stopped: ['stopped'] }
      : { error: 'UNKNOWN_QUERY' })
    processOptions.onConnected!({ query })
    const read = requests.agent_browser_settings!({ agentId: 'off' }, LOCAL)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await read).toEqual(defaultSettings(HOST))
    // Membership does not supply the lifecycle catch-up required by a new Start.
    const unavailableStart = requests.agent_browser_start!({ agentId: 'off' }, LOCAL)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await unavailableStart).toEqual({ error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser', retryable: true })
    vi.useRealTimers()
    const proxy = { scheme: 'http', host: '127.0.0.1', port: await lookupProxy(), username: 'kim', password: 'fixture' }
    for (const agentId of ['off', 'stopped']) {
      const settings = { ...defaultSettings(HOST), languages: 'vi-VN, en-US' }
      expect(await requests.agent_browser_settings_save!({ agentId, settings }, LOCAL)).toMatchObject({ languages: settings.languages })
      expect(await requests.agent_browser_settings!({ agentId }, LOCAL)).toMatchObject({ languages: settings.languages })
      expect(await requests.agent_browser_proxy_test!({ agentId, proxy }, LOCAL)).toMatchObject({ ok: true })
    }
    expect(await requests.agent_browser_settings!({ agentId: 'absent' }, LOCAL)).toEqual({ error: 'NO_BROWSER' })
    expect(query).toHaveBeenCalledWith('agent_ids', {})
    expect(asked().filter(call => call.startsWith('create ') || call.startsWith('network create'))).toEqual([])
    expect(turnedOn()).toEqual({})
    service.stop()
  })
})

/** One line the service wrote to a tool server. */
type ToolLine = { jsonrpc: string; id: number; method: string; params: Record<string, unknown> }

/** A tool server (`podman exec -i … browser-tools.mjs`) the spec drives: it hears each line the service writes, and
 *  answers when the spec says. */
function toolServer(args: string[]) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const heard: ToolLine[] = []
  // A viewer's screen pipe is handed back as one of these too: its RFB bytes are no line it hears.
  createInterface({ input: stdin }).on('line', (line) => { try { heard.push(JSON.parse(line) as ToolLine) } catch { /* RFB */ } })
  return Object.assign(new EventEmitter(), {
    args, stdin, stdout, stderr: null, heard,
    kill: vi.fn(() => true),
    /** Answers the line it heard last, or the line [id]. */
    answer(result: unknown, id = heard.at(-1)!.id) { stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`) },
  })
}
type ToolServer = ReturnType<typeof toolServer>

/** The fake podman, whose tool servers the spec drives; its event stream is the fake's own. */
function podmanWithTools() {
  const podman = createPodman({ resolve: async () => fake.path, platform: 'linux' })
  const real = podman.spawn
  const tools: ToolServer[] = []
  const spawn = vi.spyOn(podman, 'spawn').mockImplementation((args) => {
    if (args[0] !== 'exec') return real(args)
    const tool = toolServer(args)
    tools.push(tool)
    return tool as unknown as ChildProcess
  })
  return { podman, spawn, tools }
}

const TOOL_SERVER_ARGS = (agentId: string) => ['exec', '-i', `harness-browser-${agentId}`, 'node', '/opt/harness-browser/browser-tools.mjs']
/** The command's parents, as `harness browser` sends them (lib/callerPane.ts `runningPane`). */
const ANCESTORS = [9001, 4242, 1]
/** Which pane is whose, as the core proves a pane (core/api.ts `ofPane`, held to the parents it is given). */
const PANES: Record<string, { agentId: string; guest: boolean }> = {
  '%7': { agentId: 'a1', guest: false }, '%8': { agentId: 'a2', guest: false }, '%9': { agentId: 'kim', guest: true },
}
const page = (text: string) => ({ content: [{ type: 'text', text }] })

/** Resolves once [check] holds, looked at on each turn of the event loop. Not vi.waitFor: under fake timers that moves
 *  the clock on each look, and a limit the spec counts to would pass early. */
async function until(check: () => boolean) {
  for (let turns = 0; !check(); turns++) {
    if (turns > 100_000) throw new Error('what the spec waits for never happened')
    await new Promise(done => setImmediate(done))
  }
}

/**
 * The person's agent a1 in pane %7, whose browser its person started and is ready; a2 in %8, whose browser is off; and
 * a guest's agent, kim, in %9. `run` is `harness browser <command>` from a pane.
 */
async function commands(over: { count?: (name: string) => void; core?: Parameters<typeof fakeCore>[0]; options?: AgentBrowserOptions } = {}) {
  const tools = podmanWithTools()
  const ofPane = vi.fn(async (pane: string, _ancestors?: number[]) => PANES[pane] ?? null)
  const sw = startSwitching([session('a1', { browser: undefined }), session('a2', { browser: undefined }), session('kim', { browser: undefined, guest: 'kim@acme.io' })],
    { ...over, agents: { ofPane }, options: { ...over.options, podman: tools.podman } })
  await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
  await ready(sw.port, 'a1')
  const run = (command: string, args: Record<string, unknown> = {}, more: { pane?: string; asker?: Asker; closed?: AbortSignal } = {}) =>
    sw.requests.agent_browser_run!({ pane: more.pane ?? '%7', ancestors: ANCESTORS, command, args }, more.asker ?? LOCAL, more.closed)
  /** The [n]th line (from 1) the [tool]th tool server started heard, once it has. */
  const line = async (n: number, tool = 0) => {
    await until(() => (tools.tools[tool]?.heard.length ?? 0) >= n)
    return tools.tools[tool]!.heard[n - 1]!
  }
  return { ...sw, ...tools, ofPane, run, line }
}

describe('the agent\'s commands', () => {
  it('run is refused to a remote asker', async () => {
    const c = await commands()
    for (const asker of [OTHER_DESKTOP, PLAIN_OWNER, SHARE_GUEST]) expect(await c.run('snapshot', {}, { asker })).toEqual({ error: 'LOCAL_ONLY' })
    expect(c.ofPane).not.toHaveBeenCalled()
    expect(c.tools).toEqual([])
  })

  it('the pane gives the agent: held to the command\'s parents, and NO_AGENT for a pane the core does not prove', async () => {
    const c = await commands()
    const answer = c.run('snapshot')
    const heard = await c.line(1)
    expect(c.ofPane).toHaveBeenCalledWith('%7', ANCESTORS)
    expect(c.tools[0]!.args).toEqual(TOOL_SERVER_ARGS('a1'))
    expect(heard).toEqual({ jsonrpc: '2.0', id: heard.id, method: 'tools/call', params: { name: 'browser_snapshot', arguments: {}, _harness: { human: 'normal' } } })
    c.tools[0]!.answer(page('https://example.com · Example Domain'))
    expect(await answer).toEqual({ ok: true, text: 'https://example.com · Example Domain' })
    // Another pane is another agent: a2's command starts a2's own browser.
    expect(await c.run('snapshot', {}, { pane: '%8' })).toEqual({ error: 'NOT_READY', state: 'starting' })
    // A pane of no agent, no pane, no parents, and a core that cannot say.
    expect(await c.run('snapshot', {}, { pane: '%5' })).toEqual({ error: 'NO_AGENT' })
    for (const payload of [{ ancestors: ANCESTORS }, { pane: '%7' }, { pane: '%7', ancestors: '4242' }]) {
      expect(await c.requests.agent_browser_run!({ ...payload, command: 'snapshot', args: {} }, LOCAL), JSON.stringify(payload)).toEqual({ error: 'NO_AGENT' })
    }
    c.ofPane.mockRejectedValueOnce(new Error('no core'))
    expect(await c.run('snapshot')).toEqual({ error: 'NO_AGENT' })
    const bare = start(fakeCore({ dataDir: mkdtempSync(join(dataDir, 'bare-')) }))
    expect(await bare.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'snapshot', args: {} }, LOCAL)).toEqual({ error: 'NO_AGENT' })
    // Parents that are not pids are not held up as any.
    await c.requests.agent_browser_run!({ pane: '%5', ancestors: [4242, 'x', null], command: 'snapshot', args: {} }, LOCAL)
    expect(c.ofPane).toHaveBeenLastCalledWith('%5', [4242])
    expect(c.tools).toHaveLength(1)
  })

  it('a guest\'s agent is refused before anything starts', async () => {
    const c = await commands()
    const before = asked().length
    for (const [command, args] of [['navigate', { url: 'https://example.com' }], ['snapshot', {}], ['stop', {}]] as const) {
      expect(await c.run(command, args, { pane: '%9' }), command).toEqual({ error: 'NOT_ALLOWED' })
    }
    expect(turnedOn()).toEqual({ a1: true })
    expect(c.port.published('kim')).toBeUndefined()
    expect(asked()).toHaveLength(before)
    expect(c.tools).toEqual([])
  })

  it('answers with the backend unreachable', async () => {
    const unreachable = () => { throw new Error('unreachable') }
    const c = await commands({ core: { account: { backend: unreachable, machines: unreachable } } })
    const answer = c.run('snapshot')
    await c.line(1)
    c.tools[0]!.answer(page('Example Domain'))
    expect(await answer).toEqual({ ok: true, text: 'Example Domain' })
  })

  it('an unknown command, or arguments that are no object, are INVALID_REQUEST', async () => {
    const c = await commands()
    for (const [command, args] of [['start', {}], ['stop', null], ['', {}], ['toString', {}], ['snapshot', null], ['snapshot', ['e1']], ['snapshot', 'e1']] as const) {
      expect(await c.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command, args }, LOCAL), `${command} ${JSON.stringify(args)}`).toEqual({ error: 'INVALID_REQUEST' })
    }
    expect(await c.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, args: {} }, LOCAL)).toEqual({ error: 'INVALID_REQUEST' })
    expect(c.tools).toEqual([])
  })

  it('starting, setting up and each failed state answer by name, with the step or what the fix needs, and run no tool', async () => {
    const c = await commands()
    await c.requests.agent_browser_start!({ agentId: 'a2' }, LOCAL)
    await eventually(() => expect(c.port.published('a2')).toEqual({ state: 'starting', screen: PORTRAIT }))
    expect(await c.run('snapshot', {}, { pane: '%8' })).toEqual({ error: 'NOT_READY', state: 'starting' })
    expect(c.tools).toEqual([])

    // No Podman here: the browser waits for setup, then shows its step while setup runs.
    const missing = createPodman({ resolve: async () => null, exists: () => false, platform: 'linux' })
    const spawn = vi.spyOn(missing, 'spawn')
    const which = async (cmd: string) => (cmd === 'pkexec' || cmd === 'apt-get' ? `/usr/bin/${cmd}` : null)
    const ofPane = async () => ({ agentId: 'a1', guest: false })
    const unset = start(fakeCore({ dataDir: mkdtempSync(join(dataDir, 'setup-')), agents: { ofPane } }), {
      podman: missing, setup: { which, run: () => new Promise(() => {}), interactive: () => true },
    })
    const runThere = (requests: ServiceRequests) => requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'snapshot', args: {} }, LOCAL)
    unset.port.running(session('a1'))
    await eventually(() => expect(unset.port.published('a1')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'no_podman', platform: 'linux', screen: PORTRAIT }))
    expect(await runThere(unset.requests)).toEqual({ error: 'NOT_READY', state: 'needs_setup', cause: 'no_podman' })
    await unset.requests.agent_browser_setup!({}, LOCAL)
    await eventually(() => expect(unset.port.published('a1')).toEqual({ state: 'setup', step: 'installing', screen: PORTRAIT }))
    expect(await runThere(unset.requests)).toEqual({ error: 'NOT_READY', state: 'setup', step: 'installing' })
    expect(spawn.mock.calls.filter(([args]) => args[0] === 'exec')).toEqual([])

    // A Podman too old.
    fake.reply('info --format json', { stdout: JSON.stringify({ version: { Version: '4.3.0' }, host: { memTotal: 8 * GiB } }) })
    const old = podmanWithTools()
    const failed = start(fakeCore({ dataDir: mkdtempSync(join(dataDir, 'old-')), agents: { ofPane } }), { podman: old.podman })
    failed.port.running(session('a1'))
    await eventually(() => expect(failed.port.published('a1')).toEqual({ state: 'failed', error: 'podman_old', platform: 'linux', screen: PORTRAIT }))
    expect(await runThere(failed.requests)).toEqual({ error: 'NOT_READY', state: 'podman_old' })
    expect(old.tools).toEqual([])
    expect(asked().filter(call => call.includes('browser-tools.mjs'))).toEqual([])
  })

  it('the first command starts the tool server once; it starts again after it exits; a state that leaves ready ends it', async () => {
    const c = await commands()
    const first = c.run('snapshot')
    await c.line(1)
    c.tools[0]!.answer(page('one'))
    expect(await first).toMatchObject({ ok: true, text: 'one' })
    const second = c.run('click', { ref: 'e3' })
    expect((await c.line(2)).params).toMatchObject({ name: 'browser_click', arguments: { ref: 'e3' } })
    c.tools[0]!.answer(page('Clicked'))
    expect(await second).toMatchObject({ ok: true, text: 'Clicked' })
    expect(c.tools).toHaveLength(1)
    // It dies with its container while a command runs, before Podman's event says so: the browser is starting.
    const third = c.run('snapshot')
    await c.line(3)
    c.tools[0]!.emit('exit')
    expect(await third).toEqual({ error: 'NOT_READY', state: 'starting' })
    const fourth = c.run('snapshot')
    await c.line(1, 1)
    expect(c.tools.map(tool => tool.args)).toEqual([TOOL_SERVER_ARGS('a1'), TOOL_SERVER_ARGS('a1')])
    c.tools[1]!.answer(page('four'))
    expect(await fourth).toMatchObject({ ok: true, text: 'four' })
    // A change that starts the browser again takes its tool server with it.
    expect(c.tools[1]!.stdin.writableEnded).toBe(false)
    await c.requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), screen: '1366x768' } }, LOCAL)
    await eventually(() => expect(c.tools[1]!.stdin.writableEnded).toBe(true))
    await ready(c.port, 'a1', { width: 1366, height: 768 })
    const fifth = c.run('snapshot')
    await c.line(1, 2)
    c.tools[2]!.answer(page('five'))
    expect(await fifth).toMatchObject({ ok: true, text: 'five' })
  })

  it('a screenshot comes back as its image, and a tool\'s own failure is failed with its words', async () => {
    const c = await commands()
    const shot = c.run('screenshot')
    await c.line(1)
    c.tools[0]!.answer({ content: [{ type: 'image', data: 'AAEC', mimeType: 'image/jpeg' }] })
    expect(await shot).toEqual({ ok: true, text: '', image: 'AAEC' })
    const click = c.run('click', { ref: 'e99' })
    await c.line(2)
    c.tools[0]!.answer({ content: [{ type: 'text', text: 'Element not found;' }, { type: 'text', text: 'take a new snapshot' }], isError: true })
    expect(await click).toEqual({ ok: true, text: 'Element not found;\ntake a new snapshot', failed: true })
  })

  it('the person\'s Stop answers the running command and every waiting one STOPPED, and then types no stop line', async () => {
    const c = await commands()
    c.hear(c.typed[0]!.deliveryId, 'delivered')
    const running = c.run('wait', { text: 'Inbox' })
    await c.line(1)
    const waiting = [c.run('snapshot'), c.run('click', { ref: 'e1' })]
    // Both are past their pane's proof and wait for the tool server.
    for (let turn = 0; turn < 5; turn++) await new Promise(done => setImmediate(done))
    const stopping = c.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    expect(await running).toEqual({ error: 'STOPPED' })
    expect(await Promise.all(waiting)).toEqual([{ error: 'STOPPED' }, { error: 'STOPPED' }])
    expect(await stopping).toEqual({ ok: true })
    expect(c.tools[0]!.stdin.writableEnded).toBe(true)
    expect(c.typed).toEqual([lineTo('a1', READY_LINE, 'ready')])
    // Held now: the next command asks for its person.
    expect(await c.run('snapshot')).toEqual({ error: 'HELD' })
  })

  it('a Stop with no command running types the stop line', async () => {
    const c = await commands()
    c.hear(c.typed[0]!.deliveryId, 'delivered')
    const done = c.run('snapshot')
    await c.line(1)
    c.tools[0]!.answer(page('Example Domain'))
    await done
    expect(await c.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(c.typed).toEqual([lineTo('a1', READY_LINE, 'ready'), lineTo('a1', STOPPED_LINE, 'stopped')])
  })

  it('a settings change while a command runs answers NOT_READY starting, and the next after ready works', async () => {
    const c = await commands()
    const running = c.run('navigate', { url: 'https://example.com' })
    await c.line(1)
    await c.requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), languages: 'vi-VN, en-US' } }, LOCAL)
    expect(await running).toEqual({ error: 'NOT_READY', state: 'starting' })
    await ready(c.port, 'a1')
    const next = c.run('snapshot')
    await c.line(1, 1)
    c.tools[1]!.answer(page('Example Domain'))
    expect(await next).toEqual({ ok: true, text: 'Example Domain' })
  })

  it('the agent\'s own end while a command runs answers it as a browser that starts again with it', async () => {
    const c = await commands()
    const running = c.run('snapshot')
    await c.line(1)
    c.end('a1')
    expect(await running).toEqual({ error: 'NOT_READY', state: 'starting' })
  })

  it('a call past its limit is TOOL_TIMEOUT, and the next starts another tool server', async () => {
    const c = await commands()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const navigate = c.run('navigate', { url: 'https://example.com' })
    await c.line(1)
    await vi.advanceTimersByTimeAsync(69_999)
    expect(c.tools[0]!.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await navigate).toEqual({ error: 'TOOL_TIMEOUT' })
    expect(c.tools[0]!.kill).toHaveBeenCalled()
    const snapshot = c.run('snapshot')
    await c.line(1, 1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await snapshot).toEqual({ error: 'TOOL_TIMEOUT' })
    expect(c.tools).toHaveLength(2)
  })

  it('the ninth waiting is BUSY, and a command whose asker went never runs', async () => {
    const c = await commands()
    const running = c.run('wait', { text: 'Inbox' })
    await c.line(1)
    const gone = new AbortController()
    const left = c.run('snapshot', {}, { closed: gone.signal })
    const waiting = Array.from({ length: 7 }, () => c.run('snapshot'))
    expect(await c.run('snapshot')).toEqual({ error: 'BUSY' })
    gone.abort()
    await left
    c.tools[0]!.answer(page('Done'))
    expect(await running).toEqual({ ok: true, text: 'Done' })
    for (let n = 2; n <= 8; n++) {
      await c.line(n)
      c.tools[0]!.answer(page(`page ${n}`))
    }
    expect(await Promise.all(waiting)).toEqual(Array.from({ length: 7 }, (_, i) => ({ ok: true, text: `page ${i + 2}` })))
    expect(c.tools[0]!.heard).toHaveLength(8)
  })

  it('each call carries the human mode of the settings now', async () => {
    const c = await commands()
    const human = async () => {
      const answer = c.run('snapshot')
      const heard = await c.line(c.tools[0] ? c.tools[0].heard.length + 1 : 1)
      c.tools[0]!.answer(page('Example Domain'))
      await answer
      return (heard.params._harness as { human: string }).human
    }
    expect(await human()).toBe('normal')
    // Human input applies to the next call: the browser is not started again.
    await c.requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), humanSpeed: 'fast' } }, LOCAL)
    expect(await human()).toBe('fast')
    await c.requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), humanInput: false } }, LOCAL)
    expect(await human()).toBe('off')
    expect(c.tools).toHaveLength(1)
  })

  it('a command counts ok or failed, and its log line holds its name and outcome and none of its arguments or the page\'s text', async () => {
    const count = vi.fn()
    const c = await commands({ count })
    const log = vi.spyOn(console, 'log')
    const navigate = c.run('navigate', { url: 'https://secret.example/inbox?token=hunter2' })
    await c.line(1)
    c.tools[0]!.answer(page('https://secret.example/inbox · Private inbox of Kim'))
    await navigate
    const typing = c.run('type', { ref: 'e7', text: 'my secret words' })
    await c.line(2)
    c.tools[0]!.answer({ ...page('Element e7 is gone: secret.example'), isError: true })
    await typing
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const hung = c.run('snapshot')
    await c.line(3)
    await vi.advanceTimersByTimeAsync(30_000)
    await hung
    const counted = count.mock.calls.map(([name]) => name as string).filter(name => name.startsWith('agent_browser_command'))
    expect(counted).toEqual(['agent_browser_command_ok', 'agent_browser_command_failed', 'agent_browser_command_failed'])
    const lines = log.mock.calls.map(([line]) => String(line)).filter(line => line.startsWith('agent browser a1: ') && !line.includes('tool server'))
    expect(lines).toEqual(['agent browser a1: navigate ok', 'agent browser a1: type failed', 'agent browser a1: snapshot tool_timeout'])
    expect(log.mock.calls.flat().join('\n')).not.toMatch(/secret|hunter2|Kim/)
  })

  it('a command\'s failure in words of its own is logged by their length, never the words', async () => {
    const c = await commands()
    const log = vi.spyOn(console, 'log')
    vi.spyOn(ToolServers.prototype, 'call').mockResolvedValueOnce({ error: 'tool said /Users/sentinel/x' } as never)
    expect(await c.run('snapshot')).toEqual({ error: 'tool said /Users/sentinel/x' })
    const lines = log.mock.calls.map((call) => call.map(String).join(' ')).join('\n')
    expect(lines).not.toContain('sentinel')
    expect(lines).toContain('agent browser a1: snapshot text(27)')
  })
})

/** The agent starts and stops its own browser (#5080): "The agent does it all, with no switch to turn on first: it may
 *  start and stop **its own** browser." (Ken.) Its person's Stop holds it until their Start. */
describe('the agent\'s own start and stop', () => {
  const counted = (count: ReturnType<typeof vi.fn>, name: string) => count.mock.calls.filter(([metric]) => metric === name).length

  it('a command on an off browser starts the agent\'s own, counts it once, and answers starting', async () => {
    const count = vi.fn()
    const c = await commands({ count })
    const [x, y] = await Promise.all([c.run('snapshot', {}, { pane: '%8' }), c.run('snapshot', {}, { pane: '%8' })])
    expect(x).toEqual({ error: 'NOT_READY', state: 'starting' })
    expect(y).toEqual(x)
    expect(turnedOn()).toEqual({ a1: true, a2: true })
    await ready(c.port, 'a2')
    expect(asked().filter(call => call.startsWith('create ') && call.includes('--name harness-browser-a2 '))).toHaveLength(1)
    expect(counted(count, 'agent_browser_agent_started')).toBe(1)
    // The person's Start of a1 only.
    expect(counted(count, 'agent_browser_started')).toBe(1)
    expect(c.tools).toEqual([])
  })

  it('stop turns off the agent\'s own browser only, keeps its profile and holds nothing', async () => {
    const count = vi.fn()
    const c = await commands({ count })
    await c.run('snapshot', {}, { pane: '%8' })
    await ready(c.port, 'a2')
    expect(await c.run('stop', {}, { pane: '%8' })).toEqual({ ok: true })
    expect(c.port.published('a2')).toBeUndefined()
    expect(turnedOn()).toEqual({ a1: true })
    expect(savedState().held).toBeUndefined()
    await eventually(() => expect(secretsRemoved('a2')).toBe(2))
    expect(asked()).toContain('rm --force --time 10 harness-browser-a2')
    expect(asked()).not.toContain('rm --force --time 10 harness-browser-a1')
    expect(asked().filter(call => call.startsWith('volume rm'))).toEqual([])
    expect(Object.keys(savedState().browsers).sort()).toEqual(['a1', 'a2'])
    expect(c.port.published('a1')).toEqual({ state: 'ready', screen: PORTRAIT })
    // Off already: done, and nothing more is asked or counted.
    const before = asked().length
    expect(await c.run('stop', {}, { pane: '%8' })).toEqual({ ok: true })
    expect(asked()).toHaveLength(before)
    expect(counted(count, 'agent_browser_agent_stopped')).toBe(1)
    expect(counted(count, 'agent_browser_stopped')).toBe(0)
  })

  // While the first stop's removal was queued, each further stop queued another and said another stop: a loop of
  // `harness browser stop` queued Podman work without bound (review, #5080).
  it('a loop of the agent\'s stops queues one removal, and says one stop', async () => {
    const c = await commands()
    let release!: () => void
    const released = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(Containers.prototype, 'stop').mockImplementationOnce(() => released)
    const stops = vi.spyOn(Browsers.prototype, 'stop')
    const log = vi.spyOn(console, 'log')
    for (let n = 0; n < 25; n++) expect(await c.run('stop')).toEqual({ ok: true })
    release()
    expect(stops).toHaveBeenCalledTimes(1)
    expect(log.mock.calls.filter(([line]) => line === 'agent browser a1: stop by agent')).toHaveLength(1)
    expect(turnedOn()).toEqual({})
  })

  it('a command while the agent\'s start is still queued answers starting and starts nothing more', async () => {
    const count = vi.fn()
    const c = await commands({ count })
    // The stop's removal holds the agent's queue: the start the next command makes waits behind it.
    let release!: () => void
    const released = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(Containers.prototype, 'stop').mockImplementationOnce(() => released)
    expect(await c.run('stop')).toEqual({ ok: true })
    const log = vi.spyOn(console, 'log')
    const startedBy = () => log.mock.calls.filter(([line]) => line === 'agent browser a1: start by agent')
    // The command that starts it waits for its measure, which waits behind the stop; the others answer at once.
    const first = c.run('snapshot')
    await until(() => startedBy().length === 1)
    for (let n = 0; n < 2; n++) expect(await c.run('snapshot')).toEqual({ error: 'NOT_READY', state: 'starting' })
    expect(startedBy()).toHaveLength(1)
    release()
    expect(await first).toEqual({ error: 'NOT_READY', state: 'starting' })
    await ready(c.port, 'a1')
    expect(counted(count, 'agent_browser_agent_started')).toBe(1)
    expect(asked().filter(call => call.startsWith('create '))).toHaveLength(2)
  })

  // An agent's stop must not make the state file: it would start this service's process, and Podman, at every start of
  // the core on a computer whose browser never ran (core/agentBrowserLink.ts `wakeAgentBrowser`).
  it('a stop on a computer whose browser never started writes nothing and asks Podman nothing', async () => {
    const sw = startSwitching(undefined, { agents: { ofPane: async () => ({ agentId: 'a1', guest: false }) } })
    expect(await sw.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'stop', args: {} }, LOCAL)).toEqual({ ok: true })
    expect(existsSync(join(dataDir, 'agent-browser.json'))).toBe(false)
    expect(fake.calls()).toEqual([])
  })

  it('an agentId in the payload is ignored: an agent cannot start or stop another agent\'s browser', async () => {
    const c = await commands()
    const fromA2 = (command: string) => c.requests.agent_browser_run!({ pane: '%8', ancestors: ANCESTORS, command, args: { agentId: 'a1' }, agentId: 'a1' }, LOCAL)
    expect(await fromA2('stop')).toEqual({ ok: true })
    expect(c.port.published('a1')).toEqual({ state: 'ready', screen: PORTRAIT })
    expect(turnedOn()).toEqual({ a1: true })
    expect(await fromA2('snapshot')).toEqual({ error: 'NOT_READY', state: 'starting' })
    expect(turnedOn()).toEqual({ a1: true, a2: true })
    await ready(c.port, 'a2')
    expect(asked()).not.toContain('rm --force --time 10 harness-browser-a1')
    expect(c.port.published('a1')).toEqual({ state: 'ready', screen: PORTRAIT })
    expect(c.tools).toEqual([])
  })

  it('after the person\'s Stop the agent\'s commands answer HELD until the person\'s Start', async () => {
    const c = await commands()
    await c.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    expect(await c.run('snapshot')).toEqual({ error: 'HELD' })
    // The agent's own stop leaves its person's hold as it is.
    expect(await c.run('stop')).toEqual({ ok: true })
    expect(savedState().held).toEqual({ a1: true })
    expect(await c.run('snapshot')).toEqual({ error: 'HELD' })
    expect(turnedOn()).toEqual({})
    expect(asked().filter(call => call.startsWith('create '))).toHaveLength(1)
    await c.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(c.port, 'a1')
    const answer = c.run('snapshot')
    await c.line(1)
    c.tools[0]!.answer(page('Example Domain'))
    expect(await answer).toEqual({ ok: true, text: 'Example Domain' })
  })

  it('the agent\'s own stop types no stop line, and its next start types the ready line again', async () => {
    const c = await commands()
    c.hear(c.typed[0]!.deliveryId, 'delivered')
    expect(savedState().told).toEqual({ a1: true })
    expect(await c.run('stop')).toEqual({ ok: true })
    expect(savedState().told).toEqual({})
    expect(c.typed).toEqual([lineTo('a1', READY_LINE, 'ready')])
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    expect(await c.run('snapshot')).toEqual({ error: 'NOT_READY', state: 'starting' })
    await ready(c.port, 'a1')
    expect(c.typed).toEqual([lineTo('a1', READY_LINE, 'ready'), lineTo('a1', READY_LINE, 'ready')])
  })

  it('the agent\'s own stop answers its other running and waiting commands STOPPED_BY_AGENT', async () => {
    const c = await commands()
    c.hear(c.typed[0]!.deliveryId, 'delivered')
    const running = c.run('wait', { text: 'Inbox' })
    await c.line(1)
    const waiting = c.run('snapshot')
    // It is past its pane's proof and waits for the tool server.
    for (let turn = 0; turn < 5; turn++) await new Promise(done => setImmediate(done))
    expect(await c.run('stop')).toEqual({ ok: true })
    expect(await running).toEqual({ error: 'STOPPED_BY_AGENT' })
    expect(await waiting).toEqual({ error: 'STOPPED_BY_AGENT' })
    expect(c.tools[0]!.stdin.writableEnded).toBe(true)
    expect(c.typed).toEqual([lineTo('a1', READY_LINE, 'ready')])
  })

  it('the person\'s Stop during the agent\'s catch-up wins', async () => {
    let caughtUp: ((ready: boolean) => void) | undefined
    const followed = vi.fn(async () => true)
    const count = vi.fn()
    const c = await commands({ count, options: { followed } })
    followed.mockImplementationOnce(() => new Promise(resolve => { caughtUp = resolve }))
    const answer = c.run('snapshot', {}, { pane: '%8' })
    await until(() => caughtUp !== undefined)
    expect(await c.requests.agent_browser_stop!({ agentId: 'a2' }, LOCAL)).toEqual({ ok: true })
    caughtUp!(true)
    expect(await answer).toEqual({ error: 'HELD' })
    expect(turnedOn()).toEqual({ a1: true })
    expect(savedState().held).toEqual({ a2: true })
    expect(counted(count, 'agent_browser_agent_started')).toBe(0)
    expect(c.port.published('a2')).toBeUndefined()
  })

  // Decision 15: its other commands are told it stopped it, the one whose start waits for catch-up too. Told "Browser
  // didn't answer. Try again.", the agent started again the browser it had just stopped (review, #5080).
  it('the agent\'s own stop during its start\'s catch-up leaves it off, and answers the start STOPPED_BY_AGENT', async () => {
    let caughtUp: ((ready: boolean) => void) | undefined
    const followed = vi.fn(async () => true)
    const count = vi.fn()
    const c = await commands({ count, options: { followed } })
    followed.mockImplementationOnce(() => new Promise(resolve => { caughtUp = resolve }))
    const answer = c.run('snapshot', {}, { pane: '%8' })
    await until(() => caughtUp !== undefined)
    expect(await c.run('stop', {}, { pane: '%8' })).toEqual({ ok: true })
    caughtUp!(true)
    expect(await answer).toEqual({ error: 'STOPPED_BY_AGENT' })
    expect(turnedOn()).toEqual({ a1: true })
    expect(counted(count, 'agent_browser_agent_started')).toBe(0)
    expect(c.port.published('a2')).toBeUndefined()
  })

  // As the person's Start: the service's own failure, which counts against it. Its stop still stops the browser.
  it('the agent\'s start and stop whose state file cannot be written fail: the start starts nothing, the stop still stops', async () => {
    const c = await commands()
    disk.refuse = 'EACCES'
    await expect(c.run('snapshot', {}, { pane: '%8' })).rejects.toThrow('EACCES')
    expect(c.port.published('a2')).toBeUndefined()
    await expect(c.run('stop')).rejects.toThrow('EACCES')
    expect(c.port.published('a1')).toBeUndefined()
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    expect(asked().filter(call => call.startsWith('create '))).toHaveLength(1)
  })

  it('the agent\'s start and stop on a state file that cannot be read answer its name, and start nothing', async () => {
    writeFileSync(join(dataDir, 'agent-browser.json'), '{ not json')
    const sw = startSwitching(undefined, { agents: { ofPane: async () => ({ agentId: 'a1', guest: false }) } })
    const run = (command: string) => sw.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command, args: {} }, LOCAL)
    expect(await run('snapshot')).toEqual({ error: 'STATE_UNREADABLE' })
    expect(sw.port.published('a1')).toBeUndefined()
    expect(await run('stop')).toEqual({ error: 'STATE_UNREADABLE' })
    expect(asked().filter(call => call.startsWith('create '))).toEqual([])
  })

  it('the agent\'s start and stop are logged by kind', async () => {
    const c = await commands()
    const log = vi.spyOn(console, 'log')
    await c.run('snapshot', {}, { pane: '%8' })
    await c.run('stop', {}, { pane: '%8' })
    await c.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    await c.run('snapshot')
    const lines = log.mock.calls.map(([line]) => String(line)).filter(line => /^agent browser \S+: (start by \w+|stop by \w+|held)$/.test(line))
    expect(lines).toEqual([
      'agent browser a2: start by agent',
      'agent browser a2: stop by agent',
      'agent browser a1: stop by person',
      'agent browser a1: held',
    ])
  })
})

/**
 * The agent's command waits for what Podman's measure finds, never for the machine's start, the image or the container,
 * and a failure the agent can fix from its reply is tried again with Podman measured anew (#5080, decisions 6 and 10).
 * The reply carries what the fix needs: the setup's cause and the machine, never the platform.
 */
describe('the agent\'s command and Podman\'s measure', () => {
  const info = (over: { version?: string; memTotal?: number } = {}) =>
    ({ stdout: JSON.stringify({ version: { Version: over.version ?? '5.8.1' }, host: { memTotal: over.memTotal ?? 8 * GiB } }) })
  /** `podman info` with nothing answering: on macOS the machines are listed next. */
  const NO_INFO = { code: 125, stderr: 'Error: unable to connect to Podman socket' }
  const machines = (listing: Array<Record<string, unknown>>) => fake.reply('machine list --format json', { stdout: JSON.stringify(listing) })
  const DEFAULT_MACHINE = { Name: 'podman-machine-default', Default: true, Running: true }
  const CHECKING_PODMAN = { error: 'NOT_READY', state: 'starting', step: 'checking_podman' }
  const UNANSWERED = { error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser', retryable: true }
  /** Every chain of promises not waiting on a call has run: a failed start's queue has let go of it. */
  const settled = () => new Promise(done => setImmediate(done))

  /**
   * a1 alone in pane %7, its browser off, on a Mac's Podman unless [platform] says: its own command is its first start.
   * `where.found`: whether Podman is on this computer yet, never looked for in its real folders. Setup asks for the
   * password when `where.interactive`, and its installer never downloads.
   */
  function alone(over: { platform?: NodeJS.Platform; options?: AgentBrowserOptions } = {}) {
    const where = { found: true, interactive: false }
    const platform = over.platform ?? 'darwin'
    const podman = createPodman({ resolve: async () => (where.found ? fake.path : null), exists: () => false, platform })
    const download = vi.fn(async () => { throw new Error('offline') })
    const setup = { download, sha256: async () => '', run: async () => ({ code: 1, stdout: '', stderr: '' }), which: async () => null, interactive: () => where.interactive }
    const sw = startSwitching(undefined, { agents: { ofPane: async () => ({ agentId: 'a1', guest: false }) }, options: { podman, platform, setup, ...over.options } })
    const run = async (closed?: AbortSignal) => sw.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'snapshot', args: {} }, LOCAL, closed)
    return { ...sw, podman, where, download, run }
  }
  type Alone = ReturnType<typeof alone>

  /** Podman is not here: a1's command says so, and its person's Install fails with [state]. */
  async function setupFails(s: Alone, state: 'podman_manual' | 'podman_install_failed') {
    s.where.found = false
    s.where.interactive = state === 'podman_install_failed'
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'needs_setup', cause: 'no_podman' })
    expect(await s.requests.agent_browser_setup!({}, LOCAL)).toEqual({ ok: true })
    await eventually(() => expect(s.port.published('a1')).toEqual({ state: 'failed', error: state, platform: 'darwin', screen: PORTRAIT }))
  }

  /** Another browser of this daemon runs, on a machine with room for one. */
  function overLimit(): void {
    fake.reply('info --format json', info({ memTotal: 3 * GiB }))
    fake.reply('ps', { stdout: JSON.stringify([{ Names: ['harness-browser-other'], Labels: { 'harness.agent': 'other', 'harness.daemon': daemonIdOf(dataDir) }, State: 'running' }]) })
  }

  /** Podman's event stream, which the case writes: a1's container exited with [code]. */
  function exits(s: Alone): (code: number) => void {
    const stream = new PassThrough()
    vi.spyOn(s.podman, 'spawn').mockImplementation(() => Object.assign(new EventEmitter(), { stdout: stream, stderr: null, kill: vi.fn() }) as unknown as ChildProcess)
    return code => {
      const labels = { 'harness.agent': 'a1', 'harness.daemon': daemonIdOf(dataDir) }
      fake.reply('ps -a --filter label=harness.agent=a1', { stdout: JSON.stringify([{ Names: ['harness-browser-a1'], Image: 'x', State: 'exited', ExitCode: code, Labels: labels }]) })
      stream.write(`${JSON.stringify({ Status: 'died', Type: 'container', Attributes: labels })}\n`)
    }
  }

  it('a start answers the measure\'s failure with its cause and machine in one call', async () => {
    // Podman is installed, with no machine.
    fake.reply('info --format json', NO_INFO)
    machines([])
    const s = alone()
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'needs_setup', cause: 'no_machine' })
    // The agent made one, at Podman's default memory: the fix names it.
    fake.reply('info --format json', info({ memTotal: 2 * GiB }))
    machines([{ Name: 'other', Default: false, Running: false }, DEFAULT_MACHINE])
    await settled()
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'podman_memory', machine: 'podman-machine-default' })
  })

  // The machine's name is the person's own: their Desktops read it in the frame and their agent in its reply, never any
  // asker of whether Podman is here.
  it('available carries no machine and no platform', async () => {
    fake.reply('info --format json', info({ memTotal: 2 * GiB }))
    machines([DEFAULT_MACHINE])
    const s = alone()
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'podman_memory', machine: 'podman-machine-default' })
    expect(s.port.published('a1')).toEqual({ state: 'failed', error: 'podman_memory', machine: 'podman-machine-default', platform: 'darwin', screen: PORTRAIT })
    for (const asker of [LOCAL, SHARE_GUEST]) expect(await s.requests.agent_browser_available!({}, asker)).toEqual({ state: 'podman_memory' })
  })

  // As before #5080, and nothing more (plan Task 9): why Podman needs setup is the person's frame's and their agent's.
  it('available answers the state alone, with ownMachine where setup makes Harness\'s own machine', async () => {
    // A Mac whose Podman has no machine.
    fake.reply('info --format json', NO_INFO)
    machines([])
    const s = alone()
    for (const asker of [LOCAL, SHARE_GUEST]) expect(await s.requests.agent_browser_available!({}, asker)).toEqual({ state: 'needs_setup' })
    vi.spyOn(s.podman, 'available').mockResolvedValueOnce({ state: 'needs_setup', cause: 'wont_start', ownMachine: true })
    expect(await s.requests.agent_browser_available!({}, LOCAL)).toEqual({ state: 'needs_setup', ownMachine: true })
  })

  it('a measure past the wait answers checking_podman, and the next command reads its answer', async () => {
    // The service's own bound, on fake timers.
    const s = alone({ platform: 'linux', options: { measureWaitMs: undefined } })
    let measured!: (answer: Availability) => void
    const available = vi.spyOn(s.podman, 'available').mockImplementationOnce(() => new Promise(resolve => { measured = resolve }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let answered = false
    const answer = s.run().finally(() => { answered = true })
    await until(() => available.mock.calls.length === 1)
    await settled()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(answered).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await answer).toEqual(CHECKING_PODMAN)
    vi.useRealTimers()
    // The measure goes on, and finds the machine short of memory: the next command answers it.
    fake.reply('info --format json', info({ memTotal: 2 * GiB }))
    measured({ state: 'podman_memory' })
    await eventually(() => expect(s.port.published('a1')).toEqual({ state: 'failed', error: 'podman_memory', platform: 'linux', screen: PORTRAIT }))
    await settled()
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'podman_memory' })
  })

  it('a command never waits on the image build, and answers its step', async () => {
    fake.reply('images --format json --filter reference=localhost/harness-browser', { stdout: '[]' })
    const s = alone({ platform: 'linux' })
    // The image's first build takes minutes: held until the case ends.
    const run = s.podman.run
    let built: ((error: Error) => void) | undefined
    vi.spyOn(s.podman, 'run').mockImplementation((args, opts) => (args[0] === 'build' ? new Promise<never>((_, reject) => { built = reject }) : run(args, opts)))
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'starting' })
    await eventually(() => expect(s.port.published('a1')).toEqual({ state: 'setup', step: 'building', screen: PORTRAIT }))
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'setup', step: 'building' })
    built!(new Error('the case ended'))
    await eventually(() => expect(s.port.published('a1')).toMatchObject({ state: 'failed', error: 'image_failed' }))
  })

  // Each is reached as the agent meets it, then fixed in the fake as the agent's commands, or its person, would.
  const FIXABLE: Array<[state: string, reach: (s: Alone) => Promise<unknown>, fix: (s: Alone) => void]> = [
    ['needs_setup', s => { fake.reply('info --format json', NO_INFO); machines([]); return s.run() }, () => fake.reply('info --format json', info())],
    ['podman_manual', s => setupFails(s, 'podman_manual'), s => { s.where.found = true }],
    ['podman_install_failed', s => setupFails(s, 'podman_install_failed'), s => { s.where.found = true }],
    ['podman_old', s => { fake.reply('info --format json', info({ version: '4.3.0' })); return s.run() }, () => fake.reply('info --format json', info())],
    ['podman_memory', s => { fake.reply('info --format json', info({ memTotal: 2 * GiB })); return s.run() }, () => fake.reply('info --format json', info())],
    ['podman_down', s => { fake.reply('info --format json', NO_INFO); machines([DEFAULT_MACHINE]); return s.run() }, () => fake.reply('info --format json', info())],
    ['browser_limit', (s) => { overLimit(); return s.run() }, () => fake.reply('ps', { stdout: '[]' })],
  ]
  it.each(FIXABLE)('%s: the agent\'s next command tries again with Podman measured anew', async (state, reach, fix) => {
    const s = alone()
    await reach(s)
    await eventually(() => expect(s.port.published('a1')).toMatchObject({ state: 'failed', error: state }))
    await settled()
    fix(s)
    const available = vi.spyOn(s.podman, 'available')
    const log = vi.spyOn(console, 'log')
    const before = asked().length
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'starting' })
    expect(available).toHaveBeenCalledWith('always')
    expect(asked().slice(before)).toContain('info --format json')
    expect(log).toHaveBeenCalledWith(`agent browser a1: retry by agent (${state})`)
    await ready(s.port, 'a1')
  })

  // The limit was looked at after the command had its answer: it read `starting`, and each retry `starting` again, never
  // the fix (e2e, #5080).
  it('a start over the browser limit answers it in one call, and each retry while still over it answers it again', async () => {
    overLimit()
    const s = alone()
    const LIMIT = { error: 'NOT_READY', state: 'browser_limit' }
    expect(await s.run()).toEqual(LIMIT)
    const log = vi.spyOn(console, 'log')
    for (let n = 0; n < 2; n++) {
      await settled()
      expect(await s.run()).toEqual(LIMIT)
    }
    expect(log.mock.calls.filter(([line]) => line === 'agent browser a1: retry by agent (browser_limit)')).toHaveLength(2)
    // Its person stopped the other: the next command starts it.
    fake.reply('ps', { stdout: '[]' })
    await settled()
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'starting' })
    await ready(s.port, 'a1')
  })

  // The agent has no command for these: a retry would build the image, or start the browser, again and again.
  const OTHERS: Array<[state: string, reach: (s: Alone) => Promise<void>]> = [
    ['image_failed', async (s) => {
      fake.reply('images --format json --filter reference=localhost/harness-browser', { stdout: '[]' })
      fake.reply('build', { code: 1, stdout: 'E: Unable to locate package chromium' })
      await s.run()
    }],
    // The browser's entrypoint could not write its profile.
    ['profile_unwritable', async (s) => {
      const exit = exits(s)
      await s.run()
      await ready(s.port, 'a1')
      exit(3)
    }],
    // The browser exited, and its restart finds the state file broken.
    ['state_unreadable', async (s) => {
      const exit = exits(s)
      await s.run()
      await ready(s.port, 'a1')
      writeFileSync(join(dataDir, 'agent-browser.json'), '{ not json')
      exit(1)
    }],
  ]
  it.each(OTHERS)('%s: the agent\'s command answers it and asks Podman nothing: its person\'s Retry tries again', async (state, reach) => {
    const s = alone({ platform: 'linux' })
    await reach(s)
    await eventually(() => expect(s.port.published('a1')).toMatchObject({ state: 'failed', error: state }))
    await settled()
    const before = asked()
    const log = vi.spyOn(console, 'log')
    for (let n = 0; n < 2; n++) expect(await s.run()).toEqual({ error: 'NOT_READY', state })
    expect(asked()).toEqual(before)
    expect(log.mock.calls.flat().join('\n')).not.toContain('retry by agent')
  })

  // Decision 10: an image builds at most once per its person's Start or Retry. Stopped by the agent, the failure was off,
  // and its next command started the browser and built the image again, at each stop (review, #5080).
  it('the agent\'s stop of a failure it cannot fix keeps it: its next commands answer it and build nothing until its person\'s Start', async () => {
    fake.reply('images --format json --filter reference=localhost/harness-browser', { stdout: '[]' })
    fake.reply('build', { code: 1, stdout: 'E: Unable to locate package chromium' })
    const s = alone({ platform: 'linux' })
    const builds = () => asked().filter(call => call.startsWith('build ')).length
    const stop = () => s.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'stop', args: {} }, LOCAL)
    const FAILED = { error: 'NOT_READY', state: 'image_failed' }
    await s.run()
    await eventually(() => expect(s.port.published('a1')).toMatchObject({ state: 'failed', error: 'image_failed' }))
    await settled()
    for (let n = 0; n < 4; n++) {
      expect(await stop()).toEqual({ ok: true })
      expect(await s.run()).toEqual(FAILED)
    }
    expect(builds()).toBe(1)
    expect(s.port.published('a1')).toBeUndefined()
    expect(turnedOn()).toEqual({})
    // Its person's Start tries again, once.
    expect(await s.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    await eventually(() => expect(s.port.published('a1')).toMatchObject({ state: 'failed', error: 'image_failed' }))
    await settled()
    expect(builds()).toBe(2)
    expect(await stop()).toEqual({ ok: true })
    expect(await s.run()).toEqual(FAILED)
    expect(builds()).toBe(2)
    // Its person's Start again, and the image builds now: the agent's stop of a ready browser keeps no failure.
    fake.reply('build', {})
    expect(await s.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    await ready(s.port, 'a1')
    expect(await stop()).toEqual({ ok: true })
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'starting' })
  })

  // Decision 10, as above, for the image's background build: it failed, the browser ran ready on the older image, and
  // each of the agent's stops and commands after it built the same image again, minutes of CPU each (review, #5080).
  it('a background build that failed is not built again by the agent\'s stops and commands: its person\'s Start builds it once', async () => {
    const OLDER = 'harness-browser:0123456789ab-2026w45'
    fake.reply('images --format json --filter reference=localhost/harness-browser', { stdout: JSON.stringify([{ Names: [`localhost/${OLDER}`], Created: 1, Containers: 0 }]) })
    fake.reply('build', { code: 1, stdout: 'E: Unable to locate package chromium' })
    const s = alone({ platform: 'linux' })
    // Each build this service ran, settled once it ended: a spec before this one may still log its own.
    const builds: Array<Promise<unknown>> = []
    const run = s.podman.run
    vi.spyOn(s.podman, 'run').mockImplementation((args, opts) => {
      const call = run(args, opts)
      if (args[0] === 'build') builds.push(call.catch(() => {}))
      return call
    })
    const built = async (count: number) => {
      await until(() => builds.length === count)
      await Promise.all(builds)
      await settled()
    }
    const stop = () => s.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'stop', args: {} }, LOCAL)
    const STARTING = { error: 'NOT_READY', state: 'starting' }
    expect(await s.run()).toEqual(STARTING)
    await ready(s.port, 'a1')
    await built(1)
    for (let n = 0; n < 2; n++) {
      expect(await stop()).toEqual({ ok: true })
      expect(await s.run()).toEqual(STARTING)
      await ready(s.port, 'a1')
    }
    await settled()
    expect(builds).toHaveLength(1)
    // Its person's Start, once the agent's stop turned it off, builds it again: once.
    expect(await stop()).toEqual({ ok: true })
    expect(await s.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    await ready(s.port, 'a1')
    await built(2)
    expect(await stop()).toEqual({ ok: true })
    expect(await s.run()).toEqual(STARTING)
    await ready(s.port, 'a1')
    await settled()
    expect(builds).toHaveLength(2)
  })

  // Setup's Retry installs Podman, or makes a machine: that is the person's Install, on their computer (Review Focus 1).
  it.each(['podman_manual', 'podman_install_failed'] as const)('an agent\'s retry of %s runs no setup: it installs nothing and makes no machine', async (state) => {
    const s = alone()
    await setupFails(s, state)
    await settled()
    const setupRun = vi.spyOn(Setup.prototype, 'run')
    // The agent installed Podman since, which has no machine yet.
    s.where.found = true
    fake.reply('info --format json', NO_INFO)
    machines([])
    const log = vi.spyOn(console, 'log')
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'needs_setup', cause: 'no_machine' })
    expect(log).toHaveBeenCalledWith(`agent browser a1: retry by agent (${state})`)
    expect(setupRun).not.toHaveBeenCalled()
    // The person's Install fetched the installer once; the agent's retry fetched nothing.
    expect(s.download).toHaveBeenCalledTimes(state === 'podman_install_failed' ? 1 : 0)
    expect(asked().filter(call => call.startsWith('machine ') && !call.startsWith('machine list '))).toEqual([])
    expect(s.port.published('a1')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'no_machine', platform: 'darwin', screen: PORTRAIT })
  })

  it('two commands at once on a failure try it again once', async () => {
    fake.reply('info --format json', info({ memTotal: 2 * GiB }))
    const s = alone({ platform: 'linux' })
    const MEMORY = { error: 'NOT_READY', state: 'podman_memory' }
    expect(await s.run()).toEqual(MEMORY)
    await settled()
    const infos = () => asked().filter(call => call === 'info --format json').length
    const before = infos()
    const log = vi.spyOn(console, 'log')
    expect(await Promise.all([s.run(), s.run()])).toEqual([MEMORY, MEMORY])
    expect(infos()).toBe(before + 1)
    expect(log.mock.calls.filter(([line]) => String(line).startsWith('agent browser a1: retry by agent'))).toHaveLength(1)
  })

  it('a command that joins a start waiting for catch-up waits for its measure too', async () => {
    let caughtUp: ((ready: boolean) => void) | undefined
    const followed = vi.fn(async () => true)
    followed.mockImplementationOnce(() => new Promise(resolve => { caughtUp = resolve }))
    fake.reply('info --format json', info({ memTotal: 2 * GiB }))
    const s = alone({ platform: 'linux', options: { followed } })
    const started = s.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await until(() => caughtUp !== undefined)
    let answered = false
    const answer = s.run().finally(() => { answered = true })
    for (let turn = 0; turn < 5; turn++) await settled()
    expect(answered).toBe(false)
    caughtUp!(true)
    expect(await started).toEqual({ ok: true })
    expect(await answer).toEqual({ error: 'NOT_READY', state: 'podman_memory' })
  })

  it('a command whose start leaves the browser off says why: HELD after the person\'s Stop, else asked again', async () => {
    let caughtUp: ((ready: boolean) => void) | undefined
    const followed = vi.fn(async () => true)
    const s = alone({ platform: 'linux', options: { followed } })
    /** The person's Start waits for catch-up, and the agent's command joins it. */
    const joining = async () => {
      caughtUp = undefined
      followed.mockImplementationOnce(() => new Promise(resolve => { caughtUp = resolve }))
      const started = s.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
      await until(() => caughtUp !== undefined)
      const joined = s.run()
      for (let turn = 0; turn < 5; turn++) await settled()
      return { started, joined }
    }
    // After the agent's own stop, its person's Start is newer: the command that joins it is not told it stopped it.
    expect(await s.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'stop', args: {} }, LOCAL)).toEqual({ ok: true })
    // Catch-up fails: neither knows whether the agent runs, and each is asked again.
    const failed = await joining()
    caughtUp!(false)
    expect(await failed.started).toEqual(UNANSWERED)
    expect(await failed.joined).toEqual(UNANSWERED)
    // The person's Stop comes meanwhile: their hold.
    const stopped = await joining()
    expect(await s.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    caughtUp!(true)
    expect(await stopped.started).toEqual({ ok: true })
    expect(await stopped.joined).toEqual({ error: 'HELD' })
    expect(s.port.published('a1')).toBeUndefined()
    expect(asked()).toEqual([])
  })

  it('the person\'s Stop while the agent\'s command waits for the measure answers HELD, and nothing starts', async () => {
    const s = alone({ platform: 'linux' })
    let measured!: (answer: Availability) => void
    const available = vi.spyOn(s.podman, 'available').mockImplementationOnce(() => new Promise(resolve => { measured = resolve }))
    const answer = s.run()
    await until(() => available.mock.calls.length === 1)
    expect(await s.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)).toEqual({ ok: true })
    expect(await answer).toEqual({ error: 'HELD' })
    // The measure ends after the Stop: its start is over, and the Stop removes what is left.
    measured({ state: 'podman_memory' })
    await eventually(() => expect(asked()).toContain('rm --force --time 10 harness-browser-a1'))
    expect(asked().filter(call => call.startsWith('create '))).toEqual([])
    expect(s.port.published('a1')).toBeUndefined()
  })

  it('the agent\'s own stop while its command waits for the measure answers it STOPPED_BY_AGENT, and nothing starts', async () => {
    const s = alone({ platform: 'linux' })
    let measured!: (answer: Availability) => void
    const available = vi.spyOn(s.podman, 'available').mockImplementationOnce(() => new Promise(resolve => { measured = resolve }))
    const answer = s.run()
    await until(() => available.mock.calls.length === 1)
    expect(await s.requests.agent_browser_run!({ pane: '%7', ancestors: ANCESTORS, command: 'stop', args: {} }, LOCAL)).toEqual({ ok: true })
    expect(await answer).toEqual({ error: 'STOPPED_BY_AGENT' })
    measured({ state: 'ready' })
    await eventually(() => expect(asked()).toContain('rm --force --time 10 harness-browser-a1'))
    expect(asked().filter(call => call.startsWith('create '))).toEqual([])
    expect(s.port.published('a1')).toBeUndefined()
    expect(turnedOn()).toEqual({})
  })

  // As its person's are: a command whose start was refused left no line to say why, and a hold its retry met none.
  it('each refusal of the agent\'s start is logged by its code, and a hold as held on both paths', async () => {
    const followed = vi.fn(async () => true)
    fake.reply('info --format json', info({ memTotal: 2 * GiB }))
    const s = alone({ platform: 'linux', options: { followed } })
    const log = vi.spyOn(console, 'log')
    // Its pane is proven before this service hears it run again.
    s.end('a1')
    expect(await s.run()).toEqual({ error: 'NOT_RUNNING' })
    s.attach('a1')
    followed.mockResolvedValueOnce(false)
    expect(await s.run()).toEqual(UNANSWERED)
    // What the measure found is no refusal.
    expect(await s.run()).toEqual({ error: 'NOT_READY', state: 'podman_memory' })
    await settled()
    // Its retry, which the person's Stop overtakes while it measures.
    let measured!: (answer: Availability) => void
    const available = vi.spyOn(s.podman, 'available').mockImplementationOnce(() => new Promise(resolve => { measured = resolve }))
    const retried = s.run()
    await until(() => available.mock.calls.length === 1)
    await s.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    expect(await retried).toEqual({ error: 'HELD' })
    measured({ state: 'podman_memory' })
    await eventually(() => expect(asked()).toContain('secret rm harness-proxy-a1'))
    expect(await s.run()).toEqual({ error: 'HELD' })
    writeFileSync(join(dataDir, 'agent-browser.json'), '{ not json')
    expect(await s.run()).toEqual({ error: 'STATE_UNREADABLE' })
    expect(log.mock.calls.map(([line]) => String(line)).filter(line => /: (start refused \w+|held)$/.test(line))).toEqual([
      'agent browser a1: start refused NOT_RUNNING',
      'agent browser a1: start refused SERVICE_UNAVAILABLE',
      'agent browser a1: held',
      'agent browser a1: held',
      'agent browser a1: start refused STATE_UNREADABLE',
    ])
  })

  it('a command whose asker went waits for no measure', async () => {
    const s = alone({ platform: 'linux' })
    const held: Array<(answer: Availability) => void> = []
    vi.spyOn(s.podman, 'available').mockImplementation(() => new Promise(resolve => { held.push(resolve) }))
    // Gone before it was answered: its browser starts, and it waits for nothing.
    let answered = false
    const first = s.run(AbortSignal.abort()).finally(() => { answered = true })
    await until(() => answered)
    expect(await first).toEqual(CHECKING_PODMAN)
    await until(() => held.length === 1)
    held[0]!({ state: 'podman_memory' })
    await eventually(() => expect(s.port.published('a1')).toMatchObject({ state: 'failed', error: 'podman_memory' }))
    await settled()
    // Gone while it waits: its retry measures on.
    answered = false
    const gone = new AbortController()
    const second = s.run(gone.signal).finally(() => { answered = true })
    await until(() => held.length === 2)
    await settled()
    expect(answered).toBe(false)
    gone.abort()
    await until(() => answered)
    expect(await second).toEqual(CHECKING_PODMAN)
    held[1]!({ state: 'ready' })
    await ready(s.port, 'a1')
  })
})

describe('the window', () => {
  it('the window is refused NOT_OWNER for a guest and a machine share, NO_BROWSER when off and NOT_READY while it starts', async () => {
    const c = await commands()
    for (const asker of [SHARE_GUEST, PLAIN_OWNER, { ...LOCAL, guest: 'kim@acme.io' }]) {
      expect(await c.requests.agent_browser_window!({ agentId: 'a1', width: 1200, height: 800 }, asker)).toEqual({ error: 'NOT_OWNER' })
    }
    expect(await c.requests.agent_browser_window!({ agentId: 'a2', width: 1200, height: 800 }, LOCAL)).toEqual({ error: 'NO_BROWSER' })
    expect(await c.requests.agent_browser_window!({ width: 1200, height: 800 }, LOCAL)).toEqual({ error: 'NO_BROWSER' })
    await c.requests.agent_browser_start!({ agentId: 'a2' }, LOCAL)
    await eventually(() => expect(c.port.published('a2')).toEqual({ state: 'starting', screen: PORTRAIT }))
    expect(await c.requests.agent_browser_window!({ agentId: 'a2', width: 1200, height: 800 }, LOCAL)).toEqual({ error: 'NOT_READY' })
    expect(c.tools).toEqual([])
  })

  it('the size is the panel\'s, clamped to the screen setting, and what Chrome set is the answer', async () => {
    const c = await commands()
    const window = (width: unknown, height: unknown, asker: Asker = LOCAL) => c.requests.agent_browser_window!({ agentId: 'a1', width, height }, asker)
    // The Browser panel beside a chat: the window is asked at exactly its size.
    const panel = window(780, 935)
    expect((await c.line(1)).params).toEqual({ width: 780, height: 935 })
    expect(c.tools[0]!.heard[0]!.method).toBe('window')
    c.tools[0]!.answer({ width: 780, height: 935 })
    expect(await panel).toEqual({ width: 780, height: 935 })
    // Narrower than Chrome allows: Chrome keeps its own minimum, and that is the answer the viewer scales.
    const narrow = window(400, 900)
    expect((await c.line(2)).params).toEqual({ width: 400, height: 900 })
    c.tools[0]!.answer({ width: 500, height: 900 })
    expect(await narrow).toEqual({ width: 500, height: 900 })
    // The person's other Desktop sizes it too: the last request wins.
    const tall = window(1400, 2400, OTHER_DESKTOP)
    expect((await c.line(3)).params).toEqual({ width: 1080, height: 1920 })
    // Chrome keeps the window inside the screen: its answer is the size.
    c.tools[0]!.answer({ width: 1080, height: 1893 })
    expect(await tall).toEqual({ width: 1080, height: 1893 })
    for (const [width, height] of [['1200', 800], [0, 800], [1200, undefined]]) {
      expect(await window(width, height), `${String(width)}x${String(height)}`).toEqual({ error: 'INVALID_REQUEST' })
    }
    await c.requests.agent_browser_settings_save!({ agentId: 'a1', settings: { ...defaultSettings(HOST), screen: '1366x768' } }, LOCAL)
    await ready(c.port, 'a1', { width: 1366, height: 768 })
    const held = window(1500, 900)
    expect((await c.line(1, 1)).params).toEqual({ width: 1366, height: 768 })
    c.tools[1]!.answer({ width: 1366, height: 768 })
    expect(await held).toEqual({ width: 1366, height: 768 })
  })

  it('a tool server that does not answer in 25 s is WINDOW_FAILED and logged window_failed', async () => {
    const c = await commands()
    const log = vi.spyOn(console, 'log')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const window = Promise.resolve(c.requests.agent_browser_window!({ agentId: 'a1', width: 1200, height: 800 }, LOCAL))
    let answered = false
    void window.then(() => { answered = true })
    await c.line(1)
    await vi.advanceTimersByTimeAsync(WINDOW_MS - 1)
    expect(answered).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await window).toEqual({ error: 'WINDOW_FAILED' })
    expect(log).toHaveBeenCalledWith('agent browser a1: window_failed')
    // Nothing is killed: a command may be running beside it.
    expect(c.tools[0]!.kill).not.toHaveBeenCalled()
  })

  it('nothing is written to the state file', async () => {
    const c = await commands()
    const before = readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')
    const window = c.requests.agent_browser_window!({ agentId: 'a1', width: 1200, height: 800 }, LOCAL)
    await c.line(1)
    c.tools[0]!.answer({ width: 1200, height: 800 })
    expect(await window).toEqual({ width: 1200, height: 800 })
    expect(readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')).toBe(before)
  })

  // #6424: committed text the viewer sends on its stream is inserted by the tool server of the stream's own browser.
  it('a viewer\'s text is typed by its browser\'s tool server, written beside a running command', async () => {
    const frames: Array<[string, string, Record<string, unknown>]> = []
    const c = await commands({ core: { clients: { browserFrame: (connId, type, payload) => { frames.push([connId, type, payload]); return true }, browserBytes: () => true } } })
    // The panel sized the window: the tool server has answered once, so it takes a text.
    const sized = c.requests.agent_browser_window!({ agentId: 'a1', width: 1200, height: 800 }, LOCAL)
    await c.line(1)
    c.tools[0]!.answer({ width: 1200, height: 800 })
    await sized
    const running = c.run('snapshot')
    await c.line(2)
    expect(c.port.stream('local:w', 'agent_browser_open', { requestId: 'r-1', agentId: 'a1' }, LOCAL)).toBe(true)
    const answer = frames.find(([, type]) => type === 'agent_browser_open_result')![2]
    expect(answer).toEqual({ requestId: 'r-1', streamId: expect.any(String), text: true })
    const committed = Buffer.from('你好')
    // The person pressed in the page at (500, 400), then committed the text.
    const press = [5, 1, 1, 244, 1, 144, 5, 0, 1, 244, 1, 144]
    c.port.streamInput(answer.streamId as string, Uint8Array.of(...Buffer.from('RFB 003.008\n'), 1, 1, ...press, 200, 0, 0, committed.length, ...committed))
    const typed = await c.line(3)
    expect(typed).toEqual({ jsonrpc: '2.0', id: expect.any(Number), method: 'text', params: { text: '你好', x: 500, y: 400, tabbed: false } })
    c.tools[0]!.answer('typed', typed.id)
    c.tools[0]!.answer(page('snapshot'), c.tools[0]!.heard[1]!.id)
    expect(await running).toEqual({ ok: true, text: 'snapshot' })
  })

  // A browser that leaves ready while its viewer stays open (its container exited, here at the proxy's exit code) asks
  // no tool server for a text: refused, it goes to Xvnc as keys, after the press, and starts no tool server.
  it('a viewer\'s text while its browser is not ready is refused, and goes as keys', async () => {
    const podman = createPodman({ resolve: async () => fake.path, platform: 'linux' })
    const events = new PassThrough()
    const execs: ToolServer[] = []
    vi.spyOn(podman, 'spawn').mockImplementation((args) => {
      if (args[0] !== 'exec') return Object.assign(new EventEmitter(), { stdout: events, stderr: null, kill: vi.fn() }) as unknown as ChildProcess
      const exec = toolServer(args)
      execs.push(exec)
      return exec as unknown as ChildProcess
    })
    const frames: Array<[string, string, Record<string, unknown>]> = []
    const sw = startSwitching([session('a1', { browser: undefined })], {
      options: { podman },
      core: { clients: { browserFrame: (connId, type, payload) => { frames.push([connId, type, payload]); return true }, browserBytes: () => true } },
    })
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    expect(sw.port.stream('local:w', 'agent_browser_open', { requestId: 'r-1', agentId: 'a1' }, LOCAL)).toBe(true)
    const streamId = frames.find(([, type]) => type === 'agent_browser_open_result')![2].streamId as string
    const xvnc: number[] = []
    execs[0]!.stdin.on('data', (chunk: Buffer) => xvnc.push(...chunk))
    const press = [5, 1, 1, 244, 1, 144, 5, 0, 1, 244, 1, 144]
    sw.port.streamInput(streamId, Uint8Array.of(...Buffer.from('RFB 003.008\n'), 1, 1, ...press))
    const labels = { 'harness.agent': 'a1', 'harness.daemon': daemonIdOf(dataDir) }
    fake.reply('ps -a --filter label=harness.agent=a1', { stdout: JSON.stringify([{ Names: ['harness-browser-a1'], Image: 'x', State: 'exited', ExitCode: 4, Labels: labels }]) })
    events.write(`${JSON.stringify({ Status: 'died', Type: 'container', Attributes: labels })}\n`)
    await eventually(() => expect(sw.port.published('a1')).toMatchObject({ state: 'failed', error: 'proxy_failed' }))
    const committed = Buffer.from('你好')
    sw.port.streamInput(streamId, Uint8Array.of(200, 0, 0, committed.length, ...committed))
    const key = (down: number, sym: number) => [4, down, 0, 0, sym >>> 24, (sym >>> 16) & 255, (sym >>> 8) & 255, sym & 255]
    const keys = [0x1004f60, 0x100597d].flatMap(sym => [...key(1, sym), ...key(0, sym)])
    await until(() => xvnc.length >= 14 + press.length + keys.length)
    expect(xvnc).toEqual([...Buffer.from('RFB 003.008\n'), 1, 1, ...press, ...keys])
    expect(execs.map(exec => exec.args)).toEqual([VNC_PIPE_ARGS('a1')])
  })

  // The stop ends the tool server, which answers the first text: the one held behind it must not start another.
  it('a text held behind another when the service stops is never asked, and starts no tool server', async () => {
    const frames: Array<[string, string, Record<string, unknown>]> = []
    const c = await commands({ core: { clients: { browserFrame: (connId, type, payload) => { frames.push([connId, type, payload]); return true }, browserBytes: () => true } } })
    const sized = c.requests.agent_browser_window!({ agentId: 'a1', width: 1200, height: 800 }, LOCAL)
    await c.line(1)
    c.tools[0]!.answer({ width: 1200, height: 800 })
    await sized
    c.port.stream('local:w', 'agent_browser_open', { requestId: 'r-1', agentId: 'a1' }, LOCAL)
    const streamId = frames.find(([, type]) => type === 'agent_browser_open_result')![2].streamId as string
    const committed = Buffer.from('你好')
    const text = [200, 0, 0, committed.length, ...committed]
    c.port.streamInput(streamId, Uint8Array.of(...Buffer.from('RFB 003.008\n'), 1, 1, 5, 1, 1, 244, 1, 144, 5, 0, 1, 244, 1, 144, ...text, ...text))
    const toolServers = () => c.tools.filter(tool => tool.args.includes('/opt/harness-browser/browser-tools.mjs'))
    await until(() => toolServers()[0]?.heard.length === 2)
    c.port.stop()
    await new Promise(done => setImmediate(done))
    await new Promise(done => setImmediate(done))
    expect(toolServers()).toHaveLength(1)
    // The first text's cancel goes before the tool server's input ends, once.
    expect(toolServers()[0]!.heard.map(line => line.method)).toEqual(['window', 'text', 'cancel'])
  })

  it('the service\'s stop ends every tool server', async () => {
    const c = await commands()
    const running = c.run('snapshot')
    await c.line(1)
    c.port.stop()
    expect(await running).toEqual({ error: 'NOT_READY', state: 'starting' })
    expect(c.tools[0]!.stdin.writableEnded).toBe(true)
  })
})

// Decision 19: an engine typed into the pane its agent ended in is a new agent, and the browser moves with the pane.
describe('the browser moves with its pane', () => {
  /** a1 ran with its browser on, told, and ended in its pane; b1 is the agent typed there, with no browser of its own. */
  async function ended(over: Parameters<typeof startSwitching>[1] = {}) {
    const sw = startSwitching([session('a1', { browser: undefined }), session('b1', { browser: undefined }), session('c1', { browser: undefined })], over)
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    sw.hear(sw.typed[0]!.deliveryId, 'delivered')
    sw.end('a1')
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    return sw
  }
  const created = () => asked().filter(call => call.startsWith('create '))
  const moveFailed = (log: { mock: { calls: unknown[][] } }) => log.mock.calls.filter(([line]) => String(line).includes('browser_move_failed'))

  it('the browser moves with its pane: the previous agent\'s container is removed, the entry, its profile and its being on are the new agent\'s, the container is created again under the new agent\'s label on the same volume, and the new agent is typed the ready line once', async () => {
    const sw = await ended()
    sw.move('a1', 'b1')
    await ready(sw.port, 'b1')
    expect(turnedOn()).toEqual({ b1: true })
    // The previous agent's row flag from before, if it had one, is never taken in after this.
    expect(savedState()).toMatchObject({ adopted: { a1: true } })
    expect(Object.keys(savedState().browsers)).toEqual(['b1'])
    expect(savedState().browsers.b1).toMatchObject({ profile: 'a1' })
    // The names stay the profile's; the label is the new agent's.
    const [first, again] = created() as [string, string]
    expect(created()).toHaveLength(2)
    expect(first).toContain('--name harness-browser-a1 --label harness.agent=a1 ')
    expect(again).toContain('--name harness-browser-a1 --label harness.agent=b1 ')
    expect(again).toContain('-v harness-browser-a1:/var/lib/harness-browser-profile ')
    const calls = asked()
    expect(calls.lastIndexOf('rm --force --time 10 harness-browser-a1')).toBeLessThan(calls.lastIndexOf(again))
    expect(calls.filter(call => call.startsWith('volume rm'))).toEqual([])
    // A new conversation, never told: typed once. The previous agent's mark went with its entry.
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready'), lineTo('b1', READY_LINE, 'ready')])
    sw.hear(sw.typed[1]!.deliveryId, 'delivered')
    expect(savedState().told).toEqual({ b1: true })
  })

  it('a move of a browser that is off moves the entry and starts nothing; the new agent\'s Start then mounts the same volume', async () => {
    const sw = startSwitching([session('a1', { browser: undefined }), session('b1', { browser: undefined })])
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    sw.move('a1', 'b1')
    await eventually(() => expect(Object.keys(savedState().browsers)).toEqual(['b1']))
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
    expect(created()).toHaveLength(1)
    expect(await sw.requests.agent_browser_start!({ agentId: 'b1' }, LOCAL)).toEqual({ ok: true })
    await ready(sw.port, 'b1')
    expect(created().at(-1)).toContain('--name harness-browser-a1 --label harness.agent=b1 ')
    expect(created().at(-1)).toContain('-v harness-browser-a1:/var/lib/harness-browser-profile ')
  })

  it('the stream and the tool server of a moved browser exec into its profile\'s container', async () => {
    const c = await commands()
    c.end('a1')
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    c.move('a1', 'a2')
    await ready(c.port, 'a2')
    const snapshot = c.run('snapshot', {}, { pane: '%8' })
    await c.line(1)
    expect(c.tools.map(tool => tool.args)).toEqual([TOOL_SERVER_ARGS('a1')])
    c.tools[0]!.answer(page('moved'))
    expect(await snapshot).toMatchObject({ ok: true, text: 'moved' })
    // A viewer's stream is an exec too, which this spec's Podman hands back beside the tool servers.
    expect(c.port.stream('local:w', 'agent_browser_open', { requestId: 'r-1', agentId: 'a2' }, LOCAL)).toBe(true)
    expect(c.tools.map(tool => tool.args)).toEqual([TOOL_SERVER_ARGS('a1'), VNC_PIPE_ARGS('a1')])
  })

  it('a ready browser whose state file cannot be read has no stream to open', async () => {
    const v = viewing()
    const { port } = start(v.core, { podman: v.podman })
    port.running(session('a1'))
    await ready(port, 'a1')
    writeFileSync(join(dataDir, 'agent-browser.json'), '{')
    expect(v.open(port, 'a1')).toBe('NOT_READY')
    expect(v.pipes).toEqual([])
  })

  // Review Focus 12.
  it('a state file that cannot be written leaves both agents as they were, types nothing, and logs browser_move_failed', async () => {
    const sw = await ended()
    const log = vi.spyOn(console, 'log')
    const before = readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')
    // The file is written beside itself and renamed over it (agentBrowser/stateFile.ts): the rename is refused.
    disk.refuse = 'EACCES'
    sw.move('a1', 'b1')
    await eventually(() => expect(log).toHaveBeenCalledWith('agent browser b1: browser_move_failed (state_unwritable)'))
    expect(readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')).toBe(before)
    expect(turnedOn()).toEqual({ a1: true })
    expect(sw.port.published('b1')).toBeUndefined()
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready')])
    expect(created()).toHaveLength(1)
    // One that cannot be read is named so.
    writeFileSync(join(dataDir, 'agent-browser.json'), '{')
    sw.move('a1', 'b1')
    await eventually(() => expect(log).toHaveBeenCalledWith('agent browser b1: browser_move_failed (state_unreadable)'))
    expect(moveFailed(log)).toHaveLength(2)
  })

  it('a guest\'s agent takes nothing of the owner\'s, and an agent whose Browser is on keeps its own', async () => {
    const sw = startSwitching([session('a1', { browser: undefined }), session('kim', { browser: undefined, guest: 'kim@acme.io' }), session('b1', { browser: undefined })])
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await sw.requests.agent_browser_start!({ agentId: 'b1' }, LOCAL)
    await ready(sw.port, 'a1')
    await ready(sw.port, 'b1')
    sw.end('a1')
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    sw.move('a1', 'kim')
    sw.move('a1', 'b1')
    await new Promise(done => setImmediate(done))
    expect(Object.keys(savedState().browsers).sort()).toEqual(['a1', 'b1'])
    expect(turnedOn()).toEqual({ a1: true, b1: true })
    expect(sw.port.published('kim')).toBeUndefined()
  })

  it('a destination purge during a pending move cannot recreate its saved profile', async () => {
    saveState({ a1: defaultSettings(HOST) })
    let looking!: () => void
    const looked = new Promise<void>(resolve => { looking = resolve })
    let answer!: (rows: RegisteredSession[]) => void
    const pending = new Promise<RegisteredSession[]>(resolve => { answer = resolve })
    let hold = false
    const everyAgent = async () => {
      if (!hold) return [session('a1')]
      looking()
      return pending
    }
    const move = vi.spyOn(Browsers.prototype, 'move')
    const deleted = vi.spyOn(Browsers.prototype, 'delete')
    const sw = startSwitching([session('b1', { browser: undefined })], { options: { everyAgent } })
    const listing = `ps --filter label=harness.daemon=${daemonIdOf(dataDir)} --format json`
    await eventually(() => expect(asked()).toContain(listing))
    hold = true
    sw.move('a1', 'b1')
    await looked
    sw.purge('b1')
    answer([session('a1')])
    await move.mock.results[0]!.value
    await Promise.all(deleted.mock.results.map(result => result.value))
    expect(savedState().browsers.b1).toBeUndefined()
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
    expect(created()).toHaveLength(0)
  })

  it('a destination purge while the source container stops removes the arriving profile', async () => {
    const sw = startSwitching([session('a1'), session('b1', { browser: undefined })])
    await ready(sw.port, 'a1')
    let entered!: () => void, release!: () => void
    const stopping = new Promise<void>(resolve => { entered = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(Containers.prototype, 'stop').mockImplementationOnce(async () => { entered(); await held })
    const move = vi.spyOn(Browsers.prototype, 'move')
    const deleted = vi.spyOn(Browsers.prototype, 'delete')
    sw.move('a1', 'b1')
    await stopping
    sw.purge('b1')
    release()
    await move.mock.results[0]!.value
    await Promise.all(deleted.mock.results.map(result => result.value))
    expect(savedState().browsers.b1).toBeUndefined()
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
    expect(created()).toHaveLength(1)
  })

  /** a1's person stopped its browser, and that stop is still under way when b1 takes the pane: the move waits for it. */
  async function heldWhileMoving(over: Parameters<typeof startSwitching>[1] = {}) {
    const sw = startSwitching([session('a1', { browser: undefined }), session('b1', { browser: undefined })], over)
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    let entered!: () => void, release!: () => void
    const stopping = new Promise<void>(resolve => { entered = resolve })
    const released = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(Containers.prototype, 'stop').mockImplementationOnce(async () => { entered(); await released })
    const move = vi.spyOn(Browsers.prototype, 'move')
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    await stopping
    sw.move('a1', 'b1')
    return { sw, moved: async () => { release(); await move.mock.results[0]!.value } }
  }

  it('the person\'s Start of the new agent while the move waits lifts the hold the move brings', async () => {
    const { sw, moved } = await heldWhileMoving()
    expect(await sw.requests.agent_browser_start!({ agentId: 'b1' }, LOCAL)).toEqual({ ok: true })
    await moved()
    expect(savedState().browsers.b1).toMatchObject({ profile: 'a1' })
    expect(savedState().held).toEqual({})
    expect(turnedOn()).toEqual({ b1: true })
    await ready(sw.port, 'b1')
  })

  it('the person\'s Stop after that Start, while the move still waits, holds the new agent', async () => {
    const { sw, moved } = await heldWhileMoving()
    await sw.requests.agent_browser_start!({ agentId: 'b1' }, LOCAL)
    await sw.requests.agent_browser_stop!({ agentId: 'b1' }, LOCAL)
    await moved()
    expect(savedState().held).toEqual({ b1: true })
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
  })

  /** `harness browser snapshot` from b1's pane. */
  const fromB1 = (sw: ReturnType<typeof startSwitching>) =>
    sw.requests.agent_browser_run!({ pane: '%8', ancestors: ANCESTORS, command: 'snapshot', args: {} }, LOCAL)
  const b1Pane = { agents: { ofPane: async () => ({ agentId: 'b1', guest: false }) } }

  // Its first command can come while the previous agent's container still stops: no hold is b1's yet.
  it('the new agent\'s command while the move waits starts nothing, and the hold the move brings answers the next', async () => {
    const { sw, moved } = await heldWhileMoving(b1Pane)
    expect(await fromB1(sw)).toEqual({ error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser', retryable: true })
    expect(turnedOn()).toEqual({})
    await moved()
    expect(savedState().held).toEqual({ b1: true })
    expect(await fromB1(sw)).toEqual({ error: 'HELD' })
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
    expect(created()).toHaveLength(1)
  })

  // The move brings a1's Browser being on: b1's own stop while it waits must keep it off once it arrives.
  it('the new agent\'s own stop while the move waits keeps the browser it brings off', async () => {
    const sw = startSwitching([session('a1', { browser: undefined }), session('b1', { browser: undefined })], b1Pane)
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    let release!: () => void
    const released = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(Containers.prototype, 'stop').mockImplementationOnce(() => released)
    // a1 ends with its Browser on, and its container still stops when b1 takes the pane.
    sw.end('a1')
    const move = vi.spyOn(Browsers.prototype, 'move')
    sw.move('a1', 'b1')
    expect(await sw.requests.agent_browser_run!({ pane: '%8', ancestors: ANCESTORS, command: 'stop', args: {} }, LOCAL)).toEqual({ ok: true })
    release()
    expect(await move.mock.results[0]!.value).toBe(true)
    expect(savedState().browsers.b1).toMatchObject({ profile: 'a1' })
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
    expect(created()).toHaveLength(1)
  })

  // The first stop keeps the browser the move brings off; each further one queued another stop behind the move, which
  // may wait minutes for the previous agent's queue: a loop of `harness browser stop` queued Podman work without bound.
  it('a loop of the new agent\'s own stops while the move waits queues one stop, and says one', async () => {
    const sw = startSwitching([session('a1', { browser: undefined }), session('b1', { browser: undefined })], b1Pane)
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    let release!: () => void
    const released = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(Containers.prototype, 'stop').mockImplementationOnce(() => released)
    sw.end('a1')
    const move = vi.spyOn(Browsers.prototype, 'move')
    const stops = vi.spyOn(Browsers.prototype, 'stop')
    const log = vi.spyOn(console, 'log')
    sw.move('a1', 'b1')
    for (let n = 0; n < 25; n++) {
      expect(await sw.requests.agent_browser_run!({ pane: '%8', ancestors: ANCESTORS, command: 'stop', args: {} }, LOCAL)).toEqual({ ok: true })
    }
    release()
    expect(await move.mock.results[0]!.value).toBe(true)
    expect(stops.mock.calls.filter(([agentId]) => agentId === 'b1')).toHaveLength(1)
    expect(log.mock.calls.filter(([line]) => line === 'agent browser b1: stop by agent')).toHaveLength(1)
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
  })

  it('a hold the move brings while the new agent\'s start waits for catch-up holds it', async () => {
    let caughtUp: ((ready: boolean) => void) | undefined
    const followed = vi.fn(async () => true)
    const sw = startSwitching([session('a1', { browser: undefined }), session('b1', { browser: undefined })], { ...b1Pane, options: { followed } })
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    await eventually(() => expect(secretsRemoved('a1')).toBe(2))
    followed.mockImplementationOnce(() => new Promise(resolve => { caughtUp = resolve }))
    const answer = fromB1(sw)
    await until(() => caughtUp !== undefined)
    const move = vi.spyOn(Browsers.prototype, 'move')
    sw.move('a1', 'b1')
    expect(await move.mock.results[0]!.value).toBe(true)
    expect(savedState().held).toEqual({ b1: true })
    caughtUp!(true)
    expect(await answer).toEqual({ error: 'HELD' })
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
    expect(created()).toHaveLength(1)
  })

  it('a moved hold the state file does not let the Start lift is said', async () => {
    const { sw, moved } = await heldWhileMoving()
    await sw.requests.agent_browser_start!({ agentId: 'b1' }, LOCAL)
    const log = vi.spyOn(console, 'log').mockImplementation(line => {
      // The move is written: the next write, the lift, is refused.
      if (line === 'agent browser b1: took the browser of a1') disk.refuse = 'EACCES'
    })
    await moved()
    expect(log).toHaveBeenCalledWith('agent browser b1: the hold that moved with its browser was not lifted · EACCES')
    expect(savedState().held).toEqual({ b1: true })
  })

  // Its agent ran with its Browser on before the update, ended, and has not run since: its saved row still carries the
  // flag the core kept. Delete on or after 2026-12-18, with `adopt`.
  it('a destination Stop while a move reads its legacy flag remains off after the profile arrives', async () => {
    saveState({ a1: defaultSettings(HOST) })
    let looking!: () => void
    const looked = new Promise<void>(resolve => { looking = resolve })
    let answer!: (rows: RegisteredSession[]) => void
    const pending = new Promise<RegisteredSession[]>(resolve => { answer = resolve })
    let hold = false
    const everyAgent = async () => {
      if (!hold) return [session('a1')]
      looking()
      return pending
    }
    const sw = startSwitching([session('b1', { browser: undefined })], { options: { everyAgent } })
    const listing = `ps --filter label=harness.daemon=${daemonIdOf(dataDir)} --format json`
    await eventually(() => expect(asked()).toContain(listing))
    // Already adopted: comparing only the migration mark cannot detect the later Stop.
    await sw.requests.agent_browser_stop!({ agentId: 'b1' }, LOCAL)
    hold = true
    sw.move('a1', 'b1')
    await looked
    expect(await sw.requests.agent_browser_stop!({ agentId: 'b1' }, LOCAL)).toEqual({ ok: true })
    answer([session('a1')])
    await eventually(() => expect(Object.keys(savedState().browsers)).toEqual(['b1']))
    expect(savedState().browsers.b1).toMatchObject({ profile: 'a1' })
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
    expect(created()).toHaveLength(0)
  })

  it.each([true, false])('consecutive pane moves reserve their queues before the legacy flag lookup and keep on=%s', async on => {
    saveState({ a1: defaultSettings(HOST) })
    let looking!: () => void
    const looked = new Promise<void>(resolve => { looking = resolve })
    let answer!: (rows: RegisteredSession[]) => void
    const pending = new Promise<RegisteredSession[]>(resolve => { answer = resolve })
    let hold = false
    const everyAgent = vi.fn(async () => {
      if (!hold) return [session('a1')]
      looking()
      return pending
    })
    const sw = startSwitching([session('b1', { browser: undefined }), session('c1', { browser: undefined })], { options: { everyAgent } })
    const listing = `ps --filter label=harness.daemon=${daemonIdOf(dataDir)} --format json`
    await eventually(() => expect(asked()).toContain(listing))
    hold = true
    sw.move('a1', 'b1')
    await looked
    sw.move('b1', 'c1')
    answer([session('a1', { browser: on ? true : undefined })])
    await eventually(() => expect(Object.keys(savedState().browsers)).toEqual(['c1']))
    expect(savedState().browsers.c1).toMatchObject({ profile: 'a1' })
    expect(turnedOn()).toEqual(on ? { c1: true } : {})
    expect(everyAgent).toHaveBeenCalledOnce()
    if (on) await ready(sw.port, 'c1')
    else expect(sw.port.published('c1')).toBeUndefined()
  })

  it('an older core moves its Browser flag before the destination starts on the same profile', async () => {
    saveState({ a1: defaultSettings(HOST) })
    let processOptions!: ServiceProcessOptions
    let port!: Port
    const service = runAgentBrowserService({
      dataDir, socketPath: '/unused', machineId: 'test', token: 'test',
      run: options => { processOptions = options; return { stop: () => {} } },
      start: (core, ports, options) => {
        const started = start(core, options)
        ports.agentBrowser = port = started.port
        return started.requests
      },
    })
    const query = vi.fn(async (name: string) => name === 'move_browser' ? { ok: true } : { error: 'UNKNOWN_QUERY' })
    processOptions.onConnected!({ query })
    processOptions.onEvent!({ kind: 'moved', from: 'a1', session: session('b1', { browser: undefined }), on: true })
    await ready(port, 'b1')
    expect(query).toHaveBeenCalledWith('move_browser', { from: 'a1', to: 'b1' })
    expect(savedState().browsers.b1).toMatchObject({ profile: 'a1' })
    expect(turnedOn()).toEqual({ b1: true })
    expect(asked().filter(call => call.startsWith('create '))).toEqual([expect.stringContaining('--label harness.agent=b1')])
    service.stop()
  })

  it('the legacy adapter preserves an off profile and refuses a guest or a destination already on', async () => {
    saveState({ a1: defaultSettings(HOST) })
    let move!: (from: string, session: RegisteredSession, on: boolean) => Promise<boolean>
    const sw = startSwitching([session('b1', { browser: undefined })], { options: { legacyMoves: listener => { move = listener; return () => {} } } })
    expect(await move('a1', session('guest', { guest: 'another account' }), true)).toBe(false)
    await sw.requests.agent_browser_start!({ agentId: 'b1' }, LOCAL)
    await ready(sw.port, 'b1')
    expect(await move('a1', session('b1'), true)).toBe(false)
    expect(await move('a1', session('c1', { browser: undefined }), false)).toBe(true)
    expect(savedState().browsers.c1).toMatchObject({ profile: 'a1' })
    expect(turnedOn()).toEqual({ b1: true })
    expect(sw.port.published('c1')).toBeUndefined()
  })

  it('a stopped agent\'s flag from before goes with its pane', async () => {
    saveState({ a1: defaultSettings(HOST) })
    const sw = startSwitching([session('b1', { browser: undefined })], { options: { everyAgent: async () => [session('a1'), session('b1', { browser: undefined })] } })
    sw.move('a1', 'b1')
    await ready(sw.port, 'b1')
    expect(turnedOn()).toEqual({ b1: true })
    expect(savedState()).toMatchObject({ adopted: { a1: true } })
  })

  it.each(['rejected', 'unavailable', 'omitted'] as const)('%s legacy migration evidence preserves the source and a later move retries its flag', async failure => {
    saveState({ a1: defaultSettings(HOST) })
    const everyAgent = vi.fn(async (): Promise<RegisteredSession[] | null> => [session('a1'), session('b1', { browser: undefined })])
    const sw = startSwitching([session('b1', { browser: undefined })], { options: { everyAgent } })
    const log = vi.spyOn(console, 'log')
    const move = vi.spyOn(Browsers.prototype, 'move')
    const before = readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')
    if (failure === 'rejected') everyAgent.mockRejectedValueOnce(new Error('no core'))
    else everyAgent.mockResolvedValueOnce(failure === 'omitted' ? [] : null)
    sw.move('a1', 'b1')
    await move.mock.results[0]!.value.catch(() => {})
    expect(readFileSync(join(dataDir, 'agent-browser.json'), 'utf8')).toBe(before)
    expect(log).toHaveBeenCalledWith('agent browser b1: browser_move_failed (migration_unavailable)')
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
    sw.move('a1', 'b1')
    await ready(sw.port, 'b1')
    expect(turnedOn()).toEqual({ b1: true })
    expect(savedState().browsers.b1).toMatchObject({ profile: 'a1' })
  })

  it('an explicitly off legacy row moves its profile without turning it on', async () => {
    saveState({ a1: defaultSettings(HOST) })
    const sw = startSwitching([session('b1', { browser: undefined })], { options: { everyAgent: async () => [session('a1', { browser: undefined })] } })
    const move = vi.spyOn(Browsers.prototype, 'move')
    sw.move('a1', 'b1')
    await move.mock.results[0]!.value
    expect(savedState().browsers.b1).toMatchObject({ profile: 'a1' })
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
  })

  it.each(['Stop', 'purge'] as const)('%s of the source during an unresolved migration prevents a stale flag from returning', async action => {
    saveState({ a1: defaultSettings(HOST) })
    let answer!: (rows: RegisteredSession[] | null) => void
    let entered!: () => void
    const waiting = new Promise<void>(resolve => { entered = resolve })
    const everyAgent = async () => { entered(); return new Promise<RegisteredSession[] | null>(resolve => { answer = resolve }) }
    // a1 is a stopped agent of this computer, as the core says when the Stop asks (agentBrowserProcess.ts `hasAgent`).
    const sw = startSwitching([session('b1', { browser: undefined })], { options: { everyAgent, hasAgent: async () => true } })
    const move = vi.spyOn(Browsers.prototype, 'move')
    sw.move('a1', 'b1')
    await waiting
    if (action === 'Stop') await sw.requests.agent_browser_stop!({ agentId: 'a1' }, LOCAL)
    else sw.port.purged('a1')
    answer(null)
    await move.mock.results[0]!.value
    if (action === 'Stop') expect(savedState().browsers.b1).toMatchObject({ profile: 'a1' })
    else await eventually(() => expect(savedState().browsers).toEqual({}))
    expect(turnedOn()).toEqual({})
    expect(sw.port.published('b1')).toBeUndefined()
  })

  it('a move of an agent with no entry makes no Podman call', async () => {
    const read = vi.spyOn(StateFile.prototype, 'read')
    const sw = startSwitching([session('a1', { browser: undefined }), session('b1', { browser: undefined })])
    read.mockClear()
    sw.move('a1', 'b1')
    await until(() => read.mock.calls.length > 2)
    // What is left of the move after its reads is one turn of promises: whether [to]'s Browser is on, whether [from] has
    // an entry whose flag from before is to be taken in, and the entry.
    await new Promise(done => setImmediate(done))
    expect(read).toHaveBeenCalledTimes(3)
    expect(fake.calls()).toEqual([])
  })

  it('a move counts nothing', async () => {
    const count = vi.fn()
    const sw = await ended({ count })
    count.mockClear()
    sw.move('a1', 'b1')
    await ready(sw.port, 'b1')
    // The new agent's browser is measured as any start is, and nothing more: no Start, no first start.
    expect(count.mock.calls).toEqual([['agent_browser_start_ok']])
  })

  it('a line owed to the previous agent is taken back', async () => {
    const sw = startSwitching([session('a1', { browser: undefined }), session('b1', { browser: undefined })])
    await sw.requests.agent_browser_start!({ agentId: 'a1' }, LOCAL)
    await ready(sw.port, 'a1')
    // Its ready line is still on its way when its pane gets a new agent.
    sw.move('a1', 'b1')
    expect(sw.core.turns.cancelDelivery).toHaveBeenLastCalledWith(sw.typed[0]!.deliveryId)
    await ready(sw.port, 'b1')
    expect(sw.typed).toEqual([lineTo('a1', READY_LINE, 'ready'), lineTo('b1', READY_LINE, 'ready')])
  })

  it('a delete of the previous agent after the move removes no volume, and a delete of the new agent removes the moved one', async () => {
    const sw = await ended()
    sw.move('a1', 'b1')
    await ready(sw.port, 'b1')
    const before = asked().length
    sw.port.purged('a1')
    expect(asked()).toHaveLength(before)
    sw.port.purged('b1')
    await eventually(() => expect(savedState().browsers).toEqual({}))
    expect(asked().filter(call => call.startsWith('volume rm'))).toEqual(['volume rm harness-browser-a1'])
  })

  it('on win32 a move does nothing and no process starts', async () => {
    const { podman, spawn } = podmanHere()
    const { port } = start(undefined, { platform: 'win32', podman })
    port.taken('a1', session('b1'))
    expect(fake.calls()).toEqual([])
    expect(spawn).not.toHaveBeenCalled()
  })
})
