/** What Chief reads back goes as they said it, once, at a yes in words, and what comes between takes it away. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { openWaits } from './waits.js'
import { obeys, FakeDevices, FakeReader, folder, written, lastsByWords } from './testing/fakes.js'

const MINUTE = 60_000
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, docs: ChiefAgent, clock: number, voices: number, odds: number | undefined
let reply = 'I see.', steps = 0
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async (text) => ({ text: written(reply, text), tokens: 1 })), close: async () => {} }, log: () => {}, trace: ({ id }) => id ?? `s${++steps}`, now, whom: async () => odds })
  reply = 'I see.'
  tap()
  for (let n = 0; n < 6; n++) await say('how is Docs')
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string, loud = -20): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
/** With the agent's name, a moment after Chief's last word is out (byName.ts). */
const named = async (text: string): Promise<string> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); return say(text) }
const others = async (...all: string[]): Promise<void> => { odds = -5; for (const one of all) expect(await say(one, -21)).toBe(''); odds = 4 }
const CHAT = ['they moved the desk over there', 'she is back on Thursday']
const over = (ms = 0, how: 'silence' | 'end' = 'end'): void => { talk.line({ over: how }); clock += ms }
const tap = (): void => talk.line({ touch: 'talk' })
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', isPrivate: false, yes: 0, no: 1, ...more })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
/** Two who said something make it a place with people. */
const people = async (since = 1_000): Promise<void> => { await others(...CHAT); over(since, 'silence') }
const open_ = (): string[] => decisions.open().map(({ id }) => id)

describe('what Listen reads after Chief sent a message', () => {
  const weigh = async (message: number, ...questions: Decision[]) => {
    const ask = { still: async () => ({ text: JSON.stringify({ is: 'answered', message, option: 0 }), ms: 1 }) }
    const waits = openWaits({ reader, decisions, ask, nameOf: (agent) => agent.name, isLooking: () => false,
      trace: ({ id }) => id ?? 'check', log: () => {}, now, timed: false, signal: new AbortController().signal })
    for (const d of questions) await waits.stillWaits(d.id, 1_000)
    await waits.close()
  }
  const two = async (vi: boolean) => {
    const options = vi ? ['Có', 'Không'] : ['Yes', 'No']
    const first = await ask(vi ? 'Dùng tên ngắn không?' : 'Use the short title?', { options })
    const second = await ask(vi ? 'Chọn bìa xanh không?' : 'Use the blue cover?', { options })
    return [first, second] as const
  }

  it.each([
    ['en', 0], ['en', 1], ['vi', 0], ['vi', 1],
  ] as const)('keeps the other question open after an answer in %s to question %i', async (lang, which) => {
    const both = await two(lang === 'vi')
    const d = both[which], other = both[1 - which]!
    const answer = async (one: Decision, count: number) => {
      const from = devices.clips.length
      talk.line({ touch: 'next', decision: one.id })
      await devices.until(() => devices.clips.length > from)
      await say(lang === 'vi' ? 'Có.' : 'Yes.')
      expect(devices.sends).toHaveLength(count)
      const text = devices.sends[count - 1]!.text
      expect(text).toContain(one.spoken)
      expect(decisions.get(one.id)?.how).toBe('said')
      return reader.write(docs, 'person', text)
    }
    const line = await answer(d, 1)
    await weigh(line.n, other)
    expect(open_()).toEqual([other.id])
    await answer(other, 2)
    expect(open_()).toEqual([])
  })

  it('an order for neither question settles neither', async () => {
    const both = await two(false)
    over()
    tap()
    await say('Tell Docs to fix the footer.')
    expect(devices.sends).toHaveLength(1)
    const line = reader.write(docs, 'person', devices.sends[0]!.text)
    await weigh(line.n, ...both)
    expect(open_()).toEqual(both.map((d) => d.id))
  })

  it.each([false, true])('one keyboard answer to both still settles both, Vietnamese: %s', async (vi) => {
    const both = await two(vi)
    const line = reader.write(docs, 'person', vi ? 'Dùng tên ngắn và chọn bìa xanh nhé.' : 'Use the short title and the blue cover.')
    await weigh(line.n, ...both)
    expect(both.map((d) => decisions.get(d.id)?.how)).toEqual(['typed', 'typed'])
  })
})

