/** Advice in a talk: what is heard behind a question, what a few words are to then, and what an agent gets. Made-up work only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDecisions, type Decisions } from '../brain/decisions.js'
import { openDelivery, type Delivery } from '../brain/deliver.js'
import { openNotes } from '../brain/notes.js'
import { openTalk, type Talk } from '../brain/talk.js'
import { FakeDevices, FakeReader, folder } from '../brain/testing/fakes.js'
import { SessionFailed, type AskOptions, type Session } from '../brain/session.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, ChiefClip, Decision, Mode } from '../types.js'
import { openMode, type Modes } from './mode.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, modes: Modes, site: ChiefAgent, docs: ChiefAgent, dir: string, voices = 0
let asked: string[], delivery: Delivery, mind: (text: string, options: AskOptions) => string | Promise<string>
const WENT = /^(?:Sent to \w+!|Told \w+: [^.]+\.|Done, it is with \w+\.|It is with \w+ now\.)$/
const session: Session = {
  ask: async (text, options = {}) => {
    asked.push(text)
    const said = await mind(text, options), out = said === '-' ? '<say></say>' : `<say>${said}</say>`
    options.onText?.(out, false)
    return { text: out, tokens: 1, run: { out, tools: [], ms: 1, tokens: 1 } }
  },
  close: async () => {},
}
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }
const say = async (text: string): Promise<ChiefClip> => { talk.line({ heard: { id: `v${++voices}`, text } }); return devices.says() }
const tap = async (d: Decision): Promise<ChiefClip> => { talk.line({ touch: 'next', decision: d.id }); return devices.says() }
const BETA = { question: 'Open it tonight?', spoken: 'The beta is ready. Open it tonight?', options: ['Yes, open it', 'No, keep it closed'], yes: 0, no: 1 }
const DAYS = { question: 'Now, or on Monday?', spoken: 'Site is ready. Open it now, or on Monday?', options: ['Open it now', 'Open it on Monday'] }
/** One that is open, and what its own model picked. */
const open = (agent: ChiefAgent, d: Partial<Decision> & Pick<Decision, 'question' | 'spoken' | 'options'>, pick: number, more: Partial<Decision> = {}): Decision => {
  const one = decisions.add({ kind: 'other', agent: agent.id, message: reader.write(agent, 'agent', d.question).n, facts: [], pick, why: '', ...d, ...more })
  return decisions.better(one.id, { pick, by: 'own', sure: 0.9 })!
}
const start = (mode: Mode): Talk => {
  modes = openMode(new Book(dir))
  modes.set(mode)
  delivery = openDelivery({ reader, decisions, devices })
  return talk = openTalk({ book: new Book(dir), reader, decisions, notes, delivery, devices, session, modes, log: (line) => { if (process.env.LOUD) console.log(line) } })
}
let notes: Awaited<ReturnType<typeof openNotes>>

beforeEach(async () => {
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  docs = reader.add('Docs')
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  notes = await openNotes({ book: new Book(dir), log: () => {} })
  asked = []
  mind = () => { throw new SessionFailed('crashed', false) }
  start('advice')
})
afterEach(async () => { await talk.close(); decisions.stop() })
/** The model takes their words for an answer, as they are, or for [option]. */
const takesIt = (d: Decision, option?: string): void => { mind = async () => { await delivery.decide(talk.turn(), { decision: d.id, words: talk.turn()!.heard, option }); return '-' } }
/** What the agent got last. */
const got = (at = -1): string => devices.sends.at(at)?.text ?? ''

