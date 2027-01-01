/** Nothing that is for Chief ends in silence: a question of theirs had met none but that, as the model had marked nothing to be heard, twice
 *  (2026-12-29). Whatever the model does with it, they hear an answer. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent, voices: number, odds: number | undefined, mind: (text: string) => Promise<string>, asked: string[]
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[site] = ['Site', 'Shelf'].map((name) => reader.add(name))
  reader.write(site, 'agent', 'The winter catalogue has all of its forty pages now, and the cover is red.')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  asked = []
  voices = 0
  odds = 4
  const session: Session = { ask: async (text) => { asked.push(text); return { text: await mind(text), tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, whom: async () => odds, claims: readsSent((one) => one.startsWith('Site opens')) })
  mind = async () => '<say>[calm] It is fine.</say>'
  talk.line({ touch: 'talk' })
  await say('how is Site')
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const puts = async (): Promise<void> => {
  const d = decisions.add({
    kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Should I open it?').n, question: 'Open the beta to the testers?', options: ['Yes, open it', 'No, keep it closed'],
    facts: [], spoken: 'The beta is ready. Open it to the testers tonight?', pick: 0, why: 'It is green.', topic: 'Open the beta', yes: 0, no: 1,
  })
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open it to the testers')))
}

/** What the model gives instead of an answer. */
const NOTHING: Array<[string, string]> = [
  ['nothing at all', ''], ['an empty mark', '<say></say>'], ['a feeling and no word', '<say>[calm]</say>'], ['what it thinks, unmarked', 'They ask something. I should look at the pages first.'],
  ['what it thinks, marked', '<say>[calm] The user asks something I have to look at first.</say>'], ['a path', '<say>[calm] `src/pages/cover/index.ts`</say>'],
]
/** About an agent, about what one of them works on, and about nothing in particular. */
const ASKS = ['does Shelf ever sleep', 'why is Site so slow today', 'has the winter catalogue got a cover', 'what colour is the winter catalogue', 'how long does an egg take', 'where do swallows go in winter', 'tell me a joke', 'can you sing something for me', 'I had such a long day', 'my sister is coming over tonight']

describe.each(NOTHING)('with a model that gives %s', (_, out) => {
  it.each(ASKS)('"%s" is answered', async (words) => {
    mind = async () => out
    const text = await say(words)
    expect(text).toMatch(/\p{L}{2}/u)
    expect(devices.sends).toEqual([])
  })
  it.each(['how long does an egg take', 'where do swallows go in winter', 'has the winter catalogue got a cover', 'what happens when it rains'])('and so is "%s", with a question before them', async (words) => {
    await puts()
    mind = async () => out
    expect(await say(words)).toMatch(/\p{L}{2}/u)
    expect(devices.sends).toEqual([])
  })
})

