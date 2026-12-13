// Tier A's steps on the dial: a tap, a swipe, a stroke, a pick of a page, the Pro's Home, and its cable pulled and plugged
// in again, each the dial's own gesture (the round's frames, the Pro's touches on its glass), done before the step ends;
// and frames lost on the link to it.
import { pageId } from '../../types.js'
import type { StepHandler } from '../world.js'

export const dialSteps: { tap: StepHandler<'tap'>; swipe: StepHandler<'swipe'>; stroke: StepHandler<'stroke'>; pick: StepHandler<'pick'>;
  home: StepHandler<'home'>; unplug: StepHandler<'unplug'>; replug: StepHandler<'replug'>; lose: StepHandler<'lose'> } = {
  tap: async (world, step) => { await world.dial.tap(world.agentId(step.session)) },
  // On the round the rest that opens the session after a swipe is the cable's own timer: the step only turns the dial.
  swipe: async (world, step) => { await world.dial.swipe(world.agentId(step.session)) },
  stroke: async (world) => { await world.dial.stroke() },
  pick: async (world, step) => { await world.dial.pick(pageId(step.page)) },
  home: async (world) => { await world.dial.home() },
  unplug: async (world) => { await world.dial.unplug() },
  replug: async (world) => { await world.dial.replug() },
  lose: async (world, step) => { world.dial.lose(step.t, step.count ?? 1) },
}
