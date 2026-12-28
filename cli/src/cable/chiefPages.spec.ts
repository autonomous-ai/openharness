import { describe, expect, it, vi } from 'vitest'
import type { Daemon } from '../agentClient/daemon.js'
import { SessionSearchStore } from '../lib/sessionSearch/store.js'
import { readPages } from './chiefPages.js'
import { observedAgentId } from './hosts/observed.js'
import type { PlayerSession } from './playerLibrary.js'

const agent: PlayerSession = {
  id: 'worker', machineId: 'here', engine: 'codex', status: 'working', name: 'Same', lastActivityAt: null,
}
const session = 'thread-202'
const current = { sessionId: session, agentId: agent.id, engine: agent.engine }
const clean = (text: string, n: number) => text.replaceAll('private', '[masked]').slice(0, n)
const row = (turn: number, ask = '', answer = '') => ({ turn, ask, answer, tools: 'ignored tool' })
const signal = new AbortController().signal
const binding = { sessions: [{ id: session }] }
const catalog = { catalog: true, ready: true, hits: [current] }
const tail = <T extends ReturnType<typeof row>>(rows: T[], hasMore = false) => ({ sessionId: session, rows, hasMore })
const app = { ...agent, id: observedAgentId(agent.engine, session) }

function daemon(...replies: Record<string, unknown>[]) {
  const request = vi.fn<Daemon['request']>(async () => replies.shift() ?? { error: 'unavailable' })
  return { machineId: agent.machineId, request }
}

