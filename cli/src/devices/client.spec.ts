import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadOrCreateHookCredential } from '../lib/hookAuth.js'
import type { NotifyMode } from '../cable/notifyMode.js'
import { DEVICES_USAGE, devicesCommand, deviceRequest, runDialWatch, type DevicesClientDeps, type DialWatchDeps } from './client.js'
import { devicesListenerPath } from './listenerPath.js'

// A folder too long for a socket now has one under the home folder: only a home too long as well is left on the port.
beforeEach(() => { vi.stubEnv('HOME', `/${'h'.repeat(120)}`) })
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers() })

const snapshot = (brightness = 80) => ({ status: { devices: [{ id: 'usb', attached: true, settings: { brightness } }] } })
function fixture() {
  const request = vi.fn(async (_id: string, _type: string, _payload?: Record<string, unknown>) => snapshot() as Record<string, unknown>)
  const deps: DevicesClientDeps = {
    port: 18473, machineId: async () => 'local', connect: () => { throw new Error('No real sockets') }, request,
    fetch: vi.fn(async () => new Response(JSON.stringify({ data: { machines: [
      { machineId: 'local', name: 'Studio', status: 'running' },
      { machineId: 'remote', name: 'Office', status: 'running' },
      { machineId: 'offline', name: 'Workshop', status: 'offline' },
      { machineId: 'shared', isShared: true, status: 'running' },
    ] } }))) as typeof fetch,
    delay: async () => {},
  }
  return { deps, request }
}

describe('Devices DSH commands', () => {
  it('lists owned hosts, keeps offline presence, and reports unreachable hosts without inventing devices', async () => {
    const { deps, request } = fixture()
    request.mockRejectedValueOnce(new Error('unavailable'))
    const result = await devicesCommand(['list', '--json'], deps)
    expect(result.hosts).toMatchObject([
      { machineId: 'local', available: false, error: 'unavailable' },
      { machineId: 'remote', available: true, status: { devices: [{ id: 'usb' }] } },
      { machineId: 'offline', online: false, available: false },
    ])
    expect(request.mock.calls.map(call => call[0])).toEqual(['local', 'remote'])
  })
  it('targets only the selected host and waits for firmware confirmation', async () => {
    const { deps, request } = fixture()
    request.mockResolvedValueOnce({ ok: true, ...snapshot() }).mockResolvedValueOnce(snapshot(35))
    expect(await devicesCommand(['set', '--machine', 'remote', '--device', 'usb', '--patch', '{"brightness":35}'], deps))
      .toMatchObject({ confirmed: true, machineId: 'remote', id: 'usb', settings: { brightness: 35 } })
    expect(request.mock.calls).toEqual([
      ['remote', 'harness_device_settings', { id: 'usb', patch: { brightness: 35 } }],
      ['remote', 'harness_devices_list'],
    ])
  })
  it('does not turn acceptance into confirmation and never writes offline or shared hosts', async () => {
    const { deps, request } = fixture()
    request.mockResolvedValueOnce({ ok: true, ...snapshot() })
    const args = ['set', '--machine', 'remote', '--device', 'usb', '--patch', '{"brightness":35}']
    expect(await devicesCommand(args, deps)).toMatchObject({ accepted: true, confirmed: false })
    request.mockClear()
    for (const id of ['offline', 'shared', 'unknown']) {
      await expect(devicesCommand([...args.slice(0, 2), id, ...args.slice(3)], deps)).rejects.toThrow()
    }
    await expect(devicesCommand(['set', '--machine', 'remote', '--device', 'usb', '--patch', '{"face":466}'], deps)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
  it('waits for host selection, correlates the reply, and closes the tool socket', async () => {
    const socket = Object.assign(new EventEmitter(), { send: vi.fn(), close: vi.fn() })
    const { deps } = fixture()
    deps.connect = () => socket
    const reply = deviceRequest(deps, 'remote', 'harness_devices_list')
    socket.emit('open')
    expect(JSON.parse(socket.send.mock.calls[0]![0])).toMatchObject({ type: 'machine_select', payload: { machineId: 'remote', tool: true, localProtocolVersion: 1 } })
    socket.emit('message', JSON.stringify({ type: 'connected' }))
    const call = JSON.parse(socket.send.mock.calls[1]![0])
    socket.emit('message', JSON.stringify({ type: 'harness_devices_list_result', payload: { requestId: 'wrong', status: 'bad' } }))
    expect(socket.close).not.toHaveBeenCalled()
    socket.emit('message', JSON.stringify({ type: 'harness_devices_list_result', payload: { requestId: call.payload.requestId, ...snapshot() } }))
    expect(await reply).toEqual(snapshot())
    expect(socket.close).toHaveBeenCalledOnce()
  })
  it('shows the daemon this OS user\'s local credential on its loopback socket and fetches only where no socket can exist', async () => {
    const dataDir = join(mkdtempSync(join(tmpdir(), 'devices-cred-')), 'd'.repeat(100))
    mkdirSync(dataDir, { mode: 0o700 })
    try {
      const credential = loadOrCreateHookCredential(dataDir)
      const socket = Object.assign(new EventEmitter(), { send: vi.fn(), close: vi.fn() })
      const { deps } = fixture()
      const connect = vi.fn((_url: string, _headers?: Record<string, string>) => socket)
      Object.assign(deps, { dataDir, connect, request: undefined })
      const reply = deviceRequest(deps, 'remote', 'harness_devices_list')
      expect(connect).toHaveBeenCalledWith('ws://127.0.0.1:18473/api/local-ws', { 'X-Harness-Local': credential })
      socket.emit('close', 1000)
      await expect(reply).rejects.toThrow('The computer disconnected.')
      await devicesCommand(['list', '--json'], { ...deps, request: async () => snapshot() })
      const init = vi.mocked(deps.fetch!).mock.calls[0]![1] as RequestInit
      expect(init.headers).toMatchObject({ 'x-adapter-local': '1', 'X-Harness-Local': credential })
    } finally { rmSync(dataDir, { recursive: true, force: true }) }
  })
})

const NOT_RUNNING = 'Harness is not running on this computer. Run: harness start'
const CLOSED = 'The connection to Harness on this computer closed.'
const TOO_OLD = '{"error":"The Harness daemon on this computer is older than this command. Run: harness start --restart"}'
type Told = Parameters<NonNullable<DialWatchDeps['tell']>>[0]
type Asked = Parameters<NonNullable<DialWatchDeps['selects']>>[0]
function watch(over: Partial<DialWatchDeps> = {}, argv = ['--json']) {
  const socket = Object.assign(new EventEmitter(), { send: vi.fn(), close: vi.fn() })
  const stdin = Object.assign(new EventEmitter(), { resume: vi.fn(), pause: vi.fn() })
  const printed: string[] = [], errors: string[] = []
  const connect = vi.fn((_url: string, _headers?: Record<string, string>) => socket)
  // The devices listener, faked: no test reaches a socket of its own. It takes every message unless a test says otherwise.
  const tell = vi.fn(async (_message: Told) => true)
  // Its stream of selects, faked as one held open, so no test ends the stream of a watch Harness Device runs.
  const selects = vi.fn((_message: Asked, _chunk: (data: Buffer) => void, _signal: AbortSignal) => new Promise<boolean>(() => {}))
  const deps: DialWatchDeps = {
    port: 18473, machineId: async () => 'local', connect, stdin, tell, selects,
    print: line => { printed.push(line) }, printError: line => { errors.push(line) }, ...over,
  }
  const done = runDialWatch(argv, deps)
  return { done, socket, stdin, printed, errors, connect, tell: deps.tell! as typeof tell }
}
// machineId() is awaited before the socket opens: wait until it has.
async function opened(socket: EventEmitter) {
  await vi.waitFor(() => expect(socket.listenerCount('open')).toBe(1))
  socket.emit('open')
}
const connected = (socket: EventEmitter, features?: string[]) =>
  socket.emit('message', JSON.stringify({ type: 'connected', payload: { machineId: 'local', ...(features ? { features } : {}) } }))
const dial = (socket: EventEmitter, payload: unknown) => socket.emit('message', JSON.stringify({ type: 'dial_status', payload }))
// Only a stdin end may finish the run here: any earlier exit would have resolved it with another code.
async function stillRunning(run: ReturnType<typeof watch>) {
  run.stdin.emit('end')
  expect(await run.done).toBe(0)
}

describe('harness hardware watch', () => {
  it('exits 3 when no daemon runs', async () => {
    const run = watch({ machineId: async () => null })
    expect(await run.done).toBe(3)
    expect(run.connect).not.toHaveBeenCalled()
  })
  it('exits 3 when the daemon cannot be reached', async () => {
    expect(await watch({ connect: () => { throw new Error('ENOENT') } }).done).toBe(3)
    const errored = watch()
    await opened(errored.socket)
    errored.socket.emit('error', new Error('ECONNREFUSED'))
    expect(await errored.done).toBe(3)
    for (const code of [1006, 4403]) {
      const closed = watch()
      await opened(closed.socket)
      closed.socket.emit('close', code, '')
      expect(await closed.done).toBe(3)
    }
    const later = watch()
    await opened(later.socket)
    connected(later.socket, ['dial-watch'])
    later.socket.emit('close', 1000, '')
    expect(await later.done).toBe(3)
  })
  it('exits 3 when the daemon does not answer in 10 s', async () => {
    vi.useFakeTimers()
    try {
      const silent = watch()
      await opened(silent.socket)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await Promise.race([silent.done, 'waiting'])).toBe(3)
      expect(silent.socket.close).toHaveBeenCalled()
      const answered = watch()
      await opened(answered.socket)
      connected(answered.socket, ['dial-watch'])
      await vi.advanceTimersByTimeAsync(60_000)
      await stillRunning(answered)
    } finally { vi.useRealTimers() }
  })
  it('says on stderr what to do when it exits 3, and keeps stdout for status lines', async () => {
    const runs: [ReturnType<typeof watch>, string][] = []
    for (const over of [{ machineId: async () => null }, { machineId: async () => { throw new Error('EACCES') } }, { connect: () => { throw new Error('ENOENT') } }]) {
      runs.push([watch(over), NOT_RUNNING])
    }
    const refused = watch()
    await opened(refused.socket)
    refused.socket.emit('error', new Error('ECONNREFUSED'))
    runs.push([refused, NOT_RUNNING])
    const closed = watch()
    await opened(closed.socket)
    connected(closed.socket, ['dial-watch'])
    closed.socket.emit('close', 1006, '')
    runs.push([closed, CLOSED])
    for (const [run, line] of runs) {
      expect(await run.done).toBe(3)
      expect(run.errors).toEqual([line])
      expect(run.printed).toEqual([])
    }
    vi.useFakeTimers()
    try {
      const silent = watch()
      await opened(silent.socket)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(silent.errors).toEqual([CLOSED])
    } finally { vi.useRealTimers() }
    const stopped = watch()
    await opened(stopped.socket)
    stopped.stdin.emit('end')
    expect(await stopped.done).toBe(0)
    expect(stopped.errors).toEqual([])
  })
  it('asks for the dial as a tool', async () => {
    const run = watch()
    await opened(run.socket)
    expect(JSON.parse(run.socket.send.mock.calls[0]![0])).toEqual({
      type: 'machine_select', payload: { machineId: 'local', localProtocolVersion: 1, tool: true, watch: ['dial'] },
    })
    await stillRunning(run)
  })
  it('exits 4 on a daemon without dial-watch', async () => {
    for (const features of [['openclaw-local'], undefined]) {
      const run = watch()
      await opened(run.socket)
      connected(run.socket, features)
      expect(await run.done).toBe(4)
      expect(run.printed).toEqual([TOO_OLD])
      expect(run.socket.close).toHaveBeenCalled()
    }
  })
  it('prints one line each time the status changes', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: false, devices: [] })
    dial(run.socket, { attached: false, devices: [] })
    const usb = { attached: true, fw: '0.0.95', hw: 'cst816s', settings: { brightness: 80 }, devices: [{}] }
    dial(run.socket, usb)
    dial(run.socket, { ...usb, settings: { brightness: 20 } })
    dial(run.socket, { ...usb, updating: '0.0.96' })
    dial(run.socket, { attached: false, board: 'pro', problem: 'Not answering — unplug and replug' })
    expect(run.printed).toEqual([
      '{"attached":false}',
      '{"attached":true,"fw":"0.0.95","hw":"cst816s"}',
      '{"attached":true,"fw":"0.0.95","hw":"cst816s","updating":"0.0.96"}',
      '{"attached":false,"board":"pro","problem":"Not answering — unplug and replug"}',
    ])
    await stillRunning(run)
  })
  it('skips what is not a status', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    run.socket.emit('message', 'not json')
    run.socket.emit('message', JSON.stringify({ type: 'agents_list_result' }))
    dial(run.socket, 'attached')
    expect(run.printed).toEqual([])
    await stillRunning(run)
  })
  it('a status with an id and a boolean muted prints muted last', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true, id: 'usb-1', fw: '0.0.95', settings: { muted: false, brightness: 80 } })
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95","muted":false}'])
    await stillRunning(run)
  })
  it('only a change of muted prints again', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    const usb = { attached: true, id: 'usb-1', fw: '0.0.95', settings: { muted: false, brightness: 80 } }
    dial(run.socket, usb)
    dial(run.socket, { ...usb, settings: { muted: false, brightness: 20 } })
    dial(run.socket, { ...usb, settings: { muted: true, brightness: 20 } })
    expect(run.printed).toEqual([
      '{"attached":true,"fw":"0.0.95","muted":false}',
      '{"attached":true,"fw":"0.0.95","muted":true}',
    ])
    await stillRunning(run)
  })
  it('without an id, settings or a boolean muted the line is as before', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    const flat = { attached: true, fw: '0.0.95' }
    for (const payload of [
      { ...flat, settings: { muted: true } },
      { ...flat, id: '', settings: { muted: true } },
      { ...flat, id: 'usb-1' },
      { ...flat, id: 'usb-1', settings: null },
      { ...flat, id: 'usb-1', settings: { muted: 'no' } },
      { ...flat, id: 'usb-1', settings: { brightness: 80 } },
      { ...flat, devices: [{ id: 'usb-2', settings: { muted: true } }] },
    ]) dial(run.socket, payload)
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95"}'])
    await stillRunning(run)
  })
  it("an attached dial's line says the mode last", async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true, id: 'usb-1', fw: '0.0.95', settings: { muted: false }, notify: 'you' })
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95","muted":false,"notify":"you"}'])
    await stillRunning(run)
  })
  it('a change of mode alone prints again', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    const usb = { attached: true, id: 'usb-1', fw: '0.0.95', settings: { muted: false } }
    dial(run.socket, { ...usb, notify: 'you' })
    dial(run.socket, { ...usb, notify: 'full' })
    dial(run.socket, { ...usb, notify: 'full' })
    expect(run.printed).toEqual([
      '{"attached":true,"fw":"0.0.95","muted":false,"notify":"you"}',
      '{"attached":true,"fw":"0.0.95","muted":false,"notify":"full"}',
    ])
    await stillRunning(run)
  })
  it('any other notify, or no dial, leaves the line as before', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    const usb = { attached: true, id: 'usb-1', fw: '0.0.95', settings: { muted: false } }
    for (const notify of ['loud', 7, null]) dial(run.socket, { ...usb, notify })
    dial(run.socket, usb)
    dial(run.socket, { attached: false, notify: 'you' })
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95","muted":false}', '{"attached":false}'])
    await stillRunning(run)
  })
  it('a status with an id and a voiceLang prints it after muted, and the mode stays last', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true, id: 'usb-1', fw: '0.0.95', settings: { muted: false, voiceLang: 'vi' }, notify: 'you' })
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95","muted":false,"voiceLang":"vi","notify":"you"}'])
    await stillRunning(run)
  })
  it('a voiceLang prints without muted, and a code outside the seven that keeps the pattern prints too', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    for (const voiceLang of ['ja', 'pt', 'en-US']) dial(run.socket, { attached: true, id: 'usb-1', fw: '0.0.95', settings: { voiceLang } })
    expect(run.printed).toEqual([
      '{"attached":true,"fw":"0.0.95","voiceLang":"ja"}',
      '{"attached":true,"fw":"0.0.95","voiceLang":"pt"}',
      '{"attached":true,"fw":"0.0.95","voiceLang":"en-US"}',
    ])
    await stillRunning(run)
  })
  it('only a change of voiceLang prints again', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    const usb = { attached: true, id: 'usb-1', fw: '0.0.95' }
    dial(run.socket, { ...usb, settings: { muted: false, voiceLang: 'en', brightness: 80 } })
    dial(run.socket, { ...usb, settings: { muted: false, voiceLang: 'en', brightness: 20 } })
    dial(run.socket, { ...usb, settings: { muted: false, voiceLang: 'fr', brightness: 20 } })
    expect(run.printed).toEqual([
      '{"attached":true,"fw":"0.0.95","muted":false,"voiceLang":"en"}',
      '{"attached":true,"fw":"0.0.95","muted":false,"voiceLang":"fr"}',
    ])
    await stillRunning(run)
  })
  it('the watch line never carries screen', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true, id: 'usb-1', fw: '0.0.95', settings: { muted: false, voiceLang: 'vi', screen: 'inbox' }, notify: 'you' })
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95","muted":false,"voiceLang":"vi","notify":"you"}'])
    await stillRunning(run)
  })
  it('without an id, settings or a voiceLang on the pattern the line is as before', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    const flat = { attached: true, fw: '0.0.95' }
    dial(run.socket, flat)
    for (const payload of [
      { ...flat, settings: { voiceLang: 'vi' } },
      { ...flat, id: '', settings: { voiceLang: 'vi' } },
      { ...flat, id: 'usb-1' },
      { ...flat, id: 'usb-1', settings: null },
      ...[7, null, 'EN', 'english', 'vi\n', 'vi"}', '', 'en-us', 'en-USA', 'x'.repeat(200)]
        .map(voiceLang => ({ ...flat, id: 'usb-1', settings: { voiceLang } })),
      { ...flat, devices: [{ id: 'usb-2', settings: { voiceLang: 'vi' } }] },
    ]) dial(run.socket, payload)
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95"}'])
    await stillRunning(run)
  })
  it('exits 0 when stdin closes', async () => {
    const after = watch()
    expect(after.stdin.resume).toHaveBeenCalled()
    await opened(after.socket)
    connected(after.socket, ['dial-watch'])
    after.stdin.emit('end')
    expect(await after.done).toBe(0)
    expect(after.socket.close).toHaveBeenCalled()
    const before = watch()
    await opened(before.socket)
    before.stdin.emit('close')
    expect(await before.done).toBe(0)
  })
  it('lets go of everything when it ends', async () => {
    const ends: ((run: ReturnType<typeof watch>) => void)[] = [
      run => run.stdin.emit('end'),
      run => run.socket.emit('close', 1000, ''),
      run => run.socket.emit('error', new Error('reset')),
      run => connected(run.socket, []),
    ]
    for (const end of ends) {
      const run = watch()
      await opened(run.socket)
      end(run)
      await run.done
      expect(run.socket.close).toHaveBeenCalled()
      expect(run.stdin.pause).toHaveBeenCalled()
    }
    const none = watch({ machineId: async () => null })
    await none.done
    expect(none.stdin.pause).toHaveBeenCalled()
  })
  it('anything else is its usage and exit 1', async () => {
    const run = watch({}, ['now'])
    expect(await run.done).toBe(1)
    expect(run.printed).toEqual([DEVICES_USAGE])
    expect(run.connect).not.toHaveBeenCalled()
  })
  it.each(['--help', '-h'])('%s after another word is its usage and exit 0, and watches nothing (#5974)', async (help) => {
    const run = watch({}, ['--json', help])
    expect(await run.done).toBe(0)
    expect(run.printed).toEqual([DEVICES_USAGE])
    expect(run.connect).not.toHaveBeenCalled()
  })
  it('--json is accepted and not needed', async () => {
    const run = watch({}, [])
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true, fw: '0.0.95' })
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95"}'])
    await stillRunning(run)
  })
  it('the usage names watch', () => {
    expect(DEVICES_USAGE).toContain('watch [--json]')
    expect(DEVICES_USAGE).toContain("one line each time this computer's dial changes")
  })
})

