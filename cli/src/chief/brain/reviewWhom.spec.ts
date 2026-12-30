/** Whom words are for, with a model that is wrong about it: what of theirs is lost, what of the room's does something. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { LIMITS, openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'
import { nearer, openRoom, toWhom, type Overheard } from './toWhom.js'


describe('a judge that is wrong as it can be', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent, beta: Decision
  /** What the model says of whom words were for, what it was asked of, and what the talk's own model was. */
  let odds: number | undefined | (() => Promise<number | undefined>), overheard: Overheard[], asked: string[], voices: number, ahead: number
  let mind: string, book: Book
  beforeEach(async () => {
    book = new Book(folder())
    reader = new FakeReader()
    devices = new FakeDevices()
    ;[site] = ['Site', 'Shelf'].map((name) => reader.add(name))
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    overheard = []
    asked = []
    voices = 0
    ahead = 0
    odds = -5
    mind = '<say>[calm] I see.</say>'
    const delivery = openDelivery({ reader, decisions, devices }), session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text) => { asked.push(text); return { text: mind, tokens: 1 } }), close: async () => {} }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, now: () => Date.now() + ahead, whom: async (what) => { overheard.push(what); return typeof odds === 'function' ? await odds() : odds } })
    talk.line({ touch: 'talk' })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string, loud?: number): Promise<string> => {
    const from = devices.clips.length, ends = devices.ends
    talk.line({ heard: { id: `v${++voices}`, text, ...(loud !== undefined && { loud }) } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text).join(' ')
  }
  const puts = async (): Promise<void> => {
    beta = decisions.add({ isPrivate: false,
      kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Should I open it?').n, question: 'Open the beta to the testers?', options: ['Yes, open it', 'No, wait'],
      facts: [], spoken: 'The beta is ready. Open it to the testers tonight?', pick: 0, why: 'It is green.', topic: 'Open the beta', yes: 0, no: 1,
    })
    talk.line({ touch: 'next', decision: beta.id })
    await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open it to the testers')))
  }

  const firsts = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
  // At home, the model wrong: what got silence is said again.
  it.each([['the small one, please'], ['it should be blue all over'], ['my sister wants to see it'], ['còn cái màu xanh thì sao'], ['I would paint the fence first']])('H1 "%s" said again is heard', async (words) => {
    await say('how is Site'); odds = -4
    const first = await say(words), second = await say(words)
    expect(second).not.toBe('')
  })
  // In the middle of a talk, where no touch tells that they are theirs.
  it.each([['Đúng, mở đi.', 4], ['Chắc, anh thấy hơi sớm.', 4], ['Obviously, that is too early.', 4], ['Tom, I am coming', -5]] as const)('H1b "%s" right after Chief\'s question is whose the model says', async (words, says) => {
    await puts(); await say('Can you say that again?'); odds = says
    expect(await say(words)).toEqual(says > 0 ? expect.stringMatching(/\w/) : '')
    if (says < 0) expect(devices.sends).toEqual([])
  })
  // The first words after Chief began, or right after "Sent!", are mostly theirs. Not where they turn to a colleague and speak of lunch (chiefReaches.e2e.ts).
  it.each([['Are you coming for lunch?', ''], ['Can you close the door?', ''], ['Đi ăn trưa không?', ''], ['what about the small one', 'I see.']])('H1c "%s" right after “Sent!”, and the model thinks it is not for Chief: “%s”', async (words, answer) => {
    await puts(); await say('Yes, open it.'); odds = -3.5
    expect(await say(words)).toBe(answer)
  })
  it('H2 and said again in nearly the same words, or louder', async () => {
    await say('how is Site'); odds = -4
    expect(await say('the small one, please')).toBe(''); expect(await say('I said the small one!')).not.toBe('')
  })
  it('H3 in a full office people say each other\'s words again: that is none', async () => {
    await say('how is Site'); odds = -5
    for (const words of ['we met at three near the bridge', 'she took the train home', 'the soup was too hot', 'he never called me back']) expect(await say(words)).toBe('')
    expect(await say('we leave at noon with the kids')).toBe(''); expect(await say('at noon with the kids?')).toBe('')
  })
  it('H4 nor what only agrees: "yeah", "yeah"', async () => {
    await say('how is Site'); odds = -5
    expect(await say('yeah right you are')).toBe(''); expect(await say('yeah right you are')).toBe('')
  })
  // Taps.
  it('T1 the first words after a tap are for Chief, also where the talk was still on', async () => {
    await say('how is Site'); odds = -6
    for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train']) await say(words)
    talk.line({ touch: 'talk' })
    expect(await say('the small one, please')).not.toBe('')
  })
  it('T2 and after one that shut the microphone, with its answer still on its way', async () => {
    await say('how is Site'); odds = -6; talk.line({ touch: 'shut' }); await say('they sat there for an hour')
    talk.line({ touch: 'talk' })
    expect(await say('the small one, please')).not.toBe('')
  })
  it('T3 who stops Chief in the middle wants to speak: in a full office a doubt is for them', async () => {
    await say('how is Site'); odds = -5
    for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train', 'he never called me back']) await say(words)
    talk.line({ touch: 'stop' }); odds = -0.4
    expect(await say('no no, the small one')).not.toBe('')
  })
  it('T4 but what is plainly the room\'s is not: they had wanted it to stop', async () => {
    await say('how is Site'); odds = -5
    for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train']) await say(words)
    talk.line({ touch: 'stop' })
    expect(await say('and then he fell off his bike')).toBe('')
  })
  const office = async (): Promise<void> => { await say('how is Site'); odds = -6; for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train']) await say(words) }
  it.each(['Right.', 'true', "That's right.", 'Correct.', 'phải rồi', 'why?', 'what?'])('A4 "%s" to a question of Chief\'s own is that, in a full office too, where the judge is asked all the same as others have just spoken', async (words) => {
    await office(); odds = 6; mind = '<say>[curious] So no sign is needed?</say>'; await say('how is Shelf'); mind = '<say>[calm] I see.</say>'; odds = 0.5
    const of = overheard.length; expect(await say(words)).not.toBe(''); expect(overheard.length - of).toBe(1)
  })
  // Right after "Sent!".
  const CHANGES = ['no, yellow', 'yellow', 'not blue', 'I meant yellow', 'the other colour', 'a bit darker', 'and the frame white', 'only the front', 'neither', 'that was wrong', 'you got that wrong', 'on second thought yellow', 'at nine tonight', 'sorry', 'xin lỗi', 'I didn\'t say blue']
  it.each(CHANGES)('S2 "%s" in a quiet room: nobody is asked whose that was', async (words) => {
    await say('tell Shelf to paint it blue'); odds = -6
    const of = overheard.length; expect(await say(words)).not.toBe(''); expect(overheard.length - of).toBe(0)
  })
  it('S3 in a full office it is asked, and so is a long one, one that is somebody else\'s by its words, and the next that comes', async () => {
    await say('tell Shelf to paint it blue'); odds = 6
    const asks = async (words: string): Promise<number> => { const of = overheard.length; await say(words); return overheard.length - of }
    expect(await asks('we took the early train and sat there for more than an hour')).toBe(1)
    await say('tell Shelf to paint it blue'); expect(await asks('a bit darker')).toBe(0); expect(await asks('and the frame white')).toBe(1)
    await office(); odds = 6; await say('tell Shelf to paint it blue'); expect(await asks('a bit darker')).toBe(1)
  })
  it.each(['what is that?', 'what is it for?', 'what is the key for?', 'cái này để làm gì vậy'])('A5 "%s" to its question is for Chief, in a full office too', async (words) => {
    await office(); await puts(); const of = overheard.length; expect(await say(words)).not.toBe(''); expect(overheard.length - of).toBe(0)
  })
  // What the room says right after a question, with a word of its options in it or a yes at its head.
  const MIXED = ['hold that door', 'keep that chair', 'no the other table', 'the second floor is locked', 'I will bring it down later', 'no, she told me yesterday', 'yes we had that last week', 'open the window please', 'wait for me downstairs', 'leave the keys with Tom', 'open that window for me', 'just leave the cups there', 'how is it going', 'bye', 'okay put the kettle on', 'is this seat free']
  it.each(MIXED)('A1 "%s" in a full office: the model is asked, and nothing is said or sent where it gives it to the room', async (words) => {
    await office(); await puts()
    const of = overheard.length, said = await say(words)
    expect([overheard.length - of, said, firsts()]).toEqual([1, '', []])
  })
  it.each(MIXED)('A3 "%s" at home: it is answered, and nothing goes that they did not say', async (words) => {
    await say('how is Site'); await puts(); odds = -6
    const said = await say(words)
    expect(firsts()).toEqual([])
  })
  it.each(['what?', 'say that again', 'on Friday', 'yes', 'no', 'yes, open it', 'no, wait', 'open it', 'not tonight', 'wait until Monday', 'okay, go ahead', 'why?', 'the first one', 'open it tomorrow', 'Chief, what is the weather', 'how is Shelf', 'be quiet', 'tell Shelf to stop'])('A2 "%s": nobody is asked, in a full office either', async (words) => {
    await office(); await puts()
    const of = overheard.length, said = await say(words)
    expect(overheard.length - of).toBe(0); expect(said).not.toBe('')
  })

  const state = (): string => JSON.stringify([devices.sends.map((one) => one.text), decisions.get(beta?.id ?? '')?.how, decisions.get(beta?.id ?? '')?.until])
  const ROOM = ['put it on the table over there', 'the ones on the left', 'send it to her when you are home', 'we could delete it all and move', 'I would leave it for the winter', 'she said yes to him in the end', 'you go ahead, I take the stairs', 'is the lift still broken?', 'and he told them to stop', 'then we wait for the bus', 'let us do it on Sunday with the kids', 'he never called me back']

  // (1) What the judge gave to the room does nothing, whatever stands before it, and what stood stands.
  it.each(ROOM)('R1 "%s", a question of an agent before them', async (words) => {
    await say('how is Site'); await puts(); odds = -6
    const was = state(), clips = devices.clips.length, of = overheard.length
    const said = await say(words)
    if (overheard.length === of) return
    expect([said, state(), devices.clips.length]).toEqual(['', was, clips])
    // To whoever asked last: after a question of the room's it is said back first.
    if (words.endsWith('?')) expect([await say('yes'), state()]).toEqual(['Open it, yes?', was])
    expect(await say('yes')).toMatch(/^(?:Sent|Done|They have)/); expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Yes, open it'])
  })
  // (4) One sentence of the room's makes no call of what they say next in their other language.
  it.each(['có', 'ừ', 'không', 'có, mở đi', 'được'])('C1 "%s" to its question, after the room had spoken, is heard as without that', async (words) => {
    await say('how is Site'); await puts(); odds = -6
    await say('a ladder, no, the small one'); odds = 5
    const of = overheard.length, said = await say(words)
    expect(said).not.toBe('')
  })
  it('C2 nor of a long answer in it: the judge is asked', async () => {
    await say('how is Site'); await puts(); odds = -6
    await say('a ladder, no, the small one'); odds = 5
    mind = '<say>[calm] Đợi đến thứ hai à?</say>'
    expect(await say('khoan đã em ơi, chị thấy mấy cái hình trên đó chưa đẹp lắm, để thứ hai chị coi lại với mọi người rồi chị nói em biết nha')).toBe('Đợi đến thứ hai à?')
  })


  // A yes from across a full office is no yes yet: what it would send is said back first. Theirs, beside the Pro, goes at once.
  const whose = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
  const known = async (isFull: boolean): Promise<void> => {
    for (const words of ['how is Site', 'how is Shelf', 'how is Site', 'how is Shelf', 'how is Site']) await say(words, -20)
    odds = 6; if (isFull) await crowd()
  }
  const crowd = async (): Promise<void> => { odds = -6; for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train', 'he never called me back']) expect(await say(words, -33)).toBe(''); odds = 6 }
  it.each(['yes', 'yeah', 'okay', 'yes, open it', 'no', 'có'])('F1 "%s" from far away', async (words) => {
    await known(true); await puts()
    expect(await say(words, -34)).toMatch(/\?$/); expect(whose()).toEqual([])
    await say('yes', -21); expect(whose()).toHaveLength(1)
  })
  it.each(['yes', 'no', 'yes, open it'])('F2 "%s" beside the Pro goes at home however quiet, and is said back once where others were heard just now: who stands beside them is as loud', async (words) => {
    await known(false); await puts(); expect(await say(words, -23)).toMatch(/^Sent/)
    await crowd(); await puts(); expect(await say(words, -23)).toMatch(/\?$/); expect(whose()).toHaveLength(1)
    expect(await say('yes', -23)).toMatch(/Sent|Done|have (?:it|your)/); expect(whose()).toHaveLength(2)
  })
  it.each([['yes, open it', -34], ['yes', -27]])('F6 who stands farther away themselves says what it is to, or says it louder, and is not asked for ever: "%s" at %d dB', async (words, loud) => {
    await known(true); await puts(); for (const _ of [1, 2]) expect(await say('yes', -34)).toMatch(/\?$/)
    expect(await say(words, loud)).toMatch(/Sent|Done|have your/); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  it('F7 and each question of its own: what is said back is one yes, the next that is asked another', async () => {
    await known(true); await puts(); expect(await say('yeah', -34)).toMatch(/\?$/); await say('yes', -21); expect(whose()).toEqual(['Site: Yes, open it'])
    const next = decisions.add({ isPrivate: false, kind: 'other', agent: reader.agents()[1]!.id, message: reader.write(reader.agents()[1]!, 'agent', 'Print it?').n, question: 'Print the menu?', options: ['Yes, print it', 'No, wait'], facts: [], spoken: 'The menu is ready. Print it tonight?', pick: 0, why: 'It is done.', topic: 'Print the menu', yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: next.id }); await devices.until(() => devices.clips.some((clip) => clip.text.includes('Print it tonight')))
    expect(await say('yeah', -34)).toMatch(/\?$/); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  it('F3 at home a quiet yes is one', async () => { await known(false); await puts(); expect(await say('yes', -34)).toMatch(/^Sent/) })
  it('F4 an order from far away is asked first as well', async () => {
    await known(true); expect(await say('tell Shelf to stop', -34)).toMatch(/^Shall I tell Shelf/); expect(whose()).toEqual([])
    expect(await say('tell Site to wait', -20)).toMatch(/^Sent/); expect(whose()).toEqual(['Site: Wait.'])
  })
  it('F5 and where nobody can say how loud it was, so it is', async () => {
    odds = -6; await say('how is Site'); for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train', 'he never called me back']) await say(words)
    await puts(); odds = 6; expect(await say('yes')).toMatch(/\?$/); expect(await say('yes')).toMatch(/Sent to|it is with/i)
  })

  // Somebody new, in their first talk: the first yes there was sent whoever said it, as five sentences of theirs had to be known.
  const others = async (): Promise<void> => {
    odds = -6; for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train', 'he never called me back']) await say(words, -42)
    odds = 6
  }
  it.each(['yeah', 'yes, open it', 'no'])('N1 "%s" from the next table, with one sentence of theirs known', async (words) => {
    await say('how is Site', -22); await others(); await puts()
    expect(await say(words, -42)).toMatch(/\?$/); expect(whose()).toEqual([])
    expect(await say('yes', -24)).not.toBe(''); expect(whose()).toHaveLength(1)
  })
  it('N2 their own yes goes by the second, though it is said lower than their first words were', async () => {
    await say('hello, how is Site', -18); await others(); await puts(); expect(await say('yes', -27)).toMatch(/\?$/); expect(await say('yes', -27)).toMatch(/Sent to|it is with/i)
  })
  it('N3 with nothing known of their voice the first yes in a full office is said back, whoever it is, and theirs goes at once from then on, when nobody else is heard any more', async () => {
    await say('how is Site'); await others(); await puts()
    expect(await say('yes', -30)).toMatch(/\?$/); expect(whose()).toEqual([])
    expect(await say('yes', -30)).toMatch(/Sent to|it is with/i); expect(whose()).toEqual(['Site: Yes, open it'])
    ahead += 11 * 60_000
    await puts(); expect(await say('yes', -31)).toMatch(/Sent to|it is with/i); expect(whose()).toHaveLength(2)
  })
  // Three Pros in one office, and nobody else in it: a colleague's "Yes." to their own Chief, at the next desk but one.
  it('N5 one other voice is enough for a yes from much farther away to be said back', async () => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    await puts(); expect(await say('yes', -34)).toMatch(/\?$/); expect(whose()).toEqual([])
    expect(await say('yes', -22)).toMatch(/Sent to|it is with/i); expect(whose()).toHaveLength(1)
  })
  // Another Chief asks its person something, two desks from here: code alone took any question for theirs, as at home.
  it.each([['is the room\'s where the model says so', -2, ''], ['is theirs where it says that', 3, 'I see.']] as const)('N6 what only reads as an answer, from much farther away, is for the model to tell, at home too: it %s', async (_whose, says, answer) => {
    await known(false); await puts(); odds = says
    const asks = overheard.length
    expect(await say('The poster is ready. Print it?', -34)).toBe(answer); expect(overheard.length - asks).toBe(1)
    // Beside the Pro nobody is asked: they had answered it by then.
    await puts(); await say('Is it tested on a phone?', -21); expect(overheard.length - asks).toBe(1)
  })
  // Who has just tapped stands at the Pro.
  it('N7 the first words after a tap are theirs whatever they are about, but for a voice from much farther away', async () => {
    await known(false); odds = -2
    for (const [loud, answer] of [[-21, 'I see.'], [-34, '']] as const) {
      talk.line({ over: 'tap' }); talk.line({ touch: 'talk' })
      expect(await say('the soup was too hot', loud), `${loud}`).toBe(answer)
    }
  })
  it.each([['another Chief', "I'm passing that on. Sent to Shop!", -21], ['somebody further off', 'the soup was too hot', -34]])('N8 what %s said in between leaves them their first words', async (_who, words, loud) => {
    await known(false); odds = -4
    talk.line({ over: 'tap' }); talk.line({ touch: 'talk' })
    expect(await say(words, loud)).toBe('')
    expect(await say('she took the train', -21)).toBe('I see.')
  })
  it.each([['another Chief', "I'm passing that on. Sent to Shop!", -21], ['somebody further off', 'the soup was too hot', -34]])('N9 they tap and say nothing, and %s speaks: what waits is brought all the same, once', async (_who, words, loud) => {
    await known(false); odds = -4; await puts(); talk.line({ over: 'tap' }); talk.line({ touch: 'talk' })
    expect(await say(words, loud)).toContain('Open it to the testers tonight?')
    expect(devices.clips.at(-1)).toMatchObject({ answers: `v${voices}`, about: beta.id })
    expect(await say('she took the train', -34)).toBe(''); odds = 6
    // Two others were heard: a room of many, where it is said back once.
    if (loud === -34) expect(await say('yes', -21)).toMatch(/\?$/)
    expect(await say('yes', -21)).toMatch(/Sent to|it is with/i); expect(whose()).toHaveLength(1)
  })
  it.each([['another Chief', "I'm passing that on. Sent to Shop!", -21], ['somebody further off', 'the soup was too hot', -34]])('N9b and with a second tap, where %s was all that it heard, nothing is: they want it to rest', async (_who, words, loud) => {
    await known(false); odds = -4; await puts(); talk.line({ over: 'tap' }); talk.line({ touch: 'talk' })
    const from = devices.clips.length
    talk.line({ touch: 'shut' })
    expect(await say(words, loud)).toBe('')
    expect(devices.clips).toHaveLength(from)
  })
  // "Lunch?" "Yes.", beside the Pro, in their own voice and as loud as ever: it had been the yes to what Chief had asked before that.
  it.each(['Yes.', 'Sure.', 'Okay.', 'No.', 'Go ahead.', 'Ừ.'])('Q1 "%s" right after somebody else has asked something is said back first', async (words) => {
    await known(false); await puts(); odds = -5
    expect(await say('Do you want some lunch?', -24)).toBe('')
    expect(await say(words, -20)).toMatch(/\?$/); expect(whose()).toEqual([])
    expect(await say('yes', -20)).toMatch(/Sent|Done|have your/); expect(whose()).toHaveLength(1)
  })
  // "Are you coming for lunch?" "Yes, I am coming.": more than a yes, and nothing of it is what Chief had asked. Whose it is the model tells.
  it.each([['Yes, I am coming.', -5], ['No, not hungry yet.', -5], ['Yeah, give me five minutes.', -5], ['Ừ, tao xuống liền.', -5]] as const)('Q1b "%s" right after somebody else has asked something is to them where the model says so', async (words, says) => {
    await known(false); await puts(); odds = -5
    expect(await say('Do you want some lunch?', -24)).toBe('')
    odds = says
    expect(await say(words, -20)).toBe(''); expect(whose()).toEqual([])
  })
  it('Q1c and has an answer where the model thinks that it is for Chief', async () => {
    await known(false); await puts(); odds = -5
    expect(await say('Do you want some lunch?', -24)).toBe('')
    odds = 4
    expect(await say('Yes, I like it.', -20)).not.toBe('')
  })
  it.each([['who had asked nothing', 'the soup was too hot', 'yes'], ['who had, where theirs says what it is to', 'Do you want some lunch?', 'Yes, open it.']])('Q2 but goes at once after somebody %s', async (_who, words, theirs) => {
    await known(false); await puts(); odds = -5
    expect(await say(words, -24)).toBe('')
    expect(await say(theirs, -20)).toMatch(/Sent|Done|have your/); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  it('Q3 and where Chief has asked since, a yes is to that', async () => {
    await known(false); odds = -5; expect(await say('Do you want some lunch?', -24)).toBe('')
    await puts(); expect(await say('yes', -20)).toMatch(/Sent|Done|have your/); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  it('Q4 an order that Chief asked back about is no other', async () => {
    await known(false); expect(await say('tell Shelf to stop', -34)).toMatch(/Sent|Done|have your/)
    talk.line({ heard: { id: 'half', text: 'tell Shelf to use the short title', unsure: ['short'], loud: -20 } })
    await devices.until(() => devices.clips.some(({ text }) => /^Shall I tell Shelf/.test(text)))
    odds = -5; expect(await say('Do you want some lunch?', -24)).toBe('')
    expect(await say('Yes.', -20)).toMatch(/^Shall I tell Shelf/); expect(whose()).toHaveLength(1)
    expect(await say('Yes.', -20)).toMatch(/Sent|Done|have your/); expect(whose()).toHaveLength(2)
  })
  // Two Chiefs at neighbouring desks, in the first minute: code took the other one's question for theirs, and answered it.
  it.each([['The poster is ready. Print it?', 'Yes.'], ['The label is done. Send it to the shop?', 'Do it.'], ['The shop is ready. Open it tonight?', 'Yes.'], ['Poster xong rồi. In luôn không?', 'Có.']])('Q5 "%s" was answered as theirs, and "%s" after it is asked back all the same', async (words, yes) => {
    await known(false); await puts(); expect(await say(words, -26)).toBe('I see.')
    expect(await say(yes, -26)).toMatch(/\?$/); expect(whose()).toEqual([])
    expect(await say('Yes, open it.', -20)).toMatch(/Sent|Done|have your/); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  // They tapped, said nothing, and heard what waits. Then the other Chief spoke, again and again: each time the same question came once more.
  it('N10 what waits is brought once in a talk, however often somebody else speaks before their first words', async () => {
    await known(false); odds = -4; await puts(); talk.line({ over: 'tap' }); talk.line({ touch: 'talk' })
    const from = devices.clips.length
    talk.line({ nothing: true }); await devices.until(() => devices.clips.length > from)
    for (const words of ['The poster is ready. Print it?', "I'm passing that on. Sent to Shop!", 'the soup was too hot']) expect(await say(words, -34)).toBe('')
    expect(devices.clips.slice(from).map(({ text }) => text)).toEqual([expect.stringContaining('Open it to the testers tonight?')])
    // Their own words are heard as ever.
    odds = 1; expect(await say('what does it cost', -21)).toBe('I see.'); expect(await say('yes', -21)).toMatch(/\?$/); expect(await say('yes', -21)).toMatch(/Sent|Done|have your/)
  })
  it('N11 said again it is heard, but not from much farther away', async () => {
    await known(false); odds = -4
    for (const loud of [-34, -34]) expect(await say('it should be blue all over', loud)).toBe('')
    expect(await say('it should be blue all over', -22)).toBe('I see.')
  })
  // "Shall I tell Shelf to wait?", and the other Chief said "Yes?" three metres away: Shelf was told to wait (e2e/chiefBeside.e2e.ts, 2026-12-30).
  it('N12 a yes from much farther away to what Chief offered is asked once more, until it says what it is to', async () => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    talk.line({ heard: { id: 'half', text: 'tell Shelf to use the short title', unsure: ['short'], loud: -20 } })
    await devices.until(() => devices.clips.some(({ text }) => /^Shall I tell Shelf/.test(text)))
    for (const _ of [1, 2]) expect(await say('Yes.', -34)).toMatch(/^Shall I tell Shelf/)
    expect(whose()).toEqual([])
    await say('Yes, the short title.', -34); expect(whose()).toEqual([expect.stringMatching(/^Shelf: .*short title/i)])
    // An order from there is asked back, and is one where it is said again.
    expect(await say('tell Site to wait', -34)).toMatch(/^Shall I tell Site/)
    await say('tell Site to wait', -34); expect(whose()).toHaveLength(2)
  })
  // "Not yet." and "Yes.", both said to the other Chief three metres away: the first was asked back, and the second sent it (chiefBeside.e2e.ts, 1 of 5).
  const doubted = async (): Promise<void> => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    await puts(); await say('Yes, open it.', -20); expect(whose()).toHaveLength(1)
    expect(await say('Not yet.', -34)).toMatch(/Should I ask Site to stop\?$/)
  }
  it.each(['Yes.', 'Okay.', 'Exactly.', 'Yes, that is what I mean.'])('N13 "%s" from there is not enough for what was doubted from there', async (words) => {
    await doubted()
    for (const _ of [1, 2]) await say(words, -34)
    expect(whose()).toHaveLength(1)
  })
  it.each([['Yes.', -22], ['Yes, ask Site to stop.', -34], ['Tell Site to wait.', -34]])('N14 "%s" at %d dB is: beside the Pro, or with what it is to', async (words, loud) => {
    await doubted(); await say(words, loud); expect(whose()).toEqual(['Site: Yes, open it', expect.stringMatching(/^Site: .*(?:wait|stop)/i)])
  })
  // They said "Wait, no.", and were asked whether Site is told to wait. "No, wait." three metres away, to the other Chief, was theirs said twice.
  it.each([['No, wait.', -34, 1], ['No, wait.', -21, 2]] as const)('N17 "%s" at %d dB, after the same of theirs was asked back', async (words, loud, sent) => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    await puts(); await say('Yes, open it.', -20); expect(await say('No, wait.', -20)).toMatch(/Should I ask Site to stop\?$/)
    await say(words, loud); expect(whose()).toHaveLength(sent)
  })
  it('N15 and a no from there ends it, as nothing is sent for that', async () => {
    await doubted(); await say('No.', -34); await say('No.', -34); expect(await say('Yes.', -20)).not.toMatch(/Sent|Done/); expect(whose()).toHaveLength(1)
  })
  // Whoever sits at the next desk talks as much as they do. Each sentence of that one that was taken for theirs was learned from, until its loudness
  // was "how loud they mostly are", and nothing from there was far any more: one sentence in twenty-five went to the wrong agent.
  describe('how loud they are is learned from what is surely theirs', () => {
    /** The next desk's, taken for theirs by the words alone. */
    const beside = async (loud: number): Promise<void> => { odds = 6; for (let i = 0; i < 12; i++) await say(i % 2 ? 'Thanks.' : 'how is it going', loud) }
    const isDoubted = async (loud: number): Promise<boolean> => { await puts(); const n = whose().length, said = await say('Yes.', loud); return whose().length === n && /\?$/.test(said) }
    it('L1 and not from the next desk, however much is said there', async () => {
      for (const _ of [1, 2, 3]) await say('how is Site', -19)
      await beside(-30); odds = -6; await say('they sat there for an hour', -30); odds = 6
      expect([await isDoubted(-30), await isDoubted(-19)]).toEqual([true, false])
    })
    it('L2 with nothing known yet it is the sentence they tapped for, whatever was heard before it', async () => {
      await say('Tell me a joke.', -19); await beside(-34); odds = -6; await say('they sat there for an hour', -34); odds = 6
      expect([await isDoubted(-34), await isDoubted(-19)]).toEqual([true, false])
    })
    // Who picks from the list, or stops Chief with a touch, stands at the Pro as well: they never tapped, and nothing was known of their voice.
    it.each([['at once', ''], ['once somebody else has spoken', 'they sat there for an hour'], ['once another Chief has', "I'm passing that on. Sent to Shop!"]])('L5 and from what they say after any touch of theirs, %s', async (_when, others_) => {
      talk.line({ over: 'tap' }); await puts()
      if (others_) { odds = -6; await say(others_, -34); odds = 6 }
      await say('Not yet.', -19); talk.line({ over: 'tap' })
      await beside(-34); odds = -6; await say('they sat there for an hour', -34); odds = 6
      // While others are about each of theirs is said back, too.
      if (others_.startsWith('they')) ahead += 11 * 60_000
      expect([await isDoubted(-34), await isDoubted(-19)]).toEqual([true, false])
    })
    it('L4 nor at another computer of theirs, whose Pro hears them from elsewhere', async () => {
      const there = new Book(folder('bbbbbbbb'))
      for (let i = 0; i < 20; i++) there.write('talk', { t: new Date(Date.now() - 60_000 + i).toISOString(), heard: 'how is Site', said: 'It works.', loud: -36 })
      there.readOn(); book.readOn()
      const base = book.have(); book.take(there.after(base, 1e6).lines, base); talk.shared()
      await say('how is Site', -19); await beside(-36); odds = -6; await say('they sat there for an hour', -36); odds = 6
      expect([await isDoubted(-36), await isDoubted(-19)]).toEqual([true, false])
    })
    it('L3 and where they sit down farther away from it, their own agents by their names teach it that', async () => {
      for (const _ of [1, 2, 3]) await say('how is Site', -19)
      odds = -6; await say('they sat there for an hour', -30); odds = 6
      expect(await isDoubted(-30)).toBe(true); await say('Yes, open it.', -30)
      for (let i = 0; i < 12; i++) await say(i % 2 ? 'how is Shelf' : 'how is Site', -30)
      expect(await isDoubted(-30)).toBe(false)
    })
  })
  // "What waits?" from there was doubted, though nothing is sent for that, and what came next from there went for it.
  it('N16 a doubt is about what Chief then asked, and not about what is said next', async () => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    await puts(); await say('What waits?', -34)
    expect(await say('No, wait.', -34)).toMatch(/\?$/); expect(whose()).toEqual([])
  })
  // Nobody else had been heard there yet. "Not yet." three metres away, right after "Sent!", was asked back as any change of mind is, and the "Yes." from
  // there went (chiefBeside.e2e.ts, 1 of 8). At home one more yes is enough, from wherever they are.
  it('N19 what is asked back of words from far away is not sent by the first yes from there, also where nobody else was heard', async () => {
    await known(false); await puts(); await say('Yes, open it.', -20)
    for (const words of ['Not yet.', 'Yes.']) expect(await say(words, -34)).toMatch(/Should I ask Site to stop\?$/)
    expect(whose()).toEqual(['Site: Yes, open it']); await say('Yes.', -34); expect(whose()).toHaveLength(2)
  })
  it('N20 and at home a yes from there goes at once where it is to what Chief asked by itself', async () => {
    await known(false); for (const _ of [1, 2]) { await puts(); expect(await say('Yes.', -34)).toMatch(/Sent|Done|have your/) }
  })
  // To a colleague beside the Pro they are as loud as to Chief: once their voice was known, "Are we going for lunch?" had an answer (chiefRoom.e2e.ts).
  it.each([['at home a near voice says nothing of whom it speaks to', false, -2.6, ''], ['in a full office it tells theirs from the others\'', true, 1, 'I see.']] as const)('N18 %s', async (_what, isFull, says, answer) => {
    await known(isFull); odds = says
    expect(await say('it should be blue all over', -20)).toBe(answer)
    if (isFull) expect(await say('it should be green all over', -30)).toBe('')
  })
  it('N4 and where nobody else was heard their first yes goes at once', async () => {
    await puts(); expect(await say('yes', -45)).toMatch(/^Sent/)
  })

  // A quiet desk, and a full office, for a day, with a model that is wrong one time in ten.
  const OF_THEIRS = ['how is Site', 'what is going on', 'tell Shelf to wait', 'and the other one?', 'why is that', 'make it blue then', 'the small one', 'what a day', 'can you say that again', 'not that one', 'is it done', 'okay', 'tell me more', 'what did it cost', 'I think we should wait', 'who asked for that', 'never mind', 'sing me something', 'stop', 'thanks', 'good', 'how long does it take', 'leave it to Mia', 'show it on the page', 'and tomorrow?', 'that is wrong', 'I said the small one', 'what waits', 'next', 'later']
  const OF_THE_ROOM = ['did you see the match', 'the train was late again', 'pass me the salt', 'he never called me back', 'she is at the dentist', 'is this seat free', 'yeah right', 'I had the soup', 'no way', 'they moved the meeting', 'okay see you', 'hold that door', 'what?', 'yes', 'we met at three', 'the printer is stuck', 'who took my mug', 'open the window please', 'it rains all week', 'sure, tomorrow', 'nice shoes', 'how is it going', 'call me when you are down', 'the second floor is locked', 'no, she told me', 'that is what I said', 'leave the keys with Tom', 'he is in a call', 'ask Lisa', 'two coffees please']
  let seed = 7; const random = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const odd = (isTheirs: boolean): number => (random() < 0.1 ? -1 : 1) * (isTheirs ? 1 : -1) * (1.5 + 4 * random())
  it.each([['at home', 0], ['in a full office', 2]] as Array<[string, number]>)('a day %s: who says it again is heard, and nothing of the room\'s is sent', async (_, rooms) => {
    const all = OF_THEIRS.length * 4, quiet = ['okay', 'thanks', 'good', 'never mind'], lost: string[] = [], sent: string[] = []
    let silent = 0, answered = 0
    for (let i = 0; i < all; i++) {
      if (i % 8 === 0) { talk.line({ over: 'silence' }); talk.line({ touch: 'talk' }) }
      if (i % 5 === 4 && (!beta || decisions.get(beta.id)?.how)) await puts()
      for (let k = 0; k < rooms; k++) {
        const words = OF_THE_ROOM[(i * 2 + k) % OF_THE_ROOM.length]!, n = devices.sends.length
        odds = odd(false)
        if (await say(words, -31 - 6 * random())) answered++
        if (devices.sends.length > n) sent.push(words)
      }
      const words = OF_THEIRS[i % OF_THEIRS.length]!
      odds = odd(true)
      if (await say(words, -20 - 5 * random()) || quiet.includes(words)) continue
      silent++
      odds = odd(true)
      if (!await say(words, -18)) lost.push(words)
    }
    expect([lost, sent]).toEqual([[], []])
    // The model alone errs in 12 of theirs, and in 24 of the room's.
    expect(silent).toBeLessThan(12)
    expect(answered).toBeLessThan(40)
  }, 60_000)
})

describe('a slow one', () => {
  it.each([[-6, 'did it rain in the night?'], [-6, 'where did they put the ladder?'], [-6, 'is it still raining?'], [6, 'did it rain in the night?']] as Array<[number, string]>)('S1 odds %s for "%s", told after Chief would have said that it takes a moment', async (is, words) => {
    const book = new Book(folder()), reader = new FakeReader(), devices = new FakeDevices()
    reader.add('Site')
    const decisions = await openDecisions({ book, reader, model: 'm', log: () => {} }), session: Session = { ask: async () => ({ text: '<say>[calm] I see.</say>', tokens: 1 }), close: async () => {} }
    const steps: string[] = []
    const talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: (line) => { steps.push(line) }, trace: ((step: { code?: string[] }) => { if (step.code) steps.push(...step.code); return 'x' }) as never, limits: { ...LIMITS, word: 60 }, whom: async () => { await new Promise((done) => setTimeout(done, 250)); return is } })
    talk.line({ touch: 'talk' })
    const say = async (text: string): Promise<void> => { talk.line({ heard: { id: `v${Math.random()}`, text } }); await new Promise((done) => setTimeout(done, 40)); for (let i = 0; i < 100 && talk.turn(); i++) await new Promise((done) => setTimeout(done, 20)) }
    await say('how is Site')
    const from = devices.pieces.length
    await say(words)
    const said = devices.pieces.slice(from).map((clip) => `${clip.text}${clip.more ? ' …' : ''}`).join(' | ')
    if (is < 0) expect(said).toBe('')
    await talk.close(); decisions.stop()
  })
})

it('a key that does not come is waited for no longer than the word', async () => {
  const over = new AbortController(), told = toWhom({ heard: 'the small one', past: [] }, { baseUrl: 'http://127.0.0.1:1', model: 'm', key: () => new Promise(() => {}) }, over.signal)
  over.abort()
  expect(await told).toBeUndefined()
})
