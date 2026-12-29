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
    expect(await say('yes')).toMatch(/^[^?]*$/)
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
it.each([
  ['Can you hear me?', 'Loud and clear.'], ['are you still there?', 'Loud and clear.'], ['em nghe rõ không?', 'Nghe rõ nhé.'],
  ['how does this work?', HOW], ['How do I use this?', HOW], ['What do I do with this?', HOW], ['how do I use you', HOW], ['how do I talk to you?', HOW], ['how does this thing work?', HOW],
  ['How do I turn you off?', OFF], ['how can I mute you?', OFF], ['can I turn you off?', OFF], ['how do I make you stop talking?', OFF], ['how do I shut this thing up?', OFF], ['how do I turn this off?', OFF],
  ['Are you always listening?', HEARS], ['do you listen to me all the time?', HEARS], ['are you recording me?', HEARS], ['do you hear everything?', HEARS], ['when do you listen?', HEARS],
  ['cái này dùng sao?', 'Chạm vào đèn rồi cứ nói. Vuốt sang để xem việc đang chờ, hoặc các agent. Giữ đèn là Chief im.'], ['làm sao tắt em?', 'Giữ đèn là im, giữ lần nữa thì nói lại. Hoặc nói "im lặng" để yên mười phút.'], ['em có nghe suốt không?', 'Chỉ sau một cái chạm, và hai mươi giây sau khi Chief nói. Đèn mờ là Chief không nghe gì.'],
])('"%s"', async (words, text) => {
  talk.line({ touch: 'talk' })
  await say(/[ăâđêôơưàảãáạèẻẽéẹìỉĩíịòỏõóọùủũúụỳỷỹýỵắặấầậềếệốồộớờợứừự]/u.test(words) ? 'Site sao rồi' : 'how is Site')
  expect(await say(words)).toBe(text)
})
it.each(['how do I turn the shop off?', 'can you turn the lamp off?', 'how does the shop work?', 'are you listening to Docs?', 'is Site recording it?', 'how do I use the new menu?'])('and "%s" asks of something else', async (words) => {
  talk.line({ touch: 'talk' })
  const text = await say(words)
  for (const own of [HOW, OFF, HEARS]) expect(text).not.toBe(own)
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
