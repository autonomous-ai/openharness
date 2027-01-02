/** A name that the recognizer wrote as another one: who sounds like it is asked for in a word, and what they had said is kept (2026-12-31). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { barOf, byEar, heardAs, type MaybeName, nearIn } from './nearName.js'
import { openNotes } from './notes.js'
import type { Heard, Reading } from './reads.js'
import { onlyOther } from './other.js'
import { openTalk, type Talk } from './talk.js'
import { coded, FakeDevices, FakeReader, folder } from './testing/fakes.js'

const NAMES = ['Docs', 'Shop', 'Garden', 'Bakery', 'Kitchen', 'Radio']
let seen: string[] = [], doubt: string[] | undefined
/** What the model says of the word in question, and what it was asked. */
let is: boolean | undefined, judged: MaybeName[] = []
/** What the readers of an order say of it, once it is to go. */
let judges: { settles?: () => Promise<'send' | 'hold' | 'later' | 'unsure'>; fits?: () => Promise<'so' | undefined>; lasts?: () => Promise<boolean | undefined> }
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, all: ChiefAgent[], clock: number, voices: number, odds: number, lasts: boolean, order: string, wrote: string, picks: string[] | undefined, read: Heard[]
/** The reader takes what begins with a yes, or only names somebody, for a yes. */
const reading = (one: Heard): Reading => {
  // What they want asked of somebody is an answer in words of its own.
  if (/^ask /iu.test(one.heard)) return { options: one.d.options.map(() => 0.005), ways: { own: 0.97, later: 0.005, over: 0.005, else: 0.005 } }
  if (/^what did /iu.test(one.heard)) return { options: one.d.options.map(() => 0.005), ways: { own: 0.005, later: 0.005, over: 0.005, else: 0.97 } }
  const is = /^(?:no|không)\b/iu.test(one.heard) ? 1 : 0
  return { options: one.d.options.map((_, i) => (i === is ? 0.97 : 0.005)), ways: { own: 0.005, later: 0.005, over: 0.005, else: 0.005 } }
}
const begin = async (n: number): Promise<void> => {
  clock = Date.now(); voices = 0; judges = {}; odds = 4; lasts = false; order = ''; wrote = '<say></say>'; picks = undefined; read = []; is = true; judged = []
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  all = NAMES.slice(0, n).map((name) => reader.add(name))
  // One more that nobody asked about: where only two run "them" are these.
  reader.add('Tower')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => (judges.lasts ? await judges.lasts() : lasts && /delete|xoá/iu.test(chosen)), settles: async () => await judges.settles?.() ?? 'send', fits: async () => (judges.fits ? await judges.fits() : 'so') })
  const ask = async (asked: string): Promise<{ text: string; tokens: number }> => { seen.push(asked); const turn = talk.turn(); if (order && turn && (!turn.mayAct || await turn.mayAct)) { const message = order; order = ''; await delivery.tell(turn, { agents: picks ?? all.map(({ name }) => name), message, words: turn.heard }) } return { text: coded(wrote, asked), tokens: 1 } }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask, close: async () => {} }, log: () => {}, now, whom: async () => odds, isMisheard: async (one) => { judged.push(one); return is }, claims: async ({ sentences }) => [...sentences], reads: async (one) => { read.push(one); return reading(one) }, ends: async () => ({ gone: 0, back: 0 }), trace: (step) => step.id ?? 's' })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
}
beforeEach(async () => { await begin(2) })
afterEach(async () => { await talk.close(); decisions.stop() })
const again = async (n: number): Promise<void> => { await talk.close(); decisions.stop(); await begin(n) }
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud: -20, ...(doubt && { unsure: doubt }) } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const got = (): string[] => [...new Set(devices.sends.map(({ agentId }) => reader.agent(agentId)!.name))]
/** Their own voice is known by then, and somebody else speaks. */
const people = async (): Promise<void> => {
  for (let n = 0; n < 6; n++) await say('Chief, what is new today?')
  odds = -5; await say('they moved the desk over there'); await say('she is back on Thursday'); odds = 4
  talk.line({ over: 'silence' })
}

