import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountMachine } from '../lib/accountDial.js'
import type { NoticePostCard } from './noticeFrames.js'
import { NoticePosts, type PostResult } from './noticePosts.js'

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

interface Ask {
  machineId: string; type: string; payload: Record<string, unknown>; timeoutMs: number
  answer(payload: Record<string, unknown>): void
  fail(error: unknown): void
}

function setup(hosts: readonly AccountMachine[] = [A, C], open: NoticePostCard[] = []) {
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
  return { posts, asks, logs, noDial, state, to, closes, post }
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
    await flush()
    expect(t.logs.slice(2)).toEqual(['[device] notice · post · error', '[device] notice · post · UNSUPPORTED'])

    t.posts.closed(ID)
    t.to(A.machineId, 'notice_close')[0].fail(new Error('E2EE_SESSION_GONE'))
    t.to(C.machineId, 'notice_close')[0].fail(new Error('E2EE_SESSION_GONE'))
    t.to(D.machineId, 'notice_close')[0].fail(`${D.name} is gone`)
    await flush()
    expect(t.logs.slice(4)).toEqual(['[device] notice · close · E2EE_SESSION_GONE', '[device] notice · close · error'])
    expect(t.logs.join('\n')).not.toMatch(new RegExp([ID, SELF, A.machineId, A.name, D.name, AGENT].join('|')))
  })
})
