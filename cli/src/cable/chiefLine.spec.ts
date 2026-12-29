import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentClientError, type Daemon } from '../agentClient/daemon.js'
import { createChiefLine, type ChiefLineDeps } from './chiefLine.js'
import type { QuestionAnswer } from './chiefQuestion.js'
import { REASONS } from './chiefSend.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const AGENT = { id: 'a1', sessionId: 's1', createdAt: 'then', status: 'active' }
type Answers = Record<string, (payload: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>>

/** The far computer, as a line to it answers: an agent whose conversation is [said], and what its screen shows. */
function there(over: { agents?: Array<Record<string, unknown>>; said?: string[]; screen?: string; answers?: Answers } = {}) {
  const state = { agents: over.agents ?? [AGENT], said: [...over.said ?? []], screen: over.screen ?? 'idle', sent: [] as string[], closed: 0 }
  const asked: string[] = []
  const answers: Answers = {
    agents_list: () => ({ agents: state.agents }),
    agent_close: ({ mode }) => { expect(mode).toBe('inspect'); return { activity: state.screen } },
    session_get: ({ sessionId, limit }) => {
      expect([sessionId, typeof limit]).toEqual(['s1', 'number'])
      return { events: [{ type: 'text_delta', payload: { content: 'x' } }, ...state.said.map((content) => ({ type: 'user_message', payload: { content } }))] }
    },
    // Nothing answers a message.
    message: ({ content }) => { state.sent.push(String(content)); return new Promise(() => {}) },
    ...over.answers,
  }
  const line: Daemon = {
    machineId: 'm2',
    request: (async (type: string, payload: Record<string, unknown> = {}) => { asked.push(type); return answers[type]!(payload) }) as Daemon['request'],
    close: () => { state.closed++ },
  }
  return { state, asked, open: vi.fn(async (_machineId: string) => line) }
}
const logged: string[] = []
beforeEach(() => { logged.length = 0 })
/** [words] to that agent, over the line [open] gives. */
const say = (open: ChiefLineDeps['open'], words = WORDS, over: Partial<ChiefLineDeps> = {}) =>
  createChiefLine({ open, machine: () => ({ name: 'studio', off: false }), permission: () => false, log: (line) => { logged.push(line) }, ...over }).say('m2', 'a1', words)
const WORDS = 'Open it.\nNot to Europe.'

describe('words for an agent on another computer', () => {
  it('are taken once they stand in its conversation, and not a moment before', async () => {
    const { state, asked, open } = there()
    const sent = say(open)
    await pass(1_400)
    expect(state.sent).toEqual([WORDS])
    let answered = false
    void sent.then(() => { answered = true })
    await pass(0)
    expect(answered).toBe(false)
    // As a pane may have wrapped them.
    state.said.push('Open it. Not to Europe. ')
    await pass(500)
    expect(await sent).toEqual({ ok: true, held: false })
    expect(open).toHaveBeenCalledWith('m2')
    expect(state.closed).toBe(1)
    // Its screen is looked at before a word goes.
    expect(asked.indexOf('agent_close')).toBeLessThan(asked.indexOf('message'))
  })

  it('the same words as before are taken when they stand there once more', async () => {
    const { state, open } = there({ said: ['Yes.', 'Go on.', 'Yes.'] })
    const sent = say(open, 'Yes.')
    let answered = false
    void sent.then(() => { answered = true })
    await pass(3_000)
    expect(answered).toBe(false)
    state.said.push('Yes.')
    await pass(500)
    expect(await sent).toEqual({ ok: true, held: false })
  })

  it('a new agent has no conversation until they start it', async () => {
    const { state, open } = there({ agents: [{ ...AGENT, sessionId: undefined }] })
    const sent = say(open)
    await pass(600)
    state.agents = [AGENT]
    state.said.push(WORDS)
    await pass(500)
    expect(await sent).toEqual({ ok: true, held: false })
  })

  it('one at work that has not read them in a few seconds holds them', async () => {
    const { state, open } = there({ screen: 'working' })
    const sent = say(open)
    await pass(5_600)
    expect(await sent).toEqual({ ok: true, held: true })
    expect(state.sent).toHaveLength(1)
    // One that reads them at its next step took them.
    const next = there({ screen: 'working' })
    const read = say(next.open)
    await pass(1_100)
    next.state.said.push(WORDS)
    await pass(500)
    expect(await read).toEqual({ ok: true, held: false })
  })

  it('an idle one that starts on nothing is never called sent', async () => {
    const { open } = there()
    const sent = say(open)
    await pass(26_000)
    expect(await sent).toEqual({ ok: false, reason: REASONS.unknown })
  })

  it('one that asks something just as they come is said to', async () => {
    const { state, open } = there()
    const sent = say(open)
    await pass(1_000)
    state.screen = 'needs_input'
    await pass(25_000)
    expect(await sent).toEqual({ ok: false, reason: REASONS.question })
  })

  it('a permission on its screen is said to be one, where its computer told of it', async () => {
    const { state, open } = there({ screen: 'needs_input' })
    const permission = vi.fn(() => true)
    expect(await say(open, WORDS, { permission })).toEqual({ ok: false, reason: REASONS.permission })
    expect(permission).toHaveBeenCalledWith('a1')
    expect(state.sent).toEqual([])
    // It is answered as they come: what was told of it is told no more.
    const over = there()
    const sent = say(over.open, WORDS, { permission })
    await pass(100)
    over.state.said.push(WORDS)
    await pass(500)
    expect(await sent).toEqual({ ok: true, held: false })
  })

  it.each<[string, Parameters<typeof there>[0], string]>([
    ['there is no such agent', { agents: [] }, REASONS.gone],
    ['its list is no list', { answers: { agents_list: () => ({ error: 'BUSY' }) } }, REASONS.gone],
    ['it was stopped', { agents: [{ ...AGENT, status: 'stopped' }] }, REASONS.stopped],
    ['it is offline', { agents: [{ ...AGENT, status: 'offline' }] }, REASONS.stopped],
    ['words wait in its prompt', { screen: 'draft' }, REASONS.draft],
    ['its screen waits for an answer', { screen: 'needs_input' }, REASONS.question],
  ])('%s: nothing is typed, and Chief is told why', async (_name, far, reason) => {
    const { state, open } = there(far)
    expect(await say(open)).toEqual({ ok: false, reason })
    expect(state.sent).toEqual([])
    expect(state.closed).toBe(1)
  })

  it('a computer that is off, not linked or not to be reached is named, and is not waited for', async () => {
    const open = vi.fn()
    expect(await say(open, WORDS, { machine: () => ({ name: 'studio', off: true }) })).toEqual({ ok: false, reason: 'studio is off.' })
    expect(open).not.toHaveBeenCalled()
    expect(await say(async () => { throw new AgentClientError('NO_PEER_LINK', 'x') })).toEqual({ ok: false, reason: 'studio is not linked to this computer.' })
    expect(await say(async () => { throw new AgentClientError('DISCONNECTED', 'x') })).toEqual({ ok: false, reason: 'studio cannot be reached now.' })
    // The log says which, by its code alone.
    expect(logged).toEqual(['[chief] line · NO_PEER_LINK', '[chief] line · DISCONNECTED'])
    // One that opens after it was given up is closed.
    const late = there()
    const sent = say(() => new Promise((resolve) => { setTimeout(() => void late.open('m2').then(resolve), 20_000) }))
    await pass(15_000)
    expect(await sent).toEqual({ ok: false, reason: 'studio cannot be reached now.' })
    await pass(5_000)
    expect(late.state.closed).toBe(1)
  })

  it('a line that breaks says whether the words had gone', async () => {
    const broken = () => { throw new AgentClientError('DISCONNECTED', 'x') }
    expect(await say(there({ answers: { agent_close: broken } }).open)).toEqual({ ok: false, reason: 'studio cannot be reached now.' })
    let looks = 0
    const { open } = there({ answers: { session_get: () => { if (looks++ > 0) broken(); return { events: [] } } } })
    const sent = say(open)
    await pass(1_000)
    expect(await sent).toEqual({ ok: false, reason: REASONS.unknown })
    expect(logged).toEqual(['[chief] line · DISCONNECTED', '[chief] line · DISCONNECTED · words gone'])
  })

  it('one in its maker\'s cloud answers for itself', async () => {
    const cloud = (answer: Record<string, unknown>) => there({ agents: [{ ...AGENT, location: 'cloud' }], answers: { cloud_send: () => answer } })
    expect(await say(cloud({ ok: true }).open)).toEqual({ ok: true, held: false })
    expect(await say(cloud({ error: 'NOT_YOURS', detail: 'Its maker is not reachable.' }).open)).toEqual({ ok: false, reason: 'Its maker is not reachable.' })
    expect(await say(cloud({ error: 'NOT_YOURS' }).open)).toEqual({ ok: false, reason: REASONS.refused })
  })
})

describe('an answer to a question on another computer', () => {
  const ANSWER: QuestionAnswer = { requestId: 'q', answers: { Tea: 'Yes' }, expectedQuestions: [], selectedLabels: { Tea: ['Yes'] }, allowPermissions: false }
  const answer = (reply: Answers[string], over: Partial<ChiefLineDeps> = {}) => {
    const { state, asked, open } = there({ answers: { question_response: reply, agents_watch: () => ({ ok: true }) } })
    return { state, asked, sent: createChiefLine({ open, machine: () => ({ name: 'studio', off: false }), permission: () => false, log: (line) => { logged.push(line) }, ...over }).answer('m2', 'a1', ANSWER) }
  }

  it('is what its core says became of it, asked with all that core checks', async () => {
    const reply = vi.fn((_payload: Record<string, unknown>): Record<string, unknown> => ({ ok: true }))
    const { state, asked, sent } = answer(reply)
    expect(await sent).toEqual({ ok: true, held: false })
    // The questions a daemon tells as a line opens carry this answer's id: another reply comes before it is asked.
    expect(asked).toEqual(['agents_watch', 'question_response'])
    expect(reply).toHaveBeenCalledWith({ agentId: 'a1', ...ANSWER })
    expect(state.closed).toBe(1)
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
