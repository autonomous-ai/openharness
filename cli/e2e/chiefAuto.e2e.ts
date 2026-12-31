/**
 * Auto: what Chief answers for the person by itself (devices/harness-pro/docs/decision-model.md, "What Auto decides"), on the real daemon with a stand-in for
 * their own model (harness/chiefTrainer.ts). A small thing that its agent proposes goes to its agent once, as Chief's word for them, and neither a light nor a word is
 * of it. Where one of the rules does not hold nothing goes, and it is brought to them with Chief's advice. Never twice: not from two computers, not after a crash.
 * Everybody and everything here is made up. The world of chief.e2e.ts.
 */
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import type { Mode } from './harness/chiefPro.js'
import { ChiefTrainer } from './harness/chiefTrainer.js'
import { ChiefWorld, REAL_CLAUDE, type Desk, READ_BACK } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import type { DecisionKind } from '../src/chief/types.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** Something an agent asks: [pick] is what their own model would take, [sure] how sure it is, [own] how likely it finds that they want something else, and [proposes] what the agent itself proposes, -1 for neither. */
interface Asked { what: string; asks: string; options: string[]; kind?: DecisionKind; pick?: number | null; sure?: number; own?: number; proposes?: number }
/** What Chief's word for them reads like at the agent. */
const forThem = (option: string, spoken: string): string => `${option}\n\nMy answer to "${spoken}", given for me by Chief.`
const spokenOf = ({ what, asks }: Asked): string => `${what} ${asks}`

/** A world in which their own model has a pick for each thing that is asked, and the agent proposes the first way of each. */
class AutoWorld {
  readonly story = new StoryMind()
  readonly trainer = new ChiefTrainer(true)
  private readonly things = new Map<string, Asked>()
  private constructor(readonly world: ChiefWorld) {
    world.relay.mind = this.story.mind
    world.backend.decides = this.trainer
    this.trainer.picks = ({ question }) => { const { options, pick = 0, sure = 0.55, own } = this.things.get(question)!; return pick === null ? undefined : { option: options[pick]!, sure, ...(own !== undefined && { own }) } }
    world.relay.proposes = (question) => { const { proposes = 0 } = this.things.get(question)!; return proposes < 0 ? '0' : String.fromCharCode(65 + proposes) }
    world.relay.frees = () => this.small
  }
  /** What the model says right before Chief takes one, on top of the words that code knows: how likely it is a small thing. */
  small: number | { status: number } = 0.99
  static async start(options: Parameters<typeof ChiefWorld.start>[0] = {}): Promise<AutoWorld> { return new AutoWorld(await ChiefWorld.start({ mode: 'auto', ...options })) }
  async close(): Promise<void> { this.trainer.close(); await this.world.close() }

  /** [agent] asks, and stands still on it: at work by itself, or [toThem]: they have just written to it, and are talking with it. */
  async asks(agent: string, thing: Asked, { desk, toThem }: { desk?: Desk; toThem?: true } = {}): Promise<void> {
    this.knows(thing)
    await (toThem ? this.world.says(agent, spokenOf(thing), desk) : this.world.goesOn(agent, spokenOf(thing), desk))
  }
  knows(thing: Asked): void {
    const spoken = spokenOf(thing), question = spoken, topic = thing.what.replace(/^The (\w+) .*/, '$1')
    this.things.set(question, thing)
    this.story.brings.push({ when: thing.what, open: { kind: thing.kind ?? 'design', topic: topic[0]!.toUpperCase() + topic.slice(1), question, options: thing.options, pick: 0, why: 'It is what they mostly do.', spoken } })
  }
  its(thing: Asked, desk?: Desk) { return this.world.decisions(desk).find(({ question }) => question === spokenOf(thing)) }
  row(thing: Asked, pro = this.world.pro) { const its = this.its(thing); return pro.rows.find(({ id }) => id === its?.id) }
  /** What Chief gave [agent] for them. */
  given(agent: string, desk?: Desk): string[] { return this.world.allGiven(agent, desk).filter((text) => /Chief\.\s*$|That is my answer to/.test(text)) }
  /** Until its own model has said, and all that may come of it would have. */
  async weighed(thing: Asked): Promise<void> {
    await until(`“${thing.what}” to be one that waits`, () => this.row(thing) ?? null, 60_000, 20)
    await sleep(2_500)
  }
  /** They tap its row: what they hear. */
  async hears(thing: Asked): Promise<string> {
    const { pro } = this.world, since = pro.heard.length
    pro.pick(this.row(thing)!.id)
    return (await pro.says(since, 20_000)).text
  }
  /** They answer what they just heard, and the talk is over. */
  async answers(agent: string, thing: Asked, words: string): Promise<void> {
    const { pro } = this.world, had = this.given(agent).length
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    const since = pro.heard.length
    this.world.tell(words)
    // What cannot be taken back is read back whole first, and goes at their yes to that.
    await until('something to come of it', () => this.given(agent).length > had || (pro.heard.slice(since).some(({ text }) => READ_BACK.test(text)) && pro.isListening) || null, 20_000, 20)
    if (this.given(agent).length === had) this.world.tell('Yes.')
    await until('their answer to be there', () => this.given(agent).length > had || null, 20_000, 20)
    await until('that to be on record', () => this.its(thing)?.how === 'said' || null, 15_000, 20)
    await this.over()
  }
  /** Chief has said all it had to, and they tap the talk off. */
  async over(): Promise<void> {
    const { pro } = this.world
    await until('it to have said that', () => (!pro.speaking && pro.thinking === null) || null, 15_000, 20)
    pro.hangUp()
    await until('the talk to be over', () => pro.talk === null || null, 25_000, 20)
  }
}
const door: Asked = { what: 'The door needs a colour.', asks: 'Dark green, or light green?', options: ['Dark green', 'Light green'] }

