import { expect, it } from 'vitest'
import { MonitorCompletions } from './harnessMonitor.js'
import type { RegisteredSession } from './registry.js'
const session = { agentId: 'one', sessionId: 's' } as RegisteredSession

it('completion matches live tab events, clears on open/new turn and ignores replay/abort', () => {
  const states = new MonitorCompletions()
  states.observe({ type: 'turn_ended', agentId: 'one', dbSessionId: 's', replay: true })
  expect(states.state(session)).toBe('idle')
  states.observe({ type: 'turn_ended', agentId: 'one', dbSessionId: 's', payload: {} })
  expect(states.state(session)).toBe('done')
  states.observe({ type: 'turn_started', agentId: 'one', replay: true })
  expect(states.state(session)).toBe('done')
  expect(states.state({ ...session, lastOpenedAt: Date.now() + 1 })).toBe('idle')
  states.observe({ type: 'turn_started', agentId: 'one' }); expect(states.state(session)).toBe('idle')
  states.observe({ type: 'turn_ended', agentId: 'one', dbSessionId: 's', payload: { aborted: true } }); expect(states.state(session)).toBe('idle')
})

// #6170: a failed end is failed beside `aborted` too; the list's word for it holds until the next turn, as the apps keep it.
it('a failed end reads failed, aborted or not, and the list\'s word for it lasts until the next turn', () => {
  const states = new MonitorCompletions()
  states.observe({ type: 'turn_ended', agentId: 'one', dbSessionId: 's', payload: { aborted: true, error: true } })
  expect(states.state(session)).toBe('failed')
  expect(states.lastTurnFailed(session)).toBe(true)
  // Opening the agent does not take it away.
  expect(states.lastTurnFailed({ ...session, lastOpenedAt: Date.now() + 1 })).toBe(true)
  // Another session of the same agent is not that turn's.
  expect(states.lastTurnFailed({ ...session, sessionId: 'other' })).toBe(false)
  // A replayed start or a helper's says nothing of it; a live start ends it.
  states.observe({ type: 'turn_started', agentId: 'one', replay: true })
  states.observe({ type: 'turn_started', agentId: 'one', subagent: true })
  expect(states.lastTurnFailed(session)).toBe(true)
  states.observe({ type: 'turn_started', agentId: 'one' })
  expect(states.lastTurnFailed(session)).toBe(false)
  // A stopped end and a finished one are not failed.
  states.observe({ type: 'turn_ended', agentId: 'one', dbSessionId: 's', payload: { error: true } })
  states.observe({ type: 'turn_ended', agentId: 'one', dbSessionId: 's', payload: { aborted: true } })
  expect(states.lastTurnFailed(session)).toBe(false)
  states.observe({ type: 'turn_ended', agentId: 'one', dbSessionId: 's', payload: { error: true } })
  states.observe({ type: 'turn_ended', agentId: 'one', dbSessionId: 's', payload: {} })
  expect(states.lastTurnFailed(session)).toBe(false)
})
