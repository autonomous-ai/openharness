/** Words for somebody in the room whom they call by name: Chief says nothing to them, and an order for an agent goes all the same. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { type Modes, openMode } from '../decide/mode.js'
import { openNotes } from './notes.js'
import type { AskOptions, Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const ORDER = 'Otter giữ mấy góc tròn nhé'
let voices = 0, odds: number | undefined, devices: FakeDevices, reader: FakeReader, decisions: Decisions, talk: Talk, modes: Modes, reply: string, asked: string[], isToPerson: (heard: string) => Promise<boolean | undefined>, isOrder: boolean, tells: { agents: string[]; message: string; words: string } | undefined, notes: string[]
beforeEach(async () => {
  const book = new Book(folder())
  ;odds = -4
  ;[devices, reader, asked, notes, isToPerson, isOrder, tells, reply] = [new FakeDevices(), new FakeReader(), [], [], async () => true, false, undefined, 'I only reach your agents.']
  for (const name of ['Lamp', 'Otter']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices })
  const session = {
    ask: async (_: string, { onText, onCalls }: Partial<AskOptions> = {}) => {
      // It would tell somebody of the rest as well: what became of the first is not said before that.
      if (tells) { const its = tells, calls: Calls = { all: [{ name: 'tell', input: {} }, { name: 'tell', input: {} }], whole: Promise.resolve(), begun: 1 }; tells = undefined; onCalls?.(calls); await delivery.tell(talk.turn(), its); calls.begun = 2 }
      const text = `<say>${reply}</say>`
      onText?.(`${text.slice(0, -6)} `, false)
      return { text, tokens: 1 }
    }, close: async () => {},
  }
  modes = openMode(book)
  talk = openTalk({
    modes, book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: (line) => notes.push(line),
    orders: async () => isOrder, whom: async () => odds, called: async ({ heard }) => { asked.push(heard); return await isToPerson(heard) },
  })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await new Promise((done) => setImmediate(done))
  while (talk.turn()) await new Promise((done) => setTimeout(done, 5))
  return devices.clips.slice(from).map((one) => one.text).filter(Boolean).join(' ')
}

describe('they call somebody in the room by name', () => {
  it.each(['Felix, could you stop the music?', 'omar the meeting is at three not at four', 'Nora, tell the driver to wait downstairs.', 'Khôi tắt nhạc giùm anh với.', 'bách ơi họp lúc ba giờ chứ không phải bốn giờ'])('and hear nothing: "%s"', async (heard) => {
    expect([await say(heard), devices.sends]).toEqual(['', []])
    expect(asked).toEqual([heard])
  })
  it('nor where the word for whom it was leans a little to Chief: a name that is called weighs more', async () => {
    odds = 0.9
    expect([await say('Khôi tắt nhạc giùm anh với.'), devices.sends]).toEqual(['', []])
  })
  it.each([['was clearly for Chief', 2.1], ['came to nothing', undefined]])('not where the word for whom it was %s: both have to say so', async (_, is) => {
    odds = is; reply = 'Lovely.'
    expect(await say('Felix, the river is high again.')).toBe('Lovely.')
  })
  it('and what they say after that to Chief is answered', async () => {
    await say('Felix, your tea is on the table.')
    talk.line({ touch: 'talk' })
    isToPerson = async () => false; reply = 'It is quiet today.'
    expect(await say('We have a quiet day today.')).toBe('It is quiet today.')
  })
  it.each([['leans away', -1], ['does not come', undefined]])('a mode that they ask for with nobody else about is theirs, also where the word for whom it is %s', async (_, is) => {
    odds = is; isToPerson = async () => false
    talk.line({ perhaps: { id: `v${voices + 1}`, text: 'Go to auto.' } })
    expect([await say('Go to auto.'), modes.get()]).toEqual([expect.stringMatching(/\S/), 'auto'])
  })
  it('what is for Chief gets its answer', async () => {
    isToPerson = async () => false; reply = 'Lovely.'
    expect(await say('We walked along the river.')).toBe('Lovely.')
  })
  it.each([['fails', async () => undefined], ['is slow', () => new Promise<undefined>(() => {})]])('and so does what nobody could say of, where the word for it %s', async (_, none) => {
    isToPerson = none; reply = 'Lovely.'
    expect(await say('We walked along the river.')).toBe('Lovely.')
  })
  it.each(['Otter, no more emojis.', 'Tell Lamp to wait.', 'Is Otter done?'])('nobody is asked of words that name an agent: "%s"', async (heard) => {
    expect(await say(heard)).not.toBe('')
    expect(asked).toEqual([])
  })
  it('an order that is found is none of theirs, whoever is called in it', async () => {
    isOrder = true
    expect(await say('Everyone works on the small pages first, Felix.')).not.toBe('')
  })
})

describe('beside an order for an agent', () => {
  beforeEach(() => { isOrder = true; tells = { agents: ['Otter'], message: 'Giữ mấy góc tròn nhé.', words: ORDER }; reply = 'Không có agent nào tên Bách. Nhắn cho ai đóng cửa?' })
  it('what is for them gets no word, and the order goes', async () => {
    const said = await say(`${ORDER}, còn Bách đóng cửa giùm anh.`)
    expect(devices.sends).toHaveLength(1)
    expect(said).toMatch(/Otter/)
    expect(said).not.toMatch(/Bách|cửa/)
    expect(asked).toEqual(['Bách đóng cửa giùm anh'])
  })
  it('what is for Chief gets one', async () => {
    isToPerson = async () => false
    expect(await say(`${ORDER}, còn Bách đóng cửa giùm anh.`)).toMatch(/đóng cửa\?$/)
    expect(devices.sends).toHaveLength(1)
  })
})
