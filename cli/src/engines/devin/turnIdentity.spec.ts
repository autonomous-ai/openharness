/**
 * Devin's answer to "one identity for a turn" (engines/otherEngines.ts `oneTurnIdentity`), against the rows its store
 * reader reads, through the same turn state (`devinMessageToEvents`, reader.ts), as its stream reads them
 * (testing/streamTurn.ts): only where it holds is a read that shows another turn open in place of the one a Stop arrived
 * with another turn (core/turns/turnHooks.ts, #6395).
 */
import { describe, expect, it } from 'vitest'
import { newTurnState } from '../../lib/normalize.js'
import { STOP_RULES } from '../otherEngines.js'
import { identitiesPerTurn, streamTurn } from '../../testing/streamTurn.js'
import { devinMessageToEvents, type DvMessage } from './normalizer.js'

/** Real rows of a `devin 3000.2.17` session, as the normalizer's own spec holds them: two turns, the second calling `exec`. */
const row = (over: Partial<DvMessage> & Pick<DvMessage, 'rowId' | 'messageId' | 'role'>): DvMessage =>
  ({ content: '', thinking: null, toolCalls: null, toolCallId: null, finishReason: null, ...over })
const TURNS: DvMessage[][] = [[
  row({ rowId: 37, messageId: '634a2f5b-42af-4102-8986-6bb16e99a381', role: 'user', content: 'Reply with exactly DEVIN-PROBE-OK and nothing else.' }),
  row({ rowId: 58, messageId: 'a1a1a1a1-0000-4000-8000-000000000001', role: 'assistant', content: 'DEVIN-PROBE-OK',
    thinking: 'The user is asking me to reply with exactly "DEVIN-PROBE-OK" and nothing else.', finishReason: 'stop' }),
], [
  row({ rowId: 60, messageId: 'b2b2b2b2-0000-4000-8000-000000000002', role: 'user', content: 'Run the shell command: echo hello-devin. Then say DEVIN-TOOL-OK.' }),
  row({ rowId: 61, messageId: 'c3c3c3c3-0000-4000-8000-000000000003', role: 'assistant', thinking: 'The user wants me to run a simple shell command `echo hello-devin`.',
    toolCalls: JSON.stringify([{ id: 'call_d022d4a199c04d298861d6c7', name: 'exec', arguments: { command: 'echo hello-devin' }, index: 0, kind: 'function' }]),
    finishReason: 'tool_calls' }),
  row({ rowId: 63, messageId: 'd4d4d4d4-0000-4000-8000-000000000004', role: 'tool', content: 'Output from command in shell f8215f:\nhello-devin\n\n\nExit code: 0',
    toolCallId: 'call_d022d4a199c04d298861d6c7' }),
  row({ rowId: 64, messageId: 'e5e5e5e5-0000-4000-8000-000000000005', role: 'assistant', content: 'DEVIN-TOOL-OK',
    thinking: 'The command executed successfully and output "hello-devin".', finishReason: 'stop' }),
]]

describe('Devin: one identity for a turn', () => {
  it('holds: its prompt row opens a turn, and its calls, their results and its answer keep it, to its own end', () => {
    const state = newTurnState()
    // As its reader: each row through the shared turn state, and its Stop's close.
    const reader = {
      get turnOpen() { return state.turnOpen },
      ingest: (message: DvMessage) => devinMessageToEvents(message, state),
      closeTurn: () => { state.turnOpen = false; state.pendingTools.clear() },
    }
    expect(identitiesPerTurn(streamTurn(reader), TURNS)).toEqual([1, 1])
    expect(STOP_RULES.devin!.oneTurnIdentity).toBe(true)
  })
})
