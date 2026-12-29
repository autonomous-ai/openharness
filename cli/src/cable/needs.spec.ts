import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { dialText } from './dialText.js'
import {
  cardAct, DIALOG_ROW_ID, Needs, NeedsDial, needsFrames, QUESTION_ROW_ID, QUOTA_ROW_ID, STOPPED_KEPT, STOPPED_LINE, STOPPED_ROW_ID,
  type ChoiceAsk, type ChoiceGo, type NeedRow, type PaneMenu,
  type RemoteNeed, type RemoteRowNeed,
} from './needs.js'
import { NEEDS_FILE, NeedsFile } from './needsFile.js'
import type { RowKind } from './noticeFrames.js'
import { NOTICE_RULES, type NoticeRules } from './noticeRules.js'
import type { NeedCard } from './notices.js'
import type { RemoteCard, RemoteRow } from './remoteNotices.js'

const CLOCK = 1_700_000_000_000
const card = (over: Partial<NeedCard> = {}): NeedCard => ({
  id: '0a1b2c3d', agentId: 'a1', line: 'Waiting · Merge it? · Suggest: merge', kind: 'waiting', host: 'orca', engine: 'claude',
  session: 'claude:S1', at: CLOCK, newAt: 1_000, ...over,
})

/** The rules with Clarify off by its switch, and on. */
const OFF: NoticeRules = { clarify: false }
const ON: NoticeRules = { clarify: true }
/** No agent whose prompt came in Clarify's turn. */
const LOUD: ReadonlySet<string> = new Set()
/** What each agent's hook says it waits on, each its first prompt. */
const asks = (...open: [string, string][]) => new Map(open.map(([agentId, text]) => [agentId, { text, prompt: 1 }]))

/** The rows' first times, kept nowhere: each row's is when it is made. */
const NO_TIMES: Pick<NeedsFile, 'knows' | 'opened' | 'moved' | 'closed'> = { knows: () => false, opened: (_key, _what, now) => now, moved: () => {}, closed: () => {} }

function desk(cards: NeedCard[] = [], rules = OFF, times = NO_TIMES) {
  const state = {
    now: 1_000, clock: CLOCK, uuids: 0, cards, voice: new Set<string>(['a1', 'a2']), asked: [] as string[],
    clarify: new Set<string>(['a1', 'a2']), askedClarify: [] as string[],
    places: { orca: 'Orca', harness: 'Harness' } as Record<string, string>,
    /** The agents no list holds now, or whose session ended. */
    unlisted: new Set<string>(),
    /** The rows an answer is on its way for (Notices.claimed). */
    claimed: new Set<string>(),
    /** The account's other computers' cards shown here (#5597). */
    remote: [] as RemoteNeed[],
    /** Their own Needs you rows shown here (#5683). */
    remoteRows: [] as RemoteRowNeed[],
    zone: { h24: false, offsetMin: (_at: number): number => 0 },
  }
  const needs = new Needs({
    zone: () => state.zone,
    cards: () => state.cards,
    remote: () => state.remote,
    remoteRows: () => state.remoteRows,
    listed: (card) => !state.unlisted.has(card.agentId),
    voice: (agentId) => {
      state.asked.push(agentId)
      return state.voice.has(agentId)
    },
    clarify: (agentId) => {
      state.askedClarify.push(agentId)
      return state.clarify.has(agentId)
    },
    // An agent on a list is named by where it is, whatever host is said.
    place: (agentId, host) => state.places[agentId] ?? state.places[host] ?? 'Terminal',
    engineOf: (agentId) => agentId === 'a2' ? 'codex' : 'claude',
    claimed: (id) => state.claimed.has(id),
    now: () => state.now,
    clock: () => state.clock,
    uuid: () => {
      state.uuids += 1
      return `${String(state.uuids).padStart(8, 'e')}-1111-4111-8111-111111111111`
    },
    rules,
    times,
  })
  return {
    needs, state, row: () => needs.rows()[0],
    advance: (ms: number) => { state.now += ms; state.clock += ms },
    /** [prompt]: the count of prompts its hook asked, one more for each new prompt. */
    wait: (text: string, shown = true, prompt = 1) => { needs.waits(new Map([['a1', { text, prompt }]]), shown, false, LOUD) },
    /** A wait that came in Clarify's turn. */
    quiet: (text: string, shown = true, unheard = false) => { needs.waits(asks(['a1', text]), shown, unheard, new Set(['a1'])) },
  }
}

const row = (over: Partial<NeedRow> = {}): NeedRow => ({
  id: '0a1b2c3d', agentId: 'a1', engine: 'claude', text: 'Waiting · Merge it?', at: CLOCK, kind: 'card', act: 'v', where: 'Orca',
  newAt: 1_000, takes: true, ...over,
})
/** The n-th of several rows, rung one second apart. */
const nth = (n: number, over: Partial<NeedRow> = {}): NeedRow =>
  row({ id: `${n}`.padStart(8, '0'), at: CLOCK + n * 1_000, newAt: 1_000 + n * 1_000, ...over })

interface Item { id: string; name: string; machine: string; engine: string; text: string; where: string; ageS: number; ring?: true; take?: true }
const who = (agentId: string) => ({ name: `Agent ${agentId}`, machine: 'Mac' })
/** A dial greeted at [greetedAt], and its frames: [at] is how long past CLOCK, and past the monotonic 0, it is asked for.
 *  [ages]: it says `needsAge` (#5735). [rows20]: it says `needsRows` (#5826). */
function dial(greetedAt: number | undefined = 0, picks = false, ages = false, rows20 = false) {
  const of = new NeedsDial()
  if (greetedAt !== undefined) of.greeted(greetedAt)
  const frame = (rows: NeedRow[], at = 60_000, always = false, names = who) => of.frame(rows, names, at, CLOCK + at, always, picks, ages, rows20)
  const items = (rows: NeedRow[], at = 60_000, names = who): Item[] | undefined =>
    frame(rows, at, false, names)?.items as Item[] | undefined
  /** Each row of the next frame by its id, with `r` and `t` for its ring and take. */
  const marks = (rows: NeedRow[], at = 60_000) => items(rows, at)?.map(({ id, ring, take }) =>
    `${id}${ring ? ' r' : ''}${take ? ' t' : ''}`)
  return { of, frame, items, marks, greeted: (now: number) => of.greeted(now) }
}

describe("a card's row", () => {
  it('holds what the dial draws of it', () => {
    const { row } = desk([card()])
    expect(row()).toEqual({
      id: '0a1b2c3d', agentId: 'a1', engine: 'claude', text: 'Waiting · Merge it? · Suggest: merge', at: CLOCK, kind: 'card', act: 'v',
      where: 'Orca', newAt: 1_000, takes: true,
    })
  })

  it('is not new while restored or held back', () => {
    const { row } = desk([card({ newAt: undefined })])
    expect(row().newAt).toBeUndefined()
  })

  it('never takes the screen when its agent proceeds, and still rings', () => {
    expect(desk([card({ kind: 'proceeding' })]).row()).toMatchObject({ takes: false, newAt: 1_000 })
  })

  // A Harness pane's card closes by the words that reach it now, so the bell counts it as any other (#4829).
  it("no row says once, a Harness pane's waiting or plain card neither", () => {
    const { needs, wait } = desk([
      card({ host: 'harness' }), card({ id: '0a1b2c3e', host: 'harness', session: undefined, kind: 'plain' }),
      card({ id: '0a1b2c3f', host: 'harness', kind: 'proceeding' }), card({ id: '0a1b2c40' }),
    ])
    needs.attached(true)
    wait('Run it?')
    needs.pane('a2', 'req-1', 'Which scope?')
    const rows = needs.rows()
    expect(rows.map(({ kind }) => kind)).toEqual(['card', 'card', 'card', 'card', 'wait', 'pane'])
    for (const each of rows) expect(each).not.toHaveProperty('once')
    for (const item of dial().items(rows)!) expect(item).not.toHaveProperty('once')
  })

  it('folds its line and cuts it as a drawer row, half an emoji as ?', () => {
    const { row } = desk([card({ line: `  one\n \ud83d two ${'x'.repeat(300)}` })])
    expect(row().text).toBe(`one ? two ${'x'.repeat(229)}`)
  })

  // Cleaned only for the eight a frame sends: rows are made for every card on every look.
  it("a card's row carries its whole text as the desk keeps it", () => {
    const full = `  one\n \ud83d two ${'x'.repeat(1_000)}`
    expect(desk([card({ full })]).row().full).toBe(full)
  })
})

// #5597: a dial host's card from another computer of the account (cable/remoteNotices.ts).
describe("another computer's card's row", () => {
  const remoteCard = (over: Partial<RemoteCard> = {}): RemoteCard => ({
    row: 'r0a1b2c3d', machineId: 'machine-b', id: '0a1b2c3d', kind: 'waiting', line: 'Waiting · Deploy?', agentId: 'n00000001',
    agent: { id: '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c', name: 'api', engine: 'claude', pane: false }, sound: true, at: CLOCK,
    ...over,
  })

  it("makes a row of another machine's card with Reply, no Clarify, and where it is", () => {
    const { needs, state } = desk([], ON)
    state.remote = [
      { card: remoteCard({ full: 'Waiting · Deploy? The whole of it.' }), machine: 'Studio', newAt: 1_000 },
      { card: remoteCard({ row: 'r0a1b2c3e', id: '0a1b2c3e', at: CLOCK + 1, agent: { id: 'a9', name: 'web', pane: true } }),
        machine: 'A machine named at length' },
      { card: remoteCard({ row: 'r0a1b2c3f', id: '0a1b2c3f', at: CLOCK + 2, kind: 'proceeding', line: 'Proceeding · Tests' }),
        machine: 'Studio' },
    ]
    expect(needs.rows()).toEqual([
      { id: 'r0a1b2c3d', agentId: 'n00000001', engine: 'claude', text: 'Waiting · Deploy?', at: CLOCK, kind: 'card', act: 'v',
        where: 'api · Studio', newAt: 1_000, takes: true, full: 'Waiting · Deploy? The whole of it.' },
      // Where it is, cut at the dial's 23 bytes, on a whole letter; an agent no engine names has none.
      { id: 'r0a1b2c3e', agentId: 'n00000001', engine: '', text: 'Waiting · Deploy?', at: CLOCK + 1, kind: 'card', act: 'v',
        where: dialText('web · A machine named at length', 23), takes: true },
      { id: 'r0a1b2c3f', agentId: 'n00000001', engine: 'claude', text: 'Proceeding · Tests', at: CLOCK + 2, kind: 'card', act: '',
        where: '', takes: false },
    ])
    // Its words go to its own computer: no route here is asked.
    expect(state.asked).toEqual([])
    expect(state.askedClarify).toEqual([])
  })
})

describe("a card's button", () => {
  const act = (over: Partial<NeedCard>, voice = true, rules = OFF, clarify = true) =>
    cardAct(card(over), { voice: () => voice, clarify: () => clarify, rules })

  it.each<[string, Partial<NeedCard>]>([
    ['a waiting card', {}],
    ['a plain card', { kind: 'plain' }],
    ['a Codex card', { engine: 'codex', session: 'codex:S1' }],
  ])('is Voice on %s its words reach', (_, over) => {
    expect(act(over)).toBe('v')
  })

  it.each<[string, Partial<NeedCard>]>([
    ['a proceeding card (P3)', { kind: 'proceeding' }],
    ['a caller with no session (P5)', { engine: undefined, session: undefined }],
    ['a caller no list holds (P5)', { session: undefined, who: { name: 'An agent', engine: 'claude', machine: 'Mac' } }],
  ])('is none on %s, Clarify on too, and its route is not read', (_, over) => {
    const asked: string[] = []
    for (const rules of [OFF, ON]) {
      const ask = (id: string) => { asked.push(id); return true }
      expect(cardAct(card(over), { voice: ask, clarify: ask, rules })).toBe('')
    }
    expect(asked).toEqual([])
  })

  // P6 went: a Harness pane's words go by the core's delivery, which tells whether they reached it (#4829).
  it.each(['claude', 'codex'] as const)("a Harness pane's card has Voice, and Clarify where its turn can be told (%s)", (engine) => {
    const harness = card({ host: 'harness', engine, session: `${engine}:s1` })
    expect(desk([harness], ON).row().act).toBe('vc')
    const quiet = desk([harness], ON)
    quiet.state.clarify.delete('a1')
    expect(quiet.row().act).toBe('v')
  })

  it('is none where no route takes words (P20), Clarify on too', () => {
    expect(act({}, false)).toBe('')
    expect(act({}, false, ON)).toBe('')
  })

  const CLAUDE: Partial<NeedCard> = { engine: 'claude', session: 'claude:S1' }
  const CODEX: Partial<NeedCard> = { engine: 'codex', session: 'codex:S1' }

  // Kept so it can be turned off fast (Diego, 2026-12-02).
  it.each<[string, Partial<NeedCard>]>([
    ['Claude Code', CLAUDE], ['Codex', CODEX], ['no engine', { engine: undefined, session: undefined }],
  ])('is never Clarify while it is off: %s', (_, caller) => {
    for (const kind of ['waiting', 'plain', 'proceeding'] as const) {
      for (const host of ['orca', 'ghostty', 'harness', '']) expect(act({ ...caller, kind, host })).not.toContain('c')
    }
  })

  // Codex as Claude Code (Diego, 2026-12-08).
  it.each(['waiting', 'plain'] as const)('is Voice and Clarify on a Claude Code or Codex %s card once it is on', (kind) => {
    expect(act({ ...CLAUDE, kind }, true, ON)).toBe('vc')
    expect(act({ ...CODEX, kind }, true, ON)).toBe('vc')
  })

  // Its turn could not be held quiet there, so it might ring (C6).
  it.each(['waiting', 'plain'] as const)('is Voice alone on a Claude Code or Codex %s card whose agent\'s Clarify turn could not be told', (kind) => {
    expect(act({ ...CLAUDE, kind }, true, ON, false)).toBe('v')
    expect(act({ ...CODEX, kind }, true, ON, false)).toBe('v')
  })

  it.each<[string, Partial<NeedCard>, boolean, NoticeRules]>([
    ['with Clarify off', CLAUDE, true, OFF], ['with Clarify off, of Codex', CODEX, true, OFF], ['no route takes words for', CLAUDE, false, ON],
  ])('asks nothing of the turn of an agent %s', (_, caller, voice, rules) => {
    const clarify = vi.fn(() => true)
    cardAct(card(caller), { voice: () => voice, clarify, rules })
    expect(clarify).not.toHaveBeenCalled()
  })

  it('asks whether its turn could be told at most once a second an agent, over all its cards and all the dials', () => {
    const { needs, state, advance } = desk([card(), card({ id: 'bbbbbbbb' }), card({ id: 'cccccccc', agentId: 'a2' })], ON)
    const acts = () => needs.rows().map(({ act }) => act)
    state.clarify.delete('a2')
    expect([acts(), acts()]).toEqual([['vc', 'vc', 'v'], ['vc', 'vc', 'v']])
    expect(state.askedClarify).toEqual(['a1', 'a2'])
    state.clarify.delete('a1')
    state.clarify.add('a2')
    advance(999)
    expect(acts()).toEqual(['vc', 'vc', 'v'])
    expect(state.askedClarify).toEqual(['a1', 'a2'])
    advance(1)
    expect(acts()).toEqual(['v', 'v', 'vc'])
    expect(state.askedClarify).toEqual(['a1', 'a2', 'a1', 'a2'])
  })

  it("is each row's by the rules it was built with", () => {
    const cards = [card(), card({ id: 'bbbbbbbb', agentId: 'a2', ...CODEX }), card({ id: 'cccccccc', kind: 'proceeding' })]
    const acts = (rules: NoticeRules) => desk(cards, rules).needs.rows().map((each) => each.act)
    expect(acts(OFF)).toEqual(['v', 'v', ''])
    expect(acts(ON)).toEqual(['vc', 'vc', ''])
  })

  // Diego, 2026-12-02: Clarify is on. Codex's as Claude Code's (Diego, 2026-12-08).
  it('is Voice and Clarify on a Claude Code card and a Codex one by the rules as they ship', () => {
    const cards = [card(), card({ id: 'bbbbbbbb', agentId: 'a2', ...CODEX })]
    expect(desk(cards, NOTICE_RULES).needs.rows().map(({ act }) => act)).toEqual(['vc', 'vc'])
  })

  it('asks for a route at most once a second an agent, over all its cards and all the dials', () => {
    const { needs, state, advance } = desk([card(), card({ id: 'bbbbbbbb' }), card({ id: 'cccccccc', agentId: 'a2' })])
    needs.rows()
    needs.rows()
    expect(state.asked).toEqual(['a1', 'a2'])
    state.voice.delete('a1')
    advance(999)
    expect(needs.rows().map(({ act }) => act)).toEqual(['v', 'v', 'v'])
    expect(state.asked).toEqual(['a1', 'a2'])
    advance(1)
    expect(needs.rows().map(({ act }) => act)).toEqual(['', '', 'v'])
    expect(state.asked).toEqual(['a1', 'a2', 'a1', 'a2'])
  })

  it('asks no route again for a card that came back within the second', () => {
    const { needs, state } = desk([card()])
    needs.rows()
    const cards = state.cards.splice(0)
    needs.rows()
    state.cards.push(...cards)
    needs.rows()
    expect(state.asked).toEqual(['a1'])
  })
})

