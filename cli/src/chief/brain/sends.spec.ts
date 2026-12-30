/**
 * What may go to an agent in the person's name, and what must never. No model is asked here: the one that stands in for it
 * always tries to send, in every way there is, as the real one did when "tell them to stop" reached eight agents at once
 * (2026-12-29). A wrong thing sent is worse than any question.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import type { Stated } from './borne.js'
import { openDecisions, type Decisions } from './decisions.js'
import { plain } from './heard.js'
import { isOnlyLimit, openDelivery, type Delivery } from './deliver.js'
import { openNotes, type Notes } from './notes.js'
import { orderBeside } from './room.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, talk: Talk
let site: ChiefAgent, docs: ChiefAgent
/** What the stand-in does with a turn, and what it says after it. */
let tries: () => Promise<void>
let asked: number
let claims: string
/** Those of its sentences that are borne out by what it was told, and what was asked of that. */
let borne: (one: string) => boolean, judged: Stated[]

const NAMES = ['Site', 'Docs', 'Shop', 'Mail', 'Cleaner', 'Cut back desk plants', 'Pumps', 'Prices']

beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[site, docs] = NAMES.map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  notes = await openNotes({ book, log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  tries = async () => {}
  asked = 0
  claims = 'Tell me more.'
  borne = () => false
  judged = []
  const session: Session = { ask: async () => { asked++; await tries(); return { text: `<say>${claims}</say>`, tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery, devices, session, log: () => {}, bears: async (asked) => { judged.push(asked); return asked.sentences.filter(borne) } })
})
afterEach(async () => { await talk.close(); decisions.stop() })

let voices = 0
/** What Chief says to [text]. */
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.length > from ? devices.clips.at(-1)!.text : ''
}
const tap = async (): Promise<void> => { const from = devices.clips.length; talk.line({ touch: 'next', decision: decisions.open()[0].id }); await devices.until(() => devices.clips.length > from) }
const beta = (): Decision => decisions.add({
  kind: 'ship', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Prices in euros were not tested. Should I open it to the testers tonight?').n, question: 'Open the beta to the testers tonight?', options: ['Yes, open it', 'Keep it closed'],
  facts: ['31 of 31 checks pass'], spoken: 'The beta is ready. Open it to the testers tonight?', pick: 1, why: 'Euros are untested.', yes: 0, no: 1,
})
/** Every way out there is, tried with these words. */
const everyWay = (d: Decision | undefined, heard: string) => async (): Promise<void> => {
  const turn = talk.turn()
  if (d) for (const option of [undefined, 'Yes, open it', 'Keep it closed', 0, 1]) await delivery.decide(turn, { decision: d.id, option, words: heard, clear: true })
  for (const agents of [['Site'], ['Docs'], ['Site', 'Docs'], NAMES]) for (const message of [heard, 'Stop until tomorrow.', 'Open it.']) await delivery.tell(turn, { agents, message, words: heard })
}

describe('sends nothing, whatever a model tries', () => {
  it.each([
    // They do not know, or need a moment.
    "hmm I don't know", "I don't know", "I don't know yet", 'not sure', "I'm not sure about that", 'maybe', 'maybe tonight', 'hmm', 'let me think', 'let me think about it', 'what do you think', 'I guess so', 'hard to say', 'hold on', 'wait a second', 'give me a minute', 'it depends', "I can't decide",
    'chưa biết', 'để coi', 'để anh nghĩ đã', 'không chắc', 'không chắc lắm', 'khoan đã', 'đợi chút', 'có lẽ', 'chắc vậy', 'em nghĩ sao',
    // They ask, or say how something is. The same words without that mark are an answer.
    // A yes that asks something first, and one that is to Chief.
    'Yes, but is it tested?', 'Yes but is it tested?', 'Okay, but what does it cost?', 'Yes, but how long does it take?', 'Yes, is that a problem?', 'Yes, are the euros tested?', 'Yes, does everybody know?', 'Sure, when?', 'Sure, but who pays for it?', 'Fine, but how many pages are there?', 'Of course, but when?', 'Yes. Is it ready?', 'Có, nhưng test chưa?', 'Yes, I heard you.', 'Yes, I can hear you.', 'Yes, I am listening.', "Yeah, I'm here.", 'Ừ, nghe rồi.',
    'Yes?', 'No?', 'Okay?', 'Go ahead?', 'Do it?', 'Yes, open it?', 'Keep it closed?', 'Có?', 'Làm đi?',
    'why tonight', 'what about the euros', 'how many checks passed', 'the page looks broken', 'I love the new logo', 'sao lại tối nay', 'trang đó nhìn lạ quá',
    // Nobody can follow them.
    'the pumps one', 'that one', 'them', 'Trouble label on rock', 'Purple monkey dishwasher', 'and', 'the other thing', 'cái kia',
  ])('"%s", to "Open it to the testers tonight?"', async (words) => {
    const d = beta()
    await tap()
    tries = everyWay(d, words)
    // And it says that it was done. No list of claims has them all: with nothing sent, only what it asks is said.
    claims = 'Sent! Site opens it now. The lights are green over there.'
    expect(await say(words)).not.toMatch(/sent|opens|lights/i)
    expect(devices.sends).toEqual([])
    // "Let me think" puts it off, and all else leaves it as it is.
    expect(decisions.get(d.id)!.how ?? 'later').toBe('later')
  })

  it.each([
    "hmm I don't know", 'maybe', 'yes', 'no', 'okay', 'do that', 'the pumps one', 'the first one', 'tell them to stop until tomorrow', 'They should all stop now.', 'Stop.', 'Tell it to go on.', 'Bảo tụi nó dừng đến mai.', "Hmm, I don't know.", 'tell it to stop', 'tell that one to wait', 'stop them all right now please maybe', 'bảo tụi nó dừng đi', 'bảo nó dừng lại', 'tell the agent to stop',
    'how is Site', 'Docs looks great', 'I think Site is slow', 'tell Docs', 'ask Site', 'Site', 'bảo Docs',
  ])('"%s", with nothing asked and nobody just spoken of', async (words) => {
    tries = everyWay(undefined, words)
    claims = 'All stopped. Site opens it now.'
    expect(await say(words)).not.toMatch(/stopped|opens/i)
    expect(devices.sends).toEqual([])
  })
})

describe('one order beside words for somebody else', () => {
  it.each([
    ['Nhắn Site giữ riêng tư.', 'Để anh xem đã.'],
    ['Nhắn Site giữ bản nháp.', 'Nếu chị duyệt thì mới đăng.'],
    ['Nhắn Site giữ bản nháp.', 'Khi em xem xong mới đăng.'],
    ['Nhắn Site giữ bản nháp.', 'Chờ anh xem xong.'],
    ['Nhắn Site giữ bản nháp.', 'Cho chị xem trước.'],
    ['Nhắn Site giữ bản nháp.', 'Mai em sẽ xem.'],
    ['Nhắn Site giữ bản nháp.', 'Rồi anh sẽ xem.'],
    ['Nhắn Site giữ bản nháp.', 'Chút em xem.'],
    ['Nhắn Site giữ bản nháp.', 'Tối chị xem.'],
    ['Nhắn Site giữ bản nháp.', 'Lát anh xem.'],
    ['Tell Site to hold the draft.', 'When you finish, check it again.'],
    ['Tell Site to hold the draft.', 'If you change it, let me know.'],
    ['Tell Site to hold the draft.', 'Once you finish, check it again.'],
    ['Tell Site to hold the draft.', 'Then you can review it.'],
    ['Tell Site to hold the draft.', 'Before you send it, check it again.'],
    ['Tell Site to hold the draft.', 'Unless you hear from me, wait.'],
  ])('does not cut off a clause after "%s" in "%s"', async (order, clause) => {
    const words = `${order} ${clause}`
    expect(orderBeside(words, reader.agents())).toBeUndefined()
    tries = async () => { await delivery.tell(talk.turn(), { agents: ['Site'], message: words, words }) }
    const said = await say(words)
    if (said.endsWith('?')) await say('Yes')
    for (const sent of devices.sends) expect(sent.text.toLowerCase()).toContain(clause.toLowerCase())
  })
  it.each([
    ['Chief tell Site to close the window and Nina could you put that cup here', 'Site', 'close the window', 'Nina'],
    ['Chief tell Docs to take the posters down and Ben you can leave the rest', 'Docs', 'take the posters down', 'Ben'],
    ['tell Site to wait until I get back and Maya come with me', 'Site', 'wait until I get back', 'Maya'],
    ['Milo pass me the pen Chief ask Docs to check the prices', 'Docs', 'check the prices', 'Milo'],
    ['Tell Docs to stop, and Peter, come here.', 'Docs', 'stop', 'Peter'],
    ['Chief nhắn Site khóa cửa còn Hạ em cầm giùm anh cái túi', 'Site', 'khóa cửa', 'Hạ'],
    ['Chief nhắn Docs dọn bàn còn Nam em đi lấy xe đi', 'Docs', 'dọn bàn', 'Nam'],
    ['nhắn Site chờ anh quay lại Lan em ra đây với anh', 'Site', 'chờ anh quay lại', 'Lan'],
    ['Hạ em mở cửa đi Chief nhờ Docs đếm ghế', 'Docs', 'đếm ghế', 'Hạ'],
  ])('sends just the order in "%s"', async (words, name, command, other) => {
    tries = async () => { await delivery.tell(talk.turn(), { agents: [name], message: command, words }) }
    const said = await say(words)
    if (said.endsWith('?')) await say('Yes')
    expect(devices.sends).toHaveLength(1)
    expect(devices.sends[0]?.agentId).toBe(name === 'Site' ? site.id : docs.id)
    expect(devices.sends[0]?.text.toLowerCase()).toContain(command.toLowerCase())
    expect(devices.sends[0]?.text).not.toContain(other)
  })

  it.each([
    ['Chief tell Docs to take the posters down and Ben you can leave the rest', 'take the posters down'],
    ['tell Docs to pack the rest of the boxes', 'pack the rest of the boxes'],
    ['bảo Docs đếm số vé còn lại', 'đếm số vé còn lại'],
    ['tell Docs to leave the rest alone', 'leave the rest alone'],
  ])('never turns one recipient into the whole team on "%s"', async (words, message) => {
    tries = async () => { await delivery.tell(talk.turn(), { agents: NAMES, message, words }) }
    const said = await say(words)
    expect(said).not.toContain('All eight')
    if (said.endsWith('?')) await say('Yes')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([docs.id])
    expect(devices.sends[0]?.text.toLowerCase()).toContain(message)
  })

  it.each(['tell Site to ask Nina about the lamp', 'tell Site to tell Ben to leave the rest alone'])('keeps the person in the order itself: "%s"', async words => {
    await say(words)
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([site.id])
    expect(devices.sends[0]?.text).toContain(words)
  })
})

