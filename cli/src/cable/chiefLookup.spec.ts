import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as engineBin from '../lib/engineBin.js'
import * as engineProcess from '../lib/engineProcess.js'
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
  const readThread: typeof original.readThread = (agent, signal, clean) => original.readThread(agent, signal, clean, open)
  return { ...original, openProject: open, readThread }
})

const worker = (i: number, name = 'Worker ' + i, machineId = 'local-id'): PlayerSession => ({
  id: 'agent-' + i, machineId, name, engine: 'codex', status: 'working', lastActivityAt: i,
})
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