describe('where a card is answered', () => {
  const where = (over: Partial<NeedCard>, places: Record<string, string> = {}) => {
    const { state, row } = desk([card(over)])
    Object.assign(state.places, places)
    return row().where
  }

  it("is the name of its agent's place", () => {
    expect(where({})).toBe('Orca')
  })

  it("is Harness for a pane's card", () => {
    expect(where({ host: 'harness' })).toBe('Harness')
  })

  it('is nothing for a proceeding card, a caller no list holds among them (P3)', () => {
    const caller = { name: 'An agent', engine: '', machine: 'Mac' }
    expect(where({ kind: 'proceeding' })).toBe('')
    expect(where({ kind: 'proceeding', who: caller })).toBe('')
  })

  it('is "the app" for a caller no list holds', () => {
    expect(where({ host: '', session: undefined, who: { name: 'An agent', engine: '', machine: 'Mac' } })).toBe('the app')
  })

  it('is cut at 23 bytes, on a whole letter', () => {
    expect(where({}, { a1: 'ế'.repeat(10) })).toBe('ế'.repeat(7))
  })
})

describe("a wait's row", () => {
  it('holds what its prompt asks, from when its hook said it', () => {
    const { wait, row, state } = desk()
    state.places.a1 = 'Ghostty'
    wait('Run rm -rf build?')
    expect(row()).toEqual({
      id: 'weeeeeee1', agentId: 'a1', engine: 'claude', text: 'Run rm -rf build?', at: CLOCK, kind: 'wait', act: '', where: 'Ghostty',
      newAt: 1_000, takes: true,
    })
  })

  it('draws what the round dial cannot as ?', () => {
    const { wait, row } = desk()
    wait('Delete 接続 🙏?')
    expect(row().text).toBe('Delete ?? ??')
  })

  it('keeps its id, time and ring through a changed line', () => {
    const { wait, row, advance } = desk()
    wait('Run it?')
    const first = row()
    advance(5_000)
    wait('Run something else?')
    expect(row()).toEqual({ ...first, text: 'Run something else?' })
  })

  // Its hook's next prompt while it still waits: the row stays as it was, so it neither rings nor opens again.
  it('keeps its id, time and ring through a new prompt', () => {
    const { wait, row, advance } = desk()
    wait('Run it?')
    const first = row()
    advance(5_000)
    wait('Run it?', true, 2)
    expect(row()).toEqual({ ...first, again: CLOCK + 5_000 })
  })

  it("has no row while a window's tab covers it, and comes back as it was", () => {
    const { wait, needs, row, advance } = desk()
    wait('Run it?')
    const first = row()
    advance(5_000)
    wait('Run something else?', false)
    expect(needs.rows()).toEqual([])
    advance(5_000)
    wait('Run something else?')
    expect(row()).toEqual({ ...first, text: 'Run something else?' })
  })

  it('is new when it is first shown, its age from when its hook said it', () => {
    const { wait, row, advance } = desk()
    wait('Run it?', false)
    advance(5_000)
    wait('Run it?')
    expect(row()).toMatchObject({ id: 'weeeeeee1', at: CLOCK, newAt: 6_000 })
  })

  // Covered by a window's tab till a dial that shows apps came, it would be new in that dial's own greeting (P8).
  it('is never new to a dial that came after it was first heard, though it is first shown then', () => {
    const { needs, row, advance } = desk()
    const open = asks(['a1', 'Run it?'])
    needs.waits(open, false, true, LOUD)
    advance(5_000)
    needs.waits(open, true, false, LOUD)
    expect(row()).toMatchObject({ at: CLOCK, newAt: 1_000 })
  })

  it('nor to one that comes after the last went with it covered', () => {
    const { needs, row, advance } = desk()
    const open = asks(['a1', 'Run it?'])
    needs.waits(open, false, false, LOUD)
    advance(5_000)
    needs.waits(open, false, true, LOUD)
    advance(5_000)
    needs.waits(open, true, false, LOUD)
    expect(row()).toMatchObject({ at: CLOCK, newAt: 6_000 })
  })

  it('is another once it was over, with the same words', () => {
    const { wait, needs, row } = desk()
    wait('Run it?')
    needs.waits(new Map(), true, false, LOUD)
    expect(needs.rows()).toEqual([])
    wait('Run it?')
    expect(row().id).toBe('weeeeeee2')
  })

  it('ends while covered', () => {
    const { wait, needs, row } = desk()
    wait('Run it?', false)
    needs.waits(new Map(), false, false, LOUD)
    wait('Run it?')
    expect(row().id).toBe('weeeeeee2')
  })

  // A window's tab here covers it on the dials here alone (#5683).
  it('is there for the dials elsewhere while covered here, new as it came, before and after it is shown here', () => {
    const { wait, needs, row, advance } = desk()
    wait('Run it?', false)
    advance(5_000)
    wait('Run it?', false)
    expect(needs.rows()).toEqual([])
    expect(needs.rows(true)).toEqual([expect.objectContaining({ id: 'weeeeeee1', kind: 'wait', text: 'Run it?', newAt: 1_000 })])
    wait('Push it?', true, 2)
    expect(row()).toMatchObject({ text: 'Push it?', newAt: 6_000 })
    expect(needs.rows(true)).toEqual([{ ...row(), newAt: 1_000 }])
    // Cleared, it is so for every dial, until its next prompt.
    needs.ignore('weeeeeee1', 'wait')
    expect(needs.rows(true)).toEqual([])
    wait('Pull it?', false, 3)
    expect(needs.rows(true)).toEqual([expect.objectContaining({ text: 'Pull it?', newAt: 1_000 })])
  })

  it('that came in Clarify\'s turn is new to the dials elsewhere with its next prompt out of it alone', () => {
    const { wait, quiet, needs, advance } = desk()
    quiet('Run it?', false)
    expect(needs.rows(true)).toEqual([expect.objectContaining({ newAt: undefined })])
    advance(5_000)
    wait('Push it?', false, 2)
    expect(needs.rows(true)).toEqual([expect.objectContaining({ newAt: 6_000 })])
  })

  it('takes the screen whoever is with its agent, as a card does (#5489)', () => {
    const { wait, needs, row } = desk()
    wait('Run it?')
    expect(row()).toMatchObject({ takes: true, newAt: 1_000 })
    expect(dial().marks(needs.rows())).toEqual(['weeeeeee1 r t'])
  })
})

// Its agent was asked to ask again in its own app, so nothing rings (Diego, 2026-12-01).
describe("a wait's row in Clarify's turn", () => {
  it('holds what its prompt asks, and neither rings nor takes the screen', () => {
    const { quiet, needs, row } = desk()
    const { marks } = dial()
    quiet('Run it?')
    expect(row()).toEqual({
      id: 'weeeeeee1', agentId: 'a1', engine: 'claude', text: 'Run it?', at: CLOCK, kind: 'wait', act: '', where: 'Terminal',
      newAt: undefined, takes: true,
    })
    expect(marks(needs.rows())).toEqual(['weeeeeee1'])
  })

  it.each<[string, (d: ReturnType<typeof desk>, of: ReturnType<typeof dial>) => void]>([
    ['a changed line', ({ quiet }) => quiet('Run something else?')],
    ["a window's tab that covered it", ({ quiet, needs }, { marks }) => {
      quiet('Run it?', false)
      expect(marks(needs.rows())).toEqual([])
      quiet('Run it?')
    }],
    ['a replug', ({ state }, { greeted }) => greeted(state.now)],
    ['a time with no dial there', ({ quiet, state }, { greeted }) => {
      quiet('Run it?', true, true)
      greeted(state.now)
      quiet('Run it?')
    }],
    // Its turn may be over while its prompt stands: the devices say it is quiet for as long (askedQuietly).
    ["the quiet of its turn ended", ({ advance }) => advance(600_000)],
  ])('keeps its id and is not new after %s', (_, between) => {
    const d = desk()
    const of = dial()
    d.quiet('Run it?')
    expect(of.marks(d.needs.rows())).toEqual(['weeeeeee1'])
    d.advance(5_000)
    between(d, of)
    d.quiet('Run it?')
    expect([d.row().id, d.row().at, d.row().newAt]).toEqual(['weeeeeee1', CLOCK, undefined])
    const items = of.frame(d.needs.rows(), 60_000, true)?.items
    expect(items).toEqual([expect.objectContaining({ id: 'weeeeeee1' })])
    for (const mark of ['ring', 'take']) expect(items![0]).not.toHaveProperty(mark)
  })

  it('rings and takes the screen, the same row, once another prompt took its place, with the same words too', () => {
    const { quiet, wait, needs, row, advance } = desk()
    const { marks } = dial()
    quiet('Run it?')
    expect(marks(needs.rows())).toEqual(['weeeeeee1'])
    advance(5_000)
    wait('Run it?')
    expect(row()).toMatchObject({ id: 'weeeeeee1', newAt: 6_000 })
    expect(marks(needs.rows())).toEqual(['weeeeeee1 r t'])
    advance(1_000)
    wait('Run something else?')
    expect(marks(needs.rows())).toEqual(['weeeeeee1 t'])
  })

  it('that another prompt took the place of under a tab is new as the tab uncovers it', () => {
    const { quiet, wait, row, advance } = desk()
    quiet('Run it?', false)
    advance(5_000)
    wait('Run it?', false)
    advance(5_000)
    wait('Run it?')
    expect(row().newAt).toBe(11_000)
  })

  it("leaves another agent's wait new", () => {
    const { needs } = desk()
    needs.waits(asks(['a1', 'Run it?'], ['a2', 'Push it?']), true, false, new Set(['a1']))
    expect(needs.rows().map(({ agentId, newAt }) => [agentId, newAt])).toEqual([['a1', undefined], ['a2', 1_000]])
  })
})

describe("a pane question's row", () => {
  const id = (request: string) => `q${createHash('sha256').update(request).digest('hex').slice(0, 8)}`
  /** A desk whose first dial has been there for long. */
  const plugged = () => {
    const d = desk()
    d.state.now = -60_000
    d.needs.attached(true)
    d.state.now = 1_000
    return d
  }

  it('holds its words, its id from its request', () => {
    const { needs, row } = plugged()
    needs.pane('a1', 'req-1', 'Which scope?')
    expect(row()).toEqual({
      id: id('req-1'), agentId: 'a1', engine: 'claude', text: 'Which scope?', at: CLOCK, kind: 'pane', act: '', where: 'Harness',
      newAt: 1_000, takes: true,
    })
  })

  it('keeps its first words and time when it is asked again', () => {
    const { needs, row, advance } = plugged()
    needs.pane('a1', 'req-1', 'Which scope?')
    const first = row()
    advance(5_000)
    needs.pane('a1', 'req-1', 'Which scope now?')
    expect(row()).toEqual(first)
  })

  it('keeps its words as its question frame has them, folded and cut', () => {
    const { needs, row } = desk()
    needs.pane('a1', 'req-1', `Which\n接続? ${'x'.repeat(300)}`)
    expect(row().text).toBe(`Which 接続? ${'x'.repeat(225)}`)
  })

  it("gives way to its agent's next one", () => {
    const { needs, advance } = plugged()
    needs.pane('a1', 'req-1', 'Which scope?')
    advance(5_000)
    needs.pane('a1', 'req-2', 'Which file?')
    expect(needs.rows().map(({ id, text, at, newAt }) => [id, text, at, newAt]))
      .toEqual([[id('req-2'), 'Which file?', CLOCK + 5_000, 6_000]])
  })

  it('goes by its request, or with its agent, and by no other request', () => {
    const { needs } = desk()
    needs.pane('a1', 'req-1', 'Which scope?')
    needs.pane('a2', 'req-2', 'Which file?')
    needs.paneClosed('a1', 'req-0')
    needs.paneClosed('a3')
    expect(needs.rows()).toHaveLength(2)
    needs.paneClosed('a1', 'req-1')
    expect(needs.rows().map(({ agentId }) => agentId)).toEqual(['a2'])
    needs.paneClosed('a2')
    expect(needs.rows()).toEqual([])
  })

  // What is still asked is told to a dial that was just plugged in: it may have been set aside before.
  it.each([[0, undefined], [1_500, undefined], [4_999, undefined], [5_000, 6_000]])(
    'first heard %d ms after the first dial came is new at %s', (ms, newAt) => {
      const { needs, row, advance } = desk()
      needs.attached(true)
      advance(ms)
      needs.pane('a1', 'req-1', 'Which scope?')
      expect(row()).toMatchObject({ text: 'Which scope?', takes: true })
      expect(row().newAt).toBe(newAt)
    })

  it('stays as it was heard, whenever it is told again', () => {
    const { needs, row, advance } = desk()
    needs.attached(true)
    needs.pane('a1', 'req-1', 'Which scope?')
    advance(60_000)
    needs.pane('a1', 'req-1', 'Which scope?')
    expect(row().newAt).toBeUndefined()
  })

  it('first heard with no dial is not new, however long after the last one came', () => {
    const { needs, row, advance } = desk()
    needs.attached(true)
    advance(60_000)
    needs.attached(false)
    needs.pane('a1', 'req-1', 'Which scope?')
    expect(row().newAt).toBeUndefined()
  })

  it('takes the screen whoever is with its agent, as a card does (#5489)', () => {
    const { needs, row } = plugged()
    needs.pane('a1', 'req-1', 'Which scope?')
    expect(row()).toMatchObject({ takes: true, newAt: 1_000 })
    expect(dial().marks(needs.rows())).toEqual([`${id('req-1')} r t`])
  })
})

