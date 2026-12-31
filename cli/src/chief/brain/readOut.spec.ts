/** They ask to hear the question of an agent (readOut.ts): code reads it, and Chief is never silent to an answer it has just asked for. */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { wantsRead } from './readOut.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const reader = new FakeReader()
for (const name of ['Site', 'Docs', 'Shop', 'Quán cà phê']) reader.add(name)
const read = (heard: string, isUp = false): string | true | undefined => { const got = wantsRead(heard, reader.agents(), isUp); return got && (got.of === undefined || reader.agent(got.of)!.name!) }

describe('whose question they want to hear', () => {
  it.each(['Yes, read me shops question.', "Yes, read me Shop's question.", "Read me Shop's question.", "Read Shop's question.", "Yes, what's Shop's question?", 'What does Shop ask?', 'What is Shop asking?', "Let me hear Shop's question.", "Let's hear it from Shop.", "Can you read me Shop's question?",
    "I want to hear Shop's question.", "Yes, tell me Shop's question.", 'Sure, go ahead and read me the question from Shop.', 'Ừ, đọc câu hỏi của Shop đi.', 'Đọc câu hỏi của Shop đi.', 'Shop hỏi gì?', 'Shop hỏi gì vậy?', 'Cho nghe câu hỏi của Shop.', 'Ừ, Shop hỏi gì nói nghe.',
    'Đọc cho anh nghe câu hỏi của Shop.', 'Nói câu hỏi của Shop xem.', 'Câu hỏi của Shop là gì?'])('"%s" is Shop\'s, whenever it is said', (words) => { expect([read(words), read(words, true)]).toEqual(['Shop', 'Shop']) })
  it.each(['Read the question.', 'Sure, read me the question.', 'What was the question?', 'Đọc câu hỏi đi.'])('"%s" says no name', (words) => { expect(read(words)).toBe(true) })
  it.each(['Yes, read it to me.', 'Read it out.', 'Yeah, go ahead and read it.', 'OK, what is it?', "Okay, what's up?", 'Sure, tell me.', 'Yes, tell me about it.', 'Đọc đi.', 'Ừ, đọc đi.', 'Đọc nghe xem nào.', 'Có, đọc cho mình nghe.', 'Ừ, chuyện gì?', 'Ừ, nói đi.', 'Yes please, what does it want?', 'Yes, what do you want to know?', 'Sure, ask away.', 'Có, hỏi gì hỏi đi.'])('"%s" is of what Chief has just said', (words) => { expect([read(words), read(words, true)]).toEqual([undefined, true]) })
  it.each(['Tell me what Shop wants.', 'What does Shop want?', 'Read me the one from Shop.', 'Shop cần gì?', 'Ừ, Shop muốn hỏi gì?'])('and so is "%s"', (words) => { expect([read(words), read(words, true)]).toEqual([undefined, 'Shop']) })
  it.each(['Yes, tell Shop to stop.', 'Tell Shop to read the question.', 'Ask Shop a question.', 'Read me the draft.', 'Shop has a question for Docs.', "Read Shop's question and tell Docs to stop.", 'What does Shop ask of Docs?', 'Yes, open it.', 'Yes, and how is Docs?', 'No, read it later.', "Don't read it.", 'Read it tomorrow.', 'That is a good question.',
    'Bảo Shop đọc câu hỏi đi.', 'Nói Shop dừng đi.', 'Đừng đọc.', 'Để mai đọc.', 'Hỏi Shop đi.', 'Ừ, làm đi.', 'Shop hỏi hoài.'])('"%s" is something else', (words) => { expect([read(words), read(words, true)]).toEqual([undefined, undefined]) })
})

