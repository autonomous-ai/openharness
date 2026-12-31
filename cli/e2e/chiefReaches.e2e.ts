/**
 * Chief reaches out by himself, as somebody at the desk sees and hears it: a Pro with its real firmware (harness/realPro.ts), the real daemon, the
 * real devices and Chief's own process. When he begins, whether the microphone is open after it, whether their answer reaches the agent, when it
 * comes again and when it does not. Each story has a world of its own, and one that fails tells what happened when. What the Pro alone knows of
 * (quiet, its other screens, an update, a computer that sleeps) is in chiefReachesPro.e2e.ts.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { asked, said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer } from './harness/chiefRelay.js'
import { BY_ITS_LEAD, ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro } from './harness/realPro.js'

const MINUTE = 60_000
/** A clock that moves on by no more than this has not slept. */
const STEP_S = 10
/** A thing that only they can decide: what the agent writes, and what Chief makes of it. */
const matter = (topic: string, question: string) => ({
  topic, question, words: `${topic}: all is ready. ${question}`, open: { kind: 'ship', topic, question: `${topic}: ${question}`, options: ['Yes', 'Not now'], spoken: `${topic}. ${question}` },
})
type Matter = ReturnType<typeof matter>
const PHONE = matter('Phone prices', 'Put them up today?'), BUTTON = matter('Button edge', 'Use the longer one?'), LAMP = matter('Lamp', 'Hang it up tonight?')
const decides = (look: Parameters<typeof asked>[0]): Answer => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }]

/** Somebody at a desk, with three agents and a Pro, at a computer where nobody can tell when the keyboard was touched, as on Windows and Linux: what they do is known by their prompts and
 *  by their touches of the Pro. */
/** What waits is gathered for twenty seconds, and then he waits for a pause of theirs, for two minutes in all at most. */
const BEGINS_MS = 140_000
/** One question that comes back: its topic was heard the first time. */
const COMES_BACK = /still waiting for an answer\. Want to hear the question\?$/
class Desk {
  private readonly from = Date.now()
  private readonly log: string[] = []
  /** How far the computer's clock was moved on. */
  private moved = 0
  private isAside = false
  site = ''
  shop = ''
  lamp = ''
  /** The one that they type to themselves: it asks nothing. */
  own = ''
  private constructor(readonly world: ChiefWorld, readonly mind: StoryMind, readonly pro: RealPro) {}

  static async start(): Promise<Desk> {
    const world = await ChiefWorld.start({ clock: true })
    const mind = new StoryMind([PHONE, BUTTON, LAMP].map(({ words, open }) => ({ when: words, open })), [{ when: /^(?:yes|put|order|hang)/i, answer: decides }, { when: /orders/i, answer: ['Four came in this morning.'] }])
    world.relay.mind = mind.mind
    const desk = new Desk(world, mind, await RealPro.open(world))
    try {
      ;[desk.site, desk.shop, desk.lamp, desk.own] = [await world.agent('site'), await world.agent('shop'), await world.agent('lamp'), await world.agent('notes')]
      await desk.pro.plug()
      await until('the light', () => desk.pro.screen.page === 'chief' || null, 60_000, 50)
      // They are there: they type to an agent that has no question for them.
      world.desk.window.send('message', { agentId: desk.own, content: 'Good morning.' })
    } catch (error) {
      await desk.close()
      throw error
    }
    return desk
  }
  async close(): Promise<void> { await this.pro.close(); await this.world.close() }

  note(text: string): void { this.pro.note(`== ${text}`); this.log.push(`${((Date.now() - this.from + this.moved) / 1_000).toFixed(1).padStart(8)} ${text}`) }
  told(): string { return `${this.log.join('\n')}\n---- the Pro\n${this.pro.log.slice(-60).join('\n')}\n---- why\n${this.world.why(24)}` }
  /** So much later on the computer. It takes itself for one that slept, and for one that they woke. */
  later(minutes: number, what: string): void {
    this.note(`-- ${what}`)
    this.world.later(minutes * MINUTE)
    this.moved += minutes * MINUTE
  }
  /** The same with them at the computer: they write to an agent every few minutes. */
  async worksOn(minutes: number, what: string): Promise<void> {
    this.note(`-- ${what}`)
    for (let at = 0; at < minutes * 60; at += STEP_S) {
      if (at % 300 === 0) this.world.desk.window.send('message', { agentId: this.own, content: 'Go on.' })
      this.world.later(STEP_S * 1_000)
      this.moved += STEP_S * 1_000
      await sleep(250)
    }
  }
  /** A finger that moves to DECISIONS, or back: somebody is there. On LIVE they are with their agents, and Chief would begin nothing. */
  touches(what: string): void { this.note(what); this.pro.swipe(this.isAside ? 'left' : 'right'); this.isAside = !this.isAside }