// The person cleared it from a dial (needs.ignore): its prompt stays live where it is asked, and only its row goes.
describe('an ignored row', () => {
  const id = (request: string) => `q${createHash('sha256').update(request).digest('hex').slice(0, 8)}`

  it("of a wait is hidden once, and stays hidden while its prompt is open, the same words told again", () => {
    const { needs, wait, row } = desk()
    wait('Run it?')
    expect(needs.ignore(row().id, 'wait')).toBe(true)
    expect(needs.rows()).toEqual([])
    expect(needs.ignore('weeeeeee1', 'wait')).toBe(false)
    wait('Run it?')
    expect(needs.rows()).toEqual([])
  })

  it('of a wait is back, under another id, once its prompt was over and another came', () => {
    const { needs, wait, row } = desk()
    wait('Run it?')
    needs.ignore(row().id, 'wait')
    needs.waits(new Map(), true, false, LOUD)
    wait('Run it?')
    expect(row()).toMatchObject({ id: 'weeeeeee2', kind: 'wait', text: 'Run it?' })
  })

  // A wait's entry lives while its agent waits, through prompts: the count of its hook's prompts tells the next one.
  it('of a wait stays hidden through its prompt, and is back as it was with the next one, though the words are the same', () => {
    const { needs, wait, row, advance } = desk()
    wait('Run it?')
    const first = row()
    needs.ignore(first.id, 'wait')
    advance(5_000)
    wait('Run it?', true, 1)
    expect(needs.rows()).toEqual([])
    wait('Run it?', true, 2)
    expect(row()).toEqual({ ...first, again: CLOCK + 5_000 })
    expect(needs.ignore(first.id, 'wait')).toBe(true)
  })

  it("of a pane's question is hidden once, and stays hidden while its request is asked again", () => {
    const { needs } = desk()
    needs.pane('a1', 'req-1', 'Which scope?')
    expect(needs.ignore(id('req-1'), 'pane')).toBe(true)
    expect(needs.rows()).toEqual([])
    expect(needs.ignore(id('req-1'), 'pane')).toBe(false)
    needs.pane('a1', 'req-1', 'Which scope?')
    expect(needs.rows()).toEqual([])
  })

  it("of a pane's question is back with its agent's next request", () => {
    const { needs, row } = desk()
    needs.pane('a1', 'req-1', 'Which scope?')
    needs.ignore(id('req-1'), 'pane')
    needs.pane('a1', 'req-2', 'Which file?')
    expect(row()).toMatchObject({ id: id('req-2'), kind: 'pane', text: 'Which file?' })
  })

  it("of a pane's question is back once its request closed and was asked again", () => {
    const { needs, row } = desk()
    needs.pane('a1', 'req-1', 'Which scope?')
    needs.ignore(id('req-1'), 'pane')
    needs.paneClosed('a1', 'req-1')
    needs.pane('a1', 'req-1', 'Which scope?')
    expect(row()).toMatchObject({ id: id('req-1'), kind: 'pane' })
  })

  it("leaves the other rows, and is none of a card's or of an id no row has", () => {
    const { needs, wait } = desk([card()])
    wait('Run it?')
    needs.pane('a2', 'req-1', 'Which scope?')
    for (const kind of ['wait', 'pane'] as const) {
      expect(needs.ignore('0a1b2c3d', kind)).toBe(false)
      expect(needs.ignore('ffffffff', kind)).toBe(false)
    }
    expect(needs.ignore(id('req-1'), 'pane')).toBe(true)
    expect(needs.rows().map(({ kind }) => kind)).toEqual(['card', 'wait'])
  })

  it("looks only among its kind's: a wait's id named a pane's, or a pane's named a wait's, hides nothing", () => {
    const { needs, wait, row } = desk()
    wait('Run it?')
    needs.pane('a2', 'req-1', 'Which scope?')
    expect(needs.ignore(row().id, 'pane')).toBe(false)
    expect(needs.ignore(id('req-1'), 'wait')).toBe(false)
    expect(needs.rows().map(({ kind }) => kind)).toEqual(['wait', 'pane'])
  })
})

it("a wait's and a pane's rows carry none", () => {
  const { needs, wait } = desk()
  wait('Run it?')
  needs.pane('a2', 'req-1', 'Which scope?')
  const rows = needs.rows()
  expect(rows.map(({ kind }) => kind)).toEqual(['wait', 'pane'])
  for (const each of rows) expect(each).not.toHaveProperty('full')
})

it('the rows are every one of them, oldest first, whatever their kind', () => {
  const { needs, state, advance, wait } = desk()
  advance(1_000)
  wait('Run it?')
  advance(1_000)
  needs.pane('a2', 'req-1', 'Which scope?')
  state.cards = [card({ at: CLOCK }), ...Array.from({ length: 9 }, (_, n) => card({ id: `late000${n}`, at: CLOCK + 1_500 }))]
  expect(needs.rows().map(({ kind }) => kind)).toEqual(['card', 'wait', ...Array<string>(9).fill('card'), 'pane'])
})

// A dialog the engine waits on in a Harness pane (#5479): a pane row with its fixed line, no Reply, under an id of its own.
describe('a dialog in a pane (#5479)', () => {
  const LINE = 'Choose a Claude account'
  const id = `d${createHash('sha256').update('d_1').digest('hex').slice(0, 8)}`
  /** A desk whose first dial came long ago. */
  const plugged = () => {
    const d = desk()
    d.state.now = -60_000
    d.needs.attached(true)
    d.state.now = 1_000
    return d
  }

  it('its row', () => {
    const { needs, row } = plugged()
    needs.pane('a1', 'd_1', LINE, 'dialog')
    expect(row()).toEqual({
      id, agentId: 'a1', engine: 'claude', text: LINE, at: CLOCK, kind: 'pane', act: '', where: 'Harness', newAt: 1_000,
      takes: true,
    })
    expect(row().id).toMatch(DIALOG_ROW_ID)
    expect(row().id).not.toMatch(QUOTA_ROW_ID)
  })

  // A cut question is told as a dialog to answer on the computer, and its words come on the same request once it is read
  // whole (#6154): the row says them from then on, under its id, time and ring.
  it('the words of the question it was come on its request: the row says them, its id, time and ring kept', () => {
    const { needs, row, advance } = plugged()
    needs.pane('a1', 'q_1', LINE, 'dialog')
    const told = row()
    advance(5_000)
    expect(needs.pane('a1', 'q_1', 'Which fruit?', 'question')).toBe('same')
    expect(row()).toEqual({ ...told, text: 'Which fruit?' })
    expect(needs.pane('a1', 'q_1', 'Which fruit now?', 'question')).toBe('same')
    expect(row().text).toBe('Which fruit?')
  })

  it('rings only past the settle', () => {
    const { needs, advance } = desk()
    expect(needs.pane('a1', 'd_1', LINE, 'dialog')).toBe('quiet')
    needs.paneClosed('a1', 'd_1')
    needs.attached(true)
    advance(4_999)
    expect(needs.pane('a1', 'd_1', LINE, 'dialog')).toBe('quiet')
    needs.paneClosed('a1', 'd_1')
    advance(1)
    expect(needs.pane('a1', 'd_1', LINE, 'dialog')).toBe('rang')
    expect(needs.pane('a1', 'd_1', LINE, 'dialog')).toBe('same')
  })

  it('✕ hides it until it closes', () => {
    const { needs } = plugged()
    needs.pane('a1', 'd_1', LINE, 'dialog')
    expect(needs.ignore(id, 'pane')).toBe(true)
    expect(needs.rows()).toEqual([])
    expect(needs.pane('a1', 'd_1', LINE, 'dialog')).toBe('same')
    expect(needs.rows()).toEqual([])
  })

  it('back after its close it rings once', () => {
    const { needs, advance } = plugged()
    const { items } = dial()
    needs.pane('a1', 'd_1', LINE, 'dialog')
    expect(items(needs.rows())).toMatchObject([{ id, text: LINE, ring: true }])
    advance(3_000)
    needs.paneClosed('a1', 'd_1')
    expect(needs.pane('a1', 'd_1', LINE, 'dialog')).toBe('rang')
    expect(items(needs.rows())).toMatchObject([{ id, text: LINE, ring: true }])
    expect(items(needs.rows())).toBeUndefined()
  })
})

// A question Codex queued while it works (#5520): the next of the same agent in the same turn takes its row in place, with
// the row's id, time and ring kept, so the dial's record of that ring holds and nothing rings again (Decision 3).
describe('a queued question\'s next in place (#5520)', () => {
  const FIRST = 'Which database should I use?'
  const NEXT = 'Ship it today?'
  const id = (request: string) => `q${createHash('sha256').update(request).digest('hex').slice(0, 8)}`
  /** A desk whose first dial came long ago. */
  const plugged = () => {
    const d = desk()
    d.state.now = -60_000
    d.needs.attached(true)
    d.state.now = 1_000
    return d
  }

  it('keeps the row\'s id, time and ring, and takes the next words', () => {
    const { needs, advance } = plugged()
    expect(needs.pane('a1', 'qu_1', FIRST, 'question')).toBe('rang')
    advance(5_000)
    expect(needs.pane('a1', 'qu_2', NEXT, 'question', { follows: true })).toBe('kept')
    expect(needs.rows().map(({ id, agentId, text, at, newAt }) => [id, agentId, text, at, newAt]))
      .toEqual([[id('qu_1'), 'a1', NEXT, CLOCK, 1_000]])
  })

  it('rings nothing on a dial told of the first', () => {
    const { needs, advance } = plugged()
    const { marks } = dial()
    needs.pane('a1', 'qu_1', FIRST, 'question')
    expect(marks(needs.rows())).toEqual([`${id('qu_1')} r t`])
    advance(5_000)
    needs.pane('a1', 'qu_2', NEXT, 'question', { follows: true })
    expect(marks(needs.rows())).toEqual([`${id('qu_1')} t`])
  })

  it('brings back a row the person cleared, quiet', () => {
    const { needs, advance } = plugged()
    const { marks } = dial()
    needs.pane('a1', 'qu_1', FIRST, 'question')
    marks(needs.rows())
    expect(needs.ignore(id('qu_1'), 'pane')).toBe(true)
    expect(marks(needs.rows())).toEqual([])
    advance(5_000)
    expect(needs.pane('a1', 'qu_2', NEXT, 'question', { follows: true })).toBe('kept')
    expect(needs.rows()).toMatchObject([{ id: id('qu_1'), text: NEXT }])
    expect(marks(needs.rows())).toEqual([id('qu_1')])
  })

  it('with none held, rings or comes quiet as any question', () => {
    expect(plugged().needs.pane('a1', 'qu_2', NEXT, 'question', { follows: true })).toBe('rang')
    expect(desk().needs.pane('a1', 'qu_2', NEXT, 'question', { follows: true })).toBe('quiet')
  })

  it('the same request again is the same', () => {
    const { needs } = plugged()
    needs.pane('a1', 'qu_1', FIRST, 'question')
    expect(needs.pane('a1', 'qu_1', FIRST, 'question', { follows: true })).toBe('same')
    expect(needs.rows()).toMatchObject([{ id: id('qu_1'), text: FIRST }])
  })
})

// An agent stopped on its usage quota (#5343): one row an agent, kind pane, beside its pane's question, rung under the
// notify limits.
describe("a quota stop's row (#5343)", () => {
  const L = 'Usage limit reached · Resets 15:45'
  const S1 = 'claude:S1'
  /** A desk whose first dial came at its start. */
  const plugged = () => {
    const d = desk()
    d.needs.attached(true)
    return d
  }
  const ask = (line = L, session?: string, rings = vi.fn(() => true)) =>
    ({ line, host: 'harness', ...(session !== undefined && { session }), rings })

  it('is a pane row with its line and its place, and no Reply with no session', () => {
    const { needs } = plugged()
    expect(needs.quota('a1', { line: L, host: 'harness', rings: () => true })).toBe('rang')
    expect(needs.rows()).toEqual([{
      id: expect.stringMatching(QUOTA_ROW_ID), agentId: 'a1', engine: 'claude', text: L, at: CLOCK, kind: 'pane', act: '',
      where: 'Harness', newAt: 1_000, takes: true,
    }])
  })

  it("has Reply where a card's words reach its agent", () => {
    const { needs } = desk([], ON)
    needs.attached(true)
    needs.quota('a1', ask(L, S1))
    needs.quota('a3', ask(L, 'claude:S3'))
    expect(needs.rows().map(({ agentId, act }) => [agentId, act])).toEqual([['a1', 'v'], ['a3', '']])
  })

  it('the same line again is the row already open, and asks no ring', () => {
    const { needs, row, advance } = plugged()
    needs.quota('a1', ask())
    const first = row()
    advance(5_000)
    const again = ask()
    expect(needs.quota('a1', again)).toBe('same')
    expect(again.rings).not.toHaveBeenCalled()
    expect(row()).toMatchObject({ id: first.id, newAt: first.newAt, at: CLOCK })
  })

  it('another line takes its place under a new id', () => {
    const { needs, row, advance } = plugged()
    needs.quota('a1', ask())
    const first = row()
    advance(5_000)
    expect(needs.quota('a1', ask('Usage limit reached'))).toBe('rang')
    expect(needs.rows()).toHaveLength(1)
    expect(row()).toMatchObject({ text: 'Usage limit reached', at: CLOCK + 5_000, newAt: 6_000 })
    expect(row().id).not.toBe(first.id)
    expect(row().id).toMatch(QUOTA_ROW_ID)
  })

  it('quiet past the limits, and with no dial', () => {
    const { needs, row } = plugged()
    expect(needs.quota('a1', ask(L, undefined, vi.fn(() => false)))).toBe('quiet')
    expect(row().newAt).toBeUndefined()
    needs.attached(false)
    const unheard = ask('Usage limit reached')
    expect(needs.quota('a1', unheard)).toBe('quiet')
    expect(row()).toMatchObject({ text: 'Usage limit reached' })
    expect(row().newAt).toBeUndefined()
    expect(unheard.rings).not.toHaveBeenCalled()
  })

  it('one row an agent, each agent its own', () => {
    const { needs } = plugged()
    needs.quota('a1', ask())
    needs.quota('a2', ask())
    needs.quota('a1', ask())
    expect(needs.rows().map(({ agentId, engine }) => [agentId, engine])).toEqual([['a1', 'claude'], ['a2', 'codex']])
  })

  it('beside a pane question of the same agent, and its close leaves it', () => {
    const { needs } = plugged()
    needs.pane('a1', 'r1', 'Deploy?')
    needs.quota('a1', ask())
    expect(needs.rows().map(({ text }) => text)).toEqual(['Deploy?', L])
    needs.paneClosed('a1')
    expect(needs.rows().map(({ text }) => text)).toEqual([L])
  })

  it('quotaClosed takes it; with an id, that row alone', () => {
    const { needs, row } = plugged()
    needs.quota('a1', ask())
    expect(needs.quotaClosed('a1')).toBe(true)
    expect(needs.rows()).toEqual([])
    expect(needs.quotaClosed('a1')).toBe(false)
    needs.quota('a1', ask())
    const stale = row().id
    needs.quota('a1', ask('Usage limit reached'))
    expect(needs.quotaClosed('a1', stale)).toBe(false)
    expect(row()).toMatchObject({ text: 'Usage limit reached' })
    expect(needs.quotaClosed('a1', row().id)).toBe(true)
    expect(needs.rows()).toEqual([])
  })

  it('quotaPin pins its row', () => {
    const { needs, row } = plugged()
    needs.quota('a1', ask(L, S1))
    const { id } = row()
    const gone = { ok: false, why: 'gone' }
    expect(needs.quotaPin(id, 'a1')).toEqual({ ok: true,
      pin: { id, agentId: 'a1', engine: 'claude', session: S1, line: L, at: CLOCK, quota: true } })
    expect(needs.quotaPin(id, 'a2')).toEqual(gone)
    expect(needs.quotaPin('u00000000', 'a1')).toEqual(gone)
    needs.quota('a2', ask(L, 'codex:T2'))
    expect(needs.quotaPin(needs.rows()[1].id, 'a2')).toMatchObject({ ok: true, pin: { engine: 'codex', session: 'codex:T2' } })
    needs.quota('a1', ask('Usage limit reached'))
    expect(needs.quotaPin(needs.rows().find(({ agentId }) => agentId === 'a1')!.id, 'a1')).toEqual(gone)
  })

  // As a card's (Notices.pin): a second press while the first's words are on their way is told so as its recording
  // begins, not after it at the send.
  it('quotaPin of a row whose answer is on its way says it is sending', () => {
    const { needs, row, state } = plugged()
    needs.quota('a1', ask(L, S1))
    const { id } = row()
    state.claimed.add(id)
    expect(needs.quotaPin(id, 'a1')).toEqual({ ok: false, why: 'sending' })
    expect(needs.quotaPin(id, 'a2')).toEqual({ ok: false, why: 'gone' })
    state.claimed.delete(id)
    expect(needs.quotaPin(id, 'a1')).toMatchObject({ ok: true })
  })

  it('✕ takes it off every dial', () => {
    const { needs } = plugged()
    needs.quota('a1', ask())
    needs.pane('a2', 'r1', 'Deploy?')
    const of = (agentId: string) => needs.rows().find((each) => each.agentId === agentId)!.id
    const id = of('a1')
    expect(needs.ignore(id, 'wait')).toBe(false)
    // A pane question's ✕ leaves the quota row.
    expect(needs.ignore(of('a2'), 'pane')).toBe(true)
    expect(needs.rows().map(({ id }) => id)).toEqual([id])
    expect(needs.ignore(id, 'pane')).toBe(true)
    expect(needs.rows()).toEqual([])
    expect(needs.ignore(id, 'pane')).toBe(false)
  })

  it('takes the screen whoever is with its agent, as a card does (#5489)', () => {
    const { needs, row } = plugged()
    needs.quota('a1', ask())
    expect(row()).toMatchObject({ kind: 'pane', takes: true, newAt: 1_000 })
    expect(dial().marks(needs.rows())).toEqual([`${row().id} r t`])
  })
})

