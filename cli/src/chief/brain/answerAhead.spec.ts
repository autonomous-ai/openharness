/** The checks of an answer are asked as they pause, as those of an order are (ahead.spec.ts): asked only once the microphone was shut, they were waited for. Nothing goes by them, and each is asked once. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Reading } from './reads.js'
import type { Settled } from './settled.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, attic: ChiefAgent, voices: number
let judged: string[], readings: number, answers: string, wants: string[], lasts: boolean, settles: Settled, reading: Reading, asks: string[]
const NONE = { own: 0, later: 0, over: 0, else: 0 }, first: Reading = { options: [1, 0], ways: NONE }
beforeEach(async () => {
  voices = 0; judged = []; readings = 0; answers = '<say>I see.</say>'; wants = []; lasts = false; settles = 'send'; reading = first; asks = []
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); attic = reader.add('Attic'); reader.add('Kettle')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), devices, log: () => {}, reads: async () => { readings++; return reading },
    delivery: openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => { judged.push(chosen); return lasts }, settles: async ({ said }) => { wants.push(said); return settles } }),
    session: { ask: async (text) => { asks.push(text); return { text: answers, tokens: 1 } }, close: async () => {} },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((done) => setImmediate(done)) }
const ask = async (): Promise<Decision> => {
  const question = 'Shall the old cookbooks be kept or given to the school?'
  const d = decisions.add({ kind: 'design', agent: attic.id, message: reader.write(attic, 'agent', question).n, question, options: ['Give them to the school', 'Keep them'], facts: [], spoken: question, pick: 0, why: '', isPrivate: false } as Parameters<Decisions['add']>[0])
  talk.line({ touch: 'next', decision: d.id }); await devices.says()
  talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); await settle()
  return d
}
const pause = async (text: string): Promise<void> => { talk.line({ perhaps: { id: `t${voices + 1}`, text } }); await settle() }
const through = async (text: string): Promise<void> => { talk.line({ heard: { id: `t${++voices}`, text } }); await settle() }
const sent = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)

describe('an answer is looked at while their microphone is open', () => {
  it('whether it can be taken back, where they say an option', async () => {
    await ask(); await pause('Give them to the school.')
    expect([judged, sent()]).toEqual([['Give them to the school'], []])
    await through('Give them to the school.')
    expect([judged, sent()]).toEqual([['Give them to the school'], ['Give them to the school']])
    // Said in the option's own words it needs no other reader.
    expect([readings, wants]).toEqual([0, []])
  })
  it.each([['Give them to the school…'], ['Give them to the school.', ['school']]])('and what breaks off, or was not heard for sure, is read all the same: %s', async (words, unsure?: string[]) => {
    await ask(); talk.line({ heard: { id: `t${++voices}`, text: words, ...(unsure && { unsure }) } }); await settle()
    expect(readings).toBeGreaterThan(0)
  })
  it.each(['Give them to the school?', 'Keep them?'])('nor does an option that they only ask about go by its words: "%s"', async (words) => {
    reading = { options: [0, 0], ways: { ...NONE, else: 1 } }
    const d = await ask(); await pause(words); await through(words)
    expect([readings > 0, sent(), decisions.get(d.id)!.how]).toEqual([true, [], undefined])
  })
  it('nor where what Chief asked last was another question', async () => {
    reading = { options: [0, 0], ways: { ...NONE, else: 1 } }
    answers = '<say>Do you mean the long shelves, or the short ones?</say>'
    await ask(); await through('How long are the shelves?')
    expect(devices.clips.at(-1)!.text).toContain('the short ones?')
    talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); await settle()
    const before = readings
    await through('Keep them.')
    expect([readings > before, sent()]).toEqual([true, []])
  })
  it('nor where Chief had asked nothing just before', async () => {
    reading = { options: [0, 0], ways: { ...NONE, else: 1 } }
    await ask(); await through('How long are the shelves?')
    expect(devices.clips.at(-1)!.text).not.toContain('?')
    talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); await settle()
    const before = readings
    await through('Keep them.')
    expect([readings > before, sent()]).toEqual([true, []])
  })
  it('and what cannot is read back first, as ever', async () => {
    lasts = true
    await ask(); await pause('Give them to the school.'); await through('Give them to the school.')
    expect([judged, sent()]).toEqual([['Give them to the school'], []])
    expect(devices.clips.at(-1)!.text).toMatch(/should I tell Attic/)
  })
  it.each([['send', true], ['hold', false], ['open', false]] as const)('both, in words of their own, and it goes or not by that: %s', async (says, goes) => {
    settles = says
    const words = 'The school would be happy with them.'
    await ask(); await pause(words)
    expect([wants, judged, sent()]).toEqual([[words], ['Give them to the school'], []])
    await through(words)
    expect([wants.length, sent().length]).toEqual([1, goes ? 1 : 0])
  })
  it.each([0, 2])('and an order for the one that asks is thought about then, once, where its reader says that it is no answer, %i turns behind the question too', async (between) => {
    reading = { options: [0, 0], ways: { ...NONE, else: 1 } }
    await ask()
    for (let i = 0; i < between; i++) {
      await through('How long are the shelves?')
      talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); await settle()
    }
    const words = 'Tell Attic to draft a slogan for a peach crumble.', asked = () => asks.filter((text) => text.includes(`They said: "${words}"`)).length
    await pause(words)
    expect([asked(), sent()]).toEqual([1, []])
    await through(words)
    expect([asked(), sent()]).toEqual([1, []])
  })
  it('nothing of it counts where they went on', async () => {
    await ask(); await pause('Give them to the school.')
    await through('Give them to the school, no wait, keep them.')
    expect(sent()).not.toContain('Give them to the school')
  })
})