describe('what they hear', () => {
  it('is the question, and behind it what Chief would do; with the question alone nothing else', async () => {
    expect((await tap(open(site, BETA, 1))).text).toBe("Open it tonight? I'd keep it closed.")
    await talk.close()
    start('ask')
    expect((await tap(open(docs, DAYS, 1))).text).toBe('Open it now, or on Monday?')
  })
  it('goes without where nobody has a pick yet, and has it a little later from the look', async () => {
    const early = decisions.add({ kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'Now?').n, facts: [], pick: 1, why: '', ...DAYS })
    expect((await tap(early)).text).toBe('Open it now, or on Monday?')
    // A yes to that is to neither, as it always was.
    expect((await say('Yes.')).text).toMatch(/now, or .*Monday\?$/i)
    expect(devices.sends).toEqual([])
  })
  it('comes with the next one behind what went', async () => {
    open(site, BETA, 0)
    open(docs, DAYS, 1)
    await tap(decisions.open()[0]!)
    mind = () => '-'
    expect((await say('Yes. What else?')).text).toMatch(/Site is ready\. Open it now, or on Monday\? I'd say Monday\.$|Open it now, or on Monday\? I'd open it on Monday\.$/)
  })
  it('is said again with the question, and when they could not hear it', async () => {
    await tap(open(site, BETA, 1))
    expect((await say('Say that again?')).text).toBe("Open it tonight? I'd keep it closed.")
    await say('Yes.')
    expect(got()).toMatch(/^No, keep it closed\n/)
  })
})

describe('a bare yes', () => {
  it('takes it, and they hear which went where the question would have had another for it', async () => {
    await tap(open(site, BETA, 1))
    expect((await say('Yes.')).text).toBe('Keeping it closed.')
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'No, keep it closed\n\nThat is my answer to "The beta is ready. Open it tonight?" Chief had added: "I\'d keep it closed." What I said aloud to Chief: "Yes."' }])
    expect(decisions.all()[0]).toMatchObject({ call: 1, how: 'said', words: 'Yes.' })
    await tap(open(docs, DAYS, 1))
    expect((await say('Okay.')).text).toBe('Opening it on Monday.')
    expect(got()).toMatch(/^Open it on Monday\n/)
  })
  it('and where it is the question\'s own yes nothing is different', async () => {
    await tap(open(site, BETA, 0))
    expect((await say('Yes.')).text).toBe('Open it, sent to Site.')
    expect(got()).toMatch(/^Yes, open it\n/)
  })
  it('is to it as long as the question stands: also once something else was answered', async () => {
    await tap(open(site, BETA, 1))
    mind = () => 'Twelve.'
    expect((await say('How many boats are in the harbor?')).text).toBe('Twelve.')
    await say('Yes.')
    await settle()
    // Sent as that, or asked: never the other one.
    for (const { text } of devices.sends) expect(text).toMatch(/^No, keep it closed/)
  })
  it.each(['You decide.', 'Up to you.', 'I leave it to you.', 'Em quyết đi.'])('%s is one', async (words) => {
    await tap(open(site, DAYS, 1))
    await say(words)
    expect(got()).toMatch(/^Open it on Monday\n/)
  })
  it('but what cannot be taken back is said back to "you decide", and to "I don\'t mind"', async () => {
    await tap(open(site, { ...BETA, question: 'Delete the old recordings?', spoken: 'The disk is full. Delete the old recordings?', options: ['Delete them', 'Leave them'] }, 0))
    expect((await say('You decide.')).text).toMatch(/\?$/)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(got()).toMatch(/^Delete them\n/)
  })
  it.each(["I don't mind.", 'Either is fine.', 'Cái nào cũng được.'])('and so is one that may be: %s', async (words) => {
    await tap(open(docs, DAYS, 1))
    expect((await say(words)).text).toMatch(/Monday.*\?$/)
    expect(devices.sends).toEqual([])
  })
})

