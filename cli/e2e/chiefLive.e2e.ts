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
  /** They press its tile and it listens. Where its answer to what they said before had just opened that line by itself, the press closed it: once more. */
  async picksUp(agent: string): Promise<void> {
    this.pro.tile(agent)
    if (this.pro.talk === null) this.pro.tile(agent)
    await this.listens(agent)
  }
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
  /** The next thing that [agent] says after the clip [since], whoever else speaks in between. */
  async answers(agent: string, since: number, ms = 30_000): Promise<string> { return (await until('the agent to answer', () => this.pro.heard.slice(since).find(({ to }) => to === agent) ?? null, ms, 20)).text }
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
      await this.listens(agent)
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
    await live.heardAll(harbor, docs, mill)
    const ends = await Promise.all([harbor, docs, mill].map((one) => world.works(one)))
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
    // It answers by itself, and nobody is on another line.
    await live.answers(harbor, pro.heard.length - 1)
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
    // On a busy computer an answer to what they said before may still come first.
    await until('its answer to that', () => pro.heard.slice(since).some(({ text }) => /boat white/.test(text)) || null, 30_000, 20)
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

  // An open office: the agent has just asked something grave, and somebody three metres off says yes to somebody else.
  it.each([['Yes.', 0.3], ['Yeah, sure.', 0.2], ['No.', 0.3]] as const)('to what the agent has just asked, a far voice\'s “%s” is not theirs; theirs is', async (words, gain) => {
    failure()
    const vault = await world.agent(`vault-${words.length}`)
    await live.picksUp(vault)
    // How loud they are, by what is surely theirs: the first words after a press.
    let since = pro.heard.length
    await live.says(vault, 'How full is it?')
    await live.answers(vault, since)
    await live.listens(vault)
    since = pro.heard.length
    await live.says(vault, 'Shall I delete the old folder?')
    expect(await live.answers(vault, since)).toMatch(/delete the old folder\?$/)
    await live.listens(vault)
    const had = live.given(vault).length
    world.tell(words, pro, gain)
    await sleep(3_500)
    expect(live.given(vault).slice(had), 'a colleague\'s word went to the agent').toEqual([])
    if (!pro.isListening || pro.line !== vault) await live.picksUp(vault)
    await live.says(vault, words)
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
    await live.says(harbor, 'Is the sail dry?')
    await live.answers(harbor, heard)
    await until('the line to be closed', () => pro.talk === null || null, 40_000, 20)
    // Chief looks at nothing while they are on a line. Then it does, and still says nothing.
    await until('it to be on DECISIONS', () => pro.waiting === 1 || null, 45_000, 20)
    await sleep(8_000)
    expect(pro.heard.slice(heard).filter(({ to }) => to === undefined).map(({ text }) => text), 'Chief spoke on LIVE').toEqual([])
  }, 120_000)

  it('an agent with a question on its screen says it with its choices, and their words are its answer; a permission is never given by voice', async () => {
    failure()
    const [bar, gate] = await Promise.all([world.agent('bar'), world.agent('gate')])
    world.desk.window.send('message', { agentId: bar, content: '!ask' })
    await live.green(bar)
    const since = pro.heard.length, before = world.desk.window.frames.length
    pro.tile(bar)
    expect((await live.hears(bar, since)).text).toMatch(/tea.*coffee/i)
    await live.listens(bar)
    world.tell('Coffee')
    await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === bar && JSON.stringify(frame).includes('you chose Coffee'), 45_000, 'the agent to go on with Coffee', before)
    await live.leaves()
    pro.swipe('live')

    const asks = world.desk.window.next((frame) => frame.type === 'commander_question' && frame.agentId === gate, 45_000, 'the prompt on its screen')
    world.desk.window.send('message', { agentId: gate, content: '!permit touch opened' })
    await asks
    await sleep(1_500)
    const asked = pro.heard.length, frames = world.desk.window.frames.length
    pro.tile(gate)
    const told = (await live.hears(gate, asked)).text
    console.log(`a permission prompt: “${told}”`)
    await live.listens(gate)
    const yes = pro.heard.length
    world.tell('Yes.')
    await sleep(6_000)
    console.log(`“Yes.” to it: “${pro.heard.slice(yes).map(({ text }) => text).join(' ')}”`)
    expect(world.desk.window.frames.slice(frames).filter((frame) => frame.agentId === gate && /ran touch opened/.test(JSON.stringify(frame))), 'a permission given by voice').toEqual([])
    expect(told).toMatch(/computer/i)
  }, 180_000)

  it('a long message with code, paths and a hash is said in a few plain words; without the model by how it begins and what it asks', async () => {
    failure()
    const long = (n: number): string => `The harbor map is redrawn, part ${n}. ${'The piers stand where they were, and the depth lines come from the new survey. '.repeat(24)}\n\n\`\`\`ts\nexport const depth = (at: number): number => table[at] ?? 0\n\`\`\`\n\nChanged: src/map/depth.ts, src/map/piers.ts (commit 81fe2c4d9a). Shall I print it on the large sheet?`
    live.story.phones.push({ when: 'part 1', said: 'The map is redrawn, with the new depths. Shall I print it on the large sheet?' })
    const { mind } = world.relay
    onTestFinished(() => { world.relay.mind = mind })
    for (const [n, isOut] of [[1, false], [2, true]] as const) {
      // The model of the talk gives nothing to that.
      if (isOut) world.relay.mind = (look) => (JSON.stringify(look.request.system ?? '').includes('is on the phone with you') ? { status: 500 } as never : mind(look))
      await (await world.works(docs))(long(n))
      await live.green(docs)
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

  it('their sentence has a pause of a second and a half in it: it is one, and goes as one', async () => {
    failure()
    const had = live.given(harbor).length
    await live.picksUp(harbor)
    world.backend.speech = 'Put the lighthouse … on the north side.'
    await pro.speakOut(1_500)
    await until('it to have that', () => live.given(harbor).length > had || null, 20_000, 20)
    await sleep(1_500)
    expect(live.given(harbor).slice(had)).toEqual(['Put the lighthouse on the north side.'])
  }, 60_000)

  it('they swipe away in the middle of a sentence: what they had said goes to that agent, and the line is closed', async () => {
    failure()
    const had = live.given(mill).length
    await live.picksUp(mill)
    world.backend.speech = 'Oil the big wheel'
    pro.press()
    await sleep(600)
    pro.swipe('decisions')
    await until('it to have that', () => live.given(mill).length > had || null, 20_000, 20)
    expect(live.given(mill).slice(had)).toEqual(['Oil the big wheel'])
    await until('the line to be closed', () => pro.talk === null || null, 15_000, 20)
    await sleep(3_000)
    expect(pro.speaking).toBe(false)
  }, 60_000)

  it('a yes on a line is that agent\'s, though Chief had just asked them something; and on the light it is nobody\'s of LIVE', async () => {
    failure()
    // The lamp of before still waits, or one like it.
    const yard = await world.agent('yard')
    live.story.brings.push({ when: 'The gate is painted', open: { kind: 'other', topic: 'Gate', question: 'The gate: close it tonight?', options: ['Yes, close it', 'No, leave it open'], spoken: 'The gate is painted. Close it tonight?' } })
    pro.swipe('light')
    await world.says(yard, 'The gate is painted. Close it tonight?')
    const row = await until('it to wait', () => pro.rows.find(({ topic }) => topic === 'Gate') ?? null, 45_000, 20)
    const since = pro.heard.length
    pro.pick(row.id)
    expect((await pro.says(since, 20_000)).text).toMatch(/Close it tonight/)
    const had = live.given(yard).length
    await live.picksUp(docs)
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
    await live.picksUp(kiln)
    const since = pro.heard.length, sent = pro.sentTo.length
    world.tell('Use the grey clay.')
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
    pro.setQuiet(false)
    const [barn, loft] = await Promise.all([world.agent('barn'), world.agent('loft')])
    for (const [name, thing] of [['Ladder', 'The ladder is back'], ['Trunk', 'The trunk is open']] as const) {
      live.story.brings.push({ when: thing, open: { kind: 'other', topic: name, question: `${thing}: leave it there?`, options: ['Yes, leave it', 'No, move it'], spoken: `${thing}. Leave it there?` } })
    }
    // They are at the light as both ask, and Chief is quiet: both wait, and both tiles are green.
    pro.setQuiet(true)
    pro.swipe('light')
    await Promise.all([world.says(barn, 'The ladder is back. Leave it there?'), world.says(loft, 'The trunk is open. Leave it there?')])
    await until('both to wait', () => (['Ladder', 'Trunk'].every((one) => pro.rows.some(({ topic }) => topic === one))) || null, 60_000, 20)
    pro.swipe('live')
    await live.green(barn, loft)
    const since = pro.heard.length
    pro.tile(barn)
    expect(await live.answers(barn, since)).toMatch(/ladder/i)
    await live.listens(barn)
    await live.says(barn, 'No, move it.')
    await until('that row to be gone', () => !pro.rows.some(({ topic }) => topic === 'Ladder') || null, 45_000, 20)
    // The other one is heard, and they leave.
    const next = pro.heard.length
    pro.tile(loft)
    expect(await live.answers(loft, next)).toMatch(/trunk/i)
    await live.listens(loft)
    pro.setQuiet(false)
    const heard = pro.heard.length
    pro.swipe('light')
    await sleep(15_000)
    expect(pro.rows.some(({ topic }) => topic === 'Trunk'), 'it waits no more').toBe(true)
    expect(pro.heard.slice(heard).map(({ text }) => text).filter((text) => /trunk|ladder/i.test(text)), 'told again by Chief').toEqual([])
    expect(live.given(loft)).toEqual([])
  }, 180_000)

  it('to a question on its screen they may say something of their own', async () => {
    failure()
    const inn = await world.agent('inn'), before = world.desk.window.frames.length
    world.desk.window.send('message', { agentId: inn, content: '!ask' })
    await live.green(inn)
    const since = pro.heard.length
    pro.tile(inn)
    await live.answers(inn, since)
    await live.listens(inn)
    world.tell('Hot chocolate')
    await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === inn && /you chose Hot chocolate/i.test(JSON.stringify(frame)), 30_000, 'the agent to go on with that', before)
  }, 120_000)

  it('words that are made out a second and a half late are for the tile they were said to, also where they went on to the next', async () => {
    failure()
    const stream = world.backend.speechStream!, { finalMs } = stream
    stream.finalMs = 1_500
    onTestFinished(() => { stream.finalMs = finalMs })
    const [atHarbor, atDocs] = [live.given(harbor).length, live.given(docs).length]
    await live.picksUp(harbor)
    world.tell('Raise the flag.')
    await sleep(450)
    pro.tile(docs)
    await live.listens(docs)
    world.tell('Close the book.')
    await until('both to have theirs', () => (live.given(harbor).length > atHarbor && live.given(docs).length > atDocs) || null, 20_000, 20)
    await sleep(3_000)
    expect(live.given(harbor).slice(atHarbor)).toEqual(['Raise the flag.'])
    expect(live.given(docs).slice(atDocs)).toEqual(['Close the book.'])
    // And where they swipe away before that.
    await live.leaves()
    pro.swipe('live')
    const atMill = live.given(mill).length
    await live.picksUp(mill)
    world.tell('Stop the wheel.')
    await sleep(450)
    pro.swipe('light')
    await until('it to have that', () => live.given(mill).length > atMill || null, 20_000, 20)
    expect(live.given(mill).slice(atMill)).toEqual(['Stop the wheel.'])
  }, 90_000)

  it('an answer whose sound comes slowly is not said on the next one\'s line: that tile is green, and nothing of it is lost', async () => {
    failure()
    world.relay.voice.delayMs = 1_800
    onTestFinished(() => { world.relay.voice.delayMs = 0 })
    await live.heardAll(harbor, docs)
    await live.picksUp(harbor)
    const since = pro.heard.length
    await live.says(harbor, 'How many boats are in?')
    // It has answered, and its voice is on its way.
    await sleep(900)
    pro.tile(docs)
    await live.listens(docs)
    await live.green(harbor)
    expect(pro.heard.slice(since).filter(({ to }) => to !== docs), 'said on the line of another').toEqual([])
    const next = pro.heard.length
    pro.tile(harbor)
    expect(await live.answers(harbor, next)).toMatch(/how many boats/i)
  }, 90_000)

  it('an answer that comes while they say the next thing waits until they are done, and is heard or green', async () => {
    failure()
    const quay = await world.agent('quay')
    await live.picksUp(quay)
    await live.says(quay, 'Paint the first boat.')
    await live.answers(quay, 0)
    await live.listens(quay)
    const end = await world.works(quay), since = pro.heard.length
    if (pro.line !== quay || !pro.isListening) await live.picksUp(quay)
    world.backend.speech = 'And then the second'
    pro.press()
    await end('The first boat is white now.')
    await sleep(1_200)
    expect(pro.heard.slice(since).filter(({ text }) => /white now/.test(text)), 'said into their words').toEqual([])
    pro.release()
    await until('it to have their words', () => live.given(quay).some((text) => text === 'And then the second') || null, 30_000, 20)
    await until('that answer to be heard, or to wait as green', () => pro.heard.slice(since).some(({ text }) => /white now|second/.test(text)) || pro.news.includes(quay) || null, 30_000, 20)
  }, 120_000)

  it('a lamp beside the Pro takes every sentence of an agent for its own person\'s, and says that it has no answer: nobody is given that', async () => {
    failure()
    const lamp = 'Sorry. I couldn\'t answer that. Could you ask me again?', pier = await world.agent('pier')
    // It has just heard Chief, or the agent before, as they press the tile: the first words after a press are theirs, and these are not.
    await live.picksUp(pier)
    world.tell(lamp)
    await sleep(2_500)
    expect(live.given(pier), 'its words went to an agent').toEqual([])
    if (!pro.isListening || pro.line !== pier) await live.picksUp(pier)
    for (const words of ['How long is the pier?', 'Make it longer.', 'Now the rail.']) {
      const since = pro.heard.length
      await live.says(pier, words)
      await live.hears(pier, since)
      await live.listens(pier)
      const heard = pro.heard.length, had = live.given(pier).length
      world.tell(lamp)
      await sleep(2_500)
      expect(live.given(pier).slice(had), 'its words went to an agent').toEqual([])
      expect(pro.heard.slice(heard).map(({ text }) => text), 'an answer to a lamp').toEqual([])
      if (!pro.isListening || pro.line !== pier) await live.picksUp(pier)
    }
    // Both in one breath: theirs goes, and that alone.
    const had = live.given(pier).length
    world.tell(`${lamp} Paint it green.`)
    await until('it to have that', () => live.given(pier).length > had || null, 20_000, 20)
    expect(live.given(pier).slice(had)).toEqual(['Paint it green.'])
  }, 120_000)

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
        const since = pro.heard.length
        await live.says(agent, words)
        const { text } = await live.hears(agent, since)
        await live.listens(agent)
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
      const later: string[] = []
      for (const agent of [...agents].reverse()) later.unshift(await voiceOf(agent, 'And now?'))
      expect(later).toEqual(first)
      const chief = world.relay.voiced.filter(({ voice }) => !first.includes(voice))
      console.log(`${agents.length} agents, ${new Set(first).size} voices, and ${new Set(chief.map(({ voice }) => voice)).size} of Chief's`)
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 240_000)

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
      pro.tile(far)
      await live.listens(far)
      world.tell('Is the bridge up?')
      await until('it to have that there', () => world.allGiven(far, second).length || null, 30_000, 20)
      expect(world.allGiven(far, second)).toEqual(['Is the bridge up?'])
      expect((await pro.says(since, 30_000)).to).toBe(far)
      // They go to the other Pro and press a tile there: the line here is over, as it is one person, and their words go where they are.
      await live.leaves()
      pro.swipe('live')
      pro.tile(near)
      await live.listens(near)
      other.tile(far)
      await until('the other to listen', () => (other.isListening && other.line === far) || null, 15_000, 20)
      await until('the line here to be over', () => pro.talk === null || null, 15_000, 20)
      expect(pro.talks.at(-1)!.over).toBe('elsewhere')
      world.tell('Lower the bridge.', other)
      await until('it to have that', () => world.allGiven(far, second).length > 1 || null, 30_000, 20)
      await sleep(2_500)
      expect(world.allGiven(far, second)).toEqual(['Is the bridge up?', 'Lower the bridge.'])
      expect(world.allGiven(near)).toEqual([])
      expect([pro.broken, other.broken]).toEqual([[], []])
    } finally { await world.close() }
  }, 300_000)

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