const four = async (): Promise<void> => { await again(4); wrote = '<say>That is no agent here.</say>' }
describe('an order for a name that is none here, and sounds like one', () => {
  it.each([
    ['Nhờ Jorge viết lời cảm ơn cho khách.', 'Docs?', 'Ừ.', 'Docs', /viết lời cảm ơn/i], ['Tell Jorge to write the thank-you note.', 'Docs?', 'Yes.', 'Docs', /write the thank-you note/i], ['Bảo Rốp in lại tờ giá.', 'Docs?', 'Ừ.', 'Docs', /in lại tờ giá/i],
    ['Kêu Sót treo cái bảng lên.', 'Shop?', 'Đúng rồi.', 'Shop', /treo cái bảng/i], ['Ask shot to hang the sign.', 'Shop?', 'Yes, please.', 'Shop', /hang the sign/i],
  ])('"%s" asks "%s", and "%s" sends it', async (heard, asks, yes, whom, message) => {
    await four()
    expect([await say(heard), got()]).toEqual([asks, []])
    wrote = '<say></say>'; picks = [whom]; order = heard.replace(/^(?:Nhờ|Bảo|Kêu|Tell|Ask) \S+ (?:to )?/u, '')
    await say(yes)
    expect(got()).toEqual([whom])
    expect(devices.sends[0]!.text).toMatch(message)
  })
  it.each([['Không.', []], ['No.', []], ['Shop.', ['Shop']], ['Không, Shop.', ['Shop']], ['No, Garden.', ['Garden']]])('and "%s" to that sends it to %j', async (words, whom) => {
    await four(); await say('Tell Jorge to write the thank-you note.')
    wrote = '<say></say>'; picks = whom; order = whom.length ? 'Write the thank-you note.' : ''
    await say(words)
    expect(got()).toEqual(whom)
  })
  it.each(['Yes.', 'Yes, Docs.'])('where people are about "%s" sends it too', async (yes) => {
    await four(); await people(); talk.line({ touch: 'talk' }); expect(await say('Tell Jorge to write the thank-you note.')).toBe('Docs?')
    wrote = '<say></say>'; picks = ['Docs']; order = 'Write the thank-you note.'; await say(yes)
    expect(got()).toEqual(['Docs'])
  })
  it('two that sound as near are both named, and one of them is what they say', async () => {
    await again(6); expect(nearIn(all, 'Tell Jorge to wait.')?.agents.map((id) => reader.agent(id)!.name)).toEqual(['Docs'])
    const some = [...all, reader.add('Dock'), reader.add('Rack')]
    expect(nearIn(some, 'Tell Jorge to wait.')?.agents.map((id) => reader.agent(id)!.name)).toEqual(['Docs', 'Dock'])
  })
  // "Nói Sóng viết câu ngắn thôi." asked "Nhãn?", and a yes sent it there: "nói Sóng" sounds like it (2026-12-31).
  describe('a name of theirs that stands there right is read as no other', () => {
    const team = async (...names: string[]): Promise<ChiefAgent[]> => { await again(4); return names.map((name) => reader.add(name)) }
    const VERBS = ['viết câu ngắn thôi.', 'làm cho xong đi.', 'xong chưa?', 'nói gì?', 'cần gì?', 'trả lời chưa?']
    it.each(['Sóng', 'Bống', 'Thông', 'Mai', 'sóng'].flatMap((name) => VERBS.map((verb) => `Nói ${name} ${verb}`)).concat('Nhắn bạn Sóng là xong rồi.', 'Nhắn bạn Bống là xong rồi.', 'Nhắn bé Sóng là xong rồi.', 'Hỏi thằng Thông xem sao.', 'Nhắn cái Bảng là xong rồi.', 'Nói Bảng giá viết ngắn thôi.', 'Nói bảng viết ngắn thôi.'))('"%s"', async (heard) => {
      expect(nearIn(await team('Sóng', 'Bống', 'Thông', 'Mai', 'Bảng giá', 'Nhãn', 'Mận', 'Cam'), heard)).toBeUndefined()
    })
    it.each(['Get Pine going to write it.', 'Get Tower going to write it.', 'Get Wave done for today.', 'Have old Pine to write it.'])('"%s"', async (heard) => {
      expect(nearIn(await team('Wave', 'Pine', 'Tower', 'Nine', 'Flower', 'Paint'), heard)).toBeUndefined()
    })
    it.each([["Paint it blue, and don't ask me again.", 'Megagon'], ["Paint it blue, and don't ask me again.", 'Magician'], ["Don't remind me again.", 'Muggin'], ["Yes. Don't tell them again.", 'Demigan']])('nor is whoever is told there: "%s", with %s', async (heard, name) => {
      const all = await team(name, 'Tower')
      expect([nearIn(all, heard), byEar(all, heard)]).toEqual([undefined, []])
    })
    it('however its letters are written', async () => { expect(nearIn(await team('Sóng', 'Nhãn'), 'Nói Sóng xong chưa?'.normalize('NFD'))).toBeUndefined() })
    it('also one that has stopped', async () => {
      const [stopped, other] = await team('Sóng', 'Nhãn')
      expect(nearIn([{ ...stopped!, state: 'stopped' as const }, other!], 'Nói Sóng viết câu ngắn thôi.')).toBeUndefined()
    })
    it.each([
      ['Nói T5 viết câu ngắn thôi.', 'T5', 'Note'], ['Get T5 done for today.', 'T5', 'Docs'], ['Nhắn M5 là xong rồi.', 'M5 dock', 'Nhãn', 'Radio'],
      ['Nhắn lại Sóng là xong rồi.', 'Sóng', 'Lab'], ['Hỏi xem Sóng làm tới đâu.', 'Sóng', 'Zoom'], ['Hỏi thử Sóng xem sao.', 'Sóng', 'Thu'], ['Nhắn bé Sóng là xong rồi.', 'Sóng', 'Bee'], ['Get back to Wave about it.', 'Wave', 'Bag'],
      ['Nhắn lại bạn Sóng là xong rồi.', 'Sóng', 'Lab'], ['Hỏi lại xem Sóng xong chưa.', 'Sóng', 'Lab'], ['Hỏi thử xem Sóng làm tới đâu.', 'Sóng', 'Zoom', 'Thu'],
    ])('nor is a word before it, or one with a digit: "%s"', async (heard, ...names) => { expect(nearIn(await team(...names), heard)).toBeUndefined() })
    // Where no name is behind it, it can be one that was misheard.
    it.each([['Bảo thằng viết ngắn thôi.', 'Thắng', 'thằng'], ['Nhờ cái in lại tờ giá.', 'Kai', 'cái'], ['Bảo bé viết ngắn thôi.', 'Bay', 'bé'], ['Tell back to wait.', 'Bag', 'back']])('"%s" may be %s', async (heard, name, word) => {
      const some = await team(name, 'Sóng')
      expect(nearIn(some, heard)).toMatchObject({ word, agents: [some[0]!.id] })
    })
    it('and one that is misheard beside a word of another name is asked for all the same', async () => {
      const some = await team('Test plan', 'Garden')
      expect(nearIn(some, 'Bảo ga đờm test lại đi.')).toMatchObject({ word: 'ga đờm', agents: [some[1]!.id] })
    })
    it('what they said goes to that one, and nobody is asked about', async () => {
      await team('Sóng', 'Nhãn'); wrote = '<say></say>'; picks = ['Sóng']; order = 'Viết câu ngắn thôi.'
      expect(await say('Nói Sóng viết câu ngắn thôi.')).not.toMatch(/Nhãn/u)
      if (!got().length) { order = 'Viết câu ngắn thôi.'; await say('Ừ.') }
      expect(got()).toEqual(['Sóng']); expect(judged).toEqual([])
    })
  })
  // In a talk about Shop "Shah", "Shaw" and "Mishap" were heard for it, and each cost a question of its own.
  describe('in a talk about one of them', () => {
    const about = async (): Promise<void> => { await again(4); wrote = '<say>Shop has the list.</say>'; await say('How is Shop doing?'); seen = [] }
    it.each([['What did you just tell Shaw?', 'What did you just tell Shop?'], ['How is Shah doing?', 'How is Shop doing?'], ["What's Shaw waiting for?", "What's Shop waiting for?"], ["Read me Mishap's question.", "Read me Shop's question."], ['And what about Shaw?', 'And what about Shop?']])('"%s" asks nobody "Shop?"', async (heard, is_) => {
      await about(); expect(await say(heard)).not.toBe('Shop?')
      expect(judged).toEqual([]); if (seen.length) expect(seen.at(-1)).toContain(is_)
      if (seen.length) expect(seen.at(-1)).toContain('Your answer says its name, Shop.')
    })
    it.each(['Tell Shaw to hang the sign.', 'Ask Shah to hang the sign.', 'Can you ask Shaw to hang the sign?'])('an order goes there at once: "%s"', async (heard) => {
      await about(); wrote = '<say></say>'; picks = ['Shop']; order = 'Hang the sign.'
      const said = await say(heard)
      expect(said).toMatch(/Shop/u); expect(said).not.toContain('?')
      expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text])).toEqual([['Shop', expect.stringMatching(/^hang the sign/i)]])
      expect(devices.sends[0]!.text).not.toMatch(/sha/iu)
    })
    it('one that the talk itself brought up is that one', async () => {
      await again(4); wrote = '<say>Shop waits for a word from Shaw.</say>'; await say('How is Shop doing?'); is = false; seen = []
      await say('What did Shaw say?')
      expect(seen.at(-1)).toContain('What did Shaw say?')
    })
    // "What was my last message to Shaw?" was answered with an older one, or with "Shop?" (2027-01-01).
    it.each([['What is Shaw doing?', 'What is Shop doing?'], ['Is Shah done?', 'Is Shop done?'], ["What's Shaw waiting for?", "What's Shop waiting for?"], ['So what did Shaw do today?', 'what did Shop do today?'], ['Okay. And what did Shaw ask for?', 'what did Shop ask for?']])('and with nobody spoken of before, a question is about that one too, and the answer is to name it: "%s"', async (heard, meant) => {
      await four(); wrote = '<say>Shop has the list.</say>'
      expect(await say(heard)).toBe('Shop has the list.')
      expect(judged).toHaveLength(1); expect(seen.at(-1)).toContain(meant); expect(seen.at(-1)).toMatch(/Your answer says its name, Shop/u)
    })
    it.each(['What was my last message to Shaw?', 'What was the last thing I told Shah?', "What's the latest message I sent to Shaw?", 'What did I last ask Shaw to do?', 'Tin nhắn cuối của tôi cho Shaw là gì?'])('what went to one is told from the record, with its name, and no model looks at the word: "%s"', async (heard) => {
      for (const isOver of [false, true]) {
        await four(); wrote = '<say></say>'
        for (const message of ['Hang the sign.', 'Count the chairs.']) { picks = ['Shop']; order = message; await say(`Tell Shop to ${message[0]!.toLowerCase()}${message.slice(1)}`) }
        if (isOver) { talk.line({ over: 'silence' }); clock += 600_000; talk.line({ touch: 'talk' }) }
        judged = []; seen = []; wrote = '<say>I have no idea.</say>'
        expect(await say(heard)).toMatch(/Shop.*count the chairs/iu)
        expect([judged, seen]).toEqual([[], []])
      }
    })
    // An order behind a question, or a word about telling somebody, is no question alone: with the name put in, the order would go by sound.
    it.each([
      "What's next? Tell Shaw to hang the sign.", 'Is Shaw done? Tell him to hang the sign.', 'Did you ask Shaw to hang the sign? If not, do it.', "Why don't you ask Shaw to hang the sign?", 'Is Shaw done, and if so have it hang the sign?', 'Is Shaw done, tell him to hang the sign.', 'Is Shaw done, and can it hang the sign?', 'Is Shaw done and can it hang the sign?',
      'Did you tell Shaw about dinner?', 'Shaw làm xong chưa? Xong thì bảo nó treo bảng lên.',
    ])('and where more than a question may be in it, the name is asked for: "%s"', async (heard) => {
      await four(); wrote = '<say></say>'; picks = ['Shop']; order = 'Hang the sign.'
      expect([await say(heard), devices.sends]).toEqual(['Shop?', []])
    })
    it('and where its question is before them, the answer is to name it too', async () => {
      await four(); wrote = '<say>Shop has the list.</say>'
      const shop = all[1]!, question = 'Hang the sign on the left?'
      const d = decisions.add({ kind: 'ship', agent: shop.id, message: reader.write(shop, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
      talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > 0)
      seen = []; await say('What did Shaw say about the chairs?')
      expect(seen.at(-1)).toContain('Your answer says its name, Shop.')
    })
    it.each(['Send my last message to Shaw.', 'Tell Shaw what my last message was.'])('and an order is taken for that one no sooner than before: "%s"', async (heard) => {
      await four(); wrote = '<say></say>'; await say(heard)
      expect(devices.sends).toEqual([])
    })
  })
  // "Tell Shop to draft a sign." was asked back, as the recognizer had a doubt about "Shop".
  // And a doubt about any other word is no reason to ask either: "Told garden: …" says the very words that went, and they can put them right (2027-01-02).
  describe('an order with a word that the recognizer doubts', () => {
    const tells = async (heard: string, name: string, message: string, unsure: string[]): Promise<[string, string[]]> => {
      await four(); wrote = '<say></say>'; picks = [name]; order = message; doubt = unsure
      const said = await say(heard); doubt = undefined
      return [said, got()]
    }
    it.each([
      ['Ask Garden for a four word sign for the rose tunnel.', 'Garden', 'Write a four word sign for the rose tunnel.', ['four'], /^Told Garden: write a four word sign for the rose tunnel\.$/],
      ['Tell Docs the first train leaves at ten, sorry, ten twenty.', 'Docs', 'The first train leaves at ten twenty.', ['twenty.'], /^Told Docs: the first train leaves at ten twenty\.$/],
      ['Tell Docs the first train leaves at ten, sorry, ten twenty.', 'Docs', 'The first train leaves at ten twenty.', ['sorry,', 'ten', 'twenty.'], /^Told Docs: .*ten twenty/],
      ['Tell Shop to draft a sign for the market.', 'Shop', 'Draft a sign for the market.', ['Shop'], /^Told Shop: /], ['Tell Shop to draft a sign for the market.', 'Shop', 'Draft a sign for the market.', ['Shop', 'market.'], /^Told Shop: /],
      ['Tell Shop to cut 60 tickets.', 'Shop', 'Cut 60 tickets.', ['60'], /^Told Shop: cut 60 tickets\.$/], ['Tell Bakery not to use the old font.', 'Bakery', 'Do not use the old font.', ['not'], /^Told Bakery: /],
      ['Nhắn Shop cắt sáu mươi tấm vé.', 'Shop', 'Cắt sáu mươi tấm vé.', ['sáu', 'mươi'], /Shop.*sáu mươi tấm vé/],
    ])('"%s", told to %s, goes at once, and they hear the words that went: "%s", doubted %j', async (heard, name, message, unsure, says) => {
      expect(await tells(heard, name, message, unsure)).toEqual([expect.stringMatching(says), [name]])
    })
    it('is read back with that word where it cannot be taken back', async () => {
      await four(); lasts = true; wrote = '<say></say>'; picks = ['Shop']; order = 'Delete the forty old photos.'; doubt = ['forty']
      const said = await say('Tell Shop to delete the forty old photos.'); doubt = undefined
      expect([said, got()]).toEqual([expect.stringMatching(/Shop.*delete the forty old photos\?$/i), []])
    })
    it('is read back where every word of it is doubted, as some may be missing', async () => {
      const heard = 'Tell Shop to draft a sign for the market.'
      expect(await tells(heard, 'Shop', 'Draft a sign for the market.', heard.split(' '))).toEqual([expect.stringMatching(/\?$/), []])
    })
    it('is read back where the doubted word may be the name', async () => {
      is = false
      expect(await tells('Tell the shock to draft a sign for the market.', 'Shop', 'Draft a sign for the market.', ['shock'])).toEqual([expect.stringMatching(/Shop.*\?$/), []])
    })
    it('goes with the name alone to "Which one?"', async () => {
      await four(); wrote = '<say>Which one, Docs or Shop?</say>'; doubt = ['60']; await say('Tell them to cut 60 tickets.'); doubt = undefined
      wrote = '<say></say>'; picks = ['Shop']; order = 'Cut 60 tickets.'
      expect([await say('Shop.'), got()]).toEqual([expect.stringMatching(/^Told Shop: cut 60 tickets\.$/), ['Shop']])
    })
  })
  // It went at once to whoever the word is written as, and that is the one place where one misheard name is another's (2027-01-01).
  it.each([['Otter', 'Order'], ['Shop', 'Ship'], ['Dock', 'Docs']])('a doubted %s is read back with the name where %s is open too, and their yes sends it', async (name, other) => {
    await again(0); for (const one of [name, other, 'Garden']) reader.write(reader.add(one), 'agent', 'I am at it now.')
    wrote = '<say></say>'; order = 'Print the menu.'; picks = [name]; doubt = [name]
    talk.line({ perhaps: { id: `t${voices + 1}`, text: `Tell ${name} to print the menu` } })
    const said = await say(`Tell ${name} to print the menu.`); doubt = undefined
    expect([said, got()]).toEqual([expect.stringMatching(new RegExp(`${name}.*print the menu\\?$`, 'iu')), []])
    await say('Yes.')
    expect(got()).toEqual([name])
  })
  // The name alone was read as a yes, or as a no to all of it: one of two that sound alike would have had what was for the other.
  it.each(['Order.', 'No, Order.', 'No, tell Order.', 'No, I said Order.', 'Không, Order.'])('and "%s" to that is asked for that one, and sent to it with their yes', async (words) => {
    await again(0); for (const one of ['Otter', 'Order', 'Garden']) reader.write(reader.add(one), 'agent', 'I am at it now.')
    wrote = '<say></say>'; order = 'Print the menu.'; picks = ['Otter']; doubt = ['Otter']
    await say('Tell Otter to print the menu.'); doubt = undefined
    expect([await say(words), got()]).toEqual([expect.stringMatching(/Order.*print the menu.*\?$/iu), []])
    await say('Yes.')
    expect(got()).toEqual(['Order'])
  })
  it.each([['Print it.', undefined], ['Order too.', undefined], ['Also Order.', undefined], ['No, Order said so.', undefined], ['Order?', undefined], ['No, Otter.', undefined], ['Order and Garden.', undefined], ['Order.', 'Order'], ['No, tell Order instead.', 'Order']])('"%s" names %s alone, and no other', (words, name) => {
    const some = ['Otter', 'Order', 'Garden', 'Print'].map((one) => reader.add(one))
    expect(onlyOther(words, some, [some[0]!.id])).toEqual(name === undefined ? undefined : { agents: [some[1]!.id], isPlain: false })
  })
  it('and a bare no sends nothing', async () => {
    await again(0); for (const one of ['Otter', 'Order', 'Garden']) reader.write(reader.add(one), 'agent', 'I am at it now.')
    wrote = '<say></say>'; order = 'Print the menu.'; picks = ['Otter']; doubt = ['Otter']
    await say('Tell Otter to print the menu.'); doubt = undefined; await say('No.')
    expect(got()).toEqual([])
  })
  it.each([['no doubt about it', 'Otter', undefined], ['a doubt about one that none sounds like', 'Garden', ['Garden']], ['a doubt about one of which another has the number alone', 'Painter7', ['Painter7']]])('and with %s it goes at once as before', async (_, who, unsure) => {
    await again(0); for (const one of ['Otter', 'Order', 'Garden', 'Painter7', 'Painter12']) reader.write(reader.add(one), 'agent', 'I am at it now.')
    wrote = '<say></say>'; order = 'Print the menu.'; picks = [who]; doubt = unsure
    await say(`Tell ${who} to print the menu.`); doubt = undefined
    expect(got()).toEqual([who])
  })
  it('one that has stopped is no other one that sounds like it', async () => {
    await again(4); const some = [...all, { ...reader.add('Dock'), state: 'stopped' as const }]
    expect(nearIn(some, 'Tell Dock to wait.')).toBeUndefined(); expect(nearIn(some, 'Dock đang làm gì?')).toBeUndefined()
  })
  it.each(['Docs, wait for Jorge.', 'Tell Docs to ask Jorge for the list.', 'Ask Shop whether Jorge said yes.', 'Nhờ Shop hỏi Rốp xem sao.'])('"%s" names one already: whoever else is in it is theirs', (heard) => { expect(nearIn(all, heard)).toBeUndefined() })
  it.each(['Tell Linh to come up.', 'Nhắn mẹ tối nay về trễ.', 'Tell the kids to wait.', 'Hỏi xem mấy giờ rồi.', 'Nhắn lại câu đó đi.', 'Tell Tim I am late.', 'Tell John to come up.'])('"%s" is for nobody here, and no agent is asked about', async (heard) => {
    await four()
    expect(await say(heard)).not.toMatch(/^(?:Docs|Shop|Garden|Bakery)\b.*\?$/u)
    expect(got()).toEqual([])
  })
})
describe('a question about a name that is none here, and sounds like one', () => {
  it.each([['Rốp nhận được tin chưa?', 'Docs'], ['What did Jorge say?', 'Docs'], ['Xót đang làm gì vậy?', 'Shop'], ['Ga đơn cần thêm gì?', 'Garden'], ['Bay Keri vừa nói gì?', 'Bakery'], ['Is shock done?', 'Shop']])('"%s" with nobody spoken of is about %s, and answered at once', async (heard, name) => {
    await four(); seen = []; wrote = '<say>It has it since nine.</say>'
    const said = await say(heard)
    expect(said).not.toMatch(/\?|no agent/u); expect(said).toMatch(/\S/u); expect(got()).toEqual([])
    if (said === 'It has it since nine.') expect(seen.some((one) => one.includes(heard.replace(/Rốp|Jorge|Xót|Ga đơn|Bay Keri|shock/u, name)))).toBe(true)
  })
  it.each(['Hỏi by Curry đổi bột chưa.', 'Ask big cherry whether the bread is out.', 'Can you ask big cherry if the bread is out?'])('"%s" has somebody asked, and the name is asked for', async (heard) => { await four(); expect(await say(heard)).toBe('Bakery?'); expect(got()).toEqual([]) })
})
describe('a word of its own that sounds like a name', () => {
  it.each(['Đốt xong rồi.', 'Đọc xong chưa?', 'Bảo đọc lại tờ giá đi.', 'Kêu sốt cao quá đi.', 'What does soap do?'])('"%s" is asked of the model, and is left as it is', async (heard) => {
    await four(); is = false; seen = []; wrote = '<say>Yes.</say>'
    expect(await say(heard)).not.toMatch(/Docs|Shop/u)
    expect(judged).toHaveLength(1)
    expect(seen.some((one) => /(?:Docs|Shop) (?:xong|lại|cao|do)/u.test(one))).toBe(false)
  })
  it('where nobody could say in time none of them is asked for: whom to tell is, and what is written as no name goes on as it was said', async () => {
    await four(); is = undefined
    expect(await say('Bảo Rốp in lại tờ giá.')).toBe('Nhắn cho ai đây?')
    await again(4); is = undefined; seen = []; await say('Bảo rốp in lại tờ giá.')
    expect(seen.some((one) => one.includes('Bảo rốp in lại tờ giá.'))).toBe(true)
    expect(got()).toEqual([])
  })
  it('what sounds like no agent is asked of no model', async () => {
    await four(); await say('Bảo con mèo xuống đi.')
    expect(judged).toEqual([])
  })
})
describe('in small letters, and split in two', () => {
  it.each([['Nhờ do xem lại bảng màu.', 'Docs'], ['Kêu sót đóng cái hộp lại.', 'Shop'], ['Bảo ga đờm hái cà chua đi.', 'Garden'], ['Ga đơn muốn hỏi gì?', undefined], ['Hỏi by Curry đổi bột chưa.', 'Bakery']])('"%s" is asked for as %s', async (heard, name) => {
    await four()
    if (name) expect(await say(heard)).toBe(`${name}?`)
    else expect(nearIn(all, heard)).toBeUndefined()
    expect(got()).toEqual([])
  })
  it('a yes to that sends their words with the name in them', async () => {
    await four(); await say('Bảo ga đờm hái cà chua đi.')
    wrote = '<say></say>'; picks = ['Garden']; order = 'Hái cà chua đi.'; await say('Ừ.')
    expect(got()).toEqual(['Garden']); expect(devices.sends[0]!.text).toBe('Hái cà chua đi')
  })
  it('how sure the model has to be goes by how much of the name was heard', async () => {
    await four()
    const bar = (heard: string): number => barOf(nearIn(all, heard)!)
    expect(bar('Kêu sót đóng cái hộp lại.')).toBeGreaterThan(bar('Bảo ga đờm hái cà chua đi.'))
    expect(bar('Bảo ga đờm hái cà chua đi.')).toBeGreaterThan(bar('Bay Keri vừa nói gì?'))
    expect(bar('Bảo Rốp in lại tờ giá.')).toBe(bar('Bay Keri vừa nói gì?'))
  })
  it('a name is held against as many parts as were heard', () => {
    expect(heardAs('ga đơn', 'Garden')).toBeGreaterThan(0.8); expect(heardAs('gia đình', 'Garden')).toBeLessThan(0.72); expect(heardAs('ga', 'Garden')).toBeLessThan(0.72)
    // Of two agents alone, neither a bakery.
    expect(nearIn(all, 'Bay Keri vừa nói gì?')).toBeUndefined()
  })
})
describe('in English', () => {
  it.each([['Is the chair done?', undefined], ['When is share done?', 'Shop'], ['Any news from ducks?', 'Docs'], ['Is shock done?', 'Shop'], ['Fine, and tell Dux.', 'Docs'], ['Let shut know I said so.', 'Shop'], ['Ask big cherry for the price.', 'Bakery'], ['Is Schacht still busy?', 'Shop']])('"%s" has a word that sounds like %s', async (heard, name) => {
    await four()
    expect(nearIn(all, heard)?.agents.map((id) => reader.agent(id)!.name)).toEqual(name && [name])
  })
  it.each(['Read me shops question.', 'What does that do?', 'What did she say about it?', 'Docs, get it ready for Jorge.', 'Tell me a story.', 'Yes, send the parcel to Mia and Jo.', 'No, get the blue one for Jorge.'])('"%s" costs no look by the model', async (heard) => {
    await four()
    expect(nearIn(all, heard)).toBeUndefined()
  })
  it.each(['Tell Shawn to come up.', 'What did Doug want?'])('"%s" is about somebody they know, where nobody could say in time', async (heard) => {
    await four(); is = undefined
    expect(nearIn(all, heard)).toBeDefined()
    expect(await say(heard)).not.toMatch(/^(?:Docs|Shop|Garden|Bakery)\?$/u)
    expect(judged).toHaveLength(1)
  })
  it('a syllable needs less there than in Vietnamese', async () => {
    await four()
    expect(barOf(nearIn(all, 'Is shock done?')!)).toBeLessThan(barOf(nearIn(all, 'Kêu sót đóng cái hộp lại.')!))
  })
})
describe('told to do something without a "to"', () => {
  it.each([['Have shot sort the labels.', 'Shop'], ['Have ducks print the list again', 'Docs'], ['Let sharp wrap the parcels.', 'Shop'], ['Please have guarding cover the pots.', 'Garden'], ['Okay, ask dux check the prices.', 'Docs'], ['Can you have shop sort the labels?', undefined],
    ['Have you sorted the labels?', undefined], ['I have ducks in the yard.', undefined], ['Let me see the list.', undefined], ['Get ducks from the market.', undefined], ['Have Docs ask Jorge for the list.', undefined]])('"%s" has a word that sounds like %s', async (heard, name) => {
    await four()
    expect(nearIn(all, heard)?.agents.map((id) => reader.agent(id)!.name)).toEqual(name && [name])
  })
  it('a yes to that sends their words with the name in them', async () => {
    await four(); expect(await say('Have shot sort the labels.')).toBe('Shop?')
    wrote = '<say></say>'; picks = ['Shop']; order = 'Sort the labels.'; await say('Yes.')
    expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text])).toEqual([['Shop', expect.stringMatching(/sort the labels/i)]])
  })
})
// The model reads a name that nobody has, and asks by itself. Their yes got "Shall I tell Garden: water the pots?", a second question for one order (2026-12-31).
describe('the model asks by itself whether that one is meant', () => {
  const ASKS = 'Nobody here is called Gavin, do you mean Garden?'
  const asked = async (said = ASKS, heard = 'Tell Gavin to water the pots. They look dry.'): Promise<string> => { await four(); is = false; wrote = `<say>${said}</say>`; const heardBack = await say(heard); wrote = '<say></say>'; picks = ['Garden']; order = 'Water the pots.'; return heardBack }
  it.each([[ASKS, 'Yes.'], [ASKS, 'Garden.'], ['Which one is Gavin, Garden?', 'Yes, please.'], ['Who is Gavin? Garden, or somebody I have not met?', 'Yes.'], ['Do you mean Garden?', 'Yeah.']])('"%s", and "%s" takes the order along', async (said, yes) => {
    expect([await asked(said), got()]).toEqual([said, []])
    await say(yes)
    expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text])).toEqual([['Garden', expect.stringMatching(/water the pots/i)]])
  })
  it('a no sends nothing', async () => { await asked(); order = ''; await say('No.'); expect(got()).toEqual([]) })
  it('what cannot be taken back is still read back after that', async () => {
    await asked(ASKS, 'Tell Gavin to delete the old photos. They are blurry.'); lasts = true; order = 'Delete the old photos.'
    expect(await say('Yes.')).toMatch(/delete the old photos\?/i)
    expect(got()).toEqual([])
  })
  it.each(['Do you mean Garden or Shop?', 'Is somebody called Gavin here?', 'Garden waters the pots at six, is that what you mean?'])('"%s" is no such question, and a yes to it sends nothing at once', async (said) => {
    await asked(said); await say('Yes.')
    expect(got()).toEqual([])
  })
})

