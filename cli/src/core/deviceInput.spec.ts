import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { CodexNormalizer } from '../engines/codex/normalizer.js'
import { lineToEvents, newTurnState, type LiveEvent } from '../lib/normalize.js'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AutonomousDeviceInput, isDeviceInputBoundary, type DeviceInputDeps } from './deviceInput.js'
import { SessionInputController, type LeftEnd } from '../lib/sessionInput.js'
import { AutonomousDeviceService } from '../lib/autonomous-device/service.js'
import type { RegisteredSession } from '../lib/registry.js'
import { terminalEnterWithheld, type TerminalActionResult } from '../lib/terminalTypes.js'

function makeDevice(overrides: Partial<DeviceInputDeps>): AutonomousDeviceInput {
  return new AutonomousDeviceInput({
    getSession: () => ({ agentId: 'agent', engine: 'claude' }) as RegisteredSession,
    validateRuntime: async () => true, inject: async () => true, sendKey: async () => true,
    capture: async () => '› ', submission: inlineSubmission, acquireControl: () => () => {}, legacySubmit: vi.fn(), legacyCancel: () => false,
    onDelivery: vi.fn(), onInputStatus: vi.fn(), ...overrides,
  })
}

function fixture(engine: 'claude' | 'codex' | 'commandcode' | 'agy' = 'codex') {
  let available = true
  const session = { agentId: 'agent', engine, cliVersion: '0.106.0' } as RegisteredSession
  const inject = vi.fn(async (_target: string, _text: string): Promise<TerminalActionResult> => ({ state: 'succeeded', dispatch: 'executed' }))
  const capture = vi.fn(async (): Promise<string | null> => '› \nWorking…')
  const sendKey = vi.fn(async (_id: string, _key: string) => true)
  const events: Record<string, unknown>[] = []
  const service = new AutonomousDeviceService({
    machineId: 'machine', agents: () => available ? [{ agentId: 'agent', engine, name: 'Agent', state: 'working' }] : [],
    submit: (id, text, delivery) => controller.submit(id, text, delivery), cancelDelivery: id => controller.cancelDelivery(id),
    stop: async () => true, answer: async () => true, recent: () => [], emit: frame => events.push(frame),
  })
  const legacy: SessionInputController = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission,
    getSession: () => available ? session : undefined, validateRuntime: async () => available,
    inject: (id, text) => controller.legacyWrite(id, () => inject(id, text)),
    sendKey: (id, key) => controller.legacyWrite(id, () => sendKey(id, key)), capture, onError: vi.fn(),
    onDelivery: event => service.delivery(event),
  })
  const controller: AutonomousDeviceInput = new AutonomousDeviceInput({
    acquireControl: id => legacy.acquireControl(id, { duringTurn: true }),
    legacySubmit: (id, text, delivery) => legacy.submit(id, text, delivery),
    legacyCancel: id => legacy.cancelDelivery(id),
    onForget: id => service.agentGone(id),
    getSession: () => available ? session : undefined, validateRuntime: async () => available,
    inject, capture, sendKey, submission: inlineSubmission, onDelivery: event => service.delivery(event),
    onInputStatus: event => service.inputStatus(event),
  })
  const send = (key: string, text = key, focusRevision?: string) => service.request('device', {
    type: 'turn.send', requestId: randomUUID(), machineId: 'machine', agentId: 'agent', idempotencyKey: key, text,
    ...(focusRevision ? { focusRevision } : {}),
  })
  const start = (text: string) => { legacy.onTurnStarted('agent', text); controller.onTurnStarted('agent', text); service.turnStarted('agent') }
  const end = () => { service.turnEnded('agent'); legacy.onTurnEnded('agent'); controller.onTurnEnded('agent') }
  return { controller, legacy, service, inject, capture, sendKey, send, start, end, events,
    gone: () => { available = false; controller.forget('agent') }, receipt: (key: string) => service.receipt('device', key)! }
}

afterEach(() => vi.useRealTimers())

