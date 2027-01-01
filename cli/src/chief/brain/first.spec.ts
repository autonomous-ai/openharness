/** The first words somebody hears who has never spoken with Chief. They had been "Got a minute? Three things, the phone prices first.": from nobody
 *  they knew, twenty seconds after the first of thirty agents was read, and with a number that was wrong a minute later. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, behind: () => behind, isDone: async () => true, ...more })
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

const INTRO = "Hi, I'm Chief. I read your conversations with agents in Harness."
const INTRO_VI = "Chào, Chief đây. Chief đọc các cuộc trò chuyện với agent trong Harness."
describe('Chief says who it is, once', () => {
  it.each(['en', 'vi'])('mentions other apps only when Listen reads them, in %s', async (language) => {
    reader.readsOutside = true
    if (language === 'vi') for (const agent of agents.slice(0, 9)) reader.write(agent, 'person', 'cho cái nút to lên một chút nhé')
    waits('Daisy Bakery')
    await pass(21_000)
    expect(last()).toBe(language === 'vi'
      ? 'Chào, Chief đây. Chief đọc các cuộc trò chuyện với agent trong Harness và trong các ứng dụng khác. Có một việc cần quyết.'
      : "Hi, I'm Chief. I read your conversations with agents in Harness and in other apps. One thing needs you.")
  })
  it.each(['by itself', 'on a tap', 'on a greeting'])('gives only the count %s, with no choice to answer', async (how) => {
    const one = waits('Daisy Bakery')
    waits('Print orders', 1)
    if (how === 'by itself') await pass(21_000)
    else {
      talk.line({ touch: 'talk' })
      if (how === 'on a tap') { talk.line({ nothing: true }); await pass(100) }
      else await say('hello')
    }
    expect(devices.clips.map(({ text }) => text)).toEqual([`${INTRO} Two things need you.`])
    expect(await say('yes')).toBe('')
    expect(decisions.get(one.id)?.how).not.toBe('said')
  })
  it('keeps the questions for when they ask', async () => {
    waits('Phone prices'); waits('Button edges', 1); waits('Shop colours', 2)
    await pass(21_000)
    expect(last()).toBe(`${INTRO} Three things need you.`)
    expect(await say('the first one')).toBe('The phone prices are ready. Take them?')
    expect(await say('yes')).toMatch(/[Ss]ent|is there|have your/)
  })
  it.each(['clock', 'soon', 'done'] as const)('names a %s warning even when nobody answered the introduction', async (how) => {
    await pass(25_000)
    expect(last()).toBe(`${INTRO} Nothing needs you right now.`)
    talk.line({ over: 'silence' })
    await pass(11 * 60_000)
    const shop = agents[2]!, against = 'Keep the new prices private until I approve the list.'
    const did = 'I published the new prices.'
    const due = new Date(Date.now() + 47 * 60_000)
    const message = reader.write(shop, 'agent', how === 'done' ? did : 'I will publish the new prices.', { state: 'working' })
    const d = decisions.add({
      agent: shop.id, message: message.n, kind: 'ship', topic: 'New prices',
      question: 'Publish the prices?', spoken: 'Publish the prices?', options: ['Yes', 'No'], facts: [], pick: 1, why: 'Wait for approval.',
      warning: { against, ...(how === 'done' && { did }) }, ...(how === 'clock' && { due: due.toISOString() }),
    })
    await pass(how === 'clock' ? 32 * 60_000 + 100 : 21_000)
    expect(last()).toContain('Shop')
    expect(last()).toContain(against)
    if (how === 'clock') expect(last()).toContain(due.toTimeString().slice(0, 5))
    if (how === 'done') expect(last()).toContain(did)
    expect(devices.clips.at(-1)?.about).toBe(d.id)
    talk.line({ over: 'silence' })
    await pass(16 * 60_000)
    expect(devices.clips.filter((clip) => clip.about === d.id)).toHaveLength(1)
    expect(devices.sends).toEqual([])
  })

  it.each(['planned', 'done'])('says a %s warning as its first words and never introduces itself over it later', async (kind) => {
    const shop = agents[2]!, against = 'Keep them switched off until I have seen them.'
    const plan = 'I will switch the gift cards on at 11:45.'
    const did = 'I switched the gift cards on.'
    const d = decisions.add({
      agent: shop.id, message: reader.write(shop, 'agent', kind === 'done' ? did : plan, { state: 'working' }).n,
      kind: 'ship', topic: 'Gift cards live', question: 'Switch them on?', spoken: 'Switch gift cards on?', options: ['Yes', 'No'],
      facts: [], pick: 1, why: 'Wait for review.', warning: { against, ...(kind === 'done' ? { did } : { plan }) },
      ...(kind === 'planned' && { due: new Date(2026, 11, 30, 11, 45).toISOString() }),
    })
    await pass(25_000)
    expect(devices.clips[0]?.about).toBe(d.id)
    expect(devices.clips.at(-1)?.about).toBe(d.id)
    talk.line({ over: 'silence' })
    await talk.close()
    await start()
    await pass(22 * 60_000)
    waits('Disk space', 1)
    // Nobody answered what it had asked then: this one waits for a better moment.
    await pass(20 * 60_000)
    expect(last()).toMatch(/disk space/i)
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain(INTRO)
    expect(devices.clips.filter(({ about }) => about === d.id)).toHaveLength(1)
  })

  it('does not count an unheard warning in a second greeting at the instant its time comes', async () => {
    vi.setSystemTime(new Date(2026, 11, 30, 10, 47))
    await pass(25_000)
    expect(last()).toContain(INTRO)
    talk.line({ over: 'silence' })
    await pass(11 * 60_000)
    talk.line({ locked: true })
    const shop = agents[2]!, against = 'Keep them switched off until I have seen them.'
    const plan = 'I will switch gift cards on at 11:45.'
    const due = new Date(2026, 11, 30, 11, 45)
    decisions.add({
      agent: shop.id, message: reader.write(shop, 'agent', plan, { state: 'working' }).n,
      kind: 'ship', topic: 'Gift cards live', question: 'Switch them on?', spoken: 'Switch gift cards on?', options: ['Yes', 'No'],
      facts: [], pick: 1, why: 'Wait for review.', warning: { against, plan }, due: due.toISOString(),
    })
    await pass(22 * 60_000)
    waits('Disk space', 1)
    await pass(due.getTime() - Date.now())
    talk.line({ locked: false })
    await pass(2_100)
    expect(devices.clips.filter(({ text }) => text.includes(INTRO))).toHaveLength(1)
    if (devices.clips.length > 1) talk.line({ over: 'silence' })
    const did = 'I switched them on at 11:45.'
    decisions.add({
      agent: shop.id, message: reader.write(shop, 'agent', did, { state: 'idle' }).n,
      kind: 'ship', topic: 'Gift cards live', question: did, spoken: did, options: [],
      facts: [], pick: 0, why: 'It went ahead.', warning: { against, did },
    })
    await pass(1_000)
    expect(last()).toContain('What should I tell Shop?')
  })

  it('names the warning first when another agent needs an answer at the same time', async () => {
    vi.setSystemTime(new Date(2026, 11, 30, 10, 47))
    await pass(25_000)
    talk.line({ over: 'silence' })
    await pass(11 * 60_000)
    const shop = agents[2]!, against = 'Keep them switched off until I have seen them.'
    const d = decisions.add({
      agent: shop.id, message: reader.write(shop, 'agent', 'I will switch gift cards on at 11:45.', { state: 'working' }).n,
      kind: 'ship', topic: 'Gift cards live', question: 'Switch them on?', spoken: 'Switch gift cards on?', options: ['Yes', 'No'],
      facts: [], pick: 1, why: 'Wait for review.', warning: { against, plan: 'I will switch gift cards on at 11:45.' }, due: new Date(2026, 11, 30, 11, 45).toISOString(),
    })
    const disk = waits('Disk space', 1)
    await pass(21_000)
    expect(last()).toContain('Shop')
    expect(last()).not.toContain('Should I tell Shop to wait?')
    expect(last()).toContain('11:45')
    expect(last()).toContain(against)
    expect(devices.clips.at(-1)?.about).toBe(d.id)
    talk.line({ over: 'silence' })
    // The unanswered warning gives them the usual ten minutes before the next opening.
    await pass(10 * 60_000 + 100)
    expect(devices.clips.at(-1)?.about).toBe(disk.id)
    expect(last()).toMatch(/disk space/i)
    expect(devices.sends).toEqual([])
  })

  it('one thing without its name', async () => {
    waits('Phone prices')
    await pass(21_000)
    expect(last()).toBe(`${INTRO} One thing needs you.`)
  })
  it('of many, the count alone, with all the choices still on the list', async () => {
    const all = ['Phone prices', 'Button edges', 'Shop colours', 'Door signs', 'Lamp shades', 'Radio songs', 'Menu photos'].map((topic, n) => waits(topic, n))
    await pass(21_000)
    expect(last()).toBe(`${INTRO} Seven things need you.`)
    expect(decisions.open()).toHaveLength(all.length)
    expect(await say('yes')).toBe('')
    expect(devices.sends).toEqual([])
  })
  it('and where nothing does, that as well: by itself, and it asks for nothing', async () => {
    await pass(25_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual([`${INTRO} Nothing needs you right now.`])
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
  // Who it is had come once more as they came back, and what was done meanwhile was never told (2026-12-31).
  it.each([[false, 'Nothing needs you right now.'], [true, 'One thing needs you.']])('and what was done meanwhile comes after it, once, with a question open: %s', async (hasAsked, count) => {
    talk.line({ touch: 'talk' }); talk.line({ nothing: true }); await pass(100)
    talk.line({ over: 'silence' })
    await pass(60 * 60_000)
    const at = Date.now(), from = devices.clips.length, away = { there: false, since: new Date(at).toISOString(), lastWord: new Date(at).toISOString() } as ReturnType<typeof reader.presence>
    reader.goes(away)
    await pass(60_000)
    reader.write(agents[1]!, 'agent', 'The buttons are larger now.', { state: 'idle' })
    if (hasAsked) waits('Phone prices', 2)
    await pass(15 * 60_000)
    reader.goes({ ...away, there: true, since: new Date().toISOString(), wentAt: new Date(at).toISOString() } as ReturnType<typeof reader.presence>)
    await pass(5_000)
    expect(devices.clips.slice(from).map(({ text }) => bare(text))).toEqual([`${INTRO} ${count}`])
    talk.line({ over: 'silence' })
    await pass(3 * 60_000)
    expect(devices.clips.slice(from + 1).map(({ text }) => bare(text))).toEqual([hasAsked ? 'Welcome back. Shop has a question about phone prices. Want to hear it?' : 'Welcome back. Docs is done. Docs says: The buttons are larger now.'])
    talk.line({ over: 'silence' })
    await pass(30 * 60_000)
    // With a question beside it, it waits until that is through (thenTold.spec.ts).
    expect(devices.clips.slice(from).filter(({ text }) => /Docs/.test(text))).toHaveLength(hasAsked ? 0 : 1)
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
    expect(last()).toBe(`${INTRO_VI} Có một việc cần quyết.`)
  })
})

// The light was Chief's after some seconds, and then nothing for twenty, or for as long as thirty agents take to read: that silence was the first they had of it
// (chief-check's first hour, 2026-12-30).
describe('and at once', () => {
  const HELLO = `${INTRO} I'm still reading.`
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
  it('keeps the names out of the count even when the reading takes a second turn', async () => {
    await met()
    waits('Daisy Bakery')
    reads(0)
    expect(texts()).toEqual([HELLO])
    faded()
    await pass(3_100)
    expect(texts()).toEqual([HELLO, 'One thing needs you.'])
    expect(await say('yes')).toBe('')
  })
  it('two seconds after the Pro is there, where all is read', async () => {
    waits('Phone prices')
    await pass(1_900)
    expect(texts()).toEqual([])
    await pass(200)
    expect(texts()).toEqual([`${INTRO} One thing needs you.`])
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
    expect(texts()).toEqual([HELLO, 'Three things need you.'])
    expect(await say('the first one')).toBe('The phone prices are ready. Take them?')
    expect(await say('yes')).toMatch(/[Ss]ent|Done|They have/)
  })
  // "I'm still reading.", and none was read for twenty seconds, as the looks give way to a talk that is on.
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
    expect(last()).toBe('One thing needs you.')
    await say('what waits?')
    expect(untilFree()).toBeDefined()
  })
  it('in one sentence, where the few it has are read within five seconds', async () => {
    reads(3)
    waits('Phone prices')
    await pass(4_000)
    expect(texts()).toEqual([])
    reads(0)
    await pass(1_100)
    expect(texts()).toEqual([`${INTRO} One thing needs you.`])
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
    [0, 'Nothing needs you right now.'], [1, 'One thing needs you.'],
    [7, 'Seven things need you.'],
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
    // It looks once in three seconds whether all is read.
    await pass(63_000)
    expect(texts()).toEqual([HELLO, 'One thing needs you so far.'])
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
  it.each([['who are you?', /^I'm Chief\. I read along/], ['how does this work?', /^Ask me what needs you/], ['Can you hear me?', /^I can hear you/], ['how is Site', /^It is fine/]])('"%s" in between is answered, and the rest waits until that talk is over', async (words, answer) => {
    await met()
    waits('Phone prices')
    expect(await say(words)).toMatch(answer)
    reads(0)
    await pass(15_000)
    expect(texts()).toHaveLength(2)
    talk.line({ over: 'silence' })
    await pass(3_000)
    expect(texts().slice(2)).toEqual(['One thing needs you.'])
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
    expect(last()).toBe(words === 'Cứ từ từ.' || words === 'Được.' ? 'Có một việc cần quyết.' : 'One thing needs you.')
  })
  it.each(['Yes.', 'Okay.', 'Take your time.'])('"%s" once all is read has the rest of it at once', async (words) => {
    await met()
    waits('Phone prices')
    reads(0)
    expect(await say(words)).toBe('One thing needs you.')
    expect(await say('the first one')).toBe('The phone prices are ready. Take them?')
    talk.line({ over: 'silence' })
    await pass(50_000)
    for (const text of texts().slice(3)) expect(text).not.toMatch(/things? needs? you/)
  })
  it.each(['Not now.', "I'm busy.", 'Later.'])('"%s" to that is for all of it', async (words) => {
    await met()
    expect(await say(words)).toBe("I won't disturb you now.")
    talk.line({ over: 'end' })
    waits('Phone prices')
    reads(0)
    const { length } = devices.clips
    // The rest of the introduction is not said a minute later: what waits comes by itself, at a break.
    await pass(50_000)
    expect(texts()).toHaveLength(length)
    await pass(30 * 60_000)
    expect(texts().length).toBeGreaterThan(length)
    expect(last()).not.toMatch(/One thing needs you\.|I'm Chief/)
  })
  it('"What needs me?" gets all that is known, and once all is read that is the rest of it', async () => {
    await met()
    waits('Phone prices'); waits('Button edges', 1)
    expect(await say('what needs me?')).toMatch(/phone prices/i)
    reads(0)
    talk.line({ over: 'silence' })
    await pass(3_100)
    expect(last()).toMatch(/^Two things need you/)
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
    for (const text of texts()) expect(text).not.toMatch(/things? needs? you/)
  })
  it('to who begins with a tap or a hello meanwhile as well: that is the first half', async () => {
    reads(21)
    talk.line({ touch: 'talk' })
    expect(await say('hello?')).toBe(HELLO)
    waits('Phone prices')
    reads(0)
    talk.line({ over: 'silence' })
    await pass(3_100)
    expect(texts()).toEqual([HELLO, 'One thing needs you.'])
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
    expect(last()).toBe('One thing needs you.')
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
      expect(texts().filter((text) => text === `${INTRO} One thing needs you.`)).toHaveLength(n)
      talk.line({ over: 'silence' })
      await pass(2 * 60_000)
    }
  })
  it('in Vietnamese to who writes in that', async () => {
    for (const agent of agents.slice(0, 9)) reader.write(agent, 'person', 'cho cái nút to lên một chút nhé')
    reads(21)
    await pass(2_100)
    expect(texts()).toEqual([`${INTRO_VI} Vẫn đang đọc.`])
    waits('Phone prices'); waits('Button edges', 1)
    reads(0)
    faded()
    await pass(3_100)
    expect(last()).toBe('Có hai việc cần quyết.')
  })
  it('with one agent, and with none', async () => {
    for (const agent of agents.slice(1)) reader.change(agent, { state: 'stopped' })
    reads(1)
    await pass(5_100)
    expect(last()).toBe(HELLO)
    reads(0)
    faded()
    await pass(3_100)
    expect(last()).toBe('Nothing needs you right now.')
  })
  it('and with no agent at all it says so', async () => {
    for (const agent of agents) reader.change(agent, { state: 'stopped' })
    await pass(2_100)
    expect(texts()).toEqual([`${INTRO} I haven't seen any of your agents yet.`])
  })
})

describe('of many the first three, each as they want it', () => {
  const TOPICS = ['Phone prices', 'Button edges', 'Shop colours', 'Door signs', 'Lamp shades', 'Radio songs', 'Menu photos']
  const begun = async (): Promise<Decision[]> => {
    const all = TOPICS.map((topic, n) => waits(topic, n))
    await pass(2_100)
    await say('the first three')
    return all
  }
  it('"Later." brings the next, and after the last they hear where the others are', async () => {
    const all = await begun()
    expect(await say('Later.')).toBe("I'll ask again in an hour. Docs asks: The button edges are ready. Take them?")
    expect(await say('no')).toMatch(/ The shop colours are ready\. Take them\?$/)
    expect(await say('Later.')).toBe("I'll ask again in an hour. That covers those three. Four more are waiting. Want the next one?")
    expect(all.slice(0, 4).map(({ id }) => decisions.get(id)!.how)).toEqual(['later', 'said', 'later', undefined])
    expect(await say('what else?')).toMatch(/four/i)
  })
  it.each(['yes', 'Yes, please.', 'okay', 'go on'])('"%s" to "Want the next one?" brings that one, and answers none', async (words) => {
    const all = await begun()
    await say('Later.'); await say('no'); await say('Later.')
    expect(await say(words)).toMatch(/The door signs are ready\. Take them\?$/)
    expect(all.slice(3).map(({ id }) => decisions.get(id)!.how)).toEqual([undefined, undefined, undefined, undefined])
    await say('yes')
    expect(decisions.get(all[3]!.id)!.how).toBe('said')
  })
  it.each(['no', 'not now', 'Enough for now.', 'bye'])('"%s" to it answers none, and no other is offered', async (words) => {
    const all = await begun()
    await say('Later.'); await say('no'); await say('Later.')
    expect(await say(words)).not.toMatch(/\?/)
    expect(all.slice(3).map(({ id }) => decisions.get(id)!.how)).toEqual([undefined, undefined, undefined, undefined])
  })
  it('"Enough for now." in the middle ends it, and that is not said', async () => {
    await begun()
    expect(await say('Enough for now.')).toBe("Nothing sent. Site's question is still open. Six more are waiting.")
    talk.line({ over: 'end' })
    await pass(61 * 60_000)
    for (const { text } of devices.clips) expect(text).not.toMatch(/That covers those/)
  })
  it('a question of theirs in between does not end it', async () => {
    await begun()
    expect(await say('how is Site')).not.toMatch(/That covers those/)
    await say('yes'); await say('yes')
    expect(last()).not.toMatch(/That covers those/)
  })
  it('in Vietnamese', async () => {
    for (const agent of agents.slice(0, 9)) reader.write(agent, 'person', 'cho cái nút to lên một chút nhé')
    TOPICS.slice(0, 6).map((topic, n) => waits(topic, n))
    await pass(2_100)
    await say('ba việc đầu'); await say('để sau'); await say('để sau')
    expect(await say('để sau')).toMatch(/Đã nói xong ba việc đó\. Còn ba việc nữa\. Nghe tiếp nhé\?$/)
  })
})

describe('and where they come first', () => {
  it('a tap and no word: the first choice waits for a request', async () => {
    waits('Phone prices'); waits('Button edges', 1)
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await pass(100)
    expect(last()).toBe(`${INTRO} Two things need you.`)
    expect(await say('the first one')).toBe('The phone prices are ready. Take them?')
    expect(await say('yes')).toMatch(/[Ss]ent|is there|have your/)
  })
  it('a tap and no word, with nothing that waits: who it is all the same', async () => {
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await pass(100)
    expect(last()).toBe(`${INTRO} Nothing needs you right now.`)
  })
  it.each(['hello?', 'Hi.', 'hey there', 'Chief?', 'anyone there?', 'Can you hear me?', 'are you there?'])('"%s"', async (words) => {
    talk.line({ touch: 'talk' })
    expect(await say(words)).toBe(`${INTRO} Nothing needs you right now.`)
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
const HOW = 'Ask me what needs you or how your agents are doing. To pause me, say "be quiet."'
const OFF = 'Say "be quiet" and I\'ll stay quiet for ten minutes.'
const HEARS = 'I listen while the light is bright, including twenty seconds after I speak.'
const SEND = 'Just stop talking, and I answer.'
const LIGHT = "I can't change my light. It's bright while one of us talks, and dim while I rest."
it.each([
  ['Can you hear me?', 'I can hear you.'], ['are you still there?', 'Loud and clear.'], ['em nghe rõ không?', 'Nghe rõ.'],
  ['how does this work?', HOW], ['How do I use this?', HOW], ['What do I do with this?', HOW], ['how do I use you', HOW], ['how do I talk to you?', HOW], ['how does this thing work?', HOW],
  // What a tap does was not clear to them (2026-12-30).
  ['What does a tap do?', HOW], ['what happens when I tap the light?', HOW], ['how do I stop you?', OFF], ['How do I interrupt you?', OFF], ['làm sao cho em dừng?', 'Nói "im lặng" thì Chief sẽ im trong mười phút.'],
  ['How do I send?', SEND], ['how do I send what I said?', SEND], ['Do I have to tap again?', SEND], ['do I need to tap the light to send it?', SEND], ['How do you know I am done?', SEND], ['when do you answer?', SEND], ['nói xong có cần chạm nữa không?', 'Cứ ngừng nói là Chief trả lời.'], ['làm sao gửi?', 'Cứ ngừng nói là Chief trả lời.'],
  ['How do I turn you off?', OFF], ['how can I mute you?', OFF], ['can I turn you off?', OFF], ['how do I make you stop talking?', OFF], ['how do I shut this thing up?', OFF], ['how do I turn this off?', OFF],
  ['Make your light blue, please.', LIGHT], ['can you change your color?', LIGHT], ['Turn your light off', LIGHT], ['could you make your light a bit brighter', LIGHT], ['đổi màu đèn của em đi', 'Đèn này Chief không đổi được. Sáng là đang nói chuyện, mờ là đang nghỉ.'],
  ['Are you always listening?', HEARS], ['do you listen to me all the time?', HEARS], ['are you recording me?', HEARS], ['do you hear everything?', HEARS], ['when do you listen?', HEARS],
  ['cái này dùng sao?', 'Cứ hỏi việc nào đang chờ hoặc các agent đang làm gì. Muốn Chief im thì nói "im lặng".'], ['làm sao tắt em?', 'Nói "im lặng" thì Chief sẽ im trong mười phút.'], ['em có nghe suốt không?', 'Chief nghe khi đèn sáng, kể cả hai mươi giây sau khi nói xong.'],
])('"%s"', async (words, text) => {
  talk.line({ touch: 'talk' })
  await say(/[ăâđêôơưàảãáạèẻẽéẹìỉĩíịòỏõóọùủũúụỳỷỹýỵắặấầậềếệốồộớờợứừự]/u.test(words) ? 'Site sao rồi' : 'how is Site')
  expect(await say(words)).toBe(text)
})
it.each(['make the light blue', 'tell Site to make its light blue', 'make your answers shorter', 'how do I turn the shop off?', 'can you turn the lamp off?', 'how does the shop work?', 'are you listening to Docs?', 'is Site recording it?', 'how do I use the new menu?', 'How do I send it?', 'how do I send the letter?', 'when does Site answer?', 'how do I stop Site?', 'làm sao gửi thư?'])('and "%s" asks of something else', async (words) => {
  talk.line({ touch: 'talk' })
  const text = await say(words)
  for (const own of [HOW, OFF, SEND, HEARS, LIGHT]) expect(text).not.toBe(own)
})
it.each(['what can Site do?', 'who are you talking about?', 'what are you talking about?', 'how does the shop work?', 'what do you think?', 'can you help Docs?'])('and "%s" asks something else', async (words) => {
  talk.line({ touch: 'talk' })
  expect(await say(words)).not.toMatch(/I'm Chief\. I read along/)
})

// What somebody new says in their first minutes, with no question before them (2026-12-30).
describe('the first words of somebody new', () => {
  const says = async (words: string): Promise<string> => { talk.line({ touch: 'talk' }); await pass(50); return say(words) }
  it.each(['Is this thing on?', 'is it working?', 'does this work?', 'Testing, testing.', 'Test.', 'One two three.', 'Mic check.', 'Hello? Is anybody there?', 'Alo alo.', 'Một hai ba.', 'Nghe không?'])('"%s": it hears them, and says so at once', async (words) => {
    expect(await says(words)).toMatch(/^(?:Loud and clear\.|I can hear you\.|Nghe rõ\.|Nghe rõ nhé\.|Hi, I'm Chief\.|Chào, Chief đây\.)/)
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
  const KEPT = 'What we say is written down on your own computers. Your voice goes through our servers to become text, and I keep no sound.', KEPT_VI = 'Lời nói ở đây được ghi lại trên máy riêng. Giọng đi qua máy chủ để thành chữ, còn tiếng thì Chief không giữ.'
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
  const FAST = 'I usually answer in a few seconds. Looking things up can take longer.', FAST_VI = 'Chief thường trả lời trong vài giây. Phải đi tìm thì có thể lâu hơn.'
  const VOICE = "That's Will, a computer-generated voice from ElevenLabs.", VOICE_VI = 'Đó là Will, giọng do máy tạo của ElevenLabs.'
  const VOICES = `${VOICE} I have no other.`, VOICES_VI = `${VOICE_VI} Chief không có giọng khác.`
  const NEW = bare(ofItselfSaid('new', 'en')), NEW_VI = bare(ofItselfSaid('new', 'vi'))
  const rows = (words: string[], said: string): Array<[string, string]> => words.map((one) => [one, said])
  const OF_FAST = ['How fast do you answer?', 'how quickly do you reply', 'How fast can you respond?', 'How fast are you?', 'So how quick are you?', 'How long do you take to answer?', 'How long does it take you to answer?', 'Why are you so slow?', 'Why do you take so long?', 'Why does it take you so long to answer?', 'How long does it take for you to answer?']
  const OF_VOICE = ['What voice do you use?', 'Whose voice do you have?', "What's your voice called?", 'Is your voice real?', 'Is that your real voice?']
  const OF_VOICES = ['Can you change your voice?', 'Can I change your voice?', 'Do you have another voice?', 'Do you have a different voice?', 'Can I pick another voice?', 'How many voices do you have?']
  /** Said of "that" alone. */
  const LOOSE = ['Which voice is that?', 'Whose voice is this?', 'What voice is that?', 'Is that a real voice?', 'Đây là giọng của ai?']
  const OF_NEW = ["What's new on my Pro?", 'what is new on this Pro', "What's new with my Harness Pro?", 'What changed on my Pro?', 'Anything new on my Pro?', 'Is there anything new on my Pro?']
  const all = [
    ...rows(OF_FAST, FAST), ...rows(['Em trả lời nhanh cỡ nào?', 'Em trả lời mất bao lâu?', 'Sao em trả lời lâu vậy?', 'Sao Chief chậm thế?'], FAST_VI),
    ...rows([...OF_VOICE, ...LOOSE.slice(0, 4)], VOICE), ...rows(['Em dùng giọng gì vậy?', 'Giọng của em là giọng ai?', LOOSE[4]!], VOICE_VI), ...rows(OF_VOICES, VOICES), ...rows(['Em đổi giọng được không?'], VOICES_VI),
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
  it('but not of what is answered otherwise with a question before them', async () => {
    await puts('The poster is done. Hang it up?')
    const from = devices.made.length
    talk.line({ perhaps: { id: 'p', text: 'Test.' } }); await pass(50)
    expect(devices.made.slice(from)).not.toContain('Loud and clear.')
  })
  it('its voice is thrown away where they go on, and none is made while it is quiet', async () => {
    talk.line({ touch: 'talk' }); await pass(50)
    talk.line({ perhaps: { id: 'p', text: all[0]![0] } }); await pass(50)
    talk.line({ perhaps: { id: 'q', text: `${all[0]![0]} I mean the big blue lamp in the hall` } }); await pass(50)
    expect(devices.made.slice(devices.made.indexOf(all[0]![1]) + 1)).toContain('')
    talk.line({ pro: true, quiet: true }); await pass(50)
    const from = devices.made.length
    talk.line({ perhaps: { id: 'r', text: all[0]![0] } }); await pass(50)
    expect(devices.made.slice(from).filter(Boolean)).toEqual([])
  })
  it('its voice is made as they pause, and nothing is heard of it', async () => {
    talk.line({ touch: 'talk' }); await pass(50)
    talk.line({ perhaps: { id: 'p', text: all[0]![0] } }); await pass(50)
    expect([devices.made.at(-1), devices.pieces]).toEqual([all[0]![1], []])
    expect(await say(all[0]![0])).toBe(all[0]![1])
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
  it('is so: the voice that both ways ask for is Will', () => { expect(VOICE_ID).toContain('"bIHbv24MWmeRgasZH58o"') })
  it.each([
    'How fast is the shop?', 'How fast does the page answer?', 'How long does the build take?', 'Why is Site so slow?', 'Why are you?', 'Why are you so sure?', 'Em mất bao lâu?', 'Why did it take so long?', 'How long will it take?', 'How fast can you get it done?', 'How fast can Site answer?', 'Which voice does the film have?', 'Which voice did Docs pick?', 'Can we use another voice?', 'tell Site to change its voice', 'Is the voice ready?',
    "What's new on the Pro page?", "What's new with our Pro?", 'What changed in our Pro?', "What's new in my shop?", 'What is my Pro?', 'Tell me about my Pro.', 'What did my Pro cost?', 'Site trả lời nhanh không?', 'Sao Site chậm vậy?', 'Giọng của phim là giọng ai?',
  ])('and "%s" is none of these', async (words) => {
    talk.line({ touch: 'talk' }); await pass(50)
    expect([FAST, FAST_VI, VOICE, VOICE_VI, NEW, NEW_VI]).not.toContain(await say(words))
  })
})

// Conversations of other apps are read once the person was told so, and not a word of them before.
describe('that it reads the agents of other apps', () => {
  const APPS = 'I read your agents in other apps now, too.', APPS_VI = 'Giờ Chief đọc cả agent trong các ứng dụng khác nữa.', HOUR = 60 * 60_000
  const said = (): string[] => devices.clips.map(({ text }) => text)
  const heardAll = async (): Promise<void> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(100) }
  const over = async (ms = 0): Promise<void> => { talk.line({ over: 'silence' }); await pass(ms) }
  const again = async (): Promise<void> => { await talk.close(); reader.isReadingOutside = false; await start() }
  /** They have talked with Chief before, in [heard]'s language, when it read none. */
  const had = async (heard = 'how is it going'): Promise<void> => {
    await talk.close()
    new Book(dir).write('talk', { t: new Date(Date.now() - HOUR).toISOString(), heard, said: 'Fine.' })
    reader.readsOutside = true
    await start()
  }
  it.each([['how is it going', APPS], ['mọi việc tới đâu rồi', APPS_VI]])('is told who has Chief already, once for good, and read from then on: %s', async (heard, text) => {
    await had(heard)
    await pass(30_000)
    expect([said(), reader.isReadingOutside]).toEqual([[text], false])
    expect(devices.clips[0]).not.toHaveProperty('answers')
    await heardAll()
    expect(reader.isReadingOutside).toBe(true)
    await over(30 * HOUR)
    await again()
    expect(reader.isReadingOutside).toBe(true)
    await pass(30 * HOUR)
    expect(said()).toEqual([text])
  })
  it('last of all: after what came of an order of theirs, and after what needs them', async () => {
    await talk.close()
    const docs = agents[1]!, at = new Date(Date.now() - 10 * 60_000).toISOString()
    new Book(dir).write('talk', { t: at, heard: 'tell Docs to fix the title', said: 'Told Docs: fix the title.', sent: [{ agent: docs.id, ok: true, text: 'fix the title' }] })
    reader.write(docs, 'person', 'fix the title', { state: 'working' })
    reader.write(docs, 'agent', 'The title reads Winter glaze now.', { state: 'idle' })
    reader.readsOutside = true
    await start()
    waits('Daisy Bakery')
    for (let i = 0; i < 4; i++) { await pass(4 * 60_000); if (said().length > i) { await heardAll(); await over() } }
    expect(said()).toEqual(['Docs says: The title reads Winter glaze now.', expect.stringMatching(/daisy bakery.* Got a minute\?$/i), APPS])
  })
  it('is asked nothing with it: a yes sends nothing', async () => {
    await had()
    await pass(30_000)
    await heardAll()
    await say('yes')
    expect([said().length, devices.sends]).toEqual([1, []])
  })
  it('is told after an older version said who it is, as that had no other apps in it', async () => {
    await pass(25_000)
    await heardAll()
    await say('hello')
    await over()
    reader.readsOutside = true
    await again()
    expect(reader.isReadingOutside).toBe(false)
    await pass(2 * 60_000)
    expect(last()).toBe(APPS)
    await heardAll()
    expect(reader.isReadingOutside).toBe(true)
  })
  it('comes after that a new version is on, each by itself', async () => {
    await had()
    talk.isNew('0.1.6-dev.aaa', () => {})
    await pass(30_000)
    await heardAll()
    expect(reader.isReadingOutside).toBe(false)
    await over(HOUR)
    expect(said()).toEqual(['The new version is on. Ready when you are.', APPS])
  })
  it.each(['by itself', 'on a tap', 'on a greeting', 'while it reads'])('is in the first words of who is new, %s, and read once those were heard', async (how) => {
    await talk.close()
    reader.readsOutside = true
    if (how === 'while it reads') behind = { agents: 30, starting: false }
    await start()
    if (how === 'on a tap') { talk.line({ touch: 'talk' }); talk.line({ nothing: true }) }
    else if (how === 'on a greeting') { talk.line({ touch: 'talk' }); await say('hello') }
    await pass(25_000)
    expect(said()[0]).toContain('in Harness and in other apps.')
    expect(reader.isReadingOutside).toBe(false)
    talk.line({ said: { id: devices.clips[0]!.id, ok: true } })
    expect(reader.isReadingOutside).toBe(true)
    behind = DONE
    await over(30 * HOUR)
    expect(said().join(' ')).not.toContain(APPS)
  })
  const breaks = async (): Promise<void> => {
    const { id } = devices.clips.at(-1)!
    talk.line({ said: { id, ok: false } })
    talk.line({ failed: { id, isSilent: true } })
    talk.line({ over: 'lost' })
    await pass(100)
  }
  it('is said again where the voice went under it, and none is read before', async () => {
    await had()
    await pass(30_000)
    await breaks()
    await pass(5 * 60_000)
    expect([said(), reader.isReadingOutside]).toEqual([[APPS, APPS], false])
    await heardAll()
    expect(reader.isReadingOutside).toBe(true)
  })
  // Unplugged in the middle of it, it did not come again until they had been away, and no other app was read (2027-01-01).
  it.each(['its clip first', 'its talk first', 'the Pro first'])('is said again, whole, once the Pro that was unplugged under it is back, while they stay: %s', async (order) => {
    await had()
    await pass(30_000)
    const { id } = devices.clips.at(-1)!, cut = (): void => talk.line({ said: { id, ok: false } }), ends = (): void => talk.line({ over: 'lost' }), gone = (): void => talk.line({ pro: false, quiet: false })
    for (const goes of order === 'its clip first' ? [cut, ends, gone] : order === 'its talk first' ? [ends, cut, gone] : [gone, cut, ends]) goes()
    await pass(5 * 60_000)
    expect([said(), reader.isReadingOutside]).toEqual([[APPS], false])
    talk.line({ pro: true, quiet: false })
    await pass(3 * 60_000)
    expect([said(), reader.isReadingOutside]).toEqual([[APPS, APPS], false])
    await heardAll()
    expect(reader.isReadingOutside).toBe(true)
    await over(HOUR)
    expect(said()).toHaveLength(2)
  })
  it('is said again at the next pause where they spoke over it', async () => {
    await had()
    await pass(30_000)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } })
    await say('how is it going')
    await heardAll()
    await over(5 * 60_000)
    expect([said().filter((one) => one === APPS).length, reader.isReadingOutside]).toEqual([2, false])
  })
  it('is not pressed on who tapped it shut: the next day', async () => {
    await had()
    await pass(30_000)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } })
    talk.line({ over: 'tap' })
    await pass(2 * HOUR)
    expect([said(), reader.isReadingOutside]).toEqual([[APPS], false])
  })
  it('is still to be told after a start in between, the next day that they are there', async () => {
    await had()
    await pass(30_000)
    await breaks()
    await again()
    expect(reader.isReadingOutside).toBe(false)
    await pass(24 * HOUR)
    reader.write(agents[0]!, 'person', 'and now the header')
    await pass(HOUR)
    expect([said(), reader.isReadingOutside]).toEqual([[APPS, APPS], false])
  })
  it('is said again on their return where the room was empty', async () => {
    await had()
    reader.is = { ...reader.is, there: false, lastWord: new Date(Date.now() - 20 * 60_000).toISOString() }
    await pass(30_000)
    await heardAll()
    await over(20 * 60_000)
    expect([said(), reader.isReadingOutside]).toEqual([[APPS], false])
    const now = new Date().toISOString()
    reader.goes({ there: true, since: now, lastWord: now, wentAt: new Date(Date.now() - HOUR).toISOString() })
    await pass(60_000)
    await heardAll()
    expect([said().filter((one) => one.includes(APPS)).length, reader.isReadingOutside]).toEqual([2, true])
  })
  it.each(['locked', 'quiet', 'away'])('waits while it is %s, and none is read', async (why) => {
    await had()
    if (why === 'locked') talk.line({ locked: true })
    else if (why === 'quiet') talk.line({ pro: true, quiet: true })
    else reader.is = { ...reader.is, there: false, lastWord: '' }
    await pass(5 * HOUR)
    expect([said(), reader.isReadingOutside]).toEqual([[], false])
  })
  it('is known for longer than a line of the talk is kept', async () => {
    await had()
    await pass(30_000)
    await heardAll()
    await over()
    for (let i = 0; i < 3; i++) {
      await pass(20 * 24 * HOUR)
      new Book(dir).prune()
      await again()
      expect(reader.isReadingOutside).toBe(true)
    }
    // Who has said nothing for a month hears again who it is.
    expect(said().filter((one) => one === APPS)).toHaveLength(1)
  })
  it('is known here once they were told at another computer', async () => {
    await had()
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', again: true, told: ['apps'] })
    talk.shared()
    expect(reader.isReadingOutside).toBe(true)
    await pass(HOUR)
    expect(said()).toEqual([])
  })
  it('is never spoken of where Listen reads none', async () => {
    await had()
    reader.readsOutside = false
    await again()
    await pass(30 * HOUR)
    expect([said(), reader.isReadingOutside]).toEqual([[], false])
    expect(readFileSync(join(dir, 'talk.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1)
  })
})
