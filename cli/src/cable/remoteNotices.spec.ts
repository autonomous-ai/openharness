import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MenuOpt } from './limitMenu.js'
import type { NoticePost, NoticePostCard, NoticeRowCard } from './noticeFrames.js'
import {
  REMOTE_ROW_ID, REMOTE_ROWS_MAX, RemoteNotices, type RemoteCard, type RemoteChange, type RemoteRow, type RemoteRowChange,
} from './remoteNotices.js'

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
const post = (machineId: string, cards: NoticePostCard[], restored = false): NoticePost => ({ kind: 'post', machineId, restored, cards, rows: [] })
const shown = (over: Partial<RemoteCard>) => expect.objectContaining(over) as RemoteCard

/** [n] distinct stopped rows' ids from [from]. */
const rowIds = (n: number, from = 0): string[] => ids(n, from).map((id) => `s${id}`)
/** One of the sending computer's own rows as its post carries it (noticeFrames.ts): a stopped turn unless it says. */
const rowCard = (id: string, over: Partial<NoticeRowCard> = {}): NoticeRowCard =>
  ({ id, kind: 'stopped', line: 'Stopped · Interrupted', where: 'Harness', act: '', sound: true, agent: PANE, ...over })
const rowPost = (machineId: string, rows: NoticeRowCard[], opts: { restored?: boolean; all?: true } = {}): NoticePost =>
  ({ kind: 'post', machineId, restored: opts.restored ?? false, cards: [], rows, ...(opts.all && { all: opts.all }) })
const held = (over: Partial<RemoteRow>) => expect.objectContaining(over) as RemoteRow
const OPTS: MenuOpt[] = [{ key: 'stop', label: 'Stop' }, { key: 'wait', label: 'Wait' }, { key: 'upgrade', label: 'Upgrade' }]

/** `a0000000`, `a0000001`, … */
function counter(from = 0xa0000000): () => string {
  let next = from
  return () => (next++).toString(16)
}