// "Ask Mia about it.", to an agent's question, was met with "Menu?", and nothing but a yes was understood after that: the order was lost, and said again it was asked again.
describe('a name that is not the one Chief asks for', () => {
  const asks = async (isName = true): Promise<string> => {
    await again(0); is = isName
    const [price] = [reader.add('Price page'), reader.add('Menu')], question = 'Raise the price of the soup?'
    const d = decisions.add({ kind: 'ship', agent: price!.id, message: reader.write(price!, 'agent', question).n, question, options: ['Raise it', 'Keep it'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
    const from = devices.clips.length
    talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    return await say('Ask Mia about it.')
  }
  it('with no such doubt it goes to who had asked', async () => {
    await asks(false)
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual([expect.stringMatching(/ask Mia about it/i)]); expect(got()).toEqual(['Price page'])
  })
  it.each(['No.', 'No, Mia.', 'No, I said Mia.', 'No, ask Mia about it.', 'Ask Mia about it.', 'Not Menu.', 'No, not Menu, Mia.', 'Không phải Menu.', 'Không, Mia mà.'])('"%s" to "Menu?" has what they had said go on as it was, and nobody asks again', async (words) => {
    expect(await asks()).toBe('Menu?')
    await say(words)
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual([expect.stringMatching(/^ask Mia about it/i)]); expect(got()).toEqual(['Price page'])
    const n = judged.length
    expect(await say('Tell Mia that the soup is hot.')).not.toBe('Menu?')
    expect([n, judged.length]).toEqual([1, 1])
  })
  it('and what was asked before it is before them again: the model has it with their words', async () => {
    await again(0); const [price] = [reader.add('Price page'), reader.add('Menu')]; reader.write(price!, 'agent', 'The soup costs four now.')
    wrote = '<say>Four for the soup. Is that too much?</say>'; await say('What does the soup cost?')
    wrote = '<say>I see.</say>'; expect(await say('Ask Mia about it.')).toBe('Menu?')
    seen = []; await say('No.')
    expect(seen[0]).toContain('Ask Mia about it.'); expect(seen[0]).toContain('Is that too much?')
  })
  it('a yes has it with that name, as ever', async () => {
    await asks(); seen = []; wrote = '<say></say>'; await say('Yes.')
    expect([...seen, ...devices.sends.map(({ text }) => text)].join()).toContain('Ask Menu about it.')
  })
  it.each([['Không.', 'Nhờ Jorge viết lời cảm ơn cho khách.'], ['No, Jorge.', 'Tell Jorge to write the thank-you note.']])('and with no question before them "%s" has it answered as it was said', async (no, heard) => {
    await four(); expect(await say(heard)).toBe('Docs?')
    seen = []; await say(no)
    expect(seen.some((one) => one.includes(heard))).toBe(true)
    expect(got()).toEqual([])
  })
  it('in the next talk it may be that name again', async () => {
    await four(); await say('Tell Jorge to write the thank-you note.'); await say('No.')
    talk.line({ over: 'silence' }); clock += 60_000; talk.line({ touch: 'talk' })
    picks = ['Docs']; order = 'Write the thank-you note.'
    expect(await say('Tell Jorge to write the thank-you note.')).toBe('Docs?'); expect(got()).toEqual([])
  })
  it('nor is a question about that name one about the agent after a no', async () => {
    await four(); await say('Tell Jorge to write the thank-you note.'); await say('No.'); seen = []
    await say('What did Jorge say?'); expect(seen.join(' ')).not.toContain('What did Docs say')
  })
})
// "Harper" was Harbor for code, and "Gordon" Garden: the order went there, and nobody had asked (2026-12-31).
describe('a name that is not theirs letter for letter is asked for once, and never sent on its own', () => {
  const near = (heard: string): string[] | undefined => nearIn(all, heard)?.agents.map((id) => reader.agent(id)!.name)
  it.each([['Tell Gordon to water the pots.', 'Garden'], ['Tell Bakary to order flour.', 'Bakery'], ['Ask dogs to print the list.', 'Docs'], ['Remind Gardan to lock the shed.', 'Garden'], ['Tell the Gordon to water the pots.', 'Garden']])('"%s" asks "%s?", whatever the model thinks of the word, and a yes sends it', async (heard, name) => {
    await four(); is = false; picks = [name]; order = heard.replace(/^.*? to /u, '')
    expect([await say(heard), got()]).toEqual([`${name}?`, []])
    wrote = '<say></say>'; await say('Yes.')
    expect(got()).toEqual([name]); expect(devices.sends).toHaveLength(1)
  })
  it('and a no sends nothing', async () => { await four(); await say('Tell Gordon to water the pots.'); wrote = '<say></say>'; await say('No.'); expect(got()).toEqual([]) })
  it('nor beside one that is right', async () => { await four(); expect(near('Tell Shop and Gordon to lock up.')).toEqual(['Garden']); expect(near('Tell Gordon and Shop to lock up.')).toEqual(['Garden']) })
  it.each(['Tell Garden to water the pots.', 'Tell the garden to water the pots.', "Read me Garden's question.", 'Tell gardens to lock up.', 'Tell Doc to print it.', 'Tell Shop to ask Gordon for the key.', 'Tell the garden agent to lock up.'])('"%s" has the name, and asks for none', async (heard) => { await four(); expect(near(heard)).toBeUndefined() })
  it('a name of more words is right by any of its own, and by them run together', async () => {
    await four(); const some = [reader.add('Seed orders 2'), reader.add('PaperLantern')], asked = (heard: string): string[] | undefined => nearIn(some, heard)?.agents.map((id) => reader.agent(id)!.name)
    for (const heard of ['Tell seed orders two to wait.', 'Tell the seed orders to wait.', 'Tell paper lantern to wait.']) expect(asked(heard)).toBeUndefined()
    expect(asked('Tell paper lanten to wait.')).toEqual(['PaperLantern'])
  })
  it('nor does it go there after a no, though the model picks it once more', async () => {
    await four(); await say('Tell Gordon to water the pots.'); picks = ['Garden']; order = 'Water the pots.'; wrote = '<say></say>'
    await say('No.'); expect(got()).toEqual([])
  })
  it('nor one that only comes near, where no model could say what it is', async () => {
    await four(); is = undefined; picks = ['Garden']; order = 'Water the pots.'; wrote = '<say></say>'
    await say('Tell Gavin to water the pots.'); expect(got()).toEqual([])
  })
  it('a question sends nothing, and is not asked back', async () => { await four(); expect(near('What did Gordan say?')).toBeUndefined() })
  // "Shop?" "Yes." "Should I ask Shop to take down the old banner?" were two questions for one order (2026-12-31).
  describe('with an act that cannot be taken back', () => {
    const asks = async (heard: string): Promise<string> => { await four(); lasts = true; const said = await say(heard); wrote = '<say></say>'; return said }
    it.each(['Tell Gordon to delete the old photos.', 'Please tell the Gordon to delete the old photos.', 'Have Gordon delete the old photos.', 'Tell Jorge to delete the old photos.'])('"%s" is one question, with both in it, and a yes to it sends just that', async (heard) => {
      const name = heard.includes('Jorge') ? 'Docs' : 'Garden'
      expect([await asks(heard), got()]).toEqual([`Should I ask ${name} to delete the old photos?`, []])
      await say('Yes.')
      expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text])).toEqual([[name, expect.stringMatching(/^delete the old photos/i)]])
    })
    it.each(['No.', 'No, not Garden.', 'Hmm.'])('and "%s" sends nothing', async (words) => { await asks('Tell Gordon to delete the old photos.'); await say(words); expect(got()).toEqual([]) })
    it.each(['Tell Gordon not to delete the photos.', 'Tell Gordon and Shop to delete the old photos.', 'Tell Gordon to delete the old photos. And what did Shop say?'])('what code cannot say back whole, "%s", has the name asked for alone', async (heard) => { expect(await asks(heard)).toBe('Garden?') })
    it('and one that takes nothing away as well', async () => { expect(await asks('Tell Gordon to water the pots.')).toBe('Garden?') })
  })
})