// Claude Code's own menu after a turn that ended on a usage limit (#5326): its pane row, with its three choices, picked on
// the dial and then sent.
describe("the usage-limit menu's row (#5326)", () => {
  const LINE = 'Usage limit reached · Resets Thu 15:50'
  const QUESTION = { key: 'What do you want to do?', q: 'What do you want to do?', multi: false,
    options: ['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 17 at 3:50pm', 'Upgrade your plan'] }
  const OPTS = [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue at Thu 15:50' },
    { key: 'upgrade', label: 'Upgrade' }] as const
  const MENU = {
    question: QUESTION, opts: [...OPTS],
    labels: { stop: QUESTION.options[0], wait: QUESTION.options[1] },
  }
  /** A desk whose first dial has been there for long: a pane question it hears is new. */
  const plugged = () => {
    const d = desk()
    d.state.now = -60_000
    d.needs.attached(true)
    d.state.now = 1_000
    return d
  }
  const menu = (d = plugged()) => {
    d.needs.pane('a1', 'r1', LINE, 'question', { menu: MENU })
    return { ...d, id: d.needs.rows().find(({ act }) => act === 'm')!.id }
  }
  const STOP = { line: 'Usage limit reached', host: 'harness', rings: () => true }
  const of = (rows: NeedRow[], act: NeedRow['act']) => rows.find((row) => row.act === act)!

  it('is a pane row with its line, act m and its choices', () => {
    const { row } = menu()
    expect(row()).toMatchObject({ agentId: 'a1', kind: 'pane', act: 'm', text: LINE, opts: OPTS })
    // Any other pane question has none.
    const { needs } = plugged()
    needs.pane('a1', 'r2', 'Deploy?')
    expect(needs.rows()[0]).not.toHaveProperty('opts')
    expect(needs.rows()[0].act).toBe('')
  })

  // A dial that does not pick (today's Pro and Max) keeps today's quota row; one that picks has the menu's in its place.
  it('is for a dial that picks alone; the quota row beside it, made as today, for a dial that does not', () => {
    const { needs } = menu()
    expect(needs.quota('a1', STOP)).toBe('rang')
    expect(needs.rows().map(({ act, pick }) => [act, pick])).toEqual([['m', true], ['', false]])
    // Another agent's stop is its own row, for every dial.
    expect(needs.quota('a2', STOP)).toBe('rang')
    expect(needs.rows().find(({ agentId }) => agentId === 'a2')).not.toHaveProperty('pick')
  })

  it('a quota row it took the place of stays apart from a dial that picks after the menu closed, until it goes', () => {
    const d = plugged()
    d.needs.quota('a1', STOP)
    expect(d.row()).not.toHaveProperty('pick')
    menu(d)
    d.needs.paneClosed('a1', 'r1')
    expect(d.needs.rows().map(({ pick }) => pick)).toEqual([false])
    // Its agent's next turn closes it; a stop after that is a row of every dial's.
    d.needs.quotaClosed('a1')
    d.needs.quota('a1', STOP)
    expect(d.row()).not.toHaveProperty('pick')
  })

  it('a pick of stop or wait gives what to answer, once while it is on its way, and none after', () => {
    const { needs, id, row } = menu()
    expect(needs.pick(id, 'stop')).toEqual({ key: 'stop', agentId: 'a1', requestId: 'r1', question: QUESTION, label: QUESTION.options[0] })
    // A second Send, from this dial or another, while the first is on its way.
    expect(needs.pick(id, 'stop')).toBeUndefined()
    expect(needs.pick(id, 'wait')).toBeUndefined()
    expect(needs.pick(id, 'upgrade')).toBeUndefined()
    needs.picked(id, true)
    // Typed: the row waits for the menu's close, and a repeat does nothing more.
    expect(needs.pick(id, 'stop')).toBeUndefined()
    expect(row().text).toBe(LINE)
  })

  it('a pick the pane refused says the menu closed, and takes no other', () => {
    const { needs, id, row } = menu()
    expect(needs.pick(id, 'wait')).toMatchObject({ key: 'wait', label: QUESTION.options[1] })
    needs.picked(id, false)
    expect(row()).toMatchObject({ text: 'Not sent: the menu closed on your computer.', act: 'm' })
    expect(needs.pick(id, 'stop')).toBeUndefined()
  })

  it('upgrade sends nothing: its line says where, and stop or wait may still be picked', () => {
    const { needs, id, row } = menu()
    expect(needs.pick(id, 'upgrade')).toEqual({ key: 'upgrade', agentId: 'a1' })
    expect(row().text).toBe('Choose on your computer.')
    expect(needs.pick(id, 'stop')).toMatchObject({ key: 'stop' })
  })

  // #6018: a menu of two rows has no choice after stop and wait, and a pick of one is none.
  it('with no other choice on its card, a pick of one is none', () => {
    const d = plugged()
    d.needs.pane('a1', 'r1', LINE, 'question', { menu: { ...MENU, question: { ...QUESTION, options: QUESTION.options.slice(0, 2) },
      opts: OPTS.slice(0, 2) } })
    const id = d.needs.rows().find(({ act }) => act === 'm')!.id
    expect(d.needs.pick(id, 'upgrade')).toBeUndefined()
    expect(d.row().text).toBe(LINE)
    expect(d.needs.pick(id, 'stop')).toMatchObject({ key: 'stop', label: 'Stop and wait for limit to reset' })
  })

  it('a pick of an unknown key, another row or a question with no menu is none', () => {
    const { needs, id } = menu()
    needs.pane('a2', 'r2', 'Deploy?')
    const plain = needs.rows().find(({ agentId }) => agentId === 'a2')!.id
    expect([needs.pick(id, 'later'), needs.pick(plain, 'stop'), needs.pick('q00000000', 'stop')]).toEqual([undefined, undefined, undefined])
    // A refusal heard after the menu closed changes nothing.
    needs.paneClosed('a1')
    needs.picked(id, false)
    expect(needs.rows().map(({ agentId }) => agentId)).toEqual(['a2'])
  })

  // One beep a need (#5494): the menu that takes a quota row's place is the same stop, so it keeps that row's ring.
  it("taking a quota row's place, it is new when that row was, and names it", () => {
    const d = plugged()
    d.needs.quota('a1', STOP)
    const quota = d.row()
    d.advance(2_000)
    // That stop's need, told already: the devices count no second ring for it.
    expect(d.needs.pane('a1', 'r1', LINE, 'question', { menu: MENU })).toBe('same')
    expect(of(d.needs.rows(), 'm')).toMatchObject({ newAt: quota.newAt, replaces: quota.id })
    expect(of(d.needs.rows(), 'm').id).not.toBe(quota.id)
    // The quota row is as it was, for a dial that does not pick.
    expect(of(d.needs.rows(), '')).toEqual({ ...quota, pick: false })
  })

  it('with no quota row before it, it is new as it comes, and names none', () => {
    const d = plugged()
    d.advance(2_000)
    const { row } = menu(d)
    expect(row().newAt).toBe(3_000)
    expect(row()).not.toHaveProperty('replaces')
  })

  it("a quiet quota row's menu is quiet too", () => {
    const d = plugged()
    d.needs.quota('a1', { ...STOP, rings: () => false })
    menu(d)
    expect(of(d.needs.rows(), 'm').newAt).toBeUndefined()
  })

  it('a dial that picks and rang the quota row does not ring the menu in its place; one that did not rings it once', () => {
    const d = plugged()
    d.needs.quota('a1', STOP)
    const quota = d.row()
    const rang = dial(0, true)
    expect(rang.marks([quota], 2_000)).toEqual([`${quota.id} r t`])
    d.advance(2_000)
    menu(d)
    const row = of(d.needs.rows(), 'm')
    // Still the one need: no ring, and its screen as the quota row's was. The quota row is not among its rows.
    expect(rang.marks(d.needs.rows(), 4_000)).toEqual([`${row.id} t`])
    expect(rang.marks(d.needs.rows(), 5_000)).toBeUndefined()
    // A dial that picks and never rang the quota row rings the menu, once.
    const other = dial(0, true)
    expect(other.marks(d.needs.rows(), 4_000)).toEqual([`${row.id} r t`])
    expect(other.marks(d.needs.rows(), 5_000)).toBeUndefined()
  })

  it('a dial that does not pick has the quota row as it had it, and no menu: no new ring, no new frame', () => {
    const d = plugged()
    d.needs.quota('a1', STOP)
    const old = dial()
    const before = old.frame(d.needs.rows(), 2_000)!
    expect(old.marks(d.needs.rows(), 3_000)).toBeUndefined()
    d.advance(2_000)
    menu(d)
    expect(old.frame(d.needs.rows(), 4_000)).toBeUndefined()
    // Asked for its rows again, it has the very same row, rung no more.
    const again = old.frame(d.needs.rows(), 4_000, true)!
    const fields = (items: object[], ...drop: string[]) =>
      items.map((item) => Object.fromEntries(Object.entries(item).filter(([key]) => !drop.includes(key))))
    expect(fields(again.items, 'ageS')).toEqual(fields(before.items, 'ageS', 'ring'))
    // A quota stop that comes while the menu is up is its row, rung as today.
    const fresh = dial()
    expect(fresh.marks(d.needs.rows(), 4_000)).toEqual([`${of(d.needs.rows(), '').id} r t`])
  })

  it('with no quota row before it, a dial that picks rings it once; a separate stop after its turn rings again', () => {
    const d = plugged()
    d.advance(2_000)
    menu(d)
    const picks = dial(0, true)
    const [row] = d.needs.rows()
    expect(picks.marks([row], 4_000)).toEqual([`${row.id} r t`])
    expect(picks.marks([row], 5_000)).toBeUndefined()
    d.needs.paneClosed('a1')
    d.advance(60_000)
    d.needs.quota('a1', STOP)
    const [later] = d.needs.rows()
    expect(picks.marks([later], 70_000)).toEqual([`${later.id} r t`])
  })

  it('goes to a dial that picks with its choices, and to no other', () => {
    const { needs } = menu()
    const [item] = dial(0, true).frame(needs.rows())!.items as Array<Record<string, unknown>>
    expect(item).toMatchObject({ act: 'm', text: LINE, opts: OPTS })
    expect(item).not.toHaveProperty('pick')
    expect(dial().frame(needs.rows())).toMatchObject({ total: 0, items: [] })
  })
})

