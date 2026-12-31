/**
 * People in the room, far off: Chief answered two sentences that nobody had said to it (2026-12-31). Who talks with it is heard however softly they speak. Made-up words only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, voices: number, mind: string, codes: string[], odds: number

beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  for (const name of ['Falcon', 'Shelf']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  voices = 0
  codes = []
  odds = 5
  mind = '<say>[calm] I see.</say>'
  const session: Session = { ask: async () => ({ text: mind, tokens: 1 }), close: async () => {} }
  // The judge of the room takes all of it for Chief's, as it had.
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, whom: async () => odds, through: async ({ said }) => ({ through: said.endsWith(' the') ? 0.05 : 0.95, telling: 0 }), trace: ((one: { id?: string; code?: string[] }) => { codes.push(...one.code ?? []); return one.id ?? 'x' }) as never })
  talk.line({ touch: 'talk' })
  await say('how is Falcon')
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string, isFar?: true, loud = isFar ? -36 : -25): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text, loud, ...(isFar && { speechless: true as const }) } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const puts = async (): Promise<void> => {
  const agent = reader.agents().find((one) => one.name === 'Falcon')!
  const one = decisions.add({
    kind: 'other', agent: agent.id, message: reader.write(agent, 'agent', 'The long test is ready. Should I start it?').n, question: 'Start the long test?', options: ['Yes, start it', 'No, wait'],
    facts: [], spoken: 'The long test is ready. Start it tonight?', pick: 0, why: 'It is green.', topic: 'Start the long test', yes: 0, no: 1,
  })
  talk.line({ touch: 'next', decision: one.id })
  await devices.until(() => devices.clips.some((clip) => clip.text.includes('Start it tonight')))
}

/** The decision waits, and what Chief said last asks. */
const asks = async (): Promise<void> => {
  await puts()
  mind = '<say>[curious] Do you want to hear it?</say>'
  expect(await say('We sat there for an hour.')).toContain('Do you want to hear it?')
  mind = '<say>[calm] I see.</say>'
}

describe('far off in the room', () => {
  const ROOM = ['Copy that.', 'What is up? Let me know. Please', 'We can meet at three.', 'Did you bring the ladder?']
  it.each(ROOM)('"%s" gets no word', async (words) => {
    expect(await say(words, true)).toBe('')
  })
  it.each(ROOM)('nor "%s" behind a question of Chief\'s, and what waits stays open', async (words) => {
    await asks()
    expect(await say(words, true)).toBe('')
    expect(decisions.open()).toHaveLength(1)
  })
  it('nor one that goes on about the same', async () => {
    expect(await say('Is the ladder in the van?', true)).toBe('')
    expect(await say('The ladder is in the van.', true)).toBe('')
  })
  it('and a yes from there answers nothing before it is read back', async () => {
    for (const words of ROOM) await say(words, true)
    await puts()
    // The first behind a touch is theirs.
    await say('Say that again.')
    expect(await say('Sure.', true)).toMatch(/\?/)
    expect(decisions.open()).toHaveLength(1)
  })
})

// Somebody in the room, right behind a talk: five words, 11 dB under the voice Chief had just talked with, were answered, as the judge had them for Chief's (2026-12-31).
describe('a much softer voice right behind a talk', () => {
  const near = async (): Promise<void> => { for (const words of ['how is Falcon', 'is Falcon done', 'how is Shelf', 'what did Falcon say', 'how is Falcon now']) await say(words) }
  const theirs = async (text: string, loud = -36): Promise<string> => { odds = 3.3; const said = await say(text, undefined, loud); odds = 5; return said }
  it.each(['Did you bring the ladder?', 'We can meet at three.', 'Is the soup still warm?'])('"%s" is for the room, whatever its words are taken for', async (words) => {
    await near()
    expect(await theirs(words)).toBe('')
    expect(codes.join('\n')).toMatch(/for the room, the model says: its words \+3\.3, .*the voice -3\.0 \(much softer than who Chief had just talked with\)/)
  })
  it('but not once more in the same words, nor as near as before', async () => {
    await near()
    expect(await theirs('Is the soup still warm?')).toBe('')
    expect(await theirs('Is the soup still warm?')).not.toBe('')
    expect(await theirs('Did you bring the ladder?', -27)).not.toBe('')
  })
  it.each(['Chief, what is next?', 'And how is Shelf?', 'Stop.', 'Say that again.'])('nor "%s", which is to Chief or about an agent', async (words) => {
    await near()
    expect(await theirs(words)).not.toBe('')
  })
  it.each(['Yes.', 'No, wait.'])('nor "%s" to what it has just asked', async (words) => {
    await near()
    await asks()
    expect(await theirs(words)).not.toBe('')
  })
  it('nor the first after a touch', async () => {
    await near()
    talk.line({ touch: 'stop' })
    expect(await theirs('We can meet at three.')).not.toBe('')
  })
})

