/**
 * LIVE as voice notes, from the finger to the agent and back (devices/harness-pro/docs/live-talk.md). A press on a black key records and the next one sends, whatever pauses are in it; what
 * the agent answers turns its key green, a press on that plays it, and then the key is at rest. Nobody speaks there by himself, no microphone opens by itself, and no model is asked
 * whose words those are or whether they are through. The keys: green ones first, then whom they last had to do with.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import type { ChiefPro, Heard } from './harness/chiefPro.js'
import { ChiefWorld, REAL_CLAUDE, type Desk } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { inboxPoll } from './harness/modInbox.js'
import { Outside } from './harness/outsideAgent.js'

/** A note with nothing of theirs for so long is over. */
const QUIET_MS = 20_000
/** Of their loudness: people farther off, whom the stand-in for the recognizer still makes out (fakeBackend.ts hears nothing below a third). */
const FAR = 0.35
/** What the stand-in engine writes while it is at work on something, as Claude Code tells what it does between two calls. */
const THINKS = /^considering: /

/** Their side of it: the keys, their words, and what they hear. */
class Live {
  readonly story = new StoryMind()
  private constructor(readonly world: ChiefWorld) { world.relay.mind = this.story.mind }
  static async start(options: Parameters<typeof ChiefWorld.start>[0] = {}): Promise<Live> { return new Live(await ChiefWorld.start(options)) }
  get pro(): ChiefPro { return this.world.pro }
  /** What an agent was given, but for what a story had it work on. */
  given(agent: string, desk?: Desk): string[] { return this.world.allGiven(agent, desk) }
  async knows(pro = this.pro): Promise<void> { await until('both to know voice notes', () => pro.hasLines || null, 60_000, 20) }
  /** They press that key, no sooner than anybody does it on purpose. */
  async presses(agent: string, pro = this.pro): Promise<void> {
    await sleep(450)
    pro.tile(agent)
  }
  /** Its key records: a green one is heard first. */
  async records(agent: string, pro = this.pro): Promise<void> {
    await sleep(450)
    // What came of the note before may turn it green in this very moment.
    while (pro.news.includes(agent)) { await this.hears(agent, pro); await sleep(450) }
    pro.tile(agent)
    expect([pro.records, pro.isListening], 'a press on a black key records').toEqual([agent, true])
  }
  /** They say it into the key that records, with so long between its parts (` … ` stands between those). */
  async speaks(words: string, stops: readonly number[] = [], pro = this.pro): Promise<void> {
    this.world.tell(words, pro)
    for (const stop of stops) {
      await sleep(stop)
      pro.speak()
    }
    // The finger comes down after the last word.
    await sleep(350)
  }
  /** One note, sent by the second press: [agent] has exactly that, once. How long after the press. */
  async notes(agent: string, words: string, stops: readonly number[] = [], pro = this.pro, desk?: Desk): Promise<number> {
    const had = this.given(agent, desk).length
    await this.records(agent, pro)
    await this.speaks(words, stops, pro)
    const at = Date.now()
    await this.presses(agent, pro)
    expect([pro.records, pro.isListening], 'the second press ends it').toEqual([null, false])
    await until(`it to have “${words}”`, () => this.given(agent, desk).length > had || null, 30_000, 10)
    const ms = Date.now() - at
    expect(this.given(agent, desk).slice(had)).toEqual([words.replaceAll(' … ', ' ')])
    return ms
  }
  /** Their keys are green, whatever others are. */
  async green(...agents: string[]): Promise<void> {
    await until(`${agents.length} to be green (${this.pro.news.length} are)`, () => agents.every((one) => this.pro.news.includes(one)) || null, 45_000, 20)
    // What it ended with is read a moment after it stopped, and nobody presses that fast.
    await sleep(400)
  }
  /** They press its green key, and hear it to its end: then it is black and at rest, with no microphone. */
  async hears(agent: string, pro = this.pro): Promise<Heard> {
    const since = pro.heard.length
    await this.presses(agent, pro)
    expect(pro.isListening, 'a microphone behind a press on a green key').toBe(false)
    const heard = await pro.says(since, 20_000, 'the agent to speak')
    expect(heard.to, `“${heard.text}” was said by another`).toBe(agent)
    await until('its key to be black', () => !pro.news.includes(agent) || null, 5_000, 10)
    expect([pro.records, pro.plays, pro.waitsFor, pro.isListening], 'at rest behind it').toEqual([null, null, null, false])
    return heard
  }
  /** A note, and what comes of it, once they press for that. */
  async asks(agent: string, words: string): Promise<string> {
    await this.notes(agent, words)
    await this.green(agent)
    let { text } = await this.hears(agent)
    // What it tells while it works on it may come first, and its answer behind that.
    while (THINKS.test(text)) { await this.green(agent); ({ text } = await this.hears(agent)) }
    return text
  }
  /** A note that no list of what it was given has, as it is one of the stand-in's own orders. */
  async orders(agent: string, order: string): Promise<void> {
    await this.records(agent)
    await this.speaks(order)
    await this.presses(agent)
  }
  /** They have it work, by a note, until it ends its turn with what the function is given. */
  works(agent: string): Promise<(text: string) => Promise<void>> { return this.world.works(agent, undefined, '', (order) => this.orders(agent, order)) }
  /** Nothing of theirs is new, and no key is at anything. */
  async clears(...agents: string[]): Promise<void> {
    // What came of the story before may still be on its way.
    for (let still = 0; still < 6; still++) {
      const its = agents.filter((one) => this.pro.news.includes(one))
      if (its.length) still = 0
      for (const agent of its) await this.hears(agent)
      await sleep(250)
    }
  }
}