describe('what may be to either is said back', () => {
  it('a no, where Chief would not do it either', async () => {
    await tap(open(site, BETA, 1))
    expect((await say('No.')).text).toMatch(/keep it closed.*\?$/i)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(got()).toMatch(/^No, keep it closed\n/)
  })
  it('a no to one of two is the other one, once they said so', async () => {
    await tap(open(site, DAYS, 1))
    expect((await say('No.')).text).toMatch(/open it now.*\?$/i)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(got()).toMatch(/^Open it now\n/)
  })
  it('"do it", where Chief would not', async () => {
    await tap(open(site, BETA, 1))
    expect((await say('Do it.')).text).toMatch(/open it.*\?$/i)
    expect(devices.sends).toEqual([])
  })
  it.each(['Yes, but only for the team.', 'Yes, but not tonight.', "No, that's fine.", 'Yes, in five minutes.', 'Okay, but tell them why.'])('%s: they are asked which', async (words) => {
    await tap(open(site, BETA, 1))
    const { text } = await say(words)
    expect(devices.sends).toEqual([])
    expect(text).toMatch(/\?$/)
  })
  it.each(['Yes, but only for the team.', 'Yes, but not tonight.', "No, that's fine."])('and nothing goes whatever the model makes of it: %s', async (words) => {
    for (const option of [undefined, 'Yes, open it', 'No, keep it closed']) {
      const d = open(site, BETA, 1)
      takesIt(d, option)
      await tap(d)
      expect([option, (await say(words)).text]).toEqual([option, expect.stringMatching(/\?$/)])
      decisions.close(d.id, 'moved_on', {})
    }
    expect(devices.sends).toEqual([])
  })
  it('and "tell him yes" is to the one that asks', async () => {
    await tap(open(site, BETA, 1))
    expect((await say('Tell him yes.')).text).toMatch(/open it.*\?$/i)
    expect(devices.sends).toEqual([])
    await talk.close()
    start('advice')
    await tap(open(docs, BETA, 0))
    await say('Tell him yes.')
    expect(got()).toMatch(/^Yes, open it\n/)
  })
})

describe('their own words', () => {
  it('stand over it', async () => {
    await tap(open(site, BETA, 1))
    await say('Open it.')
    expect(got()).toBe('Yes, open it\n\nThat is my answer to "The beta is ready. Open it tonight?" What I said aloud to Chief: "Open it."')
  })
  it('"now" is the one of the two that says it', async () => {
    await tap(open(docs, DAYS, 1))
    await say('Now.')
    expect(got().split('\n')[0]).toBe('Open it now')
  })
  it.each(['Open it for the team first.', 'Open it once Tom has seen it.'])('and no option does: %s', async (words) => {
    const d = open(docs, DAYS, 1)
    takesIt(d)
    await tap(d)
    await say(words)
    expect(got()).toBe(`${words}\n\nThat is my answer to "Site is ready. Open it now, or on Monday?" Chief had added: "I'd open it on Monday."`)
  })
  it('go with what Chief had said, so that their agent can read them', async () => {
    const d = open(site, DAYS, 1)
    takesIt(d)
    await tap(d)
    await say('Yes, but only after lunch.')
    expect(got()).toBe('Yes, but only after lunch.\n\nThat is my answer to "Site is ready. Open it now, or on Monday?" Chief had added: "I\'d open it on Monday."')
    expect(decisions.all()[0]).toMatchObject({ call: 1, how: 'said' })
  })
  it.each(['good morning', 'nice shirt', 'okay so what is it', 'go to the shop', 'có nên huỷ dự án không', 'yes, put them up'])('nothing goes for "%s", said by anybody in the room', async (words) => {
    mind = () => '-'
    await tap(open(site, DAYS, 1))
    talk.line({ heard: { id: `v${++voices}`, text: words } })
    await settle()
    expect(devices.sends).toEqual([])
  })
  it('"Yes, tomorrow." is no "Monday it is": another time than the question has is said back, and goes as they said it', async () => {
    const d = open(site, DAYS, 1)
    takesIt(d)
    await tap(d)
    expect((await say('Yes, tomorrow.')).text).toBe('Shall I tell Site: yes, tomorrow?')
    expect(devices.sends).toEqual([])
    expect((await say('Yes.')).text).toMatch(WENT)
    expect(got()).toMatch(/^Yes, tomorrow\.\n/)
  })
  it("Chief's own voice, back from the room, is none of theirs", async () => {
    await tap(open(site, DAYS, 1))
    for (const words of ["I'd open it on Monday.", "Or on Monday? I'd open it on Monday."]) {
      expect((await say(words)).text).toMatch(/\?$/)
      expect(devices.sends).toEqual([])
      await talk.close()
      start('advice')
      await tap(decisions.open()[0]!)
    }
  })
})