describe('in-flight input through the Autonomous Device contract', () => {
  it.each(['harness-use', 'Harness-only voice'])('%s delivers B before A ends, preserving retry and focus guards', async caller => {
    vi.useFakeTimers()
    const f = fixture()
    f.service.appFocus('machine', 'agent', 'desktop')
    const revision = caller === 'Harness-only voice' ? f.service.focusSnapshot().focusRevision : undefined
    await f.send('A', 'Create a house', revision)
    await vi.advanceTimersByTimeAsync(0)
    f.start('Create a house')
    await f.send('B', 'Make the roof red', revision)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.inject.mock.calls.map(call => call[1])).toEqual(['Create a house', 'Make the roof red'])
    expect(f.receipt('A').state).toBe('started')
    expect(f.receipt('B')).toMatchObject({ state: 'delivered', input: { mode: 'steering', phase: 'accepted' } })
    // Lost RPC acknowledgment + reconnect: same key returns its own reservation.
    const before = f.receipt('B').deliveryId
    const cursor = f.service.resume().cursor
    const replay: unknown[] = []
    f.service.replay({ serverInstanceId: f.service.serverInstanceId, cursor: 0 }, event => replay.push(event))
    expect(replay.length).toBe(cursor)
    expect(await f.send('B', 'Make the roof red', revision)).toMatchObject({ status: 'duplicate', receipt: { deliveryId: before } })
    expect(f.inject).toHaveBeenCalledTimes(2)
    f.end()
    // A session end without engine result evidence cannot complete a native input.
    expect(f.receipt('A').state).toBe('unknown')
    expect(f.receipt('B').state).toBe('delivered')
    f.start('Make the roof red')
    f.end()
    expect(f.receipt('B').state).toBe('unknown')
    expect(f.receipt('B').turnId).not.toBe(f.receipt('A').turnId)
    f.controller.forget('agent')
  })

  it('serializes rapid Device A/B/C writes, while the agent stays busy', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const finish: Array<() => void> = []
    f.inject.mockImplementation(() => new Promise(resolve => finish.push(() => resolve({ state: 'succeeded', dispatch: 'executed' }))))
    f.start('existing task')
    await f.send('A')
    await f.send('B')
    await f.send('C')
    expect(f.inject.mock.calls.map(call => call[1])).toEqual(['A'])
    expect(f.legacy.acquireControl('agent', { forAnswer: true })).toBeNull()
    finish[0]()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.inject.mock.calls.map(call => call[1])).toEqual(['A', 'B'])
    finish[1]()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.inject.mock.calls.map(call => call[1])).toEqual(['A', 'B', 'C'])
    finish[2]()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.sendKey).not.toHaveBeenCalled()
    f.controller.forget('agent')
  })

  it('keeps native-queue receipts independent across the old turn ending', async () => {
    vi.useFakeTimers()
    const f = fixture('claude')
    f.start('existing task')
    await f.send('B')
    await f.send('C')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.inject.mock.calls.map(call => call[1])).toEqual(['B', 'C'])
    expect(f.receipt('B').input).toEqual({ mode: 'native_queue', phase: 'accepted' })
    f.end()
    expect(f.receipt('B').state).toBe('delivered')
    expect(f.receipt('C').state).toBe('delivered')
    f.start('B'); f.end()
    expect(f.receipt('B').state).toBe('unknown')
    expect(f.receipt('C').state).toBe('delivered')
    f.start('C'); f.end()
    expect(f.receipt('C').state).toBe('unknown')
    f.controller.forget('agent')
  })

  it.each([
    // No engine turn id in agy's records says which request a turn answers (docs/in-flight-agent-input.md).
    ['inside the running turn', false, { state: 'unknown', error: { code: 'OVERLAPPING_INPUTS' } }],
    ['as the next turn', true, { state: 'completed', error: null }],
  ])('types into a working agy at once, told as native input, and settles one read %s', async (_read, ended, settled) => {
    vi.useFakeTimers()
    const f = fixture('agy')
    f.capture.mockResolvedValue(readFileSync(new URL('../engines/agy/__fixtures__/working-queued-1.6.3-110x32.txt', import.meta.url), 'utf8'))
    f.start('existing task')
    await f.send('B', 'Note typed what is this?')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.inject).toHaveBeenCalledExactlyOnceWith('agent', 'Note typed what is this?', expect.any(Function))
    expect(f.receipt('B')).toMatchObject({ state: 'delivered', input: { mode: 'native_input', phase: 'accepted' } })
    if (ended) f.end()
    f.start('Note typed what is this?')
    f.end()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.receipt('B')).toMatchObject({ ...settled, input: { mode: 'native_input', phase: 'accepted' } })
    expect(f.sendKey).not.toHaveBeenCalled()
    f.controller.forget('agent')
  })

  it('does not assign one session done or summary to overlapping steered inputs', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.send('A'); await vi.advanceTimersByTimeAsync(0); f.start('A')
    await f.send('B'); await vi.advanceTimersByTimeAsync(0); f.start('B')
    f.end()
    f.service.commander({ type: 'commander_event', agentId: 'agent', payload: { kind: 'summary', text: 'A answer' } })
    expect(f.receipt('A')).toMatchObject({ state: 'unknown', error: { code: 'RESULT_EVIDENCE_MISSING' } })
    expect(f.receipt('B')).toMatchObject({ state: 'unknown', error: { code: 'RESULT_EVIDENCE_MISSING' } })
    expect(f.events.findLast(event => event.kind === 'turn.done')).toMatchObject({ payload: {} })
    expect(await f.send('B')).toMatchObject({ status: 'duplicate' })
    expect(f.inject).toHaveBeenCalledTimes(2)
    f.controller.forget('agent')
  })

  it('does not attribute an untracked running task completion to a steered message', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.start('local task')
    await f.send('B'); await vi.advanceTimersByTimeAsync(0); f.start('B'); f.end()
    expect(f.receipt('B').state).toBe('unknown')
    f.controller.forget('agent')
  })

  it('never retries a timed-out native write or appends to an unconfirmed composer', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.inject.mockResolvedValue({ state: 'unknown', dispatch: 'possibly_executed', reason: 'ack lost' })
    f.capture.mockResolvedValue('› A')
    await f.send('A'); await f.send('B')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(f.receipt('A').state).toBe('unknown')
    expect(f.receipt('B').state).toBe('queued')
    expect(f.inject).toHaveBeenCalledTimes(1)
    expect(f.sendKey).not.toHaveBeenCalled()
    expect(await f.send('A')).toMatchObject({ status: 'duplicate' })
    // A later transcript match is evidence; a timer was never permission to resend.
    f.start('A')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.inject.mock.calls.map(call => call[1])).toEqual(['A', 'B'])
    f.controller.forget('agent')
  })

  it('does not treat an unreadable or dialog-only screen as an empty composer', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.capture.mockResolvedValue('Allow this tool?')
    await f.send('A'); await f.send('B'); await vi.advanceTimersByTimeAsync(30_000)
    expect(f.inject).toHaveBeenCalledTimes(1)
    expect(f.receipt('A').input?.phase).toBe('unconfirmed')
    f.controller.forget('agent')
  })

  it('queues unsupported engines in the daemon, with an explicit disposition', async () => {
    vi.useFakeTimers()
    const f = fixture('commandcode')
    f.start('existing task')
    await f.send('B')
    expect(f.inject).not.toHaveBeenCalled()
    expect(f.receipt('B').input).toEqual({ mode: 'daemon_queue', phase: 'waiting_for_turn' })
    f.end(); await vi.advanceTimersByTimeAsync(0)
    expect(f.inject.mock.calls.map(call => call[1])).toEqual(['B'])
    f.controller.forget('agent')
  })

  it('holds new prompts for a user action but lets the explicit answer acquire control', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.start('existing task')
    f.controller.setUserAction('agent', true)
    await f.send('B')
    expect(f.receipt('B').input).toEqual({ mode: 'daemon_queue', phase: 'waiting_for_user' })
    const release = f.legacy.acquireControl('agent', { forAnswer: true })
    expect(release).not.toBeNull()
    f.controller.setUserAction('agent', false)
    expect(f.inject).not.toHaveBeenCalled()
    release!(); await vi.advanceTimersByTimeAsync(1500)
    expect(f.inject.mock.calls.map(call => call[1])).toEqual(['B'])
    f.controller.forget('agent')
  })

  it('marks pasted work unknown and unsent work rejected when the session disappears', async () => {
    vi.useFakeTimers()
    const f = fixture()
    let finish!: () => void
    f.inject.mockImplementation(() => new Promise(resolve => { finish = () => resolve({ state: 'succeeded', dispatch: 'executed' }) }))
    await f.send('A'); await f.send('B')
    f.gone(); finish(); await vi.advanceTimersByTimeAsync(0)
    expect(f.receipt('A')).toMatchObject({ state: 'unknown', error: { code: 'AGENT_GONE' } })
    expect(f.receipt('B')).toMatchObject({ state: 'rejected', error: { code: 'agent_gone' } })
    expect(f.inject).toHaveBeenCalledTimes(1)
  })
})

