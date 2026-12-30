/**
 * LIVE as a desk phone for agents (devices/harness-pro/docs/live-talk.md): they press a tile, say it, and press it again; the agent answers in a voice of its own.
 * What counts: each agent gets exactly what was said to it between two presses, whole, and nobody else does; the microphone is open at no other time; and what
 * they hear is of the agent whose tile is lit. The world of chief.e2e.ts, with several agents at once. Everybody and everything here is made up.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import type { ChiefPro, Heard } from './harness/chiefPro.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** Their side of it: the tiles, their words, and what they hear. */
class Live {
  readonly story = new StoryMind()
  private constructor(readonly world: ChiefWorld) {
    world.relay.mind = this.story.mind
    // Nobody judges here whose words they are: the two presses say so. Who asks all the same is told that they are the room's.
    world.relay.whom = () => 0.02
  }
  static async start(options: Parameters<typeof ChiefWorld.start>[0] = {}): Promise<Live> { return new Live(await ChiefWorld.start(options)) }
  get pro(): ChiefPro { return this.world.pro }
  /** What an agent was given, but for what a story had it work on. */
  given(agent: string): string[] { return this.world.allGiven(agent) }
  async lines(pro = this.pro): Promise<void> { await until('both to know lines', () => pro.hasLines || null, 60_000, 20) }
  /** They press its tile, and the microphone is open for it. A green one says first what is new: a press more. */
  async opens(agent: string, pro = this.pro): Promise<void> {
    pro.tile(agent)
    if (!pro.isListening) { await sleep(450); pro.tile(agent) }
    await until('the microphone to be open for it', () => (pro.isListening && pro.line === agent) || null, 5_000, 10)
  }
  /** They press its tile, say it, and press it again: [agent] has exactly that, and the microphone is shut. */
  async says(agent: string, words: string): Promise<void> {
    const had = this.given(agent).length
    await this.opens(agent)
    this.world.tell(words)
    await sleep(500)
    this.pro.tile(agent)
    expect(this.pro.isListening, 'open behind the second press').toBe(false)
    await until(`it to have “${words}”`, () => this.given(agent).length > had || null, 20_000, 10)
    expect(this.given(agent).slice(had)).toEqual([words])
  }
  /** They press its tile, say something that no list of what it was given has, as it is one of the stand-in's own orders, and press again. */
  private async orders(agent: string, order: string): Promise<void> {
    await this.opens(agent)
    this.world.tell(order)
    await sleep(500)
    this.pro.tile(agent)
  }
  /** They have it work, by a word on LIVE, until it ends its turn with what the function is given. They are with it from there on. */
  works(agent: string): Promise<(text: string) => Promise<void>> { return this.world.works(agent, undefined, '', (order) => this.orders(agent, order)) }
  /** They have it ask something on its screen, by a word on LIVE. */
  asks(agent: string, order = '!ask'): Promise<void> { return this.orders(agent, order) }
  /** Its answer, since the clip [since]: what it says on the way to that ("considering: ...", as the stand-in for an engine tells) is a sentence of its own.
   *  Whoever else speaks in between, [alone], is a fault. */
  async hears(agent: string, since: number, ms = 30_000, alone = true): Promise<Heard> {
    const heard = await until('the agent to answer', () => this.pro.heard.slice(since).find(({ to, text }) => to === agent && !/^considering: /.test(text)) ?? null, ms, 20)
    if (alone) expect(this.pro.heard.slice(since, this.pro.heard.indexOf(heard)).filter(({ to }) => to !== agent), 'another spoke in between').toEqual([])
    return heard
  }
  async answers(agent: string, since: number, ms = 30_000): Promise<string> { return (await this.hears(agent, since, ms, false)).text }
  /** Their tiles are green, whatever others are. */
  async green(...agents: string[]): Promise<void> {
    await until(`${agents.length} to be green (${this.pro.news.length} are)`, () => agents.every((one) => this.pro.news.includes(one)) || null, 45_000, 20)
    // What it ended with is read a moment after it stopped, and nobody presses that fast.
    await sleep(400)
  }
  /** Nothing of theirs is new. */
  async heardAll(...agents: string[]): Promise<void> {
    for (const agent of agents.filter((one) => this.pro.news.includes(one))) {
      const since = this.pro.heard.length
      this.pro.tile(agent)
      await this.answers(agent, since)
    }
    await until('none of them to be green', () => !agents.some((one) => this.pro.news.includes(one)) || null, 20_000, 20)
    await this.leaves()
    this.pro.swipe('live')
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

  it('three turns with one agent: it gets their words as they said them, and answers in a voice of its own; the microphone is open from press to press alone', async () => {
    failure()
    const opened = pro.opened.length, voices = new Set<string>()
    for (const words of ['How far are you with the map?', 'Then do the harbor first.', 'Good, and call me when it is done.']) {
      const since = pro.heard.length, sent = pro.sentTo.length
      await live.says(harbor, words)
      const at = Date.now(), { text } = await live.hears(harbor, since)
      console.log(`“${words}” · “${text}” ${Date.now() - at} ms after it had it`)
      expect(text).toContain(words.replace(/[.?]$/, ''))
      expect(pro.sentTo.slice(sent).map(({ to }) => to)).toEqual([harbor])
      voices.add(world.relay.voiced.findLast((one) => one.text === text)!.voice)
      // Whatever is said in the room now, nobody hears it.
      await sleep(2_500)
      expect(pro.isListening).toBe(false)
    await until('the line to be over', () => pro.talk === null || null, 10_000, 20)
    }
    expect(pro.opened.length - opened, 'opened by itself').toBe(3)
    expect(voices.size, 'one voice for one agent').toBe(1)
    expect([...live.given(docs), ...live.given(mill)]).toEqual([])
  }, 120_000)

  // The owner, 2026-12-30: "it cuts me off in mid-sentence".
  it('they stop in the middle of a sentence and think, for five seconds and for nine: it is one, whole, and goes with the second press', async () => {
    failure()
    const had = live.given(harbor).length
    await live.opens(harbor)
    world.backend.speech = 'Put the lighthouse … on the north side, … and paint it white.'
    for (const seconds of [5, 9, 1]) {
      pro.press(true)
      await sleep(seconds * 1_000)
      expect(live.given(harbor).slice(had), 'sent before they were done').toEqual([])
      expect(pro.isListening, 'shut before they were done').toBe(true)
    }
    pro.tile(harbor)
    await until('it to have that', () => live.given(harbor).length > had || null, 20_000, 20)
    await sleep(2_500)
    expect(live.given(harbor).slice(had)).toEqual(['Put the lighthouse on the north side, and paint it white.'])
  }, 60_000)

  it('another tile pressed in the middle of a sentence: each gets its own words, and nobody the other\'s', async () => {
    failure()
    const [atHarbor, atDocs] = [live.given(harbor).length, live.given(docs).length]
    await live.opens(harbor)
    world.tell('Put the crane on the left and')
    await sleep(700)
    pro.tile(docs)
    await until('the microphone of the next', () => (pro.isListening && pro.line === docs) || null, 5_000, 10)
    world.tell('Read the second chapter again.')
    await sleep(500)
    pro.tile(docs)
    await until('both to have theirs', () => (live.given(harbor).length > atHarbor && live.given(docs).length > atDocs) || null, 20_000, 20)
    await sleep(2_000)
    expect(live.given(harbor).slice(atHarbor)).toEqual(['Put the crane on the left and'])
    expect(live.given(docs).slice(atDocs)).toEqual(['Read the second chapter again.'])
    // They are with docs, so that one is heard, and the first turns green.
    await until('docs to answer', () => pro.heard.findLast(({ to }) => to === docs)?.text.includes('second chapter') || null, 20_000, 20)
    expect(pro.heard.filter(({ text, to }) => to === harbor && /crane/.test(text)), 'said while they were with another').toEqual([])
    await until('the first to be green', () => pro.news.includes(harbor) || null, 20_000, 20)
  }, 120_000)

  it('names, orders and a yes in their words change nothing: whom they are for is the tile they pressed', async () => {
    failure()
    const had = [live.given(harbor).length, live.given(docs).length]
    for (const words of ['Tell docs to stop.', 'Docs, use the short title.', 'Hey Chief, what is waiting?', 'Yes.', 'Yes.', 'Never mind.', 'Bye.', 'Go to auto.']) {
      const since = pro.heard.length
      await live.says(mill, words)
      await live.answers(mill, since)
    }
    expect([live.given(harbor).length, live.given(docs).length], 'an agent they had not pressed').toEqual(had)
    expect(pro.mode, 'the mode of what waits').toBe('ask')
  }, 150_000)

  it('three at work at once: the one they are with says it by itself, the others turn green one by one, are pressed and heard, and talked with by a press more', async () => {
    failure()
    await live.heardAll(docs, mill, harbor)
    // One after the other, and they stay with the last.
    const atDocs = await live.works(docs), atMill = await live.works(mill), atHarbor = await live.works(harbor), ends = [atHarbor, atDocs, atMill]
    await ends[1]!('The second chapter is shorter now.')
    await live.green(docs)
    await ends[2]!('The wheel turns again.')
    await live.green(docs, mill)
    expect(pro.heard.at(-1)?.text ?? '', 'said by itself').not.toMatch(/chapter is shorter|wheel turns/)
    const since = pro.heard.length
    await ends[0]!('The crane stands on the left.')
    expect(await live.answers(harbor, since)).toBe('The crane stands on the left.')
    expect(pro.news, 'green while they are with it').not.toContain(harbor)
    for (const [agent, told] of [[docs, 'The second chapter is shorter now.'], [mill, 'The wheel turns again.']] as const) {
      const since = pro.heard.length
      pro.tile(agent)
      expect(pro.isListening, 'a microphone for a green one').toBe(false)
      expect((await live.hears(agent, since)).text).toBe(told)
      await sleep(600)
      expect([pro.isListening, pro.news.includes(agent)]).toEqual([false, false])
      await live.says(agent, 'Good. Go on.')
      expect(await live.answers(agent, since + 1)).toMatch(/Good/)
    }
  }, 180_000)

  it('a press on the one that speaks: it stops, and they talk; a green one is cut off the same way', async () => {
    failure()
    await live.heardAll(harbor, docs)
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    await live.says(harbor, 'Count the boats, please.')
    await until('it to speak', () => pro.isSpeaking || null, 20_000, 5)
    pro.tile(harbor)
    expect([pro.isSpeaking, pro.isListening, pro.line]).toEqual([false, true, harbor])
    const had = live.given(harbor).length
    world.tell('Only the blue ones.')
    await sleep(500)
    pro.tile(harbor)
    await until('it to have that', () => live.given(harbor).length > had || null, 20_000, 20)
    expect(live.given(harbor).slice(had)).toEqual(['Only the blue ones.'])
    const end = await live.works(docs)
    await live.opens(harbor)
    pro.strokeUp()
    await end('The index is done, all forty pages of it.')
    await live.green(docs)
    pro.tile(docs)
    await until('it to say what is new', () => (pro.isSpeaking && pro.line === docs) || null, 15_000, 5)
    await sleep(500)
    pro.tile(docs)
    expect([pro.isSpeaking, pro.isListening]).toEqual([false, true])
    world.tell('Print it.')
    await sleep(500)
    pro.tile(docs)
    await until('it to have that', () => live.given(docs).at(-1) === 'Print it.' || null, 20_000, 20)
  }, 120_000)

  it('two presses with nothing said between them, a stroke up, and two quick taps by habit: nothing goes to anybody, and nobody says a word', async () => {
    failure()
    const had = live.given(mill).length, heard = pro.heard.length
    await live.opens(mill)
    await sleep(1_500)
    pro.tile(mill)
    expect(pro.isListening).toBe(false)
    await until('the line to be over', () => pro.talk === null || null, 10_000, 20)
    await sleep(3_500)
    await live.opens(mill)
    world.tell('Break the wheel.')
    await sleep(600)
    pro.strokeUp()
    await sleep(3_500)
    expect(live.given(mill).slice(had)).toEqual([])
    expect(pro.heard.slice(heard).map(({ text }) => text)).toEqual([])
    // Twice by habit is once: it is open, and they talk.
    pro.tile(mill)
    await sleep(120)
    pro.tile(mill)
    expect(pro.isListening).toBe(true)
    world.tell('Oil the wheel.')
    await sleep(500)
    pro.tile(mill)
    await until('it to have that', () => live.given(mill).length > had || null, 20_000, 20)
    expect(live.given(mill).slice(had)).toEqual(['Oil the wheel.'])
  }, 60_000)

  it('its answer comes by itself while they are with it on LIVE; from another screen, or while they are with another, it is green', async () => {
    failure()
    await live.heardAll(docs, mill)
    const since = pro.heard.length
    await live.says(docs, 'Is the index done?')
    expect((await live.hears(docs, since)).text).toMatch(/index done/)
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
  }, 120_000)

  it('Chief begins nothing while they are on LIVE: what waits is on DECISIONS, and told once they are at the light', async () => {
    failure()
    pro.setQuiet(false)
    live.story.brings.push({ when: 'The lamp is mended', open: { kind: 'other', topic: 'Lamp', question: 'The lamp: hang it up today?', options: ['Yes, hang it up', 'No, leave it for now'], spoken: 'The lamp is mended. Hang it up today?' } })
    const shop = await world.agent('shop'), heard = pro.heard.length
    await world.says(shop, 'The lamp is mended. Hang it up today?')
    await live.says(harbor, 'Is the sail dry?')
    await live.answers(harbor, heard)
    await until('it to be on DECISIONS', () => pro.waiting === 1 || null, 45_000, 20)
    await sleep(8_000)
    // Whoever waits for them is green, and Chief does not say it here.
    expect(pro.news).toContain(shop)
    expect(pro.heard.slice(heard).filter(({ to }) => to === undefined).map(({ text }) => text), 'Chief spoke on LIVE').toEqual([])
    const at = pro.heard.length
    pro.swipe('light')
    expect((await pro.says(at, 60_000, 'Chief to begin at the light')).to).toBeUndefined()
    pro.setQuiet(true)
  }, 180_000)

  it('an agent with a question on its screen says it with its choices, and their words are its answer, also words of their own; a permission is never given by voice', async () => {
    failure()
    for (const [name, words] of [['bar', 'Coffee'], ['inn', 'Hot chocolate']] as const) {
      const bar = await world.agent(name), before = world.desk.window.frames.length
      await live.asks(bar)
      pro.swipe('light')
      await live.green(bar)
      pro.swipe('live')
      await sleep(400)
      const since = pro.heard.length
      pro.tile(bar)
      expect(await live.answers(bar, since)).toMatch(/tea.*coffee/i)
      await live.opens(bar)
      world.tell(words)
      await sleep(500)
      pro.tile(bar)
      await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === bar && new RegExp(`you chose ${words}`, 'i').test(JSON.stringify(frame)), 45_000, `the agent to go on with ${words}`, before)
    }
    const gate = await world.agent('gate')
    const asks = world.desk.window.next((frame) => frame.type === 'commander_question' && frame.agentId === gate, 45_000, 'the prompt on its screen')
    world.desk.window.send('message', { agentId: gate, content: '!permit touch opened' })
    await asks
    await sleep(1_500)
    const frames = world.desk.window.frames.length, yes = pro.heard.length
    await live.opens(gate)
    world.tell('Yes.')
    await sleep(500)
    pro.tile(gate)
    const told = await live.answers(gate, yes)
    console.log(`“Yes.” to a permission: “${told}”`)
    await sleep(5_000)
    expect(world.desk.window.frames.slice(frames).filter((frame) => frame.agentId === gate && /ran touch opened/.test(JSON.stringify(frame))), 'a permission given by voice').toEqual([])
    expect(told).toMatch(/computer/i)
  }, 240_000)

