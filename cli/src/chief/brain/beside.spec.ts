/** What was written of what they ask stands beside their question before the model begins (beside.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, ChiefMessage } from '../types.js'
import { askedBy, beside, further } from './beside.js'
import { around } from './outward.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const HOUR = 3_600_000
let reader: FakeReader, site: ChiefAgent, docs: ChiefAgent
let at: number
/** So many hours before now. */
const ago = (hours: number, agent: ChiefAgent, from: ChiefMessage['from'], text: string): void => { at = Date.now() - hours * HOUR; reader.write(agent, from, text) }
const lines = async (heard: string, before = ''): Promise<string[]> => (await beside(reader, heard, { before, nameOf: ({ name }) => name, now: Date.now() })).map((line) => line.replace(/^.*? · /, ''))

beforeEach(() => {
  at = Date.now()
  reader = new FakeReader(() => at)
  site = reader.add('Site')
  docs = reader.add('Docs')
  ago(9, site, 'person', 'Get the export ready, please.')
  ago(9, docs, 'person', 'Write the guide.')
})

describe('beside a question', () => {
  it('is what the agents wrote to them of it, and what they wrote themselves, the newest last', async () => {
    ago(3, site, 'agent', 'The export is ready: 940 of the 975 rows came over.')
    ago(1, docs, 'agent', 'The guide is half written.')
    expect(await lines('is my export ready?')).toEqual(['they wrote to Site: "Get the export ready, please."', 'Site wrote to them: "The export is ready: 940 of the 975 rows came over."'])
  })

  it('has no code of what was written, beside the words or around them', async () => {
    ago(2, site, 'agent', `The export needs this:\n\`\`\`sh\nexport ROWS=975\n\`\`\`\n${Array.from({ length: 80 }, (_, i) => `    echo "export row ${i}";`).join('\n')}\nThe export is ready.`)
    const found = (await lines('is my export ready?')).join('\n')
    expect(found).toContain('The export needs this: [code left out]')
    expect(found).not.toMatch(/ROWS|echo/)
  })

  it('is no more than six, the closest: not what has one common word of it', async () => {
    for (let i = 0; i < 20; i++) ago(8 - i / 10, docs, 'agent', `Page ${i} of the guide has a table.`)
    for (let i = 0; i < 9; i++) ago(5 - i / 10, site, 'agent', `Round ${i}: the harbor table counts ${i} boats.`)
    const found = await lines('how many boats are in the harbor table?')
    expect(found).toHaveLength(6)
    expect(found.every((line) => line.includes('harbor table'))).toBe(true)
    expect(found.at(-1)).toContain('Round 8')
  })

  it('is nothing where only the common words of it were written: the one that tells was not', async () => {
    for (let i = 0; i < 90; i++) ago(9 - i / 10, docs, 'agent', `The tests of part ${i} say that it holds.`)
    expect(await lines('what are the soak tests saying?')).toEqual([])
    ago(0, site, 'agent', 'The soak tests run until six.')
    expect(await lines('what are the soak tests saying?')).toEqual(['Site wrote to them: "The soak tests run until six."'])
  })

  it('is what an agent calls theirs first, where they do: "your cover" of "my cover"', async () => {
    for (let i = 0; i < 9; i++) ago(4 - i / 10, docs, 'agent', `The cover of part ${i} is ready to print.`)
    ago(8, site, 'agent', 'Your cover is ready, with the harbor on it.')
    ago(7, site, 'agent', 'Your new cover came back from the printer.')
    const found = await lines('is my cover ready?')
    expect(found.slice(0, 2)).toEqual(['Site wrote to them: "Your cover is ready, with the harbor on it."', 'Site wrote to them: "Your new cover came back from the printer."'])
    expect((await lines('is the cover ready?')).join()).not.toContain('Your')
  })

  it('is what is newer too, however many say "your" of it', async () => {
    for (let i = 0; i < 9; i++) ago(20 - i / 10, site, 'agent', `Your guide went to the printer, try ${i}.`)
    ago(1, site, 'agent', 'Plug the printer in and the new guide goes to it by itself.')
    expect((await lines('when does the guide go to my printer?')).at(-1)).toContain('Plug the printer in')
    expect((await lines('what about my guide and the printer?')).at(-1)).toContain('Plug the printer in')
  })

  it('takes a word of saying for a name where it is one', async () => {
    ago(6, site, 'agent', 'The "tell me more" fix is in.')
    for (let i = 0; i < 9; i++) ago(4 - i / 10, docs, 'agent', `Fix ${i} of the guide is in.`)
    expect((await lines('did you fix the tell me more thing?')).join()).toContain('tell me more')
    expect((await lines('can you tell me about the fix?')).join()).not.toContain('tell me more')
  })

  it('finds a time as it is written, though they say it', async () => {
    ago(5, site, 'agent', 'The trial at 17:15 shows how long the clock takes.')
    for (let i = 0; i < 9; i++) ago(4 - i / 10, docs, 'agent', `Trial ${i}: five pages, fifteen pictures.`)
    expect((await lines('what is the trial at five fifteen about?')).join()).toContain('17:15')
  })

  it('is only of agents they write to, never what one agent wrote to another, nothing older than a week, and each thing once', async () => {
    const other = reader.add('Harbor')
    ago(1, other, 'agent', 'The export of the harbor is ready.')
    ago(1, site, 'other', 'Is the export ready?')
    ago(8 * 24, site, 'agent', 'The export broke.')
    for (let i = 3; i > 0; i--) ago(i, site, 'agent', 'The export is nearly ready.')
    expect(await lines('is the export ready?')).toEqual(['they wrote to Site: "Get the export ready, please."', 'Site wrote to them: "The export is nearly ready."'])
  })

  it('is their own words where they ask what they said themselves, also behind any number of the agents\'', async () => {
    ago(8, site, 'person', 'Lock the door only once the shop is live.')
    for (let i = 0; i < 40; i++) ago(7 - i / 10, site, i % 2 ? 'agent' : 'other', `The lock of the door holds, try ${i}.`)
    for (const heard of ['what did I say about the lock?', 'What did I decide on the lock?', 'mình đã dặn gì về lock?']) expect(await lines(heard)).toEqual(['they wrote to Site: "Lock the door only once the shop is live."'])
  })

  it('is nothing where they name nothing: that is of what was just spoken of', async () => {
    ago(1, site, 'agent', 'It is done, and everybody is ready: no problem left, and nothing to restart. That is important, so it took long.')
    for (const heard of ['is it done yet?', 'what is new today?', 'how is the team?', 'any problems?', 'how long will it take?', 'is that important?', 'did it restart?', 'xong chưa?', 'có vấn đề gì không?']) expect(await lines(heard), heard).toEqual([])
    expect(await lines('was there something to restart?')).toHaveLength(1)
  })

  // "Why?" had nothing beside it, and the model looked it up: 3.9 to 4.4 s of silence in the middle of the answer (2026-12-31).
  it('is of what was just said to them, where they only ask on', async () => {
    ago(3, site, 'agent', 'The opening moved to nine, as the harbor office is shut until then.')
    ago(1, docs, 'agent', 'The guide is half written.')
    const before = 'The opening moved to nine.'
    for (const heard of ['Why?', 'And how?', 'And why was that?', 'Vì sao?', 'Tại sao vậy?']) expect(await lines(heard, before)).toEqual(['Site wrote to them: "The opening moved to nine, as the harbor office is shut until then."'])
    expect(await lines('Is the guide done?', before)).toEqual(['they wrote to Docs: "Write the guide."', 'Docs wrote to them: "The guide is half written."'])
    expect(await lines('Why?', 'Anything else?')).toEqual([])
    // Of two sentences they ask on from the last.
    const long = 'The guide has eleven pages on boats, ropes, sails, anchors, lamps, knots and maps. The opening moved to nine.'
    expect((await lines('Why?', long)).join()).toContain('the harbor office is shut')
    // And these are of something else.
    for (const heard of ['What do you think?', 'What time is it?', 'Is everything okay?']) expect(await lines(heard, before)).toEqual([])
  })

  // "Bakery hasn't asked you anything yet.", of an agent that had asked two things and whose last word was of the first (2026-12-31).
  it('is what one agent asked them lately and all that was said there since, where they want to hear its question', async () => {
    const asked = async (agent: ChiefAgent): Promise<string[]> => (await askedBy(reader, agent.id, { nameOf: ({ name }) => name })).map((line) => line.replace(/^.*? · /, ''))
    ago(4, site, 'agent', 'I begin with the sign.')
    expect(await asked(site)).toEqual([])
    ago(3, site, 'agent', `The sign is written. ${'It names the stand and its hours. '.repeat(60)}Which cookie should it name, walnut or lemon? And plum or teal behind it?`)
    ago(2, site, 'other', 'Is the sign done?')
    ago(2, site, 'person', 'Plum behind it.')
    ago(1, site, 'agent', 'Plum is set behind the sign.')
    const all = await asked(site)
    expect(all).toHaveLength(4)
    expect(all[0]).toMatch(/Which cookie should it name, walnut or lemon\? And plum or teal behind it\?"$/)
    expect(all.slice(1)).toEqual(['another agent or a program wrote to Site: "Is the sign done?"', 'they wrote to Site: "Plum behind it."', 'Site wrote to them: "Plum is set behind the sign."'])
    // The same word answers two questions, and what it asked stands there after any number of steps.
    const two = async (): Promise<string[]> => (await asked(docs)).map((line) => line.replace(/^.*?: /, ''))
    for (const text of ['Shall I paint the gate?', 'Yes.', 'Painted. Shall I delete the old photos too?', 'Yes.']) ago(1, docs, text === 'Yes.' ? 'person' : 'agent', text)
    expect(await two()).toEqual(['"Shall I paint the gate?"', '"Yes."', '"Painted. Shall I delete the old photos too?"', '"Yes."'])
    for (let i = 0; i < 4; i++) { ago(0.8, docs, 'person', `Do step ${i}.`); ago(0.7, docs, 'agent', `Did ${i}.`) }
    // The answer stands there as long as the question does.
    expect((await two()).slice(0, 4)).toEqual(['"Shall I paint the gate?"', '"Yes."', '"Painted. Shall I delete the old photos too?"', '"Yes."'])
    for (let i = 0; i < 9; i++) ago(0.5, docs, 'agent', `Step ${i} is done.`)
    expect(await two()).toEqual(['"Shall I paint the gate?"', '"Yes."', '"Painted. Shall I delete the old photos too?"', '"Yes."', '"Do step 1."', '"Do step 2."', '"Do step 3."', '"Step 6 is done."', '"Step 7 is done."', '"Step 8 is done."'])
  })

  describe('looked up further, where none of that tells it', () => {
    const more = async (heard: string, before = '', given: string[] = []) => (await further(reader, heard, { before, given, nameOf: ({ name }) => name, now: Date.now() })).lines.map((line) => line.replace(/^.*? \u00b7 /, ''))
    it('is what was written of it at any time, and the newest of the agent it is about', async () => {
      ago(9 * 24, docs, 'agent', 'The label is blue: the printer has no other ink.')
      ago(2, site, 'agent', 'It waits for the ink.')
      expect(await more('Why is the label blue?')).toEqual(['Docs wrote to them: "The label is blue: the printer has no other ink."'])
      expect(await more('Why is Site so slow?')).toEqual(['they wrote to Site: "Get the export ready, please."', 'Site wrote to them: "It waits for the ink."'])
      expect(await more('Why?', 'Site has not begun yet.')).toContain('Site wrote to them: "It waits for the ink."')
    })
    // "When are we going on air?" was answered with the last message to Shop, as the line before had named Shop (2027-01-01).
    it('is not of who was named in the line before, where they ask of something else', async () => {
      ago(2, site, 'agent', 'One nickname for the host: Captain.')
      expect(await more('When does the show open?', 'Your last message to Site was at 20:51.')).toEqual([])
      for (const heard of ['And the price?', 'How far along are they?', 'Còn giá vé?']) expect((await more(heard, 'Site has finished the sign.')).join(), heard).toContain('Captain')
      expect((await more('When was that?', 'Your last message to Site was at 20:51.')).join()).toContain('Captain')
    })
    it('is nothing that stood beside it already, and nothing of an agent for another', async () => {
      ago(2, site, 'other', 'The export waits.')
      const given = await beside(reader, 'Is the export ready?', { nameOf: ({ name }) => name, now: Date.now() })
      expect(given).toHaveLength(1)
      expect(await more('Is the export ready?', '', given)).toEqual([])
    })
    it('says where there is no more to be found by other words: they named nothing, and the words of what they had just heard were looked for', async () => {
      const isAll = async (heard: string, before: string) => (await further(reader, heard, { before, given: [], nameOf: ({ name }) => name, now: Date.now() })).isAll
      expect([await isAll('Why?', 'The opening moved to nine.'), await isAll('Why?', 'Good question.'), await isAll('Why is the label blue?', 'The opening moved to nine.'), await isAll('Did Ben like it?', 'The opening moved to nine.')]).toEqual([true, false, false, false])
    })
    it('is no more than a model reads in a moment, the newest of it', async () => {
      for (let i = 0; i < 12; i++) ago(5 - i / 10, site, 'agent', `Round ${i}: ${'the boats are in the harbor and the ropes are dry. '.repeat(12)}`)
      const found = await more('Why is Site so slow?')
      expect(found.join('').length).toBeLessThan(4_000)
      expect(found.at(-1)).toContain('Round 11')
      expect(found.length).toBeGreaterThan(3)
      // However old it is, what has their words stays.
      ago(9 * 24, docs, 'agent', 'Site is slow: its disk is full.')
      expect((await more('Why is Site so slow?')).join()).toContain('its disk is full')
    })
  })

  it('shows of a long report how it begins and where the words stand, not where one of them first comes up', () => {
    const report = `The kitchen is done. ${'More on that below. '.repeat(60)}| Room | Score | | Garden | 51 | | Kitchen | 74 | ${'And more. '.repeat(60)}`
    expect(around(report, 'score kitchen')).toMatch(/^The kitchen is done\. .* … .*\| Room \| Score \| \| Garden \| 51 \| \| Kitchen \| 74 \|.*…$/)
    expect(around(report, 'score kitchen').length).toBeLessThan(800)
  })

  it('shows what an answer came to, though the words they ask with stand below it', async () => {
    ago(2, site, 'agent', `Your new oven is in use since this morning. It bakes 80 of 100 cakes right, and the old one 77. ${'The rest is as it was. '.repeat(20)}One small trial still runs, for questions like "is my oven ready?".`)
    expect((await lines('how did my oven do in the trial?'))[0]).toContain('80 of 100')
  })
})

describe('in a talk', () => {
  let decisions: Decisions, talk: Talk, asked: string[]
  const settle = async (): Promise<void> => { for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done)) }
  const FOUND = 'This is what search finds'
  beforeEach(async () => {
    const dir = folder(), book = new Book(dir), devices = new FakeDevices()
    asked = []
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const session: Session = { ask: async (text) => { asked.push(text); return { text: '<say>[calm] So it is.</say>', tokens: 1, run: { out: '<say>[calm] So it is.</say>', ms: 1 } } }, close: async () => {} }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {} })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const says = async (text: string): Promise<string> => {
    talk.line({ touch: 'talk' })
    talk.line({ heard: { id: `v${asked.length}`, text, ms: 900 } })
    await settle()
    return asked.at(-1) ?? ''
  }

  it('stands right before what they said', async () => {
    ago(3, site, 'agent', 'The export is ready: 940 of the 975 rows came over.')
    const given = await says('how did my export go?')
    expect(given).toContain(FOUND)
    expect(given.lastIndexOf('940 of the 975')).toBeGreaterThan(given.indexOf(FOUND))
    expect(given.lastIndexOf('They said: "how did my export go?"')).toBeGreaterThan(given.lastIndexOf('940 of the 975'))
  })

  // "Mail only gave the price; it hasn't said why.", of a plan that Mail had called more than they need (2026-12-31).
  it.each([['Why not the bigger plan for the letters?', true], ['How come the bigger plan is not taken?', true], ['Sao không lấy the bigger plan?', true], ['Take the bigger plan, có sao không?', false], ['What does the bigger plan cost?', false]])('what speaks for it is the reason, also where nobody calls it one: "%s"', async (heard, is) => {
    ago(1, site, 'agent', 'The bigger plan for the letters is $49 a month; the free one is enough for now.')
    const given = await says(heard)
    expect(given).toContain(FOUND)
    expect(given.includes('nobody calls it the reason')).toBe(is)
  })

  it('is what the one asked whose question they want to hear, where no card is open for it', async () => {
    ago(3, site, 'agent', 'The sign is written. Which cookie should it name, walnut or lemon? And plum or teal behind it?')
    ago(2, site, 'person', 'Plum behind it.')
    ago(1, site, 'agent', 'Plum is set behind the sign.')
    const given = await says("Read me Site's question.")
    expect(given).toContain('walnut or lemon')
    // What they answered already is no question of its any more.
    expect(given).toMatch(/They said: "Read me Site's question\."\nThat is: what does it still need from them\?/)
    expect(await says('How is Site doing?')).not.toContain('what does it still need from them')
  })

  it('also where they ask Chief whether it did it', async () => {
    ago(1, site, 'agent', 'The page is updated, with the three pictures.')
    expect(await says('did you update the page with the pictures?')).toContain('with the three pictures')
  })

  it.each(['how are you today?', 'tell me a joke', 'you must be tired'])('not beside "%s"', async (heard) => {
    ago(1, site, 'agent', 'A joke for tired people, today: how are you?')
    expect(await says(heard)).not.toContain(FOUND)
  })
})
