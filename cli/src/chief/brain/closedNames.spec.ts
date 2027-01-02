/** A closed agent with the name of one that runs is "the old Kite" and "the other old Kite": these words are no part of a name where the words of all names are looked at. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { apartIn, nameWords } from './names.js'
import { nearIn } from './nearName.js'
import { openNotes } from './notes.js'
import { restOf, saidYesToWhom } from './saidWhom.js'
import { openTalk } from './talk.js'
import { coded, FakeDevices, FakeReader, folder } from './testing/fakes.js'

beforeEach(() => { vi.useFakeTimers({ now: new Date(2027, 0, 2, 15).getTime() }) })
afterEach(() => { vi.useRealTimers() })

/** So many closed ones of each name: with six there are "the third old Kite" and "number 6 of old Kite" too. */
const COUNTS = [0, 1, 6]
const withClosed = (reader: FakeReader, n: number): ChiefAgent[] => {
  for (const { name } of reader.agents()) for (let i = 0; i < n; i++) reader.add(name, { id: `closed-${name}-${i}`, state: i % 2 ? 'stopped' : 'gone' })
  return reader.agents()
}
const made = (n: number, ...names: string[]): { reader: FakeReader; agents: ChiefAgent[] } => { const reader = new FakeReader(); for (const name of names) reader.add(name); return { reader, agents: withClosed(reader, n) } }

it.each(COUNTS)('the words of the names are the same with %i closed ones of each', (n) => {
  expect([...new Set(nameWords(made(n, 'Kite', 'Trail map').agents))].sort()).toEqual(['Kite', 'Trail map'])
})
it('and hold what two that run are told apart by, and no "other" or "number 6 of" of theirs', () => {
  const reader = new FakeReader()
  reader.add('Kite', { id: 'a', machineName: 'Lantern' }); reader.add('Kite', { id: 'b', machineName: 'Anchor' })
  for (const id of ['c', 'd', 'e', 'f', 'g', 'h']) reader.add('Otter', { id, folder: '/work/otter' })
  expect(nameWords(reader.agents()).sort()).toEqual(['Kite on Anchor', 'Kite on Lantern', 'Otter'])
})

