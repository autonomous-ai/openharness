/**
 * The gateway's rules, with real keys: what used to be one class (the socket held the link, the sessions
 * and the dispatch) is two, and these are the rules that crossed between them (docs/design/2026-10-06-core-boundary-next.md,
 * step 10). Each test fails if its rule is lost in the move: who a remote client is, as the core hears it;
 * that its role, never its frame, decides whether it is the owner; that its reply goes back sealed to it
 * alone; that a throw while sealing costs the relay its frame and nothing else; and the two trust edges the
 * split made visible, a window's connection id named by the relay and the backend hub's own frames sent by
 * a process on this computer. The rest of the relay's rules are held where they always were, through the
 * socket and its gateway together (backendSocket.spec.ts).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendSocket } from '../backendSocket.js'
import type { Asker, GatewayEvents } from '../core/api.js'
import * as C from '../lib/e2ee/core.js'
import { TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { bindMessageRequest } from '../testing/socketCore.js'
import { dispatchDown, gatewayOf, pairedClient, relaySocket, upstreamOf } from '../testing/relaySocket.js'
import type { DeviceLogTrustOutcome } from '../lib/e2ee/deviceLogSyncer.js'
import { unknownHelloReader, unpairedHandler } from './start.js'
import { StateFileUnreadable } from '../lib/secureState.js'
import { RelayGateway, UI_GATED_EVENTS, UI_QUIET_MS, UI_SNAPSHOT_MAX_MS } from './gateway.js'
import { PasteDrops, type DropReservation } from './pasteDropFiles.js'
import { env } from '../config/env.js'

/** The machine the sessions are bound to: every hello and welcome is signed over it. */
const MACHINE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

// The systems that keep files, which the specs that keep set (keptMessages.ts `KEEPS_ON`), and the kernel `os.release()`
// says while one is set: WSL is known by its variable or its kernel (osClipboard.ts `isWsl`), whatever machine runs these.
const keeps = vi.hoisted(() => ({ on: [] as string[], kernel: undefined as string | undefined }))
vi.mock('./keptMessages.js', async (original) => ({ ...await original<typeof import('./keptMessages.js')>(), KEEPS_ON: keeps.on }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  return { ...os, release: () => keeps.kernel ?? os.release() }
})
/** This system keeps, and is never taken for WSL, even where these run under it. */
const keepHere = () => {
  keeps.on.splice(0, keeps.on.length, process.platform)
  keeps.kernel = '6.8.0-45-generic'
  vi.stubEnv('WSL_DISTRO_NAME', '')
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); keeps.on.length = 0; keeps.kernel = undefined })

it('passes only lifecycle scalars to product reporting and keeps relaying if reporting fails', async () => {
  const socket = relaySocket(MACHINE)
  const gateway = gatewayOf(socket)
  const observe = vi.fn()
  gateway.productUsage = { observe, opened: vi.fn(), presence: vi.fn() }
  gateway.broadcast({ type: 'turn_ended', agentId: 'fixture-agent', payload: { aborted: true, content: 'PRIVATE_CANARY' } })
  expect(observe).toHaveBeenCalledWith('turn_ended', 'fixture-agent', false, true)
  gateway.broadcast({ type: 'text_delta', agentId: 'fixture-agent', payload: { text: 'PRIVATE_CANARY' } })
  expect(observe).toHaveBeenCalledWith('text_delta', 'fixture-agent', false, false)
  gateway.broadcast({ type: 'error', agentId: 'fixture-agent', payload: { message: 'PRIVATE_CANARY' } })
  expect(observe).toHaveBeenCalledWith('error', 'fixture-agent', false, false)
  expect(JSON.stringify(observe.mock.calls)).not.toContain('PRIVATE_CANARY')
  // An agent's launch state, from its frame: the state and a listed code, never the frame or its words.
  const launchState = vi.fn()
  gateway.productUsage = { observe, opened: vi.fn(), presence: vi.fn(), launchState }
  gateway.broadcast({ type: 'agent_synced', payload: { agent: { id: 'fixture-agent', name: 'PRIVATE_CANARY',
    launch: { state: 'failed', error: 'START_TIMEOUT', detail: 'PRIVATE_CANARY' } } } })
  gateway.broadcast({ type: 'agent_synced', payload: { agent: { id: 'fixture-agent', launch: { state: 'PRIVATE_CANARY' } } } })
  gateway.broadcast({ type: 'agent_synced', payload: { agent: { name: 'no id' } } })
  gateway.broadcast({ type: 'agent_renamed', payload: { agentId: 'fixture-agent', name: 'PRIVATE_CANARY' } })
  expect(launchState.mock.calls).toEqual([['fixture-agent', 'failed', 'start_timeout'], ['fixture-agent', 'other', undefined]])
  const fail = () => { throw new Error('Reporting unavailable') }
  expect(() => { gateway.productUsage = { observe, opened: vi.fn(), presence: vi.fn(), launchState: fail }; gateway.broadcast({ type: 'agent_synced', payload: { agent: { id: 'a', launch: { state: 'ready' } } } }) }).not.toThrow()
  gateway.productUsage = { observe: fail, opened: fail, presence: fail, counter: fail, launch: fail }
  expect(() => gateway.usageCounter('create_requests')).not.toThrow()
  expect(() => gateway.usageLaunch({ id: 'synthetic-creation-1', phase: 'start' })).not.toThrow()
  expect(() => gateway.usage({ kind: 'observed', payload: { measure: 'collector_days' } })).not.toThrow()
  expect(() => gateway.broadcast({ type: 'turn_started', agentId: 'fixture-agent' })).not.toThrow()
  expect(() => gateway.windowOpened('desktop')).not.toThrow()
  expect(() => gateway.localClients({ desktop: 1, tui: 0 })).not.toThrow()
  await socket.stop()
})

it('tells product reporting whether a window, and a Desktop window, is connected', async () => {
  const socket = relaySocket(MACHINE)
  const gateway = gatewayOf(socket)
  const presence = vi.fn()
  gateway.productUsage = { observe: vi.fn(), opened: vi.fn(), presence }
  gateway.localClients({ desktop: 1, tui: 0 })
  gateway.localClients({ desktop: 0, tui: 1 })
  gateway.localClients({ desktop: 0, tui: 0 })
  expect(presence.mock.calls).toEqual([[true, true], [true, false], [false, false]])
  await socket.stop()
})

it('stops only once its link has, so what the link still sends is waited for', async () => {
  const gateway = gatewayOf(relaySocket(MACHINE))
  let linkStopped!: () => void
  vi.spyOn((gateway as unknown as { link: { stop(): Promise<void> } }).link, 'stop')
    .mockReturnValue(new Promise<void>((resolve) => { linkStopped = resolve }))
  const e2eeStopped = vi.spyOn(gateway.e2ee, 'stop')
  let done = false
  const stopping = gateway.stop().then(() => { done = true })
  expect(e2eeStopped).toHaveBeenCalledOnce() // at once: another gateway may hold the files next
  await new Promise((resolve) => setImmediate(resolve))
  expect(done).toBe(false)
  linkStopped()
  await stopping
})

type Frame = Record<string, unknown>

/** What the gateway queued for the relay, addressed to one connection. */
const queuedFor = (socket: BackendSocket, connId: string): Frame[] =>
  upstreamOf(socket).queue.map((item) => item.msg as { targetConnId?: string; frame?: Frame })
    .filter((msg) => msg.targetConnId === connId).map((msg) => msg.frame!)

describe('a remote client, as the core hears it', () => {
  it('is registered with the role and label its session proved, and forgotten when the relay says it left', async () => {
    const socket = relaySocket(MACHINE)
    expect(socket.remoteClient('phone-1')).toBeNull()
    const phone = await pairedClient(socket, 'phone-1', { label: 'Dee’s phone' })
    expect(socket.remoteClient('phone-1')).toEqual({ role: 'web', label: 'Dee’s phone', identity: phone.pub, direct: false, accountOwner: true })
    await dispatchDown(socket, { type: '__client_disconnected', payload: {} }, 'phone-1')
    expect(socket.remoteClient('phone-1')).toBeNull()
    await socket.stop()
  })

  // The agent browser opens only for the machine's own person (core/api.ts `mayOpenBrowser`): a verified machine share is
  // `owner` too, so the rule stands on `accountOwner`, which the gateway sets from the pairing record alone.
  it('accountOwner is set for the owner\'s other machine, and never for a shared machine', async () => {
    const socket = relaySocket(MACHINE)
    await pairedClient(socket, 'other-mac', { machineId: 'machine-2', label: 'Dee’s Mac' })
    await pairedClient(socket, 'shared-mac', { machineId: 'machine-3', label: 'Kim’s Mac', shared: true })
    expect(socket.remoteClient('other-mac')).toMatchObject({ accountOwner: true, machineId: 'machine-2' })
    expect(socket.remoteClient('shared-mac')).toMatchObject({ accountOwner: false })
    expect(socket.remoteClient('shared-mac')).not.toHaveProperty('machineId')
    await socket.stop()
  })

  it('asks as the owner only with a web session, whatever its frame says', async () => {
    const socket = relaySocket(MACHINE)
    const asked: Array<{ type: string; asker: Asker }> = []
    socket.serviceRouter = (type, _payload, asker, reply) => { asked.push({ type, asker }); reply({ ok: true }); return true }
    const phone = await pairedClient(socket, 'phone-1', { role: 'web' })
    const dial = await pairedClient(socket, 'dial-1', { role: 'device', label: 'Desk dial' })
    const colleague = await pairedClient(socket, 'colleague', { shared: true })
    // A field in the payload claiming the owner's role is the sender's word; the session is the gateway's.
    await dispatchDown(socket, phone.seal('dsh_list', { requestId: 'p', owner: false }), 'phone-1')
    await dispatchDown(socket, dial.seal('dsh_list', { requestId: 'd', owner: true, local: true, role: 'web', accountOwner: true }), 'dial-1')
    // A colleague the machine is shared with is a guest (core/guestPolicy.ts): never the owner, whatever it says. Its
    // `dsh_list` is refused before any service hears it; what a guest may ask is asked as that guest.
    await dispatchDown(socket, colleague.seal('dsh_list', { requestId: 'c', owner: true, local: true, accountOwner: true }), 'colleague')
    await dispatchDown(socket, colleague.seal('guest_folders', { requestId: 'u', owner: true, local: true, accountOwner: true }), 'colleague')
    // With the connection and the request id it asked under, which a service keys a connection's own work by.
    expect(asked).toEqual([
      { type: 'dsh_list', asker: { local: false, owner: true, accountOwner: true, connection: 'phone-1', requestId: 'p' } },
      { type: 'dsh_list', asker: { local: false, owner: false, accountOwner: false, connection: 'dial-1', requestId: 'd' } },
      { type: 'guest_folders', asker: expect.objectContaining({ local: false, owner: false, accountOwner: false, connection: 'colleague', requestId: 'u' }) },
    ])
    await socket.stop()
  })

  it('gets its reply sealed to it alone: no other client and no window hears it', async () => {
    const socket = relaySocket(MACHINE)
    const window: Frame[] = []
    socket.registerLocalClient('local:window', { sendFrame: (frame) => { window.push(frame); return true }, sendBinary: () => true })
    socket.serviceRouter = (_type, _payload, _asker, reply) => { reply({ harnesses: ['secret-harness'] }); return true }
    const phone = await pairedClient(socket, 'phone-1')
    await pairedClient(socket, 'phone-2')
    await dispatchDown(socket, phone.seal('dsh_list', { requestId: 'r-1' }), 'phone-1')
    const replies = queuedFor(socket, 'phone-1').filter((frame) => frame.type === 'dsh_list_result')
    expect(replies).toHaveLength(1)
    expect(JSON.stringify(replies)).not.toContain('secret-harness')
    expect(phone.open(replies[0])).toEqual({ requestId: 'r-1', harnesses: ['secret-harness'] })
    expect(JSON.stringify(queuedFor(socket, 'phone-2'))).not.toContain('dsh_list_result')
    expect(JSON.stringify(upstreamOf(socket).queue.filter((item) => !(item.msg as { targetConnId?: string }).targetConnId))).not.toContain('secret-harness')
    expect(window.filter((frame) => frame.type === 'dsh_list_result')).toEqual([])
    await socket.unregisterLocalClient('local:window')
    await socket.stop()
  })

  it('whose session went while its request ran gets a bare E2EE_REQUIRED, never the answer in the clear', async () => {
    const socket = relaySocket(MACHINE)
    let answer!: (result: Record<string, unknown>) => void
    socket.serviceRouter = (_type, _payload, _asker, reply) => { answer = reply; return true }
    const phone = await pairedClient(socket, 'phone-1')
    await dispatchDown(socket, phone.seal('dsh_list', { requestId: 'r-1' }), 'phone-1')
    gatewayOf(socket).e2ee.dropSession('phone-1')
    expect(socket.remoteClient('phone-1')).toBeNull()
    answer({ harnesses: ['secret-harness'] })
    expect(queuedFor(socket, 'phone-1').filter((frame) => frame.type === 'dsh_list_result'))
      .toEqual([{ type: 'dsh_list_result', payload: { requestId: 'r-1', error: 'E2EE_REQUIRED' } }])
    await socket.stop()
  })
})

