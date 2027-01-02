/** An agent in another app is one of theirs like any: a question or an order goes to it. One that waits for them there takes nothing, and they hear where to answer it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BLOCKED, inApp, waitsInApp } from '../blocked.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { literal } from './literal.js'
import { openNotes } from './notes.js'
import { areThereSaid, bothSaid, leaveSaid, optionsSaid, outcomeSaid } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, docs: ChiefAgent, shop: ChiefAgent, says: string, delivery: Delivery, took: string[]
/** What the model's tool is given, once. */
let order: { to: ChiefAgent; message: string } | undefined
/** The question that the model gives their words to, once. */
let decides: Decision | undefined
/** How sure the judge is that it is said to Chief: undefined, it says nothing. */
let odds: number | undefined
/** What the model was last told. */
let told = ''
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 14, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); says = ''; took = []; order = decides = odds = undefined
  docs = reader.add('Docs'); shop = reader.add('Shop')
  reader.write(docs, 'agent', 'I am working on the guide and the letters.', { state: 'idle', app: 'iTerm' })
  reader.write(shop, 'agent', 'The prices are in.', { state: 'idle' })
  // As the gate on its computer answers (cable/chiefAnswer.ts, cableHost.ts `asksOutside`).
  devices.taking = async ({ agentId, text }) => {
    const { name, app, state } = reader.agent(agentId)!
    if (app && state === 'asking') return { ok: false, reason: `${name} in ${app} needs you. Open it to answer.` }
    took.push(`${name}: ${text.split('\n')[0]}`)
    return { ok: true }
  }
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({
    whom: async () => odds, book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {},
    session: {
      ask: async (text) => {
        told = text
        const its = order
        order = undefined
        const d = decides, heard = talk.turn()?.heard ?? ''
        decides = undefined
        if (d) await delivery.decide(talk.turn(), { decision: d.id, words: heard, clear: true })
        if (its) await delivery.tell(talk.turn(), { agents: [its.to.id], isById: true, message: its.message, words: its.message })
        return { text: written(says, text), tokens: 1 }
      },
      close: async () => {},
    },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
let voices = 0
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `o${++voices}`, text } }); await pass(3_000); return devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] ?/g, '')).join(' ') }
const waits = () => reader.write(docs, 'agent', 'Which door is it?', { state: 'asking', app: 'iTerm', question: { id: 'p1', text: 'Which door is it?', options: ['Red', 'Blue'], isLeave: true } })
const THERE = 'Docs in iTerm needs you. Open it to answer.'

describe('one in another app that is at rest or at work', () => {
  it.each(['idle', 'working'] as const)('gets the order they give it: %s', async (state) => {
    reader.write(docs, 'agent', 'The letters are next.', { state, app: 'iTerm' })
    order = { to: docs, message: 'add the courtyard as the venue' }
    await say('Tell Docs to add the courtyard as the venue.')
    expect(took).toEqual(['Docs: add the courtyard as the venue'])
  })
  it('is asked what nobody has told', async () => {
    says = "Docs hasn't said how many pages it has."
    // Code looks in what it wrote first.
    expect(await say('How many pages does Docs have?')).toMatch(/Docs hasn't said how many pages it has\. I'm asking Docs\.$/)
    expect(took).toEqual(['Docs: How many pages does Docs have?'])
  })
})