/** The desk with fake dependencies; the fleet places [placed]'s agents on their machines, PANE on M1 unless it says. */
function desk(hex8 = counter(), placed: Record<string, string> = { [PANE.id]: M1 }) {
  const changes: RemoteChange[] = []
  const rowChanges: RemoteRowChange[] = []
  const lost: string[] = []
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
    rowsChanged: (change) => { rowChanges.push(change) },
    lost: (machineId) => { lost.push(machineId) },
  })
  const agentOf = (machineId: string, id: string): string | undefined =>
    remote.cards().find((each) => each.machineId === machineId && each.id === id)?.agentId
  const rowAgentOf = (machineId: string, id: string): string | undefined =>
    remote.remoteRows().find((each) => each.machineId === machineId && each.id === id)?.agentId
  return { remote, changes, rowChanges, lost, agentOf, rowAgentOf }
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

  // The word `restored` is the sender's: it must not let one computer have this one redraw as fast as it posts.
  it('takes forty restored posts at once, then one a second, apart from the burst of new ones and from a sync\'s answer', () => {
    const { remote } = desk()
    const again = () => remote.post(M1, post(M1, [card('0000000a')], true))
    for (let n = 0; n < 40; n++) expect(again()).toEqual({ taken: ['0000000a'], limited: [] })
    expect(again()).toEqual({ taken: [], limited: ['0000000a'] })
    expect(remote.post(M1, { ...rowPost(M1, [rowCard('s0000001')], { restored: true }) })).toEqual({ taken: [], limited: ['s0000001'] })
    expect(remote.post(M1, post(M1, [card('0000000b')]))).toEqual({ taken: ['0000000b'], limited: [] })
    remote.synced(M1, { post: post(M1, [card('0000000c')], true), gone: [], goneRows: [] }, 1)
    expect(remote.held(M1)).toEqual(['0000000a', '0000000b', '0000000c'])
    vi.advanceTimersByTime(1_000)
    expect(again()).toEqual({ taken: ['0000000a'], limited: [] })
    expect(again()).toEqual({ taken: [], limited: ['0000000a'] })
  })

  it('closes at once, with no ring, the cards and rows of each computer that left the account, and no other\'s', () => {
    const { remote, changes, rowChanges, lost } = desk()
    for (const machineId of [M1, M2]) {
      remote.post(machineId, post(machineId, [card('0000000a')]))
      remote.post(machineId, rowPost(machineId, [rowCard('s0000001')]))
    }
    changes.length = rowChanges.length = 0
    remote.lost(M1)
    remote.keep((machineId) => machineId === M2)
    expect([remote.held(M1), remote.heldRows(M1)]).toEqual([[], []])
    expect([remote.held(M2), remote.heldRows(M2)]).toEqual([['0000000a'], ['s0000001']])
    expect(changes).toEqual([{ rang: [], shown: [], closed: [expect.objectContaining({ machineId: M1 })] }])
    expect(rowChanges).toEqual([{ added: [], rang: [], changed: [], closed: [expect.objectContaining({ machineId: M1 })], here: true }])
    expect(lost).toEqual([M1])
    // Its minute of loss went with it.
    vi.advanceTimersByTime(60_000)
    remote.keep(() => true)
    expect(lost).toEqual([M1])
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
    const { remote, changes, lost } = desk()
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

    // Back, it posts them again restored: shown, with no second ring.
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
    expect(lost).toEqual([M1])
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

// #5683: a linked computer's own Needs you rows, kept beside its cards under limits of their own
// (docs/plans/2026-12-18-remote-needs-rows-design.md, On A).
describe('RemoteNotices rows', () => {
  beforeEach(() => { vi.useFakeTimers({ now: 0 }) })
  afterEach(() => { vi.useRealTimers() })

  const S1: RemoteRow = {
    row: 'ra0000000', machineId: M1, id: 's00000001', kind: 'stopped', line: 'Stopped · Interrupted', where: 'Harness', act: '',
    agentId: PANE.id, agent: PANE, sound: true, at: WALL, made: 0,
  }

  it('shows each new row on a row id of its own, rung when it sounds and is not restored', () => {
    const { remote, changes, rowChanges } = desk()
    expect(remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('w00000001', { kind: 'wait', line: 'Waiting · Merge it?', sound: false })])))
      .toEqual({ taken: ['s00000001', 'w00000001'], limited: [] })
    const w1: RemoteRow = { ...S1, row: 'ra0000001', id: 'w00000001', kind: 'wait', line: 'Waiting · Merge it?', sound: false }
    expect(rowChanges).toEqual([{ added: [S1, w1], rang: [S1], changed: [], closed: [] }])
    expect(remote.remoteRows()).toEqual([S1, w1])
    expect(remote.remoteRow('ra0000001')).toEqual(w1)
    expect(remote.remoteRow('ra0000002')).toBeUndefined()
    expect(remote.heldRows(M1)).toEqual(['s00000001', 'w00000001'])
    // Rows are not cards.
    expect(changes).toEqual([])
    expect(remote.cards()).toEqual([])
    expect(remote.held(M1)).toEqual([])
    expect(remote.card('ra0000000')).toBeUndefined()

    // A restored row is shown and never rung.
    expect(remote.post(M2, rowPost(M2, [rowCard('s00000001')], { restored: true }))).toEqual({ taken: ['s00000001'], limited: [] })
    expect(rowChanges.at(-1)).toEqual({ added: [held({ row: 'ra0000002', machineId: M2, id: 's00000001' })], rang: [], changed: [], closed: [] })
    // Nor was it made now: a quota stop's card after it is another turn's (devices.ts remoteQuotaNew).
    expect(remote.remoteRow('ra0000002')).not.toHaveProperty('made')
  })

  // A post of every row brings those made any time before it, as a sync does (#5714): one that sounds is new.
  it('knows when a row was made only from a post of what changed, or one of every row it sounds in', () => {
    const { remote } = desk()
    remote.post(M1, rowPost(M1, [rowCard('u00000001', { kind: 'quota', sound: false }), rowCard('u00000002', { kind: 'quota' })], { all: true }))
    remote.post(M1, rowPost(M1, [rowCard('u00000003', { kind: 'quota', sound: false })]))
    expect(remote.remoteRows().map(({ id, made }) => [id, made])).toEqual([['u00000001', undefined], ['u00000002', 0], ['u00000003', 0]])
  })

  // Review Focus 1: the lane asks again after E2EE_SESSION_GONE (fleet.ts laneAsk), so one post can come twice.
  it('refreshes a row posted again in place, and never rings it while held', () => {
    const { remote, rowChanges } = desk()
    remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
    vi.advanceTimersByTime(1_000)
    expect(remote.post(M1, rowPost(M1, [rowCard('s00000001')]))).toEqual({ taken: ['s00000001'], limited: [] })
    // Its line and agent changed under its id: its row, agent and first showing stay.
    const edited = rowCard('s00000001', { line: 'Stopped · Out of credit', agent: { ...PANE, name: 'api-2' } })
    expect(remote.post(M1, rowPost(M1, [edited]))).toEqual({ taken: ['s00000001'], limited: [] })
    const fresh: RemoteRow = { ...S1, line: 'Stopped · Out of credit', agent: { ...PANE, name: 'api-2' } }
    expect(remote.post(M1, rowPost(M1, [edited], { restored: true }))).toEqual({ taken: ['s00000001'], limited: [] })
    expect(rowChanges).toEqual([
      { added: [S1], rang: [S1], changed: [], closed: [] },
      { added: [], rang: [], changed: [S1], closed: [] },
      { added: [], rang: [], changed: [fresh], closed: [] },
      { added: [], rang: [], changed: [fresh], closed: [] },
    ])
    expect(remote.remoteRows()).toEqual([fresh])

  })

  // Its computer posts with its sound only a row it made while it knew of a dial here, and a sync's answer takes another way
  // here: the one that overtook that post must not silence it (the review, 2026-12-19).
  it('rings a row a sync\'s answer showed first at its own post with a sound, once', () => {
    const { remote, rowChanges } = desk()
    remote.synced(M1, { post: rowPost(M1, [rowCard('u00000001', { kind: 'quota' })], { restored: true }), gone: [], goneRows: [] }, 0)
    expect(rowChanges.at(-1)).toMatchObject({ added: [{ id: 'u00000001' }], rang: [] })
    vi.advanceTimersByTime(50)
    // A quiet post of it says nothing new, and it rings on the row it has here.
    remote.post(M1, rowPost(M1, [rowCard('u00000001', { kind: 'quota', sound: false })]))
    expect(rowChanges.at(-1)!.rang).toEqual([])
    remote.post(M1, rowPost(M1, [rowCard('u00000001', { kind: 'quota' })]))
    // Made now for all this host knows: its turn's card is this stop's (devices.ts endNew).
    const rung = held({ row: 'ra0000000', id: 'u00000001', made: 50 })
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [rung], changed: [rung], closed: [] })
    remote.post(M1, rowPost(M1, [rowCard('u00000001', { kind: 'quota' })]))
    expect(rowChanges.at(-1)!.rang).toEqual([])
  })

  // A post whose answer was lost goes again: the host may have rung it, then lost its computer a minute.
  it('never rings a row again that went with its machine\'s loss or a ✕ here, until that machine closed it', () => {
    const { remote, rowChanges } = desk()
    const again = () => {
      remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
      expect(rowChanges.at(-1)).toMatchObject({ added: [{ id: 's00000001' }] })
      return rowChanges.at(-1)!.rang.length
    }
    const lose = () => { remote.lost(M1); vi.advanceTimersByTime(60_000) }
    expect(again()).toBe(1)
    lose()
    expect(again()).toBe(0)
    remote.remoteRowDone(remote.remoteRows()[0].row)
    expect(again()).toBe(0)
    lose()
    remote.close(M1, ['s00000001'])
    expect(again()).toBe(1)
    lose()
    remote.post(M1, rowPost(M1, [], { all: true }))
    expect(again()).toBe(1)
  })

  // Sent before its need ended and late on its way: that computer's close, or its post of every row, comes after it.
  it('rings a row a sync\'s answer said is gone no second time at a late copy of its post, until that machine closed it', () => {
    const { remote, rowChanges } = desk()
    const again = () => {
      remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
      return rowChanges.at(-1)!.rang.length
    }
    expect(again()).toBe(1)
    remote.synced(M1, { post: rowPost(M1, [], { restored: true }), gone: [], goneRows: ['s00000001'] }, 1)
    expect(remote.remoteRows()).toEqual([])
    expect(again()).toBe(0)
    remote.post(M1, rowPost(M1, [], { all: true }))
    expect(again()).toBe(1)
  })

  // Its computer sounds it once its quota row went with no answer to say that one rang.
  it('never rings a menu in the place of a quota row that rang, held still or closed', () => {
    const menu = rowCard('q00000001', { kind: 'menu', line: 'Usage limit', act: 'm', opts: OPTS, pick: true, replaces: 'u00000001' })
    for (const gone of [undefined, 'close', 'all'] as const) {
      const { remote, rowChanges } = desk()
      remote.post(M1, rowPost(M1, [rowCard('u00000001', { kind: 'quota' })]))
      if (gone === 'close') remote.close(M1, ['u00000001'])
      remote.post(M1, rowPost(M1, [menu], { ...(gone === 'all' && { all: true }) }))
      expect(rowChanges.at(-1)).toMatchObject({ added: [{ id: 'q00000001' }], rang: [] })
    }
    // One whose quota row rang none rings, once for both.
    const { remote, rowChanges } = desk()
    remote.post(M1, rowPost(M1, [menu]))
    remote.post(M1, rowPost(M1, [menu, rowCard('u00000001', { kind: 'quota' })]))
    expect(rowChanges.map(({ rang }) => rang.map(({ id }) => id))).toEqual([['q00000001'], []])
  })

  it('remembers the newest eighty rows it rang of a machine', () => {
    const { remote, rowChanges } = desk()
    const lose = () => { remote.lost(M1); vi.advanceTimersByTime(60_000) }
    for (const from of [0, 40, 80]) {
      remote.post(M1, rowPost(M1, rowIds(from === 80 ? 1 : 40, from).map((id) => rowCard(id))))
      lose()
    }
    remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('s00000000')]))
    expect(rowChanges.at(-1)!.rang).toEqual([held({ id: 's00000000' })])
  })

  it('rings a row closed, then posted again with its sound, again on a new row id', () => {
    const { remote, rowChanges } = desk()
    remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
    expect(remote.close(M1, ['s00000001'])).toBe(1)
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [], closed: [S1] })
    expect(remote.remoteRows()).toEqual([])
    expect(remote.remoteRow('ra0000000')).toBeUndefined()
    expect(remote.heldRows(M1)).toEqual([])
    remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
    const again = { ...S1, row: 'ra0000001' }
    expect(rowChanges.at(-1)).toEqual({ added: [again], rang: [again], changed: [], closed: [] })
  })

  // Asked again within the minute, a prompt has the same row id: its new post lost, only a sync tells it.
  it('shows a row a sync\'s answer brings that was closed before the sync was asked', () => {
    const { remote } = desk()
    remote.post(M1, rowPost(M1, [rowCard('q00000001', { kind: 'question' }), rowCard('s00000002')]))
    remote.close(M1, ['q00000001'])
    remote.remoteRowDone(remote.remoteRows()[0].row)
    vi.advanceTimersByTime(1)
    const post = rowPost(M1, [rowCard('q00000001', { kind: 'question' }), rowCard('s00000002')], { restored: true })
    remote.synced(M1, { post, gone: [], goneRows: [] }, Date.now())
    expect(remote.heldRows(M1)).toEqual(['q00000001', 's00000002'])
  })

  // It left its computer before or after what landed here since, which nothing tells; that computer names every row in a post
  // after each sync (noticePosts.ts RowsOut.synced).
  it.each<[string, (remote: RemoteNotices) => void, string[]]>([
    ['a post of rows', (remote) => remote.post(M1, rowPost(M1, [rowCard('s00000002', { line: 'New words' })])), ['s00000001', 's00000002']],
    ['a post of every row', (remote) => remote.post(M1, rowPost(M1, [], { all: true })), []],
    ['a close of a row', (remote) => remote.close(M1, ['s00000001']), ['s00000002']],
    ['a ✕ on a row here', (remote) => remote.remoteRowDone('ra0000001'), ['s00000002']],
  ])('takes a sync\'s answer for the cards alone once %s landed since it was asked', (_, landed, left) => {
    const { remote } = desk()
    remote.post(M1, post(M1, [card('0000000a')]))
    remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('s00000002')]))
    vi.advanceTimersByTime(1_000)
    const asked = Date.now()
    vi.advanceTimersByTime(10)
    landed(remote)
    const rows = remote.remoteRows()
    const answer = { ...rowPost(M1, [rowCard('s00000001'), rowCard('s00000003')], { restored: true }), cards: [card('0000000b')] }
    remote.synced(M1, { post: answer, gone: ['0000000a'], goneRows: ['s00000002'] }, asked)
    expect([remote.heldRows(M1), remote.held(M1)]).toEqual([left, ['0000000b']])
    expect(remote.remoteRows()).toEqual(rows)
    // Another computer's, or a post of cards alone, crosses none of its rows.
    vi.advanceTimersByTime(1_000)
    const next = Date.now()
    remote.post(M1, post(M1, [card('0000000c')]))
    remote.post(M2, rowPost(M2, [rowCard('s00000001')]))
    remote.close(M1, ['0000000c'])
    remote.synced(M1, { post: answer, gone: [], goneRows: ['s00000002'] }, next)
    expect(remote.heldRows(M1).sort()).toEqual(['s00000001', 's00000003'])
  })

  it('refuses a forty-first row of a machine as limited, its cards apart', () => {
    const { remote } = desk()
    expect(REMOTE_ROWS_MAX).toBe(40)
    expect(remote.post(M1, rowPost(M1, rowIds(40).map((id) => rowCard(id))))).toEqual({ taken: rowIds(40), limited: [] })
    expect(remote.post(M1, rowPost(M1, [rowCard('s00000000'), rowCard('s000000ff')]))).toEqual({ taken: ['s00000000'], limited: ['s000000ff'] })
    expect(remote.heldRows(M1)).toEqual(rowIds(40))
    // Its forty cards are its own, and another machine has forty rows of its own.
    expect(remote.post(M1, post(M1, ids(40).map((id) => card(id))))).toEqual({ taken: ids(40), limited: [] })
    expect(remote.post(M2, rowPost(M2, [rowCard('s000000ff')]))).toEqual({ taken: ['s000000ff'], limited: [] })
  })

  // A burst of rows never makes a notify card limited, nor the reverse (the design, On A 1).
  it('takes a burst of five row posts apart from the cards\', then one a second', () => {
    const { remote } = desk()
    for (const id of rowIds(5)) expect(remote.post(M1, rowPost(M1, [rowCard(id)]))).toEqual({ taken: [id], limited: [] })
    expect(remote.post(M1, rowPost(M1, [rowCard('s00000000'), rowCard('s000000ff')]))).toEqual({ taken: [], limited: ['s00000000', 's000000ff'] })
    expect(remote.post(M1, post(M1, [card('0000000a')]))).toEqual({ taken: ['0000000a'], limited: [] })
    // Restored posts aside.
    expect(remote.post(M1, rowPost(M1, [rowCard('s000000fe')], { restored: true }))).toEqual({ taken: ['s000000fe'], limited: [] })
    vi.advanceTimersByTime(999)
    expect(remote.post(M1, rowPost(M1, [rowCard('s000000ff')]))).toEqual({ taken: [], limited: ['s000000ff'] })
    vi.advanceTimersByTime(1)
    expect(remote.post(M1, rowPost(M1, [rowCard('s000000ff')]))).toEqual({ taken: ['s000000ff'], limited: [] })
    expect(remote.post(M1, rowPost(M1, [rowCard('s000000fd')]))).toEqual({ taken: [], limited: ['s000000fd'] })

    // The reverse: five card posts leave the rows' burst whole.
    const other = desk()
    for (const id of ids(5)) other.remote.post(M2, post(M2, [card(id)]))
    expect(other.remote.post(M2, post(M2, [card('000000ff')]))).toEqual({ taken: [], limited: ['000000ff'] })
    for (const id of rowIds(5)) expect(other.remote.post(M2, rowPost(M2, [rowCard(id)]))).toEqual({ taken: [id], limited: [] })
  })

  // #5326: the usage-limit menu takes its quota row's place on a dial that picks.
  it('resolves a menu\'s replaces to its quota row\'s id here once the whole post is applied', () => {
    const { remote } = desk()
    const menu = rowCard('q00000001', { kind: 'menu', line: 'Usage limit · resets 3:50pm', act: 'm', opts: OPTS, pick: true, replaces: 'u00000001' })
    const quota = rowCard('u00000001', { kind: 'quota', line: 'Usage limit · resets 3:50pm', act: 'v', pick: false })
    expect(remote.post(M1, rowPost(M1, [menu, quota]))).toEqual({ taken: ['q00000001', 'u00000001'], limited: [] })
    expect(remote.remoteRow('ra0000000')).toEqual({
      ...S1, id: 'q00000001', kind: 'menu', line: 'Usage limit · resets 3:50pm', act: 'm', opts: OPTS, pick: true, replaces: 'ra0000001',
    })
    expect(remote.remoteRow('ra0000001')).toEqual(held({ id: 'u00000001', act: 'v', pick: false }))
    expect(remote.remoteRow('ra0000001')).not.toHaveProperty('replaces')

    // With its quota row not held here, it has none.
    remote.post(M2, rowPost(M2, [menu]))
    expect(remote.remoteRow('ra0000002')).toEqual(held({ machineId: M2, id: 'q00000001' }))
    expect(remote.remoteRow('ra0000002')).not.toHaveProperty('replaces')
  })

  // The leader's answer 3, Review Focus 6: a computer that started again names every row it holds.
  it('closes the sender\'s rows an all post does not name, with no ring, and keeps the rest in place', () => {
    const { remote, rowChanges, changes } = desk()
    remote.post(M1, post(M1, [card('0000000a')]))
    remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('s00000002'), rowCard('w00000001', { kind: 'wait' })]))
    remote.post(M2, rowPost(M2, [rowCard('s00000002')]))
    const [s1, s2, w1] = remote.remoteRows()
    const all = rowPost(M1, [rowCard('s00000001')], { all: true })
    expect(remote.post(M1, all)).toEqual({ taken: ['s00000001'], limited: [] })
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [s1], closed: [s2, w1] })
    expect(remote.heldRows(M1)).toEqual(['s00000001'])
    // B's cards stay, and another machine's rows.
    expect(remote.held(M1)).toEqual(['0000000a'])
    expect(changes).toHaveLength(1)
    expect(remote.heldRows(M2)).toEqual(['s00000002'])

    // The same all post again leaves what the first left, with no ring.
    vi.advanceTimersByTime(1_000)
    expect(remote.post(M1, all)).toEqual({ taken: ['s00000001'], limited: [] })
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [s1], closed: [] })

    // With no row left on B, all of B's rows close.
    expect(remote.post(M1, rowPost(M1, [], { all: true }))).toEqual({ taken: [], limited: [] })
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [], closed: [s1] })
    expect(remote.heldRows(M1)).toEqual([])
    // And again, with none held, nothing is told.
    const told = rowChanges.length
    expect(remote.post(M1, rowPost(M1, [], { all: true }))).toEqual({ taken: [], limited: [] })
    expect(rowChanges).toHaveLength(told)
  })

  // The forty are read after what is gone went, or what took its place would be refused.
  it('closes what a sync\'s answer says is gone before it shows what it brings, cards and rows alike', () => {
    const { remote, changes, rowChanges } = desk()
    remote.post(M1, post(M1, ids(40).map((id) => card(id))))
    remote.post(M1, rowPost(M1, rowIds(40).map((id) => rowCard(id))))
    remote.synced(M1, {
      post: { ...rowPost(M1, [rowCard('s000000ff')], { restored: true }), cards: [card('000000ff')] }, gone: ['00000000'], goneRows: ['s00000000'],
    }, 1)
    expect(remote.held(M1)).toEqual([...ids(39, 1), '000000ff'])
    expect(remote.heldRows(M1)).toEqual([...rowIds(39, 1), 's000000ff'])
    expect(changes.slice(-2)).toEqual([
      { rang: [], shown: [], closed: [shown({ id: '00000000' })] }, { rang: [], shown: [shown({ id: '000000ff' })], closed: [] },
    ])
    expect(rowChanges.slice(-2)).toEqual([
      { added: [], rang: [], changed: [], closed: [held({ id: 's00000000' })] }, { added: [held({ id: 's000000ff' })], rang: [], changed: [], closed: [] },
    ])
  })

  // Closing costs nothing: the all is applied before the burst is read.
  it('closes the sender\'s other rows with an all post past the burst, its own rows limited', () => {
    const { remote, rowChanges } = desk()
    remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('s00000002')]))
    for (let n = 0; n < 4; n++) remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
    const [s1, s2] = remote.remoteRows()
    expect(remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('s00000003')], { all: true })))
      .toEqual({ taken: [], limited: ['s00000001', 's00000003'] })
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [], closed: [s2] })
    expect(remote.remoteRows()).toEqual([s1])
  })

  it('closes a lost machine\'s rows with its cards after 60 s with no ring, unless it is back', () => {
    const { remote, changes, rowChanges } = desk()
    remote.post(M1, post(M1, [card('0000000a')]))
    remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('s00000002')]))
    // A machine with rows alone here is lost too.
    remote.post(M2, rowPost(M2, [rowCard('s00000003')]))
    remote.lost(M1)
    remote.lost(M2)
    vi.advanceTimersByTime(30_000)
    remote.back(M2)
    vi.advanceTimersByTime(30_000)
    expect(changes.at(-1)).toEqual({ rang: [], shown: [], closed: [shown({ machineId: M1, id: '0000000a' })] })
    expect(rowChanges.at(-1)).toEqual({
      added: [], rang: [], changed: [], closed: [held({ machineId: M1, id: 's00000001' }), held({ machineId: M1, id: 's00000002' })], here: true,
    })
    expect(remote.heldRows(M1)).toEqual([])
    expect(remote.heldRows(M2)).toEqual(['s00000003'])

    // Not remembered as closes: back, it posts them again restored, shown with no ring.
    expect(remote.post(M1, rowPost(M1, [rowCard('s00000001')], { restored: true }))).toEqual({ taken: ['s00000001'], limited: [] })
    expect(rowChanges.at(-1)).toEqual({ added: [held({ id: 's00000001' })], rang: [], changed: [], closed: [] })

    // A machine with rows alone and lost: its loss closes its rows and tells no card.
    remote.lost(M2)
    vi.advanceTimersByTime(60_000)
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [], closed: [held({ machineId: M2, id: 's00000003' })], here: true })
    expect(changes).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes the rows and cards a close names, each told apart', () => {
    const { remote, changes, rowChanges } = desk()
    remote.post(M1, post(M1, [card('0000000a')]))
    remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
    // Another machine's close of them closes nothing.
    expect(remote.close(M2, ['0000000a', 's00000001'])).toBe(0)
    expect(remote.close(M1, ['0000000a', 's00000001', 'w00000009'])).toBe(2)
    expect(changes.at(-1)).toEqual({ rang: [], shown: [], closed: [shown({ id: '0000000a' })] })
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [], closed: [{ ...S1, row: 'ra0000001' }] })
    expect(rowChanges).toHaveLength(2)
  })

  it('makes no row of an agent news once its next turn started, however often posted again', () => {
    const { remote, rowChanges } = desk()
    remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('s00000002', { agent: { ...PANE, id: OUTSIDE.id, pane: false } })]))
    const [mine, other] = remote.remoteRows()
    remote.turnStarted(mine.agentId)
    remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
    expect(remote.remoteRow(mine.row)).not.toHaveProperty('made')
    expect(remote.remoteRow(other.row)).toHaveProperty('made', 0)
    // It is shown as it was.
    expect(remote.heldRows(M1)).toEqual(['s00000001', 's00000002'])
    expect(rowChanges).toHaveLength(2)
  })

  it('drops a row the person cleared at once, and gives it back', () => {
    const { remote, rowChanges } = desk()
    remote.post(M1, rowPost(M1, [rowCard('s00000001')]))
    expect(remote.remoteRowDone('ra0000000')).toEqual(S1)
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [], closed: [S1], here: true })
    expect(remote.heldRows(M1)).toEqual([])
    // Another dial's ✕ a moment later, and a card's row id, find none.
    expect(remote.remoteRowDone('ra0000000')).toBeUndefined()
    expect(rowChanges).toHaveLength(2)
  })

  it('hangs an outside agent\'s rows on the id its cards have, and a placed pane agent\'s on that agent', () => {
    const { remote, agentOf, rowAgentOf } = desk()
    remote.post(M1, post(M1, [card('0000000a', { agent: OUTSIDE })]))
    remote.post(M1, rowPost(M1, [rowCard('w00000001', { kind: 'wait', agent: OUTSIDE }), rowCard('s00000001')]))
    const outside = agentOf(M1, '0000000a')
    expect(outside).toMatch(/^n[0-9a-f]{8}$/)
    expect(rowAgentOf(M1, 'w00000001')).toBe(outside)
    expect(rowAgentOf(M1, 's00000001')).toBe(PANE.id)

    // Its rows alone keep its id for a card that comes after them.
    remote.close(M1, ['0000000a'])
    vi.advanceTimersByTime(1_000)
    remote.post(M1, post(M1, [card('0000000b', { agent: OUTSIDE })]))
    expect(agentOf(M1, '0000000b')).toBe(outside)
    // Another outside agent's row is another agent here.
    remote.post(M1, rowPost(M1, [rowCard('w00000002', { kind: 'wait', agent: OUTSIDE_2 })]))
    expect(rowAgentOf(M1, 'w00000002')).toMatch(/^n[0-9a-f]{8}$/)
    expect(rowAgentOf(M1, 'w00000002')).not.toBe(outside)
  })

  it('moves what came before the fleet placed its agent to that agent, from the one id of its own it hung on, and nothing else', () => {
    const placed: Record<string, string> = {}
    const { remote, changes, rowChanges, agentOf, rowAgentOf } = desk(counter(), placed)
    const rows = [rowCard('q00000001', { kind: 'question' }), rowCard('s00000001'), rowCard('w00000001', { kind: 'wait', agent: OUTSIDE })]
    remote.post(M1, rowPost(M1, rows))
    remote.post(M1, post(M1, [card('0000000a'), card('0000000b', { agent: OUTSIDE })]))
    const [minted, outside] = [rowAgentOf(M1, 'q00000001'), rowAgentOf(M1, 'w00000001')]
    expect(minted).toMatch(/^n/)
    const told = [changes.length, rowChanges.length]
    // Its computer's word alone moves nothing, nor does the fleet's of an agent on another one, or of none here.
    expect(remote.placed(M1, PANE.id)).toBeUndefined()
    placed[PANE.id] = M2
    for (const machineId of [M1, M2]) expect(remote.placed(machineId, PANE.id)).toBeUndefined()
    placed[PANE.id] = placed[OUTSIDE.id] = M1
    // An agent outside a pane is none of the fleet's, whatever it is told.
    expect(remote.placed(M1, OUTSIDE.id)).toBeUndefined()
    expect(remote.placed(M1, PANE.id)).toBe(minted)
    expect([agentOf(M1, '0000000a'), agentOf(M1, '0000000b')]).toEqual([PANE.id, outside])
    expect(rows.map(({ id }) => rowAgentOf(M1, id))).toEqual([PANE.id, PANE.id, outside])
    // They stay there, posted again, and are not moved twice.
    remote.post(M1, rowPost(M1, rows))
    expect(rowAgentOf(M1, 's00000001')).toBe(PANE.id)
    expect(remote.placed(M1, PANE.id)).toBeUndefined()
    expect([changes.length, rowChanges.length]).toEqual([told[0], told[1] + 1])
  })

  // The fleet's word of a question takes another way than its row: it may be the older of the two.
  it('takes the rows of a question over by the fleet\'s word off the dials, and shows one again, with no ring, as that word or its computer does', () => {
    const { remote, rowChanges } = desk()
    const [q1, q2, menu] = [rowCard('q00000001', { kind: 'question' }), rowCard('q00000002', { kind: 'question' }), rowCard('q00000003', { kind: 'menu', act: 'm', opts: OPTS, pick: true })]
    const others = [rowCard('d00000001', { kind: 'dialog' }), rowCard('q00000004', { kind: 'question', agent: { ...PANE, id: OUTSIDE.id } })]
    remote.post(M1, rowPost(M1, [q1, q2, menu, ...others]))
    remote.post(M2, rowPost(M2, [q1]))
    const [r1, r2, r3, ...rest] = remote.remoteRows()
    const told = rowChanges.length
    // Over, over, and as it is: a row of another kind, agent or computer is none of it.
    remote.questionsOver(M1, PANE.id, (id) => id === 'q00000002' ? undefined : true)
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [], closed: [r1, r3], here: true })
    expect(remote.remoteRows()).toEqual([r2, ...rest])
    expect(remote.remoteRow(r1.row)).toBeUndefined()
    expect(remote.remoteRowDone(r1.row)).toBeUndefined()
    // Said again, nothing changes.
    remote.questionsOver(M1, PANE.id, (id) => id === 'q00000002' ? undefined : true)
    expect(rowChanges).toHaveLength(told + 1)
    // A sync's answer that left before that word brings none back, and every row held is still named to its computer.
    remote.synced(M1, { post: rowPost(M1, [q1, q2, menu, ...others], { restored: true }), gone: [], goneRows: [] }, 0)
    expect(remote.remoteRows()).toEqual([r2, ...rest])
    expect(remote.heldRows(M1)).toHaveLength(5)
    // Back by the fleet's word, and by a post of its own, sounded or not.
    remote.questionsOver(M1, PANE.id, (id) => id === 'q00000001' ? false : undefined)
    expect(rowChanges.at(-1)).toEqual({ added: [r1], rang: [], changed: [], closed: [], here: true })
    remote.post(M1, rowPost(M1, [{ ...menu, sound: true }]))
    expect(rowChanges.at(-1)).toEqual({ added: [r3], rang: [], changed: [], closed: [] })
    // One over is gone already as its computer closes it, or leaves it out of every row, or is lost.
    remote.questionsOver(M1, PANE.id, () => true)
    const closed = rowChanges.length
    expect(remote.close(M1, ['q00000001'])).toBe(0)
    remote.post(M1, rowPost(M1, [menu, ...others], { all: true }))
    expect(rowChanges.slice(closed)).toEqual([{ added: [r3], rang: [], changed: rest.slice(0, 2), closed: [] }])
    remote.questionsOver(M1, PANE.id, () => true)
    remote.lost(M1)
    vi.advanceTimersByTime(60_000)
    expect(rowChanges.at(-1)).toEqual({ added: [], rang: [], changed: [], closed: rest.slice(0, 2), here: true })
    expect(remote.heldRows(M1)).toEqual([])
  })

  it('keeps when one rang, or that it is still to, as it is posted again, and forgets it as it closes', () => {
    const { remote } = desk()
    const [id] = rowIds(1)
    const said = (): void => {
      remote.post(M1, post(M1, [card('0000000a')]))
      remote.post(M1, rowPost(M1, [rowCard(id)]))
    }
    const each = (): Array<RemoteCard | RemoteRow> => [...remote.cards(), ...remote.remoteRows()]
    said()
    expect(each().map(({ ring }) => ring)).toEqual([undefined, undefined])
    each()[0].ring = 7
    each()[1].ring = 'held'
    said()
    expect(each().map(({ ring }) => ring)).toEqual([7, 'held'])
    remote.close(M1, ['0000000a', id])
    said()
    expect(each().map(({ ring }) => ring)).toEqual([undefined, undefined])
  })

  it('mints row ids no card has, and card row ids no row has', () => {
    // Every other draw is the same, so each new id draws one taken already.
    const fresh = counter(0xb0000000)
    let draws = 0
    const { remote } = desk(() => draws++ % 2 === 0 ? '00000001' : fresh())
    remote.post(M1, post(M1, [card('0000000a')]))
    remote.post(M1, rowPost(M1, [rowCard('s00000001'), rowCard('w00000001', { kind: 'wait', agent: OUTSIDE })]))
    remote.post(M1, post(M1, [card('0000000b', { agent: OUTSIDE_2 })]))
    const rows = [...remote.cards(), ...remote.remoteRows()].map(({ row }) => row)
    expect(rows.every((row) => REMOTE_ROW_ID.test(row))).toBe(true)
    expect(new Set(rows).size).toBe(4)
    const agents = [...remote.cards(), ...remote.remoteRows()].map(({ agentId }) => agentId)
    expect(new Set(agents).size).toBe(3)
  })
})
