/** To who speaks English an agent's question and its options are said in English, and that agent gets its own option in its own words (2026-12-31). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openInTheirs, readTheirs, type InTheirs, type Said } from './inTheirs.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const SIGN: Said = { spoken: 'Bảng hiệu sơn màu xanh hay màu vàng?', options: ['Màu xanh', 'Màu vàng'], why: 'Màu xanh dễ thấy từ xa hơn.' }
const IN_ENGLISH: Said = { spoken: 'Should the sign be painted blue or yellow?', options: ['Blue', 'Yellow'], why: 'Blue is easier to see from far away.' }
const PHOTOS: Said = { spoken: 'Xoá 340 ảnh cũ nhé?', options: ['Có, xoá hết', 'Không, giữ lại'], why: 'Đã có bản sao.' }
const lines = (...all: string[]): string => all.map((line, at) => `${at + 1}. ${line}`).join('\n')

describe('what the model wrote', () => {
  it('is kept where it is the same, line by line', () => {
    expect(readTheirs(lines(IN_ENGLISH.spoken, ...IN_ENGLISH.options, IN_ENGLISH.why), SIGN, 'en')).toEqual(IN_ENGLISH)
    expect(readTheirs(lines('Shall I delete the 340 old photos?', 'Yes, delete them all', 'No, keep them', 'There is a copy.'), PHOTOS, 'en')?.options).toEqual(['Yes, delete them all', 'No, keep them'])
    expect(readTheirs(lines('Send Hương’s 12 letters now?', 'Now', 'Tomorrow', 'They are done.'), { spoken: 'Gửi 12 thư của Hương luôn chứ?', options: ['Gửi luôn', 'Để mai'], why: 'Thư đã xong.' }, 'en')).toBeDefined()
    expect(readTheirs(lines('Move it to 8:30, for 20,000?', 'Yes', 'No', 'It fits.'), { spoken: 'Dời sang 8h30, giá 20.000 nhé?', options: ['Có', 'Không'], why: 'Vừa khít.' }, 'en')).toBeDefined()
  })
  it.each([
    ['another number', lines('Shall I delete the 34 old photos?', 'Yes, delete them all', 'No, keep them', 'There is a copy.')],
    ['a no that became a yes', lines('Shall I delete the 340 old photos?', 'No, keep them', 'Yes, delete them all', 'There is a copy.')],
    ['a no that is none', lines('Shall I delete the 340 old photos?', 'Yes, delete them all', 'Keep them', 'There is a copy.')],
    ['one answer less', lines('Shall I delete the 340 old photos?', 'Yes, delete them all', 'There is a copy.')],
    ['two answers alike', lines('Shall I delete the 340 old photos?', 'Yes, delete them', 'No, delete them', 'There is a copy.')],
    ['no question', lines('I delete the 340 old photos.', 'Yes, delete them all', 'No, keep them', 'There is a copy.')],
    ['the same language', lines(PHOTOS.spoken, ...PHOTOS.options, PHOTOS.why)],
    ['a word before it', `Here it is:\n${lines('Shall I delete the 340 old photos?', 'Yes, delete them all', 'No, keep them', 'There is a copy.')}`],
    ['nothing', ''],
  ])('and none of it where it has %s', (_, wrote) => { expect(readTheirs(wrote, PHOTOS, 'en')).toBeUndefined() })
})

describe('what they hear, and what goes', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, shop: ChiefAgent, theirs: InTheirs, asked: Array<{ of: Said; is: (said?: Said) => void }>, voices: number
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 1, 10) })
    const book = new Book(folder()); asked = []; voices = 0
    reader = new FakeReader(); devices = new FakeDevices(); shop = reader.add('Shop')
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    theirs = openInTheirs(decisions, { ask: (of) => new Promise((is) => { asked.push({ of, is }) }), tongue: () => talk?.tongue() ?? 'en', isCovered: (d) => talk.covered(d) })
    talk = openTalk({ book, reader, decisions: theirs.decisions, asWritten: theirs.asWritten, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions: theirs.decisions, asWritten: theirs.asWritten, devices }), devices, session: { ask: async () => ({ text: '<say></say>', tokens: 0 }), close: async () => {} }, log: () => {} })
    decisions.follow(() => talk.changed())
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  })
  afterEach(async () => { await talk.close(); theirs.close(); decisions.stop(); vi.useRealTimers() })
  const waits = (of: Said = SIGN, more: object = {}): string => decisions.add({ kind: 'design', agent: shop.id, message: reader.write(shop, 'agent', of.spoken).n, question: of.spoken, ...of, facts: [], pick: 0, isPrivate: false, topic: 'Bảng hiệu', ...more }).id
  const last = (): string => devices.clips.at(-1)?.text.replace(/\[\w+\] /g, '') ?? ''
  const say = async (text: string): Promise<string> => { const n = devices.clips.length; talk.line({ heard: { id: `v${++voices}`, text } }); await pass(100); return devices.clips.slice(n).map((one) => one.text).join(' ').replace(/\[\w+\] /g, '') }
  const opens = async (id: string): Promise<string> => { talk.line({ touch: 'next', decision: id }); await pass(100); return last() }

  it('it is asked for the moment it waits, once', async () => {
    waits(); await pass(100); talk.changed(); await pass(100)
    expect(asked.map(({ of }) => of)).toEqual([SIGN])
  })
  it('the question is in English, and "Blue." sends the option as its agent wrote it, with its own question', async () => {
    const id = waits(); await pass(10); asked[0]!.is(IN_ENGLISH); await pass(10)
    expect(await opens(id)).toContain('Should the sign be painted blue or yellow?')
    await say('Blue.')
    expect(devices.sends).toHaveLength(1)
    expect(devices.sends[0]!.text).toMatch(/^Màu xanh\n\nThat is my answer to "Bảng hiệu sơn màu xanh hay màu vàng\?"/)
    expect(decisions.get(id)).toMatchObject({ how: 'said', call: 0, spoken: SIGN.spoken, options: SIGN.options })
  })
  it('nobody waits for it: until it is there it is the agent\'s own, and stays that while they answer it', async () => {
    const id = waits(); await pass(10)
    expect(await opens(id)).toContain(SIGN.spoken)
    asked[0]!.is(IN_ENGLISH); await pass(10)
    expect(theirs.decisions.get(id)!.spoken).toBe(SIGN.spoken)
    await say('Màu vàng.')
    expect(devices.sends[0]!.text).toMatch(/^Màu vàng\n/)
  })
  it('what cannot be undone is read back in English, a no sends nothing, and a yes sends the agent\'s own', async () => {
    const english: Said = { spoken: 'Shall I delete the 340 old photos?', options: ['Yes, delete them all', 'No, keep them'], why: 'There is a copy.' }
    const id = waits(PHOTOS, { yes: 0, no: 1 }); await pass(10); asked[0]!.is(english); await pass(10)
    expect(await opens(id)).toContain(english.spoken)
    const back = await say('Yes.')
    expect(back).toMatch(/old photos.*\?$/)
    expect(back).not.toMatch(/xoá|giữ/i)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(devices.sends[0]?.text).toMatch(/^Có, xoá hết\n/)
  })
  it.each(['Read it as written.', 'Read me the original.', 'What did they write exactly?', 'Read me the exact words.', 'Read me what they wrote, word for word.', 'Đọc nguyên văn đi.'])('"%s" gives the agent\'s own', async (words) => {
    const id = waits(); await pass(10); asked[0]!.is(IN_ENGLISH); await pass(10)
    await opens(id)
    expect(await say(words)).toContain(SIGN.spoken)
    expect(devices.sends).toEqual([])
  })
  it('its topic is in no other language than the question', async () => {
    await say('Shop làm tới đâu rồi nhỉ em?')
    const id = waits(IN_ENGLISH, { topic: 'Sign colour' }); waits(PHOTOS, { topic: 'Ảnh cũ' }); await pass(10)
    asked[0]!.is(SIGN); await pass(10)
    expect(theirs.decisions.get(id)!.spoken).toBe(SIGN.spoken)
    const said = await say('Có gì đang chờ không?')
    expect(said).toMatch(/Shop/)
    expect(said).not.toMatch(/sign|colour/i)
  })
  it('one in their own language is asked of nobody, and neither is one that they talk in Vietnamese of', async () => {
    waits(IN_ENGLISH, { topic: 'Sign' }); await pass(100)
    expect(asked).toEqual([])
    await say('Shop làm tới đâu rồi nhỉ em?'); waits(); await pass(100)
    expect(asked.filter(({ of }) => of.spoken === SIGN.spoken)).toEqual([])
  })
  it('one that came to nothing is asked for once more, and then no more', async () => {
    waits(); await pass(10)
    for (let n = 0; n < 4; n++) { asked.at(-1)!.is(undefined); await pass(10); talk.changed(); await pass(10) }
    expect(asked).toHaveLength(2)
  })
})
