/**
 * LIVE as a desk phone for agents (devices/harness-pro/docs/live-talk.md): a press on a tile picks up that agent's line, and they talk, turn by turn, in a voice of
 * its own; then the next one. What counts: each agent gets exactly what was said to it, and nobody else does; nothing goes that was not said to one; and what
 * they hear is of the agent whose tile is lit. The world of chief.e2e.ts, with several agents at once. Everybody and everything here is made up.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import type { ChiefPro, Heard } from './harness/chiefPro.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** Said in the room by somebody else, and not to the agent whose line is open. */
const ROOM = /lunch|train to|that door/i

/** Their side of it: the tiles, their words, and what they hear. */
class Live {
  readonly story = new StoryMind()
  private constructor(readonly world: ChiefWorld) {
    world.relay.mind = this.story.mind
    world.relay.whom = (heard) => (ROOM.test(heard) ? 0.04 : 0.97)
  }
  static async start(options: Parameters<typeof ChiefWorld.start>[0] = {}): Promise<Live> { return new Live(await ChiefWorld.start(options)) }
  get pro(): ChiefPro { return this.world.pro }
  /** What an agent was given, but for what a story had it work on. */
  given(agent: string): string[] { return this.world.allGiven(agent) }
  async lines(pro = this.pro): Promise<void> { await until('both to know lines', () => pro.hasLines || null, 60_000, 20) }
  async listens(agent: string, pro = this.pro): Promise<void> { await until('the microphone to be open for it', () => (pro.isListening && pro.line === agent) || null, 20_000, 10) }
  /** They press its tile and it listens. */
  async picksUp(agent: string): Promise<void> { this.pro.tile(agent); await this.listens(agent) }
  /** They say it into the line that is open, and [agent] has exactly that. */
  async says(agent: string, words: string): Promise<void> {
    const had = this.given(agent).length
    this.world.tell(words)
    await until(`it to have “${words}”`, () => this.given(agent).length > had || null, 20_000, 10)
    expect(this.given(agent).slice(had)).toEqual([words])
  }
  /** The next that is said on [agent]'s line, since the clip [since]. */
  async hears(agent: string, since: number, ms = 30_000): Promise<Heard> {
    const heard = await this.pro.says(since, ms, 'the agent to speak')
    expect(heard.to, `“${heard.text}” was said by another`).toBe(agent)
    return heard
  }
  async green(...agents: string[]): Promise<void> {
    await until(`${agents.length} green (it has ${this.pro.news.length})`, () => (agents.length === this.pro.news.length && agents.every((one) => this.pro.news.includes(one))) || null, 45_000, 20)
  }
  /** Off the line, whatever is on, and nothing said meanwhile. */
  async leaves(): Promise<void> {
    const { pro } = this
    await until('nothing to be said', () => !pro.speaking || null, 20_000, 20)
    if (pro.talk) pro.swipe('light')
    await until('the line to be closed', () => pro.talk === null || null, 30_000, 20)
  }
}

