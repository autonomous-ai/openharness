import { describe, expect, it } from 'vitest'

import { VOICE_ID } from './model.js'
import { gainOf, VOICES } from './voices.js'

describe('the voices of the agents on LIVE', () => {
  it('are enough for a whole team, each once, and none is Chief\'s', () => {
    expect(new Set(VOICES.map(({ id }) => id)).size).toBe(VOICES.length)
    expect(VOICES.length).toBeGreaterThan(30)
    for (const { id } of VOICES) {
      expect(id).toMatch(/^[A-Za-z0-9]{20}$/)
      expect(VOICE_ID).not.toContain(id)
    }
  })

  it('come as loud as Chief\'s, whose own sound stays as it is', () => {
    expect(gainOf(undefined)).toBe(1)
    expect(gainOf('nobody')).toBe(1)
    for (const { id, gain } of VOICES) {
      expect(gainOf(id)).toBe(gain)
      expect(gain).toBeGreaterThan(0.3)
      expect(gain).toBeLessThan(3)
    }
  })
})