// A turn whose engine died with no end (#5545): one row a key (the shell its pane left, or the outside agent), kind pane,
// that outlives its agent until it is opened, cleared or its place goes.
// An agent at its account's limit (#5661): one row for the stop, to switch to the next account or to wait, in the place of
// its quota row and of Claude Code's own menu, whichever came first.
describe("the row of an agent at its account's limit (#5661)", () => {
  const STOP = 'd'.repeat(16), NEXT = 'e'.repeat(16)
  const LINE = 'Personal hit its limit (resets 3:45 pm)', TILL = 'Wait till 3:45 pm'
  const QUOTA = 'Usage limit reached · Resets 15:45'
  const GO = { action: 'switch', to: 'b'.repeat(16), mayEnd: 0 } as const
  const MENU_QUESTION = { key: 'What do you want to do?', q: 'What do you want to do?', multi: false,
    options: ['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 14 at 3:45pm', 'Upgrade your plan'] }
  const MENU: PaneMenu = {
    question: MENU_QUESTION, resets: CLOCK + 3_600_000, opts: [{ key: 'stop', label: 'Stop and wait' }],
    labels: { stop: MENU_QUESTION.options[0]!, wait: MENU_QUESTION.options[1]! },
  }
  const ask = (over: Partial<ChoiceAsk> = {}): ChoiceAsk => ({
    stop: STOP, go: GO, host: 'harness', rings: vi.fn(() => true),
    words: (menu) => ({ line: LINE, opts: [{ key: 'stop', label: 'Switch to Work' }, { key: 'wait', label: menu?.resets ? TILL : 'Not now' }] }),
    ...over,
  })
  /** A desk whose first dial has been there for long: what it hears is new. */
  const plugged = () => {
    const d = desk()
    d.state.now = -60_000
    d.needs.attached(true)
    d.state.now = 1_000
    return { ...d, quota: () => d.needs.quota('a1', { line: QUOTA, host: 'harness', rings: () => true }),
      menu: () => d.needs.pane('a1', 'r1', QUOTA, 'question', { menu: MENU }) }
  }
  /** What a dial that picks shows of it, and one that does not. */
  const on = (needs: Needs, picks: boolean) => needs.rows().filter(({ pick }) => pick === undefined || pick === picks)
  const PRESS = { key: 'stop', agentId: 'a1', stop: STOP, go: GO }

  it('is a pane row with its line, act m and its two choices', () => {
    const { needs } = plugged()
    expect(needs.choice('a1', ask())).toBe('rang')
    expect(on(needs, true)).toEqual([{
      id: expect.stringMatching(QUESTION_ROW_ID), agentId: 'a1', engine: 'claude', text: LINE, at: CLOCK, kind: 'pane', act: 'm',
      opts: [{ key: 'stop', label: 'Switch to Work' }, { key: 'wait', label: 'Not now' }], pick: true, where: 'Harness', newAt: 1_000,
      takes: true, replaces: expect.stringMatching(QUOTA_ROW_ID),
    }])
  })

  it('on a dial that does not pick is the line alone', () => {
    const { needs } = plugged()
    needs.choice('a1', ask())
    expect(on(needs, false)).toEqual([{
      id: expect.stringMatching(QUOTA_ROW_ID), agentId: 'a1', engine: 'claude', text: LINE, at: CLOCK, kind: 'pane', act: '',
      pick: false, where: 'Harness', newAt: 1_000, takes: true,
    }])
  })

  type Said = 'quota' | 'menu' | 'choice'
  it.each<Said[][]>([
    [['quota', 'choice']], [['choice', 'quota']], [['menu', 'choice']], [['choice', 'menu']],
    [['quota', 'menu', 'choice']], [['menu', 'quota', 'choice']], [['quota', 'choice', 'menu']],
    [['menu', 'choice', 'quota']], [['choice', 'quota', 'menu']], [['choice', 'menu', 'quota']],
  ])('%j are one row for the stop, with one ring', (order) => {
    const { needs, state, quota, menu } = plugged()
    const dials = [true, false].map((picks) => ({ picks, dial: new NeedsDial(), rang: 0 }))
    for (const { dial } of dials) dial.greeted(0)
    for (const said of order) {
      state.now += 100
      if (said === 'choice') needs.choice('a1', ask())
      else if (said === 'quota') quota()
      else menu()
      for (const at of dials) {
        const frame = at.dial.frame(needs.rows(), () => ({ name: 'One', machine: '' }), state.now, state.clock, false, at.picks)
        at.rang += (frame?.items as { ring?: true }[] | undefined ?? []).filter(({ ring }) => ring).length
      }
    }
    expect(dials.map(({ rang }) => rang)).toEqual([1, 1])
    expect(on(needs, true).map(({ text }) => text)).toEqual([LINE])
    expect(on(needs, false).map(({ text }) => text)).toEqual([LINE])
  })

  // Its id is of what its choices do, and a dial hears only of the rows it was sent.
  it.each([[[1, 2, 3]], [[1, 3]], [[2, 3]], [[3]]])('whose choices change rings a dial once, told of changes %j of three', (told) => {
    const { needs, state } = plugged()
    const dial = new NeedsDial()
    dial.greeted(0)
    let rang = 0
    for (const change of [1, 2, 3]) {
      needs.choice('a1', ask({ go: { ...GO, mayEnd: change } }))
      state.now += 100
      if (!told.includes(change)) continue
      const frame = dial.frame(needs.rows(), () => ({ name: 'One', machine: '' }), state.now, state.clock, false, true)
      rang += (frame?.items as { ring?: true }[] | undefined ?? []).filter(({ ring }) => ring).length
    }
    expect(rang).toBe(1)
  })

  it('the same choice again is the row already open, and asks no ring', () => {
    const { needs, state } = plugged()
    needs.choice('a1', ask())
    const [was] = on(needs, true)
    state.now += 5_000
    const again = ask()
    expect(needs.choice('a1', again)).toBe('same')
    expect(again.rings).not.toHaveBeenCalled()
    expect(on(needs, true)).toEqual([was])
  })

  it('another stop rings again', () => {
    const { needs, state } = plugged()
    needs.choice('a1', ask())
    state.now += 5_000
    expect(needs.choice('a1', ask({ stop: NEXT }))).toBe('rang')
    expect(on(needs, true)).toMatchObject([{ newAt: 6_000 }])
  })

  it('past the notify limits, or with no dial, it is shown quiet', () => {
    const { needs } = plugged()
    expect(needs.choice('a1', ask({ rings: () => false }))).toBe('quiet')
    const alone = desk()
    expect(alone.needs.choice('a1', ask())).toBe('quiet')
    for (const of of [needs, alone.needs]) expect(on(of, true)).toMatchObject([{ newAt: undefined, text: LINE }])
  })

  // The service leaves it out while it starts again, and has the same stop after.
  it('one that left and came back for the same stop does not ring', () => {
    const { needs, state } = plugged()
    needs.choice('a1', ask())
    needs.choiceClosed('a1', STOP)
    expect(needs.rows()).toEqual([])
    state.now += 5_000
    expect(needs.choice('a1', ask())).toBe('same')
    expect(on(needs, true)).toMatchObject([{ at: CLOCK, newAt: undefined }])
  })

  describe('a press', () => {
    it('to switch names the stop, the account and whether commands may end, once', () => {
      const { needs } = plugged()
      needs.choice('a1', ask({ go: { ...GO, mayEnd: 2 } }))
      const { id } = on(needs, true)[0]!
      expect(needs.pick(id, 'stop')).toEqual({ ...PRESS, go: { ...GO, mayEnd: 2 } })
      expect(needs.pick(id, 'stop')).toBeUndefined()
      expect(needs.pick(id, 'wait')).toBeUndefined()
    })

    it('that was not taken may be made again', () => {
      const { needs } = plugged()
      needs.choice('a1', ask())
      const { id } = on(needs, true)[0]!
      needs.pick(id, 'stop')
      needs.picked(id, false)
      expect(needs.pick(id, 'stop')).toEqual(PRESS)
    })

    it.each<[string, ChoiceGo]>([
      ['another account', { ...GO, to: 'c'.repeat(16) }],
      ['commands that end with it', { ...GO, mayEnd: 1 }],
      ['the way back', { ...GO, action: 'back' }],
    ])('on a row from before its choices did %s does nothing', (_, go) => {
      const { needs } = plugged()
      needs.choice('a1', ask())
      const { id } = on(needs, true)[0]!
      expect(needs.choice('a1', ask({ go }))).toBe('same')
      const [now] = on(needs, true)
      expect(now!.id).not.toBe(id)
      expect(now!.newAt).toBe(1_000)
      expect(needs.pick(id, 'stop')).toBeUndefined()
      expect(needs.pick(now!.id, 'stop')).toEqual({ ...PRESS, go })
    })

    it('to switch where there is nothing to switch to does nothing', () => {
      const { needs } = plugged()
      needs.choice('a1', ask({ go: undefined, words: () => ({ line: LINE, opts: [{ key: 'wait', label: 'Not now' }] }) }))
      const { id } = on(needs, true)[0]!
      expect(needs.pick(id, 'stop')).toBeUndefined()
      expect(needs.pick(id, 'upgrade')).toBeUndefined()
      expect(needs.pick(id, 'wait')).toEqual({ key: 'wait', agentId: 'a1', stop: STOP })
    })
  })

  describe("with Claude Code's own menu open", () => {
    it.each<Said[][]>([[['menu', 'choice']], [['choice', 'menu']]])('%j: Wait says until when, and answers the menu too', (order) => {
      const { needs, menu } = plugged()
      for (const said of order) if (said === 'menu') menu(); else needs.choice('a1', ask())
      const [row] = on(needs, true)
      expect(row!.opts).toEqual([{ key: 'stop', label: 'Switch to Work' }, { key: 'wait', label: TILL }])
      expect(needs.pick(row!.id, 'wait')).toEqual({ key: 'wait', agentId: 'a1', stop: STOP, menu: MENU_QUESTION.options })
    })

    it('a Wait shown before it opened does nothing: it did not say that it answers the menu', () => {
      const { needs, menu } = plugged()
      needs.choice('a1', ask())
      const { id } = on(needs, true)[0]!
      menu()
      expect(on(needs, true)[0]!.id).not.toBe(id)
      expect(needs.pick(id, 'wait')).toBeUndefined()
    })

    it('closed in the pane, Wait is as before it', () => {
      const { needs, menu } = plugged()
      needs.choice('a1', ask())
      const before = on(needs, true)
      menu()
      needs.paneClosed('a1', 'r1')
      expect(on(needs, true)).toEqual(before)
    })

    it('the choice answered or over, neither the menu nor the quota row comes back', () => {
      const { needs, quota, menu } = plugged()
      quota(); menu()
      needs.choice('a1', ask())
      needs.choiceClosed('a1', STOP)
      expect(needs.rows()).toEqual([])
    })
  })

  it('cleared from a dial, it is gone from every dial until the next stop', () => {
    const { needs } = plugged()
    needs.choice('a1', ask())
    const { id } = on(needs, true)[0]!
    expect(needs.ignore(id, 'pane')).toBe(true)
    expect(needs.choice('a1', ask())).toBe('same')
    expect(needs.rows()).toEqual([])
    expect(needs.choice('a1', ask({ stop: NEXT }))).toBe('rang')
    expect(on(needs, true)).toHaveLength(1)
  })

  it('a stale close leaves the newer stop', () => {
    const { needs } = plugged()
    needs.choice('a1', ask({ stop: NEXT }))
    needs.choiceClosed('a1', STOP)
    expect(on(needs, true)).toHaveLength(1)
    needs.choiceClosed('a1')
    expect(needs.rows()).toEqual([])
  })

  it("another agent's quota row and menu are as today", () => {
    const { needs } = plugged()
    needs.choice('a1', ask())
    needs.quota('a2', { line: QUOTA, host: 'harness', rings: () => true })
    needs.pane('a2', 'r2', QUOTA, 'question', { menu: MENU })
    expect(needs.rows().filter(({ agentId }) => agentId === 'a2').map(({ act, text, pick }) => [act, text, pick]))
      .toEqual([['m', QUOTA, true], ['', QUOTA, false]])
  })
})

describe("a stopped turn's row (#5545)", () => {
  /** A desk whose first dial came at its start. */
  const plugged = () => {
    const d = desk()
    d.needs.attached(true)
    return d
  }
  const ask = (rings = vi.fn(() => true), engine = 'codex', where = 'Harness', dropped = vi.fn(), agent = 'h1') =>
    ({ engine, where, rings, dropped, agent })

  it('a stopped row: kind pane, no button, its line, engine and where as asked, its id s and 8 hex, new once with a dial attached', () => {
    const { needs } = plugged()
    expect(needs.stopped('sh1', ask())).toBe('rang')
    expect(needs.stopped('sh2', ask(undefined, 'claude', 'A place whose name is far too long for the dial'))).toBe('rang')
    expect(needs.rows()).toEqual([{
      id: expect.stringMatching(STOPPED_ROW_ID), agentId: 'sh1', engine: 'codex', text: STOPPED_LINE, at: CLOCK, kind: 'pane',
      act: '', where: 'Harness', newAt: 1_000, takes: true,
    }, {
      id: expect.stringMatching(STOPPED_ROW_ID), agentId: 'sh2', engine: 'claude', text: 'Stopped mid-turn', at: CLOCK,
      kind: 'pane', act: '', where: dialText('A place whose name is far too long for the dial', 23), newAt: 1_000, takes: true,
    }])
  })

  it('rings false or no dial: quiet, no newAt', () => {
    const { needs, row } = plugged()
    expect(needs.stopped('sh1', ask(vi.fn(() => false)))).toBe('quiet')
    expect(row().newAt).toBeUndefined()
    needs.attached(false)
    const unheard = ask()
    expect(needs.stopped('sh2', unheard)).toBe('quiet')
    expect(unheard.rings).not.toHaveBeenCalled()
    expect(needs.rows().map(({ agentId, newAt }) => [agentId, newAt])).toEqual([['sh1', undefined], ['sh2', undefined]])
  })

  it('the same key while open: same, its newAt kept', () => {
    const { needs, row, advance } = plugged()
    needs.stopped('sh1', ask())
    const first = row()
    advance(5_000)
    const again = ask()
    expect(needs.stopped('sh1', again)).toBe('same')
    expect(again.rings).not.toHaveBeenCalled()
    expect(needs.rows()).toEqual([first])
  })

  it('✕ (stoppedClosed by its key and id) removes it for good, true once', () => {
    const { needs, row } = plugged()
    needs.stopped('sh1', ask())
    const { id } = row()
    expect(needs.stoppedClosed('sh1', id)).toBe(true)
    expect(needs.rows()).toEqual([])
    expect(needs.stoppedClosed('sh1', id)).toBe(false)
    expect(needs.stopped('sh1', ask())).toBe('rang')
    expect(row().id).not.toBe(id)
  })

  it('stoppedClosed by key, and with an id only for that row', () => {
    const { needs, row } = plugged()
    needs.stopped('sh1', ask())
    expect(needs.stoppedClosed('sh1')).toBe(true)
    expect(needs.rows()).toEqual([])
    expect(needs.stoppedClosed('sh1')).toBe(false)
    needs.stopped('sh1', ask())
    const { id } = row()
    expect(needs.stoppedClosed('sh1', 's00000000')).toBe(false)
    expect(needs.rows()).toHaveLength(1)
    expect(needs.stoppedClosed('sh1', id)).toBe(true)
    expect(needs.rows()).toEqual([])
  })

  it('stoppedKey and stoppedKeys', () => {
    const { needs } = plugged()
    needs.stopped('sh1', ask())
    needs.stopped('a9', ask())
    needs.quota('a1', { line: 'Usage limit reached', host: 'harness', rings: () => true })
    const of = (agentId: string) => needs.rows().find((each) => each.agentId === agentId)!.id
    expect(needs.stoppedKey(of('sh1'))).toBe('sh1')
    expect(needs.stoppedKey(of('a9'))).toBe('a9')
    expect(needs.stoppedKey(of('a1'))).toBeUndefined()
    expect(needs.stoppedKeys()).toEqual(['sh1', 'a9'])
  })

  it('stoppedOf: the key of the row its stopped agent is told by, while it is open', () => {
    const { needs } = plugged()
    needs.stopped('sh1', ask(undefined, undefined, undefined, undefined, 'h1'))
    needs.stopped('a9', ask(undefined, undefined, undefined, undefined, 'a9'))
    expect([needs.stoppedOf('h1'), needs.stoppedOf('a9'), needs.stoppedOf('sh1')]).toEqual(['sh1', 'a9', undefined])
    needs.stoppedClosed('sh1')
    expect(needs.stoppedOf('h1')).toBeUndefined()
  })

  it('past STOPPED_KEPT the oldest goes, and the new row\'s ask is told so', () => {
    const { needs } = plugged()
    const asks = Array.from({ length: STOPPED_KEPT + 1 }, () => ask())
    asks.forEach((each, n) => needs.stopped(`sh${n}`, each))
    expect(STOPPED_KEPT).toBe(64)
    expect(asks.map(({ dropped }) => dropped.mock.calls.length)).toEqual([...Array(STOPPED_KEPT).fill(0), 1])
    expect(needs.stoppedKeys()).toHaveLength(STOPPED_KEPT)
    expect(needs.stoppedKeys()[0]).toBe('sh1')
    expect(needs.rows().some(({ agentId }) => agentId === 'sh0')).toBe(false)
  })

  it('a NeedsDial frame rings it once and then holds it with no ring', () => {
    const { needs } = plugged()
    needs.stopped('sh1', ask())
    const { id } = needs.rows()[0]
    const { marks, frame } = dial()
    expect(marks(needs.rows())).toEqual([`${id} r t`])
    expect(frame(needs.rows(), 61_000)).toBeUndefined()
    expect((frame(needs.rows(), 62_000, true)?.items as Item[]).map(({ id, ring }) => [id, ring])).toEqual([[id, undefined]])
  })
})

