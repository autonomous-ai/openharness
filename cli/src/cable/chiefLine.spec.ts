import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentClientError, type Daemon } from '../agentClient/daemon.js'
import { createChiefLine, type ChiefLineDeps } from './chiefLine.js'
import type { QuestionAnswer } from './chiefQuestion.js'
import { REASONS } from './chiefSend.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const AGENT = { id: 'a1', sessionId: 's1', createdAt: 'then', status: 'active' }
const WORDS = 'Open it.\nNot to Europe.'
const TAKEN = { ok: true, held: false }
type Answers = Record<string, (payload: Record<string, unknown>) => unknown>

interface Row { turn: number; at: number | null; ask: string; answer: string }

/** The other computer, each of its answers [trip] ms away: an agent whose screen shows [screen], and what it was asked. */
function there(over: { agents?: Array<Record<string, unknown>>; stopped?: Array<Record<string, unknown>>; asked?: string[]; screen?: string; answers?: Answers; trip?: number } = {}) {
  const state = { agents: over.agents ?? [AGENT], stopped: over.stopped ?? [], asks: [...over.asked ?? []], screen: over.screen ?? 'idle', sent: [] as string[], closed: 0,
    rows: [] as Row[], isIndexed: true, ahead: 0 }
  const asked: string[] = []
  const answers: Answers = {
    agents_watch: ({ agentIds }) => { expect(agentIds).toEqual([]); return { ok: true } },
    agents_list: ({ includeStopped }) => ({ agents: includeStopped ? [...state.agents, ...state.stopped] : state.agents }),
    agent_close: ({ agentId, mode, sessionId, createdAt }) => {
      expect(mode).toBe('inspect')
      const agent = state.agents.find(({ id }) => id === agentId)
      return agent && sessionId === (agent.sessionId ?? '') && createdAt === agent.createdAt ? { activity: state.screen } : { error: 'AGENT_CHANGED' }
    },
    // As lib/commander.ts keeps them: three, flat, the newest first.
    agent_recent: ({ n }) => ({ asks: state.asks.slice(0, Number(n)), events: [] }),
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
    // Nothing answers a message.
    message: ({ content, marksPuts }) => {
      // Without it the core types into whatever stands in the box: half a thought of the person's went with the words, as one prompt.
      expect(marksPuts).toBe(true)
      state.sent.push(String(content))
      return new Promise(() => {})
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
  const takes = (words: string) => { state.asks = [words.replace(/\s+/g, ' ').trim(), ...state.asks].slice(0, 3) }
  return { state, asked, takes, open: vi.fn(async (_machineId: string) => line) }
}
function lineTo(open: ChiefLineDeps['open'], over: Partial<ChiefLineDeps> = {}) {
  const logged: string[] = []
  const deps = { open, machine: () => ({ name: 'studio', off: false }), others: () => ['m2'], permission: vi.fn(() => false), log: (line: string) => { logged.push(line) }, ...over }
  const line = createChiefLine(deps)
  return { line, logged, deps, say: (words = WORDS) => line.say('m2', 'a1', words) }
}
/** Where [promise] is now. */
async function now<T>(promise: Promise<T>): Promise<T | 'waits'> {
  let is: T | 'waits' = 'waits'
  void promise.then((value) => { is = value })
  await pass(0)
  return is
}

describe('words for an agent at rest on another computer', () => {
  it('are taken once they are the newest it was asked, and not a moment before', async () => {
    const { state, takes, open } = there({ asked: ['Hello'] })
    const { say, logged } = lineTo(open)
    const sent = say()
    await pass(1_000)
    expect(state.sent).toEqual([WORDS])
    expect(await now(sent)).toBe('waits')
    takes(WORDS)
    await pass(200)
    expect(await sent).toEqual(TAKEN)
    expect(logged).toEqual([expect.stringMatching(/^\[chief\] line · taken · looked \d+ms, then 1200ms$/)])
  })

  it('the same words as before are taken as they are asked once more, however often they were', async () => {
    const { state, takes, open } = there({ asked: ['Yes.', 'Go on.'] })
    const { say } = lineTo(open)
    const sent = say('Yes.')
    await pass(1_000)
    expect(await now(sent)).toBe('waits')
    takes('Yes.')
    await pass(200)
    expect(await sent).toEqual(TAKEN)
    // Three times over is all that is kept: a fourth changes no list, but the agent works again.
    takes('Yes.')
    const again = say('Yes.')
    await pass(1_000)
    expect(await now(again)).toBe('waits')
    state.screen = 'working'
    await pass(200)
    expect(await again).toEqual(TAKEN)
  })

  it('go in two trips once the person was heard to begin, and the looks do not wait for one another', async () => {
    const { asked, takes, open } = there({ trip: 450 })
    const { line, say } = lineTo(open)
    line.warm()
    await pass(2_000)
    expect(asked.splice(0)).toEqual(['agents_watch', 'agents_list'])
    const sent = say()
    await pass(0)
    // What has to be known first is asked at once.
    expect(asked).toEqual(['agent_close', 'agent_recent'])
    await pass(450)
    expect(asked[2]).toBe('message')
    await pass(400)
    takes(WORDS)
    // Three looks are on their way; the one after the turn began tells.
    expect(asked.filter((type) => type === 'agent_recent').length).toBeGreaterThanOrEqual(3)
    await pass(200 + 450)
    expect(await sent).toEqual(TAKEN)
  })

  it('of Chief\'s own go only to one that rests with an empty box', async () => {
    for (const screen of ['working', 'draft', 'needs_input']) {
      const { state, open } = there({ screen }), { line } = lineTo(open)
      expect(await line.say('m2', 'a1', WORDS, true)).toEqual({ ok: false, reason: REASONS.busy })
      expect(state.sent).toEqual([])
    }
    const cloud = there({ agents: [{ ...AGENT, location: 'cloud' }], answers: { cloud_send: () => ({ ok: true }) } })
    expect(await lineTo(cloud.open).line.say('m2', 'a1', WORDS, true)).toEqual({ ok: false, reason: REASONS.busy })
    expect(cloud.asked).not.toContain('cloud_send')
    const rests = there(), sent = lineTo(rests.open).line.say('m2', 'a1', WORDS, true)
    await pass(1_000)
    rests.takes(WORDS)
    await pass(500)
    expect(await sent).toEqual(TAKEN)
  })

  it('are never called sent when no turn starts by them', async () => {
    const { open, asked } = there({ asked: ['Hello'] })
    const { say, logged } = lineTo(open)
    const sent = say()
    await pass(25_000)
    expect(await sent).toEqual({ ok: false, reason: REASONS.unknown })
    expect(logged[0]).toMatch(/not taken/)
    // Every 200 ms at first, then twice a second.
    expect(asked.filter((type) => type === 'agent_recent').length).toBeLessThan(60)
    expect(vi.getTimerCount()).toBe(1) // the line's own, kept
  })

  it('that come as it asks something are said to wait for that', async () => {
    const { state, open } = there()
    const { say } = lineTo(open)
    const sent = say()
    await pass(1_000)
    state.screen = 'needs_input'
    await pass(25_000)
    expect(await sent).toEqual({ ok: false, reason: REASONS.question })
  })
})

describe('words for one that is not at rest', () => {
  it('at work, it holds them, and that is said at once', async () => {
    const { state, open } = there({ screen: 'working' })
    const { say, logged } = lineTo(open)
    expect(await now(say())).toEqual({ ok: true, held: true })
    expect(state.sent).toEqual([WORDS])
    expect(logged[0]).toMatch(/held/)
  })

  it.each<[string, Parameters<typeof there>[0], string]>([
    ['there is no such agent', { agents: [] }, REASONS.gone],
    ['it was stopped', { agents: [], stopped: [{ ...AGENT, status: 'stopped' }] }, REASONS.stopped],
    ['its list is no list', { answers: { agents_list: () => ({ error: 'BUSY' }) } }, REASONS.gone],
    ['it is offline', { agents: [{ ...AGENT, status: 'offline' }] }, REASONS.stopped],
    ['words wait in its prompt', { screen: 'draft' }, REASONS.draft],
    ['its screen waits for an answer', { screen: 'needs_input' }, REASONS.question],
  ])('%s: nothing is typed, and Chief is told why', async (_name, far, reason) => {
    const { state, open } = there(far)
    expect(await now(lineTo(open).say())).toEqual({ ok: false, reason })
    expect(state.sent).toEqual([])
  })

  it('a permission on its screen is said to be one, where its computer told of it', async () => {
    const { state, open } = there({ screen: 'needs_input' })
    const permission = vi.fn(() => true)
    expect(await now(lineTo(open, { permission }).say())).toEqual({ ok: false, reason: REASONS.permission })
    expect(permission).toHaveBeenCalledWith('a1')
    expect(state.sent).toEqual([])
  })

  it('one in its maker\'s cloud answers for itself', async () => {
    const cloud = (answer: Record<string, unknown>) => lineTo(there({ agents: [{ ...AGENT, location: 'cloud' }], answers: { cloud_send: () => answer } }).open).say()
    expect(await now(cloud({ ok: true }))).toEqual(TAKEN)
    expect(await now(cloud({ error: 'NOT_YOURS', detail: 'Its maker is not reachable.' }))).toEqual({ ok: false, reason: 'Its maker is not reachable.' })
    expect(await now(cloud({ error: 'NOT_YOURS' }))).toEqual({ ok: false, reason: REASONS.refused })
  })
})

describe('the line to a computer', () => {
  it('is kept, with the agents that were there: one made or changed since is looked for', async () => {
    const { state, asked, takes, open } = there()
    const { line, say } = lineTo(open)
    line.warm()
    await pass(0)
    // Its conversation was cleared: the row from before is not it.
    state.agents = [{ ...AGENT, sessionId: 's2' }, { ...AGENT, id: 'a2' }]
    asked.length = 0
    const sent = say()
    await pass(200)
    takes(WORDS)
    await pass(200)
    expect(await sent).toEqual(TAKEN)
    expect(asked.filter((type) => type === 'agents_list')).toHaveLength(1)
    const other = line.say('m2', 'a2', 'Go on.')
    await pass(200)
    takes('Go on.')
    await pass(200)
    expect(await other).toEqual(TAKEN)
    expect(asked.filter((type) => type === 'agents_list')).toHaveLength(1)
    expect(open).toHaveBeenCalledOnce()
  })

  it('is warmed at most every ten seconds, to each computer that is there, and closed ten minutes after its last use', async () => {
    const { state, asked, open } = there()
    const { line } = lineTo(open, { others: () => ['m2', 'm3'] })
    line.warm()
    line.warm()
    await pass(9_000)
    line.warm()
    await pass(0)
    expect(open.mock.calls).toEqual([['m2'], ['m3']])
    expect(asked.filter((type) => type === 'agents_list')).toHaveLength(2)
    await pass(1_000)
    line.warm()
    await pass(0)
    expect(asked.filter((type) => type === 'agents_list')).toHaveLength(4)
    await pass(10 * 60_000 - 1)
    expect(state.closed).toBe(0)
    await pass(1)
    expect(state.closed).toBe(2)
    line.warm()
    await pass(0)
    expect(open).toHaveBeenCalledTimes(4)
    line.stop()
    await pass(0)
    expect(state.closed).toBe(4)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('that could not be warmed costs nothing, and is opened when it is needed', async () => {
    const { takes, open } = there()
    const opens = vi.fn<ChiefLineDeps['open']>().mockRejectedValueOnce(new AgentClientError('MACHINE_UNAVAILABLE', 'x')).mockImplementation(open)
    const { line, say, logged } = lineTo(opens)
    line.warm()
    await pass(0)
    expect(logged).toEqual([])
    const sent = say()
    await pass(200)
    takes(WORDS)
    await pass(200)
    expect(await sent).toEqual(TAKEN)
  })

  it('kept from before, that died since, is opened once more; the words go once', async () => {
    const { state, takes, open } = there()
    const dead = there({ answers: { agent_close: () => { throw new AgentClientError('DISCONNECTED', 'x') } } })
    const opens = vi.fn<ChiefLineDeps['open']>().mockImplementationOnce(dead.open).mockImplementation(open)
    const { line, say, logged } = lineTo(opens)
    line.warm()
    await pass(0)
    const sent = say()
    await pass(200)
    takes(WORDS)
    await pass(200)
    expect(await sent).toEqual(TAKEN)
    expect([dead.state.sent, state.sent, dead.state.closed]).toEqual([[], [WORDS], 1])
    expect(logged[0]).toBe('[chief] line · DISCONNECTED · opened again')
  })

  it('that breaks after the words went says that they may have arrived', async () => {
    let looks = 0
    const { open } = there({ answers: { agent_recent: () => { if (looks++ > 0) throw new AgentClientError('DISCONNECTED', 'x'); return { asks: [] } } } })
    const { say, logged } = lineTo(open)
    const sent = say()
    await pass(200)
    expect(await sent).toEqual({ ok: false, reason: REASONS.unknown })
    expect(logged).toEqual(['[chief] line · DISCONNECTED · words gone'])
  })

  it('to a computer that is off, not linked or not to be reached: that computer is named', async () => {
    const open = vi.fn()
    expect(await lineTo(open, { machine: () => ({ name: 'studio', off: true }) }).say()).toEqual({ ok: false, reason: 'studio is off.' })
    expect(open).not.toHaveBeenCalled()
    const refused = (code: string) => lineTo(async () => { throw new AgentClientError(code, 'x') })
    expect(await refused('NO_PEER_LINK').say()).toEqual({ ok: false, reason: 'studio is not linked to this computer.' })
    const gone = refused('DISCONNECTED')
    expect(await gone.say()).toEqual({ ok: false, reason: 'studio cannot be reached now.' })
    expect(gone.logged).toEqual(['[chief] line · DISCONNECTED'])
    // One that opens after it was given up is closed.
    const late = there()
    const sent = lineTo(() => new Promise((resolve) => { setTimeout(() => void late.open('m2').then(resolve), 20_000) })).say()
    await pass(15_000)
    expect(await sent).toEqual({ ok: false, reason: 'studio cannot be reached now.' })
    await pass(5_000)
    expect(late.state.closed).toBe(1)
  })
})

describe('an answer to a question on another computer', () => {
  const ANSWER: QuestionAnswer = { requestId: 'q', answers: { Tea: 'Yes' }, expectedQuestions: [], selectedLabels: { Tea: ['Yes'] }, allowPermissions: false }
  const answer = (reply: Answers[string], over: Partial<ChiefLineDeps> = {}) => {
    const { asked, open } = there({ answers: { question_response: reply } })
    return { asked, sent: lineTo(open, over).line.answer('m2', 'a1', ANSWER) }
  }

  it('is what its core says became of it, asked with all that core checks', async () => {
    const reply = vi.fn((_payload: Record<string, unknown>): unknown => ({ ok: true }))
    const { asked, sent } = answer(reply)
    expect(await sent).toEqual(TAKEN)
    // The questions a daemon tells as a line opens carry this answer's id: another reply comes before it is asked.
    expect(asked).toEqual(['agents_watch', 'question_response'])
    expect(reply).toHaveBeenCalledWith({ agentId: 'a1', ...ANSWER })
    expect(await answer(() => ({ error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' })).sent).toEqual({ ok: false, reason: 'Answer it on the computer.' })
    expect(await answer(() => ({ error: 'ANSWER_BUSY' })).sent).toEqual({ ok: false, reason: REASONS.refused })
    // What says neither is no refusal: the answer may be in.
    expect(await answer(() => ({ questions: [] })).sent).toEqual({ ok: false, reason: REASONS.unknown })
  })

  it('to one that is open no more is none: the words may go as words', async () => {
    expect(await answer(() => ({ error: 'STALE_QUESTION', detail: 'That question is no longer open.' })).sent).toBeUndefined()
  })

  it('that nobody confirms may have been typed, and is said so', async () => {
    expect(await answer(() => { throw new AgentClientError('TIMEOUT', 'x') }).sent).toEqual({ ok: false, reason: REASONS.unknown })
    expect(await answer(() => ({ ok: true }), { machine: () => ({ name: 'studio', off: true }) }).sent).toEqual({ ok: false, reason: 'studio is off.' })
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

  it('reads back to the time the words were sent, a page at a time, and no further than it may', async () => {
    const { asked, open, state } = there()
    const { line } = lineTo(open)
    const long = 'x'.repeat(3_000)
    rowsOf(state, [[90_000, 'Before.', long], [50_000, 'First.', long], ...Array.from({ length: 30 }, (_, i): [number, string, string] => [40_000 - i * 1_000, '', long])])
    expect((await line.look('m2', 'a1', Date.now() - 60_000))!.asked!.map(({ ask }) => ask)).toEqual(['First.'])
    expect(asked.filter((type) => type === 'session_tail')).toHaveLength(3)
    asked.length = 0
    rowsOf(state, Array.from({ length: 400 }, () => [1_000, '', long]))
    expect((await line.look('m2', 'a1', Date.now() - 60_000))!.asked).toEqual([])
    expect(asked.filter((type) => type === 'session_tail')).toHaveLength(8)
  })

  it('gives a prompt with no time as one, and nothing of a conversation its computer cannot say', async () => {
    const { open, state } = there()
    const { line } = lineTo(open)
    rowsOf(state, [[null, 'Yes.']])
    expect(await line.look('m2', 'a1', Date.now())).toEqual({ state: 'rests', asked: [{ ask: 'Yes.' }] })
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
    expect(await line.look('m2', 'a1', 0)).toEqual({ state: 'working' })
  })

  it('at a computer that is off or breaks off is none, and the next goes on a new line', async () => {
    expect(await lineTo(vi.fn(), { machine: () => ({ name: 'studio', off: true }) }).line.look('m2', 'a1', 0)).toBeUndefined()
    let breaks = true
    const { open, state } = there({ answers: { agent_close: () => { if (breaks) throw new AgentClientError('DISCONNECTED', 'x'); return { activity: 'idle' } } } })
    const { line } = lineTo(open)
    expect(await line.look('m2', 'a1', 0)).toBeUndefined()
    breaks = false
    expect((await line.look('m2', 'a1', 0))!.state).toBe('rests')
    expect([open.mock.calls.length, state.closed]).toEqual([2, 1])
  })
})
