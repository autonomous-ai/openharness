import { describe, expect, it } from 'vitest'
import { composeNotice, NOTICE_HOUR_MS, type NoticeAsk } from '../lib/dialNotice.js'
import { localDay } from '../lib/notifyTier.js'
import {
  type GoneCard, type ListedAgent, listedAgent, NOTICE_REASON, noticeAnswered, type NoticeCaller, type NoticeEnd, noticeKeys,
  type NoticeReason, Notices, NOTICE_WAITING_MAX, type StoredNotice,
} from './notices.js'

type Call = ['ask', string, string, unknown] | ['close', string, string] | ['hold', string, string, unknown]

/** The desk's n-th uuid: its first 8 characters name the card, the rest tell one draw from another. */
const uuid = (n: number): string => `${String(n).padStart(8, '0')}-${n}`
/** The id of the card drawn n-th: the agent's to close it by. */
const cid = (n: number): string => uuid(n).slice(0, 8)
/** The question id of the card drawn n-th, under draw [again] once a rouse asked it anew. */
const qid = (n: number, again = n): string => `shown:${cid(n)}${uuid(again).slice(8)}`
/** How many cards went for each reason: none but those said. */
const went = (counts: Partial<Record<NoticeReason, number>>): Record<NoticeReason, number> =>
  ({ done: 0, typed: 0, voice: 0, clarify: 0, turn: 0, gone: 0, expired: 0, dropped: 0, ...counts })
/** A close's two lines: its reason, then its local day's counts. */
const closeLog = (reason: NoticeReason, clock: number, counts: Partial<Record<NoticeReason, number>>): string[] => {
  const n = went(counts)
  return [`[device] notice · ${reason}`, `[device] notices · day ${localDay(clock)} · done ${n.done} · typed ${n.typed} · voice ${
    n.voice} · clarify ${n.clarify} · turn ${n.turn} · gone ${n.gone} · expired ${n.expired} · dropped ${n.dropped}`]
}
/** A caller that names its cards by its agent alone, with no keys that find a restored one. */
const by = (agentId: string) => ({ agentId, keys: [] })

function desk(opts: {
  connected?: boolean; host?: string; hosts?: Record<string, string>; who?: NoticeCaller['who']
  keys?: Record<string, string[]>; clock?: number; restored?: StoredNotice[]
  /** The uuids drawn first, before the desk's own. */
  uuids?: string[]
  /** Whether a dial that says `needs` is attached. */
  needs?: boolean
} = {}) {
  const state = {
    connected: opts.connected ?? true, at: 0, clock: opts.clock ?? 0, ids: 0, resolved: 0, changes: 0, redraws: [] as string[][], held: new Set<string>(),
    present: new Set<string>(), presentReads: 0, needs: opts.needs ?? false,
    /** The agents in Clarify's turn. */
    clarifying: new Set<string>(),
    /** The timers' own time, apart from the wall clock: a sleep moves the clock alone. */
    ticks: 0, timers: [] as Array<{ due: number; ms: number; run: () => void; live: boolean }>,
  }
  const calls: Call[] = []
  const counted: string[][] = []
  const logs: string[] = []
  /** Each card that went: its agent, its id, its kind and why. */
  const ends: string[][] = []
  /** The same, each with the whole card it was told with. */
  const gone: Array<[string, GoneCard, NoticeEnd]> = []
  const notices = new Notices({
    connected: () => state.connected,
    needs: () => state.needs,
    resolve: (ask) => {
      state.resolved += 1
      const agentId = ask.sessionId ?? 'a1'
      return { agentId, keys: opts.keys?.[agentId] ?? [], host: opts.hosts?.[agentId] ?? opts.host ?? 'orca', who: opts.who }
    },
    held: (agentId) => state.held.has(agentId),
    clarifying: (agentId) => state.clarifying.has(agentId),
    present: (agentId) => {
      state.presentReads += 1
      return state.present.has(agentId)
    },
    ask: (agentId, id, questions) => calls.push(['ask', agentId, id, questions]),
    close: (agentId, id) => calls.push(['close', agentId, id]),
    uuid: () => {
      state.ids += 1
      return opts.uuids?.[state.ids - 1] ?? uuid(state.ids)
    },
    now: () => state.at,
    clock: () => state.clock,
    changed: () => { state.changes += 1 },
    count: (engine, result, kind, present) => counted.push(present ? [engine, result, kind, 'present'] : [engine, result, kind]),
    restored: opts.restored ?? [],
    log: (line) => logs.push(line),
    redraw: (agentIds) => { state.redraws.push([...agentIds]) },
    hold: (agentId, id, questions) => calls.push(['hold', agentId, id, questions]),
    after: (ms, run) => {
      const timer = { due: state.ticks + ms, ms, run, live: true }
      state.timers.push(timer)
      return () => { timer.live = false }
    },
    closed: (agentId, card, end) => {
      ends.push([agentId, card.id, card.kind, end])
      gone.push([agentId, card, end])
    },
  })
  return { notices, state, calls, counted, logs, ends, gone, asks: () => calls.filter((c) => c[0] === 'ask') }
}

const VPN = 'Connect the VPN so I can run the staging tests'
const W = (n: number): string => `Waiting · Question ${n}`
const P = (n: number): string => `Proceeding · Step ${n} · Doing: it`
const notice =(text: string, sessionId = 'a1', engine: NoticeAsk['engine'] = 'claude'): NoticeAsk =>
  ({ text, engine, sessionId, folder: 'staging-api' })

describe('Notices', () => {
  it('a notice is one shown-only question: the line, and where to answer it', () => {
    const { notices, calls, counted } = desk()
    expect(notices.notify(notice(VPN)).result).toBe('shown')
    expect(calls).toEqual([['ask', 'a1', expect.stringMatching(/^shown:/),
      [{ key: 'notice', q: VPN, options: ['In Orca'] }]]])
    expect(counted).toEqual([['claude', 'shown', 'plain']])
  })

  it('letters the round dial cannot draw become ?', () => {
    const { notices, asks } = desk()
    notices.notify(notice('Kết nối VPN 🙏 接続'))
    expect(asks()[0][3]).toEqual([{ key: 'notice', q: 'Kết nối VPN ? ??', options: ['In Orca'] }])
  })

  // 120 letters of three bytes each are 360 bytes: the dial's drawer row keeps 239, its question 255.
  it('a line too long in bytes for the dial is cut between letters, with …', () => {
    const { notices, asks } = desk()
    notices.notify(notice('ế'.repeat(120)))
    const [{ q }] = asks()[0][3] as Array<{ q: string }>
    expect(q).toBe(`${'ế'.repeat(78)}…`)
    expect(Buffer.byteLength(q, 'utf8')).toBeLessThanOrEqual(239)
    expect(notices.rows('machine-1')[0].text).toBe(q)
    const fits = `${'ế'.repeat(79)}ab`
    notices.notify(notice(fits, 'a2'))
    expect((asks()[1][3] as Array<{ q: string }>)[0].q).toBe(fits)
  })

  // The CLI composes a waiting line to the byte limit: the card must carry its suggestion whole, not cut off the end.
  it('a composed line of exactly 239 bytes is asked whole', () => {
    const { notices, asks } = desk()
    const line = composeNotice('ữ'.repeat(100), 'Dùng Redis', 'waiting')
    notices.notify(notice(line))
    expect((asks()[0][3] as Array<{ q: string }>)[0].q).toBe(line)
  })

  // What is counted is the engine and the outcome only: the text, session and folder are the person's own.
  it('each answer is counted by its engine, agent for a caller that names none', () => {
    const { notices, state, counted } = desk()
    notices.notify(notice(VPN, 'sess-7f3a'))
    notices.notify(notice(VPN, 'sess-7f3a'))
    state.connected = false
    notices.notify({ text: VPN })
    expect(counted).toEqual([['claude', 'shown', 'plain'], ['claude', 'limited', 'plain'], ['agent', 'no dial', 'plain']])
  })

  // The kind is read from the opening the CLI writes; a plain line that only starts like one is a limit the spec names.
  it('each answer is counted with the kind its line opens with', () => {
    const { notices, state, counted } = desk()
    notices.notify(notice('Waiting · Q', 'a1'))
    notices.notify(notice('Proceeding · Q · Doing: S', 'a2'))
    notices.notify(notice('Connect the VPN', 'a3'))
    notices.notify(notice('Waiting for CI', 'a4'))
    notices.notify(notice('Waiting · Q2', 'a1'))
    state.connected = false
    notices.notify(notice('Proceeding · Q · Doing: S', 'a5'))
    expect(counted).toEqual([
      ['claude', 'shown', 'waiting'], ['claude', 'shown', 'proceeding'], ['claude', 'shown', 'plain'], ['claude', 'shown', 'plain'],
      ['claude', 'limited', 'waiting'], ['claude', 'no dial', 'proceeding'],
    ])
  })

  it('with no dial nothing is asked, resolved or counted', () => {
    const { notices, state, calls } = desk({ connected: false })
    expect(notices.notify(notice(VPN)).result).toBe('no dial')
    expect(calls).toEqual([])
    expect(state.resolved).toBe(0)
    state.connected = true
    expect(notices.notify(notice(VPN)).result).toBe('shown')
  })

  it('over a limit nothing is asked and the pending card stays', () => {
    const { notices, state, calls } = desk()
    notices.notify(notice(VPN))
    state.at = 30_000
    expect(notices.notify(notice('Another line')).result).toBe('limited')
    expect(calls.map((c) => c[0])).toEqual(['ask'])
  })

  it('a newer notice of the same agent takes the older card\'s place', () => {
    const { notices, state, calls } = desk()
    notices.notify(notice(VPN))
    const first = calls[0][2]
    state.at = 61_000
    expect(notices.notify(notice('Another line')).result).toBe('shown')
    const second = calls[2][2]
    expect(calls.map((c) => [c[0], c[2]])).toEqual([['ask', first], ['close', first], ['ask', second]])
    expect(second).not.toBe(first)
    notices.ended('a1')
    expect(calls.slice(3)).toEqual([['close', 'a1', second]])
  })

  it('ended closes a card once, and nothing for an agent with none', () => {
    const { notices, calls } = desk()
    notices.notify(notice(VPN))
    notices.ended('a1')
    notices.ended('a1')
    notices.ended('a2')
    expect(calls.map((c) => [c[0], c[1]])).toEqual([['ask', 'a1'], ['close', 'a1']])
  })

  // It rang as it was asked: sent again, it would ring for a card the person may have answered already.
  it('a dial that attaches is held each pending card again, under its id', () => {
    const { notices, calls, asks } = desk()
    notices.notify(notice(VPN, 'a1'))
    notices.notify(notice('Second agent line', 'a2'))
    notices.notify(notice('Third agent line', 'a3'))
    notices.ended('a2')
    const before = asks().filter((c) => c[1] !== 'a2').map(([, agentId, id, questions]) => ['hold', agentId, id, questions])
    calls.length = 0
    notices.attached()
    expect(calls).toEqual(before)
  })

  // The dial holds one question an agent: a notice asked over another would hide it, and drop its close.
  it('a notice waits behind another question of its agent, and is asked as that one closes', () => {
    const { notices, state, calls } = desk()
    state.held.add('a1')
    expect(notices.notify(notice(VPN)).result).toBe('shown')
    notices.attached()
    expect(calls).toEqual([])
    expect(notices.rows('machine-1')).toEqual([])
    state.held.delete('a1')
    notices.reask('a1')
    notices.reask('a2')
    expect(calls).toEqual([['ask', 'a1', qid(1), [{ key: 'notice', q: VPN, options: ['In Orca'] }]]])
  })

  // The design's anti-goal: a ring for a card the person already answered. A card that rang is held from then on, its
  // row back in the drawer with no ring.
  it('a card that rang is held, not asked, when another question of its agent closes', () => {
    const { notices, state, calls } = desk()
    notices.notify(notice(VPN))
    calls.length = 0
    state.held.add('a1')
    notices.reask('a1')
    expect(calls).toEqual([])
    state.held.delete('a1')
    notices.reask('a1')
    expect(calls).toEqual([['hold', 'a1', qid(1), [{ key: 'notice', q: VPN, options: ['In Orca'] }]]])
    expect(state.redraws).toEqual([['a1']])
    notices.ended('a1')
    calls.length = 0
    notices.reask('a1')
    expect(calls).toEqual([])
  })

  // A Harness agent's next turn reaches the devices only while a dial listens (services/recaps.ts): its card cannot
  // wait for it through an unplug, as another agent's can.
  it('the last dial going ends the cards of Harness agents, and only theirs', () => {
    const { notices, calls } = desk({ hosts: { h1: 'harness' } })
    notices.notify(notice(VPN, 'h1'))
    notices.notify(notice(VPN, 'o1'))
    calls.length = 0
    notices.detached()
    expect(calls.map((c) => [c[0], c[1]])).toEqual([['close', 'h1']])
    calls.length = 0
    notices.attached()
    expect(calls.map((c) => [c[0], c[1]])).toEqual([['hold', 'o1']])
  })

  it('each pending card is a drawer row, newest first, for a drawer replaced whole', () => {
    const { notices } = desk()
    notices.notify(notice(VPN, 'a1'))
    notices.notify(notice('Kết nối 🙏', 'a2'))
    notices.notify(notice('Third agent line', 'a3'))
    notices.ended('a3')
    expect(notices.rows('machine-1')).toEqual([
      { agentId: 'a2', machineId: 'machine-1', question: true, text: 'Kết nối ?' },
      { agentId: 'a1', machineId: 'machine-1', question: true, text: VPN },
    ])
  })

  it('a caller no list holds is named while its card is pending', () => {
    const who = { name: 'staging-api', engine: 'claude', machine: 'Mac mini' }
    const named = desk({ who })
    named.notices.notify(notice(VPN))
    expect(named.notices.from('a1')).toEqual(who)
    named.notices.ended('a1')
    expect(named.notices.from('a1')).toBeUndefined()
    const listed = desk()
    listed.notices.notify(notice(VPN))
    expect(listed.notices.from('a1')).toBeUndefined()
  })

  it('a card is pending from its notice until it ends, held back or not', () => {
    const { notices, state } = desk()
    expect(notices.pending('a1')).toBe(false)
    state.held.add('a1')
    notices.notify(notice(VPN))
    expect(notices.pending('a1')).toBe(true)
    expect(notices.pending('a2')).toBe(false)
    notices.ended('a1')
    expect(notices.pending('a1')).toBe(false)
  })

  it('the twenty-first pending card closes the oldest', () => {
    const { notices, state, calls } = desk()
    for (let i = 1; i <= 20; i++) expect(notices.notify(notice(VPN, `a${i}`)).result).toBe('shown')
    const oldest = calls[0][2]
    state.at = 61 * 60_000
    calls.length = 0
    expect(notices.notify(notice(VPN, 'a21')).result).toBe('shown')
    expect(calls.map((c) => [c[0], c[1]])).toEqual([['close', 'a1'], ['ask', 'a21']])
    expect(calls[0][2]).toBe(oldest)
  })

  it('a card is stored with its agent\'s keys, its line, its host and when it was shown', () => {
    const { notices, state } = desk({ keys: { a1: ['claude:s1', 'herdr:w1:p1'] }, clock: 5_000 })
    state.at = 99
    notices.notify(notice(VPN))
    expect(notices.stored()).toEqual([
      { agentId: 'a1', keys: ['claude:s1', 'herdr:w1:p1'], id: qid(1), line: VPN, host: 'orca', at: 5_000 },
    ])
    const who = { name: 'staging-api', engine: 'claude', machine: 'Mac mini' }
    const named = desk({ who, clock: 7_000 })
    named.notices.notify(notice(VPN))
    expect(named.notices.stored()).toEqual([{ agentId: 'a1', keys: [], id: qid(1), line: VPN, host: 'orca', who, at: 7_000 }])
  })

  it('the stored cards are oldest first, a replaced card last', () => {
    const { notices, state } = desk()
    notices.notify(notice(VPN, 'a1'))
    notices.notify(notice(VPN, 'a2'))
    state.at = 61_000
    notices.notify(notice('Another line', 'a1'))
    expect(notices.stored().map((card) => card.agentId)).toEqual(['a2', 'a1'])
  })

  it('each change of the pending set is told, and nothing else is', () => {
    const { notices, state } = desk({ hosts: { h1: 'harness' } })
    notices.notify(notice(VPN, 'a1'))
    expect(state.changes).toBe(1)
    notices.notify(notice('Another line', 'a1'))
    expect(state.changes).toBe(1)
    notices.reask('a1')
    notices.attached()
    notices.rows('machine-1')
    notices.pending('a1')
    notices.from('a1')
    notices.stored()
    notices.ended('a9')
    state.connected = false
    notices.notify(notice(VPN, 'a2'))
    expect(state.changes).toBe(1)
    state.connected = true
    notices.ended('a1')
    expect(state.changes).toBe(2)
    notices.notify(notice(VPN, 'h1'))
    notices.detached()
    expect(state.changes).toBe(4)
    // Twenty notices an hour at most (lib/dialNotice.ts): each batch in an hour of its own.
    state.at = 61 * 60_000
    for (let i = 1; i <= 20; i++) expect(notices.notify(notice(VPN, `b${i}`)).result).toBe('shown')
    expect(state.changes).toBe(24)
    state.at = 122 * 60_000
    expect(notices.notify(notice(VPN, 'b21')).result).toBe('shown')
    expect(state.changes).toBe(26)
  })

  it('noticeKeys names the session first, then the panes, bounded', () => {
    expect(noticeKeys({ engine: 'claude', sessionId: 's1', paneKeys: ['herdr:w1:p1'] })).toEqual(['claude:s1', 'herdr:w1:p1'])
    expect(noticeKeys({ engine: 'claude', paneKeys: ['herdr:w1:p1', 'cmux:s2'] })).toEqual(['herdr:w1:p1', 'cmux:s2'])
    expect(noticeKeys({ engine: 'claude', sessionId: '' })).toEqual([])
    expect(noticeKeys({ engine: 'claude' })).toEqual([])
    const panes = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
    expect(noticeKeys({ engine: 'claude', paneKeys: panes })).toEqual(['p1', 'p2', 'p3', 'p4'])
    expect(noticeKeys({ engine: 'claude', sessionId: 's1', paneKeys: ['x'.repeat(161), 'p1'] })).toEqual(['claude:s1', 'p1'])
  })

  it('a host nothing names reads Terminal', () => {
    const { notices, asks } = desk({ host: '' })
    notices.notify(notice(VPN))
    expect(asks()[0][3]).toEqual([{ key: 'notice', q: VPN, options: ['In Terminal'] }])
  })
})