  private get isOpen(): boolean { return this.pro.screen.mic && !this.pro.screen.note }
  get heard(): string[] { return this.pro.heard.filter(({ ok }) => ok).map(({ text }) => text) }
  given(agent = this.site): string[] { return this.world.allGiven(agent) }
  async has(agent: string, words: string): Promise<void> { await this.world.given(agent, words); this.note(`the agent has “${words}”`) }

  /** The agent ends its turn with that question. */
  async asks(agent: string, of: Matter): Promise<void> { await (await this.works(agent))(of) }
  /** Another agent gave it something to do: of the one that they type to he begins nothing. */
  async works(agent: string): Promise<(of: Matter) => Promise<void>> {
    const says = await this.world.works(agent, undefined, BY_ITS_LEAD)
    return async ({ words }) => { await says(words); this.note(`an agent asks: “${words}”`) }
  }
  /** He begins, within [ms], and listens as soon as he has said it. */
  async reaches(ms: number, n = this.pro.heard.length, from = Date.now()): Promise<{ text: string; afterMs: number }> {
    const clip = await until('him to begin', () => this.pro.heard[n] ?? null, ms, 20)
    this.note(`he begins after ${((clip.began - from) / 1_000).toFixed(1)} s: “${clip.text}”`)
    expect(clip.ok, 'heard to its end').toBe(true)
    await until('the microphone to be open', () => this.isOpen || null, 1_500, 10)
    return { text: clip.text, afterMs: clip.began - from }
  }
  /** The agent has asked, and they go on to another: of one they are with he says nothing. */
  async reachesAsTheyLeave(...of: Matter[]): Promise<{ text: string; afterMs: number }> {
    const from = Date.now(), n = this.pro.heard.length
    await this.world.leaves(...of.map(({ topic }) => topic))
    this.note('they write to another agent')
    return this.reaches(60_000, n, from)
  }
  /** They say [words], and hear his answer. '' where he has none within [ms]. */
  async says(words: string, ms = 20_000): Promise<string> {
    await until('him to listen', () => this.isOpen || null, 20_000, 10)
    const n = this.pro.heard.length
    this.note(`they say “${words}”`)
    await this.pro.says(words)
    const clip = await until('an answer', () => this.pro.heard[n] ?? null, ms, 20).catch(() => undefined)
    if (!clip) return ''
    this.note(`he says “${clip.text}”`)
    await until('him to be done', () => this.isOpen || !this.pro.screen.talk || null, 20_000, 20)
    return clip.text
  }
  /** Nobody says anything, and the talk is over by itself. */
  async rests(): Promise<void> {
    await until('the talk to be over', () => !this.pro.screen.talk || null, 45_000, 50)
    // Chief knows that too, before the clock is moved on.
    await sleep(1_500)
    this.note('the talk is over')
  }
  /** Nothing is heard for so long. */
  async isStill(seconds: number): Promise<void> {
    const n = this.pro.heard.length
    await sleep(seconds * 1_000)
    expect(this.pro.heard.slice(n).map(({ text }) => text), `heard in ${seconds} s`).toEqual([])
    this.note(`nothing for ${seconds} s`)
  }
  /** From "Got a minute?" on: the question, their answer, and that the agent has it. */
  async settles(opening: string, { question }: Matter, answer: string, agent = this.site): Promise<void> {
    expect(opening.includes(question) ? opening : await this.says('Yes.')).toContain(question)
    expect(await this.says(answer)).toMatch(SAYS_SENT)
    await this.has(agent, answer.replace(/^Yes, |\.$/g, ''))
  }
}

