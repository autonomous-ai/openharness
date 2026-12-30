import { describe, expect, it, vi } from 'vitest'

import { digest } from '../chief/shared/saw.js'
import type { Row, Screen } from './chiefLine.js'
import { placeOf } from './chiefPlace.js'

const ROW: Row = { id: 'a1', engine: 'claude', sessionId: 's1', createdAt: 'then', status: 'active', updatedAt: '2026-12-30T08:00:00.000Z' }
const grewAt = Date.parse('2026-12-30T08:00:00.000Z')
const person = (content: string) => ({ type: 'user_message', payload: { content } }), agent = (content: string) => ({ type: 'text_delta', payload: { content } })
const to = (words: string) => ({ from: 'to', words: digest(words) }), its = (words: string) => ({ from: 'agent', words: digest(words) })
const place = (answers: Record<string, unknown>, read: string[] = [], { row = ROW, ...is }: { row?: Row; screen?: Screen } = {}) => {
  const ask = vi.fn(async (type: string, payload: Record<string, unknown>) => { const answer = answers[type]; return (typeof answer === 'function' ? answer(payload) : answer) as Record<string, unknown> })
  return { ask, is: placeOf(row, read.map(digest), { ask, screen: async () => 'screen' in is ? is.screen : 'idle' }) }
}

describe('where a conversation is', () => {
  it('is its last turn, as Chief counts what was said: no call, and nothing told in passing', async () => {
    const events = [person('Build it.'), { type: 'thinking_delta', payload: { content: 'The build runs.' } }, { type: 'tool_start', payload: { id: 't1', tool: 'Bash', input: { command: 'make' } } }, { type: 'tool_end', payload: { id: 't1', output: 'ok' } }, agent('Built. Open it?')]
    const { ask, is } = place({ session_get: { events, hasMore: true, oldestCursor: 'c9' } }, ['Built. Open it?'])
    expect(await is).toEqual({ conversation: 's1', turn: 'c9', said: [to('Build it.'), its('Built. Open it?')], rests: true, grewAt })
    expect(ask.mock.calls).toEqual([['session_get', { sessionId: 's1', limit: 1 }]])
  })

  it('stands at a question that has no answer yet, by the words Chief keeps it by', async () => {
    const events = [person('Go.'), { type: 'tool_start', payload: { id: 't1', tool: 'AskUserQuestion', input: { questions: [{ question: 'Tea?', options: [{ label: 'Yes' }, { label: 'No' }] }] } } }]
    expect(await place({ session_get: { events } }, [], { screen: 'needs_input' }).is).toMatchObject({ asks: digest('Tea?\n- Yes\n- No'), asksOf: 'Tea?', rests: false })
  })

  it('is read further back for what Chief had read, and has nothing said where none of it is there', async () => {
    const session_get = ({ limit }: { limit: number }) => limit === 1 ? { events: [person('Next.'), agent('Done.')], hasMore: true, oldestCursor: 'c9' } : { events: [person('Build it.'), agent('Open it?'), person('Next.'), agent('Done.')], hasMore: true, oldestCursor: 'c5' }
    expect(await place({ session_get }, ['Open it?']).is).toMatchObject({ turn: 'c9', said: [to('Build it.'), its('Open it?'), to('Next.'), its('Done.')] })
    expect(await place({ session_get }, ['Something else?']).is).toEqual({ conversation: 's1', turn: 'c9', rests: true, grewAt })
  })

  it('of one whose screen does not say is not called at rest, nor at work', async () => {
    for (const screen of ['unknown', undefined] as const) expect(await place({ session_get: { events: [person('Go.')] } }, [], { screen }).is).toMatchObject({ rests: undefined })
  })

  it('of a turn too large for one answer is what the index has of its prompts', async () => {
    const answers = { session_get: { error: 'ENGINE_REPLY_TOO_LARGE' }, session_tail: { rows: [{ turn: 3, ask: 'Build it.', answer: 'Open it?' }, { turn: 4, ask: 'Wait.', answer: '' }] } }
    expect(await place(answers, ['Build it.', 'Open it?'], { screen: 'working' }).is).toEqual({ conversation: 's1', turn: '4', said: [to('Build it.'), to('Wait.')], rests: false, grewAt })
  })

  it('in its maker\'s cloud is what that service has', async () => {
    const row = { id: 'c1', location: 'cloud', cloud: { state: 'idle' } } as Row
    expect(await place({ cloud_transcript: { messages: [{ from: 'person', text: 'Go.' }, { from: 'agent', text: 'Open it?' }], total: 7 } }, [], { row }).is).toMatchObject({ conversation: 'c1', turn: '7', said: [to('Go.'), its('Open it?')] })
  })

  it('is none for an agent with no conversation, or one that cannot be read', async () => {
    expect(await place({}, [], { row: { id: 'a1' } }).is).toBeUndefined()
    expect(await place({ session_get: { error: 'NOT_FOUND' } }).is).toBeUndefined()
    expect(await place({ cloud_transcript: { error: 'NOT_FOUND' } }, [], { row: { id: 'c1', location: 'cloud' } }).is).toBeUndefined()
  })
})
