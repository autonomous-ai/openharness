/**
 * Every engine with a Stop rule proves its "one identity for a turn" answer (engines/otherEngines.ts `oneTurnIdentity`)
 * against its own normalizer: the field makes it answer, and this makes the answer one a spec reads, not one it states
 * (#6395).
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { STOP_RULES } from './otherEngines.js'

describe('the Stop rules: one identity for a turn', () => {
  it.each(Object.keys(STOP_RULES))('%s proves its answer in its own turnIdentity spec', engine => {
    const spec = join(import.meta.dirname, engine, 'turnIdentity.spec.ts')
    expect(existsSync(spec)).toBe(true)
    expect(readFileSync(spec, 'utf8')).toContain('identitiesPerTurn(streamTurn(')
  })
})