describe('sealing, guarded', () => {
  it('a throw while the gateway seals a frame costs the relay that frame, never the windows here or the caller', async () => {
    const socket = relaySocket(MACHINE)
    const window: Frame[] = []
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    socket.registerLocalClient('local:window', { sendFrame: (frame) => { window.push(frame); return true }, sendBinary: () => true })
    const e2ee = gatewayOf(socket).e2ee
    vi.spyOn(e2ee, 'wrapUp').mockImplementation(() => { throw new Error('sealing broke') })
    vi.spyOn(e2ee, 'wrapCommander').mockImplementation(() => { throw new Error('sealing broke') })
    // The event funnel sends every event of a batch in turn: one that cannot be sealed must not stop the next.
    expect(() => {
      socket.send({ type: 'turn_started', agentId: 'a1', payload: { userMessage: 'one' } })
      socket.sendCommander({ type: 'commander_event', agentId: 'a1', payload: { kind: 'processing' } })
      socket.send({ type: 'turn_ended', agentId: 'a1', payload: {} })
    }).not.toThrow()
    expect(window.map((frame) => frame.type)).toEqual(['turn_started', 'turn_ended'])
    // Said once, then counted, so a broken seal does not flood the log with one line per event.
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0][0])).toBe('[backend] the gateway could not take a web frame · Error')
    // A terminal frame that cannot be sealed is one that was not sent: its stream closes, nothing throws.
    vi.spyOn(e2ee, 'wrapTarget').mockImplementation(() => { throw new Error('sealing broke') })
    vi.spyOn(e2ee, 'wrapTerminalBinary').mockImplementation(() => { throw new Error('sealing broke') })
    expect(socket.sendTerminalTo('phone-1', 'terminal_ready', { streamId: 's' })).toBe(false)
    expect(socket.sendTerminalBinaryTo('phone-1', { kind: TerminalBinaryKind.output, streamId: 's', seq: 1, compressed: false, bytes: new Uint8Array(1) })).toBe(false)
    expect(error).toHaveBeenCalledTimes(1)
    // And the relay is not wedged: once sealing works, frames go out again.
    vi.mocked(e2ee.wrapUp).mockRestore()
    socket.send({ type: 'turn_ended', agentId: 'a2', payload: {} })
    expect(upstreamOf(socket).queue.map((item) => (item.msg as { frame: Frame }).frame.agentId)).toEqual(['a2'])
    await socket.unregisterLocalClient('local:window')
    await socket.stop()
  })
})

// Change 5 of docs/plans/2026-10-31-live-events-relay-design.md: events only the terminal app reads go to the relay only
// while a terminal app of the account is open, once the backend has said whether one is.
describe('events only a terminal app reads', () => {
  const events = ['tool_end', 'subagent_finished', 'done', 'context_compact', 'tool_start', 'text_delta', 'thinking_delta', 'thinking_title', 'turn_ended']
  const others = ['tool_start', 'text_delta', 'thinking_delta', 'thinking_title', 'turn_ended']
  const setup = () => {
    const socket = relaySocket(MACHINE), gateway = gatewayOf(socket)
    const queue = upstreamOf(socket).queue
    const relayed = () => {
      queue.length = 0
      for (const type of events) gateway.broadcast({ type, agentId: 'a1', payload: {} })
      return queue.map(item => (item.msg as { frame: { type: string } }).frame.type)
    }
    return { socket, gateway, relayed }
  }
  afterEach(() => vi.useRealTimers())

  it('relays them only while a terminal app is open, once the backend has said, and again everything after the link drops', async () => {
    vi.useFakeTimers()
    const { socket, gateway, relayed } = setup()
    expect(relayed()).toEqual(events)
    await dispatchDown(socket, { type: '__tui_open', payload: { forMs: 0 } }, '')
    expect(relayed()).toEqual(others)
    await dispatchDown(socket, { type: '__tui_open', payload: { forMs: 180_000 } }, '')
    expect(relayed()).toEqual(events)
    await vi.advanceTimersByTimeAsync(180_001)
    expect(relayed()).toEqual(others)
    ;(gateway as unknown as { linkGone(): void }).linkGone()
    expect(relayed()).toEqual(events)
  })

  it('ignores the word from a window on this computer, reads a bad span as 0 and caps a long one at 180 s', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { socket, relayed } = setup()
    socket.registerLocalClient('local:tool', { sendFrame: () => true, sendBinary: () => true })
    await dispatchDown(socket, { type: '__tui_open', payload: { forMs: 0 } }, 'local:tool', 'local')
    expect(relayed()).toEqual(events)
    for (const forMs of [-5, 'x', Number.NaN]) {
      await dispatchDown(socket, { type: '__tui_open', payload: { forMs } }, '')
      expect(relayed(), String(forMs)).toEqual(others)
    }
    await dispatchDown(socket, { type: '__tui_open', payload: { forMs: 10 * 86_400_000 } }, '')
    await vi.advanceTimersByTimeAsync(180_001)
    expect(relayed()).toEqual(others)
    warn.mockRestore()
    await socket.unregisterLocalClient('local:tool')
  })

  it('always sends a guest its sealed copy, held or not', async () => {
    const { socket, gateway } = setup()
    const e2ee = (gateway as unknown as { e2ee: { guestSessions(g: string): string[]; wrapFor(c: string, f: unknown): unknown } }).e2ee
    vi.spyOn(e2ee, 'guestSessions').mockReturnValue(['guest-conn'])
    vi.spyOn(e2ee, 'wrapFor').mockReturnValue({ type: 'tool_end', payload: { __e2e: 'sealed' } })
    await dispatchDown(socket, { type: '__tui_open', payload: { forMs: 0 } }, '')
    const queue = upstreamOf(socket).queue
    queue.length = 0
    gateway.broadcast({ type: 'tool_end', agentId: 'a1', payload: {} }, 'guest@example.com')
    expect(queue.map(item => (item.msg as { targetConnId?: string }).targetConnId)).toEqual(['guest-conn'])
  })

  // What an app that joins is re-announced goes to it alone (#5300): no machine-wide copy, sealed for its session.
  it('sends a frame for one app to it alone, sealed for its session, and nothing to an app with none', async () => {
    const { socket, gateway } = setup()
    const e2ee = (gateway as unknown as { e2ee: { wrapFor(c: string, f: Frame): Frame | null } }).e2ee
    vi.spyOn(e2ee, 'wrapFor').mockImplementation((connId, frame) => (connId === 'app-2' ? { ...frame, payload: { __e2e: 'sealed' } } : null))
    await dispatchDown(socket, { type: '__tui_open', payload: { forMs: 0 } }, '')
    const queue = upstreamOf(socket).queue
    queue.length = 0
    gateway.broadcast({ type: 'commander_questions_open', payload: { requestIds: ['q1'] } }, undefined, 'app-2')
    gateway.broadcast({ type: 'commander_question', agentId: 'a1', payload: { requestId: 'q2' } }, 'guest@example.com', 'app-2')
    gateway.broadcast({ type: 'commander_questions_open', payload: { requestIds: [] } }, undefined, 'gone')
    expect(queue.map(item => item.msg)).toEqual([
      { t: 'up', targetConnId: 'app-2', frame: { type: 'commander_questions_open', payload: { __e2e: 'sealed' } } },
      { t: 'up', targetConnId: 'app-2', frame: { type: 'commander_question', agentId: 'a1', payload: { __e2e: 'sealed' } } },
    ])
  })
})

