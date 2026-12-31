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
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, shop: ChiefAgent, tell: ((said: string | undefined) => void) | undefined
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 1, 10) })
    const book = new Book(folder()); tell = undefined
    reader = new FakeReader(); devices = new FakeDevices(); shop = reader.add('Shop')
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session: { ask: async () => ({ text: '', tokens: 0 }), close: async () => {} }, log: () => {}, topicElse: async () => await new Promise((done) => { tell = done }) })
    decisions.follow(() => talk.changed())
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  })
  afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
  const opens = async (): Promise<string | undefined> => { await vi.advanceTimersByTimeAsync(25_000); return devices.clips.at(-1)?.text }
  const waits = (): void => { decisions.add({ kind: 'design', agent: shop.id, message: 1, question: VI.question, options: ['Đổi', 'Giữ'], facts: [], spoken: VI.question, pick: 0, why: 'x', yes: 0, topic: VI.topic, isPrivate: false }) }
  it('is whose question it is as long as nobody has said it in theirs, and nobody waits for that', async () => {
    waits()
    expect(await opens()).toMatch(/Shop has a question for you\. Want to hear it\?$/)
  })
  it('is what it is about, in their language, once that is there', async () => {
    waits(); await vi.advanceTimersByTimeAsync(10); tell!('Phone prices')
    const said = await opens()
    expect(said).toMatch(/phone prices/i)
    expect(said).not.toMatch(/giá|question for you/)
  })
})