  // Its question stands in the conversation about a second before its screen is read.
  it('a question that comes right behind the green is told as well, also where they had pressed already', async () => {
    failure()
    const cafe = await world.agent('cafe'), since = pro.heard.length
    await live.asks(cafe)
    pro.swipe('decisions')
    await sleep(300)
    pro.swipe('live')
    await live.opens(harbor)
    pro.strokeUp()
    await until('it to be green', () => pro.news.includes(cafe) || null, 45_000, 5)
    pro.tile(cafe)
    await live.answers(cafe, since)
    await until('its question to be told, or to be green', () => pro.heard.slice(since).some(({ text }) => /tea.*coffee/i.test(text)) || pro.news.includes(cafe) || null, 15_000, 20)
    if (!pro.heard.slice(since).some(({ text }) => /tea.*coffee/i.test(text))) {
      await sleep(500)
      const next = pro.heard.length
      pro.tile(cafe)
      expect(await live.answers(cafe, next)).toMatch(/tea.*coffee/i)
    }
    await live.opens(cafe)
    const before = world.desk.window.frames.length
    world.tell('Tea')
    await sleep(500)
    pro.tile(cafe)
    await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === cafe && /you chose Tea/.test(JSON.stringify(frame)), 45_000, 'the agent to go on with tea', before)
  }, 120_000)

  it('its tile does not turn green while its answer is on its way to them, and what they say to Chief right behind a line is Chief\'s', async () => {
    failure()
    world.relay.voice.delayMs = 700
    onTestFinished(() => { world.relay.voice.delayMs = 0 })
    await live.heardAll(docs)
    const from = pro.dial.messages.length, since = pro.heard.length
    await live.says(docs, 'Is the last page set?')
    await live.answers(docs, since)
    expect(pro.dial.messages.slice(from).filter((m) => m.t === 'chief.news' && (m.ids as string[]).includes(docs)), 'green for a moment').toEqual([])
    const had = live.given(docs).length
    await live.opens(docs)
    world.tell('And the index too.')
    await sleep(500)
    pro.tile(docs)
    pro.touch()
    await until('Chief to listen', () => (pro.isListening && pro.line === null) || null, 15_000, 10)
    world.tell('What waits?')
    await until('docs to have its words', () => live.given(docs).length > had || null, 20_000, 20)
    await until('Chief to have answered', () => pro.heard.at(-1)?.to === undefined || null, 20_000, 20)
    expect(live.given(docs).slice(had)).toEqual(['And the index too.'])
  }, 90_000)

  it('a long message with code, paths and a hash is said in a few plain words; without the model by how it begins and what it asks', async () => {
    failure()
    const long = (n: number): string => `The harbor map is redrawn, part ${n}. ${'The piers stand where they were, and the depth lines come from the new survey. '.repeat(24)}\n\n\`\`\`ts\nexport const depth = (at: number): number => table[at] ?? 0\n\`\`\`\n\nChanged: src/map/depth.ts, src/map/piers.ts (commit 81fe2c4d9a). Shall I print it on the large sheet?`
    live.story.phones.push({ when: 'part 1', said: 'The map is redrawn, with the new depths. Shall I print it on the large sheet?' })
    const { mind } = world.relay
    onTestFinished(() => { world.relay.mind = mind })
    for (const [n, isOut] of [[1, false], [2, true]] as const) {
      // The model of the talk gives nothing to that.
      if (isOut) world.relay.mind = (look) => (JSON.stringify(look.request.system ?? '').includes('is on the phone with you') ? { status: 500 } as never : mind(look))
      const end = await live.works(docs)
      pro.swipe('light')
      await end(long(n))
      await live.green(docs)
      pro.swipe('live')
      await sleep(400)
      const since = pro.heard.length, at = Date.now()
      pro.tile(docs)
      const { text } = await live.hears(docs, since)
      console.log(`${long(n).length} letters${isOut ? ', the model out' : ''}: “${text}” after ${Date.now() - at} ms`)
      expect(text).toMatch(/large sheet\?$/)
      expect(text).not.toMatch(/depth\.ts|81fe2c|=>|src\/|\`/)
      expect(text.length).toBeLessThan(270)
      await live.leaves()
      pro.swipe('live')
    }
  }, 120_000)

  it('they swipe away in the middle of a sentence: what they had said goes to that agent, and the microphone is shut', async () => {
    failure()
    const had = live.given(mill).length
    await live.opens(mill)
    world.tell('Oil the big wheel.')
    await sleep(600)
    pro.swipe('decisions')
    expect(pro.isListening).toBe(false)
    await until('the line to be over', () => pro.talk === null || null, 10_000, 20)
    await until('it to have that', () => live.given(mill).length > had || null, 20_000, 20)
    expect(live.given(mill).slice(had)).toEqual(['Oil the big wheel.'])
    await sleep(3_000)
    expect(pro.speaking).toBe(false)
  }, 60_000)

  it('a yes on a line is that agent\'s, though Chief had just asked them something; and on the light it is nobody\'s of LIVE', async () => {
    failure()
    const yard = await world.agent('yard')
    live.story.brings.push({ when: 'The gate is painted', open: { kind: 'other', topic: 'Gate', question: 'The gate: close it tonight?', options: ['Yes, close it', 'No, leave it open'], spoken: 'The gate is painted. Close it tonight?' } })
    pro.swipe('light')
    await world.says(yard, 'The gate is painted. Close it tonight?')
    const row = await until('it to wait', () => pro.rows.find(({ topic }) => topic === 'Gate') ?? null, 45_000, 20)
    const since = pro.heard.length
    pro.pick(row.id)
    expect((await pro.says(since, 20_000)).text).toMatch(/Close it tonight/)
    const had = live.given(yard).length
    await live.says(docs, 'Yes.')
    await live.answers(docs, since)
    expect(live.given(yard).slice(had), 'an answer to Chief\'s question by a word to docs').toEqual([])
    // Back on the light, a yes is to no question that was asked before the line: it is put again.
    const atDocs = live.given(docs).length
    pro.swipe('light')
    pro.touch()
    await until('Chief to listen', () => pro.isListening || null, 15_000, 20)
    world.tell('Yes.')
    await sleep(4_000)
    expect(live.given(docs).slice(atDocs), 'sent to the agent of LIVE from the light').toEqual([])
    expect(live.given(yard).slice(had).filter((text) => !/Close it|close it/.test(text))).toEqual([])
  }, 120_000)

  it('one that is at work gets their words too, once, and answers them', async () => {
    failure()
    const kiln = await world.agent('kiln'), end = await world.works(kiln)
    // Green or not, they press until they can talk.
    await live.opens(kiln)
    const since = pro.heard.length, sent = pro.sentTo.length
    world.tell('Use the grey clay.')
    await sleep(500)
    pro.tile(kiln)
    await sleep(3_000)
    console.log(`to one at work: “Sent” ${pro.sentTo.length - sent} times, it says “${pro.heard.slice(since).map(({ text }) => text).join(' ')}”`)
    await end('The first pot is done.')
    await until('it to have that', () => live.given(kiln).length || null, 45_000, 20)
    await sleep(3_000)
    expect(live.given(kiln)).toEqual(['Use the grey clay.'])
    await until('its answer, said or green', () => pro.heard.slice(since).some(({ text }) => /grey clay/.test(text)) || pro.news.includes(kiln) || null, 30_000, 20)
  }, 120_000)

  it('a question that they answer on the line is answered: its row goes, and nobody asks them again; one that they only heard waits, and Chief does not begin with it', async () => {
    failure()
    const [barn, loft] = await Promise.all([world.agent('barn'), world.agent('loft')])
    for (const [name, thing] of [['Ladder', 'The ladder is back'], ['Trunk', 'The trunk is open']] as const) {
      live.story.brings.push({ when: thing, open: { kind: 'other', topic: name, question: `${thing}: leave it there?`, options: ['Yes, leave it', 'No, move it'], spoken: `${thing}. Leave it there?` } })
    }
    pro.setQuiet(true)
    const atBarn = await live.works(barn), atLoft = await live.works(loft)
    await live.opens(harbor)
    pro.strokeUp()
    pro.swipe('light')
    await Promise.all([atBarn('The ladder is back. Leave it there?'), atLoft('The trunk is open. Leave it there?')])
    await until('both to wait', () => (['Ladder', 'Trunk'].every((one) => pro.rows.some(({ topic }) => topic === one))) || null, 60_000, 20)
    pro.swipe('live')
    await live.green(barn, loft)
    const since = pro.heard.length
    pro.tile(barn)
    expect(await live.answers(barn, since)).toMatch(/ladder/i)
    await live.says(barn, 'No, move it.')
    await until('that row to be gone', () => !pro.rows.some(({ topic }) => topic === 'Ladder') || null, 45_000, 20)
    // The other one is heard, and they leave.
    const next = pro.heard.length
    await sleep(500)
    pro.tile(loft)
    expect(await live.answers(loft, next)).toMatch(/trunk/i)
    pro.setQuiet(false)
    const heard = pro.heard.length
    pro.swipe('light')
    await sleep(15_000)
    expect(pro.rows.some(({ topic }) => topic === 'Trunk'), 'it waits no more').toBe(true)
    expect(pro.heard.slice(heard).map(({ text }) => text).filter((text) => /trunk|ladder/i.test(text)), 'told again by Chief').toEqual([])
    expect(live.given(loft)).toEqual([])
    pro.setQuiet(true)
  }, 180_000)

  it('green is whom they called on LIVE, with what came of it, and whoever waits for their decision; never one that is only done with what they typed, or with what others gave it', async () => {
    failure()
    const [clerk, scout, pump, quill, helper] = await Promise.all(['clerk', 'scout', 'pump', 'quill', 'helper'].map((name) => world.agent(name))) as [string, string, string, string, string]
    live.story.brings.push({ when: 'The shelf is empty', open: { kind: 'other', topic: 'Shelf', question: 'The shelf is empty: fill it?', options: ['Yes, fill it', 'No, leave it'], spoken: 'The shelf is empty. Fill it?' } })
    await live.heardAll(harbor, docs, mill)
    pro.setQuiet(true)
    const from = pro.dial.messages.length, mine = [clerk, scout, pump, quill, helper], greens = (since: number): Set<string> => new Set(pro.dial.messages.slice(since).filter((m) => m.t === 'chief.news').flatMap((m) => m.ids as string[]).filter((id) => mine.includes(id)))
    // One they type to, one that another agent gave something to do, one that asks by itself, and one with a dialog on its screen.
    await Promise.all([world.says(clerk, 'The books are sorted, all of them.'), world.goesOn(helper, 'The stock is counted.'), world.goesOn(scout, 'The shelf is empty. Fill it?')])
    world.desk.window.send('message', { agentId: quill, content: '!ask' })
    await until('the open decision and the question on a screen to be green', () => [scout, quill].every((one) => pro.news.includes(one)) || null, 60_000, 20)
    // And one they call: they go on to another, and it is back.
    const end = await live.works(pump)
    await live.opens(harbor)
    pro.strokeUp()
    await end('The pump runs again, a little louder than before.')
    await live.green(pump)
    await sleep(4_000)
    expect([...greens(from)].sort()).toEqual([scout, quill, pump].sort())
    // Who waits for them comes first.
    expect(pro.news.filter((id) => mine.includes(id)).at(-1)).toBe(pump)
    let since = pro.heard.length
    pro.tile(pump)
    expect(await live.answers(pump, since)).toMatch(/pump runs/)
    // They go on with it at the keyboard: what it says to that is read there.
    await live.leaves()
    pro.swipe('live')
    await sleep(500)
    await live.opens(harbor)
    pro.strokeUp()
    const next = pro.dial.messages.length
    await world.says(pump, 'It is quiet now.')
    await sleep(6_000)
    expect(greens(next).has(pump), 'green for what they typed').toBe(false)
    // Called again, it is theirs of LIVE again.
    const again = await live.works(pump)
    await live.opens(harbor)
    pro.strokeUp()
    await again('It is louder once more.')
    await live.green(pump)
    since = pro.heard.length
    pro.tile(pump)
    expect(await live.answers(pump, since)).toMatch(/louder once more/)
    // The one with the dialog: heard, and answered by a word.
    const before = world.desk.window.frames.length
    since = pro.heard.length
    pro.tile(quill)
    expect(await live.answers(quill, since)).toMatch(/tea.*coffee/i)
    await live.opens(quill)
    world.tell('Tea')
    await sleep(500)
    pro.tile(quill)
    await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === quill && /you chose Tea/.test(JSON.stringify(frame)), 45_000, 'the agent to go on with tea', before)
  }, 300_000)

  it('green ones pressed one after another, each while the one before still speaks: whatever they cut off they have heard, by a press on another tile and on the same', async () => {
    failure()
    await live.heardAll(harbor, docs, mill)
    const three = [harbor, docs, mill], ends: Array<(text: string) => Promise<void>> = []
    for (const one of three) ends.push(await live.works(one))
    pro.swipe('light')
    for (const [i, end] of ends.entries()) await end(`Part ${i + 1} is done, with all that belongs to it, and it stands where the last one stood before.`)
    await live.green(...three)
    pro.swipe('live')
    await sleep(500)
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    for (const [i, one] of three.entries()) {
      pro.tile(one)
      await until('it to speak', () => (pro.isSpeaking && pro.line === one) || null, 15_000, 5)
      await sleep(3_000)
      if (i) expect(pro.news, 'what they cut off is green still').not.toContain(three[i - 1])
    }
    // The last by its own tile, which is the microphone then.
    pro.tile(mill)
    expect([pro.isSpeaking, pro.isListening, pro.line]).toEqual([false, true, mill])
    pro.strokeUp()
    await sleep(4_000)
    expect(pro.news.filter((one) => three.includes(one))).toEqual([])
    expect(pro.isSpeaking, 'said again by itself').toBe(false)
  }, 180_000)

  it('leave to do something: whom they never called is not green for it; one that they called says so once, and is green no more though it waits still', async () => {
    failure()
    await live.heardAll(harbor, docs, mill)
    const [guard, porter] = await Promise.all([world.agent('guard'), world.agent('porter')]), from = pro.dial.messages.length, chimes = pro.chimes.length
    world.desk.window.send('message', { agentId: guard, content: '!permit touch opened' })
    await live.asks(porter, '!permit touch closed')
    await live.opens(harbor)
    pro.strokeUp()
    await live.green(porter)
    expect(pro.chimes.slice(chimes)).toContain(porter)
    await sleep(5_000)
    expect(pro.dial.messages.slice(from).some((m) => m.t === 'chief.news' && (m.ids as string[]).includes(guard)), 'green for leave that they never asked for').toBe(false)
    const since = pro.heard.length
    pro.tile(porter)
    expect(await live.answers(porter, since)).toMatch(/permission.*computer/i)
    await sleep(6_000)
    expect(pro.news).not.toContain(porter)
    expect(pro.heard.slice(since)).toHaveLength(1)
  }, 180_000)

  it('two things said in a row to one that is at work: it has both, and what comes of them is heard or green, also of the second', async () => {
    failure()
    const oven = await world.agent('oven'), end = await world.works(oven), since = pro.heard.length
    for (const words of ['Bake the round one.', 'And then the long one.']) {
      await live.opens(oven)
      world.tell(words)
      await sleep(500)
      pro.tile(oven)
      await sleep(2_500)
    }
    await live.opens(harbor)
    pro.strokeUp()
    await end('The oven is hot.')
    await until('it to have both', () => live.given(oven).length > 1 || null, 60_000, 20)
    expect(live.given(oven)).toEqual(['Bake the round one.', 'And then the long one.'])
    const told = (): string => pro.heard.slice(since).map(({ to, text }) => (to === oven ? text : '')).join(' · ')
    await until('its tile to be green', () => pro.news.includes(oven) || null, 45_000, 20)
    await sleep(4_000)
    for (let n = 0; n < 3 && pro.news.includes(oven); n++) {
      const at = pro.heard.length
      pro.tile(oven)
      await live.answers(oven, at)
      await sleep(1_500)
    }
    console.log(`two in a row, to one at work: “${told()}”`)
    expect(told(), 'what came of the second').toMatch(/the long one/)
  }, 180_000)

  it('words that are made out a second and a half late are for the tile they were said to, also where they went on to the next or away', async () => {
    failure()
    const stream = world.backend.speechStream!, { finalMs } = stream
    stream.finalMs = 1_500
    onTestFinished(() => { stream.finalMs = finalMs })
    const [atHarbor, atDocs, atMill] = [harbor, docs, mill].map((one) => live.given(one).length) as [number, number, number]
    await live.opens(harbor)
    // The stand-in for the recognizer reads what is said as its sound arrives: the next words only after that.
    const from = pro.dial.messages.length
    world.tell('Raise the flag.')
    await until('a word of it to be made out', () => pro.dial.messages.slice(from).some(({ t }) => t === 'chief.heard') || null, 10_000, 10)
    await sleep(350)
    pro.tile(docs)
    if (!pro.isListening) { await sleep(450); pro.tile(docs) }
    world.tell('Close the book.')
    await sleep(500)
    pro.tile(docs)
    await until('both to have theirs', () => (live.given(harbor).length > atHarbor && live.given(docs).length > atDocs) || null, 20_000, 20)
    await live.opens(mill)
    world.tell('Stop the wheel.')
    await sleep(450)
    pro.swipe('light')
    await until('it to have that', () => live.given(mill).length > atMill || null, 20_000, 20)
    await sleep(3_000)
    expect([live.given(harbor).slice(atHarbor), live.given(docs).slice(atDocs), live.given(mill).slice(atMill)]).toEqual([['Raise the flag.'], ['Close the book.'], ['Stop the wheel.']])
  }, 90_000)

  it('an answer whose sound comes slowly is not said once they are with another: that tile is green, and nothing of it is lost', async () => {
    failure()
    world.relay.voice.delayMs = 1_800
    onTestFinished(() => { world.relay.voice.delayMs = 0 })
    await live.heardAll(harbor, docs)
    const since = pro.heard.length
    await live.says(harbor, 'How many boats are in?')
    // It has answered, and its voice is on its way.
    await sleep(900)
    pro.tile(docs)
    await until('the microphone of the next', () => (pro.isListening && pro.line === docs) || null, 5_000, 10)
    await live.green(harbor)
    expect(pro.heard.slice(since).filter(({ to }) => to !== docs), 'said while they were with another').toEqual([])
    const next = pro.heard.length
    pro.tile(harbor)
    expect(await live.answers(harbor, next)).toMatch(/how many boats/i)
  }, 90_000)

  it('an answer that comes while they say the next thing waits until they are done, and is heard or green', async () => {
    failure()
    const quay = await world.agent('quay')
    await live.says(quay, 'Paint the first boat.')
    await live.answers(quay, 0)
    const end = await world.works(quay), since = pro.heard.length
    await live.opens(quay)
    world.tell('And then the second.')
    await end('The first boat is white now.')
    await sleep(1_500)
    expect(pro.heard.slice(since).filter(({ text }) => /white now/.test(text)), 'said into their words').toEqual([])
    pro.tile(quay)
    await until('it to have their words', () => live.given(quay).some((text) => text === 'And then the second.') || null, 30_000, 20)
    await until('an answer to be heard, or to wait as green', () => pro.heard.slice(since).some(({ text }) => /white now|second/.test(text)) || pro.news.includes(quay) || null, 30_000, 20)
  }, 120_000)

  it('one that is offline says so, and nothing is kept for it', async () => {
    failure()
    const gone = await world.agent('gone')
    const since = pro.heard.length
    await live.says(gone, 'Are you there?')
    await live.answers(gone, since)
    await world.desk.window.request('agent_delete', { agentId: gone }, 30_000).catch(() => {})
    await sleep(1_500)
    const heard = pro.heard.length
    await live.opens(gone)
    world.tell('Water the plants.')
    await sleep(500)
    pro.tile(gone)
    const { text } = await pro.says(heard, 30_000)
    console.log(`to one that is gone: “${text}”`)
    expect(text).toMatch(/offline|did(?: not|n't) reach|gone/i)
  }, 120_000)

  it('has broken no word of the contract', () => { expect(pro.broken).toEqual([]) })
})

describe.skipIf(!REAL_CLAUDE)('LIVE and the clock', () => {
  it('a microphone that they forgot shuts a minute after the last word: what they had said goes, and not what the room said twenty seconds later; by their own press all goes', async () => {
    const live = await Live.start(), { world, pro } = live
    try {
      const attic = await world.agent('attic')
      await world.plug()
      await live.lines()
      pro.swipe('live')
      await live.opens(attic)
      world.backend.speech = 'Open the window, … and the other one. … Are you coming to lunch?'
      pro.press(true)
      await sleep(9_000)
      pro.press(true)
      // They have left, and somebody comes by.
      await sleep(24_000)
      pro.press(true)
      const last = Date.now()
      await until('it to have that', () => live.given(attic).length || null, 90_000, 50)
      console.log(`a forgotten microphone was shut ${((Date.now() - last) / 1_000).toFixed(0)} s after the last word`)
      expect(live.given(attic)).toEqual(['Open the window, and the other one.'])
      expect(Date.now() - last).toBeGreaterThan(55_000)
      await live.answers(attic, 0)
      // Nobody says anything into it.
      const heard = pro.heard.length
      await live.opens(attic)
      await until('it to be shut', () => pro.talk === null || null, 75_000, 100)
      await sleep(4_000)
      expect([live.given(attic).length, pro.heard.length]).toEqual([1, heard])
      // They think for as long, and press: that says that it is theirs.
      await live.opens(attic)
      world.backend.speech = 'Close it, … and lock it.'
      pro.press(true)
      await sleep(23_000)
      pro.press(true)
      await sleep(500)
      pro.tile(attic)
      await until('it to have that', () => live.given(attic).length > 1 || null, 20_000, 20)
      expect(live.given(attic).at(-1)).toBe('Close it, and lock it.')
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 360_000)

  it('an answer that takes longer than a minute is green, and not said by itself', async () => {
    const live = await Live.start(), { world, pro } = live
    try {
      const mast = await world.agent('mast')
      await world.plug()
      await live.lines()
      pro.swipe('live')
      // It is at work, by their word, and has the next in line until it is done.
      const end = await live.works(mast)
      await live.opens(mast)
      world.tell('Set the sail.')
      await sleep(500)
      pro.tile(mast)
      const heard = pro.heard.length
      await sleep(66_000)
      const before = pro.heard.length
      await end('The mast stands.')
      await until('its tile to be green', () => pro.news.includes(mast) || null, 45_000, 20)
      await sleep(4_000)
      expect(pro.heard.slice(before).map(({ text }) => text), 'said by itself after a minute').toEqual([])
      console.log(`meanwhile it had said: “${pro.heard.slice(heard, before).map(({ text }) => text).join(' ')}”`)
      expect(live.given(mast)).toEqual(['Set the sail.'])
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 260_000)
})

describe.skipIf(!REAL_CLAUDE)('LIVE, over a restart, on two computers, and with a Pro that knows no lines', () => {
  it('each agent has a voice of its own that is not Chief\'s, and keeps it', async () => {
    const live = await Live.start(), { world, pro } = live
    try {
      const agents = await Promise.all(['one', 'two', 'three', 'four'].map((name) => world.agent(name)))
      await world.plug()
      await live.lines()
      const voiceOf = async (agent: string, words: string): Promise<string> => {
        const since = pro.heard.length
        await live.says(agent, words)
        const { text } = await live.hears(agent, since)
        return world.relay.voiced.findLast((one) => one.text === text)!.voice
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
      await live.heardAll(...agents)
      const later: string[] = []
      for (const agent of [...agents].reverse()) later.unshift(await voiceOf(agent, 'And now?'))
      expect(later).toEqual(first)
      const chief = world.relay.voiced.filter(({ voice }) => !first.includes(voice))
      console.log(`${agents.length} agents, ${new Set(first).size} voices, and ${new Set(chief.map(({ voice }) => voice)).size} of Chief's`)
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 240_000)

  it('a restart in the middle: whom they called is green once it is back, a decision that waits is green again, and nothing they heard or typed', async () => {
    const live = await Live.start(), { world, pro } = live
    onTestFailed(() => { console.log(`---- news ${pro.news}\n${pro.heard.map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n---- why\n${world.why(12)}`) })
    try {
      const [called, heard, typed, asks] = await Promise.all(['called', 'heard', 'typed', 'asks'].map((name) => world.agent(name))) as [string, string, string, string]
      live.story.brings.push({ when: 'The shelf is empty', open: { kind: 'other', topic: 'Shelf', question: 'The shelf is empty: fill it?', options: ['Yes, fill it', 'No, leave it'], spoken: 'The shelf is empty. Fill it?' } })
      await world.plug()
      await live.lines()
      pro.setQuiet(true)
      pro.swipe('live')
      const since = pro.heard.length
      await live.says(heard, 'Is the roof on?')
      await live.answers(heard, since)
      await Promise.all([world.says(typed, 'The walls are up.'), world.goesOn(asks, 'The shelf is empty. Fill it?')])
      await live.green(asks).catch((error: unknown) => { console.log(`---- before the restart: ${JSON.stringify(world.decisions())}\n${world.why(20)}`); throw error })
      const end = await live.works(called)
      await live.leaves()
      const from = pro.dial.messages.length
      await world.daemon.stop()
      await world.daemon.start()
      await world.reconnect()
      await pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', from)
      pro.swipe('live')
      await until('the decision to be green again', () => pro.news.includes(asks) || null, 60_000, 20)
      await end('The door is in.')
      await live.green(called)
      await sleep(4_000)
      expect([...pro.news].sort()).toEqual([asks, called].sort())
      const at = pro.heard.length
      pro.tile(called)
      expect(await live.answers(called, at)).toBe('The door is in.')
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 300_000)

  it('two computers, a Pro on each: an agent of the other one that they called from here is green here once it is back, and no more once heard; what they typed there is green at neither', async () => {
    const live = await Live.start({ second: true }), { world, pro } = live, second = world.second!
    onTestFailed(() => { console.log(`---- first ${pro.line} ${pro.news}\n${pro.heard.map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n${world.why(10)}\n---- second\n${world.why(10, second)}`) })
    try {
      const other = await world.anotherPro(), [near, far, idle] = await Promise.all([world.agent('near'), world.agent('far', second), world.agent('idle', second)])
      onTestFailed(() => { console.log(`---- the other: ${other.news} of near ${near}, far ${far}, idle ${idle}\n${other.dial.messages.filter(({ t }) => t === 'chief.news').slice(-8).map((m) => JSON.stringify(m)).join('\n')}\n---- talk there\n${world.files(second).filter(({ path }) => /talk/.test(path)).flatMap(({ path, text }) => text.trim().split('\n').slice(-4).map((line) => `${path.split('/').slice(-3).join('/')}: ${line.slice(0, 260)}`)).join('\n')}`) })
      await world.plug()
      await world.plug({ pro: other, desk: second })
      await live.lines()
      await live.lines(other)
      await until('that agent to be known here', () => pro.dial.messages.some((m) => JSON.stringify(m).includes(far)) || null, 60_000, 50)
      pro.swipe('live')
      await live.opens(far)
      world.tell('Is the bridge up?')
      await sleep(500)
      pro.tile(far)
      await live.opens(near)
      pro.strokeUp()
      await until('it to have that there', () => world.allGiven(far, second).length || null, 30_000, 20)
      await live.green(far)
      // What they type there is no news at either.
      await world.says(idle, 'The road is dry.', second)
      const since = pro.heard.length
      pro.tile(far)
      expect(await live.answers(far, since)).toMatch(/bridge up/)
      await until('it to be green no more', () => !pro.news.includes(far) || null, 30_000, 20)
      await sleep(4_000)
      expect(pro.news).toEqual([])
      expect(other.news, 'green for what they typed there').not.toContain(idle)
      expect([pro.broken, other.broken]).toEqual([[], []])
    } finally { await world.close() }
  }, 300_000)

  it('two computers, a Pro on each: an agent on the other one gets its words there, and a tile pressed at the other Pro takes the line along', async () => {
    const live = await Live.start({ second: true }), { world, pro } = live, second = world.second!
    onTestFailed(() => { console.log(`---- first ${pro.line} ${pro.news}\n${pro.heard.map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n${world.why(10)}\n---- second\n${world.why(10, second)}`) })
    try {
      const other = await world.anotherPro(), [near, far] = await Promise.all([world.agent('near'), world.agent('far', second)])
      await world.plug()
      await world.plug({ pro: other, desk: second })
      await live.lines()
      await live.lines(other)
      // The agent of the other computer, from here.
      const since = pro.heard.length
      await until('that agent to be known here', () => pro.dial.messages.some((m) => JSON.stringify(m).includes(far)) || null, 60_000, 50)
      await live.opens(far)
      world.tell('Is the bridge up?')
      await sleep(500)
      pro.tile(far)
      await until('it to have that there', () => world.allGiven(far, second).length || null, 30_000, 20)
      expect(world.allGiven(far, second)).toEqual(['Is the bridge up?'])
      expect((await pro.says(since, 30_000)).to).toBe(far)
      // They go to the other Pro and press a tile there while the microphone here is open: it is one person, and their words go where they are.
      await live.opens(near)
      await live.opens(far, other)
      await until('the line here to be over', () => pro.talk === null || null, 15_000, 20)
      expect(pro.talks.at(-1)!.over).toBe('elsewhere')
      world.tell('Lower the bridge.', other)
      await sleep(500)
      other.tile(far)
      await until('it to have that', () => world.allGiven(far, second).length > 1 || null, 30_000, 20)
      await sleep(2_500)
      expect(world.allGiven(far, second)).toEqual(['Is the bridge up?', 'Lower the bridge.'])
      expect(world.allGiven(near)).toEqual([])
      expect([pro.broken, other.broken]).toEqual([[], []])
    } finally { await world.close() }
  }, 300_000)

  it.each([['from before lines', null], ['from when the microphone opened by itself', 'v1']] as const)('a Pro %s records a note, its agent has it, and the answer is spoken; what they say next goes to that agent', async (_, lines) => {
    const live = await Live.start({ pro: { lines } }), { world, pro } = live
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
      expect(pro.dial.messages.filter(({ t }) => t === 'chief.news')).toEqual([])
      await until('it to listen', () => pro.isListening || null, 15_000, 20)
      world.tell('And how wide?')
      await until('it to have that too', () => live.given(barge).length > 1 || null, 20_000, 20)
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 180_000)
})