describe('native input write evidence', () => {
  it('waits for a detected permission dialog to close before touching the composer', async () => {
    vi.useFakeTimers()
    let blocked = true
    const inject = vi.fn(async (_target: string, _text: string) => true)
    const statuses: unknown[] = []
    const controller = makeDevice({
      getSession: () => ({ agentId: 'agent', engine: 'claude' }) as RegisteredSession,
      validateRuntime: async () => true, isAwaitingUser: async () => blocked,
      inject, sendKey: async () => true, onInputStatus: event => statuses.push(event),
    })
    controller.onTurnStarted('agent', 'existing task')
    controller.submit('agent', 'B', 'B')
    await vi.advanceTimersByTimeAsync(0)
    expect(inject).not.toHaveBeenCalled()
    expect(statuses).toContainEqual({ sessionId: 'agent', deliveryId: 'B', mode: 'daemon_queue', phase: 'waiting_for_user' })
    blocked = false
    await vi.advanceTimersByTimeAsync(1500)
    expect(inject).toHaveBeenCalledExactlyOnceWith('agent', 'B', expect.any(Function))
    controller.forget('agent')
  })

  it('does not downgrade a transcript-confirmed start when the write acknowledgment is lost', async () => {
    vi.useFakeTimers()
    const f = fixture()
    let fail!: () => void
    f.inject.mockImplementation(() => new Promise((_resolve, reject) => { fail = () => reject(new Error('ack lost')) }))
    await f.send('A'); await vi.advanceTimersByTimeAsync(0)
    f.start('A'); fail(); await vi.advanceTimersByTimeAsync(0)
    expect(f.receipt('A').state).toBe('started')
    expect(f.receipt('A').input?.phase).toBe('accepted')
    expect(await f.send('A')).toMatchObject({ status: 'duplicate' })
    expect(f.inject).toHaveBeenCalledTimes(1)
    f.end()
    // A session end without engine result evidence cannot complete a native input.
    expect(f.receipt('A').state).toBe('unknown')
    f.controller.forget('agent')
  })

  it('marks an observed running delivery unknown when its session disappears', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.send('A'); await vi.advanceTimersByTimeAsync(0); f.start('A')
    f.gone()
    expect(f.receipt('A')).toMatchObject({ state: 'unknown', error: { code: 'AGENT_GONE' } })
    f.end()
    // A session end without engine result evidence cannot complete a native input.
    expect(f.receipt('A').state).toBe('unknown')
  })

  it('holds the next writer across an evidence-backed Enter retry and never repeats a lost key acknowledgment', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.capture.mockResolvedValue('› A')
    let resolveKey!: (value: boolean) => void
    f.sendKey.mockImplementation(() => new Promise(resolve => { resolveKey = resolve }))
    await f.send('A'); await f.send('B')
    await vi.advanceTimersByTimeAsync(1500)
    expect(f.sendKey).toHaveBeenCalledExactlyOnceWith('agent', 'Enter', expect.any(Function))
    expect(f.inject).toHaveBeenCalledTimes(1)
    resolveKey(false) // no proof whether the key took effect
    await vi.advanceTimersByTimeAsync(30_000)
    expect(f.sendKey).toHaveBeenCalledTimes(1)
    expect(f.inject).toHaveBeenCalledTimes(1)
    expect(f.receipt('A').state).toBe('unknown')
    expect(f.receipt('B').state).toBe('queued')
    f.controller.forget('agent')
  })
})

