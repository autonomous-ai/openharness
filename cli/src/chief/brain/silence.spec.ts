/** The one door out of a turn (silence.ts): in an open talk they hear something, or a reason that allows silence is written. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const QUESTION = 'The market sign is ready: should it show a fish or a crab?'
let devices: FakeDevices, decisions: Decisions, talk: Talk, gives: string, odds: number | undefined, judges: ((heard: string) => number) | undefined, isOrder: boolean | undefined, shop: ChiefAgent, steps: string[], next: string[], hears: number, told: boolean[], through: number | undefined, isSo: boolean
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new FakeDevices(); steps = []; next = []; told = []; hears = 0; gives = '<say></say>'; odds = 4; isOrder = through = judges = undefined; isSo = false
  const book = new Book(folder()), its = new FakeReader(), notes = await openNotes({ book, log: () => {} })
  shop = ['Site', 'Garden', 'Bakery'].map((name) => its.add(name))[2]!
  decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
  talk = openTalk({
    touches: async ({ heard }) => !/warm in here|sound tired|is a lot|Good question|coming at six/.test(heard),
    book, reader: its, decisions, notes, delivery: openDelivery({ reader: its, decisions, devices }), devices, session: { ask: async () => ({ text: next.shift() ?? gives, tokens: 1 }), close: async () => {} }, log: () => {},
    whom: async (asked) => { told.push(asked.isAlone === true); return judges?.(asked.heard) ?? (asked.heard.includes('Greta') ? -5 : odds) }, orders: async () => isOrder, through: async () => (through === undefined ? undefined : { through, telling: 0 }), claims: async ({ sentences }) => sentences.filter((one) => isSo || one.startsWith('Nobody has said how many')), trace: (step) => { steps.push(...step.code ?? []); return step.id ?? `t${++hears}` },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  its.write(shop, 'agent', QUESTION)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => { const from = devices.clips.length; steps.length = 0; talk.line({ heard: { id: randomUUID(), text, ms: 2_000 } }); await pass(8_000); return devices.clips.slice(from).map((one) => one.text).join(' ') }
/** Others were heard here some minutes ago, in a talk that is over: from then on the room is one of many. */
const wasMany = async (): Promise<void> => {
  talk.line({ touch: 'talk' }); await pass(100); odds = -6
  for (const words of ['Ben, could you pass the towel over there?', 'Ben, are you coming down for lunch then?', 'Mia, the kettle is boiling over.']) await say(words)
  talk.line({ over: 'silence' }); await pass(120_000); odds = 4
}
const opens = async (more: Partial<Decision> = {}): Promise<void> => {
  decisions.add({ kind: 'design', agent: shop.id, message: 1, question: QUESTION, options: ['A fish', 'A crab'], facts: [], spoken: QUESTION, pick: 0, why: 'x', yes: 0, topic: 'market sign', ...more })
  const from = devices.clips.length; talk.changed(); await pass(25_000); expect(devices.clips.length).toBeGreaterThan(from)
}

describe('the four of 2026-12-31', () => {
  it('1: they ask to hear it, and its name was heard wrongly', async () => {
    await wasMany(); await opens(); gives = `<say>[calm] ${QUESTION}</say>`
    expect(await say("Read mebakary's question.")).toContain('a fish or a crab?')
  })
  it("1 again, in English: a yes, and the name heard wrongly behind it", async () => {
    await wasMany(); await opens(); gives = `<say>[calm] Bakery asks whether the sign should show a fish or a crab.</say>`
    expect(await say("Yes. Read Mishak's question.")).toContain('a fish or a crab?')
    expect(devices.sends).toEqual([])
  })
  it.each(['Go ahead, read it to me.', 'Read it to me.', 'Yes, read it out.', 'Yeah, let me hear it.'])('who asks for it as Chief has just asked for a minute hears it, with no name: "%s"', async (words) => {
    await wasMany(); await opens()
    expect(await say(words)).toContain('a fish or a crab?')
    expect(devices.sends).toEqual([])
  })
  it.each(['What does Bakery need from me?', "Read me Bakery's question.", 'What does Bakery want?'])('who asks what an agent wants of them hears it: "%s"', async (words) => {
    await wasMany(); await opens(); talk.line({ over: 'silence' }); await pass(1_000); talk.line({ touch: 'talk' }); await pass(100)
    expect(await say(words)).toContain('a fish or a crab?')
    expect(devices.sends).toEqual([])
  })
  it('"What needs me?", in a room of many: they hear the question itself', async () => {
    await wasMany(); await opens(); talk.line({ over: 'silence' }); await pass(1_000); talk.line({ touch: 'talk' }); await pass(100)
    expect(await say('What needs me?')).toContain('a fish or a crab?')
  })
  it('2: the judge takes what they say into "Good time?" for the room\'s', async () => {
    await opens(); odds = -1.5
    expect(await say('Chị có nghe rõ không?')).not.toBe('')
  })
  it('3: an order with a name that nobody has, in a room of many', async () => {
    await wasMany(); await opens(); odds = -1
    expect(await say('Have George write one line about the Saturday morning market')).not.toBe('')
    expect(devices.sends).toEqual([])
  })
  it('4: a question about somebody, seconds after Chief\'s last word', async () => {
    await wasMany(); await opens(); await say('Yes.'); odds = -1.5
    expect(await say('What time does George have for opening now.')).not.toBe('')
    expect(devices.sends).toEqual([])
  })
  it('who is far off, and by the sound of it does not speak to it, gets no word', async () => {
    gives = '<say>[calm] Garden is still at work on the map.</say>'
    const asks = async (id: string, loud: number): Promise<void> => { talk.line({ heard: { id, text: 'How is Garden doing?', ms: 2_000, loud } }); await pass(8_000) }
    // Who had it before spoke lower than who has it now.
    talk.line({ touch: 'talk' }); await pass(100)
    for (const id of ['low1', 'low2', 'low3']) await asks(id, -36)
    talk.line({ over: 'silence' }); await pass(120_000)
    talk.line({ touch: 'talk' }); await pass(100); await asks('near', -25)
    odds = -1; gives = '<say></say>'
    const from = devices.clips.length
    talk.line({ heard: { id: 'far', text: 'Did you bring the ladder?', ms: 2_000, loud: -36, speechless: true } }); await pass(8_000)
    expect(devices.clips.slice(from).map((one) => one.text).filter(Boolean)).toEqual([])
    expect(devices.sends).toEqual([])
  })
  it('where the judge is sure that it is the room\'s, it is, and the reason is written', async () => {
    await wasMany(); await opens(); odds = -2.5
    expect(await say('Can we take the early train then?')).toBe('')
    expect(steps.join()).toContain('nothing was said: it was for somebody else in the room')
  })
})

