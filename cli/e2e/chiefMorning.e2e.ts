/**
 * The first minute of a morning. Harness started again in the evening, or the computer did, with the Pro unplugged: Chief reads the agents
 * all the same, and what one of them asked in the night is in the first sentence they hear.
 */
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const HOUR = 60 * 60_000

describe.skipIf(!REAL_CLAUDE)('A morning', () => {
  let world: ChiefWorld, docs: string, site: string
  const story = new StoryMind()
  beforeAll(async () => {
    world = await ChiefWorld.start({ clock: true })
    world.relay.mind = story.mind
    ;[docs, site] = [await world.agent('docs'), await world.agent('site')]
  }, 120_000)
  afterAll(async () => { await world?.close() })

  it('Harness started again with no Pro there: what an agent asked since is in the first sentence', async () => {
    onTestFailed(() => { console.log(`${world.why(14)}\n---- daemon\n${world.log.split('\n').filter((line) => /chief|devices|harnessd\]/.test(line)).slice(-30).join('\n')}`) })
    await world.plug()
    await world.unplug()
    await world.daemon.restart()
    await world.reconnect()
    story.brings.push({ when: 'The poster is ready', open: { kind: 'ship', topic: 'The poster', question: 'Put the poster up?', options: ['Yes', 'Not yet'], spoken: 'The poster is ready. Put it up?' } })
    await world.goesOn(site, 'The poster is ready and every check passed. Should I put it up?')
    await until('Chief to have read it', () => world.decisions().some((d) => d.question.includes('poster') && !d.how) || null, 60_000, 100)
    world.later(8 * HOUR)
    // They sit down, and write to an agent.
    world.desk.window.send('message', { agentId: docs, content: 'Good morning.' })
    await world.given(docs, 'Good morning')
    const since = world.pro.heard.length
    await world.plug()
    expect((await world.pro.says(since, 30_000, 'Chief to say something')).text).toMatch(/poster/i)
  }, 180_000)
})
