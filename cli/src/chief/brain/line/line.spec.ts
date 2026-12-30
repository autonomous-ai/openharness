/** LIVE as a desk phone (devices/harness-pro/docs/live-talk.md): what goes to whom, what is spoken when, and which tiles are green. Made-up work only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../../shared/book.js'
import type { ChiefAgent, ChiefClip, ChiefLine, Decision } from '../../types.js'
import { FakeDevices, FakeReader, folder } from '../testing/fakes.js'
import { openLine, type Line, type LineOptions } from './line.js'
import { byCode, isPlain, saysNothingYet } from './says.js'

let reader: FakeReader, devices: FakeDevices, line: Line, site: ChiefAgent, docs: ChiefAgent, dir: string, notes: number, open: Decision[], talking: boolean, odds: number | undefined
/** What the model was given, and what it makes of it. */
let asked: string[], writes: (text: string) => string
const pass = async (ms = 10): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const start = (more: Partial<LineOptions> = {}): Line => line = openLine({
  book: new Book(dir), reader, decisions: { all: () => open }, devices, access: { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, voices: ['v-oak', 'v-elm', 'v-fir'], tongue: () => 'en',
  whom: async () => odds, isTalking: () => talking, trace: () => 's1', log: (text) => { if (process.env.LOUD) console.log(text) }, ...more,
})
const take = async (one: ChiefLine): Promise<boolean> => { const took = line.takes(one); await pass(); return took }
/** They press a tile, and say something. */
const press = (agent: ChiefAgent): Promise<boolean> => take({ touch: 'talk', to: agent.id })
const says = async (agent: ChiefAgent, text: string): Promise<void> => { await take({ heard: { id: `v${++notes}`, text, to: agent.id } }) }
/** Their words stand in its conversation, as what they typed does. */
const has = (agent: ChiefAgent, text: string): void => { reader.write(agent, 'person', text) }
const writesTo = async (agent: ChiefAgent, text: string): Promise<void> => { reader.write(agent, 'agent', text); await pass() }
const last = (): ChiefClip | undefined => devices.clips.at(-1)
const heard = async (clip = last()): Promise<void> => { await take({ said: { id: clip!.id, ok: true } }) }

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => { const text = (JSON.parse(body) as { messages: Array<{ content: string }> }).messages[0]!.content; asked.push(text); return new Response(JSON.stringify({ content: [{ type: 'text', text: writes(text) }] })) })
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices()
  ;[site, docs, notes, open, talking, odds, asked, writes] = [reader.add('Site'), reader.add('Docs'), 0, [], false, undefined, [], () => 'It is done.']
  start()
  await take({ screen: 'live' })
})
afterEach(async () => { await line.close(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('what they say', () => {
  it('goes to the agent whose tile they pressed, word for word, and it is listened to again', async () => {
    await press(site)
    expect(devices.clips).toEqual([])
    await says(site, 'Um, tell Docs that the page is, like, fine. Ship it?')
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Um, tell Docs that the page is, like, fine. Ship it?' }])
    expect([devices.ends, devices.missed, devices.clips, asked]).toEqual([1, 0, [], []])
  })
  describe('that waits behind a draft in its prompt, or for the end of its turn', () => {
    beforeEach(() => { devices.taking = async () => ({ ok: true, held: true, id: 'h1' }) })
    it('is told of, as no tile says "Sent" for that', async () => {
      await press(site)
      await says(site, 'Ship it tonight.')
      expect(devices.sends).toHaveLength(1)
      expect(devices.clips).toMatchObject([{ text: 'That waits until my prompt is free.', to: site.id, answers: 'v1' }])
      // Where that cannot be said, they are listened to again.
      devices.takes = () => false
      await says(site, 'And the menu.')
      expect(devices.ends).toBe(1)
    })
    it('and never gets there: it says that too, where they are on its line, else its tile is green for it', async () => {
      await press(site)
      await says(site, 'Ship it tonight.')
      await heard()
      expect(await take({ sent: { id: 'h1', agentId: site.id, ok: false, reason: 'It is not running.' } })).toBe(true)
      expect(devices.clips.map((clip) => clip.text)).toEqual(['That waits until my prompt is free.', "That did not reach me. I'm offline."])
      await heard()
      await says(site, 'Once more, then.')
      await take({ over: 'silence' })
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
  it('what a lamp beside it answers goes nowhere, however often it says so, and is taken out of what they said', async () => {
    odds = 5
    await press(site)
    for (const _ of [1, 2, 3]) await says(site, "Sorry. I couldn't answer that. Could you ask me again?")
    expect(devices.sends).toEqual([])
    await says(site, "Open it tonight. Sorry, I couldn't answer that.")
    expect(devices.sends.map((one) => one.text)).toEqual(['Open it tonight.'])
  })
  it('later words that were somebody else\'s in the room go nowhere, and the first after a press are never doubted', async () => {
    odds = -5
    await press(site)
    await says(site, 'Are you coming for lunch?')
    expect(devices.sends).toHaveLength(1)
    await says(site, 'Yes, in five minutes, wait for me.')
    expect([devices.sends.length, devices.missed]).toEqual([1, 1])
    odds = 3
    await says(site, 'And make the button larger.')
    expect(devices.sends).toHaveLength(2)
  })
  describe('are held against the room after the first', () => {
    const loudly = async (agent: ChiefAgent, text: string, loud: number): Promise<void> => { await take({ heard: { id: `v${++notes}`, text, to: agent.id, loud } }) }
    const sent = (): string[] => devices.sends.map((one) => one.text)
    it('and a loud office never costs them more than a quiet room would', async () => {
      await press(site)
      await says(site, 'How is the door?')
      odds = -5
      for (const words of ['Lunch?', 'Did you see the match?', 'My train leaves at nine.', 'Close that door, please.']) await says(site, words)
      expect(devices.missed).toBe(4)
      // The model is hardly sure of this one, and with so much of the room before it it would have been lost in a talk with Chief.
      odds = 0.3
      await says(site, 'And what about the handle?')
      expect(sent()).toEqual(['How is the door?', 'And what about the handle?'])
    })
    it('how loud they are is known by their first words after a press, on any line', async () => {
      await press(docs); await loudly(docs, 'How is the page?', -20)
      await press(site); await loudly(site, 'How is the door?', -21)
      await press(docs); await loudly(docs, 'Go on.', -19)
      odds = -1.5
      // As near as they are it goes, and from the next desk it does not.
      await loudly(docs, 'And the preface too.', -20)
      await loudly(docs, 'And the preface too, please.', -45)
      expect(sent().slice(3)).toEqual(['And the preface too.'])
    })
    it('the same words again are theirs', async () => {
      await press(site)
      await says(site, 'How is the door?')
      odds = -5
      await says(site, 'Paint it on Friday.')
      expect(sent()).toHaveLength(1)
      await pass(8_000)
      await says(site, 'Paint it on Friday!')
      expect(sent()).toEqual(['How is the door?', 'Paint it on Friday!'])
      await says(site, 'Are you hungry?')
      await pass(21_000)
      await says(site, 'Are you hungry?')
      expect(sent()).toHaveLength(2)
    })
    it('also as people say it again, in a few other words, and with somebody else in between', async () => {
      await press(site)
      await says(site, 'How is the door?')
      odds = -5
      await says(site, 'Paint the handle on Friday.')
      await says(site, 'Shall we get some lunch?')
      await says(site, 'I said paint the handle on Friday, please.')
      expect(sent()).toEqual(['How is the door?', 'I said paint the handle on Friday, please.'])
      // Something else is held against the room as ever.
      await says(site, 'The bank called about your letter.')
      expect(sent()).toHaveLength(2)
    })
    it.each<[string, ChiefLine]>([['the tile that speaks', { touch: 'stop' }], ['its tile anew', { touch: 'talk', to: 'site' }]])('and are the first again once they pressed %s, though the ones before are still with the model', async (_, touch) => {
      let tells: (is: number) => void = () => {}
      start({ whom: ({ heard }) => (heard === 'And the handle?' ? new Promise((done) => { tells = done }) : Promise.resolve(-5)) })
      await take({ screen: 'live' })
      await press(site)
      await says(site, 'How is the door?')
      await says(site, 'And the handle?')
      await take('to' in touch ? { touch: 'talk', to: site.id } : touch)
      tells(3)
      await pass()
      await says(site, 'Leave the door for now.')
      expect(sent()).toEqual(['How is the door?', 'And the handle?', 'Leave the door for now.'])
    })
    it.each<[string, () => Promise<unknown>]>([
      ['press the next tile', async () => { await take({ over: 'tap' }); await press(docs) }],
      ['press the next one, which is green', async () => { await take({ over: 'tap' }); await take({ touch: 'next', to: docs.id }) }],
      ['go to the light', () => take({ screen: 'light' })],
      ['have said nothing for a while', () => take({ over: 'silence' })],
    ])('also where they %s while somebody else is heard', async (_, leave) => {
      await press(site)
      await says(site, 'How is the door?')
      await leave()
      odds = -5
      await says(site, 'Shall we get some lunch?')
      expect(sent()).toEqual(['How is the door?'])
      odds = 3
      await says(site, 'And the handle?')
      expect(devices.sends.slice(1)).toEqual([{ agentId: site.id, text: 'And the handle?' }])
    })
    it('nor is a yes to what it had just asked, though they press the next tile with it', async () => {
      await press(site)
      await says(site, 'How is it?')
      has(site, 'How is it?')
      await writesTo(site, 'Shall I print it?')
      await heard()
      odds = -5
      await take({ over: 'tap' })
      await press(docs)
      await says(site, 'Yes.')
      expect(sent()).toEqual(['How is it?', 'Yes.'])
    })
    it('but the first of a line are theirs, though they press the next tile in the middle of them', async () => {
      odds = -5
      await press(site)
      await take({ over: 'tap' })
      await press(docs)
      await says(site, 'Shall we paint it?')
      expect(sent()).toEqual(['Shall we paint it?'])
    })
    it.each([['before', true], ['after', false]])('and a press on the tile that listens sends them: it comes %s they are read', async (_, isBefore) => {
      let tells: (is: number) => void = () => {}
      start({ whom: () => new Promise((done) => { tells = done }) })
      await take({ screen: 'live' })
      await press(site)
      await says(site, 'How is the door?')
      if (isBefore) { await take({ touch: 'shut' }); await take({ over: 'tap' }) }
      await says(site, 'Leave the handle.')
      if (!isBefore) { await take({ touch: 'shut' }); await take({ over: 'tap' }) }
      tells(-5)
      await pass()
      expect(sent()).toEqual(['How is the door?', 'Leave the handle.'])
    })
    it('and go in the order they were said in, however long the model takes with the first', async () => {
      const waits: Array<(is: number) => void> = []
      await line.close()
      start({ whom: () => new Promise((done) => waits.push(done)) })
      await take({ screen: 'live' })
      await press(site)
      await says(site, 'How is the door?')
      await says(site, 'Paint it blue.')
      await says(site, 'No, green.')
      for (const done of waits.splice(0).reverse()) done(3)
      await pass()
      for (const done of waits.splice(0)) done(3)
      await pass()
      expect(sent()).toEqual(['How is the door?', 'Paint it blue.', 'No, green.'])
    })
    it.each([['Shall I print it?', 'Yes.'], ['Shall I print it?', 'No.'], ['Blue, or green?', 'Green.'], ['Blue, or green?', 'The blue one.'], ['Mở luôn không?', 'Ừ.']])('nor is an answer to what it has just asked doubted: "%s" "%s"', async (asks, words) => {
      const first = words === 'Ừ.' ? 'Sao rồi em?' : 'How is it?'
      await press(site)
      await says(site, first)
      has(site, first)
      await writesTo(site, asks)
      await heard()
      odds = -6
      await says(site, words)
      expect(sent()).toEqual([first, words])
      // What is no answer to that is judged all the same.
      await says(site, 'Did the bank call back?')
      expect(sent()).toHaveLength(2)
    })
  })
  it('nothing heard sends nothing', async () => {
    await press(site)
    await says(site, '  ')
    expect(devices.sends).toEqual([])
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
  it('is spoken by itself while they are on that line, in its own voice', async () => {
    await press(site)
    await says(site, 'Is the menu ready?')
    has(site, 'Is the menu ready?')
    await writesTo(site, 'Yes, the menu is ready. Shall I print it?')
    expect(last()).toMatchObject({ text: 'Yes, the menu is ready. Shall I print it?', to: site.id, voice: expect.stringMatching(/^v-/) })
    expect(asked).toEqual([])
    await heard()
    // Back and forth, with no press.
    await says(site, 'Yes, print it.')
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
  it('opens the line again by itself for a minute after their last word, on LIVE and on no other line', async () => {
    await press(site)
    await says(site, 'How is the lamp?')
    await take({ over: 'silence' })
    await pass(30_000)
    has(site, 'How is the lamp?')
    await writesTo(site, 'The lamp hangs.')
    expect(last()).toMatchObject({ text: 'The lamp hangs.', to: site.id })
  })
  it('to what they had typed before is heard as well, where they are on its line as it comes', async () => {
    reader.write(site, 'person', 'Paint the door.', { state: 'working' })
    await press(site)
    await take({ nothing: true, to: site.id })
    await heard()
    reader.write(site, 'agent', 'The door is painted.', { state: 'idle' })
    await pass()
    expect(devices.clips.map((clip) => clip.text)).toEqual(["I'm still at it.", 'The door is painted.'])
  })
  it.each<[string, () => Promise<void>]>([
    ['later than that', async () => { await take({ over: 'silence' }); await pass(61_000) }], ['from another line', async () => { await press(docs) }], ['on another screen', async () => { await take({ screen: 'light' }) }], ['while they talk with Chief', async () => { await take({ over: 'silence' }); talking = true }],
    ['where the Pro does not take it, as they had begun to speak', async () => { devices.takes = () => false }],
  ])('%s it is news: the tile is green', async (_, away) => {
    await press(site)
    await says(site, 'How is the lamp?')
    await away()
    has(site, 'How is the lamp?')
    await writesTo(site, 'The lamp hangs.')
    expect(devices.clips).toEqual([])
    await take({ over: 'silence' })
    expect(devices.green.at(-1)).toEqual([site.id])
  })
})

describe('a press', () => {
  it('on a green tile says what is new, and then it is green no more', async () => {
    has(docs, 'Write the first page.')
    await writesTo(docs, 'The first page is there.')
    expect(devices.green.at(-1)).toEqual([docs.id])
    await take({ touch: 'next', to: docs.id })
    expect(last()).toMatchObject({ text: 'The first page is there.', to: docs.id })
    await heard()
    await take({ over: 'silence' })
    expect(devices.green.at(-1)).toEqual([])
    // And stays so after a restart, and on their other computer.
    await line.close(); devices.green.length = 0; start(); await pass()
    expect(devices.green.flat()).toEqual([])
  })
  it('is answered at once: what it would say is written as it comes', async () => {
    writes = () => 'I am done with the page.'
    has(docs, 'Write the first page.')
    await writesTo(docs, `Done.\n\n- one\n- two\n${'More of it. '.repeat(40)}`)
    expect(asked).toHaveLength(1)
    await take({ touch: 'next', to: docs.id })
    expect([last()!.text, asked.length]).toEqual(['I am done with the page.', 1])
  })
  it('and nothing said, to one at work: what it has said of this turn, and not what it was done with before', async () => {
    has(site, 'Do the first.')
    await writesTo(site, 'The first is done.')
    reader.write(site, 'person', 'Do the second.', { state: 'working' })
    await press(site)
    await take({ nothing: true, to: site.id })
    expect(last()!.text).toBe("I'm still at it.")
    await heard()
    reader.write(site, 'agent', 'Half of the second is there.', { state: 'working' })
    await press(site)
    await take({ nothing: true, to: site.id })
    expect(last()!.text).toBe("I'm still at it. Half of the second is there.")
  })
  it('and nothing said for a moment: it says where it stands', async () => {
    await press(site)
    await take({ nothing: true, to: site.id })
    expect(last()).toMatchObject({ text: "I'm here. Nothing new.", to: site.id })
    reader.agent(docs.id)!.state = 'stopped'
    await press(docs)
    await take({ nothing: true, to: docs.id })
    expect(last()!.text).toBe("I'm offline right now.")
  })
  it('on another tile, before the first had its words ready, has only the other', async () => {
    let write = (_: Response): void => {}
    vi.stubGlobal('fetch', () => new Promise<Response>((done) => { write = done }))
    has(docs, 'Write it.')
    await writesTo(docs, `Done.\n\n- one\n${'More of it. '.repeat(40)}`)
    await take({ touch: 'next', to: docs.id })
    await press(site)
    write(new Response(JSON.stringify({ content: [{ type: 'text', text: 'I am done.' }] })))
    await pass()
    expect(devices.clips).toEqual([])
  })
  it('that stops it counts as heard, and what the voice failed does not', async () => {
    has(docs, 'Write it.')
    await writesTo(docs, 'It is written.')
    await take({ touch: 'next', to: docs.id })
    await pass(3_000)
    await take({ said: { id: last()!.id, ok: false } })
    await take({ over: 'silence' })
    expect(devices.green.at(-1)).toEqual([docs.id])
    await take({ touch: 'next', to: docs.id })
    await pass(3_000)
    await take({ touch: 'stop' })
    await take({ said: { id: last()!.id, ok: false } })
    await take({ over: 'silence' })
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
  it('its tile is green once the question is known, and not for what it wrote on the way there', async () => {
    has(site, 'Paint the door.')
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
    ['marked as one, whatever its words are', { text: 'Bash command: touch opened', options: ['Yes', 'No'], isPermission: true as const }],
    ['from a computer that does not mark it', { text: 'Approve Bash command: touch opened', options: ['Yes', 'No'] }],
  ])('and is known for that where it is %s', async (_, question) => {
    has(site, 'Open the box.')
    reader.change(site, { state: 'asking', question: { id: 'p1', ...question } })
    await pass()
    await take({ touch: 'next', to: site.id })
    expect(devices.clips.map((clip) => clip.text)).toEqual(['I need your permission first. That waits at the computer.'])
  })
  it('and so it is where its screen says nothing that is read: on its line at once, else its tile turns green', async () => {
    await press(site)
    await says(site, 'Go on.')
    has(site, 'Go on.')
    reader.change(site, { state: 'asking' })
    reader.write(docs, 'person', 'Go on.', { state: 'asking' })
    await pass(1_000)
    expect([devices.clips, devices.green.flat()]).toEqual([[], []])
    await pass(4_000)
    expect(devices.clips.map((clip) => [clip.to, clip.text])).toEqual([[site.id, 'I need your permission first. That waits at the computer.']])
    expect(devices.green.at(-1)).toEqual([docs.id])
    await heard()
    await take({ over: 'silence' })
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
  expect(devices.ends).toBe(0)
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
  await pass()
  expect([devices.ends, last()!.text]).toEqual([1, 'It is done.'])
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
  await take({ over: 'silence' })
  expect(devices.green.at(-1)).toEqual([site.id])
})

describe('what is news', () => {
  it('its turn is over and they had begun it, or it asks them, and nothing that others have with each other', async () => {
    reader.write(site, 'other', 'Another agent asks this.')
    await writesTo(site, 'That is for the other agent.')
    expect(devices.green.flat()).toEqual([])
    has(docs, 'Paint it.')
    await writesTo(docs, 'It is painted.')
    expect(devices.green.at(-1)).toEqual([docs.id])
    // They wrote to it since.
    has(docs, 'Thanks, go on.')
    await pass()
    expect(devices.green.at(-1)).toEqual([])
  })
  it('what Chief has put to them or told is none', async () => {
    has(docs, 'Paint it.')
    await writesTo(docs, 'Blue, or red?')
    expect(devices.green.at(-1)).toEqual([docs.id])
    open = [{ id: 'd1-aaa', agent: docs.id, message: 2, t: new Date().toISOString(), saw: { at: new Date().toISOString(), text: 'x' }, options: ['Blue', 'Red'] } as Decision]
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: 'Blue, or red?', table: 'd1-aaa' })
    line.shared()
    await pass()
    expect(devices.green.at(-1)).toEqual([])
  })
  it('has its words ready before a press, the newest of many, two at a time', async () => {
    let now = 0, most = 0
    const done: Array<() => void> = []
    vi.stubGlobal('fetch', () => { most = Math.max(most, ++now); return new Promise<Response>((answer) => { done.push(() => { now--; answer(new Response(JSON.stringify({ content: [{ type: 'text', text: 'I am done.' }] }))) }) }) })
    for (let n = 1; n <= 20; n++) { const agent = reader.add(`Agent ${n}`); has(agent, 'Do it.'); reader.write(agent, 'agent', `Done.\n\n- one\n${'More of it. '.repeat(40)}`); await vi.advanceTimersByTimeAsync(5) }
    let made = 0
    while (done.length) { done.shift()!(); made++; await pass() }
    expect([most <= 2, made >= 12, made < 20]).toEqual([true, true, true])
  })
  it('stays so while its agent works on something of another since', async () => {
    has(docs, 'Paint it.')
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
    has(docs, 'Paint it.')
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
    has(docs, 'Paint it.')
    await writesTo(docs, 'Let me look at the door first.')
    has(site, 'Paint it.')
    await writesTo(site, `I began.\n\n- one\n${'More of it. '.repeat(40)}`)
    await pass(50)
    expect(devices.green.at(-1) ?? []).toEqual([])
  })
  it('is no more after four hours', async () => {
    has(docs, 'Paint it.')
    await writesTo(docs, 'It is painted.')
    await pass(4 * 60 * 60_000 + 61_000)
    expect(devices.green.at(-1)).toEqual([])
  })
})

describe('beside the talk with Chief', () => {
  it('takes only what is of LIVE', () => {
    for (const one of [{ heard: { id: 'x', text: 'how is Site?' } }, { touch: 'talk' }, { nothing: true }, { over: 'silence' }, { said: { id: 7, ok: true } }, { mode: 'ask' }, { shared: true }] as ChiefLine[]) expect([one, line.takes(one)]).toEqual([one, false])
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
    await tells('Make it shorter.')
    await take({ over: 'silence' })
    await take({ touch: 'talk', to: app })
    await tells('Shorter still.')
    expect([devices.sends.length, devices.clips.length, devices.ends]).toEqual([3, 1, 2])
  })
  it('is not said to be offline where they press it and say nothing', async () => {
    await take({ touch: 'talk', to: app })
    await take({ nothing: true, to: app })
    expect(devices.clips.map((clip) => clip.text)).toEqual([there])
    await tells('How is the poem?')
    expect(devices.clips).toHaveLength(1)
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
  for (const agent of [site, docs, shop, site]) { await press(agent); await take({ nothing: true, to: agent.id }); voices.push(last()!.voice) }
  expect([new Set(voices.slice(0, 3)).size, voices[3]]).toEqual([3, voices[0]])
  await line.close(); start()
  await press(docs); await take({ nothing: true, to: docs.id })
  expect(last()!.voice).toBe(voices[1])
})