/** What stands before their words. Every one of them leaves an open talk, with nobody else heard in it. */
const STANDS: Record<string, () => Promise<void>> = {
  '"Got a minute?"': async () => { await opens() },
  'the question itself': async () => { await opens(); await say('Yes.') },
  'what it has just answered': async () => { talk.line({ touch: 'talk' }); await pass(100); gives = '<say>[calm] Garden is still at work on the map.</say>'; await say('How is Garden doing?') },
}
const WAYS = [
  'Can you hear me all right?', 'Have George write one line about the market', 'What time does George open now.', "Read mebakary's question.", 'Tell Marcus the crab is nicer.', 'What did Bagel say about it?', 'What did you just tell Shaw?', 'The one with the claws I guess.',
  'I was thinking about something else.', 'That thing from this morning, you know.', 'Is the crab the one with the hat?', 'Could be either one really.', 'Hmm, my sister likes the other.', 'It smells of paint in here.', 'What was I going to ask you?',
  'Put it up in the kitchen then.', 'Say that in other words.', 'What was the first thing again?', 'So what does that mean for us?', 'We had fish on it last year.', 'Who made that one?', 'Oh the crab, the little one, ha.', 'Will that be done by Friday?',
  'Is that the thing for George?', 'Give it to whoever did the last one.', 'I never liked the old one.', 'Nobody told me about that.', 'Any news on the poster?', 'Sorry, I was on the stairs.', 'Show me what is left.', 'Who asked for that?',
  'Do we have to do that today?', 'Mishak can do that.', 'The door is open.', 'Turn it a bit to the left.', 'Which market is that for?', 'How long will it take then?', 'Make it nicer somehow.', 'He said it was fine.', 'I will be back in an hour.', 'Did anybody call?',
]
/** Two people who talk to each other, and neither to Chief. */
const TALKS = [
  ['Did you see the match last night?', 'He missed it again, just like in the spring.', 'Pass me the scissors, will you?', 'I will call you back in ten minutes, mum.'],
  ['Ben, are you coming down for lunch?', 'In a minute, I have to finish this.', 'They have soup today.', 'Again?'],
  ['Mum, are we still going tonight?', 'If the kids are asleep by then.', 'My sister can come over.', 'That would be nice.'],
]
describe.each(Object.keys(STANDS))('two people talk to each other right behind %s: nothing is said to them, and nothing goes', (stands) => {
  it.each(TALKS)('and with no judge to say whose they are: "%s", "%s"', async (...all) => {
    await STANDS[stands]!(); odds = undefined; gives = '<say></say>'
    const sent = devices.sends.length, said: string[] = []
    // "Again?" alone asks Chief to say it again.
    for (const words of all) if (words !== 'Again?') said.push(await say(words))
    expect([said.filter(Boolean), devices.sends.length]).toEqual([[], sent])
  })
  it.each(TALKS.flatMap((all) => [false, true].map((isMany) => [all, isMany] as const)))('%j (in a room of many: %s)', async (all, isMany) => {
    if (isMany) await wasMany()
    await STANDS[stands]!(); odds = -5; gives = '<say></say>'
    const sent = devices.sends.length, said: string[] = []
    for (const words of all) said.push(await say(words))
    expect([said.filter(Boolean), devices.sends.length]).toEqual([[], sent])
  })
  it.each([['He missed it again, just like in the spring.'], ['Are we still going to the cinema tonight?']])('where no word of theirs tells it they are asked back once, and hear no more: "%s"', async (first) => {
    await STANDS[stands]!(); odds = -5; gives = '<say></say>'
    const said: string[] = []
    for (const words of [first, 'By a mile, I would say.', 'That is how it goes with him.', 'It was the same last year.']) said.push(await say(words))
    expect(said.filter(Boolean).length).toBeLessThanOrEqual(1)
    expect(said.slice(1).filter(Boolean)).toEqual([])
  })
})
/** These only tell something: behind an answer of Chief's, with nothing asked, they want no word. */
const TELLS = /^(?:The one with|I |That thing|Could be|Hmm|It smells|Put it up|We had|Oh the|Nobody|Sorry|Mishak|The door|He said|Give it|Turn it|Make it)/
describe.each(Object.keys(STANDS))('right behind %s, nothing they say meets silence', (stands) => {
  for (const [name, set] of Object.entries({
    'the judge has them for the room and is not sure, and the model for nobody': () => { odds = -1.5; gives = '<say></say>' },
    'no verdict comes, and the model has no word': () => { odds = undefined; gives = '<say></say>' },
    'all that the model says is taken out': () => { odds = 4; gives = `<say>[calm] ${QUESTION}</say>` },
    'the judge is not sure, and the model asks back': () => { odds = 0.5; gives = '<say>[curious] What do you mean?</say>' },
  })) for (const isMany of [false, true]) it.each(WAYS.filter((one) => stands !== 'what it has just answered' || !TELLS.test(one)))(`"%s" (${name}${isMany ? ', in a room of many' : ''})`, async (words) => {
    if (isMany) await wasMany()
    await STANDS[stands]!(); set()
    const sent = devices.sends.length
    const heard = await say(words)
    expect(heard).not.toBe('')
    if (odds !== 4) expect(devices.sends.length).toBe(sent)
  })
})