// "I didn't send "No". Could you say the whole message again?" came to that, and once the same question again (2026-12-31).
// "Docs?" "Yes, Docs." "Shall I tell Docs: move lunch to one?" was half a minute for one clear order (2026-12-31).
describe('a name that sounds like one of theirs costs one question at most', () => {
  const spokenOf = async (heard = 'What is Garden doing?', said = 'Garden waters the pots.'): Promise<void> => { await four(); wrote = `<say>${said}</say>`; await say(heard); wrote = '<say></say>' }
  const ordered = (name: string, words: string): void => { picks = [name]; order = words }
  const unsure = async (): Promise<'unsure'> => 'unsure', late = async (): Promise<undefined> => undefined
  it.each<[string, string, typeof judges]>([['Yes.', 'nobody can tell whether it is wanted now', { settles: unsure }], ['Yes, Garden.', 'nobody can tell whether it is wanted now', { settles: unsure }], ['Garden.', 'nobody can tell whether it is wanted now', { settles: unsure }],
    ['Yes, Garden.', 'nobody can tell whether it is so', { fits: late }], ['Yes, please.', 'all of them are late', { settles: unsure, fits: late }]])('"%s" to it sends the order, where %s', async (yes, _, its) => {
    await four(); expect(await say('Tell Gordon to move the pots to the shed.')).toBe('Garden?')
    judges = its; wrote = '<say></say>'; ordered('Garden', 'Move the pots to the shed.')
    expect(await say(yes)).toMatch(/^Told Garden: [^.]+\.$/)
    expect([got(), devices.sends.length]).toEqual([['Garden'], 1]); expect(devices.sends[0]!.text).toMatch(/move the pots to the shed/i)
  })
  it.each(['Garden, but tomorrow.', 'Yes, but not today.', 'Yes, Garden, but tomorrow.', 'Yes, only the red ones.', 'Garden, not today.', 'Garden tomorrow.'])('"%s" to it loses none of what they add', async (words) => {
    await four(); await say('Tell Gordon to move the pots to the shed.'); wrote = '<say>What do you mean?</say>'
    const said = await say(words), limit = /tomorrow|not today|red ones/i.exec(words)![0]
    // It goes with the order, or nothing goes and they are asked.
    if (devices.sends.length) expect(devices.sends.map(({ text }) => text)).toEqual([expect.stringContaining(limit)])
    else expect(said).toContain('?')
    expect(devices.sends).toHaveLength(words === 'Garden, not today.' ? 0 : 1)
  })
  it('nor where the model has the order', async () => {
    await four(); expect(await say('Tell Gordon to move the pots to the shed. They look dry.')).toBe('Garden?'); seen = []
    await say('Garden, but tomorrow.'); expect(seen.join(' ')).toContain('Tell Garden to move the pots to the shed. They look dry. But tomorrow.')
  })
  it('another named instead has it, and nobody else', async () => {
    await four(); await say('Tell Gordon to move the pots to the shed.'); judges = { settles: unsure }; wrote = '<say></say>'; ordered('Shop', 'Move the pots to the shed.')
    await say('No, Shop.'); expect(got()).toEqual(['Shop'])
  })
  it.each([['Tell Gordon to delete the old photos.', { lasts: async () => true }], ['Tell Gordon to delete the old photos. They are blurry.', { lasts: async () => true }], ['Tell Gordon to move the pots to the shed.', { lasts: late }]])('"%s" is asked with the name and the order in one, where it may not be taken back', async (heard, its) => {
    await four(); judges = its; const asked = await say(heard), what = /delete the old photos|move the pots to the shed/i.exec(heard)![0]
    expect(asked).toMatch(/garden/i); expect(asked).toMatch(new RegExp(what, 'i')); expect(got()).toEqual([])
    wrote = '<say></say>'; ordered('Garden', `${what}.`); await say('Yes, Garden.')
    expect([got(), devices.sends.length]).toEqual([['Garden'], 1])
  })
  it('in a talk about that one it goes at once, and the name is said', async () => {
    await spokenOf(); ordered('Garden', 'Move the pots to the shed.')
    expect(await say('Tell Gordon to move the pots to the shed.')).toMatch(/^Told Garden: [^.]+\.$/)
    expect([got(), devices.sends.length]).toEqual([['Garden'], 1])
  })
  it('and what cannot be taken back is read back there, once', async () => {
    await spokenOf(); lasts = true; ordered('Garden', 'Delete the old photos.')
    expect(await say('Tell Gordon to delete the old photos.')).toMatch(/garden.*delete the old photos\?/i); expect(got()).toEqual([])
    await say('Yes.'); expect(got()).toEqual(['Garden'])
  })
  it('after a yes to the name it is asked for no more', async () => {
    await four(); await say('Tell Gordon to move the pots to the shed.'); wrote = '<say></say>'; ordered('Garden', 'Move the pots to the shed.'); await say('Yes.')
    ordered('Garden', 'Water the roses.'); expect(await say('Tell Gordon to water the roses.')).toMatch(/^(?!.*\?).*Garden/u); expect(devices.sends).toHaveLength(2)
  })
  it('after a no to it that name is nobody of theirs, however much they speak of the one', async () => {
    await four(); await say('Tell Gordon to move the pots to the shed.'); wrote = '<say>Who should have it?</say>'; await say('No.')
    wrote = '<say>Garden waters the pots.</say>'; await say('What is Garden doing?'); wrote = '<say></say>'; ordered('Garden', 'Water the roses.')
    await say('Tell Gordon to water the roses.'); expect(got()).toEqual([])
  })
  // Somebody they know, whose name sounds like Garden.
  it.each([['earlier in the talk', 'Gordon called about the roof.'], ['as somebody of theirs', 'My brother Gordon likes the new sign.'], ['with a question about him', 'Garden waters the pots. Did Gordon call you?']])('a name that they spoke of %s goes to no agent, though they speak of Garden', async (_, earlier) => {
    await spokenOf(); wrote = '<say>I see.</say>'; await say(earlier); wrote = '<say></say>'; ordered('Garden', 'Move the pots to the shed.')
    await say('Tell Gordon to move the pots to the shed.'); expect(got()).toEqual([])
  })
  it('nor one that they speak of as somebody in that very sentence, or that Chief brought up', async () => {
    await spokenOf(); ordered('Garden', 'Move the pots to the shed.'); await say('Gordon is here. Tell Gordon to move the pots to the shed.'); expect(got()).toEqual([])
    await spokenOf('What is Garden doing?', 'Garden waits for a word from Gordon.'); ordered('Garden', 'Move the pots to the shed.'); await say('Tell Gordon to move the pots to the shed.'); expect(got()).toEqual([])
  })
  it('a name in a talk about another is asked for all the same', async () => { await spokenOf('What is Shop doing?', 'Shop paints a sign.'); expect(await say('Tell Gordon to move the pots to the shed.')).toBe('Garden?'); expect(got()).toEqual([]) })
  it('"What did you just tell Gordon?" is answered with what went to Garden', async () => {
    await four(); ordered('Garden', 'Move the pots to the shed.'); await say('Tell Garden to move the pots to the shed.'); wrote = '<say></say>'
    const said = await say('What did you just tell Gordon?')
    expect(said).toMatch(/pots/i); expect(said).not.toContain('?'); expect(devices.sends).toHaveLength(1)
  })
})
describe('a no to a question of Chief\'s own that no yes answers', () => {
  it.each([['Tell somebody to print the list.', 'Which one did you mean?'], ['Have it sorted by size.', 'Docs or Shop?'], ['Nhờ ai đó in danh sách.', 'Ý là đứa nào?']])('"%s", "%s": "No." is the end of it, and nothing goes', async (heard, asks) => {
    await four(); is = false; wrote = `<say>${asks}</say>`; expect(await say(heard)).toBe(asks)
    const no = asks.startsWith('Ý') ? 'Không.' : 'No.', n = seen.length
    wrote = '<say></say>'; picks = ['Docs']; order = 'Print the list.'
    expect([await say(no), got(), seen.length]).toEqual([no === 'No.' ? 'Noted.' : 'Ghi nhận rồi.', [], n])
  })
  it('and where the model has no word for it, they are not asked to say their "No." again', async () => {
    await four(); is = false; wrote = '<say>Is it the long one?</say>'; await say('Tell somebody to print the list.')
    wrote = '<say></say>'; order = ''
    expect([await say('No.'), got()]).toEqual(['Noted.', []])
  })
})

