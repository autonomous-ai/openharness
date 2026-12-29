// Tier A's dial steps (dial.ts): a tap, a swipe, a stroke, a pick and the Pro's Home reach the daemon as the firmware's
// frames, and the cable pulled and plugged in again is what the devices' fleet sees of a real one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CableDecoder, CableType } from '../../../../cable/cableFrame.js'
import { claudeSessions } from '../../catalog.js'
import { agentIdOf, type Scenario } from '../../types.js'
import type { TierADial } from '../dial.js'
import { LoopbackDial } from '../loopbackDial.js'
import type { TierAWorld } from '../world.js'
import { dialSteps } from './dial.js'

const sessions = claudeSessions(['a', 'b'])

/** The world as the dial steps see it: its dial and its sessions. */
function worldOf(dial: TierADial): TierAWorld {
  const session = (key: string) => sessions.find((s) => s.key === key)!
  return { scenario: { id: 'spec', sessions } as unknown as Scenario, dial, session, agentId: (key: string) => agentIdOf(session(key)) } as unknown as TierAWorld
}

/** The fleet's side of the port: what the dial sent, decoded, and whether the port was closed under it. */
async function opened(dial: LoopbackDial) {
  const heard: Array<Record<string, unknown>> = []
  const closed: string[] = []
  const decoder = new CableDecoder()
  const port = await dial.cable.open!('/dev/eval-dial', (chunk) => decoder.feed(chunk, (frame) => {
    if (frame.type === CableType.Json) heard.push(JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<string, unknown>)
  }), (why) => closed.push(why))
  return { port, heard, closed }
}

// The dial's refresh task runs on a timer: virtual, so none outlives the case.
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe("tier A's dial steps", () => {
  it('tap sends agent.open and swipe sends focus for the session\'s id', async () => {
    const dial = new LoopbackDial(() => Date.now())
    const world = worldOf(dial)
    await dialSteps.replug(world, { kind: 'replug' })
    const { heard } = await opened(dial)
    await dialSteps.tap(world, { kind: 'tap', session: 'a' })
    await dialSteps.swipe(world, { kind: 'swipe', session: 'b' })
    expect(heard).toEqual([
      { t: 'agent.open', agentId: agentIdOf(sessions[0]!) },
      { t: 'focus', agentId: agentIdOf(sessions[1]!) },
    ])
  })

  it("pick sends app.pick with the page's wire id: tmux as itself, the ChatGPT app's as codex", async () => {
    const dial = new LoopbackDial(() => Date.now())
    const world = worldOf(dial)
    await dialSteps.replug(world, { kind: 'replug' })
    const { heard } = await opened(dial)
    await dialSteps.pick(world, { kind: 'pick', page: 'tmux' })
    await dialSteps.pick(world, { kind: 'pick', page: 'chatgpt' })
    expect(heard).toEqual([{ t: 'app.pick', app: 'tmux' }, { t: 'app.pick', app: 'codex' }])
  })

  it('unplug closes the port and replug lets discovery find it again', async () => {
    const dial = new LoopbackDial(() => Date.now())
    const world = worldOf(dial)
    await dialSteps.replug(world, { kind: 'replug' })
    expect(await dial.cable.discover!()).toHaveLength(1)
    const { port, closed } = await opened(dial)
    await dialSteps.unplug(world, { kind: 'unplug' })
    expect([port.isOpen, closed.length]).toEqual([false, 1])
    expect(await dial.cable.discover!()).toEqual([])
    await expect(dial.cable.open!('/dev/eval-dial', () => {}, () => {})).rejects.toThrow()
    await dialSteps.replug(world, { kind: 'replug' })
    expect(await dial.cable.discover!()).toHaveLength(1)
    expect((await opened(dial)).port.isOpen).toBe(true)
  })

  it("each step is the dial's own gesture, a stroke its stroke(), and ends only once the gesture has", async () => {
    // A gesture that takes a second of virtual time, as the Pro's touches do.
    const asked: string[] = []
    const gesture = (name: string) => (...args: unknown[]): Promise<void> => {
      asked.push([name, ...args].join(' '))
      return new Promise((resolve) => { setTimeout(resolve, 1_000) })
    }
    const dial = Object.fromEntries(['tap', 'swipe', 'stroke', 'pick', 'home', 'unplug', 'replug']
      .map((name) => [name, gesture(name)])) as unknown as TierADial
    const world = worldOf(dial)
    const steps = [
      dialSteps.tap(world, { kind: 'tap', session: 'a' }),
      dialSteps.swipe(world, { kind: 'swipe', session: 'b' }),
      dialSteps.stroke(world, { kind: 'stroke' }),
      dialSteps.pick(world, { kind: 'pick', page: 'chatgpt' }),
      dialSteps.home(world, { kind: 'home' }),
      dialSteps.unplug(world, { kind: 'unplug' }),
      dialSteps.replug(world, { kind: 'replug' }),
    ]
    const ended: number[] = []
    steps.forEach((step, i) => { void step.then(() => { ended.push(i) }, () => { ended.push(i) }) })
    await vi.advanceTimersByTimeAsync(999)
    expect(asked).toEqual([`tap ${agentIdOf(sessions[0]!)}`, `swipe ${agentIdOf(sessions[1]!)}`, 'stroke', 'pick codex', 'home', 'unplug', 'replug'])
    expect(ended).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await Promise.all(steps)
    expect(ended).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  it('lose has the dial lose the next frames of the kind it names, one when it names no count', async () => {
    const lost: Array<[string, number]> = []
    const dial = { lose: (t: string, count: number) => { lost.push([t, count]) } } as unknown as TierADial
    await dialSteps.lose(worldOf(dial), { kind: 'lose', t: 'summary' })
    await dialSteps.lose(worldOf(dial), { kind: 'lose', t: 'agent', count: 2 })
    expect(lost).toEqual([['summary', 1], ['agent', 2]])
  })

  it('home on the round throws: it has no Home, so a scenario that goes there is the Pro\'s alone', async () => {
    await expect(dialSteps.home(worldOf(new LoopbackDial(() => Date.now())), { kind: 'home' })).rejects.toThrow(/no Home/)
  })
})