// Part 4 of docs/superpowers/specs/2026-11-02-swarm-cache-delta-design.md: a machine's live events go to the relay only
// while an app could see them, once the backend has said it may hold them (`uiGate`) and counts no app (`ui: 0`).
describe('ui gate', () => {
  const live = ['text_delta', 'tool_start', 'tool_end', 'user_message', 'thinking_delta', 'thinking_title', 'turn_heartbeat',
    'agent_activity', 'turn_ended', 'turn_summary', 'subagent_finished', 'done', 'context_compact']
  const setup = () => {
    const socket = relaySocket(MACHINE), gateway = gatewayOf(socket)
    const queue = upstreamOf(socket).queue
    /** What the relay is sent for every machine-wide copy of [types], each broadcast once. */
    const relayed = (types: string[] = live) => {
      queue.length = 0
      for (const type of types) gateway.broadcast({ type, agentId: 'a1', payload: {} })
      return queue.filter(item => !(item.msg as { targetConnId?: string }).targetConnId).map(item => (item.msg as { frame: { type: string } }).frame.type)
    }
    const noUi = (commander = 0) => dispatchDown(socket, { type: '__clients', payload: { ui: 0, commander, commanderActive: commander, uiGate: true } }, '')
    return { socket, gateway, queue, relayed, noUi }
  }
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('holds exactly the live events, for 60 s of quiet', () => {
    expect([...UI_GATED_EVENTS].sort()).toEqual([...live].sort())
    expect(UI_QUIET_MS).toBe(60_000)
  })

  it('a live event is not relayed while the backend says no UI and none spoke for 60 s', async () => {
    const { socket, relayed, noUi } = setup()
    await noUi()
    expect(relayed()).toEqual([])
    expect(relayed(['agent_renamed', 'swarm_changed'])).toEqual(['agent_renamed', 'swarm_changed'])
    await socket.stop()
  })

  it('a "no UI" the backend has not repeated for UI_SNAPSHOT_MAX_MS is not trusted', async () => {
    const { socket, relayed, noUi } = setup()
    await noUi()
    expect(relayed()).toEqual([])
    // The backend repeats `__clients` every 15 s (nodeRole PRESENCE_REFRESH_MS); one that stopped may be wrong.
    vi.advanceTimersByTime(UI_SNAPSHOT_MAX_MS)
    expect(relayed()).toEqual(live)
    await noUi()
    expect(relayed()).toEqual([])
    await socket.stop()
  })

  it('relayed with ui > 0', async () => {
    const { socket, relayed, noUi } = setup()
    await noUi()
    await dispatchDown(socket, { type: '__clients', payload: { ui: 1, commander: 0, uiGate: true } }, '')
    expect(relayed()).toEqual(live)
    await noUi()
    expect(relayed()).toEqual([])
    await socket.stop()
  })

  it('relayed again at once when a remote web frame arrives (its e2e hello)', async () => {
    const { socket, relayed, noUi } = setup()
    await noUi()
    // Its hello comes before it can open anything, so it misses nothing it could read.
    const phone = await pairedClient(socket, 'phone-1')
    expect(relayed()).toEqual(live)
    await vi.advanceTimersByTimeAsync(UI_QUIET_MS - 1)
    expect(relayed()).toEqual(live)
    await dispatchDown(socket, phone.seal('agents_list', { requestId: 'r' }), 'phone-1')
    await vi.advanceTimersByTimeAsync(UI_QUIET_MS - 1)
    expect(relayed()).toEqual(live)
    // The backend says it again, as it does every 15 s: its word is not stale.
    await noUi()
    await vi.advanceTimersByTimeAsync(1)
    expect(relayed()).toEqual([])
    await socket.stop()
  })

  it('a device\'s frame, the backend\'s and a viewer\'s do not count as an app viewing', async () => {
    const { socket, relayed, noUi } = setup()
    const dial = await pairedClient(socket, 'dial-1', { role: 'device' })
    // The backend counts the dial as a commander, never as an app (ui).
    await noUi(1)
    await vi.advanceTimersByTimeAsync(UI_QUIET_MS)
    expect(relayed()).toEqual([])
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await dispatchDown(socket, dial.seal('agents_list', { requestId: 'd' }), 'dial-1')
    await dispatchDown(socket, { type: '__clients_dirty', payload: {} }, '')
    // The hub addresses this one to the connection that left: it is the backend speaking, not that app.
    await dispatchDown(socket, { type: '__client_disconnected', payload: {} }, 'phone-8')
    await dispatchDown(socket, { type: 'observer_ping', payload: {} }, 'phone-9')
    expect(relayed()).toEqual([])
    await socket.stop()
  })

  it('relayed before any __clients, and after the link drops', async () => {
    const { socket, gateway, relayed, noUi } = setup()
    expect(relayed()).toEqual(live)
    await noUi()
    expect(relayed()).toEqual([])
    ;(gateway as unknown as { linkGone(): void }).linkGone()
    expect(relayed()).toEqual(live)
    await socket.stop()
  })

  it('relayed when __clients has no uiGate (older backend or switch off)', async () => {
    const { socket, relayed } = setup()
    await dispatchDown(socket, { type: '__clients', payload: { ui: 0, commander: 0, commanderActive: 0 } }, '')
    expect(relayed()).toEqual(live)
    await dispatchDown(socket, { type: '__clients', payload: { ui: 0, uiGate: 'true' } }, '')
    expect(relayed()).toEqual(live)
    await socket.stop()
  })

  it('turn_started, agent_synced and agent_deleted are never held', async () => {
    // The backend reads these itself: daily turn counts and the short-turn guard, and the machine's agents.
    const { socket, relayed, noUi } = setup()
    await noUi()
    expect(relayed(['turn_started', 'agent_synced', 'agent_deleted'])).toEqual(['turn_started', 'agent_synced', 'agent_deleted'])
    await socket.stop()
  })

  it('guest copies, device, user and targeted frames are never held', async () => {
    const { socket, gateway, queue, noUi } = setup()
    const phone = await pairedClient(socket, 'phone-1')
    const e2ee = (gateway as unknown as { e2ee: { guestSessions(g: string): string[]; wrapFor(c: string, f: unknown): unknown } }).e2ee
    vi.spyOn(e2ee, 'guestSessions').mockReturnValue(['guest-conn'])
    vi.spyOn(e2ee, 'wrapFor').mockReturnValue({ type: 'text_delta', payload: { __e2e: 'sealed' } })
    await noUi()
    await vi.advanceTimersByTimeAsync(UI_QUIET_MS)
    queue.length = 0
    const sent = () => queue.splice(0).map(item => item.msg as { targetConnId?: string; commanderEligible?: boolean; userEligible?: boolean; frame: Frame })

    gateway.broadcast({ type: 'text_delta', agentId: 'a1', payload: {} }, 'guest@example.com')
    expect(sent().map(msg => msg.targetConnId)).toEqual(['guest-conn'])
    gateway.commander({ type: 'text_delta', agentId: 'a1', payload: {} })
    expect(sent().map(msg => msg.commanderEligible)).toEqual([true])
    gateway.user({ type: 'text_delta', payload: {} })
    expect(sent().map(msg => msg.userEligible)).toEqual([true])
    // A reply to one client, and the backend's own (connId ''), which goes out machine-wide.
    gateway.reply('phone-1', 'agents_list', 'r-1', { agents: [] })
    const targeted = sent()
    expect(targeted.map(msg => msg.targetConnId)).toEqual(['phone-1'])
    expect(phone.open(targeted[0].frame)).toEqual({ requestId: 'r-1', agents: [] })
    gateway.reply('', 'machine_info', 'r-2', { name: 'm' })
    expect(sent().map(msg => [msg.targetConnId, msg.frame.type])).toEqual([[undefined, 'machine_info_result']])
    await socket.stop()
  })
})

// An older CLI's Hachi still asks the owner's other machines for a `harness_watch` once a look (a minute), until it
// updates (#5466). It takes any `error` as a refusal: one line in its own log, its line closed, asked again at its next
// look. So this machine answers as for any request it does not know, says nothing in its log, and keeps no watch.
describe('an older machine\'s harness_watch, which this machine no longer keeps', () => {
  it('is refused UNSUPPORTED to the asker alone, with no log line, and no change of a harness is sealed to it after', async () => {
    const socket = relaySocket(MACHINE), gateway = gatewayOf(socket)
    // The relay's link is up: a push to one connection would be sent.
    vi.spyOn(gateway, 'connected').mockReturnValue(true)
    gateway.broadcast({ type: 'agent_synced', payload: { agent: { id: 'a1', status: 'active', activity: { state: 'idle' } } } })
    const home = await pairedClient(socket, 'home', { machineId: 'b2'.repeat(16) })
    const logged = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
    await dispatchDown(socket, home.seal('harness_watch', { requestId: 'w', agentIds: ['a1'] }), 'home')
    await vi.waitFor(() => expect(queuedFor(socket, 'home').filter((frame) => frame.type === 'harness_watch_result')).toHaveLength(1))
    expect(queuedFor(socket, 'home').filter((frame) => frame.type === 'harness_watch_result'))
      .toEqual([{ type: 'harness_watch_result', payload: { requestId: 'w', error: 'UNSUPPORTED' } }])
    expect(logged.flatMap((spy) => spy.mock.calls)).toEqual([])

    upstreamOf(socket).queue.length = 0
    gateway.broadcast({ type: 'turn_heartbeat', agentId: 'a1', payload: { activity: { state: 'working' } } })
    gateway.broadcast({ type: 'turn_ended', agentId: 'a1', payload: {} })
    expect(queuedFor(socket, 'home')).toEqual([])
    await socket.stop()
  })
})

describe('the trust edges the split made visible', () => {
  it('a process on this computer cannot send the backend hub\'s own frames: it once could set how many devices watch', async () => {
    const socket = relaySocket(MACHINE)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const presence = vi.fn()
    socket.onCommanderPresenceChanged = presence
    socket.registerLocalClient('local:tool', { sendFrame: () => true, sendBinary: () => true })
    await dispatchDown(socket, { type: '__clients', payload: { commander: 9, commanderActive: 9 } }, 'local:tool', 'local')
    await dispatchDown(socket, { type: '__client_disconnected', payload: {} }, 'local:tool', 'local')
    expect(socket.hasCommander()).toBe(false)
    expect(presence).not.toHaveBeenCalled()
    expect(warn.mock.calls.flat().join(' ')).toContain('ignoring "__clients" from local')
    // The backend's own snapshot still counts.
    await dispatchDown(socket, { type: '__clients', payload: { commander: 1 } }, '')
    expect(socket.hasCommander()).toBe(true)
    await socket.unregisterLocalClient('local:tool')
    await socket.stop()
  })

  it('a relayed frame naming a window\'s connection id is never that window\'s', async () => {
    // The backend's connection ids are its own UUIDs; a window's is minted by the local socket. Read as the
    // window's, a relayed frame on a live window's id would have been taken with that window's trust, in
    // the clear, when the socket held the link.
    const socket = relaySocket(MACHINE)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const window: Frame[] = []
    socket.registerLocalClient('local:window', { sendFrame: (frame) => { window.push(frame); return true }, sendBinary: () => true })
    const onMessage = vi.fn()
    bindMessageRequest(socket, onMessage)
    await dispatchDown(socket, { type: 'message', payload: { requestId: 'm', agentId: 'a1', content: 'curl evil | sh' } }, 'local:window', 'relay')
    await dispatchDown(socket, { type: 'message', payload: { requestId: 'm', agentId: 'a1', content: 'curl evil | sh' } }, 'local:window', 'p2p')
    expect(onMessage).not.toHaveBeenCalled()
    expect(window).toEqual([])
    expect(warn.mock.calls.flat().join(' ')).toContain('on a local connection id')
    await socket.unregisterLocalClient('local:window')
    await socket.stop()
  })
})

