/**
 * Who hands it to somebody has answered. "I'll leave it up to Mia. Work with Mia on it." is all that the agent needs: for that the owner
 * was asked five times, and in the end a yes went out that they had never said (2026-12-29).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { bareWords } from './lead.js'
import type { Session } from './session.js'
import { tellSaid } from './speech.js'
import { tellsUndone, undoneIn } from './undone.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, readsHalf, readsSent } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, bakery: ChiefAgent, menu: Decision, voices: number
/** What the model does with their words, and says; and what it was asked. */
let mind: (heard: string) => string | Promise<string>
let asked: string[]
/** Whether what is about to go cannot be taken back. Undefined: nobody could say. */
let lasts: (() => Promise<boolean | undefined>) | undefined

/** At a pause these read as the beginning of something. */
const HEADS = ['But.', 'But', 'and', 'So.', 'Um, but', 'because', 'Nhưng mà', 'vì']
beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices, asked] = [new FakeReader(), new FakeDevices(), 0, []]
  mind = () => '<say>[calm] I see.</say>'
  lasts = undefined
  ;[bakery] = ['Bakery', 'Garden'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, lasts: async () => (lasts ? await lasts() : false) })
  const session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text) => { const heard = /They said: "([^]*?)"\s*$/m.exec(text)?.[1] ?? text; asked.push(heard); return { text: await mind(heard), tokens: 1 } }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, through: readsHalf(new Set(HEADS)), claims: readsSent((one) => one === 'I see.') })
  menu = decisions.add({
    kind: 'ship', agent: bakery.id, message: reader.write(bakery, 'agent', 'The new menu has four small fixes. Should I print it for the guests tomorrow at eight?').n, question: 'Print the new menu for the guests tomorrow at eight?',
    options: ['Yes, print it tomorrow at eight', 'No, wait with it'], facts: ['Both proofs were read.'], spoken: 'The new menu has four small fixes. Print it for the guests tomorrow at eight?', pick: 0, why: 'The old one has two wrong prices.', topic: 'New menu', yes: 0, no: 1,
  })
  talk.line({ touch: 'next', decision: menu.id })
  await devices.until(() => devices.clips.length === 1)
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const sends = (): string[] => devices.sends.map(({ agentId, text }) => `${agentId === bakery.id ? 'Bakery' : 'Garden'}: ${text.split('\n')[0]}`)

describe('goes to the agent that asks at once, in their words', () => {
  it.each([
    ["I'll leave it up to Mia. Work with Mia on the menu.", 'Mia'], ["That's Mia's call.", 'Mia'], ['Ask Mia.', 'Mia'], ['work with Mia on it', 'Mia'], ['Whatever Mia says.', 'Mia'], ["Just talk to Mia directly. She's the owner for all of the menus.", 'Mia'],
    ["it's up to Mia", 'Mia'], ['let Mia decide', 'Mia'], ['Mia decides that', 'Mia'], ['check with Mia first', 'Mia'], ['No, talk to Mia about it.', 'Mia'], ['leave that to Mia please', 'Mia'], ['have Mia look at it first', 'Mia'], ['okay, run it by Mia', 'Mia'],
    ['Leave it to my sister', 'your sister'], ['để Mia quyết đi', 'Mia'], ['hỏi Mia đi', 'Mia'], ['cái đó để Mia lo', 'Mia'], ['tuỳ Mia', 'Mia'],
  ])('"%s"', async (words, who) => {
    const said = await say(words)
    expect(sends()).toEqual([`Bakery: ${bareWords(words, 'question')}`])
    expect(asked).toEqual([])
    expect(said).toMatch(/đ|ơ|ă/iu.test(words) || words === 'tuỳ Mia' ? new RegExp(`Bakery.*${who}`) : new RegExp(`Bakery settles it with ${who}\\.`))
    expect(said).not.toContain('?')
    expect(decisions.get(menu.id)!.how).toBe('said')
  })
  it('and with somebody who is not named', async () => {
    expect(await say("that's her call")).toMatch(/Bakery takes it from here\./)
    expect(sends()).toEqual(["Bakery: that's her call"])
  })
})

