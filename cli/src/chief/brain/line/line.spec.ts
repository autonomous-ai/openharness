/** LIVE as a desk phone (devices/harness-pro/docs/live-talk.md): what goes to whom, what is spoken when, and which tiles are green. Made-up work only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../../shared/book.js'
import type { ChiefAgent, ChiefClip, ChiefLine, Decision } from '../../types.js'
import { FakeDevices, FakeReader, folder } from '../testing/fakes.js'
import { openLine, type Line, type LineOptions } from './line.js'
import { byCode, isPlain, saysNothingYet } from './says.js'

let reader: FakeReader, devices: FakeDevices, line: Line, site: ChiefAgent, docs: ChiefAgent, dir: string, notes: number, open: Decision[], talking: boolean
/** What the model was given, and what it makes of it. */
let asked: string[], writes: (text: string) => string
const pass = async (ms = 10): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const start = (more: Partial<LineOptions> = {}): Line => line = openLine({
  book: new Book(dir), reader, decisions: { all: () => open }, devices, access: { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, voices: ['v-oak', 'v-elm', 'v-fir'], tongue: () => 'en',
  isTalking: () => talking, trace: () => 's1', log: (text) => { if (process.env.LOUD) console.log(text) }, ...more,
})
const take = async (one: ChiefLine): Promise<boolean> => { const took = line.takes(one); await pass(); return took }
/** They press a tile, and the microphone is open. They press it again: what they said goes, and the line is over with that, which may be told [before] the words are read. */
const press = (agent: ChiefAgent): Promise<boolean> => take({ touch: 'talk', to: agent.id })
const says = async (agent: ChiefAgent, text: string, before = false): Promise<void> => {
  if (before) await take({ over: 'end' })
  await take({ heard: { id: `v${++notes}`, text, to: agent.id } })
  if (!before) await take({ over: 'end' })
}
/** Their words stand in its conversation, as what they typed does. */
const has = (agent: ChiefAgent, text: string): void => { reader.write(agent, 'person', text) }
/** They said that to [agent] on LIVE a while ago, at another computer of theirs: they are not with it any more, and what comes of it rings. */
const calls = (agent: ChiefAgent, text: string): void => { new Book(dir).write('talk', { t: new Date().toISOString(), heard: text, said: '', to: agent.id }); line.shared(); vi.setSystemTime(Date.now() + 1); has(agent, text) }
const writesTo = async (agent: ChiefAgent, text: string): Promise<void> => { reader.write(agent, 'agent', text); await pass() }
const last = (): ChiefClip | undefined => devices.clips.at(-1)
/** They heard it to its end, and that is a turn as well. */
const heard = async (clip = last()): Promise<void> => { await take({ said: { id: clip!.id, ok: true } }); await take({ over: 'end' }) }

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => { const text = (JSON.parse(body) as { messages: Array<{ content: string }> }).messages[0]!.content; asked.push(text); return new Response(JSON.stringify({ content: [{ type: 'text', text: writes(text) }] })) })
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices()
  ;[site, docs, notes, open, talking, asked, writes] = [reader.add('Site'), reader.add('Docs'), 0, [], false, [], () => 'It is done.']
  start()
  await take({ screen: 'live' })
})
afterEach(async () => { await line.close(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('what they say', () => {
  it('goes to the agent whose tile they pressed, word for word', async () => {
    await press(site)
    expect(devices.clips).toEqual([])
    await says(site, 'Um, tell Docs that the page is, like, fine. Ship it?')
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Um, tell Docs that the page is, like, fine. Ship it?' }])
    // Nothing is said to it, and no microphone opens by itself.
    expect([devices.ends, devices.missed, devices.clips, asked]).toEqual([1, 1, [], []])
  })
  describe('that waits behind a draft in its prompt, or for the end of its turn', () => {
    beforeEach(() => { devices.taking = async () => ({ ok: true, held: true, id: 'h1' }) })
    it('is told of, as no tile says "Sent" for that', async () => {
      await press(site)
      await says(site, 'Ship it tonight.')
      expect(devices.sends).toHaveLength(1)
      expect(devices.clips).toMatchObject([{ text: 'That waits until my prompt is free.', to: site.id, answers: 'v1' }])
      // Where that cannot be said, nothing is.
      devices.takes = () => false
      await says(site, 'And the menu.')
      expect([devices.clips.length, devices.missed]).toEqual([1, 1])
    })
    it('and never gets there: it says that too, where they are with it, else its tile is green for it', async () => {
      await press(site)
      await says(site, 'Ship it tonight.')
      await heard()
      expect(await take({ sent: { id: 'h1', agentId: site.id, ok: false, reason: 'It is not running.' } })).toBe(true)
      expect(devices.clips.map((clip) => clip.text)).toEqual(['That waits until my prompt is free.', "That did not reach me. I'm offline."])
      await heard()
      await says(site, 'Once more, then.')
      await heard()
      await pass(61_000)
      await take({ sent: { id: 'h1', agentId: site.id, ok: false } })
      expect(devices.green.at(-1)).toEqual([site.id])
      await take({ touch: 'next', to: site.id })
      expect(last()!.text).toBe('That did not reach me. Say it once more?')
    })
    it('and does get there: nothing more is said; and what Chief itself had sent is Chief\'s', async () => {
      await press(site)
      await says(site, 'Ship it tonight.')
      await heard()
      expect(await take({ sent: { id: 'h1', agentId: site.id, ok: true } })).toBe(true)
      expect([devices.clips.length, devices.green.flat()]).toEqual([1, []])
      expect(await take({ sent: { id: 'h1', agentId: site.id, ok: true } })).toBe(false)
      expect(await take({ sent: { id: 'h9', agentId: site.id, ok: false } })).toBe(false)
    })
  })
  it('goes to the one it was recorded for, whatever is pressed meanwhile', async () => {
    await press(site)
    await press(docs)
    await says(site, 'Go on with the menu.')
    await says(docs, 'Use the short title.')
    expect(devices.sends.map((one) => one.agentId)).toEqual([site.id, docs.id])
  })
  it('what a lamp beside it answers goes nowhere, and is taken out of what they said', async () => {
    await press(site)
    for (const _ of [1, 2, 3]) await says(site, "Sorry. I couldn't answer that. Could you ask me again?")
    expect(devices.sends).toEqual([])
    await says(site, "Open it tonight. Sorry, I couldn't answer that.")
    expect(devices.sends.map((one) => one.text)).toEqual(['Open it tonight.'])
  })
  it('is nothing, between two presses: nothing goes, and nobody says a word', async () => {
    await press(site)
    await take({ over: 'tap' })
    await press(site)
    await says(site, '  ')
    await pass(30_000)
    expect([devices.sends, devices.clips, devices.green.flat()]).toEqual([[], [], []])
  })
  it('goes though they swipe away in the middle of it, and its answer is green then', async () => {
    await press(site)
    await take({ screen: 'light' })
    await says(site, 'Is the menu ready?', true)
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Is the menu ready?' }])
    has(site, 'Is the menu ready?')
    await writesTo(site, 'It is ready.')
    expect([devices.clips, devices.green.at(-1)]).toEqual([[], [site.id]])
  })
  it.each([
    ['It is not running.', "That did not reach me. I'm offline."], ['It is asking for permission on its screen. That is answered at the keyboard.', 'I need your permission first. That waits at the computer.'], ['Words already wait in its prompt. They have to be sent or cleared first.', 'That did not reach me. Words already wait in my prompt.'], ['It did not take them. Try again.', 'That did not reach me. Say it once more?'],
  ])('an agent that does not get them says so itself: %s', async (reason, said) => {
    devices.taking = async () => ({ ok: false, reason })
    await press(site)
    await says(site, 'Go on.')
    expect(last()).toMatchObject({ text: said, to: site.id, answers: 'v1' })
  })
})

describe('its answer', () => {
  it.each([['after', false], ['before', true]])('is spoken by itself while they are with it, in its own voice, where the end of their turn is told %s their words', async (_, isBefore) => {
    await press(site)
    await says(site, 'Is the menu ready?', isBefore)
    has(site, 'Is the menu ready?')
    await writesTo(site, 'Yes, the menu is ready. Shall I print it?')
    expect(last()).toMatchObject({ text: 'Yes, the menu is ready. Shall I print it?', to: site.id, voice: expect.stringMatching(/^v-/) })
    expect(asked).toEqual([])
    await heard()
    await press(site)
    await says(site, 'Yes, print it.', isBefore)
    has(site, 'Yes, print it.')
    await writesTo(site, 'Printed.')
    expect([last()!.text, last()!.voice]).toEqual(['Printed.', devices.clips[0]!.voice])
    expect(devices.green.flat()).toEqual([])
  })
  it('a long one is said short, by the model of the talk, in the first person', async () => {
    writes = () => 'The menu is done, on thick paper. Shall I print two hundred?'
    await press(site)
    await says(site, 'How is the menu?')
    has(site, 'How is the menu?')
    await writesTo(site, `The menu is done.\n\n- built \`src/menu/index.ts\`\n- ran 41 tests in 11.2s\n\n${'It took a while. '.repeat(30)}\nShall I print two hundred?`)
    expect(last()!.text).toBe('The menu is done, on thick paper. Shall I print two hundred?')
    expect(asked[0]).toMatch(/They said to it: "How is the menu\?"[^]*Speak English\./)
  })
  it('does not turn its tile green while that is being written: they are with it, and hear it', async () => {
    let write = (_: Response): void => {}
    vi.stubGlobal('fetch', () => new Promise<Response>((done) => { write = done }))
    await press(site)
    await says(site, 'How is the menu?')
    has(site, 'How is the menu?')
    await writesTo(site, `Done.\n\n- one\n${'More of it. '.repeat(40)}`)
    await pass(2_000)
    write(new Response(JSON.stringify({ content: [{ type: 'text', text: 'The menu is done.' }] })))
    await pass()
    await heard()
    expect([last()!.text, devices.green.flat()]).toEqual(['The menu is done.', []])
  })
  it('what only says that it begins is not spoken, and what comes of it is', async () => {
    await press(site)
    await says(site, 'Fix the oven page.')
    has(site, 'Fix the oven page.')
    reader.write(site, 'agent', "I'll look at the oven page first.", { state: 'working' })
    await pass()
    expect(devices.clips).toEqual([])
    reader.write(site, 'agent', 'The oven page works again.', { state: 'idle' })
    await pass()
    expect(devices.clips.map((clip) => clip.text)).toEqual(['The oven page works again.'])
  })
  it('of one that works comes in the middle of its turn, and the end of the turn as well', async () => {
    const working = { state: 'working' as const }
    reader.change(site, working)
    await press(site)
    await says(site, 'Which colour is the door?')
    // What it was at when they said it is no answer to them.
    reader.write(site, 'agent', 'Tests are running.', working)
    await pass()
    expect(devices.clips).toEqual([])
    reader.write(site, 'person', 'Which colour is the door?', working)
    reader.write(site, 'agent', 'The door is blue, by the way.', working)
    await pass()
    expect(last()!.text).toBe('The door is blue, by the way.')
    reader.write(site, 'agent', 'All of it is painted now.', { state: 'idle' })
    await pass()
    expect(last()!.text).toBe('All of it is painted now.')
  })
  it('nor in the moment that the Pro takes it, whatever another agent does then', async () => {
    let takes = (_: boolean): void => {}
    const say = devices.say.bind(devices)
    devices.say = async (clip) => await new Promise<boolean>((done) => { takes = done }) && await say(clip)
    await press(site)
    await says(site, 'How is the menu?')
    has(site, 'How is the menu?')
    await writesTo(site, 'The menu is done.')
    calls(docs, 'Write it.')
    await writesTo(docs, 'It is written.')
    expect(devices.green.at(-1)).toEqual([docs.id])
    takes(true)
    await pass()
    expect([last()!.text, devices.green.at(-1)]).toEqual(['The menu is done.', [docs.id]])
  })
  it.each([['is taken', true, ['The cover is done.', 'All of the menu is done.']], ['is not', false, ['All of the menu is done.']]])('nor while two things of its are on the way at once: both are said in their order, or the last where the first %s', async (_, isTaken, said) => {
    const takes: Array<(_: boolean) => void> = [], say = devices.say.bind(devices)
    devices.say = async (clip) => await new Promise<boolean>((done) => { takes.push(done) }) && await say(clip)
    await press(site)
    await says(site, 'How is the menu?')
    has(site, 'How is the menu?')
    reader.write(site, 'agent', 'The cover is done.', { state: 'working' })
    await pass()
    reader.write(site, 'agent', 'All of the menu is done.', { state: 'idle' })
    await pass()
    // The Pro takes one at a time.
    takes[1]!(false)
    await pass()
    takes[0]!(isTaken)
    await pass(100)
    if (isTaken) await heard(devices.clips[0])
    await pass(100)
    takes[2]!(true)
    await pass()
    expect([devices.clips.map((clip) => clip.text), devices.green.flat()]).toEqual([said, []])
  })
  it('that waits as something more is said is not lost with words that never arrived', async () => {
    await press(site)
    await says(site, 'How is the lamp?')
    has(site, 'How is the lamp?')
    let took = (_: { ok: boolean; reason: string }): void => {}
    devices.taking = () => new Promise((done) => { took = done })
    await press(site)
    await says(site, 'And the door?')
    devices.takes = () => false
    await writesTo(site, 'The lamp hangs.')
    took({ ok: false, reason: 'It did not take them.' })
    await pass(200)
    // Why it did not get them comes first, and on one tile: both are of the same agent.
    expect(devices.green.at(-1)).toEqual([site.id])
  })
  it.each([['with it', true], ['with another by then', false]])('that is read all at once, as its turn is over, is what it ended with, and not how it began: they are %s', async (_, isWithIt) => {
    await press(site)
    await says(site, 'Draw the harbor.')
    if (!isWithIt) await press(docs)
    has(site, 'Draw the harbor.')
    const at = new Date().toISOString(), both = ['I have the map open.', 'The harbor is drawn, on the left.'].map((text, i) => ({ n: reader.agent(site.id)!.last + 1 + i, at, from: 'agent' as const, text }))
    reader.change(site, { state: 'idle', last: both[1]!.n, at }, both)
    await pass()
    if (!isWithIt) {
      expect([devices.clips, devices.green.at(-1)]).toEqual([[], [site.id]])
      await take({ over: 'tap' })
      await take({ touch: 'next', to: site.id })
    }
    expect(devices.clips.map((clip) => clip.text)).toEqual(['The harbor is drawn, on the left.'])
    await heard()
    expect(devices.green.at(-1) ?? []).toEqual([])
  })
  it('is spoken by itself for a minute after their last word to it, though they are back from another screen', async () => {
    await press(site)
    await says(site, 'How is the lamp?')
    await take({ screen: 'light' })
    await take({ screen: 'live' })
    await pass(30_000)
    has(site, 'How is the lamp?')
    await writesTo(site, 'The lamp hangs.')
    expect(last()).toMatchObject({ text: 'The lamp hangs.', to: site.id })
  })
  it('to what they typed is none of LIVE: it is neither spoken nor green', async () => {
    reader.write(site, 'person', 'Paint the door.', { state: 'working' })
    await press(site)
    reader.write(site, 'agent', 'The door is painted.', { state: 'idle' })
    await pass()
    await take({ over: 'tap' })
    await pass(200)
    expect([devices.clips, devices.green.flat()]).toEqual([[], []])
  })
  describe('that comes while they say something more', () => {
    const talksOn = async (): Promise<void> => {
      await press(site)
      await says(site, 'How is the lamp?')
      has(site, 'How is the lamp?')
      await press(site)
      devices.takes = () => false
      await writesTo(site, 'The lamp hangs.')
      devices.takes = () => true
      expect([devices.clips, devices.green.flat()]).toEqual([[], []])
    }
    it('is said as they press again and had said nothing', async () => {
      await talksOn()
      await take({ over: 'tap' })
      await pass(200)
      expect([last(), devices.green.flat()]).toMatchObject([{ text: 'The lamp hangs.', to: site.id }, []])
    })
    it('is green as they press another tile, which is told right behind the end of this one', async () => {
      await talksOn()
      line.takes({ over: 'tap' })
      line.takes({ touch: 'talk', to: docs.id })
      await pass(200)
      expect([devices.clips, devices.green.at(-1)]).toEqual([[], [site.id]])
    })
  })
  it.each<[string, () => Promise<void>]>([
    ['later than that', async () => { await pass(61_000) }], ['as they are with another', async () => { await press(docs) }], ['on another screen', async () => { await take({ screen: 'light' }) }], ['while they talk with Chief', async () => { await take({ over: 'silence' }); talking = true }],
    ['where the Pro does not take it', async () => { devices.takes = () => false }],
  ])('%s it is news: the tile is green', async (_, away) => {
    await press(site)
    await says(site, 'How is the lamp?')
    await away()
    has(site, 'How is the lamp?')
    await writesTo(site, 'The lamp hangs.')
    expect([devices.clips, devices.green.at(-1)]).toEqual([[], [site.id]])
  })
})

it('no more than one screen of tiles is green: who asks them first, then the newest, and the next one as they have heard one', async () => {
  const all = Array.from({ length: 12 }, (_, i) => reader.add(`Shelf ${i + 1}`))
  for (const agent of all) { calls(agent, 'Paint it.'); await pass(1_000); await writesTo(agent, `It is painted, number ${agent.name.slice(6)}.`) }
  const newest = all.toReversed().map(({ id }) => id)
  expect(devices.green.at(-1)).toEqual(newest.slice(0, 9))
  // The very first of them asks something on its screen: it is before all that are only done.
  reader.change(all[0]!, { state: 'asking', question: { id: 'q1', text: 'Which colour?', options: ['Blue', 'Red'] }, at: new Date().toISOString() })
  await pass(1_000)
  calls(docs, 'Write the page.'); await writesTo(docs, 'It is written.')
  expect(devices.green.at(-1)).toEqual([all[0]!.id, docs.id, ...newest.slice(0, 7)])
  await take({ touch: 'next', to: docs.id })
  await heard()
  expect(devices.green.at(-1)).toEqual([all[0]!.id, ...newest.slice(0, 8)])
})
describe('a press', () => {
  it('on a green tile says what is new, and then it is green no more', async () => {
    calls(docs, 'Write the first page.')
    await writesTo(docs, 'The first page is there.')
    expect(devices.green.at(-1)).toEqual([docs.id])
    await take({ touch: 'next', to: docs.id })
    expect(last()).toMatchObject({ text: 'The first page is there.', to: docs.id })
    await heard()
    expect(devices.green.at(-1)).toEqual([])
    // And stays so after a restart, and on their other computer.
    await line.close(); devices.green.length = 0; start(); await pass()
    expect(devices.green.flat()).toEqual([])
  })
  it('is answered at once: what it would say is written as it comes', async () => {
    writes = () => 'I am done with the page.'
    calls(docs, 'Write the first page.')
    await writesTo(docs, `Done.\n\n- one\n- two\n${'More of it. '.repeat(40)}`)
    expect(asked).toHaveLength(1)
    await take({ touch: 'next', to: docs.id })
    expect([last()!.text, asked.length]).toEqual(['I am done with the page.', 1])
  })
  it('on a green one, and what comes while it says that is said next, though they have said nothing', async () => {
    calls(docs, 'Write the first page.')
    await writesTo(docs, 'The first page is there.')
    await take({ touch: 'next', to: docs.id })
    devices.takes = () => false
    calls(docs, 'And the second.')
    await writesTo(docs, 'The second is there, too.')
    // The Pro takes the next once this one is over.
    await take({ said: { id: last()!.id, ok: true } })
    devices.takes = () => true
    await take({ over: 'end' })
    await pass(200)
    expect([devices.clips.map((clip) => clip.text), devices.green.at(-1)]).toEqual([['The first page is there.', 'The second is there, too.'], []])
  })
  it('on a green one that has nothing left, as they heard it elsewhere: it says where it stands', async () => {
    const stands = async (agent: ChiefAgent): Promise<string> => { await take({ touch: 'next', to: agent.id }); return last()!.text }
    expect(await stands(site)).toBe("I'm here. Nothing new.")
    reader.agent(docs.id)!.state = 'stopped'
    expect(await stands(docs)).toBe("I'm offline right now.")
    // Of one at work, what it has said of this turn, and not what it was done with before.
    has(site, 'Do the first.')
    await writesTo(site, 'The first is done.')
    reader.write(site, 'person', 'Do the second.', { state: 'working' })
    expect(await stands(site)).toBe("I'm still at it.")
    reader.write(site, 'agent', 'Half of the second is there.', { state: 'working' })
    expect(await stands(site)).toBe("I'm still at it. Half of the second is there.")
  })
  it('on another tile, before the first had its words ready, has only the other', async () => {
    let write = (_: Response): void => {}
    vi.stubGlobal('fetch', () => new Promise<Response>((done) => { write = done }))
    calls(docs, 'Write it.')
    await writesTo(docs, `Done.\n\n- one\n${'More of it. '.repeat(40)}`)
    await take({ touch: 'next', to: docs.id })
    await press(site)
    write(new Response(JSON.stringify({ content: [{ type: 'text', text: 'I am done.' }] })))
    await pass()
    expect(devices.clips).toEqual([])
  })
  it.each([['the tile that speaks', () => docs], ['another', () => site]])('on %s stops it, and what it said counts as heard', async (_, pressed) => {
    calls(docs, 'Write it.')
    await writesTo(docs, 'It is written.')
    await take({ touch: 'next', to: docs.id })
    await pass(3_000)
    // As the cable tells it: the clip first, then the talk that ends with it, and then the touch that did both.
    await take({ said: { id: last()!.id, ok: false } })
    await take({ over: 'tap' })
    await take({ touch: 'talk', to: pressed().id })
    await take({ over: 'silence' })
    await pass(3_000)
    expect(devices.green.at(-1)).toEqual([])
  })
  it('on a stroke or a press that ends it, too; what the voice failed, or the cable, is still news', async () => {
    calls(docs, 'Write it.')
    await writesTo(docs, 'It is written.')
    for (const over of ['end', 'lost', 'elsewhere', 'silence'] as const) {
      await take({ touch: 'next', to: docs.id })
      await take({ said: { id: last()!.id, ok: false } })
      await take({ over })
      expect(devices.green.at(-1)).toEqual([docs.id])
      // A touch after that ends nothing that spoke.
      await take({ touch: 'talk', to: site.id })
      await take({ over: 'tap' })
      expect(devices.green.at(-1)).toEqual([docs.id])
    }
    await take({ touch: 'next', to: docs.id })
    await take({ said: { id: last()!.id, ok: false } })
    await take({ over: 'tap' })
    expect(devices.green.at(-1)).toEqual([])
  })
})

describe('what it needs of them', () => {
  const asks = async (agent: ChiefAgent, text: string, options: string[]): Promise<void> => { reader.change(agent, { state: 'asking', question: { id: 'q1', text, options }, at: new Date().toISOString() }); await pass() }
  it('a question on its screen comes with the ways to answer it, and their word is its answer', async () => {
    await press(site)
    await says(site, 'Paint the door.')
    has(site, 'Paint the door.')
    await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
    expect(last()!.text).toBe('Which colour? Dark blue, or Light green?')
    await heard()
    // It takes one of its own answers alone, and "the blue one" is that.
    devices.taking = async ({ text }) => (text === 'Dark blue' ? { ok: true } : { ok: false, reason: 'It takes only one of its own answers on its screen: Dark blue, Light green.' })
    await says(site, 'The blue one.')
    expect(devices.sends.slice(1).map((one) => one.text)).toEqual(['The blue one.', 'Dark blue'])
    await says(site, 'Whatever Tom likes.')
    expect(last()!.text).toBe('Which colour? Dark blue, or Light green?')
  })
  it('one that they have heard is known, also as it is read once more from its screen; asked again after it went on, it is news', async () => {
    calls(site, 'Paint the door.')
    await asks(site, 'Which colour?', ['Blue', 'Green'])
    await take({ touch: 'next', to: site.id })
    await heard()
    await pass(500)
    reader.change(site, { question: { id: 'from-its-screen', text: 'Which colour?', options: ['Blue', 'Green'] }, at: new Date().toISOString() })
    await pass(2_000)
    expect(devices.green.at(-1)).toEqual([])
    reader.change(site, { state: 'working', question: undefined })
    await pass()
    await asks(site, 'Which colour?', ['Blue', 'Green'])
    expect(devices.green.at(-1)).toEqual([site.id])
  })
  it('its tile is green once the question is known, and not for what it wrote on the way there', async () => {
    calls(site, 'Paint the door.')
    reader.write(site, 'agent', 'Considering the door.', { state: 'asking' })
    await pass()
    expect(devices.green.flat()).toEqual([])
    await asks(site, 'Which colour?', ['Blue', 'Green'])
    expect(devices.green.at(-1)).toEqual([site.id])
    await take({ touch: 'next', to: site.id })
    expect(last()!.text).toBe('Which colour? Blue, or Green?')
  })
  it('leave to do something is given at the computer: nothing of it is read out', async () => {
    await press(site)
    await says(site, 'Go on.')
    has(site, 'Go on.')
    await asks(site, 'Do you want to proceed?', ['Yes', "Yes, and don't ask again", 'No'])
    expect(last()!.text).toBe('I need your permission first. That waits at the computer.')
  })
  it.each([
    ['marked as one, whatever its words are', { text: 'Bash command: touch opened', options: ['Yes', 'No'], isLeave: true as const }],
    ['from a computer that does not mark it', { text: 'Approve Bash command: touch opened', options: ['Yes', 'No'] }],
  ])('and is known for that where it is %s', async (_, question) => {
    calls(site, 'Open the box.')
    reader.change(site, { state: 'asking', question: { id: 'p1', ...question } })
    await pass()
    await take({ touch: 'next', to: site.id })
    expect(devices.clips.map((clip) => clip.text)).toEqual(['I need your permission first. That waits at the computer.'])
    await heard()
    await take({ screen: 'light' })
    // It wants leave for the next thing, and they know: no tile that nothing they do here ends.
    reader.change(site, { state: 'working', question: undefined })
    await pass(1_000)
    reader.change(site, { state: 'asking', question: { ...question, id: 'p2' }, at: new Date().toISOString() })
    await pass(5_000)
    expect(devices.green.at(-1)).toEqual([])
  })
  it('and of one that they never called it is no news at all', async () => {
    reader.change(site, { state: 'asking', question: { id: 'p1', text: 'Bash command: touch opened', options: ['Yes', 'No'], isLeave: true } })
    reader.change(docs, { state: 'asking' })
    await pass(10_000)
    expect(devices.green.flat()).toEqual([])
  })
  it('and so it is where its screen says nothing that is read: with it they hear that at once, else its tile turns green', async () => {
    await press(site)
    await says(site, 'Go on.')
    has(site, 'Go on.')
    reader.change(site, { state: 'asking' })
    calls(docs, 'Go on.')
    reader.change(docs, { state: 'asking' })
    await pass(1_000)
    expect([devices.clips, devices.green.flat()]).toEqual([[], []])
    await pass(4_000)
    expect(devices.clips.map((clip) => [clip.to, clip.text])).toEqual([[site.id, 'I need your permission first. That waits at the computer.']])
    expect(devices.green.at(-1)).toEqual([docs.id])
    await heard()
    // Heard once, it is not told again as long as it is the same.
    await pass(30_000)
    expect([devices.clips.length, devices.green.at(-1)]).toEqual([1, [docs.id]])
  })
  it('one that failed says that it did, and on what', async () => {
    writes = () => 'I stopped: my limit is used up until five.'
    await press(site)
    await says(site, 'Go on.')
    has(site, 'Go on.')
    reader.write(site, 'harness', "You've hit your limit, resets 5pm", { state: 'failed' })
    await pass()
    expect(last()!.text).toBe('I stopped: my limit is used up until five.')
    expect(asked[0]).toContain("[Here it stopped on a failure: You've hit your limit, resets 5pm]")
  })
  it('comes after what it is saying, where it asks a moment later', async () => {
    await press(site)
    await says(site, 'Paint the door.')
    has(site, 'Paint the door.')
    reader.write(site, 'agent', 'The door is sanded.', { state: 'working' })
    await pass()
    devices.takes = () => false
    await asks(site, 'Which colour?', ['Blue', 'Green'])
    devices.takes = () => true
    await heard()
    await pass(200)
    expect(devices.clips.map((clip) => clip.text)).toEqual(['The door is sanded.', 'Which colour? Blue, or Green?'])
  })
})

it('one that answers before the devices say that it was sent is heard, and nothing comes after that', async () => {
  let took = (_: { ok: boolean }): void => {}
  devices.taking = () => new Promise((done) => { took = done })
  await press(site)
  await says(site, 'How is it?')
  has(site, 'How is it?')
  await writesTo(site, 'It is done.')
  expect(last()!.text).toBe('It is done.')
  took({ ok: true })
  await pass()
  expect([devices.ends, devices.missed]).toEqual([0, 0])
})
it('or right after it, where the Pro did not take it while they were still being answered', async () => {
  let took = (_: { ok: boolean }): void => {}
  devices.taking = () => new Promise((done) => { took = done })
  await press(site)
  await says(site, 'How is it?')
  has(site, 'How is it?')
  devices.takes = () => false
  await writesTo(site, 'It is done.')
  devices.takes = () => true
  took({ ok: true })
  await pass(200)
  expect([devices.missed, last()!.text, devices.green.flat()]).toEqual([1, 'It is done.', []])
})
it('words that did not reach one, as they are with another already: its tile turns green, and says so then', async () => {
  let took = (_: { ok: boolean; reason: string }): void => {}
  devices.taking = () => new Promise((done) => { took = done })
  await press(site)
  await says(site, 'Go on.')
  await press(docs)
  took({ ok: false, reason: 'It is not running.' })
  await pass()
  expect([devices.clips, devices.green.at(-1)]).toEqual([[], [site.id]])
  await take({ touch: 'next', to: site.id })
  expect(last()).toMatchObject({ text: "That did not reach me. I'm offline.", to: site.id })
})
it('a turn that another agent begins later is no answer to them', async () => {
  await press(site)
  await says(site, 'How is it?')
  has(site, 'How is it?')
  await writesTo(site, 'It is done.')
  await heard()
  reader.write(site, 'other', 'Another agent asks this.')
  await writesTo(site, 'That is for the other agent.')
  expect(devices.clips.map((clip) => clip.text)).toEqual(['It is done.'])
})
it('an answer that is there before the devices say that it was sent is theirs all the same', async () => {
  let took = (_: { ok: boolean }): void => {}
  devices.taking = () => new Promise((done) => { took = done })
  await press(site)
  await says(site, 'How is it?')
  has(site, 'How is it?')
  await press(docs)
  await pass(1_000)
  await writesTo(site, 'It is done.')
  await pass(1_000)
  took({ ok: true })
  await pass()
  expect(devices.green.at(-1)).toEqual([site.id])
})

describe('what is news', () => {
  it('what comes of their words of LIVE, or waits for them: that another is done is none', async () => {
    reader.write(site, 'other', 'Another agent asks this.')
    await writesTo(site, 'That is for the other agent.')
    // What they typed they see answered at the computer. With a hundred agents at work every tile would be green.
    has(site, 'Paint the door.')
    await writesTo(site, 'The door is painted.')
    expect(devices.green.flat()).toEqual([])
    calls(docs, 'Paint it.')
    await writesTo(docs, 'It is painted.')
    expect(devices.green.at(-1)).toEqual([docs.id])
    // It needs them, whoever began that.
    reader.change(site, { state: 'asking', question: { id: 'q1', text: 'Which colour?', options: ['Blue', 'Red'] }, at: new Date().toISOString() })
    await pass(1_000)
    expect(devices.green.at(-1)).toEqual([site.id, docs.id])
  })
  it('it is over once they typed to that agent: they are at the computer with it', async () => {
    calls(docs, 'Paint it.')
    await writesTo(docs, 'It is painted.')
    has(docs, 'Thanks, go on with the roof.')
    await pass()
    expect(devices.green.at(-1)).toEqual([])
    await writesTo(docs, 'The roof is done, too.')
    expect(devices.green.at(-1)).toEqual([])
    // Also where they typed while Chief was not there.
    await line.close(); devices.green.length = 0; start(); await pass()
    expect(devices.green.flat()).toEqual([])
    calls(docs, 'And the door?')
    await writesTo(docs, 'The door as well.')
    expect(devices.green.at(-1)).toEqual([docs.id])
  })
  it.each([
    ['one after the other', ['Paint the door.', 'And the roof.']],
    ['in one', ['Paint the door.\n\nAnd the roof.']],
  ])('two things said in a row to one at work are no typing, where it has them %s once its turn is over: what comes of both rings', async (_, given) => {
    reader.write(docs, 'person', 'Count the nails.', { state: 'working' })
    await says(docs, 'Paint the door.')
    await says(docs, 'And the roof.')
    await press(site)
    reader.write(docs, 'agent', 'Forty nails.', { state: 'idle' })
    for (const [i, one] of given.entries()) { await pass(2_000); has(docs, one); await pass(2_000); await writesTo(docs, i === given.length - 1 ? 'The roof is on.' : 'The door is blue.') }
    expect(devices.green.at(-1)).toEqual([docs.id])
    await take({ touch: 'next', to: docs.id })
    expect(last()).toMatchObject({ to: docs.id, text: 'The roof is on.' })
    // Words that only begin like theirs are typed.
    await heard()
    await take({ screen: 'light' })
    await pass(2_000)
    has(docs, 'And the roof of the shed.')
    await writesTo(docs, 'The shed too.')
    expect(devices.green.at(-1)).toEqual([])
  })
  it('what came of it while Chief was not there rings as he is back', async () => {
    calls(docs, 'Paint it.')
    await line.close()
    reader.write(docs, 'agent', 'It is painted.')
    devices.green.length = 0; start(); await pass()
    expect(devices.green.at(-1)).toEqual([docs.id])
  })
  it('one that goes on by itself, and has more of it later, rings again', async () => {
    calls(docs, 'Paint it.')
    await writesTo(docs, 'The first coat is on. It dries, then I go on.')
    await take({ touch: 'next', to: docs.id })
    await heard()
    await take({ screen: 'light' })
    expect(devices.green.at(-1)).toEqual([])
    await pass(5_000)
    await writesTo(docs, 'The second coat is on.')
    expect(devices.green.at(-1)).toEqual([docs.id])
  })
  it('what Chief has put to them or told is none', async () => {
    calls(docs, 'Paint it.')
    await writesTo(docs, 'Blue, or red?')
    expect(devices.green.at(-1)).toEqual([docs.id])
    open = [{ id: 'd1-aaa', agent: docs.id, message: 2, t: new Date().toISOString(), saw: { at: new Date().toISOString(), text: 'x' }, options: ['Blue', 'Red'] } as Decision]
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: 'Blue, or red?', table: 'd1-aaa' })
    line.shared()
    await pass()
    expect(devices.green.at(-1)).toEqual([])
  })
  it('leave to run a command, which is a row of Chief\'s, is none at an agent that they did not call', async () => {
    has(site, 'Count the nails.')
    await writesTo(site, 'I count them with a command.')
    reader.change(site, { state: 'asking', question: { id: 'q1', text: 'It waits for leave to run a command.', options: ['Yes', 'No'], isLeave: true }, at: new Date().toISOString() })
    open = [{ id: 'd1-aaa', agent: site.id, message: 2, t: new Date().toISOString(), saw: { at: new Date().toISOString(), text: 'x' }, options: ['Yes', 'No'], spoken: 'It waits for leave to run a command.', isAtKeyboard: true } as Decision]
    line.look()
    await pass(5_000)
    expect(devices.green.flat()).toEqual([])
    // A question of its beside that waits for them.
    open = [...open, { ...open[0]!, id: 'd2-aaa', isAtKeyboard: undefined, spoken: 'Blue nails, or red ones?' }]
    line.look()
    await pass()
    expect(devices.green.at(-1)).toEqual([site.id])
  })
  it('has its words ready before a press, those that are green of many, two at a time', async () => {
    let now = 0, most = 0
    const done: Array<() => void> = []
    vi.stubGlobal('fetch', () => { most = Math.max(most, ++now); return new Promise<Response>((answer) => { done.push(() => { now--; answer(new Response(JSON.stringify({ content: [{ type: 'text', text: 'I am done.' }] }))) }) }) })
    for (let n = 1; n <= 20; n++) { const agent = reader.add(`Agent ${n}`); calls(agent, 'Do it.'); reader.write(agent, 'agent', `Done.\n\n- one\n${'More of it. '.repeat(40)}`); await vi.advanceTimersByTimeAsync(5) }
    let made = 0
    while (done.length) { done.shift()!(); made++; await pass() }
    expect([most <= 2, made >= 9, made < 20]).toEqual([true, true, true])
  })
  it('stays so while its agent works on something of another since', async () => {
    calls(docs, 'Paint it.')
    await writesTo(docs, 'It is painted.')
    reader.write(docs, 'other', 'Another agent asks this.', { state: 'working' })
    reader.write(docs, 'agent', 'I look at what the other wants.', { state: 'working' })
    await pass()
    expect(devices.green.at(-1)).toEqual([docs.id])
    await take({ touch: 'next', to: docs.id })
    expect(last()!.text).toBe('It is painted.')
  })
  it.each([['as it wrote it', true, 'The fence stands. Blue, or red?'], ['as Chief has it, where that was not read by then', false, 'The fence stands. Shall I paint it blue, or red?']])('what it asks them is said %s, and not what it wrote of its work since', async (_, isRead, said) => {
    reader.write(docs, 'other', 'Another agent asks this.')
    const { n, at } = reader.write(docs, 'agent', 'The fence stands. Blue, or red?'), work = (): unknown => reader.write(docs, 'agent', 'Both brushes are clean. On to the gate.', { state: 'working' })
    if (!isRead) work()
    open = [{ id: 'd1-aaa', agent: docs.id, message: n, t: new Date().toISOString(), saw: { at, text: 'x' }, options: ['Blue', 'Red'], spoken: 'The fence stands. Shall I paint it blue, or red?' } as Decision]
    line.shared()
    await pass()
    expect(devices.green.at(-1)).toEqual([docs.id])
    if (isRead) work()
    await pass()
    await take({ touch: 'next', to: docs.id })
    expect(last()!.text).toBe(said)
    await heard()
    expect(devices.green.at(-1)).toEqual([])
  })
  it('what it asked is no news once they wrote to it since, whatever it writes at its work', async () => {
    const { n, at } = reader.write(docs, 'agent', 'Blue, or red?')
    open = [{ id: 'd1-aaa', agent: docs.id, message: n, t: new Date().toISOString(), saw: { at, text: 'x' }, options: ['Blue', 'Red'], spoken: 'Blue, or red?' } as Decision]
    await vi.advanceTimersByTimeAsync(5_000)
    has(docs, 'Do the gate first.')
    await vi.advanceTimersByTimeAsync(5_000)
    reader.write(docs, 'agent', 'Both brushes are clean. On to the gate.', { state: 'working' })
    await pass()
    expect(devices.green.at(-1) ?? []).toEqual([])
  })
  it('one at work is read anew for a few seconds, as they may have written to it since', async () => {
    calls(docs, 'Paint it.')
    await writesTo(docs, 'It is painted.')
    const read = vi.spyOn(reader, 'read')
    reader.change(docs, { state: 'working' })
    await pass(30_000)
    const all = read.mock.calls.filter(([id]) => id === docs.id).length
    expect(all).toBeGreaterThanOrEqual(3)
    await pass(60_000)
    expect(read.mock.calls.filter(([id]) => id === docs.id)).toHaveLength(all)
  })
  it('what tells them nothing is none, by its words or by the model\'s', async () => {
    writes = () => '-'
    calls(docs, 'Paint it.')
    await writesTo(docs, 'Let me look at the door first.')
    calls(site, 'Paint it.')
    await writesTo(site, `I began.\n\n- one\n${'More of it. '.repeat(40)}`)
    await pass(50)
    expect(devices.green.at(-1) ?? []).toEqual([])
  })
  it('is no more after four hours', async () => {
    calls(docs, 'Paint it.')
    await writesTo(docs, 'It is painted.')
    await pass(4 * 60 * 60_000 + 61_000)
    expect(devices.green.at(-1)).toEqual([])
  })
})

describe('beside the talk with Chief', () => {
  it('takes only what is of LIVE', () => {
    for (const one of [{ heard: { id: 'x', text: 'how is Site?' } }, { touch: 'talk' }, { nothing: true }, { over: 'silence' }, { said: { id: 7, ok: true } }, { mode: 'ask' }, { shared: true }] as ChiefLine[]) expect([one, line.takes(one)]).toEqual([one, false])
  })
  it('a tap on the light is Chief\'s, though nobody told that a line was over', async () => {
    await press(site)
    expect(line.takes({ touch: 'talk' })).toBe(false)
    expect(line.takes({ speaking: true })).toBe(false)
  })
  it('and Chief begins nothing while they are at it', async () => {
    expect(line.isBusy()).toBe(false)
    await press(site)
    expect(line.isBusy()).toBe(true)
    await take({ over: 'silence' })
    expect(line.isBusy()).toBe(true)
    await pass(10 * 60_000 + 1)
    expect(line.isBusy()).toBe(false)
  })
})

it('of a Pro that knows no lines: the answer to a note is told with its name, and what they say next goes there', async () => {
  await take({ note: { to: site.id, text: 'Is it done?' } })
  has(site, 'Is it done?')
  await writesTo(site, 'It is done.')
  expect(last()).toMatchObject({ text: 'Site: It is done.' })
  expect(last()).not.toHaveProperty('to')
  expect(await take({ heard: { id: 'n2', text: 'Good, close it.' } })).toBe(true)
  expect(devices.sends).toEqual([{ agentId: site.id, text: 'Good, close it.' }])
  has(site, 'Good, close it.')
  await writesTo(site, 'It is closed.')
  expect(last()).toMatchObject({ text: 'Site: It is closed.' })
  await take({ over: 'silence' })
  expect(line.takes({ heard: { id: 'n3', text: 'what is new?' } })).toBe(false)
})

describe('an agent outside Harness, which runs in another app and is never read here', () => {
  const app = 'a-thread-elsewhere', there = "I'm in another app, and I answer there."
  const tells = async (text: string): Promise<void> => { await take({ heard: { id: `v${++notes}`, text, to: app } }) }
  it('has their words, and says once where it answers', async () => {
    await take({ touch: 'talk', to: app })
    await tells('How is the poem?')
    expect(devices.sends).toEqual([{ agentId: app, text: 'How is the poem?' }])
    expect(devices.clips).toMatchObject([{ to: app, text: there, answers: 'v1' }])
    await heard()
    for (const words of ['Make it shorter.', 'Shorter still.']) { await take({ touch: 'talk', to: app }); await tells(words) }
    expect([devices.sends.length, devices.clips.length, devices.missed]).toEqual([3, 1, 2])
  })
  it('and nothing of it is heard on another line: they are with the next one by then', async () => {
    await take({ touch: 'talk', to: app })
    devices.taking = async () => { await take({ over: 'tap' }); await press(docs); return { ok: true } }
    await tells('How is the poem?')
    expect(devices.clips).toEqual([])
  })
})

describe('what a message sounds like', () => {
  it.each(['Let me look at the tests first.', "I'll check the oven page.", 'Okay, let me read the plan.', "I'm looking into it.", 'Looking at the menu now…', 'On it.', 'Got it! Let me start by reading the recipe.', 'First, let me see what is there.', 'Để em xem.', 'Đang kiểm tra.', "I'll go through the list and then run it."])('nothing yet: %s', (text) => expect(saysNothingYet(text)).toBe(true))
  it.each(["I'll wait for your word.", "I'll leave it as it is, then.", 'I will print it tomorrow at nine.', 'Done.', 'It works.', 'Let me know which one you want.', 'The door is blue.', 'I checked it: all is well.', 'Looking good: all three are there.', 'Let me look first. The door is broken, by the way.', 'Xong rồi.', 'Which one?'])('something: %s', (text) => expect(saysNothingYet(text)).toBe(false))
  it.each(['It is done.', 'Two of three are there, and the last comes at nine.'])('as it stands: %s', (text) => expect(isPlain(text)).toBe(true))
  // Where the model gives nothing: whole sentences alone, and none with a hole in it.
  it.each([
    ['The head is named, `81fe2c0a`. How far did the run get?', 'How far did the run get?'], ['The oven is fixed in `src/oven.ts`. It heats again. Shall I ship it?', 'It heats again. Shall I ship it?'],
    ['Only small mends from here on. My three days:', 'Only small mends from here on.'], ['Pushed `81fe2c0a`.', 'Pushed.'], ['It is done. All three are there.', 'It is done. All three are there.'],
  ])('by code: %s', (text, said) => expect(byCode(text)).toBe(said))
  it.each(['Fixed in `src/oven.ts`.', '- one\n- two', '# Done\nIt works.', 'See https://example.com/x', 'Pushed 81fe2c0a.', 'x'.repeat(201), 'Only small mends from here on. My three days:'])('for the model: %s', (text) => expect(isPlain(text)).toBe(false))
})

it('each agent has a voice of its own, the least used first, and keeps it', async () => {
  const shop = reader.add('Shop'), voices: Array<string | undefined> = []
  for (const agent of [site, docs, shop, site]) { await take({ touch: 'next', to: agent.id }); voices.push(last()!.voice) }
  expect([new Set(voices.slice(0, 3)).size, voices[3]]).toEqual([3, voices[0]])
  await line.close(); start()
  await take({ touch: 'next', to: docs.id })
  expect(last()!.voice).toBe(voices[1])
})