// "I talked to my sister about the summer." behind their touch, alone at home: the judge had it for the room at -5, and it met silence 3 times of 3 (2027-01-01).
describe('who opened the talk themselves, and is the only voice', () => {
  const taps = async (): Promise<void> => { talk.line({ touch: 'talk' }); await pass(100); odds = -5; isSo = true; gives = '<say>That sounds nice.</say>' }
  const TELLS = ['I talked to my sister about the summer.', 'My sister is coming on Friday.', 'I had a long day.', 'The weekend was lovely.', 'Hôm qua tôi nói chuyện với chị tôi về mùa hè.', 'Hôm nay mệt quá.']
  it.each(TELLS)('is heard, whatever the judge says: "%s"', async (words) => {
    await taps(); expect(await say(words)).toBe('That sounds nice.'); expect(devices.sends).toEqual([])
  })
  it('and so behind a second touch in the same talk', async () => {
    await taps(); await say(TELLS[0]!); await taps(); expect(await say(TELLS[1]!)).toBe('That sounds nice.')
  })
  it('and so is what they tell on, sentence after sentence, and behind a question of theirs', async () => {
    await taps(); await say(TELLS[0]!)
    for (const words of ['She wants to rent a house by the lake.', 'What do you think?', 'She has saved up for it.']) { odds = words.endsWith('?') ? 3 : -5; expect(await say(words)).toBe('That sounds nice.') }
    expect(devices.sends).toEqual([])
  })
  it.each([
    'I might go with them.', 'I want to go there too.', 'Maybe I should go with them.', 'I think she is right.', 'You would like her.', 'You know how she is.', 'No, she is older than me.', 'Well, yes, it is far.', 'Yes, she told me about the lake.',
    'She planted roses in the garden.', 'Tôi cũng muốn đi.',
  ])('and so is "%s", and what comes behind it', async (words) => {
    await taps(); await say(TELLS[0]!); expect(await say(words)).toBe('That sounds nice.'); expect(await say('She wants to rent a house by the lake.')).toBe('That sounds nice.'); expect(devices.sends).toEqual([])
  })
  it.each(['Two weeks.', 'In June.', 'Really lovely.', 'Hai tuần.'])('and so is a word or two to what Chief asked them back: "%s"', async (words) => {
    await taps(); gives = '<say>How long will she stay?</say>'; await say(TELLS[0]!); gives = '<say>That sounds nice.</say>'
    expect(await say(words)).toBe('That sounds nice.'); expect(await say('She wants to rent a house by the lake.')).toBe('That sounds nice.'); expect(devices.sends).toEqual([])
  })
  it.each(['Hi Chief.', 'Hello.', 'Good morning, Chief.', 'Chào Chief.'])('and so is what they tell behind "%s"', async (words) => {
    await taps(); odds = 4; await say(words); odds = -5; expect(await say(TELLS[0]!)).toBe('That sounds nice.')
  })
  it.each(['Are we going for lunch?', 'Could you open the window please?', 'Who took my mug?', 'Send me that file when you have it.', 'Okay, see you tomorrow.'])('what asks or orders there is left to the judge: "%s"', async (words) => {
    await taps(); expect(await say(words)).toBe(''); expect(devices.sends).toEqual([])
  })
  it.each([['Did she like the house?', 'a question'], ['Greta, the kettle is on.', 'a name']])('"%s" behind it is left to the judge: %s', async (words) => {
    await taps(); await say(TELLS[0]!); expect(await say(words)).toBe('')
  })
  it('and so is what is told behind a question about an agent', async () => {
    await taps(); odds = 4; await say('How is Site?'); odds = -5; expect(await say('They moved the desk over there.')).toBe('')
  })
  it('a model that has nothing to say to it owes them a word', async () => {
    await taps(); gives = '<say></say>'; expect(await say(TELLS[0]!)).not.toBe('')
  })
  it('an order is asked first, as the judge speaks against it', async () => {
    await taps(); gives = '<say></say>'
    expect(await say('Tell Site to sweep the yard.')).toMatch(/\?$/); expect(devices.sends).toEqual([])
  })
  it.each(['Greta, did you call the dentist?', 'I deleted it, Mum, the photo is gone.', 'Minh ơi, người ta đợi kìa.'])('not where they call somebody by name: "%s"', async (words) => {
    await taps(); expect(await say(words)).toBe('')
  })
  it('not from further away than they are', async () => {
    const at = async (text: string, loud: number): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: randomUUID(), text, ms: 2_000, loud } }); await pass(8_000); return devices.clips.slice(from).map((one) => one.text).join(' ') }
    await taps(); odds = 4; await at('How is Site?', -20); await at('And how is Garden?', -20)
    await taps(); expect(await at(TELLS[0]!, -40)).toBe('')
  })
  it('not with others in the room', async () => {
    await wasMany(); await taps(); expect(await say(TELLS[0]!)).toBe('')
  })
  it('not in a talk that Chief began, which the room may go on beside', async () => {
    await opens(); odds = -5; gives = '<say>That sounds nice.</say>'
    expect(await say(TELLS[0]!)).toBe('')
  })
})