// What the Harness Device app writes on the watch's stdin, one line each time the app in front changes.
const frontLine = (value: string) => `${JSON.stringify({ front: value })}\n`
const front = (run: ReturnType<typeof watch>, value: string) => run.stdin.emit('data', frontLine(value))
const told = (run: ReturnType<typeof watch>) => run.tell.mock.calls.map(([message]) => message)
const apps = (run: ReturnType<typeof watch>) => told(run).map(message => 'app' in message ? message.app : undefined)
const coreFrames = (run: ReturnType<typeof watch>) => run.socket.send.mock.calls.map(([data]) => JSON.parse(data).type)
// The pause the watch makes after each tell (client.ts): a change that comes in it is told as it ends.
const TELL_GAP_MS = 100
// One turn of the event loop, then the pause: every tell already answered has been seen by the watch, and what came
// since is told.
const turn = async () => {
  await new Promise(resolve => setImmediate(resolve))
  await vi.advanceTimersByTimeAsync(TELL_GAP_MS)
}
/** A devices listener that answers only when the test says, one tell at a time. */
function heldListener() {
  const answers: ((taken: boolean) => void)[] = []
  const tell = vi.fn((_message: Told) => new Promise<boolean>(resolve => { answers.push(resolve) }))
  return { tell, answer: async (taken: boolean) => { answers.shift()!(taken); await turn() } }
}