/** They answer with [last], or order it where there is an [order], Chief asks [question], and they say yes: what its agent gets, and what is said. */
const yesTo = async (n: number, last: string, question: string, { order, asks = 'Which paint for the door?', options = ['Red', 'Blue'], isAtOnce = false }: { order?: string; asks?: string; options?: string[]; /** The model has it sent at their first words already. */ isAtOnce?: boolean } = {}): Promise<{ went: string[]; said: string }> => {
  const { reader } = made(n, 'Kite', 'Shop'), devices = new FakeDevices(), pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms), kite = reader.agents()[0]!
  const book = new Book(folder()), decisions = await openDecisions({ book, reader, model: 'm', log: () => {} }), delivery = openDelivery({ reader, decisions, devices })
  const d = decisions.add({ kind: 'design', agent: kite.id, message: reader.write(kite, 'agent', asks).n, question: asks, options, facts: [], spoken: asks, pick: 0, why: 'x', yes: 0, no: 1, topic: 'Lily pond' })
  const talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, whom: async () => 6, isQuietOver: async () => true, orders: async () => true, claims: async () => [],
    session: { ask: async (text: string) => {
      const turn = talk.turn(), isYes = turn?.heard === 'Yes.'
      if (isYes || isAtOnce) await (order === undefined ? delivery.decide(turn, { decision: d.id, option: options[0]!, words: turn!.heard }) : delivery.tell(turn, { agents: [kite.id], message: order, words: turn!.heard }))
      const out = coded(`<say>${isYes ? 'Done.' : question}</say>`, text)
      return { text: out, tokens: 1, run: { out, ms: 1 } }
    } },
  } as unknown as Parameters<typeof openTalk>[0])
  const says = async (id: string, text: string): Promise<void> => { talk.line({ touch: 'talk' }); await pass(50); talk.line({ perhaps: { id, text } }); await pass(200); talk.line({ heard: { id, text } }); await pass(12_000) }
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); await pass(3_000)
  if (order === undefined) { talk.line({ touch: 'next', decision: d.id }); await pass(8_000) }
  await says('a', last); await says('b', 'Yes.')
  const its = { went: devices.sends.map(({ text }) => text.split('\n')[0]!), said: devices.clips.at(-1)!.text }
  await talk.close(); decisions.stop()
  return its
}
const LIMITS = [
  ['Red, but not the old can.', 'So red for the door?'], ['Red, but not on the other side.', 'So red for the door?'], ['Red, but not in the old shop.', 'So red for the door?'], ['Red, except the old frame.', 'Red for the door?'], ['Red, but leave the other side.', 'Red for the door?'],
  ['Red, but not the other one.', 'So red for the door?'], ['Red, just not the old one.', 'So red for the door?'], ['Red, but not the old one.', 'So red for the door, and not the old one?'], ['Red, but not the other can.', 'So red for the door, and no other can?'],
  ['Red, but not the old can.', 'So red for the door, and not the old can?'],
]
it.each(LIMITS)('"%s", "%s", "Yes.": what they held back is not lost, with no closed one and with any', async (last, question) => {
  const [none, ...some] = [await yesTo(0, last!, question!), await yesTo(1, last!, question!), await yesTo(6, last!, question!)]
  expect(none!.went).toEqual([])
  for (const one of some) expect(one).toEqual(none)
})
it.each([
  ['Have Kite print the pages, but not the other ones.', 'Shall I tell Kite to print the pages?', 'Print the pages.'], ['Maybe Kite can print the pages, just not the old ones.', 'Shall I have Kite print the pages?', 'Print the pages.'],
  ['Have Kite delete the photos, but not the old ones.', 'Shall I tell Kite to delete the photos?', 'Delete the photos.'], ['Kite should pay the bills, but not the old one.', 'Shall I tell Kite to pay the bills?', 'Pay the bills.'], ['Have Kite pay the bills, except the other one.', 'Shall I tell Kite to pay the bills?', 'Pay the bills.'],
])('"%s", "%s", "Yes.": the order does not go without it', async (last, question, order) => {
  const [none, ...some] = [await yesTo(0, last, question, { order }), await yesTo(1, last, question, { order }), await yesTo(6, last, question, { order })]
  expect(none!.went).not.toContain(order)
  for (const one of some) expect(one).toEqual(none)
})
it.each([['Have Kite print the pages, but not the old ones.', 'Shall I tell Kite to print the pages, but not the old ones?'], ['Have Kite print the pages, but keep the other ones.', 'So Kite prints the pages, and keeps the other ones?']])('"%s", "%s", "Yes.", and the model leaves it out: it does not go so', async (last, question) => {
  const [none, ...some] = [await yesTo(0, last, question, { order: 'Print the pages.' }), await yesTo(1, last, question, { order: 'Print the pages.' }), await yesTo(6, last, question, { order: 'Print the pages.' })]
  expect(none!.went).not.toContain('Print the pages.')
  for (const one of some) expect(one).toEqual(none)
})
const DELETES = { asks: 'Delete the 9 photo folders?', options: ['Delete them', 'Keep them'] }, PAYS = { asks: 'Pay the 3 bills for the boat?', options: ['Pay them', 'Leave them'] }
it.each([DELETES, PAYS].flatMap((its) => ['Yes, but not the old one.', 'Yes, but not the other one.', 'Yes, except the old ones.', 'Sure, just not the third one.', 'Not the old one.'].flatMap((last) => [[its.asks, last, its, false], [its.asks, last, its, true]] as const)))('"%s", "%s": it is not deleted or paid without that', async (_, last, its, isAtOnce) => {
  for (const n of COUNTS) for (const question of [`So ${its.options[0]!.toLowerCase()}?`, its.asks]) {
    const { went } = await yesTo(n, last, question, { ...its, isAtOnce })
    // Where it goes, it has their own words for what is left out.
    for (const one of went) expect(one, `${n} closed`).toMatch(/old|other|third/u)
  }
})
it.each([['Red, I think.', 'So red for the door?'], ['Hmm, maybe the red.', 'So red for the door?']])('"%s", "%s", "Yes.": it goes', async (last, question) => {
  for (const n of COUNTS) expect((await yesTo(n, last, question)).went, `${n}`).toEqual(['Red'])
})

