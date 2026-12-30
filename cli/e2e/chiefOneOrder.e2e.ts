/**
 * One order, said once: it goes. Somebody gave one for two minutes and four times over (2026-12-30): the recognizer had written the agent's name as other
 * words, in which two others were heard, and "Yeah. Send it." was refused as the order had been. A real daemon, Chief's process and Claude Code; the model
 * behind that is played, and takes the right agent, as the real one did.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const AGENTS = ['packIce First Painter Lead', 'Ponies', 'Garden monitor seeds'] as const, [ICE] = AGENTS
const QUESTION = "Send it to packIce's Lead anyway?"

describe.skipIf(!REAL_CLAUDE)('An order whose name was heard as other words', () => {
  let world: ChiefWorld
  const story = new StoryMind(), ids = new Map<string, string>()
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind
    for (const [i, id] of (await Promise.all(AGENTS.map((name) => world.agent(name)))).entries()) ids.set(AGENTS[i]!, id)
    await world.plug()
    // It takes the right one each time, and asks where that is refused.
    for (const when of [/pan ice first opinion/, /pony is/, /send it/i]) story.hears.push({
      when, goesOn: true,
      answer: (look) => look.results.length ? [QUESTION] : [{ use: 'tell', input: { agents: [ICE], message: said(look), words: said(look) } }],
    })
  }, 200_000)
  beforeEach(() => world.pro.hangUp())
  afterEach(() => { expect(world.pro.broken, 'the contract on the cable').toEqual([]) })
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => {
    console.log(`---- the Pro heard\n${world.pro.heard.slice(-6).map(({ text }) => text).join('\n')}\n---- why\n${world.why(6)}`)
    console.log(`---- what the model was asked last\n${world.relay.of('talk').slice(-3).map(({ asked }) => asked.slice(-700)).join('\n-----\n')}`)
  })
  /** What each agent was given so far that no story typed. */
  const given = (): string[] => AGENTS.flatMap((name) => world.allGiven(ids.get(name)!).map((text) => `${name}: ${text.split('\n')[0]}`))
  const say = async (words: string): Promise<string> => {
    const { pro } = world, since = pro.heard.length, ends = pro.ended
    world.tell(words)
    await until(`an end to “${words}”`, () => (world.isOver && (pro.heard.length > since || pro.ended > ends)) || null, 45_000, 25)
    return pro.heard.slice(since).map(({ text }) => text).join(' ')
  }
  /** What the agents have got since [before], once it is there. */
  const got = async (before: string[]): Promise<string[]> => { await new Promise((done) => setTimeout(done, 1_500)); return given().slice().filter((line) => !before.includes(line)) }

  it('goes to the one whose whole name is nearest to it, at once, and to nobody that a word further on sounds like', async () => {
    failure()
    const before = given(), heard = await say('Tell the pan ice first opinion to work on this: it is full of seeds from the gardens.')
    expect(await got(before), `heard “${heard}”`).toEqual([`${ICE}: Work on this: it is full of seeds from the gardens.`])
    expect(heard).toMatch(SAYS_SENT)
  })

  it('and where it sounds like another, Chief asks, and "Yeah. Send it." sends it', async () => {
    failure()
    const before = given(), asks = await say('Tell the pony is to work on the fence until Friday')
    expect(asks).toContain(QUESTION)
    expect(await got(before), 'nothing goes before they have said so').toEqual([])
    const turns = world.relay.of('talk').length, heard = await say('Yeah. Send it.')
    expect(await got(before), `heard “${heard}”`).toEqual([`${ICE}: Work on the fence until Friday.`])
    expect(heard).toMatch(SAYS_SENT)
    expect(world.relay.of('talk').length, 'their yes is code\'s: the model is not asked what it means').toBe(turns)
  })
})