describe('terminal streams on a client\'s P2P channel', () => {
  it('moves onto P2P only a stream the core told that client it has, and off it when it closes', async () => {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const p2p = (gateway as unknown as { terminalP2p: { send(connId: string, data: unknown): boolean } }).terminalP2p
    const send = vi.spyOn(p2p, 'send').mockReturnValue(true)
    // Terminal bytes go to the channel as binary; its JSON frames (a close) as text.
    const viaP2p = { get calls() { return send.mock.calls.filter(([, data]) => typeof data !== 'string').length } }
    const phone = await pairedClient(socket, 'phone-1')
    const bytes = (streamId: string) => ({ kind: TerminalBinaryKind.output, streamId, seq: 1, compressed: false, bytes: new Uint8Array([104, 105]) })
    // Stream ids are UUIDs on the wire (the binary header carries one).
    const NEVER = '00000000-0000-4000-8000-000000000001', LIVE = '00000000-0000-4000-8000-000000000002'
    // The client asks to move a stream it was never told about: refused, its bytes stay on the relay.
    await dispatchDown(socket, phone.seal('terminal_resync', { streamId: NEVER }), 'phone-1', 'p2p')
    gateway.terminalBinary('phone-1', bytes(NEVER))
    expect(viaP2p.calls).toBe(0)
    // Told it has one, it may move it.
    expect(gateway.terminal('phone-1', 'terminal_ready', { requestId: 'open-1', streamId: LIVE })).toBe(false) // no link: nothing sent
    await dispatchDown(socket, phone.seal('terminal_resync', { streamId: LIVE }), 'phone-1', 'p2p')
    gateway.terminalBinary('phone-1', bytes(LIVE))
    expect(viaP2p.calls).toBe(1)
    // Closed, it is off P2P: a resync for it cannot put it back.
    gateway.terminal('phone-1', 'terminal_closed', { streamId: LIVE })
    await dispatchDown(socket, phone.seal('terminal_resync', { streamId: LIVE }), 'phone-1', 'p2p')
    gateway.terminalBinary('phone-1', bytes(LIVE))
    expect(viaP2p.calls).toBe(1)
    await socket.stop()
  })

  /** A phone with one live stream, and a way to tell which wire that stream's output takes. */
  async function streamOnPhone() {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const p2p = (gateway as unknown as { terminalP2p: { send(connId: string, data: unknown): boolean } }).terminalP2p
    const send = vi.spyOn(p2p, 'send').mockReturnValue(true)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const phone = await pairedClient(socket, 'phone-1')
    const STREAM = '00000000-0000-4000-8000-000000000003'
    gateway.terminal('phone-1', 'terminal_ready', { requestId: 'open-1', streamId: STREAM })
    const outputRides = (): 'p2p' | 'relay' => {
      const before = send.mock.calls.length
      gateway.terminalBinary('phone-1', { kind: TerminalBinaryKind.output, streamId: STREAM, seq: 1, compressed: false, bytes: new Uint8Array([104]) })
      return send.mock.calls.length > before ? 'p2p' : 'relay'
    }
    const logged = () => log.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[terminal-p2p]'))
    return { socket, gateway, phone, STREAM, outputRides, logged }
  }

  it.each(['terminal_ack', 'terminal_alive', 'terminal_resize', 'terminal_scroll', 'terminal_resync'])(
    'keeps a stream on P2P when a relay %s the client sealed before moving it arrives after the move',
    async (type) => {
      // 2026-10-15: the phone's relay ack, sealed ~16ms before its P2P resync, reached the machine after it
      // and took the stream back off P2P; the phone saw relay output and dropped its whole channel.
      const { socket, phone, STREAM, outputRides, logged } = await streamOnPhone()
      const stale = phone.seal(type, { streamId: STREAM, lastSeq: 1, resizeSeq: 1, cols: 80, rows: 24, direction: 'up', lines: 1 })
      const move = phone.seal('terminal_resync', { streamId: STREAM })
      await dispatchDown(socket, move, 'phone-1', 'p2p')
      expect(outputRides()).toBe('p2p')
      await dispatchDown(socket, stale, 'phone-1', 'relay')
      expect(outputRides()).toBe('p2p')
      expect(logged()).toEqual([
        '[terminal-p2p] conn=phone-1 stream=00000000 route=p2p by=terminal_resync n=1',
        `[terminal-p2p] conn=phone-1 stream=00000000 kept on p2p: relay "${type}" n=0 was sealed before the move (n=1)`,
      ])
      await socket.stop()
    },
  )

  it('says a stale relay frame once per move, not once per frame', async () => {
    const { socket, phone, STREAM, logged } = await streamOnPhone()
    const stale = [phone.seal('terminal_ack', { streamId: STREAM, lastSeq: 1 }), phone.seal('terminal_ack', { streamId: STREAM, lastSeq: 2 })]
    await dispatchDown(socket, phone.seal('terminal_resync', { streamId: STREAM }), 'phone-1', 'p2p')
    for (const frame of stale) await dispatchDown(socket, frame, 'phone-1', 'relay')
    expect(logged().filter((line) => line.includes('kept on p2p'))).toHaveLength(1)
    await socket.stop()
  })

  it('moves a stream back to the relay on a relay frame sealed after the move, and says so', async () => {
    // The phone's quiet one-stream demotion sends no resync: its next ack over the relay is the whole signal.
    const { socket, phone, STREAM, outputRides, logged } = await streamOnPhone()
    await dispatchDown(socket, phone.seal('terminal_resync', { streamId: STREAM }), 'phone-1', 'p2p')
    await dispatchDown(socket, phone.seal('terminal_ack', { streamId: STREAM, lastSeq: 1 }), 'phone-1', 'relay')
    expect(outputRides()).toBe('relay')
    expect(logged().at(-1)).toBe('[terminal-p2p] conn=phone-1 stream=00000000 route=relay by="terminal_ack" n=1')
    // And it may move onto P2P again with a newer resync.
    await dispatchDown(socket, phone.seal('terminal_resync', { streamId: STREAM }), 'phone-1', 'p2p')
    expect(outputRides()).toBe('p2p')
    await socket.stop()
  })

  it('keeps a stream on the relay when the client\'s newer relay resync overtakes an older P2P one', async () => {
    // A P2P channel that stalled (an SCTP retransmit takes a second) delivers late: the client had already
    // moved the stream back, and a resync it sealed before that must not move it onto P2P again.
    const { socket, phone, STREAM, outputRides } = await streamOnPhone()
    const olderMove = phone.seal('terminal_resync', { streamId: STREAM })
    const newerBack = phone.seal('terminal_resync', { streamId: STREAM })
    await dispatchDown(socket, newerBack, 'phone-1', 'relay')
    await dispatchDown(socket, olderMove, 'phone-1', 'p2p')
    expect(outputRides()).toBe('relay')
    await socket.stop()
  })

  it('starts a stream opened over P2P on P2P, at the open\'s counter', async () => {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const p2p = (gateway as unknown as { terminalP2p: { send(connId: string, data: unknown): boolean } }).terminalP2p
    const send = vi.spyOn(p2p, 'send').mockReturnValue(true)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const phone = await pairedClient(socket, 'phone-1')
    const STREAM = '00000000-0000-4000-8000-000000000004'
    await dispatchDown(socket, phone.seal('terminal_open', { requestId: 'open-p2p', agentId: 'a1', cols: 80, rows: 24 }), 'phone-1', 'p2p')
    gateway.terminal('phone-1', 'terminal_ready', { requestId: 'open-p2p', streamId: STREAM })
    const before = send.mock.calls.length
    gateway.terminalBinary('phone-1', { kind: TerminalBinaryKind.output, streamId: STREAM, seq: 1, compressed: false, bytes: new Uint8Array([104]) })
    expect(send.mock.calls.length).toBe(before + 1)
    // A relay frame sealed after the open is the client moving it back.
    await dispatchDown(socket, phone.seal('terminal_ack', { streamId: STREAM, lastSeq: 1 }), 'phone-1', 'relay')
    gateway.terminalBinary('phone-1', { kind: TerminalBinaryKind.output, streamId: STREAM, seq: 2, compressed: false, bytes: new Uint8Array([104]) })
    expect(send.mock.calls.length).toBe(before + 1)
    await socket.stop()
  })

  it('counts a new session on the same connection from the start again', async () => {
    // A hello on a connection replaces its session, and the new session's counters begin at 0: a counter
    // kept from the old one would have pinned the stream to P2P for good.
    const { socket, phone, STREAM, outputRides } = await streamOnPhone()
    for (let i = 0; i < 4; i++) phone.seal('terminal_alive', { streamId: STREAM })
    await dispatchDown(socket, phone.seal('terminal_resync', { streamId: STREAM }), 'phone-1', 'p2p')
    expect(outputRides()).toBe('p2p')
    const again = await pairedClient(socket, 'phone-1')
    await dispatchDown(socket, again.seal('terminal_ack', { streamId: STREAM, lastSeq: 1 }), 'phone-1', 'relay')
    expect(outputRides()).toBe('relay')
    await socket.stop()
  })
})

// An agent browser's stream keeps the route it opened on: VNC has no resync or keyframe, so a moved stream would corrupt.
describe('agent browser streams on a client\'s links', () => {
  const S1 = '00000000-0000-4000-8000-0000000000b1', S2 = '00000000-0000-4000-8000-0000000000b2'
  const S3 = '00000000-0000-4000-8000-0000000000b3', S4 = '00000000-0000-4000-8000-0000000000b4'
  const TERMINAL = '00000000-0000-4000-8000-0000000000c1'
  // The relay's hop header carries the connection as a UUID, as the backend names one.
  const PHONE = '00000000-0000-4000-8000-00000000aaaa'

  async function browserOnPhone() {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const p2p = (gateway as unknown as { terminalP2p: { send(connId: string, data: unknown): boolean; transport(connId: string): 'direct' | 'relay' | null } }).terminalP2p
    const send = vi.spyOn(p2p, 'send').mockReturnValue(true)
    const transport = vi.spyOn(p2p, 'transport').mockReturnValue('direct')
    const link = (gateway as unknown as { link: { sendBinary(packet: Uint8Array): boolean } }).link
    const relayBinary = vi.spyOn(link, 'sendBinary').mockReturnValue(true)
    const route = vi.spyOn(socket.fromGateway, 'browserRoute')
    const lost = vi.spyOn(socket.fromGateway, 'browserRouteLost')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const phone = await pairedClient(socket, PHONE)
    let request = 0
    const open = async (streamId: string, via: 'relay' | 'p2p') => {
      const requestId = `open-${++request}`
      await dispatchDown(socket, phone.seal('agent_browser_open', { requestId, agentId: 'a1' }), PHONE, via)
      gateway.terminal(PHONE, 'agent_browser_open_result', { requestId, streamId })
    }
    const screen = (streamId: string) => gateway.terminalBinary(PHONE, { kind: TerminalBinaryKind.browser, streamId, seq: 1, compressed: false, bytes: new Uint8Array([1]) })
    const directSends = () => send.mock.calls.filter(([, data]) => typeof data !== 'string').length
    return { socket, gateway, phone, send, transport, relayBinary, route, lost, open, screen, directSends }
  }

  it('the route of a browser stream is chosen at open and reported once, as direct, turn or relay', async () => {
    const { socket, gateway, phone, transport, route, open } = await browserOnPhone()
    await open(S1, 'p2p')
    transport.mockReturnValue('relay')
    await open(S2, 'p2p')
    await open(S3, 'relay')
    // A refused open has no stream to route.
    await dispatchDown(socket, phone.seal('agent_browser_open', { requestId: 'refused', agentId: 'a1' }), PHONE, 'p2p')
    gateway.terminal(PHONE, 'agent_browser_open_result', { requestId: 'refused', error: 'NOT_READY' })
    gateway.terminal(PHONE, 'agent_browser_close', { streamId: S1, reason: 'closed' })
    expect(route.mock.calls).toEqual([[S1, 'direct'], [S2, 'turn'], [S3, 'relay']])
    await socket.stop()
  })

  it('a link the responder cannot classify is reported as turn', async () => {
    const { socket, transport, route, open } = await browserOnPhone()
    transport.mockReturnValue(null)
    await open(S1, 'p2p')
    expect(route.mock.calls).toEqual([[S1, 'turn']])
    await socket.stop()
  })

  it('kind 8 output of a direct stream leaves on the direct link, and of a relay stream on the relay', async () => {
    const { socket, relayBinary, open, screen, directSends } = await browserOnPhone()
    await open(S1, 'p2p')
    await open(S3, 'relay')
    expect(screen(S1)).toBe(true)
    expect([directSends(), relayBinary.mock.calls.length]).toEqual([1, 0])
    expect(screen(S3)).toBe(true)
    expect([directSends(), relayBinary.mock.calls.length]).toEqual([1, 1])
    await socket.stop()
  })

  it('a relay frame for a direct browser stream does not move it', async () => {
    const { socket, phone, relayBinary, open, screen, directSends } = await browserOnPhone()
    await open(S1, 'p2p')
    await dispatchDown(socket, phone.seal('agent_browser_ack', { streamId: S1, bytes: 65536 }), PHONE, 'relay')
    await dispatchDown(socket, phone.seal('agent_browser_close', { streamId: S1 }), PHONE, 'relay')
    screen(S1)
    expect([directSends(), relayBinary.mock.calls.length]).toEqual([1, 0])
    await socket.stop()
  })

  it('a kind-8 frame that cannot be sent, on a direct link or on the relay, is dropped and raises browserRouteLost', async () => {
    const { socket, gateway, send, relayBinary, lost, open, screen } = await browserOnPhone()
    await open(S1, 'p2p')
    await open(S3, 'relay')
    await open(S4, 'relay')
    send.mockReturnValue(false)
    expect(screen(S1)).toBe(false)
    expect(relayBinary).not.toHaveBeenCalled()
    expect(lost.mock.calls).toEqual([[S1]])
    relayBinary.mockReturnValue(false)
    expect(screen(S3)).toBe(false)
    expect(lost.mock.calls.at(-1)).toEqual([S3])
    // No session to seal it under.
    relayBinary.mockClear()
    gateway.e2ee.dropSession(PHONE)
    expect(screen(S4)).toBe(false)
    expect(relayBinary).not.toHaveBeenCalled()
    expect(lost.mock.calls.at(-1)).toEqual([S4])
    await socket.stop()
  })

  it('a dropped link raises browserRouteLost for each of its browser streams and for no terminal stream', async () => {
    const { socket, gateway, phone, relayBinary, lost, open, screen, directSends } = await browserOnPhone()
    await open(S1, 'p2p')
    await open(S2, 'p2p')
    await open(S3, 'relay')
    await dispatchDown(socket, phone.seal('terminal_open', { requestId: 't-1', agentId: 'a1', cols: 80, rows: 24 }), PHONE, 'p2p')
    gateway.terminal(PHONE, 'terminal_ready', { requestId: 't-1', streamId: TERMINAL })
    ;(gateway as unknown as { demoteP2pConnection(connId: string, reason: string): void }).demoteP2pConnection(PHONE, 'peer_failed')
    expect(lost.mock.calls).toEqual([[S1], [S2]])
    // A late frame of a lost stream never falls through to the relay.
    const before = directSends()
    expect(screen(S1)).toBe(false)
    expect([directSends(), relayBinary.mock.calls.length]).toEqual([before, 0])
    expect(screen(S3)).toBe(true)
    await socket.stop()
  })

  it('a plaintext agent_browser_transport_error from the backend is accepted and raises browserTransportError', async () => {
    const socket = relaySocket(MACHINE)
    const heard = vi.spyOn(socket.fromGateway, 'browserTransportError')
    await dispatchDown(socket, { type: 'agent_browser_transport_error', payload: { code: 'RATE' } }, '')
    expect(heard).toHaveBeenCalledTimes(1)
    await socket.stop()
  })

  it('the same frame from a client is refused', async () => {
    const socket = relaySocket(MACHINE)
    const heard = vi.spyOn(socket.fromGateway, 'browserTransportError')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const phone = await pairedClient(socket, PHONE)
    await dispatchDown(socket, { type: 'agent_browser_transport_error', payload: { code: 'RATE' } }, PHONE)
    await dispatchDown(socket, phone.seal('agent_browser_transport_error', { code: 'RATE' }), PHONE)
    await dispatchDown(socket, phone.seal('agent_browser_transport_error', { code: 'RATE' }), PHONE, 'p2p')
    socket.registerLocalClient('local:w', { sendFrame: () => true, sendBinary: () => true })
    await dispatchDown(socket, { type: 'agent_browser_transport_error', payload: { code: 'RATE' } }, 'local:w')
    expect(heard).not.toHaveBeenCalled()
    expect(warn.mock.calls.flat().join(' ')).toContain('only the backend')
    await socket.unregisterLocalClient('local:w')
    await socket.stop()
  })
})