// docs/plans/2026-11-26-needs-you-right-design.md, Part 2: the person is already with that agent, so its card comes as a
// drawer row with no beep and no wake, the path a restored card takes.
describe('Notices: a present caller', () => {
  const asked = [{ key: 'notice', q: VPN, options: ['In Orca'] }]

  it('a present caller\'s card is held, never asked, and still shown', () => {
    const { notices, state, calls, counted } = desk()
    state.present.add('a1')
    expect(notices.notify(notice(VPN)).result).toBe('shown')
    expect(calls).toEqual([['hold', 'a1', expect.stringMatching(/^shown:/), asked]])
    expect(state.redraws).toEqual([['a1']])
    expect(counted).toEqual([['claude', 'shown', 'plain', 'present']])
    expect(notices.quiet('a1')).toBe(true)
    expect(notices.quiet('a2')).toBe(false)
  })

  it.each([['waiting'], ['proceeding'], ['plain']] as const)('a %s notice is held alike', (kind) => {
    const { notices, state, calls, counted } = desk()
    state.present.add('a1')
    expect(notices.notify(notice(composeNotice('q', 's', kind === 'plain' ? undefined : kind))).result).toBe('shown')
    expect(calls.map((c) => c[0])).toEqual(['hold'])
    expect(counted.at(-1)).toEqual(['claude', 'shown', kind, 'present'])
  })

  it('it stays pending, a drawer row, until it ends', () => {
    const { notices, state, calls } = desk()
    state.present.add('a1')
    notices.notify(notice(VPN))
    const id = calls[0][2]
    expect(notices.pending('a1')).toBe(true)
    expect(notices.rows('m')).toEqual([{ agentId: 'a1', machineId: 'm', question: true, text: VPN }])
    calls.length = 0
    notices.ended('a1')
    expect(calls).toEqual([['close', 'a1', id]])
    expect(notices.quiet('a1')).toBe(false)
  })

  it('it leaves the hour\'s count alone and still takes its agent\'s minute', () => {
    const { notices, state, calls, counted } = desk()
    for (let i = 1; i <= 20; i++) {
      state.at = (i - 1) * 1_000
      state.present.add(`a${i}`)
      expect(notices.notify(notice(VPN, `a${i}`)).result).toBe('shown')
    }
    expect(calls.every((c) => c[0] === 'hold')).toBe(true)
    calls.length = 0
    state.at = 20_000
    expect(notices.notify(notice(VPN, 'a21')).result).toBe('shown')
    expect(calls.map((c) => [c[0], c[1]])).toEqual([['close', 'a1'], ['ask', 'a21']])
    state.at = 30_000
    expect(notices.notify(notice('Another line', 'a1')).result).toBe('limited')
    expect(counted.filter((c) => c[1] === 'limited')).toEqual([['claude', 'limited', 'plain']])
  })

  it('presence is read before the limits', () => {
    const { notices, state, calls } = desk()
    for (let i = 1; i <= 20; i++) expect(notices.notify(notice(VPN, `a${i}`)).result).toBe('shown')
    expect(notices.notify(notice(VPN, 'a21')).result).toBe('limited')
    state.present.add('p1')
    calls.length = 0
    expect(notices.notify(notice(VPN, 'p1')).result).toBe('shown')
    expect(calls.map((c) => [c[0], c[1]])).toEqual([['close', 'a1'], ['hold', 'p1']])
  })

  it('with no dial presence is not read', () => {
    const { notices, state, counted } = desk({ connected: false })
    state.present.add('a1')
    expect(notices.notify(notice(VPN)).result).toBe('no dial')
    expect(state.presentReads).toBe(0)
    expect(counted).toEqual([['claude', 'no dial', 'plain']])
  })

  it('covered by another question of its agent, it is held and redrawn as that one closes', () => {
    const { notices, state, calls } = desk()
    state.held.add('a1')
    state.present.add('a1')
    expect(notices.notify(notice(VPN)).result).toBe('shown')
    expect(calls).toEqual([])
    expect(state.redraws).toEqual([])
    state.held.delete('a1')
    notices.reask('a1')
    expect(calls).toEqual([['hold', 'a1', qid(1), asked]])
    expect(state.redraws).toEqual([['a1']])
  })

  it('a dial that attaches holds it again, with no redraw', () => {
    const { notices, state, calls } = desk()
    state.present.add('a1')
    notices.notify(notice(VPN))
    calls.length = 0
    notices.attached()
    expect(calls).toEqual([['hold', 'a1', qid(1), asked]])
    expect(state.redraws).toEqual([['a1']])
  })

  it('a newer notice replaces it: rung when the person has gone, held when still there', () => {
    const gone = desk()
    gone.state.present.add('a1')
    gone.notices.notify(notice(VPN))
    gone.state.at = 61_000
    gone.state.present.clear()
    expect(gone.notices.notify(notice('Another line')).result).toBe('shown')
    expect(gone.calls.map((c) => [c[0], c[2]])).toEqual([['hold', qid(1)], ['close', qid(1)], ['ask', qid(2)]])
    expect(gone.notices.quiet('a1')).toBe(false)
    const there = desk()
    there.notices.notify(notice(VPN))
    there.state.at = 61_000
    there.state.present.add('a1')
    expect(there.notices.notify(notice('Another line')).result).toBe('shown')
    expect(there.calls.map((c) => [c[0], c[2]])).toEqual([['ask', qid(1)], ['close', qid(1)], ['hold', qid(2)]])
    expect(there.notices.quiet('a1')).toBe(true)
  })

  it('the last dial going ends a quiet Harness card, as a live one', () => {
    const { notices, state, calls } = desk({ hosts: { h1: 'harness' } })
    state.present.add('h1')
    notices.notify(notice(VPN, 'h1'))
    calls.length = 0
    notices.detached()
    expect(calls).toEqual([['close', 'h1', qid(1)]])
    expect(notices.pending('h1')).toBe(false)
  })

  // After a restart every restored card is held already: the file needs no word of it.
  it('a quiet card is stored as any card', () => {
    const { notices, state } = desk()
    state.present.add('a1')
    notices.notify(notice(VPN))
    expect(notices.stored()).toEqual([{ agentId: 'a1', keys: [], id: qid(1), line: VPN, host: 'orca', at: 0 }])
  })
})

// docs/plans/2026-11-26-needs-you-right-design.md, Part 2b: its turn ended and the person has gone, so the quiet card
// rings once. The dial mutes an id it holds, so it is asked under a new one.
describe('Notices: a quiet card at its turn\'s end (Part 2b)', () => {
  const asked = [{ key: 'notice', q: VPN, options: ['In Orca'] }]
  const quietly = (over: Parameters<typeof desk>[0] = {}) => {
    const rig = desk(over)
    rig.state.present.add('a1')
    rig.notices.notify(notice(VPN))
    rig.calls.length = 0
    return rig
  }

  it('it is asked once, under a new id, and is no longer quiet', () => {
    const { notices, state, calls } = quietly()
    const changes = state.changes
    expect(notices.rouse('a1')).toEqual({ id: cid(1), kind: 'plain', present: true })
    expect(calls).toEqual([['close', 'a1', qid(1)], ['ask', 'a1', qid(1, 2), asked]])
    expect(notices.quiet('a1')).toBe(false)
    expect(notices.pending('a1')).toBe(true)
    expect(notices.stored()[0].id).toBe(qid(1, 2))
    expect(state.changes).toBeGreaterThan(changes)
    calls.length = 0
    expect(notices.rouse('a1')).toBeUndefined()
    expect(calls).toEqual([])
  })

  it.each(['waiting', 'proceeding', 'plain'] as const)('it answers the id and the kind of a %s card', (kind) => {
    const { notices, state } = desk()
    state.present.add('a1')
    notices.notify(notice(composeNotice('q', 's', kind === 'plain' ? undefined : kind)))
    expect(notices.rouse('a1')).toEqual({ id: cid(1), kind, present: true })
  })

  it('a rung card, a restored card and no card are left', () => {
    const rung = desk()
    rung.notices.notify(notice(VPN, 'a2'))
    rung.calls.length = 0
    expect(rung.notices.rouse('a2')).toBeUndefined()
    expect(rung.notices.rouse('none')).toBeUndefined()
    expect(rung.calls).toEqual([])
    const NOW = 1_800_000_000_000
    const back = desk({ clock: NOW, restored: [{ agentId: 'a1', keys: [], id: 'shown:k1', line: VPN, host: 'orca', at: NOW - 60_000 }] })
    expect(back.notices.rouse('a1')).toBeUndefined()
    expect(back.calls).toEqual([])
  })

  it('with no hour left it stays quiet', () => {
    const { notices, state, calls } = desk()
    for (let i = 1; i <= 20; i++) {
      state.at = (i - 1) * 1_000
      expect(notices.notify(notice(VPN, `a${i}`)).result).toBe('shown')
    }
    state.at = 20_000
    state.present.add('p')
    expect(notices.notify(notice(VPN, 'p')).result).toBe('shown')
    calls.length = 0
    expect(notices.rouse('p')).toBeUndefined()
    expect(calls).toEqual([])
    expect(notices.quiet('p')).toBe(true)
    state.at = 20_000 + 3_600_000
    expect(notices.rouse('p')).toEqual({ id: cid(21), kind: 'plain', present: true })
  })

  // Decided by the PM (2026-11-26): a dial that attaches later holds it, as today.
  it('with no dial it stays quiet', () => {
    const { notices, state, calls } = quietly()
    state.connected = false
    expect(notices.rouse('a1')).toBeUndefined()
    expect(calls).toEqual([])
    expect(notices.quiet('a1')).toBe(true)
  })

  it('covered by another question of its agent, it is asked as that one closes', () => {
    const { notices, state, calls } = desk()
    state.held.add('a1')
    state.present.add('a1')
    notices.notify(notice(VPN))
    expect(notices.rouse('a1')).toEqual({ id: cid(1), kind: 'plain', present: true })
    expect(calls).toEqual([['close', 'a1', qid(1)]])
    state.held.delete('a1')
    notices.reask('a1')
    expect(calls).toEqual([['close', 'a1', qid(1)], ['ask', 'a1', qid(1, 2), asked]])
    expect(state.redraws).toEqual([])
  })

  // Decided by the PM (2026-11-26): it loses quiet, so from then it is a rung card, held when sent again.
  it('from then it is any rung card', () => {
    const { notices, calls } = quietly()
    notices.rouse('a1')
    calls.length = 0
    notices.attached()
    expect(calls).toEqual([['hold', 'a1', qid(1, 2), asked]])
    calls.length = 0
    notices.ended('a1')
    expect(calls).toEqual([['close', 'a1', qid(1, 2)]])
  })
})

