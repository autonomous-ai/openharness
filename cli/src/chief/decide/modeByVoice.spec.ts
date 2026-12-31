/** Another mode, asked for aloud: theirs only once the judge of whose words they are says so, and else after their yes. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDecisions, type Decisions } from '../brain/decisions.js'
import { openDelivery } from '../brain/deliver.js'
import { openNotes } from '../brain/notes.js'
import { openTalk, type Talk } from '../brain/talk.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from '../brain/testing/fakes.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Mode } from '../types.js'
import { MODE_SAID, openMode, type Modes } from './mode.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, modes: Modes, site: ChiefAgent, clock: number, voices: number
let odds: number | undefined, judged: string[]
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; judged = []
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices(); site = reader.add('Site')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  modes = openMode(book)
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ lasts: lastsByWords, reader, decisions, devices }), devices, modes, session: { ask: async () => ({ text: '<say>I see.</say>', tokens: 1 }), close: async () => {} }, log: () => {}, whom: async ({ heard }) => { judged.push(heard); return odds }, now })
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
const said = (mode: Mode, tongue: 'en' | 'vi'): string => MODE_SAID[mode][tongue].replace(/^\[\w+\] /, '')

/** What they say, the mode before it and after, and what Chief asks where it cannot tell who said it. */
const ALL: Array<[string, Mode, Mode, 'en' | 'vi', string]> = [
  ['Go to auto.', 'advice', 'auto', 'en', 'Switch to Auto?'],
  ['Give me your advice.', 'ask', 'advice', 'en', 'Switch to Advice?'],
  ['Just ask me.', 'advice', 'ask', 'en', 'Switch to Ask?'],
  ['Chuyển sang tự động.', 'advice', 'auto', 'vi', 'Chuyển sang Auto nhé?'],
  ['Bật chế độ tư vấn.', 'ask', 'advice', 'vi', 'Chuyển sang Advice nhé?'],
  ['Chuyển sang ask.', 'advice', 'ask', 'vi', 'Chuyển sang Ask nhé?'],
]

describe('where others are about', () => {
  beforeEach(people)
  describe.each(ALL)('"%s" in %s', (words, was, to, tongue, question) => {
    beforeEach(() => { modes.set(was) })
    const yes = tongue === 'vi' ? ['Ừ.', 'Ừ, Chief.'] : ['Yes.', 'Yes, Chief.'], cue = tongue === 'vi' ? 'Để xác nhận, nói “ừ, Chief”.' : 'To confirm, say “yes, Chief.”'
    it('is so once the judge says that it was to Chief', async () => {
      odds = 4
      expect([await say(words), modes.get(), judged]).toEqual([said(to, tongue), to, [words]])
    })
    it('changes nothing where the judge says that it was not', async () => {
      odds = -5
      await say(words)
      expect([modes.get(), judged]).toEqual([was, [words]])
    })
    it('is asked where no verdict came, and is so with a yes that has the name', async () => {
      odds = undefined
      expect([await say(words), modes.get()]).toEqual([question, was])
      expect([await say(yes[0]!), modes.get()]).toEqual([cue, was])
      expect([await say(yes[1]!), modes.get()]).toEqual([said(to, tongue), to])
    })
  })
  it('a no leaves it as it is', async () => {
    odds = undefined
    expect(await say('Go to auto.')).toBe('Switch to Auto?')
    await say('No, Chief.')
    expect(modes.get()).toBe('advice')
  })
  it('with a question of an agent before them: it is asked all the same, and their yes is to that and goes to no agent', async () => {
    await asks()
    odds = undefined
    expect([await say('Go to auto.'), modes.get()]).toEqual(['Switch to Auto?', 'advice'])
    await say('Yes, Chief.')
    expect([modes.get(), devices.sends]).toEqual(['auto', []])
  })
  it('in the middle of a talk too', async () => {
    odds = 4
    await say('how is Site')
    odds = undefined
    expect([await say('Go to auto.'), modes.get()]).toEqual(['Switch to Auto?', 'advice'])
  })
  it('which one it is, is told with no verdict', async () => {
    odds = undefined
    expect([await say('Which mode are you in?'), modes.get()]).toEqual([said('advice', 'en'), 'advice'])
  })
  it('the one it is in already is no change, and nothing is asked', async () => {
    odds = undefined
    expect([await say('Give me your advice.'), modes.get()]).toEqual([said('advice', 'en'), 'advice'])
  })
})

describe('at home', () => {
  beforeEach(touches)
  it.each(ALL)('"%s" in %s is so at once, and nobody is asked whose it was', async (words, was, to, tongue) => {
    modes.set(was)
    odds = undefined
    expect([await say(words), modes.get(), judged]).toEqual([said(to, tongue), to, []])
  })
  it('from across the room, with no verdict, it is asked, and a plain yes is enough', async () => {
    odds = undefined
    expect([await say('Go to auto.', -45), modes.get()]).toEqual(['Switch to Auto?', 'advice'])
    expect([await say('Yes.'), modes.get()]).toEqual([said('auto', 'en'), 'auto'])
  })
  it.each(['Sounds good.', 'Mm-hm.', 'Go ahead.', 'Sure, why not.', 'Yes, do that.', 'Great.', 'Do it.', 'No.', 'Better not.'])('"%s" to that is no answer to what an agent asked before it', async (words) => {
    await asks()
    odds = undefined
    expect(await say('Go to auto.', -45)).toBe('Switch to Auto?')
    await say(words)
    expect(devices.sends).toEqual([])
    // It still waits for theirs.
    odds = 4
    await say('Yes, open it.')
    expect(devices.sends).toMatchObject([{ agentId: site.id }])
  })
})
