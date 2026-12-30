/**
 * Words that make no sense, in a loud office: Chief asked "Which one, the green build or the green light?" three times in half a minute,
 * to people who spoke to each other, and each question opened the microphone anew. They had tapped it shut, and it asked once more
 * (the first real talks, 2026-12-30). Made-up words only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { SAID } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, decisions: Decisions, talk: Talk, mind: string, odds: number, voices: number

beforeEach(async () => {
  const book = new Book(folder()), reader = new FakeReader()
  devices = new FakeDevices()
  for (const name of ['Site', 'Shelf']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  mind = '<say>[calm] I see.</say>'
  odds = 5
  voices = 0
  const session: Session = { ask: async () => ({ text: mind, tokens: 1 }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, whom: async () => odds, trace: ((step: { title?: string; code?: string[] }) => { if (process.env.SHOW) console.log(step.title, step.code); return 's' }) as never })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })

const heard = async (text: string): Promise<{ said: string; ends: boolean }> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  const clips = devices.clips.slice(from)
  return { said: clips.map((clip) => clip.text).join(' '), ends: clips.some((clip) => clip.ends) }
}
/** Others were heard: people who speak to each other. */
const isFull = async (): Promise<void> => {
  await heard('how is Site')
  odds = -5
  for (const words of ['we met at three near the bridge', 'she took the train home', 'the soup was too hot']) expect((await heard(words)).said).toBe('')
  odds = 5
}
const WHICH = '<say>[curious] Which one do you mean, the green door or the green lamp?</say>'
const isLoud = expect.stringContaining(SAID.loud.en.replace(/^\[\w+\] /, ''))

describe('what makes no sense to Chief', () => {
  it('is asked about once in a full office, and then it says that it is loud, and the talk is over', async () => {
    await isFull()
    mind = WHICH
    expect(await heard('okay, I mean, something green')).toEqual({ said: expect.stringContaining('the green door or the green lamp?'), ends: false })
    expect(await heard('the round one')).toEqual({ said: isLoud, ends: true })
  })
  it('is asked about again where nobody else was heard: there it is them, and they answer', async () => {
    await heard('how is Site')
    mind = WHICH
    await heard('okay, I mean, something green')
    expect(await heard('the round one')).toEqual({ said: expect.stringContaining('the green door or the green lamp?'), ends: false })
  })
  it('and with an answer in between it begins anew', async () => {
    await isFull()
    mind = WHICH
    await heard('okay, I mean, something green')
    mind = '<say>[calm] The door was painted at nine.</say>'
    expect((await heard('what happened to the door')).said).toContain('painted at nine')
    mind = WHICH
    expect(await heard('the round one')).toEqual({ said: expect.stringContaining('the green door or the green lamp?'), ends: false })
  })
  it('is no reason to speak once they have shut the microphone', async () => {
    await isFull()
    mind = WHICH
    talk.line({ touch: 'shut' })
    expect((await heard('okay, I mean, something green')).said).toBe('')
  })
  it('but an order that names nobody is, as it would be lost', async () => {
    await isFull()
    mind = '<say>[curious] Which one, Site or Shelf?</say>'
    talk.line({ touch: 'shut' })
    expect((await heard('tell them to stop the paint')).said).toContain('?')
  })
})
