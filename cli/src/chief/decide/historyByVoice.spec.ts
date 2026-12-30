import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDecisions, type Decisions } from '../brain/decisions.js'
import { openDelivery } from '../brain/deliver.js'
import { openNotes } from '../brain/notes.js'
import { openTalk, type Talk } from '../brain/talk.js'
import { FakeDevices, FakeReader, folder } from '../brain/testing/fakes.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openHistory, type History } from './history.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, history: History, site: ChiefAgent, clock: number, voices: number
let odds: number | undefined, judged: string[]
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; judged = []
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices(); site = reader.add('Site')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  history = openHistory(book)
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, history, session: { ask: async () => ({ text: '<say>I see.</say>', tokens: 1 }), close: async () => {} }, log: () => {}, whom: async ({ heard }) => { judged.push(heard); return odds }, now })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  // How loud they are at this desk.
  for (let n = 0; n < 6; n++) await say('how is Site')
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string, loud = -20): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
/** Somebody else was heard here, that talk is over, and they touch the Pro again some minutes later. */
const people = async (): Promise<void> => {
  odds = -5
  for (const one of ['they moved the desk over there', 'she is back on Thursday']) expect(await say(one)).toBe('')
  touches()
}
const touches = (): void => { talk.line({ over: 'silence' }); clock += 10 * 60_000; judged = []; talk.line({ touch: 'talk' }) }
const asks = async (): Promise<void> => {
  const d = decisions.add({ kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'Open it tonight?').n, question: 'Open it tonight?', options: ['Yes, open it', 'No, keep it closed'], facts: [], spoken: 'Open it tonight?', pick: 0, why: '', isPrivate: false, yes: 0, no: 1 })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.length > from)
}
const english = 'Learn from my old sessions.'
const vietnamese = 'Học từ phiên cũ.'
const request = 'May I read your old sessions and send your decisions to the server that learns from them?'

describe('learning from old sessions', () => {
  it.each([[english, 'Stop learning from my old sessions.', request], [vietnamese, 'Đừng học từ phiên cũ.', 'Chief đọc các phiên cũ và gửi quyết định đến máy chủ để học nhé?']])('asks once before enabling %s and stops at once', async (on, off, asked) => {
    touches()
    expect([await say(on), history.get()]).toEqual([asked, false])
    await say(on === english ? 'Yes.' : 'Ừ.')
    expect(history.get()).toBe(true)
    await say(off)
    expect(history.get()).toBe(false)
  })
  it('a second request, a broken read-back and a correction cannot give permission', async () => {
    touches()
    expect(await say(english)).toBe(request)
    expect(await say(english)).toBe(request)
    await say('Yes, actually no.')
    expect(history.get()).toBe(false)
    await say(english)
    const last = devices.clips.at(-1)!
    talk.line({ said: { id: last.id!, ok: false } })
    await say('Yes.')
    expect(history.get()).toBe(false)
  })
  it('a no or a change of subject does not give permission', async () => {
    touches()
    await say(english)
    await say('No.')
    expect(history.get()).toBe(false)
    await say(english)
    await say('What time is it?')
    await say('Yes.')
    expect(history.get()).toBe(false)
  })
  it('does not treat a request about the talk as consent', async () => {
    touches()
    await say('Turn on history.')
    await say('Yes.')
    expect(history.get()).toBe(false)
  })
  it('a yes is for Chief alone, even with an agent waiting', async () => {
    touches()
    await asks()
    expect(await say(english)).toBe(request)
    const answer = await say('Yes.')
    expect([answer, history.get(), devices.sends]).toEqual(['I’ll learn from your old sessions.', true, []])
  })
  it('another voice or no verdict cannot turn it on', async () => {
    await people()
    for (const verdict of [-5, undefined]) {
      odds = verdict
      await say(english)
      expect(judged.at(-1)).toBe(english)
      await say('Yes, Chief.')
      expect(history.get()).toBe(false)
    }
  })
  it('among other people the request must be theirs and the yes must name Chief', async () => {
    await people()
    odds = 4
    expect(await say(english)).toBe(request)
    await say('Yes.')
    expect(history.get()).toBe(false)
    await say('Yes, Chief.')
    expect([history.get(), devices.sends]).toEqual([true, []])
  })
})
