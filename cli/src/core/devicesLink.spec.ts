// The devices in their own process, as the core sees them (core/devicesLink.ts): what it tells them, what it
// asks and what it does when they do not answer, and what it answers them.
import { describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../lib/registry.js'
import { fakeCore } from '../testing/fakeCore.js'
import { answerAgentQuery } from './agentQueries.js'
import { createDevicesLink, DEVICES_WAIT_MS, INBOX_CALL_MS, ROUTE_TASK_WAIT_MS, type DevicesState } from './devicesLink.js'
import { createServiceLinks } from './serviceLinks.js'

const STATE: DevicesState = {
  desk: ['a1'], foreground: true, swarms: null, unread: [], focus: { voice: null, form: null }, engines: ['claude'], commanders: false,
  questions: [],
}
/** A question an agent asks in its pane, and a dialog its engine waits on, as the core holds them (core/questions.ts). */
const ASKED = { type: 'commander_question', agentId: 'a1', dbSessionId: 's1', payload: { requestId: 'r1', questions: [{ key: 'go', q: 'Deploy?', options: ['Yes', 'No'] }] } }
const DIALOG = { type: 'commander_question', agentId: 'a2', dbSessionId: 's2', payload: { requestId: 'd1', questions: [], dialog: 'trust', line: 'Trust this folder?' } }

function link(answer: Record<string, unknown> = {}) {
  const core = fakeCore()
  const sent: Array<{ type: string; payload?: Record<string, unknown> }> = []
  const call = vi.fn(async (_type: string, _payload: Record<string, unknown>, _waitMs: number) => answer)
  const log = vi.fn()
  const devices = createDevicesLink({ core, notify: (frame) => { sent.push(frame); return true }, call, state: () => STATE, log })
  return { core, sent, call, log, devices, port: devices.port }
}

/** The devices' connections as the core's service links take them (core/serviceLinks.ts), each one told to [devices]. */
function devicesConnections(devices: ReturnType<typeof link>['devices']) {
  const token = 'a'.repeat(48)
  const services = createServiceLinks({
    token, owned: { devices: [] }, answer: () => ({}), log: vi.fn(),
    notice: (_service, payload) => devices.notice(payload),
    connected: () => devices.connected(),
    disconnected: () => devices.disconnected(),
  })
  return () => services.accept('devices', token, { sendFrame: vi.fn(() => true) }, vi.fn())!
}
/** A connection's `dial_status` for the windows, as the devices' process tells it. */
const saidStatus = (attached: boolean) => ({ type: 'service_notice', payload: { kind: 'sendLocal', frame: { type: 'dial_status', payload: { attached } } } })

describe('what the core tells the devices', () => {
  it('carries a paneless agent\'s hook event as a notice of kind observed', () => {
    const { sent, port } = link()
    port.observed({ engine: 'claude', sessionId: 's1', event: 'turn-stop', callerPid: 9, hostHints: {} })
    expect(sent).toEqual([{ type: 'service_event', payload: { engine: 'claude', sessionId: 's1', event: 'turn-stop', callerPid: 9, hostHints: {}, kind: 'observed' } }])
  })

  it('says whether the devices heard a paneless agent\'s hook event, so the core counts one lost while they are down', () => {
    const event = { engine: 'claude', sessionId: 's1', event: 'turn-stop', callerPid: 9, hostHints: {} } as const
    expect(link().port.observed(event)).toBe(true)
    const down = createDevicesLink({ core: fakeCore(), notify: () => false, call: vi.fn(), state: () => STATE, log: vi.fn() })
    expect(down.port.observed(event)).toBe(false)
  })

  it('is a notice for each, by kind, carrying what the windows said', () => {
    const { sent, port } = link()
    port.card({ type: 'commander_event', agentId: 'a1' })
    port.desk(['a1'], false)
    port.swarms(null)
    port.unread([])
    port.appFocus('m1', 'a1')
    port.seen('a1')
    port.seen('a1', 'tok')
    port.settings('usb', { brightness: 3 })
    port.windowFocus({ voice: null, form: null })
    port.windowReply('form', 'w1', 'm1', { ok: true })
    port.windowGone('w1')
    port.scroll('move', 2, 9)
    port.engines(['codex'])
    port.commanders(true)
    expect(sent.map((frame) => frame.payload)).toEqual([
      { kind: 'card', frame: { type: 'commander_event', agentId: 'a1' } },
      { kind: 'desk', agentIds: ['a1'], foreground: false },
      { kind: 'swarms', swarms: null },
      { kind: 'unread', items: [] },
      { kind: 'appFocus', machineId: 'm1', agentId: 'a1' },
      { kind: 'seen', agentId: 'a1' },
      { kind: 'seen', agentId: 'a1', readToken: 'tok' },
      { kind: 'settings', id: 'usb', patch: { brightness: 3 } },
      { kind: 'windowFocus', focus: { voice: null, form: null } },
      { kind: 'windowReply', which: 'form', connId: 'w1', machineId: 'm1', reply: { ok: true } },
      { kind: 'windowGone', connId: 'w1' },
      { kind: 'scroll', phase: 'move', dy: 2, velocity: 9 },
      { kind: 'engines', engines: ['codex'] },
      { kind: 'commanders', connected: true },
    ])
    expect(sent.every((frame) => frame.type === 'service_event')).toBe(true)
  })

  it('tells devices started in the core\'s own process the same, as calls on their port', () => {
    const { devices, sent } = link()
    const started = { card: vi.fn(), desk: vi.fn(), swarms: vi.fn(), unread: vi.fn(), windowFocus: vi.fn(), engines: vi.fn(), commanders: vi.fn() }
    devices.started(started as never)
    expect(started.desk).toHaveBeenCalledWith(['a1'], true)
    expect(started.swarms).toHaveBeenCalledWith(null)
    expect(started.unread).toHaveBeenCalledWith([])
    expect(started.windowFocus).toHaveBeenCalledWith({ voice: null, form: null })
    expect(started.engines).toHaveBeenCalledWith(['claude'])
    expect(started.commanders).toHaveBeenCalledWith(false)
    // No agent asks anything.
    expect(started.card).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it('tells them a mod\'s poll that went first, as the notice inbox.gone', () => {
    const { sent, port } = link()
    port.inboxGone('p1')
    expect(sent).toEqual([{ type: 'service_event', payload: { pollId: 'p1', kind: 'inbox.gone' } }])
  })

  it('says everything again when they connect, and nothing to stop: the master stops their process', async () => {
    const { sent, devices, port } = link()
    devices.connected()
    const { questions: _none, ...state } = STATE
    expect(sent).toEqual([{ type: 'service_event', payload: { ...state, kind: 'state' } }])
    await expect(port.stop()).resolves.toBeUndefined()
  })

  // Devices that start while an agent asks never heard its card: they hold no question but those told here (#5683).
  it('says what its agents still ask after that, each question as the card that asked it, each time they connect', () => {
    let questions: DevicesState['questions'] = [ASKED, DIALOG]
    const sent: unknown[] = []
    const devices = createDevicesLink({ core: fakeCore(), notify: (frame) => { sent.push(frame.payload); return true }, call: vi.fn(), state: () => ({ ...STATE, questions }) })
    const { questions: _none, ...state } = STATE
    devices.connected()
    expect(sent).toEqual([{ ...state, kind: 'state' }, { kind: 'card', frame: ASKED }, { kind: 'card', frame: DIALOG }])
    // One was answered while they were away.
    sent.length = 0
    questions = [DIALOG]
    devices.connected()
    expect(sent).toEqual([{ ...state, kind: 'state' }, { kind: 'card', frame: DIALOG }])
  })

  it('says it to devices started in the core\'s own process too, after the rest', () => {
    const calls: unknown[][] = []
    const started = Object.fromEntries(['card', 'desk', 'swarms', 'unread', 'windowFocus', 'engines', 'commanders']
      .map((name) => [name, (...args: unknown[]) => { calls.push([name, ...args]) }]))
    createDevicesLink({ core: fakeCore(), notify: () => true, call: vi.fn(), state: () => ({ ...STATE, questions: [ASKED, DIALOG] }) }).started(started as never)
    expect(calls.slice(-3)).toEqual([['commanders', false], ['card', ASKED], ['card', DIALOG]])
  })
})

describe('what the core asks of the devices', () => {
  it('asks ⌘K and the Wi-Fi device\'s step under their own types, with deadlines', async () => {
    const answer = { agentId: 'a1', machineId: 'm1', name: 'api', confidence: 1, reason: 'r', candidates: [], weighed: 1, machines: 1, via: 'model' }
    const { call, port } = link(answer)
    expect(await port.routeTask('fix it')).toEqual(answer)
    expect(call).toHaveBeenLastCalledWith('routeTask', { text: 'fix it' }, ROUTE_TASK_WAIT_MS)
    call.mockResolvedValueOnce({ ok: false, machine: 'mac-mini', reason: 'gone' })
    expect(await port.routeSend('a1', 'go')).toEqual({ ok: false, machine: 'mac-mini', reason: 'gone' })
    expect(call).toHaveBeenLastCalledWith('routeSend', { agentId: 'a1', text: 'go' }, DEVICES_WAIT_MS)
    call.mockResolvedValueOnce({ machineId: 'm1', agentId: 'a2' })
    expect(await port.stepFocus('next', 'a1')).toEqual({ machineId: 'm1', agentId: 'a2' })
    expect(call).toHaveBeenLastCalledWith('stepFocus', { direction: 'next', currentAgentId: 'a1' }, DEVICES_WAIT_MS)
    call.mockResolvedValueOnce({ step: 'no_agents' })
    expect(await port.stepFocus('previous')).toBe('no_agents')
    expect(call).toHaveBeenLastCalledWith('stepFocus', { direction: 'previous' }, DEVICES_WAIT_MS)
    call.mockResolvedValueOnce({ machineId: 7 })
    expect(await port.stepFocus('next')).toEqual({ machineId: '', agentId: '' })
  })

  it('answers with the port\'s fallbacks when they are down, slow or failing: ⌘K says so, the walk finds no desk', async () => {
    const { port } = link({ error: 'SERVICE_UNAVAILABLE', service: 'devices', retryable: true })
    expect(await port.routeTask('fix it')).toMatchObject({ agentId: '', reason: 'the devices service is unavailable', candidates: [] })
    expect(await port.routeSend('a1', 'go')).toEqual({ ok: false, machine: '', reason: 'the devices service is unavailable' })
    expect(await port.stepFocus('next')).toBe('no_agents')
  })

  // The dial only shows a waiting prompt (docs/specs/2026-11-13-device-claude-orca.md): nothing asks the devices for an approval.
  it('has no approval call or notice', () => {
    const { port } = link()
    expect(Object.keys(port).filter((member) => /approval/i.test(member))).toEqual([])
  })

  // Past the devices' own 25 s hold, so a hold that runs out is their empty answer, which the mod follows at once.
  it('asks for the mod\'s poll with a 27 s wait and keeps only a string text; an error is { off: true }', async () => {
    const poll = { pollId: 'p1', sessionId: 's1' }
    const { call, port } = link({ text: 'run the tests' })
    expect(INBOX_CALL_MS).toBe(27_000)
    expect(await port.inboxPoll(poll)).toEqual({ text: 'run the tests' })
    expect(call).toHaveBeenLastCalledWith('inboxPoll', poll, INBOX_CALL_MS)
    for (const answer of [{}, { text: 7, extra: 'x' }, { off: 'yes' }]) {
      call.mockResolvedValueOnce(answer)
      expect(await port.inboxPoll(poll), JSON.stringify(answer)).toEqual({})
    }
    // Their inbox failed in their process: no device, never an empty hold.
    call.mockResolvedValueOnce({ off: true })
    expect(await port.inboxPoll(poll)).toEqual({ off: true })
    call.mockResolvedValueOnce({ error: 'SERVICE_UNAVAILABLE', service: 'devices', retryable: true })
    expect(await port.inboxPoll(poll)).toEqual({ off: true })
  })
})

describe('what the devices ask of the core', () => {
  it('is this computer\'s agents as the dial lists them, with what the dial reads in line', async () => {
    const agent = { agentId: 'a1', engine: 'claude' } as RegisteredSession
    const { core, devices } = link()
    vi.mocked(core.agents.advertised).mockReturnValue([agent])
    vi.mocked(core.agents.displayName).mockReturnValue('api')
    vi.mocked(core.agents.runtimeProfile).mockReturnValue('runtime-v1:s:claude:opus@high')
    expect(await devices.answer('view', {})).toEqual({
      agents: [{ ...agent, displayName: 'api', runtimeProfile: 'runtime-v1:s:claude:opus@high' }],
      machine: { id: 'machine-1', computerId: 'computer-1', name: 'This machine' },
      signedIn: true, environment: 'prod', hasWindow: true,
    })
  })

  it('lists the cloud harnesses after this computer\'s agents, as the dial lists agents', async () => {
    const row = { agentId: 'cloud_1', engine: 'fo', displayName: 'haircut', registeredAt: 1 } as unknown as RegisteredSession
    const core = fakeCore({ agents: { cloud: () => [row] } })
    const devices = createDevicesLink({ core, notify: () => true, call: vi.fn(), state: () => STATE })
    vi.mocked(core.agents.advertised).mockReturnValue([{ agentId: 'a1', engine: 'claude' } as RegisteredSession])
    expect(((await devices.answer('view', {})) as { agents: Array<{ agentId: string }> }).agents.map((agent) => agent.agentId)).toEqual(['a1', 'cloud_1'])
  })

  it('is the core\'s own doors and the sign-in, asked when they need them', async () => {
    const { core, devices } = link()
    vi.mocked(core.agents.activityText).mockResolvedValue('Reading')
    vi.mocked(core.turns.recent).mockResolvedValue([{ recap: 'done' }])
    vi.mocked(core.turns.asks).mockResolvedValue(['why?'])
    vi.mocked(core.questions.answerReviewed).mockResolvedValue(true)
    vi.mocked(core.agents.runtimeModels).mockResolvedValue([{ id: 'opus' } as never])
    vi.mocked(core.agents.fork).mockResolvedValue({ ok: true, agentId: 'a2' })
    expect(await devices.answer('activityText', { agentId: 'a1' })).toEqual({ text: 'Reading' })
    // A core that cannot read the timer answers with none, and the devices fall back to the footer alone.
    expect(await devices.answer('activitySnapshot', { agentId: 'a1' })).toEqual({ activity: null })
    core.agents.activitySnapshot = vi.fn(async () => ({ text: 'Working', elapsedSeconds: 931 }))
    expect(await devices.answer('activitySnapshot', { agentId: 'a1' })).toEqual({ activity: { text: 'Working', elapsedSeconds: 931 } })
    expect(await devices.answer('usageFresh', { agentId: 'a1' })).toEqual({ usage: null })
    core.usageFresh = vi.fn(async () => ({ inputTokens: 3 }) as never)
    expect(await devices.answer('usageFresh', { agentId: 'a1' })).toEqual({ usage: { inputTokens: 3 } })
    expect(core.usageFresh).toHaveBeenCalledWith('a1')
    expect(await devices.answer('recent', { agentId: 'a1', n: 2 })).toEqual({ turns: [{ recap: 'done' }] })
    expect(core.turns.recent).toHaveBeenLastCalledWith('a1', 2)
    await devices.answer('recent', { agentId: 7 })
    expect(core.turns.recent).toHaveBeenLastCalledWith('', 3)
    expect(await devices.answer('asks', { agentId: 'a1' })).toEqual({ asks: ['why?'] })
    expect(await devices.answer('answerReviewed', { answer: { agentId: 'a1' } })).toEqual({ ok: true })
    expect(await devices.answer('stop', { agentId: 'a1' })).toEqual({ ok: true })
    vi.mocked(core.turns.stop).mockResolvedValueOnce(false)
    expect(await devices.answer('stop', { agentId: 'a1' })).toEqual({ ok: false })
    // A dial's press, the person's own (#6252).
    expect(vi.mocked(core.turns.stop).mock.calls).toEqual([['a1', 'device'], ['a1', 'device']])
    expect(await devices.answer('openQuestion', { agentId: 'a1' })).toEqual({ open: null })
    vi.mocked(core.questions.open).mockResolvedValue('r1')
    expect(await devices.answer('openQuestion', { agentId: 'a1' })).toEqual({ open: 'r1' })
    expect(core.questions.open).toHaveBeenLastCalledWith('a1')
    expect(await devices.answer('models', { agentId: 'a1' })).toEqual({ models: [{ id: 'opus' }] })
    expect(await devices.answer('fork', { agentId: 'a1' })).toEqual({ ok: true, agentId: 'a2' })
    // A model change is asked, so a refusal reaches the dial (#6412).
    vi.mocked(core.agents.setRuntime).mockResolvedValueOnce({ ok: false, error: 'BUSY' })
    expect(await devices.answer('setRuntime', { agentId: 'a1', model: 'opus', effort: 'high' })).toEqual({ ok: false, error: 'BUSY' })
    expect(await devices.answer('setRuntime', { agentId: 'a1' })).toEqual({ ok: true })
    expect(vi.mocked(core.agents.setRuntime).mock.calls).toEqual([['a1', 'opus', 'high'], ['a1', undefined, undefined]])
    // The account, as every service in its own process asks it (core/accountQueries.ts).
    expect(await devices.answer('access_token', {})).toEqual({ token: 'token' })
    expect(await devices.answer('access_token', { force: true, failedToken: 'old' })).toEqual({ token: 'token' })
    expect(core.account.accessToken).toHaveBeenLastCalledWith({ force: true, failedToken: 'old' })
    expect(await devices.answer('lane', { op: 'seal', machineId: 'm2', frame: { type: 'message' } })).toEqual({ frame: { type: 'message' } })
    expect(core.account.lane.seal).toHaveBeenCalledWith('m2', { type: 'message' })
    expect(await devices.answer('machines', {})).toEqual({ status: 200, body: { success: true, data: { machines: [] } } })
    expect(await devices.answer('nothing', {})).toEqual({ error: 'UNKNOWN_QUERY' })
    expect(await devices.answer('constructor', {})).toEqual({ error: 'UNKNOWN_QUERY' })
  })

  it('answers a pane\'s agent as the shared query does: whose, a guest\'s, none, and a malformed ask refused', async () => {
    const ofPane = vi.fn(async (pane: string) => (pane === '%7' ? { agentId: 'a1', guest: false } : pane === '%8' ? { agentId: 'kim', guest: true } : null))
    const core = fakeCore({ agents: { ofPane } })
    const devices = createDevicesLink({ core, notify: () => true, call: vi.fn(), state: () => STATE })
    const asks: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [{ pane: '%7', ancestors: [4242, 1] }, { agentId: 'a1', guest: false }],
      [{ pane: '%8', ancestors: [4343] }, { agentId: 'kim', guest: true }],
      [{ pane: '%9', ancestors: [4242] }, { agentId: null }],
      [{ pane: 7 }, { error: 'INVALID_REQUEST' }],
    ]
    for (const [payload, answer] of asks) {
      expect(await devices.answer('agent_of_pane', payload)).toEqual(answer)
      expect(await answerAgentQuery(core, 'agent_of_pane', payload)).toEqual(answer)
    }
    // Held to the parents the command sent: the link passes them on as they came.
    expect(ofPane.mock.calls).toContainEqual(['%7', [4242, 1]])
    expect(ofPane.mock.calls).toContainEqual(['%8', [4343]])
    expect(ofPane.mock.calls).toContainEqual(['%9', [4242]])
  })
})

describe('what the devices tell the core', () => {
  it('is a turn, an answer, the windows\' frames and the device status', () => {
    const { core, devices } = link()
    devices.notice({ kind: 'turn', agentId: 'a1', text: 'hello' })
    devices.notice({ kind: 'answer', agentId: 'a1', requestId: 'r1', answers: { q: 'Coffee' } })
    devices.notice({ kind: 'answer', agentId: 'a1', requestId: 'r1', answers: 'nonsense' })
    devices.notice({ kind: 'sendLocal', frame: { type: 'dial_focus', payload: { agentId: 'a1' } } })
    devices.notice({ kind: 'sendLocal', frame: 'not a frame' })
    devices.notice({ kind: 'sendLocal', frame: { type: 'dial_focus' } })
    devices.notice({ kind: 'sendToWindow', connId: 'w1', frame: { type: 'dial_form', payload: {} } })
    devices.notice({ kind: 'sendToWindow', connId: 'w1', frame: null })
    devices.notice({ kind: 'devicesChanged', status: { attached: true }, revision: 2 })
    expect(core.turns.send).toHaveBeenCalledWith('a1', 'hello')
    expect(vi.mocked(core.questions.answer).mock.calls).toEqual([['a1', 'r1', { q: 'Coffee' }], ['a1', 'r1', {}]])
    expect(vi.mocked(core.clients.sendLocal).mock.calls).toEqual([[{ type: 'dial_focus', payload: { agentId: 'a1' } }]])
    expect(vi.mocked(core.clients.sendToWindow).mock.calls).toEqual([['w1', { type: 'dial_form', payload: {} }]])
    expect(core.clients.devicesChanged).toHaveBeenCalledWith({ status: { attached: true }, revision: 2 })
  })

  it('is a dial on the wire, and none once their process is gone', () => {
    const { core, devices } = link()
    // Gone with no dial on the wire: nothing to take back.
    devices.disconnected()
    expect(core.clients.dialWatching).not.toHaveBeenCalled()
    devices.notice({ kind: 'dialWatching', watching: true })
    expect(core.clients.dialWatching).toHaveBeenLastCalledWith(true)
    devices.disconnected()
    expect(core.clients.dialWatching).toHaveBeenLastCalledWith(false)
    devices.notice({ kind: 'dialWatching', watching: 'yes' })
    expect(core.clients.dialWatching).toHaveBeenLastCalledWith(false)
  })

  it('takes back the dial status its connection sent once that connection is gone, and only once', () => {
    const { core, devices } = link()
    devices.notice({ kind: 'sendLocal', frame: { type: 'dial_status', payload: { attached: true } } })
    devices.disconnected()
    expect(core.clients.sendLocal).toHaveBeenLastCalledWith({ type: 'dial_status', payload: { attached: false } })
    devices.disconnected()
    expect(vi.mocked(core.clients.sendLocal).mock.calls).toEqual([
      [{ type: 'dial_status', payload: { attached: true } }],
      [{ type: 'dial_status', payload: { attached: false } }],
    ])
  })

  it('takes back no dial status for a connection that sent none', () => {
    const { core, devices } = link()
    devices.notice({ kind: 'sendLocal', frame: { type: 'dial_status', payload: { attached: true } } })
    // A new connection, which has said nothing yet: the status was the old one's.
    devices.connected()
    devices.disconnected()
    expect(core.clients.sendLocal).toHaveBeenCalledTimes(1)
    const other = link()
    other.devices.notice({ kind: 'sendLocal', frame: { type: 'dial_focus', payload: { agentId: 'a1' } } })
    other.devices.notice({ kind: 'sendLocal', frame: { type: 'dial_status' } })
    other.devices.disconnected()
    expect(vi.mocked(other.core.clients.sendLocal).mock.calls).toEqual([[{ type: 'dial_focus', payload: { agentId: 'a1' } }]])
  })

  it('takes back no dial status when a restarted process replaces the one that sent it', () => {
    const { core, devices } = link()
    const connect = devicesConnections(devices)
    const first = connect()
    first.receive(saidStatus(true))
    const second = connect()
    first.closed()
    second.closed()
    expect(vi.mocked(core.clients.sendLocal).mock.calls).toEqual([[{ type: 'dial_status', payload: { attached: true } }]])
  })

  it('keeps the status a restarted process said through the end of the one it replaced, and takes back its own', () => {
    const { core, devices } = link()
    const connect = devicesConnections(devices)
    const statuses = () => vi.mocked(core.clients.sendLocal).mock.calls.map(([frame]) => frame.payload)
    const first = connect()
    first.receive(saidStatus(true))
    // The restart overlaps: the new process connects and says its status before the old one's socket has closed.
    const second = connect()
    second.receive(saidStatus(true))
    // The old one's last words are not heard, and its end takes back nothing of the new one's.
    first.receive(saidStatus(false))
    first.closed()
    expect(statuses()).toEqual([{ attached: true }, { attached: true }])
    second.closed()
    expect(statuses()).toEqual([{ attached: true }, { attached: true }, { attached: false }])
  })

  it('logs what it does not hear, by kind, and to the console by default', () => {
    const { devices, log } = link()
    devices.notice({ kind: 'shout' })
    devices.notice({})
    devices.notice({ kind: 'hasOwnProperty' })
    expect(log.mock.calls).toEqual([
      ['[services] devices said shout, which the core does not hear'],
      ['[services] devices said nothing, which the core does not hear'],
      ['[services] devices said hasOwnProperty, which the core does not hear'],
    ])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    createDevicesLink({ core: fakeCore(), notify: () => true, call: async () => ({}), state: () => STATE }).notice({ kind: 'shout' })
    expect(warn).toHaveBeenCalledWith('[services] devices said shout, which the core does not hear')
    warn.mockRestore()
  })
})
