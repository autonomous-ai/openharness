/** The model takes what they say for a yes to what had been asked, and the reader beside it says that this is so: their own words are weighed all the same (2026-12-31). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { isTheirYes, openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { openTalk, type Talk } from './talk.js'

let devices: FakeDevices, decisions: Decisions, talk: Talk, delivery: Delivery, site: ChiefAgent, id: string, voices: number, way: keyof typeof WAYS
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** What went, by its first line. */
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } }); await pass(3_000)
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const WAYS = {
  'tells the agent yes': (heard: string) => delivery.tell(talk.turn()!, { agents: ['Site'], message: 'Yes, open it.', words: heard }),
  'takes it for the yes': (heard: string) => delivery.decide(talk.turn()!, { decision: id, option: 'Yes', words: heard }),
  'writes something else': (heard: string) => delivery.tell(talk.turn()!, { agents: ['Site'], message: 'Go on with the new page.', words: heard }),
  'has the part for another': (heard: string) => delivery.tell(talk.turn()!, { agents: ['Docs'], message: 'Wait.', words: heard }),
  'says that they said yes': (heard: string) => delivery.decide(talk.turn()!, { decision: id, option: 'Yes', words: 'Yes' }),
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 12, 0) })
  const book = new Book(folder()), reader = new FakeReader(), notes = await openNotes({ book, log: () => {} })
  devices = new FakeDevices(); voices = 0
  ;[site] = ['Site', 'Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  const session: Session = { ask: async () => { const { heard } = talk.turn()!; if (!/^no\b/iu.test(heard)) await WAYS[way](heard); return { text: 'Sent. Site opens it now.', tokens: 1, run: { out: 'Sent. Site opens it now.', ms: 1 } } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery, devices, session, log: () => {} })
  decisions.follow(() => talk.changed())
  const spoken = 'The new page is ready. Open it to the testers tonight?'
  id = decisions.add({ kind: 'ship', agent: site.id, message: reader.write(site, 'agent', spoken).n, question: 'Open the new page to the testers tonight?', options: ['Yes', 'Keep it closed'], facts: [], spoken, pick: 0, why: 'x', yes: 0, no: 1, topic: 'New page' }).id
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  talk.line({ touch: 'next', decision: id }); await pass(50)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe.each(['tells the agent yes', 'takes it for the yes', 'says that they said yes'] as const)('a model that %s', (model) => {
  it.each(["Let's scrap the whole project.", 'Delete the old photos.', 'Cancel the booking for Friday.', 'Pay the printer today.', 'Publish the price list.', 'Move the logo to the left.'])('sends no yes for "%s", however often they say it', async (words) => {
    way = model
    for (const time of [1, 2, 3, 4]) {
      const heard = await say(words)
      expect(sent().filter((one) => /^yes\b/iu.test(one)), `time ${time}, heard “${heard}”`).toEqual([])
      expect(heard, `time ${time}`).toMatch(/\?/)
      await say('No.')
    }
  })
})

// The message is no yes, and says nothing of what they want gone, paid or published.
it.each([['Delete the old photos.', /delete the old photos/i], ['Pay the printer today.', /pay the printer/i], ['Publish the price list.', /publish the price list/i], ['Tell Site to delete the old photos.', /Site.*delete the old photos/i], ["Let's scrap the whole project.", /scrap the whole Site project/i]])('their own words are read back where the message leaves out what cannot be taken back: "%s"', async (words, back) => {
  way = 'writes something else'
  expect(await say(words)).toMatch(back)
  expect(sent()).toEqual([])
})
it('and what they ordered beside it for another goes', async () => {
  way = 'has the part for another'
  await say('Keep the page closed, and tell Docs to wait.')
  expect(sent()).toContain('Wait.')
})
// Where the yes or the no is theirs, it goes as the model has it.
it.each([
  ['Open it.', 'Yes, open it.', true], ['Tell Site to go ahead.', 'Yes, go ahead.', true], ['Go ahead, Site.', 'Yes, go ahead.', true], ['Tell Site to open it tonight.', 'Yes, open it tonight.', true], ['Tell Site not to open it.', "No, don't open it.", true],
  ['Tell Site no.', 'No.', true], ['Tell Site that is fine.', 'Yes, that is fine.', true], ['Bảo Site mở đi.', 'Có, mở đi.', true], ['Keep it closed.', 'No, keep it closed.', true],
  ["Don't open it.", 'Yes, open it.', false], ['Move the page to the left.', 'Yes, open the page.', false], ['The page can go up.', 'Yes.', false], ['Delete the page.', 'Yes, open it.', false], ['Tell Site no.', 'Yes, open it.', false], ['Tell Site to go ahead.', 'No, keep it closed.', false],
])('"%s" and "%s": the yes or no is theirs: %s', (heard, message, is) => {
  expect(isTheirYes(message, heard, /Site/u.exec(heard)?.[0])).toBe(is)
})