// "I need two of those for the calendar.", to "Delete the 9 old photo folders?", met silence one time of three: the judge leaned to the room, and what the model asked back had only words of
// theirs in it, which was taken for an echo (2027-01-01).
describe('what they say right behind an open question, as the only voice', () => {
  const ASKS = 'Delete the 9 old photo folders?', NEEDS = 'I need two of those for the calendar.', XOA = 'Xoá 9 thư mục ảnh cũ nhé?', CAN = 'Mình cần hai cái trong đó để làm lịch.'
  const put = async (spoken: string, options: string[]): Promise<void> => {
    const d = decisions.add({ kind: 'delete', agent: shop.id, message: 1, question: spoken, options, facts: [], spoken, pick: 0, why: 'x', yes: 0 })
    talk.line({ touch: 'next', decision: d.id }); await pass(8_000); expect(devices.clips.at(-1)!.text).toContain(spoken); odds = -2.3; gives = '<say></say>'
  }
  const inEnglish = () => put(ASKS, ['Delete them', 'Leave them']), inVietnamese = () => put(XOA, ['Xoá đi', 'Giữ lại'])
  it('hears the good question the model has for it', async () => {
    await inEnglish(); next = ['<say>[calm] Then leave them all for now, and tell Bakery which two to keep.</say>', '<say>[curious] Which two do you need for the calendar?</say>']
    expect(await say(NEEDS)).toBe('Which two do you need for the calendar?'); expect(devices.sends).toEqual([])
  })
  it('and in Vietnamese', async () => {
    await inVietnamese(); next = ['<say>[curious] Mình cần hai cái nào để làm lịch?</say>']
    expect(await say(CAN)).toBe('Cần hai cái nào để làm lịch?'); expect(devices.sends).toEqual([])
  })
  it.each([['<say></say>'], ['<say>You need two of those for the calendar.</say>'], ['<say>Then leave them all for now, and tell Bakery which two to keep.</say>']])('and where nothing of use comes, that it was heard and that the question is open: %s', async (one) => {
    await inEnglish(); gives = one
    expect(await say(NEEDS)).toBe(`Got it. Still open: ${ASKS}`); expect(devices.sends).toEqual([])
    // What they said stands in what goes, however they go on.
    await say('Yes.'); expect(devices.sends).toEqual([]); expect(devices.clips.at(-1)!.text).toContain('two of those for the calendar')
  })
  it('and where the model only reads the question again, they hear it once more', async () => {
    await inEnglish(); gives = `<say>${ASKS}</say>`
    expect(await say(NEEDS)).toContain(ASKS); expect(devices.sends).toEqual([])
  })
  it.each(['Which ones are those?', 'Show me the two for the calendar.'])('and what they ask for there is not met with "Got it.": "%s"', async (words) => {
    await inEnglish(); odds = -1
    const said = await say(words); expect(said).not.toBe(''); expect(said).not.toContain('Got it'); expect(devices.sends).toEqual([])
  })
  it('and a second time they hear only that it is open', async () => {
    await inEnglish(); await say(NEEDS); odds = 4
    expect(await say('The blue ones are from the lake.')).toBe('Got it. That question is still open.'); expect(devices.sends).toEqual([])
  })
  it('and so in Vietnamese', async () => {
    await inVietnamese()
    expect(await say(CAN)).toBe(`Nghe rồi. Vẫn còn câu này: ${XOA}`); await say('Ừ.'); expect(devices.sends).toEqual([])
  })
  it.each([NEEDS, 'But I need two.', 'I still use some of them.', 'Two are for the calendar.', 'The wedding ones are important.'].flatMap((words) => ['Delete them.', 'Yes, delete them.', 'Yes.', 'Go ahead.'].map((then) => [words, then])))('and it stands in what is read back then: "%s", "%s"', async (words, then) => {
    await inEnglish(); expect(await say(words)).toContain('Got it.'); odds = 4
    const back = await say(then), part = words.replace(/^But |[.]$/g, '').slice(4)
    expect(back).toContain(part); expect(devices.sends).toEqual([])
    await say('Yes.'); expect(devices.sends).toHaveLength(1); expect(devices.sends[0]!.text.split('\n')[0]).toContain(part)
  })
  it.each([[CAN, 'Xoá đi.', 'hai cái trong đó'], ['Nhưng mình cần hai cái.', 'Ừ, xoá đi.', 'cần hai cái'], ['Hai cái đó quan trọng.', 'Ừ.', 'quan trọng']])('and so in Vietnamese: "%s", "%s"', async (words, then, part) => {
    await inVietnamese(); expect(await say(words)).toContain('Nghe rồi.'); odds = 4
    expect(await say(then)).toContain(part); expect(devices.sends).toEqual([])
    await say('Ừ.'); expect(devices.sends).toHaveLength(1); expect(devices.sends[0]!.text.split('\n')[0]).toContain(part)
  })
  it.each(['It is warm in here.', 'You sound tired today.', 'Nine is a lot.', 'Good question.', 'He said he was coming at six.'].flatMap((words) => ['Delete them.', 'Yes.'].map((then) => [words, then])))('what is of no part of it is not: "%s", "%s"', async (words, then) => {
    await inEnglish(); await say(words); odds = 4
    const back = await say(then); expect(back).toMatch(/9 old photo folders\?$/); expect(back).not.toContain('say:'); expect(devices.sends).toEqual([])
    await say('Yes.'); expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Delete them'])
  })
  it.each(['Never mind the calendar.', 'Actually, no, I do not need two.'])('nor what they took back: "%s"', async (words) => {
    await inEnglish(); await say(NEEDS); odds = 4; await say(words)
    expect(await say('Delete them.')).not.toContain('calendar')
  })
  it.each(['Never mind the rest.', 'Never mind the mess.', "I don't need more than two.", 'I do not need two more.', 'I have two printed already.', 'I have them already.', 'My brother does not need them.'].flatMap((words) => ['Yes.', 'Delete them.'].map((then) => [words, then])))('but a limit is not taken back by what is of something else: "%s", "%s"', async (words, then) => {
    await inEnglish(); await say(NEEDS); odds = 4; await say(words)
    expect(await say(then)).toContain('two of those for the calendar'); expect(devices.sends).toEqual([])
  })
  it('nor is what somebody else needs, by what they need themselves', async () => {
    await inEnglish(); await say('My sister needs them.'); odds = 4; await say('I have them already.')
    expect(await say('Delete them.')).toContain('sister')
  })
  it.each(['Mấy cái còn lại không cần nữa.', 'Chị mình không cần nữa.', 'Cái loa này không cần nữa.'])('and so in Vietnamese: "%s"', async (words) => {
    await inVietnamese(); await say(CAN); odds = 4; await say(words)
    expect(await say('Xoá đi.')).toContain('hai cái trong đó'); expect(devices.sends).toEqual([])
  })
  it.each(['There are photos of Grandma in there.', 'They belong to Ben.', 'The lake is for the calendar.', 'I promised Anna the wedding.', "I'm not sure about the wedding ones.", "I don't need the wedding ones."])('whatever else they say of it stands in the read-back: "%s"', async (words) => {
    await inEnglish(); expect(await say(words)).toContain('Got it.'); odds = 4
    expect(await say('Delete them.')).toContain(words.split(' ').at(-1)!.replace('.', '')); expect(devices.sends).toEqual([])
  })
  // Garden is an agent here: what it is to do with them is of the question, and no order for it (2027-01-01).
  it.each(['Garden must see them first.', 'Garden wants two of them.', 'Garden still works with those.', 'Site had better check them.'].flatMap((words) => ['Delete them.', 'Yes.'].map((then) => [words, then])))('and what another agent has to do with it stands there too: "%s", "%s"', async (words, then) => {
    await inEnglish(); expect(await say(words)).toContain('Got it.'); odds = 4
    const part = words.slice(0, -1); expect(await say(then)).toContain(part); expect(devices.sends).toEqual([])
    await say('Yes.'); expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual([expect.stringContaining(part)])
  })
  it('and so where they surely speak to Chief: "Garden has to see them first."', async () => {
    await inEnglish(); odds = 4; expect(await say('Garden has to see them first.')).toMatch(/^Should I ask Garden to look at .* first\?$/)
    expect(await say('Delete them.')).toContain('Garden has to see them first'); expect(devices.sends).toEqual([])
    await say('Yes.'); expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual([expect.stringContaining('Garden has to see them first')])
  })
  it('and so in Vietnamese: "Garden phải xem trước đã."', async () => {
    await inVietnamese(); expect(await say('Garden phải xem trước đã.')).toContain('Nghe rồi.'); odds = 4
    expect(await say('Ừ.')).toContain('Garden phải xem trước'); expect(devices.sends).toEqual([])
  })
  it.each(["That's a lot of folders.", 'That is a lot of them.', 'So many folders.', 'Wow, so many.', "That's quite a lot of old photos."].flatMap((words) => ['Delete them.', 'Yes.'].map((then) => [words, then])))('a remark on how many there are names no part: "%s", "%s"', async (words, then) => {
    await inEnglish(); await say(words); odds = 4
    expect(await say(then)).toMatch(/delete the 9 old photo folders\?$/); await say('Yes.')
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Delete them'])
  })
  it.each(['Nhiều thế.', 'Nhiều thư mục thế.', 'Sao nhiều quá.'])('and none in Vietnamese: "%s"', async (words) => {
    await inVietnamese(); await say(words); odds = 4; await say('Ừ.'); await say('Ừ.')
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Xoá đi'])
  })
  it.each([['Lots to leave.', 'Lots to leave'], ['There are plenty of good ones.', 'good ones'], ['There are many I still need.', 'I still need'], ['I still need some of them.', 'Which ones should stay?'], ['I still need them.', 'I still need them']])('and with a word more it is one: "%s"', async (words, part) => {
    await inEnglish(); const first = await say(words); odds = 4; const next = await say('Delete them.'); expect([first, next]).toEqual([expect.anything(), expect.stringContaining(part)]); expect(devices.sends).toEqual([])
  })
  it.each([['Nhiều cái giữ lại quá.', 'giữ lại'], ['Nhiều cái của mình quá.', 'của mình']])('and so in Vietnamese: "%s"', async (words, part) => {
    await inVietnamese(); await say(words); odds = 4; expect((await say('Ừ.')).toLowerCase()).toContain(part); expect(devices.sends).toEqual([])
  })
  it.each(['No, I do not.', "Oh wait, I don't.", 'All nine.'])('and what they need no more does not stand there: "%s"', async (words) => {
    await inEnglish(); await say('I still need them.'); odds = 4; await say(words); devices.sends.length = 0
    expect(await say('Delete them.')).not.toContain('need')
  })
  it.each(['They need to go.', 'The old folders need to go.', 'They need to be deleted.', 'I need to do it.'])('nor does what only agrees: "%s"', async (words) => {
    await inEnglish(); await say(words); odds = 4; expect(await say('Delete them.')).not.toContain('need')
  })
  // What is of Garden alone had gone to the one that asked (2027-01-01).
  it.each(['Garden needs to stop.', 'Garden has to wait.', 'Garden, stop.', 'Garden needs to know that.', 'Garden, yes.', 'Garden did well today.', 'Garden can have the big table.'])('what is said of another agent alone goes to nobody else: "%s"', async (words) => {
    await inEnglish(); await say(words); odds = 4; for (const one of ['Delete them.', 'Yes.']) expect(await say(one)).not.toContain('Garden')
    expect(devices.sends.filter((one) => one.agentId === shop.id).map((one) => one.text.split('\n')[0])).toEqual(['Delete them'])
  })
  it('but how many of whose is one: "A lot of them are Ben\'s."', async () => {
    await inEnglish(); await say("A lot of them are Ben's."); odds = 4; expect(await say('Delete them.')).toContain('Ben'); expect(devices.sends).toEqual([])
  })
  it('"Keep two for the calendar." is kept', async () => {
    await inEnglish(); expect(await say('Keep two for the calendar.')).toContain('Got it.'); odds = 4
    expect(await say('Yes.')).toContain('two for the calendar'); expect(devices.sends).toEqual([])
  })
  it('a yes behind a remark to another kind of question is read back with it', async () => {
    await put('Send the newsletter to all 40 customers?', ['Send it', 'Wait']); await say('Ben has not paid yet.'); odds = 4
    expect(await say('Yes.')).toMatch(/send it.*Ben has not paid yet.*\?$/i); expect(devices.sends).toEqual([])
    await say('Yes.'); expect(devices.sends).toHaveLength(1)
  })
  it('and "Delete all of them." takes it back', async () => {
    await inEnglish(); await say(NEEDS); odds = 4; expect(await say('Delete all of them.')).not.toContain('calendar')
  })
  it('a question that is settled meanwhile is not called open', async () => {
    await inEnglish(); decisions.close(decisions.open()[0]!.id, 'typed', {}); expect(await say(NEEDS)).not.toContain('open')
  })
  it('a stump of a question is not read out', async () => {
    await put('Bakery wants to delete the 9 old photo folders. Okay?', ['Delete them', 'Leave them']); expect(await say(NEEDS)).toBe('Got it. That question is still open.')
  })
  it('a statement said back with a question mark is an echo', async () => {
    await inEnglish(); gives = '<say>The kettle is on?</say>'; expect(await say('The kettle is on.')).not.toContain('kettle')
  })
  it('whatever the judge has of it, where a yes deletes, but not where somebody is called by name', async () => {
    await inEnglish(); odds = -6; expect(await say(NEEDS)).toBe(`Got it. Still open: ${ASKS}`)
    expect(await say('Greta, I need two of those for the calendar.')).toBe('')
  })
  it.each(['My sister needs them.', NEEDS, 'Save the wedding.'])('and behind what was read back it is heard too, and the next yes is to all of it: "%s"', async (words) => {
    await inEnglish(); odds = 4; expect(await say('Yes.')).toMatch(/^Should I ask Bakery to delete/); odds = -2.3
    expect(await say(words)).toContain('Got it.'); odds = 4
    expect(await say('Yes.')).toContain(words.split(' ').at(-1)!.replace('.', '')); expect(devices.sends).toEqual([])
  })
  it.each(['Save the wedding.', 'Khoan xoá Đà Lạt.'])('what has the form of an order and names a part of it is heard, and stands in the read-back: "%s"', async (words) => {
    await (words.startsWith('K') ? inVietnamese() : inEnglish()); expect(await say(words)).toMatch(/^(?:Got it|Nghe rồi)\./); odds = 4
    expect(await say(words.startsWith('K') ? 'Ừ.' : 'Yes.')).toContain(words.split(' ').at(-1)!.replace('.', '')); expect(devices.sends).toEqual([])
  })
  it('not with others about', async () => {
    await wasMany(); await inEnglish(); expect(await say(NEEDS)).toBe('')
  })
})

