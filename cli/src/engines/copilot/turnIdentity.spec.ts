/**
 * Copilot's answer to "one identity for a turn" (engines/otherEngines.ts `oneTurnIdentity`), against its own normalizer
 * read as its stream reads it (testing/streamTurn.ts): only where it holds is a read that shows another turn open in
 * place of the one a Stop arrived with another turn (core/turns/turnHooks.ts, #6395).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { STOP_RULES } from '../otherEngines.js'
import { identitiesPerTurn, streamTurn } from '../../testing/streamTurn.js'
import { CopilotNormalizer } from './normalizer.js'

// A real recorded Copilot session: two exchanges, each with several model round trips (`assistant.turn_start`/`_end`).
const LINES = readFileSync(fileURLToPath(new URL('../../lib/__fixtures__/copilot-session.jsonl', import.meta.url)), 'utf8')
  .split('\n').filter(Boolean)

describe('Copilot: one identity for a turn', () => {
  it('holds: each prompt opens a turn, and its round trips, tools and words keep it, to its Stop', () => {
    const second = LINES.findLastIndex(record => record.includes('"user.message"'))
    expect(identitiesPerTurn(streamTurn(new CopilotNormalizer()), [LINES.slice(0, second), LINES.slice(second)])).toEqual([1, 1])
    expect(STOP_RULES.copilot!.oneTurnIdentity).toBe(true)
  })
})
