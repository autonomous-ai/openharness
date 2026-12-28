import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as engineBin from '../lib/engineBin.js'
import * as engineProcess from '../lib/engineProcess.js'
import { SessionSearchStore } from '../lib/sessionSearch/store.js'
import { askChiefQuestion } from './chief.js'
import { lookupSessions } from './chiefLookup.js'
import { ChiefPolicy } from './chiefPolicy.js'
import { projectEvidence, type ProjectAccess } from './chiefProjects.js'
import { ChiefThreads } from './chiefThreads.js'
import { observedAgentId } from './hosts/observed.js'
import type { PlayerSession } from './playerLibrary.js'

const { open } = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('./chiefThreads.js', async importOriginal => {
  const original = await importOriginal<typeof import('./chiefThreads.js')>()
  const readThread: typeof original.readThread = (agent, signal, clean, _open, app) => original.readThread(agent, signal, clean, open, app)
  return { ...original, openProject: open, readThread }
})

const worker = (i: number, name = 'Worker ' + i, machineId = 'local-id'): PlayerSession => ({
  id: 'agent-' + i, machineId, name, engine: 'codex', status: 'working', lastActivityAt: i,
})
const fleet = (n: number): PlayerSession[] => Array.from({ length: n }, (_, i) => ({
  ...worker(i + 1, 'Worker ' + (i + 1), 'station-' + (i + 1)), lastActivityAt: n - i,
}))
function gate() {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  return { pending, release }
}
const clean = (s: string, n: number) => s.replace(/private-word/g, '[masked]').slice(0, n)
const signal = new AbortController().signal
const tabs = vi.fn<ProjectAccess['tabs']>()
const access: ProjectAccess = {
  tabs, selected: () => 'selected-tab', read: projectEvidence, reports: async () => [], update: vi.fn(),
}
const request = vi.fn<(machine: string, op: string, data: Record<string, unknown>) => Promise<Record<string, unknown>>>()
let active = 0, peak = 0
beforeEach(() => {
  active = peak = 0
  tabs.mockReset().mockReturnValue([])
  open.mockReset().mockImplementation(async (machine: string) => {
    peak = Math.max(peak, ++active)
    return {
      request: (op: string, data: Record<string, unknown>) => request(machine, op, data),
      close: () => { active-- },
    }
  })
  request.mockReset().mockImplementation(async () => ({ hits: [], ready: true, messages: [], events: [] }))
})
afterEach(() => {
  vi.restoreAllMocks()
  expect(active).toBe(0)
  expect(access.update).not.toHaveBeenCalled()
})