// #5683: another computer's own Needs you rows shown here (cable/remoteNotices.ts): each the row it is there, its twin,
// but for its ids and where it is, which names that computer.
describe("another computer's own row (#5683)", () => {
  const UUID = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
  const LINE = 'Usage limit reached · Resets Thu 15:50'
  const MENU: PaneMenu = {
    question: { key: 'What do you want to do?', q: 'What do you want to do?', multi: false, options: ['Stop', 'Wait', 'Upgrade'] },
    opts: [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue' }, { key: 'upgrade', label: 'Upgrade' }],
    labels: { stop: 'Stop', wait: 'Wait' },
  }
  const STOP = { line: LINE, host: 'harness', rings: () => true }
  /** B's row [local] as this host holds it under [row]: what B's post carries of it (noticePosts.ts), and B's newAt as
   *  it rang here. */
  const remoteOf = (local: NeedRow, kind: RowKind, row: string, over: Partial<RemoteRow> = {}, machine = 'Studio'): RemoteRowNeed => ({
    row: {
      row, machineId: 'machine-b', id: local.id, kind, line: local.text, where: local.where, act: local.act as RemoteRow['act'],
      ...(local.opts && { opts: [...local.opts] }), ...(local.pick !== undefined && { pick: local.pick }),
      agentId: 'n00000001', agent: { id: UUID, name: 'api', engine: local.engine as 'claude' | 'codex', pane: true }, sound: true,
      at: local.at, ...over,
    },
    machine, ...(local.newAt !== undefined && { newAt: local.newAt }),
  })
  /** The wire kind of B's [row], by its id and act. */
  const kindOf = ({ id, act }: NeedRow): RowKind =>
    ({ w: 'wait', q: act === 'm' ? 'menu' : 'question', d: 'dialog', u: 'quota', s: 'stopped' } as const)[id[0] as 'w']
  /** B: a desk whose first dial came long ago, and A, which draws B's rows, with no window's tab over its waits. */
  const pair = () => {
    const b = desk()
    b.state.now = -60_000
    b.needs.attached(true)
    b.state.now = 1_000
    const a = desk()
    a.needs.waits(new Map(), true, false, LOUD)
    return { b, a }
  }
  /** B's quota row of a1 and its usage-limit menu, held on A as r00000001 and r00000002 with [newAt]s of A's own. */
  const menuOnA = (quotaNewAt?: number, menuNewAt?: number) => {
    const { a, b } = pair()
    b.needs.quota('a1', STOP)
    b.needs.pane('a1', 'r1', LINE, 'question', { menu: MENU })
    const local = b.needs.rows()
    const quota = local.find(({ act }) => act === '')!
    const menu = local.find(({ act }) => act === 'm')!
    const quotaOnA = { ...remoteOf(quota, 'quota', 'r00000001'), newAt: quotaNewAt }
    const menuOnA = { ...remoteOf(menu, 'menu', 'r00000002', { replaces: 'r00000001' }), newAt: menuNewAt }
    a.state.remoteRows = [quotaOnA, menuOnA]
    return { a, quotaOnA, menuOnA, of: (act: NeedRow['act']) => a.needs.rows().find((row) => row.act === act) }
  }

  it('is each kind as its twin on its own computer, but for its ids, where it is and the kind its id there named', () => {
    const { a, b } = pair()
    b.state.voice.add('a5')
    b.needs.waits(asks(['a1', 'Run it?']), true, false, LOUD)
    b.needs.pane('a2', 'req-1', 'Which scope?')
    b.needs.pane('a4', 'd_1', 'Choose a Claude account', 'dialog')
    b.needs.quota('a3', STOP)
    b.needs.pane('a3', 'r1', LINE, 'question', { menu: MENU })
    b.needs.quota('a5', { ...STOP, session: 'claude:S5' })
    b.needs.stopped('sh1', { engine: 'codex', where: 'Harness', rings: () => true, dropped: () => {}, agent: 'h1' })
    const local = b.needs.rows()
    // Every kind B has, with each button: Reply on a quota row whose words reach its agent, the menu's pick.
    expect(local.map((row) => [kindOf(row), row.act, row.pick])).toEqual([
      ['wait', '', undefined], ['question', '', undefined], ['dialog', '', undefined], ['menu', 'm', true],
      ['quota', '', false], ['quota', 'v', undefined], ['stopped', '', undefined],
    ])
    const ids = new Map(local.map(({ id }, n) => [id, `r${String(n + 1).padStart(8, '0')}`]))
    a.state.remoteRows = local.map((row) =>
      remoteOf(row, kindOf(row), ids.get(row.id)!, row.replaces === undefined ? {} : { replaces: ids.get(row.replaces) }))
    expect(a.needs.rows()).toEqual(local.map((row) => ({
      ...row, id: ids.get(row.id), theirs: row.id, agentId: 'n00000001', where: `${row.where} · Studio`, remote: kindOf(row),
      ...(row.replaces !== undefined && { replaces: ids.get(row.replaces) }),
    })))
    // Its line is drawn as B holds it, and no route here is asked: its words go to its own computer.
    expect(a.state.asked).toEqual([])
  })

  it('a wait is covered by a window\'s tab here, as one of this computer\'s own, and no other kind is', () => {
    const { a, b } = pair()
    b.needs.waits(asks(['a1', 'Run it?']), true, false, LOUD)
    b.needs.pane('a2', 'd_1', 'Choose a Claude account', 'dialog')
    a.state.remoteRows = b.needs.rows().map((row, n) => remoteOf(row, kindOf(row), `r0000000${n + 1}`))
    expect(a.needs.rows().map(({ id }) => id)).toEqual(['r00000001', 'r00000002'])
    a.needs.waits(new Map(), false, false, LOUD)
    expect(a.needs.rows().map(({ id }) => id)).toEqual(['r00000002'])
    a.needs.waits(new Map(), true, false, LOUD)
    expect(a.needs.rows().map(({ id }) => id)).toEqual(['r00000001', 'r00000002'])
  })

  it('where it is names its place on that computer and that computer, that computer alone with no place, cut at 23 bytes', () => {
    const { a } = pair()
    const stopped: NeedRow = {
      id: 's00000001', agentId: 'sh1', engine: 'codex', text: STOPPED_LINE, at: CLOCK, kind: 'pane', act: '', where: 'Harness',
      takes: true,
    }
    a.state.remoteRows = [
      remoteOf(stopped, 'stopped', 'r00000001'),
      remoteOf({ ...stopped, where: '' }, 'stopped', 'r00000002'),
      remoteOf(stopped, 'stopped', 'r00000003', { agent: { id: UUID, name: 'api', pane: false } }, 'A machine named at length'),
    ]
    // An agent no engine names has none.
    expect(a.needs.rows().map(({ where, engine }) => [where, engine])).toEqual([
      ['Harness · Studio', 'codex'], ['Studio', 'codex'], [dialText('Harness · A machine named at length', 23), ''],
    ])
  })

  it('a menu row that took the place of a quota row held here is new when that row was, rung or not, and names it', () => {
    expect(menuOnA(5_000, 9_000).of('m')).toMatchObject({ newAt: 5_000, replaces: 'r00000001', pick: true })
    expect(menuOnA(undefined, 9_000).of('m')!.newAt).toBeUndefined()
    // The quota row is as it was, for a dial that does not pick.
    expect(menuOnA(5_000, 9_000).of('')).toMatchObject({ id: 'r00000001', newAt: 5_000, pick: false })
  })

  it('with that quota row not held here, it is new when it rang here', () => {
    const { a, menuOnA: menu, of } = menuOnA(5_000, 9_000)
    a.state.remoteRows = [menu]
    expect(of('m')).toMatchObject({ newAt: 9_000, replaces: 'r00000001' })
  })

  // As a menu on its own computer keeps its quota row's newAt after that row goes (Needs.pane): a dial that rang the quota
  // row rings the menu no more for it, as the quota row's ✕ on a dial that does not pick leaves the menu open.
  it('keeps the newAt it took once that quota row goes, and forgets it once it went itself', () => {
    const { a, menuOnA: menu, of } = menuOnA(5_000, 9_000)
    expect(of('m')!.newAt).toBe(5_000)
    a.state.remoteRows = [menu]
    expect(of('m')!.newAt).toBe(5_000)
    a.state.remoteRows = []
    expect(a.needs.rows()).toEqual([])
    // The same row here again, with no quota row held: its own.
    a.state.remoteRows = [menu]
    expect(of('m')!.newAt).toBe(9_000)
  })

  it('goes to a dial that picks as the menu, and to one that does not as the quota row; one that rang the quota row rings no menu', () => {
    const { a, quotaOnA, menuOnA: menu } = menuOnA(5_000, 9_000)
    // Before the menu came, B's quota row was every dial's.
    const { pick: _pick, ...alone } = quotaOnA.row
    const quotaOnly = () => {
      a.state.remoteRows = [{ ...quotaOnA, row: alone }]
      return a.needs.rows()
    }
    const both = () => {
      a.state.remoteRows = [quotaOnA, menu]
      return a.needs.rows()
    }
    const picks = dial(0, true)
    expect(picks.marks(quotaOnly(), 6_000)).toEqual(['r00000001 r t'])
    // The menu in its place, the one need: no ring, and no ring after its quota row goes.
    expect(picks.marks(both(), 10_000)).toEqual(['r00000002 t'])
    a.state.remoteRows = [menu]
    expect(picks.marks(a.needs.rows(), 11_000)).toBeUndefined()
    // A dial that does not pick has the quota row alone; one that picks and never rang it rings the menu, once.
    expect(dial().marks(both(), 10_000)).toEqual(['r00000001 r t'])
    const other = dial(0, true)
    expect(other.marks(both(), 10_000)).toEqual(['r00000002 r t'])
    expect(other.marks(both(), 11_000)).toBeUndefined()
  })
})

// A pane question or dialog, and a quota stop, keep the time they were first seen across a restart of the daemon (#5735):
// its key, a digest of its words (a pane's, of its request's id) and that time in dial-needs.json (needsFile.ts), never
// its words. A wait and a stopped turn keep none: nothing tells them again after a restart.
describe("a row's first time across a restart (#5735)", () => {
  const HOUR = 3_600_000
  const LINE = 'Usage limit reached · Resets 15:40'
  const quota = (line = LINE) => ({ line, host: 'harness', rings: () => false })
  const stop = (dropped = () => {}) => ({ engine: 'claude', where: 'Harness', rings: () => false, dropped, agent: 'h1' })
  /** The devices' process on one data folder: each start reads the file, an hour after the one before, and its `stop`
   *  writes what waits, as the process does as it stops. `flush` runs the write a change set off. A start that does not
   *  stop or flush writes nothing, so two such starts read the same file. */
  const restarts = () => {
    const folder = mkdtempSync(join(tmpdir(), 'dial-needs-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const file = join(folder, NEEDS_FILE)
    let starts = 0
    const start = () => {
      const clock = CLOCK + HOUR * starts++
      const writes: Array<() => void> = []
      const times = new NeedsFile({ file, after: (_ms, run) => { writes.push(run); return () => {} }, clock: () => clock, log: () => {} })
      times.load()
      const d = desk([], OFF, times)
      d.state.clock = clock
      return { ...d, stop: () => times.close(), flush: () => { for (const run of writes.splice(0)) run() } }
    }
    const text = () => readFileSync(file, 'utf8')
    const keys = () => (JSON.parse(text()) as { rows: Array<{ key: string }> }).rows.map(({ key }) => key)
    return { start, text, keys }
  }
  type Opens = (needs: Needs) => void
  const ats = (needs: Needs) => needs.rows().map(({ at }) => at)

  it.each<[string, Opens]>([
    ['a pane question', (needs) => needs.pane('a1', 'q_5a1c0e22', 'Which scope?')],
    ['a pane dialog', (needs) => needs.pane('a1', 'd_7b2e9f01', 'Choose a Claude account', 'dialog')],
    ['a quota stop', (needs) => needs.quota('a1', quota())],
  ])('%s made again after a restart keeps the time it was first made', (_, open) => {
    const { start } = restarts()
    const first = start()
    open(first.needs)
    expect(ats(first.needs)).toEqual([CLOCK])
    first.stop()
    const next = start()
    open(next.needs)
    expect(ats(next.needs)).toEqual([CLOCK])
  })

  it("an offer of another account rings once a stop, a restart or not", () => {
    const { start } = restarts()
    const offer = (stop: string) => ({ stop: stop.repeat(16), host: 'harness', rings: () => true,
      words: () => ({ line: LINE, opts: [{ key: 'wait' as const, label: 'Not now' }] }) })
    const first = start()
    first.needs.attached(true)
    expect(first.needs.choice('a1', offer('d'))).toBe('rang')
    first.stop()
    const next = start()
    next.needs.attached(true)
    next.state.now += 60_000
    expect(next.needs.choice('a1', offer('d'))).toBe('same')
    expect(new Set(ats(next.needs))).toEqual(new Set([CLOCK]))
    expect(next.needs.choice('a1', offer('e'))).toBe('rang')
  })

  // A wait's words come from its hook's ask alone, and a stopped turn from the core's word that it stopped, each told
  // once: after a restart the agent reads idle until its next hook, and no stop is told again. The same words or place
  // after a restart can only be a new wait or stop, so it is not given an old one's time.
  it.each<[string, Opens]>([
    ['a wait', (needs) => needs.waits(asks(['a1', 'Run it?']), true, false, LOUD)],
    ['a stopped turn', (needs) => needs.stopped('shell-1', stop())],
  ])('%s made again with the same words after a restart is a row of its own, its time now', (_, open) => {
    const { start } = restarts()
    const first = start()
    open(first.needs)
    expect(ats(first.needs)).toEqual([CLOCK])
    first.flush()
    first.stop()
    const next = start()
    open(next.needs)
    expect(ats(next.needs)).toEqual([CLOCK + HOUR])
  })

  // A dialog's line is fixed, so two dialogs of one agent read the same: a pane's row is told by its request's id, which
  // the core makes of the session and what the pane asks (lib/questionController.ts questionRequestId, dialogRequestId).
  it.each<[string, Opens, Opens]>([
    ['a pane question of another request, in the same words', (needs) => needs.pane('a1', 'q_5a1c0e22', 'Which scope?'),
      (needs) => needs.pane('a1', 'q_0d4f8b37', 'Which scope?')],
    ['a pane dialog of another request, with the same line', (needs) => needs.pane('a1', 'd_7b2e9f01', 'Choose a Claude account', 'dialog'),
      (needs) => needs.pane('a1', 'd_c3a85e14', 'Choose a Claude account', 'dialog')],
    ['a quota stop with another line', (needs) => needs.quota('a1', quota()),
      (needs) => needs.quota('a1', quota('Usage limit reached · Resets 18:00'))],
  ])('%s after a restart is a row of its own, its time now', (_, before, after) => {
    const { start } = restarts()
    const first = start()
    before(first.needs)
    first.stop()
    const next = start()
    after(next.needs)
    expect(ats(next.needs)).toEqual([CLOCK + HOUR])
  })

  // #5520: the row keeps its id, time and ring with the next question's own line.
  it('a queued question that follows its open one in the same turn keeps the first time, by its own request', () => {
    const { start } = restarts()
    const first = start()
    first.needs.pane('a1', 'qu_1b2c3d4e', 'Which file?')
    first.advance(5_000)
    expect(first.needs.pane('a1', 'qu_5f6a7b8c', 'Which scope?', 'question', { follows: true })).toBe('kept')
    first.stop()
    const older = start()
    older.needs.pane('a1', 'qu_1b2c3d4e', 'Which file?')
    expect(older.row().at).toBe(CLOCK + HOUR)
    const newest = start()
    newest.needs.pane('a1', 'qu_5f6a7b8c', 'Which scope?')
    expect(newest.row().at).toBe(CLOCK)
  })

  it.each<[string, Opens, Opens, string]>([
    ['a pane question closed', (needs) => needs.pane('a1', 'q_5a1c0e22', 'Which scope?'), (needs) => needs.paneClosed('a1', 'q_5a1c0e22'), 'q:a1'],
    ['a pane dialog closed with its agent', (needs) => needs.pane('a1', 'd_7b2e9f01', 'Choose a Claude account', 'dialog'),
      (needs) => needs.paneClosed('a1'), 'q:a1'],
    ['a quota stop closed', (needs) => needs.quota('a1', quota()), (needs) => { needs.quotaClosed('a1') }, 'u:a1'],
    ['a quota stop cleared from a dial', (needs) => needs.quota('a1', quota()),
      (needs) => { needs.ignore(needs.rows()[0].id, 'pane') }, 'u:a1'],
  ])('%s leaves the file, and is a row of its own after a restart', (_, open, close, key) => {
    const { start, keys } = restarts()
    const first = start()
    open(first.needs)
    first.flush()
    expect(keys()).toEqual([key])
    close(first.needs)
    expect(first.needs.rows()).toEqual([])
    first.flush()
    expect(keys()).toEqual([])
    first.stop()
    const next = start()
    open(next.needs)
    expect(ats(next.needs)).toEqual([CLOCK + HOUR])
  })

  it('the close of an older request, or of an older quota row, leaves the open row in the file', () => {
    const { start, keys } = restarts()
    const first = start()
    first.needs.pane('a1', 'q_5a1c0e22', 'Which scope?')
    first.needs.quota('a2', quota())
    first.flush()
    first.needs.paneClosed('a1', 'q_0d4f8b37')
    first.needs.quotaClosed('a2', 'u00000000')
    first.stop()
    expect(keys()).toEqual(['q:a1', 'u:a2'])
  })

  it('the file holds none of what the rows say, nor a request\'s id, and no wait or stopped turn', () => {
    const { start, text, keys } = restarts()
    const first = start()
    first.needs.waits(asks(['a1', 'Run the staging tests on the VPN?']), true, false, LOUD)
    first.needs.pane('a2', 'q_5a1c0e22', 'Which scope of the billing service?')
    first.needs.pane('a3', 'd_7b2e9f01', 'Choose a Claude account', 'dialog')
    first.needs.quota('a4', quota())
    first.needs.stopped('shell-1', stop())
    first.flush()
    expect(keys()).toEqual(['q:a2', 'q:a3', 'u:a4'])
    for (const said of ['VPN', 'staging', 'billing', 'q_5a1c0e22', '5a1c0e22', 'd_7b2e9f01', 'Claude account', 'Usage limit', 'Stopped']) {
      expect(text()).not.toContain(said)
    }
  })
})

// A card whose session is gone is left out of the rows alone: not closed, as its agent may be listed again (#4829).
describe('a card whose agent is not listed', () => {
  it('leaves the rows, and comes back as it was', () => {
    const { needs, state, wait, advance } = desk([card()])
    needs.attached(true)
    wait('Run it?')
    needs.pane('a1', 'req-1', 'Which scope?')
    const first = needs.rows().find(({ kind }) => kind === 'card')
    advance(5_000)
    state.unlisted.add('a1')
    expect(needs.rows().map(({ kind, agentId }) => [kind, agentId])).toEqual([['wait', 'a1'], ['pane', 'a1']])
    advance(5_000)
    state.unlisted.delete('a1')
    // Its id, its age and its ring as they were.
    expect(first).toMatchObject({ id: '0a1b2c3d', at: CLOCK, newAt: 1_000 })
    expect(needs.rows().find(({ kind }) => kind === 'card')).toEqual(first)
  })

  it('neither rings nor takes the screen when back on the list, on a dial that rang it', () => {
    const { needs, state } = desk([card()])
    const { frame } = dial()
    expect(frame(needs.rows())?.items).toMatchObject([{ id: '0a1b2c3d', ring: true, take: true }])
    state.unlisted.add('a1')
    expect(frame(needs.rows(), 61_000)?.items).toEqual([])
    state.unlisted.delete('a1')
    const [item] = frame(needs.rows(), 62_000)!.items
    expect(item).toMatchObject({ id: '0a1b2c3d' })
    expect(item).not.toHaveProperty('ring')
    expect(item).not.toHaveProperty('take')
  })
})

describe("a dial's frame", () => {
  it('is the whole list, one row of each kind', () => {
    const { frame } = dial()
    expect(frame([
      row(),
      row({ id: 'w00000001', agentId: 'a2', engine: 'codex', text: 'Run it?', at: CLOCK + 1_000, kind: 'wait', act: '', where: 'Ghostty', takes: false }),
      row({ id: 'q0011aabb', agentId: 'a3', text: 'Which scope?', at: CLOCK + 2_000, kind: 'pane', act: '', where: 'Harness', newAt: undefined }),
    ])).toStrictEqual({
      t: 'needs', total: 3, items: [
        { id: 'q0011aabb', agentId: 'a3', name: 'Agent a3', machine: 'Mac', engine: 'claude', text: 'Which scope?', ageS: 58, kind: 'pane', act: '', where: 'Harness' },
        { id: 'w00000001', agentId: 'a2', name: 'Agent a2', machine: 'Mac', engine: 'codex', text: 'Run it?', ageS: 59, kind: 'wait', act: '', where: 'Ghostty', ring: true },
        { id: '0a1b2c3d', agentId: 'a1', name: 'Agent a1', machine: 'Mac', engine: 'claude', text: 'Waiting · Merge it?', ageS: 60, kind: 'card', act: 'v', where: 'Orca', ring: true, take: true },
      ],
    })
  })

  it('is empty once the last row went', () => {
    const { frame } = dial()
    frame([row()])
    expect(frame([])).toStrictEqual({ t: 'needs', total: 0, items: [] })
  })

  it.each([[-5_000, 0], [0, 0], [999, 0], [1_000, 1], [86_400_000, 86_400], [90_000_000, 86_400]])(
    'says a row of %d ms is %d s old', (ms, age) => {
      expect(dial().items([row()], ms)?.[0].ageS).toBe(age)
    })

  // A dial that says needsAge draws an age past a day (#5735): it is told the real one, up to 99 days.
  const DAY_MS = 86_400_000
  it.each([[25, 2_160_000], [50, 4_320_000], [99, 8_553_600], [100, 8_553_600], [400, 8_553_600]])(
    'says a row of %d days is %d s old to a dial that says needsAge', (days, age) => {
      expect(dial(0, false, true).items([row()], days * DAY_MS)?.[0].ageS).toBe(age)
    })

  it.each([25, 50, 100])('says a row of %d days is a day old to a dial that does not say needsAge', (days) => {
    expect(dial().items([row()], days * DAY_MS)?.[0].ageS).toBe(86_400)
  })

  it('says the same ages to a dial that says needsAge under a day', () => {
    for (const ms of [-5_000, 999, 1_000, 86_400_000]) {
      expect(dial(0, false, true).items([row()], ms)?.[0].ageS).toBe(dial().items([row()], ms)?.[0].ageS)
    }
  })

  it('is not sent again when nothing but the ages and the ring changed', () => {
    const { frame } = dial()
    expect(frame([row()])).toBeDefined()
    expect(frame([row()], 61_000)).toBeUndefined()
    expect(frame([row()], 3_600_000)).toBeUndefined()
  })

  it.each<[string, Partial<NeedRow>]>([
    ['its words', { text: 'Waiting · Merge what?' }], ['its button', { act: '' }], ['its take', { takes: false }],
    ['its place', { where: 'Ghostty' }], ['its ring', { newAt: 2_000 }],
  ])('is sent again for %s', (_, over) => {
    const { frame } = dial()
    frame([row()])
    expect(frame([row(over)])).toBeDefined()
  })

  it('is sent again for a name, and not for a row past the eight, which the dial was never told of', () => {
    const { frame } = dial()
    const nine = Array.from({ length: 9 }, (_, n) => nth(n))
    frame(nine)
    expect(frame(nine.slice(1))).toBeUndefined()
    expect(frame(nine.slice(1), 60_000, false, () => ({ name: 'Another', machine: 'Mac' }))).toBeDefined()
  })

  it('is sent unchanged when it is always to be, with no second ring', () => {
    const { frame } = dial()
    frame([row()])
    const again = frame([row()], 61_000, true)
    expect(again?.items).toMatchObject([{ id: '0a1b2c3d', take: true, ageS: 61 }])
    expect(again?.items[0]).not.toHaveProperty('ring')
  })

  // One agent's many cards must not hide another agent's only one (#4830).
  it("ten cards of one agent and one of another: the other's row and the first agent's seven newest", () => {
    const other = row({ id: 'b0000000', agentId: 'a2', at: CLOCK, newAt: undefined })
    const ten = Array.from({ length: 10 }, (_, n) => nth(n + 1, { newAt: undefined }))
    const frame = dial().frame([other, ...ten])
    expect(frame?.total).toBe(8)
    expect((frame?.items as Item[]).map(({ id }) => id)).toEqual([...Array.from({ length: 7 }, (_, n) => nth(10 - n).id), other.id])
  })

  it('a ringing row older than the eight newest is held', () => {
    const rings = nth(0, { newAt: 60_000 })
    const other = row({ id: 'b0000000', agentId: 'a2', at: CLOCK + 500, newAt: undefined })
    const nine = Array.from({ length: 9 }, (_, n) => nth(n + 1, { newAt: undefined }))
    expect(dial(50_000).marks([rings, other, ...nine]))
      .toEqual([...Array.from({ length: 6 }, (_, n) => nth(9 - n).id), other.id, `${rings.id} r t`])
  })

  it('nine agents with one row each: the eight newest agents', () => {
    const nine = Array.from({ length: 9 }, (_, n) => nth(n, { agentId: `a${n}`, newAt: undefined }))
    expect(dial().items(nine)?.map(({ id }) => id)).toEqual(Array.from({ length: 8 }, (_, n) => nine[8 - n].id))
  })

  it('more than eight ringing rows: the eight newest of them', () => {
    const ten = Array.from({ length: 10 }, (_, n) => nth(n))
    const other = row({ id: 'b0000000', agentId: 'a2', at: CLOCK + 20_000, newAt: undefined })
    const frame = dial().frame([...ten, other])
    expect(frame?.total).toBe(8)
    expect((frame?.items as Item[]).map(({ id }) => id)).toEqual(Array.from({ length: 8 }, (_, n) => nth(9 - n).id))
  })
})

// What a dial's needs.text asks are answered from: the cards of the last frame it was sent.
describe("the texts of a dial's cards", () => {
  const WHOLE = 'Waiting · Merge it? It holds the release notes and both fixes · Suggest: merge'

  it("a dial's frame keeps its cards' texts", () => {
    const { of, frame } = dial()
    const nine = Array.from({ length: 9 }, (_, n) => nth(n))
    nine[2] = nth(2, { full: WHOLE })
    nine[3] = nth(3, { kind: 'wait', act: '', text: 'Run it?' })
    nine[4] = nth(4, { kind: 'pane', act: '', text: 'Which scope?' })
    expect(frame(nine)?.items.map((item) => (item as Item).id)).toEqual(nine.slice(1).map(({ id }) => id).reverse())
    expect(of.text(nth(2).id)).toBe(WHOLE)
    expect(of.text(nth(1).id)).toBe('Waiting · Merge it?')
    // A wait's, a pane's, the ninth row's that the frame did not hold, and one no row has.
    for (const id of [nth(3).id, nth(4).id, nth(0).id, 'ffffffff']) expect(of.text(id)).toBeUndefined()
  })

  it("a dial's frame keeps a card's whole text cleaned as its line, half an emoji as ?", () => {
    const { of, frame } = dial()
    frame([row({ full: `  one\n \ud83d two ${'x'.repeat(1_000)}` })])
    expect(of.text(row().id)).toBe(`one ? two ${'x'.repeat(946)}`)
  })

  it("a frame not sent keeps the last one's", () => {
    const { of, frame } = dial()
    frame([row({ full: WHOLE })])
    expect(frame([row({ full: `${WHOLE}, now` })], 61_000)).toBeUndefined()
    expect(of.text(row().id)).toBe(WHOLE)
    expect(frame([nth(1)], 62_000)).toBeDefined()
    expect([of.text(row().id), of.text(nth(1).id)]).toEqual([undefined, 'Waiting · Merge it?'])
  })

  it('a greeting empties them', () => {
    const { of, frame, greeted } = dial()
    frame([row({ full: WHOLE })])
    greeted(70_000)
    expect(of.text(row().id)).toBeUndefined()
  })
})

describe("the kinds of a dial's rows", () => {
  it("are each row's of the last frame sent, and none of a row it did not hold", () => {
    const { of, frame } = dial()
    const nine = Array.from({ length: 9 }, (_, n) => nth(n))
    nine[3] = nth(3, { kind: 'wait', act: '', text: 'Run it?' })
    nine[4] = nth(4, { kind: 'pane', act: '', text: 'Which scope?' })
    frame(nine)
    expect([nth(2), nth(3), nth(4), nth(0)].map(({ id }) => of.kind(id))).toEqual(['card', 'wait', 'pane', undefined])
    expect(of.kind('ffffffff')).toBeUndefined()
  })

  it('are the next frame sent', () => {
    const { of, frame } = dial()
    frame([nth(1), nth(2, { kind: 'wait', act: '' })])
    frame([nth(1)], 62_000)
    expect([of.kind(nth(1).id), of.kind(nth(2).id)]).toEqual(['card', undefined])
  })

  it('a greeting empties them', () => {
    const { of, frame, greeted } = dial()
    frame([row({ kind: 'wait', act: '' })])
    greeted(70_000)
    expect(of.kind(row().id)).toBeUndefined()
  })
})

// The Pro draws where a row is only on one with no button, so on one with choices its header says which computer (#5661).
describe('a row with choices of another computer', () => {
  const opts = [{ key: 'stop', label: 'Switch to Work' }, { key: 'wait', label: 'Not now' }] as const
  const there: NeedRow = { id: 'r00000001', theirs: 'q00000001', agentId: 'a1', engine: 'claude', text: 'Personal hit its limit', at: CLOCK, kind: 'pane', remote: 'menu',
    act: 'm', opts, pick: true, where: 'Studio', takes: true }
  const named = (row: NeedRow, name: string, machine: string, picks = true) =>
    (dial(0, picks).frame([row], 60_000, true, () => ({ name, machine }))!.items[0] as { name: string }).name

  it.each<[string, string, string, string]>([
    ['whole', 'Login fix', 'Mac Studio', 'Login fix · Mac Studio'],
    ['its agent\'s name cut, and the computer\'s not', 'Fix the login page', 'Mac Studio', 'Fix the l… · Mac Studio'],
    ['cut at a space', 'Login and sign up', 'MacBook Pro', 'Login an… · MacBook Pro'],
    ['a few letters of its agent\'s name left by a long one', 'Fix the login page', 'A very long name of a computer', 'Fix t… · A very long name of a compu'],
    ['no computer where none is known', 'Fix the login page', '', 'Fix the login page'],
    ['no name where the dial is to find its own', '', 'Mac Studio', ''],
  ])('says it after its agent\'s name: %s', (_, name, machine, said) => {
    const got = named(there, name, machine)
    expect(got).toBe(said)
    expect(Buffer.byteLength(got)).toBeLessThanOrEqual(39)
  })

  it.each<[string, Partial<NeedRow>, boolean]>([
    ['of this computer', { remote: undefined, theirs: undefined }, true],
    ['with no choices', { act: '', opts: undefined, pick: undefined }, true],
    ['on a dial that picks none', { act: '', opts: undefined, pick: false }, false],
  ])('a row %s has its agent\'s name alone', (_, over, picks) => {
    expect(named({ ...there, ...over }, 'Login fix', 'Mac Studio', picks)).toBe('Login fix')
  })
})

describe('what rings and may take the screen on a dial', () => {
  it('rings a row once each time it became new', () => {
    const { marks } = dial()
    expect(marks([row()])).toEqual(['0a1b2c3d r t'])
    expect(marks([row({ text: 'Other words' })])).toEqual(['0a1b2c3d t'])
    expect(marks([row({ text: 'Other words', newAt: 2_000 })])).toEqual(['0a1b2c3d r t'])
    expect(marks([row({ newAt: 2_000 })])).toEqual(['0a1b2c3d t'])
  })

  it('rings a proceeding row, which takes no screen', () => {
    expect(dial().marks([row({ takes: false })])).toEqual(['0a1b2c3d r'])
  })

  // A card rings whoever is with its agent (docs/plans/2026-12-07-dial-notice-always-rings-design.md), and the frame gains no
  // field for it (D1).
  it.each<[string, Partial<NeedCard>, object]>([
    ['a waiting card', {}, { ring: true, take: true }], ['a plain card', { kind: 'plain' }, { ring: true, take: true }],
    ['a proceeding card', { kind: 'proceeding' }, { ring: true }],
  ])('gives %s a ring, and a take but for a proceeding card', (_, over, marked) => {
    const { needs } = desk([card(over)])
    const [item] = dial().items(needs.rows())!
    const { ring: _ring, take: _take, ...rest } = item
    expect(item).toStrictEqual({ ...rest, ...marked })
    expect(Object.keys(rest).sort()).toEqual(['act', 'ageS', 'agentId', 'engine', 'id', 'kind', 'machine', 'name', 'text', 'where'])
  })

  it('does neither for a row that is not new', () => {
    expect(dial().marks([row({ newAt: undefined })])).toEqual(['0a1b2c3d'])
  })

  it('does neither for one that rang before the greeting (P8), and both for one that rang as it was answered', () => {
    expect(dial(1_001).marks([row()])).toEqual(['0a1b2c3d'])
    expect(dial(1_000).marks([row()])).toEqual(['0a1b2c3d r t'])
  })

  it('does neither on a dial that was never greeted', () => {
    const of = new NeedsDial()
    expect(of.frame([row()], who, 60_000, CLOCK)?.items[0]).not.toHaveProperty('ring')
    expect(of.frame([row()], who, 60_000, CLOCK, true)?.items[0]).not.toHaveProperty('take')
  })

  it('withdraws the take while its row takes none, and gives it back', () => {
    const { marks } = dial()
    marks([row()])
    expect(marks([row({ takes: false })])).toEqual(['0a1b2c3d'])
    expect(marks([row()])).toEqual(['0a1b2c3d t'])
  })

  it('gives a take late to a row that took none when it rang', () => {
    const { marks } = dial()
    expect(marks([row({ takes: false })])).toEqual(['0a1b2c3d r'])
    expect(marks([row()])).toEqual(['0a1b2c3d t'])
  })

  it('says everything again to a dial greeted again, without ring or take', () => {
    const { marks, greeted } = dial()
    marks([row()])
    greeted(70_000)
    expect(marks([row()])).toEqual(['0a1b2c3d'])
    expect(marks([row(), nth(2, { newAt: 70_000 })])).toEqual(['00000002 r t', '0a1b2c3d'])
  })

  it('says a list again that is as it was to a dial greeted again', () => {
    const { marks, greeted } = dial()
    marks([row({ newAt: undefined })])
    greeted(70_000)
    expect(marks([row({ newAt: undefined })])).toEqual(['0a1b2c3d'])
  })

  it('rings and opens nothing twice when it is greeted again in the same millisecond', () => {
    const { marks, greeted } = dial()
    marks([row()])
    greeted(1_000)
    expect(marks([row()])).toEqual(['0a1b2c3d'])
  })

  it('never takes the screen again with a row that left after its take was said, until it is new again', () => {
    const { marks } = dial()
    marks([row()])
    marks([])
    expect(marks([row()])).toEqual(['0a1b2c3d'])
    expect(marks([row({ newAt: 2_000 })])).toEqual(['0a1b2c3d r t'])
    marks([])
    expect(marks([row({ newAt: 2_000 })])).toEqual(['0a1b2c3d'])
  })

  // Its id is of its request, and a pane's is of the dialog's words.
  it('takes the screen again with the same dialog asked again in a pane', () => {
    const { needs, advance } = desk()
    needs.attached(true)
    advance(5_000)
    const { marks } = dial()
    needs.pane('a1', 'req-1', 'Run the tests?')
    const [first] = marks(needs.rows())!
    expect(first).toMatch(/^q[0-9a-f]{8} r t$/)
    needs.paneClosed('a1', 'req-1')
    marks(needs.rows())
    advance(1_000)
    needs.pane('a1', 'req-1', 'Run the tests?')
    expect(marks(needs.rows())).toEqual([first])
  })

  it('nor with one whose take was withdrawn before it left', () => {
    const { marks } = dial()
    marks([row()])
    marks([row({ takes: false })])
    marks([])
    expect(marks([row()])).toEqual(['0a1b2c3d'])
  })

  // The person may have opened it from the bell and set it aside meanwhile: it never comes back by itself (Diego, 2026-11-30).
  it('nor with one that left before a take was said, as a tab covers it', () => {
    const { marks } = dial()
    marks([row({ takes: false })])
    marks([])
    expect(marks([row()])).toEqual(['0a1b2c3d'])
    expect(marks([row({ newAt: 2_000 })])).toEqual(['0a1b2c3d r t'])
  })

  it('may with one made new after it left', () => {
    const { marks } = dial()
    marks([row({ newAt: undefined, takes: false })])
    marks([])
    expect(marks([row({ newAt: 2_000 })])).toEqual(['0a1b2c3d r t'])
  })

  // dial-rang.json says this dial rang its request before the devices restarted: as a row the dial forgot as it went.
  it('neither rings nor takes the screen with a row it rang before a restart (#6157), until it is new again', () => {
    const { of, marks } = dial()
    of.rangBefore('0a1b2c3d', 1_000)
    expect(marks([row()])).toEqual(['0a1b2c3d'])
    expect(marks([row({ text: 'Other words' })])).toEqual(['0a1b2c3d'])
    expect(marks([row({ text: 'Other words', newAt: 2_000 })])).toEqual(['0a1b2c3d r t'])
  })

  it('lets none of them go for rows it rang and opened nothing for', () => {
    const { marks } = dial()
    marks([row()])
    for (let n = 1; n <= 64; n++) marks([nth(n, { newAt: undefined })])
    expect(marks([row()])).toEqual(['0a1b2c3d'])
  })

  it('keeps 64 of those that left, and those on the list apart from them', () => {
    const { marks } = dial()
    const here = nth(0)
    marks([here])
    for (let n = 1; n <= 64; n++) marks([here, nth(n)], 200_000 + n)
    expect(marks([here])).toEqual(['00000000 t'])
    // The one on the list is one of the 64: the first that left was let go for it, the second is kept.
    expect(marks([here, nth(2)])).toEqual(['00000002', '00000000 t'])
    expect(marks([here, nth(1)])).toEqual(['00000001 r t', '00000000 t'])
  })
})

describe('the eight a frame holds', () => {
  const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => nth(from + n).id)
  const nine = (over: Partial<NeedRow> = {}) => Array.from({ length: 9 }, (_, n) => nth(n, over))

  it('hold the row that rings, however old, and keep it', () => {
    const { items, marks } = dial(50_000)
    const old = nine({ newAt: undefined })
    expect(items(old)?.map(({ id }) => id)).toEqual(ids(1, 8).reverse())
    // Another question of its agent closed: the oldest card, held back behind it, is made new now.
    old[0] = nth(0, { newAt: 60_000 })
    expect(marks(old)).toEqual([...ids(2, 8).reverse(), `${nth(0).id} r t`])
    expect(marks(old, 61_000)).toBeUndefined()
  })

  it('hold the row that rings though it became new before the eight others came', () => {
    const { marks } = dial(0)
    expect(marks([nth(0), ...nine({ newAt: undefined }).slice(1)])?.at(-1)).toBe(`${nth(0).id} r t`)
  })

  it('do not open a row again that a ninth pushed out', () => {
    const { marks } = dial()
    const rows = nine()
    marks(rows.slice(0, 8), 9_000)
    expect(marks(rows, 10_000)?.map((mark) => mark.slice(0, 8))).toEqual(ids(1, 8).reverse())
    expect(marks(rows.slice(0, 8), 11_000)?.slice(-2)).toEqual([`${nth(1).id} t`, nth(0).id])
  })

  it('ring a row later that the eight did not hold, and rang nothing for then', () => {
    const { marks } = dial()
    const rows = nine()
    marks(rows)
    expect(marks(rows.slice(0, 8))?.at(-1)).toBe(`${nth(0).id} r t`)
  })

  // The bell opens the first, and its pages run from it: the newest first (Diego, 2026-12-03).
  it('are sent newest first', () => {
    expect(dial().items([nth(1), nth(2)])?.map(({ id }) => id)).toEqual([nth(2).id, nth(1).id])
  })

  it('are the eight newest of ten, newest first, and the total is those eight', () => {
    const ten = Array.from({ length: 10 }, (_, n) => nth(n + 1, { newAt: undefined }))
    const frame = dial().frame(ten)
    expect(frame?.total).toBe(8)
    expect((frame?.items as Item[]).map(({ id }) => id)).toEqual(ids(3, 10).reverse())
  })

  it('place the old row that rings by when it is from, after the newer ones', () => {
    const ten = Array.from({ length: 10 }, (_, n) => nth(n + 1, { newAt: undefined }))
    ten[0] = nth(1, { newAt: 60_000 })
    expect(dial(50_000).marks(ten)).toEqual([...ids(4, 10).reverse(), `${nth(1).id} r t`])
  })

  // A counter's total is what a swipe reaches (#5826: the Pro drew 8/50).
  it.each([[false, 8], [true, 20]])('of fifty, needsRows %s: the %d newest and that total', (rows20, held) => {
    const frame = dial(0, false, false, rows20).frame(Array.from({ length: 50 }, (_, n) => nth(n, { newAt: undefined })))
    expect(frame?.total).toBe(held)
    expect((frame?.items as Item[]).map(({ id }) => id)).toEqual(ids(50 - held, 49).reverse())
  })
})

describe('the twenty newest the dials are shown (#5826)', () => {
  const cards = (from: number, to: number): NeedCard[] => Array.from({ length: to - from + 1 }, (_, n) =>
    card({ id: String(from + n).padStart(8, '0'), at: CLOCK + from + n, newAt: undefined }))
  const id = (n: number) => String(n).padStart(8, '0')

  it('drop the oldest past twenty, and touch nothing of theirs', () => {
    const { needs, state } = desk(cards(1, 25))
    expect(needs.shownRows().map((row) => row.id)).toEqual(cards(6, 25).map((each) => each.id))
    // Still open where they were asked, and told to the account's other computers.
    expect(state.cards).toHaveLength(25)
    expect(needs.rows(true)).toHaveLength(25)
  })

  it('never bring a dropped one back as others go', () => {
    const { needs, state } = desk(cards(1, 25))
    needs.shownRows()
    state.cards = cards(1, 15)
    expect(needs.shownRows().map((row) => row.id)).toEqual(cards(6, 15).map((each) => each.id))
    state.cards = cards(1, 5)
    expect(needs.shownRows()).toEqual([])
  })

  it('keep one dropped while it is off every list', () => {
    const { needs, state } = desk(cards(1, 21))
    needs.shownRows()
    state.unlisted.add('a1')
    expect(needs.shownRows()).toEqual([])
    state.unlisted.delete('a1')
    state.cards = cards(1, 3)
    expect(needs.shownRows().map((row) => row.id)).toEqual([id(2), id(3)])
  })

  it('show a dropped one again once it is new again', () => {
    const { needs, state, advance } = desk(cards(1, 21))
    expect(needs.shownRows().map((row) => row.id)).not.toContain(id(1))
    advance(60_000)
    state.cards = [card({ id: id(1), at: CLOCK + 1, newAt: state.now }), ...cards(2, 21)]
    const shown = needs.shownRows().map((row) => row.id)
    expect(shown).toContain(id(1))
    expect(shown).not.toContain(id(2))
    expect(shown).toHaveLength(20)
  })

  // The next prompt of a wait, and the next queued question, take the row in place: its id, its time and its ring stay.
  it.each(['wait', 'question'] as const)('show a dropped %s again once its agent asks the next one in its place, quiet', (kind) => {
    const { needs, state, advance, wait } = desk()
    if (kind === 'wait') wait('Run it?')
    else needs.pane('a1', 'req-1', 'Which scope?')
    const [first] = needs.shownRows()
    advance(60_000)
    state.cards = cards(1, 20)
    expect(needs.shownRows().map((row) => row.id)).not.toContain(first!.id)
    // The same one told again is still the dropped one.
    if (kind === 'wait') wait('Run it?')
    expect(needs.shownRows()).toHaveLength(20)
    advance(60_000)
    if (kind === 'wait') wait('Run it?', true, 2)
    else needs.pane('a1', 'req-2', 'And which name?', 'question', { follows: true })
    // The oldest card makes room for it.
    const shown = needs.shownRows()
    expect(shown.map((row) => row.id)).not.toContain(id(1))
    expect(shown.find((row) => row.id === first!.id)).toMatchObject({ at: first!.at, newAt: first!.newAt })
    expect(shown).toHaveLength(20)
  })

  // Another computer's row says only its new words (#5683).
  it('show a dropped row of another computer again once it says something else', () => {
    const { needs, state } = desk(cards(1, 20))
    const theirs = (line: string): RemoteRowNeed => ({ machine: 'Mini', row: {
      row: 'r00000001', id: 'q0000001', kind: 'question', agentId: 'b1', agent: { name: 'B' }, line, at: CLOCK - 60_000, act: '',
    } as unknown as RemoteRowNeed['row'] })
    state.remoteRows = [theirs('Which scope?')]
    expect(needs.shownRows().map((row) => row.id)).not.toContain('r00000001')
    state.cards = cards(1, 5)
    expect(needs.shownRows().map((row) => row.id)).not.toContain('r00000001')
    state.remoteRows = [theirs('And which name?')]
    expect(needs.shownRows().map((row) => row.id)).toContain('r00000001')
  })

  // A menu's row and the quota row it stands for are one need: no dial is shown both (NeedRow.pick).
  it('count a need told two ways once', () => {
    const { needs, state } = desk(cards(1, 19))
    state.clock += 60_000
    const labels = { stop: 'Stop', wait: 'Wait', upgrade: 'Upgrade' }
    needs.quota('a2', { line: 'Usage limit reached', host: 'harness', rings: () => false })
    needs.pane('a2', 'req-1', 'Usage limit reached', 'question', { menu: {
      question: { key: 'q', q: 'q', multi: false, options: Object.values(labels) }, labels, opts: [{ key: 'stop', label: 'Stop' }] } })
    const shown = needs.shownRows()
    expect(shown.filter(({ kind }) => kind === 'card')).toHaveLength(19)
    expect(shown.filter(({ pick }) => pick !== undefined)).toHaveLength(2)
  })
})

describe('the frames of a list (#5826)', () => {
  const list = (length: number) => dial(0, false, false, true).frame(Array.from({ length }, (_, n) => nth(n)))!

  it.each([0, 1, 8])('one, as before, of %d rows', (length) => {
    const frame = list(length)
    expect(needsFrames(frame, 7)).toStrictEqual([frame])
  })

  it('three of twenty rows: eight at a time, each naming its list and place, all but the last with more to come', () => {
    const frame = list(20)
    const parts = needsFrames(frame, 7)
    expect(parts.map(({ items, ...rest }) => ({ ...rest, items: items.length }))).toStrictEqual([
      { t: 'needs', total: 20, list: 7, offset: 0, more: true, items: 8 },
      { t: 'needs', total: 20, list: 7, offset: 8, more: true, items: 8 },
      { t: 'needs', total: 20, list: 7, offset: 16, items: 4 },
    ])
    expect(parts.flatMap(({ items }) => items)).toStrictEqual(frame.items)
  })

  it('each within the cap with every field as wide as it can be', () => {
    const frame = dial(0, false, true, true).frame(Array.from({ length: 20 }, (_, n) => row({
      id: `${String(n).padStart(2, '0')}${'"'.repeat(13)}`, agentId: '"'.repeat(47), engine: '"'.repeat(11), text: '"'.repeat(239),
      where: '"'.repeat(23), act: 'vc', at: 0, newAt: 999_999_999_999,
    })), 60_000, false, () => ({ name: '"'.repeat(39), machine: '"'.repeat(39) }))!
    expect(frame.items).toHaveLength(20)
    for (const part of needsFrames(frame, 999)) expect(Buffer.byteLength(JSON.stringify(part))).toBeLessThanOrEqual(7_936)
  })
})

describe("a frame's bytes", () => {
  /** Eight rows with every field as wide as it can be, in a frame; [ages], to a dial that says needsAge (#5735), whose
   *  ages are as wide as they can be too. */
  const widest = (over: Partial<NeedRow> = {}, ages = false) => dial(0, false, ages).frame(Array.from({ length: 8 }, (_, n) => row({
    id: `${n}${'"'.repeat(14)}`, agentId: '"'.repeat(47), engine: '"'.repeat(11), text: '"'.repeat(239), where: '"'.repeat(23), act: 'vc', at: 0,
    newAt: 999_999_999_999, ...over,
  })), 60_000, false, () => ({ name: '"'.repeat(39), machine: '"'.repeat(39) }))

  it.each([[false, 86_400], [true, 8_553_600]])(
    'are within the cap with every field as wide as it can be, so no row is left out (needsAge %s)', (ages, ageS) => {
      const frame = widest({}, ages)
      expect(frame?.items).toHaveLength(8)
      expect(frame?.items).toMatchObject(Array(8).fill({
        ageS, text: '"'.repeat(239), ring: true, take: true,
      }))
      for (const item of frame!.items) expect(item).not.toHaveProperty('once')
      expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(7_936)
    })

  // A menu row's text is the daemon's own line, so its choices, the daemon's own words too, fit in what its text leaves
  // (#5326): eight menu rows with every other field at its widest stay within the cap.
  it.each([false, true])('are within the cap with eight usage-limit menus (needsAge %s)', (ages) => {
    const opts = [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue at Dec 17 12:50 pm' },
      { key: 'upgrade', label: 'Upgrade' }] as const
    const frame = widest({ act: 'm', text: 'Not sent: the menu closed on your computer.', opts: [...opts] }, ages)
    expect(frame?.items).toHaveLength(8)
    expect(frame?.items).toMatchObject(Array(8).fill({ act: 'm', opts }))
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(Buffer.byteLength(JSON.stringify(widest({}, ages))))
  })

  // The whole text stays in the daemon: a dial asks for it by needs.text (PM, 2026-12-02).
  it("are the same, byte for byte, with every card's whole text at its widest, and say none of it", () => {
    const frame = widest({ full: '"'.repeat(956) })
    expect(JSON.stringify(frame)).toBe(JSON.stringify(widest()))
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(7_936)
    for (const item of frame!.items) expect(item).not.toHaveProperty('full')
  })

  it.each<[string, Partial<NeedRow>]>([
    ['no id', { id: '' }], ['an id of 16 bytes', { id: 'x'.repeat(16) }], ['an id of letters past 15 bytes', { id: 'ế'.repeat(6) }],
    ['no agent', { agentId: '' }], ['an agent id of 48 bytes', { agentId: 'x'.repeat(48) }],
    ['an agent id with half an emoji', { agentId: 'a\ud83d' }], ['an agent id with a control letter', { agentId: 'a\u0007' }],
    ['an id with a control letter', { id: 'a\n' }], ['no words', { text: '' }],
  ])('leave out a row the dial would refuse: %s', (_, over) => {
    expect(dial().frame([row(over), nth(1)])).toMatchObject({ total: 1, items: [{ id: nth(1).id }] })
  })

  it('keep an id of 15 bytes and an agent id of 47', () => {
    expect(dial().frame([row({ id: 'x'.repeat(15), agentId: 'x'.repeat(47) })])?.total).toBe(1)
  })

  it('cut the engine as the dial keeps it', () => {
    expect(dial().items([row({ engine: 'an-engine-too-long' })])?.[0].engine).toBe('an-engine-t')
  })
})