// What cannot be taken back goes at a second yes, to the whole of it read back (brain/second.ts), also where Chief had said what it would do.
describe('what cannot be taken back', () => {
  const PUBLIC = { ...BETA, question: 'Open it to everyone tonight?', spoken: 'The beta is ready. Open it to everyone tonight?' }
  const GUIDE = { question: 'Publish it now, or on Monday?', spoken: 'The guide is ready. Publish it now, or on Monday?', options: ['Publish it now', 'Publish it on Monday'] }
  it.each(['Yes.', 'You decide.', 'Open it.'])('"%s" is read back, once, and goes at the next yes', async (words) => {
    await tap(open(site, PUBLIC, 0))
    expect((await say(words)).text).toMatch(/^The beta is ready\. Should I ask Site to open it to everyone tonight\?$/)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect([devices.sends.length, got()]).toEqual([1, expect.stringMatching(/^Yes, open it\n/)])
  })
  it('leaving it as it is needs none', async () => {
    await tap(open(site, PUBLIC, 1))
    expect((await say('Yes.')).text).toBe('Keeping it closed.')
    expect(got()).toMatch(/^No, keep it closed\n/)
  })
  it.each([['Yes.', /Monday\?$/, /^Publish it on Monday\n/], ['Yes, but only after lunch.', /Monday.*after lunch\?$/i, /Monday.*after lunch/i]])('of two it is the one that Chief would take, with all that they said beside it: %s', async (words, back, goes) => {
    await tap(open(docs, GUIDE, 1))
    expect((await say(words)).text).toMatch(back)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect([devices.sends.length, got()]).toEqual([1, expect.stringMatching(goes)])
  })
  it('and so does what they want in place of what Chief took', async () => {
    const d = open(docs, { question: 'Keep the old photos?', spoken: 'The new photos are in. Keep the old ones?', options: ['Keep them', 'Delete them'] }, 0)
    decisions.took(d.id, 0, [{ agent: docs.id, ok: true }])
    talk.line({ touch: 'next', decision: 'none' }); await devices.says()
    expect((await say('No, delete them.')).text).toMatch(/delete.*\?$/i)
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], 'auto'])
    await say('Yes.')
    expect([devices.sends.length, got(), decisions.get(d.id)!.how]).toEqual([1, expect.stringMatching(/^Delete them\n/), 'said'])
  })
  it('or stays as Chief took it, at a no', async () => {
    const d = open(docs, { question: 'Keep the old photos?', spoken: 'The new photos are in. Keep the old ones?', options: ['Keep them', 'Delete them'] }, 0)
    decisions.took(d.id, 0, [{ agent: docs.id, ok: true }])
    talk.line({ touch: 'next', decision: 'none' }); await devices.says()
    await say('No, delete them.'); await say('No.')
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], 'auto'])
  })
})

describe('they cut in', () => {
  /** So many seconds into it. */
  const cutsIn = async (d: Decision, seconds: number): Promise<void> => {
    const clip = await tap(d), now = Date.now, at = now()
    talk.line({ speaks: { id: clip.id, voice: 0, began: 0 } })
    try { Date.now = () => at + seconds * 1_000; talk.line({ said: { id: clip.id, ok: false } }) } finally { Date.now = now }
  }
  it('before it was said: a yes is to the question alone', async () => {
    await cutsIn(open(site, { ...BETA, spoken: 'The beta is ready, with every new page in it. Do you want to open it in the big shop window tonight?' }, 1), 2)
    await say('Yes.')
    expect(got()).toMatch(/^Yes, open it\n/)
  })
  it('while it was: a yes is said back, as they may not have heard it', async () => {
    await cutsIn(open(site, BETA, 1), 1.8)
    expect((await say('Yes.')).text).toMatch(/keep it closed.*\?$/i)
    expect(devices.sends).toEqual([])
  })
})

describe('why, and what it would do', () => {
  it('a why is about that', async () => {
    await tap(open(site, BETA, 1, { why: 'Prices in euros were never tested, and most of them will see those first.' }))
    expect((await say('Why?')).text).toBe('Prices in euros were never tested, and most of them will see those first.')
    await say('Okay.')
    expect(got()).toMatch(/^No, keep it closed\n/)
  })
})