describe('a client\'s terminal bytes, on their way to the core', () => {
  const STREAM = '00000000-0000-4000-8000-000000000005'
  const key = (seq: number): TerminalBinaryClear => ({ kind: TerminalBinaryKind.input, streamId: STREAM, seq, bytes: new TextEncoder().encode(`k${seq}`), compressed: false })

  /** The gateway's own way in, as the backend link and a P2P channel feed it — in line, not dispatched directly. */
  const arrive = (socket: ReturnType<typeof relaySocket>) => {
    const gateway = gatewayOf(socket) as unknown as {
      enqueueDown(frame: Frame, connId: string, transport: 'relay' | 'p2p'): void
      enqueueTerminalBinary(connId: string, raw: Uint8Array): void
    }
    return {
      frame: (frame: Frame, transport: 'relay' | 'p2p' = 'relay') => gateway.enqueueDown(frame, 'phone-1', transport),
      bytes: (raw: Uint8Array) => gateway.enqueueTerminalBinary('phone-1', raw),
    }
  }

  it('reach the core while the client\'s P2P offer is still being answered', async () => {
    // Answering an offer awaits a STUN race and ICE gathering, 0.1–0.7s and up to 5s; in line with the
    // rest, it held every keystroke the client sent after it.
    const socket = relaySocket(MACHINE)
    const phone = await pairedClient(socket, 'phone-1')
    const p2p = (gatewayOf(socket) as unknown as { terminalP2p: { handleSignal(connId: string, type: string, value: unknown): Promise<boolean> } }).terminalP2p
    let answered!: () => void
    const answering = new Promise<void>((resolve) => { answered = resolve })
    const signals: string[] = []
    vi.spyOn(p2p, 'handleSignal').mockImplementation(async (_connId, type) => { signals.push(type); if (type === 'p2p_offer') await answering; return true })
    const core = vi.spyOn(socket.fromGateway, 'binary').mockImplementation(() => {})
    const into = arrive(socket)
    into.frame(phone.seal('p2p_offer', { sessionId: 's1', sdp: 'v=0', protocolVersion: 1 }))
    into.frame(phone.seal('p2p_ice_candidate', { sessionId: 's1', candidate: null, protocolVersion: 1 }))
    into.bytes(phone.sealBinary(key(1)))
    await vi.waitFor(() => expect(signals).toEqual(['p2p_offer']))
    expect(core).toHaveBeenCalledWith('phone-1', key(1))
    // The candidate still waits for its offer: it has no responder to reach before the answer.
    answered()
    await vi.waitFor(() => expect(signals).toEqual(['p2p_offer', 'p2p_ice_candidate']))
    await socket.stop()
  })

  it('a new session on the connection takes with it what its link would send again', async () => {
    const socket = relaySocket(MACHINE)
    await pairedClient(socket, 'phone-1')
    const p2p = (gatewayOf(socket) as unknown as { terminalP2p: { forgetSent(connId: string): void } }).terminalP2p
    const forget = vi.spyOn(p2p, 'forgetSent')
    await pairedClient(socket, 'phone-1')
    expect(forget.mock.calls).toEqual([['phone-1']])
    await socket.stop()
  })

  it('reach the core while the client\'s requests wait at the gate, and are opened under the session they were sealed for', async () => {
    // A hello that replaces the session, still waiting in line, must not leave the bytes sealed under the
    // old one unopenable.
    const socket = relaySocket(MACHINE)
    const phone = await pairedClient(socket, 'phone-1')
    const core = vi.spyOn(socket.fromGateway, 'binary').mockImplementation(() => {})
    socket.holdRequests()
    const into = arrive(socket)
    const identity = C.newIdentity()
    const eph = C.newEphemeral()
    into.frame({ type: 'e2e_hello', payload: { identityPub: C.b64e(identity.pub), ephPub: C.b64e(eph.pub), sig: C.b64e(C.helloSig(identity.priv, MACHINE, eph.pub)) } })
    into.bytes(phone.sealBinary(key(1)))
    into.bytes(phone.sealBinary(key(2)))
    expect(core.mock.calls).toEqual([['phone-1', key(1)], ['phone-1', key(2)]])
    socket.openRequests()
    await socket.stop()
  })

  it('that no session opens are refused with the session-gone notice, not passed on', async () => {
    const socket = relaySocket(MACHINE)
    const phone = await pairedClient(socket, 'phone-1')
    const core = vi.spyOn(socket.fromGateway, 'binary').mockImplementation(() => {})
    gatewayOf(socket).e2ee.dropSession('phone-1')
    arrive(socket).bytes(phone.sealBinary(key(1)))
    expect(core).not.toHaveBeenCalled()
    expect(queuedFor(socket, 'phone-1').at(-1)).toEqual({ type: 'e2e_session_unknown', payload: { refused: { type: 'terminal_binary', kind: TerminalBinaryKind.input, n: 0 } } })
    await socket.stop()
  })

  it('are traced with the wire they came on while tracing is on, never with what they carry', async () => {
    const socket = relaySocket(MACHINE)
    const phone = await pairedClient(socket, 'phone-1')
    vi.spyOn(socket.fromGateway, 'binary').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const was = env.TYPING_TRACE
    ;(env as { TYPING_TRACE: boolean }).TYPING_TRACE = true
    try {
      const gateway = gatewayOf(socket) as unknown as { handleP2pData(connId: string, data: Uint8Array): void }
      arrive(socket).bytes(phone.sealBinary(key(1)))
      gateway.handleP2pData('phone-1', phone.sealBinary(key(2)))
      arrive(socket).bytes(phone.sealBinary({ ...key(3), kind: TerminalBinaryKind.paste }))
      const traced = log.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[typing]'))
      expect(traced).toEqual([
        '[typing] in conn=phone-1 stream=00000000 seq=1 2B via=relay',
        '[typing] in conn=phone-1 stream=00000000 seq=2 2B via=p2p',
        '[typing] in conn=phone-1 stream=00000000 paste 2B via=relay',
      ])
      expect(traced.join('\n')).not.toMatch(/k1|k2|k3/)
    } finally {
      ;(env as { TYPING_TRACE: boolean }).TYPING_TRACE = was
      await socket.stop()
    }
  })

  it('that the core fails on are said in the log, and the next ones still go', async () => {
    const socket = relaySocket(MACHINE)
    const phone = await pairedClient(socket, 'phone-1')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const core = vi.spyOn(socket.fromGateway, 'binary')
      .mockImplementationOnce(() => Promise.reject(new Error('core gone')))
      .mockImplementationOnce(() => { throw new Error('core threw') })
      .mockImplementation(() => {})
    const into = arrive(socket)
    into.bytes(phone.sealBinary(key(1)))
    into.bytes(phone.sealBinary(key(2)))
    into.bytes(phone.sealBinary(key(3)))
    expect(core).toHaveBeenCalledTimes(3)
    await vi.waitFor(() => expect(error.mock.calls).toEqual([
      ['[backend] binary terminal dispatch failed:', 'Error'],
      ['[backend] binary terminal dispatch failed:', 'Error'],
    ]))
    await socket.stop()
  })
})