describe('harness hardware watch: the app in front', () => {
  // The event loop's turns stay real: only the watch's own timers are the test's.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  it('a front line is told to the devices listener as an app id', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    front(run, 'com.mitchellh.ghostty')
    await turn()
    expect(told(run)).toEqual([{ type: 'front', app: 'ghostty' }])
    front(run, 'Code.exe')
    await turn()
    expect(told(run)).toEqual([{ type: 'front', app: 'ghostty' }, { type: 'front', app: 'vscode' }])
    await stillRunning(run)
  })
  it('an unknown app is told as none', async () => {
    const run = watch()
    front(run, 'com.apple.Safari')
    await turn()
    expect(told(run)).toEqual([{ type: 'front', app: 'none' }])
    await stillRunning(run)
  })
  it('the raw value is never sent or printed', async () => {
    const raw = /mitchellh|code\.exe|safari/i
    // A listener that refuses none, so a tell that fails is read too.
    const tell = vi.fn(async (message: Told) => message.type !== 'front' || message.app !== 'none')
    const run = watch({ tell })
    front(run, 'com.mitchellh.ghostty')
    await opened(run.socket)
    connected(run.socket, ['openclaw-local', 'dial-watch'])
    front(run, 'Code.exe')
    await turn()
    front(run, 'com.apple.Safari')
    await turn()
    run.stdin.emit('data', 'com.mitchellh.ghostty\n')
    run.stdin.emit('data', `{"front":"Code.exe","pad":"${'x'.repeat(2000)}"}\n`)
    dial(run.socket, { attached: true, fw: '0.0.95' })
    await turn()
    run.socket.emit('close', 1006, '')
    expect(await run.done).toBe(3)
    const out = [...tell.mock.calls.map(([message]) => JSON.stringify(message)), ...run.socket.send.mock.calls.map(([data]) => String(data)), ...run.printed, ...run.errors]
    expect(out.filter(line => raw.test(line))).toEqual([])
    expect(apps(run)).toEqual(['ghostty', 'vscode', 'none', 'none'])
  })
  it("nothing of the app in front goes on the core's socket", async () => {
    const run = watch()
    front(run, 'com.mitchellh.ghostty')
    await turn()
    await opened(run.socket)
    // A daemon that still names the old door is sent nothing through it.
    connected(run.socket, ['openclaw-local', 'dial-watch', 'dial-front'])
    front(run, 'Code.exe')
    dial(run.socket, { attached: true })
    await turn()
    expect(apps(run)).toEqual(['ghostty', 'vscode', 'vscode'])
    expect(coreFrames(run)).toEqual(['machine_select'])
    await stillRunning(run)
  })
  it('the same app twice is told once; Safari then Finder is one none', async () => {
    const run = watch()
    for (const value of ['com.mitchellh.ghostty', 'ghostty', 'com.apple.Safari', 'com.apple.finder', 'com.mitchellh.ghostty']) {
      front(run, value)
      await turn()
    }
    expect(apps(run)).toEqual(['ghostty', 'none', 'ghostty'])
    await stillRunning(run)
  })
  it('a front line is told at once, before the daemon has answered', async () => {
    const waiting = watch({ machineId: () => new Promise(() => {}) })
    front(waiting, 'com.mitchellh.ghostty')
    expect(told(waiting)).toEqual([{ type: 'front', app: 'ghostty' }])
    await stillRunning(waiting)
    const unanswered = watch()
    await opened(unanswered.socket)
    front(unanswered, 'Code.exe')
    expect(told(unanswered)).toEqual([{ type: 'front', app: 'vscode' }])
    await stillRunning(unanswered)
  })
  it('with no listener the line is ignored, and the next change is told', async () => {
    const answers = [false, true]
    const tell = vi.fn(async (_message: Told) => answers.shift() ?? true)
    const run = watch({ tell })
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    front(run, 'com.mitchellh.ghostty')
    await turn()
    // Not taken, and not tried again by itself.
    expect(apps(run)).toEqual(['ghostty'])
    front(run, 'Code.exe')
    await turn()
    front(run, 'com.mitchellh.ghostty')
    await turn()
    expect(apps(run)).toEqual(['ghostty', 'vscode', 'ghostty'])
    expect(run.printed).toEqual([])
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('when dial_status says attached the current app is told again, also one the listener took before; with no front line read yet nothing is told', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true })
    await turn()
    expect(told(run)).toEqual([])
    front(run, 'com.mitchellh.ghostty')
    await turn()
    expect(apps(run)).toEqual(['ghostty'])
    // Gone: nothing for the devices.
    dial(run.socket, { attached: false })
    await turn()
    expect(apps(run)).toEqual(['ghostty'])
    dial(run.socket, { attached: true, fw: '0.0.95' })
    await turn()
    expect(apps(run)).toEqual(['ghostty', 'ghostty'])
    await stillRunning(run)
    // The first status says attached.
    const first = watch()
    front(first, 'Code.exe')
    await turn()
    await opened(first.socket)
    connected(first.socket, ['dial-watch'])
    dial(first.socket, { attached: true })
    await turn()
    expect(apps(first)).toEqual(['vscode', 'vscode'])
    await stillRunning(first)
    // The dial attaches while the same app is being told, perhaps before the devices listen: it is told again after.
    const held = heldListener()
    const during = watch({ tell: held.tell })
    await opened(during.socket)
    connected(during.socket, ['dial-watch'])
    front(during, 'com.mitchellh.ghostty')
    dial(during.socket, { attached: true })
    expect(apps(during)).toEqual(['ghostty'])
    await held.answer(false)
    expect(apps(during)).toEqual(['ghostty', 'ghostty'])
    await held.answer(true)
    expect(apps(during)).toEqual(['ghostty', 'ghostty'])
    during.stdin.emit('end')
    await held.answer(true)
    expect(await during.done).toBe(0)
  })
  it('the same attached status again (a new devices process) tells the app in front again', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    front(run, 'com.mitchellh.ghostty')
    dial(run.socket, { attached: true, fw: '0.0.95' })
    await turn()
    expect(apps(run)).toEqual(['ghostty', 'ghostty'])
    // The devices process restarted under a dial still attached: the core kept its status, and the new one's reads the same.
    dial(run.socket, { attached: true, fw: '0.0.95' })
    await turn()
    expect(apps(run)).toEqual(['ghostty', 'ghostty', 'ghostty'])
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95"}'])
    await stillRunning(run)
  })
  it('two changes while a tell is under way: the newest is told when it ends, the one between is skipped', async () => {
    const held = heldListener()
    const run = watch({ tell: held.tell })
    front(run, 'com.mitchellh.ghostty')
    front(run, 'Code.exe')
    front(run, 'cursor')
    expect(apps(run)).toEqual(['ghostty'])
    await held.answer(true)
    expect(apps(run)).toEqual(['ghostty', 'cursor'])
    // Away and back to the app being told: the listener has it when the tell ends.
    front(run, 'Code.exe')
    front(run, 'cursor')
    await held.answer(true)
    expect(apps(run)).toEqual(['ghostty', 'cursor'])
    run.stdin.emit('end')
    await held.answer(true)
    expect(await run.done).toBe(0)
  })
  it('a change every 10 ms against a listener of ten a second: told at most once each 100 ms, and the newest last', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const sent: number[] = [], taken: Array<{ app: string; at: number }> = []
    // The listener's rate on one connection: ten in any second.
    const tell = vi.fn(async (message: Told) => {
      const app = 'app' in message ? message.app : ''
      const at = Date.now()
      sent.push(at)
      if (taken.length >= 10 && at - taken.at(-10)!.at < 1_000) return false
      taken.push({ app, at })
      return true
    })
    const run = watch({ tell })
    for (let i = 0; i < 12; i++) {
      front(run, ['com.mitchellh.ghostty', 'Code.exe', 'cursor'][i % 3]!)
      await vi.advanceTimersByTimeAsync(10)
    }
    await vi.advanceTimersByTimeAsync(1_000)
    expect(taken.at(-1)!.app).toBe('cursor')
    expect(sent.slice(1).map((at, i) => at - sent[i]!).every(gap => gap >= 100)).toBe(true)
    // Nothing more once the newest is told: one timer, no retry.
    const tells = tell.mock.calls.length
    await vi.advanceTimersByTimeAsync(1_000)
    expect(tell.mock.calls.length).toBe(tells)
    await stillRunning(run)
  })
  it('after stdin closes only none is told, once the tell under way has ended', async () => {
    const held = heldListener()
    const run = watch({ tell: held.tell })
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    front(run, 'com.mitchellh.ghostty')
    front(run, 'Code.exe')
    run.stdin.emit('end')
    run.stdin.emit('close')
    expect(apps(run)).toEqual(['ghostty'])
    await held.answer(true)
    expect(apps(run)).toEqual(['ghostty', 'none'])
    await held.answer(true)
    expect(await run.done).toBe(0)
    front(run, 'cursor')
    dial(run.socket, { attached: true })
    await turn()
    expect(apps(run)).toEqual(['ghostty', 'none'])
  })
  it('a tell answered after stdin closed leaves no timer', async () => {
    const held = heldListener()
    const run = watch({ tell: held.tell })
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    front(run, 'com.mitchellh.ghostty')
    run.stdin.emit('end')
    await held.answer(true)
    await held.answer(true)
    expect(await run.done).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('stdin ending after an app in front tells none once, then exits: the devices stop following an app the Device app no longer sees', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    front(run, 'com.mitchellh.ghostty')
    await turn()
    run.stdin.emit('end')
    run.stdin.emit('close')
    expect(await run.done).toBe(0)
    await turn()
    expect(told(run)).toEqual([{ type: 'front', app: 'ghostty' }, { type: 'front', app: 'none' }])
  })
  it('stdin ending with no app in front ever told tells nothing', async () => {
    const quiet = watch()
    await opened(quiet.socket)
    connected(quiet.socket, ['dial-watch'])
    quiet.stdin.emit('end')
    expect(await quiet.done).toBe(0)
    expect(told(quiet)).toEqual([])
    // Only unlisted apps in front: the devices already have none.
    const unlisted = watch()
    front(unlisted, 'com.apple.Safari')
    await turn()
    unlisted.stdin.emit('end')
    expect(await unlisted.done).toBe(0)
    expect(apps(unlisted)).toEqual(['none'])
  })
  it('a tell under way that outlasts the 2 s holds the exit no longer, and no none follows it after the exit', async () => {
    const held = heldListener()
    const run = watch({ tell: held.tell })
    front(run, 'com.mitchellh.ghostty')
    run.stdin.emit('end')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await run.done).toBe(0)
    await held.answer(true)
    expect(apps(run)).toEqual(['ghostty'])
  })
  it('a listener that never answers the none holds the exit 2 s at most, and the none is not tried again', async () => {
    const held = heldListener()
    const run = watch({ tell: held.tell })
    front(run, 'com.mitchellh.ghostty')
    await held.answer(true)
    let exited = false
    void run.done.then(() => { exited = true })
    run.stdin.emit('end')
    expect(apps(run)).toEqual(['ghostty', 'none'])
    await vi.advanceTimersByTimeAsync(1_999)
    expect(exited).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(exited).toBe(true)
    expect(await run.done).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(apps(run)).toEqual(['ghostty', 'none'])
  })
  it('a line in two chunks is one line; a 2000-byte line and a line that is not JSON are dropped, and the next line still works', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    run.stdin.emit('data', '{"front":"com.mitch')
    run.stdin.emit('data', 'ellh.ghostty"}\n')
    await turn()
    expect(apps(run)).toEqual(['ghostty'])
    // Each would tell vscode if it were read.
    const long = `{"front":"Code.exe","pad":"${'x'.repeat(2000)}"}\n`
    run.stdin.emit('data', long)
    for (let at = 0; at < long.length; at += 500) run.stdin.emit('data', Buffer.from(long.slice(at, at + 500)))
    for (const line of ['Code.exe\n', '{"front":5}\n', '{}\n', 'null\n', '\n']) run.stdin.emit('data', line)
    await turn()
    expect(apps(run)).toEqual(['ghostty'])
    // 1024 bytes is the longest line read.
    const longest = `{"front":"Code.exe","pad":"${'x'.repeat(1024 - 29)}"}`
    expect(Buffer.byteLength(longest)).toBe(1024)
    const bytes = Buffer.from(`${longest}\n`)
    run.stdin.emit('data', bytes.subarray(0, 700))
    run.stdin.emit('data', bytes.subarray(700))
    await turn()
    expect(apps(run)).toEqual(['ghostty', 'vscode'])
    run.stdin.emit('data', `${frontLine('com.apple.Safari')}${frontLine('com.mitchellh.ghostty')}`)
    await turn()
    expect(apps(run)).toEqual(['ghostty', 'vscode', 'none', 'ghostty'])
    await stillRunning(run)
  })
  it('dial status lines print as before, and stdin closing still exits 0', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true, fw: '0.0.95' })
    front(run, 'com.mitchellh.ghostty')
    dial(run.socket, { attached: true, fw: '0.0.95' })
    dial(run.socket, { attached: false })
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95"}', '{"attached":false}'])
    expect(run.errors).toEqual([])
    run.stdin.emit('end')
    expect(await run.done).toBe(0)
    expect(run.socket.close).toHaveBeenCalled()
    expect(run.stdin.pause).toHaveBeenCalled()
  })
})