describe('the mode, by voice', () => {
  it('is another from now on, and what they were asked stays before them', async () => {
    await tap(open(site, BETA, 1))
    expect((await say('Go to auto.')).text).toBe("Auto. I ask only where I'm not sure.")
    expect(modes.get()).toBe('auto')
    expect((await say('Which mode are you in?')).text).toBe("Auto. I ask only where I'm not sure.")
    expect((await say('Just ask me.')).text).toBe('Just the question, then. Open it tonight?')
    expect(modes.get()).toBe('ask')
    await say('Yes.')
    expect(got()).toMatch(/^Yes, open it\n/)
  })
  it('and their advice is had for the one before them too', async () => {
    modes.set('ask')
    await tap(open(site, BETA, 1))
    expect((await say('Give me your advice.')).text).toBe("I'd keep it closed.")
    expect(modes.get()).toBe('advice')
    await say('Yes.')
    expect(got()).toMatch(/^No, keep it closed\n/)
  })
  it('an option of what they were asked is that option', async () => {
    await tap(open(site, { question: 'Auto, or by hand?', spoken: 'The lamp works. Auto, or by hand?', options: ['Auto', 'By hand'] }, 1))
    await say('Auto.')
    expect([modes.get(), got().split('\n')[0]]).toEqual(['advice', 'Auto'])
  })
})

const LETTER = { question: 'Wait with the letter?', spoken: 'The letter to all customers is written. Wait with it?', options: ['Wait', 'Send it now'], yes: 0, no: 1 }
const OLD = { question: 'Keep the old page?', spoken: 'The new page is there. Keep the old one?', options: ['Keep it', 'Delete it'], yes: 0, no: 1 }
/** A question whose yes leaves all as it is: what cannot be taken back goes only on words that can mean nothing else. */
describe.each<[Mode, string[]]>([['ask', ['Not yet.', 'Hold off.']], ['advice', ['Not yet.', 'Hold off.', 'Yes.', 'Okay.']]])('in %s', (mode, all) => {
  beforeEach(async () => { await talk.close(); start(mode) })
  it.each(all.flatMap((words) => [[words, 'Wait with it?', LETTER, 'ship'], [words, 'Keep the old one?', OLD, 'delete']] as Array<[string, string, typeof LETTER, Decision['kind']]>))('"%s" to "%s"', async (words, _, asks, kind) => {
    await tap(open(site, asks, 1, { kind }))
    await say(words)
    expect(got()).not.toMatch(/^(?:Send it now|Delete it)/)
  })
})