describe('who talks with Chief is heard, however softly', () => {
  it.each(['What is up? Let me know. Please', 'We can meet at three.'])('"%s" as near as before is answered', async (words) => {
    expect(await say(words)).not.toBe('')
  })
  it.each([-33, undefined])('and so are words with no speech in them that are not that far below (%s dB)', async (loud) => {
    const from = devices.clips.length
    talk.line({ heard: { id: 'soft', text: 'We can meet at three.', speechless: true, ...(loud !== undefined && { loud }) } })
    await devices.until(() => devices.clips.length > from)
  })
  it.each(['Chief, what is next?', 'What did Falcon say?', 'Is Falcon done with the long test?'])('"%s" calls it, or an agent', async (words) => {
    expect(await say(words, true)).not.toBe('')
  })
  it.each(['Yes.', 'No.', 'Yes, please.', 'No, wait.', 'Why?', 'What?', 'Say that again.', 'What was that?', 'Not now.', 'Can you hear me?', 'The second one.'])('"%s" is to what it has just asked', async (words) => {
    await asks()
    expect(await say(words, true)).not.toBe('')
  })
  it.each(['Goodbye.', 'Stop.', 'Later.', 'Never mind.'])('"%s" steers it: it is not taken for the room\'s', async (words) => {
    await asks()
    const from = codes.length
    await say(words, true)
    expect(codes.slice(from).join('\n')).not.toMatch(/nobody speaks in it/)
  })
  it('what they say in the same words once more', async () => {
    expect(await say('What do I have today?', true)).toBe('')
    expect(await say('What do I have today?', true)).not.toBe('')
  })
  it('the first they say after a touch', async () => {
    talk.line({ touch: 'stop' })
    expect(await say('We can meet at three.', true)).not.toBe('')
  })
  it('the rest of what they had only begun', async () => {
    talk.line({ perhaps: { id: `v${voices + 1}`, text: 'Can you tell me the', silentMs: 500, loud: -25 } })
    await new Promise((done) => setImmediate(done))
    await say('Can you tell me the')
    expect(await say('price of the green one', true)).not.toBe('')
  })
  it('one shout is not how loud they are', async () => {
    for (const words of ['how is Falcon', 'is Falcon done', 'how is Shelf']) await say(words)
    await say('Chief, how is Falcon', undefined, -12)
    expect(await say('We can meet at three.', true, -28)).not.toBe('')
  })
  it('a colleague who speaks lower than who had the Pro before, in a talk of their own', async () => {
    talk.line({ over: 'silence' } as never)
    talk.line({ touch: 'talk' })
    for (const words of ['What do I have today?', 'We can meet at three.', 'Did you bring the ladder?']) expect(await say(words, true), words).not.toBe('')
  })
  it('and, after much of the room, words of theirs that the judge is not sure of', async () => {
    for (const words of ['Copy that.', 'We can meet at three.', 'Did you bring the ladder?', 'She sold the piano.', 'The soup was too hot.', 'He left it by the door.']) await say(words, true)
    odds = 0.5
    expect(await say('I need a plan for the trip.')).not.toBe('')
  })
  it('and what they say next is answered as before', async () => {
    for (const words of ['Copy that.', 'We can meet at three.', 'Did you bring the ladder?']) await say(words, true)
    expect(await say('Then I would like to hear the rest.')).not.toBe('')
  })
})

it('a far voice that alone holds the microphone open is told to be the room\'s, and one that names an agent is not', async () => {
  talk.line({ perhaps: { id: 'far', text: 'We can meet at three.', loud: -36, speechless: true, late: true } })
  await new Promise((done) => setImmediate(done))
  expect(devices.rooms).toEqual(['far'])
  talk.line({ perhaps: { id: 'named', text: 'Is Falcon done?', loud: -36, speechless: true, late: true } })
  await new Promise((done) => setImmediate(done))
  expect(devices.rooms).toEqual(['far'])
})
it.each([
  ['the first behind a touch', () => talk.line({ touch: 'stop' }), 'We can meet at three.'],
  ['the same words once more', () => say('We can meet at three.', true), 'We can meet at three.'],
  ['a no with more', () => {}, 'No, wait until Monday.'],
] as const)('but none of theirs that is that soft: %s', async (_, before, text) => {
  await before()
  talk.line({ perhaps: { id: 'theirs', text, loud: -36, speechless: true, late: true } })
  await new Promise((done) => setImmediate(done))
  expect(devices.rooms).toEqual([])
})
it('a pause of theirs that was too soft to tell is judged by all of it, once it is over', async () => {
  talk.line({ perhaps: { id: 'one', text: 'We can meet at three.', loud: -36, speechless: true } })
  const from = devices.clips.length
  talk.line({ heard: { id: 'one', text: 'We can meet at three.', loud: -25 } })
  await devices.until(() => devices.clips.length > from)
})
