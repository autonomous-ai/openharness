import { describe, expect, it } from 'vitest'
import { describeAgentCreateFailure } from './agentCreateDiagnosis.js'

describe('describeAgentCreateFailure', () => {
  it('reports an engine that started and exited, with its status', () => {
    expect(describeAgentCreateFailure('codex', 3, 1400)).toBe('"codex" started and exited with status 3 after 1.4s')
  })
})