describe('Notices after a restart', () => {
  const NOW = 1_800_000_000_000
  const DAY = 24 * 3_600_000
  const WHO = { name: 'api', engine: 'codex', machine: 'Mac mini' }
  const kept = (over: Partial<StoredNotice> = {}): StoredNotice =>
    ({ agentId: 'a1', keys: ['claude:s1'], id: 'shown:k1', line: VPN, host: 'orca', at: NOW - 60_000, ...over })
  const asWho = kept({ agentId: 'w1', id: 'shown:k2', keys: [], host: '', who: WHO })
  const asked = (host: string) => [{ key: 'notice', q: VPN, options: [`In ${host}`] }]
  const back = (cards: StoredNotice[], over: Parameters<typeof desk>[0] = {}) => desk({ restored: cards, clock: NOW, ...over })

  it('a card of the file is pending again under its id, and nothing is asked', () => {
    const { notices, state, calls } = back([kept()])
    expect(calls).toEqual([])
    expect(notices.pending('a1')).toBe(true)
    expect(notices.stored()).toEqual([kept()])
    // It waits for its agent to be listed.
    notices.attached()
    notices.reask('a1')
    expect(calls).toEqual([])
    expect(state.redraws).toEqual([])
  })

  it('a restored card of a caller no list holds is a drawer row at once; any other waits for its agent', () => {
    const { notices } = back([kept(), asWho])
    expect(notices.rows('m')).toEqual([{ agentId: 'w1', machineId: 'm', question: true, text: VPN }])
    expect(notices.from('w1')).toEqual(WHO)
  })

  // No redraw: the attach's greeting replaces the drawer after its carousel push, and a close still queued in the
  // agent's order came with its own reask, whose redraw waits behind it.
  it('a restored row\'s question is held as a dial attaches, never asked, so opening the row reads its line', () => {
    const { notices, state, calls } = back([kept(), asWho])
    notices.attached()
    expect(calls).toEqual([['hold', 'w1', 'shown:k2', asked('Terminal')]])
    expect(state.redraws).toEqual([])
  })

  it('a card 24 hours old is dropped, one a millisecond younger is kept, and one ahead of the clock too', () => {
    const cards = [kept({ at: NOW - DAY }), kept({ agentId: 'a2', id: 'shown:k2', at: NOW - DAY + 1 }),
      kept({ agentId: 'a3', id: 'shown:k3', at: NOW + 60_000 })]
    const { notices, calls } = back(cards)
    expect(notices.stored()).toEqual(cards.slice(1))
    expect(calls).toEqual([])
  })

  it('the start says the counts in one line, and tells the file when a card aged out', () => {
    const aged = back([kept({ at: NOW - DAY - 1 }), kept({ agentId: 'a2', id: 'shown:k2' }), asWho])
    expect(aged.logs).toEqual(['[device] notices · restored 2 · aged out 1'])
    expect(aged.state.changes).toBe(1)
    const fresh = back([kept()])
    expect(fresh.logs).toEqual(['[device] notices · restored 1 · aged out 0'])
    expect(fresh.state.changes).toBe(0)
    expect(back([]).logs).toEqual([])
    expect([...aged.logs, ...fresh.logs].filter((line) => [VPN, 'a1', 'claude:s1'].some((secret) => line.includes(secret)))).toEqual([])
  })

  it('a restored row another question covered comes back held, by a drawer replace, never an ask', () => {
    const { notices, state, calls } = back([kept(), asWho])
    state.held.add('w1')
    expect(notices.rows('m')).toEqual([])
    notices.attached()
    notices.reask('w1')
    expect(calls).toEqual([])
    expect(state.redraws).toEqual([])
    state.held.delete('w1')
    notices.reask('w1')
    expect(calls).toEqual([['hold', 'w1', 'shown:k2', asked('Terminal')]])
    expect(state.redraws).toEqual([['w1']])
    notices.reask('a1')
    expect(calls).toHaveLength(1)
    expect(state.redraws).toEqual([['w1']])
  })

  it('a restored card ends as any card: closed under its id, once', () => {
    const { notices, state, calls } = back([kept(), asWho])
    notices.ended('w1')
    expect(calls).toEqual([['close', 'w1', 'shown:k2']])
    expect(state.changes).toBe(1)
    notices.ended('w1')
    expect(calls).toHaveLength(1)
    expect(state.changes).toBe(1)
  })

  it('a new notice of its agent rings and takes its place', () => {
    const { notices, calls } = back([kept()])
    expect(notices.notify(notice(VPN, 'a1')).result).toBe('shown')
    expect(calls.map((c) => [c[0], c[2]])).toEqual([['close', 'shown:k1'], ['ask', qid(1)]])
    calls.length = 0
    notices.attached()
    expect(calls).toEqual([['hold', 'a1', qid(1), asked('Orca')]])
  })

  it('restored cards count toward the twenty, waiting or not', () => {
    const cards = Array.from({ length: 20 }, (_, i) => kept({ agentId: `a${i + 1}`, id: `shown:k${i + 1}`, keys: [`claude:s${i + 1}`] }))
    const { notices, calls } = back(cards)
    expect(notices.notify(notice(VPN, 'a21')).result).toBe('shown')
    expect(calls[0]).toEqual(['close', 'a1', 'shown:k1'])
    expect(notices.stored()).toHaveLength(20)
  })

  it('the last dial going ends a restored Harness card and leaves the others', () => {
    const { notices, calls } = back([kept({ agentId: 'h1', host: 'harness' }), asWho])
    notices.detached()
    expect(calls).toEqual([['close', 'h1', 'shown:k1']])
    expect(notices.pending('w1')).toBe(true)
  })

  describe('a restored card finds its agent', () => {
    const agent = (agentId: string, over: Partial<ListedAgent> = {}): ListedAgent => ({ agentId, panes: [], ...over })
    /** The lists a look is given, and how many times it read them. */
    const lists = (...agents: ListedAgent[]) => {
      const read = Object.assign(() => { read.reads += 1; return agents }, { reads: 0 })
      return read
    }
    const row = (agentId: string) => ({ agentId, machineId: 'm', question: true, text: VPN })

    it('found by its id, its row is in the drawer by one drawer replace, and its question is held, never asked', () => {
      const { notices, state, calls } = back([kept()])
      notices.look(false, lists(agent('a1')))
      expect(notices.rows('m')).toEqual([row('a1')])
      expect(state.redraws).toEqual([['a1']])
      expect(calls).toEqual([['hold', 'a1', 'shown:k1', asked('Orca')]])
      expect(state.changes).toBe(0)
      // Another question of that agent covers it: found all the same, and nothing held or shown under it.
      const covered = back([kept()])
      covered.state.held.add('a1')
      covered.notices.look(false, lists(agent('a1')))
      const again = lists(agent('a1'))
      covered.notices.look(false, again)
      expect(again.reads).toBe(0)
      expect(covered.calls).toEqual([])
      expect(covered.notices.rows('m')).toEqual([])
    })

    it('several found in one look are one drawer replace, behind each one\'s order', () => {
      const { notices, state } = back([kept(), kept({ agentId: 'a2', id: 'shown:k2', keys: ['claude:s2'] })])
      notices.look(false, lists(agent('a1'), agent('a2')))
      expect(state.redraws).toEqual([['a1', 'a2']])
    })

    it('found by its session under a new id, it takes that id in its place, and the file is told', () => {
      const { notices, state, calls } = back([kept({ agentId: 'old' }), asWho])
      notices.look(false, lists(agent('new', { session: 'claude:s1' })))
      expect(notices.stored().map((card) => card.agentId)).toEqual(['new', 'w1'])
      expect(notices.pending('old')).toBe(false)
      expect(state.changes).toBe(1)
      expect(calls).toEqual([['hold', 'new', 'shown:k1', asked('Orca')]])
      notices.ended('new')
      expect(calls.at(-1)).toEqual(['close', 'new', 'shown:k1'])
    })

    it('found by a pane when the agent names no session', () => {
      const { notices } = back([kept({ agentId: 'old', keys: ['claude:s1', 'herdr:w1:p1'] })])
      notices.look(false, lists(agent('new', { panes: ['herdr:w1:p1'] })))
      expect(notices.rows('m')).toEqual([row('new')])
    })

    // A /clear, or another agent started in that pane before the list came back: its session names it, not the pane.
    it('another session in the same pane is not its agent', () => {
      const { notices, state } = back([kept({ agentId: 'old', keys: ['claude:s1', 'herdr:w1:p1'] })])
      notices.look(false, lists(agent('new', { session: 'claude:s2', panes: ['herdr:w1:p1'] })))
      expect(notices.rows('m')).toEqual([])
      expect(state.redraws).toEqual([])
      expect(notices.pending('old')).toBe(true)
    })

    it('a Harness card looks among Harness agents alone, any other among the outside lists alone', () => {
      const own = back([kept({ host: 'harness' })])
      const outside = lists(agent('a1'))
      own.notices.look(false, outside)
      expect(outside.reads).toBe(0)
      expect(own.notices.rows('m')).toEqual([])
      own.notices.look(true, lists(agent('a1')))
      expect(own.notices.rows('m')).toEqual([row('a1')])
      const other = back([kept()])
      const harness = lists(agent('a1'))
      other.notices.look(true, harness)
      expect(harness.reads).toBe(0)
      expect(other.notices.rows('m')).toEqual([])
      other.notices.look(false, lists(agent('a1')))
      expect(other.notices.rows('m')).toEqual([row('a1')])
    })

    // A listed agent in a turn closed its restored card until 2026-11-27: Harness cannot tell from a turn whether the
    // person answered, so a list that says busy, as an older one did, changes nothing.
    it('a restored card found busy is kept and shown as a row', () => {
      const { notices, state, calls } = back([kept()])
      notices.look(false, lists({ ...agent('a1'), busy: true } as ListedAgent))
      expect(calls).toEqual([['hold', 'a1', 'shown:k1', asked('Orca')]])
      expect(notices.rows('m')).toEqual([row('a1')])
      expect(state.redraws).toEqual([['a1']])
      expect(state.changes).toBe(0)
    })

    it('not listed, it waits; with none waiting the lists are not read', () => {
      const { notices, state, calls } = back([kept()])
      const none = lists()
      notices.look(false, none)
      expect(none.reads).toBe(1)
      expect(calls).toEqual([])
      expect(state.changes).toBe(0)
      expect(state.redraws).toEqual([])
      expect(notices.pending('a1')).toBe(true)
      notices.look(false, lists(agent('a1')))
      const after = lists(agent('a1'))
      notices.look(false, after)
      expect(after.reads).toBe(0)
    })

    // The restored card is the older: shown, held, while the new one waits behind it with no ring.
    it('a new notice from an agent whose restored card waits under another id: that card joins its cards', () => {
      const { notices, calls, state } = back([kept({ agentId: 'old', line: W(1) })], { keys: { new: ['claude:s1'] } })
      expect(notices.notify(notice(W(2), 'new'))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting', quiet: false, rang: false } })
      expect(calls).toEqual([['hold', 'new', 'shown:k1', [{ key: 'notice', q: `${W(1)} (1/2)`, options: ['In Orca'] }]]])
      expect(state.redraws).toEqual([['new']])
      expect(notices.stored().map((card) => [card.agentId, card.id])).toEqual([['new', 'shown:k1'], ['new', qid(1)]])
      // Two other cards: the newest is kept (rule 2).
      const plain = back([kept({ agentId: 'old' })], { keys: { new: ['claude:s1'] } })
      expect(plain.notices.notify(notice(VPN, 'new')).result).toBe('shown')
      expect(plain.calls.map((c) => [c[0], c[1], c[2]])).toEqual([['close', 'new', 'shown:k1'], ['ask', 'new', qid(1)]])
      expect(plain.notices.stored()).toHaveLength(1)
    })

    // Shortly after a restart, before a look finds its agent, its restored cards are its own by their keys, as its notify
    // finds them.
    it('a list or a done of its agent finds it by its keys before a look does', () => {
      const rig = back([kept({ agentId: 'old', line: W(1) })])
      const caller = { agentId: 'new', keys: ['claude:s1'] }
      const other = { agentId: 'new', keys: ['claude:s2'] }
      expect(rig.notices.list(caller).map(({ id, line }) => [id, line])).toEqual([['k1', W(1)]])
      expect(rig.notices.list(other)).toEqual([])
      expect(rig.notices.done(other, 'k1')).toBe(0)
      expect(rig.notices.done(caller, 'k1')).toBe(1)
      expect(rig.notices.pending('old')).toBe(false)
      expect(rig.calls).toEqual([['close', 'old', 'shown:k1']])
    })

    it('listedAgent and noticeKeys name a session the same way', () => {
      const named = { engine: 'claude', sessionId: 's1', paneKeys: ['herdr:p'] }
      const listed = listedAgent('x', named)
      expect(listed).toStrictEqual({ agentId: 'x', session: 'claude:s1', panes: ['herdr:p'] })
      expect(listed.session).toBe(noticeKeys(named)[0])
      expect(listedAgent('x', { engine: 'claude' }).session).toBeUndefined()
    })
  })
})

// docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md: an agent keeps up to five waiting cards and one other,
// and the dial shows one of them, its oldest waiting card, with its place. Each notice of an agent comes a minute after
// its last, past the agent's own limit.
describe('several cards an agent', () => {
  type Rig = ReturnType<typeof desk>
  /** [agentId]'s notice of [line], then the clock a minute on. */
  const say = ({ notices, state }: Rig, line: string, agentId = 'a') => {
    const outcome = notices.notify(notice(line, agentId))
    state.at += 61_000
    return outcome
  }
  const card = (q: string) => [{ key: 'notice', q, options: ['In Orca'] }]
  const row = (text: string, agentId = 'a') => ({ agentId, machineId: 'm', question: true, text })
  const lines = ({ notices }: Rig, agentId = 'a') => notices.list(by(agentId)).map(({ line }) => line)
  const clear = ({ calls, state }: Rig) => {
    calls.length = 0
    state.redraws.length = 0
  }

  it('keeps five waiting cards an agent, and a sixth drops the oldest', () => {
    const rig = desk()
    for (let n = 1; n <= 5; n++) expect(say(rig, W(n)).result).toBe('shown')
    clear(rig)
    expect(say(rig, W(6)).result).toBe('shown')
    expect(lines(rig)).toEqual([W(2), W(3), W(4), W(5), W(6)])
    expect(NOTICE_WAITING_MAX).toBe(5)
    // The oldest was the card shown: the next comes up, held.
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), card(`${W(2)} (1/5)`)]])
    expect(rig.logs).toEqual(closeLog('dropped', 0, { dropped: 1 }))
  })

  it('a proceeding or plain card replaces only the other card', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, P(1))
    say(rig, W(2))
    clear(rig)
    say(rig, VPN)
    expect(lines(rig)).toEqual([W(1), W(2), VPN])
    expect(rig.notices.list(by('a')).map(({ kind }) => kind)).toEqual(['waiting', 'waiting', 'plain'])
    expect(rig.calls).toEqual([['close', 'a', qid(2)]])
  })

  it('the dial shows the oldest waiting card with its place', () => {
    const rig = desk()
    say(rig, W(1))
    expect(rig.calls).toEqual([['ask', 'a', qid(1), card(W(1))]])
    clear(rig)
    say(rig, W(2))
    expect(rig.calls).toEqual([['hold', 'a', qid(1), card(`${W(1)} (1/2)`)]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(rig.notices.rows('m')).toEqual([row(`${W(1)} (1/2)`)])
    expect(rig.notices.shown('a')).toEqual({ id: cid(1), kind: 'waiting' })
    // Its other card alone is asked; a waiting card then takes the dial, rung, and the other card's question closes.
    const other = desk()
    say(other, P(1))
    say(other, W(2))
    expect(other.calls).toEqual([
      ['ask', 'a', qid(1), card(P(1))], ['close', 'a', qid(1)], ['ask', 'a', qid(2), card(`${W(2)} (1/2)`)],
    ])
    expect(other.state.redraws).toEqual([])
    expect(other.notices.shown('a')).toEqual({ id: cid(2), kind: 'waiting' })
    expect(other.notices.rows('m')).toEqual([row(`${W(2)} (1/2)`)])
  })

  it('the place never pushes the line past 239 bytes', () => {
    const long = `${W(1)} ${'x'.repeat(217)}`
    expect(Buffer.byteLength(long)).toBe(239)
    const rig = desk()
    say(rig, long)
    say(rig, W(2))
    const cut = `${W(1)} ${'x'.repeat(208)}… (1/2)`
    expect(Buffer.byteLength(cut)).toBe(239)
    expect(rig.calls.at(-1)).toEqual(['hold', 'a', qid(1), card(cut)])
    expect(rig.notices.rows('m')).toEqual([row(cut)])
    expect(lines(rig)).toEqual([long, W(2)])
  })

  // A close frame takes only an asked question off a Harness Pro: a card held there, a drawer row, stays until the
  // drawer is replaced.
  it('an agent\'s last card going is followed by a drawer replace without its row', () => {
    const held = desk()
    held.state.present.add('a')
    say(held, W(1))
    clear(held)
    expect(held.notices.done(by('a'), cid(1))).toBe(1)
    expect(held.calls).toEqual([['close', 'a', qid(1)]])
    expect(held.state.redraws).toEqual([['a']])
    expect(held.notices.rows('m')).toEqual([])
    const asked = desk()
    say(asked, W(1))
    say(asked, VPN, 'b')
    clear(asked)
    asked.notices.ended('a')
    expect(asked.state.redraws).toEqual([['a']])
    expect(asked.notices.rows('m')).toEqual([row(VPN, 'b')])
  })

  it('closing the card shown brings the next up without a ring', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, W(2))
    clear(rig)
    expect(rig.notices.done(by('a'), cid(1))).toBe(1)
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), card(W(2))]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(rig.notices.rows('m')).toEqual([row(W(2))])
    expect(rig.logs).toEqual(closeLog('done', 0, { done: 1 }))
    // A dial that attaches holds it too.
    clear(rig)
    rig.notices.attached()
    expect(rig.calls).toEqual([['hold', 'a', qid(2), card(W(2))]])
    // The other card, when the last waiting card goes.
    const other = desk()
    say(other, P(1))
    say(other, W(2))
    clear(other)
    expect(other.notices.done(by('a'), cid(2))).toBe(1)
    expect(other.calls).toEqual([['close', 'a', qid(2)], ['hold', 'a', qid(1), card(P(1))]])
    expect(other.state.redraws).toEqual([['a']])
  })

  // Only a card that reaches the dial now rings, so only it takes one of the hour's twenty; its agent's own limits
  // apply to every card.
  it('a card queued behind another takes none of the hour', () => {
    const rig = desk()
    expect(say(rig, W(1))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting', quiet: false, rang: true } })
    for (let n = 2; n <= 20; n++) {
      say(rig, VPN, `o${n}`)
      rig.notices.ended(`o${n}`)
    }
    expect(say(rig, W(1), 'b').result).toBe('limited')
    expect(say(rig, W(2))).toEqual({ result: 'shown', card: { id: cid(21), kind: 'waiting', quiet: false, rang: false } })
  })

  it('done names only the caller\'s cards', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, W(2), 'b')
    say(rig, W(3))
    clear(rig)
    const changes = rig.state.changes
    expect(rig.notices.done(by('a'), cid(2))).toBe(0)
    expect(rig.notices.done(by('a'), 'ffffffff')).toBe(0)
    expect(rig.calls).toEqual([])
    expect(rig.state.changes).toBe(changes)
    expect(rig.notices.done(by('a'), 'all')).toBe(2)
    expect(rig.notices.pending('a')).toBe(false)
    expect(rig.calls.map((c) => [c[0], c[1]])).toEqual([['close', 'a'], ['close', 'a']])
    expect(lines(rig, 'b')).toEqual([W(2)])
    expect(rig.logs).toEqual([...closeLog('done', 0, { done: 1 }), ...closeLog('done', 0, { done: 2 })])
  })

  it('an id stays the card\'s through a rouse and a place change', () => {
    const rig = desk()
    rig.state.present.add('a')
    say(rig, W(1))
    say(rig, W(2))
    expect(rig.calls).toEqual([['hold', 'a', qid(1), card(W(1))], ['hold', 'a', qid(1), card(`${W(1)} (1/2)`)]])
    clear(rig)
    expect(rig.notices.rouse('a')).toEqual({ id: cid(1), kind: 'waiting', present: true })
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['ask', 'a', qid(1, 3), card(`${W(1)} (1/2)`)]])
    expect(rig.notices.shown('a')).toEqual({ id: cid(1), kind: 'waiting' })
    expect(rig.notices.list(by('a')).map(({ id }) => id)).toEqual([cid(1), cid(2)])
    clear(rig)
    expect(rig.notices.done(by('a'), cid(1))).toBe(1)
    expect(rig.calls).toEqual([['close', 'a', qid(1, 3)], ['hold', 'a', qid(2), card(W(2))]])
  })

  // Diego, 2026-11-30: the person's words from the dial that reached an agent answer all it asked, its waiting cards too.
  it('plain voice closes every card of its agent, and no other agent\'s', () => {
    const rig = desk({ hosts: { a: 'ghostty', b: 'ghostty' } })
    say(rig, W(1))
    say(rig, W(2))
    say(rig, P(3))
    say(rig, W(4), 'b')
    clear(rig)
    rig.notices.spoken('a')
    expect(rig.ends).toEqual([
      ['a', cid(1), 'waiting', 'spoken'], ['a', cid(2), 'waiting', 'spoken'], ['a', cid(3), 'proceeding', 'spoken'],
    ])
    expect(lines(rig)).toEqual([])
    expect(lines(rig, 'b')).toEqual([W(4)])
    expect(rig.state.redraws).toEqual([['a']])
  })

  // Words sent into a pane are answered ok whatever came of them, and its turn's start does not say who wrote them.
  it('plain voice closes no card of a Harness agent', () => {
    const rig = desk({ host: 'harness' })
    say(rig, W(1))
    say(rig, P(2))
    clear(rig)
    rig.notices.spoken('a')
    expect(lines(rig)).toEqual([W(1), P(2)])
    expect(rig.calls).toEqual([])
    expect(rig.ends).toEqual([])
  })

  it('plain voice to an agent with no card changes and writes nothing', () => {
    const rig = desk({ host: 'ghostty' })
    say(rig, W(1))
    clear(rig)
    const { changes } = rig.state
    rig.notices.spoken('b')
    expect(lines(rig)).toEqual([W(1)])
    expect(rig.state.changes).toBe(changes)
    expect(rig.state.redraws).toEqual([])
    expect(rig.calls).toEqual([])
    expect(rig.logs).toEqual([])
  })

  // Diego, 2026-11-30: `/clear` or `/new` in a pane keeps the agent and changes its session, so what the session before
  // asked is over.
  describe('a new conversation in the same pane', () => {
    const KEYS = { a: ['claude:S1', '%1'] }
    const inPane = (over: Parameters<typeof desk>[0] = {}) => desk({ host: 'harness', keys: KEYS, ...over })
    /** The core's agents as a look is given them, and how many times it read them. */
    const listing = (...agents: ListedAgent[]) => {
      const read = Object.assign(() => { read.reads += 1; return agents }, { reads: 0 })
      return read
    }
    const a = (session?: string): ListedAgent => ({ agentId: 'a', panes: ['%1'], ...(session && { session }) })

    it('ends every card of the session before, of every kind, with one drawer replace', () => {
      const rig = inPane({ keys: { ...KEYS, b: ['claude:S9'] } })
      say(rig, W(1))
      say(rig, P(2))
      say(rig, W(3), 'b')
      clear(rig)
      rig.notices.look(true, listing(a('claude:S2'), { agentId: 'b', session: 'claude:S9', panes: [] }))
      expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'cleared'], ['a', cid(2), 'proceeding', 'cleared']])
      expect(lines(rig)).toEqual([])
      expect(lines(rig, 'b')).toEqual([W(3)])
      expect(rig.calls).toEqual([['close', 'a', qid(1)], ['close', 'a', qid(2)]])
      expect(rig.state.redraws).toEqual([['a']])
    })

    it('keeps what the new session asked already, which comes up', () => {
      const keys = { a: ['claude:S1'] }
      const rig = inPane({ keys })
      say(rig, W(1))
      keys.a = ['claude:S2']
      say(rig, W(2))
      clear(rig)
      rig.notices.look(true, listing(a('claude:S2')))
      expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'cleared']])
      expect(lines(rig)).toEqual([W(2)])
      expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), [{ key: 'notice', q: W(2), options: ['In Harness'] }]]])
    })

    it.each<[string, ListedAgent[]]>([
      ['no session on the entry', [a()]],
      ['another engine\'s session', [a('codex:T1')]],
      ['an engine whose name starts as the card\'s', [a('claude2:S2')]],
      ['the same session', [a('claude:S1')]],
      ['an agent not listed', [{ agentId: 'b', session: 'claude:S2', panes: ['%1'] }]],
    ])('ends nothing for %s', (_, agents) => {
      const rig = inPane()
      say(rig, W(1))
      clear(rig)
      const { changes } = rig.state
      const read = listing(...agents)
      rig.notices.look(true, read)
      expect(read.reads).toBe(1)
      expect(lines(rig)).toEqual([W(1)])
      expect([rig.calls, rig.ends, rig.logs, rig.state.redraws]).toEqual([[], [], [], []])
      expect(rig.state.changes).toBe(changes)
    })

    // An outside `/clear` says so itself (`session-end`): no list of the outside sources ends a card.
    it('ends nothing for an outside card', () => {
      const rig = inPane({ host: 'orca' })
      say(rig, W(1))
      const read = listing(a('claude:S2'))
      rig.notices.look(false, read)
      rig.notices.look(true, read)
      expect(read.reads).toBe(0)
      expect(lines(rig)).toEqual([W(1)])
    })

    it('ends nothing, and reads no list, for cards with no session key', () => {
      for (const own of [[], ['%1']]) {
        const rig = inPane({ keys: { a: own } })
        say(rig, W(1))
        const read = listing(a('claude:S2'))
        rig.notices.look(true, read)
        expect(read.reads).toBe(0)
        expect(lines(rig)).toEqual([W(1)])
      }
    })

    it('a card ended leaves no list to read', () => {
      const rig = inPane()
      say(rig, W(1))
      const read = listing(a('claude:S2'))
      rig.notices.look(true, read)
      rig.notices.look(true, read)
      expect(read.reads).toBe(1)
      expect(rig.ends).toHaveLength(1)
    })

    // It was on no dial yet, so it must not show for a moment before it goes.
    it('a restored card found under another session ends, never held', () => {
      const NOW = 1_800_000_000_000
      const restored: StoredNotice[] = [{ agentId: 'a', keys: ['claude:S1'], id: qid(9), line: W(9), host: 'harness', at: NOW - 60_000 }]
      const rig = inPane({ clock: NOW, restored })
      rig.notices.look(true, listing(a('claude:S2')))
      expect(rig.ends).toEqual([['a', cid(9), 'waiting', 'cleared']])
      expect(rig.calls).toEqual([['close', 'a', qid(9)]])
      expect(rig.state.redraws).toEqual([])
      expect(rig.notices.stored()).toEqual([])
      // Found under its own, it is a row as before.
      const same = inPane({ clock: NOW, restored })
      same.notices.look(true, listing(a('claude:S1')))
      expect(same.ends).toEqual([])
      expect(same.calls.map(([call, , id]) => [call, id])).toEqual([['hold', qid(9)]])
    })
  })

  // Rule 5 (the PM, after the final review): an other card closes, as before, at the person's own next prompt to its
  // agent; a waiting card stays until its agent closes it.
  it('the person\'s prompt closes the other card alone', () => {
    const rig = desk()
    say(rig, P(1))
    say(rig, W(2))
    clear(rig)
    rig.notices.prompted(by('a'), 'person')
    expect(lines(rig)).toEqual([W(2)])
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), card(W(2))]])
    expect(rig.ends).toEqual([['a', cid(1), 'proceeding', 'prompted']])
    clear(rig)
    rig.notices.prompted(by('a'), 'person')
    rig.notices.prompted(by('b'), 'person')
    expect(rig.calls).toEqual([])
    expect(lines(rig)).toEqual([W(2)])
    // A restored card not yet re-found is its caller's by its keys.
    const NOW = 1_800_000_000_000
    const back = desk({ clock: NOW, restored: [{ agentId: 'old', keys: ['claude:s1'], id: 'shown:k1', line: VPN, host: 'orca', at: NOW - 60_000 }] })
    back.notices.prompted({ agentId: 'new', keys: ['claude:s1'] }, 'person')
    expect(back.notices.pending('old')).toBe(false)
  })

  // Who wrote it changes the word a close keeps, and nothing of what closes.
  it.each([['person', 'prompted', 'typed'], ['dial', 'said', 'voice'], ['turn', 'turned', 'turn']] as const)(
    'a prompt by %s ends its other card as %s, counted as %s, and leaves its waiting one', (who, end, reason) => {
      const rig = desk()
      say(rig, W(1))
      say(rig, P(2))
      rig.notices.prompted(by('a'), who)
      expect(rig.ends).toEqual([['a', cid(2), 'proceeding', end]])
      expect(rig.notices.closes()).toEqual(went({ [reason]: 1 }))
      expect(lines(rig)).toEqual([W(1)])
    })

  // Diego, 2026-11-30: a prompt the person is known to have typed answers all its agent asked, its waiting cards too.
  it('a typed prompt closes every card of its agent, and no other agent\'s', () => {
    const rig = desk({ hosts: { a: 'ghostty', b: 'ghostty' } })
    say(rig, W(1))
    say(rig, W(2))
    say(rig, VPN)
    say(rig, W(4), 'b')
    clear(rig)
    rig.notices.typed(by('a'))
    expect(rig.ends).toEqual([
      ['a', cid(1), 'waiting', 'typed'], ['a', cid(2), 'waiting', 'typed'], ['a', cid(3), 'plain', 'typed'],
    ])
    expect(rig.notices.closes()).toEqual(went({ typed: 3 }))
    expect(lines(rig)).toEqual([])
    expect(lines(rig, 'b')).toEqual([W(4)])
    // With one replace: nothing that was behind the card shown comes up.
    expect(rig.calls.map(([call, , id]) => [call, id])).toEqual([['close', qid(1)], ['close', qid(2)], ['close', qid(3)]])
    expect(rig.state.redraws).toEqual([['a']])
  })

  // A pane's start does not say who wrote it (P4): what closes there is what did before.
  it('a typed prompt closes no card of a Harness agent', () => {
    const rig = desk({ host: 'harness' })
    say(rig, W(1))
    say(rig, P(2))
    clear(rig)
    const { changes } = rig.state
    rig.notices.typed(by('a'))
    expect(lines(rig)).toEqual([W(1), P(2)])
    expect(rig.state.changes).toBe(changes)
    expect(rig.calls).toEqual([])
    expect(rig.ends).toEqual([])
  })

  it('a typed prompt to an agent with no card changes and writes nothing', () => {
    const rig = desk()
    say(rig, W(1))
    clear(rig)
    const { changes } = rig.state
    rig.notices.typed(by('b'))
    expect(lines(rig)).toEqual([W(1)])
    expect(rig.state.changes).toBe(changes)
    expect([rig.state.redraws, rig.calls, rig.logs]).toEqual([[], [], []])
  })

  // As the devices run the two: a session taken up in a pane may have rung outside it before, and the card it rang there is
  // its caller's by its keys.
  it('a typed prompt takes its caller\'s restored outside card, and leaves its pane\'s other card to the person\'s prompt', () => {
    const NOW = 1_800_000_000_000
    const rig = desk({
      host: 'harness', clock: NOW,
      restored: [{ agentId: 'old', keys: ['claude:s1'], id: 'shown:k1', line: W(9), host: 'orca', at: NOW - 60_000 }],
    })
    const caller = { agentId: 'a', keys: ['claude:s1'] }
    const [waiting, other] = [W(1), P(2)].map((line) => say(rig, line).card!.id)
    rig.notices.typed(caller)
    expect(rig.ends).toEqual([['old', 'k1', 'waiting', 'typed']])
    rig.notices.prompted(caller, 'person')
    expect(rig.ends.slice(1)).toEqual([['a', other, 'proceeding', 'prompted']])
    expect(rig.notices.list(caller).map(({ id }) => id)).toEqual([waiting])
  })

  // A press that began before it is sent as pinned, and no second one is let in meanwhile.
  it('a typed prompt leaves a card\'s claim to its release', () => {
    const rig = desk()
    const { id } = say(rig, W(1)).card!
    const release = rig.notices.claim(id)
    rig.notices.typed(by('a'))
    expect(lines(rig)).toEqual([])
    expect(rig.notices.claim(id)).toBeUndefined()
    release!()
    expect(rig.notices.claim(id)).toBeTypeOf('function')
  })

  it('ids are unique among pending cards', () => {
    const rig = desk({ uuids: ['3f9a1c2e-0001', '3f9a1c2e-0002', '0b1c2d3e-0003'] })
    expect(say(rig, W(1)).card?.id).toBe('3f9a1c2e')
    expect(say(rig, W(2), 'b').card?.id).toBe('0b1c2d3e')
    expect(rig.notices.stored().map(({ id }) => id)).toEqual(['shown:3f9a1c2e-0001', 'shown:0b1c2d3e-0003'])
  })

  it('twenty across agents, the oldest dropped first', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, W(2))
    for (let n = 3; n <= 20; n++) say(rig, VPN, `o${n}`)
    clear(rig)
    expect(say(rig, VPN, 'o21').result).toBe('shown')
    // Its agent's next card comes up, held.
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), card(W(2))], ['ask', 'o21', qid(21), card(VPN)]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(rig.notices.stored()).toHaveLength(20)
  })

  it('restore keeps several cards an agent', () => {
    const NOW = 1_800_000_000_000
    const who = { name: 'api', engine: 'claude', machine: 'Mac mini' }
    const kept = (n: number): StoredNotice =>
      ({ agentId: 'a', keys: [], id: qid(n), line: W(n), host: 'orca', who, at: NOW - 60_000 * (4 - n) })
    const rig = desk({ clock: NOW, restored: [kept(1), kept(2), kept(3)] })
    expect(lines(rig)).toEqual([W(1), W(2), W(3)])
    expect(rig.notices.rows('m')).toEqual([row(`${W(1)} (1/3)`)])
    rig.notices.attached()
    expect(rig.calls).toEqual([['hold', 'a', qid(1), card(`${W(1)} (1/3)`)]])
    clear(rig)
    rig.notices.done(by('a'), cid(1))
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), card(`${W(2)} (1/2)`)]])
  })

  it('a tap on an unlisted caller\'s card ends it alone', () => {
    const rig = desk({ who: { name: 'api', engine: 'claude', machine: 'Mac mini' } })
    say(rig, W(1))
    say(rig, W(2))
    clear(rig)
    rig.notices.tapped('a')
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), card(W(2))]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(lines(rig)).toEqual([W(2)])
    // A listed caller's tap opens its app: its card stays.
    const listed = desk()
    say(listed, W(1))
    clear(listed)
    listed.notices.tapped('a')
    listed.notices.tapped('none')
    expect(listed.calls).toEqual([])
    expect(lines(listed)).toEqual([W(1)])
  })

  it('rouse asks only the card shown, when it is quiet', () => {
    // A rung card shown, and one queued behind it while the person is there: neither is quiet.
    const rig = desk()
    say(rig, W(1))
    rig.state.present.add('a')
    expect(say(rig, W(2)).card?.quiet).toBe(false)
    clear(rig)
    expect(rig.notices.rouse('a')).toBeUndefined()
    rig.notices.done(by('a'), cid(1))
    clear(rig)
    expect(rig.notices.rouse('a')).toBeUndefined()
    expect(rig.calls).toEqual([])
    // A quiet card that lost the dial to a waiting card is not asked as it comes back up.
    const other = desk()
    other.state.present.add('a')
    expect(say(other, P(1)).card?.quiet).toBe(true)
    other.state.present.clear()
    say(other, W(2))
    other.notices.done(by('a'), cid(2))
    clear(other)
    expect(other.notices.quiet('a')).toBe(false)
    expect(other.notices.rouse('a')).toBeUndefined()
    expect(other.calls).toEqual([])
  })

  it('a restored card found for an agent with cards joins them under the caps', () => {
    const NOW = 1_800_000_000_000
    const restored = (line: string): StoredNotice =>
      ({ agentId: 'old', keys: ['claude:s1'], id: 'shown:k1', line, host: 'orca', at: NOW - 60_000 })
    const listed = (): ListedAgent[] => [{ agentId: 'new', session: 'claude:s1', panes: [] }]
    // Two waiting cards: both kept; the restored one is the older, so it is shown, held, and the live one's question
    // closes.
    const rig = desk({ clock: NOW, restored: [restored(W(1))] })
    say(rig, W(2), 'new')
    clear(rig)
    rig.notices.look(false, listed)
    expect(lines(rig, 'new')).toEqual([W(1), W(2)])
    expect(rig.calls).toEqual([['close', 'new', qid(1)], ['hold', 'new', 'shown:k1', card(`${W(1)} (1/2)`)]])
    expect(rig.state.redraws).toEqual([['new']])
    // Two other cards: the newest is kept (rule 2), and the dial is left as it was.
    const plain = desk({ clock: NOW, restored: [restored(VPN)] })
    say(plain, P(2), 'new')
    clear(plain)
    plain.notices.look(false, listed)
    expect(lines(plain, 'new')).toEqual([P(2)])
    expect(plain.calls).toEqual([['close', 'new', 'shown:k1']])
    expect(plain.state.redraws).toEqual([])
  })
})