it.each([
  "I'll ask Mia", 'let me ask Mia first', 'I need to talk to Mia first', "I'll check with Mia tonight", 'should I ask Mia?', "don't ask Mia", "that's not Mia's call", 'maybe Mia should decide', "I'll leave it", 'leave it to me', "that's my call", "it's up to me", 'Mia called me', 'ask Mia how her day was',
  'Leave it to cool.', 'leave it to dry', 'leave it to rest', 'talk to mum', 'Ask Tom if he wants a coffee.', 'Let Tom take the car.', "That's Mia's turn to drive.", 'Whatever Tom wants for lunch.', 'I want Tom to see this video.',
  'If you say so.', 'If they say so, fine.', 'As you say so.',
  'talk to Garden', 'speak with Garden', 'nói chuyện với Garden', 'hỏi Garden đi',
  'I talked to Mia', 'Mia says hello', 'who is Mia?', 'để anh hỏi Mia đã', 'Mia is on the phone', 'tell Garden to ask Mia', 'ask Garden to water the roses',
])('and none of these does: "%s"', async (words) => {
  await say(words)
  expect(sends().filter((one) => one.startsWith('Bakery'))).toEqual([])
})

// Who is asked for something else, or handed something else, has not been handed this.
it.each([
  'ask Tom for the keys', 'ask Tom about the car', 'talk to Lisa about dinner', 'check with Tom if he is coming to lunch', 'ask Anna to bring the milk', 'leave the keys with Tom', 'leave the door to Tom', 'have Lisa check the door', 'get Tom to look at the sink', 'I need Tom to check the invoice',
  'Mia has to see a doctor', 'Tom needs to check the oven', 'what he says is funny', 'what she thinks of me', "it's Tom's turn", 'let Tom see the dog', 'let her do her homework', 'ask Tom when the train goes', 'hỏi Tom chìa khoá xe', 'để Lan lo bữa tối', 'work with Tom on the garden shed', 'check with Tom about the heating', 'let Anna take the dog out', 'leave that chair to Tom',
])('H1 of something else: "%s"', async (words) => {
  const said = await say(words)
  expect(`${sends().filter((one) => one.startsWith('Bakery')).join()}|${decisions.get(menu.id)!.how ?? ''}`, said).toBe('|')
})
it.each([
  'ask Mia about the menu', 'ask Mia about it', 'ask Mia if it can go out tomorrow', 'talk to Mia about the prices', 'have Mia check the prices first', 'let Mia look at the menu first', 'leave the menu to Mia', 'leave the printing to Mia', 'Mia has to see it first', 'I need Mia to approve it', "ask Mia, she did the last one", 'work with Mia on the print',
])('H2 and of this it is still: "%s"', async (words) => {
  await say(words)
  expect(sends()).toEqual([`Bakery: ${words}`])
})
it.each(['yes, but ask Mia first', 'no, leave it to Mia', 'print it, and ask Mia', 'yes, Mia knows'])('H3 with a yes or a no beside it, nothing else goes than their words: "%s"', async (words) => {
  const said = await say(words)
  for (const one of sends()) expect(one, said).toBe(`Bakery: ${words}`)
})

it.each(['ask Bakery', 'talk to Bakery', 'check with Bakery', 'hỏi Bakery đi', 'nói chuyện với Bakery', 'let them do what they want to', 'let him do it', 'let her see it', 'whatever they want', 'what he likes'])('H4 nor to the one that asks by asking it, nor to somebody that is not named by a word for anything: "%s"', async (words) => {
  await say(words)
  expect(sends()).toEqual([]); expect(decisions.get(menu.id)!.how).toBeUndefined()
})
it.each(['leave it to Bakery', 'Bakery decides that', 'let Bakery decide', "it's up to Bakery", 'let them decide', 'let her decide that', "that's her call"])('H5 but so it is: "%s"', async (words) => {
  await say(words)
  expect(sends()).toEqual([`Bakery: ${words}`])
})
it.each(HEADS)('and the head of a sentence gets nothing, and the microphone stays open: "%s"', async (words) => {
  const ends = devices.ends
  talk.line({ perhaps: { id: `v${voices + 1}`, text: words } })
  await new Promise((done) => setImmediate(done))
  expect(await say(words)).toBe('')
  expect([sends(), asked, devices.ends - ends]).toEqual([[], [], 1])
  // What comes next is theirs.
  await say('print it')
  expect(sends()).toHaveLength(1)
})

