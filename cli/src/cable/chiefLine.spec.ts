import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentClientError, type Daemon } from '../agentClient/daemon.js'
import { createChiefLine, type ChiefLineDeps } from './chiefLine.js'
import type { QuestionAnswer } from './chiefQuestion.js'
import { REASONS } from './chiefSend.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const AGENT = { id: 'a1', sessionId: 's1', createdAt: 'then', status: 'active' }
type Answers = Record<string, (payload: Record<string, unknown>) => unknown>

interface Row { turn: number; at: number | null; ask: string; answer: string }

/** The other computer, each of its answers [trip] ms away: an agent whose screen shows [screen], and what it was asked. */
function there(over: { agents?: Array<Record<string, unknown>>; stopped?: Array<Record<string, unknown>>; screen?: string; answers?: Answers; trip?: number } = {}) {
  const state = { agents: over.agents ?? [AGENT], stopped: over.stopped ?? [], screen: over.screen ?? 'idle', isComing: false, closed: 0,
    rows: [] as Row[], isIndexed: true, ahead: 0 }
  const asked: string[] = []
  const answers: Answers = {
    agents_watch: () => ({ ok: true }),
    agents_list: ({ includeStopped }) => ({ agents: includeStopped ? [...state.agents, ...state.stopped] : state.agents }),
    agent_close: ({ agentId, mode, sessionId, createdAt }) => {
      expect(mode).toBe('inspect')
      const agent = state.agents.find(({ id }) => id === agentId)
      return agent && sessionId === (agent.sessionId ?? '') && createdAt === agent.createdAt ? { activity: state.screen, ...(state.isComing && { inputUnderWay: true }) } : { error: 'AGENT_CHANGED' }
    },
    session_tail: ({ sessionId, maxChars, beforeTurn }) => {
      expect(sessionId).toBe('s1')
      // As sessionSearch/store.ts pages them: the newest that fit, one at least, the oldest first.
      const before = state.rows.filter(({ turn }) => turn < Number(beforeTurn ?? Infinity)), rows: Row[] = []
      for (const row of [...before].reverse()) {
        if (rows.length && [...rows, row].reduce((size, { ask, answer }) => size + ask.length + answer.length, 0) > Number(maxChars)) break
        rows.unshift(row)
      }
      return state.isIndexed ? { rows, hasMore: rows.length < before.length, now: Date.now() + state.ahead } : { error: 'NOT_INDEXED' }
    },
    ...over.answers,
  }
  const line: Daemon = {
    machineId: 'm2',
    request: (async (type: string, payload: Record<string, unknown> = {}) => {
      asked.push(type)
      const answer = answers[type]!(payload)
      if (over.trip) await new Promise((resolve) => { setTimeout(resolve, over.trip) })
      return await answer
    }) as Daemon['request'],
    close: () => { state.closed++ },
  }
  return { state, asked, line, open: vi.fn(async (_machineId: string) => line) }
}
function lineTo(open: ChiefLineDeps['open'], over: Partial<ChiefLineDeps> = {}) {
  const deps = { open, here: () => 'm1', isOff: () => false, ...over }
  return { line: createChiefLine(deps), deps }
}
const gone = () => new AgentClientError('DISCONNECTED', 'The connection to Harness closed.')

describe('the line to this computer\'s own daemon', () => {
  it('is warmed at most every ten seconds, and closed ten minutes after its last use', async () => {
    const { asked, open, state } = there(), { line } = lineTo(open)
    for (let i = 0; i < 3; i++) { line.warm(); await pass(0) }
    expect(asked).toEqual(['agents_watch', 'agents_list'])
    await pass(10_000)
    line.warm()
    await pass(0)
    expect([open.mock.calls, asked.length]).toEqual([[['m1']], 3])
    await pass(10 * 60_000)
    expect(state.closed).toBe(1)
  })

  it('kept from before, that died since, is opened once more', async () => {
    let isDead = false
    const { open } = there({ answers: { agents_list: () => { if (isDead) { isDead = false; throw gone() } return { agents: [] } } } }), { line } = lineTo(open)
    line.warm()
    await pass(0)
    isDead = true
    expect(await line.say('a1', 'Go on.')).toEqual({ ok: false, reason: REASONS.gone })
    expect(open).toHaveBeenCalledTimes(2)
  })
})