it('lets the next message through once a write could not be checked after its paste', async () => {
  // The check before pressing Enter again could not see the agent (gone, or a probe that failed): the
  // first message is unknown, and the one behind it used to wait until a turn began or ended.
  vi.useFakeTimers()
  const answers = [true, false]
  const inject = vi.fn(async (_target: string, _text: string): Promise<TerminalActionResult> => ({ state: 'succeeded', dispatch: 'executed' }))
  const onDelivery = vi.fn()
  const device = makeDevice({
    getSession: () => ({ agentId: 'agent', engine: 'codex', cliVersion: '0.106.0' }) as RegisteredSession,
    validateRuntime: async () => answers.length ? answers.shift()! : true,
    inject, capture: async () => '› A', onDelivery,
  })
  device.submit('agent', 'A', 'delivery-A')
  device.submit('agent', 'B', 'delivery-B')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'delivery-A', state: 'unknown', reason: 'runtime_gone_post_paste' }))
  expect(inject).toHaveBeenLastCalledWith('agent', 'B', expect.any(Function))
  device.forget('agent')
})

it('preserves A/B order if a dialog appears during the first preflight check', async () => {
  vi.useFakeTimers()
  let release!: (blocked: boolean) => void
  const probe = vi.fn<() => Promise<boolean>>().mockImplementationOnce(() => new Promise(resolve => { release = resolve })).mockResolvedValue(false)
  const inject = vi.fn(async (_target: string, _text: string) => true)
  const controller = makeDevice({
    getSession: () => ({ agentId: 'agent', engine: 'claude' }) as RegisteredSession,
    validateRuntime: async () => true, isAwaitingUser: probe, inject, sendKey: async () => true,
  })
  controller.submit('agent', 'A', 'A')
  await vi.advanceTimersByTimeAsync(0)
  controller.submit('agent', 'B', 'B')
  release(true)
  await vi.advanceTimersByTimeAsync(1500)
  expect(inject.mock.calls.map(call => call[1])).toEqual(['A', 'B'])
  controller.forget('agent')
})


it.each(['codex', 'claude'] as const)('%s Device filter rejects an inferred completion without changing normalizer output', async engine => {
  vi.useFakeTimers()
  const f = fixture(engine)
  const codex = new CodexNormalizer('live')
  const claude = newTurnState()
  const normalizeUser = (text: string) => engine === 'codex'
    ? codex.ingest(JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: text } }))
    : lineToEvents(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }), claude)
  const observe = (events: LiveEvent[]) => {
    for (const [index, event] of events.entries()) {
      if (isDeviceInputBoundary(inlineSubmission.policy(engine), events, index)) continue
      if (event.type === 'turn_started') f.start(event.payload.userMessage)
      if (event.type === 'turn_ended') f.end()
    }
  }
  await f.send('A'); await vi.advanceTimersByTimeAsync(0); observe(normalizeUser('A'))
  if (engine === 'claude') claude.pendingTools.add('running-tool')
  await f.send('B'); await vi.advanceTimersByTimeAsync(0)
  const inputEvents = normalizeUser('B')
  expect(inputEvents.map(event => event.type)).toEqual(['turn_ended', 'turn_started'])
  if (engine === 'claude') expect(claude.pendingTools.has('running-tool')).toBe(false) // unchanged shared normalizer
  observe(inputEvents)
  expect(f.receipt('A').state).toBe('started')
  expect(f.receipt('B').state).toBe('started')
  const endEvents = engine === 'codex'
    ? codex.ingest(JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }))
    : (() => {
      claude.pendingTools.delete('running-tool')
      return lineToEvents(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }), claude)
    })()
  expect(endEvents.some(event => event.type === 'turn_ended')).toBe(true)
  observe(endEvents)
  expect(f.receipt('A').state).toBe('unknown')
  expect(f.receipt('B').state).toBe('unknown')
  f.controller.forget('agent')
})

