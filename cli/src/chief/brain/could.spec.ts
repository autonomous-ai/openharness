/**
 * "I'm sure the Bakery one could chat to Mia", after Chief had told them of Bakery and Mia, got nothing: the model took it for the room's
 * (2026-12-29). Who speaks of what Chief has just said, with a name out of it, speaks to Chief, and code knows that.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { couldDo, nameOf } from './could.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { settledAs } from './settled.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, bakery: ChiefAgent, voices: number, odds: number | undefined, order: boolean | undefined, settled: number[] | undefined
let mind: (text: string) => string | Promise<string>
beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices] = [new FakeReader(), new FakeDevices(), 0]
  ;[bakery] = ['Bakery', 'Garden'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  settled = undefined
  delivery = openDelivery({ reader, decisions, devices, settles: async (wanting) => settled ? settledAs(wanting, settled, await wanting.isOrdered?.()) : 'send' })
  mind = () => '<say>[concerned] Bakery is stuck: nobody has asked Mia about the prices.</say>'
  const session: Session = { ask: async (text) => ({ text: await mind(text), tokens: 1 }), close: async () => {} }
  // The judge lets all of it through.
  odds = 6
  order = undefined
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, whom: async () => odds, orders: async () => order })
  talk.line({ touch: 'talk' })
  await say('what is going on with Bakery?')
  mind = () => '<say></say>'
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const sends = (): string[] => devices.sends.map(({ agentId, text }) => `${agentId === bakery.id ? 'Bakery' : 'Garden'}: ${text.split('\n')[0]}`)

it.each([
  ["Oh, I'm sure the Bakery one could chat to Mia.", 'Shall I tell Bakery: chat to Mia?', 'chat to Mia'], ['Bakery can ask her about it', 'Shall I tell Bakery: ask her about it?', 'ask her about it'], ['I think Bakery could just call Mia', 'Shall I tell Bakery: call Mia?', 'call Mia'],
  ['well, Garden could water the roses then', 'Shall I tell Garden: water the roses?', 'water the roses'], ['Bakery có thể hỏi Mia mà', 'Nói Bakery: hỏi Mia mà nhé?', 'hỏi Mia mà'],
])('asks whether an agent is told what it could do: "%s"', async (words, back, goes) => {
  expect(await say(words)).toBe(back)
  expect(sends()).toEqual([])
  await say('yes')
  expect(sends().map((one) => one.toLowerCase().replace(/\.$/, ''))).toEqual([`${back.includes('Garden') ? 'garden' : 'bakery'}: ${goes.toLowerCase()}`])
})
it('and with an order that is plainly one nobody is asked: it goes to the model, that sends it', async () => {
  order = true
  const words = 'Bakery can update the prices, except the bread.'
  mind = async () => { await delivery.tell(talk.turn(), { agents: ['Bakery'], message: 'Update the prices, except the bread.', words }); return '<say></say>' }
  expect(await say(words)).not.toMatch(/\?/)
  expect(sends()).toEqual(['Bakery: Update the prices, except the bread.'])
})
it('and is answered where the model would have nothing said', async () => {
  mind = (text) => (/^They speak to you/.test(text) ? '<say>[calm] Then the prices wait until she is back.</say>' : '<say></say>')
  expect(await say('Mia is on holiday until Monday, that is why')).toBe('Then the prices wait until she is back.')
  expect(sends()).toEqual([])
})
it('and with a model that has nothing for it even then they are not left without a word', async () => {
  expect(await say('Mia knows all of the prices by heart')).toMatch(/\p{L}/u)
  expect(sends()).toEqual([])
})
it.each(['did you see the match last night', 'the bus was late again', 'the coffee is ready', 'someone could open a window'])('and what has no name out of it may stay the room\'s, where there is no judge: "%s"', async (words) => {
  odds = undefined
  expect(await say(words)).toBe('')
})
it('reads what is said of an agent, and no question, no wish not to, and nothing it is', () => {
  const read = (words: string) => couldDo(words, reader.agents())
  expect(read('Bakery could ask Mia')).toEqual({ agent: bakery.id, words: 'ask Mia' })
  for (const words of ['could Bakery ask Mia?', 'Bakery could not ask Mia', 'Bakery could be faster', 'Bakery could have asked Mia', 'Bakery asked Mia', 'Mia could ask Bakery', 'Bakery and Garden could ask Mia', 'can you ask Bakery', 'Bakery could', 'Bakery might fail', 'Bakery may know more', 'Bakery could break again', 'Bakery could need more time', 'Bakery could take an hour', 'Bakery could get stuck', 'Bakery có thể bị lỗi']) expect(read(words), words).toBeUndefined()
  expect(nameOf('Bakery is stuck: nobody has asked Mia about it.', 'well, Mia never answers')).toBe('Mia')
  for (const [before, heard] of [['Mia has the prices.', 'the prices are high'], ['It is done since Monday.', 'see you on Monday'], ['', 'Mia called'], ['I see. All of them.', 'I see nothing']]) expect(nameOf(before!, heard!), heard).toBeUndefined()
})

it.each([
  ['Can Garden come up with a name for a spring regatta?', 'Come up with a name for a spring regatta.'],
  ['Could Garden please draft a label for the jam?', 'Draft a label for the jam.'],
  ["I'd rather Garden wrote a slogan for the weekend sale.", "I'd rather you wrote a slogan for the weekend sale."],
  ['I would prefer Garden to paint the gate.', 'I would prefer you to paint the gate.'],
])('what they want of an agent goes to it where the judge knows it for an order: "%s"', async (heard, goes) => {
  order = true; mind = () => '<say>Garden has not done that yet.</say>'
  await say(heard)
  expect(devices.sends.map((one) => [reader.agent(one.agentId)!.name, one.text.split('\n')[0]])).toEqual([['Garden', goes]])
})
it.each([['Can Garden read Spanish?', false], ['Can Garden come up with a name for a spring regatta?', undefined], ["I'd rather Garden than Bakery.", true], ["I'd rather Garden.", true], ['Can Garden be trusted?', true], ['Can Garden hear me?', true]] as Array<[string, boolean | undefined]>)('and else nothing goes by code: "%s" (%s)', async (heard, is) => {
  order = is; mind = () => '<say>I do not know that.</say>'
  await say(heard)
  expect(devices.sends).toEqual([])
})

it.each([
  ['Tell Garden to draft a two word sign for our Sunday picnic by the lake, in green.', 'Told Garden: draft a two word sign for our Sunday picnic by the lake, in green.'],
  ['Tell Garden to paint the long fence by the harbor blue, then the short one green, and to put the sign up at noon on Sunday.', 'Told Garden: paint the long fence by the harbor blue, then the short one green, and to put the sign up at noon on Sunday.'],
])('and all that went is heard: "%s"', async (heard, said) => {
  mind = async () => { const own = await delivery.tell(talk.turn(), { agents: ['Garden'], message: `${heard.slice('Tell Garden to '.length)}`, words: heard }); return own.ok ? '<say></say>' : '<say>No.</say>' }
  await say(heard)
  expect(devices.clips.map((one) => one.text).join(' ')).toContain(said)
})

describe('an order in the form of a question goes at once, though the judge of what is settled wavers', () => {
  it.each([['Can Garden come up with a name for the raffle?', 'Garden: Come up with a name for the raffle.'], ["I'd rather Garden did the seating plan.", "Garden: I'd rather you did the seating plan."]])('"%s"', async (words, goes) => {
    order = true; settled = [0.07, 0, 0, 0.93]
    expect(await say(words)).not.toMatch(/\?/)
    expect(sends()).toEqual([goes])
  })
  it.each([[false, [0.07, 0, 0, 0.93]], [undefined, [0.07, 0, 0, 0.93]], [true, [0.1, 0.8, 0, 0.1]], [true, [0, 0, 0, 0]]] as Array<[boolean | undefined, number[]]>)('but not where the reader of orders says %s and the judge %j', async (is, odds_) => {
    order = is; settled = odds_
    await say('Can Garden come up with a name for the raffle?')
    expect(sends()).not.toContain('Garden: Come up with a name for the raffle.')
  })
})