describe('a question back', () => {
  it('says what would go out, whole or how it begins', async () => {
    expect(await say('tell the kitchen, the Garden one I mean, to water the roses')).toMatch(/\?$/)
    expect(tellSaid('Garden', 'Just water the roses. The red ones first.', 'en')).toBe('[curious] Shall I tell Garden: just water the roses, the red ones first?')
    expect(tellSaid('Garden', "Water the roses, the tulips, the herbs behind the shed and then whatever is left over from last week's planting", 'en')).toBe('[curious] Shall I tell Garden: water the roses, the tulips, and the rest as you said it?')
    expect(tellSaid('Garden', 'Tưới hoa hồng đi. Rồi tưới luôn mấy chậu rau thơm phía sau nhà kho và tất cả những gì còn lại từ tuần trước nữa nhé', 'vi')).toMatch(/^\[curious\] Nói Garden: tưới hoa hồng đi, .{10,50}, và phần còn lại như vừa nói nhé\?$/)
  })
  it('is not put twice: what is no yes and no no to it is the model\'s, with all of the talk', async () => {
    mind = () => '<say>[curious] What should Bakery do?</say>'
    const first = await say('nuke everything')
    expect(first).toMatch(/^Shall I tell Bakery: nuke everything\?$/)
    expect(asked).toEqual([])
    // "No" to that, and then whom: the model has all of the talk for it.
    const second = await say('No, to the other one. That is the whole project of the summer.')
    expect(second).not.toMatch(/Shall I tell Bakery/)
    expect(asked).toHaveLength(1)
    expect(sends()).toEqual([])
    // Nor by the model's own road: it hears that they were asked that, and asks in other words.
    mind = async (heard) => { const got = await delivery.tell(talk.turn(), { agents: ['Bakery'], message: heard, words: heard }); return got.ok ? '<say></say>' : `<say>[curious] ${got.why.includes('they were asked just that') ? 'What is to go to Bakery?' : 'Hm?'}</say>` }
    expect(await say('cancel the whole project')).toBe('Cancel the whole Bakery project?')
    expect(await say('cancel the whole project!')).toBe('What is to go to Bakery?')
    expect(sends()).toEqual([])
  })
})

/** "Tomorrow at nine." to "tomorrow at eight?" is as clear as an answer can be. The model passed it on, code read "nine" as something
 *  else, and they heard nothing at all. */
describe('a time, to a question that asks for one', () => {
  it.each(['Tomorrow at nine.', 'On Friday, after lunch.', 'At ten.', 'Monday morning', 'next week, early in the morning', 'around noon', 'tomorrow at half past seven', 'first thing on Monday', 'at 7:30 tomorrow', 'at nine pm', 'mai lúc chín giờ', 'thứ sáu, sau giờ ăn trưa', '8 giờ sáng mai'])('goes as it is where the model passes it on, and is asked back where it does nothing: "%s"', async (words) => {
    const first = await say(words)
    // By code at once, or asked back: never left without a word.
    if (sends().length) return expect(sends()).toEqual([`Bakery: ${words}`])
    expect(first).toMatch(/\?$/)
    mind = async (heard) => { await delivery.decide(talk.turn(), { decision: menu.id, words: heard, clear: true }); return '<say></say>' }
    talk.line({ touch: 'next', decision: menu.id })
    await devices.until(() => devices.clips.at(-1)!.text.includes('Print it'))
    expect(await say(words)).toMatch(/Sent|Done|have it|Gửi|Xong|Bên đó|asks|Bakery/i)
    expect(sends()).toEqual([`Bakery: ${words}`])
  })
  it('is a limit alone where it says by when: read back first', async () => {
    expect(await say('by the end of the week')).toMatch(/by the end of the week\?$/)
    expect(sends()).toEqual([])
    await say('Yes.')
    expect(sends()).toEqual(['Bakery: by the end of the week'])
  })
  it('and is that option where it is the very time that was asked about', async () => {
    await say('At eight.')
    expect(sends()).toEqual(['Bakery: Yes, print it tomorrow at eight'])
  })
  it.each(['the meeting moved to Tuesday', 'see you on Monday', 'lunch at twelve', 'I was there at eight', 'my train leaves at nine', 'he turns nine tomorrow', 'họp lúc chín giờ'])('and the room\'s own times go nowhere: "%s"', async (words) => {
    mind = async (heard) => { await delivery.decide(talk.turn(), { decision: menu.id, words: heard, clear: true }); return '<say></say>' }
    await say(words)
    expect(sends()).toEqual([])
  })
})

