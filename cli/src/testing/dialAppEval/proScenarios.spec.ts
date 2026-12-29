import { describe, expect, it } from 'vitest'
import { MAIN } from './catalog.js'
import { proScenarios } from './proScenarios.js'
import type { CheckKind, Dimension, Scenario } from './types.js'

const PRO = proScenarios()
const byId = (id: string): Scenario => PRO.find((s) => s.id === id)!

describe("the Pro's own regressions", () => {
  it('are PR1, PR1b, PR1c, PR5, PR5b and PR5c, each in the main set, none held out', () => {
    expect(PRO.map((s) => s.id)).toEqual(['PR1', 'PR1b', 'PR1c', 'PR5', 'PR5b', 'PR5c'])
    for (const s of PRO) expect(MAIN.filter((m) => m.id === s.id), s.id).toHaveLength(1)
    expect(PRO.every((s) => !s.heldOut)).toBe(true)
  })

  it("each runs in tier A on every platform, Linux's among them; on the Pro alone but PR5c, whose expectation is the round's, on both", () => {
    for (const s of PRO) {
      expect([s.devices, s.tiers, s.platforms], s.id).toEqual([s.id === 'PR5c' ? undefined : ['pro'], ['a'], ['darwin', 'win32', 'linux']])
    }
  })

  it("each one's app, dims and check kinds", () => {
    const want: Record<string, [Scenario['app'], Dimension[], CheckKind[]]> = {
      PR1: ['claude', ['P2'], ['text', 'screen', 'ring']],
      PR1b: ['claude', ['P2'], ['screen', 'steady']],
      PR1c: ['claude', ['P2'], ['ring']],
      PR5: ['orca', ['P1', 'D2'], ['screen', 'focus']],
      PR5b: ['orca', ['P1'], ['screen', 'screen']],
      PR5c: ['orca', ['D2', 'P1'], ['focus', 'screen']],
    }
    for (const s of PRO) expect([s.app, s.dims, s.checks.map((c) => c.kind)], s.id).toEqual(want[s.id])
  })

  it('PR1 shows the hint as the firmware words it, has no steady check and no iTerm2 session', () => {
    const pr1 = byId('PR1')
    expect(pr1.checks.find((c) => c.kind === 'text')).toMatchObject({ shows: 'Open Harness on your computer.', at: 'hint' })
    expect(pr1.checks.some((c) => c.kind === 'steady')).toBe(false)
    expect(pr1.sessions.some((d) => d.app === 'iterm')).toBe(false)
  })

  it('PR1 stops the devices, looks past the hint delay, then starts them and waits for the Apps list to count claude', () => {
    expect(byId('PR1').steps.filter((s) => s.label !== undefined || s.kind === 'wait').map((s) => s.label ?? s.kind)).toEqual(
      ['wait', 'wait', 'stopped', 'wait', 'hint', 'wait', 'back', 'wait', 'wait'])
    expect(byId('PR1').steps.find((s) => s.kind === 'wait' && s.until?.kind === 'apps'))
      .toMatchObject({ until: { kind: 'apps', shown: 'claude', counts: { claude: 1 } } })
  })

  it("PR1c restarts the devices, waits past the hello's 2 s, then starts them again with b written while they were stopped, and times b's arrival from that start", () => {
    const steps = byId('PR1c').steps
    expect(steps.filter((s) => s.kind !== 'wait' || s.until === undefined).map((s) => s.label ?? s.kind)).toEqual(
      ['claude.write', 'wait', 'devices.restart', 'wait', 'devices.stop', 'claude.write', 'back', 'wait'])
    expect(steps.find((s) => s.kind === 'wait' && s.until === undefined && s.ms > 1_000)).toMatchObject({ ms: 3_000 })
    expect(steps.filter((s) => s.kind === 'claude.write').map((s) => s.kind === 'claude.write' && s.sessions)).toEqual([['a'], ['b']])
    expect(byId('PR1c').checks).toEqual([
      { id: 'ring', kind: 'ring', dim: 'P2', page: 'claude', expect: ['a', 'b'], after: 'back', timed: true },
    ])
  })

  it("PR5 and PR5c pick the Claude app's room, with it in front, before Orca comes to the front", () => {
    for (const id of ['PR5', 'PR5c']) {
      const s = byId(id)
      expect(s.world, id).toEqual({ front: 'claude' })
      const pick = s.steps.findIndex((step) => step.kind === 'pick' && step.page === 'claude')
      expect(pick, id).toBeGreaterThanOrEqual(0)
      expect(s.steps.findIndex((step) => step.kind === 'front' && step.app === 'orca'), id).toBeGreaterThan(pick)
    }
  })

  it("PR5b takes the Pro Home from a's room once the ring is listed, then 4 s with no touch before Orca comes to the front, and looks for Home before and after", () => {
    const s = byId('PR5b')
    expect(s.world).toEqual({ front: 'claude' })
    const listedAt = s.steps.findLastIndex((step) => step.kind === 'wait' && step.until !== undefined)
    const home = s.steps.findIndex((step) => step.kind === 'home')
    const front = s.steps.findIndex((step) => step.kind === 'front' && step.app === 'orca')
    expect(home).toBeGreaterThan(listedAt)
    expect(s.steps.some((step) => step.kind === 'pick')).toBe(false)
    expect(s.steps.slice(home, front).reduce((sum, step) => sum + (step.kind === 'wait' ? step.ms : 0), 0)).toBeGreaterThanOrEqual(4_000)
    expect(s.checks.map((c) => [c.kind === 'screen' ? c.view : undefined, c.at])).toEqual([['tabs', 'home'], ['tabs', 'landed']])
  })

  it("PR5c expects what the round does: the face on o1 after Orca's front, and on the Pro Orca's room on o1 at the look", () => {
    expect(byId('PR5c').checks).toEqual([
      { id: 'focus', kind: 'focus', dim: 'D2', session: 'o1', after: 'orca' },
      { id: 'room', kind: 'screen', dim: 'P1', tab: 'app', tabId: 'orca', agent: 'o1', at: 'landed' },
    ])
  })

  it("PR5c's front and its look come within 4 s of the swipe", () => {
    const steps = byId('PR5c').steps
    const from = steps.findIndex((s) => s.label === 'touched')
    const to = steps.findIndex((s) => s.label === 'landed')
    const ms = steps.slice(from, to).reduce((sum, s) => sum + (s.kind === 'wait' ? s.ms : 0), 0)
    expect(ms).toBeLessThan(4_000)
  })
})
