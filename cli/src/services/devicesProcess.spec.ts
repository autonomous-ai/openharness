// The devices in a process of their own (services/devicesProcess.ts): the core API they run on across their
// link, what the core tells them reaching the devices' port, and what the core asks answered from it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_TEXT } from '../cable/hosts/orca.js'
import type { CoreApi, CorePorts, DevicesPort, ServiceRequests } from '../core/api.js'
import { createDeviceHookCalls } from '../core/deviceHookCalls.js'
import { createDevicesLink, type DevicesState } from '../core/devicesLink.js'
import { createServiceLinks } from '../core/serviceLinks.js'
import { devicesListenerPath } from '../devices/listenerPath.js'
import * as processTable from '../lib/processTable.js'
import type { RegisteredSession } from '../lib/registry.js'
import { fakeCore } from '../testing/fakeCore.js'
import type { DevicesDeps } from './devices.js'
import type { DevicesListenerOptions, ListenerHandler } from './devicesListener.js'
import { runDevicesService, type DevicesServiceOptions } from './devicesProcess.js'
import type { CoreConnection, ServiceProcessOptions } from './process.js'

// The real devices and the real link, as a process started by the master runs them: stood in for here.
const real = vi.hoisted(() => ({ started: [] as unknown[], linked: [] as unknown[], listened: [] as unknown[] }))
vi.mock('./devices.js', () => ({
  startDevices: (_core: unknown, ports: { devices: unknown }) => { real.started.push(ports); ports.devices = { stop: async () => {} }; return {} },
}))
vi.mock('./process.js', () => ({
  runServiceProcess: (options: unknown) => { real.linked.push(options); return { stop: () => {} } },
}))
vi.mock('./devicesListener.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./devicesListener.js')>(),
  openDevicesListener: async (options: unknown) => { real.listened.push(options); return null },
}))

/** A devices' port that records what reached it. */
function devicesPort() {
  const calls: Array<[string, unknown[]]> = []
  const record = (name: string) => (...args: unknown[]) => { calls.push([name, args]) }
  const port = {
    card: record('card'), observed: (...args: unknown[]) => { calls.push(['observed', args]); return true }, desk: record('desk'), swarms: record('swarms'), unread: record('unread'), appFocus: record('appFocus'),
    seen: record('seen'), settings: record('settings'), windowFocus: record('windowFocus'), windowReply: record('windowReply'),
    windowGone: record('windowGone'), scroll: record('scroll'), engines: record('engines'),
    commanders: record('commanders'),
    routeTask: vi.fn(async (text: string) => ({ agentId: 'a1', machineId: 'm1', name: 'api', confidence: 1, reason: text, candidates: [], weighed: 1, machines: 1, via: 'model' })),
    routeSend: vi.fn(async () => ({ ok: true as const })),
    stepFocus: vi.fn(async (): Promise<{ machineId: string; agentId: string } | 'no_agents'> => ({ machineId: 'm1', agentId: 'a2' })),
    inboxPoll: vi.fn(async (_poll: unknown): Promise<{ text?: string; off?: true }> => ({ text: 'run the tests' })),
    inboxGone: record('inboxGone'),
    stop: vi.fn(async () => {}),
  } satisfies DevicesPort
  return { port, calls }
}

/** What a core with no window and no agent tells the devices. */
const QUIET: DevicesState = { desk: [], foreground: true, swarms: null, unread: [], focus: { voice: null, form: null }, engines: [], commanders: false, questions: [] }

function setup(over: { processEnv?: NodeJS.ProcessEnv; openListener?: DevicesServiceOptions['openListener']; platform?: NodeJS.Platform } = {}) {
  const { port, calls } = devicesPort()
  let api!: CoreApi
  let deps!: DevicesDeps
  const tab = { harness_devices_list: vi.fn(async () => ({ protocol: 1 })) }
  const start = vi.fn((core: CoreApi, ports: CorePorts, given: DevicesDeps): ServiceRequests => {
    api = core
    deps = given
    ports.devices = port
    return tab
  })
  let options!: ServiceProcessOptions
  const stop = vi.fn()
  const run = vi.fn((given: ServiceProcessOptions) => { options = given; return { stop } })
  const service = runDevicesService({
    dataDir: '/data', socketPath: '/sock', machineId: 'computer-9', token: 't',
    start, run, processEnv: over.processEnv ?? {}, openListener: over.openListener, platform: over.platform,
  })
  const queries: Array<[string, Record<string, unknown> | undefined]> = []
  const notices: Array<[string, Record<string, unknown> | undefined]> = []
  let answers: Record<string, unknown> = {}
  const connection: CoreConnection = {
    query: vi.fn(async (query: string, payload?: Record<string, unknown>) => {
      queries.push([query, payload])
      const answer = answers[query]
      if (answer instanceof Error) throw answer
      return (answer ?? {}) as Record<string, unknown>
    }),
    notice: (kind, payload) => { notices.push([kind, payload]) },
  }
  return {
    service, port, calls, api: () => api, deps: () => deps, options: () => options, stop, tab, queries, notices, connection,
    answer: (query: string, value: unknown) => { answers = { ...answers, [query]: value } },
    connect: () => options.onConnected!(connection),
    event: (payload: Record<string, unknown>) => options.onEvent!(payload),
  }
}

