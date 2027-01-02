/** What is asked of an order before it goes is asked as they pause, of the message that code makes of a plain one: asked only once the model had written it, both were waited for. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { plainOrder } from './plainOrder.js'
import { openTalk, type Talk } from './talk.js'
import type { Answering } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, attic: ChiefAgent, voices: number
/** What the model writes, once it is let, and what was asked of which message. */
let writes: { agents: string[]; message: string }, lets: () => void, lasting: string[], fitting: string[], opening: string[], isMore: (message: string) => boolean | undefined
beforeEach(async () => {
  voices = 0; lasting = []; fitting = []; opening = []; isMore = () => false; writes = { agents: ['Attic'], message: 'Use the short title.' }
  const book = new Book(folder()), may = new Promise<void>((done) => { lets = done })
  reader = new FakeReader(); devices = new FakeDevices(); attic = reader.add('Attic'); reader.add('Kettle'); reader.add('Old Barn')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const delivery = openDelivery({
    reader, decisions, devices, settles: async () => 'send', lasts: async ({ chosen }) => { lasting.push(chosen); return false },
    fits: async ({ message }) => { fitting.push(message); const is = isMore(message); return is === undefined ? undefined : is ? 'more' : 'so' }, isOpen: async ({ to }) => { opening.push(to); return false },
  })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), devices, log: () => {}, delivery,
    session: { ask: async () => {
      const turn = talk.turn() as Answering
      await may
      if (turn.mayAct && !await turn.mayAct) return { text: '', tokens: 1 }
      await delivery.tell(turn, { ...writes, words: turn.heard })
      return { text: '<say></say>', tokens: 1 }
    }, close: async () => {} },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
})
afterEach(async () => { lets(); await talk.close(); decisions.stop() })
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((done) => setImmediate(done)) }
const pause = async (text: string): Promise<void> => { talk.line({ perhaps: { id: `t${voices + 1}`, text } }); await settle() }
const through = async (text: string): Promise<void> => { talk.line({ heard: { id: `t${++voices}`, text } }); await settle() }
const sent = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)

describe('a plain order is looked at while their microphone is open', () => {
  it('before the model has written anything, and once: then it goes', async () => {
    await pause('Tell Attic to use the short title.')
    expect([lasting.length, fitting, opening, sent()]).toEqual([1, ['Use the short title.'], ['Attic'], []])
    lets(); await through('Tell Attic to use the short title.')
    expect([lasting.length, fitting, opening, sent()]).toEqual([1, ['Use the short title.'], ['Attic'], ['Use the short title.']])
    expect(devices.sends[0]!.agentId).toBe(attic.id)
  })
  it('what the model writes in other words is asked about itself, and goes by that alone', async () => {
    writes = { agents: ['Attic'], message: 'Drop the long title.' }; isMore = (message) => message.startsWith('Drop')
    await pause('Tell Attic to use the short title.')
    lets(); await through('Tell Attic to use the short title.')
    expect([fitting, sent()]).toEqual([['Use the short title.', 'Drop the long title.'], []])
  })
  it('where nobody could tell as they paused it is asked once more, and they are not', async () => {
    isMore = () => undefined
    await pause('Tell Attic to use the short title.')
    isMore = () => false
    lets(); await through('Tell Attic to use the short title.')
    expect([fitting.length, sent()]).toEqual([2, ['Use the short title.']])
  })
  it('so is the same message to another', async () => {
    writes = { agents: ['Kettle'], message: 'Have Kettle use the short title.' }
    await pause('Tell Attic to have Kettle use the short title.')
    lets(); await through('Tell Attic to have Kettle use the short title.')
    expect(opening).toEqual(['Attic', 'Kettle'])
  })
  it('and nothing of it goes where they went on and left it', async () => {
    await pause('Tell Attic to use the short title.')
    lets(); await through('Tell Attic to use the short title, no, leave it.')
    expect(sent()).toEqual([])
  })
})

describe('what a plain order comes to', () => {
  it.each([
    ['Tell Attic to use the short title.', ['Attic'], 'Use the short title.'], ['Please tell Attic to wait for me, please.', ['Attic'], 'Wait for me.'], ['Tell Attic the color is green.', ['Attic'], 'The color is green.'],
    ['Tell Attic that the color is green.', ['Attic'], 'The color is green.'], ['Ask Kettle to run the tests again.', ['Kettle'], 'Run the tests again.'], ['Have Kettle write the summary for Attic.', ['Kettle'], 'Write the summary for Attic.'],
    ['Get Old Barn to print two copies', ['Old Barn'], 'Print two copies.'], ['Tell Attic and Kettle to finish today.', ['Attic', 'Kettle'], 'Finish today.'], ['Okay, tell Attic, Kettle, and Old Barn to stop.', ['Attic', 'Kettle', 'Old Barn'], 'Stop.'],
  ])('"%s"', (heard, agents, message) => { expect(plainOrder(heard, reader.agents())).toEqual({ agents, message }) })
  it.each(['Ask Kettle how long the tests take.', 'Ask Kettle for a shorter title.', 'Did you tell Attic to wait?', 'Tell Attic to wait. And tell Kettle to go on.', 'Tell Mara to use the short title.', 'Tell Attics to wait for me.', 'Tell Attic.', 'Tell Attic to', 'Have Attic', 'Tell Attic to wait, and tell Kettle to go on.', 'Tell Attic to wait and then ask Kettle to go on.', 'Tell Attic to use the', 'Attic is done.', ''])('none: "%s"', (heard) => {
    expect(plainOrder(heard, reader.agents())).toBeUndefined()
  })
})