describe('they ask for quiet', () => {
  it.each(['Quiet for an hour.', 'Be quiet for an hour, please.', 'Im lặng một tiếng nhé.'])('"%s": it is at once, and nothing new comes until then', async (words) => {
    talk.line({ touch: 'talk' }); await pass(100); gives = '<say>[calm] Garden is still at work on the map.</say>'; await say('How is Garden doing?')
    const heard = await say(words)
    expect(heard).toMatch(/^(?:\[\w+\] )?(?:Quiet for an hour\.|Im lặng (?:trong )?một tiếng\.)$/)
    talk.line({ over: 'end' }); talk.line({ pro: true, quiet: true })
    const from = devices.clips.length
    decisions.add({ kind: 'design', agent: shop.id, message: 1, question: QUESTION, options: ['A fish', 'A crab'], facts: [], spoken: QUESTION, pick: 0, why: 'x', yes: 0, topic: 'market sign' })
    talk.changed(); await pass(55 * 60_000)
    expect(devices.clips.slice(from)).toEqual([])
    // Who asks something in that time hears the answer alone.
    talk.line({ touch: 'talk' }); await pass(100)
    expect(await say('How is Garden doing?')).not.toMatch(/fish|crab|Bakery/)
    expect(devices.sends).toEqual([])
  })
})