afterEach(() => vi.restoreAllMocks())

describe('the devices in their own process', () => {
  it('start the devices on a link of their own, with what their process\'s environment says', () => {
    const f = setup({ processEnv: { HARNESS_DIAL_SERIALS: ' AA, ,BB ', HARNESSD_TEST_DIAL_PORT: '/dev/ttys042', HARNESSD_TEST_FAULTS: 'dial, fleet.knows ,' } })
    expect(f.options()).toMatchObject({ name: 'devices', socketPath: '/sock', machineId: 'computer-9', token: 't' })
    expect(f.deps()).toMatchObject({ dialSerials: ['AA', 'BB'], testDialPort: '/dev/ttys042' })
    // No credential and no E2EE identity: the account is asked of the core.
    expect(Object.keys(f.deps())).not.toContain('identity')
    expect([...f.deps().faults!]).toEqual(['dial', 'fleet.knows'])
    // The Devices tab's requests are the devices' own, beside what only the core asks.
    expect(Object.keys(f.options().requests).sort()).toEqual(['harness_devices_list', 'inboxPoll', 'routeSend', 'routeTask', 'stepFocus'])
  })

  it('read the process table with one command on macOS, and as the daemon does elsewhere', () => {
    const install = vi.spyOn(processTable, 'setProcessTableSource').mockImplementation(() => {})
    setup({ platform: 'linux' })
    setup({ platform: 'win32' })
    expect(install).not.toHaveBeenCalled()
    setup({ platform: 'darwin' })
    expect(install).toHaveBeenCalledOnce()
  })

  it('read no serials, dial or faults without them', () => {
    const f = setup({ processEnv: {} })
    expect(f.deps().dialSerials).toBeUndefined()
    expect([...f.deps().faults!]).toEqual([])
    // Their own process's environment by default.
    const was = process.env.HARNESSD_TEST_DIAL_PORT
    process.env.HARNESSD_TEST_DIAL_PORT = '/dev/ttys777'
    try {
      let deps!: DevicesDeps
      runDevicesService({ dataDir: '/data', socketPath: '/sock', machineId: 'c', token: 't',
        start: (_core, ports, given) => { deps = given; ports.devices = devicesPort().port; return {} }, run: () => ({ stop: () => {} }) })
      expect(deps.testDialPort).toBe('/dev/ttys777')
    } finally {
      if (was === undefined) delete process.env.HARNESSD_TEST_DIAL_PORT
      else process.env.HARNESSD_TEST_DIAL_PORT = was
    }
  })

  it('run what the devices registered for a core that goes, each time one does', () => {
    const f = setup()
    const gone = vi.fn()
    f.deps().onCoreGone!(gone)
    f.connect()
    expect(gone).not.toHaveBeenCalled()
    f.options().onDisconnected!()
    f.connect()
    f.options().onDisconnected!()
    expect(gone).toHaveBeenCalledTimes(2)
  })

  it('run what the devices registered for a core that connects, each time one does (#5597)', () => {
    const f = setup()
    const connected = vi.fn()
    f.deps().onCoreConnected!(connected)
    expect(connected).not.toHaveBeenCalled()
    f.connect()
    f.options().onDisconnected!()
    f.connect()
    expect(connected).toHaveBeenCalledTimes(2)
  })

  it('run the devices and their link as the master starts them', () => {
    runDevicesService({ dataDir: '/data', socketPath: '/sock', machineId: 'c', token: 't' })
    expect(real.started).toHaveLength(1)
    expect(real.linked).toEqual([expect.objectContaining({ name: 'devices', socketPath: '/sock', token: 't' })])
  })

  it('the devices process gives the devices its listener, on the data folder\'s devices socket', async () => {
    const opened: unknown[] = []
    const listener = { close: async () => {} }
    const f = setup({ openListener: async (options) => { opened.push(options); return listener } })
    const handlers: Record<string, ListenerHandler> = { front: { maxBytes: 64, perSecond: 10, handle: () => {} } }
    const log = vi.fn()
    expect(await f.deps().listen!(handlers, log)).toBe(listener)
    expect(opened).toEqual([{ path: devicesListenerPath('/data'), handlers, log }])
    // The real listener when no test stands in for it.
    await setup().deps().listen!(handlers, log)
    expect(real.listened).toEqual([{ path: devicesListenerPath('/data'), handlers, log }])
  })

  it('on Windows the devices listen on a new pipe of their own, with their token and record in the data folder', async () => {
    const opened: DevicesListenerOptions[] = []
    const handlers: Record<string, ListenerHandler> = { front: { maxBytes: 64, perSecond: 10, handle: () => {} } }
    const listen = (platform: NodeJS.Platform) =>
      setup({ platform, openListener: async (options) => { opened.push(options); return null } }).deps().listen!(handlers, vi.fn())
    await listen('win32')
    await listen('win32')
    await listen('darwin')
    const [windows, again, mac] = opened
    expect(windows!.pipe!.path).toMatch(/^\\\\\.\\pipe\\harness-[0-9a-f]{32}$/)
    expect(windows!.pipe!.dataDir).toBe('/data')
    expect(windows!.path).toBeNull()
    // A new name each start.
    expect(again!.pipe!.path).not.toBe(windows!.pipe!.path)
    expect(mac!.pipe).toBeUndefined()
    expect(mac!.path).toBe(devicesListenerPath('/data', 'darwin'))
  })

  // The core's answer to the dial's last words comes over this link while the devices stop (#6058). It closed first once,
  // and none could.
  it('stopped: the link to the core outlives the devices\' own stop, and closes though that stop fails', async () => {
    const f = setup()
    let stopped!: () => void
    f.port.stop.mockImplementationOnce(() => new Promise<void>((resolve) => { stopped = resolve }))
    const stopping = f.service.stop()
    expect(f.port.stop).toHaveBeenCalledOnce()
    expect(f.stop).not.toHaveBeenCalled()
    stopped()
    await stopping
    expect(f.stop).toHaveBeenCalledOnce()

    const broken = setup()
    broken.port.stop.mockRejectedValueOnce(new Error('the port'))
    await expect(broken.service.stop()).rejects.toThrow('the port')
    expect(broken.stop).toHaveBeenCalledOnce()
  })
})