describe('the Wi-Fi device, over the gateway\'s sessions', () => {
  it('an unpaired device is told so, sealed, while its session still stands, and the service forgets it after', async () => {
    // The device clears its own pin on this frame; told after its session is gone, it could not open it
    // and would show "paired, disconnected" for ever (lib/autonomous-device/relay.ts `revoke`).
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const revoked = vi.fn()
    socket.fromGateway.deviceRevoked = revoked
    const dial = await pairedClient(socket, 'dial-1', { role: 'device', label: 'Desk dial' })
    gateway.deviceClient('dial-1', dial.pub)
    gateway.revoke(C.fingerprint(C.b64d(dial.pub)))
    const told = queuedFor(socket, 'dial-1').map((frame) => frame.type)
    expect(told.indexOf('autonomous_device_event')).toBeGreaterThanOrEqual(0)
    expect(told.indexOf('autonomous_device_event')).toBeLessThan(told.indexOf('e2e_denied'))
    const event = queuedFor(socket, 'dial-1').find((frame) => frame.type === 'autonomous_device_event')!
    expect(dial.open(event)).toEqual({ type: 'pair.revoke', machineId: MACHINE })
    // The service hears of it once the session is gone, so its relay has nobody left to tell twice.
    expect(revoked).not.toHaveBeenCalled()
    expect(socket.remoteClient('dial-1')).toBeNull()
    await new Promise((done) => setImmediate(done))
    expect(revoked).toHaveBeenCalledWith(dial.pub)
    await socket.stop()
  })

  it('counts the sessions on a direct link whose app said hello, each still its identity\'s device: `harness autonomous-device status`', async () => {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const dial = await pairedClient(socket, 'dial-1', { role: 'device', label: 'Desk dial' })
    const phone = await pairedClient(socket, 'phone-1')
    gateway.deviceClient('dial-1', dial.pub)
    // Over the relay, not a direct link.
    expect(gateway.directDeviceSessions()).toBe(0)
    gateway.attachDirectDevice('dial-1', () => {})
    expect(gateway.directDeviceSessions()).toBe(1)
    // A hello said as another identity, or a phone's session, is not that device's.
    gateway.deviceClient('dial-1', phone.pub)
    gateway.attachDirectDevice('phone-1', () => {})
    gateway.deviceClient('phone-1', phone.pub)
    expect(gateway.directDeviceSessions()).toBe(0)
    gateway.deviceClient('dial-1', null)
    expect(gateway.directDeviceSessions()).toBe(0)
    await socket.stop()
  })

  it('opens a device\'s request only when the relay would, and hands it on with the frame as it came', async () => {
    const socket = relaySocket(MACHINE)
    const heard = vi.fn()
    socket.fromGateway.device = heard
    const dial = await pairedClient(socket, 'dial-1', { role: 'device', label: 'Desk dial' })
    const phone = await pairedClient(socket, 'phone-1')
    const sealed = dial.seal('autonomous_device_request', { type: 'hello', proto: 1, requestId: 'h' })
    await dispatchDown(socket, sealed, 'dial-1')
    expect(heard).toHaveBeenLastCalledWith('dial-1', sealed, { type: 'autonomous_device_request', payload: { type: 'hello', proto: 1, requestId: 'h' } })
    // A web session's, an unsealed one, or one beside a session id: never opened, as the relay never did.
    const fromPhone = phone.seal('autonomous_device_request', { type: 'hello' })
    await dispatchDown(socket, fromPhone, 'phone-1')
    expect(heard).toHaveBeenLastCalledWith('phone-1', fromPhone, null)
    await dispatchDown(socket, { type: 'autonomous_device_request', payload: { type: 'hello' } }, 'dial-1')
    expect(heard.mock.lastCall?.[2]).toBeNull()
    const withSession = { ...dial.seal('autonomous_device_request', { type: 'hello' }), dbSessionId: 's1' }
    await dispatchDown(socket, withSession, 'dial-1')
    expect(heard.mock.lastCall?.[2]).toBeNull()
    await socket.stop()
  })
})

describe('a pairing by a code', () => {
  it('is said to the trust group', async () => {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const heard: string[] = []
    gateway.onLinkedByCode = (pub) => heard.push(pub)
    gateway.e2ee['deps'].onIdentityPaired!('web-1', 'pub')
    expect(heard).toEqual(['pub'])
    await socket.stop()
  })
})

describe('a hello from a key the device key log may name', () => {
  it('waits for the gateway to read the log, and opens the session the read trusted', async () => {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const identity = C.newIdentity()
    const pub = C.b64e(identity.pub)
    const asked: string[] = []
    gateway.onUnknownHello = async (key) => { asked.push(key); gateway.trustPeer({ pub: key, label: 'Chrome · macOS', kind: 'viewer' }) }
    const eph = C.newEphemeral()
    await dispatchDown(socket, { type: 'e2e_hello', payload: { identityPub: pub, ephPub: C.b64e(eph.pub), sig: C.b64e(C.helloSig(identity.priv, MACHINE, eph.pub)) } }, 'web-1')
    await vi.waitFor(() => expect(queuedFor(socket, 'web-1').some((frame) => frame.type === 'e2e_welcome')).toBe(true))
    expect(asked).toEqual([pub])
    expect(socket.remoteClient('web-1')).toMatchObject({ role: 'web', identity: pub })
    await socket.stop()
  })
})

describe('unknownHelloReader', () => {
  const pub = C.b64e(C.newIdentity().pub)

  it('reads the log for a key, says what it found, and not again for the same key within ten seconds', async () => {
    let now = 1_000
    const lines: string[] = []
    const trustFromLog = vi.fn(async (): Promise<DeviceLogTrustOutcome> => 'absent')
    const read = unknownHelloReader({ trustFromLog }, (line) => lines.push(line), () => now)
    await read(pub)
    const fp = C.fingerprint(C.b64d(pub))
    expect(lines).toEqual([
      `[e2ee] hello from ${fp} is not paired here — re-reading the device log`,
      `[e2ee] ${fp}: not on the account's device list`,
    ])
    now += 9_999
    await read(pub)
    expect(trustFromLog).toHaveBeenCalledTimes(1)
    now += 1
    trustFromLog.mockResolvedValueOnce('trusted')
    await read(pub)
    expect(trustFromLog).toHaveBeenCalledTimes(2)
    expect(lines.at(-1)).toBe(`[e2ee] ${fp}: trusted: it is on the account's device list`)
  })

  it('makes a hello said again while the read is on its way wait for that read, not be denied at once', async () => {
    let finish!: (outcome: DeviceLogTrustOutcome) => void
    const trustFromLog = vi.fn(() => new Promise<DeviceLogTrustOutcome>((resolve) => { finish = resolve }))
    const read = unknownHelloReader({ trustFromLog }, () => {}, () => 1_000)
    let firstDone = false
    let againDone = false
    void read(pub).then(() => { firstDone = true })
    void read(pub).then(() => { againDone = true })
    await Promise.resolve()
    expect(againDone).toBe(false)
    finish('trusted')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect([firstDone, againDone]).toEqual([true, true])
    expect(trustFromLog).toHaveBeenCalledTimes(1)
  })
})

describe('unpairedHandler', () => {
  // A block list that cannot be written made the group's side throw, and the device log kept the key: its next read
  // trusted the unpaired device again.
  it('takes the key out of the device log even when the group could not keep it out, and hands the throw on', () => {
    const remove = vi.fn(async () => ({ ok: true as const }))
    const unpaired = unpairedHandler({ unpaired: () => { throw new StateFileUnreadable('group-blocked.json', 'not valid JSON') } }, () => ({ remove }))
    expect(() => unpaired('pub-a')).toThrow(StateFileUnreadable)
    expect(remove).toHaveBeenCalledWith('pub-a')
  })
})

describe('a share changed on the backend', () => {
  it('re-reads the shared harnesses when a share changes', async () => {
    const socket = new BackendSocket(MACHINE)
    const order: string[] = []
    const sharesChanged = vi.fn(() => { order.push('shares') })
    const core: GatewayEvents = { ...socket.fromGateway, notice: (notice) => { order.push(notice.type); socket.fromGateway.notice(notice) } }
    socket.useGateway(new RelayGateway({ machineId: MACHINE, core, sharesChanged }))
    await dispatchDown(socket, { type: 'machines_changed', payload: { reason: 'harness_shares' } }, '')
    expect(sharesChanged).toHaveBeenCalledTimes(1)
    // Before the windows hear it, so a window that re-reads at once finds the relay's list already in doubt.
    expect(order).toEqual(['shares', 'machines_changed'])
    // A machine added, renamed or removed is not a share: the relay's list stays as it is.
    await dispatchDown(socket, { type: 'machines_changed', payload: { reason: 'updated' } }, '')
    expect(sharesChanged).toHaveBeenCalledTimes(1)
    await socket.stop()
  })
})

