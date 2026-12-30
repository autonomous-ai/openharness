/**
 * LIVE as a desk phone for agents (devices/harness-pro/docs/live-talk.md): they press a key and talk with that agent, back and forth. When they are through it goes; what the
 * agent answers it says by itself, in a voice of its own; and once nobody has said a word for twenty seconds the line is over. What counts: each agent gets exactly what was said
 * to it, whole, and nobody else does; nothing that others say beside the Pro goes to anybody; nobody is cut off, and where it was too early no word is lost; and nobody speaks but
 * the one whose line is open (the stand-in for the Pro holds that against every story). The world of chief.e2e.ts, with several agents at once. Everybody and everything here is
 * made up.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import type { ChiefPro, Heard } from './harness/chiefPro.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** What others say beside the Pro, and a lamp that takes every sentence of an agent for its own person's. */
const LAMP = 'Sorry. I couldn\'t answer that. Could you ask me again?', ROOM = /lunch|train to|that door|couldn't answer/i
/** As one reads it: a mark at its end, and nothing that hangs in the air. */
const reads = (words: string): number => (/[.!?]$/.test(words.trim()) && !/\b(?:and|or|to|the|that|then|uhm)[.,]?$/i.test(words.trim()) ? 1 : 0.03)
/** They wait so long behind what is whole, behind what is not, and where the model tells nothing; and the line is over so long after the last word. */
const WHOLE_MS = 2_500, HALF_MS = 6_000, UNKNOWN_MS = 4_000, LINE_MS = 20_000

/** What the stand-in engine writes while it is at work on something, as Claude Code tells what it does between two calls. */
const THINKS = /^considering: /