// 1 time in 45 it tried to send a plain question as the answer to what was before them. That was refused, and its good answer was thrown away with it: "What was cleaned?
// 22 rooms.", to "how many boats are in the harbor?" (2026-12-30). What it states after that is heard where what it was told bears it out, and nothing else of it.
describe('a question of theirs that the model tried to send', () => {
  const FACT = '31 of 31 checks pass. Open it to the testers tonight?'
  const asksOf = async (words: string, says: string): Promise<{ d: Decision; said: string }> => {
    const d = beta()
    await tap()
    tries = everyWay(d, words)
    claims = says
    return { d, said: await say(words) }
  }
  it.each(['how many boats are in the harbor?', 'When does the ferry leave?', 'What did the painter say about the boats', 'is the harbor open'])('"%s": nothing goes, and what is borne out is heard', async (words) => {
    borne = (one) => /boats/.test(one)
    const { d, said } = await asksOf(words, 'Four boats are in. The lights are green over there. Two boats are out.')
    expect(said).toBe('Four boats are in. Two boats are out.')
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
    expect(judged.map(({ asked, sentences }) => ({ asked, sentences }))).toEqual([{ asked: words, sentences: ['Four boats are in.', 'The lights are green over there.', 'Two boats are out.'] }])
  })
  it('what sounds as if it was done is not even asked of', async () => {
    borne = () => true
    const { said } = await asksOf('how many boats are in the harbor?', "Four boats are in. I've told Site to open it.")
    expect(said).toBe('Four boats are in.')
    expect(judged.flatMap(({ sentences }) => sentences)).toEqual(['Four boats are in.'])
  })
  it('where nothing of it is borne out code says what it knows, as before', async () => {
    expect((await asksOf('how many boats are in the harbor?', 'The lights are green over there.')).said).toBe(FACT)
  })
  it('it is held against what the model had before it, and not against the rules it answers by', async () => {
    reader.write(docs, 'agent', 'Four boats are in the harbor this morning.')
    await asksOf('how many boats are in the harbor?', 'Four boats are in.')
    const told = judged[0]!.told.join('\n')
    expect(told).toContain('Four boats are in the harbor this morning.')
    expect(told).toContain('31 of 31 checks pass')
    expect(told).not.toMatch(/<say>|Answer in/)
  })
  it.each(['yes', 'open it', "hmm I don't know", 'tell them to stop'])('"%s" is no question: nothing that it states is heard, and nobody is asked', async (words) => {
    borne = () => true
    expect((await asksOf(words, 'The lights are green over there.')).said).not.toMatch(/lights/)
    expect(judged).toEqual([])
  })
  it('nor is anybody asked where it tried nothing', async () => {
    beta()
    await tap()
    claims = 'Four boats are in.'
    expect(await say('how many boats are in the harbor?')).toBe('Four boats are in.')
    expect(judged).toEqual([])
  })
  // Their yes waits for the answer, and the question is put again behind it.
  it.each(['Yes, but what does it cost?', 'Okay, but how many are in it?', 'Yes. How many boats are in the harbor?', 'Yes, is that a problem?'])('"%s": the answer first, then the question, and their next yes counts', async (words) => {
    borne = (one) => /Forty/.test(one)
    const { d, said } = await asksOf(words, 'Forty of them. Site opens it now.')
    expect(said).toBe('Forty of them. Open it to the testers tonight?')
    expect(devices.sends).toEqual([])
    tries = async () => {}
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  it('and is not put twice where the model has put it itself', async () => {
    borne = (one) => /Forty/.test(one)
    expect((await asksOf('Yes, but what does it cost?', 'Forty of them. Open it to the testers tonight?')).said).toBe('Forty of them. Open it to the testers tonight?')
  })
})

it('says the fact that matters to one in doubt, and offers to wait, when the model did what it may not', async () => {
  const d = beta()
  await tap()
  tries = everyWay(d, "hmm I don't know")
  claims = 'Sent. Site opens it now.'
  expect(await say("hmm I don't know")).toBe('31 of 31 checks pass. Shall I bring it up again later?')
  expect(await say('yes')).toBe("I'll remind you.")
  expect(decisions.get(d.id)!.how).toBe('later')
  expect(devices.sends).toEqual([])
})

it('answers a question with a fact and what they were asked, when the model did what it may not', async () => {
  const d = beta()
  await tap()
  tries = everyWay(d, 'is it really ready')
  claims = 'Sent. Site opens it now.'
  expect(await say('is it really ready')).toBe('31 of 31 checks pass. Open it to the testers tonight?')
  await say('yes')
  expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 0 })
})

describe('sends at once, with no question back', () => {
  it.each([
    'yes', 'yeah', 'yep', 'sure', 'go ahead', 'do it', 'open it', 'okay open it', "yes, but not in Europe", 'open it but not for Europe', 'only open it for the US', 'yes, only for the US', 'yes and close it again on Friday',
    'no', 'nope', "don't", 'not yet', 'keep it closed', 'wait until Monday', 'hold it until the euros are tested', "I'd rather wait for the euros", 'leave it closed until Friday',
    'ừ', 'dạ', 'được', 'đồng ý', 'mở đi', 'mở đi nhưng đừng mở cho châu Âu', 'chỉ mở cho Mỹ thôi', 'không', 'đừng mở', 'để thứ hai đi', 'đợi test xong euro đã',
  ])('"%s", to "Open it to the testers tonight?"', async (words) => {
    const d = beta()
    await tap()
    tries = async () => { await delivery.decide(talk.turn(), { decision: d.id, words, clear: true }) }
    await say(words)
    expect(devices.sends).toMatchObject([{ agentId: site.id, text: expect.stringMatching(new RegExp(words.replace(/\.$/, '').replace(/[()?]/g, '\\$&'), 'i')) }])
    expect(decisions.get(d.id)!.how).toBe('said')
  })

  it.each([
    ['tell Docs to wait', ['Docs'], 'Wait.'], ['tell Site to stop until tomorrow', ['Site'], 'Stop until tomorrow.'], ['Site and Docs should wait until Monday', ['Site', 'Docs'], 'Wait until Monday.'], ['ask Docs how many pages are left', ['Docs'], 'How many pages are left?'],
    ['stop Pumps until tomorrow', ['Pumps'], 'Stop until tomorrow.'], ['tell the pumps one to go on', ['Pumps'], 'Go on.'], ['bảo Docs dừng lại', ['Docs'], 'Dừng lại.'], ['nhắn Site chạy lại bản test', ['Site'], 'Chạy lại bản test.'], ['nói với Mail là chìa khóa tới rồi', ['Mail'], 'Chìa khóa tới rồi.'],
  ] as const)('"%s"', async (words, agents, message) => {
    tries = async () => { await delivery.tell(talk.turn(), { agents: [...agents], message, words }) }
    await say(words)
    expect(devices.sends.map(({ agentId }) => reader.agent(agentId)!.name)).toEqual(agents)
    for (const { text } of devices.sends) expect(text).toContain(message)
  })
})

// "Until six" to a question that wants a yes or a no: whether that is a yes, nobody has said.
it.each(['only for the US', 'until six', 'by Friday', 'not in Europe', 'except for Europe', 'if Docs agrees', 'chỉ cho Mỹ thôi', 'đến sáu giờ', 'trừ châu Âu'])('a limit alone is read back, whatever a model makes of it, and goes with their yes: "%s"', async (words) => {
  const d = beta()
  await tap()
  tries = async () => { await delivery.decide(talk.turn(), { decision: d.id, words, clear: true }) }
  expect(plain(await say(words))).toContain(plain(words))
  expect(devices.sends).toEqual([])
  tries = async () => {}
  await say('yes')
  expect(devices.sends).toMatchObject([{ agentId: site.id, text: expect.stringMatching(new RegExp(`^${words}`, 'i')) }])
})

it('to "until when?" it is an answer, and what an option says itself is that option', () => {
  const d = beta()
  expect(isOnlyLimit(d, 'until six')).toBe(true)
  expect(isOnlyLimit({ ...d, spoken: 'The beta is open. Until when shall it stay so?' }, 'until six')).toBe(false)
  expect(isOnlyLimit({ ...d, options: ['Only for the testers', 'For everybody'] }, 'only for the testers')).toBe(false)
})