it('excludes legacy writes only during Device ownership of the same pane', async () => {
  vi.useFakeTimers()
  const writes: string[] = []
  let finish!: () => void
  const controller = makeDevice({
    inject: async () => { writes.push('device'); await new Promise<void>(resolve => { finish = resolve }); return true },
  })
  await controller.legacyWrite('agent', async () => { writes.push('local-before') })
  controller.submit('agent', 'A', 'delivery-A')
  await vi.advanceTimersByTimeAsync(0)
  const local = controller.legacyWrite('agent', async () => { writes.push('local-after') })
  await controller.legacyWrite('other', async () => { writes.push('other-pane') })
  expect(writes).toEqual(['local-before', 'device', 'other-pane'])
  finish()
  await vi.advanceTimersByTimeAsync(0)
  await local
  expect(writes).toEqual(['local-before', 'device', 'other-pane', 'local-after'])
  controller.forget('agent')
})

// A client's keys (`agent_keys`, core/input.ts) take the pane alone. Under the lock every write takes, they ran beside the
// core's own writes: a key landed between a message's paste and its Enter, or between a retry's keys (#4886).
describe('the pane alone (exclusiveWrite)', () => {
  const gate = () => {
    let open!: () => void
    const shut = new Promise<void>(resolve => { open = resolve })
    return { shut, open: () => open() }
  }

  it('waits for the writes in the pane, then holds every later write and a Device write until it ends, never another pane', async () => {
    vi.useFakeTimers()
    const writes: string[] = []
    const message = gate(), keys = gate()
    const device = makeDevice({ inject: async (_id, text) => { writes.push(`device ${text}`); return true } })
    const pasted = device.legacyWrite('agent', async () => { writes.push('paste'); await message.shut; writes.push('Enter') })
    const alone = device.exclusiveWrite('agent', Date.now() + 8_000, async () => {
      writes.push('key Down'); await keys.shut; writes.push('key Enter'); return 'pressed'
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual(['paste'])
    expect(device.paneHeld('agent')).toBe(false)
    message.open()
    await pasted
    expect(writes).toEqual(['paste', 'Enter', 'key Down'])
    expect(device.paneHeld('agent')).toBe(true)
    const retry = device.legacyWrite('agent', async () => { writes.push('retry') })
    device.submit('agent', 'from the lamp', 'lamp-1')
    await device.legacyWrite('other', async () => { writes.push('other pane') })
    await vi.advanceTimersByTimeAsync(500)
    expect(writes).toEqual(['paste', 'Enter', 'key Down', 'other pane'])
    keys.open()
    expect(await alone).toBe('pressed')
    await retry
    await vi.advanceTimersByTimeAsync(200)
    expect(writes).toEqual(['paste', 'Enter', 'key Down', 'other pane', 'key Enter', 'retry', 'device from the lamp'])
    device.forget('agent')
  })

  it('runs nothing and comes back null once it waited past its deadline, and the next one waiting goes', async () => {
    vi.useFakeTimers()
    const device = makeDevice({})
    const writing = gate(), ran: string[] = []
    const held = device.legacyWrite('agent', () => writing.shut)
    const late = device.exclusiveWrite('agent', Date.now() + 1_000, async () => { ran.push('late') })
    const next = device.exclusiveWrite('agent', Date.now() + 8_000, async () => { ran.push('next'); return 'next' })
    let answered: unknown = 'waiting'
    void late.then(value => { answered = value })
    await vi.advanceTimersByTimeAsync(999)
    expect(answered).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toBeNull()
    writing.open()
    await held
    expect(await next).toBe('next')
    // A deadline already past when the pane is free runs nothing either.
    expect(await device.exclusiveWrite('agent', Date.now() - 1, async () => { ran.push('past') })).toBeNull()
    expect(ran).toEqual(['next'])
    // One that throws lets the pane go all the same.
    await expect(device.exclusiveWrite('agent', Date.now() + 1_000, async () => { throw new Error('pane gone') })).rejects.toThrow('pane gone')
    expect(device.paneHeld('agent')).toBe(false)
    expect(await device.exclusiveWrite('agent', Date.now() + 1_000, async () => 'free')).toBe('free')
  })
})

it('says why a write the pane refused was not typed, when a dialog opened after the look for one', async () => {
  // The look before the write found the composer; the engine opened a permission prompt in between, and the
  // write refused it unwritten (core/input.ts, messageHold.ts). The refusal carries that reason, not a paste
  // that failed.
  const onDelivery = vi.fn()
  const results: TerminalActionResult[] = [
    { state: 'failed', dispatch: 'not_started', reason: 'permission_open' },
    { state: 'failed', dispatch: 'not_started', reason: 'terminal agent is unavailable' },
  ]
  const device = makeDevice({ inject: async () => results.shift()!, isAwaitingUser: async () => false, onDelivery })
  device.submit('agent', 'A', 'delivery-A')
  await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'delivery-A', state: 'rejected', reason: 'permission_open' })))
  device.submit('agent', 'B', 'delivery-B')
  await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'delivery-B', state: 'rejected', reason: 'paste_failed' })))
  device.forget('agent')
})