// What the Harness Device app writes on the watch's stdin each time the selected tab of a tab app in front changes.
const tabLine = (tab: unknown) => `${JSON.stringify({ tab })}\n`
const TAB = { app: 'terminal-app', tty: '/dev/ttys023' }
const SELECT = '{"select":{"app":"terminal-app","tty":"/dev/ttys023"}}'
const RAISE = '{"select":{"app":"terminal-app","tty":"/dev/ttys023","raise":true}}'
// A data folder with a listener path, so the watch opens its stream. Nothing in it is touched: the tells and the stream
// are the test's.
const LISTENING = '/tmp/hdw-none'
const TABS = { type: 'tabs' }
const STANDBY = { type: 'tabs', standby: true }
const REPLACED = 'tabs stream replaced'
/** The devices' stream of selects, faked: each open is held until the test ends it, saying whether it had opened. */
function tabStreams() {
  const opens: { message: Asked; chunk: (data: Buffer) => void; signal: AbortSignal; end: (hadOpened: boolean) => void }[] = []
  const selects = vi.fn((message: Asked, chunk: (data: Buffer) => void, signal: AbortSignal) =>
    new Promise<boolean>(end => { opens.push({ message, chunk, signal, end }) }))
  // Lines on the stream opened last, in one chunk.
  const send = (...lines: string[]) => opens.at(-1)!.chunk(Buffer.from(lines.map(line => `${line}\n`).join('')))
  return { selects, opens, send }
}
/** A watch the daemon has answered, its stream open, and [heard] the lines on its stdin before that. */
async function streaming(over: Partial<DialWatchDeps> = {}, heard = '') {
  const streams = tabStreams()
  const run = watch({ dataDir: LISTENING, selects: streams.selects, ...over })
  if (heard) run.stdin.emit('data', heard)
  await opened(run.socket)
  connected(run.socket, ['dial-watch'])
  return { run, ...streams }
}

