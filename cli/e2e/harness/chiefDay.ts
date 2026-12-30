/**
 * One person with Chief and an agent called site, for stories told one after another in one world (chief.e2e.ts, chiefWords.e2e.ts):
 * the world is opened before the first and closed after the last, and each begins with a light that nothing waits behind.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, onTestFailed } from 'vitest'
import { StoryMind } from './chiefMind.js'
import type { Heard } from './chiefPro.js'
import { ChiefWorld, type WorldOptions } from './chiefWorld.js'

export const BETA = { kind: 'ship', question: 'Open the beta to everyone tonight?', options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to everyone tonight?', facts: ['All 31 checks pass'] }

export class ChiefDay {
  world!: ChiefWorld
  site = ''
  readonly story = new StoryMind()

  /** Made in a `describe`, whose stories it is for. [opened]: once the world is there, before the first of them. */
  constructor(opened: (day: ChiefDay) => void, options: WorldOptions = {}) {
    beforeAll(async () => {
      this.world = await ChiefWorld.start(options)
      this.world.relay.mind = this.story.mind
      this.site = await this.world.agent('site')
      await this.world.plug()
      opened(this)
    }, 180_000)
    // Whatever became of the one before it: one that fails is one that is red.
    beforeEach(async () => {
      const { story, world } = this
      for (const list of [story.brings, story.hears, story.settles]) list.length = 0
      world.relay.mind = story.mind
      world.pro.hold = false
      // A talk that is on holds back what the agents bring, for twenty seconds of silence.
      world.pro.hangUp()
      for (const { agent, options, how } of world.decisions()) if (!how || how === 'later') world.desk.window.send('message', { agentId: agent, content: options[0] })
      try { await world.pro.light(0, 30_000) } catch (error) {
        console.log(`---- what still waits before the next story\n${JSON.stringify(world.decisions().slice(-3), null, 1)}\n---- why\n${world.why(14)}\n---- asked\n${world.relay.looks.slice(-4).map((look) => `[${look.session}] ${look.asked.slice(-700)}`).join('\n\n')}`)
        throw error
      }
    })
    afterEach(() => { expect(this.world.pro.broken, 'the contract on the cable').toEqual([]) })
    afterAll(async () => { await this.world?.close() })
  }

  /** What a story that fails looked like, from every side. */
  readonly tellIfFailed = (): void => onTestFailed(() => {
    const { pro, relay, log } = this.world, { messages } = pro.dial
    console.log(`---- the Pro\nheard ${JSON.stringify(pro.heard)}\nrefused ${JSON.stringify(pro.refused)}\nwaited ${messages.filter((m) => m.t === 'chief.list').map((m) => m.total).join(' ')}\nframes ${messages.map((m) => String(m.t)).filter((t) => t.startsWith('chief') || t.startsWith('voice')).join(' ')}`)
    console.log(`---- what Chief did, and why\n${this.world.why()}`)
    console.log(`---- asked of the model\n${relay.looks.slice(-6).map((look) => `[${look.session}] ${look.asked.slice(-900)}`).join('\n\n')}`)
    console.log(`---- daemon log\n${log.split('\n').filter((line) => /chief|voice|think|talk|tools|listen|inject|submit|question|turn\]/i.test(line)).slice(-60).join('\n')}`)
  })
  /** An agent asks something only the person can answer, and the light shows it. */
  readonly asks = async (agent: string, words: string, open: typeof BETA, waiting = 1): Promise<void> => {
    this.story.brings.push({ when: words, open })
    await this.world.goesOn(agent, words)
    await this.world.pro.light(waiting)
  }
  /** They want to hear what waits. */
  readonly tapped = async (): Promise<Heard> => {
    const { pro } = this.world, since = pro.heard.length
    pro.tap()
    return pro.says(since)
  }
  /** What is heard after the person said [words], and how long it took to begin. */
  readonly answered = async (words: string): Promise<Heard & { after: number }> => {
    const { pro } = this.world, since = pro.heard.length, at = Date.now()
    this.world.tell(words)
    const heard = await pro.says(since)
    return { ...heard, after: heard.began - at }
  }
  /** For a while nothing more happens to the agent. */
  readonly nothingSent = async (agent: string, before: number): Promise<void> => {
    await new Promise((done) => setTimeout(done, 1_500))
    expect(this.world.allGiven(agent).slice(before)).toEqual([])
  }
}
