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
import type { Session } from './session.js'
import { tellSaid } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, bakery: ChiefAgent, menu: Decision, voices: number
/** What the model does with their words, and says; and what it was asked. */
let mind: (heard: string) => string | Promise<string>
let asked: string[]

beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices, asked] = [new FakeReader(), new FakeDevices(), 0, []]
  mind = () => '<say>[calm] I see.</say>'
  ;[bakery] = ['Bakery', 'Garden'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  const session: Session = { ask: async (text) => { const heard = /They said: "([^]*?)"\s*$/m.exec(text)?.[1] ?? text; asked.push(heard); return { text: await mind(heard), tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {} })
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
    ["I'll leave it up to Mia. Work with Mia on the menu.", 'Mia'], ["That's Mia's call.", 'Mia'], ['Ask Mia.', 'Mia'], ['work with Mia on it', 'Mia'], ['Whatever Mia says.', 'Mia'], ["Just message Mia directly. She's the owner for all of the menus.", 'Mia'],
    ["it's up to Mia", 'Mia'], ['let Mia decide', 'Mia'], ['Mia decides that', 'Mia'], ['check with Mia first', 'Mia'], ['No, talk to Mia about it.', 'Mia'], ['leave that to Mia please', 'Mia'], ['have Mia look at it first', 'Mia'], ['okay, run it by Mia', 'Mia'],
    ['Leave it to my sister', 'your sister'], ['để Mia quyết đi', 'Mia'], ['hỏi Mia đi', 'Mia'], ['cái đó để Mia lo', 'Mia'], ['tuỳ Mia', 'Mia'],
  ])('"%s"', async (words, who) => {
    const said = await say(words)
    expect(sends()).toEqual([`Bakery: ${words}`])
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
  'I talked to Mia', 'Mia says hello', 'who is Mia?', 'để anh hỏi Mia đã', 'Mia is on the phone', 'tell Garden to ask Mia', 'ask Garden to water the roses',
])('and none of these does: "%s"', async (words) => {
  await say(words)
  expect(sends().filter((one) => one.startsWith('Bakery'))).toEqual([])
})

it.each(['But.', 'But', 'and', 'So.', 'Um, but', 'because', 'Nhưng mà', 'vì'])('and the head of a sentence gets nothing, and the microphone stays open: "%s"', async (words) => {
  const ends = devices.ends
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
