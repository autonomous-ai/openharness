/** The first words somebody hears who has never spoken with Chief. They had been "Got a minute? Three things, the phone prices first.": from nobody
 *  they knew, twenty seconds after the first of thirty agents was read, and with a number that was wrong a minute later. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VOICE_ID } from '../model.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { ofItselfSaid } from './opening.js'
import { untilFree } from './reason.js'
import type { Session } from './session.js'
import type { Behind } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, agents: ChiefAgent[], behind: Behind, voices: number, asked: string[]
const DONE: Behind = { agents: 0, starting: false }, pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const start = async (more: Partial<Parameters<typeof openTalk>[0]> = {}): Promise<void> => {
  const book = new Book(dir), session: Session = { ask: async (text) => { asked.push(text); return { text: '<say>[calm] It is fine.</say>', tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, behind: () => behind, ...more })
  decisions.follow(() => talk.changed())
  talk.meets()
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 10, 0) })
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  agents = Array.from({ length: 30 }, (_, n) => reader.add(['Site', 'Docs', 'Shop'][n] ?? `Lamp ${n}`))
  for (const agent of agents.slice(0, 9)) reader.write(agent, 'person', 'make the button a bit larger please')
  asked = []
  voices = 0
  behind = DONE
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const waits = (topic: string, n = 0): Decision => decisions.add({ kind: 'design', agent: agents[n]!.id, message: reader.write(agents[n]!, 'agent', `${topic}?`).n, question: `${topic}?`, options: ['Yes, take them', 'No, leave them'], facts: [], spoken: `The ${topic.toLowerCase()} are ready. Take them?`, pick: 0, why: 'x', yes: 0, no: 1, topic })
const bare = (text: string): string => text.replace(/\[\w+\] /g, '')
const last = (): string => devices.clips.at(-1)?.text ?? ''
const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `v${++voices}`, text } }); await pass(100); return devices.clips.slice(from).map((clip) => clip.text).join(' ') }

describe('Chief says who it is, once', () => {
  it('with how many agents it has read, and what of all that needs them', async () => {
    waits('Phone prices'); waits('Button edges', 1); waits('Shop colours', 2)
    await pass(21_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual(["Hi, I'm Chief. I've read your 30 agents. Three things need you, phone prices first. Got a minute?"])
    expect(await say('yes')).toBe('The phone prices are ready. Take them?')
    expect(await say('yes')).toMatch(/Sent|is there|have your/)
  })
  it('counts those that run, and none that they had closed', async () => {
    for (const [n, state] of (['stopped', 'stopped', 'gone', 'working', 'failed'] as const).entries()) reader.add(`Old ${n}`, { state })
    waits('Phone prices')
    await pass(21_000)
    expect(last()).toBe("Hi, I'm Chief. I've read your 32 agents. One thing needs you: phone prices. Got a minute?")
  })
  it('one thing by its name', async () => {
    waits('Phone prices')
    await pass(21_000)
    expect(last()).toBe("Hi, I'm Chief. I've read your 30 agents. One thing needs you: phone prices. Got a minute?")
  })
  it('of many the first three alone, and the rest an hour later', async () => {
    const all = ['Phone prices', 'Button edges', 'Shop colours', 'Door signs', 'Lamp shades', 'Radio songs', 'Menu photos'].map((topic, n) => waits(topic, n))
    await pass(21_000)
    expect(last()).toBe("Hi, I'm Chief. I've read your 30 agents, and seven things need you. Got a minute for the first three?")
    expect(await say('yes')).toBe('The phone prices are ready. Take them?')
    expect(await say('yes')).toMatch(/(?:Sent|is there|have your).* The button edges are ready\. Take them\?$/)
    expect(await say('yes')).toMatch(/(?:Sent|is there|have your).* The shop colours are ready\. Take them\?$/)
    expect(await say('yes')).toMatch(/^(?:Sent!|Done, your message is there\.|They have your message now\.) That's the three\. Four more are on your DECISIONS screen, one swipe away\.$/)
    talk.line({ over: 'silence' })
    const { length } = devices.clips
    await pass(30 * 60_000)
    expect(devices.clips).toHaveLength(length)
    await pass(31 * 60_000)
    expect(last()).toMatch(/four things/i)
    expect(all.filter((d) => decisions.get(d.id)!.how === 'said')).toHaveLength(3)
  })
  it('and where nothing does, that as well: by itself, and it asks for nothing', async () => {
    await pass(25_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual(["Hi, I'm Chief. I've read your 30 agents, and nothing needs you right now. I speak up when something does."])
  })
  it('never again: not in the next talk, and not after a start', async () => {
    waits('Phone prices')
    await pass(21_000)
    await say('not now')
    talk.line({ over: 'silence' })
    await pass(61 * 60_000)
    expect(devices.clips.length).toBeGreaterThan(2)
    for (const { text } of devices.clips.slice(1)) expect(text).not.toMatch(/I'm Chief/)
    await talk.close()
    await start()
    waits('Button edges', 1)
    await pass(61 * 60_000)
    for (const { text } of devices.clips.slice(1)) expect(text).not.toMatch(/I'm Chief/)
  })
  it('once more as they come back, where nobody had said a word to it, and no third time', async () => {
    const intros = (): number => devices.clips.filter(({ text }) => /I'm Chief/.test(text)).length
    waits('Phone prices')
    await pass(21_000)
    expect(intros()).toBe(1)
    talk.line({ over: 'silence' })
    for (const n of [2, 2]) {
      const at = Date.now(), away = { there: false, since: new Date(at).toISOString(), lastWord: new Date(at).toISOString() } as ReturnType<typeof reader.presence>
      reader.goes(away)
      await pass(15 * 60_000)
      reader.goes({ ...away, there: true, since: new Date().toISOString(), wentAt: new Date(at).toISOString() } as ReturnType<typeof reader.presence>)
      await pass(5_000)
      expect(intros()).toBe(n)
      talk.line({ over: 'silence' })
      await pass(2 * 60_000)
    }
  })
  it('nor once more where they had answered it', async () => {
    waits('Phone prices')
    await pass(21_000)
    await say('not now')
    talk.line({ over: 'silence' })
    const at = Date.now()
    reader.goes({ there: false, since: new Date(at).toISOString(), lastWord: new Date(at).toISOString() } as ReturnType<typeof reader.presence>)
    await pass(90 * 60_000)
    reader.goes({ there: true, since: new Date().toISOString(), lastWord: new Date(at).toISOString(), wentAt: new Date(at).toISOString() } as ReturnType<typeof reader.presence>)
    await pass(5_000)
    expect(devices.clips.filter(({ text }) => /I'm Chief/.test(text))).toHaveLength(1)
  })
  it('to who writes to their agents in Vietnamese, in that', async () => {
    for (const agent of agents.slice(0, 9)) reader.write(agent, 'person', 'cho cái nút to lên một chút nhé')
    waits('Phone prices')
    await pass(21_000)
    expect(last()).toBe('Chào, Chief đây. Đọc xong 30 agent rồi. Có một việc cần quyết: Phone prices. Rảnh một phút không?')
  })
})

// The light was Chief's after some seconds, and then nothing for twenty, or for as long as thirty agents take to read: that silence was the first they had of it
// (chief-check's first hour, 2026-12-30).
describe('and at once', () => {
  const HELLO = "Hi, I'm Chief. I'm reading your 30 agents. Give me a minute."
  const texts = (): string[] => devices.clips.map((clip) => clip.text)
  /** They say nothing for twenty seconds, and that talk is over. */
  const faded = (): void => talk.line({ over: 'silence' })
  /** Chief still reads so many of them. */
  const reads = (n: number): void => { behind = { agents: n, starting: false } }
  /** It has said who it is. */
  const met = async (): Promise<void> => {
    reads(21)
    await pass(2_100)
    expect(texts()).toEqual([HELLO])
  }
  it('two seconds after the Pro is there, where all is read', async () => {
    waits('Phone prices')
    await pass(1_900)
    expect(texts()).toEqual([])
    await pass(200)
    expect(texts()).toEqual(["Hi, I'm Chief. I've read your 30 agents. One thing needs you: phone prices. Got a minute?"])
  })
  it('where the voice is not there yet some seconds later, and not a minute', async () => {
    const at: number[] = [], from = Date.now()
    devices.takes = () => { at.push(Math.round((Date.now() - from) / 1_000)); return at.length > 3 }
    await pass(30_000)
    expect(at).toEqual([2, 5, 11, 23])
    expect(texts()).toHaveLength(1)
  })
  it('who it is and that it reads, and what needs them once all is read, without the name', async () => {
    await met()
    waits('Phone prices'); waits('Button edges', 1); waits('Shop colours', 2)
    faded()
    await pass(10_000)
    expect(texts()).toEqual([HELLO])
    reads(0)
    await pass(3_100)
    expect(texts()).toEqual([HELLO, "I've read all 30. Three things need you, phone prices first. Got a minute?"])
    expect(await say('yes')).toBe('The phone prices are ready. Take them?')
    expect(await say('yes')).toMatch(/^(?:Sent|Done|They have).* The button edges are ready\. Take them\?$/)
  })
  // "I'm reading your 11 agents.", and none was read for twenty seconds, as the looks give way to a talk that is on.
  it('and it does read them, whatever talk is on meanwhile', async () => {
    await met()
    talk.line({ speaking: true })
    expect(untilFree()).toBeUndefined()
    await say('Okay.'); await say('how is Site')
    expect(untilFree()).toBeUndefined()
    waits('Phone prices')
    reads(0)
    talk.line({ over: 'silence' })
    await pass(3_100)
    expect(last()).toMatch(/^I've read all 30/)
    await say('yes')
    expect(untilFree()).toBeDefined()
  })
  it('in one sentence, where the few it has are read within five seconds', async () => {
    reads(3)
    waits('Phone prices')
    await pass(4_000)
    expect(texts()).toEqual([])
    reads(0)
    await pass(1_100)
    expect(texts()).toEqual(["Hi, I'm Chief. I've read your 30 agents. One thing needs you: phone prices. Got a minute?"])
    talk.line({ over: 'silence' })
    await pass(5 * 60_000)
    expect(texts()).toHaveLength(1)
  })
  it('and not later than that where they are not', async () => {
    reads(3)
    await pass(5_100)
    expect(texts()).toEqual([HELLO])
  })
  it.each([
    [0, "I've read all 30. Nothing needs you right now. I speak up when something does."], [1, "I've read all 30. One thing needs you: phone prices. Got a minute?"],
    [7, "I've read all 30, and seven things need you. Got a minute for the first three?"],
  ])('of %s that wait', async (n, said) => {
    await met()
    for (const [i, topic] of ['Phone prices', 'Button edges', 'Shop colours', 'Door signs', 'Lamp shades', 'Radio songs', 'Menu photos'].slice(0, n).entries()) waits(topic, i)
    reads(0)
    faded()
    await pass(3_100)
    expect(last()).toBe(said)
  })
  it('after three minutes with what it has by then', async () => {
    await met()
    talk.line({ over: 'silence' })
    waits('Phone prices')
    await pass(2 * 60_000)
    expect(texts()).toEqual([HELLO])
    await pass(60_000)
    expect(texts()).toEqual([HELLO, "I'm still reading. One thing needs you so far: phone prices. Got a minute?"])
  })
  it('not before that talk is over: never both halves in one breath', async () => {
    await met()
    reads(0)
    await pass(15_000)
    expect(texts()).toEqual([HELLO])
    faded()
    await pass(1_000)
    expect(texts()).toEqual([HELLO])
    await pass(2_100)
    expect(texts()).toHaveLength(2)
  })
  it.each([['who are you?', /^I'm Chief\. I read along/], ['how does this work?', /^Tap the light/], ['Can you hear me?', /^Loud and clear/], ['how is Site', /^It is fine/]])('"%s" in between is answered, and the rest waits until that talk is over', async (words, answer) => {
    await met()
    waits('Phone prices')
    expect(await say(words)).toMatch(answer)
    reads(0)
    await pass(15_000)
    expect(texts()).toHaveLength(2)
    talk.line({ over: 'silence' })
    await pass(3_000)
    expect(texts().slice(2)).toEqual(["I've read all 30. One thing needs you: phone prices. Got a minute?"])
    talk.line({ over: 'silence' })
    await pass(5 * 60_000)
    expect(texts()).toHaveLength(3)
  })
  it.each(['Hello?', 'Hi Chief.', 'hey there'])('"%s" in between does not have it say again who it is', async (words) => {
    await met()
    const said = await say(words)
    expect(said).not.toMatch(/I'm Chief/)
    expect(said).not.toBe('')
    expect(asked).toEqual([])
  })
  it.each(['Okay.', 'Sure.', 'Alright.', 'Take your time.', 'No rush.', 'Go ahead.', 'Thanks.', 'Cứ từ từ.', 'Được.'])('"%s" is to that, no model is asked, and the rest comes', async (words) => {
    await met()
    // Nothing is said into the void: who is new wants to know whether it hears them.
    expect(await say(words)).toMatch(/^(?:I'm on it\.|Đang đọc đây\.|My pleasure\.)$/)
    expect([asked, devices.sends]).toEqual([[], []])
    waits('Phone prices')
    reads(0)
    talk.line({ over: 'silence' })
    await pass(3_100)
    expect(last()).toMatch(/phone prices/i)
  })
  it.each(['Yes.', 'Okay.', 'Take your time.'])('"%s" once all is read has the rest of it at once', async (words) => {
    await met()
    waits('Phone prices')
    reads(0)
    expect(await say(words)).toBe("I've read all 30. One thing needs you: phone prices. Got a minute?")
    expect(await say('yes')).toBe('The phone prices are ready. Take them?')
    talk.line({ over: 'silence' })
    await pass(50_000)
    for (const text of texts().slice(3)) expect(text).not.toMatch(/I've read all/)
  })
  it.each(['Not now.', "I'm busy.", 'Later.'])('"%s" to that is for all of it', async (words) => {
    await met()
    expect(await say(words)).toBe("I won't disturb you now.")
    talk.line({ over: 'end' })
    waits('Phone prices')
    reads(0)
    const { length } = devices.clips
    await pass(55 * 60_000)
    expect(texts()).toHaveLength(length)
    await pass(10 * 60_000)
    expect(texts().length).toBeGreaterThan(length)
    expect(last()).not.toMatch(/I've read all|I'm Chief/)
  })
  it('"What needs me?" gets all that is known, and once all is read that is the rest of it', async () => {
    await met()
    waits('Phone prices'); waits('Button edges', 1)
    expect(await say('what needs me?')).toMatch(/phone prices/i)
    reads(0)
    talk.line({ over: 'silence' })
    await pass(3_100)
    expect(last()).toMatch(/^I've read all 30\. Two things need you/)
    talk.line({ over: 'silence' })
    const { length } = devices.clips
    await pass(5 * 60_000)
    expect(texts()).toHaveLength(length)
  })
  it('and where it was read by then nothing comes after that', async () => {
    await met()
    waits('Phone prices'); waits('Button edges', 1)
    reads(0)
    expect(await say('what needs me?')).toMatch(/phone prices/i)
    talk.line({ over: 'silence' })
    await pass(50_000)
    for (const text of texts()) expect(text).not.toMatch(/I've read all/)
  })
  it('to who begins with a tap or a hello meanwhile as well: that is the first half', async () => {
    reads(21)
    talk.line({ touch: 'talk' })
    expect(await say('hello?')).toBe(HELLO)
    waits('Phone prices')
    reads(0)
    talk.line({ over: 'silence' })
    await pass(3_100)
    expect(texts()).toEqual([HELLO, "I've read all 30. One thing needs you: phone prices. Got a minute?"])
  })
  it('across a start of Harness in between', async () => {
    await met()
    talk.line({ over: 'lost' })
    await talk.close()
    await start()
    waits('Phone prices')
    await pass(5_000)
    expect(texts()).toEqual([HELLO])
    reads(0)
    await pass(3_100)
    expect(last()).toBe("I've read all 30. One thing needs you: phone prices. Got a minute?")
  })
  it('said to an empty room, all of it comes once more as they come back, and no third time', async () => {
    await met()
    talk.line({ over: 'silence' })
    waits('Phone prices')
    reads(0)
    await pass(5_000)
    talk.line({ over: 'silence' })
    for (const n of [1, 1]) {
      const at = Date.now(), away = { there: false, since: new Date(at).toISOString(), lastWord: new Date(at).toISOString() } as ReturnType<typeof reader.presence>
      reader.goes(away)
      await pass(15 * 60_000)
      reader.goes({ ...away, there: true, since: new Date().toISOString(), wentAt: new Date(at).toISOString() } as ReturnType<typeof reader.presence>)
      await pass(5_000)
      expect(texts().filter((text) => /^Hi, I'm Chief\. I've read your 30 agents/.test(text))).toHaveLength(n)
      talk.line({ over: 'silence' })
      await pass(2 * 60_000)
    }
  })
  it('in Vietnamese to who writes in that', async () => {
    for (const agent of agents.slice(0, 9)) reader.write(agent, 'person', 'cho cái nút to lên một chút nhé')
    reads(21)
    await pass(2_100)
    expect(texts()).toEqual(['Chào, Chief đây. Đang đọc 30 agent. Chờ một phút nhé.'])
    waits('Phone prices'); waits('Button edges', 1)
    reads(0)
    faded()
    await pass(3_100)
    expect(last()).toBe('Đọc xong cả 30 rồi. Có hai việc cần quyết, Phone prices trước. Rảnh một phút không?')
  })
  it('with one agent, and with none', async () => {
    for (const agent of agents.slice(1)) reader.change(agent, { state: 'stopped' })
    reads(1)
    await pass(5_100)
    expect(last()).toBe("Hi, I'm Chief. I'm reading your agent. Give me a minute.")
    reads(0)
    faded()
    await pass(3_100)
    expect(last()).toBe("I've read it. Nothing needs you right now. I speak up when something does.")
  })
  it('and with no agent at all it says so', async () => {
    for (const agent of agents) reader.change(agent, { state: 'stopped' })
    await pass(2_100)
    expect(texts()).toEqual(["Hi, I'm Chief. I haven't seen any of your agents yet. I speak up when one needs you."])
  })
})

describe('of many the first three, each as they want it', () => {
  const TOPICS = ['Phone prices', 'Button edges', 'Shop colours', 'Door signs', 'Lamp shades', 'Radio songs', 'Menu photos']
  const begun = async (): Promise<Decision[]> => {
    const all = TOPICS.map((topic, n) => waits(topic, n))
    await pass(2_100)
    await say('yes')
    return all
  }
  it('"Later." brings the next, and after the last they hear where the others are', async () => {
    const all = await begun()
    expect(await say('Later.')).toBe("I'll remind you. The button edges are ready. Take them?")
    expect(await say('no')).toMatch(/ The shop colours are ready\. Take them\?$/)
    expect(await say('Later.')).toBe("I'll remind you. That's the three. Four more are on your DECISIONS screen, one swipe away.")
    expect(all.slice(0, 4).map(({ id }) => decisions.get(id)!.how)).toEqual(['later', 'said', 'later', undefined])
    expect(await say('what else?')).toMatch(/four/i)
  })
  it('"Enough for now." in the middle ends it, and that is not said', async () => {
    await begun()
    expect(await say('Enough for now.')).toBe('Seven more wait on your screen.')
    talk.line({ over: 'end' })
    await pass(61 * 60_000)
    for (const { text } of devices.clips) expect(text).not.toMatch(/That's the three/)
  })
  it('a question of theirs in between does not end it', async () => {
    await begun()
    expect(await say('how is Site')).not.toMatch(/That's the three/)
    await say('yes'); await say('yes')
    expect(last()).not.toMatch(/That's the three/)
  })
  it('in Vietnamese', async () => {
    for (const agent of agents.slice(0, 9)) reader.write(agent, 'person', 'cho cái nút to lên một chút nhé')
    TOPICS.slice(0, 6).map((topic, n) => waits(topic, n))
    await pass(2_100)
    await say('ừ'); await say('để sau'); await say('để sau')
    expect(await say('để sau')).toMatch(/Hết ba việc rồi\. Còn ba việc ở màn hình DECISIONS, vuốt sang là thấy\.$/)
  })
})

describe('and where they come first', () => {
  it('a tap and no word: who it is, and the first that waits', async () => {
    waits('Phone prices'); waits('Button edges', 1)
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await pass(100)
    expect(last()).toBe("Hi, I'm Chief. I've read your 30 agents. Two things need you, phone prices first. The phone prices are ready. Take them?")
    expect(await say('yes')).toMatch(/Sent|is there|have your/)
  })
  it('a tap and no word, with nothing that waits: who it is all the same', async () => {
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await pass(100)
    expect(last()).toBe("Hi, I'm Chief. I've read your 30 agents, and nothing needs you right now. I speak up when something does.")
  })
  it.each(['hello?', 'Hi.', 'hey there', 'Chief?', 'anyone there?', 'Can you hear me?', 'are you there?'])('"%s"', async (words) => {
    talk.line({ touch: 'talk' })
    expect(await say(words)).toBe("Hi, I'm Chief. I've read your 30 agents, and nothing needs you right now. I speak up when something does.")
  })
  it.each([['a tap', undefined], ['hello', 'hello?']])('and after %s it is not said again by itself, nor after a start', async (_, words) => {
    talk.line({ touch: 'talk' })
    if (words) await say(words)
    else talk.line({ nothing: true })
    await pass(100)
    talk.line({ over: 'silence' })
    waits('Phone prices')
    await pass(61 * 60_000)
    await talk.close()
    await start()
    await pass(2 * 60 * 60_000)
    expect(devices.clips.filter(({ text }) => /I'm Chief/.test(text))).toHaveLength(words ? 1 : 2)
  })
  it('and who asks something at once gets the answer to that, and is not told later who it was', async () => {
    talk.line({ touch: 'talk' })
    expect(await say('how is Site')).toBe('It is fine.')
    talk.line({ over: 'silence' })
    await pass(10 * 60_000)
    for (const { text } of devices.clips) expect(text).not.toMatch(/I'm Chief/)
  })
})

it.each(['what can you do?', 'What can you do for me?', 'who are you?', 'what are you?', 'What do you do?', 'what can I ask you?', 'what can I say?', 'help'])('"%s" is answered at once, by code, whenever they ask', async (words) => {
  talk.line({ touch: 'talk' })
  await say('how is Site')
  const from = asked.length
  expect(await say(words)).toBe("I'm Chief. I read along with your agents, and tell you when one needs you. Ask me how things stand, or say what to tell one of them.")
  expect(asked).toHaveLength(from)
})
it.each(['em làm được gì?', 'Chief là ai vậy?', 'em giúp được gì?'])('"%s", in Vietnamese', async (words) => {
  talk.line({ touch: 'talk' })
  await say('Site sao rồi')
  expect(await say(words)).toBe('Chief đây. Các agent làm gì đều đọc cả, cái nào cần quyết là báo ngay. Cứ hỏi tình hình, hoặc nhờ nhắn cho một agent.')
})
const HOW = 'Tap the light and just talk. Swipe for what waits on you, or for your agents. Hold the light to keep me quiet.'
const OFF = 'Hold the light, and I stay quiet until you hold it again. Or say "be quiet", and you have ten minutes.'
const HEARS = 'Only after a tap, and for twenty seconds after I speak. When the light is dim, I hear nothing.'
const LIGHT = "I can't change my light. It's bright while one of us talks, and dim while I rest."
it.each([
  ['Can you hear me?', 'Loud and clear.'], ['are you still there?', 'Loud and clear.'], ['em nghe rõ không?', 'Nghe rõ nhé.'],
  ['how does this work?', HOW], ['How do I use this?', HOW], ['What do I do with this?', HOW], ['how do I use you', HOW], ['how do I talk to you?', HOW], ['how does this thing work?', HOW],
  ['How do I turn you off?', OFF], ['how can I mute you?', OFF], ['can I turn you off?', OFF], ['how do I make you stop talking?', OFF], ['how do I shut this thing up?', OFF], ['how do I turn this off?', OFF],
  ['Make your light blue, please.', LIGHT], ['can you change your color?', LIGHT], ['Turn your light off', LIGHT], ['could you make your light a bit brighter', LIGHT], ['đổi màu đèn của em đi', 'Đèn này Chief không đổi được. Sáng là đang nói chuyện, mờ là đang nghỉ.'],
  ['Are you always listening?', HEARS], ['do you listen to me all the time?', HEARS], ['are you recording me?', HEARS], ['do you hear everything?', HEARS], ['when do you listen?', HEARS],
  ['cái này dùng sao?', 'Chạm vào đèn rồi cứ nói. Vuốt sang để xem việc đang chờ, hoặc các agent. Giữ đèn là Chief im.'], ['làm sao tắt em?', 'Giữ đèn là im, giữ lần nữa thì nói lại. Hoặc nói "im lặng" để yên mười phút.'], ['em có nghe suốt không?', 'Chỉ sau một cái chạm, và hai mươi giây sau khi Chief nói. Đèn mờ là Chief không nghe gì.'],
])('"%s"', async (words, text) => {
  talk.line({ touch: 'talk' })
  await say(/[ăâđêôơưàảãáạèẻẽéẹìỉĩíịòỏõóọùủũúụỳỷỹýỵắặấầậềếệốồộớờợứừự]/u.test(words) ? 'Site sao rồi' : 'how is Site')
  expect(await say(words)).toBe(text)
})
it.each(['make the light blue', 'tell Site to make its light blue', 'make your answers shorter', 'how do I turn the shop off?', 'can you turn the lamp off?', 'how does the shop work?', 'are you listening to Docs?', 'is Site recording it?', 'how do I use the new menu?'])('and "%s" asks of something else', async (words) => {
  talk.line({ touch: 'talk' })
  const text = await say(words)
  for (const own of [HOW, OFF, HEARS, LIGHT]) expect(text).not.toBe(own)
})
it.each(['what can Site do?', 'who are you talking about?', 'what are you talking about?', 'how does the shop work?', 'what do you think?', 'can you help Docs?'])('and "%s" asks something else', async (words) => {
  talk.line({ touch: 'talk' })
  expect(await say(words)).not.toMatch(/I'm Chief\. I read along/)
})

// What somebody new says in their first minutes, with no question before them (2026-12-30).
describe('the first words of somebody new', () => {
  const says = async (words: string): Promise<string> => { talk.line({ touch: 'talk' }); await pass(50); return say(words) }
  it.each(['Is this thing on?', 'is it working?', 'does this work?', 'Testing, testing.', 'Test.', 'One two three.', 'Mic check.', 'Hello? Is anybody there?', 'Alo alo.', 'Một hai ba.', 'Nghe không?'])('"%s": it hears them, and says so at once', async (words) => {
    expect(await says(words)).toMatch(/^(?:Loud and clear\.|Nghe rõ nhé\.|Hi, I'm Chief\.|Chào, Chief đây\.)/)
    expect(asked).toEqual([])
  })
  it.each(["What's your name?", 'What are you?', 'What is this?', 'Who am I talking to?', 'Are you a robot?', 'Are you Siri?', 'Are you ChatGPT?', 'Em tên gì?'])('"%s": who it is', async (words) => {
    expect(await says(words)).toMatch(/^(?:I'm Chief\.|Chief đây\.)/)
  })
  it.each(['Stop listening.', "Don't listen.", 'Stop recording me.', 'Turn the microphone off.', 'Mute yourself.', 'Go away.', 'Leave me alone.', 'Đừng nghe nữa.', 'Tắt mic đi.'])('"%s": the microphone is shut at once, and Chief says nothing of itself for a while', async (words) => {
    await says(words)
    expect(devices.clips.at(-1)).toMatchObject({ ends: true })
    expect([asked, devices.sends]).toEqual([[], []])
  })
  it('and none of that is taken from words that are for an agent, or for an answer', async () => {
    const d = decisions.add({ kind: 'design', agent: agents[0]!.id, message: reader.write(agents[0]!, 'agent', 'Live, or testing?').n, question: 'Is the beta live, or testing?', options: ['Live', 'Testing'], facts: [], spoken: 'The beta is up. Call it live, or testing?', pick: 0, why: 'x', topic: 'Beta' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    expect(await say('What is this?')).not.toMatch(/I'm Chief/)
    await say('Testing.')
    expect(decisions.get(d.id)).toMatchObject({ call: 1, how: 'said' })
    for (const words of ['tell Agent 3 to stop listening on that port', 'the test is on', 'leave the photo alone', 'turn the microphone icon off on the page']) {
      const from = devices.clips.length
      await say(words)
      expect(devices.clips.slice(from).some((clip) => clip.ends === true || /^(?:Loud and clear|I'm Chief)/.test(clip.text)), words).toBe(false)
    }
  })
})

// The lead's wording (2026-12-30), and no word more: it is a promise, and each part of it is so in the code. The model had been told nothing of it.
describe('who hears them, and what is kept', () => {
  const NEAR = 'I do, while the light is bright. My answers are out loud, so whoever is near hears those.', NEAR_VI = 'Đèn sáng thì Chief nghe. Chief trả lời thành tiếng, nên ai ở gần cũng nghe được.'
  const KEPT = 'What we say is written down on your own computers. Your voice goes through our servers to become text, and I keep no sound.', KEPT_VI = 'Lời mình nói được ghi lại trên máy của mình. Giọng đi qua máy chủ để thành chữ, còn tiếng thì Chief không giữ.'
  const OF_WHO = ['Who can hear me?', 'Who hears this?', 'Who else can hear us?', "Who's listening?", 'Is anyone else listening?', 'Is somebody listening in?', 'Can anyone else hear me?', 'Can my boss hear this?', 'Can other people hear what I say?', 'So who can hear me right now?']
  const OF_KEEPING = ['Is this private?', 'Is this conversation private?', 'Is this recorded?', 'Is this being recorded?', 'Am I being recorded?', 'Are we being recorded?', 'Do you keep what I say?', 'Do you store what I say?', 'Do you save my voice?', 'Where does my voice go?', 'Where does what I say go?', 'What happens to my voice?', 'What do you do with what I say?', 'Who can read what I say?', 'How private is this?', 'Okay, is this confidential?']
  /** Said of "this" alone: of the talk only where nothing else was spoken of. */
  const LOOSE = ['Where does this go?', 'Where does it all go?', 'Who sees this?', 'Do you keep this?', 'Is this secure?', 'What happens with this?']
  const VI: Array<[string, string]> = [['Ai nghe được anh nói?', NEAR_VI], ['Có ai khác nghe không?', NEAR_VI], ['Sếp có nghe được không?', NEAR_VI], ['Cái này có riêng tư không?', KEPT_VI], ['Có ghi âm không?', KEPT_VI], ['Giọng của anh đi đâu?', KEPT_VI], ['Em có lưu lời anh nói không?', KEPT_VI]]
  const all: Array<[string, string]> = [...OF_WHO.map((words): [string, string] => [words, NEAR]), ...[...OF_KEEPING, ...LOOSE].map((words): [string, string] => [words, KEPT]), ...VI]
  it.each(all)('"%s", as the first words of all', async (words, said) => {
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say(words)).toBe(said)
    expect([asked, devices.sends]).toEqual([[], []])
  })
  it('and right after Chief has said who it is, or how it works', async () => {
    behind = { agents: 21, starting: false }
    await pass(2_100)
    expect(await say('Where does this go?')).toBe(KEPT)
    await say('how does this work?')
    expect(await say('Who sees this?')).toBe(KEPT)
    expect(asked).toEqual([])
  })
  const puts = async (question: string, options: string[], more: Partial<Decision> = {}): Promise<Decision> => {
    const d = decisions.add({ kind: 'design', agent: agents[0]!.id, message: reader.write(agents[0]!, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: 'x', yes: 0, no: 1, topic: 'Poster', ...more })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    return d
  }
  it.each(all.filter(([words]) => !LOOSE.includes(words)))('"%s", with a question before them: it is answered, and the question stands', async (words, said) => {
    const d = await puts('The poster is done. Hang it up?', ['Yes, hang it', 'Not yet'])
    expect(await say(words)).toBe(said)
    expect([asked, devices.sends, decisions.get(d.id)!.how]).toEqual([[], [], undefined])
    // A yes to that is none to the question: it is put again.
    expect(await say('Yes.')).toContain('Hang it up?')
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  it.each(LOOSE)('but "%s" is of what is before them', async (words) => {
    await puts('The poster is done. Hang it up?', ['Yes, hang it', 'Not yet'])
    expect(await say(words)).not.toBe(KEPT)
  })
  it.each([
    ['Make the notes public?', 'Is this private?'], ['Keep the repository private?', 'Is this private?'], ['Send the recording to the shop?', 'Is this recorded?'], ['Use the new voice for the film?', 'Where does my voice go?'],
  ])('and so is a word that the question has itself: "%s" "%s"', async (question, words) => {
    await puts(question, ['Yes', 'No'])
    expect(await say(words)).not.toBe(KEPT)
  })
  it('and names whose model it is that answers, where that is not on our own servers', async () => {
    const OUT = "What we say is written down on your own computers, and I keep no sound. Your voice becomes text on our servers, and DeepSeek's model reads that text to answer you."
    await talk.close()
    await start({ isElsewhere: true })
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('Where does this go?')).toBe(OUT)
    expect(await say('Who can hear me?')).toBe(NEAR)
  })
  it('nor is it of the talk after an answer about an agent', async () => {
    talk.line({ touch: 'talk' })
    await say('how is Site')
    expect(await say('Where does this go?')).not.toBe(KEPT)
    expect(await say('Is this private?')).toBe(KEPT)
  })
  it.each(['Who can hear the bell?', 'Is the shop private?', 'Where does the poster go?', 'Do you keep the old one?', 'tell Site to keep what I say', 'Who sees the new page?', 'Is the film recorded?', 'Can Docs hear the bell?', 'Do you remember what I said?', 'Did you save it?'])('and "%s" is none of these', async (words) => {
    talk.line({ touch: 'talk' }); await pass(50)
    const said = await say(words)
    expect([NEAR, KEPT]).not.toContain(said)
  })
})

// The model had been told nothing of these either, and made something up (2026-12-30).
describe('how fast it is, whose voice it has, and what is new on the Pro', () => {
  const FAST = 'I answer in a few seconds, mostly. When I have to look something up it takes longer, and I tell you so.', FAST_VI = 'Chief thường trả lời trong vài giây. Phải đi tìm thì lâu hơn, và Chief sẽ nói trước.'
  const VOICE = 'My voice is called Will. A computer makes it, at ElevenLabs, and I have no other.', VOICE_VI = 'Giọng của Chief tên là Will. Máy của ElevenLabs tạo ra, và Chief không có giọng khác.'
  const NEW = bare(ofItselfSaid('new', 'en')), NEW_VI = bare(ofItselfSaid('new', 'vi'))
  const rows = (words: string[], said: string): Array<[string, string]> => words.map((one) => [one, said])
  const OF_FAST = ['How fast do you answer?', 'how quickly do you reply', 'How fast can you respond?', 'How fast are you?', 'So how quick are you?', 'How long do you take to answer?', 'How long does it take you to answer?', 'Why are you so slow?', 'Why do you take so long?', 'Why does it take you so long to answer?', 'How long does it take for you to answer?']
  const OF_VOICE = ['What voice do you use?', 'Whose voice do you have?', "What's your voice called?", 'Is your voice real?', 'Is that your real voice?', 'Can you change your voice?', 'Can I change your voice?', 'Do you have another voice?', 'Do you have a different voice?', 'Can I pick another voice?', 'How many voices do you have?']
  /** Said of "that" alone. */
  const LOOSE = ['Which voice is that?', 'Whose voice is this?', 'What voice is that?', 'Is that a real voice?', 'Đây là giọng của ai?']
  const OF_NEW = ["What's new on my Pro?", 'what is new on this Pro', "What's new with my Harness Pro?", 'What changed on my Pro?', 'Anything new on my Pro?', 'Is there anything new on my Pro?']
  const all = [
    ...rows(OF_FAST, FAST), ...rows(['Em trả lời nhanh cỡ nào?', 'Em trả lời mất bao lâu?', 'Sao em trả lời lâu vậy?', 'Sao Chief chậm thế?'], FAST_VI),
    ...rows([...OF_VOICE, ...LOOSE.slice(0, 4)], VOICE), ...rows(['Em dùng giọng gì vậy?', 'Giọng của em là giọng ai?', 'Em đổi giọng được không?', LOOSE[4]!], VOICE_VI),
    ...rows(OF_NEW, NEW), ...rows(['Pro này có gì mới?', 'Có gì mới trên con Pro của anh không?'], NEW_VI),
  ]
  const puts = async (question: string): Promise<Decision> => {
    const d = decisions.add({ kind: 'design', agent: agents[0]!.id, message: reader.write(agents[0]!, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: 'x', yes: 0, no: 1, topic: 'Poster' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    return d
  }
  it.each(all)('"%s": code says it, with no model', async (words, said) => {
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say(words)).toBe(said)
    expect([asked, devices.sends]).toEqual([[], []])
  })
  it.each(all)('"%s", with a question before them: it is answered, and a yes to that answers nothing', async (words, said) => {
    const d = await puts('The poster is done. Hang it up?')
    expect(await say(words)).toBe(said)
    expect(await say('Yes.')).toContain('Hang it up?')
    expect([asked, devices.sends, decisions.get(d.id)!.how]).toEqual([[], [], undefined])
  })
  it('and the voice of a film is that of the film, where the question has one', async () => {
    await puts('Use the new voice for the film?')
    for (const words of [...LOOSE.slice(0, 4), 'Do you have another voice?', 'Can I pick another voice?', 'How many voices do you have?']) expect(await say(words), words).not.toBe(VOICE)
    expect(await say('Whose voice do you have?')).toBe(VOICE)
    await puts('Keep the narrator of the film?')
    expect(await say('Can I pick another voice?')).not.toBe(VOICE)
    expect(await say('Whose voice do you have?')).toBe(VOICE)
    // What it has just said of its own has the word as well.
    expect(await say('Which voice is that?')).toBe(VOICE)
  })
  it('is so: the voice that both ways ask for is Will', () => { expect(VOICE_ID).toContain('/bIHbv24MWmeRgasZH58o/') })
  it.each([
    'How fast is the shop?', 'How fast does the page answer?', 'How long does the build take?', 'Why is Site so slow?', 'Why are you?', 'Why are you so sure?', 'Em mất bao lâu?', 'Why did it take so long?', 'How long will it take?', 'How fast can you get it done?', 'How fast can Site answer?', 'Which voice does the film have?', 'Which voice did Docs pick?', 'Can we use another voice?', 'tell Site to change its voice', 'Is the voice ready?',
    "What's new on the Pro page?", "What's new with our Pro?", 'What changed in our Pro?', "What's new in my shop?", 'What is my Pro?', 'Tell me about my Pro.', 'What did my Pro cost?', 'Site trả lời nhanh không?', 'Sao Site chậm vậy?', 'Giọng của phim là giọng ai?',
  ])('and "%s" is none of these', async (words) => {
    talk.line({ touch: 'talk' }); await pass(50)
    expect([FAST, FAST_VI, VOICE, VOICE_VI, NEW, NEW_VI]).not.toContain(await say(words))
  })
})