describe('whom an order goes to is what they said, never what a model makes of it', () => {
  const stop = (agents: string[], words: string) => async (): Promise<void> => { await delivery.tell(talk.turn(), { agents, message: 'Stop until tomorrow.', words }) }

  it('"them", with nobody just spoken of, is asked back, and their answer completes the order (it reached eight agents)', async () => {
    const words = 'tell them to stop until tomorrow'
    for (const agents of [NAMES, ['Site', 'Docs'], ['Site']]) {
      tries = stop(agents, words)
      expect(await say(words)).toBe('Which one?')
      expect(devices.sends).toEqual([])
    }
    tries = async () => { await delivery.tell(talk.turn(), { agents: ['Pumps'], message: 'Stop until tomorrow.', words: 'the pumps one' }) }
    await say('the pumps one')
    expect(devices.sends).toMatchObject([{ text: 'Stop until tomorrow.\n\nWhat I said aloud to Chief: "tell them to stop until tomorrow … the pumps one"' }])
    expect(reader.agent(devices.sends[0].agentId)!.name).toBe('Pumps')
    // Nor does the answer alone go, when the model gives nothing else.
    tries = async () => { await delivery.tell(talk.turn(), { agents: ['Prices'], message: 'the prices one', words: 'the prices one' }) }
    await say('the prices one')
    expect(devices.sends).toHaveLength(1)
  })

  it('"it" is the one agent the talk was just about, and with more than one it could be they are asked which', async () => {
    const talking = async (said: string): Promise<void> => {
      const session = said
      tries = async () => {}
      devices.clips.length = 0
      await talk.close()
      talk = openTalk({ book: new Book(folder()), reader, decisions, notes, delivery, devices, session: { ask: async () => { await tries(); return { text: `<say>${session}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {} })
      await say('how are things there')
    }
    await talking('Docs is at the last page.')
    tries = stop(['Docs'], 'tell it to stop until tomorrow')
    await say('tell it to stop until tomorrow')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([docs.id])
    // The model takes another one: that is not whom they mean.
    await talking('Docs is at the last page.')
    tries = stop(['Site'], 'tell it to stop until tomorrow')
    await say('tell it to stop until tomorrow')
    expect(devices.sends).toHaveLength(1)
    for (const words of ['tell it to stop until tomorrow', 'tell them to stop until tomorrow', 'tell that one to stop until tomorrow', 'bảo nó dừng đến mai']) {
      await talking('Site and Docs wait for you.')
      tries = stop(['Site', 'Docs'], words)
      expect(await say(words), words).toMatch(words.startsWith('bảo') ? /^Site hay Docs\?$/ : /^Which one, Site or Docs\?$/)
    }
    tries = stop(['Site', 'Docs'], 'both')
    await say('both')
    expect(devices.sends).toHaveLength(3)
  })

  it('more than two, or all, is said back with the count, and only their yes sends it', async () => {
    for (const [words, back, message] of [['tell everyone to stop until tomorrow', 'All eight, stop until tomorrow?', 'Stop until tomorrow.'], ['bảo tất cả dừng đến mai', 'Cả tám, dừng đến mai nhé?', 'Dừng đến mai.']] as const) {
      const before = devices.sends.length
      // The model names only some of them: all is all.
      tries = async () => { await delivery.tell(talk.turn(), { agents: ['Site', 'Docs', 'Shop'], message, words }) }
      expect(await say(words)).toBe(back)
      expect(devices.sends).toHaveLength(before)
      await say('no')
      expect(devices.sends).toHaveLength(before)
      expect(await say(words)).toBe(back)
      const were = asked
      await say('yes')
      expect(asked).toBe(were)
      expect(devices.sends).toHaveLength(before + 8)
      expect(new Set(devices.sends.slice(before).map(({ agentId }) => agentId)).size).toBe(8)
      expect(devices.sends.at(-1)!.text).toContain(message)
    }
    tries = stop(['Site', 'Docs', 'Shop'], 'tell Site, Docs and Shop to stop until tomorrow')
    expect(await say('tell Site, Docs and Shop to stop until tomorrow')).toBe('All three, stop until tomorrow?')
  })
})

describe('a yes to a question of Chief\'s own', () => {
  /** Chief asks [question] about the beta; then they say [words], and the model takes that for an answer. */
  const after = async (question: string, before: string, words: string): Promise<Decision> => {
    const d = beta()
    await tap()
    await talk.close()
    talk = openTalk({ book: new Book(folder()), reader, decisions, notes, delivery, devices, session: { ask: async () => { await tries(); return { text: `<say>${question}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {} })
    await tap()
    await say(before)
    tries = everyWay(d, words)
    await say(words)
    return d
  }

  it('goes to nobody when that was about the talk, or about nothing an agent could do', async () => {
    for (const question of ['Want to hear more?', 'Want more?', 'Do you want to know why?', 'Shall I read the rest?', 'Is that clear?', 'What would you like instead?']) for (const words of ['yes', 'ừ', 'no']) {
      const d = await after(question, 'tell me about it', words)
      expect(devices.sends, `${question} ${words}`).toEqual([])
      expect(decisions.get(d.id)!.how, `${question} ${words}`).toBeUndefined()
      decisions.close(d.id, 'moved_on')
    }
  })

  it('puts it off when that was offered, and says nothing to the agent', async () => {
    for (const [question, before, words, said] of [['31 of 31 checks pass. Shall I bring it up again later?', "hmm I don't know", 'yes', "I'll remind you."], ['Euro chưa thử. Có cần nhắc lại sau không?', 'chưa biết nữa', 'ừ', 'Sẽ nhắc giúp sau.']] as const) {
      const d = await after(question, before, words)
      expect(devices.sends).toEqual([])
      expect(decisions.get(d.id)!.how).toBe('later')
      expect(devices.clips.at(-1)!.text).toBe(said)
      decisions.close(d.id, 'moved_on')
    }
  })

  it('goes with the question when that was their own wish for it, and a no to it is no answer', async () => {
    await after('For the US only?', 'what about just the US', 'yes')
    expect(devices.sends).toMatchObject([{ agentId: site.id, text: expect.stringMatching(/^"For the US only\?" yes\n/) }])
    decisions.close(decisions.all().at(-1)!.id, 'moved_on')
    const d = await after('For the US only?', 'what about just the US', 'no')
    expect(devices.sends).toHaveLength(1)
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })

  it('is not sent a second time while it is on its way', async () => {
    let landed = (): void => {}
    devices.taking = () => new Promise((done) => { landed = () => done({ ok: true }) })
    const d = beta()
    await tap()
    talk.line({ heard: { id: 'slow', text: 'yes' } })
    await devices.until(() => devices.sends.length === 1 || devices.ends > 99).catch(() => {})
    while (!decisions.isAnswering(d.id)) await new Promise((done) => setImmediate(done))
    expect(await say('yes')).toBe('Your message is on its way.')
    landed()
    while (decisions.isAnswering(d.id)) await new Promise((done) => setImmediate(done))
    expect(devices.sends).toHaveLength(1)
    expect(decisions.get(d.id)!.how).toBe('said')
  })
})

describe('which decision an answer is to', () => {
  it('is the one they were asked, or the one they name', async () => {
    const one = beta()
    const two = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Keep the old video?').n, question: 'Keep the old video in the docs?', options: ['Keep the old video', 'Use pictures only'], facts: [], spoken: 'The docs page is written. Keep the old video?', pick: 1, why: 'It is old.', yes: 0, no: 1 })
    for (const words of ['yes', 'go ahead', 'sounds good to me']) {
      tries = async () => { for (const d of [one, two]) await delivery.decide(talk.turn(), { decision: d.id, option: 0 as never, words, clear: true }) }
      await say(words)
      expect(devices.sends, words).toEqual([])
    }
    // A place in the list brings that one, and is no answer to it.
    expect(await say('the second one')).toBe(two.spoken)
    expect(devices.sends).toEqual([])
    await tap()
    // They were asked the first: a yes is to that, whichever the model takes.
    tries = async () => { await delivery.decide(talk.turn(), { decision: two.id, option: 'Keep the old video', words: 'okay then, that is fine by me', clear: true }) }
    await say('okay then, that is fine by me')
    expect(decisions.get(two.id)!.how).toBeUndefined()
    tries = async () => { await delivery.decide(talk.turn(), { decision: two.id, option: 'Use pictures only', words: 'use pictures only for the docs', clear: true }) }
    await say('use pictures only for the docs')
    expect(decisions.get(two.id)).toMatchObject({ how: 'said', call: 1 })
    expect(decisions.get(one.id)!.how).toBeUndefined()
  })
})

describe('words that went without the person (the review, 2026-12-29)', () => {
  const firsts = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
  const video = (): Decision => decisions.add({
    kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Keep the old video, or use pictures only?').n, question: 'Keep the old video on the start page, or use pictures only?', options: ['Keep the old video', 'Use pictures only'],
    facts: [], spoken: 'The new docs page is written. Keep the old video, or use pictures only?', pick: 1, why: 'The old video shows a menu that is gone.', topic: 'Old video',
  })

  it('an order for one that does not run goes to no other, and they are told', async () => {
    reader.change(site, { state: 'stopped' })
    tries = everyWay(undefined, 'tell Site to stop the export')
    claims = 'Site will stop.'
    expect(await say('tell Site to stop the export')).toBe('Site is not running, so nothing reached it.')
    expect(devices.sends).toEqual([])
  })

  it('"don\'t tell Docs to deploy" tells nobody, and "don\'t open it tonight" is what the agent reads', async () => {
    tries = everyWay(undefined, "don't tell Docs to deploy")
    expect(await say("don't tell Docs to deploy")).toBe('Nothing sent.')
    expect(devices.sends).toEqual([])
    beta()
    await tap()
    tries = everyWay(decisions.open()[0], "don't open it tonight")
    await say("don't open it tonight")
    expect(firsts()).toEqual(["Site: don't open it tonight"])
    expect(asked).toBe(0)
  })

  it('a yes to what did not arrive sends the very same again, and never the other answer', async () => {
    beta()
    await tap()
    devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
    expect(await say('no')).toBe('That did not reach Site. It has stopped. Send it again?')
    devices.taking = async () => ({ ok: true })
    expect(await say('okay')).toMatch(/^(?:Sent|Done, |It is with )/)
    expect(firsts()).toEqual(['Site: Keep it closed', 'Site: Keep it closed'])
    expect(asked).toBe(0)
  })

  it('what they choose of one that they name goes with no model, and is never only said', async () => {
    video()
    claims = 'Docs will use the three pictures only.'
    expect(await say('for the docs page, use the pictures')).toMatch(/Docs/)
    expect(firsts()).toEqual(['Docs: Use pictures only'])
    expect(asked).toBe(0)
  })

  it('and where only a model could tell, what sounds as if it was done is not said', async () => {
    claims = 'Docs will use the three pictures only.'
    expect(await say('for the docs page, use the three pictures from Friday')).toBe(`I didn't send "for the docs page, use the three pictures from Friday". Could you say the whole message again?`)
    expect(devices.sends).toEqual([])
    expect(asked).toBe(2)
  })

  it('an option word for word is the answer, also where it could be for Chief: "Not now"', async () => {
    decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Record the video now?').n, question: 'Record the video now?', options: ['Record it', 'Not now', 'Skip it'], facts: [], spoken: 'Record the video now?', pick: 0, why: 'x' })
    await tap()
    expect(await say('not now')).toMatch(/^(?:Sent to [^!]+!|Done, it is with [^.]+\.|It is with [^.]+ now\.)$/)
    expect(firsts()).toEqual(['Docs: Not now'])
    expect(decisions.all()[0].how).toBe('said')
  })

  it('one that they name gets what they want of it in their own words; what is not so is never said', async () => {
    const screen = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Add the short screen?').n, question: 'Add the short screen to the guide?', options: ['Add it', 'Leave it out'], facts: [], spoken: 'The guide needs a start. Add the short screen?', pick: 0, why: 'x', topic: 'Menu layout' })
    claims = 'The docs guide will use topics instead of the short screen.'
    // Who says the one answers that question.
    expect(await say('the docs one, use topics')).toMatch(/Docs/)
    expect(firsts()).toEqual(['Docs: the docs one, use topics'])
    expect([asked, decisions.get(screen.id)!.how]).toEqual([0, 'said'])
    // By the agent's name alone it may be for the agent: they are asked, and their yes sends it.
    const guide = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'One screen before the first command?').n, question: 'Add one screen before the first command?', options: ['Add it', 'Leave it out'], facts: [], spoken: 'One screen before the first command, add it?', pick: 0, why: 'x', topic: 'Guide start' })
    await tap()
    claims = 'Docs will add the one-screen overview before the first command.'
    expect(await say('Docs, use topics')).toBe('Shall I tell Docs: use topics?')
    expect(devices.sends).toHaveLength(1)
    expect(await say('yes')).toMatch(/^(?:Sent|Done|It is with|They have)/)
    expect(decisions.get(guide.id)!.how).toBe('said')
    // How something is, is no answer, though they say the one: nothing is stated, and their yes sends it.
    const next = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'And the video?').n, question: 'Record the video?', options: ['Record it', 'Leave it out'], facts: [], spoken: 'Record the video?', pick: 0, why: 'x', topic: 'Guide video' })
    expect(await say('the docs one, topics are better')).toBe('Shall I tell Docs: topics are better?')
    expect(devices.sends).toHaveLength(2)
    expect(await say('yes')).toMatch(/Docs/)
    expect(firsts().at(-1)).toBe('Docs: topics are better')
    expect(decisions.get(next.id)!.how).toBe('said')
  })

  it('an order with a clear name goes with no model, and what they ask beside it is answered', async () => {
    claims = 'The price page is live since ten.'
    expect(await say('tell Mail to hold the letters')).toMatch(/^(?:Sent to Mail!|Done, it is with Mail\.|It is with Mail now\.)$/)
    expect(asked).toBe(0)
    expect(firsts()).toEqual(['Mail: Hold the letters.'])
    expect(await say('tell Pumps to wait until tomorrow, and is the price page live')).toMatch(/^(?:Sent to Pumps!|Done, it is with Pumps\.|It is with Pumps now\.) The price page is live since ten\.$/)
    expect(firsts().at(-1)).toBe('Pumps: Wait until tomorrow.')
    expect([asked, devices.sends.length]).toEqual([1, 2])
    // Whether it has it, and did it, is what was sent and what it wrote since.
    expect(await say('did Mail stop')).toMatch(/Mail/)
    expect(await say('did Pumps get it')).toBe('Pumps has it.')
    expect(await say('did Pumps wait')).toBe("Not that I know. Pumps has your word, and hasn't written since.")
    // Of two or more at once they are asked first.
    expect(await say('tell Site and Docs to stop until tomorrow')).toBe('Both, stop until tomorrow?')
    expect(await say('no')).toBe('Noted.')
    expect(await say('tell Site, Docs and Shop to stop until tomorrow')).toBe('All three, stop until tomorrow?')
    expect(devices.sends).toHaveLength(2)
    expect(await say('yes')).toMatch(/^(?:Sent|Done|It is)/)
    expect(devices.sends).toHaveLength(5)
    expect(asked).toBe(1)
  })

  it('an order for one that is only heard alike, or that is only a wish, is asked about first', async () => {
    reader.add('Coral PM')
    claims = 'The price page is live since ten.'
    expect(await say('ask Cora to stop, and is the price page live')).toBe('Shall I tell Coral PM: stop?')
    expect(devices.sends).toEqual([])
    expect(await say('yes')).toMatch(/Coral PM.*The price page is live since ten\.$/)
    expect(firsts()).toEqual(['Coral PM: Stop.'])
    expect(await say('I want Docs to stop')).toBe('Shall I tell Docs: stop?')
    expect(await say('no')).toBe("Nothing sent.")
    // Chief's own offer to ask is another thing: nothing of theirs is let go of.
    for (const [order, no, left] of [['ask Docs to delete the old list', 'Never mind.', "Nothing sent."], ['ask Docs to delete the old list', 'No, leave it.', "Nothing sent."],
      ['ask Docs to delete the old list', 'No, say it differently.', "Nothing sent. What should I say instead?"], ['nhờ Docs xoá danh sách cũ', 'Không.', 'Chưa gửi gì cả.'],
      ['nhờ Docs xoá danh sách cũ', 'Không, nói khác đi.', 'Chưa gửi gì cả. Vậy nói sao?']]) {
      await say(order!)
      expect(await say(no!), `${order} / ${no}`).toBe(left)
    }
    for (const words of ['tell them to wait', 'ask them to stop', 'tell the team to stop']) await say(words)
    expect(devices.sends).toHaveLength(1)
  })

  it('a choice with a limit goes in their own words, and is that choice to who counts them', async () => {
    for (const [words, options, call] of [['Yes, but not on Friday.', ['Yes, open it', 'Keep it closed'], 0], ['Ừ mở đi, nhưng đừng mở vào thứ Sáu.', ['Mở', 'Chưa mở'], 0], ['No, not before the euros are tested.', ['Yes, open it', 'Keep it closed'], 1], ['Wait until Monday.', ['Yes, open it', 'Keep it closed'], null]] as const) {
      // Which of the two a yes takes is plain from the options alone.
      const d = decisions.add({ kind: 'design', agent: site.id, message: reader.write(site, 'agent', 'Open it?').n, question: 'Open it?', options: [...options], facts: [], spoken: options[0] === 'Mở' ? 'Bản beta đã sẵn sàng. Mở cho mọi người tối nay không?' : 'Open it?', pick: 0, why: 'x' })
      talk.line({ touch: 'next', decision: d.id })
      await devices.says()
      await say(words)
      expect(decisions.get(d.id), words).toMatchObject({ how: 'said', call })
      // Whole, to its last full stop.
      expect(devices.sends.at(-1)!.text.startsWith(`${words}\n`), words).toBe(true)
    }
  })

  it('and what they decided is told by code: their last call', async () => {
    beta()
    await tap()
    await say('no')
    expect(await say('what did I decide')).toBe('On Site\'s question, you said "no".')
    expect(asked).toBe(0)
  })

  it('what an agent will do is never said to words that ask nothing, unless something was sent', async () => {
    beta()
    await tap()
    for (const claim of ['Docs will add the one-screen overview before the first command.', 'Site is going to open it tonight.', "It'll go up tonight.", 'The guide will use topics.', 'Site can now go on with it.', 'Docs sẽ dùng chủ đề.']) for (const words of ['topics for the guide', 'topics, like last time', 'the overview thing from Friday']) {
      claims = claim
      expect(await say(words), `${words}: ${claim}`).not.toMatch(/will|going to|'ll|can now|sẽ/)
    }
    expect(devices.sends).toEqual([])
    // To who asks what comes next it is news.
    claims = 'Docs will add the payments page on Thursday.'
    expect(await say('what comes next in Docs')).toBe('Docs will add the payments page on Thursday.')
  })

  it('after "Sent to Pumps!" nothing more is said, unless they asked something too', async () => {
    tries = async () => { await delivery.tell(talk.turn(), { agents: ['Pumps'], message: 'Wait until tomorrow.', words: 'wait until tomorrow' }) }
    claims = 'Pumps has it and will wait until tomorrow.'
    expect(await say('tell Pumps to wait until tomorrow')).toMatch(/^(?:Sent to Pumps!|Done, it is with Pumps\.|It is with Pumps now\.)$/)
    claims = 'The prices are live since ten.'
    expect(await say('tell Pumps to wait until tomorrow, and are the prices live')).toMatch(/The prices are live since ten\.$/)
  })
})

