/** The checks of an order are asked while nobody knows yet whether that was all they said. Nothing goes by them, and they count for that very order alone. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import type { Going } from './effect.js'
import type { Fit, Written } from './fits.js'
import type { LeftOver } from './needed.js'
import { openNotes } from './notes.js'
import type { Settled } from './settled.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { openTools, type ToolServer } from './tools.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, tools: ToolServer, turn: Turn
let weighed: Written[], open: string[], fits: (written: Written) => Promise<Fit | undefined>, isOpen: () => Promise<boolean>
let wants: string[], settles: () => Promise<Settled>
let asked: string[], left: string[], lasts: (going: Going) => Promise<boolean | undefined>, needs: (over: LeftOver) => Promise<number>, readBack: string[]

beforeEach(async () => {
  const book = new Book(folder()), log = (): void => {}
  reader = new FakeReader(); devices = new FakeDevices(); asked = []; left = []; readBack = []
  lasts = async () => false; needs = async () => -9; weighed = []; open = []; fits = async () => 'so'; isOpen = async () => false; wants = []; settles = async () => 'send'
  for (const name of ['Site', 'Docs']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log })
  delivery = openDelivery({ reader, decisions, devices, lasts: (going) => { asked.push(going.chosen); return lasts(going) }, needs: (over) => { left.push(over.left); return needs(over) }, fits: (written) => { weighed.push(written); return fits(written) }, settles: ({ message }) => { wants.push(message!); return settles() }, isOpen: ({ to }) => { open.push(to); return isOpen() } })
  tools = await openTools({ reader, decisions, notes: await openNotes({ book, log }), talk: { delivery, turn: () => turn }, log, now: () => Date.now() })
})
afterEach(async () => { decisions.stop(); await tools.close() })

const order = (agent: string, message: string, words: string) => ({ agents: [agent], message, words })
const call = async (input: ReturnType<typeof order>): Promise<boolean> => {
  const { url, token } = tools.access('talk')
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'tell', arguments: input } }) })
  return ((await response.json()) as { result: { isError?: boolean } }).result.isError !== true
}
/** They pause behind [heard], and the model has called [all]. The answer says whether that was all they said. */
const paused = (heard: string, all: Array<ReturnType<typeof order>>): ((isAll: boolean) => void) => {
  let tell!: (isAll: boolean) => void
  turn = {
    heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '', mayAct: new Promise((done) => { tell = done }),
    calls: { all: all.map((input) => ({ name: 'tell', input })), whole: Promise.resolve(), begun: 0 }, onSecond: ({ words }) => { readBack.push(words) },
  }
  return tell
}
const until = (is: () => boolean): Promise<void> => expect.poll(is, { timeout: 2_000, interval: 5 }).toBe(true).then(() => {})
const went = (): string[] => devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text}`)
const HEARD = 'Tell Site to use euros. Nina, could you pass that cup?', EUROS = order('Site', 'Use euros.', 'Tell Site to use euros.'), // Without "Tell Site to": the judge took an agent called Bakery for a shop outside (2027-01-01).
  WHOLE = 'Use euros. ("Use euros. Nina, could you pass that cup?")'

it('asks both as the model calls the order, sends nothing by them, and asks neither again once that was all', async () => {
  const over = paused(HEARD, [EUROS]), going = call(EUROS)
  await until(() => asked.length === 1 && left.length === 1)
  expect(went()).toEqual([])
  over(true)
  expect(await going).toBe(true)
  expect([asked, left]).toEqual([[WHOLE], ['Nina, could you pass that cup?']])
  expect(went()).toEqual(['Site: Use euros.\n\nWhat I said aloud to Chief: "Tell Site to use euros."'])
})

it('asks as early whether it is what they want, and whether it is open whom they mean: each once, and it goes or not by that', async () => {
  for (const [says, isWhich, goes] of [['so', false, true], ['against', false, false], ['so', true, false]] as const) {
    fits = async () => says; isOpen = async () => isWhich; weighed = []; open = []; devices.sends.length = 0
    const heard = `Tell Site to use ${says} ${isWhich} euros.`, its = order('Site', `Use ${says} ${isWhich} euros.`, heard), over = paused(heard, [its]), going = call(its)
    await until(() => weighed.length === 1 && open.length === 1)
    expect([weighed, open, went()]).toEqual([[{ past: [], said: heard, to: 'Site', message: its.message }], ['Site'], []])
    over(true)
    expect([await going, went().length, weighed.length, open.length]).toEqual([goes, goes ? 1 : 0, 1, 1])
  }
})

// It was asked only once their microphone was shut, and was half of what an order took from there (2026-12-31).
it('asks as early whether they want it sent now: once, and it goes or not by that', async () => {
  for (const [says, goes] of [['send', true], ['hold', false], ['later', false], ['unsure', false]] as const) {
    settles = async () => says; wants = []; devices.sends.length = 0
    const heard = `Tell Site to use ${says} euros.`, its = order('Site', `Use ${says} euros.`, heard), over = paused(heard, [its]), going = call(its)
    await until(() => wants.length === 1)
    expect(went()).toEqual([])
    over(true)
    expect([await going, went().length, wants]).toEqual([goes, goes ? 1 : 0, [its.message]])
  }
})

// The recognizer closes a sentence as it is over: with that each of them was asked anew, behind the shut microphone (2026-12-31).
it('counts all the same where the last of their words brings a full stop, and not where it makes it a question or breaks off', async () => {
  for (const [mark, coin, times] of [['.', 'euros', 1], ['!', 'francs', 1], ['?', 'crowns', 2], ['...', 'pounds', 2], ['…', 'cents', 2]] as const) {
    weighed = []; wants = []; asked = []; devices.sends.length = 0
    const heard = `Tell Site to use ${coin}`, its = order('Site', `Use ${coin}.`, heard), over = paused(heard, [its]), going = call(its)
    await until(() => weighed.length === 1 && wants.length === 1 && asked.length === 1)
    turn.heard = `${heard}${mark}`
    over(true)
    expect([mark, await going, went().length, weighed.length, wants.length, asked.length]).toEqual([mark, true, 1, times, times, times])
  }
})
it('what is not what they want is not held up by whom it is for', async () => {
  fits = async () => 'against'; isOpen = () => new Promise(() => {})
  const over = paused(HEARD, [EUROS]), going = call(EUROS)
  await until(() => open.length === 1)
  over(true)
  expect([await going, went()]).toEqual([false, []])
})

it('counts for that very question alone, and is read back where nobody could say in time: they wait no longer for it', async () => {
  // Chief said something meanwhile.
  const over = paused(HEARD, [EUROS]), going = call(EUROS)
  await until(() => weighed.length === 1)
  turn.before = 'Site is done with the draft.'
  over(true)
  expect([await going, weighed.map(({ past }) => past.length)]).toEqual([true, [0, 1]])
  for (const fails of [async () => undefined, async () => { throw new Error('gone') }]) {
    weighed = []; fits = fails; devices.sends.length = 0
    const again = paused(HEARD, [EUROS]), goes = call(EUROS)
    await until(() => weighed.length === 1)
    fits = async () => 'so'; readBack.length = 0
    again(true)
    expect([await goes, weighed.length, went().length, readBack]).toEqual([false, 1, 0, ['Use euros.']])
  }
})

it('sends nothing where they went on, and asks anew of the same words said again', async () => {
  const over = paused(HEARD, [EUROS]), going = call(EUROS)
  await until(() => asked.length === 1)
  over(false)
  expect([await going, went()]).toEqual([false, []])
  lasts = async () => true
  paused(HEARD, [EUROS])(true)
  expect([await call(EUROS), went(), asked.length, readBack]).toEqual([false, [], 2, ['Use euros.']])
})

it.each([['has none', async () => undefined], ['fails', async () => { throw new Error('gone') }]])('an early answer that %s is no "it can be taken back": it is asked again, and then goes or is read back by that', async (_, none) => {
  for (const says of [false, true, undefined]) {
    asked = []; devices.sends.length = 0; readBack = []
    const heard = `Tell Site to use ${says} euros.`, its = order('Site', `Use ${says} euros.`, heard)
    lasts = none
    const over = paused(heard, [its]), going = call(its)
    await until(() => asked.length === 1)
    lasts = async () => says
    over(true)
    expect([await going, asked.length, went().length, readBack.length]).toEqual([says === false, 2, says === false ? 1 : 0, says === false ? 0 : 1])
  }
})

it('waits for an early answer that is still to come, and reads back what it says cannot be taken back', async () => {
  let tell!: (is: boolean) => void
  lasts = () => new Promise((done) => { tell = done })
  const over = paused(HEARD, [EUROS]), going = call(EUROS)
  await until(() => asked.length === 1)
  over(true)
  await new Promise((done) => setTimeout(done, 20))
  expect(went()).toEqual([])
  tell(true)
  expect([await going, went(), asked.length, readBack]).toEqual([false, [], 1, ['Use euros.']])
})

it('counts for no other agent, message or words, and once', async () => {
  for (const [n, other] of [{ agents: ['Docs'] }, { message: 'Use pounds.' }, { words: 'Docs to use euros or pounds' }].entries()) {
    const heard = `Tell Site and Docs to use euros or pounds ${n}`, its = { agents: ['Site'], message: `Use euros ${n}.`, words: heard }
    asked = []; lasts = async () => false
    paused(heard, [])(true)
    delivery.ahead(turn, its)
    await until(() => asked.length === 1)
    lasts = async () => true
    expect([(await delivery.tell(turn, { ...its, ...other })).ok, went(), asked.length]).toEqual([false, [], 2])
  }
  const heard = 'Tell Site to use euros', its = order('Site', 'Use euros.', heard)
  asked = []; lasts = async () => undefined
  paused(heard, [])(true)
  delivery.ahead(turn, its)
  await delivery.tell(turn, its)
  expect(asked).toHaveLength(2)
  // The model calls it once more.
  turn.putTo = undefined
  await delivery.tell(turn, its)
  expect(asked).toHaveLength(3)
})

it('where the agent\'s need of the rest was not told in time it is asked again', async () => {
  needs = async () => { throw new Error('late') }
  const over = paused(HEARD, [EUROS]), going = call(EUROS)
  await until(() => left.length === 1)
  needs = async () => -9
  over(true)
  expect([await going, left.length, went()]).toEqual([true, 2, ['Site: Use euros.\n\nWhat I said aloud to Chief: "Tell Site to use euros."']])
})

it('asks of every order in one breath as they are written, and each goes by its own answer', async () => {
  const heard = 'Tell Site to use euros, and tell Docs to clear the shelf', all = [order('Site', 'Use euros.', 'Tell Site to use euros'), order('Docs', 'Clear the shelf.', 'tell Docs to clear the shelf')]
  lasts = async ({ chosen }) => chosen.startsWith('Clear')
  const over = paused(heard, all), going = call(all[0]!)
  await until(() => asked.length === 2)
  over(true)
  expect([await going, await call(all[1]!)]).toEqual([true, false])
  expect([went().map((one) => one.split('\n')[0]), readBack, asked.length]).toEqual([['Site: Use euros.'], ['Clear the shelf.'], 2])
})

it('one order for two, in a call for each, is asked of once and goes to both', async () => {
  const heard = 'Tell Site and Docs to use euros', all = ['Site', 'Docs'].map((name) => order(name, 'Use euros.', heard)), over = paused(heard, all), going = call(all[0]!)
  await until(() => asked.length === 1)
  over(true)
  expect([await going, await call(all[1]!), went().map((one) => one.split('\n')[0]), asked.length]).toEqual([true, true, ['Site: Use euros.', 'Docs: Use euros.'], 1])
})

it('sends nothing by itself, whatever they answer, and asks nothing of what is no order of theirs', async () => {
  for (const says of [false, true, undefined]) {
    lasts = async () => says
    paused(HEARD, [])(true)
    delivery.ahead(turn, EUROS)
    const { says: early, shown } = turn.checks!.values().next().value!
    await Promise.all([early, shown])
    expect([went(), turn.sent, readBack]).toEqual([[], [], []])
  }
  asked = []
  for (const its of [order('Nobody', 'Use euros.', EUROS.words), order('Site', 'Use euros.', 'delete the shop'), order('everyone', 'Use euros.', EUROS.words), order('Site', ' ', EUROS.words)]) delivery.ahead(turn, its)
  expect(asked).toEqual([])
})

it('asks ahead of four orders in one breath, and of no more', async () => {
  const names = ['Porch', 'Attic', 'Shelf', 'Cellar', 'Garden', 'Stairs']
  for (const name of names) reader.add(name)
  const heard = names.map((name) => `tell ${name} to paint door ${name}`).join(', '), all = names.map((name) => order(name, `Paint door ${name}.`, `tell ${name} to paint door ${name}`)), over = paused(heard, all), going = call(all[0]!)
  await until(() => asked.length === 4)
  await new Promise((done) => setTimeout(done, 20))
  over(true)
  expect([await going, asked.length, went().length]).toEqual([true, 4, 1])
})

it('what another agent is to delete makes nothing of this order', async () => {
  const both = 'Tell Site to use euros, and tell Docs to delete the old photos.', named: Array<boolean | undefined> = []
  lasts = async (going) => { named.push(going.isNamed); return going.isNamed === true }
  paused(both, [EUROS])(true)
  expect([await call(EUROS), named, went().length]).toEqual([true, [undefined], 1])
})

it('nor what another agent is to turn off, with no word of a grave kind in it', async () => {
  const both = 'Tell Docs to turn off the nightly backup and tell Site to use euros.', chosen: string[] = []
  lasts = async (going) => { chosen.push(going.chosen); return /turn off/.test(going.chosen) }
  paused(both, [EUROS])(true)
  expect([await call(EUROS), went().length]).toEqual([true, 1])
  expect(chosen.join()).not.toMatch(/backup/)
})

it('knows what they named where the order says it in other words', async () => {
  let isNamed: boolean | undefined
  lasts = async (going) => { isNamed = going.isNamed; return isNamed === true }
  const OUT = order('Site', 'Take the drafts out at six.', 'Tell Site to delete the drafts at six.')
  paused(OUT.words, [OUT])(true)
  expect([await call(OUT), isNamed, went()]).toEqual([false, true, []])
})

it('asks ahead of an order with a grave word too, once, and goes or is read back by that', async () => {
  const named: Array<boolean | undefined> = []
  for (const [what, isGrave] of [['the sentence you just put in your draft', false], ['all the old photos', true]] as const) {
    const DELETE = order('Site', `Delete ${what}.`, `Tell Site to delete ${what}.`)
    asked = []; lasts = async (going) => { named.push(going.isNamed); return isGrave }
    const over = paused(DELETE.words, [DELETE]), going = call(DELETE)
    await until(() => asked.length === 1)
    expect(went()).toHaveLength(isGrave ? 1 : 0)
    over(true)
    expect(await going).toBe(!isGrave)
    expect(asked).toHaveLength(1)
  }
  expect(named).toEqual([undefined, true])
  expect(went()).toHaveLength(1)
  expect(readBack).toEqual(['Delete all the old photos.'])
})
