/** Words of somebody else, or of a radio, stand in front of what they say behind their touch, in one recording: the judge had all of it for the room, and an order that stood whole at its end had silence (2027-01-02). */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { lastPart } from './frontWords.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const RADIO = 'And now the weather for the weekend, with some rain in the north.', ORDER = 'Tell Kite to call the program Night Music.'
let devices: FakeDevices, decisions: Decisions, talk: Talk, gives: string, odds: number | undefined, alone: Record<string, number | undefined>, reader: FakeReader
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new FakeDevices(); gives = '<say></say>'; odds = 4; alone = {}
  const book = new Book(folder()), notes = await openNotes({ book, log: () => {} })
  reader = new FakeReader()
  for (const name of ['Kite', 'Garden', 'Bakery']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, delivery: openDelivery({ reader, decisions, devices }), devices, session: { ask: async () => ({ text: gives, tokens: 1 }), close: async () => {} }, log: () => {},
    whom: async ({ heard }) => (heard in alone ? alone[heard] : odds), claims: async ({ sentences }) => [...sentences],
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string, loud = -20): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: randomUUID(), text, ms: 2_000, loud } }); await pass(8_000); return devices.clips.slice(from).map((one) => one.text).join(' ') }
/** They touched it and were answered, and somebody else was heard since. */
const inTalk = async (): Promise<void> => {
  talk.line({ touch: 'talk' }); await pass(100)
  gives = '<say>It is all quiet.</say>'
  await say('How is Kite?'); await say('And how is Garden?')
  odds = -5; expect(await say('Ben, the soup is ready.')).toBe('')
  gives = '<say></say>'
}