const ASKS = { en: 'Should the Saturday market sign say eight in the morning?', vi: 'Biển chợ thứ Bảy ghi tám giờ sáng nhé?' }, TELLS = { en: 'Shop asks whether the Saturday market sign should say eight in the morning.', vi: 'Shop hỏi biển chợ thứ Bảy có nên ghi tám giờ sáng không.' }
const WORDS = {
  en: ['Yes, read me shops question.', "Yes, read me Shop's question.", "Read me Shop's question.", "Yes, what's Shop's question?", 'What does Shop ask?', 'What is Shop asking?', "Let me hear Shop's question.", "Let's hear it from Shop.", 'Yes, read it to me.', 'Read it out.', 'Yeah, go ahead and read it.', 'Sure, read me the question.',
    "Can you read me Shop's question?", 'Tell me what Shop wants.', "I want to hear Shop's question.", 'OK, what is it?', "Okay, what's up?", 'Sure, go on.', 'Sure, tell me.'],
  vi: ['Ừ, đọc câu hỏi của Shop đi.', 'Đọc câu hỏi của Shop đi.', 'Đọc đi.', 'Shop hỏi gì?', 'Shop hỏi gì vậy?', 'Cho nghe câu hỏi của Shop.', 'Ừ, Shop hỏi gì nói nghe.', 'Đọc cho anh nghe câu hỏi của Shop.', 'Ừ, đọc đi.', 'Nói câu hỏi của Shop xem.', 'Câu hỏi của Shop là gì?', 'Có, đọc cho mình nghe.', 'Ừ, chuyện gì?'],
}

