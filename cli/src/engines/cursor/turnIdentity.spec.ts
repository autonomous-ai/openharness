/**
 * Cursor's answer to "one identity for a turn" (engines/otherEngines.ts `oneTurnIdentity`), against its own normalizer
 * read as its stream reads it (testing/streamTurn.ts): only where it holds is a read that shows another turn open in
 * place of the one a Stop arrived with another turn (core/turns/turnHooks.ts, #6395).
 */
import { describe, expect, it } from 'vitest'
import { STOP_RULES } from '../otherEngines.js'
import { identitiesPerTurn, streamTurn } from '../../testing/streamTurn.js'
import { CursorNormalizer } from './normalizer.js'

const line = (value: unknown): string => JSON.stringify(value)
// Its records' shapes, as the normalizer's own spec reads them: a prompt in its wrapper, the model's text and calls.
const user = (text: string): string => line({
  role: 'user', message: { content: [{ type: 'text', text: `<timestamp>now</timestamp>\n<user_query>\n${text}\n</user_query>` }] },
})
const assistant = (...content: unknown[]): string => line({ role: 'assistant', message: { content } })

describe('Cursor: one identity for a turn', () => {
  it('holds: its prompt opens a turn, and its text, calls, sub-agent and end record keep it, to its own end or its Stop', () => {
    const seen = identitiesPerTurn(streamTurn(new CursorNormalizer('live', 'session')), [
      [user('list the files'), assistant({ type: 'text', text: 'Listing them.' }, { type: 'tool_use', name: 'Shell', input: { command: 'ls' } }),
        assistant({ type: 'tool_use', name: 'Task', input: { description: 'count', prompt: 'count them' } }),
        assistant({ type: 'tool_use', name: 'TodoWrite', input: { merge: false, todos: [{ id: 'a', content: 'A', status: 'pending' }] } }),
        assistant({ type: 'text', text: 'a.txt and b.txt' })],
      [user('and again'), assistant({ type: 'text', text: 'Done.' }), line({ type: 'turn_ended', status: 'success' })],
    ])
    expect(seen).toEqual([1, 1])
    expect(STOP_RULES.cursor!.oneTurnIdentity).toBe(true)
  })
})
