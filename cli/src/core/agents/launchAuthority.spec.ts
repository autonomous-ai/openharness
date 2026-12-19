import { describe, expect, it } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import { createLaunchAuthority } from './launchAuthority.js'

const agent = () => ({ agentId: 'fixture-agent', engine: 'claude', sessionId: 'conversation', registeredAt: 1,
  boundAt: 2, cwd: '/workspace', active: true, processIdentity: { pid: 42, startMarker: 'old' },
  runtimes: [{ backend: 'tmux', paneId: '%7' }], gridLaunch: { model: 'original' },
}) as unknown as RegisteredSession

describe('launch preparation authority', () => {
  it('captures binding and operation revision, independently of the mutable registry object', () => {
    let row: RegisteredSession | undefined = agent(), revision = 1, cancelled = false
    const authority = createLaunchAuthority({ byAgent: () => row, revision: () => revision, cancelled: () => cancelled })
    const current = authority(row.agentId)
    expect(current()).toBe(true)
    cancelled = true; expect(current()).toBe(false)
    cancelled = false; revision++; expect(current()).toBe(false)
    const next = authority(row.agentId)
    row = undefined; expect(next()).toBe(false)
  })

  it.each([
    { cwd: '/replacement' }, { engine: 'codex' }, { sessionId: 'replacement' }, { registeredAt: 3 },
    { boundAt: 3 }, { processIdentity: { pid: 42, startMarker: 'replacement' } },
    { runtimes: [{ backend: 'tmux', paneId: '%8' }] }, { codexHome: '/profile' },
    { dsh: 'fixture/other' }, { dshRuntime: 'other' }, { agent: 'other' },
    { gridLaunch: { model: 'replacement' } }, { scmLaunch: { kind: 'fixture' } },
    { subscriptionModel: 'replacement' }, { bypassPermission: true },
    { permissionMode: 'auto', processIdentity: { pid: 43, startMarker: 'old' } },
    { active: false }, { launch: { state: 'held', service: 'store' } }, { externalResume: { token: 'other' } },
  ])('revokes after changed launch facts: %j', change => {
    const row = agent()
    const current = createLaunchAuthority({ byAgent: () => row, revision: () => 1, cancelled: () => false })(row.agentId)
    Object.assign(row, change)
    expect(current()).toBe(false)
  })

  it.each([
    [{ state: 'ready' }, undefined],
    [undefined, { state: 'ready' }],
  ] as const)('keeps its target when a ready launch is written %j and read %j', (before, after) => {
    const row = agent()
    if (before) row.launch = { ...before }
    const current = createLaunchAuthority({ byAgent: () => row, revision: () => 1, cancelled: () => false })(row.agentId)
    if (after) row.launch = { ...after }; else delete row.launch
    expect(current()).toBe(true)
  })

  // Discovery reads the mode off the running process a moment after it starts (core/agents/discovery.ts): a restart being
  // prepared just then was refused as AGENT_CHANGED, though nothing about the agent had changed (#5716).
  it.each([{ permissionMode: 'auto' }, { permissionMode: 'auto', bypassPermission: true }])(
    'keeps its target when the same process has its mode learned: %j', learned => {
      const row = agent()
      const authority = createLaunchAuthority({ byAgent: () => row, revision: () => 1, cancelled: () => false })
      const restart = authority(row.agentId, { learnsMode: true }), other = authority(row.agentId)
      Object.assign(row, learned)
      expect(restart()).toBe(true)
      // A model switch, a fork or a move to another home is built from the row as it was: it would come back without the mode.
      expect(other()).toBe(false)
    })

  it('revokes a mode learned with its yes/no turned off', () => {
    const row = Object.assign(agent(), { bypassPermission: true })
    const current = createLaunchAuthority({ byAgent: () => row, revision: () => 1, cancelled: () => false })(row.agentId, { learnsMode: true })
    Object.assign(row, { permissionMode: 'plan', bypassPermission: undefined })
    expect(current()).toBe(false)
  })

  it('revokes a mode that appears with no process running to read it off', () => {
    const row = Object.assign(agent(), { processIdentity: null })
    const current = createLaunchAuthority({ byAgent: () => row, revision: () => 1, cancelled: () => false })(row.agentId, { learnsMode: true })
    Object.assign(row, { permissionMode: 'auto' })
    expect(current()).toBe(false)
  })

  it.each([{ permissionMode: 'plan' }, { permissionMode: undefined }, { bypassPermission: undefined }])(
    'revokes when a mode already recorded changes: %j', change => {
      const row = Object.assign(agent(), { permissionMode: 'auto', bypassPermission: true })
      const current = createLaunchAuthority({ byAgent: () => row, revision: () => 1, cancelled: () => false })(row.agentId, { learnsMode: true })
      Object.assign(row, change)
      expect(current()).toBe(false)
    })

  it('allows display-only updates and route ordering without losing the original target', () => {
    const row = agent()
    row.runtimes.push({ backend: 'tmux', paneId: '%9' })
    const current = createLaunchAuthority({ byAgent: () => row, revision: () => 1, cancelled: () => false })(row.agentId, { learnsMode: true })
    row.runtimes.reverse()
    row.defaultName = 'Display name'
    expect(current()).toBe(true)
    row.gridLaunch!.model = 'changed in place'
    expect(current()).toBe(false)
  })

  it('can prepare an absent stopped row until another live binding appears', () => {
    let row: RegisteredSession | undefined
    const current = createLaunchAuthority({ byAgent: () => row, revision: () => 1, cancelled: () => false })('fixture-agent')
    expect(current()).toBe(true)
    row = agent()
    expect(current()).toBe(false)
  })
})
