import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountMachine } from '../lib/accountDial.js'
import type { NoticePostCard, NoticeRowCard, NoticeSync, RowKind } from './noticeFrames.js'
import { STOPPED_LINE, type NeedRow } from './needs.js'
import {
  NoticePosts, ROWS_TOLD_MAX, RowsOut, rowKindOf, type DialHostsDeps, type NoticePostsDeps, type PostResult,
} from './noticePosts.js'

const SELF = 'machine-self'
const A: AccountMachine = { machineId: 'machine-a', name: 'Studio' }
const C: AccountMachine = { machineId: 'machine-c', name: 'Laptop' }
const D: AccountMachine = { machineId: 'machine-d', name: 'Desk' }
const ID = '0a1b2c3d'
const AGENT = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
const START = 1_000_000

const card = (id = ID): NoticePostCard =>
  ({ id, kind: 'waiting', line: 'Waiting · Merge it?', sound: true, agent: { id: AGENT, name: 'api', engine: 'claude', pane: true } })
const took = (...ids: string[]) => ({ taken: ids, limited: [], dial: true })
const closeOf = (id = ID) => ({ machineId: SELF, ids: [id] })

// This computer's own Needs you rows (#5683): a stopped turn's row as Needs makes it, and as a post carries it.
const S1 = 's0a1b2c3d'
const S2 = 's1b2c3d4e'
const S3 = 's2c3d4e5f'
const U1 = 'u0a1b2c3d'
/** The [k]th stopped row's id. */
const sid = (k: number): string => `s${k.toString(16).padStart(8, '0')}`
const AGENT_CARD: NoticePostCard['agent'] = { id: AGENT, name: 'api', engine: 'claude', pane: true }
const rowCard = (id = S1, sound = true): NoticeRowCard =>
  ({ id, kind: 'stopped', line: STOPPED_LINE, where: 'Harness', act: '', sound, agent: AGENT_CARD })
const quotaCard: NoticeRowCard =
  { id: U1, kind: 'quota', line: 'Usage limit · resets 3:50pm', where: 'Harness', act: 'v', sound: true, agent: AGENT_CARD }
