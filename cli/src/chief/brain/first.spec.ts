/** The first words somebody hears who has never spoken with Chief. They had been "Got a minute? Three things, the phone prices first.": from nobody
 *  they knew, twenty seconds after the first of thirty agents was read, and with a number that was wrong a minute later. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import type { Behind } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, agents: ChiefAgent[], behind: Behind, voices: number, asked: string[]
const DONE: Behind = { agents: 0, starting: false }, pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const start = async (): Promise<void> => {
  const book = new Book(dir), session: Session = { ask: async (text) => { asked.push(text); return { text: '<say>[calm] It is fine.</say>', tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, behind: () => behind })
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
const last = (): string => devices.clips.at(-1)?.text ?? ''
const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `v${++voices}`, text } }); await pass(100); return devices.clips.slice(from).map((clip) => clip.text).join(' ') }

describe('Chief says who it is, once', () => {
  it('with how many agents it has read, and what of all that needs them', async () => {
    waits('Phone prices'); waits('Button edges', 1); waits('Shop colours', 2)
    await pass(21_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual(["Hi, I'm Chief. I've read your 30 agents. Three things need you, phone prices first. Got a minute?"])
    expect(await say('yes')).toBe('The phone prices are ready. Take them?')
    expect(await say('yes')).toMatch(/Sent|have it/)
  })
  it('one thing by its name', async () => {
    waits('Phone prices')
    await pass(21_000)
    expect(last()).toBe("Hi, I'm Chief. I've read your 30 agents. One thing needs you: phone prices. Got a minute?")
  })
  it('and where nothing does, that as well: by itself, and it asks for nothing', async () => {
    await pass(25_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual(["Hi, I'm Chief. I've read your 30 agents, and nothing needs you right now. I speak up when something does."])
  })
  it('not before it has read them all, so that the number is right', async () => {
    behind = { agents: 21, starting: false }
    waits('Phone prices')
    await pass(60_000)
    expect(devices.clips).toEqual([])
    for (const [n, topic] of ['Button edges', 'Shop colours', 'Door signs'].entries()) waits(topic, n + 1)
    behind = DONE
    await pass(10_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual(["Hi, I'm Chief. I've read your 30 agents. Four things need you, phone prices first. Got a minute?"])
  })
  it('but no longer than three minutes, and then it says that it still reads', async () => {
    behind = { agents: 21, starting: false }
    waits('Phone prices')
    await pass(4 * 60_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual(["Hi, I'm Chief. I'm still reading your 30 agents. One thing needs you so far: phone prices. Got a minute?"])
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
  it('to who writes to their agents in Vietnamese, in that', async () => {
    for (const agent of agents.slice(0, 9)) reader.write(agent, 'person', 'cho cái nút to lên một chút nhé')
    waits('Phone prices')
    await pass(21_000)
    expect(last()).toBe('Chào, Chief đây. Đọc xong 30 agent rồi. Có một việc cần quyết: Phone prices. Rảnh một phút không?')
  })
})

describe('and where they come first', () => {
  it('a tap and no word: who it is, and the first that waits', async () => {
    waits('Phone prices'); waits('Button edges', 1)
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await pass(100)
    expect(last()).toBe("Hi, I'm Chief. I've read your 30 agents. Two things need you, phone prices first. The phone prices are ready. Take them?")
    expect(await say('yes')).toMatch(/Sent|have it/)
  })
  it('a tap and no word, with nothing that waits: who it is all the same', async () => {
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await pass(100)
    expect(last()).toBe("Hi, I'm Chief. I've read your 30 agents, and nothing needs you right now. I speak up when something does.")
  })
  it.each(['hello?', 'Hi.', 'hey there', 'Chief?', 'anyone there?'])('"%s"', async (words) => {
    talk.line({ touch: 'talk' })
    expect(await say(words)).toBe("Hi, I'm Chief. I've read your 30 agents, and nothing needs you right now. I speak up when something does.")
  })
  it('and who asks something at once gets the answer to that, and is not told later who it was', async () => {
    talk.line({ touch: 'talk' })
    expect(await say('how is Site')).toBe('It is fine.')
    talk.line({ over: 'silence' })
    await pass(10 * 60_000)
    for (const { text } of devices.clips) expect(text).not.toMatch(/I'm Chief/)
  })
})

it.each(['what can you do?', 'What can you do for me?', 'who are you?', 'what are you?', 'What do you do?', 'how does this work?', 'what can I ask you?', 'what can I say?', 'how do I use this?', 'help'])('"%s" is answered at once, by code, whenever they ask', async (words) => {
  talk.line({ touch: 'talk' })
  await say('how is Site')
  const from = asked.length
  expect(await say(words)).toBe("I'm Chief. I read along with your agents, and tell you when one needs you. Ask me how things stand, or say what to tell one of them.")
  expect(asked).toHaveLength(from)
})
it.each(['em làm được gì?', 'Chief là ai vậy?', 'cái này dùng sao?', 'em giúp được gì?'])('"%s", in Vietnamese', async (words) => {
  talk.line({ touch: 'talk' })
  await say('Site sao rồi')
  expect(await say(words)).toBe('Chief đây. Các agent làm gì đều đọc cả, cái nào cần quyết là báo ngay. Cứ hỏi tình hình, hoặc nhờ nhắn cho một agent.')
})
it.each(['what can Site do?', 'who are you talking about?', 'what are you talking about?', 'how does the shop work?', 'what do you think?', 'can you help Docs?'])('and "%s" asks something else', async (words) => {
  talk.line({ touch: 'talk' })
  expect(await say(words)).not.toMatch(/I'm Chief\. I read along/)
})
