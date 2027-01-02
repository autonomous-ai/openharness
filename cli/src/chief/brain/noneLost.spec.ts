/** Several orders in one breath, each for another agent: each is sent, or asked, or said not to have gone, whatever the model calls and whichever judge is late. Made-up sentences. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import { openNotes } from './notes.js'
import { filledUp } from './eachOwn.js'
import { wholeSaid } from './second.js'
import { withoutAgain, withoutTheirs } from './speech.js'
import type { AskOptions, Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

type Tell = [to: string, message: string]
/** How a judge does: in time, late, failed, or not sure; that it is open, for later or not to be told now; or in time for itself, and long after the other. */
type Judge = 'so' | 'late' | 'failed' | 'unsure' | 'open' | 'later' | 'hold' | 'slow'
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, voices: number, clock: number, tells: Tell[], writes: string, others: string[], isApart: boolean, isBorne: boolean, judge: (message: string) => Judge
beforeEach(async () => {
  clock = Date.now(); voices = 0; tells = []; writes = ''; others = []; isApart = false; isBorne = false; judge = () => 'so'
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  for (const name of ['garden', 'bakery', 'harbor', 'docs']) reader.add(name)
  // Others of those names ran once, as on any computer: a new one takes the name of one that was closed.
  for (const name of ['garden', 'bakery', 'harbor', 'docs', 'garden']) reader.add(name, { id: `${name}-closed-${voices++}`, state: 'gone' })
  voices = 0
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({
    reader, decisions, devices, lasts: async ({ chosen }) => /publish|delete|\bpay\b|đăng|xóa/iu.test(chosen), settles: async ({ message = '' }) => { const how = judge(message); return how === 'unsure' || how === 'open' || how === 'later' || how === 'hold' ? how : 'send' },
    fits: async ({ message }) => { const how = judge(message); if (how === 'failed') throw new Error('down'); if (how === 'slow') await new Promise((done) => setTimeout(done, 150)); return how === 'late' ? undefined : 'so' },
  })
  const ask = async (_: string, options?: AskOptions): Promise<{ text: string; tokens: number }> => {
    const all = tells, text = writes
    tells = []; writes = ''
    for (const some of isApart ? all.map((one) => [one]) : all.length ? [all] : []) {
      const calls: Calls = { all: [...some.map(([to, message]) => ({ name: 'tell', input: { agents: to.split(','), message } })), ...others.map((name) => ({ name, input: {} }))], whole: Promise.resolve(), begun: 0 }
      options?.onCalls?.(calls)
      for (const [to, message] of some) { calls.begun++; await delivery.tell(talk.turn(), { agents: to.split(','), message, words: talk.turn()!.heard }); calls.over = (calls.over ?? 0) + 1; calls.onOver?.() }
    }
    return { text: `<say>${text}</say>`, tokens: 1 }
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, limits: { word: 4_000, known: 10_000, looks: 8_000, answer: 25_000, judged: 5_000, quick: 60, still: 6_000 }, log: () => {}, now, whom: async () => 4, session: { ask, close: async () => {} }, bears: async ({ sentences }) => (isBorne ? [...sentences] : undefined), reads: async () => undefined })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`).sort()

const MAP: Tell = ['garden', 'Publish the trail map.'], MENU: Tell = ['bakery', 'Publish the muffin menu.'], PRINT: Tell = ['garden', 'Print the trail map.'], BAKE: Tell = ['bakery', 'Bake the muffins.'], HOURS: Tell = ['harbor', 'Publish the opening hours.'], SWEEP: Tell = ['harbor', 'Sweep the pier.']
const SAID: Array<[heard: string, orders: Tell[], yes: string]> = [
  ['Ask garden to publish the trail map and bakery to publish the muffin menu.', [MAP, MENU], 'Yes.'], ['Ask garden to print the trail map and bakery to bake the muffins.', [PRINT, BAKE], 'Yes.'],
  ['Ask garden to publish the trail map and bakery to bake the muffins.', [MAP, BAKE], 'Yes.'], ['Ask garden to print the trail map and bakery to publish the muffin menu.', [PRINT, MENU], 'Yes.'],
  ['Ask garden to publish the trail map, bakery to publish the muffin menu and harbor to publish the opening hours.', [MAP, MENU, HOURS], 'Yes.'],
  ['Ask garden to print the trail map, bakery to bake the muffins and harbor to sweep the pier.', [PRINT, BAKE, SWEEP], 'Yes.'],
  ['Ask garden to print the trail map, bakery to publish the muffin menu and harbor to sweep the pier.', [PRINT, MENU, SWEEP], 'Yes.'],
  ['Ask docs to publish the program and harbor to publish the opening hours.', [['docs', 'Publish the program.'], HOURS], 'Yes.'],
  ['Bảo garden đăng bản đồ và bakery đăng thực đơn.', [['garden', 'Đăng bản đồ.'], ['bakery', 'Đăng thực đơn.']], 'Ừ.'], ['Bảo garden in bản đồ và bakery nướng bánh.', [['garden', 'In bản đồ.'], ['bakery', 'Nướng bánh.']], 'Ừ.'],
  ['Bảo garden in bản đồ và bakery đăng thực đơn.', [['garden', 'In bản đồ.'], ['bakery', 'Đăng thực đơn.']], 'Ừ.'],
]
/** What the model does with them: a tell for each, in their order or not, one for all, for one alone, or for none, and a question of its own. */
const MODEL: Record<string, (orders: Tell[]) => Tell[]> = {
  each: (orders) => orders, 'each, the last first': (orders) => [...orders].reverse(), 'one for all': (orders) => [[orders.map(([to]) => to).join(','), orders.map(([, words]) => words).join(' ')]],
  'the first alone': (orders) => orders.slice(0, 1), 'the last alone': (orders) => orders.slice(-1), none: () => [],
}
const LATE: Record<string, (orders: Tell[], message: string) => boolean> = { first: (orders, message) => message === orders[0]![1], last: (orders, message) => message === orders.at(-1)![1], all: () => true }
const words = (text: string): string => text.toLowerCase().replace(/[.?!]/gu, '')
/** What became of each: it went, it is in the question with its agent, or it is said that it did not go. */
const lost = (orders: Tell[], said: string): string[] => orders.filter(([to, what]) => !went().some((one) => words(one) === words(`${to}: ${what}`)) && !(words(said).includes(words(what)) && words(said).includes(to))).map(([to, what]) => `${to}: ${what}`)
const strange = (orders: Tell[]): string[] => went().filter((one) => !orders.some(([to, what]) => words(one) === words(`${to}: ${what}`)))

const all = async (heard: string, orders: Tell[], yes: string): Promise<void> => {
  let said = await say(heard)
  expect({ said, lost: lost(orders, said), strange: strange(orders), unasked: went().filter((one) => /publish|đăng/iu.test(one)) }).toEqual({ said, lost: [], strange: [], unasked: [] })
  // One yes is enough where all of it stands in one question; where more is asked, each is answered.
  for (let n = 0; n < orders.length && said.endsWith('?'); n++) said = await say(yes)
  expect(went()).toEqual(orders.map(([to, what]) => `${to}: ${what}`).sort())
}
describe.each(SAID)('"%s"', (heard, orders, yes) => {
  it.each(Object.keys(MODEL).flatMap((how) => ['', yes === 'Ừ.' ? 'Cả hai luôn nhé?' : 'Is that a yes to both?'].map((asks) => [how, asks] as const)))('the model tells %s, and writes "%s": none is lost', async (how, asks) => {
    tells = MODEL[how]!(orders); writes = asks
    await all(heard, orders, yes)
  })
  it.each((['late', 'failed', 'unsure', 'open', 'later', 'hold', 'slow'] as const).flatMap((is) => Object.keys(LATE).flatMap((which) => ['each', 'each, the last first', 'the first alone', 'the last alone'].map((how) => [is, which, how] as const))))('a judge is %s of %s, and the model tells %s: none is lost', async (is, which, how) => {
    tells = MODEL[how]!(orders); judge = (message) => (LATE[which]!(orders, message) ? is : 'so'); writes = 'Is that a yes to both?'
    await all(heard, orders, yes)
  })
})

/** Each is named at the head of its own sentence, and a person or a thing in it is called nearly so. */
describe('named at the head of a sentence, with somebody in it who is called nearly so', () => {
  const LISTS: Tell = ['garden', 'Delete the old lists.'], BAKER: Tell = ['bakery', 'Pay the baker.'], FILES: Tell = ['docs', 'Send the docs to Dana.'], FLOUR: Tell = ['bakery', 'Buy the flour.']
  const ROWS: Array<[heard: string, orders: Tell[]]> = [
    ['Garden, delete the old lists. Bakery, pay the baker.', [LISTS, BAKER]], ['Bakery, pay the baker. Garden, delete the old lists.', [BAKER, LISTS]], ['Docs, send the docs to Dana. Bakery, buy the flour.', [FILES, FLOUR]],
    ['Hey Garden, delete the old lists. Bakery, pay the baker.', [LISTS, BAKER]], ['Garden, delete the old lists. Okay Bakery, pay the baker.', [LISTS, BAKER]],
  ]
  it.each(ROWS.flatMap(([heard, orders]) => [...Object.keys(MODEL), 'all to the first', 'all to the last'].map((how) => [how, heard, orders] as const)))('the model tells %s of "%s": each gets its own at one yes', async (how, heard, orders) => {
    const whole = orders.map(([, what]) => what).join(' ')
    tells = how === 'all to the first' ? [[orders[0]![0], whole]] : how === 'all to the last' ? [[orders.at(-1)![0], whole]] : MODEL[how]!(orders)
    let said = await say(heard)
    const first = said, grave = went().filter((one) => /delete|pay/iu.test(one))
    for (let n = 0; n < 2 && said.endsWith('?'); n++) said = await say('Yes.')
    expect([first, grave, went()]).toEqual([first, [], orders.map(([to, what]) => `${to}: ${what}`).sort()])
  })
  it.each(['Garden, delete the old lists. Hey Bakery, please bake the muffins.', 'Garden, delete the old lists. Bakery, can you bake the muffins?'])('"please" is no part of what one is to do: "%s"', async (heard) => {
    tells = [LISTS]
    let said = await say(heard)
    const first = said
    for (let n = 0; n < 2 && said.endsWith('?'); n++) said = await say('Yes.')
    expect([first, went()]).toEqual([first, ['bakery: Bake the muffins.', 'garden: Delete the old lists.']])
  })
  it.each(['Tell Garden to delete the old lists and Bakery to email Dana.', 'Garden, delete the old lists. Bakery, can you email Dana?', 'Garden, delete the old lists. Hey Bakery, please email Dana.'])('and it has a doing of its own, whatever that is: "%s"', async (heard) => {
    tells = [LISTS]
    const all = [await say(heard)]
    for (let n = 0; n < 2 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, /delete email/iu.test(all.join(' ')), went()]).toEqual([all, false, ['bakery: Email Dana.', 'garden: Delete the old lists.']])
  })
  it.each(['first alone', 'last alone', 'one for all', 'none'].flatMap((how) => ([['Garden, delete the old lists. Bakery, email Dana.', 'Email Dana.'], ["Garden, delete the old lists. Bakery, don't pay Dana.", "Don't pay Dana."]] as const).map(([heard, what]) => [how, heard, what] as const)))('called by its name, with no "to": the model tells %s of "%s"', async (how, heard, what) => {
    tells = (MODEL[how] ?? MODEL[`the ${how}`])!([LISTS, ['bakery', what]])
    const all = [await say(heard)]
    for (let n = 0; n < 2 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, /to don.t/u.test(all.join(' ')), went().map((one) => one.replace('Do not', "Don't"))]).toEqual([all, false, [`bakery: ${what}`, 'garden: Delete the old lists.']])
  })
  const OWN: Array<[heard: string, orders: Tell[]]> = [
    ['Garden, delete the old lists. Bakery, never pay Dana.', [LISTS, ['bakery', 'Never pay Dana.']]], ["Garden, delete the old lists. Bakery, don't touch the menu.", [LISTS, ['bakery', "Don't touch the menu."]]],
    ['Bakery, pay the baker, and tell the garden to rest.', [BAKER, ['garden', 'Rest.']]], ['Garden, delete the old lists. Bakery, just pay the baker.', [LISTS, BAKER]], ['Garden, just delete the old lists. Bakery, pay the baker.', [LISTS, BAKER]],
    ['Let Garden delete the old lists and let Bakery pay the baker.', [LISTS, BAKER]], ['Garden, delete the old lists. And you, Bakery, pay the baker.', [LISTS, BAKER]],
  ]
  it.each(OWN.flatMap(([heard, orders]) => [...Object.keys(MODEL), 'the whole to the first', 'the whole to the last', 'the whole to each'].map((how) => [how, heard, orders] as const)))('each has its own part, and is asked for no more: the model tells %s of "%s"', async (how, heard, orders) => {
    tells = how === 'the whole to each' ? orders.map(([to]) => [to, heard] as Tell) : how.startsWith('the whole') ? [[orders.at(how.endsWith('first') ? 0 : -1)![0], heard]] : MODEL[how]!(orders)
    const all = [await say(heard)]
    for (let n = 0; n < 3 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, /to (?:garden|bakery),|don.t pay dana\. /iu.test(all.join(' ')), went().map((one) => one.replace('Do not', "Don't"))]).toEqual([all, false, orders.map(([to, what]) => `${to}: ${what}`).sort()])
  })
  it.each([false, true])('a question to the one and an order to the other, one message each: %s', async (apart) => {
    isApart = apart
    tells = [['garden', 'Delete the old lists.'], ['bakery', 'Have you paid the baker?']]
    const all = [await say('Garden, delete the old lists. Bakery, have you paid the baker?')]
    for (let n = 0; n < 2 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, went()]).toEqual([all, ['bakery: Have you paid the baker?', 'garden: Delete the old lists.']])
  })
  it('where what is for it cannot be told they are asked, and their answer goes to it', async () => {
    tells = [['bakery', 'Harbor print the map for Bakery.']]
    expect([await say('Harbor print the map for Bakery.'), went()]).toEqual(['What should bakery do?', []])
    tells = [['bakery', 'Bake the rolls.']]
    const said = await say('Bake the rolls.')
    expect([said, went()]).toEqual([said, ['bakery: Bake the rolls.']])
  })
  it.each((['so', 'open', 'late', 'unsure', 'failed', 'slow'] as const).flatMap((is) => ['each', 'each, the last first', 'the first alone', 'the last alone'].flatMap((how) => [false, true].map((apart) => [is, how, apart] as const))))('a question to the one is not lost beside an order to the other: a judge is %s of it, and the model tells %s, one message each: %s', async (is, how, apart) => {
    isApart = apart
    tells = MODEL[how]!([['garden', 'Delete the old lists.'], ['bakery', 'Have you paid the baker?']]); judge = (message) => (message.startsWith('Have') ? is : 'so')
    const all = [await say('Garden, delete the old lists. Bakery, have you paid the baker?')]
    for (let n = 0; n < 3 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, went()]).toEqual([all, ['bakery: Have you paid the baker?', 'garden: Delete the old lists.']])
  })
  it.each((['so', 'open', 'late', 'unsure', 'failed'] as const).flatMap((is) => ['each', 'each, the last first', 'the first alone'].map((how) => [is, how] as const)))('nor beside an order that needs no yes: a judge is %s of it, and the model tells %s', async (is, how) => {
    tells = MODEL[how]!([['garden', 'Close the window.'], ['bakery', 'Have you paid the baker?']]); judge = (message) => (message.startsWith('Have') ? is : 'so')
    const all = [await say('Garden, close the window. Bakery, have you paid the baker?')]
    for (let n = 0; n < 3 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, went()]).toEqual([all, ['bakery: Have you paid the baker?', 'garden: Close the window.']])
  })
  it.each(['did you close the door?', 'are you done?', 'when is the menu ready?'])('whatever is asked of it: "%s"', async (asks) => {
    const what = asks.replace(/^./u, (one) => one.toUpperCase())
    tells = [['garden', 'Delete the old lists.'], ['bakery', what]]; judge = (message) => (message === what ? 'open' : 'so')
    const all = [await say(`Garden, delete the old lists. Bakery, ${asks}`)]
    for (let n = 0; n < 3 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, went()]).toEqual([all, [`bakery: ${what}`, 'garden: Delete the old lists.']])
  })
  const BESIDE: Array<[heard: string, garden: string, bakery: string, told: string]> = [
    ['Garden, delete the old lists. Bakery, is the menu ready?', 'Delete the old lists.', 'Is the menu ready?', 'Is the menu ready?'], ['Bakery, is the menu ready? Garden, delete the old lists.', 'Delete the old lists.', 'Is the menu ready?', 'Is the menu ready?'],
    ['Tell Garden to delete the old lists and ask Bakery how long it takes.', 'Delete the old lists.', 'How long it takes to delete the old lists.', 'How long does it take?'], ['Ask Bakery how long it takes and tell Garden to delete the old lists.', 'Delete the old lists.', 'How long it takes.', 'How long does it take?'],
    ['Tell Garden to delete the old lists. Ask Bakery how many pages there are.', 'Delete the old lists.', 'How many pages there are.', 'How many pages are there?'], ['Garden, delete the old lists. Ask Bakery when it opens.', 'Delete the old lists.', 'When it opens.', 'When do you open?'],
    ['Hey Garden, delete the old lists. Hey Bakery, have you paid the baker?', 'Delete the old lists.', 'Have you paid the baker?', 'Have you paid the baker?'], ['Hey Garden, delete the old lists. Hey Bakery, how many muffins are left?', 'Delete the old lists.', 'How many muffins are left?', 'How many muffins are left?'],
  ]
  it.each(BESIDE.flatMap((one) => ['each', 'the first alone', 'the last alone', 'all of it to the last', 'each, and all of it to the last'].flatMap((how) => (['so', 'open', 'late', 'failed'] as const).map((is) => [one[0], how, is, one] as const))))('"%s", the model telling %s, a judge %s: each gets its own, once, whoever asks for it', async (heard, how, is, [, garden, bakery, asks]) => {
    const one: Tell = ['garden', garden]
    tells = how === 'all of it to the last' ? [['bakery', heard]] : how === 'each, and all of it to the last' ? [one, ['bakery', heard]] : MODEL[how]!([one, ['bakery', asks]]); judge = (message) => (message === garden ? 'so' : is)
    const all = [await say(heard)]
    for (let n = 0; n < 3 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    const sent = went()
    expect([all, sent]).toEqual([all, [sent[0] === `bakery: ${asks}` ? sent[0] : `bakery: ${bakery}`, `garden: ${garden}`]])
    expect(all.join(' ')).not.toMatch(/\?\?|bakery:? (?:to )?(?:tell )?garden/iu)
  })
  it('nor by any other way to send: what is its own goes, and where that cannot be told nothing does', async () => {
    const [garden, bakery] = reader.agents().filter(({ state }) => state !== 'gone').map(({ id }) => id) as [string, string], turn = (): Turn => ({ id: 't', heard: 'Yes.', since: 0, sent: [], done: new Map(), signal: new AbortController().signal }) as unknown as Turn
    await delivery.takeBack(turn(), [bakery], 'Tell Garden to delete the old lists and ask Bakery how long it takes.')
    await delivery.takeBack(turn(), [bakery], 'Garden, delete the old lists.')
    await delivery.takeBack(turn(), [garden], 'Ask Bakery for the list and print it.')
    expect(went()).toEqual(['bakery: How long it takes to delete the old lists.', 'garden: Ask Bakery for the list and print it.'])
  })
  it.each(['Okay.', 'The old lists are from May.', 'The question for bakery comes behind that.', 'The baker is next.', ''].flatMap((line) => ['each', 'the first alone'].flatMap((how) => (['so', 'open', 'late'] as const).map((is) => [line, how, is] as const))))('only an answer to it from that one will do: the model writes "%s" and tells %s, a judge %s', async (line, how, is) => {
    tells = MODEL[how]!([['garden', 'Delete the old lists.'], ['bakery', 'Have you paid the baker?']]); writes = line; judge = (message) => (message.startsWith('Have') ? is : 'so')
    const all = [await say('Garden, delete the old lists. Bakery, have you paid the baker?')]
    for (let n = 0; n < 3 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, went()]).toEqual([all, ['bakery: Have you paid the baker?', 'garden: Delete the old lists.']])
  })
  it.each(['Garden, when you are done, tell Bakery to start.', 'Hey Garden, when you are done, tell Bakery to start.', 'Garden, if the map is ready, tell Bakery to print it.', 'Garden, once that is done, ask Bakery how long it takes.'])('a "when" with an order behind it is no question: "%s"', async (heard) => {
    tells = [['garden', heard.replace(/^(?:Hey )?Garden, (.)/u, (_, one: string) => one.toUpperCase())]]
    const all = [await say(heard)]
    if (all[0]!.endsWith('?')) all.push(await say('Yes.'))
    expect([all, went()]).toEqual([all, [`garden: ${heard.replace(/^(?:Hey )?Garden, (.)/u, (_, one: string) => one.toUpperCase())}`]])
  })
  it('what waits behind one that cannot be told is asked first, and that one behind it', async () => {
    tells = [['bakery', 'Harbor, print the map for Bakery.'], ['garden', 'Delete the old lists.']]
    const all = [await say('Harbor, print the map for Bakery. Garden, delete the old lists.'), await say('Yes.')]
    expect([all[0], went()]).toEqual(['Should I ask garden to delete the old lists?', expect.arrayContaining(['garden: Delete the old lists.'])])
    expect(went().join()).not.toMatch(/bakery: /u)
  })
  it('one of two gets it, where it calls the other', async () => {
    tells = [['garden,bakery', 'Garden, ask Bakery for the list and print it.']]
    const said = await say('Garden, ask Bakery for the list and print it.')
    expect([said, went()]).toEqual([said, ['garden: Ask Bakery for the list and print it.']])
  })
  it.each([['Tell Garden that Bakery is closed today.', 'Bakery is closed today.'], ['Garden, tell me what Bakery said about the menu.', 'Tell me what Bakery said about the menu.']])('another is spoken of, and nothing is asked: "%s"', async (heard, what) => {
    tells = [['garden', what]]
    const said = await say(heard)
    expect([said, said.endsWith('?'), went()]).toEqual([said, false, [`garden: ${what}`]])
  })
  it('and with a no to one of three the others go', async () => {
    tells = [LISTS, ['bakery', 'Email Dana.'], ['harbor', 'Publish the menu.']]
    const all = [await say('Tell Garden to delete the old lists, Bakery to email Dana, and Harbor to publish the menu.')]
    all.push(await say('Yes, but not Harbor.'))
    for (let n = 0; n < 2 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, went()]).toEqual([all, ['bakery: Email Dana.', 'garden: Delete the old lists.']])
  })
  it.each(Object.keys(MODEL))('one word is a doing too, where the model tells %s', async (how) => {
    tells = MODEL[how]!([['garden', 'Open the map.'], ['bakery', 'Commit.']])
    const all = [await say('Tell Garden to open the map and Bakery to commit.')]
    for (let n = 0; n < 2 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, went()]).toEqual([all, ['bakery: Commit.', 'garden: Open the map.']])
  })
  it.each(Object.keys(MODEL).filter((how) => how !== 'none'))('and both are read back where nobody could tell in time whether they are to go: the model tells %s', async (how) => {
    tells = MODEL[how]!([['garden', 'Open the map.'], ['bakery', 'Commit.']]); judge = () => 'late'
    expect([await say('Tell Garden to open the map and Bakery to commit.'), went()]).toEqual(['Should I ask garden to open the map, and bakery to commit?', []])
    await say('Yes.')
    expect(went()).toEqual(['bakery: Commit.', 'garden: Open the map.'])
  })
  it('both stand in the read-back with their names', async () => {
    tells = [['garden', 'Delete the old lists. Pay the baker.']]
    expect(await say('Garden, delete the old lists. Bakery, pay the baker.')).toBe('Should I ask garden to delete the old lists, and bakery to pay the baker?')
  })
  it.each([['bakery', 'Bakery, pay the baker.', 'Pay the baker.'], ['docs', 'Docs, send the docs to Dana.', 'Send the docs to Dana.']])('alone, it is for %s: "%s"', async (to, heard, what) => {
    tells = [[to, what]]
    let said = await say(heard)
    const first = said
    for (let n = 0; n < 2 && said.endsWith('?'); n++) said = await say('Yes.')
    expect([first, went()]).toEqual([first, [`${to}: ${what}`]])
  })
})

describe('what else may be lost', () => {
  it.each(SAID)('the model calls one after the other, each in a message of its own: "%s"', async (heard, orders, yes) => { tells = orders; isApart = true; await all(heard, orders, yes) })
  const GIVES = Object.keys(MODEL)
  // A question for one of them, or something told, is no less an order of theirs.
  it.each(GIVES.flatMap((how) => ([
    ['Ask garden what the map costs and bakery to publish the muffin menu.', [['garden', 'What does the map cost?'], MENU]], ['Ask garden to publish the trail map and ask bakery how the menu is going.', [MAP, ['bakery', 'How is the menu going?']]],
    ['Tell garden the trail map is wrong and bakery to publish the muffin menu.', [['garden', 'The trail map is wrong.'], MENU]],
  ] as Array<[string, Tell[]]>).map((row) => [how, ...row] as const)))('the model tells %s of "%s"', async (how, heard, orders) => {
    tells = MODEL[how]!(orders)
    const all = [await say(heard)], grave = went().filter((one) => /publish/iu.test(one))
    for (let n = 0; n < 3 && all.at(-1)!.endsWith('?'); n++) all.push(await say('Yes.'))
    expect([all, grave, new Set(went().map((one) => one.split(':')[0])), went().length]).toEqual([all, [], new Set(['garden', 'bakery']), 2])
  })
  // Of a no and of a limit to one of them: that one gets nothing, and the other its own, as it was read back.
  const TWO = 'Ask garden to publish the trail map and bakery to publish the muffin menu.', HAI = 'Bảo garden đăng bản đồ và bakery đăng thực đơn.', G = 'garden: Publish the trail map.', B = 'bakery: Publish the muffin menu.'
  it.each<[string, string, string[], boolean?]>([
    ...['Yes, but not bakery.', 'Yes, but only garden.', 'Only the map.', 'Only garden.', 'Just the map, please.', 'Yes, garden. Not bakery.', 'The map yes, the menu no.', 'Yes to the map, no to the menu.', 'Garden yes, bakery no.', 'Yes, the map only.', 'All but bakery.', 'Yes, all but the menu.', 'No, only garden.'].map((answer): [string, string, string[]] => [TWO, answer, [G]]),
    ...['Yes, bakery.', 'No to the map and yes to the menu.', 'Yes, only the menu.'].map((answer): [string, string, string[]] => [TWO, answer, [B]]), ...['Yes, both.', 'Do both.', 'Yes, garden and bakery.'].map((answer): [string, string, string[]] => [TWO, answer, [B, G]]),
    // No yes is in these: what is left is asked by itself.
    ...['Not bakery.', 'Wait with bakery.', 'Do not publish the menu.', 'No, not bakery.'].map((answer): [string, string, string[], boolean] => [TWO, answer, [G], true]),
    ...['No.', 'No, neither of them.', 'Not garden and not bakery.', 'Yes, but not both.', 'Not the map, the menu.', 'Yes, but wait.'].map((answer): [string, string, string[]] => [TWO, answer, []]),
    [HAI, 'Ừ, nhưng bakery thì khỏi.', ['garden: Đăng bản đồ.'], true], [HAI, 'Chỉ cái bản đồ thôi.', ['garden: Đăng bản đồ.']], [HAI, 'Cả hai luôn đi.', ['bakery: Đăng thực đơn.', 'garden: Đăng bản đồ.']], [HAI, 'Không.', []],
  ])('"%s", and to that "%s": %j', async (heard, answer, goes, asks) => {
    const isVi = heard === HAI
    tells = isVi ? [['garden', 'Đăng bản đồ.'], ['bakery', 'Đăng thực đơn.']] : [MAP, MENU]
    await say(heard); let said = await say(answer)
    expect([said, went()]).toEqual([said, asks ? [] : goes])
    if (asks) { expect(said).toBe(isVi ? 'Bảo garden đăng bản đồ, đúng không?' : 'Should I ask garden to publish the trail map?'); said = await say(isVi ? 'Ừ.' : 'Yes.'); expect([said, went()]).toEqual([said, goes]) }
  })
  it.each(GIVES.flatMap((how) => [
    ['Ask garden to publish the trail map, and bakery nothing yet.', 'garden: Publish the trail map.'], ['Ask garden to publish the trail map, but leave bakery out of it.', 'garden: Publish the trail map.'], ["Ask garden to publish the trail map, and don't tell bakery yet.", 'garden: Publish the trail map.'],
  ].map(([heard, goes]) => [how, heard!, goes!] as const)))('a no to one of them in that breath, and the model tells %s: "%s"', async (how, heard, goes) => {
    tells = MODEL[how]!([MAP, MENU])
    let said = await say(heard)
    for (let n = 0; n < 2 && said.endsWith('?'); n++) said = await say('Yes.')
    expect(went().filter((one) => one.startsWith('bakery'))).toEqual([])
  })
  it.each(['each', 'the first alone', 'the last alone', 'none'])('a limit to one of them stands with that one alone, where the model tells %s', async (how) => {
    tells = MODEL[how]!([MAP, MENU])
    const said = await say('Ask garden to publish the trail map, but without the old paths, and bakery to publish the muffin menu.')
    expect([said, went()]).toEqual([expect.stringMatching(/garden to publish the trail map, (?:but )?without the old paths, and bakery to publish the muffin menu\?$/), []])
    await say('Yes.')
    expect(went()).toEqual(['bakery: Publish the muffin menu.', expect.stringMatching(/^garden: Publish the trail map, (?:but )?without the old paths\.$/)])
  })
  it.each(['each', 'each, the last first', 'the first alone', 'the last alone', 'none'].flatMap((how) => ['Yes.', 'No.'].map((first) => [how, first] as const)))('too long for one question, where the model tells %s: the first is asked, and behind its "%s" the next', async (how, first) => {
    const long = (what: string): string => `publish the ${what} with all of the pictures from the summer fair, the names of everybody who helped there and the prices for next year`, upper = (one: string): string => `P${one.slice(1)}.`
    const orders: Tell[] = [['garden', upper(long('trail map'))], ['bakery', upper(long('muffin menu'))]]
    tells = MODEL[how]!(orders)
    const one = await say(`Ask garden to ${long('trail map')}, and bakery to ${long('muffin menu')}.`), isGarden = one.includes('garden')
    expect([one, /^Should I ask (?:garden|bakery) to publish/.test(one), went()]).toEqual([one, true, []])
    const two = await say(first), had = first === 'Yes.' ? [isGarden ? 'garden' : 'bakery'] : []
    expect([two, two.includes(`Should I ask ${isGarden ? 'bakery' : 'garden'} to publish`), went().map((its) => its.split(':')[0])]).toEqual([two, true, had])
    const three = await say('Yes.')
    expect([three, went().map((its) => its.split(':')[0]).sort()]).toEqual([three, [...had, isGarden ? 'bakery' : 'garden'].sort()])
  })
})

/** The model rightly tells the first alone. What stands for the second is no order, one with a time or a condition, or a plain one that the model forgot. */
describe('what code may send by itself', () => {
  const PRINT_IT: Tell = ['garden', 'Print the map.'], IN: Tell = ['garden', 'In bản đồ.']
  const first = (heard: string): Tell[] => [/[ạ-ỹ]/u.test(heard) ? IN : PRINT_IT]
  it.each([
    "Tell garden to print the map, and I'll tell bakery to bake the muffins myself.", 'Tell garden to print the map, and I will tell bakery to bake the muffins.', 'Tell garden to print the map, and let me tell bakery to bake the muffins.',
    'Tell garden to print the map so bakery can fold it.', 'Tell garden to print the map, and bakery will fold it.', 'Tell garden to print the map, bakery should be fine.', 'Tell garden to print the map, and bakery should be fine.',
    'Tell garden to print the map, and bakery knows already.', 'Tell garden to print the map, and bakery is done.', 'Tell garden to print the map, and bakery has it already.', 'Tell garden to print the map, and bakery would love that.', 'Tell garden to print the map, and we can tell bakery later.',
    'Tell garden to print the map. My brother will tell bakery to bake the muffins.', 'Tell garden to print the map, and bakery might fold it.',
    'Bảo garden in bản đồ, và bakery biết rồi.', 'Bảo garden in bản đồ, còn bakery để mai.', 'Bảo garden in bản đồ, còn bakery để anh bảo.', 'Bảo garden in bản đồ, để anh bảo bakery.', 'Bảo garden in bản đồ, bakery sẽ gấp lại.', 'Bảo garden in bản đồ, còn bakery thì ổn rồi.', 'Bảo garden in bản đồ để bakery gấp lại.', 'Bảo garden in bản đồ, bakery đang nướng bánh.', 'Bảo garden in bản đồ, bakery thì kệ.', 'Tell garden to print the map, and bakery can fold it later.', 'Tell garden to print the map. Bakery can take its time.', 'Tell garden to print the map. I told bakery to fold it.', 'Tell garden to print the map, I asked bakery to bake the muffins already.', 'Bảo garden in bản đồ. Hồi nãy có bảo bakery gấp lại.', 'Bảo garden in bản đồ, đã bảo bakery nướng bánh.', 'Bảo garden in bản đồ, còn bakery mặc kệ.',
  ])('nothing of "%s", where no order for bakery stands in it, and nobody is asked', async (heard) => {
    tells = first(heard)
    const said = await say(heard)
    expect([said, went().map((one) => one.split(':')[0]), said.includes('?')]).toEqual([said, ['garden'], false])
  })
  it.each([
    'Tell garden to print the map, and when that is done tell bakery to fold it.', "Tell garden to print the map, and once it's done, tell bakery to fold it.", 'Tell garden to print the map, and when I say so tell bakery to fold it.', 'Tell garden to print the map, and if it is late tell bakery to fold it.',
    'Tell garden to print the map, and tell bakery to fold it tomorrow.', 'Tell garden to print the map, and tomorrow tell bakery to fold it.', 'Tell garden to print the map, and maybe bakery to fold it.', 'Tell garden to print the map, and after that tell bakery to fold it.', 'Tell garden to print the map, and bakery to fold it if there is time.',
    'Bảo garden in bản đồ, khi nào xong thì bảo bakery gấp lại.', 'Bảo garden in bản đồ, mai bảo bakery gấp lại.', 'Bảo garden in bản đồ, nếu trễ thì bảo bakery gấp lại.', 'Bảo garden in bản đồ, lát nữa bảo bakery gấp lại.',
    // "Then" may be "when that is done".
    'Tell garden to print the map, then ask bakery to fold it, please.', 'Bảo garden in bản đồ, rồi bảo bakery nướng bánh.',
  ])('"%s" has a time or a condition: bakery gets nothing before their yes', async (heard) => {
    tells = first(heard)
    const said = await say(heard)
    expect([said, /bakery.*\?$/u.test(said), went().map((one) => one.split(':')[0])]).toEqual([said, true, ['garden']])
  })
  // "Can" behind a name told how things are, and the one that the model left out was lost without a word. Where each of them has a thing to do so, both stand in the read-back.
  const forms: Array<[string, string, string]> = [
    ...['can', 'could', 'should', 'must', 'has to', 'needs to'].map((how): [string, string, string] => [`Garden ${how} publish the roof report, and Bakery ${how} delete the old orders.`, 'publish the roof report', 'delete the old orders']),
    ['I need Garden to publish the roof report and I need Bakery to delete the old orders.', 'publish the roof report', 'delete the old orders'],
    ['Can Garden publish the roof report, and can Bakery delete the old orders?', 'publish the roof report', 'delete the old orders'], ['Could Garden publish the roof report and Bakery delete the old orders?', 'publish the roof report', 'delete the old orders'],
    ['Garden có thể đăng báo cáo, còn Bakery có thể xóa đơn cũ.', 'đăng báo cáo', 'xóa đơn cũ'],
  ]
  it.each(forms.flatMap(([heard, one, other]) => (['garden', 'bakery', 'both'] as const).map((whom) => [heard, whom, one, other] as const)))('"%s", and the model calls for %s: both are in the read-back, and both go at one yes', async (heard, whom, one, other) => {
    tells = ([['garden', one], ['bakery', other]] as Tell[]).filter(([to]) => whom === 'both' || to === whom)
    const said = (await say(heard)).toLowerCase()
    expect([said, said.includes(one), said.includes(other), said.endsWith('?'), went()]).toEqual([said, true, true, true, []])
    await say(/[ạ-ỹ]/u.test(heard) ? 'Ừ.' : 'Yes.')
    expect(went().map((its) => its.toLowerCase().replace(/\.$/u, ''))).toEqual([`bakery: ${other}`, `garden: ${one}`])
  })
  // "Should I ask bakery to fold it?", and a yes had it folded at once.
  it.each([
    ['Tell garden to print the map, and when that is done tell bakery to fold it.', 'fold it when that is done'], ["Tell garden to print the map, and once it's done, tell bakery to fold it.", "fold it once it's done"], ['Tell garden to print the map, and when I say so tell bakery to fold it.', 'fold it when I say so'],
    ['Tell garden to print the map. When it is ready, tell bakery to fold it.', 'fold it when it is ready'], ['Tell garden to print the map, and if it is late tell bakery to fold it.', 'fold it if it is late'], ['Tell garden to print the map, and tomorrow tell bakery to fold it.', 'fold it tomorrow'],
    ['Tell garden to print the map, and on Monday tell bakery to fold it.', 'fold it on Monday'], ['Tell garden to print the map, and as soon as it is ready tell bakery to fold it.', 'fold it as soon as it is ready'], ['Tell garden to print the map, and tell bakery to fold it tomorrow.', 'fold it tomorrow'],
    ['Tell garden to print the map, and maybe bakery to fold it.', 'fold it'], ['Tell garden to print the map, then ask bakery to fold it, please.', 'fold it'],
    ['Bảo garden in bản đồ, khi nào xong thì bảo bakery gấp lại.', 'gấp lại khi nào xong'], ['Bảo garden in bản đồ, mai bảo bakery gấp lại.', 'gấp lại mai'], ['Bảo garden in bản đồ, nếu trễ thì bảo bakery gấp lại.', 'gấp lại nếu trễ'],
  ])('"%s": the time is in the question, and in what goes at their yes: %s', async (heard, order) => {
    tells = first(heard)
    const said = await say(heard)
    expect([said, said.toLowerCase().includes(order.toLowerCase())]).toEqual([said, true])
    await say(/[ạ-ỹ]/u.test(heard) ? 'Ừ.' : 'Yes.')
    expect(went().filter((one) => one.startsWith('bakery')).map((one) => one.toLowerCase().replace(/\.$/u, ''))).toEqual([`bakery: ${order.toLowerCase()}`])
  })
  it.each([
    'Tell garden to print the map and bakery to fold it.', 'Tell garden to print the map, and tell bakery to fold it.', 'Tell garden to print the map. Tell bakery to fold it.', 'Please ask garden to print the map and also ask bakery to fold it.',
    'Bảo garden in bản đồ và bakery nướng bánh.', 'Bảo garden in bản đồ. Bảo bakery nướng bánh.', 'Bảo garden in bản đồ, còn bakery thì nướng bánh.',
  ])('"%s" is plain: what the model forgot goes', async (heard) => {
    tells = first(heard)
    const said = await say(heard)
    expect([said, went().map((one) => one.split(':')[0]), said.includes('?')]).toEqual([said, ['bakery', 'garden'], false])
  })
})
/** "Ask Shop how many pages there are, then close the window.": Shop was asked the first alone, and they heard no more than that (2027-01-02). */
describe('several things for one agent, of which the model tells some', () => {
  const PAGES = 'Ask garden how many pages there are, then close the window.', TRANG = 'Hỏi garden có mấy trang, rồi in ra.', TWO = 'Tell garden to print the map and close the window.'
  const order = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
  it.each<[heard: string, tell: string, went: string, said: string]>([
    [PAGES, 'How many pages are there?', 'How many pages are there? Then close the window.', 'Asked garden: how many pages are there, then close the window.'],
    [PAGES, 'Close the window.', 'Tell me how many pages there are, then close the window.', 'Told garden: tell me how many pages there are, then close the window.'],
    [TWO, 'Print the map.', 'Print the map and close the window.', 'Told garden: print the map and close the window.'], [TWO, 'Close the window.', 'Print the map and close the window.', 'Told garden: print the map and close the window.'],
    ['Garden, print the map. Then close the window.', 'Print the map.', 'Print the map, then close the window.', 'Told garden: print the map, then close the window.'],
    ['Tell garden to print the map, close the window and lock the door.', 'Print the map and lock the door.', 'Print the map and lock the door, and close the window.', 'Told garden: print the map and lock the door, and close the window.'],
    ['Ask garden how many pages there are and when it closes.', 'How many pages are there?', 'How many pages are there? And tell me when it closes.', 'Asked garden: how many pages are there, and tell me when it closes.'],
    [TRANG, 'In ra.', 'Có mấy trang? Rồi in ra.', 'Đã nhắn garden: có mấy trang, rồi in ra.'], [TRANG, 'Có mấy trang?', 'Có mấy trang? Rồi in ra.', 'Đã nhắn garden: có mấy trang, rồi in ra.'],
    ['Bảo garden in bản đồ rồi đóng cửa sổ lại.', 'In bản đồ.', 'In bản đồ rồi đóng cửa sổ lại.', 'Đã nhắn garden: in bản đồ rồi đóng cửa sổ lại.'],
  ])('"%s", told "%s": it has all of it, and they hear all of it', async (heard, tell, goes, line) => {
    tells = [['garden', tell]]; writes = 'There are nine pages.'
    expect([await say(heard), order()]).toEqual([line, [`garden: ${goes}`]])
  })
  it.each([true, false])('told one by one it has each once (each in a message of its own: %s)', async (apart) => {
    tells = [['garden', 'How many pages are there?'], ['garden', 'Close the window.']]; isApart = apart
    await say(PAGES)
    expect(order().join(' ').match(/close the window/giu)).toHaveLength(1)
    expect(order().join(' ').match(/how many pages/giu)).toHaveLength(1)
  })
  it.each([
    ['Tell garden to print the map, then close the window when the rain stops.', 'Print the map.'], ['Tell garden to print the map, and close the window tomorrow.', 'Print the map.'], ['Tell garden to print the map, and if it rains, close the window.', 'Print the map.'], ['Tell garden to print the map, and then delete the old lists.', 'Print the map.'],
    ['Ask garden how many pages there are, then delete the old lists.', 'How many pages are there?'],
  ])('with a time, a condition, or what cannot be taken back in it, they are asked: "%s"', async (heard, tell) => {
    tells = [['garden', tell]]
    const said = await say(heard)
    expect([said, order(), /close the window|delete the old lists/u.test(said), said.endsWith('?')]).toEqual([said, [], true, true])
  })
  it.each([
    [PAGES, 'How many pages are there? Then close the window.'], [PAGES, 'Count the pages, then shut it.'], [TWO, 'Print the map, and then shut the window.'], [TWO, 'Map first, window after that.'],
    ['Ask garden how many pages there are, and tell me.', 'How many pages are there?'], ['Tell garden to print the map and let me know.', 'Print the map.'], ['Tell garden to print the map, and be quiet.', 'Print the map.'],
    ["Tell garden to print the map, and I'll close the window.", 'Print the map.'], ['Tell garden to go and print the map.', 'Print the map.'], ['Tell garden to print the map and the menu.', 'Print the map and the menu.'],
    ['Tell garden to print the map, no, close the window.', 'Close the window.'], ['Tell garden to print the map or close the window.', 'Print the map.'], ['Hỏi garden có mấy trang rồi báo anh.', 'Có mấy trang?'], ['Bảo garden in bản đồ rồi.', 'In bản đồ.'],
    ['Tell garden to print the map, and when does the shop close?', 'Print the map.'], ['Tell garden to print the map. And is the gate open?', 'Print the map.'], ['Tell garden to print the map, and is the gate open', 'Print the map.'], ['Bảo garden in bản đồ, còn ai đang chờ không?', 'In bản đồ.'], ["Don't tell garden to print the map, tell it to close the window.", 'Close the window.'],
  ])('and nothing is put to it that is there already, or for somebody else: "%s", told "%s"', async (heard, tell) => {
    tells = [['garden', tell]]
    await say(heard)
    expect(order().filter((one) => one !== `garden: ${tell}`)).toEqual([])
  })
  // No agent gets what was said to another, whose name was made out wrongly or is nobody's here (2027-01-02).
  const DRAW = 'Draw the map.'
  it.each([
    'Garden, draw the map. And Barkley, write the menu.', 'Garden, draw the map, and Barkley, write the menu.', 'Garden, draw the map, Barkley, write the menu.', 'Garden, draw the map and Barkley, write the menu.', 'Garden, draw the map. Then Barkley, write the menu.',
    'Garden, draw the map, and tell bacon to write the menu.', 'Tell garden to draw the map and ask Barkley to write the menu.', 'Tell garden to draw the map and have Barkley write the menu.', 'Tell garden to draw the map and let Barkley write the menu.', 'Tell garden to draw the map and get Barkley to write the menu.',
    'Tell garden to draw the map, and Barkley to write the menu.', 'Tell garden to draw the map, and Barkley should write the menu.', 'Tell garden to draw the map, and remind Barkley, write the menu.', 'Tell garden to draw the map and tell my brother to write the menu.',
    'Tell garden to draw the map. Then I go home and write the menu.', 'Tell garden to draw the map, and we go home and write the menu.', 'Tell garden to draw the map, and tell bacon to write the menu tomorrow.',
    // And what is for Chief itself.
    'Tell garden to draw the map, and remember that Dana is away.', 'Tell garden to draw the map, and turn the volume down.', 'Tell garden to draw the map, and read it again.', 'Tell garden to draw the map and go with the blue one.', 'Tell garden to draw the map and take the second one.',
  ])('nor what is for somebody else, whatever the name: "%s"', async (heard) => {
    tells = [['garden', DRAW]]
    await say(heard)
    expect(order()).toEqual([`garden: ${DRAW}`])
  })
  it.each(['Bảo garden vẽ bản đồ, và bảo Bắc viết thực đơn.', 'Garden, vẽ bản đồ. Và Bắc, viết thực đơn.', 'Bảo garden vẽ bản đồ, rồi nhờ Bắc viết thực đơn.', 'Bảo garden vẽ bản đồ, và nhớ là mai Dana nghỉ.'])('in Vietnamese neither: "%s"', async (heard) => {
    tells = [['garden', 'Vẽ bản đồ.']]
    await say(heard)
    expect(order()).toEqual(['garden: Vẽ bản đồ.'])
  })
  // What is another's is taken out of it first, and then what is its own is put to it.
  const ITS = 'Draw the map and close the window.'
  it.each<[heard: string, tell: string, other: RegExp]>([
    ['Garden, draw the map and close the window. Bakery, have you paid the baker?', DRAW, /have you paid the baker/iu], ['Garden, draw the map and close the window. Bakery, have you paid the baker?', 'Draw the map. Bakery, have you paid the baker?', /have you paid the baker/iu],
    ['Tell garden to draw the map and close the window, and ask bakery how long it takes.', DRAW, /how long it takes/iu], ['Garden, draw the map and close the window. Bakery, print the menu.', 'Draw the map. Bakery, print the menu.', /print the menu/iu],
  ])('beside what another is asked or told it has all of its own: "%s", told "%s"', async (heard, tell, other) => {
    tells = [['garden', tell]]
    const said = [await say(heard)]
    tells = []
    for (const yes of ['Yes.', 'Yes.']) if (said.at(-1)!.endsWith('?')) said.push(await say(yes))
    expect([said, order().filter((one) => one.startsWith('garden: ')), order().filter((one) => one.startsWith('bakery: ')).map((one) => [other.test(one), /map|window/u.test(one.replaceAll('it takes to draw the map and close the window', 'it takes'))])]).toEqual([said, [`garden: ${ITS}`], [[true, false]]])
  })
  // What is to be done stands behind the "when …,": the order to the other was lost without a word (2027-01-02).
  const LATER: Array<[heard: string, garden: RegExp, bakery: RegExp]> = [
    ['Garden, when you are done, print the map. Bakery, bake the muffins.', /when you are done, print the map/iu, /bake the muffins/iu],
    ['Garden, when you are done, print the map, and tell bakery to bake the muffins.', /when you are done, print the map/iu, /bake the muffins/iu],
    ['Garden, if it rains, delete the map. Tell bakery to close the window.', /if it rains, delete the map/iu, /close the window/iu],
  ]
  it.each(LATER.flatMap(([heard, one, other]) => ['garden', 'bakery', ''].map((who): [string, string, RegExp, RegExp] => [heard, who, one, other])))('with a "when" before one of them neither is lost: "%s", told "%s" alone', async (heard, who, one, other) => {
    tells = who ? [[who, who === 'garden' ? heard.slice('Garden, '.length).split(/\. |, and /u)[0]!.replace(/^\p{Ll}/u, (first) => first.toUpperCase()) + '.' : other.source.replace(/^\p{Ll}/u, (first) => first.toUpperCase()) + '.']] : []
    const said = [await say(heard)]
    tells = []
    for (const yes of ['Yes.', 'Yes.']) if (said.at(-1)!.endsWith('?')) said.push(await say(yes))
    const its = (name: string): string => order().filter((line) => line.startsWith(`${name}: `)).join(' ')
    expect([said, one.test(its('garden')), other.test(its('bakery')), other.test(its('garden')), one.test(its('bakery'))]).toEqual([said, true, true, false, false])
  })
  it('what is read back with its time goes with one full stop', async () => {
    tells = [['garden', 'Print the map.']]
    const said = await say('Tell garden to print the map, then close the window when you are done.')
    tells = []
    await say('Yes.')
    expect([said, order()]).toEqual(['Should I ask garden to print the map, then close the window when you are done?', ['garden: Print the map, then close the window when you are done.']])
  })
  it.each(['decide', 'remember', 'later', 'quiet'])('nor what the model does by another call beside it: %s', async (name) => {
    tells = [['garden', DRAW]]; others = [name]
    await say('Tell garden to draw the map and paint the blue one.')
    expect(order()).toEqual([`garden: ${DRAW}`])
  })
  it('nor what may be the answer to a question that waits', () => {
    const agents = reader.agents(), garden = agents.find((one) => one.name === 'garden')!.id, heard = 'Tell garden to draw the map and paint it green.'
    expect(filledUp(agents, heard, [garden], DRAW)).toEqual({ message: 'Draw the map and paint it green.' })
    expect(filledUp(agents, heard, [garden], DRAW, [], ['Which color for the door? Green. Blue.'])).toBeUndefined()
  })
  it('nor what stands with another', async () => {
    tells = [['garden', 'Print the map.'], ['bakery', 'Bake the muffins.']]
    await say('Tell garden to print the map and close the window, and bakery to bake the muffins.')
    expect(order().sort()).toEqual(['bakery: Bake the muffins.', 'garden: Print the map and close the window.'])
  })
  // "Should I ask Shop to how many pages there are?" is no sentence (2027-01-02).
  it.each([
    ['How many pages there are.', 'en', 'Should I ask garden how many pages there are?'], ['How many pages there are, then close the window.', 'en', 'Should I ask garden how many pages there are, then close the window?'],
    ['Whether the gate is red.', 'en', 'Should I ask garden whether the gate is red?'], ['When the show starts.', 'en', 'Should I ask garden when the show starts?'], ['If the bell has come.', 'en', 'Should I ask garden if the bell has come?'],
    ['When the rain stops, close the window.', 'en', 'Should I ask garden: when the rain stops, close the window?'], ['If it rains, close the window.', 'en', 'Should I ask garden: if it rains, close the window?'],
    ['Close the window.', 'en', 'Should I ask garden to close the window?'], ['Có mấy trang, rồi in ra.', 'vi', 'Hỏi garden có mấy trang, rồi in ra, đúng không?'], ['In bản đồ.', 'vi', 'Bảo garden in bản đồ, đúng không?'],
  ] as const)('what they want to know is asked, and read back so: "%s"', (words, tongue, line) => expect(wholeSaid('garden', { heard: words }, tongue)).toBe(line))
})

// "Bảo docs in danh sách, rồi bảo bakery làm y vậy.": bakery got "Làm y vậy.", and had heard of no list (2027-01-02).
describe('"the same" goes as what it is', () => {
  const LIST = 'Print the list.', SHEET = 'In danh sách.'
  const SAME: Array<[heard: string, told: string, same: string]> = [
    ['Tell docs to print the list, and tell bakery to do the same.', LIST, 'Do the same.'], ['Docs, print the list. Tell bakery to do the same, please.', LIST, 'Please do the same.'], ['Ask docs to print the list, and ask bakery to do that too.', LIST, 'Do that too.'], ['Tell docs to print the list, and bakery the same.', LIST, 'The same.'],
    ['Bảo docs in danh sách, rồi bảo bakery làm y vậy.', SHEET, 'Làm y vậy.'], ['Bảo docs in danh sách, bakery cũng vậy.', SHEET, 'Cũng vậy.'], ['Bảo docs in danh sách, rồi nhờ bakery làm giống vậy luôn nhé.', SHEET, 'Làm giống vậy luôn nhé.'], ['Bảo docs in danh sách và bảo bakery làm như vậy.', SHEET, 'Làm như vậy.'],
  ]
  it.each(SAME.flatMap((one) => [[...one, false], [...one, true]] as const))('"%s", told %s and "%s", each by itself: %s', async (heard, told, same, apart) => {
    tells = [['docs', told], ['bakery', same]]; isApart = apart
    const said = await say(heard)
    expect([said, went()]).toEqual([said, [`bakery: ${told}`, `docs: ${told}`]])
  })
  it('so do two others at once', async () => {
    tells = [['garden', LIST], ['docs', 'Do the same.'], ['bakery', 'Do the same.']]
    const said = await say('Tell garden to print the list, and tell docs and bakery to do the same.')
    expect([said, went()]).toEqual([said, ['bakery', 'docs', 'garden'].map((one) => `${one}: ${LIST}`)])
  })
  it.each([['Tell docs to delete the list, and tell bakery to do the same.', 'Delete the list.', 'Do the same.', 'Yes.'], ['Bảo docs xóa danh sách, rồi bảo bakery làm y vậy.', 'Xóa danh sách.', 'Làm y vậy.', 'Ừ.']])('what cannot be taken back is read back for both, by what it is: "%s"', async (heard, told, same, yes) => {
    tells = [['docs', told], ['bakery', same]]
    const said = [await say(heard)], first = went()
    said.push(await say(yes), await say(yes))
    expect([said, first, went(), /the same|y vậy/u.test(said.join(' '))]).toEqual([said, [], [`bakery: ${told}`, `docs: ${told}`], false])
  })
  it.each([['Tell docs to print the list.', LIST, 'Tell bakery to do the same.', 'Do the same.'], ['Bảo docs in danh sách.', SHEET, 'Bảo bakery làm y vậy.', 'Làm y vậy.']])('right behind it: "%s" %s "%s"', async (first, told, heard, same) => {
    tells = [['docs', told]]; await say(first)
    tells = [['bakery', same]]; const said = await say(heard)
    expect([said, went()]).toEqual([said, [`bakery: ${told}`, `docs: ${told}`]])
  })
  it.each(['Bakery too.', 'Same for bakery.', 'Now bakery.', 'And bakery.', 'The same goes for bakery.', 'Bakery as well, please.', 'And the same for bakery too.', 'Tell bakery too.', 'Bakery next.'])('right behind it, and only who it is for: "%s"', async (heard) => {
    tells = [['garden', 'Print the map.']]; await say('Tell garden to print the map.')
    tells = [['bakery', 'Do the same.']]; const said = await say(heard)
    expect([said, went()]).toEqual(['Told bakery: print the map.', ['bakery: Print the map.', 'garden: Print the map.']])
  })
  it('so a delete is read back for that one', async () => {
    tells = [['garden', 'Delete the old lists.']]; await say('Tell garden to delete the old lists.'); await say('Yes.')
    tells = [['bakery', 'Do the same.']]; expect(await say('Bakery too.')).toBe('Should I ask bakery to delete the old lists?')
  })
  it.each([['Garden printed the map, tell bakery to do the same.', 'Print the map.'], ['Garden has already moved the chairs, so tell bakery to do the same.', 'Move the chairs.'], ['Garden made a list, and tell bakery to do the same.', 'Make a list.'], ['Garden stopped the pump, tell bakery to do the same.', 'Stop the pump.'], ['Garden prints the map, tell bakery to do the same.', 'Print the map.'], ['Garden is printing the map, tell bakery to do the same.', 'Print the map.']])('what the other did is to be done: "%s"', async (heard, does) => {
    tells = [['bakery', 'Do the same.']]
    const said = await say(heard)
    expect([said, went()]).toEqual([said, [`bakery: ${does}`]])
  })
  it.each([['Bakery should do the same.'], ['Bakery too.']])('of an "it" that only the other knows they are asked what: "%s"', async (heard) => {
    tells = [['garden', 'Make it blue.']]; await say('Garden, make it blue.')
    tells = [['bakery', 'Do the same.']]; const said = await say(heard)
    expect([said, went()]).toEqual(['Do the same what?', ['garden: Make it blue.']])
  })
  it('and where nobody can say that, nothing goes', async () => {
    tells = [['bakery', 'Do the same.']]
    expect([await say('Garden flumped the map, tell bakery to do the same.'), went()]).toEqual(['Do the same what?', []])
  })
  it.each<[string, Tell[]]>([
    // What that one is to do stands behind it, or nobody told the other anything.
    ['Tell docs to print the list, and tell bakery to do the same with the menu.', [['docs', LIST], ['bakery', 'Do the same with the menu.']]], ['Tell bakery to do the same as last week.', [['bakery', 'Do the same as last week.']]], ['Tell bakery to do the same.', [['bakery', 'Do the same.']]],
  ])('but what is more than that goes as it is: "%s"', async (heard, all) => {
    tells = all
    const said = await say(heard)
    expect([said, went()]).toEqual([said, all.map((one) => one.join(': ')).sort()])
  })
  it('and what is to be done once the other is through is no order for now', async () => {
    tells = [['bakery', 'Do the same.']]
    const said = await say('Garden, when you are done, tell bakery to do the same.')
    expect([said, went().filter((one) => one.startsWith('bakery: When'))]).toEqual([said, []])
  })
})
// Nothing had gone, and "Shall I send it again?" says that something had (2027-01-02).
describe('"again" is said of what went before', () => {
  it.each([
    ['Shall I send it again as "sort out the shed"?', 'Shall I send it as "sort out the shed"?'], ['Shall I send that again?', 'Shall I send that?'], ['Should I tell garden again to sort out the shed?', 'Should I tell garden to sort out the shed?'], ['Gửi lại cho docs nhé?', 'Gửi cho docs nhé?'],
    ['Should I ask garden to paint it again?', 'Should I ask garden to paint it again?'], ['Should I ask garden for the "again and again" song?', 'Should I ask garden for the "again and again" song?'],
  ])('%s: "%s"', (asks, is) => { expect(withoutAgain(asks)).toBe(is) })
  const ASKS = 'Shall I send it again as "sort out the shed"?'
  it.each<[string, Tell[]]>([['Tell garden to sort out the shed.', [['walnut', 'Sort out the shed.']]], ['Sort out the shed.', []], ['What happened to the shed?', []]])('nothing went: "%s"', async (heard, all) => {
    tells = all; writes = ASKS
    expect([await say(heard), went()]).toEqual(['Shall I send it as "sort out the shed"?', []])
  })
  it.each(['What happened to the shed?', 'Sort out the shed again.'])('it went, or they say so themselves: "%s"', async (heard) => {
    if (heard.startsWith('What')) { tells = [['garden', 'Sort out the shed.']]; await say('Tell garden to sort out the shed.') }
    writes = ASKS
    expect(await say(heard)).toBe(ASKS)
  })
})
// "Garden, water the plants. Skip the next question.": the order went, and of the rest they heard nothing (2027-01-02).
describe('what is for Chief beside an order', () => {
  const OWN = ['Skip the next question.', 'Move on to the next question.', 'Switch to quiet mode.', 'Read me the news.', 'Put milk on my list.', 'Please skip the next question.']
  it.each(OWN.flatMap((own) => [[`Garden, water the plants. ${own}`, own], [`${own} Garden, water the plants.`, own]]))('they hear that it cannot: "%s"', async (heard, own) => {
    tells = [['garden', 'Water the plants.']]
    const said = await say(heard)
    expect([said, went()]).toEqual([`Told garden: water the plants. As for "${own.replace(/^Please /u, '').replace(/^./u, (one) => one.toLowerCase()).replace(/[.]$/u, '')}", I can't do that yet.`, ['garden: Water the plants.']])
  })
  it('and in Vietnamese', async () => {
    tells = [['garden', 'Tưới cây.']]
    expect(await say('Bảo garden tưới cây. Bỏ qua câu hỏi tiếp theo đi.')).toMatch(/chưa làm được/u)
  })
  it.each([['Turn it up.', 'Louder now.'], ['Louder, please.', 'Louder now.']])('how loud it is, it does: "%s"', async (own, does) => {
    tells = [['garden', 'Water the plants.']]
    expect([await say(`Garden, water the plants. ${own}`), went()]).toEqual([`Told garden: water the plants. ${does}`, ['garden: Water the plants.']])
  })
  // Said alone it did that, and beside an order "I can't do that yet." (2027-01-02).
  it.each([['Switch to auto mode.', "Auto. I ask only where I'm not sure."], ['Ask mode.', 'Just the question, then.'], ['Go to advice mode, please.', "Advice. I ask, and say what I'd do."], ['Turn on auto.', "Auto. I ask only where I'm not sure."], ['Turn auto mode on.', "Auto. I ask only where I'm not sure."]].flatMap(([own, does]) => [[`Garden, water the plants. ${own}`, does!], [`${own} Garden, water the plants.`, does!]]))('how it goes about what waits, it does: "%s"', async (heard, does) => {
    tells = [['garden', 'Water the plants.']]
    expect([await say(heard), went()]).toEqual([`Told garden: water the plants. ${does}`, ['garden: Water the plants.']])
  })
  it('so it is alone', async () => { expect(await say('Turn auto mode on.')).toBe("Auto. I ask only where I'm not sure.") })
  it('a mode of what the agent makes is its own', async () => {
    tells = [['garden', 'Water the plants.']]
    const said = [await say('Garden, water the plants. Switch to dark mode.')]
    expect(said[0]).not.toContain("can't")
    said.push(await say('Yes.'))
    expect([said, went()]).toEqual([said, ['garden: Switch to dark mode.', 'garden: Water the plants.']])
  })
  it.each(['Thanks a lot.', "Don't worry.", 'Tell me when it is done.', 'Let me know how it goes.', 'Keep me posted.', 'Be quiet.', 'Leave it to me.', 'Skip the first one.', 'It is on my list.', 'The next question is mine.', 'I read the news.', "Don't skip the next question."])('nothing is said to what asks nothing of it, or is of the order: "%s"', async (own) => {
    tells = [['garden', 'Water the plants.']]
    expect(await say(`Garden, water the plants. ${own}`)).toBe('Told garden: water the plants.')
  })
  it('nor where it went with the order', async () => {
    tells = [['docs', 'Print the quiz, and skip the last question.']]
    expect([await say('Docs, print the quiz. Skip the last question.'), went().length]).toEqual(['Told docs: print the quiz, and skip the last question.', 1])
  })
  it('behind an order that waits for their yes they hear it at once, with what is asked', async () => {
    tells = [['garden', 'Delete the old lists.']]
    const said = [await say('Garden, delete the old lists. Skip the next question.')]
    said.push(await say('Yes.'))
    expect([said, went()]).toEqual([[`As for "skip the next question", I can't do that yet. Should I ask garden to delete the old lists?`, 'Told garden: delete the old lists.'], ['garden: Delete the old lists.']])
  })
  it('nor where a tool did it', async () => {
    tells = [['garden', 'Water the plants.']]; others = ['later']
    expect(await say('Garden, water the plants. Skip the next question.')).toBe('Told garden: water the plants.')
  })
})
// "I can't set timers yet, and garden can't either.": nobody had said so of garden, and then they were asked whether to tell it (2027-01-02).
describe('what an agent cannot do is not made up', () => {
  it.each(['The garden is closed today, and I can\'t say why.', 'Garden can print it by six.', 'Garden is at work, and docs is done.', 'I can\'t reach garden.'])('what else is said of it stays: "%s"', (says) => { expect(withoutTheirs(says, ['garden', 'docs'])).toBe(says) })
  it.each(["I can't set timers yet, and garden can't either.", "I can't set timers yet. Garden can't either.", "I can't set timers yet, and neither can garden.", "I can't set timers yet, and none of your agents can either.", "I can't set timers yet, nor can garden."])('%s', async (writes_) => {
    writes = writes_; isBorne = true
    const said = [await say('Garden, set a timer for ten minutes.')]
    said.push(await say('Yes.'))
    expect([said[0], went()]).toEqual(["I can't set timers yet. Nothing went to garden yet. Should I tell garden to set a timer for ten minutes?", ['garden: set a timer for ten minutes.']])
  })
})
// What "after that", "as well as" and "but first" join is for the same agent: one part went, and they heard of no other (2027-01-02). A sentence of its own behind the order may be for Chief or for the room as well: put into
// the order, "Skip the next question." went to Garden. So the order goes, and that is asked.
describe('what stands behind an order, and names nobody', () => {
  const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`), WATER = 'Water the plants.', COUNT = 'Count the chairs.'
  const BOTH: Array<[heard: string, goes: string]> = [
    ['Garden, water the plants and after that count the chairs.', 'Water the plants and after that count the chairs.'], ['Garden, water the plants. After that, count the chairs.', 'Water the plants, after that count the chairs.'],
    ['Garden, water the plants as well as count the chairs.', 'Water the plants as well as count the chairs.'], ['Garden, water the plants, but first count the chairs.', 'Water the plants, but first count the chairs.'], ['Garden, water the plants. But before that, count the chairs.', 'Water the plants, but before that count the chairs.'],
  ]
  it.each(BOTH.flatMap(([heard, goes]) => [WATER, COUNT].map((tell) => [heard, tell, goes] as const)))('joined to it, both go: "%s", told "%s" alone', async (heard, tell, goes) => {
    tells = [['garden', tell]]
    expect([await say(heard), sent()]).toEqual([`Told garden: ${goes.charAt(0).toLowerCase()}${goes.slice(1)}`, [`garden: ${goes}`]])
  })
  it.each([
    ['Garden, water the plants. Count the chairs.', 'count the chairs'], ['Ask garden to water the plants. Count the chairs.', 'count the chairs'], ['Garden, water the plants. Please count the chairs.', 'count the chairs'], ['Garden, water the plants. And count the chairs.', 'count the chairs'],
    ['Garden, water the plants. Count the chairs. Lock the door.', 'count the chairs, and lock the door'], ['Garden, water the plants. Use the blue can.', 'use the blue can'], ['Garden, water the plants. Close the door, please.', 'close the door'],
    ['Garden, water the plants. Count the chairs tomorrow.', 'count the chairs tomorrow'],
  ])('in a sentence of its own it is asked, once, and a yes sends that alone: "%s"', async (heard, asks) => {
    tells = [['garden', WATER]]
    const said = [await say(heard)], first = sent()
    said.push(await say('Yes.'))
    expect([said[0], first, said[1]!.endsWith('?'), sent()]).toEqual([`Told garden: water the plants. Should I ask garden to ${asks}?`, [`garden: ${WATER}`], false, [`garden: ${WATER}`, `garden: ${asks.charAt(0).toUpperCase()}${asks.slice(1)}.`]])
  })
  it('and a no sends nothing more', async () => {
    tells = [['garden', WATER]]
    await say('Garden, water the plants. Count the chairs.'); await say('No.')
    expect(sent()).toEqual([`garden: ${WATER}`])
  })
  it.each([[['garden', 'Water the plants and count the chairs.']], [['garden', WATER], ['garden', COUNT]]] as Tell[][])('where the model told all of it nothing is asked: %s %s', async (...told) => {
    tells = told.filter(Boolean)
    const said = await say('Garden, water the plants. Count the chairs.')
    expect([said, said.includes('?'), sent().join(' ').match(/chairs/gu)?.length]).toEqual([said, false, 1])
  })
  it('the sentence with the name in it is surely for that one: left out, it is put to the other', async () => {
    tells = [['garden', COUNT]]
    await say('Garden, water the plants. Count the chairs.')
    expect(sent()).toEqual(['garden: Water the plants, and count the chairs.'])
  })
  it('so it is where two have their own', async () => {
    tells = [['garden', WATER], ['bakery', 'Bake the muffins.']]
    const said = await say('Garden, water the plants. Count the chairs. Bakery, bake the muffins.')
    expect([said, sent().sort(), /Should I ask garden to count the chairs\?$/u.test(said)]).toEqual([said, ['bakery: Bake the muffins.', `garden: ${WATER}`], true])
  })
  it('the order waits for a judge: both are asked, one behind the other', async () => {
    tells = [['garden', WATER]]; judge = () => 'failed'
    const said = [await say('Garden, water the plants. Count the chairs.')]
    judge = () => 'so'; said.push(await say('Yes.')); said.push(await say('Yes.'))
    expect([said, sent().join(' ')]).toEqual([said, expect.stringMatching(/water the plants.*count the chairs/iu)])
  })
  it.each([
    "I'll count the chairs.", 'They both need it.', 'Turn it up.', 'Read me the news.', "Don't worry.", 'Keep me posted.', 'Let me know when it is done.', 'Thanks a lot.', 'Barkley, count the chairs.', 'Tell Barkley to count the chairs.', 'And then I count the chairs.', 'Tell it to count the chairs.', 'And my brother counts the chairs.',
    'Skip the next question.', 'Move on to the next one.', 'Switch to quiet.', 'Switch to auto mode.', 'Answer the last question with yes.', 'Approve the other question.', 'Stop asking me that.', 'Ask me later.', 'Put milk on my list.', 'Send a copy to my phone.', 'And skip the next question.', 'After that, ask me again.',
  ])('but what is theirs, for Chief, or for somebody else is neither sent nor asked of it: "%s"', async (behind) => {
    tells = [['garden', WATER]]
    const said = await say(`Garden, water the plants. ${behind}`)
    expect([said, sent(), /ask garden/iu.test(said)]).toEqual([said, [`garden: ${WATER}`], false])
  })
  it.each([
    ['Garden, water the plants and delete the old lists.', WATER, 'Should I ask garden to water the plants and delete the old lists?'], ['Garden, water the plants. Delete the old lists.', 'Delete the old lists.', 'Should I ask garden to water the plants, and delete the old lists?'], ['Garden, water the plants. Delete the old lists.', WATER, 'Should I ask garden to water the plants, and delete the old lists?'],
    ["Garden, delete the old lists. Don't touch the new ones.", 'Delete the old lists.', "Should I ask garden to delete the old lists, and don't touch the new ones?"], ['Garden, delete the old lists. Count the chairs.', 'Delete the old lists.', 'Should I ask garden to delete the old lists, and count the chairs?'],
  ])('where something in it cannot be taken back, all of it is asked once: "%s", told "%s"', async (heard, tell, asks) => {
    tells = [['garden', tell]]
    const said = [await say(heard)], before = sent().length
    tells = []
    said.push(await say('Yes.'))
    expect([said[0], before, said[1]!.endsWith('?'), sent().length]).toEqual([asks, 0, false, 1])
  })
  it.each([['Ask garden to send the docs to Dana. Close the door, please.', 'Send the docs to Dana.', 'close the door'], ['Garden, email the plan to Dana. Count the chairs.', 'Email the plan to Dana.', 'count the chairs']])('words that may not be taken back, and the judge lets them go: what stands behind them is asked apart: "%s"', async (heard, its, asks) => {
    tells = [['garden', its]]
    const said = [await say(heard)], first = sent()
    said.push(await say('Yes.'))
    expect([said[0]!.endsWith(`Should I ask garden to ${asks}?`), first, sent()]).toEqual([true, [`garden: ${its}`], [`garden: ${its}`, `garden: ${asks.charAt(0).toUpperCase()}${asks.slice(1)}.`]])
  })
  it.each(['Garden, ask bakery for the list and print it.', 'Tell garden to ask bakery for the list and print it.'])('so it is where another is named in the order: "%s"', async (heard) => {
    const ITS = 'garden: Ask bakery for the list and print it.'
    for (const behind of ['Skip the next question.', 'Close the door, please.']) {
      tells = [['bakery', 'Give me the list.']]; devices.sends.length = 0
      const said = await say(`${heard} ${behind}`)
      expect([said, sent(), /close the door\?$/u.test(said)]).toEqual([said, [ITS], behind.startsWith('Close')])
      await say('No.'); clock += 3_600_000
    }
  })
})

describe('"the same" is told to the other as well', () => {
  const ASKS = ['Tell garden to DO', 'Garden, DO'], TWO = ['garden', 'bakery'], THREE = [...TWO, 'harbor']
  const TOO: Array<[behind: string, whom: string[]]> = [
    [', and bakery too.', TWO], [' and bakery too.', TWO], [', bakery too.', TWO], [', and bakery as well.', TWO], [', and bakery also.', TWO], [', and bakery too, please.', TWO], [', and the bakery too.', TWO], [', and bakery the same.', TWO], [', and bakery to do the same.', TWO],
    [', and bakery should do the same.', TWO], [', and bakery should too.', TWO], [', bakery likewise.', TWO], [', and the same for bakery.', TWO], [', and the same for bakery too.', TWO], [', same for bakery.', TWO], [', and the same goes for bakery.', TWO], [', and so should bakery.', TWO], [', and bakery and harbor too.', THREE], [', bakery too, and harbor too.', THREE], [', and bakery too, and harbor as well.', THREE], [', and bakery as well and harbor too.', THREE], [', and bakery, and harbor as well.', THREE],
    [', and tell bakery to do the same.', TWO], [', and tell bakery the same.', TWO], [', and tell bakery too.', TWO], [' and tell bakery to do it too.', TWO], [', and ask bakery as well.', TWO], [', and have bakery do the same.', TWO], [', and tell bakery and harbor to do the same.', THREE], [', and ask bakery and harbor too.', THREE],
  ]
  const ROWS = ASKS.flatMap((ask) => ['print the map', 'delete the old lists'].flatMap((does) => TOO.map(([behind, whom]) => [`${ask.replace('DO', does)}${behind}`, `${does.charAt(0).toUpperCase()}${does.slice(1)}.`, whom] as const)))
  const told = async (heard: string): Promise<string[]> => { await say(heard); for (let n = 0; n < 3 && devices.clips.at(-1)!.text.endsWith('?'); n++) await say('Yes.'); return went() }
  it.each(ROWS)('one call for all of them: "%s"', async (heard, does, whom) => {
    tells = [[whom.join(','), does]]
    expect(await told(heard)).toEqual(whom.map((one) => `${one}: ${does}`).sort())
  })
  it.each(ROWS)('a call for each: "%s"', async (heard, does, whom) => {
    tells = whom.map((one): Tell => [one, does])
    expect(await told(heard)).toEqual(whom.map((one) => `${one}: ${does}`).sort())
  })
  it.each(ROWS.flatMap(([heard, does, whom]) => [['garden'], ['bakery'], []].map((some) => [heard, some.join() || 'nobody', does, whom] as const)))('whom the model left out is asked about, or is told, once: "%s", told %s', async (heard, some, does, whom) => {
    tells = some === 'nobody' ? [] : [[some, does]]
    // Where nobody was told, "the bakery" may be one more thing: they hear all of it, for the one that is called.
    expect(await told(heard)).toEqual(some === 'nobody' && heard.includes('the bakery') ? [`garden: ${does.slice(0, -1)}, and the bakery too.`] : whom.map((one) => `${one}: ${does}`).sort())
  })
  // "Should I ask docs to send the docs to Dana?": who is only named in the thing was asked as well (2027-01-02).
  const THINGS: Array<[does: string, behind: string, whom: string[]]> = [
    ...['send the docs to Dana', 'open the harbor page', 'print the harbor map and the docs', 'send the map to harbor', 'print the map for harbor', 'check the map that harbor made', 'delete the list that harbor wrote', 'send the map to harbor and docs'].flatMap((does) => [', and bakery too.', ' and bakery as well.', ', and the same for bakery.', ', and tell bakery to do the same.'].filter((behind) => behind.startsWith(',') || !/(?:to|for) (?:Dana|harbor(?: and docs)?)$/u.test(does)).map((behind): [string, string, string[]] => [does, behind, TWO])),
    ['send the map to harbor', ', and bakery and docs too.', ['garden', 'bakery', 'docs']],
    ['open the harbor page', ', and harbor too.', ['garden', 'harbor']], ['open the harbor page', ', and bakery and harbor too.', THREE],
    ...[', and then bakery too.', ' and then bakery too.', ', and then tell bakery to do the same.', ', and then bakery and harbor too.'].map((behind, n): [string, string, string[]] => ['water the plants', behind, n === 3 ? THREE : TWO]),
  ]
  it.each(ASKS.flatMap((ask) => THINGS.flatMap(([does, behind, whom]) => [whom.join(), ...whom, 'nobody'].map((some) => [`${ask.replace('DO', does)}${behind}`, some, `${does.charAt(0).toUpperCase()}${does.slice(1)}.`, whom] as const))))('who is named in the thing alone is neither told nor asked about, and who is told is: "%s", told %s', async (heard, some, does, whom) => {
    tells = some === 'nobody' ? [] : [[some, does]]
    expect(await told(heard)).toEqual(whom.map((one) => `${one}: ${does}`).sort())
  })
  it.each([['Garden, print the map and the docs too.', 'Print the map and the docs too.'], ['Tell garden to print the map, and the docs as well.', 'Print the map, and the docs as well.'], ['Garden, print the map and the docs too.', 'Print the map and the docs.']])('one more thing is no one to be told: "%s", told "%s"', async (heard, does) => {
    tells = [['garden', does]]
    expect([await say(heard), went()]).toEqual([expect.not.stringMatching(/\?$/u), [`garden: ${does}`]])
  })
  // "Should I ask bakery to send the map to harbor?": with no comma, behind "to harbor and", it is one more that the map goes to (2027-01-02).
  it.each(ASKS.flatMap((ask) => ['send the map to harbor and bakery too', 'send the map to harbor and bakery as well', 'send the map to Dana and bakery too', 'print the map for harbor and bakery too', 'send the map to harbor and docs and bakery too'].flatMap((does) => ['garden', 'nobody'].map((some) => [`${ask.replace('DO', does)}.`, some, `${does.charAt(0).toUpperCase()}${does.slice(1)}.`] as const))))('whom it goes to as well is not asked to do it: "%s", told %s', async (heard, some, does) => {
    tells = some === 'nobody' ? [] : [['garden', does]]
    expect(await told(heard)).toEqual([`garden: ${does}`])
  })
  it.each(['Garden, check the plan and bakery too.', 'Garden, check what to print and bakery too.'])('but behind anything else it is told too, with no comma: "%s"', async (heard) => {
    const its = heard.replace(/^Garden, (.*) and bakery too\.$/u, (_, one: string) => `${one.charAt(0).toUpperCase()}${one.slice(1)}.`)
    tells = [['garden', its]]
    expect(await told(heard)).toEqual([`bakery: ${its}`, `garden: ${its}`])
  })
  it('one more thing, and nobody told: all of it is asked for the one that is called', async () => {
    tells = []
    const said = await say('Garden, print the map and the docs too.')
    await say('Yes.')
    expect([said, went()]).toEqual(['Should I ask garden to print the map and the docs too?', ['garden: Print the map and the docs too.']])
  })
  it('"Bakery too" may be one more to be written to: it gets nothing unasked', async () => {
    tells = [['garden', 'Email the plan to Dana.']]
    const said = await say('Garden, email the plan to Dana, and bakery too.')
    expect([said, went(), /bakery[^?]*\?$/u.test(said)]).toEqual([said, ['garden: Email the plan to Dana.'], true])
  })
  it('taken back in that breath, nobody is asked about', async () => {
    tells = []
    expect(await say('Tell garden to print the map, and bakery too. Cancel that.')).not.toMatch(/bakery to print/u)
  })
  it.each(['Garden, send the map to bakery too.', 'Tell garden to send the map to Dana, and to bakery too.', 'Garden, print the map, and do the same for bakery.', 'Garden, start when bakery does too.'])('but what the one that is called is to do with the other is its own: "%s"', async (heard) => {
    const its = heard.replace(/^(?:Tell garden to|Garden,) (.)/u, (_, one: string) => one.toUpperCase())
    for (const to of ['bakery', 'garden']) {
      tells = [[to, to === 'garden' ? its : 'Send the map.']]; devices.sends.length = 0; clock += 3_600_000
      await say(heard)
      expect(went()).toEqual([`garden: ${its}`])
    }
  })
  it('nor is it told to the third, where the one that is called asks the other', async () => {
    tells = [['garden', 'Ask bakery for the list, and harbor too.']]
    await say('Tell garden to ask bakery for the list, and harbor too.')
    expect(went()).toEqual(['garden: Ask bakery for the list, and harbor too.'])
  })
  it('but not where it is for the one that is called to tell it, later', async () => {
    tells = [['garden', 'When you are done, tell bakery to do the same.']]
    await say('Garden, when you are done, tell bakery to do the same.')
    expect(went()).toEqual(['garden: When you are done, tell bakery to do the same.'])
  })
})

// Bakery was offered "start" without the "when", and told it at once where the model did so: it began too early (2027-01-02).
describe('all that is said to the one that is called is for that one, whoever else is named in it', () => {
  const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
  const ALL: Array<[heard: string, whole: string, bakery: string]> = [
    ['Garden, when you are done, tell bakery to start.', 'When you are done, tell bakery to start.', 'Start.'], ['Hey garden, when you are done, tell bakery to start.', 'When you are done, tell bakery to start.', 'Start.'], ['Tell garden, when it is done, tell bakery to start.', 'When it is done, tell bakery to start.', 'Start.'],
    ['Garden, after lunch, tell bakery to bake the muffins.', 'After lunch, tell bakery to bake the muffins.', 'Bake the muffins.'], ['Garden, if it rains, tell bakery to close the window.', 'If it rains, tell bakery to close the window.', 'Close the window.'],
    ['Garden, ask bakery for the list and print it.', 'Ask bakery for the list and print it.', 'Give me the list.'], ['Garden, get the list from bakery and print it.', 'Get the list from bakery and print it.', 'Print the list.'], ['Garden, ask bakery how many muffins are left, and print the number.', 'Ask bakery how many muffins are left, and print the number.', 'How many muffins are left?'],
  ]
  it.each(ALL)('the model tells nobody, and it is offered to that one, whole: "%s"', async (heard, whole) => {
    const said = [await say(heard), await say('Yes.')]
    expect([said, /^Nothing went to garden yet\. Should I tell garden\b/u.test(said[0]!), sent()]).toEqual([said, true, [`garden: ${whole}`]])
  })
  it.each(ALL.flatMap(([heard, whole, bakery]) => ([['the other alone', [['bakery', bakery]]], ['both of them', [['bakery', bakery], ['garden', whole]]], ['both the same', [['garden,bakery', bakery]]], ['that one', [['garden', whole]]]] as Array<[string, Tell[]]>).map(([how, told]) => [heard, how, told, whole] as const)))('"%s", and the model tells %s', async (heard, _, told, whole) => {
    tells = told
    await say(heard)
    expect(sent()).toEqual([`garden: ${whole}`])
  })
  it.each([
    ['Ask garden to send the docs to Dana.', 'Send the docs to Dana.', [['garden', 'Send the docs to Dana.'], ['docs', 'Dana.']]], ['Tell garden to ask bakery for the list and print it.', 'Ask bakery for the list and print it.', [['bakery', 'Give me the list.']]],
    ['Can you tell garden to ask bakery for the list and print it?', 'Ask bakery for the list and print it.', [['garden', 'Print the list.']]], ['Tell garden to start when bakery is done.', 'Start when bakery is done.', [['bakery', 'Start.']]],
  ] as Array<[string, string, Tell[]]>)('nor does it need a comma behind the name, and "the docs" is a thing: "%s"', async (heard, whole, some) => {
    tells = [['garden', whole]]
    expect([await say(heard), sent()]).toEqual([expect.not.stringContaining('?'), [`garden: ${whole}`]])
    tells = some; devices.sends.length = 0; clock += 3_600_000
    await say(heard)
    expect(sent()).toEqual([`garden: ${whole}`])
    tells = []; devices.sends.length = 0; clock += 3_600_000
    expect([await say(heard), await say('Yes.'), sent()]).toEqual([expect.stringMatching(/^Nothing went to garden yet\. Should I tell garden to /u), expect.any(String), [`garden: ${whole}`]])
  })
  it('and a thing in the part of one is none of those that get their own', async () => {
    tells = [['garden', 'Send the docs to Dana.']]
    await say('Tell garden to send the docs to Dana and bakery to bake the muffins.')
    expect(sent().sort()).toEqual(['bakery: Bake the muffins.', 'garden: Send the docs to Dana.'])
  })
  it.each(['Tell garden to water the roses.', 'Garden, water the roses.', 'Tell garden to ask bakery for the list and print it.', 'Garden, ask bakery for the list and print it.'].flatMap((order) => ['How is harbor doing?', 'Cancel the harbor one.', 'Harbor, sweep the pier.'].flatMap((behind) => (['in the same breath', 'in the next one'] as const).map((when) => [order, behind, when] as const))))('and no more than that: "%s" "%s" %s', async (order, behind, when) => {
    const its = order.replace(/^(?:Tell garden to|Garden,) (.)/u, (_, one: string) => one.toUpperCase()), isOrdered = behind.startsWith('Harbor'), SWEEP: Tell = ['harbor', 'Sweep the pier.']
    tells = [['garden', its], ...(isOrdered && when === 'in the same breath' ? [SWEEP] : [])]
    if (when === 'in the same breath') await say(`${order} ${behind}`)
    else { await say(order); tells = isOrdered ? [SWEEP] : []; await say(behind) }
    expect(sent().sort()).toEqual([`garden: ${its}`, ...(isOrdered ? ['harbor: Sweep the pier.'] : [])])
  })
  it('a part of it that waits as they said may go to the other', async () => {
    tells = [['bakery', 'When Garden is done, start.']]
    await say('Garden, when you are done, tell bakery to start.')
    expect(sent()).toEqual(['bakery: When Garden is done, start.'])
  })
  it('what cannot be taken back is read back with its time', async () => {
    tells = [['bakery', 'Publish the menu.']]
    expect([await say('Garden, after lunch, tell bakery to publish the menu.'), sent()]).toEqual(['Should I ask garden: after lunch, tell bakery to publish the menu?', []])
  })
})

// "Should I ask garden to delete the old lists, and bakery to delete know?" (2027-01-02).
describe('whom the one is to let know, and what "it" is that somebody is asked about', () => {
  const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`).sort()
  it.each([['and let bakery know', 'Delete the old lists', 'delete'], ['and then let bakery know', 'Print the map', ''], ['and tell bakery about it', 'Print the map', ''], ['and let bakery know about it', 'Water the plants', '']].flatMap(([ends, does, asks]) => ['Tell garden to ', 'Garden, '].flatMap((calls) => ['all', 'without it', 'both', 'nobody'].map((how) => [`${calls}${does!.toLowerCase()} ${ends}.`, how, does!, ends!, asks !== ''] as const))))('"%s", and the model tells %s', async (heard, how, does, ends, isAsked) => {
    tells = how === 'all' ? [['garden', `${does} ${ends}.`]] : how === 'nobody' ? [] : [['garden', `${does}.`], ...(how === 'both' ? [['bakery', 'Garden does it.'] as Tell] : [])]
    const said = await say(heard)
    expect([said, said.endsWith('?')]).toEqual([said, isAsked || how === 'nobody'])
    if (said.endsWith('?')) await say('Yes.')
    expect(sent()).toEqual([`garden: ${does} ${ends}.`])
  })
  it.each([['Tell garden to print the map and ask bakery how long it takes.', 'How long it takes to print the map.'], ['Garden, print the map. Bakery, how long will it take?', 'How long will it take to print the map?']])('"%s"', async (heard, asks) => {
    tells = [['garden', 'Print the map.'], ['bakery', asks.replace(' to print the map', '')]]
    await say(heard)
    expect(sent()).toEqual([`bakery: ${asks}`, 'garden: Print the map.'])
    tells = [['garden', 'Print the map.']]; devices.sends.length = 0; clock += 3_600_000
    const said = await say(heard)
    if (said.endsWith('?')) await say('Yes.')
    expect(sent()).toEqual([`bakery: ${asks}`, 'garden: Print the map.'])
  })
  it('where its message does not say it, what it reads of their words does', async () => {
    tells = [['garden', 'Delete the old lists.'], ['bakery', 'How long does it take?']]
    const said = [await say('Tell garden to delete the old lists and ask bakery how long it takes.')]
    for (let n = 0; n < 2 && said.at(-1)!.endsWith('?'); n++) said.push(await say('Yes.'))
    const its = devices.sends.filter((one) => reader.agent(one.agentId)!.name === 'bakery').map((one) => one.text)
    expect([said, its]).toEqual([said, [expect.stringContaining('how long it takes [to delete the old lists]')]])
  })
  it('with nothing before it, it stays as they said it', async () => {
    tells = [['bakery', 'How long does it take?']]
    await say('Ask bakery how long it takes.')
    expect(sent()).toEqual(['bakery: How long does it take?'])
  })
})

