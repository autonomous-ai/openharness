// Tier A's Harness agent turns: the cards the core hands the devices for one (core/api.ts DevicesPort card), as
// lib/commander.ts emits them: `processing` as the turn starts, and at its end `done`, then the `summary` whose recap and
// text are the last answer, a short one being both. A failed turn ends in the `error` card alone, as the core's funnel
// and its cloud agents send it (core/turns/funnel.ts, core/agents/cloud.ts).
import type { StepHandler } from '../world.js'

export const harnessSteps: { 'harness.turn': StepHandler<'harness.turn'> } = {
  'harness.turn': async (world, step) => {
    if (!world.session(step.session).harness) throw new Error(`${world.scenario.id}: ${step.session} is not a Harness agent`)
    const agentId = world.agentId(step.session)
    // With the devices stopped the core sends its cards to no devices process.
    const card = (payload: Record<string, unknown>): void => world.ports.devices?.card({ type: 'commander_event', agentId, payload })
    if (step.event === 'start') {
      card({ kind: 'processing', text: 'Working' })
      return
    }
    if (step.event === 'error') {
      card({ kind: 'error', text: 'It stopped with an error.' })
      return
    }
    const said = step.lastAnswer ?? ''
    card({ kind: 'done', text: 'done' })
    card({ kind: 'summary', text: said, recap: said })
  },
}
