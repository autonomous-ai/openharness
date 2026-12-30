import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { composeNotice, NOTICE_FULL, NOTICE_HOUR_MAX, NOTICE_HOUR_MS, type NoticeAsk } from '../lib/dialNotice.js'
import { localDay } from '../lib/notifyTier.js'
import {
  type GoneCard, type ListedAgent, listedAgent, NOTICE_REASON, noticeAnswered, type NoticeCaller, type NoticeEnd, noticeKeys,
  type NoticeReason, Notices, NOTICE_OPEN_MAX, NOTICES_PENDING_MAX, type StoredNotice,
} from './notices.js'
import { NOTICES_FILE, NoticeFile } from './noticeFile.js'

type Call = ['ask', string, string, unknown] | ['close', string, string] | ['hold', string, string, unknown]

/** The desk's n-th uuid: its first 8 characters name the card, the rest tell one draw from another. */
const uuid = (n: number): string => `${String(n).padStart(8, '0')}-${n}`
/** The id of the card drawn n-th: the agent's to close it by. */
const cid = (n: number): string => uuid(n).slice(0, 8)
/** The question id of the card drawn n-th. */
const qid = (n: number): string => `shown:${cid(n)}${uuid(n).slice(8)}`
/** How many cards went for each reason: none but those said. */
const went = (counts: Partial<Record<NoticeReason, number>>): Record<NoticeReason, number> =>
  ({ done: 0, typed: 0, voice: 0, clarify: 0, turn: 0, gone: 0, expired: 0, dropped: 0, ignored: 0, ...counts })
/** A close's two lines: its reason, then its local day's counts. */
const closeLog = (reason: NoticeReason, clock: number, counts: Partial<Record<NoticeReason, number>>): string[] => {
  const n = went(counts)
  return [`[device] notice · ${reason}`, `[device] notices · day ${localDay(clock)} · done ${n.done} · typed ${n.typed} · voice ${
    n.voice} · clarify ${n.clarify} · turn ${n.turn} · gone ${n.gone} · expired ${n.expired} · dropped ${n.dropped} · ignored ${
    n.ignored}`]
}
/** A caller that names its cards by its agent alone, with no keys that find a restored one. */
const by = (agentId: string) => ({ agentId, keys: [] })