// A turn start no longer closes a card (2026-11-27), so a card nobody closes goes when it is 24 hours old, by one timer
// at the oldest card's due time.
describe('a card goes at 24 hours', () => {
  type Rig = ReturnType<typeof desk>
  const DAY = 24 * 3_600_000
  const HOUR = 3_600_000
  const card = (q: string) => [{ key: 'notice', q, options: ['In Orca'] }]
  const lines = ({ notices }: Rig, agentId = 'a') => notices.list(by(agentId)).map(({ line }) => line)
  const live = ({ state }: Rig) => state.timers.filter((timer) => timer.live)
  /** Time passes by [ms], the wall clock and the timers alike; each timer due by then fires, the soonest first. */
  const pass = (rig: Rig, ms: number) => {
    rig.state.clock += ms
    rig.state.at += ms
    rig.state.ticks += ms
    for (;;) {
      const next = live(rig).filter(({ due }) => due <= rig.state.ticks).sort((a, b) => a.due - b.due)[0]
      if (!next) return
      next.live = false
      next.run()
    }
  }
  const clear = ({ calls, state, logs }: Rig) => {
    calls.length = 0
    state.redraws.length = 0
    logs.length = 0
  }

  it('a live card goes at 24 hours', () => {
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    clear(rig)
    pass(rig, DAY - 1)
    expect(lines(rig)).toEqual([W(1)])
    expect(rig.calls).toEqual([])
    const changes = rig.state.changes
    pass(rig, 1)
    expect(lines(rig)).toEqual([])
    expect(rig.calls).toEqual([['close', 'a', qid(1)]])
    expect(rig.state.changes).toBeGreaterThan(changes)
    expect(rig.logs).toEqual(closeLog('expired', rig.state.clock, { expired: 1 }))
  })

  it('two cards an hour apart go an hour apart', () => {
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    pass(rig, HOUR)
    rig.notices.notify(notice(W(2), 'b'))
    pass(rig, DAY - HOUR)
    expect(lines(rig, 'a')).toEqual([])
    expect(lines(rig, 'b')).toEqual([W(2)])
    pass(rig, HOUR - 1)
    expect(lines(rig, 'b')).toEqual([W(2)])
    pass(rig, 1)
    expect(lines(rig, 'b')).toEqual([])
    expect(live(rig)).toEqual([])
  })

  it('a card done before its time leaves no timer that ends another', () => {
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    pass(rig, HOUR)
    rig.notices.notify(notice(W(2), 'b'))
    expect(live(rig).map(({ due }) => due)).toEqual([DAY])
    rig.notices.done(by('a'), cid(1))
    // One timer at a time, now at b's card's due time.
    expect(live(rig).map(({ due }) => due)).toEqual([DAY + HOUR])
    pass(rig, DAY - 1)
    expect(lines(rig, 'b')).toEqual([W(2)])
    pass(rig, 1)
    expect(lines(rig, 'b')).toEqual([])
  })

  it('a clock moved on by a sleep ends every aged card at the next fire', () => {
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    pass(rig, HOUR)
    rig.notices.notify(notice(W(2), 'b'))
    // Asleep two days: the wall clock moved on, the timers did not.
    rig.state.clock += 2 * DAY
    clear(rig)
    pass(rig, DAY - HOUR)
    expect(lines(rig, 'a')).toEqual([])
    expect(lines(rig, 'b')).toEqual([])
    expect(rig.logs).toEqual([
      ...closeLog('expired', rig.state.clock, { expired: 1 }), ...closeLog('expired', rig.state.clock, { expired: 2 }),
    ])
    expect(live(rig)).toEqual([])
  })

  // Node's timers do not run on in a sleep, so the timer can fire a day late: what the wall clock says is a day old goes
  // first.
  it('a card a day old by the wall clock goes before a notify, a list or an attach, its timer held back by a sleep', () => {
    const listed = desk()
    listed.notices.notify(notice(W(1), 'a'))
    listed.state.clock += DAY
    clear(listed)
    expect(lines(listed)).toEqual([])
    expect(listed.calls).toEqual([['close', 'a', qid(1)]])
    expect(listed.logs).toEqual(closeLog('expired', listed.state.clock, { expired: 1 }))
    expect(live(listed)).toEqual([])
    // The next card reaches the dial, rung: the one it would have waited behind is gone.
    const told = desk()
    told.notices.notify(notice(W(1), 'a'))
    told.state.clock += DAY
    told.state.at += 61_000
    clear(told)
    expect(told.notices.notify(notice(W(2), 'a')).card?.rang).toBe(true)
    expect(told.calls).toEqual([['close', 'a', qid(1)], ['ask', 'a', qid(2), card(W(2))]])
    expect(live(told).map(({ ms }) => ms)).toEqual([DAY])
    const attached = desk()
    attached.notices.notify(notice(W(1), 'a'))
    attached.state.clock += DAY
    clear(attached)
    attached.notices.attached()
    expect(attached.calls).toEqual([['close', 'a', qid(1)]])
  })

  it('no card, no timer', () => {
    expect(live(desk())).toEqual([])
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    expect(live(rig)).toHaveLength(1)
    rig.notices.done(by('a'), 'all')
    expect(live(rig)).toEqual([])
    const away = desk({ connected: false })
    away.notices.notify(notice(W(1), 'a'))
    expect(away.state.timers).toEqual([])
  })

  // A clock set back leaves a card ahead of it: the timer waits a day at most, then looks again, never one past what a
  // timer holds, which would fire at once and again.
  it('a card ahead of the clock waits a day at most for the next look', () => {
    const NOW = 1_800_000_000_000
    const rig = desk({ clock: NOW, restored: [{ agentId: 'a', keys: [], id: qid(1), line: W(1), host: 'orca', at: NOW + 30 * DAY }] })
    expect(live(rig).map(({ ms }) => ms)).toEqual([DAY])
    pass(rig, DAY)
    expect(lines(rig)).toEqual([W(1)])
    expect(live(rig).map(({ ms }) => ms)).toEqual([DAY])
  })

  it('the next card comes up without a ring when the one shown expires', () => {
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    pass(rig, 61_000)
    rig.notices.notify(notice(W(2), 'a'))
    clear(rig)
    pass(rig, DAY - 61_000)
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), card(W(2))]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(rig.notices.rows('m')).toEqual([{ agentId: 'a', machineId: 'm', question: true, text: W(2) }])
    pass(rig, 61_000)
    expect(lines(rig)).toEqual([])
  })
})

