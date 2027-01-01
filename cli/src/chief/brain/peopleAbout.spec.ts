/** With people about it is as everywhere: a yes that is said sends what Chief offered, once, and what Listen reads after it settles that question alone. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { openWaits } from './waits.js'
import { FakeDevices, FakeReader, folder, obeys, written } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, docs: ChiefAgent, clock: number, voices: number, odds: number | undefined
let reply = 'I see.', steps = 0
/** The model takes what it hears for a word to Docs, and calls the tool with it. */
let isTold = false
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async (text) => { if (isTold) await delivery.tell(talk.turn()!, { agents: ['Docs'], message: talk.turn()!.heard, words: talk.turn()!.heard } as never); return { text: written(reply, text), tokens: 1 } }), close: async () => {} }, log: () => {}, trace: ({ id }) => id ?? `s${++steps}`, now, whom: async () => odds })
  reply = 'I see.'; isTold = false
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
/** With the agent's name, a moment after Chief's last word is out, as others are about (byName.ts). */
const named = async (text: string): Promise<string> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); return say(text) }
const others = async (...all: string[]): Promise<void> => { odds = -5; for (const one of all) expect(await say(one, -21)).toBe(''); odds = 4 }
const CHAT = ['they moved the desk over there', 'she is back on Thursday']
const over = (ms = 0, how: 'silence' | 'end' = 'end'): void => { talk.line({ over: how }); clock += ms }
const tap = (): void => talk.line({ touch: 'talk' })
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, ...more })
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
  const two = async (isVi: boolean) => {
    const options = isVi ? ['Có', 'Không'] : ['Yes', 'No']
    const first = await ask(isVi ? 'Dùng tên ngắn không?' : 'Use the short title?', { options })
    const second = await ask(isVi ? 'Chọn bìa xanh không?' : 'Use the blue cover?', { options })
    return [first, second] as const
  }

  it.each([
    ['en', 'alone', 0], ['en', 'alone', 1], ['en', 'with people about', 0], ['en', 'with people about', 1],
    ['vi', 'alone', 0], ['vi', 'alone', 1], ['vi', 'with people about', 0], ['vi', 'with people about', 1],
  ] as const)('keeps the other question open (%s, %s) after an answer to question %i', async (lang, where, which) => {
    if (where !== 'alone') await people()
    const both = await two(lang === 'vi')
    const d = both[which], other = both[1 - which]!
    const answer = async (one: Decision, count: number) => {
      const from = devices.clips.length
      talk.line({ touch: 'next', decision: one.id })
      await devices.until(() => devices.clips.length > from)
      if (where === 'alone') await say(lang === 'vi' ? 'Có.' : 'Yes.')
      else await named(lang === 'vi' ? 'Có, Docs.' : 'Yes, Docs.')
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

  it.each([false, true])('one keyboard answer to both still settles both, Vietnamese: %s', async (isVi) => {
    const both = await two(isVi)
    const line = reader.write(docs, 'person', isVi ? 'Dùng tên ngắn và chọn bìa xanh nhé.' : 'Use the short title and the blue cover.')
    await weigh(line.n, ...both)
    expect(both.map((d) => decisions.get(d.id)?.how)).toEqual(['typed', 'typed'])
  })
})

describe('an offer of Chief\'s with people about', () => {
  beforeEach(async () => { await people(); tap() })

  it.each([
    ['en', 'that line under the picture is crooked', 'Straighten the line under the picture.', 'Yes, Docs.'],
    ['vi', 'dòng chữ dưới hình bị lệch', 'Chỉnh lại dòng chữ dưới hình.', 'Ừ, Docs.'],
  ])('goes with a yes that is said, once, and no sentence asks for a hand (%s)', async (_, words, order, yes) => {
    reply = `<offer to="Docs">${order}</offer>`
    const asked = await say(words)
    expect(asked).toMatch(/Docs.*\?$/)
    expect(sent()).toEqual([])
    reply = 'I see.'
    const told = await named(yes)
    expect(sent()).toEqual([order])
    expect(`${asked} ${told}`).not.toMatch(/\btap|press|screen|chạm|màn hình/i)
    await named(yes)
    expect(sent()).toHaveLength(1)
  })
  it.each([['Delete the old releases.', 1], ['Delete them all.', 0]])('what cannot be taken back goes at a yes of theirs where all of it was read, and where the thing has no name they are asked what it is: "%s"', async (words, goes) => {
    reply = `<offer to="Docs">${words}</offer>`
    expect(await say('nobody needs the old releases')).toBe(goes ? 'Should I tell Docs to delete the old releases?' : 'Delete what?')
    reply = 'I see.'
    // "Noted." was heard in place of that question, and the yes met silence (2027-01-01).
    if (!goes) expect(await named('Yes.')).not.toBe('')
    await named('Yes.')
    expect(sent()).toHaveLength(goes)
  })
  it('a loose "Shall I pass that on to Docs?" has their own words asked, and the yes sends those', async () => {
    reply = 'Shall I pass that on to Docs?'
    expect(await say('that line under the picture is crooked')).toBe('Should I tell Docs, ‘that line under the picture is crooked’?')
    reply = 'I see.'
    await named('Yes, Docs.')
    expect(sent()).toEqual([expect.stringMatching(/^that line under the picture is crooked/i)])
  })
  it('a no sends nothing, nor does a yes after it', async () => {
    reply = '<offer to="Docs">Straighten the line.</offer>'
    await say('that line under the picture is crooked')
    reply = 'I see.'
    await say('No.'); await say('Yes.')
    expect(sent()).toEqual([])
  })
})

describe('a stop right behind an order, with others about', () => {
  it.each([-5, 0.5, 4])('has them asked, by that agent\'s name, whatever the judge says of it: %d', async (its) => {
    await people()
    await say('Tell Docs to use the short title.'); odds = its
    expect((await say('No, stop.')).replace(/\[\w+\] /g, '')).toBe('Stop Docs?')
    expect(sent()).toHaveLength(1)
  })
  it.each(['Stop it, that\'s enough.', 'Leave it.', 'That\'s enough.', 'Dừng lại đi, đủ rồi.', 'Để đó đi.', 'Đủ rồi.', 'Dừng lại đi, không cần nữa.'])('so has it in other words, against a judge who says that it is the room\'s: "%s"', async (words) => {
    await people()
    await say('Tell Docs to use the short title.'); odds = -3.7
    expect((await say(words)).replace(/\[\w+\] /g, '')).toMatch(/^(?:Stop Docs\?|Dừng Docs nhé\?)$/)
    expect(sent()).toHaveLength(1)
  })
  it.each(['No, I go home at six.', 'Not today, she is away.', 'Thôi, để mai làm.', 'Khoan, chờ chút đã.', 'Never on a Friday.'])('and what only begins like one is the room\'s where the judge says so: "%s"', async (words) => {
    await people()
    await say('Tell Docs to use the short title.'); odds = -3.7
    expect(await say(words)).toBe('')
    expect(sent()).toHaveLength(1)
  })
  it.each(['Thôi, để mai làm.', 'Do it again.'].flatMap((words) => [[words, -0.7, false], [words, 0.3, true], [words, 6, true]] as const))('any other words behind it go to that agent where the judge has them for Chief, and else to nobody: "%s" %d', async (words, its, goes) => {
    await people()
    await say('Tell Docs to use the short title.'); odds = its; isTold = true
    await say(words)
    expect(sent().length > 1).toBe(goes)
  })
  it('and is the room\'s once it is long behind it', async () => {
    await people()
    await say('Tell Docs to use the short title.'); clock += 15_000; odds = -5
    expect(await say('No, stop.')).toBe('')
    expect(sent()).toHaveLength(1)
  })
})