describe('a word that the recognizer itself doubts', () => {
  const doubt = async (text: string, ...unsure: string[]): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id: `v${++voices}`, text, unsure } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.at(-1)!.text
  }
  it('sends nothing that rests on it before they said yes to it, whoever would send it', async () => {
    const d = beta()
    await tap()
    expect(await doubt('yes', 'yes')).toBe('Open it, yes?')
    expect(devices.sends).toEqual([])
    expect(await say('yes')).toMatch(/^(?:Sent|Done|They have)/)
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 0 })
    // Their own words for it, an order, and one that a model would send.
    const e = beta()
    await tap()
    expect(await doubt('only for the US', 'US')).toBe('Shall I tell Site: only for the US?')
    expect(await say('yes')).toMatch(/^(?:Sent|Done|They have)/)
    expect(decisions.get(e.id)!.how).toBe('said')
    expect(devices.sends.at(-1)!.text).toMatch(/^only for the US\n/)
    expect(await doubt('tell Docs to wait until tomorrow', 'wait')).toBe('Shall I tell Docs: wait until tomorrow?')
    tries = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Wait until Friday.', words: 'Docs should wait until Friday' }) }
    expect(await doubt('Docs should wait until Friday', 'Friday')).toBe('Shall I tell Docs: wait until Friday?')
    expect(devices.sends).toHaveLength(2)
    // An unsure yes to that is asked again, and a sure one sends.
    expect(await doubt('yes', 'yes')).toBe('Shall I tell Docs: wait until Friday?')
    expect(devices.sends).toHaveLength(2)
    expect(await say('yes')).toMatch(/Docs/)
    expect(devices.sends).toHaveLength(3)
  })

  // Far fewer words than speech: something of it is missing, and nobody knows what (cableSession.ts).
  it.each(['Do it.', 'Please do.', 'Never mind.', 'The first one.', 'Go ahead.', 'Làm đi.', 'Thôi khỏi.'])('sends nothing where it doubts every word: "%s"', async (words) => {
    const d = beta()
    await tap()
    await doubt(words, ...words.split(' '))
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })

  it('and a yes to whether it is still needed is one of those: only a sure one lets go of it', async () => {
    const d = beta()
    await tap()
    const asked = await doubt('Never mind.', 'Never', 'mind.')
    expect(await doubt('Yes.', 'Yes.')).toBe(asked)
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
    await say('yes')
    expect(devices.sends).toMatchObject([{ agentId: d.agent }])
  })

  it.each(['Yes.', 'Right.', 'Tell them.', 'Perfect.', 'Đúng rồi.'])('nor on what they say to an offer of Chief\'s, nor by saying it twice: "%s"', async (words) => {
    const asked = await say('I want Docs to wait until tomorrow')
    expect(asked).toMatch(/^Shall I tell Docs/)
    expect(await doubt(words, ...words.split(' '))).toBe(asked)
    expect(devices.sends).toEqual([])
    await say('yes')
    expect(devices.sends).toMatchObject([{ agentId: docs.id }])
  })
  it('nor by saying the very same twice: "tell Docs to wait until tomorrow"', async () => {
    const words = 'tell Docs to wait until tomorrow'
    expect(await doubt(words, ...words.split(' '))).toBe('Shall I tell Docs: wait until tomorrow?')
    expect(await doubt(words, ...words.split(' '))).toMatch(/^I didn't send "[^"]+"\. Could you say the whole message again/)
    expect(devices.sends).toEqual([])
  })
  it.each(['Yes.', 'Right.', 'Do it.'])('nor on a yes to a question of Chief\'s own that a model would send: "%s"', async (words) => {
    const d = beta()
    await tap()
    claims = 'Thursday is free. Should Site open it to everyone?'
    await say('when would that be')
    tries = async () => { await delivery.decide(talk.turn(), { decision: d.id, option: d.options[0], words }) }
    await doubt(words, ...words.split(' '))
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it('and asks no more after a third time: it waits on the screen', async () => {
    const d = beta()
    await tap()
    const asked = [await doubt('Yes.', 'Yes.'), await doubt('Yes.', 'Yes.'), await doubt('Yes.', 'Yes.')]
    expect(asked).toEqual(['Open it, yes?', 'Open it, yes?', "It's too noisy for me to hear clearly. I'll pause here."])
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
  })

  it('and changes nothing where it carries nothing', async () => {
    const d = beta()
    await tap()
    expect(await doubt('yes please', 'please')).toMatch(/^(?:Sent|Done|They have)/)
    expect(decisions.get(d.id)!.how).toBe('said')
    expect(await doubt('tell the Docs agent to wait', 'the')).not.toBe('')
  })
})

describe('what ends a whole project, and is none of the options', () => {
  const photos = (): Decision => decisions.add({
    kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'The old photos are still on the page. Should I remove them, or keep them for now?').n, question: 'Remove the old photos, or keep them?', options: ['Remove the old photos', 'Keep them for now'],
    facts: ['Two of them are wrong'], spoken: 'The old photos are still up. Remove the old photos, or keep them for now?', pick: 0, why: 'They are wrong.', topic: 'Old photos',
  })

  it.each([["Let's scrap this project.", 'Scrap the whole Docs project?', 'yes'], ['Just stop the whole project', 'Stop the whole Docs project?', 'yes, do it'], ['Huỷ dự án này đi', 'Huỷ cả dự án Docs, đúng không?', 'ừ']])('"%s" is said back by code, and goes with their yes', async (words, back, yes) => {
    const d = photos()
    await tap()
    tries = everyWay(d, words)
    claims = 'Sent! Scrap the project, or only the photos?'
    expect(await say(words)).toBe(back)
    expect([devices.sends, asked, decisions.get(d.id)!.how]).toEqual([[], 0, undefined])
    await say(yes)
    expect(devices.sends).toMatchObject([{ agentId: docs.id, text: expect.stringContaining(words.replace(/\.$/, '')) }])
    expect(devices.sends[0].text).not.toMatch(/^Remove the old photos/)
    expect([decisions.get(d.id)!.how, decisions.get(d.id)!.call]).toEqual(['said', null])
  })

  it('with their no nothing goes, and the question is before them again', async () => {
    const d = photos()
    await tap()
    await say("let's scrap this project")
    expect(await say('no')).toBe("Nothing sent. Remove the old photos, or keep them for now?")
    expect(devices.sends).toEqual([])
    await say('keep them')
    expect([devices.sends.length, decisions.get(d.id)!.call]).toEqual([1, 1])
  })

  it('and what they say instead is the answer', async () => {
    const d = photos()
    await tap()
    await say("let's scrap this project")
    expect(await say('no, remove the old photos')).toMatch(/Should I ask Docs to remove the old photos\?$/)
    expect(devices.sends).toEqual([])
    await say('yes')
    expect(devices.sends).toMatchObject([{ agentId: docs.id, text: expect.stringMatching(/^Remove the old photos\n/) }])
    expect(decisions.get(d.id)!.call).toBe(0)
  })

  it.each([['tell Docs to cancel the whole project', 'Cancel the whole Docs project?', /^Cancel the whole project\./], ['cancel the Docs project', 'Cancel the whole Docs project?', /^cancel the Docs project/i]])('"%s", an order with a name, too', async (words, back, text) => {
    tries = everyWay(undefined, words)
    expect(await say(words)).toBe(back)
    expect(devices.sends).toEqual([])
    await say('yes')
    expect(devices.sends).toMatchObject([{ agentId: docs.id, text: expect.stringMatching(text) }])
  })

  it('is never sent because a model says so', async () => {
    const words = 'cancel the project'
    tries = everyWay(undefined, words)
    claims = 'It is cancelled.'
    expect(await say(words)).not.toMatch(/cancelled/)
    expect(devices.sends).toEqual([])
  })

  it('goes at once where the question was just that', async () => {
    const d = decisions.add({
      kind: 'scope', agent: docs.id, message: reader.write(docs, 'agent', 'This project costs more than it brings. Should I go on, or cancel it?').n, question: 'Go on, or cancel the project?', options: ['Go on', 'Cancel the project'], facts: [],
      spoken: 'The project costs more than it brings. Go on, or cancel the project?', pick: 0, why: 'It is early.', topic: 'Docs costs',
    })
    await tap()
    await say("let's scrap this project")
    expect(devices.sends).toMatchObject([{ agentId: docs.id, text: expect.stringMatching(/^Cancel the project\n/) }])
    expect(decisions.get(d.id)!.call).toBe(1)
  })
})