it('"old" and "other" are words of a name where somebody is called by them, and nowhere else', () => {
  const { reader } = made(1, 'Kite', 'Garden')
  reader.add('web', { id: 'a', machineName: 'Mac 1' }); for (const id of ['b', 'c']) reader.add('web', { id, machineName: 'Mac 3' })
  for (const [text, ...its] of [
    ['Not the old Kite, the new one.', 'old'], ['Not that old Kite, the new one.', 'old'], ['You mean Shop and the old Kite?', 'old'], ['Not the other web, the one on Mac 1.', 'other'], ['The other web should stop.', 'other'],
    ['Not the old can.'], ['The other web page.'], ['Not the old garden photos.'], ['The old kites.'], ['The other one.'],
    ['Not the old Kite please, the new one should stop.', 'old'], ['Red, but not in the old garden.'], ['Red, but not near that old garden.'],
  ]) expect(apartIn(reader.agents(), text!), text).toEqual(its)
  // As it is written, and as the recognizer has it.
  for (const name of ['north-side', 'Crane 1.2', 'R&D (beta)', "Mia's list", 'Vườn rau']) for (const as of [name, name.replace("'", '’'), `"${name}"`]) expect(apartIn(made(1, name).agents, `Not the old ${as}, the new one.`), as).toEqual(['old'])
})
it('of two that run, the one left out is no limit, and their computers are known', async () => {
  const { reader } = made(0, 'Shop')
  reader.add('web', { id: 'a', machineName: 'Lantern' }); reader.add('web', { id: 'b', machineName: 'Anchor' })
  for (const question of ['You mean web on Lantern?', 'The Lantern web?', 'web on Lantern and on Anchor, both of them?']) expect(saidYesToWhom(reader.agents(), 'Tell both to stop.', question)?.message, question).toBe('Stop.')
  // "The other web" is no word that sounds like one: nobody is asked whether "the" is it.
  for (const heard of ['Have the other one sort the labels.', 'Ask the others to wait.', 'Ask the old man to call.']) expect(nearIn(withClosed(reader, 1), heard), heard).toBeUndefined()
})
it.each(COUNTS)('with %i closed, a question for more than whom is no question for whom alone', (n) => {
  const { agents } = made(n, 'Kite', 'Shop')
  for (const question of ['Kite and Shop, the old page?', 'Kite and Shop, and the old ones?', 'You mean Kite and Shop, on the other page?']) expect(saidYesToWhom(agents, 'Tell both to stop.', question), question).toBeUndefined()
  expect(saidYesToWhom(agents, 'Tell both to stop.', 'You mean Kite and Shop?')?.message).toBe('Stop.')
  if (n) expect(saidYesToWhom(agents, 'Tell both to stop.', 'You mean Shop and the old Kite?')?.message).toBe('Stop.')
  const rest = (question: string): string | undefined => restOf(agents, 'Kite is to stop, and Shop to go on.', [{ agent: agents[1]!.id, name: 'Shop', heard: '' }], new Set([agents[0]!.id]), question)
  expect(rest('Is that for Shop?')).toBe('and Shop to go on.')
  expect(rest('Is that for the old Shop page?')).toBeUndefined()
})

it.each(COUNTS)('with %i closed, a word that only sounds like a name is no word of theirs', (n) => {
  const near = (heard: string, ...names: string[]): string[] | undefined => nearIn(made(n, ...names).agents, heard)?.agents
  expect(near('Tell third to stop.', 'Kite', 'Shop')).toEqual(['kite-0000-4000'])
  expect(near('Tell fourth to stop.', 'Kite', 'Shop')).toEqual(['shop-0000-4000'])
  expect(near('Tell Gordon to stop.', 'Garden', 'Bakery')).toEqual(['garden-0000-4000'])
  expect(near('Garden, tell Jorge to stop.', 'Garden', 'Shop')).toBeUndefined()
})