describe('in a place with people what they say is the answer', () => {
  it.each(['Ask me tomorrow at nine.', 'Later.', 'Let me think about it.'])('an order goes, though the question before it was put off: "%s"', async (words) => {
    await people(); await ask('Print the menu?', { options: ['Yes, print it', 'No, wait'] }); await say(words)
    expect(await say('Tell Docs to use the short title.')).toBe('Sent to Docs!')
    expect(sent()).toEqual(['Use the short title.'])
  })
  it.each(['Then let it wait.', 'No, then let it wait.'])('and an answer that says more than its option: "%s"', async (words) => {
    await people(); await ask('The menu is ready. Order it?', { options: ['Take it now', 'Wait with it'] }); await say('what does it cost')
    await say(words)
    expect(sent()).toHaveLength(1)
  })
})

describe('what cannot be taken back is read back, and goes at the yes to just that', () => {
  it.each([['No, wait with it.', 'no, wait with it'], ['The long title.', 'the long title'], ['No, the long one.', 'the long title, the long one']])('"%s" is read back as that, and never as the yes with something behind it', async (words, goes) => {
    await ask('Draft 10 has two titles. Publish it with the short title?', { options: ['The short title', 'The long title'], yes: 0, no: 1 })
    expect(await say(words)).toContain(goes)
  })
  it.each(['Be quiet for an hour.', 'I have a client here.', 'Be quiet.'])('"%s" takes away what was read back', async (words) => {
    const d = await ask('Publish the guide?')
    expect(await say('Yes.')).toBe('Should I ask Docs to publish the guide?')
    await say(words)
    await say('Yes.')
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('and so does a Pro that is set quiet for a moment', async () => {
    const d = await ask('Publish the guide?')
    await say('Yes.')
    talk.line({ pro: true, quiet: true })
    talk.line({ pro: true, quiet: false })
    await say('Yes.')
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('what was not read back aloud, as it is quiet, goes at no yes', async () => {
    await people(); const d = await ask('Publish the offer?', { options: ['Yes, publish it and pay the 4,500 dollars', 'No'] })
    talk.line({ pro: true, quiet: true })
    talk.line({ touch: 'next', decision: d.id }); await new Promise((done) => setTimeout(done, 20)); while (talk.turn()) await new Promise((done) => setImmediate(done))
    await say('Yes.'); await say('Yes.')
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
})

describe('"Can you hear me?" while something waits for their yes', () => {
  it('sends nothing where it was not read back, as it is quiet', async () => {
    talk.line({ pro: true, quiet: true })
    tap()
    await say('Tell Docs to publish the guide.')
    expect(await say('Can you hear me?')).toBe('I can hear you.')
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('has it read back again, with what comes of it, and the yes sends it', async () => {
    await ask('Open the guide to all?', { comes: { option: 0, said: 'Anyone can read it then.' } } as Partial<Decision>)
    const first = await say('Yes.')
    expect([first, sent()]).toEqual([expect.stringContaining('Anyone can read it then.'), []])
    expect(await say('Can you hear me?')).toBe(`I can hear you. ${first}`)
    await say('Yes.')
    expect([sent().length, open_()]).toEqual([1, []])
  })
})

describe('what is not for aloud, where it is quiet and others are about', () => {
  beforeEach(async () => { talk.line({ pro: true, quiet: true }); await people(); tap() })
  it.each([
    ['The page still has the old price.', 'Should I tell Docs, ‘the page still has the old price’?', 'Yes, Docs.'], ['Trang sách còn giá cũ.', 'Bảo Docs trang sách còn giá cũ nhé?', 'Ừ, Docs.'],
  ])('is read back where they said it themselves a moment ago: "%s"', async (words, asks, yes) => {
    reply = `<say></say><offer to="Docs">${words}</offer>`
    expect(await say(words)).toBe(asks)
    expect(devices.sends).toEqual([])
    await named(yes)
    expect(sent()).toEqual([words])
  })
  it('and what they did not say is not: a yes to it sends nothing', async () => {
    await ask('Pay the 900 dollars to Anna?', { isPrivate: true })
    await say('Yes.'); await say('she is back on Thursday')
    expect(devices.sends).toEqual([])
  })
  it.each(['Đọc đi, Docs.', 'Read it, Docs.', 'Yes, Docs.'])('reads it on "%s" even in quiet, without answering it', async words => {
    await ask('Pay the 900 dollars to Anna?', { isPrivate: true })
    expect(await say(words)).toContain('900 dollars to Anna')
    expect(devices.sends).toEqual([])
  })
  it('and once they wanted it read out, it goes as anything does: read back, and then their yes with the name', async () => {
    await ask('Pay the 900 dollars to Anna?', { isPrivate: true })
    expect(await say('Read it to me, Docs.')).toBe('Docs asks: Pay the 900 dollars to Anna?')
    expect(await say('Yes.')).toMatch(/900 dollars to Anna/)
    expect(devices.sends).toEqual([])
    await named('Yes, Docs.')
    expect(devices.sends).toHaveLength(1)
  })
})