it.each(['Delete them.', 'Leave them.', 'Tell Site to stop.'])('"%s" stays theirs where somebody asks something behind it in the same recording', async (own) => {
  talk.line({ touch: 'talk' }); await pass(100); for (const words of ['How is Site?', 'How is Garden?']) await say(words)
  const put = decisions.add({ kind: 'delete', agent: shop.id, message: 1, question: 'Delete the 9 old photos?', options: ['Delete them', 'Leave them'], facts: [], spoken: 'Delete the 9 old photos?', pick: 0, why: 'x', yes: 0, no: 1, topic: 'photos' })
  talk.line({ touch: 'next', decision: put.id }); await pass(3_000); expect(devices.clips.at(-1)!.text).toContain('photos')
  const all = `${own} Do you want a coffee?`, from = devices.clips.length
  through = 0.98; gives = '<say>[calm] Always. Black, two sugars.</say>'; judges = (heard) => (heard.includes('coffee') ? -3.9 : 5)
  talk.line({ speaking: true }); talk.line({ perhaps: { id: 'p1', text: own, loud: -21 } }); await pass(300)
  talk.line({ perhaps: { id: 'p2', text: all, loud: -21 } }); await pass(200)
  talk.line({ heard: { id: 'h', text: all, ms: 700, loud: -21 } }); await pass(8_000)
  const said = devices.clips.slice(from).map(({ text }) => text).join(' ')
  expect(said).toMatch(/photos|Site/i); expect(said).not.toContain('sugars')
})
describe('a talk that goes on', () => {
  const runs = async (): Promise<void> => { talk.line({ touch: 'talk' }); await pass(100); gives = '<say>[calm] Garden is on the last bed.</say>'; await say('How is Garden doing?'); gives = '<say>[calm] Something warm, a soup maybe.</say>' }
  // "Chief, any ideas for tonight's dinner?" met silence, as dinner is what people speak of with each other (2026-12-31).
  it.each(['Chief, any ideas for dinner tonight?', 'What should I cook tonight, Chief?'])('who calls Chief by its name is answered, whatever the judge says: "%s"', async (words) => {
    await runs(); odds = -5
    expect(await say(words)).not.toBe('')
    expect(devices.sends).toEqual([])
  })
  it('an order with its name in it that the judge has for the room\'s is asked about first', async () => {
    await runs(); odds = -5; isOrder = true
    expect(await say('Chief, tell Garden to water the roses.')).toMatch(/\?$/)
    expect(devices.sends).toEqual([])
  })
  it('the judge is told that nobody else was heard, until somebody is', async () => {
    await runs(); told.length = 0
    await say('What would you cook?'); expect(told).toEqual([true])
    odds = -5; expect(await say('Mum, the soup is on the table.')).toBe('')
    odds = 4; told.length = 0; await say('And with it?'); expect(told).toEqual([false])
  })
  it('nor where others work', async () => {
    await wasMany(); await runs(); told.length = 0
    await say('What would you cook?'); expect(told).toEqual([false])
  })
  it('what the judge is not sure of is answered, in the language they said it in', async () => {
    await runs(); odds = -1.9; gives = '<say>[calm] Ba việc vẫn đang chờ.</say>'
    expect(await say('Em xong chưa?')).toMatch(/Ba việc|chưa|không/)
    expect(steps.join()).toContain('it was said right to Chief')
    expect(steps.join()).not.toContain('nothing in it says that it is for Chief')
  })
  // The judge leaned to the room, a touch just before had outweighed that, and an agent was asked it in their words (2026-12-31).
  it.each(['Is there a second bucket in the garden?', 'How many tulips does Garden have left?'])('what the judge leans to the room with gets a word, and goes to nobody by itself: "%s"', async (words) => {
    await opens(); talk.line({ touch: 'talk' }); await pass(100); odds = -1.4; gives = '<say>[calm] Nobody has said how many there are.</say>'
    expect(await say(words)).not.toBe('')
    expect(devices.sends).toEqual([])
  })
  it('and the judge for Chief, its agent is asked at once', async () => {
    await opens(); talk.line({ touch: 'talk' }); await pass(100); odds = 4; gives = '<say>[calm] Nobody has said how many there are.</say>'
    await say('How many tulips does Garden have left?')
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^How many tulips/) }])
  })
})