describe.skipIf(!REAL_CLAUDE)('LIVE as voice notes', () => {
  let live: Live, world: ChiefWorld, pro: ChiefPro, harbor: string, docs: string, mill: string
  beforeAll(async () => {
    live = await Live.start()
    world = live.world
    pro = world.pro
    ;[harbor, docs, mill] = await Promise.all(['harbor', 'docs', 'mill'].map((name) => world.agent(name))) as [string, string, string]
    await world.plug()
    await live.knows()
    // How loud they are is known from a note of theirs.
    pro.swipe('live')
    await live.asks(harbor, 'Is the map there?')
  }, 200_000)
  afterAll(async () => { await world?.close() })
  beforeEach(async () => {
    pro.swipe('light')
    await until('nothing to be on', () => (!pro.talk && !pro.speaking && !pro.isListening) || null, 40_000, 20)
    pro.swipe('live')
    await sleep(450)
  }, 60_000)
  const failure = (): void => { onTestFailed(() => { console.log(`---- records ${pro.records}, waits ${pro.waitsFor}, plays ${pro.plays}, ${pro.screen}, news ${pro.news}, refused ${JSON.stringify(pro.refused.slice(-4))}\n---- heard\n${pro.heard.slice(-6).map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n---- the last on the cable\n${pro.dial.messages.slice(-14).map((m) => JSON.stringify(m).slice(0, 160)).join('\n')}\n---- why\n${world.why(12)}`) }) }
  const isAtRest = (): boolean => !pro.records && !pro.plays && !pro.waitsFor && !pro.isListening

  // ── 1: a note ────────────────────────────────────────────────────────────────────────────────────────────────
  it.each([
    ['said in one go', 'Move the crane to the left.', []],
    ['with 3, 8 and 15 seconds between its parts', 'Move the crane to the … um, left. … And paint the … boat blue.', [3_000, 8_000, 15_000]],
  ] as const)('a note %s goes as the key is pressed again: whole, once, and nothing sounds or listens behind it', async (_, words, stops) => {
    failure()
    await live.clears(harbor, docs, mill)
    const heard = pro.heard.length, opened = pro.opened.length
    const ms = await live.notes(mill, words, stops)
    console.log(`it had it ${ms} ms after the press`)
    await live.green(mill)
    await sleep(3_000)
    expect([pro.heard.length - heard, pro.opened.length - opened, isAtRest()], 'a voice, a second microphone, or a key at something').toEqual([0, 1, true])
    expect(live.given(mill).filter((one) => one === words.replaceAll(' … ', ' '))).toHaveLength(1)
  }, 90_000)

  it('names, orders and a yes in their words change nothing: whom they are for is the key, and a low bare yes goes too', async () => {
    failure()
    const had = [live.given(harbor).length, live.given(docs).length]
    for (const words of ['Tell docs to stop.', 'Hey Chief, what is waiting?', 'Never mind.', 'Go to auto.']) await live.notes(mill, words)
    const at = live.given(mill).length
    await live.records(mill)
    world.tell('Yes.', pro, FAR)
    await sleep(350)
    await live.presses(mill)
    await until('it to have the yes', () => live.given(mill).length > at || null, 20_000, 10)
    expect(live.given(mill).slice(at)).toEqual(['Yes.'])
    expect([live.given(harbor).length, live.given(docs).length], 'an agent whose key they had not pressed').toEqual(had)
    expect(pro.mode, 'the mode of what waits').toBe('ask')
  }, 150_000)

  // ── 2: the twenty seconds ──────────────────────────────────────────────────────────────────────────────────────
  it('twenty seconds with nothing said: it is over, and nothing goes', async () => {
    failure()
    await live.clears(harbor, docs, mill)
    const had = live.given(docs).length, heard = pro.heard.length
    await live.records(docs)
    const at = Date.now()
    await until('it to be over', () => isAtRest() || null, 30_000, 10)
    expect(Math.abs(Date.now() - at - QUIET_MS)).toBeLessThan(1_000)
    await sleep(4_000)
    expect([live.given(docs).length - had, pro.heard.length - heard, pro.news.includes(docs)]).toEqual([0, 0, false])
  }, 90_000)

  it('twenty seconds behind their last word it goes by itself, whole', async () => {
    failure()
    const had = live.given(docs).length
    await live.records(docs)
    await live.speaks('Read the second chapter … and then the last one.', [6_000])
    const at = Date.now()
    await until('it to have that', () => live.given(docs).length > had || null, 30_000, 10)
    expect(Math.abs(Date.now() - at - QUIET_MS)).toBeLessThan(4_500)
    expect([live.given(docs).slice(had), isAtRest()]).toEqual([['Read the second chapter and then the last one.'], true])
  }, 90_000)

  it('people farther off hold no note open, and are none: with only them in it nothing goes, and behind their words it goes', async () => {
    failure()
    // How loud they are is known by the note before.
    await live.notes(harbor, 'Count the boats, please.')
    await live.clears(harbor, docs, mill)
    for (const isTheirs of [false, true]) {
      const had = live.given(docs).length, turns = world.log.split('voice turn').length
      await live.records(docs)
      if (isTheirs) {
        const from = pro.dial.messages.length
        await live.speaks('Count the pages, please.')
        // The stand-in for the recognizer reads what is said as its sound arrives: the others speak after that.
        await until('a word of theirs to be made out', () => pro.dial.messages.slice(from).some(({ t }) => t === 'chief.heard') || null, 15_000, 10)
      }
      const at = Date.now()
      while (pro.records && Date.now() - at < 40_000) {
        world.tell('Did you see the game last night?', pro, FAR)
        await sleep(1_500)
      }
      expect(Date.now() - at, 'held open by others').toBeLessThan(QUIET_MS + 4_000)
      await sleep(5_000)
      const got = live.given(docs).slice(had)
      expect(world.log.split('voice turn').slice(turns).join(), 'nobody was made out: this proves nothing').toMatch(/transcript=[1-9]/)
      if (isTheirs) expect(got).toEqual(['Count the pages, please.'])
      else expect(got).toEqual([])
    }
  }, 150_000)

  it('a note that nobody ended is read once: what a colleague at their desk said into it goes to nobody, and nothing is said of it; one that they ended goes whole, and nobody is asked', async () => {
    failure()
    await live.clears(harbor, docs, mill)
    const { whom } = world.relay
    onTestFinished(() => { world.relay.whom = whom })
    world.relay.whom = (heard) => (/lunch/i.test(heard) ? 0.03 : 0.97)
    for (const isEnded of [false, true]) {
      const had = live.given(docs).length, heard = pro.heard.length, asked = world.relay.judged.length
      await live.records(docs)
      await live.speaks('Are you coming to lunch at one?')
      if (isEnded) await live.presses(docs)
      else await until('it to be over', () => isAtRest() || null, 30_000, 20)
      await sleep(5_000)
      expect([live.given(docs).slice(had), world.relay.judged.length - asked]).toEqual(isEnded ? [['Are you coming to lunch at one?'], 0] : [[], 1])
      if (!isEnded) expect([pro.heard.length - heard, pro.news.includes(docs)], 'something was said of it').toEqual([0, false])
    }
  }, 120_000)

  // ── 3: green ───────────────────────────────────────────────────────────────────────────────────────────────────
  it('what it answers turns its key green and nobody speaks; a press plays it in its own voice, and then the key is black: no microphone, and the next press records', async () => {
    failure()
    await live.clears(harbor, docs, mill)
    const heard = pro.heard.length
    await live.notes(harbor, 'How far are you with the map?')
    await live.green(harbor)
    await sleep(6_000)
    expect(pro.heard.length, 'said by itself').toBe(heard)
    expect((await live.hears(harbor)).text).toMatch(/how far are you with the map/i)
    await sleep(3_000)
    expect([isAtRest(), pro.news.includes(harbor), pro.heard.length]).toEqual([true, false, heard + 1])
    await live.notes(harbor, 'Then do the harbor first.')
  }, 120_000)

  it('a key turns green while another records, and while another plays: at once, and nothing else happens', async () => {
    failure()
    await live.clears(harbor, docs, mill)
    const atDocs = await live.works(docs), atMill = await live.works(mill), heard = pro.heard.length, had = live.given(harbor).length
    await live.records(harbor)
    await live.speaks('Raise the flag')
    await atDocs('The second chapter is shorter now.')
    await live.green(docs)
    expect([pro.records, pro.heard.length], 'the note goes on, and nobody speaks').toEqual([harbor, heard])
    await live.presses(harbor)
    await until('it to have that', () => live.given(harbor).length > had || null, 20_000, 10)
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    await live.presses(docs)
    await until('it to play', () => pro.plays || null, 15_000, 5)
    await atMill('The wheel turns again.')
    await live.green(mill)
    expect(pro.plays).toBe(docs)
    pro.hold = false
    pro.finish()
    expect((await live.hears(mill)).text).toBe('The wheel turns again.')
  }, 150_000)

  // ── 4: the finger ──────────────────────────────────────────────────────────────────────────────────────────────
  it('a press while it plays stops it: that is heard, all of it, and the next press records', async () => {
    failure()
    await live.clears(harbor)
    await live.notes(harbor, 'Count the boats, please.')
    await live.green(harbor)
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    await live.presses(harbor)
    await until('it to play', () => pro.plays || null, 15_000, 5)
    await live.presses(harbor)
    pro.hold = false
    expect(isAtRest()).toBe(true)
    const heard = pro.heard.length
    await sleep(3_000)
    expect([pro.heard.length, pro.news.includes(harbor)], 'said again, or green for what they stopped').toEqual([heard, false])
    await live.notes(harbor, 'Only the blue ones.')
  }, 120_000)

  it('another key while one records: that note goes, and the other records, or plays where it is green; each agent has its own words', async () => {
    failure()
    await live.clears(harbor, docs, mill)
    const atMill = await live.works(mill)
    await atMill('The wheel is round again.')
    await live.green(mill)
    const [a, b] = [live.given(harbor).length, live.given(docs).length]
    await live.records(harbor)
    await live.speaks('Put the crane on the left and')
    await live.presses(docs)
    expect(pro.records).toBe(docs)
    await live.speaks('Read the second chapter again.')
    const heard = pro.heard.length
    await live.presses(mill)
    expect([pro.records, pro.isListening]).toEqual([null, false])
    expect((await pro.says(heard, 15_000)).text).toBe('The wheel is round again.')
    await until('both to have theirs', () => (live.given(harbor).length > a && live.given(docs).length > b) || null, 20_000, 10)
    await sleep(2_000)
    expect([live.given(harbor).slice(a), live.given(docs).slice(b), isAtRest()]).toEqual([['Put the crane on the left and'], ['Read the second chapter again.'], true])
  }, 120_000)

  it('another key while one plays: that one stops and is heard, and the other plays, or records', async () => {
    failure()
    await live.clears(harbor, docs, mill)
    const atDocs = await live.works(docs), atMill = await live.works(mill)
    await atDocs('The index is in.')
    await atMill('The brake holds.')
    await live.green(docs, mill)
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    for (const one of [docs, mill]) {
      await live.presses(one)
      await until('it to play', () => pro.plays === one || null, 15_000, 5)
    }
    await live.presses(harbor)
    expect([pro.records, pro.speaking]).toEqual([harbor, false])
    pro.hold = false
    pro.strokeUp()
    await sleep(3_000)
    expect(pro.news.filter((one) => [docs, mill].includes(one)), 'green for what they stopped').toEqual([])
  }, 120_000)

  it('they swipe away: a note goes, a clip stops and is heard, and nothing sounds elsewhere', async () => {
    failure()
    await live.clears(harbor, mill)
    const had = live.given(mill).length
    await live.records(mill)
    await live.speaks('Oil the big wheel.')
    pro.swipe('decisions')
    expect(isAtRest()).toBe(true)
    await until('it to have that', () => live.given(mill).length > had || null, 20_000, 20)
    expect(live.given(mill).slice(had)).toEqual(['Oil the big wheel.'])
    await live.green(mill)
    pro.swipe('live')
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    await live.presses(mill)
    await until('it to play', () => pro.plays || null, 15_000, 5)
    pro.swipe('light')
    pro.hold = false
    const heard = pro.heard.length
    await sleep(3_000)
    expect([isAtRest(), pro.heard.length, pro.news.includes(mill)]).toEqual([true, heard, false])
  }, 90_000)

  it('a stroke up throws the note away, and the key records again', async () => {
    failure()
    await live.clears(mill)
    const had = live.given(mill).length, heard = pro.heard.length
    await live.records(mill)
    await live.speaks('Break the wheel.')
    pro.strokeUp()
    expect(isAtRest()).toBe(true)
    await sleep(4_000)
    expect([live.given(mill).slice(had), pro.heard.length - heard, pro.news.includes(mill)]).toEqual([[], 0, false])
    await live.notes(mill, 'Oil the wheel.')
  }, 60_000)

  it('two quick presses on one key are one, and one right behind the end of a clip begins nothing', async () => {
    failure()
    await live.clears(mill)
    await live.presses(mill)
    await sleep(120)
    pro.tile(mill)
    expect(pro.records, 'the second of two quick ones').toBe(mill)
    await live.speaks('Oil the axle.')
    await live.presses(mill)
    await live.green(mill)
    const heard = pro.heard.length
    await live.presses(mill)
    await pro.says(heard, 15_000)
    pro.tile(mill)
    expect(isAtRest(), 'meant for the clip that had just ended').toBe(true)
    await live.records(mill)
    pro.strokeUp()
  }, 90_000)

  it('a press on a green key whose voice is slow to come: at rest, and green still; the clip that comes then is said to nobody', async () => {
    failure()
    await live.clears(harbor)
    world.relay.voice.delayMs = 1_800
    onTestFinished(() => { world.relay.voice.delayMs = 0 })
    await live.notes(harbor, 'How many boats are in?')
    await live.green(harbor)
    const heard = pro.heard.length
    await live.presses(harbor)
    await sleep(500)
    expect(pro.waitsFor, 'its voice was not slow').toBe(harbor)
    await live.presses(harbor)
    expect(isAtRest()).toBe(true)
    await sleep(4_000)
    expect([pro.heard.length, pro.news.includes(harbor)]).toEqual([heard, true])
    world.relay.voice.delayMs = 0
    expect((await live.hears(harbor)).text).toMatch(/how many boats/i)
  }, 90_000)

  // ── 5: a question on its screen ────────────────────────────────────────────────────────────────────────────────
  it('a question on an agent\'s screen: heard with its choices, and a note a minute later is the answer, also in words of their own', async () => {
    failure()
    for (const [name, words, ms] of [['bar', 'Coffee', 60_000], ['inn', 'Hot chocolate', 2_000]] as const) {
      const bar = await world.agent(name), before = world.desk.window.frames.length
      await live.orders(bar, '!ask')
      await live.green(bar)
      let { text } = await live.hears(bar)
      while (THINKS.test(text)) { await live.green(bar); ({ text } = await live.hears(bar)) }
      expect(text).toMatch(/tea.*coffee/i)
      await sleep(ms)
      await live.records(bar)
      await live.speaks(words)
      await live.presses(bar)
      await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === bar && new RegExp(`you chose ${words}`, 'i').test(JSON.stringify(frame)), 45_000, `the agent to go on with ${words}`, before)
    }
  }, 240_000)

  it('a question that opens while they record is not answered by that note: its key is green, and says it', async () => {
    failure()
    const cafe = await world.agent('cafe'), before = world.desk.window.frames.length
    await live.records(cafe)
    world.desk.window.send('message', { agentId: cafe, content: '!ask' })
    await world.desk.window.waitFor((frame) => frame.type === 'commander_question' && frame.agentId === cafe, 45_000, 'the question on its screen', before)
    await sleep(1_500)
    await live.speaks('Use the round table by the coffee machine.')
    await live.presses(cafe)
    await live.green(cafe)
    expect((await live.hears(cafe)).text).toMatch(/tea.*coffee/i)
    await sleep(2_000)
    expect(world.desk.window.frames.slice(before).filter((frame) => frame.agentId === cafe && /you chose/i.test(JSON.stringify(frame))), 'answered by words that were none').toEqual([])
  }, 120_000)

  it('a permission is never given by voice: the key is green and says where it is given', async () => {
    failure()
    const gate = await world.agent('gate'), asks = world.desk.window.next((frame) => frame.type === 'commander_question' && frame.agentId === gate, 45_000, 'the prompt on its screen')
    world.desk.window.send('message', { agentId: gate, content: '!permit touch opened' })
    await asks
    await sleep(1_500)
    const frames = world.desk.window.frames.length
    if (pro.news.includes(gate)) await live.hears(gate)
    await live.records(gate)
    await live.speaks('Yes.')
    await live.presses(gate)
    await live.green(gate)
    const { text } = await live.hears(gate)
    console.log(`“Yes.” to a permission: “${text}”`)
    expect(world.desk.window.frames.slice(frames).filter((frame) => frame.agentId === gate && /ran touch opened/.test(JSON.stringify(frame))), 'a permission given by voice').toEqual([])
    expect(text).toMatch(/computer/i)
  }, 120_000)

  // ── 6: the order of the keys ───────────────────────────────────────────────────────────────────────────────────
  it('the keys: green ones first, then whom they last had to do with, by a note, a clip or the keyboard; who only works stands nowhere special', async () => {
    failure()
    const five = await Promise.all(['ash', 'birch', 'cedar', 'elm', 'fir'].map((name) => world.agent(name))), [ash, birch, cedar, elm, fir] = five as [string, string, string, string, string]
    await live.clears(harbor, docs, mill, ...five)
    const place = (id: string): number => pro.order.indexOf(id), first = async (id: string, what: string): Promise<void> => { await until(`${what} (${pro.order.map((one) => five.indexOf(one))})`, () => place(id) === pro.news.length || null, 5_000, 5) }
    // Typed to one after another: the last one first.
    for (const one of five) { await world.says(one, 'Good morning.'); await sleep(1_100) }
    await until('all five in their order', () => pro.keys.filter((id) => five.includes(id)).join() === [...five].reverse().join() || null, 20_000, 20)
    // A note counts the moment it goes, and not once it was answered.
    await live.records(ash)
    await live.speaks('Mind the roots.')
    await live.presses(ash)
    const at = Date.now()
    await first(ash, 'the one that just had a note to be first')
    console.log(`first ${Date.now() - at} ms after the press`)
    await live.records(birch)
    await live.speaks('Mind the leaves.')
    await live.presses(birch)
    await first(birch, 'the second to be first')
    // Among those that are not green; what comes of a note may turn it green in this very moment.
    expect(pro.keys.indexOf(ash) - pro.keys.indexOf(birch)).toBe(1)
    await live.green(ash, birch)
    expect(pro.order.slice(0, pro.news.length).sort(), 'green ones first').toEqual([...pro.news].sort())
    // A clip that was heard counts too.
    await live.hears(ash)
    await first(ash, 'the one they just heard to be first of the black ones')
    await live.hears(birch)
    // Who works, without a word of theirs, moves nowhere.
    const before = pro.order.filter((id) => five.includes(id)).join()
    await world.goesOn(cedar, 'The bark is counted.')
    await sleep(3_000)
    expect(pro.order.filter((id) => five.includes(id)).join()).toBe(before)
    // And the keyboard.
    await world.says(elm, 'Thank you.')
    await first(elm, 'the one they typed to to be first')
    expect(pro.order.filter((id) => five.includes(id))).toEqual([elm, birch, ash, fir, cedar])
  }, 240_000)

  // ── what stays as it was ───────────────────────────────────────────────────────────────────────────────────────
  it('green is whom they called on LIVE, with what came of it, and whoever waits for their decision; never one that is only done with what they typed, or with what others gave it', async () => {
    failure()
    const [clerk, scout, pump, quill, helper] = await Promise.all(['clerk', 'scout', 'pump', 'quill', 'helper'].map((name) => world.agent(name))) as [string, string, string, string, string]
    live.story.brings.push({ when: 'The shelf is empty', open: { kind: 'other', topic: 'Shelf', question: 'The shelf is empty: fill it?', options: ['Yes, fill it', 'No, leave it'], spoken: 'The shelf is empty. Fill it?' } })
    await live.clears(harbor, docs, mill)
    const from = pro.dial.messages.length, mine = [clerk, scout, pump, quill, helper], greens = (since: number): Set<string> => new Set(pro.dial.messages.slice(since).filter((m) => m.t === 'chief.news').flatMap((m) => m.ids as string[]).filter((id) => mine.includes(id)))
    await Promise.all([world.says(clerk, 'The books are sorted, all of them.'), world.goesOn(helper, 'The stock is counted.'), world.goesOn(scout, 'The shelf is empty. Fill it?')])
    world.desk.window.send('message', { agentId: quill, content: '!ask' })
    await until('the open decision and the question on a screen to be green', () => [scout, quill].every((one) => pro.news.includes(one)) || null, 60_000, 20)
    const end = await live.works(pump)
    await end('The pump runs again, a little louder than before.')
    await live.green(pump)
    await sleep(4_000)
    expect([...greens(from)].sort()).toEqual([scout, quill, pump].sort())
    // Who waits for them comes first.
    expect(pro.news.filter((id) => mine.includes(id)).at(-1)).toBe(pump)
    expect((await live.hears(pump)).text).toMatch(/pump runs/)
    // They go on with it at the keyboard: what it says to that is read there.
    const next = pro.dial.messages.length
    await world.says(pump, 'It is quiet now.')
    await sleep(6_000)
    expect(greens(next).has(pump), 'green for what they typed').toBe(false)
    expect((await live.hears(quill)).text).toMatch(/tea.*coffee/i)
  }, 300_000)

  it('leave to do something: whom they never called is not green for it; one that they called says so once, and is green no more though it waits still', async () => {
    failure()
    const [guard, porter] = await Promise.all([world.agent('guard'), world.agent('porter')]), from = pro.dial.messages.length
    world.desk.window.send('message', { agentId: guard, content: '!permit touch opened' })
    await live.orders(porter, '!permit touch closed')
    await live.green(porter)
    await sleep(5_000)
    expect(pro.dial.messages.slice(from).some((m) => m.t === 'chief.news' && (m.ids as string[]).includes(guard)), 'green for leave that they never asked for').toBe(false)
    expect((await live.hears(porter)).text).toMatch(/permission.*computer/i)
    const since = pro.heard.length
    await sleep(6_000)
    expect([pro.news.includes(porter), pro.heard.length]).toEqual([false, since])
  }, 180_000)

  it('one that is at work gets their notes too, once each and in their order, and what comes of them is green', async () => {
    failure()
    const kiln = await world.agent('kiln'), end = await world.works(kiln), all = ['Use the grey clay.', 'And then the long one.', 'No, the round one.']
    await sleep(1_500)
    for (const words of all) {
      await live.records(kiln)
      await live.speaks(words)
      await live.presses(kiln)
    }
    await end('The first pot is done.')
    await until('it to have all of it', () => live.given(kiln).length >= all.length || null, 60_000, 20)
    await sleep(3_000)
    expect(live.given(kiln)).toEqual(all)
    const since = pro.heard.length, told = (): boolean => pro.heard.slice(since).some(({ to, text }) => to === kiln && /round one/.test(text))
    for (let n = 0; n < 8 && !told(); n++) { await live.green(kiln); await live.hears(kiln) }
    expect(told(), 'what came of the last').toBe(true)
  }, 180_000)

  it('Chief begins nothing while they are at LIVE, and what an agent asks and gets answered there is off DECISIONS', async () => {
    failure()
    const barn = await world.agent('barn')
    live.story.brings.push({ when: 'The ladder is back', open: { kind: 'other', topic: 'Ladder', question: 'The ladder is back: leave it there?', options: ['Yes, leave it', 'No, move it'], spoken: 'The ladder is back. Leave it there?' } })
    const heard = pro.heard.length, atBarn = await live.works(barn)
    await atBarn('The ladder is back. Leave it there?')
    await until('it to wait on DECISIONS', () => pro.rows.some(({ topic }) => topic === 'Ladder') || null, 60_000, 20)
    await live.green(barn)
    await sleep(8_000)
    expect(pro.heard.slice(heard).map(({ text }) => text), 'Chief spoke on LIVE').toEqual([])
    expect((await live.hears(barn)).text).toMatch(/ladder/i)
    await live.notes(barn, 'No, move it.')
    await until('that row to be gone', () => !pro.rows.some(({ topic }) => topic === 'Ladder') || null, 45_000, 20)
  }, 180_000)

  it('what they say to Chief right behind a note is Chief\'s, and the note is the agent\'s', async () => {
    failure()
    const had = live.given(docs).length
    await live.records(docs)
    await live.speaks('And the index too.')
    pro.touch()
    await until('Chief to listen', () => (pro.isListening && !pro.records) || null, 15_000, 10)
    const heard = pro.heard.length
    world.tell('What waits?')
    await until('docs to have its words', () => live.given(docs).length > had || null, 20_000, 20)
    expect((await pro.says(heard, 20_000)).to).toBeUndefined()
    expect(live.given(docs).slice(had)).toEqual(['And the index too.'])
  }, 90_000)

  it('words that are made out a second and a half late are for the key they were said to, also where they went on to the next or away', async () => {
    failure()
    const stream = world.backend.speechStream!, { finalMs } = stream
    stream.finalMs = 1_500
    onTestFinished(() => { stream.finalMs = finalMs })
    await live.clears(harbor, docs, mill)
    const [a, b, c] = [harbor, docs, mill].map((one) => live.given(one).length) as [number, number, number]
    await live.records(harbor)
    await live.speaks('Raise the flag.')
    await live.presses(docs)
    await live.speaks('Close the book.')
    await live.presses(mill)
    await live.speaks('Stop the wheel.')
    pro.swipe('light')
    await until('all three to have theirs', () => (live.given(harbor).length > a && live.given(docs).length > b && live.given(mill).length > c) || null, 20_000, 20)
    await sleep(3_000)
    expect([live.given(harbor).slice(a), live.given(docs).slice(b), live.given(mill).slice(c)]).toEqual([['Raise the flag.'], ['Close the book.'], ['Stop the wheel.']])
  }, 90_000)

  it('a voice of which no word was made out: the key is green, and asks for it once more; a press by mistake is nothing', async () => {
    failure()
    await live.clears(harbor, docs)
    const had = live.given(docs).length
    await live.records(harbor)
    await live.presses(harbor)
    await live.records(docs)
    // Their voice, long enough, and nothing that anybody could make out.
    world.tell('')
    for (let n = 0; n < 5; n++) { await sleep(300); pro.speak() }
    await live.presses(docs)
    await live.green(docs)
    expect(pro.news).not.toContain(harbor)
    expect((await live.hears(docs)).text).toMatch(/didn't get that.*once more/i)
    expect(live.given(docs)).toHaveLength(had)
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
      await end(long(n))
      await live.green(docs)
      const at = Date.now(), { text } = await live.hears(docs)
      console.log(`${long(n).length} letters${isOut ? ', the model out' : ''}: “${text}” after ${Date.now() - at} ms`)
      expect(text).toMatch(/large sheet\?$/)
      expect(text).not.toMatch(/depth\.ts|81fe2c|=>|src\/|`/)
      expect(text.length).toBeLessThan(270)
    }
  }, 120_000)

  it('one that runs no more says why, and nothing is kept for it', async () => {
    failure()
    const gone = await world.agent('gone')
    await live.asks(gone, 'Are you there?')
    await world.desk.window.request('agent_delete', { agentId: gone }, 30_000).catch(() => {})
    await sleep(1_500)
    await live.records(gone)
    await live.speaks('Water the plants.')
    await live.presses(gone)
    await live.green(gone)
    const { text } = await live.hears(gone)
    console.log(`to one that is gone: “${text}”`)
    // Saying it again helps nothing here.
    expect(text).toMatch(/not running any more/i)
  }, 120_000)

  // ── 9: the cable ───────────────────────────────────────────────────────────────────────────────────────────────
  it('the cable is pulled in the middle of a note, and as an agent is about to answer: what was made out goes, once, with its end marked as missing; no key is at anything as it is back, and the answer is green', async () => {
    failure()
    await live.clears(harbor, mill)
    const had = live.given(mill).length
    await live.records(mill)
    await live.speaks('Stop the big')
    await pro.lose()
    await world.plug()
    await live.knows()
    pro.swipe('live')
    await sleep(4_000)
    expect([live.given(mill).slice(had), isAtRest()]).toEqual([['Stop the big…'], true])
    const end = await live.works(harbor), heard = pro.heard.length
    await pro.lose()
    await end('The gate is open.')
    await world.plug()
    await live.knows()
    pro.swipe('live')
    await live.green(harbor)
    await sleep(2_000)
    expect(pro.heard.length).toBe(heard)
    expect((await live.hears(harbor)).text).toBe('The gate is open.')
    await live.notes(harbor, 'Leave it open.')
  }, 180_000)

  it('Chief\'s own process ends in the middle of a note: it records on, and all of it goes, once', async () => {
    failure()
    await live.clears(harbor, docs, mill)
    const had = live.given(mill).length
    await live.records(mill)
    world.tell('Grease the big wheel … and the small one.')
    await sleep(500)
    const { chief: [pid] } = world.chiefPids()
    process.kill(pid!, 'SIGKILL')
    await sleep(1_200)
    expect(pro.records, 'the note ended with Chief').toBe(mill)
    pro.speak()
    await sleep(350)
    await live.presses(mill)
    await until('it to have that', () => live.given(mill).length > had || null, 60_000, 20)
    await until('Chief to be there again', () => pro.hasLines || null, 60_000, 20)
    await sleep(4_000)
    expect(live.given(mill).slice(had)).toEqual(['Grease the big wheel and the small one.'])
    await live.green(mill)
    await live.hears(mill)
  }, 180_000)

  it('a dictation on the computer in the middle of a note: what was said until then goes, with its end marked as missing, and nothing after it', async () => {
    failure()
    await live.clears(harbor, docs, mill)
    const had = live.given(docs).length
    await live.records(docs)
    world.tell('Move the last chapter … and call me at four.')
    await sleep(900)
    try {
      await world.daemon.microphone(true)
      await until('the note to be over', () => pro.records === null || null, 6_000, 5)
      if (pro.isListening) pro.speak()
      await until('it to have that', () => live.given(docs).length > had || null, 20_000, 10)
    } finally { await world.daemon.microphone(false) }
    await sleep(2_000)
    expect(live.given(docs).slice(had)).toEqual(['Move the last chapter…'])
  }, 90_000)

  it('has broken no word of the contract', () => { expect(pro.broken).toEqual([]) })
})

describe.skipIf(!REAL_CLAUDE)('LIVE as voice notes, over a restart, on two computers, and with a Pro from before them', () => {
  // The core gives words up that a draft holds for three minutes: they heard of it a quarter of an hour later (2026-12-31).
  it('notes behind a draft that stands in its box for longer than the core waits: each gets there once it is gone, once, in their order, and nobody asks for them again', async () => {
    const live = await Live.start({ clock: true }), { world, pro } = live
    onTestFailed(() => { console.log(`${world.why(30)}\n${world.daemon.log().split('\n').filter((line) => /\[chief\]|\[inject\]/.test(line)).slice(-40).join('\n')}`) })
    try {
      const mill = await world.agent('mill'), DRAFT = 'half a thought'
      await world.plug()
      await live.knows()
      pro.swipe('live')
      await live.asks(mill, 'Is the map there?')
      const { agents } = await world.desk.window.request<{ agents: Array<{ id: string; tmuxPane?: string }> }>('agents_list', {}, 30_000), pane = agents.find(({ id }) => id === mill)!.tmuxPane!
      const types = async (...keys: string[]): Promise<void> => { await world.daemon.tmux.run('send-keys', '-t', pane, ...keys) }
      const waits = (what: string): number => world.daemon.log().split(`[chief] waits · ${what}`).length - 1
      await types('-l', DRAFT)
      await until('its box to be drawn', async () => (await world.daemon.capture(pane)).includes(DRAFT) || null, 15_000, 100)
      const had = live.given(mill).length, heard = pro.heard.length, notes = ['Move the crane to the left.', 'And paint the boat blue.']
      // One right behind the other: six seconds after a note its key is green, to say that it waits, and the next press plays that.
      for (const words of notes) {
        await live.records(mill)
        await live.speaks(words)
        await live.presses(mill)
      }
      // In steps: a clock that jumps by minutes is a computer that slept.
      await until('the core to give them up', async () => { world.later(10_000); await sleep(1_000); return waits('draft_open') > 0 || null }, 60_000, 10)
      for (let i = 0; i < 12; i++) { world.later(10_000); await sleep(1_000) }
      expect([live.given(mill).length, world.daemon.log().includes('held · lost')]).toEqual([had, false])
      await types(...Array<string>(DRAFT.length).fill('BSpace'))
      await until('it to have both', () => live.given(mill).length >= had + 2 || null, 60_000, 50)
      await sleep(6_000)
      expect(live.given(mill).slice(had)).toEqual(notes)
      await live.green(mill)
      // They pressed on neither meanwhile, and hear what came of it, not that it waits.
      expect((await live.hears(mill)).text).toMatch(/boat blue/)
      expect(pro.heard.slice(heard)).toHaveLength(1)
    } finally { await world.close() }
  }, 240_000)

  it('each agent has a voice of its own that is not Chief\'s, and keeps it', async () => {
    const live = await Live.start(), { world, pro } = live
    try {
      const agents = await Promise.all(['one', 'two', 'three', 'four'].map((name) => world.agent(name)))
      await world.plug()
      await live.knows()
      pro.swipe('live')
      const voiceOf = async (agent: string, words: string): Promise<string> => {
        const text = await live.asks(agent, words)
        return world.relay.voiced.findLast((one) => one.text === text)!.voice
      }
      const first: string[] = []
      for (const agent of agents) first.push(await voiceOf(agent, 'What do you do?'))
      expect(new Set(first).size, `${first}`).toBe(agents.length)
      const since = pro.dial.messages.length
      await world.daemon.stop()
      await world.daemon.start()
      await world.reconnect()
      await pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
      await sleep(3_000)
      pro.swipe('live')
      await live.clears(...agents)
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
      await live.knows()
      pro.setQuiet(true)
      // Holding the light ends a talk, on every Pro of theirs: nobody presses a key in that very moment.
      await sleep(1_000)
      pro.swipe('live')
      const since = pro.heard.length
      await live.asks(heard, 'Is the roof on?')
      await Promise.all([world.says(typed, 'The walls are up.'), world.goesOn(asks, 'The shelf is empty. Fill it?')])
      await live.green(asks).catch((error: unknown) => { console.log(`---- before the restart: ${JSON.stringify(world.decisions())}\n${world.why(20)}`); throw error })
      const end = await live.works(called)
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
      expect((await live.hears(called)).text).toBe('The door is in.')
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 300_000)

  it('two computers, a Pro on each: an agent of the other one that they called from here, by a note, is green here once it is back, and no more once heard; what they typed there is green at neither', async () => {
    const live = await Live.start({ second: true }), { world, pro } = live, second = world.second!
    onTestFailed(() => { console.log(`---- first ${pro.news}\n${pro.heard.map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n${world.why(10)}\n---- second\n${world.why(10, second)}`) })
    try {
      const other = await world.anotherPro(), [near, far, idle] = await Promise.all([world.agent('near'), world.agent('far', second), world.agent('idle', second)])
      onTestFailed(() => { console.log(`---- the other: ${other.news} of near ${near}, far ${far}, idle ${idle}\n${other.dial.messages.filter(({ t }) => t === 'chief.news').slice(-8).map((m) => JSON.stringify(m)).join('\n')}\n---- talk there\n${world.files(second).filter(({ path }) => /talk/.test(path)).flatMap(({ path, text }) => text.trim().split('\n').slice(-4).map((line) => `${path.split('/').slice(-3).join('/')}: ${line.slice(0, 260)}`)).join('\n')}`) })
      await world.plug()
      await world.plug({ pro: other, desk: second })
      await live.knows()
      await live.knows(other)
      await until('that agent to be known here', () => pro.dial.messages.some((m) => JSON.stringify(m).includes(far)) || null, 60_000, 50)
      pro.swipe('live')
      await live.notes(far, 'Is the bridge up?', [], pro, second)
      await live.green(far)
      // What they type there is no news at either.
      await world.says(idle, 'The road is dry.', second)
      let { text } = await live.hears(far)
      while (THINKS.test(text)) { await live.green(far); ({ text } = await live.hears(far)) }
      expect(text).toMatch(/bridge up/)
      await until('it to be green no more', () => !pro.news.includes(far) || null, 30_000, 20)
      await sleep(4_000)
      expect(pro.news).toEqual([])
      expect(other.news, 'green for what they typed there').not.toContain(idle)
      expect([pro.broken, other.broken]).toEqual([[], []])
    } finally { await world.close() }
  }, 300_000)

  it('two computers, a Pro on each: a note at each of them, at once, goes where its key says, and each has its own answer', async () => {
    const live = await Live.start({ second: true }), { world, pro } = live, second = world.second!
    onTestFailed(() => { console.log(`---- first ${pro.news}\n${world.why(10)}\n---- second\n${world.why(10, second)}`) })
    try {
      const other = await world.anotherPro(), [near, far] = await Promise.all([world.agent('near'), world.agent('far', second)])
      await world.plug()
      await world.plug({ pro: other, desk: second })
      await live.knows()
      await live.knows(other)
      await until('the far agent to be known here', () => pro.dial.messages.some((m) => JSON.stringify(m).includes(far)) || null, 60_000, 50)
      await until('the near agent to be known there', () => other.dial.messages.some((m) => JSON.stringify(m).includes(near)) || null, 60_000, 50)
      pro.swipe('live')
      other.swipe('live')
      await live.notes(far, 'Is the bridge up?', [], pro, second)
      await live.notes(near, 'Lower the flag.', [], other)
      await until('both to be green', () => (pro.news.includes(far) && (other.news.includes(near) || pro.news.includes(near))) || null, 45_000, 20)
      await sleep(3_000)
      expect([world.allGiven(far, second), world.allGiven(near), pro.heard.length, other.heard.length]).toEqual([['Is the bridge up?'], ['Lower the flag.'], 0, 0])
      expect([pro.broken, other.broken]).toEqual([[], []])
    } finally { await world.close() }
  }, 300_000)

  // Claude Code that they started in Terminal: Harness's mod in it takes what is said, here the story's (deviceClaude/mod), and types it as the mod does.
  it.skipIf(process.platform !== 'darwin')('an agent of another app, Claude Code in Terminal: it gets the note, once, its key turns green as its turn is over, and a press plays what it answered; what they type to it there is no news', async () => {
    const live = await Live.start(), { world, pro } = live, ends = new AbortController(), took: string[] = []
    let outside: Outside | undefined
    onTestFailed(() => { console.log(`---- news ${pro.news}, keys ${pro.keys}\n${pro.heard.map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n---- took ${JSON.stringify(took)}\n${world.why(12)}\n---- log\n${world.log.split('\n').filter((line) => /observed|voice|inbox|outside|device\]/.test(line)).slice(-30).join('\n')}`) })
    try {
      await world.daemon.hooksInstalled(['claude'])
      await world.plug()
      await live.knows()
      outside = await Outside.start(world.daemon, 'sea', { TERM_PROGRAM: 'Apple_Terminal', __CFBundleIdentifier: 'com.apple.Terminal' }, 'terminal-app', { shell: true })
      const { sessionId, id } = outside, its = outside
      void (async () => {
        while (!ends.signal.aborted) {
          const got = await inboxPoll(world.daemon, sessionId, ends.signal).catch(() => null), text = (got?.body as { text?: string } | null)?.text
          if (text) { took.push(text); its.type(text) } else await sleep(100)
        }
      })()
      await until('its key to be there', () => pro.dial.messages.some((m) => JSON.stringify(m).includes(id)) || null, 60_000, 50)
      pro.swipe('live')
      await sleep(2_000)
      const heard = pro.heard.length
      await live.records(id)
      await live.speaks('How deep is the sea?')
      await live.presses(id)
      await until('it to have that', () => took.length || null, 30_000, 20)
      await live.green(id)
      await sleep(3_000)
      expect([took, pro.heard.length], 'twice there, or said by itself').toEqual([['How deep is the sea?'], heard])
      expect((await live.hears(id)).text).toMatch(/how deep is the sea/i)
      // At its own keyboard: they read there what it says to that.
      its.type('Never mind.')
      await sleep(8_000)
      expect(pro.news, 'green for what they typed there').not.toContain(id)
      expect(pro.broken).toEqual([])
    } finally { ends.abort(); await outside?.close(); await world.close() }
  }, 240_000)

  // Most of their computers have the Harness that everybody has, which knows nothing of Chief. `CHIEF_LESS_BUILD` is such a cli.js.
  it.skipIf(!process.env.CHIEF_LESS_BUILD)('an agent on a computer whose Harness knows nothing of Chief: it gets the note there, once, its key turns green, and a press plays what it answered; so it is with a question on its screen, and on the light', async () => {
    const live = await Live.start({ second: true }), { world, pro } = live, second = world.second!
    onTestFailed(() => { console.log(`---- news ${pro.news}\n${pro.heard.map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n${world.why(14)}\n---- there\n${second.daemon.log().split('\n').slice(-30).join('\n')}`) })
    try {
      await second.daemon.stop()
      second.daemon['options'].scriptPath = process.env.CHIEF_LESS_BUILD!
      await second.daemon.start()
      await world.reconnect(second)
      const far = await world.agent('far', second), wide = await world.agent('wide', second)
      await world.plug()
      await live.knows()
      await until('that agent to be known here', () => pro.dial.messages.some((m) => JSON.stringify(m).includes(far)) || null, 60_000, 50)
      pro.swipe('live')
      const heard = pro.heard.length
      await live.notes(far, 'Is the bridge up?', [], pro, second)
      await live.green(far)
      await sleep(3_000)
      expect([pro.heard.length, world.allGiven(far, second)], 'said by itself, or twice there').toEqual([heard, ['Is the bridge up?']])
      expect((await live.hears(far)).text).toMatch(/bridge up/i)
      await live.notes(far, 'Then lower it.', [], pro, second)
      // A question on its screen there.
      const before = second.window.frames.length
      await live.orders(wide, '!ask')
      await live.green(wide)
      let { text } = await live.hears(wide)
      while (THINKS.test(text)) { await live.green(wide); ({ text } = await live.hears(wide)) }
      expect(text).toMatch(/tea.*coffee/i)
      await live.records(wide)
      await live.speaks('Coffee')
      await live.presses(wide)
      await second.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === wide && /you chose Coffee/i.test(JSON.stringify(frame)), 45_000, 'the agent to go on with coffee', before)
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 300_000)

  it.each([['from before voice notes', null], ['from when a key was a phone call', 'v3']] as const)('a Pro %s records a note until it is updated, its agent has it, once, and the answer is told', async (_, lines) => {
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
      expect(live.given(barge)).toHaveLength(1)
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 180_000)
})