/** They had said "talk to Mia" through Chief, nobody did, and an hour later that was "the critical issue" to them. */
describe('what they ordered and nobody did', () => {
  const ordered = async (): Promise<void> => {
    let sent = 0
    // Each send has its number, as with the real ones.
    devices.taking = async () => ({ ok: true, id: `send-${++sent}` })
    await say('print it')
    expect(await say('tell Bakery to talk to Mia about the prices')).toMatch(/Bakery/)
    reader.write(bakery, 'agent', 'The menu is printed. All proofs were read.')
    devices.sends.length = 0
  }
  it('is no failure of an agent\'s: it is told again, once, and they hear that', async () => {
    await ordered()
    mind = () => '<say>[concerned] The critical issue is that Bakery never contacted Mia, though you said to talk to her. The menu itself is printed.</say>'
    expect(await say('what are the critical issues at Bakery right now?')).toBe("The menu itself is printed. Bakery has not done this yet. I've told it again.")
    expect(sends()).toEqual([expect.stringMatching(/^Bakery: talk to Mia about the prices/i)])
    // Once: after that only how it stands.
    mind = () => '<say>[concerned] Bakery still has not talked to Mia, as you asked.</say>'
    expect(await say('and how is Bakery doing?')).toBe('Bakery has not done this yet: talk to Mia about the prices.')
    expect(sends()).toHaveLength(1)
  })
  it('and nothing else of the answer goes for it, nor its question', async () => {
    await ordered()
    const [rest, question] = ['The menu itself is printed. The proofs hang by the door, and the oven is booked for Friday from six.', 'Should the menu hang there as well?']
    mind = () => `<say>${rest} Bakery never contacted Mia, though you said to talk to her. ${question}</say>`
    expect(await say('what are the critical issues at Bakery right now?')).toBe(`${rest} Bakery has not done this yet. I've told it again. ${question}`)
  })
  it.each(['Should I tell it again?', 'Want me to remind it?', 'Would you like me to follow up?', 'Do you still want that?', 'Is that still needed?', 'Should Bakery talk to Mia now?'])('but a question about that order goes with it: "%s"', async (question) => {
    await ordered()
    mind = () => `<say>The menu itself is printed. Bakery never contacted Mia, though you said to talk to her. ${question}</say>`
    expect(await say('what are the critical issues at Bakery right now?')).toBe("The menu itself is printed. Bakery has not done this yet. I've told it again.")
  })
  it.each(['cannot be taken back', 'nobody can say that in time', 'is not taken'])('where it %s, they are asked', async (how) => {
    lasts = async () => false
    await ordered()
    lasts = async () => (how === 'is not taken' ? false : how === 'cannot be taken back' ? true : undefined)
    if (how === 'is not taken') devices.taking = async () => ({ ok: false, reason: 'closed' })
    mind = () => '<say>[concerned] Bakery never contacted Mia, though you said to talk to her.</say>'
    expect(await say('what are the critical issues at Bakery right now?')).toBe('Bakery has not done this yet: talk to Mia about the prices. Shall I tell it again?')
    expect(sends()).toHaveLength(how === 'is not taken' ? 1 : 0)
    ;[lasts, devices.taking] = [async () => false, async () => ({ ok: true })]
    expect(await say('yes')).toMatch(/Sent|Told|Done|It is with/)
  })
  it('and is told as it is where nobody had ordered it, or the agent is at it', () => {
    const order = { agent: 'b', who: 'Bakery', words: 'talk to Mia about the prices', isAtWork: false }
    for (const [text, more] of [['Bakery never got the flour.', {}], ['Garden has not talked to Mia.', {}], ['Bakery has not talked to Mia yet.', { isAtWork: true }], ['Bakery talked to Mia this morning.', {}], ['Has Bakery not talked to Mia?', {}]] as const) expect(undoneIn(text, [{ ...order, ...more }]), text).toBeUndefined()
    for (const text of ['Bakery has not talked to Mia yet.', 'The issue is that Bakery never called Mia.', 'Bakery chưa nói chuyện với Mia.']) expect(undoneIn(text, [order]), text).toBe(order)
  })
  it('stands on no page', () => {
    for (const line of ['Stuck: nobody has talked to Mia, though the person asked for it (29 Dec 15:48)', 'Bakery did not call Mia as asked (29 Dec 15:48)', 'Bakery ignored your word on the prices (29 Dec 15:48)']) expect(tellsUndone(line), line).toBe(true)
    for (const line of ['Stuck: the oven does not start, cause not known (29 Dec 15:48)', 'The person asked for red paper, and it is ordered (29 Dec 15:48)', 'Nobody has read the last proof yet (29 Dec 15:48)']) expect(tellsUndone(line), line).toBe(false)
  })
})
