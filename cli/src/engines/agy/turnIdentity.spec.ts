/**
 * agy's answer to "one identity for a turn" (engines/otherEngines.ts `oneTurnIdentity`), against its own normalizer
 * read as its stream reads it (testing/streamTurn.ts): only where it holds is a read that shows another turn open in
 * place of the one a Stop arrived with another turn (core/turns/turnHooks.ts, #6395).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { STOP_RULES } from '../otherEngines.js'
import { identitiesPerTurn, streamTurn } from '../../testing/streamTurn.js'
import { AgyNormalizer } from './normalizer.js'

/** Real agy 1.6.3 runs (#6051), each one turn to its Stop: its waits, their wakes, and a message typed while it waits. */
const recorded = (name: string): string[] =>
  readFileSync(fileURLToPath(new URL(`../../lib/__fixtures__/agy-1.6.3-${name}.jsonl`, import.meta.url)), 'utf8').split('\n').filter(Boolean)

describe('agy: one identity for a turn', () => {
  it('holds: its prompt opens a turn, and its waits, wakes, sub-agents and a message typed meanwhile keep it, to its Stop', () => {
    const turns = ['timer', 'timer-chain', 'background-command', 'subagent', 'message-while-waiting'].map(recorded)
    expect(identitiesPerTurn(streamTurn(new AgyNormalizer()), turns)).toEqual([1, 1, 1, 1, 1])
    expect(STOP_RULES.agy!.oneTurnIdentity).toBe(true)
  })
})
