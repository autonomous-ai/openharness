import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { TAB_KEY_OFF, TAB_RELAY_OFF } from '../core/api.js'
import type { RegisteredSession } from '../lib/registry.js'
import { runServiceProcess } from './process.js'
import { agentsIn, daemonIn, isSession, processCoreApi, UNASKED, type ShownAgent } from './processCoreApi.js'
import { turnsLink } from './turnsLink.js'

it('asks the core to count a service\'s counters, never waiting on it nor throwing when it cannot', async () => {
  const ask = vi.fn(async (): Promise<Record<string, unknown>> => ({ ok: true }))
  const api = processCoreApi('/data', 'messages', { ask })
  api.count!('agent_keys_sent')
  expect(ask).toHaveBeenCalledWith('count', { metric: 'agent_keys_sent' })
  ask.mockRejectedValueOnce(new Error('Disconnected'))
  expect(() => api.count!('agent_messages_sent_across_tabs')).not.toThrow()
  await Promise.resolve()
})

/** The core's end of a service's link: what the service sent, and the core's word that it took the link. */
class LinkSocket extends EventEmitter {
  readyState: number = WebSocket.CONNECTING
  readonly sent: Array<{ type: string; payload: Record<string, unknown> }> = []
  send(data: string): void { this.sent.push(JSON.parse(data)) }
  close(): void {}
  open(): void { this.readyState = WebSocket.OPEN; this.emit('open') }
  say(frame: unknown): void { this.emit('message', Buffer.from(JSON.stringify(frame))) }
  drop(): void { this.readyState = WebSocket.CLOSED; this.emit('close', 1006) }
  counts(): unknown[] { return this.sent.filter((frame) => frame.type === 'service_query' && frame.payload.query === 'count').map((frame) => frame.payload.metric) }
}

it('counts over the service\'s own link while the core holds it, from any copy of its API, and drops a count before and after (#5944)', async () => {
  const socket = new LinkSocket()
  const service = runServiceProcess({
    name: 'accounts', socketPath: '/s', machineId: 'm', token: 't', requests: {}, env: {}, log: () => {},
    connect: () => socket as unknown as WebSocket,
  })
  // A copy, as a service's handlers get it (framePublisher.ts `scope`): counts are looked up as they are made.
  const api = { ...processCoreApi('/data', 'accounts') }
  expect(() => api.count!('account_add_claude_ok')).not.toThrow()
  socket.open()
  api.count!('account_add_codex_ok')
  socket.say({ type: 'connected' })
  api.count!('account_switch_claude_tap_done')
  expect(socket.counts()).toEqual(['account_switch_claude_tap_done'])
  socket.drop()
  expect(() => api.count!('account_remove_codex_in_use')).not.toThrow()
  expect(socket.counts()).toEqual(['account_switch_claude_tap_done'])
  service.stop()
  await Promise.resolve()
})

it('counts over the new link once the core takes the service back, and an older link closing leaves a newer one (#5944)', async () => {
  const link = { name: 'accounts', socketPath: '/s', machineId: 'm', token: 't', requests: {}, env: {}, log: () => {}, initialBackoffMs: 0 }
  const first = new LinkSocket(), back = new LinkSocket(), other = new LinkSocket()
  let redialled!: () => void
  const dialledAgain = new Promise<void>((resolve) => { redialled = resolve })
  const sockets = [first, back]
  const service = runServiceProcess({ ...link, connect: () => { const socket = sockets.shift()!; if (socket === back) redialled(); return socket as unknown as WebSocket } })
  const api = processCoreApi('/data', 'accounts')
  first.open(); first.say({ type: 'connected' })
  first.drop()
  await dialledAgain
  back.open(); back.say({ type: 'connected' })
  api.count!('account_add_claude_ok')
  expect(back.counts()).toEqual(['account_add_claude_ok'])
  // A second link under the same name (a test's, or a host's mistake): whichever closes, the one still open counts.
  const second = runServiceProcess({ ...link, connect: () => other as unknown as WebSocket })
  other.open(); other.say({ type: 'connected' })
  service.stop(); back.drop()
  api.count!('account_remove_codex_in_use')
  expect(other.counts()).toEqual(['account_remove_codex_in_use'])
  expect(back.counts()).toEqual(['account_add_claude_ok'])
  second.stop(); other.drop()
})