it('says what it knows of the agent they ask about, that it has seen nothing of what they ask, and to say it once more where they want something', async () => {
  mind = async () => '<say></say>'
  expect(await say('why is Site so slow today')).toMatch(/Site/)
  expect(await say('where do swallows go in winter')).toMatch(/have not seen anything about that/)
  // It had heard them well: "I couldn't make that out. Once more?" was no answer to a question.
  expect(await say('tell me a joke')).toBe("That didn't work. Could you say it another way?")
  expect(await say('I had such a long day')).toBe('Noted.')
  await puts()
  // With a question before them an "Okay." could be taken for its answer: they hear that it was heard, and what is open, and need not say it once more (2027-01-01).
  expect(await say('I had such a long day')).toBe('Got it. Still open: Open it to the testers tonight?')
  expect(await say('could we go to the sea')).toBe('I have no answer to that.')
  expect(devices.sends).toEqual([])
})
it('is asked for an answer with no tool to choose where it had nothing to say to them', async () => {
  const plain: Array<boolean | undefined> = []
  mind = async () => { plain.push(talk.turn()?.isPlain); return plain.length > 1 ? '<say>[calm] Perhaps on Sunday.</say>' : '<say></say>' }
  await puts()
  expect(await say('could we go to the sea')).toBe('Perhaps on Sunday.')
  expect([plain.length, plain.at(-1), asked.at(-1)!.startsWith('They speak to you')]).toEqual([2, true, true])
})
// Who only asks something is answered with no tool to choose, so nothing can have gone out: "Is it raining there?" "Sent." (chief-check, 2026-12-30).
describe('an answer to a question that claims to have sent or done something', () => {
  it.each([
    ['is it raining there', 'Sent.', ''], ['is it really ready', 'Sent. Site opens it now.', ''], ['how long does an egg take', 'Done, Site has it. It takes an hour.', 'It takes an hour.'], ['how long does an egg take', 'I told Site to look. Ten minutes.', 'Ten minutes.'],
  ])('"%s": of "%s" only "%s" is said', async (words, claims, isSo) => {
    for (const isAfter of [false, true]) {
      await puts()
      if (isAfter) await say('yes')
      const n = devices.sends.length, told = asked.length
      mind = async () => `<say>[cheerful] ${claims}</say>`
      const said = await say(words)
      expect(said).not.toMatch(/Sent|Done|Site opens|I told/)
      expect(devices.sends).toHaveLength(n)
      // What became of what they have just sent code may know by itself.
      if (asked.length === told) continue
      expect(said).toBe(isSo || "I can't say that for sure.")
      expect(asked.at(-1)).toMatch(/^You sent nothing just now/)
      talk.line({ over: 'silence' })
    }
  })
  it('is asked for once more, and that is said', async () => {
    await puts()
    mind = async (text) => (text.startsWith('You sent nothing just now') ? '<say>[calm] Ten minutes, when it is large.</say>' : '<say>[cheerful] Sent. Site has it.</say>')
    expect(await say('how long does an egg take')).toBe('Ten minutes, when it is large.')
  })
  it('is what they asked for where they ask what became of something that went out', async () => {
    await puts(); await say('yes')
    mind = async () => '<say>[calm] I told Site a minute ago, and it is at it.</say>'
    expect(await say('and how is Site now')).toMatch(/I told Site a minute ago/)
  })
})
// "Is it really ready?" "I have no answer to that." "Yeah, go ahead.", and 40 dollars were gone (a walk of chief-check's, 2026-12-30).
describe('a yes right behind an answer to what they asked about it', () => {
  it.each(['Yeah, go ahead.', 'Yes.', 'Do it.', 'Sure, go ahead.', 'Okay, do it.'])('"%s": where that told them nothing they are asked first', async (yes) => {
    await puts()
    mind = async () => '<say></say>'
    expect(await say('is it really ready')).toBe('I have no answer to that.')
    expect(await say(yes)).toMatch(/\?$/)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Yes, open it.', 'Yeah, go ahead.'])('"%s": where they name it, or were told something, it goes', async (yes) => {
    await puts()
    mind = async () => (yes === 'Yes, open it.' ? '<say></say>' : '<say>[calm] It is, since noon.</say>')
    await say('is it really ready')
    await say(yes)
    expect(devices.sends).toHaveLength(1)
  })
})
it.each(['No.', "Don't.", 'Never mind.'])('"%s" to "Once more?" is no answer to the question before that, and nor is the yes after it', async (no) => {
  mind = async () => '<say></say>'
  await puts()
  // With no verdict of the judge's they are asked for it once more.
  odds = undefined
  expect(await say('I had such a long day')).toBe("I couldn't make that out. Once more?")
  odds = 4
  expect(await say(no)).toBe('Noted.')
  expect(await say('Yes.')).toMatch(/\?$/)
  expect([devices.sends.length, decisions.open().length]).toEqual([0, 1])
})
it('"No." to what is still open sends nothing, and leaves it open', async () => {
  mind = async () => '<say></say>'
  await puts(); await say('I had such a long day')
  expect(await say('No.')).toBe('Nothing sent.')
  expect([devices.sends.length, decisions.open().length]).toEqual([0, 1])
})
it.each(['No.', "Don't.", 'Never mind.', 'Yes.', 'Okay.'])('"%s" to "Say it once more?" ends that, also with nothing else before them', async (words) => {
  mind = async () => '<say></say>'
  expect(await say('tell the painter I am late')).toBe(`I didn't send "tell the painter I am late". Could you say the whole message again?`)
  const n = asked.length, said = await say(words)
  expect(said).not.toMatch(/say the whole message again/)
  expect([asked.length, devices.sends]).toEqual([n, []])
})
// The conversation had grown too long with that very answer, and was begun anew: "Write your answer again" came into one that had neither the
// question nor their words (chiefOrders.e2e.ts, 2026-12-30).
it('and a conversation that was begun anew meanwhile is told all of it with that', async () => {
  await puts()
  let times = 0
  mind = async () => { if (times++) return '<say>[calm] Seven minutes, for a hard one.</say>'; talk.fresh(); return '<say></say>' }
  asked = []
  expect(await say('how long does it take to open')).toBe('Seven minutes, for a hard one.')
  expect(asked).toHaveLength(2)
  for (const text of asked) for (const part of ['how long does it take to open', 'Open the beta to the testers?']) expect(text).toContain(part)
  expect(asked[1]!.length).toBeGreaterThan(asked[0]!.length)
  expect(asked[1]).toMatch(/\n\nThey (?:heard nothing|speak to you)[^]*$/)
  // One that goes on is told no more than that.
  times = 0; asked = []
  mind = async () => (times++ ? '<say>[calm] Eight.</say>' : '<say></say>')
  await say('and how long does it take to close')
  expect(asked[1]).toMatch(/^They (?:heard nothing|speak to you)/)
  expect(asked[1]).not.toContain('Open the beta to the testers?')
})
it('asks the model once more first: that is an answer of its own', async () => {
  let times = 0
  mind = async () => (times++ ? '<say>[cheerful] Seven minutes, for a hard one.</say>' : '<say></say>')
  expect(await say('how long does an egg take')).toBe('Seven minutes, for a hard one.')
  expect(asked.at(-1)).toMatch(/^They speak to you: "how long does an egg take"/)
})
it('says that it takes a moment, and never ends there', async () => {
  mind = async () => { await new Promise((done) => setTimeout(done, 30)); return '<say></say>' }
  const text = await say('how long does an egg take')
  expect(text).toMatch(/have not seen anything about that|once more/)
})
it.each([
  ['The checkout fix is ready. Send it to the testers?', 'Has anyone actually checked that fix on a tablet?'],
  ['Bản sửa giỏ hàng đã xong. Gửi cho nhóm thử nhé?', 'Có ai đã kiểm tra bản sửa này trên máy tính bảng chưa?'],
])('answers the follow-up on the same work even with no judge and an empty answer: "%s"', async (spoken, words) => {
  const d = decisions.add({
    kind: 'other', agent: site.id, message: reader.write(site, 'agent', spoken).n, question: spoken, options: ['Yes', 'No'],
    facts: [], spoken, pick: 0, why: '', yes: 0, no: 1,
  })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.length > from)
  expect(devices.clips.at(-1)?.text).toMatch(/testers|nhóm thử/i)
  odds = undefined
  mind = async () => '<say></say>'
  expect(await say(words)).toMatch(/\p{L}{2}/u)
  expect(devices.sends).toEqual([])
  expect(decisions.get(d.id)?.how).toBeUndefined()
})
it('is silent all the same where the judge gives it to the room, or was not there and the model means that', async () => {
  mind = async () => '<say></say>'
  odds = -9
  expect(await say('my sister is coming over tonight')).toBe('')
  odds = undefined
  expect(await say('there is a sale at the market on Sunday')).toBe('')
})
it('nor does it speak into the talk of two others right after a question of its own, where only a quiet room says that it is for Chief', async () => {
  await puts()
  mind = async () => '<say></say>'
  odds = undefined
  expect(await say('Did you see the match last night?')).toBe('')
  odds = -4
  expect(await say('Did you hear about the new bakery?')).toBe('')
  // An agent may be called as a thing is.
  expect(await say('did you put it on the shelf')).toBe('')
  odds = 4
  expect(await say('why is Shelf so slow today')).toMatch(/Shelf/)
  expect(await say('Chief, what do you think of the weather')).not.toBe('')
})
it('and with a model that is late they hear that there is no answer', async () => {
  mind = async () => { throw new SessionFailed('timeout', true) }
  expect(await say('my sister is coming over tonight')).toMatch(/\p{L}{2}/u)
})