// services/devices.ts ends each card's wait on the person by why it went: answered only when its agent closed it.
describe('closed is told once for each card that goes, with why', () => {
  type Rig = ReturnType<typeof desk>
  /** [agentId]'s notice of [line], then the clock a minute on. */
  const say = ({ notices, state }: Rig, line: string, agentId = 'a') => {
    notices.notify(notice(line, agentId))
    state.at += 61_000
  }
  // a's first card, the desk it is on, and what ends it, for every end there is.
  const ENDS = {
    done: [W(1), 'waiting', {}, (rig) => { rig.notices.done(by('a'), cid(1)) }],
    sixth: [W(1), 'waiting', {}, (rig) => { for (let n = 2; n <= 6; n++) say(rig, W(n)) }],
    // Its second card is queued, so the hour's twenty still holds the others'.
    full: [W(1), 'waiting', {}, (rig) => {
      say(rig, W(2))
      for (let n = 3; n <= 21; n++) say(rig, VPN, `o${n}`)
    }],
    replaced: [P(1), 'proceeding', {}, (rig) => say(rig, P(2))],
    prompted: [P(1), 'proceeding', {}, (rig) => rig.notices.prompted(by('a'), 'person')],
    said: [P(1), 'proceeding', {}, (rig) => rig.notices.prompted(by('a'), 'dial')],
    turned: [P(1), 'proceeding', { host: 'harness' }, (rig) => rig.notices.prompted(by('a'), 'turn')],
    typed: [W(1), 'waiting', {}, (rig) => rig.notices.typed(by('a'))],
    spoken: [W(1), 'waiting', {}, (rig) => rig.notices.spoken('a')],
    replied: [W(1), 'waiting', {}, (rig) => { rig.notices.replied(cid(1)) }],
    clarified: [W(1), 'waiting', {}, (rig) => { rig.notices.clarified(cid(1)) }],
    tapped: [W(1), 'waiting', { who: { name: 'api', engine: 'claude', machine: 'Mac mini' } }, (rig) => rig.notices.tapped('a')],
    gone: [W(1), 'waiting', {}, (rig) => rig.notices.ended('a')],
    detached: [W(1), 'waiting', { host: 'harness' }, (rig) => rig.notices.detached()],
    cleared: [W(1), 'waiting', { host: 'harness', keys: { a: ['claude:S1'] } }, (rig) =>
      rig.notices.look(true, () => [{ agentId: 'a', session: 'claude:S2', panes: [] }])],
    expired: [W(1), 'waiting', {}, (rig) => {
      rig.state.clock += 24 * 3_600_000
      for (const timer of rig.state.timers.filter(({ live }) => live)) {
        timer.live = false
        timer.run()
      }
    }],
  } satisfies Record<NoticeEnd, [string, string, Parameters<typeof desk>[0], (rig: Rig) => void]>

  it.each(Object.entries(ENDS))('%s', (end, [line, kind, opts, ending]) => {
    const rig = desk(opts)
    say(rig, line)
    expect(rig.ends).toEqual([])
    ending(rig)
    expect(rig.ends.filter(([, id]) => id === cid(1))).toEqual([['a', cid(1), kind, end]])
    // Gone, it is not told again as the rest of its agent's cards go.
    rig.notices.ended('a')
    expect(rig.ends.filter(([, id]) => id === cid(1))).toEqual([['a', cid(1), kind, end]])
  })

  const REASON: Record<NoticeEnd, NoticeReason> = {
    done: 'done', prompted: 'typed', typed: 'typed', said: 'voice', spoken: 'voice', replied: 'voice', clarified: 'clarify',
    turned: 'turn', gone: 'gone', detached: 'gone', tapped: 'gone', cleared: 'gone', expired: 'expired', sixth: 'dropped', full: 'dropped', replaced: 'dropped',
  }

  // Diego, 2026-11-30: every close keeps its reason, in fixed words, so that what took a card can be read from the log.
  it.each(Object.entries(ENDS))('%s keeps its reason, logged and counted, with nothing of the card', (end, [line, , opts, ending]) => {
    const reason = REASON[end as NoticeEnd]
    const rig = desk({ ...opts, keys: { a: ['claude:sess-7f3a', '%1'] } })
    say(rig, line)
    expect(rig.logs).toEqual([])
    expect(rig.notices.closes()).toEqual(went({}))
    ending(rig)
    expect(rig.logs).toEqual(closeLog(reason, rig.state.clock, { [reason]: 1 }))
    expect(rig.notices.closes()).toEqual(went({ [reason]: 1 }))
    expect(rig.logs.filter((said) => [line, cid(1), 'sess-7f3a', '%1', 'api'].some((own) => said.includes(own)))).toEqual([])
  })

  it.each(Object.keys(ENDS) as NoticeEnd[])('%s says whether the person answered', (end) => {
    expect(NOTICE_REASON[end]).toBe(REASON[end])
    expect(noticeAnswered(end)).toBe(
      ['done', 'prompted', 'said', 'turned', 'typed', 'spoken', 'replied'].includes(end))
  })

  // Built from local time, so a day is the person's day whatever the zone the test runs in.
  it('a new local day starts the day\'s counts at zero, not the counts since the start', () => {
    const rig = desk({ clock: new Date(2026, 10, 30, 23, 59).getTime() })
    say(rig, W(1))
    say(rig, W(2), 'b')
    rig.notices.done(by('a'), cid(1))
    const before = rig.notices.closes()
    rig.state.clock = new Date(2026, 11, 1, 0, 1).getTime()
    rig.notices.ended('b')
    expect(rig.logs).toEqual([
      '[device] notice · done',
      '[device] notices · day 2026-11-30 · done 1 · typed 0 · voice 0 · clarify 0 · turn 0 · gone 0 · expired 0 · dropped 0',
      '[device] notice · gone',
      '[device] notices · day 2026-12-01 · done 0 · typed 0 · voice 0 · clarify 0 · turn 0 · gone 1 · expired 0 · dropped 0',
    ])
    expect(before).toEqual(went({ done: 1 }))
    expect(rig.notices.closes()).toEqual(went({ done: 1, gone: 1 }))
  })

  it('a card that moves to its agent\'s new id is not told, nor is a close of a card that is not there', () => {
    const NOW = 1_800_000_000_000
    const rig = desk({ clock: NOW, restored: [{ agentId: 'old', keys: ['claude:s1'], id: qid(1), line: W(1), host: 'orca', at: NOW - 60_000 }] })
    rig.notices.look(false, () => [{ agentId: 'new', session: 'claude:s1', panes: [] }])
    rig.notices.done(by('new'), 'ffffffff')
    rig.notices.done(by('old'), cid(1))
    expect(rig.ends).toEqual([])
    rig.notices.done(by('new'), cid(1))
    expect(rig.ends).toEqual([['new', cid(1), 'waiting', 'done']])
  })

  // docs/plans/2026-12-01-waiting-answered-counts-design.md: what a waiting card became is read from its end and from
  // whether the person prompted its agent since it was shown.
  describe('a waiting card keeps whether its agent\'s person prompted it', () => {
    const NOW = 1_800_000_000_000
    const DAY = 24 * 3_600_000
    const WHO = { name: 'api', engine: 'codex', machine: 'Mac mini' }
    const kept = (n: number, over: Partial<StoredNotice> = {}): StoredNotice =>
      ({ agentId: 'a', keys: [], id: qid(n), line: W(n), host: 'orca', at: NOW - 60_000, ...over })
    const marks = ({ notices }: Rig) => notices.stored().map(({ prompted }) => prompted)

    it('a prompt marks every waiting card of its agent, once', () => {
      const rig = desk()
      for (let n = 1; n <= 3; n++) say(rig, W(n))
      say(rig, W(4), 'b')
      expect(marks(rig)).toEqual([false, false, false, false])
      const changes = rig.state.changes
      rig.calls.length = 0
      rig.notices.prompted(by('a'), 'person')
      expect(marks(rig)).toEqual([true, true, true, false])
      expect(rig.state.changes).toBe(changes + 1)
      rig.notices.prompted(by('a'), 'person')
      expect(marks(rig)).toEqual([true, true, true, false])
      expect(rig.state.changes).toBe(changes + 1)
      expect(rig.calls).toEqual([])
      expect(rig.gone).toEqual([])
    })

    it('one before the card, or another agent\'s, marks nothing', () => {
      const rig = desk()
      rig.notices.prompted(by('a'), 'person')
      say(rig, W(1))
      expect(marks(rig)).toEqual([false])
      rig.notices.prompted(by('b'), 'person')
      expect(marks(rig)).toEqual([false])
    })

    // A card can be found by an agent that is not its session's: one back from a restart by its pane, where another session
    // runs now, or taken over by a Harness agent, whose turn start names no session and cannot tell who started it.
    it.each<[string, string[], 'person' | 'turn', NoticeEnd]>([
      ['a Harness agent\'s turn', [], 'turn', 'turned'],
      ['another session\'s in its pane', ['claude:s2', 'herdr:w1:p1'], 'person', 'prompted'],
    ])('%s marks nothing, and still closes the other card', (_, keys, who, end) => {
      const shown = { agentId: 'old', keys: ['claude:s1', 'herdr:w1:p1'], prompted: false }
      const rig = desk({ clock: NOW, restored: [kept(1, shown), kept(2, { ...shown, line: P(2), prompted: undefined })] })
      rig.notices.prompted({ agentId: keys.length > 0 ? 'new' : 'old', keys }, who)
      expect(marks(rig)).toEqual([false])
      expect(rig.ends).toEqual([['old', cid(2), 'proceeding', end]])
    })

    it('a caller no list holds names no key: its session\'s prompt marks its card, whatever keys it has by then', () => {
      const rig = desk({ who: WHO })
      say(rig, W(1))
      rig.notices.prompted({ agentId: 'a', keys: ['codex:s1', 'herdr:w1:p1'] }, 'person')
      expect(marks(rig)).toEqual([true])
    })

    it.each([['proceeding', P(1)], ['plain', VPN]] as const)('a %s card carries none', (kind, line) => {
      const rig = desk()
      say(rig, line)
      expect(rig.notices.stored()[0]).not.toHaveProperty('prompted')
      rig.notices.prompted(by('a'), 'person')
      const card = { kind, host: 'orca', keys: [], who: undefined, prompted: undefined }
      expect(rig.gone).toEqual([['a', { ...card, id: cid(1), at: 0 }, 'prompted']])
      // A file that says otherwise changes nothing, for a card back from it or one that aged out.
      const back = desk({ clock: NOW, restored: [kept(1, { line, prompted: true, at: NOW - DAY }), kept(2, { line, prompted: true })] })
      expect(back.notices.stored()).toHaveLength(1)
      expect(back.notices.stored()[0]).not.toHaveProperty('prompted')
      back.notices.done(by('a'), 'all')
      expect(back.gone).toEqual([
        ['a', { ...card, id: cid(1), at: NOW - DAY }, 'expired'],
        ['a', { ...card, id: cid(2), at: NOW - 60_000 }, 'done'],
      ])
    })

    it.each(Object.entries(ENDS).filter(([, [, kind]]) => kind === 'waiting'))('%s is told once, with what the card kept', (end, [line, , opts, ending]) => {
      const { host = 'orca', who }: NonNullable<Parameters<typeof desk>[0]> = opts
      for (const prompted of [false, true]) {
        const rig = desk({ ...opts, keys: { a: ['claude:s1'] }, clock: 5_000 })
        say(rig, line)
        if (prompted) rig.notices.prompted({ agentId: 'a', keys: ['claude:s1'] }, 'person')
        ending(rig)
        rig.notices.ended('a')
        expect(rig.gone.filter(([, { id }]) => id === cid(1))).toEqual([
          ['a', { id: cid(1), kind: 'waiting', host, keys: ['claude:s1'], who, at: 5_000, prompted }, end],
        ])
      }
    })

    it('it is kept over a restore', () => {
      const cards = [kept(1, { prompted: true }), kept(2, { prompted: false })]
      const rig = desk({ clock: NOW, restored: cards })
      expect(rig.notices.stored()).toStrictEqual(cards)
      expect(rig.state.changes).toBe(0)
      rig.notices.prompted(by('a'), 'person')
      expect(marks(rig)).toEqual([true, true])
      expect(rig.state.changes).toBe(1)
    })

    it('an older CLI\'s card keeps none', () => {
      const rig = desk({ clock: NOW, restored: [kept(1)] })
      rig.notices.prompted(by('a'), 'person')
      expect(rig.notices.stored()).toStrictEqual([kept(1)])
      expect(rig.state.changes).toBe(0)
      rig.notices.done(by('a'), cid(1))
      expect(rig.gone).toEqual([
        ['a', { id: cid(1), kind: 'waiting', host: 'orca', keys: [], who: undefined, at: NOW - 60_000, prompted: undefined }, 'done'],
      ])
    })

    it('one aged out at a restore is told, with what it kept', () => {
      const at = NOW - DAY
      const rig = desk({ clock: NOW, restored: [
        kept(1, { agentId: 'h', keys: ['claude:s1'], host: 'harness', at, prompted: true }),
        kept(2, { agentId: 'o', keys: ['codex:s2'], at, prompted: false }),
        kept(3, { agentId: 'w', host: '', who: WHO, at }),
        kept(4, { at: at + 1, prompted: true }),
      ] })
      expect(rig.gone).toEqual([
        ['h', { id: cid(1), kind: 'waiting', host: 'harness', keys: ['claude:s1'], who: undefined, at, prompted: true }, 'expired'],
        ['o', { id: cid(2), kind: 'waiting', host: 'orca', keys: ['codex:s2'], who: undefined, at, prompted: false }, 'expired'],
        ['w', { id: cid(3), kind: 'waiting', host: '', keys: [], who: WHO, at, prompted: undefined }, 'expired'],
      ])
      expect(rig.notices.stored().map(({ id }) => id)).toEqual([qid(4)])
      expect(rig.logs).toEqual(['[device] notices · restored 1 · aged out 3'])
      expect(rig.state.changes).toBe(1)
      expect(rig.calls).toEqual([])
    })

    it('a restored card is found by its keys under a new id', () => {
      const rig = desk({ clock: NOW, restored: [kept(1, { agentId: 'old', keys: ['claude:s1'], prompted: false })] })
      const caller = { agentId: 'new', keys: ['claude:s1'] }
      rig.notices.prompted(caller, 'person')
      expect(marks(rig)).toEqual([true])
      rig.notices.done(caller, cid(1))
      expect(rig.gone).toEqual([
        ['old', { id: cid(1), kind: 'waiting', host: 'orca', keys: ['claude:s1'], who: undefined, at: NOW - 60_000, prompted: true }, 'done'],
      ])
    })

    // docs/plans/2026-11-30-notice-reply-design.md, "Counts". To mark and to close are two things: while a card's words are
    // on their way to its agent a start may be theirs, so it closes nothing, and the person spoke all the same.
    describe('beside what else a prompt and the dial\'s words close', () => {
      const S1 = { agentId: 'a', keys: ['claude:s1'] }
      /** A card in each kind of agent it is counted by, and the prompt's caller. */
      const KINDS = {
        claude: [{ keys: ['claude:s1'] }, S1],
        codex: [{ keys: ['codex:s1'] }, { agentId: 'a', keys: ['codex:s1'] }],
        claude_pane: [{ keys: ['claude:s1'], host: 'harness' }, S1],
        other: [{ keys: [], host: '', who: { ...WHO, engine: '' } }, by('a')],
      } as const satisfies Record<string, readonly [Partial<StoredNotice>, { agentId: string; keys: readonly string[] }]>
      const ROWS = Object.entries(KINDS) as Array<[string, readonly [{ keys: readonly string[]; host?: string; who?: typeof WHO }, { agentId: string; keys: readonly string[] }]]>

      it.each(ROWS.flatMap(([kind, row]) => (['person', 'dial'] as const).map((who) => [kind, who, row] as const)))(
        '%s: a start by %s while a card\'s words are on their way marks its waiting cards, and closes none', (_, who, [{ keys, ...caller }, start]) => {
          const rig = desk({ ...caller, keys: { a: [...keys] } })
          say(rig, W(1))
          say(rig, P(2))
          say(rig, W(3))
          const changes = rig.state.changes
          rig.calls.length = 0
          rig.notices.prompted(start, who, true)
          expect(marks(rig)).toEqual([true, undefined, true])
          expect(rig.state.changes).toBe(changes + 1)
          expect(rig.ends).toEqual([])
          expect(rig.calls).toEqual([])
          // A second one changes nothing; once they are over, the next closes the other card.
          rig.notices.prompted(start, who, true)
          expect(rig.state.changes).toBe(changes + 1)
          rig.notices.prompted(start, who)
          expect(rig.ends.map(([, id, kind]) => [id, kind])).toEqual([[cid(2), 'proceeding']])
          // What it kept is what each end is told, and comes back after a restart.
          expect(desk({ restored: rig.notices.stored() }).notices.stored().map(({ prompted }) => prompted)).toEqual([true, true])
          rig.notices.replied(cid(1))
          rig.notices.spoken('a')
          expect(rig.gone.slice(1).filter(([, { prompted }]) => !prompted)).toEqual([])
        })

      it.each(ROWS)('%s: before them, each end of the dial\'s words is told that nobody prompted', (_, [{ keys, ...caller }]) => {
        const rig = desk({ ...caller, keys: { a: [...keys] } })
        say(rig, W(1))
        rig.notices.replied(cid(1))
        expect(rig.gone.map(([, { prompted }, end]) => [prompted, end])).toEqual([[false, 'replied']])
      })

      it('another agent\'s, and another session\'s of this one, mark nothing while they are on their way, nor close', () => {
        const rig = desk({ keys: { a: ['claude:s1'] } })
        say(rig, W(1))
        say(rig, P(2))
        rig.notices.prompted({ agentId: 'b', keys: ['claude:s9'] }, 'person', true)
        rig.notices.prompted({ agentId: 'a', keys: ['claude:s2'] }, 'person', true)
        expect(marks(rig)).toEqual([false, undefined])
        expect(rig.ends).toEqual([])
      })

      describe('back from a restart, its session in no list', () => {
        const back = (over: Partial<StoredNotice>) => desk({ clock: NOW, restored: [
          kept(1, { ...over, prompted: false }), kept(2, { ...over, line: P(2) }), kept(3, { ...over, line: VPN })] })
        /** The session, as its hook names it. */
        const own = { agentId: 'a', keys: ['claude:s1'] }
        /** The same as a list that does not hold it knows it. */
        const unlisted = by('a')

        it.each([['under its own id', 'a'], ['under the id of the row it had', 'old']])(
          'kept %s: its own prompt marks the waiting one, and closes the plain and the proceeding one', (_, agentId) => {
            const rig = back({ agentId, keys: ['claude:s1'] })
            rig.notices.prompted(own, 'person')
            expect(marks(rig)).toEqual([true])
            expect(rig.ends.map(([, id]) => id)).toEqual([cid(2), cid(3)])
          })

        it.each([['under its own id', 'a'], ['under the id of the row it had', 'old']])(
          'kept %s: while a card\'s words are on their way its own prompt only marks', (_, agentId) => {
            const rig = back({ agentId, keys: ['claude:s1'] })
            rig.notices.prompted(own, 'person', true)
            expect(marks(rig)).toEqual([true, undefined, undefined])
            expect(rig.ends).toEqual([])
          })

        // Found by the list alone, and it holds none: what was typed is not told to be that card's. On doubt it stays.
        it.each<[string, Partial<StoredNotice>]>([
          ['claude', { keys: ['claude:s1'] }], ['codex', { keys: ['codex:s1'] }],
          ['claude under the id of the row it had', { agentId: 'old', keys: ['claude:s1'] }],
          ['a pane\'s', { keys: ['claude:s1'], host: 'harness' }],
          ['a caller\'s no list held', { keys: [], host: '', who: WHO }],
          ['a caller\'s that named no engine', { keys: [], host: '', who: { ...WHO, engine: '' } }],
        ])('a typed prompt closes none of them: %s', (_, over) => {
          const rig = back(over)
          rig.notices.typed(unlisted)
          expect(rig.ends).toEqual([])
          expect(rig.notices.stored()).toHaveLength(3)
        })

        it('a typed prompt of its session, listed again, closes each', () => {
          const rig = back({ keys: ['claude:s1'] })
          rig.notices.typed(own)
          expect(rig.ends.map(([, id, , end]) => [id, end])).toEqual([[cid(1), 'typed'], [cid(2), 'typed'], [cid(3), 'typed']])
        })

        it('a typed prompt of its session, listed since, closes a card its caller\'s no list held', () => {
          const rig = back({ keys: [], host: '', who: WHO })
          rig.notices.typed(own)
          expect(rig.ends.map(([, id, , end]) => [id, end])).toEqual([[cid(1), 'typed'], [cid(2), 'typed'], [cid(3), 'typed']])
        })

        // A pane alone ties them to it, where another session runs now: what was typed to that one answers none of them.
        it.each<[string, (rig: Rig, next: { agentId: string; keys: string[] }) => unknown]>([
          ['found by its pane', () => {}],
          ['taken over as that one rang', (rig, { agentId }) => say(rig, W(4), agentId)],
          ['given to its pane\'s agent while that named no session', ({ notices }, { agentId, keys: [, pane] }) =>
            notices.look(false, () => [{ agentId, panes: [pane] }])],
        ])('a typed prompt of another session closes none of them: %s', (_, first) => {
          const next = { agentId: 'b', keys: ['claude:s2', 'herdr:w1:p1'] }
          const over = { keys: ['claude:s1', 'herdr:w1:p1'] }
          const rig = desk({ clock: NOW, hosts: { b: 'herdr' }, keys: { b: next.keys },
            restored: [kept(1, { ...over, prompted: false }), kept(2, { ...over, line: P(2) })] })
          first(rig, next)
          rig.notices.typed(next)
          // Its own goes, and no other.
          expect(rig.ends.filter(([, id]) => [cid(1), cid(2)].includes(id))).toEqual([])
          expect(rig.notices.stored().map(({ id }) => id)).toEqual([qid(1), qid(2)])
        })
      })

      it('a typed prompt closes a card shown since the start whose caller no list holds, as before', () => {
        const rig = desk({ host: '', who: WHO })
        say(rig, W(1))
        rig.notices.typed(by('a'))
        expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'typed']])
      })
    })

    it('a rouse keeps it', () => {
      const rig = desk({ clock: 5_000 })
      rig.state.present.add('a')
      say(rig, W(1))
      rig.notices.prompted(by('a'), 'person')
      rig.state.clock += 60_000
      rig.notices.rouse('a')
      expect(rig.notices.stored()[0]).toMatchObject({ id: qid(1, 2), prompted: true })
      rig.notices.done(by('a'), cid(1))
      expect(rig.gone).toEqual([
        ['a', { id: cid(1), kind: 'waiting', host: 'orca', keys: [], who: undefined, at: 5_000, prompted: true }, 'done'],
      ])
    })
  })
})