describe('Chief session lookup', () => {
  it.each(['completed', 'failed'])('uses remote evidence for a text question through a child app-server (%s turn)', async status => {
    // Real process and pipes, with a scripted peer in place of Codex. Its answer comes from the tool reply.
    const script = `
      const send = value => console.log(JSON.stringify(value))
      const status = ${JSON.stringify(status)}
      const turn = { threadId: 'one', turnId: 'two' }
      const tool = { type: 'dynamicToolCall', id: 'call', tool: 'lookup', arguments: { query: 'hinge' } }
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method, params, result } = JSON.parse(line)
        if (method === 'initialize') send({ id, result: { codexHome: process.env.CODEX_HOME } })
        if (method === 'thread/start') send({ id, result: {
          model: params.model, modelProvider: params.modelProvider, cwd: process.cwd(), isolatedDynamicTools: true,
          instructionSources: [], thread: { id: turn.threadId, ephemeral: true, environments: [] },
          approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false },
        } })
        if (method === 'turn/start') {
          if (JSON.parse(params.input[0].text).user !== 'How is the hinge?') throw Error('unexpected question')
          send({ id, result: { turn: { id: turn.turnId, status: 'inProgress' } } })
          send({ method: 'turn/started', params: { threadId: turn.threadId, turn: { id: turn.turnId } } })
          send({ method: 'item/started', params: { ...turn, item: tool } })
          send({ id: 'read', method: 'item/tool/call', params: {
            ...turn, tool: tool.tool, callId: tool.id, arguments: tool.arguments,
          } })
        }
        if (id === 'read') {
          const { sessions: [row] } = JSON.parse(result.contentItems[0].text)
          const text = JSON.stringify({ answer: row.name + ' ' + row.reports[0] + ' ' + row.conversation[0].text })
          send({ method: 'item/completed', params: { ...turn, item: { ...tool, success: true } } })
          send({ method: 'item/completed', params: { ...turn, item: { type: 'agentMessage', text, phase: 'final_answer' } } })
          const error = status === 'failed' ? { message: 'private failure after draft' } : null
          send({ method: 'turn/completed', params: { threadId: turn.threadId, turn: { id: turn.turnId, status, error } } })
        }
      })
    `
    const start = engineProcess.startEngine
    vi.spyOn(engineBin, 'engineNearby').mockReturnValue(process.execPath)
    vi.spyOn(engineProcess, 'startEngine').mockImplementation(options => start({ ...options, file: process.execPath, args: ['-e', script] }))
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected request'))
    const agent = worker(2, 'Pilot', 'remote-id')
    request.mockImplementation(async (machine, op) => {
      if (op === 'session_search') return { ready: true, hits: machine === 'remote-id' ? [
        { agentId: agent.id, engine: agent.engine, field: 'answer', snippet: 'Hinge tested', score: 0.8 },
      ] : [] }
      if (op === 'agent_recent') return { events: [{ fullText: 'verified the hinge.' }] }
      if (op === 'session_get') return { events: [
        { type: 'text_delta', payload: { content: 'See /private/results' } },
        { type: 'tool_end', payload: { content: 'hidden command' } },
      ] }
      return { messages: [] }
    })
    const policy = new ChiefPolicy(join(tmpdir(), 'chief-lookup-policy.json'))
    const answer = askChiefQuestion('fake-key', 'How is the hinge?', policy, [worker(1), agent], access, [], signal)
    if (status === 'failed') await expect(answer).rejects.toThrow(/^Chief Codex failed$/)
    else await expect(answer).resolves.toBe('Pilot verified the hinge. See [private]')
    expect(request).toHaveBeenCalledWith('remote-id', 'session_search', { query: 'hinge', limit: 24 })
    expect(request).toHaveBeenCalledWith('remote-id', 'session_get', { sessionId: agent.id, limit: 12 })
    expect(request).not.toHaveBeenCalledWith('local-id', 'session_get', expect.anything())
    expect(network).not.toHaveBeenCalled()
  })

  it('does no discovery for a cancelled, empty, masked or unscoped request', async () => {
    const lookup = (query: string, stop = signal) => lookupSessions(query, [worker(1)], access, undefined, clean, stop)
    const empty = { partial: true, sessions: [] }
    expect(JSON.parse(await lookup('Worker 1', AbortSignal.abort()))).toEqual(empty)
    for (const query of ['  ', '?!', '/private/work agent-1 private-word', 'this project']) {
      expect(JSON.parse(await lookup(query))).toEqual(empty)
    }
    tabs.mockImplementationOnce(() => { throw Error('tab list unavailable') })
    expect(JSON.parse(await lookup('here'))).toEqual(empty)
    expect(open).not.toHaveBeenCalled()
  })

  it('drops a repeated identity on every machine, even if only one name matches', async () => {
    const agents = [worker(1), worker(1, 'Pilot', 'remote-id'), worker(1, 'Backup')]
    const result = JSON.parse(await lookupSessions('Pilot', agents, access, undefined, clean, signal))
    expect(result).toMatchObject({ ambiguous: true, partial: true, matched: 0, sessions: [] })
    expect(open).not.toHaveBeenCalled()
  })

  it('keeps matching tabs separate from a worker with the same name and reports missing members', async () => {
    tabs.mockReturnValue([
      { id: 'first', name: 'North', agentIds: ['agent-1'] },
      { id: 'second', name: 'North' },
    ])
    const data = JSON.parse(await lookupSessions('North', [worker(1), worker(2, 'North')], access, undefined, clean, signal))
    expect(data).toMatchObject({ ambiguous: true, partial: true, matched: 1, sessions: [{ name: 'Worker 1', tabs: ['North'] }] })
    expect(request).toHaveBeenCalledWith('local-id', 'agent_messages', { action: 'history', limit: 8, tabId: undefined })
  })

  it('bounds tab discovery, membership and displayed names independently', async () => {
    const agents = [worker(1), worker(2)]
    const others = Array.from({ length: 128 }, (_, i) =>
      ({ id: 'tab-' + i, name: 'Team ' + i, agentIds: ['agent-1', 'missing'] }))
    tabs.mockReturnValue([...others, { id: 'last', name: 'North', agentIds: ['agent-2'] }])
    const data = JSON.parse(await lookupSessions('Worker 1', agents, access, undefined, clean, signal))
    expect(data).toMatchObject({ partial: true, sessions: [{ tabs: ['Team 0', 'Team 1', 'Team 2', 'Team 3'] }] })
    tabs.mockReturnValue([{ id: 'selected-tab', name: 'North', agentIds: [...Array(1000).fill('agent-1'), 'agent-2'] }])
    const here = JSON.parse(await lookupSessions('here', agents, access, undefined, clean, signal))
    expect(here).toMatchObject({ partial: true, matched: 1, sessions: [{ name: 'Worker 1' }] })
    expect(request).toHaveBeenCalledWith('local-id', 'agent_messages', { action: 'history', limit: 8, tabId: 'selected-tab' })
    expect(request).not.toHaveBeenCalledWith('local-id', 'session_get', expect.objectContaining({ sessionId: 'agent-2' }))
  })

  it('searches even a stop word on its own and keeps undated title matches tied', async () => {
    const agents = ['Status page', 'Build status'].map((name, i) => ({ ...worker(i, name), lastActivityAt: null }))
    const data = JSON.parse(await lookupSessions('Status', agents, access, undefined, clean, signal))
    expect(request).toHaveBeenCalledWith('local-id', 'session_search', { query: 'status', limit: 24 })
    expect(data).toMatchObject({ matched: 2, ambiguous: true, partial: false, sessions: [
      { name: 'Status page' }, { name: 'Build status' },
    ] })
  })

  it('finds hits on computers 4 and 11 while the first two are still searching', async () => {
    const agents = [...fleet(11), { ...worker(12, 'Also here', 'station-11'), lastActivityAt: 0 }]
    const first = gate(), last = gate()
    let outstanding = 0, most = 0
    request.mockImplementation(async (machine, op) => {
      most = Math.max(most, ++outstanding)
      try {
        if (op !== 'session_search') return { events: [], messages: [] }
        if (machine === 'station-1' || machine === 'station-2') await first.pending
        if (machine === 'station-11') last.release()
        const id = machine === 'station-4' ? 4 : machine === 'station-11' ? 11 : 0
        return { ready: true, hits: id ? [
          { agentId: 'agent-' + id, field: 'answer', snippet: 'Gasket trial ' + id, score: id / 12 },
        ] : [] }
      } finally { outstanding-- }
    })
    const pending = lookupSessions('gasket', agents, access, undefined, clean, signal)
    await Promise.race([last.pending, pending])
    first.release()
    const out = await pending
    const searches = request.mock.calls.filter(([, op]) => op === 'session_search')
    expect(searches.map(([machine]) => machine)).toEqual(agents.slice(0, 11).map(a => a.machineId))
    expect(request.mock.calls.slice(0, 11)).toEqual(searches)
    expect(peak).toBe(3)
    expect(most).toBe(3)
    expect(JSON.parse(out)).toMatchObject({
      searched: 11, unavailable: 0, partialSearches: 0, partial: false, matched: 2,
      sessions: [{ name: 'Worker 11', indexed: { role: 'agent', text: 'Gasket trial 11' } }, { name: 'Worker 4' }],
    })
  })

  it('searches a topic on every computer in the selected tab and nowhere else', async () => {
    const agents = fleet(12)
    tabs.mockReturnValue([{ id: 'selected-tab', name: 'North', agentIds: agents.slice(0, 11).map(a => a.id) }])
    request.mockImplementation(async (machine, op) => op === 'session_search' ? {
      ready: true, hits: machine === 'station-11' ? [
        { agentId: 'agent-11', field: 'answer', snippet: 'Gasket ready' },
      ] : [],
    } : { messages: [], events: [] })
    const out = await lookupSessions('gasket in this tab', agents, access, undefined, clean, signal)
    const data = JSON.parse(out)
    expect(data).toMatchObject({ searched: 11, unavailable: 0, partial: true })
    expect(data.sessions).toHaveLength(6)
    expect(data.sessions[0]).toMatchObject({ name: 'Worker 11', indexed: { role: 'agent', text: 'Gasket ready' } })
    expect(request).toHaveBeenCalledWith('station-11', 'session_search', { query: 'gasket', limit: 24 })
    expect(open).not.toHaveBeenCalledWith('station-12')
  })

  it('counts offline computers, rejected searches and incomplete indexes separately', async () => {
    const agents = fleet(9)
    agents[8].status = 'offline'
    agents.push({ ...worker(10, 'Second', 'station-9'), status: 'offline' },
      { ...worker(11, 'Paused', 'station-8'), status: 'offline' })
    open.mockRejectedValueOnce(Error('hidden link'))
    request.mockImplementation(async (machine, op) => {
      if (op !== 'session_search') return { messages: [], events: [] }
      if (machine === 'station-2') throw Error('hidden failure')
      if (machine === 'station-3') return { error: 'hidden error', hits: [] }
      if (machine === 'station-4') return { hits: 'hidden malformed page' }
      if (machine === 'station-5') return { ready: false, hits: [] }
      if (machine === 'station-6') return { ready: true, discoveryError: true, hits: [] }
      if (machine === 'station-7') return { ready: true, hits: Array(24).fill({ agentId: 'stranger' }) }
      return { ready: true, hits: [{ agentId: 'agent-8', field: 'ask', snippet: 'Try the new gasket' }] }
    })
    const out = await lookupSessions('gasket', agents, access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({
      searched: 4, unavailable: 5, partialSearches: 3, offline: 3, partial: true, matched: 1,
      sessions: [{ name: 'Worker 8', indexed: { role: 'request', text: 'Try the new gasket' } }],
    })
    expect(open).not.toHaveBeenCalledWith('station-9')
    expect(out).not.toMatch(/hidden|stranger|station-/)
  })

  it('ranks all 11 responses before reading at most six sessions, even with long multibyte reports', async () => {
    const agents = fleet(11)
    request.mockImplementation(async (machine, op) => {
      const agent = agents.find(a => a.machineId === machine)!
      if (op === 'session_search') return { ready: true, hits: [{
        agentId: agent.id, field: 'answer', snippet: 'Gasket trial', score: agents.indexOf(agent) / 11,
      }] }
      if (op === 'agent_recent') return { events: [{ fullText: '界'.repeat(4000) }, { fullText: '😀'.repeat(1000) }] }
      return { messages: [], events: [] }
    })
    const out = await lookupSessions('gasket', agents, access, undefined, clean, signal)
    const data = JSON.parse(out)
    expect(data).toMatchObject({ searched: 11, partial: true, matched: 11 })
    expect(data.sessions[0].computer).toBe(11)
    expect(data.sessions.length).toBeLessThanOrEqual(6)
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(8192)
    expect(request.mock.calls.filter(([, op]) => op === 'session_get').map(([machine]) => machine).sort())
      .toEqual(agents.slice(-6).map(a => a.machineId).sort())
    expect(peak).toBeLessThanOrEqual(3)
  })

  it('finds the last tab member of 1,000 on its own machine without treating a title as authority', async () => {
    const all = Array.from({ length: 1001 }, (_, i) => worker(i))
    all[0].name = 'Orbit // PM'
    all[999] = worker(999, 'Pilot private-word', 'remote-id')
    tabs.mockReturnValue([{ id: 'selected-tab', name: 'Orbit', agentIds: ['agent-999', 'agent-1000'] }])
    request.mockImplementation(async (_, op) => {
      if (op === 'agent_recent') return { events: [
        { fullText: 'Prototype built. /Users/sam/notes C:\\Users\\sam\\notes agent-999 private-word', ask: 'hidden' },
      ] }
      if (op === 'session_get') return { events: [
        { type: 'user_message', payload: { content: 'Please ship tomorrow' } },
        { type: 'user_message', payload: { content: '[m782r8mr from Pat · Claude · Mac]\nWaiting on tests' } },
        { type: 'text_delta', payload: { content: 'Testing now' } },
        { type: 'tool_end', payload: { content: 'hidden terminal' } },
        { type: 'thinking_delta', payload: { content: 'hidden thought' } },
      ] }
      return { hits: [], ready: true, messages: [] }
    })
    const out = await lookupSessions('Orbit', all, access, undefined, clean, signal)
    const result = JSON.parse(out)
    expect(result.partial).toBe(true)
    expect(result.sessions).toMatchObject([{ name: 'Pilot [masked]', tabs: ['Orbit'], reports: [expect.stringContaining('Prototype built')] }])
    expect(result.sessions[0].conversation).toEqual(expect.arrayContaining([
      { role: 'request', text: 'Please ship tomorrow' }, { role: 'teammate', text: 'Waiting on tests' },
      { role: 'agent', text: 'Testing now' },
    ]))
    expect(out).not.toMatch(/hidden|private-word|sam|agent-\d|remote-id|selected-tab|m782r8mr|PM/)
    expect(request).toHaveBeenCalledWith('remote-id', 'session_get', { sessionId: 'agent-999', limit: 12 })
    expect(request).toHaveBeenCalledWith('remote-id', 'agent_recent', { agentId: 'agent-999', n: 3 })
  })

  it('joins index hits only to the registered session and computer, including an observed app', async () => {
    const app = { ...worker(12, 'Studio', 'other-id'), id: observedAgentId('codex', 'thread-id') }
    const all = [...Array.from({ length: 300 }, (_, i) => worker(i)), app]
    request.mockImplementation(async (host, op) => {
      if (op !== 'session_search') return { messages: [], events: [] }
      if (host === 'local-id') return { ready: true, hits: [
        { agentId: 'agent-299', field: 'ask', snippet: 'Check \x02clutch\x03 friction' },
        { agentId: 'agent-1', field: 'tools', snippet: 'hidden command' },
        { agentId: 'stranger', field: 'answer', snippet: 'hidden report' },
      ] }
      return { ready: false, hits: [
        { agentId: 'agent-299', field: 'answer', snippet: 'hidden other machine' },
        { agentId: '', sessionId: 'stranger', engine: 'codex', external: {}, field: 'answer', snippet: 'hidden app' },
        { agentId: '', sessionId: 'thread-id', engine: 'codex', external: { cwd: '/hidden' },
          field: 'answer', snippet: 'Clutch passed private-\x02word\x03' },
      ] }
    })
    const out = await lookupSessions('clutch', all, undefined, undefined, clean, signal)
    expect(request.mock.calls.filter(([, op]) => op === 'session_search').map(([host]) => host).sort()).toEqual(['local-id', 'other-id'])
    expect(JSON.parse(out)).toMatchObject({ partial: true, sessions: expect.arrayContaining([
      expect.objectContaining({ name: 'Worker 299', indexed: { role: 'request', text: 'Check clutch friction' } }),
      expect.objectContaining({ name: 'Studio', indexed: { role: 'agent', text: 'Clutch passed [masked]' } }),
    ]) })
    expect(out).not.toMatch(/hidden|thread-id|other-id|private-|agent-299/)
    expect(out).not.toContain(app.id)
  })

  it('ranks the first usable passage per worker, rejecting injected prompts, folder names and stale engines', async () => {
    const first = { agentId: 'agent-1', engine: 'codex', field: 'ask', score: 0.9 }
    request.mockImplementation(async (_, op) => op === 'session_search' ? { ready: true, hits: [
      { ...first, field: 'name', snippet: '/hidden/hinge' },
      { ...first, snippet: '[Harness] hidden instruction' },
      { ...first, engine: 'claude', snippet: 'hidden stale ask' },
      { ...first, snippet: 'Check the \x02hinge\x03 on 2/3' },
      { ...first, snippet: 'hidden duplicate' },
      { ...first, agentId: 'agent-2', field: 'answer', snippet: '…hidden Hinge ready hidden…', score: 0.4 },
    ] } : { messages: [], events: [] })
    const out = await lookupSessions('hinge', [worker(1), worker(2)], access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ ambiguous: false, partial: false, sessions: [
      { name: 'Worker 1', indexed: { role: 'request', text: 'Check the hinge on 2/3' } },
      { name: 'Worker 2', indexed: { role: 'agent', text: '…Hinge ready…' } },
    ] })
    expect(out).not.toContain('hidden')
  })

  it('keeps a cached match on failure and shows only delivered contacts between roster members', async () => {
    const a = worker(1, 'Maker'), b = worker(2, 'Reviewer', 'other-id')
    const threads = new ChiefThreads(async () => [], vi.fn())
    vi.spyOn(threads, 'forWorker').mockImplementation(agent => agent === a ? [{ role: 'request', text: 'Try brass' }] : [])
    const from = { agentId: a.id, machineId: a.machineId }, to = { agentId: b.id, machineId: b.machineId }
    request.mockImplementation(async (_, op, data) => {
      if (op === 'agent_messages' && data.action === 'history') return { messages: [
        { id: 'm1234567', from, to: [to], statuses: [{ ...to, messageId: 'm1234567', state: 'delivered' }], text: 'hidden body' },
        { id: 'm7654321', from: to, to: [from], statuses: [{ ...from, messageId: 'm7654321', state: 'failed' }] },
      ] }
      if (op === 'session_search') return { ready: true, hits: [] }
      throw Error('hidden error')
    })
    const out = await lookupSessions('brass', [a, b], access, threads, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ partial: true, sessions: [
      { name: 'Maker', sentTo: ['Reviewer'], conversation: [{ role: 'request', text: 'Try brass' }] },
    ] })
    expect(out).not.toMatch(/hidden|receivedFrom/)
  })

  it.each(['What did I ask Paper Kite to do?', 'Paper Kite latest attempt and blocker', 'Paper Kite handoffs',
    'What was the original goal and the latest attempt or blocker for Paper Kite?'])(
    'answers a named session question without a manager title or a matching index entry — %s', async question => {
      const [a, b, c] = [worker(1, 'Paper Kite', 'other-id'), worker(2, 'Reviewer'), worker(3, 'Kite // PM')]
      const peer = (agent: PlayerSession) => ({ agentId: agent.id, machineId: agent.machineId })
      const sent = (from: PlayerSession, to: PlayerSession, state: string) => ({
        id: 'm1234567', from: peer(from), to: [peer(to)], text: 'hidden message body',
        statuses: [{ ...peer(to), messageId: 'm1234567', state }],
      })
      request.mockImplementation(async (_, op) => {
        if (op === 'session_search') return { ready: true, hits: [] }
        if (op === 'agent_messages') return { messages: [sent(a, b, 'delivered'), sent(c, a, 'failed')] }
        if (op === 'agent_recent') return { events: [{ fullText: 'Prototype cut private-word', ask: 'hidden ask' }] }
        return { events: [
          { type: 'user_message', payload: { content: 'Keep the vane under 40 grams. /hidden/notes' } },
          { type: 'text_delta', payload: { content: 'I will try Paper Kite with wood.' } },
          { type: 'user_message', payload: { content: 'Any update?' } },
          { type: 'user_message', payload: { content: '[m782r8mr from Tester · Claude · Mac]\nChecking the frame' } },
          { type: 'user_message', payload: { content: '[Harness] hidden instruction' } },
          { type: 'text_delta', payload: { content: 'Tried silk. Blocked on glue. token=hiddenvalue' } },
          { type: 'tool_end', payload: { content: 'hidden terminal' } },
        ] }
      })
      const out = await lookupSessions(question, [a, b, c], access, undefined, clean, signal)
      expect(request).toHaveBeenCalledWith(a.machineId, 'session_search', { query: 'paper kite', limit: 24 })
      expect(open.mock.calls.every(([machine]) => machine === a.machineId)).toBe(true)
      const data = JSON.parse(out)
      expect(data).toMatchObject({ searched: 1, unavailable: 0, partial: false, matched: 1, sessions: [{
        name: 'Paper Kite', reports: ['Prototype cut [masked]'], sentTo: ['Reviewer'],
        conversation: expect.arrayContaining([
          { role: 'request', text: 'Keep the vane under 40 grams. [private]', earlier: true },
          { role: 'teammate', text: 'Checking the frame' },
          { role: 'agent', text: expect.stringContaining('Tried silk. Blocked on glue.') },
        ]),
      }] })
      expect(out).not.toMatch(/hidden|private-word|other-id|PM|m782r8mr|receivedFrom/)
    })

  it('keeps a recent attempt ahead of an older title match and a request beyond 48 newer passages', async () => {
    request.mockImplementation(async (_, op) => op === 'session_get' ? { events: [
      { type: 'user_message', payload: { content: 'Trim the fin to ten mm' } },
      ...Array.from({ length: 51 }, () => [
        { type: 'text_delta', payload: { content: 'I will test the Drift rig.' } }, { type: 'tool_end' },
      ]).flat(),
      { type: 'text_delta', payload: { content: 'Tried two cuts. Waiting on calipers.' } },
    ] } : { ready: true, hits: [], events: [] })
    const data = JSON.parse(await lookupSessions('Drift', [worker(1, 'Drift')], access, undefined, clean, signal))
    const rows = data.sessions[0].conversation
    expect(rows.find((p: { role: string }) => p.role === 'agent').text).toBe('Tried two cuts. Waiting on calipers.')
    expect(rows).toContainEqual({ role: 'request', text: 'Trim the fin to ten mm' })
  })

  it('scopes a project prefix to its sessions without appointing a lead', async () => {
    const agents = [worker(1, 'Dune // Artist'), worker(2, 'Dune // Proofs', 'north-id'), worker(3, 'Report // PM', 'else-id')]
    const out = await lookupSessions('Dune recent report', agents, access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ searched: 2, matched: 2, partial: false })
    expect(request.mock.calls.filter(([, op]) => op === 'session_search').map(([, , data]) => data.query)).toEqual(['dune', 'dune'])
    expect(out).not.toMatch(/PM|manager|lead/i)
  })

  it('does not narrow a topic search to a session named after one of its words', async () => {
    const agents = fleet(12)
    agents[0].name = 'Release'
    request.mockImplementation(async (machine, op) => op === 'session_search'
      ? { ready: true, hits: machine === 'station-12' ? [
        { agentId: 'agent-12', field: 'answer', snippet: 'The release gasket is ready' },
      ] : [] }
      : { events: [], messages: [] })
    const data = JSON.parse(await lookupSessions('release gasket', agents, access, undefined, clean, signal))
    expect(request).toHaveBeenCalledWith('station-12', 'session_search', { query: 'release gasket', limit: 24 })
    expect(data).toMatchObject({ searched: 12, unavailable: 0, sessions: [
      { name: 'Worker 12', indexed: { role: 'agent', text: 'The release gasket is ready' } }, { name: 'Release' },
    ] })
  })

  it('finds a goal in the actual search index when the session has a generic title', async () => {
    const index = SessionSearchStore.open(':memory:')!
    try {
      index.writeSession({
        agentId: 'agent-11', sessionId: 'thread-id', engine: 'codex', header: 'Worker 11', path: '',
        size: 1, mtime: 1, resumeOffset: 0, resumeTurn: 0, lastAt: 1, turns: 1,
      }, 0, [{ turn: 0, offset: 0, at: 1, ask: 'Build a lighter gasket. private-word', answer: '', tools: '' }])
      request.mockImplementation(async (machine, op, data) => {
        if (op !== 'session_search') return { events: [], messages: [] }
        const hits = machine === 'station-11' ? index.search(String(data.query), { limit: Number(data.limit) }) : []
        return { ready: true, hits }
      })
      const out = await lookupSessions('What was my goal for the gasket?', fleet(11), access, undefined, clean, signal)
      expect(JSON.parse(out)).toMatchObject({ searched: 11, matched: 1, sessions: [
        { name: 'Worker 11', indexed: { role: 'request', text: 'Build a lighter gasket. [masked]' } },
      ] })
      expect(out).not.toMatch(/private-word|thread-id|station-|agent-/)
    } finally { index.close() }
  })

  it('keeps the latest concrete attempt in context when the newest reply only says it is looking', async () => {
    request.mockImplementation(async (_, op) => op === 'session_get' ? { events: [
      { type: 'text_delta', payload: { content: 'I will start a Drift build.' } },
      { type: 'tool_end' },
      { type: 'text_delta', payload: { content: 'Tried resin. Blocked by missing molds.' } },
      { type: 'user_message', payload: { content: 'Any news?' } },
      { type: 'text_delta', payload: { content: 'Checking now.' } },
    ] } : { ready: true, hits: [], events: [] })
    const out = await lookupSessions('Drift latest attempt', [worker(1, 'Drift')], access, undefined, clean, signal)
    expect(JSON.parse(out).sessions[0].conversation).toContainEqual({
      role: 'agent', text: 'Tried resin. Blocked by missing molds.', earlier: true,
    })
    expect(out).not.toContain('I will start')
  })

  it('lists the most recent delivered contacts first without showing the contents', async () => {
    const [author, ...peers] = fleet(5)
    const from = { agentId: author.id, machineId: author.machineId }
    request.mockImplementation(async (_, op) => op === 'agent_messages' ? {
      messages: peers.map(({ id: agentId, machineId }, i) => ({
        id: 'm123456' + i, from, to: [{ agentId, machineId }], text: 'hidden message',
        statuses: [{ agentId, machineId, messageId: 'm123456' + i, state: 'delivered' }],
      })),
    } : { ready: true, hits: [], events: [] })
    const out = await lookupSessions('Worker 1', [author, ...peers], access, undefined, clean, signal)
    expect(JSON.parse(out).sessions[0].sentTo).toEqual(['Worker 5', 'Worker 4', 'Worker 3'])
    expect(out).not.toContain('hidden')
  })

  it('masks highlighted secrets, clipped words and late session ids everywhere in the result', async () => {
    const agents = fleet(4)
    tabs.mockReturnValue([{ id: 'tab-id', name: 'Run late-thread', agentIds: ['agent-1'] }])
    request.mockImplementation(async (machine, op) => {
      if (op !== 'session_search') return { messages: [], events: [] }
      if (machine === 'station-1') return { ready: true, hits: [
        { agentId: 'agent-1', field: 'answer', snippet: '…hidden gasket late-thread private-\x02word\x03 hidden…' },
      ] }
      if (machine === 'station-4') return { ready: true, hits: [
        { agentId: 'agent-4', sessionId: 'late-thread', field: 'ask', snippet: 'Gasket token=hid\x02denvalue\x03' },
      ] }
      return { ready: true, hits: [] }
    })
    const out = await lookupSessions('gasket private-word /hidden', agents, access, undefined, clean, signal)
    expect(out).not.toMatch(/hidden|late-thread|private-word|station-|agent-|tab-id/)
    expect(out).toContain('…gasket [private] [masked]…')
    expect(request).toHaveBeenCalledWith('station-4', 'session_search', { query: 'gasket', limit: 24 })
  })

  it('requires delivery of this message to its actual recipient before naming a contact', async () => {
    const [a, b, c] = [worker(1, 'Author'), worker(2, 'Reviewer'), worker(3, 'Observer')]
    const peer = (agent: PlayerSession) => ({ machineId: agent.machineId, agentId: agent.id })
    const message = { id: 'm1234567', from: peer(a), to: [peer(b)], text: 'hidden' }
    const delivered = { ...peer(b), state: 'delivered', messageId: message.id }
    request.mockImplementation(async (_, op) => op === 'agent_messages' ? { messages: [
      { ...message, id: undefined, statuses: [{ ...delivered, messageId: undefined }] },
      { ...message, statuses: [{ ...delivered, messageId: 'm7654321' }] },
      { ...message, statuses: [{ ...delivered, ...peer(c) }] },
      { ...message, from: { ...peer(a), accountId: 'guest' }, statuses: [delivered] },
      { ...message, keys: ['Enter'], statuses: [delivered] },
    ] } : { ready: true, hits: [], events: [] })
    const out = await lookupSessions('Author', [a, b, c], access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ partial: false, sessions: [{ name: 'Author' }] })
    expect(out).not.toMatch(/sentTo|Reviewer|Observer|hidden/)
  })

  it('uses the bound local app’s indexed turns when its current card contains no goal', async () => {
    const id = observedAgentId('claude', 'drawing-thread')
    const app = { ...worker(1, 'Drawings'), id, engine: 'claude' }
    request.mockImplementation(async (_, op) => op === 'session_tail'
      ? { sessionId: 'drawing-thread', external: { title: 'Private project', cwd: '/secret' },
          rows: [{ turn: 9, ask: 'Make a brass frame.', answer: 'Waiting for a sample.', tools: 'private tool call' }] }
      : { ready: true, hits: [{ sessionId: 'drawing-thread', field: 'name', external: {}, engine: 'claude' }] })
    const appSession = vi.fn(() => 'drawing-thread')
    const out = await lookupSessions('Drawings', [app], { ...access, appSession }, undefined, clean, signal)
    expect(JSON.parse(out).sessions[0].conversation).toEqual([
      { role: 'agent', text: 'Waiting for a sample.' }, { role: 'request', text: 'Make a brass frame.' },
    ])
    expect(out).not.toMatch(/drawing-thread|private tool|secret|Private project/)
    expect(request.mock.calls.map(([,op]) => op)).toEqual(['session_search', 'session_tail'])
  })

  it('uses the last published card when an app title has no searchable thread', async () => {
    const app = { ...worker(1, 'Drawings'), id: observedAgentId('claude', 'drawing-thread'), engine: 'claude' }
    request.mockImplementation(async (_, op) =>
      op === 'session_search' ? { hits: [], ready: true } : { error: 'NOT_FOUND' })
    const reports = vi.fn(async () => [{ recap: 'Draft', text: 'Draft ready private-word' }, { recap: 'Earlier draft', text: '' }])
    const out = await lookupSessions('Drawings', [app], { ...access, reports }, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ partial: true, sessions: [{ reports: ['Draft ready [masked]', 'Earlier draft'] }] })
    expect(reports).toHaveBeenCalledWith(app.id)
  })

  it.each(['connection', 'session_search', 'agent_messages'])('marks missing %s as partial and still reads a known worker', async fault => {
    if (fault === 'connection') open.mockRejectedValueOnce(Error('hidden connection failure'))
    request.mockImplementation(async (_, op) => {
      if (op === fault) return { error: 'hidden failure' }
      if (op === 'agent_recent') return { events: [{ fullText: 'All drawings sent' }] }
      return { ready: true, hits: [], messages: [], events: [] }
    })
    const out = await lookupSessions('Drawings', [worker(1, 'Drawings'), worker(2)], access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ partial: true, matched: 1, sessions: [{ reports: ['All drawings sent'] }] })
    expect(out).not.toContain('hidden')
  })

  it('keeps the published report when the thread fails and never substitutes an older card', async () => {
    const reports = vi.fn(async () => [{ recap: 'old', text: 'Old result' }])
    request.mockImplementation(async (_, op) => {
      if (op === 'session_get') return { error: 'NOT_FOUND' }
      if (op === 'agent_recent') return { events: [{ fullText: 'Latest result' }] }
      return { ready: true, hits: [] }
    })
    const out = await lookupSessions('Worker 1', [worker(1)], { ...access, reports }, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ partial: true, sessions: [{ reports: ['Latest result'] }] })
    expect(reports).not.toHaveBeenCalled()
  })

  it('flags ambiguous names and offline matches, excluding terminals and Chief itself', async () => {
    const all: PlayerSession[] = [worker(1, 'Delta'), { ...worker(2, 'Delta', 'remote-id'), status: 'offline' },
      { ...worker(3, 'Delta'), engine: 'terminal' }, { ...worker(4, 'Delta'), id: '@chief' }]
    const data = JSON.parse(await lookupSessions('Delta', all, access, undefined, clean, signal))
    expect(data).toMatchObject({ ambiguous: true, offline: 1, partial: true, matched: 2 })
    expect(data.sessions).toContainEqual(expect.objectContaining({ status: 'offline' }))
    expect(open.mock.calls.every(([machine]) => machine === 'local-id')).toBe(true)
    expect(JSON.stringify(request.mock.calls)).not.toMatch(/agent-[234]|@chief/)
  })

  it('scopes a precise worker or project lookup before requesting any conversations', async () => {
    const all = [worker(1), worker(2), worker(3, 'Orbit // PM')]
    tabs.mockReturnValue([{ id: 'tab-id', name: 'Orbit', agentIds: ['agent-1'] }])
    const direct = await lookupSessions('Worker 2', all, access, undefined, clean, signal)
    expect(JSON.parse(direct)).toMatchObject({ matched: 1, partial: false, sessions: [{ name: 'Worker 2' }] })
    const project = await lookupSessions('Orbit status', all, access, undefined, clean, signal)
    expect(JSON.parse(project)).toMatchObject({ matched: 1, partial: false, sessions: [{ name: 'Worker 1' }] })
    expect(request.mock.calls.filter(([, op]) => op === 'session_get').map(([, , data]) => data.sessionId))
      .toEqual(['agent-2', 'agent-1'])
  })

  it('limits concurrent reads, total reads and serialized bytes across a large tab', async () => {
    const all = Array.from({ length: 1000 }, (_, i) => worker(i, 'Builder ' + i, 'machine-' + i))
    tabs.mockReturnValue([{ id: 'selected-tab', name: 'North', agentIds: all.map(a => a.id) }])
    request.mockImplementation(async () => ({ hits: [], ready: true, messages: [], events: [
      { fullText: '界'.repeat(4800) }, { type: 'text_delta', payload: { content: '😀'.repeat(3000) } },
    ] }))
    const out = await lookupSessions('this tab', all, access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ matched: 1000, partial: true, ambiguous: false })
    expect(out).toContain('界')
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(8192)
    expect(request.mock.calls.length).toBeLessThanOrEqual(24)
    expect(peak).toBeLessThanOrEqual(3)
  })

  it('discards data on cancellation even if an outstanding request never settles', async () => {
    const cancel = new AbortController()
    let start!: () => void
    const started = new Promise<void>(resolve => { start = resolve })
    request.mockImplementation(() => {
      start()
      return new Promise(() => {})
    })
    const pending = lookupSessions('Delta', [worker(1, 'Delta')], access, undefined, clean, cancel.signal)
    await started
    cancel.abort()
    expect(JSON.parse(await pending)).toMatchObject({ partial: true, sessions: [] })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('stops all three lanes on shutdown and drops both late responses and queued computers', async () => {
    const cancel = new AbortController(), waiting = gate(), release = gate()
    request.mockImplementation(async () => {
      if (request.mock.calls.length === 3) waiting.release()
      await release.pending
      return { ready: true, hits: [{ agentId: 'agent-1', field: 'answer', snippet: 'late gasket' }] }
    })
    const pending = lookupSessions('gasket', fleet(11), access, undefined, clean, cancel.signal)
    await waiting.pending
    cancel.abort()
    expect(JSON.parse(await pending)).toEqual({ partial: true, sessions: [] })
    expect(active).toBe(0)
    release.release()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(open).toHaveBeenCalledTimes(3)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('counts only in-time pages at the shared deadline and keeps the fourth computer’s result', async () => {
    const timeout = new AbortController(), release = gate()
    const timeouts = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(signal).mockReturnValueOnce(timeout.signal)
    request.mockImplementation(async (machine, op) => {
      if (op !== 'session_search') return { messages: [], events: [] }
      if (machine === 'station-4') return { ready: true, hits: [
        { agentId: 'agent-4', field: 'answer', snippet: 'Gasket ready' },
      ] }
      if (machine === 'station-1' || machine === 'station-2' || machine === 'station-5') {
        await release.pending
        return { ready: true, hits: [{ agentId: 'agent-1', field: 'answer', snippet: 'late result' }] }
      }
      return { ready: true, hits: [] }
    })
    const pending = lookupSessions('gasket', fleet(11), access, undefined, clean, signal)
    // A late machine cannot set the deadline for the other lanes.
    await new Promise<void>(resolve => setImmediate(resolve))
    timeout.abort()
    const out = await pending
    release.release()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(timeouts.mock.calls).toEqual([[2200], [750]])
    expect(JSON.parse(out)).toMatchObject({ partial: true, searched: 2, unavailable: 9, matched: 1,
      sessions: [{ name: 'Worker 4', indexed: { role: 'agent', text: 'Gasket ready' } }] })
    expect(request.mock.calls.filter(([, op]) => op === 'session_search')).toHaveLength(5)
    expect(out).not.toContain('late')
  })

  it('does not mistake a question word for a project and picks a relevant observation over a newer aside', async () => {
    const agents = [worker(1, 'Status'), worker(2, 'Hinge drawings')]
    request.mockImplementation(async (_, op) => op === 'session_get' ? { events: [
      { type: 'text_delta', payload: { content: 'Hinge test passed' } },
      { type: 'turn_end' },
      { type: 'text_delta', payload: { content: 'Thanks' } },
    ] } : { hits: [], messages: [], ready: true })
    const out = await lookupSessions('What is the status of hinge?', agents, access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ matched: 1, sessions: [{ name: 'Hinge drawings',
      conversation: [{ role: 'agent', text: 'Hinge test passed' }] }] })
  })

  it.each(['search', 'report', 'conversation', 'card'])(
    'retains no late evidence if the overall deadline expires in the %s', async stage => {
      const deadline = new AbortController()
      vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
      const read = vi.fn(async () => {
        if (stage === 'report') {
          deadline.abort()
          throw Error('late report')
        }
        return {}
      })
      const reports = vi.fn(async () => {
        deadline.abort()
        return [{ recap: 'late card', text: 'late card' }]
      })
      request.mockImplementation(async (_, op) => {
        if (op === 'session_search' && stage === 'search') deadline.abort()
        if (op === 'session_get') {
          if (stage === 'card') throw Error('missing')
          deadline.abort()
          return { events: [{ type: 'text_delta', payload: { content: 'late words' } }] }
        }
        return { hits: [], messages: [], ready: true }
      })
      const out = await lookupSessions('Worker 1', [worker(1)], { ...access, read, reports }, undefined, clean, signal)
      expect(JSON.parse(out)).toMatchObject({ partial: true, matched: 1 })
      expect(out).not.toContain('late')
      expect(read).toHaveBeenCalledTimes(stage === 'search' ? 0 : 1)
      expect(reports).toHaveBeenCalledTimes(stage === 'card' ? 1 : 0)
    })

  it('ignores a search reply at the discovery deadline and skips message history', async () => {
    const timeout = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(signal).mockReturnValueOnce(timeout.signal)
    request.mockImplementation(async () => {
      timeout.abort()
      return { ready: true, hits: [{ agentId: 'agent-1', field: 'answer', snippet: 'late hinge result' }] }
    })
    const out = await lookupSessions('hinge', [worker(1), worker(2)], access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ partial: true, matched: 0, sessions: [] })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('discards all evidence when cancelled during the report read and starts no thread read', async () => {
    const cancel = new AbortController()
    const read = vi.fn(async () => {
      cancel.abort()
      return { reports: ['late report'] }
    })
    const out = await lookupSessions('Worker 1', [worker(1)], { ...access, read }, undefined, clean, cancel.signal)
    expect(JSON.parse(out)).toEqual({ partial: true, sessions: [] })
    expect(read).toHaveBeenCalledOnce()
    expect(request).not.toHaveBeenCalledWith('local-id', 'session_get', expect.anything())
  })

  it('keeps the in-time search hit but ignores a report arriving at the total deadline', async () => {
    const deadline = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal).mockReturnValueOnce(signal)
    request.mockResolvedValueOnce({ ready: true, hits: [
      { agentId: 'agent-1', field: 'answer', snippet: 'The vane fits' },
    ] })
    const read = vi.fn(async () => {
      deadline.abort()
      return { reports: ['late report'] }
    })
    const out = await lookupSessions('vane', [worker(1)], { ...access, read }, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ searched: 1, unavailable: 0, partial: true, sessions: [
      { indexed: { role: 'agent', text: 'The vane fits' } },
    ] })
    expect(read).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledOnce()
    expect(out).not.toContain('late report')
  })

  it('closes a late connection without reading and preserves results from responsive machines', async () => {
    const timeout = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(signal).mockReturnValueOnce(timeout.signal)
    const close = vi.fn()
    let finish!: () => void
    open.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ request, close })
    }))
    request.mockImplementation(async (_, op) => {
      if (op === 'agent_messages') timeout.abort()
      return { ready: true, hits: [{ agentId: 'agent-1', field: 'answer', snippet: 'Hinge fits' }], events: [] }
    })
    const out = await lookupSessions('hinge', [worker(2, 'Slow', 'remote-id'), worker(1)], access, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ partial: true, sessions: [{ name: 'Worker 1' }] })
    finish()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(request.mock.calls.every(([machine]) => machine === 'local-id')).toBe(true)
  })
})
