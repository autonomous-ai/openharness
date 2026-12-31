/**
 * Chief speaks up only to somebody at the desk that the Pro stands on (devices/harness-pro/docs/chief.md): what an agent asks while nobody is there waits for the first touch of the
 * computer's keyboard or mouse. And to somebody who is there it speaks as they pause: not while they type, nor while people talk near the Pro (brain/moment.ts). The world of
 * chief.e2e.ts, with a keyboard that is touched as the story says.
 */
import { describe, expect, it } from 'vitest'
import { BETA, ChiefDay } from './harness/chiefDay.js'
import { REAL_CLAUDE, type ChiefWorld } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

describe.skipIf(!REAL_CLAUDE)('An empty desk', () => {
  let world: ChiefWorld, site = ''
  const { asks, tellIfFailed } = new ChiefDay((day) => { ({ world, site } = day) })

  it('is not spoken to, and whoever comes back to it is, as they touch the keyboard', async () => {
    tellIfFailed()
    await world.daemon.desk(30 * 60_000)
    const since = world.pro.heard.length
    await asks(site, 'All 31 checks pass. The beta is ready. Should I open it tonight?', BETA)
    await until('Chief to see that nobody is there', () => world.why().includes('they are away') || null, 60_000, 200)
    // Longer than the pause of a minute after which it speaks to somebody who is.
    await new Promise((done) => setTimeout(done, 75_000))
    expect(world.pro.heard).toHaveLength(since)
    const touched = Date.now()
    await world.daemon.desk()
    const told = await world.pro.says(since, 15_000, 'what waited')
    console.log(`first sound ${told.began - touched} ms after the touch: ${told.text}`)
    expect(told.text).toMatch(/beta/i)
    expect(told.began - touched).toBeLessThan(10_000)
  }, 300_000)
})

describe.skipIf(!REAL_CLAUDE)('Somebody at work', () => {
  let world: ChiefWorld, site = ''
  const { asks, tellIfFailed } = new ChiefDay((day) => { ({ world, site } = day) })
  const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
  /** They are at the desk until that is so, and type where it says so. */
  const works = async (keys: number, isOver: () => boolean, most: number): Promise<void> => {
    for (const end = Date.now() + most; !isOver() && Date.now() < end;) { await world.daemon.desk(0, { keys }); await pause(5_000) }
  }
  const holds = (why: string) => (): boolean => world.why().includes(why)

  it('is let be while they type, and spoken to as they stop', async () => {
    tellIfFailed()
    const since = world.pro.heard.length, began = Date.now()
    await world.daemon.desk(0, { keys: 5 })
    const asking = asks(site, 'All 31 checks pass. The beta is ready. Should I open it tonight?', BETA)
    await works(5, () => Date.now() - began > 45_000, 60_000)
    await asking
    await works(5, holds('they are typing: it waits for a break'), 60_000)
    expect(world.why()).toContain('they are typing: it waits for a break')
    expect(world.pro.heard).toHaveLength(since)
    const stopped = Date.now(), told = await world.pro.says(since, 45_000, 'what waited')
    console.log(`first sound ${told.began - stopped} ms after the last key: ${told.text}`)
    expect(told.text).toMatch(/beta/i)
    const next = world.pro.heard.length
    world.tell('Yes.')
    await world.pro.says(next)
  }, 300_000)

  it('is let be while people talk near the Pro, and spoken to once they are through', async () => {
    tellIfFailed()
    world.pro.voices(true)
    const since = world.pro.heard.length
    await world.daemon.desk()
    await asks(site, 'The labels are printed. Should I stick them on tonight?', { ...BETA, question: 'Stick the labels on tonight?', spoken: 'The labels are printed. Stick them on tonight?', facts: ['The labels are printed'] })
    // They had just answered that agent: what it asks waits until they are at something else.
    await world.elsewhere()
    await works(0, holds('people talk near the Pro'), 120_000)
    expect(world.why()).toContain('people talk near the Pro: it waits until they are through')
    expect(world.pro.heard).toHaveLength(since)
    world.pro.voices(false)
    const quiet = Date.now()
    await works(0, () => world.pro.heard.length > since, 90_000)
    const told = await world.pro.says(since, 1_000, 'what waited')
    console.log(`first sound ${told.began - quiet} ms after the voices: ${told.text}`)
    expect(told.text).toMatch(/label/i)
    const next = world.pro.heard.length
    world.tell('Nope.')
    const off = await world.pro.says(next)
    expect(off.text).toBe("I won't disturb you now.")
    // They go on with what they were at.
    const after = world.pro.heard.length
    await works(5, () => false, 60_000)
    expect(world.pro.heard).toHaveLength(after)
  }, 400_000)
})