function desk(opts: {
  connected?: boolean; host?: string; hosts?: Record<string, string>; who?: NoticeCaller['who']
  /** Who each of those callers is, when no list holds it. */
  whos?: Record<string, NoticeCaller['who']>
  keys?: Record<string, string[]>; clock?: number; restored?: StoredNotice[]
  /** The uuids drawn first, before the desk's own. */
  uuids?: string[]
} = {}) {
  const state = {
    connected: opts.connected ?? true, at: 0, clock: opts.clock ?? 0, ids: 0, resolved: 0, changes: 0, redraws: [] as string[][], held: new Set<string>(),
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
  /** Each card found again, its agent back, under that agent's id: that agent, the card's id and its kind, and the id it
   *  was filed under when it moved off a caller no list held. */
  const moved: string[][] = []
  /** Each time cards left the dial to wait for their agent: their ids. */
  const aways: string[][] = []
  const notices = new Notices({
    connected: () => state.connected,
    resolve: (ask) => {
      state.resolved += 1
      const agentId = ask.sessionId ?? 'a1'
      return { agentId, keys: opts.keys?.[agentId] ?? [], host: opts.hosts?.[agentId] ?? opts.host ?? 'orca', who: opts.whos?.[agentId] ?? opts.who }
    },
    held: (agentId) => state.held.has(agentId),
    clarifying: (agentId) => state.clarifying.has(agentId),
    ask: (agentId, id, questions) => calls.push(['ask', agentId, id, questions]),
    close: (agentId, id) => calls.push(['close', agentId, id]),
    uuid: () => {
      state.ids += 1
      return opts.uuids?.[state.ids - 1] ?? uuid(state.ids)
    },
    now: () => state.at,
    clock: () => state.clock,
    changed: () => { state.changes += 1 },
    count: (engine, result, kind) => counted.push([engine, result, kind]),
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
    moved: (agentId, card, from) => { moved.push([agentId, card.id, card.kind, ...from === undefined ? [] : [from]]) },
    away: (ids) => { aways.push([...ids]) },
  })
  return { notices, state, calls, counted, logs, ends, gone, moved, aways, asks: () => calls.filter((c) => c[0] === 'ask') }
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
    // Within its agent's minute: shown quiet, and counted shown all the same.
    notices.notify(notice('Another line', 'sess-7f3a'))
    state.connected = false
    notices.notify({ text: VPN })
    expect(counted).toEqual([['claude', 'shown', 'plain'], ['claude', 'shown', 'plain'], ['agent', 'no dial', 'plain']])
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
      ['claude', 'shown', 'waiting'], ['claude', 'no dial', 'proceeding'],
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

  // The limits gate the sound, never the card (docs/plans/2026-12-08-dial-needs-list-design.md): the agent's minute makes
  // its second card quiet, a drawer row held and never asked, and the first stays.
  it('a second card within the agent\'s minute is shown, with no newAt and held, not asked', () => {
    const { notices, state, calls, counted } = desk()
    notices.notify(notice(VPN))
    state.at = 30_000
    expect(notices.notify(notice('Another line'))).toEqual({ result: 'shown', card: { id: cid(2), kind: 'plain', quiet: true } })
    expect(calls.map((c) => [c[0], c[2]])).toEqual([['ask', qid(1)], ['close', qid(1)], ['hold', qid(2)]])
    expect(notices.needCards().map(({ id, newAt }) => [id, newAt])).toEqual([[cid(1), 0], [cid(2), undefined]])
    expect(counted).toEqual([['claude', 'shown', 'plain'], ['claude', 'shown', 'plain']])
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

  // Ken, 2026-12-07: the last dial's unplug ends no card, a Harness agent's either: each is held again as a dial comes.
  it('a dial that attaches holds a Harness agent\'s card as it does another\'s', () => {
    const { notices, calls } = desk({ hosts: { h1: 'harness' } })
    notices.notify(notice(VPN, 'h1'))
    notices.notify(notice(VPN, 'o1'))
    calls.length = 0
    notices.attached()
    expect(calls.map((c) => [c[0], c[1]])).toEqual([['hold', 'h1'], ['hold', 'o1']])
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

  // Its agent's leaving keeps a plain card, a need still open, as it keeps a waiting one: it is pending until it ends.
  it('a card is pending from its notice until it ends, held back or not', () => {
    const { notices, state } = desk()
    expect(notices.pending('a1')).toBe(false)
    state.held.add('a1')
    notices.notify(notice(VPN))
    expect(notices.pending('a1')).toBe(true)
    expect(notices.pending('a2')).toBe(false)
    notices.ended('a1')
    expect(notices.pending('a1')).toBe(true)
    notices.done(by('a1'), 'all')
    expect(notices.pending('a1')).toBe(false)
  })

  // docs/plans/2026-12-08-dial-needs-list-design.md, section 3: at a limit the new card is refused, and no card on the
  // dial is dropped to make room, since an open need dropped with no word is the anti-goal. Twenty an hour at most
  // (lib/dialNotice.ts): each twenty in an hour of its own.
  it('forty cards in all: the forty-first is limited, with nothing dropped', () => {
    const { notices, state, calls, ends, counted } = desk()
    expect(NOTICES_PENDING_MAX).toBe(40)
    for (let i = 1; i <= 40; i++) {
      if (i === 21) state.at += 61 * 60_000
      expect(notices.notify(notice(i === 1 ? P(1) : VPN, `a${i}`)).result).toBe('shown')
    }
    state.at += 61 * 60_000
    calls.length = 0
    counted.length = 0
    const changes = state.changes
    expect(notices.notify(notice(VPN, 'a41'))).toEqual({ result: 'limited' })
    expect(notices.notify(notice(W(1), 'a2')).result).toBe('limited')
    expect([calls, ends, state.changes]).toEqual([[], [], changes])
    expect(notices.stored()).toHaveLength(40)
    expect(counted).toEqual([['claude', 'limited', 'plain'], ['claude', 'limited', 'waiting']])
    // A proceeding card that replaces its agent's own is no new card.
    expect(notices.notify(notice(P(2), 'a1')).result).toBe('shown')
    expect(ends).toEqual([['a1', cid(1), 'proceeding', 'replaced']])
    expect(notices.stored()).toHaveLength(40)
    // The refusal took nothing of its agent's minute: once a card is gone, the same card is shown at once.
    notices.done(by('a40'), 'all')
    expect(notices.notify(notice(VPN, 'a41')).result).toBe('shown')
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
    notices.notify(notice(P(1), 'a1'))
    notices.notify(notice(VPN, 'a2'))
    state.at = 61_000
    notices.notify(notice(P(2), 'a1'))
    expect(notices.stored().map((card) => card.agentId)).toEqual(['a2', 'a1'])
  })

  it('each change of the pending set is told, and nothing else is', () => {
    const { notices, state } = desk()
    notices.notify(notice(VPN, 'a1'))
    expect(state.changes).toBe(1)
    // The same line again is the open card: no change.
    notices.notify(notice(VPN, 'a1'))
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
    // Its agent's leaving keeps its plain card, and the file keeps no such mark.
    notices.ended('a1')
    expect(state.changes).toBe(1)
    notices.done(by('a1'), 'all')
    expect(state.changes).toBe(2)
    // A card past the hour's twenty is shown quiet (lib/dialNotice.ts), a change as any card is.
    state.at = 61 * 60_000
    for (let i = 1; i <= 21; i++) expect(notices.notify(notice(VPN, `b${i}`)).result).toBe('shown')
    expect(state.changes).toBe(23)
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
    expect(notices.done(by('w1'), 'k2')).toBe(1)
    expect(calls).toEqual([['close', 'w1', 'shown:k2']])
    expect(state.changes).toBe(1)
    expect(notices.done(by('w1'), 'k2')).toBe(0)
    expect(calls).toHaveLength(1)
    expect(state.changes).toBe(1)
  })

  // A proceeding card says what its agent goes on with now: the new one takes the restored one's place. A plain card is a
  // need still open: the new card rings in front of it, and it stays.
  it('a new notice of its agent rings and takes the dial, in place of its proceeding card, in front of a plain one', () => {
    const { notices, calls } = back([kept({ line: P(1) })])
    expect(notices.notify(notice(P(2), 'a1')).result).toBe('shown')
    expect(calls.map((c) => [c[0], c[2]])).toEqual([['close', 'shown:k1'], ['ask', qid(1)]])
    calls.length = 0
    notices.attached()
    expect(calls).toEqual([['hold', 'a1', qid(1), [{ key: 'notice', q: P(2), options: ['In Orca'] }]]])
    const plain = back([kept()])
    expect(plain.notices.notify(notice('Another line', 'a1')).result).toBe('shown')
    expect(plain.calls).toEqual([['ask', 'a1', qid(1), [{ key: 'notice', q: 'Another line (1/2)', options: ['In Orca'] }]]])
    expect(plain.notices.stored().map(({ id }) => id)).toEqual(['shown:k1', qid(1)])
  })

  // Not found yet, a restored card is on no dial: at the forty, a new card takes the place of the oldest such one
  // (docs/plans/2026-12-08-dial-needs-list-design.md, "Decided (PM, 2026-12-08, the final review)", point 1). One no
  // list holds never waits, so it is on the dial, and stays.
  it('restored cards count toward the forty, and a new one takes the place of the oldest still waiting for its agent', () => {
    const cards = Array.from({ length: 40 }, (_, i) => i === 0
      ? { ...asWho, agentId: 'a1', id: 'shown:k1' }
      : kept({ agentId: `a${i + 1}`, id: `shown:k${i + 1}`, keys: [`claude:s${i + 1}`], ...(i % 2 === 0 && { line: W(i + 1) }) }))
    const { notices, calls, ends } = back(cards)
    expect(notices.notify(notice(VPN, 'a41')).result).toBe('shown')
    expect(ends).toEqual([['a2', 'k2', 'plain', 'crowded']])
    expect(calls).toEqual([['close', 'a2', 'shown:k2'], ['ask', 'a41', qid(1), asked('Orca')]])
    expect(notices.stored().map(({ id }) => id)).toEqual([...cards.filter((_, i) => i !== 1).map(({ id }) => id), qid(1)])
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
      const harness = lists(agent('a1', { session: 'claude:s1' }))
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

    // The new card is the newer: it takes the dial, rung, with its place, and the restored one waits behind it.
    it('a new notice from an agent whose restored card waits under another id: that card joins its cards', () => {
      const { notices, calls, state } = back([kept({ agentId: 'old', line: W(1) })], { keys: { new: ['claude:s1'] } })
      expect(notices.notify(notice(W(2), 'new'))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting' } })
      expect(calls).toEqual([['ask', 'new', qid(1), [{ key: 'notice', q: `${W(2)} (1/2)`, options: ['In Orca'] }]]])
      expect(state.redraws).toEqual([])
      expect(notices.stored().map((card) => [card.agentId, card.id])).toEqual([['new', 'shown:k1'], ['new', qid(1)]])
      // A plain card joins them as a waiting one does.
      const plain = back([kept({ agentId: 'old' })], { keys: { new: ['claude:s1'] } })
      expect(plain.notices.notify(notice('Another line', 'new')).result).toBe('shown')
      expect(plain.calls.map((c) => [c[0], c[1], c[2]])).toEqual([['ask', 'new', qid(1)]])
      expect(plain.notices.stored().map((card) => [card.agentId, card.id])).toEqual([['new', 'shown:k1'], ['new', qid(1)]])
      // Two proceeding cards: the newest is kept (rule 2).
      const going = back([kept({ agentId: 'old', line: P(1) })], { keys: { new: ['claude:s1'] } })
      expect(going.notices.notify(notice(P(2), 'new')).result).toBe('shown')
      expect(going.calls.map((c) => [c[0], c[1], c[2]])).toEqual([['close', 'new', 'shown:k1'], ['ask', 'new', qid(1)]])
      expect(going.notices.stored()).toHaveLength(1)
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

// #6175: the core bound a session moments before its agent rang, and the devices' copy of the core's agents did not hold
// it yet: its card was filed as from outside Harness, under the session's own id, and it is that agent's once a list
// holds the session.
describe('a card of a session no list held yet', () => {
  const WHO = { name: 'api', engine: 'claude', machine: 'Mac mini' }
  const OBS = 'claude-s1'
  const agent = (agentId: string, over: Partial<ListedAgent> = {}): ListedAgent => ({ agentId, panes: [], ...over })
  /** The lists a look is given, and how many times it read them. */
  const lists = (...agents: ListedAgent[]) => {
    const read = Object.assign(() => { read.reads += 1; return agents }, { reads: 0 })
    return read
  }
  const H1 = agent('h1', { session: 'claude:s1', panes: ['tmux:%1'] })
  const asked = (line: string, host: string) => [{ key: 'notice', q: line, options: [`In ${host}`] }]
  /** A desk whose caller OBS, of session s1, no list holds, beside the Harness agent h1 that holds s1. */
  const rig = () => desk({
    whos: { [OBS]: WHO }, keys: { [OBS]: ['claude:s1'], h1: ['claude:s1', 'tmux:%1'] }, hosts: { [OBS]: '', h1: 'harness' },
  })

  it('moves in place to the agent a list holds it under: the same id and times, held, never asked or counted again', () => {
    const { notices, state, calls, counted, moved } = rig()
    state.at = 5
    expect(notices.notify(notice(W(1), OBS))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting' } })
    expect(calls).toEqual([['ask', OBS, qid(1), asked(W(1), 'Terminal')]])
    state.at = 900
    notices.look(true, lists(H1))
    expect(calls.slice(1)).toEqual([['close', OBS, qid(1)], ['hold', 'h1', qid(1), asked(W(1), 'Tim')]])
    expect(state.redraws).toEqual([[OBS, 'h1']])
    expect(moved).toEqual([['h1', cid(1), 'waiting', OBS]])
    expect(counted).toEqual([['claude', 'shown', 'waiting']])
    expect(notices.stored()).toStrictEqual([
      { agentId: 'h1', keys: ['claude:s1', 'tmux:%1'], id: qid(1), line: W(1), host: 'harness', at: 0, prompted: false }])
    expect(notices.needCards()).toEqual([{ id: cid(1), agentId: 'h1', line: W(1), kind: 'waiting', host: 'harness',
      engine: 'claude', session: 'claude:s1', at: 0, newAt: 5 }])
    expect([notices.from('h1'), notices.pending(OBS)]).toEqual([undefined, false])
  })

  it('its agent\'s own list and done find it once it moved, and the id it was filed under no longer does', () => {
    const { notices } = rig()
    notices.notify(notice(W(1), OBS))
    notices.look(true, lists(H1))
    expect(notices.list(by(OBS))).toEqual([])
    expect(notices.list({ agentId: 'h1', keys: ['claude:s1'] }).map(({ id }) => id)).toEqual([cid(1)])
    expect(notices.done(by(OBS), cid(1))).toBe(0)
    expect(notices.done(by('h1'), cid(1))).toBe(1)
  })

  it('an outside list that holds its session takes it under its entry, in its app', () => {
    const { notices, calls } = rig()
    notices.notify(notice(W(1), OBS))
    notices.look(true, lists())
    notices.look(false, lists({ ...agent('e1', { session: 'claude:s1' }), host: 'orca' }))
    expect(calls.slice(1)).toEqual([['close', OBS, qid(1)], ['hold', 'e1', qid(1), asked(W(1), 'Orca')]])
    expect(notices.stored()).toStrictEqual([
      { agentId: 'e1', keys: ['claude:s1'], id: qid(1), line: W(1), host: 'orca', at: 0, prompted: false }])
  })

  // Before, as today: nothing routes words to a caller no list holds.
  it('a press from a dial that still names the id it was filed under answers it under its agent, and a claim made before holds', () => {
    const { notices } = rig()
    notices.notify(notice(W(1), OBS))
    expect(notices.pin(cid(1), OBS)).toEqual({ ok: false, why: 'gone' })
    const release = notices.claim(cid(1))!
    notices.look(true, lists(H1))
    expect(notices.pin(cid(1), OBS)).toEqual({ ok: false, why: 'sending' })
    release()
    for (const named of [OBS, 'h1']) {
      expect(notices.pin(cid(1), named))
        .toEqual({ ok: true, pin: expect.objectContaining({ id: cid(1), agentId: 'h1', engine: 'claude', session: 'claude:s1' }) })
    }
    expect(notices.pin(cid(1), 'h2')).toEqual({ ok: false, why: 'gone' })
    expect(notices.replied(cid(1))).toBe(true)
  })

  it('cleared before a list holds its session, it is gone for good', () => {
    const { notices, moved } = rig()
    notices.notify(notice(W(1), OBS))
    expect(notices.ignored(cid(1))).toBe(true)
    const read = lists(H1)
    notices.look(true, read)
    expect([moved, notices.stored(), read.reads]).toEqual([[], [], 0])
  })

  it('all its cards move in the same look, by one drawer replace, past ten too, and its agent\'s next waits until it is under ten', () => {
    const { notices, state, moved } = rig()
    expect(notices.notify(notice(W(0), 'h1')).result).toBe('shown')
    for (let n = 1; n <= NOTICE_OPEN_MAX; n += 1) expect(notices.notify(notice(W(n), OBS)).result).toBe('shown')
    state.redraws.length = 0
    notices.look(true, lists(H1))
    expect(moved).toHaveLength(NOTICE_OPEN_MAX)
    expect(state.redraws).toEqual([['h1', OBS]])
    expect(notices.list(by('h1'))).toHaveLength(NOTICE_OPEN_MAX + 1)
    const more = notice('Waiting · One more', 'h1')
    expect(notices.notify(more).result).toBe('limited')
    notices.done(by('h1'), cid(1))
    expect(notices.notify(more).result).toBe('limited')
    notices.done(by('h1'), cid(2))
    expect(notices.notify(more).result).toBe('shown')
  })

  it('back from a restart, it is in the file as it was, and moves at the look that finds its agent, however late', () => {
    const first = rig()
    first.notices.notify(notice(W(1), OBS))
    const folder = mkdtempSync(join(tmpdir(), 'dial-notices-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const noticeFile = (cards: () => readonly StoredNotice[]) =>
      new NoticeFile({ file: join(folder, NOTICES_FILE), cards, after: () => () => {}, log: () => {} })
    const written = noticeFile(() => first.notices.stored())
    written.changed()
    written.close()
    const restored = noticeFile(() => []).load()
    expect(restored).toStrictEqual([{ agentId: OBS, keys: ['claude:s1'], id: qid(1), line: W(1), host: '', who: WHO, at: 0, prompted: false }])
    const { notices, calls, moved } = desk({ restored })
    expect(notices.rows('m')).toEqual([{ agentId: OBS, machineId: 'm', question: true, text: W(1) }])
    // However long the core takes to name its session.
    for (let n = 0; n < 100; n += 1) notices.look(true, lists(agent('h2', { session: `claude:s${n + 10}` })))
    expect(moved).toEqual([])
    notices.look(true, lists(H1))
    expect(calls).toEqual([['close', OBS, qid(1)], ['hold', 'h1', qid(1), asked(W(1), 'Tim')]])
    expect(moved).toEqual([['h1', cid(1), 'waiting', OBS]])
    expect(notices.stored()).toStrictEqual([
      { agentId: 'h1', keys: ['claude:s1', 'tmux:%1'], id: qid(1), line: W(1), host: 'harness', at: 0, prompted: false }])
  })

  // No count of looks and no time: a core slow after a restart still names the session at last.
  it('one no list holds stays in the app, looked for again only as a list\'s sessions change, for as long as it stands', () => {
    const { notices, calls, state, moved } = rig()
    notices.notify(notice(W(1), OBS))
    const other = [agent('h2', { session: 'claude:s9' })]
    const finds = vi.spyOn(other, 'find')
    for (let n = 0; n < 100; n += 1) {
      notices.look(true, () => other)
      notices.look(false, () => [...other])
    }
    expect(finds).toHaveBeenCalledTimes(1)
    expect(notices.from(OBS)).toEqual(WHO)
    expect([calls.length, state.redraws]).toEqual([1, []])
    notices.look(true, lists(...other, H1))
    expect(moved).toEqual([['h1', cid(1), 'waiting', OBS]])
  })

  // The devices' copy may hold a session a look has not been given yet: a card filed since is looked for at once.
  it('a card filed since a list\'s last look is looked for at its next, though its sessions are the same', () => {
    const { notices, moved } = desk({
      whos: { [OBS]: WHO, 'claude-s2': WHO }, keys: { [OBS]: ['claude:s1'], 'claude-s2': ['claude:s2'] }, hosts: { [OBS]: '', 'claude-s2': '' },
    })
    notices.notify(notice(W(1), OBS))
    const H2 = agent('h2', { session: 'claude:s2' })
    notices.look(true, lists(H2))
    notices.notify(notice(W(2), 'claude-s2'))
    notices.look(true, lists(H2))
    expect(moved).toEqual([['h2', cid(2), 'waiting', 'claude-s2']])
  })

  it('one an outside entry holds is its Harness agent\'s once the core\'s list holds that session, held, the same id', () => {
    const { notices, calls, moved } = desk({ keys: { e1: ['claude:s1'] }, hosts: { e1: 'orca' } })
    notices.notify(notice(W(1), 'e1'))
    notices.look(true, lists(H1))
    expect(calls).toEqual([['ask', 'e1', qid(1), asked(W(1), 'Orca')], ['close', 'e1', qid(1)], ['hold', 'h1', qid(1), asked(W(1), 'Tim')]])
    expect(moved).toEqual([['h1', cid(1), 'waiting', 'e1']])
    expect(notices.stored()).toStrictEqual([
      { agentId: 'h1', keys: ['claude:s1', 'tmux:%1'], id: qid(1), line: W(1), host: 'harness', at: 0, prompted: false }])
  })

  // An outside source can list a session that moved into a Harness pane until the core's list is read again: once its
  // entry is gone, the card waits for nobody else.
  it('one whose outside entry left is its Harness agent\'s, on the dial again, once the core\'s list holds that session', () => {
    const { notices, moved, aways } = desk({ keys: { e1: ['claude:s1'] }, hosts: { e1: 'orca' } })
    notices.notify(notice(W(1), 'e1'))
    notices.ended('e1')
    expect([aways, notices.needCards()]).toEqual([[[cid(1)]], []])
    notices.look(true, lists(H1))
    expect(moved).toEqual([['h1', cid(1), 'waiting', 'e1']])
    expect(notices.needCards()).toEqual([expect.objectContaining({ id: cid(1), agentId: 'h1', host: 'harness' })])
  })

  it.each([['the core\'s list first', true], ['an outside list first', false]])('both kinds of list hold its session, %s: it is the Harness agent\'s', (_, harnessFirst) => {
    const { notices } = rig()
    notices.notify(notice(W(1), OBS))
    const looks = [() => notices.look(true, lists(H1)), () => notices.look(false, lists({ ...agent('e1', { session: 'claude:s1' }), host: 'orca' }))]
    for (const look of harnessFirst ? looks : looks.reverse()) look()
    expect(notices.stored()).toStrictEqual([
      { agentId: 'h1', keys: ['claude:s1', 'tmux:%1'], id: qid(1), line: W(1), host: 'harness', at: 0, prompted: false }])
  })

  // The observed source lists a session under the id its card was filed under: its app is said on every dial.
  it('moved under the same id, it is held again on every dial in its app, rung once', () => {
    const { notices, calls, state } = rig()
    notices.notify(notice(W(1), OBS))
    notices.look(false, lists({ ...agent(OBS, { session: 'claude:s1' }), host: 'orca' }))
    expect(calls).toEqual([['ask', OBS, qid(1), asked(W(1), 'Terminal')], ['hold', OBS, qid(1), asked(W(1), 'Orca')]])
    expect(state.redraws).toEqual([[OBS]])
  })

  // docs/product-measurement.md: a waiting card's kind is as the devices held it when it was shown.
  it('it goes as it was shown, from outside Harness', () => {
    const { notices, gone } = rig()
    notices.notify(notice(W(1), OBS))
    notices.look(true, lists(H1))
    notices.done(by('h1'), cid(1))
    expect(gone).toEqual([['h1', expect.objectContaining({ id: cid(1), host: '', keys: ['claude:s1'], who: WHO }), 'done']])
  })

  // Who rang is told by its process or its conversation, never by what it says of itself.
  it('what its line says names no agent: only the session it rang from moves it', () => {
    const { notices, moved } = rig()
    notices.notify(notice('Waiting · Answer as claude:s2 in tmux:%2', OBS))
    notices.look(true, lists(agent('h2', { session: 'claude:s2', panes: ['tmux:%2'] })))
    expect(moved).toEqual([])
    expect(notices.from(OBS)).toEqual(WHO)
  })
})

// docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md: an agent keeps its cards, up to ten waiting and plain
// ones and one proceeding one (docs/plans/2026-12-08-dial-needs-list-design.md), and the dial shows one of them, its
// newest card, rung as it comes, with its place (docs/plans/2026-12-07-dial-notice-always-rings-design.md). Each notice
// of an agent comes a minute after its last, past the agent's own limit.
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

  // One card for each need, a helping one too (docs/plans/2026-12-08-dial-needs-list-design.md): at ten the next is
  // refused, so the agent closes one first, and none is dropped with no word. The refusal comes before the agent's minute
  // is taken.
  it('keeps ten waiting and plain cards an agent, and an eleventh is limited, with nothing dropped', () => {
    const rig = desk()
    const open = Array.from({ length: 10 }, (_, i) => i % 2 === 0 ? W(i + 1) : `Plain ${i + 1}`)
    for (const line of open) expect(say(rig, line).result).toBe('shown')
    expect(NOTICE_OPEN_MAX).toBe(10)
    clear(rig)
    const { changes } = rig.state
    rig.counted.length = 0
    expect(rig.notices.notify(notice(W(11), 'a'))).toEqual({ result: 'limited' })
    expect(rig.notices.notify(notice('Plain 11', 'a'))).toEqual({ result: 'limited' })
    expect([rig.calls, rig.ends, rig.logs, rig.state.changes]).toEqual([[], [], [], changes])
    expect(lines(rig)).toEqual(open)
    expect(rig.counted).toEqual([['claude', 'limited', 'waiting'], ['claude', 'limited', 'plain']])
    // Its minute was not taken: once one is closed, the eleventh is shown a second later.
    rig.state.at += 1_000
    rig.notices.done(by('a'), cid(1))
    expect(rig.notices.notify(notice(W(11), 'a')).result).toBe('shown')
    expect(lines(rig)).toEqual([...open.slice(1), W(11)])
    // A proceeding card is no open need: it shows beside the ten.
    rig.state.at += 61_000
    expect(say(rig, P(12)).result).toBe('shown')
    expect(lines(rig)).toEqual([...open.slice(1), W(11), P(12)])
  })

  it('a plain card is not replaced by another plain card or by a proceeding one', () => {
    const rig = desk()
    say(rig, VPN)
    say(rig, 'Another line')
    clear(rig)
    say(rig, P(3))
    expect(lines(rig)).toEqual([VPN, 'Another line', P(3)])
    expect(rig.notices.list(by('a')).map(({ kind }) => kind)).toEqual(['plain', 'plain', 'proceeding'])
    // The plain card shown before closes its question alone, as a newer card takes the dial; it stays pending.
    expect(rig.calls).toEqual([['close', 'a', qid(2)], ['ask', 'a', qid(3), card(`${P(3)} (1/3)`)]])
    expect(rig.ends).toEqual([])
  })

  it('a proceeding card replaces the agent\'s older proceeding card alone', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, P(2))
    say(rig, VPN)
    clear(rig)
    say(rig, P(4))
    expect(lines(rig)).toEqual([W(1), VPN, P(4)])
    expect(rig.ends).toEqual([['a', cid(2), 'proceeding', 'replaced']])
    expect(rig.calls).toEqual([['close', 'a', qid(2)], ['close', 'a', qid(3)], ['ask', 'a', qid(4), card(`${P(4)} (1/3)`)]])
  })

  it('the dial shows the newest card with its place', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, P(2))
    clear(rig)
    say(rig, W(3))
    expect(rig.calls).toEqual([['close', 'a', qid(2)], ['ask', 'a', qid(3), card(`${W(3)} (1/3)`)]])
    expect(rig.state.redraws).toEqual([])
    expect(rig.notices.rows('m')).toEqual([row(`${W(3)} (1/3)`)])
    expect(rig.notices.shown('a')).toEqual({ id: cid(3), kind: 'waiting' })
  })

  it('a second waiting card rings: it takes the dial with its place, and the first one\'s question closes', () => {
    const rig = desk()
    say(rig, W(1))
    clear(rig)
    expect(say(rig, W(2))).toEqual({ result: 'shown', card: { id: cid(2), kind: 'waiting' } })
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['ask', 'a', qid(2), card(`${W(2)} (1/2)`)]])
    expect(rig.state.redraws).toEqual([])
    expect(rig.notices.shown('a')).toEqual({ id: cid(2), kind: 'waiting' })
    expect(rig.notices.rows('m')).toEqual([row(`${W(2)} (1/2)`)])
  })

  it('a plain or proceeding card behind a waiting card rings and takes the dial', () => {
    for (const line of [VPN, P(1)]) {
      const rig = desk()
      say(rig, W(1))
      clear(rig)
      say(rig, line)
      expect(rig.calls).toEqual([['close', 'a', qid(1)], ['ask', 'a', qid(2), card(`${line} (1/2)`)]])
    }
  })

  // The design's anti-goal: a ring for a card the person may have answered already. The older one rang as it came.
  it('the newer card going brings the older back held, never asked again', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, W(2))
    clear(rig)
    expect(rig.notices.done(by('a'), cid(2))).toBe(1)
    expect(rig.calls).toEqual([['close', 'a', qid(2)], ['hold', 'a', qid(1), card(W(1))]])
    clear(rig)
    rig.notices.attached()
    expect(rig.calls).toEqual([['hold', 'a', qid(1), card(W(1))]])
  })

  // The dial holds one question an agent: both wait behind the open one, and its close rings the newest alone. The first
  // one's close names a question no dial was asked, which the cable session drops by its id.
  it('two cards behind an open question: its close asks the newest alone', () => {
    const rig = desk()
    rig.state.held.add('a')
    say(rig, W(1))
    say(rig, W(2))
    expect(rig.calls).toEqual([['close', 'a', qid(1)]])
    clear(rig)
    rig.state.held.delete('a')
    rig.notices.reask('a')
    expect(rig.calls).toEqual([['ask', 'a', qid(2), card(`${W(2)} (1/2)`)]])
    expect(rig.state.redraws).toEqual([])
  })

  it('the place never pushes the line past 239 bytes', () => {
    const long = `${W(2)} ${'x'.repeat(217)}`
    expect(Buffer.byteLength(long)).toBe(239)
    const rig = desk()
    say(rig, W(1))
    say(rig, long)
    const cut = `${W(2)} ${'x'.repeat(208)}… (1/2)`
    expect(Buffer.byteLength(cut)).toBe(239)
    expect(rig.calls.at(-1)).toEqual(['ask', 'a', qid(2), card(cut)])
    expect(rig.notices.rows('m')).toEqual([row(cut)])
    expect(lines(rig)).toEqual([W(1), long])
  })

  // A close frame takes only an asked question off a Harness Pro: a card held there, a drawer row, stays until the
  // drawer is replaced.
  it('an agent\'s last card going is followed by a drawer replace without its row', () => {
    const alone = desk()
    say(alone, W(1))
    clear(alone)
    expect(alone.notices.done(by('a'), cid(1))).toBe(1)
    expect(alone.calls).toEqual([['close', 'a', qid(1)]])
    expect(alone.state.redraws).toEqual([['a']])
    expect(alone.notices.rows('m')).toEqual([])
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
    expect(rig.notices.done(by('a'), cid(2))).toBe(1)
    expect(rig.calls).toEqual([['close', 'a', qid(2)], ['hold', 'a', qid(1), card(W(1))]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(rig.notices.rows('m')).toEqual([row(W(1))])
    expect(rig.logs).toEqual(closeLog('done', 0, { done: 1 }))
    // A dial that attaches holds it too.
    clear(rig)
    rig.notices.attached()
    expect(rig.calls).toEqual([['hold', 'a', qid(1), card(W(1))]])
    // The proceeding card, when the last waiting card goes.
    const other = desk()
    say(other, P(1))
    say(other, W(2))
    clear(other)
    expect(other.notices.done(by('a'), cid(2))).toBe(1)
    expect(other.calls).toEqual([['close', 'a', qid(2)], ['hold', 'a', qid(1), card(P(1))]])
    expect(other.state.redraws).toEqual([['a']])
  })

  // Every card that rings takes one of the hour's twenty, a second of its agent's too; the twenty-first is shown, quiet:
  // held, never asked, and never new.
  it('the twenty-first card in an hour is shown quiet', () => {
    const rig = desk()
    say(rig, W(1))
    for (let n = 2; n <= 20; n++) {
      say(rig, P(n), `o${n}`)
      rig.notices.ended(`o${n}`)
    }
    clear(rig)
    expect(say(rig, W(2))).toEqual({ result: 'shown', card: { id: cid(21), kind: 'waiting', quiet: true } })
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(21), card(`${W(2)} (1/2)`)]])
    expect(rig.notices.card(cid(21))).toMatchObject({ newAt: undefined })
    expect(lines(rig)).toEqual([W(1), W(2)])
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

  it('an id stays the card\'s through a place change', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, W(2))
    expect(rig.notices.shown('a')).toEqual({ id: cid(2), kind: 'waiting' })
    expect(rig.notices.list(by('a')).map(({ id }) => id)).toEqual([cid(1), cid(2)])
    clear(rig)
    expect(rig.notices.done(by('a'), cid(1))).toBe(1)
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), card(W(2))]])
    expect(rig.notices.shown('a')).toEqual({ id: cid(2), kind: 'waiting' })
  })

  // Ken, 2026-12-07: the person's words from the dial count as a typed prompt. They undo the close of every card of
  // 2026-11-30: its waiting cards stay, listed and shown, until its agent closes them, and keep that the person prompted.
  it('the dial\'s words close the proceeding card of their agent by said, and leave its waiting cards', () => {
    const rig = desk({ hosts: { a: 'ghostty', b: 'ghostty' } })
    say(rig, W(1))
    say(rig, W(2))
    say(rig, P(3))
    say(rig, W(4), 'b')
    clear(rig)
    rig.notices.prompted(by('a'), 'dial')
    expect(rig.ends).toEqual([['a', cid(3), 'proceeding', 'said']])
    expect(lines(rig)).toEqual([W(1), W(2)])
    expect(rig.notices.shown('a')).toEqual({ id: cid(2), kind: 'waiting' })
    // Its waiting card shown stays on the dial, held again as it comes up.
    expect(rig.calls.map(([call, agentId, id]) => [call, agentId, id])).toEqual([['close', 'a', qid(3)], ['hold', 'a', qid(2)]])
    expect(rig.notices.stored().map(({ line, prompted }) => [line, prompted])).toEqual([[W(1), true], [W(2), true], [W(4), false]])
    expect(lines(rig, 'b')).toEqual([W(4)])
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
      expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(2), [{ key: 'notice', q: W(2), options: ['In Tim'] }]]])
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
      // Read for its session alone, which a Harness agent would take (#6175).
      rig.notices.look(true, read)
      expect(read.reads).toBe(1)
      expect([lines(rig), rig.ends, rig.calls.slice(1)]).toEqual([[W(1)], [], []])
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

  // Rule 5 (the PM, after the final review): a proceeding card closes, as before, at the person's own next prompt to its
  // agent; a waiting card, and since docs/plans/2026-12-08-dial-needs-list-design.md a plain one, stays until its agent
  // closes it, as a prompt does not tell which need it met.
  it('the person\'s next prompt and the dial\'s words close only proceeding cards', () => {
    const rig = desk()
    say(rig, P(1))
    say(rig, VPN)
    say(rig, W(3))
    clear(rig)
    rig.notices.prompted(by('a'), 'person')
    expect(lines(rig)).toEqual([VPN, W(3)])
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(3), card(`${W(3)} (1/2)`)]])
    expect(rig.ends).toEqual([['a', cid(1), 'proceeding', 'prompted']])
    clear(rig)
    rig.notices.prompted(by('a'), 'person')
    rig.notices.prompted(by('a'), 'dial')
    rig.notices.prompted(by('a'), 'turn')
    rig.notices.prompted(by('b'), 'person')
    expect(rig.calls).toEqual([])
    expect(lines(rig)).toEqual([VPN, W(3)])
    // A restored card not yet re-found is its caller's by its keys: its proceeding card goes, its plain one stays.
    const NOW = 1_800_000_000_000
    const kept = (n: number, line: string): StoredNotice =>
      ({ agentId: 'old', keys: ['claude:s1'], id: `shown:k${n}`, line, host: 'orca', at: NOW - 60_000 })
    const back = desk({ clock: NOW, restored: [kept(1, VPN), kept(2, P(2))] })
    back.notices.prompted({ agentId: 'new', keys: ['claude:s1'] }, 'person')
    expect(back.ends).toEqual([['old', 'k2', 'proceeding', 'prompted']])
    expect(back.notices.list({ agentId: 'new', keys: ['claude:s1'] }).map(({ line }) => line)).toEqual([VPN])
  })

  // Who wrote it changes the word a close keeps, and nothing of what closes.
  it.each([['person', 'prompted', 'typed'], ['dial', 'said', 'voice'], ['turn', 'turned', 'turn']] as const)(
    'a prompt by %s ends its proceeding card as %s, counted as %s, and leaves its waiting one', (who, end, reason) => {
      const rig = desk()
      say(rig, W(1))
      say(rig, P(2))
      rig.notices.prompted(by('a'), who)
      expect(rig.ends).toEqual([['a', cid(2), 'proceeding', end]])
      expect(rig.notices.closes()).toEqual(went({ [reason]: 1 }))
      expect(lines(rig)).toEqual([W(1)])
    })

  it('ids are unique among pending cards', () => {
    const rig = desk({ uuids: ['3f9a1c2e-0001', '3f9a1c2e-0002', '0b1c2d3e-0003'] })
    expect(say(rig, W(1)).card?.id).toBe('3f9a1c2e')
    expect(say(rig, W(2), 'b').card?.id).toBe('0b1c2d3e')
    expect(rig.notices.stored().map(({ id }) => id)).toEqual(['shown:3f9a1c2e-0001', 'shown:0b1c2d3e-0003'])
  })

  it('restore keeps several cards an agent', () => {
    const NOW = 1_800_000_000_000
    const who = { name: 'api', engine: 'claude', machine: 'Mac mini' }
    const kept = (n: number): StoredNotice =>
      ({ agentId: 'a', keys: [], id: qid(n), line: W(n), host: 'orca', who, at: NOW - 60_000 * (4 - n) })
    const rig = desk({ clock: NOW, restored: [kept(1), kept(2), kept(3)] })
    expect(lines(rig)).toEqual([W(1), W(2), W(3)])
    expect(rig.notices.rows('m')).toEqual([row(`${W(3)} (1/3)`)])
    rig.notices.attached()
    expect(rig.calls).toEqual([['hold', 'a', qid(3), card(`${W(3)} (1/3)`)]])
    clear(rig)
    rig.notices.done(by('a'), cid(1))
    expect(rig.calls).toEqual([['close', 'a', qid(1)], ['hold', 'a', qid(3), card(`${W(3)} (1/2)`)]])
  })

  it('a tap on an unlisted caller\'s card ends it alone', () => {
    const rig = desk({ who: { name: 'api', engine: 'claude', machine: 'Mac mini' } })
    say(rig, W(1))
    say(rig, W(2))
    clear(rig)
    rig.notices.tapped('a')
    expect(rig.calls).toEqual([['close', 'a', qid(2)], ['hold', 'a', qid(1), card(W(1))]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(lines(rig)).toEqual([W(1)])
    // A listed caller's tap opens its app: its card stays.
    const listed = desk()
    say(listed, W(1))
    clear(listed)
    listed.notices.tapped('a')
    listed.notices.tapped('none')
    expect(listed.calls).toEqual([])
    expect(lines(listed)).toEqual([W(1)])
  })

  it('a restored card found for an agent with cards joins them, its newest proceeding card alone kept', () => {
    const NOW = 1_800_000_000_000
    const restored = (line: string): StoredNotice =>
      ({ agentId: 'old', keys: ['claude:s1'], id: 'shown:k1', line, host: 'orca', at: NOW - 60_000 })
    const listed = (): ListedAgent[] => [{ agentId: 'new', session: 'claude:s1', panes: [] }]
    // Two waiting cards: both kept; the live one is the newer, so it stays shown, held again with its new place.
    const rig = desk({ clock: NOW, restored: [restored(W(1))] })
    say(rig, W(2), 'new')
    clear(rig)
    rig.notices.look(false, listed)
    expect(lines(rig, 'new')).toEqual([W(1), W(2)])
    expect(rig.calls).toEqual([['hold', 'new', qid(1), card(`${W(2)} (1/2)`)]])
    expect(rig.state.redraws).toEqual([['new']])
    // A plain card beside a proceeding one: both kept.
    const plain = desk({ clock: NOW, restored: [restored(VPN)] })
    say(plain, P(2), 'new')
    clear(plain)
    plain.notices.look(false, listed)
    expect(lines(plain, 'new')).toEqual([VPN, P(2)])
    expect(plain.ends).toEqual([])
    // Two proceeding cards: the newest is kept (rule 2), and the dial is left as it was.
    const going = desk({ clock: NOW, restored: [restored(P(1))] })
    say(going, P(2), 'new')
    clear(going)
    going.notices.look(false, listed)
    expect(lines(going, 'new')).toEqual([P(2)])
    expect(going.calls).toEqual([['close', 'new', 'shown:k1']])
    expect(going.state.redraws).toEqual([])
  })

  // Review focus 2 of docs/plans/2026-12-08-dial-needs-list-plan.md: a look can move a session's cards onto an agent
  // that holds some already. Each is a need still open: none is dropped, and the agent's next card is refused until it
  // is under ten.
  it('cards found for an agent past ten are all kept, and its next card is limited', () => {
    const NOW = 1_800_000_000_000
    const restored = Array.from({ length: 6 }, (_, i): StoredNotice =>
      ({ agentId: 'old', keys: ['claude:s1'], id: `shown:k${i + 1}`, line: W(i + 1), host: 'orca', at: NOW - 60_000 }))
    const rig = desk({ clock: NOW, restored })
    const own = Array.from({ length: 6 }, (_, i) => `Plain ${i + 1}`)
    for (const line of own) expect(say(rig, line, 'new').result).toBe('shown')
    clear(rig)
    rig.notices.look(false, () => [{ agentId: 'new', session: 'claude:s1', panes: [] }])
    const all = [...restored.map(({ line }) => line), ...own]
    expect(lines(rig, 'new')).toEqual(all)
    expect(rig.ends).toEqual([])
    expect(rig.notices.notify(notice(W(7), 'new')).result).toBe('limited')
    expect(rig.notices.done(by('new'), 'k1')).toBe(1)
    expect(rig.notices.done(by('new'), 'k2')).toBe(1)
    expect(rig.notices.notify(notice(W(7), 'new')).result).toBe('limited')
    expect(rig.notices.done(by('new'), 'k3')).toBe(1)
    expect(rig.notices.notify(notice(W(7), 'new')).result).toBe('shown')
    expect(lines(rig, 'new')).toEqual([...all.slice(3), W(7)])
  })
})

