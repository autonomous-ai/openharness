/**
 * Grok's answer to "one identity for a turn" (engines/otherEngines.ts `oneTurnIdentity`), against its own normalizer
 * read as its stream reads it (testing/streamTurn.ts): only where it holds is a read that shows another turn open in
 * place of the one a Stop arrived with another turn (core/turns/turnHooks.ts, #6395).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { STOP_RULES } from '../otherEngines.js'
import { identitiesPerTurn, streamTurn } from '../../testing/streamTurn.js'
import { GrokNormalizer } from './normalizer.js'

// A real recorded Grok session: one turn, its thoughts, tool calls, plan and sub-agent, ended by its own record.
const LINES = readFileSync(fileURLToPath(new URL('../../lib/__fixtures__/grok-session.jsonl', import.meta.url)), 'utf8')
  .split('\n').filter(Boolean)

describe('Grok: one identity for a turn', () => {
  it('holds: its prompt opens a turn, and every record to its own end keeps it', () => {
    expect(identitiesPerTurn(streamTurn(new GrokNormalizer()), [LINES])).toEqual([1])
    expect(STOP_RULES.grok!.oneTurnIdentity).toBe(true)
  })
})
