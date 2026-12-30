/** LIVE as a desk phone (devices/harness-pro/docs/live-talk.md): what goes to whom, what is spoken when, and which tiles are green. Made-up work only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BLOCKED } from '../../blocked.js'
import { Book, type Line as Written, none } from '../../shared/book.js'
import { askedDigest, sawOf } from '../../shared/saw.js'
import type { ChiefAgent, ChiefClip, ChiefLine, Decision } from '../../types.js'
import type { Paused } from '../pause.js'
import { FakeDevices, FakeReader, folder } from '../testing/fakes.js'
import { openLine, type Line, type LineOptions } from './line.js'
import { byCode, isPlain, saysNothingYet } from './says.js'
import type { HeardThere } from './whose.js'

let reader: FakeReader, devices: FakeDevices, line: Line, site: ChiefAgent, docs: ChiefAgent, dir: string, notes: number, open: Decision[], talking: boolean, onLine: string | undefined, unasked: string[]
/** What the model was given, and what it makes of it. */
let asked: string[], writes: (text: string) => string
const pass = async (ms = 10): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const start = (more: Partial<LineOptions> = {}): Line => line = openLine({
  book: new Book(dir), reader, decisions: { all: () => open }, devices, access: { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, voices: ['v-oak', 'v-elm', 'v-fir'], tongue: () => 'en',
  isTalking: () => talking, trace: () => 's1', log: (text) => { if (process.env.LOUD) console.log(text) }, ...more,
})
const take = async (one: ChiefLine): Promise<boolean> => { if ('touch' in one) onLine = 'to' in one ? one.to : undefined; else if ('over' in one || ('screen' in one && one.screen !== 'live')) onLine = undefined; const took = line.takes(one); await pass(); return took }
/** They press a tile, and the line is open. */
const press = (agent: ChiefAgent): Promise<boolean> => take({ touch: 'talk', to: agent.id })
/** They say it there, and are through. */
const tells = async (agent: ChiefAgent, text: string): Promise<void> => { await take({ heard: { id: `v${++notes}`, text, to: agent.id } }) }
/** They say it, and leave it at that: the line is over, by itself or with a press on its tile, which may be told [before] the words are read. */
const says = async (agent: ChiefAgent, text: string, before = false): Promise<void> => {
  if (before) await take({ over: 'tap' })
  await tells(agent, text)
  if (!before) await take({ over: 'silence' })
}
/** Their words stand in its conversation, as what they typed does. */
const has = (agent: ChiefAgent, text: string): void => { reader.write(agent, 'person', text) }
/** They said that to [agent] on LIVE a while ago, at another computer of theirs: they are not with it any more, and what comes of it rings. */
const calls = (agent: ChiefAgent, text: string): void => { new Book(dir).write('talk', { t: new Date().toISOString(), heard: text, said: '', to: agent.id }); line.shared(); vi.setSystemTime(Date.now() + 1); has(agent, text) }
const writesTo = async (agent: ChiefAgent, text: string): Promise<void> => { reader.write(agent, 'agent', text); await pass() }
const last = (): ChiefClip | undefined => devices.clips.at(-1)
/** Its voice begins at the Pro. */
const begins = async (clip = last()): Promise<void> => { await take({ speaks: { id: clip!.id, voice: 300, began: 400 } }) }
/** They heard it to its end. */
const hears = async (clip = last()): Promise<void> => { await take({ said: { id: clip!.id, ok: true } }) }
/** And left it at that. */
const heard = async (clip = last()): Promise<void> => { await hears(clip); await take({ over: 'silence' }) }
/** Which keys are green. */
const green = (): string[] => devices.green.at(-1) ?? []
/** They press a green one, and hear what it says. */
const hear = async (agent: ChiefAgent): Promise<string> => { await take({ touch: 'next', to: agent.id }); const { text } = last()!; await heard(); return text }

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => { const text = (JSON.parse(body) as { messages: Array<{ content: string }> }).messages[0]!.content; asked.push(text); return new Response(JSON.stringify({ content: [{ type: 'text', text: writes(text) }] })) })
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices()
  ;[site, docs, notes, open, talking, asked, writes, onLine, unasked] = [reader.add('Site'), reader.add('Docs'), 0, [], false, [], () => 'It is done.', undefined, []]
  const say = devices.say.bind(devices)
  devices.say = async (clip) => { if (clip.to !== undefined && clip.to !== onLine) unasked.push(clip.text); return await say(clip) }
  start()
  await take({ screen: 'live' })
})
afterEach(async () => { await line.close(); vi.useRealTimers(); vi.unstubAllGlobals() })
// Nobody speaks here but the one whose line is open: any other is green.
afterEach(() => { expect(unasked, 'said by one whose line is not open').toEqual([]) })