describe('words for one with no pane', () => {
  it.each<[string, Parameters<typeof there>[0], string]>([
    ['stopped', { agents: [], stopped: [AGENT] }, REASONS.stopped],
    ['in no list', { agents: [] }, REASONS.gone],
    ['whose engine is gone', { agents: [{ ...AGENT, status: 'offline' }] }, REASONS.stopped],
    ['there, and not to be typed into', {}, REASONS.refused],
  ])('%s: why not', async (_name, is, reason) => {
    expect(await lineTo(there(is).open).line.say('a1', 'Go on.')).toEqual({ ok: false, reason })
  })

  it('one in its maker\'s cloud answers for itself, and a line that breaks then leaves nobody knowing', async () => {
    const cloud = { id: 'a1', location: 'cloud', status: 'active' }
    const say = (answer: () => unknown) => lineTo(there({ agents: [cloud], answers: { cloud_send: ({ agentId, text }) => { expect([agentId, text]).toEqual(['a1', 'Go on.']); return answer() } } }).open).line.say('a1', 'Go on.')
    expect(await say(() => ({ ok: true }))).toEqual({ ok: true, held: false })
    expect(await say(() => ({ error: 'BUSY', detail: 'It is at work.' }))).toEqual({ ok: false, reason: 'It is at work.' })
    expect(await say(() => { throw gone() })).toEqual({ ok: false, reason: REASONS.unknown, unknown: true })
  })
})

describe('an answer to a question on its screen', () => {
  const GIVEN: QuestionAnswer = { requestId: 'q', answers: { 'Tea?': 'Yes' }, expectedQuestions: [], selectedLabels: { 'Tea?': ['Yes'] }, allowPermissions: false }
  const answer = (said: () => unknown) => lineTo(there({ answers: { question_response: (payload) => { expect(payload).toEqual({ agentId: 'a1', ...GIVEN }); return said() } } }).open).line.answer('a1', GIVEN)
  it('is what the core says became of it, and none where it is open no more', async () => {
    expect(await answer(() => ({ ok: true }))).toEqual({ ok: true, held: false })
    expect(await answer(() => ({ ok: false, error: 'ANSWER_BUSY', detail: 'Try again.' }))).toEqual({ ok: false, reason: 'Try again.' })
    expect(await answer(() => ({ ok: false, error: 'ANSWER_FAILED' }))).toEqual({ ok: false, reason: REASONS.refused })
    expect(await answer(() => ({ ok: false, error: 'STALE_QUESTION' }))).toBeUndefined()
  })
  it('that nobody confirms may have been typed, and is asked once', async () => {
    for (const said of [() => ({}), () => { throw gone() }]) expect(await answer(said)).toEqual({ ok: false, reason: REASONS.unknown, unknown: true })
  })
})