// Claude Code's usage-limit menu (#5326), in the place of that quota row on a dial that picks.
const M1 = 'q0a1b2c3d'
const OPTS = [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue at 3:50pm' }, { key: 'upgrade', label: 'Upgrade' }] as const
const menuCard = (sound: boolean, more: Partial<NoticeRowCard> = {}): NoticeRowCard =>
  ({ ...quotaCard, id: M1, kind: 'menu', act: 'm', opts: [...OPTS], pick: true, sound, ...more })
const rowsPost = (rows: NoticeRowCard[], all = false) =>
  ({ kind: 'post', machineId: SELF, restored: false, cards: [], rows, ...(all && { all: true }) })
/** A stopped row at [at] (wall clock), new at [newAt] (monotonic) when it rang. */
const need = (id: string, at: number, newAt?: number, more: Partial<NeedRow> = {}): NeedRow => ({
  id, agentId: AGENT, engine: 'claude', text: STOPPED_LINE, at, kind: 'pane', act: '', where: 'Harness', newAt, takes: true,
  ...more,
})

interface Ask {
  machineId: string; type: string; payload: Record<string, unknown>; timeoutMs: number
  answer(payload: Record<string, unknown>): void
  fail(error: unknown): void
}

/** The way to [hosts]: what is asked of each waits for its answer. */
function wire(hosts: readonly AccountMachine[]) {
  const asks: Ask[] = []
  const logs: string[] = []
  const noDial: string[] = []
  const state = { hosts }
  const deps: DialHostsDeps = {
    hosts: () => state.hosts,
    ask: (machineId, type, payload, timeoutMs) => new Promise((resolve, reject) => {
      asks.push({ machineId, type, payload, timeoutMs, answer: resolve, fail: reject })
    }),
    noDial: (machineId) => noDial.push(machineId),
    self: () => SELF,
    now: () => Date.now(),
    setTimer: (ms, run) => {
      const timer = setTimeout(run, ms)
      return { cancel: () => clearTimeout(timer) }
    },
    log: (line) => logs.push(line),
  }
  return { asks, logs, noDial, state, deps }
}

function setup(hosts: readonly AccountMachine[] = [A, C], open: NoticePostCard[] = [],
  syncRows: NoticePostsDeps['syncRows'] = () => ({ rows: [], gone: [] })) {
  const { deps, ...w } = wire(hosts)
  const posts = new NoticePosts({ ...deps, open: () => open, syncRows })
  /** The asks of [type] sent to [machineId], in order. */
  const to = (machineId: string, type = 'notice_post') => w.asks.filter((a) => a.machineId === machineId && a.type === type)
  /** Every close sent, as [machine, payload]. */
  const closes = () => w.asks.filter((a) => a.type === 'notice_close').map((a) => [a.machineId, a.payload])
  /** Posts [c]; its result shows on the returned object once told. */
  const post = (c = card()) => {
    const seen: { result?: PostResult } = {}
    void posts.post(c).then((result) => { seen.result = result })
    return seen
  }
  return { ...w, posts, to, closes, post }
}

const flush = () => vi.advanceTimersByTimeAsync(0)

describe('NoticePosts', () => {
  beforeEach(() => { vi.useFakeTimers({ now: START }) })
  afterEach(() => { vi.useRealTimers() })

  it('answers taken at the first host that takes it', async () => {
    const t = setup([A, C, D])
    const seen = t.post()
    expect(t.asks.map(({ machineId, type, payload, timeoutMs }) => ({ machineId, type, payload, timeoutMs }))).toEqual(
      [A, C, D].map(({ machineId }) => ({
        machineId, type: 'notice_post', payload: { kind: 'post', machineId: SELF, restored: false, cards: [card()] }, timeoutMs: 15_000,
      })))
    expect(t.posts.lastTakenAt()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(100)
    t.to(C.machineId)[0].answer({ taken: [], limited: [ID], dial: true })
    await vi.advanceTimersByTimeAsync(400)
    t.to(A.machineId)[0].answer(took(ID))
    await flush()
    // D has not answered: the take is enough, with no wait for the rest of the 3 s, and C's limit no longer counts.
    expect(seen.result).toEqual({ taken: true, limited: false, missed: ['Desk'] })
    expect(t.posts.lastTakenAt()).toBe(START + 500)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('answers not taken at 3 s and names each host that did not answer', async () => {
    const t = setup([A, C, D])
    const seen = t.post()
    // A has a dial and neither took nor limited it; C runs an older CLI; D says nothing.
    t.to(A.machineId)[0].answer({ taken: [], limited: [], dial: true })
    t.to(C.machineId)[0].fail(new Error('UNSUPPORTED'))
    await vi.advanceTimersByTimeAsync(2_999)
    expect(seen.result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(seen.result).toEqual({ taken: false, limited: false, missed: ['Studio', 'Laptop', 'Desk'] })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('answers limited when a host limited it and none took it', async () => {
    const t = setup()
    const seen = t.post()
    await vi.advanceTimersByTimeAsync(100)
    t.to(A.machineId)[0].answer({ taken: [], limited: [ID], dial: true })
    t.to(C.machineId)[0].answer({ taken: [], limited: [], dial: true })
    await flush()
    // Every host answered: no wait for the rest of the 3 s.
    expect(seen.result).toEqual({ taken: false, limited: true, missed: ['Laptop'] })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('names each host that answers it has no dial, one heard after another took the card too', async () => {
    const t = setup([A, C, D])
    const seen = t.post()
    t.to(A.machineId)[0].answer({ taken: [], limited: [], dial: false })
    t.to(C.machineId)[0].answer(took(ID))
    await flush()
    expect(seen.result).toMatchObject({ taken: true, missed: ['Studio', 'Desk'] })
    expect(t.noDial).toEqual([A.machineId])
    t.to(D.machineId)[0].answer({ taken: [], limited: [], dial: false })
    await flush()
    expect(t.noDial).toEqual([A.machineId, D.machineId])
  })

  it('closes a card at a host that takes it after a no dial', async () => {
    const t = setup()
    const seen = t.post()
    t.to(C.machineId)[0].answer({ taken: [], limited: [], dial: true })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(seen.result?.taken).toBe(false)
    t.posts.withdrawn(ID)
    expect(t.closes()).toEqual([])
    await vi.advanceTimersByTimeAsync(5_000)
    t.to(A.machineId)[0].answer(took(ID))
    await flush()
    expect(t.to(A.machineId, 'notice_close').map((a) => [a.payload, a.timeoutMs])).toEqual([[closeOf(), 15_000]])
    expect(t.closes()).toEqual([[A.machineId, closeOf()]])
  })

  it('keeps a late take when another took it in time, and closes it later', async () => {
    const t = setup()
    const seen = t.post()
    t.to(A.machineId)[0].answer(took(ID))
    await flush()
    expect(seen.result?.taken).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    t.to(C.machineId)[0].answer(took(ID))
    await flush()
    expect(t.closes()).toEqual([])
    // Neither row says dial any more: each host that took it still holds it.
    t.state.hosts = []
    t.posts.closed(ID)
    expect(t.closes()).toEqual([[A.machineId, closeOf()], [C.machineId, closeOf()]])
  })

  it('never posts to this computer, or past sixteen hosts', async () => {
    const here = { machineId: SELF, name: 'Here' }
    const alone = setup([here])
    const seen = alone.post()
    await flush()
    expect(alone.asks).toEqual([])
    expect(seen.result).toEqual({ taken: false, limited: false, missed: [] })
    expect(vi.getTimerCount()).toBe(0)

    const others = Array.from({ length: 17 }, (_, k) => ({ machineId: `machine-${k}`, name: `Mac ${k}` }))
    const t = setup([here, ...others])
    void t.posts.post(card())
    t.posts.repost(card())
    t.posts.closed(ID)
    const first16 = others.slice(0, 16).map((m) => m.machineId)
    expect(t.asks.filter((a) => a.type === 'notice_post' && a.payload.restored === false).map((a) => a.machineId)).toEqual(first16)
    expect(t.asks.filter((a) => a.type === 'notice_post' && a.payload.restored === true).map((a) => a.machineId)).toEqual(first16)
    expect(t.asks.filter((a) => a.type === 'notice_close').map((a) => a.machineId)).toEqual(first16)
  })

  it('answers a sync with the open cards the host lacks and the ids it holds that are gone', () => {
    const open = [card('00000001'), card('00000002'), card('00000003')]
    const t = setup([A], open)
    expect(t.posts.synced({ kind: 'sync', machineId: A.machineId, held: ['00000002', 'ffffffff'], heldRows: [] })).toEqual({
      post: { kind: 'post', machineId: SELF, restored: true, cards: [card('00000001'), card('00000003')], rows: [] },
      gone: ['ffffffff'],
      goneRows: [],
    })
    expect(t.asks).toEqual([])

    const many = Array.from({ length: 41 }, (_, k) => card(k.toString(16).padStart(8, '0')))
    const full = setup([A], many)
    // A host refuses a sync's answer of more than forty cards whole.
    expect(full.posts.synced({ kind: 'sync', machineId: A.machineId, held: [], heldRows: [] }).post.cards).toEqual(many.slice(0, 40))
  })

  it('answers a sync with this computer\'s own rows beside its cards, and those the host holds that are gone (#5683)', () => {
    const synced = vi.fn(() => ({ rows: [rowCard(S1, false)], gone: [S3] }))
    const t = setup([A], [card()], synced)
    const sync: NoticeSync = { kind: 'sync', machineId: C.machineId, held: [], heldRows: [S2, S3] }
    expect(t.posts.synced(sync)).toEqual({
      post: { kind: 'post', machineId: SELF, restored: true, cards: [card()], rows: [rowCard(S1, false)] }, gone: [], goneRows: [S3],
    })
    expect(synced.mock.calls).toEqual([[sync]])
  })

  it('closes a card a sync brought at the host that synced, whatever its row says since', () => {
    const t = setup([], [card('00000001'), card('00000002'), card('00000003')])
    // A already held 00000002 and gets 00000001 and 00000003 now: it holds all three.
    t.posts.synced({ kind: 'sync', machineId: A.machineId, held: ['00000002'], heldRows: [] })
    t.posts.closed('00000001')
    t.posts.closed('00000002')
    expect(t.closes()).toEqual([[A.machineId, closeOf('00000001')], [A.machineId, closeOf('00000002')]])
  })

  it('posts a found card again restored', async () => {
    const t = setup()
    t.posts.repost(card())
    expect(t.asks.map(({ machineId, type, payload, timeoutMs }) => ({ machineId, type, payload, timeoutMs }))).toEqual([
      { machineId: A.machineId, type: 'notice_post', payload: { kind: 'post', machineId: SELF, restored: true, cards: [card()] }, timeoutMs: 15_000 },
      { machineId: C.machineId, type: 'notice_post', payload: { kind: 'post', machineId: SELF, restored: true, cards: [card()] }, timeoutMs: 15_000 },
    ])
    await vi.advanceTimersByTimeAsync(200)
    t.to(A.machineId)[0].answer(took(ID))
    t.to(C.machineId)[0].answer({ taken: [], limited: [ID], dial: true })
    await flush()
    expect(t.posts.lastTakenAt()).toBe(START + 200)
    // Only the host that took it holds it.
    t.state.hosts = []
    t.posts.closed(ID)
    expect(t.closes()).toEqual([[A.machineId, closeOf()]])
  })

  it('keeps what is taken of a card found again, though it closed while its first post was out', async () => {
    const t = setup()
    void t.posts.post(card())
    t.to(A.machineId)[0].answer(took(ID))
    await flush()
    // Its agent left, while C had not answered yet, and was found again.
    t.posts.closed(ID)
    t.posts.repost(card())
    const closed = t.closes().length
    t.to(A.machineId)[1].answer(took(ID))
    t.to(C.machineId)[0].answer(took(ID))
    await flush()
    expect(t.closes()).toHaveLength(closed)
    t.state.hosts = []
    t.posts.closed(ID)
    expect(t.closes().slice(closed)).toEqual([[A.machineId, closeOf()], [C.machineId, closeOf()]])
  })

  it('closes once, at every host and every host that took it', async () => {
    const t = setup()
    void t.posts.post(card())
    t.to(A.machineId)[0].answer(took(ID))
    t.to(C.machineId)[0].answer(took(ID))
    await flush()
    // A's row lost its dial and D's gained one; C is both a host and a taker.
    t.state.hosts = [C, D]
    t.posts.closed(ID)
    expect(t.closes().map(([machineId]) => machineId).sort()).toEqual([A.machineId, C.machineId, D.machineId])
    expect(t.closes().every(([, payload]) => JSON.stringify(payload) === JSON.stringify(closeOf()))).toBe(true)

    // A card this computer never posted, as it started again since: every host that may hold it is closed.
    t.posts.closed('0000000f')
    expect(t.closes().slice(3)).toEqual([[C.machineId, closeOf('0000000f')], [D.machineId, closeOf('0000000f')]])
  })

  it('counts a take only from an answer that names the card', async () => {
    const E = { machineId: 'machine-e', name: 'Mini' }
    const t = setup([A, C, D, E])
    const seen = t.post()
    t.to(A.machineId)[0].answer(took('ffffffff'))
    t.to(C.machineId)[0].answer({ taken: ID, limited: [], dial: true })
    t.to(D.machineId)[0].fail(new Error('NOT_ALLOWED'))
    t.to(E.machineId)[0].answer({ error: 'NOT_ALLOWED' })
    await flush()
    expect(seen.result).toEqual({ taken: false, limited: false, missed: ['Studio', 'Laptop', 'Desk', 'Mini'] })
    expect(t.posts.lastTakenAt()).toBeUndefined()
    // None holds it: a close goes to the hosts the list names now, and no other.
    t.state.hosts = []
    t.posts.closed(ID)
    expect(t.closes()).toEqual([])
  })

  it('logs each kind of failed ask once a fan-out, with no id, text or name', async () => {
    const t = setup([A, C, D])
    void t.posts.post(card())
    t.to(A.machineId)[0].fail(new Error('UNSUPPORTED'))
    t.to(C.machineId)[0].fail(new Error('UNSUPPORTED'))
    t.to(D.machineId)[0].answer({ taken: 'all' })
    await flush()
    expect(t.logs).toEqual(['[device] notice · post · UNSUPPORTED', '[device] notice · post · malformed'])

    // A failure in words, which may quote what the other computer said, is logged by its kind alone; the next post
    // logs its own failures again.
    t.posts.repost(card())
    t.to(A.machineId)[1].fail(new Error(`notice_post timed out at ${D.name}`))
    t.to(C.machineId)[1].fail(new Error('UNSUPPORTED'))
    t.to(D.machineId)[1].fail(`${D.name} is gone`)
    await flush()
    expect(t.logs.slice(2)).toEqual(['[device] notice · post · error', '[device] notice · post · UNSUPPORTED'])

    // Nor is a word it made up, though it looks like a code: the refusals alone are said (noticeSyncs.ts).
    t.posts.closed(ID)
    t.to(A.machineId, 'notice_close')[0].fail(new Error('NOT_ALLOWED'))
    t.to(C.machineId, 'notice_close')[0].fail(new Error('DEPLOY_TO_ACME'))
    t.to(D.machineId, 'notice_close')[0].fail(`${D.name} is gone`)
    await flush()
    expect(t.logs.slice(4)).toEqual(['[device] notice · close · NOT_ALLOWED', '[device] notice · close · error'])
    expect(t.logs.join('\n')).not.toMatch(new RegExp([ID, SELF, A.machineId, A.name, D.name, AGENT].join('|')))
  })
})

describe('rowKindOf', () => {
  it('is the kind of each of this computer\'s own rows, and none for a card or another computer\'s row', () => {
    expect(rowKindOf(need(S1, 1))).toBe('stopped')
    expect(rowKindOf(need('d0a1b2c3d', 1))).toBe('dialog')
    expect(rowKindOf(need('w0a1b2c3d', 1, undefined, { kind: 'wait' }))).toBe('wait')
    expect(rowKindOf(need(U1, 1, undefined, { act: 'v' }))).toBe('quota')
    expect(rowKindOf(need(M1, 1, undefined, { act: 'm' }))).toBe('menu')
    expect(rowKindOf(need('q0a1b2c3d', 1))).toBe('question')
    for (const row of [
      need('0a1b2c3d', 1, undefined, { kind: 'card', act: 'v' }),
      need('r0a1b2c3d', 1, undefined, { kind: 'card', act: 'v' }),
      need('r0a1b2c3d', 1, undefined, { kind: 'wait' }),
      need('r0a1b2c3d', 1),
      need('r0a1b2c3d', 1, undefined, { act: 'm' }),
    ]) expect(rowKindOf(row)).toBeUndefined()
  })
})

describe('RowsOut: this computer\'s own rows at the dial hosts (#5683)', () => {
  beforeEach(() => { vi.useFakeTimers({ now: START }) })
  afterEach(() => { vi.useRealTimers() })

  /** The rows out to [hosts], which came at START: a row new from then may ring there. */
  function rowsOut(hosts: readonly AccountMachine[] = [A]) {
    const w = wire(hosts)
    const refused: RowKind[] = []
    const counted: Array<RowKind | 'failed'> = []
    const offline = new Set<string>()
    const out = new RowsOut({
      ...w.deps,
      agent: ({ agentId }) => ({ id: agentId, name: 'api', engine: 'claude', pane: true }),
      refused: (kind) => refused.push(kind),
      rowPosted: (kind) => { counted.push(kind) },
      postFailed: () => { counted.push('failed') },
      offline: (machineId) => offline.has(machineId),
    })
    /** The rows as they are from now, told to the hosts. */
    const rows = (...now: NeedRow[]) => out.changed(now)
    /** Answers the last ask of [machineId]: every row taken, or what [reply] says; with an Error, it fails. */
    const answer = async (machineId: string, reply?: Record<string, unknown> | Error) => {
      const ask = w.asks.filter((each) => each.machineId === machineId).at(-1)!
      if (reply instanceof Error) ask.fail(reply)
      else if (reply) ask.answer(reply)
      else if (ask.type === 'notice_close') ask.answer({ closed: 1 })
      else ask.answer(took(...(ask.payload.rows as NoticeRowCard[]).map(({ id }) => id)))
      await flush()
    }
    /** A host that holds [now], its first post answered. */
    const settled = async (...now: NeedRow[]) => {
      void rows(...now)
      for (const { machineId } of hosts) await answer(machineId)
      w.asks.length = 0
    }
    /** What was asked of [machineId] since the last look: each post's payload, and each close's ids. */
    const sent = (machineId = A.machineId) => {
      const mine = w.asks.filter((ask) => ask.machineId === machineId && !seen.has(ask))
      for (const ask of mine) seen.add(ask)
      return mine.map(({ type, payload }) => type === 'notice_close' ? { close: payload.ids } : payload)
    }
    const seen = new Set<Ask>()
    return { ...w, out, refused, counted, offline, rows, answer, settled, sent }
  }

  it('posts every row as a host comes, then only what changed, and closes what went', async () => {
    const t = rowsOut()
    void t.rows(need(S2, 2, START), need(S1, 1, START - 1))
    // Oldest first, whatever the order they came in; new since the host came, a row sounds.
    expect(t.asks).toEqual([expect.objectContaining({
      machineId: A.machineId, type: 'notice_post', timeoutMs: 15_000, payload: rowsPost([rowCard(S1, false), rowCard(S2, true)], true),
    })])
    await t.answer(A.machineId)
    void t.rows(need(S1, 1, START - 1), need(S2, 2, START))
    expect(t.asks).toHaveLength(1)
    t.sent()
    void t.rows(need(S1, 1, START - 1, { text: 'Stopped again' }), need(S2, 2, START), need(S3, 3, START + 5))
    expect(t.sent()).toEqual([rowsPost([{ ...rowCard(S1, false), line: 'Stopped again' }, rowCard(S3, true)])])
    await t.answer(A.machineId)
    void t.rows(need(S3, 3, START + 5))
    expect(t.sent()).toEqual([{ close: [S1, S2] }])
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([])
  })

  // So each is worked out from what the host answered to the last, and a late copy of one (the lane asks again on a new
  // session) never lands after the next.
  it('asks a host one thing at a time, its closes first, and what changed meanwhile goes as one', async () => {
    const t = rowsOut()
    void t.rows()
    expect(t.sent()).toEqual([rowsPost([], true)])
    void t.rows(need(S1, 1, START))
    void t.rows(need(S1, 1, START), need(S2, 2, START))
    expect(t.sent()).toEqual([])
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, true), rowCard(S2, true)])])
    void t.rows(need(S2, 2, START), need(S3, 3, START))
    void t.rows(need(S3, 3, START))
    expect(t.sent()).toEqual([])
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([{ close: [S1, S2] }])
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([rowsPost([rowCard(S3, true)])])
  })

  it('keeps each host apart: one that limited a row is posted it again, the one that took it is not', async () => {
    const t = rowsOut([A, C])
    await t.settled()
    void t.rows(need(S1, 1, START))
    await t.answer(A.machineId)
    await t.answer(C.machineId, { taken: [], limited: [S1], dial: true })
    for (const { machineId } of [A, C]) t.sent(machineId)
    void t.rows(need(S1, 1, START), need(S2, 2, START))
    expect(t.sent(A.machineId)).toEqual([rowsPost([rowCard(S2, true)])])
    expect(t.sent(C.machineId)).toEqual([rowsPost([rowCard(S1, true), rowCard(S2, true)])])
    // Never taken there, its close goes to the host that holds it alone.
    await t.answer(A.machineId)
    await t.answer(C.machineId, { taken: [S2], limited: [S1], dial: true })
    void t.rows(need(S2, 2, START))
    expect([t.sent(A.machineId), t.sent(C.machineId)]).toEqual([[{ close: [S1] }], []])
  })

  it('posts a host that comes later every row, quiet, and tells the others nothing', async () => {
    const t = rowsOut()
    await t.settled(need(S1, 1, START))
    await vi.advanceTimersByTimeAsync(1_000)
    t.state.hosts = [A, C]
    void t.rows(need(S1, 1, START))
    expect([t.sent(A.machineId), t.sent(C.machineId)]).toEqual([[], [rowsPost([rowCard(S1, false)], true)]])
    // This computer is none of its own hosts, and sixteen are posted to at most.
    t.state.hosts = [{ machineId: SELF, name: 'This' }, ...Array.from({ length: 17 }, (_, k) => ({ machineId: `machine-${k}`, name: `${k}` }))]
    const before = t.asks.length
    void t.rows(need(S1, 1, START))
    expect(t.asks.slice(before).map(({ machineId }) => machineId)).toEqual(Array.from({ length: 16 }, (_, k) => `machine-${k}`))
  })

  it('closes at a host that leaves what went by then, told once it answered, and posts it every row as it comes back', async () => {
    const t = rowsOut()
    await t.settled(need(S1, 1, START), need(S2, 2, START))
    t.state.hosts = []
    let closed = false
    void t.rows(need(S1, 1, START))!.then(() => { closed = true })
    expect(t.sent()).toEqual([{ close: [S2] }])
    await flush()
    expect(closed).toBe(false)
    await t.answer(A.machineId, new Error('E2EE_SESSION_GONE'))
    expect([closed, t.logs.at(-1)]).toEqual([true, '[device] row · close · error'])
    // Nothing more to say to nobody.
    expect(t.rows()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    t.state.hosts = [A]
    void t.rows(need(S1, 1, START), need(S2, 2, START))
    // Told there before it left, or not: what is older than its coming is quiet.
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, false), rowCard(S2, false)], true)])
    // The last it was asked says nothing of a host gone since.
    t.state.hosts = []
    expect(t.rows()).toBeUndefined()
    await t.answer(A.machineId)
    t.state.hosts = [A]
    void t.rows()
    expect(t.sent()).toEqual([rowsPost([], true)])
  })

  it.each<[string, Error | Record<string, unknown>]>([
    ['timed out', new Error('notice_post timed out')], ['lost the lane\'s session', new Error('E2EE_SESSION_GONE')],
    ['answered something else', { taken: 'all' }],
  ])('takes it that a host may hold what it was sent: it %s', async (_, reply) => {
    const t = rowsOut()
    await t.settled(need(S1, 1, START))
    void t.rows(need(S1, 1, START, { text: 'Stopped again' }), need(S2, 2, START), need(S3, 3, START))
    await t.answer(A.machineId, reply)
    t.sent()
    // S2 went meanwhile: its close goes. S3 keeps its sound, and S1 rang, though it is back as the host took it.
    void t.rows(need(S1, 1, START), need(S3, 3, START))
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([{ close: [S2] }, rowsPost([rowCard(S1, false), rowCard(S3, true)])])
    // Until it took each of them, or answered the close.
    await t.answer(A.machineId, { taken: [S1], limited: [S3], dial: true })
    void t.rows()
    expect(t.sent()).toEqual([{ close: [S1, S3] }])
    await t.answer(A.machineId, reply instanceof Error ? reply : new Error('notice_close timed out'))
    void t.rows(need(S1, 1, START))
    await t.answer(A.machineId)
    // The close may have landed too: S1, back as the host took it, is posted again.
    expect(t.sent()).toEqual([{ close: [S3] }, rowsPost([rowCard(S1, false)])])
    await t.answer(A.machineId)
    void t.rows(need(S1, 1, START), need(S2, 2, START - 1))
    expect(t.sent()).toEqual([rowsPost([rowCard(S2, false)])])
  })

  // It closed what the post did not name, whatever it took of the rest.
  it('owes a host every row but once, though it limited some of them, which it may hold from before', async () => {
    const t = rowsOut()
    void t.rows(need(S1, 1, START), need(S2, 2, START))
    await t.answer(A.machineId, { taken: [S1], limited: [S2], dial: true })
    void t.rows(need(S1, 1, START))
    await t.answer(A.machineId)
    void t.rows(need(S1, 1, START), need(S3, 3, START))
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, true), rowCard(S2, true)], true), { close: [S2] }, rowsPost([rowCard(S3, true)])])
    // One lost is owed whole again.
    const lost = rowsOut()
    void lost.rows(need(S1, 1, START), need(S2, 2, START))
    await lost.answer(A.machineId, new Error('notice_post timed out'))
    lost.sent()
    void lost.rows(need(S2, 2, START))
    await lost.answer(A.machineId)
    expect(lost.sent()).toEqual([rowsPost([rowCard(S2, true)], true)])
  })

  // `NOT_READY`: its devices are starting, and its first dial syncs.
  it.each(['BAD_REQUEST', 'NOT_ALLOWED', 'NOT_READY', 'NOT_LINKED', 'UNSUPPORTED'])(
    'holds what a host that refused held before: %s', async (code) => {
      const t = rowsOut()
      await t.settled(need(S1, 1, START))
      void t.rows(need(S1, 1, START, { text: 'Stopped again' }), need(S2, 2, START))
      await t.answer(A.machineId, new Error(code))
      t.sent()
      // Never there, S2 is dropped; S1 is there as it was first.
      void t.rows()
      expect(t.sent()).toEqual([{ close: [S1] }])
      await t.answer(A.machineId, new Error(code))
      void t.rows(need(S1, 1, START), need(S3, 3, START))
      // S1 is there still, so it is as it should be.
      expect(t.sent()).toEqual([rowsPost([rowCard(S3, true)])])
      // A first post refused leaves every row to name.
      const older = rowsOut()
      void older.rows()
      await older.answer(A.machineId, new Error(code))
      older.sent()
      void older.rows(need(S1, 1, START))
      expect(older.sent()).toEqual([rowsPost([rowCard(S1, true)], true)])
    })

  it('names a host that answers it has no dial, which took nothing', async () => {
    const t = rowsOut()
    void t.rows(need(S1, 1, START))
    await t.answer(A.machineId, { taken: [], limited: [], dial: false })
    expect(t.noDial).toEqual([A.machineId])
    t.sent()
    void t.rows(need(S1, 1, START), need(S2, 2, START))
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, true), rowCard(S2, true)], true)])
  })

  // Its sound is spent as a host takes it, and only then.
  it('keeps a row\'s sound through a change of it while its first post was on its way, until a host took it', async () => {
    const t = rowsOut()
    await t.settled()
    void t.rows(need(S1, 1, START))
    void t.rows(need(S1, 1, START, { text: 'Stopped again' }))
    await t.answer(A.machineId, { taken: [], limited: [S1], dial: true })
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, true)]), rowsPost([{ ...rowCard(S1, true), line: 'Stopped again' }])])
    await t.answer(A.machineId)
    void t.rows(need(S1, 1, START, { text: 'And again' }))
    await t.answer(A.machineId, { taken: [], limited: [S1], dial: true })
    void t.rows(need(S1, 1, START, { text: 'Once more' }))
    await t.answer(A.machineId, new Error('notice_post timed out'))
    void t.rows(need(S1, 1, START, { text: 'The last' }))
    // Spent: no post that failed since carried it, so none gives it back.
    expect(t.sent().map((post) => (post as { rows: NoticeRowCard[] }).rows.map(({ sound }) => sound))).toEqual([[false], [false], [false]])
  })

  it('sounds a row that went and came back only once it is new again', async () => {
    const t = rowsOut()
    await t.settled(need(S1, 1, START))
    for (const [newAt, sound] of [[START, false], [START + 5, true]] as const) {
      void t.rows()
      await t.answer(A.machineId)
      t.sent()
      void t.rows(need(S1, 1, newAt))
      expect(t.sent()).toEqual([rowsPost([rowCard(S1, sound)])])
      await t.answer(A.machineId)
    }
  })

  // A wait the person cleared comes back as it was with its agent's next prompt, never new (Needs.waits). A host forgets
  // whether a row rang as it closes it (RemoteNotices.forgetRung), and the answer may not say that it did.
  it.each<[string, boolean, Error | undefined]>([
    ['a close', false, undefined], ['a close, its answer lost', false, new Error('notice_close timed out')],
    ['a post of every other row', true, undefined], ['a post of every other row, its answer lost', true, new Error('notice_post timed out')],
  ])('sounds a row that went no more as it comes back as it was, the answer to its first post lost: after %s', async (_, all, lost) => {
    const t = rowsOut()
    if (!all) await t.settled()
    void t.rows(need(S1, 1, START))
    await t.answer(A.machineId, new Error('notice_post timed out'))
    void t.rows()
    await t.answer(A.machineId, lost)
    t.sent()
    void t.rows(need(S1, 1, START))
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, false)], all && lost !== undefined)])
  })

  // Its id is a hash of what asks: a prompt asked again, a wait a tab gave back. The host rings a row it holds no more, nor
  // one it may hold, its answer lost.
  it.each<[string, Error | undefined]>([['a host holds it', undefined], ['its post was lost', new Error('notice_post timed out')]])(
    'closes a row new again under its id, then posts it with its sound, once: %s', async (_, lost) => {
      const t = rowsOut()
      await t.settled(need(S2, 2, START))
      void t.rows(need(S1, 1, START), need(S2, 2, START))
      await t.answer(A.machineId, lost)
      t.sent()
      const again = [need(S1, 1, START + 5), need(S2, 2, START)]
      void t.rows(...again)
      expect(t.sent()).toEqual([{ close: [S1] }])
      await t.answer(A.machineId)
      expect(t.sent()).toEqual([rowsPost([rowCard(S1, true)])])
      await t.answer(A.machineId)
      void t.rows(...again)
      expect(t.sent()).toEqual([])
    })

  // A host that came may hold it from before, and have rung it: only its answer tells.
  it.each<[string, Error | Record<string, unknown>]>([
    ['was lost', new Error('notice_post timed out')], ['was past its limits', { taken: [], limited: [S1], dial: true }],
  ])('closes a row new again whose first post to a host that came %s, then posts it with its sound', async (_, reply) => {
    const t = rowsOut()
    void t.rows(need(S1, 1, START - 1))
    await t.answer(A.machineId, reply)
    t.sent()
    void t.rows(need(S1, 1, START + 5))
    expect(t.sent()).toEqual([{ close: [S1] }])
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, true)], reply instanceof Error)])
  })

  it('closes a row new again while another\'s close was on its way, before it posts it', async () => {
    const t = rowsOut()
    await t.settled(need(S1, 1, START), need(S2, 2, START))
    void t.rows(need(S2, 2, START))
    void t.rows(need(S2, 2, START + 5))
    await t.answer(A.machineId)
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([{ close: [S1] }, { close: [S2] }, rowsPost([rowCard(S2, true)])])
  })

  it('rings a row closed and asked again while a post of it was on its way', async () => {
    const t = rowsOut()
    void t.rows(need(S1, 1, START))
    void t.rows()
    void t.rows(need(S1, 1, START + 5))
    await t.answer(A.machineId)
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, true)], true), { close: [S1] }, rowsPost([rowCard(S1, true)])])
  })

  it('remembers what it told of 64 rows, the oldest forgotten first, and never one a host holds', async () => {
    const t = rowsOut()
    const old = need(sid(900), 900, START)
    await t.settled(old)
    const later = Array.from({ length: ROWS_TOLD_MAX }, (_, k) => need(sid(k), k, START))
    for (const some of [later.slice(0, 32), later.slice(32)]) {
      void t.rows(...some, old)
      while (t.sent().length > 0) await t.answer(A.machineId)
    }
    void t.rows(need(sid(1), 1, START), { ...old, text: 'Stopped again' }, need(sid(0), 0, START))
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([{ close: expect.any(Array) }, rowsPost([rowCard(sid(0), true), rowCard(sid(1), false), { ...rowCard(sid(900), false), line: 'Stopped again' }])])
  })

  // Every change goes to a host out of reach since it came, each a post of every row: for days, with a computer shut down.
  it('remembers 64 of the rows a host that answered no post may hold, the oldest gone forgotten first', async () => {
    const t = rowsOut()
    for (let k = 0; k <= ROWS_TOLD_MAX; k++) {
      void t.rows(need(sid(k), k, START))
      await t.answer(A.machineId, new Error('notice_post timed out'))
    }
    t.sent()
    void t.rows(need(sid(0), 0, START + 5), need(sid(1), 1, START + 5))
    expect(t.sent()).toEqual([{ close: [sid(1)] }])
  })

  it('posts the newest forty rows by their age, and closes the oldest once a newer one comes', async () => {
    const t = rowsOut()
    const rows = Array.from({ length: 40 }, (_, k) => need(sid(k), 10 + k))
    await t.settled(...rows)
    // Not in the order of their age: the newest by it are kept, all the same.
    void t.rows(need(sid(40), 60), ...rows)
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([{ close: [sid(0)] }, rowsPost([rowCard(sid(40), false)])])
  })

  // A dial here that rang the quota row rings its menu no more (NeedsDial.frame): nor does one elsewhere.
  it('posts a menu with its choices and the quota row it stands for, quiet while that row sounds for it', async () => {
    const line = { text: quotaCard.line }
    const beside = need(U1, 1, START, { ...line, act: 'v', pick: false })
    const menu = need(M1, 2, START, { ...line, act: 'm', opts: [...OPTS], pick: true, replaces: U1 })
    const t = rowsOut()
    await t.settled(need(U1, 1, START, { ...line, act: 'v' }))
    void t.rows(beside, menu)
    expect(t.sent()).toEqual([rowsPost([{ ...quotaCard, pick: false, sound: false }, menuCard(false, { replaces: U1 })])])
    // No host took the menu's: told again, it is still that row's one ring.
    await t.answer(A.machineId, { taken: [U1], limited: [M1], dial: true })
    void t.rows(menu)
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([{ close: [U1] }, rowsPost([menuCard(false, { replaces: U1 })])])

    // Nor does a post of it that was lost, quiet, leave it a sound of its own.
    const lost = rowsOut()
    await lost.settled(need(U1, 1, START, { ...line, act: 'v' }))
    void lost.rows(beside, menu)
    await lost.answer(A.machineId, new Error('notice_post timed out'))
    lost.sent()
    void lost.rows(menu)
    await lost.answer(A.machineId)
    expect(lost.sent()).toEqual([{ close: [U1] }, rowsPost([menuCard(false, { replaces: U1 })])])

    // Both in one post: the quota row sounds for the two.
    const both = rowsOut()
    void both.rows(beside, menu)
    expect(both.sent()).toEqual([rowsPost([{ ...quotaCard, pick: false }, menuCard(false, { replaces: U1 })], true)])
    // And its sound is the menu's, gone before any host took it.
    await both.answer(A.machineId, { taken: [], limited: [U1, M1], dial: true })
    void both.rows(menu)
    await both.answer(A.machineId)
    expect(both.sent()).toEqual([{ close: [U1, M1] }, rowsPost([menuCard(true, { replaces: U1 })])])

    // That post lost, the sound goes again with the menu, which is there as it was told: it is not closed first.
    const gone = rowsOut()
    await gone.settled()
    void gone.rows(beside, menu)
    await gone.answer(A.machineId, new Error('notice_post timed out'))
    gone.sent()
    void gone.rows(menu)
    await gone.answer(A.machineId)
    expect(gone.sent()).toEqual([{ close: [U1] }, rowsPost([menuCard(true, { replaces: U1 })])])

    // One asked before its quota row came stands for none, and sounds by itself.
    const alone = rowsOut()
    void alone.rows(need(M1, 1, START, { ...line, act: 'm', opts: [...OPTS], pick: true }))
    expect(alone.sent()).toEqual([rowsPost([menuCard(true)], true)])
  })

  it('leaves out a row the wire would refuse, told once while it stays out, and posts the rest', async () => {
    const t = rowsOut()
    const rows = [need(S1, 1, START), need(S2, 2, START, { agentId: 'not-a-uuid' }), need(S3, 3, START, { text: 'x'.repeat(240) })]
    // A card and another computer's row are none of its own.
    void t.rows(...rows, need(ID, 4, START, { kind: 'card' }), need('r0a1b2c3d', 5, START))
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, true)], true)])
    expect(t.refused).toEqual(['stopped', 'stopped'])
    void t.rows(...rows)
    expect(t.refused).toHaveLength(2)
    // Gone and back, it is told again.
    void t.rows(...rows.slice(0, 1))
    void t.rows(...rows.slice(0, 2))
    expect(t.refused).toHaveLength(3)
  })

  // Its answer may be lost, or cross what else goes there, and the host may have lost rows it named: every row goes to it
  // once more, whichever lands first.
  it.each<[string, string[], string[]]>([['just those', [S1, S2], []], ['a row gone here', [S1, S3], [S3]]])(
    'answers a sync with every row quiet and the held rows gone, and posts every row, quiet, to that host: it holds %s', async (_, held, gone) => {
      const t = rowsOut([A, C])
      const rows = [need(S1, 1, START), need(S2, 2, START)]
      await t.settled(...rows)
      const all = [rowCard(S1, false), rowCard(S2, false)]
      expect(t.out.synced(A.machineId, rows, held)).toEqual({ rows: all, gone })
      expect([t.sent(A.machineId), t.sent(C.machineId)]).toEqual([[rowsPost(all, true)], []])
      await t.answer(A.machineId)
      // One from a CLI older than rows (no `heldRows`), which takes none, is answered alike and posted none.
      expect(t.out.synced(A.machineId, rows, undefined)).toEqual({ rows: all, gone: [] })
      expect([t.sent(A.machineId), t.sent(C.machineId)]).toEqual([[], []])
    })

  it('posts a host that comes with its sync every row once', async () => {
    const t = rowsOut([])
    expect(t.rows(need(S1, 1, START))).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    t.state.hosts = [A]
    expect(t.out.synced(A.machineId, [need(S1, 1, START)], [S2])).toEqual({ rows: [rowCard(S1, false)], gone: [S2] })
    await t.answer(A.machineId)
    void t.rows(need(S1, 1, START))
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, false)], true)])
  })

  // Whichever lands first there, the answer to a sync or the post it crossed, the next one puts it right.
  it('posts every row once more after a sync that came while a post was on its way', async () => {
    const t = rowsOut()
    void t.rows()
    void t.rows(need(S1, 1, START))
    t.out.synced(A.machineId, [need(S1, 1, START)], [])
    t.sent()
    await t.answer(A.machineId)
    // Made with a dial there, its own post still to go: it sounds.
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, true)], true)])
  })

  // A host syncs as a dial comes there, which rings no row made before it (NeedsDial.greeted): nor one posted to it again
  // before that answer lands.
  it('posts a row a sync told quiet for good, though its post was lost before, and one made after it with a sound', async () => {
    const t = rowsOut()
    await t.settled()
    void t.rows(need(S1, 1, START))
    await t.answer(A.machineId, new Error('notice_post timed out'))
    t.sent()
    expect(t.out.synced(A.machineId, [need(S1, 1, START)], []).rows).toEqual([rowCard(S1, false)])
    expect(t.sent()).toEqual([rowsPost([rowCard(S1, false)], true)])
    void t.rows(need(S1, 1, START, { where: 'Moved' }), need(S2, 2, START))
    await t.answer(A.machineId)
    expect(t.sent()).toEqual([rowsPost([{ ...rowCard(S1, false), where: 'Moved' }, rowCard(S2, true)])])
  })

  describe('what a host is owed goes again by itself (the leader, 2026-12-19)', () => {
    const LOST = new Error('notice_post timed out')
    /** Advances [ms], and what went to A then. */
    const after = async (t: ReturnType<typeof rowsOut>, ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      return t.sent()
    }

    it('after a second, then each time twice as long, a minute at most, as one post, until it is paid', async () => {
      const t = rowsOut()
      await t.settled()
      void t.rows(need(S1, 1, START))
      void t.rows(need(S1, 1, START), need(S2, 2, START))
      await t.answer(A.machineId, { taken: [], limited: [S1], dial: true })
      await t.answer(A.machineId, { taken: [], limited: [S1, S2], dial: true })
      t.sent()
      const owed = rowsPost([rowCard(S1, true), rowCard(S2, true)])
      for (const s of [1, 2, 4, 8, 16, 32, 60, 60]) {
        expect(await after(t, s * 1_000 - 1)).toEqual([])
        expect(await after(t, 1)).toEqual([owed])
        await t.answer(A.machineId, { taken: [], limited: [S1, S2], dial: true })
      }
      await after(t, 60_000)
      await t.answer(A.machineId)
      expect(await after(t, 3_600_000)).toEqual([])
      // Paid, the next that is owed goes after a second again.
      void t.rows(need(S1, 1, START), need(S2, 2, START), need(S3, 3, START))
      await t.answer(A.machineId, { taken: [], limited: [S3], dial: true })
      t.sent()
      expect(await after(t, 1_000)).toEqual([rowsPost([rowCard(S3, true)])])
    })

    it('a post, a close and a post of every row whose answer never came', async () => {
      const t = rowsOut()
      void t.rows()
      await t.answer(A.machineId, LOST)
      t.sent()
      expect(await after(t, 1_000)).toEqual([rowsPost([], true)])
      await t.answer(A.machineId)
      void t.rows(need(S1, 1, START))
      await t.answer(A.machineId, LOST)
      t.sent()
      expect(await after(t, 1_000)).toEqual([rowsPost([rowCard(S1, true)])])
      await t.answer(A.machineId)
      void t.rows()
      await t.answer(A.machineId, LOST)
      t.sent()
      expect(await after(t, 1_000)).toEqual([{ close: [S1] }])
      await t.answer(A.machineId)
      expect(await after(t, 3_600_000)).toEqual([])
    })

    it('not a row whose need ended first, nor a close of one never taken', async () => {
      const t = rowsOut()
      await t.settled()
      void t.rows(need(S1, 1, START))
      await t.answer(A.machineId, { taken: [], limited: [S1], dial: true })
      t.sent()
      void t.rows()
      expect(await after(t, 3_600_000)).toEqual([])
    })

    // It would leave it out of each (noticeFrames.ts ROWS_SKIPPED), for as long as the row is open.
    it('not a row the host left out, of a kind its CLI does not know, until it changes', async () => {
      const t = rowsOut()
      await t.settled()
      void t.rows(need(S1, 1, START), need(S2, 2, START))
      await t.answer(A.machineId, { taken: [], limited: [S2], dial: true })
      t.sent()
      expect(await after(t, 1_000)).toEqual([rowsPost([rowCard(S2, true)])])
      await t.answer(A.machineId)
      expect(await after(t, 3_600_000)).toEqual([])
      void t.rows(need(S1, 1, START, { text: 'Stopped again' }), need(S2, 2, START))
      expect(t.sent()).toEqual([rowsPost([{ ...rowCard(S1, false), line: 'Stopped again' }])])
    })

    it('a change goes at once with what is owed, and starts no second timer', async () => {
      const t = rowsOut()
      await t.settled()
      void t.rows(need(S1, 1, START))
      await t.answer(A.machineId, { taken: [], limited: [S1], dial: true })
      t.sent()
      expect(await after(t, 500)).toEqual([])
      void t.rows(need(S1, 1, START), need(S2, 2, START))
      expect(t.sent()).toEqual([rowsPost([rowCard(S1, true), rowCard(S2, true)])])
      await t.answer(A.machineId, { taken: [], limited: [S1, S2], dial: true })
      expect(await after(t, 999)).toEqual([])
      expect(await after(t, 1)).toHaveLength(1)
    })

    it.each<[string, Error | Record<string, unknown>]>([
      ...['BAD_REQUEST', 'NOT_ALLOWED', 'NOT_READY', 'NOT_LINKED', 'UNSUPPORTED'].map((code): [string, Error] => [`says ${code}`, new Error(code)]),
      ['has no dial', { taken: [], limited: [], dial: false }],
    ])('never to a host that refused, but with the next change: one that %s', async (_, reply) => {
      const t = rowsOut()
      void t.rows(need(S1, 1, START))
      await t.answer(A.machineId, reply)
      t.sent()
      expect(await after(t, 3_600_000)).toEqual([])
      void t.rows(need(S1, 1, START), need(S2, 2, START))
      expect(t.sent()).toEqual([rowsPost([rowCard(S1, true), rowCard(S2, true)], true)])
    })

    it('never while the link to the host is down: once as it is back, and by the timer again from there', async () => {
      const t = rowsOut([A, C])
      await t.settled()
      void t.rows(need(S1, 1, START))
      await t.answer(C.machineId)
      // Down before the post fails, or after, its timer running.
      for (const first of [true, false]) {
        if (first) t.out.link(A.machineId, false)
        await t.answer(A.machineId, LOST)
        t.out.link(A.machineId, false)
        t.sent()
        expect(await after(t, 3_600_000)).toEqual([])
        t.out.link(A.machineId, true)
        expect(t.sent()).toEqual([rowsPost([rowCard(S1, true)])])
        // Each answer of it says it is up.
        t.out.link(A.machineId, true)
      }
      await t.answer(A.machineId, LOST)
      t.sent()
      expect(await after(t, 1_000)).toHaveLength(1)
      t.out.link(A.machineId, true)
      await t.answer(A.machineId)
      for (const up of [false, true]) t.out.link(A.machineId, up)
      t.out.link('machine-gone', false)
      expect(await after(t, 3_600_000)).toEqual([])
      expect(t.asks.filter(({ machineId }) => machineId === C.machineId)).toHaveLength(1)
    })

    // The lane tells only of a machine it had a session with.
    it('never while the live list says the host is offline, until its link is back', async () => {
      const t = rowsOut()
      await t.settled()
      void t.rows(need(S1, 1, START))
      await t.answer(A.machineId, LOST)
      t.sent()
      t.offline.add(A.machineId)
      expect(await after(t, 1_000)).toHaveLength(1)
      await t.answer(A.machineId, LOST)
      expect(await after(t, 3_600_000)).toEqual([])
      // A change is told it all the same: the list may be behind.
      void t.rows(need(S1, 1, START), need(S2, 2, START))
      expect(t.sent()).toHaveLength(1)
      await t.answer(A.machineId, LOST)
      expect(await after(t, 3_600_000)).toEqual([])
      t.offline.clear()
      t.out.link(A.machineId, true)
      expect(t.sent()).toEqual([rowsPost([rowCard(S1, true), rowCard(S2, true)])])
    })

    it('never to a host that left, with no timer kept', async () => {
      const t = rowsOut()
      await t.settled()
      void t.rows(need(S1, 1, START))
      await t.answer(A.machineId, LOST)
      t.sent()
      t.state.hosts = []
      void t.rows(need(S1, 1, START))
      expect(vi.getTimerCount()).toBe(0)
      expect(await after(t, 3_600_000)).toEqual([])
    })
  })

  it('logs each outcome once a change, whatever hosts and tries say it, an empty post of every row as all, with no id, text or name', async () => {
    const t = rowsOut([A, C])
    const logged = () => t.logs.splice(0).map((line) => line.replace('[device] row · ', ''))
    await t.settled()
    expect(logged()).toEqual(['post · all · taken'])
    void t.rows(need(S1, 1, START), need(S2, 2, START), need(U1, 3, START, { text: quotaCard.line, act: 'v' }))
    for (const { machineId } of [A, C]) await t.answer(machineId, { taken: [S1], limited: [U1], dial: true })
    expect(logged()).toEqual(['post · stopped · taken', 'post · stopped · missed', 'post · quota · limited'])
    await vi.advanceTimersByTimeAsync(1_000)
    await t.answer(A.machineId, new Error(`words of ${A.name}`))
    await t.answer(C.machineId, new Error('UNSUPPORTED'))
    for (const s of [2, 4, 8]) {
      await vi.advanceTimersByTimeAsync(s * 1_000)
      await t.answer(A.machineId, new Error(`words of ${A.name}`))
    }
    expect(logged()).toEqual(['post · quota · error', 'post · quota · UNSUPPORTED'])
    t.state.hosts = [A]
    void t.rows()
    await t.answer(A.machineId, new Error('DEPLOY_TO_ACME'))
    expect(logged()).toEqual(['close · error'])
    t.state.hosts = []
    void t.rows()
    t.state.hosts = [A]
    void t.rows()
    await t.answer(A.machineId, { taken: 'all' })
    await vi.advanceTimersByTimeAsync(1_000)
    await t.answer(A.machineId, { taken: [], limited: [], dial: false })
    void t.rows(need(S1, 1, START))
    await t.answer(A.machineId)
    expect(logged()).toEqual(['post · all · malformed', 'post · all · no dial', 'post · stopped · taken'])
  })

  it('counts a row as it is new or changed, however many hosts it goes to, however often and in a post of every row', async () => {
    const t = rowsOut([A, C])
    const quota = (more: Partial<NeedRow> = {}) => need(U1, 2, START, { text: quotaCard.line, act: 'v', ...more })
    void t.rows(need(S1, 1, START), quota())
    expect(t.counted.splice(0)).toEqual(['stopped', 'quota'])
    await t.answer(A.machineId)
    await t.answer(C.machineId, { taken: [S1], limited: [U1], dial: true })
    await vi.advanceTimersByTimeAsync(1_000)
    await t.answer(C.machineId)
    t.out.synced(A.machineId, [need(S1, 1, START), quota()], [])
    await t.answer(A.machineId)
    t.state.hosts = [A]
    void t.rows(need(S1, 1, START), quota())
    t.state.hosts = [A, C]
    void t.rows(need(S1, 1, START), quota())
    await t.answer(C.machineId)
    expect(t.counted).toEqual([])
    void t.rows(quota({ where: 'Moved' }), need(S3, 3, START))
    expect(t.counted).toEqual(['quota', 'stopped'])
  })

  it('counts a post with rows that a host took none of as failed, once, not its tries after', async () => {
    const t = rowsOut([A, C])
    // With no row in it, it is none.
    void t.rows()
    await t.answer(A.machineId, { taken: [], limited: [], dial: false })
    await t.answer(C.machineId)
    void t.rows(need(S1, 1, START))
    await t.answer(A.machineId, { taken: [], limited: [S1], dial: true })
    await t.answer(C.machineId, new Error('UNSUPPORTED'))
    expect(t.counted.splice(0)).toEqual(['stopped', 'failed', 'failed'])
    await vi.advanceTimersByTimeAsync(1_000)
    await t.answer(A.machineId, new Error('notice_post timed out'))
    t.out.synced(C.machineId, [need(S1, 1, START)], [])
    await t.answer(C.machineId, new Error('UNSUPPORTED'))
    // Nor the rows still owed as another goes.
    void t.rows()
    for (const { machineId } of [A, C]) await t.answer(machineId)
    expect(t.counted).toEqual([])
    void t.rows(need(S1, 1, START), need(S2, 2, START))
    await t.answer(A.machineId, { taken: [S1], limited: [S2], dial: true })
    await t.answer(C.machineId)
    await vi.advanceTimersByTimeAsync(1_000)
    await t.answer(A.machineId, { taken: [], limited: [S2], dial: true })
    expect(t.counted).toEqual(['stopped', 'stopped'])
  })
})