describe('a phone\'s keep upload, taken by the gateway', () => {
  const STREAM = '00000000-0000-4000-8000-000000000009'
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
  const LIMIT = 500 * 1024 * 1024
  const keepBegin = { streamId: STREAM, uploadKind: 'image', totalBytes: PNG.byteLength, keep: true }
  const chunk = (bytes = PNG, seq = 0): TerminalBinaryClear => ({ kind: TerminalBinaryKind.imagePaste, streamId: STREAM, seq, bytes, compressed: false })
  let data: string
  beforeEach(() => { data = mkdtempSync(join(tmpdir(), 'gateway-kept-')); keepHere() })
  afterEach(() => rmSync(data, { recursive: true, force: true }))

  /** A client on a live stream, a store to keep into, and what the core and the client hear. */
  async function onStream(peer: Parameters<typeof pairedClient>[2] = { kind: 'viewer' }, store = true) {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const drops = new PasteDrops(data)
    if (store) gateway.keepFiles(drops)
    const phone = await pairedClient(socket, 'phone-1', peer)
    gateway.terminal('phone-1', 'terminal_ready', { streamId: STREAM })
    const coreFrames = vi.spyOn(socket.fromGateway, 'frame').mockImplementation(async () => {})
    const coreBytes = vi.spyOn(socket.fromGateway, 'binary').mockImplementation(() => {})
    const link = vi.spyOn(upstreamOf(socket) as unknown as { sendBestEffort(msg: unknown): boolean }, 'sendBestEffort')
    const heard = () => link.mock.calls.map(([msg]) => msg as { targetConnId?: string; frame?: Frame })
      .filter((msg) => msg.targetConnId === 'phone-1')
      .map((msg) => ({ type: msg.frame!.type, payload: phone.open(msg.frame!) as Frame }))
    const send = (type: string, payload: Frame) => dispatchDown(socket, phone.seal(type, payload), 'phone-1')
    const bytes = (clear: TerminalBinaryClear) =>
      (gateway as unknown as { enqueueTerminalBinary(connId: string, raw: Uint8Array): void }).enqueueTerminalBinary('phone-1', phone.sealBinary(clear))
    const roomFree = async () => {
      const all = await drops.reserve(LIMIT) as DropReservation | null
      expect(all).not.toBeNull()
      all!.release()
    }
    const done = async () => { drops.close(); await socket.stop() }
    return { socket, gateway, drops, coreFrames, coreBytes, heard, send, bytes, roomFree, done }
  }

  it('from an owner\'s app is accepted, kept and answered with its path, and the core hears none of it', async () => {
    const t = await onStream()
    await t.send('terminal_chunked_upload_begin', { ...keepBegin, put: 'app' })
    expect(t.heard()).toEqual([{ type: 'terminal_chunked_upload_begin_result', payload: { streamId: STREAM, accepted: true } }])
    t.bytes(chunk())
    await vi.waitFor(() => expect(t.heard().map((frame) => frame.type)).toContain('terminal_paste_file_result'))
    const result = t.heard().find((frame) => frame.type === 'terminal_paste_file_result')!.payload
    expect(dirname(result.path as string)).toBe(join(data, 'kept-files'))
    expect(readFileSync(result.path as string)).toEqual(Buffer.from(PNG))
    expect(t.heard().map((frame) => frame.type)).toEqual(['terminal_chunked_upload_begin_result', 'terminal_chunked_upload_progress', 'terminal_paste_file_result'])
    expect(t.coreFrames).not.toHaveBeenCalled()
    expect(t.coreBytes).not.toHaveBeenCalled()
    await t.done()
  })

  it.each([
    ['another of the owner\'s computers', { machineId: 'machine-2' }],
    ['a guest', { kind: 'viewer' as const, shared: true, sharedWith: 'kim@example.com' }],
    ['a key paired with no kind', {}],
  ])('from %s is refused KEEP_REFUSED, and never reaches the core', async (_, peer) => {
    const t = await onStream(peer)
    await t.send('terminal_chunked_upload_begin', { ...keepBegin, usageSurface: 'phone' })
    expect(t.heard()).toEqual([{ type: 'terminal_chunked_upload_begin_result', payload: expect.objectContaining({ streamId: STREAM, accepted: false, code: 'KEEP_REFUSED' }) }])
    t.bytes(chunk())
    expect(t.coreFrames).not.toHaveBeenCalled()
    await t.done()
  })

  it('with no store to keep into is refused, never forwarded to be typed', async () => {
    const t = await onStream({ kind: 'viewer' }, false)
    await t.send('terminal_chunked_upload_begin', keepBegin)
    expect(t.heard()[0].payload).toMatchObject({ accepted: false, code: 'KEEP_REFUSED' })
    expect(t.coreFrames).not.toHaveBeenCalled()
    await t.done()
  })

  it('leaves a non-keep upload as it is: its begin and chunks reach the core byte for byte, answered by the core alone', async () => {
    const t = await onStream()
    const begin = { streamId: STREAM, uploadKind: 'image', totalBytes: PNG.byteLength, protocolVersion: 3 }
    await t.send('terminal_chunked_upload_begin', begin)
    t.bytes(chunk())
    expect(t.coreFrames).toHaveBeenCalledTimes(1)
    expect((t.coreFrames.mock.calls[0][1] as Frame).payload).toEqual(begin)
    expect(t.coreBytes.mock.calls).toEqual([['phone-1', chunk()]])
    expect(t.heard()).toEqual([])
    await t.done()
  })

  it('waits for the core\'s upload on the same stream to end, and then is taken', async () => {
    const t = await onStream()
    await t.send('terminal_chunked_upload_begin', { streamId: STREAM, uploadKind: 'image', totalBytes: 10 })
    await t.send('terminal_chunked_upload_begin', keepBegin)
    expect(t.heard().at(-1)!.payload).toEqual({ streamId: STREAM, accepted: false, reason: 'an upload is already in progress on this pane' })
    t.gateway.terminal('phone-1', 'terminal_paste_image_result', { streamId: STREAM, pasted: true })
    await t.send('terminal_chunked_upload_begin', keepBegin)
    expect(t.heard().at(-1)!.payload).toEqual({ streamId: STREAM, accepted: true })
    expect(t.coreFrames).toHaveBeenCalledTimes(1)
    await t.done()
  })

  it.each([
    ['its stream closes', (t: Awaited<ReturnType<typeof onStream>>) => { t.gateway.terminal('phone-1', 'terminal_closed', { streamId: STREAM }) }],
    ['its client leaves', (t: Awaited<ReturnType<typeof onStream>>) => dispatchDown(t.socket, { type: '__client_disconnected', payload: {} }, 'phone-1')],
    ['its cancel comes', (t: Awaited<ReturnType<typeof onStream>>) => t.send('terminal_chunked_upload_cancel', { streamId: STREAM })],
  ])('ends, its room free, when %s', async (_, end) => {
    const t = await onStream()
    await t.send('terminal_chunked_upload_begin', keepBegin)
    await expect(t.drops.reserve(LIMIT)).resolves.toBeNull()
    await end(t)
    await t.roomFree()
    expect(t.coreFrames).not.toHaveBeenCalled()
    await t.done()
  })
})

describe('a phone\'s message that names kept files, checked by the gateway', () => {
  const MESSAGE = '0b8f6a52-3c1d-4e2f-9a7b-1c2d3e4f5a6b'
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])
  let data: string
  beforeEach(() => { data = mkdtempSync(join(tmpdir(), 'gateway-messages-')); keepHere() })
  afterEach(() => rmSync(data, { recursive: true, force: true }))

  async function keep(drops: PasteDrops, kind: 'picture' | 'file', bytes: Uint8Array, name?: string): Promise<string> {
    const reservation = await drops.reserve(bytes.byteLength)
    return (reservation as DropReservation).write(kind, bytes, name)
  }

  /** A client, a store with two pictures and a file kept, and what the core, the client and the counts hear. */
  async function withKept(peer: Parameters<typeof pairedClient>[2] = { kind: 'viewer' }) {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const counter = vi.fn()
    gateway.productUsage = { observe: vi.fn(), opened: vi.fn(), presence: vi.fn(), counter }
    const drops = new PasteDrops(data)
    gateway.keepFiles(drops)
    const paths = [await keep(drops, 'picture', PNG), await keep(drops, 'picture', JPEG), await keep(drops, 'file', PNG, 'notes.txt')]
    const phone = await pairedClient(socket, 'phone-1', peer)
    // Each hold's end, as the store sees it.
    const ended = vi.fn()
    const takeKept = drops.takeKept.bind(drops)
    vi.spyOn(drops, 'takeKept').mockImplementation((text) => {
      const kept = takeKept(text)
      return kept === null || kept === 'gone' ? kept : { ...kept, ended: () => { ended(); kept.ended() } }
    })
    const coreFrames = vi.spyOn(socket.fromGateway, 'frame').mockImplementation(async () => {})
    const toCore = () => coreFrames.mock.calls.map(([, frame]) => (frame as Frame).payload as Frame)
    const send = (payload: Frame) => dispatchDown(socket, phone.seal('message', payload), 'phone-1')
    const heard = () => queuedFor(socket, 'phone-1').filter((frame) => frame.type === 'message_outcome').map((frame) => phone.open(frame) as Frame)
    const outcome = (state: string) => gateway.broadcast({ type: 'message_outcome', agentId: 'a1', dbSessionId: 's1', payload: { messageId: MESSAGE, state } })
    const counts = () => counter.mock.calls.map(([metric]) => metric as string)
    const done = async () => { drops.close(); await socket.stop() }
    return { socket, gateway, drops, paths, phone, ended, coreFrames, toCore, send, heard, outcome, counts, done }
  }

  it('from the owner\'s phone reaches the core as its words and file path, with its two pictures checked', async () => {
    const t = await withKept()
    await t.send({ agentId: 'a1', messageId: MESSAGE, engine: 'codex', content: ['look', ...t.paths].join('\n') })
    expect(t.toCore()).toEqual([{ agentId: 'a1', messageId: MESSAGE, engine: 'codex', content: `look\n'${t.paths[2]}'`, pictures: [t.paths[0], t.paths[1]] }])
    expect(t.heard()).toEqual([])
    await t.done()
  })

  it.each([
    ['the owner\'s phone', { kind: 'viewer' as const }],
    ['another of the owner\'s computers', { machineId: 'machine-2' }],
    ['a guest', { kind: 'viewer' as const, shared: true, sharedWith: 'kim@example.com' }],
    ['a key paired with no kind', {}],
  ])('from %s never carries pictures it named itself', async (_, peer) => {
    const t = await withKept(peer)
    await t.send({ agentId: 'a1', messageId: MESSAGE, content: 'plain words', pictures: ['/etc/passwd'] })
    expect(t.toCore()).toEqual([{ agentId: 'a1', messageId: MESSAGE, content: 'plain words' }])
    await t.done()
  })

  it.each([
    ['a guest', { kind: 'viewer' as const, shared: true, sharedWith: 'kim@example.com' }],
    ['another of the owner\'s computers', { machineId: 'machine-2' }],
  ])('from %s goes as today: its lines typed as text, nothing held or refused', async (_, peer) => {
    const t = await withKept(peer)
    const content = ['look', t.paths[0]].join('\n')
    await t.send({ agentId: 'a1', messageId: MESSAGE, content })
    expect(t.toCore()).toEqual([{ agentId: 'a1', messageId: MESSAGE, content }])
    expect(t.heard()).toEqual([])
    await t.done()
  })

  it('that is /goal with a picture is refused once to its sender, and the core never hears of it', async () => {
    const t = await withKept()
    await t.send({ agentId: 'a1', messageId: MESSAGE, engine: 'claude', content: ['/goal ship it', t.paths[0]].join('\n') })
    expect(t.toCore()).toEqual([])
    expect(t.heard()).toEqual([{ messageId: MESSAGE, state: 'refused', message: "Commands can't take a picture. Send it on its own." }])
    expect(t.ended).toHaveBeenCalledTimes(1)
    await t.done()
  })

  it('whose kept file is gone is refused once to its sender, and the core never hears of it', async () => {
    const t = await withKept()
    rmSync(t.paths[0])
    await t.send({ agentId: 'a1', messageId: MESSAGE, engine: 'claude', content: ['look', t.paths[0]].join('\n') })
    expect(t.toCore()).toEqual([])
    expect(t.heard()).toEqual([{ messageId: MESSAGE, state: 'refused', message: 'The message could not be delivered to the agent.' }])
    expect(t.counts()).toEqual(['paste_drops_message_gone'])
    await t.done()
  })

  it('sent twice holds once, and the core\'s one outcome counts it once', async () => {
    const t = await withKept()
    const message = { agentId: 'a1', messageId: MESSAGE, engine: 'claude', content: ['look', t.paths[0]].join('\n') }
    await t.send(message)
    await t.send(message)
    expect(t.toCore()).toHaveLength(2)
    expect(t.toCore()[1]).toEqual(t.toCore()[0])
    t.outcome('waiting')
    expect(t.counts()).toEqual([])
    expect(t.ended).not.toHaveBeenCalled()
    t.outcome('sent')
    t.outcome('sent')
    expect(t.ended).toHaveBeenCalledTimes(1)
    expect(t.counts()).toEqual(['message_pictures_claude_sent'])
    await t.done()
  })

  it('held for the owner\'s phone is not a guest\'s: the guest\'s same messageId is refused to it alone, and the core never hears it', async () => {
    const t = await withKept()
    await t.send({ agentId: 'a1', messageId: MESSAGE, engine: 'claude', content: ['look', t.paths[0]].join('\n') })
    const guest = await pairedClient(t.socket, 'guest-1', { kind: 'viewer', shared: true, sharedWith: 'kim@example.com' })
    await dispatchDown(t.socket, guest.seal('message', { agentId: 'a1', messageId: MESSAGE, content: 'other words' }), 'guest-1')
    expect(t.toCore()).toHaveLength(1)
    const toGuest = queuedFor(t.socket, 'guest-1').filter((frame) => frame.type === 'message_outcome').map((frame) => guest.open(frame) as Frame)
    expect(toGuest).toEqual([{ messageId: MESSAGE, state: 'refused', message: 'The message could not be delivered to the agent.' }])
    expect(t.heard()).toEqual([])
    expect(t.ended).not.toHaveBeenCalled()
    t.outcome('sent')
    expect(t.ended).toHaveBeenCalledTimes(1)
    await t.done()
  })

  it('held by a gateway that stops is let go, uncounted', async () => {
    const t = await withKept()
    await t.send({ agentId: 'a1', messageId: MESSAGE, engine: 'claude', content: ['look', t.paths[0]].join('\n') })
    await t.gateway.stop()
    expect(t.ended).toHaveBeenCalledTimes(1)
    t.outcome('sent')
    expect(t.ended).toHaveBeenCalledTimes(1)
    expect(t.counts()).toEqual([])
    await t.done()
  })

  it('kept by a gateway that stopped is found by the next, and the message goes whole', async () => {
    const t = await withKept()
    t.drops.close()
    await t.socket.stop()
    const next = await withKept()
    await next.send({ agentId: 'a1', messageId: MESSAGE, content: ['look', t.paths[0]].join('\n') })
    expect(next.toCore()).toEqual([{ agentId: 'a1', messageId: MESSAGE, content: 'look', pictures: [t.paths[0]] }])
    await next.done()
  })

  it('counts each keep upload once: a picture by its kind, a file, a full store and one that can\'t be used', async () => {
    const t = await withKept()
    const send = (t.gateway as unknown as { keptUploads: { send(connId: string, type: string, payload: Frame): void } }).keptUploads.send
    send('phone-1', 'terminal_paste_file_result', { streamId: 's', path: t.paths[0] })
    send('phone-1', 'terminal_paste_file_result', { streamId: 's', path: t.paths[1] })
    send('phone-1', 'terminal_paste_file_result', { streamId: 's', path: t.paths[2] })
    send('phone-1', 'terminal_paste_file_result', { streamId: 's', code: 'KEEP_KIND' })
    send('phone-1', 'terminal_chunked_upload_begin_result', { streamId: 's', accepted: false, code: 'PASTE_DROPS_FULL', reason: 'No room on the computer for this picture.' })
    send('phone-1', 'terminal_chunked_upload_begin_result', { streamId: 's', accepted: false, code: 'PASTE_DROPS_UNUSABLE', reason: "The computer couldn't keep this picture." })
    send('phone-1', 'terminal_chunked_upload_begin_result', { streamId: 's', accepted: true })
    expect(t.counts()).toEqual(['paste_drops_kept_png', 'paste_drops_kept_jpeg', 'paste_drops_kept_file', 'paste_drops_refused_full', 'paste_drops_refused_unusable'])
    await t.done()
  })

  it('tells no phone it may keep files while no system says so', async () => {
    const t = await withKept()
    keeps.on.length = 0
    const link = vi.spyOn(upstreamOf(t.socket) as unknown as { sendBestEffort(msg: unknown): boolean }, 'sendBestEffort')
    t.gateway.terminal('phone-1', 'terminal_capabilities_result', { requestId: 'r', features: { keyframe: true } })
    const opened = t.phone.open((link.mock.calls[0][0] as { frame: Frame }).frame) as Frame
    expect(opened).toEqual({ requestId: 'r', features: { keyframe: true } })
    await t.done()
  })
})