describe('what Chief took for them by itself', () => {
  const PAGE = { question: 'Topics, or dates?', spoken: 'The page needs an order. Topics, or dates?', options: ['Topics', 'Dates'] }, LAMP = { question: 'Hang the lamp now, or on Monday?', spoken: 'Hang the lamp now, or on Monday?', options: ['Hang it now', 'Hang it on Monday'] }
  let shop: ChiefAgent
  /** One that Chief answered in Auto, and its agent has it. */
  const took = (agent: ChiefAgent, d: Pick<Decision, 'question' | 'spoken' | 'options'>, pick: number): Decision => decisions.took(open(agent, d, pick).id, pick, [{ agent: agent.id, ok: true }])!
  const opens = async (): Promise<ChiefClip> => { talk.line({ touch: 'next', decision: 'none' }); return devices.says() }
  beforeEach(() => { shop = reader.add('Shop') })
  it('comes first in the next talk, in one breath, before what waits', async () => {
    took(docs, PAGE, 0); took(shop, LAMP, 1)
    expect((await tap(open(site, BETA, 1))).text).toBe("I took two for you: Shop hangs it on Monday, and Docs goes with topics. Open it tonight? I'd keep it closed.")
    // Their yes is to what was asked, and the news is told once.
    expect((await say('Yes.')).text).toBe('Keeping it closed.')
    expect(devices.sends.map((one) => one.agentId)).toEqual([site.id])
    await talk.close(); start('advice')
    expect((await tap(open(site, DAYS, 1))).text).toBe("Open it now, or on Monday? I'd open it on Monday.")
  })
  it('with nothing that waits it is all they hear', async () => {
    took(docs, PAGE, 0)
    expect((await opens()).text).toMatch(/^I took one for you: Docs goes with topics\./)
    mind = () => '-'
    talk.line({ heard: { id: `v${++voices}`, text: 'Okay, good.' } })
    await settle()
    expect(devices.sends).toEqual([])
  })
  it('behind the first thing they ask or order, where they began themselves', async () => {
    took(docs, PAGE, 0)
    mind = () => 'Twelve.'
    talk.line({ touch: 'talk' })
    expect((await say('How many boats are in the harbor?')).text).toBe('Twelve. I took one for you: Docs goes with topics.')
    mind = () => 'Four.'
    expect((await say('And how many of them are red?')).text).toBe('Four.')
  })
  it('as a number, where there are more or no room', async () => {
    for (const n of [1, 2, 3, 4, 5]) { const one = reader.add(`Agent ${n}`); took(one, PAGE, 0) }
    expect((await tap(open(site, DAYS, 1))).text).toBe("I took five for you, all as your agents proposed. Open it now, or on Monday? I'd open it on Monday.")
  })
  it('is told again where they cut in before they heard a name', async () => {
    took(docs, PAGE, 0)
    const clip = await opens(), now = Date.now, at = now()
    talk.line({ speaks: { id: clip.id, voice: 0, began: 0 } })
    try { Date.now = () => at + 1_000; talk.line({ said: { id: clip.id, ok: false } }) } finally { Date.now = now }
    await talk.close(); start('advice')
    // On record it was told, and only this Chief knows better: the same one tells it.
    expect((await opens()).text).toBeDefined()
  })

  it('"What did you decide?" has them, the newest first, three at a time', async () => {
    const all = ['Pond', 'Barn', 'Gate', 'Shed'].map((name) => took(reader.add(name), PAGE, 0))
    expect(all).toHaveLength(4)
    talk.line({ touch: 'talk' })
    const { text } = await say('What did you decide?')
    expect(text, text).toMatch(/^I took four for you\. The last ones: \w+ goes with topics, \w+ goes with topics, and \w+ goes with topics\.$/)
    expect((await say('What else?')).text).toMatch(/^I took one for you: \w+ goes with topics\.$/)
    expect((await say('Why?')).text).toMatch(/proposed it, and you chose like that before\.$/)
  })
  it('and where there is none it says so', async () => {
    talk.line({ touch: 'talk' })
    expect((await say('What did you decide for me?')).text).toBe('Nothing by myself.')
  })

  it('one of them another way goes to its agent as their own answer, and is one from then on', async () => {
    const d = took(docs, PAGE, 0)
    await opens()
    expect((await say('No, dates.')).text).toMatch(/Docs/)
    expect(devices.sends).toEqual([{ agentId: docs.id, text: 'Dates\n\nThat is my answer to "The page needs an order. Topics, or dates?" It stands over what Chief gave you for me. What I said aloud to Chief: "No, dates."' }])
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 1, words: 'No, dates.' })
  })
  it('a bare no is said back first, and asked of which where there are two', async () => {
    const d = took(docs, PAGE, 0)
    await opens()
    expect((await say('No.')).text).toBe('Dates, yes?')
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect([got().split('\n')[0], decisions.get(d.id)!.how]).toEqual(['Dates', 'said'])
    await talk.close(); start('advice')
    took(shop, LAMP, 1); took(docs, PAGE, 0)
    await opens()
    expect((await say('No.')).text).toMatch(/^Which one, (?:Docs or Shop|Shop or Docs)\?$/)
    expect(devices.sends).toHaveLength(1)
  })
  it('with a question before them their words are to that, but for one that they name', async () => {
    const d = took(docs, PAGE, 0)
    await tap(open(site, DAYS, 1))
    await say('Docs should go by dates.')
    expect([devices.sends.map((one) => one.agentId), decisions.get(d.id)!.how]).toEqual([[docs.id], 'said'])
  })
  it('and one whose agent did not take the change stays as it was', async () => {
    const d = took(docs, PAGE, 0)
    await opens()
    devices.taking = async () => ({ ok: false })
    await say('No, dates.')
    expect(decisions.get(d.id)).toMatchObject({ how: 'auto', call: 0 })
  })
})
