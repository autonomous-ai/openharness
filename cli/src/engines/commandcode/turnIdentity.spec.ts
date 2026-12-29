/**
 * Command Code's answer to "one identity for a turn" (engines/otherEngines.ts `oneTurnIdentity`), against its own
 * normalizer read as its stream reads it (testing/streamTurn.ts): only where it holds is a read that shows another turn
 * open in place of the one a Stop arrived with another turn (core/turns/turnHooks.ts, #6395).
 */
import { describe, expect, it } from 'vitest'
import { STOP_RULES } from '../otherEngines.js'
import { identitiesPerTurn, streamTurn, type StreamTurn } from '../../testing/streamTurn.js'
import { CommandCodeNormalizer } from './normalizer.js'

// A real captured Command Code turn (commandcode 1.4.4), written whole at its end: the prompt, a call, its result, the answer.
const CALL = 'call_00_U0MkyEAMP9Xu'
const TURN = [
  '{"type":"message","id":"59ec89ec","parentId":"be03e3d9","timestamp":"t3","message":{"role":"user","content":[{"type":"text","text":"list the files"}],"meta":{"source":"user","messageId":"m3"}}}',
  `{"type":"message","id":"6c05e6e5","parentId":"59ec89ec","timestamp":"t4","message":{"role":"assistant","content":[{"type":"thinking","thinking":"I should run ls.","signature":""},{"type":"tool_use","id":"${CALL}","name":"shell_command","input":{"command":"ls -1"}}],"meta":{"source":"model","messageId":"m4"}}}`,
  `{"type":"message","id":"72d9f290","parentId":"6c05e6e5","timestamp":"t5","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"${CALL}","content":[{"type":"text","text":"a.txt\\nb.txt"}]}],"meta":{"source":"tool","messageId":"m5"}}}`,
  '{"type":"message","id":"4c3052c4","parentId":"72d9f290","timestamp":"t6","message":{"role":"assistant","content":[{"type":"thinking","thinking":"Report them.","signature":""},{"type":"text","text":"a.txt and b.txt"}],"meta":{"source":"model","messageId":"m6"}}}',
]

describe('Command Code: one identity for a turn', () => {
  const opened = (open: (stream: StreamTurn) => void) => identitiesPerTurn(streamTurn(new CommandCodeNormalizer('live')), [TURN], open)

  it('does not hold: a turn its PreToolUse opened, or a paste of other words, its own prompt line opens again', () => {
    // Typed into its pane: the turn's first call opens it with no words (core/turns/turnHooks.ts onTurnStart).
    expect(opened(stream => stream.openTurn())).toEqual([2])
    // Pasted by Harness with words its transcript writes otherwise.
    expect(opened(stream => stream.openTurn('list files'))).toEqual([2])
    expect(STOP_RULES.commandcode!.oneTurnIdentity).toBe(false)
  })

  it('holds only for a paste of the very words, or a turn nothing opened before its write', () => {
    expect(opened(stream => stream.openTurn('list the files'))).toEqual([1])
    expect(opened(() => {})).toEqual([1])
  })
})