// Diego, 2026-11-30 (docs/plans/2026-11-30-notice-reply-design.md, "A card's life"): a dial that says `needs` shows every
// card as a row of its own, so each has a state of its own there, which no other card of its agent touches, beside the
// marks that feed every other dial.
describe('a card\'s own need, for a dial that says needs', () => {
  type Rig = ReturnType<typeof desk>
  const MIN = 61_000
  const NOW = 1_800_000_000_000
  const WHO = { name: 'staging-api', engine: 'claude', machine: 'Mac mini' }
  /** [agentId]'s notice of [line], then the clock a minute on. */
  const say = ({ notices, state }: Rig, line: string, agentId = 'a') => {
    const outcome = notices.notify(notice(line, agentId))
    state.at += MIN
    return outcome
  }
  /** Each row's card, and since when it is new there. */
  const news = ({ notices }: Rig) => notices.needCards().map(({ id, newAt }) => [id, newAt])
  /** How many of the hour's twenty are left: rings of other agents, each gone again, until one is refused. */
  const hourLeft = ({ notices }: Rig) => {
    let n = 0
    while (notices.notify(notice(VPN, `left${n}`)).result === 'shown') {
      notices.ended(`left${n}`)
      n += 1
    }
    return n
  }
  const kept = (over: Partial<StoredNotice> = {}): StoredNotice =>
    ({ agentId: 'a', keys: ['claude:S1'], id: qid(90), line: W(90), host: 'orca', at: NOW - 60_000, ...over })

  it('a row is the card\'s own line, with the session that rang and who its caller is', () => {
    const rig = desk({ needs: true, clock: NOW, hosts: { h: 'harness' }, keys: {
      a: ['claude:S1', 'herdr:w1:p1'], b: ['codex:T1'], c: ['opencode:O1', '%1'], d: ['%2'], e: ['%3', 'claude:S2'],
      f: ['claude:'], h: ['claude:H1'],
    } })
    say(rig, W(1))
    say(rig, W(2))
    for (const agentId of ['b', 'c', 'd', 'e', 'f', 'h']) say(rig, VPN, agentId)
    expect(rig.notices.needCards()).toEqual([
      { id: cid(1), agentId: 'a', line: W(1), kind: 'waiting', host: 'orca', engine: 'claude', session: 'claude:S1', at: NOW, newAt: 0 },
      { id: cid(2), agentId: 'a', line: W(2), kind: 'waiting', host: 'orca', engine: 'claude', session: 'claude:S1', at: NOW, newAt: MIN },
      { id: cid(3), agentId: 'b', line: VPN, kind: 'plain', host: 'orca', engine: 'codex', session: 'codex:T1', at: NOW, newAt: 2 * MIN },
      { id: cid(4), agentId: 'c', line: VPN, kind: 'plain', host: 'orca', at: NOW, newAt: 3 * MIN },
      { id: cid(5), agentId: 'd', line: VPN, kind: 'plain', host: 'orca', at: NOW, newAt: 4 * MIN },
      { id: cid(6), agentId: 'e', line: VPN, kind: 'plain', host: 'orca', at: NOW, newAt: 5 * MIN },
      { id: cid(7), agentId: 'f', line: VPN, kind: 'plain', host: 'orca', at: NOW, newAt: 6 * MIN },
      { id: cid(8), agentId: 'h', line: VPN, kind: 'plain', host: 'harness', engine: 'claude', session: 'claude:H1', at: NOW, newAt: 7 * MIN },
    ])
    const unlisted = desk({ needs: true, who: WHO })
    say(unlisted, W(1))
    expect(unlisted.notices.needCards()).toEqual(
      [{ id: cid(1), agentId: 'a', line: W(1), kind: 'waiting', host: 'orca', who: WHO, at: 0, newAt: 0 }])
  })

  it('card answers the card of that id, and none for an id no card has', () => {
    const rig = desk({ needs: true })
    say(rig, W(1))
    say(rig, P(2))
    expect(rig.notices.card(cid(2))).toEqual(
      { id: cid(2), agentId: 'a', line: P(2), kind: 'proceeding', host: 'orca', at: 0, newAt: MIN })
    rig.notices.done(by('a'), cid(2))
    expect(rig.notices.card(cid(2))).toBeUndefined()
  })

  it('two waiting cards of an agent are both new, both rang, and take two of the hour\'s twenty', () => {
    const rig = desk({ needs: true })
    expect(say(rig, W(1))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting', quiet: false, rang: true } })
    expect(say(rig, W(2))).toEqual({ result: 'shown', card: { id: cid(2), kind: 'waiting', quiet: false, rang: true } })
    expect(news(rig)).toEqual([[cid(1), 0], [cid(2), MIN]])
    expect(hourLeft(rig)).toBe(18)
  })

  it('with no such dial the second waiting card rings nothing and takes none of the hour', () => {
    const rig = desk()
    expect(say(rig, W(1)).card?.rang).toBe(true)
    expect(say(rig, W(2)).card?.rang).toBe(false)
    expect(hourLeft(rig)).toBe(19)
  })

  it('the hour\'s twenty refuse a card behind another, as it would ring', () => {
    const rig = desk({ needs: true })
    say(rig, W(1))
    expect(hourLeft(rig)).toBe(19)
    expect(say(rig, W(2)).result).toBe('limited')
    expect(news(rig)).toEqual([[cid(1), 0]])
  })

  it.each([['a waiting card', W(2)], ['a proceeding one', P(2)]])(
    '%s behind another, shown while the person is with its agent, is quiet', (_, line) => {
      const rig = desk({ needs: true })
      say(rig, W(1))
      rig.state.present.add('a')
      expect(say(rig, line).card?.rang).toBe(false)
      expect(news(rig)).toEqual([[cid(1), 0], [cid(2), undefined]])
      expect(hourLeft(rig)).toBe(19)
      expect(rig.notices.quiet('a')).toBe(true)
      expect(rig.notices.quiet('b')).toBe(false)
      // Without that dial the card the others show is the one that counts, and that one rang.
      rig.state.needs = false
      expect(rig.notices.quiet('a')).toBe(false)
    })

  // P3: it asks nothing of the person, so it rings there and takes no screen, which its row says by its kind.
  it('a proceeding card behind a waiting one is new too, and rang', () => {
    const rig = desk({ needs: true })
    say(rig, W(1))
    expect(say(rig, P(2)).card).toEqual({ id: cid(2), kind: 'proceeding', quiet: false, rang: true })
    expect(rig.notices.needCards().map(({ kind, newAt }) => [kind, newAt])).toEqual([['waiting', 0], ['proceeding', MIN]])
  })

  describe('a quiet card at its turn\'s end', () => {
    it('one behind a card that rang is roused apart from the card shown, under its id, once', () => {
      const rig = desk({ needs: true })
      say(rig, W(1))
      rig.state.present.add('a')
      say(rig, W(2))
      rig.state.present.clear()
      rig.calls.length = 0
      rig.state.redraws.length = 0
      expect(rig.notices.rouse('a')).toBeUndefined()
      expect(rig.notices.rouseNeeds('a')).toEqual([{ id: cid(2), kind: 'waiting', present: false }])
      expect(news(rig)).toEqual([[cid(1), 0], [cid(2), 2 * MIN]])
      expect(rig.notices.quiet('a')).toBe(false)
      expect(rig.calls).toEqual([])
      expect(rig.state.redraws).toEqual([])
      rig.state.at += MIN
      expect(rig.notices.rouseNeeds('a')).toEqual([])
      expect(news(rig)).toEqual([[cid(1), 0], [cid(2), 2 * MIN]])
      expect(hourLeft(rig)).toBe(18)
    })

    it.each([['before', true], ['after', false]])('the card shown is rouse\'s alone, the rest asked %s it', (_, before) => {
      const rig = desk({ needs: true })
      rig.state.present.add('a')
      say(rig, W(1))
      say(rig, W(2))
      say(rig, P(3))
      say(rig, W(4), 'b')
      rig.state.present.clear()
      const rest = [{ id: cid(2), kind: 'waiting', present: false }, { id: cid(3), kind: 'proceeding', present: false }]
      if (before) expect(rig.notices.rouseNeeds('a')).toEqual(rest)
      expect(rig.notices.rouse('a')).toEqual({ id: cid(1), kind: 'waiting', present: true })
      if (!before) expect(rig.notices.rouseNeeds('a')).toEqual(rest)
      expect(news(rig)).toEqual([[cid(1), 4 * MIN], [cid(2), 4 * MIN], [cid(3), 4 * MIN], [cid(4), 3 * MIN]])
      expect(rig.notices.quiet('a')).toBe(false)
      // b's ring and the three roused.
      expect(hourLeft(rig)).toBe(16)
    })

    // Silent as it came up, for the other dials, so their rouse leaves it: its own need is still quiet.
    it('one that came up is roused', () => {
      const rig = desk({ needs: true })
      say(rig, W(1))
      rig.state.present.add('a')
      say(rig, W(2))
      rig.notices.done(by('a'), cid(1))
      rig.state.present.clear()
      expect(rig.notices.quiet('a')).toBe(true)
      expect(rig.notices.rouse('a')).toBeUndefined()
      expect(rig.notices.rouseNeeds('a')).toEqual([{ id: cid(2), kind: 'waiting', present: false }])
      expect(news(rig)).toEqual([[cid(2), 2 * MIN]])
    })

    it('each takes one of the hour\'s twenty, the oldest first, and with none left stays quiet', () => {
      const rig = desk({ needs: true })
      say(rig, W(1))
      rig.state.present.add('a')
      say(rig, W(2))
      say(rig, W(3))
      for (let n = 0; n < 18; n++) {
        expect(rig.notices.notify(notice(VPN, `o${n}`)).result).toBe('shown')
        rig.notices.ended(`o${n}`)
      }
      expect(rig.notices.rouseNeeds('a')).toEqual([{ id: cid(2), kind: 'waiting', present: false }])
      expect(rig.notices.rouseNeeds('a')).toEqual([])
      expect(news(rig)).toEqual([[cid(1), 0], [cid(2), 3 * MIN], [cid(3), undefined]])
      expect(rig.notices.quiet('a')).toBe(true)
      rig.state.at += 3_600_000
      expect(rig.notices.rouseNeeds('a')).toEqual([{ id: cid(3), kind: 'waiting', present: false }])
    })

    it('with no such dial none is roused, and each stays quiet until one is there', () => {
      const rig = desk()
      say(rig, W(1))
      rig.state.present.add('a')
      say(rig, W(2))
      rig.state.present.clear()
      expect(rig.notices.rouseNeeds('a')).toEqual([])
      expect(news(rig)).toEqual([[cid(1), 0], [cid(2), undefined]])
      expect(hourLeft(rig)).toBe(19)
      rig.state.needs = true
      expect(rig.notices.quiet('a')).toBe(true)
      rig.state.at += 3_600_000
      expect(rig.notices.rouseNeeds('a')).toEqual([{ id: cid(2), kind: 'waiting', present: false }])
    })

    it('covered by another question, the card shown and the rest are new as that one closes', () => {
      const rig = desk({ needs: true })
      rig.state.present.add('a')
      say(rig, W(1))
      say(rig, W(2))
      rig.state.held.add('a')
      rig.notices.rouse('a')
      rig.notices.rouseNeeds('a')
      expect(rig.notices.card(cid(1))!.newAt).toBeUndefined()
      expect(rig.notices.card(cid(2))!.newAt).toBeUndefined()
      rig.state.held.delete('a')
      rig.state.at += MIN
      rig.notices.reask('a')
      expect(news(rig)).toEqual([[cid(1), 3 * MIN], [cid(2), 3 * MIN]])
    })
  })

  // O6: what was held back behind a question is new as that one closes, and rings then.
  describe('behind another question of its agent', () => {
    it('a card is no row, and is new once, as that question closes', () => {
      const rig = desk({ needs: true })
      rig.state.held.add('a')
      expect(say(rig, W(1)).card?.rang).toBe(true)
      say(rig, W(2))
      say(rig, W(3), 'b')
      expect(news(rig)).toEqual([[cid(3), 2 * MIN]])
      // A close that leaves another question open lets nothing out.
      rig.notices.reask('a')
      expect(rig.notices.card(cid(1))!.newAt).toBeUndefined()
      rig.state.held.delete('a')
      rig.notices.reask('a')
      const out = [[cid(1), 3 * MIN], [cid(2), 3 * MIN], [cid(3), 2 * MIN]]
      expect(news(rig)).toEqual(out)
      // The next question takes its rows away, and its close gives them back as they were.
      rig.state.held.add('a')
      expect(news(rig)).toEqual([[cid(3), 2 * MIN]])
      rig.state.held.delete('a')
      rig.state.at += MIN
      rig.notices.reask('a')
      expect(news(rig)).toEqual(out)
    })

    it('neither another card of its agent nor a dial that attaches makes it new', () => {
      const rig = desk({ needs: true })
      rig.state.held.add('a')
      say(rig, W(1))
      rig.state.held.delete('a')
      say(rig, W(2))
      rig.notices.attached()
      expect(news(rig)).toEqual([[cid(1), undefined], [cid(2), MIN]])
    })

    it('a quiet card stays quiet as that question closes', () => {
      const rig = desk({ needs: true })
      rig.state.held.add('a')
      rig.state.present.add('a')
      say(rig, W(1))
      rig.state.held.delete('a')
      rig.state.present.clear()
      rig.notices.reask('a')
      expect(news(rig)).toEqual([[cid(1), undefined]])
      expect(rig.notices.quiet('a')).toBe(true)
    })
  })

  // Shown behind another card with no such dial, it rang nothing: the close that makes it new is its first ring, which the
  // hour counts as it counts a rouse's.
  describe('one that rang nothing, behind another question of its agent', () => {
    /** W(1), which rang, and W(2), which rang nothing, behind that question; then a dial that says `needs`. */
    const plugged = () => {
      const rig = desk()
      rig.state.held.add('a')
      expect(say(rig, W(1)).card?.rang).toBe(true)
      expect(say(rig, W(2)).card?.rang).toBe(false)
      rig.state.needs = true
      return rig
    }
    /** That question closes. */
    const close = (rig: Rig) => {
      rig.state.held.delete('a')
      return rig.notices.reask('a')
    }

    it('takes one of the hour\'s twenty as that one closes, and is told of, once', () => {
      const rig = plugged()
      // A close that leaves another question open rings nothing.
      expect(rig.notices.reask('a')).toEqual([])
      expect(close(rig)).toEqual([{ id: cid(2), kind: 'waiting' }])
      expect(news(rig)).toEqual([[cid(1), 2 * MIN], [cid(2), 2 * MIN]])
      expect(rig.notices.reask('a')).toEqual([])
      expect(hourLeft(rig)).toBe(18)
    })

    it('stays a row that is not new with none of the hour left, till a later close', () => {
      const rig = plugged()
      expect(hourLeft(rig)).toBe(19)
      expect(close(rig)).toEqual([])
      expect(news(rig)).toEqual([[cid(1), 2 * MIN], [cid(2), undefined]])
      rig.state.at += 3_600_000
      expect(close(rig)).toEqual([{ id: cid(2), kind: 'waiting' }])
    })

    it('rings nothing, and takes none of the hour, with no such dial', () => {
      const rig = plugged()
      rig.state.needs = false
      expect(close(rig)).toEqual([])
      expect(news(rig)).toEqual([[cid(1), 2 * MIN], [cid(2), undefined]])
      expect(hourLeft(rig)).toBe(19)
    })

    it('one roused behind that question takes no second of the hour', () => {
      const rig = desk({ needs: true })
      rig.state.present.add('a')
      rig.state.held.add('a')
      say(rig, W(1))
      say(rig, W(2))
      rig.state.present.clear()
      rig.notices.rouse('a')
      rig.notices.rouseNeeds('a')
      expect(close(rig)).toEqual([])
      expect(news(rig)).toEqual([[cid(1), 2 * MIN], [cid(2), 2 * MIN]])
      expect(hourLeft(rig)).toBe(18)
    })
  })

  describe('after a restart', () => {
    const listed = (): ListedAgent[] => [{ agentId: 'a', session: 'claude:S1', panes: [] }]

    // It rang before the restart: its turn's end, a question's close and a dial that attaches all leave it.
    it('a restored card is a row once its agent is listed, never new', () => {
      const rig = desk({ needs: true, clock: NOW, restored: [
        kept(), kept({ id: qid(91), line: P(91) }), kept({ agentId: 'w', keys: [], id: qid(92), host: '', who: WHO }),
      ] })
      expect(news(rig)).toEqual([[cid(92), undefined]])
      rig.notices.look(false, listed)
      const rows = [[cid(90), undefined], [cid(91), undefined], [cid(92), undefined]]
      expect(news(rig)).toEqual(rows)
      expect(rig.notices.quiet('a')).toBe(false)
      expect(rig.notices.rouseNeeds('a')).toEqual([])
      rig.notices.reask('a')
      rig.notices.reask('w')
      rig.notices.attached()
      expect(news(rig)).toEqual(rows)
      expect(hourLeft(rig)).toBe(20)
    })

    it('a new card behind a restored one is new', () => {
      const rig = desk({ needs: true, clock: NOW, restored: [kept()], keys: { a: ['claude:S1'] } })
      expect(say(rig, W(1)).card).toEqual({ id: cid(1), kind: 'waiting', quiet: false, rang: true })
      expect(news(rig)).toEqual([[cid(90), undefined], [cid(1), 0]])
    })

    it('the file keeps nothing of it', () => {
      const rig = desk({ needs: true, keys: { a: ['claude:S1'] } })
      say(rig, W(1))
      rig.state.present.add('a')
      say(rig, W(2))
      expect(rig.notices.stored()).toStrictEqual([
        { agentId: 'a', keys: ['claude:S1'], id: qid(1), line: W(1), host: 'orca', at: 0, prompted: false },
        { agentId: 'a', keys: ['claude:S1'], id: qid(2), line: W(2), host: 'orca', at: 0, prompted: false },
      ])
    })
  })

  // P1: only the card of a caller no list holds goes by a tap. Two callers with no session in one folder share an agent.
  describe('a tap that names a row', () => {
    const twoCallers = () => {
      const rig = desk({ needs: true, who: WHO })
      say(rig, W(1))
      say(rig, W(2))
      return rig
    }

    it('ends that card, and no other of two callers with no session in one folder', () => {
      const rig = twoCallers()
      rig.notices.tapped('a', cid(2))
      expect(rig.ends).toEqual([['a', cid(2), 'waiting', 'tapped']])
      expect(news(rig)).toEqual([[cid(1), 0]])
    })

    it('ends nothing by an id no card has or another agent\'s, the card shown least of all', () => {
      const rig = twoCallers()
      rig.notices.tapped('a', 'ffffffff')
      rig.notices.tapped('a', '')
      rig.notices.tapped('b', cid(1))
      expect(rig.ends).toEqual([])
    })

    it('ends none of a listed caller', () => {
      const rig = desk({ needs: true })
      say(rig, W(1))
      rig.notices.tapped('a', cid(1))
      expect(rig.ends).toEqual([])
    })
  })

  // Two states a card, side by side: a dial that does not say `needs` sees nothing of the second one.
  it('the old dials\' marks do not move', () => {
    const run = (needs: boolean) => {
      const rig = desk({ needs, clock: NOW, hosts: { h: 'harness' }, keys: { r: ['claude:S1'], h: ['claude:H1', '%1'] },
        restored: [kept({ agentId: 'old' })] })
      const { notices, state } = rig
      const rows: unknown[] = []
      const step = (go: () => unknown) => {
        go()
        rows.push(notices.rows('m'))
      }
      const rouse = (agentId: string) => {
        notices.rouse(agentId)
        notices.rouseNeeds(agentId)
      }
      step(() => say(rig, W(1)))
      step(() => say(rig, W(2)))
      step(() => state.present.add('a').add('b'))
      step(() => say(rig, P(3)))
      step(() => say(rig, P(4), 'b'))
      step(() => say(rig, W(5), 'b'))
      step(() => say(rig, W(6), 'b'))
      step(() => state.present.clear())
      step(() => rouse('a'))
      step(() => rouse('b'))
      // The card behind it comes up in that change.
      step(() => notices.done(by('b'), cid(5)))
      step(() => state.held.add('c'))
      step(() => say(rig, W(7), 'c'))
      step(() => say(rig, W(8), 'c'))
      step(() => notices.attached())
      step(() => notices.reask('c'))
      step(() => state.held.delete('c'))
      step(() => notices.reask('c'))
      step(() => notices.reask('c'))
      step(() => say(rig, W(9), 'h'))
      step(() => say(rig, VPN, 'h'))
      step(() => say(rig, W(10), 'r'))
      step(() => notices.look(false, () => [{ agentId: 'r', session: 'claude:S1', panes: [] }]))
      step(() => notices.done(by('a'), cid(1)))
      step(() => rouse('a'))
      step(() => notices.prompted(by('b'), 'person'))
      step(() => notices.tapped('b'))
      step(() => notices.attached())
      step(() => notices.look(true, () => [{ agentId: 'h', session: 'claude:H1', panes: [] }]))
      step(() => say(rig, W(11), 'h'))
      step(() => notices.detached())
      step(() => notices.spoken('c'))
      for (const agentId of ['r', 'a', 'b']) step(() => notices.ended(agentId))
      // x's second card is the twenty-first, so it pushes out the one before it and comes up in that change. Each hour has
      // room for what a needs dial rings too.
      state.at += 3_600_000
      step(() => say(rig, W(12), 'x'))
      for (let n = 1; n <= 19; n++) step(() => say(rig, VPN, `o${n}`))
      state.at += 3_600_000
      step(() => say(rig, W(13), 'x'))
      return { rows, calls: rig.calls, redraws: state.redraws, counted: rig.counted, ends: rig.ends, logs: rig.logs, stored: notices.stored() }
    }
    const without = run(false)
    expect(run(true)).toEqual(without)
    expect(new Set(without.calls.map(([call]) => call))).toEqual(new Set(['ask', 'hold', 'close']))
  })
})

// Diego, 2026-11-30 (docs/plans/2026-11-30-notice-reply-design.md, "The pin" and "Two cards, two dials, two presses"): a
// press names a card by its id. What it answers is fixed as it begins, for the session that rang alone, and one send of a
// card is on its way at a time.
describe('a card is pinned and claimed for a reply', () => {
  type Rig = ReturnType<typeof desk>
  const MIN = 61_000
  const NOW = 1_800_000_000_000
  const GONE = { ok: false, why: 'gone' }
  const SENDING = { ok: false, why: 'sending' }
  const KEYS = { a: ['claude:S1', 'herdr:w1:p1'], b: ['codex:T1'], bare: [], pane: ['%2', 'claude:S2'], other: ['opencode:O1', '%1'] }
  const rigged = (over: Parameters<typeof desk>[0] = {}) => desk({ needs: true, host: 'ghostty', clock: NOW, keys: KEYS, ...over })
  /** [agentId]'s notice of [line], then both clocks a minute on. */
  const say = ({ notices, state }: Rig, line: string, agentId = 'a') => {
    notices.notify(notice(line, agentId))
    state.at += MIN
    state.clock += MIN
  }
  /** What a press on a's card W(n), the n-th drawn, is answered. */
  const pinned = (n: number) =>
    ({ ok: true, pin: { id: cid(n), agentId: 'a', engine: 'claude', session: 'claude:S1', line: W(n), at: NOW + (n - 1) * MIN } })
  const lines = ({ notices }: Rig, agentId = 'a') => notices.list(by(agentId)).map(({ line }) => line)
  /** That card's claim, which nobody else holds. */
  const claim = ({ notices }: Rig, id: string): (() => void) => {
    const release = notices.claim(id)
    expect(release).toBeTypeOf('function')
    return release!
  }

  it('a pin names the card\'s session, its line and when it rang, waiting or plain', () => {
    const rig = rigged()
    say(rig, W(1))
    say(rig, VPN, 'b')
    expect(rig.notices.pin(cid(1), 'a')).toStrictEqual(pinned(1))
    expect(rig.notices.pin(cid(2), 'b')).toStrictEqual(
      { ok: true, pin: { id: cid(2), agentId: 'b', engine: 'codex', session: 'codex:T1', line: VPN, at: NOW + MIN } })
  })

  it('a pin outlives its card and the agent\'s next one', () => {
    const rig = rigged()
    say(rig, W(1))
    const first = rig.notices.pin(cid(1), 'a')
    rig.notices.done(by('a'), cid(1))
    say(rig, W(2))
    expect(first).toStrictEqual(pinned(1))
    expect(rig.notices.pin(cid(1), 'a')).toEqual(GONE)
    expect(rig.notices.pin(cid(2), 'a')).toStrictEqual(pinned(2))
  })

  it('no pin of an id no card has, nor of another agent\'s card', () => {
    const rig = rigged()
    say(rig, W(1))
    say(rig, W(2), 'b')
    expect(rig.notices.pin('ffffffff', 'a')).toEqual(GONE)
    expect(rig.notices.pin(cid(1), 'b')).toEqual(GONE)
    expect(rig.notices.pin(cid(2), 'a')).toEqual(GONE)
  })

  // P3: it asks nothing of the person, so it has no buttons.
  it('no pin of a proceeding card', () => {
    const rig = rigged()
    say(rig, P(1))
    expect(rig.notices.pin(cid(1), 'a')).toEqual(GONE)
  })

  // P5: nothing would hold the words to the session that rang.
  it.each(['bare', 'pane', 'other'])('no pin of a card whose first key names no session of Claude Code or Codex (%s)', (agentId) => {
    const rig = rigged()
    say(rig, W(1), agentId)
    expect(rig.notices.pin(cid(1), agentId)).toEqual(GONE)
  })

  // P6: its send answers ok whatever came of the words, so a card pinned there would go on a guess. The dial draws it no
  // button, and one that presses all the same is refused here.
  it.each([['waiting', W(1)], ['plain', VPN]])('no pin of a Harness pane\'s %s card, an outside one\'s as before', (_, line) => {
    const rig = rigged({ hosts: { h: 'harness' }, keys: { ...KEYS, h: ['claude:H1', '%1'] } })
    say(rig, line, 'h')
    say(rig, line)
    expect(rig.notices.card(cid(1))!.session).toBe('claude:H1')
    expect(rig.notices.pin(cid(1), 'h')).toEqual(GONE)
    expect(rig.notices.pin(cid(2), 'a')).toStrictEqual(
      { ok: true, pin: { id: cid(2), agentId: 'a', engine: 'claude', session: 'claude:S1', line, at: NOW + MIN } })
  })

  it('no pin of a restored card until its agent is listed, then under that agent\'s id', () => {
    const rig = rigged({ restored: [{ agentId: 'old', keys: ['claude:S1'], id: qid(90), line: W(90), host: 'ghostty', at: NOW - MIN }] })
    expect(rig.notices.pin(cid(90), 'old')).toEqual(GONE)
    rig.notices.look(false, () => [{ agentId: 'a', session: 'claude:S1', panes: [] }])
    expect(rig.notices.pin(cid(90), 'old')).toEqual(GONE)
    expect(rig.notices.pin(cid(90), 'a')).toStrictEqual(
      { ok: true, pin: { id: cid(90), agentId: 'a', engine: 'claude', session: 'claude:S1', line: W(90), at: NOW - MIN } })
  })

  // Its row can leave the dial with the press on its way. Nobody answered it, so the press is not told so.
  it('a card behind another question of its agent is pinned', () => {
    const rig = rigged()
    say(rig, W(1))
    rig.state.held.add('a')
    expect(rig.notices.pin(cid(1), 'a')).toStrictEqual(pinned(1))
  })

  it('a press on a claimed card is told it is sending, on its agent\'s other card not', () => {
    const rig = rigged()
    say(rig, W(1))
    say(rig, W(2))
    const release = claim(rig, cid(1))
    expect(rig.notices.pin(cid(1), 'a')).toEqual(SENDING)
    expect(rig.notices.pin(cid(2), 'a')).toStrictEqual(pinned(2))
    // The card keeps its row while its words are on their way.
    expect(rig.notices.needCards().map(({ id }) => id)).toEqual([cid(1), cid(2)])
    release()
    expect(rig.notices.pin(cid(1), 'a')).toStrictEqual(pinned(1))
  })

  // A rouse gives the card's question a new id, and leaves the card its own.
  it('a card roused while claimed is still sending', () => {
    const rig = rigged()
    rig.state.present.add('a')
    say(rig, W(1))
    rig.state.present.clear()
    claim(rig, cid(1))
    expect(rig.notices.rouse('a')).toEqual({ id: cid(1), kind: 'waiting', present: true })
    expect(rig.notices.pin(cid(1), 'a')).toEqual(SENDING)
    expect(rig.notices.claim(cid(1))).toBeUndefined()
  })

  it('of two claims of a card one holds, until it is released', () => {
    const rig = rigged()
    say(rig, W(1))
    say(rig, W(2))
    const release = claim(rig, cid(1))
    expect(rig.notices.claim(cid(1))).toBeUndefined()
    claim(rig, cid(2))
    release()
    claim(rig, cid(1))
    expect(rig.notices.claim(cid(1))).toBeUndefined()
  })

  // A Voice whose card went while it recorded is sent all the same, and two of them not at once.
  it('a card gone is claimed as one there', () => {
    const rig = rigged()
    say(rig, W(1))
    rig.notices.done(by('a'), cid(1))
    const release = claim(rig, cid(1))
    expect(rig.notices.claim(cid(1))).toBeUndefined()
    expect(rig.notices.pin(cid(1), 'a')).toEqual(GONE)
    release()
    claim(rig, cid(1))
  })

  it('a card that goes while claimed leaves its claim', () => {
    const rig = rigged()
    say(rig, W(1))
    claim(rig, cid(1))
    rig.notices.ended('a')
    expect(rig.notices.claim(cid(1))).toBeUndefined()
  })

  it('a claim released twice lets go of no later one', () => {
    const rig = rigged()
    say(rig, W(1))
    const release = claim(rig, cid(1))
    release()
    const next = claim(rig, cid(1))
    release()
    expect(rig.notices.claim(cid(1))).toBeUndefined()
    expect(rig.notices.pin(cid(1), 'a')).toEqual(SENDING)
    next()
    expect(rig.notices.pin(cid(1), 'a')).toStrictEqual(pinned(1))
  })

  // A claim is in memory alone: after a restart its card is back as any other.
  it('a pin and a claim tell the dials nothing and write nothing', () => {
    const rig = rigged()
    say(rig, W(1))
    const { changes } = rig.state
    const stored = rig.notices.stored()
    rig.calls.length = 0
    rig.notices.pin(cid(1), 'a')
    const release = claim(rig, cid(1))
    expect(rig.notices.stored()).toStrictEqual(stored)
    release()
    expect(rig.state.changes).toBe(changes)
    expect(rig.calls).toEqual([])
    expect(rig.state.redraws).toEqual([])
    expect(rig.logs).toEqual([])
    expect(rig.ends).toEqual([])
  })

  it('replied takes that card alone, answered by voice', () => {
    const rig = rigged()
    say(rig, W(1))
    say(rig, W(2))
    say(rig, P(3))
    say(rig, VPN, 'b')
    rig.calls.length = 0
    expect(rig.notices.replied(cid(1))).toBe(true)
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'replied']])
    expect(lines(rig)).toEqual([W(2), P(3)])
    expect(lines(rig, 'b')).toEqual([VPN])
    // Its agent's next card comes up, held.
    expect(rig.calls.map(([call, , id]) => [call, id])).toEqual([['close', qid(1)], ['hold', qid(2)]])
    expect(rig.notices.replied(cid(4))).toBe(true)
    expect(rig.ends.at(-1)).toEqual(['b', cid(4), 'plain', 'replied'])
    expect(rig.notices.closes()).toEqual(went({ voice: 2 }))
  })

  it('replied of a card gone is false, and changes and writes nothing', () => {
    const rig = rigged()
    say(rig, W(1))
    say(rig, W(2))
    rig.notices.done(by('a'), cid(1))
    const { changes } = rig.state
    rig.calls.length = 0
    rig.logs.length = 0
    expect(rig.notices.replied(cid(1))).toBe(false)
    expect(lines(rig)).toEqual([W(2)])
    expect(rig.state.changes).toBe(changes)
    expect(rig.calls).toEqual([])
    expect(rig.logs).toEqual([])
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'done']])
  })

  // The send lets go of its card once it has ended it, so no press comes between the two.
  it('replied leaves the card\'s claim to its release', () => {
    const rig = rigged()
    say(rig, W(1))
    const release = claim(rig, cid(1))
    expect(rig.notices.replied(cid(1))).toBe(true)
    expect(rig.notices.claim(cid(1))).toBeUndefined()
    release()
    claim(rig, cid(1))
  })
})