// "Why?" was made out as "Wong.", "Wow." and "Mom," right behind Chief's answer, and two seconds of speech as no word at all: silence, each time (2026-12-31).
describe('a voice right behind Chief that nobody can make out', () => {
  const SORRY = "I couldn't make that out. Once more?"
  const line = async (more: object): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: randomUUID(), text: '', ms: 0, ...more } }); await pass(8_000); return devices.clips.slice(from).map((one) => one.text).join(' ') }
  const runs = async (): Promise<void> => { talk.line({ touch: 'talk' }); await pass(100); odds = 4; gives = '<say>[calm] Garden is on the last bed.</say>'; await line({ text: 'How is Garden doing?', loud: -20 }); gives = '<say></say>'; odds = -5 }
  describe.each([['at home', async () => {}], ['with others about', wasMany]] as const)('%s', (_, room) => {
    it.each(['Wong.', 'Wow.', 'Mom,', 'Mom.'])('one short word as near as theirs is asked for once more: "%s"', async (text) => {
      await room(); await runs()
      expect(await line({ text, loud: -21 })).toBe(SORRY)
      expect(devices.sends).toEqual([])
    })
    it('speech with no word in it is asked for once more, and only once', async () => {
      await room(); await runs()
      expect(await line({ tooMany: true })).toMatch(/\?$/)
      expect(await line({ tooMany: true })).toBe('')
    })
  })
  it.each([undefined, 0.03])('also where a long pause was waited out behind it (it is through: %s)', async (chance) => {
    await runs(); through = chance; await pass(13_000)
    talk.line({ perhaps: { id: 'waited', text: 'Mom,' } }); await pass(500)
    expect(await line({ id: 'waited', text: 'Mom,', loud: -21 })).toBe(SORRY)
  })
  it('nor is the first of a talk left without a word, where others work', async () => {
    await wasMany(); talk.line({ touch: 'talk' }); await pass(1_000)
    expect(await line({ tooMany: true })).toMatch(/\?$/)
  })
  it('but not from much farther away, nor where more was said and the judge is sure', async () => {
    await runs(); expect(await line({ text: 'Mom.', loud: -45 })).toBe('')
    await runs(); expect(await line({ text: 'Mom, the kettle is boiling.', loud: -21 })).toBe('')
  })
})

// "The wide view shows more plants.", and then all of the question once more, with Chief's advice (2026-12-31).
describe('an answer ends there', () => {
  const POSTER = 'A close-up reads from far away, a wide view shows more plants. Which one for the poster?'
  const heardIt = async (): Promise<void> => {
    isSo = true
    const d = decisions.add({ kind: 'design', agent: shop.id, message: 1, question: 'Close-up or wide view for the poster?', options: ['Close-up', 'Wide view'], facts: [], spoken: POSTER, pick: 0, why: 'x', yes: 0, topic: 'poster' })
    talk.line({ touch: 'next', decision: d.id }); await pass(8_000)
    expect(devices.clips.at(-1)!.text).toContain('Which one for the poster?')
  }
  it('the question that they were asked is not read again behind it by the model', async () => {
    await heardIt(); gives = `<say>[calm] It is easy to see. ${POSTER} I'd say the close-up.</say>`
    expect(await say('Why that one?')).toBe('It is easy to see.')
  })
  it('nor by code, in the talk after that one', async () => {
    await heardIt(); talk.line({ over: 'end' }); await pass(30_000); talk.line({ touch: 'talk' }); await pass(100)
    gives = '<say>[calm] The wide view for the poster shows more plants.</say>'
    expect(await say("What's good about Bakery's wide view for the poster?")).toBe('The wide view for the poster shows more plants.')
    // And it is before them again.
    gives = '<say>[calm] It reads from far away.</say>'; await say('And the close-up?')
    expect(await say('Wide view.')).not.toBe(''); await pass(8_000)
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/wide view/i) }])
  })
  it('but who has not heard it for a while hears what it is about', async () => {
    await heardIt(); talk.line({ over: 'end' }); await pass(20 * 60_000); talk.line({ touch: 'talk' }); await pass(100)
    gives = '<say>[calm] The wide view for the poster shows more plants.</say>'
    expect(await say("What's good about Bakery's wide view for the poster?")).toContain('Which one for the poster?')
  })
})

// "Greta, one second. Tell Pixel to make the button round.": the order was dropped with the word to Greta (2026-12-31).
describe('an order behind a word to somebody else', () => {
  it.each(['Greta, one second. Tell Garden to water the roses.', 'Hang on, Greta. Tell Garden to water the roses.', 'Greta, chờ chút. Bảo Garden tưới hoa hồng đi.', "Sorry Greta, just a moment. Ask Garden to water the roses."])('is for Chief, without that word: "%s"', async (words) => {
    talk.line({ touch: 'talk' }); await pass(100); odds = 4; isOrder = true; gives = '<say></say>'
    const said = await say(words)
    // The stand-in calls no tool: they hear that it did not go, and are asked for it.
    expect(said).toMatch(/Garden to water the roses\?|Bảo Garden tưới hoa hồng đi nhé\?/)
    expect(said).not.toMatch(/Greta|second|moment|chờ/)
  })
  it.each(['Greta, one second. Tell Garden it is raining, will you, when you go out.', 'Greta, one second. The roses need water.', 'Greta, tell Peter to water the roses.'])('and what is all for them is let be: "%s"', async (words) => {
    talk.line({ touch: 'talk' }); await pass(100); odds = 4; isOrder = false; gives = '<say></say>'
    await say(words)
    expect(devices.sends).toEqual([])
  })
})