describe.skipIf(!REAL_CLAUDE || !process.env.PRO_SIM)('Chief reaches out, on a Pro with its real firmware', () => {
  const story = (name: string, tell: (desk: Desk) => Promise<void>) => it.concurrent(name, async () => {
    const desk = await Desk.start()
    let isRight = false
    try {
      await tell(desk)
      isRight = true
    } finally {
      if (!isRight || process.env.SHOW) console.log(`==== ${name}\n${desk.told()}`)
      await desk.close()
    }
  }, 420_000)

  story('to somebody who sits there while the Pro rests: twenty seconds after an agent asked, in a pause of theirs that is a minute at most, and never again once it is answered', async (desk) => {
    await desk.asks(desk.site, PHONE)
    const { text, afterMs } = await desk.reachesAsTheyLeave(PHONE)
    expect(text).toMatch(/phone prices/i)
    expect(afterMs).toBeGreaterThan(18_000)
    expect(afterMs).toBeLessThan(65_000)
    await desk.settles(text, PHONE, 'Yes, put them up.')
    await desk.rests()
    desk.later(11, 'eleven minutes later')
    await desk.isStill(20)
    desk.later(65, 'over an hour later')
    await desk.isStill(20)
  })

  // The microphone that opens after his own words had counted as their coming back: "There you are.", a minute later, and nobody had moved. And as they
  // did come back and touched the Pro, he began under their finger, where a Pro takes nothing, and tried again a minute later (2026-12-30).
  story('to an empty room: once, and once more as they come back and touch the Pro', async (desk) => {
    const asks = await desk.works(desk.site)
    desk.later(12, 'nobody has touched anything for twelve minutes')
    await desk.isStill(8)
    await asks(PHONE)
    // With no sign of them for ten minutes he waits two more for one.
    const first = await desk.reaches(170_000)
    expect(first.afterMs).toBeGreaterThan(110_000)
    await desk.rests()
    await desk.isStill(75)
    desk.touches('they are back, and touch the Pro')
    const { text, afterMs } = await desk.reaches(10_000)
    expect(afterMs).toBeLessThan(5_000)
    expect(text).toMatch(/phone prices/i)
    await desk.settles(text, PHONE, 'Yes, put them up.')
  })

  story('to nobody after two hours, and at once as they come back', async (desk) => {
    const asks = await desk.works(desk.site)
    desk.later(125, 'nobody has touched anything for two hours')
    await asks(PHONE)
    await desk.isStill(45)
    desk.touches('they are back, and touch the Pro')
    const { text } = await desk.reaches(10_000)
    await desk.settles(text, PHONE, 'Yes, put them up.')
  })

  story('not into a talk of theirs: a minute after it', async (desk) => {
    desk.note('they tap the light')
    desk.pro.tap()
    expect(await desk.says('How many orders came in?')).toContain('Four')
    await desk.asks(desk.site, PHONE)
    expect(await desk.says('And how many orders now?')).toContain('Four')
    await desk.rests()
    // With no sign of them after it, two minutes at most.
    const { text, afterMs } = await desk.reaches(BEGINS_MS)
    expect(afterMs).toBeGreaterThan(55_000)
    await desk.settles(text, PHONE, 'Yes, put them up.')
  })

  story('while they talk with a colleague: none of that is an answer, and it is once more there as they touch the Pro', async (desk) => {
    desk.world.relay.whom = (heard) => /lunch|table|coming/i.test(heard) ? 0.03 : 0.9
    await desk.asks(desk.site, PHONE)
    await desk.reachesAsTheyLeave(PHONE)
    for (const words of ['Are you coming for lunch?', 'Yes, I am coming.']) expect(await desk.says(words, 5_000), words).toBe('')
    await desk.rests()
    expect(desk.given()).toEqual([])
    desk.later(11, 'eleven minutes later')
    await desk.isStill(20)
    desk.touches('they touch the Pro')
    const { text } = await desk.reaches(10_000)
    await desk.settles(text, PHONE, 'Yes, put them up.')
  })

  story('and to “Got a minute?” they say nothing, and work on: once more by himself after ten minutes', async (desk) => {
    await desk.asks(desk.site, PHONE)
    await desk.reachesAsTheyLeave(PHONE)
    await desk.rests()
    const n = desk.heard.length
    await desk.worksOn(8, 'they work on for eight minutes')
    expect(desk.heard.slice(n)).toEqual([])
    desk.note('nothing in all that time')
    await desk.worksOn(6, 'and six more')
    const { text } = await desk.reaches(BEGINS_MS, n)
    expect(text, 'the second time: who waits').toMatch(COMES_BACK)
    await desk.settles(text, PHONE, 'Yes, put them up.')
  })

  for (const words of ['Later.', 'No.', "I'm in a meeting."]) {
    story(`and to “Got a minute?” they say “${words}”: not within ten minutes, and as they come back after that`, async (desk) => {
      await desk.asks(desk.site, PHONE)
      await desk.reachesAsTheyLeave(PHONE)
      expect(await desk.says(words)).not.toBe('')
      await desk.rests()
      expect(desk.given()).toEqual([])
      desk.later(8, 'eight minutes later')
      await desk.isStill(12)
      desk.touches('they touch the Pro')
      await desk.isStill(20)
      desk.later(12, 'twelve minutes after that')
      // The clock jumped, so its cable is opened anew: a touch meanwhile is lost.
      await desk.isStill(20)
      desk.touches('they are back, and touch the Pro')
      const { text } = await desk.reaches(20_000)
      expect(text).toMatch(/phone prices|still waiting/i)
      await desk.settles(text, PHONE, 'Yes, put them up.')
    })
  }

  story('and to “Got a minute?” they say “In ten minutes.”: not after eight, and by himself after eleven', async (desk) => {
    await desk.asks(desk.site, PHONE)
    await desk.reachesAsTheyLeave(PHONE)
    expect(await desk.says('In ten minutes.')).not.toBe('')
    await desk.rests()
    expect(desk.given()).toEqual([])
    desk.later(8, 'eight minutes later')
    await desk.isStill(12)
    desk.touches('they touch the Pro')
    await desk.isStill(20)
    desk.later(3, 'eleven minutes after it')
    const { text } = await desk.reaches(BEGINS_MS)
    expect(text, 'the second time: who waits').toMatch(COMES_BACK)
    await desk.settles(text, PHONE, 'Yes, put them up.')
  })

  story('with three at once, in one breath; one that is settled at the keyboard meanwhile is not asked', async (desk) => {
    const all = [[PHONE, desk.site, 'Yes, put them up.'], [BUTTON, desk.shop, 'Yes, use it.'], [LAMP, desk.lamp, 'Yes, hang it up.']] as const
    await Promise.all(all.map(([of, agent]) => desk.asks(agent, of)))
    const { text } = await desk.reachesAsTheyLeave(PHONE, BUTTON, LAMP)
    expect(text).toMatch(/three/i)
    const one = await desk.says('Yes.'), first = all.find(([of]) => one.includes(of.question))!
    expect(first, one).toBeDefined()
    const [second, gone] = all.filter((of) => of !== first) as [(typeof all)[number], (typeof all)[number]]
    desk.mind.settles.push({ when: 'as you like it best', is: 'answered', option: 0 })
    desk.note(`at the keyboard: ${gone[0].topic} is settled`)
    desk.world.desk.window.send('message', { agentId: gone[1], content: 'Go on with that one as you like it best.' })
    await desk.world.given(gone[1], 'as you like it best')
    await sleep(2_000)
    const next = await desk.says(first[2])
    expect(next).toMatch(SAYS_SENT)
    expect(next).toContain(second[0].question)
    expect(await desk.says(second[2])).toMatch(SAYS_SENT)
    await desk.has(first[1], first[2].replace(/^Yes, |\.$/g, ''))
    await desk.has(second[1], second[2].replace(/^Yes, |\.$/g, ''))
    await desk.rests()
    expect(desk.heard.filter((words) => words.includes(gone[0].question))).toEqual([])
    desk.later(65, 'over an hour later')
    await desk.isStill(12)
    desk.touches('they touch the Pro')
    await desk.isStill(20)
  })
})
