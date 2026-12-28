import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lookupSessions } from './chiefLookup.js'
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

  it('keeps a cached match on failure and shows only delivered contacts between roster members', async () => {
    const a = worker(1, 'Maker'), b = worker(2, 'Reviewer', 'other-id')
    const threads = new ChiefThreads(async () => [], vi.fn())
    vi.spyOn(threads, 'forWorker').mockImplementation(agent => agent === a ? [{ role: 'request', text: 'Try brass' }] : [])
    const from = { agentId: a.id, machineId: a.machineId }, to = { agentId: b.id, machineId: b.machineId }
    request.mockImplementation(async (_, op, data) => {
      if (op === 'agent_messages' && data.action === 'history') return { messages: [
        { from, to: [to], statuses: [{ ...to, state: 'delivered' }], text: 'hidden body' },
        { from: to, to: [from], statuses: [{ ...from, state: 'failed' }] },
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

  it('uses the last published card when an app title has no searchable thread', async () => {
    const app = { ...worker(1, 'Drawings'), id: observedAgentId('claude', 'drawing-thread'), engine: 'claude' }
    request.mockImplementation(async (_, op) =>
      op === 'session_search' ? { hits: [], ready: true } : { error: 'NOT_FOUND' })
    const reports = vi.fn(async () => [{ recap: 'Draft', text: 'Draft ready private-word' }])
    const out = await lookupSessions('Drawings', [app], { ...access, reports }, undefined, clean, signal)
    expect(JSON.parse(out)).toMatchObject({ partial: true, sessions: [{ reports: ['Draft ready [masked]'] }] })
    expect(reports).toHaveBeenCalledWith(app.id)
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