// Diego, 2026-12-01 (docs/plans/2026-11-30-notice-reply-design.md, "Clarify's turn"): Clarify takes its card and has the
// agent ask again in its own app, so it changes nothing of what may ring.
describe('Clarify reached an agent', () => {
  type Rig = ReturnType<typeof desk>
  const MIN = 61_000
  const ring = ({ notices }: Rig, line: string, agentId = 'a') => notices.notify(notice(line, agentId))

  it('clarified takes that card alone, by its own reason, and is no answer', () => {
    const rig = desk({ needs: true })
    for (const line of [W(1), W(2), P(3)]) {
      ring(rig, line)
      rig.state.at += MIN
    }
    ring(rig, VPN, 'b')
    rig.calls.length = 0
    expect(rig.notices.clarified(cid(1))).toBe(true)
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'clarified']])
    expect(rig.notices.list(by('a')).map(({ line }) => line)).toEqual([W(2), P(3)])
    expect(rig.notices.list(by('b')).map(({ line }) => line)).toEqual([VPN])
    expect(rig.calls.map(([call, , id]) => [call, id])).toEqual([['close', qid(1)], ['hold', qid(2)]])
    expect(rig.notices.closes()).toEqual(went({ clarify: 1 }))
    expect(noticeAnswered('clarified')).toBe(false)
  })

  it('clarified of a card gone is false, and changes and writes nothing', () => {
    const rig = desk({ needs: true })
    ring(rig, W(1))
    rig.notices.done(by('a'), cid(1))
    const { changes } = rig.state
    rig.calls.length = 0
    rig.logs.length = 0
    expect(rig.notices.clarified(cid(1))).toBe(false)
    expect(rig.state.changes).toBe(changes)
    expect([rig.calls, rig.logs]).toEqual([[], []])
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'done']])
  })

  // As with a voice: no press comes between the card's end and the send letting go of it.
  it('clarified leaves the card\'s claim to its release', () => {
    const rig = desk({ needs: true })
    ring(rig, W(1))
    const release = rig.notices.claim(cid(1))
    expect(rig.notices.clarified(cid(1))).toBe(true)
    expect(rig.notices.claim(cid(1))).toBeUndefined()
    release!()
    expect(rig.notices.claim(cid(1))).toBeTypeOf('function')
  })
})