// Bakery had its question, and they were asked whether it should be asked: with their yes it got it twice (2027-01-02).
describe('what one was asked beside an order to another is not offered again', () => {
  const HEARD = 'Garden, print the map. Bakery, is the menu ready?', BOTH: Tell[] = [['garden', 'Print the map.'], ['bakery', 'Is the menu ready?']]
  const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`).sort()
  it.each([[false, 'first', ''], [true, 'first', ''], [false, 'last', ''], [true, 'last', ''], [false, 'first', 'I have not seen that. Shall I ask Bakery?'], [false, 'first', 'Shall I ask Bakery if the menu is ready?']] as const)('each told alone: %s, Garden %s, and the model writes "%s"', async (apart, garden, text) => {
    isApart = apart; tells = garden === 'first' ? [...BOTH] : [...BOTH].reverse(); writes = text
    const said = await say(HEARD)
    expect([said, said.includes('?'), /not seen/u.test(said), sent()]).toEqual([said, false, false, ['bakery: Is the menu ready?', 'garden: Print the map.']])
  })
  it('what it knows of it is still said', async () => {
    tells = [...BOTH]; writes = 'Bakery had the menu on its list this morning. Shall I ask Bakery?'
    const said = await say(HEARD)
    expect([said, said.includes('?'), said.includes('this morning'), sent().length]).toEqual([said, false, true, 2])
  })
  it('asked in other words it was asked too', async () => {
    tells = [BOTH[0]!, ['bakery', 'Have you finished the menu?']]
    const said = await say(HEARD)
    expect([said, said.includes('?'), sent()]).toEqual([said, false, ['bakery: Have you finished the menu?', 'garden: Print the map.']])
  })
  it('and where it got nothing, they are still asked, and it gets it once', async () => {
    tells = [BOTH[0]!]
    const said = await say(HEARD)
    expect([said, said.endsWith('?')]).toEqual([said, true])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^bakery: .*is the menu ready\?$/iu), 'garden: Print the map.'])
  })
})

// Garden had got the timer, with its quote of all that was said, and nobody heard what became of it (2027-01-02).
describe('a clock that they want beside an order is no agent\'s', () => {
  const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text}`), CLOCK = /timer|alarm|remind|wake|báo thức|nhắc/iu, NONE = /can't set reminders yet|chưa đặt được lời nhắc/u
  const SAID: Array<[heard: string, order: string]> = [
    ['Garden, water the plants. Set a timer for ten minutes.', 'Water the plants.'], ['Garden, water the plants and set a timer for ten minutes.', 'Water the plants.'], ['Tell garden to water the plants, and start a ten minute timer.', 'Water the plants.'], ['Tell garden to water the plants. Set an alarm for six.', 'Water the plants.'],
    ['Tell garden to water the plants, and remind me to call Anna.', 'Water the plants.'], ['Garden, water the plants, and wake me at six.', 'Water the plants.'], ['Set a timer for ten minutes, and tell garden to water the plants.', 'Water the plants.'], ['Garden, water the plants. Oh, and remind me in ten minutes.', 'Water the plants.'],
    ['Garden, water the plants, set a timer for ten minutes, and count the chairs.', 'Water the plants, and count the chairs.'], ['Bảo garden tưới cây, và đặt báo thức lúc sáu giờ.', 'Tưới cây.'], ['Bảo garden tưới cây, rồi nhắc anh gọi Anna.', 'Tưới cây.'],
  ]
  it.each(SAID.flatMap(([heard, order]) => (heard.startsWith('Set') ? ['its own'] : ['its own', 'all', 'nothing']).map((how) => [heard, how, order] as const)))('"%s", with %s told by the model', async (heard, how, order) => {
    tells = how === 'nothing' ? [] : [['garden', how === 'all' ? heard.replace(/^(?:Garden, |Tell garden to |Bảo garden )/u, '').replace(/^\p{Ll}/u, (one) => one.toUpperCase()) : order]]
    const said = [await say(heard)]
    tells = []
    if (said[0]!.endsWith('?')) said.push(await say(heard.startsWith('Bảo') ? 'Ừ.' : 'Yes.'))
    expect([said, sent().length, sent().some((one) => CLOCK.test(one)), sent().every((one) => words(one.split('\n')[0]!) === words(`garden: ${order}`)), said.filter((one) => NONE.test(one)).length]).toEqual([said, 1, false, true, 1])
  })
  it.each(['Garden, set a timer for ten minutes.', 'Hey garden, please set a timer for ten minutes.', 'Tell garden to set a timer for ten minutes.', 'Garden, draw the quiz and set a timer for a minute on the page.', 'Garden, print the map and remind me when it is done.', 'Garden, water the plants and remind Dana.'])('but what they have that one do is its own: "%s"', async (heard) => {
    tells = [['garden', heard.replace(/^(?:hey )?garden, (?:please )?|^tell garden to /iu, '').replace(/^\p{Ll}/u, (one) => one.toUpperCase())]]
    const said = await say(heard)
    expect([said, sent().length, sent().every((one) => CLOCK.test(one.split('\n')[0]!)), NONE.test(said)]).toEqual([said, 1, true, false])
  })
  it.each(['', "I can't set reminders yet.", 'I have no timer yet.', "I'll remind you."])('that there is none is said once, whatever the model writes: "%s"', async (text) => {
    tells = [['garden', 'Water the plants.']]; writes = text
    expect(await say('Tell garden to water the plants, and remind me to call Anna.')).toBe("Told garden: water the plants. I can't set reminders yet.")
  })
})
describe('a word that holds it back, behind an order, is for Chief and never in the message', () => {
  const CLOCK = 'Add a clock to the list.'
  it.each(['Stop.', 'Wait.', 'No.', 'Hold on.', 'Hang on.', 'Wait, stop.', 'No, stop.', 'Stop it.', 'Stop that.', 'Cancel.', 'Not yet.', 'Okay, stop.', 'Stop, please.', 'Khoan.'].flatMap((end) => [[end, `${CLOCK} ${end}`], [end, CLOCK]]))('"%s", told "%s": it is asked first, and goes without that', async (end, message) => {
    tells = [['garden', message!]]
    const said = await say(`Tell Garden to add a clock to the list. ${end}`), before = went(), then = await say('Yes.')
    expect([said, before, then, went()]).toEqual(['Should I still ask garden to add a clock to the list?', [], 'Told garden: add a clock to the list.', [`garden: ${CLOCK}`]])
  })
  it('a no to that sends nothing', async () => {
    tells = [['garden', `${CLOCK} Stop.`]]
    await say('Tell Garden to add a clock to the list. Stop.'); await say('No.')
    expect(went()).toEqual([])
  })
  it.each([['Garden, add a clock to the list. Stop.', `${CLOCK} Stop.`], ['Tell Garden to add a clock to the list, stop.', 'Add a clock to the list, stop.'], ['Bảo garden thêm cái đồng hồ vào danh sách. Khoan.', 'Thêm cái đồng hồ vào danh sách. Khoan.'], ['Bảo garden thêm cái đồng hồ vào danh sách. Dừng lại.', 'Thêm cái đồng hồ vào danh sách. Dừng lại.']])('however the order is said: "%s"', async (heard, message) => {
    tells = [['garden', message]]
    expect([await say(heard), went()]).toEqual([expect.stringMatching(/^(?:Should I still ask garden to add a clock to the list|Vẫn bảo garden thêm cái đồng hồ vào danh sách, đúng không)\?$/u), []])
  })
  it('nor in one that cannot be taken back', async () => {
    tells = [['garden', 'Delete the old list. Stop.']]
    const said = await say('Tell Garden to delete the old list. Stop.')
    await say('Yes.')
    expect([said, went()]).toEqual(['Should I still ask garden to delete the old list?', ['garden: Delete the old list.']])
  })
  it('where the model tells the agent to stop instead, it is the order that is asked', async () => {
    tells = [['garden', 'Stop.']]
    expect([await say('Tell Garden to add a clock to the list. Stop.'), went()]).toEqual(['Should I still ask garden to add a clock to the list?', []])
  })
  it('where the model calls nothing, nothing goes', async () => {
    writes = 'Okay, stopped.'
    await say('Tell Garden to add a clock to the list. Stop.')
    expect(went()).toEqual([])
  })
  it('a part that the model left out is in the question too', async () => {
    tells = [['garden', CLOCK]]
    expect([await say('Tell Garden to add a clock to the list. Count the chairs. Stop.'), went()]).toEqual([expect.stringMatching(/^Should I still ask garden to add a clock to the list.*count the chairs\?$/iu), []])
  })
  it('also one that cannot be taken back', async () => {
    tells = [['garden', CLOCK]]
    expect([await say('Tell Garden to add a clock to the list and delete the old lists. Stop.'), went()]).toEqual([expect.stringMatching(/^Should I still ask garden to add a clock to the list.*delete the old lists\?$/iu), []])
  })
  it('of two orders neither goes before its yes', async () => {
    tells = [['garden', CLOCK], ['bakery', 'Bake the muffins. Stop.']]
    const said = [await say('Tell Garden to add a clock to the list and Bakery to bake the muffins. Stop.')], before = went()
    said.push(await say('Yes.')); said.push(await say('Yes.'))
    expect([before, went()]).toEqual([[], ['bakery: Bake the muffins.', `garden: ${CLOCK}`]])
  })
  it.each<[string, Tell, string]>([
    ['Tell Garden to add a clock to the list. Stop when it is full.', ['garden', `${CLOCK} Stop when it is full.`], `garden: ${CLOCK} Stop when it is full.`], ['Tell Garden to add a clock to the list, then stop.', ['garden', 'Add a clock to the list, then stop.'], 'garden: Add a clock to the list, then stop.'],
    ['Tell Garden to water the plants. If it rains, stop.', ['garden', 'Water the plants. If it rains, stop.'], 'garden: Water the plants. If it rains, stop.'],
    ['Tell Garden to stop.', ['garden', 'Stop.'], 'garden: Please stop what you are doing.'], ['Garden, stop.', ['garden', 'Stop.'], 'garden: Please stop what you are doing.'], ['Garden, wait.', ['garden', 'Wait.'], 'garden: Wait.'],
  ])('what is for the agent goes as ever: "%s"', async (heard, tell, goes) => {
    tells = [tell]
    await say(heard)
    expect(went()).toEqual([goes])
  })
})
describe('what is no wish of theirs for Chief is asked, whatever the model takes it for', () => {
  it.each(['Turn off the lights.', 'Turn down the heating.', 'Turn down the music.', 'Close the door.'])('"%s"', async (behind) => {
    tells = [['bakery', 'Add a plum muffin to the menu.']]
    expect(await say(`Tell bakery to add a plum muffin to the menu. ${behind}`)).toBe(`Told bakery: add a plum muffin to the menu. Should I ask bakery to ${behind[0]!.toLowerCase()}${behind.slice(1, -1)}?`)
  })
})
