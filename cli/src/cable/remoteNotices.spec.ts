import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NoticePost, NoticePostCard } from './noticeFrames.js'
import { REMOTE_ROW_ID, RemoteNotices, type RemoteCard, type RemoteChange } from './remoteNotices.js'

const M1 = 'machine-1'
const M2 = 'machine-2'
/** The wall clock at the fake monotonic zero: `at` is read from it, never from the monotonic clock. */
const WALL = 1_766_000_000_000
const PANE: NoticePostCard['agent'] = { id: '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c', name: 'api', engine: 'claude', pane: true }
const OUTSIDE: NoticePostCard['agent'] = { id: '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a', name: 'web', engine: 'codex', pane: false }
const OUTSIDE_2: NoticePostCard['agent'] = { id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', name: 'docs', pane: false }

/** [n] distinct card ids from [from]. */
const ids = (n: number, from = 0): string[] => Array.from({ length: n }, (_, k) => (from + k).toString(16).padStart(8, '0'))
const card = (id: string, over: Partial<NoticePostCard> = {}): NoticePostCard =>
  ({ id, kind: 'waiting', line: 'Waiting · Merge it?', sound: true, agent: PANE, ...over })
const post = (machineId: string, cards: NoticePostCard[], restored = false): NoticePost => ({ kind: 'post', machineId, restored, cards })
const shown = (over: Partial<RemoteCard>) => expect.objectContaining(over) as RemoteCard

/** `a0000000`, `a0000001`, … */
function counter(from = 0xa0000000): () => string {
  let next = from
  return () => (next++).toString(16)
}

/** The desk with fake dependencies; the fleet places [placed]'s agents on their machines, PANE on M1 unless it says. */
function desk(hex8 = counter(), placed: Record<string, string> = { [PANE.id]: M1 }) {
  const changes: RemoteChange[] = []
  const remote = new RemoteNotices({
    now: () => Date.now(),
    clock: () => WALL + Date.now(),
    hex8,
    machineOf: (agentId) => placed[agentId] ?? '',
    setTimer: (ms, run) => {
      const timer = setTimeout(run, ms)
      return { cancel: () => clearTimeout(timer) }
    },
    changed: (change) => { changes.push(change) },
  })
  const agentOf = (machineId: string, id: string): string | undefined =>
    remote.cards().find((each) => each.machineId === machineId && each.id === id)?.agentId
  return { remote, changes, agentOf }
}

describe('RemoteNotices', () => {
  beforeEach(() => { vi.useFakeTimers({ now: 0 }) })
  afterEach(() => { vi.useRealTimers() })

  it('rings a new card once, and a repeat or a replay never', () => {
    const { remote, changes } = desk()
    const rung: RemoteCard = {
      row: 'ra0000000', machineId: M1, id: '0000000a', kind: 'waiting', line: 'Waiting · Merge it?', agentId: PANE.id,
      agent: PANE, sound: true, at: WALL,
    }
    expect(remote.post(M1, post(M1, [card('0000000a')]))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(changes).toEqual([{ rang: [rung], shown: [], closed: [] }])

    // Posted again, then with its words changed, then replayed restored: refreshed on its own row, never rung.
    const edited = card('0000000a', { kind: 'plain', line: 'Merge it now?', full: 'Merge it now? It is green.', agent: { ...PANE, name: 'api-2' } })
    const refreshed: RemoteCard = { ...rung, kind: 'plain', line: 'Merge it now?', full: 'Merge it now? It is green.', agent: { ...PANE, name: 'api-2' } }
    vi.advanceTimersByTime(1_000)
    expect(remote.post(M1, post(M1, [card('0000000a')]))).toEqual({ taken: ['0000000a'], limited: [] })
    vi.advanceTimersByTime(1_000)
    expect(remote.post(M1, post(M1, [edited]))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(remote.post(M1, post(M1, [edited], true))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(changes.slice(1)).toEqual([
      { rang: [], shown: [rung], closed: [] },
      { rang: [], shown: [refreshed], closed: [] },
      { rang: [], shown: [refreshed], closed: [] },
    ])
    expect(remote.cards()).toEqual([refreshed])
    expect(remote.card('ra0000000')).toEqual(refreshed)
  })

  it('shows a restored card, or one that may not sound, with no ring', () => {
    const { remote, changes } = desk()
    expect(remote.post(M1, post(M1, [card('0000000a')], true))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(remote.post(M2, post(M2, [card('0000000b', { sound: false })]))).toEqual({ taken: ['0000000b'], limited: [] })
    expect(changes).toEqual([
      { rang: [], shown: [shown({ row: 'ra0000000', machineId: M1, id: '0000000a', sound: true })], closed: [] },
      { rang: [], shown: [shown({ row: 'ra0000001', machineId: M2, id: '0000000b', sound: false })], closed: [] },
    ])
  })

  it('refuses past forty cards as limited', () => {
    const { remote, changes } = desk()
    expect(remote.post(M1, post(M1, ids(40).map((id) => card(id))))).toEqual({ taken: ids(40), limited: [] })

    // A card it holds is refreshed, the forty-first is limited.
    expect(remote.post(M1, post(M1, [card('00000000'), card('000000ff')]))).toEqual({ taken: ['00000000'], limited: ['000000ff'] })
    expect(remote.held(M1)).toEqual(ids(40))
    expect(changes.at(-1)).toEqual({ rang: [], shown: [shown({ machineId: M1, id: '00000000' })], closed: [] })

    // Another machine has forty of its own.
    expect(remote.post(M2, post(M2, [card('000000ff')]))).toEqual({ taken: ['000000ff'], limited: [] })
    expect(remote.held(M2)).toEqual(['000000ff'])
  })

  // Two agents of one computer notifying in the same second both ring (the leader, 2026-12-18).
  it('takes a burst of five posts from a machine, each rung once, then one a second', () => {
    const { remote, changes } = desk()
    for (const id of ids(5)) expect(remote.post(M1, post(M1, [card(id)]))).toEqual({ taken: [id], limited: [] })
    expect(changes).toEqual(ids(5).map((id) => ({ rang: [shown({ machineId: M1, id })], shown: [], closed: [] })))

    // The sixth in the same second is limited, every card of it, one it holds too, and nothing changes.
    expect(remote.post(M1, post(M1, [card('00000000'), card('000000ff')]))).toEqual({ taken: [], limited: ['00000000', '000000ff'] })
    expect(changes).toHaveLength(5)
    // Another machine has a burst of its own.
    expect(remote.post(M2, post(M2, [card('000000ff')]))).toEqual({ taken: ['000000ff'], limited: [] })

    // One more a second on, and only one.
    vi.advanceTimersByTime(999)
    expect(remote.post(M1, post(M1, [card('000000ff')]))).toEqual({ taken: [], limited: ['000000ff'] })
    vi.advanceTimersByTime(1)
    expect(remote.post(M1, post(M1, [card('000000ff')]))).toEqual({ taken: ['000000ff'], limited: [] })
    expect(remote.post(M1, post(M1, [card('000000fe')]))).toEqual({ taken: [], limited: ['000000fe'] })
    expect(changes.at(-1)).toEqual({ rang: [shown({ machineId: M1, id: '000000ff' })], shown: [], closed: [] })
  })

  it('takes a restored post past the burst, bounded by forty cards', () => {
    const { remote } = desk()
    expect(remote.post(M1, post(M1, [card('00000000')]))).toEqual({ taken: ['00000000'], limited: [] })
    expect(remote.post(M1, post(M1, ids(40).map((id) => card(id)), true))).toEqual({ taken: ids(40), limited: [] })
    for (let n = 0; n < 5; n++) expect(remote.post(M1, post(M1, [card('000000ff')], true))).toEqual({ taken: [], limited: ['000000ff'] })

    // The restored posts did not count: four more of the burst are let through, and no fifth.
    for (let n = 0; n < 4; n++) expect(remote.post(M1, post(M1, [card('00000000')]))).toEqual({ taken: ['00000000'], limited: [] })
    expect(remote.post(M1, post(M1, [card('00000000')]))).toEqual({ taken: [], limited: ['00000000'] })
  })

  // A sync's answer that crossed the card's own post shows it first, restored: its own post rings it, once (final review).
  it('rings a card first shown restored at its own post, once', () => {
    const { remote, changes } = desk()
    remote.post(M1, post(M1, [card('0000000a')], true))
    expect(remote.post(M1, post(M1, [card('0000000a')]))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(remote.post(M1, post(M1, [card('0000000a')]))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(changes).toEqual([
      { rang: [], shown: [shown({ row: 'ra0000000', id: '0000000a' })], closed: [] },
      { rang: [shown({ row: 'ra0000000', id: '0000000a' })], shown: [], closed: [] },
      { rang: [], shown: [shown({ row: 'ra0000000', id: '0000000a' })], closed: [] },
    ])
  })

  it('never shows a restored card closed since', () => {
    const { remote, changes } = desk()
    expect(remote.close(M1, ['0000000a'])).toBe(0)
    expect(changes).toEqual([])

    // A sync's answer that still lists it, after the close came: not shown, while the rest of it is.
    vi.advanceTimersByTime(59_999)
    expect(remote.post(M1, post(M1, [card('0000000a'), card('0000000b')], true))).toEqual({ taken: ['0000000b'], limited: [] })
    expect(remote.held(M1)).toEqual(['0000000b'])

    // A minute on, it would be.
    vi.advanceTimersByTime(1)
    expect(remote.post(M1, post(M1, [card('0000000a')], true))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(remote.held(M1)).toEqual(['0000000b', '0000000a'])

    // One the person cleared here is not brought back by a sync's answer that crossed its ✕.
    remote.done(remote.cards()[0].row)
    expect(remote.post(M1, post(M1, [card('0000000b')], true))).toEqual({ taken: [], limited: [] })
    expect(remote.held(M1)).toEqual(['0000000a'])
  })

  it('shows a card posted anew after its close, and restored again once its agent is found', () => {
    const { remote, changes } = desk()
    remote.close(M1, ['0000000a'])
    expect(remote.post(M1, post(M1, [card('0000000a')]))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(changes).toEqual([{ rang: [shown({ id: '0000000a' })], shown: [], closed: [] }])

    // Its agent left on its computer, then was found (the leader's Q8): the close of a card it held is not remembered.
    expect(remote.close(M1, ['0000000a'])).toBe(1)
    expect(remote.post(M1, post(M1, [card('0000000a')], true))).toEqual({ taken: ['0000000a'], limited: [] })
    expect(changes.at(-1)).toEqual({ rang: [], shown: [shown({ id: '0000000a' })], closed: [] })
  })

  it('remembers the newest forty closes of a machine', () => {
    const { remote } = desk()
    remote.close(M1, ids(40))
    remote.close(M1, ['000000ff'])
    expect(remote.post(M1, post(M1, [card('00000000'), card('00000001'), card('000000ff')], true)))
      .toEqual({ taken: ['00000000'], limited: [] })
  })

  it('closes only the sender\'s own cards', () => {
    const { remote, changes } = desk()
    remote.post(M1, post(M1, [card('0000000a')]))
    expect(remote.close(M2, ['0000000a'])).toBe(0)
    expect(remote.held(M1)).toEqual(['0000000a'])
    expect(changes).toHaveLength(1)

    expect(remote.close(M1, ['0000000a', '0000000b'])).toBe(1)
    expect(changes.at(-1)).toEqual({ rang: [], shown: [], closed: [shown({ row: 'ra0000000', machineId: M1, id: '0000000a' })] })
    expect(remote.cards()).toEqual([])
    expect(remote.card('ra0000000')).toBeUndefined()
  })

  it('drops a row the person cleared at once, and gives its card back', () => {
    const { remote, changes } = desk()
    remote.post(M1, post(M1, [card('0000000a')]))
    expect(remote.done('ra0000000')).toEqual(shown({ row: 'ra0000000', machineId: M1, id: '0000000a' }))
    expect(changes.at(-1)).toEqual({ rang: [], shown: [], closed: [shown({ row: 'ra0000000' })] })
    expect(remote.held(M1)).toEqual([])
    // Another dial's ✕ on the same row, a moment later.
    expect(remote.done('ra0000000')).toBeUndefined()
    expect(changes).toHaveLength(2)
  })

  it('names the ids it holds from a machine', () => {
    const { remote } = desk()
    expect(remote.held(M1)).toEqual([])
    remote.post(M1, post(M1, [card('0000000a'), card('0000000b')]))
    remote.post(M2, post(M2, [card('0000000c')]))
    expect(remote.held(M1)).toEqual(['0000000a', '0000000b'])
    expect(remote.held(M2)).toEqual(['0000000c'])
    remote.close(M1, ['0000000a'])
    expect(remote.held(M1)).toEqual(['0000000b'])
  })

  it('closes a lost machine\'s cards after 60 s with no ring, unless it is back', () => {
    const { remote, changes } = desk()
    remote.post(M1, post(M1, [card('0000000a'), card('0000000b')]))
    remote.post(M2, post(M2, [card('0000000c')]))
    remote.lost(M1)
    vi.advanceTimersByTime(30_000)
    // The list says so too: the loss still counts from its first word, on its one timer.
    remote.lost(M1)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(29_999)
    expect(changes).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(changes.at(-1)).toEqual({
      rang: [], shown: [], closed: [shown({ machineId: M1, id: '0000000a' }), shown({ machineId: M1, id: '0000000b' })],
    })
    expect(remote.held(M1)).toEqual([])
    expect(remote.held(M2)).toEqual(['0000000c'])

    // Back, it posts them again restored: shown, with no second ring (the PO's note 3).
    expect(remote.post(M1, post(M1, [card('0000000a'), card('0000000b')], true))).toEqual({ taken: ['0000000a', '0000000b'], limited: [] })
    expect(changes.at(-1)).toEqual({ rang: [], shown: [shown({ id: '0000000a' }), shown({ id: '0000000b' })], closed: [] })

    // Back within the minute, by its lane or by a post of its own: its cards stay.
    remote.lost(M2)
    vi.advanceTimersByTime(30_000)
    remote.back(M2)
    vi.advanceTimersByTime(60_000)
    remote.lost(M2)
    vi.advanceTimersByTime(30_000)
    remote.post(M2, post(M2, [card('0000000d')]))
    vi.advanceTimersByTime(60_000)
    expect(remote.held(M2)).toEqual(['0000000c', '0000000d'])
    expect(vi.getTimerCount()).toBe(0)

    // A machine with no cards here has nothing to close.
    remote.lost('machine-3')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps two machines\' same card id apart', () => {
    const { remote, changes } = desk()
    remote.post(M1, post(M1, [card('0000000a')]))
    remote.post(M2, post(M2, [card('0000000a')]))
    expect(changes).toEqual([
      { rang: [shown({ row: 'ra0000000', machineId: M1, id: '0000000a' })], shown: [], closed: [] },
      { rang: [shown({ row: 'ra0000001', machineId: M2, id: '0000000a' })], shown: [], closed: [] },
    ])
    expect(remote.close(M1, ['0000000a'])).toBe(1)
    expect(remote.held(M2)).toEqual(['0000000a'])
    expect(remote.card('ra0000001')).toEqual(shown({ machineId: M2, id: '0000000a' }))

    // A close remembered for one machine hides nothing of another's.
    remote.close(M1, ['0000000b'])
    expect(remote.post(M2, post(M2, [card('0000000b')], true))).toEqual({ taken: ['0000000b'], limited: [] })
  })

  it('hangs a pane agent\'s card on that agent, and an outside agent\'s on an id of its own', () => {
    const { remote, agentOf } = desk()
    remote.post(M1, post(M1, [card('0000000a'), card('0000000b', { agent: OUTSIDE }), card('0000000c', { agent: OUTSIDE })]))
    remote.post(M2, post(M2, [card('0000000d', { agent: OUTSIDE })]))
    expect(agentOf(M1, '0000000a')).toBe(PANE.id)
    const outside = agentOf(M1, '0000000b')
    expect(outside).toMatch(/^n[0-9a-f]{8}$/)
    expect(agentOf(M1, '0000000c')).toBe(outside)
    // The same agent id from another machine is another agent here.
    expect(agentOf(M2, '0000000d')).toMatch(/^n[0-9a-f]{8}$/)
    expect(agentOf(M2, '0000000d')).not.toBe(outside)

    // Its id is kept while it has cards here, and minted again after its last one went.
    remote.close(M1, ['0000000b'])
    vi.advanceTimersByTime(1_000)
    remote.post(M1, post(M1, [card('0000000e', { agent: OUTSIDE })]))
    expect(agentOf(M1, '0000000e')).toBe(outside)
    remote.close(M1, ['0000000c', '0000000e'])
    vi.advanceTimersByTime(1_000)
    remote.post(M1, post(M1, [card('0000000f', { agent: OUTSIDE })]))
    expect(agentOf(M1, '0000000f')).toMatch(/^n[0-9a-f]{8}$/)
    expect(agentOf(M1, '0000000f')).not.toBe(outside)
  })

  // Only the sending machine's own pane agent: a card naming another computer's, or one the fleet has not placed, never
  // hangs on that agent here (final review).
  it('hangs a pane agent\'s card on it only when the fleet places it on the sending machine', () => {
    const NOWHERE: NoticePostCard['agent'] = { ...OUTSIDE_2, pane: true }
    const { remote, agentOf } = desk(counter(), { [PANE.id]: M2 })
    remote.post(M1, post(M1, [card('0000000a'), card('0000000b'), card('0000000c', { agent: NOWHERE })]))
    remote.post(M2, post(M2, [card('0000000a')]))
    expect(agentOf(M2, '0000000a')).toBe(PANE.id)
    // On M1 it is an agent outside a pane: an id of its own, shared by its cards.
    const elsewhere = agentOf(M1, '0000000a')
    expect(elsewhere).toMatch(/^n[0-9a-f]{8}$/)
    expect(agentOf(M1, '0000000b')).toBe(elsewhere)
    expect(agentOf(M1, '0000000c')).toMatch(/^n[0-9a-f]{8}$/)
    expect(agentOf(M1, '0000000c')).not.toBe(elsewhere)
  })

  it('mints row and agent ids no other card has', () => {
    // Every other draw is the same, so a row and an agent id each draw one taken already.
    const fresh = counter(0xb0000000)
    let draws = 0
    const { remote } = desk(() => draws++ % 2 === 0 ? '00000001' : fresh())
    remote.post(M1, post(M1, [card('0000000a'), card('0000000b'), card('0000000c', { agent: OUTSIDE }), card('0000000d', { agent: OUTSIDE_2 })]))
    const cards = remote.cards()
    expect(cards.map(({ row }) => row).every((row) => REMOTE_ROW_ID.test(row))).toBe(true)
    expect(new Set(cards.map(({ row }) => row)).size).toBe(4)
    expect(cards[2].agentId).not.toBe(cards[3].agentId)
  })

  it('keeps no timer once stopped', () => {
    const { remote, changes } = desk()
    remote.post(M1, post(M1, [card('0000000a')]))
    remote.post(M2, post(M2, [card('0000000b')]))
    remote.lost(M1)
    remote.lost(M2)
    expect(vi.getTimerCount()).toBe(2)
    remote.stop()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(changes).toHaveLength(2)
  })
})