describe('one in another app that no words get to', () => {
  const none = () => { devices.taking = async () => ({ ok: false, reason: "I can't reach Docs in iTerm, so tell it there." }) }
  it('is told so at once, and nobody asks whether to send it again', async () => {
    none()
    order = { to: docs, message: 'add the courtyard as the venue' }
    expect(await say('Tell Docs to add the courtyard as the venue.')).toBe("Nothing sent. I can't reach Docs in iTerm, so tell it there.")
    order = { to: docs, message: 'thêm sân trong làm chỗ tổ chức' }
    expect(await say('Bảo Docs thêm sân trong làm chỗ tổ chức nhé.')).toBe('Chưa gửi gì cả. Không gửi được tới Docs trong iTerm, nói trực tiếp ở đó nhé.')
  })
  it('is not said to be asked', async () => {
    none()
    says = "Docs hasn't said how many pages it has."
    const said = await say('How many pages does Docs have?')
    expect(said).toContain("I can't reach Docs in iTerm, so tell it there.")
    expect(said).not.toMatch(/I'm asking Docs|again\?/)
  })
})

describe('an order for two, of whom one takes nothing', () => {
  const told = (reason: string, more: object = {}) => [{ who: 'Shop', ok: true, ...more }, { who: 'Docs', ok: false, reason }]
  it.each([
    [THERE, 'Not sent to Docs. Docs in iTerm needs you. Open it to answer.', 'Chưa gửi cho Docs. Docs trong iTerm đang chờ trả lời. Mở lên để trả lời nhé.'],
    ["I can't reach Docs in iTerm, so tell it there.", "Not sent to Docs. I can't reach Docs in iTerm, so tell it there.", 'Chưa gửi cho Docs. Không gửi được tới Docs trong iTerm, nói trực tiếp ở đó nhé.'],
    // In a tmux of which nobody knows where it is.
    ['Docs needs you. Open it to answer.', 'Not sent to Docs. Docs needs you. Open it to answer.', 'Chưa gửi cho Docs. Docs đang chờ trả lời. Mở lên để trả lời nhé.'],
    ["I can't reach Docs, so tell it there.", "Not sent to Docs. I can't reach Docs, so tell it there.", 'Chưa gửi cho Docs. Không gửi được tới Docs, nói trực tiếp ở đó nhé.'],
    [BLOCKED.question.reason, "Docs can't take a message right now.", 'Lúc này Docs chưa nhận được tin nhắn.'],
  ])('is not said to have sent nothing: %s', (reason, en, vi) => {
    for (const more of [{}, { held: true }]) {
      expect(outcomeSaid(told(reason, more), 'en')).toMatch(new RegExp(`Shop.*\\[sorry\\] ${literal(en)}$`, 'u'))
      expect(outcomeSaid(told(reason, more), 'vi')).toMatch(new RegExp(`Shop.*\\[sorry\\] ${literal(vi)}$`, 'u'))
    }
  })
})

describe('one in another app that waits for them there', () => {
  it('takes no order: they hear where to answer it, once', async () => {
    waits()
    order = { to: docs, message: 'add the courtyard as the venue' }
    const said = await say('Tell Docs to add the courtyard as the venue.')
    expect(said).toBe(`Nothing sent. ${THERE}`)
    expect(took).toEqual([])
  })
  it('is asked nothing, and nobody says that it is', async () => {
    waits()
    says = "Docs hasn't said how many pages it has."
    const said = await say('How many pages does Docs have?')
    expect(said).toContain(THERE)
    expect(said).not.toContain("I'm asking Docs")
    expect(took).toEqual([])
  })
  it('gets no answer by a yes or by a choice, and neither does another agent', async () => {
    waits()
    order = { to: docs, message: 'add the courtyard as the venue' }
    await say('Tell Docs to add the courtyard as the venue.')
    for (const heard of ['Yes.', 'Red.', 'Do it.']) await say(heard)
    expect(took).toEqual([])
  })
  it('and an order for one in Harness goes meanwhile', async () => {
    waits()
    order = { to: shop, message: 'put the prices up' }
    await say('Tell Shop to put the prices up.')
    expect(took).toEqual(['Shop: put the prices up'])
  })
  it('in Vietnamese as well', async () => {
    waits()
    order = { to: docs, message: 'thêm sân trong làm chỗ tổ chức' }
    const said = await say('Bảo Docs thêm sân trong làm chỗ tổ chức nhé.')
    expect(said).toBe('Chưa gửi gì cả. Docs trong iTerm đang chờ trả lời. Mở lên để trả lời nhé.')
    expect(said).not.toContain('needs you')
    expect(took).toEqual([])
  })
})

describe('what was left unread of one as Chief began', () => {
  it('is read as they speak of it: by its name, and then by "it"', async () => {
    const asked: string[][] = []
    reader.asksAbout = (ids) => { asked.push([...ids]) }
    says = 'It works on the guide.'
    talk.line({ perhaps: { id: 'half', text: 'What does Docs' } })
    expect(asked).toEqual([[docs.id]])
    await say('What does Docs do now?')
    expect(asked.at(-1)).toEqual([docs.id])
    asked.length = 0
    await say('And why does it do that?')
    expect(asked).toEqual([[docs.id]])
  })
})

describe('a yes to one that is answered in its app', () => {
  const put = (more: Partial<Decision> = {}): Decision => decisions.add({ kind: 'design', agent: docs.id, message: reader.agent(docs.id)!.last, question: 'Which door is it?', options: [], facts: [], spoken: THERE, pick: -1, why: '', isAtKeyboard: true, ...more } as Parameters<Decisions['add']>[0])
  it.each(['Yes.', 'Okay.', 'Sure.', 'Yes, please.', 'Yeah, okay.'])('"%s" sends nothing, and gets one short word', async (yes) => {
    waits(); put()
    expect(await say('What is waiting?')).toContain('Docs in iTerm needs you. Open it to answer.')
    expect(await say(yes)).toBe('It is in iTerm.')
    expect([took, decisions.open().length]).toEqual([[], 1])
  })
  it('is no choice between nothing, whatever they say to it', async () => {
    waits(); put()
    await say('What is waiting?')
    for (const words of ['No.', 'Okay.', 'Maybe.', 'Either.', 'The first one.', 'Which ones?', 'Yes or no.', 'Hmm, yes and no.', 'The other one.', 'You decide.', 'What are the options?', 'Go ahead.', 'Send it.']) await say(words)
    for (const { text } of devices.clips) expect(text).not.toMatch(/undefined|null|^\s*,|(?:^|[\s,])(?:or|hay)\s*\?/u)
    expect(took).toEqual([])
  })
  it.each([[[]], [['Blue']], [['Blue', '']]])('nor is it with fewer than two that say something: %j', async (options) => {
    expect([optionsSaid(options, 'en'), bothSaid(options, 'en') ?? '', optionsSaid(options, 'vi'), bothSaid(options, 'vi') ?? '']).toEqual(['', '', '', ''])
    reader.write(docs, 'agent', 'Shall I go on?', { state: 'idle', app: 'iTerm' })
    put({ options, spoken: 'Docs asks: shall it go on?', isAtKeyboard: undefined })
    await say('What is waiting?')
    for (const words of ['Yes.', 'Okay.', 'Either.', 'No.']) await say(words)
    for (const { text } of devices.clips) expect(text).not.toMatch(/undefined|null|^\s*,|(?:^|[\s,])(?:or|hay)\s*\?/u)
  })
})

// They had written to it last and gone to a browser: it waited in silence for good, and to their "Yes." nothing was said (2027-01-01).
describe('one that asks after the last word they wrote to anybody', () => {
  beforeEach(() => { decisions.follow(() => talk.changed()) })
  const row = (agent: ChiefAgent, spoken = THERE): Decision => decisions.add({ kind: 'access', agent: agent.id, message: reader.agent(agent.id)!.last, question: 'Which door is it?', options: [], facts: [], spoken, pick: -1, why: '', isAtKeyboard: true, brought: 'think' })
  const heardLast = (agent: ChiefAgent): void => {
    const at = new Date().toISOString()
    reader.is = { there: true, since: new Date(Date.now() - 60_000).toISOString(), lastWord: at }
    reader.write(agent, 'person', 'Hang the door.', { state: 'working', ...(agent === docs && { app: 'iTerm' }) })
  }
  it('in another app is told once, two minutes after it asked, at the next break', async () => {
    heardLast(docs)
    await pass(5_000)
    waits(); row(docs)
    await pass(110_000)
    expect(devices.clips).toEqual([])
    await pass(4 * 60_000)
    expect(devices.clips.map(({ text }) => text)).toEqual([expect.stringContaining(THERE)])
    talk.line({ said: { id: devices.clips[0]!.id, ok: true } }); talk.line({ over: 'silence' })
    await pass(3 * 60 * 60_000)
    expect(devices.clips).toHaveLength(1)
  })
  it('in another app and asks it in what it wrote, with nothing on its screen: the same', async () => {
    heardLast(docs)
    await pass(5_000)
    reader.write(docs, 'agent', 'Which door is it?', { state: 'idle', app: 'iTerm' })
    decisions.add({ kind: 'design', agent: docs.id, message: reader.agent(docs.id)!.last, question: 'Which door is it?', options: ['Red', 'Blue'], facts: [], spoken: 'Docs asks which door it is: red or blue?', topic: 'the door', pick: -1, why: '', brought: 'think' })
    await pass(110_000)
    expect(devices.clips).toEqual([])
    await pass(4 * 60_000)
    expect(devices.clips.map(({ text }) => text).join(' ')).toMatch(/door/)
  })
  it('in another app and was answered there in those two minutes: not a word', async () => {
    heardLast(docs)
    waits(); const d = row(docs)
    await pass(60_000)
    reader.write(docs, 'agent', 'It is the red one.', { state: 'working', app: 'iTerm', question: undefined })
    decisions.close(d.id, 'moved_on')
    await pass(60 * 60_000)
    expect(devices.clips).toEqual([])
  })
  it('in Harness stays with them, as it did', async () => {
    heardLast(shop)
    reader.write(shop, 'agent', 'May I run it?', { state: 'asking', question: { id: 'p2', text: 'May I run it?', options: ['Yes', 'No'], isLeave: true } }); row(shop, 'Shop needs you at the computer.')
    await pass(60 * 60_000)
    expect(devices.clips).toEqual([])
  })
  it.each([['Yes.', 'It is in iTerm.'], ['Yeah.', 'It is in iTerm.'], ['Yes, please.', 'It is in iTerm.']])('gets no silence for "%s", though nobody has told of it yet', async (yes, said) => {
    heardLast(docs)
    waits(); row(docs)
    await pass(30_000)
    expect(await say(yes)).toBe(said)
    expect(took).toEqual([])
  })
  it('and none where the model has told of it', async () => {
    waits(); row(docs)
    says = 'Docs is waiting for you to say which door it is.'
    await say('How is Docs doing?')
    expect(await say('Yes.')).toBe('It is in iTerm.')
  })
  const shopWaits = (app?: string): void => { reader.write(shop, 'agent', 'May I run it?', { state: 'asking', ...(app && { app }), question: { id: 'p2', text: 'May I run it?', options: ['Yes', 'No'], isLeave: true } }); row(shop, 'Shop needs you.') }
  it.each([['iTerm', 'They are in iTerm.'], ['Terminal', 'Docs is in iTerm and Shop is in Terminal.']])('of two, the other in %s, both are meant', async (app, said) => {
    waits(); row(docs); shopWaits(app)
    expect(await say('Yes.')).toBe(said)
  })
  it('two that Chief told of by itself: a yes gets where they are, and is met with silence no more', async () => {
    waits(); row(docs); shopWaits('iTerm')
    await pass(5 * 60_000)
    expect(devices.clips.map(({ text }) => text)).toEqual([expect.stringMatching(/Docs and Shop in iTerm need you\. Open them to answer\./)])
    talk.line({ said: { id: devices.clips[0]!.id, ok: true } })
    expect(await say('Yes.')).toBe('They are in iTerm.')
    expect(took).toEqual([])
  })
  it('and two in Harness: a yes gets a word too', async () => {
    reader.write(docs, 'agent', 'May I?', { state: 'asking', app: undefined, question: { id: 'p1', text: 'May I?', options: ['Yes', 'No'], isLeave: true } }); row(docs); shopWaits()
    await pass(5 * 60_000)
    expect(devices.clips.at(-1)!.text).toMatch(/permission/)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    expect(await say('Yes.')).toBe('Noted.')
  })
  it('nor where Chief had said only that one thing waits: they hear who it is', async () => {
    waits(); row(docs)
    says = 'Nothing new since yesterday. One thing waits for you.'
    await say('How did the garden turn out?')
    expect(devices.clips.at(-1)!.text).toMatch(/One thing waits for you/)
    expect(await say('Yes.')).toBe(THERE)
  })
  it('but "Okay." to what became of an order is none for it', async () => {
    waits(); row(docs)
    order = { to: shop, message: 'count the bags' }
    await say('Tell Shop to count the bags.')
    expect(await say('Okay.')).toBe('')
  })
})

// "What is Docs in iTerm doing?" "No agent of yours is in iTerm.": the model was told what made it and its computer, and never the app (2027-01-01).
describe('in which app it is', () => {
  it('is told to the model of each, and of those in Harness beside them', async () => {
    await say('What are they all up to these days?')
    expect(told).toMatch(/Docs · Claude Code in iTerm on /)
    expect(told).toMatch(/Shop · Claude Code in Harness on /)
  })
  it('and is not spoken of where all are in Harness', async () => {
    reader.write(docs, 'agent', 'I am working on the guide.', { state: 'idle', app: undefined })
    await say('What are they all up to these days?')
    expect(told).toMatch(/Docs · Claude Code on /)
  })
  it('tells two of one name apart, and is said once', async () => {
    const other = reader.add('Docs', { id: 'docs-2-0000-4000' })
    reader.write(other, 'agent', 'The price table is done.', { state: 'idle', app: 'Cursor' })
    waits(); decisions.add({ kind: 'access', agent: docs.id, message: reader.agent(docs.id)!.last, question: 'Which door is it?', options: [], facts: [], spoken: THERE, pick: -1, why: '', isAtKeyboard: true, brought: 'think' })
    decisions.follow(() => talk.changed()); talk.changed()
    await pass(5 * 60_000)
    expect(devices.clips.map(({ text }) => text)).toEqual([expect.stringMatching(/(?:^|\W)Docs in iTerm needs you\. Open it to answer\.$/)])
    talk.line({ said: { id: devices.clips[0]!.id, ok: true } })
    expect(await say('Yes.')).toBe('It is in iTerm.')
  })
  it('and once in all that names it with its app', () => {
    expect([inApp('Docs in iTerm', 'iTerm'), waitsInApp('Docs in iTerm', 'iTerm')]).toEqual(['Docs in iTerm', THERE])
    expect(leaveSaid([{ who: ['Docs in iTerm', 'Shop'], app: 'iTerm' }], 'en')).toBe('Docs and Shop in iTerm need you. Open them to answer.')
    expect(areThereSaid([{ name: 'Docs in iTerm', app: 'iTerm' }, { name: 'Docs in Cursor', app: 'Cursor' }], 'en')).toBe('Docs is in iTerm and Docs is in Cursor.')
  })
})

// "Tell it yes." "Bakery asks: run the print command for the price list?": the yes to that could go nowhere either (2027-01-01).
describe('an answer that they give Chief for one that waits in its app', () => {
  it.each(['Tell it yes.', 'Say yes to it.', 'Tell Docs yes.', 'Tell it no.', 'Tell it the red one.'])('"%s" is asked for no second time: they hear where it is', async (words) => {
    waits()
    decides = decisions.add({ kind: 'access', agent: docs.id, message: reader.agent(docs.id)!.last, question: 'Which door is it?', options: [], facts: [], spoken: THERE, pick: -1, why: '', isAtKeyboard: true, brought: 'think' })
    const d = decides
    expect(await say(words)).toBe(`Nothing sent. ${THERE}`)
    expect([took, decisions.get(d.id)?.how]).toEqual([[], undefined])
  })
})

// "Told Docs in Cursor: write the date at the top." "No, the other one." "Nothing needs you right now." (2027-01-01).
describe('an order went to one of two of a name, and they meant the other', () => {
  let other: ChiefAgent
  const got = (): string[] => devices.sends.map(({ agentId, text }) => `${agentId === other.id ? 'Cursor' : agentId === docs.id ? 'iTerm' : agentId}: ${text.split('\n')[0]}`)
  beforeEach(async () => {
    other = reader.add('Docs', { id: 'docs-2-0000-4000' })
    reader.write(other, 'agent', 'The price table is done.', { state: 'idle', app: 'Cursor' })
    order = { to: docs, message: 'Write the date at the top.' }
    await say('Tell Docs to write the date at the top.')
    expect(got()).toEqual(['iTerm: Write the date at the top.'])
    says = 'Nothing needs you right now.'
    odds = 7
  })
  it.each(['No, the other one.', 'The other one.', 'No, the other Docs.', 'Not that one, the other one.', 'I meant the other one.', 'Wrong one.', "No, that's the wrong one.", 'No, the one in Cursor.', 'I meant Docs in Cursor.', 'Sorry, the other one please.'])('"%s": that one gets it, and the first is told', async (words) => {
    const said = await say(words)
    expect(got().slice(1).toSorted()).toEqual(['Cursor: Write the date at the top.', 'iTerm: Please stop that: it was not meant for you.'])
    expect(said).toBe('I told Docs in iTerm to stop. Told Docs in Cursor: write the date at the top.')
  })
  it.each(['No, the one in iTerm.', 'The other one has the photo.', 'What about the other one?', 'No.', 'Okay.'])('but "%s" sends nothing anew to the other', async (words) => {
    await say(words)
    expect(got().filter((one) => one.startsWith('Cursor'))).toEqual([])
  })
  it('where nobody can say that it is said to Chief, they are asked, and a yes sends it', async () => {
    odds = undefined
    expect(await say('No, the other one.')).toBe('Shall I tell Docs in Cursor: write the date at the top?')
    expect(got()).toHaveLength(1)
    await say('Yes.')
    expect(got().slice(1)).toEqual([expect.stringMatching(/^Cursor: write the date at the top/i)])
  })
  it('and said once more it goes back to the first', async () => {
    await say('No, the other one.')
    await say('No, the other one.')
    expect(got().slice(3).toSorted()).toEqual(['Cursor: Please stop that: it was not meant for you.', 'iTerm: Write the date at the top.'])
  })
  it('nor does it hold where a question of Chief stands before them', async () => {
    says = 'Should the date be in red or in black?'
    await say('How does it look?')
    says = 'Noted.'
    await say('The other one.')
    expect(got()).toHaveLength(1)
  })
})