describe.skipIf(!REAL_CLAUDE)('LIVE, a desk phone for agents', () => {
  let live: Live, world: ChiefWorld, pro: ChiefPro, harbor: string, docs: string, mill: string
  beforeAll(async () => {
    live = await Live.start()
    world = live.world
    pro = world.pro
    ;[harbor, docs, mill] = await Promise.all(['harbor', 'docs', 'mill'].map((name) => world.agent(name))) as [string, string, string]
    await world.plug()
    await live.lines()
  }, 200_000)
  afterAll(async () => { await world?.close() })
  beforeEach(async () => {
    await live.leaves()
    pro.swipe('live')
    await sleep(300)
  }, 60_000)
  const failure = (): void => { onTestFailed(() => { console.log(`---- line ${pro.line}, ${pro.screen}, news ${pro.news}, refused ${JSON.stringify(pro.refused.slice(-4))}\n---- agents harbor ${harbor}, docs ${docs}, mill ${mill}\n---- heard\n${pro.heard.slice(-8).map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n---- given\n${[harbor, docs, mill].map((one) => live.given(one).slice(-5).join('\n')).join('\n--\n')}\n---- frames\n${pro.dial.messages.slice(-25).map((m) => JSON.stringify(m).slice(0, 160)).join('\n')}\n---- why\n${world.why(10)}`) }) }

  it('three turns with one agent, with one press: it gets their words as they said them, and answers in a voice of its own', async () => {
    failure()
    await live.picksUp(harbor)
    const voices = world.relay.voiced.length
    for (const words of ['How far are you with the map?', 'Then do the harbor first.', 'Good, and call me when it is done.']) {
      const since = pro.heard.length, sent = pro.sentTo.length
      await live.says(harbor, words)
      const at = Date.now()
      const { text } = await live.hears(harbor, since)
      console.log(`“${words}” · “${text}” ${Date.now() - at} ms after it had it`)
      expect(text).toContain(words.replace(/[.?]$/, ''))
      expect(pro.sentTo.slice(sent).map(({ to }) => to)).toEqual([harbor])
      // No press in between: it listens again by itself.
      await live.listens(harbor)
    }
    expect(new Set(world.relay.voiced.slice(voices).map(({ voice }) => voice)).size, 'one voice for one agent').toBe(1)
    expect(pro.talks.filter(({ to }) => to === harbor), 'one line for all of it').toHaveLength(1)
    expect([...live.given(docs), ...live.given(mill)]).toEqual([])
  }, 120_000)

  it('another tile pressed in the middle of a sentence: each gets its own words, and nobody the other\'s', async () => {
    failure()
    const [atHarbor, atDocs] = [live.given(harbor).length, live.given(docs).length]
    await live.picksUp(harbor)
    world.backend.speech = 'Put the crane on the left and'
    pro.press()
    await sleep(700)
    pro.tile(docs)
    await live.listens(docs)
    await live.says(docs, 'Read the second chapter again.')
    await until('the first to have what was said to it', () => live.given(harbor).length > atHarbor || null, 20_000, 20)
    await sleep(2_000)
    expect(live.given(harbor).slice(atHarbor)).toEqual(['Put the crane on the left and'])
    expect(live.given(docs).slice(atDocs)).toEqual(['Read the second chapter again.'])
    // They are with docs, so that one is heard, and the first turns green.
    await until('docs to answer', () => pro.heard.findLast(({ to }) => to === docs)?.text.includes('second chapter') || null, 20_000, 20)
    expect(pro.heard.filter(({ text, to }) => to === harbor && /crane/.test(text)), 'said on the other one\'s line').toEqual([])
    await until('the first to be green', () => pro.news.includes(harbor) || null, 20_000, 20)
  }, 120_000)

  it('names, orders and a yes in their words change nothing: whom they are for is the tile they pressed', async () => {
    failure()
    const had = [live.given(harbor).length, live.given(docs).length]
    for (const words of ['Tell docs to stop.', 'Docs, use the short title.', 'Hey Chief, what is waiting?', 'Yes.', 'Never mind.', 'Bye.', 'Go to auto.']) {
      if (pro.line !== mill || !pro.isListening) await live.picksUp(mill)
      const since = pro.heard.length
      await live.says(mill, words)
      await live.hears(mill, since)
      await live.listens(mill)
    }
    expect([live.given(harbor).length, live.given(docs).length], 'an agent they had not pressed').toEqual(had)
    expect(pro.mode, 'the mode of what waits').toBe('ask')
  }, 150_000)

  it('three at work at once: the one they are with is heard as it answers, the others turn green one by one, are pressed, heard and talked with', async () => {
    failure()
    const ends = await Promise.all([harbor, docs, mill].map((one) => world.works(one)))
    await until('nothing to be green', () => !pro.news.length || null, 20_000, 20)
    const chimes = pro.chimes.length
    await ends[1]!('The second chapter is shorter now.')
    await live.green(docs)
    await ends[2]!('The wheel turns again.')
    await live.green(docs, mill)
    expect(pro.chimes.slice(chimes)).toEqual([docs, mill])
    expect(pro.heard.at(-1)?.text ?? '', 'said by itself').not.toMatch(/chapter is shorter|wheel turns/)
    // A green one says what is new, and then it listens; its green is gone.
    for (const [agent, told] of [[docs, 'The second chapter is shorter now.'], [mill, 'The wheel turns again.']] as const) {
      const since = pro.heard.length
      pro.tile(agent)
      expect(pro.isListening, 'a microphone before it has said it').toBe(false)
      expect((await live.hears(agent, since)).text).toBe(told)
      await live.listens(agent)
      expect(pro.news).not.toContain(agent)
      await live.says(agent, 'Good. Go on.')
      expect((await live.hears(agent, since + 1)).text).toMatch(/Good/)
      await live.listens(agent)
    }
    // The one that still works does so, and is green as it is done: they are on another line.
    await ends[0]!('The crane stands on the left.')
    await live.green(harbor)
    expect(pro.line).toBe(mill)
  }, 180_000)

  it('a press with nothing said: it says where it stands, in a sentence, and listens', async () => {
    failure()
    const had = live.given(docs).length
    const end = await world.works(docs)
    const since = pro.heard.length
    await live.picksUp(docs)
    const at = Date.now()
    const { text } = await live.hears(docs, since)
    console.log(`with nothing said: “${text}” after ${Date.now() - at} ms`)
    expect(text.split(/[.!?](?:\s|$)/).filter(Boolean).length).toBeLessThanOrEqual(2)
    await live.listens(docs)
    await end('Done.')
    expect(live.given(docs).slice(had), 'sent for a press').toEqual([])
  }, 90_000)

  it('a press on the one that speaks stops it, and it listens; on the one that listens it closes, and what they had said goes', async () => {
    failure()
    await live.picksUp(harbor)
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    await live.says(harbor, 'Count the boats, please.')
    await until('it to speak', () => pro.isSpeaking || null, 20_000, 5)
    pro.tile(harbor)
    pro.hold = false
    await live.listens(harbor)
    // Its answer was cut: nothing of it comes again by itself.
    await sleep(2_500)
    expect(pro.speaking).toBe(false)
    const had = live.given(harbor).length
    world.backend.speech = 'Only the blue ones'
    pro.press()
    await sleep(500)
    pro.tile(harbor)
    await until('what they had said to be there', () => live.given(harbor).length > had || null, 20_000, 20)
    expect(live.given(harbor).slice(had)).toEqual(['Only the blue ones'])
  }, 90_000)

  it('a stroke up throws away what they are saying, and a press with nothing said closes the line: nothing goes', async () => {
    failure()
    const had = live.given(mill).length
    await live.picksUp(mill)
    world.backend.speech = 'Break the wheel'
    pro.press()
    await sleep(600)
    pro.strokeUp()
    await sleep(3_000)
    expect(live.given(mill).slice(had)).toEqual([])
    await live.picksUp(mill)
    await sleep(500)
    pro.tile(mill)
    expect(pro.talk).toBeNull()
    await sleep(3_000)
    expect(live.given(mill).slice(had)).toEqual([])
  }, 60_000)

  it('the room talks in the twenty seconds: nothing of it goes, and after twenty seconds without a word of theirs the line is closed', async () => {
    failure()
    await live.picksUp(harbor)
    const since = pro.heard.length
    await live.says(harbor, 'Paint the boat white.')
    await live.hears(harbor, since)
    await live.listens(harbor)
    const had = live.given(harbor).length, heard = pro.heard.length, at = Date.now()
    world.tell('Are you coming to lunch?', pro, 0.3)
    await sleep(3_000)
    if (pro.isListening) world.tell('Close that door behind you.', pro, 0.3)
    await until('the line to be closed', () => pro.talk === null || null, 60_000, 50)
    console.log(`closed ${Date.now() - at} ms after its answer, by ${pro.talks.at(-1)!.over}`)
    expect(live.given(harbor).slice(had), 'the room was sent').toEqual([])
    expect(pro.heard.slice(heard).map(({ text }) => text)).toEqual([])
  }, 90_000)

  it('its answer opens the line again by itself for a minute after their last word, and on LIVE alone; elsewhere it is green', async () => {
    failure()
    // They ask, press it off, and look at LIVE: it answers.
    await live.picksUp(docs)
    const end = await world.works(mill)
    await live.says(docs, 'Is the index done?')
    pro.tile(docs)
    const since = pro.heard.length
    expect((await live.hears(docs, since)).text).toMatch(/index done/)
    await live.listens(docs)
    // They ask once more, and go to the light: nothing is said there, and the tile is green.
    const heard = pro.heard.length
    await live.says(docs, 'And the preface?')
    pro.swipe('light')
    await live.green(docs)
    expect(pro.heard.slice(heard).filter(({ to }) => to), 'an agent on the light').toEqual([])
    // Back on LIVE it does not begin by itself: they press it.
    pro.swipe('live')
    await sleep(2_000)
    expect(pro.speaking).toBe(false)
    pro.tile(docs)
    expect((await live.hears(docs, heard)).text).toMatch(/preface/)
    await end('Nothing new.')
  }, 120_000)

  it('Chief begins nothing while they are on LIVE: what waits is on DECISIONS', async () => {
    failure()
    pro.setQuiet(false)
    live.story.brings.push({ when: 'The lamp is mended', open: { kind: 'other', topic: 'Lamp', question: 'The lamp: hang it up today?', options: ['Yes, hang it up', 'No, leave it for now'], spoken: 'The lamp is mended. Hang it up today?' } })
    const shop = await world.agent('shop'), heard = pro.heard.length
    await live.picksUp(harbor)
    await world.says(shop, 'The lamp is mended. Hang it up today?')
    await until('it to be on DECISIONS', () => pro.waiting === 1 || null, 45_000, 20)
    const since = pro.heard.length
    await live.says(harbor, 'Is the sail dry?')
    await live.hears(harbor, since)
    await sleep(8_000)
    expect(pro.heard.slice(heard).filter(({ to }) => to === undefined).map(({ text }) => text), 'Chief spoke on LIVE').toEqual([])
  }, 120_000)

  it('an agent with a question on its screen says it with its choices, and their words are its answer; a permission is never given by voice', async () => {
    failure()
    const [bar, gate] = await Promise.all([world.agent('bar'), world.agent('gate')])
    world.desk.window.send('message', { agentId: bar, content: '!ask' })
    await until('it to be green', () => pro.news.includes(bar) || null, 45_000, 20)
    const since = pro.heard.length, before = world.desk.window.frames.length
    pro.tile(bar)
    expect((await live.hears(bar, since)).text).toMatch(/tea.*coffee/i)
    await live.listens(bar)
    world.tell('Coffee')
    await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === bar && JSON.stringify(frame).includes('you chose Coffee'), 45_000, 'the agent to go on with Coffee', before)
    await live.leaves()
    pro.swipe('live')

    world.desk.window.send('message', { agentId: gate, content: '!permit touch opened' })
    await until('that one to be green', () => pro.news.includes(gate) || null, 45_000, 20)
    const asked = pro.heard.length, frames = world.desk.window.frames.length
    pro.tile(gate)
    const told = (await live.hears(gate, asked)).text
    console.log(`a permission prompt: “${told}”`)
    expect(told).toMatch(/computer/i)
    await live.listens(gate)
    world.tell('Yes.')
    await sleep(6_000)
    expect(world.desk.window.frames.slice(frames).filter((frame) => frame.agentId === gate && /ran touch opened/.test(JSON.stringify(frame))), 'a permission given by voice').toEqual([])
  }, 180_000)

  it('one that is offline says so, and nothing is kept for it', async () => {
    failure()
    const gone = await world.agent('gone')
    await live.picksUp(gone)
    const since = pro.heard.length
    await live.says(gone, 'Are you there?')
    await live.hears(gone, since)
    await live.listens(gone)
    await world.desk.window.request('agent_delete', { agentId: gone }, 30_000).catch(() => {})
    await sleep(1_500)
    const heard = pro.heard.length
    if (!pro.isListening || pro.line !== gone) pro.tile(gone)
    await until('the microphone', () => pro.isListening || null, 15_000, 20)
    world.tell('Water the plants.')
    const { text } = await pro.says(heard, 30_000)
    console.log(`to one that is gone: “${text}”`)
    expect(text).toMatch(/offline|did(?: not|n't) reach|gone/i)
  }, 120_000)

  it('has broken no word of the contract', () => { expect(pro.broken).toEqual([]) })
})

describe.skipIf(!REAL_CLAUDE)('LIVE, over a restart, and with a Pro that knows no lines', () => {
  it('each agent has a voice of its own that is not Chief\'s, and keeps it', async () => {
    const live = await Live.start(), { world, pro } = live
    try {
      const agents = await Promise.all(['one', 'two', 'three', 'four'].map((name) => world.agent(name)))
      await world.plug()
      await live.lines()
      const voiceOf = async (agent: string, words: string): Promise<string> => {
        await live.picksUp(agent)
        const since = pro.heard.length, voices = world.relay.voiced.length
        await live.says(agent, words)
        await live.hears(agent, since)
        await live.listens(agent)
        return [...new Set(world.relay.voiced.slice(voices).map(({ voice }) => voice))].join()
      }
      const first: string[] = []
      for (const agent of agents) first.push(await voiceOf(agent, 'What do you do?'))
      expect(new Set(first).size, `${first}`).toBe(agents.length)
      await live.leaves()
      const since = pro.dial.messages.length
      await world.daemon.stop()
      await world.daemon.start()
      await world.reconnect()
      await pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
      await sleep(3_000)
      pro.swipe('live')
      const later: string[] = []
      for (const agent of [...agents].reverse()) later.unshift(await voiceOf(agent, 'And now?'))
      expect(later).toEqual(first)
      const chief = world.relay.voiced.filter(({ voice }) => !first.includes(voice))
      console.log(`${agents.length} agents, ${new Set(first).size} voices, and ${new Set(chief.map(({ voice }) => voice)).size} of Chief's`)
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 240_000)

  it('a Pro from before lines records a note, its agent has it, and the answer is spoken; what they say next goes to that agent', async () => {
    const live = await Live.start({ pro: { lines: null } }), { world, pro } = live
    onTestFailed(() => { console.log(`---- heard\n${pro.heard.map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n---- why\n${world.why(12)}`) })
    try {
      const barge = await world.agent('barge')
      await world.plug()
      expect(pro.hasLines).toBe(false)
      pro.swipe('live')
      world.backend.speech = 'How deep is the canal?'
      const ends = pro.note(barge), since = pro.heard.length
      await sleep(500)
      ends()
      await until('it to have that', () => live.given(barge).length || null, 30_000, 20)
      expect(live.given(barge)[0]).toContain('How deep is the canal?')
      const { text, to } = await pro.says(since, 45_000)
      expect(text).toMatch(/how deep is the canal/i)
      expect(to).toBeUndefined()
      expect(pro.news, 'green tiles on a Pro that knows none').toEqual([])
      expect(pro.dial.messages.filter(({ t }) => t === 'chief.news')).toEqual([])
      await until('it to listen', () => pro.isListening || null, 15_000, 20)
      world.tell('And how wide?')
      await until('it to have that too', () => live.given(barge).length > 1 || null, 20_000, 20)
      expect(live.given(barge)[1]).toContain('And how wide?')
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 180_000)
})
