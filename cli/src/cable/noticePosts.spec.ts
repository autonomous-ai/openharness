import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountMachine } from '../lib/accountDial.js'
import type { NoticePostCard, NoticeRowCard, RowKind } from './noticeFrames.js'
import { STOPPED_LINE, type NeedRow } from './needs.js'
import {
  NoticePosts, ROWS_TOLD_MAX, RowsOut, rowKindOf, type NoticePostsDeps, type PostResult, type RowsChange, type RowsPosted,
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
const rowsClose = (...ids: string[]) => ({ machineId: SELF, ids })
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

function setup(hosts: readonly AccountMachine[] = [A, C], open: NoticePostCard[] = [],
  rows: Partial<Pick<NoticePostsDeps, 'syncRows' | 'rowsPosted'>> = {}) {
  const asks: Ask[] = []
  const logs: string[] = []
  const noDial: string[] = []
  const state = { hosts }
  const posts = new NoticePosts({
    hosts: () => state.hosts,
    ask: (machineId, type, payload, timeoutMs) => new Promise((resolve, reject) => {
      asks.push({ machineId, type, payload, timeoutMs, answer: resolve, fail: reject })
    }),
    noDial: (machineId) => noDial.push(machineId),
    open: () => open,
    self: () => SELF,
    now: () => Date.now(),
    setTimer: (ms, run) => {
      const timer = setTimeout(run, ms)
      return { cancel: () => clearTimeout(timer) }
    },
    log: (line) => logs.push(line),
    syncRows: () => ({ rows: [], gone: [] }),
    rowsPosted: () => {},
    ...rows,
  })
  /** The asks of [type] sent to [machineId], in order. */
  const to = (machineId: string, type = 'notice_post') => asks.filter((a) => a.machineId === machineId && a.type === type)
  /** Every close sent, as [machine, payload]. */
  const closes = () => asks.filter((a) => a.type === 'notice_close').map((a) => [a.machineId, a.payload])
  /** Posts [c]; its result shows on the returned object once told. */
  const post = (c = card()) => {
    const seen: { result?: PostResult } = {}
    void posts.post(c).then((result) => { seen.result = result })
    return seen
  }
  /** Posts [rows]; what it resolves shows on the returned object once told. */
  const postRows = (rows: NoticeRowCard[], all = false) => {
    const seen: { result?: RowsPosted } = {}
    void posts.postRows(rows, all).then((result) => { seen.result = result })
    return seen
  }
  return { posts, asks, logs, noDial, state, to, closes, post, postRows }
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

describe('NoticePosts: this computer\'s own rows (#5683)', () => {
  beforeEach(() => { vi.useFakeTimers({ now: START }) })
  afterEach(() => { vi.useRealTimers() })

  it('posts rows to every host, all when asked, and never again', async () => {
    const t = setup([A, C, D])
    t.postRows([rowCard(S1)])
    t.postRows([], true)
    const sent = [rowsPost([rowCard(S1)]), rowsPost([], true)].flatMap((payload) =>
      [A, C, D].map(({ machineId }) => ({ machineId, type: 'notice_post', payload, timeoutMs: 15_000 })))
    expect(t.asks.map(({ machineId, type, payload, timeoutMs }) => ({ machineId, type, payload, timeoutMs }))).toStrictEqual(sent)
    for (const ask of t.asks) ask.fail(new Error('E2EE_SESSION_GONE'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.asks).toHaveLength(6)
  })

  it('resolves, once every host answered, the rows no host took and whether a host with a dial answered', async () => {
    const E = { machineId: 'machine-e', name: 'Mini' }
    const t = setup([A, C, D, E])
    const seen = t.postRows([rowCard(S1), rowCard(S2), quotaCard])
    t.to(A.machineId)[0].answer({ taken: [S1], limited: [S2, U1], dial: true })
    t.to(C.machineId)[0].answer({ taken: [], limited: [], dial: false })
    t.to(D.machineId)[0].fail(new Error('UNSUPPORTED'))
    await flush()
    expect(seen.result).toBeUndefined()
    t.to(E.machineId)[0].answer(took(S2))
    await flush()
    // A limited, a no dial and a failure are each no take.
    expect(seen.result).toEqual({ untaken: [U1], applied: true, lost: false })

    const u = setup([A, C])
    const none = u.postRows([rowCard(S1)])
    u.to(A.machineId)[0].answer({ taken: [], limited: [], dial: false })
    u.to(C.machineId)[0].fail(new Error('NOT_LINKED'))
    await flush()
    expect(none.result).toEqual({ untaken: [S1], applied: false, lost: false })

    const alone = setup([])
    const nowhere = alone.postRows([rowCard(S1)])
    await flush()
    expect(nowhere.result).toEqual({ untaken: [S1], applied: false, lost: false })
  })

  it('names each host that answers a post of rows it has no dial, as for a card (#5597)', async () => {
    const t = setup([A, C, D])
    t.postRows([rowCard(S1)])
    t.to(A.machineId)[0].answer({ taken: [], limited: [], dial: false })
    t.to(C.machineId)[0].answer(took(S1))
    t.to(D.machineId)[0].fail(new Error('timed out'))
    await flush()
    expect(t.noDial).toEqual([A.machineId])
    t.postRows([], true)
    t.to(C.machineId)[1].answer({ taken: [], limited: [], dial: false })
    await flush()
    expect(t.noDial).toEqual([A.machineId, C.machineId])
  })

  // A host may have applied a post whose answer never came, so its rows are closed there as a taken row is.
  it.each<[string, (ask: Ask) => void, boolean]>([
    ['timed out', (ask) => ask.fail(new Error('notice_post timed out')), true],
    ['lost the lane\'s session', (ask) => ask.fail(new Error('E2EE_SESSION_GONE')), true],
    ['answered what this computer cannot read', (ask) => ask.answer({ taken: 'all' }), true],
    ['refused the post', (ask) => ask.fail(new Error('BAD_REQUEST')), false],
    ['is an older CLI', (ask) => ask.fail(new Error('UNSUPPORTED')), false],
    ['holds no key here', (ask) => ask.fail(new Error('NOT_LINKED')), false],
    ['limited the rows', (ask) => ask.answer({ taken: [], limited: [S1], dial: true }), false],
    ['has no dial', (ask) => ask.answer({ taken: [], limited: [], dial: false }), false],
  ])('says whether a post may be there with no take told: a host that %s', async (_host, end, lost) => {
    const t = setup([A, C])
    const seen = t.postRows([rowCard(S1)])
    end(t.to(A.machineId)[0])
    t.to(C.machineId)[0].fail(new Error('BAD_REQUEST'))
    await flush()
    expect(seen.result).toMatchObject({ untaken: [S1], lost })
  })

  it('logs each host\'s outcome once a kind, an empty all post as all, with no id, text or name', async () => {
    const E = { machineId: 'machine-e', name: 'Mini' }
    const t = setup([A, C, D, E])
    t.postRows([rowCard(S1), rowCard(S2)])
    t.to(A.machineId)[0].answer({ taken: [S1], limited: [S2], dial: true })
    t.to(C.machineId)[0].answer(took(S1, S2))
    // An older host refuses a post of rows alone (its cards empty) whole.
    t.to(D.machineId)[0].fail(new Error('BAD_REQUEST'))
    t.to(E.machineId)[0].fail(new Error(`notice_post timed out at ${E.name}`))
    await flush()
    expect(t.logs).toEqual([
      '[device] row · post · stopped · taken', '[device] row · post · stopped · limited',
      '[device] row · post · stopped · BAD_REQUEST', '[device] row · post · stopped · error',
    ])

    t.postRows([rowCard(S1), quotaCard])
    t.to(A.machineId)[1].answer({ taken: [], limited: [], dial: false })
    t.to(C.machineId)[1].answer({ taken: 'all' })
    // A host with a dial that neither took nor limited a row.
    t.to(D.machineId)[1].answer({ taken: [], limited: [], dial: true })
    t.to(E.machineId)[1].answer(took(S1, U1))
    await flush()
    expect(t.logs.slice(4)).toEqual([
      '[device] row · post · stopped · no dial', '[device] row · post · quota · no dial',
      '[device] row · post · stopped · malformed', '[device] row · post · quota · malformed',
      '[device] row · post · stopped · missed', '[device] row · post · quota · missed',
      '[device] row · post · stopped · taken', '[device] row · post · quota · taken',
    ])

    t.postRows([], true)
    t.to(A.machineId)[2].answer(took())
    t.to(C.machineId)[2].answer({ taken: [], limited: [], dial: false })
    t.to(D.machineId)[2].fail(new Error('E2EE_SESSION_GONE'))
    t.to(E.machineId)[2].fail(`${E.name} is gone`)
    await flush()
    expect(t.logs.slice(12)).toEqual([
      '[device] row · post · all · taken', '[device] row · post · all · no dial', '[device] row · post · all · error',
      '[device] row · post · all · error',
    ])
    expect(t.logs.join('\n')).not.toMatch(new RegExp([S1, S2, U1, SELF, A.machineId, A.name, E.name, AGENT, STOPPED_LINE].join('|')))
  })

  it('tells the counts once a post with rows, whatever the hosts, and none for an empty all post', async () => {
    const counted: Array<[readonly RowKind[], boolean]> = []
    const t = setup([A, C], [], { rowsPosted: (kinds, taken) => { counted.push([kinds, taken]) } })
    t.postRows([rowCard(S1), rowCard(S2), quotaCard])
    t.to(A.machineId)[0].answer(took(S1))
    t.to(C.machineId)[0].answer(took(S1, S2))
    await flush()
    expect(counted).toEqual([[['stopped', 'stopped', 'quota'], true]])

    t.postRows([rowCard(S3)])
    t.to(A.machineId)[1].answer({ taken: [], limited: [S3], dial: true })
    t.to(C.machineId)[1].fail(new Error('NOT_LINKED'))
    await flush()
    expect(counted.slice(1)).toEqual([[['stopped'], false]])

    const empty = t.postRows([], true)
    t.to(A.machineId)[2].answer(took())
    t.to(C.machineId)[2].answer(took())
    await flush()
    expect(empty.result).toEqual({ untaken: [], applied: true, lost: false })
    expect(counted).toHaveLength(2)
  })

  it('closes rows at every host listed now and every host that took one, logging each failure once', async () => {
    const t = setup([A, C])
    t.postRows([rowCard(S1), rowCard(S2)])
    t.to(A.machineId)[0].answer({ taken: [S1], limited: [S2], dial: true })
    t.to(C.machineId)[0].answer({ taken: [], limited: [], dial: false })
    await flush()
    // A's row lost its dial and D's gained one: A still holds S1.
    t.state.hosts = [C, D]
    t.posts.rowsClosed([S1, S2])
    expect(t.closes()).toEqual([
      [C.machineId, rowsClose(S1, S2)], [D.machineId, rowsClose(S1, S2)], [A.machineId, rowsClose(S1, S2)],
    ])
    expect(t.to(A.machineId, 'notice_close')[0].timeoutMs).toBe(15_000)
    const posted = t.logs.length
    t.to(A.machineId, 'notice_close')[0].fail(new Error('NOT_LINKED'))
    t.to(C.machineId, 'notice_close')[0].fail(new Error('NOT_LINKED'))
    t.to(D.machineId, 'notice_close')[0].fail(new Error(`${D.name} is gone`))
    await flush()
    expect(t.logs.slice(posted)).toEqual(['[device] row · close · NOT_LINKED', '[device] row · close · error'])

    // Closed, it is held nowhere.
    t.state.hosts = []
    t.posts.rowsClosed([S1])
    expect(t.closes()).toHaveLength(3)
  })

  it('tells once every host answered a close or failed it', async () => {
    const t = setup([A, C])
    let closed = false
    void Promise.resolve(t.posts.rowsClosed([S1])).then(() => { closed = true })
    t.to(A.machineId, 'notice_close')[0].answer({ closed: 1 })
    await flush()
    expect(closed).toBe(false)
    t.to(C.machineId, 'notice_close')[0].fail(new Error('NOT_LINKED'))
    await flush()
    expect(closed).toBe(true)
  })

  it('closes a row at a host that took it after it closed here, and keeps a take once it is posted again', async () => {
    const t = setup([A])
    t.postRows([rowCard(S1)])
    t.state.hosts = []
    t.posts.rowsClosed([S1])
    expect(t.closes()).toEqual([])
    t.to(A.machineId)[0].answer(took(S1))
    await flush()
    expect(t.closes()).toEqual([[A.machineId, rowsClose(S1)]])

    t.state.hosts = [A]
    t.postRows([rowCard(S1)])
    t.to(A.machineId)[1].answer(took(S1))
    await flush()
    t.state.hosts = []
    t.posts.rowsClosed([S1])
    expect(t.closes()).toEqual([[A.machineId, rowsClose(S1)], [A.machineId, rowsClose(S1)]])
  })

  it('keeps the hosts of 64 rows at most for their closes, the oldest not on its way forgotten first', async () => {
    const t = setup([A])
    // One row's post is still on its way while the rest are taken.
    t.postRows([rowCard(sid(0))])
    const taken = Array.from({ length: ROWS_TOLD_MAX }, (_, k) => rowCard(sid(k + 1)))
    for (const rows of [taken.slice(0, 40), taken.slice(40)]) {
      t.postRows(rows)
      t.to(A.machineId).at(-1)!.answer(took(...rows.map(({ id }) => id)))
      await flush()
    }
    t.to(A.machineId)[0].answer(took(sid(0)))
    await flush()
    t.state.hosts = []
    for (const k of [0, 1, 2]) t.posts.rowsClosed([sid(k)])
    // The oldest taken, sid(1), was forgotten for the newest; sid(0) was on its way then.
    expect(t.closes()).toEqual([[A.machineId, rowsClose(sid(0))], [A.machineId, rowsClose(sid(2))]])
  })

  it('answers a sync with this computer\'s rows and those it holds that are gone, then closes them at that host', () => {
    const syncRows = vi.fn(() => ({ rows: [rowCard(S1, false)], gone: [S2] }))
    const t = setup([], [card('00000001')], { syncRows })
    expect(t.posts.synced({ kind: 'sync', machineId: A.machineId, held: [], heldRows: [S1, S2] })).toEqual({
      post: { kind: 'post', machineId: SELF, restored: true, cards: [card('00000001')], rows: [rowCard(S1, false)] },
      gone: [],
      goneRows: [S2],
    })
    expect(syncRows).toHaveBeenCalledWith([S1, S2])
    expect(t.asks).toEqual([])
    t.posts.rowsClosed([S1])
    expect(t.closes()).toEqual([[A.machineId, rowsClose(S1)]])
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

describe('RowsOut', () => {
  function rowsOut() {
    const refused: RowKind[] = []
    const out = new RowsOut({ agent: ({ agentId }) => ({ ...AGENT_CARD, id: agentId }), refused: (kind) => { refused.push(kind) } })
    return { out, refused }
  }
  /** [change] but for its seq. */
  const told = ({ post, close, all }: RowsChange) => ({ post, close, all })

  it('posts a row new since posting began with a sound, the first change whole as all, then only what changed', () => {
    const { out, refused } = rowsOut()
    out.begin(100)
    // A card and another computer's row cross by their own paths: neither is posted nor refused.
    const others = [need('0a1b2c3d', 0, 150, { kind: 'card', act: 'v' }), need('r0a1b2c3d', 0, 150, { kind: 'card', act: 'v' })]
    const rows = [...others, need(S1, 1, 50), need(S2, 2, 150)]
    const first = out.changed(rows)
    expect(told(first)).toEqual({ post: [rowCard(S1, false), rowCard(S2, true)], close: [], all: true })
    expect(refused).toEqual([])
    out.answered(first.seq, [], true)
    const next = out.changed([...rows, need(S3, 3, 160)])
    expect(told(next)).toEqual({ post: [rowCard(S3, true)], close: [], all: false })
    expect(next.seq).toBeGreaterThan(first.seq)
    out.answered(next.seq, [], true)
    // Taken, they stay posted.
    expect(told(out.changed([...rows, need(S3, 3, 160)]))).toEqual({ post: [], close: [], all: false })
  })

  // A dial here that rang the quota row rings its menu no more (NeedsDial.frame): nor does one elsewhere.
  it('posts a menu with its choices and the quota row it stands for, quiet once that row was told', () => {
    const line = { text: quotaCard.line }
    const quota = need(U1, 1, 150, { ...line, act: 'v' })
    const beside: NeedRow = { ...quota, pick: false }
    const menu = need(M1, 2, 150, { ...line, act: 'm', opts: [...OPTS], pick: true, replaces: U1 })
    const { out, refused } = rowsOut()
    out.begin(100)
    const first = out.changed([quota])
    expect(first.post).toEqual([quotaCard])
    out.answered(first.seq, [], true)
    const next = out.changed([beside, menu])
    expect(next.post).toEqual([{ ...quotaCard, pick: false, sound: false }, menuCard(false, { replaces: U1 })])
    // No host took the menu's: told again, it is still that row's one ring.
    out.answered(next.seq, [M1], true)
    expect(out.changed([beside, menu]).post).toEqual([menuCard(false, { replaces: U1 })])

    // Both in one post: the quota row sounds for the two.
    const both = rowsOut()
    both.out.begin(100)
    const whole = both.out.changed([beside, menu])
    expect(whole.post).toEqual([{ ...quotaCard, pick: false }, menuCard(false, { replaces: U1 })])
    // And again when no host took either.
    both.out.answered(whole.seq, [U1, M1], false)
    expect(both.out.changed([beside, menu]).post).toEqual(whole.post)

    // One asked before its quota row came stands for none, and sounds by itself.
    const alone = rowsOut()
    alone.out.begin(100)
    expect(alone.out.changed([need(M1, 1, 150, { ...line, act: 'm', opts: [...OPTS], pick: true })]).post).toEqual([menuCard(true)])
    expect([refused, both.refused, alone.refused]).toEqual([[], [], []])
  })

  it('posts a changed row again with no sound, and closes a row that went', () => {
    const { out } = rowsOut()
    out.begin(100)
    const first = out.changed([need(S1, 1, 150), need(S2, 2, 150)])
    out.answered(first.seq, [], true)
    expect(told(out.changed([need(S1, 1, 150, { text: 'Stopped again' })]))).toEqual({
      post: [{ ...rowCard(S1, false), line: 'Stopped again' }], close: [S2], all: false,
    })
  })

  it('posts the newest forty rows by their age, and closes the oldest once a newer one comes', () => {
    const { out } = rowsOut()
    out.begin(100)
    const rows = Array.from({ length: 40 }, (_, k) => need(sid(k), 10 + k))
    const first = out.changed(rows)
    expect(first.post.map(({ id }) => id)).toEqual(rows.map(({ id }) => id))
    out.answered(first.seq, [], true)
    // Not in the order of their age: the newest by it are kept, all the same.
    expect(told(out.changed([need(sid(40), 60), ...rows]))).toEqual({ post: [rowCard(sid(40), false)], close: [sid(0)], all: false })
  })

  it('sounds a row that went and came back only once it is new again', () => {
    const { out } = rowsOut()
    out.begin(100)
    const first = out.changed([need(S1, 1, 150)])
    expect(first.post).toEqual([rowCard(S1, true)])
    out.answered(first.seq, [], true)
    expect(out.changed([]).close).toEqual([S1])
    expect(out.changed([need(S1, 1, 150)]).post).toEqual([rowCard(S1, false)])
    expect(out.changed([]).close).toEqual([S1])
    expect(out.changed([need(S1, 1, 170)]).post).toEqual([rowCard(S1, true)])
  })

  it('keeps what it told of 64 rows, the oldest forgotten first', () => {
    const { out } = rowsOut()
    out.begin(0)
    const rows = Array.from({ length: ROWS_TOLD_MAX + 1 }, (_, k) => need(sid(k), k, 10))
    const first = out.changed(rows.slice(0, 40))
    out.answered(first.seq, [], true)
    expect(out.changed(rows.slice(40)).post.every(({ sound }) => sound)).toBe(true)
    // One at a time: sid(0) told again would itself push sid(1), then the oldest, out.
    expect(out.changed(rows.slice(1, 2)).post).toEqual([rowCard(sid(1), false)])
    expect(out.changed(rows.slice(0, 1)).post).toEqual([rowCard(sid(0), true)])
  })

  it('leaves out a row the wire would refuse, told once while it stays out, and posts the rest', () => {
    const { out, refused } = rowsOut()
    out.begin(100)
    const rows = [need(S1, 1, 150), need(S2, 2, 150, { agentId: 'not-a-uuid' }), need(S3, 3, 150, { text: 'x'.repeat(240) })]
    const first = out.changed(rows)
    expect(first.post).toEqual([rowCard(S1, true)])
    expect(refused).toEqual(['stopped', 'stopped'])
    out.answered(first.seq, [], true)
    out.changed(rows)
    expect(refused).toHaveLength(2)
    // Gone and back, it is told again.
    out.changed(rows.slice(0, 1))
    out.changed(rows.slice(0, 2))
    expect(refused).toHaveLength(3)
  })

  it('answers a sync with every row quiet and the held rows gone, and holds them posted', () => {
    const { out } = rowsOut()
    out.begin(100)
    const first = out.changed([need(S1, 1, 150)])
    out.answered(first.seq, [], true)
    const rows = [need(S1, 1, 150), need(S2, 2, 160)]
    expect(out.synced(rows, [S1, S3])).toEqual({ rows: [rowCard(S1, false), rowCard(S2, false)], gone: [S3] })
    expect(told(out.changed(rows))).toEqual({ post: [], close: [], all: false })
    expect(told(out.changed(rows.slice(0, 1)))).toEqual({ post: [], close: [S2], all: false })
  })

  // A host syncs as a dial comes there, which rings no row made before it (NeedsDial.greeted): nor one posted to it again
  // before that answer lands.
  it('posts a row a sync told quiet for good, though no host took it before, and one made after it with a sound', () => {
    const { out } = rowsOut()
    out.begin(100)
    const first = out.changed([need(S1, 1, 150)])
    out.answered(first.seq, [S1], false, true)
    expect(out.synced([need(S1, 1, 150)], []).rows).toEqual([rowCard(S1, false)])
    const renamed = need(S1, 1, 150, { where: 'Moved' })
    expect(out.changed([renamed, need(S2, 2, 160)]).post).toEqual([{ ...rowCard(S1, false), where: 'Moved' }, rowCard(S2, true)])
  })

  it('posts a row that was not new as a sync told it with a sound once a change of it is new', () => {
    const { out } = rowsOut()
    out.begin(100)
    expect(out.synced([need(S1, 1)], []).rows).toEqual([rowCard(S1, false)])
    expect(out.changed([need(S1, 1, 150, { where: 'Moved' })]).post).toEqual([{ ...rowCard(S1, true), where: 'Moved' }])
  })

  it('posts every row again as all after an end and a begin, whatever the posts before them answer', () => {
    const { out } = rowsOut()
    const rows = [need(S1, 1, 150), need(S2, 2, 50)]
    out.begin(100)
    const first = out.changed(rows)
    out.answered(first.seq, [], true)
    expect(told(out.changed(rows))).toEqual({ post: [], close: [], all: false })
    out.end()
    out.begin(200)
    // What was posted is forgotten: S2, gone meanwhile, is closed by the all post.
    const again = out.changed(rows.slice(0, 1))
    expect(told(again)).toEqual({ post: [rowCard(S1, false)], close: [], all: true })
    // That all post's answer comes after the next end and begin: it is the earlier posting's, and owes the new one nothing.
    out.end()
    out.begin(300)
    out.answered(again.seq, [], true)
    expect(told(out.changed(rows))).toEqual({ post: [rowCard(S1, false), rowCard(S2, false)], close: [], all: true })
  })

  it('says all after a start, even with no row, until a host with a dial applied it (Review Focus 6)', () => {
    const { out } = rowsOut()
    out.begin(100)
    expect(told(out.changed([]))).toEqual({ post: [], close: [], all: true })

    const restarted = rowsOut().out
    restarted.begin(100)
    const rows = [need(S1, 1, 50), need(S2, 2, 60)]
    const first = restarted.changed(rows)
    expect(told(first)).toEqual({ post: [rowCard(S1, false), rowCard(S2, false)], close: [], all: true })
    // No host with a dial: the next change is the whole target again, though nothing changed.
    restarted.answered(first.seq, [], false)
    const again = restarted.changed(rows)
    expect(told(again)).toEqual({ post: [rowCard(S1, false), rowCard(S2, false)], close: [], all: true })
    restarted.answered(again.seq, [], true)
    expect(told(restarted.changed(rows.slice(0, 1)))).toEqual({ post: [], close: [S2], all: false })
  })

  it('posts a row no host took again, ringing while it is new, and forgets one never taken', () => {
    const { out } = rowsOut()
    out.begin(100)
    const rows = [need(S1, 1, 150), need(S2, 2, 160)]
    const first = out.changed(rows)
    out.answered(first.seq, [S2], true)
    const next = out.changed(rows)
    expect(told(next)).toEqual({ post: [rowCard(S2, true)], close: [], all: false })
    // Never taken, it went: no host holds it to close.
    out.answered(next.seq, [S2], true)
    expect(told(out.changed(rows.slice(0, 1)))).toEqual({ post: [], close: [], all: false })
  })

  it('posts again a change of a row a host took before that no host took, and closes it when it goes', () => {
    const { out } = rowsOut()
    out.begin(100)
    const first = out.changed([need(S1, 1, 150)])
    out.answered(first.seq, [], true)
    const changed = [need(S1, 1, 150, { text: 'Stopped again' })]
    const lost = out.changed(changed)
    expect(lost.post).toEqual([{ ...rowCard(S1, false), line: 'Stopped again' }])
    out.answered(lost.seq, [S1], true)
    const again = out.changed(changed)
    expect(again.post).toEqual([{ ...rowCard(S1, true), line: 'Stopped again' }])
    out.answered(again.seq, [S1], true)
    expect(told(out.changed([]))).toEqual({ post: [], close: [S1], all: false })
  })

  // A host may hold it, its answer lost (a timeout, a lane error): the row never taken that no host clearly refused.
  it('posts a row again whose post was lost on the way, and closes it when it goes first', () => {
    const { out } = rowsOut()
    out.begin(100)
    const rows = [need(S1, 1, 150), need(S2, 2, 160)]
    const start = out.changed([])
    out.answered(start.seq, [], true)
    const lost = out.changed(rows)
    out.answered(lost.seq, [S1, S2], false, true)
    // S1 went before the next post: its close goes, and S2 is posted again, ringing at its first dial.
    const next = out.changed(rows.slice(1))
    expect(told(next)).toEqual({ post: [rowCard(S2, true)], close: [S1], all: false })
    // Lost once, a host may hold it still, though this one is refused.
    out.answered(next.seq, [S2], true)
    const again = out.changed(rows.slice(1))
    expect(told(again)).toEqual({ post: [rowCard(S2, true)], close: [], all: false })
    out.answered(again.seq, [], true)
    expect(told(out.changed(rows.slice(1)))).toEqual({ post: [], close: [], all: false })
  })

  it('posts again a row back to what a host took, when the change between was lost on the way', () => {
    const { out } = rowsOut()
    out.begin(100)
    const first = out.changed([need(S1, 1, 50)])
    out.answered(first.seq, [], true)
    const lost = out.changed([need(S1, 1, 50, { text: 'Stopped again' })])
    out.answered(lost.seq, [S1], false, true)
    expect(out.changed([need(S1, 1, 50)]).post).toEqual([rowCard(S1, false)])
  })

  it('closes a row whose newest post was refused while an older one of it had no answer yet', () => {
    const { out } = rowsOut()
    out.begin(100)
    const start = out.changed([])
    out.answered(start.seq, [], true)
    const older = out.changed([need(S1, 1, 150)])
    const newer = out.changed([need(S1, 1, 150, { text: 'Stopped again' })])
    out.answered(newer.seq, [S1], true)
    out.answered(older.seq, [S1], false, true)
    expect(told(out.changed([]))).toEqual({ post: [], close: [S1], all: false })
  })

  it('lets a late answer to an older post change nothing a newer post carried', () => {
    const { out } = rowsOut()
    out.begin(100)
    const first = out.changed([need(S1, 1, 150)])
    out.answered(first.seq, [], true)
    const one = out.changed([need(S1, 1, 150, { text: 'One' })])
    const two = out.changed([need(S1, 1, 150, { text: 'Two' })])
    out.answered(one.seq, [S1], true)
    expect(told(out.changed([need(S1, 1, 150, { text: 'Two' })]))).toEqual({ post: [], close: [], all: false })
    out.answered(two.seq, [], true)
    expect(told(out.changed([]))).toEqual({ post: [], close: [S1], all: false })
  })
})
