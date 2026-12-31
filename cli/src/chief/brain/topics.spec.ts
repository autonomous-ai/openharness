/** To who speaks English no topic is said in Vietnamese, nor the other way round: it is there in theirs, or whose question it is is said (2026-12-31). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { openTopics, readTopic, type OtherTopic } from './topics.js'

const VI = { topic: 'Giá điện thoại', question: 'Đổi giá điện thoại nhé?' }, EN = { topic: 'Phone prices', question: 'Shall I change the phone prices?' }

describe('what the model calls it', () => {
  it.each([['Phone prices', 'Phone prices'], [' "Phone prices." ', 'Phone prices'], ['Phone prices\nI kept it short.', 'Phone prices'], ['Phone prices at Hương', 'Phone prices at Hương']])('"%s" is kept as "%s"', (wrote, is) => {
    expect(readTopic(wrote, { ...VI, tongue: 'en' })).toBe(is)
  })
  it.each(['', 'Giá điện thoại', 'The giá of phones', 'Change the phone prices?', 'English: phone prices', 'Forty phone prices', 'The new prices of all of the phones in the shop', 'prices.json'])('"%s" is none', (wrote) => {
    expect(readTopic(wrote, { ...VI, tongue: 'en' })).toBeUndefined()
  })
  it('is Vietnamese to who speaks that', () => {
    expect([readTopic('Giá điện thoại', { ...EN, tongue: 'vi' }), readTopic('The prices of the phones', { ...EN, tongue: 'vi' })]).toEqual(['Giá điện thoại', undefined])
  })
})

describe('asking for it', () => {
  const settle = async (): Promise<void> => { for (let n = 0; n < 5; n++) await Promise.resolve() }
  it('is once, and only where it is needed', async () => {
    const asked: OtherTopic[] = [], topics = openTopics(async (one) => { asked.push(one); return 'Phone prices' })
    expect([topics.of({ id: 'd1', ...VI }, 'en'), topics.of({ id: 'd1', ...VI }, 'en'), topics.of({ id: 'd1', ...VI }, 'vi'), topics.of({ id: 'd2', ...EN }, 'en')]).toEqual([undefined, undefined, undefined, undefined])
    await settle()
    expect([topics.of({ id: 'd1', ...VI }, 'en'), topics.of({ id: 'd1', ...VI }, 'vi')]).toEqual(['Phone prices', undefined])
    expect(asked).toEqual([{ ...VI, tongue: 'en' }])
  })
  it('is twice where it came to nothing, and never after the end', async () => {
    let n = 0
    const topics = openTopics(async () => { n++; if (n === 1) throw new Error('out'); return undefined })
    for (let i = 0; i < 4; i++) { topics.of({ id: 'd1', ...VI }, 'en'); await settle() }
    expect(n).toBe(2)
    topics.close(); topics.of({ id: 'd2', ...VI }, 'en'); await settle()
    expect(n).toBe(2)
  })
})

describe('what they hear', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, shop: ChiefAgent, tell: ((said: string | undefined) => void) | undefined, writes: string
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 1, 10) })
    const book = new Book(folder()); tell = undefined; writes = ''
    reader = new FakeReader(); devices = new FakeDevices(); shop = reader.add('Shop')
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session: { ask: async () => ({ text: writes, tokens: 0 }), close: async () => {} }, log: () => {}, topicElse: async () => await new Promise((done) => { tell = done }) })
    decisions.follow(() => talk.changed())
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  })
  afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
  const opens = async (): Promise<string | undefined> => { await vi.advanceTimersByTimeAsync(25_000); return devices.clips.at(-1)?.text }
  const waits = (): void => { decisions.add({ kind: 'design', agent: shop.id, message: 1, question: VI.question, options: ['Đổi', 'Giữ'], facts: [], spoken: VI.question, pick: 0, why: 'x', yes: 0, topic: VI.topic }) }
  it('is whose question it is as long as nobody has said it in theirs, and nobody waits for that', async () => {
    waits()
    expect(await opens()).toMatch(/Shop has a question for you\. Want to hear it\?$/)
  })
  // "Want to hear it?", "What's going on with Shop?": Chief had offered the same once more, and they had to ask again.
  describe('and they ask for just that', () => {
    const PRICES = 'Should the bread come in paper bags or in cloth bags?'
    const offer = async (): Promise<void> => {
      decisions.add({ kind: 'design', agent: shop.id, message: 1, question: PRICES, options: ['Paper bags', 'Cloth bags'], facts: [], spoken: PRICES, pick: 0, why: 'x', topic: 'Bread bags' })
      const said = await opens()
      expect(said).toMatch(/Want to hear it\?$|got a minute/)
      // As the model did: it says the offer once more.
      writes = `<say>${said}</say>`
    }
    const hears = async (text: string): Promise<string | undefined> => { talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); const from = devices.clips.length; talk.line({ heard: { id: `h${from}`, text } }); await vi.advanceTimersByTimeAsync(3_000); return devices.clips.slice(from).map((one) => one.text).join(' ') }
    it.each(["What's going on with Shop?", 'What does Shop want?', 'What does Shop need from me?', "What's up with Shop?", 'What is it about?', 'What is it?', "What's the question?", 'What are the options?', 'Tell me about the bread bags.', 'What about the bread bags?', 'Shop, go with the second option.', 'Shah, go with the second option.', 'Go with the second one.', 'Shop có chuyện gì?', 'Shop cần gì?'])('"%s" has it read', async (words) => {
      await offer(); expect(await hears(words)).toContain(PRICES)
      expect(devices.sends).toEqual([])
    })
    // Chief had read out both and advised the first, to who had just chosen the second (2026-12-31).
    describe.each([['offered to them', true], ['not spoken of yet', false]] as const)('a choice by place of what was %s', (_, isOffered) => {
      it.each([['Shop. Go with the second option.', 'cloth bags', 'Cloth bags'], ['Shop, take the first one.', 'paper bags', 'Paper bags'], ['Shop, I will go with the last one, please.', 'cloth bags', 'Cloth bags']])('"%s": both are read, then what they chose, and their yes sends that', async (words, said, sends) => {
        if (isOffered) await offer()
        else { decisions.add({ kind: 'design', agent: shop.id, message: 1, question: PRICES, options: ['Paper bags', 'Cloth bags'], facts: [], spoken: PRICES, pick: said === 'cloth bags' ? 0 : 1, why: 'x', topic: 'Bread bags' }); await opens(); talk.line({ heard: { id: 'n1', text: 'Not now.' } }); await vi.advanceTimersByTimeAsync(3_000) }
        const back = await hears(words)
        expect(back).toContain(PRICES)
        expect(back!.slice(back!.indexOf(PRICES) + PRICES.length)).toMatch(new RegExp(`^ The (?:first|second) one is ${said}\\. Shall I tell Shop\\?$`))
        expect(devices.sends).toEqual([])
        await hears('Yes.')
        expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual([expect.stringContaining(sends)])
      })
    })
    it.each(['Tell Shop to wait.', 'Not now.', 'What is Docs doing?', 'How is the weather?'])('"%s" is not that', async (words) => { await offer(); expect(await hears(words)).not.toContain(PRICES) })
  })
  it('is what it is about, in their language, once that is there', async () => {
    waits(); await vi.advanceTimersByTimeAsync(10); tell!('Phone prices')
    const said = await opens()
    expect(said).toMatch(/phone prices/i)
    expect(said).not.toMatch(/giá|question for you/)
  })
})
