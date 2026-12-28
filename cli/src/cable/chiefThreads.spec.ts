import { setImmediate as nextTurn } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { ChiefThreads, openProject, readThread, type Passage } from './chiefThreads.js'
import { observedAgentId } from './hosts/observed.js'
import type { PlayerSession } from './playerLibrary.js'

const workers = (length: number): PlayerSession[] => Array.from({ length }, (_, i) =>
  ({ id: 'id' + i, machineId: i % 2 ? 'other' : 'here', name: 'Teammate ' + i, status: 'working', engine: 'codex', lastActivityAt: 0 }))
const roster = workers(100)
const clean = (s: string, n: number) => s.replace(/private-word/g, '[masked]').slice(0,n)
const user = (content: string) => ({ type: 'user_message', payload: { content } })
const said = (content: string) => ({ type: 'text_delta', payload: { content } })

describe('visible session context', () => {
  it('opens the requested computer and uses the local machine only for an unscoped project read', async () => {
    const openDaemon = vi.fn()
    vi.doMock('../agentClient/daemon.js', () => ({ whereFor: () => ({ machineId: 'here' }), openDaemon, connectSocket: vi.fn() }))
    try {
      await openProject('there')
      await openProject('')
      expect(openDaemon.mock.calls.map(call => call[1])).toEqual(['there', 'here'])
    } finally { vi.doUnmock('../agentClient/daemon.js') }
  })

  it('releases a failed socket before a later session read', async () => {
    vi.doMock('../agentClient/daemon.js', () => ({
      whereFor: () => ({ machineId: 'here' }),
      connectSocket: async () => { throw Error('unreachable') },
      openDaemon: async (where: unknown, _id: string, connect: (v: unknown) => Promise<unknown>) => connect(where),
    }))
    try {
      await expect(readThread(roster[0], new AbortController().signal, clean)).rejects.toThrow('unreachable')
    } finally { vi.doUnmock('../agentClient/daemon.js') }
  })

  it('keeps the next human turn after clipping a long response and deduplicates repeated goals', async () => {
    const events = [said('x'.repeat(8300)), said('discarded'), user('Use brass.'), user('Use brass.')]
    const open = async () => ({ request: async () => ({ events }), close: vi.fn() })
    const book = new ChiefThreads((agent, signal) => readThread(agent, signal, clean, open), vi.fn())
    book.library([roster[0]])
    await nextTurn()
    const rows = book.forWorker(roster[0])
    expect(rows.filter(p => p.role === 'request')).toEqual([{ role: 'request', text: 'Use brass.' }])
    expect(rows[1].text).toBe('x'.repeat(512))
    book.clear()
  })

  it('discards a rejected read for a removed worker and reports a current one without its message', async () => {
    const log = vi.fn()
    const book = new ChiefThreads(async () => { throw Error('sensitive explanation') }, log)
    book.library(roster.slice(0, 2))
    book.library(roster.slice(1, 2))
    await nextTurn()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('unavailable=1'))
    expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive')
    book.clear()
  })

  it('reads a bound app conversation from the existing index without copying paths, tools or routed instructions', async () => {
    const session = 'app-thread'
    const agent = { ...roster[0], id: observedAgentId('codex', session) }
    const request = vi.fn(async () => ({
      sessionId: session, external: { cwd: '/private/workspace' },
      lastAsk: { turn: 2, ask: 'Make a wide stand.' },
      rows: [
        { turn: 3, ask: '[Harness] hidden', answer: 'Tried a flat base.', tools: 'hidden command' },
        { turn: 4, ask: 'Keep it light.', answer: 'Waiting on samples. private-word' },
      ],
    }))
    const close = vi.fn()
    const rows = await readThread(agent, new AbortController().signal, clean, async () => ({ request, close }), () => session)
    expect(request).toHaveBeenCalledExactlyOnceWith('session_tail', { sessionId: session, maxChars: 12000 }, 4000)
    expect(rows).toEqual([
      { role: 'request', text: 'Make a wide stand.' },
      { role: 'agent', text: 'Tried a flat base.' },
      { role: 'request', text: 'Keep it light.' },
      { role: 'agent', text: 'Waiting on samples. [masked]' },
    ])
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['identity', 'removed', 'swapped', 'unavailable', 'unbound', 'expired', 'duplicate'] as const)(
    'checks the app identity and active binding around the indexed read on %s', async scenario => {
      const stop = new AbortController()
      let session: string | undefined = 'app-thread'
      const id = observedAgentId('codex', scenario === 'identity' ? 'someone-else' : session)
      const request = vi.fn(async () => {
        if (scenario === 'expired') stop.abort()
        if (scenario === 'removed') session = undefined
        return {
          sessionId: scenario === 'swapped' ? 'different' : 'app-thread',
          external: scenario === 'unbound' ? undefined : {},
          rows: scenario === 'unavailable' ? null : [{ turn: 1, ask: 'Use brass.', answer: '' }],
          lastAsk: { turn: 1, ask: 'Use brass.' },
        }
      })
      const read = readThread({ ...roster[0], id }, stop.signal, clean, async () => ({ request, close: vi.fn() }), () => session)
      if (scenario === 'expired') expect(await read).toEqual([])
      else if (scenario === 'duplicate') expect(await read).toEqual([{ role: 'request', text: 'Use brass.' }])
      else await expect(read).rejects.toThrow('conversation unavailable')
      if (scenario === 'identity') expect(request).not.toHaveBeenCalled()
    })

  it('reads the actual worker on its machine and keeps the decision from the middle of a tool-heavy turn', async () => {
    const events = [user('Keep the hinge at 14 degrees.'), said('The hinge '), said('binds at 15. private-word'),
      { type: 'tool_end', payload: { content: 'sensitive output' } },
      { type: 'thinking_delta', payload: { content: 'sensitive reasoning' } },
      user('[Harness] injected boilerplate'), user('[m782r8mr from Maker · Claude · Mac]\nHinge fixture ready.'),
      said('Running another test.')]
    const close = vi.fn()
    const request = vi.fn(async () => ({ events }))
    const open = vi.fn(async () => ({ request, close }))
    const rows = await readThread(roster[1], new AbortController().signal, clean, open)
    expect(open).toHaveBeenCalledWith('other')
    expect(request).toHaveBeenCalledWith('session_get', { sessionId: 'id1', limit: 12 }, expect.any(Number))
    expect(rows).toContainEqual({ role: 'request', text: 'Keep the hinge at 14 degrees.' })
    expect(rows).toContainEqual({ role: 'agent', text: 'The hinge binds at 15. [masked]' })
    expect(rows).toContainEqual({ role: 'teammate', text: 'Hinge fixture ready.' })
    expect(JSON.stringify(rows)).not.toMatch(/sensitive|private-word|injected|m782r8mr/)
    expect(close).toHaveBeenCalledOnce()
  })

  it('retries a transient page once at a smaller size and respects a terminal refusal', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ error: 'ENGINE_UNAVAILABLE', retryable: true })
      .mockResolvedValueOnce({ events: [said('Team has the test results.')] })
      .mockResolvedValueOnce({ error: 'NOT_FOUND' })
    const open = async () => ({ request, close: vi.fn() })
    const signal = new AbortController().signal
    expect(await readThread(roster[0], signal, clean, open)).toHaveLength(1)
    expect(request.mock.calls[1][1].limit).toBeLessThan(12)
    await expect(readThread(roster[0], signal, clean, open)).rejects.toThrow('unavailable')
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('excludes hidden and system content even when a public event type carries it', async () => {
    const events = [
      { ...user('Goal'), role: 'user' }, { ...said('Visible'), role: 'assistant' },
      { ...said('hidden'), hidden: true }, { ...user('injected'), role: 'system' },
      { type: 'user_message', payload: { content: 'terminal', role: 'terminal' } },
      { type: 'text_delta', payload: { content: 'reasoning', role: 'reasoning' } },
      { type: 'user_message', payload: { content: 'private', hidden: true } },
      { ...user('internal'), visibility: 'hidden' },
      { type: 'system_message', payload: { content: 'system' } },
      { type: 'terminal_output', payload: { content: 'output' } },
      user('<system-reminder>injected instructions</system-reminder>'),
    ]
    const open = async () => ({ request: async () => ({ events }), close: vi.fn() })
    expect(await readThread(roster[0], new AbortController().signal, clean, open)).toEqual([
      { role: 'request', text: 'Goal' }, { role: 'agent', text: 'Visible' },
    ])
  })

  it('rejects a page that names another session or a terminal', async () => {
    for (const page of [{ id: 'id1' }, { engine: 'terminal' }]) {
      const open = async () => ({ request: async () => ({ ...page, events: [said('private')] }), close: vi.fn() })
      await expect(readThread(roster[0], new AbortController().signal, clean, open)).rejects.toThrow(/^conversation unavailable$/)
    }
  })

  it('closes once and ignores late opens, replies and retries after cancellation', async () => {
    const stop = new AbortController(), close = vi.fn()
    const request = vi.fn(async () => {
      stop.abort()
      return { error: 'temporary', retryable: true, events: [said('late')] }
    })
    const open = vi.fn(async () => ({ request, close }))
    expect(await readThread(roster[0], AbortSignal.abort(), clean, open)).toEqual([])
    expect(open).not.toHaveBeenCalled()
    const opening = new AbortController()
    const result = readThread(roster[0], opening.signal, clean, open)
    opening.abort()
    expect(await result).toEqual([])
    expect(request).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
    close.mockClear()
    expect(await readThread(roster[0], stop.signal, clean, open)).toEqual([])
    expect(request).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['opening', 'selecting'])('closes the pending socket on cancellation while %s a machine', async phase => {
    const stop = new AbortController(), close = vi.fn(), request = vi.fn()
    vi.doMock('../agentClient/daemon.js', () => ({
      whereFor: () => ({ machineId: 'here' }),
      connectSocket: async () => {
        if (phase === 'opening') stop.abort()
        return { close, once: (_event: string, callback: () => void) => callback() }
      },
      openDaemon: async (where: unknown, _machine: string, connect?: (where: unknown) => Promise<unknown>) => {
        await connect?.(where)
        stop.abort()
        if (close.mock.calls.length) throw Error('closed while selecting')
        return { request, close: vi.fn() }
      },
    }))
    try {
      expect(await readThread(roster[1], stop.signal, clean)).toEqual([])
      expect(close).toHaveBeenCalledOnce()
      expect(request).not.toHaveBeenCalled()
    } finally { vi.doUnmock('../agentClient/daemon.js') }
  })

  it('indexes all 1,000 workers once across reordered snapshots, with two reads and aggregate logs only', async () => {
    const agents = workers(1001), log = vi.fn()
    let active = 0, peak = 0, reads = 0
    const book = new ChiefThreads(async a => {
      peak = Math.max(++active, peak)
      reads++
      await Promise.resolve()
      active--
      return [{ role: 'agent', text: a.id }]
    }, log)
    book.library(agents)
    const all = agents.slice(0, 1000)
    await nextTurn()
    expect(all.filter(a => book.forWorker(a).length).length).toBe(1000)
    book.library(all.toReversed())
    await nextTurn()
    book.library(all)
    await nextTurn()
    expect(reads).toBe(1000)
    expect(peak).toBe(2)
    expect(all.every(a => book.forWorker(a)[0]?.text === a.id)).toBe(true)
    expect(book.forWorker(agents[1000])).toEqual([])
    expect(log).toHaveBeenCalledTimes(16)
    for (const [line] of log.mock.calls)
      expect(line).toMatch(/^chief conversations read=\d+ unavailable=0 ms=\d+$/)
    book.clear()
  })

  it('promotes a fresh update immediately and still visits unseen workers under continuous turn changes', async () => {
    const reads: string[] = []
    const book = new ChiefThreads(async a => {
      reads.push(a.id)
      await Promise.resolve()
      if (reads.length < 40 && (a.id === 'id0' || a.id === 'id1')) {
        book.changed(a.id, 'start')
        book.changed(a.id, 'end')
      }
      return []
    }, () => {})
    book.library(roster)
    for (let i = 0; i < 20; i++) book.changed('id99', 'activity')
    await nextTurn()
    expect(reads.slice(0, 3)).toEqual(['id0', 'id1', 'id99'])
    expect(reads.slice(3, 12)).toEqual(expect.arrayContaining(['id0', 'id1', 'id2', 'id3']))
    expect(reads.filter(id => id === 'id99')).toHaveLength(1)
    expect(new Set(reads).size).toBe(roster.length)
    book.clear()
  })

  it('holds the two-read limit when a refresh and roster growth overlap a finishing read', async () => {
    const read = vi.fn().mockResolvedValueOnce([{ role: 'agent', text: 'First' }])
      .mockImplementation(() => new Promise(() => {}))
    const book = new ChiefThreads(read, () => {})
    book.library([roster[0]])
    // Publish another turn between the first result and release of its slot.
    await Promise.resolve()
    await Promise.resolve()
    book.changed('id0', 'start')
    book.library(roster)
    await nextTurn()
    expect(read).toHaveBeenCalledTimes(3)
    book.clear()
  })

  it('throttles activity only after the first read and refreshes once when the interval expires', async () => {
    vi.useFakeTimers({ now: 0 })
    try {
      const reads: string[] = []
      const book = new ChiefThreads(async a => { reads.push(a.id); return [] }, () => {})
      book.library(roster)
      book.changed('id99', 'activity')
      await vi.advanceTimersByTimeAsync(0)
      expect(reads[2]).toBe('id99')
      book.changed('id99', 'activity')
      expect(reads).toHaveLength(100)
      await vi.advanceTimersByTimeAsync(90_000)
      book.changed('id99', 'activity')
      book.changed('id99', 'activity')
      await vi.advanceTimersByTimeAsync(0)
      expect(reads).toHaveLength(101)
      book.clear()
    } finally { vi.useRealTimers() }
  })

  it('rejects ambiguous identities before filtering offline and terminal copies, including a third copy', async () => {
    const [a, b, c, good] = roster
    const read = vi.fn(async () => [{ role: 'agent' as const, text: 'Answer' }])
    const book = new ChiefThreads(read, () => {})
    book.library([a, b, c, good])
    await nextTurn()
    book.library([a, { ...a, status: 'offline' }, { ...b, engine: 'terminal' }, b, c, { ...c, machineId: 'new' }, c, good])
    for (const worker of [a, b, c]) expect(book.forWorker(worker)).toEqual([])
    expect(book.forWorker(good)).toHaveLength(1)
    expect(book.forWorker({ ...good, status: 'offline' })).toEqual([])
    expect(book.forWorker({ ...good, engine: 'shell' })).toEqual([])
    book.library([a])
    await nextTurn()
    expect(read).toHaveBeenCalledTimes(5)
    expect(book.forWorker(a)).toHaveLength(1)
    book.clear()
  })

  it('never falls back to a local read for a missing owner or indexes invalid and non-conversation sessions', async () => {
    const agents = [
      ...['', '@chief', ' ', 'bad\nid', 'é'.repeat(24)].map(id => ({ ...roster[0], id })),
      ...['', ' ', 'bad\0host', 'x'.repeat(48)].map((machineId, i) => ({ ...roster[i], machineId })),
      ...['terminal', 'shell', 'cmd', 'PowerShell', 'pwsh', 'bash', 'zsh', 'system'].map((engine, i) => ({ ...roster[i+10], engine })),
    ]
    const open = vi.fn(async () => ({ request: async () => ({ events: [] }), close: vi.fn() }))
    const read = vi.fn((a: PlayerSession, signal: AbortSignal) => readThread(a, signal, clean, open))
    const book = new ChiefThreads(read, () => {})
    book.library(agents)
    await nextTurn()
    expect(read).not.toHaveBeenCalled()
    for (const a of agents) await readThread(a, new AbortController().signal, clean, open)
    expect(open).not.toHaveBeenCalled()
    book.clear()
  })

  it('cancels removed and moved workers and does not revive old reads after sign-out and rejoin', async () => {
    const pending: Array<{ machine: string; signal: AbortSignal; finish: (text: string) => void }> = []
    const log = vi.fn()
    const book = new ChiefThreads((a, signal) => new Promise(resolve => {
      pending.push({ machine: a.machineId, signal, finish: text => resolve([{ role: 'agent', text }]) })
    }), log)
    const [moving, removed, waiting] = workers(3)
    book.library([moving, removed, waiting])
    book.changed(removed.id, 'end')
    moving.machineId = 'new'
    book.library([moving])
    expect(pending.slice(0, 2).every(r => r.signal.aborted)).toBe(true)
    await nextTurn()
    expect(pending.map(r => r.machine)).toEqual(['here', 'other', 'new'])
    book.clear()
    expect(pending[2].signal.aborted).toBe(true)
    book.changed(moving.id, 'end')
    book.library([moving])
    await nextTurn()
    pending[3].finish('Current')
    for (const read of pending.slice(0, 3)) read.finish('Prior owner')
    await nextTurn()
    expect(book.forWorker(moving)).toEqual([{ role: 'agent', text: 'Current' }])
    expect(book.forWorker(removed)).toEqual([])
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^chief conversations read=1 unavailable=0 ms=\d+$/))
    book.library([])
    expect(book.forWorker(moving)).toEqual([])
  })

  it('lets the queue advance after a stalled open and ignores a reply past its deadline', async () => {
    vi.useFakeTimers()
    try {
      const log = vi.fn()
      const stalled: Array<{ signal: AbortSignal; finish: () => void }> = []
      const book = new ChiefThreads((a, signal) => new Promise(resolve => {
        if (a.id === 'id2') return resolve([{ role: 'agent', text: 'Ready' }])
        signal.onabort = vi.fn()
        stalled.push({ signal, finish: () => resolve([{ role: 'agent', text: 'Late' }]) })
      }), log)
      book.library(roster.slice(0, 3))
      await vi.advanceTimersByTimeAsync(5500)
      expect(stalled.every(r => r.signal.aborted)).toBe(true)
      expect(book.forWorker(roster[2])).toHaveLength(1)
      for (const r of stalled) r.finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(book.forWorker(roster[0])).toEqual([])
      expect(log).toHaveBeenCalledExactlyOnceWith('chief conversations read=1 unavailable=2 ms=5500')
      expect(vi.getTimerCount()).toBe(0)
      book.clear()
    } finally { vi.useRealTimers() }
  })

  it('clears the whole roster on daemon sign-out, even with a cached worker and reads still queued', async () => {
    const log = vi.fn(), seen: string[] = [], aborted = vi.fn()
    const book = new ChiefThreads(async (a, signal) => {
      seen.push(a.id)
      if (a.id === 'id1') throw Object.assign(Error('private detail'), { code: 'NOT_SIGNED_IN' })
      if (a.id === 'id2') return new Promise<Passage[]>(resolve => {
        signal.addEventListener('abort', () => { aborted(); resolve([]) })
      })
      return [{ role: 'request', text: 'Prior goal' }]
    }, log)
    book.library([roster[0]])
    await nextTurn()
    expect(book.forWorker(roster[0])).toHaveLength(1)
    book.library(roster)
    await nextTurn()
    book.changed('id0', 'start')
    expect(seen).toEqual(['id0', 'id1', 'id2'])
    expect(aborted).toHaveBeenCalledOnce()
    expect(book.forWorker(roster[0])).toEqual([])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/detail|Prior|id\d/)
    book.clear()
  })

  it('reserves bytes as well as slots for eight prior goals under a flood of multibyte replies', async () => {
    const goals: Passage[] = Array.from({ length: 8 }, (_, i) => ({ role: 'request', text: i + '要'.repeat(511) }))
    const replies: Passage[] = Array.from({ length: 60 }, (_, i) => ({ role: 'agent', text: i + '報'.repeat(510) }))
    const read = vi.fn().mockResolvedValueOnce([...goals]).mockResolvedValueOnce([
      ...replies, { role: 'system', text: 'hidden' }, { role: 'tool', text: 'hidden' },
    ])
    const book = new ChiefThreads(read, () => {})
    book.library([roster[0]])
    await nextTurn()
    book.changed('id0', 'end')
    await nextTurn()
    const rows = book.forWorker(roster[0])
    expect(rows.filter(p => p.role === 'request')).toHaveLength(8)
    expect(rows.slice(-8)).toEqual(goals.toReversed())
    expect(rows[0]).toEqual(replies.at(-1))
    expect(rows.length).toBeLessThanOrEqual(48)
    expect(rows.reduce((n, p) => n + Buffer.byteLength(p.text), 0)).toBeLessThanOrEqual(24 * 1024)
    book.clear()
  })

  it('preserves a masked goal when a passage boundary falls inside a character', async () => {
    const goal = 'a'.repeat(511) + '📌 private-word'
    const open = async () => ({ request: async () => ({ events: [user(goal)] }), close: vi.fn() })
    const book = new ChiefThreads((a, signal) => readThread(a, signal, clean, open), () => {})
    book.library([roster[0]])
    await nextTurn()
    const rows = book.forWorker(roster[0])
    expect(rows.toReversed().map(p => p.text).join('')).toBe(clean(goal, 4096))
    book.clear()
  })

  it('bounds a hundred simultaneous sessions, coalesces live events and cancels outstanding reads on lock', async () => {
    const pending = new Map<string, (text: string) => void>()
    const read = vi.fn((worker: PlayerSession, signal: AbortSignal) =>
      new Promise<Array<{ role: 'agent'; text: string }>>(resolve => {
        pending.set(worker.id, text => resolve([{ role: 'agent', text }]))
        signal.addEventListener('abort', () => resolve([]))
      }))
    const book = new ChiefThreads(read, () => {})
    book.library(roster)
    book.library(roster)
    for (let i = 0; i < 50; i++) book.changed(roster[43].id, 'activity')
    expect(read).toHaveBeenCalledTimes(2)
    pending.get('id0')!('The hinge binds.')
    await nextTurn()
    expect(book.forWorker(roster[0])).toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(3)
    expect(book.forWorker({ ...roster[0], machineId: 'elsewhere' })).toHaveLength(0)
    book.clear()
    expect(read.mock.calls[1][1].aborted).toBe(true)
    expect(book.forWorker(roster[0])).toEqual([])
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('keeps a personal constraint despite a flood of newer agent replies and does not append duplicates', async () => {
    const load = vi.fn(async () => [{ role: 'request' as const, text: 'Use matte aluminum.' },
      ...Array.from({length: 70}, (_,i) => ({ role: 'agent' as const, text: 'Iteration ' + i }))])
    const book = new ChiefThreads(load, () => {})
    book.library(roster.slice(0, 1))
    await nextTurn()
    expect(book.forWorker(roster[0])).toHaveLength(48)
    book.changed(roster[0].id, 'end')
    await nextTurn()
    expect(load).toHaveBeenCalledTimes(2)
    const rows = book.forWorker(roster[0])
    expect(rows.some(row => row.text === 'Use matte aluminum.')).toBe(true)
    expect(rows.filter(row => row.text === 'Iteration 69')).toHaveLength(1)
    book.clear()
  })
})

it('looks up the opening request for a history question and falls back to the live stream when unindexed', async () => {
  const worker = roster[0]
  const request = vi.fn(async (type:string) => {
    if (type === 'sessions_list') return { sessions:[{id:'thread'}] }
    if (type === 'session_search') return {catalog:true, hits:[{sessionId:'thread',agentId:worker.id,engine:worker.engine}]}
    if (type === 'session_tail') return {sessionId:'thread',hasMore:false,rows:[
      {turn:0,ask:'Build a blue lamp.',answer:'A private-word sketch.'},
      {turn:20,ask:'',answer:'Checking the light.'},
    ]}
    return {events:[said('Live only.')]}
  })
  const open = async () => ({request, close:vi.fn()})
  const read = () => readThread(worker,new AbortController().signal,clean,open,undefined,true)
  expect(await read()).toEqual([
    {role:'request',text:'Build a blue lamp.'},{role:'agent',text:'A [masked] sketch.'},{role:'agent',text:'Checking the light.'},
  ])
  request.mockResolvedValueOnce({sessions:[]})
  expect(await read()).toEqual([{role:'agent',text:'Live only.'}])
})
