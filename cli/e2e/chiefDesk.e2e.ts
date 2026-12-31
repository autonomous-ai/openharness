/**
 * Chief speaks up only to somebody at the desk that the Pro stands on (devices/harness-pro/docs/chief.md): what an agent asks while nobody is there waits for the first touch of the
 * computer's keyboard or mouse. The world of chief.e2e.ts, with a keyboard that is touched as the story says.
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