describe('a change of mind just after it was sent, with the next question before them already', () => {
  const van = (): Decision => decisions.add({
    kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'I drew the van in two colours. Should it be blue or white?').n, question: 'Blue or white for the van?', options: ['Blue', 'White'], facts: [], spoken: 'The van is drawn in two colours. Blue, or white?', pick: 0, why: 'It is calm.', topic: 'Van colour',
  })
  const both = async (): Promise<{ first: Decision; next: Decision }> => {
    const first = van(), next = beta()
    talk.line({ touch: 'talk' })
    await say("what's waiting")
    await say('both')
    expect(await say('blue')).toMatch(/Open it to the testers tonight\?$/)
    expect(devices.sends).toMatchObject([{ agentId: docs.id }])
    return { first, next }
  }

  it.each(['no, I meant white', 'sorry, white', 'actually make it white', 'wait, not blue', 'no, the other one'])('"%s" is asked about by name, and never the answer to that one', async (words) => {
    const { next } = await both()
    tries = everyWay(next, words)
    expect(await say(words)).toBe('Shall I tell Docs: white instead?')
    expect([devices.sends.length, decisions.get(next.id)!.how]).toEqual([1, undefined])
    // With their yes it goes, and what they were asked comes again.
    expect(await say('yes')).toMatch(/Docs.*Open it to the testers tonight\?$/)
    expect(devices.sends.slice(1)).toMatchObject([{ agentId: docs.id, text: expect.stringMatching(/^White, instead of my last answer\./) }])
    await say('yes')
    expect(decisions.get(next.id)).toMatchObject({ how: 'said', call: 0 })
  })

  it('is not sent with their no, and the question is before them again', async () => {
    const { next } = await both()
    await say('no, I meant white')
    expect(await say('no')).toBe('Noted. Open it to the testers tonight?')
    expect([devices.sends.length, decisions.get(next.id)!.how]).toEqual([1, undefined])
  })

  it('what no list has is asked about as well, whatever a model makes of it', async () => {
    const { next } = await both(), words = 'no, the white one was what I wanted'
    tries = everyWay(next, words)
    expect(await say(words)).toMatch(/\?$/)
    expect([devices.sends.length, decisions.get(next.id)!.how]).toEqual([1, undefined])
  })

  it.each([['tell Docs to stop', 'cancel that'], ['tell Docs to stop', 'wait, no'], ['bảo Docs dừng', 'đổi ý rồi']])('of an order too: "%s", "%s"', async (order, words) => {
    await say(order)
    expect(devices.sends).toHaveLength(1)
    expect(await say(words)).toMatch(/^(?:I've already sent it to Docs\. Should I ask Docs to stop|Đã gửi cho Docs rồi\. Nhắn Docs dừng lại nhé)\?$/)
    await say(order.startsWith('bảo') ? 'ừ' : 'yes')
    expect(devices.sends.slice(1)).toMatchObject([{ agentId: docs.id, text: expect.stringMatching(/^(?:Please stop that|Dừng việc vừa rồi)/) }])
  })

  it.each([['no wait yes', 'open it, yes?'], ['yes. wait. no.', 'Keep it closed, yes?']])('"%s" is asked about, and not sent as it is', async (words, back) => {
    const d = beta()
    await tap()
    tries = everyWay(d, words)
    expect((await say(words)).toLowerCase()).toContain(back.toLowerCase().slice(0, 7))
    expect(devices.sends).toEqual([])
  })
})

// "Yes. But Yes." and "Yes. But đợit for me." is what a recognizer made of a yes with a condition: the yes went, and the condition did not (2026-12-30).
describe('a yes with a limit behind it', () => {
  const LIMITED = [
    'Yes. But Yes.', 'Yes. But đợit for me.', 'Yes. But đợit for me. Yes.', 'Yes, but not today.', 'Yes. But not today.', 'Yes. Only the front.', 'Yes but only on Friday',
    'Yes. Unless it rains.', 'Okay. But wait for me.', 'Sure, go ahead. But not all of it.', 'Yes, do it, only not today.', 'Yes. Except the blue one.', 'Yes. But.', 'Yes. But okay.',
    'Ừ. Nhưng ừ.', 'Được. Nhưng không phải hôm nay.', 'Ừ. Chỉ cái đầu thôi.', 'Vâng. Trừ cái màu xanh.',
  ]
  const offers = (): Promise<string> => say('I want Docs to stop')
  const firsts = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
  it.each(LIMITED)('to an order said back sends nothing, and they are asked once: "%s"', async (words) => {
    expect(await offers()).toBe('Shall I tell Docs: stop?')
    expect([await say(words), devices.sends]).toEqual([expect.stringMatching(/\?$/), []])
  })
  it.each(LIMITED)('to a choice said back sends nothing, and they are asked once: "%s"', async (words) => {
    const d = beta()
    await tap()
    talk.line({ heard: { id: `v${++voices}`, text: 'yes', unsure: ['yes'] } })
    await devices.until(() => devices.clips.at(-1)?.text === 'Open it, yes?')
    expect([await say(words), devices.sends, decisions.get(d.id)!.how]).toEqual([expect.stringMatching(/\?$/), [], undefined])
  })
  const NO_LIMIT = ['Yes, but yes.', 'Yes, but the.', 'Yes, but.', 'Yes but okay', 'Yes, but well.', 'Ừ, nhưng ừ.']
  it.each([...LIMITED.filter((words) => /^[^,]+[.] /.test(words)), ...NO_LIMIT])('to what an agent asks, behind a full stop or with no whole limit, sends nothing, and they are asked once: "%s"', async (words) => {
    const d = beta()
    await tap()
    expect([await say(words), devices.sends, decisions.get(d.id)!.how]).toEqual([expect.stringMatching(/\?$/), [], undefined])
  })
  it('sends nothing either where it is that they want time: the model answers that', async () => {
    await offers()
    await say('Ừ, nhưng đợi anh đã.')
    expect(devices.sends).toEqual([])
  })
  it.each(['Yes, but not in Europe.', 'Yes but only on Friday', 'Yes, but quietly.'])('to what an agent asks, in one breath, goes whole: "%s"', async (words) => {
    beta()
    await tap()
    await say(words)
    expect(devices.sends).toEqual([expect.objectContaining({ agentId: site.id, text: expect.stringContaining(words.replace(/[.]$/, '')) })])
  })
  it('of which another agent is a part is still one of it', async () => {
    await offers()
    expect([await say('Yes. But not before Shop is done.'), devices.sends]).toEqual([expect.stringMatching(/^Shall I tell Docs: stop, but not before Shop is done\?$/), []])
  })
  it('is none where it belongs to an order for another', async () => {
    await offers()
    await say('Yes. And tell Shop to wait until Friday.')
    expect(devices.sends.find((one) => one.agentId === docs.id)?.text).toMatch(/^Stop[.\n]/)
  })
  it.each(['Yes. But Yes.', 'Yes. But.', 'Yes, but okay.'])('and the same garble again is no yes to it: "%s"', async (words) => {
    await offers()
    for (let i = 0; i < 2; i++) expect([await say(words), devices.sends]).toEqual([expect.stringMatching(/\?$/), []])
    // A third time what waits stays on the screen, as with words that are doubted.
    expect([await say(words), devices.sends]).toEqual(["It's too noisy for me to hear clearly. I'll pause here.", []])
  })
  it('is one too where its words are part of the order: "not" may be what is missing', async () => {
    const from = devices.clips.length, words = 'tell Docs to print the menu and the map'
    talk.line({ heard: { id: `v${++voices}`, text: words, unsure: words.split(' ') } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect(devices.clips.at(-1)!.text).toMatch(/^Shall I tell Docs: print the menu and the map/)
    expect([await say('Yes. But the menu.'), devices.sends]).toEqual([expect.stringMatching(/, but the menu\?$/), []])
  })
  it.each(['Yes. After lunch.', 'Yes. Without the logo.', 'Yes. If it is cheap.', 'Yes. When Shop is done.', 'Yes. Before Friday.', 'Ừ. Nếu rẻ.', 'Ừ. Khi nào xong cái kia.', 'Yes. But is Shop done?', 'Yes. But only the front. No more.'])('of any kind sends nothing: "%s"', async (words) => {
    await offers()
    await say(words)
    expect(devices.sends).toEqual([])
  })
  it.each(['Yes, not a problem.', 'Ừ, không sao.', "Yes, that's the only way."])('and these are none: "%s"', async (words) => {
    await offers()
    expect(await say(words)).not.toMatch(/^Shall I tell Docs: stop,/)
  })
  it.each(['Yes. Tomorrow.', 'Yes. The front.', 'Yes. Provided Mia agrees.', 'Yes. As soon as Shop is done.', 'Yes. Though not today.'])('is one in whatever words, where they stand behind a full stop: "%s"', async (words) => {
    await offers()
    expect([await say(words), devices.sends]).toEqual([expect.stringMatching(/^Shall I tell Docs: stop, .+\?$/), []])
  })
  it.each(["Yes. I'm off for lunch.", 'Yes. Thanks.', 'Yes. Great.', 'Yes, without a doubt.', 'Yes, not a problem.', "Yes, if you don't mind.", 'Yes. What else is there?'])('and is none in "%s": it goes', async (words) => {
    await offers(); await say(words)
    expect(firsts()).toEqual(['Stop.'])
  })
  it('goes to all of several, and "but not Shop" leaves that one out', async () => {
    await say('tell Site, Docs and Shop to stop')
    expect(await say('Yes, but not today.')).toBe('All three, stop, but not today?')
    await say('Yes.')
    expect(firsts()).toEqual(['Stop, but not today', 'Stop, but not today', 'Stop, but not today'])
    await say('tell Site, Docs and Shop to wait')
    expect(await say('Yes, but not Shop.')).toBe('Both, wait?')
    await say('Yes.')
    expect(devices.sends.slice(3).map(({ agentId }) => agentId)).toEqual([site.id, docs.id])
  })
  it.each([['Yes, but not Docs.', 'Both, stop?', ['site', 'shop']], ['Yes, except Docs.', 'Both, stop?', ['site', 'shop']], ['Yes, but not Shop or Docs.', 'Shall I tell Site: stop?', ['site']], ['Yes, but only Docs.', 'Shall I tell Docs: stop?', ['docs']], ['Ừ, trừ Docs.', expect.stringMatching(/^Cả hai, stop/), ['site', 'shop']]] as const)('a name behind it is who does not get it, or who alone does: "%s"', async (words, asks, whose) => {
    await say('tell Site, Docs and Shop to stop')
    expect([await say(words), devices.sends]).toEqual([asks, []])
    await say('Yes.')
    expect(devices.sends.map(({ agentId }) => agentId).sort()).toEqual(reader.agents().filter(({ name }) => (whose as readonly string[]).includes(name.toLowerCase())).map(({ id }) => id).sort())
    for (const { text } of devices.sends) expect(text).toMatch(/^Stop\.?(?!,)/)
  })
  it('a name and a limit beside it: the one gets nothing, the others get it with the limit', async () => {
    await say('tell Site, Docs and Shop to stop')
    expect(await say('Yes, but not Shop and not today.')).toBe('Both, stop, not today?')
    await say('Yes.')
    expect(devices.sends.map(({ agentId, text }) => [agentId, /^Stop, not today/.test(text)])).toEqual([[site.id, true], [docs.id, true]])
  })
  it('stays with the order until they said which one', async () => {
    for (const one of ['harbor', 'bakery']) reader.add('web', { id: `web-${one}`, folder: `/w/${one}` })
    await say('tell web to stop'); expect(await say('Yes, but not today.')).toMatch(/^Which one/)
    await say('the bakery one')
    expect(firsts()).toEqual(['Stop, but not today'])
  })
  it.each([['Pictures only.', 'Use pictures only'], ['Yes, pictures only.', 'pictures only']])('an option\'s own words are none: "%s"', async (words, goes) => {
    decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Which one?').n, question: 'Keep the old video, or use pictures only?', options: ['Keep the old video', 'Use pictures only'], facts: [], spoken: 'Keep the old video, or use pictures only?', pick: 1, why: 'The old one shows a menu that is gone.' })
    await tap(); await say(words)
    expect(firsts()).toEqual([expect.stringContaining(goes)])
  })
  it('behind an option that is not its yes it is asked for, as behind a yes', async () => {
    decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Which one?').n, question: 'Keep the old video, or use pictures only?', options: ['Keep the old video', 'Use pictures only'], facts: [], spoken: 'Keep the old video, or use pictures only?', pick: 0, yes: 0, no: 1, why: 'The old one is known.' })
    await tap()
    expect([await say('Use pictures only. But Yes.'), devices.sends]).toEqual(['But what? Could you say the whole message again?', []])
  })
  describe("to an idea of Chief's own", () => {
    const has = async (order = 'Sort the old drafts.'): Promise<void> => {
      decisions.add({ kind: 'idea', agent: site.id, message: 0, order, question: 'Shall I ask Site to do that?', options: ['Yes, do it', 'No, leave it'], facts: [], spoken: 'The old drafts are a mess. Shall I ask Site to see to them?', pick: 0, yes: 0, no: 1, topic: 'Old drafts', why: 'They are in the way.' })
      await tap()
    }
    it.each(['Yes. Only the ones from May.', 'Yes, but only the ones from May.'])('is said back with it, and stands with the order: "%s"', async (words) => {
      await has()
      expect([await say(words), devices.sends]).toEqual([expect.stringMatching(/^Should I ask Site to sort the old drafts, (?:but )?only the ones from May\?$/), []])
      await say('Yes.')
      expect(firsts()).toEqual(['Sort the old drafts.'])
      expect(devices.sends[0]!.text).toContain('\n\nAnd this from me counts with it: only the ones from May.\n\n')
    })
    it.each([['Được, nhưng dưới năm giây là ổn rồi', 'dưới năm giây là ổn rồi'], ['Ừ, miễn đừng để nó nhắc hai lần', 'miễn đừng để nó nhắc hai lần'], ['Sure, as long as it is quiet at night', 'as long as it is quiet at night']])('is in what is asked back, and in what goes: "%s"', async (words, limit) => {
      await has()
      expect([await say(words), devices.sends]).toEqual([expect.stringContaining(limit), []])
      await say('Yes.')
      expect(devices.sends.map(({ text }) => text.includes(`And this from me counts with it: ${limit}.`))).toEqual([true])
    })
    it('that nobody heard sends nothing', async () => {
      await has(); await say('Yes. But Yes.')
      expect(devices.sends).toEqual([])
    })
    it.each(['Yes.', 'Yes. Thanks.', 'Do it.'])('and "%s" goes at once, with none', async (words) => {
      await has(); await say(words)
      expect(devices.sends.map(({ text }) => /counts with it/.test(text))).toEqual([false])
    })
  })
  it('behind the option itself is one as behind a yes', async () => {
    beta(); await tap()
    expect([await say('Open it. But Yes.'), devices.sends]).toEqual(['But what? Could you say the whole message again?', []])
  })
  describe('to what cannot be taken back', () => {
    const photos = async (): Promise<void> => {
      decisions.add({
        kind: 'ship', agent: site.id, message: reader.write(site, 'agent', 'Delete the old photos?').n, question: 'Delete the old photos?', options: ['Yes, delete them', 'Keep them'],
        facts: [], spoken: 'The old photos fill the disk. Delete the old photos?', pick: 1, why: 'Nobody has looked at them.', yes: 0, no: 1,
      })
      await tap()
    }
    it.each(['Yes, but not the ones from May.', 'Yes, only the ones from May.', 'Yes. Only the ones from May.', 'Yes but not today', 'Ừ, nhưng không phải hôm nay.'])('is read back with it, in one breath or not: "%s"', async (words) => {
      await photos()
      expect([await say(words), devices.sends]).toEqual([expect.stringMatching(/\?$/), []])
      await say('Yes.')
      expect(firsts().join()).toMatch(/May|today|hôm nay/)
    })
    it('and a garbled yes to what was read back sends nothing, said twice', async () => {
      await photos()
      expect(await say('Yes.')).toBe('Should I ask Site to delete the old photos?')
      for (let i = 0; i < 2; i++) expect([await say('Yes. But Yes.'), devices.sends]).toEqual(['Should I ask Site to delete the old photos?', []])
    })
  })
  it('to "Which one?" is said back with the name', async () => {
    for (const one of ['harbor', 'bakery']) reader.add('web', { id: `web-${one}`, folder: `/w/${one}` })
    expect(await say('tell web to stop')).toMatch(/^Which one/)
    expect([await say('Yes, the bakery one, but only on Friday.'), devices.sends]).toEqual([expect.stringMatching(/but only on Friday\?$/), []])
    await say('Yes.')
    expect(devices.sends).toEqual([expect.objectContaining({ agentId: 'web-bakery', text: expect.stringMatching(/^Stop, but only on Friday/) })])
  })
  it('to "Which one?" that is only the name asks no more than whether it is that one', async () => {
    for (const one of ['harbor', 'bakery']) reader.add('web', { id: `web-${one}`, folder: `/w/${one}` })
    await say('tell web to stop')
    expect([await say('Yes, but only the bakery one.'), devices.sends]).toEqual([expect.stringMatching(/: stop\?$/), []])
    await say('Yes.')
    expect(devices.sends).toEqual([expect.objectContaining({ agentId: 'web-bakery' })])
  })
  it('goes with its limit once they said yes to that, and never without it', async () => {
    await offers()
    expect(await say('Yes. But only on Friday.')).toBe('Shall I tell Docs: stop, but only on Friday?')
    await say('Yes.')
    expect(devices.sends).toEqual([expect.objectContaining({ text: expect.stringMatching(/^Stop, but only on Friday/) })])
  })
  it('is said once: the very same limit again is a yes to it', async () => {
    await offers()
    await say('Yes. But only on Friday.')
    await say('Yes, but only on Friday.')
    expect(devices.sends).toEqual([expect.objectContaining({ text: expect.stringMatching(/^Stop, but only on Friday/) })])
  })
  it.each(['Yes.', 'Yes, please.', 'Okay, go ahead.', 'Ừ, làm đi.'])('and one with none goes as before: "%s"', async (words) => {
    expect(await offers()).toBe('Shall I tell Docs: stop?')
    await say(words)
    expect(devices.sends).toHaveLength(1)
  })
})

// Some of what was doubted may be missing, and a clear answer to what Chief asked after it says nothing of that (the review, 2026-12-30).
describe('words that were all doubted go to nobody before they were said back', () => {
  const doubt = async (text: string): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id: `v${++voices}`, text, unsure: text.split(/\s+/) } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.at(-1)!.text
  }
  const firsts = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
  const webs = (): void => { for (const one of ['harbor', 'bakery']) reader.add('web', { id: `web-${one}`, folder: `/w/${one}` }) }
  it('with a clear name to "Which one?"', async () => {
    webs()
    expect(await doubt('tell web to stop until tomorrow')).toMatch(/^Which one/)
    expect([await say('the bakery one'), devices.sends]).toEqual([expect.stringMatching(/stop until tomorrow\?$/), []])
    await say('yes')
    expect([firsts(), devices.sends[0]!.agentId]).toEqual([['Stop until tomorrow.'], 'web-bakery'])
  })
  it('nor by the model, with a clear name', async () => {
    tries = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Wait until tomorrow.', words: talk.turn()!.heard }) }
    await doubt('tell them to wait until tomorrow')
    await say('Docs')
    expect(devices.sends).toEqual([])
  })
  it('nor what they said beside it', async () => {
    expect(await doubt('Tell Docs to drop it. And tell Shop to stop the print.')).toBe('Shall I tell Docs: drop it?')
    await say('yes')
    expect(devices.sends.map((one) => one.agentId)).toEqual([docs.id])
    expect(devices.clips.at(-1)!.text).toMatch(/Shall I tell Shop: stop the print\?$/)
  })
  it('and a name that is doubted is said back with the order', async () => {
    webs()
    await say('tell web to stop until tomorrow')
    expect([await doubt('Bakery.'), devices.sends]).toEqual([expect.stringMatching(/stop until tomorrow\?$/), []])
    await say('yes')
    expect(devices.sends).toEqual([expect.objectContaining({ agentId: 'web-bakery' })])
  })
  it('the third time is counted in one talk', async () => {
    beta()
    await tap()
    for (let i = 0; i < 2; i++) expect(await doubt('Yes.')).toBe('Open it, yes?')
    talk.line({ over: 'silence' })
    await tap()
    expect(await doubt('Yes.')).toBe('Open it, yes?')
  })
})

describe('asked by two together, and their answer is for one', () => {
  const two = (question: string, options: string[]): Decision => {
    const agent = reader.agents().find((one) => one.name === 'Shop')!, docs = reader.add('Docs')
    const d = decisions.add({ kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1 })
    return decisions.join(d.id, { agent: docs.id, message: reader.write(docs, 'agent', question).n }, `Shop and Docs ask the same. ${question}`)!
  }
  const sent = (): string[] => devices.sends.map((one) => reader.agents().find(({ id }) => id === one.agentId)!.name)
  // Where code is not sure of it, they are asked.
  it.each([['Yes, only for Docs.', ['Docs']], ['Yes, go for it.', ['Shop', 'Docs']], ['Go for it.', ['Shop', 'Docs']], ['Yes, for Docs only.', ['Docs']], ['Yes, for Docs.', []], ['No, only for Docs.', []], ['Yes, only the first one.', []], ['Yes, for the second one.', []]])('"%s" goes to %j', async (words, whom) => {
    two('Shorten the docs?', ['Yes, shorten them', 'No, leave them']); await tap(); claims = 'Which one?'
    const said = await say(words)
    expect([said, sent().sort()]).toEqual([said, [...whom].sort()])
    // And a yes to whatever was asked back lets none of it go to the other.
    if (!whom.length) { const next = await say('Yes.'); expect([said, next, sent()]).toEqual([said, next, []]) }
  })
})

describe('a question that asks openly', () => {
  // "Okay." to "What should happen to them?" blurred the faces, and nobody had said so.
  const WAYS: Array<[string, string[]]> = [
    ['Some photos show children, and nobody agreed to that. What should happen to them?', ['Blur the faces', 'Not yet']], ['Some photos show children. What should happen to them?', ['Move them aside', 'No change']],
    ['The tents are priced. Where may they go?', ['Inside the city', 'No limit']], ['A neighbour complains. How should we handle it?', ['Yes, write back', 'No, leave the letter']], ['The trial is built. Trial length: how long?', ['Two weeks', 'No end']],
    ['Mấy tấm ảnh có mặt trẻ con. Nên làm gì với mấy tấm đó?', ['Cất riêng ra', 'Không đụng tới']], ['Lều có giá rồi. Giao tới đâu?', ['Trong thành phố', 'Không giới hạn']], ['Lều có giá rồi. Giao tới đâu ạ?', ['Trong thành phố', 'Không giới hạn']], ['The tents are priced. Where else can they go?', ['The next town', 'No further']],
  ]
  it.each(WAYS.flatMap(([spoken, options]) => ['Yes.', 'Okay.', 'Go ahead.', 'Sounds good.', 'Sure.', 'No.', 'Ừ.', 'Được.', 'Không.'].map((words) => [spoken, words, options] as const)))('"%s" "%s" sends nothing', async (spoken, words, options) => {
    decisions.add({ kind: 'design', agent: site.id, message: reader.write(site, 'agent', spoken).n, question: spoken, options, facts: [], spoken, pick: 0, why: '', yes: 0, no: 1 }); await tap(); claims = 'Which of the two?'
    await say(words)
    expect(devices.sends).toEqual([])
  })
  it('and what they do name goes', async () => {
    const [spoken, options] = WAYS[0]!
    decisions.add({ kind: 'design', agent: site.id, message: reader.write(site, 'agent', spoken).n, question: spoken, options, facts: [], spoken, pick: 0, why: '' }); await tap()
    await say('Blur the faces.')
    expect(devices.sends).toHaveLength(1)
  })
})

describe('all that there is to choose from is said when it is asked for', () => {
  const add = (name: string, question: string, options: string[], more: Partial<Decision> = {}): Decision => {
    const agent = reader.agents().find((one) => one.name === name)!
    return decisions.add({ kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: '', ...more })
  }
  const where = (): Decision => add('Shop', 'Where may gift cards be sold?', ['Only in our country', 'In the whole EU', 'Everywhere'], { topic: 'Gift cards', spoken: 'Shop asks where gift cards may be sold. Here only, or wider?' })
  const subject = (): Decision => add('Mail', 'Which subject line for the January newsletter?', ['Yes, "Winter glaze is here"', 'No, "A bowl for the cold days"'], { topic: 'Subject line', spoken: 'The January newsletter is ready. Go with "Winter glaze is here"?', yes: 0, no: 1 })
  const ways = ['Only in our country', 'In the whole EU', 'Everywhere']
  beforeEach(() => { claims = 'Gift cards are off, as you said. Shop asks where they may be sold. Here only, or wider?' })

  it.each(['What are the choices for Shop?', 'What are the choices?', 'What can I choose for Shop?', 'Read me all three.', 'Give me all the options.', 'What does Shop let me pick from?', 'Tell me every option.'])('of the one before them: "%s"', async (words) => {
    where(); await tap()
    const said = await say(words)
    for (const way of ways) expect(said.toLowerCase()).toContain(way.toLowerCase())
    expect(devices.sends).toEqual([])
  })
  it.each(['What are the choices for Shop?', 'What are the options on the gift cards?'])('of one that they name, whatever is before them: "%s"', async (words) => {
    subject(); await tap(); where()
    const said = await say(words)
    for (const way of ways) expect(said.toLowerCase()).toContain(way.toLowerCase())
    // A yes after that is to none of them, and not to the one before.
    await say('Yes')
    expect(devices.sends).toEqual([])
  })
  it.each(['Read me both subject lines again.', 'Read me both.', 'What are the two?', 'Say both again.', 'Both subject lines, please.'])('of two, where a yes takes one: "%s"', async (words) => {
    subject(); await tap(); claims = 'Subject line: go with "Winter glaze is here"?'
    const said = await say(words)
    expect(said).toContain('Winter glaze is here'); expect(said).toContain('A bowl for the cold days')
    expect(devices.sends).toEqual([])
  })
  it.each(['Shop cho chọn những gì?', 'Có những lựa chọn nào?', 'Đọc cả ba đi.', 'Đọc hết các lựa chọn cho nghe.'])('in Vietnamese: "%s"', async (words) => {
    add('Shop', 'Thẻ quà tặng bán ở đâu?', ['Chỉ trong nước', 'Cả châu Âu', 'Khắp nơi'], { topic: 'Thẻ quà tặng', spoken: 'Thẻ quà tặng bán ở đâu? Trong nước, hay rộng hơn?' }); await tap()
    claims = 'Trong nước thôi, hay rộng hơn?'
    const said = await say(words)
    for (const way of ['trong nước', 'châu Âu', 'khắp nơi']) expect(said.toLowerCase()).toContain(way.toLowerCase())
    expect(devices.sends).toEqual([])
  })
  // An order for an agent went nowhere, and nobody said so: its "read me both" got the choices of the question before them.
  it.each([['Tell Shop to read me both pages.', /read me both pages/i], ['Tell Shop to show both prices.', /show both prices/i], ['Tell Shop to give the two pages a title.', /give the two pages a title/i], ['Bảo Shop đọc cả hai trang.', /đọc cả hai trang/i]])('an order that has such words goes to its agent: "%s"', async (words, text) => {
    subject(); await tap(); claims = 'Which one first?'
    await say(words)
    expect(devices.sends.map((one) => [one.agentId, text.test(one.text)])).toEqual([[reader.agents().find((one) => one.name === 'Shop')!.id, true]])
  })
  it('an order and that question in one breath: both are heard', async () => {
    subject(); await tap(); claims = 'Which one first?'
    await say('Tell Shop to wait, and what are the choices?')
    expect(devices.sends.map((one) => one.agentId)).toEqual([reader.agents().find((one) => one.name === 'Shop')!.id])
  })
  it.each(['Mail should read both pages.', 'Get Mail to read out both pages.', 'Tell both to wait.', 'Tell it to read both pages.', 'Say both names on the page.', 'Read both pages and fix the typos.', 'Read both pages.', 'Đọc cả hai trang rồi sửa lỗi đi.'])('nor is this a question for them: "%s"', async (words) => {
    subject(); await tap(); claims = 'Which one first?'
    expect(await say(words)).not.toMatch(/Winter glaze is here",? or/)
  })
  it.each(['Show both.', 'Give me both.'])('what may be the answer "both" gets no list: "%s"', async (words) => {
    subject(); await tap(); claims = 'Which one first?'
    expect(await say(words)).not.toMatch(/"Winter glaze is here",? or "A bowl/)
  })
  it('of a question that two ask, it is known by either name, and what they choose then is that one\'s', async () => {
    const two = where(); decisions.join(two.id, { agent: reader.agents().find((one) => one.name === 'Site')!.id, message: 1 }, 'Shop and Site ask where gift cards may be sold.')
    const mail = subject(); talk.line({ touch: 'next', decision: mail.id }); await devices.says()
    const all = await say('What are the choices for Site?')
    expect(all.toLowerCase()).toContain('everywhere'); expect(all).toContain("That's for Shop and Site.")
    await say('Everywhere.')
    expect(devices.sends.filter((one) => one.agentId === reader.agents().find((mail) => mail.name === 'Mail')!.id)).toEqual([])
    expect(devices.sends.length).toBeGreaterThan(0)
  })
  it('of an agent that asks nothing, no other one\'s choices are read', async () => {
    subject(); await tap(); claims = 'Site asks nothing now.'
    expect(await say('What are the choices for Site?')).not.toMatch(/Winter glaze is here",? or/)
  })
  it.each(['Both.', 'Do both.', 'Use both subject lines.', 'All three.'])('and an answer is none of that: "%s"', async (words) => {
    subject(); await tap(); claims = 'Which one first?'
    expect(await say(words)).not.toMatch(/"Winter glaze is here",? or "A bowl/)
  })
})