describe('words of somebody else in front of theirs, in a talk they opened with a touch', () => {
  it.each([-3.4, -5, undefined])('an order to an agent of theirs is asked back, and nothing goes unasked; the judge of all of it: %s', async (is) => {
    for (const front of [RADIO, 'Stay with us.', 'the news is next', 'Ben, the soup is ready.', 'Are you coming to lunch?', 'Call now and win a car.']) {
      await inTalk(); odds = is
      const said = await say(`${front} ${ORDER}`)
      if (is === undefined) { expect(said).not.toBe(''); expect(devices.sends).toEqual([]) }
      else expect([front, said]).toEqual([front, expect.stringMatching(/^(?:\[\w+\] )?(?:Nothing went to Kite yet\. )?(?:Should|Shall) I tell Kite to call the program Night Music\?$/)])
      expect(devices.sends).toEqual([])
      talk.line({ over: 'silence' }); await pass(60_000)
    }
  }, 30_000)
  it('their yes sends that order, and none of the rest', async () => {
    await inTalk(); await say(`${RADIO} ${ORDER}`); odds = 4; await say('Yes.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual(['call the program Night Music.'])
  })
  it('what cannot be taken back goes by a yes to it and not before', async () => {
    await inTalk(); expect(await say(`${RADIO} Tell Kite to delete the old photos.`)).toMatch(/delete the old photos/); expect(devices.sends).toEqual([])
    odds = 4; await say('No.'); expect(devices.sends).toEqual([])
  })
  it('a no sends nothing', async () => {
    await inTalk(); await say(`${RADIO} ${ORDER}`); odds = 4; await say('No.')
    expect(devices.sends).toEqual([])
  })
  it('as the first behind the touch it is asked back, and not whether that was for Chief', async () => {
    talk.line({ touch: 'talk' }); await pass(100); odds = -5
    expect(await say(`Ben, the soup is ready. ${ORDER}`)).toMatch(/I tell Kite to call the program Night Music\?$/); expect(devices.sends).toEqual([])
  })
  it('a question is answered: one that names an agent, and one that is for Chief by itself', async () => {
    await inTalk(); gives = '<say>It is all quiet.</say>'; alone['What is still open?'] = 3
    for (const question of ['What does Kite need from me?', 'What is still open?']) { odds = -5; expect([question, await say(`${RADIO} ${question}`)]).not.toEqual([question, '']) }
    expect(devices.sends).toEqual([])
  })
  it.each(['Are you coming to lunch?', 'Who took my mug?'])('and one that is for the room by itself is not: "%s"', async (question) => {
    await inTalk(); gives = '<say>It is all quiet.</say>'; odds = -5
    expect(await say(`${RADIO} ${question}`)).toBe('')
  })
  it.each(['Maybe ask Kite to stop the print.', 'You guys always ask Kite to stop the print.', 'We have Kite print the mat every week.', 'Did you tell Kite to stop the print?'])('and what one of them says to another of an agent has silence: "%s"', async (words) => {
    await inTalk(); odds = -5
    for (const all of [words, `${RADIO} ${words}`]) expect([all, await say(all)]).toEqual([all, ''])
    expect(devices.sends).toEqual([])
  })
  it('not from farther away than they are', async () => {
    await inTalk(); odds = -5
    expect(await say(`${RADIO} ${ORDER}`, -40)).toBe(''); expect(devices.sends).toEqual([])
  })
  it('not in a talk that they did not open', async () => {
    decisions.add({ kind: 'design', agent: reader.agents()[2]!.id, message: 1, question: 'Should the sign show a fish or a crab?', options: ['A fish', 'A crab'], facts: [], spoken: 'Should the sign show a fish or a crab?', pick: 0, why: 'x', yes: 0, topic: 'sign' })
    talk.changed(); await pass(25_000); expect(devices.clips).not.toHaveLength(0)
    odds = -5; expect(await say(`${RADIO} ${ORDER}`)).not.toContain('Night Music'); expect(devices.sends).toEqual([])
  })
})

describe('the last part of what was heard', () => {
  const own = (heard: string): string | undefined => lastPart(heard, reader.agents())?.own
  it.each([
    [`${RADIO} ${ORDER}`, ORDER], [`the kettle ${ORDER.replace('Tell', 'tell')}`, ORDER.replace('Tell', 'tell')],
    ['It is late. Kite, call the program Night Music.', 'Kite, call the program Night Music.'], ['It is late. Can you tell Kite to stop the print?', 'Can you tell Kite to stop the print?'],
    ['More after the break please ask Kite how many pages there are.', 'please ask Kite how many pages there are.'], ['It is late. What is still open?', 'What is still open?'], ['some rain in the north what does Kite need from me?', 'what does Kite need from me?'],
    // What limits it stays with it.
    ['It is late. If it rains, tell Kite to cancel the walk.', 'If it rains, tell Kite to cancel the walk.'], ['It is late. Tell Kite to print the menu. But not before nine.', 'Tell Kite to print the menu. But not before nine.'],
    ['the soup is ready if it rains tell Kite to cancel the walk.', 'if it rains tell Kite to cancel the walk.'], ['It is late. Ask the Bakery how many loaves there are.', 'Ask the Bakery how many loaves there are.'], ['Trời mưa ở miền bắc. Bảo Kite in thực đơn đi.', 'Bảo Kite in thực đơn đi.'],
  ])('"%s"', (heard, is) => { expect(own(heard)).toBe(is) })
  it.each(['Kite (new)', 'C++', 'Kite [2', 'a.b*'])('and an agent called "%s" breaks nothing', (name) => {
    reader.add(name); expect(() => own(`${RADIO} Tell ${name} to stop the print.`)).not.toThrow()
  })
  it.each([
    // Nothing stands in front of it.
    ORDER,
    // One of them says it to another.
    ...['Maybe ask Kite to stop the print.', 'Somebody tell Kite to stop the print.', 'You guys always ask Kite to stop the print.', "Why don't we ask Kite to stop the print?", 'We have Kite print the mat every week.', "I'd ask Kite to stop the print.", 'Better ask Kite to stop the print.', 'Go ask Kite to stop the print.', 'She always tells me to ask Kite for it.', 'Did somebody tell Kite to stop the print?', 'Did you tell Kite to stop the print?', 'Have you asked Kite about the mat?'].flatMap((one) => [one, `${RADIO} ${one}`]),
    // It is to somebody else, a thought, or held back.
    'The soup is ready. Ben, tell Kite to stop the print.', 'The soup is ready. Tell Kite to stop the print, Ben.', 'Tell Peter to tell Kite to stop the print.', 'I think we should tell Kite to stop the print.', "It is late. Don't tell Kite to stop the print.", 'It is late and I will ask Kite about it.',
    'He said that they tell Kite nothing.', 'Tell Kite to stop the print. The soup is ready.', 'The kite is in the tree.', 'And now the weather.', 'I wonder what Kite needs from me?', 'What is still open?',
  ])('none in "%s"', (heard) => { expect(own(heard)).toBeUndefined() })
})