describe('the core\'s view, read in line by the dial', () => {
  const agent = { agentId: 'a1', sessionId: 's1', engine: 'claude', displayName: 'api', runtimeProfile: 'runtime-v1:s1:claude:opus@high' }

  it('is nothing but this computer\'s id before the core is asked', async () => {
    const f = setup()
    const api = f.api()
    expect(api.agents.advertised()).toEqual([])
    expect(api.machine.computerId()).toBe('computer-9')
    expect(api.machine.name()).toBe('This machine')
    expect(api.account.signedIn()).toBe(false)
    // Not connected: refreshing asks nothing, and a question to the core fails at once.
    await f.deps().refresh!()
    expect(f.queries).toEqual([])
    await expect(api.agents.activityText('a1')).rejects.toThrow('the devices are not connected to the core')
  })

  it('is asked as the core connects, and again as the dial\'s tick or ⌘K needs it, one ask at a time', async () => {
    const f = setup()
    f.answer('view', { agents: [agent], machine: { id: 'machine-1', computerId: 'computer-1', name: 'Studio' }, signedIn: true, environment: 'prod', hasWindow: true })
    f.connect()
    await vi.waitFor(() => expect(f.api().agents.advertised()).toHaveLength(1))
    const api = f.api()
    const session = api.agents.advertised()[0]
    expect(api.agents.all()).toEqual([agent])
    expect(api.agents.live()).toEqual([agent])
    expect(api.agents.displayName(session)).toBe('api')
    expect(api.agents.displayName({ agentId: 'x' } as RegisteredSession)).toBe('')
    expect(api.agents.runtimeProfile(session)).toBe('runtime-v1:s1:claude:opus@high')
    expect(api.agents.runtimeProfile({ agentId: 'x' } as RegisteredSession)).toBeNull()
    expect(api.agents.byAgent('a1')).toEqual(agent)
    expect(api.agents.resolve('s1')).toEqual(agent)
    expect(api.agents.terminalAvailable('a1')).toBe(true)
    api.agents.sync(session)
    expect([api.machine.id(), api.machine.computerId(), api.machine.name()]).toEqual(['machine-1', 'computer-1', 'Studio'])
    expect(api.account.signedIn()).toBe(true)
    expect(api.account.environment()).toBe('prod')
    expect(api.clients.hasWindow()).toBe(true)
    // Asked twice at once: one ask.
    const before = f.queries.length
    await Promise.all([f.deps().refresh!(), f.deps().refresh!()])
    expect(f.queries.length).toBe(before + 1)
    // An answer that is not a view changes nothing; one that is missing names keeps the defaults.
    f.answer('view', { error: 'QUERY_FAILED' })
    await f.deps().refresh!()
    expect(api.agents.advertised()).toHaveLength(1)
    f.answer('view', { agents: [], machine: 'nothing' })
    await f.deps().refresh!()
    expect([api.machine.id(), api.machine.computerId(), api.machine.name()]).toEqual(['', 'computer-9', 'This machine'])
    // An ask the core never answers (it went away) leaves the last view.
    f.answer('view', new Error('the core went away'))
    await f.deps().refresh!()
    expect(api.machine.computerId()).toBe('computer-9')
  })

  it('say the agents are read only once a view of them landed', async () => {
    // Before one, the empty list is a stand-in: read as the core's, it would take out the skill a Claude agent brought.
    const f = setup()
    expect(f.deps().agentsRead!()).toBe(false)
    f.answer('view', { error: 'QUERY_FAILED' })
    f.connect()
    await f.deps().refresh!()
    expect(f.deps().agentsRead!()).toBe(false)

    f.answer('view', { agents: [] })
    await f.deps().refresh!()
    expect(f.deps().agentsRead!()).toBe(true)

    f.answer('view', new Error('the core went away'))
    await f.deps().refresh!()
    expect(f.deps().agentsRead!()).toBe(true)
  })

  it('run what the devices registered as the first view lands, once', async () => {
    const f = setup()
    const runs: Array<{ signedIn: boolean; read: boolean }> = []
    f.deps().onFirstView!(() => { runs.push({ signedIn: f.api().account.signedIn(), read: f.deps().agentsRead!() }) })
    f.answer('view', new Error('the core went away'))
    f.connect()
    await f.deps().refresh!()
    f.answer('view', { error: 'QUERY_FAILED' })
    await f.deps().refresh!()
    expect(runs).toEqual([])
    // After the sign-in that view says is read.
    f.answer('view', { agents: [], signedIn: true })
    await f.deps().refresh!()
    expect(runs).toEqual([{ signedIn: true, read: true }])
    // Neither the next view nor one of the core's next connection is a first.
    await f.deps().refresh!()
    f.options().onDisconnected!()
    f.connect()
    await f.deps().refresh!()
    expect(runs).toHaveLength(1)
    // Devices that register nothing start, and their first view lands all the same.
    const none = setup()
    none.answer('view', { agents: [], signedIn: true })
    none.connect()
    await none.deps().refresh!()
    expect(none.api().account.signedIn()).toBe(true)
  })
})