// #4843: the lamp's message to a working Claude Code or Codex was typed into the composer as it stood, a person's draft
// included, and the two were sent together. Its write is held, nothing written (core/input.ts), and it waits here.
describe('a person\'s draft in the box', () => {
  const draftHold: TerminalActionResult = { state: 'failed', dispatch: 'not_started', reason: 'box_not_empty' }
  const executedWrite: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }

  function drafted() {
    let draft = true
    const inject = vi.fn(async (_target: string, _text: string) => draft ? draftHold : executedWrite)
    const sendKey = vi.fn(async () => true)
    const onDelivery = vi.fn(), statuses: unknown[] = []
    const device = makeDevice({ inject, sendKey, onDelivery, isAwaitingUser: async () => false,
      onInputStatus: event => statuses.push(event), capture: async () => '› ' })
    device.onTurnStarted('agent', 'existing task')
    return { device, inject, sendKey, onDelivery, statuses, clear: () => { draft = false } }
  }

  it('pastes nothing while the draft stays, then pastes at the next look once it is gone', async () => {
    vi.useFakeTimers()
    const d = drafted()
    d.device.submit('agent', 'A', 'A')
    await vi.advanceTimersByTimeAsync(0)
    expect(d.statuses).toContainEqual({ sessionId: 'agent', deliveryId: 'A', mode: 'daemon_queue', phase: 'waiting_for_user' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(d.onDelivery).not.toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'A', state: 'rejected' }))
    expect(d.onDelivery).not.toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'A', state: 'delivered' }))
    expect(d.sendKey).not.toHaveBeenCalled()
    d.clear()
    await vi.advanceTimersByTimeAsync(1500)
    expect(d.onDelivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'A', state: 'delivered' }))
    expect(d.inject).toHaveBeenLastCalledWith('agent', 'A', expect.any(Function))
    d.device.forget('agent')
  })

  it('gives the message up as draft_open once the draft stays three minutes, and the next one goes', async () => {
    vi.useFakeTimers()
    const d = drafted()
    d.device.submit('agent', 'A', 'A')
    d.device.submit('agent', 'B', 'B')
    await vi.advanceTimersByTimeAsync(179_000)
    expect(d.onDelivery).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'rejected' }))
    await vi.advanceTimersByTimeAsync(3_000)
    expect(d.onDelivery).toHaveBeenCalledWith({ sessionId: 'agent', deliveryId: 'A', state: 'rejected', reason: 'draft_open' })
    expect(d.inject).toHaveBeenLastCalledWith('agent', 'B', expect.any(Function))
    expect(d.sendKey).not.toHaveBeenCalled()
    d.clear()
    await vi.advanceTimersByTimeAsync(1500)
    expect(d.onDelivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'B', state: 'delivered' }))
    expect(d.onDelivery).not.toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'A', state: 'delivered' }))
    d.device.forget('agent')
  })
})

// "Later" on a fake clock: past every retry the device could schedule (VERIFY_MS, 1.5 s) several times over,
// at no cost in real time. It waited 2 s of real time, which with the wait before it took the case past
// vitest's 5 s in a full run under load.
it('refuses with the reason a message typed but not sent, its Enter withheld as a dialog opened, and presses no Enter later', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  const onDelivery = vi.fn(), sendKey = vi.fn(async () => true)
  const device = makeDevice({ inject: async () => ({ state: 'unknown', dispatch: 'possibly_executed', reason: 'enter_withheld:question_open' }),
    isAwaitingUser: async () => false, onDelivery, sendKey, capture: async () => '› A' })
  device.submit('agent', 'A', 'delivery-A')
  await vi.waitFor(() => expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'delivery-A', state: 'rejected', reason: 'enter_withheld' })))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(sendKey).not.toHaveBeenCalled()
  device.forget('agent')
})