describe('what stands on its screen, where nobody else looks', () => {
  const QUESTION = { requestId: 'q1', questions: [{ key: 'Tea?', q: 'Tea?', options: ['Yes', 'No'] }] }
  it('is told as the line opens, or once the watch finds it, with its words; each line is closed', async () => {
    const { line, state } = there()
    const known = lineTo(async (_id, asked) => { asked?.('a2', { requestId: 'other', questions: [] }); asked?.('a1', { ...QUESTION, permission: {} }); return line }).line
    expect(await known.asked('a1')).toEqual({ ...QUESTION, permission: true })
    let isAsked = false
    const watch: NonNullable<Daemon['watch']> = async (agentIds, heard) => { expect(agentIds).toEqual(['a1']); setTimeout(() => { isAsked = true; heard('a1', { type: 'commander_question', payload: {} }) }, 1_000); return true }
    const found = lineTo(async (_id, asked) => { if (isAsked) asked?.('a1', { ...QUESTION, queued: true }); return { ...line, watch } }).line.asked('a1')
    await pass(1_000)
    expect(await found).toEqual({ ...QUESTION, permission: false, queued: true })
    expect(state.closed).toBe(3)
  })
  it('is waited for three seconds, and a line that does not open costs nothing', async () => {
    for (const open of [there().open, async () => { throw gone() }]) {
      const asked = lineTo(open).line.asked('a1')
      await pass(3_000)
      expect(await asked).toBeUndefined()
    }
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a look at an agent on another computer', () => {
  /** What is said there: [ago] ms before now, by the clock of that computer. */
  const rowsOf = (state: { rows: Row[]; ahead: number }, said: Array<[ago: number | null, ask: string, answer?: string]>) => {
    state.rows = said.map(([ago, ask, answer = 'Done.'], turn) => ({ turn, at: ago === null ? null : Date.now() - ago + state.ahead, ask, answer }))
  }

  it('says what it does and what it was asked since, by this computer\'s clock; nothing it does not have to', async () => {
    const { asked, open, state } = there({ screen: 'working' })
    const { line } = lineTo(open)
    // An hour fast. What a turn goes on with has no prompt.
    state.ahead = 3_600_000
    rowsOf(state, [[60_000, 'Yes.'], [9_000, 'Yes.'], [4_000, ''], [2_000, 'Go on.']])
    const since = Date.now() - 10_000
    expect(await line.look('m2', 'a1', since)).toEqual({ state: 'working', asked: [{ ask: 'Yes.', at: Date.now() - 9_000 }, { ask: 'Go on.', at: Date.now() - 2_000 }] })
    asked.length = 0
    state.screen = 'idle'
    expect((await line.look('m2', 'a1', since))!.state).toBe('rests')
    expect(asked).toEqual(['agent_close', 'session_tail'])
    for (const [screen, is] of [['needs_input', 'waits'], ['draft', 'draft'], ['unknown', 'working']]) {
      state.screen = screen!
      expect((await line.look('m2', 'a1', since))!.state).toBe(is)
    }
  })

  it('says that words are on their way to it, which its screen does not show yet', async () => {
    const { open, state } = there()
    const { line } = lineTo(open)
    state.isComing = true
    expect(await line.look('m2', 'a1', Date.now())).toEqual({ state: 'rests', coming: true, asked: [], isPart: true })
    state.isComing = false
    expect(await line.look('m2', 'a1', Date.now())).toEqual({ state: 'rests', asked: [], isPart: true })
  })

  it('reads back to the time the words were sent, a page at a time, and no further than it may', async () => {
    const { asked, open, state } = there()
    const { line } = lineTo(open)
    const long = 'x'.repeat(3_000)
    rowsOf(state, [[90_000, 'Before.', long], [50_000, 'First.', long], ...Array.from({ length: 30 }, (_, i): [number, string, string] => [40_000 - i * 1_000, '', long])])
    expect((await line.look('m2', 'a1', Date.now() - 60_000))!.asked!.map(({ ask }) => ask)).toEqual(['First.'])
    expect(asked.filter((type) => type === 'session_tail')).toHaveLength(3)
    asked.length = 0
    rowsOf(state, Array.from({ length: 400 }, () => [1_000, '', long]))
    // It did not come to where they were sent: what isn't in it may be before that.
    expect(await line.look('m2', 'a1', Date.now() - 60_000)).toMatchObject({ asked: [], isPart: true })
    expect(asked.filter((type) => type === 'session_tail')).toHaveLength(8)
  })

  it('gives a prompt with no time as one, and nothing of a conversation its computer cannot say', async () => {
    const { open, state } = there()
    const { line } = lineTo(open)
    rowsOf(state, [[null, 'Yes.']])
    expect(await line.look('m2', 'a1', Date.now())).toEqual({ state: 'rests', asked: [{ ask: 'Yes.' }], isPart: true })
    state.isIndexed = false
    expect(await line.look('m2', 'a1', Date.now())).toEqual({ state: 'rests' })
  })

  it('finds one in another conversation now, one stopped with what it was asked, and none', async () => {
    const { open, state } = there()
    const { line } = lineTo(open)
    await line.look('m2', 'a1', 0)
    state.agents = [{ ...AGENT, createdAt: 'later' }]
    expect((await line.look('m2', 'a1', 0))!.state).toBe('rests')
    state.agents = []
    state.stopped = [AGENT]
    rowsOf(state, [[1_000, 'Yes.']])
    expect(await line.look('m2', 'a1', 0)).toMatchObject({ state: 'stopped', asked: [{ ask: 'Yes.' }] })
    state.stopped = []
    expect(await line.look('m2', 'a1', 0)).toEqual({ state: 'gone' })
    // One in the cloud has no screen, and no conversation here.
    state.agents = [{ id: 'a1', location: 'cloud' }]
    expect(await line.look('m2', 'a1', 0)).toEqual({ state: 'working', isUnread: true })
  })

  it('at a computer that is off or breaks off is none, and the next goes on a new line', async () => {
    expect(await lineTo(vi.fn(), { isOff: () => true }).line.look('m2', 'a1', 0)).toBeUndefined()
    let breaks = true
    const { open, state } = there({ answers: { agent_close: () => { if (breaks) throw new AgentClientError('DISCONNECTED', 'x'); return { activity: 'idle' } } } })
    const { line } = lineTo(open)
    expect(await line.look('m2', 'a1', 0)).toBeUndefined()
    breaks = false
    expect((await line.look('m2', 'a1', 0))!.state).toBe('rests')
    expect([open.mock.calls.length, state.closed]).toEqual([2, 1])
  })
})