describe('indexed conversation pages', () => {
  it('seeks the bound session among earlier and resumed sessions and keeps the first human ask beside recent turns', async () => {
    const store = SessionSearchStore.open(':memory:')!
    const rows = [
      row(0, '[Harness] instructions'), row(1, '[m1234567 from Peer · Claude · Desk]\nA report'),
      row(2, 'First goal'), ...Array.from({ length: 17 }, (_, i) => ({ ...row(i + 3), tools: 'x'.repeat(4000) })),
      row(20, 'Later goal'), row(21, '', 'A private update'),
    ]
    try {
      for (const sessionId of ['thread-201', session, 'thread-203']) {
        store.writeSession({ ...current, sessionId, header: agent.name, path: '', size: 1, mtime: 1,
          lastAt: sessionId === session ? 1 : 2, resumeOffset: 0, resumeTurn: 0, turns: 0 }, 0,
        (sessionId === session ? rows : [row(0, 'Wrong thread')]).map(r => ({ ...r, offset: r.turn, at: null })))
      }
      const request = vi.fn<Daemon['request']>(async (type, payload) => {
        if (type === 'sessions_list') return payload?.agentId === agent.id ? binding : { sessions: [] }
        if (type === 'session_search') return { catalog: true, ready: true, hits: store.search('', payload) }
        return { ...store.tail(String(payload?.sessionId), payload) }
      })
      const client = { machineId: agent.machineId, request }
      expect(await readPages(client, agent, signal, clean, { session: 'thread-201', turn: 38 })).toEqual({
        session, turn: 21, partial: true, passages: [
          { turn: 2, role: 'request', text: 'First goal' },
          { turn: 20, role: 'request', text: 'Later goal' },
          { turn: 21, role: 'agent', text: 'A [masked] update' },
        ],
      })
      expect(request.mock.calls.map(([op]) => op)).toEqual([
        'sessions_list', 'session_search', 'session_tail', 'session_tail', 'sessions_list',
      ])
      expect(request.mock.calls[1][1]?.catalogAfter).toMatch(/^thread-20/)
    } finally { store.close() }
  })

  it('overlaps the last, still growing turn, and stops on the page that reaches it', async () => {
    const client = daemon(binding, catalog,
      { ...tail([row(9, '', 'Nine')], true), lastAsk: row(7, 'Seven') },
      tail([row(7, 'Seven'), row(8, '', 'Eight')], true),
      tail([row(5, 'Older'), row(6, '', 'Six complete')], true), binding)
    expect(await readPages(client, agent, signal, clean, { session, turn: 6 })).toEqual({
      session, turn: 9, partial: false, passages: [
        { turn: 6, role: 'agent', text: 'Six complete' },
        { turn: 7, role: 'request', text: 'Seven' },
        { turn: 8, role: 'agent', text: 'Eight' },
        { turn: 9, role: 'agent', text: 'Nine' },
      ],
    })
    expect(client.request.mock.calls.filter(([op]) => op === 'session_tail').map(([, p]) => p?.beforeTurn))
      .toEqual([undefined, 9, 7])
  })

  it.each([0, 9])('uses a fresh opening after a rewind even with tool-only or omitted turns from %i', async start => {
    const rows = Array.from({ length: 30 }, (_, i) => row(i, i === 9 ? 'Owner goal' : ''))
    const client = daemon()
    client.request.mockImplementation(async (type, payload) => {
      if (type === 'sessions_list') return binding
      if (type === 'session_search') return catalog
      const end = Number(payload?.beforeTurn ?? rows.length)
      return end === rows.length ? tail([row(29, '', 'Current')], true) : tail(rows.slice(start, end))
    })
    expect(await readPages(client, agent, signal, clean, { session, turn: 66 })).toEqual({
      session, turn: 29, partial: true, passages: [
        { turn: 9, role: 'request', text: 'Owner goal' }, { turn: 29, role: 'agent', text: 'Current' },
      ],
    })
  })

  it('pages back within the opening and avoids doubling the first ask when it is also the last', async () => {
    const client = daemon(binding, catalog, { ...tail([row(70, '', 'Ongoing')], true), lastAsk: row(0, 'Build') },
      tail([row(6), row(7)], true), tail([row(0, 'Build'), row(1)]), binding)
    expect((await readPages(client, agent, signal, clean))?.passages).toEqual([
      { turn: 0, role: 'request', text: 'Build' }, { turn: 70, role: 'agent', text: 'Ongoing' },
    ])
    expect(client.request.mock.calls[4][1]?.beforeTurn).toBe(6)
  })

  it('reports missing overlap, a repeated page, a failed page and a gap bigger than the page limit', async () => {
    for (const older of [
      [tail([row(2)])], [tail([row(9)], true)], [{ error: 'NOT_INDEXED' }],
      [tail([row(8)], true), tail([row(7)], true), tail([row(6)], true)],
    ]) {
      const client = daemon(binding, catalog, tail([row(9, 'Latest')], true), ...older, binding)
      expect(await readPages(client, agent, signal, clean, { session, turn: 3 })).toEqual({
        session, turn: 9, partial: true, passages: [{ turn: 9, role: 'request', text: 'Latest' }],
      })
      expect(client.request.mock.calls.length).toBeLessThanOrEqual(7)
    }
  })

  it('returns the last turn alone at rest and clips only after masking, between characters', async () => {
    const text = 'a'.repeat(511) + '🐝' + 'private'.repeat(800)
    const client = daemon(binding, catalog, tail([row(0, 'Old'), row(1, '', text)]), binding)
    const pages = await readPages(client, agent, signal, clean, { session, turn: 1 })
    expect(pages?.passages.map(p => p.text).join('')).toBe(clean(text, 4096))
    expect(pages?.passages.every(p => p.text.length <= 512 && Buffer.from(p.text).toString() === p.text)).toBe(true)
    expect(pages?.partial).toBe(false)
  })

  it('keeps at most 48 recent rows and marks an unreached cursor despite a lastAsk hint', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i, '', 'Update'))
    const client = daemon(binding, catalog, { ...tail(rows), lastAsk: row(0, 'Goal') }, binding)
    const pages = await readPages(client, agent, signal, clean, { session, turn: 0 })
    expect(pages).toMatchObject({ turn: 59, partial: true })
    expect(pages?.passages.map(p => p.turn)).toEqual([0, ...rows.slice(-48).map(r => r.turn)])
  })

  it('ignores a hidden opening and a notice even if no earlier request remains', async () => {
    const client = daemon(binding, catalog, tail([row(2, 'Open')], true),
      tail([{ ...row(0, 'Hidden'), hidden: true }, row(1, '[SYSTEM NOTIFICATION] hidden')]), binding)
    expect(await readPages(client, agent, signal, clean)).toEqual({
      session, turn: 2, partial: true, passages: [{ turn: 2, role: 'request', text: 'Open' }],
    })
  })

  it('flags an index still catching up even if the cursor is present', async () => {
    const client = daemon(binding, { ...catalog, ready: false }, tail([row(0, 'Open')]), binding)
    expect((await readPages(client, agent, signal, clean, { session, turn: 0 }))?.partial).toBe(true)
  })

  it('keeps only public, cleaned messages, including routed reports without the routing text', async () => {
    const client = daemon(binding, catalog, {
      ...tail([
        row(0, '[Harness] context\n[m1234567 from Team · Claude · Desk]\nProof ready', 'Checked'),
        row(1, '<hook_prompt>hidden</hook_prompt>'), row(2, '[Harness] hidden', '[Harness] hidden'),
        row(3, '[from Team · Codex · Desk, the harness that started you. It reads your answer itself.]\n\nBuild it'),
        row(4, 'What changed?', 'private report'), row(5, '<teammate-message>hidden'),
        ...[{ hidden: true }, { visible: false }, { visibility: 'private' }, { isMeta: true }, { role: 'tool' },
          { type: 'thinking_delta' }, { injected: true }]
          .map((flags, i) => ({ ...row(i + 6, 'hidden', 'hidden'), ...flags })),
      ]), lastAsk: row(4, 'What changed?'),
    }, binding)
    expect(await readPages(client, agent, signal, clean)).toEqual({
      session, turn: 12, partial: false, passages: [
        { turn: 0, role: 'teammate', text: 'Proof ready' }, { turn: 0, role: 'agent', text: 'Checked' },
        { turn: 3, role: 'teammate', text: 'Build it' }, { turn: 4, role: 'request', text: 'What changed?' },
        { turn: 4, role: 'agent', text: '[masked] report' },
      ],
    })
  })

  it('takes an app id only from the confirmed registry and checks external ownership on each page', async () => {
    const page = { ...tail([row(7, '', 'Continuing')], true), lastAsk: row(3, 'Goal'), external: {} }
    const client = daemon(page, { ...tail([row(0, 'Goal one')]), external: {} })
    expect(await readPages(client, app, signal, clean, undefined, session)).toEqual({
      session, turn: 7, partial: true, passages: [
        { turn: 0, role: 'request', text: 'Goal one' }, { turn: 3, role: 'request', text: 'Goal' },
        { turn: 7, role: 'agent', text: 'Continuing' },
      ],
    })
    expect(client.request.mock.calls.map(([op]) => op)).toEqual(['session_tail', 'session_tail'])
    expect(await readPages(daemon(page, tail([row(0, 'Other')])), app, signal, clean, undefined, session)).toBeUndefined()
    expect(await readPages(client, agent, signal, clean, undefined, session)).toBeUndefined()
    expect(client.request).toHaveBeenCalledTimes(2)
  })

  it.each([
    { catalog: false }, { hits: [{ ...current, sessionId: 'old' }] }, { hits: [{ ...current, agentId: 'other' }] },
    { hits: [{ ...current, engine: 'claude' }] }, { hits: [{ ...current, machineId: 'elsewhere' }] },
    { hits: [{ ...current, external: {} }] }, { hits: [current, { ...current, agentId: 'other' }] },
  ])('refuses a stale, ambiguous or unowned catalog entry %j', async change => {
    const client = daemon(binding, { ...catalog, ...change })
    expect(await readPages(client, agent, signal, clean)).toBeUndefined()
    expect(client.request).toHaveBeenCalledTimes(2)
  })

  it('does not use a cursor alone, guess between bindings or return a different conversation after a resume', async () => {
    const cursor = { session, turn: 3 }
    for (const sessions of [[], [{ id: session }, { id: 'other' }], [{ id: 'x'.repeat(201) }], [{ id: 42 }]]) {
      const client = daemon({ sessions })
      expect(await readPages(client, agent, signal, clean, cursor)).toBeUndefined()
      expect(client.request).toHaveBeenCalledOnce()
    }
    const page = tail([row(3, 'Old')])
    expect(await readPages(daemon(binding, catalog, page, { sessions: [{ id: 'new' }] }), agent, signal, clean, cursor)).toBeUndefined()
    for (const fields of [{ external: {} }, { sessionId: 'other' }, { engine: 'claude' }, { agentId: 'other' }]) {
      expect(await readPages(daemon(binding, catalog, { ...page, ...fields }, binding), agent, signal, clean)).toBeUndefined()
    }
  })

  it('never contacts the wrong machine, an offline worker or a shell', async () => {
    const client = daemon()
    for (const candidate of [{ ...agent, machineId: 'there' }, { ...agent, status: 'offline' as const }, { ...agent, engine: 'zsh' }]) {
      expect(await readPages(client, candidate, signal, clean)).toBeUndefined()
    }
    expect(client.request).not.toHaveBeenCalled()
  })

  it('leaves the fallback available for timeouts, unindexed or empty pages, but preserves sign-out', async () => {
    const client = daemon()
    client.request.mockRejectedValueOnce(new Error('timeout'))
    expect(await readPages(client, agent, signal, clean)).toBeUndefined()
    const signedOut = Object.assign(new Error('signed out'), { code: 'NOT_SIGNED_IN' })
    client.request.mockRejectedValueOnce(signedOut)
    await expect(readPages(client, agent, signal, clean)).rejects.toBe(signedOut)
    for (const page of [{ error: 'NOT_INDEXED' }, tail([]), tail([row(-1)]), tail([row(1), row(0)])]) {
      expect(await readPages(daemon(binding, catalog, page), agent, signal, clean)).toBeUndefined()
    }
  })

  it('drops fetched data on cancellation between pages', async () => {
    const stop = new AbortController()
    const client = daemon()
    client.request.mockImplementation(async () => {
      stop.abort()
      return { ...tail([row(2, 'Discard')], true), external: {} }
    })
    expect(await readPages(client, app, stop.signal, clean, undefined, session)).toBeUndefined()
    expect(client.request).toHaveBeenCalledOnce()
  })

  it('discards an interrupted read even when the daemon has yet to answer', async () => {
    const stop = new AbortController()
    const client = daemon()
    expect(await readPages(client, agent, AbortSignal.abort(), clean)).toBeUndefined()
    expect(client.request).not.toHaveBeenCalled()
    client.request.mockImplementationOnce(() => new Promise(() => {}))
    const reading = readPages(client, agent, stop.signal, clean)
    stop.abort()
    expect(await reading).toBeUndefined()
    expect(client.request).toHaveBeenCalledOnce()
  })
})
