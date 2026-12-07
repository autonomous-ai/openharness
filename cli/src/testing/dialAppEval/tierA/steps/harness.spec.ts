// Tier A's Harness agent turns (harness.ts): the core's cards for its turn, handed to the devices as the real core hands
// them (lib/commander.ts emit), and the Harness agent's id and page as the checks read them.
import { describe, expect, it, vi } from 'vitest'
import type { CorePorts, DevicesPort } from '../../../../core/api.js'
import { claudeSession } from '../../catalog.js'
import { agentIdOf, pageId, sessionPages, type Scenario, type SessionDef } from '../../types.js'
import type { TierAWorld } from '../world.js'
import { harnessSteps } from './harness.js'

const h1: SessionDef = { key: 'h1', app: 'claude', harness: true, id: '00000000-0000-4000-8d00-000000006831', title: 'Eval H1',
  cwd: '/work/eval-h1', ageMs: 0 }
const a = claudeSession('a', 0)

/** The world as the step sees it: its sessions and the devices' port, whose cards are recorded. */
function worldOf(card: DevicesPort['card'] | null): TierAWorld {
  const sessions = [h1, a]
  const session = (key: string) => sessions.find((s) => s.key === key)!
  return { scenario: { id: 'spec', sessions } as unknown as Scenario, session, agentId: (key: string) => agentIdOf(session(key)),
    ports: { devices: card ? { card } : null } as unknown as CorePorts } as unknown as TierAWorld
}

describe("tier A's Harness agent turns", () => {
  it("a Harness agent's id is its own, and its page is Harness's", () => {
    expect([agentIdOf(h1), sessionPages(h1), pageId('harness')]).toEqual([h1.id, ['harness'], 'harness'])
  })

  it("a turn's start is a processing card, and its end the done and summary cards with its last answer", async () => {
    const card = vi.fn<DevicesPort['card']>()
    const world = worldOf(card)
    await harnessSteps['harness.turn'](world, { kind: 'harness.turn', session: 'h1', event: 'start' })
    await harnessSteps['harness.turn'](world, { kind: 'harness.turn', session: 'h1', event: 'end', lastAnswer: 'Eval answer.' })
    expect(card.mock.calls.map(([frame]) => frame)).toEqual([
      { type: 'commander_event', agentId: h1.id, payload: { kind: 'processing', text: 'Working' } },
      { type: 'commander_event', agentId: h1.id, payload: { kind: 'done', text: 'done' } },
      { type: 'commander_event', agentId: h1.id, payload: { kind: 'summary', text: 'Eval answer.', recap: 'Eval answer.' } },
    ])
  })

  it("a failed turn's end is the error card alone, as the core sends one", async () => {
    const card = vi.fn<DevicesPort['card']>()
    await harnessSteps['harness.turn'](worldOf(card), { kind: 'harness.turn', session: 'h1', event: 'error' })
    expect(card.mock.calls.map(([frame]) => frame)).toEqual([
      { type: 'commander_event', agentId: h1.id, payload: { kind: 'error', text: 'It stopped with an error.' } },
    ])
  })

  it('a turn of a session that is no Harness agent throws: no core card is about it', async () => {
    await expect(harnessSteps['harness.turn'](worldOf(vi.fn()), { kind: 'harness.turn', session: 'a', event: 'start' }))
      .rejects.toThrow(/not a Harness agent/)
  })

  it('with the devices stopped the card reaches nobody, as the core sends it to no devices process', async () => {
    await expect(harnessSteps['harness.turn'](worldOf(null), { kind: 'harness.turn', session: 'h1', event: 'start' })).resolves.toBeUndefined()
  })
})