// Diego, 2026-12-01: that turn's agent was asked to ask again in its own app, so nothing of it rings. What is taken for it and
// is not, or comes after it, is a real one.
describe('a notice in Clarify\'s turn', () => {
  const MIN = 61_000
  const NOW = 1_800_000_000_000
  const HELD = { result: 'not needed' }
  const kept: StoredNotice = { agentId: 'old', keys: ['claude:S1'], id: qid(90), line: W(90), host: 'orca', at: NOW - 60_000 }
  /** All a notice could move. */
  const all = ({ notices, state: { changes, redraws, presentReads, ids, timers }, calls, logs, ends }: ReturnType<typeof desk>) => structuredClone({
    stored: notices.stored(), rows: notices.rows('m'), needCards: notices.needCards(), closes: notices.closes(), shown: notices.shown('a'),
    list: notices.list(by('a')), changes, redraws, presentReads, ids, timers: timers.length, calls, logs, ends })

  it.each<[string, string, boolean]>([
    ['waiting', W(9), true], ['waiting', W(9), false], ['proceeding', P(9), true], ['proceeding', P(9), false], ['plain', VPN, true], ['plain', VPN, false],
  ])('is not needed, and moves nothing, its agent\'s restored card neither: %s, "%s", a dial that says needs %s', (kind, line, needs) => {
    const rig = desk({ needs, clock: NOW, keys: { a: ['claude:S1'] }, restored: [kept] })
    const { notices, state, counted } = rig
    notices.notify(notice(W(1), 'b'))
    const before = all(rig)
    state.clarifying.add('a')
    expect(notices.notify(notice(line, 'a'))).toEqual(HELD)
    expect(all(rig)).toEqual(before)
    expect(counted.at(-1)).toEqual(['claude', 'not needed', kind])
  })

  it('is not needed with cards of its agent shown, quiet and behind, and leaves each as it was', () => {
    const rig = desk({ needs: true, clock: NOW })
    const { notices, state } = rig
    state.present.add('a')
    for (const text of [W(1), W(2), P(3)]) {
      notices.notify(notice(text, 'a'))
      state.at += MIN
    }
    const before = all(rig)
    state.clarifying.add('a')
    for (const text of [W(4), P(5), VPN]) expect(notices.notify(notice(text, 'a'))).toEqual(HELD)
    expect(all(rig)).toEqual(before)
    // Closed as ever, by the ids it was given.
    expect(notices.done(by('a'), cid(2))).toBe(1)
    expect(notices.list(by('a')).map(({ line }) => line)).toEqual([W(1), P(3)])
  })

  it('is nobody\'s with no dial', () => {
    const { notices, state, counted } = desk({ connected: false })
    state.clarifying.add('a')
    expect(notices.notify(notice(W(1), 'a'))).toEqual({ result: 'no dial' })
    expect(counted).toEqual([['claude', 'no dial', 'waiting']])
  })

  it.each<[string, string, boolean]>([
    ['another line', W(2), true], ['another line', W(2), false], ['the same line', W(1), true], ['the same line', W(1), false],
  ])('the first one after it is shown and rings in the same minute, not limited: %s, "%s", a dial that says needs %s', (_, line, needs) => {
    const { notices, state, calls, counted } = desk({ needs })
    state.clarifying.add('a')
    for (let n = 0; n < 5; n++) expect(notices.notify(notice(W(1), 'a'))).toEqual(HELD)
    state.clarifying.delete('a')
    expect(notices.notify(notice(line, 'a'))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting', quiet: false, rang: true } })
    expect(calls).toEqual([['ask', 'a', qid(1), expect.anything()]])
    expect(notices.needCards().map(({ newAt }) => newAt)).toEqual([0])
    expect(counted.at(-1)).toEqual(['claude', 'shown', 'waiting'])
  })

  it('takes none of the hour\'s twenty', () => {
    const { notices, state } = desk()
    state.clarifying.add('a')
    for (let n = 0; n < 25; n++) {
      notices.notify(notice(W(n), 'a'))
      state.at += MIN
    }
    for (let n = 0; n < 20; n++) expect(notices.notify(notice(VPN, `b${n}`)).result).toBe('shown')
    expect(notices.notify(notice(VPN, 'b20')).result).toBe('limited')
  })

  it('another agent\'s rings meanwhile', () => {
    const { notices, state, asks } = desk()
    state.clarifying.add('a')
    expect(notices.notify(notice(W(1), 'b')).result).toBe('shown')
    expect(asks().map(([, agentId]) => agentId)).toEqual(['b'])
  })

  // The agent is asked of by who the caller is, as its cards are: a pane's, another list's row or a caller's no list holds.
  it('is asked of by the agent its caller was found to be', () => {
    const { notices, state } = desk()
    state.clarifying.add('S1')
    expect(notices.notify(notice(W(1), 'a')).result).toBe('shown')
    expect(notices.notify(notice(W(1), 'S1'))).toEqual(HELD)
  })
})