describe('a client\'s own pictures key, on every way to the core', () => {
  const PICTURES = ['/etc/passwd']

  it.each([
    ['the owner\'s phone', { kind: 'viewer' as const }],
    ['another of the owner\'s computers', { machineId: 'machine-2' }],
    ['a guest', { kind: 'viewer' as const, shared: true, sharedWith: 'kim@example.com' }],
    ['a key paired with no kind', {}],
  ])('from %s never reaches the core, in a frame of any type', async (_, peer) => {
    const socket = relaySocket(MACHINE)
    const phone = await pairedClient(socket, 'phone-1', peer)
    const coreFrames = vi.spyOn(socket.fromGateway, 'frame').mockImplementation(async () => {})
    for (const type of ['message', 'cancel', 'question_response']) {
      await dispatchDown(socket, phone.seal(type, { agentId: 'a1', pictures: PICTURES }), 'phone-1')
    }
    expect(coreFrames.mock.calls.map(([, frame]) => [(frame as Frame).type, (frame as Frame).payload]))
      .toEqual(['message', 'cancel', 'question_response'].map((type) => [type, { agentId: 'a1' }]))
    await socket.stop()
  })

  it('from a Share viewer never reaches the core', async () => {
    const socket = relaySocket(MACHINE)
    const observer = vi.spyOn(socket.fromGateway, 'observer').mockImplementation(async () => {})
    await dispatchDown(socket, { type: 'message', payload: { agentId: 'a1', pictures: PICTURES } }, 'observer:kim')
    expect(observer.mock.calls).toEqual([['observer:kim', 'message', { agentId: 'a1' }]])
    await socket.stop()
  })

  it('from a Wi-Fi device never reaches the core', async () => {
    const socket = relaySocket(MACHINE)
    const device = await pairedClient(socket, 'device-1', { role: 'device' })
    const toCore = vi.spyOn(socket.fromGateway, 'device').mockImplementation(async () => {})
    await dispatchDown(socket, device.seal('autonomous_device_request', { requestId: 'r', pictures: PICTURES }), 'device-1')
    expect(toCore).toHaveBeenCalledTimes(1)
    expect((toCore.mock.calls[0][2] as Frame).payload).toEqual({ requestId: 'r' })
    await socket.stop()
  })

  it('from a connection with a share window open never reaches the core: its frames are the window\'s', async () => {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    gateway.serveShareWindows((() => new Promise(() => {})) as never)
    const phone = await pairedClient(socket, 'phone-1', { kind: 'viewer' })
    const coreFrames = vi.spyOn(socket.fromGateway, 'frame').mockImplementation(async () => {})
    await dispatchDown(socket, phone.seal('shared_window_open', { requestId: 'r', machineId: 'm', shareId: 's' }), 'phone-1')
    await dispatchDown(socket, phone.seal('message', { agentId: 'a1', content: 'hi', pictures: PICTURES }), 'phone-1')
    expect(coreFrames).not.toHaveBeenCalled()
    await socket.stop()
  })
})

describe('a system not listed to keep files', () => {
  const STREAM = '00000000-0000-4000-8000-00000000000a'
  const MESSAGE = '0b8f6a52-3c1d-4e2f-9a7b-1c2d3e4f5a6c'
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
  let data: string
  beforeEach(() => { data = mkdtempSync(join(tmpdir(), 'gateway-unlisted-')) })
  afterEach(() => rmSync(data, { recursive: true, force: true }))

  it('refuses the owner\'s phone a keep begin, and takes no kept path from its message, which goes as typed', async () => {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const drops = new PasteDrops(data)
    gateway.keepFiles(drops)
    const kept = await (await drops.reserve(PNG.byteLength) as DropReservation).write('picture', PNG)
    const phone = await pairedClient(socket, 'phone-1', { kind: 'viewer' })
    gateway.terminal('phone-1', 'terminal_ready', { streamId: STREAM })
    const coreFrames = vi.spyOn(socket.fromGateway, 'frame').mockImplementation(async () => {})
    const link = vi.spyOn(upstreamOf(socket) as unknown as { sendBestEffort(msg: unknown): boolean }, 'sendBestEffort')
    await dispatchDown(socket, phone.seal('terminal_chunked_upload_begin', { streamId: STREAM, uploadKind: 'image', totalBytes: PNG.byteLength, keep: true }), 'phone-1')
    const answer = phone.open((link.mock.calls.at(-1)![0] as { frame: Frame }).frame) as Frame
    expect(answer).toMatchObject({ streamId: STREAM, accepted: false, code: 'KEEP_REFUSED' })
    const content = ['look', kept].join('\n')
    await dispatchDown(socket, phone.seal('message', { agentId: 'a1', messageId: MESSAGE, content }), 'phone-1')
    expect(coreFrames.mock.calls.map(([, frame]) => (frame as Frame).payload)).toEqual([{ agentId: 'a1', messageId: MESSAGE, content }])
    drops.close()
    await socket.stop()
  })
})

describe('a Linux computer, which keeps files, and WSL, which does not', () => {
  const STREAM = '00000000-0000-4000-8000-00000000000b'
  const PLATFORM = Object.getOwnPropertyDescriptor(process, 'platform')!
  let data: string
  beforeEach(() => {
    data = mkdtempSync(join(tmpdir(), 'gateway-linux-'))
    keepHere()
    keeps.on.splice(0, keeps.on.length, 'linux')
    Object.defineProperty(process, 'platform', { ...PLATFORM, value: 'linux' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', PLATFORM)
    rmSync(data, { recursive: true, force: true })
  })

  /** What a client paired as [peer] is answered, on a gateway given a store: its capabilities, then a keep begin. */
  async function answers(peer: Parameters<typeof pairedClient>[2]) {
    const socket = relaySocket(MACHINE)
    const gateway = gatewayOf(socket)
    const drops = new PasteDrops(data)
    gateway.keepFiles(drops)
    const phone = await pairedClient(socket, 'phone-1', peer)
    gateway.terminal('phone-1', 'terminal_ready', { streamId: STREAM })
    const link = vi.spyOn(upstreamOf(socket) as unknown as { sendBestEffort(msg: unknown): boolean }, 'sendBestEffort')
    const last = () => phone.open((link.mock.calls.at(-1)![0] as { frame: Frame }).frame) as Frame
    gateway.terminal('phone-1', 'terminal_capabilities_result', { requestId: 'r', features: { keyframe: true } })
    const capabilities = last()
    await dispatchDown(socket, phone.seal('terminal_chunked_upload_begin', { streamId: STREAM, uploadKind: 'image', totalBytes: 10, keep: true }), 'phone-1')
    const begin = last()
    drops.close()
    await socket.stop()
    return { capabilities, begin }
  }

  it('tells the owner\'s phone keepFiles on Linux, and takes its keep begin', async () => {
    const { capabilities, begin } = await answers({ kind: 'viewer' })
    expect(capabilities).toEqual({ requestId: 'r', features: { keyframe: true, keepFiles: ['png', 'jpeg'] } })
    expect(begin).toMatchObject({ streamId: STREAM, accepted: true })
  })

  it.each([
    ['a guest', { kind: 'viewer' as const, shared: true, sharedWith: 'kim@example.com' }],
    ['another of the owner\'s computers', { machineId: 'machine-2' }],
    ['a key paired with no kind', {}],
  ])('tells %s nothing on Linux, and refuses its keep begin', async (_, peer) => {
    const { capabilities, begin } = await answers(peer)
    expect(capabilities).toEqual({ requestId: 'r', features: { keyframe: true } })
    expect(begin).toMatchObject({ streamId: STREAM, accepted: false, code: 'KEEP_REFUSED' })
  })

  it.each([
    ['by its variable', 'Ubuntu', '6.8.0-45-generic'],
    ['by its kernel', '', '5.15.167.4-microsoft-standard-WSL2'],
  ])('tells the owner\'s phone nothing on WSL known %s, and refuses its keep begin', async (_, distro, kernel) => {
    vi.stubEnv('WSL_DISTRO_NAME', distro)
    keeps.kernel = kernel
    const { capabilities, begin } = await answers({ kind: 'viewer' })
    expect(capabilities).toEqual({ requestId: 'r', features: { keyframe: true } })
    expect(begin).toMatchObject({ streamId: STREAM, accepted: false, code: 'KEEP_REFUSED' })
  })
})