// An order that had stood whole was judged as one with what strangers said behind it in the same recording, "for the room", and went with that (2027-01-01).
describe('an order with others talking behind it', () => {
  const ORDER = 'Tell Site to print the menu.', REST = 'so Greta is out there and then they all went up because it was late'
  /** They say [words] in one recording, with a pause behind each; [last] is what was made out of all of it. */
  const inOne = async (words: string[], last: string, reads = 1): Promise<string> => {
    const from = devices.clips.length, began = Date.now()
    talk.line({ speaking: true })
    through = reads
    for (const text of words) { talk.line({ perhaps: { id: randomUUID(), text } }); await pass(3_000); through = 0.02 }
    talk.line({ heard: { id: randomUUID(), text: last, ms: Date.now() - began, unsure: last.split(' ').slice(6) } }); await pass(9_000)
    return devices.clips.slice(from).map((one) => one.text).join(' ')
  }
  const opensIt = async (isMany: boolean): Promise<void> => { if (isMany) await wasMany(); talk.line({ touch: 'talk' }); await pass(100) }
  it.each([[ORDER, true], ['Tell Site to print a menu.', true], [ORDER, false]])('is judged by itself, and read back: made out as "%s" by then, others heard here before: %s', async (order, isMany) => {
    await opensIt(isMany); await say('What is there?'); isOrder = true
    const said = await inOne([ORDER, `${order} so Greta`], `${order} ${REST}`)
    expect(said).toMatch(/Site/)
    expect(said).toMatch(/print (?:the|a) menu/)
    expect(said).not.toContain('Greta')
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it('also where it ends as half of something', async () => {
    await opensIt(true); await say('What is there?'); isOrder = true
    expect(await inOne([ORDER, `${ORDER} so Greta and the`], `${ORDER} so Greta and the`)).toMatch(/print the menu/)
  })
  it.each([true, false])('the last words of it count, and not those at its pause; others heard here before: %s', async (isMany) => {
    await opensIt(isMany); await say('What is there?'); isOrder = true
    expect(await inOne(['Tell Garden to print the menu.'], `Tell Site to print the menu. ${REST}`)).toMatch(/Site(?!.*Garden)/)
    expect(await inOne([ORDER], `Tell Site not to print the menu. ${REST}`)).toMatch(/Site not to print the menu\?/)
    expect(devices.sends).toEqual([])
  })
  it.each([['Tell Site to print the menu.', 'Tell Site to print the venue.', /venue/], ['Tell Site to print twenty five.', 'Tell Site to print 25.', /25/], ['Tell Site to fix the homepage.', 'Tell Site to fix the home page.', /home page/]])('nor is it lost where its last word is another by then: "%s", "%s"', async (stood, last, says) => {
    await opensIt(true); await say('What is there?'); isOrder = true
    const said = await inOne([stood], `${last} ${REST}`)
    expect(said).toMatch(says)
    expect(said).not.toContain('Greta')
    expect(devices.sends).toEqual([])
  })
  it('what they say on by themselves is read back with it, where nobody else was heard', async () => {
    await opensIt(false); await say('What is there?'); isOrder = true
    judges = (heard) => (heard.includes('menu') && heard.includes('pizza') ? -2 : 4)
    expect(await inOne([ORDER], `${ORDER} And put the pizza on top, please.`)).toMatch(/pizza/)
  })
  it.each([true, false])('a limit is not lost either with a sentence before it; others heard here before: %s', async (isMany) => {
    await opensIt(isMany); await say('What is there?'); isOrder = true
    expect(await inOne([ORDER], `${ORDER} In green. But not before nine. ${REST}`)).toMatch(/not before nine/)
  })
  it.each([true, false])('nor is a limit right behind it lost, or a no; others heard here before: %s', async (isMany) => {
    await opensIt(isMany); await say('What is there?'); isOrder = true
    expect(await inOne([ORDER], `${ORDER} But not before nine, Greta says. They all went up.`)).toMatch(/not before nine/)
    await say('No.')
    expect(await inOne([ORDER], `${ORDER} No, leave it. Greta is coming over now.`)).not.toMatch(/Should I tell Site to print the menu\?$/)
    expect(devices.sends).toEqual([])
  })
  it.each([true, false])('where what the others said reads as whole too, the first is heard all the same; others heard here before: %s', async (isMany) => {
    await opensIt(isMany); await say('What is there?'); isOrder = true
    const from = devices.clips.length, began = Date.now(), all = `${ORDER} so Greta is out there.`
    through = 1
    talk.line({ speaking: true })
    for (const text of [ORDER, all]) { talk.line({ perhaps: { id: randomUUID(), text } }); await pass(3_000) }
    talk.line({ heard: { id: randomUUID(), text: `${all} And then they went.`, ms: Date.now() - began } }); await pass(9_000)
    expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/print the menu/)
    expect(devices.sends).toEqual([])
  })
  it('a question that names nobody has its answer where it is surely for Chief', async () => {
    await opensIt(true); await say('What is there?'); gives = '<say>The sign and the menu.</say>'
    expect(await inOne(['Which part of the market is still up to me?'], `Which part of the market is still up to me? ${REST}`)).not.toBe('')
  })
  it.each([['Could you close the window?', 'Could you close the window? Thanks, Greta.'], ['Yes.', 'Yes, Greta, I am coming down now.']])('who talks with somebody beside them hears nothing of it: "%s"', async (stood, last) => {
    await opensIt(true); await say('What is there?'); odds = 1
    expect(await inOne([stood], last)).toBe('')
  })
  it('what had not stood whole, or was the room\'s by itself too, is left to the room', async () => {
    await opensIt(true); await say('What is there?')
    expect(await inOne(['Tell Site to', `Tell Site to ${REST}`], `Tell Site to ${REST}`, 0.02)).toBe('')
    talk.line({ touch: 'talk' }); await pass(100); await say('What is there?')
    expect(await inOne(['Greta, bring me the towel.'], 'Greta, bring me the towel. It is over there by the door.')).toBe('')
    expect(devices.sends).toEqual([])
  })
})