// Ken, 2026-12-07: an agent's exit or crash answers none of its asks. Its waiting cards, and since
// docs/plans/2026-12-08-dial-needs-list-design.md its plain ones, leave the dial and stay pending, as a card back from a
// restart does, until the same session comes back; its proceeding card goes.
describe('its agent\'s leaving keeps its waiting and plain cards', () => {
  type Rig = ReturnType<typeof desk>
  const KEYS = { a: ['claude:s1', 'herdr:w1:p1'] }
  /** [agentId]'s notice of [line], then the clock a minute on. */
  const say = ({ notices, state }: Rig, line: string, agentId = 'a') => {
    notices.notify(notice(line, agentId))
    state.at += 61_000
  }
  const card = (q: string, app = 'Orca') => [{ key: 'notice', q, options: [`In ${app}`] }]
  const row = (text: string, agentId = 'a') => ({ agentId, machineId: 'm', question: true, text })
  const lines = ({ notices }: Rig, caller: Parameters<Notices['list']>[0] = by('a')) => notices.list(caller).map(({ line }) => line)
  const clear = ({ calls, state }: Rig) => {
    calls.length = 0
    state.redraws.length = 0
  }
  /** a's two waiting cards, a's agent gone. */
  const left = (opts: Parameters<typeof desk>[0] = {}) => {
    const rig = desk({ keys: KEYS, ...opts })
    say(rig, W(1))
    say(rig, W(2))
    rig.notices.ended('a')
    clear(rig)
    return rig
  }

  it('its proceeding card goes; its waiting cards stay pending, with no face, row or need on the dial', () => {
    const rig = desk({ keys: KEYS })
    say(rig, W(1))
    say(rig, W(2))
    say(rig, P(3))
    say(rig, VPN, 'b')
    clear(rig)
    rig.notices.ended('a')
    expect(rig.ends).toEqual([['a', cid(3), 'proceeding', 'gone']])
    expect(rig.calls).toEqual([['close', 'a', qid(3)]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(rig.notices.pending('a')).toBe(true)
    expect(lines(rig)).toEqual([W(1), W(2)])
    expect(rig.notices.stored().map(({ line }) => line)).toEqual([W(1), W(2), VPN])
    expect(rig.notices.rows('m')).toEqual([row(VPN, 'b')])
    expect(rig.notices.needCards().map(({ agentId }) => agentId)).toEqual(['b'])
    expect(rig.notices.shown('a')).toBeUndefined()
  })

  // A plain card is a need still open, as a waiting one is: its agent's leaving answers it no more.
  it('its agent\'s leaving keeps its plain cards, found again by its session', () => {
    const rig = desk({ keys: KEYS })
    say(rig, VPN)
    say(rig, 'Another line')
    say(rig, P(3))
    clear(rig)
    rig.notices.ended('a')
    expect(rig.ends).toEqual([['a', cid(3), 'proceeding', 'gone']])
    expect(rig.notices.pending('a')).toBe(true)
    expect(lines(rig)).toEqual([VPN, 'Another line'])
    expect(rig.notices.rows('m')).toEqual([])
    expect(rig.notices.needCards()).toEqual([])
    // Its session back under a new id: found, held with no ring, and its waits are that agent's.
    rig.notices.look(false, () => [{ agentId: 'new', session: 'claude:s1', panes: [] }])
    expect(rig.calls.slice(1)).toEqual([['hold', 'new', qid(2), card('Another line (1/2)')]])
    expect(rig.moved).toEqual([['new', cid(1), 'plain'], ['new', cid(2), 'plain']])
    expect(lines(rig, by('new'))).toEqual([VPN, 'Another line'])
    expect(rig.ends).toHaveLength(1)
  })

  it('its waiting card on the dial: its question closes', () => {
    const rig = desk()
    say(rig, W(1))
    clear(rig)
    rig.notices.ended('a')
    expect(rig.calls).toEqual([['close', 'a', qid(1)]])
    expect(rig.state.redraws).toEqual([['a']])
    expect(rig.ends).toEqual([])
  })

  it('off the dial, it is neither answered nor tapped, nor sent again as a dial attaches', () => {
    const rig = left()
    rig.notices.attached()
    rig.notices.reask('a')
    expect(rig.calls).toEqual([])
    expect(rig.notices.pin(cid(1), 'a')).toEqual({ ok: false, why: 'gone' })
    expect(rig.notices.card(cid(1))).toBeUndefined()
    const who = { name: 'api', engine: 'claude', machine: 'Mac mini' }
    const named = left({ who })
    named.notices.tapped('a')
    named.notices.tapped('a', cid(1))
    expect(named.ends).toEqual([])
    expect(named.notices.from('a')).toBeUndefined()
  })

  // It rang as it came: back, it is held, never asked again.
  it.each<[string, string, ListedAgent]>([
    ['by its id', 'orca', { agentId: 'a', panes: [] }],
    ['by its session, under a new id', 'orca', { agentId: 'new', session: 'claude:s1', panes: ['herdr:w9:p9'] }],
    ['by its pane, for an agent that names no session', 'orca', { agentId: 'new', panes: ['herdr:w1:p1'] }],
    ['a Harness agent reopened, by its id', 'harness', { agentId: 'a', session: 'claude:s1', panes: [] }],
  ])('found again %s, it shows with no ring', (_, host, agent) => {
    const rig = left({ host })
    const app = host === 'harness' ? 'Tim' : 'Orca'
    rig.notices.look(host === 'harness', () => [agent])
    expect(rig.calls).toEqual([['hold', agent.agentId, qid(2), card(`${W(2)} (1/2)`, app)]])
    expect(rig.state.redraws).toEqual([[agent.agentId]])
    expect(rig.notices.rows('m')).toEqual([row(`${W(2)} (1/2)`, agent.agentId)])
    expect(rig.ends).toEqual([])
    // Each one is told found again, under its id or a new one, whose wait on the person is that agent's from now.
    expect(rig.moved).toEqual([[agent.agentId, cid(1), 'waiting'], [agent.agentId, cid(2), 'waiting']])
    clear(rig)
    rig.notices.attached()
    expect(rig.calls).toEqual([['hold', agent.agentId, qid(2), card(`${W(2)} (1/2)`, app)]])
  })

  it('its session\'s next card finds them, and rings alone', () => {
    const rig = left()
    say(rig, W(3))
    expect(rig.calls).toEqual([['ask', 'a', qid(3), card(`${W(3)} (1/3)`)]])
    expect(lines(rig)).toEqual([W(1), W(2), W(3)])
    expect(rig.moved).toEqual([['a', cid(1), 'waiting'], ['a', cid(2), 'waiting']])
  })

  // #5597, Q8: dials elsewhere let a card go as its agent leaves (away), and are posted it again as it is found (moved).
  it('a card found again under its own id is told found once; one never away is not', () => {
    const rig = left()
    say(rig, W(3), 'b')
    rig.notices.look(false, () => [{ agentId: 'a', panes: [] }, { agentId: 'b', panes: [] }])
    rig.notices.look(false, () => [{ agentId: 'a', panes: [] }, { agentId: 'b', panes: [] }])
    say(rig, W(4))
    expect(rig.moved).toEqual([['a', cid(1), 'waiting'], ['a', cid(2), 'waiting']])
  })

  it('its session\'s next card under another agent\'s id takes them over, their waits too', () => {
    const rig = left({ keys: { ...KEYS, n: ['claude:s1'] } })
    say(rig, W(3), 'n')
    expect(rig.calls).toEqual([['ask', 'n', qid(3), card(`${W(3)} (1/3)`)]])
    expect(lines(rig, by('n'))).toEqual([W(1), W(2), W(3)])
    expect(rig.moved).toEqual([['n', cid(1), 'waiting'], ['n', cid(2), 'waiting']])
  })

  it('another session in the same pane takes none of them', () => {
    const other = { agentId: 'b', keys: ['claude:s2', 'herdr:w1:p1'] }
    const rig = left({ keys: { ...KEYS, b: other.keys } })
    rig.notices.look(false, () => [{ agentId: 'b', session: 'claude:s2', panes: ['herdr:w1:p1'] }])
    say(rig, W(3), 'b')
    expect(rig.calls).toEqual([['ask', 'b', qid(3), card(W(3))]])
    expect(lines(rig, other)).toEqual([W(3)])
    expect(rig.notices.done(other, cid(1))).toBe(0)
    expect(lines(rig)).toEqual([W(1), W(2)])
    // A Harness agent back under its id with another conversation: what the one before asked is over (newConversation).
    const pane = left({ host: 'harness', keys: { a: ['claude:s1'] } })
    pane.notices.look(true, () => [{ agentId: 'a', session: 'claude:s2', panes: [] }])
    expect(pane.ends).toEqual([['a', cid(1), 'waiting', 'cleared'], ['a', cid(2), 'waiting', 'cleared']])
    expect(pane.notices.rows('m')).toEqual([])
    expect(pane.state.redraws).toEqual([])
  })

  // Claude Code's `/clear` or `/resume` is no exit (2026-12-07): the conversation before it is over in its process,
  // and what it asked is nobody's to answer, as after a new conversation in a Harness pane (newConversation).
  it('its session cleared in its process: its cards go as cleared, on the dial or kept since it left', () => {
    const rig = desk({ keys: KEYS })
    say(rig, W(1))
    say(rig, P(2))
    say(rig, VPN, 'b')
    clear(rig)
    rig.notices.cleared(by('a'))
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'cleared'], ['a', cid(2), 'proceeding', 'cleared']])
    expect(lines(rig)).toEqual([])
    expect(rig.notices.rows('m')).toEqual([row(VPN, 'b')])
    const kept = left()
    kept.notices.cleared(by('a'))
    expect(kept.ends).toEqual([['a', cid(1), 'waiting', 'cleared'], ['a', cid(2), 'waiting', 'cleared']])
    expect(lines(kept)).toEqual([])
    expect(kept.state.redraws).toEqual([])
  })

  // docs/plans/2026-12-08-dial-needs-list-design.md, "Decided (PM, 2026-12-08, the final review)", point 1: a card that
  // waits for its agent is on no dial, and lives 24 hours, so such cards could fill the forty and refuse every live
  // agent's card for a day, with nothing the person can see to clear. At the forty, a live agent's new card takes the
  // place of the oldest of them; a card on the dial never goes.
  it('forty cards of agents that left: a live agent\'s waiting card is shown, and the oldest unfound one goes (logged, counted)', () => {
    const rig = desk()
    // The oldest card is a live agent's, on the dial: it stays.
    say(rig, VPN, 'live')
    for (let n = 2; n <= 40; n++) {
      say(rig, W(n), `l${n}`)
      rig.notices.ended(`l${n}`)
    }
    expect(rig.notices.needCards().map(({ agentId }) => agentId)).toEqual(['live'])
    clear(rig)
    rig.logs.length = 0
    // Past the hour's twenty, so the new card rings.
    rig.state.at += NOTICE_HOUR_MS
    expect(rig.notices.notify(notice(W(41), 'n'))).toEqual({ result: 'shown', card: { id: cid(41), kind: 'waiting' } })
    expect(rig.ends).toEqual([['l2', cid(2), 'waiting', 'crowded']])
    expect(rig.calls).toEqual([['close', 'l2', qid(2)], ['ask', 'n', qid(41), card(W(41))]])
    expect(rig.state.redraws).toEqual([])
    // Logged in fixed words, and counted as a card dropped, with its day's counts.
    expect(rig.logs).toEqual([
      '[device] notices · full · dropped a card waiting for its agent', ...closeLog('dropped', rig.state.clock, { dropped: 1 }),
    ])
    expect(rig.notices.closes()).toEqual(went({ dropped: 1 }))
    expect(rig.notices.stored().map(({ line }) => line)).toEqual([VPN, ...Array.from({ length: 38 }, (_, i) => W(i + 3)), W(41)])
    expect(rig.notices.needCards().map(({ agentId }) => agentId)).toEqual(['live', 'n'])
    // A proceeding card is a new card too: the next oldest goes. One that replaces its agent's own is none.
    say(rig, P(42), 'p')
    say(rig, P(43), 'p')
    expect(rig.ends.slice(1)).toEqual([['l3', cid(3), 'waiting', 'crowded'], ['p', cid(42), 'proceeding', 'replaced']])
    expect(rig.notices.closes()).toEqual(went({ dropped: 3 }))
    expect(rig.notices.stored()).toHaveLength(40)
  })

  it('forty cards all on the dial: the new card is limited', () => {
    // a's two cards, found again by its id: on the dial from then.
    const rig = left()
    rig.notices.look(false, () => [{ agentId: 'a', panes: [] }])
    for (let n = 3; n <= 40; n++) say(rig, VPN, `o${n}`)
    // Behind another question of its agent, a card is still on the dial.
    rig.state.held.add('o3')
    clear(rig)
    const changes = rig.state.changes
    expect(rig.notices.notify(notice(VPN, 'o41'))).toEqual({ result: 'limited' })
    expect([rig.ends, rig.calls, rig.state.redraws, rig.state.changes]).toEqual([[], [], [], changes])
    expect(rig.notices.stored()).toHaveLength(40)
    // A caller's own cards that waited for it are its own again at its notify, on its dial: none goes for its new card.
    const own = left({ keys: { ...KEYS, n: ['claude:s1'] } })
    for (let n = 3; n <= 40; n++) say(own, VPN, `o${n}`)
    clear(own)
    expect(own.notices.notify(notice(W(3), 'n'))).toEqual({ result: 'limited' })
    expect([own.ends, own.calls]).toEqual([[], []])
    expect(lines(own)).toEqual([W(1), W(2)])
  })

  // An agent's ten is its own: at it, its next card is refused, even with cards that wait for their agents to go.
  it('an agent at its ten at the forty, with cards that wait for their agents: its eleventh is limited, and none goes', () => {
    const rig = desk()
    for (let n = 1; n <= 30; n++) {
      say(rig, VPN, `l${n}`)
      rig.notices.ended(`l${n}`)
    }
    const open = Array.from({ length: NOTICE_OPEN_MAX }, (_, i) => W(i + 1))
    for (const line of open) say(rig, line)
    expect(rig.notices.stored()).toHaveLength(40)
    clear(rig)
    expect(rig.notices.notify(notice(W(11), 'a'))).toEqual({ result: 'limited' })
    expect([rig.ends, rig.calls]).toEqual([[], []])
    expect(lines(rig)).toEqual(open)
    expect(rig.notices.stored()).toHaveLength(40)
  })

  // And of its agent's ten: its session back at ten keeps them all, and its eleventh is refused.
  it('its session back at ten open cards: its eleventh is limited, and none is dropped', () => {
    const rig = desk({ keys: KEYS })
    const open = Array.from({ length: NOTICE_OPEN_MAX }, (_, i) => i % 2 === 0 ? W(i + 1) : `Plain ${i + 1}`)
    for (const line of open) say(rig, line)
    rig.notices.ended('a')
    clear(rig)
    expect(rig.notices.notify(notice(W(11), 'a')).result).toBe('limited')
    expect([rig.ends, rig.calls]).toEqual([[], []])
    expect(lines(rig)).toEqual(open)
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

  // Ken, 2026-12-07: its agent's leaving keeps it, off the dial, for the same session to come back to.
  it('a waiting card whose agent left and never came back goes at its 24 hours', () => {
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    rig.notices.ended('a')
    clear(rig)
    pass(rig, DAY - 1)
    expect(lines(rig)).toEqual([W(1)])
    pass(rig, 1)
    expect(lines(rig)).toEqual([])
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'expired']])
    expect(rig.state.redraws).toEqual([])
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
    expect(told.notices.notify(notice(W(2), 'a')).result).toBe('shown')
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

  it('an older card that expires leaves the card shown held with its new place, without a ring', () => {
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
    replaced: [P(1), 'proceeding', {}, (rig) => say(rig, P(2))],
    prompted: [P(1), 'proceeding', {}, (rig) => rig.notices.prompted(by('a'), 'person')],
    said: [P(1), 'proceeding', {}, (rig) => rig.notices.prompted(by('a'), 'dial')],
    turned: [P(1), 'proceeding', { host: 'harness' }, (rig) => rig.notices.prompted(by('a'), 'turn')],
    replied: [W(1), 'waiting', {}, (rig) => { rig.notices.replied(cid(1)) }],
    clarified: [W(1), 'waiting', {}, (rig) => { rig.notices.clarified(cid(1)) }],
    tapped: [W(1), 'waiting', { who: { name: 'api', engine: 'claude', machine: 'Mac mini' } }, (rig) => rig.notices.tapped('a')],
    // Its agent's leaving keeps a waiting card (Ken, 2026-12-07) and a plain one (2026-12-08).
    gone: [P(1), 'proceeding', {}, (rig) => rig.notices.ended('a')],
    cleared: [W(1), 'waiting', { host: 'harness', keys: { a: ['claude:S1'] } }, (rig) =>
      rig.notices.look(true, () => [{ agentId: 'a', session: 'claude:S2', panes: [] }])],
    expired: [W(1), 'waiting', {}, (rig) => {
      rig.state.clock += 24 * 3_600_000
      for (const timer of rig.state.timers.filter(({ live }) => live)) {
        timer.live = false
        timer.run()
      }
    }],
    // Its agent left, and a live agent's new card came at the forty.
    crowded: [W(1), 'waiting', {}, (rig) => {
      rig.notices.ended('a')
      for (let n = 2; n <= 41; n++) say(rig, VPN, `o${n}`)
    }],
    // The person cleared it from a dial (needs.ignore).
    ignored: [W(1), 'waiting', {}, (rig) => { rig.notices.ignored(cid(1)) }],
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
    done: 'done', prompted: 'typed', said: 'voice', replied: 'voice', clarified: 'clarify',
    turned: 'turn', gone: 'gone', tapped: 'gone', cleared: 'gone', expired: 'expired', replaced: 'dropped', crowded: 'dropped',
    ignored: 'ignored',
  }

  // Diego, 2026-11-30: every close keeps its reason, in fixed words, so that what took a card can be read from the log.
  // A card crowded out says first that the forty were full, as its reason is a replaced card's too.
  it.each(Object.entries(ENDS))('%s keeps its reason, logged and counted, with nothing of the card', (end, [line, , opts, ending]) => {
    const reason = REASON[end as NoticeEnd]
    const rig = desk({ ...opts, keys: { a: ['claude:sess-7f3a', '%1'] } })
    say(rig, line)
    expect(rig.logs).toEqual([])
    expect(rig.notices.closes()).toEqual(went({}))
    ending(rig)
    const full = end === 'crowded' ? ['[device] notices · full · dropped a card waiting for its agent'] : []
    expect(rig.logs).toEqual([...full, ...closeLog(reason, rig.state.clock, { [reason]: 1 })])
    expect(rig.notices.closes()).toEqual(went({ [reason]: 1 }))
    expect(rig.logs.filter((said) => [line, cid(1), 'sess-7f3a', '%1', 'api'].some((own) => said.includes(own)))).toEqual([])
  })

  // Ken, 2026-12-07: a card ends only by what this table names; the last dial's unplug is no end.
  it('NOTICE_REASON names each end and no other', () => {
    expect(Object.keys(NOTICE_REASON).sort()).toEqual(Object.keys(ENDS).sort())
  })

  it.each(Object.keys(ENDS) as NoticeEnd[])('%s says whether the person answered', (end) => {
    expect(NOTICE_REASON[end]).toBe(REASON[end])
    expect(noticeAnswered(end)).toBe(
      ['done', 'prompted', 'said', 'turned', 'replied'].includes(end))
  })

  // Ken, 2026-12-07: no end is left by which the dial's words close a waiting card.
  it('every end there is is in the table of ends', () => {
    expect(Object.keys(NOTICE_REASON).sort()).toEqual(Object.keys(REASON).sort())
  })

  // Built from local time, so a day is the person's day whatever the zone the test runs in.
  it('a new local day starts the day\'s counts at zero, not the counts since the start', () => {
    const rig = desk({ clock: new Date(2026, 10, 30, 23, 59).getTime() })
    say(rig, W(1))
    say(rig, P(2), 'b')
    rig.notices.done(by('a'), cid(1))
    const before = rig.notices.closes()
    rig.state.clock = new Date(2026, 11, 1, 0, 1).getTime()
    rig.notices.ended('b')
    expect(rig.logs).toEqual([
      '[device] notice · done',
      '[device] notices · day 2026-11-30 · done 1 · typed 0 · voice 0 · clarify 0 · turn 0 · gone 0 · expired 0 · dropped 0 · ignored 0',
      '[device] notice · gone',
      '[device] notices · day 2026-12-01 · done 0 · typed 0 · voice 0 · clarify 0 · turn 0 · gone 1 · expired 0 · dropped 0 · ignored 0',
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

    // A card can be found by an agent that is not its session's: one back from a restart taken over by a Harness agent,
    // whose turn start names no session and cannot tell who started it. Another session in its pane is not its agent, as
    // a look finds none there (Ken, 2026-12-07): it takes none of the cards.
    it.each<[string, string[], 'person' | 'turn', NoticeEnd[]]>([
      ['a Harness agent\'s turn', [], 'turn', ['turned']],
      ['another session\'s in its pane', ['claude:s2', 'herdr:w1:p1'], 'person', []],
    ])('%s marks nothing', (_, keys, who, ends) => {
      const shown = { agentId: 'old', keys: ['claude:s1', 'herdr:w1:p1'], prompted: false }
      const rig = desk({ clock: NOW, restored: [kept(1, shown), kept(2, { ...shown, line: P(2), prompted: undefined })] })
      rig.notices.prompted({ agentId: keys.length > 0 ? 'new' : 'old', keys }, who)
      expect(marks(rig)[0]).toBe(false)
      expect(rig.ends).toEqual(ends.map((end) => ['old', cid(2), 'proceeding', end]))
    })

    it('a caller no list holds names no key: its session\'s prompt marks its card, whatever keys it has by then', () => {
      const rig = desk({ who: WHO })
      say(rig, W(1))
      rig.notices.prompted({ agentId: 'a', keys: ['codex:s1', 'herdr:w1:p1'] }, 'person')
      expect(marks(rig)).toEqual([true])
    })

    // A prompt closes a proceeding card; a plain one stays until its agent closes it.
    it.each([['proceeding', P(1), 'prompted'], ['plain', VPN, 'done']] as const)('a %s card carries none', (kind, line, end) => {
      const rig = desk()
      say(rig, line)
      expect(rig.notices.stored()[0]).not.toHaveProperty('prompted')
      rig.notices.prompted(by('a'), 'person')
      rig.notices.done(by('a'), 'all')
      const card = { kind, host: 'orca', keys: [], who: undefined, prompted: undefined }
      expect(rig.gone).toEqual([['a', { ...card, id: cid(1), at: 0 }, end]])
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
          // A second one changes nothing; once they are over, the next closes the proceeding card.
          rig.notices.prompted(start, who, true)
          expect(rig.state.changes).toBe(changes + 1)
          rig.notices.prompted(start, who)
          expect(rig.ends.map(([, id, kind]) => [id, kind])).toEqual([[cid(2), 'proceeding']])
          // What it kept is what each end is told, and comes back after a restart.
          expect(desk({ restored: rig.notices.stored() }).notices.stored().map(({ prompted }) => prompted)).toEqual([true, true])
          rig.notices.replied(cid(1))
          rig.notices.ended('a')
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

        it.each([['under its own id', 'a'], ['under the id of the row it had', 'old']])(
          'kept %s: its own prompt marks the waiting one, closes the proceeding one, and keeps the plain one', (_, agentId) => {
            const rig = back({ agentId, keys: ['claude:s1'] })
            rig.notices.prompted(own, 'person')
            expect(marks(rig)).toEqual([true, undefined])
            expect(rig.ends.map(([, id]) => id)).toEqual([cid(2)])
          })

        it.each([['under its own id', 'a'], ['under the id of the row it had', 'old']])(
          'kept %s: while a card\'s words are on their way its own prompt only marks', (_, agentId) => {
            const rig = back({ agentId, keys: ['claude:s1'] })
            rig.notices.prompted(own, 'person', true)
            expect(marks(rig)).toEqual([true, undefined, undefined])
            expect(rig.ends).toEqual([])
          })
      })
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
  /** How many of the hour's twenty are left: rings of other agents, each gone again, until one is quiet. A quiet card
   *  is shown too, so the count stops at the first with no `newAt`, and at twenty-one at most. */
  const hourLeft = ({ notices }: Rig) => {
    let n = 0
    for (; n <= NOTICE_HOUR_MAX; n++) {
      const { card } = notices.notify(notice(P(n), `left${n}`))
      const rang = card !== undefined && notices.card(card.id)?.newAt !== undefined
      notices.ended(`left${n}`)
      if (!rang) break
    }
    return n
  }
  const kept = (over: Partial<StoredNotice> = {}): StoredNotice =>
    ({ agentId: 'a', keys: ['claude:S1'], id: qid(90), line: W(90), host: 'orca', at: NOW - 60_000, ...over })

  it('a row is the card\'s own line, with the session that rang and who its caller is', () => {
    const rig = desk({ clock: NOW, hosts: { h: 'harness' }, keys: {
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
    const unlisted = desk({ who: WHO })
    say(unlisted, W(1))
    expect(unlisted.notices.needCards()).toEqual(
      [{ id: cid(1), agentId: 'a', line: W(1), kind: 'waiting', host: 'orca', who: WHO, at: 0, newAt: 0 }])
  })

  it('card answers the card of that id, and none for an id no card has', () => {
    const rig = desk()
    say(rig, W(1))
    say(rig, P(2))
    expect(rig.notices.card(cid(2))).toEqual(
      { id: cid(2), agentId: 'a', line: P(2), kind: 'proceeding', host: 'orca', at: 0, newAt: MIN })
    rig.notices.done(by('a'), cid(2))
    expect(rig.notices.card(cid(2))).toBeUndefined()
  })

  it('two waiting cards of an agent are both new and take two of the hour\'s twenty', () => {
    const rig = desk()
    expect(say(rig, W(1))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting' } })
    expect(say(rig, W(2))).toEqual({ result: 'shown', card: { id: cid(2), kind: 'waiting' } })
    expect(news(rig)).toEqual([[cid(1), 0], [cid(2), MIN]])
    expect(hourLeft(rig)).toBe(18)
  })

  it('the hour\'s twenty make a card behind another quiet: a row, never new', () => {
    const rig = desk()
    say(rig, W(1))
    expect(hourLeft(rig)).toBe(19)
    expect(say(rig, W(2))).toEqual({ result: 'shown', card: { id: cid(22), kind: 'waiting', quiet: true } })
    expect(news(rig)).toEqual([[cid(1), 0], [cid(22), undefined]])
  })

  // P3: it asks nothing of the person, so it rings there and takes no screen, which its row says by its kind.
  it('a proceeding card behind a waiting one is new too, and rang', () => {
    const rig = desk()
    say(rig, W(1))
    expect(say(rig, P(2)).card).toEqual({ id: cid(2), kind: 'proceeding' })
    expect(rig.notices.needCards().map(({ kind, newAt }) => [kind, newAt])).toEqual([['waiting', 0], ['proceeding', MIN]])
  })


  // O6: what was held back behind a question is new as that one closes, and rings then.
  describe('behind another question of its agent', () => {
    it('a card is no row, and is new once, as that question closes', () => {
      const rig = desk()
      rig.state.held.add('a')
      expect(say(rig, W(1)).result).toBe('shown')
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
      const rig = desk()
      rig.state.held.add('a')
      say(rig, W(1))
      rig.state.held.delete('a')
      say(rig, W(2))
      rig.notices.attached()
      expect(news(rig)).toEqual([[cid(1), undefined], [cid(2), MIN]])
    })

  })

  describe('after a restart', () => {
    const listed = (): ListedAgent[] => [{ agentId: 'a', session: 'claude:S1', panes: [] }]

    // It rang before the restart: a question's close and a dial that attaches leave it.
    it('a restored card is a row once its agent is listed, never new', () => {
      const rig = desk({ clock: NOW, restored: [
        kept(), kept({ id: qid(91), line: P(91) }), kept({ agentId: 'w', keys: [], id: qid(92), host: '', who: WHO }),
      ] })
      expect(news(rig)).toEqual([[cid(92), undefined]])
      rig.notices.look(false, listed)
      const rows = [[cid(90), undefined], [cid(91), undefined], [cid(92), undefined]]
      expect(news(rig)).toEqual(rows)
      rig.notices.reask('a')
      rig.notices.reask('w')
      rig.notices.attached()
      expect(news(rig)).toEqual(rows)
      expect(hourLeft(rig)).toBe(20)
    })

    it('a new card behind a restored one is new', () => {
      const rig = desk({ clock: NOW, restored: [kept()], keys: { a: ['claude:S1'] } })
      expect(say(rig, W(1)).card).toEqual({ id: cid(1), kind: 'waiting' })
      expect(news(rig)).toEqual([[cid(90), undefined], [cid(1), 0]])
    })

  })

  // P1: only the card of a caller no list holds goes by a tap. Two callers with no session in one folder share an agent.
  describe('a tap that names a row', () => {
    const twoCallers = () => {
      const rig = desk({ who: WHO })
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

    it('ends none on a dial with a ✕ for it, and says it is such a caller\'s', () => {
      const rig = twoCallers()
      expect(rig.notices.tapped('a', cid(2), true)).toBe(true)
      expect(rig.notices.tapped('a', 'ffffffff', true)).toBe(false)
      expect(rig.ends).toEqual([])
    })

    it('ends nothing by an id no card has or another agent\'s, the card shown least of all', () => {
      const rig = twoCallers()
      rig.notices.tapped('a', 'ffffffff')
      rig.notices.tapped('a', '')
      rig.notices.tapped('b', cid(1))
      expect(rig.ends).toEqual([])
    })

    it('ends none of a listed caller', () => {
      const rig = desk()
      say(rig, W(1))
      rig.notices.tapped('a', cid(1))
      expect(rig.ends).toEqual([])
    })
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
  const rigged = (over: Parameters<typeof desk>[0] = {}) => desk({ host: 'ghostty', clock: NOW, keys: KEYS, ...over })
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

  // A Harness pane's words now go by the core's delivery, which tells whether they reached it (#4829), so its card is
  // pinned as an outside one is.
  it.each([['waiting', W(1)], ['plain', VPN]])('pins a Harness pane\'s %s card that names its session, as an outside one', (_, line) => {
    const rig = rigged({ hosts: { h: 'harness' }, keys: { ...KEYS, h: ['claude:H1', '%1'] } })
    say(rig, line, 'h')
    expect(rig.notices.pin(cid(1), 'h')).toStrictEqual(
      { ok: true, pin: { id: cid(1), agentId: 'h', engine: 'claude', session: 'claude:H1', line, at: NOW } })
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
    // Its agent's card shown is held again with its new place.
    expect(rig.calls.map(([call, , id]) => [call, id])).toEqual([['close', qid(1)], ['hold', qid(3)]])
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
    const rig = desk()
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
    expect(rig.calls.map(([call, , id]) => [call, id])).toEqual([['close', qid(1)], ['hold', qid(3)]])
    expect(rig.notices.closes()).toEqual(went({ clarify: 1 }))
    expect(noticeAnswered('clarified')).toBe(false)
  })

  it('clarified of a card gone is false, and changes and writes nothing', () => {
    const rig = desk()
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
    const rig = desk()
    ring(rig, W(1))
    const release = rig.notices.claim(cid(1))
    expect(rig.notices.clarified(cid(1))).toBe(true)
    expect(rig.notices.claim(cid(1))).toBeUndefined()
    release!()
    expect(rig.notices.claim(cid(1))).toBeTypeOf('function')
  })
})

// docs/plans/2026-12-11-pro-needs-ignore-design.md: the Pro's ✕ clears a card from every dial, as its agent's --done
// would, and its agent is told nothing.
describe('the person ignored a card', () => {
  type Rig = ReturnType<typeof desk>
  const ring = ({ notices }: Rig, line: string, agentId = 'a') => notices.notify(notice(line, agentId))

  it('ignored takes that card alone, by its own reason, and is no answer', () => {
    const rig = desk()
    ring(rig, W(1))
    const { changes } = rig.state
    rig.calls.length = 0
    expect(rig.notices.ignored(cid(1))).toBe(true)
    expect(rig.notices.list(by('a'))).toEqual([])
    expect(rig.state.changes).toBe(changes + 1)
    expect(rig.calls).toEqual([['close', 'a', qid(1)]])
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'ignored']])
    expect(rig.logs).toEqual(closeLog('ignored', rig.state.clock, { ignored: 1 }))
    expect(rig.logs.at(-1)).toMatch(/ · ignored 1$/)
    expect(rig.notices.closes().ignored).toBe(1)
    expect(noticeAnswered('ignored')).toBe(false)
  })

  // Two dials' ✕ on the same row, or a stale one: one clear, one count.
  it('ignored of a card gone, or of an id no card has, is false, and changes, counts and writes nothing', () => {
    const rig = desk()
    ring(rig, W(1))
    rig.notices.ignored(cid(1))
    const { changes } = rig.state
    const closes = rig.notices.closes()
    rig.calls.length = 0
    rig.logs.length = 0
    expect(rig.notices.ignored(cid(1))).toBe(false)
    expect(rig.notices.ignored('ffffffff')).toBe(false)
    expect(rig.state.changes).toBe(changes)
    expect(rig.notices.closes()).toEqual(closes)
    expect([rig.calls, rig.logs]).toEqual([[], []])
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'ignored']])
  })

  // Review Focus 4: another dial's Reply on it is on its way. The card goes as a --done would; the send goes as pinned.
  it('ignored takes a card an answer is on its way for, and the answer\'s end finds it gone', () => {
    const rig = desk()
    ring(rig, W(1))
    const release = rig.notices.claim(cid(1))
    expect(rig.notices.ignored(cid(1))).toBe(true)
    expect(rig.notices.list(by('a'))).toEqual([])
    expect(() => release!()).not.toThrow()
    expect(rig.notices.replied(cid(1))).toBe(false)
    expect(rig.ends).toEqual([['a', cid(1), 'waiting', 'ignored']])
    expect(rig.notices.closes()).toEqual(went({ ignored: 1 }))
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
  const all = ({ notices, state: { changes, redraws, ids, timers }, calls, logs, ends }: ReturnType<typeof desk>) => structuredClone({
    stored: notices.stored(), rows: notices.rows('m'), needCards: notices.needCards(), closes: notices.closes(), shown: notices.shown('a'),
    list: notices.list(by('a')), changes, redraws, ids, timers: timers.length, calls, logs, ends })

  it.each<[string, string]>([
    ['waiting', W(9)], ['proceeding', P(9)], ['plain', VPN],
  ])('is not needed, and moves nothing, its agent\'s restored card neither: %s, "%s"', (kind, line) => {
    const rig = desk({ clock: NOW, keys: { a: ['claude:S1'] }, restored: [kept] })
    const { notices, state, counted } = rig
    notices.notify(notice(W(1), 'b'))
    const before = all(rig)
    state.clarifying.add('a')
    expect(notices.notify(notice(line, 'a'))).toEqual(HELD)
    expect(all(rig)).toEqual(before)
    expect(counted.at(-1)).toEqual(['claude', 'not needed', kind])
  })

  it('is not needed with cards of its agent shown and behind, and leaves each as it was', () => {
    const rig = desk({ clock: NOW })
    const { notices, state } = rig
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

  it.each<[string, string]>([
    ['another line', W(2)], ['the same line', W(1)],
  ])('the first one after it is shown and rings in the same minute, not limited: %s, "%s"', (_, line) => {
    const { notices, state, calls, counted } = desk()
    state.clarifying.add('a')
    for (let n = 0; n < 5; n++) expect(notices.notify(notice(W(1), 'a'))).toEqual(HELD)
    state.clarifying.delete('a')
    expect(notices.notify(notice(line, 'a'))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting' } })
    expect(calls).toEqual([['ask', 'a', qid(1), expect.anything()]])
    expect(notices.needCards().map(({ newAt }) => newAt)).toEqual([0])
    expect(counted.at(-1)).toEqual(['claude', 'shown', 'waiting'])
  })

  it('takes none of the hour\'s twenty', () => {
    const { notices, state, asks } = desk()
    state.clarifying.add('a')
    for (let n = 0; n < 25; n++) {
      notices.notify(notice(W(n), 'a'))
      state.at += MIN
    }
    for (let n = 0; n < 20; n++) expect(notices.notify(notice(VPN, `b${n}`)).result).toBe('shown')
    expect(asks()).toHaveLength(20)
    // The twenty-first is quiet.
    expect(notices.notify(notice(VPN, 'b20')).card).toEqual({ id: cid(21), kind: 'plain', quiet: true })
    expect(asks()).toHaveLength(20)
    expect(notices.card(cid(21))).toMatchObject({ newAt: undefined })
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

// docs/plans/2026-12-02-notice-long-design.md, "The desk": a notice the line cut carries its whole text, kept beside the
// line and cleaned as it is. What answers or quotes the card reads it; every list and frame reads the line as before.
describe('a card\'s whole text', () => {
  const MIN = 61_000
  const NOW = 1_800_000_000_000
  const WHO = { name: 'staging-api', engine: 'claude', machine: 'Mac mini' }
  const QUESTION = 'Merge the release branch now, or wait for the nightly tests to finish first? '.repeat(4)
  /** What the command sends for that question: the line, and the whole text it cut. */
  const LINE = composeNotice(QUESTION, 'merge', 'waiting')
  const FULL = composeNotice(QUESTION, 'merge', 'waiting', NOTICE_FULL)
  const long = (full = FULL): NoticeAsk => ({ ...notice(LINE, 'a'), full })
  const rigged = (over: Parameters<typeof desk>[0] = {}) => desk({ clock: NOW, keys: { a: ['claude:S1'] }, ...over })

  it('a card keeps its whole text beside its line, cleaned as the line is', () => {
    const { notices, state } = rigged()
    notices.notify(long())
    state.at += MIN
    // Letters the round dial cannot draw become ?, and past 956 bytes it is cut between letters, with …
    notices.notify({ ...notice(`🙏 ${'ế'.repeat(100)}`, 'a'), full: `🙏 ${'ế'.repeat(400)}` })
    expect(notices.needCards().map(({ line, full }) => [line, full])).toEqual([
      [LINE, FULL],
      [`? ${'ế'.repeat(78)}…`, `? ${'ế'.repeat(317)}…`],
    ])
  })

  it('a card with none has no full', () => {
    const { notices } = rigged()
    notices.notify(notice(W(1), 'a'))
    expect(Object.keys(notices.needCards()[0])).not.toContain('full')
    expect(Object.keys(notices.stored()[0])).not.toContain('full')
    expect(notices.pin(cid(1), 'a')).toStrictEqual(
      { ok: true, pin: { id: cid(1), agentId: 'a', engine: 'claude', session: 'claude:S1', line: W(1), at: NOW } })
  })

  // Their lines are the same 120 letters: the same text, the open card it finds, is the whole text's.
  it('two long notices that share their first 120 letters are two notices', () => {
    const { notices, state } = rigged()
    const other = composeNotice(`${QUESTION}Or ship it tonight?`, 'merge', 'waiting', NOTICE_FULL)
    expect(notices.notify(long()).result).toBe('shown')
    state.at += MIN
    expect(notices.notify(long(other))).toEqual({ result: 'shown', card: { id: cid(2), kind: 'waiting' } })
    state.at += MIN
    expect(notices.notify(long())).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting' }, same: true })
    expect(notices.needCards().map(({ line, full }) => [line, full])).toEqual([[LINE, FULL], [LINE, other]])
  })

  it('the pin carries the whole text', () => {
    const { notices } = rigged()
    notices.notify(long())
    expect(notices.pin(cid(1), 'a')).toStrictEqual(
      { ok: true, pin: { id: cid(1), agentId: 'a', engine: 'claude', session: 'claude:S1', line: LINE, full: FULL, at: NOW } })
  })

  // N5: its answer is capped at 24 KiB (NOTICE_LIST_ANSWER_MAX), which forty whole texts would pass.
  it('--list prints the line', () => {
    const { notices } = rigged()
    notices.notify(long())
    expect(notices.list(by('a'))).toStrictEqual([{ id: cid(1), at: NOW, kind: 'waiting', line: LINE }])
  })

  it('the drawer and the question read the line', () => {
    const { notices, asks } = rigged()
    notices.notify(long())
    expect(asks()).toEqual([['ask', 'a', qid(1), [{ key: 'notice', q: LINE, options: ['In Orca'] }]]])
    expect(notices.rows('m')).toEqual([{ agentId: 'a', machineId: 'm', question: true, text: LINE }])
  })

  it('the whole text comes back after a restart', () => {
    const { notices } = rigged({ who: WHO })
    notices.notify(long())
    const stored = notices.stored()
    expect(stored.map(({ line, full }) => [line, full])).toEqual([[LINE, FULL]])
    const back = desk({ clock: NOW, restored: stored })
    expect(back.notices.needCards().map(({ line, full }) => [line, full])).toEqual([[LINE, FULL]])
  })
})

// docs/plans/2026-12-08-dial-needs-list-design.md: the limits decide whether a card sounds, never whether it shows, and the
// same need rung again is the card already open for it, which adds no count (PO and PM, 2026-12-08, 7).
describe('the limits gate the sound, and the same text is the open card', () => {
  const MIN = 60_000
  const NOW = 1_800_000_000_000
  const card = (q: string) => [{ key: 'notice', q, options: ['In Orca'] }]
  const news = ({ notices }: ReturnType<typeof desk>) => notices.needCards().map(({ id, newAt }) => [id, newAt])

  it('the same line again answers the open card\'s id, same, and changes nothing', () => {
    const rig = desk({ clock: NOW })
    rig.notices.notify(notice(W(1), 'a'))
    rig.calls.length = 0
    const { changes } = rig.state
    for (const later of [5 * MIN, 30 * MIN]) {
      rig.state.at = later
      expect(rig.notices.notify(notice(W(1), 'a'))).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting' }, same: true })
    }
    expect([rig.state.changes, rig.calls, rig.state.redraws, rig.state.ids]).toEqual([changes, [], [], 1])
    expect(rig.counted).toEqual([['claude', 'shown', 'waiting']])
    expect(news(rig)).toEqual([[cid(1), 0]])
    // Another agent's same line is a card of its own, and so is the same line with another whole text.
    expect(rig.notices.notify(notice(W(1), 'b')).card).toEqual({ id: cid(2), kind: 'waiting' })
    rig.state.at += MIN
    expect(rig.notices.notify({ ...notice(W(1), 'a'), full: `${W(1)} in full` }).card).toEqual({ id: cid(3), kind: 'waiting' })
  })

  it('the same line at its agent\'s ten is the open card, not limited', () => {
    const rig = desk()
    for (let n = 1; n <= 10; n++) {
      rig.notices.notify(notice(W(n), 'a'))
      rig.state.at += MIN
    }
    expect(rig.notices.notify(notice(W(11), 'a'))).toEqual({ result: 'limited' })
    expect(rig.notices.notify(notice(W(4), 'a'))).toEqual({ result: 'shown', card: { id: cid(4), kind: 'waiting' }, same: true })
    expect(rig.counted.map(([, result]) => result)).toEqual([...Array(10).fill('shown'), 'limited'])
  })

  it('the same line after that card closed is a new card, quiet within 10 minutes', () => {
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    rig.state.at = 2 * MIN
    rig.notices.done(by('a'), cid(1))
    rig.calls.length = 0
    // Quiet, and it says so: its wait is no ring answered.
    expect(rig.notices.notify(notice(W(1), 'a'))).toStrictEqual({ result: 'shown', card: { id: cid(2), kind: 'waiting', quiet: true } })
    expect(rig.calls).toEqual([['hold', 'a', qid(2), card(W(1))]])
    expect(news(rig)).toEqual([[cid(2), undefined]])
    rig.state.at = 10 * MIN
    rig.notices.done(by('a'), cid(2))
    rig.calls.length = 0
    expect(rig.notices.notify(notice(W(1), 'a')).card).toStrictEqual({ id: cid(3), kind: 'waiting' })
    expect(rig.calls).toEqual([['ask', 'a', qid(3), card(W(1))]])
    expect(news(rig)).toEqual([[cid(3), 10 * MIN]])
  })

  // Review Focus 3: a card held back behind another question is new as that one closes (reask), and asked when a dial
  // attaches; one the limits made quiet must ring at neither.
  it('a quiet card stays quiet when another question of its agent closes and when a dial attaches', () => {
    const rig = desk()
    rig.notices.notify(notice(W(1), 'a'))
    rig.state.at = 30_000
    rig.state.held.add('a')
    rig.notices.notify(notice(W(2), 'a'))
    rig.state.held.delete('a')
    rig.notices.reask('a')
    rig.notices.attached()
    expect(rig.asks()).toEqual([['ask', 'a', qid(1), card(W(1))]])
    expect(rig.calls.slice(-2)).toEqual([['hold', 'a', qid(2), card(`${W(2)} (1/2)`)], ['hold', 'a', qid(2), card(`${W(2)} (1/2)`)]])
    expect(news(rig)).toEqual([[cid(1), 0], [cid(2), undefined]])
  })

  it('the same text finds a restored card of the session and makes it the caller\'s', () => {
    const kept: StoredNotice = { agentId: 'old', keys: ['claude:S1'], id: qid(90), line: W(90), host: 'orca', at: NOW - MIN }
    const rig = desk({ clock: NOW, keys: { a: ['claude:S1'] }, restored: [kept] })
    expect(rig.notices.notify(notice(W(90), 'a'))).toEqual({ result: 'shown', card: { id: cid(90), kind: 'waiting' }, same: true })
    expect(rig.moved).toEqual([['a', cid(90), 'waiting']])
    expect(rig.notices.list(by('a')).map(({ id }) => id)).toEqual([cid(90)])
    expect([rig.counted, rig.asks(), rig.state.ids]).toEqual([[], [], 0])
    // On the dial again, held: it rang before the restart.
    expect(rig.calls).toEqual([['hold', 'a', qid(90), card(W(90))]])
    expect(news(rig)).toEqual([[cid(90), undefined]])
  })

  // Two restored proceeding cards of one session, under two agents' ids: the same text of one makes both the caller's,
  // which then holds one proceeding card, the one it said again, whose id it was answered, as its file keeps one an
  // agent.
  it('the same text that finds a restored proceeding card leaves one proceeding card, and the file reads back', () => {
    const restored: StoredNotice[] = [
      { agentId: 'x', keys: ['claude:S'], id: qid(91), line: P(1), host: 'orca', at: NOW - 2 * MIN },
      { agentId: 'y', keys: ['claude:S'], id: qid(92), line: P(2), host: 'orca', at: NOW - MIN },
    ]
    const rig = desk({ clock: NOW, keys: { x: ['claude:S'] }, restored })
    expect(rig.notices.notify(notice(P(1), 'x'))).toEqual({ result: 'shown', card: { id: cid(91), kind: 'proceeding' }, same: true })
    expect(rig.notices.list(by('x')).map(({ id, kind }) => [id, kind])).toEqual([[cid(91), 'proceeding']])
    expect(rig.ends).toEqual([['x', cid(92), 'proceeding', 'replaced']])
    const folder = mkdtempSync(join(tmpdir(), 'dial-notices-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const file = join(folder, NOTICES_FILE)
    const logs: string[] = []
    const noticeFile = (cards: () => readonly StoredNotice[]) =>
      new NoticeFile({ file, cards, after: () => () => {}, log: (line) => logs.push(line) })
    const written = noticeFile(() => rig.notices.stored())
    written.changed()
    written.close()
    expect(noticeFile(() => []).load()).toStrictEqual(rig.notices.stored())
    expect(logs).toEqual([])
  })
  // A quota stop's row (#5343) rings under the same limits as the cards: one a minute an agent, twenty an hour.
  it("sounds() takes from notify's limits", () => {
    const rig = desk()
    expect(rig.notices.notify(notice(VPN, 'a1')).card).not.toHaveProperty('quiet')
    expect(rig.notices.sounds('a1', 'x')).toBe(false)
    expect(rig.notices.sounds('a2', 'x')).toBe(true)
    rig.state.at = MIN - 1
    expect(rig.notices.sounds('a2', 'x')).toBe(false)
  })
})

// No dial here, and the account has one elsewhere: the card is made as notify makes it, and counted only once a dial
// there took it, or withdrawn as if never made (docs/plans/2026-12-17-notify-across-machines-design.md).
describe('a notice offered to dials elsewhere', () => {
  const MIN = 61_000
  const card = (q: string) => [{ key: 'notice', q, options: ['In Terminal'] }]
  /** A desk whose agents are in a terminal no host names. */
  const offering = (opts: Parameters<typeof desk>[0] = {}) => desk({ host: '', ...opts })

  it('counts an offered card only when a dial elsewhere took it', () => {
    const { notices, state, counted } = offering({ connected: false })
    const offer = notices.offer(notice(W(1)))
    expect(offer.pending).toBe(true)
    expect(offer.outcome).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting' } })
    expect(state.resolved).toBe(1)
    expect(counted).toEqual([])
    expect(notices.stored().map(({ line }) => line)).toEqual([W(1)])
    expect(offer.take()).toEqual(offer.outcome)
    expect(counted).toEqual([['claude', 'shown', 'waiting']])
    // Once: a second answer counts nothing more, and withdraws nothing.
    expect(offer.take()).toEqual(offer.outcome)
    expect(offer.withdraw('no dial')).toEqual(offer.outcome)
    expect(counted).toHaveLength(1)
    expect(notices.stored().map(({ line }) => line)).toEqual([W(1)])
  })

  it('withdraws a card no dial took: nothing stored, counted as said, its minute free', () => {
    const { notices, state, calls, counted, ends } = offering()
    notices.notify(notice(W(1)))
    state.at = MIN
    counted.length = 0
    calls.length = 0
    const offer = notices.offer(notice(W(2)))
    const closes = notices.closes()
    const changes = state.changes
    expect(offer.withdraw('no dial')).toEqual({ result: 'no dial' })
    expect(notices.stored().map(({ id }) => id)).toEqual([qid(1)])
    expect(state.changes).toBeGreaterThan(changes)
    expect(notices.closes()).toEqual(closes)
    expect(ends).toEqual([])
    expect(counted).toEqual([['claude', 'no dial', 'waiting']])
    // Its question closes, and the card before it is back on the dial, held: it rang as it came.
    expect(calls).toEqual([['close', 'a1', qid(1)], ['ask', 'a1', qid(2), card(`${W(2)} (1/2)`)], ['close', 'a1', qid(2)],
      ['hold', 'a1', qid(1), card(W(1))]])
    expect(notices.list(by('a1')).map(({ id }) => id)).toEqual([cid(1)])
    // Its line and its minute are free: the same need sounds now.
    expect(notices.notify(notice(W(2))).card).toEqual({ id: cid(3), kind: 'waiting' })
    expect(notices.offer(notice(VPN, 'a2')).withdraw('limited')).toEqual({ result: 'limited' })
    expect(counted.slice(1)).toEqual([['claude', 'shown', 'waiting'], ['claude', 'limited', 'plain']])
  })

  it('answers the same need with its open card at once, offering nothing', () => {
    const { notices, state, calls, counted } = offering()
    notices.notify(notice(W(1)))
    state.at = MIN
    calls.length = 0
    counted.length = 0
    const offer = notices.offer(notice(W(1)))
    expect(offer.pending).toBe(false)
    expect(offer.outcome).toEqual({ result: 'shown', card: { id: cid(1), kind: 'waiting' }, same: true })
    expect(offer.withdraw('no dial')).toEqual(offer.outcome)
    expect(offer.take()).toEqual(offer.outcome)
    expect(notices.list(by('a1')).map(({ id }) => id)).toEqual([cid(1)])
    expect([calls, counted]).toEqual([[], []])
  })

  it('counts a limited or not needed offer at once, offering nothing', () => {
    const { notices, state, counted } = offering()
    for (let n = 1; n <= NOTICE_OPEN_MAX; n++) notices.notify(notice(W(n)))
    counted.length = 0
    const limited = notices.offer(notice(W(11)))
    expect([limited.outcome, limited.pending]).toEqual([{ result: 'limited' }, false])
    state.clarifying.add('a2')
    const quiet = notices.offer(notice(VPN, 'a2'))
    expect([quiet.outcome, quiet.pending]).toEqual([{ result: 'not needed' }, false])
    expect(counted).toEqual([['claude', 'limited', 'waiting'], ['claude', 'not needed', 'plain']])
    limited.take()
    quiet.withdraw('no dial')
    expect(counted).toHaveLength(2)
  })

  it('lists the open cards, held ones too, not those waiting for their agent', () => {
    const { notices, state } = offering()
    notices.notify(notice(W(1), 'a'))
    state.held.add('b')
    notices.notify(notice(W(2), 'b'))
    notices.notify(notice(W(3), 'c'))
    notices.ended('c')
    expect(notices.open().map(({ id, agentId, line }) => [id, agentId, line])).toEqual([[cid(1), 'a', W(1)], [cid(2), 'b', W(2)]])
    expect(notices.needCards().map(({ id }) => id)).toEqual([cid(1)])
  })

  it('says which cards leave the dial to wait for their agent', () => {
    const { notices, state, aways, ends } = offering()
    notices.notify(notice(W(1), 'a'))
    state.at = MIN
    notices.notify(notice(VPN, 'a'))
    state.at = 2 * MIN
    notices.notify(notice(P(3), 'a'))
    notices.notify(notice(W(4), 'b'))
    notices.notify(notice(P(5), 'c'))
    notices.ended('a')
    // A proceeding card goes by closed, as today, and is not away.
    expect(aways).toEqual([[cid(1), cid(2)]])
    expect(ends).toEqual([['a', cid(3), 'proceeding', 'gone']])
    // Told once: the second leaving moves none off the dial, and an agent with no card waiting tells nothing.
    notices.ended('a')
    notices.ended('c')
    notices.ended('none')
    notices.ended('b')
    expect(aways).toEqual([[cid(1), cid(2)], [cid(4)]])
  })
})