describe.each(['en', 'vi'] as const)('in the talk (%s)', (tongue) => {
  let devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, asked: string[], gives: string, odds: number | undefined, isOrder: boolean | undefined, shop: ChiefAgent, its: FakeReader
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
    dir = folder(); devices = new FakeDevices(); asked = []; gives = `<say>[calm] ${TELLS[tongue]}</say>`; odds = 4; isOrder = false
    its = new FakeReader()
    const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
    shop = ['Site', 'Docs', 'Shop'].map((name) => its.add(name))[2]!
    decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
    talk = openTalk({
      book, reader: its, decisions, notes, delivery: openDelivery({ reader: its, decisions, devices }), devices, session: { ask: async (text) => { asked.push(text); return { text: gives, tokens: 1 } }, close: async () => {} }, log: () => {},
      whom: async () => odds, orders: async () => isOrder, claims: async ({ sentences }) => sentences.filter((one) => !/^Shop (?:asks|hỏi)/.test(one)),
    })
    decisions.follow(() => talk.changed())
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
    its.write(shop, 'agent', ASKS[tongue])
  })
  afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const comes = (): Decision => decisions.add({ kind: 'design', agent: shop.id, message: 1, question: ASKS[tongue], options: tongue === 'vi' ? ['Tám giờ', 'Chín giờ'] : ['Eight', 'Nine'], facts: [], spoken: ASKS[tongue], pick: 0, why: 'x', yes: 0, topic: tongue === 'vi' ? 'giờ trên biển chợ' : 'market sign time' })
  /** "Quick one on the market sign time. Got a minute?" They have not spoken yet, so it is in English: a topic that is not is left out. */
  const opens = async (): Promise<void> => { comes(); talk.changed(); await pass(25_000); expect(devices.clips.at(-1)?.text).toMatch(tongue === 'vi' ? /^(?:\[\w+\] )?Shop has a question for you\. / : /market sign time/) }
  const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: randomUUID(), text } }); await pass(6_000); return devices.clips.slice(from).map((one) => one.text).join(' ') }
  const kept = (): Array<{ heard: string; said: string }> => readFileSync(join(dir, 'talk.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { heard: string; said: string })

  it.each(WORDS[tongue])('"%s" to "Got a minute?" has the question read out by code, and the turn is kept', async (words) => {
    await opens()
    expect(await say(words)).toBe(ASKS[tongue])
    expect([asked, devices.sends]).toEqual([[], []])
    expect(kept().at(-1)).toMatchObject({ heard: expect.stringMatching(/./), said: ASKS[tongue] })
    expect(words).toContain(kept().findLast(({ heard }) => heard !== '')?.heard ?? 'nothing was kept')
    // What they say next is to that.
    await say(tongue === 'vi' ? 'Ừ, tám giờ.' : 'Yes, eight.')
    expect(devices.sends).toHaveLength(1)
  })
  it.each(WORDS[tongue].filter((words) => /question|câu hỏi|asks?\b|asking|hỏi gì/.test(words)))('"%s", with the question before them already: once more', async (words) => {
    await opens(); await say(tongue === 'vi' ? 'Ừ.' : 'Yes.')
    expect(await say(words)).toBe(ASKS[tongue])
    expect([asked, devices.sends]).toEqual([[], []])
  })
  it.each(tongue === 'vi' ? ['Ừ, cái mà Shop đang chờ ấy.', 'Có, về vụ của Shop nè.'] : ['Yes, the thing that Shop has there.', 'Well, that one of Shop then.'])('"%s": what the model told of the question is taken out, and the question itself is read out', async (words) => {
    await opens()
    expect(await say(words)).toBe(ASKS[tongue])
    expect(devices.sends).toEqual([])
    expect(words).toContain(kept().findLast(({ heard }) => heard !== '')?.heard ?? 'nothing was kept')
  })
  it.each(tongue === 'vi' ? ['Shop hôm nay làm chậm lắm.', 'Shop thì anh biết rồi.'] : ['Shop has been slow today.', 'Shop is quick, I must say.'])('"%s" to a question of Chief\'s is never met with silence', async (words) => {
    await opens(); gives = `<say>${tongue === 'vi' ? 'Shop hỏi em rồi.' : 'Shop asks me already.'}</say>`
    expect(await say(words)).not.toBe('')
    expect(devices.sends).toEqual([])
    expect(words).toContain(kept().findLast(({ heard }) => heard !== '')?.heard ?? 'nothing was kept')
  })
  it(`"${tongue === 'vi' ? 'Đọc cho anh nghe.' : 'Read it to me.'}" of the one before them reads it once more, and to be told of it is to hear more`, async () => {
    await opens(); await say(tongue === 'vi' ? 'Ừ.' : 'Yes.')
    expect(await say(tongue === 'vi' ? 'Đọc cho anh nghe.' : 'Read it to me.')).toBe(ASKS[tongue])
    expect(asked).toEqual([])
    gives = `<say>${tongue === 'vi' ? 'Chợ mở lúc bảy giờ.' : 'The market opens at seven.'}</say>`
    expect(await say(tongue === 'vi' ? 'Kể thêm về cái đó đi.' : 'Tell me about it.')).toContain(tongue === 'vi' ? 'bảy giờ' : 'at seven')
    expect(devices.sends).toEqual([])
  })
  it.each((tongue === 'vi' ? ['Ừ, cái vụ sơn phết gì đó.', 'Có, mà hơi rối nha.'] : ['Yes, something with the paint I think.', 'Well, it is a bit of a mess.']).flatMap((words) => [4, 0.5, undefined].map((of) => [words, of] as const)))('"%s", and the model has no word for it (the judge: %s): they are asked back', async (words, of) => {
    await opens(); gives = '<say></say>'; odds = of
    expect(await say(words)).not.toBe('')
    expect(devices.sends).toEqual([])
  })
  it.each(tongue === 'vi' ? ['Shop là bên lo mấy cái biển.', 'Shop là một trong mấy bên làm biển.', 'Đó là một chỗ có cái biển.', 'Shop lúc nào cũng mở tám giờ.', 'Tuần trước Shop làm cái biển rồi.', 'Cái biển rớt lúc chín giờ.', 'Hôm thứ Hai làm cái biển đó rồi.']
    : ['Shop is the one with the signs.', 'Shop was the one with the market sign.', "Shop's the one for signs.", 'That is the one with the sign.', 'It was one of those with the sign.', 'They are the ones for the signs.', 'Shop had one for the sign.', 'Shop always opens at eight.', 'The sign fell down at nine.', 'Shop paints the signs on Saturday.', 'We made that sign on Monday.'])('"%s" only tells something: it is no answer to a question they have not heard, and that is read out', async (words) => {
    await opens(); gives = '<say></say>'; isOrder = undefined
    expect(await say(words)).toContain(ASKS[tongue])
    expect(devices.sends).toEqual([])
  })
  it.each(tongue === 'vi' ? [] : ['Eight for the market sign.', 'The sign one, use nine.', 'Yes, eight for the sign.', 'Market sign time: eight.'])('"%s" says what they want of what it named, and goes', async (words) => {
    await opens(); await say(words)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(tongue === 'vi' ? ['Shop là bên lo mấy cái biển.', 'Shop là chỗ có cái biển.'] : ['Shop is the one with the signs.', "Shop's the one for signs.", 'Shop had one for the sign.'])('"%s" is no answer either where they have heard it', async (words) => {
    await opens(); await say(tongue === 'vi' ? 'Ừ.' : 'Yes.'); gives = '<say></say>'; isOrder = undefined
    expect(await say(words)).not.toBe('')
    expect(devices.sends).toEqual([])
  })
  it('what is surely for somebody else in the room stays without a word', async () => {
    await opens(); odds = -5; gives = '<say></say>'
    expect(await say(tongue === 'vi' ? 'Ben ơi, lấy giùm cái khăn trên bàn.' : 'Ben, could you pass the towel over there.')).toBe('')
    expect(devices.sends).toEqual([])
  })
  it('an order, a no and a "later" are what they were', async () => {
    await opens()
    expect(await say(tongue === 'vi' ? 'Để lát nữa đi.' : 'Not now, later.')).not.toContain(ASKS[tongue])
    expect(devices.sends).toEqual([])
    isOrder = true
    expect(await say(tongue === 'vi' ? 'Bảo Shop dừng việc cái biển lại.' : 'Tell Shop to stop with the sign.')).not.toBe(ASKS[tongue])
  })
  // "Read me bakery's question." got "The deadline was Thursday. I don't know if bakery has decided.", of an older one than bakery was asking (2026-12-31).
  describe('past a deadline', () => {
    const OLD = tongue === 'vi' ? { question: 'Bánh cho giỏ quà: yến mạch hay cam?', options: ['Yến mạch', 'Cam'], spoken: 'Bánh cho giỏ quà: yến mạch hay cam? Không nói gì thì mười phút nữa em lấy yến mạch.', topic: 'bánh cho giỏ quà' }
      : { question: 'Hamper cookies: oat or orange?', options: ['Oat', 'Orange'], spoken: 'Hamper cookies: oat or orange? If you say nothing, oat goes in ten minutes.', topic: 'hamper cookies' }
    const NEW = tongue === 'vi' ? { question: 'Khay ở quầy: mười hai hay mười tám cái?', options: ['Mười hai', 'Mười tám'], spoken: 'Khay ở quầy: mười hai hay mười tám cái?', topic: 'khay ở quầy' }
      : { question: 'Kiosk tray: twelve pastries or eighteen?', options: ['Twelve', 'Eighteen'], spoken: 'Kiosk tray: twelve pastries or eighteen?', topic: 'kiosk tray' }
    const add = (one: typeof OLD, message: number, due?: number): Decision => decisions.add({ kind: 'design', agent: shop.id, message, facts: [], pick: 0, why: 'x', ...one, ...(due !== undefined && { due: new Date(Date.now() + due).toISOString() }) })
    const asks = `${tongue === 'vi' ? 'Shop hỏi:' : 'Shop asks:'} ${OLD.question}`
    const reads = tongue === 'vi' ? ['Đọc câu hỏi của Shop đi.', 'Đọc lại câu hỏi của Shop.', 'Câu hỏi của Shop là gì?', 'Câu hỏi của Shop lần nữa đi.', 'Shop hỏi gì?']
      : ["Read me Shop's question.", 'Read me shops question.', "What is Shop's question?", "Shop's question again.", "Shop's question, once more please."]
    const past = async (): Promise<void> => { add(OLD, 1, 60_000); await pass(3 * 60_000); talk.line({ over: 'silence' }) }
    it.each(reads)('"%s" is the question with its choices, and no word of the deadline', async (words) => {
      await past()
      expect(await say(words)).toBe(asks)
      expect([asked, devices.sends]).toEqual([[], []])
      await say(tongue === 'vi' ? 'Cam.' : 'Orange.')
      expect(devices.sends).toHaveLength(1)
    })
    it.each(reads)('"%s" is of what it asks now, and not of an older one', async (words) => {
      await past()
      its.write(shop, 'agent', NEW.question)
      add(NEW, 2, 30 * 60_000)
      expect(await say(words)).toBe(NEW.spoken)
      expect([asked, devices.sends]).toEqual([[], []])
    })
  })
  it('with none open they hear a short true word', async () => {
    talk.line({ touch: 'talk' }); await pass(50)
    const said = await say(tongue === 'vi' ? 'Đọc câu hỏi của Shop đi.' : "Read me Shop's question.")
    expect(said).toBe(tongue === 'vi' ? 'Chưa có câu hỏi nào của Shop đang chờ.' : 'I have no open question from Shop.')
    expect(devices.sends).toEqual([])
  })
})