// "Garden" was written "George", which is as near to Docs and Shop: nobody was asked for, or the wrong one (2026-12-31).
describe('an order to a name that nobody has, and that sounds like none of theirs for sure', () => {
  const ORDER = 'Tell George to water the pots.', WHO = 'Who should I tell?'
  it.each([['no', false], ['nothing in time', undefined]])('asks who it is for, where the small model says %s, and the name alone sends their own words', async (_what, says) => {
    await four(); is = says; seen = []
    expect([await say(ORDER), got(), seen]).toEqual([WHO, [], []])
    picks = ['Garden']; order = 'Water the pots.'; await say('Garden.')
    expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text])).toEqual([['Garden', expect.stringMatching(/water the pots/i)]])
    expect(seen.some((one) => one.includes('Tell Garden to water the pots.'))).toBe(true)
  })
  it.each([['Ask Philippa to print the list.', WHO], ['Tell Philippa to stop.', 'Who should I tell to stop?'], ['Nhờ George tưới cây đi.', 'Nhắn cho ai đây?']])('"%s": "%s"', async (heard, asks) => {
    await four(); is = false
    expect([await say(heard), got()]).toEqual([asks, []])
  })
  it('a no ends it, and nothing goes', async () => {
    await four(); is = false; seen = []; await say(ORDER); picks = ['Garden']; order = 'Water the pots.'
    expect([await say('No.'), got(), seen]).toEqual(['Noted.', [], []])
  })
  it('said again it is what they said, and they are not asked twice', async () => {
    await four(); is = false; await say(ORDER); wrote = '<say>Nobody here is called George.</say>'
    expect(await say(ORDER)).toBe('Nobody here is called George.')
  })
  it.each(['Tell Mia that the soup is hot.', 'Nhắn Mia là canh nóng rồi.', 'Tell Shop to ask George for the key.', 'Tell the cook to wash up.', 'I told George to water the pots.', 'Tell Chief to be quiet.', 'Remind me to call George.'])('"%s" is asked nothing by that', async (heard) => {
    await four(); is = false; wrote = '<say>I see.</say>'
    expect(await say(heard)).not.toMatch(/^Who should I|^Nhắn cho ai/u)
  })
})