/** Their side of it: the tiles, their words, and what they hear. */
class Live {
  readonly story = new StoryMind()
  private constructor(readonly world: ChiefWorld) {
    world.relay.mind = this.story.mind
    this.judges()
  }
  static async start(options: Parameters<typeof ChiefWorld.start>[0] = {}): Promise<Live> { return new Live(await ChiefWorld.start(options)) }
  /** The two readings as good ones make them: whose words they were, and whether they are through. */
  judges(): void {
    this.world.relay.whom = (heard) => (ROOM.test(heard) ? 0.03 : 0.97)
    this.world.relay.throughs = reads
    this.world.relay.throughMs = 0
  }
  get pro(): ChiefPro { return this.world.pro }
  /** What an agent was given, but for what a story had it work on. */
  given(agent: string): string[] { return this.world.allGiven(agent) }
  async lines(pro = this.pro): Promise<void> { await until('both to know lines', () => pro.hasLines || null, 60_000, 20) }
  isOn(agent: string, pro = this.pro): boolean { return pro.isListening && pro.line === agent }
  async listens(agent: string, pro = this.pro): Promise<void> { await until('the microphone to be open for it', () => this.isOn(agent, pro) || null, 20_000, 10) }
  /** They are on its line: they press its tile, where they are not. A green one says first what is new. */
  async picksUp(agent: string, pro = this.pro): Promise<void> {
    if (!this.isOn(agent, pro)) {
      // What it says takes a tenth of the time here, so the next press on its tile could come so soon that it is one by habit.
      await until('the finger to be off that tile', () => !pro.isByHabit(agent) || null, 2_000, 10)
      pro.tile(agent)
    }
    await this.listens(agent, pro)
  }
  /** On its line they say it, and [agent] has exactly that, once they are through. How long that took. */
  async says(agent: string, words: string): Promise<number> {
    const had = this.given(agent).length
    await this.picksUp(agent)
    const at = Date.now()
    this.world.tell(words)
    await until(`it to have “${words}”`, () => this.given(agent).length > had || null, 20_000, 10)
    expect(this.given(agent).slice(had)).toEqual([words])
    return Date.now() - at
  }
  /** What it says next on its open line, by itself: the clip after [since]. */
  async hears(agent: string, since: number, ms = 30_000): Promise<Heard> {
    const { pro } = this, heard = await pro.says(since, ms, 'the agent to speak')
    expect(heard.to, `“${heard.text}” was said by another`).toBe(agent)
    if (!THINKS.test(heard.text)) return heard
    // What it tells while it works on it comes first, and its answer behind that.
    const answer = await until('its answer, behind what it told at work', () => pro.heard.slice(since).find((one) => one.to === agent && !THINKS.test(one.text)) ?? null, ms, 10)
    return answer
  }
  /** One turn of theirs, and its answer, after which it listens again. */
  async talks(agent: string, words: string): Promise<string> {
    await this.picksUp(agent)
    const since = this.pro.heard.length
    await this.says(agent, words)
    const { text } = await this.hears(agent, since)
    await this.listens(agent)
    return text
  }
  /** They press its tile, say something that no list of what it was given has, as it is one of the stand-in's own orders, and press again: it goes, and the line is over. */
  private async orders(agent: string, order: string): Promise<void> {
    await this.picksUp(agent)
    this.world.tell(order)
    // Where it says something already, that press is for its voice, and the next one is the end.
    for (let presses = 0; presses < 6 && this.pro.line === agent; presses++) {
      await sleep(500)
      this.pro.tile(agent)
    }
  }
  /** They have it work, by a word on LIVE, until it ends its turn with what the function is given. Its line is over by then. */
  works(agent: string): Promise<(text: string) => Promise<void>> { return this.world.works(agent, undefined, '', (order) => this.orders(agent, order)) }
  /** They have it ask something on its screen, by a word on LIVE. */
  asks(agent: string, order = '!ask'): Promise<void> { return this.orders(agent, order) }
  /** They press its green key: what it says. Then it listens, as they may answer. */
  async presses(agent: string): Promise<Heard> {
    const { pro } = this, since = pro.heard.length
    await until('the finger to be off that tile', () => !pro.isByHabit(agent) || null, 2_000, 10)
    pro.tile(agent)
    expect(pro.isListening, 'a microphone before a green one has said it').toBe(false)
    const heard = await this.hears(agent, since)
    await this.listens(agent)
    return heard
  }
  /** Their tiles are green, whatever others are. */
  async green(...agents: string[]): Promise<void> {
    await until(`${agents.length} to be green (${this.pro.news.length} are)`, () => agents.every((one) => this.pro.news.includes(one)) || null, 45_000, 20)
    // What it ended with is read a moment after it stopped, and nobody presses that fast.
    await sleep(400)
  }
  /** Off the line, by a stroke up: nothing goes. */
  async hangsUp(): Promise<void> {
    if (this.pro.line) this.pro.strokeUp()
    await until('the line to be over', () => this.pro.talk === null || null, 10_000, 20)
  }
  /** Nothing of theirs is new. */
  async heardAll(...agents: string[]): Promise<void> {
    // What came of the story before may still be on its way.
    for (let still = 0; still < 8; still++) {
      const its = agents.filter((one) => this.pro.news.includes(one))
      if (its.length) still = 0
      for (const agent of its) await this.presses(agent)
      await this.hangsUp()
      await sleep(250)
    }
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
    live.judges()
    await live.leaves()
    pro.swipe('live')
    await sleep(300)
  }, 60_000)
  const failure = (): void => { onTestFailed(() => { console.log(`---- line ${pro.line}, ${pro.screen}, news ${pro.news}, refused ${JSON.stringify(pro.refused.slice(-4))}\n---- talks ${JSON.stringify(pro.talks.slice(-5))}\n---- agents harbor ${harbor}, docs ${docs}, mill ${mill}\n---- heard\n${pro.heard.slice(-8).map(({ to, text }) => `${to ?? 'Chief'}: ${text}`).join('\n')}\n---- given\n${[harbor, docs, mill].map((one) => live.given(one).slice(-4).join(' | ')).join('\n')}\n---- frames\n${pro.dial.messages.filter(({ t }) => String(t).startsWith('chief.') && t !== 'chief.list').slice(-16).map((m) => JSON.stringify(m).slice(0, 160)).join('\n')}\n---- why\n${world.why(12)}\n---- log\n${world.log.split('\n').filter((line) => /line|voice turn|pause|chief:/.test(line)).slice(-16).join('\n')}`) }) }
  /** What was said since the clip [heard], by whom. That a stand-in for an agent thinks aloud before it answers is left out. */
  const saidSince = (heard: number): string[] => pro.heard.slice(heard).filter(({ text }) => !text.startsWith('considering: ')).map(({ to, text }) => `${to === undefined ? 'Chief' : to === harbor ? 'harbor' : to === docs ? 'docs' : to === mill ? 'mill' : 'another'}: ${text}`)

  // The owner, 2026-12-30: "i feel like a back and forth is the most natural … after agents speak we have 20s renewable window for convo. if i don't want to have a convo i can
  // just leave it there and it ends."
  it('back and forth with one agent and one press: it gets their words as they said them, answers by itself in a voice of its own, and listens; left alone it ends after twenty seconds', async () => {
    failure()
    const lines = pro.talks.length, voices = world.relay.voiced.length
    await live.picksUp(harbor)
    for (const [i, words] of ['How far are you with the map?', 'Then do the harbor first.', 'Good, and call me when it is done.'].entries()) {
      // Between two turns they think for as long as they like, below twenty seconds each time.
      if (i) await sleep(12_000)
      expect(live.isOn(harbor), 'over within the twenty seconds').toBe(true)
      const since = pro.heard.length, sent = pro.sentTo.length, had = await live.says(harbor, words), at = Date.now()
      expect(pro.thinking, 'a light that thinks on a line').toBeNull()
      expect(live.isOn(harbor) || (pro.line === harbor && pro.speaking), 'neither open nor its voice').toBe(true)
      const { text } = await live.hears(harbor, since)
      console.log(`“${words}” · it had it ${had} ms after the last word · “${text}” ${Date.now() - at} ms later`)
      expect(text).toContain(words.replace(/[.?]$/, ''))
      expect(pro.sentTo.slice(sent).map(({ to }) => to)).toEqual([harbor])
      await live.listens(harbor)
    }
    expect(new Set(world.relay.voiced.slice(voices).map(({ voice }) => voice)).size, 'one voice for one agent').toBe(1)
    const at = Date.now(), had = live.given(harbor).length, heard = pro.heard.length
    await until('the line to be over', () => pro.talk === null || null, 40_000, 20)
    console.log(`left alone it was over after ${Date.now() - at} ms, by ${pro.talks.at(-1)!.over}`)
    expect([pro.talks.at(-1)!.over, pro.isListening, pro.talks.slice(lines).map(({ to }) => to)], 'one line for all of it').toEqual(['silence', false, [harbor]])
    expect(Math.abs(Date.now() - at - LINE_MS)).toBeLessThan(2_500)
    await sleep(2_500)
    expect([live.given(harbor).length, pro.heard.length, pro.news.includes(harbor)]).toEqual([had, heard, false])
    expect([...live.given(docs), ...live.given(mill)]).toEqual([])
  }, 150_000)

  // The owner, 2026-12-30: "it cuts me off in mid-sentence", with a fixed length of silence.
  it.each([
    ['two seconds between its sentences', 'Move the crane to the left. … Paint the boat blue. … Put the lamp on the pier. … And close the gate.', [2_000, 2_000, 2_000]],
    ['five seconds behind half a sentence', 'Put the lighthouse on the … north side, and paint it white.', [5_000]],
    ['a word that they look for', 'Take the small one and … uhm … the green one.', [3_500, 4_500]],
  ] as const)('what they say with %s is one message, and whole', async (_, all, stops) => {
    failure()
    await live.picksUp(harbor)
    const had = live.given(harbor).length
    world.backend.speech = all
    await pro.speakOut(...stops)
    await until('it to have that', () => live.given(harbor).length > had || null, 20_000, 20)
    await sleep(1_500)
    expect(live.given(harbor).slice(had)).toEqual([all.replaceAll(' … ', ' ')])
  }, 60_000)

  it('how long it waits behind their last word: 2.5 s where that was whole, 6 s where it was not, 4 s where the model tells nothing or is slow; a press sends it at once', async () => {
    failure()
    const took: Record<string, number> = {}
    const turn = async (what: string, words: string, then?: () => void): Promise<void> => {
      await live.picksUp(docs)
      const had = live.given(docs).length
      world.backend.speech = words
      const last = pro.speakOut()
      const at = Date.now()
      if (then) { await sleep(700); then() }
      await last
      took[what] = Date.now() - at
      await until(`it to have “${words}”`, () => live.given(docs).length > had || null, 20_000, 10)
      expect(live.given(docs).slice(had)).toEqual([words])
      const since = pro.heard.length
      if (pro.line === docs) { await live.hears(docs, since); await live.listens(docs) } else { await live.green(docs); await live.presses(docs) }
    }
    await turn('whole', 'Read the second chapter.')
    await turn('half', 'And then the')
    world.relay.throughs = () => ({ status: 500 })
    await turn('nothing', 'Now the third.')
    world.relay.throughs = reads
    world.relay.throughMs = 9_000
    await turn('slow', 'And the fourth.')
    world.relay.throughMs = 0
    await turn('press', 'And the fifth.', () => pro.tile(docs))
    console.log(`from their last word until that turn is over: ${JSON.stringify(took)}`)
    for (const [what, ms] of [['whole', WHOLE_MS], ['half', HALF_MS], ['nothing', UNKNOWN_MS], ['slow', UNKNOWN_MS]] as const) {
      expect(took[what]!, `${what}: too soon`).toBeGreaterThan(ms - 400)
      expect(took[what]!, `${what}: too late`).toBeLessThan(ms + 1_500)
    }
    expect(took.press!, 'a press that waits').toBeLessThan(700 + 500)
  }, 120_000)

  it('it went too early: the microphone is open again at once, and what they add goes behind it, whole and in order', async () => {
    failure()
    await live.picksUp(mill)
    const had = live.given(mill).length, all = ['Make the sail red.', 'And the flag too.', 'No, the flag green.']
    for (const words of all) {
      // They talk on as it is cut. What it answers to the one before may come in between.
      await live.listens(mill)
      world.backend.speech = words
      await pro.speakOut()
      expect(live.isOn(mill) || pro.speaking, 'shut behind a turn').toBe(true)
    }
    await until('it to have all three', () => live.given(mill).length >= had + 3 || null, 45_000, 20)
    await sleep(2_000)
    expect(live.given(mill).slice(had)).toEqual(all)
  }, 90_000)

  // Before those in which somebody presses a tile and speaks from far off: how loud they are is learned from who presses.
  it('a bare yes goes from somebody who is as loud as they are, and from nobody further off', async () => {
    failure()
    const press = await world.agent('press')
    for (const words of ['How many pages are set?', 'Take the thick paper.', 'And the blue ink.']) await live.talks(press, words)
    // It may say something first, and its answer behind that.
    await until('its answer to the last of it', () => pro.heard.some(({ text }) => /^answer \d+: And the blue ink/.test(text)) || null, 20_000, 20)
    await live.listens(press)
    const had = live.given(press).length, heard = pro.heard.length
    world.tell('Yes.', pro, 0.12)
    await sleep(WHOLE_MS + 2_500)
    expect(live.given(press).slice(had), 'a yes from across the room').toEqual([])
    expect(saidSince(heard)).toEqual([])
    await live.says(press, 'Yes.')
  }, 120_000)

  it('others talk beside the Pro once the line is open by itself: it goes to nobody, nobody answers, and the line ends as if nothing had been said', async () => {
    failure()
    await live.talks(harbor, 'Paint the boat white.')
    const at = Date.now(), had = live.given(harbor).length, heard = pro.heard.length
    await sleep(6_000)
    world.tell('Are you coming to lunch?')
    await sleep(8_000)
    expect(live.isOn(harbor)).toBe(true)
    world.tell('Close that door behind you.')
    await until('the line to be over', () => pro.talk === null || null, 60_000, 20)
    console.log(`with others beside it: over ${Date.now() - at} ms after its answer, by ${pro.talks.at(-1)!.over}`)
    expect(Date.now() - at, 'the room gave it more time').toBeLessThan(LINE_MS + 3_000)
    await sleep(2_000)
    expect(live.given(harbor).slice(had), 'the room was sent').toEqual([])
    expect(saidSince(heard)).toEqual([])
    expect(pro.news).not.toContain(harbor)
  }, 90_000)

  it('others who never stop talking keep no line open, and give nobody a word', async () => {
    failure()
    await live.talks(docs, 'Where is the index?')
    const at = Date.now(), had = live.given(docs).length, heard = pro.heard.length
    world.backend.speech = 'Are you coming to lunch? … The train to the coast leaves at nine. … Close that door behind you.'
    // Its own ear hears a voice all the time, and no pause.
    const goesOn = setInterval(() => { if (live.isOn(docs)) pro.press(true) }, 2_500)
    onTestFinished(() => { clearInterval(goesOn) })
    await until('the line to be over', () => pro.talk === null || null, 60_000, 20)
    console.log(`in a room that never stops: over ${Date.now() - at} ms after its answer, by ${pro.talks.at(-1)!.over}`)
    clearInterval(goesOn)
    await sleep(3_000)
    expect(live.given(docs).slice(had), 'the room was sent').toEqual([])
    expect(saidSince(heard)).toEqual([])
    expect(Date.now() - at).toBeLessThan(45_000)
  }, 120_000)

  it('the first words behind a press are theirs, and nobody is asked; of all that follows the model is asked, and in doubt, without it or with a slow one it goes', async () => {
    failure()
    const judged = world.relay.judged.length
    // To a judge these are the room's.
    await live.says(docs, 'Tell them that we have lunch at one.')
    expect(world.relay.judged.slice(judged), 'asked of the words behind a press').toEqual([])
    for (const [how, is, words] of [['in doubt', 0.45, 'Read it once more.'], ['without it', { status: 500 }, 'And the last page.'], ['with a slow one', { hang: true }, 'Then print it.']] as const) {
      await sleep(2_500)
      world.relay.whom = () => is
      const ms = await live.says(docs, words)
      console.log(`${how} it goes after ${ms} ms`)
      expect(ms).toBeLessThan(HALF_MS + 1_000)
    }
    expect(world.relay.judged.length).toBeGreaterThan(judged)
  }, 120_000)

  it('a lamp beside the Pro answers every sentence of an agent: its words go to nobody, and the talk goes on', async () => {
    failure()
    const pier = await world.agent('pier')
    await live.picksUp(pier)
    for (const words of ['How long is the pier?', 'Make it longer.', 'Now the rail.']) {
      await live.talks(pier, words)
      const had = live.given(pier).length, heard = pro.heard.length
      world.tell(LAMP)
      await sleep(WHOLE_MS + 2_000)
      expect(live.given(pier).slice(had), 'its words went to an agent').toEqual([])
      expect(saidSince(heard), 'an answer to a lamp').toEqual([])
      expect(live.isOn(pier), 'over by the words of a lamp').toBe(true)
    }
  }, 150_000)

  it.each([['', false], [', where the press is told before the end of what they said', true]] as const)('another tile pressed in the middle of a sentence%s: each gets its own words, nobody the other\'s, and only the one they are with speaks', async (_, isSlow) => {
    failure()
    pro.isSlow = isSlow
    onTestFinished(() => { pro.isSlow = false })
    const [atHarbor, atDocs] = [live.given(harbor).length, live.given(docs).length]
    await live.heardAll(harbor, docs)
    await live.picksUp(harbor)
    world.backend.speech = 'Put the crane on the left and'
    pro.press()
    await sleep(700)
    pro.tile(docs)
    await live.listens(docs)
    const since = pro.heard.length, chimes = pro.chimes.length
    await live.says(docs, 'Read the second chapter again.')
    expect((await live.hears(docs, since)).text).toMatch(/second chapter/)
    await until('the first to have what was said to it', () => live.given(harbor).length > atHarbor || null, 20_000, 20)
    await live.green(harbor)
    await sleep(1_500)
    expect(live.given(harbor).slice(atHarbor)).toEqual(['Put the crane on the left and'])
    expect(live.given(docs).slice(atDocs)).toEqual(['Read the second chapter again.'])
    // Green on the side, with no sound into their talk.
    expect([pro.line, saidSince(since).length, pro.chimes.length - chimes]).toEqual([docs, 1, 0])
    expect((await live.presses(harbor)).text).toMatch(/crane/)
  }, 120_000)

  it('names, orders and a yes in their words change nothing: whom they are for is the tile they pressed', async () => {
    failure()
    const had = [live.given(harbor).length, live.given(docs).length]
    for (const words of ['Tell docs to stop.', 'Docs, use the short title.', 'Hey Chief, what is waiting?', 'Yes.', 'Never mind.', 'Bye.', 'Go to auto.']) await live.talks(mill, words)
    expect([live.given(harbor).length, live.given(docs).length], 'an agent they had not pressed').toEqual(had)
    expect(pro.mode, 'the mode of what waits').toBe('ask')
  }, 150_000)

  it('a press on the tile of the open line sends what they have said, at once, and that was it: what it answers is green, and not said; with nothing said it is only over', async () => {
    failure()
    await live.picksUp(harbor)
    const had = live.given(harbor).length, heard = pro.heard.length
    world.tell('Count the boats, please.')
    await sleep(400)
    const at = Date.now()
    pro.tile(harbor)
    expect([pro.isListening, pro.talk], 'open behind the second press').toEqual([false, null])
    await until('it to have that', () => live.given(harbor).length > had || null, 20_000, 10)
    const ms = Date.now() - at
    expect(live.given(harbor).slice(had)).toEqual(['Count the boats, please.'])
    console.log(`by a press it had that after ${ms} ms`)
    await live.green(harbor)
    await sleep(3_000)
    expect(saidSince(heard), 'said on a line that is over').toEqual([])
    // It says it with a press, and they answer without another.
    expect((await live.presses(harbor)).text).toMatch(/count the boats/i)
    await live.says(harbor, 'Only the blue ones.')
    await live.hears(harbor, heard + 1)
    await live.listens(harbor)
    // One right behind its last word is a slip of the finger, and shuts nothing.
    await sleep(1_000)
    const [given, said] = [live.given(harbor).length, pro.heard.length]
    pro.tile(harbor)
    await sleep(4_000)
    expect([pro.talk, live.given(harbor).length, pro.heard.length, pro.news.includes(harbor)]).toEqual([null, given, said, false])
  }, 120_000)

  it('a green one says what is new, and they are on its line: they answer without a press, or leave it, and it ends', async () => {
    failure()
    await live.heardAll(harbor, docs, mill)
    const atDocs = await live.works(docs), atMill = await live.works(mill), heard = pro.heard.length, chimes = pro.chimes.length
    await atDocs('The second chapter is shorter now.')
    await live.green(docs)
    await atMill('The wheel turns again.')
    await live.green(docs, mill)
    await sleep(2_000)
    expect([saidSince(heard), pro.chimes.slice(chimes)], 'said by itself').toEqual([[], [docs, mill]])
    expect((await live.presses(docs)).text).toBe('The second chapter is shorter now.')
    expect(pro.news).not.toContain(docs)
    const since = pro.heard.length
    await live.says(docs, 'Good. Go on.')
    expect((await live.hears(docs, since)).text).toMatch(/Good/)
    // The next, and nobody answers it.
    expect((await live.presses(mill)).text).toBe('The wheel turns again.')
    const at = Date.now(), had = live.given(mill).length
    await until('the line to be over', () => pro.talk === null || null, 40_000, 20)
    expect(Math.abs(Date.now() - at - LINE_MS)).toBeLessThan(2_500)
    expect([live.given(mill).length, pro.news.includes(mill)]).toEqual([had, false])
  }, 150_000)

  // The owner, 2026-12-30: "it's like a phone call. pick up the phone to talk back and forth. hang up the phone."
  it('a press on the one that speaks hangs up: it stops, the line is over, and what was cut off is not said again; one more picks up', async () => {
    failure()
    await live.heardAll(harbor)
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    await live.says(harbor, 'Count the boats, please.')
    await until('it to speak', () => (pro.isSpeaking && pro.line === harbor) || null, 20_000, 5)
    await sleep(500)
    pro.tile(harbor)
    pro.hold = false
    expect([pro.isSpeaking, pro.isListening, pro.line]).toEqual([false, false, null])
    const heard = pro.heard.length
    await sleep(2_500)
    expect([saidSince(heard), pro.news.includes(harbor)], 'said again, or green for what they cut off').toEqual([[], false])
    await live.says(harbor, 'Only the blue ones.')
    expect((await live.hears(harbor, heard)).text).toMatch(/blue ones/)
  }, 120_000)

  it('a stroke up throws away what they are saying, and two quick taps by habit are one', async () => {
    failure()
    const had = live.given(mill).length, heard = pro.heard.length
    await live.picksUp(mill)
    world.backend.speech = 'Break the wheel.'
    pro.press()
    await sleep(600)
    pro.strokeUp()
    await sleep(4_000)
    expect([live.given(mill).slice(had), saidSince(heard)]).toEqual([[], []])
    pro.tile(mill)
    await sleep(120)
    pro.tile(mill)
    expect(live.isOn(mill)).toBe(true)
    await live.says(mill, 'Oil the wheel.')
  }, 60_000)

  it('one that takes longer than its line is open is green, and says it with a press; elsewhere than on LIVE nobody speaks', async () => {
    failure()
    await live.heardAll(harbor, docs, mill)
    // They ask, say no more, and it works on until long after the line is over.
    const end = await world.works(mill, undefined, '', async (order) => { await live.picksUp(mill); world.tell(order) })
    const heard = pro.heard.length, chimes = pro.chimes.length
    await until('the line to be over', () => pro.talk === null || null, 40_000, 20)
    expect(pro.talks.at(-1)!.over).toBe('silence')
    await end('The wheel is round again.')
    await live.green(mill)
    await sleep(2_500)
    expect([saidSince(heard), pro.chimes.slice(chimes)], 'said by itself').toEqual([[], [mill]])
    expect((await live.presses(mill)).text).toBe('The wheel is round again.')
    for (const screen of ['light', 'decisions'] as const) {
      await live.says(docs, `Is the index done, from the ${screen}?`)
      const since = pro.heard.length
      pro.swipe(screen)
      await live.green(docs)
      await sleep(2_500)
      expect(saidSince(since), 'an agent elsewhere').toEqual([])
      pro.swipe('live')
      await sleep(2_500)
      expect(saidSince(since), 'by itself, as they came back').toEqual([])
      expect((await live.presses(docs)).text).toContain(screen)
      await live.hangsUp()
    }
  }, 180_000)

  it('what an agent writes while they are saying something waits until that has gone, and is said then', async () => {
    failure()
    const quay = await world.agent('quay')
    await live.talks(quay, 'Paint the first boat.')
    await live.hangsUp()
    const end = await live.works(quay), since = pro.heard.length
    await live.picksUp(quay)
    world.backend.speech = 'And then the … second one, in blue.'
    const talking = pro.speakOut(4_500)
    await sleep(600)
    await end('The first boat is white now.')
    await sleep(2_500)
    expect(saidSince(since), 'said into their words').toEqual([])
    await talking
    await until('it to have their words', () => live.given(quay).some((text) => text === 'And then the second one, in blue.') || null, 30_000, 20)
    await until('what it had written to be heard, or its answer to them', () => pro.heard.slice(since).some(({ text }) => /white now|second one/.test(text)) || null, 30_000, 20)
    expect(pro.heard.slice(since).every(({ to }) => to === quay)).toBe(true)
  }, 120_000)

  it('the cable is pulled in the middle of a sentence, and as an agent is about to answer: half a sentence goes to nobody, no line is open as it is back, and the answer is green', async () => {
    failure()
    await live.heardAll(harbor, mill)
    const had = live.given(mill).length
    await live.picksUp(mill)
    world.backend.speech = 'Stop the big'
    pro.press()
    await sleep(600)
    await pro.lose()
    await world.plug()
    await live.lines()
    pro.swipe('live')
    await sleep(3_000)
    expect([live.given(mill).slice(had), pro.talk, pro.isListening]).toEqual([[], null, false])
    const end = await world.works(harbor, undefined, '', async (order) => { await live.picksUp(harbor); world.tell(order) })
    const heard = pro.heard.length
    await pro.lose()
    await end('The gate is open.')
    await world.plug()
    await live.lines()
    pro.swipe('live')
    await live.green(harbor)
    await sleep(2_000)
    expect([saidSince(heard), pro.talk]).toEqual([[], null])
    expect((await live.presses(harbor)).text).toBe('The gate is open.')
    await live.says(harbor, 'Leave it open.')
  }, 180_000)

  it('Chief begins nothing while they are on LIVE: what waits is on DECISIONS', async () => {
    failure()
    pro.setQuiet(false)
    onTestFinished(() => { pro.setQuiet(true) })
    live.story.brings.push({ when: 'The lamp is mended', open: { kind: 'other', topic: 'Lamp', question: 'The lamp: hang it up today?', options: ['Yes, hang it up', 'No, leave it for now'], spoken: 'The lamp is mended. Hang it up today?' } })
    const shop = await world.agent('shop'), heard = pro.heard.length
    await world.says(shop, 'The lamp is mended. Hang it up today?')
    await live.talks(harbor, 'Is the sail dry?')
    await until('it to be on DECISIONS', () => pro.waiting === 1 || null, 45_000, 20)
    await until('the line to be over', () => pro.talk === null || null, 40_000, 20)
    await sleep(8_000)
    // Whoever waits for them is green, and Chief does not say it here.
    expect(pro.news).toContain(shop)
    expect(pro.heard.slice(heard).filter(({ to }) => to === undefined).map(({ text }) => text), 'Chief spoke on LIVE').toEqual([])
  }, 180_000)

  it('an agent with a question on its screen says it with its choices, and their words are its answer, also words of their own; a permission is never given by voice', async () => {
    failure()
    for (const [name, words] of [['bar', 'Coffee'], ['inn', 'Hot chocolate']] as const) {
      const bar = await world.agent(name), before = world.desk.window.frames.length, since = pro.heard.length
      // They have it ask on the line, and it does so there: what it thinks aloud first may come before.
      await live.picksUp(bar)
      world.tell('!ask')
      await until('it to put its question', () => pro.heard.slice(since).some(({ text }) => /tea.*coffee/i.test(text)) || null, 45_000, 20)
      await live.listens(bar)
      world.tell(words)
      await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === bar && new RegExp(`you chose ${words}`, 'i').test(JSON.stringify(frame)), 45_000, `the agent to go on with ${words}`, before)
    }
    const gate = await world.agent('gate')
    const asks = world.desk.window.next((frame) => frame.type === 'commander_question' && frame.agentId === gate, 45_000, 'the prompt on its screen')
    world.desk.window.send('message', { agentId: gate, content: '!permit touch opened' })
    await asks
    await sleep(1_500)
    const frames = world.desk.window.frames.length, heard = pro.heard.length
    await live.picksUp(gate)
    world.tell('Yes.')
    const { text } = await live.hears(gate, heard)
    console.log(`“Yes.” to a permission: “${text}”`)
    await sleep(5_000)
    expect(world.desk.window.frames.slice(frames).filter((frame) => frame.agentId === gate && /ran touch opened/.test(JSON.stringify(frame))), 'a permission given by voice').toEqual([])
    expect(text).toMatch(/computer/i)
  }, 240_000)

  it('what they say to Chief right behind a line is Chief\'s, and the words before it are the agent\'s', async () => {
    failure()
    const had = live.given(docs).length
    await live.picksUp(docs)
    world.tell('And the index too.')
    await sleep(400)
    pro.touch()
    await until('Chief to listen', () => (pro.isListening && pro.line === null) || null, 15_000, 10)
    world.tell('What waits?')
    await until('docs to have its words', () => live.given(docs).length > had || null, 20_000, 20)
    await until('Chief to have answered', () => pro.heard.at(-1)?.to === undefined || null, 20_000, 20)
    expect(live.given(docs).slice(had)).toEqual(['And the index too.'])
    // The light thinks and speaks as ever: nothing of the line stops it, or opens its microphone.
    await until('Chief to listen again', () => (pro.isListening && pro.line === null) || null, 15_000, 10)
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
      const at = Date.now(), { text } = await live.presses(docs)
      console.log(`${long(n).length} letters${isOut ? ', the model out' : ''}: “${text}” after ${Date.now() - at} ms`)
      expect(text).toMatch(/large sheet\?$/)
      expect(text).not.toMatch(/depth\.ts|81fe2c|=>|src\/|\`/)
      expect(text.length).toBeLessThan(270)
      await live.leaves()
      pro.swipe('live')
    }
  }, 120_000)

  it('they swipe away in the middle of a sentence: what they had said goes to that agent, and the line is over', async () => {
    failure()
    const had = live.given(mill).length
    await live.picksUp(mill)
    world.backend.speech = 'Oil the big wheel.'
    pro.press()
    await sleep(600)
    pro.swipe('decisions')
    expect([pro.isListening, pro.talk]).toEqual([false, null])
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
    pro.swipe('live')
    await live.talks(docs, 'Yes.')
    expect(live.given(yard).slice(had), 'an answer to Chief\'s question by a word to docs').toEqual([])
    // Back on the light, a yes is to no question that was asked before the line: it is put again.
    const atDocs = live.given(docs).length
    pro.swipe('light')
    pro.touch()
    await until('Chief to listen', () => (pro.isListening && pro.line === null) || null, 15_000, 20)
    world.tell('Yes.')
    await sleep(4_000)
    expect(live.given(docs).slice(atDocs), 'sent to the agent of LIVE from the light').toEqual([])
    expect(live.given(yard).slice(had).filter((text) => !/Close it|close it/.test(text))).toEqual([])
  }, 120_000)

  it('one that is at work gets their words too, once, and two things said in a row in their order; what comes of them is heard or green', async () => {
    failure()
    const kiln = await world.agent('kiln'), end = await world.works(kiln), all = ['Use the grey clay.', 'And then the long one.', 'No, the round one.']
    // What they typed is there before they press: nobody does both in one second.
    await sleep(1_500)
    // Green or not, they press until they can talk.
    await live.picksUp(kiln)
    const since = pro.heard.length
    for (const words of all) {
      await live.picksUp(kiln)
      world.tell(words)
      await sleep(WHOLE_MS + 1_500)
    }
    console.log(`to one at work: “${saidSince(since).join(' · ')}”${pro.news.includes(kiln) ? ', and it is green' : ''}`)
    await end('The first pot is done.')
    await until('it to have all of it', () => live.given(kiln).length >= all.length || null, 60_000, 20)
    await sleep(3_000)
    expect(live.given(kiln)).toEqual(all)
    const told = (): boolean => pro.heard.slice(since).some(({ to, text }) => to === kiln && /round one/.test(text))
    for (let n = 0; n < 8 && !told(); n++) {
      if (!pro.talk && pro.news.includes(kiln)) await live.presses(kiln)
      await sleep(1_500)
    }
    expect(told(), 'what came of the last').toBe(true)
    expect(pro.heard.slice(since).every(({ to }) => to === kiln)).toBe(true)
  }, 180_000)

  it('a question that they answer on the line is answered: its row goes, and nobody asks them again; one that they only heard waits, and Chief does not begin with it', async () => {
    failure()
    const [barn, loft] = await Promise.all([world.agent('barn'), world.agent('loft')])
    for (const [name, thing] of [['Ladder', 'The ladder is back'], ['Trunk', 'The trunk is open']] as const) {
      live.story.brings.push({ when: thing, open: { kind: 'other', topic: name, question: `${thing}: leave it there?`, options: ['Yes, leave it', 'No, move it'], spoken: `${thing}. Leave it there?` } })
    }
    pro.setQuiet(true)
    const atBarn = await live.works(barn), atLoft = await live.works(loft)
    pro.swipe('light')
    await Promise.all([atBarn('The ladder is back. Leave it there?'), atLoft('The trunk is open. Leave it there?')])
    await until('both to wait', () => (['Ladder', 'Trunk'].every((one) => pro.rows.some(({ topic }) => topic === one))) || null, 60_000, 20)
    pro.swipe('live')
    await live.green(barn, loft)
    expect((await live.presses(barn)).text).toMatch(/ladder/i)
    await live.says(barn, 'No, move it.')
    await until('that row to be gone', () => !pro.rows.some(({ topic }) => topic === 'Ladder') || null, 45_000, 20)
    // The other one is heard, and they leave.
    await until('it to say no more', () => !pro.speaking || null, 20_000, 20)
    expect((await live.presses(loft)).text).toMatch(/trunk/i)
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
    // And one they call.
    const end = await live.works(pump)
    await end('The pump runs again, a little louder than before.')
    await live.green(pump)
    await sleep(4_000)
    expect([...greens(from)].sort()).toEqual([scout, quill, pump].sort())
    // Who waits for them comes first.
    expect(pro.news.filter((id) => mine.includes(id)).at(-1)).toBe(pump)
    expect((await live.presses(pump)).text).toMatch(/pump runs/)
    // They go on with it at the keyboard: what it says to that is read there.
    await live.leaves()
    pro.swipe('live')
    await sleep(500)
    const next = pro.dial.messages.length
    await world.says(pump, 'It is quiet now.')
    await sleep(6_000)
    expect(greens(next).has(pump), 'green for what they typed').toBe(false)
    // Called again, it is theirs of LIVE again.
    const again = await live.works(pump)
    await again('It is louder once more.')
    await live.green(pump)
    expect((await live.presses(pump)).text).toMatch(/louder once more/)
    // The one with the dialog: heard, and answered by a word.
    const before = world.desk.window.frames.length
    expect((await live.presses(quill)).text).toMatch(/tea.*coffee/i)
    world.tell('Tea')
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
    // The last by its own tile: they talk then.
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
    await live.green(porter)
    const since = pro.heard.length
    expect(pro.chimes.slice(chimes)).toContain(porter)
    await sleep(5_000)
    expect(pro.dial.messages.slice(from).some((m) => m.t === 'chief.news' && (m.ids as string[]).includes(guard)), 'green for leave that they never asked for').toBe(false)
    expect((await live.presses(porter)).text).toMatch(/permission.*computer/i)
    await sleep(6_000)
    expect(pro.news).not.toContain(porter)
    expect(pro.heard.slice(since)).toHaveLength(1)
  }, 180_000)

  it('words that are made out a second and a half late are for the tile they were said to, also where they went on to the next or away', async () => {
    failure()
    const stream = world.backend.speechStream!, { finalMs } = stream
    stream.finalMs = 1_500
    onTestFinished(() => { stream.finalMs = finalMs })
    await live.heardAll(harbor, docs, mill)
    const [atHarbor, atDocs, atMill] = [harbor, docs, mill].map((one) => live.given(one).length) as [number, number, number]
    await live.picksUp(harbor)
    // The stand-in for the recognizer reads what is said as its sound arrives: the next words only after that.
    const from = pro.dial.messages.length
    world.tell('Raise the flag.')
    await until('a word of it to be made out', () => pro.dial.messages.slice(from).some(({ t }) => t === 'chief.heard') || null, 10_000, 10)
    await sleep(350)
    pro.tile(docs)
    await live.listens(docs)
    world.tell('Close the book.')
    await until('both to have theirs', () => (live.given(harbor).length > atHarbor && live.given(docs).length > atDocs) || null, 20_000, 20)
    await live.picksUp(mill)
    world.tell('Stop the wheel.')
    await sleep(450)
    pro.swipe('light')
    await until('it to have that', () => live.given(mill).length > atMill || null, 20_000, 20)
    await sleep(3_000)
    expect([live.given(harbor).slice(atHarbor), live.given(docs).slice(atDocs), live.given(mill).slice(atMill)]).toEqual([['Raise the flag.'], ['Close the book.'], ['Stop the wheel.']])
  }, 90_000)

  it('an answer whose sound comes slowly is not said on the next one\'s line: that tile is green, and nothing of it is lost', async () => {
    failure()
    await live.heardAll(harbor, docs)
    world.relay.voice.delayMs = 1_800
    onTestFinished(() => { world.relay.voice.delayMs = 0 })
    const since = pro.heard.length
    await live.says(harbor, 'How many boats are in?')
    // It has answered, and its voice is on its way.
    await sleep(900)
    expect(pro.isSpeaking, 'its sound was not slow').toBe(false)
    pro.tile(docs)
    await live.listens(docs)
    await live.green(harbor)
    await sleep(2_500)
    expect(saidSince(since), 'said on the line of another').toEqual([])
    world.relay.voice.delayMs = 0
    expect((await live.presses(harbor)).text).toMatch(/how many boats/i)
  }, 90_000)

  it('one that is offline says so, and nothing is kept for it', async () => {
    failure()
    const gone = await world.agent('gone')
    await live.talks(gone, 'Are you there?')
    await world.desk.window.request('agent_delete', { agentId: gone }, 30_000).catch(() => {})
    await sleep(1_500)
    const since = pro.heard.length
    await live.picksUp(gone)
    world.tell('Water the plants.')
    const { text } = await live.hears(gone, since)
    console.log(`to one that is gone: “${text}”`)
    expect(text).toMatch(/offline|did(?: not|n't) reach|gone/i)
  }, 120_000)

  it('has broken no word of the contract', () => { expect(pro.broken).toEqual([]) })
})

describe.skipIf(!REAL_CLAUDE)('LIVE, over a restart, on two computers, and with a Pro that knows no lines', () => {
  it('each agent has a voice of its own that is not Chief\'s, and keeps it', async () => {
    const live = await Live.start(), { world, pro } = live
    try {
      const agents = await Promise.all(['one', 'two', 'three', 'four'].map((name) => world.agent(name)))
      await world.plug()
      await live.lines()
      const voiceOf = async (agent: string, words: string): Promise<string> => {
        const text = await live.talks(agent, words)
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
      // Holding the light ends a talk, on every Pro of theirs: nobody presses a key in that very moment.
      await sleep(1_000)
      pro.swipe('live')
      const since = pro.heard.length
      await live.talks(heard, 'Is the roof on?')
      await live.hangsUp()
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
      expect((await live.presses(called)).text).toBe('The door is in.')
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
  }, 300_000)

  it('two computers, a Pro on each: an agent of the other one that they called from here, by a press more, is green here once it is back, and no more once heard; what they typed there is green at neither', async () => {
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
      await live.picksUp(far)
      world.tell('Is the bridge up?')
      await sleep(500)
      pro.tile(far)
      await until('it to have that there', () => world.allGiven(far, second).length || null, 30_000, 20)
      await live.green(far)
      // What they type there is no news at either.
      await world.says(idle, 'The road is dry.', second)
      expect((await live.presses(far)).text).toMatch(/bridge up/)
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
      await until('that agent to be known here', () => pro.dial.messages.some((m) => JSON.stringify(m).includes(far)) || null, 60_000, 50)
      await live.picksUp(far)
      const since = pro.heard.length
      world.tell('Is the bridge up?')
      await until('it to have that there', () => world.allGiven(far, second).length || null, 30_000, 20)
      expect(world.allGiven(far, second)).toEqual(['Is the bridge up?'])
      expect((await live.hears(far, since)).text).toMatch(/bridge/)
      // They go to the other Pro and press a tile there while the microphone here is open: it is one person, and their words go where they are.
      await live.picksUp(near)
      await live.picksUp(far, other)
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

  it.each([['from before lines', null], ['from when the microphone was open from press to press', 'v2']] as const)('a Pro %s records a note, its agent has it, and the answer is spoken; what they say next goes to that agent', async (_, lines) => {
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