describe('what they say', () => {
  it('goes to the agent whose tile they pressed, word for word', async () => {
    await press(site)
    expect(devices.clips).toEqual([])
    await says(site, 'Um, tell Docs that the page is, like, fine. Ship it?')
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Um, tell Docs that the page is, like, fine. Ship it?' }])
    // Nothing is said to it, and their twenty seconds begin anew.
    expect([devices.ends, devices.missed, devices.clips, asked]).toEqual([1, 0, [], []])
  })
  describe('that waits behind a draft in its prompt, or for the end of its turn', () => {
    beforeEach(() => { devices.taking = async () => ({ ok: true, held: true, id: 'h1' }) })
    it('is told at once on an open line', async () => {
      await press(site)
      await tells(site, 'Ship it tonight.')
      expect([last()!.text, green()]).toEqual(['That waits until my prompt is free.', []])
    })
    // It speaks with their microphone shut: after each of their sentences that was a cut, and what they said right behind was in no recording (chiefLivePro.e2e.ts, 2026-12-30).
    it('is told once, whatever they say behind it, and again once it has all of that', async () => {
      let n = 0
      devices.taking = async () => ({ ok: true, held: true, id: `h${++n}` })
      const waits = (): number => devices.clips.filter(({ text }) => text === 'That waits until my prompt is free.').length
      await press(site)
      await tells(site, 'Ship it tonight.')
      await hears()
      await tells(site, 'And the menu.')
      expect([devices.sends.length, waits(), green()]).toEqual([2, 1, []])
      // One of the two is there, and one waits still.
      await take({ sent: { id: 'h1', agentId: site.id, ok: true } })
      await tells(site, 'And the door.')
      expect(waits()).toBe(1)
      for (const id of ['h2', 'h3']) await take({ sent: { id, agentId: site.id, ok: true } })
      vi.setSystemTime(Date.now() + 5_000)
      await tells(site, 'One more thing.')
      expect([devices.sends.length, waits()]).toEqual([4, 2])
    })
    it('and again after ten minutes, on another line', async () => {
      await press(site)
      await tells(site, 'Ship it tonight.')
      await heard()
      vi.setSystemTime(Date.now() + 11 * 60_000)
      await press(site)
      await tells(site, 'And the menu.')
      expect(last()!.text).toBe('That waits until my prompt is free.')
      expect(devices.clips).toHaveLength(2)
    })
    it('turns its key green where that is over, and is told with a press', async () => {
      await press(site)
      await says(site, 'Ship it tonight.', true)
      expect([devices.sends.length, devices.clips, green()]).toEqual([1, [], [site.id]])
      expect(await hear(site)).toBe('That waits until my prompt is free.')
      expect(green()).toEqual([])
    })
    it.each([['they have heard that', true], ['they have not', false]])('and never gets there: its key is green for that, where %s', async (_, isHeard) => {
      await press(site)
      await says(site, 'Ship it tonight.')
      if (isHeard) await hear(site)
      expect(await take({ sent: { id: 'h1', agentId: site.id, ok: false, reason: 'It is not running.' } })).toBe(true)
      expect(green()).toEqual([site.id])
      expect(await hear(site)).toBe("That did not reach me. I'm offline.")
      expect(green()).toEqual([])
    })
    it('and does get there: its key is black again by itself; and what Chief itself had sent is Chief\'s', async () => {
      await press(site)
      await says(site, 'Ship it tonight.', true)
      expect(await take({ sent: { id: 'h1', agentId: site.id, ok: true } })).toBe(true)
      expect([devices.clips, green()]).toEqual([[], []])
      expect(await take({ sent: { id: 'h1', agentId: site.id, ok: true } })).toBe(false)
      expect(await take({ sent: { id: 'h9', agentId: site.id, ok: false } })).toBe(false)
      // What came to nothing since is no part of that.
      await press(site)
      await says(site, 'And the menu.', true)
      devices.taking = async () => ({ ok: false, reason: 'It is not running.' })
      await press(site)
      await says(site, 'And the lamp.', true)
      await take({ sent: { id: 'h1', agentId: site.id, ok: true } })
      expect(await hear(site)).toBe("That did not reach me. I'm offline.")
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
  it('its end is no end of a talk with Chief, also told after they swiped away; and Chief\'s own is his', async () => {
    await press(site)
    await take({ screen: 'light' })
    expect(await take({ over: 'tap' })).toBe(true)
    expect(await take({ touch: 'talk' })).toBe(false)
    expect(await take({ over: 'tap' })).toBe(false)
    // One whose end never came takes no other's.
    await press(site)
    await take({ screen: 'light' })
    expect(await take({ touch: 'talk' })).toBe(false)
    expect(await take({ over: 'tap' })).toBe(false)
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
    ['It is not running.', "That did not reach me. I'm offline."], ['It is asking for permission on its screen. That is answered at the keyboard.', 'I need your permission first. That waits at the computer.'], ['Words already wait in its prompt. They have to be sent or cleared first.', 'That did not reach me. Words already wait in my prompt.'],
    [BLOCKED.permission.reason, 'I need your permission first. That waits at the computer.'], [BLOCKED.question.reason, 'What I ask on my screen is answered at the computer.'], [BLOCKED.screen.reason, 'That did not reach me. Something is open on my screen.'], [BLOCKED.draft.reason, 'That did not reach me. Words already wait in my prompt.'],
    ['It did not take them. Try again.', 'That did not reach me. Say it once more?'],
  ])('of an agent that does not get them: it says why at once on its open line, and else its key turns green and a press says it: %s', async (reason, said) => {
    devices.taking = async () => ({ ok: false, reason })
    await press(site)
    await tells(site, 'Go on.')
    expect([last()!.text, green()]).toEqual([said, []])
    await heard()
    await press(site)
    await says(site, 'Go on.', true)
    expect([devices.clips.length, green()]).toEqual([1, [site.id]])
    expect(await hear(site)).toBe(said)
    expect(last()).toMatchObject({ to: site.id, voice: expect.stringMatching(/^v-/) })
  })
})

describe('an open line', () => {
  /** They have pressed it, and said [text]: it has that. */
  const talksTo = async (agent: ChiefAgent, text: string): Promise<void> => { await press(agent); await tells(agent, text); has(agent, text) }
  it('says what the agent answers by itself, in its own voice, and stays open: turn after turn, with one press and no green key', async () => {
    await press(docs)
    for (const [words, answer] of [['How far is the menu?', 'It is half done.'], ['Use the short title.', 'It has the short title.'], ['And print it.', 'It is printed.']] as const) {
      await tells(docs, words); has(docs, words)
      await writesTo(docs, answer)
      expect(last()).toMatchObject({ to: docs.id, text: answer, voice: expect.any(String) })
      await hears()
    }
    expect(devices.sends.map(({ agentId, text }) => [agentId, text])).toEqual([[docs.id, 'How far is the menu?'], [docs.id, 'Use the short title.'], [docs.id, 'And print it.']])
    expect([devices.clips.length, devices.green.flat()]).toEqual([3, []])
  })
  it('says the first that its agent writes for them, and what its turn ends with, and nothing in between', async () => {
    await talksTo(docs, 'Bake the bread.')
    reader.write(docs, 'agent', 'The dough is made. Now it has to rest.', { state: 'working' }); await pass(2_000)
    await hears()
    reader.write(docs, 'agent', 'It has rested for an hour.', { state: 'working' }); await pass(2_000)
    reader.write(docs, 'agent', 'The bread is baked.', { state: 'idle' }); await pass(2_000)
    expect(devices.clips.map(({ text }) => text)).toEqual(['The dough is made. Now it has to rest.', 'The bread is baked.'])
  })
  it('says one thing after the other: what comes while it speaks comes behind that', async () => {
    await talksTo(docs, 'Bake the bread.')
    reader.write(docs, 'agent', 'The dough is made.', { state: 'working' }); await pass(2_000)
    await begins()
    reader.write(docs, 'agent', 'The bread is baked.', { state: 'idle' }); await pass()
    expect(devices.clips).toHaveLength(1)
    await hears()
    expect(last()!.text).toBe('The bread is baked.')
  })
  it('says a question on its screen, a failure, and what became of their words, at once', async () => {
    await talksTo(docs, 'Paint the fence.')
    reader.write(docs, 'agent', 'Blue, or red?', { state: 'asking', question: { id: 'q1', text: 'Blue, or red?', options: ['Blue', 'Red'] } }); await pass(4_000)
    expect(last()!.text).toMatch(/Blue, or red\?/); await hears()
    devices.taking = async () => ({ ok: false, reason: 'It is not running.' })
    await tells(docs, 'Take a brush, then.')
    expect(last()!.text).toBe("That did not reach me. I'm offline.")
    expect(devices.green.flat()).toEqual([])
  })
  it('is over once the devices say so: what comes then is green, and nobody speaks', async () => {
    await talksTo(docs, 'Bake the bread.')
    await take({ over: 'silence' })
    await writesTo(docs, 'The bread is baked.')
    expect([devices.clips, green()]).toEqual([[], [docs.id]])
    expect(await hear(docs)).toBe('The bread is baked.')
  })
  it('that the devices do not say any more, as the line is over, is green, and is not tried again and again', async () => {
    await talksTo(docs, 'Bake the bread.')
    let tries = 0
    devices.takes = (): boolean => { tries++; return false }
    await writesTo(docs, 'The bread is baked.'); await pass(5_000)
    expect(tries).toBe(1)
    await take({ over: 'silence' })
    expect(green()).toEqual([docs.id])
  })
  it('goes on after a green one has said what is new: they answer without a press', async () => {
    calls(docs, 'Bake the bread.')
    await writesTo(docs, 'The bread is baked. Shall I bake another?')
    await take({ touch: 'next', to: docs.id }); await hears()
    await tells(docs, 'Yes, one with nuts.'); has(docs, 'Yes, one with nuts.')
    await writesTo(docs, 'It is in the oven.')
    expect(devices.sends).toMatchObject([{ agentId: docs.id, text: 'Yes, one with nuts.' }])
    expect(devices.clips.map(({ text }) => text)).toEqual(['The bread is baked. Shall I bake another?', 'It is in the oven.'])
  })
  it('of another tile that they press takes it over: the first gets what was said to it, and what it answers is green', async () => {
    await press(docs)
    await take({ touch: 'talk', to: site.id })
    await take({ heard: { id: 'late', text: 'Bake the bread.', to: docs.id } }); has(docs, 'Bake the bread.')
    await tells(site, 'Paint the fence.'); has(site, 'Paint the fence.')
    await writesTo(docs, 'The bread is baked.')
    expect([devices.clips, green()]).toEqual([[], [docs.id]])
    await writesTo(site, 'The fence is blue.')
    expect(devices.clips.map(({ to, text }) => [to, text])).toEqual([[site.id, 'The fence is blue.']])
  })
  it('what comes while it says where it stands comes behind that, once', async () => {
    await writesTo(docs, 'I am on it.')
    await take({ touch: 'next', to: docs.id })
    const first = last()!
    calls(docs, 'Bake the bread.'); await writesTo(docs, 'The bread is baked.')
    await hears(first)
    await pass(1_000)
    expect(devices.clips.filter(({ text }) => text === 'The bread is baked.')).toHaveLength(1)
  })
  it('a press on the one that speaks: what they cut off with it is not said again', async () => {
    await talksTo(docs, 'Bake the bread.')
    await writesTo(docs, 'The bread is baked. It has nuts in it.')
    await begins()
    await take({ said: { id: last()!.id, ok: false } }); await press(docs)
    await pass(5_000)
    await tells(docs, 'Without the nuts.')
    expect([devices.clips.length, devices.sends.map(({ text }) => text)]).toEqual([1, ['Bake the bread.', 'Without the nuts.']])
  })
})

// The screen is told first, then how the clip ended, and the end of the line last: its key was green for a minute, and a press said it once more.
it('what they swipe away from they have heard enough of: its key is black at once', async () => {
  calls(site, 'Paint the door.')
  await writesTo(site, 'The door is blue.')
  await take({ touch: 'next', to: site.id }); await begins()
  await take({ screen: 'light' })
  await take({ said: { id: last()!.id, ok: false } })
  await take({ over: 'tap' })
  expect(green()).toEqual([])
})
describe('a call on the computer, or a dictation', () => {
  let told: ((isHeld: boolean) => void) | undefined, watches: number
  beforeEach(async () => {
    await line.close()
    told = undefined; watches = 0
    start({ watchMic: (is) => { told = is; watches++; return () => { told = undefined } } })
    await take({ screen: 'live' })
  })
  // Each sentence of the call would go to that agent, turn after turn.
  it('that begins while a line is open ends it: what they say then is for that app', async () => {
    expect(told).toBeUndefined()
    await press(site)
    told!(false)
    await tells(site, 'Paint the door.')
    expect(devices.overs).toBe(0)
    told!(true)
    expect(devices.overs).toBe(1)
    await take({ over: 'lost' })
    expect(told).toBeUndefined()
    has(site, 'Paint the door.')
    await writesTo(site, 'The door is blue.')
    expect([devices.clips, green()]).toEqual([[], [site.id]])
  })
  it('that was on before they pressed ends nothing: they want both. Once it is over, the next one does', async () => {
    await press(site)
    told!(true)
    expect(devices.overs).toBe(0)
    told!(false); told!(true)
    expect(devices.overs).toBe(1)
  })
  it('is watched for while a line is open, and no longer', async () => {
    await press(site)
    await press(docs)
    expect([watches, told !== undefined]).toEqual([1, true])
    await take({ over: 'silence' })
    expect(told).toBeUndefined()
    await press(site)
    await line.close()
    expect([watches, told]).toEqual([2, undefined])
  })
})
describe('whose words they are, on an open line', () => {
  /** What the model was asked of whose words those were; and what it says of them, the log of the odds that they are theirs. */
  let read: HeardThere[], says_: (heard: string) => number | undefined | Promise<number | undefined>
  beforeEach(async () => {
    await line.close()
    read = []; says_ = (heard) => (/lunch|train|answer that/.test(heard) ? -4 : 4)
    start({ whose: async (one) => { read.push(one); return await says_(one.heard) } })
    await take({ screen: 'live' })
  })
  const texts = (): string[] => devices.sends.map(({ text }) => text)
  /** They have a talk with it: [answer] was the last. */
  const inTalk = async (answer = 'The fence is blue.'): Promise<void> => { await press(docs); await tells(docs, 'Paint the fence.'); has(docs, 'Paint the fence.'); await writesTo(docs, answer); await begins(); await hears(); read.length = 0; devices.sends.length = 0; devices.ends = devices.missed = 0 }

  it('behind a press they are theirs, and nobody is asked; behind that the model is, with what was said there', async () => {
    await press(docs)
    await tells(docs, 'Are we going for lunch?')
    expect([texts(), read]).toEqual([['Are we going for lunch?'], []])
    has(docs, 'Are we going for lunch?'); await writesTo(docs, 'I eat no lunch.'); await begins(); await hears()
    await tells(docs, 'Paint the fence, then.')
    expect(read).toEqual([{ heard: 'Paint the fence, then.', last: 'I eat no lunch.', before: ['Are we going for lunch?'] }])
    expect(texts()).toHaveLength(2)
  })
  it.each([['See you at lunch.', true, true], ['Paint the door too.', true, false], ['See you at lunch.', false, false]])('their time is over, and "%s" (%s) holds the line: the room\'s ends it at its pause (%s)', async (text, late, ends) => {
    await inTalk()
    await take({ perhaps: { id: 'p9', text, to: docs.id, ...(late && { late: true }) } })
    await pass(50)
    expect(devices.rooms).toEqual(ends ? ['p9'] : [])
  })
  it('those that are read late were said before the press that came meanwhile, and are asked about; what is said behind it is not', async () => {
    calls(docs, 'Paint the fence.'); await writesTo(docs, 'The fence is blue.')
    await take({ touch: 'next', to: docs.id }); await begins(); await hears()
    await pass(1_500)
    await take({ over: 'tap' })
    await pass(2_000)
    await press(docs)
    await pass(1_000)
    await take({ heard: { id: 'late', text: 'Are you coming for lunch?', ms: 3_000, to: docs.id } })
    expect([texts(), read.map(({ heard: words }) => words)]).toEqual([[], ['Are you coming for lunch?']])
    await tells(docs, 'Paint the gate for lunch.')
    expect([texts(), read.length]).toEqual([['Paint the gate for lunch.'], 1])
  })
  it('those of somebody else go to nobody, begin no twenty seconds anew, and are told to no agent later', async () => {
    await inTalk()
    for (const words of ['Are you coming for lunch?', 'I take the train at five.']) await tells(docs, words)
    expect([texts(), devices.ends, devices.missed]).toEqual([[], 2, 2])
    await tells(docs, 'And the gate as well.')
    expect([texts(), devices.ends, devices.missed]).toEqual([['And the gate as well.'], 3, 2])
    expect(read.at(-1)!.before).toEqual(['Paint the fence.'])
  })
  it('behind a green one that has spoken they are asked about from the first', async () => {
    calls(docs, 'Paint the fence.'); await writesTo(docs, 'The fence is blue.')
    await take({ touch: 'next', to: docs.id }); await begins(); await hears()
    await tells(docs, 'Are you coming for lunch?')
    expect([texts(), read.map(({ last: said }) => said)]).toEqual([[], ['The fence is blue.']])
  })
  it.each<[string, () => number | undefined]>([['is in doubt', () => -1], ['tells nothing', () => undefined], ['fails', () => { throw new Error('no answer') }]])('they go where the model %s: what never arrived is worse', async (_, how) => {
    await inTalk(); says_ = how
    await tells(docs, 'The small one, maybe.')
    expect(texts()).toEqual(['The small one, maybe.'])
  })
  it('a bare yes or no goes from them, also in a lower voice, and from nobody who is plainly farther off, whatever the model says', async () => {
    await press(docs)
    for (const loud of [-20, -21, -19]) { await press(docs); await take({ heard: { id: `p${loud}`, text: 'Paint the fence.', to: docs.id, loud } }) }
    has(docs, 'Paint the fence.'); await writesTo(docs, 'Shall I paint the gate, too?'); await begins(); await hears(); devices.sends.length = 0
    await take({ heard: { id: 'far', text: 'Yes.', to: docs.id, loud: -32 } })
    expect(texts()).toEqual([])
    // One in four of their own sentences is this much lower than most.
    for (const loud of [-21, -25]) await take({ heard: { id: `near${loud}`, text: 'Yes.', to: docs.id, loud } })
    expect(texts()).toEqual(['Yes.', 'Yes.'])
  })
  describe('while no model reads them', () => {
    const hearsThere = (text: string, loud = -20): Promise<boolean> => take({ heard: { id: `u${++notes}`, text, to: docs.id, loud } })
    beforeEach(async () => {
      for (const loud of [-20, -21, -19]) { await press(docs); await hearsThere('Paint the fence.', loud) }
      has(docs, 'Paint the fence.'); await writesTo(docs, 'The fence is blue.'); await begins(); await hears()
      devices.sends.length = 0
      says_ = () => undefined
    })
    it('how far off the voice is tells: from the other end of the room they go to nobody', async () => {
      await hearsThere('Are you coming for lunch?', -36)
      expect(texts()).toEqual([])
      await hearsThere('The small one, maybe.', -25)
      expect(texts()).toEqual(['The small one, maybe.'])
    })
    // A lamp that has an answer to each sentence of an agent's, and an agent that has one to each of the lamp's, would talk all night.
    it('it comes to an end: after three such turns they are given no more time, and what the agent has for them is green; a press, and it is as ever', async () => {
      const [ends, missed] = [devices.ends, devices.missed]
      for (const n of ['one', 'two', 'three']) {
        await hearsThere(`Number ${n}.`); has(docs, `Number ${n}.`)
        await writesTo(docs, `That was ${n}.`); await begins()
        expect(last()!.text).toBe(`That was ${n}.`)
        await hears()
      }
      expect([devices.ends - ends, devices.missed - missed]).toEqual([3, 0])
      await hearsThere('Number four.'); has(docs, 'Number four.')
      await writesTo(docs, 'That was four.')
      expect([texts().at(-1), last()!.text, devices.missed - missed]).toEqual(['Number four.', 'That was three.', 1])
      await take({ over: 'silence' })
      expect(green()).toEqual([docs.id])
      await take({ touch: 'next', to: docs.id }); await begins()
      expect(last()!.text).toBe('That was four.')
      await hears()
      await hearsThere('Number five.'); has(docs, 'Number five.'); await writesTo(docs, 'That was five.')
      expect([last()!.text, devices.missed - missed]).toEqual(['That was five.', 1])
    })
    it('and one that is read in between begins that anew', async () => {
      const { missed } = devices
      for (const [n, odds] of [['one', undefined], ['two', undefined], ['three', undefined], ['four', 4], ['five', undefined], ['six', undefined], ['seven', undefined]] as const) { says_ = () => odds; await hearsThere(`Number ${n}.`) }
      expect(devices.missed - missed).toBe(0)
    })
  })
  it('how loud they are is known from before as well, also from the light', async () => {
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'How is Site?', said: 'It is up.', loud: -20 }); line.shared()
    calls(docs, 'Paint the fence.'); await writesTo(docs, 'Shall I paint the gate, too?')
    await take({ touch: 'next', to: docs.id }); await begins(); await hears(); devices.sends.length = 0
    await take({ heard: { id: 'far', text: 'No.', to: docs.id, loud: -33 } })
    expect(texts()).toEqual([])
  })
  it('is asked as they pause, once for the same words: nobody waits for it as they are through', async () => {
    await inTalk()
    let answers: (odds: number) => void = () => {}
    says_ = (): Promise<number> => new Promise((done) => { answers = done })
    await take({ perhaps: { id: 'v9', text: 'And the gate as well', to: docs.id } }); await take({ perhaps: { id: 'v9', text: 'And the gate as well', to: docs.id } })
    expect(read).toHaveLength(1)
    answers(4)
    await take({ heard: { id: 'v9', text: 'And the gate as well', to: docs.id } })
    expect([read.length, texts()]).toEqual([1, ['And the gate as well']])
  })
  it('two in a row go in their order, however long the first is thought about, and each is told once to the devices as soon as that is known', async () => {
    await inTalk()
    const answers: Array<(odds: number) => void> = []
    says_ = (): Promise<number> => new Promise((done) => { answers.push(done) })
    devices.taking = (): Promise<never> => new Promise(() => { /* it takes its time with the first */ })
    await take({ heard: { id: 'a1', text: 'The gate as well.', to: docs.id } }); await take({ heard: { id: 'a2', text: 'And the door.', to: docs.id } })
    answers[1]?.(4); await pass()
    expect([texts(), devices.ended.slice(-2)]).toEqual([[], expect.not.arrayContaining(['a1', 'a2'])])
    answers[0]!(4); await pass()
    expect([texts(), devices.ended.slice(-2)]).toEqual([['The gate as well.'], ['a1', 'a2']])
  })
  it('a hum is an answer to a question, and to nothing else', async () => {
    await inTalk('The fence is blue.'); await tells(docs, 'Uh-huh.')
    expect(texts()).toEqual([])
    await inTalk('Shall I paint the gate, too?'); await tells(docs, 'Uh-huh.')
    expect(texts()).toEqual(['Uh-huh.'])
  })
})

it('whether they are through is read as they pause, with what the agent said last in the place of Chief\'s words', async () => {
  await line.close()
  const asked_: Paused[] = []
  start({ through: async (one) => { asked_.push(one); return { through: 0.2, telling: 0 } } }); await take({ screen: 'live' })
  await press(docs)
  await take({ perhaps: { id: 'v1', text: 'Paint the', to: docs.id } })
  expect([asked_, devices.read]).toEqual([[{ said: 'Paint the', silentMs: 500, isOnLine: true, talk: { past: [] } }], [['v1', 0.2]]])
  await tells(docs, 'Paint the fence.'); has(docs, 'Paint the fence.'); await writesTo(docs, 'Which one?'); await begins(); await hears()
  await take({ perhaps: { id: 'v2', text: 'The one at', to: docs.id } })
  expect(asked_.at(-1)).toMatchObject({ said: 'The one at', talk: { before: { text: 'Which one?' } } })
  // One of the light's is Chief's.
  expect(await take({ perhaps: { id: 'v3', text: 'What waits' } })).toBe(true)
  await take({ over: 'silence' })
  expect(await take({ perhaps: { id: 'v4', text: 'What waits' } })).toBe(false)
  expect(asked_).toHaveLength(2)
})

describe('its answer', () => {
  it.each([['after', false], ['before', true]])('turns its key green, also where they talked with it a second ago, and a press says it in its own voice; the end of their turn is told %s their words', async (_, isBefore) => {
    await press(site)
    await says(site, 'Is the menu ready?', isBefore)
    has(site, 'Is the menu ready?')
    await writesTo(site, 'Yes, the menu is ready. Shall I print it?')
    expect([devices.clips, green()]).toEqual([[], [site.id]])
    expect(await hear(site)).toBe('Yes, the menu is ready. Shall I print it?')
    expect([last()!.to, last()!.voice, asked, green()]).toEqual([site.id, expect.stringMatching(/^v-/), [], []])
    await press(site)
    await says(site, 'Yes, print it.', isBefore)
    has(site, 'Yes, print it.')
    await writesTo(site, 'Printed.')
    expect([devices.clips.length, green()]).toEqual([1, [site.id]])
    expect([await hear(site), last()!.voice, green()]).toEqual(['Printed.', devices.clips[0]!.voice, []])
  })
  it('a long one is said short, by the model of the talk, in the first person', async () => {
    writes = () => 'The menu is done, on thick paper. Shall I print two hundred?'
    await press(site)
    await says(site, 'How is the menu?')
    has(site, 'How is the menu?')
    await writesTo(site, `The menu is done.\n\n- built \`src/menu/index.ts\`\n- ran 41 tests in 11.2s\n\n${'It took a while. '.repeat(30)}\nShall I print two hundred?`)
    expect(await hear(site)).toBe('The menu is done, on thick paper. Shall I print two hundred?')
    expect(asked).toEqual([expect.stringMatching(/They said to it: "How is the menu\?"[^]*Speak English\./)])
  })
  it('is green while that is being written, and a press waits for it', async () => {
    let write = (_: Response): void => {}
    vi.stubGlobal('fetch', () => new Promise<Response>((done) => { write = done }))
    await press(site)
    await says(site, 'How is the menu?')
    has(site, 'How is the menu?')
    await writesTo(site, `Done.\n\n- one\n${'More of it. '.repeat(40)}`)
    expect(green()).toEqual([site.id])
    await take({ touch: 'next', to: site.id })
    await pass(2_000)
    expect(devices.clips).toEqual([])
    write(new Response(JSON.stringify({ content: [{ type: 'text', text: 'The menu is done.' }] })))
    await pass()
    expect(last()!.text).toBe('The menu is done.')
  })
  it('what only says that it begins is none, and what comes of it is', async () => {
    await press(site)
    await says(site, 'Fix the oven page.')
    has(site, 'Fix the oven page.')
    reader.write(site, 'agent', "I'll look at the oven page first.", { state: 'working' })
    await pass()
    expect(green()).toEqual([])
    reader.write(site, 'agent', 'The oven page works again.', { state: 'idle' })
    await pass()
    expect(await hear(site)).toBe('The oven page works again.')
  })
  it('of one that works comes in the middle of its turn, and the end of the turn as well', async () => {
    const working = { state: 'working' as const }
    reader.change(site, working)
    await press(site)
    await says(site, 'Which colour is the door?')
    // What it was at when they said it is no answer to them.
    reader.write(site, 'agent', 'Tests are running.', working)
    await pass()
    expect(green()).toEqual([])
    reader.write(site, 'person', 'Which colour is the door?', working)
    reader.write(site, 'agent', 'The door is blue, by the way.', working)
    await pass()
    expect(await hear(site)).toBe('The door is blue, by the way.')
    expect(green()).toEqual([])
    reader.write(site, 'agent', 'All of it is painted now.', { state: 'idle' })
    await pass()
    expect(await hear(site)).toBe('All of it is painted now.')
  })
  it('that is read all at once, as its turn is over, is what it ended with, and not how it began', async () => {
    await press(site)
    await says(site, 'Draw the harbor.')
    has(site, 'Draw the harbor.')
    const at = new Date().toISOString(), both = ['I have the map open.', 'The harbor is drawn, on the left.'].map((text, i) => ({ n: reader.agent(site.id)!.last + 1 + i, at, from: 'agent' as const, text }))
    reader.change(site, { state: 'idle', last: both[1]!.n, at }, both)
    await pass()
    expect(await hear(site)).toBe('The harbor is drawn, on the left.')
    expect(green()).toEqual([])
  })
  // All three lines had the very same millisecond, and "heard up to then" was the answer as well: never said, and its key black (chiefLive.e2e.ts, 2026-12-30). There are
  // engines that write their times in seconds.
  it('of the same moment as what they have just heard of it comes behind that, on the line and with a press', async () => {
    const both = (): void => {
      const { last: n } = reader.agent(site.id)!, at = new Date().toISOString()
      reader.change(site, { state: 'working', last: n + 2, at }, ['The map is open now.', 'The pier is on the left.'].map((text, i) => ({ n: n + 1 + i, at, from: 'agent' as const, text })))
    }
    await press(site)
    await tells(site, 'Where is the pier?')
    has(site, 'Where is the pier?')
    both()
    await pass()
    expect(last()!.text).toBe('The map is open now.')
    await hears()
    reader.change(site, { state: 'idle' })
    await pass()
    expect(last()!.text).toBe('The pier is on the left.')
    await heard()
    expect(green()).toEqual([])
  })
  it('to what they typed is none of LIVE', async () => {
    reader.write(site, 'person', 'Paint the door.', { state: 'working' })
    await press(site)
    reader.write(site, 'agent', 'The door is painted.', { state: 'idle' })
    await pass()
    await take({ over: 'tap' })
    await pass(200)
    expect([devices.clips, green()]).toEqual([[], []])
  })
  describe('that comes while they say something more', () => {
    /** The devices wait with it until they are through, or the line is over. */
    let lets: (isTaken: boolean) => Promise<void>
    beforeEach(async () => {
      await press(site)
      await tells(site, 'How is the lamp?')
      has(site, 'How is the lamp?')
      const say = devices.say.bind(devices)
      devices.say = (clip) => new Promise((done) => { lets = async (isTaken) => { devices.say = say; done(isTaken && await say(clip)); await pass() } })
      await writesTo(site, 'The lamp hangs.')
      // How the key they are on looks is the Pro's own.
      expect([devices.clips, green()]).toEqual([[], []])
    })
    it('is said once that has gone, and once', async () => {
      await tells(site, 'And the door?')
      await lets(true)
      expect([devices.sends.at(-1)!.text, devices.clips.map(({ text }) => text)]).toEqual(['And the door?', ['The lamp hangs.']])
      has(site, 'And the door?'); await hears()
      await writesTo(site, 'The door is blue.')
      expect(last()!.text).toBe('The door is blue.')
    })
    it.each([['they shut it', () => take({ over: 'tap' })], ['they press another key', () => press(docs)], ['nobody says a word any more', () => take({ over: 'silence' })]])('is green where %s before', async (_, ends) => {
      await ends()
      await lets(false)
      expect([devices.clips, green()]).toEqual([[], [site.id]])
      expect(await hear(site)).toBe('The lamp hangs.')
    })
    // They see nothing here of what it wrote: that they spoke on does not tell that they know it.
    it.each([['before', true], ['after', false]])('is not lost with what they said, where the end of the line is told %s their words, nor once that stands in its conversation', async (_, isBefore) => {
      await says(site, 'And the door?', isBefore)
      await lets(false)
      expect(green()).toEqual([site.id])
      has(site, 'And the door?')
      await pass(2_000)
      expect(await hear(site)).toBe('The lamp hangs.')
      await writesTo(site, 'The door is blue.')
      expect(await hear(site)).toBe('The door is blue.')
    })
  })
  it.each<[string, () => Promise<void>]>([
    ['a second later', async () => { await pass(1_000) }], ['a minute later', async () => { await pass(61_000) }], ['as they are with another', async () => { await press(docs) }], ['on another screen', async () => { await take({ screen: 'light' }) }], ['while they talk with Chief', async () => { talking = true }],
  ])('%s: its key is green, and nobody speaks', async (_, away) => {
    await press(site)
    await says(site, 'How is the lamp?')
    await away()
    has(site, 'How is the lamp?')
    await writesTo(site, 'The lamp hangs.')
    await pass(200)
    expect([devices.clips, green()]).toEqual([[], [site.id]])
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
  it('that they left before it was said is green after a restart as well: it was asked for, and not heard', async () => {
    calls(docs, 'Write the first page.')
    await writesTo(docs, 'The first page is there.')
    await take({ touch: 'next', to: docs.id })
    await press(site)
    await line.close(); devices.green.length = 0; start(); await pass()
    expect(green()).toEqual([docs.id])
  })
  it('is answered at once: what it would say is written as it comes', async () => {
    writes = () => 'I am done with the page.'
    calls(docs, 'Write the first page.')
    await writesTo(docs, `Done.\n\n- one\n- two\n${'More of it. '.repeat(40)}`)
    expect(asked).toHaveLength(1)
    await take({ touch: 'next', to: docs.id })
    expect([last()!.text, asked.length]).toEqual(['I am done with the page.', 1])
  })
  it('on a green one, and what comes while it says that is said behind it, by itself', async () => {
    calls(docs, 'Write the first page.')
    await writesTo(docs, 'The first page is there.')
    await take({ touch: 'next', to: docs.id })
    calls(docs, 'And the second.')
    await writesTo(docs, 'The second is there, too.')
    expect([devices.clips.length, green()]).toEqual([1, []])
    await hears()
    expect([last()!.text, green()]).toEqual(['The second is there, too.', []])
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
    await begins()
    await pass(3_000)
    // As the cable tells it: the clip first, then the talk that ends with it, and then the touch that did both.
    await take({ said: { id: last()!.id, ok: false } })
    await take({ over: 'tap' })
    await take({ touch: 'talk', to: pressed().id })
    await take({ over: 'silence' })
    await pass(3_000)
    expect(devices.green.at(-1)).toEqual([])
  })
  it.each([['another', () => site], ['the very tile, which is the microphone then', () => docs]])('on %s before its voice begins: they have heard nothing, and it is green still', async (_, pressed) => {
    calls(docs, 'Write it.')
    await writesTo(docs, 'It is written.')
    await take({ touch: 'next', to: docs.id })
    await pass(700)
    await take({ said: { id: last()!.id, ok: false } })
    await take({ over: 'tap' })
    await take({ touch: 'talk', to: pressed().id })
    await take({ over: 'tap' })
    expect(devices.green.at(-1)).toEqual([docs.id])
    expect(await hear(docs)).toBe('It is written.')
  })
  it('on a stroke or a press that ends it, too; what the voice failed, or the cable, is still news', async () => {
    calls(docs, 'Write it.')
    await writesTo(docs, 'It is written.')
    for (const over of ['end', 'lost', 'elsewhere', 'silence'] as const) {
      await take({ touch: 'next', to: docs.id })
      await begins()
      await take({ said: { id: last()!.id, ok: false } })
      await take({ over })
      expect(devices.green.at(-1)).toEqual([docs.id])
      // A touch after that ends nothing that spoke.
      await take({ touch: 'talk', to: site.id })
      await take({ over: 'tap' })
      expect(devices.green.at(-1)).toEqual([docs.id])
    }
    await take({ touch: 'next', to: docs.id })
    await begins()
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
    expect(await hear(site)).toBe('Which colour? Dark blue, or Light green?')
    // It takes one of its own answers alone, and "the blue one" is that.
    devices.taking = async ({ text }) => (text === 'Dark blue' ? { ok: true } : { ok: false, reason: 'It takes only one of its own answers on its screen: Dark blue, Light green.' })
    await press(site)
    await says(site, 'The blue one.')
    expect(devices.sends.slice(1).map((one) => one.text)).toEqual(['The blue one.', 'Dark blue'])
    expect(green()).toEqual([])
    // Any other gets the question once more, with a press.
    await press(site)
    await says(site, 'Whatever Tom likes.')
    expect(green()).toEqual([site.id])
    expect(await hear(site)).toBe('Which colour? Dark blue, or Light green?')
  })
  // Every one of these was refused with "It waits for an answer on its screen" once an answer went to the question it was given to alone (2026-12-30).
  it('their words say which question they answer: the one that stood on its screen as they began to speak', async () => {
    calls(site, 'Paint the door.')
    await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
    await hear(site)
    await press(site)
    await says(site, 'The blue one.')
    const { id, text, options } = reader.agent(site.id)!.question!
    expect(devices.abouts).toEqual([{ conversation: expect.any(String), screen: { id, words: askedDigest(text, options) }, read: expect.any(Array) }])
    // One that opens while they talk they have not heard, and their words are none to it: then it takes none.
    reader.change(docs, { state: 'working' })
    await press(docs)
    await asks(docs, 'Which font?', ['Round', 'Plain'])
    await says(docs, 'Make it round.')
    expect(devices.abouts.at(-1)).toBeUndefined()
    // Nor is it an answer to leave that it wants: that is given at the computer.
    const mill = reader.add('Mill')
    reader.change(mill, { state: 'asking', question: { id: 'p1', text: 'Bash command: touch opened', options: ['Yes', 'No'], isLeave: true } })
    await press(mill)
    await says(mill, 'Yes.')
    expect(devices.abouts.at(-1)).toBeUndefined()
  })
  // On an open line the microphone opens by itself, and they are told to speak again behind each pause and each turn: no question that comes meanwhile is known by that.
  describe('one that opens while they talk', () => {
    const screens = (): Array<string | undefined> => devices.abouts.map((one) => one?.screen?.id)
    /** The devices wait with what it asks until they are through. */
    let lets: () => Promise<void>
    beforeEach(async () => {
      await press(site)
      await take({ speaking: true })
      const say = devices.say.bind(devices)
      devices.say = (clip) => new Promise((done) => { lets = async () => { devices.say = say; done(await say(clip)); await pass() } })
    })
    it('is not answered by what they go on with after a pause', async () => {
      await take({ perhaps: { id: 'p1', text: 'Make it', to: site.id } })
      await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
      await take({ speaking: true })
      await tells(site, 'Make it green.')
      expect([devices.sends.map((one) => one.text), screens()]).toEqual([['Make it green.'], [undefined]])
    })
    it('nor by their next words, which had begun before it was told that they spoke', async () => {
      await tells(site, 'Paint the door.')
      await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
      await take({ speaking: true })
      await tells(site, 'And the green gate.')
      expect(screens()).toEqual([undefined, undefined])
    })
    it('is said behind their words, and what they say to that is its answer', async () => {
      await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
      // They wait behind it, and go by themselves once it has its answer: that needs no word.
      devices.taking = async () => ({ ok: true, held: true, asks: true, id: 'h1' })
      await tells(site, 'And the gate.')
      await lets()
      expect(last()!.text).toBe('Which colour? Dark blue, or Light green?')
      await hears()
      expect(devices.clips).toHaveLength(1)
      devices.taking = async () => ({ ok: true })
      await take({ speaking: true })
      await tells(site, 'The green one.')
      expect(screens()).toEqual([undefined, 'q1'])
    })
  })
  // "That did not reach me." was taken for all that it had for them until then.
  describe('that their words did not reach it is no news of anything else', () => {
    const refuses = async (reason: string): Promise<void> => { devices.taking = async () => ({ ok: false, reason }); await press(site); await says(site, 'And the gate.', true); devices.taking = async () => ({ ok: true }) }
    it('what it asks on its screen is said behind that, and no word before then is an answer to it', async () => {
      await press(site)
      await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
      await take({ over: 'tap' })
      await refuses('It waits for an answer on its screen.')
      await take({ touch: 'next', to: site.id }); await begins()
      expect(last()!.text).toBe('That did not reach me. Something is open on my screen.')
      await hears(); await begins()
      expect(last()!.text).toBe('Which colour? Dark blue, or Light green?')
      await hears()
      await take({ speaking: true })
      await tells(site, 'The green one.')
      expect(devices.abouts.map((one) => one?.screen?.id)).toEqual([undefined, 'q1'])
    })
    it('nor one where they shut the line before that was said', async () => {
      await press(site)
      await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
      await take({ over: 'tap' })
      await refuses('It waits for an answer on its screen.')
      devices.takes = (clip) => !clip.text.startsWith('Which')
      await take({ touch: 'next', to: site.id }); await begins(); await hears()
      await take({ speaking: true })
      await tells(site, 'The green one.')
      expect(devices.abouts.map((one) => one?.screen?.id)).toEqual([undefined, undefined])
    })
    it('and what it wrote before is said, or green, also after a restart', async () => {
      calls(site, 'Paint the door.')
      await writesTo(site, 'The door is blue.')
      await refuses('It is not running.')
      expect(await hear(site)).toBe("That did not reach me. I'm offline.")
      expect(green()).toEqual([site.id])
      await line.close(); start(); await take({ screen: 'live' }); await pass(50)
      expect(green()).toEqual([site.id])
      expect(await hear(site)).toBe('The door is blue.')
      expect(green()).toEqual([])
    })
  })
  it('one with no choices is put by nobody here, and what they say to that agent is its answer', async () => {
    reader.change(site, { state: 'asking', question: { id: 'q1', text: 'What shall the sign say?', options: [] }, at: new Date().toISOString() })
    await pass()
    expect(green()).toEqual([])
    await press(site)
    await says(site, 'Open from nine.')
    expect(devices.abouts.map((one) => one?.screen?.id)).toEqual(['q1'])
  })
  it('one that they have heard is no more answered by words that are read late: those they had said before', async () => {
    await press(site)
    await take({ speaking: true })
    await pass(1_000)
    // Their words end here, and what it asks is said behind them.
    await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
    await take({ speaking: false })
    await pass(2_000)
    await hears()
    await take({ speaking: true })
    await pass(1_000)
    await take({ heard: { id: 'late', text: 'Make it green.', ms: 3_005, to: site.id } })
    expect(devices.abouts.map((one) => one?.screen?.id)).toEqual([undefined])
    await tells(site, 'The green one.')
    expect(devices.abouts.map((one) => one?.screen?.id)).toEqual([undefined, 'q1'])
  })
  it.each([['has another question by then', 'changed', 'That did not reach me. I ask something else now.'], ['waits for none any more', 'closed', 'That did not reach me. I wait for that answer no more.'], ['was given one at the computer', 'answered', 'I have an answer to that already.']] as const)('and one that %s says so', async (_, over, told) => {
    calls(site, 'Paint the door.')
    await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
    await hear(site)
    devices.taking = async () => ({ ok: false, over })
    await press(site)
    await says(site, 'Dark blue.')
    expect(await hear(site)).toBe(told)
  })
  it('and where that is one of its own answers by what code is sure of, it is that one', async () => {
    calls(site, 'Paint the door.')
    await asks(site, 'Which colour?', ['Dark blue', 'Light green'])
    await hear(site)
    devices.taking = async ({ text }) => (text === 'Dark blue' ? { ok: true } : { ok: false, reason: 'It takes only one of its own answers on its screen: Dark blue, Light green.' })
    await press(site)
    await says(site, 'The blue one.')
    expect(devices.sends.map((one) => one.text)).toEqual(['The blue one.', 'Dark blue'])
    expect(devices.abouts.map((one) => one?.screen?.id)).toEqual(['q1', 'q1'])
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
    expect(await hear(site)).toBe('I need your permission first. That waits at the computer.')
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
  it('and so it is where its screen says nothing that is read: its key turns green once that is sure', async () => {
    await press(site)
    await says(site, 'Go on.')
    has(site, 'Go on.')
    reader.change(site, { state: 'asking' })
    await pass(1_000)
    expect(green()).toEqual([])
    await pass(4_000)
    expect(green()).toEqual([site.id])
    expect(await hear(site)).toBe('I need your permission first. That waits at the computer.')
    // Heard once, it is not told again as long as it is the same.
    await pass(30_000)
    expect([devices.clips.length, green()]).toEqual([1, []])
  })
  it('one that failed says that it did, and on what', async () => {
    writes = () => 'I stopped: my limit is used up until five.'
    await press(site)
    await says(site, 'Go on.')
    has(site, 'Go on.')
    reader.write(site, 'harness', "You've hit your limit, resets 5pm", { state: 'failed' })
    await pass()
    expect(await hear(site)).toBe('I stopped: my limit is used up until five.')
    expect(asked[0]).toContain("[Here it stopped on a failure: You've hit your limit, resets 5pm]")
  })
  it('comes behind what it is saying, where it asks a moment later', async () => {
    await press(site)
    await says(site, 'Paint the door.')
    has(site, 'Paint the door.')
    reader.write(site, 'agent', 'The door is sanded.', { state: 'working' })
    await pass()
    await take({ touch: 'next', to: site.id })
    await asks(site, 'Which colour?', ['Blue', 'Green'])
    expect([last()!.text, green()]).toEqual(['The door is sanded.', []])
    await hears()
    expect([last()!.text, green()]).toEqual(['Which colour? Blue, or Green?', []])
  })
})

it('a turn that another agent begins later is no answer to them', async () => {
  await press(site)
  await says(site, 'How is it?')
  has(site, 'How is it?')
  await writesTo(site, 'It is done.')
  await hear(site)
  reader.write(site, 'other', 'Another agent asks this.')
  await writesTo(site, 'That is for the other agent.')
  expect(green()).toEqual([])
})
it('an answer that is there before the devices say that it was sent is theirs all the same', async () => {
  let took = (_: { ok: boolean }): void => {}
  devices.taking = () => new Promise((done) => { took = done })
  await press(site)
  await says(site, 'How is it?')
  has(site, 'How is it?')
  await pass(1_000)
  await writesTo(site, 'It is done.')
  await pass(1_000)
  took({ ok: true })
  await pass()
  expect([devices.clips, green()]).toEqual([[], [site.id]])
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
  // One that is at work is read only as its turn is over, where this computer is loaded, and all of that turn has the time of its end then (chief-check, 2026-12-30).
  it('it is over so where they had called it from another computer, and that is told here only once their words stand there', async () => {
    const t = new Date().toISOString()
    await pass(300)
    has(docs, 'Paint it.')
    new Book(dir).write('talk', { t, heard: 'Paint it.', said: '', to: docs.id })
    line.shared()
    await writesTo(docs, 'It is painted.')
    expect(green()).toEqual([docs.id])
    has(docs, 'Thanks, go on with the roof.')
    await writesTo(docs, 'The roof is done, too.')
    expect(green()).toEqual([])
  })
  it('it is not over by what they had typed before they called it, though that is read later and has the time of the end of its turn', async () => {
    reader.change(docs, { state: 'working' })
    await press(docs)
    await says(docs, 'How far is it?')
    await pass(5_000)
    const at = new Date().toISOString()
    reader.change(docs, { state: 'idle', last: 2, person: 1, answered: 1, personAt: at, at }, [{ n: 1, at, from: 'person', text: 'Count to a hundred.' }, { n: 2, at, from: 'agent', text: 'A hundred.' }])
    await pass()
    if (green().length) await hear(docs)
    // It has their words of LIVE only now, and says something in the middle of that turn.
    await pass(1_000)
    has(docs, 'How far is it?')
    reader.write(docs, 'agent', 'Half of the next hundred is counted.', { state: 'working' })
    await pass()
    expect(await hear(docs)).toBe('Half of the next hundred is counted.')
    reader.write(docs, 'agent', 'Two hundred.', { state: 'idle' })
    await pass()
    expect(await hear(docs)).toBe('Two hundred.')
    // Once their words stand there, what comes after them is typed.
    has(docs, 'Go on to three hundred.')
    await writesTo(docs, 'Three hundred.')
    expect(green()).toEqual([])
  })
  it.each([
    ['a form had them as its answer', async () => { reader.change(docs, { state: 'asking', question: { id: 'q1', text: 'Which colour?', options: ['Blue', 'Green'] }, at: new Date().toISOString() }); await pass(); await hear(docs); await press(docs); await says(docs, 'Blue.'); reader.change(docs, { state: 'idle', question: undefined }) }],
    ['they never got there', async () => { devices.taking = async () => ({ ok: false, reason: 'It is not running.' }); await press(docs); await says(docs, 'Paint it blue.'); await hear(docs) }],
  ])('and it is over by the next thing they type where their words stand nowhere, as %s', async (_, calledIt) => {
    await calledIt()
    await pass(1_000)
    has(docs, 'Leave it as it is.')
    await writesTo(docs, 'It stays as it is.')
    expect(green()).toEqual([])
  })
  it('nor is what one of another computer asks, which is known only a moment after Chief is back', async () => {
    calls(docs, 'Paint it.')
    const { n, at } = reader.write(docs, 'agent', 'Blue, or red?')
    open = [{ id: 'd1-aaa', agent: docs.id, message: n, t: at, saw: { at, text: 'x' }, options: ['Blue', 'Red'], spoken: 'Blue, or red?' } as Decision]
    await line.close()
    await pass(2_000)
    has(docs, 'Do the gate first.')
    const agent = reader.agent.bind(reader), one = vi.spyOn(reader, 'agent').mockImplementation((id) => (id === docs.id ? undefined : agent(id))), all = vi.spyOn(reader, 'agents').mockReturnValue([site])
    devices.green.length = 0; start(); await pass()
    one.mockRestore(); all.mockRestore()
    reader.change(docs, {})
    await pass()
    expect(green()).toEqual([])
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
  // What they heard at one Pro stayed green at the other for good: each computer has a time of its own for one message, 98 ms apart (a story of chief-check's, 2026-12-30).
  describe('what they heard at another computer of theirs is none here', () => {
    const text = 'The gate is painted.'
    let there: Book
    beforeEach(() => { there = new Book(folder('bbbbbbbb')) })
    /** That computer's Chief said it [ms] before this one read it, and its lines are here now. */
    const heardThere = (ms: number, line: Partial<Written> = {}): void => {
      const at = new Date(Date.now() - ms).toISOString()
      there.write('talk', { t: at, heard: '', said: text, to: docs.id, upTo: at, words: sawOf({ at, text }).text, ...line })
      new Book(dir).take(there.after(none(), 1e6).lines, none())
    }
    it.each([['before', true], ['after', false]])('where it was told of %s this one had read it', async (_, isBefore) => {
      calls(docs, 'Paint the gate.')
      if (isBefore) { heardThere(98); line.shared() }
      await writesTo(docs, text)
      if (!isBefore) { expect(green()).toEqual([docs.id]); heardThere(98); line.shared(); await pass() }
      expect(green()).toEqual([])
      expect(line.hasHeard(docs.id, { at: new Date().toISOString(), text })).toBe(true)
      expect(line.hasHeard(docs.id, { at: new Date().toISOString(), text: 'The fence as well.' })).toBe(false)
    })
    it('nor what it asks on its screen, and what Chief told of there', async () => {
      const question = { id: 'q1', text: 'Which colour?', options: ['Blue', 'Green'] }
      reader.change(site, { state: 'asking', question, at: new Date().toISOString() })
      await pass(200)
      expect(green()).toEqual([site.id])
      heardThere(300, { to: site.id, words: sawOf({ at: '', text: question.text }).text })
      line.shared(); await pass()
      expect(green()).toEqual([])
      const { n, at } = reader.write(docs, 'agent', 'Blue, or red?')
      open = [{ id: 'd1-aaa', agent: docs.id, message: n, t: at, saw: sawOf({ at: new Date(Date.now() - 98).toISOString(), text: 'Blue, or red?' }), options: ['Blue', 'Red'], spoken: 'Blue, or red?' } as Decision]
      line.look(); await pass()
      expect(green()).toEqual([docs.id])
      heardThere(0, { to: undefined, upTo: undefined, words: undefined, table: 'd1-aaa' })
      line.shared(); await pass()
      expect(green()).toEqual([])
    })
    it('and what it writes later is, also in the same words', async () => {
      calls(docs, 'Paint the gate.')
      await writesTo(docs, text)
      heardThere(98); line.shared()
      await pass(3 * 60_000)
      await writesTo(docs, text)
      expect(green()).toEqual([docs.id])
    })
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
  it('one at work is read anew for a minute after their words to it: its answer stands there before its turn is over', async () => {
    await press(site)
    await says(site, 'How is the lamp?')
    const read = vi.spyOn(reader, 'read')
    reader.write(site, 'person', 'How is the lamp?', { state: 'working' })
    await pass(59_000)
    const all = read.mock.calls.filter(([id]) => id === site.id).length
    expect(all).toBeGreaterThan(30)
    await pass(60_000)
    expect(read.mock.calls.filter(([id]) => id === site.id).length - all).toBeLessThan(3)
  })
  it('what tells them nothing is none, by its words or by the model\'s', async () => {
    writes = () => '-'
    calls(docs, 'Paint it.')
    await writesTo(docs, 'Let me look at the door first.')
    calls(site, 'Paint it.')
    await writesTo(site, `I began.\n\n- one\n${'More of it. '.repeat(40)}`)
    await pass(50)
    expect(green()).toEqual([])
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
  // Its light thinks about what they say next, so what became of that is the answer to it.
  devices.taking = async () => ({ ok: false, reason: 'It is not running.' })
  await take({ heard: { id: 'n3', text: 'And lock it.' } })
  expect(last()).toMatchObject({ text: "Site: That did not reach me. I'm offline.", answers: 'n3' })
  await pass(5_000)
  expect(devices.clips).toHaveLength(3)
  await take({ over: 'silence' })
  expect(line.takes({ heard: { id: 'n4', text: 'what is new?' } })).toBe(false)
})

describe('an agent outside Harness, which runs in another app and is never read here', () => {
  const app = 'a-thread-elsewhere', there = "I'm in another app, and I answer there."
  const tells = async (text: string): Promise<void> => { await take({ heard: { id: `v${++notes}`, text, to: app } }) }
  it('has their words, and says once where it answers: at once on its open line, and else its key is green for it', async () => {
    await take({ touch: 'talk', to: app })
    await tells('How is the poem?')
    expect(devices.sends).toEqual([{ agentId: app, text: 'How is the poem?' }])
    expect(last()).toMatchObject({ to: app, text: there })
    await heard()
    for (const words of ['Make it shorter.', 'Shorter still.']) { await take({ touch: 'talk', to: app }); await tells(words); await take({ over: 'tap' }) }
    expect([devices.sends.length, devices.clips.length, green()]).toEqual([3, 1, []])
  })
  it('and its key is green for that where the line was over before', async () => {
    await take({ touch: 'talk', to: app }); await take({ over: 'tap' }); await tells('How is the poem?')
    expect([devices.clips, green()]).toEqual([[], [app]])
    await take({ touch: 'next', to: app })
    expect(last()).toMatchObject({ to: app, text: there })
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
  // The talk's model is one of others (brain/outward.ts).
  it('is made by the model from its words: none of its code goes there', async () => {
    calls(site, 'Does the counter work?')
    await writesTo(site, 'The counter works now.\n\n```ts\nexport const total = (all: string[]) => all.length\n```\n\nIt has two parts:\n\n- the number\n- the bar\n\nShall I put it on the front page too?')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/The counter works now\.[^]*- the bar[^]*Shall I put it on the front page too\?/)
    expect(asked[0]).not.toMatch(/total|left out/)
  })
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