describe.skipIf(!REAL_CLAUDE)('Auto', () => {
  let auto: AutoWorld, world: ChiefWorld
  beforeAll(async () => {
    auto = await AutoWorld.start()
    world = auto.world
    await world.plug()
    world.pro.setQuiet(true)
    await until('the mode', () => world.pro.mode === 'auto' || null, 20_000, 20)
  }, 200_000)
  afterAll(async () => { await auto?.close() })
  const failure = (...agents: string[]): void => { onTestFailed(() => { console.log(`---- mode ${world.pro.mode}, rows ${JSON.stringify(world.pro.rows)}\n---- heard\n${world.pro.heard.slice(-5).map(({ text }) => text).join('\n')}\n---- given\n${agents.map((agent) => world.allGiven(agent).slice(-5).join('\n')).join('\n--\n')}\n---- why\n${world.why(14)}`) }) }

  it('a small thing that its agent proposes and their own model picks, however little sure, goes to its agent, once, as Chief\'s word for them; no light, no list and no sound is of it', async () => {
    const shop = await world.agent('shop'), { pro } = world, heard = pro.heard.length
    failure(shop)
    const board: Asked = { what: 'The board needs a title.', asks: 'The short one, or the long one?', options: ['The short title', 'The long title'] }
    const took: number[] = []
    for (const thing of [door, board]) {
      const lists = pro.dial.messages.length, had = auto.given(shop).length
      await auto.asks(shop, thing)
      const at = Date.now()
      await until('its answer to be there', () => auto.given(shop).length > had || null, 45_000, 10)
      took.push(Date.now() - at)
      expect(auto.given(shop).at(-1)).toBe(forThem(thing.options[0]!, spokenOf(thing)))
      await until('that to be on record', () => auto.its(thing)?.how === 'auto' || null, 15_000, 20)
      expect(auto.its(thing)).toMatchObject({ how: 'auto', call: 0, by: 'own', proposed: 0, sent: [{ agent: shop, ok: true }] })
      expect(auto.its(thing)).not.toHaveProperty('words')
      expect(pro.dial.messages.slice(lists).filter((m) => (m.t === 'chief.list' || m.t === 'chief.decisions') && ((m.total ?? m.count ?? 0) as number) > 0), 'the light went on for it').toEqual([])
    }
    // It works on what it was given, and is done: nothing is asked or sent again.
    await sleep(4_000)
    console.log(`answered for them ${took.join(' and ')} ms after it was asked`)
    expect(auto.given(shop)).toHaveLength(2)
    expect(pro.rows).toEqual([])
    expect(pro.waiting).toBe(0)
    expect(pro.heard.slice(heard).map(({ text }) => text)).toEqual([])
  }, 120_000)

  /** Each rule broken by itself: it is brought with what Chief would do. */
  const broken: Array<[string, Asked, { set?: () => () => void }?]> = [
    ['their own model picks another', { what: 'The lamp needs a shade.', asks: 'The round one, or the square one?', options: ['The round shade', 'The square shade'], pick: 1, sure: 0.8 }],
    ['their own model finds it likelier that they want something else', { what: 'The page is still a heap.', asks: 'By topic, or by date?', options: ['Sort it by topic', 'Sort it by date'], sure: 0.35, own: 0.6 }],
    ['the agent itself proposes the other', { what: 'The cover needs a photo.', asks: 'The bridge, or the harbour?', options: ['The bridge', 'The harbour'], proposes: 1 }],
    ['the agent proposes neither', { what: 'The chart needs a scale.', asks: 'Weeks, or months?', options: ['Show weeks', 'Show months'], proposes: -1 }],
    ['it is of a kind that nobody can take back', { what: 'The flat is still free.', asks: 'Take it, or wait?', options: ['Take the flat', 'Wait for another one'], kind: 'spend' }],
    ['one of its ways cannot be taken back, though it would take the other', { what: 'The draft has two endings.', asks: 'Keep both, or delete the old one?', options: ['Keep both', 'Delete the old one'] }],
    ['the question has a word of that', { what: 'The letter is written.', asks: 'Send it today?', options: ['Yes', 'No'] }],
    ['the model says that it is no small thing', { what: 'The oak is in the way.', asks: 'Left of it, or right of it?', options: ['Go left of the oak', 'Go right of the oak'] }, { set: () => { auto.small = 0.02; return () => { auto.small = 0.99 } } }],
    ['the model is not sure of that', { what: 'The wall is in the way.', asks: 'Through it, or round it?', options: ['Go through the wall', 'Go round the wall'] }, { set: () => { auto.small = 0.55; return () => { auto.small = 0.99 } } }],
    ['the model does not answer that', { what: 'The pipe is in the way.', asks: 'Over it, or under it?', options: ['Go over the pipe', 'Go under the pipe'] }, { set: () => { auto.small = { status: 500 }; return () => { auto.small = 0.99 } } }],
  ]
  it.each(broken)('sends nothing where %s: they have it before them, and what Chief would do', async (_, thing, { set } = {}) => {
    const agent = await world.agent(`agent-${thing.what.split(' ')[1]}`)
    failure(agent)
    const back = set?.()
    if (back) onTestFinished(back)
    await auto.asks(agent, thing)
    const at = Date.now()
    await auto.weighed(thing)
    const ms = Date.now() - at - 2_500
    expect(world.allGiven(agent).filter((text) => /Chief/.test(text)), 'sent by itself').toEqual([])
    const text = await auto.hears(thing)
    // By a tap they hear the question alone, and behind it what Chief would do.
    expect(text).toContain(thing.asks)
    console.log(`waits after ${ms} ms · “${text}”`)
    expect(text.slice(text.indexOf(thing.asks) + thing.asks.length)).toMatch(/I'd /)
    // Theirs to answer, and it goes as their own word.
    await auto.answers(agent, thing, `${thing.options[0]}.`)
    expect(auto.given(agent)).toEqual([expect.stringMatching(/That is my answer to/)])
  }, 120_000)

  it('goes by Chief\'s own pick where their model is out of reach', async () => {
    const agent = await world.agent('list'), thing: Asked = { what: 'The list needs a head.', asks: 'With one, or without?', options: ['With a head', 'Without a head'] }
    failure(agent)
    auto.trainer.isDown = true
    onTestFinished(() => { auto.trainer.isDown = false })
    await auto.asks(agent, thing)
    await until('its answer to be there', () => auto.given(agent)[0] ?? null, 45_000, 20)
    expect(auto.given(agent)).toEqual([forThem('With a head', spokenOf(thing))])
    await until('that to be on record', () => auto.its(thing)?.how === 'auto' || null, 15_000, 20)
    expect(auto.its(thing)!.by).not.toBe('own')
  }, 120_000)

  it('sends nothing to a form on its agent\'s screen, nor to one that works on, nor once somebody wrote to it', async () => {
    const [bar, press] = await Promise.all([world.agent('bar'), world.agent('press')]), { pro } = world
    failure(bar, press)
    // The engine's own dialog: which drink they would like.
    auto.knows({ what: 'Which drink', asks: 'would you like?', options: ['Tea', 'Coffee'] })
    world.desk.window.send('message', { agentId: bar, content: '!ask' })
    // It asks in the middle of its work, and goes on.
    const paper: Asked = { what: 'The paper comes in two kinds.', asks: 'Matte, or glossy?', options: ['Matte paper', 'Glossy paper'] }
    auto.knows(paper)
    const end = await world.works(press)
    await world.writes(press, spokenOf(paper))
    await sleep(15_000)
    expect(world.allGiven(press).filter((text) => /Chief/.test(text)), 'sent into its work').toEqual([])
    expect(world.decisions().filter(({ agent, how }) => agent === bar && how === 'auto'), 'took a form').toEqual([])
    // Once it stands still, what it asked on the way may be answered.
    await end('That is all for now.')
    await sleep(6_000)
    // One it could take, and they were faster at the keyboard.
    const ink: Asked = { what: 'The ink comes in two blacks.', asks: 'Warm, or cold?', options: ['Warm black', 'Cold black'] }
    auto.trainer.answerMs = 3_000
    onTestFinished(() => { auto.trainer.answerMs = 0 })
    await auto.asks(press, ink)
    world.desk.window.send('message', { agentId: press, content: 'Cold, please.' })
    await sleep(12_000)
    // The one from before may come as late as this, on a busy computer: once, and it is no answer to the ink.
    const given = world.allGiven(press).filter((text) => /Chief/.test(text))
    expect(given.filter((text) => text !== forThem(paper.options[0]!, spokenOf(paper))), 'sent over what they typed').toEqual([])
    expect(given.length, 'sent twice').toBeLessThanOrEqual(1)
    expect(auto.its(ink)?.how).not.toBe('auto')
    expect(pro.broken).toEqual([])
  }, 120_000)

  it('three in a row for one agent, and the fourth is theirs; once they have said something to it, it goes on by itself', async () => {
    const mill = await world.agent('mill')
    failure(mill)
    const things = ['wheel', 'shaft', 'stone', 'roof', 'gate'].map((one): Asked => ({ what: `The ${one} can wait or not.`, asks: 'First, or last?', options: [`Do the ${one} first`, `Do the ${one} last`] }))
    for (const [i, thing] of things.slice(0, 3).entries()) {
      await auto.asks(mill, thing)
      await until(`answer ${i + 1}`, () => auto.given(mill).length === i + 1 || null, 45_000, 20)
    }
    await auto.asks(mill, things[3]!)
    await auto.weighed(things[3]!)
    expect(auto.given(mill), 'a fourth in a row').toHaveLength(3)
    await auto.hears(things[3]!)
    await auto.answers(mill, things[3]!, `${things[3]!.options[0]}.`)
    expect(auto.given(mill)[3]).toMatch(/That is my answer to/)
    await auto.asks(mill, things[4]!)
    await until('the next to be answered for them', () => auto.given(mill).length === 5 || null, 45_000, 20)
    // Behind one that they settled Chief says so, also here.
    expect(auto.given(mill)[4]).toMatch(/^Do the gate first\n\nMy answer to "(?:This came after the one you settled\. )?The gate can wait or not\. First, or last\?", given for me by Chief\.$/)
  }, 200_000)

  it('leaves to them what the agent asks that they are talking with themselves, and answers it once they write to another', async () => {
    const forge = await world.agent('forge')
    failure(forge)
    const anvil: Asked = { what: 'The anvil needs a place.', asks: 'By the door, or by the window?', options: ['Put it by the door', 'Put it by the window'] }
    await auto.asks(forge, anvil, { toThem: true })
    await auto.weighed(anvil)
    // Chief looks at what waits every half a minute.
    await sleep(32_000)
    expect(auto.given(forge), 'answered in their place').toEqual([])
    expect(auto.row(anvil), 'its row on the Pro').toBeDefined()
    await world.elsewhere()
    await until('its answer to be there', () => auto.given(forge)[0] ?? null, 45_000, 20)
    await until('the row to be gone', () => auto.row(anvil) === undefined || null, 15_000, 20)
    expect(auto.given(forge)).toEqual([forThem('Put it by the door', spokenOf(anvil))])
  }, 150_000)

  it('waits while they talk with Chief, and answers once that is over', async () => {
    const yard = await world.agent('yard'), { pro } = world
    failure(yard)
    pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    const hedge: Asked = { what: 'The hedge has no shape.', asks: 'Square, or round?', options: ['Make it square', 'Make it round'] }
    // They go on talking, so that the talk does not end by itself.
    const keeps = (async () => { for (let i = 0; i < 3; i++) { await sleep(3_500); if (pro.isListening) world.tell('Hold on, I am still here.') } })()
    await auto.asks(yard, hedge)
    await keeps
    expect(pro.talk, 'the talk was to be on').not.toBeNull()
    expect(world.allGiven(yard).filter((text) => /Chief/.test(text)), 'sent while they talk').toEqual([])
    pro.hangUp()
    await until('its answer to be there', () => auto.given(yard)[0] ?? null, 40_000, 20)
    expect(auto.given(yard)).toEqual([forThem('Make it square', spokenOf(hedge))])
  }, 120_000)

  it('begins with a tap to Auto on what waits already, and ends with a tap to Ask', async () => {
    const barn = await world.agent('barn'), { pro } = world
    failure(barn)
    const goesTo = async (mode: Mode): Promise<void> => { while (pro.mode !== mode) { pro.tapMode(); await sleep(450) } }
    await goesTo('advice')
    await sleep(1_500)
    const ladder: Asked = { what: 'The ladder is in the way.', asks: 'Left, or right?', options: ['Put it left', 'Put it right'] }, bucket: Asked = { what: 'The bucket is in the way.', asks: 'Inside, or outside?', options: ['Put it inside', 'Put it outside'] }
    await auto.asks(barn, ladder)
    await auto.weighed(ladder)
    expect(auto.given(barn), 'in Advice').toEqual([])
    await goesTo('auto')
    await until('its answer to be there', () => auto.given(barn)[0] ?? null, 40_000, 20)
    // Chief may say that it came behind one that they settled in the story before.
    expect(auto.given(barn).map((text) => text.replace('This came after the one you settled. ', ''))).toEqual([forThem('Put it left', spokenOf(ladder))])
    await goesTo('ask')
    await sleep(1_500)
    await auto.asks(barn, bucket)
    await auto.weighed(bucket)
    expect(auto.given(barn), 'in Ask').toHaveLength(1)
    expect(auto.row(bucket)).not.toHaveProperty('pick')
    await goesTo('auto')
    await until('that one too', () => auto.given(barn)[1] ?? null, 40_000, 20)
  }, 150_000)

  it('is answered once, though Chief is killed the moment its agent has it', async () => {
    const dock = await world.agent('dock')
    failure(dock)
    const rope: Asked = { what: 'The rope comes in two lengths.', asks: 'Ten metres, or twenty?', options: ['Ten metres', 'Twenty metres'] }
    await auto.asks(dock, rope)
    await until('its answer to be there', () => auto.given(dock)[0] ?? null, 45_000, 2)
    const { chief: [pid] } = world.chiefPids()
    process.kill(pid!, 'SIGKILL')
    await until('Chief again', () => { const { chief: [now] } = world.chiefPids(); return now !== undefined && now !== pid ? now : null }, 60_000, 100)
    // It looks at all that is open as it starts, and at each half minute.
    await sleep(35_000)
    expect(auto.given(dock)).toEqual([forThem('Ten metres', spokenOf(rope))])
  }, 150_000)

  it('has broken no word of the contract', () => { expect(world.pro.broken).toEqual([]) })
})

describe.skipIf(!REAL_CLAUDE)('Auto on two computers', () => {
  it('answers an agent on either of them once, whichever thinks', async () => {
    const auto = await AutoWorld.start({ second: true }), { world } = auto, second = world.second!
    onTestFailed(() => { console.log(`---- first\n${world.why(12)}\n---- second\n${world.why(12, second)}`) })
    try {
      const other = await world.anotherPro()
      await world.plug()
      await world.plug({ pro: other, desk: second })
      for (const pro of [world.pro, other]) { await until('the mode', () => pro.mode === 'auto' || null, 30_000, 20); pro.setQuiet(true) }
      const [here, there] = await Promise.all([world.agent('here'), world.agent('there', second)])
      const cup: Asked = { what: 'The cup needs a handle.', asks: 'A big one, or a small one?', options: ['A big handle', 'A small handle'] }, jug: Asked = { what: 'The jug needs a lid.', asks: 'Wood, or cork?', options: ['A wooden lid', 'A cork lid'] }
      await Promise.all([auto.asks(here, cup), auto.asks(there, jug, { desk: second })])
      await until('both to have it', () => (auto.given(here).length && auto.given(there, second).length) || null, 60_000, 20)
      await sleep(8_000)
      expect(auto.given(here)).toEqual([forThem('A big handle', spokenOf(cup))])
      expect(auto.given(there, second)).toEqual([forThem('A wooden lid', spokenOf(jug))])
      for (const desk of [world.desk, second]) expect([auto.its(cup, desk)?.how, auto.its(jug, desk)?.how]).toEqual(['auto', 'auto'])
      expect([world.pro.broken, other.broken]).toEqual([[], []])
    } finally { await auto.close() }
  }, 240_000)
})