describe('harness hardware watch: the selected tab', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  it('a tab line is told to the devices listener as a tab message', async () => {
    const { run } = await streaming()
    run.stdin.emit('data', tabLine(TAB))
    await turn()
    expect(told(run)).toEqual([{ type: 'tab', app: 'terminal-app', tty: '/dev/ttys023' }])
    // Each of the three apps, and only app and tty travel on.
    run.stdin.emit('data', tabLine({ app: 'iterm', tty: '/dev/ttys4', title: 'notes.md' }))
    await turn()
    run.stdin.emit('data', tabLine({ app: 'ghostty', tty: '/dev/ttys9999' }))
    await turn()
    expect(told(run)).toEqual([
      { type: 'tab', app: 'terminal-app', tty: '/dev/ttys023' },
      { type: 'tab', app: 'iterm', tty: '/dev/ttys4' },
      { type: 'tab', app: 'ghostty', tty: '/dev/ttys9999' },
    ])
    await stillRunning(run)
  })
  it('a bad app, a bad tty and a tab that is not an object are dropped, and the next line is told', async () => {
    const { run } = await streaming()
    for (const tab of [
      { app: 'vscode', tty: '/dev/ttys023' }, { app: 'Terminal', tty: '/dev/ttys023' }, { tty: '/dev/ttys023' },
      { app: 'terminal-app', tty: '/dev/ttys12345' }, { app: 'terminal-app', tty: '/dev/tty023' },
      { app: 'terminal-app', tty: '/dev/ttys023\n' }, { app: 'terminal-app' }, 'terminal-app', null, [TAB], 5,
    ]) run.stdin.emit('data', tabLine(tab))
    run.stdin.emit('data', '{"tab":{"app":"terminal-app","tty":"/dev/ttys023"}\n')
    await turn()
    expect(told(run)).toEqual([])
    run.stdin.emit('data', tabLine(TAB))
    await turn()
    expect(told(run)).toEqual([{ type: 'tab', ...TAB }])
    await stillRunning(run)
  })
  it('two tab lines while a tell is under way: the newest is told when it ends, the one between is skipped', async () => {
    const held = heldListener()
    const { run } = await streaming({ tell: held.tell })
    run.stdin.emit('data', tabLine(TAB))
    run.stdin.emit('data', tabLine({ app: 'iterm', tty: '/dev/ttys4' }))
    run.stdin.emit('data', tabLine({ app: 'ghostty', tty: '/dev/ttys5' }))
    expect(told(run)).toEqual([{ type: 'tab', ...TAB }])
    await held.answer(true)
    expect(told(run)).toEqual([{ type: 'tab', ...TAB }, { type: 'tab', app: 'ghostty', tty: '/dev/ttys5' }])
    // Not taken, and not tried again by itself.
    await held.answer(false)
    await turn()
    expect(told(run)).toHaveLength(2)
    await stillRunning(run)
  })
  it('a tab tell does not wait for a front tell under way', async () => {
    // A listener that never answers the app in front.
    const tell = vi.fn((message: Told) => message.type === 'front' ? new Promise<boolean>(() => {}) : Promise.resolve(true))
    const { run } = await streaming({ tell })
    front(run, 'com.mitchellh.ghostty')
    run.stdin.emit('data', tabLine({ app: 'ghostty', tty: '/dev/ttys5' }))
    expect(told(run)).toEqual([{ type: 'front', app: 'ghostty' }, { type: 'tab', app: 'ghostty', tty: '/dev/ttys5' }])
    await turn()
    run.stdin.emit('data', tabLine({ app: 'ghostty', tty: '/dev/ttys6' }))
    expect(told(run)).toEqual([
      { type: 'front', app: 'ghostty' }, { type: 'tab', app: 'ghostty', tty: '/dev/ttys5' }, { type: 'tab', app: 'ghostty', tty: '/dev/ttys6' },
    ])
    // The exit waits on the front tell under way 2 s at most, as before.
    run.stdin.emit('end')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await run.done).toBe(0)
  })
  it("nothing of a tab goes on the core's socket", async () => {
    const run = watch({ dataDir: LISTENING, selects: tabStreams().selects })
    run.stdin.emit('data', tabLine(TAB))
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true })
    run.stdin.emit('data', tabLine({ app: 'iterm', tty: '/dev/ttys4' }))
    await turn()
    expect(told(run)).toEqual([{ type: 'tab', ...TAB }, { type: 'tab', app: 'iterm', tty: '/dev/ttys4' }])
    expect(coreFrames(run)).toEqual(['machine_select'])
    const out = [...run.socket.send.mock.calls.map(([data]) => String(data)), ...run.printed, ...run.errors]
    expect(out.filter(line => line.includes('ttys'))).toEqual([])
    await stillRunning(run)
  })
  it('the stream opens after connected, and each line prints one select line', async () => {
    const streams = tabStreams()
    const run = watch({ dataDir: LISTENING, selects: streams.selects })
    await opened(run.socket)
    expect(streams.selects).not.toHaveBeenCalled()
    connected(run.socket, ['dial-watch'])
    expect(streams.selects).toHaveBeenCalledOnce()
    streams.send('{"app":"terminal-app","tty":"/dev/ttys023"}')
    expect(run.printed).toEqual([SELECT])
    // Two lines in one chunk are two selects; a line in two chunks is one.
    streams.send('{"app":"iterm","tty":"/dev/ttys4"}', '{"app":"ghostty","tty":"/dev/ttys5"}')
    streams.opens[0]!.chunk(Buffer.from('{"app":"terminal-app",'))
    streams.opens[0]!.chunk(Buffer.from('"tty":"/dev/ttys023"}\n'))
    expect(run.printed).toEqual([SELECT, '{"select":{"app":"iterm","tty":"/dev/ttys4"}}', '{"select":{"app":"ghostty","tty":"/dev/ttys5"}}', SELECT])
    await stillRunning(run)
    // A daemon without dial-watch: none is opened.
    const old = tabStreams()
    const older = watch({ dataDir: LISTENING, selects: old.selects })
    await opened(older.socket)
    connected(older.socket, ['openclaw-local'])
    expect(await older.done).toBe(4)
    expect(old.selects).not.toHaveBeenCalled()
  })
  it('a stream line with a bad app or tty, one that is not JSON and one over 96 bytes print nothing', async () => {
    const { run, send } = await streaming()
    const padded = (bytes: number) => {
      const start = '{"app":"terminal-app","tty":"/dev/ttys023","pad":"'
      return `${start}${'x'.repeat(bytes - start.length - 2)}"}`
    }
    expect(Buffer.byteLength(padded(97))).toBe(97)
    send('{"app":"Terminal","tty":"/dev/ttys023"}', '{"app":"terminal-app","tty":"/dev/tty023"}', '{"app":"terminal-app"}',
      '{"app":"terminal-app","tty":"/dev/ttys023"', 'null', '[]', '"terminal-app"', padded(97))
    expect(run.printed).toEqual([])
    // 96 bytes is the longest line read, and its other key is not printed.
    send(padded(96))
    expect(run.printed).toEqual([SELECT])
    await stillRunning(run)
  })
  it('a stream line with "raise":true prints the select with "raise":true, after app and tty', async () => {
    const { run, send } = await streaming()
    send('{"raise":true,"tty":"/dev/ttys023","app":"terminal-app"}')
    expect(run.printed).toEqual([RAISE])
    await stillRunning(run)
  })
  it('a line with no raise, or raise false, prints the select with no raise key; no other key is printed', async () => {
    const { run, send } = await streaming()
    send('{"app":"terminal-app","tty":"/dev/ttys023"}', '{"app":"terminal-app","tty":"/dev/ttys023","raise":false}',
      '{"app":"terminal-app","tty":"/dev/ttys023","title":"notes.md","cwd":"/Users/me"}')
    expect(run.printed).toEqual([SELECT, SELECT, SELECT])
    await stillRunning(run)
  })
  it('a raise that is not a boolean prints nothing ("true", 1, null, {}), and the next line is printed', async () => {
    const { run, send } = await streaming()
    for (const raise of ['"true"', '1', 'null', '{}', '0', '[]']) send(`{"app":"terminal-app","tty":"/dev/ttys023","raise":${raise}}`)
    expect(run.printed).toEqual([])
    send('{"app":"terminal-app","tty":"/dev/ttys023","raise":true}')
    expect(run.printed).toEqual([RAISE])
    await stillRunning(run)
  })
  it('a stream that ends is opened again after 1 s, 2 s, 4 s, then 30 s at most; one that had opened starts again from 1 s', async () => {
    const { run, selects, opens, send } = await streaming()
    // The stream open last ends, and the next is opened [ms] later, not sooner.
    const reopensAfter = async (hadOpened: boolean, ms: number) => {
      const calls = selects.mock.calls.length
      opens.at(-1)!.end(hadOpened)
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(selects).toHaveBeenCalledTimes(calls)
      await vi.advanceTimersByTimeAsync(1)
      expect(selects).toHaveBeenCalledTimes(calls + 1)
    }
    for (const ms of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) await reopensAfter(false, ms)
    await reopensAfter(true, 1_000)
    await reopensAfter(false, 2_000)
    // Each open reads lines of its own: the start of a line one stream ended on never joins the next one's.
    opens.at(-1)!.chunk(Buffer.from('{"app":"terminal-app","tty":"/dev/ttys023"'))
    await reopensAfter(true, 1_000)
    send('}')
    expect(run.printed).toEqual([])
    // A watch no other has replaced asks for a stream as it always has.
    for (const { message } of opens) expect(message).toStrictEqual(TABS)
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a stream that ends after {"replaced":true} says so once, and from then on asks only to stand by, on its usual wait', async () => {
    const { run, opens, send } = await streaming()
    expect(opens[0]!.message).toStrictEqual(TABS)
    send('{"replaced":true}')
    expect(run.printed).toEqual([])
    opens[0]!.end(true)
    await vi.advanceTimersByTimeAsync(999)
    expect(run.errors).toEqual([REPLACED])
    expect(opens).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    // A 409 while the newer watch holds the stream is a try like any that does not open: 2 s, then 4 s, and nothing said.
    for (const ms of [2_000, 4_000]) {
      opens.at(-1)!.end(false)
      await vi.advanceTimersByTimeAsync(ms)
    }
    expect(opens.map(({ message }) => message)).toStrictEqual([TABS, STANDBY, STANDBY, STANDBY])
    // The dial attaching opens it at once, standing by too.
    opens.at(-1)!.end(false)
    await vi.advanceTimersByTimeAsync(0)
    dial(run.socket, { attached: true })
    expect(opens.map(({ message }) => message)).toStrictEqual([TABS, STANDBY, STANDBY, STANDBY, STANDBY])
    expect(run.errors).toEqual([REPLACED])
    expect(run.printed).toEqual(['{"attached":true}'])
    await stillRunning(run)
  })
  it('a standby stream that opens is its own again: one that ends any other way is followed by a normal one, and a replace is said again', async () => {
    const { run, opens, send } = await streaming()
    send('{"replaced":true}')
    opens[0]!.end(true)
    await vi.advanceTimersByTimeAsync(1_000)
    // The newer watch's stream had ended: the standby one opens, carries selects, and ends as any stream may.
    expect(opens[1]!.message).toStrictEqual(STANDBY)
    send('{"app":"terminal-app","tty":"/dev/ttys023"}')
    expect(run.printed).toEqual([SELECT])
    opens[1]!.end(true)
    await vi.advanceTimersByTimeAsync(1_000)
    opens[2]!.end(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(opens.map(({ message }) => message)).toStrictEqual([TABS, STANDBY, TABS, TABS])
    expect(run.errors).toEqual([REPLACED])
    // Its own stream replaced again: said again, and it stands by again.
    send('{"replaced":true}')
    opens[3]!.end(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.errors).toEqual([REPLACED, REPLACED])
    expect(opens[4]!.message).toStrictEqual(STANDBY)
    await stillRunning(run)
  })
  it('the dial attaching opens it at once, and opens no second one', async () => {
    const { run, selects, opens } = await streaming()
    // Opening: the dial attaching opens no second one.
    dial(run.socket, { attached: true })
    expect(selects).toHaveBeenCalledOnce()
    opens[0]!.end(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(selects).toHaveBeenCalledTimes(2)
    // The next try would wait 2 s: the dial attaching opens it at once.
    opens[1]!.end(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(selects).toHaveBeenCalledTimes(2)
    dial(run.socket, { attached: true, fw: '0.0.95' })
    expect(selects).toHaveBeenCalledTimes(3)
    // The wait it replaced opens nothing, and a dial gone and attached again opens no second one.
    await vi.advanceTimersByTimeAsync(5_000)
    dial(run.socket, { attached: false })
    dial(run.socket, { attached: true, fw: '0.0.95' })
    expect(selects).toHaveBeenCalledTimes(3)
    // The wait starts again from 1 s.
    opens[2]!.end(false)
    await vi.advanceTimersByTimeAsync(999)
    expect(selects).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(selects).toHaveBeenCalledTimes(4)
    await stillRunning(run)
  })
  it('with no listener path no stream is opened or retried', async () => {
    // A data folder and a home (stubbed above) both too long for a socket: the devices have no listener to reach.
    const dataDir = `/${'d'.repeat(120)}`
    expect(devicesListenerPath(dataDir)).toBeNull()
    const { run, selects } = await streaming({ dataDir })
    dial(run.socket, { attached: true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(selects).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    await stillRunning(run)
  })
  it('on Windows, where there is no socket and the devices\' record may appear at any time, the stream opens and is retried as on Unix', async () => {
    // The folder of the test above, with no socket path here either: on Windows the devices' pipe is found by its record.
    const dataDir = `/${'d'.repeat(120)}`
    expect(devicesListenerPath(dataDir, 'win32')).toBeNull()
    const { run, selects, opens } = await streaming({ dataDir, platform: 'win32' })
    expect(selects).toHaveBeenCalledOnce()
    for (const [at, ms] of [1_000, 2_000, 4_000].entries()) {
      opens.at(-1)!.end(false)
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(selects).toHaveBeenCalledTimes(at + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(selects).toHaveBeenCalledTimes(at + 2)
    }
    for (const { message } of opens) expect(message).toStrictEqual(TABS)
    await stillRunning(run)
  })
  it('stdin closing ends the stream and leaves no timer', async () => {
    const { run, opens } = await streaming()
    // A tab told, and its gap under way.
    run.stdin.emit('data', tabLine(TAB))
    await new Promise(resolve => setImmediate(resolve))
    run.stdin.emit('end')
    expect(await run.done).toBe(0)
    expect(opens[0]!.signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    // Waiting to open again when the daemon goes: the wait is cleared.
    const waiting = await streaming()
    waiting.opens[0]!.end(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    waiting.run.socket.emit('close', 1006, '')
    expect(await waiting.run.done).toBe(3)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(waiting.selects).toHaveBeenCalledOnce()
    // Open when the daemon goes: it is let go.
    const open = await streaming()
    open.run.socket.emit('close', 1006, '')
    expect(await open.run.done).toBe(3)
    expect(open.opens[0]!.signal.aborted).toBe(true)
  })
  it('a select line does not hold back the next status line', async () => {
    const { run, send } = await streaming()
    dial(run.socket, { attached: true, fw: '0.0.95' })
    send('{"app":"terminal-app","tty":"/dev/ttys023"}')
    // A select is no status: the same status again prints nothing, and the next change prints at once.
    dial(run.socket, { attached: true, fw: '0.0.95' })
    dial(run.socket, { attached: false })
    expect(run.printed).toEqual(['{"attached":true,"fw":"0.0.95"}', SELECT, '{"attached":false}'])
    await stillRunning(run)
  })
})

// Typing lines as the devices write them on the tabs stream (cable/hosts/tabsLines.ts), and the answer Harness Device
// writes on the watch's stdin for each.
const WRITE_ID = '0123456789abcdef'
const ENTER_ID = 'fedcba9876543210'
const WRITE = JSON.stringify({ write: { id: WRITE_ID, app: 'ghostty', tty: '/dev/ttys004', text: 'run the tests' } })
const ENTER = JSON.stringify({ enter: { id: ENTER_ID, app: 'ghostty', tty: '/dev/ttys005' } })
const wroteLine = (wrote: unknown) => `${JSON.stringify({ wrote })}\n`
/** The line Harness Device writes first on every watch's stdin: it answers each write and enter line. */
const WRITES_LINE = '{"writes":true}\n'
/** The stream as a watch told that opens it, and the same standing by. */
const WRITING = { type: 'tabs', writes: true }
const WRITING_STANDBY = { type: 'tabs', standby: true, writes: true }
/** A watch on macOS as Harness Device starts it: told writes first, the daemon answered and its stream open. */
const writing = (over: Partial<DialWatchDeps> = {}) => streaming({ platform: 'darwin', ...over }, WRITES_LINE)

describe('harness hardware watch: spoken words', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  it('on macOS a watch told writes opens its stream saying writes, and so does one that stands by', async () => {
    const { run, opens, send } = await writing()
    expect(opens[0]!.message).toStrictEqual(WRITING)
    send('{"replaced":true}')
    opens[0]!.end(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(opens.map(({ message }) => message)).toStrictEqual([WRITING, WRITING_STANDBY])
    await stillRunning(run)
  })
  // PM decision 3 (2026-11-25): Harness Device 0.1.x drops write and enter lines unanswered, and writes no writes line.
  it('a watch never told writes opens its stream as before and prints no write or enter line, a select still', async () => {
    const { run, opens, send } = await streaming({ platform: 'darwin' })
    expect(opens[0]!.message).toStrictEqual(TABS)
    send(WRITE, ENTER, '{"app":"terminal-app","tty":"/dev/ttys023"}')
    expect(run.printed).toEqual([SELECT])
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('told writes once its stream is open, the watch lets that stream go and opens it again saying writes, once', async () => {
    const { run, opens, send } = await streaming({ platform: 'darwin' })
    expect(opens[0]!.message).toStrictEqual(TABS)
    run.stdin.emit('data', WRITES_LINE)
    expect(opens[0]!.signal.aborted).toBe(true)
    opens[0]!.end(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(opens.map(({ message }) => message)).toStrictEqual([TABS, WRITING])
    // Told again: the stream already says it, and is kept.
    run.stdin.emit('data', WRITES_LINE)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(opens).toHaveLength(2)
    expect(opens[1]!.signal.aborted).toBe(false)
    send(WRITE)
    expect(run.printed).toEqual([WRITE])
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a writes line that is not exactly {"writes":true} changes nothing', async () => {
    const { run, opens, send } = await streaming({ platform: 'darwin' })
    for (const line of [{ writes: false }, { writes: 'true' }, { writes: 1 }, { writes: null }, { writes: true, x: 1 }]) {
      run.stdin.emit('data', `${JSON.stringify(line)}\n`)
    }
    send(WRITE)
    expect(opens.map(({ message, signal }) => [message, signal.aborted])).toStrictEqual([[TABS, false]])
    expect(run.printed).toEqual([])
    await stillRunning(run)
  })
  // A watch of a CLI older than this line ignores it: Harness Device writes it to every watch, whatever its version.
  it('a stdin line the watch does not take, as {"writes":true} is off macOS, is told nothing and printed nowhere, and the next line is told', async () => {
    const { run, opens } = await streaming({ platform: 'linux' }, `${WRITES_LINE}{"else":true}\n`)
    run.stdin.emit('data', tabLine(TAB))
    await turn()
    expect(told(run)).toEqual([{ type: 'tab', ...TAB }])
    expect(opens.map(({ message, signal }) => [message, signal.aborted])).toStrictEqual([[TABS, false]])
    expect([run.printed, run.errors]).toEqual([[], []])
    await stillRunning(run)
  })
  it('on macOS a write line and an enter line print exactly as sent', async () => {
    const { run, send } = await writing()
    send(WRITE, ENTER)
    expect(run.printed).toEqual([WRITE, ENTER])
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a write line of 64 KiB with its newline prints, one a byte longer prints nothing, and the next line prints', async () => {
    const { run, send } = await writing()
    // The longest text, 20,000 three-byte letters; spaces after the JSON, which it allows, make the line as long as asked.
    const longest = JSON.stringify({ write: { id: WRITE_ID, app: 'ghostty', tty: '/dev/ttys004', text: '中'.repeat(20_000) } })
    const padded = (bytes: number) => `${longest}${' '.repeat(bytes - Buffer.byteLength(longest))}`
    send(padded(65_536))
    send(ENTER)
    expect(run.printed).toEqual([ENTER])
    send(padded(65_535))
    expect(run.printed).toEqual([ENTER, longest])
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a select keeps its own 96 bytes: a longer one prints nothing, and a select prints as before', async () => {
    const { run, send } = await writing()
    send(`{"app":"terminal-app","tty":"/dev/ttys023","pad":"${'x'.repeat(46)}"}`, `{"app":"iterm","tty":"/dev/ttys4","pad":"${'x'.repeat(1_000)}"}`)
    expect(run.printed).toEqual([])
    send('{"app":"terminal-app","tty":"/dev/ttys023"}')
    expect(run.printed).toEqual([SELECT])
    await stillRunning(run)
  })
  for (const platform of ['linux', 'win32'] as const) {
    it(`on ${platform} a watch told writes opens its stream as before, write and enter lines print nothing, and a select still prints`, async () => {
      const { run, opens, send } = await writing({ platform })
      expect(opens.map(({ message }) => message)).toStrictEqual([TABS])
      send(WRITE, ENTER, '{"app":"terminal-app","tty":"/dev/ttys023"}')
      expect(run.printed).toEqual([SELECT])
      expect(run.errors).toEqual([])
      await stillRunning(run)
    })
  }
  it('a line with Terminal.app, iTerm2, another tty, a short id, no text, a newline, a lone surrogate or another key prints nothing', async () => {
    const { run, send } = await writing()
    const write = { id: WRITE_ID, app: 'ghostty', tty: '/dev/ttys004', text: 'run the tests' }
    const enter = { id: ENTER_ID, app: 'ghostty', tty: '/dev/ttys005' }
    for (const line of [
      { write: { ...write, app: 'terminal-app' } }, { enter: { ...enter, app: 'terminal-app' } },
      { write: { ...write, app: 'iterm' } }, { enter: { ...enter, app: 'iterm' } },
      { write: { ...write, tty: '/dev/pts/1' } }, { enter: { ...enter, tty: '/dev/pts/1' } },
      { write: { ...write, id: WRITE_ID.slice(1) } }, { enter: { ...enter, id: ENTER_ID.slice(1) } },
      { write: { ...write, text: '' } }, { write: { ...write, text: 'run\nthe tests' } },
      { write: { ...write, cwd: '/Users/me' } }, { enter: { ...enter, text: 'run the tests' } },
      { write, enter }, { write, raise: true },
    ]) send(JSON.stringify(line))
    // A lone surrogate is a JSON escape Harness Device cannot read into its text: the devices never send one (cleanWords).
    send(`{"write":{"id":"${WRITE_ID}","app":"ghostty","tty":"/dev/ttys004","text":"run \\ud800 tests"}}`)
    send(`{"write":{"id":"${WRITE_ID}","app":"ghostty","tty":"/dev/ttys004","text":"run \\udc00"}}`)
    expect(run.printed).toEqual([])
    send(WRITE)
    expect(run.printed).toEqual([WRITE])
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a wrote line is told at once, one tell each, in order, though the one before has no answer yet', async () => {
    const held = heldListener()
    const { run } = await streaming({ platform: 'darwin', tell: held.tell })
    run.stdin.emit('data', wroteLine({ id: WRITE_ID, ok: true }))
    expect(told(run)).toEqual([{ type: 'wrote', id: WRITE_ID, ok: true }])
    run.stdin.emit('data', `${wroteLine({ id: ENTER_ID, ok: false })}${wroteLine({ id: WRITE_ID, ok: true })}`)
    expect(told(run)).toEqual([
      { type: 'wrote', id: WRITE_ID, ok: true }, { type: 'wrote', id: ENTER_ID, ok: false }, { type: 'wrote', id: WRITE_ID, ok: true },
    ])
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a wrote line with another key, a bad id or an ok that is not a boolean is told nothing', async () => {
    const { run } = await streaming({ platform: 'darwin' })
    for (const wrote of [
      { id: WRITE_ID, ok: true, text: 'run the tests' }, { id: WRITE_ID }, { ok: true }, { id: WRITE_ID.slice(1), ok: true },
      { id: WRITE_ID.toUpperCase(), ok: true }, { id: `${WRITE_ID}0`, ok: true }, { id: WRITE_ID, ok: 'true' }, null, [WRITE_ID, true],
    ]) run.stdin.emit('data', wroteLine(wrote))
    run.stdin.emit('data', `${JSON.stringify({ wrote: { id: WRITE_ID, ok: true }, x: 1 })}\n`)
    await turn()
    expect(told(run)).toEqual([])
    expect(run.errors).toEqual([])
    run.stdin.emit('data', wroteLine({ id: WRITE_ID, ok: true }))
    expect(told(run)).toEqual([{ type: 'wrote', id: WRITE_ID, ok: true }])
    await stillRunning(run)
  })
})

// What the Harness Device app writes on the watch's stdin each time the title of ChatGPT's window in front changes.
const threadLine = (value: unknown) => `${JSON.stringify({ thread: value })}\n`

describe('harness hardware watch: the ChatGPT thread', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  it('a thread line is told to the devices listener as a thread message', async () => {
    const run = watch()
    run.stdin.emit('data', threadLine('Fix login'))
    await turn()
    expect(told(run)).toEqual([{ type: 'thread', title: 'Fix login' }])
    // The empty title too: it clears a report the devices hold.
    run.stdin.emit('data', threadLine(''))
    await turn()
    expect(told(run)).toEqual([{ type: 'thread', title: 'Fix login' }, { type: 'thread', title: '' }])
    await stillRunning(run)
  })
  it('a title out of rule, one that is not a string and a line with another key are dropped, and the next line is told', async () => {
    const run = watch()
    for (const value of ['a'.repeat(257), 'a\nb', 5, null]) run.stdin.emit('data', threadLine(value))
    run.stdin.emit('data', '{"thread":"x","pad":1}\n')
    await turn()
    expect(told(run)).toEqual([])
    run.stdin.emit('data', threadLine('Next'))
    await turn()
    expect(told(run)).toEqual([{ type: 'thread', title: 'Next' }])
    await stillRunning(run)
  })
  it('two thread lines while a tell is under way: the newest is told when it ends, the one between is skipped', async () => {
    const held = heldListener()
    const run = watch({ tell: held.tell })
    for (const title of ['One', 'Two', 'Three']) run.stdin.emit('data', threadLine(title))
    expect(told(run)).toEqual([{ type: 'thread', title: 'One' }])
    await held.answer(true)
    expect(told(run)).toEqual([{ type: 'thread', title: 'One' }, { type: 'thread', title: 'Three' }])
    // Not taken, and not tried again by itself.
    await held.answer(false)
    await turn()
    expect(told(run)).toHaveLength(2)
    await stillRunning(run)
  })
  it('a thread tell does not wait for a front or a tab tell under way', async () => {
    // A listener that never answers the app in front or the tab.
    const tell = vi.fn((message: Told) => message.type === 'thread' ? Promise.resolve(true) : new Promise<boolean>(() => {}))
    const run = watch({ tell })
    front(run, 'com.openai.codex')
    run.stdin.emit('data', tabLine({ app: 'ghostty', tty: '/dev/ttys5' }))
    run.stdin.emit('data', threadLine('Fix login'))
    const before = [{ type: 'front', app: 'codex' }, { type: 'tab', app: 'ghostty', tty: '/dev/ttys5' }, { type: 'thread', title: 'Fix login' }]
    expect(told(run)).toEqual(before)
    await turn()
    run.stdin.emit('data', threadLine('Next'))
    expect(told(run)).toEqual([...before, { type: 'thread', title: 'Next' }])
    // The exit waits on the front tell under way 2 s at most, as before.
    run.stdin.emit('end')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await run.done).toBe(0)
  })
  it("nothing of a thread goes on the core's socket, stdout or stderr", async () => {
    const run = watch()
    run.stdin.emit('data', threadLine('Secret plan'))
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true })
    // Taken or dropped, a title reaches the devices listener alone.
    run.stdin.emit('data', threadLine('Secret plan two'))
    run.stdin.emit('data', threadLine(`Secret ${'a'.repeat(300)}`))
    await turn()
    expect(told(run)).toEqual([{ type: 'thread', title: 'Secret plan' }, { type: 'thread', title: 'Secret plan two' }])
    expect(coreFrames(run)).toEqual(['machine_select'])
    const out = [...run.socket.send.mock.calls.map(([data]) => String(data)), ...run.printed, ...run.errors]
    expect(out.filter(line => line.includes('Secret'))).toEqual([])
    await stillRunning(run)
  })
  it('stdin closing with a thread tell waiting leaves no timer', async () => {
    const run = watch()
    run.stdin.emit('data', threadLine('One'))
    // Told, and its gap under way, with the next title waiting on it.
    await new Promise(resolve => setImmediate(resolve))
    run.stdin.emit('data', threadLine('Two'))
    run.stdin.emit('end')
    expect(await run.done).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(told(run)).toEqual([{ type: 'thread', title: 'One' }])
  })
})

describe("harness hardware watch: the computer's lock", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  const lock = (run: ReturnType<typeof watch>, locked: unknown, more = {}) =>
    run.stdin.emit('data', `${JSON.stringify({ locked, ...more })}\n`)
  /** Past the gap after a tell, which keeps to the listener's one a second. */
  const second = () => vi.advanceTimersByTimeAsync(1_000)
  const words = (run: ReturnType<typeof watch>) => told(run).map(({ type }) => type)

  it('a locked line is told to the devices listener as its bare lock or unlock, at once', async () => {
    const run = watch({ machineId: () => new Promise(() => {}) })
    lock(run, false)
    expect(told(run)).toEqual([{ type: 'unlock' }])
    await second()
    lock(run, true)
    expect(told(run)).toEqual([{ type: 'unlock' }, { type: 'lock' }])
    expect([...run.printed, ...run.errors]).toEqual([])
    await stillRunning(run)
  })
  it('a line that is not exactly one boolean locked is told nothing, and the next line is told', async () => {
    const run = watch()
    for (const bad of ['true', 1, null, {}]) lock(run, bad)
    lock(run, true, { front: 'ghostty' })
    lock(run, true, { pad: 1 })
    await second()
    expect(words(run).filter(type => type !== 'front')).toEqual([])
    lock(run, true)
    expect(words(run).filter(type => type !== 'front')).toEqual(['lock'])
    await stillRunning(run)
  })
  it('the same state again is told once', async () => {
    const run = watch()
    lock(run, true)
    await second()
    lock(run, true)
    await second()
    expect(words(run)).toEqual(['lock'])
    await stillRunning(run)
  })
  it('changes within a second: one tell a second, the newest last, the ones between skipped', async () => {
    const run = watch()
    lock(run, true)
    lock(run, false)
    lock(run, true)
    lock(run, false)
    await vi.advanceTimersByTimeAsync(999)
    expect(words(run)).toEqual(['lock'])
    await vi.advanceTimersByTimeAsync(1)
    expect(words(run)).toEqual(['lock', 'unlock'])
    await second()
    expect(words(run)).toEqual(['lock', 'unlock'])
    await stillRunning(run)
  })
  it('a tell not taken is tried once more, and a newer state goes in its place', async () => {
    const tell = vi.fn(async (_message: Told) => false)
    const run = watch({ tell })
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    lock(run, true)
    for (let i = 0; i < 5; i++) await second()
    expect(words(run)).toEqual(['lock', 'lock'])
    lock(run, false)
    lock(run, true)
    for (let i = 0; i < 5; i++) await second()
    expect(words(run)).toEqual(['lock', 'lock', 'unlock', 'lock', 'lock'])
    await stillRunning(run)
  })
  it('a tell with no answer may have been heard: the state before it is told again when it comes back', async () => {
    const answers = [true, false, false]
    const run = watch({ tell: vi.fn(async (_message: Told) => answers.shift() ?? true) })
    lock(run, true)
    await second()
    lock(run, false)
    await second()
    await second()
    lock(run, true)
    expect(words(run)).toEqual(['lock', 'unlock', 'unlock', 'lock'])
    await stillRunning(run)
  })
  it('a status that says attached (a new devices process) tells the state again; before any line it tells nothing', async () => {
    const run = watch()
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    dial(run.socket, { attached: true })
    await second()
    expect(told(run)).toEqual([])
    lock(run, true)
    await second()
    dial(run.socket, { attached: false })
    await second()
    expect(words(run)).toEqual(['lock'])
    dial(run.socket, { attached: true })
    await second()
    expect(words(run)).toEqual(['lock', 'lock'])
    // The same status under a dial still attached.
    dial(run.socket, { attached: true })
    await second()
    expect(words(run)).toEqual(['lock', 'lock', 'lock'])
    expect(coreFrames(run)).toEqual(['machine_select'])
    await stillRunning(run)
  })
  it('a dial that attaches while a tell is under way is told once it ends', async () => {
    const held = heldListener()
    const run = watch({ tell: held.tell })
    await opened(run.socket)
    connected(run.socket, ['dial-watch'])
    lock(run, true)
    dial(run.socket, { attached: true })
    expect(words(run)).toEqual(['lock'])
    await held.answer(true)
    await second()
    expect(words(run)).toEqual(['lock', 'lock'])
    await stillRunning(run)
  })
  it('does not wait for a front tell under way', async () => {
    const run = watch({ tell: vi.fn((message: Told) => message.type === 'front' ? new Promise<boolean>(() => {}) : Promise.resolve(true)) })
    front(run, 'com.apple.Safari')
    lock(run, true)
    expect(words(run)).toEqual(['front', 'lock'])
    run.stdin.emit('end')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await run.done).toBe(0)
  })
  it('stdin closing with a state waiting tells nothing more and leaves no timer', async () => {
    const run = watch()
    lock(run, true)
    await new Promise(resolve => setImmediate(resolve))
    lock(run, false)
    run.stdin.emit('end')
    expect(await run.done).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(words(run)).toEqual(['lock'])
  })
})

// The dial as the watch hears it, its sound on, and the line the watch prints for it.
const USB = { attached: true, id: 'usb-1', fw: '0.0.95', settings: { muted: false } }
const USB_LINE = '{"attached":true,"fw":"0.0.95","muted":false}'
// A status the daemon puts in its answer: a watch that printed it would print a second line.
const MUTED = { ...USB, settings: { muted: true } }
interface SettingFrame { type: string; payload: { id: string; patch: { muted?: boolean; voiceLang?: string }; requestId: string } }
/** A watch the daemon has answered, sent the dial's status. */
async function attached(over: Partial<DialWatchDeps> = {}) {
  const run = watch(over)
  await opened(run.socket)
  connected(run.socket, ['dial-watch'])
  dial(run.socket, USB)
  return run
}
// What the Harness Device app writes on the watch's stdin when Sound is clicked.
const sound = (run: ReturnType<typeof watch>, value: unknown) => run.stdin.emit('data', `${JSON.stringify({ muted: value })}\n`)
// What it writes when a Voice language item is clicked.
const voice = (run: ReturnType<typeof watch>, value: unknown) => run.stdin.emit('data', `${JSON.stringify({ voiceLang: value })}\n`)
/** Every change the watch sent the daemon, then those of Sound and those of Voice language. */
const settings = (run: ReturnType<typeof watch>): SettingFrame[] =>
  run.socket.send.mock.calls.map(([data]) => JSON.parse(data) as SettingFrame).filter(frame => frame.type === 'harness_device_settings')
const sounds = (run: ReturnType<typeof watch>) => settings(run).filter(frame => 'muted' in frame.payload.patch)
const voices = (run: ReturnType<typeof watch>) => settings(run).filter(frame => 'voiceLang' in frame.payload.patch)
const answer = (run: ReturnType<typeof watch>, request: SettingFrame, reply: Record<string, unknown>) =>
  run.socket.emit('message', JSON.stringify({ type: 'harness_device_settings_result', payload: { ...reply, requestId: request.payload.requestId } }))

describe('harness hardware watch: Sound', () => {
  // The event loop's turns stay real: only the watch's own timers are the test's.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  it("a muted line sends one request for the last status's dial", async () => {
    const run = await attached()
    sound(run, true)
    expect(sounds(run)).toEqual([{ type: 'harness_device_settings', payload: { id: 'usb-1', patch: { muted: true }, requestId: expect.any(String) } }])
    answer(run, sounds(run)[0]!, { ok: true, revision: 3, status: MUTED })
    dial(run.socket, { ...USB, id: 'usb-2' })
    sound(run, false)
    expect(sounds(run)).toHaveLength(2)
    expect(sounds(run)[1]).toEqual({ type: 'harness_device_settings', payload: { id: 'usb-2', patch: { muted: false }, requestId: expect.any(String) } })
    expect(run.errors).toEqual([])
    expect(run.printed).toEqual([USB_LINE])
    await stillRunning(run)
  })
  it('lines that are not exactly one boolean muted send nothing', async () => {
    const run = await attached()
    for (const line of ['{"muted":"true"}', '{"muted":1}', '{"muted":null}', '{"muted":true,"quiet":true}', '{"muted":true,"id":"usb-9"}',
      '{"patch":{"muted":true}}', '[{"muted":true}]', '"muted"', '{"muted":true']) run.stdin.emit('data', `${line}\n`)
    expect(sounds(run)).toEqual([])
    expect(run.errors).toEqual([])
    sound(run, true)
    expect(sounds(run)).toHaveLength(1)
    await stillRunning(run)
  })
  it('while one is in flight the latest line waits, and is sent when the first answers', async () => {
    const run = await attached()
    for (const value of [true, false, true, false]) sound(run, value)
    expect(sounds(run)).toHaveLength(1)
    answer(run, sounds(run)[0]!, { ok: true })
    expect(sounds(run)).toHaveLength(2)
    expect(sounds(run)[1]!.payload).toMatchObject({ id: 'usb-1', patch: { muted: false } })
    answer(run, sounds(run)[1]!, { ok: true })
    expect(sounds(run)).toHaveLength(2)
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a waiting change keeps the dial it was read for', async () => {
    const run = await attached()
    sound(run, true)
    sound(run, false)
    dial(run.socket, { ...USB, id: 'usb-2' })
    answer(run, sounds(run)[0]!, { ok: true })
    expect(sounds(run)).toHaveLength(2)
    expect(sounds(run)[1]!.payload).toMatchObject({ id: 'usb-1', patch: { muted: false } })
    await stillRunning(run)
  })
  it('an error reply is one stderr line with its code, and nothing of the payload', async () => {
    for (const code of ['DEVICE_OFFLINE', 'DEVICE_UPDATING', 'DEVICE_NOT_READY', 'DEVICE_WRITE_FAILED', 'SERVICE_UNAVAILABLE', 'BAD_DEVICE_SETTINGS', 'OWNER_REQUIRED']) {
      const run = await attached()
      sound(run, true)
      answer(run, sounds(run)[0]!, { error: code, service: 'devices', status: MUTED })
      expect(run.errors).toEqual([`sound: ${code}`])
      expect(run.printed).toEqual([USB_LINE])
      await stillRunning(run)
    }
  })
  it('a reply that is not ok and names no code prints FAILED', async () => {
    for (const reply of [
      { error: 'The device at /dev/cu.usbmodem1 said no\nsound: OK' }, { error: 'x'.repeat(200) }, { error: 'X'.repeat(33) },
      { error: 'DEVICE_OFFLINE\n' }, { error: 'device_offline' }, { error: 5 }, {},
    ]) {
      const run = await attached()
      sound(run, true)
      answer(run, sounds(run)[0]!, reply)
      expect(run.errors).toEqual(['sound: FAILED'])
      expect(run.printed).toEqual([USB_LINE])
      await stillRunning(run)
    }
  })
  it('a reply under another request id is not the answer', async () => {
    const run = await attached()
    sound(run, true)
    sound(run, false)
    for (const payload of [{ ok: true, requestId: 'another' }, { error: 'DEVICE_OFFLINE', requestId: 'another' }, { ok: true }]) {
      run.socket.emit('message', JSON.stringify({ type: 'harness_device_settings_result', payload }))
    }
    expect(sounds(run)).toHaveLength(1)
    expect(run.errors).toEqual([])
    expect(run.printed).toEqual([USB_LINE])
    await stillRunning(run)
  })
  it('before the daemon has answered, or with no dial, nothing is sent and stderr says so', async () => {
    const run = watch()
    await opened(run.socket)
    sound(run, true)
    expect(run.errors).toEqual(['sound: NOT_CONNECTED'])
    connected(run.socket, ['dial-watch'])
    sound(run, true)
    expect(run.errors).toEqual(['sound: NOT_CONNECTED', 'sound: NO_DIAL'])
    dial(run.socket, { attached: false })
    sound(run, false)
    expect(run.errors).toEqual(['sound: NOT_CONNECTED', 'sound: NO_DIAL', 'sound: NO_DIAL'])
    expect(sounds(run)).toEqual([])
    await stillRunning(run)
  })
  it('no answer in 12 s frees the slot, says so, and sends what waited', async () => {
    const run = await attached()
    sound(run, true)
    sound(run, false)
    await vi.advanceTimersByTimeAsync(11_999)
    expect(run.errors).toEqual([])
    expect(sounds(run)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run.errors).toEqual(['sound: NO_ANSWER'])
    expect(sounds(run)).toHaveLength(2)
    expect(sounds(run)[1]!.payload.patch).toEqual({ muted: false })
    // The first's answer, late: its slot is gone.
    answer(run, sounds(run)[0]!, { error: 'DEVICE_OFFLINE' })
    expect(run.errors).toEqual(['sound: NO_ANSWER'])
    await stillRunning(run)
  })
  it('stdin closing with a change in flight exits 0 and leaves no timer', async () => {
    const run = await attached()
    sound(run, true)
    expect(sounds(run)).toHaveLength(1)
    run.stdin.emit('end')
    expect(await run.done).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    const closed = await attached()
    sound(closed, true)
    expect(sounds(closed)).toHaveLength(1)
    closed.socket.emit('close', 1006, '')
    expect(await closed.done).toBe(3)
    expect(vi.getTimerCount()).toBe(0)
  })
})

// A status the daemon puts in its answer to a Voice language change: a watch that printed it would print a second line.
const VIETNAMESE = { ...USB, settings: { muted: false, voiceLang: 'vi' } }

describe('harness hardware watch: Voice language', () => {
  // The event loop's turns stay real: only the watch's own timers are the test's.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  it("a voiceLang line sends one request for the last status's dial", async () => {
    const run = await attached()
    voice(run, 'vi')
    expect(voices(run)).toEqual([{ type: 'harness_device_settings', payload: { id: 'usb-1', patch: { voiceLang: 'vi' }, requestId: expect.any(String) } }])
    answer(run, voices(run)[0]!, { ok: true, revision: 3, status: VIETNAMESE })
    dial(run.socket, { ...USB, id: 'usb-2' })
    voice(run, 'ja')
    expect(voices(run)).toHaveLength(2)
    expect(voices(run)[1]).toEqual({ type: 'harness_device_settings', payload: { id: 'usb-2', patch: { voiceLang: 'ja' }, requestId: expect.any(String) } })
    expect(run.errors).toEqual([])
    expect(run.printed).toEqual([USB_LINE])
    await stillRunning(run)
  })
  it('lines that are not exactly one of the seven languages send nothing', async () => {
    const run = await attached()
    for (const line of ['{"voiceLang":"pt"}', '{"voiceLang":"EN"}', '{"voiceLang":"en-US"}', '{"voiceLang":""}', '{"voiceLang":1}',
      '{"voiceLang":null}', '{"voiceLang":["vi"]}', '{"voiceLang":"vi","muted":true}', '{"voiceLang":"vi","id":"usb-9"}',
      '{"patch":{"voiceLang":"vi"}}', '[{"voiceLang":"vi"}]', '"voiceLang"', '{"voiceLang":"vi"']) run.stdin.emit('data', `${line}\n`)
    expect(settings(run)).toEqual([])
    expect(run.errors).toEqual([])
    for (const [i, lang] of ['en', 'vi', 'es', 'fr', 'ja', 'it', 'de'].entries()) {
      voice(run, lang)
      expect(voices(run)).toHaveLength(i + 1)
      answer(run, voices(run)[i]!, { ok: true })
    }
    expect(voices(run).map(frame => frame.payload.patch)).toEqual([
      { voiceLang: 'en' }, { voiceLang: 'vi' }, { voiceLang: 'es' }, { voiceLang: 'fr' }, { voiceLang: 'ja' }, { voiceLang: 'it' }, { voiceLang: 'de' },
    ])
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('while one is in flight the latest language waits, and is sent when the first answers', async () => {
    const run = await attached()
    for (const lang of ['vi', 'es', 'fr', 'ja']) voice(run, lang)
    expect(voices(run)).toHaveLength(1)
    answer(run, voices(run)[0]!, { ok: true })
    expect(voices(run)).toHaveLength(2)
    expect(voices(run)[1]!.payload).toMatchObject({ id: 'usb-1', patch: { voiceLang: 'ja' } })
    answer(run, voices(run)[1]!, { ok: true })
    expect(voices(run)).toHaveLength(2)
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a waiting language keeps the dial it was read for', async () => {
    const run = await attached()
    voice(run, 'vi')
    voice(run, 'es')
    expect(voices(run)).toHaveLength(1)
    dial(run.socket, { ...USB, id: 'usb-2' })
    answer(run, voices(run)[0]!, { ok: true })
    expect(voices(run)).toHaveLength(2)
    expect(voices(run)[1]!.payload).toMatchObject({ id: 'usb-1', patch: { voiceLang: 'es' } })
    await stillRunning(run)
  })
  it('Sound and Voice language each have their own slot', async () => {
    const run = await attached()
    sound(run, true)
    voice(run, 'vi')
    expect(sounds(run)).toHaveLength(1)
    expect(voices(run)).toHaveLength(1)
    sound(run, false)
    voice(run, 'fr')
    expect(settings(run)).toHaveLength(2)
    // Each answer frees its own slot alone.
    answer(run, voices(run)[0]!, { ok: true })
    expect(voices(run)).toHaveLength(2)
    expect(voices(run)[1]!.payload.patch).toEqual({ voiceLang: 'fr' })
    expect(sounds(run)).toHaveLength(1)
    answer(run, sounds(run)[0]!, { error: 'DEVICE_OFFLINE' })
    expect(run.errors).toEqual(['sound: DEVICE_OFFLINE'])
    expect(sounds(run)).toHaveLength(2)
    expect(sounds(run)[1]!.payload.patch).toEqual({ muted: false })
    answer(run, voices(run)[1]!, { error: 'DEVICE_UPDATING' })
    expect(run.errors).toEqual(['sound: DEVICE_OFFLINE', 'voice: DEVICE_UPDATING'])
    expect(sounds(run)).toHaveLength(2)
    expect(voices(run)).toHaveLength(2)
    expect(run.printed).toEqual([USB_LINE])
    await stillRunning(run)
  })
  it('an error reply is one voice: line with its code, and nothing of the payload', async () => {
    for (const code of ['DEVICE_OFFLINE', 'DEVICE_UPDATING', 'DEVICE_NOT_READY', 'DEVICE_WRITE_FAILED', 'SERVICE_UNAVAILABLE', 'BAD_DEVICE_SETTINGS', 'OWNER_REQUIRED']) {
      const run = await attached()
      voice(run, 'vi')
      expect(voices(run)).toHaveLength(1)
      answer(run, voices(run)[0]!, { error: code, service: 'devices', status: VIETNAMESE })
      expect(run.errors).toEqual([`voice: ${code}`])
      expect(run.printed).toEqual([USB_LINE])
      await stillRunning(run)
    }
  })
  it('a reply that is not ok and names no code prints voice: FAILED', async () => {
    for (const reply of [
      { error: 'The device at /dev/cu.usbmodem1 said no\nvoice: OK' }, { error: 'x'.repeat(200) }, { error: 'X'.repeat(33) },
      { error: 'DEVICE_OFFLINE\n' }, { error: 'device_offline' }, { error: 5 }, {},
    ]) {
      const run = await attached()
      voice(run, 'vi')
      expect(voices(run)).toHaveLength(1)
      answer(run, voices(run)[0]!, reply)
      expect(run.errors).toEqual(['voice: FAILED'])
      expect(run.printed).toEqual([USB_LINE])
      await stillRunning(run)
    }
  })
  it('before the daemon has answered, or with no dial, nothing is sent and stderr says so', async () => {
    const run = watch()
    await opened(run.socket)
    voice(run, 'vi')
    expect(run.errors).toEqual(['voice: NOT_CONNECTED'])
    connected(run.socket, ['dial-watch'])
    voice(run, 'vi')
    expect(run.errors).toEqual(['voice: NOT_CONNECTED', 'voice: NO_DIAL'])
    dial(run.socket, { attached: false })
    voice(run, 'es')
    expect(run.errors).toEqual(['voice: NOT_CONNECTED', 'voice: NO_DIAL', 'voice: NO_DIAL'])
    expect(settings(run)).toEqual([])
    await stillRunning(run)
  })
  it('no answer in 12 s frees the voice slot alone', async () => {
    const run = await attached()
    voice(run, 'vi')
    voice(run, 'es')
    await vi.advanceTimersByTimeAsync(6_000)
    sound(run, true)
    await vi.advanceTimersByTimeAsync(5_999)
    expect(run.errors).toEqual([])
    expect(voices(run)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run.errors).toEqual(['voice: NO_ANSWER'])
    expect(voices(run)).toHaveLength(2)
    expect(voices(run)[1]!.payload.patch).toEqual({ voiceLang: 'es' })
    await vi.advanceTimersByTimeAsync(6_000)
    expect(run.errors).toEqual(['voice: NO_ANSWER', 'sound: NO_ANSWER'])
    expect(sounds(run)).toHaveLength(1)
    // The first's answer, late: its slot is gone.
    answer(run, voices(run)[0]!, { error: 'DEVICE_OFFLINE' })
    expect(run.errors).toEqual(['voice: NO_ANSWER', 'sound: NO_ANSWER'])
    await stillRunning(run)
  })
  it('stdin closing with both in flight exits 0 and leaves no timer', async () => {
    const run = await attached()
    sound(run, true)
    voice(run, 'vi')
    expect(settings(run)).toHaveLength(2)
    run.stdin.emit('end')
    expect(await run.done).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    const closed = await attached()
    sound(closed, true)
    voice(closed, 'vi')
    expect(settings(closed)).toHaveLength(2)
    closed.socket.emit('close', 1006, '')
    expect(await closed.done).toBe(3)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('harness hardware watch: no Screen', () => {
  it("an older Device app's screen line sends nothing", async () => {
    const run = await attached()
    run.stdin.emit('data', '{"screen":"inbox"}\n')
    expect(settings(run)).toEqual([])
    expect(run.errors).toEqual([])
    expect(run.printed).toEqual([USB_LINE])
    await stillRunning(run)
  })
})

// What the Harness Device app writes on the watch's stdin when a Notifications item is clicked.
const mode = (run: ReturnType<typeof watch>, value: unknown) => run.stdin.emit('data', `${JSON.stringify({ notify: value })}\n`)
/** The devices' listener, faked: it answers each mode handed to it only when the test says, in order. */
function heldModes() {
  const answers: ((reply: Record<string, unknown> | number | null) => void)[] = []
  const notifyMode = vi.fn((_mode: NotifyMode) => new Promise<Record<string, unknown> | number | null>(resolve => { answers.push(resolve) }))
  const answer = async (reply: Record<string, unknown> | number | null) => {
    answers.shift()!(reply)
    // The watch reads the answer a turn later.
    await new Promise(resolve => setImmediate(resolve))
  }
  return { notifyMode, answer }
}

describe('harness hardware watch: Notifications', () => {
  // The event loop's turns stay real: only the watch's own timers are the test's.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  it("a notify line hands the mode to the devices' listener", async () => {
    const listener = heldModes()
    const run = await attached({ notifyMode: listener.notifyMode })
    mode(run, 'you')
    expect(listener.notifyMode.mock.calls).toEqual([['you']])
    await listener.answer({ mode: 'you' })
    expect(run.errors).toEqual([])
    // The line moves with the next dial_status, never with the answer.
    expect(run.printed).toEqual([USB_LINE])
    await stillRunning(run)
  })
  it('lines that are not exactly one mode send nothing', async () => {
    const listener = heldModes()
    const run = await attached({ notifyMode: listener.notifyMode })
    for (const line of ['{"notify":"loud"}', '{"notify":true}', '{"notify":"you","muted":true}', '{"mode":"you"}', '["you"]', '{"notify":"you"']) {
      run.stdin.emit('data', `${line}\n`)
    }
    expect(listener.notifyMode).not.toHaveBeenCalled()
    expect(sounds(run)).toEqual([])
    expect(run.errors).toEqual([])
    mode(run, 'full')
    expect(listener.notifyMode.mock.calls).toEqual([['full']])
    await stillRunning(run)
  })
  it('while one is in flight the latest waits', async () => {
    const listener = heldModes()
    const run = await attached({ notifyMode: listener.notifyMode })
    for (const value of ['you', 'full', 'you', 'full']) mode(run, value)
    expect(listener.notifyMode.mock.calls).toEqual([['you']])
    await listener.answer({ mode: 'you' })
    expect(listener.notifyMode.mock.calls).toEqual([['you'], ['full']])
    await listener.answer({ mode: 'full' })
    expect(listener.notifyMode).toHaveBeenCalledTimes(2)
    expect(run.errors).toEqual([])
    await stillRunning(run)
  })
  it('a refusal is one stderr line with its code', async () => {
    for (const code of ['WRITE_FAILED', 'FAILED']) {
      const listener = heldModes()
      const run = await attached({ notifyMode: listener.notifyMode })
      mode(run, 'you')
      await listener.answer({ error: code })
      expect(run.errors).toEqual([`notify: ${code}`])
      expect(run.printed).toEqual([USB_LINE])
      await stillRunning(run)
    }
  })
  it('an answer that names no code prints FAILED', async () => {
    for (const reply of [{ error: '/Users/person no\nnotify: OK' }, { error: 'x'.repeat(200) }, {}, { mode: 'full' }]) {
      const listener = heldModes()
      const run = await attached({ notifyMode: listener.notifyMode })
      mode(run, 'you')
      await listener.answer(reply)
      expect(run.errors).toEqual(['notify: FAILED'])
      await stillRunning(run)
    }
  })
  it('no answer, or a status in its place, prints NO_ANSWER and sends what waited', async () => {
    // A status: an older daemon's listener (404), or its own rate (429).
    for (const reply of [null, 404, 429]) {
      const listener = heldModes()
      const run = await attached({ notifyMode: listener.notifyMode })
      mode(run, 'you')
      mode(run, 'full')
      await listener.answer(reply)
      expect(run.errors, String(reply)).toEqual(['notify: NO_ANSWER'])
      expect(listener.notifyMode.mock.calls).toEqual([['you'], ['full']])
      await stillRunning(run)
    }
  })
  it('before the daemon has answered, or with no dial, nothing is sent', async () => {
    const listener = heldModes()
    const run = watch({ notifyMode: listener.notifyMode })
    await opened(run.socket)
    mode(run, 'you')
    expect(run.errors).toEqual(['notify: NOT_CONNECTED'])
    connected(run.socket, ['dial-watch'])
    mode(run, 'you')
    dial(run.socket, USB)
    dial(run.socket, { attached: false })
    mode(run, 'full')
    expect(run.errors).toEqual(['notify: NOT_CONNECTED', 'notify: NO_DIAL', 'notify: NO_DIAL'])
    expect(listener.notifyMode).not.toHaveBeenCalled()
    // The setting is this computer's: a dial that names no id still takes it.
    dial(run.socket, { attached: true })
    mode(run, 'you')
    expect(listener.notifyMode.mock.calls).toEqual([['you']])
    await stillRunning(run)
  })
  it('stdin closing with a change in flight exits 0', async () => {
    const listener = heldModes()
    const run = await attached({ notifyMode: listener.notifyMode })
    mode(run, 'you')
    mode(run, 'full')
    run.stdin.emit('end')
    expect(await run.done).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    await listener.answer({ error: 'WRITE_FAILED' })
    expect(run.errors).toEqual([])
    expect(listener.notifyMode).toHaveBeenCalledTimes(1)
  })
  it("nothing of the setting goes on the core's socket", async () => {
    const listener = heldModes()
    const run = await attached({ notifyMode: listener.notifyMode })
    mode(run, 'you')
    await listener.answer({ mode: 'you' })
    expect(coreFrames(run)).toEqual(['machine_select'])
    expect(run.printed).toEqual([USB_LINE])
    await stillRunning(run)
  })
})