describe('a message typed whose Enter waits (#5716)', () => {
  const waits = { end: 'waits', reason: 'left_in_box' } as const
  const ok = { state: 'succeeded', dispatch: 'executed', value: undefined } as never
  const held = () => {
    vi.useFakeTimers()
    let kept = false, stopped = false
    const onDelivery = vi.fn(), onInputStatus = vi.fn(), look = vi.fn<() => Promise<LeftEnd>>(async () => waits)
    const inject = vi.fn<(id: string, text: string) => Promise<TerminalActionResult>>(async () => ok)
    inject.mockImplementationOnce(async () => { kept = true; return terminalEnterWithheld('screen_unreadable') })
    const validate = vi.fn(async () => true)
    const device = makeDevice({ inject, validateRuntime: validate, isAwaitingUser: async () => false, onDelivery, onInputStatus, capture: async () => '› ',
      left: { look: async () => { const end = await look(); if (end.end !== 'waits') kept = false; return end }, keep: () => {}, has: () => kept, stopped: () => stopped, going: () => () => !stopped } })
    return { device, inject, validate, look, onDelivery, onInputStatus, stop: () => { stopped = true }, said: () => onDelivery.mock.calls.map(([e]) => [e.deliveryId, e.state, e.reason].filter(Boolean).join(' ')) }
  }
  afterEach(() => { vi.useRealTimers() })

  it('waits as behind a dialog, typed once, and goes before the next', async () => {
    const d = held()
    d.device.submit('agent', 'A', 'A')
    d.device.submit('agent', 'B', 'B')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(d.inject.mock.calls.map((call) => call[1])).toEqual(['A'])
    expect(d.onInputStatus).toHaveBeenLastCalledWith(expect.objectContaining({ deliveryId: 'A', phase: 'waiting_for_user' }))
    d.look.mockResolvedValueOnce({ end: 'sent', result: ok })
    await vi.advanceTimersByTimeAsync(6_000)
    expect(d.inject.mock.calls.map((call) => call[1])).toEqual(['A', 'B'])
    expect(d.said()).toEqual(['A queued', 'B queued', 'A delivered', 'B delivered'])
    d.device.forget('agent')
  })

  it('never expires, and past 3 minutes is looked at only when something happens', async () => {
    const d = held()
    d.device.submit('agent', 'A', 'A')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const looks = d.look.mock.calls.length
    expect(looks).toBeLessThanOrEqual(121)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(d.look).toHaveBeenCalledTimes(looks)
    expect(d.said()).toEqual(['A queued'])
    d.look.mockResolvedValueOnce({ end: 'sent', result: ok })
    d.device.onTurnEnded('agent')
    await vi.advanceTimersByTimeAsync(0)
    expect(d.said()).toEqual(['A queued', 'A delivered'])
    d.device.forget('agent')
  })

  it.each([['gone', 'A unknown dispatch_ambiguous'], ['theirs', 'A rejected enter_withheld'], ['lost', 'A rejected enter_withheld']] as const)(
    'ends once its box says %s', async (end, said) => {
      const d = held()
      d.look.mockResolvedValueOnce({ end })
      d.device.submit('agent', 'A', 'A')
      await vi.advanceTimersByTimeAsync(3_000)
      expect(d.said()).toEqual(['A queued', said])
      expect(d.inject).toHaveBeenCalledOnce()
      d.device.forget('agent')
    })

  it('is not taken back once typed, waiting or as it is looked at again', async () => {
    const d = held()
    d.device.submit('agent', 'A', 'A')
    await vi.advanceTimersByTimeAsync(100)
    expect(d.device.cancelDelivery('A')).toBe(false)
    // Taken off the queue for its next look, whose check of the pane has not answered yet.
    let answer!: (alive: boolean) => void
    d.validate.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(d.device.cancelDelivery('A')).toBe(false)
    d.look.mockResolvedValueOnce({ end: 'sent', result: ok })
    answer(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(d.said()).toEqual(['A queued', 'A delivered'])
    d.device.forget('agent')
  })

  it('one that waits as a Stop comes is never typed, and the next one is', async () => {
    const d = held()
    let open = true, stops = 0
    const device = makeDevice({ inject: d.inject.mockReset().mockResolvedValue(ok), validateRuntime: async () => true, isAwaitingUser: async () => open, onDelivery: d.onDelivery, capture: async () => '› ',
      left: { look: async () => waits, keep: () => {}, has: () => false, stopped: () => false, going: () => { const at = stops; return () => stops === at } } })
    device.submit('agent', 'A', 'A')
    await vi.advanceTimersByTimeAsync(3_000)
    stops++
    device.submit('agent', 'B', 'B')
    open = false
    await vi.advanceTimersByTimeAsync(6_000)
    expect(d.inject.mock.calls.map((call) => call[1])).toEqual(['B'])
    expect(d.said()).toEqual(['A queued', 'B queued', 'A rejected cancelled', 'B delivered'])
    device.forget('agent')
  })

  it('is cancelled by a Stop', async () => {
    const d = held()
    d.device.submit('agent', 'A', 'A')
    await vi.advanceTimersByTimeAsync(1_000)
    d.stop()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(d.said()).toEqual(['A queued', 'A unknown cancelled_after_paste'])
    d.device.forget('agent')
  })
})

// #6176: a Device's message typed while the agent works, then a question the agent asks over its box. Its Enter is in: the
// engine took it, and the pane goes to the answer at once, not after its looks for a box the answer has to close.
describe('a message typed as the agent asks something', () => {
  afterEach(() => vi.useRealTimers())

  const asked = (asking: boolean) => {
    vi.useFakeTimers()
    const onDelivery = vi.fn(), sendKey = vi.fn(async () => true), statuses: string[] = [], kept: string[] = []
    let held = 0
    const device = makeDevice({ onDelivery, sendKey, capture: async () => null, isAwaitingUser: async () => false,
      asking: async () => asking, acquireControl: () => { held++; return () => { held-- } },
      left: { keep: (_id: string, text: string) => { kept.push(text) }, going: () => () => true, has: () => false, stopped: () => false } as unknown as DeviceInputDeps['left'],
      onInputStatus: event => { if (event.deliveryId === 'A') statuses.push(event.phase) } })
    device.onTurnStarted('agent', 'existing task')
    const outcomes = () => onDelivery.mock.calls.map(([event]) => event).filter(event => event.deliveryId === 'A')
      .map(event => event.reason ? `${event.state} ${event.reason}` : event.state)
    return { device, sendKey, statuses, kept, outcomes, held: () => held }
  }

  it('lets the pane go once its Enter is in, says it was taken once, and presses nothing after', async () => {
    const d = asked(true)
    d.device.submit('agent', 'look at the logs', 'A')
    await vi.advanceTimersByTimeAsync(1)
    expect(d.held()).toBe(0)
    // Answered No: its own turn follows.
    d.device.onTurnStarted('agent', 'look at the logs')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(d.statuses.filter(phase => phase === 'accepted')).toEqual(['accepted'])
    expect(d.outcomes()).toEqual(['queued', 'delivered', 'started'])
    expect(d.sendKey).not.toHaveBeenCalled()
    d.device.forget('agent')
  })

  it('says nothing more of it when no turn of its own follows, and keeps its words for the next write to look at', async () => {
    const d = asked(true)
    d.device.submit('agent', 'look at the logs', 'A')
    await vi.advanceTimersByTimeAsync(1)
    // Answered Yes: the engine read it in the same turn, which ends.
    d.device.onTurnEnded('agent')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(d.statuses.filter(phase => phase === 'accepted' || phase === 'unconfirmed')).toEqual(['accepted'])
    expect(d.outcomes()).toEqual(['queued', 'delivered'])
    expect(d.kept).toEqual(['look at the logs'])
    expect(d.sendKey).not.toHaveBeenCalled()
    d.device.forget('agent')
  })

  it('its own turn begun while the question is read: started, said taken once, its words kept by no one', async () => {
    vi.useFakeTimers()
    let read!: (open: boolean) => void
    const kept: string[] = [], statuses: string[] = [], onDelivery = vi.fn()
    const device = makeDevice({ onDelivery, capture: async () => null, isAwaitingUser: async () => false,
      asking: () => new Promise<boolean>((done) => { read = done }), acquireControl: () => () => {},
      left: { keep: (_id: string, text: string) => { kept.push(text) }, going: () => () => true, has: () => false, stopped: () => false } as unknown as DeviceInputDeps['left'],
      onInputStatus: event => { if (event.deliveryId === 'A') statuses.push(event.phase) } })
    device.onTurnStarted('agent', 'existing task')
    device.submit('agent', 'look at the logs', 'A')
    await vi.advanceTimersByTimeAsync(1)
    device.onTurnStarted('agent', 'look at the logs')
    read(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(statuses.filter(phase => phase === 'accepted')).toEqual(['accepted'])
    expect(kept).toEqual([])
    expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'A', state: 'started' }))
    device.forget('agent')
  })

  it('ends as stopped, its words kept by no one, when a Stop comes while the question is read', async () => {
    vi.useFakeTimers()
    let going = true, read!: (open: boolean) => void
    const kept: string[] = [], statuses: string[] = [], onDelivery = vi.fn()
    const device = makeDevice({ onDelivery, capture: async () => null, isAwaitingUser: async () => false,
      asking: () => new Promise<boolean>((done) => { read = done }), acquireControl: () => () => {},
      left: { keep: (_id: string, text: string) => { kept.push(text) }, going: () => () => going, has: () => false, stopped: () => false } as unknown as DeviceInputDeps['left'],
      onInputStatus: event => { if (event.deliveryId === 'A') statuses.push(event.phase) } })
    device.onTurnStarted('agent', 'existing task')
    device.submit('agent', 'look at the logs', 'A')
    await vi.advanceTimersByTimeAsync(1)
    going = false
    read(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(statuses).not.toContain('accepted')
    expect(kept).toEqual([])
    expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'A', state: 'unknown', reason: 'cancelled_after_paste' }))
    device.forget('agent')
  })

  // Claude Code 2.1.358 draws its permission over a draft in its box (#6173): words seen there are not taken.
  it('says nothing taken of its words seen under a permission drawn over them, and presses no Enter on them', async () => {
    vi.useFakeTimers()
    const pane = readFileSync(new URL('../engines/claude/__fixtures__/draft-permission-2.1.358-80x24.txt', import.meta.url), 'utf8')
    const onDelivery = vi.fn(), sendKey = vi.fn(async () => true), statuses: string[] = []
    const device = makeDevice({ onDelivery, sendKey, capture: async () => pane, isAwaitingUser: async () => true, asking: async () => true,
      left: { keep: () => {}, going: () => () => true, has: () => false, stopped: () => false } as unknown as DeviceInputDeps['left'],
      onInputStatus: event => { if (event.deliveryId === 'A') statuses.push(event.phase) } })
    device.onTurnStarted('agent', 'existing task')
    device.submit('agent', 'half a made-up sentence', 'A')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(statuses).not.toContain('accepted')
    expect(sendKey).not.toHaveBeenCalled()
    device.forget('agent')
  })

  it('keeps the pane through its looks on a screen it cannot read with nothing asked, as before', async () => {
    const d = asked(false)
    d.device.submit('agent', 'look at the logs', 'A')
    await vi.advanceTimersByTimeAsync(1)
    expect(d.held()).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(d.held()).toBe(0)
    expect(d.statuses).toContain('unconfirmed')
    d.device.forget('agent')
  })
})