it('builds each service\'s core API under the name it runs as, so its counts go over its own link', () => {
  const dir = dirname(fileURLToPath(import.meta.url))
  const built = readdirSync(dir).filter((file) => file.endsWith('Process.ts')).map((file) => {
    const source = readFileSync(join(dir, file), 'utf8')
    return { file, api: [...new Set([...source.matchAll(/processCoreApi\([^,]+,\s*'(\w+)'/g)].map((m) => m[1]))], runs: [...source.matchAll(/\bname: '(\w+)'/g)].map((m) => m[1]) }
  }).filter((service) => service.api.length > 0)
  expect(built.length).toBeGreaterThan(20)
  for (const service of built) expect(service.api, service.file).toEqual(service.runs)
})

import { usageTarget } from '../lib/agentUsageWire.js'

const agent = (agentId: string, over: Partial<RegisteredSession> = {}) => ({ agentId, sessionId: `s-${agentId}`, engine: 'claude', cwd: `/work/${agentId}`, ...over }) as RegisteredSession

describe('the core API a light service runs on in its own process', () => {
  it('retains the observed runtime profile and treats absent or malformed older projections as unknown', () => {
    const api = processCoreApi('/data', 'worker')
    const selectedModel = 'runtime-v1:a1:claude:opus@high'
    expect(api.agents.runtimeProfile({ ...agent('a1'), selectedModel } as ShownAgent)).toBe(selectedModel)
    for (const value of [undefined, null, 42, {}]) {
      expect(api.agents.runtimeProfile({ ...agent('a1'), selectedModel: value } as ShownAgent)).toBeNull()
    }
  })
  it('reads only an exact validated usage snapshot, without reading a transcript', async () => {
    const target = usageTarget(agent('a', { transcriptPath: '/fixture/session', registeredAt: 1 }))
    expect(await processCoreApi('/data', 'projects').usage!(target)).toBeNull()
    const ask = vi.fn(async () => ({ target, value: { totalTokens: 4, updatedAt: '2026-10-01T00:00:00Z' } }))
    const api = processCoreApi('/data', 'projects', { ask })
    expect(await api.usage!(target)).toMatchObject({ totalTokens: 4 })
    for (const answer of [{}, { target: { ...target, sessionId: 'other' }, value: null }, { target, value: { totalTokens: -1 } }]) {
      ask.mockResolvedValueOnce(answer as never)
      expect(await api.usage!(target)).toBeNull()
    }
    ask.mockRejectedValueOnce(new Error('offline'))
    expect(await api.usage!(target)).toBeNull()
  })
  it('answers the agents from what the core last said, by agent id or session id', () => {
    const live = [agent('a1'), agent('a2')]
    const api = processCoreApi('/data', 'projects', { live: () => live, advertised: () => [live[1]] })
    expect(api.dataDir).toBe('/data')
    expect(api.agents.live()).toEqual(live)
    expect(api.agents.all()).toEqual(live)
    expect(api.agents.advertised()).toEqual([live[1]])
    expect(api.agents.byAgent('a2')).toEqual(live[1])
    expect(api.agents.resolve('s-a1')).toEqual(live[0])
    expect(api.agents.resolve('nobody')).toBeUndefined()
  })

  it('answers agents it was never told of as none, and what these services never ask as nothing', async () => {
    const api = processCoreApi('/data', 'usage')
    expect(api.agents.live()).toEqual([])
    expect(api.agents.advertised()).toEqual([])
    expect(api.agents.byAgent('a1')).toBeUndefined()
    expect(api.agents.displayName(agent('a1'))).toBe('')
    expect(api.agents.terminalAvailable('a1')).toBe(false)
    // Only the core launches a terminal (#893): a service in its own process is refused.
    await expect(api.terminals.open({ argv: ['/bin/sh'] } as never)).resolves.toEqual({ ok: false, error: 'SERVICE_UNAVAILABLE' })
    api.agents.sync(agent('a1'))
    await expect(api.agents.runtimeModels()).resolves.toEqual([])
    expect(api.agents.runtimeProfile(agent('a1'))).toBeNull()
    api.agents.setRuntime('a1', 'opus')
    await expect(api.agents.fork('a1')).resolves.toEqual({ ok: false, error: 'UNSUPPORTED' })
    api.turns.send('a1', 'text')
    api.turns.stop('a1', 'program')
    expect(await api.turns.recent('a1', 3)).toEqual([])
    expect(await api.turns.asks('a1')).toEqual([])
    api.questions.answer('a1', 'q', {})
    await expect(api.questions.answerReviewed({} as never)).resolves.toBe(false)
    await expect(api.questions.open('a1')).resolves.toBeNull()
    expect(api.transcripts.databaseHistory(agent('a1'))).toBeUndefined()
    expect(await api.transcripts.lastTurn('s1')).toBeNull()
    await expect(api.account.mintGridName()).resolves.toBeNull()
    // A service holds no credential, and says which one asked.
    await expect(api.account.accessToken()).rejects.toThrow('usage holds no credential')
    await expect(api.account.privateGridName()).resolves.toBeNull()
    expect(api.account.machineName()).toBeNull()
    api.clients.viewerChanged('a1')
    expect(api.clients.viewerFrame('c1', 'viewer_data', {})).toBe(false)
    api.clients.gridNamed('grid')
    api.clients.dshInstallStatus({ phase: 'clone' })
    // What only the devices ask (services/devices.ts): nothing, from every other service.
    expect([api.machine.id(), api.machine.computerId(), api.machine.name()]).toEqual(['', '', ''])
    await expect(api.agents.activityText('a1')).resolves.toBeNull()
    await expect(UNASKED.activity()).resolves.toEqual({})
    // With no link to the core it reports no activity; with one, what the core answered, and only valid states.
    await expect(api.agents.activity(['a1'])).resolves.toEqual({})
    const ask = vi.fn(async (_query: string, _payload: Record<string, unknown>): Promise<Record<string, unknown>> => ({ activity: { a1: 'working', a2: 'idle', a3: 'unknown', a4: 'bogus', a5: 7 } }))
    const linked = processCoreApi('/data', 'messages', { ask })
    await expect(linked.agents.activity(['a1', 'a2'])).resolves.toEqual({ a1: 'working', a2: 'idle', a3: 'unknown' })
    expect(ask).toHaveBeenCalledWith('activity', { agentIds: ['a1', 'a2'] })
    // A core that could not say is a failure, never an answer that names no agent (which is one not live): Agent Messages
    // logs it (messages/mailbox.ts `turnClosed`, #5747). By the core's code, or NO_ACTIVITY.
    for (const answer of [{}, { activity: 'x' }, { activity: null }]) {
      ask.mockResolvedValueOnce(answer)
      await expect(linked.agents.activity(['a1'])).rejects.toMatchObject({ code: 'NO_ACTIVITY' })
    }
    ask.mockResolvedValueOnce({ error: 'SERVICE_UNAVAILABLE' })
    await expect(linked.agents.activity(['a1'])).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    ask.mockRejectedValueOnce(new Error('offline'))
    await expect(linked.agents.activity(['a1'])).rejects.toThrow('offline')
    // The one-line summaries: none without a link; with one, the core's strings under the agents asked about. An older core
    // answers `activity` without `summaries`, and that reads as none.
    await expect(UNASKED.summaries()).resolves.toEqual({})
    await expect(api.agents.summaries(['a1'])).resolves.toEqual({})
    const askSummaries = vi.fn(async (_query: string, _payload: Record<string, unknown>): Promise<Record<string, unknown>> => ({ activity: {}, summaries: { a1: 'Fix the login', a2: 7, a3: '' } }))
    const withSummaries = processCoreApi('/data', 'messages', { ask: askSummaries })
    await expect(withSummaries.agents.summaries(['a1', 'a2'])).resolves.toEqual({ a1: 'Fix the login' })
    expect(askSummaries).toHaveBeenCalledWith('activity', { agentIds: ['a1', 'a2'], summaries: true })
    for (const answer of [{ activity: {} }, { summaries: 'x' }, { summaries: null }]) {
      askSummaries.mockResolvedValueOnce(answer)
      await expect(withSummaries.agents.summaries(['a1'])).resolves.toEqual({})
    }
    askSummaries.mockRejectedValueOnce(new Error('offline'))
    await expect(withSummaries.agents.summaries(['a1'])).resolves.toEqual({})
    expect(api.account.signedIn()).toBe(false)
    expect(api.account.environment()).toBe('')
    // What the devices' process starts from before it asks the core for the list, and all any other process has.
    await expect(api.account.machines()).resolves.toEqual({ status: 503, body: {} })
    await expect(UNASKED.account.machines()).resolves.toEqual({ status: 503, body: {} })
    api.clients.sendLocal({ type: 'dial_focus', payload: {} })
    expect(api.clients.sendToWindow('w1', { type: 'dial_form', payload: {} })).toBe(false)
    expect(api.clients.hasWindow()).toBe(false)
    api.clients.devicesChanged({})
    api.clients.dialWatching(true)
    // What only the recaps ask (services/recaps.ts): nothing, from every other service.
    api.clients.turnCard({ type: 'commander_event', agentId: 'a', dbSessionId: 's', payload: {} })
    api.clients.turnSummary({ type: 'turn_summary' })
    expect(await api.transcripts.lastTurn('s1')).toBeNull()
    // With no way to ask the core, it acts on nothing: no agent made, no turn, no window told.
    await expect(api.agents.create({ engine: 'claude', cwd: '/w', dsh: null, prompt: 'p', name: 'n', bypassPermission: false }))
      .resolves.toEqual({ ok: false, error: 'SERVICE_UNAVAILABLE' })
    expect(api.agents.dsh(agent('a1'))).toBeNull()
    api.clients.windows({ type: 'orchestrator_changed', payload: {} })
    api.turns.deliver('a1', 'text', 'd1')
    expect(api.turns.cancelDelivery('d1')).toBe(false)
    expect(api.daemon).toMatchObject({ command: 'harness', port: 0 })
    expect(api.daemon.machineId()).toBe('')
    expect(await api.account.backend('GET', '/api/agent-messages')).toEqual({ status: 503, body: { error: 'SERVICE_UNAVAILABLE' } })
    // With no core to ask, no account either.
    expect(await api.account.identity()).toBeNull()
    expect(api.account.onNotice(() => {})()).toBeUndefined()
  })

  it('reads the account\'s backend through the core for an experiment, and hears the notices it is told', async () => {
    let answer: Record<string, unknown> | Error = { status: 200, body: { success: true } }
    const ask = vi.fn(async () => { if (answer instanceof Error) throw answer; return answer })
    const listeners: Array<(notice: never) => void> = []
    const api = processCoreApi('/data', 'messages', { ask, onNotice: (listener) => { listeners.push(listener as never); return () => {} } })
    expect(await api.account.backend('PATCH', '/api/agent-messages/tabs/t1', { enabled: true })).toEqual({ status: 200, body: { success: true } })
    expect(ask).toHaveBeenLastCalledWith('backend', { method: 'PATCH', path: '/api/agent-messages/tabs/t1', body: { enabled: true } })
    await api.account.backend('GET', '/api/agent-messages')
    expect(ask).toHaveBeenLastCalledWith('backend', { method: 'GET', path: '/api/agent-messages' })
    answer = { error: 'INVALID_REQUEST' }
    expect(await api.account.backend('GET', '/nope')).toEqual({ status: 502, body: { error: 'INVALID_REQUEST' } })
    answer = { status: 200 }
    expect(await api.account.backend('GET', '/api/x')).toEqual({ status: 502, body: { error: 'BACKEND_UNREACHABLE' } })
    answer = new Error('the link went')
    expect(await api.account.backend('GET', '/api/x')).toEqual({ status: 503, body: { error: 'SERVICE_UNAVAILABLE' } })
    api.account.onNotice(() => {})
    expect(listeners).toHaveLength(1)
  })

  it('reads the backend through the core, and says a refusal as the core said it', async () => {
    const ask = vi.fn(async (_query: string, _payload: Record<string, unknown>): Promise<Record<string, unknown>> => ({ status: 200, body: { data: { tabs: [] } } }))
    const api = processCoreApi('/data', 'sharing', { ask })
    expect(await api.account.backend('GET', '/api/harness-shares')).toEqual({ status: 200, body: { data: { tabs: [] } } })
    expect(ask).toHaveBeenCalledOnce()
    expect(ask).toHaveBeenCalledWith('backend', { method: 'GET', path: '/api/harness-shares' })
    // A route its service has not declared, and a service the core does not answer for (it is not an experiment).
    ask.mockResolvedValueOnce({ error: 'ROUTE_NOT_DECLARED' })
    expect(await api.account.backend('GET', '/api/machines')).toEqual({ status: 502, body: { error: 'ROUTE_NOT_DECLARED' } })
    ask.mockResolvedValueOnce({ error: 'NOT_AN_EXPERIMENT' })
    expect(await processCoreApi('/data', 'store', { ask }).account.backend('GET', '/api/harness-shares')).toEqual({ status: 502, body: { error: 'NOT_AN_EXPERIMENT' } })
  })

  it('gives the cloud agents their doors only with a core to ask, and never waits on or throws from them', async () => {
    expect(processCoreApi('/data', 'cloud').cloud).toBeUndefined()
    const ask = vi.fn(async (_query: string): Promise<Record<string, unknown>> => { throw new Error('gone') })
    const doors = processCoreApi('/data', 'cloud', { ask }).cloud!
    doors.publish([])
    doors.ask('cloud_1', 'cloud_q_1', { text: 'Which?', choices: [] })
    doors.unask('cloud_1', 'cloud_q_1')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ask.mock.calls.map(([query]) => query)).toEqual(['cloud_publish', 'cloud_ask', 'cloud_unask'])
  })

  it('acts on the core for an experiment: agents made, turns stopped and delivered, windows told, each asked', async () => {
    const answers: Record<string, Record<string, unknown> | Error> = {
      create: { ok: true, agentId: 'made' }, stop_turn: { ok: true }, windows: {}, deliver: {}, cancel_delivery: { cancelled: true },
    }
    const ask = vi.fn(async (query: string) => {
      const answer = answers[query]
      if (answer instanceof Error) throw answer
      return answer
    })
    const shown = { ...agent('a1'), displayName: 'Planner', terminalAvailable: true, dshContext: { viewerUrl: 'http://127.0.0.1:1/', viewerName: 'CAD' } } as unknown as ShownAgent
    const api = processCoreApi('/data', 'orchestrator', {
      live: () => [shown, agent('a2')], ask, deliveries: turnsLink(ask),
      daemon: () => ({ command: `'node' 'cli.js'`, port: 18473, machineId: () => 'm', autonomousEnv: 'staging' }),
    })
    const request = { engine: 'claude' as const, cwd: '/w', dsh: null, prompt: 'p', name: 'n', bypassPermission: false }
    expect(await api.agents.create(request)).toEqual({ ok: true, agentId: 'made' })
    expect(ask).toHaveBeenCalledWith('create', request)
    answers.create = { ok: false, error: 'ENGINE_NOT_INSTALLED', detail: 'not here' }
    expect(await api.agents.create(request)).toEqual({ ok: false, error: 'ENGINE_NOT_INSTALLED', detail: 'not here' })
    answers.create = {}
    expect(await api.agents.create(request)).toEqual({ ok: false, error: 'CREATE_FAILED' })
    answers.create = new Error('the link went')
    expect(await api.agents.create(request)).toEqual({ ok: false, error: 'SERVICE_UNAVAILABLE' })
    expect(api.agents.displayName(shown)).toBe('Planner')
    expect(api.agents.terminalAvailable('a1')).toBe(true)
    expect(api.agents.terminalAvailable('a2')).toBe(false)
    expect(api.agents.dsh(shown)).toEqual({ viewerUrl: 'http://127.0.0.1:1/', viewerName: 'CAD' })
    expect(await api.turns.stop('a1', 'program')).toBe(true)
    api.clients.windows({ type: 'orchestrator_changed', payload: { id: 'p' } })
    answers.stop_turn = new Error('gone')
    answers.windows = new Error('gone')
    expect(await api.turns.stop('a1', 'program')).toBe(false)
    api.clients.windows({ type: 'orchestrator_changed', payload: { id: 'p' } })
    api.turns.deliver('a1', 'go', 'd1')
    await new Promise((settle) => setTimeout(settle, 0))
    expect(ask).toHaveBeenCalledWith('stop_turn', { agentId: 'a1' })
    expect(ask).toHaveBeenCalledWith('windows', { frame: { type: 'orchestrator_changed', payload: { id: 'p' } } })
    expect(ask).toHaveBeenCalledWith('deliver', { agentId: 'a1', text: 'go', deliveryId: 'd1' })
    expect(api.daemon.command).toBe(`'node' 'cli.js'`)
    expect(api.daemon.port).toBe(18473)
    expect(api.daemon.machineId()).toBe('m')
  })

  it('has Share\'s welcomes signed and its observers\' frames sent through the core, and watches through the link it is given', async () => {
    const answers: Record<string, Record<string, unknown> | Error> = { observer_key: { key: 'a2V5' }, observer_send: { sent: true } }
    const ask = vi.fn(async (query: string) => {
      const answer = answers[query]
      if (answer instanceof Error) throw answer
      return answer
    })
    const watch = { frame: vi.fn(async () => {}), close: vi.fn(async () => {}), onOutput: vi.fn(() => () => {}) }
    const api = processCoreApi('/data', 'sharing', { ask, watch, daemon: () => ({ command: 'x', port: 1, machineId: () => 'm', autonomousEnv: 'staging' }) })
    expect(await api.account.observerKey.publicKey()).toBe('a2V5')
    // Only Agent Messages is given shared tabs' keys (services/messagesProcess.ts): an experiment holds none, asker or not.
    expect(api.account.tabKey).toBe(TAB_KEY_OFF)
    expect(api.account.tabRelay).toBe(TAB_RELAY_OFF)
    // The account signed in here, asked of the core (core/experimentQueries.ts `account`): Share derives its tabs'
    // observers for it. A core that cannot say, or says something else, answers none.
    expect(await api.account.identity()).toBeNull()
    expect(ask).toHaveBeenCalledWith('account', {})
    answers.account = { accountId: 'u-bob', email: 'bob@x.io', extra: 1 }
    expect(await api.account.identity()).toEqual({ accountId: 'u-bob', email: 'bob@x.io' })
    for (const odd of [{ accountId: '', email: 'bob@x.io' }, { accountId: 'u-bob', email: '' }, { accountId: 7, email: 'bob@x.io' }, { accountId: 'u-bob' }, { error: 'NOT_SHARING' }]) {
      answers.account = odd
      expect(await api.account.identity()).toBeNull()
    }
    answers.account = new Error('the link went')
    expect(await api.account.identity()).toBeNull()
    expect(await api.account.observerKey.signWelcome('m', 's', 'cA==', 'ZQ==')).toBe('a2V5')
    expect(ask).toHaveBeenCalledWith('observer_key', { op: 'public' })
    expect(ask).toHaveBeenCalledWith('observer_key', { op: 'sign', machineId: 'm', shareId: 's', peer: 'cA==', ephemeral: 'ZQ==' })
    answers.observer_key = { error: 'not a welcome to an observer' }
    await expect(api.account.observerKey.signWelcome('m', 's', 'x', 'y')).rejects.toThrow('not a welcome to an observer')
    answers.observer_key = {}
    await expect(api.account.observerKey.publicKey()).rejects.toThrow('did not answer')
    expect(api.clients.observer('observer:k', 'observer_frame', { a: 1 })).toBe(true)
    answers.observer_send = new Error('the link went')
    expect(api.clients.observer('observer:k', 'observer_frame', {})).toBe(true)
    await new Promise((settle) => setTimeout(settle, 0))
    expect(ask).toHaveBeenCalledWith('observer_send', { connId: 'observer:k', type: 'observer_frame', payload: { a: 1 } })
    expect(api.terminals.watch).toBe(watch)
    expect(api.daemon.autonomousEnv).toBe('staging')
    // Without the core to ask, it signs nothing and sends nothing.
    const alone = processCoreApi('/data', 'sharing')
    expect(alone.clients.observer('observer:k', 'observer_frame', {})).toBe(false)
    await expect(alone.account.observerKey.publicKey()).rejects.toThrow('no E2EE identity')
    expect(alone.daemon.autonomousEnv).toBe('prod')
  })

  it('reads the daemon\'s address out of the core\'s answer, and nothing out of anything else', () => {
    const address = daemonIn({ command: 'harness', port: 18473, machineId: 'm' })!
    expect(address).toMatchObject({ command: 'harness', port: 18473, autonomousEnv: 'prod' })
    expect(daemonIn({ command: 'harness', port: 18473, machineId: 'm', autonomousEnv: 'staging' })!.autonomousEnv).toBe('staging')
    expect(address.machineId()).toBe('m')
    expect(daemonIn({ command: 'harness', port: '18473', machineId: 'm' })).toBeNull()
    expect(daemonIn({ command: 'harness', port: 18473 })).toBeNull()
    expect(daemonIn({ error: 'NOT_AN_EXPERIMENT' })).toBeNull()
    expect(daemonIn(null)).toBeNull()
  })

  it('reads the agents out of the core\'s answer, and nothing out of anything else', () => {
    expect(agentsIn({ agents: [agent('a1'), { agentId: 7 }, null, 'a2'] })).toEqual([agent('a1')])
    expect(agentsIn({ error: 'QUERY_FAILED' })).toBeNull()
    expect(agentsIn(null)).toBeNull()
    expect(agentsIn(undefined)).toBeNull()
    expect(isSession(agent('a1'))).toBe(true)
    expect(isSession({ sessionId: 's' })).toBe(false)
  })
})