describe('the core\'s doors, across the link', () => {
  it('ask the core for what needs an answer, and tell it the rest', async () => {
    const f = setup()
    f.connect()
    const api = f.api()
    f.answer('models', { models: [{ id: 'opus' }] })
    expect(await api.agents.runtimeModels('a1')).toEqual([{ id: 'opus' }])
    f.answer('models', {})
    expect(await api.agents.runtimeModels('a1')).toEqual([])
    f.answer('fork', { requestId: 'r', ok: true, agentId: 'a2' })
    expect(await api.agents.fork('a1')).toEqual({ ok: true, agentId: 'a2' })
    f.answer('activityText', { text: 'Reading' })
    expect(await api.agents.activityText('a1')).toBe('Reading')
    f.answer('activityText', { text: null })
    expect(await api.agents.activityText('a1')).toBeNull()
    f.answer('usageFresh', { usage: { totalTokens: 5, inputTokens: 3, updatedAt: '2026-10-12T00:00:00.000Z' } })
    expect(await api.usageFresh!('a1')).toMatchObject({ inputTokens: 3 })
    f.answer('usageFresh', { usage: 'junk' })
    expect(await api.usageFresh!('a1')).toBeNull()
    f.answer('usageFresh', new Error('the core went away'))
    expect(await api.usageFresh!('a1')).toBeNull()
    f.answer('activitySnapshot', { activity: { text: 'Working', elapsedSeconds: 931 } })
    expect(await api.agents.activitySnapshot!('a1')).toEqual({ text: 'Working', elapsedSeconds: 931 })
    // An older core does not know the query, or has no timer to give: the footer alone is still the footer.
    f.answer('activityText', { text: 'Reading' })
    f.answer('activitySnapshot', { error: 'UNKNOWN_QUERY' })
    expect(await api.agents.activitySnapshot!('a1')).toEqual({ text: 'Reading' })
    f.answer('activitySnapshot', new Error('the core went away'))
    expect(await api.agents.activitySnapshot!('a1')).toEqual({ text: 'Reading' })
    f.answer('activitySnapshot', { activity: null })
    expect(await api.agents.activitySnapshot!('a1')).toEqual({ text: 'Reading' })
    f.answer('activityText', { text: null })
    expect(await api.agents.activitySnapshot!('a1')).toBeNull()
    f.answer('recent', { turns: [{ recap: 'done' }] })
    expect(await api.turns.recent('a1', 2)).toEqual([{ recap: 'done' }])
    f.answer('recent', {})
    expect(await api.turns.recent('a1', 2)).toEqual([])
    f.answer('asks', { asks: ['why?', 7] })
    expect(await api.turns.asks('a1')).toEqual(['why?'])
    f.answer('answerReviewed', { ok: true })
    expect(await api.questions.answerReviewed({ agentId: 'a1' } as never)).toBe(true)
    f.answer('openQuestion', { open: 'r1' })
    expect(await api.questions.open('a1')).toBe('r1')
    // None open, an older core, or a core that went: each reads as none.
    for (const answer of [{ open: null }, { error: 'UNKNOWN_QUERY' }, { open: 7 }, new Error('the core went away')]) {
      f.answer('openQuestion', answer)
      expect(await api.questions.open('a1')).toBeNull()
    }
    // A Stop says whether it did what was asked: one the core did not answer, as its link broke, did not.
    for (const [answer, ok] of [[{ ok: true }, true], [{ ok: false }, false], [{ error: 'QUERY_FAILED' }, false], [new Error('the core went away'), false]] as const) {
      f.answer('stop', answer)
      expect(await api.turns.stop('a1', 'device')).toBe(ok)
      expect(f.queries.at(-1)).toEqual(['stop', { agentId: 'a1' }])
    }
    // The account through the link every service in its own process uses (services/accountLink.ts).
    f.answer('access_token', { token: 'secret' })
    expect(await api.account.accessToken({ force: true })).toBe('secret')
    expect(f.queries.at(-1)).toEqual(['access_token', { force: true }])
    f.answer('lane', { frame: { type: 'message', sealed: true } })
    expect(await api.account.lane.seal('m2', { type: 'message' })).toEqual({ frame: { type: 'message', sealed: true } })
    expect(f.queries.at(-1)).toEqual(['lane', { machineId: 'm2', frame: { type: 'message' }, op: 'seal' }])
    f.answer('machines', { status: 200, body: { data: { machines: [] } } })
    expect(await api.account.machines()).toEqual({ status: 200, body: { data: { machines: [] } } })
    f.answer('machines', { body: 'broken' })
    expect(await api.account.machines()).toEqual({ status: 502, body: {} })
    f.answer('setRuntime', { ok: false, error: 'BUSY' })
    expect(await api.agents.setRuntime('a1', 'opus', 'high')).toEqual({ ok: false, error: 'BUSY' })
    api.turns.send('a1', 'hello')
    api.questions.answer('a1', 'r1', { q: 'Coffee' })
    api.clients.sendLocal({ type: 'dial_focus', payload: {} })
    expect(api.clients.sendToWindow('w1', { type: 'dial_form', payload: {} })).toBe(true)
    api.clients.devicesChanged({ revision: 1 })
    api.clients.dialWatching(true)
    // What an experiment acts on the core through, the devices never do.
    api.clients.windows({ type: 'orchestrator_changed', payload: {} })
    expect(api.daemon.port).toBe(0)
    expect(f.notices).toEqual([
      ['turn', { agentId: 'a1', text: 'hello' }],
      ['answer', { agentId: 'a1', requestId: 'r1', answers: { q: 'Coffee' } }],
      ['sendLocal', { frame: { type: 'dial_focus', payload: {} } }],
      ['sendToWindow', { connId: 'w1', frame: { type: 'dial_form', payload: {} } }],
      ['devicesChanged', { revision: 1 }],
      ['dialWatching', { watching: true }],
    ])
    // What the devices never ask answers as every other service's does.
    expect(api.transcripts.databaseHistory({} as RegisteredSession)).toBeUndefined()
    await expect(api.account.mintGridName()).resolves.toBeNull()
    // Gone from the core: told nothing, and a bridge's ask says it did not go.
    f.options().onDisconnected!()
    api.turns.send('a1', 'lost')
    expect(await api.turns.stop('a1', 'device')).toBe(false)
    expect(api.clients.sendToWindow('w1', { type: 'dial_form', payload: {} })).toBe(false)
    expect(f.notices).toHaveLength(6)
  })

  // A dial says hello before its process is connected to a core that just started (2026-10-09, a user's
  // log: hello at 14:22:54.141, connected at 14:22:54.525): the core must still hear that it watches, or it
  // makes no cards for it and the dial shows Working for turns that ended, and no recaps.
  it('tell a core that connects whether a dial is watching, as they last said it', () => {
    const f = setup()
    const api = f.api()
    api.clients.dialWatching(true)
    expect(f.notices).toEqual([])
    f.connect()
    expect(f.notices).toEqual([['dialWatching', { watching: true }]])
    // A core that restarts while the dial stays is told again.
    f.options().onDisconnected!()
    f.connect()
    expect(f.notices).toEqual([['dialWatching', { watching: true }], ['dialWatching', { watching: true }]])
    // No dial any more: a new core starts out knowing that, and is told nothing.
    api.clients.dialWatching(false)
    f.options().onDisconnected!()
    f.connect()
    expect(f.notices).toHaveLength(3)
  })

  // The core closes a link silent for 40 s and takes back the dial status that link told (#5205): the same
  // process, reconnected, says its last status again, or the windows show no dial while one is plugged in.
  it('tell a core that connects the dial status they last told the windows, and nothing else they told them', () => {
    const f = setup()
    const api = f.api()
    const status = (attached: boolean) => ['sendLocal', { frame: { type: 'dial_status', payload: { attached } } }]
    f.connect()
    api.clients.sendLocal({ type: 'dial_focus', payload: {} })
    f.options().onDisconnected!()
    f.connect()
    // No dial status told yet: nothing is said again.
    expect(f.notices).toEqual([['sendLocal', { frame: { type: 'dial_focus', payload: {} } }]])
    api.clients.sendLocal({ type: 'dial_status', payload: { attached: false } })
    api.clients.sendLocal({ type: 'dial_status', payload: { attached: true } })
    api.clients.sendLocal({ type: 'dial_focus', payload: {} })
    f.notices.length = 0
    f.options().onDisconnected!()
    f.connect()
    expect(f.notices).toEqual([status(true)])
  })

  // A dial that says hello before its process is connected (the 2026-10-09 log above) had its status told to no core:
  // the first core it connects to hears it, after whether a dial watches.
  it('tell a core that connects the dial status they told while no core was there, after the dial watching', () => {
    const f = setup()
    const api = f.api()
    const attached = { type: 'dial_status' as const, payload: { attached: true, id: 'serial-1' } }
    api.clients.dialWatching(true)
    api.clients.sendLocal(attached)
    expect(f.notices).toEqual([])
    f.connect()
    expect(f.notices).toEqual([['dialWatching', { watching: true }], ['sendLocal', { frame: attached }]])
  })

  // `harness eye` names its caller by its pane: the core holds the pane's own process to the command's parents.
  it('ask the core whose agent a pane is, with its parents, and an answer that does not say whose is none', async () => {
    const f = setup()
    f.connect()
    const api = f.api()
    f.answer('agent_of_pane', { agentId: 'a1', guest: false })
    expect(await api.agents.ofPane!('%7', [4242, 1])).toEqual({ agentId: 'a1', guest: false })
    expect(f.queries.at(-1)).toEqual(['agent_of_pane', { pane: '%7', ancestors: [4242, 1] }])
    f.answer('agent_of_pane', { agentId: 'kim', guest: true })
    expect(await api.agents.ofPane!('%8', [4343])).toEqual({ agentId: 'kim', guest: true })
    for (const shape of [{ agentId: null }, { agentId: 'a1' }, { error: 'UNKNOWN_QUERY' }, new Error('the core went away')]) {
      f.answer('agent_of_pane', shape)
      expect(await api.agents.ofPane!('%7', [4242]), String(shape instanceof Error ? shape.message : JSON.stringify(shape))).toBeNull()
    }
  })

  // A command waits on this: a core that does not answer is no agent, never a command left hanging.
  it('a core that never answers a pane\'s agent is no agent after 10 s', async () => {
    vi.useFakeTimers()
    try {
      const f = setup()
      f.options().onConnected!({ query: () => new Promise(() => {}) } as CoreConnection)
      const asked = f.api().agents.ofPane!('%7', [4242])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await asked).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

// A Needs you card's words to a Harness pane go by delivery, so the dial hears whether they reached it (#4829).
describe('the turns the devices deliver, across the link', () => {
  it('delivers a turn by asking the core, and hears what became of it', async () => {
    const f = setup()
    f.connect()
    const api = f.api()
    const heard = vi.fn()
    api.turns.onDelivery(heard)
    api.turns.deliver('a1', 'yes', 'dial:1')
    expect(f.queries.at(-1)).toEqual(['deliver', { agentId: 'a1', text: 'yes', deliveryId: 'dial:1' }])
    f.event({ kind: 'delivery', event: { deliveryId: 'dial:1', sessionId: 'a1', state: 'started' } })
    expect(heard).toHaveBeenCalledWith({ deliveryId: 'dial:1', sessionId: 'a1', state: 'started' })
  })

  // Words that never left this process are not `unknown`, which reads as perhaps typed: the dial says Not sent.
  it('a delivery with no core is heard rejected (no_core), and nothing is asked', async () => {
    const f = setup()
    const api = f.api()
    const heard = vi.fn()
    api.turns.onDelivery(heard)
    api.turns.deliver('a1', 'yes', 'dial:1')
    expect(heard).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(heard).toHaveBeenCalledWith({ deliveryId: 'dial:1', sessionId: 'a1', state: 'rejected', reason: 'no_core' })
    expect(f.queries).toEqual([])
  })

  it('takes a delivery back by asking the core, and says false at once', () => {
    const f = setup()
    f.connect()
    expect(f.api().turns.cancelDelivery('dial:1')).toBe(false)
    expect(f.queries.at(-1)).toEqual(['cancel_delivery', { deliveryId: 'dial:1' }])
  })
})

describe('what the core tells the devices, reaching their port', () => {
  // Final review of spec 2026-11-02 poll cost: the fleet reads the machine list on `machines_changed` and only every
  // 5 minutes otherwise, so the account's notices the core forwards must reach it here too.
  it('hands the account notices the core forwards to its listeners', () => {
    const h = setup()
    const heard: unknown[] = []
    const stop = h.api().account.onNotice((notice) => heard.push(notice))
    h.event({ kind: 'notice', notice: { type: 'machines_changed', reason: 'renamed' } })
    expect(heard).toEqual([{ type: 'machines_changed', reason: 'renamed' }])
    stop()
    h.event({ kind: 'notice', notice: { type: 'machines_changed', reason: 'renamed' } })
    expect(heard).toHaveLength(1)
    // A notice that is not an object is nothing to hand on, not a listener's to explain.
    for (const notice of [null, 'renamed', 7]) h.event({ kind: 'notice', notice })
    expect(heard).toHaveLength(1)
  })

  it('is each kind of notice, read as the port takes it', () => {
    const f = setup()
    const focus = { voice: { machineId: 'm1', agentId: 'a1', connId: 'w1' }, form: { machineId: 'm1', connId: 'w1' } }
    for (const payload of [
      { kind: 'card', frame: { type: 'commander_event' } },
      { kind: 'card', frame: 'not one' },
      { kind: 'desk', agentIds: ['a1', 7], foreground: false },
      { kind: 'desk', agentIds: 'nonsense' },
      { kind: 'swarms', swarms: { active: 't1', swarms: [], tiles: [] } },
      { kind: 'swarms', swarms: null },
      { kind: 'unread', items: [{ agentId: 'a1' }] },
      { kind: 'unread', items: 'nonsense' },
      { kind: 'appFocus', machineId: 'm1', agentId: 'a1' },
      { kind: 'seen', agentId: 'a1', readToken: 'tok' },
      { kind: 'seen', agentId: 'a1' },
      { kind: 'settings', id: 'usb', patch: { brightness: 3 } },
      { kind: 'settings', id: 'usb', patch: [1] },
      { kind: 'windowFocus', focus },
      { kind: 'windowFocus', focus: { voice: { connId: 'w2' }, form: 'nonsense' } },
      { kind: 'windowReply', which: 'form', connId: 'w1', machineId: 'm1', reply: { ok: true } },
      { kind: 'windowReply', which: 'visit', connId: 'w1', machineId: 'm1', reply: null },
      { kind: 'windowReply', which: 'anything', connId: 'w1', machineId: 'm1', reply: {} },
      { kind: 'windowGone', connId: 'w1' },
      { kind: 'scroll', phase: 'move', dy: 2, velocity: Infinity },
      { kind: 'scroll', phase: 'sideways', dy: 2, velocity: 1 },
      { kind: 'engines', engines: ['claude'] },
      { kind: 'commanders', connected: true },
      { kind: 'nothing it knows' },
      { kind: 'constructor' },
    ]) f.event(payload)
    expect(f.calls).toEqual([
      ['card', [{ type: 'commander_event' }]],
      ['card', [{}]],
      ['desk', [['a1'], false]],
      ['desk', [[], true]],
      ['swarms', [{ active: 't1', swarms: [], tiles: [] }]],
      ['swarms', [null]],
      ['unread', [[{ agentId: 'a1' }]]],
      ['unread', [[]]],
      ['appFocus', ['m1', 'a1']],
      ['seen', ['a1', 'tok']],
      ['seen', ['a1', undefined]],
      ['settings', ['usb', { brightness: 3 }]],
      ['settings', ['usb', {}]],
      ['windowFocus', [focus]],
      ['windowFocus', [{ voice: { machineId: '', agentId: '', connId: 'w2' }, form: null }]],
      ['windowReply', ['form', 'w1', 'm1', { ok: true }]],
      ['windowReply', ['visit', 'w1', 'm1', {}]],
      ['windowReply', ['selection', 'w1', 'm1', {}]],
      ['windowGone', ['w1']],
      ['scroll', ['move', 2, 0]],
      ['engines', [['claude']]],
      ['commanders', [true]],
    ])
  })

  it('is a paneless agent\'s hook event, handed to the devices as the core checked it', () => {
    const f = setup()
    const event = { engine: 'claude', sessionId: 's1', event: 'turn-stop', cwd: '/work/api', callerPid: 42, transcriptPath: '/t/s1.jsonl',
      hostHints: { TERM_PROGRAM: 'ghostty' }, at: 7 }
    f.event({ ...event, kind: 'observed' })
    expect(f.calls).toEqual([['observed', [event]]])
  })

  // The mod's poll, told when its client went first (core/deviceHookCalls.ts): the poll ends. No approval is held to end.
  it('is inbox.gone, reaching the port; approval.gone reaches nothing', () => {
    const f = setup()
    f.event({ kind: 'approval.gone', id: 'r1' })
    f.event({ kind: 'inbox.gone', pollId: 'p1' })
    f.event({ kind: 'inbox.gone', pollId: 7 })
    expect(f.calls).toEqual([['inboxGone', ['p1']], ['inboxGone', ['']]])
  })

  it('is everything the windows said at once when the devices connect, and nothing they did not', () => {
    const f = setup()
    f.event({ kind: 'state', desk: ['a1'], foreground: true, swarms: { active: 't1', swarms: [], tiles: [] }, unread: [{ agentId: 'a1' }], focus: null, engines: ['codex'], commanders: true })
    expect(f.calls).toEqual([
      ['desk', [['a1'], true]],
      ['swarms', [{ active: 't1', swarms: [], tiles: [] }]],
      ['unread', [[{ agentId: 'a1' }]]],
      ['windowFocus', [{ voice: null, form: null }]],
      ['engines', [['codex']]],
      ['commanders', [true]],
    ])
    // No window yet: the dial is told nothing about one.
    f.calls.length = 0
    f.event({ kind: 'state', desk: [], swarms: null, unread: 'nonsense' })
    expect(f.calls.map(([name]) => name)).toEqual(['windowFocus', 'engines', 'commanders'])
  })

  // Devices that start, or start again, while an agent asks: what they post to the account's dials names every row they
  // hold, so a question told late closes there (#5683). The core's first view is the first thing they ask of it.
  it('is what its agents still ask, on the core\'s own link, before the first view lands', async () => {
    const f = setup()
    const asked = { type: 'commander_question', agentId: 'a1', payload: { requestId: 'r1', questions: [{ key: 'go', q: 'Deploy?', options: ['Yes', 'No'] }] } }
    const dialog = { type: 'commander_question', agentId: 'a2', payload: { requestId: 'd1', questions: [], dialog: 'trust' } }
    f.deps().onFirstView!(() => { f.calls.push(['first view', []]) })
    const token = 'a'.repeat(48)
    const core = fakeCore()
    const services = createServiceLinks({
      token, owned: { devices: [] }, log: vi.fn(),
      answer: (_service, query, payload) => link.answer(query, payload),
      connected: () => link.connected(),
    })
    const link = createDevicesLink({ core, notify: (frame) => services.notify('devices', frame), call: vi.fn(), state: () => ({ ...QUIET, questions: [asked, dialog] }) })
    // The process's end of the socket, as services/process.ts reads it: each side hears the other in a later turn, in order.
    const answers = new Map<unknown, (answer: Record<string, unknown>) => void>()
    const connection: CoreConnection = {
      query: (query, payload) => new Promise((resolve) => {
        const requestId = `q${answers.size}`
        answers.set(requestId, resolve)
        queueMicrotask(() => door.receive({ type: 'service_query', payload: { ...payload, query, requestId } }))
      }),
    }
    const door = services.accept('devices', token, { sendFrame: ({ type, payload }) => {
      if (type === 'service_query_result') answers.get(payload!.requestId)!(payload!)
      else f.event(payload!)
      return true
    } }, vi.fn(), () => f.options().onConnected!(connection))!
    await vi.waitFor(() => expect(f.calls.at(-1)).toEqual(['first view', []]))
    expect(f.calls.map(([name]) => name)).toEqual(['windowFocus', 'engines', 'commanders', 'card', 'card', 'first view'])
    expect(f.calls.filter(([name]) => name === 'card')).toEqual([['card', [asked]], ['card', [dialog]]])
  })
})

describe('what the core asks of the devices', () => {
  it('is ⌘K and the Wi-Fi device\'s step, answered from the devices\' port', async () => {
    const f = setup()
    const asker = { local: true, owner: true }
    const { requests } = f.options()
    expect(await requests.routeTask({ text: 'fix it' }, asker)).toMatchObject({ agentId: 'a1', reason: 'fix it' })
    expect(await requests.routeTask({}, asker)).toMatchObject({ reason: '' })
    expect(await requests.routeSend({ agentId: 'a1', text: 'go' }, asker)).toEqual({ ok: true })
    expect(f.port.routeSend).toHaveBeenCalledWith('a1', 'go')
    expect(await requests.stepFocus({ direction: 'previous', currentAgentId: 'a1' }, asker)).toEqual({ machineId: 'm1', agentId: 'a2' })
    expect(f.port.stepFocus).toHaveBeenLastCalledWith('previous', 'a1')
    f.port.stepFocus.mockResolvedValueOnce('no_agents')
    expect(await requests.stepFocus({ direction: 'sideways', currentAgentId: 7 }, asker)).toEqual({ step: 'no_agents' })
    expect(f.port.stepFocus).toHaveBeenLastCalledWith('next', undefined)
    expect(await requests.harness_devices_list({}, asker)).toEqual({ protocol: 1 })
  })

  it('is the mod\'s poll, answered { text } from the devices\' port; an approval is no request', async () => {
    const f = setup()
    const asker = { local: true, owner: true }
    const { requests } = f.options()
    expect(requests.approval).toBeUndefined()
    // The link's own request id rides along, and is not the poll's.
    expect(await requests.inboxPoll({ pollId: 'p1', sessionId: 's1', requestId: 'q10' }, asker)).toEqual({ text: 'run the tests' })
    expect(f.port.inboxPoll).toHaveBeenLastCalledWith({ pollId: 'p1', sessionId: 's1' })
    f.port.inboxPoll.mockResolvedValueOnce({})
    expect(await requests.inboxPoll({ pollId: 'p2', sessionId: 's1' }, asker)).toEqual({})
    // Their inbox failed: said as such, so the core answers no device.
    f.port.inboxPoll.mockResolvedValueOnce({ off: true })
    expect(await requests.inboxPoll({ pollId: 'p3', sessionId: 's1' }, asker)).toEqual({ off: true })
  })

  // The core's checked call (core/deviceHookCalls.ts) on the link as the core sends it (core/devicesLink.ts), to the port.
  it('is the mod\'s poll from the core\'s route to the devices\' port, and its client going told', async () => {
    const f = setup()
    const asker = { local: true, owner: true }
    const link = createDevicesLink({
      core: {} as CoreApi,
      notify: (frame) => { f.event(frame.payload ?? {}); return true },
      call: async (type, payload) => f.options().requests[type](payload, asker),
      state: () => QUIET,
    })
    let n = 0
    const calls = createDeviceHookCalls({ ready: () => true, devices: () => link.port, newId: () => `p${++n}` })
    expect(await calls.onInbox({ sessionId: 's1' }, new AbortController().signal)).toEqual({ text: 'run the tests' })
    expect(f.port.inboxPoll).toHaveBeenLastCalledWith({ pollId: 'p1', sessionId: 's1' })

    f.port.inboxPoll.mockImplementationOnce(() => new Promise<{ text?: string }>(() => {}))
    const client = new AbortController()
    const left = calls.onInbox({ sessionId: 's1' }, client.signal)
    client.abort()
    expect(await left).toBe('off')
    expect(f.calls).toEqual([['inboxGone', ['p2']]])
  })

  // The core keeps its own copy of the cap (it imports nothing from cable/). Below the hosts' MAX_TEXT, it would answer
  // {} to words the devices' inbox already counted taken, and the mod would drop them with no word to anyone.
  it('is the longest text every host path takes, answered whole through the core\'s bound', async () => {
    const f = setup()
    const asker = { local: true, owner: true }
    const link = createDevicesLink({
      core: {} as CoreApi,
      notify: () => true,
      call: async (type, payload) => f.options().requests[type](payload, asker),
      state: () => QUIET,
    })
    const calls = createDeviceHookCalls({ ready: () => true, devices: () => link.port, newId: () => 'p1' })
    const longest = 'x'.repeat(MAX_TEXT)
    f.port.inboxPoll.mockResolvedValueOnce({ text: longest })
    expect(await calls.onInbox({ sessionId: 's1' }, new AbortController().signal)).toEqual({ text: longest })
  })
})
